use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    extract::{
        Query, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, header},
    response::Response,
};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::json;
use tokio::sync::{broadcast, watch};

use crate::{Api, App, Error, auth, maps};

#[derive(Clone, Copy, Hash, Eq, PartialEq)]
enum Room {
    Map(i64),
    Account(i64),
}

#[derive(Clone)]
struct Rally {
    map: i64,
    system: i64,
    client: Option<u32>,
    message: Message,
}

struct Channels {
    // Snapshot invalidations coalesce, but distinct pings need separate delivery.
    updates: watch::Sender<()>,
    rallies: broadcast::Sender<Rally>,
    // Systems with a new kill, for map rooms only.
    kills: broadcast::Sender<i64>,
}

#[derive(Clone, Default)]
pub struct Hub(Arc<Mutex<HashMap<Room, Channels>>>);

struct Subscription {
    hub: Hub,
    room: Room,
    updates: watch::Receiver<()>,
    rallies: broadcast::Receiver<Rally>,
    kills: broadcast::Receiver<i64>,
}

impl Drop for Subscription {
    fn drop(&mut self) {
        let mut rooms = self.hub.0.lock().unwrap();
        if rooms
            .get(&self.room)
            .is_some_and(|channels| channels.updates.receiver_count() == 1)
        {
            rooms.remove(&self.room);
        }
    }
}

impl Hub {
    // The TEMP queue participates in each SQLite transaction. A rollback
    // discards its events too. Only the single writer drains it after commit.
    pub fn install(db: &Connection) -> rusqlite::Result<Self> {
        crate::history::install(db)?;
        db.execute_batch(include_str!("live.sql"))?;
        Ok(Self::default())
    }

    fn subscribe(&self, room: Room) -> Subscription {
        let mut rooms = self.0.lock().unwrap();
        let channels = rooms.entry(room).or_insert_with(|| Channels {
            updates: watch::channel(()).0,
            rallies: broadcast::channel(32).0,
            kills: broadcast::channel(32).0,
        });
        Subscription {
            hub: self.clone(),
            room,
            updates: channels.updates.subscribe(),
            rallies: channels.rallies.subscribe(),
            kills: channels.kills.subscribe(),
        }
    }

    pub fn publish(&self, db: &Connection) -> rusqlite::Result<()> {
        let mut statement = db.prepare_cached("SELECT DISTINCT account, id FROM live_dirty")?;
        let mut rows = statement.query([])?;
        let mut pending = false;
        while let Some(row) = rows.next()? {
            pending = true;
            let id = row.get(1)?;
            let room = if row.get::<_, bool>(0)? {
                Room::Account(id)
            } else {
                Room::Map(id)
            };
            if let Some(channels) = self.0.lock().unwrap().get(&room) {
                channels.updates.send_replace(());
            }
        }
        if pending {
            db.execute("DELETE FROM live_dirty", [])?;
        }
        self.publish_rallies(db)
    }

    pub fn kill(&self, db: &Connection, system: i64) -> rusqlite::Result<()> {
        let mut maps = db.prepare_cached("SELECT map_id FROM visible_nodes WHERE system_id=?")?;
        for map in maps.query_map([system], |r| r.get(0))? {
            if let Some(channels) = self.0.lock().unwrap().get(&Room::Map(map?)) {
                let _ = channels.kills.send(system);
            }
        }
        Ok(())
    }

    fn publish_rallies(&self, db: &Connection) -> rusqlite::Result<()> {
        let mut events = db.prepare_cached(
            "SELECT r.map_id,r.client,json_object('type','rally','map',r.map_id,'map_name',m.name,
                    'system',r.system_id,'name',n.name,'actor',r.actor,'active',r.active),r.system_id
             FROM live_rallies r CROSS JOIN maps m CROSS JOIN nodes n
             WHERE m.id=r.map_id AND n.map_id=r.map_id AND n.system_id=r.system_id
             ORDER BY r.rowid",
        )?;
        let mut rows = events.query([])?;
        let mut pending = false;
        while let Some(row) = rows.next()? {
            pending = true;
            let rally = Rally {
                map: row.get(0)?,
                system: row.get(3)?,
                client: row.get(1)?,
                message: Message::Text(row.get::<_, String>(2)?.into()),
            };
            // Account subscriptions follow pilots even while they view another map.
            let mut members =
                db.prepare_cached("SELECT user_id FROM visible_members WHERE map_id=?")?;
            for user in members.query_map([rally.map], |r| r.get(0))? {
                if let Some(channels) = self.0.lock().unwrap().get(&Room::Account(user?)) {
                    let _ = channels.rallies.send(rally.clone());
                }
            }
        }
        if pending {
            db.execute("DELETE FROM live_rallies", [])?;
        }
        Ok(())
    }
}

#[derive(Deserialize)]
pub struct Topics {
    map: Option<i64>,
    client: Option<u32>,
}

async fn allowed(app: &App, headers: &HeaderMap, map: Option<i64>) -> Api<i64> {
    let user = auth::user(app, headers).await?;
    if let Some(map) = map {
        app.db(move |db| maps::access(db, map, user, maps::Role::Guest))
            .await?;
    }
    Ok(user)
}

