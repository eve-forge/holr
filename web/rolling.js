// Plans how to collapse a wormhole without leaving a roller on the far side.
// The capacity is known only as a range. Every recorded jump and every answer
// about the state of the hole narrows it, so the plan is rebuilt each time.

// A heavy interdictor with Zero-Point Mass Entanglers weighs next to nothing.
const interdictors = new Set([11995, 12013, 12017, 12021, 35781, 60764]);
const limits = { frigate: 5000, medium: 62000, large: 375000, heavy: 1000000, capital: 2000000 };
// One more jump has to add at least this much to the chance of closing.
const jumpCost = .01;
const searchJumps = 4;
const stateBudget = 60000;
const maxSteps = 60;

export const isInterdictor = (hull) => interdictors.has(hull);
export const jumpLimit = (link) => link.max_jump_t || limits[link.kind] || Infinity;

// The masses a ship can jump with. Always Hot and Always Cold are recorded as
// such, so a plan must not ask for the other one.
export function jumpMasses(hull, settings, hullMass) {
  const mode = settings?.roller_mode;
  const cold = settings?.mass_t ?? hullMass;
  const masses = [];
  const light = isInterdictor(hull);
  if (light) masses.push({ mode: "light", mass: 1 });
  // Light out and hot back is all an interdictor is for.
  if (cold > 0 && mode !== "hot" && !(light && settings?.hot_mass_t)) masses.push({ mode: "cold", mass: cold });
  if (settings?.hot_mass_t && mode !== "cold") masses.push({ mode: "hot", mass: settings.hot_mass_t });
  return masses;
}

export function holeStates(used, [low, high]) {
  return ["fresh", "reduced", "critical"].filter((state) => {
    const [from, to] = state === "critical" ? [used, used / .9] : state === "reduced" ? [used / .9, used * 2] : [used * 2, Infinity];
    return Math.max(low, from) < Math.min(high, to);
  });
}

// Ships that weigh the same are interchangeable, which keeps the search small.
function classes(ships, unit) {
  const groups = new Map();
  for (const ship of ships) {
    const masses = [...new Set(ship.masses.map(({ mass }) => Math.round(mass / unit)))].sort((a, b) => b - a);
    const key = masses.join();
    if (!groups.has(key)) groups.set(key, { masses, ships: [] });
    groups.get(key).ships.push(ship);
  }
  return [...groups.values()];
}

// Expected share of capacities for which the hole closes with everyone home.
// Nobody goes out, and nobody but the last pilot returns, unless the hole is
// certain to survive that jump.
function search(groups, budget) {
  const memo = new Map();
  const sizes = groups.map((group) => group.ships.length);
  let count = 0;

  function best(used, low, high, out) {
    if (low >= high) return { value: 0 };
    const key = used + "," + low + "," + high + "," + out;
    const known = memo.get(key);
    if (known) return known;
    if (++count > budget) throw new RangeError("Too many positions");
    // A light ship can go there and back without changing anything. Do not loop.
    memo.set(key, { value: -Infinity });
    const outside = out.reduce((sum, n) => sum + n, 0);
    // Staying home is always allowed. Abandoning a pilot is not.
    let result = { value: outside ? -Infinity : 0, closed: 0, jumps: 0 };
    for (const [index, group] of groups.entries()) {
      for (const outbound of [true, false]) {
        if (outbound ? out[index] === sizes[index] : !out[index]) continue;
        for (const mass of group.masses) {
          const next = used + mass;
          const last = !outbound && outside === 1;
          if (!last && next > low) continue;
          const after = out.slice();
          after[index] += outbound ? 1 : -1;
          // Everything up to the spent mass is closed by the last pilot home.
          const gone = last ? Math.max(0, Math.min(next, high) - low) : 0;
          let value = gone - jumpCost * (high - low), closed = gone, jumps = high - low;
          const alive = Math.max(low, next);
          const verge = Math.round(next / .9), half = next * 2;
          for (const [from, to] of [[alive, verge], [verge, half], [half, high]]) {
            const start = Math.max(alive, from), end = Math.min(high, to);
            if (start >= end) continue;
            const rest = best(next, start, end, after);
            value += rest.value;
            closed += rest.closed;
            jumps += rest.jumps;
          }
          if (value > result.value + 1e-9) result = { value, closed, jumps, index, outbound, mass };
        }
      }
    }
    memo.set(key, result);
    return result;
  }
  return best;
}

