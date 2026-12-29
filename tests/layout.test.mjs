import assert from "node:assert/strict";
import test from "node:test";
import { setLocale } from "../web/i18n.js";
import { bindCamera, branchTarget, cameraBindings, cameraDrag, cameraGestures, cardHeight, cardWidth, chainIndex, hopDistances, isolatedChains, isolatedRoots, k162End, wormholeMassRange, wormholeLifetime, remainingLifetime, wormholeTypeLabel,
  dragScene, edgeIndicator, manualGrid, manualLayout, manualTarget, inlineBadgeBox, linkWarningBox, orbitAngles, orbitAspect, portCallout, projectLayout, radialLayout, recentKillCount, scanSignatures, selectSignature, signatureAge, systemLabel, transitionScene, treeLayout, visibleEdge, zoomAt } from "../web/layout.js";

setLocale("ru");

test("offscreen selection stays on the correct usable edge and avoids occupied space", () => {
  const area = { left: 8, top: 100, right: 508, bottom: 400 };
  const marker = (x, y, clear = () => true) => edgeIndicator({ x, y }, area, 100, 28, clear);
  assert.equal(marker(-70, 250).left, 8);
  assert.equal(marker(650, 250).right, 508);
  assert.equal(marker(258, -100).top, 100);
  assert.equal(marker(258, 800).bottom, 400);
  assert.equal(marker(650, 250).angle, 0);
  const moved = marker(650, 250, box => box.bottom < 230 || box.top > 270);
  assert.equal(moved.right, 508);
  assert.ok(moved.bottom < 230 || moved.top > 270);
  const diagonal = marker(-900, -900);
  assert.ok(diagonal.left >= area.left && diagonal.top >= area.top);
  assert.ok(diagonal.angle < -Math.PI / 2);
});

test("capacity respects the selected type, saved mass and ambiguous candidates", () => {
  const totals = { A: 2_000_000, B: 3_300_000, C: 2_000_000 };
  const saved = { code: "A", total_mass_t: 1_800_000 };
  assert.deepEqual(wormholeMassRange(saved, "A", ["A"], totals), [1_800_000, 1_800_000]);
  assert.deepEqual(wormholeMassRange(saved, "B", ["B"], totals), [3_300_000, 3_300_000]);
  assert.deepEqual(wormholeMassRange(null, "", ["A", "B"], totals), [2_000_000, 3_300_000]);
  assert.deepEqual(wormholeMassRange(null, "", ["B"], totals), [3_300_000, 3_300_000]);
  assert.deepEqual(wormholeMassRange(null, "", ["A", "C"], totals), [2_000_000, 2_000_000]);
  assert.equal(wormholeMassRange(null, "", ["A", "D"], totals), null);
  assert.equal(wormholeMassRange(null, "", [], undefined), null);
  assert.deepEqual(wormholeMassRange({ code: "K162", total_mass_t: 900_000 }, "", [], undefined), [900_000, 900_000]);
});

test("the K marker identifies the exit while the origin has only a type code", () => {
  const link = { code: "K162", kind: "unknown", direction: "outbound" };
  assert.equal(k162End(link), 1);
  assert.equal(k162End({ ...link, direction: "inbound" }), 0);
  assert.equal(k162End({ ...link, direction: "unknown" }), -1);
  assert.equal(wormholeTypeLabel(link), "");
  assert.equal(wormholeTypeLabel({ ...link, inferred_code: "N062" }), "N062");
  assert.equal(wormholeTypeLabel({ ...link, code: "C008", inferred_code: "N062" }), "C008");
  assert.equal(wormholeTypeLabel({ ...link, kind: "gate" }), "");
});

test("type callouts use full capacity, including inferred types, and skip missing data", () => {
  const kt = tonnes => tonnes / 1000 + "кт";
  const link = { code: "K162", inferred_code: "V301", inferred_total_mass_t: 500000,
    max_jump_t: 62000, passed_t: 100000 };
  assert.equal(wormholeTypeLabel(link, kt), "V301 · 500кт");
  assert.equal(wormholeTypeLabel(link), "V301");
  assert.equal(wormholeTypeLabel({ ...link, total_mass_t: 450000 }, kt), "V301 · 450кт");
  assert.equal(wormholeTypeLabel({ code: "V301", total_mass_t: 500000 }, kt), "V301 · 500кт");
  assert.equal(wormholeTypeLabel({ code: "V301", max_jump_t: 62000 }, kt), "V301");
  assert.equal(wormholeTypeLabel({ code: "V301", total_mass_t: 0 }, kt), "V301");
  assert.equal(wormholeTypeLabel({ code: "K162", total_mass_t: 500000 }, kt), "");
  assert.equal(wormholeTypeLabel({ ...link, kind: "gate" }, kt), "");
});

test("signature selection follows display order, toggles and extends from the last anchor", () => {
  const ids = ["ZZZ-111", "AAA-222", "HHH-333", "CCC-444", "BBB-555"];
  let state = { selected: new Set(), anchor: null };
  function click(index, ctrl = false, shift = false) {
    state = selectSignature(ids, state.selected, state.anchor, ids[index], ctrl, shift);
    return ids.filter(id => state.selected.has(id));
  }
  assert.deepEqual(click(0), [ids[0]]);
  assert.deepEqual(click(4, true), [ids[0], ids[4]]);
  assert.deepEqual(click(2, true, true), [ids[0], ...ids.slice(2)]);
  assert.deepEqual(click(3, false, true), ids.slice(3));
  assert.deepEqual(click(3, true), [ids[4]]);
  assert.deepEqual(click(1), [ids[1]]);
  assert.deepEqual(click(3, false, true), ids.slice(1, 4));
});

test("signatures stay fresh for five minutes and turn gray only after 24 hours", () => {
  const added = 1700000000;
  const at = ms => signatureAge(added, added * 1000 + ms);
  assert.deepEqual(at(0), { state: "fresh", next: 300000 });
  assert.deepEqual(at(299999), { state: "fresh", next: 1 });
  assert.deepEqual(at(300000), { state: "normal", next: 86100001 });
  assert.deepEqual(at(86400000), { state: "normal", next: 1 });
  assert.deepEqual(at(86400001), { state: "stale", next: Infinity });
  assert.deepEqual(signatureAge(added + 180, added * 1000 + 360000), { state: "fresh", next: 120000 });
});

test("only new IDs in the latest scanner batch glow until the five-minute boundary", () => {
  const added = 1798032230;
  const rows = [
    ["HET-875", added, true], ["LGT-451", added - 112, false],
    ["CAM-922", added - 193, false], ["JNB-150", added - 193, false], ["TCQ-793", added - 193, false]
  ];
  const fresh = ms => rows.filter(([, time, latest]) =>
    signatureAge(time, added * 1000 + ms, latest).state === "fresh").map(([id]) => id);
  assert.deepEqual(fresh(0), ["HET-875"]);
  assert.deepEqual(fresh(299999), ["HET-875"]);
  assert.deepEqual(fresh(300000), []);
  assert.equal(signatureAge(added, added * 1000, false).state, "normal");
  assert.equal(signatureAge(added, added * 1000 + 86400001, false).state, "stale");
});

const scanIds = text => scanSignatures(text)?.ids ?? null;

test("full scans accept scanner rows or plain IDs without duplicates", () => {
  assert.deepEqual(scanIds("ID\tGroup\tType\r\nHET-875\tCosmic Signature\tWormhole\t100%\r\nbsb-794\tСигнатура\t0,0%\r\nHET-875\tUnknown"), ["HET-875", "BSB-794"]);
  assert.deepEqual(scanIds(" het-875, BSB-794\tQSN-000\n\nHET-875 "), ["HET-875", "BSB-794", "QSN-000"]);
  for (const text of ["", "   ", "ID\tGroup", "J211517", "HET-875\nBAD", "HET-875, ABC-02", "note ABC-123"]) {
    assert.equal(scanIds(text), null);
  }
});

test("scanner retains resolved signatures and excludes anomalies and structures", () => {
  const scan = [
    "ID\tScan Group\tGroup\tName\tSignal\tDistance",
    "GAS-100\tCosmic Signature\tGas Site\tReservoir\t100%\t1 AU",
    "WHA-101\tCosmic Signature\tWormhole\tUnstable Wormhole\t100%\t2 AU",
    "DAT-102\tCosmic Signature\tData Site\tUnidentified\t80%",
    "REL-103\tCosmic Signature\tRelic Site\t\t53%",
    "CMB-104\tCosmic Signature\tCombat Site\t\t50%",
    "ANO-105\tCosmic Anomaly\tUnidentified\t\t0%",
    "UNK-106\tCosmic Signature\t\t\t0.0%\t4 AU",
    "UNK-107\tCosmic Signature\tUnidentified\t\t10%",
    "WHA-108\tWormholes\tUnidentified",
    "STR-109\tStructure\tWormhole",
    "UNK-110\tUnidentified\t\t5%",
    "DAT-111\tСигнатура\tОбласть данных",
    "WHA-112\tСигнатура\tЧервоточина\tНестабильная червоточина",
    "UNK-113\tКосмическая сигнатура\tНеопознанная"
  ];
  assert.deepEqual(scanIds(scan.join("\r\n")), [
    "GAS-100", "WHA-101", "DAT-102", "REL-103", "CMB-104", "UNK-106", "UNK-107",
    "WHA-108", "UNK-110", "DAT-111", "WHA-112", "UNK-113"
  ]);
  assert.deepEqual(scanSignatures(scan.join("\n")).types, {
    "GAS-100": "gas", "WHA-101": "wormhole", "DAT-102": "data", "REL-103": "relic",
    "CMB-104": "combat", "WHA-108": "wormhole", "DAT-111": "data", "WHA-112": "wormhole"
  });
  assert.deepEqual(scanSignatures("abc-123\tCosmic Signature\tWormhole\nABC-123\nDEF-456"),
    { ids: ["ABC-123", "DEF-456"], types: { "ABC-123": "wormhole" } });
  assert.equal(scanIds("ANO-105\tCosmic Anomaly\tCombat Site"), null);
  assert.equal(scanIds("WHA-101\tCosmic Signature\tWormhole\nBAD\tCosmic Signature\tGas Site"), null);
});

