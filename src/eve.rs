pub mod intel;
pub mod killstream;
mod thera;
pub mod travel;

use std::{
    collections::{HashMap, HashSet},
    io::{BufRead, BufReader},
    sync::{
        Arc,
        atomic::{AtomicI64, Ordering},
    },
    time::Duration,
};

use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use moka::future::Cache;
use reqwest::{Client, RequestBuilder};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::json;
use tokio::sync::Semaphore;

use crate::{Api, App, Error, auth, now, setting};

type GateGraph = HashMap<i64, Vec<i64>>;
type Weather = HashMap<i64, &'static str>;
type Locations = HashMap<i64, Arc<SystemLocation>>;
// None means the live feed could not be verified, distinct from no affected systems.
type Lawless = Option<Vec<i64>>;

const SDE: &str = "https://sde.evetech.net/tranquility/latest";
const ESI: &str = "https://esi.evetech.net";
const COMPAT: &str = "2026-11-19";

pub struct Eve {
    intel: intel::Intel,
    pub http: Client,
    catalog: Cache<(), Arc<Catalog>>,
    gates: Cache<(), Arc<Stargates>>,
    travel: Cache<i64, travel::Hull>,
    weather: Cache<(), Arc<Weather>>,
    locations: Cache<(), Arc<Locations>>,
    lawless: Cache<(), Lawless>,
    thera: Cache<(), Option<Vec<thera::Hole>>>,
    map_routes: Cache<(MapRouteInput, Lawless), Arc<Vec<MapRoute>>>,
    types: Cache<i64, Arc<Ship>>,
    routes: Cache<(i64, i64, Preference), Arc<Route>>,
    // The second part is the newest live kill, so a new one never meets an old answer.
    kills: Cache<(i64, i64), Arc<KillFeed>>,
    kill_pages: Cache<i64, Arc<KillPages>>,
    recent_kills: std::sync::Mutex<killstream::Recent>,
    alliance_tickers: Cache<i64, String>,
    names: Cache<i64, String>,
    directory: Cache<String, Vec<Entity>>,
    public_slots: Semaphore,
    kill_slot: Semaphore,
    esi_pause: AtomicI64,
    kill_pause: AtomicI64,
    feed_pause: AtomicI64,
    last_kill_request: AtomicI64,
}

#[derive(Clone, Serialize)]
pub struct System {
    pub id: i64,
    pub name: String,
    pub class: String,
    pub security: f64,
}

struct Catalog {
    sorted: Vec<System>,
    names: Vec<String>,
    by_id: HashMap<i64, usize>,
    empires: HashMap<i64, &'static str>,
    // Region names of known space systems.
    regions: HashMap<i64, String>,
}

// Regions of the four empires. Derelik and Khanid belong to Amarr vassals.
fn region_empire(region: i64) -> Option<&'static str> {
    match region {
        10_000_001 | 10_000_020 | 10_000_036 | 10_000_038 | 10_000_043 | 10_000_049
        | 10_000_052 | 10_000_054 | 10_000_065 | 10_000_067 => Some("amarr"),
        10_000_002 | 10_000_016 | 10_000_033 | 10_000_069 => Some("caldari"),
        10_000_032 | 10_000_037 | 10_000_044 | 10_000_048 | 10_000_064 | 10_000_068 => {
            Some("gallente")
        }
        10_000_028 | 10_000_030 | 10_000_042 => Some("minmatar"),
        _ => None,
    }
}

#[derive(Deserialize)]
struct Name {
    en: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SdeSystem {
    #[serde(rename = "solarSystemID")]
    id: i64,
    #[serde(rename = "regionID")]
    region: i64,
    name: Name,
    security_status: f64,
    #[serde(rename = "wormholeClassID")]
    wh_class: Option<u8>,
}

#[derive(Deserialize)]
struct SdeRegion {
    #[serde(rename = "regionID")]
    id: i64,
    name: Name,
    #[serde(rename = "wormholeClassID")]
    wh_class: Option<u8>,
}

#[derive(Deserialize)]
struct SdeConstellation {
    name: Name,
    #[serde(rename = "regionID")]
    region: i64,
    #[serde(rename = "solarSystemIDs")]
    systems: Vec<i64>,
}

#[derive(Serialize)]
pub struct SystemLocation {
    constellation: String,
    region: String,
}

#[derive(Deserialize)]
struct SdeStargate {
    #[serde(rename = "solarSystemID")]
    origin: i64,
    destination: SdeGateDestination,
    position: Option<Position>,
}

#[derive(Deserialize)]
struct Position {
    x: f64,
    y: f64,
    z: f64,
}

#[derive(Default)]
struct Stargates {
    graph: GateGraph,
    positions: HashMap<(i64, i64), Position>,
}

impl Stargates {
    fn distance_au(&self, from: i64, system: i64, to: i64) -> Option<f64> {
        let a = self.positions.get(&(system, from))?;
        let b = self.positions.get(&(system, to))?;
        Some((a.x - b.x).hypot(a.y - b.y).hypot(a.z - b.z) / 149_597_870_700.0)
    }

    fn steps(&self, path: Vec<System>) -> Vec<RouteStep> {
        let mut steps = Vec::with_capacity(path.len());
        let mut previous = None;
        let mut incoming = None;
        for system in path {
            // Prefer a permanent gate when a mapped hole connects the same pair.
            let gate = previous.filter(|id| {
                self.graph
                    .get(id)
                    .is_some_and(|targets| targets.binary_search(&system.id).is_ok())
            });
            let warp_au = incoming
                .zip(gate)
                .and_then(|(from, via)| self.distance_au(from, via, system.id));
            incoming = gate;
            previous = Some(system.id);
            steps.push(RouteStep {
                system,
                via_gate: gate.is_some(),
                scout: Vec::new(),
                warp_au,
            });
        }
        steps
    }
}

#[derive(Deserialize)]
struct SdeGateDestination {
    #[serde(rename = "solarSystemID")]
    system: i64,
}

#[derive(Deserialize)]
struct SecondarySun {
    #[serde(rename = "solarSystemID")]
    system: i64,
    #[serde(rename = "typeID")]
    kind: i64,
}

#[derive(Deserialize)]
struct SdeShip {
    name: Name,
    mass: Option<f64>,
}

pub struct Ship {
    pub name: String,
    pub mass_t: Option<i64>,
}

#[derive(Clone, Copy, Default, Hash, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DestinationBand {
    #[default]
    All,
    High,
    Low,
}

#[derive(Clone, Default, Hash, PartialEq, Eq)]
pub struct MapRouteInput {
    pub origin: i64,
    pub targets: Vec<i64>,
    pub nearest: Option<DestinationBand>,
    // Each mapped wormhole contributes one undirected connection.
    pub connections: Vec<(i64, i64)>,
    pub avoid_wormholes: bool,
    pub scout: thera::Feed,
}

