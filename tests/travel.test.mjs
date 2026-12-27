import assert from "node:assert/strict";
import test from "node:test";
import { setLocale } from "../web/i18n.js";
import { ships } from "../web/ships.js";
import { routeEntrances, waypointIds, firstTimedJump, shipValues, shipMass, shipSettings, indexHoles, routePilot, routeArrival, routeDuration, routeLegLabels, routeWarnings, travelTime, warpSeconds } from "../web/travel.js";

setLocale("ru");
test("ship mass can be entered in tonnes, kt and Mt without rounding a jump", () => {
  for (const value of ["1900000", "1 900 000 т", "1900kt", "1.9 Mt", "1,9мт", "1900 КТ"]) {
    assert.equal(shipMass(value), 1900000);
  }
  for (const value of ["", "-1", "0", "1.01", "1e9", "2tkt", "1001Mt", "NaN"]) {
    assert.equal(shipMass(value), null);
  }
  setLocale("en");
  assert.equal(shipMass("1,900,000 t"), 1900000);
  setLocale("ru");
});

test("the route follows a particular pilot and ship item, using cold mass in every mode", () => {
  const saved = [{ pilot: 1, item: 12, id: 23757, mass_t: 1260000, hot_mass_t: 1900000, roller_mode: "hot" },
    { pilot: 1, item: 13, id: 23757, mass_t: 1400000 }];
  const pilot = { id: 1, ship_type_id: 23757, ship_item_id: 12 };
  assert.equal(shipSettings(saved, pilot).mass_t, 1260000);
  assert.equal(shipSettings(saved, { ...pilot, ship_item_id: 13 }).mass_t, 1400000);
  assert.equal(shipSettings(saved, { ...pilot, id: 2 }), undefined);
  assert.equal(shipSettings(saved, { ...pilot, ship_type_id: 1 }), undefined);
  assert.equal(shipSettings(saved, null), undefined);
});
const ship = { speed: 5, align: 2.1, velocity: 250 };
const wh = { id: 31000001, name: "J164501" };
const exit = { id: 30000001, name: "Auga" };
const gate = { id: 30000002, name: "Rens", via_gate: true };
const target = { id: 30000003, name: "Jita", via_gate: true, warp_au: 4 };

test("preview names each timed leg and preserves the order of multiple crossings", () => {
  const labels = path => routeLegLabels(path, travelTime(path, ship).legs);
  assert.deepEqual(labels([wh, { id: 31000002 }, exit, gate, target]),
    ["J164501 → Auga — 1\u202fмин", "Auga → Jita — 1\u202fмин"]);
  assert.deepEqual(labels([wh, exit, gate, target]), ["Auga → Jita — 1\u202fмин"]);
  assert.deepEqual(labels([exit, gate, target]), ["Auga → Jita — 1\u202fмин"]);
  assert.deepEqual(labels([exit, wh, { id: 31000003 }, gate, target]),
    ["Auga → J164501 — <1\u202fмин", "J164501 → Rens — 1\u202fмин", "Rens → Jita — <1\u202fмин"]);
});

test("arrival labels use UTC minutes across midnight, keeping precise leg offsets", () => {
  const start = Date.UTC(2026, 11, 24, 23, 59, 10);
  assert.equal(routeArrival(start, 37), "23:59");
  assert.equal(routeArrival(start, 639), "00:09");
  assert.equal(routeDuration(37), "<1\u202fмин");
  assert.equal(routeDuration(602), "10\u202fмин");
  assert.equal(routeDuration(639), "11\u202fмин");
});

test("an immediate K-space exit keeps its warnings but has no timer or divider", () => {
  const path = [wh, exit, gate, target];
  assert.equal(firstTimedJump(path), 2);
  const eta = travelTime(path, ship);
  assert.equal(eta.seconds, travelTime(path.slice(1), ship).seconds);
  assert.equal(eta.assumed, 1);
  assert.deepEqual(eta.legs, [{ space: "K-space", start: 0, end: 3, seconds: 68, arrival: 68 }]);
  assert.equal(travelTime([wh, exit], ship), null);
  const holes = indexHoles([{ a: wh.id, b: exit.id, lifetime: "eol", mass_state: "critical" }]);
  assert.equal(routeWarnings(path, holes).steps.has(1), true);
  assert.equal(firstTimedJump([exit, wh]), 1);
  assert.equal(firstTimedJump([exit, gate]), 1);
});

test("short warps have no cruise, long warps add distance / speed", () => {
  assert.ok(Math.abs(warpSeconds(1, 5) - 17.6785) < .001);
  assert.ok(Math.abs(warpSeconds(24, 5) - warpSeconds(4, 5) - 4) < 1e-8);
  assert.ok(warpSeconds(24, 8) < warpSeconds(24, 5));
  assert.ok(warpSeconds(24, 5, 100) > warpSeconds(24, 5, 250));
});

