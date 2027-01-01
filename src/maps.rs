use axum::{
    Json,
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::LazyLock};

mod lifecycle;
mod mass;
pub(crate) mod origins;
pub(crate) mod permissions;
pub use lifecycle::{check_mass, initialize, run_expiry};

use crate::{
    Api, App, Error, auth,
    eve::{DestinationBand, MapRoute, MapRouteInput, System},
    now,
    wormholes::{self, Endpoint},
};
use permissions::Scope;

// CCP Tranquility SDE 20261207T110646Z, wormhole group 988,
// dogma attribute 1385 (maximum jump mass), converted from kilograms to tonnes.
pub const WORMHOLE_TYPES: &str = include_str!("../web/wormhole-types.json");
static WORMHOLE_JUMP_MASSES: LazyLock<HashMap<String, i64>> =
    LazyLock::new(|| serde_json::from_str(WORMHOLE_TYPES).expect("invalid wormhole type catalog"));

pub(crate) fn wormhole_jump_mass(code: &str) -> Option<i64> {
    WORMHOLE_JUMP_MASSES.get(code).copied()
}

const MEDIUM_JUMP_T: i64 = 62_000;

fn c1_jump_limit(code: &str) -> i64 {
    // The map always labels C1 connections M. Keep stricter catalog limits.
    wormhole_jump_mass(code)
        .unwrap_or(MEDIUM_JUMP_T)
        .min(MEDIUM_JUMP_T)
}

fn has_c1(a: &Endpoint, b: &Endpoint) -> bool {
    a.class == "C1" || b.class == "C1"
}

// Prefer regular holes to small variants. The catalog also encodes
// direction-specific exceptions for shattered systems. When K162 is
// unmarked, consider both directions instead of assuming discovery order.
fn default_ship_size(a: &Endpoint, b: &Endpoint, direction: &str) -> &'static str {
    if has_c1(a, b) {
        return "medium";
    }
    let mut sizes = [false; 5];
    let order = ["large", "capital", "heavy", "medium", "frigate"];
    for (code, &limit) in WORMHOLE_JUMP_MASSES.iter() {
        if wormholes::compatible(code, direction, a, b)
            && let Some(index) = order
                .iter()
                .position(|size| Link::matches_jump_limit(size, None, limit))
        {
            sizes[index] = true;
        }
    }
    sizes
        .iter()
        .position(|&available| available)
        .map_or("large", |index| order[index])
}

fn link_has_c1(db: &Connection, map: i64, link: i64) -> Api<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM links l JOIN nodes n
         ON n.map_id=l.map_id AND n.system_id IN (l.a,l.b)
         WHERE l.map_id=? AND l.id=? AND n.class='C1')",
        (map, link),
        |row| row.get(0),
    )?)
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Role {
    Guest,
    // Stored and sent as "viewer" for compatibility with existing maps.
    Member,
    Admin,
}

impl Role {
    fn from_db(value: &str) -> Self {
        match value {
            "admin" => Self::Admin,
            "viewer" => Self::Member,
            _ => Self::Guest,
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Guest => "guest",
            Self::Admin => "admin",
            Self::Member => "viewer",
        }
    }
}

pub fn access(db: &Connection, map: i64, user: i64, minimum: Role) -> Api<Role> {
    let role = db
        .query_row(
            "SELECT role FROM visible_members WHERE map_id=? AND user_id=?",
            (map, user),
            |r| Ok(Role::from_db(&r.get::<_, String>(0)?)),
        )
        .optional()?
        .ok_or(Error::NOT_FOUND)?;
    if role < minimum {
        return Err(Error::FORBIDDEN);
    }
    Ok(role)
}

pub fn bump(db: &Connection, map: i64) -> Api<()> {
    db.execute("UPDATE maps SET revision=revision+1 WHERE id=?", [map])?;
    Ok(())
}

pub fn migrate_node_preferences(db: &mut Connection) -> rusqlite::Result<()> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let (has_rally, has_locked): (bool, bool) = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('node_preferences') WHERE name='rally'),
                EXISTS(SELECT 1 FROM pragma_table_info('node_preferences') WHERE name='locked')",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    if has_locked {
        tx.execute_batch(
            "UPDATE maps SET revision=revision+1 WHERE id IN (
                 SELECT map_id FROM node_preferences WHERE locked=1 AND pinned=0
             );
             UPDATE node_preferences SET pinned=1 WHERE locked=1 AND pinned=0;
             ALTER TABLE node_preferences DROP COLUMN locked;",
        )?;
    }
    if !has_rally {
        // SQLite cannot widen the original status CHECK constraint in place.
        tx.execute_batch(
            "CREATE TABLE node_preferences_new (
            map_id INTEGER NOT NULL, system_id INTEGER NOT NULL,
            pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
            status TEXT NOT NULL DEFAULT 'none' CHECK (status IN ('none','home','safe','looking','caution','target','danger')),
            rally INTEGER NOT NULL DEFAULT 0 CHECK (rally IN (0,1)),
            PRIMARY KEY (map_id,system_id),
            FOREIGN KEY (map_id,system_id) REFERENCES nodes(map_id,system_id) ON DELETE CASCADE
         );
         INSERT INTO node_preferences_new(map_id,system_id,pinned,status)
             SELECT map_id,system_id,pinned,status FROM node_preferences;
         DROP TABLE node_preferences;
         ALTER TABLE node_preferences_new RENAME TO node_preferences;",
        )?;
    }
    tx.commit()
}

pub fn migrate_system_settings(db: &mut Connection) -> rusqlite::Result<()> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    if tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('system_signatures') WHERE name='fresh')",
        [],
        |row| row.get::<_, bool>(0),
    )? {
        tx.execute_batch("ALTER TABLE system_signatures DROP COLUMN fresh;")?;
    }
    if !tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('system_signatures') WHERE name='kind')",
        [],
        |row| row.get::<_, bool>(0),
    )? {
        tx.execute_batch("ALTER TABLE system_signatures ADD COLUMN kind TEXT;")?;
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('system_signatures') WHERE name='wormhole')",
            [],
            |row| row.get::<_, bool>(0),
        )? {
            tx.execute_batch(
                "UPDATE system_signatures SET kind='wormhole' WHERE wormhole=1;
                 ALTER TABLE system_signatures DROP COLUMN wormhole;",
            )?;
        }
    }
    if !tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('system_signatures') WHERE name='latest_batch')",
        [],
        |row| row.get::<_, bool>(0),
    )? {
        tx.execute_batch(
            "ALTER TABLE system_signatures ADD COLUMN latest_batch INTEGER NOT NULL DEFAULT 1
             CHECK (latest_batch IN (0,1));
             UPDATE system_signatures AS old SET latest_batch=0
             WHERE EXISTS (SELECT 1 FROM system_signatures AS newer
                           WHERE newer.map_id=old.map_id AND newer.system_id=old.system_id
                             AND newer.added_at>old.added_at);",
        )?;
    }
    let current: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('nodes') WHERE name='custom_label')",
        [],
        |row| row.get(0),
    )?;
    if !current {
        tx.execute_batch(
            "ALTER TABLE nodes ADD COLUMN custom_label TEXT NOT NULL DEFAULT '';
             ALTER TABLE nodes ADD COLUMN description TEXT NOT NULL DEFAULT '';
             INSERT INTO node_preferences(map_id,system_id,status)
             SELECT map_id,system_id,CASE color
                 WHEN 'green' THEN 'safe' WHEN 'cyan' THEN 'looking' WHEN 'violet' THEN 'target'
                 WHEN 'amber' THEN 'caution' WHEN 'red' THEN 'danger' END
             FROM nodes WHERE color IN ('green','cyan','violet','amber','red')
             ON CONFLICT(map_id,system_id) DO UPDATE SET status=excluded.status
                 WHERE node_preferences.status='none';
             UPDATE maps SET revision=revision+1;",
        )?;
    }
    if tx.table_exists(None, "system_defaults")?
        && !tx.column_exists(None, "system_defaults", "label")?
    {
        tx.execute_batch(
            "ALTER TABLE system_defaults ADD COLUMN label TEXT NOT NULL DEFAULT '';
             DROP TRIGGER IF EXISTS seed_system_defaults;",
        )?;
    }
    tx.execute_batch(include_str!("system_defaults.sql"))?;
    tx.commit()
}

pub fn migrate_link_settings(db: &mut Connection) -> rusqlite::Result<()> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let current: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('links') WHERE name='save_mass')",
        [],
        |row| row.get(0),
    )?;
    if !current {
        tx.execute_batch(
            "ALTER TABLE links ADD COLUMN save_mass INTEGER NOT NULL DEFAULT 0 CHECK (save_mass IN (0,1));",
        )?;
    }
    if !tx.column_exists(None, "links", "size_cleared")? {
        tx.execute_batch(
            "ALTER TABLE links ADD COLUMN size_cleared INTEGER NOT NULL DEFAULT 0 CHECK (size_cleared IN (0,1));
             UPDATE maps SET revision=revision+1 WHERE id IN (SELECT map_id FROM links WHERE kind='unknown');"
        )?;
    }
    // Mass is unknown only for gates. Older versions also stored it for new wormholes.
    tx.execute_batch(
        "UPDATE maps SET revision=revision+1 WHERE id IN
            (SELECT map_id FROM links WHERE mass_state='unknown' AND kind<>'gate');
         UPDATE links SET mass_state='fresh' WHERE mass_state='unknown' AND kind<>'gate';",
    )?;
    mass::migrate(&tx)?;
    lifecycle::migrate(&tx)?;
    tx.commit()
}

pub(crate) async fn edit<T: Send + 'static>(
    app: App,
    headers: HeaderMap,
    map: i64,
    minimum: Role,
    operation: impl FnOnce(&Transaction<'_>, i64) -> Api<T> + Send + 'static,
) -> Api<T> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| {
        let tx = db.transaction()?;
        access(&tx, map, user, minimum)?;
        let result = crate::history::by(&tx, user, || operation(&tx, user))?;
        bump(&tx, map)?;
        tx.commit()?;
        Ok(result)
    })
    .await
}

pub fn clean(value: &str, max: usize, required: bool) -> Api<&str> {
    let value = value.trim();
    if (required && value.is_empty())
        || value.chars().count() > max
        || value.chars().any(char::is_control)
    {
        return Err(Error::BAD);
    }
    Ok(value)
}

pub(crate) fn rows<T>(
    db: &Connection,
    sql: &str,
    id: i64,
    read: impl FnMut(&Row<'_>) -> rusqlite::Result<T>,
) -> Api<Vec<T>> {
    Ok(db
        .prepare_cached(sql)?
        .query_map([id], read)?
        .collect::<rusqlite::Result<_>>()?)
}

#[derive(Serialize)]
pub struct MapList {
    id: i64,
    name: String,
    role: String,
    revision: i64,
}

pub async fn list(State(app): State<App>, headers: HeaderMap) -> Api<Json<Vec<MapList>>> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| rows(db,
        "SELECT m.id,m.name,a.role,m.revision FROM visible_members a JOIN maps m ON m.id=a.map_id WHERE a.user_id=? ORDER BY m.id",
        user, |r| Ok(MapList { id: r.get(0)?, name: r.get(1)?, role: r.get(2)?, revision: r.get(3)? }),
    )).await.map(Json)
}

#[derive(Serialize)]
pub struct CharacterLocation {
    system_id: Option<i64>,
    map_id: Option<i64>,
}

fn locate_character(db: &Connection, user: i64, character: i64) -> Api<CharacterLocation> {
    // Only the pilot's own profile can use this lookup. Prefer a map that
    // tracks the pilot, then follow the order of the map selector.
    db.query_row(
        "SELECT c.system_id, (
             SELECT m.map_id FROM visible_members m
             JOIN visible_nodes n ON n.map_id=m.map_id
             LEFT JOIN map_tracking t ON t.map_id=m.map_id AND t.character_id=?2
             WHERE m.user_id=?1 AND n.system_id=c.system_id
             AND (m.role<>'guest' OR EXISTS(SELECT 1 FROM guest_systems g
                 WHERE g.map_id=m.map_id AND g.user_id=m.user_id AND g.system_id=n.system_id))
             ORDER BY t.character_id IS NOT NULL DESC, m.map_id LIMIT 1
         )
         FROM account_characters a JOIN characters c ON c.id=a.character_id
         WHERE a.user_id=?1 AND a.character_id=?2",
        (user, character),
        |r| {
            Ok(CharacterLocation {
                system_id: r.get(0)?,
                map_id: r.get(1)?,
            })
        },
    )
    .optional()?
    .ok_or(Error::NOT_FOUND)
}

pub async fn character_location(
    State(app): State<App>,
    Path(character): Path<i64>,
    headers: HeaderMap,
) -> Api<Json<CharacterLocation>> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| locate_character(db, user, character))
        .await
        .map(Json)
}

#[derive(Deserialize)]
pub struct CreateMap {
    name: String,
    #[serde(default)]
    require_tracking: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Visibility {
    RequireTracking(bool),
    AutoArchiveOnCollapse(bool),
}

fn set_visibility(db: &Connection, map: i64, actor: i64, required: bool) -> Api<()> {
    if required {
        db.execute("INSERT OR IGNORE INTO tracking_required VALUES(?)", [map])?;
        // Enabling the policy also accepts it for the acting admin.
        db.execute(
            "INSERT INTO tracked(map_id,character_id,shared_by)
             SELECT ?1,?2,?2 FROM account_characters WHERE user_id=?2 AND character_id=?2
             ON CONFLICT(map_id,character_id) DO UPDATE SET shared_by=excluded.shared_by",
            (map, actor),
        )?;
        let creator = db.query_row("SELECT owner_id FROM maps WHERE id=?", [map], |r| r.get(0))?;
        for user in [actor, creator] {
            if access(db, map, user, Role::Admin).is_err() {
                return Err(Error(
                    StatusCode::CONFLICT,
                    "Сначала подключите к карте персонажей входа создателя и администратора.",
                ));
            }
        }
    } else {
        db.execute("DELETE FROM tracking_required WHERE map_id=?", [map])?;
    }
    Ok(())
}

pub async fn visibility(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
    Json(input): Json<Visibility>,
) -> Api<StatusCode> {
    edit(app, headers, map, Role::Admin, move |tx, actor| {
        match input {
            Visibility::RequireTracking(required) => set_visibility(tx, map, actor, required)?,
            Visibility::AutoArchiveOnCollapse(enabled) => {
                tx.execute(
                    if enabled {
                        "INSERT OR IGNORE INTO auto_archive_on_collapse VALUES(?)"
                    } else {
                        "DELETE FROM auto_archive_on_collapse WHERE map_id=?"
                    },
                    [map],
                )?;
            }
        }
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

#[derive(Serialize)]
pub struct Invitation {
    id: i64,
    from: String,
}

// Only reveal who invited the signed-in pilot, never the restricted map snapshot.
pub async fn invitations(State(app): State<App>, headers: HeaderMap) -> Api<Json<Vec<Invitation>>> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| rows(db,
        "SELECT a.map_id,u.name FROM effective_members a JOIN maps m ON m.id=a.map_id JOIN users u ON u.id=m.owner_id
         WHERE a.user_id=? AND NOT EXISTS(SELECT 1 FROM visible_members v WHERE v.map_id=a.map_id AND v.user_id=a.user_id)
         ORDER BY a.map_id",user, |r| Ok(Invitation{id:r.get(0)?,from:r.get(1)?})
    )).await.map(Json)
}

pub async fn delete_map(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
) -> Api<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    // Deleting the parent cascades to map data and publishes membership changes.
    let status = app
        .db(move |db| {
            changed(db.execute("DELETE FROM maps WHERE id=? AND owner_id=?", (map, user))?)
        })
        .await?;
    app.snapshots.invalidate(&map);
    Ok(status)
}

pub async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<CreateMap>,
) -> Api<(StatusCode, Json<MapList>)> {
    let user = auth::user(&app, &headers).await?;
    let name = clean(&input.name, 64, true)?.to_owned();
    app.db(move |db| {
        let tx = db.transaction()?;
        crate::history::by(&tx,user,||{
            tx.execute("INSERT INTO maps(name,owner_id) VALUES(?,?)", (&name, user))?;
            Ok(())
        })?;
        let id = tx.last_insert_rowid();
        tx.execute("INSERT INTO members VALUES(?,?,'admin')", (id, user))?;
        tx.execute(
            "INSERT INTO tracked(map_id,character_id,shared_by) SELECT ?,character_id,user_id FROM account_characters WHERE user_id=? AND character_id=user_id",
            (id, user),
        )?;
        if input.require_tracking {
            set_visibility(&tx, id, user, true)?;
        }
        tx.commit()?;
        Ok((
            StatusCode::CREATED,
            Json(MapList {
                id,
                name,
                role: "admin".into(),
                revision: 1,
            }),
        ))
    })
    .await
}

