use std::time::Duration;

use crate::{
    Api, App, Error, auth,
    eve::{Affiliation, Entity},
    maps::{self, Role},
    now,
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

// SQLite cannot widen a CHECK constraint in place. Reuse the canonical
// definitions for the three grant tables and recreate dependent views atomically.
pub fn install_schema(db: &mut Connection) -> rusqlite::Result<()> {
    let (settings, schema) = include_str!("schema.sql")
        .split_once("-- Transactional schema")
        .unwrap();
    db.execute_batch(settings)?;
    let tx = db.transaction()?;
    let legacy: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table'
        AND name='members' AND instr(sql,'''guest''')=0)",
        [],
        |r| r.get(0),
    )?;
    let mut renamed = Vec::new();
    if legacy {
        tx.execute_batch(
            "DROP VIEW IF EXISTS map_tracking;
            DROP VIEW IF EXISTS visible_members; DROP VIEW IF EXISTS effective_members;
            DROP TRIGGER IF EXISTS activate_pending_members;
            DROP INDEX IF EXISTS user_memberships; DROP INDEX IF EXISTS pending_character;
            DROP INDEX IF EXISTS corporation_maps;",
        )?;
        for table in ["members", "pending_members", "corporation_access"] {
            if tx.table_exists(None, table)? {
                tx.execute_batch(&format!("ALTER TABLE {table} RENAME TO old_{table}"))?;
                renamed.push(table);
            }
        }
    }
    tx.execute_batch(schema)?;
    for table in renamed {
        tx.execute_batch(&format!(
            "INSERT INTO {table} SELECT * FROM old_{table}; DROP TABLE old_{table}"
        ))?;
    }
    tx.commit()
}

#[derive(Serialize)]
pub struct Member {
    creator: bool,
    id: i64,
    name: String,
    role: String,
    kind: String,
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    chains: std::collections::BTreeMap<i64, String>,
}

fn grants(db: &Connection, map: i64) -> Api<Vec<Member>> {
    let mut members = maps::rows(db, "SELECT u.id,u.name,m.role,u.id=maps.owner_id AS creator,'character'
        FROM members m JOIN maps ON maps.id=m.map_id JOIN users u ON u.id=m.user_id WHERE m.map_id=?1
        UNION ALL SELECT character_id,name,role,0,'character' FROM pending_members WHERE map_id=?1
        UNION ALL SELECT corporation_id,name,role,0,'corporation' FROM corporation_access WHERE map_id=?1
        ORDER BY 4 DESC,3,2 COLLATE NOCASE",
        map, |r| Ok(Member { creator:r.get(3)?, id:r.get(0)?, name:r.get(1)?, role:r.get(2)?, kind:r.get(4)?, chains:Default::default() }))?;
    let mut query = db.prepare_cached(
        "SELECT origin_id,permission FROM chain_access WHERE map_id=? AND kind=? AND target=?",
    )?;
    for member in &mut members {
        if member.role == "guest" {
            member.chains = query
                .query_map((map, &member.kind, member.id), |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })?
                .collect::<rusqlite::Result<_>>()?;
        }
    }
    Ok(members)
}

pub async fn members(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
) -> Api<Json<Vec<Member>>> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| {
        maps::access(db, map, user, Role::Admin)?;
        grants(db, map)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct Lookup {
    q: String,
}

pub async fn directory(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
    Query(query): Query<Lookup>,
) -> Api<Json<Vec<Entity>>> {
    let user = auth::user(&app, &headers).await?;
    let name = maps::clean(&query.q, 100, true)?;
    if name.chars().count() < 2 {
        return Err(Error::BAD);
    }
    app.db(move |db| maps::access(db, map, user, Role::Admin))
        .await?;
    app.eve.directory(name).await.map(Json)
}

#[derive(Deserialize)]
pub struct MemberInput {
    #[serde(alias = "user")]
    id: i64,
    #[serde(default)]
    kind: Kind,
    role: String,
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    #[default]
    Character,
    Corporation,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::Character => "character",
            Self::Corporation => "corporation",
        }
    }
}

#[derive(Deserialize)]
pub struct ChainAccess {
    id: i64,
    kind: Kind,
    origin: i64,
    permission: String,
}