test("time is counted in the departure space through arrival, with no warp after the target", () => {
  const path = [wh, { id: 31000002 }, exit, gate, target];
  assert.equal(firstTimedJump(path), 1);
  const eta = travelTime(path, ship);
  assert.equal(eta.assumed, 3);
  assert.deepEqual(eta.legs, [
    { space: "Вне K-space", start: 0, end: 2, seconds: 72, arrival: 72 },
    { space: "K-space", start: 72, end: 4, seconds: 67, arrival: 139 },
  ]);
  assert.equal(eta.seconds, 139);
  assert.equal(travelTime([exit, gate, target], ship).totals.size, 1);
  assert.equal(travelTime([wh, { id: 31000002 }], ship).totals.has("K-space"), false);
  assert.equal(travelTime([wh], ship), null);
  assert.equal(travelTime([wh, exit], null), null);
});

test("repeated crossings retain each arrival and the rounded totals add up", () => {
  const eta = travelTime([exit, wh, { id: 31000003 }, gate, target], ship);
  assert.deepEqual(eta.legs.map(l => l.end), [1, 3, 4]);
  assert.equal(eta.totals.get("K-space"), eta.legs[0].seconds + eta.legs[2].seconds);
  assert.equal(eta.totals.get("Вне K-space"), eta.legs[1].seconds);
  assert.equal(eta.seconds, eta.legs.at(-1).arrival);
  assert.equal(eta.seconds, [...eta.totals.values()].reduce((a, b) => a + b));
});

test("follow the chosen character across ship changes, default to the login character", () => {
  const session = { user: { id: 1 } };
  const pilots = [{ id: 2, online: true }, { id: 1, online: false }];
  assert.equal(routePilot(session, pilots).id, 1);
  assert.equal(routePilot(session, pilots, 2).id, 2);
  assert.equal(routePilot(session, pilots, 1).id, 1);
  assert.equal(routePilot(session, [{ id: 2, ship_type_id: 670 }, pilots[1]], 2).ship_type_id, 670);
  assert.equal(routePilot(session, pilots, 99).id, 1);
  assert.equal(routePilot(session, pilots.slice(0, 1)), undefined);
  assert.equal(routePilot({ ...session, demo: true }, pilots.slice(0, 1)).id, 2);
});

test("accept decimal commas and grouped masses", () => {
  assert.deepEqual(shipValues("8,5", "1 260 000"), { speed: 8.5, mass_t: 1260000 });
  assert.deepEqual(shipValues("1.5", "1\u00a0234,5"), { speed: 1.5, mass_t: 1234.5 });
  for (const bad of ["", "NaN", "1.2.3", Infinity, 0, -1, 1e10]) {
    assert.equal(shipValues(bad, 2), null);
    assert.equal(shipValues(5, bad), null);
  }
  assert.equal(shipValues(101, 2), null);
});

test("published hulls give valid default speed, mass and alignment", () => {
  assert.equal(new Set(ships.map(s => s.id)).size, ships.length);
  assert.ok(ships.some(s => s.name === "Astero"));
  assert.ok(ships.some(s => s.name === "Orca"));
  for (const hull of ships) {
    assert.ok(hull.name && hull.align > 0 && hull.velocity > 0);
    assert.ok(shipValues(hull.speed, hull.mass_t), hull.name);
  }
});

test("single jump mass is checked even on the first untimed exit, independently of remaining mass", () => {
  const link = { a: wh.id, b: exit.id, kind: "medium", mass_state: "critical", total_mass_t: 1, passed_t: 10 };
  const report = tonnes => routeWarnings([wh, exit], indexHoles([link]), [], tonnes);
  assert.equal(report(62000).blocked.size, 0);
  assert.equal(report(62000.1).blocked.has(1), true);
  assert.equal(report(62001).steps.get(1)[0].limit, 62000);
  link.max_jump_t = 5000;
  assert.equal(report(6000).blocked.has(1), true);
  assert.equal(report(6000).mass.critical, 1);
  assert.equal(report(undefined).blocked.size, 0);
});

test("all parallel holes must block a ship, uncertain limits stay separate from a definite refusal", () => {
  const link = { a: wh.id, b: exit.id, kind: "large" };
  const small = { ...link, kind: "frigate" };
  const report = tonnes => routeWarnings([exit, wh], indexHoles([link, small]), null, tonnes);
  assert.equal(report(375000).blocked.size, 0);
  assert.equal(report(375000).uncertain.size, 0);
  assert.equal(report(400000).uncertain.has(1), true);
  assert.equal(report(410001).blocked.has(1), true);
  link.kind = "unknown";
  assert.equal(report(420000).unknown.has(1), true);
  assert.equal(report(420000).blocked.size, 0);
  link.kind = "heavy";
  assert.equal(report(1000000).blocked.size, 0);
  assert.equal(report(1000001).critical, true);
  link.kind = "capital";
  assert.equal(report(2000000).blocked.size, 0);
  link.lifetime = "closed";
  assert.equal(report(5001).blocked.has(1), true);
  assert.equal(routeWarnings([wh, { ...exit, via_gate: true }], indexHoles([small]), [], 7000).steps.size, 0);
});

