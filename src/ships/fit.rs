//! Optional, user-initiated fit import. The only persisted ESI data here is the
//! independent encrypted consent. Never replace the location tracker's grant.
use super::current;
use crate::{Api, App, Error, auth};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock},
};

pub const SCOPES: [&str; 3] = [
    "esi-assets.read_assets.v1",
    "esi-skills.read_skills.v1",
    "esi-clones.read_implants.v1",
];
const AUTHORIZE: Error = Error(
    StatusCode::PRECONDITION_REQUIRED,
    "Разрешите чтение фита в EVE",
);
type ImportLocks = moka::sync::Cache<(i64, i64), Arc<tokio::sync::Mutex<()>>>;
static IMPORTS: LazyLock<ImportLocks> = LazyLock::new(|| ImportLocks::new(1024));

pub fn aad(owner: i64, id: i64) -> Vec<u8> {
    format!("fit:{owner}:{id}").into_bytes()
}

#[derive(Deserialize, Clone, Copy)]
pub struct Request {
    ship_item_id: i64,
    ship_type_id: i64,
}

#[derive(Deserialize)]
struct Asset {
    location_id: i64,
    location_flag: String,
    type_id: i64,
}
#[derive(Deserialize)]
struct Skills {
    skills: Vec<Skill>,
}
#[derive(Deserialize)]
struct Skill {
    skill_id: i64,
    active_skill_level: u8,
}

async fn get<T: serde::de::DeserializeOwned>(
    app: &App,
    id: i64,
    token: &str,
    path: &str,
) -> Api<(T, u32)> {
    let res = app
        .eve
        .esi(reqwest::Method::GET, &format!("/characters/{id}/{path}"))?
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| Error::UPSTREAM)?;
    app.eve.note_esi(&res);
    match res.status() {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => return Err(AUTHORIZE),
        StatusCode::OK => {}
        _ => return Err(Error::UPSTREAM),
    }
    let pages = res
        .headers()
        .get("x-pages")
        .and_then(|v| v.to_str().ok()?.parse().ok())
        .unwrap_or(1);
    Ok((res.json().await.map_err(|_| Error::UPSTREAM)?, pages))
}

async fn fitted(app: &App, id: i64, token: &str, item: i64) -> Api<Vec<i64>> {
    let mut modules = vec![];
    let mut page = 1;
    loop {
        let (assets, pages) =
            get::<Vec<Asset>>(app, id, token, &format!("assets?page={page}")).await?;
        for asset in assets {
            if asset.location_id == item
                && ["LoSlot", "MedSlot", "HiSlot", "RigSlot", "SubSystemSlot"]
                    .iter()
                    .any(|s| asset.location_flag.starts_with(s))
            {
                modules.push(asset.type_id);
            }
        }
        if page >= pages {
            break;
        }
        page += 1;
    }
    Ok(modules)
}

pub async fn read(
    State(app): State<App>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Json(req): Json<Request>,
) -> Api<Json<Value>> {
    let user = auth::user(&app, &headers).await?;
    let sso = app.sso.as_ref().ok_or(Error::NOT_FOUND)?;
    let lock = IMPORTS.get_with((user, id), Default::default);
    let _guard = lock
        .try_lock()
        .map_err(|_| Error(StatusCode::CONFLICT, "Фит уже загружается"))?;
    let secret: Vec<u8> = app
        .db(move |db| {
            current(db, user, id, req.ship_item_id, req.ship_type_id)?;
            db.query_row(
                "SELECT secret FROM fit_grants WHERE character_id=? AND user_id=?",
                (id, user),
                |r| r.get(0),
            )
            .optional()?
            .ok_or(AUTHORIZE)
        })
        .await?;
    let key = aad(user, id);
    let refresh = sso.decrypt(&key, &secret)?;
    let tokens = sso.refresh(&app.eve.http, &refresh).await.map_err(|err| {
        if err.0 == StatusCode::UNAUTHORIZED {
            AUTHORIZE
        } else {
            err
        }
    })?;
    if let Some(new) = tokens.refresh_token.filter(|s| s != &refresh) {
        let rotated = sso.encrypt(&key, &new)?;
        app.db(move |db| {
            if db.execute(
                "UPDATE fit_grants SET secret=? WHERE character_id=? AND user_id=? AND secret=?",
                (rotated, id, user, secret),
            )? == 0
            {
                return Err(AUTHORIZE);
            }
            Ok(())
        })
        .await?;
    }
    let token = &tokens.access_token;
    let (modules, (skills, _), (implants, _)) = tokio::try_join!(
        fitted(&app, id, token, req.ship_item_id),
        get::<Skills>(&app, id, token, "skills"),
        get::<Vec<i64>>(&app, id, token, "implants"),
    )?;
    app.db(move |db| current(db, user, id, req.ship_item_id, req.ship_type_id))
        .await?;
    let levels = skills
        .skills
        .into_iter()
        .map(|s| (s.skill_id, s.active_skill_level))
        .collect();
    Ok(Json(estimate(
        req.ship_type_id,
        &modules,
        &implants,
        &levels,
    )?))
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Entry {
    base: Option<[f64; 4]>,
    prop: f64,
    advanced: Vec<i64>,
    levels: Vec<i64>,
    // Target attribute, Dogma operator, source group * 10000 + attribute, value.
    mods: Vec<(i64, u8, i64, f64)>,
    penalized: bool,
}
static DATA: LazyLock<HashMap<i64, Entry>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("modifiers.json")).expect("generated SDE travel data")
});

