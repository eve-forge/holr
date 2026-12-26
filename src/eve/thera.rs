use super::{Eve, RouteStep};
use serde::{Deserialize, Serialize};
use std::time::{Duration, UNIX_EPOCH};

const THERA: i64 = 31_000_005;
const FEED: &str = "https://api.eve-scout.com/v2/public/signatures?system_name=thera";

#[derive(Deserialize, Default)]
#[serde(default)]
struct Signature {
    completed: bool,
    signature_type: String,
    out_system_id: Option<i64>,
    in_system_id: Option<i64>,
    out_signature: Option<String>,
    in_signature: Option<String>,
    wh_type: Option<String>,
    expires_at: Option<String>,
}

#[derive(Clone, Hash, PartialEq, Eq)]
pub struct Hole {
    other: i64,
    inside: String,
    outside: String,
    code: String,
    expires_at: i64,
}

impl Signature {
    fn hole(self) -> Option<Hole> {
        if !self.completed || self.signature_type != "wormhole" {
            return None;
        }
        let (other, inside, outside) = match (self.out_system_id?, self.in_system_id?) {
            (THERA, other) => (other, self.out_signature?, self.in_signature?),
            (other, THERA) => (other, self.in_signature?, self.out_signature?),
            _ => return None,
        };
        if !(30_000_000..32_000_000).contains(&other)
            || other == THERA
            || inside.is_empty()
            || outside.is_empty()
        {
            return None;
        }
        let expires_at = humantime::parse_rfc3339(&self.expires_at?)
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_secs() as i64;
        Some(Hole {
            other,
            inside,
            outside,
            expires_at,
            code: self.wh_type.unwrap_or_default(),
        })
    }
}

#[derive(Clone, Default, Hash, PartialEq, Eq)]
pub enum Feed {
    #[default]
    Off,
    Unavailable,
    Active(Vec<Hole>),
}

#[derive(Serialize)]
pub(super) struct Passage {
    pub(super) signature: String,
    exit_signature: String,
    code: String,
    max_jump_t: Option<i64>,
    expires_at: i64,
}

impl Feed {
    fn active(mut holes: Vec<Hole>, local: &[(i64, i64)], now: i64) -> Self {
        // A locally mapped pair already has pilot observations and mass history.
        holes.retain(|h| {
            h.expires_at > now
                && local
                    .binary_search(&(THERA.min(h.other), THERA.max(h.other)))
                    .is_err()
        });
        holes.sort_by_key(|h| (h.other, h.expires_at));
        Self::Active(holes)
    }
    fn holes(&self) -> &[Hole] {
        match self {
            Self::Active(holes) => holes,
            _ => &[],
        }
    }
    pub(super) fn pairs(&self) -> impl Iterator<Item = (i64, i64)> + '_ {
        self.holes().iter().map(|h| (THERA, h.other))
    }
    pub(super) fn annotate(&self, steps: &mut [RouteStep]) {
        if self.holes().is_empty() {
            return;
        }
        for i in 1..steps.len() {
            let pair = &mut steps[i - 1..=i];
            let from = pair[0].system.id;
            let to = pair[1].system.id;
            if pair[1].via_gate || (from != THERA && to != THERA) {
                continue;
            }
            let other = if from == THERA { to } else { from };
            for h in self.holes().iter().filter(|h| h.other == other) {
                let (sig, exit) = if from == THERA {
                    (&h.inside, &h.outside)
                } else {
                    (&h.outside, &h.inside)
                };
                pair[1].scout.push(Passage {
                    signature: sig.clone(),
                    exit_signature: exit.clone(),
                    code: h.code.clone(),
                    max_jump_t: crate::maps::wormhole_jump_mass(&h.code),
                    expires_at: h.expires_at,
                });
            }
        }
    }
}

