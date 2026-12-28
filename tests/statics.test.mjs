import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

test("Shattered systems cover every wormhole class that has them", () => {
  const { shattered } = read("../web/wormhole-statics.json");
  const marked = new Set(shattered);
  assert.equal(marked.size, shattered.length);
  assert.ok(shattered.every((id) => id >= 31000000 && id < 32000000));
  // The wormhole rules keep only C4-C6. The map must mark those too.
  assert.ok(read("../src/wormhole-compatibility.json").shattered.every((id) => marked.has(id)));
  // Thera and J164104 have ordinary planets as well.
  assert.ok(!marked.has(31000005) && !marked.has(31001159));
});
