import { t } from "./i18n.js";

// Every key is a CSS custom property without the leading dashes. A custom theme
// stores only the colors it changes, the rest still follow its base palette.
export const themeGroups = [
  { name: t("Вселенная"), colors: {
    "map-center": t("Фон · центр"), "map-mid": t("Фон · середина"), background: t("Фон · края"),
    star: t("Звёзды и точки"), "star-bright": t("Яркие звёзды"),
    orbit: t("Орбиты"), "orbit-active": t("Активные орбиты"),
  } },
  { name: t("Карточки"), colors: {
    card: t("Фон"), "card-active": t("Фон выбранной"), "card-border": t("Рамка"), "card-pinned": t("Рамка закреплённой"),
    name: t("Название"), caption: t("Своё имя"), tag: t("Метка"),
    "own-pilot": t("Свой пилот"), "badge-text": t("Текст на метках"),
    "kill-top": t("Киллы · верх"), "kill-bottom": t("Киллы · низ"), "npc-badge": t("Киллы NPC"), "nearby-badge": t("Киллы NPC рядом"), shattered: "Shattered",
  } },
  { id: "factions", name: t("Фракции"), colors: {
    "faction-amarr": t("Амарр"), "faction-caldari": t("Калдари"),
    "faction-gallente": t("Галлент"), "faction-minmatar": t("Минматар"),
  } },
  { name: t("Статусы систем"), colors: {
    home: t("Дом"), "home-line": t("Дом · рамка"), "home-bg": t("Дом · фон"),
    safe: t("Дружественная"), "safe-line": t("Дружественная · рамка"), "safe-bg": t("Дружественная · фон"),
    looking: t("Поиск"), "looking-line": t("Поиск · рамка"), "looking-bg": t("Поиск · фон"), "looking-end": t("Поиск · конец градиента"),
    caution: t("Внимание"), "caution-line": t("Внимание · рамка"), "caution-bg": t("Внимание · фон"),
    target: t("Цель"), "target-line": t("Цель · рамка"), "target-bg": t("Цель · фон"),
    danger: t("Опасно"), "danger-line": t("Опасно · рамка"), "danger-bg": t("Опасно · фон"),
  } },
  { name: t("Классы систем"), colors: {
    c1: "C1", c2: "C2", c3: "C3", c4: "C4", c5: "C5", c6: "C6", c13: "C13", thera: "Thera", drifter: "Drifter",
    hs: t("Хайсек"), ls: t("Лоусек"), ns: t("Нульсек"), poch: t("Почвень"),
  } },
  { name: t("Безопасность"), colors: {
    ...Object.fromEntries(Array.from({ length: 11 }, (_, i) => ["sec-" + (10 - i), ((10 - i) / 10).toFixed(1)])),
    "sec-dark": t("Тёмный текст"), "sec-light": t("Светлый текст"),
  } },
  { name: t("Эффекты"), colors: {
    "effect-black-hole": "Black Hole", "effect-cataclysmic": "Cataclysmic Variable", "effect-magnetar": "Magnetar",
    "effect-pulsar": "Pulsar", "effect-red-giant": "Red Giant", "effect-wolf-rayet": "Wolf-Rayet",
  } },
  { name: t("Связи"), colors: {
    "time-stable": t("Время · стабильна"), "time-eol": t("Время · 4 ч"), "time-critical": t("Время · 1 ч"), "time-unknown": t("Время · неизвестно"),
    "mass-stable": t("Масса · норма"), "mass-eol": "Half", "mass-critical": "Verge", frigate: t("Фрегатная дыра"),
    gate: t("Ворота"), "gate-active": t("Ворота · активные"), "gate-dash": t("Ворота · середина"),
    "size-frigate": "S", "size-medium": "M", "size-heavy": "H", "size-capital": "XL", "save-mass": "Save Mass",
    "badge-ink": t("Текст на размере"), route: t("Маршрут"),
  } },
  { name: t("Выбор времени и массы"), colors: {
    choice: t("Обычный"), "choice-expiry": t("1 ч и Expired"), "choice-eol": t("4 ч"), "choice-short": t("4,5 ч"), "choice-long": t("Долгая"),
    "choice-fresh": t("Масса · норма"), "choice-normal": "Half", "choice-critical": "Verge",
  } },
  { name: t("Полоски маршрута"), colors: {
    "route-hs": t("Хайсек"), "route-ls": t("Лоусек"), "route-ns": t("Нульсек"), "route-poch": t("Почвень"), "route-lawless": "Lawless",
  } },
  { name: t("Интерфейс"), colors: {
    pane: t("Панели"), bar: t("Верхняя панель"), surface: t("Меню и строки"), control: t("Кнопки"),
    hover: t("Под курсором"), selected: t("Выбранное"), cyan: t("Акцент"), "on-accent": t("Текст на акценте"), focus: t("Рамка фокуса"),
    line: t("Линии"), "strong-line": t("Яркие линии"), divider: t("Разделители"),
    shadow: t("Тень меню"), lift: t("Тень панелей"), backdrop: t("Затемнение под окном"),
  } },
  { name: t("Текст и сигналы"), colors: {
    text: t("Основной текст"), subtle: t("Мягкий текст"), muted: t("Вторичный текст"), dim: t("Неактивный текст"),
    green: t("Успех"), amber: t("Предупреждение"), red: t("Ошибка"), blue: t("Информация"), badge: t("Метка по умолчанию"),
  } },
];
export const themeColors = new Set(themeGroups.flatMap(group => Object.keys(group.colors)));

