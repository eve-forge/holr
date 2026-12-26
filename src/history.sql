-- Immutable snapshots. Deliberately no FK to links, nodes or pilots.
CREATE TABLE map_events (
    id INTEGER PRIMARY KEY,
    map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    actor_id INTEGER,
    actor TEXT,
    event TEXT NOT NULL,
    target TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '{}',
    pilot TEXT,
    signature_added INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX events_recent ON map_events(map_id,id DESC);
CREATE INDEX events_activity ON map_events(map_id,at)
    WHERE event IN ('passage.add','link.add','node.add') OR signature_added>0;

-- An old manual passage identifies the pilot, not the user who recorded it.
INSERT INTO map_events(map_id,at,actor_id,actor,event,target,details,pilot)
SELECT l.map_id,p.observed_at,
    CASE WHEN p.source='esi' THEN (SELECT c.id FROM tracked t JOIN characters c ON c.id=t.character_id
        WHERE t.map_id=l.map_id AND c.name=p.character_name COLLATE NOCASE LIMIT 1) END,
    CASE WHEN p.source='esi' THEN p.character_name END,
    'passage.add',CASE WHEN p.outbound THEN a.name||' → '||b.name ELSE b.name||' → '||a.name END,
    json_object('ship',p.ship,'mass',p.mass_t,'source',p.source),p.character_name
FROM passages p JOIN links l ON l.id=p.link_id
JOIN nodes a ON a.map_id=l.map_id AND a.system_id=l.a
JOIN nodes b ON b.map_id=l.map_id AND b.system_id=l.b
UNION ALL
SELECT d.map_id,d.deleted_at,d.deleted_by,u.name,'node.remove',n.name,'{}',NULL
FROM map_node_deletions d JOIN map_node_deletion_items i ON i.deletion_id=d.id
JOIN nodes n ON n.map_id=d.map_id AND n.system_id=i.system_id
LEFT JOIN users u ON u.id=d.deleted_by
UNION ALL
SELECT i.map_id,i.restored_at,NULL,NULL,'node.restore',n.name,'{}',NULL
FROM map_node_deletion_items i JOIN nodes n USING(map_id,system_id)
WHERE i.restored_at IS NOT NULL
ORDER BY 2;
