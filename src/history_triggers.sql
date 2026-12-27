-- Only authenticated writes and tracked jumps set this connection-local actor.
CREATE TEMP TABLE event_actor(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TEMP VIEW record_event AS SELECT map_id,event,target,details,pilot,signature_added FROM map_events;
CREATE TEMP TRIGGER store_event INSTEAD OF INSERT ON record_event BEGIN
    INSERT INTO map_events(map_id,actor_id,actor,event,target,details,pilot,signature_added)
    SELECT NEW.map_id,id,name,NEW.event,NEW.target,COALESCE(NEW.details,'{}'),NEW.pilot,
           COALESCE(NEW.signature_added,0) FROM event_actor;
END;

CREATE TEMP TRIGGER log_map AFTER INSERT ON main.maps BEGIN
    INSERT INTO record_event(map_id,event,target) VALUES(NEW.id,'map.add',NEW.name);
END;
CREATE TEMP TRIGGER log_node AFTER INSERT ON main.nodes BEGIN
    INSERT INTO record_event(map_id,event,target) VALUES(NEW.map_id,'node.add',NEW.name);
END;
CREATE TEMP TRIGGER log_node_fields AFTER UPDATE ON main.nodes
WHEN (OLD.label,OLD.custom_label,OLD.description,OLD.ordinal) <>
     (NEW.label,NEW.custom_label,NEW.description,NEW.ordinal)
BEGIN
    INSERT INTO record_event(map_id,event,target,details) VALUES(NEW.map_id,'node.edit',NEW.name,
        json_patch('{}',json_object(
            'label',CASE WHEN NEW.label<>OLD.label THEN NEW.label END,
            'tag',CASE WHEN NEW.custom_label<>OLD.custom_label THEN NEW.custom_label END,
            'description',CASE WHEN NEW.description<>OLD.description THEN NEW.description END,
            'number',CASE WHEN NEW.ordinal<>OLD.ordinal THEN NEW.ordinal END)));
END;
CREATE TEMP TRIGGER log_preferences AFTER INSERT ON main.node_preferences
WHEN NEW.pinned OR NEW.rally OR NEW.status<>'none'
BEGIN
    INSERT INTO record_event(map_id,event,target,details)
    SELECT NEW.map_id,'node.edit',name,json_patch('{}',json_object(
        'pinned',NULLIF(NEW.pinned,0),'rally',NULLIF(NEW.rally,0),'status',NULLIF(NEW.status,'none')))
    FROM nodes WHERE map_id=NEW.map_id AND system_id=NEW.system_id;
END;
CREATE TEMP TRIGGER log_preferences_change AFTER UPDATE ON main.node_preferences
WHEN (OLD.pinned,OLD.rally,OLD.status)<>(NEW.pinned,NEW.rally,NEW.status)
BEGIN
    INSERT INTO record_event(map_id,event,target,details)
    SELECT NEW.map_id,'node.edit',name,json_patch('{}',json_object(
        'pinned',CASE WHEN NEW.pinned<>OLD.pinned THEN NEW.pinned END,
        'rally',CASE WHEN NEW.rally<>OLD.rally THEN NEW.rally END,
        'status',CASE WHEN NEW.status<>OLD.status THEN NEW.status END))
    FROM nodes WHERE map_id=NEW.map_id AND system_id=NEW.system_id;
END;
CREATE TEMP TRIGGER log_archive AFTER INSERT ON main.map_node_deletion_items
WHEN EXISTS (SELECT 1 FROM map_node_deletions WHERE id=NEW.deletion_id AND deleted_by IS NOT NULL) BEGIN
    INSERT INTO record_event(map_id,event,target)
    SELECT NEW.map_id,'node.remove',name FROM nodes WHERE map_id=NEW.map_id AND system_id=NEW.system_id;
END;
CREATE TEMP TRIGGER log_restore AFTER UPDATE OF restored_at ON main.map_node_deletion_items
WHEN OLD.restored_at IS NULL AND NEW.restored_at IS NOT NULL
BEGIN
    INSERT INTO record_event(map_id,event,target)
    SELECT NEW.map_id,'node.restore',name FROM nodes WHERE map_id=NEW.map_id AND system_id=NEW.system_id;
END;

CREATE TEMP VIEW event_links AS
SELECT l.id,l.map_id,a.name AS origin,b.name AS destination,a.name||' ↔ '||b.name AS pair
FROM links l JOIN nodes a ON a.map_id=l.map_id AND a.system_id=l.a
JOIN nodes b ON b.map_id=l.map_id AND b.system_id=l.b;
CREATE TEMP TRIGGER log_link AFTER INSERT ON main.links BEGIN
    INSERT INTO record_event(map_id,event,target,details,signature_added)
    SELECT map_id,'link.add',pair,json_patch('{}',json_object('code',NULLIF(NEW.code,''),
        'signature',NULLIF(NEW.signature,''),'kind',NULLIF(NEW.kind,'unknown'))),NEW.signature<>''
    FROM event_links WHERE id=NEW.id;
END;
CREATE TEMP TRIGGER log_change_link AFTER UPDATE ON main.links
WHEN (NEW.signature,NEW.code,NEW.kind,NEW.lifetime,NEW.mass_state,NEW.direction,NEW.save_mass,NEW.total_mass_t,NEW.max_jump_t)
IS NOT (OLD.signature,OLD.code,OLD.kind,OLD.lifetime,OLD.mass_state,OLD.direction,OLD.save_mass,OLD.total_mass_t,OLD.max_jump_t)
BEGIN
    INSERT INTO record_event(map_id,event,target,details,signature_added)
    SELECT map_id,'link.edit',pair,json_patch('{}',json_object(
        'signature',CASE WHEN NEW.signature<>OLD.signature THEN NEW.signature END,
        'code',CASE WHEN NEW.code<>OLD.code THEN NEW.code END,
        'kind',CASE WHEN NEW.kind<>OLD.kind THEN NEW.kind END,
        'lifetime',CASE WHEN NEW.lifetime<>OLD.lifetime THEN NEW.lifetime END,
        'mass_state',CASE WHEN NEW.mass_state<>OLD.mass_state THEN NEW.mass_state END,
        'k162',CASE WHEN NEW.direction<>OLD.direction THEN CASE NEW.direction
            WHEN 'outbound' THEN destination WHEN 'inbound' THEN origin ELSE '' END END,
        'save_mass',CASE WHEN NEW.save_mass<>OLD.save_mass THEN NEW.save_mass END,
        'total',CASE WHEN NEW.total_mass_t IS NOT OLD.total_mass_t THEN COALESCE(NEW.total_mass_t,'') END,
        'limit',CASE WHEN NEW.max_jump_t IS NOT OLD.max_jump_t THEN COALESCE(NEW.max_jump_t,'') END)),
        NEW.signature<>'' AND OLD.signature=''
    FROM event_links WHERE id=NEW.id;
END;
CREATE TEMP TRIGGER log_disconnect BEFORE DELETE ON main.links BEGIN
    INSERT INTO record_event(map_id,event,target,details)
    SELECT map_id,'link.remove',pair,json_patch('{}',json_object('signature',NULLIF(OLD.signature,'')))
    FROM event_links WHERE id=OLD.id;
END;
CREATE TEMP TRIGGER log_passage AFTER INSERT ON main.passages BEGIN
    INSERT INTO record_event(map_id,event,target,details,pilot)
    SELECT map_id,'passage.add',CASE WHEN NEW.outbound THEN origin||' → '||destination
        ELSE destination||' → '||origin END,json_object('ship',NEW.ship,'mass',NEW.mass_t,'source',NEW.source),
        NEW.character_name FROM event_links WHERE id=NEW.link_id;
END;
CREATE TEMP TRIGGER log_correction AFTER UPDATE ON main.passages BEGIN
    INSERT INTO record_event(map_id,event,target,details,pilot)
    SELECT map_id,'passage.edit',pair,json_object('ship',NEW.ship,'mass',NEW.mass_t),NEW.character_name
    FROM event_links WHERE id=NEW.link_id;
END;

CREATE TEMP TRIGGER log_tracking AFTER INSERT ON main.tracked BEGIN
    INSERT INTO record_event(map_id,event,target)
    SELECT NEW.map_id,'tracking.add',name FROM characters WHERE id=NEW.character_id;
END;
CREATE TEMP TRIGGER log_untracking BEFORE DELETE ON main.tracked BEGIN
    INSERT INTO record_event(map_id,event,target)
    SELECT OLD.map_id,'tracking.remove',name FROM characters WHERE id=OLD.character_id;
END;
CREATE TEMP TRIGGER log_policy AFTER INSERT ON main.tracking_required BEGIN
    INSERT INTO record_event(map_id,event,target) VALUES(NEW.map_id,'access.restrict','');
END;
CREATE TEMP TRIGGER log_policy_off AFTER DELETE ON main.tracking_required BEGIN
    INSERT INTO record_event(map_id,event,target) VALUES(OLD.map_id,'access.relax','');
END;
CREATE TEMP TRIGGER log_auto_archive AFTER INSERT ON main.auto_archive_on_collapse BEGIN
    INSERT INTO record_event(map_id,event,target) VALUES(NEW.map_id,'map.archive_on','');
END;
CREATE TEMP TRIGGER log_auto_archive_off AFTER DELETE ON main.auto_archive_on_collapse BEGIN
    INSERT INTO record_event(map_id,event,target) VALUES(OLD.map_id,'map.archive_off','');
END;