test("Russian Probe Scanner keeps hidden signals and skips combat anomalies even in flattened text", () => {
  const rows = [
    "TKZ-045\tКосмическая аномалия\tБоевой район\tCore Garrison\t100,0%\t21,87 а.е.",
    "LMU-515\tКосмическая аномалия\tБоевой район\tCore Stronghold\t100,0%\t2,84 а.е.",
    "LBA-418\tКосмическая аномалия\tБоевой район\tCore Stronghold\t100,0%\t22,35 а.е.",
    "CRE-640\tКосмическая аномалия\tБоевой район\tCore Stronghold\t100,0%\t21,36 а.е.",
    "SSY-676\tКосмическая аномалия\tБоевой район\tCore Stronghold\t100,0%\t30,10 а.е.",
    "KUR-588\tКосмическая аномалия\tБоевой район\tCore Stronghold\t100,0%\t28,23 а.е.",
    "HQE-640\tКосмическая аномалия\tБоевой район\tQuarantine Area\t100,0%\t28,50 а.е.",
    "VCM-804\tСкрытый сигнал\t\t\t0,0%\t17,18 а.е.",
    "QNB-446\tСкрытый сигнал\t\t\t0,0%\t24,65 а.е.",
    "VPW-013\tСкрытый сигнал\t\t\t0,0%\t20,32 а.е.",
    "RWP-907\tСкрытый сигнал\t\t\t0,0%\t16,40 а.е.",
  ];
  const expected = { ids: ["VCM-804", "QNB-446", "VPW-013", "RWP-907"], types: {} };
  const flat = rows.join(" ").replaceAll("\t", "    ");
  for (const text of [rows.join("\r\n"), rows.join(" "), flat, flat.replaceAll(" ", "\u00a0")]) {
    assert.deepEqual(scanSignatures(text), expected);
  }
  assert.equal(scanSignatures(rows.slice(0, 7).join("\n")), null);
  assert.equal(scanSignatures(flat.replace("VPW-013", "VPW-01")), null);
  assert.deepEqual(scanSignatures("VCM-804\tСкрытый сигнал\tОбласть данных\t\t80%\n" + rows[7]),
    { ids: ["VCM-804"], types: { "VCM-804": "data" } });
  assert.deepEqual(scanSignatures("AAA-101\tСкрытый сигнал\tБоевой район\tCore ABC-123\t100%\t5 а.е."),
    { ids: ["AAA-101"], types: { "AAA-101": "combat" } });
});

test("a data site alone is a valid scan and unknown duplicates do not reset its type", () => {
  const data = "dat-102\tCosmic Signature\tData Site\t\t80%";
  const unresolved = "DAT-102\tСигнатура\tНе опознано\t\t0%";
  const expected = { ids: ["DAT-102"], types: { "DAT-102": "data" } };
  assert.deepEqual(scanSignatures(data), expected);
  assert.deepEqual(scanSignatures(data + "\n" + unresolved + "\nDAT-102"), expected);
  assert.deepEqual(scanSignatures(unresolved + "\n" + data), expected);
  assert.deepEqual(scanSignatures(unresolved), { ids: ["DAT-102"], types: {} });
  for (const group of ["", "-", "—", "???", "Не опознана", "Не опознан", "Unknown", "0,0%"]) {
    assert.deepEqual(scanSignatures("DAT-102\tСигнатура\t" + group + "\t\t0%"), { ids: ["DAT-102"], types: {} });
  }
});

test("kill counters use rolling hour and day windows beyond the twelve detail rows", () => {
  const now = 10000000;
  const times = Array.from({ length: 13 }, (_, i) => now - i * 60000);
  times.push(now - 3600000, now - 86400000, NaN, now + 86400000);
  assert.equal(recentKillCount(times, now), 13);
  assert.equal(recentKillCount(times, now + 3599999), 1);
  assert.equal(recentKillCount(times, now + 3600000), 0);
  assert.equal(recentKillCount(times, now, 86400000), 14);
  assert.equal(recentKillCount(times, now + 3600000, 86400000), 14);
  assert.equal(recentKillCount(times, now + 86399999, 86400000), 1);
  assert.equal(recentKillCount([], now, 86400000), 0);
});

test("camera defaults and reassignment preserve two different gestures", () => {
  const defaults = { pan: "left", orbit: "alt-left" };
  for (const saved of [null, "", "right,right", "left,other"]) assert.deepEqual(cameraBindings(saved), defaults);
  const changed = bindCamera(defaults, "orbit", "right");
  assert.deepEqual(changed, { pan: "left", orbit: "right" });
  assert.deepEqual(bindCamera(changed, "pan", "right"), { pan: "right", orbit: "left" });
  assert.deepEqual(bindCamera(changed, "orbit", "left"), { pan: "right", orbit: "left" });
});

test("all camera binding pairs respect button, Alt, 3D and touch", () => {
  const keys = Object.keys(cameraGestures);
  for (const pan of keys) for (const orbit of keys) {
    if (pan === orbit) continue;
    const bindings = cameraBindings(pan + "," + orbit);
    for (const key of keys) {
      const event = { button: key.endsWith("right") ? 2 : 0, altKey: key.startsWith("alt-") };
      assert.equal(cameraDrag(bindings, event, true), key === pan ? "pan" : key === orbit ? "orbit" : null);
      assert.equal(cameraDrag(bindings, event, false), key === pan ? "pan" : null);
    }
    assert.equal(cameraDrag(bindings, { button: 1 }, true), null);
    assert.equal(cameraDrag(bindings, { pointerType: "touch", button: 0 }, true), "pan");
  }
});

test("only explicit system tags appear, including zero and leading zeros", () => {
  const parent = { id: 1, pinned: true, custom_label: "0" };
  const child = { id: 2, ordinal: 17, label: "Scout", custom_label: "06" };
  const exit = { id: 3, ordinal: 18 };
  const systems = [parent, child, exit];
  const paths = [{ id: 1, a: 1, b: 2 }, { id: 2, a: 2, b: 3 }];
  for (const direction of ["radial", "down", "up", "left", "right"]) {
    if (direction === "radial") radialLayout(systems, paths);
    else treeLayout(systems, paths, null, direction);
    assert.deepEqual(systems.map(systemLabel), ["0", "06", ""]);
  }
  child.custom_label = "";
  assert.equal(systemLabel(child), "");
});

test("type leaders stay outside all four port sides and independent of edge length", () => {
  const port = { x: 100, y: 120 };
  for (const [side, [dx, dy]] of [[1,-2], [2,1], [-1,2], [-2,-1]].entries()) {
    const place = length => portCallout(port, { x: port.x + dx * length, y: port.y + dy * length },
      side, 36, 17, () => true);
    const box = place(5);
    assert.deepEqual(box, place(800));
    assert.ok([box.bottom < port.y, box.left > port.x, box.top > port.y, box.right < port.x][side]);
    assert.equal(Math.abs(box.end - box.elbow), 36);
  }
});

test("type leader switches sides to avoid tags and skips fully obstructed space", () => {
  const port = { x: 100, y: 100 }, next = { x: 120, y: 30 };
  const place = clear => portCallout(port, next, 0, 40, 18, clear);
  assert.ok(place(() => true).right < port.x);
  assert.ok(place(box => box.left > port.x).left > port.x);
  assert.equal(place(() => false), null);
});

test("DELTA to D2 badge stays on its diagonal, including when the midpoint is obstructed", () => {
  const edge = visibleEdge({ x: 170, y: 167 }, { x: 268, y: 112 }, 458, 260);
  const badge = inlineBadgeBox(edge, 66, 18, 6, 12, () => true);
  assert.equal(badge.x, 219);
  assert.equal(badge.y, 139.5);
  const shifted = inlineBadgeBox(edge, 36, 18, 6, 12, box => box.left > 219);
  assert.ok(shifted.left > 219);
  assert.ok(Math.abs((shifted.x - edge.x) * edge.nx + (shifted.y - edge.y) * edge.ny) < 1e-8);
});

test("inline badges leave space for ports and fit on the visible part of clipped lines", () => {
  const short = visibleEdge({ x: 10, y: 10 }, { x: 60, y: 10 }, 100, 100);
  assert.equal(inlineBadgeBox(short, 44, 18, 6, 10, () => true), null);
  const box = inlineBadgeBox(short, 30, 18, 6, 12, () => true);
  assert.ok(box.left >= 16 && box.right <= 48);
  const vertical = visibleEdge({ x: 50, y: -300 }, { x: 50, y: 80 }, 100, 100);
  const clipped = inlineBadgeBox(vertical, 42, 18, 8, 8, () => true);
  assert.equal(clipped.x, 50);
  assert.equal(clipped.y, 40);
  assert.equal(inlineBadgeBox(vertical, 42, 18, 8, 8, () => false), null);
});

test("link warnings share a badge with the size and keep both fields on short links", () => {
  const warning = { time: "EOL 4 ч", shortTime: "4 ч", mass: "Half" };
  const measure = text => text.length * 6;
  const badge = (length, maxWidth = 244) => {
    const edge = visibleEdge({ x: 0, y: 30 }, { x: length, y: 30 }, 300, 60);
    return linkWarningBox(warning, 20, maxWidth, measure, width =>
      inlineBadgeBox(edge, width, 18, 6, 12, () => true));
  };
  const full = badge(180);
  assert.equal(full.time, "EOL 4 ч");
  assert.equal(full.box.right - full.box.left, 20 + full.timeWidth + full.massWidth);
  for (const compact of [badge(96), badge(180, 80)]) {
    assert.equal(compact.time, "4 ч");
    assert.equal(compact.mass, "Half");
    assert.ok(compact.box.right - compact.box.left <= 80);
  }
  assert.equal(badge(75), null);
});

test("variable capacity has an icon even without size, EOL or mass state", () => {
  const badge = (fields, width) => linkWarningBox({ ...fields, iconWidth: 18 }, 0, width, text => text.length * 6, w => ({ width: w }));
  assert.equal(badge({}, 100).box.width, 18);
  const fields = { time: "EOL 4 ч", shortTime: "4 ч", mass: "Half" };
  const full = badge(fields, 160);
  assert.equal(full.box.width, full.timeWidth + full.massWidth + 18);
  assert.equal(badge(fields, 74).time, "4 ч");
  assert.equal(badge(fields, 32).iconWidth, 18);
  assert.equal(badge(fields, 16), null);
});

test("missing link warnings reserve no text or padding", () => {
  const badge = fields => linkWarningBox(fields, 0, 200, text => text.length * 6, width => ({ width }));
  assert.equal(badge({}), null);
  const time = badge({ time: "Expired" });
  assert.equal(time.box.width, time.timeWidth);
  const mass = badge({ mass: "Verge" });
  assert.equal(mass.box.width, mass.massWidth);
});

// 1 and 4 share a loop. 4 and 7 share a second branch. 8 is isolated.
const nodes = [1, 2, 3, 4, 5, 6, 7, 8].map(id => ({ id, pinned: [1, 4, 7].includes(id) }));
const links = [[1, 2], [2, 3], [3, 4], [4, 5], [5, 7], [7, 4], [2, 6], [3, 6], [1, 7], [1, 2]]
  .map(([a, b], id) => ({ a, b, id }));

test("manual positions belong to the full map, including pins and disconnected systems", () => {
  const paths = [...links, { id: 20, a: 2, b: 8, lifetime: "closed" }];
  const base = manualLayout(nodes, paths);
  const point = { x: -2500.75, y: 1200.5 };
  const branch = manualLayout(nodes, paths, 1, base.positions, { id: 1, point });
  const auto = radialLayout(nodes, paths, 1);
  assert.deepEqual(new Set(branch.points.keys()), new Set(auto.points.keys()));
  assert.deepEqual([...branch.edges.keys()], [...auto.edges.keys()]);
  assert.deepEqual(branch.points.get(1), { x: -58 * manualGrid.x, y: 29 * manualGrid.y });
  assert.notDeepEqual(base.points.get(1), point);
  assert.ok(!branch.points.has(8));
  assert.deepEqual(branch.positions.get(8), base.points.get(8));
  const saved = new Map(JSON.parse(JSON.stringify([...branch.positions])));
  const full = manualLayout(nodes, paths, null, saved);
  assert.deepEqual(full.points, branch.positions);
  assert.ok(!full.edges.has(20));
  assert.deepEqual(full.groups, []);
});

