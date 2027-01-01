import assert from "node:assert/strict";
import test from "node:test";
import { holeStates, jumpLimit, jumpMasses, rollPlan } from "../web/rolling.js";

const typhoon = (id, more) => ({ id, out: false, last: 0, masses: [{ mode: "cold", mass: 200000 }, { mode: "hot", mass: 350000 }], ...more });
const onyx = (id) => ({ id, out: false, last: 0, masses: [{ mode: "light", mass: 1 }, { mode: "hot", mass: 130000 }] });
const naglfar = (id) => ({ id, out: false, last: 0, masses: [{ mode: "cold", mass: 1260000 }] });
const fresh = (total, limit = 375000) => ({ used_t: 0, capacity_t: [total * .9, total * 1.1], limit });

// Follow the plan on a hole with a known capacity, reporting its state after
// every jump, exactly as a pilot would.
function roll(ships, total, capacity) {
  const fleet = ships.map(ship => ({ ...ship }));
  let used = 0, [low, high] = [total * .9, total * 1.1], first;
  for (let jump = 1; jump < 60; jump++) {
    const plan = rollPlan(fleet, { used_t: used, capacity_t: [low, high], limit: 375000 });
    first ??= plan;
    assert.equal(plan.stranded, false);
    const step = plan.steps[0];
    if (!step) return { closed: false, first, jumps: jump - 1, out: fleet.filter(ship => ship.out).length };
    const ship = fleet.find(item => item.id === step.id);
    assert.notEqual(Boolean(ship.out), step.outbound);
    used += step.mass;
    ship.out = step.outbound;
    ship.last = jump;
    if (used >= capacity) return { closed: true, first, jumps: jump, out: fleet.filter(item => item.out).length };
    const state = used > capacity * .9 ? "critical" : used > capacity * .5 ? "reduced" : "fresh";
    const [from, to] = state === "critical" ? [used, used / .9] : state === "reduced" ? [used / .9, used * 2] : [used * 2, Infinity];
    low = Math.max(low, from);
    high = Math.min(high, to);
  }
  assert.fail("The plan never ends");
}

function capacities(total, count) {
  return Array.from({ length: count }, (_, i) => Math.round(total * (.9 + .2 * (i + .5) / count)));
}

for (const [name, ships, total] of [
  ["three battleships", [1, 2, 3].map(id => typhoon(id)), 3e6],
  ["one battleship", [typhoon(1)], 2e6],
  ["always hot battleships", [1, 2, 3].map(id => typhoon(id, { masses: [{ mode: "hot", mass: 350200 }] })), 3e6],
  ["cruisers", [1, 2].map(id => typhoon(id, { masses: [{ mode: "cold", mass: 90000 }] })), 1e6],
]) {
  test(name + " never leave a pilot outside", () => {
    const runs = capacities(total, 12).map(capacity => roll(ships, total, capacity));
    assert.ok(runs.every(run => run.out === 0));
    const share = runs.filter(run => run.closed).length / runs.length;
    assert.ok(Math.abs(share - runs[0].first.chance) < .15, "closed " + share + ", promised " + runs[0].first.chance);
  });
}

test("an interdictor closes what battleships cannot", () => {
  const ships = [typhoon(1), typhoon(2), onyx(3)];
  for (const capacity of capacities(3e6, 12)) {
    const run = roll(ships, 3e6, capacity);
    assert.equal(run.closed, true, "capacity " + capacity);
    assert.equal(run.out, 0);
  }
  assert.ok(rollPlan(ships, fresh(3e6)).chance > .99);
});

test("a dreadnought does not fit a battleship hole and is left out", () => {
  const plan = rollPlan([naglfar(1), typhoon(2), typhoon(3), typhoon(4)], fresh(2e6));
  assert.deepEqual(plan.oversized, [1]);
  assert.ok(plan.steps.length && plan.steps.every(step => step.id !== 1));
  assert.deepEqual(rollPlan([naglfar(1)], fresh(2e6)).steps, []);
});

test("a hole on verge needs an interdictor", () => {
  const verge = { used_t: 2800000, capacity_t: [2800000, 3111111], limit: 375000 };
  const plan = rollPlan([typhoon(1), typhoon(2)], verge);
  assert.deepEqual([plan.steps, plan.chance], [[], 0]);
  const [out, back] = rollPlan([typhoon(1), onyx(2)], verge).steps;
  assert.deepEqual([out.id, out.mode, out.outbound], [2, "light", true]);
  assert.deepEqual([back.id, back.mode, back.outbound], [2, "hot", false]);
  // A battleship already outside closes it on the way home.
  const home = rollPlan([typhoon(1, { out: true })], verge);
  assert.deepEqual([home.steps.length, home.steps[0].mode, home.chance], [1, "hot", 1]);
  // Two outside: one of them may be cut off whatever they do.
  const risky = rollPlan([typhoon(1, { out: true }), typhoon(2, { out: true })], verge);
  assert.equal(risky.stranded, true);
  assert.ok(risky.steps.every(step => !step.outbound && step.mode === "cold"));
});

test("pilots who jumped longest ago go first", () => {
  const plan = rollPlan([typhoon(1, { last: 20 }), typhoon(2, { last: 10 }), typhoon(3)], fresh(3e6));
  assert.deepEqual(plan.steps.slice(0, 3).map(step => step.id), [3, 2, 1]);
});

test("a mixed fleet is planned quickly", () => {
  const ships = [1, 2, 3, 4, 5, 6].map(id => ({ id, out: id % 2 === 0, last: id,
    masses: [{ mode: "cold", mass: 180000 + id * 11000 }, { mode: "hot", mass: 290000 + id * 13000 }] }));
  const time = performance.now();
  const plan = rollPlan(ships, { used_t: 1400000, capacity_t: [2700000, 3300000], limit: 375000 });
  assert.ok(plan.steps.length);
  assert.ok(performance.now() - time < 1500, "took " + (performance.now() - time));
});

test("modes and limits come from the ship settings and the hole", () => {
  assert.deepEqual(jumpMasses(644, { mass_t: 200000, hot_mass_t: 350200, roller_mode: "ask" }, 100600).map(m => m.mode), ["cold", "hot"]);
  assert.deepEqual(jumpMasses(644, { mass_t: 200000, hot_mass_t: 350200, roller_mode: "hot" }, 100600).map(m => m.mass), [350200]);
  assert.deepEqual(jumpMasses(644, undefined, 100600), [{ mode: "cold", mass: 100600 }]);
  assert.equal(jumpMasses(11995, undefined, 15400)[0].mode, "light");
  assert.equal(jumpLimit({ kind: "large", max_jump_t: 410000 }), 410000);
  assert.equal(jumpLimit({ kind: "large", max_jump_t: null }), 375000);
  assert.deepEqual(holeStates(2800000, [2800000, 3300000]), ["reduced", "critical"]);
  assert.deepEqual(holeStates(1000000, [2700000, 3300000]), ["fresh"]);
});
