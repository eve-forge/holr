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

// Resolve a palette the way the cascade does: shared rules first, then its own.
const colorsOf = name => {
  const values = {};
  const rules = css.slice(0, css.indexOf("*, *::before")).replace(/\/\*[^]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g);
  const matched = [...rules].flatMap(([, selector, body]) => {
    const own = selector.includes(`"${name}"`) && !selector.includes(":not(");
    if (!own && !selector.includes(":where(") && !/:root,|^\s*:root\s*$/.test(selector)) return [];
    return [{ rank: own && selector.includes(":root") ? 1 : 0, body }];
  });
  for (const { body } of matched.sort((a, b) => a.rank - b.rank)) {
    for (const [, key, value] of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) values[key] = value;
  }
  const read = value => {
    if (value.startsWith("#")) return [1, 3, 5].map(at => parseInt(normalizeColor(value).slice(at, at + 2), 16) / 255);
    const alias = /^var\(--([\w-]+)\)$/.exec(value);
    if (alias) return read(values[alias[1]]);
    const [, a, share, b] = /^color-mix\(in srgb, (.+) (\d+)%, (.+)\)$/.exec(value);
    return read(a).map((channel, i) => channel * share / 100 + read(b)[i] * (1 - share / 100));
  };
  return key => read(values[key]);
};
const linear = color => color.map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
const oklab = color => {
  const [r, g, b] = linear(color);
  const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
  const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
  const s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
  return [.2104542553 * l + .793617785 * m - .0040720468 * s, 1.9779984951 * l - 2.428592205 * m + .4505937099 * s,
    .0259040371 * l + .7827717662 * m - .808675766 * s];
};
const difference = (a, b) => 100 * Math.hypot(...oklab(a).map((value, i) => value - oklab(b)[i]));
const contrast = (a, b) => {
  const [low, high] = [a, b].map(color => linear(color).reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0))
    .sort((x, y) => x - y);
  return (high + .05) / (low + .05);
};

const statuses = ["home", "safe", "looking", "caution", "target", "danger"];
const classes = ["c1", "c2", "c3", "c4", "c5", "c6"];
const securities = ["hs", "ls", "ns", "poch"];
const times = ["time-stable", "time-eol", "time-critical"];
const choices = ["choice-long", "choice-short", "choice-eol", "choice-expiry", "choice-normal", "choice-critical"];
// HOLR and Wanderer keep their established colors.
for (const name of Object.keys(palettes).filter(name => name !== "holr" && name !== "wanderer")) {
  test(`${name} keeps states apart and readable`, () => {
    const color = colorsOf(name);
    const apart = (keys, limit) => keys.forEach((a, i) => keys.slice(i + 1).forEach(b => {
      const value = difference(color(a), color(b));
      assert.ok(value >= limit, `${a} and ${b}: ${value.toFixed(1)} < ${limit}`);
    }));
    const readable = (ink, ground, limit) => {
      const value = contrast(color(ink), color(ground));
      assert.ok(value >= limit, `${ink} on ${ground}: ${value.toFixed(1)} < ${limit}`);
    };
    apart(["card", ...statuses.map(key => key + "-bg")], 5);
    apart(["card-border", ...statuses], 10);
    apart(classes, 9);
    apart(securities, 12);
    apart([...times, "gate"], 9);
    apart([...times, "time-unknown"], 10);
    apart(["mass-stable", "mass-eol", "mass-critical"], 20);
    // A thin line is seen as a blend of its time rim and mass core.
    const lines = [["time-stable", "mass-stable"], ["time-stable", "mass-eol"], ["time-stable", "mass-critical"],
      ["time-eol", "mass-stable"], ["time-critical", "mass-stable"]];
    const blends = lines.map(([rim, core]) => color(rim).map((value, i) => (value + color(core)[i]) / 2));
    blends.forEach((a, i) => blends.slice(i + 1).forEach((b, j) => {
      const value = difference(a, b);
      assert.ok(value >= 8, `${lines[i]} and ${lines[i + j + 1]}: ${value.toFixed(1)} < 8`);
    }));
    apart(choices, 9);
    apart(["route", "focus"], 10);
    for (const status of statuses) {
      for (const ink of [status, "name", "caption"]) readable(ink, status + "-bg", 4.5);
      for (const ink of [...classes, ...securities]) readable(ink, status + "-bg", 3);
    }
    for (const ink of [...classes, ...securities, ...choices]) readable(ink, "surface", 4.5);
    for (const time of times) for (const ground of ["map-center", "background"]) readable(time, ground, 3);
  });
}
