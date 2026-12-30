use super::{pinned_ids, rows};
use crate::{Api, Error};
use rusqlite::Connection;
use std::collections::{HashMap, HashSet, VecDeque};

type Graph = HashMap<i64, Vec<i64>>;

pub(super) fn read(db: &Connection, map: i64) -> rusqlite::Result<Graph> {
    let mut result = Graph::new();
    let mut stmt = db.prepare_cached(
        "SELECT system_id, origin_id FROM node_origins WHERE map_id=? ORDER BY system_id,origin_id",
    )?;
    let mut records = stmt.query([map])?;
    while let Some(row) = records.next()? {
        result.entry(row.get(0)?).or_default().push(row.get(1)?);
    }
    Ok(result)
}

fn adjacent(db: &Connection, map: i64) -> rusqlite::Result<Graph> {
    let mut graph = Graph::new();
    let mut stmt =
        db.prepare_cached("SELECT a,b FROM visible_links WHERE map_id=? AND lifetime<>'closed'")?;
    let mut links = stmt.query([map])?;
    while let Some(link) = links.next()? {
        let (a, b) = (link.get(0)?, link.get(1)?);
        graph.entry(a).or_default().push(b);
        graph.entry(b).or_default().push(a);
    }
    Ok(graph)
}

// Propagate one hop at a time. Equidistant sources share a junction, but a
// new shortcut must never reassign systems that already have an origin.
fn fill(db: &Connection, map: i64, graph: &Graph) -> rusqlite::Result<()> {
    let mut known = read(db, map)?;
    let mut frontier: Vec<_> = known.keys().copied().collect();
    let mut insert = db.prepare_cached("INSERT INTO node_origins VALUES(?,?,?)")?;
    while !frontier.is_empty() {
        let mut layer = HashMap::<i64, HashSet<i64>>::new();
        for id in frontier.drain(..) {
            for &next in graph.get(&id).into_iter().flatten() {
                if !known.contains_key(&next) {
                    layer.entry(next).or_default().extend(&known[&id]);
                }
            }
        }
        for (id, roots) in layer {
            for root in &roots {
                insert.execute((map, id, root))?;
            }
            known.insert(id, roots.into_iter().collect());
            frontier.push(id);
        }
    }
    Ok(())
}

pub(crate) fn initialize(db: &mut Connection) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    // Only legacy pins lack a self-reference. Never recompute after a cut.
    let maps = tx.prepare(
        "SELECT DISTINCT p.map_id FROM node_preferences p WHERE pinned=1 AND NOT EXISTS
         (SELECT 1 FROM node_origins o WHERE o.map_id=p.map_id AND o.system_id=p.system_id AND o.origin_id=p.system_id)"
    )?.query_map([], |row| row.get::<_,i64>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    for map in maps {
        tx.execute(
            "INSERT OR IGNORE INTO node_origins SELECT map_id,system_id,system_id
            FROM node_preferences WHERE map_id=? AND pinned=1",
            [map],
        )?;
        fill(&tx, map, &adjacent(&tx, map)?)?;
    }
    tx.commit()
}

pub(super) fn inherit(db: &Connection, map: i64, a: i64, b: i64) -> rusqlite::Result<()> {
    let needs_origin: bool = db.query_row(
        "SELECT count(DISTINCT system_id)=1 FROM node_origins WHERE map_id=? AND system_id IN (?,?)",
        (map,a,b), |r| r.get(0))?;
    if needs_origin {
        fill(db, map, &adjacent(db, map)?)?;
    }
    Ok(())
}

// Two scouts can discover the same exit independently. Only the arrival
// system is shared. Connecting existing cards by hand has no such direction.
pub(super) fn arrival(db: &Connection, map: i64, from: i64, to: i64) -> rusqlite::Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO node_origins(map_id,system_id,origin_id)
         SELECT ?1,?3,origin_id FROM node_origins WHERE map_id=?1 AND system_id=?2
         AND NOT EXISTS (SELECT 1 FROM node_preferences WHERE map_id=?1 AND system_id=?3 AND pinned=1)
         AND NOT EXISTS (SELECT 1 FROM node_origins a JOIN node_origins b USING(map_id,origin_id)
             WHERE a.map_id=?1 AND a.system_id=?2 AND b.system_id=?3)",
        (map,from,to),
    )?;
    Ok(())
}

