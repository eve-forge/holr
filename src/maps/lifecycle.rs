use super::{Api, App, Connection, Endpoint, bump, now, possible_types, wormholes};
use rusqlite::{OptionalExtension, Transaction};
use std::{
    collections::{HashMap, HashSet},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const DAY: i64 = 86_400;
// Also enforced by visible_links so a jump between sweeps starts a new link.
const MAX_AGE: i64 = 2 * DAY;
const HOUR: i64 = 3600;
const BATCH: usize = 256;

// Thresholds are upper bounds on remaining time, never extra hours.
const STAGES: [(i64, &str); 7] = [
    (HOUR, "eol_1h"),
    (4 * HOUR, "eol"),
    (4 * HOUR + 1800, "under_4_5h"),
    (12 * HOUR, "under_12h"),
    (16 * HOUR, "under_16h"),
    (DAY, "under_24h"),
    (MAX_AGE, "under_48h"),
];

const TICK: i64 = 1800;

#[derive(Clone, Copy)]
pub(super) struct Tranquility {
    pub(super) started_at: Option<i64>,
}

impl Tranquility {
    pub(super) fn read(db: &Connection) -> rusqlite::Result<Self> {
        db.query_row("SELECT started_at FROM tranquility WHERE id=1", [], |r| {
            Ok(Self {
                started_at: r.get(0)?,
            })
        })
    }

    // Mirrors eve_clock. A missing phase cannot tell us a tick has occurred.
    fn last_tick(self, time: i64) -> i64 {
        self.started_at
            .map_or(0, |start| time - (time - start).rem_euclid(TICK))
    }

    pub(super) fn removal(self, end: i64) -> Option<i64> {
        self.started_at
            .map(|start| end + TICK - (end - start).rem_euclid(TICK))
    }
}

fn save_start(db: &mut Connection, iso: &str) -> Api<()> {
    let tx = db.transaction()?;
    let start: Option<i64> = tx.query_row("SELECT unixepoch(?)", [iso], |r| r.get(0))?;
    let start = start
        .filter(|t| *t > 0 && *t <= now())
        .ok_or(crate::Error::UPSTREAM)?;
    if tx.execute(
        "UPDATE tranquility SET started_at=?1 WHERE started_at IS NULL OR started_at<?1",
        [start],
    )? > 0
    {
        // Every map shows Tranquility's start time, including maps with no links.
        tx.execute("UPDATE maps SET revision=revision+1", [])?;
    }
    tx.commit()?;
    Ok(())
}

async fn sync_clock(app: App) {
    loop {
        let result = match app.eve.tranquility_start().await {
            Ok(iso) => app.db(move |db| save_start(db, &iso)).await,
            Err(error) => Err(error),
        };
        let delay = if let Err(error) = result {
            tracing::warn!(?error, "Cannot refresh Tranquility start time");
            60
        } else {
            300
        };
        tokio::time::sleep(Duration::from_secs(delay)).await;
    }
}

pub(super) fn deadline(first: i64, estimate: Option<i64>) -> i64 {
    let cap = first + MAX_AGE;
    estimate.unwrap_or(cap).min(cap)
}

// Keep the recorded observation intact. The UI stage and the next refresh
// derive from the same deadline, even when the server skips several stages.
pub(super) fn stage(end: i64, time: i64) -> (&'static str, i64) {
    if time >= end {
        return ("expired", i64::MAX);
    }
    let mut next = end;
    for (duration, label) in STAGES {
        if end - time <= duration {
            return (label, next);
        }
        next = end - duration;
    }
    ("under_48h", next)
}

pub(super) fn window_stage(early: Option<i64>, end: i64, time: i64) -> (&'static str, i64) {
    if let Some(early) = early.filter(|&t| t < end) {
        if time < early {
            return stage(early, time);
        }
        if time < end {
            return ("possible_expiry", end);
        }
    }
    stage(end, time)
}

pub(super) fn automatic(label: &str) -> bool {
    matches!(label, "unknown" | "stable" | "over_24h")
}

fn duration_range(
    code: &str,
    kind: &str,
    jump: Option<i64>,
    side: &str,
    a: &Endpoint,
    b: &Endpoint,
) -> [i64; 2] {
    if let Some(minutes) = wormholes::lifetime_minutes(code) {
        return [minutes * 60; 2];
    }
    let mut durations = possible_types(kind, jump, side, a, b)
        .filter_map(wormholes::lifetime_minutes)
        .map(|minutes| minutes * 60);
    if let Some(first) = durations.next() {
        return durations.fold([first; 2], |[min, max], d| [min.min(d), max.max(d)]);
    }
    // No matching type in the catalog. Use the same fallback as Wanderer.
    let low_class = |e: &Endpoint| matches!(e.class.as_str(), "C1" | "C2" | "C3" | "C4");
    let fallback = if kind == "frigate" {
        270 * 60
    } else if low_class(a) || low_class(b) {
        16 * HOUR
    } else {
        DAY
    };
    [fallback; 2]
}

// Materialize the bounds in the same transaction as the type/size change so
// visibility, the background sweep and the UI all agree without a clock reset.
pub(super) fn recalculate(
    db: &Connection,
    link: i64,
    edited_at: Option<i64>,
) -> rusqlite::Result<()> {
    let bounds = db
        .prepare_cached(
            "SELECT l.code,l.kind,l.direction,l.max_jump_t,l.size_cleared,l.first_seen_at,
                l.a,a.class,l.b,b.class,l.lifetime_until
         FROM links l JOIN nodes a ON a.map_id=l.map_id AND a.system_id=l.a
         JOIN nodes b ON b.map_id=l.map_id AND b.system_id=l.b
         WHERE l.id=? AND l.kind<>'gate' AND l.first_seen_at IS NOT NULL
           AND l.lifetime IN ('unknown','stable','over_24h')",
        )?
        .query_row([link], |r| {
            let code: String = r.get(0)?;
            let kind: String = r.get(1)?;
            let side: String = r.get(2)?;
            let jump: Option<i64> = r.get(3)?;
            let first: i64 = r.get(5)?;
            let a = Endpoint {
                id: r.get(6)?,
                class: r.get(7)?,
            };
            let b = Endpoint {
                id: r.get(8)?,
                class: r.get(9)?,
            };
            let size = if super::has_c1(&a, &b) {
                "medium"
            } else if kind == "unknown" && jump.is_none() && !r.get::<_, bool>(4)? {
                super::default_ship_size(&a, &b, &side)
            } else {
                &kind
            };
            let [min, max] = duration_range(&code, size, jump, &side, &a, &b);
            let end = first + max;
            // A newly identified, already overdue hole waits for the next tick.
            // Never extend that wait on repeated edits.
            let previous: Option<i64> = r.get(10)?;
            let until = edited_at.map_or(end, |t| end.max(previous.unwrap_or(t).min(t)));
            Ok(((min != max).then_some(first + min), until))
        })
        .optional()?;
    if let Some((early, end)) = bounds {
        db.execute(
            "UPDATE links SET earliest_end_at=?,lifetime_until=? WHERE id=?",
            (early, end, link),
        )?;
    }
    Ok(())
}

// An edit can echo the displayed countdown stage, which can differ from
// the last observation. Saving that value must not restart the countdown.
pub(super) fn observation(db: &Connection, map: i64, link: i64, requested: String) -> Api<String> {
    let (recorded, first, until): (String, i64, Option<i64>) = db.query_row(
        "SELECT lifetime,coalesce(first_seen_at,observed_at),lifetime_until FROM visible_links WHERE map_id=? AND id=?",
        (map, link), |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))
    ).optional()?.ok_or(crate::Error::NOT_FOUND)?;
    let time = now();
    if !automatic(&recorded) && stage(deadline(first, until), time).0 == requested {
        return Ok(recorded);
    }
    // A pilot can correct the estimate back to a previously recorded value.
    // In that case the lifetime-change trigger would see identical labels.
    if requested == recorded
        && let Some((duration, _)) = STAGES.iter().find(|(_, label)| *label == requested)
    {
        db.execute(
            "UPDATE links SET lifetime_until=? WHERE id=? AND kind<>'gate'",
            (time + duration, link),
        )?;
    }
    Ok(requested)
}