#[derive(Serialize)]
struct RouteStep {
    #[serde(flatten)]
    system: System,
    via_gate: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    scout: Vec<thera::Passage>,
    // Warp in the preceding system before this jump, if both gates are known.
    #[serde(skip_serializing_if = "Option::is_none")]
    warp_au: Option<f64>,
}

#[derive(Serialize)]
pub struct MapRoute {
    destination: System,
    path: Option<Vec<RouteStep>>,
    // Omit an identical second path, including when both are unreachable.
    #[serde(skip_serializing_if = "Option::is_none")]
    safe_path: Option<Vec<RouteStep>>,
    lawless: Lawless,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    thera_unavailable: bool,
}

#[derive(Deserialize)]
struct Campaign {
    state: String,
    insurgencies: Vec<Insurgency>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Insurgency {
    corruption_state: u8,
    solar_system: InsurgencySystem,
}

#[derive(Deserialize)]
struct InsurgencySystem {
    id: i64,
}

fn lawless_systems(campaigns: Vec<Campaign>) -> Vec<i64> {
    let mut ids: Vec<_> = campaigns
        .into_iter()
        .filter(|campaign| campaign.state == "ACTIVE")
        .flat_map(|campaign| campaign.insurgencies)
        .filter(|entry| entry.corruption_state == 5)
        .map(|entry| entry.solar_system.id)
        .collect();
    ids.sort_unstable();
    ids.dedup();
    ids
}

fn upstream(error: reqwest::Error) -> Error {
    tracing::warn!(%error, "Public EVE API request failed");
    Error::UPSTREAM
}

impl Eve {
    pub fn new() -> anyhow::Result<Self> {
        let ua =
            setting("HOLR_USER_AGENT").unwrap_or_else(|| "HOLR/0.1 (local development)".into());
        Ok(Self {
            intel: intel::Intel::default(),
            http: Client::builder()
                .user_agent(ua)
                .timeout(Duration::from_secs(12))
                .connect_timeout(Duration::from_secs(5))
                .pool_max_idle_per_host(4)
                .build()?,
            catalog: Cache::builder()
                .max_capacity(1)
                .time_to_live(Duration::from_secs(6 * 3600))
                .build(),
            gates: Cache::builder()
                .max_capacity(1)
                .time_to_live(Duration::from_secs(6 * 3600))
                .build(),
            weather: Cache::builder()
                .max_capacity(1)
                .time_to_live(Duration::from_secs(6 * 3600))
                .build(),
            locations: Cache::builder()
                .max_capacity(1)
                .time_to_live(Duration::from_secs(6 * 3600))
                .build(),
            lawless: Cache::builder()
                .max_capacity(1)
                .time_to_live(Duration::from_secs(120))
                .build(),
            thera: Cache::builder()
                .max_capacity(1)
                .time_to_live(Duration::from_secs(60))
                .build(),
            map_routes: Cache::builder()
                .max_capacity(128)
                .time_to_live(Duration::from_secs(120))
                .build(),
            types: Cache::builder()
                .max_capacity(2048)
                .time_to_live(Duration::from_secs(86400))
                .build(),
            travel: Cache::builder()
                .max_capacity(2048)
                .time_to_live(Duration::from_secs(86400))
                .build(),
            routes: Cache::builder()
                .max_capacity(1024)
                .time_to_live(Duration::from_secs(120))
                .build(),
            kills: Cache::builder()
                .max_capacity(512)
                .time_to_live(Duration::from_secs(180))
                .build(),
            // Their list changes at most once an hour. The live feed fills the gap.
            kill_pages: Cache::builder()
                .max_capacity(512)
                .time_to_live(Duration::from_secs(900))
                .build(),
            recent_kills: Default::default(),
            alliance_tickers: Cache::builder()
                .max_capacity(2048)
                .time_to_live(Duration::from_secs(86400))
                .build(),
            directory: Cache::builder()
                .max_capacity(2048)
                .time_to_live(Duration::from_secs(900))
                .build(),
            names: Cache::builder()
                .max_capacity(4096)
                .time_to_live(Duration::from_secs(7 * 86400))
                .build(),
            public_slots: Semaphore::new(8),
            kill_slot: Semaphore::new(1),
            esi_pause: AtomicI64::new(0),
            kill_pause: AtomicI64::new(0),
            feed_pause: AtomicI64::new(0),
            last_kill_request: AtomicI64::new(0),
        })
    }

    #[cfg(test)]
    pub(crate) async fn offline_with_systems(systems: Vec<System>, gates: GateGraph) -> Self {
        let eve = Self::new().unwrap();
        // Cache hits still work, while any due ESI sample fails without network I/O.
        eve.esi_pause.store(i64::MAX, Ordering::Relaxed);
        eve.gates
            .insert(
                (),
                Arc::new(Stargates {
                    graph: gates,
                    ..Default::default()
                }),
            )
            .await;
        eve.catalog
            .insert(
                (),
                Arc::new(Catalog {
                    by_id: systems.iter().enumerate().map(|(i, s)| (s.id, i)).collect(),
                    names: systems.iter().map(|s| s.name.to_lowercase()).collect(),
                    sorted: systems,
                    empires: HashMap::new(),
                    regions: HashMap::new(),
                }),
            )
            .await;
        eve
    }

    pub fn esi(&self, method: reqwest::Method, path: &str) -> Api<RequestBuilder> {
        if self.esi_pause.load(Ordering::Relaxed) > now() {
            return Err(Error::UPSTREAM);
        }
        Ok(self
            .http
            .request(method, format!("{ESI}{path}"))
            .header("X-Compatibility-Date", COMPAT))
    }

    pub async fn tranquility_start(&self) -> Api<String> {
        #[derive(Deserialize)]
        struct Status {
            start_time: String,
        }
        let response = self
            .esi(reqwest::Method::GET, "/status")?
            .send()
            .await
            .map_err(upstream)?;
        self.note_esi(&response);
        let status = response
            .error_for_status()
            .map_err(upstream)?
            .json::<Status>()
            .await
            .map_err(upstream)?;
        Ok(status.start_time)
    }

    pub fn note_esi(&self, response: &reqwest::Response) {
        if matches!(response.status().as_u16(), 420 | 429)
            || response
                .headers()
                .get("x-esi-error-limit-remain")
                .is_some_and(|v| v == "0")
        {
            pause(&self.esi_pause, response.headers(), 60);
        }
    }

