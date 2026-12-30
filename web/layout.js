import { t } from "./i18n.js";
export const cardWidth = 244;
export const cardHeight = 62;
export const tau = 2 * Math.PI;
export const minPitch = 18, maxPitch = 62;
const radians = Math.PI / 180;
const ringWidth = cardWidth + 100;
const ringHeight = cardHeight + 104;
export const orbitAspect = ringWidth / ringHeight;
// The radial map chooses its arches in world coordinates before projection.
const spatialRoutes = new WeakMap();
function projectionBounds(layout) {
  // A parallel projection gives the manual map an unbounded drag plane.
  // Moving an outer card must not change the camera for every other card.
  if (layout.positions) return { cx: 0, cy: 0, extent: Infinity };
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { x, y } of layout.points.values()) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  const cx = (left + right) / 2, cy = (top + bottom) / 2;
  // Trees can extend far beyond their root. Also include unoccupied orbit arcs.
  let extent = layout.tree ? Math.max(ringHeight, Math.hypot((right - cx) / orbitAspect, bottom - cy)) : ringHeight;
  for (const group of layout.groups) {
    const distance = Math.hypot((group.x - cx) / orbitAspect, group.y - cy);
    extent = Math.max(extent, distance + (group.rings.at(-1)?.ry || 0));
  }
  return { cx, cy, extent };
}

// Project once per camera orientation. Pan and zoom are a final 2D transform,
// identical for orbits, card centres, ports and hit testing.
export function projectLayout(layout, links, yaw, pitch) {
  const { points: source, groups } = layout;
  if (!source.size) return layout;
  const { cx, cy, extent } = projectionBounds(layout);
  const { rotate, project, unproject, k, tilt } = projection(cx, cy, extent, yaw, pitch);
  function beginOrbit(center, point, nodeId, scale) {
    const pivot = unproject(center);
    // A card faces the viewer. Keep the grab offset unless its centre is the pivot.
    const card = points.get(nodeId);
    const distance = p => Math.hypot(p.x - center.x, p.y - center.y) * scale;
    const start = card && distance(card) >= 8 ? card : point;
    if (distance(start) < 8) return null;
    const grabbed = unproject(start);
    const radius = p => Math.hypot((p.x - cx) / orbitAspect, p.y - cy);
    // Empty space beyond the rings can cross the perspective horizon when
    // zoomed out. Continue the gesture on a local plane through the pivot.
    const far = radius(grabbed) > 1.5 * extent || radius(pivot) > 1.5 * extent
      || tilt + k * (start.y - cy) < .1 * tilt;
    const offset = (angle, elevation) => {
      if (far) {
        const turn = angle * radians - yaw;
        const x = (start.x - center.x) * scale / orbitAspect;
        const y = (start.y - center.y) * scale / tilt;
        return { x: (x * Math.cos(turn) - y * Math.sin(turn)) * orbitAspect,
          y: (x * Math.sin(turn) + y * Math.cos(turn)) * Math.cos(elevation * radians) * 1.48 };
      }
      const { project } = projection(cx, cy, extent, angle * radians, elevation * radians);
      const a = project(pivot), b = project(grabbed);
      return { x: (b.x - a.x) * scale, y: (b.y - a.y) * scale };
    };
    // Reproject the same map point as the camera moves. Cards stay face-on,
    // so a grab away from the card centre keeps its position within the card.
    function marker(scene, angle, elevation) {
      const current = start === card && scene.points.get(nodeId);
      if (current) {
        const ratio = current.scale / card.scale;
        return { x: current.x + (point.x - card.x) * ratio, y: current.y + (point.y - card.y) * ratio };
      }
      if (!far) return scene.project(grabbed);
      const origin = scene.project(pivot);
      const delta = offset(angle, elevation);
      return { x: origin.x + delta.x / scale, y: origin.y + delta.y / scale };
    }
    // Choose directions once. The horizontal derivative changes sign at the
    // sides of the orbit and must not reverse the same drag there.
    const a = yaw / radians, p = pitch / radians;
    const turn = offset(a + .5, p), back = offset(a - .5, p);
    const tiltSlope = offset(a, p + .5).y - offset(a, p - .5).y;
    const side = Math.abs(turn.y - back.y) > 0.5 && Math.abs(tiltSlope) < .4;
    return { pivot, offset, marker, horizontal: turn.x > back.x ? 1 : -1,
      vertical: Math.sign(side ? turn.y - back.y : tiltSlope) || -1, side };
  }
  const points = new Map();
  for (const [id, point] of source) {
    const projected = project(point);
    if (layout.tree) projected.parent = point.parent;
    points.set(id, projected);
  }
  const cardScale = commonCardScale(points, layout.labelled);
  for (const point of points.values()) point.scale = cardScale;

  const orbits = groups.map(group => {
    const { x, y } = rotate(group.x, group.y);
    const t = 1 - k * y;
    const rings = group.rings.map(({ rx, ry }) => {
      // The perspective image of an ellipse is a shifted, sheared ellipse.
      // Reparameterize by the unit circle so the canvas can draw it exactly.
      const u = k * ry, d = t * t - u * u;
      return { x: cx + x * t / d, y: cy + tilt * (y * t + ry * u) / d,
        rx: rx / Math.sqrt(d), ry: tilt * ry / d, shear: x * u / d };
    });
    return { root: group.root, rings };
  });
  // Tree ports and gaps between upright cards depend on the current projection.
  // A route chosen at the first camera angle may be blocked at the next one.
  if (layout.tree) {
    const scene = connectPoints(points, orbits, layout.adjacent, links, cardScale, layout.tree);
    return { ...scene, project, unproject, beginOrbit };
  }
  let routes = spatialRoutes.get(layout);
  if (!routes) {
    routes = radialRoutes(layout, links);
    spatialRoutes.set(layout, routes);
  }
  const edges = new Map();
  for (const link of links) {
    const route = routes.get(link.id);
    if (!route || link.lifetime === "closed") continue;
    const a = points.get(link.a), b = points.get(link.b);
    const path = route.path?.map(project);
    edges.set(link.id, displayRoute(route, path, a, b, cardScale));
  }
  return { points, groups: orbits, edges, cardScale, adjacent: layout.adjacent, tree: layout.tree,
    project, unproject, beginOrbit, routes };
}

function projection(cx, cy, extent, yaw, pitch) {
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const sinPitch = Math.sin(pitch), cosPitch = Math.cos(pitch);
  const k = .38 * sinPitch / extent;
  const tilt = cosPitch * 1.48;
  const rotate = (x, y) => ({
    x: (x - cx) * cos - (y - cy) * sin * orbitAspect,
    y: (x - cx) * sin / orbitAspect + (y - cy) * cos,
  });
  function project(point) {
    const { x, y } = rotate(point.x, point.y);
    const z = point.z ?? 0;
    const depth = 1 / (1 - k * y - .38 * cosPitch * z / extent);
    return { x: cx + x * depth, y: cy + (y * tilt - z * sinPitch * 1.48) * depth,
      opacity: 1 - .7 * Math.max(0, Math.min(1, (depth - 1.04) / .34)) };
  }
  function unproject(point, z = 0) {
    const dy = point.y - cy;
    const plane = 1 - .38 * cosPitch * z / extent;
    const divisor = tilt + k * dy;
    if (divisor < .1 * tilt) return { x: cx, y: cy };
    const y = (dy * plane + z * sinPitch * 1.48) / divisor;
    const x = (point.x - cx) * (plane - k * y);
    return { x: cx + x * cos + y * sin * orbitAspect, y: cy - x * sin / orbitAspect + y * cos };
  }
  return { rotate, project, unproject, k, tilt };
}

// Use deltas since the previous event so reversing at a tilt limit works immediately.
export function orbitAngles({ yaw, pitch }, follow, dx, dy) {
  const clamp = value => Math.max(minPitch, Math.min(maxPitch, value));
  if (!follow) return { yaw: yaw - dx * .35, pitch: clamp(pitch - dy * .22) };

  // Measure pixels per degree at the grabbed point. Use the midpoint of each
  // short step so event coalescing and reversing a drag give the same result.
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 6));
  const { offset, horizontal, vertical, side } = follow;
  function step(a, p) {
    const left = offset(a - .5, p), right = offset(a + .5, p);
    const speedX = Math.abs(right.x - left.x), speedY = Math.abs(right.y - left.y);
    // At the sides tilt hardly moves the point. Follow the tangent instead,
    // retaining a little horizontal leverage at the exact turning point.
    if (side) {
      const x = Math.max(speedX, speedY * .15);
      const speed = Math.hypot(x, speedY);
      const travel = horizontal * dx * x + vertical * dy * speedY;
      return { yaw: travel / (speed * Math.max(2 / 3, speed)), pitch: 0 };
    }
    const turn = horizontal * dx / Math.max(2 / 3, speedX, speedY * .5);
    const tilt = Math.abs(offset(a, p + .5).y - offset(a, p - .5).y);
    return { yaw: turn, pitch: vertical * dy / Math.max(1.5, tilt) };
  }
  for (let i = 0; i < steps; i++) {
    const first = step(yaw, pitch);
    const delta = step(yaw + first.yaw / (2 * steps), clamp(pitch + first.pitch / (2 * steps)));
    yaw += delta.yaw / steps;
    pitch = clamp(pitch + delta.pitch / steps);
  }
  return { yaw, pitch };
}

// Reserve space for the label and the connection without moving any centre.
const cardSpacingX = cardWidth + 36, cardSpacingY = cardHeight + 48;

function commonCardScale(points, labelled) {
  const ordered = [...points].sort((a, b) => a[1].x - b[1].x);
  const width = labelled ? cardWidth + 8 : cardSpacingX;
  let scale = 1;
  for (let i = 0; i < ordered.length; i++) {
    const [id, a] = ordered[i];
    for (let j = i + 1; j < ordered.length; j++) {
      const [other, b] = ordered[j];
      const dx = (b.x - a.x) / width;
      if (dx >= scale) break;
      // In a compact manual layout only a label on the lower card needs the gap.
      const height = labelled && !labelled.has(a.y > b.y ? id : other) ? cardHeight + 10 : cardSpacingY;
      const dy = Math.abs(b.y - a.y) / height;
      scale = Math.min(scale, Math.max(dx, dy));
    }
  }
  return scale;
}

export const cameraGestures = { left: t("ЛКМ"), right: t("ПКМ"), "alt-left": t("Alt + ЛКМ"), "alt-right": t("Alt + ПКМ") };

export function cameraBindings(saved) {
  const [pan, orbit] = (saved || "").split(",");
  return pan !== orbit && Object.hasOwn(cameraGestures, pan) && Object.hasOwn(cameraGestures, orbit)
    ? { pan, orbit } : { pan: "left", orbit: "alt-left" };
}