pub(super) fn migrate(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    let legacy = !tx.column_exists(None, "links", "first_seen_at")?;
    let needs_timer = !tx.column_exists(None, "links", "lifetime_until")?;
    if legacy {
        tx.execute_batch(
            "ALTER TABLE links ADD COLUMN first_seen_at INTEGER;
             ALTER TABLE links ADD COLUMN closed_at INTEGER;
             ALTER TABLE links ADD COLUMN close_reason TEXT;
             ALTER TABLE nodes ADD COLUMN last_cut_at INTEGER;",
        )?;
    }
    // Only constants from the server are used to construct these SQL cases.
    let mut durations = String::from("WHEN 'expired' THEN 0 ");
    for (seconds, label) in STAGES {
        durations.push_str(&format!("WHEN '{label}' THEN {seconds} "));
    }
    if needs_timer {
        tx.execute_batch("ALTER TABLE links ADD COLUMN lifetime_until INTEGER;")?;
        if tx.column_exists(None, "links", "expired_since")? {
            tx.execute_batch(
                "DROP TRIGGER IF EXISTS start_expired_timer;
                 DROP TRIGGER IF EXISTS change_expired_timer;
                 DROP INDEX IF EXISTS wh_expired_timer;
                 DROP VIEW IF EXISTS visible_links;
                 UPDATE links SET lifetime_until=expired_since WHERE expired_since IS NOT NULL;
                 ALTER TABLE links DROP COLUMN expired_since;",
            )?;
        }
        // Old partial edits never updated observed_at. Use the last matching
        // audit entry only for unambiguous pairs. Otherwise start at upgrade.
        let observed = if tx.table_exists(None, "map_events")? {
            "(SELECT max(e.at) FROM map_events e
              JOIN nodes a ON a.map_id=l.map_id AND a.system_id=l.a
              JOIN nodes b ON b.map_id=l.map_id AND b.system_id=l.b
              WHERE e.map_id=l.map_id AND e.target=a.name||' ↔ '||b.name
                AND e.at BETWEEN coalesce(l.first_seen_at,l.observed_at) AND unixepoch()
                AND e.event='link.edit' AND json_extract(e.details,'$.lifetime')=l.lifetime
                AND NOT EXISTS (SELECT 1 FROM links p WHERE p.map_id=l.map_id
                  AND p.a=l.a AND p.b=l.b AND p.id<>l.id AND p.closed_at IS NULL))"
        } else {
            "NULL"
        };
        tx.execute_batch(&format!(
            "UPDATE links AS l SET lifetime_until=coalesce({observed},unixepoch()) + CASE l.lifetime {durations} END
             WHERE l.kind<>'gate' AND l.lifetime_until IS NULL AND (l.closed_at IS NULL OR l.close_reason='mass')
               AND l.lifetime NOT IN ('unknown','stable','over_24h','under_48h','closed');"
        ))?;
    }
    let needs_bounds = !tx.column_exists(None, "links", "earliest_end_at")?;
    if needs_bounds {
        tx.execute_batch("ALTER TABLE links ADD COLUMN earliest_end_at INTEGER;")?;
    }
    if legacy || needs_timer || needs_bounds {
        tx.execute_batch(
            "DROP VIEW IF EXISTS visible_links;
             DROP VIEW IF EXISTS eve_clock;
             CREATE VIEW eve_clock AS
                SELECT coalesce(unixepoch()-(unixepoch()-started_at)%1800,0) AS last_tick FROM tranquility;
             DROP TRIGGER IF EXISTS start_link_timer;
             DROP TRIGGER IF EXISTS change_link_timer;
             CREATE VIEW visible_links AS
                SELECT l.* FROM links l WHERE l.closed_at IS NULL
                AND (l.kind='gate' OR l.first_seen_at IS NULL OR l.first_seen_at>=(SELECT last_tick FROM eve_clock)-172800)
                AND (l.kind='gate' OR l.lifetime_until IS NULL OR l.lifetime_until>=(SELECT last_tick FROM eve_clock))
                AND NOT EXISTS (
                    SELECT 1 FROM map_node_deletion_items d WHERE d.map_id=l.map_id
                    AND d.system_id IN (l.a,l.b) AND d.restored_at IS NULL
                );",
        )?;
        // Old automatic 48-hour links carried the same label as manual ones.
        // An observation made later has its own timestamp and is preserved.
        tx.execute_batch(
            "UPDATE links SET lifetime='unknown' WHERE lifetime='under_48h'
               AND (closed_at IS NULL OR close_reason='mass')
               AND (lifetime_until IS NULL OR lifetime_until=coalesce(first_seen_at,observed_at)+172800);
             UPDATE maps SET revision=revision+1;"
        )?;
        let ids = tx.prepare("SELECT id FROM links WHERE (closed_at IS NULL OR close_reason='mass')
              AND kind<>'gate' AND first_seen_at IS NOT NULL AND lifetime IN ('unknown','stable','over_24h')")?
            .query_map([], |r| r.get::<_,i64>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let upgraded = now();
        for id in ids {
            recalculate(tx, id, Some(upgraded))?;
        }
    }
    tx.execute_batch(&format!(
        "CREATE TRIGGER IF NOT EXISTS start_link_timer AFTER INSERT ON links
         WHEN NEW.kind<>'gate' BEGIN
            UPDATE links SET lifetime_until=coalesce(NEW.first_seen_at,NEW.observed_at)
                + CASE NEW.lifetime {durations} END WHERE id=NEW.id;
         END;
         CREATE TRIGGER IF NOT EXISTS change_link_timer AFTER UPDATE OF lifetime,kind ON links
         WHEN NEW.lifetime<>OLD.lifetime OR (NEW.kind='gate')<>(OLD.kind='gate') BEGIN
            UPDATE links SET earliest_end_at=NULL,lifetime_until=CASE WHEN NEW.kind<>'gate' THEN
                unixepoch() + CASE NEW.lifetime {durations} END END WHERE id=NEW.id;
         END;
         CREATE INDEX IF NOT EXISTS wh_timer ON links(lifetime_until)
            WHERE closed_at IS NULL AND lifetime_until IS NOT NULL AND kind<>'gate';
         CREATE INDEX IF NOT EXISTS wh_expiry ON links(first_seen_at)
            WHERE closed_at IS NULL AND kind<>'gate' AND lifetime<>'closed';
         CREATE INDEX IF NOT EXISTS open_links_by_map ON links(map_id)
            WHERE closed_at IS NULL;"
    ))
}

// Before serving the first snapshot, also check old links that predate automatic closure.
pub fn initialize(db: &mut Connection) -> Api<()> {
    while sweep(db, now(), true)? == BATCH {}
    Ok(())
}

// A stage boundary must invalidate snapshots just like a manual edit, but
// it is not an edit by a pilot and must not restart the observation clock.
fn refresh_stages(db: &mut Connection, previous: i64, time: i64) -> Api<i64> {
    let clock = Tranquility::read(db)?;
    // A pilot may mark a hole Expired during the sleep before the next scan.
    let mut next = (time + 30).min(clock.removal(time).unwrap_or(i64::MAX));
    let mut dirty = HashSet::new();
    let mut stmt = db.prepare_cached(
        "SELECT map_id,first_seen_at,lifetime_until,earliest_end_at FROM links WHERE closed_at IS NULL
         AND kind<>'gate' AND lifetime<>'closed' AND first_seen_at IS NOT NULL",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let end = deadline(row.get(1)?, row.get(2)?);
        let early = row.get(3)?;
        let (label, boundary) = window_stage(early, end, time);
        if window_stage(early, end, previous).0 != label {
            dirty.insert(row.get::<_, i64>(0)?);
        }
        next = next
            .min(boundary)
            .min(clock.removal(end).unwrap_or(i64::MAX));
    }
    drop(rows);
    drop(stmt);
    if !dirty.is_empty() {
        let tx = db.transaction()?;
        for map in dirty {
            bump(&tx, map)?;
        }
        tx.commit()?;
    }
    Ok(next)
}

pub async fn run_expiry(app: App) {
    tokio::spawn(sync_clock(app.clone()));
    let mut previous = now();
    loop {
        let result = app
            .db(move |db| {
                let time = now();
                if sweep(db, time, false)? == BATCH {
                    return Ok((previous, time));
                }
                Ok((time, refresh_stages(db, previous, time)?))
            })
            .await;
        let delay = match result {
            Ok((time, next)) => {
                previous = time;
                Duration::from_secs(next.max(0) as u64)
                    .saturating_sub(
                        SystemTime::now()
                            .duration_since(UNIX_EPOCH)
                            .unwrap_or_default(),
                    )
                    .min(Duration::from_secs(30))
            }
            Err(error) => {
                tracing::error!(?error, "Cannot close expired wormholes");
                Duration::from_secs(30)
            }
        };
        tokio::time::sleep(delay).await;
    }
}

fn sweep(db: &mut Connection, time: i64, startup: bool) -> Api<usize> {
    let tx = db.transaction()?;
    let mut dirty = HashSet::new();
    let last_tick = Tranquility::read(&tx)?.last_tick(time);
    let mut count = 0;
    if startup {
        let legacy = tx
            .prepare_cached(
                "SELECT id,map_id,min(observed_at,COALESCE(
                (SELECT min(p.observed_at) FROM passages p WHERE p.link_id=links.id),observed_at))
             FROM links WHERE closed_at IS NULL AND kind<>'gate' AND lifetime<>'closed'
             AND first_seen_at IS NULL LIMIT ?",
            )?
            .query_map([BATCH], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        count = legacy.len();
        for (id, map, first) in legacy {
            tx.execute("UPDATE links SET first_seen_at=? WHERE id=?", (first, id))?;
            recalculate(&tx, id, None)?;
            if first >= last_tick - MAX_AGE {
                check_mass(&tx, id, time)?;
            }
            dirty.insert(map);
        }
    }
    let due = tx
        .prepare_cached(
            "SELECT id,map_id FROM links WHERE closed_at IS NULL AND kind<>'gate'
         AND lifetime<>'closed' AND (first_seen_at<? OR lifetime_until<?) LIMIT ?",
        )?
        .query_map((last_tick - MAX_AGE, last_tick, BATCH - count), |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    count += due.len();
    // Close the whole batch first: neighboring holes often expire on one tick.
    let mut cuts = HashMap::<i64, Vec<i64>>::new();
    for (id, map) in due {
        if close_link(&tx, id, time, "time")? {
            cuts.entry(map).or_default().push(id);
        }
        dirty.insert(map);
    }
    for (map, links) in cuts {
        archive_detached_branches(&tx, map, &links)?;
    }
    for map in dirty {
        bump(&tx, map)?;
    }
    tx.commit()?;
    Ok(count)
}

pub(super) fn mark_cut(db: &Connection, link: i64, time: i64) -> Api<()> {
    db.prepare_cached(
        "UPDATE nodes SET last_cut_at=?1 WHERE map_id=(SELECT map_id FROM links WHERE id=?2)
         AND system_id IN ((SELECT a FROM links WHERE id=?2),(SELECT b FROM links WHERE id=?2))",
    )?
    .execute((time, link))?;
    Ok(())
}

fn record(db: &Connection, link: i64, time: i64, event: &str) -> Api<()> {
    // System events have no pilot actor and must not credit a discovery.
    db.prepare_cached(
        "INSERT INTO map_events(map_id,at,event,target,details)
         SELECT map_id,?1,?2,pair,json_object('link_id',id) FROM event_links WHERE id=?3",
    )?
    .execute((time, event, link))?;
    Ok(())
}

pub(super) fn close(db: &Connection, link: i64, time: i64, reason: &str) -> Api<()> {
    if close_link(db, link, time, reason)? {
        let map = db.query_row("SELECT map_id FROM links WHERE id=?", [link], |r| r.get(0))?;
        archive_detached_branches(db, map, &[link])?;
    }
    Ok(())
}

fn close_link(db: &Connection, link: i64, time: i64, reason: &str) -> Api<bool> {
    let changed = db.prepare_cached(
        "UPDATE links SET closed_at=?,close_reason=? WHERE id=? AND closed_at IS NULL AND kind<>'gate'",
    )?.execute((time, reason, link))?;
    if changed != 0 {
        mark_cut(db, link, time)?;
        let event = if reason == "time" {
            "link.expire"
        } else {
            "link.collapse"
        };
        record(db, link, time, event)?;
    }
    Ok(changed != 0)
}

// Run once, inside the transaction that closed the holes. Only real, visible
// map connections count. Route destinations and trade hubs are not pins.
// A connection removed by hand does not come here, so its branch stays.
fn archive_detached_branches(db: &Connection, map: i64, links: &[i64]) -> Api<()> {
    let mut query = db.prepare_cached(
        "SELECT l.a,l.b FROM links l JOIN auto_archive_on_collapse USING(map_id)
         JOIN visible_nodes a ON a.map_id=l.map_id AND a.system_id=l.a
         JOIN visible_nodes b ON b.map_id=l.map_id AND b.system_id=l.b WHERE l.id=?",
    )?;
    let mut cuts = Vec::<(i64, i64, i64)>::new();
    for &link in links {
        let ends = query.query_row([link], |r| Ok((link, r.get(0)?, r.get(1)?)));
        cuts.extend(ends.optional()?);
    }
    if cuts.is_empty() {
        return Ok(());
    }

    let mut edges = HashMap::<i64, Vec<i64>>::new();
    let mut query =
        db.prepare_cached("SELECT a,b FROM visible_links WHERE map_id=? AND lifetime<>'closed'")?;
    let mut rows = query.query([map])?;
    while let Some(row) = rows.next()? {
        let (left, right) = (row.get(0)?, row.get(1)?);
        edges.entry(left).or_default().push(right);
        edges.entry(right).or_default().push(left);
    }
    let component = |edges: &HashMap<i64, Vec<i64>>, start: i64| {
        let mut visited = HashSet::from([start]);
        let mut stack = vec![start];
        while let Some(current) = stack.pop() {
            if let Some(neighbors) = edges.get(&current) {
                for &next in neighbors {
                    if visited.insert(next) {
                        stack.push(next);
                    }
                }
            }
        }
        visited
    };
    // Include offline pilots at their last known location.
    let protected = db
        .prepare_cached(
            "SELECT system_id FROM node_preferences WHERE map_id=?1 AND pinned=1
         UNION ALL SELECT c.system_id FROM map_tracking t JOIN characters c ON c.id=t.character_id
         WHERE t.map_id=?1 AND c.system_id IS NOT NULL",
        )?
        .query_map([map], |r| r.get::<_, i64>(0))?
        .collect::<rusqlite::Result<HashSet<_>>>()?;
    let mut joined = edges.clone();
    for &(_, a, b) in &cuts {
        joined.entry(a).or_default().push(b);
        joined.entry(b).or_default().push(a);
    }
    // One deletion for each former chain, so that it can be restored as a whole.
    let mut seen = HashSet::<i64>::new();
    for &(link, start, _) in &cuts {
        if seen.contains(&start) {
            continue;
        }
        let chain = component(&joined, start);
        seen.extend(&chain);
        // Never guess which part to discard if all of them are empty.
        if chain.is_disjoint(&protected) {
            continue;
        }
        let mut detached = HashSet::new();
        for end in cuts.iter().flat_map(|&(_, a, b)| [a, b]) {
            if chain.contains(&end) && !detached.contains(&end) {
                let part = component(&edges, end);
                if part.is_disjoint(&protected) {
                    detached.extend(part);
                }
            }
        }
        if !detached.is_empty() {
            archive_branch(db, map, link, &detached.into_iter().collect::<Vec<_>>())?;
        }
    }
    Ok(())
}

fn archive_branch(db: &Connection, map: i64, link: i64, systems: &[i64]) -> Api<()> {
    // A guest's mass report may close the hole, but must not archive a
    // neighboring branch that the reporting account cannot remove.
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_temp_schema WHERE name='event_actor')",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        let account:Option<i64>=db.query_row("SELECT m.user_id FROM event_actor e JOIN visible_members m ON m.map_id=?1
            WHERE m.role='guest' AND (m.user_id=e.id OR EXISTS(
                SELECT 1 FROM map_tracking t WHERE t.map_id=?1 AND t.shared_by=m.user_id AND t.character_id=e.id)) LIMIT 1",
            [map],|r|r.get(0)).optional()?;
        if let Some(user) = account {
            let scope = super::Scope::load(db, map, user)?;
            match scope.delete(db, map, systems) {
                Err(crate::Error(
                    axum::http::StatusCode::FORBIDDEN | axum::http::StatusCode::NOT_FOUND,
                    _,
                )) => return Ok(()),
                result => result?,
            }
        }
    }
    let batch = super::archive_nodes(db, map, None, systems)?;
    db.execute(
        "INSERT INTO mass_deletions(deletion_id,link_id) VALUES(?,?)",
        (batch.id, link),
    )?;
    Ok(())
}