pub fn sync_owned_map_tracking(db: &mut Connection) -> Api<()> {
    let tx = db.transaction()?;
    tx.execute(
        "UPDATE maps SET revision=revision+1 WHERE EXISTS (
            SELECT 1 FROM account_characters c WHERE c.user_id=maps.owner_id AND c.character_id=c.user_id
            AND NOT EXISTS (SELECT 1 FROM tracked t WHERE t.map_id=maps.id AND t.character_id=c.character_id AND t.shared_by=c.user_id)
        )",
        [],
    )?;
    tx.execute(
        "INSERT INTO tracked(map_id,character_id,shared_by)
        SELECT m.id,c.character_id,m.owner_id FROM maps m JOIN account_characters c ON c.user_id=m.owner_id
        WHERE c.character_id=c.user_id ON CONFLICT(map_id,character_id) DO UPDATE SET shared_by=excluded.shared_by
        WHERE shared_by<>excluded.shared_by",
        [],
    )?;
    tx.commit()?;
    Ok(())
}

#[derive(Serialize)]
struct Signature {
    id: String,
    added_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    // Older tabs still use the flag until they reload the new build.
    wormhole: bool,
    latest_batch: bool,
}

#[derive(Serialize)]
struct Node {
    #[serde(skip_serializing_if = "Option::is_none")]
    editable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    removable: Option<bool>,
    origins: Vec<i64>,
    id: i64,
    name: String,
    security: f64,
    class: String,
    ordinal: i64,
    label: String,
    custom_label: String,
    description: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    signatures: Vec<Signature>,
    pinned: bool,
    status: String,
    locked: bool,
    rally: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_cut_at: Option<i64>,
}

#[derive(Serialize)]
struct Link {
    #[serde(skip_serializing_if = "Option::is_none")]
    editable: Option<bool>,
    id: i64,
    a: i64,
    b: i64,
    signature: String,
    code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    inferred_code: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    inferred_total_mass_t: Option<i64>,
    kind: String,
    lifetime: String,
    auto_lifetime: bool,
    first_seen_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    lifetime_window: Option<[i64; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_at: Option<i64>,
    mass_state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    mass: Option<mass::Estimate>,
    save_mass: bool,
    auto_size: bool,
    total_mass_t: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mass_range_t: Option<[i64; 2]>,
    max_jump_t: Option<i64>,
    direction: String,
    observed_at: i64,
    passed_t: i64,
    manual_count: i64,
    has_estimate: bool,
    count: i64,
}

impl Link {
    fn matches_jump_limit(kind: &str, max_jump_t: Option<i64>, limit: i64) -> bool {
        match kind {
            "frigate" => limit == 5_000,
            "medium" => limit == MEDIUM_JUMP_T,
            "large" => matches!(limit, 375_000 | 410_000),
            "heavy" => limit == 1_000_000,
            "capital" => limit == 2_000_000,
            _ => max_jump_t.is_none_or(|jump| jump == limit),
        }
    }

    // Display hints only. Never change the stored code or passage mass estimates.
    fn infer_code(&self, a: &Endpoint, b: &Endpoint) -> Option<&'static str> {
        if self.kind == "gate" || !matches!(self.code.as_str(), "" | "K162" | "?") {
            return None;
        }
        let (from, to) = match self.direction.as_str() {
            "outbound" => (a, b),
            "inbound" => (b, a),
            _ => return None,
        };
        let mut codes = wormholes::types_between(from, to);
        // If a pilot cleared the size, retain only the display hint.
        let kind = if self.kind == "unknown" && self.max_jump_t.is_none() && codes.len() > 1 {
            default_ship_size(a, b, &self.direction)
        } else {
            &self.kind
        };
        codes.retain(|code| {
            wormhole_jump_mass(code)
                .is_some_and(|t| Self::matches_jump_limit(kind, self.max_jump_t, t))
        });
        match codes.as_slice() {
            [code] => Some(*code),
            _ => None,
        }
    }

    fn apply_passage_mass(&mut self, endpoints: &HashMap<i64, Endpoint>, checks: &[mass::Check]) {
        if self.kind == "gate" {
            self.total_mass_t = None;
            return;
        }
        self.total_mass_t = self
            .total_mass_t
            .filter(|&t| t > 0)
            .or_else(|| wormholes::total_mass(&self.code));
        // Consider both orientations when K162 is unknown. A display-only
        // inferred type must never narrow the range or affect passage limits.
        let capacity = self
            .total_mass_t
            .map(|t| [t, t])
            .or_else(|| self.capacity_range(endpoints));
        self.mass_range_t = capacity.filter(|[min, max]| min != max);
        let Some(nominal) = capacity else {
            return;
        };
        let (state, estimate) = mass::estimate(nominal, self.passed_t, &self.mass_state, checks);
        if self.passed_t > 0 || !checks.is_empty() {
            self.mass_state = state.into();
        }
        self.mass = Some(estimate);
    }

    fn capacity_range(&self, endpoints: &HashMap<i64, Endpoint>) -> Option<[i64; 2]> {
        let a = endpoints.get(&self.a)?;
        let b = endpoints.get(&self.b)?;
        possible_types(&self.kind, self.max_jump_t, &self.direction, a, b)
            .filter_map(wormholes::total_mass)
            .map(|t| [t, t])
            .reduce(|[min, max], [t, _]| [min.min(t), max.max(t)])
    }
}

fn possible_types<'a>(
    kind: &'a str,
    jump: Option<i64>,
    direction: &'a str,
    a: &'a Endpoint,
    b: &'a Endpoint,
) -> impl Iterator<Item = &'static str> + 'a {
    WORMHOLE_JUMP_MASSES
        .iter()
        .filter_map(move |(code, &limit)| {
            (Link::matches_jump_limit(kind, jump, limit)
                && wormholes::compatible(code, direction, a, b))
            .then_some(code.as_str())
        })
}

#[derive(Serialize)]
struct Pilot {
    id: i64,
    name: String,
    user_id: i64,
    system_id: Option<i64>,
    ship: Option<String>,
    ship_type_id: Option<i64>,
    ship_mass_t: Option<i64>,
    online: Option<bool>,
    seen_at: Option<i64>,
    status: String,
    automatic: bool,
}

#[derive(Serialize)]
struct Snapshot {
    tranquility_started_at: Option<i64>,
    require_tracking: bool,
    auto_archive_on_collapse: bool,
    creator: i64,
    id: i64,
    name: String,
    revision: i64,
    chain_order: Vec<i64>,
    common_routes: Vec<i64>,
    nodes: Vec<Node>,
    links: Vec<Link>,
    pilots: Vec<Pilot>,
}

pub async fn snapshot(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
) -> Api<Response> {
    let user = auth::user(&app, &headers).await?;
    let cached = app.snapshots.clone();
    let matched = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    app.db(move |db| {
        let role = access(db, map, user, Role::Guest)?;
        let (name, revision): (String, i64) =
            db.query_row("SELECT name,revision FROM maps WHERE id=?", [map], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?;
        let tag = format!(
            "\"map-{map}-{revision}-{user}-{}-{}\"",
            role.name(),
            crate::BUILD_ID
        );
        let mut response = if matched.as_deref().is_some_and(|value| {
            value
                .split(',')
                .any(|part| part.trim().trim_start_matches("W/") == tag || part.trim() == "*")
        }) {
            StatusCode::NOT_MODIFIED.into_response()
        } else {
            let body = if role == Role::Guest {
                let mut snapshot = read_snapshot(db, map, name, revision)?;
                Scope::load(db, map, user)?.filter(db, &mut snapshot)?;
                Bytes::from(serde_json::to_vec(&snapshot).map_err(|_| Error::INTERNAL)?)
            } else {
                match cached.get(&map) {
                    Some((cached_revision, body)) if cached_revision == revision => body,
                    _ => {
                        let snapshot = read_snapshot(db, map, name, revision)?;
                        let body = Bytes::from(
                            serde_json::to_vec(&snapshot).map_err(|_| Error::INTERNAL)?,
                        );
                        cached.insert(map, (revision, body.clone()));
                        body
                    }
                }
            };
            ([(header::CONTENT_TYPE, "application/json")], body).into_response()
        };
        let headers = response.headers_mut();
        headers.insert(header::ETAG, tag.parse().map_err(|_| Error::INTERNAL)?);
        headers.insert(header::CACHE_CONTROL, "private, no-cache".parse().unwrap());
        headers.insert("x-map-role", role.name().parse().unwrap());
        Ok(response)
    })
    .await
}

fn read_snapshot(db: &Connection, map: i64, name: String, revision: i64) -> Api<Snapshot> {
    let mut origins = origins::read(db, map)?;
    let mut scans = HashMap::<i64, Vec<Signature>>::new();
    for (system, signature) in rows(
        db,
        "SELECT system_id,signature,added_at,kind,latest_batch FROM system_signatures
         JOIN visible_nodes USING(map_id,system_id)
         WHERE map_id=? ORDER BY system_id,signature",
        map,
        |r| {
            let kind: Option<String> = r.get(3)?;
            Ok((
                r.get(0)?,
                Signature {
                    id: r.get(1)?,
                    added_at: r.get(2)?,
                    wormhole: kind.as_deref() == Some("wormhole"),
                    kind,
                    latest_batch: r.get(4)?,
                },
            ))
        },
    )? {
        scans.entry(system).or_default().push(signature);
    }
    let nodes = rows(
        db,
        "SELECT n.system_id,n.name,n.security,n.class,n.ordinal,n.label,n.custom_label,n.description,
            COALESCE(p.pinned,0),COALESCE(p.status,'none'),COALESCE(p.rally,0),n.last_cut_at
         FROM visible_nodes n LEFT JOIN node_preferences p USING(map_id,system_id)
         WHERE n.map_id=? ORDER BY n.ordinal",
        map,
        |r| {
            let id = r.get(0)?;
            Ok(Node {
                editable:None, removable:None,
                origins: origins.remove(&id).unwrap_or_default(),
                id,
                signatures: scans.remove(&id).unwrap_or_default(),
                name: r.get(1)?,
                security: r.get(2)?,
                class: r.get(3)?,
                ordinal: r.get(4)?,
                label: r.get(5)?,
                custom_label: r.get(6)?,
                description: r.get(7)?,
                pinned: r.get(8)?,
                status: r.get(9)?,
                locked: r.get(8)?,
                rally: r.get(10)?,
                last_cut_at: r.get(11)?,
            })
        },
    )?;
    let time = now();
    let clock = lifecycle::Tranquility::read(db)?;
    let mut links = rows(db,
        "SELECT l.id,l.a,l.b,l.signature,l.code,l.kind,l.lifetime,l.mass_state,l.total_mass_t,l.max_jump_t,
         CASE WHEN l.kind<>'gate' AND l.direction IN ('outbound','inbound') THEN l.direction ELSE 'unknown' END,l.observed_at,
         COALESCE(SUM(p.mass_t),0),COUNT(p.id),l.save_mass,COUNT(p.id) FILTER(WHERE p.source='manual'),
         coalesce(l.first_seen_at,l.observed_at),l.lifetime_until,
         l.kind='unknown' AND l.code IN ('','K162','?') AND l.max_jump_t IS NULL AND NOT l.size_cleared,l.earliest_end_at,
         COUNT(p.id) FILTER(WHERE p.source='esi' AND NOT p.configured_mass)>0
         FROM visible_links l LEFT JOIN passages p ON p.link_id=l.id
         WHERE l.map_id=? AND l.lifetime<>'closed' GROUP BY l.id ORDER BY l.id",
        map, |r| {
            let code: String = r.get(4)?;
            let kind: String = r.get(5)?;
            let max_jump_t = if kind == "gate" { None } else {
                wormhole_jump_mass(&code).or(r.get(9)?)
            };
            let end = if kind == "gate" { None } else {
                Some(lifecycle::deadline(r.get(16)?, r.get(17)?))
            };
            let early = r.get(19)?;
            let lifetime = end.map_or("unknown", |end| lifecycle::window_stage(early, end, time).0);
            let expires_at = end.and_then(|end| clock.removal(end));
            let auto_lifetime = lifecycle::automatic(&r.get::<_, String>(6)?);
            let lifetime_window = end.map(|end| [early.unwrap_or(end).min(end), end]);
            Ok(Link { editable:None, id:r.get(0)?, a:r.get(1)?, b:r.get(2)?, signature:r.get(3)?, code, kind, inferred_code:None, inferred_total_mass_t:None,
                lifetime:lifetime.into(), auto_lifetime, first_seen_at:r.get(16)?, lifetime_window, expires_at, mass_state:r.get(7)?, mass:None, total_mass_t:r.get(8)?, mass_range_t:None, auto_size:r.get(18)?, max_jump_t, direction:r.get(10)?,
                observed_at:r.get(11)?, passed_t:r.get(12)?, count:r.get(13)?, save_mass:r.get(14)?, manual_count:r.get(15)?, has_estimate:r.get(20)? })
        })?;
    let endpoints: HashMap<_, _> = nodes
        .iter()
        .map(|n| {
            (
                n.id,
                Endpoint {
                    id: n.id,
                    class: n.class.clone(),
                },
            )
        })
        .collect();
    let checks = mass::load(db, map)?;
    for link in &mut links {
        // Also cover legacy and restored links without rewriting map history.
        if let Some((a, b)) = endpoints.get(&link.a).zip(endpoints.get(&link.b)) {
            if link.kind != "gate" && has_c1(a, b) {
                link.kind = "medium".into();
                link.max_jump_t = Some(c1_jump_limit(&link.code));
                link.auto_size = false;
            } else if link.auto_size {
                // Apply the same default to new and already open holes. Keep
                // the observed data separate so changing K162 can update it.
                link.kind = default_ship_size(a, b, &link.direction).into();
            }
            link.inferred_code = link.infer_code(a, b);
        }
        link.apply_passage_mass(&endpoints, checks.get(&link.id).map_or(&[], Vec::as_slice));
        if link.total_mass_t.is_none() {
            link.inferred_total_mass_t = link.inferred_code.and_then(wormholes::total_mass);
        }
    }
    let pilots = rows(db,
        "SELECT c.id,c.name,t.shared_by,c.system_id,c.ship,c.ship_mass_t,c.online,c.seen_at,c.status,
         t.shared_by=m.owner_id OR (c.id<>t.shared_by AND EXISTS(SELECT 1 FROM tracking_required WHERE map_id=t.map_id)),
         c.ship_type_id FROM map_tracking t
         JOIN characters c ON c.id=t.character_id JOIN maps m ON m.id=t.map_id WHERE t.map_id=? ORDER BY c.name",
        map, |r| Ok(Pilot { id:r.get(0)?, name:r.get(1)?, user_id:r.get(2)?, system_id:r.get(3)?,
            ship:r.get(4)?, ship_mass_t:r.get(5)?, online:r.get(6)?, seen_at:r.get(7)?, status:r.get(8)?,
            automatic:r.get(9)?, ship_type_id:r.get(10)? }))?;
    let (creator, require_tracking, auto_archive_on_collapse) = db.query_row(
        "SELECT owner_id, EXISTS(SELECT 1 FROM tracking_required WHERE map_id=maps.id),
            EXISTS(SELECT 1 FROM auto_archive_on_collapse WHERE map_id=maps.id)
         FROM maps WHERE id=?",
        [map],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    Ok(Snapshot {
        tranquility_started_at: clock.started_at,
        creator,
        require_tracking,
        auto_archive_on_collapse,
        id: map,
        name,
        revision,
        chain_order: chain_order(db, map)?,
        common_routes: common_routes(db, map)?,
        nodes,
        links,
        pilots,
    })
}

fn chain_order(db: &Connection, map: i64) -> Api<Vec<i64>> {
    rows(
        db,
        "SELECT system_id FROM chain_positions WHERE map_id=? ORDER BY position",
        map,
        |r| r.get(0),
    )
}

fn pinned_ids(db: &Connection, map: i64) -> Api<Vec<i64>> {
    rows(
        db,
        "SELECT n.system_id FROM visible_nodes n JOIN node_preferences p USING(map_id,system_id)
              WHERE n.map_id=? AND p.pinned=1 ORDER BY n.ordinal",
        map,
        |r| r.get(0),
    )
}

#[derive(Deserialize)]
pub struct ChainOrder {
    previous: Vec<i64>,
    systems: Vec<i64>,
}

fn store_chain_order(db: &Connection, map: i64, systems: &[i64]) -> Api<()> {
    db.execute("DELETE FROM chain_positions WHERE map_id=?", [map])?;
    let mut insert =
        db.prepare_cached("INSERT INTO chain_positions(map_id,system_id,position) VALUES(?,?,?)")?;
    for (position, id) in systems.iter().enumerate() {
        insert.execute((map, id, position as i64))?;
    }
    Ok(())
}

fn reorder_chains(db: &Connection, map: i64, input: ChainOrder) -> Api<()> {
    // Compare the list itself: pilot updates also increment the map revision.
    if input.previous != chain_order(db, map)? {
        return Err(Error(
            StatusCode::CONFLICT,
            "Порядок цепочек уже изменён. Список обновлён.",
        ));
    }
    let mut pins = pinned_ids(db, map)?;
    let mut requested = input.systems.clone();
    pins.sort_unstable();
    requested.sort_unstable();
    if requested != pins {
        return Err(Error(
            StatusCode::CONFLICT,
            "Состав закреплённых систем изменился. Список обновлён.",
        ));
    }
    store_chain_order(db, map, &input.systems)
}

pub async fn set_chain_order(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
    Json(input): Json<ChainOrder>,
) -> Api<StatusCode> {
    edit(app, headers, map, Role::Admin, move |db, _| {
        reorder_chains(db, map, input)?;
        db.execute(
            "INSERT INTO record_event(map_id,event,target) VALUES(?,'map.order','')",
            [map],
        )?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

#[derive(Deserialize)]
pub struct ChainMove {
    systems: Vec<i64>,
    origin: i64,
}

pub async fn move_systems(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
    Json(input): Json<ChainMove>,
) -> Api<Json<usize>> {
    edit(app, headers, map, Role::Admin, move |db, _| {
        Ok(Json(origins::reassign(
            db,
            map,
            &input.systems,
            input.origin,
        )?))
    })
    .await
}

pub(crate) const TRADE_HUBS: [i64; 5] = [30000142, 30002187, 30002659, 30002053, 30002510];

fn common_routes(db: &Connection, map: i64) -> Api<Vec<i64>> {
    let mut targets = pinned_ids(db, map)?;
    targets.extend(TRADE_HUBS);
    let overrides = rows(
        db,
        "SELECT system_id,enabled FROM route_overrides WHERE map_id=? ORDER BY system_id",
        map,
        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?)),
    )?;
    let mut excluded = std::collections::HashSet::new();
    for (id, enabled) in overrides {
        if enabled {
            targets.push(id);
        } else {
            excluded.insert(id);
        }
    }
    targets.retain(|id| excluded.insert(*id));
    Ok(targets)
}

#[derive(Deserialize)]
pub struct RouteEdit {
    system_id: i64,
    enabled: bool,
}

pub async fn set_route(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
    Json(input): Json<RouteEdit>,
) -> Api<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| access(db, map, user, Role::Admin)).await?;
    let system = app.eve.system(input.system_id).await?;
    edit(app, headers, map, Role::Admin, move |db, _| {
        if common_routes(db, map)?.contains(&system.id) != input.enabled {
            let default =
                TRADE_HUBS.contains(&system.id) || pinned_ids(db, map)?.contains(&system.id);
            if input.enabled == default {
                db.execute(
                    "DELETE FROM route_overrides WHERE map_id=? AND system_id=?",
                    (map, system.id),
                )?;
            } else {
                db.execute(
                    "INSERT INTO route_overrides VALUES(?,?,?)
                     ON CONFLICT(map_id,system_id) DO UPDATE SET enabled=excluded.enabled",
                    (map, system.id, input.enabled),
                )?;
            }
            let event = if input.enabled {
                "map.route_add"
            } else {
                "map.route_remove"
            };
            db.execute(
                "INSERT INTO record_event(map_id,event,target) VALUES(?,?,?)",
                (map, event, system.name),
            )?;
        }
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

// Generated by tools/update-universe.py. Loot: NPC buy orders from ESI.
// Security Office: CONCORD and DED lowsec stations from the CCP SDE.
static ROUTE_SYSTEMS: LazyLock<HashMap<String, Vec<i64>>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("route_systems.json")).expect("invalid route systems")
});

#[derive(Deserialize)]
pub struct RouteRequest {
    from: i64,
    targets: Option<String>,
    category: Option<String>,
    #[serde(default)]
    band: DestinationBand,
    #[serde(default)]
    avoid_wormholes: bool,
    #[serde(default)]
    include_thera: bool,
}

pub async fn routes(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
    Query(query): Query<RouteRequest>,
) -> Api<Json<std::sync::Arc<Vec<MapRoute>>>> {
    let user = auth::user(&app, &headers).await?;
    let mut extra = Vec::new();
    if let Some(targets) = query.targets {
        for id in targets.split(',') {
            if extra.len() == 24 {
                return Err(Error::BAD);
            }
            extra.push(id.parse::<i64>().map_err(|_| Error::BAD)?);
        }
    }
    let origin = query.from;
    let input = app
        .db(move |db| {
            let scope = Scope::load(db, map, user)?;
            scope.node(origin, false)?;
            let valid: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM visible_nodes WHERE map_id=? AND system_id=?)",
                (map, origin),
                |row| row.get(0),
            )?;
            if !valid {
                return Err(Error::NOT_FOUND);
            }
            let mut nearest = None;
            let mut included = std::collections::HashSet::new();
            let mut targets = match query.category.as_deref() {
                None => {
                    // Keep the original API for clients that still send extra targets.
                    included.insert(origin);
                    let mut common = common_routes(db, map)?;
                    scope.routes(&mut common);
                    common.extend(extra);
                    common
                }
                Some("custom") => extra,
                Some("trade_hubs") => TRADE_HUBS.to_vec(),
                Some("thera") => vec![31000005],
                Some("turnur") => vec![30002086],
                Some(key) => {
                    nearest = Some(query.band);
                    ROUTE_SYSTEMS.get(key).ok_or(Error::BAD)?.clone()
                }
            };
            targets.retain(|id| included.insert(*id));

            let connections = rows(
                db,
                "SELECT id,min(a,b),max(a,b) FROM visible_links
             WHERE map_id=? AND lifetime<>'closed' AND kind<>'gate' ORDER BY 2,3",
                map,
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )?;
            let mut connections: Vec<_> = connections
                .into_iter()
                .filter(|(id, _, _)| scope.sees_link(*id))
                .map(|(_, a, b)| (a, b))
                .collect();
            connections.dedup();
            Ok(MapRouteInput {
                origin,
                targets,
                nearest,
                connections,
                avoid_wormholes: query.avoid_wormholes,
                ..Default::default()
            })
        })
        .await?;
    Ok(Json(app.eve.map_routes(input, query.include_thera).await?))
}