export function bindCamera(bindings, action, gesture) {
  const other = action === "pan" ? "orbit" : "pan";
  return { [action]: gesture, [other]: bindings[other] === gesture ? bindings[action] : bindings[other] };
}

export function cameraDrag(bindings, event, perspective) {
  if (event.pointerType === "touch") return "pan";
  if (event.button !== 0 && event.button !== 2) return null;
  const gesture = (event.altKey ? "alt-" : "") + (event.button === 2 ? "right" : "left");
  if (gesture === bindings.pan) return "pan";
  return perspective && gesture === bindings.orbit ? "orbit" : null;
}

export function zoomAt(view, point, scale) {
  const ratio = scale / view.scale;
  return { scale,
    x: view.x + (point.x - view.width / 2 - view.x) * (1 - ratio),
    y: view.y + (point.y - view.height / 2 - view.y) * (1 - ratio) };
}

const groupGap = 108;
const radialGap = Math.SQRT2;

export function k162End(link) {
  if (link.kind === "gate") return -1;
  return link.direction === "outbound" ? 1 : link.direction === "inbound" ? 0 : -1;
}

export function wormholeCode(code) {
  return code === "K162" || code === "?" || code === "GATE" ? "" : code || "";
}

function catalogRange(code, candidates, values) {
  const keys = code ? [code] : candidates;
  if (!keys.length || !values) return null;
  const found = keys.map(item => values[item]);
  return found.every(value => value > 0) ? [Math.min(...found), Math.max(...found)] : null;
}

export function wormholeMassRange(link, code, candidates, totals) {
  const saved = code === wormholeCode(link?.code) && link?.total_mass_t;
  return saved > 0 ? [saved, saved] : catalogRange(code, candidates, totals);
}

export function wormholeLifetime(code, candidates, minutes, firstSeen) {
  return catalogRange(code, candidates, minutes)?.map(value => firstSeen + value * 60) ?? null;
}

export function remainingLifetime(bounds, now) {
  const [min, max] = bounds.map(end => Math.max(0, Math.ceil((end - now) / 60)));
  const format = minutes => {
    const h = Math.floor(minutes / 60), m = minutes % 60;
    if (!h) return m + t(" мин");
    return h + t(" ч") + (m ? " " + m + t(" мин") : "");
  };
  if (min === max) return max ? format(max) : "Expired";
  if (!min) return t("до ") + format(max);
  if (!(min % 60 || max % 60)) return min / 60 + "–" + max / 60 + t(" ч");
  return format(min) + " – " + format(max);
}

export function wormholeTypeLabel(link, formatMass) {
  if (link.kind === "gate") return "";
  const code = wormholeCode(link.code) || link.inferred_code || "";
  const total = link.total_mass_t ?? link.inferred_total_mass_t;
  return code && formatMass && total > 0 ? code + " · " + formatMass(total) : code;
}

// Screen-space dimensions keep the leader short even on a long or curved link.
export function portCallout(port, next, side, width, height, clear) {
  const vertical = side === 0 || side === 2;
  const outward = side === 0 || side === 3 ? -1 : 1;
  const preferred = vertical ? (next.x > port.x ? -1 : 1) : (next.y < port.y ? 1 : -1);
  for (const gap of [14, 26, 38]) {
    for (const sign of [preferred, -preferred]) {
      const dx = vertical ? sign : outward;
      const dy = vertical ? outward : sign;
      const elbow = port.x + dx * gap;
      const bottom = port.y + (dy < 0 ? -gap : gap + height - 5);
      const x = elbow + dx * width / 2;
      const box = { x, y: bottom - height / 2, left: x - width / 2, right: x + width / 2,
        top: bottom - height, bottom, elbow, end: elbow + dx * width };
      if (clear(box)) return box;
    }
  }
  return null;
}

// Intersect the ray to the selection with the usable screen, inset by half
// the button. Slide along that edge if another card occupies the best spot.
export function edgeIndicator(point, area, width, height, clear) {
  const cx = (area.left + area.right) / 2, cy = (area.top + area.bottom) / 2;
  const dx = point.x - cx, dy = point.y - cy;
  const rx = Math.max(0, cx - area.left - width / 2);
  const ry = Math.max(0, cy - area.top - height / 2);
  const tx = dx ? rx / Math.abs(dx) : Infinity;
  const ty = dy ? ry / Math.abs(dy) : Infinity;
  const distance = Math.min(tx, ty, 1);
  const x = cx + dx * distance, y = cy + dy * distance;
  const vertical = tx < ty;
  const limit = vertical ? ry : rx;
  const step = vertical ? height + 4 : width + 4;
  function placement(offset) {
    const left = Math.round(x - width / 2 + (vertical ? 0 : offset));
    const top = Math.round(y - height / 2 + (vertical ? offset : 0));
    return { left, top, right: left + width, bottom: top + height,
      angle: Math.atan2(point.y - top - height / 2, point.x - left - width / 2) };
  }
  const preferred = placement(0);
  if (clear(preferred)) return preferred;
  for (let d = step; d <= 2 * limit; d += step) {
    for (const offset of [-d, d]) {
      if (Math.abs((vertical ? y - cy : x - cx) + offset) > limit) continue;
      const box = placement(offset);
      if (clear(box)) return box;
    }
  }
  return preferred;
}

export function visibleEdge(from, to, width, height) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  let start = 0;
  let end = 1;
  for (const [origin, delta, limit] of [[from.x, dx, width], [from.y, dy, height]]) {
    if (!delta) {
      if (origin < 0 || origin > limit) return null;
      continue;
    }
    const first = -origin / delta;
    const last = (limit - origin) / delta;
    start = Math.max(start, Math.min(first, last));
    end = Math.min(end, Math.max(first, last));
    if (start > end) return null;
  }
  const center = (start + end) / 2;
  const length = Math.hypot(dx, dy) || 1;
  return { x: from.x + dx * center, y: from.y + dy * center, nx: -dy / length, ny: dx / length,
    length: (end - start) * length };
}

// Slide along the visible segment only. The line must enter and leave the
// badge, with a little exposed stroke between it and each connection port.
export function inlineBadgeBox(anchor, width, height, startGap, endGap, clear) {
  const { nx, ny, length } = anchor;
  const extent = Math.min(width / Math.abs(ny), height / Math.abs(nx)) / 2;
  const low = -length / 2 + extent + startGap;
  const high = length / 2 - extent - endGap;
  if (low > high) return null;
  const center = Math.max(low, Math.min(0, high));
  const limit = Math.min(90, length * .28, Math.max(high - center, center - low));
  // Try the midpoint, then alternate sides in three-pixel steps.
  for (let i = 0; i <= 2 * Math.ceil(limit / 3); i++) {
    const offset = center + (i % 2 ? -1 : 1) * Math.ceil(i / 2) * 3;
    if (offset < low || offset > high) continue;
    const { x, y } = anchor.atOffset?.(offset) ?? { x: anchor.x + ny * offset, y: anchor.y - nx * offset };
    const box = { x, y, left: x - width / 2, right: x + width / 2, top: y - height / 2, bottom: y + height / 2 };
    if (clear(box)) return box;
  }
  return null;
}

// Keep time and mass together, shortening the time before dropping text.
// On short edges keep the variable-capacity symbol if it fits on its own.
export function linkWarningBox({ time, shortTime, mass, iconWidth = 0 }, sizeWidth, maxWidth, measure, place) {
  if (!time && !mass && !iconWidth) return null;
  const massTextWidth = mass ? Math.ceil(measure(mass)) : 0;
  const variants = [[time, mass, 6, iconWidth]];
  if (time || mass) {
    variants.push([shortTime || time, mass, 3, iconWidth]);
    if (iconWidth) variants.push([shortTime || time, mass, 3, 0], [null, null, 0, iconWidth]);
  }
  for (const [text, state, padding, icon] of variants) {
    const timeWidth = text ? Math.ceil(measure(text)) + 2 * padding : 0;
    const massWidth = state ? massTextWidth + 2 * padding : 0;
    const width = sizeWidth + timeWidth + massWidth + icon;
    if (width > maxWidth) continue;
    const box = place(width);
    if (box) return { box, time: text, timeWidth, mass: state, massWidth, iconWidth: icon };
  }
  return null;
}

const isKnownSpace = (node) => ["HS", "LS", "NS", "POCH"].includes(node.class);

// A cut-off system has no path to any pinned system but itself.
export function isCutOff(id, nodes, links) {
  const adjacent = new Map(nodes.map(node => [node.id, []]));
  for (const { a, b, lifetime } of links) {
    if (lifetime === "closed") continue;
    adjacent.get(a)?.push(b);
    adjacent.get(b)?.push(a);
  }
  const reached = hopDistances(adjacent, id);
  return !nodes.some(node => node.pinned && node.id !== id && reached.has(node.id));
}

// Each origin is counted separately even if a detached branch reaches a different pin.
export function detachedMembers(nodes, adjacent) {
  const component = new Map(), detached = new Map();
  for (const { id } of nodes) {
    if (component.has(id)) continue;
    for (const member of hopDistances(adjacent, id).keys()) component.set(member, id);
  }
  for (const { id, origins } of nodes) {
    for (const root of origins) {
      if (component.get(id) === component.get(root)) continue;
      if (!detached.has(root)) detached.set(root, []);
      detached.get(root).push(id);
    }
  }
  return detached;
}

// Collapse each path at the first other pin. A — B — C must not imply A — C.
export function chainIndex(adjacent, pins, savedOrder = []) {
  const neighbors = new Map([...pins].map(id => [id, new Map()]));
  for (const [start, exits] of neighbors) {
    const distance = new Map([[start, 0]]);
    for (const [id, hops] of distance) {
      for (const next of adjacent.get(id)) {
        if (distance.has(next)) continue;
        if (pins.has(next)) {
          if (!exits.has(next)) exits.set(next, hops + 1);
        } else distance.set(next, hops + 1);
      }
    }
  }

  // Only the lines depend on topology. Never reshuffle pins when a link changes.
  const order = new Set(savedOrder.filter(id => pins.has(id)));
  for (const id of pins) order.add(id);
  return chainTracks(neighbors, [...order]);
}

// Allocate lanes from the outside in. Long brackets enclose short ones.
// Only the rows change during sorting; reuse the cached path distances.
export function chainTracks(neighbors, ids) {
  const order = new Map(ids.map((id, row) => [id, row]));
  const lines = [];
  const ends = [];
  for (const [id, from] of order) {
    const exits = [...neighbors.get(id)].sort(([a], [b]) => order.get(b) - order.get(a));
    for (const [next, hops] of exits) {
      const to = order.get(next);
      if (to <= from) continue;
      let lane = 0;
      while (lane < 4 && ends[lane] > from) lane++;
      // On very dense maps reserve separate overflow rails for each style.
      if (lane === 4 && hops > 1) lane++;
      ends[lane] = to;
      lines.push({ id, next, from, to, hops, lane });
    }
  }
  const depth = Math.min(4, ends.length);
  for (const line of lines) {
    if (line.lane < depth) line.lane = depth - 1 - line.lane;
  }
  return { order, neighbors, lines, lanes: ends.length };
}

