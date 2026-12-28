"""Rebuild wormhole and route destination data from official CCP sources.

Sources: a single CCP SDE release and public ESI market orders. CCP does not
publish which systems a wormhole type spawns in, nor the statics of a system, so
"from", "target" and "origin_systems" in src/wormhole-compatibility.json and
"systems" in web/wormhole-statics.json are kept as they are. A wormhole type that
is new in the SDE is reported, because it needs those fields filled in by hand.
"""
import gzip
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
COMPATIBILITY = ROOT / "src" / "wormhole-compatibility.json"
ROUTES = ROOT / "src" / "route_systems.json"
JUMP_MASS = ROOT / "web" / "wormhole-types.json"
STATICS = ROOT / "web" / "wormhole-statics.json"

SDE = "https://sde.evetech.net/tranquility/"
ESI = "https://esi.evetech.net"
HEADERS = {"User-Agent": "HOLR data updater", "X-Compatibility-Date": "2025-12-16"}
TABLES = ["types", "groups", "typeDogma", "mapSolarSystems", "mapConstellations", "mapRegions",
          "mapPlanets", "npcStations", "npcCorporations", "stationOperations", "stationServices"]

# wormholeTargetSystemClass. -1 is any known space.
CLASSES = {-1: ["hs", "ls", "ns"], 1: ["c1"], 2: ["c2"], 3: ["c3"], 4: ["c4"], 5: ["c5"], 6: ["c6"],
           7: ["hs"], 8: ["ls"], 9: ["ns"], 12: ["thera"], 13: ["c13"], 14: ["sentinel"], 15: ["barbican"],
           16: ["vidette"], 17: ["conflux"], 18: ["redoubt"], 25: ["pochven"]}
NOT_REAL = {"K162", "QA Wormhole A", "QA Wormhole B"}
POCHVEN = 10000070
LOOT = {"blueloot": "Sleeper Drone AI Nexus", "redloot": "Triglavian Survey Database"}


def fetch(url):
    with urlopen(Request(url, headers=HEADERS), timeout=90) as response:
        body = response.read()
        pages = int(response.headers.get("X-Pages", 1))
    return (gzip.decompress(body) if body[:2] == b"\x1f\x8b" else body), pages


def table(release, name):
    return [json.loads(line) for line in fetch(f"{SDE}{release}/{name}.jsonl")[0].splitlines()]


