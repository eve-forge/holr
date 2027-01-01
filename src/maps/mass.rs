//! Remaining wormhole mass. The real capacity differs from the catalog by up to
//! 10%, so the jump log alone cannot tell the exact state near a threshold.
//! Each state a pilot reports from the game narrows that range.
use super::{Api, Connection};
use serde::Serialize;
use std::collections::HashMap;

pub(super) struct Check {
    state: String,
    passed_t: i64,
}

#[derive(Debug, PartialEq, Serialize)]
pub(super) struct Estimate {
    // Mass spent so far. Includes jumps missing from the log once a pilot's
    // observation proves that there were some.
    used_t: i64,
    // The hole collapses when used_t reaches a value within this range.
    capacity_t: [i64; 2],
    // The log fits several states. Only a look at the hole can tell.
    ask: bool,
}

fn rank(state: &str) -> usize {
    match state {
        "critical" => 2,
        "reduced" => 1,
        _ => 0,
    }
}

// Capacities at which a hole with this much mass spent shows the state.
fn capacities(state: &str, used: i64) -> [i64; 2] {
    match state {
        "critical" => [used, used * 10 / 9],
        "reduced" => [used * 10 / 9, used * 2],
        _ => [used * 2, i64::MAX],
    }
}

// Returns the state to show and the estimate behind it. nominal is the range of
// catalog capacities that fit the hole.
pub(super) fn estimate(
    nominal: [i64; 2],
    passed: i64,
    stored: &str,
    checks: &[Check],
) -> (&'static str, Estimate) {
    let [min, max] = nominal;
    let mut offset = 0;
    let [mut low, mut high] = [min * 9 / 10, max * 11 / 10];
    for check in checks {
        let [from, to] = capacities(&check.state, check.passed_t + offset);
        if low.max(from) < high.min(to) {
            (low, high) = (low.max(from), high.min(to));
            continue;
        }
        // The log misses jumps or overstates them. Trust what the pilot saw and
        // pick the spent mass that covers every remainder possible in this state.
        let used = match rank(&check.state) {
            2 => max * 99 / 100,
            1 => max * 55 / 100,
            _ => min * 45 / 100,
        };
        offset = used - check.passed_t;
        [low, high] = capacities(&check.state, used);
        high = high.min(max * 11 / 10 + if rank(&check.state) == 0 { used } else { 0 });
    }
    let mut used = passed + offset;
    if used >= high {
        // Still open although the log says it should be gone.
        used = max * 99 / 100;
        [low, high] = capacities("critical", used);
    }
    low = low.max(used);

    // Scouts barely change the mass, so an answer stays valid after them.
    let answered = checks
        .last()
        .filter(|check| passed - check.passed_t < max / 100);
    let possible = ["fresh", "reduced", "critical"]
        .into_iter()
        .filter(|state| {
            let [from, to] = capacities(state, used);
            low.max(from) < high.min(to)
        })
        .count();
    let likely = max.clamp(low, high);
    let computed = if used * 10 > likely * 9 {
        2
    } else {
        usize::from(used * 2 > likely)
    };
    let shown = answered.map_or(computed.max(rank(stored)), |check| rank(&check.state));
    (
        ["fresh", "reduced", "critical"][shown],
        Estimate {
            used_t: used,
            capacity_t: [low, high],
            ask: answered.is_none() && possible > 1,
        },
    )
}

pub(super) fn load(db: &Connection, map: i64) -> Api<HashMap<i64, Vec<Check>>> {
    let mut stmt = db.prepare_cached(
        "SELECT c.link_id,c.state,(SELECT COALESCE(SUM(p.mass_t),0) FROM passages p
            WHERE p.link_id=c.link_id AND p.id<=c.passage_id)
         FROM visible_links l JOIN mass_checks c ON c.link_id=l.id
         WHERE l.map_id=? ORDER BY c.link_id,c.passage_id",
    )?;
    let mut checks = HashMap::<i64, Vec<Check>>::new();
    let mut rows = stmt.query([map])?;
    while let Some(row) = rows.next()? {
        checks.entry(row.get(0)?).or_default().push(Check {
            state: row.get(1)?,
            passed_t: row.get(2)?,
        });
    }
    Ok(checks)
}