function chainSystems(adjacent, pins, anchor, nodes) {
  const visible = new Set([anchor]);
  if (nodes.some(n => n.origins?.includes(anchor))) {
    for (const node of nodes) {
      if (node.origins?.includes(anchor)) visible.add(node.id);
    }
  } else {
    // Older snapshots only describe connectivity.
    for (const id of visible) {
      if (id !== anchor && pins.has(id)) continue;
      for (const next of adjacent.get(id)) visible.add(next);
    }
  }
  if (pins.size === 1) return visible;

  // Keep the shortest paths through transit pins to other pins and K-space
  // exits, without opening unrelated branches of the neighbouring chains.
  const distance = hopDistances(adjacent, anchor);
  const paths = new Set([...pins].filter(id => distance.has(id)));
  const knownSpace = new Set(nodes.filter(isKnownSpace).map(node => node.id));
  for (const id of knownSpace) {
    if (!distance.has(id)) continue;
    const isExit = adjacent.get(id).some(prev => !knownSpace.has(prev) && distance.get(prev) === distance.get(id) - 1);
    if (isExit) paths.add(id);
  }
  for (const id of paths) {
    visible.add(id);
    for (const next of adjacent.get(id)) {
      if (distance.get(next) === distance.get(id) - 1) paths.add(next);
    }
  }
  // A shortcut to an exit can bypass a single system. Keep the third
  // vertex visible without recursively expanding the neighbouring chain.
  const triangles = [];
  for (const id of paths) {
    if (pins.has(id)) continue;
    const neighbors = new Set(adjacent.get(id));
    for (const via of neighbors) {
      if (visible.has(via) || pins.has(via) || knownSpace.has(via)) continue;
      if (adjacent.get(via).some(end => end !== via && visible.has(end) && neighbors.has(end))) {
        triangles.push(via);
      }
    }
  }
  for (const id of triangles) visible.add(id);
  return visible;
}

// Both counters include published losses beyond the inspector's detail limit.
export function recentKillCount(times, now, windowMs = 3600000) {
  let count = 0;
  for (const time of times) if (time <= now && time > now - windowMs) count++;
  return count;
}

export function systemLabel(node) {
  return node.custom_label || "";
}

export function signatureAge(addedAt, now, latestBatch = true) {
  const age = Math.max(0, now - addedAt * 1000);
  const freshUntil = 5 * 60 * 1000;
  const day = 24 * 60 * 60 * 1000;
  if (latestBatch && age < freshUntil) return { state: "fresh", next: freshUntil - age };
  if (age <= day) return { state: "normal", next: day + 1 - age };
  return { state: "stale", next: Infinity };
}

export function selectSignature(ids, selected, anchor, id, additive, range) {
  const next = new Set(additive ? selected : []);
  const start = ids.indexOf(anchor);
  const end = ids.indexOf(id);
  if (range && start !== -1) {
    for (const item of ids.slice(Math.min(start, end), Math.max(start, end) + 1)) next.add(item);
  } else {
    if (next.has(id)) next.delete(id);
    else next.add(id);
    anchor = id;
  }
  return { selected: next, anchor };
}

const signatureGroup = /^(?:cosmic signatures?|(?:космическая )?сигнатура|(?:скрытый|космический) сигнал)$/iu;
const wormholeGroup = /^(?:(?:unstable |unidentified )?wormholes?|(?:нестабильная |неопознанная )?червоточина)$/iu;
const unidentifiedGroup = /^(?:(?:unidentified|unknown)(?: (?:cosmic )?signature)?|не ?опознан[ао]?|(?:неопознанн|неизвестн)(?:ая(?: сигнатура)?|ый(?: сигнал)?|о))$/iu;
const siteGroups = [
  ["data", /^(?:data sites?|область данных|район сбора данных|информационный объект)$/iu],
  ["relic", /^(?:relic sites?|область реликвий|археологический объект|район раскопок)$/iu],
  ["gas", /^(?:gas sites?|газов(?:ая область|ое облако|ый район)|месторождение газа|область газа)$/iu],
  ["combat", /^(?:combat sites?|боев(?:ой комплекс|ой район|ая область|ая зона)|район боевых действий)$/iu],
  ["ore", /^(?:ore sites?|рудное месторождение|месторождение руды)$/iu]
];

function resolvedGroup(value) {
  if (wormholeGroup.test(value)) return "wormhole";
  return siteGroups.find(([, pattern]) => pattern.test(value))?.[0];
}

function signatureType(columns) {
  // The scanner exports scan group, group and name. An unresolved group
  // can be blank, or the next available column can already be signal strength.
  const [scanGroup, group = "", name = ""] = columns.map(value => value.trim());
  if (!signatureGroup.test(scanGroup) && !unidentifiedGroup.test(scanGroup)) return resolvedGroup(scanGroup);
  const type = group || name;
  if (!type || /^(?:[-–—?]+|\d+(?:[.,]\d+)?\s*%)$/.test(type) || unidentifiedGroup.test(type)) return "unknown";
  return resolvedGroup(type) || type;
}

// Lazy Delete can replace the whole list. Never silently drop a malformed row.
export function scanSignatures(text) {
  const ids = new Set();
  const types = {};
  const valid = id => /^[A-Za-z]{3}-[0-9]{3}$/.test(id);
  // Chats can flatten scanner rows. Only split after a distance, never
  // on an ID-like string inside a site name.
  const rows = text.replace(/[\u00a0\u202f]/g, " ")
    .replace(/(\d[ \t]*(?:а\. *е\.|au|км|km|м|m))[ \t]+(?=[a-z]{3}-)/giu, "$1\n");
  for (const raw of rows.split(/\r\n?|\n/)) {
    const line = raw.trim();
    if (!line || (!ids.size && /^ID(?:\t| {2,})/i.test(line))) continue;
    const tokens = line.split(/[\s,;]+/);
    if (tokens.every(valid)) {
      for (const id of tokens) ids.add(id.toUpperCase());
    } else {
      // Preserve empty scanner columns when tabs are available.
      const [id, ...columns] = line.split(line.includes("\t") ? "\t" : / {2,}/);
      if (!columns.length || !valid(id.trim())) return null;
      const type = signatureType(columns);
      if (!type) continue;
      const key = id.trim().toUpperCase();
      ids.add(key);
      if (type !== "unknown") types[key] = type;
    }
  }
  return ids.size ? { ids: [...ids], types } : null;
}

