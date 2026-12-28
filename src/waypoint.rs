use std::{sync::Arc, time::Duration};

use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension};
use serde::Deserialize;
use tokio::sync::Mutex;

use crate::{Api, App, Error, auth, maps, now};

const RECONNECT: Error = Error(
    StatusCode::PRECONDITION_REQUIRED,
    "Повторно войдите этим персонажем через EVE",
);
const OFFLINE: Error = Error(StatusCode::CONFLICT, "Персонаж не в игре");

pub struct Access {
    secret: Vec<u8>,
    token: String,
    expires: i64,
}

pub type Cache = moka::sync::Cache<(i64, i64), Arc<Mutex<Option<Access>>>>;

pub fn cache() -> Cache {
    Cache::builder()
        .max_capacity(1024)
        .time_to_idle(Duration::from_secs(1200))
        .build()
}

// Only grants from before the combined SSO flow have their own refresh token.
fn aad(user: i64, id: i64) -> Vec<u8> {
    format!("waypoint:{user}:{id}").into_bytes()
}

pub fn check_character(db: &Connection, user: i64, id: i64) -> Api<()> {
    db.query_row(
        "SELECT 1 FROM account_characters WHERE user_id=? AND character_id=?",
        (user, id),
        |_| Ok(()),
    )
    .optional()?
    .ok_or(Error::NOT_FOUND)
}

async fn forget(app: &App, user: i64, id: i64, grant: Grant) -> Api<()> {
    app.db(move |db| {
        let (secret, character) = match grant {
            Grant::Standard(key) => (Vec::new(), Some(key)),
            Grant::Legacy(key) => (key, None),
        };
        db.execute(
            "DELETE FROM waypoint_grants WHERE user_id=?1 AND character_id=?2 AND secret=?3
             AND (?4 IS NULL OR EXISTS (SELECT 1 FROM characters WHERE id=?2 AND secret=?4))",
            (user, id, secret, character),
        )?;
        Ok(())
    })
    .await
}

#[derive(Debug, PartialEq)]
enum Grant {
    Standard(Vec<u8>),
    Legacy(Vec<u8>),
}

fn grant(db: &Connection, user: i64, id: i64, map: i64, system: i64) -> Api<Grant> {
    maps::permissions::Scope::load(db, map, user)?.node(system, false)?;
    db.query_row(
        "SELECT 1 FROM visible_nodes WHERE map_id=? AND system_id=?",
        (map, system),
        |_| Ok(()),
    )
    .optional()?
    .ok_or(Error::NOT_FOUND)?;
    pilot_grant(db, user, id)
}

fn pilot_grant(db: &Connection, user: i64, id: i64) -> Api<Grant> {
    let (online, secret, character): (bool, Option<Vec<u8>>, Vec<u8>) = db
        .query_row(
            "SELECT c.online IS 1 AND c.status='ok', w.secret, c.secret
         FROM account_characters a JOIN characters c ON c.id=a.character_id
         LEFT JOIN waypoint_grants w ON w.user_id=a.user_id AND w.character_id=a.character_id
         WHERE a.user_id=? AND a.character_id=?",
            (user, id),
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .ok_or(Error::NOT_FOUND)?;
    if !online {
        return Err(OFFLINE);
    }
    let key = secret.ok_or(RECONNECT)?;
    Ok(if key.is_empty() {
        Grant::Standard(character)
    } else {
        Grant::Legacy(key)
    })
}

#[derive(Deserialize)]
pub struct Input {
    character_id: i64,
    // Older tabs offer "add waypoint". Only an explicit destination action
    // from the new menu may clear a pilot's existing route.
    #[serde(default)]
    replace_route: bool,
}

#[derive(Deserialize)]
pub struct RouteInput {
    character_id: i64,
    replace_route: bool,
    via: Vec<i64>,
}

impl RouteInput {
    fn points(mut self, destination: i64) -> Api<Vec<i64>> {
        if !self.replace_route
            || self.via.len() > 24
            || (!self.via.is_empty() && !maps::TRADE_HUBS.contains(&destination))
        {
            return Err(Error::BAD);
        }
        let mut seen = std::collections::HashSet::from([destination]);
        if self
            .via
            .iter()
            .any(|id| !(30_000_000..31_000_000).contains(id) || !seen.insert(*id))
        {
            return Err(Error::BAD);
        }
        self.via.push(destination);
        Ok(self.via)
    }
}

// Personal destinations and public Thera entrances need not be nodes on the map.
// Validate every system against the SDE before replacing anything in EVE.
pub async fn route(
    State(app): State<App>,
    Path((map, system)): Path<(i64, i64)>,
    headers: HeaderMap,
    Json(input): Json<RouteInput>,
) -> Api<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    let id = input.character_id;
    let points = input.points(system)?;
    let permission = move |db: &mut Connection| {
        maps::access(db, map, user, maps::Role::Guest)?;
        pilot_grant(db, user, id)
    };
    for &point in &points {
        app.eve.system(point).await?;
    }
    send(&app, user, id, permission, points, true).await
}