pub(super) fn observe(db: &Connection, link: i64, state: &str) -> rusqlite::Result<()> {
    db.prepare_cached(
        "INSERT INTO mass_checks(link_id,passage_id,state)
         SELECT id,(SELECT COALESCE(MAX(p.id),0) FROM passages p WHERE p.link_id=links.id),?2
         FROM links WHERE id=?1 AND kind<>'gate' AND ?2 IN ('fresh','reduced','critical')
         ON CONFLICT(link_id,passage_id) DO UPDATE SET state=excluded.state",
    )?
    .execute((link, state))?;
    Ok(())
}

// Older versions stored only the state itself. Assume it was seen after the last jump.
pub(super) fn migrate(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "INSERT INTO mass_checks(link_id,passage_id,state)
         SELECT id,(SELECT COALESCE(MAX(p.id),0) FROM passages p WHERE p.link_id=l.id),mass_state
         FROM links l WHERE kind<>'gate' AND mass_state IN ('reduced','critical')
            AND NOT EXISTS (SELECT 1 FROM mass_checks c WHERE c.link_id=l.id);",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const H900: [i64; 2] = [3_000_000, 3_000_000];

    fn run(passed: i64, checks: &[(&str, i64)]) -> (&'static str, Estimate) {
        let checks: Vec<_> = checks
            .iter()
            .map(|&(state, passed_t)| Check {
                state: state.into(),
                passed_t,
            })
            .collect();
        estimate(H900, passed, "fresh", &checks)
    }

    #[test]
    fn asks_only_when_the_capacity_spread_allows_several_states() {
        for (passed, state, ask) in [
            (0, "fresh", false),
            (1_340_000, "fresh", false),
            (1_400_000, "fresh", true),
            (1_600_000, "reduced", true),
            (2_000_000, "reduced", false),
            (2_500_000, "reduced", true),
            (2_800_000, "critical", true),
            (3_100_000, "critical", false),
        ] {
            let (shown, estimate) = run(passed, &[]);
            assert_eq!((shown, estimate.ask), (state, ask), "{passed}");
        }
    }

    #[test]
    fn an_answer_overrides_the_log_and_narrows_the_capacity() {
        let (state, hole) = run(2_804_000, &[("reduced", 2_804_000)]);
        assert_eq!(state, "reduced");
        assert!(!hole.ask);
        assert_eq!(hole.capacity_t, [3_115_555, 3_300_000]);
        // A scout does not bring the question back, a battleship settles it.
        assert!(!run(2_806_000, &[("reduced", 2_804_000)]).1.ask);
        let (state, hole) = run(3_154_000, &[("reduced", 2_804_000)]);
        assert_eq!((state, hole.ask), ("critical", false));
        assert_eq!(hole.capacity_t, [3_154_000, 3_300_000]);
    }

    #[test]
    fn contradicting_answers_replace_the_log() {
        // Somebody rolled it before it was mapped.
        let (state, hole) = run(0, &[("critical", 0)]);
        assert_eq!(state, "critical");
        assert_eq!(hole.capacity_t[1] - hole.used_t, 330_000);
        let (state, hole) = run(350_000, &[("reduced", 350_000)]);
        assert_eq!(state, "reduced");
        assert!(hole.capacity_t[0] - hole.used_t < 270_000);
        assert_eq!(hole.capacity_t[1] - hole.used_t, 1_650_000);
        // The last answer wins over a wrong earlier one.
        let wrong = [("critical", 1_400_000), ("fresh", 1_400_001)];
        assert_eq!(run(1_400_001, &wrong).0, "fresh");
        // Open, yet over the largest possible capacity.
        let (state, hole) = run(3_400_000, &[]);
        assert_eq!(state, "critical");
        assert!(hole.capacity_t[0] < hole.capacity_t[1]);
    }
}
