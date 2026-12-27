CREATE TEMP TABLE live_dirty(account INTEGER NOT NULL, id INTEGER NOT NULL);
CREATE TEMP TABLE live_rallies(map_id INTEGER NOT NULL, system_id INTEGER NOT NULL,
    active INTEGER NOT NULL, actor TEXT NOT NULL, client INTEGER);
CREATE TEMP TRIGGER map_revision AFTER UPDATE OF revision ON main.maps
BEGIN INSERT INTO live_dirty VALUES(0, NEW.id); END;
CREATE TEMP TRIGGER member_added AFTER INSERT ON main.members
BEGIN INSERT INTO live_dirty VALUES(1, NEW.user_id); END;
CREATE TEMP TRIGGER member_removed AFTER DELETE ON main.members
BEGIN INSERT INTO live_dirty VALUES(1, OLD.user_id); END;
CREATE TEMP TRIGGER member_changed AFTER UPDATE OF role ON main.members
BEGIN INSERT INTO live_dirty VALUES(1, NEW.user_id); END;
CREATE TEMP TRIGGER map_restricted AFTER INSERT ON main.tracking_required
BEGIN INSERT INTO live_dirty SELECT 1,user_id FROM effective_members WHERE map_id=NEW.map_id; END;
CREATE TEMP TRIGGER map_unrestricted AFTER DELETE ON main.tracking_required
BEGIN INSERT INTO live_dirty SELECT 1,user_id FROM effective_members WHERE map_id=OLD.map_id; END;
CREATE TEMP TRIGGER corporation_added AFTER INSERT ON main.corporation_access
BEGIN INSERT INTO live_dirty SELECT 1,user_id FROM affiliations WHERE corporation_id=NEW.corporation_id; END;
CREATE TEMP TRIGGER corporation_changed AFTER UPDATE OF role ON main.corporation_access
BEGIN INSERT INTO live_dirty SELECT 1,user_id FROM affiliations WHERE corporation_id=NEW.corporation_id; END;
CREATE TEMP TRIGGER corporation_removed AFTER DELETE ON main.corporation_access
BEGIN INSERT INTO live_dirty SELECT 1,user_id FROM affiliations WHERE corporation_id=OLD.corporation_id; END;
CREATE TEMP TRIGGER affiliation_added AFTER INSERT ON main.affiliations
BEGIN INSERT INTO live_dirty VALUES(1,NEW.user_id); END;
CREATE TEMP TRIGGER affiliation_changed AFTER UPDATE ON main.affiliations
WHEN OLD.corporation_id<>NEW.corporation_id OR OLD.expires_at<=unixepoch()
BEGIN INSERT INTO live_dirty VALUES(1,NEW.user_id); END;
CREATE TEMP TRIGGER affiliation_removed AFTER DELETE ON main.affiliations
BEGIN INSERT INTO live_dirty VALUES(1,OLD.user_id); END;
CREATE TEMP TRIGGER tracking_started AFTER INSERT ON main.tracked
BEGIN INSERT INTO live_dirty VALUES(1, NEW.character_id); END;
CREATE TEMP TRIGGER tracking_ended AFTER DELETE ON main.tracked
BEGIN INSERT INTO live_dirty VALUES(1, OLD.character_id); END;
CREATE TEMP TRIGGER tracking_permission AFTER UPDATE OF status ON main.characters
WHEN (OLD.status='revoked')<>(NEW.status='revoked')
BEGIN INSERT INTO live_dirty VALUES(1, NEW.id); END;
CREATE TEMP TRIGGER signed_out AFTER DELETE ON main.sessions
BEGIN INSERT INTO live_dirty VALUES(1, OLD.user_id); END;
-- Only subscribers to the pilot's accounts need private ship and roller updates.
CREATE TEMP TRIGGER ship_swapped AFTER UPDATE OF ship_item_id,ship_name ON main.characters
WHEN NEW.ship_item_id IS NOT OLD.ship_item_id OR NEW.ship_name IS NOT OLD.ship_name
BEGIN INSERT INTO live_dirty SELECT 1,user_id FROM account_characters WHERE character_id=NEW.id; END;
CREATE TEMP TRIGGER ship_saved AFTER INSERT ON main.character_ships
BEGIN INSERT INTO live_dirty SELECT 1,user_id FROM account_characters WHERE character_id=NEW.character_id; END;
CREATE TEMP TRIGGER ship_changed AFTER UPDATE ON main.character_ships
BEGIN INSERT INTO live_dirty SELECT 1,user_id FROM account_characters WHERE character_id=NEW.character_id; END;
CREATE TEMP TRIGGER ship_reset AFTER DELETE ON main.character_ships
BEGIN INSERT INTO live_dirty SELECT 1,user_id FROM account_characters WHERE character_id=OLD.character_id; END;
CREATE TEMP TRIGGER roller_added AFTER INSERT ON main.roller_pending
BEGIN INSERT INTO live_dirty SELECT 1,user_id FROM account_characters WHERE character_id=NEW.character_id; END;
CREATE TEMP TRIGGER roller_resolved AFTER DELETE ON main.roller_pending
BEGIN INSERT INTO live_dirty SELECT 1,user_id FROM account_characters WHERE character_id=OLD.character_id; END;
