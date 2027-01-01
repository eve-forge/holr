// Opens a capital jump route in DOTLAN with the pilot's ship and skills.
export const jumpShips = {
  "Black Ops": ["Marshal", "Panther", "Python", "Redeemer", "Sin", "Widow"],
  "Capital Industrial Ship": ["Rorqual"],
  Carrier: ["Archon", "Chimera", "Nidhoggur", "Thanatos"],
  "Command Carrier": ["Gaia", "Salvation", "Simurgh", "Ymir"],
  Dreadnought: ["Caiman", "Chemosh", "Moros", "Moros Navy Issue", "Naglfar", "Naglfar Fleet Issue", "Phoenix",
    "Phoenix Navy Issue", "Revelation", "Revelation Navy Issue", "Sarathiel", "Vehement", "Zirnitra"],
  "Force Auxiliary": ["Apostle", "Dagon", "Lif", "Loggerhead", "Minokawa", "Ninazu"],
  "Jump Freighter": ["Anshar", "Ark", "Nomad", "Rhea"],
  "Jump Portal Array": ["Jump Bridge"],
  "Lancer Dreadnought": ["Bane", "Hubris", "Karura", "Valravn"],
  Supercarrier: ["Aeon", "Hel", "Nyx", "Revenant", "Vendetta", "Wyvern"],
  Titan: ["Avatar", "Azariel", "Erebus", "Komodo", "Leviathan", "Molok", "Ragnarok", "Vanquisher"],
};
const ships = new Set(Object.values(jumpShips).flat());
const defaults = { ship: "Thanatos", jdc: 5, jfc: 4, jf: 4, stations: false, incursions: false };

// A cynosural field cannot be lit in high security space or in Pochven.
export const canJumpFrom = (system) => ["HS", "LS", "NS"].includes(system.class);
export const canJumpTo = (system) => ["LS", "NS"].includes(system.class);
export const isJumpFreighter = (ship) => jumpShips["Jump Freighter"].includes(ship);

export function jumpSettings(saved) {
  const result = { ...defaults };
  if (ships.has(saved?.ship)) result.ship = saved.ship;
  for (const skill of ["jdc", "jfc", "jf"]) {
    if (Number.isInteger(saved?.[skill]) && saved[skill] >= 0 && saved[skill] <= 5) result[skill] = saved[skill];
  }
  for (const flag of ["stations", "incursions"]) result[flag] = saved?.[flag] === true;
  return result;
}

const segment = (name) => encodeURIComponent(name.replaceAll(" ", "_"));

export function jumpUrl({ ship, jdc, jfc, jf, stations, incursions }, from, to) {
  const options = segment(ship) + "," + jdc + jfc + jf + (stations ? ",S" : "") + (incursions ? ",I" : "");
  return "https://evemaps.dotlan.net/jump/" + options + "/" + segment(from) + ":" + segment(to);
}