test("a missing jump limit is informational and does not suppress independent warnings", () => {
  const link = { a: wh.id, b: exit.id, kind: "unknown" };
  const report = () => routeWarnings([wh, exit], indexHoles([link]), [], 975);
  const info = report();
  assert.equal(info.unknown.has(1), true);
  assert.equal(info.steps.size, 0);
  assert.equal(info.uncertain.size, 0);
  assert.equal(info.blocked.size, 0);
  assert.equal(info.critical, false);
  link.lifetime = "eol";
  link.mass_state = "critical";
  const danger = report();
  assert.equal(danger.unknown.has(1), true);
  assert.equal(danger.steps.get(1)[0].soon, true);
  assert.equal(danger.steps.get(1)[0].low, true);
  assert.equal(danger.critical, true);
});

test("warnings follow the specific path beyond gate gaps and react to snapshot edits", () => {
  const path = [exit, gate, target, wh];
  const link = { a: wh.id, b: target.id, kind: "medium", mass_state: "reduced", lifetime: "eol" };
  const report = () => routeWarnings(path, indexHoles([link]));
  assert.equal(report().time.eol, 1);
  assert.equal(report().mass.reduced, 1);
  assert.equal(report().steps.get(3)[0].link, link);
  assert.equal(routeWarnings([exit, wh], indexHoles([link])).steps.size, 0);
  link.lifetime = "eol_1h";
  assert.equal(report().critical, true);
  link.lifetime = "expired";
  assert.equal(report().time.expired, 1);
  link.lifetime = "possible_expiry";
  assert.equal(report().time.possible_expiry, 1);
  assert.equal(report().critical, true);
  link.mass_state = "critical";
  link.lifetime = "under_4_5h";
  assert.equal(report().time.under_4_5h, 1);
  assert.equal(report().mass.critical, 1);
  link.lifetime = "closed";
  assert.equal(report().steps.size, 0);
});

test("Corruption 5 warns on gate and wormhole arrivals, excluding the origin and unrelated systems", () => {
  const path = [wh, exit, gate, target];
  const report = ids => routeWarnings(path, new Map(), ids);
  assert.equal(report([exit.id, gate.id]).corrupted, 2);
  assert.equal(report([target.id]).critical, true);
  assert.equal(report([wh.id, 123]).critical, false);
  assert.equal(report(null).corrupted, 0);
});

test("gates ignore parallel holes, multiple open holes retain individual warnings", () => {
  const a = { a: exit.id, b: gate.id, lifetime: "stable", mass_state: "fresh" };
  const b = { ...a, lifetime: "eol", mass_state: "critical" };
  const holes = indexHoles([a, b, { ...b, kind: "gate" }]);
  assert.equal(routeWarnings([exit, gate], holes).steps.size, 0);
  const warnings = routeWarnings([exit, { ...gate, via_gate: false }], holes);
  assert.equal(warnings.mass.critical, 1);
  assert.equal(warnings.steps.get(1)[0].parallel, true);
  assert.equal(warnings.steps.get(1)[0].link, b);
});

test("hub waypoints use the K-space departure for each shortcut, never its wormhole or exit", () => {
  const entry = { id: 30002734, name: "Fricoure", via_gate: true };
  const thera = { id: 31000005, name: "Thera", via_gate: false };
  const passari = { id: 30001402, name: "Passari", via_gate: false };
  const path = [wh, { ...exit, via_gate:false }, entry, thera, passari, target];
  assert.deepEqual(routeEntrances(path, true), [entry]);
  assert.deepEqual(routeEntrances(path, false), []);
  assert.deepEqual(routeEntrances([wh, exit, gate, target], true), []);
  const another = { ...wh, via_gate:false };
  const entrances = routeEntrances([...path.slice(0,-1), gate, another, exit, target], true);
  assert.deepEqual(waypointIds(entrances, wh.id), [entry.id, gate.id]);
  assert.deepEqual(waypointIds(entrances, entry.id), [gate.id]);
  assert.deepEqual(routeEntrances([entry, passari, target],true), [entry]);
});

test("public Thera jumps contribute actual ship limits and EOL warnings to the chosen path", () => {
  const scout = [{ signature:"TEST-123",max_jump_t:62000,expires_at:4500 }];
  const link = {id:31000005,via_gate:false,scout};
  const report = routeWarnings([exit,link],new Map(),[],65000,1000);
  assert.equal(report.blocked.has(1), true);
  assert.equal(report.time.eol_1h,1);
  assert.equal(report.steps.get(1)[0].link.signature,"TEST-123");
  assert.equal(routeWarnings([exit,link],new Map(),[],62000,0).blocked.size,0);
});