test("manual layout keeps existing positions through edits and clears space for new neighbours and drops", () => {
  const saved = new Map([[1, { x: 800, y: 320 }], [2, { x: 21, y: -405 }], [3, null], [99, { x: 0, y: 0 }]]);
  const first = manualLayout(nodes, links, null, saved);
  assert.equal(first.positions.size, nodes.length);
  assert.ok(!first.positions.has(99));
  assert.deepEqual(first.points.get(1), { x: 817, y: 332 });
  assert.deepEqual(first.points.get(2), { x: 0, y: -415 });
  const after = manualLayout(nodes.slice(0, -1), links.slice(1), null, first.positions, { id: 1, point: saved.get(2) });
  assert.ok(!after.points.has(8));
  assert.ok(!after.edges.has(0));
  for (const [id, point] of after.points) {
    if (id !== 1) assert.deepEqual(point, first.points.get(id));
    for (const other of after.points.values()) {
      if (other !== point) assert.ok(Math.abs(other.x - point.x) >= cardWidth + 36
        || Math.abs(other.y - point.y) >= cardHeight + 48);
    }
  }
});

test("initial, restored and newly added systems always occupy grid points", () => {
  const saved = new Map([[1, { x: 281, y: 1 }], [2, { x: 0, y: 0 }]]);
  const restored = manualLayout(nodes, links, null, saved);
  assert.deepEqual(restored.points.get(2), saved.get(2));
  assert.deepEqual(restored.points.get(1), { x: 7 * manualGrid.x, y: 0 });
  for (const layout of [manualLayout(nodes, links), restored]) {
    for (const { x, y } of layout.positions.values()) {
      assert.ok(Number.isInteger(x / manualGrid.x) && Number.isInteger(y / manualGrid.y));
    }
    const stored = new Map(JSON.parse(JSON.stringify([...layout.positions])));
    assert.deepEqual(manualLayout(nodes, links, null, stored).positions, layout.positions);
  }
});

test("grid preview and drop agree across projections without moving other systems", () => {
  const saved = new Map([[1, { x: 17, y: 33 }], [2, { x: -823, y: 351 }]]);
  const systems = nodes.slice(0, 2);
  const layout = manualLayout(systems, [], null, saved);
  const point = { x: -631, y: 162 };
  for (const scene of [layout, projectLayout(layout, [], 1.35, 1.05)]) {
    const center = scene.project?.(point) ?? point;
    const world = scene.unproject?.(center) ?? center;
    const { point: preview, blocked } = manualTarget(layout.points, 2, world);
    assert.equal(blocked, false);
    assert.deepEqual(preview, { x: -15 * manualGrid.x, y: 4 * manualGrid.y });
    const drop = manualLayout(systems, [], null, saved, { id: 2, point: world });
    assert.deepEqual(drop.points.get(2), preview);
    assert.deepEqual(drop.points.get(1), layout.points.get(1));
  }
});

test("a system outside the chain cannot make a one-row drag skip six rows", () => {
  const systems = nodes.slice(0, 4);
  const paths = [{ id: 1, a: 1, b: 2 }, { id: 2, a: 3, b: 4 }];
  const cell = (x, y) => ({ x: x * manualGrid.x, y: y * manualGrid.y });
  const saved = new Map([[1, cell(0, 0)], [2, cell(9, -7)], [3, cell(9, -4)], [4, cell(18, -4)]]);
  const layout = manualLayout(systems, paths, 1, saved);
  assert.deepEqual([...layout.points.keys()], [1, 2]);
  for (const scene of [layout, projectLayout(layout, paths, 0, 55 * Math.PI / 180)]) {
    for (let row = -7; row <= -1; row++) {
      const expected = cell(9, row);
      const center = scene.project?.(expected) ?? expected;
      const cursor = scene.unproject?.(center) ?? center;
      const target = manualTarget(layout.points, 2, cursor);
      assert.equal(target.blocked, false);
      assert.deepEqual(target.point, expected);
      const drop = manualLayout(systems, paths, 1, saved, target);
      assert.deepEqual(drop.points.get(2), expected);
      const full = manualLayout(systems, paths, null, drop.positions);
      assert.deepEqual(full.points.get(2), expected);
      assert.deepEqual(full.points.get(4), saved.get(4));
      if (Math.abs(row + 4) >= 2) assert.deepEqual(full.positions.get(3), saved.get(3));
      for (const p of full.points.values()) for (const q of full.points.values()) {
        if (p !== q) assert.ok(Math.abs(p.x - q.x) >= cardWidth || Math.abs(p.y - q.y) >= cardHeight);
      }
    }
  }
  assert.deepEqual(layout.positions, saved);
});

test("the two-row gap between J123555 and J162524 is usable in 2D and 3D", () => {
  const systems = [{ id: 1, name: "J123555" }, { id: 2, name: "J162524" }];
  const saved = new Map([[1, { x: -344, y: 0 }], [2, { x: 0, y: 2 * manualGrid.y }]]);
  const layout = manualLayout(systems, [], null, saved);
  for (const scene of [layout, projectLayout(layout, [], 0, .72)]) {
    const viewport = { visible: new Set([1, 2]), project: scene.project, cardScale: scene.cardScale };
    for (const point of [{ x: 0, y: 0 }, { x: 6 * manualGrid.x, y: 2 * manualGrid.y }]) {
      const target = manualTarget(layout.points, 1, point, viewport);
      assert.equal(target.blocked, false);
      const drop = manualLayout(systems, [], null, saved, { ...target, viewport });
      assert.deepEqual(drop.positions.get(1), point);
      assert.deepEqual(drop.positions.get(2), saved.get(2));
      assert.equal(drop.cardScale, 1);
    }
  }
});

test("offscreen cards yield to a drop while visible neighbours and unrelated positions stay put", () => {
  const systems = nodes.slice(0, 5);
  const saved = new Map([[1, { x: -344, y: 0 }], [2, { x: 0, y: 0 }],
    [3, { x: 0, y: 2 * manualGrid.y }], [4, { x: 688, y: 0 }], [5, { x: 0, y: -2 * manualGrid.y }]]);
  const viewport = { visible: new Set([1, 3]) };
  const target = manualTarget(saved, 1, saved.get(2), viewport);
  assert.equal(target.blocked, false);
  assert.equal(manualTarget(saved, 1, saved.get(3), viewport).blocked, true);
  const drop = manualLayout(systems, [], null, saved, { ...target, viewport });
  assert.deepEqual(drop.positions.get(1), saved.get(2));
  assert.notDeepEqual(drop.positions.get(2), saved.get(2));
  for (const id of [3, 4, 5]) assert.deepEqual(drop.positions.get(id), saved.get(id));
  assert.deepEqual(manualLayout(systems, [], null, drop.positions).positions, drop.positions);
  assert.equal(drop.points.size, 5);
  for (const [id, p] of drop.points) {
    if (id !== 2) assert.ok(Math.abs(p.x - drop.points.get(2).x) >= cardWidth ||
      Math.abs(p.y - drop.points.get(2).y) >= cardHeight);
  }
});

test("a rotated drop uses visible card bounds and still fits after switching back to 2D", () => {
  const systems = nodes.slice(0, 2);
  const saved = new Map([[1, { x: 0, y: -332 }], [2, { x: 0, y: 0 }]]);
  const layout = manualLayout(systems, [], null, saved);
  const scene = projectLayout(layout, [], Math.PI / 2, .72);
  const viewport = { visible: new Set([1, 2]), project: scene.project, cardScale: scene.cardScale };
  const target = manualTarget(layout.points, 1, { x: 4 * manualGrid.x, y: 0 }, viewport);
  assert.equal(target.blocked, false);
  const drop = manualLayout(systems, [], null, saved, { ...target, viewport });
  assert.deepEqual(drop.positions.get(1), target.point);
  assert.ok(drop.cardScale * cardWidth < target.point.x);
  const occupied = { x: 0, y: 2 * manualGrid.y };
  assert.equal(manualTarget(layout.points, 1, occupied, viewport).blocked, true);
});

test("an occupied visible cell is marked in place and never jumps across the obstacle", () => {
  const systems = nodes.slice(0, 2);
  const saved = new Map([[1, { x: 0, y: 0 }], [2, { x: 0, y: -3 * manualGrid.y }]]);
  for (let row = -1; row <= 1; row++) {
    const point = { x: 0, y: row * manualGrid.y };
    const target = manualTarget(saved, 2, point);
    assert.deepEqual(target, { id: 2, point, targets: new Map([[2, point]]), blocked: true });
    assert.deepEqual(manualLayout(systems, [], null, saved, target).points, saved);
  }
  const remaining = manualLayout(systems.slice(1), [], null, saved, { id: 2, point: saved.get(1) });
  assert.deepEqual(remaining.points.get(2), saved.get(1));
  assert.ok(!remaining.positions.has(1));
});

test("a group can enter its own old cells, but a visible obstacle blocks the entire drop", () => {
  const systems = nodes.slice(0, 4);
  const saved = new Map([[1, { x: 0, y: 0 }], [2, { x: 344, y: 0 }],
    [3, { x: 688, y: 0 }], [4, { x: 1032, y: 0 }]]);
  const ids = new Set([1, 2]);
  const target = manualTarget(saved, 1, saved.get(2), undefined, ids);
  assert.equal(target.blocked, true);
  assert.deepEqual(manualLayout(systems, [], null, saved, target).positions, saved);
  const viewport = { visible: new Set([1, 2, 4]) };
  const free = manualTarget(saved, 1, saved.get(2), viewport, ids);
  assert.equal(free.blocked, false);
  const moved = manualLayout(systems, [], null, saved, { ...free, viewport });
  assert.deepEqual(moved.positions.get(1), saved.get(2));
  assert.deepEqual(moved.positions.get(2), saved.get(3));
  assert.notDeepEqual(moved.positions.get(3), saved.get(3));
  assert.deepEqual(moved.positions.get(4), saved.get(4));
  assert.deepEqual(manualLayout(systems, [], null, moved.positions).positions, moved.positions);
  const single = manualTarget(saved, 4, { x: 1032, y: -166 }, viewport, ids);
  assert.deepEqual([...single.targets.keys()], [4]);
});

