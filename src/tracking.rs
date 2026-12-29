use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
};
use rusqlite::{Connection, OptionalExtension, named_params};
use serde::Deserialize;
use tokio::task::JoinSet;

use crate::{
    Api, App, Error,
    auth::{self, Sso},
    eve::{Ship, System, is_wormhole},
    maps::{self, Role},
    now,
};

pub async fn share(
    State(app): State<App>,
    Path((map, id)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Api<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| {
        let tx = db.transaction()?;
        // A pending invite allows only the sign-in character to opt in.
        if id == user {
            let member: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM effective_members WHERE map_id=? AND user_id=?)",
                (map, user),
                |r| r.get(0),
            )?;
            if !member {
                return Err(Error::NOT_FOUND);
            }
        } else {
            maps::access(&tx, map, user, Role::Guest)?;
            if required(&tx, map)? {
                return Err(Error(
                    StatusCode::CONFLICT,
                    "На карте отслеживается весь профиль",
                ));
            }
        }
        let owns: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM account_characters WHERE character_id=? AND user_id=?)",
            (id, user),
            |row| row.get(0),
        )?;
        if !owns {
            return Err(Error::NOT_FOUND);
        }
        let revoked: bool = tx.query_row(
            "SELECT status='revoked' FROM characters WHERE id=?",
            [id],
            |r| r.get(0),
        )?;
        if revoked {
            return Err(Error(
                StatusCode::CONFLICT,
                "Повторно войдите через EVE для отслеживания.",
            ));
        }
        if crate::history::by(&tx, user, || {
            Ok(tx.execute(
                "INSERT INTO tracked VALUES(?,?,?)
                 ON CONFLICT(map_id,character_id) DO UPDATE SET shared_by=excluded.shared_by
                 WHERE shared_by<>excluded.shared_by AND excluded.character_id=excluded.shared_by
                   AND EXISTS(SELECT 1 FROM tracking_required WHERE map_id=excluded.map_id)",
                (map, id, user),
            )?)
        })? != 0
        {
            maps::bump(&tx, map)?;
        }
        tx.commit()?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

fn required(db: &Connection, map: i64) -> Api<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM tracking_required WHERE map_id=?)",
        [map],
        |r| r.get(0),
    )?)
}

pub async fn unshare(
    State(app): State<App>,
    Path((map, id)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Api<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| {
        let tx = db.transaction()?;
        let role = maps::access(&tx, map, user, Role::Guest)?;
        let owners: Option<(i64, i64)> = tx
            .query_row(
                "SELECT t.shared_by,m.owner_id FROM map_tracking t
                 JOIN maps m ON m.id=t.map_id
                 WHERE t.map_id=? AND t.character_id=? AND (? OR t.shared_by=?)",
                (map, id, role != Role::Guest, user),
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (owner, map_owner) = owners.ok_or(Error::NOT_FOUND)?;
        // Only the creator's login is mandatory on an optional map. Keep
        // other admins from changing the creator's own sharing choices.
        if owner == map_owner && (id == owner || user != owner) {
            return Err(Error(
                StatusCode::FORBIDDEN,
                "Нельзя отключить отслеживание этого персонажа создателя",
            ));
        }
        if role < Role::Admin && owner != user {
            return Err(Error::FORBIDDEN);
        }
        if id != owner && required(&tx, map)? {
            return Err(Error(
                StatusCode::FORBIDDEN,
                "На этой карте нельзя отключить отдельного персонажа профиля",
            ));
        }
        crate::history::by(&tx, user, || {
            tx.execute(
                "DELETE FROM tracked WHERE map_id=? AND character_id=?",
                (map, id),
            )?;
            Ok(())
        })?;
        maps::bump(&tx, map)?;
        tx.commit()?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

#[derive(Deserialize)]
pub struct GroupSettings {
    characters: Vec<i64>,
    name: String,
}

pub async fn set_group(
    State(app): State<App>,
    headers: HeaderMap,
    axum::Json(settings): axum::Json<GroupSettings>,
) -> Api<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| {
        assign_group(db, user, &settings.characters, &settings.name)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

fn group_name(name: &str) -> Api<&str> {
    if name.chars().count() > 48 || name.chars().any(char::is_control) {
        return Err(Error::BAD);
    }
    let name = name.trim();
    if matches!(name.to_lowercase().as_str(), "без группы" | "ungrouped") {
        return Err(Error(
            StatusCode::BAD_REQUEST,
            "«Без группы» зарезервировано. Выберите другое название.",
        ));
    }
    Ok(name)
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum GroupEdit {
    Rename { name: String, new_name: String },
    Remove { name: String },
}

pub async fn edit_group(
    State(app): State<App>,
    headers: HeaderMap,
    axum::Json(edit): axum::Json<GroupEdit>,
) -> Api<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| {
        match edit {
            GroupEdit::Rename { name, new_name } => change_group(db, user, &name, Some(&new_name))?,
            GroupEdit::Remove { name } => change_group(db, user, &name, None)?,
        }
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

fn change_group(db: &mut Connection, user: i64, name: &str, new_name: Option<&str>) -> Api<()> {
    let tx = db.transaction()?;
    let changed = if let Some(new_name) = new_name {
        let new_name = group_name(new_name)?;
        if new_name.is_empty() {
            return Err(Error::BAD);
        }
        let taken: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM character_groups WHERE user_id=? AND name=? AND name<>?)",
            (user, new_name, name),
            |r| r.get(0),
        )?;
        if taken {
            return Err(Error(
                StatusCode::CONFLICT,
                "Группа с таким названием уже есть",
            ));
        }
        tx.execute(
            "UPDATE character_groups SET name=? WHERE user_id=? AND name=?",
            (new_name, user, name),
        )?
    } else {
        tx.execute(
            "DELETE FROM character_groups WHERE user_id=? AND name=?",
            (user, name),
        )?
    };
    if changed == 0 {
        return Err(Error::NOT_FOUND);
    }
    tx.commit()?;
    Ok(())
}

fn assign_group(db: &mut Connection, user: i64, characters: &[i64], name: &str) -> Api<()> {
    if characters.is_empty() {
        return Err(Error::BAD);
    }
    let name = group_name(name)?;
    let tx = db.transaction()?;
    for &id in characters {
        crate::waypoint::check_character(&tx, user, id)?;
        if name.is_empty() {
            clear_group(&tx, id, user)?;
        } else {
            tx.execute(
                "INSERT INTO character_groups(character_id,user_id,name) VALUES(?,?,?)
                 ON CONFLICT(character_id,user_id) DO UPDATE SET name=excluded.name",
                (id, user, name),
            )?;
        }
    }
    tx.commit()?;
    Ok(())
}

fn clear_group(db: &Connection, id: i64, user: i64) -> Api<()> {
    db.execute(
        "DELETE FROM character_groups WHERE character_id=? AND user_id=?",
        (id, user),
    )?;
    Ok(())
}

#[derive(Deserialize)]
pub struct GateSettings {
    enabled: bool,
}

pub async fn set_gates(
    State(app): State<App>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    axum::Json(settings): axum::Json<GateSettings>,
) -> Api<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| {
        let tx = db.transaction()?;
        let owns: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM account_characters WHERE character_id=? AND user_id=?)",
            (id, user),
            |r| r.get(0),
        )?;
        if !owns {
            return Err(Error::NOT_FOUND);
        }
        if settings.enabled {
            tx.execute(
                "INSERT OR IGNORE INTO gate_tracking(character_id,user_id) VALUES(?,?)",
                (id, user),
            )?;
        } else {
            clear_gate_tracking(&tx, id, user)?;
        }
        tx.commit()?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

fn clear_gate_tracking(db: &Connection, id: i64, user: i64) -> Api<()> {
    db.execute(
        "DELETE FROM gate_tracking WHERE character_id=? AND user_id=?",
        (id, user),
    )?;
    Ok(())
}

pub async fn unlink(
    State(app): State<App>,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Api<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| {
        let tx = db.transaction()?;
        crate::history::by(&tx, user, || detach_character(&tx, user, id))?;
        tx.commit()?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

fn detach_character(tx: &rusqlite::Transaction<'_>, user: i64, id: i64) -> Api<()> {
    let remaining: Option<i64> = tx
        .query_row(
            "SELECT user_id FROM account_characters WHERE character_id=? AND user_id<>?",
            (id, user),
            |r| r.get(0),
        )
        .optional()?;
    let owns: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM account_characters WHERE character_id=? AND user_id=?)",
        (id, user),
        |r| r.get(0),
    )?;
    if !owns {
        return Err(Error::NOT_FOUND);
    }
    bump_pilot_maps(tx, id)?;
    tx.execute(
        "DELETE FROM tracked WHERE character_id=? AND shared_by=?",
        (id, user),
    )?;
    clear_gate_tracking(tx, id, user)?;
    clear_group(tx, id, user)?;
    tx.execute(
        "DELETE FROM fit_grants WHERE character_id=? AND user_id=?",
        (id, user),
    )?;
    tx.execute(
        "DELETE FROM waypoint_grants WHERE character_id=? AND user_id=?",
        (id, user),
    )?;
    if let Some(other) = remaining {
        tx.execute("DELETE FROM login_characters WHERE character_id=?", [id])?;
        tx.execute("UPDATE characters SET user_id=? WHERE id=?", (other, id))?;
    } else {
        tx.execute("DELETE FROM characters WHERE id=?", [id])?;
    }
    Ok(())
}

pub fn migrate_tracking_accounts(db: &mut Connection) -> rusqlite::Result<()> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let migrated: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('tracked') WHERE name='shared_by')",
        [],
        |r| r.get(0),
    )?;
    if !migrated {
        tx.execute_batch(
            "ALTER TABLE tracked ADD COLUMN shared_by INTEGER REFERENCES users(id);
             UPDATE tracked SET shared_by=(SELECT user_id FROM characters WHERE id=tracked.character_id);
             INSERT INTO login_characters(character_id)
             SELECT c.id FROM characters c JOIN users u ON u.id=c.id
             WHERE c.user_id<>c.id AND u.owner_hash IS NOT NULL AND u.owner_hash<>'';"
        )?;
    }
    tx.commit()
}

pub fn migrate_ship_types(db: &mut Connection) -> rusqlite::Result<()> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let current: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('characters') WHERE name='ship_type_id')",
        [],
        |row| row.get(0),
    )?;
    if !current {
        tx.execute_batch("ALTER TABLE characters ADD COLUMN ship_type_id INTEGER;")?;
    }
    if !tx.column_exists(None, "characters", "ship_item_id")? {
        tx.execute_batch(
            "ALTER TABLE characters ADD COLUMN ship_item_id INTEGER;
                          ALTER TABLE characters ADD COLUMN ship_name TEXT;",
        )?;
    }
    if !tx.column_exists(None, "passages", "configured_mass")? {
        // Old rows lack a ship item ID. Only recognize a saved non-base
        // mass for the same pilot and hull, never a pending Cold default.
        tx.execute_batch(
            "ALTER TABLE passages ADD COLUMN configured_mass INTEGER NOT NULL DEFAULT 0;
             UPDATE passages AS p SET configured_mass=1
             WHERE p.source='esi'
               AND NOT EXISTS (SELECT 1 FROM roller_pending q WHERE q.passage_id=p.id)
               AND EXISTS (
                 SELECT 1 FROM characters c JOIN character_ships s ON s.character_id=c.id
                 WHERE c.name=p.character_name AND c.ship=p.ship AND c.ship_type_id=s.ship_type_id
                   AND c.ship_mass_t<>p.mass_t AND p.mass_t IN (s.mass_t,s.hot_mass_t)
               );",
        )?;
    }
    tx.commit()
}