// The actual capacity can be up to 110% of nominal. Track consumed mass in
// tenths of a tonne * seconds/day to avoid rounding each regeneration interval.
fn exhausted(db: &Connection, link: i64, capacity: i64, regen: i64) -> Api<bool> {
    if regen == 0 {
        let sum: i64 = db
            .prepare_cached("SELECT COALESCE(sum(mass_t),0) FROM passages WHERE link_id=?")?
            .query_row([link], |r| r.get(0))?;
        return Ok(i128::from(sum) * 10 >= i128::from(capacity) * 11);
    }
    let limit = i128::from(capacity) * 11 * i128::from(DAY);
    let mut used = 0i128;
    let mut previous = None;
    let mut stmt = db.prepare_cached(
        "SELECT observed_at,mass_t FROM passages WHERE link_id=? ORDER BY observed_at,id",
    )?;
    let mut passages = stmt.query([link])?;
    while let Some(row) = passages.next()? {
        let at: i64 = row.get(0)?;
        let mass: i64 = row.get(1)?;
        let elapsed = at.saturating_sub(previous.unwrap_or(at));
        used = (used - i128::from(elapsed) * i128::from(regen) * 10).max(0)
            + i128::from(mass) * 10 * i128::from(DAY);
        if used >= limit {
            return Ok(true);
        }
        previous = Some(at);
    }
    Ok(false)
}