// Only components that have lost a link and cannot reach any pin need a temporary root.
// Build this index on topology changes. Pilot movement only changes the counts.
export function isolatedRoots(nodes, links, hiddenCuts = new Map()) {
  const roots = new Map();
  if (!nodes.some(n => n.last_cut_at != null)) return roots;
  const adjacent = new Map(nodes.map(n => [n.id, []]));
  for (const { a, b, lifetime } of links) {
    if (lifetime === "closed") continue;
    adjacent.get(a).push(b);
    adjacent.get(b).push(a);
  }
  const byId = new Map(nodes.map(n => [n.id, n]));
  const seen = new Set();
  for (const { id } of nodes) {
    if (seen.has(id)) continue;
    let root = null, pinned = false;
    const queue = [id];
    seen.add(id);
    for (const current of queue) {
      const node = byId.get(current);
      pinned ||= node.pinned;
      if (node.last_cut_at != null && (!root || node.last_cut_at > root.last_cut_at)) root = node;
      for (const next of adjacent.get(current)) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    // Hide only this cut, even if a later cut picks the very same root.
    if (pinned || !root || hiddenCuts.get(root.id) === root.last_cut_at) continue;
    for (const member of queue) roots.set(member, root.id);
  }
  return roots;
}

export function isolatedChains(roots, pilots) {
  const chains = new Map();
  for (const pilot of pilots) {
    const root = roots.get(pilot.system_id);
    if (root == null) continue;
    if (!chains.has(root)) chains.set(root, []);
    chains.get(root).push(pilot);
  }
  return chains;
}

// Keep just the old bridges needed to place disconnected pieces. A real
// alternate path, a deleted endpoint or a reconnection retires the bridge.
export function placementLinks(nodes, links, previous = []) {
  const parent = new Map(nodes.map(n => [n.id, n.id]));
  const root = id => {
    while (parent.get(id) !== id) {
      parent.set(id, parent.get(parent.get(id)));
      id = parent.get(id);
    }
    return id;
  };
  const join = (a, b) => {
    if (!parent.has(a) || !parent.has(b)) return false;
    const left = root(a), right = root(b);
    if (left === right) return false;
    parent.set(left, right);
    return true;
  };
  const result = links.filter(l => l.lifetime !== "closed");
  for (const { a, b } of result) join(a, b);
  for (const link of previous) {
    if (link && join(link.a, link.b)) {
      result.push({ id: link.id, a: link.a, b: link.b, placementOnly: true });
    }
  }
  return result.sort((a, b) => a.id - b.id);
}

function adjacency(nodes, links) {
  const adjacent = new Map(nodes.map((node) => [node.id, []]));
  for (const link of links) {
    adjacent.get(link.a).push(link.b);
    adjacent.get(link.b).push(link.a);
  }
  return adjacent;
}

// Keep the placement graph private. All consumers of layout.adjacent see
// only traversable links, including chain counts and route previews.
function chainForest(nodes, links, anchor) {
  links = links.filter(link => link.lifetime !== "closed");
  const adjacent = adjacency(nodes, links);
  const live = links.some(l => l.placementOnly) ? adjacency(nodes, links.filter(l => !l.placementOnly)) : adjacent;
  const assigned = new Set();
  const pins = new Set(nodes.filter((node) => node.pinned).map((node) => node.id));
  const visible = pins.has(anchor) ? chainSystems(live, pins, anchor, nodes)
    : live.has(anchor) ? new Set(hopDistances(live, anchor).keys()) : null;
  const groups = [];
  const queue = [];
  let head = 0;
  const seed = (id) => {
    const group = { root: id, levels: [[]], rings: [], x: 0, y: 0, flipX: 1, flipY: 1,
      bounds: [-cardWidth / 2, -cardHeight / 2, cardWidth / 2, cardHeight / 2] };
    groups.push(group);
    assigned.add(id);
    queue.push({ id, group, depth: 0 });
  };
  const expand = () => {
    while (head < queue.length) {
      const { id, group, depth } = queue[head++];
      const children = new Set(adjacent.get(id).filter(next => !assigned.has(next) && (!visible || visible.has(next))));
      for (const neighbor of siblingOrder(children, adjacent)) {
        assigned.add(neighbor);
        group.levels[depth + 1] ??= [];
        group.levels[depth + 1].push({ id: neighbor, parent: id });
        queue.push({ id: neighbor, group, depth: depth + 1 });
      }
    }
  };
  if (visible) {
    seed(anchor);
    expand();
    for (const id of visible) {
      if (assigned.has(id)) continue;
      seed(id);
      expand();
    }
    links = links.filter(({ a, b }) => visible.has(a) && visible.has(b));
  } else {
    for (const id of pins) seed(id);
    expand();
    for (const node of nodes) {
      if (assigned.has(node.id)) continue;
      seed(node.id);
      expand();
    }
  }

  return { groups, adjacent, live, links, visible };
}

// A direction belongs to one fork. If a shortcut changes the parent, the
// old preference must not redirect an unrelated branch.
export const branchKey = (root, parent, id) => [root, parent, id].join(":");

// Convert the cursor back to the original orbit plane. Keep the offset
// relative to the parent so turning a branch carries its descendants along.
export function branchTarget(layout, scene, id, cursor) {
  const p = layout.points.get(id);
  if (!p?.depth || layout.tree) return null;
  const group = layout.groups.find(g => g.root === p.root);
  const { x, y, flipX, flipY } = group;
  const { rx, ry } = group.rings[p.depth - 1];
  const world = scene.unproject?.(cursor) ?? cursor;
  const u = (world.x - x) / rx, v = (world.y - y) / ry;
  const length = Math.hypot(u, v);
  if (length < .1) return null;
  const target = { x: x + rx * u / length, y: y + ry * v / length };
  const offset = Math.atan2(v * flipY, u * flipX) - layout.points.get(p.parent).angle;
  return { key: branchKey(p.root, p.parent, id), direction: { offset, flipX, flipY },
    point: scene.project?.(target) ?? target };
}

function applyDirections(group, level, points, angles, directions, radius, adjacent) {
  let pivot = -1, latest = -1;
  for (const [i, { id, parent }] of level.entries()) {
    const saved = directions.get(branchKey(group.root, parent, id));
    if (!saved) continue;
    angles[i] = points.get(parent).angle + saved.offset;
    group.orientation = [saved.flipX, saved.flipY];
    if (saved.order > latest) {
      latest = saved.order;
      pivot = i;
    }
  }
  if (pivot < 0 || level.length === 1) return;
  const base = angles[pivot];
  if (points.get(level[0].parent).depth === 0 && level.length === 2 && adjacent.get(level[0].id).includes(level[1].id)) {
    angles[1 - pivot] = base + (pivot ? -1 : 1) * Math.PI / 2;
    return;
  }
  // Keep the drop angle exact. Displace neighbours only when their cards
  // would occupy the same space, including across the 0 / 2π seam.
  const step = 2 * Math.asin(radialGap / (2 * radius));
  const rest = angles.map((angle, i) => ({ i, delta: ((angle - base) % tau + tau) % tau }))
    .filter(p => p.i !== pivot).sort((a, b) => a.delta - b.delta);
  let previous = 0;
  for (const [j, { i, delta }] of rest.entries()) {
    previous = Math.max(previous + step, Math.min(delta, tau - (rest.length - j) * step));
    angles[i] = base + previous;
  }
}

export function radialLayout(nodes, edges, anchor = null, splitOrbits = false, directions = new Map(), spacing = 1) {
  const { groups, adjacent, live, links } = chainForest(nodes, edges, anchor);
  const points = new Map();
  for (const group of groups) {
    const root = { x: 0, y: 0, angle: -Math.PI / 2, root: group.root, depth: 0 };
    points.set(group.root, root);
    const children = new Map();
    for (const level of group.levels) {
      for (const { parent } of level) children.set(parent, (children.get(parent) || 0) + 1);
    }
    let radius = 0;
    let previous = [root];
    for (const [depth, level] of group.levels.entries()) {
      if (!depth) continue;
      const minimum = level.length === 1 ? 0 : radialGap / (2 * Math.sin(Math.PI / level.length));
      const fan = level.reduce((max, entry) => Math.max(max, children.get(entry.parent)), 0);
      // Give a wide fan room to grow outwards rather than wrapping back
      // towards the preceding ring. Limit the cost for very large hubs.
      const gap = depth > 1 && fan >= 4 ? radialGap : 1;
      let compact = Math.max(radius + gap, minimum);
      const angles = ringAngles(level, points, compact, depth, adjacent, children);
      if (depth === 1 && level.length > 2) {
        const smallest = angles.reduce((min, angle, i) => Math.min(min,
          angle - (i ? angles[i - 1] : angles.at(-1) - tau)), tau);
        compact = Math.max(compact, radialGap / (2 * Math.sin(smallest / 2)));
      }
      if (directions.size) applyDirections(group, level, points, angles, directions, compact, adjacent);
      const centers = angles.map((angle) => [Math.cos(angle) * ringWidth, Math.sin(angle) * ringHeight]);
      // Older levels are at least two radii away in card-sized coordinates.
      // Only the preceding level can need extra clearance.
      const overlaps = centers.some(([x, y]) => previous.some((point) =>
        Math.abs(x * compact - point.x) < ringWidth - .001 && Math.abs(y * compact - point.y) < ringHeight - .001));
      radius = overlaps ? Math.max(radius + radialGap, compact) : compact;
      // Calculate clearance at the default spacing so the slider cannot reorder
      // branches or change their angles. Scale only the resulting orbit geometry.
      group.rings.push({ rx: radius * ringWidth * spacing, ry: radius * ringHeight * spacing });
      previous = level.map((entry, index) => {
        const [dx, dy] = centers[index];
        const x = radius * dx * spacing;
        const y = radius * dy * spacing;
        const position = { x, y, angle: angles[index], root: group.root, parent: entry.parent, depth };
        points.set(entry.id, position);
        includeBounds(group.bounds, [x - cardWidth / 2, y - cardHeight / 2, x + cardWidth / 2, y + cardHeight / 2]);
        return { x: radius * dx, y: radius * dy };
      });
    }
    // Both bridge placement and disconnected component packing use these bounds.
    // Reserve even empty arcs of the outer ellipse before applying perspective.
    const outer = group.rings.at(-1);
    if (splitOrbits && groups.length > 1 && outer) {
      includeBounds(group.bounds, [-outer.rx, -outer.ry, outer.rx, outer.ry]);
    }
  }

  if (groups.length > 1) packComponents(placeGroups(groups, groupBridges(groups, points, links), points));
  return assembleLayout(points, groups, live, links, false);
}

// Subdivide the initial tree spacing so neighbours can stay aligned.
export const manualGrid = { x: ringWidth / 8, y: ringHeight / 4 };

const gridPoint = ({ x, y }) => ({
  x: Math.round(x / manualGrid.x) * manualGrid.x || 0,
  y: Math.round(y / manualGrid.y) * manualGrid.y || 0,
});
const needsSpace = (p, q) => Math.abs(p.x - q.x) < cardSpacingX && Math.abs(p.y - q.y) < cardSpacingY;
const cardsOverlap = (p, q, scale) => Math.abs(p.x - q.x) < cardWidth * scale
  && Math.abs(p.y - q.y) < cardHeight * scale;

// Dragging follows the cursor even across occupied cells. Searching for free
// space here would jump to the opposite side of a card at its midpoint.
export function manualTarget(points, id, cursor, viewport, selection) {
  const point = gridPoint(cursor);
  const targets = new Map([[id, point]]);
  // Snap the grabbed card once and translate the whole selection by its delta.
  if (selection?.has(id)) {
    const origin = points.get(id);
    for (const other of selection.keys()) {
      const p = points.get(other);
      if (other === id || !p) continue;
      targets.set(other, { x: p.x + point.x - origin.x, y: p.y + point.y - origin.y });
    }
  }
  const project = viewport?.project;
  const centers = Array.from(targets.values(), p => project ? project(p) : p);
  const scale = viewport?.cardScale ?? 1;
  for (const [other, p] of points) {
    if (targets.has(other) || (viewport && !viewport.visible.has(other))) continue;
    // Test the actual face-on rectangles. The extra margins for automatic
    // placement are not occupied space, especially in a rotated view.
    const q = project ? project(p) : p;
    if (centers.some(center => cardsOverlap(q, center, scale))) return { id, point, targets, blocked: true };
  }
  return { id, point, targets, blocked: false };
}

// Only automatic placement may search beyond the requested grid point.
function manualPosition(positions, id, cursor, project) {
  const target = gridPoint(cursor);
  const current = positions.get(id);
  const others = [...positions.values()].filter(point => point !== current);
  const projected = project && others.map(p => project(p));
  const free = candidate => {
    if (others.some(p => needsSpace(p, candidate))) return false;
    if (!projected) return true;
    const center = project(candidate);
    return !projected.some(p => needsSpace(p, center));
  };
  if (free(target)) return target;
  // Search nearby grid cells in both projections, including diagonal gaps.
  for (let radius = 1; ; radius++) {
    for (let offset = 0; offset <= radius; offset++) {
      for (const sign of [1, -1]) {
        for (const side of offset ? [1, -1] : [1]) {
          const dx = offset * side, dy = radius * sign;
          const vertical = { x: target.x + dx * manualGrid.x, y: target.y + dy * manualGrid.y };
          if (free(vertical)) return vertical;
          const horizontal = { x: target.x + dy * manualGrid.x, y: target.y + dx * manualGrid.y };
          if (free(horizontal)) return horizontal;
        }
      }
    }
  }
}

// A pinned tree owns only its exclusive cards. Shared junctions are fixed
// anchors too, so two trees can grow independently across an intersection.
function arrangeManualTrees(nodes, placement, positions, saved, move, rows) {
  for (const pin of nodes) {
    if (!pin.pinned) continue;
    const previous = saved.get(pin.id)?.tree;
    const requested = move?.id === pin.id && move.tree !== undefined;
    const direction = requested ? move.tree : previous?.direction;
    if (!["up", "down", "left", "right"].includes(direction)) continue;
    const members = [pin];
    for (const node of nodes) {
      if (node.pinned || !node.origins?.includes(pin.id)) continue;
      members.push(node.origins.length === 1 ? node : { ...node, pinned: true });
    }
    const ids = new Set(members.map(n => n.id));
    const links = placement.filter(l => ids.has(l.a) && ids.has(l.b));
    const { groups } = chainForest(members, links, null);
    // Keep manual adjustments across reloads and unrelated graph changes.
    // A cut with a remembered placement edge leaves the same tree intact.
    const outline = groups.map(({ root, levels }) => {
      const { x, y } = positions.get(root);
      return [root, x, y, levels.map(level => level.map(n => [n.id, n.parent]))];
    });
    // Trees saved before the spacing setting have no entry for it.
    const shape = JSON.stringify(rows === 1 ? outline : [...outline, rows]);
    positions.get(pin.id).tree = { direction, shape };
    if (!requested && previous?.shape === shape) continue;
    const { points, tree, step } = treePoints(groups, direction, rows);
    const obstacles = [];
    for (const [id, p] of positions) if (!points.get(id)?.depth) obstacles.push(p);
    const { axis } = tree;
    const increment = manualGrid[axis] * Math.sign(step);
    for (const group of groups) {
      layoutBranches(group, points, tree);
      const origin = positions.get(group.root);
      let shift = 0;
      for (const level of group.levels.slice(1)) {
        const row = level.map(({ id }) => {
          const point = points.get(id);
          const target = gridPoint({ x: origin.x + point.x, y: origin.y + point.y });
          target[axis] += shift;
          return target;
        });
        // Stretch the gap before a blocked level without breaking its alignment.
        while (row.some(p => obstacles.some(q => needsSpace(p, q)))) {
          shift += increment;
          for (const p of row) p[axis] += increment;
        }
        level.forEach(({ id }, index) => {
          obstacles.push(row[index]);
          positions.set(id, row[index]);
        });
      }
    }
  }
}

export function manualLayout(nodes, edges, anchor = null, saved = new Map(), move, hasLabel = systemLabel, placement = edges, rows = 1) {
  const { visible, adjacent, links } = chainForest(nodes, edges, anchor);
  // Keep the entire map in storage, even while looking at one chain.
  const positions = new Map();
  const unaligned = new Map();
  for (const { id } of nodes) {
    const p = saved.get(id);
    if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) continue;
    if (p.x % manualGrid.x || p.y % manualGrid.y) unaligned.set(id, p);
    else positions.set(id, { x: p.x, y: p.y });
  }
  // Align older layouts once, keeping already aligned systems in place.
  for (const [id, point] of unaligned) positions.set(id, manualPosition(positions, id, point));
  if (!positions.size) {
    for (const [id, point] of treeLayout(nodes, edges, null, "right", rows).points) {
      positions.set(id, manualPosition(positions, id, point));
    }
  } else if (positions.size < nodes.length) {
    // Grow from existing neighbours first, then seed disconnected components.
    const expand = start => {
      for (const id of start) {
        const { x, y } = positions.get(id);
        for (const next of adjacent.get(id)) {
          if (positions.has(next)) continue;
          positions.set(next, manualPosition(positions, next, { x: x + ringWidth, y }));
          start.add(next);
        }
      }
    };
    expand(new Set(positions.keys()));
    for (const { id } of nodes) {
      if (positions.has(id)) continue;
      positions.set(id, manualPosition(positions, id, { x: 0, y: 0 }));
      expand(new Set([id]));
    }
  }
  if (move?.point && positions.has(move.id) && (!visible || visible.has(move.id))) {
    const viewport = move.viewport ?? (visible ? { visible } : null);
    const { id, point, targets, blocked } = manualTarget(positions, move.id, move.point, viewport, move.targets);
    const previous = positions.get(id);
    if (!blocked && (point.x !== previous.x || point.y !== previous.y)) {
      for (const [member, target] of targets) positions.set(member, target);
      // Reserve the user's drop first. Only move unseen cards, and only on
      // release, so a cancelled drag never changes the overview.
      if (viewport) {
        const { project, cardScale = 1 } = viewport;
        const destinations = [...targets.values()];
        const centers = project && destinations.map(p => project(p));
        for (const [other, p] of positions) {
          if (targets.has(other) || viewport.visible.has(other)) continue;
          const q = project?.(p);
          if (destinations.some(target => cardsOverlap(p, target, 1))
              || centers?.some(center => cardsOverlap(q, center, cardScale))) {
            positions.set(other, manualPosition(positions, other, p, project));
          }
        }
      }
    }
  }
  arrangeManualTrees(nodes, placement, positions, saved, move, rows);
  const points = visible ? new Map([...positions].filter(([id]) => visible.has(id))) : new Map(positions);
  const labelled = new Set(nodes.filter(hasLabel).map(node => node.id));
  // A valid 3D drop can be tighter when viewed from above. Keep the saved
  // centres and fit all cards uniformly in either projection.
  const scale = commonCardScale(points, labelled);
  if (scale < 1) {
    for (const [id, point] of points) points.set(id, { ...point, scale });
  }
  return { ...connectPoints(points, [], adjacent, links, scale), positions, labelled };
}

