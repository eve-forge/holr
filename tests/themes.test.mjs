import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { computedColor, isLight, normalizeColor, optionsFor, palettes, parseTheme, readTheme, themeColors, themeFile,
  themeFileName, themeOptions } from "../web/themes.js";

const css = readFileSync(new URL("../web/app.css", import.meta.url), "utf8");
const palette = selector => {
  const start = css.indexOf(selector + " {");
  assert.ok(start >= 0, selector);
  return Object.fromEntries([...css.slice(start, css.indexOf("\n}", start))
    .matchAll(/--([\w-]+):\s*([^;]+);/g)].map(match => [match[1], match[2]]));
};

test("every editable color exists in the stylesheet and every palette is defined", () => {
  const defined = { ...palette(":root"), pane: "", cyan: "" };
  for (const key of themeColors) assert.ok(key in defined, key);
  for (const name of Object.keys(palettes)) assert.ok(css.includes(`[data-palette="${name}"]`), name);
});

test("the stylesheet has no fixed colors outside the palettes", () => {
  const rules = css.slice(css.indexOf("*, *::before"));
  const literals = rules.match(/#[0-9a-f]{3,8}\b(?=[^{}]*\})/gi) || [];
  assert.deepEqual(literals.filter(color => !/^#0007$/.test(color)), []);
});

test("Wanderer uses the values of its default theme", () => {
  const colors = palette(':root[data-palette="wanderer"]');
  const expected = { background: "#0c0a09", star: "#81818a", card: "#202020", "time-stable": "#80a5c5",
    "time-eol": "#a654e3", "time-critical": "#f11ab2", "mass-stable": "#2c3844", "mass-eol": "#ffd700",
    "mass-critical": "#af0000", frigate: "#d4f0ff", gate: "#9aff40", "gate-dash": "#1c1e15",
    c1: "#69bfce", c5: "#de8686", hs: "#5dffd2", ls: "#f79400", ns: "#fc3c3c", "own-pilot": "#ffc75d",
    home: "#b3fd43", safe: "#3bbd39", looking: "#43c2fd", caution: "#ffb93b", target: "#b439ff", danger: "#d54040" };
  for (const [key, value] of Object.entries(expected)) assert.equal(colors[key], value, key);
});

test("colors are normalized and computed values become hex", () => {
  assert.equal(normalizeColor(" #ABC "), "#aabbcc");
  assert.equal(normalizeColor("0a1019"), "#0a1019");
  assert.equal(normalizeColor("#1234"), "#11223344");
  assert.equal(normalizeColor("#112233ff"), "#112233");
  for (const bad of ["red", "#12", "#12345", "url(x)", "#fff;color:red", null]) assert.equal(normalizeColor(bad), null);
  assert.equal(computedColor("rgb(10, 16, 25)"), "#0a1019");
  assert.equal(computedColor("rgba(3, 8, 13, 0.5)"), "#03080d80");
  assert.equal(computedColor("color(srgb 1 0.5 0)"), "#ff8000");
  assert.equal(computedColor("color(srgb 1 0.5 0 / 0.2)"), "#ff800033");
  assert.equal(computedColor("oklch(1 0 0)"), null);
  assert.ok(isLight("#f5f9fe") && !isLight("#101923"));
});

test("a theme survives export and import", () => {
  const theme = { name: "Ночь", base: "iris", colors: { cyan: "#112233" }, options: { corners: 0, gates: "solid" } };
  const colors = { cyan: "#112233", shadow: "#03080dc4" };
  const result = parseTheme(themeFile(theme, colors));
  assert.deepEqual(result, { name: "Ночь", base: "iris", colors, options: optionsFor(theme) });
  assert.equal(themeFileName("Моя тема / 2"), "holr-theme-моя-тема-2.json");
  assert.equal(themeFileName("//"), "holr-theme-custom.json");
});

test("an imported file cannot bring unknown keys or CSS", () => {
  for (const text of ["", "[]", "null", "{}", '{"format":"other"}']) assert.throws(() => parseTheme(text));
  const theme = readTheme({ name: " a\n\u202eb ", base: "__proto__", colors: { card: "url(//x)", "map-font": "#fff", cyan: "#ABCDEF" },
    options: { corners: 99, pattern: "toString", gates: "solid", extra: 1 } });
  assert.deepEqual(theme, { name: "a b", base: "holr", colors: { cyan: "#abcdef" }, options: { gates: "solid" } });
  assert.equal(readTheme([]), null);
  assert.equal(readTheme({ name: "x".repeat(80) }).name.length, 40);
});

test("palette options use known values", () => {
  for (const base of Object.keys(palettes)) {
    for (const [key, value] of Object.entries(optionsFor({ base }))) {
      const { values, min, max } = themeOptions[key];
      assert.ok(values ? Object.hasOwn(values, value) : value >= min && value <= max, base + " " + key);
    }
  }
});