// Call in the same transaction as the passage, correction or change of type.
// A manual correction replaces the ESI value on the same row.
pub fn check_mass(db: &Connection, link: i64, time: i64) -> Api<()> {
    let Some((code, kind, direction, jump, total, a, b, first, closed, lifetime_until)) = db
        .prepare_cached(
            "SELECT l.code,l.kind,l.direction,l.max_jump_t,l.total_mass_t,l.a,a.class,l.b,b.class,
                COALESCE(l.first_seen_at,l.observed_at),l.closed_at IS NOT NULL,l.lifetime_until
         FROM links l JOIN nodes a ON a.map_id=l.map_id AND a.system_id=l.a
         JOIN nodes b ON b.map_id=l.map_id AND b.system_id=l.b
         WHERE l.id=? AND l.kind<>'gate' AND l.lifetime<>'closed'
         AND (l.closed_at IS NULL OR l.close_reason='mass')
         AND EXISTS (SELECT 1 FROM passages WHERE link_id=l.id)",
        )?
        .query_row([link], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, Option<i64>>(4)?,
                Endpoint {
                    id: r.get(5)?,
                    class: r.get(6)?,
                },
                Endpoint {
                    id: r.get(7)?,
                    class: r.get(8)?,
                },
                r.get::<_, i64>(9)?,
                r.get::<_, bool>(10)?,
                r.get::<_, Option<i64>>(11)?,
            ))
        })
        .optional()?
    else {
        return Ok(());
    };
    if deadline(first, lifetime_until) < Tranquility::read(db)?.last_tick(time) {
        return close(db, link, time, "time");
    }
    // Compare each possible regeneration rate against its own largest capacity.
    // Mixing maxima from different types could keep an impossible link alive.
    let mut limits = std::collections::BTreeMap::<i64, i64>::new();
    let mut consider = |candidate: &str| {
        let capacity = total
            .or_else(|| wormholes::total_mass(candidate))
            .unwrap_or_default();
        let limit = limits
            .entry(wormholes::regeneration(candidate))
            .or_default();
        *limit = (*limit).max(capacity);
    };
    if wormholes::total_mass(&code).is_some() {
        consider(&code);
    } else {
        for candidate in possible_types(&kind, jump, &direction, &a, &b) {
            consider(candidate);
        }
    }
    if limits.is_empty() {
        let Some(capacity) = total else { return Ok(()) };
        limits.insert(0, capacity);
    }
    for (regen, capacity) in limits {
        if capacity <= 0 {
            return Ok(());
        }
        if !exhausted(db, link, capacity, regen)? {
            if closed {
                reopen(db, link, time)?;
            }
            return Ok(());
        }
    }
    close(db, link, time, "mass")
}

