use super::{SDE, upstream};
use crate::{Api, App, Error, auth};
use axum::{
    Json,
    extract::{Path, State},
    http::HeaderMap,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Deserialize)]
struct Dogma {
    #[serde(rename = "dogmaAttributes")]
    attributes: Vec<Attribute>,
}

#[derive(Deserialize)]
struct Attribute {
    #[serde(rename = "attributeID")]
    id: i64,
    value: f64,
}

#[derive(Clone, Serialize)]
pub struct Hull {
    mass_t: i64,
    speed: f64,
    align: f64,
    velocity: f64,
}

impl Dogma {
    fn hull(&self, tonnes: i64) -> Option<Hull> {
        let attr = |id| {
            self.attributes
                .iter()
                .find(|a| a.id == id && a.value > 0.0)
                .map(|a| a.value)
        };
        // Base warp speed, warp speed multiplier, agility and max velocity.
        Some(Hull {
            mass_t: tonnes,
            speed: attr(1281).unwrap_or(1.0) * attr(600)?,
            align: 4_f64.ln() * tonnes as f64 * attr(70)? / 1000.0,
            velocity: attr(37)?,
        })
    }
}

pub async fn hull(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Api<Json<Hull>> {
    let user = auth::user(&app, &headers).await?;
    let available: bool = app
        .db(move |db| {
            Ok(db.query_row(
                "SELECT EXISTS(SELECT 1 FROM account_characters a JOIN characters c ON c.id=a.character_id
                 WHERE a.user_id=? AND c.ship_type_id=?)",
                (user, id),
                |r| r.get(0),
            )?)
        })
        .await?;
    if !available {
        return Err(Error::NOT_FOUND);
    }
    let eve = &app.eve;
    let hull = eve
        .travel
        .try_get_with(id, async {
            let tonnes = eve
                .ship(id)
                .await?
                .mass_t
                .filter(|&t| t > 0)
                .ok_or(Error::NOT_FOUND)?;
            let _permit = eve
                .public_slots
                .acquire()
                .await
                .map_err(|_| Error::INTERNAL)?;
            let dogma: Dogma = eve
                .http
                .get(format!("{SDE}/typeDogma/{id}.json"))
                .send()
                .await
                .map_err(upstream)?
                .error_for_status()
                .map_err(upstream)?
                .json()
                .await
                .map_err(upstream)?;
            dogma.hull(tonnes).ok_or(Error::NOT_FOUND)
        })
        .await
        .map_err(|e: Arc<Error>| (*e).clone())?;
    Ok(Json(hull))
}

#[test]
fn base_hull_time_uses_tonnes_and_agility() {
    let dogma: Dogma = serde_json::from_str(
        r#"{"dogmaAttributes":[
        {"attributeID":600,"value":5},{"attributeID":1281,"value":1},
        {"attributeID":70,"value":4.142},{"attributeID":37,"value":330}]}"#,
    )
    .unwrap();
    let hull = dogma.hull(1271).unwrap();
    assert_eq!(hull.mass_t, 1271);
    assert_eq!(hull.speed, 5.0);
    assert_eq!(hull.velocity, 330.0);
    assert!((hull.align - 7.30).abs() < 0.01);
    assert!(Dogma { attributes: vec![] }.hull(1271).is_none());
}