    async fn table<T: DeserializeOwned + Send + 'static>(&self, name: &str) -> Api<Vec<T>> {
        let data = self
            .http
            .get(format!("{SDE}/{name}.jsonl"))
            .send()
            .await
            .map_err(upstream)?
            .error_for_status()
            .map_err(upstream)?
            .bytes()
            .await
            .map_err(upstream)?;
        tokio::task::spawn_blocking(move || {
            let reader: Box<dyn BufRead> = if data.starts_with(&[0x1f, 0x8b]) {
                Box::new(BufReader::new(flate2::read::GzDecoder::new(data.as_ref())))
            } else {
                Box::new(BufReader::new(data.as_ref()))
            };
            let mut items = Vec::new();
            for line in reader.lines() {
                let line = line.map_err(|_| Error::UPSTREAM)?;
                if !line.trim().is_empty() {
                    let item = serde_json::from_str(&line).map_err(|error| {
                        tracing::warn!(%error, "Cannot decode SDE record");
                        Error::UPSTREAM
                    })?;
                    items.push(item);
                }
            }
            Ok(items)
        })
        .await
        .map_err(|_| Error::INTERNAL)?
    }

    async fn catalog(&self) -> Api<Arc<Catalog>> {
        self.catalog
            .try_get_with((), async {
                let (systems, regions) = tokio::try_join!(
                    self.table::<SdeSystem>("mapSolarSystems"),
                    self.table::<SdeRegion>("mapRegions"),
                )?;
                let region_names: HashMap<_, _> =
                    regions.iter().map(|r| (r.id, &r.name.en)).collect();
                let known_space = systems
                    .iter()
                    .filter(|s| (30_000_000..31_000_000).contains(&s.id))
                    .filter_map(|s| Some((s.id, (*region_names.get(&s.region)?).clone())))
                    .collect();
                let regions: HashMap<_, _> =
                    regions.into_iter().map(|r| (r.id, r.wh_class)).collect();
                let empires = systems
                    .iter()
                    .filter_map(|s| Some((s.id, region_empire(s.region)?)))
                    .collect();
                let mut sorted: Vec<_> = systems
                    .into_iter()
                    .map(|s| {
                        let wh = s
                            .wh_class
                            .or_else(|| regions.get(&s.region).copied().flatten());
                        let class = if (31_000_000..32_000_000).contains(&s.id) {
                            wh.map_or_else(|| "WH".into(), |number| format!("C{number}"))
                        } else if s.region == 10_000_070 {
                            "POCH".into()
                        } else if s.security_status >= 0.45 {
                            "HS".into()
                        } else if s.security_status > 0.0 {
                            "LS".into()
                        } else {
                            "NS".into()
                        };
                        System {
                            id: s.id,
                            name: s.name.en,
                            security: s.security_status,
                            class,
                        }
                    })
                    .collect();
                sorted.sort_by_cached_key(|system| system.name.to_lowercase());
                let names = sorted
                    .iter()
                    .map(|system| system.name.to_lowercase())
                    .collect();
                let by_id = sorted.iter().enumerate().map(|(i, s)| (s.id, i)).collect();
                Ok(Arc::new(Catalog {
                    sorted,
                    names,
                    by_id,
                    empires,
                    regions: known_space,
                }))
            })
            .await
            .map_err(|e: Arc<Error>| (*e).clone())
    }

    pub async fn system(&self, id: i64) -> Api<System> {
        let catalog = self.catalog().await?;
        let index = catalog.by_id.get(&id).ok_or(Error::NOT_FOUND)?;
        Ok(catalog.sorted[*index].clone())
    }

    pub async fn has_gate(&self, from: i64, to: i64) -> Api<bool> {
        if from == to || is_wormhole(from) || is_wormhole(to) {
            return Ok(false);
        }
        Ok(self
            .gates()
            .await?
            .graph
            .get(&from)
            .is_some_and(|targets| targets.binary_search(&to).is_ok()))
    }

    async fn gates(&self) -> Api<Arc<Stargates>> {
        self.gates
            .try_get_with((), async {
                let gates = self.table::<SdeStargate>("mapStargates").await?;
                let mut network = Stargates::default();
                for gate in gates {
                    if let Some(position) = gate.position {
                        network
                            .positions
                            .insert((gate.origin, gate.destination.system), position);
                    }
                    network
                        .graph
                        .entry(gate.origin)
                        .or_default()
                        .push(gate.destination.system);
                }
                for adjacent in network.graph.values_mut() {
                    adjacent.sort_unstable();
                    adjacent.dedup();
                }
                Ok(Arc::new(network))
            })
            .await
            .map_err(|error: Arc<Error>| (*error).clone())
    }

    pub async fn map_routes(
        &self,
        mut input: MapRouteInput,
        include_thera: bool,
    ) -> Api<Arc<Vec<MapRoute>>> {
        let scout = async {
            if include_thera && (!input.avoid_wormholes || is_wormhole(input.origin)) {
                self.thera_connections(&input.connections).await
            } else {
                thera::Feed::Off
            }
        };
        let lawless = self.lawless.get_with((), async {
            let result = async {
                self.http
                    .get("https://www.eveonline.com/api/warzone/insurgency")
                    .timeout(Duration::from_secs(3))
                    .send()
                    .await?
                    .error_for_status()?
                    .json::<Vec<Campaign>>()
                    .await
            }
            .await;
            match result {
                Ok(campaigns) => Some(lawless_systems(campaigns)),
                Err(error) => {
                    tracing::warn!(%error, "Lawless status unavailable");
                    None
                }
            }
        });
        let (lawless, feed) = tokio::join!(lawless, scout);
        input.scout = feed;
        self.routes_with_status(input, lawless).await
    }

