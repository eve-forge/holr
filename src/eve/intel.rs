use super::{Eve, GateGraph, upstream};
use crate::{Api, App, Error, auth, now};
use axum::{Json, extract::State, http::HeaderMap};
use moka::future::Cache;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::{Duration, UNIX_EPOCH},
};
use tokio::sync::RwLock;

type Counts = HashMap<i64, u32>;
type Owners = HashMap<i64, Option<String>>;

pub(super) struct Intel {
    hours: RwLock<Vec<Hour>>,
    owners: Cache<(), Arc<Owners>>,
}

impl Default for Intel {
    fn default() -> Self {
        Self {
            hours: RwLock::new(Vec::new()),
            owners: Cache::builder()
                .max_capacity(1)
                .time_to_live(Duration::from_secs(300))
                .build(),
        }
    }
}

struct Hour {
    ended: i64,
    counts: Counts,
}

#[derive(Deserialize)]
struct Kills {
    system_id: i64,
    npc_kills: u32,
}

fn timestamp(headers: &HeaderMap, key: &str) -> Option<i64> {
    let date = httpdate::parse_http_date(headers.get(key)?.to_str().ok()?).ok()?;
    Some(date.duration_since(UNIX_EPOCH).ok()?.as_secs() as i64)
}

async fn fetch_hour(app: &App) -> Api<i64> {
    let response = app
        .eve
        .esi(reqwest::Method::GET, "/universe/system_kills")?
        .send()
        .await
        .map_err(upstream)?;
    app.eve.note_esi(&response);
    let response = response.error_for_status().map_err(upstream)?;
    let ended = timestamp(response.headers(), "last-modified").ok_or(Error::UPSTREAM)?;
    let expires = timestamp(response.headers(), "expires").unwrap_or(ended + 3600);
    if app
        .eve
        .intel
        .hours
        .read()
        .await
        .first()
        .is_some_and(|h| h.ended >= ended)
    {
        return Ok(expires);
    }
    let rows = response.json::<Vec<Kills>>().await.map_err(upstream)?;
    if rows.is_empty() {
        return Err(Error::UPSTREAM);
    }
    let counts: Counts = rows
        .into_iter()
        .filter(|r| r.npc_kills > 0)
        .map(|r| (r.system_id, r.npc_kills))
        .collect();
    let data = serde_json::to_string(&counts).map_err(|_| Error::INTERNAL)?;
    app.db(move |db| {
        let tx = db.transaction()?;
        tx.execute("INSERT OR REPLACE INTO npc_hours VALUES (?1, ?2)", (ended, data))?;
        tx.execute("DELETE FROM npc_hours WHERE ended NOT IN (SELECT ended FROM npc_hours ORDER BY ended DESC LIMIT 2)", [])?;
        tx.commit()?;
        Ok(())
    }).await?;
    let mut hours = app.eve.intel.hours.write().await;
    hours.insert(0, Hour { ended, counts });
    hours.truncate(2);
    Ok(expires)
}

// Collect once per ESI window, even while nobody has a map open.
pub async fn collect(app: App) {
    let saved = app
        .db(|db| {
            let mut stmt =
                db.prepare("SELECT ended, counts FROM npc_hours ORDER BY ended DESC LIMIT 2")?;
            let mut rows = stmt.query([])?;
            let mut hours = Vec::new();
            while let Some(row) = rows.next()? {
                if let Ok(counts) = serde_json::from_str(&row.get::<_, String>(1)?) {
                    hours.push(Hour {
                        ended: row.get(0)?,
                        counts,
                    });
                }
            }
            Ok(hours)
        })
        .await;
    if let Ok(hours) = saved {
        *app.eve.intel.hours.write().await = hours;
    }
    loop {
        let wait = match fetch_hour(&app).await {
            Ok(expires) => (expires + 2 - now()).clamp(30, 3600),
            Err(_) => 120,
        };
        tokio::time::sleep(Duration::from_secs(wait as u64)).await;
    }
}

#[derive(Deserialize)]
struct Sovereignty {
    solar_systems: Vec<Claim>,
}
#[derive(Deserialize)]
struct Claim {
    solar_system_id: i64,
    claim: Option<Owner>,
}
#[derive(Deserialize)]
struct Owner {
    alliance: Option<Alliance>,
}
#[derive(Deserialize)]
struct Alliance {
    alliance_id: i64,
}

async fn owners(eve: &Eve) -> Api<Owners> {
    let response = eve
        .esi(reqwest::Method::GET, "/sovereignty/systems")?
        .send()
        .await
        .map_err(upstream)?;
    eve.note_esi(&response);
    let data = response
        .error_for_status()
        .map_err(upstream)?
        .json::<Sovereignty>()
        .await
        .map_err(upstream)?;
    let mut systems = Owners::new();
    let mut alliances: HashMap<i64, Vec<i64>> = HashMap::new();
    for row in data.solar_systems {
        if let Some(owner) = row.claim.and_then(|c| c.alliance) {
            alliances
                .entry(owner.alliance_id)
                .or_default()
                .push(row.solar_system_id);
        } else {
            systems.insert(row.solar_system_id, None);
        }
    }
    let mut missing = Vec::new();
    for id in alliances.keys() {
        if !eve.names.contains_key(id) {
            missing.push(*id);
        }
    }
    for batch in missing.chunks(500) {
        eve.resolve_names(batch).await;
    }
    for (id, ids) in alliances {
        let name = eve.names.get(&id).await.unwrap_or_else(|| format!("#{id}"));
        for system in ids {
            systems.insert(system, Some(name.clone()));
        }
    }
    Ok(systems)
}

