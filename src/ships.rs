//! Private per-pilot settings and confirmations for tracked wormhole jumps.
pub mod fit;
use crate::{Api, App, Error, auth, history, maps, now, waypoint};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
pub struct Settings {
    mass_t: i64,
    hot_mass_t: Option<i64>,
    roller_mode: String,
    align: f64,
    speed: f64,
    velocity: f64,
}

#[derive(Deserialize)]
pub struct Change {
    ship_item_id: i64,
    ship_type_id: i64,
    settings: Option<Settings>,
}

fn current(db: &Connection, user: i64, id: i64, item: i64, hull: i64) -> Api<()> {
    waypoint::check_character(db, user, id)?;
    db.query_row(
        "SELECT 1 FROM characters WHERE id=? AND ship_item_id=?
         AND ship_type_id=? AND status IN ('demo','ok')",
        (id, item, hull),
        |_| Ok(()),
    )
    .optional()?
    .ok_or(Error(
        StatusCode::CONFLICT,
        "Корабль чара изменился. Выберите его заново.",
    ))
}

fn store(db: &Connection, user: i64, id: i64, input: Change) -> Api<()> {
    let item = input.ship_item_id;
    let hull = input.ship_type_id;
    current(db, user, id, item, hull)?;
    let Some(s) = input.settings else {
        db.execute(
            "DELETE FROM character_ships WHERE character_id=? AND ship_item_id=?",
            (id, item),
        )?;
        return Ok(());
    };
    if !(1..=1_000_000_000).contains(&s.mass_t)
        || !(0.1..=100.).contains(&s.speed)
        || !(0.01..=3600.).contains(&s.align)
        || !(0.01..=1_000_000.).contains(&s.velocity)
        || !matches!(s.roller_mode.as_str(), "off" | "cold" | "hot" | "ask")
        || s.hot_mass_t
            .is_some_and(|m| m < s.mass_t || m > 1_000_000_000)
        || (matches!(s.roller_mode.as_str(), "ask" | "hot") && s.hot_mass_t.is_none())
    {
        return Err(Error::BAD);
    }
    db.execute("INSERT INTO character_ships(character_id,ship_item_id,ship_type_id,mass_t,align,speed,velocity,hot_mass_t,roller_mode,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(character_id,ship_item_id) DO UPDATE SET
        ship_type_id=excluded.ship_type_id,mass_t=excluded.mass_t,align=excluded.align,speed=excluded.speed,
        velocity=excluded.velocity,hot_mass_t=excluded.hot_mass_t,roller_mode=excluded.roller_mode,updated_at=excluded.updated_at",
        params![id,item,hull,s.mass_t,s.align,s.speed,s.velocity,s.hot_mass_t,s.roller_mode,now()])?;
    Ok(())
}