test("a one-cell group drag keeps the same offsets from any member, including offscreen members", () => {
  const systems = nodes.slice(0, 3);
  const saved = new Map([[1, { x: 0, y: 0 }], [2, { x: 344, y: 0 }], [3, { x: 344, y: 166 }]]);
  const ids = new Set(saved.keys());
  for (const id of ids) {
    const viewport = { visible: new Set([id]) };
    const p = saved.get(id);
    const target = manualTarget(saved, id, { x: p.x + 41, y: p.y - 39 }, viewport, ids);
    assert.equal(target.blocked, false);
    const moved = manualLayout(systems, [], null, saved, { ...target, viewport });
    for (const [member, before] of saved) {
      assert.deepEqual(moved.positions.get(member), { x: before.x + manualGrid.x, y: before.y - manualGrid.y });
    }
  }
});

test("single and group drags follow the cursor through camera rotation and keep parallel links on card borders", () => {
  const layout = manualLayout(nodes, links);
  for (const ids of [new Set([1]), new Set([1, 2, 4])]) for (const yaw of [null, 0, .8, 2.45]) {
    const camera = l => yaw === null ? l : projectLayout(l, links, yaw, 1.05);
    const scene = camera(layout);
    const cursor = { x: -2137, y: 1920 };
    const point = scene.unproject?.(cursor) ?? cursor;
    const viewport = { visible: new Set(layout.points.keys()), project: scene.project, cardScale: scene.cardScale };
    const move = manualTarget(layout.points, 1, point, viewport, ids);
    assert.equal(move.blocked, false);
    const center = scene.project?.(move.point) ?? move.point;
    const preview = dragScene(scene, links, move.targets);
    const drop = camera(manualLayout(nodes, links, null, layout.positions, { ...move, viewport }));
    for (const frame of [preview, drop]) {
      for (const [id, p] of frame.points) {
        const before = scene.points.get(id);
        const dx = ids.has(id) ? center.x - scene.points.get(1).x : 0;
        const dy = ids.has(id) ? center.y - scene.points.get(1).y : 0;
        assert.ok(Math.hypot(p.x - before.x - dx, p.y - before.y - dy) < 1e-8);
      }
      assert.notDeepEqual(frame.edges.get(0), frame.edges.get(9));
      for (const { id, a, b } of links) {
        const edge = frame.edges.get(id);
        for (const [system, port] of [[a, edge[0]], [b, edge.at(-1)]]) {
          const p = frame.points.get(system);
          const reach = Math.max(Math.abs(port.x - p.x) / cardWidth, Math.abs(port.y - p.y) / cardHeight);
          assert.ok(Math.abs(reach - frame.cardScale / 2) < 1e-8);
        }
      }
    }
  }
});

test("tree directions preserve chain membership, parallel links and distances", () => {
  const paths = [...links, { id: 20, a: 2, b: 8, lifetime: "closed" }];
  for (const root of [null, 1, 4, 7]) {
    const radial = radialLayout(nodes, paths, root);
    for (const direction of ["up", "down", "left", "right"]) {
      const axis = ["left", "right"].includes(direction) ? "x" : "y";
      const sign = ["up", "left"].includes(direction) ? -1 : 1;
      const tree = treeLayout(nodes, paths, root, direction);
      assert.deepEqual(new Set(tree.points.keys()), new Set(radial.points.keys()));
      assert.deepEqual([...tree.edges.keys()], [...radial.edges.keys()]);
      assert.ok(tree.groups.every(g => !g.rings.length));
      for (const [id, point] of tree.points) {
        const source = tree.points.get(point.root);
        assert.equal(point.depth, radial.points.get(id).depth);
        assert.equal(Math.sign(point[axis] - source[axis]), point.depth === 0 ? 0 : sign);
        for (const other of tree.points.values()) {
          if (other !== point) assert.ok(Math.abs(other.x - point.x) >= cardWidth + 36
            || Math.abs(other.y - point.y) >= cardHeight + 48);
        }
      }
    }
  }
});

test("tree centers parents on their children and routes a shortcut around the middle branch", () => {
  const systems = Array.from({ length: 10 }, (_, id) => ({ id, pinned: id === 0 }));
  const paths = [[0, 1], [0, 2], [0, 3], [1, 4], [2, 5], [3, 6], [4, 7], [4, 8], [4, 6], [6, 9]]
    .map(([a, b], id) => ({ id, a, b }));
  for (const direction of ["down", "up", "left", "right"]) {
    const tree = treeLayout(systems, paths, 0, direction);
    const horizontal = direction === "left" || direction === "right";
    const cross = id => tree.points.get(id)[horizontal ? "y" : "x"];
    assert.equal(cross(0), (cross(1) + cross(3)) / 2);
    assert.equal(cross(4), (cross(7) + cross(8)) / 2);
    assert.equal(cross(5), cross(2));
    const detour = tree.edges.get(8);
    assert.equal(detour.length, 4);
    if (horizontal) assert.ok(detour[1].x > tree.points.get(5).x + cardWidth / 2);
    else assert.ok(detour[1].y > tree.points.get(5).y + cardHeight / 2);
    for (const scene of [tree, projectLayout(tree, paths, 0, 1), projectLayout(tree, paths, .85, 1.1)]) {
      for (const link of paths) {
        const edge = scene.edges.get(link.id);
        for (const [id, port] of [[link.a, edge[0]], [link.b, edge.at(-1)]]) {
          const point = scene.points.get(id);
          assert.ok(Math.abs(Math.max(Math.abs(port.x - point.x) / cardWidth,
            Math.abs(port.y - point.y) / cardHeight) - scene.cardScale / 2) < 1e-8);
        }
      }
    }
  }
});

test("J153051 links straight to Umokka without wrapping around Khabi in a projected tree", () => {
  const systems = ["J154726", "J112309", "J144454", "33FN-P", "J142214", "J221337", "J153051",
    "J225524", "Umokka", "Khabi", "Maila", "J104351", "Sobenah"].map((name, id) => ({ id, name, pinned: !id }));
  const paths = [[0, 1], [0, 2], [1, 3], [2, 4], [2, 5], [4, 6], [5, 7], [6, 8], [6, 9], [6, 10], [6, 11], [7, 12]]
    .map(([a, b], id) => ({ id, a, b }));
  for (const direction of ["right", "left"]) {
    const tree = treeLayout(systems, paths, 0, direction);
    const sign = direction === "right" ? 1 : -1;
    const rad = Math.PI / 180;
    for (const [yaw, pitch] of [[0, null], [0, 55], [-14, 55], [0, 45], [0, 62]]) {
      const scene = pitch === null ? tree : projectLayout(tree, paths, sign * yaw * rad, pitch * rad);
      const edge = scene.edges.get(7);
      assert.equal(edge.length, 2, `${direction} at yaw ${yaw}, pitch ${pitch}`);
      const [start, end] = edge;
      assert.ok((end.x - start.x) * sign > 0 && end.y < start.y);
      for (const [id, port] of [[6, start], [8, end]]) {
        const p = scene.points.get(id);
        const reach = Math.max(Math.abs(port.x - p.x) / cardWidth, Math.abs(port.y - p.y) / cardHeight);
        assert.ok(Math.abs(reach - scene.cardScale / 2) < 1e-8);
      }
      const khabi = scene.points.get(9);
      // By the time the link reaches the near side it must be above the label.
      const near = khabi.x - sign * (cardWidth / 2 + 15) * scene.cardScale;
      const top = khabi.y - (cardHeight / 2 + 45) * scene.cardScale;
      const t = (near - start.x) / (end.x - start.x);
      assert.ok(t > 1 || start.y + (end.y - start.y) * Math.max(0, t) < top);
    }
  }
});

test("linked trees put their shared exits on the facing branches", () => {
  const systems = Array.from({ length: 6 }, (_, id) => ({ id, pinned: id < 2 }));
  const paths = [[0, 2], [0, 3], [1, 4], [1, 5], [2, 5]].map(([a, b], id) => ({ id, a, b }));
  for (const direction of ["down", "up", "left", "right"]) {
    const tree = treeLayout(systems, paths, null, direction);
    const cross = id => tree.points.get(id)[["left", "right"].includes(direction) ? "y" : "x"];
    assert.ok(cross(3) < cross(2) && cross(2) < cross(5) && cross(5) < cross(4));
    assert.equal(tree.edges.get(4).length, 2);
  }
});

test("PYRO keeps Nielez facing J155831 without running the link past D11 and D1", () => {
  const systems = ["DELTA", "IOTA", "OMEGA", "D1", "D31", "D11", "Nielez", "Amamake", "J141434",
    "J012686", "J155831", "J155650", "J212627"].map((name, id) => ({ id, name, pinned: id < 3 }));
  const links = [[0, 3], [0, 4], [3, 5], [3, 6], [4, 7], [1, 8], [8, 9], [8, 10],
    [2, 11], [11, 12], [10, 6], [7, 12]].map(([a, b], id) => ({ id, a, b }));
  const omegaFirst = [systems[2], systems[0], systems[1], ...systems.slice(3)];
  for (const pins of [systems, omegaFirst]) for (const direction of ["up", "down"]) {
    const tree = treeLayout(pins, links, null, direction);
    for (const scene of [tree, projectLayout(tree, links, 0, 55 * Math.PI / 180)]) {
      const direction = Math.sign(scene.points.get(1).x - scene.points.get(0).x);
      const x = id => scene.points.get(id).x * direction;
      assert.ok(x(5) < x(6) && x(6) < x(10) && x(10) < x(9));
      const bridge = scene.edges.get(10);
      assert.equal(bridge.length, 2);
      assert.equal(bridge[0].y, bridge[1].y);
      for (const [i, id] of [10, 6].entries()) {
        assert.ok(Math.abs(Math.abs(bridge[i].x - scene.points.get(id).x) - cardWidth * scene.cardScale / 2) < 1e-8);
      }
    }
  }
});

test("unavoidable shortcut runs outside a leaf row, clear of parent links and tags", () => {
  const systems = Array.from({ length: 7 }, (_, id) => ({ id, pinned: id === 0 }));
  const paths = [[0, 1], [0, 2], [0, 3], [1, 4], [2, 5], [3, 6], [4, 6]]
    .map(([a, b], id) => ({ id, a, b }));
  for (const direction of ["up", "down", "left", "right"]) {
    const tree = treeLayout(systems, paths, 0, direction);
    const horizontal = direction === "left" || direction === "right";
    const axis = horizontal ? "x" : "y";
    const sign = direction === "up" || direction === "left" ? -1 : 1;
    for (const scene of [tree, projectLayout(tree, paths, 0, 1)]) {
      const detour = scene.edges.get(6);
      const clearance = (horizontal ? cardWidth / 2 : cardHeight / 2 + 24) * scene.cardScale;
      assert.equal(detour.length, 4);
      assert.ok(Math.abs(detour[1][axis] - detour[2][axis]) < 1e-8);
      assert.ok((detour[1][axis] - scene.points.get(5)[axis]) * sign > clearance);
    }
  }
});