// While dragging, update only incident links. Re-route around obstacles on drop.
export function dragScene(scene, links, targets) {
  const points = new Map(scene.points);
  for (const [id, point] of targets) {
    const center = scene.project?.(point) ?? point;
    points.set(id, { ...points.get(id), ...center });
  }
  const edges = new Map(scene.edges);
  const incident = links.filter(link => targets.has(link.a) || targets.has(link.b));
  for (const group of parallelLinks(points, incident).values()) {
    for (const [i, link] of group.entries()) {
      const lane = laneOffset(group, i) * (link.a < link.b ? 1 : -1);
      edges.set(link.id, displayRoute({ lane }, null, points.get(link.a), points.get(link.b), scene.cardScale));
    }
  }
  return { points, edges, groups: [], cardScale: scene.cardScale };
}

// Grow along one axis and pack siblings along the other. Cards stay upright.
const verticalTree = { axis: "y", cross: "x", step: ringHeight, spacing: ringWidth, size: cardHeight, breadth: cardWidth };
const horizontalTree = { axis: "x", cross: "y", step: ringWidth, spacing: ringHeight, size: cardWidth, breadth: cardHeight };

// The rows factor changes by quarters, one row of the manual grid, so automatic
// and free layouts agree. Below .75 the label above a card would not fit.
function treePoints(groups, direction, rows = 1) {
  const points = new Map();
  const horizontal = direction === "left" || direction === "right";
  const base = horizontal ? horizontalTree : verticalTree;
  const tree = { ...base, [horizontal ? "spacing" : "step"]: ringHeight * rows };
  const step = direction === "up" || direction === "left" ? -tree.step : tree.step;
  for (const { root, levels } of groups) {
    points.set(root, { x: 0, y: 0, root, depth: 0 });
    for (const [depth, level] of levels.entries()) {
      for (const { id, parent } of level) points.set(id, { root, parent, depth, [tree.axis]: step * depth });
    }
  }
  return { points, tree, step };
}

export function treeLayout(nodes, edges, anchor = null, direction = "down", rows = 1) {
  const { groups, live, links } = chainForest(nodes, edges, anchor);
  const { points, tree } = treePoints(groups, direction, rows);
  if (groups.length === 1) layoutBranches(groups[0], points, tree);
  else if (groups.length) packComponents(placeTrees(groups, groupBridges(groups, points, links), points, tree));
  return assembleLayout(points, groups, live, links, tree);
}

function layoutBranches(group, points, { cross, spacing }) {
  const root = { id: group.root, children: [] };
  const entries = new Map([[root.id, root]]);
  for (const level of group.levels) {
    for (const entry of level) {
      entry.children = [];
      entries.set(entry.id, entry);
      entries.get(entry.parent).children.push(entry);
    }
  }
  // Carry the direction of each bridge up to every fork. Reordering whole
  // subtrees preserves the parent centres and discovery order within each subtree.
  for (const parent of [...entries.values()].reverse()) {
    const { children } = parent;
    parent.facing = points.get(parent.id).facing || 0;
    for (const child of children) parent.facing += child.facing;
    children.sort((a, b) => a.facing - b.facing);

    // Merge the occupied intervals of sibling subtrees, one row at a time.
    // A long single-child chain reuses its contour without recursion or copying.
    const rows = children[0]?.rows || [];
    if (children.length) children[0].offset = 0;
    for (let i = 1; i < children.length; i++) {
      const child = children[i];
      let shift = 0;
      for (let j = 1; j <= Math.min(rows.length, child.rows.length); j++) {
        shift = Math.max(shift, rows.at(-j).right + spacing - child.rows.at(-j).left);
      }
      child.offset = shift;
      for (const row of child.rows) {
        row.left += shift;
        row.right += shift;
      }
      for (let j = 1; j <= Math.min(rows.length, child.rows.length); j++) {
        rows.at(-j).right = child.rows.at(-j).right;
      }
      if (child.rows.length > rows.length) rows.unshift(...child.rows.slice(0, child.rows.length - rows.length));
    }
    const center = (children.at(-1)?.offset || 0) / 2;
    if (center) {
      for (const child of children) child.offset -= center;
      for (const row of rows) {
        row.left -= center;
        row.right -= center;
      }
    }
    for (const child of children) delete child.rows;
    rows.push({ left: 0, right: 0 });
    parent.rows = rows;
  }
  for (const entry of entries.values()) {
    if (entry === root) continue;
    const point = points.get(entry.id);
    point[cross] = points.get(entry.parent)[cross] + entry.offset;
    const { x, y } = point;
    includeBounds(group.bounds, [x - cardWidth / 2, y - cardHeight / 2, x + cardWidth / 2, y + cardHeight / 2]);
  }
}

function assembleLayout(points, groups, adjacent, links, tree) {
  const byRoot = new Map(groups.map((group) => [group.root, group]));
  for (const point of points.values()) {
    const group = byRoot.get(point.root);
    point.x = group.x + group.flipX * point.x;
    point.y = group.y + group.flipY * point.y;
  }
  return connectPoints(points, groups, adjacent, links.filter(l => !l.placementOnly), 1, tree);
}

// Filter after packing so hiding a chain cannot move the others.
export function hideChains(layout, nodes, links, hidden) {
  if (!hidden.size) return layout;
  const points = new Map(layout.points);
  for (const { id, origins } of nodes) {
    if (origins?.length && origins.every(root => hidden.has(root))) points.delete(id);
  }
  const groups = layout.groups.filter(group => points.has(group.root));
  const visible = links.filter(l => points.has(l.a) && points.has(l.b) && layout.edges.has(l.id));
  return { ...layout, ...connectPoints(points, groups, layout.adjacent, visible, layout.cardScale, layout.tree) };
}