// Include explicit rows even when revoking the login token has already
// removed the entire profile from map_tracking.
pub(crate) fn bump_pilot_maps(db: &Connection, id: i64) -> Api<()> {
    db.execute(
        "UPDATE maps SET revision=revision+1 WHERE id IN (
        SELECT map_id FROM map_tracking WHERE character_id=?1
        UNION SELECT map_id FROM tracked WHERE character_id=?1)",
        [id],
    )?;
    Ok(())
}

// Each tracker polls on its own schedule, so a slow pilot cannot hold back the rest.
// The limit bounds the load on ESI and the database, however many pilots are due.
const MAX_POLLS: usize = 16;
const TARGET_REFRESH: Duration = Duration::from_secs(5);

async fn targets(app: &App) -> Api<Vec<Target>> {
    app.db(|db| {
        let targets = db.prepare_cached("SELECT c.id,c.secret,c.system_id,c.online,CASE WHEN c.status='ok' THEN c.seen_at END,c.ship_type_id FROM characters c
            WHERE c.status<>'revoked' AND (c.id IN (SELECT character_id FROM map_tracking)
            OR EXISTS(SELECT 1 FROM account_characters a JOIN sessions s ON s.user_id=a.user_id
                      WHERE a.character_id=c.id AND s.expires>?))")?
            .query_map([now()], |r| Ok(Target { id:r.get(0)?,secret:r.get(1)?,system_id:r.get(2)?,online:r.get(3)?,seen_at:r.get(4)?,ship_type_id:r.get(5)? }))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(targets)
    }).await
}

// Trackers in `busy` are being polled and may hold a newer secret than `targets`.
// The next refresh checks them.
fn sync_targets(
    idle: &mut HashMap<i64, Tracker>,
    busy: &HashMap<tokio::task::Id, i64>,
    targets: Vec<Target>,
) {
    let mut previous = std::mem::take(idle);
    let busy: HashSet<i64> = busy.values().copied().collect();
    for target in targets {
        let id = target.id;
        if busy.contains(&id) {
            continue;
        }
        let tracker = previous
            .remove(&id)
            .filter(|tracker| tracker.target.secret == target.secret)
            .unwrap_or_else(|| Tracker::new(target));
        idle.insert(id, tracker);
    }
}

pub async fn run(app: App, sso: Arc<Sso>) {
    let mut idle = HashMap::<i64, Tracker>::new();
    let mut busy = HashMap::<tokio::task::Id, i64>::new();
    let mut jobs = JoinSet::<Tracker>::new();
    let mut refreshed: Option<Instant> = None;
    let mut timer = tokio::time::interval(Duration::from_secs(1));
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            _ = timer.tick() => {
                if refreshed.is_none_or(|time| time.elapsed() >= TARGET_REFRESH)
                    && let Ok(targets) = targets(&app).await
                {
                    sync_targets(&mut idle, &busy, targets);
                    refreshed = Some(Instant::now());
                }
            }
            Some(result) = jobs.join_next_with_id() => match result {
                Ok((job, tracker)) => {
                    busy.remove(&job);
                    idle.insert(tracker.target.id, tracker);
                }
                // The next refresh starts a new tracker for this pilot.
                Err(error) => {
                    busy.remove(&error.id());
                }
            },
        }
        let free = MAX_POLLS - jobs.len();
        if free == 0 {
            continue;
        }
        let time = now();
        let mut due: Vec<_> = idle
            .values()
            .filter(|tracker| tracker.next <= time)
            .map(|tracker| (tracker.next, tracker.target.id))
            .collect();
        due.sort_unstable();
        for (_, id) in due.into_iter().take(free) {
            let Some(mut tracker) = idle.remove(&id) else {
                continue;
            };
            let app = app.clone();
            let sso = sso.clone();
            let job = jobs.spawn(async move {
                tracker.poll(&app, &sso).await;
                tracker
            });
            busy.insert(job.id(), id);
        }
    }
}

#[derive(Default)]
struct Target {
    id: i64,
    secret: Vec<u8>,
    system_id: Option<i64>,
    ship_type_id: Option<i64>,
    online: Option<bool>,
    seen_at: Option<i64>,
}

#[derive(Default)]
struct Tracker {
    target: Target,
    next: i64,
    online: Sample<Online>,
    location: Sample<Location>,
    ship: Sample<CurrentShip>,
    ship_info: Option<(i64, Arc<Ship>)>,
    previous: Option<Position>,
    pending_jump: Option<Movement>,
}

const MOVEMENT_WINDOW: i64 = 120;
const RETRY_DELAY: i64 = 15;
// ESI's ship response can still be cached when location has already changed.
const SHIP_CACHE_SECONDS: i64 = 5;
// ESI refreshes a location every 5 seconds. Polling at the same pace uses about half
// of a pilot's char-location limit (1200 tokens per 15 minutes) at worst.
const LOCATION_SECONDS: i64 = 5;
const SAMPLE_SECONDS: i64 = 10;

struct Position {
    system: i64,
    ship_type: Option<i64>,
    ship_id: Option<i64>,
    time: i64,
}

#[derive(Clone, Copy)]
enum Arrival {
    Jump,
    Docked { previous_ship: i64 },
}

#[derive(Clone, Copy)]
struct Movement {
    from: i64,
    to: i64,
    at: i64,
    arrival: Arrival,
    // Only a hull observed on both sides can contribute passage mass.
    ship_type: Option<i64>,
    ship_item: Option<i64>,
}

struct Discovery {
    movement: Movement,
    origin: System,
    system: System,
    gate: bool,
}

struct Sample<T> {
    data: Option<T>,
    etag: Option<reqwest::header::HeaderValue>,
    next: i64,
    checked_at: i64,
    // The unparsed response behind `data`, to check a disputed jump against ESI.
    raw: String,
}

impl<T> Default for Sample<T> {
    fn default() -> Self {
        Self {
            data: None,
            etag: None,
            next: 0,
            checked_at: 0,
            raw: String::new(),
        }
    }
}

#[derive(Deserialize)]
struct Online {
    online: bool,
}
#[derive(Deserialize)]
struct Location {
    solar_system_id: i64,
    station_id: Option<i64>,
    structure_id: Option<i64>,
}
#[derive(Deserialize)]
struct CurrentShip {
    ship_item_id: i64,
    ship_type_id: i64,
    #[serde(default)]
    ship_name: Option<String>,
}

impl Tracker {
    fn new(target: Target) -> Self {
        let previous = target
            .system_id
            .zip(target.seen_at)
            .filter(|(_, time)| {
                target.online == Some(true) && now().saturating_sub(*time) <= MOVEMENT_WINDOW
            })
            .map(|(system, time)| Position {
                system,
                ship_type: None,
                ship_id: None,
                time,
            });
        Self {
            target,
            previous,
            ..Default::default()
        }
    }

    async fn remember_ship(&mut self, app: &App, ship_type: i64) {
        if self
            .ship_info
            .as_ref()
            .is_some_and(|(id, _)| *id == ship_type)
        {
            return;
        }
        let info = app.eve.ship(ship_type).await.unwrap_or_else(|_| {
            Arc::new(Ship {
                name: format!("Тип #{ship_type}"),
                mass_t: None,
            })
        });
        self.ship_info = Some((ship_type, info));
    }

    async fn poll(&mut self, app: &App, sso: &Sso) {
        let result = self.measure(app, sso).await;
        let result = match result {
            Ok(()) => return,
            Err(error) => error,
        };
        // A transient failure is not a logout. The next valid location must
        // still pass the normal movement window, measured between samples.
        let time = now();
        self.next = time
            + if self
                .previous
                .as_ref()
                .is_some_and(|p| time - p.time < MOVEMENT_WINDOW)
            {
                RETRY_DELAY
            } else {
                60
            };
        let status = if result.0 == StatusCode::UNAUTHORIZED {
            self.previous = None;
            self.pending_jump = None;
            "revoked"
        } else {
            "stale"
        };
        if let Err(error) = self.save(app, None, status, None).await {
            tracing::warn!(status = %error.0, "Cannot save tracking status");
        }
    }