test("long trees project without flipping at the camera and animate back to rings", () => {
  const systems = Array.from({ length: 80 }, (_, id) => ({ id, pinned: !id }));
  const paths = systems.slice(1).map(({ id }) => ({ id, a: id - 1, b: id }));
  const tree = projectLayout(treeLayout(systems, paths), paths, 0, 1.12);
  for (const { id, a, b } of paths) assert.ok(tree.points.get(a).y < tree.points.get(b).y, String(id));
  const radial = radialLayout(systems, paths);
  const frame = transitionScene(tree, radial, paths, .5);
  assert.equal(frame.edges.size, paths.length);
  assert.equal(transitionScene(tree, radial, paths, 1), radial);
});

test("chain list keeps fixed rows and stops at transit pins, even when viewing another group", () => {
  const systems = nodes.map(node => ({ ...node, pinned: node.pinned || node.id === 8 }));
  const edges = links.map(link => link.id === 8 ? { ...link, lifetime: "closed" } : link);
  const pins = new Set([1, 8, 4, 7]);
  for (const anchor of [null, 1, 7, 8]) {
    const index = chainIndex(radialLayout(systems, edges, anchor).adjacent, pins);
    assert.deepEqual([...index.order.keys()], [1, 8, 4, 7]);
    assert.deepEqual(index.lines, [
      { id: 1, next: 4, from: 0, to: 2, hops: 3, lane: 0 },
      { id: 4, next: 7, from: 2, to: 3, hops: 1, lane: 0 },
    ]);
    assert.deepEqual([...index.neighbors.get(7)], [[4, 1]]);
    assert.equal(index.neighbors.get(8).size, 0);
  }
});

test("chain list separates overlapping connections and ignores parallel duplicates", () => {
  const { adjacent } = radialLayout(nodes, [...links, { id: 11, a: 4, b: 7 }]);
  const index = chainIndex(adjacent, new Set([1, 4, 7]));
  assert.equal(index.lines.length, 3);
  assert.equal(index.lanes, 2);
  assert.equal(index.neighbors.get(4).get(1), 3);
  assert.equal(index.neighbors.get(4).get(7), 1);
});

test("manual order survives a new graph and ignores missing or duplicate pins", () => {
  const { adjacent } = radialLayout(nodes, links);
  const saved = [7, 42, 4, 7, 1];
  const index = chainIndex(adjacent, new Set([1, 4, 7, 8]), saved);
  assert.deepEqual([...index.order.keys()], [7, 4, 1, 8]);
  assert.deepEqual([...index.neighbors.get(4)].sort(), [[1, 3], [7, 1]]);
});

test("reordered overlapping brackets get independent lanes and nested ones stay inside", () => {
  const adjacent = new Map(Array.from({ length: 8 }, (_, id) => [id, [id ^ 1]]));
  const index = chainIndex(adjacent, new Set(adjacent.keys()), [0, 2, 4, 6, 3, 5, 1, 7]);
  assert.equal(index.lanes, 4);
  assert.equal(new Set(index.lines.map(line => line.lane)).size, 4);
  const outer = index.lines.find(line => line.id === 0);
  assert.equal(outer.to, 6);
  assert.ok(outer.lane > index.lines.find(line => line.id === 2).lane);
  assert.ok(outer.lane > index.lines.find(line => line.id === 4).lane);
});

test("a busy chain keeps solid and dashed overflow lines separate in a bounded gutter", () => {
  const systems = Array.from({ length: 14 }, (_, id) => ({ id, pinned: id < 9 }));
  const edges = [[0, 1], [0, 2], [0, 3], [0, 4], [0, 9], [9, 5], [9, 6], [9, 7], [9, 8]]
    .map(([a, b], id) => ({ a, b, id }));
  const { adjacent } = radialLayout(systems, edges);
  const index = chainIndex(adjacent, new Set(systems.filter(n => n.pinned).map(n => n.id)));
  assert.equal(index.lanes, 6);
  assert.equal(index.neighbors.get(0).size, 8);
  for (const { lane, hops } of index.lines) {
    if (lane >= 4) assert.equal(lane, hops === 1 ? 4 : 5);
  }
});

test("shared systems include shortcuts via intermediate pins", () => {
  const left = radialLayout(nodes, links, 1);
  const right = radialLayout(nodes, links, 4);
  assert.deepEqual([...left.points.keys()].sort(), [1, 2, 3, 4, 6, 7]);
  assert.deepEqual([...right.points.keys()].sort(), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(left.groups.length, 1);
  assert.equal(left.points.get(4).depth, 2);
  assert.equal(hopDistances(left.adjacent, 1).get(4), 2);
  assert.equal(right.points.get(4).depth, 0);
  assert.equal(hopDistances(left.adjacent, 1).get(5), 2);
});

test("parallel links and links between visible pins survive, closed links stay hidden", () => {
  const closed = { id: 10, a: 2, b: 8, lifetime: "closed" };
  const focused = radialLayout(nodes, [...links, closed], 1);
  assert.deepEqual([...focused.edges.keys()].sort(), [0, 1, 2, 5, 6, 7, 8, 9]);
  assert.notDeepEqual(focused.edges.get(0), focused.edges.get(9));
  assert.equal(focused.points.has(8), false);
});

test("a four-jump chain through a third pin is visible from both ends, with only local side branches", () => {
  const systems = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id => ({ id, pinned: [1, 2, 5, 9].includes(id) }));
  const edges = [[1, 2], [2, 3], [4, 3], [5, 4], [1, 6], [4, 7], [2, 8]]
    .map(([a, b], id) => ({ a, b, id }));
  for (const [from, to, side] of [[1, 5, 6], [5, 1, 7]]) {
    const graph = radialLayout(systems, edges, from);
    assert.equal(graph.points.get(to).depth, 4);
    assert.deepEqual([...graph.points.keys()].sort(), [1, 2, 3, 4, 5, side]);
    for (const id of [0, 1, 2, 3]) assert.ok(graph.edges.has(id));
    assert.equal(graph.edges.size, 5);
  }
  const cut = edges.map(link => link.id === 2 ? { ...link, lifetime: "closed" } : link);
  assert.equal(radialLayout(systems, cut, 1).points.has(5), false);
});

test("a transit pin exposes the route to a K-space exit, but not other branches or the gate network", () => {
  const systems = ["C5", "C5", "C3", "LS", "HS", "C6", "NS"].map((kind, i) =>
    ({ id: i + 1, class: kind, pinned: i < 2 }));
  const edges = [[1, 2], [2, 3], [3, 4], [4, 5], [2, 6], [6, 7]]
    .map(([a, b], id) => ({ a, b, id, lifetime: b === 7 ? "closed" : "stable" }));
  const chain = radialLayout(systems, edges, 1);
  assert.deepEqual([...chain.points.keys()].sort(), [1, 2, 3, 4]);
  assert.deepEqual([...chain.edges.keys()].sort(), [0, 1, 2]);
  assert.equal(chain.points.get(4).depth, 3);
});

test("overview and a missing pin both include disconnected systems", () => {
  for (const anchor of [null, 999]) {
    const layout = radialLayout(nodes, links, anchor);
    assert.equal(layout.points.size, nodes.length);
    assert.equal(layout.edges.size, links.length);
  }
});

test("joining groups starts at the old positions and separates a reverse parallel link", () => {
  const systems = [1, 2, 3, 4].map(id => ({ id, pinned: id === 1 || id === 4 }));
  const edges = [{ id: 1, a: 1, b: 2 }, { id: 2, a: 3, b: 4 }];
  const overview = radialLayout(systems, edges);
  const before = structuredClone(overview.points);
  edges.push({ id: 3, a: 2, b: 3 });
  const joined = radialLayout(systems, edges);
  const first = transitionScene(overview, joined, edges, 0);
  for (const [id, point] of before) {
    assert.equal(first.points.get(id).x, point.x);
    assert.equal(first.points.get(id).y, point.y);
  }
  assert.ok(first.edges.has(3));
  assert.equal(hopDistances(joined.adjacent, 1).get(4), 3);
  assert.ok(joined.edges.has(3));
  edges.push({ id: 4, a: 3, b: 2 });
  const doubled = radialLayout(systems, edges);
  assert.deepEqual(doubled.points, joined.points);
  assert.notDeepEqual(doubled.edges.get(3), [...doubled.edges.get(4)].reverse());
});

test("a shortcut updates distances and drops unrelated transit branches without waiting for fit", () => {
  const systems = [1, 2, 3, 4, 5].map(id => ({ id, pinned: [1, 2, 4].includes(id) }));
  const edges = [[1, 2], [2, 3], [3, 4], [4, 5]].map(([a, b], id) => ({ a, b, id }));
  const chain = radialLayout(systems, edges, 1);
  edges.push({ id: 4, a: 1, b: 4 });
  const joined = radialLayout(systems, edges, 1);
  assert.ok(chain.points.has(3));
  assert.equal(joined.points.has(3), false);
  assert.equal(hopDistances(joined.adjacent, 1).get(4), 1);
  assert.ok(joined.edges.has(4));
  assert.equal(joined.edges.has(3), false);
  assert.equal(joined.points.get(4).depth, 1);
});

test("D31 shortcut keeps D3 on the route to Amamake, including after reload", () => {
  const systems = ["OMEGA", "D", "D3", "D31", "Amamake"].map((name, id) =>
    ({ name, id, pinned: id < 2, class: id === 4 ? "LS" : "C5" }));
  const paths = [[0, 1], [1, 2], [2, 3], [3, 4], [3, 1]].map(([a, b], id) => ({ a, b, id }));
  for (const root of [0, 1, null]) {
    const old = radialLayout(systems, paths.slice(0, -1), root);
    const next = radialLayout(systems, paths, root);
    assert.equal(next.points.get(2).depth, next.points.get(3).depth);
    assert.equal(old.points.get(3).depth - next.points.get(3).depth, 1);
    for (const project of [layout => layout, layout => projectLayout(layout, paths.filter(l => layout.edges.has(l.id)), .65, .95)]) {
      const start = project(old), end = project(next);
      const links = paths.filter(l => end.edges.has(l.id));
      for (const t of [0, .1, .5, .95, 1]) {
        const frame = transitionScene(start, end, links, t);
        assert.ok(frame.edges.has(4));
        for (const { id, a, b } of links) {
          for (const [i, system] of [a, b].entries()) {
            const p = frame.points.get(system), port = frame.edges.get(id).at(i ? -1 : 0);
            assert.ok(Math.abs(Math.max(Math.abs(port.x - p.x) / cardWidth,
              Math.abs(port.y - p.y) / cardHeight) - frame.cardScale / 2) < 1e-8);
          }
        }
      }
      const final = transitionScene(start, end, links, 1);
      assert.deepEqual(final.points, project(radialLayout(systems, paths, root)).points);
      assert.equal(final.edges.size, links.length);
    }
  }
});