#[derive(Serialize, Debug, PartialEq)]
struct Nearby {
    count: usize,
    busiest: u32,
}

fn nearby(start: i64, gates: &GateGraph, counts: &Counts) -> Nearby {
    let mut seen = HashSet::from([start]);
    let mut frontier = vec![start];
    let mut result = Nearby {
        count: 0,
        busiest: 0,
    };
    for _ in 0..5 {
        let mut next = Vec::new();
        for system in frontier {
            for &id in gates.get(&system).into_iter().flatten() {
                if seen.insert(id) {
                    next.push(id);
                    let kills = counts.get(&id).copied().unwrap_or(0);
                    if kills >= 100 {
                        result.count += 1;
                        result.busiest = result.busiest.max(kills);
                    }
                }
            }
        }
        frontier = next;
    }
    result
}

#[derive(Serialize)]
pub struct Summary {
    #[serde(skip_serializing_if = "Option::is_none")]
    faction: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    region: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    alliance: Option<Option<String>>,
    ended: Option<i64>,
    npc: Option<u32>,
    previous: Option<u32>,
    nearby: Option<Nearby>,
}

fn summary(
    id: i64,
    hours: &[Hour],
    gates: Option<&GateGraph>,
    owners: &Owners,
    time: i64,
) -> Summary {
    let current = hours.first().filter(|h| time - h.ended < 7200);
    // A missed refresh must not turn an older hour into the previous one.
    let previous = current.and_then(|h| {
        hours
            .get(1)
            .filter(|p| (3300..=3900).contains(&(h.ended - p.ended)))
    });
    let kills = |hour: &Hour| hour.counts.get(&id).copied().unwrap_or(0);
    Summary {
        faction: None,
        region: None,
        alliance: owners.get(&id).cloned(),
        ended: current.map(|h| h.ended),
        npc: current.map(kills),
        previous: previous.map(kills),
        nearby: current.zip(gates).map(|(h, g)| nearby(id, g, &h.counts)),
    }
}

pub async fn systems(
    State(app): State<App>,
    headers: HeaderMap,
    Json(ids): Json<Vec<i64>>,
) -> Api<Json<HashMap<i64, Summary>>> {
    auth::user(&app, &headers).await?;
    if ids.len() > 256 || ids.iter().any(|id| !(30000000..31000000).contains(id)) {
        return Err(Error::BAD);
    }
    let eve = &app.eve;
    let (claims, gates, catalog) = tokio::join!(
        eve.intel.owners.get_with((), async {
            Arc::new(owners(eve).await.unwrap_or_default())
        }),
        eve.gates(),
        eve.catalog()
    );
    let hours = eve.intel.hours.read().await;
    let time = now();
    Ok(Json(
        ids.into_iter()
            .map(|id| {
                (
                    id,
                    Summary {
                        faction: catalog
                            .as_ref()
                            .ok()
                            .and_then(|c| c.empires.get(&id).copied()),
                        region: catalog
                            .as_ref()
                            .ok()
                            .and_then(|c| c.regions.get(&id).cloned()),
                        ..summary(
                            id,
                            &hours,
                            gates.as_ref().ok().map(|g| &g.graph),
                            &claims,
                            time,
                        )
                    },
                )
            })
            .collect(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn five_gate_jumps_exclude_origin_deduplicate_and_include_threshold() {
        let graph = GateGraph::from([
            (1, vec![2, 3]),
            (2, vec![1, 3]),
            (3, vec![4]),
            (4, vec![5]),
            (5, vec![6]),
            (6, vec![7]),
            (7, vec![8]),
        ]);
        let counts = Counts::from([(1, 500), (2, 99), (3, 100), (7, 315), (8, 888)]);
        assert_eq!(
            nearby(1, &graph, &counts),
            Nearby {
                count: 2,
                busiest: 315
            }
        );
    }
    #[test]
    fn compare_only_adjacent_windows_and_do_not_invent_claims() {
        let mut hours = [
            Hour {
                ended: 9000,
                counts: Counts::from([(1, 19)]),
            },
            Hour {
                ended: 5400,
                counts: Counts::from([(1, 41)]),
            },
        ];
        let owners = Owners::from([(1, None), (2, Some("Alliance".into()))]);
        let entry = summary(1, &hours, None, &owners, 9400);
        assert_eq!(
            (entry.npc, entry.previous, entry.alliance),
            (Some(19), Some(41), Some(None))
        );
        hours[1].ended = 1800;
        assert_eq!(summary(1, &hours, None, &owners, 9400).previous, None);
        assert_eq!(
            summary(2, &hours, None, &owners, 9400).alliance,
            Some(Some("Alliance".into()))
        );
        let stale = summary(3, &hours, None, &owners, 16200);
        assert_eq!((stale.npc, stale.alliance), (None, None));
    }
}
