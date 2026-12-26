use serde::Deserialize;
use std::{
    collections::{BTreeMap, HashMap},
    sync::LazyLock,
};

// Generated from the CCP SDE by tools/update-universe.py, except the origin classes:
// CCP does not publish them. Their initial version came from Wanderer Industries
// (MIT, see wormhole-compatibility.LICENSE).
// https://github.com/wanderer-industries/wanderer/blob/9e36a42a880fe197e9af57a51945b5b97e56cb8b/priv/repo/data/wormholes.json
// Special-system IDs use CCP SDE; the Pochven rules also use CCP's v23.02 patch
// notes and the EDENCOM guide to O753 and R327 (edencom.space/guides.php?id=wormholes).
// Total capacity in tonnes: dogma attribute 1383 / 1000.
static COMPATIBILITY: LazyLock<Compatibility> = LazyLock::new(|| {
    serde_json::from_str(include_str!("wormhole-compatibility.json"))
        .expect("invalid wormhole compatibility catalog")
});

#[derive(Deserialize)]
struct Compatibility {
    types: BTreeMap<String, Rule>,
    shattered: Vec<i64>,
    pochven: HashMap<i64, i64>,
}

#[derive(Deserialize)]
struct Rule {
    // CCP SDE, dogma attribute 1382 (wormholeMaxStableTime), in minutes.
    lifetime_minutes: i64,
    total_mass_t: i64,
    // CCP SDE, dogma 1384, converted to tonnes per day.
    #[serde(default)]
    regen_t_per_day: i64,
    from: Vec<String>,
    to: Vec<String>,
    target: Option<i64>,
    origin_systems: Option<Vec<i64>>,
}

pub fn lifetime_minutes(code: &str) -> Option<i64> {
    COMPATIBILITY
        .types
        .get(code)
        .map(|rule| rule.lifetime_minutes)
}

pub fn total_mass(code: &str) -> Option<i64> {
    COMPATIBILITY.types.get(code).map(|rule| rule.total_mass_t)
}

pub fn regeneration(code: &str) -> i64 {
    COMPATIBILITY
        .types
        .get(code)
        .map_or(0, |rule| rule.regen_t_per_day)
}

pub struct Endpoint {
    pub id: i64,
    pub class: String,
}

impl Endpoint {
    fn matches(&self, classes: &[String]) -> bool {
        let class = match self.class.as_str() {
            "C12" => "thera",
            "C14" => "sentinel",
            "C15" => "barbican",
            "C16" => "vidette",
            "C17" => "conflux",
            "C18" => "redoubt",
            "POCH" => "pochven",
            class => class,
        };
        classes.iter().any(|entry| {
            entry.eq_ignore_ascii_case(class)
                || (entry == "drifter"
                    && matches!(self.class.as_str(), "C14" | "C15" | "C16" | "C17" | "C18"))
                || (entry
                    .strip_suffix("-shattered")
                    .is_some_and(|base| base.eq_ignore_ascii_case(class))
                    && COMPATIBILITY.shattered.binary_search(&self.id).is_ok())
        })
    }
}

impl Rule {
    fn allows(&self, code: &str, from: &Endpoint, to: &Endpoint) -> bool {
        from.matches(&self.from)
            && to.matches(&self.to)
            && self.target.is_none_or(|target| target == to.id)
            && self
                .origin_systems
                .as_ref()
                .is_none_or(|ids| ids.binary_search(&from.id).is_ok())
            && (!matches!(code, "I078" | "L687" | "O546")
                || COMPATIBILITY.pochven.get(&from.id) != COMPATIBILITY.pochven.get(&to.id))
    }
}

pub fn types_between(from: &Endpoint, to: &Endpoint) -> Vec<&'static str> {
    COMPATIBILITY
        .types
        .iter()
        .filter_map(|(code, rule)| rule.allows(code, from, to).then_some(code.as_str()))
        .collect()
}

pub fn compatible(code: &str, side: &str, a: &Endpoint, b: &Endpoint) -> bool {
    COMPATIBILITY
        .types
        .get(code)
        .is_some_and(|rule| match side {
            "outbound" => rule.allows(code, a, b),
            "inbound" => rule.allows(code, b, a),
            _ => rule.allows(code, a, b) || rule.allows(code, b, a),
        })
}