test("OMEGA keeps Amamake outside the D3–DELTA edge when D31 gets a shortcut", () => {
  const systems = ["OMEGA", "01", "06", "30", "D31", "D3", "Amamake", "D", "D1", "D2", "Nielez"]
    .map((name, id) => ({ id, name, pinned: [0, 7, 9].includes(id), class: [6, 10].includes(id) ? "LS" : "C5" }));
  const links = [[0, 1], [1, 2], [1, 3], [3, 4], [4, 5], [4, 6], [7, 8], [7, 9], [8, 10], [5, 7], [4, 7]]
    .map(([a, b], id) => ({ id, a, b }));
  const before = radialLayout(systems, links.slice(0, -1), 0);
  const after = radialLayout(systems, links, 0);
  const [d3, delta, exit] = [5, 7, 6].map(id => after.points.get(id));
  assert.ok(d3.angle < delta.angle && delta.angle < exit.angle);
  for (const project of [layout => layout, layout => projectLayout(layout,
    links.filter(l => layout.edges.has(l.id)), 0, 55 * Math.PI / 180)]) {
    const start = project(before), end = project(after);
    for (let i = 0; i <= 50; i++) {
      const scene = transitionScene(start, end, links, i / 50);
      for (const [id, point] of scene.points) for (const [other, q] of scene.points) {
        if (id >= other) continue;
        assert.ok(Math.abs(point.x - q.x) >= cardWidth * scene.cardScale ||
          Math.abs(point.y - q.y) >= (cardHeight + 18) * scene.cardScale);
      }
    }
  }
});

test("OMEGA leaves a wider sector for the five exits of J114003, clear of Chej", () => {
  const systems = ["OMEGA", "J114003", "03", "04", "05", "06", "Chej", "012", "Rafeme", "0124", "015", "016"]
    .map((name, id) => ({ id, name, pinned: id === 0 }));
  const paths = systems.slice(1).map(({ id }) => ({ id, a: id <= 6 ? 0 : 1, b: id }));
  const layout = radialLayout(systems, paths, 0);
  const hub = layout.points.get(1);
  const angle = id => Math.acos(Math.cos(layout.points.get(id).angle - hub.angle));
  assert.ok(angle(6) > Math.PI / 2.4 && angle(2) > Math.PI / 2.4);
  assert.ok(angle(6) - angle(8) > Math.PI / 4);
  for (const id of [7, 8, 9, 10, 11]) assert.ok(layout.points.get(id).y < hub.y);
  for (const [id, point] of layout.points) for (const [other, q] of layout.points) {
    if (other > id) assert.ok(Math.abs(point.x - q.x) > cardWidth || Math.abs(point.y - q.y) > cardHeight + 24);
  }
});

test("dragging a branch on its orbit in 2D and rotated 3D carries children", () => {
  const systems = Array.from({ length: 8 }, (_, id) => ({ id, pinned: id === 0 }));
  const paths = [[0, 1], [0, 2], [0, 3], [0, 4], [1, 5], [5, 6], [3, 7]]
    .map(([a, b], id) => ({ id, a, b }));
  const layout = radialLayout(systems, paths, 0);
  const { rx, ry } = layout.groups[0].rings[0];
  for (const scene of [layout, projectLayout(layout, paths, .85, .95)]) {
    assert.equal(branchTarget(layout, scene, 0, scene.points.get(1)), null);
    assert.equal(branchTarget(layout, scene, 1, scene.points.get(0)), null);
    for (const angle of [-Math.PI, -.02, 0, .02, 1.8]) {
      const desired = { x: rx * Math.cos(angle), y: ry * Math.sin(angle) };
      const cursor = scene.project?.(desired) ?? desired;
      const target = branchTarget(layout, scene, 1, cursor);
      assert.ok(Math.hypot(target.point.x - cursor.x, target.point.y - cursor.y) < 1e-7);
      const saved = new Map([[target.key, { ...target.direction, order: 1 }]]);
      const moved = radialLayout(systems, paths, 0, false, saved);
      for (const id of [1, 5, 6]) {
        const p = moved.points.get(id);
        assert.ok(Math.cos(p.angle - angle) > .99999);
        assert.equal(p.depth, layout.points.get(id).depth);
      }
      const first = moved.points.get(1);
      for (const id of [2, 3, 4]) {
        const p = moved.points.get(id);
        assert.ok(Math.abs(p.x - first.x) > cardWidth || Math.abs(p.y - first.y) > cardHeight + 24);
      }
      saved.clear();
      assert.deepEqual(radialLayout(systems, paths, 0, false, saved).points, layout.points);
    }
  }
});

test("orbit spacing scales every ring without changing manual directions or depths", () => {
  const systems = Array.from({ length: 19 }, (_, id) => ({ id, pinned: id === 0 }));
  const paths = systems.slice(1).map(({ id }) => ({ id, a: Math.floor((id - 1) / 5), b: id }));
  const initial = radialLayout(systems, paths, 0);
  const target = branchTarget(initial, initial, 1, { x: 350, y: 120 });
  const saved = new Map([[target.key, { ...target.direction, order: 1 }]]);
  const base = radialLayout(systems, paths, 0, false, saved);
  for (const factor of [.8, 1, 1.5]) {
    const layout = radialLayout(systems, paths, 0, false, saved, factor);
    for (const [id, point] of layout.points) {
      const old = base.points.get(id);
      assert.equal(point.depth, old.depth);
      assert.equal(point.angle, old.angle);
      assert.ok(Math.hypot(point.x - old.x * factor, point.y - old.y * factor) < 1e-8);
      if (!point.depth) continue;
      const { rx, ry } = layout.groups[0].rings[point.depth - 1];
      assert.ok(Math.abs(Math.hypot(point.x / rx, point.y / ry) - 1) < 1e-8);
    }
    for (const scene of [layout, projectLayout(layout, paths, .85, 1.05)]) {
      for (const [id, p] of scene.points) for (const [other, q] of scene.points) {
        if (other > id) assert.ok(Math.abs(p.x - q.x) > cardWidth * scene.cardScale ||
          Math.abs(p.y - q.y) > (cardHeight + 24) * scene.cardScale);
      }
    }
  }
});

test("two connected first-ring neighbours never line up across their root", () => {
  const nodes = [1, 2, 3].map(id => ({ id, pinned: id === 1 }));
  const edges = [[1, 2], [2, 3], [3, 1]].map(([a, b], id) => ({ id, a, b }));
  const { points } = radialLayout(nodes, edges, 1);
  const a = points.get(2), b = points.get(3);
  assert.ok(Math.abs(a.x * b.y - a.y * b.x) > cardWidth * cardHeight);
});

test("background orbits match the actual positions in overview and focused chains", () => {
  for (const anchor of [null, 1, 4]) {
    const { points, groups } = radialLayout(nodes, links, anchor);
    for (const group of groups) {
      assert.equal(group.rings.length, group.levels.length - 1);
      for (const { x, y, root, depth } of points.values()) {
        if (root !== group.root || depth === 0) continue;
        const { rx, ry } = group.rings[depth - 1];
        const distance = Math.hypot((x - group.x) / rx, (y - group.y) / ry);
        assert.ok(Math.abs(distance - 1) < 1e-8);
      }
    }
  }
});


test("separate overview reserves whole orbits across bridges, islands and isolated pins", () => {
  const systems = Array.from({ length: 11 }, (_, id) => ({ id, pinned: [0, 3, 7, 10].includes(id) }));
  const edges = [[0, 1], [1, 2], [3, 4], [4, 5], [5, 6], [7, 8], [8, 9], [2, 5]]
    .map(([a, b], id) => ({ id, a, b }));
  const compact = radialLayout(systems, edges);
  const split = radialLayout(systems, edges, null, true);
  assert.notDeepEqual(split.points, compact.points);
  assert.deepEqual([...split.edges.keys()], [...compact.edges.keys()]);
  assert.deepEqual(radialLayout(systems, edges, 3, true), radialLayout(systems, edges, 3));

  for (const scene of [split, ...[0, .8, 1.65, 3.8].map(yaw => projectLayout(split, edges, yaw, 1.05))]) {
    for (const group of scene.groups) {
      const outer = group.rings.at(-1);
      if (!outer) continue;
      for (const other of scene.groups) {
        if (group === other) continue;
        const ring = other.rings.at(-1);
        const center = scene.points.get(other.root);
        for (let i = 0; i < 128; i++) {
          const angle = Math.PI * i / 64;
          const x = (ring?.x ?? center.x) + (ring?.rx ?? 0) * Math.cos(angle) + (ring?.shear ?? 0) * Math.sin(angle);
          const y = (ring?.y ?? center.y) + (ring?.ry ?? 0) * Math.sin(angle);
          const v = (y - (outer.y ?? group.y)) / outer.ry;
          const u = (x - (outer.x ?? group.x) - v * (outer.shear || 0)) / outer.rx;
          assert.ok(Math.hypot(u, v) > 1);
          if (!ring) break;
        }
      }
    }
  }
});

test("rotation keeps projected card centres on their orbits, with a common size and no overlap", () => {
  const layout = radialLayout(nodes, links);
  for (const pitch of [18, 55, 62]) {
    let previous;
    for (let step = 0; step <= 1440; step++) {
      const scene = projectLayout(layout, links, step * Math.PI / 720, pitch * Math.PI / 180);
      const scale = scene.cardScale;
      assert.ok(scale > 0 && scale <= 1);
      for (const [id, point] of scene.points) {
        const original = layout.points.get(id);
        const world = scene.unproject(point);
        assert.ok(Math.hypot(world.x - original.x, world.y - original.y) < 1e-8);
        if (previous) {
          const last = previous.points.get(id);
          assert.ok(Math.hypot(point.x - last.x, point.y - last.y) * 1.25 < 12);
        }
        if (original.depth) {
          const group = scene.groups.find(g => g.root === original.root);
          const ring = group.rings[original.depth - 1];
          const v = (point.y - ring.y) / ring.ry;
          const u = (point.x - ring.x - v * ring.shear) / ring.rx;
          assert.ok(Math.abs(Math.hypot(u, v) - 1) < 1e-8);
        }
        assert.equal(point.scale, scale);
        for (const other of scene.points.values()) {
          if (other === point) continue;
          assert.ok(Math.abs(point.x - other.x) >= cardWidth * scale ||
            Math.abs(point.y - other.y) >= (cardHeight + 40) * scale);
        }
      }
      previous = scene;
    }
  }
});

test("ordinary orbit keeps the original directions and reverses immediately at both tilt limits", () => {
  let view = { yaw: 0, pitch: 55 };
  for (const [dy, pitch] of [[20, 50.6], [200, 18], [-10, 20.2], [-220, 62], [10, 59.8]]) {
    view = orbitAngles(view, null, 0, dy);
    assert.equal(view.yaw, 0);
    assert.ok(Math.abs(view.pitch - pitch) < 1e-8);
  }
  const diagonal = orbitAngles(view, null, 10, 20);
  assert.equal(diagonal.yaw, -3.5);
  assert.ok(Math.abs(diagonal.pitch - 55.4) < 1e-8);
});

