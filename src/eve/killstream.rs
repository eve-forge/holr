//! Live killmails from the zKillboard R2Z2 feed.
//!
//! zKillboard serves the list for a system from a cache that lives for up to an
//! hour, so a fresh kill is missing there. The feed has every kill within seconds.
//! <https://zkillboard.com/api/docs/>
use super::{Zkill, pause};
use crate::{App, now};
use axum::http::StatusCode;
use serde::Deserialize;
use std::{
    collections::VecDeque,
    sync::atomic::Ordering,
    time::{Duration, UNIX_EPOCH},
};

const FEED: &str = "https://r2z2.zkillboard.com/ephemeral";
// Longer than their cache and ours together, so nothing falls between the two.
const KEEP: i64 = 2 * 3600;
// Kills to read again after a restart. About two busy hours.
const BACKFILL: i64 = 1500;
const DAY: i64 = 86400;

#[derive(Deserialize)]
struct Latest {
    sequence: i64,
}

#[derive(Deserialize)]
struct Entry {
    esi: serde_json::Value,
    zkb: serde_json::Value,
}

impl Entry {
    fn report(mut self) -> Option<Zkill> {
        self.esi.as_object_mut()?.insert("zkb".into(), self.zkb);
        let mut report: Zkill = serde_json::from_value(self.esi).ok()?;
        // A fleet fight lists hundreds of attackers. Only the final blow is shown.
        report.attackers.retain(|attacker| attacker.final_blow);
        report.attackers.shrink_to_fit();
        Some(report)
    }
}

#[derive(Default)]
pub(super) struct Recent(VecDeque<(i64, Zkill)>);

impl Recent {
    // The feed repeats kills and can bring very old ones. Neither is news.
    fn add(&mut self, report: Zkill, time: i64) -> bool {
        while self.0.front().is_some_and(|(at, _)| *at < time - KEEP) {
            self.0.pop_front();
        }
        if !is_recent(&report, time)
            || self
                .0
                .iter()
                .any(|(_, r)| r.killmail_id == report.killmail_id)
        {
            return false;
        }
        self.0.push_back((time, report));
        true
    }

    pub(super) fn in_system(&self, system: i64, time: i64) -> Vec<Zkill> {
        self.0
            .iter()
            .filter(|(_, report)| report.solar_system_id == system && is_recent(report, time))
            .map(|(_, report)| report.clone())
            .collect()
    }
}

fn is_recent(report: &Zkill, time: i64) -> bool {
    unix_time(&report.killmail_time).is_some_and(|at| at > time - DAY)
}

fn unix_time(text: &str) -> Option<i64> {
    let time = humantime::parse_rfc3339(text).ok()?;
    Some(time.duration_since(UNIX_EPOCH).ok()?.as_secs() as i64)
}

async fn latest(app: &App) -> Option<i64> {
    let response = app
        .eve
        .http
        .get(format!("{FEED}/sequence.json"))
        .send()
        .await
        .ok()?;
    let latest: Latest = response.error_for_status().ok()?.json().await.ok()?;
    Some(latest.sequence)
}

async fn accept(app: &App, report: Zkill) {
    let system = report.solar_system_id;
    if !app.eve.recent_kills.lock().unwrap().add(report, now()) {
        return;
    }
    let live = app.live.clone();
    let _ = app
        .db(move |db| {
            live.kill(db, system)?;
            Ok(())
        })
        .await;
}

pub async fn follow(app: App) {
    let mut next = loop {
        if let Some(sequence) = latest(&app).await {
            break sequence - BACKFILL;
        }
        tokio::time::sleep(Duration::from_secs(60)).await;
    };
    let mut misses = 0;
    loop {
        let wait = app.eve.feed_pause.load(Ordering::Relaxed) - now();
        if wait > 0 {
            tokio::time::sleep(Duration::from_secs(wait as u64)).await;
        }
        let response = app.eve.http.get(format!("{FEED}/{next}.json")).send().await;
        // zKillboard asks for at most ten reads a second and a 6 second pause at the end.
        let delay = match response {
            Ok(response) if response.status().is_success() => match response.bytes().await {
                Ok(body) => {
                    misses = 0;
                    next += 1;
                    let entry = serde_json::from_slice::<Entry>(&body).ok();
                    if let Some(report) = entry.and_then(Entry::report) {
                        accept(&app, report).await;
                    }
                    Duration::from_millis(100)
                }
                Err(_) => Duration::from_secs(6),
            },
            Ok(response) if response.status() == StatusCode::NOT_FOUND => {
                misses += 1;
                // A number can be missing for good. Step over it once later kills exist.
                if misses % 20 == 0
                    && let Some(last) = latest(&app).await
                    && last > next
                {
                    // Files expire after a day, so a long outage leaves a wide gap.
                    next = (next + 1).max(last - BACKFILL);
                }
                Duration::from_secs(6)
            }
            Ok(response) => {
                tracing::warn!(status = %response.status(), "Live kill feed refused a request");
                pause(&app.eve.feed_pause, response.headers(), 60);
                continue;
            }
            Err(_) => Duration::from_secs(30),
        };
        tokio::time::sleep(delay).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn entry(id: i64, time: &str) -> Zkill {
        let entry: Entry = serde_json::from_value(json!({
            "killmail_id": id, "hash": "x", "sequence_id": 1,
            "esi": {"killmail_id": id, "killmail_time": time, "solar_system_id": 31001415,
                "victim": {"ship_type_id": 33468, "character_id": 10},
                "attackers": [{"character_id": 1, "final_blow": false}, {"character_id": 2, "final_blow": true}]},
            "zkb": {"totalValue": 5.0, "npc": false}
        }))
        .unwrap();
        entry.report().unwrap()
    }

    #[test]
    fn feed_keeps_new_kills_once_and_drops_them_later() {
        let time = unix_time("2026-12-28T18:10:00Z").unwrap();
        let mut recent = Recent::default();
        let kill = entry(1, "2026-12-28T18:06:37Z");
        assert_eq!(kill.attackers.len(), 1);
        assert!(kill.killer().is_some());
        assert!(recent.add(kill.clone(), time));
        assert!(!recent.add(kill, time));
        assert!(!recent.add(entry(2, "2026-12-20T18:06:37Z"), time));
        assert_eq!(recent.in_system(31001415, time).len(), 1);
        assert!(recent.in_system(30000142, time).is_empty());
        assert!(recent.add(entry(3, "2026-12-28T20:15:00Z"), time + KEEP + 1));
        assert_eq!(recent.in_system(31001415, time)[0].killmail_id, 3);
    }
}