pub(super) fn set(db: &Connection, map: i64, id: i64, roots: &[i64]) -> Api<()> {
    let pins = pinned_ids(db, map)?;
    if roots.is_empty()
        || roots.iter().any(|root| !pins.contains(root))
        || (pins.contains(&id) && !roots.contains(&id))
    {
        return Err(Error::BAD);
    }
    db.execute(
        "DELETE FROM node_origins WHERE map_id=? AND system_id=?",
        (map, id),
    )?;
    for root in roots {
        db.execute(
            "INSERT OR IGNORE INTO node_origins VALUES(?,?,?)",
            (map, id, root),
        )?;
    }
    Ok(())
}

// Move systems from any chains to a single one. Pinned systems start chains of
// their own, so they stay where they are. Returns the number of moved systems.
pub(super) fn reassign(db: &Connection, map: i64, systems: &[i64], root: i64) -> Api<usize> {
    let pins = pinned_ids(db, map)?;
    if systems.is_empty() || !pins.contains(&root) {
        return Err(Error::BAD);
    }
    let visible: HashSet<i64> = rows(
        db,
        "SELECT system_id FROM visible_nodes WHERE map_id=?",
        map,
        |r| r.get(0),
    )?
    .into_iter()
    .collect();
    let systems: HashSet<i64> = systems.iter().copied().collect();
    if !systems.is_subset(&visible) {
        return Err(Error::NOT_FOUND);
    }
    let mut moved = 0;
    for id in systems {
        if !pins.contains(&id) {
            set(db, map, id, &[root])?;
            moved += 1;
        }
    }
    Ok(moved)
}