test("follow uses the projected grab point above, below and beside the pivot", () => {
  const rad = Math.PI / 180;
  const layout = radialLayout(nodes, links);
  const scene = projectLayout(layout, links, 0, 45 * rad);
  const center = scene.points.get(1);
  for (const [x, y] of [[0, -120], [0, 120], [200, 0], [-200, 0]]) {
    const point = { x: center.x + x, y: center.y + y };
    const follow = scene.beginOrbit(center, point, null, 1);
    const start = { yaw: 0, pitch: 45 };
    const move = orbitAngles(start, follow, 0, 10);
    const next = projectLayout(layout, links, move.yaw * rad, move.pitch * rad);
    const grab = next.project(scene.unproject(point)), pivot = next.project(follow.pivot);
    const marker = follow.marker(next, move.yaw, move.pitch);
    assert.ok(Math.hypot(marker.x - grab.x, marker.y - grab.y) < 1e-8);
    assert.ok(Math.abs(grab.y - pivot.y - y - 10) < 2, JSON.stringify({ x, y, move }));
    const back = orbitAngles(move, follow, 0, -10);
    assert.ok(Math.abs(back.pitch - start.pitch) + Math.abs(back.yaw) < .1);
    if (!x) {
      const limit = orbitAngles(start, follow, 0, 500);
      assert.equal(limit.pitch, y < 0 ? 62 : 18);
      assert.notEqual(orbitAngles(limit, follow, 0, -1).pitch, limit.pitch);
    }
  }
});

test("follow stays active outside the rings and continues through horizontal extrema", () => {
  const scene = projectLayout(radialLayout(nodes, links), links, 0, 55 * Math.PI / 180);
  const center = scene.points.get(1);
  const far = scene.beginOrbit(center, { x: center.x, y: center.y - 4000 }, null, .1);
  const marker = far.marker(scene, 0, 55);
  assert.ok(Math.hypot(marker.x - center.x, marker.y - center.y + 4000) < 1e-8);
  assert.ok(orbitAngles({ yaw: 0, pitch: 55 }, far, 10, 0).yaw > 0);
  for (const [x, y] of [[300, 0], [0, 120], [0, -120], [150, -10]]) {
    const follow = scene.beginOrbit(center, { x: center.x + x, y: center.y + y }, null, 1);
    let view = { yaw: 0, pitch: 55 };
    const sign = Math.sign(orbitAngles(view, follow, 4, 0).yaw);
    for (let i = 0; i < 140; i++) {
      const next = orbitAngles(view, follow, 4, 0);
      assert.ok(sign * (next.yaw - view.yaw) > 0 && Math.abs(next.yaw - view.yaw) <= 6.001);
      view = next;
    }
  }
});

test("orbit marker remains on the grabbed part of a card through a turn and tilt", () => {
  const layout = radialLayout(nodes, links);
  const scene = projectLayout(layout, links, 0, .6);
  const card = scene.points.get(2);
  const grab = { x: card.x + 23 * card.scale, y: card.y - 8 * card.scale };
  const follow = scene.beginOrbit(scene.points.get(1), grab, 2, .5);
  for (const [yaw, pitch] of [[35, 18], [95, 62], [210, 45]]) {
    const next = projectLayout(layout, links, yaw * Math.PI / 180, pitch * Math.PI / 180);
    const moved = next.points.get(2);
    const marker = follow.marker(next, yaw, pitch);
    assert.ok(Math.abs((marker.x - moved.x) / moved.scale - 23) < 1e-8);
    assert.ok(Math.abs((marker.y - moved.y) / moved.scale + 8) < 1e-8);
  }
});

test("follow orbit tracks horizontal motion around a fixed viewport centre after panning", () => {
  const rad = Math.PI / 180;
  for (const layout of [radialLayout(nodes, links), treeLayout(nodes, links, null, "right")]) {
    const scene = projectLayout(layout, links, 40 * rad, 48 * rad);
    const center = scene.points.get(1);
    const card = scene.points.get(2);
    const grab = { x: card.x + 17, y: card.y - 5 };
    assert.equal(scene.beginOrbit(center, center, null, 1), null);
    for (const scale of [.4, 1.5]) for (const id of [2, null]) {
      const follow = scene.beginOrbit(center, grab, id, scale);
      const point = id ? layout.points.get(id) : scene.unproject(grab);
      const pivot = layout.points.get(1);
      assert.ok(Math.hypot(follow.pivot.x - pivot.x, follow.pivot.y - pivot.y) < 1e-8);
      const offset = scene => {
        const a = scene.project(pivot), b = scene.project(point);
        return { x: (b.x - a.x) * scale, y: (b.y - a.y) * scale };
      };
      let previous = offset(scene);
      let view = { yaw: 40, pitch: 48 };
      for (let i = 1; i <= 20; i++) {
        const target = offset(projectLayout(layout, links, (40 + i) * rad, 48 * rad));
        view = orbitAngles(view, follow, target.x - previous.x, 0);
        previous = target;
        const actual = offset(projectLayout(layout, links, view.yaw * rad, view.pitch * rad));
        const error = Math.hypot(actual.x - target.x, actual.y - target.y);
        assert.ok(error < 2, `tracking error ${error}px at step ${i}`);
      }
    }
  }
});

test("zoom preserves the pointer anchor and all projected offsets, including across former zoom thresholds", () => {
  const layout = radialLayout(nodes, links);
  for (const scene of [layout, projectLayout(layout, links, .7, 1.05)]) {
    const view = { x: -55, y: 80, width: 1300, height: 900, scale: .8 };
    const screen = (camera, p) => ({
      x: camera.width / 2 + camera.x + p.x * camera.scale,
      y: camera.height / 2 + camera.y + p.y * camera.scale,
    });
    const cursor = screen(view, scene.points.get(2));
    const camera = { ...view };
    for (const zoom of [.32, .36, .54, .72, 1.25, 2.2, .8]) {
      Object.assign(camera, zoomAt(camera, cursor, zoom));
      for (const p of [...scene.points.values(), ...[...scene.edges.values()].flat()]) {
        const before = screen(view, p), after = screen(camera, p);
        for (const axis of ["x", "y"]) {
          const expected = cursor[axis] + (before[axis] - cursor[axis]) * zoom / view.scale;
          assert.ok(Math.abs(after[axis] - expected) < 1e-8);
        }
      }
    }
  }
});

test("only blocked radial links can bend into an arc and badges follow its tangent", () => {
  const scene = { points: new Map([[0, { x: 0, y: 0 }], [1, { x: 900, y: 0 }], [2, { x: 450, y: 0 }]]),
    groups: [], adjacent: new Map(), cardScale: 1, tree: false };
  const draw = () => transitionScene(scene, scene, [{ id: 1, a: 0, b: 1 }], .5).edges.get(1);
  const arc = draw();
  assert.ok(arc.curved);
  assert.equal(arc[0].y, cardHeight / 2);
  assert.equal(arc.at(-1).y, cardHeight / 2);
  for (const point of arc) {
    if (Math.abs(point.x - 450) < cardWidth / 2) assert.ok(point.y > cardHeight / 2 + 14);
  }
  const badge = inlineBadgeBox({ nx: 0, ny: 1, length: 200, atOffset: x => ({ x, y: 90 - x*x/500 }) },
    26, 20, 6, 6, box => box.x > 20);
  assert.equal(badge.y, 90 - badge.x*badge.x/500);
  scene.points.get(2).y = -125;
  assert.equal(draw().length, 2);
});

test("HOME612 to HOME311 clears cards and tags from each initial viewpoint without moving systems", () => {
  const coords = [[127,785],[1285,78],[370,707],[492,565],[695,404],[978,314],[1171,224],[792,583],
    [795,215],[1080,490],[383,399],[516,225],[140,410],[875,768],[359,900],[1302,471]];
  const points = new Map(coords.map(([x, y], id) => [id, { x, y }]));
  const scene = { points, groups: [{ root: 4, x: 695, y: 404, rings: [{ rx: 1200, ry: 640 }] }],
    adjacent: new Map(), cardScale: .6, tree: false };
  const links = [[0,1],[0,2],[2,3],[3,4],[4,5],[5,6],[6,1],[4,7],[4,8],[4,9],[4,10],[4,11],[10,12],[7,13],[2,14],[9,15]]
    .map(([a, b], id) => ({ id, a, b }));
  const flat = transitionScene(scene, scene, links, .5);
  assert.deepEqual([...flat.points.values()].map(({ x, y }) => [x, y]), coords);
  assert.ok([...flat.edges.values()].slice(1).every(edge => edge.length === 2));
  assert.ok(flat.edges.get(0).length <= 4);
  // The chosen views leave the intervening cards and labels clear.
  for (const frame of [flat, ...[0, .5, 1, 1.35].map(yaw => projectLayout({ ...scene }, links, yaw, .95))]) {
    const path = frame.edges.get(0);
    assert.ok(path.length > 2);
    const w = cardWidth * frame.cardScale, h = cardHeight * frame.cardScale;
    for (const [id, p] of frame.points) {
      if (id < 2) {
        const port = path.at(id ? -1 : 0);
        assert.ok(Math.abs(Math.max(Math.abs(port.x - p.x) / w, Math.abs(port.y - p.y) / h) - .5) < 1e-8);
        continue;
      }
      const tag = 23 * frame.cardScale;
      const local = v => ({ x: v.x - p.x + w / 2, y: v.y - p.y + h / 2 + tag });
      for (let i = 1; i < path.length; i++) {
        assert.equal(visibleEdge(local(path[i - 1]), local(path[i]), w, h + tag), null);
      }
    }
  }
  const first = projectLayout(scene, links, 0, .95);
  const route = first.routes.get(0);
  const [a, b] = [points.get(0), points.get(1)];
  const span = Math.hypot((b.x - a.x) / orbitAspect, b.y - a.y);
  assert.ok(route.height >= .3 * span);
  // No lateral bend or lifted polyline, even in this crowded corridor.
  for (const [i, p] of route.path.entries()) {
    const t = i / (route.path.length - 1);
    assert.ok(Math.abs(p.x - (a.x + t * (b.x - a.x))) < 1e-8);
    assert.ok(Math.abs(p.y - (a.y + t * (b.y - a.y))) < 1e-8);
    assert.ok(Math.abs(p.z - 4 * route.height * t * (1 - t)) < 1e-8);
  }
  for (const yaw of [.5, 1, 1.35, 2.4, 3.14, 5]) {
    // A cold start at a different yaw/pitch must produce the same world path.
    const cold = projectLayout({ ...scene }, links, yaw, .65);
    assert.deepEqual(cold.routes.get(0), route);
    const frame = projectLayout(scene, links, yaw, .95);
    assert.equal(frame.routes.get(0), route);
    const path = frame.edges.get(0);
    assert.ok(path.curved);
    for (const point of path.slice(1, -1)) {
      assert.ok(route.path.some(sample => {
        const projected = frame.project(sample);
        return Math.hypot(projected.x - point.x, projected.y - point.y) < 1e-8;
      }));
    }
  }
});