// Interpolate in the displayed projection. Rebuild ports from the moving
// rectangles rather than interpolating endpoints through card interiors.
export function transitionScene(from, to, links, t) {
  if (t >= 1) return to;
  const mix = (a, b) => a + (b - a) * t;
  const scale = mix(from.cardScale, to.cardScale);
  const points = new Map();
  for (const [id, end] of to.points) {
    const start = from.points.get(id) ?? end;
    points.set(id, { x: mix(start.x, end.x), y: mix(start.y, end.y), scale, parent: end.parent,
      opacity: mix(start.opacity ?? 1, end.opacity ?? 1) });
  }
  const roots = new Map(from.groups.map(group => [group.root, group]));
  const groups = to.groups.map(group => {
    const old = roots.get(group.root);
    if (!old) return group;
    const rings = group.rings.map((ring, i) => {
      const prev = old.rings[i] ?? old.rings.at(-1);
      if (!prev) return ring;
      return { x: mix(prev.x ?? old.x, ring.x ?? group.x), y: mix(prev.y ?? old.y, ring.y ?? group.y),
        rx: mix(prev.rx, ring.rx), ry: mix(prev.ry, ring.ry), shear: mix(prev.shear || 0, ring.shear || 0) };
    });
    return { root: group.root, rings };
  });
  if (!to.routes) return connectPoints(points, groups, to.adjacent, links, scale, to.tree);
  const edges = new Map();
  for (const { id, a, b } of links) {
    const route = to.routes.get(id);
    if (!route) continue;
    const start = points.get(a), end = points.get(b);
    const finalA = to.points.get(a), finalB = to.points.get(b);
    const path = route.path?.map((p, index) => {
      const progress = index / (route.path.length - 1);
      const projected = to.project(p);
      return { x: projected.x + mix(start.x - finalA.x, end.x - finalB.x, progress),
        y: projected.y + mix(start.y - finalA.y, end.y - finalB.y, progress) };
    });
    edges.set(id, displayRoute(route, path, start, end, scale));
  }
  return { points, groups, edges, cardScale: scale, adjacent: to.adjacent, tree: to.tree };
}

// A cross-link can still span several branches. Prefer the less crowded
// side of that level, leaving room above each card for its tag.
function shortcutLane(a, b, points, adjacent, scale, { axis, cross, size, breadth, step }) {
  // Perspective spreads the ends of an outer column horizontally.
  const tolerance = axis === "x" ? .85 : .4;
  if (Math.abs(a[axis] - b[axis]) >= size * tolerance * scale || Math.abs(a[cross] - b[cross]) <= breadth * 2 * scale) return null;
  const first = Math.min(a[cross], b[cross]), last = Math.max(a[cross], b[cross]);
  const middle = (a[axis] + b[axis]) / 2;
  const row = size * scale;
  let blocked = false, traffic = 0;
  let low = Math.min(a[axis], b[axis]) - step * scale, high = Math.max(a[axis], b[axis]) + step * scale;
  for (const [id, point] of points) {
    if (point[cross] < first || point[cross] > last) continue;
    if (point[axis] < middle - row) low = Math.max(low, point[axis]);
    else if (point[axis] > middle + row) high = Math.min(high, point[axis]);
    else {
      if (point !== a && point !== b) blocked = true;
      for (const next of adjacent.get(id)) {
        const other = points.get(next);
        if (other && Math.abs(other[axis] - middle) > row) traffic += Math.sign(other[axis] - middle);
      }
    }
  }
  if (!blocked) return null;
  const side = traffic > 0 ? -1 : 1;
  const near = side < 0 ? Math.min(a[axis], b[axis]) : Math.max(a[axis], b[axis]);
  const far = side < 0 ? low : high;
  if (Math.abs(far - near) < (size + 32) * scale) return null;
  const position = (near + far) / 2 - (axis === "y" ? 12 * scale : 0);
  return { side, position };
}

// Separating axes of the card rectangle and the segment, including the
// strip for the label above the card. Coordinates are in the projected plane.
function cutsCard(a, b, p, w, h, lift) {
  const y = p.y - lift;
  if (Math.min(a.x, b.x) >= p.x + w || Math.max(a.x, b.x) <= p.x - w ||
      Math.min(a.y, b.y) >= y + h || Math.max(a.y, b.y) <= y - h) return false;
  const dx = b.x - a.x, dy = b.y - a.y;
  return Math.abs(dx * (y - a.y) - dy * (p.x - a.x)) < Math.abs(dx) * h + Math.abs(dy) * w;
}

function facingTreeLink(a, b, offset, scale, { axis, cross, size, breadth }, blocked) {
  // A sibling may hide the centre line but leave the facing side visible.
  // Keep the lane offsets of parallel links instead of merging their ports.
  if (!offset.x && !offset.y) {
    for (const [side, span] of [[axis, size], [cross, breadth]]) {
      const reach = span * scale / 2;
      for (const [from, to] of [[a, b], [b, a]]) {
        const delta = to[side] - from[side];
        if (Math.abs(delta) <= reach) continue;
        const end = { x: to.x, y: to.y, [side]: to[side] - Math.sign(delta) * reach };
        const start = cardPort(from, end.x - from.x, end.y - from.y, offset, scale);
        if ((end[side] - start[side]) * delta <= 0 || blocked(start, end)) continue;
        return from === a ? [start, end] : [end, start];
      }
    }
  }
  // Wide fans can require moving both ports onto the facing borders.
  const distance = Math.abs(b[axis] - a[axis]);
  if (distance < (size + 40) * scale) return null;
  const limit = distance * (axis === "x" ? .2 : 3.2);
  const delta = limit * Math.tanh((b[cross] - a[cross]) / limit);
  const dx = axis === "x" ? b.x - a.x : delta;
  const dy = axis === "y" ? b.y - a.y : delta;
  const start = cardPort(a, dx, dy, offset, scale), end = cardPort(b, -dx, -dy, offset, scale);
  return blocked(start, end) ? null : [start, end];
}

// Keep ordinary links straight. For an obstructed link search the visible
// corners in its corridor. A bend costs extra so long links do not zigzag.
function bypassCards(a, b, direct, offset, points, scale, lane, tree) {
  const lift = 15 * scale;
  const margin = (15 + lane) * scale;
  const w = cardWidth * scale / 2 + margin, h = cardHeight * scale / 2 + lift + margin;
  const blocked = (start, end) => points.some(p => p !== a && p !== b && cutsCard(start, end, p, w, h, lift));
  if (!blocked(...direct)) return direct;
  const facing = tree && facingTreeLink(a, b, offset, scale, tree, blocked);
  if (facing) return facing;
  const distance = (u, v) => Math.hypot(u.x - v.x, u.y - v.y);
  const corridor = points.filter(p => p !== a && p !== b &&
    cutsCard(a, b, p, w + 110 * scale, h + 110 * scale, lift));
  const vertices = [a, b];
  for (const p of corridor) {
    for (const x of [p.x - w - scale, p.x + w + scale]) {
      for (const y of [p.y - lift - h - scale, p.y - lift + h + scale]) {
        const corner = { x, y };
        if (![a, b].some(end => Math.abs(x - end.x) < w && Math.abs(y - end.y + lift) < h)) vertices.push(corner);
      }
    }
  }
  const costs = new Array(vertices.length).fill(Infinity);
  const parents = new Array(vertices.length);
  const estimates = vertices.map(p => distance(p, b));
  const visited = new Set();
  costs[0] = 0;
  while (true) {
    let best = Infinity, i = -1;
    for (let j = 0; j < vertices.length; j++) {
      const score = costs[j] + estimates[j];
      if (score < best && !visited.has(j)) { best = score; i = j; }
    }
    // Overlapping cards during a transition can leave no open corridor.
    if (i < 0) return direct;
    if (i === 1) break;
    visited.add(i);
    const u = vertices[i];
    for (let j = 1; j < vertices.length; j++) {
      if (visited.has(j) || (i === 0 && j === 1)) continue;
      const v = vertices[j];
      const cost = costs[i] + distance(u, v) + (j === 1 ? 0 : 48 * scale);
      if (cost >= costs[j] || cost + estimates[j] >= costs[1]) continue;
      const start = i === 0 ? cardPort(a, v.x - a.x, v.y - a.y, offset, scale) : u;
      const end = j === 1 ? cardPort(b, u.x - b.x, u.y - b.y, offset, scale) : v;
      if (points.some(p => p !== u && p !== v && cutsCard(start, end, p, w, h, lift))) continue;
      costs[j] = cost;
      parents[j] = i;
    }
  }
  const path = [];
  for (let i = parents[1]; i !== 0; i = parents[i]) path.push(vertices[i]);
  path.reverse();
  const first = path[0], last = path.at(-1);
  return [cardPort(a, first.x - a.x, first.y - a.y, offset, scale), ...path,
    cardPort(b, last.x - b.x, last.y - b.y, offset, scale)];
}

// Prefer clear crossings over shallow ones that look like merged lines.
function crossingCost(path, others) {
  let crossings = 0, shallow = 0;
  for (const other of others) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i], dx = b.x - a.x, dy = b.y - a.y;
      for (let j = 1; j < other.length; j++) {
        const c = other[j - 1], d = other[j], ex = d.x - c.x, ey = d.y - c.y;
        const det = dx * ey - dy * ex;
        if (!det) continue;
        const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / det;
        const u = ((c.x - a.x) * dy - (c.y - a.y) * dx) / det;
        if (t > 0 && t <= 1 && u > 0 && u <= 1) {
          crossings++;
          if (Math.abs(det) < .42 * Math.hypot(dx, dy) * Math.hypot(ex, ey)) shallow++;
        }
      }
    }
  }
  return crossings + shallow / (crossings + 1);
}

// Sample the same quadratic for strokes, hit tests, port tangents and badges.
// Only replace an existing detour when a shallow arc is at least as clear.
function curvedDetour(a, b, fallback, cards, edges, scale) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (length < 2 * cardWidth * scale) return fallback;
  const others = [...edges.values()].filter(edge => edge !== fallback);
  let best = fallback, score;
  const lift = 15 * scale, w = (cardWidth / 2 + 15) * scale, h = (cardHeight / 2 + 30) * scale;
  const obstacles = cards.filter(p => p !== a && p !== b &&
    cutsCard(a, b, p, w + length * .3, h + length * .3, lift));
  const steps = Math.min(64, Math.max(20, Math.ceil(length / (36 * scale))));
  for (const amount of [.04, .08, .12, .16, .2]) {
    for (const bend of [amount, -amount]) {
      const cx = (a.x + b.x) / 2 - 2 * dy * bend, cy = (a.y + b.y) / 2 + 2 * dx * bend;
      const start = cardPort(a, cx - a.x, cy - a.y, {x: 0, y: 0}, scale);
      const end = cardPort(b, cx - b.x, cy - b.y, {x: 0, y: 0}, scale);
      const path = [start];
      for (let i = 1; i <= steps; i++) {
        const t = i / steps, s = 1 - t;
        const point = { x: s*s*start.x + 2*s*t*cx + t*t*end.x, y: s*s*start.y + 2*s*t*cy + t*t*end.y };
        if (obstacles.some(p => cutsCard(path.at(-1), point, p, w, h, lift))) break;
        path.push(point);
      }
      if (path.length <= steps) continue;
      score ??= crossingCost(fallback, others);
      const cost = crossingCost(path, others);
      if (cost > score || (best !== fallback && cost === score)) continue;
      path.curved = true;
      best = path;
      score = cost;
      if (!score) return best;
    }
  }
  return best;
}