pub async fn save(
    State(app): State<App>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Json(input): Json<Change>,
) -> Api<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| store(db, user, id, input)).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub fn settings(db: &Connection, user: i64) -> Api<Vec<Value>> {
    let mut stmt = db.prepare_cached(
        "SELECT s.character_id,s.ship_item_id,s.ship_type_id,s.mass_t,s.align,s.speed,
                s.velocity,s.hot_mass_t,s.roller_mode,s.updated_at
         FROM account_characters a JOIN character_ships s ON a.character_id=s.character_id
         WHERE a.user_id=? ORDER BY s.updated_at DESC",
    )?;
    let rows = stmt.query_map([user], |r| {
        Ok(json!({
            "pilot": r.get::<_,i64>(0)?, "item": r.get::<_,i64>(1)?,
            "id": r.get::<_,i64>(2)?, "mass_t": r.get::<_,i64>(3)?,
            "align": r.get::<_,f64>(4)?, "speed": r.get::<_,f64>(5)?,
            "velocity": r.get::<_,f64>(6)?, "hot_mass_t": r.get::<_,Option<i64>>(7)?,
            "roller_mode": r.get::<_,String>(8)?, "updated_at": r.get::<_,i64>(9)?
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

// Snapshot both masses when recording the jump. Never recalculate past passages from current settings.
pub fn passage_settings(
    db: &Connection,
    pilot: i64,
    item: Option<i64>,
    hull: Option<i64>,
) -> Api<Option<(i64, Option<i64>)>> {
    let Some(item) = item else {
        return Ok(None);
    };
    Ok(db
        .prepare_cached(
            "SELECT CASE WHEN roller_mode='hot' THEN hot_mass_t ELSE mass_t END,
        CASE WHEN roller_mode='ask' THEN hot_mass_t END FROM character_ships
        WHERE character_id=? AND ship_item_id=? AND ship_type_id=?",
        )?
        .query_row((pilot, item, hull), |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?)
}

pub fn pending(db: &Connection, user: i64) -> Api<Vec<Value>> {
    let mut stmt = db.prepare_cached(
        "SELECT q.jump_id,p.character_name,p.ship,p.mass_t,q.hot_mass_t,p.observed_at,
        CASE WHEN p.outbound THEN a.name ELSE b.name END,CASE WHEN p.outbound THEN b.name ELSE a.name END,
        l.code,q.character_id,p.outbound,json_group_array(l.id)
        FROM account_characters c JOIN roller_pending q ON c.character_id=q.character_id
        JOIN passages p ON p.id=q.passage_id JOIN links l ON l.id=p.link_id
        JOIN nodes a ON a.map_id=l.map_id AND a.system_id=l.a JOIN nodes b ON b.map_id=l.map_id AND b.system_id=l.b
        WHERE c.user_id=?1 AND l.kind<>'gate' AND (l.closed_at IS NULL OR l.close_reason='mass')
        AND EXISTS(SELECT 1 FROM visible_members m WHERE m.user_id=?1 AND m.map_id=l.map_id
            AND (m.role<>'guest' OR EXISTS(SELECT 1 FROM guest_links g WHERE g.user_id=?1
                AND g.map_id=l.map_id AND g.id=l.id AND g.editable)))
        GROUP BY q.jump_id ORDER BY p.observed_at,q.jump_id")?;
    let rows = stmt.query_map([user], |r| {
        Ok(json!({
            "id": r.get::<_,i64>(0)?, "pilot": r.get::<_,String>(1)?,
            "ship": r.get::<_,String>(2)?, "cold": r.get::<_,i64>(3)?,
            "hot": r.get::<_,i64>(4)?, "time": r.get::<_,i64>(5)?,
            "from": r.get::<_,String>(6)?, "to": r.get::<_,String>(7)?, "code": r.get::<_,String>(8)?,
            "character_id": r.get::<_,i64>(9)?, "outbound": r.get::<_,bool>(10)?,
            "links": serde_json::from_str::<Value>(&r.get::<_,String>(11)?).unwrap_or_default()
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[derive(Deserialize)]
pub struct Confirmation {
    pub(crate) jumps: Vec<i64>,
    pub(crate) hot: bool,
}

pub(crate) fn resolve(db: &mut Connection, user: i64, choice: Confirmation) -> Api<usize> {
    let tx = db.transaction()?;
    let count = history::by(&tx, user, || {
        let mut find = tx.prepare_cached(
            "SELECT p.id,p.link_id,l.map_id,q.hot_mass_t FROM roller_pending q
            JOIN passages p ON p.id=q.passage_id JOIN links l ON l.id=p.link_id
            JOIN account_characters c ON c.character_id=q.character_id AND c.user_id=?1
            WHERE q.jump_id=?2 AND p.source='esi' AND l.kind<>'gate' AND (l.closed_at IS NULL OR l.close_reason='mass')
            AND EXISTS(SELECT 1 FROM visible_members m WHERE m.user_id=?1 AND m.map_id=l.map_id
            AND (m.role<>'guest' OR EXISTS(SELECT 1 FROM guest_links g WHERE g.user_id=?1
                AND g.map_id=l.map_id AND g.id=l.id AND g.editable)))")?;
        let mut links = std::collections::BTreeMap::new();
        let mut count = 0;
        for jump in choice.jumps {
            let entries = find
                .query_map((user, jump), |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for (id, link, map, hot) in entries {
                // The correction trigger removes just this pending entry.
                count += tx.execute(
                    "UPDATE passages SET mass_t=CASE WHEN ? THEN ? ELSE mass_t END,source='manual' WHERE id=?",
                    (choice.hot, hot, id))?;
                links.insert(link, map);
            }
        }
        for (link, map) in links {
            maps::check_mass(&tx, link, now())?;
            maps::bump(&tx, map)?;
        }
        Ok(count)
    })?;
    tx.commit()?;
    Ok(count)
}

pub async fn confirm(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Confirmation>,
) -> Api<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    if input.jumps.is_empty() || input.jumps.len() > 500 {
        return Err(Error::BAD);
    }
    app.db(move |db| resolve(db, user, input)).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mass_is_per_item_and_pilot_and_reset_restores_the_hull() -> Api<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        maps::seed_demo(&mut db)?;
        db.execute("UPDATE characters SET ship_item_id=101 WHERE id=-11", [])?;
        let change = |mode: &str| Change {
            ship_item_id: 101,
            ship_type_id: 11192,
            settings: Some(Settings {
                mass_t: 2000,
                align: 3.1,
                speed: 5.,
                velocity: 289.,
                hot_mass_t: Some(3000),
                roller_mode: mode.into(),
            }),
        };
        assert!(store(&db, 42, -11, change("ask")).is_err());
        assert!(store(&db, -1, -11, change("other")).is_err());
        for (mode, expected) in [
            ("off", (2000, None)),
            ("hot", (3000, None)),
            ("cold", (2000, None)),
            ("ask", (2000, Some(3000))),
        ] {
            store(&db, -1, -11, change(mode))?;
            assert_eq!(
                passage_settings(&db, -11, Some(101), Some(11192))?,
                Some(expected)
            );
        }
        assert_eq!(settings(&db, -1)?.len(), 1);
        assert!(settings(&db, 42)?.is_empty());
        assert_eq!(passage_settings(&db, -13, Some(101), Some(11192))?, None);
        assert_eq!(passage_settings(&db, -11, Some(102), Some(11192))?, None);
        db.execute("UPDATE characters SET ship_item_id=102 WHERE id=-11", [])?;
        assert!(store(&db, -1, -11, change("hot")).is_err());
        db.execute("UPDATE characters SET ship_item_id=101 WHERE id=-11", [])?;
        store(
            &db,
            -1,
            -11,
            Change {
                settings: None,
                ..change("hot")
            },
        )?;
        assert!(settings(&db, -1)?.is_empty());
        Ok(())
    }
}
