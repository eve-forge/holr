-- Map-private notes for systems that may not have been discovered in HOLR yet.
CREATE TABLE IF NOT EXISTS system_defaults (
    map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    system_id INTEGER NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'none' CHECK (status IN ('none','home','safe','looking','caution','target','danger')),
    label TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (map_id, system_id)
);

-- Only seed the first discovery. Clearing a note or restoring an archived node
-- must never reapply imported values over an edit made in HOLR.
CREATE TRIGGER IF NOT EXISTS seed_system_defaults AFTER INSERT ON nodes
WHEN EXISTS (SELECT 1 FROM system_defaults WHERE map_id=NEW.map_id AND system_id=NEW.system_id)
BEGIN
    UPDATE nodes SET (label,description)=(
        SELECT COALESCE(NULLIF(NEW.label,''),label), COALESCE(NULLIF(NEW.description,''),description)
        FROM system_defaults WHERE map_id=NEW.map_id AND system_id=NEW.system_id
    ) WHERE map_id=NEW.map_id AND system_id=NEW.system_id;
    INSERT INTO node_preferences(map_id,system_id,status)
        SELECT map_id,system_id,status FROM system_defaults
        WHERE map_id=NEW.map_id AND system_id=NEW.system_id AND status<>'none';
END;