    async fn routes_with_status(
        &self,
        input: MapRouteInput,
        lawless: Lawless,
    ) -> Api<Arc<Vec<MapRoute>>> {
        self.map_routes
            .try_get_with((input.clone(), lawless.clone()), async {
                let (catalog, gates) = tokio::try_join!(self.catalog(), self.gates())?;
                let additional = mapped_connections(&input);
                let parents = shortest_routes(&gates.graph, &additional, &input);
                let risk = |id: i64| {
                    let high_sec = catalog
                        .by_id
                        .get(&id)
                        .is_some_and(|&index| catalog.sorted[index].class == "HS");
                    let affected = lawless.as_ref().is_some_and(|ids| ids.contains(&id));
                    (!high_sec || affected, affected)
                };
                let system = |id| {
                    catalog
                        .by_id
                        .get(&id)
                        .map(|index| catalog.sorted[*index].clone())
                };
                let path_to = |tree: &HashMap<i64, i64>, target: i64| {
                    if !tree.contains_key(&target) {
                        return None;
                    }
                    let mut path = Vec::new();
                    let mut cursor = target;
                    loop {
                        path.push(system(cursor).unwrap_or_else(|| System {
                            id: cursor,
                            name: cursor.to_string(),
                            class: "?".into(),
                            security: 0.0,
                        }));
                        if cursor == input.origin {
                            break;
                        }
                        cursor = tree[&cursor];
                    }
                    path.reverse();
                    let mut steps = gates.steps(path);
                    input.scout.annotate(&mut steps);
                    Some(steps)
                };
                let mut targets = input.targets.clone();
                if let Some(band) = input.nearest {
                    // Rank before materializing paths and computing Safe alternatives.
                    targets.retain(|id| {
                        parents.contains_key(id)
                            && catalog.by_id.get(id).is_some_and(|&index| {
                                let class = &catalog.sorted[index].class;
                                match band {
                                    DestinationBand::All => true,
                                    DestinationBand::High => class == "HS",
                                    DestinationBand::Low => class == "LS",
                                }
                            })
                    });
                    targets.sort_by_cached_key(|&id| {
                        let hops = std::iter::successors(Some(id), |s| parents.get(s).copied())
                            .take_while(|&s| s != input.origin)
                            .count();
                        (hops, id)
                    });
                    targets.truncate(5);
                }
                let mut routes: Vec<_> = targets
                    .into_iter()
                    .filter_map(|target| {
                        Some(MapRoute {
                            destination: system(target)?,
                            path: path_to(&parents, target),
                            safe_path: None,
                            lawless: lawless.clone(),
                            thera_unavailable: input.scout == thera::Feed::Unavailable,
                        })
                    })
                    .collect();
                // A shortest path with only HS intermediate stops is already optimal.
                let pending = routes
                    .iter()
                    .filter_map(|route| {
                        let path = route.path.as_ref()?;
                        path.iter()
                            .skip(1)
                            .take(path.len().saturating_sub(2))
                            .any(|s| risk(s.system.id).0)
                            .then_some(route.destination.id)
                    })
                    .collect::<HashSet<_>>();
                if !pending.is_empty() {
                    let safe = safer_routes(
                        &gates.graph,
                        &additional,
                        input.origin,
                        pending.clone(),
                        risk,
                    );
                    for route in routes
                        .iter_mut()
                        .filter(|r| pending.contains(&r.destination.id))
                    {
                        if let Some(path) = &route.path {
                            // Compare the actual hops, not just the two jump counts.
                            if path.windows(2).any(|pair| {
                                safe.get(&pair[1].system.id) != Some(&pair[0].system.id)
                            }) {
                                route.safe_path = path_to(&safe, route.destination.id);
                            }
                        }
                    }
                }
                Ok(Arc::new(routes))
            })
            .await
            .map_err(|error: Arc<Error>| (*error).clone())
    }

    async fn weather(&self) -> Api<Arc<Weather>> {
        self.weather
            .try_get_with((), async {
                let suns = self.table::<SecondarySun>("mapSecondarySuns").await?;
                let effects = suns
                    .into_iter()
                    .filter_map(|sun| {
                        let name = match sun.kind {
                            30574 => "Magnetar",
                            30575 => "Black Hole",
                            30576 => "Red Giant",
                            30577 => "Pulsar",
                            30669 => "Wolf-Rayet",
                            30670 => "Cataclysmic Variable",
                            _ => return None,
                        };
                        Some((sun.system, name))
                    })
                    .collect();
                Ok(Arc::new(effects))
            })
            .await
            .map_err(|error: Arc<Error>| (*error).clone())
    }

    pub async fn ship(&self, id: i64) -> Api<Arc<Ship>> {
        self.types
            .try_get_with(id, async {
                let _permit = self
                    .public_slots
                    .acquire()
                    .await
                    .map_err(|_| Error::INTERNAL)?;
                let item: SdeShip = self
                    .http
                    .get(format!("{SDE}/types/{id}.json"))
                    .send()
                    .await
                    .map_err(upstream)?
                    .error_for_status()
                    .map_err(upstream)?
                    .json()
                    .await
                    .map_err(upstream)?;
                Ok(Arc::new(Ship {
                    name: item.name.en,
                    mass_t: item.mass.map(|kg| (kg / 1000.0).round() as i64),
                }))
            })
            .await
            .map_err(|e: Arc<Error>| (*e).clone())
    }
}

pub fn is_wormhole(system: i64) -> bool {
    (31_000_000..32_000_000).contains(&system)
}

fn mapped_connections(input: &MapRouteInput) -> GateGraph {
    let mut additional = GateGraph::new();
    // Once a route reaches K-space it may only follow gates in avoidance mode.
    // Directed arcs let both route algorithms share that rule.
    let mut add = |from, to| {
        if !input.avoid_wormholes || is_wormhole(from) {
            additional.entry(from).or_default().push(to);
        }
    };
    for (a, b) in input.connections.iter().copied().chain(input.scout.pairs()) {
        add(a, b);
        add(b, a);
    }
    additional
}

fn shortest_routes(
    gates: &GateGraph,
    additional: &GateGraph,
    input: &MapRouteInput,
) -> HashMap<i64, i64> {
    use std::{collections::VecDeque, collections::hash_map::Entry};
    let mut queue = VecDeque::from([input.origin]);
    let mut parents = HashMap::from([(input.origin, input.origin)]);
    let mut pending: HashSet<_> = input.targets.iter().copied().collect();
    pending.remove(&input.origin);
    while let Some(system) = queue.pop_front() {
        if pending.is_empty() {
            break;
        }
        for &next in additional
            .get(&system)
            .into_iter()
            .chain(gates.get(&system))
            .flatten()
        {
            if let Entry::Vacant(entry) = parents.entry(next) {
                entry.insert(system);
                pending.remove(&next);
                queue.push_back(next);
            }
        }
    }
    parents
}

fn safer_routes(
    gates: &GateGraph,
    additional: &GateGraph,
    origin: i64,
    mut pending: HashSet<i64>,
    risk_of: impl Fn(i64) -> (bool, bool),
) -> HashMap<i64, i64> {
    use std::{cmp::Reverse, collections::BinaryHeap, collections::hash_map::Entry};
    // Minimize unsafe arrivals, then lawless arrivals, then total jumps.
    let mut queue = BinaryHeap::from([Reverse((0usize, 0usize, 0usize, origin))]);
    let mut parents = HashMap::from([(origin, origin)]);
    while let Some(Reverse((risk, lawless, hops, system))) = queue.pop() {
        if pending.is_empty() {
            break;
        }
        for &next in additional
            .get(&system)
            .into_iter()
            .chain(gates.get(&system))
            .flatten()
        {
            // Every incoming edge to a given system costs the same, so the first
            // settled predecessor already gives its optimal route.
            if let Entry::Vacant(entry) = parents.entry(next) {
                entry.insert(system);
                pending.remove(&next);
                let (unsafe_jump, affected) = risk_of(next);
                queue.push(Reverse((
                    risk + usize::from(unsafe_jump),
                    lawless + usize::from(affected),
                    hops + 1,
                    next,
                )));
            }
        }
    }
    parents
}

#[cfg(test)]
mod route_tests {
    use super::*;