// The cards face the camera. Clip the projected curve at the two rectangles
// so the visible line, K162 markers and pointer targets use the same path.
function clipArc(path, a, b, scale) {
  const outside = (p, center) => Math.abs(p.x - center.x) > cardWidth * scale / 2 ||
    Math.abs(p.y - center.y) > cardHeight * scale / 2;
  const start = path.findIndex(p => outside(p, a));
  const end = path.findLastIndex(p => outside(p, b));
  if (start < 1 || end >= path.length - 1 || end < start) return null;
  const port = (center, inside, next) => cardPort(center, next.x - inside.x, next.y - inside.y,
    { x: inside.x - center.x, y: inside.y - center.y }, scale);
  return [port(a, path[start - 1], path[start]), ...path.slice(start, end + 1), port(b, path[end + 1], path[end])];
}

// A vertical parabola in the plane through the two systems. Measure the
// span before the map's horizontal stretch, just like camera rotation.
// Never lift a 2D bypass: its corners would survive every change of view.
function spatialArc(a, b, lane) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const span = Math.hypot(dx / orbitAspect, dy);
  const height = span / 3 + lane;
  const steps = Math.max(64, Math.min(256, 2 * Math.ceil(span / 20)));
  const path = Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    return { x: a.x + dx * t, y: a.y + dy * t, z: 4 * height * t * (1 - t) };
  });
  return { path, height, curved: true };
}

function displayRoute(route, path, a, b, scale) {
  if (path) {
    const edge = clipArc(path, a, b, scale);
    if (edge) {
      if (route.curved) edge.curved = true;
      if (route.height) edge.height = route.height;
      return edge;
    }
  }
  const dx = a.x === b.x && a.y === b.y ? 1 : b.x - a.x, dy = b.y - a.y;
  const shift = (route.lane || 0) * scale / Math.hypot(dx, dy);
  const offset = { x: -dy * shift, y: dx * shift };
  return [cardPort(a, dx, dy, offset, scale), cardPort(b, -dx, -dy, offset, scale)];
}

function parallelLinks(points, links) {
  const parallels = new Map();
  for (const link of links) {
    if (link.lifetime === "closed" || !points.has(link.a) || !points.has(link.b)) continue;
    const key = Math.min(link.a, link.b) + ":" + Math.max(link.a, link.b);
    if (!parallels.has(key)) parallels.set(key, []);
    parallels.get(key).push(link);
  }
  return parallels;
}

function laneOffset(group, index) {
  const spacing = Math.min(24, 64 / Math.max(1, group.length - 1));
  return (index - (group.length - 1) / 2) * spacing;
}

function radialRoutes({ points, cardScale = 1 }, links) {
  const routes = new Map();
  const cards = [...points.values()];
  const w = (cardWidth / 2 + 15) * cardScale, h = (cardHeight / 2 + 30) * cardScale;
  for (const group of parallelLinks(points, links).values()) {
    const a = points.get(group[0].a), b = points.get(group[0].b);
    // Test the chord, even if the 2D router couldn't find a free corridor.
    const blocked = cards.some(p => p !== a && p !== b && cutsCard(a, b, p, w, h, 15 * cardScale));
    for (const [index, link] of group.entries()) {
      const lane = laneOffset(group, index);
      routes.set(link.id, blocked
        ? spatialArc(points.get(link.a), points.get(link.b), lane)
        : { lane: link.a < link.b ? lane : -lane });
    }
  }
  return routes;
}

// In a horizontal tree links leave one column and enter the next one through
// the facing sides. A line between centres would cut through the top or bottom
// of a wide card. Ports follow the order of the far ends, so a fan never crosses.
function columnLinks(points, cards, parallels, scale, tree) {
  const paths = new Map();
  if (tree?.axis !== "x") return paths;
  const w = (cardWidth / 2 + 4) * scale, h = (cardHeight / 2 + 19) * scale, lift = 15 * scale;
  const clear = (a, b, start, end) => !cards.some(p => p !== a && p !== b && cutsCard(start, end, p, w, h, lift));
  const sides = new Map();
  for (const group of parallels.values()) {
    const a = points.get(group[0].a), b = points.get(group[0].b);
    if (Math.abs(b.x - a.x) < (cardWidth + 16) * scale) continue;
    const reach = Math.sign(b.x - a.x) * cardWidth * scale / 2;
    const start = { x: a.x + reach, y: a.y }, end = { x: b.x - reach, y: b.y };
    if (!clear(a, b, start, end)) continue;
    for (const [index, link] of group.entries()) {
      const path = link.a === group[0].a ? [{ ...start }, { ...end }] : [{ ...end }, { ...start }];
      paths.set(link.id, path);
      for (const [i, id] of [link.a, link.b].entries()) {
        const key = id + ":" + Math.sign(path[1 - i].x - path[i].x);
        if (!sides.has(key)) sides.set(key, []);
        sides.get(key).push({ port: path[i], far: points.get(i ? link.a : link.b).y, index });
      }
    }
  }
  for (const ports of sides.values()) {
    ports.sort((p, q) => p.far - q.far || p.index - q.index);
    const gap = Math.min(22, 44 / Math.max(1, ports.length - 1)) * scale;
    for (const [i, { port }] of ports.entries()) port.y += (i - (ports.length - 1) / 2) * gap;
  }
  for (const link of [...parallels.values()].flat()) {
    const path = paths.get(link.id);
    if (path && !clear(points.get(link.a), points.get(link.b), ...path)) paths.delete(link.id);
  }
  return paths;
}

function connectPoints(points, groups, adjacent, links, cardScale = 1, tree = false) {
  const cards = [...points.values()];
  const parallels = parallelLinks(points, links);
  const columns = columnLinks(points, cards, parallels, cardScale, tree);
  const edges = new Map();
  for (const group of parallels.values()) {
    for (const [index, link] of group.entries()) {
      if (columns.has(link.id)) {
        edges.set(link.id, columns.get(link.id));
        continue;
      }
      const a = points.get(link.a);
      const b = points.get(link.b);
      // Two cards can briefly share a centre when changing places.
      const dx = b.x === a.x && b.y === a.y ? 1 : b.x - a.x;
      const dy = b.y - a.y;
      // Rotation can put a parent and child in the same screen column.
      const shortcut = tree && a.parent !== link.b && b.parent !== link.a &&
        shortcutLane(a, b, points, adjacent, cardScale, tree);
      if (shortcut) {
        const { axis, cross, size, breadth } = tree;
        const lane = (index - (group.length - 1) / 2) * Math.min(12, 24 / group.length);
        const inset = (breadth / (axis === "x" || shortcut.side < 0 ? 5 : 3) + lane) * Math.sign(b[cross] - a[cross]) * cardScale;
        const through = shortcut.position - shortcut.side * lane * cardScale;
        const offset = shortcut.side * size / 2 * cardScale;
        edges.set(link.id, [
          { [cross]: a[cross] + inset, [axis]: a[axis] + offset },
          { [cross]: a[cross] + inset, [axis]: through },
          { [cross]: b[cross] - inset, [axis]: through },
          { [cross]: b[cross] - inset, [axis]: b[axis] + offset },
        ]);
        continue;
      }
      const length = Math.hypot(dx, dy) || 1;
      const offset = laneOffset(group, index) * cardScale * (link.a < link.b ? 1 : -1);
      const perpendicular = { x: -offset * dy / length, y: offset * dx / length };
      const direct = [cardPort(a, dx, dy, perpendicular, cardScale), cardPort(b, -dx, -dy, perpendicular, cardScale)];
      edges.set(link.id, bypassCards(a, b, direct, perpendicular, cards, cardScale, Math.min(20, index * 10), tree));
    }
  }
  if (!tree) {
    for (const group of parallels.values()) {
      if (group.length !== 1) continue;
      const [{ id, a, b }] = group;
      const edge = edges.get(id);
      if (edge.length <= 2) continue;
      const start = points.get(a), end = points.get(b);
      edges.set(id, curvedDetour(start, end, edge, cards, edges, cardScale));
    }
  }
  return { points, groups, edges, cardScale, adjacent, tree };
}

export function hopDistances(adjacent, anchor) {
  if (!adjacent.has(anchor)) return new Map();
  const distances = new Map([[anchor, 0]]);
  const queue = [anchor];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    const distance = distances.get(id) + 1;
    for (const neighbor of adjacent.get(id)) {
      if (distances.has(neighbor)) continue;
      distances.set(neighbor, distance);
      queue.push(neighbor);
    }
  }
  return distances;
}

// A shortcut can make the old parent and its child siblings. Give them
// consecutive slots, or a third card can obscure their shared edge.
function* siblingOrder(pending, adjacent) {
  for (const first of pending) {
    let id = first;
    while (pending.delete(id)) {
      yield id;
      id = adjacent.get(id).find(next => pending.has(next));
    }
  }
}

function ringAngles(level, points, radius, depth, adjacent, children) {
  if (depth === 1) {
    // Opposite slots would send the edge through the central card.
    if (level.length === 2 && adjacent.get(level[0].id).includes(level[1].id)) {
      return [-Math.PI / 2, 0];
    }
    // A branch shares its sector with the exits it fans out to. Bound the
    // weight so one busy branch cannot squeeze all other branches together.
    const weights = level.map(({ id }) => Math.min(3, Math.sqrt(1 + (children.get(id) || 0))));
    const unit = tau / weights.reduce((sum, w) => sum + w, 0);
    let angle = -Math.PI / 2;
    return weights.map((weight, i) => {
      if (i) angle += (weights[i - 1] + weight) * unit / 2;
      return angle;
    });
  }
  const ordered = level.map((entry, i) => ({ index: i, angle: (points.get(entry.parent).angle % tau + tau) % tau }))
    .sort((a, b) => a.angle - b.angle);
  const count = ordered.length;
  // Open the circle at its largest empty arc so nearby branches stay together.
  let start = 0;
  let largestGap = ordered[0].angle + tau - ordered[count - 1].angle;
  for (let i = 1; i < count; i++) {
    const gap = ordered[i].angle - ordered[i - 1].angle;
    if (gap <= largestGap) continue;
    start = i;
    largestGap = gap;
  }
  const step = 2 * Math.asin(radialGap / (2 * radius));
  const first = ordered[start].angle;
  const spread = [];
  let previous = first - step;
  let drift = 0;
  for (let i = 0; i < count; i++) {
    const entry = ordered[(start + i) % count];
    const desired = entry.angle + (start + i >= count ? tau : 0);
    const angle = Math.min(first + tau - (count - i) * step, Math.max(desired, previous + step));
    drift += angle - desired;
    spread.push({ index: entry.index, angle });
    previous = angle;
  }
  const angles = [];
  for (const { index, angle } of spread) angles[index] = angle - drift / count;
  return angles;
}