pub async fn connect(
    State(app): State<App>,
    Query(topics): Query<Topics>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Api<Response> {
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .ok_or(Error::FORBIDDEN)?;
    let expected = match &app.sso {
        Some(sso) => sso.origin(),
        None => format!(
            "http://{}",
            headers
                .get(header::HOST)
                .and_then(|v| v.to_str().ok())
                .ok_or(Error::FORBIDDEN)?
        ),
    };
    if origin != expected {
        return Err(Error::FORBIDDEN);
    }
    let id = allowed(&app, &headers, topics.map).await?;
    let account = app.live.subscribe(Room::Account(id));
    let map = topics.map.map(|key| app.live.subscribe(Room::Map(key)));
    Ok(ws
        .max_message_size(1024)
        .max_frame_size(1024)
        .on_upgrade(move |socket| stream(socket, app, headers, topics, account, map)))
}

async fn stream(
    mut socket: WebSocket,
    app: App,
    headers: HeaderMap,
    topics: Topics,
    mut account: Subscription,
    mut map: Option<Subscription>,
) {
    let Room::Account(id) = account.room else {
        return;
    };
    let (mut updates, mut kills) = match &mut map {
        Some(map) => (Some(&mut map.updates), Some(&mut map.kills)),
        None => (None, None),
    };
    let mut heartbeat = tokio::time::interval(Duration::from_secs(25));
    heartbeat.tick().await;
    let mut awaiting_pong = false;
    if socket.send(Message::Text("ready".into())).await.is_err() {
        return;
    }
    loop {
        let mut check_map = topics.map;
        let message = tokio::select! {
            _ = account.updates.changed() => Message::Text("list".into()),
            _ = async { if let Some(updates) = &mut updates { let _ = updates.changed().await; } },
                if topics.map.is_some() => Message::Text("map".into()),
            event = account.rallies.recv() => {
                let Ok(rally) = event else { continue };
                if rally.client.is_some() && rally.client == topics.client { continue; }
                let map=rally.map;
                let system=rally.system;
                if app.db(move |db| maps::permissions::Scope::load(db,map,id)?.node(system,false)).await.is_err() {continue;}
                check_map = Some(map);
                rally.message
            }
            event = async { match &mut kills { Some(kills) => kills.recv().await, None => std::future::pending().await } } => {
                let (Ok(system), Some(map)) = (event, topics.map) else { continue };
                // A guest must not learn about systems outside their chains.
                if app.db(move |db| maps::permissions::Scope::load(db,map,id)?.node(system,false)).await.is_err() {continue;}
                Message::Text(json!({"type":"kill","system":system}).to_string().into())
            }
            _=heartbeat.tick()=> {
                if awaiting_pong {break;}
                awaiting_pong=true;
                Message::Ping(Default::default())
            },
            frame=socket.recv()=> {
                match frame {
                    Some(Ok(Message::Pong(_)))=>awaiting_pong=false,
                    Some(Ok(Message::Ping(_)))=>{},
                    _=>break,
                }
                continue;
            }
        };
        if allowed(&app, &headers, check_map).await.is_err() {
            // Losing access to another map does not invalidate this subscription.
            if check_map != topics.map {
                continue;
            }
            let _ = socket.send(Message::Text("reset".into())).await;
            break;
        }
        if !matches!(
            tokio::time::timeout(Duration::from_secs(5), socket.send(message)).await,
            Ok(Ok(()))
        ) {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::StreamExt;
    use tokio_tungstenite::{connect_async, tungstenite::client::IntoClientRequest};

    async fn check_member_links(request: impl Fn(usize, &str, &str) -> reqwest::RequestBuilder) {
        for endpoint in ["link-options", "gate"] {
            let path = format!("maps/1/{endpoint}?a=31001183&b=31001181");
            assert_eq!(request(2, "GET", &path).send().await.unwrap().status(), 200);
        }
        let link = json!({
            "a":31001183, "b":31001181, "signature":"ABC-123", "code":"",
            "kind":"unknown", "lifetime":"unknown", "mass_state":"unknown", "direction":"unknown"
        });
        let create = |user| request(user, "POST", "maps/1/links").json(&link).send();
        assert_eq!(create(3).await.unwrap().status(), 404);
        let response = create(2).await.unwrap();
        assert_eq!(response.status(), 201);
        let path = format!("maps/1/links/{}", response.json::<i64>().await.unwrap());
        let update = request(2, "PATCH", &path).json(&json!({"save_mass":true}));
        assert_eq!(update.send().await.unwrap().status(), 204);
        let log = format!("{path}/passages");
        let passage =
            json!({"character_name":"Guest","ship":"Helios","mass_t":1271,"outbound":true});
        assert_eq!(
            request(2, "POST", &log)
                .json(&passage)
                .send()
                .await
                .unwrap()
                .status(),
            201
        );
        let entries = request(2, "GET", &log)
            .send()
            .await
            .unwrap()
            .json::<Vec<serde_json::Value>>()
            .await
            .unwrap();
        assert_eq!(entries.len(), 1);
        let correction = request(2, "PATCH", &format!("{log}/{}", entries[0]["id"]))
            .json(&json!({"mass_t":1290,"expected_mass_t":1271,"expected_source":"manual"}));
        assert_eq!(correction.send().await.unwrap().status(), 204);
        assert_eq!(
            request(3, "DELETE", &path).send().await.unwrap().status(),
            404
        );
        assert_eq!(
            request(2, "DELETE", &path).send().await.unwrap().status(),
            204
        );
    }

    #[tokio::test]
    async fn private_map_live_access_and_revocation() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let origin = format!("http://{addr}");
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        db.execute_batch("INSERT INTO users(id,name) VALUES(1,'Creator'),(2,'Guest'),(3,'Outsider');
            INSERT INTO characters(id,user_id,name,secret,status,online) VALUES
            (1,1,'Creator',X'','ok',1),(2,2,'Guest',X'','ok',0),(22,2,'Alt',X'','ok',1);
            INSERT INTO maps(id,name,owner_id) VALUES(1,'Hidden',1);
            INSERT INTO maps(id,name,owner_id) VALUES(2,'Separate',3);
            INSERT INTO members VALUES(1,1,'admin'),(2,3,'admin');
            INSERT INTO tracked VALUES(1,1,1);
            INSERT INTO nodes(map_id,system_id,name,security,class,ordinal) VALUES(1,31001181,'J164501',-1,'C3',1);
            INSERT INTO nodes(map_id,system_id,name,security,class,ordinal) VALUES
              (1,31001182,'J100001',-1,'C3',2),(1,31001183,'J100002',-1,'C3',3);
            INSERT INTO node_preferences(map_id,system_id,pinned) VALUES(1,31001183,1);
            INSERT INTO tracking_required VALUES(1);").unwrap();
        let (sso, cookies) = auth::test_sessions(&db, &origin);
        let app = App {
            live: Hub::install(&db).unwrap(),
            db: Arc::new(Mutex::new(db)),
            db_slot: Arc::new(tokio::sync::Semaphore::new(1)),
            eve: Arc::new(
                crate::eve::Eve::offline_with_systems(
                    vec![
                        crate::eve::System {
                            id: 30000142,
                            name: "Jita".into(),
                            class: "HS".into(),
                            security: 0.9,
                        },
                        crate::eve::System {
                            id: 31000005,
                            name: "Thera".into(),
                            class: "C12".into(),
                            security: -1.0,
                        },
                    ],
                    Default::default(),
                )
                .await,
            ),
            sso: Some(Arc::new(sso)),
            snapshots: moka::sync::Cache::new(8),
        };
        let service = app.clone();
        let server =
            tokio::spawn(async move { axum::serve(listener, crate::router(app)).await.unwrap() });
        let client = reqwest::Client::new();
        let request = |user: usize, method: &str, path: &str| {
            client
                .request(method.parse().unwrap(), format!("{origin}/api/{path}"))
                .header(header::COOKIE, &cookies[user - 1])
        };
        let ws_map = |user: usize, origin: &str, map: i64| {
            let mut r = format!("ws://{addr}/api/live?map={map}&client={user}")
                .into_client_request()
                .unwrap();
            r.headers_mut()
                .insert(header::ORIGIN, origin.parse().unwrap());
            r.headers_mut()
                .insert(header::COOKIE, cookies[user - 1].parse().unwrap());
            connect_async(r)
        };
        let ws = |user: usize, origin: &str| ws_map(user, origin, 1);
        let member = |role: &str| {
            request(1, "PUT", "maps/1/members")
                .json(&json!({"user":2,"role":role}))
                .send()
        };
        let gate_setting = |user, enabled: bool| {
            request(user, "PUT", "characters/22/gates")
                .json(&json!({"enabled": enabled}))
                .send()
        };
        assert_eq!(gate_setting(1, true).await.unwrap().status(), 404);
        for change in [None, Some(true), Some(false)] {
            if let Some(enabled) = change {
                assert_eq!(gate_setting(2, enabled).await.unwrap().status(), 204);
            }
            let session = request(2, "GET", "session")
                .send()
                .await
                .unwrap()
                .json::<serde_json::Value>()
                .await
                .unwrap();
            assert_eq!(session["characters"][0]["track_gates"], false);
            assert_eq!(
                session["characters"][1]["track_gates"],
                change.unwrap_or_default()
            );
        }
        assert_eq!(member("editor").await.unwrap().status(), 400);
        assert_eq!(member("viewer").await.unwrap().status(), 204);
        assert_eq!(
            request(2, "GET", "maps")
                .send()
                .await
                .unwrap()
                .text()
                .await
                .unwrap(),
            "[]"
        );
        assert!(
            !request(2, "GET", "invitations")
                .send()
                .await
                .unwrap()
                .text()
                .await
                .unwrap()
                .contains("Hidden")
        );
        assert_eq!(
            request(2, "GET", "maps/1").send().await.unwrap().status(),
            404
        );
        assert!(ws(2, &origin).await.is_err());
        assert!(ws(1, "https://other.invalid").await.is_err());
        assert_eq!(
            request(3, "PUT", "maps/1/tracked/3")
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        assert_eq!(
            request(2, "PUT", "maps/1/tracked/22")
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        assert_eq!(
            request(2, "PUT", "maps/1/tracked/2")
                .send()
                .await
                .unwrap()
                .status(),
            204
        );
        let pilots = || async {
            let map = request(1, "GET", "maps/1")
                .send()
                .await
                .unwrap()
                .json::<serde_json::Value>()
                .await
                .unwrap();
            let mut ids = map["pilots"]
                .as_array()
                .unwrap()
                .iter()
                .map(|p| p["id"].as_i64().unwrap())
                .collect::<Vec<_>>();
            ids.sort_unstable();
            ids
        };
        assert_eq!(pilots().await, [1, 2, 22]);
        for actor in [1, 2] {
            assert_eq!(
                request(actor, "DELETE", "maps/1/tracked/22")
                    .send()
                    .await
                    .unwrap()
                    .status(),
                403
            );
        }
        assert_eq!(pilots().await, [1, 2, 22]);
        let policy = |required: bool| {
            request(1, "PUT", "maps/1/visibility")
                .json(&json!({"require_tracking":required}))
                .send()
        };
        assert_eq!(policy(false).await.unwrap().status(), 204);
        assert_eq!(pilots().await, [1, 2]);
        assert_eq!(policy(true).await.unwrap().status(), 204);
        assert_eq!(pilots().await, [1, 2, 22]);
        let edit = |user: usize| {
            request(user, "PATCH", "maps/1/nodes/31001181")
                .json(&json!({"label":"Updated"}))
                .send()
        };
        assert_eq!(edit(3).await.unwrap().status(), 404);
        let route = |user, system_id: i64, enabled: bool| {
            request(user, "PUT", "maps/1/routes")
                .json(&json!({"system_id": system_id, "enabled": enabled}))
                .send()
        };
        for (path, body) in [
            ("chain-order", json!({"previous":[],"systems":[31001183]})),
            ("origins", json!({"systems":[31001181],"origin":31001183})),
            ("visibility", json!({"require_tracking":false})),
            ("visibility", json!({"auto_archive_on_collapse":true})),
            ("members", json!({"user":3,"role":"admin"})),
        ] {
            let update = request(2, "PUT", &format!("maps/1/{path}")).json(&body);
            assert_eq!(update.send().await.unwrap().status(), 403);
        }
        assert_eq!(route(3, 31000005, true).await.unwrap().status(), 404);
        assert_eq!(route(1, 999, true).await.unwrap().status(), 404);
        for enabled in [true, false] {
            let policy_update = request(1, "PUT", "maps/1/visibility")
                .json(&json!({"auto_archive_on_collapse":enabled}))
                .send()
                .await
                .unwrap();
            assert_eq!(policy_update.status(), 204);
            let (add, remove) = if enabled {
                (31000005, 30000142)
            } else {
                (30000142, 31000005)
            };
            assert_eq!(route(2, add, true).await.unwrap().status(), 403);
            assert_eq!(route(2, remove, false).await.unwrap().status(), 403);
            assert_eq!(route(1, add, true).await.unwrap().status(), 204);
            assert_eq!(route(1, remove, false).await.unwrap().status(), 204);
            for (user, map, changed) in [(2, 1, enabled), (3, 2, false)] {
                let snapshot = request(user, "GET", &format!("maps/{map}"))
                    .send()
                    .await
                    .unwrap()
                    .json::<serde_json::Value>()
                    .await
                    .unwrap();
                let targets = snapshot["common_routes"].as_array().unwrap();
                assert_eq!(snapshot["auto_archive_on_collapse"], changed);
                assert_eq!(snapshot["require_tracking"], map == 1);
                assert_eq!(targets.contains(&json!(31000005)), changed);
                assert_eq!(targets.contains(&json!(30000142)), !changed);
                assert_eq!(targets.contains(&json!(31001183)), map == 1);
            }
        }
        let history = "maps/1/node-deletions";
        let undo = "maps/1/node-deletions/undo";
        let batch = |user, systems: &[i64]| {
            request(user, "POST", history)
                .json(&json!({"systems":systems}))
                .send()
        };
        assert_eq!(
            request(2, "GET", history).send().await.unwrap().status(),
            200
        );
        assert_eq!(
            request(1, "GET", history).send().await.unwrap().status(),
            200
        );
        assert_eq!(batch(3, &[31001181]).await.unwrap().status(), 404);
        let deleted = batch(2, &[31001181, 31001182, 31001183])
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(deleted["count"], 2);
        assert_eq!(deleted["locked"], 1);
        for (user, path, status) in [
            (2, "maps/1/activity?days=30", 200),
            (2, "maps/1/audit", 200),
            (3, "maps/1/activity", 404),
            (3, "maps/1/audit", 404),
        ] {
            assert_eq!(
                request(user, "GET", path).send().await.unwrap().status(),
                status
            );
        }
        let audit = request(1, "GET", "maps/1/audit?category=node")
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(audit["events"].as_array().unwrap().len(), 2);
        assert_eq!(audit["events"][0]["actor"], "Guest");
        assert_eq!(audit["events"][0]["event"], "node.remove");
        let add_system = |user, fields| request(user, "POST", "maps/1/nodes").json(&fields).send();
        let change_system = |user, system: i64, fields| {
            request(user, "PATCH", &format!("maps/1/nodes/{system}"))
                .json(&fields)
                .send()
        };
        let jita = 30000142;
        assert_eq!(
            add_system(3, json!({"system_id":jita}))
                .await
                .unwrap()
                .status(),
            404
        );
        for key in ["pinned", "locked"] {
            assert_eq!(
                add_system(2, json!({"system_id":jita,(key):true}))
                    .await
                    .unwrap()
                    .status(),
                403
            );
            assert_eq!(
                change_system(2, 31001183, json!({(key):false,"label":"Blocked"}))
                    .await
                    .unwrap()
                    .status(),
                403
            );
        }
        assert_eq!(
            add_system(2, json!({"system_id":jita,"label":"Trade"}))
                .await
                .unwrap()
                .status(),
            201
        );
        assert_eq!(
            change_system(2, jita, json!({"pinned":true}))
                .await
                .unwrap()
                .status(),
            403
        );
        assert_eq!(
            change_system(
                2,
                31001183,
                json!({
                    "custom_label":"D31","description":"Scout note","status":"caution","rally":true
                })
            )
            .await
            .unwrap()
            .status(),
            204
        );
        let snapshot = request(1, "GET", "maps/1")
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        let nodes = snapshot["nodes"].as_array().unwrap();
        assert!(
            nodes
                .iter()
                .any(|n| n["id"] == jita && n["label"] == "Trade" && n["pinned"] == false)
        );
        let pinned = nodes.iter().find(|n| n["id"] == 31001183).unwrap();
        assert_eq!(pinned["pinned"], true);
        assert_eq!(pinned["label"], "");
        assert_eq!(pinned["custom_label"], "D31");
        assert_eq!(pinned["description"], "Scout note");
        assert_eq!(pinned["status"], "caution");
        assert_eq!(pinned["rally"], true);
        for actor in [1, 2] {
            assert_eq!(batch(actor, &[31001183]).await.unwrap().status(), 409);
            assert_eq!(
                request(actor, "DELETE", "maps/1/nodes/31001183")
                    .send()
                    .await
                    .unwrap()
                    .status(),
                409
            );
        }
        let scan = |user, system, previous: &[&str], ids: &[&str]| {
            request(user, "PUT", &format!("maps/1/nodes/{system}/signatures"))
                .json(&json!({"previous":previous,"ids":ids,"lazy_delete":true}))
                .send()
        };
        let home = 31001183;
        let first = ["HET-875", "BSB-794"];
        assert_eq!(scan(3, home, &[], &first).await.unwrap().status(), 404);
        assert_eq!(scan(2, 31001182, &[], &first).await.unwrap().status(), 404);
        assert_eq!(
            scan(2, home, &[], &["het-875", "BSB-794", "HET-875"])
                .await
                .unwrap()
                .status(),
            204
        );
        assert_eq!(
            scan(1, home, &[], &["NEW-001"]).await.unwrap().status(),
            409
        );
        assert_eq!(scan(2, home, &first, &[]).await.unwrap().status(), 400);
        assert_eq!(
            scan(2, home, &first, &["BAD", "ABC-301"])
                .await
                .unwrap()
                .status(),
            400
        );
        let read_scan = || async {
            let map = request(1, "GET", "maps/1")
                .send()
                .await
                .unwrap()
                .json::<serde_json::Value>()
                .await
                .unwrap();
            map["nodes"]
                .as_array()
                .unwrap()
                .iter()
                .find(|n| n["id"] == home)
                .unwrap()["signatures"]
                .as_array()
                .cloned()
                .unwrap_or_default()
        };
        let initial = read_scan().await;
        assert_eq!(initial.len(), 2);
        assert!(initial.iter().all(|s| s["added_at"].is_i64()));
        assert!(initial.iter().all(|s| s["latest_batch"] == true));
        assert_eq!(initial[0]["id"], "BSB-794");
        assert_eq!(initial[0]["wormhole"], false);
        let added_at = initial[0]["added_at"].as_i64().unwrap();
        let set_kind = |user, time: i64, previous: Option<&str>, kind: &str| {
            request(
                user,
                "PATCH",
                &format!("maps/1/nodes/{home}/signatures/BSB-794"),
            )
            .json(&json!({"added_at":time, "previous":previous, "kind":kind}))
            .send()
        };
        assert_eq!(
            set_kind(3, added_at, None, "gas").await.unwrap().status(),
            404
        );
        assert_eq!(
            set_kind(2, added_at, None, "bad").await.unwrap().status(),
            400
        );
        assert_eq!(
            set_kind(2, added_at - 1, None, "gas")
                .await
                .unwrap()
                .status(),
            409
        );
        assert_eq!(
            set_kind(2, added_at, None, "gas").await.unwrap().status(),
            204
        );
        assert_eq!(
            set_kind(1, added_at, None, "ore").await.unwrap().status(),
            409
        );
        assert_eq!(read_scan().await[0]["kind"], "gas");
        assert_eq!(
            set_kind(1, added_at, Some("gas"), "wormhole")
                .await
                .unwrap()
                .status(),
            204
        );
        assert_eq!(read_scan().await[0]["wormhole"], true);
        assert_eq!(
            set_kind(2, added_at, Some("wormhole"), "unknown")
                .await
                .unwrap()
                .status(),
            204
        );
        assert_eq!(read_scan().await, initial);
        let identify = |id: &str| {
            request(2, "PUT", &format!("maps/1/nodes/{home}/signatures"))
                .json(&json!({"previous":first,"ids":first,"wormholes":[id]}))
                .send()
        };
        assert_eq!(identify("BAD-123").await.unwrap().status(), 400);
        assert_eq!(identify("bsb-794").await.unwrap().status(), 204);
        let mut identified = initial[0].clone();
        identified["wormhole"] = json!(true);
        identified["kind"] = json!("wormhole");
        assert_eq!(
            read_scan().await,
            vec![identified.clone(), initial[1].clone()]
        );
        // A data site stays visible when another pilot only has its unresolved ID.
        let identify_site = |id: &str| {
            request(2, "PUT", &format!("maps/1/nodes/{home}/signatures"))
                .json(&json!({"previous":first,"ids":first,"types":{(id):"data"}}))
                .send()
        };
        assert_eq!(identify_site("BAD-123").await.unwrap().status(), 400);
        assert_eq!(identify_site("het-875").await.unwrap().status(), 204);
        let mut data = initial[1].clone();
        data["kind"] = json!("data");
        let resolved = vec![identified.clone(), data];
        assert_eq!(read_scan().await, resolved);
        let paste = |user, body: serde_json::Value| {
            request(user, "PUT", &format!("maps/1/nodes/{home}/signatures"))
                .json(&body)
                .send()
        };
        let restore_sigs = |user, batch: i64| {
            request(
                user,
                "POST",
                &format!("maps/1/nodes/{home}/signatures/undo/{batch}"),
            )
            .send()
        };
        let partial = json!({"previous":first,"ids":["BSB-794"]});
        assert_eq!(paste(1, partial.clone()).await.unwrap().status(), 204);
        assert_eq!(read_scan().await, resolved);
        let mut replace = partial.clone();
        replace["lazy_delete"] = json!(true);
        replace["undo_seconds"] = json!(25);
        assert_eq!(paste(1, replace.clone()).await.unwrap().status(), 400);
        replace["undo_seconds"] = json!(10);
        let deletion = paste(1, replace.clone())
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        let batch_id = deletion["batch"].as_i64().unwrap();
        assert_eq!(deletion["removed"], 1);
        assert_eq!(read_scan().await, vec![identified.clone()]);
        assert_eq!(restore_sigs(2, batch_id).await.unwrap().status(), 404);
        assert_eq!(restore_sigs(3, batch_id).await.unwrap().status(), 404);
        assert_eq!(
            restore_sigs(1, batch_id)
                .await
                .unwrap()
                .json::<usize>()
                .await
                .unwrap(),
            1
        );
        assert_eq!(restore_sigs(1, batch_id).await.unwrap().status(), 404);
        assert_eq!(read_scan().await, resolved);
        // Pasting a missing ID during the grace period restores it once.
        let deletion = paste(1, replace.clone())
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(
            paste(2, json!({"previous":["BSB-794"],"ids":["HET-875"]}))
                .await
                .unwrap()
                .status(),
            204
        );
        assert_eq!(read_scan().await, resolved);
        assert_eq!(
            restore_sigs(1, deletion["batch"].as_i64().unwrap())
                .await
                .unwrap()
                .status(),
            404
        );
        // A later discovery must survive undo and stay the only highlighted ID.
        let deletion = paste(1, replace)
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(
            paste(2, json!({"previous":["BSB-794"],"ids":["NEW-001"]}))
                .await
                .unwrap()
                .status(),
            204
        );
        assert_eq!(
            restore_sigs(1, deletion["batch"].as_i64().unwrap())
                .await
                .unwrap()
                .status(),
            200
        );
        let merged = read_scan().await;
        assert_eq!(merged.len(), 3);
        assert_eq!(merged[1]["kind"], "data");
        assert_eq!(merged[1]["latest_batch"], false);
        assert_eq!(merged[2]["latest_batch"], true);
        let second = ["NEW-001", "BSB-794"];
        assert_eq!(
            scan(2, home, &["BSB-794", "HET-875", "NEW-001"], &second)
                .await
                .unwrap()
                .status(),
            204
        );
        let updated = read_scan().await;
        assert_eq!(updated.len(), 2);
        assert_eq!(updated[1]["id"], "NEW-001");
        assert_eq!(updated[1]["latest_batch"], true);
        identified["latest_batch"] = json!(false);
        assert_eq!(updated[0], identified);
        assert_eq!(scan(1, home, &second, &second).await.unwrap().status(), 204);
        assert_eq!(read_scan().await, updated);
        let clear = |user, previous: &[&str]| {
            request(user, "PUT", &format!("maps/1/nodes/{home}/signatures"))
                .json(&json!({"previous":previous,"ids":[],"clear":true}))
                .send()
        };
        assert_eq!(clear(3, &second).await.unwrap().status(), 404);
        assert_eq!(clear(2, &first).await.unwrap().status(), 409);
        assert_eq!(read_scan().await, updated);
        let remaining = ["BSB-794"];
        assert_eq!(
            scan(2, home, &second, &remaining).await.unwrap().status(),
            204
        );
        assert_eq!(read_scan().await, vec![identified]);
        let deletion = paste(
            2,
            json!({"previous":remaining,"ids":[],"clear":true,"undo_seconds":30}),
        )
        .await
        .unwrap()
        .json::<serde_json::Value>()
        .await
        .unwrap();
        assert!(read_scan().await.is_empty());
        service
            .db(|db| {
                db.execute("UPDATE signature_deletions SET expires_at=0", [])?;
                Ok(())
            })
            .await
            .unwrap();
        assert_eq!(
            restore_sigs(2, deletion["batch"].as_i64().unwrap())
                .await
                .unwrap()
                .status(),
            410
        );
        assert!(read_scan().await.is_empty());
        assert_eq!(scan(1, home, &[], &remaining).await.unwrap().status(), 204);
        assert_eq!(clear(2, &remaining).await.unwrap().status(), 204);
        assert!(read_scan().await.is_empty());
        assert_eq!(clear(2, &remaining).await.unwrap().status(), 409);
        let scores = request(2, "GET", "maps/1/activity")
            .send()
            .await
            .unwrap()
            .json::<Vec<serde_json::Value>>()
            .await
            .unwrap();
        assert_eq!(
            scores.iter().find(|s| s["name"] == "Guest").unwrap()["signatures"],
            3
        );
        assert!(
            scores
                .iter()
                .any(|s| s["name"] == "Creator" && s["signatures"] == 1)
        );
        // After the ID disappears, seeing it again starts a separate discovery.
        assert_eq!(
            scan(1, home, &[], &["HET-875"]).await.unwrap().status(),
            204
        );
        let reused = read_scan().await;
        assert_eq!(reused[0]["id"], "HET-875");
        assert!(reused[0]["kind"].is_null());
        assert_eq!(reused[0]["latest_batch"], true);
        assert_eq!(request(1, "POST", undo).send().await.unwrap().status(), 404);
        assert_eq!(
            request(2, "POST", undo)
                .send()
                .await
                .unwrap()
                .json::<usize>()
                .await
                .unwrap(),
            2
        );
        let other = batch(1, &[31001182])
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        let restore = format!("{history}/{}/restore", other["id"]);
        assert_eq!(
            request(3, "POST", &restore).send().await.unwrap().status(),
            404
        );
        assert_eq!(
            request(2, "DELETE", "maps/1/nodes/31001181")
                .send()
                .await
                .unwrap()
                .status(),
            204
        );
        assert_eq!(
            request(2, "POST", undo)
                .send()
                .await
                .unwrap()
                .json::<usize>()
                .await
                .unwrap(),
            1
        );
        assert_eq!(request(2, "POST", undo).send().await.unwrap().status(), 404);
        assert_eq!(
            request(2, "POST", &restore)
                .send()
                .await
                .unwrap()
                .json::<usize>()
                .await
                .unwrap(),
            1
        );
        check_member_links(&request).await;
        let mut a = ws(1, &origin).await.unwrap().0;
        let mut b = ws(2, &origin).await.unwrap().0;
        let mut second_tab = ws(2, &origin).await.unwrap().0;
        let mut separate = ws_map(3, &origin, 2).await.unwrap().0;
        for socket in [&mut a, &mut b, &mut second_tab, &mut separate] {
            assert_eq!(
                socket.next().await.unwrap().unwrap().to_text().unwrap(),
                "ready"
            );
        }
        let before = request(2, "GET", "maps/1").send().await.unwrap();
        let tag = before.headers()[header::ETAG].clone();
        assert!(edit(1).await.unwrap().status().is_success());
        for socket in [&mut a, &mut b, &mut second_tab] {
            let frame = tokio::time::timeout(Duration::from_secs(2), socket.next())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            assert_eq!(frame.to_text().unwrap(), "map");
        }
        let after = request(2, "GET", "maps/1")
            .header(header::IF_NONE_MATCH, tag)
            .send()
            .await
            .unwrap();
        let tag = after.headers()[header::ETAG].clone();
        assert!(after.text().await.unwrap().contains("Updated"));
        let unchanged = request(2, "GET", "maps/1")
            .header(header::IF_NONE_MATCH, tag.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(unchanged.status(), 304);
        assert_eq!(unchanged.headers()["x-holr-build"], crate::BUILD_ID);
        let page = client.get(&origin).send().await.unwrap();
        assert_eq!(page.headers()["x-holr-build"], crate::BUILD_ID);
        assert!(page.text().await.unwrap().contains(&format!(
            r#"name="holr-build" content="{}""#,
            crate::BUILD_ID
        )));

        // A tab misses several edits while offline. The other readers may
        // receive a coalesced notification, but must see the final revision.
        drop(second_tab);
        let patch = |fields| {
            request(1, "PATCH", "maps/1/nodes/31001181")
                .json(&fields)
                .send()
        };
        let (first, second) = tokio::join!(
            patch(json!({"label":"Final"})),
            patch(json!({"description":"Second field"}))
        );
        assert!(first.unwrap().status().is_success());
        assert!(second.unwrap().status().is_success());
        for socket in [&mut a, &mut b] {
            let frame = tokio::time::timeout(Duration::from_secs(2), socket.next())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            assert_eq!(frame.to_text().unwrap(), "map");
        }
        let mut reconnected = ws(2, &origin).await.unwrap().0;
        assert_eq!(
            reconnected
                .next()
                .await
                .unwrap()
                .unwrap()
                .to_text()
                .unwrap(),
            "ready"
        );
        let mut revision = None;
        for user in [1, 2, 2] {
            let response = request(user, "GET", "maps/1")
                .header(header::IF_NONE_MATCH, tag.clone())
                .send()
                .await
                .unwrap();
            assert_eq!(response.status(), 200);
            let data = response.json::<serde_json::Value>().await.unwrap();
            let node = data["nodes"]
                .as_array()
                .unwrap()
                .iter()
                .find(|n| n["id"] == 31001181)
                .unwrap();
            assert_eq!(node["label"], "Final");
            assert_eq!(node["description"], "Second field");
            assert_eq!(
                revision.get_or_insert(data["revision"].clone()),
                &data["revision"]
            );
        }
        let maps = request(2, "GET", "maps")
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(maps[0]["revision"], revision.unwrap());
        // Both pilots have a tab on a different map. Only the initiating
        // client is excluded, and the outsider must not see either transition.
        service
            .db(|db| {
                db.execute_batch(
                    "INSERT INTO maps(id,name,owner_id) VALUES(3,'Other',1);
                INSERT INTO members VALUES(3,1,'admin'),(3,2,'viewer');",
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let mut sender = ws_map(1, &origin, 3).await.unwrap().0;
        let mut other = ws_map(2, &origin, 3).await.unwrap().0;
        for socket in [&mut sender, &mut other] {
            assert_eq!(
                socket.next().await.unwrap().unwrap().to_text().unwrap(),
                "ready"
            );
        }
        for active in [true, true, false] {
            let response = patch(json!({"rally":active, "rally_client":1}))
                .await
                .unwrap();
            assert_eq!(response.status(), 204);
        }
        for active in [1, 1, 0] {
            let frame = tokio::time::timeout(Duration::from_secs(2), other.next())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            let event: serde_json::Value = serde_json::from_str(frame.to_text().unwrap()).unwrap();
            assert_eq!(
                event,
                json!({"type":"rally","map":1,"map_name":"Hidden",
                "system":31001181,"name":"J164501","actor":"Creator","active":active})
            );
        }
        assert!(
            tokio::time::timeout(Duration::from_millis(100), sender.next())
                .await
                .is_err()
        );
        assert!(
            tokio::time::timeout(Duration::from_millis(100), separate.next())
                .await
                .is_err()
        );
        // A guest has a distinct representation even when an administrator
        // has already populated the shared cache for the same revision.
        assert_eq!(member("guest").await.unwrap().status(), 204);
        assert_eq!(patch(json!({"pinned":true})).await.unwrap().status(), 204);
        let change = |actor, permission: &str| {
            request(actor, "PUT", "maps/1/chain-access")
                .json(&json!({"id":2,"kind":"character","origin":31001181,"permission":permission}))
                .send()
        };
        let read = |actor| request(actor, "GET", "maps/1").send();
        assert_eq!(change(2, "edit").await.unwrap().status(), 403);
        assert_eq!(change(1, "view").await.unwrap().status(), 204);
        let full = read(1)
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        let guest = read(2).await.unwrap();
        let before = guest.headers()[header::ETAG].clone();
        let limited = guest.json::<serde_json::Value>().await.unwrap();
        assert!(
            limited["nodes"].as_array().unwrap().len() < full["nodes"].as_array().unwrap().len()
        );
        assert_eq!(
            read(1)
                .await
                .unwrap()
                .json::<serde_json::Value>()
                .await
                .unwrap(),
            full
        );
        assert_eq!(
            change_system(2, 31001181, json!({"label":"blocked"}))
                .await
                .unwrap()
                .status(),
            403
        );
        assert_eq!(change(1, "edit").await.unwrap().status(), 204);
        assert_eq!(
            change_system(2, 31001181, json!({"label":"visible"}))
                .await
                .unwrap()
                .status(),
            204
        );
        assert_eq!(change(1, "none").await.unwrap().status(), 204);
        let revoked = request(2, "GET", "maps/1")
            .header(header::IF_NONE_MATCH, before)
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        for field in ["nodes", "links", "pilots", "chain_order"] {
            assert_eq!(revoked[field], json!([]));
        }
        // A kill reaches everyone who sees the system, and nobody else on the map.
        let mut creator = ws(1, &origin).await.unwrap().0;
        let mut guest = ws(2, &origin).await.unwrap().0;
        for socket in [&mut creator, &mut guest] {
            assert_eq!(
                socket.next().await.unwrap().unwrap().to_text().unwrap(),
                "ready"
            );
        }
        let live = service.live.clone();
        service
            .db(move |db| {
                live.kill(db, 31001181)?;
                live.kill(db, 31009999)?;
                Ok(())
            })
            .await
            .unwrap();
        let frame = tokio::time::timeout(Duration::from_secs(2), creator.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let event: serde_json::Value = serde_json::from_str(frame.to_text().unwrap()).unwrap();
        assert_eq!(event, json!({"type":"kill","system":31001181}));
        for (name, socket) in [("creator", &mut creator), ("guest", &mut guest)] {
            let extra = tokio::time::timeout(Duration::from_millis(200), socket.next()).await;
            assert!(extra.is_err(), "{name} received {extra:?}");
        }
        drop((creator, guest));
        assert_eq!(
            patch(json!({"rally":true,"rally_client":1}))
                .await
                .unwrap()
                .status(),
            204
        );
        // The account tab can receive a list invalidation, never the private ping.
        let _ = tokio::time::timeout(Duration::from_millis(100), async {
            while let Some(frame) = other.next().await {
                assert_eq!(frame.unwrap().to_text().unwrap(), "list");
            }
        })
        .await;
        assert_eq!(member("admin").await.unwrap().status(), 204);
        assert_eq!(
            request(2, "DELETE", "maps/1")
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        assert!(edit(2).await.unwrap().status().is_success());
        assert_eq!(
            request(2, "DELETE", "maps/1/members/1")
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
        assert_eq!(
            request(1, "DELETE", "maps/1/members/2")
                .send()
                .await
                .unwrap()
                .status(),
            204
        );
        tokio::time::timeout(Duration::from_secs(2), async {
            for socket in [&mut b, &mut reconnected] {
                while socket.next().await.unwrap().unwrap().to_text().unwrap() != "reset" {}
            }
        })
        .await
        .unwrap();
        assert_eq!(
            request(2, "GET", "maps/1")
                .header(header::IF_NONE_MATCH, tag)
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        assert!(ws(2, &origin).await.is_err());
        assert_eq!(pilots().await, [1]);
        // The same restricted map may be reached via the login pilot’s corporation.
        service
            .db(|db| {
                db.execute_batch(
                    "INSERT INTO affiliations VALUES(2,42,unixepoch()+600);
              INSERT INTO corporation_access VALUES(1,42,'Corporation','viewer');",
                )?;
                Ok(())
            })
            .await
            .unwrap();
        assert_eq!(
            request(2, "GET", "maps/1").send().await.unwrap().status(),
            404
        );
        assert_eq!(
            request(2, "PUT", "maps/1/tracked/2")
                .send()
                .await
                .unwrap()
                .status(),
            204
        );
        assert_eq!(pilots().await, [1, 2, 22]);
        assert_eq!(
            request(2, "GET", "maps/1/directory?q=Pilot")
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
        assert_eq!(edit(2).await.unwrap().status(), 204);
        let set_pin = |value: bool| change_system(2, 31001181, json!({"pinned":value}));
        assert_eq!(set_pin(true).await.unwrap().status(), 403);
        let mut socket = ws(2, &origin).await.unwrap().0;
        assert_eq!(
            socket.next().await.unwrap().unwrap().to_text().unwrap(),
            "ready"
        );
        // A pilot already present through a corporation gets a personal grant
        // while their map is open. The same session can now pin a system.
        let before = request(2, "GET", "maps/1").send().await.unwrap();
        assert_eq!(before.headers()["x-map-role"], "viewer");
        let set_tag = || {
            request(2, "PATCH", "maps/1/nodes/31001181")
                .json(&json!({"custom_label":"D31"}))
                .send()
        };
        assert_eq!(member("admin").await.unwrap().status(), 204);
        let update = tokio::time::timeout(Duration::from_secs(2), socket.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(matches!(update.to_text().unwrap(), "list" | "map"));
        let after = request(2, "GET", "maps/1")
            .header(header::IF_NONE_MATCH, &before.headers()[header::ETAG])
            .send()
            .await
            .unwrap();
        assert_eq!(after.status(), 200);
        assert_eq!(after.headers()["x-map-role"], "admin");
        assert_eq!(set_pin(true).await.unwrap().status(), 204);
        assert_eq!(set_tag().await.unwrap().status(), 204);
        let updated = request(1, "GET", "maps/1")
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert!(
            updated["nodes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|node| node["id"] == 31001181 && node["custom_label"] == "D31")
        );
        assert_eq!(
            request(1, "DELETE", "maps/1/members/2")
                .send()
                .await
                .unwrap()
                .status(),
            204
        );
        assert_eq!(set_tag().await.unwrap().status(), 204);
        assert_eq!(set_pin(false).await.unwrap().status(), 403);
        assert_eq!(
            request(1, "PUT", "maps/1/members")
                .json(&json!({"id":42,"kind":"corporation","role":"admin"}))
                .send()
                .await
                .unwrap()
                .status(),
            204
        );
        assert_eq!(set_pin(false).await.unwrap().status(), 204);
        assert_eq!(
            request(1, "DELETE", "maps/1/corporations/42")
                .send()
                .await
                .unwrap()
                .status(),
            204
        );
        tokio::time::timeout(Duration::from_secs(2), async {
            while socket.next().await.unwrap().unwrap().to_text().unwrap() != "reset" {}
        })
        .await
        .unwrap();
        assert_eq!(
            request(2, "GET", "maps/1").send().await.unwrap().status(),
            404
        );
        assert_eq!(edit(2).await.unwrap().status(), 404);
        assert_eq!(
            request(1, "DELETE", "maps/1")
                .send()
                .await
                .unwrap()
                .status(),
            204
        );
        assert_eq!(
            request(1, "GET", "maps/1").send().await.unwrap().status(),
            404
        );
        assert_eq!(
            request(1, "GET", "maps/3").send().await.unwrap().status(),
            200
        );
        service
            .db(|db| {
                for table in ["nodes", "members", "map_events", "tracked"] {
                    let count: i64 = db.query_row(
                        &format!("SELECT count(*) FROM {table} WHERE map_id=1"),
                        [],
                        |r| r.get(0),
                    )?;
                    assert_eq!(count, 0, "{table}");
                }
                Ok(())
            })
            .await
            .unwrap();
        server.abort();
    }
}
