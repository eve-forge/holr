import test from "node:test";
import assert from "node:assert/strict";
import { locale, setLocale, t, pluralIndex, inputNumber, massNumberText } from "../web/i18n.js";
import { routeDuration, shipValues } from "../web/travel.js";
import { readFileSync } from "node:fs";

test("English is the default when no supported language is saved", () => {
  for (const language of [null, undefined, "", "invalid"]) {
    setLocale(language);
    assert.equal(locale(), "en");
  }
});

test("English translates UI and errors, not names or unknown user data", () => {
  setLocale("en");
  assert.equal(locale(), "en");
  assert.equal(t("Настройки связи"), "Connection settings");
  assert.equal(t("Войдите через EVE Online"), "Sign in with EVE Online");
  assert.equal(t("J164501"), "J164501");
  assert.equal(t("unknown text"), "unknown text");
  assert.equal(routeDuration(62), "1\u202fmin");
  assert.equal(pluralIndex(1), 0);
  assert.equal(pluralIndex(21), 2);
  setLocale("ru");
  assert.equal(t("Настройки связи"), "Настройки связи");
  assert.equal(routeDuration(62), "1\u202fмин");
  assert.equal(pluralIndex(21), 0);
  assert.equal(pluralIndex(12), 2);
  assert.equal(locale(), "ru");
});

test("all translated message literals have an English entry", () => {
  setLocale("en");
  try {
    for (const name of ["app.js", "layout.js", "themes.js", "travel.js", "rolling.js"]) {
      const file = readFileSync(new URL("../web/" + name, import.meta.url), "utf8");
      for (const match of file.matchAll(/\bt\(("(?:\\.|[^"\\])*")\)/g)) {
        const source = JSON.parse(match[1]);
        assert.notEqual(t(source), source, name + ": " + source);
      }
    }
  } finally { setLocale("ru"); }
});

test("localized editable masses preserve their numerical value", () => {
  setLocale("en");
  assert.equal(inputNumber(1234.5), "1234.5");
  assert.equal(massNumberText("1,234.5"), "1234.5");
  assert.deepEqual(shipValues("5.5", "100,000"), { speed: 5.5, mass_t: 100000 });
  assert.equal(shipValues("5", "10,00"), null);
  setLocale("ru");
  assert.equal(inputNumber(1234.5), "1234,5");
  assert.deepEqual(shipValues("5,5", "100 000"), { speed: 5.5, mass_t: 100000 });
});
