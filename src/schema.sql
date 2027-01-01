PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
-- Transactional schema

CREATE TABLE IF NOT EXISTS npc_hours (
    ended INTEGER PRIMARY KEY,
    counts TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    owner_hash TEXT
);
CREATE TABLE IF NOT EXISTS user_languages (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    language TEXT NOT NULL CHECK (language IN ('ru', 'en'))
);
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS maps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES users(id),
    revision INTEGER NOT NULL DEFAULT 1,
    next_ordinal INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS members (
    map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    role TEXT NOT NULL CHECK (role IN ('admin','viewer','guest')),
    PRIMARY KEY (map_id, user_id)
);
CREATE INDEX IF NOT EXISTS user_memberships ON members(user_id, map_id);
-- Store exceptions so newly pinned systems still appear by default.
CREATE TABLE IF NOT EXISTS route_overrides (
    map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    system_id INTEGER NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
    PRIMARY KEY (map_id, system_id)
);
CREATE TABLE IF NOT EXISTS nodes (
    map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    system_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    security REAL NOT NULL,
    class TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    custom_label TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    last_cut_at INTEGER,
    PRIMARY KEY (map_id, system_id),
    UNIQUE (map_id, ordinal)
);
-- Discovery belongs to the map, independently of live wormholes and layout.
CREATE TABLE IF NOT EXISTS node_origins (
    map_id INTEGER NOT NULL,
    system_id INTEGER NOT NULL,
    origin_id INTEGER NOT NULL,
    PRIMARY KEY (map_id, system_id, origin_id),
    FOREIGN KEY (map_id, system_id) REFERENCES nodes(map_id, system_id) ON DELETE CASCADE,
    FOREIGN KEY (map_id, origin_id) REFERENCES nodes(map_id, system_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS system_signatures (
    map_id INTEGER NOT NULL,
    system_id INTEGER NOT NULL,
    signature TEXT NOT NULL CHECK (signature GLOB '[A-Z][A-Z][A-Z]-[0-9][0-9][0-9]'),
    added_at INTEGER NOT NULL,
    kind TEXT,
    latest_batch INTEGER NOT NULL DEFAULT 1 CHECK (latest_batch IN (0,1)),
    PRIMARY KEY (map_id, system_id, signature),
    FOREIGN KEY (map_id, system_id) REFERENCES nodes(map_id, system_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS signature_deletions (
    map_id INTEGER NOT NULL,
    system_id INTEGER NOT NULL,
    signature TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    kind TEXT,
    latest_batch INTEGER NOT NULL,
    deleted_by INTEGER NOT NULL,
    batch INTEGER NOT NULL,
    expires_at REAL NOT NULL,
    PRIMARY KEY (map_id, system_id, signature),
    FOREIGN KEY (map_id, system_id) REFERENCES nodes(map_id, system_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS signature_deletions_expiry ON signature_deletions(expires_at);
CREATE TABLE IF NOT EXISTS links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id INTEGER NOT NULL,
    a INTEGER NOT NULL,
    b INTEGER NOT NULL,
    signature TEXT NOT NULL,
    code TEXT NOT NULL,
    kind TEXT NOT NULL,
    lifetime TEXT NOT NULL,
    mass_state TEXT NOT NULL,
    total_mass_t INTEGER,
    max_jump_t INTEGER,
    direction TEXT NOT NULL,
    observed_at INTEGER NOT NULL,
    first_seen_at INTEGER,
    lifetime_until INTEGER,
    earliest_end_at INTEGER,
    closed_at INTEGER,
    close_reason TEXT,
    save_mass INTEGER NOT NULL DEFAULT 0 CHECK (save_mass IN (0,1)),
    size_cleared INTEGER NOT NULL DEFAULT 0 CHECK (size_cleared IN (0,1)),
    CHECK (a <> b),
    UNIQUE (map_id, id),
    FOREIGN KEY (map_id, a) REFERENCES nodes(map_id, system_id) ON DELETE CASCADE,
    FOREIGN KEY (map_id, b) REFERENCES nodes(map_id, system_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS node_preferences (
    map_id INTEGER NOT NULL,
    system_id INTEGER NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
    status TEXT NOT NULL DEFAULT 'none' CHECK (status IN ('none','home','safe','looking','caution','target','danger')),
    rally INTEGER NOT NULL DEFAULT 0 CHECK (rally IN (0,1)),
    PRIMARY KEY (map_id, system_id),
    FOREIGN KEY (map_id, system_id) REFERENCES nodes(map_id, system_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS map_links ON links(map_id);
CREATE TABLE IF NOT EXISTS chain_positions (
    map_id INTEGER NOT NULL,
    system_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (map_id, system_id),
    UNIQUE (map_id, position),
    FOREIGN KEY (map_id, system_id) REFERENCES nodes(map_id, system_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS link_endpoints ON links(map_id, a, b);
CREATE TABLE IF NOT EXISTS passages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    link_id INTEGER NOT NULL REFERENCES links(id) ON DELETE CASCADE,
    character_name TEXT NOT NULL,
    ship TEXT NOT NULL,
    mass_t INTEGER NOT NULL CHECK (mass_t > 0),
    outbound INTEGER NOT NULL,
    observed_at INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','esi')),
    configured_mass INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS link_passages ON passages(link_id, id);
-- What pilots saw in the game. passage_id is the last recorded jump at that
-- moment (0 if none), so correcting an earlier jump also moves the observation.
CREATE TABLE IF NOT EXISTS mass_checks (
    link_id INTEGER NOT NULL REFERENCES links(id) ON DELETE CASCADE,
    passage_id INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('fresh','reduced','critical')),
    PRIMARY KEY (link_id, passage_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS map_node_deletions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    deleted_at INTEGER NOT NULL,
    UNIQUE (id, map_id)
);
CREATE INDEX IF NOT EXISTS map_node_deletion_history ON map_node_deletions(map_id, id DESC);
CREATE TABLE IF NOT EXISTS auto_archive_on_collapse (
    map_id INTEGER PRIMARY KEY REFERENCES maps(id) ON DELETE CASCADE
);
-- Branches removed when a hole collapsed or expired. Keep the exact deletion batch
-- so a mass correction never undoes a later manual deletion.
CREATE TABLE IF NOT EXISTS mass_deletions (
    deletion_id INTEGER PRIMARY KEY REFERENCES map_node_deletions(id) ON DELETE CASCADE,
    link_id INTEGER NOT NULL REFERENCES links(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS mass_deletions_by_link ON mass_deletions(link_id, deletion_id);
CREATE TABLE IF NOT EXISTS map_node_deletion_items (
    deletion_id INTEGER NOT NULL,
    map_id INTEGER NOT NULL,
    system_id INTEGER NOT NULL,
    ordinal INTEGER NOT NULL,
    restored_at INTEGER,
    PRIMARY KEY (deletion_id, system_id),
    FOREIGN KEY (deletion_id, map_id) REFERENCES map_node_deletions(id, map_id) ON DELETE CASCADE,
    FOREIGN KEY (map_id, system_id) REFERENCES nodes(map_id, system_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS hidden_map_nodes ON map_node_deletion_items(map_id, system_id)
    WHERE restored_at IS NULL;
CREATE VIEW IF NOT EXISTS visible_nodes AS
    SELECT n.* FROM nodes n WHERE NOT EXISTS (
        SELECT 1 FROM map_node_deletion_items d
        WHERE d.map_id=n.map_id AND d.system_id=n.system_id AND d.restored_at IS NULL
    );
CREATE TABLE IF NOT EXISTS tranquility (
    id INTEGER PRIMARY KEY CHECK(id=1),
    started_at INTEGER
);
INSERT OR IGNORE INTO tranquility(id) VALUES(1);
-- No automatic time-based removal until the first successful ESI sync.
CREATE VIEW IF NOT EXISTS eve_clock AS
    SELECT coalesce(unixepoch()-(unixepoch()-started_at)%1800,0) AS last_tick FROM tranquility;
CREATE VIEW IF NOT EXISTS visible_links AS
    SELECT l.* FROM links l WHERE l.closed_at IS NULL
    AND (l.kind='gate' OR l.first_seen_at IS NULL OR l.first_seen_at>=(SELECT last_tick FROM eve_clock)-172800)
    AND (l.kind='gate' OR l.lifetime_until IS NULL OR l.lifetime_until>=(SELECT last_tick FROM eve_clock))
    AND NOT EXISTS (
        SELECT 1 FROM map_node_deletion_items d
        WHERE d.map_id=l.map_id AND d.system_id IN (l.a,l.b) AND d.restored_at IS NULL
    );
CREATE TABLE IF NOT EXISTS characters (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    secret BLOB NOT NULL,
    system_id INTEGER,
    ship TEXT,
    ship_type_id INTEGER,
    ship_item_id INTEGER,
    ship_name TEXT,
    ship_mass_t INTEGER,
    online INTEGER,
    seen_at INTEGER,
    status TEXT NOT NULL DEFAULT 'pending'
);
CREATE INDEX IF NOT EXISTS owned_characters ON characters(user_id, id);
CREATE TABLE IF NOT EXISTS character_ships (
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    ship_item_id INTEGER NOT NULL,
    ship_type_id INTEGER NOT NULL,
    mass_t INTEGER NOT NULL CHECK(mass_t>0),
    align REAL NOT NULL,
    speed REAL NOT NULL,
    velocity REAL NOT NULL,
    hot_mass_t INTEGER CHECK(hot_mass_t>=mass_t),
    roller_mode TEXT NOT NULL CHECK(roller_mode IN ('off','ask','hot','cold')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(character_id,ship_item_id)
);
CREATE TABLE IF NOT EXISTS fit_grants (
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    secret BLOB NOT NULL,
    PRIMARY KEY(character_id,user_id)
);
-- One physical jump may have a passage on several maps. Keep the two
-- original choices even if the pilot changes ships or edits the settings.
CREATE TABLE IF NOT EXISTS roller_pending (
    passage_id INTEGER PRIMARY KEY REFERENCES passages(id) ON DELETE CASCADE,
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    jump_id INTEGER NOT NULL,
    hot_mass_t INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS roller_by_pilot ON roller_pending(character_id,jump_id);
CREATE TRIGGER IF NOT EXISTS roller_corrected AFTER UPDATE OF mass_t,source ON passages
BEGIN DELETE FROM roller_pending WHERE passage_id=NEW.id; END;
-- An alt can also sign in to its own profile. Keep one ESI tracker per pilot.
CREATE TABLE IF NOT EXISTS login_characters (
    character_id INTEGER PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE
        REFERENCES users(id) ON DELETE CASCADE
);
CREATE VIEW IF NOT EXISTS account_characters AS
    SELECT user_id,id AS character_id FROM characters
    UNION ALL SELECT character_id,character_id FROM login_characters;

-- A pilot can appear in two profiles. Account labels are private to each one.
CREATE TABLE IF NOT EXISTS character_groups (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 48),
    PRIMARY KEY (character_id, user_id)
);
-- An alt may also sign in independently. Each profile opts in separately.
CREATE TABLE IF NOT EXISTS gate_tracking (
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (character_id, user_id)
);
CREATE TABLE IF NOT EXISTS waypoint_grants (
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    secret BLOB NOT NULL,
    PRIMARY KEY (character_id, user_id)
);
CREATE TABLE IF NOT EXISTS tracked (
    map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    shared_by INTEGER NOT NULL REFERENCES users(id),
    PRIMARY KEY (map_id, character_id)
);
CREATE INDEX IF NOT EXISTS character_maps ON tracked(character_id, map_id);

-- Preserve creator ownership independently from the two assignable roles.
UPDATE members SET role=CASE role WHEN 'owner' THEN 'admin' ELSE 'viewer' END
WHERE role IN ('owner','editor');
CREATE TABLE IF NOT EXISTS tracking_required (
    map_id INTEGER PRIMARY KEY REFERENCES maps(id) ON DELETE CASCADE
);
-- Grants to characters that have never signed in must not create SSO accounts.
CREATE TABLE IF NOT EXISTS pending_members (
    map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    character_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin','viewer','guest')),
    PRIMARY KEY(map_id,character_id)
);
CREATE INDEX IF NOT EXISTS pending_character ON pending_members(character_id);
CREATE TRIGGER IF NOT EXISTS activate_pending_members AFTER INSERT ON users
BEGIN
    INSERT INTO members(map_id,user_id,role)
        SELECT map_id,NEW.id,role FROM pending_members WHERE character_id=NEW.id;
    DELETE FROM pending_members WHERE character_id=NEW.id;
END;
CREATE TABLE IF NOT EXISTS corporation_access (
    map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    corporation_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin','viewer','guest')),
    PRIMARY KEY(map_id,corporation_id)
);
CREATE INDEX IF NOT EXISTS corporation_maps ON corporation_access(corporation_id,map_id);
CREATE TABLE IF NOT EXISTS affiliations (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    corporation_id INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS corporation_users ON affiliations(corporation_id,user_id);
CREATE TABLE IF NOT EXISTS chain_access (
    map_id INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('character','corporation')),
    target INTEGER NOT NULL,
    origin_id INTEGER NOT NULL,
    permission TEXT NOT NULL CHECK(permission IN ('view','edit')),
    PRIMARY KEY(map_id,kind,target,origin_id),
    FOREIGN KEY(map_id,origin_id) REFERENCES nodes(map_id,system_id) ON DELETE CASCADE
);
-- An explicit character grant takes precedence even if it grants no chains.
CREATE VIEW IF NOT EXISTS guest_chains AS
    SELECT m.map_id,m.user_id,g.origin_id,g.permission FROM members m
    JOIN chain_access g ON g.map_id=m.map_id AND g.kind='character' AND g.target=m.user_id
    WHERE m.role='guest'
    UNION ALL
    SELECT c.map_id,a.user_id,g.origin_id,g.permission FROM corporation_access c
    JOIN affiliations a USING(corporation_id)
    JOIN chain_access g ON g.map_id=c.map_id AND g.kind='corporation' AND g.target=c.corporation_id
    WHERE c.role='guest' AND a.expires_at>unixepoch() AND NOT EXISTS (
        SELECT 1 FROM members m WHERE m.map_id=c.map_id AND m.user_id=a.user_id
    );
CREATE VIEW IF NOT EXISTS guest_systems AS
    SELECT g.map_id,g.user_id,o.system_id,MAX(g.permission='edit') AS editable
    FROM guest_chains g JOIN node_origins o USING(map_id,origin_id)
    GROUP BY g.map_id,g.user_id,o.system_id;
-- A bridge between different chains requires both endpoints. Within one
-- or more shared chains, permission must come from a common origin.
CREATE VIEW IF NOT EXISTS guest_links AS
    SELECT l.map_id,l.id,a.user_id,MIN(a.editable,b.editable,
        COALESCE(MAX(g.permission='edit'),1)) AS editable
    FROM links l
    JOIN guest_systems a ON a.map_id=l.map_id AND a.system_id=l.a
    JOIN guest_systems b ON b.map_id=l.map_id AND b.system_id=l.b AND b.user_id=a.user_id
    LEFT JOIN node_origins o ON o.map_id=l.map_id AND o.system_id=l.a AND EXISTS(
        SELECT 1 FROM node_origins p WHERE p.map_id=l.map_id AND p.system_id=l.b AND p.origin_id=o.origin_id)
    LEFT JOIN guest_chains g ON g.map_id=l.map_id AND g.user_id=a.user_id AND g.origin_id=o.origin_id
    GROUP BY l.map_id,l.id,a.user_id
    HAVING COUNT(o.origin_id)=0 OR COUNT(g.origin_id)>0;
CREATE VIEW IF NOT EXISTS effective_members AS
    SELECT map_id,user_id,role FROM members
    UNION ALL
    SELECT g.map_id,a.user_id,g.role FROM affiliations a
    JOIN corporation_access g USING(corporation_id)
    WHERE a.expires_at>unixepoch() AND NOT EXISTS (
        SELECT 1 FROM members m WHERE m.map_id=g.map_id AND m.user_id=a.user_id
    );
DROP VIEW IF EXISTS map_tracking;
DROP VIEW IF EXISTS visible_members;
CREATE VIEW visible_members AS
    SELECT m.* FROM effective_members m WHERE
        NOT EXISTS(SELECT 1 FROM tracking_required r WHERE r.map_id=m.map_id)
        OR EXISTS(
            SELECT 1 FROM tracked t JOIN characters c ON c.id=t.character_id
            JOIN account_characters a ON a.character_id=c.id AND a.user_id=m.user_id
            WHERE t.map_id=m.map_id AND t.character_id=m.user_id AND t.shared_by=m.user_id
              AND c.status<>'revoked'
        );

-- Keep explicit sharing separate from mandatory, profile-wide tracking.
-- An alt may also sign in independently. Prefer the existing sharing profile
-- for its gate preference and count each pilot only once on each map.
CREATE VIEW map_tracking AS
    SELECT t.map_id,t.character_id,t.shared_by FROM tracked t
    JOIN effective_members m ON m.map_id=t.map_id AND m.user_id=t.shared_by
    WHERE NOT EXISTS (SELECT 1 FROM tracking_required r WHERE r.map_id=t.map_id)
    UNION ALL
    SELECT m.map_id,a.character_id,
           COALESCE(MAX(CASE WHEN t.shared_by=m.user_id THEN m.user_id END),MIN(m.user_id))
    FROM tracking_required r
    JOIN visible_members m ON m.map_id=r.map_id
    JOIN account_characters a ON a.user_id=m.user_id
    LEFT JOIN tracked t ON t.map_id=m.map_id AND t.character_id=a.character_id
    GROUP BY m.map_id,a.character_id;