fn change_chain(db: &Connection, map: i64, actor: i64, input: &ChainAccess) -> Api<()> {
    let ChainAccess {
        id,
        kind,
        origin,
        permission,
    } = input;
    if *kind == Kind::Character {
        check_target(db, map, actor, *id)?;
    }
    if !matches!(permission.as_str(), "none" | "view" | "edit") {
        return Err(Error::BAD);
    }
    let valid: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM node_preferences WHERE map_id=?1 AND system_id=?2 AND pinned=1)
         AND EXISTS(SELECT 1 FROM members WHERE map_id=?1 AND user_id=?3 AND role='guest' AND ?4='character'
         UNION ALL SELECT 1 FROM pending_members WHERE map_id=?1 AND character_id=?3 AND role='guest' AND ?4='character'
         UNION ALL SELECT 1 FROM corporation_access WHERE map_id=?1 AND corporation_id=?3 AND role='guest' AND ?4='corporation')",
        (map,origin,id,kind.name()), |row| row.get(0))?;
    if !valid {
        return Err(Error::NOT_FOUND);
    }
    if permission == "none" {
        db.execute(
            "DELETE FROM chain_access WHERE map_id=? AND kind=? AND target=? AND origin_id=?",
            (map, kind.name(), id, origin),
        )?;
    } else {
        db.execute(
            "INSERT INTO chain_access VALUES(?,?,?,?,?)
            ON CONFLICT(map_id,kind,target,origin_id) DO UPDATE SET permission=excluded.permission",
            (map, kind.name(), id, origin, permission),
        )?;
    }
    Ok(())
}