#[derive(Default, Deserialize)]
pub struct NodeEdit {
    origins: Option<Vec<i64>>,
    split_branch: Option<bool>,
    ordinal: Option<i64>,
    label: Option<String>,
    custom_label: Option<String>,
    description: Option<String>,
    pinned: Option<bool>,
    status: Option<String>,
    // Older clients can still update the same setting through this field.
    locked: Option<bool>,
    rally: Option<bool>,
    rally_client: Option<u32>,
}

impl NodeEdit {
    fn required_role(&self) -> Role {
        // Both the current and legacy fields control pinning.
        if self.pinned.is_some()
            || self.locked.is_some()
            || self.origins.is_some()
            || self.split_branch.is_some()
        {
            Role::Admin
        } else {
            Role::Member
        }
    }

    fn validate(&self) -> Api<()> {
        if self
            .ordinal
            .is_some_and(|ordinal| !(0..=9_007_199_254_740_991).contains(&ordinal))
        {
            return Err(Error(
                StatusCode::BAD_REQUEST,
                "Номер системы должен быть целым неотрицательным числом",
            ));
        }
        if self.status.as_deref().is_some_and(|status| {
            !matches!(
                status,
                "none" | "home" | "safe" | "looking" | "caution" | "target" | "danger"
            )
        }) {
            return Err(Error::BAD);
        }
        clean(self.label.as_deref().unwrap_or_default(), 48, false)?;
        clean(self.custom_label.as_deref().unwrap_or_default(), 12, false)?;
        if let Some(description) = self.description.as_deref() {
            let description = description.trim();
            if description.chars().count() > 4_000
                || description
                    .chars()
                    .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
            {
                return Err(Error::BAD);
            }
        }
        Ok(())
    }

    fn save_preferences(&self, db: &Connection, map: i64, system: i64) -> Api<()> {
        let pinned = self.pinned.or(self.locked);
        if self.split_branch.is_some() && pinned != Some(true) {
            return Err(Error::BAD);
        }
        if let Some(pin) = pinned {
            let mut order = chain_order(db, map)?;
            if order.is_empty() {
                order = pinned_ids(db, map)?;
            }
            if pin && !order.contains(&system) {
                order.push(system);
            } else if !pin {
                order.retain(|id| *id != system);
            }
            store_chain_order(db, map, &order)?;
        }
        // Live pings are transient. Only legacy clients store a rally preference.
        if let (Some(active), Some(client)) = (self.rally, self.rally_client) {
            db.execute(
                "INSERT INTO live_rallies(map_id,system_id,active,actor,client)
                 SELECT ?,?,?,name,? FROM event_actor",
                (map, system, active, client),
            )?;
        }
        let rally = self.rally.filter(|_| self.rally_client.is_none());
        if pinned.is_some() || self.status.is_some() || rally.is_some() {
            db.execute("INSERT INTO node_preferences(map_id,system_id,pinned,status,rally)
                VALUES(?1,?2,COALESCE(?3,0),COALESCE(?4,'none'),COALESCE(?5,0))
                ON CONFLICT(map_id,system_id) DO UPDATE SET
                   pinned=COALESCE(?3,node_preferences.pinned), status=COALESCE(?4,node_preferences.status),
                   rally=COALESCE(?5,node_preferences.rally)",
                (map,system,pinned,&self.status,rally))?;
        }
        if let Some(pin) = pinned {
            origins::pin_changed(db, map, system, pin, self.split_branch)?;
        }
        if let Some(ids) = &self.origins {
            origins::set(db, map, system, ids)?;
        }
        Ok(())
    }
}

#[derive(Deserialize)]
pub struct NodeInput {
    system_id: i64,
    #[serde(flatten)]
    fields: NodeEdit,
}

pub async fn add_node(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
    Json(input): Json<NodeInput>,
) -> Api<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    let required = input.fields.required_role();
    app.db(move |db| access(db, map, user, required)).await?;
    let system = app.eve.system(input.system_id).await?;
    edit(app, headers, map, required, move |db, _| {
        input.fields.validate()?;
        if !restore_node(db, map, system.id)? {
            insert_node(db, map, &system)?;
        }
        input.fields.save_fields(db, map, system.id)?;
        Ok(StatusCode::CREATED)
    })
    .await
}

fn restore_node(db: &Connection, map: i64, system: i64) -> Api<bool> {
    Ok(db.execute(
        "UPDATE map_node_deletion_items SET restored_at=? WHERE map_id=? AND system_id=? AND restored_at IS NULL",
        (now(), map, system),
    )? > 0)
}

fn ensure_node(db: &Connection, map: i64, system: &System) -> Api<()> {
    match insert_node(db, map, system) {
        Err(Error(StatusCode::CONFLICT, _)) => Ok(()),
        result => result,
    }
}

fn insert_node(db: &Connection, map: i64, system: &System) -> Api<()> {
    let duplicate: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM nodes WHERE map_id=? AND system_id=?)",
        (map, system.id),
        |r| r.get(0),
    )?;
    if duplicate {
        return Err(Error::CONFLICT);
    }
    // A manually assigned number can be ahead of the automatic counter.
    let ordinal: i64 = db.query_row(
        "INSERT INTO nodes (map_id,system_id,name,security,class,ordinal)
         SELECT m.id,?1,?2,?3,?4,
           CASE WHEN EXISTS (SELECT 1 FROM nodes WHERE map_id=m.id AND ordinal=m.next_ordinal)
             THEN (SELECT n.ordinal+1 FROM nodes n
                   WHERE n.map_id=m.id AND n.ordinal>=m.next_ordinal
                     AND NOT EXISTS (SELECT 1 FROM nodes WHERE map_id=m.id AND ordinal=n.ordinal+1)
                   ORDER BY n.ordinal LIMIT 1)
             ELSE m.next_ordinal END
         FROM maps m WHERE m.id=?5
         RETURNING ordinal",
        params![system.id, system.name, system.security, system.class, map],
        |r| r.get(0),
    )?;
    db.execute(
        "UPDATE maps SET next_ordinal=?+1 WHERE id=?",
        (ordinal, map),
    )?;
    Ok(())
}

impl NodeEdit {
    fn save_fields(&self, db: &Connection, map: i64, system: i64) -> Api<()> {
        if let Some(ordinal) = self.ordinal {
            // Legacy maps use ordinal order until a shared list exists.
            // Freeze that order before renumbering a pinned system.
            if chain_order(db, map)?.is_empty() {
                let pins = pinned_ids(db, map)?;
                if pins.contains(&system) {
                    store_chain_order(db, map, &pins)?;
                }
            }
            let taken: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM nodes WHERE map_id=? AND ordinal=? AND system_id<>?)",
                (map, ordinal, system),
                |r| r.get(0),
            )?;
            if taken {
                return Err(Error(
                    StatusCode::CONFLICT,
                    "Этот порядковый номер уже занят",
                ));
            }
        }
        changed(db.execute(
            "UPDATE nodes SET label=COALESCE(?1,label),custom_label=COALESCE(?2,custom_label),
                description=COALESCE(?3,description),ordinal=COALESCE(?4,ordinal)
             WHERE map_id=?5 AND system_id=?6 AND EXISTS (
                 SELECT 1 FROM visible_nodes WHERE map_id=?5 AND system_id=?6
             )",
            (
                self.label.as_deref().map(str::trim),
                self.custom_label.as_deref().map(str::trim),
                self.description.as_deref().map(str::trim),
                self.ordinal,
                map,
                system,
            ),
        )?)?;
        self.save_preferences(db, map, system)
    }
}

