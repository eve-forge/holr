import assert from "node:assert/strict";
import test from "node:test";
import { cardHeight, cardWidth, detachedMembers, hideChains, hopDistances, isCutOff, manualGrid, manualLayout, placementLinks, projectLayout, radialLayout, treeLayout } from "../web/layout.js";

const nodes = [1,2,3,4,5,6].map(id => ({
  id, pinned: id === 1 || id === 6, origins: id === 6 ? [6] : id === 5 ? [1,6] : [1]
}));
const links = [[1,2],[2,3],[3,4],[1,5],[5,6]].map(([a,b],id) => ({ a,b,id }));
const cut = links.filter(l => l.id !== 1);

test("a cut preserves all card positions but never adds a route, edge or hop", () => {
  const saved = JSON.parse(JSON.stringify(links));
  const placed = placementLinks(nodes, cut, saved);
  for (const layout of [radialLayout, treeLayout]) {
    for (const root of [null, 1]) {
      const before = layout(nodes, links, root);
      const after = layout(nodes, placed, root);
      assert.deepEqual(after.points, before.points);
      assert.ok(after.points.has(4));
      assert.ok(!after.edges.has(1));
      assert.ok(!hopDistances(after.adjacent, 1).has(4));
      assert.deepEqual(detachedMembers(nodes, after.adjacent), new Map([[1, [3,4]]]));
      for (const [yaw,pitch] of [[0,0.4],[2.2,1.08]]) {
        const projected = projectLayout(after, cut, yaw, pitch);
        assert.deepEqual(projected.points, projectLayout(before, links, yaw, pitch).points);
        assert.ok(!projected.edges.has(1));
      }
    }
  }
});

test("reconnection, alternate paths and deleted endpoints retire placement links", () => {
  const placed = placementLinks(nodes, cut, links);
  assert.deepEqual(placementLinks(nodes, links, placed), links);
  const detour = [...cut, {id: 6, a:4, b:5}];
  assert.deepEqual(placementLinks(nodes, detour, placed), detour);
  assert.ok(!placementLinks(nodes.filter(n => n.id !== 2), [], placed).some(l => l.a === 2 || l.b === 2));
});

const xy = ({ x, y }) => [x, y];
const saved = new Map(nodes.map(({ id }) => [id, { x: id * 24 * manualGrid.x, y: id * 12 * manualGrid.y }]));

test("a free layout tree follows the standard template in all directions and grows after reload", () => {
  const fork = [...nodes, { id: 7, origins: [1] }];
  const extended = [...links, { id: 5, a: 2, b: 7 }];
  for (const tree of ["up", "down", "left", "right"]) {
    const first = manualLayout(nodes, links, 1, saved, { id: 1, tree });
    const restored = new Map(JSON.parse(JSON.stringify([...first.positions])));
    const layout = manualLayout(fork, extended, null, restored);
    const template = treeLayout(fork.filter(n => n.origins.length === 1 && n.origins[0] === 1),
      extended.filter(l => l.b !== 5 && l.b !== 6), 1, tree);
    for (const [id, point] of template.points) {
      const { x, y } = saved.get(1);
      assert.deepEqual(xy(layout.positions.get(id)), [x + point.x, y + point.y]);
    }
    for (const id of [5, 6]) assert.deepEqual(layout.positions.get(id), saved.get(id));
    for (const scene of [layout, projectLayout(layout, extended, .7, 1.05)]) {
      for (const { id, a, b } of extended) {
        const path = scene.edges.get(id);
        for (const [node, port] of [[a, path[0]], [b, path.at(-1)]]) {
          const p = scene.points.get(node);
          const radius = Math.max(Math.abs(port.x - p.x) / cardWidth, Math.abs(port.y - p.y) / cardHeight);
          assert.ok(Math.abs(radius - scene.cardScale / 2) < 1e-8);
        }
      }
    }
  }
});

test("a free layout tree avoids occupied levels, keeps cuts stable and can be released in place", () => {
  const occupied = new Map(saved);
  occupied.set(6, { x: saved.get(1).x, y: saved.get(1).y + manualGrid.y * 4 });
  const first = manualLayout(nodes, links, null, occupied, { id: 1, tree: "down" });
  assert.deepEqual(first.positions.get(6), occupied.get(6));
  assert.ok(first.positions.get(2).y - occupied.get(6).y > cardHeight);
  const detached = manualLayout(nodes, cut, null, first.positions, undefined, undefined, placementLinks(nodes, cut, links));
  assert.deepEqual(detached.positions, first.positions);
  assert.ok(!detached.edges.has(1));
  assert.ok(!hopDistances(detached.adjacent, 1).has(4));
  const manual = manualLayout(nodes, links, null, first.positions, { id: 1, tree: null });
  assert.equal(manual.positions.get(1).tree, undefined);
  for (const [id, p] of manual.positions) assert.deepEqual(xy(p), xy(first.positions.get(id)));
  const unpinned = manualLayout(nodes.map(n => ({ ...n, pinned: false })), links, null, first.positions);
  assert.deepEqual(unpinned.positions, manual.positions);
});

test("two free layout trees keep independent directions and respect hand-placed cards", () => {
  const both = [...nodes, { id: 7, origins: [6] }];
  const paths = [...links, { id: 5, a: 6, b: 7 }];
  const left = manualLayout(both, paths, null, saved, { id: 1, tree: "left" });
  const point = { x: 0, y: 0 };
  const moved = manualLayout(both, paths, null, left.positions, { id: 3, point });
  const right = manualLayout(both, paths, null, moved.positions, { id: 6, tree: "right" });
  assert.deepEqual(right.positions.get(3), point);
  assert.deepEqual(right.positions.get(5), saved.get(5));
  assert.ok(right.positions.get(7).x > saved.get(6).x);
  assert.ok(right.positions.get(2).x < saved.get(1).x);
  assert.deepEqual(manualLayout(both, paths, 6, right.positions).positions, right.positions);
  const reapplied = manualLayout(both, paths, null, right.positions, { id: 1, tree: "left" });
  assert.deepEqual(reapplied.positions.get(3), left.positions.get(3));
  assert.deepEqual(reapplied.positions.get(7), right.positions.get(7));
});

test("focus includes detached members on a fresh client, hiding preserves shared nodes and coordinates", () => {
  for (const layout of [radialLayout, treeLayout, manualLayout]) {
    assert.ok(layout(nodes, cut, 1).points.has(4));
    const all = layout(nodes, links);
    const visible = hideChains(all, nodes, links, new Set([1]));
    assert.deepEqual([...visible.points.keys()].sort(), [5,6]);
    assert.deepEqual(visible.points.get(5), all.points.get(5));
    assert.deepEqual([...visible.edges.keys()], [4]);
    assert.equal(hideChains(all, nodes, links, new Set([1,6])).points.size, 0);
  }
});

test("a system is cut off when no open link leads to another pin", () => {
  assert.equal(isCutOff(3, nodes, links), false);
  assert.equal(isCutOff(3, nodes, cut), true);
  assert.equal(isCutOff(3, nodes, links.map(l => l.id === 1 ? { ...l, lifetime: "closed" } : l)), true);
  assert.equal(isCutOff(3, nodes.map(n => ({ ...n, pinned: n.id === 3 })), cut), true);
});
