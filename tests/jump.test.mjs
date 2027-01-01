import test from "node:test";
import assert from "node:assert/strict";
import { canJumpFrom, canJumpTo, jumpSettings, jumpUrl } from "../web/jump.js";

test("the DOTLAN link carries the ship, skills, options and both systems", () => {
  const settings = { ship: "Revelation Navy Issue", jdc: 5, jfc: 4, jf: 3, stations: true, incursions: true };
  assert.equal(jumpUrl(settings, "New Caldari", "Old Man Star"),
    "https://evemaps.dotlan.net/jump/Revelation_Navy_Issue,543,S,I/New_Caldari:Old_Man_Star");
  assert.equal(jumpUrl({ ...settings, stations: false, incursions: false }, "Jita", "1DQ1-A"),
    "https://evemaps.dotlan.net/jump/Revelation_Navy_Issue,543/Jita:1DQ1-A");
});

test("broken saved settings fall back to the defaults", () => {
  const usual = jumpSettings(null);
  assert.deepEqual(jumpSettings({ ship: "Rifter", jdc: 9, jfc: "5", jf: -1, stations: "yes" }), usual);
  assert.deepEqual(jumpSettings({ ...usual, ship: "Rhea", jdc: 0 }), { ...usual, ship: "Rhea", jdc: 0 });
});

test("a capital can leave high security space but not jump into it", () => {
  const allowed = (check) => ["HS", "LS", "NS", "POCH", "C5", "Thera"].filter((name) => check({ class: name }));
  assert.deepEqual(allowed(canJumpFrom), ["HS", "LS", "NS"]);
  assert.deepEqual(allowed(canJumpTo), ["LS", "NS"]);
});