impl Eve {
    pub(super) async fn thera_connections(&self, local: &[(i64, i64)]) -> Feed {
        let result = self
            .thera
            .get_with((), async {
                let response = async {
                    self.http
                        .get(FEED)
                        .timeout(Duration::from_secs(3))
                        .send()
                        .await?
                        .error_for_status()?
                        .json::<Vec<serde_json::Value>>()
                        .await
                }
                .await;
                match response {
                    Ok(items) => Some(
                        items
                            .into_iter()
                            .filter_map(|item| {
                                serde_json::from_value::<Signature>(item).ok()?.hole()
                            })
                            .collect(),
                    ),
                    Err(error) => {
                        tracing::warn!(%error, "EvE-Scout Thera connections unavailable");
                        None
                    }
                }
            })
            .await;
        result.map_or(Feed::Unavailable, |holes| {
            Feed::active(holes, local, crate::now())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::eve::{GateGraph, MapRouteInput, System};

    fn sample(other: i64, inside: &str, outside: &str) -> Hole {
        let row: Signature = serde_json::from_value(serde_json::json!({
            "completed":true,"signature_type":"wormhole","out_system_id":THERA,
            "in_system_id":other,"out_signature":inside,"in_signature":outside,
            "wh_type":"Q063","expires_at":"2030-01-01T00:00:00Z"
        }))
        .unwrap();
        row.hole().unwrap()
    }

    #[test]
    fn only_complete_live_public_connections_without_map_duplicates() {
        let hole = sample(30000142, "ABC-100", "XYZ-200");
        assert!(Signature::default().hole().is_none());
        assert_eq!(hole.expires_at, 1893456000);
        assert_eq!(
            Feed::active(vec![hole.clone()], &[], hole.expires_at)
                .pairs()
                .count(),
            0
        );
        assert_eq!(
            Feed::active(vec![hole.clone()], &[(hole.other, THERA)], 0)
                .pairs()
                .count(),
            0
        );
        assert_eq!(Feed::active(vec![hole], &[], 0).pairs().count(), 1);
    }

    #[tokio::test]
    async fn shortcuts_have_departure_signatures_and_avoidance_only_allows_the_initial_chain()
    -> crate::Api<()> {
        let home = 31000010;
        let chain = 31000011;
        let [exit, entry, other, target, a, b, c] = [
            30000001, 30000002, 30000003, 30000142, 30000004, 30000005, 30000006,
        ];
        let systems = [home, chain, exit, entry, THERA, other, target, a, b, c]
            .into_iter()
            .map(|id| System {
                id,
                name: id.to_string(),
                class: if super::super::is_wormhole(id) {
                    "C3"
                } else {
                    "HS"
                }
                .into(),
                security: 0.6,
            })
            .collect();
        let eve = Eve::offline_with_systems(
            systems,
            GateGraph::from([
                (exit, vec![entry]),
                (entry, vec![a]),
                (a, vec![b]),
                (b, vec![c]),
                (c, vec![target]),
                (other, vec![target]),
            ]),
        )
        .await;
        let mut input = MapRouteInput {
            origin: home,
            targets: vec![target],
            connections: vec![(exit, chain), (home, chain)],
            scout: Feed::active(
                vec![
                    sample(entry, "AAA-123", "BBB-123"),
                    sample(other, "CCC-123", "DDD-123"),
                ],
                &[],
                0,
            ),
            ..Default::default()
        };
        let full = eve.routes_with_status(input.clone(), None).await?;
        let path = full[0].path.as_ref().unwrap();
        assert_eq!(
            path.iter().map(|s| s.system.id).collect::<Vec<_>>(),
            [home, chain, exit, entry, THERA, other, target]
        );
        assert_eq!(path[4].scout[0].signature, "BBB-123");
        assert_eq!(path[4].scout[0].max_jump_t, Some(62000));
        assert_eq!(path[5].scout[0].signature, "CCC-123");
        assert!(
            full[0]
                .safe_path
                .as_ref()
                .unwrap()
                .iter()
                .all(|s| s.system.id != THERA)
        );
        input.avoid_wormholes = true;
        input.connections.push((entry, target));
        let limited = eve.routes_with_status(input.clone(), None).await?;
        assert_eq!(
            limited[0]
                .path
                .as_ref()
                .unwrap()
                .iter()
                .map(|s| s.system.id)
                .collect::<Vec<_>>(),
            [home, chain, exit, entry, a, b, c, target]
        );
        assert!(limited[0].safe_path.is_none());
        input.origin = entry;
        let gates = eve.routes_with_status(input.clone(), None).await?;
        assert!(
            gates[0]
                .path
                .as_ref()
                .unwrap()
                .iter()
                .skip(1)
                .all(|s| s.via_gate)
        );
        input.avoid_wormholes = false;
        input.scout = Feed::Unavailable;
        let local = eve.routes_with_status(input, None).await?;
        assert!(local[0].thera_unavailable);
        assert_eq!(local[0].path.as_ref().unwrap().len(), 2);
        Ok(())
    }
}