pub async fn set_chain_access(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
    Json(input): Json<ChainAccess>,
) -> Api<StatusCode> {
    maps::edit(app, headers, map, Role::Admin, move |db, actor| {
        change_chain(db, map, actor, &input)?;
        db.execute(
            "INSERT INTO record_event(map_id,event,target,details)
            SELECT ?1,'access.chain',name,json_object('entity',?3,'id',?4,'permission',?5)
            FROM nodes WHERE map_id=?1 AND system_id=?2",
            (
                map,
                input.origin,
                input.kind.name(),
                input.id,
                input.permission,
            ),
        )?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

fn check_target(db: &Connection, map: i64, actor: i64, target: i64) -> Api<()> {
    let creator: i64 = db.query_row("SELECT owner_id FROM maps WHERE id=?", [map], |r| r.get(0))?;
    if actor == target || creator == target {
        return Err(Error::FORBIDDEN);
    }
    Ok(())
}

fn set_grant(db: &Connection, map: i64, actor: i64, input: &MemberInput, name: &str) -> Api<()> {
    let id = input.id;
    let role = &input.role;
    match input.kind {
        Kind::Character => {
            check_target(db, map, actor, id)?;
            if db.execute(
                "INSERT INTO members(map_id,user_id,role)
              SELECT ?1,id,?3 FROM users WHERE id=?2
              ON CONFLICT(map_id,user_id) DO UPDATE SET role=excluded.role",
                (map, id, role),
            )? == 0
            {
                db.execute(
                    "INSERT INTO pending_members VALUES(?,?,?,?)
                  ON CONFLICT(map_id,character_id) DO UPDATE SET role=excluded.role",
                    (map, id, name, role),
                )?;
            }
        }
        Kind::Corporation => {
            db.execute(
                "INSERT INTO corporation_access VALUES(?,?,?,?)
                ON CONFLICT(map_id,corporation_id) DO UPDATE SET role=excluded.role",
                (map, id, name, role),
            )?;
        }
    }
    if role != "guest" {
        db.execute(
            "DELETE FROM chain_access WHERE map_id=? AND kind=? AND target=?",
            (map, input.kind.name(), id),
        )?;
    }
    Ok(())
}

pub async fn set_member(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
    Json(input): Json<MemberInput>,
) -> Api<StatusCode> {
    let actor = auth::user(&app, &headers).await?;
    let MemberInput { id, kind, .. } = input;
    if !matches!(input.role.as_str(), "admin" | "viewer" | "guest") || id <= 0 {
        return Err(Error::BAD);
    }
    // No network calls under the DB lock. Re-check the session and role on commit.
    let known: Option<String> = app
        .db(move |db| {
            maps::access(db, map, actor, Role::Admin)?;
            let sql = match kind {
                Kind::Character => {
                    "SELECT name FROM users WHERE id=?2 UNION ALL
                SELECT name FROM pending_members WHERE map_id=?1 AND character_id=?2"
                }
                Kind::Corporation => {
                    "SELECT name FROM corporation_access WHERE map_id=?1 AND corporation_id=?2"
                }
            };
            Ok(db.query_row(sql, (map, id), |r| r.get(0)).optional()?)
        })
        .await?;
    let name = match known {
        Some(name) => name,
        None => {
            let category = if kind == Kind::Character {
                "character"
            } else {
                "corporation"
            };
            app.eve
                .directory(&id.to_string())
                .await?
                .into_iter()
                .find(|e| e.id == id && e.kind == category)
                .ok_or(Error::NOT_FOUND)?
                .name
        }
    };
    maps::edit(app, headers, map, Role::Admin, move |db, actor| {
        set_grant(db, map, actor, &input, &name)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

fn revoke(db: &Connection, map: i64, actor: i64, kind: Kind, target: i64) -> Api<()> {
    match kind {
        Kind::Character => {
            check_target(db, map, actor, target)?;
            db.execute(
                "DELETE FROM pending_members WHERE map_id=? AND character_id=?",
                (map, target),
            )?;
            db.execute(
                "DELETE FROM members WHERE map_id=? AND user_id=?",
                (map, target),
            )?;
            db.execute(
                "DELETE FROM tracked WHERE map_id=?1 AND shared_by=?2
                AND NOT EXISTS(SELECT 1 FROM effective_members WHERE map_id=?1 AND user_id=?2)",
                (map, target),
            )?;
        }
        Kind::Corporation => {
            db.execute(
                "DELETE FROM corporation_access WHERE map_id=? AND corporation_id=?",
                (map, target),
            )?;
            db.execute("DELETE FROM tracked WHERE map_id=?1 AND shared_by IN
                (SELECT user_id FROM affiliations WHERE corporation_id=?2)
                AND NOT EXISTS(SELECT 1 FROM members WHERE map_id=?1 AND user_id=tracked.shared_by)",(map,target))?;
        }
    }
    db.execute(
        "DELETE FROM chain_access WHERE map_id=? AND kind=? AND target=?",
        (map, kind.name(), target),
    )?;
    Ok(())
}

pub async fn remove_member(
    State(app): State<App>,
    Path((map, target)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Api<StatusCode> {
    maps::edit(app, headers, map, Role::Admin, move |db, actor| {
        revoke(db, map, actor, Kind::Character, target)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

pub async fn remove_corporation(
    State(app): State<App>,
    Path((map, target)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Api<StatusCode> {
    maps::edit(app, headers, map, Role::Admin, move |db, actor| {
        revoke(db, map, actor, Kind::Corporation, target)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

// One ESI lookup per active sign-in pilot across all maps. A stale record
// never grants access, even if the worker has not run since an outage.
fn affiliation(db: &Connection, user: i64, corp: i64) -> Api<()> {
    let old: Option<(i64, i64)> = db
        .query_row(
            "SELECT corporation_id,expires_at FROM affiliations WHERE user_id=?",
            [user],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let previous = old.map(|v| v.0);
    db.execute(
        "INSERT INTO affiliations VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET
          corporation_id=excluded.corporation_id,expires_at=excluded.expires_at",
        (user, corp, now() + 600),
    )?;
    if previous != Some(corp) || old.is_some_and(|(_, until)| until <= now()) {
        db.execute(
            "UPDATE maps SET revision=revision+1 WHERE id IN
            (SELECT map_id FROM corporation_access WHERE corporation_id IN (?1,?2))
            AND NOT EXISTS (SELECT 1 FROM members WHERE map_id=maps.id AND user_id=?3)",
            (previous, corp, user),
        )?;
        db.execute("DELETE FROM tracked WHERE shared_by=?1 AND map_id IN
            (SELECT map_id FROM corporation_access WHERE corporation_id=?2)
            AND NOT EXISTS (SELECT 1 FROM effective_members WHERE map_id=tracked.map_id AND user_id=?1)",
            (user,previous))?;
    }
    Ok(())
}

fn due_affiliations(db: &mut Connection, login: Option<i64>) -> Api<Vec<i64>> {
    let tx = db.transaction()?;
    // Suspend expired grants. Preserve opt-ins across an ESI outage or restart.
    let expired = maps::rows(
        &tx,
        "SELECT user_id FROM affiliations WHERE expires_at BETWEEN 1 AND ?",
        now(),
        |r| r.get::<_, i64>(0),
    )?;
    for user in expired {
        tx.execute("UPDATE maps SET revision=revision+1 WHERE id IN
           (SELECT map_id FROM corporation_access JOIN affiliations USING(corporation_id) WHERE user_id=?)", [user])?;
        tx.execute(
            "UPDATE affiliations SET expires_at=0 WHERE user_id=?",
            [user],
        )?;
    }
    let mut statement=tx.prepare_cached(
        "SELECT id FROM users WHERE id>0 AND (?1 IS NULL OR id=?1)
            AND EXISTS(SELECT 1 FROM corporation_access)
            AND (EXISTS(SELECT 1 FROM sessions WHERE user_id=users.id AND expires>unixepoch())
                 OR EXISTS(SELECT 1 FROM tracked WHERE shared_by=users.id))
            AND NOT EXISTS(SELECT 1 FROM affiliations WHERE user_id=users.id AND expires_at>unixepoch()+300)
            ORDER BY id")?;
    let due = statement
        .query_map([login], |r| r.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(statement);
    tx.commit()?;
    Ok(due)
}

pub async fn sync(app: &App, login: Option<i64>) -> Api<()> {
    let ids = app.db(move |db| due_affiliations(db, login)).await?;
    for chunk in ids.chunks(1000) {
        let data = app.eve.affiliations(chunk).await?;
        let requested = chunk.to_vec();
        app.db(move |db| {
            let tx = db.transaction()?;
            for Affiliation {
                character_id,
                corporation_id,
            } in data
            {
                if corporation_id > 0 && requested.binary_search(&character_id).is_ok() {
                    affiliation(&tx, character_id, corporation_id)?;
                }
            }
            tx.commit()?;
            Ok(())
        })
        .await?;
    }
    Ok(())
}

pub async fn run(app: App) {
    loop {
        if sync(&app, None).await.is_err() {
            tracing::warn!("Could not refresh EVE corporation memberships");
        }
        tokio::time::sleep(Duration::from_secs(15)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> Api<Connection> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch("INSERT INTO users(id,name) VALUES(1,'Owner'),(2,'Guest');
           INSERT INTO maps(id,name,owner_id) VALUES(1,'Test',1),(2,'Other',1);
           INSERT INTO members VALUES(1,1,'admin'),(2,1,'admin');
           INSERT INTO characters(id,user_id,name,secret,status) VALUES(2,2,'Guest',X'','ok'),(3,2,'Alt',X'','ok');")?;
        Ok(db)
    }
    fn grant(db: &Connection, id: i64, kind: Kind, role: &str) -> Api<()> {
        set_grant(
            db,
            1,
            1,
            &MemberInput {
                id,
                kind,
                role: role.to_owned(),
            },
            "Pilot or corp",
        )
    }

    #[test]
    fn upgrade_preserves_members_invites_and_corporations() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch("CREATE TABLE users(id INTEGER PRIMARY KEY,name TEXT NOT NULL,owner_hash TEXT);
            CREATE TABLE maps(id INTEGER PRIMARY KEY,name TEXT,owner_id INTEGER,revision INTEGER,next_ordinal INTEGER);
            CREATE TABLE members(map_id INTEGER,user_id INTEGER,role TEXT CHECK(role IN ('admin','viewer')));
            CREATE TABLE pending_members(map_id INTEGER,character_id INTEGER,name TEXT,role TEXT);
            CREATE TABLE corporation_access(map_id INTEGER,corporation_id INTEGER,name TEXT,role TEXT);
            INSERT INTO users VALUES(1,'Owner',NULL);
            INSERT INTO maps VALUES(1,'Legacy',1,1,1);
            INSERT INTO members VALUES(1,1,'admin');
            INSERT INTO pending_members VALUES(1,2,'Pilot','viewer');
            INSERT INTO corporation_access VALUES(1,42,'Group','viewer');")?;
        install_schema(&mut db)?;
        install_schema(&mut db)?;
        assert_eq!(grants(&db, 1)?.len(), 3);
        grant(&db, 2, Kind::Character, "guest")?;
        db.execute("INSERT INTO users(id,name) VALUES(2,'New')", [])?;
        assert!(maps::access(&db, 1, 2, Role::Guest)? == Role::Guest);
        assert!(maps::access(&db, 1, 2, Role::Member).is_err());
        Ok(())
    }

    #[test]
    fn explicit_guest_overrides_corp_and_regrant_starts_empty() -> Api<()> {
        let db = setup()?;
        db.execute_batch(
            "INSERT INTO nodes(map_id,system_id,name,security,class,ordinal)
              VALUES(1,10,'Home',-1,'C1',1),(1,20,'Scout',-1,'C1',2);
            INSERT INTO node_preferences(map_id,system_id,pinned) VALUES(1,10,1),(1,20,1);
            INSERT INTO node_origins VALUES(1,10,10),(1,20,20);
            INSERT INTO affiliations VALUES(2,42,unixepoch()+600);",
        )?;
        let set = |kind, id, origin, permission: &str| {
            change_chain(
                &db,
                1,
                1,
                &ChainAccess {
                    kind,
                    id,
                    origin,
                    permission: permission.into(),
                },
            )
        };
        let allowed = |system, write| {
            maps::permissions::Scope::load(&db, 1, 2)
                .and_then(|s| s.node(system, write))
                .is_ok()
        };
        grant(&db, 42, Kind::Corporation, "guest")?;
        set(Kind::Corporation, 42, 10, "edit")?;
        assert!(allowed(10, true) && !allowed(20, false));
        grant(&db, 2, Kind::Character, "guest")?;
        assert!(!allowed(10, false));
        set(Kind::Character, 2, 20, "view")?;
        assert!(allowed(20, false) && !allowed(20, true));
        assert!(set(Kind::Character, 2, 999, "edit").is_err());
        revoke(&db, 1, 1, Kind::Character, 2)?;
        assert!(allowed(10, true));
        grant(&db, 2, Kind::Character, "guest")?;
        assert!(!allowed(20, false));
        set(Kind::Character, 2, 20, "edit")?;
        grant(&db, 2, Kind::Character, "viewer")?;
        grant(&db, 2, Kind::Character, "guest")?;
        assert!(!allowed(20, false));
        grant(&db, 3, Kind::Character, "guest")?;
        set(Kind::Character, 3, 10, "view")?;
        db.execute("INSERT INTO users(id,name) VALUES(3,'Invited')", [])?;
        maps::permissions::Scope::load(&db, 1, 3)?.node(10, false)?;
        Ok(())
    }

    #[test]
    fn pre_login_grant_activates_only_on_correct_login() -> Api<()> {
        let db = setup()?;
        grant(&db, 3, Kind::Character, "admin")?;
        assert_eq!(grants(&db, 1)?.len(), 2);
        assert!(maps::access(&db, 1, 2, Role::Member).is_err());
        assert!(maps::access(&db, 1, 3, Role::Member).is_err());
        db.execute_batch("INSERT INTO users(id,name,owner_hash) VALUES(3,'Login','verified')")?;
        maps::access(&db, 1, 3, Role::Admin)?;
        assert_eq!(grants(&db, 1)?.len(), 2);
        assert!(maps::access(&db, 2, 3, Role::Member).is_err());
        grant(&db, 4, Kind::Character, "viewer")?;
        revoke(&db, 1, 1, Kind::Character, 4)?;
        db.execute_batch("INSERT INTO users(id,name) VALUES(4,'Other')")?;
        assert!(maps::access(&db, 1, 4, Role::Member).is_err());
        Ok(())
    }

    #[test]
    fn personal_role_wins_and_corporation_change_revokes_tracking() -> Api<()> {
        let mut db = setup()?;
        grant(&db, 42, Kind::Corporation, "admin")?;
        affiliation(&db, 2, 42)?;
        maps::access(&db, 1, 2, Role::Admin)?;
        assert!(maps::access(&db, 2, 2, Role::Member).is_err());
        grant(&db, 2, Kind::Character, "viewer")?;
        maps::access(&db, 1, 2, Role::Member)?;
        assert!(maps::access(&db, 1, 2, Role::Admin).is_err());
        db.execute_batch(
            "INSERT INTO tracked VALUES(1,2,2),(1,3,2); INSERT INTO tracking_required VALUES(1)",
        )?;
        revoke(&db, 1, 1, Kind::Character, 2)?;
        maps::access(&db, 1, 2, Role::Admin)?;
        db.execute_batch("UPDATE affiliations SET expires_at=1")?;
        assert!(maps::access(&db, 1, 2, Role::Member).is_err());
        assert_eq!(due_affiliations(&mut db, None)?, [2]);
        affiliation(&db, 2, 42)?;
        maps::access(&db, 1, 2, Role::Admin)?;
        affiliation(&db, 2, 43)?;
        assert!(maps::access(&db, 1, 2, Role::Member).is_err());
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM tracked", [], |r| r.get::<_, i64>(0))?,
            0
        );
        Ok(())
    }
}