pub async fn edit_node(
    State(app): State<App>,
    Path((map, system)): Path<(i64, i64)>,
    headers: HeaderMap,
    Json(input): Json<NodeEdit>,
) -> Api<StatusCode> {
    let minimum = if input.required_role() == Role::Admin {
        Role::Admin
    } else {
        Role::Guest
    };
    edit(app, headers, map, minimum, move |db, user| {
        Scope::load(db, map, user)?.node(system, true)?;
        input.validate()?;
        input.save_fields(db, map, system)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

#[derive(Deserialize)]
pub struct SignatureEdit {
    added_at: i64,
    previous: Option<String>,
    kind: String,
}

pub async fn set_signature_kind(
    State(app): State<App>,
    Path((map, system, id)): Path<(i64, i64, String)>,
    headers: HeaderMap,
    Json(input): Json<SignatureEdit>,
) -> Api<StatusCode> {
    let kind = match input.kind.as_str() {
        "unknown" => None,
        "wormhole" | "data" | "relic" | "gas" | "combat" | "ore" => Some(input.kind),
        _ => return Err(Error::BAD),
    };
    edit(app, headers, map, Role::Guest, move |db, user| {
        Scope::load(db,map,user)?.node(system,true)?;
        let name: String = db
            .query_row(
                "SELECT name FROM visible_nodes WHERE map_id=? AND system_id=?",
                (map, system),
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Error::NOT_FOUND)?;
        // A scanner update or a reused ID must not be overwritten by a stale menu.
        let changed = db.execute(
            "UPDATE system_signatures SET kind=?
             WHERE map_id=? AND system_id=? AND signature=? AND added_at=? AND kind IS ?",
            (&kind, map, system, &id, input.added_at, &input.previous),
        )?;
        if changed == 0 {
            return Err(Error(StatusCode::CONFLICT, "Сигнатура уже изменилась или удалена. Проверьте список."));
        }
        db.execute(
            "INSERT INTO record_event(map_id,event,target,details)
             VALUES(?,'node.signatures',?,json_object('signature',?,'signature_type',COALESCE(?,'unknown')))",
            (map, name, id, kind),
        )?;
        Ok(StatusCode::NO_CONTENT)
    }).await
}

#[derive(Deserialize)]
pub struct Scan {
    previous: Vec<String>,
    ids: Vec<String>,
    #[serde(default)]
    types: HashMap<String, String>,
    #[serde(default)]
    wormholes: Vec<String>,
    #[serde(default)]
    lazy_delete: bool,
    #[serde(default)]
    undo_seconds: u8,
    #[serde(default)]
    clear: bool,
}

// Undo and a scan that sees a recently removed ID both recover the original
// row. Consuming it here prevents an old undo from affecting a later deletion.
fn restore_signatures(db: &Connection, map: i64, system: i64, ids: &str) -> Api<usize> {
    let restored = db.execute(
        "INSERT INTO system_signatures(map_id,system_id,signature,added_at,kind,latest_batch)
         SELECT map_id,system_id,signature,added_at,kind,latest_batch FROM signature_deletions
         WHERE map_id=? AND system_id=? AND signature IN (SELECT value FROM json_each(?))
           AND expires_at>unixepoch('subsec')",
        (map, system, ids),
    )?;
    if restored > 0 {
        db.execute(
            "DELETE FROM signature_deletions WHERE map_id=? AND system_id=?
             AND signature IN (SELECT value FROM json_each(?))",
            (map, system, ids),
        )?;
    }
    Ok(restored)
}

pub async fn undo_signatures(
    State(app): State<App>,
    Path((map, system, batch)): Path<(i64, i64, i64)>,
    headers: HeaderMap,
) -> Api<Json<usize>> {
    edit(app, headers, map, Role::Guest, move |db, user| {
        Scope::load(db, map, user)?.node(system, true)?;
        let (name, ids): (String, String) = db
            .query_row(
                "SELECT n.name,json_group_array(d.signature) FROM signature_deletions d
                 JOIN visible_nodes n USING(map_id,system_id)
                 WHERE d.map_id=? AND d.system_id=? AND d.deleted_by=? AND d.batch=?
                 GROUP BY n.name",
                (map, system, user, batch),
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or(Error::NOT_FOUND)?;
        let count = restore_signatures(db, map, system, &ids)?;
        if count == 0 {
            return Err(Error(StatusCode::GONE, "Время отмены истекло."));
        }
        db.execute(
            "INSERT INTO record_event(map_id,event,target,details)
             VALUES(?,'node.signatures',?,json_object('restored',?))",
            (map, name, count),
        )?;
        Ok(Json(count))
    })
    .await
}

pub async fn sync_signatures(
    State(app): State<App>,
    Path((map, system)): Path<(i64, i64)>,
    headers: HeaderMap,
    Json(mut scan): Json<Scan>,
) -> Api<Response> {
    for id in &mut scan.ids {
        id.make_ascii_uppercase();
        let bytes = id.as_bytes();
        if bytes.len() != 7
            || bytes[3] != b'-'
            || !bytes[..3].iter().all(u8::is_ascii_uppercase)
            || !bytes[4..].iter().all(u8::is_ascii_digit)
        {
            return Err(Error::BAD);
        }
    }
    // An empty scanner paste must never be treated as an explicit deletion.
    if scan.ids.is_empty() != scan.clear
        || (scan.clear && scan.previous.is_empty())
        || !matches!(scan.undo_seconds, 0 | 10 | 30)
    {
        return Err(Error::BAD);
    }
    scan.ids.sort_unstable();
    scan.ids.dedup();
    let mut types = HashMap::new();
    for (mut id, kind) in scan.types.into_iter().chain(
        scan.wormholes
            .into_iter()
            .map(|id| (id, "wormhole".to_owned())),
    ) {
        id.make_ascii_uppercase();
        if scan.ids.binary_search(&id).is_err()
            || kind.trim().is_empty()
            || kind.eq_ignore_ascii_case("unknown")
            || kind.len() > 128
            || kind.chars().any(char::is_control)
            || types.insert(id, kind).is_some()
        {
            return Err(Error::BAD);
        }
    }
    scan.previous.sort_unstable();
    edit(app, headers, map, Role::Guest, move |db, user| {
        Scope::load(db,map,user)?.node(system,true)?;
        // Each committed edit increments the map revision, even within the same second.
        let (name, batch): (String, i64) = db.query_row(
            "SELECT n.name,m.revision FROM visible_nodes n JOIN maps m ON m.id=n.map_id
             WHERE n.map_id=? AND n.system_id=?",
            (map, system), |r| Ok((r.get(0)?, r.get(1)?)),
        ).optional()?.ok_or(Error::NOT_FOUND)?;
        // Compare only this system's scan. Pilot updates also advance the map revision.
        let current = db.prepare_cached(
            "SELECT signature FROM system_signatures WHERE map_id=? AND system_id=? ORDER BY signature"
        )?.query_map((map, system), |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if current != scan.previous {
            return Err(Error(StatusCode::CONFLICT, "Список сигнатур уже изменился. Проверьте его и повторите действие."));
        }
        let ids = serde_json::to_string(&scan.ids).map_err(|_| Error::INTERNAL)?;
        db.execute("DELETE FROM signature_deletions WHERE expires_at<=unixepoch('subsec')", [])?;
        let removed = if scan.lazy_delete || scan.clear {
            if scan.undo_seconds > 0 {
                db.execute(
                    "INSERT INTO signature_deletions
                       (map_id,system_id,signature,added_at,kind,latest_batch,deleted_by,batch,expires_at)
                     SELECT map_id,system_id,signature,added_at,kind,latest_batch,?,?,unixepoch('subsec')+?
                     FROM system_signatures WHERE map_id=? AND system_id=?
                       AND signature NOT IN (SELECT value FROM json_each(?))",
                    (user, batch, scan.undo_seconds, map, system, &ids),
                )?;
            }
            db.execute(
                "DELETE FROM system_signatures WHERE map_id=? AND system_id=?
                 AND signature NOT IN (SELECT value FROM json_each(?))",
                (map, system, &ids),
            )?
        } else {
            0
        };
        let incoming = scan.ids.iter().filter(|id| current.binary_search(id).is_err()).count();
        let restored = if incoming > 0 {
            restore_signatures(db, map, system, &ids)?
        } else {
            0
        };
        // Two scans may arrive in the same second. Only a genuinely new ID
        // retires the preceding batch, never a repeat, identification or deletion.
        if incoming > restored {
            db.execute(
                "UPDATE system_signatures SET latest_batch=0
                 WHERE map_id=? AND system_id=? AND latest_batch=1",
                (map, system),
            )?;
            db.execute(
                "UPDATE signature_deletions SET latest_batch=0
                 WHERE map_id=? AND system_id=? AND latest_batch=1",
                (map, system),
            )?;
        }
        let added = db.execute(
            "INSERT INTO system_signatures(map_id,system_id,signature,added_at)
             SELECT ?,?,value,unixepoch() FROM json_each(?) WHERE true
             ON CONFLICT(map_id,system_id,signature) DO NOTHING",
            (map, system, &ids),
        )?;
        // A less detailed scan (or a manual deletion) must not undo a known type.
        let identified = db.execute(
            "UPDATE system_signatures SET kind=t.value FROM json_each(?) AS t
             WHERE map_id=? AND system_id=? AND signature=t.key AND kind IS NULL",
            (serde_json::to_string(&types).map_err(|_| Error::INTERNAL)?, map, system),
        )?;
        if added + removed + identified + restored > 0 {
            db.execute(
                "INSERT INTO record_event(map_id,event,target,details,signature_added)
                 VALUES(?,'node.signatures',?,json_object('added',?,'removed',?,'identified',?,'restored',?),?)",
                (map, name, added, removed, identified, restored, added),
            )?;
        }
        if removed > 0 && scan.undo_seconds > 0 {
            return Ok(Json(serde_json::json!({"batch":batch,"removed":removed})).into_response());
        }
        Ok(StatusCode::NO_CONTENT.into_response())
    }).await
}

pub async fn remove_node(
    State(app): State<App>,
    Path((map, system)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Api<StatusCode> {
    edit(app, headers, map, Role::Guest, move |db, user| {
        Scope::load(db, map, user)?.delete(db, map, &[system])?;
        archive_nodes(db, map, user, &[system])?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

#[derive(Deserialize)]
pub struct DeleteNodes {
    systems: Vec<i64>,
}

#[derive(Serialize)]
pub struct DeleteResult {
    id: i64,
    count: usize,
    locked: usize,
}

fn archive_nodes(
    db: &Connection,
    map: i64,
    user: impl Into<Option<i64>>,
    systems: &[i64],
) -> Api<DeleteResult> {
    if systems.is_empty() {
        return Err(Error::BAD);
    }
    db.execute(
        "INSERT INTO map_node_deletions(map_id,deleted_by,deleted_at) VALUES(?,?,?)",
        (map, user.into(), now()),
    )?;
    let id = db.last_insert_rowid();
    let selected = serde_json::to_string(systems).map_err(|_| Error::INTERNAL)?;
    let locked: usize = db.query_row(
        "SELECT COUNT(*) FROM visible_nodes n JOIN node_preferences p USING(map_id,system_id)
         WHERE n.map_id=?1 AND p.pinned=1 AND n.system_id IN (SELECT value FROM json_each(?2))",
        (map, &selected),
        |row| row.get(0),
    )?;
    let count = db.execute(
        "INSERT INTO map_node_deletion_items(deletion_id,map_id,system_id,ordinal)
         SELECT ?1,n.map_id,n.system_id,n.ordinal FROM visible_nodes n
         LEFT JOIN node_preferences p USING(map_id,system_id)
         WHERE n.map_id=?2 AND COALESCE(p.pinned,0)=0
           AND n.system_id IN (SELECT value FROM json_each(?3))",
        (id, map, selected),
    )?;
    if count == 0 {
        if locked > 0 {
            return Err(Error(
                StatusCode::CONFLICT,
                "Закреплённые системы защищены от удаления. Снять закрепление может администратор.",
            ));
        }
        return Err(Error::NOT_FOUND);
    }
    Ok(DeleteResult { id, count, locked })
}

pub async fn delete_nodes(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
    Json(input): Json<DeleteNodes>,
) -> Api<(StatusCode, Json<DeleteResult>)> {
    edit(app, headers, map, Role::Guest, move |db, user| {
        Scope::load(db, map, user)?.delete(db, map, &input.systems)?;
        Ok((
            StatusCode::CREATED,
            Json(archive_nodes(db, map, user, &input.systems)?),
        ))
    })
    .await
}

#[derive(Deserialize)]
pub struct DeletionPage {
    before: Option<i64>,
}

#[derive(Serialize)]
pub struct NodeDeletion {
    id: i64,
    cut: Option<String>,
    deleted_by: Option<String>,
    deleted_at: i64,
    systems: Vec<DeletedSystem>,
}

#[derive(Serialize)]
struct DeletedSystem {
    name: String,
    ordinal: i64,
    restored: bool,
}

pub async fn node_deletions(
    State(app): State<App>,
    Path(map): Path<i64>,
    Query(page): Query<DeletionPage>,
    headers: HeaderMap,
) -> Api<Json<Vec<NodeDeletion>>> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| {
        access(db, map, user, Role::Member)?;
        let mut query = db.prepare_cached(
            "SELECT d.id,u.name,d.deleted_at,n.name,i.ordinal,i.restored_at IS NOT NULL,
                (SELECT l.close_reason FROM mass_deletions md JOIN links l ON l.id=md.link_id WHERE md.deletion_id=d.id)
             FROM (SELECT * FROM map_node_deletions WHERE map_id=?1 AND id<?2 ORDER BY id DESC LIMIT 30) d
             JOIN map_node_deletion_items i ON i.deletion_id=d.id
             JOIN nodes n ON n.map_id=i.map_id AND n.system_id=i.system_id
             LEFT JOIN users u ON u.id=d.deleted_by
             ORDER BY d.id DESC,i.ordinal",
        )?;
        let mut rows = query.query((map, page.before.unwrap_or(i64::MAX)))?;
        let mut history: Vec<NodeDeletion> = Vec::new();
        while let Some(row) = rows.next()? {
            let id = row.get(0)?;
            if history.last().is_none_or(|entry| entry.id != id) {
                history.push(NodeDeletion { id, deleted_by: row.get(1)?, deleted_at: row.get(2)?, cut: row.get(6)?, systems: Vec::new() });
            }
            history.last_mut().unwrap().systems.push(DeletedSystem {
                name: row.get(3)?, ordinal: row.get(4)?, restored: row.get(5)?,
            });
        }
        Ok(Json(history))
    }).await
}

pub async fn restore_nodes(
    State(app): State<App>,
    Path((map, deletion)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Api<Json<usize>> {
    edit(app, headers, map, Role::Member, move |db, _| {
        let allowed: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM map_node_deletions WHERE id=? AND map_id=?)",
            (deletion, map),
            |row| row.get(0),
        )?;
        if !allowed {
            return Err(Error::NOT_FOUND);
        }
        restore_batch(db, map, deletion)
    })
    .await
}

pub async fn undo_deletion(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
) -> Api<Json<usize>> {
    edit(app, headers, map, Role::Member, move |db, user| {
        let deletion = db
            .query_row(
                "SELECT d.id FROM map_node_deletions d WHERE d.map_id=? AND d.deleted_by=?
             AND EXISTS (SELECT 1 FROM map_node_deletion_items i
                         WHERE i.deletion_id=d.id AND i.restored_at IS NULL)
             ORDER BY d.id DESC LIMIT 1",
                (map, user),
                |row| row.get(0),
            )
            .optional()?
            .ok_or(Error(StatusCode::NOT_FOUND, "Нет удалений для отмены"))?;
        restore_batch(db, map, deletion)
    })
    .await
}

fn restore_batch(db: &Connection, map: i64, deletion: i64) -> Api<Json<usize>> {
    let count = db.execute(
        "UPDATE map_node_deletion_items SET restored_at=? WHERE deletion_id=? AND map_id=? AND restored_at IS NULL",
        (now(), deletion, map),
    )?;
    Ok(Json(count))
}

fn changed(count: usize) -> Api<StatusCode> {
    if count == 0 {
        return Err(Error::NOT_FOUND);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct LinkEdit {
    signature: String,
    code: String,
    kind: String,
    lifetime: String,
    mass_state: String,
    save_mass: Option<bool>,
    total_mass_t: Option<i64>,
    max_jump_t: Option<i64>,
    direction: String,
}

impl LinkEdit {
    fn normalize(&mut self) -> Api<()> {
        self.signature = clean(&self.signature, 12, false)?.to_ascii_uppercase();
        self.code = clean(&self.code, 12, false)?.to_ascii_uppercase();
        if (self.kind != "gate" && !valid_ship_size(&self.kind))
            || !valid_lifetime(&self.lifetime)
            || !valid_mass_state(&self.mass_state)
            || !valid_link_direction(&self.direction)
            || [self.total_mass_t, self.max_jump_t]
                .into_iter()
                .flatten()
                .any(|v| !(1..=1_000_000_000).contains(&v))
        {
            return Err(Error::BAD);
        }
        if self.code == "GATE" {
            self.code.clear();
            self.kind = "gate".into();
        }
        if self.kind == "gate" {
            self.code.clear();
            self.lifetime = "unknown".into();
            self.mass_state = "unknown".into();
            self.max_jump_t = None;
            self.total_mass_t = None;
            self.save_mass = Some(false);
        } else {
            if self.mass_state == "unknown" {
                self.mass_state = "fresh".into();
            }
            if let Some(limit) = wormhole_jump_mass(&self.code) {
                self.max_jump_t = Some(limit);
            }
        }
        if self.kind == "gate" || self.direction == "both" {
            self.direction = "unknown".into();
        }
        Ok(())
    }
}

fn valid_link_direction(direction: &str) -> bool {
    matches!(direction, "both" | "outbound" | "inbound" | "unknown")
}

fn valid_ship_size(kind: &str) -> bool {
    matches!(
        kind,
        "frigate" | "medium" | "large" | "heavy" | "capital" | "unknown"
    )
}

fn valid_mass_state(state: &str) -> bool {
    matches!(state, "fresh" | "reduced" | "critical" | "unknown")
}

fn valid_lifetime(lifetime: &str) -> bool {
    matches!(
        lifetime,
        "unknown"
            | "stable"
            | "over_24h"
            | "under_24h"
            | "under_4_5h"
            | "under_12h"
            | "under_16h"
            | "under_48h"
            | "eol"
            | "eol_1h"
            | "expired"
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LinkSettings {
    code: Option<String>,
    direction: Option<String>,
    kind: Option<String>,
    mass_state: Option<String>,
    save_mass: Option<bool>,
    lifetime: Option<String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum LinkUpdate {
    Settings(LinkSettings),
    Full(LinkEdit),
}

impl LinkSettings {
    fn save(self, db: &Connection, map: i64, link: i64) -> Api<StatusCode> {
        if self
            .direction
            .as_deref()
            .is_some_and(|direction| !valid_link_direction(direction))
            || self
                .kind
                .as_deref()
                .is_some_and(|kind| !valid_ship_size(kind))
            || self
                .mass_state
                .as_deref()
                .is_some_and(|state| !valid_mass_state(state))
            || self
                .lifetime
                .as_deref()
                .is_some_and(|lifetime| !valid_lifetime(lifetime))
        {
            return Err(Error::BAD);
        }
        let seen = self.mass_state.clone();
        let affects_timer = self.kind.is_some()
            || self.code.is_some()
            || self.direction.is_some()
            || self.lifetime.is_some();
        let code = self
            .code
            .as_deref()
            .map(|code| clean(code, 12, false).map(str::to_ascii_uppercase))
            .transpose()?;
        check_type_change(db, map, link, code.as_deref(), self.direction.as_deref())?;
        let c1 = (self.kind.is_some() || code.is_some()) && link_has_c1(db, map, link)?;
        let kind = if c1 {
            Some("medium")
        } else {
            self.kind.as_deref()
        };
        let jump_mass = if c1 {
            code.as_deref().map(c1_jump_limit)
        } else {
            code.as_deref().and_then(wormhole_jump_mass)
        };
        changed(db.execute(
            "UPDATE links SET
                first_seen_at=CASE WHEN kind='gate' AND ?1 IS NOT NULL AND ?1<>'GATE'
                    THEN COALESCE(first_seen_at,unixepoch()) ELSE first_seen_at END,
                total_mass_t=CASE WHEN ?1='GATE' OR (?1 IS NOT NULL AND ?1<>code) THEN NULL ELSE total_mass_t END,
                max_jump_t=CASE
                    WHEN ?1 IS NULL THEN max_jump_t
                    WHEN ?1='GATE' THEN NULL
                    WHEN ?2 IS NOT NULL THEN ?2
                    WHEN ?1='' AND ?4='unknown' THEN NULL
                    WHEN code=?1 AND kind<>'gate' THEN max_jump_t
                    ELSE NULL END,
                kind=CASE
                    WHEN ?1='GATE' OR (?1 IS NULL AND kind='gate') THEN 'gate'
                    WHEN ?4 IS NOT NULL THEN ?4
                    WHEN ?1 IS NULL OR (code=?1 AND kind<>'gate') THEN kind
                    ELSE 'unknown' END,
                code=COALESCE(CASE WHEN ?1='GATE' THEN '' ELSE ?1 END,code),
                direction=CASE WHEN ?1='GATE' OR (?1 IS NULL AND kind='gate') THEN 'unknown'
                    WHEN ?3 IS NOT NULL THEN CASE WHEN ?3='both' THEN 'unknown' ELSE ?3 END
                    WHEN kind<>'gate' AND direction IN ('outbound','inbound') THEN direction
                    ELSE 'unknown' END,
                mass_state=CASE WHEN ?1='GATE' OR (?1 IS NULL AND kind='gate') THEN 'unknown'
                    ELSE COALESCE(NULLIF(?5,'unknown'),NULLIF(mass_state,'unknown'),'fresh') END,
                lifetime=CASE WHEN ?1='GATE' OR (?1 IS NULL AND kind='gate') THEN 'unknown'
                    ELSE COALESCE(?6,lifetime) END,
                size_cleared=CASE WHEN ?1='GATE' OR ?4 IS NOT NULL AND ?4<>'unknown' THEN 0
                    WHEN ?4='unknown' AND coalesce(?1,'')='' AND kind<>'gate' THEN 1
                    WHEN ?1 IS NOT NULL AND ?1<>'' THEN 0 ELSE size_cleared END,
                save_mass=CASE WHEN ?1='GATE' OR (?1 IS NULL AND kind='gate') THEN 0
                    ELSE COALESCE(?9,save_mass) END
             WHERE map_id=?7 AND id=?8 AND EXISTS (
                 SELECT 1 FROM visible_links WHERE map_id=?7 AND id=?8
             )",
            (
                code,
                jump_mass,
                self.direction,
                kind,
                self.mass_state,
                self.lifetime.map(|value| lifecycle::observation(db, map, link, value)).transpose()?,
                map,
                link,
                self.save_mass,
            ),
        )?)?;
        if affects_timer {
            lifecycle::recalculate(db, link, Some(now()))?;
        }
        if let Some(state) = seen {
            mass::observe(db, link, &state)?;
        }
        Ok(StatusCode::NO_CONTENT)
    }
}

#[derive(Deserialize)]
pub struct LinkInput {
    a: i64,
    b: i64,
    #[serde(default)]
    size_cleared: bool,
    #[serde(flatten)]
    fields: LinkEdit,
}

#[derive(Deserialize)]
pub struct CreateLink {
    #[serde(default)]
    expected_links: usize,
    #[serde(default)]
    ensure_target: bool,
    #[serde(flatten)]
    link: LinkInput,
}

fn check_endpoints(db: &Connection, map: i64, a: i64, b: i64) -> Api<()> {
    if a == b {
        return Err(Error::BAD);
    }
    let count: i64 = db.query_row(
        "SELECT COUNT(*) FROM visible_nodes WHERE map_id=? AND system_id IN (?,?)",
        (map, a, b),
        |r| r.get(0),
    )?;
    if count != 2 {
        return Err(Error::NOT_FOUND);
    }
    Ok(())
}

fn map_endpoint(db: &Connection, map: i64, id: i64) -> Api<Option<Endpoint>> {
    Ok(db
        .query_row(
            "SELECT class FROM visible_nodes WHERE map_id=? AND system_id=?",
            (map, id),
            |r| {
                Ok(Endpoint {
                    id,
                    class: r.get(0)?,
                })
            },
        )
        .optional()?)
}

fn endpoints(db: &Connection, map: i64, a: i64, b: i64) -> Api<(Endpoint, Endpoint)> {
    if a == b {
        return Err(Error::BAD);
    }
    Ok((
        map_endpoint(db, map, a)?.ok_or(Error::NOT_FOUND)?,
        map_endpoint(db, map, b)?.ok_or(Error::NOT_FOUND)?,
    ))
}

fn check_wormhole_type(
    db: &Connection,
    map: i64,
    pair: GatePair,
    code: &str,
    side: &str,
) -> Api<()> {
    if code.is_empty() || matches!(code, "K162" | "GATE") {
        return Ok(());
    }
    let (a, b) = endpoints(db, map, pair.a, pair.b)?;
    if !wormholes::compatible(code, side, &a, &b) {
        return Err(Error(
            StatusCode::BAD_REQUEST,
            "Этот тип червоточины не подходит выбранным системам и стороне K162",
        ));
    }
    Ok(())
}

fn check_type_change(
    db: &Connection,
    map: i64,
    link: i64,
    code: Option<&str>,
    side: Option<&str>,
) -> Api<()> {
    if (code.is_none() && side.is_none())
        || code.is_some_and(|code| matches!(code, "" | "K162" | "GATE"))
    {
        return Ok(());
    }
    let (pair, existing_code, existing_side, kind): (GatePair, String, String, String) = db
        .query_row(
            "SELECT a,b,code,direction,kind FROM visible_links WHERE map_id=? AND id=?",
            (map, link),
            |r| {
                Ok((
                    GatePair {
                        a: r.get(0)?,
                        b: r.get(1)?,
                    },
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                ))
            },
        )
        .optional()?
        .ok_or(Error::NOT_FOUND)?;
    let next_code = code.unwrap_or(&existing_code);
    let next_side = side.map_or(existing_side.as_str(), |side| {
        if side == "both" { "unknown" } else { side }
    });
    if (code.is_none() && kind == "gate")
        || (next_code == existing_code && next_side == existing_side)
    {
        return Ok(());
    }
    check_wormhole_type(db, map, pair, next_code, next_side)
}

fn insert_link(db: &Connection, map: i64, input: &LinkInput, observed_at: i64) -> Api<i64> {
    let LinkInput {
        a,
        b,
        fields: f,
        size_cleared,
    } = input;
    let (from, to) = endpoints(db, map, *a, *b)?;
    let (kind, jump) = if f.kind != "gate" && has_c1(&from, &to) {
        ("medium", Some(c1_jump_limit(&f.code)))
    } else {
        (f.kind.as_str(), f.max_jump_t)
    };
    let lifetime = &f.lifetime;
    db.execute("INSERT INTO links(map_id,a,b,signature,code,kind,lifetime,mass_state,total_mass_t,max_jump_t,direction,observed_at,save_mass,first_seen_at,size_cleared)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,CASE WHEN ?6<>'gate' THEN ?12 END,?14)",
        params![map,a,b,f.signature,f.code,kind,lifetime,f.mass_state,f.total_mass_t,jump,f.direction,observed_at,f.save_mass.unwrap_or(false),size_cleared])?;
    let link = db.last_insert_rowid();
    if f.mass_state != "fresh" {
        mass::observe(db, link, &f.mass_state)?;
    }
    lifecycle::recalculate(db, link, None)?;
    origins::inherit(db, map, *a, *b)?;
    Ok(link)
}

pub fn discover_tracked_jump(
    db: &Transaction<'_>,
    pilot: i64,
    from: &System,
    to: &System,
    gate: bool,
    time: i64,
) -> Api<bool> {
    let maps = db
        .prepare_cached(
            "SELECT t.map_id,t.shared_by FROM map_tracking t
         WHERE t.character_id=?2
         AND (NOT ?4 OR EXISTS (SELECT 1 FROM gate_tracking g
              WHERE g.character_id=t.character_id AND g.user_id=t.shared_by))
         AND NOT EXISTS (SELECT 1 FROM map_node_deletion_items i
            JOIN map_node_deletions d ON d.id=i.deletion_id
            WHERE i.map_id=t.map_id AND i.system_id IN (?1,?3) AND i.restored_at IS NULL
              AND (?4 OR d.deleted_at>=?5))
         AND NOT EXISTS (SELECT 1 FROM visible_links l WHERE l.map_id=t.map_id AND l.lifetime<>'closed'
            AND ((l.a=?1 AND l.b=?3) OR (l.a=?3 AND l.b=?1)))",
        )?
        .query_map((from.id, pilot, to.id, gate, time), |row| Ok((row.get::<_, i64>(0)?,row.get::<_,i64>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut discovered = false;
    for (map, user) in &maps {
        let scope = Scope::load(db, *map, *user)?;
        let inherited = match scope.connect(db, *map, from.id, to.id, true) {
            Ok(roots) => roots,
            Err(Error(StatusCode::FORBIDDEN | StatusCode::NOT_FOUND, _)) => continue,
            Err(e) => return Err(e),
        };
        // A jump can start a disconnected chain. Only its endpoints are visited.
        let fields = LinkEdit {
            signature: String::new(),
            code: String::new(),
            kind: if gate { "gate" } else { "unknown" }.into(),
            lifetime: "unknown".into(),
            mass_state: if gate { "unknown" } else { "fresh" }.into(),
            save_mass: None,
            total_mass_t: None,
            max_jump_t: None,
            direction: "unknown".into(),
        };
        create_map_link(
            db,
            *map,
            &LinkInput {
                a: from.id,
                b: to.id,
                size_cleared: false,
                fields,
            },
            0,
            Some(from),
            Some(to),
            time,
        )?;
        discovered = true;
        if !inherited.is_empty() {
            origins::set(db, *map, to.id, &inherited)?;
        } else if !gate && !scope.restricted() {
            origins::arrival(db, *map, from.id, to.id)?;
        }
    }
    Ok(discovered)
}

#[derive(Deserialize)]
pub struct GatePair {
    a: i64,
    b: i64,
}

impl GatePair {
    async fn available(&self, app: &App) -> Api<bool> {
        Ok(app.eve.has_gate(self.a, self.b).await? || app.eve.has_gate(self.b, self.a).await?)
    }

    async fn require_gate(&self, app: &App) -> Api<()> {
        if !self.available(app).await? {
            return Err(Error(
                StatusCode::BAD_REQUEST,
                "Между этими системами нет прямых звёздных врат",
            ));
        }
        Ok(())
    }
}

pub async fn gate_available(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
    Query(pair): Query<GatePair>,
) -> Api<Json<bool>> {
    let user = auth::user(&app, &headers).await?;
    let GatePair { a, b } = pair;
    app.db(move |db| {
        let scope = Scope::load(db, map, user)?;
        scope.node(a, false)?;
        scope.node(b, false)?;
        check_endpoints(db, map, a, b)
    })
    .await?;
    Ok(Json(pair.available(&app).await?))
}

#[derive(Serialize)]
pub struct LinkOptions {
    default_kind: HashMap<&'static str, &'static str>,
    outbound: Vec<&'static str>,
    inbound: Vec<&'static str>,
    total_mass_t: HashMap<&'static str, i64>,
    lifetime_minutes: HashMap<&'static str, i64>,
    gate: Option<bool>,
}

pub async fn link_options(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
    Query(pair): Query<GatePair>,
) -> Api<Json<LinkOptions>> {
    let user = auth::user(&app, &headers).await?;
    let GatePair { a, b } = pair;
    let (a, target) = app
        .db(move |db| {
            let scope = Scope::load(db, map, user)?;
            scope.node(a, false)?;
            if a == b {
                return Err(Error::BAD);
            }
            Ok((
                map_endpoint(db, map, a)?.ok_or(Error::NOT_FOUND)?,
                if scope.sees(b) {
                    map_endpoint(db, map, b)?
                } else {
                    None
                },
            ))
        })
        .await?;
    // Dropping on empty space previews the destination before it is on the map.
    let b = match target {
        Some(endpoint) => endpoint,
        None => Endpoint {
            id: b,
            class: app.eve.system(b).await?.class,
        },
    };
    let outbound = wormholes::types_between(&a, &b);
    let inbound = wormholes::types_between(&b, &a);
    let total_mass_t = outbound
        .iter()
        .chain(&inbound)
        .filter_map(|&code| wormholes::total_mass(code).map(|total| (code, total)))
        .collect();
    Ok(Json(LinkOptions {
        lifetime_minutes: outbound
            .iter()
            .chain(&inbound)
            .filter_map(|&code| wormholes::lifetime_minutes(code).map(|minutes| (code, minutes)))
            .collect(),
        default_kind: ["inbound", "outbound", "unknown"]
            .into_iter()
            .map(|side| (side, default_ship_size(&a, &b, side)))
            .collect(),
        outbound,
        inbound,
        total_mass_t,
        gate: pair.available(&app).await.ok(),
    }))
}

fn check_parallel_links(db: &Connection, map: i64, input: &LinkInput, expected: usize) -> Api<()> {
    let count: usize = db.query_row(
        "SELECT COUNT(*) FROM visible_links WHERE map_id=?1 AND lifetime<>'closed'
         AND ((a=?2 AND b=?3) OR (a=?3 AND b=?2))",
        (map, input.a, input.b),
        |row| row.get(0),
    )?;
    if count != expected {
        return Err(Error(
            StatusCode::CONFLICT,
            "Связи между системами изменились. Проверьте их перед добавлением.",
        ));
    }
    Ok(())
}

pub async fn add_link(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
    Json(request): Json<CreateLink>,
) -> Api<(StatusCode, Json<i64>)> {
    let mut input = request.link;
    input.fields.normalize()?;
    let target = if request.ensure_target || input.fields.kind == "gate" {
        if input.a == input.b {
            return Err(Error::BAD);
        }
        let user = auth::user(&app, &headers).await?;
        let (a, b) = (input.a, input.b);
        app.db(move |db| {
            Scope::load(db, map, user)?.connect(db, map, a, b, request.ensure_target)?;
            if request.ensure_target {
                map_endpoint(db, map, a)?.ok_or(Error::NOT_FOUND)?;
                Ok(())
            } else {
                check_endpoints(db, map, a, b)
            }
        })
        .await?;
        if input.fields.kind == "gate" {
            GatePair { a, b }.require_gate(&app).await?;
        }
        if request.ensure_target {
            Some(app.eve.system(b).await?)
        } else {
            None
        }
    } else {
        None
    };
    edit(app, headers, map, Role::Guest, move |db, user| {
        let inherited =
            Scope::load(db, map, user)?.connect(db, map, input.a, input.b, target.is_some())?;
        let id = create_map_link(
            db,
            map,
            &input,
            request.expected_links,
            None,
            target.as_ref(),
            now(),
        )?;
        if !inherited.is_empty() {
            origins::set(db, map, input.b, &inherited)?;
        }
        Ok((StatusCode::CREATED, Json(id)))
    })
    .await
}

fn create_map_link(
    db: &Transaction<'_>,
    map: i64,
    input: &LinkInput,
    expected: usize,
    origin: Option<&System>,
    target: Option<&System>,
    observed_at: i64,
) -> Api<i64> {
    let mut restored = false;
    for (id, system) in [(input.a, origin), (input.b, target)] {
        let Some(system) = system else { continue };
        if system.id != id {
            return Err(Error::BAD);
        }
        if restore_node(db, map, id)? {
            restored = true;
        } else {
            ensure_node(db, map, system)?;
        }
    }
    if !restored {
        check_parallel_links(db, map, input, expected)?;
    } else if input.fields.kind == "gate" {
        if let Some(id) = db
            .query_row(
                "SELECT id FROM visible_links WHERE map_id=?1 AND lifetime<>'closed' AND kind='gate'
                     AND ((a=?2 AND b=?3) OR (a=?3 AND b=?2))
                     ORDER BY id DESC LIMIT 1",
                (map, input.a, input.b),
                |row| row.get(0),
            )
            .optional()?
        {
            return Ok(id);
        }
    } else {
        // Rediscovery starts a new hole. Keep old passages on their original
        // links, leaving gates and connections to other neighbours untouched.
        db.execute(
            "UPDATE links SET closed_at=?4,close_reason='replaced' WHERE id IN (
                SELECT id FROM visible_links WHERE map_id=?1 AND lifetime<>'closed' AND kind<>'gate'
                AND ((a=?2 AND b=?3) OR (a=?3 AND b=?2)))",
            (map, input.a, input.b, observed_at),
        )?;
    }
    if input.fields.kind != "gate" {
        check_wormhole_type(
            db,
            map,
            GatePair {
                a: input.a,
                b: input.b,
            },
            &input.fields.code,
            &input.fields.direction,
        )?;
    }
    insert_link(db, map, input, observed_at)
}

pub async fn edit_link(
    State(app): State<App>,
    Path((map, link)): Path<(i64, i64)>,
    headers: HeaderMap,
    Json(mut update): Json<LinkUpdate>,
) -> Api<StatusCode> {
    let requests_gate = match &mut update {
        LinkUpdate::Settings(settings) => settings
            .code
            .as_deref()
            .is_some_and(|code| code.trim().eq_ignore_ascii_case("gate")),
        LinkUpdate::Full(fields) => {
            fields.normalize()?;
            fields.kind == "gate"
        }
    };
    if requests_gate {
        let user = auth::user(&app, &headers).await?;
        let pair = app
            .db(move |db| {
                Scope::load(db, map, user)?.link(link, true)?;
                db.query_row(
                    "SELECT a,b FROM visible_links WHERE map_id=? AND id=?",
                    (map, link),
                    |r| {
                        Ok(GatePair {
                            a: r.get(0)?,
                            b: r.get(1)?,
                        })
                    },
                )
                .optional()?
                .ok_or(Error::NOT_FOUND)
            })
            .await?;
        pair.require_gate(&app).await?;
    }
    edit(app, headers, map, Role::Guest, move |db, user| {
        Scope::load(db,map,user)?.link(link,true)?;
        let result = match update {
            LinkUpdate::Settings(settings) => settings.save(db, map, link),
            LinkUpdate::Full(mut fields) => {
                if fields.kind != "gate" {
                    check_type_change(db, map, link, Some(&fields.code), Some(&fields.direction))?;
                    fields.lifetime = lifecycle::observation(db, map, link, fields.lifetime)?;
                    if link_has_c1(db, map, link)? {
                        fields.kind = "medium".into();
                        fields.max_jump_t = Some(c1_jump_limit(&fields.code));
                    }
                }
                let before: Option<String> = db.query_row("SELECT mass_state FROM links WHERE id=?", [link], |r| r.get(0)).optional()?;
                changed(db.execute("UPDATE links SET signature=?,code=?,kind=?,lifetime=?,mass_state=?,total_mass_t=?,max_jump_t=?,direction=?,observed_at=?,save_mass=COALESCE(?12,save_mass),
                    first_seen_at=CASE WHEN kind='gate' AND ?3<>'gate' THEN COALESCE(first_seen_at,?9) ELSE first_seen_at END
                    WHERE map_id=?10 AND id=?11 AND EXISTS (SELECT 1 FROM visible_links WHERE map_id=?10 AND id=?11)",
                    params![fields.signature,fields.code,fields.kind,fields.lifetime,fields.mass_state,fields.total_mass_t,
                        fields.max_jump_t,fields.direction,now(),map,link,fields.save_mass])?)?;
                if before.as_ref() != Some(&fields.mass_state) {
                    mass::observe(db, link, &fields.mass_state)?;
                }
                lifecycle::recalculate(db, link, Some(now()))?;
                Ok::<_, Error>(StatusCode::NO_CONTENT)
            }
        }?;
        lifecycle::check_mass(db, link, now())?;
        Ok(result)
    }).await
}

pub async fn remove_link(
    State(app): State<App>,
    Path((map, link)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Api<StatusCode> {
    edit(app, headers, map, Role::Guest, move |db, user| {
        Scope::load(db, map, user)?.link(link, true)?;
        lifecycle::mark_cut(db, link, now())?;
        changed(db.execute(
            "DELETE FROM links WHERE map_id=?1 AND id=?2
            AND EXISTS (SELECT 1 FROM visible_links WHERE map_id=?1 AND id=?2)",
            (map, link),
        )?)
    })
    .await
}

// A pilot saw the hole close. Unlike a removal by hand it counts as a collapse,
// so an empty branch can be archived.
pub async fn collapse_link(
    State(app): State<App>,
    Path((map, link)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Api<StatusCode> {
    edit(app, headers, map, Role::Guest, move |db, user| {
        Scope::load(db, map, user)?.link(link, true)?;
        check_link(db, map, link, false)?;
        lifecycle::close(db, link, now(), "rolled")?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

fn check_link(db: &Connection, map: i64, link: i64, archived: bool) -> Api<()> {
    let kind: String = db
        .query_row(
            "SELECT kind FROM visible_links WHERE map_id=?1 AND id=?2
             UNION ALL SELECT kind FROM links l WHERE ?3 AND map_id=?1 AND id=?2 AND close_reason IN ('mass','rolled')
             AND NOT EXISTS (SELECT 1 FROM map_node_deletion_items d WHERE d.map_id=l.map_id
                 AND d.system_id IN (l.a,l.b) AND d.restored_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM mass_deletions md
                     WHERE md.deletion_id=d.deletion_id AND md.link_id=l.id))",
            (map, link, archived),
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Error::NOT_FOUND)?;
    if kind == "gate" {
        return Err(Error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Журнал массы доступен для червоточин",
        ));
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
pub struct PassageInput {
    character_name: String,
    ship: String,
    mass_t: i64,
    outbound: bool,
}

const PASSAGE_MASS_T: std::ops::RangeInclusive<i64> = 1..=1_000_000_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PassageCorrection {
    mass_t: i64,
    expected_mass_t: i64,
    expected_source: String,
}

impl PassageCorrection {
    fn save(&self, db: &Connection, map: i64, link: i64, passage: i64) -> Api<StatusCode> {
        check_link(db, map, link, true)?;
        if !PASSAGE_MASS_T.contains(&self.mass_t) {
            return Err(Error::BAD);
        }
        let current: (i64, String) = db
            .query_row(
                "SELECT mass_t,source FROM passages WHERE link_id=? AND id=?",
                (link, passage),
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or(Error::NOT_FOUND)?;
        if current.0 == self.mass_t && current.1 == "manual" {
            return Ok(StatusCode::NO_CONTENT);
        }
        if current.0 != self.expected_mass_t || current.1 != self.expected_source {
            return Err(Error(
                StatusCode::CONFLICT,
                "Массу уже изменили. Проверьте новое значение.",
            ));
        }
        let result = changed(db.execute(
            "UPDATE passages SET mass_t=?,source='manual' WHERE link_id=? AND id=?",
            (self.mass_t, link, passage),
        )?)?;
        lifecycle::check_mass(db, link, now())?;
        Ok(result)
    }
}

pub async fn edit_passage_mass(
    State(app): State<App>,
    Path((map, link, passage)): Path<(i64, i64, i64)>,
    headers: HeaderMap,
    Json(input): Json<PassageCorrection>,
) -> Api<StatusCode> {
    edit(app, headers, map, Role::Guest, move |db, user| {
        Scope::load(db, map, user)?.link(link, true)?;
        input.save(db, map, link, passage)
    })
    .await
}

#[derive(Serialize)]
pub struct Passage {
    id: i64,
    #[serde(flatten)]
    input: PassageInput,
    observed_at: i64,
    source: String,
    estimated: bool,
}

pub async fn passages(
    State(app): State<App>,
    Path((map, link)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Api<Json<Vec<Passage>>> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| {
        Scope::load(db,map,user)?.link(link,false)?;
        check_link(db,map,link,true)?;
        rows(db,"SELECT id,character_name,ship,mass_t,outbound,observed_at,source,source='esi' AND NOT configured_mass
            FROM passages WHERE link_id=? ORDER BY id DESC LIMIT 100",
            link, |r| Ok(Passage { id:r.get(0)?, input:PassageInput {character_name:r.get(1)?, ship:r.get(2)?,
                mass_t:r.get(3)?, outbound:r.get(4)?}, observed_at:r.get(5)?, source:r.get(6)?, estimated:r.get(7)? }))
    }).await.map(Json)
}

pub async fn add_passage(
    State(app): State<App>,
    Path((map, link)): Path<(i64, i64)>,
    headers: HeaderMap,
    Json(input): Json<PassageInput>,
) -> Api<StatusCode> {
    edit(app, headers, map, Role::Guest, move |db, user| {
        Scope::load(db,map,user)?.link(link,true)?;
        check_link(db,map,link,false)?;
        if !PASSAGE_MASS_T.contains(&input.mass_t) { return Err(Error::BAD); }
        let name = clean(&input.character_name,64,true)?;
        let ship = clean(&input.ship,64,true)?;
        let time = now();
        let replaced = db.execute("UPDATE passages SET mass_t=?,source='manual' WHERE id=(
            SELECT id FROM passages WHERE link_id=? AND source='esi' AND character_name=? COLLATE NOCASE
            AND ship=? COLLATE NOCASE AND outbound=? AND observed_at>=? ORDER BY id DESC LIMIT 1)",
            (input.mass_t,link,name,ship,input.outbound,time-45))?;
        if replaced == 0 {
            db.execute("INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at) VALUES(?,?,?,?,?,?)",
                (link,name,ship,input.mass_t,input.outbound,time))?;
        }
        lifecycle::check_mass(db, link, time)?;
        Ok(StatusCode::CREATED)
    }).await
}

pub fn seed_demo(db: &mut Connection) -> Api<()> {
    let tx = db.transaction()?;
    if tx.execute(
        "INSERT OR IGNORE INTO users(id,name) VALUES(-1,'Демо-пилот')",
        [],
    )? == 0
    {
        return Ok(());
    }
    tx.execute(
        "INSERT INTO maps(name,owner_id) VALUES('Тихий сектор',-1)",
        [],
    )?;
    let map = tx.last_insert_rowid();
    tx.execute("INSERT INTO members VALUES(?,-1,'admin')", [map])?;
    for (id, name, class, security, label, status) in [
        (31001181, "J164501", "C3", -0.99, "Дом", "home"),
        (31000488, "J123450", "C1", -0.99, "Статик", "none"),
        (31002238, "J115405", "C6", -0.99, "Разведка", "target"),
        (30002542, "Auga", "LS", 0.4, "Выход", "caution"),
        (31002487, "J105934", "C6", -0.99, "", "none"),
        (31001753, "J100001", "C5", -0.99, "Осторожно", "danger"),
        (30002537, "Amamake", "LS", 0.4, "", "none"),
        (30002510, "Rens", "HS", 0.9, "Торговый хаб", "safe"),
    ] {
        let system = System {
            id,
            name: name.into(),
            class: class.into(),
            security,
        };
        insert_node(&tx, map, &system)?;
        NodeEdit {
            label: Some(label.into()),
            status: Some(status.into()),
            ..NodeEdit::default()
        }
        .save_fields(&tx, map, id)?;
    }
    let time = now();
    for (a, b, sig, code, kind, lifetime, mass) in [
        (
            31001181, 31000488, "KFP-641", "Y683", "large", "stable", "fresh",
        ),
        (
            31001181, 31002238, "VNR-882", "H296", "capital", "stable", "fresh",
        ),
        (
            31001181, 30002542, "QAZ-317", "N290", "large", "stable", "reduced",
        ),
        (
            31000488, 31002487, "LTC-052", "K162", "large", "eol", "critical",
        ),
        (
            31002238, 31001753, "BMK-468", "H900", "large", "stable", "fresh",
        ),
        (30002542, 30002537, "", "", "gate", "stable", "unknown"),
        (
            30002542, 30002510, "FKM-121", "K162", "medium", "eol", "reduced",
        ),
    ] {
        let fields = LinkEdit {
            signature: sig.into(),
            code: code.into(),
            kind: kind.into(),
            lifetime: lifetime.into(),
            mass_state: mass.into(),
            save_mass: None,
            total_mass_t: (kind != "gate").then_some(2_000_000),
            max_jump_t: (kind != "gate").then_some(300_000),
            direction: "unknown".into(),
        };
        let id = insert_link(
            &tx,
            map,
            &LinkInput {
                a,
                b,
                size_cleared: false,
                fields,
            },
            time - 1800,
        )?;
        if a == 31001181 && b == 30002542 {
            for (name, ship, mass, outbound, age) in [
                ("Lira Voss", "Buzzard", 1270, true, 900),
                ("Tarin Vale", "Loki", 14970, false, 2200),
                ("Lira Voss", "Buzzard", 1270, false, 4400),
            ] {
                tx.execute("INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at) VALUES(?,?,?,?,?,?)",
                    (id,name,ship,mass,outbound,time-age))?;
            }
        }
    }
    for (id, name, system, ship, ship_type, mass, online, age) in [
        (
            -11,
            "Lira Voss",
            30002542,
            "Buzzard",
            11192,
            1270,
            false,
            1200,
        ),
        (
            -12,
            "Tarin Vale",
            30002542,
            "Loki",
            29990,
            14970,
            false,
            2800,
        ),
        (-13, "Nora Keel", 31001181, "Astero", 33468, 975, true, 60),
    ] {
        tx.execute(
            "INSERT INTO characters(id,user_id,name,secret,system_id,ship,ship_type_id,ship_mass_t,online,seen_at,status)
            VALUES(?,-1,?,X'',?,?,?,?,?,?,'demo')",
            (id, name, system, ship, ship_type, mass, online, time - age),
        )?;
        tx.execute("INSERT INTO tracked VALUES(?,?,-1)", (map, id))?;
    }
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portrait_navigation_uses_only_visible_maps_and_systems() -> Api<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch(
            "INSERT INTO users(id,name) VALUES(1,'Owner'),(2,'Guest');
             INSERT INTO characters(id,user_id,name,secret,online,system_id)
             VALUES(20,2,'Alt',X'',0,31001181),(21,2,'Pending',X'',NULL,NULL);
             INSERT INTO maps(id,name,owner_id) VALUES(1,'Private',1),(2,'Shared',1),(3,'Tracked',1);
             INSERT INTO members VALUES(1,1,'admin'),(2,2,'viewer'),(3,2,'viewer');
             INSERT INTO nodes(map_id,system_id,name,security,class,ordinal)
             SELECT id,31001181,'J164501',-1,'C3',1 FROM maps;
             INSERT INTO tracked VALUES(3,20,2);",
        )?;
        assert!(matches!(
            locate_character(&db, 1, 20),
            Err(Error(StatusCode::NOT_FOUND, _))
        ));
        assert_eq!(locate_character(&db, 2, 21)?.system_id, None);
        let alt = locate_character(&db, 2, 20)?;
        assert_eq!(alt.system_id, Some(31001181));
        assert_eq!(alt.map_id, Some(3));
        db.execute_batch("INSERT INTO tracking_required VALUES(3);")?;
        assert_eq!(locate_character(&db, 2, 20)?.map_id, Some(2));
        db.execute_batch(
            "INSERT INTO map_node_deletions(id,map_id,deleted_by,deleted_at) VALUES(1,2,2,1);
             INSERT INTO map_node_deletion_items(deletion_id,map_id,system_id,ordinal)
             VALUES(1,2,31001181,1);",
        )?;
        assert_eq!(locate_character(&db, 2, 20)?.map_id, None);
        Ok(())
    }

    #[test]
    fn migrating_signature_types_preserves_wormholes_and_age() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        db.execute_batch(
            "ALTER TABLE system_signatures DROP COLUMN kind;
             ALTER TABLE system_signatures ADD COLUMN wormhole INTEGER NOT NULL DEFAULT 0
                 CHECK (wormhole IN (0,1));
             INSERT INTO system_signatures(map_id,system_id,signature,added_at,wormhole,latest_batch)
             VALUES(1,31001181,'ABC-123',100,1,0),(1,31001181,'DEF-456',200,0,1);",
        )?;
        migrate_system_settings(&mut db)?;
        migrate_system_settings(&mut db)?;
        let snapshot = read_snapshot(&db, 1, "test".into(), 1)?;
        let entries = &snapshot
            .nodes
            .iter()
            .find(|n| n.id == 31001181)
            .unwrap()
            .signatures;
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].kind.as_deref(), Some("wormhole"));
        assert_eq!(entries[0].added_at, 100);
        assert!(!entries[0].latest_batch);
        assert_eq!(entries[1].kind, None);
        assert_eq!(entries[1].added_at, 200);
        assert!(entries[1].latest_batch);
        Ok(())
    }

    #[test]
    fn imported_names_and_notes_seed_only_the_first_discovery_on_their_map() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        db.execute_batch(
            "INSERT INTO maps(id,name,owner_id) VALUES(2,'Other',-1);
             CREATE TABLE system_defaults(map_id INTEGER,system_id INTEGER,description TEXT,status TEXT,
                 PRIMARY KEY(map_id,system_id));
             CREATE TRIGGER seed_system_defaults AFTER INSERT ON nodes BEGIN SELECT 1; END;
             INSERT INTO system_defaults VALUES(1,31002432,'Earlier note','caution');",
        )?;
        migrate_system_settings(&mut db)?;
        db.execute("UPDATE system_defaults SET label='Earlier name'", [])?;
        migrate_system_settings(&mut db)?;
        crate::live::Hub::install(&db)?;
        let system = System {
            id: 31002432,
            name: "J100409".into(),
            security: -1.,
            class: "C6".into(),
        };
        let fields = |map| -> Api<(String, String, String)> {
            Ok(db.query_row(
                "SELECT label, description, coalesce(status,'none') FROM visible_nodes
                 LEFT JOIN node_preferences USING (map_id,system_id) WHERE map_id=? AND system_id=?",
                (map,system.id), |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?)
        };
        ensure_node(&db, 1, &system)?;
        assert_eq!(
            fields(1)?,
            (
                "Earlier name".into(),
                "Earlier note".into(),
                "caution".into()
            )
        );
        insert_node(&db, 2, &system)?;
        assert_eq!(fields(2)?, ("".into(), "".into(), "none".into()));
        NodeEdit {
            label: Some(String::new()),
            description: Some(String::new()),
            status: Some("none".into()),
            ..NodeEdit::default()
        }
        .save_fields(&db, 1, system.id)?;
        ensure_node(&db, 1, &system)?;
        assert_eq!(fields(1)?, ("".into(), "".into(), "none".into()));
        Ok(())
    }

    #[tokio::test]
    async fn direct_gate_and_wormhole_can_share_a_pair() -> Api<()> {
        use std::sync::{Arc, Mutex};
        const A: i64 = 30004891;
        const B: i64 = 30004896;
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        let system = |id, name: &str| System {
            id,
            name: name.into(),
            class: "NS".into(),
            security: -0.1,
        };
        insert_node(&db, 1, &system(A, "R2TJ-1"))?;
        let eve = crate::eve::Eve::offline_with_systems(
            vec![system(B, "LQ-AHE")],
            HashMap::from([(B, vec![A])]),
        )
        .await;
        let app = App {
            live: crate::live::Hub::install(&db)?,
            db: Arc::new(Mutex::new(db)),
            db_slot: Arc::new(tokio::sync::Semaphore::new(1)),
            eve: Arc::new(eve),
            sso: None,
            snapshots: moka::sync::Cache::new(8),
        };
        let Json(options) = link_options(
            State(app.clone()),
            Path(1),
            HeaderMap::new(),
            Query(GatePair { a: A, b: B }),
        )
        .await?;
        assert_eq!(options.gate, Some(true));
        assert!(options.outbound.contains(&"S199"));
        for code in options.outbound.iter().chain(&options.inbound) {
            assert_eq!(
                options.total_mass_t.get(code).copied(),
                wormholes::total_mass(code)
            );
        }
        app.db(|db| {
            assert!(map_endpoint(db, 1, B)?.is_none());
            Ok(())
        })
        .await?;
        let create = |gate: bool, expected: usize| {
            let request = serde_json::from_value(serde_json::json!({
                "a": A, "b": B, "ensure_target": expected == 0, "expected_links": expected,
                "code": if gate { "GATE" } else { "S199" }, "kind": "unknown", "signature": "",
                "direction": "outbound", "save_mass": true, "lifetime": "eol", "mass_state": "reduced"
            })).unwrap();
            add_link(State(app.clone()), Path(1), HeaderMap::new(), Json(request))
        };
        let (_, Json(id)) = create(true, 0).await?;
        let patch = |fields: &str| {
            edit_link(
                State(app.clone()),
                Path((1, id)),
                HeaderMap::new(),
                Json(serde_json::from_str(fields).unwrap()),
            )
        };
        patch(r#"{"code":"S199","direction":"outbound"}"#).await?;
        app.db(move |db| {
            let snapshot = read_snapshot(db, 1, "test".into(), 1)?;
            let hole = snapshot.links.iter().find(|l| l.id == id).unwrap();
            assert_eq!(hole.code, "S199");
            assert_eq!(hole.direction, "outbound");
            assert!(hole.max_jump_t.is_some());
            assert_eq!(hole.mass_state, "fresh");
            assert!(!hole.save_mass);
            Ok(())
        })
        .await?;
        patch(r#"{"code":"GATE"}"#).await?;
        let (_, Json(other)) = create(false, 1).await?;
        app.db(move |db| {
            let snapshot = read_snapshot(db, 1, "test".into(), 1)?;
            let gate = snapshot.links.iter().find(|l| l.id == id).unwrap();
            assert_eq!(gate.kind, "gate");
            assert_eq!(gate.direction, "unknown");
            assert!(gate.max_jump_t.is_none() && gate.code.is_empty());
            assert_eq!(
                snapshot.links.iter().find(|l| l.id == other).unwrap().code,
                "S199"
            );
            Ok(())
        })
        .await?;
        let invalid = edit_link(
            State(app),
            Path((1, 1)),
            HeaderMap::new(),
            Json(serde_json::from_str(r#"{"code":"GATE"}"#).unwrap()),
        )
        .await;
        assert!(matches!(invalid, Err(Error(StatusCode::BAD_REQUEST, _))));
        Ok(())
    }

    #[test]
    fn new_hole_size_follows_the_pair_without_confirming_a_type() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        let mut input: LinkInput = serde_json::from_str(
            r#"{"a":31001181,"b":31002238,"code":"","signature":"","kind":"unknown",
               "lifetime":"unknown","mass_state":"unknown","direction":"unknown"}"#,
        )
        .unwrap();
        let create = |input: &LinkInput| -> Api<Link> {
            let id = insert_link(&db, 1, input, now())?;
            Ok(read_snapshot(&db, 1, "test".into(), 1)?
                .links
                .into_iter()
                .find(|l| l.id == id)
                .unwrap())
        };
        for (a, b, expected) in [
            ("C2", "C5", "large"),
            ("C3", "LS", "large"),
            ("C5", "NS", "capital"),
            ("C6", "NS", "capital"),
            ("LS", "NS", "capital"),
            ("C5", "HS", "heavy"),
            ("C1", "C5", "medium"),
            ("C5", "C5", "capital"),
            ("C5", "C6", "capital"),
            ("C6", "C6", "capital"),
            ("C5", "LS", "capital"),
            ("C6", "LS", "capital"),
        ] {
            for (from, to) in [(a, b), (b, a)] {
                db.execute(
                    "UPDATE nodes SET class=? WHERE system_id=?",
                    (from, input.a),
                )?;
                db.execute("UPDATE nodes SET class=? WHERE system_id=?", (to, input.b))?;
                let hole = create(&input)?;
                assert_eq!(hole.kind, expected, "{from} -> {to}");
                assert_eq!(hole.direction, "unknown");
                assert!(hole.code.is_empty());
                if expected != "medium" {
                    assert_eq!(hole.max_jump_t, None);
                }
            }
        }
        input.fields.kind = "frigate".into();
        assert_eq!(create(&input)?.kind, "frigate");
        input.fields.kind = "gate".into();
        assert_eq!(create(&input)?.kind, "gate");
        input.fields.kind = "unknown".into();
        input.size_cleared = true;
        assert_eq!(create(&input)?.kind, "unknown");
        input.size_cleared = false;
        input.fields.max_jump_t = Some(5_000);
        assert_eq!(create(&input)?.max_jump_t, Some(5_000));
        assert_eq!(create(&input)?.kind, "unknown");
        input.fields.max_jump_t = None;
        input.fields.code = "U319".into();
        assert_eq!(create(&input)?.kind, "unknown");
        Ok(())
    }

    #[test]
    fn legacy_defaults_follow_shattered_direction_and_respect_pilot_edits() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        db.execute_batch(
            "ALTER TABLE links DROP COLUMN size_cleared;
             INSERT INTO nodes(map_id,system_id,name,security,class,ordinal)
             VALUES(1,31002538,'Shattered',-1,'C5',9);
             UPDATE links SET a=31002538,b=30002542,code='K162',kind='unknown',
                max_jump_t=NULL,total_mass_t=NULL,direction='unknown',mass_state='unknown' WHERE id=2;",
        )?;
        migrate_link_settings(&mut db)?;
        // Existing holes become Fresh, while the demo gate has no mass at all.
        for link in read_snapshot(&db, 1, "test".into(), 1)?.links {
            assert_eq!(link.mass_state == "unknown", link.kind == "gate");
        }
        let read = |db: &Connection| -> Api<Link> {
            Ok(read_snapshot(db, 1, "test".into(), 1)?.links.remove(1))
        };
        let patch = |db: &Connection, json: &str| -> Api<()> {
            let settings: LinkSettings = serde_json::from_str(json).unwrap();
            settings.save(db, 1, 2)?;
            Ok(())
        };
        let hole = read(&db)?;
        assert!(hole.auto_size);
        assert_eq!(hole.kind, "large");
        assert_eq!(hole.code, "K162");
        patch(&db, r#"{"direction":"inbound"}"#)?;
        assert_eq!(read(&db)?.kind, "capital");
        patch(&db, r#"{"direction":"outbound"}"#)?;
        assert_eq!(read(&db)?.kind, "large");
        patch(&db, r#"{"kind":"medium","code":""}"#)?;
        patch(&db, r#"{"direction":"inbound"}"#)?;
        assert_eq!(read(&db)?.kind, "medium");
        assert!(!read(&db)?.auto_size);
        patch(&db, r#"{"kind":"unknown","code":""}"#)?;
        migrate_link_settings(&mut db)?;
        assert_eq!(read(&db)?.kind, "unknown");
        assert!(!read(&db)?.auto_size);
        Ok(())
    }

    #[test]
    fn drag_target_creation_is_atomic_and_reuses_nodes() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        let request: CreateLink = serde_json::from_str(
            r#"{"a":31001181,"b":30000142,"ensure_target":true,"code":"","signature":"",
                "kind":"unknown","lifetime":"unknown","mass_state":"unknown","direction":"outbound"}"#,
        )
        .unwrap();
        assert!(request.ensure_target);
        let mut link = request.link;
        link.fields.normalize()?;
        assert_eq!(link.fields.mass_state, "fresh");
        let jita = System {
            id: link.b,
            name: "Jita".into(),
            class: "HS".into(),
            security: 0.9,
        };
        let create = |db: &mut Connection, link: &LinkInput| -> Api<i64> {
            let tx = db.transaction()?;
            let id = create_map_link(&tx, 1, link, 0, None, Some(&jita), now())?;
            tx.commit()?;
            Ok(id)
        };
        let count = |db: &Connection| {
            db.query_row(
                "SELECT COUNT(*) FROM nodes WHERE map_id=1 AND system_id=?",
                [jita.id],
                |row| row.get::<_, i64>(0),
            )
        };
        link.a = 999;
        assert!(create(&mut db, &link).is_err());
        assert_eq!(count(&db)?, 0);
        link.a = 31001181;
        let id = create(&mut db, &link)?;
        let saved = db.query_row("SELECT b,direction FROM links WHERE id=?", [id], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })?;
        assert_eq!(saved, (jita.id, "outbound".into()));
        assert!(matches!(
            create(&mut db, &link),
            Err(Error(StatusCode::CONFLICT, _))
        ));
        let tx = db.transaction()?;
        archive_nodes(&tx, 1, -1, &[jita.id])?;
        tx.commit()?;
        assert_ne!(create(&mut db, &link)?, id);
        link.a = 31000488;
        create(&mut db, &link)?;
        assert_eq!(count(&db)?, 1);
        Ok(())
    }

    #[test]
    fn undo_keeps_passages_while_rediscovery_replaces_only_the_traversed_hole() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        let tx = db.transaction()?;
        let auga = System {
            id: 30002542,
            name: "Auga".into(),
            class: "LS".into(),
            security: 0.4,
        };
        // A wormhole alongside the demo gate, with a different neighbour's log on link 3.
        let request: CreateLink = serde_json::from_str(
            r#"{"a":30002537,"b":30002542,"ensure_target":true,"code":"","signature":"",
                "kind":"unknown","lifetime":"unknown","mass_state":"unknown","direction":"unknown"}"#,
        )
        .unwrap();
        let old = insert_link(&tx, 1, &request.link, now() - 3600)?;
        tx.execute("UPDATE links SET mass_state='critical' WHERE id=?", [old])?;
        tx.execute(
            "INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at)
             VALUES(?,'Pilot','Megathron',98000,1,unixepoch()-1800)",
            [old],
        )?;
        let deletion = archive_nodes(&tx, 1, -1, &[auga.id])?;
        assert_eq!(restore_batch(&tx, 1, deletion.id)?.0, 1);
        let restored = read_snapshot(&tx, 1, "test".into(), 1)?;
        let hole = restored.links.iter().find(|l| l.id == old).unwrap();
        assert_eq!((hole.count, hole.passed_t), (1, 98000));
        assert_eq!(hole.mass_state, "critical");

        archive_nodes(&tx, 1, -1, &[auga.id])?;
        let new = create_map_link(&tx, 1, &request.link, 0, None, Some(&auga), now())?;
        let links = read_snapshot(&tx, 1, "test".into(), 2)?.links;
        assert!(!links.iter().any(|l| l.id == old));
        let hole = links.iter().find(|l| l.id == new).unwrap();
        assert_eq!((hole.count, hole.passed_t), (0, 0));
        assert_eq!(hole.mass_state, "unknown");
        assert!(links.iter().any(|l| l.id == 6 && l.kind == "gate"));
        assert!(links.iter().any(|l| l.id == 3 && l.count == 3));
        Ok(())
    }

    #[test]
    fn parallel_link_requires_current_count_in_either_direction() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        let request: CreateLink = serde_json::from_str(
            r#"{
          "a":30002542,"b":31001181,"expected_links":1,"code":"","signature":"",
          "kind":"large","lifetime":"stable","mass_state":"fresh","direction":"outbound"
        }"#,
        )
        .unwrap();
        let input = request.link;
        check_parallel_links(&db, 1, &input, request.expected_links)?;
        check_parallel_links(&db, 2, &input, 0)?;
        insert_link(&db, 1, &input, now())?;
        assert!(matches!(
            check_parallel_links(&db, 1, &input, request.expected_links),
            Err(Error(StatusCode::CONFLICT, _))
        ));
        check_parallel_links(&db, 1, &input, 2)?;
        Ok(())
    }

    #[test]
    fn shared_chain_order_is_scoped_and_rejects_stale_or_invalid_lists() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        db.execute_batch(
            "INSERT INTO users(id,name) VALUES(10,'admin'),(11,'viewer'),(12,'viewer');
             INSERT INTO members VALUES(1,10,'admin'),(1,11,'viewer'),(1,12,'viewer');
             INSERT INTO maps(name,owner_id) VALUES('other',-1);
             UPDATE node_preferences SET pinned=1 WHERE system_id IN (31001181,31000488);",
        )?;
        for user in [-1, 10] {
            access(&db, 1, user, Role::Admin)?;
        }
        for user in [11, 12] {
            assert!(matches!(
                access(&db, 1, user, Role::Admin),
                Err(Error(StatusCode::FORBIDDEN, _))
            ));
        }
        let tx = db.transaction()?;
        let order = vec![31000488, 31001181];
        let submit = |previous, systems| reorder_chains(&tx, 1, ChainOrder { previous, systems });
        submit(vec![], order.clone())?;
        assert_eq!(read_snapshot(&tx, 1, "test".into(), 1)?.chain_order, order);
        assert!(chain_order(&tx, 2)?.is_empty());
        assert!(submit(vec![], vec![31001181, 31000488]).is_err());
        for invalid in [
            vec![31001181],
            vec![31001181, 31001181],
            vec![31001181, 999],
        ] {
            assert!(submit(order.clone(), invalid).is_err());
        }
        assert_eq!(chain_order(&tx, 1)?, order);
        let pin = |id, pinned| {
            let edit = NodeEdit {
                pinned: Some(pinned),
                ..Default::default()
            };
            edit.save_fields(&tx, 1, id)
        };
        pin(31002238, true)?;
        pin(31000488, false)?;
        pin(31000488, true)?;
        assert_eq!(chain_order(&tx, 1)?, [31001181, 31002238, 31000488]);
        Ok(())
    }

    #[test]
    fn correct_one_passage_by_id_without_adding_a_jump() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        db.execute_batch(
            "UPDATE links SET total_mass_t=600000 WHERE id=2;
             INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at,source)
             VALUES(2,'Test','Typhoon',101000,1,1,'esi'),(2,'Test','Typhoon',101000,1,2,'esi');",
        )?;
        let first = db.last_insert_rowid() - 1;
        let fix = |mass_t, expected_mass_t, source: &str| PassageCorrection {
            mass_t,
            expected_mass_t,
            expected_source: source.into(),
        };
        let hot = fix(201000, 101000, "esi");
        assert_eq!(
            hot.save(&db, 1, 3, first).unwrap_err().0,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            hot.save(&db, 2, 2, first).unwrap_err().0,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            hot.save(&db, 1, 6, first).unwrap_err().0,
            StatusCode::UNPROCESSABLE_ENTITY
        );
        for bad in [0, -1, 1_000_000_001] {
            assert_eq!(
                fix(bad, 101000, "esi")
                    .save(&db, 1, 2, first)
                    .unwrap_err()
                    .0,
                StatusCode::BAD_REQUEST
            );
        }
        hot.save(&db, 1, 2, first)?;
        let link = || -> Api<_> {
            let l = read_snapshot(&db, 1, "test".into(), 1)?.links.remove(1);
            Ok((l.count, l.passed_t, l.manual_count, l.mass_state))
        };
        assert_eq!(link()?, (2, 302000, 1, "reduced".into()));
        assert_eq!(
            db.query_row(
                "SELECT observed_at FROM passages WHERE link_id=2 AND source='manual'",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            1
        );
        assert_eq!(
            fix(200000, 101000, "esi")
                .save(&db, 1, 2, first)
                .unwrap_err()
                .0,
            StatusCode::CONFLICT
        );
        fix(101001, 201000, "manual").save(&db, 1, 2, first)?;
        assert_eq!(link()?, (2, 202001, 1, "fresh".into()));
        Ok(())
    }

    #[test]
    fn a_pilot_observation_corrects_the_state_and_a_rolled_hole_stays_closed() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        crate::history::install(&db)?;
        db.execute_batch(
            "UPDATE links SET total_mass_t=3000000,max_jump_t=375000 WHERE id=5;
             INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at)
             VALUES(5,'A','Typhoon',1400000,1,1),(5,'A','Typhoon',1400000,0,2);",
        )?;
        let hole = || -> Api<_> {
            let link = read_snapshot(&db, 1, "test".into(), 1)?.links.remove(4);
            assert_eq!(link.id, 5);
            Ok((
                link.mass_state,
                serde_json::to_value(link.mass).unwrap()["ask"].clone(),
            ))
        };
        let look = |state: &str| {
            let json = format!(r#"{{"mass_state":"{state}"}}"#);
            let settings: LinkSettings = serde_json::from_str(&json).unwrap();
            settings.save(&db, 1, 5)
        };
        assert_eq!(hole()?, ("critical".into(), true.into()));
        look("reduced")?;
        assert_eq!(hole()?, ("reduced".into(), false.into()));
        look("critical")?;
        assert_eq!(hole()?, ("critical".into(), false.into()));

        lifecycle::close(&db, 5, now(), "rolled")?;
        let passage: i64 = db.query_row("SELECT max(id) FROM passages", [], |r| r.get(0))?;
        let correction = PassageCorrection {
            mass_t: 1,
            expected_mass_t: 1400000,
            expected_source: "manual".into(),
        };
        correction.save(&db, 1, 5, passage)?;
        let links = read_snapshot(&db, 1, "test".into(), 1)?.links;
        assert!(links.iter().all(|link| link.id != 5));
        Ok(())
    }

    #[test]
    fn passage_floor_uses_both_directions_and_recalculates_after_corrections() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        db.execute_batch(
            "UPDATE links SET total_mass_t=1000000,max_jump_t=375000 WHERE id=1;
             INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at,source)
             VALUES(1,'A','Ship',250000,1,1,'manual'),(1,'B','Ship',250000,0,2,'esi');",
        )?;
        let status = || -> Api<_> {
            let link = read_snapshot(&db, 1, "test".into(), 1)?.links.remove(0);
            Ok(link.mass_state)
        };
        assert_eq!(status()?, "fresh");
        db.execute(
            "UPDATE passages SET mass_t=250001 WHERE link_id=1 AND source='esi'",
            [],
        )?;
        assert_eq!(status()?, "reduced");
        db.execute("UPDATE links SET mass_state='critical' WHERE id=1", [])?;
        assert_eq!(status()?, "critical");
        db.execute_batch(
            "UPDATE links SET mass_state='fresh' WHERE id=1;
             UPDATE passages SET mass_t=300000 WHERE link_id=1;
             INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at)
             VALUES(1,'C','Ship',300000,1,3);",
        )?;
        assert_eq!(status()?, "reduced");
        db.execute(
            "UPDATE passages SET mass_t=300001 WHERE link_id=1 AND source='esi'",
            [],
        )?;
        assert_eq!(status()?, "critical");
        db.execute(
            "UPDATE passages SET mass_t=100000,source='manual' WHERE link_id=1 AND source='esi'",
            [],
        )?;
        assert_eq!(status()?, "reduced");
        db.execute("UPDATE links SET kind='gate' WHERE id=1", [])?;
        assert_eq!(status()?, "fresh");
        Ok(())
    }

    #[test]
    fn origin_callout_has_catalog_mass_without_overriding_saved_capacity() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        db.execute_batch(
            "UPDATE links SET code='K162',direction='outbound',total_mass_t=NULL,max_jump_t=NULL WHERE id=1;",
        )?;
        let link = || -> Api<_> { Ok(read_snapshot(&db, 1, "test".into(), 1)?.links.remove(0)) };
        let inferred = link()?;
        assert_eq!(inferred.inferred_code, Some("V301"));
        assert_eq!(inferred.inferred_total_mass_t, Some(500_000));
        assert_eq!(inferred.total_mass_t, None);
        db.execute("UPDATE links SET total_mass_t=450000 WHERE id=1", [])?;
        assert_eq!(link()?.total_mass_t, Some(450_000));
        assert_eq!(link()?.inferred_total_mass_t, None);
        db.execute(
            "UPDATE links SET code='V301',total_mass_t=NULL WHERE id=1",
            [],
        )?;
        assert_eq!(link()?.total_mass_t, Some(500_000));
        Ok(())
    }

    #[test]
    fn origin_type_hints_respect_direction_and_size_without_changing_the_link() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        db.execute_batch(
            "UPDATE nodes SET class='C2' WHERE system_id=31001181;
             UPDATE nodes SET class='C5' WHERE system_id=31000488;
             UPDATE links SET code='K162',direction='outbound',kind='unknown',max_jump_t=NULL WHERE id=1;",
        )?;
        let link = || -> Api<_> { Ok(read_snapshot(&db, 1, "test".into(), 1)?.links.remove(0)) };
        assert_eq!(link()?.inferred_code, Some("N062"));
        db.execute("UPDATE links SET kind='large' WHERE id=1", [])?;
        assert_eq!(link()?.inferred_code, Some("N062"));
        assert_eq!(link()?.code, "K162");
        db.execute_batch(
            "UPDATE links SET a=b,b=a,direction='inbound',kind='frigate',code='' WHERE id=1;",
        )?;
        assert_eq!(link()?.inferred_code, Some("C008"));
        db.execute("UPDATE links SET code='C008' WHERE id=1", [])?;
        assert!(link()?.inferred_code.is_none());
        let reset = || -> Api<()> {
            let settings: LinkSettings =
                serde_json::from_str(r#"{"kind":"unknown","code":""}"#).unwrap();
            settings.save(&db, 1, 1)?;
            Ok(())
        };
        reset()?;
        assert_eq!(link()?.inferred_code, Some("N062"));
        db.execute("UPDATE links SET max_jump_t=5000 WHERE id=1", [])?;
        assert_eq!(link()?.inferred_code, Some("C008"));
        reset()?;
        assert_eq!(link()?.max_jump_t, None);
        assert_eq!(link()?.inferred_code, Some("N062"));
        db.execute(
            "UPDATE links SET code='',direction='unknown' WHERE id=1",
            [],
        )?;
        assert!(link()?.inferred_code.is_none());
        db.execute_batch(
            "UPDATE nodes SET class='C6' WHERE system_id=31000488;
             UPDATE nodes SET class='HS' WHERE system_id=31001181;
             UPDATE links SET direction='outbound',kind='heavy' WHERE id=1;",
        )?;
        // Both B520 and D792 allow heavy ships. Neither is confirmed yet.
        assert!(link()?.inferred_code.is_none());
        Ok(())
    }

    #[test]
    fn mass_range_only_warns_when_compatible_totals_differ() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        db.execute_batch(
            "UPDATE nodes SET class='C3' WHERE system_id=31001181;
             UPDATE nodes SET class='C6' WHERE system_id=31000488;
             UPDATE links SET code='K162',kind='unknown',direction='unknown',
                total_mass_t=NULL,max_jump_t=NULL WHERE id=1;",
        )?;
        let link = || -> Api<_> { Ok(read_snapshot(&db, 1, "test".into(), 1)?.links.remove(0)) };
        let ambiguous = link()?;
        assert_eq!(ambiguous.passed_t, 0);
        assert_eq!(ambiguous.mass_range_t, Some([2_000_000, 3_000_000]));
        assert_eq!(ambiguous.total_mass_t, None);
        db.execute("UPDATE links SET kind='large' WHERE id=1", [])?;
        assert_eq!(link()?.mass_range_t, ambiguous.mass_range_t);
        db.execute("UPDATE links SET direction='outbound' WHERE id=1", [])?;
        assert_eq!(link()?.mass_range_t, None);
        db.execute(
            "UPDATE links SET direction='unknown',kind='frigate' WHERE id=1",
            [],
        )?;
        assert_eq!(link()?.mass_range_t, None);
        db.execute(
            "UPDATE links SET kind='unknown',total_mass_t=2500000 WHERE id=1",
            [],
        )?;
        assert_eq!(link()?.mass_range_t, None);
        db.execute(
            "UPDATE links SET total_mass_t=NULL,code='A982' WHERE id=1",
            [],
        )?;
        assert_eq!(link()?.mass_range_t, None);
        db.execute("UPDATE links SET code='',kind='gate' WHERE id=1", [])?;
        assert_eq!(link()?.mass_range_t, None);
        Ok(())
    }

    #[test]
    fn passage_floor_uses_catalog_capacity_and_conservative_unknown_type_bound() -> Api<()> {
        for code in WORMHOLE_JUMP_MASSES.keys() {
            assert!(wormholes::total_mass(code).is_some_and(|t| t > 0), "{code}");
        }
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        db.execute_batch(
            "UPDATE links SET code='V753',kind='unknown',mass_state='unknown',direction='outbound',
                total_mass_t=NULL,max_jump_t=NULL WHERE id=1;
             UPDATE nodes SET class='C5' WHERE system_id=31001181;
             UPDATE nodes SET class='C6' WHERE system_id=31000488;
             INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at)
             VALUES(1,'Test','Ship',1600000,1,1);",
        )?;
        let link = || -> Api<_> { Ok(read_snapshot(&db, 1, "test".into(), 1)?.links.remove(0)) };
        assert_eq!(link()?.total_mass_t, Some(3_300_000));
        assert_eq!(link()?.mass_state, "fresh");
        db.execute(
            "UPDATE links SET code='',direction='unknown' WHERE id=1",
            [],
        )?;
        assert_eq!(link()?.mass_state, "fresh");
        db.execute("UPDATE passages SET mass_t=1700000 WHERE link_id=1", [])?;
        assert_eq!(link()?.mass_state, "reduced");
        db.execute("UPDATE links SET code='V753' WHERE id=1", [])?;
        db.execute("UPDATE passages SET mass_t=3500000 WHERE link_id=1", [])?;
        assert_eq!(link()?.mass_state, "critical");
        Ok(())
    }

    #[test]
    fn snapshot_detects_manual_confirmation_even_with_unchanged_mass() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        let link: i64 = db.query_row(
            "SELECT id FROM links WHERE kind<>'gate' LIMIT 1",
            [],
            |row| row.get(0),
        )?;
        let totals = || -> Api<_> {
            let item = read_snapshot(&db, 1, "test".into(), 1)?
                .links
                .into_iter()
                .find(|l| l.id == link)
                .unwrap();
            Ok((
                item.count,
                item.passed_t,
                item.manual_count,
                item.has_estimate,
            ))
        };
        db.execute(
            "INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at,source,configured_mass)
            VALUES(?,'Test','Typhoon',350200,1,unixepoch(),'esi',1)",
            [link],
        )?;
        assert!(!totals()?.3);
        db.execute(
            "INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at,source)
            VALUES(?,'Test','Buzzard',1270,1,unixepoch(),'esi')",
            [link],
        )?;
        let (count, mass, manual, estimate) = totals()?;
        assert!(estimate);
        db.execute(
            "UPDATE passages SET source='manual' WHERE id=?",
            [db.last_insert_rowid()],
        )?;
        assert_eq!(totals()?, (count, mass, manual + 1, false));
        Ok(())
    }

    #[test]
    fn c1_links_lock_medium_in_both_directions_and_on_legacy_maps() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        let stored = |id: i64| -> Api<String> {
            Ok(db.query_row("SELECT kind FROM links WHERE id=?", [id], |r| r.get(0))?)
        };
        assert_eq!(stored(1)?, "medium");
        assert_eq!(stored(4)?, "medium");
        assert_eq!(stored(2)?, "capital");
        let LinkUpdate::Settings(settings) = serde_json::from_str(r#"{"kind":"capital"}"#).unwrap()
        else {
            panic!("expected a partial update")
        };
        settings.save(&db, 1, 1)?;
        assert_eq!(stored(1)?, "medium");
        db.execute(
            "UPDATE links SET kind='large',code='K162',max_jump_t=NULL WHERE id=1",
            [],
        )?;
        db.execute("UPDATE links SET kind='frigate',code='A009' WHERE id=4", [])?;
        let map = read_snapshot(&db, 1, "test".into(), 1)?;
        for (id, limit) in [(1, 62_000), (4, 5_000)] {
            let link = map.links.iter().find(|l| l.id == id).unwrap();
            assert_eq!(link.kind, "medium");
            assert_eq!(link.max_jump_t, Some(limit));
        }
        Ok(())
    }

    #[test]
    fn save_mass_survives_other_edits_and_clears_on_gates() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        db.execute_batch("ALTER TABLE links DROP COLUMN save_mass;")?;
        migrate_link_settings(&mut db)?;
        migrate_link_settings(&mut db)?;
        let link = db.query_row("SELECT id FROM links WHERE kind<>'gate' LIMIT 1", [], |r| {
            r.get(0)
        })?;
        let marked = || -> Api<bool> {
            Ok(read_snapshot(&db, 1, "test".into(), 1)?
                .links
                .iter()
                .find(|l| l.id == link)
                .unwrap()
                .save_mass)
        };
        let patch = |json: &str| {
            let LinkUpdate::Settings(settings) = serde_json::from_str(json).unwrap() else {
                panic!("expected a partial update")
            };
            settings.save(&db, 1, link)
        };
        assert!(!marked()?);
        patch(r#"{"save_mass":true}"#)?;
        patch(r#"{"mass_state":"reduced","kind":"frigate"}"#)?;
        assert!(marked()?);
        patch(r#"{"save_mass":false}"#)?;
        assert!(!marked()?);
        patch(r#"{"save_mass":true}"#)?;
        patch(r#"{"code":"GATE"}"#)?;
        assert!(!marked()?);
        patch(r#"{"save_mass":true}"#)?;
        assert!(!marked()?);
        Ok(())
    }

    #[test]
    fn legacy_protection_and_pinning_share_one_setting() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        seed_demo(&mut db)?;
        let pinned = 31001181;
        let protected = 31002238;
        let ordinary = 31000488;
        db.execute_batch(
            "ALTER TABLE node_preferences ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;",
        )?;
        db.execute(
            "UPDATE node_preferences SET pinned=1 WHERE map_id=1 AND system_id=?",
            [pinned],
        )?;
        db.execute(
            "UPDATE node_preferences SET locked=1,rally=1 WHERE map_id=1 AND system_id=?",
            [protected],
        )?;
        migrate_node_preferences(&mut db)?;

        let preference: (bool, bool) = db.query_row(
            "SELECT pinned,rally FROM node_preferences WHERE map_id=1 AND system_id=?",
            [protected],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!(preference, (true, true));

        let tx = db.transaction()?;
        let result = archive_nodes(&tx, 1, -1, &[pinned, protected, ordinary])?;
        assert_eq!((result.count, result.locked), (1, 2));
        tx.commit()?;

        NodeEdit {
            pinned: Some(false),
            ..Default::default()
        }
        .save_preferences(&db, 1, protected)?;
        migrate_node_preferences(&mut db)?;
        let tx = db.transaction()?;
        let result = archive_nodes(&tx, 1, -1, &[protected])?;
        assert_eq!((result.count, result.locked), (1, 0));
        tx.commit()?;
        Ok(())
    }
}