function includeBounds(bounds, other) {
  bounds[0] = Math.min(bounds[0], other[0]);
  bounds[1] = Math.min(bounds[1], other[1]);
  bounds[2] = Math.max(bounds[2], other[2]);
  bounds[3] = Math.max(bounds[3], other[3]);
}

function translateBounds(bounds, x, y) {
  return [bounds[0] + x, bounds[1] + y, bounds[2] + x, bounds[3] + y];
}

function placeTrees(groups, bridges, points, tree) {
  const start = tree.cross === "x" ? 0 : 1;
  const components = [], visited = new Set();
  // Start a chain at an end even when its middle pin was discovered first.
  const ends = groups.filter(group => bridges.get(group).size === 1);
  for (const root of [...ends, ...groups]) {
    if (visited.has(root)) continue;
    const row = new Set([root]);
    for (const group of row) {
      visited.add(group);
      for (const neighbor of bridges.get(group).keys()) row.add(neighbor);
    }
    const placed = new Set();
    let bounds;
    for (const group of row) {
      for (const [other, pairs] of bridges.get(group)) {
        const side = placed.has(other) ? -1 : 1;
        for (const [from] of pairs) from.facing = (from.facing || 0) + side;
      }
      layoutBranches(group, points, tree);
      placed.add(group);
      if (!bounds) bounds = group.bounds.slice();
      else {
        group[tree.cross] = bounds[start + 2] + groupGap - group.bounds[start];
        includeBounds(bounds, translateBounds(group.bounds, group.x, group.y));
      }
    }
    components.push({ groups: row, bounds });
  }
  return components;
}

function groupBridges(groups, points, links) {
  const byRoot = new Map(groups.map(group => [group.root, group]));
  const bridges = new Map(groups.map((group) => [group, new Map()]));
  for (const link of links) {
    if (link.lifetime === "closed") continue;
    const a = points.get(link.a);
    const b = points.get(link.b);
    if (a.root === b.root) continue;
    const first = byRoot.get(a.root);
    const second = byRoot.get(b.root);
    if (!bridges.get(first).has(second)) bridges.get(first).set(second, []);
    if (!bridges.get(second).has(first)) bridges.get(second).set(first, []);
    bridges.get(first).get(second).push([a, b]);
    bridges.get(second).get(first).push([b, a]);
  }

  return bridges;
}

function placeGroups(groups, bridges, points) {
  const cardsByGroup = new Map(groups.map((group) => [group.root, []]));
  for (const card of points.values()) cardsByGroup.get(card.root).push(card);
  const components = [];
  const visited = new Map();
  for (const root of groups) {
    if (visited.has(root)) continue;
    const component = { groups: [root], bounds: root.bounds.slice() };
    const boxes = [root.bounds];
    const cards = cardsByGroup.get(root.root).map((card) => ({ card, x: card.x, y: card.y }));
    const frontier = [{ group: root, parent: null }];
    visited.set(root, root.bounds);
    for (let i = 0; i < frontier.length; i++) {
      const { group, parent } = frontier[i];
      const neighbors = bridges.get(group);
      if (parent) {
        const targets = [];
        for (const [other, pairs] of neighbors) {
          if (!visited.get(other)) continue;
          for (const [from, to] of pairs) targets.push({ from, to,
            x: other.x + other.flipX * to.x, y: other.y + other.flipY * to.y });
        }
        const localCards = cardsByGroup.get(group.root);
        const placed = placeNear(group, visited.get(parent), targets, boxes, component.bounds, localCards, cards);
        for (const card of localCards) cards.push({ card, x: group.x + group.flipX * card.x, y: group.y + group.flipY * card.y });
        visited.set(group, placed);
        boxes.push(placed);
        includeBounds(component.bounds, placed);
        component.groups.push(group);
      }
      for (const neighbor of neighbors.keys()) {
        if (visited.has(neighbor)) continue;
        visited.set(neighbor, null);
        frontier.push({ group: neighbor, parent: group });
      }
    }
    components.push(component);
  }
  return components;
}

function placeNear(group, anchor, targets, boxes, bounds, localCards, placedCards) {
  let best = Infinity;
  let placement;
  const orientations = group.orientation ? [group.orientation] : [[1, 1], [-1, 1], [1, -1], [-1, -1]];
  for (const [flipX, flipY] of orientations) {
    const [left, top, right, bottom] = group.bounds;
    const local = [flipX > 0 ? left : -right, flipY > 0 ? top : -bottom,
      flipX > 0 ? right : -left, flipY > 0 ? bottom : -top];
    const center = targets.reduce(([x, y], target) => [x + target.x - flipX * target.from.x,
      y + target.y - flipY * target.from.y], [0, 0]).map((value) => value / targets.length);
    const candidate = groupPlacement(local, anchor, center, boxes, bounds, (x, y) => {
      let total = 0;
      for (const target of targets) {
        const a = { x: x + flipX * target.from.x, y: y + flipY * target.from.y };
        total += Math.hypot(a.x - target.x, a.y - target.y);
        for (const card of placedCards) {
          if (card.card !== target.to && crossesCard(a, target, card.x, card.y)) total += 3 * cardWidth;
        }
        for (const card of localCards) {
          if (card !== target.from && crossesCard(a, target, x + flipX * card.x, y + flipY * card.y)) total += 3 * cardWidth;
        }
      }
      return total / targets.length;
    });
    if (candidate.score >= best) continue;
    best = candidate.score;
    [group.x, group.y] = candidate.offset;
    group.flipX = flipX;
    group.flipY = flipY;
    placement = candidate.box;
  }
  return placement;
}

function groupPlacement(local, anchor, center, boxes, bounds, bridgeCost) {
  let best = { score: Infinity };
  for (const axis of [0, 1]) {
    const cross = 1 - axis;
    for (const direction of [1, -1]) {
      const near = direction > 0 ? axis : axis + 2;
      const far = direction > 0 ? axis + 2 : axis;
      const ordered = boxes.slice().sort((a, b) => direction * (a[near] - b[near]));
      for (const crossOffset of [center[cross], anchor[cross] - local[cross], anchor[cross + 2] - local[cross + 2]]) {
        const offset = [];
        offset[cross] = crossOffset;
        offset[axis] = anchor[far] + direction * groupGap - local[near];
        for (const box of ordered) {
          if (local[cross] + crossOffset >= box[cross + 2] + groupGap
            || local[cross + 2] + crossOffset <= box[cross] - groupGap
            || local[axis] + offset[axis] >= box[axis + 2] + groupGap
            || local[axis + 2] + offset[axis] <= box[axis] - groupGap) continue;
          offset[axis] = box[far] + direction * groupGap - local[near];
        }
        const box = translateBounds(local, ...offset);
        const width = Math.max(bounds[2], box[2]) - Math.min(bounds[0], box[0]);
        const height = Math.max(bounds[3], box[3]) - Math.min(bounds[1], box[1]);
        const score = bridgeCost(...offset) + 0.35 * Math.max(width / 1.4, height);
        if (score < best.score) best = { score, box, offset };
      }
    }
  }
  return best;
}

function crossesCard(a, b, x, y) {
  let near = 0;
  let far = 1;
  for (const [from, to, center, half] of [[a.x, b.x, x, cardWidth / 2], [a.y, b.y, y, cardHeight / 2]]) {
    const min = center - half;
    const max = center + half;
    if (Math.max(from, to) <= min || Math.min(from, to) >= max) return false;
    if (from === to) continue;
    const enter = (min - from) / (to - from);
    const leave = (max - from) / (to - from);
    near = Math.max(near, Math.min(enter, leave));
    far = Math.min(far, Math.max(enter, leave));
    if (near >= far) return false;
  }
  return true;
}

function packComponents(components) {
  const sizes = components.map((component) => {
    const [left, top, right, bottom] = component.bounds;
    return { component, width: right - left, height: bottom - top };
  }).sort((a, b) => b.height - a.height || b.width - a.width);
  const gap = groupGap;
  // Give isolated systems their own rows. Changes in a branch's bounding
  // box must not wrap a lone pin across the entire map during a transition.
  const firstLone = sizes.findLastIndex(s => s.height !== cardHeight || s.width !== cardWidth) + 1;
  const loneColumns = Math.ceil(Math.sqrt((sizes.length - firstLone) * 3));
  const area = sizes.reduce((sum, { width, height }) => sum + (width + gap) * (height + gap), 0);
  const widest = sizes.reduce((max, { width }) => Math.max(max, width), 0);
  let best = Infinity;
  let offsets;
  for (const ratio of [0.8, 1, 1.25, 1.55, 2, 2.6]) {
    const limit = Math.max(widest, Math.sqrt(area) * ratio);
    let shelfX = 0, shelfY = 0, shelfHeight = 0;
    let widthUsed = 0;
    const positions = sizes.map(({ component, width, height }, index) => {
      const lone = index >= firstLone;
      if (shelfX && (lone ? (index - firstLone) % loneColumns === 0 : shelfX + width > limit)) {
        shelfY += shelfHeight + gap;
        shelfX = 0;
        shelfHeight = 0;
      }
      const [left, top] = component.bounds;
      const offset = [shelfX - left, shelfY - top];
      widthUsed = Math.max(widthUsed, shelfX + width);
      shelfX += width + gap;
      shelfHeight = Math.max(shelfHeight, height);
      return offset;
    });
    const cost = Math.max(widthUsed / 1.4, shelfY + shelfHeight);
    if (cost < best) {
      best = cost;
      offsets = positions;
    }
  }
  sizes.forEach(({ component }, i) => {
    const [x, y] = offsets[i];
    for (const group of component.groups) {
      group.x += x;
      group.y += y;
    }
  });
}

export function cardPort(center, dx, dy, offset, scale = 1) {
  const halfWidth = scale * cardWidth / 2;
  const halfHeight = scale * cardHeight / 2;
  const factor = Math.min(
    dx ? (halfWidth - Math.sign(dx) * offset.x) / Math.abs(dx) : Infinity,
    dy ? (halfHeight - Math.sign(dy) * offset.y) / Math.abs(dy) : Infinity,
  );
  return { x: center.x + offset.x + dx * factor, y: center.y + offset.y + dy * factor };
}