    #[test]
    fn warp_between_two_gates_uses_only_local_coordinates() {
        let au = 149_597_870_700.0;
        let gates = Stargates {
            graph: GateGraph::from([(1, vec![2]), (2, vec![1, 3]), (3, vec![2]), (4, vec![5])]),
            positions: HashMap::from([
                (
                    (2, 1),
                    Position {
                        x: au,
                        y: -3.0 * au,
                        z: 0.0,
                    },
                ),
                (
                    (2, 3),
                    Position {
                        x: au,
                        y: 0.0,
                        z: 4.0 * au,
                    },
                ),
            ]),
        };
        let path = gates.steps(
            (1..=5)
                .map(|id| System {
                    id,
                    name: id.to_string(),
                    class: "LS".into(),
                    security: 0.3,
                })
                .collect(),
        );
        assert_eq!(
            path.iter().map(|s| s.via_gate).collect::<Vec<_>>(),
            [false, true, true, false, true]
        );
        assert_eq!(
            path.iter().map(|s| s.warp_au).collect::<Vec<_>>(),
            [None, None, Some(5.0), None, None]
        );
        assert_eq!(serde_json::to_value(&path[2]).unwrap()["id"], 3);
    }

    #[tokio::test]
    async fn nearest_destinations_respect_band_map_links_and_cache_key() -> Api<()> {
        let systems = (1..=10)
            .map(|id| System {
                id,
                name: id.to_string(),
                class: if id == 2 { "LS" } else { "HS" }.into(),
                security: if id == 2 { 0.3 } else { 0.8 },
            })
            .collect();
        let gates = (2..9).map(|id| (id, vec![id + 1])).collect();
        let eve = Eve::offline_with_systems(systems, gates).await;
        let mut input = MapRouteInput {
            origin: 1,
            targets: (2..=10).rev().collect(),
            connections: vec![(1, 2), (1, 8)],
            nearest: Some(DestinationBand::All),
            ..Default::default()
        };
        for (band, expected) in [
            (DestinationBand::All, vec![2, 8, 3, 9, 4]),
            (DestinationBand::High, vec![8, 3, 9, 4, 5]),
            (DestinationBand::Low, vec![2]),
        ] {
            input.nearest = Some(band);
            let routes = eve.routes_with_status(input.clone(), None).await?;
            assert_eq!(
                routes.iter().map(|r| r.destination.id).collect::<Vec<_>>(),
                expected
            );
        }
        input.nearest = None;
        let custom = eve.routes_with_status(input, None).await?;
        assert_eq!(custom.len(), 9);
        assert!(custom[0].path.is_none());
        Ok(())
    }

    #[tokio::test]
    async fn lawless_changes_safe_but_not_short_and_expires_from_cached_routes() -> Api<()> {
        let campaigns = serde_json::from_value(json!([
            {"state":"ACTIVE","insurgencies":[
                {"solarSystem":{"id":2},"corruptionState":5},
                {"solarSystem":{"id":3},"corruptionState":4}
            ]},
            {"state":"ENDED","insurgencies":[{"solarSystem":{"id":4},"corruptionState":5}]}
        ]))
        .unwrap();
        let ids = lawless_systems(campaigns);
        assert_eq!(ids, vec![2]);
        let systems = (1..=5)
            .map(|id| System {
                id,
                name: id.to_string(),
                class: "HS".into(),
                security: 0.6,
            })
            .collect();
        let eve = Eve::offline_with_systems(
            systems,
            GateGraph::from([(1, vec![2, 3]), (2, vec![5]), (3, vec![4]), (4, vec![5])]),
        )
        .await;
        let input = MapRouteInput {
            origin: 1,
            targets: vec![5],
            nearest: None,
            connections: vec![],
            ..Default::default()
        };
        let active = eve.routes_with_status(input.clone(), Some(ids)).await?;
        assert_eq!(active[0].path.as_ref().unwrap()[1].system.id, 2);
        assert_eq!(active[0].safe_path.as_ref().unwrap()[1].system.id, 3);
        for status in [None, Some(vec![])] {
            let normal = eve
                .routes_with_status(input.clone(), status.clone())
                .await?;
            assert_eq!(normal[0].lawless, status);
            assert!(normal[0].safe_path.is_none());
            assert_eq!(normal[0].path.as_ref().unwrap()[1].system.id, 2);
        }
        Ok(())
    }

    #[test]
    fn safe_prefers_high_sec_then_fewer_jumps_even_with_a_wormhole_origin() {
        let gates = GateGraph::from([
            (10, vec![11, 12, 13]),
            (11, vec![20, 21]),
            (12, vec![14, 21]),
            (14, vec![20]),
            (13, vec![15]),
            (15, vec![16]),
            (16, vec![20]),
            (20, vec![22]),
        ]);
        let input = MapRouteInput {
            origin: 1,
            targets: vec![20, 21, 22, 99],
            nearest: None,
            connections: vec![(10, 1)],
            ..Default::default()
        };
        let extra = mapped_connections(&input);
        let short = shortest_routes(&gates, &extra, &input);
        let safe = safer_routes(
            &gates,
            &extra,
            1,
            input.targets.iter().copied().collect(),
            |id| (matches!(id, 11 | 22), false),
        );
        assert_eq!(short[&20], 11);
        assert_eq!(safe[&20], 14);
        assert_eq!(short[&21], 11);
        assert_eq!(safe[&21], 12);
        assert_eq!(safe[&22], 20);
        assert_eq!(safe[&10], 1);
        assert!(!safe.contains_key(&99));
    }

    #[test]
    fn a_wormhole_opens_routes_to_multiple_destinations() {
        let gates = GateGraph::from([(20, vec![30, 40]), (30, vec![31]), (40, vec![31])]);
        let mut input = MapRouteInput {
            origin: 1,
            targets: vec![30, 31, 40, 50],
            nearest: None,
            connections: vec![(1, 2), (2, 20)],
            ..Default::default()
        };
        let additional = mapped_connections(&input);
        let parents = shortest_routes(&gates, &additional, &input);
        assert_eq!(parents.get(&20), Some(&2));
        assert_eq!(parents.get(&30), Some(&20));
        assert_eq!(parents.get(&40), Some(&20));
        assert_eq!(parents.get(&31), Some(&30));
        assert!(!parents.contains_key(&50));
        input.origin = 20;
        input.targets = vec![1];
        assert_eq!(
            shortest_routes(&gates, &additional, &input).get(&1),
            Some(&2)
        );
    }
}

pub async fn weather(State(app): State<App>, headers: HeaderMap) -> Api<Json<Arc<Weather>>> {
    auth::user(&app, &headers).await?;
    Ok(Json(app.eve.weather().await?))
}

