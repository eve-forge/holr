use super::{Role, Snapshot, TRADE_HUBS, access};
use crate::{Api, Error};
use rusqlite::Connection;
use std::collections::{HashMap, HashSet};

// Compute the effective rights again under the transaction that performs a
// write. A snapshot and its edit flags are never authorization credentials.
#[derive(Default)]
pub(crate) struct Scope {
    roots: Option<HashMap<i64, bool>>,
    systems: HashMap<i64, bool>,
    links: HashMap<i64, bool>,
}

impl Scope {
    pub(crate) fn load(db: &Connection, map: i64, user: i64) -> Api<Self> {
        let role = access(db, map, user, Role::Guest)?;
        if role != Role::Guest {
            return Ok(Self::default());
        }
        let roots = db
            .prepare_cached(
                "SELECT origin_id,permission='edit' FROM guest_chains WHERE map_id=? AND user_id=?",
            )?
            .query_map((map, user), |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let systems = db
            .prepare_cached(
                "SELECT g.system_id,g.editable FROM guest_systems g
             JOIN visible_nodes n USING(map_id,system_id) WHERE g.map_id=? AND g.user_id=?",
            )?
            .query_map((map, user), |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let links=db.prepare_cached("SELECT g.id,g.editable FROM guest_links g
            JOIN visible_links l USING(map_id,id) WHERE g.map_id=? AND g.user_id=? AND l.lifetime<>'closed'")?
            .query_map((map,user),|r|Ok((r.get(0)?,r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        Ok(Self {
            roots: Some(roots),
            systems,
            links,
        })
    }

    pub(super) fn restricted(&self) -> bool {
        self.roots.is_some()
    }

    pub(super) fn sees(&self, id: i64) -> bool {
        !self.restricted() || self.systems.contains_key(&id)
    }

    pub(super) fn editable(&self, id: i64) -> bool {
        !self.restricted() || self.systems.get(&id) == Some(&true)
    }

    pub(crate) fn node(&self, id: i64, write: bool) -> Api<()> {
        if !self.sees(id) {
            return Err(Error::NOT_FOUND);
        }
        if write && !self.editable(id) {
            return Err(Error::FORBIDDEN);
        }
        Ok(())
    }

    pub(super) fn sees_link(&self, id: i64) -> bool {
        !self.restricted() || self.links.contains_key(&id)
    }

    pub(super) fn link(&self, id: i64, write: bool) -> Api<()> {
        if !self.restricted() {
            return Ok(());
        }
        let editable = self.links.get(&id).ok_or(Error::NOT_FOUND)?;
        if write && !editable {
            return Err(Error::FORBIDDEN);
        }
        Ok(())
    }

    pub(super) fn routes(&self, targets: &mut Vec<i64>) {
        targets.retain(|id| self.sees(*id) || TRADE_HUBS.contains(id));
    }

    // Removing a shared system also removes every incident connection.
    // Require all its origins and neighbors to be editable.
    fn removable(&self, db: &Connection, map: i64) -> Api<HashSet<i64>> {
        let mut allowed: HashSet<_> = self
            .systems
            .iter()
            .filter_map(|(&id, &write)| write.then_some(id))
            .collect();
        let Some(roots) = &self.roots else {
            return Ok(allowed);
        };
        let mut origins =
            db.prepare_cached("SELECT system_id,origin_id FROM node_origins WHERE map_id=?")?;
        let mut rows = origins.query([map])?;
        while let Some(row) = rows.next()? {
            if roots.get(&row.get::<_, i64>(1)?) != Some(&true) {
                allowed.remove(&row.get::<_, i64>(0)?);
            }
        }
        let mut edges = db.prepare_cached(
            "SELECT a,b FROM visible_links WHERE map_id=? AND lifetime<>'closed'",
        )?;
        let mut rows = edges.query([map])?;
        while let Some(row) = rows.next()? {
            let (a, b) = (row.get(0)?, row.get(1)?);
            if !self.editable(a) {
                allowed.remove(&b);
            }
            if !self.editable(b) {
                allowed.remove(&a);
            }
        }
        Ok(allowed)
    }

    pub(super) fn delete(&self, db: &Connection, map: i64, ids: &[i64]) -> Api<()> {
        if !self.restricted() {
            return Ok(());
        }
        let allowed = self.removable(db, map)?;
        for id in ids {
            self.node(*id, true)?;
            if !allowed.contains(id) {
                return Err(Error::FORBIDDEN);
            }
        }
        Ok(())
    }

    // An editor can extend a visible branch to a new system. Never restore
    // an archived system or attach to a private one via ensure_target.
    pub(super) fn connect(
        &self,
        db: &Connection,
        map: i64,
        a: i64,
        b: i64,
        create: bool,
    ) -> Api<Vec<i64>> {
        if !self.restricted() {
            return Ok(vec![]);
        }
        self.node(a, true)?;
        let roots = self.roots.as_ref().unwrap();
        if self.sees(b) || !create {
            self.node(b, true)?;
            let common=db.prepare_cached("SELECT x.origin_id FROM node_origins x JOIN node_origins y USING(map_id,origin_id)
                WHERE x.map_id=? AND x.system_id=? AND y.system_id=?")?
                .query_map((map,a,b),|r|r.get(0))?.collect::<rusqlite::Result<Vec<i64>>>()?;
            if !common.is_empty() && !common.iter().any(|id| roots.get(id) == Some(&true)) {
                return Err(Error::FORBIDDEN);
            }
            return Ok(vec![]);
        }
        if db.query_row(
            "SELECT EXISTS(SELECT 1 FROM nodes WHERE map_id=? AND system_id=?)",
            (map, b),
            |r| r.get::<_, bool>(0),
        )? {
            return Err(Error::NOT_FOUND);
        }
        let mut inherited = db
            .prepare_cached("SELECT origin_id FROM node_origins WHERE map_id=? AND system_id=?")?
            .query_map((map, a), |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()?;
        inherited.retain(|id| roots.get(id) == Some(&true));
        if inherited.is_empty() {
            return Err(Error::FORBIDDEN);
        }
        Ok(inherited)
    }

    pub(super) fn filter(&self, db: &Connection, snapshot: &mut Snapshot) -> Api<()> {
        let Some(roots) = &self.roots else {
            return Ok(());
        };
        let removable = self.removable(db, snapshot.id)?;
        snapshot.nodes.retain_mut(|node| {
            if !self.sees(node.id) {
                return false;
            }
            node.origins.retain(|root| roots.contains_key(root));
            node.editable = Some(self.editable(node.id));
            node.removable = Some(!node.pinned && removable.contains(&node.id));
            node.pinned &= roots.contains_key(&node.id);
            node.locked = node.pinned;
            true
        });
        snapshot.chain_order.retain(|id| roots.contains_key(id));
        self.routes(&mut snapshot.common_routes);
        snapshot.links.retain_mut(|link| {
            link.editable = self.links.get(&link.id).copied();
            link.editable.is_some()
        });
        snapshot
            .pilots
            .retain(|pilot| pilot.system_id.is_some_and(|id| self.sees(id)));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::maps::{self, NodeEdit};

    fn demo() -> Api<Connection> {
        let mut db = Connection::open_in_memory()?;
        crate::access::install_schema(&mut db)?;
        maps::seed_demo(&mut db)?;
        for id in [31001181, 31002238, 30002542] {
            NodeEdit {
                pinned: Some(true),
                split_branch: Some(true),
                ..Default::default()
            }
            .save_fields(&db, 1, id)?;
        }
        db.execute_batch("INSERT INTO users(id,name) VALUES(42,'Guest');
            INSERT INTO members VALUES(1,42,'guest');
            INSERT INTO chain_access VALUES(1,'character',42,31001181,'view'),(1,'character',42,31002238,'edit');
            INSERT INTO node_origins VALUES(1,31000488,31002238);")?;
        Ok(db)
    }

    #[test]
    fn tracked_guest_can_only_extend_editable_origins() -> Api<()> {
        let mut db = demo()?;
        db.execute(
            "UPDATE tracked SET shared_by=42 WHERE map_id=1 AND character_id=-13",
            [],
        )?;
        let tx = db.transaction()?;
        let system = |id| crate::eve::System {
            id,
            name: format!("J{id}"),
            class: "C3".into(),
            security: -1.0,
        };
        let jump = |from, to| {
            maps::discover_tracked_jump(&tx, -13, &system(from), &system(to), false, crate::now())
        };
        assert!(!jump(31001181, 31000001)?);
        assert!(!jump(31000488, 30002542)?);
        assert!(!jump(31000001, 31000002)?);
        assert!(jump(31000488, 31000001)?);
        assert_eq!(maps::origins::read(&tx, 1)?[&31000001], [31002238]);
        tx.execute("DELETE FROM chain_access WHERE target=42", [])?;
        assert!(!jump(31000001, 31000002)?);
        Ok(())
    }

    #[test]
    fn snapshot_and_writes_agree_for_shared_hidden_and_detached_systems() -> Api<()> {
        let db = demo()?;
        let guest = Scope::load(&db, 1, 42)?;
        let mut snapshot = maps::read_snapshot(&db, 1, "Map".into(), 1)?;
        guest.filter(&db, &mut snapshot)?;
        assert_eq!(snapshot.pilots.len(), 1);
        assert!(
            snapshot
                .nodes
                .iter()
                .all(|n| !n.origins.contains(&30002542))
        );
        assert!(!snapshot.common_routes.contains(&30002542));
        assert!(!snapshot.chain_order.contains(&30002542));
        assert!(
            snapshot
                .links
                .iter()
                .all(|l| l.a != 30002542 && l.b != 30002542)
        );
        assert!(guest.node(30002542, false).is_err());
        assert!(guest.node(31001181, true).is_err());
        guest.node(31000488, true)?;
        assert!(guest.delete(&db, 1, &[31000488]).is_err());
        assert!(guest.link(1, true).is_err());
        guest.link(5, true)?;
        assert!(guest.link(3, false).is_err());
        assert_eq!(guest.connect(&db, 1, 31000488, 31000001, true)?, [31002238]);
        assert!(guest.connect(&db, 1, 31000488, 30002542, true).is_err());
        db.execute("DELETE FROM links WHERE id=5", [])?;
        Scope::load(&db, 1, 42)?.node(31001753, true)?;
        NodeEdit {
            pinned: Some(false),
            ..Default::default()
        }
        .save_fields(&db, 1, 31002238)?;
        NodeEdit {
            pinned: Some(true),
            split_branch: Some(true),
            ..Default::default()
        }
        .save_fields(&db, 1, 31002238)?;
        assert!(!Scope::load(&db, 1, 42)?.sees(31002238));
        Ok(())
    }

    #[test]
    fn hidden_common_origin_does_not_expose_a_link_between_visible_nodes() -> Api<()> {
        let db = demo()?;
        db.execute_batch(
            "INSERT INTO node_origins VALUES(1,31001181,30002542),(1,31002238,30002542);
            UPDATE chain_access SET permission='edit';",
        )?;
        let guest = Scope::load(&db, 1, 42)?;
        guest.node(31001181, true)?;
        guest.node(31002238, true)?;
        assert!(!guest.sees_link(2));
        assert!(guest.connect(&db, 1, 31001181, 31002238, false).is_err());
        db.execute(
            "INSERT INTO chain_access VALUES(1,'character',42,30002542,'view')",
            [],
        )?;
        let guest = Scope::load(&db, 1, 42)?;
        guest.link(2, false)?;
        assert!(guest.link(2, true).is_err());
        Ok(())
    }
}