export const themeOptions = {
  pattern: { name: t("Узор фона"), values: { stars: t("Звёзды"), dots: t("Точки"), none: t("Нет") } },
  statuses: { name: t("Фон статуса"), values: { flat: t("Ровный"), gradient: t("Градиент") } },
  security: { name: t("Безопасность"), values: { badge: t("Плашка"), text: t("Текст") } },
  gates: { name: t("Линия ворот"), values: { dashed: t("Пунктир"), solid: t("Сплошная") } },
  frigates: { name: t("Фрегатные дыры"), values: { same: t("Как остальные"), own: t("Свой цвет") } },
  corners: { name: t("Углы карточек"), min: 0, max: 31 },
  factions: { name: t("Заливка фракции"), group: "factions", values: { off: t("Нет"), on: t("Да") } },
  "faction-fill": { name: t("Тип заливки"), group: "factions", values: { image: t("Картинка"), color: t("Цвет") } },
};
const defaultOptions = { pattern: "stars", statuses: "flat", security: "badge", gates: "dashed", frigates: "same", corners: 10,
  factions: "off", "faction-fill": "image" };

// Wanderer colors and shapes come from its default theme, see wormhole-compatibility.LICENSE.
export const palettes = {
  holr: { name: "HOLR" },
  wanderer: { name: "Wanderer", title: t("Цвета и фон карты как в Wanderer"),
    options: { pattern: "dots", statuses: "gradient", security: "text", gates: "solid", frigates: "own", corners: 9, factions: "on" } },
  graphite: { name: t("Графит"), title: t("Приглушённая тёмная палитра") },
  iris: { name: t("Ирис") },
  taiga: { name: t("Тайга") },
  ice: { name: t("Лёд") },
  sand: { name: t("Песок") },
};
export const optionsFor = theme => ({ ...defaultOptions, ...palettes[theme.base].options, ...theme.options });

export function normalizeColor(value) {
  const digits = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(value).trim())?.[1].toLowerCase();
  if (!digits) return null;
  const full = digits.length < 5 ? [...digits].map(digit => digit + digit).join("") : digits;
  return "#" + (full.length === 8 && full.endsWith("ff") ? full.slice(0, 6) : full);
}

// Browsers report a mixed color as color(srgb ...) and any other as rgb(...).
export function computedColor(value) {
  const parts = /^(rgba?|color)\((?:srgb )?(.+)\)$/.exec(value);
  if (!parts) return null;
  const numbers = parts[2].split(/[\s,/]+/).map(Number);
  if (numbers.length < 3 || numbers.some(Number.isNaN)) return null;
  const scale = parts[1] === "color" ? 255 : 1;
  const channels = [...numbers.slice(0, 3).map(channel => channel * scale), (numbers[3] ?? 1) * 255];
  return normalizeColor("#" + channels.map(channel =>
    Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, "0")).join(""));
}

export function isLight(color) {
  const [r, g, b] = [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16));
  return .299 * r + .587 * g + .114 * b > 140;
}

export function cleanThemeName(value) {
  return String(value ?? "").replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 40);
}

export function cleanOption(key, value) {
  const option = themeOptions[key];
  if (option.values) return Object.hasOwn(option.values, value) ? value : null;
  return Number.isInteger(value) && value >= option.min && value <= option.max ? value : null;
}

// Files and saved themes pass through here, so only known keys and plain hex colors reach the page.
export function readTheme(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const theme = { name: cleanThemeName(data.name) || t("Своя тема"),
    base: Object.hasOwn(palettes, data.base) ? data.base : "holr", colors: {}, options: {} };
  for (const [key, value] of Object.entries(data.colors || {})) {
    const color = themeColors.has(key) && normalizeColor(value);
    if (color) theme.colors[key] = color;
  }
  for (const [key, value] of Object.entries(data.options || {})) {
    if (Object.hasOwn(themeOptions, key) && cleanOption(key, value) !== null) theme.options[key] = value;
  }
  return theme;
}

export function parseTheme(text) {
  let data;
  try { data = JSON.parse(text); } catch { /* Reported below. */ }
  if (data?.format !== "holr-theme") throw new Error(t("Это не файл темы HOLR."));
  return readTheme(data);
}

// The file lists every color, so it can be edited by hand and looks the same
// even if the base palette changes later.
export function themeFile(theme, colors) {
  return JSON.stringify({ format: "holr-theme", version: 1, name: theme.name, base: theme.base,
    options: optionsFor(theme), colors }, null, 2) + "\n";
}

export function themeFileName(name) {
  const slug = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
  return "holr-theme-" + (slug || "custom") + ".json";
}