test("parallel radial shortcuts keep separate arches with reversed endpoints and a closed link", () => {
  const points = new Map([[1, { x: -450, y: 0 }], [2, { x: 450, y: 0 }], [3, { x: 0, y: 0 }]]);
  const layout = { points, groups: [], adjacent: new Map(), cardScale: 1, tree: false };
  const links = [{ id: 1, a: 1, b: 2 }, { id: 2, a: 2, b: 1 }, { id: 3, a: 1, b: 2, lifetime: "closed" }];
  const initial = projectLayout(layout, links, 0, .95);
  assert.equal(initial.routes.size, 2);
  assert.ok(initial.routes.get(1).height > 0);
  assert.ok(initial.routes.get(2).height > initial.routes.get(1).height);
  for (const yaw of [0, Math.PI / 2, Math.PI]) {
    const frame = projectLayout(layout, links, yaw, .95);
    assert.ok(frame.edges.get(1).curved && frame.edges.get(2).curved);
    assert.deepEqual(frame.routes.get(2).path[0], { x: 450, y: 0, z: 0 });
    assert.deepEqual(frame.routes.get(2).path.at(-1), { x: -450, y: 0, z: 0 });
  }
});

test("3D keeps one elevated world path through a full orbit and clips only at the two cards", () => {
  const points = new Map([[1, { x: -450, y: 0 }], [2, { x: 450, y: 0 }], [3, { x: 0, y: 0 }]]);
  const scene = { points, groups: [], adjacent: new Map(), cardScale: 1, tree: false };
  const links = [{ id: 1, a: 1, b: 2 }, { id: 2, a: 3, b: 2 }];
  const initial = projectLayout(scene, links, 0, .95);
  const path = initial.routes.get(1).path;
  assert.ok(path[0].z === 0 && path.at(-1).z === 0 && path.some(p => p.z > 0));
  const peak = path.reduce((a, b) => a.z > b.z ? a : b);
  assert.ok(initial.project(peak).y < initial.project({ ...peak, z: 0 }).y);
  for (let step = 0; step <= 360; step++) {
    const yaw = step * Math.PI / 180;
    const frame = projectLayout(scene, links, yaw, .70 + .38 * Math.cos(yaw));
    const edge = frame.edges.get(1);
    assert.equal(frame.routes.get(1).path, path);
    assert.ok(edge.curved && edge.height > 0);
    assert.equal(frame.edges.get(2).length, 2);
    const projectedPeak = frame.project(peak);
    assert.ok(edge.some(p => Math.hypot(p.x - projectedPeak.x, p.y - projectedPeak.y) < 1e-8));
    for (const [id, port] of [[1, edge[0]], [2, edge.at(-1)]]) {
      const p = frame.points.get(id);
      assert.ok(Math.abs(Math.max(Math.abs(port.x - p.x) / cardWidth,
        Math.abs(port.y - p.y) / cardHeight) - frame.cardScale / 2) < 1e-8);
    }
  }
  assert.deepEqual(projectLayout(scene, links, 0, .95).edges, initial.edges);
});

test("dense branches keep edge ports on card borders at extreme tilt", () => {
  const systems = Array.from({ length: 41 }, (_, id) => ({ id, pinned: id === 0 }));
  const edges = systems.slice(1).map(({ id }) => ({ id, a: Math.floor((id - 1) / 4), b: id }));
  const layout = radialLayout(systems, edges, 0);
  for (const yaw of [0, .63, 1.4, 3.2]) {
    const scene = projectLayout(layout, edges, yaw, 62 * Math.PI / 180);
    for (const { id, a, b } of edges) {
      const ports = scene.edges.get(id);
      for (const [i, system] of [a, b].entries()) {
        const p = scene.points.get(system);
        const port = ports.at(i ? -1 : 0);
        const x = Math.abs(p.x - port.x) / cardWidth;
        const y = Math.abs(p.y - port.y) / cardHeight;
        assert.ok(Math.abs(Math.max(x, y) - p.scale / 2) < 1e-8);
      }
    }
  }
});


test("isolated chains follow the cut, pilots and alternate paths without changing pins", () => {
  const systems = [{ id: 1, pinned: true }, { id: 2, last_cut_at: 4 }, { id: 3, last_cut_at: 5 }, { id: 4 }, { id: 5 }];
  const edges = [{ id: 1, a: 2, b: 3 }, { id: 2, a: 3, b: 4 }, { id: 3, a: 1, b: 3, lifetime: "closed" }];
  const pilots = [{ system_id: 2, online: true }, { system_id: 4, online: false }, { system_id: 5 }];
  const roots = isolatedRoots(systems, edges);
  assert.deepEqual([...isolatedChains(roots, pilots)], [[3, pilots.slice(0, 2)]]);
  assert.equal(isolatedChains(roots, []).size, 0);
  assert.equal(isolatedRoots(systems, [...edges, { a: 1, b: 4 }]).size, 0);
  for (const layout of [radialLayout, treeLayout]) {
    const branch = layout(systems, edges, 3);
    assert.deepEqual([...branch.points.keys()].sort(), [2, 3, 4]);
    assert.deepEqual([...branch.edges.keys()], [1, 2]);
    assert.equal(branch.groups[0].root, 3);
    for (const scene of [branch, projectLayout(branch, edges, .4, .75)]) {
      for (const scale of [.2, 1, 2]) {
        for (const { id, a, b } of edges.slice(0, 2)) {
          const points = scene.edges.get(id);
          for (const [node, port] of [[a, points[0]], [b, points.at(-1)]]) {
            const center = scene.points.get(node);
            const reach = Math.max(Math.abs(port.x - center.x) / cardWidth, Math.abs(port.y - center.y) / cardHeight);
            assert.ok(Math.abs((reach - (center.scale || 1) / 2) * scale) < 1e-8);
          }
        }
      }
    }
  }
  systems[3].pinned = true;
  assert.equal(isolatedRoots(systems, edges).size, 0);
});

test("hiding an isolated chain lasts only for the chosen cut", () => {
  const nodes = [{ id: 1, pinned: true }, { id: 2, last_cut_at: 5, status: "safe" },
    { id: 3 }, { id: 4, last_cut_at: 5 }];
  const links = [{ a: 2, b: 3 }];
  const pilots = [{ system_id: 3, online: false }, { system_id: 4, online: true }];
  const hidden = new Map([[2, 5]]);
  const visible = () => [...isolatedChains(isolatedRoots(nodes, links, hidden), pilots).keys()];
  assert.deepEqual(visible(), [4]);
  pilots[0].online = true;
  nodes[3].last_cut_at = 6;
  assert.deepEqual(visible(), [4]);
  links.push({ a: 1, b: 2 });
  assert.deepEqual(visible(), [4]);
  links.pop();
  nodes[1].last_cut_at = 7;
  assert.deepEqual(visible(), [2, 4]);
  hidden.set(2, 7);
  nodes[2].last_cut_at = 8;
  assert.deepEqual(visible(), [3, 4]);
  hidden.set(3, 8);
  assert.deepEqual(visible(), [4]);
  hidden.delete(3);
  assert.deepEqual(visible(), [3, 4]);
});

test("lifetime range narrows from discovery and counts down in minutes", () => {
  const values = { C140: 1440, C391: 2880, U319: 2880 };
  const bounds = wormholeLifetime("", Object.keys(values), values, 100);
  const at = hours => 100 + hours * 3600;
  assert.equal(remainingLifetime(bounds, at(0)), "24–48 ч");
  assert.equal(remainingLifetime(bounds, at(20)), "4–28 ч");
  assert.equal(remainingLifetime(bounds, at(25)), "до 23 ч");
  assert.equal(remainingLifetime(bounds, at(48)), "Expired");
  assert.equal(remainingLifetime(wormholeLifetime("C140", [], values, 100), at(20)), "4 ч");
  assert.equal(remainingLifetime(wormholeLifetime("U319", [], values, 100), at(20)), "28 ч");
  assert.equal(remainingLifetime([101, 101], 100), "1 мин");
  assert.equal(wormholeLifetime("", [], {}, 100), null);
});

test("a horizontal tree joins facing sides in fan order, without crossings or shared ports", () => {
  const systems = Array.from({ length: 8 }, (_, id) => ({ id, pinned: id === 0 }));
  const paths = [[0, 1], [0, 2], [1, 3], [1, 4], [1, 5], [6, 1], [1, 7], [1, 4]]
    .map(([a, b], id) => ({ id, a, b }));
  for (const direction of ["left", "right"]) for (const rows of [.75, 1, 1.5]) {
    const tree = treeLayout(systems, paths, 0, direction, rows);
    const sign = direction === "right" ? 1 : -1;
    for (const scene of [tree, projectLayout(tree, paths, 0, 1)]) {
      const used = new Set(), fan = [];
      for (const { id, a, b } of paths) {
        const edge = scene.edges.get(id);
        assert.equal(edge.length, 2);
        for (const [i, node] of [a, b].entries()) {
          const p = scene.points.get(node), other = scene.points.get(i ? a : b);
          assert.ok(Math.abs(edge[i].x - p.x - Math.sign(other.x - p.x) * cardWidth * scene.cardScale / 2) < 1e-8);
          assert.ok(Math.abs(edge[i].y - p.y) < cardHeight * scene.cardScale / 2);
          const key = [node, i, edge[i].x > p.x, edge[i].y.toFixed(3)].join();
          assert.ok(!used.has(key));
          used.add(key);
        }
        if (id > 1) fan.push(a === 1 ? edge : [...edge].reverse());
      }
      fan.sort((p, q) => p[0].y - q[0].y);
      for (let i = 1; i < fan.length; i++) assert.ok(fan[i][1].y > fan[i - 1][1].y);
      assert.ok((fan[0][1].x - fan[0][0].x) * sign > 0);
    }
  }
});

test("row spacing changes only vertical gaps and survives a new system in free layout", () => {
  const systems = Array.from({ length: 5 }, (_, id) => ({ id, pinned: id === 0, origins: [0] }));
  const paths = [[0, 1], [0, 2], [0, 3], [0, 4]].map(([a, b], id) => ({ id, a, b }));
  const gaps = layout => {
    const ys = [...layout.points].filter(([id]) => id).map(([, p]) => p.y).sort((a, b) => a - b);
    return ys.slice(1).map((y, i) => y - ys[i]);
  };
  for (const rows of [.75, 1, 1.5]) {
    const step = 4 * manualGrid.y * rows;
    const tree = treeLayout(systems, paths, 0, "right", rows);
    assert.deepEqual(gaps(tree), [step, step, step]);
    assert.equal(tree.points.get(1).x, 8 * manualGrid.x);
    assert.equal(treeLayout(systems, paths, 0, "down", rows).points.get(1).y, step);

    const arrange = (count, saved, move, factor = rows) =>
      manualLayout(systems.slice(0, count), paths.slice(0, count - 1), null, saved, move, undefined, undefined, factor);
    const first = arrange(4, new Map([[0, { x: 0, y: 0 }]]), { id: 0, tree: "right" });
    assert.deepEqual(gaps(first), [step, step]);
    const grown = arrange(5, new Map(JSON.parse(JSON.stringify([...first.positions]))));
    assert.deepEqual(gaps(grown), [step, step, step]);
    // Moving the slider rearranges a saved tree at once.
    assert.deepEqual(gaps(arrange(5, grown.positions, undefined, 1.25)), Array(3).fill(5 * manualGrid.y));
  }
});