pub async fn location(
    State(app): State<App>,
    headers: HeaderMap,
    Path(system): Path<i64>,
) -> Api<Json<Arc<SystemLocation>>> {
    auth::user(&app, &headers).await?;
    // Keep geography independent of the catalog used by tracking and routing.
    let locations = app
        .eve
        .locations
        .try_get_with((), async {
            let (constellations, regions) = tokio::try_join!(
                app.eve.table::<SdeConstellation>("mapConstellations"),
                app.eve.table::<SdeRegion>("mapRegions"),
            )?;
            let names: HashMap<_, _> = regions.into_iter().map(|r| (r.id, r.name.en)).collect();
            let mut index = Locations::new();
            for group in constellations {
                let Some(region) = names.get(&group.region) else {
                    continue;
                };
                let location = Arc::new(SystemLocation {
                    constellation: group.name.en,
                    region: region.clone(),
                });
                for id in group.systems {
                    index.insert(id, location.clone());
                }
            }
            Ok(Arc::new(index))
        })
        .await
        .map_err(|e: Arc<Error>| (*e).clone())?;
    locations
        .get(&system)
        .cloned()
        .map(Json)
        .ok_or(Error::NOT_FOUND)
}

#[derive(Deserialize)]
pub struct Search {
    q: String,
}

pub async fn search(
    State(app): State<App>,
    headers: HeaderMap,
    Query(query): Query<Search>,
) -> Api<Json<Vec<System>>> {
    auth::user(&app, &headers).await?;
    let q = crate::maps::clean(&query.q, 64, false)?.to_lowercase();
    if q.is_empty() {
        return Ok(Json(Vec::new()));
    }
    let catalog = app.eve.catalog().await?;
    Ok(Json(catalog.search(&q)))
}

impl Catalog {
    fn search(&self, q: &str) -> Vec<System> {
        if let Ok(id) = q.parse::<i64>()
            && let Some(index) = self.by_id.get(&id)
        {
            return vec![self.sorted[*index].clone()];
        }
        // Sorted names give exact matches first. Only scan for substrings if
        // the contiguous prefix range didn't already fill the result list.
        let start = self.names.partition_point(|name| name.as_str() < q);
        self.names[start..]
            .iter()
            .zip(&self.sorted[start..])
            .take_while(|(name, _)| name.starts_with(q))
            .chain(
                self.names
                    .iter()
                    .zip(&self.sorted)
                    .filter(|(name, _)| !name.starts_with(q) && name.contains(q)),
            )
            .take(14)
            .map(|(_, system)| system.clone())
            .collect()
    }
}

#[test]
fn empire_regions_have_a_faction() {
    // The Forge, Khanid, Placid, Heimatar, Syndicate, Pochven and Exordium.
    let regions = [
        10_000_002, 10_000_049, 10_000_048, 10_000_030, 10_000_041, 10_000_070, 10_001_004,
    ];
    let expected = [
        Some("caldari"),
        Some("amarr"),
        Some("gallente"),
        Some("minmatar"),
        None,
        None,
        None,
    ];
    assert_eq!(regions.map(region_empire), expected);
}

#[test]
fn system_search_ranks_exact_then_prefix_then_infix() {
    let names = ["ajita", "j155650", "jita", "jitan", "xjita"].map(String::from);
    let catalog = Catalog {
        sorted: names
            .iter()
            .enumerate()
            .map(|(i, name)| System {
                id: i as i64 + 100,
                name: name.clone(),
                class: "HS".into(),
                security: 0.9,
            })
            .collect(),
        names: names.into(),
        by_id: HashMap::from([(102, 2)]),
        empires: HashMap::new(),
        regions: HashMap::new(),
    };
    let ids = |q| {
        catalog
            .search(q)
            .into_iter()
            .map(|s| s.id)
            .collect::<Vec<_>>()
    };
    assert_eq!(ids("jita"), [102, 103, 100, 104]);
    assert_eq!(ids("5565"), [101]);
    assert_eq!(ids("102"), [102]);
    assert!(ids("missing").is_empty());
}

#[derive(Clone, Copy, Eq, Hash, PartialEq, Deserialize, Serialize, Default)]
pub enum Preference {
    #[default]
    Shorter,
    Safer,
    LessSecure,
}

#[derive(Deserialize)]
pub struct RouteQuery {
    from: i64,
    to: i64,
    #[serde(default)]
    preference: Preference,
}

#[derive(Deserialize)]
struct EsiRoute {
    route: Vec<i64>,
}

#[derive(Serialize)]
pub struct Route {
    systems: Vec<System>,
    jumps: usize,
    fetched_at: i64,
}

pub async fn route(
    State(app): State<App>,
    headers: HeaderMap,
    Query(q): Query<RouteQuery>,
) -> Api<Json<Arc<Route>>> {
    auth::user(&app, &headers).await?;
    let eve = &app.eve;
    let result = eve
        .routes
        .try_get_with((q.from, q.to, q.preference), async {
            let catalog = eve.catalog().await?;
            let known = |id| catalog.by_id.get(&id).map(|index| &catalog.sorted[*index]);
            let from = known(q.from).ok_or(Error::NOT_FOUND)?;
            let to = known(q.to).ok_or(Error::NOT_FOUND)?;
            if [&from.class, &to.class]
                .iter()
                .any(|class| class.starts_with('C') || class.as_str() == "WH")
            {
                return Err(Error(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "Выберите выход в известный космос",
                ));
            }
            let ids = if q.from == q.to {
                vec![q.from]
            } else {
                let _permit = eve
                    .public_slots
                    .acquire()
                    .await
                    .map_err(|_| Error::INTERNAL)?;
                let resp = eve
                    .esi(
                        reqwest::Method::POST,
                        &format!("/route/{}/{}", q.from, q.to),
                    )?
                    .json(&json!({ "preference": q.preference }))
                    .send()
                    .await
                    .map_err(upstream)?;
                eve.note_esi(&resp);
                if resp.status() == StatusCode::NOT_FOUND {
                    return Err(Error(StatusCode::NOT_FOUND, "ESI не нашёл маршрут"));
                }
                resp.error_for_status()
                    .map_err(upstream)?
                    .json::<EsiRoute>()
                    .await
                    .map_err(upstream)?
                    .route
            };
            if ids.first() != Some(&q.from) || ids.last() != Some(&q.to) {
                return Err(Error::UPSTREAM);
            }
            let jumps = ids.len().saturating_sub(1);
            let systems = ids
                .into_iter()
                .map(|id| {
                    known(id).cloned().unwrap_or(System {
                        id,
                        name: id.to_string(),
                        class: "?".into(),
                        security: 0.0,
                    })
                })
                .collect();
            Ok(Arc::new(Route {
                systems,
                jumps,
                fetched_at: now(),
            }))
        })
        .await
        .map_err(|e: Arc<Error>| (*e).clone())?;
    Ok(Json(result))
}

#[derive(Clone, Deserialize)]
struct KillParticipant {
    character_id: Option<i64>,
    corporation_id: Option<i64>,
    alliance_id: Option<i64>,
    #[serde(default)]
    ship_type_id: i64,
    #[serde(default)]
    final_blow: bool,
}
#[derive(Clone, Deserialize)]
struct Zkb {
    #[serde(rename = "totalValue")]
    total_value: f64,
}
#[derive(Clone, Deserialize)]
struct Zkill {
    killmail_id: i64,
    killmail_time: String,
    solar_system_id: i64,
    victim: KillParticipant,
    #[serde(default)]
    attackers: Vec<KillParticipant>,
    zkb: Zkb,
}
impl Zkill {
    fn killer(&self) -> Option<&KillParticipant> {
        self.attackers.iter().find(|attacker| attacker.final_blow)
    }

