"""Extract only travel-related modifiers from the same CCP SDE as web/ships.js."""
import json
import runpy
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
release = (ROOT / "web/ships.js").read_text(encoding="utf8").split()[4]
fetch = runpy.run_path(str(ROOT / "tools/update-ships.py"))["rows"]


def rows(table):
    if len(sys.argv) == 1:
        yield from fetch(release, table)
    else:
        with (Path(sys.argv[1]) / (table + ".jsonl")).open(encoding="utf8") as f:
            yield from map(json.loads, f)


def main():
    categories = {g["groupID"]: g["categoryID"] for g in rows("groups")}
    types = {t["typeID"]: (t["groupID"], t.get("mass", 0)) for t in rows("types")
             if t.get("published") and categories[t["groupID"]] in (6, 7, 16, 20, 32)}
    effects = {e["effectID"]: e.get("modifierInfo", []) for e in rows("dogmaEffects")
               if e["effectCategoryID"] in (0, 4)}  # passive or online
    output = {}
    for entry in rows("typeDogma"):
        key = entry["typeID"]
        if key not in types:
            continue
        group, mass = types[key]
        category = categories[group]
        attrs = {a["attributeID"]: a["value"] for a in entry["dogmaAttributes"]}
        attrs[4] = mass
        data = {}
        if category == 6 and mass and all(i in attrs for i in [70, 600, 37]):
            data["base"] = [mass, attrs[70], attrs[600] * attrs.get(1281, 1), attrs[37]]
        if group == 46 and attrs.get(796):  # afterburner or MWD, only when active
            data["prop"] = attrs[796]
        mods = []
        for effect in entry["dogmaEffects"]:
            for m in effects.get(effect["effectID"], []):
                target = m.get("modifiedAttributeID")
                source = m.get("modifyingAttributeID")
                op = m.get("operation")
                domain = m.get("domain")
                if category == 16 and source == 280 and domain == "shipID" and op == 0:
                    # Hull and subsystem bonuses that scale with a skill level.
                    if target in bonus_attrs:
                        data.setdefault("levels", []).append(target)
                    continue
                if source not in attrs or op not in (0, 2, 4, 6):
                    continue
                if domain == "shipID" and m["func"] == "ItemModifier" and target in (4, 37, 70, 600):
                    # These advanced agility multipliers are applied by the two skills.
                    if source in (853, 874):
                        data.setdefault("advanced", []).append(20342 if source == 853 else 20533)
                        continue
                elif m["func"] == "LocationGroupModifier" and target in (796, 1138, 151, 315, 624):
                    # Apply a group multiplier to the relevant modifier before applying it to the hull.
                    target += m["groupID"] * 10000
                else:
                    continue
                mods.append([target, op, group * 10000 + source, attrs[source]])
        if mods:
            data["mods"] = mods
            if category == 7:
                data["penalized"] = True
        if data:
            output[key] = data
    assert output[23757]["base"][0] and output[34306]["mods"] and output[41253]["prop"]
    result = ROOT / "src/ships/modifiers.json"
    result.write_text("{\n" + ",\n".join(f'  "{k}":' + json.dumps(v, separators=(",", ":"))
                                      for k, v in sorted(output.items())) + "\n}\n", encoding="utf8")


if __name__ == "__main__":
    bonus_attrs = {m["modifyingAttributeID"] for e in rows("dogmaEffects") for m in e.get("modifierInfo", [])
                   if m.get("modifiedAttributeID") in (4, 37, 70, 600, 796) and "modifyingAttributeID" in m}
    main()