def buy_orders(region, type_id):
    url = f"{ESI}/markets/{region}/orders?order_type=buy&type_id={type_id}&page="
    body, pages = fetch(url + "1")
    orders = json.loads(body)
    for page in range(2, pages + 1):
        orders += json.loads(fetch(f"{url}{page}")[0])
    return orders


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def main():
    release = json.loads(fetch(SDE + "latest/")[0])["release"]
    with ThreadPoolExecutor(6) as pool:
        sde = dict(zip(TABLES, pool.map(lambda name: table(release, name), TABLES)))

    names = {row["typeID"]: row["name"]["en"] for row in sde["types"]}
    systems = {row["solarSystemID"]: row for row in sde["mapSolarSystems"]}

    # Wormhole types: destination class, lifetime, mass, regeneration and jump mass.
    group = next(g["groupID"] for g in sde["groups"] if g["name"]["en"] == "Wormhole")
    codes = {t["typeID"]: t["name"]["en"].removeprefix("Wormhole ") for t in sde["types"] if t["groupID"] == group}
    old = json.loads(COMPATIBILITY.read_text(encoding="utf-8"))
    rules, jump_mass, unknown = {}, {}, set()
    for row in sde["typeDogma"]:
        code = codes.get(row["typeID"])
        if code is None or code in NOT_REAL:
            continue
        if code not in old["types"]:
            unknown.add(code)
            continue
        attrs = {a["attributeID"]: a["value"] for a in row["dogmaAttributes"]}
        origin = old["types"][code]
        rule = {"lifetime_minutes": int(attrs[1382]), "total_mass_t": int(attrs[1383] / 1000)}
        if attrs[1384]:
            rule["regen_t_per_day"] = int(attrs[1384] / 1000)
        rule |= {"from": origin["from"], "to": CLASSES[int(attrs[1381])]}
        rule |= {key: origin[key] for key in ("target", "origin_systems") if key in origin}
        # Several SDE types can share a code. They must agree.
        if rules.setdefault(code, rule) != rule or jump_mass.setdefault(code, int(attrs[1385] / 1000)) != int(attrs[1385] / 1000):
            raise ValueError(f"Conflicting SDE records for {code}")
    if missing := old["types"].keys() - rules.keys():
        raise ValueError(f"Missing from the SDE: {sorted(missing)}")

    # Shattered systems: every planet is shattered. One broken planet is not enough.
    # Wormhole rules only need C4-C6, the map marks all of them.
    space = {row["regionID"]: row.get("wormholeClassID") for row in sde["mapRegions"]}
    space_of = {row["constellationID"]: row.get("wormholeClassID") for row in sde["mapConstellations"]}

    def system_class(system):
        return system.get("wormholeClassID") or space_of[system["constellationID"]] or space[system["regionID"]]

    planets = {}
    for planet in sde["mapPlanets"]:
        planets.setdefault(planet["solarSystemID"], set()).add(names[planet["typeID"]])
    all_shattered = sorted(id for id in systems if 31000000 <= id < 32000000
                           and planets.get(id) == {"Planet (Shattered)"})
    shattered = [id for id in all_shattered if system_class(systems[id]) in (4, 5, 6)]
    pochven = {str(id): s["constellationID"] for id, s in sorted(systems.items()) if s["regionID"] == POCHVEN}

    # Route destinations in empire space that can be reached by gate.
    def reachable(id):
        return systems[id]["securityStatus"] > 0 and bool(systems[id].get("stargateIDs"))

    stations = {row["stationID"]: row for row in sde["npcStations"]}
    regions = sorted({systems[s["solarSystemID"]]["regionID"] for s in stations.values()})
    routes = {}
    for category, item in LOOT.items():
        type_id = next(id for id, name in names.items() if name == item)
        with ThreadPoolExecutor(8) as pool:
            found = pool.map(lambda region: buy_orders(region, type_id), regions)
            # NPC orders last a year and are placed in NPC stations. Players get 90 days at most.
            routes[category] = sorted({o["system_id"] for orders in found for o in orders
                                       if o["duration"] >= 365 and o["location_id"] in stations and reachable(o["system_id"])})

    owners = {c["corporationID"] for c in sde["npcCorporations"] if c["name"]["en"] in ("CONCORD", "DED")}
    office = next(s["serviceID"] for s in sde["stationServices"] if s["serviceName"]["en"] == "Security Office")
    offices = {o["operationID"] for o in sde["stationOperations"] if office in o.get("services", [])}
    routes["ss_cleaning"] = sorted({s["solarSystemID"] for s in stations.values()
                                    if s["ownerID"] in owners and s["operationID"] in offices
                                    and reachable(s["solarSystemID"]) and systems[s["solarSystemID"]]["securityStatus"] < 0.45})
    if len(owners) != 2 or not all(routes.values()) or not shattered or not pochven:
        raise ValueError("Incomplete source data")

    statics = json.loads(STATICS.read_text(encoding="utf-8"))
    used = sorted({code for codes in statics["systems"].values() for code in codes})
    statics["types"] = {code: [c.upper() for c in rules[code]["to"]] for code in used}
    statics["shattered"] = all_shattered
    statics["mass"] = {code: rules[code]["total_mass_t"] for code in used}

    rows = ",\n".join(f'    "{code}": {compact(rule)}' for code, rule in sorted(rules.items()))
    outputs = {
        COMPATIBILITY: f'{{\n  "types": {{\n{rows}\n  }},\n  "shattered": {json.dumps(shattered)},\n  "pochven": {json.dumps(pochven)}\n}}\n',
        ROUTES: "{\n" + ",\n".join(f'  "{name}": {json.dumps(ids)}' for name, ids in routes.items()) + "\n}\n",
        JUMP_MASS: json.dumps(dict(sorted(jump_mass.items())), indent=2) + "\n",
        STATICS: compact(statics) + "\n",
    }
    for path, text in outputs.items():
        changed = json.loads(path.read_text(encoding="utf-8")) != json.loads(text)
        path.write_text(text, encoding="utf-8", newline="\n")
        print(f"{path.relative_to(ROOT).as_posix()}: {'updated' if changed else 'no changes'}")
    print(f"SDE {release}")
    if unknown:
        print(f"New wormhole types, add their origin classes by hand: {sorted(unknown)}")


if __name__ == "__main__":
    main()