pub async fn add(
    State(app): State<App>,
    Path((map, system)): Path<(i64, i64)>,
    headers: HeaderMap,
    Json(input): Json<Input>,
) -> Api<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    let id = input.character_id;
    let permission = move |db: &mut Connection| grant(db, user, id, map, system);
    send(
        &app,
        user,
        id,
        permission,
        vec![system],
        input.replace_route,
    )
    .await
}

async fn send(
    app: &App,
    user: i64,
    id: i64,
    permission: impl FnOnce(&mut Connection) -> Api<Grant> + Send + 'static,
    points: Vec<i64>,
    replace: bool,
) -> Api<StatusCode> {
    let sso = app.sso.as_ref().ok_or(Error::NOT_FOUND)?;
    let slot = sso.waypoints.get_with((user, id), Default::default);
    let mut access = slot
        .try_lock()
        .map_err(|_| Error(StatusCode::CONFLICT, "Waypoint уже отправляется"))?;
    let (token, credential) = match app.db(permission).await? {
        Grant::Standard(mut key) => {
            *access = None;
            match sso.character_token(app, id, &mut key).await {
                Ok(token) => (token, Grant::Standard(key)),
                Err(error) if error.0 == StatusCode::UNAUTHORIZED => {
                    forget(app, user, id, Grant::Standard(key)).await?;
                    return Err(RECONNECT);
                }
                Err(error) => return Err(error),
            }
        }
        Grant::Legacy(secret) => legacy_token(app, sso, user, id, secret, &mut access).await?,
    };
    // Hold the pilot lock through the whole ordered sequence. ESI cannot undo
    // a successful first call if a later append fails.
    for (index, (system, clear)) in ordered_points(points, replace).enumerate() {
        let result = post_point(&app.eve, system, &token, clear).await;
        if let Err(error) = result {
            if error.0 == RECONNECT.0 {
                *access = None;
                forget(app, user, id, credential).await?;
            }
            if index > 0 {
                return Err(Error(
                    error.0,
                    "Маршрут задан частично. Проверьте точки в EVE",
                ));
            }
            return Err(error);
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

fn ordered_points(points: Vec<i64>, replace: bool) -> impl Iterator<Item = (i64, bool)> {
    points
        .into_iter()
        .enumerate()
        .map(move |(i, id)| (id, replace && i == 0))
}

async fn post_point(eve: &crate::eve::Eve, system: i64, token: &str, replace: bool) -> Api<()> {
    let response = request(eve, system, token, replace)?
        .send()
        .await
        .map_err(|_| Error::UPSTREAM)?;
    eve.note_esi(&response);
    match response.status() {
        StatusCode::NO_CONTENT => Ok(()),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(RECONNECT),
        StatusCode::BAD_REQUEST | StatusCode::NOT_FOUND | StatusCode::CONFLICT => {
            Err(Error(StatusCode::CONFLICT, "EVE отклонила назначение"))
        }
        _ => Err(Error::UPSTREAM),
    }
}

async fn legacy_token(
    app: &App,
    sso: &auth::Sso,
    user: i64,
    id: i64,
    mut secret: Vec<u8>,
    access: &mut Option<Access>,
) -> Api<(Arc<str>, Grant)> {
    if !access
        .as_ref()
        .is_some_and(|a| a.secret == secret && a.expires > now() + 30)
    {
        let key = aad(user, id);
        let refresh = sso.decrypt(&key, &secret)?;
        let tokens = match sso.refresh(&app.eve.http, &refresh).await {
            Ok(tokens) => tokens,
            Err(error) if error.0 == StatusCode::UNAUTHORIZED => {
                forget(app, user, id, Grant::Legacy(secret)).await?;
                *access = None;
                return Err(RECONNECT);
            }
            Err(error) => return Err(error),
        };
        if let Some(new) = tokens.refresh_token.filter(|s| *s != refresh) {
            let rotated = sso.encrypt(&key, &new)?;
            secret = app.db(move |db| {
                let changed = db.execute(
                    "UPDATE waypoint_grants SET secret=? WHERE user_id=? AND character_id=? AND secret=?",
                    (&rotated, user, id, secret),
                )?;
                if changed == 0 { return Err(RECONNECT); }
                Ok(rotated)
            }).await?;
        }
        *access = Some(Access {
            secret,
            token: tokens.access_token,
            expires: now() + tokens.expires_in,
        });
    }
    let cached = access.as_ref().ok_or(Error::INTERNAL)?;
    Ok((
        Arc::from(cached.token.as_str()),
        Grant::Legacy(cached.secret.clone()),
    ))
}

fn request(
    eve: &crate::eve::Eve,
    system: i64,
    token: &str,
    replace_route: bool,
) -> Api<reqwest::RequestBuilder> {
    Ok(eve
        .esi(reqwest::Method::POST, "/ui/autopilot/waypoint")?
        .bearer_auth(token)
        .query(&[("destination_id", system)])
        .query(&[
            ("add_to_beginning", false),
            ("clear_other_waypoints", replace_route),
        ]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waypoint_access_is_per_profile_and_requires_own_online_pilot_and_visible_system() -> Api<()>
    {
        let db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch(
            "INSERT INTO users(id,name,owner_hash) VALUES(1,'Main','a'),(2,'Alt','b'),(3,'Other','c');
             INSERT INTO maps(id,name,owner_id) VALUES(1,'Map',3);
             INSERT INTO members VALUES(1,1,'viewer'),(1,2,'admin');
             INSERT INTO characters(id,user_id,name,secret,online,status) VALUES
                (2,1,'Alt',X'',1,'ok'),(3,3,'Other',X'',1,'ok');
             INSERT INTO login_characters VALUES(2);
             INSERT INTO nodes(map_id,system_id,name,security,class,ordinal)
                VALUES(1,30000142,'Jita',0.9,'HS',1);"
        )?;
        let (sso, _) = auth::test_sessions(&db, "http://localhost");
        let key = sso.encrypt(&aad(1, 2), "test")?;
        assert!(sso.decrypt(&aad(2, 2), &key).is_err());
        assert!(sso.open(2, &key).is_err());
        db.execute("INSERT INTO waypoint_grants VALUES(2,1,?)", [&key])?;
        assert_eq!(grant(&db, 1, 2, 1, 30000142)?, Grant::Legacy(key));
        db.execute("UPDATE waypoint_grants SET secret=X''", [])?;
        assert_eq!(grant(&db, 1, 2, 1, 30000142)?, Grant::Standard(vec![]));
        assert_eq!(grant(&db, 2, 2, 1, 30000142).unwrap_err().0, RECONNECT.0);
        assert!(grant(&db, 1, 3, 1, 30000142).is_err());
        assert!(grant(&db, 1, 2, 1, 30000143).is_err());
        assert!(grant(&db, 1, 2, 2, 30000142).is_err());
        db.execute("UPDATE characters SET online=0 WHERE id=2", [])?;
        assert_eq!(grant(&db, 1, 2, 1, 30000142).unwrap_err().0, OFFLINE.0);
        Ok(())
    }

    #[test]
    fn only_trade_hubs_accept_ordered_kspace_entrances() {
        let input = |via: Vec<i64>| RouteInput {
            character_id: 1,
            replace_route: true,
            via,
        };
        let jita = 30000142;
        assert_eq!(
            input(vec![30002734, 30001402]).points(jita).unwrap(),
            [30002734, 30001402, jita]
        );
        assert_eq!(input(vec![]).points(30002734).unwrap(), [30002734]);
        assert!(input(vec![30001402]).points(30002734).is_err());
        assert!(input(vec![31000005]).points(jita).is_err());
        assert!(input(vec![jita]).points(jita).is_err());
        assert!(input(vec![30002734, 30002734]).points(jita).is_err());
    }

    #[test]
    fn only_first_point_clears_the_previous_route() {
        let points = vec![30002734, 30001402, 30000142];
        assert_eq!(
            ordered_points(points.clone(), true).collect::<Vec<_>>(),
            [(30002734, true), (30001402, false), (30000142, false)]
        );
        assert!(ordered_points(points, false).all(|(_, clear)| !clear));
    }

    #[tokio::test]
    async fn destination_replaces_the_route_only_on_explicit_request() -> Api<()> {
        let eve = crate::eve::Eve::new().unwrap();
        let destination: Input =
            serde_json::from_str(r#"{"character_id":2,"replace_route":true}"#).unwrap();
        let req = request(&eve, 30000142, "dummy", destination.replace_route)?
            .build()
            .unwrap();
        assert_eq!(req.method(), reqwest::Method::POST);
        assert_eq!(req.url().path(), "/ui/autopilot/waypoint");
        assert_eq!(req.headers()["authorization"], "Bearer dummy");
        assert_eq!(
            req.url().query(),
            Some("destination_id=30000142&add_to_beginning=false&clear_other_waypoints=true")
        );
        let legacy: Input = serde_json::from_str(r#"{"character_id":2}"#).unwrap();
        assert!(!legacy.replace_route);
        let append = request(&eve, 30000142, "dummy", false)?.build().unwrap();
        assert_eq!(
            append.url().query(),
            Some("destination_id=30000142&add_to_beginning=false&clear_other_waypoints=false")
        );
        Ok(())
    }
}
