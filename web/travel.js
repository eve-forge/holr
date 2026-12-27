import { t, massNumberText } from "./i18n.js";
// Rounded median of gate-pair distances in mapStargates. A proxy only:
// neither the pilot's starting position nor wormhole coordinates are known.
export const assumedAu = 24;
export const jumpSeconds = 10;

export function routeDuration(seconds) {
  return (seconds < 60 ? "<1" : Math.round(seconds / 60)) + t("\u202fмин");
}

export function routeArrival(now, seconds) {
  return new Date(now + seconds * 1000).toISOString().slice(11, 16);
}

export function routeSpace(id) {
  return id >= 30000000 && id < 31000000 ? "K-space" : t("Вне K-space");
}

// Mark the K-space departure side of each shortcut. The initial W-space
// chain and interior wormholes have no gate destination for the EVE client.
export function routeEntrances(path, tradeHub) {
  if (!tradeHub) return [];
  return path.filter((system, i) => routeSpace(system.id) === "K-space" && path[i + 1]?.via_gate === false);
}

export function waypointIds(entrances, currentSystem) {
  return entrances.slice(entrances[0]?.id === currentSystem ? 1 : 0).map(s => s.id);
}

// Keep the first exit in the route for highlighting and hole warnings.
export function firstTimedJump(path) {
  return path.length > 1 && routeSpace(path[0].id) !== "K-space" && routeSpace(path[1].id) === "K-space" ? 2 : 1;
}

export function routeLegLabels(path, legs) {
  let from = path[firstTimedJump(path) - 1].name;
  return legs.map(({ end, seconds }) => {
    const to = path[end].name;
    const label = from + " → " + to + " — " + routeDuration(seconds);
    from = to;
    return label;
  });
}

// https://wiki.eveuniversity.org/Warp_time_calculation
export function warpSeconds(au, speed, velocity = 200) {
  const metres = 149597870700;
  const braking = Math.min(speed / 3, 2);
  const rampAu = 1 + speed / braking;
  const peak = metres * speed * Math.min(1, au / rampAu);
  const drop = Math.min(velocity / 2, 100);
  return Math.log(peak / speed) / speed + Math.max(0, au - rampAu) / speed
    + Math.log(peak / drop) / braking;
}

export function travelTime(path, ship) {
  const first = firstTimedJump(path);
  if (!ship || path.length <= first) return null;
  const legs = [];
  const totals = new Map();
  let seconds = 0, assumed = 0;
  for (let i = first; i < path.length; i++) {
    const space = routeSpace(path[i - 1].id);
    if (legs.at(-1)?.space !== space) {
      legs.push({ space, start: Math.round(seconds) });
    }
    const step = path[i];
    const known = step.warp_au > 0;
    if (!known) assumed++;
    seconds += Math.ceil(ship.align) + jumpSeconds
      + warpSeconds(known ? step.warp_au : assumedAu, ship.speed, ship.velocity);
    const leg = legs.at(-1);
    leg.end = i;
    leg.arrival = Math.round(seconds);
    leg.seconds = leg.arrival - leg.start;
  }
  for (const leg of legs) totals.set(leg.space, (totals.get(leg.space) || 0) + leg.seconds);
  return { seconds: Math.round(seconds), assumed, legs, totals };
}

export function routePilot(session, characters, pilotId) {
  return characters.find(p => p.id === pilotId)
    ?? characters.find(p => p.id === session.user.id)
    ?? (session.demo ? characters.find(p => p.online) : undefined);
}

export function shipValues(speed, mass) {
  const values = [String(speed).trim().replace(",", "."), massNumberText(mass)];
  if (!values.every(x => /^\d+(\.\d+)?$/.test(x))) return null;
  const [au, tonnes] = values.map(Number);
  if (!(au >= 0.1 && au <= 100 && tonnes >= 0.001 && tonnes <= 1e9)) return null;
  return { speed: au, mass_t: tonnes };
}