#[derive(Default)]
struct Stat {
    add: f64,
    mult: Vec<f64>,
    stack: Vec<f64>,
}
impl Stat {
    fn apply(&mut self, op: u8, value: f64, penalized: bool) {
        if op == 2 {
            self.add += value;
            return;
        }
        let factor = if op == 6 { 1. + value / 100. } else { value };
        if penalized {
            self.stack.push(factor)
        } else {
            self.mult.push(factor)
        }
    }
    fn value(&mut self, base: f64) -> f64 {
        let mut result = (base + self.add) * self.mult.iter().product::<f64>();
        self.stack
            .sort_by(|a, b| (b - 1.).abs().total_cmp(&(a - 1.).abs()));
        let mut rank = [0., 0.];
        for &factor in &self.stack {
            let i = &mut rank[usize::from(factor > 1.)];
            result *= 1. + (factor - 1.) * (-(*i / 2.67_f64).powi(2)).exp();
            *i += 1.;
        }
        result
    }
}

fn estimate(hull: i64, modules: &[i64], implants: &[i64], skills: &HashMap<i64, u8>) -> Api<Value> {
    let ship = DATA.get(&hull).ok_or(Error::NOT_FOUND)?;
    let [base, agility, warp, velocity] = ship.base.ok_or(Error::NOT_FOUND)?;
    let mut levels = HashMap::new();
    let mut items = vec![(ship, 1.)];
    for (&id, &level) in skills {
        if let Some(skill) = DATA.get(&id) {
            for &target in &skill.levels {
                levels.insert(target, level as f64);
            }
            items.push((skill, level as f64));
        }
    }
    // Hot assumes a single active drive with the largest mass addition.
    let mut max_prop = 0f64;
    for id in modules.iter().chain(implants) {
        if let Some(item) = DATA.get(id) {
            items.push((item, 1.));
            max_prop = max_prop.max(item.prop);
        }
    }
    let mut bonus = HashMap::<i64, Stat>::new();
    let mut stats = HashMap::<i64, Stat>::new();
    // Adjust plate mass, rig drawbacks, implant sets and skill-dependent bonuses first.
    for groups in [true, false] {
        for (item, level) in &items {
            for &(target, op, source, amount) in &item.mods {
                if (target >= 10000) != groups {
                    continue;
                }
                let mut value = amount * level * levels.get(&(source % 10000)).unwrap_or(&1.);
                if groups {
                    bonus.entry(target).or_default().apply(op, value, false);
                } else {
                    if let Some(modifier) = bonus.get_mut(&source) {
                        value = modifier.value(value);
                    }
                    stats
                        .entry(target)
                        .or_default()
                        .apply(op, value, item.penalized);
                }
            }
        }
    }
    let mut inertia = stats.entry(70).or_default().value(agility);
    for id in &ship.advanced {
        inertia *= 1. - 0.05 * f64::from(*skills.get(id).unwrap_or(&0));
    }
    let mass = stats.entry(4).or_default();
    let cold = mass.value(base);
    let hot = (max_prop > 0.).then(|| (mass.value(base + max_prop) / 1000.).round() as i64);
    let round = |x: f64| (x * 1000.).round() / 1000.;
    Ok(json!({
        "mass_t": (cold / 1000.).round().max(1.) as i64,
        "hot_mass_t": hot,
        "align": round(4_f64.ln() * cold * inertia / 1e6),
        "speed": round(stats.entry(600).or_default().value(warp)),
        "velocity": round(stats.entry(37).or_default().value(velocity)),
        "modules": modules.len(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn plate_skill_propulsion_and_higgs_are_applied_in_order() -> Api<()> {
        let empty = HashMap::new();
        let archon = estimate(23757, &[41253], &[], &empty)?;
        assert_eq!(archon["mass_t"], 1260000);
        assert_eq!(archon["hot_mass_t"], 1760000);
        let praxis = estimate(
            47466,
            &[34306, 20353, 12084],
            &[],
            &HashMap::from([(33078, 4)]),
        )?;
        assert_eq!(praxis["mass_t"], 180000);
        assert_eq!(praxis["hot_mass_t"], 280000);
        assert!(estimate(47466, &[], &[], &empty)?["hot_mass_t"].is_null());
        Ok(())
    }

    #[test]
    fn archon_hot_mass_uses_the_largest_drive_once() -> Api<()> {
        let skills = HashMap::from([(33078, 4)]);
        // 500MN MWD adds 50 kt. The 50000MN MWD and 10000MN AB each add 500 kt.
        for [a, b, c] in [[35662, 41249, 41236], [41236, 41249, 35662]] {
            let fit = [
                33983, 40348, 33983, 33983, 2605, 2605, 2605, a, b, 41486, c, 11577, 16477, 17938,
                31163, 31163, 31163,
            ];
            let archon = estimate(23757, &fit, &[], &skills)?;
            assert_eq!(archon["mass_t"], 1_324_000);
            assert_eq!(archon["hot_mass_t"], 1_824_000);
        }
        Ok(())
    }

    #[test]
    fn travel_modifiers_include_skills_implants_and_stacking_penalties() -> Api<()> {
        let hull = estimate(47466, &[], &[], &HashMap::new())?;
        let fit = estimate(
            47466,
            &[1405, 1405],
            &[33516, 33529],
            &HashMap::from([(3453, 5), (3449, 4)]),
        )?;
        assert_eq!(fit["velocity"], 90.);
        assert_eq!(fit["speed"], 3.059);
        let ratio = fit["align"].as_f64().unwrap() / hull["align"].as_f64().unwrap();
        assert!((ratio - 0.75 * 0.8 * (1. - 0.2 * 0.869)).abs() < 0.001);
        Ok(())
    }
}