// ships: [{ id, masses: [{ mode, mass }], out, last }], where out means the far
// side and last is the time of the last jump through this hole.
// hole: { used_t, capacity_t, limit }.
export function rollPlan(ships, hole) {
  const fit = ships.map((ship) => ({ ...ship, masses: ship.masses.filter(({ mass }) => mass <= hole.limit) }));
  const oversized = fit.filter((ship) => !ship.masses.length).map((ship) => ship.id);
  const able = fit.filter((ship) => ship.masses.length);
  if (!able.length) return { steps: [], chance: 0, jumps: 0, oversized, stranded: false };

  const [low, high] = hole.capacity_t;
  const heaviest = Math.max(...able.map((ship) => Math.max(...ship.masses.map(({ mass }) => mass))));
  const steps = [];
  let used = hole.used_t;
  const move = (ship, mass) => {
    const choice = ship.masses.reduce((a, b) => Math.abs(b.mass - mass) < Math.abs(a.mass - mass) ? b : a);
    used += choice.mass;
    ship.out = !ship.out;
    ship.last = Infinity;
    able.push(...able.splice(able.indexOf(ship), 1));
    steps.push({ id: ship.id, outbound: ship.out, ...choice });
  };
  // Whoever jumped longest ago goes next, which also spreads polarization.
  able.sort((a, b) => (a.last || 0) - (b.last || 0));
  const settled = () => holeStates(used, [Math.max(low, used), high]).length === 1;

  // Far from closing every ship goes as heavy as it can.
  const waiting = () => able.filter((ship) => ship.out).length;
  while (low - used > heaviest * (searchJumps + waiting()) && steps.length < maxSteps) {
    const ship = able[0];
    move(ship, Math.max(...ship.masses.map(({ mass }) => mass)));
  }
  if (steps.length === maxSteps) return { steps: steps.slice(0, 1), chance: 0, jumps: Infinity, oversized, stranded: false };
  const bulk = steps.length;

  for (const [scale, size] of [[600, 6], [300, 4], [150, 3]]) {
    const unit = Math.max(1, hole.capacity_t[1] / scale);
    // Keep pilots who still have to return, then the widest choice of masses.
    const weight = (ship) => (ship.out ? 1e12 : 0) + (isLight(ship) ? 1e11 : 0) + Math.max(...ship.masses.map(({ mass }) => mass));
    const pool = new Set([...able].sort((a, b) => weight(b) - weight(a)).slice(0, size));
    const groups = classes(able.filter((ship) => pool.has(ship)), unit);
    const best = search(groups, stateBudget);
    let at = Math.round(used / unit);
    const from = Math.max(at, Math.floor(low / unit)), to = Math.max(at + 1, Math.ceil(high / unit));
    const out = groups.map((group) => group.ships.filter((ship) => ship.out).length);
    let choice;
    try { choice = best(at, from, to, out); } catch (error) {
      if (error instanceof RangeError) continue;
      throw error;
    }
    if (choice.value === -Infinity) {
      // No order is certain to bring everyone home. Lightest first is the best one.
      const back = able.filter((ship) => ship.out).sort((a, b) => lightest(a) - lightest(b));
      for (const ship of back) move(ship, lightest(ship));
      return { steps, chance: 0, jumps: back.length, oversized, stranded: true };
    }
    const chance = choice.closed / (to - from);
    const jumps = bulk + (choice.jumps || 0) / (to - from);
    // List the jumps up to the first one after which the hole must be checked.
    let start = from;
    while (choice.index !== undefined && steps.length < maxSteps) {
      const group = groups[choice.index];
      const ship = able.find((item) => group.ships.includes(item) && Boolean(item.out) !== choice.outbound);
      const real = ship.masses.reduce((a, b) =>
        Math.abs(Math.round(b.mass / unit) - choice.mass) < Math.abs(Math.round(a.mass / unit) - choice.mass) ? b : a);
      // The search rounds masses. Check the jump itself to the tonne.
      if (choice.outbound && used + real.mass > Math.max(low, used + 1)) break;
      move(ship, real.mass);
      out[choice.index] += choice.outbound ? 1 : -1;
      at += choice.mass;
      if (used > low + 1 || !settled()) break;
      start = Math.max(start, at);
      const [now] = holeStates(at, [start, to]);
      const verge = Math.round(at / .9);
      const range = now === "critical" ? [start, Math.min(to, verge)]
        : now === "reduced" ? [Math.max(start, verge), Math.min(to, at * 2)] : [Math.max(start, at * 2), to];
      choice = best(at, ...range, out);
    }
    return { steps, chance, jumps, oversized, stranded: false };
  }
  return { steps, chance: null, jumps: null, oversized, stranded: false };
}

const lightest = (ship) => Math.min(...ship.masses.map(({ mass }) => mass));
const isLight = (ship) => ship.masses.some(({ mode }) => mode === "light");