    fn participant_ids(&self) -> impl Iterator<Item = i64> {
        std::iter::once(&self.victim)
            .chain(self.killer())
            .flat_map(|p| [p.character_id, p.corporation_id, p.alliance_id])
            .flatten()
            .filter(|&id| id > 0)
    }
}

#[test]
fn kill_feed_uses_final_blow_and_recorded_affiliations() {
    let mut report: Zkill = serde_json::from_value(json!({
        "killmail_id": 1, "killmail_time": "2026-01-01T10:00:00Z", "solar_system_id": 30000142,
        "victim": {"ship_type_id": 587, "character_id": 10, "corporation_id": 11, "alliance_id": 12},
        "attackers": [
            {"character_id": 99, "damage_done": 50000, "final_blow": false},
            {"character_id": 20, "corporation_id": 21, "alliance_id": 22, "damage_done": 1, "final_blow": true}
        ],
        "zkb": {"totalValue": 13000000.0}
    })).unwrap();
    assert_eq!(
        report.participant_ids().collect::<Vec<_>>(),
        [10, 11, 12, 20, 21, 22]
    );
    report.attackers.pop();
    assert!(report.killer().is_none());
    report.victim.character_id = None;
    report.victim.alliance_id = None;
    assert_eq!(report.participant_ids().collect::<Vec<_>>(), [11]);
}

#[derive(Deserialize, Serialize)]
struct EsiName {
    id: i64,
    name: String,
}

#[derive(Serialize)]
struct KillAffiliation {
    corporation: Option<EsiName>,
    alliance: Option<EsiName>,
}