// Passage history uses whole tonnes. A unit suffix can be entered in either language.
export function shipMass(value) {
  const raw = String(value).trim().toLowerCase();
  const unit = raw.match(/([mkмк]?)[tт]$/);
  const digits = unit ? raw.slice(0, -unit[0].length).trim() : raw;
  const number = unit?.[1] ? digits.replace(",", ".") : massNumberText(digits);
  if (!/^\d+(\.\d+)?$/.test(number)) return null;
  const tonnes = Number(number) * ({ m: 1e6, м: 1e6, k: 1e3, к: 1e3 }[unit?.[1]] || 1);
  if (tonnes < 1 || tonnes > 1e9 || Math.abs(tonnes - Math.round(tonnes)) > 1e-6) return null;
  return Math.round(tonnes);
}

export function shipSettings(saved, pilot) {
  return saved?.find(s => s.pilot === pilot?.id && s.item === pilot.ship_item_id && s.id === pilot.ship_type_id);
}

// Size L alone does not distinguish 375 kt from 410 kt. An explicit
// per-jump limit always wins. Remaining hole mass is a separate risk.
const sizeLimits = { frigate: 5000, medium: 62000, large: 410000, heavy: 1000000, capital: 2000000 };

function passage(link, tonnes) {
  const limit = link.max_jump_t || sizeLimits[link.kind];
  if (!(tonnes > 0)) return {};
  if (!limit) return { unknown: true };
  if (tonnes > limit) return { blocked: true, limit };
  if (!link.max_jump_t && link.kind === "large" && tonnes > 375000) return { uncertain: true, limit };
  return {};
}

const pair = (a, b) => a < b ? a + ":" + b : b + ":" + a;

export function indexHoles(links) {
  const holes = new Map();
  for (const link of links) {
    if (link.kind === "gate" || link.lifetime === "closed") continue;
    const key = pair(link.a, link.b);
    if (!holes.has(key)) holes.set(key, []);
    holes.get(key).push(link);
  }
  return holes;
}

export function routeWarnings(path, holes, lawless, tonnes, now = Date.now() / 1000) {
  const steps = new Map();
  const blocked = new Set(), uncertain = new Set(), unknown = new Set();
  let corrupted = 0;
  const mass = { reduced: 0, critical: 0 };
  const time = { expired: 0, possible_expiry: 0, eol_1h: 0, eol: 0, under_4_5h: 0 };
  for (let i = 1; i < path.length; i++) {
    if (lawless?.includes(path[i].id)) corrupted++;
    if (path[i].via_gate) continue;
    const links = path[i].scout?.map(hole => {
      const remaining = hole.expires_at - now;
      return { ...hole, lifetime: remaining <= 0 ? "expired" : remaining <= 3600 ? "eol_1h"
        : remaining <= 14400 ? "eol" : remaining <= 16200 ? "under_4_5h" : "stable" };
    }) ?? holes.get(pair(path[i - 1].id, path[i].id)) ?? [];
    const checks = links.map(link => passage(link, tonnes));
    if (links.length && checks.every(check => check.blocked)) blocked.add(i);
    else if (links.length && checks.every(check => check.uncertain || check.unknown || check.blocked)) {
      if (checks.some(check => check.unknown)) unknown.add(i);
      if (checks.some(check => check.uncertain)) uncertain.add(i);
    }
    for (const [index, link] of links.entries()) {
      const check = checks[index];
      const low = Object.hasOwn(mass, link.mass_state);
      const soon = Object.hasOwn(time, link.lifetime);
      if (!low && !soon && !check.blocked && !check.uncertain) continue;
      if (low) mass[link.mass_state]++;
      if (soon) time[link.lifetime]++;
      if (!steps.has(i)) steps.set(i, []);
      steps.get(i).push({ link, low, soon, parallel: links.length > 1, ...check });
    }
  }
  return { steps, mass, time, corrupted, blocked, uncertain, unknown,
    critical: Boolean(blocked.size || corrupted || mass.critical || time.expired || time.possible_expiry || time.eol_1h) };
}