pub(super) fn pin_changed(
    db: &Connection,
    map: i64,
    id: i64,
    pinned: bool,
    split: Option<bool>,
) -> Api<()> {
    let graph = adjacent(db, map)?;
    if !pinned {
        db.execute(
            "DELETE FROM chain_access WHERE map_id=? AND origin_id=?",
            (map, id),
        )?;
        db.execute(
            "DELETE FROM node_origins WHERE map_id=? AND origin_id=?",
            (map, id),
        )?;
    } else {
        // Follow only outward steps from the new pin. A cross-link at the
        // same depth or a path back to another pin ends the branch.
        let mut distance = HashMap::new();
        let mut queue = VecDeque::new();
        for pin in pinned_ids(db, map)? {
            if pin != id {
                distance.insert(pin, 0);
                queue.push_back(pin);
            }
        }
        while let Some(current) = queue.pop_front() {
            let depth = distance[&current] + 1;
            for &next in graph.get(&current).into_iter().flatten() {
                distance.entry(next).or_insert_with(|| {
                    queue.push_back(next);
                    depth
                });
            }
        }
        // No path leads from here to another pin: the branch has been cut off.
        // All of it follows the new pin instead of the chain it came from.
        let cut_off = !distance.contains_key(&id);
        let split = split.unwrap_or(cut_off);
        queue.push_back(id);
        let mut seen = HashSet::from([id]);
        while let Some(current) = queue.pop_front() {
            if split {
                db.execute(
                    "DELETE FROM node_origins WHERE map_id=? AND system_id=?",
                    (map, current),
                )?;
            }
            db.execute(
                "INSERT OR IGNORE INTO node_origins VALUES(?,?,?)",
                (map, current, id),
            )?;
            for &next in graph.get(&current).into_iter().flatten() {
                let outward = cut_off || distance.get(&next) > distance.get(&current);
                if outward && seen.insert(next) {
                    queue.push_back(next);
                }
            }
        }
    }
    fill(db, map, &graph)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::maps::{NodeEdit, Role, seed_demo};

    fn demo() -> Api<Connection> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("../schema.sql"))?;
        seed_demo(&mut db)?;
        Ok(db)
    }

    #[test]
    fn legacy_junctions_inherit_both_origins_and_keep_them_across_cuts() -> Api<()> {
        let mut db = demo()?;
        db.execute(
            "UPDATE node_preferences SET pinned=1 WHERE system_id IN (31000488,31002238)",
            [],
        )?;
        initialize(&mut db)?;
        let before = read(&db, 1)?;
        assert_eq!(before[&31001181], [31000488, 31002238]);
        assert_eq!(before[&30002542], [31000488, 31002238]);
        assert_eq!(before[&31002487], [31000488]);
        db.execute("DELETE FROM links WHERE b=31000488", [])?;
        initialize(&mut db)?;
        assert_eq!(read(&db, 1)?, before);
        Ok(())
    }

    #[test]
    fn scouts_share_the_arrival_but_not_its_neighbors_or_another_pin() -> Api<()> {
        let db = demo()?;
        for id in [31001181, 31002238] {
            NodeEdit {
                pinned: Some(true),
                split_branch: Some(true),
                ..Default::default()
            }
            .save_fields(&db, 1, id)?;
        }
        arrival(&db, 1, 31002238, 31000488)?;
        arrival(&db, 1, 31000488, 31001181)?;
        arrival(&db, 1, 31000488, 31002487)?;
        let origins = read(&db, 1)?;
        assert_eq!(origins[&31000488], [31001181, 31002238]);
        assert_eq!(origins[&31002487], [31001181]);
        assert_eq!(origins[&31001181], [31001181]);
        Ok(())
    }

    #[test]
    fn pinning_a_cut_off_branch_moves_all_of_it_to_the_new_chain() -> Api<()> {
        let db = demo()?;
        let pin = |id, split_branch| {
            NodeEdit {
                pinned: Some(true),
                split_branch,
                ..Default::default()
            }
            .save_fields(&db, 1, id)
        };
        pin(31001181, None)?;
        assert_eq!(read(&db, 1)?[&31002487], [31001181]);
        db.execute(
            "DELETE FROM links WHERE 31000488 IN (a,b) AND 31002487 NOT IN (a,b)",
            [],
        )?;
        let before = read(&db, 1)?;
        let branch = [31000488, 31002487];
        pin(31000488, None)?;
        let after = read(&db, 1)?;
        for (id, roots) in &after {
            if branch.contains(id) {
                assert_eq!(roots, &[31000488]);
            } else {
                assert_eq!(roots, &before[id]);
            }
        }
        Ok(())
    }

    #[test]
    fn several_systems_move_to_one_chain_but_pins_stay() -> Api<()> {
        let db = demo()?;
        for id in [31001181, 31000488] {
            NodeEdit {
                pinned: Some(true),
                ..Default::default()
            }
            .save_fields(&db, 1, id)?;
        }
        let systems = [31002487, 31002238, 31001181, 31002238];
        assert_eq!(reassign(&db, 1, &systems, 31000488)?, 2);
        let origins = read(&db, 1)?;
        assert_eq!(origins[&31002487], [31000488]);
        assert_eq!(origins[&31002238], [31000488]);
        assert_eq!(origins[&31001181], [31001181]);
        assert!(reassign(&db, 1, &[], 31000488).is_err());
        assert!(reassign(&db, 1, &[31002238], 31002487).is_err());
        assert!(reassign(&db, 1, &[31002238, 1], 31000488).is_err());
        Ok(())
    }

    #[test]
    fn pin_split_inheritance_and_admin_corrections_are_map_local() -> Api<()> {
        let db = demo()?;
        let pin = |id, pinned, split_branch| {
            NodeEdit {
                pinned: Some(pinned),
                split_branch,
                ..Default::default()
            }
            .save_fields(&db, 1, id)
        };
        pin(31001181, true, None)?;
        pin(31000488, true, Some(false))?;
        assert_eq!(read(&db, 1)?[&31002487], [31000488, 31001181]);
        pin(31000488, false, None)?;
        pin(31000488, true, Some(true))?;
        assert_eq!(read(&db, 1)?[&31002487], [31000488]);
        assert_eq!(read(&db, 1)?[&31001181], [31001181]);
        assert!(set(&db, 1, 31000488, &[31001181]).is_err());
        assert!(set(&db, 1, 31002487, &[30002542]).is_err());
        assert!(set(&db, 2, 31002487, &[31000488]).is_err());
        let edit = NodeEdit {
            origins: Some(vec![31000488, 31001181]),
            ..Default::default()
        };
        assert!(edit.required_role() == Role::Admin);
        edit.save_fields(&db, 1, 31000488)?;
        db.execute("DELETE FROM node_origins WHERE system_id=31002487", [])?;
        inherit(&db, 1, 31000488, 31002487)?;
        assert_eq!(read(&db, 1)?[&31002487], [31000488, 31001181]);
        pin(31000488, false, None)?;
        assert_eq!(read(&db, 1)?[&31002487], [31001181]);
        Ok(())
    }
}