fn reopen(db: &Connection, link: i64, time: i64) -> Api<()> {
    let changed = db.execute(
        "UPDATE links AS old SET closed_at=NULL,close_reason=NULL WHERE id=? AND close_reason='mass'
         AND NOT EXISTS (SELECT 1 FROM links newer WHERE newer.map_id=old.map_id AND newer.id>old.id
             AND newer.kind<>'gate' AND ((newer.a=old.a AND newer.b=old.b) OR (newer.a=old.b AND newer.b=old.a)))",
        [link],
    )?;
    if changed != 0 {
        if let Some((map, batch)) = db.query_row(
            "SELECT d.map_id,d.id FROM mass_deletions md JOIN map_node_deletions d ON d.id=md.deletion_id
             WHERE md.link_id=? ORDER BY md.deletion_id DESC LIMIT 1",
            [link], |r| Ok((r.get(0)?,r.get(1)?))
        ).optional()? {
            let _ = super::restore_batch(db, map, batch)?;
        }
        record(db, link, time, "link.reopen")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::maps::{self, PassageCorrection};

    fn fixture() -> Api<Connection> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("../schema.sql"))?;
        maps::migrate_link_settings(&mut db)?;
        maps::seed_demo(&mut db)?;
        db.execute("UPDATE tranquility SET started_at=unixepoch()-900", [])?;
        crate::history::install(&db)?;
        Ok(db)
    }

    fn reason(db: &Connection, link: i64) -> Api<Option<String>> {
        Ok(
            db.query_row("SELECT close_reason FROM links WHERE id=?", [link], |r| {
                r.get(0)
            })?,
        )
    }

    fn timer(db: &Connection, link: i64) -> Api<Option<i64>> {
        Ok(
            db.query_row("SELECT lifetime_until FROM links WHERE id=?", [link], |r| {
                r.get(0)
            })?,
        )
    }

    fn remove_timer_schema(db: &Connection) -> Api<()> {
        db.execute_batch(
            "DROP VIEW visible_links;
             DROP TRIGGER start_link_timer;
             DROP TRIGGER change_link_timer;
             DROP INDEX wh_timer;
             ALTER TABLE links DROP COLUMN lifetime_until;
             CREATE VIEW visible_links AS SELECT * FROM links;",
        )?;
        Ok(())
    }

    fn c6_lowsec(db: &Connection, first: i64) -> Api<()> {
        db.execute("UPDATE links SET a=31002238, b=30002542,code='K162',kind='capital',
            direction='unknown',max_jump_t=NULL,total_mass_t=NULL,lifetime='unknown',first_seen_at=? WHERE id=2", [first])?;
        recalculate(db, 2, None)?;
        Ok(())
    }

    fn set(db: &Connection, json: &str) -> Api<()> {
        let settings: maps::LinkSettings = serde_json::from_str(json).unwrap();
        settings.save(db, 1, 2)?;
        Ok(())
    }

    #[test]
    fn discovery_refines_by_side_and_type_and_preserves_manual_eol() -> Api<()> {
        let db = fixture()?;
        let first = now() - 20 * HOUR;
        c6_lowsec(&db, first)?;
        let read = || -> Api<maps::Link> {
            Ok(maps::read_snapshot(&db, 1, "test".into(), 1)?
                .links
                .into_iter()
                .find(|l| l.id == 2)
                .unwrap())
        };
        let early = first + DAY;
        let late = first + MAX_AGE;
        let hole = read()?;
        assert_eq!(hole.lifetime_window, Some([early, late]));
        assert!(hole.auto_lifetime);
        assert_eq!(hole.lifetime, "eol");
        assert_eq!(
            window_stage(Some(early), late, early - HOUR),
            ("eol_1h", early)
        );
        assert_eq!(
            window_stage(Some(early), late, early),
            ("possible_expiry", late)
        );
        assert_eq!(window_stage(Some(early), late, late).0, "expired");
        set(&db, r#"{"direction":"inbound"}"#)?;
        assert_eq!(read()?.lifetime_window, Some([late; 2]));
        set(&db, r#"{"direction":"outbound","code":"C140"}"#)?;
        assert_eq!(read()?.lifetime_window, Some([early; 2]));
        set(&db, r#"{"lifetime":"eol"}"#)?;
        let manual = timer(&db, 2)?;
        assert!(!read()?.auto_lifetime);
        set(&db, r#"{"code":"U319","direction":"inbound"}"#)?;
        assert_eq!(timer(&db, 2)?, manual);
        set(&db, r#"{"lifetime":"unknown"}"#)?;
        assert_eq!(read()?.lifetime_window, Some([late; 2]));
        assert_eq!(read()?.first_seen_at, first);
        Ok(())
    }

    #[test]
    fn late_identification_waits_and_an_edit_cannot_postpone_removal() -> Api<()> {
        let mut db = fixture()?;
        let t = now();
        c6_lowsec(&db, t - 26 * HOUR)?;
        set(&db, r#"{"direction":"outbound","code":"C140"}"#)?;
        let at = timer(&db, 2)?.unwrap();
        assert!(at >= t);
        recalculate(&db, 2, Some(at + 60))?;
        assert_eq!(timer(&db, 2)?, Some(at));
        let tick = Tranquility::read(&db)?.removal(at).unwrap();
        assert_eq!(sweep(&mut db, tick - 1, false)?, 0);
        assert_eq!(sweep(&mut db, tick, false)?, 1);
        Ok(())
    }

    #[test]
    fn no_tick_until_synced_and_expiry_exactly_on_tick_waits_one_more() -> Api<()> {
        let mut db = fixture()?;
        let end = now() - 30;
        db.execute("UPDATE tranquility SET started_at=NULL", [])?;
        c6_lowsec(&db, end - MAX_AGE)?;
        assert_eq!(sweep(&mut db, end + 2 * TICK, false)?, 0);
        assert_eq!(Tranquility::read(&db)?.removal(end), None);
        maps::check_link(&db, 1, 2, false)?;
        db.execute("UPDATE tranquility SET started_at=?", [end - TICK])?;
        maps::check_link(&db, 1, 2, false)?;
        assert_eq!(sweep(&mut db, end, false)?, 0);
        assert_eq!(sweep(&mut db, end + TICK - 1, false)?, 0);
        assert_eq!(sweep(&mut db, end + TICK, false)?, 1);
        assert_eq!(reason(&db, 2)?.as_deref(), Some("time"));
        Ok(())
    }

    #[test]
    fn upgrades_automatic_48h_without_touching_observations() -> Api<()> {
        let mut db = fixture()?;
        let first = now() - 20 * HOUR;
        c6_lowsec(&db, first)?;
        db.execute_batch(
            "UPDATE links SET lifetime='under_48h' WHERE id=2;
            UPDATE links SET lifetime_until=first_seen_at+172800 WHERE id=2;
            DROP TRIGGER change_link_timer;
            ALTER TABLE links DROP COLUMN earliest_end_at;",
        )?;
        let eol = timer(&db, 4)?;
        maps::migrate_link_settings(&mut db)?;
        maps::migrate_link_settings(&mut db)?;
        assert_eq!(timer(&db, 4)?, eol);
        let snap = maps::read_snapshot(&db, 1, "test".into(), 1)?;
        let hole = snap.links.iter().find(|l| l.id == 2).unwrap();
        assert_eq!(hole.lifetime_window, Some([first + DAY, first + MAX_AGE]));
        assert!(hole.auto_lifetime);
        Ok(())
    }

    #[test]
    fn countdown_includes_the_entire_last_hour_before_expired() {
        let end = 2 * MAX_AGE;
        let first = end - MAX_AGE;
        assert_eq!(deadline(first, None), end);
        assert_eq!(deadline(first, Some(end + HOUR)), end);
        assert_eq!(deadline(first, Some(end - HOUR)), end - HOUR);
        let mut previous = "expired";
        let mut next = end;
        for (duration, label) in STAGES {
            assert_eq!(stage(end, end - duration), (label, next));
            assert_eq!(stage(end, end - duration + 1).0, label);
            assert_eq!(
                stage(end, end - duration - 1).0,
                STAGES
                    .iter()
                    .find(|(d, _)| *d > duration)
                    .map_or("under_48h", |s| s.1)
            );
            assert_eq!(stage(end, next).0, previous);
            previous = label;
            next = end - duration;
        }
        assert_eq!(stage(end, end - 1).0, "eol_1h");
        assert_eq!(stage(end, end).0, "expired");
    }

    #[test]
    fn ticks_follow_tranquility_across_the_hour_and_restarts() -> Api<()> {
        let mut db = fixture()?;
        db.execute("UPDATE tranquility SET started_at=NULL", [])?;
        save_start(&mut db, "2024-01-01T11:24:00Z")?;
        let clock = Tranquility::read(&db)?;
        let midday = 12 * HOUR;
        assert_eq!(clock.removal(midday - 7 * 60), Some(midday - 6 * 60));
        assert_eq!(clock.removal(midday + 5 * 60), Some(midday + 24 * 60));
        assert_eq!(clock.removal(midday + 24 * 60), Some(midday + 54 * 60));
        assert_eq!(clock.removal(midday + 24 * 60 + 1), Some(midday + 54 * 60));
        save_start(&mut db, "2024-01-02T11:10:09Z")?;
        save_start(&mut db, "2024-01-01T11:24:00Z")?;
        assert!(save_start(&mut db, "bad time").is_err());
        let updated = Tranquility::read(&db)?;
        let snapshot = maps::read_snapshot(&db, 1, "test".into(), 1)?;
        assert_eq!(snapshot.tranquility_started_at, updated.started_at);
        assert_eq!(
            updated.removal(midday + 10 * 60 + 10),
            Some(midday + 40 * 60 + 9)
        );
        let sql: i64 = db.query_row("SELECT last_tick FROM eve_clock", [], |r| r.get(0))?;
        assert_eq!(updated.last_tick(sql), sql);
        assert!(now() - sql <= TICK);
        Ok(())
    }

    #[test]
    fn after_48_hours_link_survives_until_tick_then_closes_once() -> Api<()> {
        let mut db = fixture()?;
        let end = now() - 60;
        let tick = end + 600;
        db.execute("UPDATE tranquility SET started_at=?", [tick - 3 * TICK])?;
        db.execute(
            "UPDATE links SET first_seen_at=? WHERE id=2",
            [end - MAX_AGE],
        )?;
        let revision = |db: &Connection| {
            db.query_row("SELECT revision FROM maps WHERE id=1", [], |r| {
                r.get::<_, i64>(0)
            })
        };
        let before = revision(&db)?;
        assert_eq!(refresh_stages(&mut db, end - 5, end - 1)?, end);
        assert_eq!(revision(&db)?, before);
        refresh_stages(&mut db, end - 1, end)?;
        assert_eq!(revision(&db)?, before + 1);
        assert_eq!(refresh_stages(&mut db, end, tick - 1)?, tick);
        assert_eq!(revision(&db)?, before + 1);
        initialize(&mut db)?;
        check_mass(&db, 2, tick - 1)?;
        assert_eq!(sweep(&mut db, tick - 1, false)?, 0);
        let snap = maps::read_snapshot(&db, 1, "test".into(), 1)?;
        let hole = snap.links.iter().find(|l| l.id == 2).unwrap();
        assert_eq!(hole.lifetime, "expired");
        assert_eq!(hole.expires_at, Some(tick));
        assert_eq!(sweep(&mut db, tick, false)?, 1);
        assert_eq!(reason(&db, 2)?.as_deref(), Some("time"));
        assert_eq!(sweep(&mut db, tick + 1, false)?, 0);
        assert!(maps::check_link(&db, 1, 2, false).is_err());
        Ok(())
    }

    #[test]
    fn manual_expired_and_eol_hour_use_the_same_tick_clock() -> Api<()> {
        let mut db = fixture()?;
        let t = now();
        let tick = t + 300;
        db.execute("UPDATE tranquility SET started_at=?", [tick - TICK])?;
        db.execute("UPDATE links SET lifetime='expired' WHERE id=2", [])?;
        db.execute("UPDATE links SET lifetime='eol_1h' WHERE id=3", [])?;
        let snapshot = maps::read_snapshot(&db, 1, "test".into(), 1)?;
        for (id, label, removal) in [(2, "expired", tick), (3, "eol_1h", tick + HOUR)] {
            let hole = snapshot.links.iter().find(|l| l.id == id).unwrap();
            assert_eq!(hole.lifetime, label);
            assert_eq!(hole.expires_at, Some(removal));
        }
        assert_eq!(sweep(&mut db, tick - 1, false)?, 0);
        assert_eq!(sweep(&mut db, tick, false)?, 1);
        assert_eq!(sweep(&mut db, tick + HOUR - 1, false)?, 0);
        assert_eq!(sweep(&mut db, tick + HOUR, false)?, 1);
        Ok(())
    }

    #[test]
    fn saving_the_displayed_stage_preserves_the_timer_but_a_correction_resets_it() -> Api<()> {
        let db = fixture()?;
        let t = now();
        db.execute("UPDATE links SET lifetime='eol' WHERE id=2", [])?;
        db.execute("UPDATE links SET lifetime_until=? WHERE id=2", [t + 500])?;
        let patch = |json: &str| -> Api<()> {
            let settings: maps::LinkSettings = serde_json::from_str(json).unwrap();
            settings.save(&db, 1, 2)?;
            Ok(())
        };
        patch(r#"{"lifetime":"eol_1h","mass_state":"reduced"}"#)?;
        assert_eq!(timer(&db, 2)?, Some(t + 500));
        patch(r#"{"lifetime":"eol"}"#)?;
        assert!(timer(&db, 2)?.unwrap() >= t + 4 * HOUR);
        Ok(())
    }

    #[test]
    fn expired_timer_follows_status_not_edits_or_passages() -> Api<()> {
        let mut db = fixture()?;
        let t = now();
        let patch = |json: &str| -> Api<()> {
            let settings: maps::LinkSettings = serde_json::from_str(json).unwrap();
            settings.save(&db, 1, 2)?;
            Ok(())
        };
        patch(r#"{"lifetime":"expired"}"#)?;
        assert!(timer(&db, 2)?.unwrap() >= t);
        db.execute("UPDATE links SET lifetime_until=? WHERE id=2", [t - 180])?;
        patch(r#"{"mass_state":"reduced","lifetime":"expired"}"#)?;
        db.execute_batch(
            "UPDATE links SET signature='NEW-123',observed_at=unixepoch(),lifetime='expired' WHERE id=2;
             INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at)
             VALUES(2,'A','Test',100,1,unixepoch());",
        )?;
        check_mass(&db, 2, t)?;
        assert_eq!(timer(&db, 2)?, Some(t - 180));
        patch(r#"{"lifetime":"eol"}"#)?;
        assert!(timer(&db, 2)?.unwrap() >= t + 4 * HOUR);
        patch(r#"{"lifetime":"expired"}"#)?;
        let start = timer(&db, 2)?.unwrap();
        assert!(start >= t);
        db.execute("UPDATE tranquility SET started_at=?", [start - TICK])?;
        assert_eq!(sweep(&mut db, start + TICK - 1, false)?, 0);
        assert_eq!(sweep(&mut db, start + TICK, false)?, 1);
        assert_eq!(reason(&db, 2)?.as_deref(), Some("time"));
        assert_eq!(sweep(&mut db, start + TICK + 1, false)?, 0);
        assert_eq!(
            db.query_row("SELECT count(*) FROM passages WHERE link_id=2", [], |r| {
                r.get::<_, usize>(0)
            })?,
            1
        );
        Ok(())
    }

    #[test]
    fn expired_at_creation_is_hidden_on_deadline_and_gates_are_exempt() -> Api<()> {
        let mut db = fixture()?;
        let t = now();
        db.execute_batch(
            "UPDATE links SET lifetime='expired' WHERE id=6;
             INSERT INTO links(map_id,a,b,signature,code,kind,lifetime,mass_state,direction,observed_at,first_seen_at)
             SELECT map_id,a,b,'NEW-123','','unknown','expired','unknown','unknown',unixepoch(),unixepoch() FROM links WHERE id=2;",
        )?;
        let link = db.last_insert_rowid();
        assert!(timer(&db, link)?.unwrap() >= t);
        assert_eq!(timer(&db, 6)?, None);
        db.execute(
            "UPDATE links SET lifetime_until=? WHERE id=?",
            (t - TICK, link),
        )?;
        assert!(maps::check_link(&db, 1, link, false).is_err());
        db.execute(
            "UPDATE links SET lifetime='expired',first_seen_at=? WHERE id=1",
            [t - MAX_AGE - TICK],
        )?;
        assert_eq!(sweep(&mut db, t, false)?, 2);
        assert_eq!(reason(&db, link)?.as_deref(), Some("time"));
        assert_eq!(reason(&db, 1)?.as_deref(), Some("time"));
        assert_eq!(reason(&db, 6)?, None);
        Ok(())
    }

    #[test]
    fn migration_recovers_last_expired_edit_once_and_handles_missing_history() -> Api<()> {
        let mut db = fixture()?;
        remove_timer_schema(&db)?;
        let t = now();
        db.execute(
            "UPDATE links SET first_seen_at=?,lifetime='expired' WHERE id IN (1,2,3)",
            [t - 7200],
        )?;
        db.execute(
            "INSERT INTO map_events(map_id,at,event,target,details)
             SELECT map_id,?,'link.edit',pair,json_object('lifetime','expired') FROM event_links WHERE id IN (1,2)",
            [t-4000],
        )?;
        db.execute(
            "INSERT INTO map_events(map_id,at,event,target,details)
             SELECT map_id,?,'link.edit',pair,json_object('lifetime','expired') FROM event_links WHERE id=2",
            [t-300],
        )?;
        maps::migrate_link_settings(&mut db)?;
        maps::migrate_link_settings(&mut db)?;
        assert_eq!(timer(&db, 1)?, Some(t - 4000));
        assert_eq!(timer(&db, 2)?, Some(t - 300));
        assert!(timer(&db, 3)?.unwrap() >= t);
        initialize(&mut db)?;
        assert_eq!(reason(&db, 1)?.as_deref(), Some("time"));
        assert_eq!(reason(&db, 2)?, None);
        assert_eq!(reason(&db, 3)?, None);
        Ok(())
    }

    #[test]
    fn migrate_legacy_and_expire_only_due_holes_once() -> Api<()> {
        let mut db = fixture()?;
        remove_timer_schema(&db)?;
        let t = now();
        db.execute_batch(
            "DROP VIEW visible_links;
            DROP INDEX wh_expiry; DROP INDEX open_links_by_map;
            ALTER TABLE links DROP COLUMN first_seen_at;
            ALTER TABLE links DROP COLUMN closed_at;
            ALTER TABLE links DROP COLUMN close_reason;
            ALTER TABLE nodes DROP COLUMN last_cut_at;
            CREATE VIEW visible_links AS SELECT * FROM links;",
        )?;
        db.execute(
            "UPDATE links SET observed_at=? WHERE id IN (1,6)",
            [t - MAX_AGE - TICK],
        )?;
        db.execute(
            "UPDATE passages SET observed_at=? WHERE link_id=3",
            [t - MAX_AGE - TICK - 1],
        )?;
        maps::migrate_link_settings(&mut db)?;
        maps::migrate_link_settings(&mut db)?;
        initialize(&mut db)?;
        initialize(&mut db)?;
        assert_eq!(reason(&db, 1)?.as_deref(), Some("time"));
        assert_eq!(reason(&db, 3)?.as_deref(), Some("time"));
        assert_eq!(reason(&db, 6)?, None);
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM map_events WHERE event='link.expire'",
                [],
                |r| r.get::<_, usize>(0)
            )?,
            2
        );
        let snap = maps::read_snapshot(&db, 1, "test".into(), 1)?;
        assert_eq!(snap.links.len(), 5);
        assert_eq!(snap.nodes.len(), 8);
        assert_eq!(snap.pilots.len(), 3);
        assert!(
            snap.nodes
                .iter()
                .any(|n| n.id == 30002542 && n.last_cut_at.is_some())
        );
        db.execute(
            "UPDATE links SET first_seen_at=?,observed_at=? WHERE id=2",
            (t - MAX_AGE, t),
        )?;
        db.execute("UPDATE tranquility SET started_at=?", [t + 1 - TICK])?;
        assert_eq!(sweep(&mut db, t, false)?, 0);
        assert_eq!(sweep(&mut db, t + 1, false)?, 1);
        assert_eq!(reason(&db, 2)?.as_deref(), Some("time"));
        Ok(())
    }

    #[test]
    fn mass_collapse_archives_one_branch_and_correction_restores_only_that_batch() -> Api<()> {
        let db = fixture()?;
        db.execute_batch(
            "INSERT INTO auto_archive_on_collapse VALUES(1);
            UPDATE node_preferences SET pinned=1 WHERE system_id=31001181;
            UPDATE links SET total_mass_t=1000000 WHERE id=2;
            INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at,source)
            VALUES(2,'Pilot','Archon',1100000,0,unixepoch(),'esi');",
        )?;
        let passage = db.last_insert_rowid();
        let hidden = || -> Api<Vec<i64>> {
            Ok(db.prepare("SELECT system_id FROM map_node_deletion_items WHERE restored_at IS NULL ORDER BY system_id")?
                .query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
        };
        check_mass(&db, 2, now())?;
        check_mass(&db, 2, now())?;
        assert_eq!(hidden()?, [31001753, 31002238]);
        assert_eq!(
            db.query_row("SELECT count(*) FROM mass_deletions", [], |r| r
                .get::<_, i64>(0))?,
            1
        );
        assert!(maps::check_link(&db, 1, 2, true).is_ok());
        assert!(maps::check_link(&db, 1, 2, false).is_err());
        let fix = |mass_t, expected_mass_t, source: &str| {
            PassageCorrection {
                mass_t,
                expected_mass_t,
                expected_source: source.into(),
            }
            .save(&db, 1, 2, passage)
        };
        fix(1000000, 1100000, "esi")?;
        assert!(hidden()?.is_empty());
        assert!(maps::check_link(&db, 1, 5, false).is_ok());
        fix(1100000, 1000000, "manual")?;
        let batch = db.query_row("SELECT max(deletion_id) FROM mass_deletions", [], |r| {
            r.get(0)
        })?;
        assert_eq!(maps::restore_batch(&db, 1, batch)?.0, 2);
        assert_eq!(reason(&db, 2)?.as_deref(), Some("mass"));
        maps::archive_nodes(&db, 1, -1, &[31001753])?;
        fix(1000000, 1100000, "manual")?;
        assert_eq!(hidden()?, [31001753]);
        Ok(())
    }

    #[test]
    fn collapse_policy_respects_pins_paths_and_last_known_pilots_but_not_hubs() -> Api<()> {
        for (setup, reason, removed) in [
            ("", "mass", 2),
            ("DELETE FROM auto_archive_on_collapse", "mass", 0),
            ("", "time", 2),
            ("DELETE FROM auto_archive_on_collapse", "time", 0),
            (
                "UPDATE characters SET system_id=31001753,online=0 WHERE id=-11",
                "time",
                0,
            ),
            (
                "UPDATE node_preferences SET pinned=1 WHERE system_id=31001753",
                "mass",
                0,
            ),
            (
                "UPDATE characters SET system_id=31001753,online=1 WHERE id=-11",
                "mass",
                0,
            ),
            (
                "UPDATE characters SET system_id=31001753,online=0 WHERE id=-11",
                "mass",
                0,
            ),
            (
                "UPDATE links SET a=31001753,b=31001181 WHERE id=6",
                "mass",
                0,
            ),
            (
                "UPDATE links SET a=31001753,b=30002510 WHERE id=7",
                "mass",
                3,
            ),
            (
                "UPDATE links SET a=31001753,b=30002510 WHERE id=7;
              UPDATE node_preferences SET pinned=1 WHERE system_id=30002510",
                "mass",
                0,
            ),
            (
                "DELETE FROM tracked; UPDATE node_preferences SET pinned=0",
                "mass",
                0,
            ),
            (
                "UPDATE links SET a=31002238,b=31001181 WHERE id=2",
                "mass",
                2,
            ),
        ] {
            let db = fixture()?;
            db.execute_batch(
                "INSERT INTO auto_archive_on_collapse VALUES(1);
                UPDATE node_preferences SET pinned=1 WHERE system_id=31001181;",
            )?;
            db.execute_batch(setup)?;
            close(&db, 2, now(), reason)?;
            let n = db.query_row("SELECT count(*) FROM map_node_deletion_items", [], |r| {
                r.get::<_, i64>(0)
            })?;
            assert_eq!(n, removed, "{setup} ({reason})");
        }
        Ok(())
    }

    #[test]
    fn holes_that_expire_together_remove_the_whole_tail_as_one_batch() -> Api<()> {
        // Home 31001181 -2- 31002238 -5- 31001753. Both holes expire on one tick.
        for (setup, removed, batches) in [
            ("", 2, 1),
            (
                "UPDATE links SET id=99 WHERE id=2; UPDATE links SET id=2 WHERE id=5",
                2,
                1,
            ),
            // A pilot at the far end keeps only the part they are in.
            (
                "UPDATE characters SET system_id=31001753,online=0 WHERE id=-11",
                1,
                1,
            ),
        ] {
            let mut db = fixture()?;
            let t = now();
            db.execute_batch(
                "INSERT INTO auto_archive_on_collapse VALUES(1);
                UPDATE node_preferences SET pinned=1 WHERE system_id=31001181;",
            )?;
            db.execute(
                "UPDATE links SET first_seen_at=? WHERE id IN (2,5)",
                [t - MAX_AGE - DAY],
            )?;
            db.execute_batch(setup)?;
            assert_eq!(sweep(&mut db, t, false)?, 2);
            assert_eq!(
                db.query_row(
                    "SELECT count(*),count(DISTINCT deletion_id) FROM map_node_deletion_items",
                    [],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
                )?,
                (removed, batches),
                "{setup}"
            );
        }
        Ok(())
    }

    #[test]
    fn estimates_and_manual_passages_collapse_and_reopen_until_expiry() -> Api<()> {
        let db = fixture()?;
        let time = now();
        db.execute_batch("UPDATE links SET total_mass_t=1000000 WHERE id=2;
          INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at,source)
          VALUES(2,'A','Test',100000,1,unixepoch(),'manual'),(2,'B','Test',1000000,0,unixepoch(),'esi');")?;
        let id = db.last_insert_rowid();
        check_mass(&db, 2, time)?;
        assert_eq!(reason(&db, 2)?.as_deref(), Some("mass"));
        assert!(maps::check_link(&db, 1, 2, false).is_err());
        assert!(maps::check_link(&db, 1, 2, true).is_ok());
        let fix = |mass_t, expected_mass_t, source: &str| {
            PassageCorrection {
                mass_t,
                expected_mass_t,
                expected_source: source.into(),
            }
            .save(&db, 1, 2, id)
        };
        fix(999999, 1000000, "esi")?;
        assert_eq!(reason(&db, 2)?, None);
        fix(1000000, 999999, "manual")?;
        assert_eq!(reason(&db, 2)?.as_deref(), Some("mass"));
        db.execute(
            "UPDATE links SET first_seen_at=? WHERE id=2",
            [time - MAX_AGE - TICK],
        )?;
        fix(1000, 1000000, "manual")?;
        assert_eq!(reason(&db, 2)?.as_deref(), Some("mass"));
        let count: i64 =
            db.query_row("SELECT count(*) FROM passages WHERE link_id=2", [], |r| {
                r.get(0)
            })?;
        assert_eq!(count, 2);
        Ok(())
    }

    #[test]
    fn regeneration_is_capped_and_stops_at_first_collapse() -> Api<()> {
        let db = fixture()?;
        db.execute_batch(
            "UPDATE links SET code='C008',total_mass_t=NULL WHERE id=2;
            INSERT INTO passages(link_id,character_name,ship,mass_t,outbound,observed_at)
              VALUES(2,'A','Test',3200000,1,100),(2,'B','Test',100000,0,3700);",
        )?;
        check_mass(&db, 2, now())?;
        assert_eq!(reason(&db, 2)?, None);
        db.execute("UPDATE passages SET observed_at=100 WHERE link_id=2", [])?;
        check_mass(&db, 2, now())?;
        assert_eq!(reason(&db, 2)?.as_deref(), Some("mass"));
        Ok(())
    }

    #[test]
    fn expired_holes_are_invisible_before_the_sweep_even_after_restoring_nodes() -> Api<()> {
        let db = fixture()?;
        db.execute(
            "UPDATE links SET first_seen_at=? WHERE id IN (2,6)",
            [now() - MAX_AGE - TICK],
        )?;
        db.execute_batch(
            "INSERT INTO map_node_deletions(id,map_id,deleted_at) VALUES(1,1,unixepoch());
            INSERT INTO map_node_deletion_items(deletion_id,map_id,system_id,ordinal)
            VALUES(1,1,31002238,3);
            UPDATE map_node_deletion_items SET restored_at=unixepoch() WHERE deletion_id=1;",
        )?;
        let snap = maps::read_snapshot(&db, 1, "test".into(), 1)?;
        assert!(!snap.links.iter().any(|l| l.id == 2));
        assert!(snap.links.iter().any(|l| l.id == 6));
        assert!(maps::check_link(&db, 1, 2, false).is_err());
        Ok(())
    }

    #[test]
    fn correction_cannot_resurrect_a_replaced_hole() -> Api<()> {
        let db = fixture()?;
        db.execute_batch("UPDATE links SET total_mass_t=100 WHERE id=3;")?;
        check_mass(&db, 3, now())?;
        db.execute_batch("INSERT INTO links(map_id,a,b,signature,code,kind,lifetime,mass_state,direction,observed_at,first_seen_at)
            SELECT map_id,b,a,'XYZ-123','','unknown','unknown','unknown','unknown',unixepoch(),unixepoch() FROM links WHERE id=3;
            UPDATE passages SET mass_t=1 WHERE link_id=3;")?;
        check_mass(&db, 3, now())?;
        assert_eq!(reason(&db, 3)?.as_deref(), Some("mass"));
        Ok(())
    }
}
