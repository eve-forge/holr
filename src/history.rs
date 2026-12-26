use crate::{
    Api, App, Error, auth,
    maps::{self, Role},
    now,
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use rusqlite::{Connection, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub fn install(db: &Connection) -> rusqlite::Result<()> {
    let tx = db.unchecked_transaction()?;
    if !tx.table_exists(None, "map_events")? {
        tx.execute_batch(include_str!("history.sql"))?;
    }
    tx.execute_batch(include_str!("history_triggers.sql"))?;
    // Only fixed table/field expressions below are interpolated.
    for (table, kind, name) in [
        (
            "members",
            "character",
            "(SELECT name FROM users WHERE id=ROW.user_id)",
        ),
        ("pending_members", "character", "ROW.name"),
        ("corporation_access", "corporation", "ROW.name"),
    ] {
        for (verb, row, action, condition) in [
            ("INSERT", "NEW", "grant", ""),
            ("UPDATE", "NEW", "role", "WHEN NEW.role<>OLD.role"),
            ("DELETE", "OLD", "revoke", ""),
        ] {
            let target = name.replace("ROW.", &format!("{row}."));
            tx.execute_batch(&format!(
                "CREATE TEMP TRIGGER log_{table}_{action} AFTER {verb} ON main.{table} {condition} BEGIN
                    INSERT INTO record_event(map_id,event,target,details)
                    VALUES({row}.map_id,'access.{action}',{target},json_object('entity','{kind}','role',{row}.role));
                END;"
            ))?;
        }
    }
    tx.commit()
}

// Scope the actor to this transaction. On failure the transaction rolls back
// both the audit records and the temporary actor, before the next request.
pub fn by<T>(tx: &Transaction<'_>, actor: i64, operation: impl FnOnce() -> Api<T>) -> Api<T> {
    tx.execute(
        "INSERT INTO event_actor SELECT id,name FROM users WHERE id=?1
        UNION ALL SELECT id,name FROM characters WHERE id=?1 LIMIT 1",
        [actor],
    )?;
    let result = operation();
    tx.execute("DELETE FROM event_actor", [])?;
    result
}

#[derive(Deserialize)]
pub struct Period {
    days: Option<u16>,
}

#[derive(Serialize, Debug)]
pub struct Score {
    id: Option<i64>,
    name: String,
    passages: i64,
    connections: i64,
    systems: i64,
    signatures: i64,
}

fn scores(db: &Connection, map: i64, user: i64, days: u16) -> Api<Vec<Score>> {
    maps::access(db, map, user, Role::Member)?;
    let start = match days {
        0 => 0,
        30 | 365 => now() - i64::from(days) * 86400,
        _ => return Err(Error::BAD),
    };
    let mut statement=db.prepare_cached(
        "WITH totals AS (
          SELECT COALESCE(pilot,actor) AS name,
            MAX(CASE WHEN pilot IS NULL OR pilot=actor COLLATE NOCASE THEN actor_id END) AS known_id,
            SUM(event='passage.add'),SUM(event='link.add'),SUM(event='node.add'),SUM(signature_added)
          FROM map_events WHERE map_id=?1 AND at>=?2
          AND (event IN ('passage.add','link.add','node.add') OR signature_added>0)
          GROUP BY COALESCE(pilot,actor) COLLATE NOCASE
        ), pilots AS (
          SELECT c.name COLLATE NOCASE AS name,c.id FROM characters c JOIN map_tracking t ON t.character_id=c.id WHERE t.map_id=?1
        )
        SELECT totals.*,pilots.id FROM totals LEFT JOIN pilots ON pilots.name=totals.name")?;
    let rows = statement.query_map((map, start), |r| {
        Ok(Score {
            name: r.get(0)?,
            id: r.get::<_, Option<i64>>(1)?.or(r.get(6)?),
            passages: r.get(2)?,
            connections: r.get(3)?,
            systems: r.get(4)?,
            signatures: r.get(5)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub async fn activity(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
    Query(period): Query<Period>,
) -> Api<Json<Vec<Score>>> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| scores(db, map, user, period.days.unwrap_or(30)))
        .await
        .map(Json)
}

#[derive(Deserialize, Default)]
pub struct Filter {
    before: Option<i64>,
    category: Option<String>,
}

#[derive(Serialize, Debug)]
pub struct Event {
    id: i64,
    at: i64,
    actor_id: Option<i64>,
    actor: Option<String>,
    event: String,
    target: String,
    details: Value,
    pilot: Option<String>,
}
#[derive(Serialize, Debug)]
pub struct Page {
    events: Vec<Event>,
    next: Option<i64>,
}

fn events(db: &Connection, map: i64, user: i64, filter: Filter) -> Api<Page> {
    maps::access(db, map, user, Role::Member)?;
    let pattern = match filter.category.as_deref().unwrap_or("all") {
        "all" => "*".to_string(),
        kind @ ("node" | "link" | "passage" | "access" | "tracking" | "map") => format!("{kind}.*"),
        _ => return Err(Error::BAD),
    };
    let mut statement = db.prepare_cached(
        "SELECT id,at,actor_id,actor,event,target,details,pilot FROM map_events
        WHERE map_id=? AND id<? AND event GLOB ? ORDER BY id DESC LIMIT 51",
    )?;
    let mut events = statement
        .query_map((map, filter.before.unwrap_or(i64::MAX), pattern), |r| {
            let details: String = r.get(6)?;
            Ok(Event {
                id: r.get(0)?,
                at: r.get(1)?,
                actor_id: r.get(2)?,
                actor: r.get(3)?,
                event: r.get(4)?,
                target: r.get(5)?,
                details: serde_json::from_str(&details).unwrap_or_default(),
                pilot: r.get(7)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let next = if events.len() > 50 {
        events.pop();
        events.last().map(|e| e.id)
    } else {
        None
    };
    Ok(Page { events, next })
}

pub async fn audit(
    State(app): State<App>,
    Path(map): Path<i64>,
    headers: HeaderMap,
    Query(filter): Query<Filter>,
) -> Api<Json<Page>> {
    let user = auth::user(&app, &headers).await?;
    app.db(move |db| events(db, map, user, filter))
        .await
        .map(Json)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> Api<Connection> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        maps::seed_demo(&mut db)?;
        db.execute_batch(
            "INSERT INTO users(id,name) VALUES(2,'Viewer'),(3,'Outsider');
            INSERT INTO members VALUES(1,2,'viewer');
            INSERT INTO maps(name,owner_id) VALUES('Other',3);
            INSERT INTO members VALUES(2,3,'admin');
            UPDATE passages SET observed_at=unixepoch()-86400*60 WHERE id=2;",
        )?;
        install(&db)?;
        Ok(db)
    }

    #[test]
    fn history_access_and_periods() -> Api<()> {
        let db = setup()?;
        assert_eq!(events(&db, 1, 2, Filter::default())?.events.len(), 3);
        assert!(events(&db, 1, 3, Filter::default()).is_err());
        assert!(scores(&db, 1, 3, 0).is_err());
        assert!(scores(&db, 2, 3, 0)?.is_empty());
        assert!(scores(&db, 1, 2, 31).is_err());
        let month = scores(&db, 1, 2, 30)?;
        assert_eq!(month.len(), 1);
        assert_eq!((month[0].id, month[0].passages), (Some(-11), 2));
        assert_eq!(scores(&db, 1, 2, 365)?.len(), 2);
        assert_eq!(scores(&db, 1, 2, 0)?.len(), 2);
        assert_eq!(events(&db, 1, -1, Filter::default())?.events.len(), 3);
        db.execute("INSERT INTO tracking_required VALUES(1)", [])?;
        assert!(scores(&db, 1, 2, 30).is_err());
        Ok(())
    }

    #[test]
    fn durable_attribution_and_rollback() -> Api<()> {
        let mut db = setup()?;
        let tx = db.transaction()?;
        by(&tx, -11, || {
            tx.execute_batch("INSERT INTO nodes(map_id,system_id,name,security,class,ordinal) VALUES(1,9,'Test',0,'C5',9);
                INSERT INTO links(map_id,a,b,signature,code,kind,lifetime,mass_state,direction,observed_at)
                    VALUES(1,9,31001181,'ABC-001','','large','stable','fresh','outbound',unixepoch());
                INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at,source)
                    VALUES(8,'Lira Voss','Buzzard',123,1,unixepoch(),'esi');")?;
            Ok(())
        })?;
        by(&tx, -1, || {
            tx.execute_batch(
                "UPDATE passages SET mass_t=124,source='manual' WHERE link_id=8;
                UPDATE links SET save_mass=1 WHERE id=8;
                DELETE FROM links WHERE id=8;
                UPDATE nodes SET description='note',label='Test' WHERE system_id=9;
                UPDATE nodes SET description='note' WHERE system_id=9;
                UPDATE members SET role='admin' WHERE user_id=2;",
            )?;
            Ok(())
        })?;
        tx.commit()?;
        let list = scores(&db, 1, 2, 30)?;
        assert_eq!(list.len(), 1);
        let s = &list[0];
        assert_eq!(
            (s.passages, s.systems, s.connections, s.signatures),
            (3, 1, 1, 1)
        );
        let log = events(&db, 1, 2, Filter::default())?.events;
        assert_eq!(log[0].target, "Viewer");
        assert_eq!(log[0].event, "access.role");
        assert_eq!(
            log[1].details,
            serde_json::json!({"description":"note","label":"Test"})
        );
        assert_eq!(log[2].event, "link.remove");
        assert_eq!(log[3].details, serde_json::json!({"save_mass":1}));
        assert_eq!(log[4].actor_id, Some(-1));
        assert_eq!(log[5].actor_id, Some(-11));
        let tx = db.transaction()?;
        by(&tx, 2, || {
            tx.execute("UPDATE nodes SET label='rolled back'", [])?;
            Ok(())
        })?;
        tx.rollback()?;
        assert_eq!(
            events(&db, 1, -1, Filter::default())?.events.len(),
            log.len()
        );
        Ok(())
    }

    #[test]
    fn filtered_pages_do_not_shift_on_new_actions() -> Api<()> {
        let mut db = setup()?;
        let tx = db.transaction()?;
        by(&tx, -1, || {
            for i in 0..52 {
                tx.execute("UPDATE nodes SET label=? WHERE system_id=31001181", [i])?;
            }
            Ok(())
        })?;
        let filter = |before| Filter {
            category: Some("node".into()),
            before,
        };
        let page = events(&tx, 1, -1, filter(None))?;
        assert_eq!(page.events.len(), 50);
        by(&tx, -1, || {
            tx.execute("UPDATE nodes SET label='new'", [])?;
            Ok(())
        })?;
        let next = events(&tx, 1, -1, filter(page.next))?;
        assert_eq!(next.events.len(), 2);
        assert_eq!(next.events[0].details["label"], "1");
        assert_eq!(next.next, None);
        Ok(())
    }
}