impl Eve {
    async fn kill_page(&self, system: i64, page: u32) -> Api<Vec<Zkill>> {
        let _permit = self
            .kill_slot
            .acquire()
            .await
            .map_err(|_| Error::INTERNAL)?;
        if self.kill_pause.load(Ordering::Relaxed) > now() {
            return Err(Error::UPSTREAM);
        }
        if self.last_kill_request.load(Ordering::Relaxed) == now() {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        self.last_kill_request.store(now(), Ordering::Relaxed);
        let response = self
            .http
            .get(format!(
                "https://zkillboard.com/api/solarSystemID/{system}/pastSeconds/86400/page/{page}/"
            ))
            .send()
            .await
            .map_err(upstream)?;
        if response.status() == StatusCode::TOO_MANY_REQUESTS
            || response.headers().contains_key("retry-after")
        {
            pause(&self.kill_pause, response.headers(), 120);
        }
        response
            .error_for_status()
            .map_err(upstream)?
            .json()
            .await
            .map_err(upstream)
    }

    async fn kill_name(&self, id: Option<i64>) -> Option<EsiName> {
        let id = id.filter(|&id| id > 0)?;
        let name = self
            .names
            .get(&id)
            .await
            .unwrap_or_else(|| format!("#{id}"));
        Some(EsiName { id, name })
    }

    async fn kill_affiliation(&self, pilot: &KillParticipant) -> KillAffiliation {
        KillAffiliation {
            corporation: self.kill_name(pilot.corporation_id).await,
            alliance: self.kill_name(pilot.alliance_id).await,
        }
    }

    async fn alliance_ticker(&self, id: i64) -> Option<String> {
        #[derive(Deserialize)]
        struct Alliance {
            ticker: String,
        }
        self.alliance_tickers
            .try_get_with(id, async {
                let _permit = self
                    .public_slots
                    .acquire()
                    .await
                    .map_err(|_| Error::INTERNAL)?;
                let response = self
                    .esi(reqwest::Method::GET, &format!("/alliances/{id}"))?
                    .timeout(Duration::from_secs(4))
                    .send()
                    .await
                    .map_err(upstream)?;
                self.note_esi(&response);
                let data = response
                    .error_for_status()
                    .map_err(upstream)?
                    .json::<Alliance>()
                    .await
                    .map_err(upstream)?;
                Ok::<_, Error>(data.ticker)
            })
            .await
            .ok()
    }
}

#[derive(Serialize)]
struct Kill {
    id: i64,
    time: String,
    victim: Option<String>,
    victim_org: KillAffiliation,
    killer: Option<String>,
    killer_org: Option<KillAffiliation>,
    killer_ticker: Option<String>,
    ship: Option<String>,
    ship_id: i64,
    isk: f64,
}
#[derive(Serialize)]
pub struct KillFeed {
    kills: Vec<Kill>,
    // Keep timestamps beyond the twelve enriched rows for both rolling counters.
    times: Vec<String>,
    fetched_at: i64,
}

#[derive(Clone, Default)]
struct KillPages {
    seen: HashSet<i64>,
    times: Vec<String>,
    latest: Vec<Zkill>,
}

impl KillPages {
    fn add(&mut self, system: i64, mut rows: Vec<Zkill>) -> bool {
        // Pages can overlap when new reports arrive during a lookup.
        let full = rows.len() == 200;
        rows.retain(|row| row.solar_system_id == system && self.seen.insert(row.killmail_id));
        if rows.is_empty() {
            return false;
        }
        self.times
            .extend(rows.iter().map(|row| row.killmail_time.clone()));
        self.latest.extend(rows);
        self.latest
            .sort_unstable_by(|a, b| b.killmail_time.cmp(&a.killmail_time));
        self.latest.truncate(12);
        full
    }
}

#[test]
fn kill_pages_count_unique_reports_and_keep_only_latest_details() {
    let report = |id: i64, system: i64| -> Zkill {
        serde_json::from_value(json!({
            "killmail_id": id, "killmail_time": format!("2026-01-01T10:{:02}:{:02}Z", id / 60, id % 60),
            "solar_system_id": system, "victim": {"ship_type_id": 587}, "zkb": {"totalValue": 0}
        })).unwrap()
    };
    let mut pages = KillPages::default();
    assert!(pages.add(42, (1..=200).map(|id| report(id, 42)).collect()));
    assert!(!pages.add(42, vec![report(1, 42), report(0, 42), report(201, 99)]));
    assert_eq!(pages.times.len(), 201);
    assert_eq!(pages.latest.len(), 12);
    assert_eq!(pages.latest[0].killmail_id, 200);
    assert_eq!(pages.latest[11].killmail_id, 189);
    assert!(!pages.add(42, (1..=200).map(|id| report(id, 42)).collect()));
}

pub async fn kills(
    State(app): State<App>,
    Path(system): Path<i64>,
    headers: HeaderMap,
) -> Api<Json<Arc<KillFeed>>> {
    auth::user(&app, &headers).await?;
    let eve = &app.eve;
    let live = eve.recent_kills.lock().unwrap().in_system(system, now());
    let newest = live.last().map_or(0, |report| report.killmail_id);
    let result = eve
        .kills
        .try_get_with((system, newest), async {
            eve.system(system).await?;
            let listed = eve
                .kill_pages
                .try_get_with(system, async {
                    let mut reports = KillPages::default();
                    for page in 1..=100 {
                        if !reports.add(system, eve.kill_page(system, page).await?) {
                            break;
                        }
                    }
                    Ok::<_, Error>(Arc::new(reports))
                })
                .await
                .map_err(|e: Arc<Error>| (*e).clone())?;
            let mut reports = (*listed).clone();
            reports.add(system, live);
            let KillPages {
                times, latest: raw, ..
            } = reports;
            let mut missing = Vec::new();
            for id in raw.iter().flat_map(Zkill::participant_ids) {
                if !missing.contains(&id) && !eve.names.contains_key(&id) {
                    missing.push(id);
                }
            }
            if !missing.is_empty() {
                eve.resolve_names(&missing).await;
            }
            let mut jobs = tokio::task::JoinSet::new();
            for (index, row) in raw.into_iter().enumerate() {
                let eve = app.eve.clone();
                jobs.spawn(async move {
                    // Use affiliations recorded at the time of the kill, even if a pilot moved.
                    let victim = eve.kill_name(row.victim.character_id).await.map(|p| p.name);
                    let victim_org = eve.kill_affiliation(&row.victim).await;
                    let (killer, killer_org) = if let Some(pilot) = row.killer() {
                        let name = eve.kill_name(pilot.character_id).await.map(|p| p.name);
                        (name, Some(eve.kill_affiliation(pilot).await))
                    } else {
                        (None, None)
                    };
                    let (ship, killer_ticker) =
                        tokio::join!(eve.ship(row.victim.ship_type_id), async {
                            let alliance = killer_org.as_ref()?.alliance.as_ref()?;
                            eve.alliance_ticker(alliance.id).await
                        });
                    (
                        index,
                        Kill {
                            id: row.killmail_id,
                            time: row.killmail_time,
                            victim,
                            victim_org,
                            killer,
                            killer_org,
                            killer_ticker,
                            ship: ship.ok().map(|ship| ship.name.clone()),
                            ship_id: row.victim.ship_type_id,
                            isk: row.zkb.total_value,
                        },
                    )
                });
            }
            let mut indexed = Vec::new();
            while let Some(result) = jobs.join_next().await {
                indexed.push(result.map_err(|_| Error::INTERNAL)?);
            }
            indexed.sort_unstable_by_key(|(i, _)| *i);
            Ok(Arc::new(KillFeed {
                kills: indexed.into_iter().map(|(_, row)| row).collect(),
                times,
                fetched_at: now(),
            }))
        })
        .await
        .map_err(|e: Arc<Error>| (*e).clone())?;
    Ok(Json(result))
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Entity {
    pub id: i64,
    pub name: String,
    #[serde(rename = "kind", alias = "category")]
    pub kind: String,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct DirectoryMatches {
    characters: Vec<EsiName>,
    corporations: Vec<EsiName>,
}

#[derive(Deserialize)]
pub struct Affiliation {
    pub character_id: i64,
    pub corporation_id: i64,
}

impl Eve {
    async fn lookup(&self, path: &str, body: impl Serialize) -> Api<reqwest::Response> {
        let _slot = self
            .public_slots
            .acquire()
            .await
            .map_err(|_| Error::INTERNAL)?;
        let response = self
            .esi(reqwest::Method::POST, path)?
            .json(&body)
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .map_err(upstream)?;
        self.note_esi(&response);
        Ok(response)
    }

    pub async fn affiliations(&self, ids: &[i64]) -> Api<Vec<Affiliation>> {
        self.lookup("/characters/affiliation", ids)
            .await?
            .error_for_status()
            .map_err(upstream)?
            .json()
            .await
            .map_err(upstream)
    }

    pub async fn directory(&self, query: &str) -> Api<Vec<Entity>> {
        let key = query.to_lowercase();
        let results = self
            .directory
            .try_get_with(key.clone(), async {
                if let Ok(id) = key.parse::<i64>() {
                    if id <= 0 {
                        return Err(Error::BAD);
                    }
                    let response = self.lookup("/universe/names", [id]).await?;
                    if response.status() == StatusCode::NOT_FOUND {
                        return Ok(Vec::new());
                    }
                    let mut entries: Vec<Entity> = response
                        .error_for_status()
                        .map_err(upstream)?
                        .json()
                        .await
                        .map_err(upstream)?;
                    entries.retain(|e| {
                        e.id == id && matches!(e.kind.as_str(), "character" | "corporation")
                    });
                    return Ok(entries);
                }
                let response = self.lookup("/universe/ids", [query]).await?;
                if response.status() == StatusCode::NOT_FOUND {
                    return Ok(Vec::new());
                }
                let found: DirectoryMatches = response
                    .error_for_status()
                    .map_err(upstream)?
                    .json()
                    .await
                    .map_err(upstream)?;
                let mut entries = Vec::new();
                for (kind, names) in [
                    ("character", found.characters),
                    ("corporation", found.corporations),
                ] {
                    entries.extend(names.into_iter().map(|n| Entity {
                        id: n.id,
                        name: n.name,
                        kind: kind.into(),
                    }));
                }
                Ok(entries)
            })
            .await
            .map_err(|e: Arc<Error>| (*e).clone())?;
        if key.parse::<i64>().is_err() {
            for entity in &results {
                self.directory
                    .insert(entity.id.to_string(), vec![entity.clone()])
                    .await;
            }
        }
        Ok(results)
    }
}

impl Eve {
    async fn resolve_names(&self, ids: &[i64]) {
        let Ok(_permit) = self.public_slots.acquire().await else {
            return;
        };
        let Ok(request) = self.esi(reqwest::Method::POST, "/universe/names") else {
            return;
        };
        let Ok(response) = request.json(ids).send().await else {
            return;
        };
        self.note_esi(&response);
        if !response.status().is_success() {
            return;
        }
        if let Ok(names) = response.json::<Vec<EsiName>>().await {
            for name in names {
                self.names.insert(name.id, name.name).await;
            }
        }
    }
}

fn pause(slot: &AtomicI64, headers: &HeaderMap, fallback: i64) {
    let time = now();
    let delay = ["retry-after", "x-esi-error-limit-reset"]
        .into_iter()
        .find_map(|key| {
            let value = headers.get(key)?.to_str().ok()?;
            value.parse::<i64>().ok().or_else(|| {
                let date = httpdate::parse_http_date(value).ok()?;
                Some(date.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs() as i64 - time)
            })
        })
        .unwrap_or(fallback)
        .clamp(1, 3600);
    slot.fetch_max(time + delay, Ordering::Relaxed);
}