    async fn measure(&mut self, app: &App, sso: &Sso) -> Api<()> {
        let id = self.target.id;
        let token = sso
            .character_token(app, id, &mut self.target.secret)
            .await?;
        let bearer = token.as_ref();
        let online = sample(app, &mut self.online, id, "online", bearer)
            .await?
            .online;
        if !online {
            // Even if the final location lookup fails, never bridge a logout.
            self.previous = None;
            self.pending_jump = None;
        }
        let needs_location =
            online || self.target.system_id.is_none() || self.target.online == Some(true);
        if needs_location {
            // Ship data is optional. Its failure must not cancel the location
            // request or make an online pilot disappear from the map.
            let (location, ship) = tokio::join!(
                sample(app, &mut self.location, id, "location", bearer),
                sample(app, &mut self.ship, id, "ship", bearer),
            );
            let location = location?;
            let system = location.solar_system_id;
            let docked = location.station_id.is_some() || location.structure_id.is_some();
            let has_ship = ship.is_ok();
            // The ship is polled less often. Look again on arrival, so that the
            // passage gets the hull that jumped. A failure keeps the last sample.
            let arrived = self
                .previous
                .as_ref()
                .is_some_and(|previous| previous.system != system);
            if arrived && has_ship && self.ship.checked_at < self.location.checked_at {
                let scheduled = std::mem::take(&mut self.ship.next);
                if sample(app, &mut self.ship, id, "ship", bearer)
                    .await
                    .is_err()
                {
                    self.ship.next = scheduled;
                }
            }
            let ship = self.ship.data.as_ref().filter(|_| has_ship);
            let ship_id = ship.map(|ship| ship.ship_item_id);
            let ship_type = ship.map(|ship| ship.ship_type_id);
            if let Some(id) = ship_type {
                self.remember_ship(app, id).await;
            } else {
                if self.ship.next <= now() {
                    let retry = if self.ship.data.is_some() {
                        RETRY_DELAY
                    } else {
                        60
                    };
                    self.ship = Sample {
                        next: now() + retry,
                        ..Default::default()
                    };
                    tracing::debug!(pilot = id, "Ship unavailable, retaining location");
                }
                self.ship_info = None;
                self.target.ship_type_id = None;
            }
            if online {
                let time = self.location.checked_at;
                if let Some(previous) = self.previous.as_ref().filter(|previous| {
                    previous.system != system
                        && is_mappable(previous.system)
                        && is_mappable(system)
                        && (0..=MOVEMENT_WINDOW).contains(&(time - previous.time))
                }) {
                    tracing::info!(
                        pilot = id,
                        from = previous.system,
                        to = system,
                        gap = time - previous.time,
                        location = %self.location.raw,
                        ship = %self.ship.raw,
                        "Jump detected"
                    );
                    self.pending_jump = Some(Movement {
                        from: previous.system,
                        to: system,
                        at: time,
                        arrival: match previous.ship_id {
                            Some(previous_ship) if docked => Arrival::Docked { previous_ship },
                            _ => Arrival::Jump,
                        },
                        ship_type: ship_type.filter(|_| previous.ship_type == ship_type),
                        ship_item: ship_id.filter(|_| previous.ship_id == ship_id),
                    });
                }
                // A ship-only refresh may already show the clone while the location
                // still points at the origin. Keep the last confirmed ship there.
                let cached = self
                    .previous
                    .as_ref()
                    .is_some_and(|p| p.system == system && p.time == time);
                let awaiting_ship = matches!(
                    self.pending_jump,
                    Some(Movement {
                        arrival: Arrival::Docked { .. },
                        ..
                    })
                );
                if !cached || awaiting_ship {
                    self.previous = Some(Position {
                        system,
                        ship_type,
                        ship_id,
                        time,
                    });
                }
            }
            self.target.system_id = Some(system);
            self.next = self.online.next.min(self.location.next).min(self.ship.next);
        } else {
            self.next = self.online.next;
            if self.target.ship_type_id.is_none()
                && self.ship_info.is_none()
                && let Ok(ship) = sample(app, &mut self.ship, id, "ship", bearer).await
            {
                self.target.ship_type_id = Some(ship.ship_type_id);
            }
        }
        self.target.online = Some(online);
        let discovery = if let Some(movement) = self
            .pending_jump
            .as_mut()
            .filter(|jump| now() - jump.at <= MOVEMENT_WINDOW)
        {
            if let Arrival::Docked { previous_ship } = movement.arrival {
                // While the ship endpoint is unavailable or behind location, publish
                // the position and retry within the original movement window.
                let Some(ship) = self
                    .ship
                    .data
                    .as_ref()
                    .filter(|_| self.ship.checked_at >= movement.at)
                else {
                    return self.save(app, Some(online), "ok", None).await;
                };
                // A pilot can jump and dock in the same pod between polls.
                // Only a replacement capsule in dock indicates a respawn.
                if matches!(ship.ship_type_id, 670 | 33328) && ship.ship_item_id != previous_ship {
                    self.pending_jump = None;
                    return self.save(app, Some(online), "ok", None).await;
                }
                // checked_at is when we received a response, not when ESI sampled it.
                // Confirm an unchanged item after the old cache can no longer be valid.
                if ship.ship_item_id == previous_ship
                    && self.ship.checked_at < movement.at + SHIP_CACHE_SECONDS
                {
                    return self.save(app, Some(online), "ok", None).await;
                }
                movement.arrival = Arrival::Jump;
            }
            match resolve_discovery(app, id, *movement).await {
                Ok(discovery) => discovery,
                Err(error) if error.0 == StatusCode::NOT_FOUND => None,
                Err(_) => {
                    self.next = self.next.min(now() + RETRY_DELAY);
                    return self.save(app, Some(online), "ok", None).await;
                }
            }
        } else {
            None
        };
        self.save(app, Some(online), "ok", discovery).await?;
        self.pending_jump = None;
        Ok(())
    }

    async fn save(
        &self,
        app: &App,
        online: Option<bool>,
        status: &'static str,
        discovery: Option<Discovery>,
    ) -> Api<()> {
        let id = self.target.id;
        let secret = self.target.secret.clone();
        let system = self.target.system_id;
        let ship_type_id = self
            .ship_info
            .as_ref()
            .map(|(id, _)| *id)
            .or(self.target.ship_type_id);
        let ship = self.ship_info.as_ref().map(|(_, ship)| ship.name.clone());
        let mass = self.ship_info.as_ref().and_then(|(_, ship)| ship.mass_t);
        let current = self
            .ship
            .data
            .as_ref()
            .filter(|s| Some(s.ship_type_id) == ship_type_id);
        let ship_item = current.map(|s| s.ship_item_id);
        let ship_name = current.and_then(|s| s.ship_name.clone());
        let time = now();
        app.db(move |db| {
            let tx = db.transaction()?;
            let changed = if let Some(online) = online {
                let missing_ship = online && ship_type_id.is_none();
                tx.execute("UPDATE characters SET system_id=:system,
                    ship=CASE WHEN :missing THEN NULL ELSE COALESCE(:ship,ship) END,
                    ship_type_id=CASE WHEN :missing THEN NULL ELSE COALESCE(:ship_type,ship_type_id) END,
                    ship_item_id=CASE WHEN :missing THEN NULL ELSE COALESCE(:item,ship_item_id) END,
                    ship_name=CASE WHEN :missing OR :item IS NOT NULL THEN :name ELSE ship_name END,
                    ship_mass_t=CASE WHEN :missing THEN NULL WHEN :ship IS NULL THEN ship_mass_t ELSE :mass END,
                    online=:online,seen_at=:time,status=:status WHERE id=:id AND secret=:secret
                    AND (system_id IS NOT :system OR (:ship IS NOT NULL AND ship IS NOT :ship)
                         OR (:ship_type IS NOT NULL AND ship_type_id IS NOT :ship_type)
                         OR (:item IS NOT NULL AND (ship_item_id IS NOT :item OR ship_name IS NOT :name))
                         OR (:missing AND (ship IS NOT NULL OR ship_type_id IS NOT NULL OR ship_mass_t IS NOT NULL))
                         OR online IS NOT :online OR status<>:status OR seen_at<:deadline)",
                    named_params!{":system":system,":ship":ship,":ship_type":ship_type_id,":mass":mass,":missing":missing_ship,
                        ":item":ship_item,":name":ship_name,
                        ":online":online,":time":time,":status":status,":id":id,":secret":secret,":deadline":time-120})?
            } else {
                tx.execute("UPDATE characters SET status=? WHERE id=? AND secret=? AND status<>?", (status,id,&secret,status))?
            };
            let mut mapped = false;
            if let Some(event) = discovery {
                let authorized = changed != 0 || tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM characters WHERE id=? AND secret=?)", (id,&secret), |row| row.get::<_, bool>(0),
                )?;
                if authorized {
                    let jump = event.movement;
                    mapped = crate::history::by(&tx, id, || {
                        let added = maps::discover_tracked_jump(
                            &tx, id, &event.origin, &event.system, event.gate, jump.at,
                        )?;
                        if !event.gate && jump.ship_type.is_some() && jump.ship_type == ship_type_id
                            && let Some(ship) = ship
                        {
                            let recorded = infer_passage(&tx, id, jump, &ship, mass.unwrap_or(0))?;
                            return Ok(added || recorded);
                        }
                        Ok(added)
                    })?;
                }
            }
            if changed != 0 || mapped {
                bump_pilot_maps(&tx, id)?;
            }
            tx.commit()?;
            Ok(())
        }).await
    }
}

async fn resolve_discovery(app: &App, pilot: i64, movement: Movement) -> Api<Option<Discovery>> {
    let gate = app.eve.has_gate(movement.from, movement.to).await?
        || app.eve.has_gate(movement.to, movement.from).await?;
    if gate {
        // Skip both lookups for disabled gates. Recheck per map on write.
        let enabled: bool = app.db(move |db| {
            Ok(db.query_row(
                "SELECT EXISTS(SELECT 1 FROM gate_tracking g JOIN map_tracking t
                 ON t.character_id=g.character_id AND t.shared_by=g.user_id WHERE g.character_id=?)",
                [pilot],
                |r| r.get(0),
            )?)
        }).await?;
        if !enabled {
            return Ok(None);
        }
    }
    let origin = app.eve.system(movement.from).await?;
    let system = app.eve.system(movement.to).await?;
    // In K-space, only infer a possible hole between non-adjacent lowsec systems.
    if !gate
        && !is_wormhole(movement.from)
        && !is_wormhole(movement.to)
        && (system.class != "LS" || origin.class != "LS")
    {
        return Ok(None);
    }
    Ok(Some(Discovery {
        movement,
        origin,
        system,
        gate,
    }))
}

fn is_mappable(system: i64) -> bool {
    (30_000_000..32_000_000).contains(&system)
}

fn infer_passage(db: &Connection, pilot: i64, jump: Movement, ship: &str, mass: i64) -> Api<bool> {
    let time = jump.at;
    let settings = crate::ships::passage_settings(db, pilot, jump.ship_item, jump.ship_type)?;
    let (mass, ask) = settings.unwrap_or((mass, None));
    let configured = settings.is_some() && ask.is_none();
    if mass <= 0 {
        return Ok(false);
    }
    let mut statement = db.prepare_cached(
        "WITH candidates AS (
            SELECT l.id,l.map_id,l.a=:from AS outbound,c.name,
                COUNT(*) OVER (PARTITION BY l.map_id) AS choices
            FROM map_tracking t JOIN visible_links l ON l.map_id=t.map_id JOIN characters c ON c.id=t.character_id
            WHERE t.character_id=:pilot AND l.observed_at<=:time AND l.kind<>'gate' AND l.lifetime<>'closed'
                AND EXISTS (SELECT 1 FROM visible_members m WHERE m.map_id=t.map_id AND m.user_id=t.shared_by
                    AND (m.role<>'guest' OR EXISTS(SELECT 1 FROM guest_links g WHERE g.map_id=t.map_id
                        AND g.user_id=t.shared_by AND g.id=l.id AND g.editable)))
                AND ((l.a=:from AND l.b=:to) OR (l.a=:to AND l.b=:from))
        )
        INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at,source,configured_mass)
        SELECT candidate.id,candidate.name,:ship,:mass,candidate.outbound,:time,'esi',:configured
        FROM candidates candidate
        WHERE candidate.choices=1
        AND NOT EXISTS (SELECT 1 FROM passages p WHERE p.link_id=candidate.id
            AND p.character_name=candidate.name COLLATE NOCASE AND p.ship=:ship COLLATE NOCASE
            AND p.source='manual' AND p.outbound=candidate.outbound AND p.observed_at>=:time-45) RETURNING link_id,id")?;
    let inserted = statement.query_map(
        named_params! {":from":jump.from, ":to":jump.to, ":pilot":pilot, ":ship":ship, ":mass":mass,
            ":time":time, ":configured":configured},
        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
    )?.collect::<rusqlite::Result<Vec<_>>>()?;
    for &(link, passage) in &inserted {
        if let Some(hot) = ask {
            db.execute("INSERT INTO roller_pending(passage_id,character_id,jump_id,hot_mass_t) VALUES(?,?,?,?)",
                (passage,pilot,inserted[0].1,hot))?;
        }
        maps::check_mass(db, link, time)?;
    }
    Ok(!inserted.is_empty())
}

// Measured by the server's own clock, so a skewed local one does not delay the next poll.
fn cache_seconds(headers: &HeaderMap) -> Option<i64> {
    let date = |key| httpdate::parse_http_date(headers.get(key)?.to_str().ok()?).ok();
    let start = date(header::DATE).unwrap_or_else(std::time::SystemTime::now);
    let left = date(header::EXPIRES)?.duration_since(start);
    Some(left.map_or(0, |left| left.as_secs() as i64))
}

async fn sample<'a, T: serde::de::DeserializeOwned>(
    app: &App,
    slot: &'a mut Sample<T>,
    id: i64,
    endpoint: &str,
    token: &str,
) -> Api<&'a T> {
    // A missing value with a future deadline is an optional sample in backoff.
    if slot.next <= now() {
        let mut req = app
            .eve
            .esi(
                reqwest::Method::GET,
                &format!("/characters/{id}/{endpoint}"),
            )?
            .bearer_auth(token);
        if endpoint == "ship" {
            req = req.timeout(Duration::from_secs(4));
        }
        if let Some(etag) = slot.etag.as_ref() {
            req = req.header(header::IF_NONE_MATCH, etag);
        }
        let response = req.send().await.map_err(|_| Error::UPSTREAM)?;
        app.eve.note_esi(&response);
        let status = response.status();
        let schedule = || {
            let shortest = if endpoint == "location" {
                LOCATION_SECONDS
            } else {
                SAMPLE_SECONDS
            };
            now()
                + cache_seconds(response.headers())
                    .unwrap_or(60)
                    .max(shortest)
        };
        if status == StatusCode::NOT_MODIFIED {
            slot.next = schedule();
        } else if status.is_success() {
            let next = schedule();
            let etag = response.headers().get(header::ETAG).cloned();
            let header = |key: &str| {
                let value = response.headers().get(key).and_then(|v| v.to_str().ok());
                value.unwrap_or("-").to_owned()
            };
            let source = format!(
                "request={} modified={}",
                header("x-esi-request-id"),
                header("last-modified")
            );
            let body = response.text().await.map_err(|_| Error::UPSTREAM)?;
            slot.data = Some(serde_json::from_str(&body).map_err(|_| Error::UPSTREAM)?);
            slot.raw = format!("{source} body={body}");
            slot.etag = etag;
            slot.next = next;
        } else {
            return Err(Error::UPSTREAM);
        }
        slot.checked_at = now();
    }
    slot.data.as_ref().ok_or(Error::UPSTREAM)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DELTA: i64 = 31002065;
    const JITA: i64 = 30000142;
    const EXIT: i64 = 30001908;
    const GATE_FROM: i64 = 30001907;

    async fn jump_fixture() -> Api<(App, Sso, Tracker)> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch(
            "INSERT INTO users(id,name) VALUES(1,'Owner'),(2,'Pilot'),(3,'Guest'),(-1,'Demo');
            INSERT INTO maps(id,name,owner_id,next_ordinal) VALUES(1,'Free',1,2),(2,'Pinned',1,2);
            INSERT INTO members SELECT id,2,'admin' FROM maps;
            INSERT INTO members SELECT id,-1,'viewer' FROM maps;
            INSERT INTO characters(id,user_id,name,secret,status) VALUES(2,2,'Pilot',X'','ok');
            INSERT INTO tracked SELECT id,2,2 FROM maps;
            INSERT INTO nodes(map_id,system_id,name,security,class,ordinal,label)
                SELECT id,31002065,'J145844',-1,'C5',1,'DELTA' FROM maps;
            INSERT INTO node_preferences(map_id,system_id,pinned) VALUES(2,31002065,1);",
        )?;
        let (sso, _) = auth::test_sessions(&db, "http://localhost");
        let eve = crate::eve::Eve::offline_with_systems(
            vec![
                System {
                    id: JITA,
                    name: "Jita".into(),
                    class: "HS".into(),
                    security: 0.9,
                },
                System {
                    id: DELTA,
                    name: "J145844".into(),
                    class: "C5".into(),
                    security: -1.0,
                },
                System {
                    id: GATE_FROM,
                    name: "Gate origin".into(),
                    class: "NS".into(),
                    security: -0.1,
                },
                System {
                    id: EXIT,
                    name: "TL-T9Z".into(),
                    class: "NS".into(),
                    security: -0.1,
                },
            ],
            HashMap::from([(GATE_FROM, vec![EXIT])]),
        )
        .await;
        let app = App {
            live: crate::live::Hub::install(&db)?,
            db: Arc::new(std::sync::Mutex::new(db)),
            db_slot: Arc::new(tokio::sync::Semaphore::new(1)),
            eve: Arc::new(eve),
            sso: None,
            snapshots: moka::sync::Cache::new(8),
        };
        let mut tracker = Tracker::new(Target {
            id: 2,
            ..Default::default()
        });
        sso.cache_login(2, vec![], String::new(), 3600);
        tracker.online.data = Some(Online { online: true });
        tracker.online.next = now() + 300;
        set_ship(&mut tracker);
        set_position(&mut tracker, DELTA, now() - 30);
        tracker.poll(&app, &sso).await;
        Ok((app, sso, tracker))
    }

    fn set_position(tracker: &mut Tracker, system: i64, time: i64) {
        tracker.location.data = Some(Location {
            solar_system_id: system,
            station_id: None,
            structure_id: None,
        });
        tracker.location.checked_at = time;
        tracker.location.next = now() + 300;
    }

    fn set_ship(tracker: &mut Tracker) {
        tracker.ship.data = Some(CurrentShip {
            ship_item_id: 123,
            ship_type_id: 11172,
            ship_name: None,
        });
        tracker.ship.checked_at = now();
        tracker.ship.next = now() + 300;
        tracker.ship_info = Some((
            11172,
            Arc::new(Ship {
                name: "Helios".into(),
                mass_t: Some(1271),
            }),
        ));
    }

    fn set_capsule(tracker: &mut Tracker, ship_type_id: i64, id: i64) {
        tracker.ship.data = Some(
            serde_json::from_value(serde_json::json!({
                "ship_type_id": ship_type_id,
                "ship_item_id": id,
                "ship_name": "Capsule"
            }))
            .unwrap(),
        );
        tracker.ship.checked_at = now();
        tracker.ship_info = Some((
            ship_type_id,
            Arc::new(Ship {
                name: "Capsule".into(),
                mass_t: Some(32),
            }),
        ));
    }

    #[tokio::test]
    async fn docked_respawn_skips_all_maps_and_keeps_tracking() -> Api<()> {
        let (app, sso, mut tracker) = jump_fixture().await?;
        // An existing installation can still have an opt-out from an older build.
        app.db(|db| {
            db.execute_batch(
                "CREATE TABLE pod_death_links(map_id INTEGER PRIMARY KEY);
                 INSERT INTO pod_death_links VALUES(2);",
            )?;
            Ok(())
        })
        .await?;

        // Location arrives first. The cached Helios is not evidence of a jump.
        tracker.ship.checked_at = now() - 10;
        set_position(&mut tracker, JITA, now() - 5);
        tracker.location.data.as_mut().unwrap().station_id = Some(60003760);
        tracker.poll(&app, &sso).await;
        assert_eq!(snapshot(&app, 1).await?["pilots"][0]["system_id"], JITA);
        assert!(tracker.pending_jump.is_some());
        set_capsule(&mut tracker, 670, 456);
        tracker.poll(&app, &sso).await;
        for map in [1, 2] {
            let filtered = snapshot(&app, map).await?;
            assert!(filtered.get("ignore_pod_deaths").is_none());
            assert_eq!(filtered["links"], serde_json::json!([]));
            assert_eq!(filtered["nodes"].as_array().unwrap().len(), 1);
            assert_eq!(filtered["pilots"][0]["system_id"], JITA);
        }
        assert!(tracker.pending_jump.is_none());
        assert_eq!(tracker.previous.as_ref().unwrap().ship_id, Some(456));

        set_position(&mut tracker, DELTA, now());
        tracker.poll(&app, &sso).await;
        let next = snapshot(&app, 1).await?;
        assert_eq!(next["links"][0]["a"], JITA);
        assert_eq!(next["links"][0]["b"], DELTA);
        assert_eq!(next["links"][0]["count"], 1);
        Ok(())
    }

    #[tokio::test]
    async fn docked_arrival_waits_for_a_failed_ship_lookup_to_recover() -> Api<()> {
        let (app, sso, mut tracker) = jump_fixture().await?;
        set_position(&mut tracker, JITA, now());
        tracker.location.data.as_mut().unwrap().station_id = Some(60003760);
        tracker.ship.next = 0;
        tracker.poll(&app, &sso).await;
        assert!(tracker.pending_jump.is_some());
        let waiting = snapshot(&app, 1).await?;
        assert_eq!(waiting["pilots"][0]["system_id"], JITA);
        assert_eq!(waiting["links"], serde_json::json!([]));
        set_capsule(&mut tracker, 670, 456);
        tracker.poll(&app, &sso).await;
        assert!(tracker.pending_jump.is_none());
        assert_eq!(snapshot(&app, 1).await?["links"], serde_json::json!([]));
        Ok(())
    }

    #[tokio::test]
    async fn docked_capsule_can_still_be_cached_when_location_changes() -> Api<()> {
        let (app, sso, mut tracker) = jump_fixture().await?;
        let at = now() - 12;
        set_position(&mut tracker, DELTA, at - 10);
        set_capsule(&mut tracker, 670, 456);
        tracker.ship.checked_at = at - 10;
        tracker.poll(&app, &sso).await;
        assert_eq!(tracker.previous.as_ref().unwrap().ship_id, Some(456));

        // A successful ship lookup can still show the old capsule at the first dock poll.
        set_position(&mut tracker, JITA, at);
        tracker.location.data.as_mut().unwrap().station_id = Some(60003760);
        tracker.ship.checked_at = at;
        tracker.poll(&app, &sso).await;
        let first = snapshot(&app, 1).await?;
        assert_eq!(first["pilots"][0]["system_id"], JITA);
        assert_eq!(first["links"], serde_json::json!([]));

        set_capsule(&mut tracker, 670, 789);
        tracker.poll(&app, &sso).await;
        assert!(tracker.pending_jump.is_none());
        assert_eq!(snapshot(&app, 1).await?["links"], serde_json::json!([]));
        Ok(())
    }

    #[tokio::test]
    async fn capsule_in_space_or_docked_in_another_system_uses_the_esi_item_id() -> Api<()> {
        let original = 1_000_000_000_123;
        for (station, item, expect_link) in [
            (None, original, true),
            (None, original + 1, true),
            (Some(60003760), original, true),
            (Some(60003760), original + 1, false),
        ] {
            let (app, sso, mut tracker) = jump_fixture().await?;
            set_position(&mut tracker, DELTA, now() - 20);
            set_capsule(&mut tracker, 670, original);
            tracker.poll(&app, &sso).await;

            let mut location = serde_json::json!({"solar_system_id": JITA});
            if let Some(id) = station {
                location["station_id"] = serde_json::json!(id);
            }
            tracker.location.data = Some(serde_json::from_value(location).unwrap());
            tracker.location.checked_at = now() - 10;
            set_capsule(&mut tracker, 670, item);
            tracker.poll(&app, &sso).await;
            let data = snapshot(&app, 1).await?;
            assert_eq!(data["pilots"][0]["system_id"], JITA);
            assert_eq!(
                data["links"].as_array().unwrap().len(),
                usize::from(expect_link)
            );
        }
        Ok(())
    }

    #[tokio::test]
    async fn same_capsule_can_dock_but_replacement_does_not_add_passage_mass() -> Api<()> {
        let (app, sso, mut tracker) = jump_fixture().await?;
        set_position(&mut tracker, DELTA, now() - 20);
        set_capsule(&mut tracker, 33328, 456);
        tracker.poll(&app, &sso).await;
        set_position(&mut tracker, EXIT, now() - 10);
        tracker.location.data.as_mut().unwrap().structure_id = Some(1_000_000_000_000);
        tracker.ship.checked_at = tracker.location.checked_at;
        tracker.poll(&app, &sso).await;
        assert!(tracker.pending_jump.is_some());
        assert_eq!(snapshot(&app, 1).await?["links"], serde_json::json!([]));
        // The next ship poll confirms the original item (including a 304).
        tracker.ship.checked_at = now();
        tracker.poll(&app, &sso).await;
        let before = snapshot(&app, 1).await?;
        assert_eq!(before["links"][0]["count"], 1);
        assert_eq!(before["links"][0]["passed_t"], 32);

        // This time the new capsule arrives before the updated location.
        set_capsule(&mut tracker, 33328, 789);
        tracker.poll(&app, &sso).await;
        set_position(&mut tracker, DELTA, now());
        tracker.location.data.as_mut().unwrap().structure_id = Some(1_000_000_000_001);
        tracker.ship.checked_at = now();
        tracker.poll(&app, &sso).await;
        let after = snapshot(&app, 1).await?;
        assert_eq!(after["pilots"][0]["system_id"], DELTA);
        assert_eq!(after["links"][0]["id"], before["links"][0]["id"]);
        assert_eq!(after["links"][0]["count"], 1);
        assert_eq!(after["links"][0]["passed_t"], 32);
        Ok(())
    }

    #[test]
    fn cache_time_ignores_local_clock_skew() {
        let headers = |date: &str, expires: &str| {
            let mut headers = HeaderMap::new();
            headers.insert(header::DATE, date.parse().unwrap());
            headers.insert(header::EXPIRES, expires.parse().unwrap());
            headers
        };
        let start = "Mon, 01 Jan 2024 10:00:00 GMT";
        let later = "Mon, 01 Jan 2024 10:00:05 GMT";
        assert_eq!(cache_seconds(&headers(start, later)), Some(5));
        assert_eq!(cache_seconds(&headers(later, start)), Some(0));
        assert_eq!(cache_seconds(&HeaderMap::new()), None);
    }

    #[test]
    fn target_refresh_keeps_history_and_leaves_running_polls_alone() {
        let target = |id, secret: u8| Target {
            id,
            secret: vec![secret],
            ..Default::default()
        };
        let tracker = |id, secret| {
            let mut tracker = Tracker::new(target(id, secret));
            tracker.next = 77;
            tracker
        };
        let mut idle = HashMap::from([1, 2, 3].map(|id| (id, tracker(id, 1))));
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        let job = runtime.spawn(async {}).id();
        let busy = HashMap::from([(job, 4)]);
        // Pilot 2 signed in again, pilot 3 left, pilot 4 is being polled and 5 is new.
        let fresh = vec![target(1, 1), target(2, 2), target(4, 1), target(5, 1)];
        sync_targets(&mut idle, &busy, fresh);
        let mut next: Vec<_> = idle.iter().map(|(id, t)| (*id, t.next)).collect();
        next.sort_unstable();
        assert_eq!(next, [(1, 77), (2, 0), (5, 0)]);
    }

    #[tokio::test]
    async fn loop_polls_a_new_pilot_without_waiting_for_the_next_refresh() -> Api<()> {
        let (app, sso, _) = jump_fixture().await?;
        // ESI is unavailable here, so a finished poll marks the pilot as stale.
        let status = |app: App| async move {
            app.db(|db| {
                Ok(
                    db.query_row("SELECT status FROM characters WHERE id=2", [], |r| {
                        r.get::<_, String>(0)
                    })?,
                )
            })
            .await
        };
        assert_eq!(status(app.clone()).await?, "ok");
        let worker = tokio::spawn(run(app.clone(), Arc::new(sso)));
        let deadline = Instant::now() + Duration::from_secs(3);
        while status(app.clone()).await? != "stale" {
            assert!(Instant::now() < deadline, "the pilot was not polled");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        worker.abort();
        Ok(())
    }

    async fn snapshot(app: &App, map: i64) -> Api<serde_json::Value> {
        let response = maps::snapshot(State(app.clone()), Path(map), HeaderMap::new()).await?;
        let body = axum::body::to_bytes(response.into_body(), 128 * 1024)
            .await
            .unwrap();
        Ok(serde_json::from_slice(&body).unwrap())
    }

    #[tokio::test]
    async fn snapshot_cache_replaces_only_the_changed_map() -> Api<()> {
        let (app, _, _) = jump_fixture().await?;
        let first = snapshot(&app, 1).await?;
        let other = snapshot(&app, 2).await?;
        app.db(|db| {
            db.execute(
                "UPDATE maps SET name='Updated', revision=revision+1 WHERE id=1",
                [],
            )?;
            Ok(())
        })
        .await?;

        let updated = snapshot(&app, 1).await?;
        assert_eq!(updated["name"], "Updated");
        assert_ne!(first["revision"], updated["revision"]);
        app.snapshots.run_pending_tasks();
        assert_eq!(app.snapshots.entry_count(), 2);
        for (map, expected) in [(1, updated), (2, other)] {
            let (revision, body) = app.snapshots.get(&map).unwrap();
            assert_eq!(expected["revision"], revision);
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
                expected
            );
        }
        Ok(())
    }

    #[tokio::test]
    async fn required_tracking_overrides_and_preserves_individual_choices() -> Api<()> {
        let (app, _, _) = jump_fixture().await?;
        app.db(|db| {
            db.execute_batch(
                "UPDATE maps SET owner_id=-1 WHERE id=1;
                 UPDATE members SET role='admin' WHERE user_id=-1 AND map_id=1;
                 INSERT INTO characters(id,user_id,name,secret,status) VALUES
                    (-1,-1,'Demo',X'','ok'),(-2,-1,'Alt',X'','ok');
                 INSERT INTO tracked VALUES(1,-1,-1);",
            )?;
            Ok(())
        })
        .await?;
        let toggle = |enabled: bool| {
            let body = serde_json::json!({"require_tracking": enabled});
            maps::visibility(
                State(app.clone()),
                Path(1),
                HeaderMap::new(),
                axum::Json(serde_json::from_value(body).unwrap()),
            )
        };
        let has_alt = |data: &serde_json::Value| {
            data["pilots"]
                .as_array()
                .unwrap()
                .iter()
                .any(|p| p["id"] == -2)
        };
        let hide = |id| unshare(State(app.clone()), Path((1, id)), HeaderMap::new());
        share(State(app.clone()), Path((1, -2)), HeaderMap::new()).await?;
        assert!(has_alt(&snapshot(&app, 1).await?));
        hide(-2).await?;
        assert!(!has_alt(&snapshot(&app, 1).await?));
        assert_eq!(hide(-1).await.unwrap_err().0, StatusCode::FORBIDDEN);
        toggle(true).await?;
        let data = snapshot(&app, 1).await?;
        assert_eq!(data["require_tracking"], true);
        assert!(has_alt(&data));
        assert_eq!(hide(-2).await.unwrap_err().0, StatusCode::FORBIDDEN);
        toggle(false).await?;
        assert!(!has_alt(&snapshot(&app, 1).await?));
        Ok(())
    }

    #[tokio::test]
    async fn required_map_tracks_alt_positions_and_passages_without_individual_sharing() -> Api<()>
    {
        let (app, sso, mut tracker) = jump_fixture().await?;
        // Pilot 2 is an alt in profile 3. Only the login pilot has accepted
        // tracking, on both a required map and an optional one.
        app.db(|db| {
            db.execute_batch(
                "DELETE FROM tracked;
                 INSERT INTO characters(id,user_id,name,secret,status) VALUES(3,3,'Main',X'','ok');
                 UPDATE characters SET user_id=3 WHERE id=2;
                 INSERT INTO members SELECT id,3,'viewer' FROM maps;
                 INSERT INTO tracked SELECT id,3,3 FROM maps;
                 INSERT INTO tracking_required VALUES(1);
                 INSERT INTO characters(id,user_id,name,secret,status) VALUES(-1,-1,'Demo',X'','ok');
                 INSERT INTO tracked VALUES(1,-1,-1);
                 INSERT INTO gate_tracking VALUES(2,3);
                 UPDATE maps SET revision=revision+1;",
            )?;
            Ok(())
        }).await?;
        let before = snapshot(&app, 1).await?;
        let alt = before["pilots"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == 2)
            .unwrap();
        assert_eq!(alt["user_id"], 3);
        assert_eq!(alt["automatic"], true);
        for system in [EXIT, GATE_FROM] {
            set_position(&mut tracker, system, now());
            tracker.poll(&app, &sso).await;
        }
        let after = snapshot(&app, 1).await?;
        let alt = after["pilots"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == 2)
            .unwrap();
        assert_eq!(alt["system_id"], GATE_FROM);
        assert_eq!(alt["online"], true);
        assert_eq!(after["links"][0]["count"], 1);
        assert_eq!(after["links"][1]["kind"], "gate");
        let optional = snapshot(&app, 2).await?;
        assert_eq!(optional["links"], serde_json::json!([]));
        assert!(
            optional["pilots"]
                .as_array()
                .unwrap()
                .iter()
                .all(|p| p["id"] != 2)
        );
        app.db(|db| {
            let tx = db.transaction()?;
            detach_character(&tx, 3, 2)?;
            tx.commit()?;
            Ok(())
        })
        .await?;
        let detached = snapshot(&app, 1).await?;
        assert!(
            detached["pilots"]
                .as_array()
                .unwrap()
                .iter()
                .all(|p| p["id"] != 2)
        );
        Ok(())
    }

    #[tokio::test]
    async fn off_chain_jump_by_corporation_member_starts_a_visible_branch() -> Api<()> {
        let (app, sso, mut tracker) = jump_fixture().await?;
        app.db(|db| {
            db.execute_batch(
                "DELETE FROM members WHERE user_id=2;
                 INSERT INTO affiliations VALUES(2,42,unixepoch()+3600);
                 INSERT INTO corporation_access VALUES(1,42,'Pilots','viewer');
                 UPDATE nodes SET system_id=31000042,name='Other' WHERE map_id=1;",
            )?;
            Ok(())
        })
        .await?;
        let before = snapshot(&app, 1).await?;
        assert_eq!(before["nodes"].as_array().unwrap().len(), 1);
        assert_eq!(before["links"], serde_json::json!([]));
        for (destination, count) in [(EXIT, 1), (DELTA, 2)] {
            set_position(&mut tracker, destination, now());
            tracker.poll(&app, &sso).await;
            let data = snapshot(&app, 1).await?;
            assert_eq!(data["nodes"].as_array().unwrap().len(), 3);
            assert_eq!(data["pilots"][0]["system_id"], destination);
            assert_eq!(data["links"].as_array().unwrap().len(), 1);
            let link = &data["links"][0];
            assert_eq!(link["a"], DELTA);
            assert_eq!(link["b"], EXIT);
            assert_eq!(link["count"], count);
            assert_eq!(snapshot(&app, 2).await?["links"], serde_json::json!([]));
        }
        Ok(())
    }

    #[tokio::test]
    async fn lowsec_holes_track_both_ways_independently_of_gate_settings() -> Api<()> {
        const A: i64 = 30_000_101;
        const B: i64 = 30_000_102;
        const C: i64 = 30_000_103;
        for enabled in [false, true] {
            let (mut app, sso, mut tracker) = jump_fixture().await?;
            let systems = [A, B, C]
                .into_iter()
                .map(|id| System {
                    id,
                    name: format!("Lowsec {id}"),
                    class: "LS".into(),
                    security: 0.3,
                })
                .collect();
            // Only the reverse gate is in this fixture. It still rules out a hole.
            app.eve = Arc::new(
                crate::eve::Eve::offline_with_systems(systems, HashMap::from([(C, vec![A])])).await,
            );
            app.db(move |db| {
                db.execute(
                    "INSERT INTO nodes(map_id,system_id,name,security,class,ordinal)
                     SELECT id,?,'Lowsec origin',0.3,'LS',2 FROM maps",
                    [A],
                )?;
                db.execute("UPDATE maps SET next_ordinal=3", [])?;
                if enabled {
                    db.execute("INSERT INTO gate_tracking VALUES(2,2)", [])?;
                }
                Ok(())
            })
            .await?;
            tracker.previous.as_mut().unwrap().system = A;
            for destination in [B, A, C] {
                set_position(&mut tracker, destination, now());
                tracker.poll(&app, &sso).await;
            }
            for map in [1, 2] {
                let data = snapshot(&app, map).await?;
                assert_eq!(data["pilots"][0]["system_id"], C);
                let links = data["links"].as_array().unwrap();
                assert_eq!(links.len(), 1 + usize::from(enabled));
                let hole = links.iter().find(|l| l["b"] == B).unwrap();
                assert_eq!(hole["a"], A);
                assert_eq!(hole["kind"], "capital");
                assert_eq!(hole["auto_size"], true);
                assert_eq!(hole["count"], 2);
                assert_eq!(hole["passed_t"], 2542);
                assert_eq!(
                    data["nodes"].as_array().unwrap().len(),
                    3 + usize::from(enabled)
                );
                if enabled {
                    let gate = links.iter().find(|l| l["b"] == C).unwrap();
                    assert_eq!(gate["kind"], "gate");
                    assert_eq!(gate["count"], 0);
                }
            }
        }
        Ok(())
    }

    #[tokio::test]
    async fn gates_require_opt_in_but_position_always_updates() -> Api<()> {
        let (app, sso, mut tracker) = jump_fixture().await?;
        app.db(|db| {
            db.execute(
                "INSERT INTO nodes(map_id,system_id,name,security,class,ordinal)
                        SELECT id,?,'Gate origin',-0.1,'NS',2 FROM maps",
                [GATE_FROM],
            )?;
            db.execute("UPDATE maps SET next_ordinal=3", [])?;
            Ok(())
        })
        .await?;
        tracker.previous.as_mut().unwrap().system = GATE_FROM;
        set_position(&mut tracker, EXIT, now());
        tracker.poll(&app, &sso).await;
        let data = snapshot(&app, 1).await?;
        assert_eq!(data["pilots"][0]["system_id"], EXIT);
        assert_eq!(data["nodes"].as_array().unwrap().len(), 2);
        assert_eq!(data["links"], serde_json::json!([]));
        assert!(tracker.pending_jump.is_none());

        app.db(|db| {
            // The same pilot also logs in via another profile on the second map.
            db.execute("UPDATE characters SET user_id=1 WHERE id=2", [])?;
            db.execute("INSERT INTO login_characters VALUES(2)", [])?;
            db.execute("INSERT INTO members VALUES(2,1,'admin')", [])?;
            db.execute("UPDATE tracked SET shared_by=1 WHERE map_id=2", [])?;
            db.execute("INSERT INTO gate_tracking VALUES(2,2)", [])?;
            Ok(())
        })
        .await?;
        set_position(&mut tracker, GATE_FROM, now());
        tracker.poll(&app, &sso).await;
        set_position(&mut tracker, EXIT, now());
        tracker.poll(&app, &sso).await;
        let data = snapshot(&app, 1).await?;
        assert_eq!(data["links"][0]["kind"], "gate");
        assert_eq!(data["links"][0]["a"], EXIT);
        assert_eq!(data["links"][0]["b"], GATE_FROM);
        let other = snapshot(&app, 2).await?;
        assert_eq!(other["pilots"][0]["system_id"], EXIT);
        assert_eq!(other["links"], serde_json::json!([]));
        assert_eq!(other["nodes"].as_array().unwrap().len(), 2);
        Ok(())
    }

    #[tokio::test]
    async fn failed_ship_lookup_keeps_online_pilot_and_discovers_jump_on_both_maps() -> Api<()> {
        let (app, sso, mut tracker) = jump_fixture().await?;
        let before = snapshot(&app, 1).await?;
        assert_eq!(before["pilots"][0]["system_id"], DELTA);
        assert_eq!(before["pilots"][0]["ship"], "Helios");
        tracker.ship.next = 0;
        set_position(&mut tracker, EXIT, now());
        tracker.poll(&app, &sso).await;
        assert!(tracker.next > now());
        for map in [1, 2] {
            let data = snapshot(&app, map).await?;
            let pilot = &data["pilots"][0];
            assert_eq!(data["nodes"][0]["pinned"], map == 2);
            assert_eq!(pilot["status"], "ok");
            assert_eq!(pilot["online"], true);
            assert_eq!(pilot["system_id"], EXIT);
            assert!(pilot["ship"].is_null() && pilot["ship_mass_t"].is_null());
            assert_eq!(data["links"][0]["a"], DELTA);
            assert_eq!(data["links"][0]["b"], EXIT);
            assert_eq!(data["links"][0]["count"], 0);
        }
        set_ship(&mut tracker);
        tracker.poll(&app, &sso).await;
        let data = snapshot(&app, 1).await?;
        assert_eq!(data["pilots"][0]["ship"], "Helios");
        assert_eq!(data["links"].as_array().unwrap().len(), 1);
        assert_eq!(data["links"][0]["passed_t"], 0);
        Ok(())
    }

    #[tokio::test]
    async fn leaving_a_removed_system_restores_it_with_only_the_new_passage() -> Api<()> {
        let (app, sso, mut tracker) = jump_fixture().await?;
        let time = now();
        set_position(&mut tracker, EXIT, time - 20);
        tracker.poll(&app, &sso).await;
        app.db(move |db| {
            db.execute(
                "INSERT INTO map_node_deletions(id,map_id,deleted_by,deleted_at) VALUES(1,1,1,?)",
                [time - 10],
            )?;
            db.execute(
                "INSERT INTO map_node_deletion_items(deletion_id,map_id,system_id,ordinal)
                 VALUES(1,1,?,2)",
                [EXIT],
            )?;
            db.execute("UPDATE maps SET revision=revision+1 WHERE id=1", [])?;
            Ok(())
        })
        .await?;
        let hidden = snapshot(&app, 1).await?;
        assert_eq!(hidden["nodes"].as_array().unwrap().len(), 1);
        assert_eq!(hidden["links"], serde_json::json!([]));
        assert_eq!(hidden["pilots"][0]["system_id"], EXIT);
        assert_eq!(snapshot(&app, 2).await?["links"][0]["count"], 1);

        // The pilot was already inside when another member removed the system.
        set_position(&mut tracker, DELTA, time);
        tracker.poll(&app, &sso).await;
        let restored = snapshot(&app, 1).await?;
        assert_eq!(restored["nodes"].as_array().unwrap().len(), 2);
        assert_eq!(restored["links"].as_array().unwrap().len(), 1);
        assert_eq!(restored["links"][0]["count"], 1);
        assert_eq!(restored["links"][0]["passed_t"], 1271);
        assert_eq!(restored["links"][0]["a"], EXIT);
        assert_eq!(snapshot(&app, 2).await?["links"][0]["count"], 2);
        Ok(())
    }

    #[tokio::test]
    async fn wh_jump_rediscovers_only_the_visited_system_after_branch_deletion() -> Api<()> {
        const FIRST: i64 = 31002352;
        const SECOND: i64 = 31001558;
        let (mut app, sso, mut tracker) = jump_fixture().await?;
        app.eve = Arc::new(
            crate::eve::Eve::offline_with_systems(
                [
                    (DELTA, "J145844", "C5"),
                    (FIRST, "J104809", "C5"),
                    (SECOND, "J124727", "C4"),
                ]
                .into_iter()
                .map(|(id, name, class)| System {
                    id,
                    name: name.into(),
                    class: class.into(),
                    security: -0.99,
                })
                .collect(),
                HashMap::new(),
            )
            .await,
        );
        let time = now();
        app.db(move |db| {
            db.execute_batch(
                "INSERT INTO nodes(map_id,system_id,name,security,class,ordinal) VALUES
                    (1,31002352,'J104809',-1,'C5',2),(1,31001558,'J124727',-1,'C4',3);
                 INSERT INTO links(map_id,a,b,signature,code,kind,lifetime,mass_state,direction,observed_at,total_mass_t)
                    VALUES(1,31002352,31002065,'ABC-123','','large','stable','fresh','outbound',unixepoch()-21600,1000000);
                 INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at,source) VALUES
                    (1,'Pilot','Megathron',450000,1,unixepoch()-18000,'manual'),
                    (1,'Pilot','Megathron',500000,0,unixepoch()-14400,'esi');
                 INSERT INTO map_node_deletions(id,map_id,deleted_by,deleted_at) VALUES(1,1,1,unixepoch()-10);
                 INSERT INTO map_node_deletion_items(deletion_id,map_id,system_id,ordinal)
                    VALUES(1,1,31002352,2),(1,1,31001558,3);"
            )?;
            Ok(())
        }).await?;
        assert_eq!(
            snapshot(&app, 1).await?["nodes"].as_array().unwrap().len(),
            1
        );
        set_position(&mut tracker, FIRST, time - 5);
        tracker.poll(&app, &sso).await;
        let first = snapshot(&app, 1).await?;
        assert_eq!(first["nodes"].as_array().unwrap().len(), 2);
        assert_eq!(first["pilots"][0]["system_id"], FIRST);
        assert_eq!(first["links"].as_array().unwrap().len(), 1);
        let fresh = &first["links"][0];
        assert_eq!(fresh["count"], 1);
        assert_eq!(fresh["passed_t"], 1271);
        assert_eq!(fresh["manual_count"], 0);
        assert_eq!(fresh["mass_state"], "fresh");
        assert!(fresh["mass_floor"].is_null());
        assert_ne!(fresh["id"], 1);
        assert_eq!(fresh["signature"], "");
        assert_eq!(fresh["first_seen_at"], time - 5);
        set_position(&mut tracker, SECOND, time);
        tracker.poll(&app, &sso).await;
        for map in [1, 2] {
            let data = snapshot(&app, map).await?;
            assert_eq!(data["nodes"].as_array().unwrap().len(), 3);
            assert_eq!(data["pilots"][0]["system_id"], SECOND);
            assert_eq!(data["links"].as_array().unwrap().len(), 2);
            assert_eq!(data["links"][1]["count"], 1);
        }
        Ok(())
    }

    #[tokio::test]
    async fn location_outage_only_bridges_recent_continuous_online_samples() -> Api<()> {
        for (logout, age, expect_link) in
            [(false, 30, true), (true, 30, false), (false, 121, false)]
        {
            let (app, sso, mut tracker) = jump_fixture().await?;
            let time = now();
            tracker.previous.as_mut().unwrap().time = time - age;
            tracker.online.data = Some(Online { online: !logout });
            tracker.location.next = 0;
            tracker.poll(&app, &sso).await;
            tracker.online.data = Some(Online { online: true });
            set_position(&mut tracker, EXIT, time);
            tracker.poll(&app, &sso).await;
            let data = snapshot(&app, 1).await?;
            assert_eq!(data["pilots"][0]["system_id"], EXIT);
            assert_eq!(
                data["links"].as_array().unwrap().len(),
                usize::from(expect_link)
            );
            if expect_link {
                assert_eq!(data["links"][0]["passed_t"], 1271);
            }
        }
        Ok(())
    }

    #[test]
    fn groups_are_private_and_batch_updates_are_atomic() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch(
            "INSERT INTO users(id,name) VALUES(1,'Main'),(2,'Alt');
             INSERT INTO characters(id,user_id,name,secret)
                 VALUES(1,1,'Main',X''),(2,1,'Alt',X''),(3,2,'Other',X'');
             INSERT INTO login_characters VALUES(2);",
        )?;
        assign_group(&mut db, 1, &[1, 2], "  Разведка  ")?;
        assign_group(&mut db, 2, &[2], "Личный")?;
        assert!(matches!(
            assign_group(&mut db, 1, &[2, 3], "Другие"),
            Err(Error(StatusCode::NOT_FOUND, _))
        ));
        assert!(assign_group(&mut db, 1, &[1], &"Я".repeat(49)).is_err());
        assert!(assign_group(&mut db, 1, &[1], "Без группы").is_err());
        assert!(assign_group(&mut db, 1, &[], "Группа").is_err());
        assign_group(&mut db, 1, &[1], "")?;
        let groups = db
            .prepare("SELECT name FROM character_groups ORDER BY user_id")?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(groups, ["Разведка", "Личный"]);
        Ok(())
    }

    #[test]
    fn editing_a_group_never_merges_groups_or_disconnects_pilots() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        maps::seed_demo(&mut db)?;
        db.execute_batch(
            "INSERT INTO users(id,name) VALUES(-11,'Second');
             INSERT INTO login_characters VALUES(-11);",
        )?;
        assign_group(&mut db, -1, &[-11, -12], "Scouts")?;
        assign_group(&mut db, -1, &[-13], "Home")?;
        assign_group(&mut db, -11, &[-11], "Scouts")?;
        assert!(matches!(
            change_group(&mut db, -1, "Scouts", Some(" Home ")),
            Err(Error(StatusCode::CONFLICT, _))
        ));
        assert!(change_group(&mut db, -1, "Scouts", Some(" ")).is_err());
        change_group(&mut db, -1, "Scouts", Some("Eyes"))?;
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM character_groups WHERE name='Eyes'",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            2
        );
        change_group(&mut db, -1, "Eyes", None)?;
        assert!(matches!(
            change_group(&mut db, -1, "Scouts", None),
            Err(Error(StatusCode::NOT_FOUND, _))
        ));
        let names = db
            .prepare("SELECT name FROM character_groups ORDER BY user_id")?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(names, ["Scouts", "Home"]);
        assert_eq!(
            db.query_row("SELECT count(*) FROM tracked", [], |r| r.get::<_, i64>(0))?,
            3
        );
        Ok(())
    }

    #[test]
    fn migrate_verified_logins_and_detach_only_the_requested_profile() -> Api<()> {
        for (detached, kept) in [(1, 2), (2, 1)] {
            let mut db = Connection::open_in_memory()?;
            db.execute_batch(include_str!("schema.sql"))?;
            db.execute_batch("DROP VIEW map_tracking; DROP VIEW visible_members;
                ALTER TABLE tracked DROP COLUMN shared_by;
                INSERT INTO users VALUES(1,'First','one'),(2,'Second','two'),(3,'Unverified',NULL);
                INSERT INTO maps(id,name,owner_id) VALUES(1,'First map',1),(2,'Second map',2),(3,'Other',3);
                INSERT INTO characters(id,user_id,name,secret,online,system_id,status)
                    VALUES(2,1,'Second',X'',1,31002079,'ok'),(3,1,'Another',X'',0,31002014,'ok');
                INSERT INTO tracked VALUES(1,2),(1,3);")?;
            db.execute_batch(include_str!("schema.sql"))?;
            migrate_tracking_accounts(&mut db)?;
            maps::sync_owned_map_tracking(&mut db)?;
            let pilots = |db: &Connection| -> rusqlite::Result<Vec<(i64, i64, bool)>> {
                db.prepare("SELECT t.map_id,t.shared_by,c.online FROM tracked t JOIN characters c ON c.id=t.character_id
                            WHERE c.id=2 ORDER BY map_id")?
                    .query_map([], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?.collect()
            };
            assert_eq!(pilots(&db)?, [(1, 1, true), (2, 2, true)]);
            assert_eq!(
                db.query_row("SELECT COUNT(*) FROM tracked WHERE map_id=3", [], |r| r
                    .get::<_, i64>(0))?,
                0
            );
            assign_group(&mut db, detached, &[2], "Removed")?;
            assign_group(&mut db, kept, &[2], "Kept")?;
            let tx = db.transaction()?;
            assert!(matches!(
                detach_character(&tx, 3, 2),
                Err(Error(StatusCode::NOT_FOUND, _))
            ));
            detach_character(&tx, detached, 2)?;
            tx.commit()?;
            migrate_tracking_accounts(&mut db)?;
            maps::sync_owned_map_tracking(&mut db)?;
            assert_eq!(pilots(&db)?, [(kept, kept, true)]);
            let remaining: String =
                db.query_row("SELECT group_concat(name) FROM character_groups", [], |r| {
                    r.get(0)
                })?;
            assert_eq!(remaining, "Kept");
        }
        Ok(())
    }

    #[tokio::test]
    async fn ship_type_backfill_and_jump_invalidate_the_map_snapshot() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        maps::seed_demo(&mut db)?;
        db.execute(
            "UPDATE characters SET ship_type_id=NULL,seen_at=?,status='ok' WHERE id=-11",
            [now()],
        )?;
        let app = App {
            live: crate::live::Hub::install(&db)?,
            db: Arc::new(std::sync::Mutex::new(db)),
            db_slot: Arc::new(tokio::sync::Semaphore::new(1)),
            eve: Arc::new(crate::eve::Eve::new().unwrap()),
            sso: None,
            snapshots: moka::sync::Cache::new(8),
        };
        let before = maps::snapshot(State(app.clone()), Path(1), HeaderMap::new()).await?;
        let before_tag = before.headers()[header::ETAG].clone();
        let origin = 30002542;
        let destination = 31000042;
        let mut tracker = Tracker::new(Target {
            id: -11,
            system_id: Some(origin),
            ship_type_id: Some(11192),
            ..Default::default()
        });
        tracker.save(&app, Some(false), "ok", None).await?;
        let mut headers = HeaderMap::new();
        headers.insert(header::IF_NONE_MATCH, before_tag);
        let backfilled = maps::snapshot(State(app.clone()), Path(1), headers).await?;
        assert_eq!(backfilled.status(), StatusCode::OK);
        let backfilled_tag = backfilled.headers()[header::ETAG].clone();

        for item in [91, 92] {
            tracker.ship.data = Some(CurrentShip {
                ship_item_id: item,
                ship_type_id: 11192,
                ship_name: Some("Private hull".into()),
            });
            tracker.save(&app, Some(true), "ok", None).await?;
            let axum::Json(session) = auth::session(State(app.clone()), HeaderMap::new()).await?;
            let pilot = session["characters"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"] == -11)
                .unwrap();
            assert_eq!(pilot["ship_item_id"], item);
            assert_eq!(pilot["ship_name"], "Private hull");
        }

        tracker.target.system_id = Some(destination);
        tracker
            .save(
                &app,
                Some(true),
                "ok",
                Some(Discovery {
                    movement: Movement {
                        from: origin,
                        to: destination,
                        at: now(),
                        arrival: Arrival::Jump,
                        ship_type: None,
                        ship_item: None,
                    },
                    origin: System {
                        id: origin,
                        name: "Auga".into(),
                        class: "LS".into(),
                        security: 0.4,
                    },
                    system: System {
                        id: destination,
                        name: "Test destination".into(),
                        class: "C5".into(),
                        security: -0.99,
                    },
                    gate: false,
                }),
            )
            .await?;
        let mut headers = HeaderMap::new();
        headers.insert(header::IF_NONE_MATCH, backfilled_tag);
        let after = maps::snapshot(State(app), Path(1), headers).await?;
        assert_eq!(after.status(), StatusCode::OK);
        let body = axum::body::to_bytes(after.into_body(), 128 * 1024)
            .await
            .unwrap();
        let snapshot: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert!(
            snapshot["pilots"]
                .as_array()
                .unwrap()
                .iter()
                .all(|p| p.get("ship_item_id").is_none() && p.get("ship_name").is_none())
        );
        assert!(
            snapshot["nodes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|node| node["id"] == destination)
        );
        assert!(
            snapshot["links"]
                .as_array()
                .unwrap()
                .iter()
                .any(|link| link["a"] == origin && link["b"] == destination)
        );
        assert!(
            snapshot["pilots"]
                .as_array()
                .unwrap()
                .iter()
                .any(|pilot| pilot["id"] == -11
                    && pilot["system_id"] == destination
                    && pilot["ship"] == "Buzzard"
                    && pilot["ship_type_id"] == 11192)
        );
        Ok(())
    }

    #[test]
    fn late_samples_and_gate_tracking_do_not_undo_removal() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        maps::seed_demo(&mut db)?;
        db.execute_batch(
            "INSERT INTO gate_tracking VALUES(-11,-1);
             INSERT INTO map_node_deletions(id,map_id,deleted_by,deleted_at) VALUES(1,1,-1,100);
             INSERT INTO map_node_deletion_items(deletion_id,map_id,system_id,ordinal)
                SELECT 1,1,system_id,ordinal FROM nodes WHERE map_id=1 AND system_id=30002537;",
        )?;
        let tx = db.transaction()?;
        let to = System {
            id: 30002537,
            name: "Amamake".into(),
            class: "LS".into(),
            security: 0.4,
        };
        for (gate, at) in [(false, 99), (false, 100), (true, 101)] {
            let from = System {
                id: if gate { 30002542 } else { 31001181 },
                name: "Origin".into(),
                class: if gate { "LS" } else { "C3" }.into(),
                security: 0.0,
            };
            assert!(!maps::discover_tracked_jump(
                &tx, -11, &from, &to, gate, at
            )?);
            assert!(!maps::discover_tracked_jump(
                &tx, -11, &to, &from, gate, at
            )?);
        }
        assert_eq!(
            tx.query_row(
                "SELECT COUNT(*) FROM visible_nodes WHERE map_id=1 AND system_id=?",
                [to.id],
                |r| r.get::<_, i64>(0)
            )?,
            0
        );
        Ok(())
    }

    #[test]
    fn discovers_both_systems_once_on_all_authorized_tracked_maps() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        maps::seed_demo(&mut db)?;
        let from = System {
            id: 31001181,
            name: "Home".into(),
            class: "C3".into(),
            security: -0.99,
        };
        let to = System {
            id: 31000042,
            name: "Test destination".into(),
            class: "C5".into(),
            security: -0.99,
        };
        db.execute_batch(
            "INSERT INTO users(id,name) VALUES(-2,'Other');
            INSERT INTO maps(id,name,owner_id) VALUES(2,'Member',-2),(3,'Empty',-1),
                (4,'Revoked',-2),(5,'Not tracked',-1);
            INSERT INTO members VALUES(2,-2,'admin'),(2,-1,'viewer'),(3,-1,'admin'),
                (4,-2,'admin'),(5,-1,'admin');
            INSERT INTO tracked VALUES(2,-11,-1),(3,-11,-1),(4,-11,-1);",
        )?;
        let observed = now();
        let tx = db.transaction()?;
        assert!(maps::discover_tracked_jump(
            &tx, -11, &from, &to, false, observed
        )?);
        assert!(!maps::discover_tracked_jump(
            &tx,
            -11,
            &from,
            &to,
            false,
            observed + 1
        )?);
        assert!(!maps::discover_tracked_jump(
            &tx,
            -11,
            &to,
            &from,
            false,
            observed + 2
        )?);
        tx.commit()?;
        let added: (i64, i64, String, String) = db.query_row(
            "SELECT n.map_id,n.ordinal,l.kind,l.lifetime FROM nodes n JOIN links l
             ON n.map_id=l.map_id AND n.system_id=l.b WHERE n.map_id=1 AND n.system_id=? AND l.a=?",
            (to.id, from.id),
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )?;
        assert_eq!(added, (1, 9, "unknown".into(), "unknown".into()));
        let maps = db
            .prepare("SELECT map_id FROM visible_links WHERE a=? AND b=? ORDER BY map_id")?
            .query_map((from.id, to.id), |row| row.get::<_, i64>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(maps, [1, 2, 3]);
        assert_eq!(
            db.query_row("SELECT count(*) FROM nodes WHERE map_id>1", [], |r| r
                .get::<_, i64>(0))?,
            4
        );
        Ok(())
    }

    fn jump(from: i64, to: i64, at: i64) -> Movement {
        Movement {
            from,
            to,
            at,
            arrival: Arrival::Jump,
            ship_type: None,
            ship_item: None,
        }
    }

    #[test]
    fn automatic_mass_is_known_only_with_a_fixed_ship_setting() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        maps::seed_demo(&mut db)?;
        db.execute_batch("INSERT INTO character_ships VALUES(-11,123,11192,1270,3,5,280,3000,'hot',unixepoch());")?;
        for (mode, item, expected) in [
            ("hot", 123, (3000, true)),
            ("cold", 123, (1270, true)),
            ("off", 123, (1270, true)),
            ("ask", 123, (1270, false)),
            ("hot", 456, (1270, false)),
        ] {
            db.execute("UPDATE character_ships SET roller_mode=?", [mode])?;
            let mut movement = jump(31001181, 31002238, now());
            movement.ship_type = Some(11192);
            movement.ship_item = Some(item);
            assert!(infer_passage(&db, -11, movement, "Buzzard", 1270)?);
            assert_eq!(
                db.query_row(
                    "SELECT mass_t,configured_mass FROM passages
                WHERE source='esi' ORDER BY id DESC LIMIT 1",
                    [],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?))
                )?,
                expected
            );
        }
        assert_eq!(crate::ships::pending(&db, -1)?.len(), 1);
        // An older DB can identify the non-base Hot mass, but cannot infer
        // if a recorded hull mass came from settings.
        db.execute_batch("ALTER TABLE passages DROP COLUMN configured_mass;")?;
        migrate_ship_types(&mut db)?;
        migrate_ship_types(&mut db)?;
        assert_eq!(
            db.query_row(
                "SELECT sum(mass_t) FROM passages WHERE configured_mass",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            3000
        );
        assert_eq!(crate::ships::pending(&db, -1)?.len(), 1);
        Ok(())
    }

    #[test]
    fn roller_return_appends_before_the_first_jump_is_confirmed() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        maps::seed_demo(&mut db)?;
        let _hub = crate::live::Hub::install(&db)?;
        db.execute_batch("INSERT INTO character_ships VALUES(-11,123,644,250200,11,2.7,45,300200,'ask',unixepoch());")?;
        let mut movement = jump(31001181, 31002238, now());
        movement.ship_type = Some(644);
        movement.ship_item = Some(123);
        assert!(infer_passage(&db, -11, movement, "Typhoon", 100600)?);
        let first = crate::ships::pending(&db, -1)?;
        assert_eq!(first.len(), 1);
        std::mem::swap(&mut movement.from, &mut movement.to);
        movement.at += 20;
        assert!(infer_passage(&db, -11, movement, "Typhoon", 100600)?);
        let both = crate::ships::pending(&db, -1)?;
        assert_eq!(both.len(), 2);
        assert_eq!(both[0], first[0]);
        assert_eq!(both[1]["from"], first[0]["to"]);
        assert_eq!(both[1]["to"], first[0]["from"]);
        for (index, hot) in [(1, true), (0, false)] {
            let choice = crate::ships::Confirmation {
                jumps: vec![both[index]["id"].as_i64().unwrap()],
                hot,
            };
            assert_eq!(crate::ships::resolve(&mut db, -1, choice)?, 1);
            assert_eq!(crate::ships::pending(&db, -1)?, &first[..index]);
        }
        assert_eq!(
            db.query_row(
                "SELECT sum(mass_t) FROM passages WHERE link_id=2",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            550400
        );
        Ok(())
    }

    #[test]
    fn roller_round_trip_uses_instance_mass_and_preserves_a_single_choice_across_maps() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        maps::seed_demo(&mut db)?;
        let _hub = crate::live::Hub::install(&db)?;
        db.execute_batch("INSERT INTO maps(id,name,owner_id) VALUES(2,'other',-1);
            INSERT INTO members VALUES(2,-1,'admin');
            INSERT INTO tracked VALUES(2,-11,-1);
            INSERT INTO nodes(map_id,system_id,name,security,class,ordinal)
              SELECT 2,system_id,name,security,class,ordinal FROM nodes WHERE map_id=1;
            INSERT INTO links(map_id,a,b,code,kind,lifetime,mass_state,direction,observed_at,signature)
              SELECT 2,a,b,code,kind,lifetime,mass_state,direction,observed_at,signature FROM links WHERE id=2;
            INSERT INTO character_ships VALUES(-11,123,23757,1260000,24,1.5,80,1900000,'ask',unixepoch());")?;
        let a = 31001181;
        let b = 31002238;
        for (from, to) in [(a, b), (b, a)] {
            let mut movement = jump(from, to, now());
            movement.ship_type = Some(23757);
            movement.ship_item = Some(123);
            assert!(infer_passage(&db, -11, movement, "Archon", 1260000)?);
        }
        let pending = crate::ships::pending(&db, -1)?;
        assert_eq!(pending.len(), 2);
        assert_ne!(pending[0]["id"], pending[1]["id"]);
        assert_eq!(pending[0]["character_id"], -11);
        assert_eq!(pending[1]["character_id"], -11);
        assert_eq!(pending[0]["from"], "J164501");
        assert_eq!(pending[0]["to"], "J115405");
        assert_eq!(pending[0]["outbound"], true);
        assert_eq!(pending[1]["from"], "J115405");
        assert_eq!(pending[1]["to"], "J164501");
        assert_eq!(pending[1]["outbound"], false);
        assert!(crate::ships::pending(&db, -2)?.is_empty());
        db.execute("DELETE FROM character_ships", [])?;
        let ids = pending
            .iter()
            .map(|p| p["id"].as_i64().unwrap())
            .collect::<Vec<_>>();
        let confirm = |db: &mut Connection, user, hot| {
            crate::ships::resolve(
                db,
                user,
                crate::ships::Confirmation {
                    jumps: ids.clone(),
                    hot,
                },
            )
        };
        assert_eq!(confirm(&mut db, -2, true)?, 0);
        assert_eq!(confirm(&mut db, -1, true)?, 4);
        assert_eq!(confirm(&mut db, -1, false)?, 0);
        assert!(crate::ships::pending(&db, -1)?.is_empty());
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM links WHERE close_reason='mass'",
                [],
                |r| r.get::<_, usize>(0)
            )?,
            2
        );
        assert_eq!(
            db.query_row(
                "SELECT sum(mass_t) FROM passages WHERE link_id=2",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            3800000
        );
        Ok(())
    }

    #[test]
    fn esi_closes_on_the_crossing_passage_and_next_jump_starts_a_fresh_link() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        maps::seed_demo(&mut db)?;
        crate::history::install(&db)?;
        let time = now();
        let from = 31001181;
        let to = 31002238;
        db.execute("UPDATE links SET total_mass_t=1000000 WHERE id=2", [])?;
        let tx = db.transaction()?;
        assert!(infer_passage(
            &tx,
            -11,
            jump(from, to, time),
            "Archon",
            1260000
        )?);
        assert_eq!(
            tx.query_row("SELECT close_reason FROM links WHERE id=2", [], |r| r
                .get::<_, String>(0))?,
            "mass"
        );
        let system = |id, name: &str, class: &str| System {
            id,
            name: name.into(),
            class: class.into(),
            security: -0.99,
        };
        assert!(maps::discover_tracked_jump(
            &tx,
            -11,
            &system(to, "J115405", "C6"),
            &system(from, "J164501", "C3"),
            false,
            time + 1
        )?);
        assert!(infer_passage(
            &tx,
            -11,
            jump(to, from, time + 1),
            "Buzzard",
            1270,
        )?);
        let fresh: (i64, i64) = tx.query_row(
            "SELECT l.id, p.mass_t FROM visible_links l JOIN passages p ON p.link_id=l.id
            WHERE l.a=? AND l.b=?",
            (to, from),
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        assert_ne!(fresh.0, 2);
        assert_eq!(fresh.1, 1270);
        tx.commit()?;
        Ok(())
    }

    #[test]
    fn infers_only_one_unambiguous_link_on_a_shared_map() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        maps::seed_demo(&mut db)?;
        let time = now();
        let from = 31001181;
        let to = 31002487;
        db.execute("INSERT INTO links(map_id,a,b,signature,code,kind,lifetime,mass_state,direction,observed_at)
            VALUES(1,?,?,'TEST-1','H900','large','stable','fresh','outbound',?)", (from,to,time))?;
        infer_passage(&db, -11, jump(from, to, time), "Buzzard", 1270)?;
        infer_passage(&db, -11, jump(to, from, time + 1), "Buzzard", 1270)?;
        assert_eq!(inferred(&db)?, 2);

        db.execute("INSERT INTO links(map_id,a,b,signature,code,kind,lifetime,mass_state,direction,observed_at)
            VALUES(1,?,?,'TEST-2','K162','large','stable','fresh','both',?)", (to,from,time))?;
        infer_passage(&db, -11, jump(to, from, time + 2), "Buzzard", 1270)?;
        assert_eq!(inferred(&db)?, 2);

        db.execute(
            "DELETE FROM tracked WHERE map_id=1 AND character_id=-11",
            [],
        )?;
        db.execute("DELETE FROM links WHERE signature='TEST-2'", [])?;
        infer_passage(&db, -11, jump(to, from, time + 3), "Buzzard", 1270)?;
        assert_eq!(inferred(&db)?, 2);
        Ok(())
    }

    fn inferred(db: &Connection) -> Api<i64> {
        Ok(db.query_row(
            "SELECT COUNT(*) FROM passages WHERE source='esi'",
            [],
            |r| r.get(0),
        )?)
    }
}
