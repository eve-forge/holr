import { t, locale, pluralIndex, takeInitialSession, inputNumber, massNumberText } from "./i18n.js";
import { bindCamera, branchKey, branchTarget, cameraBindings, cameraDrag, cameraGestures, cardWidth, cardHeight, chainIndex, chainTracks, isCutOff, isolatedRoots, isolatedChains, k162End, wormholeCode, wormholeMassRange, wormholeLifetime, remainingLifetime, wormholeTypeLabel,
  detachedMembers, hideChains, placementLinks, dragScene, edgeIndicator, manualGrid, manualLayout, manualTarget, inlineBadgeBox, linkWarningBox, maxPitch, minPitch, orbitAngles, portCallout, projectLayout, radialLayout, recentKillCount, scanSignatures, selectSignature, signatureAge, systemLabel, tau, transitionScene, treeLayout, visibleEdge, zoomAt } from "./layout.js";

import { ships } from "./ships.js";
import { jumpLimit, jumpMasses, rollPlan } from "./rolling.js";
import { cleanOption, cleanThemeName, computedColor, isLight, normalizeColor, optionsFor, palettes, parseTheme, readTheme,
  themeColors, themeFile, themeFileName, themeGroups, themeOptions } from "./themes.js";
import { assumedAu, routePilot, shipValues, shipMass, shipSettings, indexHoles, routeWarnings, travelTime,
  routeDuration, routeArrival, routeLegLabels, routeEntrances, waypointIds } from "./travel.js";

const $ = (id) => document.getElementById(id);
const roleNames = { admin: t("Администратор"), viewer: t("Участник"), guest: t("Гость") };
const chainPermissions = { none: t("Нет доступа"), view: t("Просмотр"), edit: t("Редактирование") };
const shipSizes = { frigate: t("S · малые"), medium: t("M · средние"),
  large: t("L · большие"), heavy: t("H · фрейтеры"), capital: t("XL · капиталы") };
const shipSizeChoices = { frigate: "S", medium: "M", large: "L", heavy: "H", capital: "XL" };
const shipSizeByMass = { 5000: "frigate", 62000: "medium", 375000: "large", 410000: "large", 1000000: "heavy", 2000000: "capital" };
const eolTimes = { eol_1h: t("1 ч"), eol: t("4 ч") };
const lifetimes = { possible_expiry: t("Возможно закрылась"), under_12h: t("<12 ч"), stable: t("Стабильна"), over_24h: t(">24 ч"), under_4_5h: t("<4,5 ч"), under_16h: t("<16 ч"),
  under_24h: t("<24 ч"), under_48h: t("<48 ч"), eol: "EOL " + eolTimes.eol, eol_1h: "EOL " + eolTimes.eol_1h, expired: "Expired" };
const masses = { fresh: t("Осталось не меньше 50%"), reduced: t("Осталось меньше 50%"), critical: t("Осталось меньше 10%") };
const massBadges = { fresh: t("Норма"), reduced: "Half", critical: "Verge" };
const timeTones = { possible_expiry: "expiry", under_12h: "long", eol_1h: "expiry", expired: "expiry", eol: "eol", under_4_5h: "short",
  under_16h: "long", under_24h: "long", under_48h: "long", stable: "long", over_24h: "long" };
// The log alone cannot tell the state. Somebody has to look at the hole.
const massBadge = (link) => massBadges[link.mass_state] && massBadges[link.mass_state] + (link.mass?.ask ? "?" : "");
const massTones = { critical: "critical", reduced: "normal", fresh: "fresh" };
const choiceColors = tones => Object.fromEntries(Object.entries(tones).map(([key, tone]) => [key, "var(--choice-" + tone + ")"]));
const timeChoiceInk = choiceColors(timeTones);
const massChoiceInk = choiceColors(massTones);
const systemStatuses = { none: t("Без отметки"), home: t("Дом"), safe: t("Дружественная"), looking: t("Поиск"),
  caution: t("Внимание"), target: t("Цель"), danger: t("Опасно") };
const statusColors = { home: "var(--home)", safe: "var(--safe)", looking: "var(--looking)",
  caution: "var(--caution)", target: "var(--target)", danger: "var(--danger)" };
const securityName = { HS: t("Хайсек"), LS: t("Лоусек"), NS: t("Нульсек"), POCH: t("Почвень") };
const systemClassInk = { C1: "var(--c1)", C2: "var(--c2)", C3: "var(--c3)", C4: "var(--c4)", C5: "var(--c5)",
  C6: "var(--c6)", HS: "var(--hs)", LS: "var(--ls)", NS: "var(--ns)", POCH: "var(--poch)", K: "var(--subtle)",
  Thera: "var(--thera)", C12: "var(--thera)", C13: "var(--c13)",
  ...Object.fromEntries([14, 15, 16, 17, 18].map(number => ["C" + number, "var(--drifter)"])) };
const weatherColors = { "Black Hole": "var(--effect-black-hole)", "Cataclysmic Variable": "var(--effect-cataclysmic)",
  Magnetar: "var(--effect-magnetar)", Pulsar: "var(--effect-pulsar)", "Red Giant": "var(--effect-red-giant)",
  "Wolf-Rayet": "var(--effect-wolf-rayet)" };
const number = new Intl.NumberFormat(locale());
const twoDecimals = new Intl.NumberFormat(locale(), { maximumFractionDigits: 2 });
const formatTonnes = (value) => value == null ? "—" : number.format(value) + t(" т");
const compactTonnes = (mass) => mass >= 1e6 ? twoDecimals.format(mass / 1e6) + t("Мт")
  : mass >= 1e3 ? twoDecimals.format(mass / 1e3) + t("кт") : twoDecimals.format(mass) + t("т");
const massRangeLabel = ([min, max]) => t("Масса варьируется · ") + compactTonnes(min) + "–" + compactTonnes(max);
const compactIsk = new Intl.NumberFormat("en", { notation: "compact" });
const dateTime = new Intl.DateTimeFormat(locale(), { dateStyle: "short", timeStyle: "short" });
const fullTime = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" };
const eveTime = new Intl.DateTimeFormat(locale(), { ...fullTime, timeZone: "UTC" });
let serverClockOffset = 0;
const localTime = new Intl.DateTimeFormat(locale(), { ...fullTime, timeZoneName: "longOffset" });
const savedLayout = localStorage.getItem("holr.chainLayout");
function viewportSlider(id, storageKey, onInput) {
  const slider = $(id);
  const reset = $("reset-" + id);
  slider.value = localStorage.getItem(storageKey) || slider.defaultValue;
  function showValue() {
    const text = slider.value + "%";
    reset.textContent = text;
    slider.setAttribute("aria-valuetext", text);
  }
  showValue();
  slider.addEventListener("input", () => {
    showValue();
    onInput();
  });
  slider.addEventListener("change", () => localStorage.setItem(storageKey, slider.value));
  reset.addEventListener("click", () => {
    slider.value = slider.defaultValue;
    localStorage.removeItem(storageKey);
    showValue();
    onInput();
  });
  return slider;
}

const orbitSpacing = viewportSlider("orbit-spacing", "holr.orbitSpacing", adjustSpacing);
const rowSpacing = viewportSlider("row-spacing", "holr.rowSpacing", adjustSpacing);
const widthControl = viewportSlider("link-width", "holr.linkWidth", () => {
  linkWidth = widthControl.valueAsNumber / 100;
  queueDraw();
});
let linkWidth = widthControl.valueAsNumber / 100;
const state = {
  me: null, maps: [], invitations: [], mapId: null, map: null, role: "", tag: "", selection: null,
  generation: 0, loadingMap: false, feeds: new Map(), feedsPending: new Set(), feedsStale: new Set(), passage: null,
  routeLists: { common: {}, personal: {} },
  routeOrigin: null, routeTargets: [], routePreview: null, routePin: null,
  layout: null, graph: null, chain: null, chainIndex: null, isolatedRoots: new Map(), isolated: new Map(), pilotsBySystem: new Map(), weather: null, weatherPending: false,
  hiddenChains: new Set(), placement: [], detached: new Map(),
  kspace: new Map(), kspacePending: false,
  splitOrbits: localStorage.getItem("holr.orbits") === "separate",
  chainLayout: ["down", "up", "right", "left", "manual"].includes(savedLayout) ? savedLayout : "radial",
  statics: null, staticsPending: false, inspectorCollapsed: localStorage.getItem("holr.inspector") === "closed",
};
const canAdmin = () => state.role === "admin";
const canEditMap = () => Boolean(state.map) && (canAdmin() || state.role === "viewer");
const nodeById = (id) => state.map?.nodes.find((entry) => entry.id === id);
const canEditNode = node => Boolean(node && (canEditMap() || node.editable));
const canEditLink = link => Boolean(link && (canEditMap() || link.editable));
const canRemove = id => canEditMap() || nodeById(id)?.removable;
const hasEdits = () => canEditMap() || state.map?.nodes.some(node => node.editable);
const linkById = (id) => state.map?.links.find((entry) => entry.id === id);
const selectedNode = () => state.selection?.type === "node" ? nodeById(state.selection.id) : null;
const selectedLink = () => state.selection?.type === "link" ? linkById(state.selection.id) : null;
const selectedNodes = () => state.selection?.type === "nodes" ? state.selection.ids : null;
const mapUrl = (suffix = "") => "/api/maps/" + state.mapId + suffix;
const classLabel = (node) => securityName[node.class] || node.class;
const hasSecurityRating = (node) => node.class === "HS" || node.class === "LS" || node.class === "NS";
const systemDetail = (node) => hasSecurityRating(node) ? node.security.toFixed(1) : node.class;
const systemName = (id) => nodeById(id)?.name || String(id);
const countText = (value, forms) => {
  return number.format(value) + " " + forms[pluralIndex(value)];
};
const pilotStatuses = { online: t("В игре"), offline: t("Офлайн"), unknown: t("Нет свежих данных") };
const timeAgo = (ms, now = Date.now(), suffix = t(" назад")) => {
  const mins = Math.max(0, Math.floor((now - ms) / 60000));
  if (mins < 1) return t("только что");
  if (mins < 60) return mins + t(" мин") + suffix;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + t(" ч") + suffix;
  return dateTime.format(ms);
};

function pilotStatus(pilot) {
  if (pilot.status !== "ok" && pilot.status !== "demo") return "unknown";
  if (pilot.online === true) return "online";
  if (pilot.online === false) return "offline";
  return "unknown";
}

function indexPilots(pilots) {
  const systems = new Map();
  for (const pilot of pilots) {
    if (pilot.system_id == null) continue;
    if (!systems.has(pilot.system_id)) {
      systems.set(pilot.system_id, { online: [], offline: [], unknown: [] });
    }
    systems.get(pilot.system_id)[pilotStatus(pilot)].push(pilot);
  }
  return systems;
}

function onlineCount(systemId) {
  return state.pilotsBySystem.get(systemId)?.online.length || 0;
}

function pilotCounts(online, other, otherLabel) {
  const counts = elem("span", "list-pilot-counts");
  if (online) counts.append(elem("span", "pilot-online", String(online)));
  if (other) counts.append(elem("span", "", String(other)));
  counts.setAttribute("aria-label", [online && online + t(" в игре"),
    other && other + " " + otherLabel].filter(Boolean).join(", "));
  return counts;
}

function elem(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label, className, action) {
  const node = elem("button", className, label);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

let toastTimer;
function notify(message, action, undoId) {
  const toast = $("toast");
  toast.replaceChildren(document.createTextNode(message));
  if (action) {
    const undo = button(t("Отменить"), "button small", () => runAction(action, undo));
    if (undoId) undo.id = undoId;
    undo.title = "Ctrl+Z";
    toast.append(undo);
  }
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, action ? 10000 : 6500);
}

const pageBuild = document.querySelector('meta[name="holr-build"]').content;
function checkBuild(response) {
  const build = response.headers.get("x-holr-build");
  if (build && build !== pageBuild) $("update-notice").hidden = false;
}
$("reload-app").addEventListener("click", () => location.reload());
const releaseNotes = $("release-notes");
releaseNotes.setAttribute("aria-label", t("Что нового") + " · HOLR " + releaseNotes.textContent);
releaseNotes.addEventListener("click", () => {
  const list = elem("ul", "release-list");
  for (const note of [
    t("Кнопка «Закрыть дыру» в панели связи открывает план роллинга: кому и с какой массой прыгать, и хватит ли ваших кораблей без HIC."),
    t("Ёмкость дыр отличается от каталога до 10%. Если по журналу неясно, упала ли дыра в Half или Verge, HOLR спросит, а ваш ответ всегда важнее журнала."),
    t("Выделите несколько систем рамкой (Shift) и перенесите их в другую цепочку правой кнопкой мыши."),
    t("Если закрепить отрезанную систему, вся её ветка уходит из прежней цепочки в новую."),
    t("Сигнатуры можно отфильтровать по типу: например, показать только WH или только газ."),
    t("Под названием K-space системы без своего имени показан регион."),
    t("Вход больше не слетает каждые 14 дней: он продлевается, пока вы пользуетесь картой."),
    t("В окне «Персонажи» видно, на кого открыт профиль: этот персонаж отмечен как основной."),
    t("В темах «Графит», «Ирис», «Тайга», «Лёд» и «Песок» статусы систем, время и масса связей теперь хорошо различаются."),
    t("Новые киллы появляются на карте почти сразу, без задержки до часа."),
    t("В панели системы рядом со статиками показана их общая масса."),
    t("Хвосты букв в названиях систем больше не обрезаются."),
    t("В настройке темы, раздел «Фракции», можно включить заливку систем империй: картинку, как в Wanderer, или свой цвет."),
    t("Shattered-системы отмечены фиолетовым значком над карточкой."),
    t("Если в настройках карты включено удаление пустых веток, оно срабатывает и для истёкших дыр. Ветки с пилотами и отрезанные вручную остаются на карте."),
    t("Новые связи сразу получают статус Fresh. Прежние связи без статуса массы тоже стали Fresh."),
    t("Прыжок через дыру появляется на карте заметно быстрее, обычно за несколько секунд."),
    t("В настройках отображения карты нажмите «Настроить цвета», чтобы изменить любой цвет, фон и форму карточек. Темы можно экспортировать и импортировать."),
    t("Добавлена палитра Wanderer с цветами и фоном его карты."),
  ]) list.append(elem("li", "", note));
  openDialog(t("Что нового") + " · HOLR " + releaseNotes.textContent, { child: list });
});

async function api(path, options = {}) {
  const headers = {};
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.tag) headers["If-None-Match"] = options.tag;
  const response = await fetch(path, {
    method: options.method, headers, cache: "no-store", signal: options.signal,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  checkBuild(response);
  if (response.status === 304) return { unchanged: true };
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    const error = new Error(payload?.error ? t(payload.error) : t("Ошибка запроса (") + response.status + ")");
    error.status = response.status;
    throw error;
  }
  return {
    body: response.headers.get("content-type")?.includes("application/json") ? await response.json() : null,
    tag: response.headers.get("etag"), role: response.headers.get("x-map-role"),
    serverDate: response.headers.get("date"),
  };
}

function renderMapList() {
  const list = $("maps");
  const options = state.maps.map(map => [String(map.id), map.name]);
  if (state.mapId === null) options.unshift(["", state.invitations.length ? t("Приглашения") : t("Нет карт")]);
  for (const invite of state.invitations) options.push(["invite-" + invite.id, t("Приглашение · ") + invite.from]);
  if (list.length !== options.length || options.some(([id, name], i) =>
    list.options[i].value !== id || list.options[i].text !== name)) {
    list.replaceChildren(...options.map(([id, name]) => option(id, name)));
    if (options[0]?.[0] === "") list.options[0].disabled = true;
  }
  list.value = state.mapId ?? "";
  list.disabled = !state.maps.length && !state.invitations.length;
  list.title = list.selectedOptions[0]?.text || t("Выбрать карту");
  $("invite-count").hidden = !state.invitations.length;
  $("invite-count").textContent = state.invitations.length;
  $("invite-count").title = t("Приглашения в списке карт");
}

$("maps").addEventListener("change", ({ target }) => {
  const invite = state.invitations.find(item => "invite-" + item.id === target.value);
  if (invite) {
    target.value = state.mapId ?? "";
    openInvitation(invite);
  } else if (target.value) switchMap(Number(target.value));
});

function openInvitation(invite) {
  const box = openDialog(t("Приглашение от ") + invite.from);
  const pilot = state.me.characters.find(p => p.id === state.me.user.id);
  if (!pilot || pilot.status === "revoked") {
    box.append(elem("p", "dialog-note", t("Сначала повторно войдите через EVE этим персонажем.")));
    const login = elem("a", "button primary", t("Войти через EVE"));
    login.href = "/auth/eve";
    box.append(login);
    return;
  }
  const {form, finish} = dialogForm(box, t("Отслеживать всех и открыть"), async () => {
    await api("/api/maps/" + invite.id + "/tracked/" + pilot.id, { method: "PUT" });
    await loadMapList(invite.id);
  });
  form.append(elem("p", "dialog-note", t("Участники карты увидят статус, корабль и местоположение всех персонажей вашего профиля, включая тех, кого вы подключите позже. После выхода из игры останется видна последняя система.")));
  finish();
}

let listRequest = 0, requestedMap = null;
async function loadMapList(select) {
  const request = ++listRequest;
  if (select) requestedMap = select;
  const signal = AbortSignal.timeout(12000);
  const [maps, invites] = await Promise.all([api("/api/maps", { signal }), api("/api/invitations", { signal })]);
  if (request !== listRequest) return;
  state.maps = maps.body;
  state.invitations = invites.body;
  renderMapList();
  const next = state.maps.find(map => map.id === (requestedMap ?? state.mapId)) || state.maps[0];
  requestedMap = null;
  if (state.mapId !== (next?.id ?? null)) await switchMap(next?.id ?? null);
  else if (!next) render();
  else if (!state.loadingMap && (next.revision !== state.map?.revision || next.role !== state.role)) {
    await refresh();
  }
}

// Identify the sending tab, including when several clients share one account.
const rallyClient = crypto.getRandomValues(new Uint32Array(1))[0];
const rallyAlert = $("rally-alert");
const rallyTargets = $("rally-targets");
const rallyKey = (map, system) => "rally-" + map + "-" + system;
const rallyStorage = () => "holr.rallies." + state.me.user.id;
const activeRallies = new Map();
const hasRally = (system) => activeRallies.size > 0 && activeRallies.has(rallyKey(state.mapId, system));
let rallyTimer;
$("rally-close").addEventListener("click", () => rallyAlert.close());
rallyAlert.addEventListener("close", () => {
  if (!rallyAlert.open) rallyTargets.replaceChildren();
});

// Each tab owns its deadlines. Refreshing the map or dismissing the alert
// must not extend a ping, and expiry sends no request.
function scheduleRallyExpiry() {
  clearTimeout(rallyTimer);
  const now = Date.now();
  let next = Infinity;
  for (const [key, until] of activeRallies) {
    if (until > now) next = Math.min(next, until);
    else {
      activeRallies.delete(key);
      $(key)?.remove();
    }
  }
  if (!rallyTargets.childElementCount) rallyAlert.close();
  if (activeRallies.size) {
    sessionStorage.setItem(rallyStorage(), JSON.stringify([...activeRallies]));
    rallyTimer = setTimeout(scheduleRallyExpiry, next - now);
  } else sessionStorage.removeItem(rallyStorage());
  if (selectedNode()) renderInspector();
  queueDraw();
}

function showRally(ping, own = false) {
  const key = rallyKey(ping.map, ping.system);
  $(key)?.remove();
  if (ping.active) activeRallies.set(key, Date.now() + 120_000);
  else activeRallies.delete(key);
  scheduleRallyExpiry();
  if (!ping.active || own) return;
  const row = elem("div", "rally-target");
  row.id = key;
  const details = elem("div");
  details.append(elem("strong", "", ping.name),
    elem("p", "dialog-note", t("Карта") + " · " + ping.map_name),
    elem("p", "dialog-note", t("Пилот") + " · " + ping.actor));
  row.append(details, button(t("Показать на карте"), "button primary", () => {
    rallyAlert.close();
    runAction(() => goToRally(ping));
  }));
  rallyTargets.append(row);
  if (!rallyAlert.open) {
    clearPointer();
    rallyAlert.showModal();
  }
}

async function toggleRally(system) {
  const map = state.mapId;
  const active = !hasRally(system);
  await api(mapUrl("/nodes/" + system), { method: "PATCH", body: { rally: active, rally_client: rallyClient } });
  showRally({ map, system, active }, true);
}

async function goToRally({ map, system }) {
  if (state.mapId !== map) await switchMap(map);
  else if (!nodeById(system)) await refreshAfterEdit();
  if (state.mapId !== map || !nodeById(system) || !hasRally(system)) return notify(t("Пинг RALLY больше недоступен."));
  $("dialog").close();
  closeContextMenu();
  revealSystem(system);
}

let socket, retryTimer, snapshotRetry, failures = 0;
function connectLive() {
  clearTimeout(retryTimer);
  const old = socket;
  socket = null;
  old?.close();
  const url = new URL("/api/live", location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("client", rallyClient);
  if (state.mapId !== null) url.searchParams.set("map", state.mapId);
  const connection = socket = new WebSocket(url);
  const generation = state.generation;
  connection.onmessage = ({ data }) => {
    if (socket !== connection || generation !== state.generation) return;
    if (data.startsWith("{")) {
      const event = JSON.parse(data);
      if (event.type === "rally") showRally(event);
      else if (event.type === "kill") refreshKillFeed(event.system);
      return;
    }
    if (data === "ready") failures = 0;
    if (data === "reset") {
      switchMap(null).then(() => loadMapList()).catch(handleSyncError);
      return;
    }
    if (data === "list" || data === "ready") {
      loadMapList().catch(handleSyncError);
      refreshCharacters().catch(handleSyncError);
    }
    if (data === "map" || data === "ready") refresh().catch(handleSyncError);
  };
  connection.onclose = () => {
    if (socket !== connection) return;
    socket = null;
    retryTimer = setTimeout(connectLive, Math.min(30000, 750 * 2 ** Math.min(failures++, 6)) + Math.random() * 500);
    refresh().catch(handleSyncError);
  };
}

function handleSyncError(error) {
  if (error.status === 401) location.reload();
}

async function switchMap(id) {
  if ($("undo-hide-chain")) $("toast").hidden = true;
  view.flight = null;
  clearTimeout(snapshotRetry);
  const roster = $("dialog").querySelector(".account-characters");
  if (state.map && $("dialog").open && !roster) $("dialog").close();
  clearPointer();
  hoveredLink = hoveredCard = tooltipGraph = tooltipPoint = null;
  canvas.title = "";
  hidePilotPopup();
  state.generation++;
  state.loadingMap = false;
  state.refreshPending = false;
  state.mapId = id;
  state.map = null;
  if ($("dialog").open) roster?.dispatchEvent(new Event("map-update"));
  state.role = "";
  state.tag = "";
  state.selection = null;
  state.layout = null;
  state.chain = null;
  state.hiddenChains = new Set(chainSetting("hiddenChains"));
  state.placement = chainSetting("placement");
  state.chainIndex = null;
  state.chainSave = null;
  state.graph = null;
  view.motion = null;
  view.flight = null;
  view.scene = null;
  state.isolatedRoots.clear();
  state.isolated.clear();
  state.pilotsBySystem.clear();
  state.passage = null;
  closeContextMenu();
  for (const list of Object.values(state.routeLists)) list.request?.abort();
  state.routeLists = { common: {}, personal: {} };
  $("route-output").replaceChildren();
  $("personal-output").replaceChildren();
  state.routePin = null;
  hideRoutePreview();
  state.routeOrigin = null;
  if (id !== null) loadPersonalRoutes();
  renderMapList();
  render();
  connectLive();
  if (id === null) return;
  localStorage.setItem("holr.map", String(id));
  try {
    await refresh(true);
  } catch (error) {
    notify(error.message);
  }
}

function initialChain(map) {
  const saved = localStorage.getItem("holr.chain." + state.mapId);
  const pins = map.nodes.filter((node) => node.pinned && !state.hiddenChains.has(node.id));
  if (saved !== null && state.isolated.has(Number(saved))) return Number(saved);
  if (saved !== null) return pins.find((node) => node.id === Number(saved))?.id ?? null;
  if (pins.length < 2 || (pins.length < 5 && map.nodes.length < 15)) return null;
  const neighbors = new Map(pins.map((node) => [node.id, new Set()]));
  for (const { a, b, lifetime } of map.links) {
    if (lifetime === "closed") continue;
    neighbors.get(a)?.add(b);
    neighbors.get(b)?.add(a);
  }
  let best = null;
  for (const [id, exits] of neighbors) {
    if (exits.size > (neighbors.get(best)?.size ?? 0)) best = id;
  }
  return best;
}

const branchStorageKey = () => ["holr.branches", state.me.user.id, state.mapId, state.chain ?? "all"].join(".");

function branchDirections() {
  try {
    const saved = JSON.parse(localStorage.getItem(branchStorageKey()) || "[]");
    return new Map(saved.filter(([, d]) => Number.isFinite(d.offset) && Number.isFinite(d.order)
      && Math.abs(d.flipX) === 1 && Math.abs(d.flipY) === 1));
  } catch { return new Map(); }
}

function setBranchDirection(id, direction) {
  const p = state.layout?.points.get(id);
  if (!p?.depth || state.layout.tree) return;
  const directions = branchDirections();
  const key = branchKey(p.root, p.parent, id);
  if (direction) directions.set(key, { ...direction, order: Date.now() });
  else directions.delete(key);
  try {
    localStorage.setItem(branchStorageKey(), JSON.stringify([...directions]));
  } catch {
    notify(t("Не удалось сохранить направление ветви в браузере"));
    return;
  }
  const before = mapScene();
  // Keep the orbit under the cursor even when the new branch extends off screen.
  view.fitted = false;
  updateGraph(true);
  reflowGraph(before, p.root);
  queueDraw();
}

const manualStorageKey = () => ["holr.positions", state.me.user.id, state.mapId].join(".");

function hasMapLabel(node) {
  const intel = state.kspace.get(node.id);
  const times = state.feeds.get(node.id)?.times;
  return Boolean(systemLabel(node) || intel?.npc || intel?.nearby?.count || (times && recentKillCount(times, Date.now())));
}

function localLayout(move) {
  const key = manualStorageKey();
  let raw, saved;
  try {
    raw = localStorage.getItem(key);
    saved = new Map(JSON.parse(raw || "[]"));
  } catch {
    saved = new Map(state.layout?.positions);
  }
  const layout = manualLayout(state.map.nodes, state.map.links, state.chain, saved, move, hasMapLabel, state.placement, rowSpacing.valueAsNumber / 100);
  const value = JSON.stringify([...layout.positions]);
  if (value !== raw) {
    try {
      localStorage.setItem(key, value);
    } catch {
      notify(t("Не удалось сохранить расположение систем в браузере"));
    }
  }
  return layout;
}

const chainKey = name => ["holr", name, state.me.user.id, state.mapId].join(".");

function chainSetting(name) {
  try {
    const saved = JSON.parse(localStorage.getItem(chainKey(name)));
    if (Array.isArray(saved)) return saved;
  } catch {}
  return [];
}

function rememberPlacement(reset = false) {
  state.placement = placementLinks(state.map.nodes, state.map.links, reset ? [] : state.placement);
  try {
    const pairs = state.placement.map(({ id, a, b }) => ({ id, a, b }));
    localStorage.setItem(chainKey("placement"), JSON.stringify(pairs));
  } catch { notify(t("Не удалось сохранить расположение систем в браузере")); }
}

function updateGraph(rebuild, move) {
  const { nodes, links } = state.map;
  if (rebuild) {
    if (state.chainLayout === "manual") {
      state.layout = localLayout(move);
    } else if (state.chainLayout === "radial") {
      state.layout = radialLayout(nodes, state.placement, state.chain, state.splitOrbits, branchDirections(), orbitSpacing.valueAsNumber / 100);
    } else {
      state.layout = treeLayout(nodes, state.placement, state.chain, state.chainLayout, rowSpacing.valueAsNumber / 100);
    }
    const hidden = new Set(state.hiddenChains);
    hidden.delete(state.chain);
    if (!state.isolated.has(state.chain)) state.layout = hideChains(state.layout, nodes, links, hidden);
    view.motion = null;
    view.scene = null;
    hoveredLink = hoveredCard = null;
  }
  // Keep the full snapshot for routes, link editing and distances to other pins.
  state.graph = state.chain === null && !state.hiddenChains.size ? state.map : {
    nodes: nodes.filter((node) => state.layout.points.has(node.id)),
    links: links.filter((link) => state.layout.edges.has(link.id)),
  };
  if (rebuild) {
    const group = selectedNodes();
    if (group) {
      const remaining = state.graph.nodes.filter(node => group.has(node.id)).map(node => node.id);
      state.selection = selectionForNodes(remaining);
    } else if (state.selection && !state.layout.points.has(selectedNode()?.id)
      && !state.layout.edges.has(selectedLink()?.id)) state.selection = null;
  }
}

function openChain(id, selection = id === null ? state.selection : { type: "node", id }) {
  if (!state.map || (id !== null && !nodeById(id)?.pinned && !state.isolated.has(id))) return;
  clearPointer();
  closeContextMenu();
  localStorage.setItem("holr.chain." + state.mapId, String(id ?? "all"));
  const changed = state.chain !== id;
  state.chain = id;
  state.selection = selection;
  if (changed) updateGraph(true);
  render();
  fitView();
  loadSelectionData();
}

async function refresh(initial = false) {
  if (state.mapId === null) return;
  if (state.loadingMap) {
    state.refreshPending = true;
    return;
  }
  const generation = state.generation;
  clearTimeout(snapshotRetry);
  initial ||= !state.map;
  state.loadingMap = true;
  try {
    const result = await api(mapUrl(), { tag: state.tag, signal: AbortSignal.timeout(12000) });
    if (generation !== state.generation || result.unchanged) return;
    const previous = state.map;
    const previousRole = state.role;
    // HTTP dates have second precision. Only compensate for appreciable clock skew.
    const skew = Date.parse(result.serverDate) - Date.now();
    serverClockOffset = Math.abs(skew) > 2000 ? skew : 0;
    state.map = result.body;
    state.pilotsBySystem = indexPilots(state.map.pilots);
    state.tag = result.tag;
    state.role = result.role;
    const restricted = state.role === "guest" && previous && (previous.nodes.some(node => {
      const current = nodeById(node.id);
      return !current || (node.editable && !current.editable) || (node.removable && !current.removable);
    }) || previous.links.some(link => !linkById(link.id) || (link.editable && !linkById(link.id).editable)));
    if (restricted || (previousRole && previousRole !== state.role)) {
      clearPointer();
      clearRoutePin();
      hidePilotPopup();
      state.passage = null;
      signatureUndos = [];
      signatureUndo.remove();
      for (const node of previous.nodes) {
        if (!nodeById(node.id)) {
          const key = rallyKey(state.mapId,node.id);
          activeRallies.delete(key);
          $(key)?.remove();
        }
      }
      if (!rallyTargets.childElementCount) rallyAlert.close();
      closeContextMenu();
      if (!$("dialog").querySelector(".account-characters")) $("dialog").close();
    }
    if (previousRole !== state.role || !state.chainSave &&
      previous?.chain_order.join() !== state.map.chain_order.join()) state.chainIndex = null;
    const nodesChanged = !previous
      || previous.nodes.length !== state.map.nodes.length
      || previous.nodes.some((node, i) => node.id !== state.map.nodes[i].id || node.pinned !== state.map.nodes[i].pinned
        || node.origins.join() !== state.map.nodes[i].origins.join());
    const graphChanged = nodesChanged || previous.links.length !== state.map.links.length
      || previous.links.some((link, i) => {
        const next = state.map.links[i];
        return link.id !== next.id || link.a !== next.a || link.b !== next.b
          || (link.lifetime === "closed") !== (next.lifetime === "closed");
      });
    if (graphChanged || previous.nodes.some((node, i) => node.last_cut_at !== state.map.nodes[i].last_cut_at)) {
      state.isolatedRoots = isolatedRoots(state.map.nodes, state.map.links, hiddenCuts());
    }
    state.isolated = isolatedChains(state.isolatedRoots, state.map.pilots);
    if (graphChanged) rememberPlacement();
    if (initial) state.chain = initialChain(state.map);
    const lostChain = state.chain !== null && !nodeById(state.chain)?.pinned && !state.isolated.has(state.chain);
    if (lostChain) {
      const next = state.isolatedRoots.get(state.chain);
      state.chain = state.isolated.has(next) ? next : null;
      localStorage.setItem("holr.chain." + state.mapId, String(state.chain ?? "all"));
    }
    if ((graphChanged || lostChain) && pointer?.manual) clearPointer();
    const before = graphChanged && !initial && !lostChain ? mapScene() : null;
    if (graphChanged) state.chainIndex = null;
    updateGraph(graphChanged || lostChain);
    if (graphChanged) state.detached = detachedMembers(state.map.nodes, state.layout.adjacent);
    if (initial || !nodeById(state.routeOrigin)) state.routeOrigin = state.chain ?? state.map.nodes.find(n => n.pinned)?.id ?? state.map.nodes[0]?.id;
    render();
    if (initial || lostChain) fitView();
    else if (before) reflowGraph(before);
    if ($("dialog").open) {
      for (const panel of $("dialog-body").querySelectorAll("#map-settings, .access-list, .account-characters, .report, .system-settings, .deletions")) {
        panel.dispatchEvent(new CustomEvent("map-update", { detail: { previous, nodesChanged } }));
      }
    }
    if (!linkSettings.hidden) linkSettings.querySelector("form")?.dispatchEvent(new Event("map-update"));
    if (initial && canAdmin() && !state.map.chain_order.length && state.chainIndex) importLegacyOrder();
    loadSelectionData();
  } catch (error) {
    if (generation !== state.generation) return;
    if (error.status === 401) location.reload();
    else if (error.status === 404) {
      await switchMap(null);
      await loadMapList(null);
    } else {
      snapshotRetry = setTimeout(() => refresh().catch(handleSyncError), 3000);
    }
    throw error;
  } finally {
    if (generation === state.generation) {
      state.loadingMap = false;
      if (state.refreshPending) {
        state.refreshPending = false;
        refresh().catch(handleSyncError);
      }
    }
  }
}

function select(type, id) {
  if (state.selection?.type === type && state.selection.id === id) return;
  if (state.chain !== null && type === "node" && !state.layout.points.has(id)) {
    return openChain(nodeById(id)?.pinned ? id : null, { type, id });
  }
  if (state.chain !== null && type === "link" && !state.layout.edges.has(id)) {
    const link = linkById(id);
    const pin = [link?.a, link?.b].find((end) => nodeById(end)?.pinned);
    return openChain(pin ?? null, { type, id });
  }
  setSelection({ type, id });
}

function selectionForNodes(ids) {
  if (ids.length > 1) return { type: "nodes", ids: new Set(ids) };
  return ids.length ? { type: "node", id: ids[0] } : null;
}

function setSelection(selection) {
  view.flight = null;
  state.selection = selection;
  renderList();
  updateRoutes();
  renderInspector();
  loadSelectionData();
  queueDraw();
}


const compactHeader = matchMedia("(max-width: 590px)");
function placeServerStart() {
  const anchor = $(compactHeader.matches ? "map-settings-button" : "access-button");
  anchor.before($("tq-start"));
}
compactHeader.addEventListener("change", placeServerStart);
placeServerStart();

function renderServerStart(seconds) {
  const time = $("tq-start");
  time.hidden = !seconds;
  if (!seconds) return;
  const start = new Date(seconds * 1000);
  if (time.dateTime === start.toISOString()) return;
  time.dateTime = start.toISOString();
  time.replaceChildren(t("Старт TQ "), elem("b", "", time.dateTime.slice(11, 16) + " ET"));
  time.title = t("Запуск Tranquility · ") + eveTime.format(start) + " ET\n" + localTime.format(start) + t(" местное");
  time.setAttribute("aria-label", time.title);
}

function render() {
  const map = state.map;
  renderServerStart(map?.tranquility_started_at);
  renderCharacters();
  const chain = nodeById(state.chain);
  $("map-name").textContent = chain ? chain.label || chain.name : map?.name || "";
  $("map-actions").hidden = !map;
  const orbits = $("split-orbits");
  for (const button of $("chain-layout").querySelectorAll("[data-layout]")) {
    button.setAttribute("aria-pressed", String(button.dataset.layout === state.chainLayout));
  }
  orbits.hidden = state.chainLayout !== "radial" || state.chain !== null || !(state.layout?.groups.length > 1);
  $("orbit-spacing-control").hidden = state.chainLayout !== "radial";
  // In free layout only the chains arranged as a tree have rows to space.
  $("row-spacing-control").hidden = state.chainLayout === "radial"
    || (state.chainLayout === "manual" && ![...state.layout?.positions?.values() ?? []].some(p => p.tree));
  $("repack").hidden = state.chainLayout === "manual" || !state.placement.some(link => link.placementOnly);
  orbits.setAttribute("aria-pressed", String(state.splitOrbits));
  orbits.title = state.splitOrbits ? t("Вернуть компактную раскладку") : t("Разнести орбиты цепочек");
  $("access-button").hidden = !canAdmin();
  $("map-settings-button").hidden = !map || !canAdmin();
  $("deleted-systems").hidden = $("audit-button").hidden = $("activity-button").hidden = !canEditMap();
  $("new-system").hidden = !canEditMap();
  $("map-empty").hidden = Boolean(map?.nodes.length);
  $("empty-action").hidden = Boolean(map) && !canEditMap();
  $("empty-action").textContent = map ? t("Добавить систему") : t("Создать карту");
  $("map-empty").querySelector("h2").textContent = state.role === "guest" ? t("Нет доступных цепочек") : map ? t("Карта пуста") : t("Ваши карты EVE");
  $("map-empty-text").textContent = state.role === "guest" ? t("Попросите администратора открыть доступ к цепочке.") : map ? t("Добавьте первую систему цепочки.")
    : t("Создайте карту или попросите доступ для персонажа ") + state.me.user.name + t(" или его корпорации.");
  $("map-tools").hidden = !map?.nodes.length;
  if ($("map-tools").hidden) $("map-tools").querySelector(":popover-open")?.hidePopover();
  renderList();
  updateRoutes();
  loadWeather();
  loadKspace();
  loadStatics();
  renderInspector();
  renderRolling();
  queueDraw();
}

// One-time import for the first admin with an existing local list. An
// already configured map always wins, including during concurrent imports.
function importLegacyOrder() {
  const key = "holr.chainOrder." + state.me.user.id + "." + state.mapId;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (!Array.isArray(saved)) return;
    const order = new Set(saved.filter(id => state.chainIndex.order.has(id)));
    if (!order.size) return;
    for (const id of state.chainIndex.order.keys()) order.add(id);
    saveChainOrder([...order], key);
  } catch { /* Older local preferences are optional. */ }
}

async function saveChainOrder(systems, legacyKey) {
  if (!canAdmin()) return;
  const previous = state.chainSave?.systems ?? state.map.chain_order;
  const path = mapUrl("/chain-order");
  const pending = state.chainSave?.request ?? Promise.resolve();
  const request = pending.then(() => api(path, { method: "PUT", body: { previous, systems } }));
  state.chainSave = { request, systems };
  state.chainIndex = chainTracks(state.chainIndex.neighbors, systems);
  renderList();
  try {
    await request;
    if (legacyKey) localStorage.removeItem(legacyKey);
  } catch (error) {
    if (state.chainSave?.request === request) {
      state.chainIndex = null;
      state.tag = "";
      notify(error.message);
    }
  } finally {
    if (state.chainSave?.request === request) {
      state.chainSave = null;
      state.chainIndex = null;
      await refreshAfterEdit();
      if (state.map && !state.chainIndex) renderList();
    }
  }
}

function drawChainTracks(track, index, extensions) {
  track.style.setProperty("--lanes", index.lanes);
  const layer = track.querySelector(".chain-lines");
  const starts = new Map(), ends = new Map();
  // Give branches sharing a row distinct attachment points on its edge.
  const offset = (counts, row) => {
    const count = counts.get(row) || 0;
    counts.set(row, count + 1);
    return Math.min(10, 2 + count * 3) + "px";
  };
  const lines = [...index.lines].sort((a, b) => b.lane - a.lane).map(({ from, to, lane, hops, id, next }) => {
    const line = elem("i", "chain-line");
    line.style.setProperty("--row", from);
    line.style.setProperty("--span", to - from);
    line.style.setProperty("--lane", lane);
    line.style.setProperty("--start", offset(starts, from));
    line.style.setProperty("--end", offset(ends, to));
    line.style.setProperty("--start-extension", extensions.get(id));
    line.style.setProperty("--end-extension", extensions.get(next));
    line.classList.toggle("indirect", hops > 1);
    return { line, id, next };
  });
  layer.replaceChildren(...lines.map(entry => entry.line));
  return lines;
}

const sidebar = document.querySelector(".sidebar");
const sectionToggles = [...sidebar.querySelectorAll(".section-toggle")];
function setCollapsed(toggle, collapsed) {
  toggle.setAttribute("aria-expanded", String(!collapsed));
  const box = toggle.closest("section");
  box.classList.toggle("collapsed", collapsed);
  box.querySelector("#" + toggle.getAttribute("aria-controls")).hidden = collapsed;
}
for (const toggle of sectionToggles) {
  toggle.addEventListener("click", () => {
    hideRoutePreview();
    const collapsed = toggle.getAttribute("aria-expanded") === "true";
    setCollapsed(toggle, collapsed);
    if (!collapsed && toggle.getAttribute("aria-controls") === "system-list") renderList();
    storePersonalRoutes();
  });
}

let chainDrag = null;
function enableChainSorting(list, track, rows, preview) {
  const ids = [...rows.keys()];
  if (ids.length < 2) return;
  const moved = (from, to) => {
    const order = ids.slice();
    order.splice(to, 0, ...order.splice(from, 1));
    return order;
  };
  track.addEventListener("keydown", event => {
    if (chainDrag || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const from = ids.indexOf(Number(event.target.dataset.system));
    const to = from + (event.key === "ArrowUp" ? -1 : 1);
    if (from < 0 || to < 0 || to >= ids.length) return;
    saveChainOrder(moved(from, to));
    document.activeElement.scrollIntoView({ block: "nearest" });
  });
  track.addEventListener("pointerdown", event => {
    const row = event.target.closest("[data-system]");
    if (!row || event.button !== 0 || !event.isPrimary || chainDrag) return;
    if (event.pointerType === "touch" && !event.target.closest(".ordinal, .system-class")) return;
    const from = ids.indexOf(Number(row.dataset.system));
    const height = row.getBoundingClientRect().height;
    const origin = event.clientY + sidebar.scrollTop;
    let y = event.clientY, to = from, frame = 0, dragging = false;
    const position = () => {
      frame = 0;
      const bounds = sidebar.getBoundingClientRect();
      const trackBounds = list.getBoundingClientRect();
      const before = sidebar.scrollTop;
      if (y < bounds.top + 16 && trackBounds.top < bounds.top) sidebar.scrollTop -= 6;
      if (y > bounds.bottom - 16 && trackBounds.bottom > bounds.bottom) sidebar.scrollTop += 6;
      if (before !== sidebar.scrollTop) frame = requestAnimationFrame(position);
      const delta = y + sidebar.scrollTop - origin;
      const slot = Math.max(0, Math.min(ids.length - 1, from + Math.round(delta / height)));
      if (slot !== to) {
        to = slot;
        const order = moved(from, to);
        order.forEach((id, i) => { rows.get(id).parentElement.style.order = i; });
        preview(order, ids[from]);
      }
      row.style.translate = "0 " + Math.max(-height / 2, Math.min(height / 2, delta - (to - from) * height)) + "px";
    };
    const events = new AbortController();
    const options = { signal: events.signal };
    const finish = commit => {
      events.abort();
      cancelAnimationFrame(frame);
      chainDrag = null;
      if (row.hasPointerCapture(event.pointerId)) row.releasePointerCapture(event.pointerId);
      if (!dragging || !state.chainIndex) return;
      if (commit && from !== to) saveChainOrder(moved(from, to));
      else renderList();
    };
    chainDrag = { cancel: () => finish(false) };
    row.setPointerCapture(event.pointerId);
    row.addEventListener("pointermove", move => {
      if (move.pointerId !== event.pointerId) return;
      y = move.clientY;
      if (!dragging && Math.abs(y - event.clientY) < 5) return;
      dragging = true;
      row.classList.add("sorting");
      if (!frame) frame = requestAnimationFrame(position);
    }, options);
    row.addEventListener("pointerup", up => {
      if (up.pointerId !== event.pointerId) return;
      if (dragging) {
        y = up.clientY;
        cancelAnimationFrame(frame);
        position();
      }
      finish(true);
    }, options);
    row.addEventListener("lostpointercapture", chainDrag.cancel, options);
    row.addEventListener("pointercancel", chainDrag.cancel, options);
    window.addEventListener("blur", chainDrag.cancel, options);
    window.addEventListener("keydown", key => {
      if (key.key === "Escape") finish(false);
    }, options);
  });
}

const hiddenCutsKey = () => ["holr.hiddenCuts", state.me.user.id, state.mapId].join(".");

function hiddenCuts() {
  try {
    return new Map(JSON.parse(localStorage.getItem(hiddenCutsKey()) || "[]"));
  } catch { return new Map(); }
}

function setChainHidden(system, hidden) {
  const cuts = hiddenCuts();
  if (hidden) cuts.set(system.id, system.last_cut_at);
  else if (cuts.get(system.id) === system.last_cut_at) cuts.delete(system.id);
  try {
    if (cuts.size) localStorage.setItem(hiddenCutsKey(), JSON.stringify([...cuts]));
    else localStorage.removeItem(hiddenCutsKey());
  } catch {
    notify(t("Не удалось сохранить видимость цепочки в браузере"));
    return;
  }
  state.isolatedRoots = isolatedRoots(state.map.nodes, state.map.links, cuts);
  state.isolated = isolatedChains(state.isolatedRoots, state.map.pilots);
  if (hidden && state.chain === system.id) openChain(null);
  else renderList();
  if (hidden) {
    notify(t("Цепочка «") + (system.label || system.name) + t("» скрыта до следующего разрыва"),
      () => setChainHidden(system, false), "undo-hide-chain");
  } else $("toast").hidden = true;
}

function toggleChainVisibility(id) {
  const hidden = new Set(state.hiddenChains);
  if (hidden.has(id)) hidden.delete(id);
  else hidden.add(id);
  try {
    localStorage.setItem(chainKey("hiddenChains"), JSON.stringify([...hidden]));
  } catch {
    notify(t("Не удалось сохранить видимость цепочки в браузере"));
    return;
  }
  state.hiddenChains = hidden;
  if (hidden.has(id) && state.chain === id) return openChain(null, null);
  updateGraph(true);
  render();
  if (view.fitted) fitView();
}

function chainButton(system) {
  const active = state.chain === system.id;
  const row = button("", "list-button" + (active ? " active" : ""), () => openChain(system.id));
  row.setAttribute("aria-pressed", String(active));
  const badge = elem("span", "system-class", system.class);
  badge.style.color = systemClassInk[system.class] || "";
  const name = elem("span", "chain-name");
  name.append(elem("span", "truncate", system.label || system.name));
  const color = statusColors[system.status];
  if (color) {
    const dot = elem("span", "chain-status");
    dot.style.backgroundColor = color;
    dot.title = systemStatuses[system.status];
    dot.setAttribute("aria-hidden", "true");
    name.append(dot);
    row.setAttribute("aria-description", systemStatuses[system.status]);
  }
  row.append(badge, name);
  return row;
}

function renderIsolated() {
  const list = $("isolated-list");
  $("isolated-card").hidden = !state.isolated.size;
  const focused = document.activeElement?.dataset.isolated;
  const focusedHide = document.activeElement?.dataset.hideChain;
  list.replaceChildren();
  if (!state.isolated.size) return;
  const track = elem("div", "chain-track");
  track.style.setProperty("--lanes", 0);
  list.append(track);
  for (const [id, pilots] of state.isolated) {
    const system = nodeById(id);
    const row = chainButton(system);
    row.dataset.isolated = id;
    const online = pilots.filter(p => pilotStatus(p) === "online").length;
    const counts = pilotCounts(online, pilots.length - online, t("по последней позиции"));
    row.title = [system.name, ...system.origins.map(systemName)].join(" ← ") + t(" · Разрыв ") + dateTime.format(system.last_cut_at * 1000)
      + "\n" + pilots.map(p => p.name + " · " + systemName(p.system_id) + " · " + pilotStatuses[pilotStatus(p)]).join("\n");
    row.append(counts);
    const hide = button("×", "route-remove", () => setChainHidden(system, true));
    hide.dataset.hideChain = id;
    hide.title = t("Скрыть до следующего разрыва");
    hide.setAttribute("aria-label", t("Скрыть цепочку ") + system.name + t(" до следующего разрыва"));
    const item = elem("div", "isolated-row");
    item.append(row, hide);
    track.append(item);
    if (focused === String(id)) row.focus({ preventScroll: true });
    if (focusedHide === String(id)) hide.focus({ preventScroll: true });
  }
}

function renderList() {
  if (chainDrag) {
    if (state.chainIndex) return;
    chainDrag.cancel();
  }
  const systems = new Map(state.map?.nodes.filter(node => node.pinned).map(node => [node.id, node]));
  $("index-card").hidden = !state.map?.nodes.length;
  renderIsolated();
  $("all-chains").hidden = !systems.size && !state.isolated.size;
  $("all-chains").setAttribute("aria-pressed", String(state.chain === null));
  const list = $("system-list");
  const previous = list.querySelector(".active")?.dataset.system;
  const current = document.activeElement?.dataset.system;
  const scroll = sidebar.scrollTop;
  list.replaceChildren();
  if (!systems.size) {
    list.append(elem("p", "dialog-note", canAdmin() ? t("Закрепите систему в её меню.") : t("Закреплений пока нет.")));
    return;
  }
  if (!state.chainIndex) {
    const order = state.chainSave?.systems ?? state.map.chain_order;
    state.chainIndex = chainIndex(state.layout.adjacent, new Set(systems.keys()), order);
  }
  const index = state.chainIndex;
  const rows = new Map();
  const track = elem("div", "chain-track");
  const layer = elem("div", "chain-lines");
  layer.setAttribute("aria-hidden", "true");
  track.append(layer);
  list.append(track);
  const mine = new Map();
  for (const pilot of myCharacters()) {
    for (const root of nodeById(pilot.system_id)?.origins ?? []) {
      if (state.hiddenChains.has(root) && !mine.has(root)) mine.set(root, pilot);
    }
  }
  for (const id of index.order.keys()) {
    const system = systems.get(id);
    const row = chainButton(system);
    row.title = t("Открыть цепочку ") + system.name + (system.label ? " · " + system.label : "");
    if (state.role === "guest") row.title += " · " + (system.editable ? chainPermissions.edit : chainPermissions.view);
    if (canAdmin() && systems.size > 1) {
      row.title += t("\nПеретащите строку или нажмите Alt + ↑/↓");
      row.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
    }
    for (const [next, hops] of index.neighbors.get(id)) {
      const neighbor = systems.get(next);
      row.title += "\n" + (neighbor.label || neighbor.name) + " · " + countText(hops, [t("прыжок"), t("прыжка"), t("прыжков")]);
    }
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      openContextMenu({ type: "node", id: system.id }, event.clientX, event.clientY, row);
    });
    row.dataset.system = system.id;
    const ordinal = elem("span", "ordinal truncate", systemLabel(system));
    ordinal.style.color = statusColors[system.status] || "";
    row.prepend(ordinal);
    const detached = state.detached.get(id);
    if (detached) {
      const count = elem("span", "detached-count", String(detached.length));
      count.prepend(pathIcon("M10 6l2-2a5.6 5.6 0 0 1 8 8l-2 2 M14 18l-2 2a5.6 5.6 0 0 1-8-8l2-2 M3 3l18 18"));
      count.title = t("Оторванные системы") + " · " + detached.map(systemName).join(", ");
      row.querySelector(".chain-name").append(count);
    }
    const online = onlineCount(system.id);
    if (online) {
      const counts = pilotCounts(online);
      counts.addEventListener("pointerenter", () => {
        cancelPilotPopupHide();
        updatePilotPopup(system.id, counts);
      });
      counts.addEventListener("pointerleave", deferPilotPopupHide);
      row.append(counts);
    }
    const hidden = state.hiddenChains.has(id);
    const pilot = mine.get(id);
    const entry = elem("div", "chain-entry");
    entry.classList.toggle("concealed", hidden);
    entry.classList.toggle("occupied", Boolean(pilot));
    const eye = systemTool((hidden ? t("Показать цепочку ") : t("Скрыть цепочку ")) + system.name,
      "M2 12Q12 -3 22 12Q12 27 2 12Z M15 12A3 3 0 1 1 9 12A3 3 0 1 1 15 12" + (hidden ? " M3 3L21 21" : ""),
      () => toggleChainVisibility(id));
    if (pilot) {
      row.title += "\n" + pilot.name + " · " + systemName(pilot.system_id);
      row.addEventListener("click", () => focusSystem(pilot.system_id, true));
    }
    entry.append(row, eye);
    track.append(entry);
    rows.set(id, row);
    if (current === String(system.id)) row.focus({ preventScroll: true });
  }
  // Measure only connected rows once. Each arm ends just before its own tag or class.
  const extensions = new Map();
  for (const [id, row] of rows) {
    if (!index.neighbors.get(id).size) continue;
    const first = row.querySelector(".ordinal:not(:empty), .system-class");
    const inset = first.getBoundingClientRect().left - row.getBoundingClientRect().left;
    extensions.set(id, Math.max(0, inset - 4) + "px");
  }
  let lines = drawChainTracks(track, index, extensions);
  const highlight = id => {
    for (const entry of lines) {
      entry.line.classList.toggle("highlight", entry.id === id || entry.next === id);
    }
    for (const [next, row] of rows) row.classList.toggle("neighbor", index.neighbors.get(id)?.has(next) ?? false);
  };
  for (const [id, row] of rows) {
    row.addEventListener("mouseenter", () => highlight(id));
    row.addEventListener("focus", () => highlight(id));
  }
  track.addEventListener("mouseleave", () => highlight(state.chain));
  track.addEventListener("focusout", () => highlight(state.chain));
  if (canAdmin()) enableChainSorting(list, track, rows, (order, id) => {
    lines = drawChainTracks(track, chainTracks(index.neighbors, order), extensions);
    highlight(id);
  });
  highlight(state.chain);
  sidebar.scrollTop = scroll;
  if (state.chain !== null && previous !== String(state.chain)) {
    list.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

function option(value, label) {
  const result = elem("option", "", label);
  result.value = value;
  return result;
}

async function loadKspace() {
  if (state.kspacePending || !state.map || document.hidden) return;
  const now = Date.now();
  const ids = state.map.nodes.map(n => n.id).filter(id =>
    id >= 30000000 && id < 31000000 && !(state.kspace.get(id)?.refreshAt > now));
  if (!ids.length) return;
  state.kspacePending = true;
  try {
    for (let i = 0; i < ids.length; i += 256) {
      const batch = ids.slice(i, i + 256);
      const { body } = await api("/api/kspace", { method: "POST", body: batch });
      for (const id of batch) {
        const data = body[id];
        const nextHour = (data.ended + 3605) * 1000;
        const refreshAt = Math.max(now + 60000, Math.min(now + 300000, nextHour));
        state.kspace.set(id, { ...data, refreshAt });
      }
      queueDraw();
    }
  } catch {
    // Keep the last reading across temporary ESI errors, but never indefinitely.
    for (const id of ids) {
      const old = state.kspace.get(id);
      state.kspace.set(id, { ...(old?.ended * 1000 > now - 7200000 ? old : { faction: old?.faction, region: old?.region }), refreshAt: now + 60000 });
    }
    queueDraw();
  } finally {
    state.kspacePending = false;
    if (state.map?.nodes.some(n => n.id >= 30000000 && n.id < 31000000 && !state.kspace.has(n.id))) loadKspace();
  }
}

function kspaceLines(data) {
  const lines = [];
  if (data?.alliance !== undefined) lines.push(data.alliance ? t("Суверенитет · ") + data.alliance : t("Нет суверенитета альянса"));
  if (data?.ended) {
    const time = data.ended * 1000;
    const previous = data.previous == null ? "" : t(" · прошлый час ") + data.previous;
    lines.push(t("NPC за час · ") + data.npc + previous,
      t("До ") + new Date(time).toISOString().slice(11, 16) + " EVE · " + timeAgo(time));
    if (data.nearby?.count) lines.push(t("До 5 прыжков · ") + countText(data.nearby.count, [t("система"), t("системы"), t("систем")]) +
      t(" со 100+ NPC"), t("Максимум за час · ") + data.nearby.busiest + " NPC");
  }
  return lines;
}

async function loadWeather() {
  if (state.weather || state.weatherPending || !state.map?.nodes.some((node) => isWormhole(node))) return;
  state.weatherPending = true;
  try {
    state.weather = (await api("/api/wormhole-weather")).body;
    renderInspector();
    queueDraw();
  } catch { /* Retry on the next refresh. */ }
  finally { state.weatherPending = false; }
}

const isWormhole = (node) => node.id >= 31000000 && node.id < 32000000;
const systemWeather = (node) => state.weather?.[node.id];
const systemStatics = (node) => state.statics?.systems[node.id] || [];
const isShattered = (node) => Boolean(state.statics?.shattered.includes(node.id));

async function loadStatics() {
  if (state.statics || state.staticsPending || !state.map?.nodes.some((node) => isWormhole(node) || node.class === "POCH")) return;
  state.staticsPending = true;
  try {
    state.statics = (await api("/wormhole-statics.json")).body;
    renderInspector();
    queueDraw();
  } catch { /* Retry on the next refresh. */ }
  finally { state.staticsPending = false; }
}

async function searchSystems(query, signal) {
  const value = query.trim();
  if (!value) return [];
  return (await api("/api/systems?q=" + encodeURIComponent(value), { signal })).body;
}

function matchRank(query, ...values) {
  let rank = 3;
  for (const value of values) {
    if (!value) continue;
    const text = String(value).toLowerCase();
    if (text === query) return 0;
    if (text.startsWith(query)) rank = 1;
    else if (rank > 2 && text.includes(query)) rank = 2;
  }
  return rank;
}

function highlightMatch(element, text, query) {
  const index = query ? text.toLowerCase().indexOf(query) : -1;
  if (index < 0) element.textContent = text;
  else element.replaceChildren(text.slice(0, index), elem("mark", "", text.slice(index, index + query.length)),
    text.slice(index + query.length));
  return element;
}

function autocomplete(control, { local, remote, exclude, pilot = false, ship = false }) {
  const list = elem("div", "suggestions");
  list.id = "dialog-suggestions";
  list.hidden = true;
  list.setAttribute("role", "listbox");
  control.form.after(list);
  control.autocomplete = "off";
  control.spellcheck = false;
  control.setAttribute("role", "combobox");
  control.setAttribute("aria-autocomplete", "list");
  control.setAttribute("aria-controls", list.id);
  control.setAttribute("aria-expanded", "false");
  let items = [], active = -1, timer, listeners;

  function position() {
    const rect = control.getBoundingClientRect();
    const below = innerHeight - rect.bottom - 12, above = rect.top - 12;
    const up = below < 180 && above > below;
    Object.assign(list.style, {
      left: rect.left + "px", width: rect.width + "px",
      top: up ? "auto" : rect.bottom + 5 + "px",
      bottom: up ? innerHeight - rect.top + 5 + "px" : "auto",
      maxHeight: Math.min(256, up ? above : below) + "px",
    });
  }
  function hide() {
    clearTimeout(timer);
    listeners?.abort();
    list.hidden = true;
    control.setAttribute("aria-expanded", "false");
    control.removeAttribute("aria-activedescendant");
    active = -1;
  }
  function activate(index) {
    list.children[active]?.setAttribute("aria-selected", "false");
    active = index;
    const row = list.children[index];
    row.setAttribute("aria-selected", "true");
    control.setAttribute("aria-activedescendant", row.id);
    row.scrollIntoView({ block: "nearest" });
  }
  function pick(item) {
    control.value = item.name;
    hide();
    control.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function show(query, entries, hint) {
    const previous = items[active];
    const matches = [[], [], []];
    const seen = new Set();
    for (const item of entries) {
      if (item.id === exclude || seen.has(item.id)) continue;
      seen.add(item.id);
      const rank = matchRank(query, item.name, item.label, item.id);
      matches[rank]?.push(item);
    }
    items = matches.flat().slice(0, 20);
    list.replaceChildren(...items.map((item, index) => {
      const row = elem("div", "suggestion");
      row.id = list.id + "-" + index;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", "false");
      if (ship) row.append(pilotPopupIcon("hull", item.id));
      else if (pilot) row.append(pilotPopupIcon("portrait", item.id));
      else {
        const rating = elem("strong", "", securityName[item.class] ? item.security.toFixed(1) : item.class);
        rating.style.color = systemClassInk[item.class] || "";
        rating.title = classLabel(item);
        row.append(rating);
      }
      row.append(highlightMatch(elem("span", "truncate"), item.name, query));
      const detail = ship ? formatTonnes(item.mass_t) : pilot ? item.ship : item.label;
      if (detail) row.append(highlightMatch(elem("small", "truncate"), detail, query));
      if (query && String(item.id).includes(query) && !item.name.toLowerCase().includes(query)) {
        row.append(highlightMatch(elem("small"), String(item.id), query));
      }
      row.addEventListener("mousedown", event => event.preventDefault());
      row.addEventListener("click", () => pick(item));
      return row;
    }));
    if (!items.length) list.append(elem("div", "suggestion-hint", hint || t("Нет совпадений")));
    active = -1;
    control.removeAttribute("aria-activedescendant");
    list.hidden = false;
    control.setAttribute("aria-expanded", "true");
    position();
    const next = previous ? items.findIndex(item => item.id === previous.id) : -1;
    if (next >= 0) activate(next);
  }
  function update() {
    hide();
    const query = control.value.trim().toLowerCase();
    if (!query) return;
    listeners = new AbortController();
    const { signal } = listeners;
    window.addEventListener("resize", position, { signal });
    $("dialog").addEventListener("scroll", position, { signal });
    $("dialog").addEventListener("close", hide, { signal });
    const entries = local();
    list.scrollTop = 0;
    show(query, entries, remote ? t("Поиск…") : "");
    if (!remote) return;
    timer = setTimeout(async () => {
      try {
        const more = await remote(query, signal);
        if (!signal.aborted && control.isConnected) show(query, [...entries, ...more]);
      } catch {
        if (!signal.aborted && control.isConnected) show(query, entries, t("Поиск систем недоступен"));
      }
    }, 150);
  }
  control.addEventListener("input", update);
  control.addEventListener("click", () => { if (list.hidden) update(); });
  control.addEventListener("blur", hide);
  control.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (list.hidden) update();
      if (list.hidden || !items.length) return;
      activate(event.key === "ArrowDown" ? (active + 1) % items.length : active <= 0 ? items.length - 1 : active - 1);
    } else if (event.key === "Escape" && !list.hidden) {
      event.preventDefault();
      hide();
    } else if (event.key === "Enter" && (active >= 0 || (ship && !list.hidden && items.length === 1))) {
      event.preventDefault();
      pick(items[Math.max(0, active)]);
    } else if (event.key === "Enter") hide();
  });
}

function systemSuggestions(control, exclude) {
  autocomplete(control, { local: () => state.map.nodes, remote: searchSystems, exclude });
}

async function resolveSystem(value, local = []) {
  const query = value.trim().toLowerCase();
  const exact = (entry) => entry.name.toLowerCase() === query || String(entry.id) === query;
  const match = local.find(exact) ?? (await searchSystems(query)).find(exact);
  if (!match) throw new Error(t("Выберите систему из подсказок или введите её полное название."));
  return match;
}

const jitaId = 30000142;
const tradeHubs = new Set([jitaId, 30002187, 30002659, 30002053, 30002510]);

const personalRoutesKey = () => "holr.routes." + state.me.user.id + "." + state.mapId;

const routeSettings = $("route-settings");
const avoidWormholes = $("avoid-wormholes");
const includeThera = $("include-thera");
function placeRouteSettings() {
  if (!routeSettings.matches(":popover-open")) return;
  const rect = $("route-settings-button").getBoundingClientRect();
  placeContextMenu(routeSettings, rect.left, rect.bottom + 5);
}
routeSettings.addEventListener("toggle", placeRouteSettings);
window.addEventListener("resize", placeRouteSettings);
routeSettings.addEventListener("change", () => {
  storePersonalRoutes();
  updateRoutes();
});

function loadPersonalRoutes() {
  const legacy = "holr.targets." + state.mapId;
  state.routeTargets = [];
  avoidWormholes.checked = false;
  includeThera.checked = true;
  sidebar.scrollTop = 0;
  for (const toggle of sectionToggles) setCollapsed(toggle, false);
  $("route-category").value = "custom";
  $("route-band").value = "all";
  try {
    const saved = JSON.parse(localStorage.getItem(personalRoutesKey()));
    avoidWormholes.checked = saved?.avoidWormholes === true;
    includeThera.checked = saved?.includeThera !== false;
    if (Array.isArray(saved?.collapsed)) {
      const collapsed = new Set(saved.collapsed);
      if (collapsed.has("common-body") && collapsed.has("personal-body")) collapsed.add("routes-body");
      for (const toggle of sectionToggles) setCollapsed(toggle, collapsed.has(toggle.getAttribute("aria-controls")));
    }
    const targets = saved?.targets ?? JSON.parse(localStorage.getItem(legacy) || "[]");
    state.routeTargets = [...new Set(targets.filter(id => Number.isSafeInteger(id) && id > 0))].slice(0, 24);
    $("route-category").value = saved?.category || "custom";
    $("route-band").value = saved?.band || "all";
    if (!$("route-category").value) $("route-category").value = "custom";
    if (!$("route-band").value) $("route-band").value = "all";
    if (!saved && state.routeTargets.length) {
      storePersonalRoutes();
      localStorage.removeItem(legacy);
    }
  } catch { /* An unreadable preference must not block opening the map. */ }
}

function storePersonalRoutes() {
  localStorage.setItem(personalRoutesKey(), JSON.stringify({
    targets: state.routeTargets,
    avoidWormholes: avoidWormholes.checked, includeThera: includeThera.checked,
    collapsed: sectionToggles.filter(toggle => toggle.getAttribute("aria-expanded") === "false")
      .map(toggle => toggle.getAttribute("aria-controls")),
    category: $("route-category").value, band: $("route-band").value,
  }));
}

function routePriority({ destination: { id } }) {
  return id === jitaId ? 0 : tradeHubs.has(id) ? 1 : 2;
}

const routeCells = new WeakMap();
let routeHoles = new Map(), routeHover = null, travel = null;

const shipById = new Map(ships.map(ship => [ship.id, ship]));
const travelKey = () => "holr.routeShip." + state.me.user.id;

function updateTravel() {
  let choice;
  try { choice = JSON.parse(localStorage.getItem(travelKey())); } catch {}
  const selected = choice?.auto === false && shipById.get(choice.id);
  const pilot = selected ? null : routePilot(state.me, myCharacters(), choice?.pilotId);
  const type = selected?.id || pilot?.ship_type_id;
  const hull = shipById.get(type);
  const name = selected?.name || pilot?.ship || hull?.name || (type ? t("Тип #") + type : "");
  const last = !selected && type && pilotStatus(pilot) !== "online" ? t("Последний корабль") : "";
  const configured = shipSettings(state.me.ships, pilot);
  const manual = type && choice?.id === type && (!choice.pilotId || choice.pilotId === pilot?.id)
    && shipValues(choice.speed, choice.mass_t);
  const values = configured || (manual && { ...manual,
    ...(choice.align && choice.velocity && { align: choice.align, velocity: choice.velocity }) });
  const key = JSON.stringify([type, pilot?.id, pilot?.ship_item_id, name, last, values]);
  if (travel?.key === key && Date.now() < travel.retry) return;
  const current = travel = { type, name, pilot, last, hull, values, retry: Infinity, key };
  refreshTravel();
  if (!type || selected || (configured && hull)) return;
  api("/api/ships/" + type + "/travel").then(({ body }) => {
    if (travel !== current) return;
    current.hull = { ...body, id: type, name };
    refreshTravel();
  }).catch(() => { current.retry = Date.now() + 120000; });
}

function travelShip() {
  return travel?.hull && { ...travel.hull, ...travel.values };
}

function travelLabel() {
  const ship = travelShip();
  return [travel.pilot?.name, travel.last, travel.name, ship && number.format(ship.speed) + t(" AU/с"),
    ship && formatTonnes(ship.mass_t), ship && number.format(+ship.align.toFixed(2)) + t(" с до варпа")]
    .filter(Boolean).join(" · ");
}

function refreshTravel() {
  const control = $("travel-ship");
  control.replaceChildren(pilotPopupIcon("hull", travel.type));
  control.title = [travelLabel(), t("Выбрать корабль")].filter(Boolean).join("\n");
  control.setAttribute("aria-label", control.title);
  refreshRouteDetails();
}

$("travel-ship").addEventListener("click", shipDialog);

function shipDialog() {
  const box = openDialog(t("Корабль для маршрута"));
  let hull = travel.hull, pilot = travel.pilot;
  const reset = button(t("По корпусу"), "button quiet", () => selectHull(hull, null));
  const { form, finish } = dialogForm(box, t("Применить"), () => {
    if (!hull) throw new Error(t("Выберите корабль из списка."));
    const values = travelInputs(speed, mass, align, velocity);
    const current = state.me.characters.find(p => p.id === pilot?.id);
    if (pilot && follow.checked && (hull.id !== current?.ship_type_id || pilot.ship_item_id !== current?.ship_item_id)) {
      throw new Error(t("Корабль чара изменился. Выберите его заново."));
    }
    localStorage.setItem(travelKey(), JSON.stringify(pilot && follow.checked
      ? { auto: true, pilotId: pilot.id } : { id: hull.id, auto: false, ...values }));
    travel = null;
    updateTravel();
  }, reset);
  const picker = elem("div", "ship-picker");
  const caption = elem("span", "truncate");
  const name = field(picker, "", input("", { placeholder: t("Название корабля"), required: true }));
  name.before(caption);
  const main = elem("button", "button quiet", t("Корабль чара"));
  main.type = "button";
  const menu = elem("div", "context-menu roster-menu ship-pilots");
  menu.popover = "auto";
  menu.setAttribute("role", "group");
  menu.setAttribute("aria-label", t("Персонажи"));
  main.popoverTargetElement = menu;
  menu.addEventListener("beforetoggle", event => {
    if (event.newState !== "open") return;
    menu.replaceChildren(...myCharacters().map(character => {
      const id = character.ship_type_id;
      const next = (travel.type === id && travel.hull) || shipById.get(id);
      const row = button("", "context-item", () => {
        menu.hidePopover();
        selectHull(next, character);
        main.focus();
      });
      row.disabled = !next;
      row.ariaPressed = String(character.id === pilot?.id);
      row.title = character.name + " · " + characterDetail(character);
      const avatar = pilotPopupIcon("portrait", character.id);
      const status = elem("span", "status");
      status.setAttribute("aria-label", pilotStatuses[pilotStatus(character)]);
      avatar.append(status);
      row.dataset.status = pilotStatus(character);
      row.append(avatar, elem("span", "context-label truncate", character.name));
      if (id) row.append(elem("small", "truncate", next?.name || character.ship));
      return row;
    }));
  });
  menu.addEventListener("toggle", () => {
    if (!menu.matches(":popover-open")) return;
    const rect = main.getBoundingClientRect();
    const below = innerHeight - rect.bottom;
    const up = below < 180 && rect.top > below;
    menu.style.maxHeight = Math.min(290, (up ? rect.top : below) - 12) + "px";
    placeContextMenu(menu, rect.right - menu.offsetWidth, up ? rect.top - menu.offsetHeight - 4 : rect.bottom + 4);
    menu.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
  });
  picker.append(main, menu);
  form.append(picker);
  const follow = input("", { type: "checkbox" });
  const followRow = elem("label", "tracking-toggle");
  followRow.append(follow, t("Следовать за сменой корабля"));
  follow.addEventListener("change", () => {
    if (follow.checked) selectHull(hull, pilot);
  });
  const saved = elem("select");
  saved.setAttribute("aria-label", t("Настроенные корабли"));
  saved.append(option("", t("Настроенные корабли")));
  const entries = (state.me.ships || []).filter(s => shipById.has(s.id));
  for (const [i, s] of entries.entries()) {
    const owner = state.me.characters.find(c => c.id === s.pilot);
    saved.append(option(String(i), [owner?.name, shipById.get(s.id).name, "#" + s.item, formatTonnes(s.mass_t)].join(" · ")));
  }
  saved.hidden = !entries.length;
  saved.addEventListener("change", () => {
    const s = entries[saved.value];
    if (s) selectHull(shipById.get(s.id), null, s);
    saved.value = "";
  });
  form.append(followRow, saved);
  const fields = elem("div", "dialog-grid");
  const speed = field(fields, t("Варп, AU/с"), input("", { inputMode: "decimal", required: true }));
  const mass = field(fields, t("Масса, т"), input("", { inputMode: "decimal", required: true }));
  const align = field(fields, t("Выход в варп, с"), input("", { inputMode: "decimal", required: true }));
  const velocity = field(fields, t("Скорость, м/с"), input("", { inputMode: "decimal", required: true }));
  fields.addEventListener("input", () => { follow.checked = false; });
  form.append(fields);
  finish();

  function selectHull(next, character, values = shipSettings(state.me.ships, character) || next) {
    hull = next;
    pilot = character;
    followRow.hidden = !pilot;
    follow.checked = Boolean(pilot);
    caption.textContent = pilot ? t("Корпус · ") + pilot.name : t("Корпус");
    caption.title = caption.textContent;
    if (next) name.value = next.name;
    speed.value = values ? inputNumber(values.speed) : "";
    mass.value = values ? inputNumber(values.mass_t) : "";
    align.value = values ? inputNumber(values.align) : "";
    velocity.value = values ? inputNumber(values.velocity) : "";
    align.disabled = velocity.disabled = speed.disabled = mass.disabled = reset.disabled = !next;
    main.disabled = !state.me.characters.length;
    reset.title = next ? number.format(next.speed) + t(" AU/с · ") + formatTonnes(next.mass_t) : "";
  }
  selectHull(hull, pilot, travelShip());
  autocomplete(name, { local: () => ships, ship: true });
  function resolve() {
    const query = name.value.trim().toLowerCase();
    const found = ships.find(s => s.name.toLowerCase() === query || String(s.id) === query);
    if (found?.id !== hull?.id) selectHull(found, null);
  }
  name.addEventListener("input", resolve);
  name.addEventListener("change", resolve);
  name.focus();
  name.select();
}

function updateRoutes() {
  const origin = selectedNode() || nodeById(state.routeOrigin);
  $("route-card").hidden = !origin;
  $("new-common").hidden = !canAdmin();
  if (state.routeOrigin !== origin?.id) state.routePin = null;
  if (!origin) {
    for (const list of Object.values(state.routeLists)) {
      list.request?.abort();
      list.key = "";
    }
    hideRoutePreview();
    return;
  }
  state.routeOrigin = origin.id;
  routeHoles = indexHoles(state.map.links);
  updateTravel();
  $("route-origin").textContent = t("Из ") + (origin.label || origin.name);
  $("route-origin").title = origin.name;
  const graph = JSON.stringify([state.mapId, origin.id,
    state.map.nodes.filter(node => node.pinned || node.label).map(node => [node.id, node.label, node.pinned]),
    state.map.links.filter(link => link.kind !== "gate" && link.lifetime !== "closed")
      .map(link => [link.a, link.b])]);
  $("route-settings-button").classList.toggle("filtered", avoidWormholes.checked || !includeThera.checked);
  const query = new URLSearchParams({ from: origin.id,
    avoid_wormholes: avoidWormholes.checked, include_thera: includeThera.checked });
  updateRouteList("common", graph + JSON.stringify([state.map.common_routes, canAdmin()]), query.toString());
  const category = $("route-category").value;
  const addTarget = $("new-destination");
  addTarget.disabled = category !== "custom";
  addTarget.title = addTarget.disabled ? t("Чтобы добавить систему, выберите «Свои»") : t("Добавить свою систему");
  query.set("category", category);
  $("route-band").hidden = !["blueloot", "redloot"].includes(category);
  if (!$("route-band").hidden) query.set("band", $("route-band").value);
  if (category === "custom") query.set("targets", state.routeTargets.join(","));
  updateRouteList("personal", graph, query.toString());
  refreshRouteDetails();
  highlightRoute(state.routePreview?.path);
}

async function updateRouteList(scope, graph, query) {
  const personal = scope === "personal";
  const list = state.routeLists[scope];
  const output = $(personal ? "personal-output" : "route-output");
  const key = graph + query;
  const refreshing = list.key === key;
  if (refreshing && Date.now() < list.refreshAt) return;
  list.refreshAt = Date.now() + (includeThera.checked ? 60000 : 120000);
  list.key = key;
  list.request?.abort();
  const request = new AbortController();
  list.request = request;
  const custom = personal && $("route-category").value === "custom";
  const empty = custom && !state.routeTargets.length;
  const detachPin = () => {
    if (menuAnchor && output.contains(menuAnchor)) closeContextMenu();
    const pin = state.routePin;
    if (pin?.scope === scope) state.routePin = { id: pin.id, mode: pin.mode, scope };
    hideRoutePreview();
  };
  if (!refreshing || empty) {
    list.status = null;
    detachPin();
    // Keep the shared scrollbar stable while a new set of routes is calculated.
    output.style.minHeight = empty ? "" : output.offsetHeight + "px";
    output.replaceChildren();
    if (empty) {
      if (state.routePin?.scope === scope) clearRoutePin();
      return;
    }
    output.append(elem("span", "source", t("Считаем маршруты…")));
  }
  try {
    const routes = (await api(mapUrl("/routes?") + query, { signal: request.signal })).body;
    if (request.signal.aborted) return;
    const status = JSON.stringify(routes);
    if (refreshing && list.status === status) return;
    list.status = status;
    detachPin();
    routes.sort((a, b) => (personal ? 0 : routePriority(a) - routePriority(b))
      || (a.path?.length ?? Number.MAX_SAFE_INTEGER) - (b.path?.length ?? Number.MAX_SAFE_INTEGER));
    output.replaceChildren(...routes.map(route => renderRoute(route, scope, custom)));
    if (personal && !routes.length) output.append(elem("span", "source", t("Нет доступных маршрутов")));
    if (state.routePin?.scope === scope && !state.routePin.path) clearRoutePin();
    if (state.routePin?.scope === scope) showRoutePreview(state.routePin.cell);
  } catch (error) {
    if (request.signal.aborted) return;
    list.status = null;
    if (state.routePin?.scope === scope) clearRoutePin();
    hideRoutePreview();
    output.replaceChildren(elem("span", "form-error", error.message),
      button(t("Повторить"), "button small", () => { list.key = ""; updateRoutes(); }));
  } finally {
    if (!request.signal.aborted) output.style.minHeight = "";
  }
}

function hideRoutePreview() {
  if (state.routePin?.cell) return;
  routeHover = null;
  routeTimeTip.hidden = true;
  $("route-preview").hidden = true;
  highlightRoute(null);
}

function highlightRoute(path) {
  if (state.routePreview?.path === path && (!path || state.routePreview.layout === state.layout)) return;
  if (!path) {
    state.routePreview = null;
    queueDraw();
    return;
  }
  // Only highlight consecutive mapped jumps. Gate routes can continue far
  // beyond the chain, and may enter another chain later.
  const edges = new Set();
  const nodes = new Set();
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1].id, b = path[i].id;
    if (!state.layout.points.has(a) || !state.layout.points.has(b) || !state.layout.adjacent.get(a).includes(b)) break;
    const links = linksBetween(a, b).filter(link => (link.kind === "gate") === path[i].via_gate);
    if (!links.length) break;
    for (const link of links) edges.add(link.id);
    nodes.add(a).add(b);
  }
  state.routePreview = { edges, nodes, path, layout: state.layout };
  queueDraw();
}

const lowMassText = { critical: t("Масса <10%"), reduced: t("Масса <50%") };

function routeInfo(path, lawless) {
  const ship = travelShip();
  const warnings = routeWarnings(path, routeHoles, lawless, ship?.mass_t, linkNow());
  const eta = warnings.blocked.size ? null : travelTime(path, ship);
  const labels = [];
  for (const i of warnings.blocked) labels.push(t("Нет прохода в ") + path[i].name);
  for (const i of warnings.uncertain) labels.push(t("Уточните лимит в ") + path[i].name);
  for (const [key, count] of Object.entries({ ...warnings.mass, ...warnings.time })) {
    if (count) labels.push((lowMassText[key] || lifetimes[key]) + (count > 1 ? " ×" + count : ""));
  }
  if (warnings.corrupted) labels.push("Corruption 5 ×" + warnings.corrupted);
  return { warnings, eta, labels };
}

const routeTimeTip = elem("div", "map-pilot-popup inspector-info");
routeTimeTip.hidden = true;
routeTimeTip.id = "route-time-tip";
routeTimeTip.setAttribute("role", "tooltip");
const routeClocks = elem("div", "signature-times");
const localArrival = elem("time");
const eveArrival = elem("time");
const localMinutes = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit" });
routeClocks.append(elem("span", "", t("Местное")), localArrival, elem("span", "", "ET (UTC)"), eveArrival);
routeTimeTip.append(routeClocks);
document.body.append(routeTimeTip);

function routeElapsed(seconds) {
  const badge = elem("time", "route-elapsed", routeDuration(seconds));
  badge.dateTime = "PT" + seconds + "S";
  badge.addEventListener("pointerenter", () => {
    routeTimeTip.dataset.seconds = seconds;
    routeTimeTip.hidden = false;
    updateArrivalTimes();
    badge.setAttribute("aria-describedby", routeTimeTip.id);
    positionPilotPopup(badge, routeTimeTip);
  });
  badge.addEventListener("pointerleave", () => {
    badge.removeAttribute("aria-describedby");
    routeTimeTip.hidden = true;
  });
  return badge;
}

function updateArrivalTimes() {
  const now = Date.now() + serverClockOffset;
  if (!routeTimeTip.hidden) {
    const seconds = Number(routeTimeTip.dataset.seconds);
    localArrival.textContent = localMinutes.format(now + seconds * 1000);
    eveArrival.textContent = routeArrival(now, seconds);
  }
}

setInterval(() => {
  if (!document.hidden && !routeTimeTip.hidden) updateArrivalTimes();
}, 1000);

function updateRouteCell(cell, data) {
  Object.assign(data, routeInfo(data.path, data.lawless));
  const { warnings, labels, label } = data;
  cell.classList.toggle("warning", warnings.steps.size > 0 || warnings.corrupted > 0);
  cell.classList.toggle("blocked", warnings.blocked.size > 0);
  cell.classList.toggle("critical", warnings.critical);
  cell.setAttribute("aria-label", [label, ...labels, data.eta && t("В пути ") + routeDuration(data.eta.seconds)].filter(Boolean).join(" · "));
}

function refreshRouteDetails() {
  for (const cell of sidebar.querySelectorAll("button.route-jumps")) {
    updateRouteCell(cell, routeCells.get(cell));
  }
  if (routeHover?.isConnected) showRoutePreview(routeHover);
}

function appendRouteWarnings(step, warnings) {
  for (const { link, low, soon, parallel, blocked, uncertain, limit } of warnings || []) {
    const line = elem("div", "route-warning");
    const id = link.signature || (link.code !== "?" && link.code);
    if (parallel || id) line.append((parallel ? t("Вариант ") : "") + (id || "#" + link.id) + " · ");
    if (blocked || uncertain) {
      const text = blocked ? t("⦸ Лимит ") + formatTonnes(limit) : t("L · 375–410 кт, уточните тип");
      line.append(elem("span", blocked ? "route-limit" : "route-unverified", text));
      if (low || soon) line.append(" · ");
    }
    if (low) {
      const mass = elem("span", "", lowMassText[link.mass_state]);
      mass.style.color = massChoiceInk[link.mass_state];
      line.append(mass);
    }
    if (low && soon) line.append(" · ");
    if (soon) {
      const time = elem("span", "", lifetimes[link.lifetime]);
      time.style.color = timeChoiceInk[link.lifetime];
      line.append(time);
    }
    step.append(line);
  }
}

function corruptionIcon() {
  const icon = elem("span", "route-corruption");
  icon.title = "Corruption 5 · Lawless";
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", icon.title);
  icon.append(pathIcon("M12 2C6 2 2 6 2 11Q2 16 6.5 17L7 21H10V18H11V21H13V18H14V21H17L17.5 17Q22 16 22 11C22 6 18 2 12 2Z M5 9L10.5 11Q10.5 15 7 14Q4 13 5 9Z M19 9L13.5 11Q13.5 15 17 14Q20 13 19 9Z M12 13L10.5 16H13.5Z"));
  return icon;
}

function showRoutePreview(cell) {
  const popup = $("route-preview");
  const scroll = cell === routeHover ? popup.scrollTop : 0;
  routeTimeTip.hidden = true;
  routeHover = cell;
  const { mode, path, lawless, warnings, eta, entrances, theraUnavailable } = routeCells.get(cell);
  highlightRoute(path);
  const jumps = countText(path.length - 1, [t("прыжок"), t("прыжка"), t("прыжков")]);
  const header = elem("div", "route-summary");
  const meta = elem("div", "route-meta");
  meta.append(elem("strong", "", mode + " · " + jumps));
  header.append(meta);
  const ship = travelShip();
  if (ship) {
    const stats = button("", "route-ship", shipDialog);
    stats.title = travelLabel() + t("\nВыбрать корабль");
    stats.setAttribute("aria-label", t("Выбрать корабль · ") + travelLabel());
    stats.addEventListener("mousedown", event => event.preventDefault());
    if (travel.type) stats.append(pilotPopupIcon("hull", travel.type));
    stats.append(number.format(ship.speed) + t(" AU/с"));
    if (ship.mass_t) stats.append(" · " + formatTonnes(ship.mass_t));
    header.append(stats);
  }
  const counts = new Map();
  const steps = elem("ol", "route-steps");
  const arrivals = new Map(eta?.legs.map(leg => [leg.end, leg.arrival]));
  for (const [i, system] of path.entries()) {
    const affected = lawless?.includes(system.id);
    const group = affected ? "Lawless" : securityName[system.class] ? system.class : "WH";
    if (i) counts.set(group, (counts.get(group) || 0) + 1);
    const alias = nodeById(system.id)?.label;
    const item = elem("li", "route-item");
    item.title = t("ПКМ — задать назначение в EVE");
    item.addEventListener("contextmenu", event => openRouteWaypoints(cell, system, event));
    const step = elem("div", "route-step" + (affected ? " lawless" : ""));
    if (warnings.blocked.has(i)) step.classList.add("blocked");
    const rating = elem("b", "", systemDetail(system).replace(/^-0\.0$/, "0.0"));
    if (!affected) rating.style.color = systemClassInk[system.class] || "";
    const name = elem("span", "", alias && alias !== system.name ? alias + " (" + system.name + ")" : system.name);
    if (affected) name.prepend(corruptionIcon());
    if (entrances.includes(system)) {
      const flag = elem("span", "route-via", "⚑");
      flag.title = t("Промежуточная точка в EVE · вход в чейн");
      name.prepend(flag);
    }
    for (const hole of path[i + 1]?.scout || []) {
      const sig = elem("span", "route-scout", " " + hole.signature);
      sig.title = ["EvE-Scout · " + hole.code,
        system.name + " " + hole.signature + " → " + path[i + 1].name + " " + hole.exit_signature,
        t("До ") + eveTime.format(hole.expires_at * 1000) + " ET",
        hole.max_jump_t && formatTonnes(hole.max_jump_t) + t(" за проход")].filter(Boolean).join("\n");
      name.append(sig);
    }
    if (warnings.unknown.has(i)) {
      const info = elem("span", "route-limit-info", "?");
      info.title = t("Лимит массы за проход неизвестен");
      info.setAttribute("role", "img");
      info.setAttribute("aria-label", info.title);
      name.append(info);
    }
    step.append(elem("span", "route-index", i || t("Из")), rating, name);
    if (arrivals.has(i)) step.append(routeElapsed(arrivals.get(i)));
    const distance = path[i + 1]?.warp_au;
    if (distance > 0) {
      const au = elem("span", "route-au", (distance < .01 ? "<" + twoDecimals.format(.01) : twoDecimals.format(distance)) + " AU");
      au.title = t("Варп между вратами в ") + system.name;
      step.append(au);
    }
    appendRouteWarnings(step, warnings.steps.get(i));
    item.append(step);
    steps.append(item);
  }
  for (const [group, count] of counts) {
    const label = elem("span", "", group + " " + count);
    label.style.color = group === "Lawless" ? "var(--red)" : systemClassInk[group] || "";
    if (group === "Lawless") label.prepend(corruptionIcon());
    meta.append(label);
  }
  if (theraUnavailable) meta.append(elem("span", "route-unverified", t("Thera · нет данных EvE-Scout")));
  if (!lawless) meta.append(elem("span", "route-unverified", t("Lawless · нет данных")));
  if (warnings.blocked.size) {
    const first = warnings.blocked.values().next().value;
    header.append(elem("div", "route-journey route-limit", t("⦸ Нет прохода в ") + path[first].name));
  }
  if (eta) {
    const summary = elem("div", "route-journey");
    for (const label of routeLegLabels(path, eta.legs)) summary.append(elem("span", "", label));
    summary.title = t("При вылете сейчас · ET (UTC)") +
      (eta.assumed ? " · " + countText(eta.assumed, [t("варп"), t("варпа"), t("варпов")]) + t(" по ≈") + assumedAu + " AU" : "");
    header.append(summary);
  }
  popup.setAttribute("role", state.routePin ? "region" : "tooltip");
  popup.setAttribute("aria-label", mode + " · " + path.at(-1).name);
  if (state.routePin) {
    const close = button("×", "route-remove", clearRoutePin);
    close.title = t("Закрыть маршрут (Esc)");
    close.setAttribute("aria-label", close.title);
    header.insertBefore(close, header.querySelector(".route-journey"));
  }
  popup.replaceChildren(header, steps);
  const left = Math.ceil($("route-card").getBoundingClientRect().right) + 6;
  const viewportWidth = document.documentElement.clientWidth;
  const beside = viewportWidth - left >= 255;
  const available = viewportWidth - (beside ? left + 8 : 16);
  const columns = Math.max(1, Math.min(3, Math.ceil(path.length / 13), Math.floor((available - 20) / 225)));
  popup.style.width = Math.min(available, columns === 1 ? 434 : columns * 250 + 20) + "px";
  steps.style.columnCount = columns;
  popup.hidden = false;
  popup.scrollTop = scroll;
  const rect = cell.getBoundingClientRect();
  // Keep the preview within pointer reach, above the highlighted cards if possible.
  header.style.position = header.offsetHeight > innerHeight / 2 ? "relative" : "";
  let top = beside ? rect.top - 6 : rect.top - popup.offsetHeight - 6;
  if (beside) {
    for (const id of state.routePreview?.nodes || []) {
      const card = mapCards.get(id)?.element.getBoundingClientRect();
      if (!card || card.left > left + popup.offsetWidth || card.bottom < top) continue;
      const above = card.top - popup.offsetHeight - 24;
      if (above >= 8 && card.top > rect.bottom + 24) top = Math.min(top, above);
    }
  }
  popup.style.left = (beside ? left : 8) + "px";
  popup.style.top = Math.max(8, Math.min(top, innerHeight - popup.offsetHeight - 8)) + "px";
}

function routeCell(mode, destination, path, lawless, scope, theraUnavailable) {
  const cell = elem(path ? "button" : "span", "route-jumps route-" + mode.toLowerCase(), path ? path.length - 1 : "—");
  cell.setAttribute("aria-label", destination.name + " · " + mode + " · " +
    (path ? countText(path.length - 1, [t("прыжок"), t("прыжка"), t("прыжков")]) : t("Нет пути")));
  if (!path) {
    cell.classList.add("unreachable");
    return cell;
  }
  const bars = elem("span", "route-bars");
  bars.setAttribute("aria-hidden", "true");
  for (const system of path.slice(1)) bars.append(elem("i", lawless?.includes(system.id) ? "lawless" : system.class));
  cell.append(bars);
  cell.type = "button";
  const entrances = routeEntrances(path, tradeHubs.has(destination.id));
  const data = { mode, path, lawless, theraUnavailable, entrances, label: cell.getAttribute("aria-label") };
  cell.setAttribute("aria-haspopup", "menu");
  cell.setAttribute("aria-description", t("ЛКМ — закрепить маршрут. ПКМ — задать точки в EVE"));
  cell.addEventListener("contextmenu", event => openRouteWaypoints(cell, destination, event, data));
  routeCells.set(cell, data);
  updateRouteCell(cell, data);
  const pinned = state.routePin?.scope === scope && state.routePin.id === destination.id && state.routePin.mode === mode;
  cell.ariaPressed = String(pinned);
  if (pinned) state.routePin = { id: destination.id, mode, path, cell, scope };
  cell.setAttribute("aria-describedby", "route-preview");
  cell.addEventListener("pointerenter", event => {
    if (!state.routePin && event.pointerType !== "touch") showRoutePreview(cell);
  });
  cell.addEventListener("pointerleave", hideRoutePreview);
  cell.addEventListener("keydown", (event) => {
    if (routeHover !== cell || (event.key !== "PageDown" && event.key !== "PageUp")) return;
    event.preventDefault();
    const popup = $("route-preview");
    popup.scrollBy(0, (event.key === "PageDown" ? 1 : -1) * popup.clientHeight * 0.8);
  });
  cell.addEventListener("click", () => {
    if (state.routePin?.cell === cell) return clearRoutePin();
    if (state.routePin?.cell) state.routePin.cell.ariaPressed = "false";
    state.routePin = { id: destination.id, mode, path, cell, scope };
    cell.ariaPressed = "true";
    showRoutePreview(cell);
  });
  return cell;
}

function clearRoutePin() {
  if (state.routePin?.cell) state.routePin.cell.ariaPressed = "false";
  state.routePin = null;
  hideRoutePreview();
}

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]") || pointer || chainDrag ||
      !$("context-menu").hidden || !linkSettings.hidden || (!state.routePin && $("route-preview").hidden)) return;
  event.preventDefault();
  clearRoutePin();
}, true);

sidebar.addEventListener("scroll", hideRoutePreview, { passive: true });
window.addEventListener("blur", hideRoutePreview);
$("route-preview").addEventListener("scroll", () => { routeTimeTip.hidden = true; }, { passive: true });
window.addEventListener("resize", () => {
  if (state.routePin?.cell) showRoutePreview(state.routePin.cell);
  else hideRoutePreview();
});

async function setCommonRoute(id, enabled) {
  if (!state.map || !canAdmin()) return;
  const map = state.mapId;
  await api(mapUrl("/routes"), { method: "PUT", body: { system_id: id, enabled } });
  if (state.mapId === map) await refreshAfterEdit();
}

function renderRoute({ destination, path, safe_path = path, lawless, thera_unavailable }, scope, custom) {
  const row = elem("div", "route-row");
  const target = elem("span", "route-target");
  const label = nodeById(destination.id)?.label;
  target.title = label ? label + " · " + destination.name : destination.name;
  const rating = elem("span", "route-class", systemDetail(destination));
  rating.style.color = lawless?.includes(destination.id) ? "var(--red)" : systemClassInk[destination.class] || "";
  target.append(rating);
  if (lawless?.includes(destination.id)) target.append(corruptionIcon());
  target.append(elem("span", "truncate", tradeHubs.has(destination.id) ? destination.name : label || destination.name));
  if (custom || (scope === "common" && canAdmin())) {
    const remove = button("×", "route-remove", async () => {
      if (custom) return saveRouteTargets(state.routeTargets.filter(id => id !== destination.id));
      hideRoutePreview();
      remove.disabled = true;
      try { await setCommonRoute(destination.id, false); }
      catch (error) { notify(error.message); }
      finally { remove.disabled = false; }
    });
    remove.title = (custom ? t("Убрать из моих маршрутов — ") : t("Убрать из общих маршрутов для всех — ")) + target.title;
    remove.setAttribute("aria-label", remove.title);
    target.append(remove);
  }
  row.append(target, routeCell("Safe", destination, safe_path, lawless, scope, thera_unavailable),
    routeCell("Short", destination, path, lawless, scope, thera_unavailable));
  return row;
}

function saveRouteTargets(targets) {
  state.routeTargets = targets;
  $("route-category").value = "custom";
  storePersonalRoutes();
  updateRoutes();
}

function destinationDialog(common) {
  if (common && !canAdmin()) return;
  const map = state.mapId;
  const box = openDialog(common ? t("Добавить общий маршрут") : t("Добавить свою систему"));
  const { form, finish } = dialogForm(box, t("Добавить"), async () => {
    const target = await resolveSystem(control.value);
    if (state.mapId !== map) return;
    if (target.id === state.routeOrigin) throw new Error(t("Выберите систему назначения."));
    if (common) {
      if (state.map.common_routes.includes(target.id)) throw new Error(t("Система уже есть в общих маршрутах."));
      return setCommonRoute(target.id, true);
    }
    if (state.routeTargets.includes(target.id)) return saveRouteTargets(state.routeTargets);
    if (state.routeTargets.length >= 24) throw new Error(t("Можно добавить до 24 своих систем."));
    saveRouteTargets([...state.routeTargets, target.id]);
  });
  form.classList.add("route-destination-form");
  const control = field(form, t("Название или ID системы"), input("", { required: true, maxLength: 64, autocomplete: "off" }));
  systemSuggestions(control, state.routeOrigin);
  finish();
  control.focus();
}

function section(title, side) {
  const box = elem("section", "detail-section");
  const head = elem("div", "section-heading");
  head.append(elem("h3", "", title));
  if (side) head.append(side);
  box.append(head);
  return box;
}

function foldableSection(key, title, side) {
  const box = section(title, side);
  const heading = box.querySelector("h3");
  const content = elem("div");
  content.id = "inspector-" + key;
  const preference = "holr.inspector." + state.me.user.id + "." + state.mapId + "." + key;
  const toggle = button(title, "section-toggle", () => {
    const collapsed = !content.hidden;
    setCollapsed(toggle, collapsed);
    if (collapsed) localStorage.setItem(preference, "closed");
    else localStorage.removeItem(preference);
  });
  toggle.setAttribute("aria-controls", content.id);
  heading.replaceChildren(toggle);
  box.append(content);
  setCollapsed(toggle, localStorage.getItem(preference) === "closed");
  return { box, content, toggle };
}

function row(title, detail) {
  const entry = elem("div", "data-row");
  const text = elem("div", "label", title);
  if (detail) text.append(elem("small", "", detail));
  entry.append(text);
  return entry;
}

function toggleInspector(collapsed) {
  state.inspectorCollapsed = collapsed;
  localStorage.setItem("holr.inspector", collapsed ? "closed" : "open");
  renderInspector();
  loadSelectionData();
  $("toggle-inspector").focus({ preventScroll: true });
}

function renderInspector() {
  clearTimeout(signatureTimer);
  hideInspectorInfo();
  const heading = $("selection-heading");
  const body = $("inspector-body");
  const link = selectedLink();
  // Live map refreshes must not interrupt typing in the selected passage.
  const editing = body.querySelector(".passage-correction");
  if (editing && canEditLink(link) && !state.inspectorCollapsed && link && link.kind !== "gate"
    && body.dataset.selection === state.mapId + "/link/" + link.id) return;
  const signatureFocus = document.activeElement?.closest(".system-signatures") && document.activeElement.id;
  heading.replaceChildren();
  body.replaceChildren();
  const node = selectedNode();
  const group = selectedNodes();
  const hasSelection = Boolean(node || link || group);
  const context = node ? state.mapId + "/" + node.id : null;
  if (node && signatureUndos.length) {
    // A rescan by another pilot can already have restored part of this batch.
    const active = new Set((node.signatures || []).map(s => s.id));
    for (const item of signatureUndos) {
      if (item.context === context && state.map.revision > item.batch) {
        item.ids = item.ids.filter(id => !active.has(id));
      }
    }
  }
  if (signatureContext !== context) {
    signatureContext = context;
    signatureArmed = false;
    signatureSettingsOpen = false;
    signatureUndo.remove();
    clearTimeout(signatureUndoTimer);
  }
  const toggle = $("toggle-inspector");
  toggle.hidden = !hasSelection;
  toggle.title = state.inspectorCollapsed ? t("Показать детали") : t("Свернуть детали");
  toggle.setAttribute("aria-label", toggle.title);
  toggle.setAttribute("aria-expanded", String(!state.inspectorCollapsed));
  $("inspector").hidden = !hasSelection || state.inspectorCollapsed;
  if ($("inspector").hidden) {
    signatureSelection = null;
    updateSignatureUndo();
    return;
  }
  const key = state.mapId + "/" + state.selection.type + "/" + state.selection.id;
  if (body.dataset.selection !== key) {
    signatureSelection = null;
    body.scrollTop = 0;
    body.dataset.selection = key;
  }
  if (node) {
    const restoreFocus = signatureSelection && signatureFocus;
    renderSystem(node, heading, body);
    updateSignatureUndo();
    if (restoreFocus) $(restoreFocus)?.focus({ preventScroll: true });
  } else if (link) renderLink(link, heading, body);
  else if (group) {
    heading.append(elem("h2", "", countText(group.size, [t("система"), t("системы"), t("систем")])),
      elem("p", "source", state.map.nodes.filter((item) => group.has(item.id)).map((item) => item.name).join(", ")));
    const actions = elem("div", "selection-actions");
    if (canMoveSystems(group)) {
      const move = button(t("Перенести в цепочку"), "button small", () => {
        const rect = move.getBoundingClientRect();
        openGroupMenu(group, rect.left, rect.bottom, move);
      });
      move.setAttribute("aria-haspopup", "menu");
      actions.append(move);
    }
    if ([...group].every(canRemove)) {
      actions.append(button(t("Удалить выделенные"), "button danger small", () => runAction(() => deleteSystems([...group]))));
    }
    if (actions.childElementCount) heading.append(actions);
  }
}

const systemLocations = new Map();
async function loadSystemLocation(id) {
  if (systemLocations.has(id)) return;
  systemLocations.set(id, null);
  try {
    const { body } = await api("/api/systems/" + id + "/location");
    systemLocations.set(id, body);
    if (selectedNode()?.id === id) renderInspector();
  } catch {
    // Let the inspector show local information even if the EVE catalog is down.
    setTimeout(() => systemLocations.delete(id), 60000);
  }
}

function copySystemName(node) {
  return runAction(async () => {
    await navigator.clipboard.writeText(node.name);
    notify(t("Скопировано название ") + node.name);
  });
}

function systemTool(label, path, action) {
  const tool = typeof action === "string" ? elem("a", "system-tool") : button("", "system-tool", action);
  if (tool.tagName === "A") {
    tool.href = action;
    tool.target = "_blank";
    tool.rel = "noreferrer";
  }
  tool.title = label;
  tool.setAttribute("aria-label", label);
  tool.append(pathIcon(path));
  return tool;
}

function pathIcon(path) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS(svg.namespaceURI, "path");
  shape.setAttribute("d", path);
  svg.append(shape);
  return svg;
}

let signatureTimer, signatureSelection = null;
let signatureContext, signatureArmed = false, signatureSettingsOpen = false;
const signaturePreference = name => "holr.signatures." + state.me.user.id + "." + name;
const keepLazyDelete = () => localStorage.getItem(signaturePreference("keep")) === "true";
const lazyDeleteEnabled = () => keepLazyDelete()
  ? localStorage.getItem(signaturePreference("lazy")) === "true" : signatureArmed;
function signatureUndoSeconds() {
  const value = localStorage.getItem(signaturePreference("undo"));
  return value === "0" || value === "30" ? Number(value) : 10;
}

function signatureControls(box, content) {
  const heading = box.querySelector(".section-heading");
  const label = elem("label", "tracking-toggle signature-lazy");
  label.title = t("При вставке удалить сигнатуры, которых нет в скане. Копируйте полный список без фильтров.");
  const lazy = input("", { type: "checkbox", id: "signature-lazy", checked: lazyDeleteEnabled() });
  label.append(lazy, "Lazy Delete");
  const panel = elem("div", "signature-settings");
  panel.id = "signature-settings";
  panel.hidden = !signatureSettingsOpen;
  const settings = systemTool(t("Настройки сигнатур"), "M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 4v4h4V4zM13 10v4h4v-4zM7 16v4h4v-4z", () => {
    signatureSettingsOpen = !signatureSettingsOpen;
    panel.hidden = !signatureSettingsOpen;
    settings.setAttribute("aria-expanded", String(signatureSettingsOpen));
  });
  settings.id = "signature-settings-toggle";
  settings.setAttribute("aria-controls", panel.id);
  settings.setAttribute("aria-expanded", String(signatureSettingsOpen));
  heading.append(label, settings);
  const keep = input("", { type: "checkbox", id: "signature-keep", checked: keepLazyDelete() });
  const keepLabel = elem("label", "tracking-toggle");
  keepLabel.append(keep, t("Оставлять Lazy Delete включённым"));
  const seconds = choose({ 0: t("Без отмены"), 10: t("10 с"), 30: t("30 с") }, signatureUndoSeconds());
  seconds.id = "signature-undo-seconds";
  panel.append(elem("p", "", t("Lazy Delete удаляет сигнатуры, которых нет во вставке. Снимите фильтры сканера.")), keepLabel);
  field(panel, t("Время отмены"), seconds);
  content.before(panel);
  function saveMode() {
    signatureArmed = lazy.checked && !keep.checked;
    localStorage.setItem(signaturePreference("keep"), String(keep.checked));
    localStorage.setItem(signaturePreference("lazy"), String(keep.checked && lazy.checked));
    signaturePasteHint(content, lazy.checked);
  }
  lazy.addEventListener("change", saveMode);
  keep.addEventListener("change", saveMode);
  seconds.addEventListener("change", () => localStorage.setItem(signaturePreference("undo"), seconds.value));
}

function signaturePasteHint(content, lazy) {
  const hint = lazy ? t("Ctrl+V — заменить список полным сканом") : t("Ctrl+V — добавить или уточнить сигнатуры");
  content.setAttribute("aria-label", t("Сигнатуры системы. ") + hint);
  const table = content.querySelector("table");
  if (table) table.title = hint + t(" · Ctrl — отдельные строки · Shift — диапазон · Ctrl+A — все · Delete — удалить");
  else content.title = hint;
}

let signatureUndos = [];
let signatureUndoTimer;
const signatureUndo = button("", "signature-undo", () => runAction(undoSignatures, signatureUndo));
signatureUndo.id = "signature-undo";
signatureUndo.title = t("Отменить удаление сигнатур (Ctrl+Z)");
signatureUndo.setAttribute("aria-keyshortcuts", "Control+Z Meta+Z");

function pendingSignatureUndo() {
  return signatureUndos.findLast(item => item.context === signatureContext && item.until > Date.now());
}

function updateSignatureUndo() {
  clearTimeout(signatureUndoTimer);
  signatureUndos = signatureUndos.filter(item => item.ids.length && item.until > Date.now());
  const item = pendingSignatureUndo();
  if (!item) {
    signatureUndo.remove();
    return;
  }
  const content = $("inspector-signatures");
  if (content && signatureUndo.nextSibling !== content) content.before(signatureUndo);
  if (!content && !signatureUndo.isConnected) document.body.append(signatureUndo);
  const left = Math.max(1, item.until - Date.now());
  signatureUndo.textContent = t("Отменить удаление (") + item.ids.length + ") · " + Math.ceil(left / 1000) + t(" с");
  signatureUndoTimer = setTimeout(updateSignatureUndo, (left - 1) % 1000 + 1);
}

async function undoSignatures() {
  const item = pendingSignatureUndo();
  if (!item) return;
  try {
    const { body } = await api(item.path + "/undo/" + item.batch, { method: "POST" });
    item.until = 0;
    notify(t("Восстановлено сигнатур · ") + body);
  } catch (error) {
    if (error.status === 404 || error.status === 410) item.until = 0;
    throw error;
  } finally {
    updateSignatureUndo();
    if (state.mapId === item.map) await refreshAfterEdit();
  }
}

function updateSignatureTimes() {
  clearTimeout(signatureTimer);
  const now = Date.now() + serverClockOffset;
  let next = Infinity;
  for (const row of $("inspector-body").querySelectorAll(".system-signatures tbody tr")) {
    const added = Number(row.dataset.addedAt);
    const age = signatureAge(added, now, row.hasAttribute("data-latest-batch"));
    const elapsed = Math.max(0, now - added * 1000);
    const days = Math.floor(elapsed / 86400000);
    const time = row.querySelector("time");
    const label = days ? countText(days, [t("день"), t("дня"), t("дней")]) : timeAgo(added * 1000, now, "");
    if (time.textContent !== label) time.textContent = label;
    row.classList.toggle("fresh", age.state === "fresh");
    row.classList.toggle("stale", age.state === "stale");
    if (age.state === "fresh") row.title = t("Новая сигнатура");
    else if (age.state === "stale") row.title = t("Добавлена более 24 часов назад. Возможно, уже исчезла.");
    else row.removeAttribute("title");
    const unit = days ? 86400000 : elapsed >= 3600000 ? 3600000 : 60000;
    next = Math.min(next, age.next, unit - elapsed % unit);
  }
  if (Number.isFinite(next)) signatureTimer = setTimeout(updateSignatureTimes, next);
}

const selectSystemHint = t("Сначала выберите систему на карте, затем вставьте сигнатуры.");
const invalidScanHint = t("Сигнатуры не распознаны. Скопируйте строки из сканера или ID вида ABC-123.");

function applySignatureScan(data, explicit) {
  if (!data || data.files.length || !$("workspace").clientHeight || pointer || chainDrag || document.querySelector("dialog[open]") ||
      !linkSettings.hidden || !$("context-menu").hidden || document.querySelector(":popover-open")) return false;
  const text = data.getData("text/plain");
  const scan = scanSignatures(text);
  const node = selectedNode();
  if (!node) {
    if (scan && state.map) notify(selectSystemHint);
    return false;
  }
  if (!canEditNode(node)) return false;
  if (!scan) {
    if (explicit || /\b[A-Za-z]{3}-\d{3}\b/.test(text)) {
      notify(invalidScanHint);
    }
    return false;
  }
  const toast = $("toast");
  if ([selectSystemHint, invalidScanHint].includes(toast.textContent)) toast.hidden = true;
  const content = $("inspector-signatures");
  if (content && !content.closest("[hidden]")) content.focus({ preventScroll: true });
  saveSignatures(node, scan);
  return true;
}

function editingField(target) {
  return target.isContentEditable || target.closest("textarea, [role=textbox], input:not(#signature-lazy, #signature-keep), select:not(#signature-undo-seconds)");
}

document.addEventListener("paste", event => {
  const target = event.target;
  if (event.defaultPrevented || !(target instanceof Element) || editingField(target)) return;
  if (applySignatureScan(event.clipboardData, Boolean(target.closest("#inspector-signatures")))) {
    event.preventDefault();
  }
});

function bindSignatureDrop(content) {
  content.tabIndex = 0;
  content.setAttribute("role", "group");
  content.setAttribute("aria-keyshortcuts", "Control+V Meta+V");
  content.addEventListener("dragover", event => {
    event.preventDefault();
    const { types } = event.dataTransfer;
    const accepted = types.includes("text/plain") && !types.includes("Files");
    event.dataTransfer.dropEffect = accepted ? "copy" : "none";
    content.classList.toggle("drag-over", accepted);
  });
  content.addEventListener("dragleave", event => {
    if (!content.contains(event.relatedTarget)) content.classList.remove("drag-over");
  });
  content.addEventListener("drop", event => {
    event.preventDefault();
    content.classList.remove("drag-over");
    applySignatureScan(event.dataTransfer, true);
  });
}

const signatureLabels = new Map([
  ["wormhole", "WH"], ["data", t("Данные")], ["relic", t("Реликвии")],
  ["gas", t("Газ")], ["combat", t("Боевая")], ["ore", t("Руда")], ["unknown", t("Не опознано")]
]);

async function setSignatureKind(node, entry, kind) {
  const map = state.mapId;
  try {
    await api(mapUrl("/nodes/" + node.id + "/signatures/" + entry.id), {
      method: "PATCH", body: { added_at: entry.added_at, previous: entry.kind, kind }
    });
  } finally {
    if (state.mapId === map) await refreshAfterEdit();
  }
}

function openSignatureTypes(node, entry, anchor) {
  closeContextMenu();
  const menu = $("context-menu");
  const current = entry.kind ?? "unknown";
  const title = t("Тип · ") + entry.id;
  menu.setAttribute("aria-label", title);
  menu.replaceChildren(elem("div", "context-title signature-menu-title", title));
  for (const [kind, label] of signatureLabels) {
    const item = contextAction(kind === "wormhole" ? t("WH · Червоточина") : label, () => {
      if (kind !== current) runAction(() => setSignatureKind(node, entry, kind));
    });
    item.setAttribute("role", "menuitemradio");
    item.setAttribute("aria-checked", String(kind === current));
    menu.append(item);
  }
  menuAnchor = anchor;
  menu.hidden = false;
  const rect = anchor.getBoundingClientRect();
  const left = $("inspector").getBoundingClientRect().left - menu.offsetWidth - 4;
  if (left >= 6) placeContextMenu(menu, left, rect.top);
  else {
    const below = rect.bottom + menu.offsetHeight <= window.innerHeight - 6;
    placeContextMenu(menu, rect.left, below ? rect.bottom : rect.top - menu.offsetHeight);
  }
  (menu.querySelector('[aria-checked="true"]') || menu.querySelector("button")).focus();
}

// An empty filter shows every type.
function signatureFilter() {
  try {
    const kinds = JSON.parse(localStorage.getItem(signaturePreference("filter")) || "[]");
    return new Set(kinds.filter(kind => signatureLabels.has(kind)));
  } catch { return new Set(); }
}

function signatureFilterBar(signatures, filter) {
  const counts = new Map();
  for (const entry of signatures) {
    const kind = entry.kind ?? "unknown";
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  if (counts.size < 2 && !filter.size) return null;
  const bar = elem("div", "signature-filter");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", t("Показывать типы сигнатур"));
  for (const [kind, label] of signatureLabels) {
    const count = counts.get(kind);
    if (!count && !filter.has(kind)) continue;
    const chip = button(label, "", event => {
      event.stopPropagation();
      if (!filter.delete(kind)) filter.add(kind);
      localStorage.setItem(signaturePreference("filter"), JSON.stringify([...filter]));
      renderInspector();
    });
    chip.id = "signature-filter-" + kind;
    chip.title = filter.has(kind) ? t("Убрать из фильтра") : t("Показать только выбранные типы");
    chip.setAttribute("aria-pressed", String(filter.has(kind)));
    if (count) chip.append(elem("small", "", String(count)));
    bar.append(chip);
  }
  return bar;
}

function signatureSection(node) {
  const { box, content } = foldableSection("signatures", t("Сигнатуры"));
  box.classList.add("system-signatures");
  const editable = canEditNode(node);
  if (editable) {
    signatureControls(box, content);
    bindSignatureDrop(content);
  }
  const filter = signatureFilter();
  const all = (node.signatures || []).map(entry => entry.id);
  const shown = (node.signatures || []).filter(entry => !filter.size || filter.has(entry.kind ?? "unknown"));
  // Hidden rows can be neither selected nor deleted.
  const ids = shown.map(entry => entry.id);
  // Keep the selection by ID across live refreshes. New rows must never join it automatically.
  signatureSelection = {
    selected: new Set(ids.filter(id => signatureSelection?.selected.has(id))),
    anchor: signatureSelection?.anchor
  };
  if (!all.length) {
    content.textContent = "Ctrl + V";
    content.classList.add("empty");
    signaturePasteHint(content, lazyDeleteEnabled());
    return box;
  }
  const bar = signatureFilterBar(node.signatures, filter);
  if (bar) content.append(bar);
  const table = elem("table");
  table.id = "signature-list";
  table.hidden = !ids.length;
  table.setAttribute("role", "grid");
  table.setAttribute("aria-label", t("Сигнатуры системы"));
  table.setAttribute("aria-multiselectable", "true");
  const remove = button("", "signature-remove", removeSelected);
  remove.id = "signature-remove";
  remove.title = t("Удалить выбранные сигнатуры (Delete)");
  const head = table.createTHead().insertRow();
  head.append(elem("th", "", "ID"), elem("th", "", t("Тип")), elem("th", "", t("Добавлено")));
  if (editable) box.querySelector(".signature-lazy").before(remove);
  const list = table.createTBody();
  for (const entry of shown) {
    const row = list.insertRow();
    row.dataset.id = entry.id;
    row.dataset.addedAt = entry.added_at;
    row.toggleAttribute("data-latest-batch", entry.latest_batch);
    row.insertCell().textContent = entry.id;
    const label = signatureLabels.get(entry.kind ?? "unknown") ?? entry.kind;
    const type = button(label, "signature-type", event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.stopPropagation();
      openSignatureTypes(node, entry, type);
    });
    type.id = "signature-type-" + entry.id;
    type.title = t("Изменить тип · ") + (entry.kind === "wormhole" ? t("Червоточина") : label);
    type.setAttribute("aria-label", entry.id + " · " + type.title);
    type.setAttribute("aria-haspopup", "menu");
    row.insertCell().append(editable ? type : label);
    const date = new Date(entry.added_at * 1000);
    const time = elem("time");
    time.dateTime = date.toISOString();
    const added = row.insertCell();
    added.title = ""; // Suppress inherited row and table titles over the timestamp.
    added.setAttribute("aria-label", "ET (UTC) " + eveTime.format(date) + t(", местное ") + localTime.format(date));
    bindInspectorInfo(added, popup => {
      const times = elem("div", "signature-times");
      times.append(elem("span", "", "ET (UTC)"), elem("time", "", eveTime.format(date)),
        elem("span", "", t("Местное")), elem("time", "", localTime.format(date)));
      popup.replaceChildren(times);
    });
    added.append(time);
  }
  if (!editable) {
    content.append(table);
    return box;
  }
  function drawSelection() {
    const { selected } = signatureSelection;
    for (const row of list.rows) row.setAttribute("aria-selected", String(selected.has(row.dataset.id)));
    remove.hidden = !selected.size;
    remove.textContent = selected.size ? "× " + selected.size : "";
    remove.setAttribute("aria-label", t("Удалить выбранные сигнатуры (") + selected.size + ")");
  }
  function clearSelection() {
    signatureSelection = { selected: new Set(), anchor: null };
    drawSelection();
  }
  function removeSelected() {
    const keep = all.filter(id => !signatureSelection.selected.has(id));
    if (keep.length === all.length) return;
    content.focus({ preventScroll: true });
    clearSelection();
    saveSignatures(node, { ids: keep }, true);
  }
  box.querySelector(".section-toggle").addEventListener("click", clearSelection);
  list.addEventListener("click", event => {
    const row = event.target.closest("tr");
    if (!row) return;
    content.focus({ preventScroll: true });
    const { selected, anchor } = signatureSelection;
    signatureSelection = selectSignature(ids, selected, anchor, row.dataset.id, event.ctrlKey || event.metaKey, event.shiftKey);
    drawSelection();
  });
  content.addEventListener("keydown", event => {
    if (content.hidden || event.altKey || event.defaultPrevented) return;
    if ((event.ctrlKey || event.metaKey) && (event.code === "KeyA" || event.key.toLowerCase() === "a")) {
      event.preventDefault();
      content.focus({ preventScroll: true });
      signatureSelection = { selected: new Set(ids), anchor: ids[0] };
      drawSelection();
    } else if (event.key === "Delete") {
      event.preventDefault();
      if (!event.repeat) removeSelected();
    } else if (event.key === "Escape") {
      event.preventDefault();
      clearSelection();
    }
  });
  drawSelection();
  content.append(table);
  signaturePasteHint(content, lazyDeleteEnabled());
  return box;
}

function saveSignatures(node, { ids, types }, deleting = false) {
  const previous = (node.signatures || []).map(entry => entry.id);
  const map = state.mapId;
  const context = signatureContext;
  const path = mapUrl("/nodes/" + node.id + "/signatures");
  const replace = deleting || ($("signature-lazy")?.checked ?? lazyDeleteEnabled());
  const seconds = signatureUndoSeconds();
  const until = Date.now() + seconds * 1000;
  runAction(async () => {
    try {
      const { body } = await api(path, {
        method: "PUT", body: { previous, ids, types, clear: deleting && !ids.length,
          lazy_delete: replace, undo_seconds: seconds }
      });
      if (!deleting && replace && signatureContext === context && signatureArmed) {
        signatureArmed = false;
        if ($("signature-lazy")) {
          $("signature-lazy").checked = false;
          signaturePasteHint($("inspector-signatures"), false);
        }
      }
      if (body?.removed) {
        const kept = new Set(ids);
        signatureUndos.push({ map, context, path, batch: body.batch, until, ids: previous.filter(id => !kept.has(id)) });
      }
    } finally {
      if (state.mapId === map) await refreshAfterEdit();
      updateSignatureUndo();
    }
    if (!deleting && state.mapId === map && selectedNode()?.id === node.id) {
      const body = $("inspector-body");
      const box = body.querySelector(".system-signatures");
      const first = box?.querySelector("tbody tr");
      if (!first || box.classList.contains("collapsed")) {
        if (!pendingSignatureUndo()) notify(node.name + t(" · Сигнатуры обновлены"));
        return;
      }
      const viewport = body.getBoundingClientRect();
      if (box.getBoundingClientRect().top < viewport.top || first.getBoundingClientRect().bottom > viewport.bottom) {
        box.scrollIntoView({ block: "start" });
      }
    }
  });
}

function inspectorPilotRow(pilot, kind) {
  const entry = pilotRow(pilot, kind);
  if (canAdmin() && !pilot.automatic && pilot.user_id !== state.me.user.id) {
    const portrait = entry.firstElementChild;
    const manage = button("", "pilot-tracking", () => stopTrackingDialog(pilot));
    manage.title = t("Остановить отслеживание ") + pilot.name + t(" на этой карте");
    manage.setAttribute("aria-label", manage.title);
    portrait.replaceWith(manage);
    manage.append(portrait);
  }
  return entry;
}

function renderLocal(pilots, body) {
  if (pilots.online.length || pilots.offline.length) {
    const preference = "holr.inspector." + state.me.user.id + "." + state.mapId + ".offline";
    const offline = input("", { type: "checkbox", checked: localStorage.getItem(preference) === "true" });
    const label = elem("label", "tracking-toggle");
    label.append(offline, "Offline");
    const { box, content, toggle } = foldableSection("local", t("Локал"), label);
    const counts = pilotCounts(pilots.online.length, pilots.offline.length, t("офлайн"));
    counts.title = counts.getAttribute("aria-label");
    toggle.append(counts);
    const entries = elem("ul", "map-pilot-list");
    for (const pilot of pilots.online) entries.append(inspectorPilotRow(pilot, "online"));
    function showOffline() {
      entries.querySelectorAll(".offline").forEach(row => row.remove());
      if (!offline.checked) return;
      for (const pilot of pilots.offline) {
        const row = inspectorPilotRow(pilot, "offline");
        row.classList.add("offline");
        entries.append(row);
      }
    }
    showOffline();
    offline.addEventListener("change", () => {
      localStorage.setItem(preference, String(offline.checked));
      showOffline();
    });
    content.append(entries);
    body.append(box);
  }
  if (pilots.unknown.length) {
    const group = section(t("Нет свежих данных"));
    const entries = elem("ul", "map-pilot-list");
    for (const pilot of pilots.unknown) entries.append(inspectorPilotRow(pilot, "unknown"));
    group.append(entries);
    body.append(group);
  }
}

function renderSystem(node, heading, body) {
  const title = elem("div", "system-detail-title");
  const rating = securityName[node.class] ? node.security.toFixed(1) : node.class;
  const classTag = elem("span", "", rating);
  classTag.style.color = systemClassInk[node.class] || "";
  classTag.title = classLabel(node);
  const name = elem("h2", "truncate", node.name);
  name.title = node.name;
  title.append(classTag, name, systemTool(t("Копировать название системы"),
    "M8 8h13v13H8z M16 5V3H3v13h2", () => copySystemName(node)));
  if (canEditNode(node)) title.append(systemTool(t("Настройки системы"),
    "M14 4H4v16h16V10 M10 14l1-4 8-8 3 3-8 8z", () => nodeDialog(node)));
  if (node.pinned && node.id !== state.chain) title.append(systemTool(t("Открыть цепочку"),
    "M9 15l6-6 M10 6l2-2a5.6 5.6 0 0 1 8 8l-2 2 M14 18l-2 2a5.6 5.6 0 0 1-8-8l2-2", () => openChain(node.id)));
  const links = elem("div", "system-links");
  const slug = encodeURIComponent(node.name);
  links.append(systemTool("zKillboard", "M3 5h18 M3 9h18l-9 10z", "https://zkillboard.com/system/" + node.id + "/"));
  if (isWormhole(node)) links.append(systemTool("Anoik.is",
    "M20 6a9 9 0 1 0 1 10 M12 3a7 7 0 1 1-7 7 M16 10a4 4 0 1 1-6-2", "https://anoik.is/systems/" + slug));
  links.append(systemTool("Dotlan", "M3 12a9 9 0 0 1 17-4 M21 12a9 9 0 0 1-17 4 M7 12a5 5 0 1 0 10 0 5 5 0 1 0-10 0",
    "https://evemaps.dotlan.net/system/" + slug));
  title.append(links);
  heading.append(title);
  const facts = [systemLabel(node), node.label, node.status !== "none" && systemStatuses[node.status],
    hasRally(node.id) && "RALLY", isShattered(node) && "Shattered", systemWeather(node)].filter(Boolean);
  if (facts.length) heading.append(elem("div", "system-detail-facts", [...new Set(facts)].join(" · ")));
  const info = elem("dl", "system-info");
  function detail(label, content) {
    const value = elem("dd");
    value.append(content);
    info.append(elem("dt", "", label), value);
  }
  const location = systemLocations.get(node.id);
  if (node.origins.some(id => id !== node.id)) {
    detail(t("Принадлежность"), node.origins.map(id => nodeById(id)?.label || systemName(id)).join(" · "));
  }
  if (location) detail(t("Созвездие / регион"), location.constellation + " / " + location.region);
  const statics = systemStatics(node);
  if (statics.length) {
    const exits = elem("div", "system-statics");
    for (const code of statics) {
      const exit = elem("span", "", code);
      for (const target of state.statics.types[code]) {
        const badge = elem("strong", "", target);
        badge.style.color = systemClassInk[target] || "";
        exit.append(badge);
      }
      const mass = elem("small", "", compactTonnes(state.statics.mass[code]));
      mass.title = t("Общая масса");
      exit.append(mass);
      exits.append(exit);
    }
    detail(t("Статики"), exits);
  }
  if (node.description) detail(t("Описание"), elem("span", "system-description", node.description));
  if (info.childElementCount) body.append(info);

  const pilots = state.pilotsBySystem.get(node.id);
  if (pilots) renderLocal(pilots, body);

  if (canEditNode(node) || node.signatures?.length) body.append(signatureSection(node));
  updateSignatureTimes();
  const source = elem("span", "source", "zKillboard");
  const { box: kills, content, toggle } = foldableSection("kills", t("Киллы за 24 часа"), source);
  const feed = state.feeds.get(node.id);
  if (feed?.error) {
    content.append(elem("p", "", feed.error), button(t("Повторить"), "button small", () => {
      state.feeds.delete(node.id);
      loadSelectionData();
    }));
  } else if (feed?.data) {
    source.title = t("Получено ") + dateTime.format(feed.data.fetched_at * 1000);
    const summary = elem("span", "kill-summary");
    updateKillSummary(summary, feed.times, Date.now());
    toggle.append(summary);
    const rows = elem("div", "kill-list");
    for (const kill of feed.data.kills) rows.append(killRow(kill));
    if (!rows.childElementCount) return;
    content.append(rows);
  } else {
    content.append(elem("p", "", t("Загрузка…")));
  }
  body.append(kills);
}

const inspectorInfo = elem("div", "map-pilot-popup inspector-info");
inspectorInfo.hidden = true;
inspectorInfo.id = "inspector-info";
inspectorInfo.setAttribute("role", "tooltip");
document.body.append(inspectorInfo);
let infoAnchor = null;

function hideInspectorInfo() {
  infoAnchor?.removeAttribute("aria-describedby");
  infoAnchor = null;
  inspectorInfo.hidden = true;
}

function positionInspectorInfo() {
  if (!infoAnchor) return;
  const rect = infoAnchor.getBoundingClientRect();
  const body = $("inspector-body").getBoundingClientRect();
  if (rect.bottom <= body.top || rect.top >= body.bottom || !infoAnchor.matches(":hover, :focus-visible")) {
    hideInspectorInfo();
    return;
  }
  positionPilotPopup(infoAnchor, inspectorInfo, $("inspector"));
}
$("inspector-body").addEventListener("scroll", positionInspectorInfo, { passive: true });
window.addEventListener("resize", positionInspectorInfo);

function bindInspectorInfo(anchor, render) {
  const show = () => {
    if (infoAnchor === anchor) return;
    hideInspectorInfo();
    infoAnchor = anchor;
    render(inspectorInfo);
    anchor.setAttribute("aria-describedby", inspectorInfo.id);
    positionPilotPopup(anchor, inspectorInfo, $("inspector"));
  };
  const hide = () => {
    if (infoAnchor === anchor) hideInspectorInfo();
  };
  anchor.addEventListener("pointerenter", show);
  anchor.addEventListener("pointerleave", hide);
  anchor.addEventListener("focus", show);
  anchor.addEventListener("blur", hide);
}

function killName(kill, name, org, victim) {
  const link = elem("a", "kill-name truncate", name);
  link.href = "https://zkillboard.com/kill/" + kill.id + "/";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  const label = (victim ? t("Жертва") : t("Последний удар")) + " · " + name;
  link.setAttribute("aria-label", label);
  bindInspectorInfo(link, popup => {
    const header = elem("div", "map-pilot-heading", label);
    if (victim && kill.ship && kill.ship !== name) header.append(elem("small", "", kill.ship));
    popup.replaceChildren(header);
    for (const [kind, title] of [["corporation", t("Корпорация")], ["alliance", t("Альянс")]]) {
      const entity = org?.[kind];
      if (!entity) continue;
      const line = elem("div", "kill-org");
      const logo = pilotPopupIcon(kind, entity.id);
      logo.setAttribute("role", "img");
      logo.setAttribute("aria-label", title);
      line.append(logo, entity.name);
      popup.append(line);
    }
  });
  return link;
}

function killRow(kill) {
  const entry = elem("div", "kill-row");
  const hull = elem("a", "kill-hull");
  hull.href = "https://zkillboard.com/kill/" + kill.id + "/";
  hull.target = "_blank";
  hull.rel = "noopener noreferrer";
  hull.tabIndex = -1; // The victim's name is the same link for the keyboard.
  hull.title = kill.ship || "";
  hull.setAttribute("aria-label", kill.ship || "zKillboard");
  hull.append(pilotPopupIcon("hull", kill.ship_id));
  const first = elem("div", "kill-victim");
  const victim = kill.victim || kill.ship || kill.victim_org?.corporation?.name || t("Структура");
  first.append(killName(kill, victim, kill.victim_org, true));
  const timestamp = Date.parse(kill.time);
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  const age = elem("time", "", minutes < 1 ? t("сейчас") : minutes < 60 ? minutes + t(" мин") : Math.floor(minutes / 60) + t(" ч"));
  age.dateTime = kill.time;
  age.title = dateTime.format(timestamp);
  first.append(age);
  if (kill.isk > 0) {
    const cost = elem("span", "kill-cost", compactIsk.format(kill.isk).toLowerCase());
    cost.title = number.format(kill.isk) + " ISK";
    first.append(cost);
  }
  const details = elem("div", "kill-details");
  details.append(first);
  const killer = kill.killer || kill.killer_org?.corporation?.name;
  if (killer) {
    const second = elem("div", "kill-killer");
    second.append(killName(kill, killer, kill.killer_org, false));
    if (kill.killer_ticker) second.append(elem("span", "kill-ticker", "[" + kill.killer_ticker + "]"));
    details.append(second);
  }
  entry.append(hull, details);
  return entry;
}

const linkNow = () => Math.floor((Date.now() + serverClockOffset) / 1000);
const variableTime = bounds => Boolean(bounds && bounds[0] !== bounds[1]);

function linkExpiry(link) {
  if (!link.lifetime_window) return "";
  const remaining = remainingLifetime(link.lifetime_window, linkNow());
  const when = link.expires_at * 1000;
  const removal = when ? t("Удаление в ") + eveTime.format(when) + " ET · " + dateTime.format(when) + t(" местное")
    : t("Ожидаем время запуска Tranquility");
  return [variableTime(link.lifetime_window) && t("Срок жизни варьируется"),
    remaining !== "Expired" && t("Осталось ") + remaining, removal].filter(Boolean).join(" · ");
}

function updateLifetimeLabel(label, bounds) {
  label.textContent = t("Осталось времени");
  delete label.dataset.lifetimeWindow;
  if (!bounds) return;
  label.dataset.lifetimeWindow = bounds.join(",");
  label.textContent += " · " + remainingLifetime(bounds, linkNow());
}

setInterval(() => {
  if (!document.hidden) for (const label of document.querySelectorAll("[data-lifetime-window]")) {
    updateLifetimeLabel(label, label.dataset.lifetimeWindow.split(",").map(Number));
  }
}, 15000);

function renderLink(link, heading, body) {
  const a = systemName(link.a);
  const b = systemName(link.b);
  const gate = link.kind === "gate";
  const marked = k162End(link);
  const k162 = [a, b][marked];
  const title = elem("div", "link-inspector-title");
  const endpoints = elem("h2", "link-inspector-endpoints");
  const separation = elem("span", "", marked === 0 ? "←" : marked === 1 ? "→" : "↔");
  if (k162) separation.title = t("K162 в ") + k162;
  const endpointButton = (id, name) => {
    const endpoint = button(name, "link-inspector-endpoint", () => select("node", id));
    endpoint.title = t("Открыть ") + name;
    return endpoint;
  };
  endpoints.append(endpointButton(link.a, a), separation, endpointButton(link.b, b));
  title.append(endpoints);
  if (canEditLink(link)) {
    const edit = button("✎", "icon-button", (event) => linkDialog(link, null, { anchor: event.currentTarget }));
    edit.title = t("Настройки связи");
    edit.setAttribute("aria-label", edit.title);
    title.append(edit);
  }
  heading.append(title);
  const size = linkShipSize(link);
  const jumpMass = link.max_jump_t;
  const sizeLabel = [shipSizeChoices[size], jumpMass != null && compactTonnes(jumpMass)].filter(Boolean).join(" · ");
  const sizeDetail = [shipSizes[size], link.auto_size && t("автоподбор"), jumpMass != null && formatTonnes(jumpMass) + t(" за проход"),
    link.total_mass_t != null && formatTonnes(link.total_mass_t) + t(" начальной массы")].filter(Boolean).join(" · ");
  const facts = gate ? [[t("Врата"), t("Звёздные врата")]] : [
    [link.signature, t("Сигнатура ") + link.signature],
    [wormholeTypeLabel(link), k162 && t("K162 в ") + k162],
    [lifetimes[link.lifetime], linkExpiry(link) || t("Состояние по времени"), timeChoiceInk[link.lifetime]],
    [massBadge(link), link.mass?.ask ? t("Оценка по журналу. Проверьте дыру в игре.") : masses[link.mass_state], massChoiceInk[link.mass_state]],
    [sizeLabel, sizeDetail],
  ];
  const meta = elem("div", "link-inspector-facts");
  if (!gate && link.save_mass) {
    const lock = elem("span", "save-mass-label", "Save Mass");
    lock.prepend(elem("i", "map-card-lock"));
    lock.title = t("Беречь массу червоточины");
    meta.append(lock);
  }
  for (const [value, detail, tone] of facts) {
    if (!value) continue;
    const fact = elem("span", "", value);
    if (detail) fact.title = detail;
    if (tone) fact.style.color = tone;
    meta.append(fact);
  }
  if (meta.childElementCount) heading.append(meta);
  if (gate || (!canEditLink(link) && !link.count)) return;
  const add = canEditLink(link) ? button("+", "icon-button", () => passageDialog(link)) : null;
  if (add) {
    add.title = t("Записать проход");
    add.setAttribute("aria-label", add.title);
  }
  const { box: log, content } = foldableSection("passages", t("Проходы"), add);
  log.classList.add("link-inspector-log");
  if (link.count) {
    const prefix = link.has_estimate ? "≈" : "";
    const total = elem("span", "link-passage-summary", link.count + " · " + passageMassText(link.passed_t, link.has_estimate));
    total.title = countText(link.count, [t("проход"), t("прохода"), t("проходов")]) + " · " + prefix + formatTonnes(link.passed_t);
    log.querySelector("h3").after(total);
  }
  const records = state.passage?.id === link.id ? state.passage : null;
  if (records?.error) {
    content.append(elem("p", "", records.error));
  } else if (link.count && !records?.data) {
    content.append(elem("p", "", t("Загрузка…")));
  } else if (records?.data?.length) {
    content.append(passageRows(link, records.data, a, b));
  }
  if (canEditLink(link) && link.mass) {
    const roll = button(t("Закрыть дыру"), "button small link-roll", () => startRolling(link));
    roll.title = t("План прыжков, чтобы схлопнуть дыру и никого не оставить снаружи");
    body.append(roll);
  }
  body.append(log);
}

function passageRows(link, data, a, b, reload) {
  const rows = elem("ol", "link-passage-list");
  for (const passage of data) {
    const direction = elem("span", "link-passage-direction", passage.outbound ? "→" : "←");
    direction.title = passage.outbound ? a + " → " + b : b + " → " + a;
    direction.setAttribute("role", "img");
    direction.setAttribute("aria-label", direction.title);
    const pilot = elem("span", "link-passage-name", passage.character_name);
    pilot.title = passage.character_name;
    const ship = elem("span", "link-passage-ship", passage.ship);
    ship.title = passage.ship;
    const estimated = passage.estimated;
    const text = passageMassText(passage.mass_t, estimated);
    const mass = canEditLink(link)
      ? button(text, "link-passage-mass", () => editPassageMass(link, passage, mass, reload))
      : elem("span", "link-passage-mass", text);
    mass.title = formatTonnes(passage.mass_t) + (estimated ? t(" · Оценка ESI") : "");
    if (canEditLink(link)) {
      mass.title += t(" · Уточнить массу прохода");
      mass.setAttribute("aria-label", t("Уточнить массу прохода ") + passage.character_name + " · " + text);
    }
    const observed = passage.observed_at * 1000;
    const age = elem("time", "link-passage-age", timeAgo(observed, Date.now(), ""));
    age.dateTime = new Date(observed).toISOString();
    age.title = dateTime.format(observed);
    const entry = elem("li", "link-passage-entry");
    entry.append(direction, pilot, mass, ship, age);
    rows.append(entry);
  }
  return rows;
}

function archivedPassages(entry) {
  const box = openDialog(entry.target, { floating: true });
  const link = { id: entry.details.link_id };
  const [a, b] = entry.target.split(" ↔ ");
  const note = elem("p", "dialog-note");
  const content = elem("div", "dialog-list");
  box.append(button(t("← Журнал"), "button small", () => reportDialog(true)), note, content);
  async function load() {
    try {
      const { body } = await api(mapUrl("/links/" + link.id + "/passages"));
      if (!content.isConnected) return;
      note.textContent = state.map.links.some(item => item.id === link.id)
        ? t("Связь открыта.") : t("Закрыта по массе. Нажмите на массу прохода, чтобы её уточнить.");
      content.replaceChildren(passageRows(link, body, a, b, load));
    } catch (error) {
      note.textContent = error.message;
      content.replaceChildren();
    }
  }
  load();
}

function passageMassText(tonnes, estimated) {
  if (estimated) return "≈" + compactTonnes(tonnes);
  return tonnes < 1000 ? formatTonnes(tonnes) : number.format(tonnes / 1000) + t("кт");
}

function editPassageMass(link, passage, control, reload) {
  const map = state.mapId;
  const path = mapUrl("/links/" + link.id + "/passages/" + passage.id);
  const form = elem("form", "passage-correction");
  const field = input(inputNumber(passage.mass_t / 1000), {
    inputMode: "decimal", maxLength: 11, autocomplete: "off",
  });
  field.setAttribute("aria-label", t("Масса прохода в килотоннах"));
  const apply = elem("button", "", "✓");
  apply.type = "submit";
  apply.title = t("Подтвердить массу (Enter)");
  apply.setAttribute("aria-label", apply.title);
  apply.addEventListener("mousedown", event => event.preventDefault());
  form.append(field, t("кт"), apply);
  control.replaceWith(form);
  field.focus();
  field.select();
  let saving = false;
  const finish = (refresh = true) => {
    form.removeEventListener("focusout", onBlur);
    form.replaceWith(control);
    if (refresh && !reload) renderInspector();
  };
  function onBlur(event) {
    if (!saving && !form.contains(event.relatedTarget) && form.isConnected) {
      finish(!state.passage?.data?.includes(passage));
    }
  }
  field.addEventListener("input", () => field.setCustomValidity(""));
  form.addEventListener("keydown", event => {
    if (event.key !== "Escape" || saving) return;
    event.preventDefault();
    finish();
  });
  form.addEventListener("focusout", onBlur);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (saving || !form.isConnected) return;
    const value = massNumberText(field.value);
    const tonnes = Math.round(Number(value) * 1000);
    if (!/^\d+(?:\.\d{1,3})?$/.test(value) || tonnes < 1 || tonnes > 1_000_000_000) {
      field.setCustomValidity(t("От 0,001 до 1 000 000 кт, до трёх знаков после запятой"));
      field.reportValidity();
      return;
    }
    saving = true;
    field.readOnly = true;
    apply.disabled = true;
    try {
      await api(path, { method: "PATCH", body: { mass_t: tonnes,
        expected_mass_t: passage.mass_t, expected_source: passage.source } });
    } catch (error) {
      notify(error.message);
      if (error.status !== 409 && error.status !== 404 && form.isConnected) {
        saving = false;
        field.readOnly = apply.disabled = false;
        field.focus();
        return;
      }
    }
    if (state.mapId === map) await refreshAfterEdit();
    if (form.isConnected) {
      finish();
      reload?.();
    }
  });
}

function updateKillSummary(summary, times, now) {
  const total = recentKillCount(times, now, 86400000);
  const hour = recentKillCount(times, now);
  const label = total ? String(total) + (hour ? " +" + hour : "") : "";
  if (summary.textContent === label) return;
  summary.replaceChildren(total ? String(total) : "");
  if (hour) summary.append(elem("span", "", " +" + hour));
  summary.title = hour ? t("Из них за последний час — ") + hour : "";
}

async function loadKillFeed(id) {
  const previous = state.feeds.get(id);
  if (state.feedsPending.has(id) || previous?.refreshAt > Date.now()) return;
  state.feedsPending.add(id);
  try {
    const { body: data } = await api("/api/kills/" + id);
    const times = (data.times ?? data.kills.map(k => k.time)).map(Date.parse);
    const refreshAt = Math.max(Date.now() + 15000, data.fetched_at * 1000 + 181000);
    state.feeds.set(id, { data, times, refreshAt });
  } catch (error) {
    state.feeds.set(id, { ...previous, error: error.message, refreshAt: Date.now() + 120000 });
  } finally {
    state.feedsPending.delete(id);
    if (state.feedsStale.delete(id)) state.feeds.get(id).refreshAt = 0;
  }
  if (selectedNode()?.id === id) renderInspector();
  if (mapCards.has(id)) queueDraw();
}

// The server heard about a new kill. Other systems on the map keep their schedule.
function refreshKillFeed(id) {
  if (state.feedsPending.has(id)) {
    state.feedsStale.add(id);
    return;
  }
  const feed = state.feeds.get(id);
  if (feed) feed.refreshAt = 0;
  if (feed || selectedNode()?.id === id || mapCards.has(id)) loadKillFeed(id);
}

// One background lookup at a time. Selecting a system always gets priority.
function refreshVisibleKills() {
  if (document.hidden || !state.map) return;
  const now = Date.now();
  let next;
  const selected = !$("inspector").hidden && selectedNode();
  if (selected) {
    const feed = state.feeds.get(selected.id);
    const summary = $("inspector-body").querySelector(".kill-summary");
    if (summary && feed?.times) updateKillSummary(summary, feed.times, now);
    if (!feed || feed.refreshAt <= now) next = selected.id;
  }
  for (const [id, card] of mapCards) {
    const feed = state.feeds.get(id);
    if (feed?.times && card.killCount !== recentKillCount(feed.times, now)) queueDraw();
    if (next === undefined && (!feed || feed.refreshAt <= now)) next = id;
  }
  if (next !== undefined && !state.feedsPending.size) loadKillFeed(next);
  for (const [id, feed] of state.feeds) {
    if (!mapCards.has(id) && feed.refreshAt + 3600000 < now) state.feeds.delete(id);
  }
}

function loadSelectionData() {
  const node = selectedNode();
  const link = selectedLink();
  if (node) loadKillFeed(node.id);
  if (node && !$("inspector").hidden) loadSystemLocation(node.id);
  // An ESI passage may be corrected in place without increasing the count.
  const key = link && [link.id, link.count, link.manual_count, link.passed_t, link.has_estimate].join(":");
  if (!$("inspector").hidden && link && link.kind !== "gate" && (state.passage?.key !== key || state.passage.error)) {
    const id = link.id;
    const generation = state.generation;
    state.passage = { id, key };
    api(mapUrl("/links/" + id + "/passages"), { signal: AbortSignal.timeout(12000) }).then(
      (result) => ({ id, key, data: result.body }),
      (error) => ({ id, key, error: error.message }),
    ).then((records) => {
      if (generation !== state.generation || state.passage?.key !== key) return;
      state.passage = records;
      if (selectedLink()?.id === id) renderInspector();
    });
  }
}

function dialogHeading(dialog, title) {
  const header = elem("div", "dialog-heading");
  const heading = elem("h2", "", title);
  heading.id = dialog.id + "-heading";
  dialog.setAttribute("aria-labelledby", heading.id);
  const close = button("×", "icon-button", () => dialog.close());
  close.setAttribute("aria-label", t("Закрыть"));
  header.append(heading, close);
  return header;
}

function openDialog(title, { child, floating = false } = {}) {
  closeContextMenu();
  const dialog = $("dialog");
  if (dialog.open && dialog.classList.contains("floating") !== floating) dialog.close();
  dialog.classList.toggle("floating", floating);
  resetDialogPosition(dialog);
  const content = $("dialog-body");
  const header = dialogHeading(dialog, title);
  content.replaceChildren(header);
  if (child) content.append(child);
  if (floating) {
    enablePanelDrag(dialog, header);
    showFloating(dialog);
  } else if (!dialog.open) dialog.showModal();
  return content;
}

function field(form, title, control) {
  const label = elem("label", "", title);
  label.append(control);
  form.append(label);
  return control;
}

function input(value = "", options = {}) {
  const result = elem("input");
  Object.assign(result, { value, ...options });
  return result;
}

function choose(values, value) {
  const select = elem("select");
  for (const [key, name] of Object.entries(values)) select.append(option(key, name));
  if (value != null) select.value = value;
  return select;
}

function dialogForm(box, label, save, extra, dismiss = () => $("dialog").close()) {
  const form = elem("form", "dialog-form");
  const errorBox = elem("p", "form-error");
  errorBox.hidden = true;
  errorBox.setAttribute("role", "alert");
  const actions = elem("div", "dialog-actions");
  const submit = elem("button", "button primary", label);
  submit.type = "submit";
  if (extra) actions.append(extra);
  actions.append(submit);
  box.append(form);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    errorBox.hidden = true;
    try {
      await save();
      if (form.isConnected) dismiss();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });
  // Fields are populated by the caller before the buttons are mounted.
  return { form, submit, finish: () => form.append(errorBox, actions) };
}

function createMapDialog() {
  const box = openDialog(t("Новая карта"));
  const { form, finish } = dialogForm(box, t("Создать"), async () => {
    const result = await api("/api/maps", { method: "POST", body: { name: name.value } });
    await loadMapList(result.body.id);
  });
  const name = field(form, t("Название карты"), input("", { required: true, maxLength: 64 }));
  finish();
  name.focus();
}

async function refreshAfterEdit() {
  // Let an in-flight poll finish before fetching the revision that follows the edit.
  const generation = state.generation;
  while (state.loadingMap && generation === state.generation) {
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  if (generation !== state.generation) return;
  try { await refresh(); } catch (error) { notify(error.message); }
}

const pendingDeletions = new Set();
const deletionMessage = (count, singular, plural) => (count % 10 === 1 && count % 100 !== 11 ? singular : plural)
  + " " + countText(count, [t("система"), t("системы"), t("систем")]);

async function restoreDeletion(path, map, id) {
  const endpoint = id == null ? "/undo" : "/" + id + "/restore";
  const { body: count } = await api(path + endpoint, { method: "POST" });
  if (state.mapId === map) await refreshAfterEdit();
  notify(count ? deletionMessage(count, t("Восстановлена"), t("Восстановлено")) : t("Системы уже восстановлены"));
}

async function undoDeletion() {
  const map = state.mapId;
  if (pendingDeletions.has(map)) return;
  pendingDeletions.add(map);
  try {
    await restoreDeletion(mapUrl("/node-deletions"), map);
  } finally {
    pendingDeletions.delete(map);
  }
}

async function deleteSystems(ids) {
  const map = state.mapId;
  if (!ids.length || !ids.every(canRemove) || pendingDeletions.has(map)) return;
  const path = mapUrl("/node-deletions");
  pendingDeletions.add(map);
  try {
    const { body } = await api(path, { method: "POST", body: { systems: ids } });
    if (state.mapId === map) {
      const selected = selectedNode();
      if (selected && ids.includes(selected.id)) state.selection = null;
      await refreshAfterEdit();
    }
    const skipped = body.locked ? t(" · закреплённые пропущены (") + number.format(body.locked) + ")" : "";
    notify(deletionMessage(body.count, t("Удалена"), t("Удалено")) + skipped, canEditMap() ? () => restoreDeletion(path, map, body.id) : undefined);
  } finally {
    pendingDeletions.delete(map);
  }
}

const eventNames = {
  "map.add": t("Создана карта"), "map.order": t("Изменён порядок цепочек"),
  "map.route_add": t("Добавлен общий маршрут"), "map.route_remove": t("Удалён общий маршрут"),
  "node.signatures": t("Обновлены сигнатуры"),
  "node.add": t("Добавлена система"), "node.remove": t("Удалена система"), "node.restore": t("Восстановлена система"),
  "node.edit": t("Изменена система"), "link.add": t("Добавлена связь"), "link.edit": t("Изменена связь"),
  "link.expire": t("Закрыта по времени"), "link.collapse": t("Закрыта по массе"), "link.reopen": t("Связь восстановлена"),
  "link.remove": t("Разорвана связь"), "passage.add": t("Проход"), "passage.edit": t("Уточнена масса"),
  "tracking.add": t("Начато отслеживание"), "tracking.remove": t("Остановлено отслеживание"),
  "access.grant": t("Выдан доступ"), "access.role": t("Изменена роль"), "access.revoke": t("Отозван доступ"),
  "access.chain": t("Изменён доступ к цепочке"),
  "access.restrict": t("Включено обязательное отслеживание"), "access.relax": t("Снято обязательное отслеживание"),
  "map.archive_on": t("Включено автоудаление пустых веток"), "map.archive_off": t("Выключено автоудаление пустых веток"),
};
const detailLabels = {
  added: t("Добавлено"), removed: t("Удалено"), identified: t("Распознано"), restored: t("Восстановлено"), signature_type: t("Тип"),
  label: t("Название"), tag: t("Метка"), description: t("Описание"), number: t("Номер"), status: t("Статус"),
  pinned: t("Закрепление"), rally: "Rally", signature: t("Сигнатура"), code: t("Тип"), kind: t("Размер"),
  lifetime: t("Время"), mass_state: t("Масса"), k162: "K162", save_mass: "Save Mass", limit: t("За проход"), total: t("Общая масса"),
};
function describeEvent(event) {
  const values = { status: systemStatuses, lifetime: lifetimes, mass_state: massBadges, role: roleNames, permission: chainPermissions,
    kind: shipSizeChoices, entity: { corporation: t("Корпорация"), character: t("Персонаж") },
    source: { manual: t("Вручную"), esi: "ESI" } };
  const details = [];
  if (event.pilot && event.pilot !== event.actor) details.push(event.pilot);
  for (const [key, value] of Object.entries(event.details)) {
    if (key === "link_id") continue;
    if (event.event === "node.signatures" && !value) continue;
    if (key === "kind" && value === "gate") { details.push(t("Звёздные врата")); continue; }
    let text = values[key]?.[value] ?? value;
    if (value === "") text = t("сброшено");
    else if (["mass", "total", "limit"].includes(key)) text = formatTonnes(value);
    else if (["pinned", "rally", "save_mass"].includes(key)) text = value ? t("вкл") : t("выкл");
    else if (key === "signature_type") text = signatureLabels.get(value) ?? value;
    else if (value === "unknown") text = t("не указано");
    details.push(detailLabels[key] ? detailLabels[key] + " — " + text : text);
  }
  return details.join(" · ");
}

function reportPilot(name, id) {
  const cell = elem("td");
  const pilot = elem("div", "report-pilot");
  if (name) pilot.append(pilotPopupIcon("portrait", id));
  pilot.append(elem("span", "", name || "—"));
  cell.append(pilot);
  return cell;
}

function reportDialog(audit) {
  if (!canEditMap()) return;
  const box = openDialog(audit ? t("Журнал действий") : t("Топ активности"));
  const filter = audit
    ? choose({ all: t("Все действия"), node: t("Системы"), link: t("Связи"), passage: t("Проходы"),
        access: t("Доступ"), tracking: t("Отслеживание"), map: t("Карта") }, "all")
    : choose({ 30: t("30 дней"), 365: t("Год"), 0: t("Всё время") }, "30");
  filter.setAttribute("aria-label", audit ? t("Тип действия") : t("Период"));
  box.querySelector(".dialog-heading h2").after(filter);
  const panel = elem("div", audit ? "report audit" : "report activity");
  const table = elem("table");
  const titles = table.createTHead().insertRow();
  const body = table.createTBody();
  const message = elem("p", "dialog-note");
  message.setAttribute("role", "status");
  const more = button(t("Показать ещё"), "button small", () => load(cursor));
  more.hidden = true;
  panel.append(table, message, more);
  box.append(panel);
  const columns = { name: t("Персонаж"), passages: t("Проходы"), connections: t("Связи"), systems: t("Системы"), signatures: t("Сигнатуры") };
  let sort = "passages", direction = -1, scores = [], cursor, request, updateTimer;
  const active = () => panel.isConnected && $("dialog").open && canEditMap();
  if (audit) {
    for (const label of [t("Время"), t("Автор"), t("Действие"), t("Подробности")]) titles.append(elem("th", "", label));
  } else {
    titles.append(elem("th", "", "№"));
    for (const [field, label] of Object.entries(columns)) {
      const th = elem("th");
      th.dataset.field = field;
      th.append(button(label, "", () => {
        direction = sort === field ? -direction : field === "name" ? 1 : -1;
        sort = field;
        drawScores();
      }));
      titles.append(th);
    }
  }
  function drawScores() {
    for (const th of titles.querySelectorAll("[data-field]")) {
      th.setAttribute("aria-sort", th.dataset.field !== sort ? "none" : direction > 0 ? "ascending" : "descending");
    }
    const names = new Intl.Collator(locale(), { numeric: true, sensitivity: "base" });
    scores.sort((a, b) => direction * (sort === "name" ? names.compare(a.name, b.name) : a[sort] - b[sort])
      || names.compare(a.name, b.name));
    body.replaceChildren();
    scores.forEach((score, i) => {
      const row = body.insertRow();
      row.append(elem("td", "source", String(i + 1)), reportPilot(score.name, score.id));
      for (const field of ["passages", "connections", "systems", "signatures"]) {
        row.append(elem("td", score[field] ? "" : "zero", number.format(score[field])));
      }
    });
  }
  function drawEvents(page, append) {
    if (!append) body.replaceChildren();
    for (const entry of page.events) {
      const row = body.insertRow();
      const when = new Date(entry.at * 1000);
      const time = elem("time", "", when.toLocaleString(locale()).replace(", ", " "));
      time.dateTime = when.toISOString();
      row.insertCell().append(time);
      row.append(reportPilot(entry.actor, entry.actor_id), elem("td", "", eventNames[entry.event] || entry.event));
      const info = row.insertCell();
      if (entry.target) info.append(elem("strong", "", entry.target));
      const detail = describeEvent(entry);
      if (detail) info.append(elem("div", "", detail));
      if (entry.event === "link.collapse" && entry.details.link_id) {
        info.append(button(t("Проходы"), "button small", () => archivedPassages(entry)));
      }
    }
    cursor = page.next;
    more.hidden = !cursor;
  }
  async function load(before = null, silent = false) {
    if (!active()) return;
    request?.abort();
    const current = request = new AbortController();
    const query = new URLSearchParams(audit ? { category: filter.value } : { days: filter.value });
    if (before) query.set("before", before);
    if (!silent && !before) {
      scores = [];
      body.replaceChildren();
      more.hidden = true;
      panel.scrollTop = 0;
      message.hidden = false;
      message.textContent = t("Загрузка…");
    }
    more.disabled = true;
    try {
      const { body: data } = await api(mapUrl(audit ? "/audit?" : "/activity?") + query, { signal: current.signal });
      if (!active() || current.signal.aborted) return;
      if (audit) drawEvents(data, before);
      else { scores = data; drawScores(); }
      message.hidden = Boolean(body.rows.length);
      message.textContent = audit ? t("Действий пока нет.") : t("За этот период активности нет.");
    } catch (error) {
      if (!current.signal.aborted && active()) {
        message.hidden = false;
        message.textContent = error.message;
      }
    } finally {
      if (request === current) { more.disabled = false; request = null; }
    }
  }
  // Do not move the rows under someone reading older pages.
  panel.addEventListener("map-update", () => {
    if (updateTimer) return;
    updateTimer = setTimeout(() => {
      updateTimer = null;
      if (!active()) return;
      if (request) panel.dispatchEvent(new Event("map-update"));
      else if (!audit || !panel.scrollTop && body.rows.length <= 50) load(null, true);
    }, 1200);
  });
  $("dialog").addEventListener("close", () => { clearTimeout(updateTimer); request?.abort(); }, { once: true });
  filter.addEventListener("change", () => load());
  load();
}

function deletionsDialog() {
  const map = state.mapId;
  const path = mapUrl("/node-deletions");
  const box = openDialog(t("Удалённые системы"));
  const list = elem("div", "data-list dialog-list deletions");
  list.addEventListener("map-update", ({ detail }) => {
    if (detail.nodesChanged) deletionsDialog();
  });
  const note = elem("p", "dialog-note", t("Загрузка…"));
  const more = button(t("Показать ещё"), "button small", loadPage);
  let before = null;
  more.hidden = true;
  box.append(note, list, more);

  async function loadPage() {
    more.disabled = true;
    try {
      const { body: entries } = await api(path + (before === null ? "" : "?before=" + before));
      if (!list.isConnected) return;
      note.className = "dialog-note";
      note.textContent = t("Системы ещё не удалялись.");
      note.hidden = entries.length > 0 || before !== null;
      for (const entry of entries) {
        const names = entry.systems.map(system => system.name).join(", ");
        const timestamp = dateTime.format(entry.deleted_at * 1000);
        const reason = entry.cut === "time" ? t("Дыра истекла по времени") : entry.cut ? t("Схлопывание по массе") : entry.deleted_by;
        const item = row(names, [timestamp, reason].filter(Boolean).join(" · "));
        item.classList.add("deletion-row");
        const pending = entry.systems.filter((system) => !system.restored).length;
        const restored = elem("span", "source", t("Восстановлено"));
        if (pending) {
          const label = pending < entry.systems.length ? t("Восстановить ") + pending : t("Восстановить");
          const undo = button(label, "button small", async () => {
            undo.disabled = true;
            try {
              await restoreDeletion(path, map, entry.id);
              undo.replaceWith(restored);
            } catch (error) {
              note.hidden = false;
              note.className = "form-error";
              note.textContent = error.message;
              undo.disabled = false;
            }
          });
          item.append(undo);
        } else {
          item.append(restored);
        }
        list.append(item);
      }
      if (entries.length) before = entries.at(-1).id;
      more.textContent = t("Показать ещё");
      more.hidden = entries.length < 30;
    } catch (error) {
      note.hidden = false;
      note.className = "form-error";
      note.textContent = error.message;
      more.textContent = t("Повторить");
      more.hidden = false;
    } finally {
      more.disabled = false;
    }
  }

  loadPage();
}

function revealSystem(id) {
  if (!state.layout.points.has(id)) {
    const roots = nodeById(id)?.origins ?? [];
    openChain(roots.length && roots.every(root => state.hiddenChains.has(root)) ? roots[0] : null, { type: "node", id });
  }
  focusSystem(id, true);
}

function nodeDialog(node) {
  const box = openDialog(node ? t("Настройки системы") : t("Добавить систему"), { floating: Boolean(node) });
  const map = state.mapId;
  const path = mapUrl(node ? "/nodes/" + node.id : "/nodes");
  const fields = () => [["label", alias], ["custom_label", label], ["description", description]];
  const { form, finish } = dialogForm(box, node ? t("Сохранить") : t("Добавить"), async () => {
    const body = {};
    for (const [key, control] of fields()) {
      const value = control.value.trim();
      if (value !== (node?.[key] || "")) body[key] = value;
    }
    if (node && !Object.keys(body).length) return;
    if (!node) {
      body.system_id = (await resolveSystem(name.value, state.map.nodes)).id;
      if (!$("dialog").open || !form.isConnected || state.mapId !== map) return;
      if (nodeById(body.system_id)) return revealSystem(body.system_id);
    }
    let conflict;
    try {
      await api(path, { method: node ? "PATCH" : "POST", body });
    } catch (error) {
      // Another editor may have added the system since our last snapshot.
      if (node || error.status !== 409) throw error;
      conflict = error;
    }
    if (state.mapId !== map) return;
    await refreshAfterEdit();
    if (node || state.mapId !== map) return;
    if (nodeById(body.system_id)) revealSystem(body.system_id);
    else if (conflict) throw conflict;
  });
  form.classList.add("system-settings");
  let name;
  if (!node) {
    name = field(form, t("Название или ID системы"), input("", { required: true, maxLength: 64, autocomplete: "off" }));
    systemSuggestions(name);
  }
  const alias = systemTextField(form, t("Своё имя"), node?.label, node?.name, 48, "↺", t("Сбросить имя"));
  const label = systemTextField(form, t("Своя метка"), node?.custom_label, "", 12, "×", t("Удалить метку"));
  const description = field(form, t("Описание"), Object.assign(elem("textarea"), {
    value: node?.description || "", maxLength: 4000, rows: 7, placeholder: t("Добавьте описание…"),
  }));
  if (node) form.addEventListener("map-update", () => {
    const next = nodeById(node.id);
    if (!next) {
      $("dialog").close();
      notify(t("Система удалена с карты."));
      return;
    }
    // Preserve local drafts, update only fields that were untouched.
    for (const [key, control] of fields()) {
      if (next[key] === node[key] || control.value !== (node[key] || "")) continue;
      control.value = next[key] || "";
      control.dispatchEvent(new Event("input"));
    }
    node = next;
  });
  finish();
  // Chain numbers are typed far more often than custom names.
  (name || label).focus();
}

function systemTextField(form, title, value, placeholder, maxLength, icon, resetLabel) {
  const control = input(value || "", { maxLength, placeholder: placeholder || "" });
  const reset = button(icon, "system-field-reset", () => {
    control.value = "";
    updateReset();
    control.focus();
  });
  reset.title = resetLabel;
  reset.setAttribute("aria-label", resetLabel);
  const updateReset = () => { reset.disabled = !control.value; };
  control.addEventListener("input", updateReset);
  const wrapper = elem("div", "system-field");
  field(wrapper, title, control);
  wrapper.append(reset);
  form.append(wrapper);
  updateReset();
  return control;
}

let wormholeTypesRequest;

function loadWormholeTypes() {
  wormholeTypesRequest ??= api("/wormhole-types.json").then(({ body }) => body).catch((error) => {
    wormholeTypesRequest = null;
    throw error;
  });
  return wormholeTypesRequest;
}

function choiceGroup(form, name, title, values, selected, colors) {
  const group = elem("fieldset", "link-choices");
  group.append(elem("legend", "", title));
  const row = elem("div", "link-choice-row");
  for (const [value, text] of Object.entries(values)) {
    const label = elem("label", "link-choice");
    if (colors?.[value]) label.style.setProperty("--choice-ink", colors[value]);
    label.append(input(value, { type: "radio", name, checked: value === selected }), elem("span", "", text));
    row.append(label);
  }
  group.append(row);
  form.append(group);
  return group;
}

function describeLinkChoice(control, description) {
  control.setAttribute("aria-label", description);
  control.parentElement.title = description;
}

const pendingLinkSettings = new Map();

function linksBetween(a, b) {
  return state.map.links.filter(link => link.lifetime !== "closed" &&
    ((link.a === a && link.b === b) || (link.a === b && link.b === a)));
}

async function linkOptions(a, b) {
  return (await api(mapUrl("/link-options?") + new URLSearchParams({ a, b }))).body;
}

function linkTargetDialog(a) {
  const map = state.mapId;
  const box = openDialog(t("Связь из ") + systemName(a));
  const { form, finish } = dialogForm(box, t("Соединить"), async () => {
    const query = fieldB.value.trim().toLowerCase();
    const nodes = state.map.nodes;
    let target = nodes.find(node => node.name.toLowerCase() === query || String(node.id) === query);
    if (!target && query) {
      const aliases = nodes.filter(node => node.label?.toLowerCase() === query);
      if (aliases.length > 1) throw new Error(t("Имя повторяется. Укажите название системы или ID."));
      target = aliases[0];
    }
    target ||= await resolveSystem(query);
    const b = target.id;
    if (state.mapId !== map || !form.isConnected || !$("dialog").open) return;
    if (a === b) throw new Error(t("Выберите другую систему."));
    if (!nodeById(a)) throw new Error(t("Исходная система удалена с карты."));
    if (linksBetween(a, b).length) return linkDialog(null, { a, b });
    if (!isWormhole(nodeById(a)) && !isWormhole(target)) {
      const options = await linkOptions(a, b);
      if (state.mapId !== map || !form.isConnected || !$("dialog").open) return;
      if (options.gate !== false) return linkDialog(null, { a, b, target, options });
    }
    const { body: id } = await api(mapUrl("/links"), { method: "POST", body: {
      a, b, ensure_target: !nodeById(b), direction: "outbound", code: "", signature: "",
      kind: "unknown", lifetime: "unknown", mass_state: "fresh",
    } });
    if (state.mapId !== map) return;
    await refreshAfterEdit();
    if (state.mapId === map && linkById(id)) select("link", id);
  });
  const fieldB = field(form, isWormhole(nodeById(a)) ? t("Сторона K162") : t("Система назначения"), input("", {
    required: true, maxLength: 64, autocomplete: "off", placeholder: t("Название, своё имя или ID системы"),
  }));
  systemSuggestions(fieldB, a);
  finish();
  fieldB.focus();
}

function linkDialog(link, endpoints, origin) {
  const box = link ? openLinkSettings(link, origin) : openDialog(t("Добавить связь"));
  const dismiss = link ? () => closeContextMenu(true) : undefined;
  const map = state.mapId;
  const path = mapUrl(link ? "/links/" + link.id : "/links");
  let initialGate = link?.kind === "gate";
  let initialCode = initialGate ? "" : wormholeCode(link?.code);
  const initialSide = link ? (k162End(link) >= 0 ? link.direction : "") : "outbound";
  const { a, b } = link || endpoints;
  const fixedMedium = nodeById(a)?.class === "C1" || (nodeById(b) || endpoints?.target)?.class === "C1";
  const initialLifetime = initialGate || link?.auto_lifetime ? "unknown" : link?.lifetime || "unknown";
  const errorBox = elem("p", "form-error");
  errorBox.hidden = true;
  errorBox.setAttribute("role", "alert");
  let removal, cancelRemoval, remove;
  let catalog, pairOptions;
  let catalogLoading = true;

  const saveMass = button("Save Mass", "button save-mass-label", async () => {
    const marked = saveMass.ariaPressed !== "true";
    saveMass.ariaPressed = String(marked);
    if (!link) return;
    saveMass.disabled = true;
    try {
      await saveSettings({ save_mass: marked });
    } finally {
      saveMass.disabled = false;
    }
  });
  saveMass.ariaPressed = String(Boolean(link?.save_mass));
  saveMass.prepend(elem("i", "map-card-lock"));
  saveMass.title = t("Беречь массу червоточины");
  const { form, submit, finish } = link
    ? { form: elem("form", "dialog-form"), finish: finishSettings }
    : dialogForm(box, t("Добавить"), addLink, saveMass);
  if (link) {
    box.append(form);
    form.addEventListener("submit", (event) => event.preventDefault());
  }

  const destination = endpoints?.target?.name || systemName(b);
  if (!link) form.append(elem("p", "dialog-note link-endpoints", systemName(a) + " ↔ " + destination));
  const parallelNote = elem("p", "dialog-note parallel-note");
  let existing = 0;
  if (!link) form.append(parallelNote);
  const mode = choiceGroup(form, "linkMode", t("Соединение"),
    { gate: t("Ворота"), wormhole: "WH" }, initialGate ? "gate" : "wormhole");
  describeLinkChoice(mode.querySelector('[value="wormhole"]'), t("WH · Червоточина"));
  const conditions = elem("div", "link-conditions");
  const direction = choiceGroup(conditions, "direction", t("Сторона K162"),
    { inbound: "A", outbound: "B" }, initialSide);
  const sideA = direction.querySelector('[value="inbound"]');
  const sideB = direction.querySelector('[value="outbound"]');
  const typeSummary = elem("div", "link-type-summary");
  typeSummary.setAttribute("aria-live", "polite");
  conditions.append(typeSummary);

  const timeChoices = { unknown: t("Авто"), ...eolTimes, under_4_5h: t("4,5 ч"), under_12h: t("12 ч"), under_16h: t("16 ч"),
    under_24h: t("24 ч"), under_48h: t("48 ч"), expired: lifetimes.expired };
  const time = choiceGroup(conditions, "lifetime", t("Осталось времени"), timeChoices, initialLifetime, timeChoiceInk);
  for (const control of time.querySelectorAll("input")) {
    const label = control.value === "unknown" ? t("Авто · По типу дыры с первого обнаружения")
      : control.value === "expired" ? t("Expired · До ближайшего получасового тика Tranquility") : lifetimes[control.value];
    describeLinkChoice(control, label.startsWith("<") ? t("Осталось меньше ") + label.slice(1) : label);
  }
  const massState = choiceGroup(conditions, "massState", t("Состояние массы"),
    { critical: "Verge", reduced: "Half", fresh: t("Норма") }, initialGate || !link ? "fresh" : link.mass_state, massChoiceInk);
  function syncMassChoices() {
    const ask = Boolean(link?.mass?.ask);
    const legend = massState.querySelector("legend");
    legend.textContent = t("Состояние массы") + (ask ? t(" · проверьте в игре") : "");
    legend.classList.toggle("variable", ask);
    // Leave an estimate unselected, so that confirming it is also one click.
    for (const control of massState.querySelectorAll("input")) {
      if (ask) control.checked = false;
      describeLinkChoice(control, massBadges[control.value] + " · " + masses[control.value]);
    }
  }
  syncMassChoices();
  const size = choiceGroup(conditions, "size", t("Размер корабля"), shipSizeChoices, link && linkShipSize(link));
  const sizeInputs = [...size.querySelectorAll("input")];
  let sizeCleared = false, sizeTouched = false;
  for (const control of sizeInputs) {
    control.type = "checkbox";
    describeLinkChoice(control, shipSizes[control.value] + t(" · Повторное нажатие снимает выбор"));
  }
  const selectedSize = () => fixedMedium ? "medium" : sizeInputs.find(input => input.checked)?.value;
  function setSize(value) {
    for (const input of sizeInputs) input.checked = input.value === value;
  }
  form.append(conditions);
  if (link) {
    form.addEventListener("map-update", syncLink);
    massState.addEventListener("change", (event) => saveSettings({ mass_state: event.target.value }));
  }
  time.addEventListener("change", (event) => {
    syncDetails();
    if (link) saveSettings({ lifetime: event.target.value });
  });

  function syncLink() {
    if (!form.isConnected || pendingLinkSettings.has(path)) return;
    const next = linkById(link.id);
    if (!next) return closeContextMenu();
    link = next;
    initialGate = link.kind === "gate";
    initialCode = initialGate ? "" : wormholeCode(link.code);
    sizeTouched = false;
    sizeCleared = link.kind === "unknown" && !initialCode && !link.max_jump_t;
    setSize(linkShipSize(link));
    const values = { linkMode: initialGate ? "gate" : "wormhole", direction: link.direction,
      lifetime: link.auto_lifetime ? "unknown" : link.lifetime, massState: initialGate ? "fresh" : link.mass_state };
    for (const control of form.querySelectorAll('input[type="radio"]')) {
      control.checked = control.value === values[control.name];
    }
    syncMassChoices();
    saveMass.ariaPressed = String(link.save_mass);
    refreshOptions();
  }

  function possibleCodes() {
    const side = form.elements.direction.value;
    return pairOptions?.[side] || [];
  }

  function shipSizeFor(code) {
    return shipSizeByMass[catalog?.[code] ?? (code === initialCode ? link?.max_jump_t : null)];
  }

  function automaticSize() {
    if (sizeTouched || initialCode || (link && !initialGate && !link.auto_size)) return null;
    return pairOptions?.default_kind?.[form.elements.direction.value || "unknown"];
  }

  function connectionValues() {
    if (form.elements.linkMode.value === "gate") return { code: "GATE", direction: "unknown", kind: "gate" };
    const side = form.elements.direction.value || "unknown";
    const chosenSize = selectedSize();
    const allowed = possibleCodes();
    const matches = allowed.filter((code) => fixedMedium || !chosenSize || shipSizeFor(code) === chosenSize);
    const autoSize = automaticSize();
    const code = matches.includes(initialCode) ? initialCode
      : !autoSize && chosenSize && matches.length === 1 ? matches[0] : "";
    return { code, direction: side, kind: code || autoSize ? "unknown" : chosenSize || "unknown" };
  }

  function syncDetails() {
    const gate = form.elements.linkMode.value === "gate";
    conditions.hidden = gate;
    saveMass.hidden = gate;
    const allowed = possibleCodes();
    const availableSizes = new Set(allowed.map(shipSizeFor));
    const restrictSizes = allowed.length > 0 && !availableSizes.has(undefined);
    availableSizes.add("medium");
    const preferred = automaticSize();
    size.querySelector("legend").textContent = preferred ? t("Размер корабля · авто") : t("Размер корабля");
    if (preferred) {
      availableSizes.add(preferred);
      setSize(preferred);
    }
    for (const control of sizeInputs) {
      control.parentElement.hidden = restrictSizes && !availableSizes.has(control.value);
      if (control.parentElement.hidden) control.checked = false;
    }
    if (fixedMedium) setSize("medium");
    else if (!sizeCleared && !selectedSize() && allowed.length === 1 && restrictSizes &&
      (!link || link.direction !== form.elements.direction.value)) setSize(shipSizeFor(allowed[0]));
    const { code, direction: side } = connectionValues();
    size.hidden = fixedMedium || (allowed.length === 1 && availableSizes.size === 1);
    const chosen = selectedSize();
    const matches = allowed.filter(item => shipSizeFor(item) === (chosen || pairOptions?.default_kind?.[side] || "large"));
    const inferred = !chosen && allowed.length === 1 ? allowed[0] : matches.length === 1 ? matches[0] : "";
    const displayCode = code || (!pairOptions || side === "unknown" ? initialCode : inferred);
    const limit = catalog?.[displayCode] ?? (displayCode && displayCode === initialCode ? link?.max_jump_t : null);
    const amount = fixedMedium ? Math.min(62000, limit ?? 62000) : limit;
    const candidates = side === "unknown" && pairOptions
      ? [...pairOptions.inbound, ...pairOptions.outbound] : allowed;
    const compatible = candidates.filter(item => !chosen || shipSizeFor(item) === chosen);
    const selectedCode = code || (!pairOptions || side === "unknown" ? initialCode : "");
    const range = wormholeMassRange(link, selectedCode, compatible, pairOptions?.total_mass_t)
      ?? (!pairOptions || catalogLoading ? link?.mass_range_t : null);
    typeSummary.textContent = [displayCode, size.hidden && shipSizeChoices[chosen],
      amount != null && formatTonnes(amount) + t(" за проход")].filter(Boolean).join(" · ");
    if (!gate && chosen && matches.length > 1) {
      typeSummary.replaceChildren();
      for (const item of matches) {
        const option = button(item, "button small", () => {
          initialCode = item;
          syncDetails();
          if (link) saveSettings({ code: item, direction: side });
        });
        option.ariaPressed = String(item === code);
        typeSummary.append(option);
      }
    }
    if (range) {
      const [min, max] = range;
      const varies = min !== max;
      const capacity = elem("span", "hole-capacity", varies ? massRangeLabel(range) : t("Всего ") + compactTonnes(min));
      if (varies) capacity.classList.add("variable");
      capacity.title = t("Начальная масса червоточины · ") + formatTonnes(min) +
        (varies ? " – " + formatTonnes(max) + t("\nУточните сторону K162, размер или тип дыры") : "");
      typeSummary.append(capacity);
    }
    const auto = form.elements.lifetime.value === "unknown";
    const bounds = auto
      ? wormholeLifetime(selectedCode, compatible, pairOptions?.lifetime_minutes, link?.first_seen_at ?? linkNow())
        ?? (link?.auto_lifetime && link.lifetime_window)
      : !link?.auto_lifetime && link?.lifetime === form.elements.lifetime.value && link?.lifetime_window;
    const legend = time.querySelector("legend");
    updateLifetimeLabel(legend, bounds);
    const varies = variableTime(bounds);
    legend.classList.toggle("variable", varies);
    legend.classList.toggle("show-alert", varies && (!range || range[0] === range[1]));
    legend.title = varies ? t("Срок жизни варьируется. EOL по раннему сроку, удаление на первом тике после позднего.")
      : auto ? t("Срок жизни от первого обнаружения") : t("Ручная оценка");
    typeSummary.hidden = gate || !typeSummary.hasChildNodes();
  }

  function refreshOptions() {
    const gate = pairOptions?.gate;
    mode.hidden = !initialGate && (gate === undefined || gate === false);
    const gateOption = mode.querySelector('[value="gate"]');
    gateOption.disabled = gate !== true && !initialGate;
    mode.disabled = !pairOptions;
    direction.disabled = !pairOptions || catalogLoading;
    size.disabled = fixedMedium || direction.disabled;
    if (submit) submit.disabled = !pairOptions;
    syncDetails();
  }

  function showError(message) {
    if (form.isConnected) {
      errorBox.textContent = message;
      errorBox.hidden = !message;
    } else if (message) notify(message);
  }

  async function saveSettings(fields) {
    showError("");
    const previous = pendingLinkSettings.get(path);
    const request = (previous || Promise.resolve()).catch(() => {})
      .then(() => api(path, { method: "PATCH", body: fields }));
    pendingLinkSettings.set(path, request);
    try {
      await request;
    } catch (error) {
      if (fields.save_mass !== undefined) saveMass.ariaPressed = String(!fields.save_mass);
      showError(error.message);
    } finally {
      if (pendingLinkSettings.get(path) === request) {
        pendingLinkSettings.delete(path);
        if (state.mapId === map) {
          await refreshAfterEdit();
          syncLink();
        }
      }
    }
  }

  function changeTopology(event) {
    // A gate has no K162 end. Switching to WH immediately saves A → B,
    // with the same editable destination as a newly drawn connection.
    if (event.target.name === "linkMode" && event.target.value === "wormhole" && !form.elements.direction.value) {
      sideB.checked = true;
    }
    syncDetails();
    if (!link) return;
    const { code, direction: side, kind } = connectionValues();
    if (code === "GATE") saveMass.ariaPressed = "false";
    if (code !== "GATE" && side === "unknown") {
      if (!initialGate && event.target.name === "size") saveSettings({ kind, code: "" });
      return;
    }
    if (link.auto_size && automaticSize() && !code) return saveSettings({ direction: side });
    const fields = { code, direction: side };
    if (!code) fields.kind = kind;
    saveSettings(fields);
  }

  async function addLink() {
    if (a === b) throw new Error(t("Выберите две разные системы."));
    const { code, direction: side, kind } = connectionValues();
    const gate = code === "GATE";
    if (!gate && side === "unknown") throw new Error(t("Укажите систему со стороной K162."));
    const { massState, lifetime } = form.elements;
    let result;
    try {
      result = await api(path, { method: "POST", body: { a, b, code, direction: side, kind, signature: "",
        ensure_target: Boolean(endpoints.target) && !nodeById(b),
        size_cleared: sizeCleared, expected_links: existing, save_mass: !gate && saveMass.ariaPressed === "true",
        lifetime: gate ? "unknown" : lifetime.value || "unknown",
        mass_state: gate ? "unknown" : massState.value } });
    } catch (error) {
      if (error.status === 409 && state.mapId === map) {
        await refreshAfterEdit();
        if (state.mapId === map) updateParallelNote();
      }
      throw error;
    }
    if (state.mapId === map) await refreshAfterEdit();
    if (state.mapId === map && linkById(result.body)) select("link", result.body);
  }

  function updateParallelNote() {
    existing = linksBetween(a, b).length;
    parallelNote.hidden = !existing;
    parallelNote.textContent = t("Между системами уже есть ") + countText(existing, [t("связь"), t("связи"), t("связей")]) + ".";
    submit.textContent = existing ? t("Добавить ещё одну") : t("Добавить");
  }

  function nameSide(control, name, node) {
    const text = control.nextElementSibling;
    text.replaceChildren(name);
    if (!node?.class) return;
    const tag = elem("b", "link-side-class", systemDetail(node));
    tag.style.setProperty("--class-ink", systemClassInk[node.class] || "inherit");
    text.append(tag);
  }

  async function checkPair() {
    if (!link) updateParallelNote();
    pairOptions = null;
    refreshOptions();
    nameSide(sideA, systemName(a), nodeById(a));
    nameSide(sideB, destination, nodeById(b) || endpoints?.target);
    if (a === b) return;
    try {
      const body = endpoints?.options || await linkOptions(a, b);
      if (!form.isConnected || state.mapId !== map) return;
      pairOptions = body;
      if (!link && body.gate && !linksBetween(a, b).some(other => other.kind === "gate")) {
        form.elements.linkMode.value = "gate";
      }
      if (body.gate === null) showError(t("Не удалось проверить ворота. Откройте настройки ещё раз."));
      refreshOptions();
    } catch {
      if (!form.isConnected || state.mapId !== map) return;
      showError(t("Не удалось проверить возможные типы связи для этой пары."));
    }
  }

  mode.addEventListener("change", changeTopology);
  direction.addEventListener("change", changeTopology);
  size.addEventListener("change", event => {
    if (fixedMedium) return;
    sizeTouched = true;
    sizeCleared = !event.target.checked;
    setSize(event.target.checked ? event.target.value : null);
    initialCode = "";
    changeTopology(event);
  });
  loadWormholeTypes().then((types) => {
    if (!form.isConnected) return;
    catalog = types;
    catalogLoading = false;
    refreshOptions();
  }).catch(() => {
    if (!form.isConnected) return;
    catalogLoading = false;
    refreshOptions();
    showError(t("Справочник типов недоступен."));
  });

  function finishSettings() {
    remove = button(t("Разорвать связь"), "button danger", () => {
      form.hidden = true;
      removal.hidden = false;
      cancelRemoval.focus({ preventScroll: true });
    });
    const actions = elem("div", "dialog-actions");
    actions.append(saveMass, remove);
    form.append(actions);
    cancelRemoval = button(t("Отмена"), "button quiet", () => {
      removal.hidden = true;
      form.hidden = false;
      remove.focus({ preventScroll: true });
    });
    const confirmation = dialogForm(box, t("Разорвать"), async () => {
      await pendingLinkSettings.get(path)?.catch(() => {});
      await api(path, { method: "DELETE" });
      if (state.mapId === map) await refreshAfterEdit();
    }, cancelRemoval, dismiss);
    removal = confirmation.form;
    removal.hidden = true;
    removal.append(elem("p", "dialog-note", t("Разорвать связь? Журнал проходов будет удалён.")));
    confirmation.finish();
  }
  form.append(errorBox);
  finish();
  checkPair();
  if (link) {
    placeContextMenu(box, linkSettingsPosition.x, linkSettingsPosition.y);
    box.querySelector(".link-settings-heading button").focus({ preventScroll: true });
  }
}

function passageDialog(link) {
  const box = openDialog(t("Записать проход"));
  const { form, finish } = dialogForm(box, t("Записать"), async () => {
    await api(mapUrl("/links/" + link.id + "/passages"), { method: "POST", body: {
      character_name: pilot.value, ship: ship.value, mass_t: Number(mass.value), outbound: direction.value === "out",
    } });
    await refreshAfterEdit();
  });
  const pilot = field(form, t("Пилот"), input("", { required: true, maxLength: 64 }));
  autocomplete(pilot, { local: () => state.map.pilots, pilot: true });
  const ship = field(form, t("Корабль"), input("", { required: true, maxLength: 64 }));
  const mass = field(form, t("Оценка массы, т"), input("", { type: "number", required: true, min: 1, max: 1000000000, step: 1 }));
  const direction = field(form, t("Направление"), choose({
    out: systemName(link.a) + " → " + systemName(link.b), in: systemName(link.b) + " → " + systemName(link.a),
  }, "out"));
  pilot.addEventListener("change", () => {
    const found = state.map.pilots.find((entry) => entry.name.toLowerCase() === pilot.value.trim().toLowerCase());
    if (found?.ship) ship.value = found.ship;
    if (found?.ship_mass_t) mass.value = found.ship_mass_t;
  });
  form.append(elem("p", "dialog-note", t("Для отслеживаемых кораблей подставляется базовая масса корпуса. Уточните оценку с учётом фита и активных модулей.")));
  finish();
  pilot.focus();
}

async function runAction(action, control) {
  if (control) control.disabled = true;
  try { await action(); } catch (error) { notify(error.message); }
  finally { if (control) control.disabled = false; }
}

// Keep the controls and their listeners when another dialog replaces the body.
const mapSettings = $("map-settings");
const deleteMapActions = $("delete-map-actions");
const policyError = mapSettings.querySelector(".form-error");
const policies = mapSettings.querySelectorAll("input");
const requiredTrackingLabel = mapSettings.querySelector('[name="require_tracking"]').labels[0].textContent;
for (const control of policies) {
  const key = control.name;
  control.addEventListener("change", async () => {
    const map = state.mapId;
    control.disabled = true;
    policyError.hidden = true;
    try {
      await api(mapUrl("/visibility"), { method: "PUT", body: { [key]: control.checked } });
      if (state.mapId === map) await refreshAfterEdit();
    } catch (error) {
      if (state.mapId === map) {
        policyError.textContent = error.message;
        policyError.hidden = false;
      }
    } finally {
      control.disabled = false;
      control.checked = Boolean(state.map?.[key]);
    }
  });
}

function syncMapSettings() {
  deleteMapActions.hidden = state.map.creator !== state.me.user.id;
  for (const control of policies) {
    if (!control.disabled) control.checked = state.map[control.name];
  }
}
mapSettings.addEventListener("map-update", syncMapSettings);
$("map-settings-button").addEventListener("click", () => {
  if (!state.map || !canAdmin()) return;
  policyError.hidden = true;
  syncMapSettings();
  openDialog(t("Настройки карты · ") + state.map.name, { child: mapSettings });
});

$("delete-map").addEventListener("click", () => {
  if (state.map?.creator !== state.me.user.id) return;
  const map = state.mapId;
  const path = mapUrl();
  const box = openDialog(t("Удалить карту «") + state.map.name + t("»?"));
  const cancel = button(t("Отмена"), "button quiet", () => $("map-settings-button").click());
  const { form, finish, submit } = dialogForm(box, t("Удалить карту"), async () => {
    if (state.mapId !== map || state.map?.creator !== state.me.user.id) return;
    await api(path, { method: "DELETE" });
    if (state.mapId === map) await switchMap(null);
    await loadMapList();
    notify(t("Карта удалена."));
  }, cancel);
  submit.className = "button danger";
  form.append(elem("p", "dialog-note", t("Все участники потеряют доступ. Системы, связи и история карты будут удалены без возможности восстановления.")));
  finish();
  cancel.focus();
});

function accessDialog() {
  if (!state.map || !canAdmin()) return;
  const box = openDialog(t("Доступ к карте · ") + state.map.name);
  const path = mapUrl("/members");
  const directory = mapUrl("/directory");
  const corporations = mapUrl("/corporations/");
  const chainPath = mapUrl("/chain-access");
  let pendingGuest = null;
  const pins = () => {
    const order = new Map(state.map.chain_order.map((id,i) => [id,i]));
    return state.map.nodes.filter(n => n.pinned).sort((a,b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  };
  const panel = elem("section", "access-list");
  const search = input("", { type: "search", placeholder: t("Полное имя персонажа, корпорации или ID"), maxLength: 100, autocomplete: "off" });
  search.setAttribute("aria-label", t("Найти персонажа или корпорацию EVE"));
  const results = elem("div", "access-results");
  results.setAttribute("aria-live", "polite");
  const list = elem("div", "access-rows");
  const scroll = elem("div", "access-scroll");
  scroll.append(results, list);
  panel.append(search, scroll);
  const settings = elem("dialog");
  settings.id = "guest-settings";
  const details = elem("div", "chain-grants");
  const error = elem("div", "form-error");
  error.setAttribute("role", "alert");
  error.hidden = true;
  settings.append(dialogHeading(settings, ""), details, error);
  box.append(panel, settings);
  $("dialog").addEventListener("close", () => settings.close(), { once: true });
  settings.addEventListener("close", () => {
    if (active() && !settings.open) {
      list.querySelector('[data-key="' + settings.dataset.key + '"] .chain-permissions')?.focus({ preventScroll: true });
    }
  });
  const key = item => item.kind + ":" + item.id;
  const active = () => panel.isConnected && $("dialog").open && canAdmin();
  let granted = new Map(), timer, lookup, revision = 0, last;
  function filterGrants() {
    const term = search.value.trim().toLowerCase();
    for (const row of list.querySelectorAll(".access-row")) {
      const item = granted.get(row.dataset.key);
      const rank = matchRank(term, item.name, item.id);
      row.hidden = rank === 3;
      row.style.order = rank - 3;
      if (!row.hidden) highlightMatch(row.querySelector(".truncate"), item.name, term);
    }
  }
  function person(item) {
    const corp = item.kind === "corporation";
    const line = elem("div", "access-row");
    const name = highlightMatch(elem("span", "truncate"), item.name, search.value.trim().toLowerCase());
    name.title = item.name + " · " + item.id;
    line.append(pilotPopupIcon(corp ? "corporation" : "portrait", item.id), name);
    if (corp) line.append(elem("small", "", t("Корпорация")));
    return line;
  }
  function chainButton(item) {
    const roots = pins();
    const count = roots.filter(root => item.chains?.[root.id]).length;
    const toggle = button((count ? count + "/" + roots.length + " " : "") + "⚙", "button small chain-permissions", () => chainSettings(item));
    toggle.title = t("Доступ к цепочкам") + " · " + item.name;
    toggle.setAttribute("aria-label", toggle.title);
    toggle.setAttribute("aria-haspopup", "dialog");
    return toggle;
  }
  function chainSettings(item) {
    if (item?.role !== "guest") return settings.close();
    const roots = pins();
    const focus = document.activeElement?.dataset.grant;
    const top = settings.open ? details.scrollTop : 0;
    settings.dataset.key = key(item);
    settings.querySelector("h2").textContent = t("Доступ к цепочкам") + " · " + item.name;
    error.hidden = true;
    details.replaceChildren();
    if (!roots.length) details.append(elem("small", "", t("Закрепите систему в её меню.")));
    for (const root of roots) {
      const row = elem("div", "grant-row");
      const label = root.label || root.name;
      const name = elem("span", "truncate", label);
      name.title = root.name;
      const group = elem("div", "grant-buttons");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", label);
      const selected = item.chains?.[root.id] ?? "none";
      for (const [permission, text] of Object.entries(chainPermissions)) {
        const choice = button(text, "", async () => {
          if (selected === permission || group.getAttribute("aria-busy") === "true") return;
          error.hidden = true;
          group.setAttribute("aria-busy", "true");
          try {
            await api(chainPath, { method: "PUT", body: { id: item.id, kind: item.kind, origin: root.id, permission } });
            if (active()) await load();
          } catch (e) {
            if (settings.open && settings.dataset.key === key(item)) {
              error.textContent = e.message;
              error.hidden = false;
            } else notify(e.message);
          } finally { group.removeAttribute("aria-busy"); }
        });
        choice.setAttribute("aria-pressed", String(selected === permission));
        choice.dataset.grant = root.id + "-" + permission;
        group.append(choice);
      }
      row.append(name,group);
      details.append(row);
    }
    if (!settings.open) settings.showModal();
    details.scrollTop = top;
    if (focus) details.querySelector('[data-grant="' + focus + '"]')?.focus({ preventScroll: true });
  }
  function accessRow(item, adding) {
    const line = person(item);
    line.dataset.key = key(item);
    const corp = item.kind === "corporation";
    if (!corp && (item.creator || item.id === state.me.user.id)) {
      line.append(elem("small", "", item.creator ? t("Создатель") : roleNames[item.role]));
      return line;
    }
    const role = choose({ guest: roleNames.guest, viewer: roleNames.viewer, admin: roleNames.admin }, item.role || "guest");
    role.className = "member-role";
    role.setAttribute("aria-label", t("Роль для ") + item.name);
    const save = async () => {
      await api(path, { method: "PUT", body: { id: item.id, kind: item.kind, role: role.value } });
      if (role.value === "guest" && !settings.open) pendingGuest = key(item);
      if (adding && active()) {
        search.value = "";
        resetSearch();
        search.focus();
      }
    };
    const remove = () => api((corp ? corporations : path + "/") + item.id, { method: "DELETE" });
    const control = button(adding ? t("Добавить") : "×", adding ? "button small primary" : "icon-button", () => change(adding ? save : remove));
    control.title = (adding ? t("Добавить ") : t("Убрать из доступа ")) + item.name;
    control.setAttribute("aria-label", control.title);
    const change = action => runAction(async () => {
      role.disabled = control.disabled = true;
      try {
        await action();
        await refreshAfterEdit();
        if (active()) await load();
      } finally {
        if (!adding) role.value = item.role;
        role.disabled = control.disabled = false;
      }
    });
    if (!adding) role.addEventListener("change", () => change(save));
    if (item.role === "guest" && !adding) line.append(chainButton(item));
    line.append(role, control);
    return line;
  }
  async function load() {
    const current = ++revision;
    try {
      const { body } = await api(path);
      if (!active() || current !== revision) return;
      const signature = JSON.stringify([body, pins().map(node => [node.id,node.label])]);
      if (signature === last && !pendingGuest) return;
      last = signature;
      granted = new Map(body.map(item => [key(item), item]));
      list.replaceChildren(...body.map(item => accessRow(item, false)));
      if (settings.open || pendingGuest) {
        chainSettings(granted.get(settings.open ? settings.dataset.key : pendingGuest));
        pendingGuest = null;
      }
      if (body.some(item => item.kind === "corporation")) {
        list.append(elem("small", "", t("Личная роль приоритетнее. После её удаления действует доступ корпорации.")));
      }
      if (search.value) searchRecords();
      else filterGrants();
    } catch (error) {
      if (active() && current === revision) {
        last = null;
        settings.close();
        pendingGuest = null;
        list.replaceChildren(elem("p", "form-error", error.message));
      }
    }
  }
  function resetSearch() {
    filterGrants();
    clearTimeout(timer);
    lookup?.abort();
    results.replaceChildren();
  }
  function searchRecords(immediate = false) {
    resetSearch();
    const q = search.value.trim();
    if (q.length < 2) return;
    const term = q.toLowerCase();
    const rank = item => matchRank(term, item.name, item.id);
    const known = [...state.map.pilots, ...state.me.characters]
      .filter(p => p.id > 0 && rank(p) < 3)
      .map(p => ({ id: p.id, name: p.name, kind: "character" }));
    const show = (matches, hint) => {
      const unique = new Map([...matches, ...known].map(item => [key(item), item]));
      const rows = [...unique.values()].filter(item => !granted.has(key(item))).sort((a, b) => rank(a) - rank(b)).slice(0, 8)
        .map(item => accessRow(item, true));
      results.replaceChildren(...rows);
      if (hint && !list.querySelector(".access-row:not([hidden])")) results.append(elem("small", "", hint));
    };
    show([], t("Поиск в EVE…"));
    const request = lookup = new AbortController();
    timer = setTimeout(async () => {
      if (!active()) return;
      try {
        const { body } = await api(directory + "?" + new URLSearchParams({ q }), { signal: request.signal });
        if (active() && !request.signal.aborted) show(body, body.length || known.length ? "" : t("Нет совпадений. Введите полное имя или ID EVE."));
      } catch (error) {
        if (active() && !request.signal.aborted) show([], error.message);
      }
    }, immediate ? 0 : 450);
  }
  search.addEventListener("input", () => {
    scroll.scrollTop = 0;
    searchRecords();
  });
  search.addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); searchRecords(true); }
  });
  panel.addEventListener("map-update", () => load());
  load();
  search.focus();
}

function myCharacters() {
  const pilots = new Map(state.map?.pilots.map(pilot => [pilot.id, pilot]));
  return state.me.characters.map(character => {
    const pilot = pilots.get(character.id);
    return pilot && (pilot.seen_at || 0) > (character.seen_at || 0)
      ? { ...character, ...pilot, group: character.group, track_gates: character.track_gates, waypoint: character.waypoint } : character;
  });
}

function characterDetail(pilot) {
  const status = pilotStatus(pilot);
  const label = pilot.status === "revoked" ? t("Требуется повторная авторизация")
    : pilot.status === "pending" ? t("Ждём данных ESI") : pilotStatuses[status];
  const node = nodeById(pilot.system_id);
  const system = node && (node.label ? node.label + " (" + node.name + ")" : node.name);
  return [label, system && (status === "online" ? system : t("Последняя система: ") + system), pilot.ship]
    .filter(Boolean).join(" · ");
}

const accountOrder = new Intl.Collator(locale(), { numeric: true });

function characterGroups(characters) {
  const groups = new Map();
  for (const pilot of characters) {
    const name = pilot.group || "";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(pilot);
  }
  return [...groups].sort(([a], [b]) => Number(!a) - Number(!b) || accountOrder.compare(a, b));
}

const onlineCharacters = $("online-characters");
const characterNav = $("character-nav");
const characterStrip = $("character-strip");
const previousCharacters = $("characters-prev");
const nextCharacters = $("characters-next");

function updateCharacterArrows() {
  const { scrollLeft, scrollWidth, clientWidth } = characterStrip;
  previousCharacters.hidden = scrollLeft < 1;
  nextCharacters.hidden = scrollWidth - clientWidth - scrollLeft < 1;
}

function pageCharacters(forward) {
  const { left, right } = characterStrip.getBoundingClientRect();
  const inset = parseFloat(getComputedStyle(characterStrip).scrollPaddingInlineStart);
  const avatars = [...characterStrip.children];
  const target = forward
    ? avatars.find(item => item.getBoundingClientRect().right > right - inset + .5)
    : avatars.findLast(item => item.getBoundingClientRect().left < left + inset - .5);
  target?.scrollIntoView({ block: "nearest", inline: forward ? "start" : "end" });
}

previousCharacters.addEventListener("click", () => pageCharacters(false));
nextCharacters.addEventListener("click", () => pageCharacters(true));
characterStrip.addEventListener("scroll", updateCharacterArrows, { passive: true });
new ResizeObserver(updateCharacterArrows).observe(characterStrip);

const stripPreference = () => "holr.onlineCharacters." + state.me.user.id;
onlineCharacters.addEventListener("click", () => {
  localStorage.setItem(stripPreference(), String(onlineCharacters.getAttribute("aria-pressed") !== "true"));
  renderCharacters();
});
characterNav.addEventListener("wheel", event => {
  const strip = characterStrip;
  if (event.ctrlKey || event.deltaX || strip.scrollWidth <= strip.clientWidth) return;
  event.preventDefault();
  strip.scrollLeft += event.deltaY * (event.deltaMode ? 36 : 1);
}, { passive: false });

let portraitRequest = 0;
async function navigateToCharacter(id) {
  const request = ++portraitRequest;
  const pilot = myCharacters().find(entry => entry.id === id);
  if (!pilot) return;
  let system = pilot.system_id;
  // Tracked positions on this map are live. Other characters only refresh
  // periodically, so resolve their current or last known system on demand.
  if (!nodeById(system) || !state.map.pilots.some(p => p.id === id)) {
    const generation = state.generation;
    const selection = state.selection;
    const { body } = await api("/api/characters/" + id + "/location", { signal: AbortSignal.timeout(12000) });
    if (request !== portraitRequest || generation !== state.generation || selection !== state.selection) return;
    system = body.system_id;
    if (!system) return notify(pilot.name + t(" · Местоположение пока неизвестно"));
    if (!nodeById(system)) {
      if (!body.map_id) return notify(pilot.name + t(" · Системы нет на доступных картах"));
      if (body.map_id === state.mapId) await refreshAfterEdit();
      else await switchMap(body.map_id);
      if (request !== portraitRequest || state.mapId !== body.map_id) return;
      if (!nodeById(system)) return notify(pilot.name + t(" · Система недоступна на карте"));
    }
  }
  // Selecting first reveals systems outside the currently focused chain.
  select("node", system);
  focusSystem(system);
}

const shipPanel = $("pilot-ship");
const fitReturnKey = "holr.fitReturn.";
let shipHoverTimer;
let shipSave = Promise.resolve();

// EVE can return in another tab. Only keep the selected ship for the PKCE lifetime.
function takeFitRequest(request) {
  let match;
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(fitReturnKey)) continue;
    let pending;
    try { pending = JSON.parse(localStorage.getItem(key)); } catch {}
    if (!(pending?.expires > Date.now())) localStorage.removeItem(key);
    else if (request && key === fitReturnKey + request) {
      localStorage.removeItem(key);
      match = pending;
    }
  }
  return match;
}

function travelInputs(speed, mass, align, velocity) {
  const values = shipValues(speed.value, shipMass(mass.value) ?? mass.value);
  const decimal = field => Number(field.value.trim().replace(",", "."));
  if (!values || !(decimal(align) >= .01 && decimal(align) <= 3600) ||
      !(decimal(velocity) >= .01 && decimal(velocity) <= 1e6)) throw new Error(t("Проверьте параметры корабля."));
  return { ...values, align: decimal(align), velocity: decimal(velocity) };
}

function hideShipLater() {
  clearTimeout(shipHoverTimer);
  shipHoverTimer = setTimeout(() => {
    if (!shipPanel.matches(":hover, :focus-within") && !shipPanel.querySelector(":disabled[data-loading]")) shipPanel.hidePopover();
  }, 300);
}

function bindShipPanel(portrait, id) {
  portrait.setAttribute("aria-controls", shipPanel.id);
  portrait.addEventListener("pointerenter", event => {
    clearTimeout(shipHoverTimer);
    if (event.pointerType === "touch" || shipPanel.matches(":focus-within") ||
        document.querySelector(":popover-open:not(#pilot-ship)")) return;
    shipHoverTimer = setTimeout(() => showShip(id), 280);
  });
  portrait.addEventListener("pointerleave", hideShipLater);
  portrait.addEventListener("contextmenu", event => { event.preventDefault(); showShip(id, true); });
  portrait.addEventListener("keydown", event => {
    if (event.key === "ArrowDown") { event.preventDefault(); showShip(id, true); }
  });
  portrait.addEventListener("click", () => { clearTimeout(shipHoverTimer); shipPanel.hidePopover(); });
}

shipPanel.addEventListener("pointerenter", () => clearTimeout(shipHoverTimer));
shipPanel.addEventListener("pointerleave", hideShipLater);
window.addEventListener("resize", () => shipPanel.hidePopover());

function showShip(id, focus = false, fitResult = null) {
  const pilot = state.me.characters.find(c => c.id === id);
  const portrait = characterStrip.querySelector('[data-id="' + id + '"]');
  if (!pilot || (!portrait && !fitResult)) return;
  const item = pilot.ship_item_id;
  const type = pilot.ship_type_id;
  const hull = shipById.get(type);
  const identity = { ship_item_id: item, ship_type_id: type };
  const path = "/api/characters/" + id;
  const head = elem("div", "pilot-ship-head");
  const title = elem("div", "truncate");
  title.append(elem("strong", "", pilot.name), elem("div", "truncate", [pilot.ship || hull?.name, pilot.ship_name].filter(Boolean).join(" · ")));
  title.title = [pilot.name, pilot.ship, pilot.ship_name, item && "#" + item].filter(Boolean).join(" · ");
  if (type) head.append(pilotPopupIcon("hull", type));
  const close = button("×", "icon-button", () => shipPanel.hidePopover());
  close.setAttribute("aria-label", t("Закрыть"));
  head.append(title, close);
  const info = elem("div", "source");
  info.setAttribute("role", "status");
  const form = elem("form", "dialog-form");
  shipPanel.replaceChildren(head, form, info);
  shipPanel.dataset.pilot = id;
  shipPanel.dataset.item = item ?? "";
  const position = () => {
    const rect = (portrait || $("account-button")).getBoundingClientRect();
    placeContextMenu(shipPanel, rect.right - shipPanel.offsetWidth, rect.bottom + 5);
  };
  shipPanel.showPopover();
  if (!item || !hull || !["ok", "demo"].includes(pilot.status)) {
    info.textContent = t("Нет актуальных данных о корабле");
    position();
    return;
  }
  const fields = elem("div", "dialog-grid");
  const numeric = name => input("", { name, inputMode: "decimal", autocomplete: "off", maxLength: 24 });
  const mass = field(fields, t("Масса, т"), numeric("mass_t"));
  const align = field(fields, t("Выход в варп, с"), numeric("align"));
  const speed = field(fields, t("Варп, AU/с"), numeric("speed"));
  const velocity = field(fields, t("Скорость, м/с"), numeric("velocity"));
  const toggle = elem("label", "tracking-toggle");
  const roller = input("", { type: "checkbox", name: "roller" });
  toggle.append(roller, "Roller");
  const rolling = elem("div", "dialog-grid");
  const hot = field(rolling, t("Hot, т"), numeric("hot_mass_t"));
  mass.title = hot.title = "1 900 000 · 1900 kt · 1.9 Mt";
  const mode = field(rolling, t("При проходе"), choose({ ask: t("Спрашивать"), hot: t("Всегда Hot"), cold: t("Всегда Cold") }, "ask"));
  const actions = elem("div", "ship-actions");
  const reset = button(t("Сбросить"), "button quiet small", () => {
    fill(hull);
    persist(null);
  });
  const read = button(t("Прочитать фит"), "button small", () => readFit());
  read.title = t("Доступ к имуществу, навыкам и имплантам запрашивается отдельно. Кеш ESI до 1 часа.");
  const route = button(t("Для маршрутов"), "button primary small", async () => {
    await shipSave;
    if (!form.isConnected || info.classList.contains("form-error")) return;
    localStorage.setItem(travelKey(), JSON.stringify({ auto: true, pilotId: id }));
    if (state.map) updateTravel();
    shipPanel.hidePopover();
    notify(t("Корабль для маршрута") + " · " + pilot.name + " · " + hull.name);
  });
  actions.append(reset, read, route);
  form.append(fields, toggle, rolling, actions);
  function fill(s) {
    for (const control of [mass, align, speed, velocity, hot]) {
      control.value = s[control.name] == null ? "" : inputNumber(s[control.name]);
    }
    roller.checked = Boolean(s.roller_mode && s.roller_mode !== "off");
    rolling.hidden = !roller.checked;
    mode.value = roller.checked ? s.roller_mode : "ask";
    hot.required = roller.checked && mode.value !== "cold";
    position();
  }
  function message(text, error = false) {
    info.textContent = text;
    info.className = error ? "form-error" : "source";
    if (error && (!form.isConnected || !shipPanel.matches(":popover-open"))) notify(text);
  }
  function persist(settings, note = t("Сохранено")) {
    message(t("Сохранение…"));
    shipSave = shipSave.then(async () => {
      await api(path + "/ship", { method: "PUT", body: { ...identity, settings } });
      await refreshCharacters();
      message(note);
    }).catch(error => message(error.message, true));
    return shipSave;
  }
  function save(note) {
    try {
      const values = travelInputs(speed, mass, align, velocity);
      const cold = shipMass(mass.value);
      const heated = shipMass(hot.value);
      if (!cold) throw new Error(t("Введите массу в целых тоннах, kt или Mt."));
      if (roller.checked && (hot.value || mode.value !== "cold") && (!heated || heated < cold)) throw new Error(t("Укажите Hot не меньше обычной массы."));
      return persist({ ...values, mass_t: cold, hot_mass_t: heated >= cold ? heated : null,
        roller_mode: roller.checked ? mode.value : "off" }, note);
    } catch (error) { message(error.message, true); }
  }
  form.addEventListener("submit", event => { event.preventDefault(); document.activeElement?.blur(); });
  form.addEventListener("change", event => {
    hot.required = roller.checked && mode.value !== "cold";
    if (event.target === roller) {
      rolling.hidden = !roller.checked;
      position();
      if (hot.required && !hot.value) { hot.focus(); message(t("Укажите массу Hot")); return; }
    }
    save();
  });
  async function readFit(afterLogin = false) {
    if (state.me.demo) {
      message(t("В демо нет входа через EVE. Для чтения фита запустите HOLR с EVE SSO."), true);
      position();
      return;
    }
    for (const control of form.elements) control.disabled = true;
    read.dataset.loading = "true";
    message(t("Загрузка фита…"));
    try {
      await shipSave;
      const { body } = await api(path + "/fit", { method: "POST", body: identity });
      if (!form.isConnected) return;
      const note = t("Оценка по фиту · кеш ESI до 1 часа");
      if (!body.modules) throw new Error(t("ESI не нашла модули. Проверьте фит или введите параметры вручную."));
      const values = { ...body, roller_mode: roller.checked ? mode.value : "off" };
      fill(values);
      if (hot.required && !body.hot_mass_t) {
        message(t("Не удалось определить Hot. Укажите массу вручную."), true);
      } else await save(note);
    } catch (error) {
      if (error.status === 428 && !afterLogin && form.isConnected) {
        try {
          const { body } = await api("/auth/eve?fit=" + id + "&prepare=true");
          if (!form.isConnected || !shipPanel.matches(":popover-open")) return;
          localStorage.setItem(fitReturnKey + body.request, JSON.stringify({
            user: state.me.user.id, id, item, type, expires: Date.now() + 600000
          }));
          location.assign(body.url);
        } catch (failure) { message(failure.message, true); }
      } else {
        message(error.message, true);
      }
    } finally {
      for (const control of form.elements) control.disabled = false;
      delete read.dataset.loading;
    }
  }
  const config = shipSettings(state.me.ships, pilot);
  fill(config || hull);
  message(config ? t("Сохранено") + " · " + dateTime.format(config.updated_at * 1000) : t("Параметры корпуса"));
  if (focus) mass.focus({ preventScroll: true });
  if (fitResult === "fit") readFit(true);
  else if (fitResult) {
    message(fitResult === "fit_wrong"
      ? t("Выбран другой персонаж. Войдите в EVE за") + " " + pilot.name + "."
      : t("Не удалось разрешить чтение фита. Повторите вход в EVE."), true);
    read.textContent = t("Повторить вход");
    read.focus({ preventScroll: true });
    position();
  }
}

const rollingDialog = $("rolling");
const rollingResume = $("rolling-resume");
const rollingError = rollingDialog.querySelector(".form-error");
let rollingIds = new Set();
let rollingBusy = false;
let rollingKey;

function showRolling() {
  if (rollingDialog.open) return;
  clearPointer();
  closeContextMenu();
  showFloating(rollingDialog);
}
enablePanelDrag(rollingDialog, rollingDialog.querySelector(".dialog-heading"));
rollingResume.addEventListener("click", showRolling);
$("rolling-stop").addEventListener("click", stopRolling);
$("rolling-fold").addEventListener("click", () => rollingDialog.close());

// The operation survives a reload. Roller marks belong to this browser and
// default to the Roller setting of the current ship.
const rollStorage = (name) => "holr." + name + "." + state.me.user.id;
let rollLog = null;
let rollKey;

function readRoll(name) {
  try { return JSON.parse(localStorage.getItem(rollStorage(name))); } catch { return null; }
}

function startRolling(link) {
  const mine = (id) => myCharacters().filter(pilot => pilotStatus(pilot) === "online" && pilot.system_id === id).length;
  const a = nodeById(link.a), b = nodeById(link.b);
  const balance = mine(a.id) - mine(b.id) || (a.status === "home") - (b.status === "home") || b.ordinal - a.ordinal;
  const current = readRoll("roll");
  if (current?.map !== state.mapId || current.link !== link.id) {
    localStorage.setItem(rollStorage("roll"), JSON.stringify({ map: state.mapId, link: link.id, home: balance >= 0 ? a.id : b.id }));
  }
  renderRolling();
  showRolling();
}

function stopRolling() {
  localStorage.removeItem(rollStorage("roll"));
  renderRolling();
}

function rollLink() {
  const roll = readRoll("roll");
  if (!roll || roll.map !== state.mapId || !state.map) return null;
  const link = linkById(roll.link);
  if (link && link.kind !== "gate" && canEditLink(link)) return { link, home: roll.home === link.b ? link.b : link.a };
  localStorage.removeItem(rollStorage("roll"));
  if (!link) notify(t("Дыра закрыта"));
  return null;
}

function loadRollLog(link) {
  const key = [state.mapId, link.id, link.count, link.passed_t].join(":");
  if (rollLog?.key === key) return;
  rollLog = { key, data: rollLog?.link === link.id ? rollLog.data : [], link: link.id };
  if (!link.count) return;
  api(mapUrl("/links/" + link.id + "/passages"), { signal: AbortSignal.timeout(12000) }).then(({ body }) => {
    if (rollLog.key !== key) return;
    rollLog.data = body;
    renderRolling();
  }).catch(() => { if (rollLog.key === key) rollLog.key = null; });
}

const rollModes = { light: "HIC", cold: "Cold", hot: "Hot" };

function renderRollOperation(pending) {
  const box = $("rolling-op");
  const active = rollLink();
  box.hidden = !active;
  if (!active) {
    rollKey = null;
    box.replaceChildren();
    return null;
  }
  const { link, home } = active;
  loadRollLog(link);
  const far = home === link.a ? link.b : link.a;
  const marks = readRoll("rollers") || {};
  const limit = jumpLimit(link);
  const waiting = pending.some(jump => jump.links?.includes(link.id));
  const pilots = myCharacters().filter(pilot => pilotStatus(pilot) === "online").map(pilot => {
    const settings = shipSettings(state.me.ships, pilot);
    return {
      id: pilot.id, name: pilot.name, system: pilot.system_id, type: pilot.ship_type_id,
      ship: pilot.ship || shipById.get(pilot.ship_type_id)?.name,
      roller: marks[pilot.id] ?? Boolean(settings?.roller_mode && settings.roller_mode !== "off"),
      configured: Boolean(settings), out: pilot.system_id === far,
      masses: jumpMasses(pilot.ship_type_id, settings, shipById.get(pilot.ship_type_id)?.mass_t),
      last: rollLog.data.find(jump => jump.character_name === pilot.name)?.observed_at || 0,
    };
  });
  const key = JSON.stringify([state.mapId, link.id, link.a, link.b, systemName(link.a), systemName(link.b), link.code,
    link.inferred_code, link.mass_state, link.mass, limit, home, waiting, pilots]);
  if (key === rollKey) return active;
  rollKey = key;
  const focus = box.contains(document.activeElement) && document.activeElement.dataset.focus;
  box.replaceChildren();

  const setup = elem("div", "roll-column"), plan = elem("div", "roll-column");
  box.append(setup, plan);
  const limitText = Number.isFinite(limit) && compactTonnes(limit) + t(" за проход");
  const left = link.mass && link.mass.capacity_t.map(total => Math.max(0, total - link.mass.used_t));
  setup.append(elem("div", "source", [wormholeTypeLabel(link), limitText,
    left && t("осталось ") + compactTonnes(left[0]) + "–" + compactTonnes(left[1])].filter(Boolean).join(" · ")));

  const ask = link.mass?.ask;
  const act = (request) => runAction(async () => {
    await request();
    await refreshAfterEdit();
  });
  const look = choiceGroup(setup, "rollState", ask ? t("Как дыра выглядит сейчас?") : t("Состояние массы"),
    { fresh: t("Норма"), reduced: "Half", critical: "Verge", closed: t("Закрылась") }, ask ? "" : link.mass_state,
    { ...massChoiceInk });
  look.querySelector("legend").classList.toggle("variable", Boolean(ask));
  look.addEventListener("change", ({ target }) => {
    rollKey = null;
    const path = mapUrl("/links/" + link.id);
    act(target.value === "closed" ? () => api(path + "/collapse", { method: "POST" })
      : () => api(path, { method: "PATCH", body: { mass_state: target.value } }));
  });
  choiceGroup(setup, "rollHome", t("Остаёмся в"), { [link.a]: systemName(link.a), [link.b]: systemName(link.b) }, String(home))
    .addEventListener("change", ({ target }) => {
      localStorage.setItem(rollStorage("roll"), JSON.stringify({ map: state.mapId, link: link.id, home: Number(target.value) }));
      renderRolling();
    });

  const roster = elem("fieldset", "link-choices roll-pilots");
  roster.append(elem("legend", "", t("Роллеры онлайн · ") + pilots.filter(pilot => pilot.roller).length + "/" + pilots.length));
  for (const pilot of pilots) {
    const entry = elem("div", "roll-pilot");
    const label = elem("label", "tracking-toggle");
    const mark = input("", { type: "checkbox", checked: pilot.roller });
    mark.dataset.focus = "roller-" + pilot.id;
    mark.addEventListener("change", () => {
      localStorage.setItem(rollStorage("rollers"), JSON.stringify({ ...readRoll("rollers"), [pilot.id]: mark.checked }));
      renderRolling();
    });
    const name = elem("span", "truncate", pilot.name);
    name.title = pilot.name;
    label.append(mark, name);
    const fits = pilot.masses.filter(({ mass }) => mass <= limit);
    const weight = fits.length || !pilot.masses.length
      ? fits.filter(({ mode }) => mode !== "light").map(({ mass }) => compactTonnes(mass)).join(" / ") || rollModes[fits[0]?.mode] || "?"
      : t("не пролезет");
    const ship = button([pilot.ship, weight].filter(Boolean).join(" · "), "roll-ship truncate", () => showShip(pilot.id, true));
    ship.classList.toggle("warning", pilot.masses.length > 0 && !fits.length);
    ship.title = ship.textContent + (pilot.configured ? "" : t(" · Масса корпуса")) + t(" · Настроить корабль");
    const place = elem("span", "source truncate", pilot.system === home ? "" : pilot.out ? t("снаружи") : systemName(pilot.system) || "?");
    entry.append(label, ship, place);
    roster.append(entry);
  }
  if (!pilots.length) roster.append(elem("p", "dialog-note", t("Никого из ваших персонажей нет в игре.")));
  setup.append(roster);

  renderRollPlan(plan, { link, limit, waiting, ask, pilots: pilots.filter(pilot => pilot.roller) });
  if (focus) box.querySelector('[data-focus="' + focus + '"]')?.focus({ preventScroll: true });
  return active;
}

function renderRollPlan(plan, { link, limit, waiting, ask, pilots }) {
  plan.append(elem("h3", "", t("Следующие прыжки")));
  const say = (text, warning) => plan.append(elem("p", "dialog-note" + (warning ? " warning" : ""), text));
  if (!link.mass) return say(t("Укажите тип дыры, чтобы рассчитать прыжки."), true);
  if (waiting) return say(t("Сначала подтвердите Cold или Hot для прыжков ниже."), true);
  if (ask) return say(t("Посмотрите на дыру в игре и отметьте её состояние. От него зависит план."), true);
  if (!pilots.length) return say(t("Отметьте персонажей, которые закрывают дыру."));
  const { steps, chance, jumps, stranded } = rollPlan(pilots, { ...link.mass, limit });
  const byId = new Map(pilots.map(pilot => [pilot.id, pilot]));
  const list = elem("ol", "roll-steps");
  for (const step of steps) {
    const pilot = byId.get(step.id);
    const row = elem("li");
    const arrow = elem("span", "link-passage-direction", step.outbound ? "→" : "←");
    arrow.title = step.outbound ? t("Наружу") : t("Домой");
    arrow.setAttribute("role", "img");
    arrow.setAttribute("aria-label", arrow.title);
    const mode = elem("b", "roll-" + step.mode, rollModes[step.mode] + (step.mode === "light" ? "" : " " + compactTonnes(step.mass)));
    if (step.mode === "light") mode.title = t("С включёнными Zero-Point Mass Entangler");
    row.append(arrow, elem("span", "truncate", pilot.name), elem("span", "truncate source", pilot.ship || ""), mode);
    list.append(row);
  }
  if (steps.length) plan.append(list);
  if (stranded) return say(t("Дыра может закрыться раньше, чем вернутся все. Первым идёт самый лёгкий."), true);
  const percent = Math.round(chance * 100);
  if (!steps.length) return say(t("Этими кораблями дыру безопасно не закрыть. Нужен хеви-диктор (HIC)."), true);
  if (chance === null || !Number.isFinite(jumps)) return;
  say(t("Осталось прыжков: ≈") + Math.max(steps.length, Math.round(jumps)));
  if (percent < 95) say(t("Шанс закрыть этими кораблями: ") + percent + t("%. Иначе понадобится хеви-диктор (HIC)."), true);
}

function renderRolling() {
  const panel = $("rolling-jumps");
  const pending = state.me.rolling || [];
  const operation = renderRollOperation(pending);
  const title = operation ? "Rolling · " + systemName(operation.link.a) + " ↔ " + systemName(operation.link.b)
    : "Rolling · " + pending.length;
  $("rolling-heading").textContent = title;
  rollingResume.textContent = pending.length ? "Rolling · " + pending.length : "Rolling";
  rollingResume.hidden = !pending.length && !operation;
  $("rolling-note").hidden = !pending.length;
  $("rolling-stop").hidden = !operation;
  rollingDialog.classList.toggle("has-jumps", pending.length > 0);
  if (rollingResume.hidden && rollingDialog.open) {
    rollingDialog.close();
    resetDialogPosition(rollingDialog);
  }
  const pilots = new Map(state.me.characters.map(pilot => [pilot.id, pilot]));
  const statuses = pending.map(jump => pilotStatus(pilots.get(jump.character_id) || {}));
  const key = JSON.stringify([pending, statuses]);
  if (rollingKey === key) return;
  rollingKey = key;
  const newJump = pending.some(jump => !rollingIds.has(jump.id));
  rollingIds = new Set(pending.map(jump => jump.id));
  rollingError.hidden = true;
  if (!pending.length) {
    panel.replaceChildren();
    return;
  }
  const scroll = panel.querySelector(".rolling-list")?.scrollTop || 0;
  const list = elem("ol", "map-pilot-list rolling-list");
  panel.replaceChildren(list);
  const buttons = (jumps, cold, hot) => {
    const group = elem("div", "rolling-actions");
    for (const [heated, label] of [[false, cold], [true, hot]]) {
      const control = button(label, "button small", async () => {
        if (rollingBusy) return;
        rollingBusy = true;
        rollingError.hidden = true;
        for (const action of panel.querySelectorAll("button")) action.disabled = true;
        try {
          await api("/api/rolling", { method: "POST", body: { jumps, hot: heated } });
          await refreshCharacters();
        } catch (error) {
          rollingError.textContent = error.message;
          rollingError.hidden = false;
          if (!rollingDialog.open) notify(error.message);
        } finally {
          rollingBusy = false;
          for (const action of panel.querySelectorAll("button")) action.disabled = false;
        }
      });
      control.disabled = rollingBusy;
      group.append(control);
    }
    return group;
  };
  for (const [index, jump] of pending.entries()) {
    // The pilot may already have boarded a different ship.
    const row = pilotRow({
      id: jump.character_id, name: jump.pilot, ship: jump.ship,
      ship_type_id: ships.find(hull => hull.name === jump.ship)?.id
    }, statuses[index]);
    row.classList.add("rolling-item");
    const stamp = new Date(jump.time * 1000).toISOString();
    const time = elem("time", "source", stamp.slice(11, 19));
    time.dateTime = stamp;
    time.title = stamp.slice(0, 10) + " " + time.textContent + " UTC";
    row.append(time);
    if (jump.code) row.append(elem("span", "rolling-code", jump.code));

    // Keep the same ends of the connection aligned on the return trip.
    const route = elem("span", "rolling-route");
    route.title = jump.from + " → " + jump.to;
    route.setAttribute("role", "img");
    route.setAttribute("aria-label", route.title);
    const from = elem("span", "truncate", jump.from);
    const to = elem("strong", "truncate", jump.to);
    const arrow = pathIcon(jump.outbound ? "M2 12h20m-7-7 7 7-7 7" : "M22 12H2m7-7-7 7 7 7");
    if (jump.outbound) route.append(from, arrow, to);
    else route.append(to, arrow, from);
    row.append(route, buttons([jump.id], "Cold " + formatTonnes(jump.cold), "Hot " + formatTonnes(jump.hot)));
    list.append(row);
  }
  if (pending.length > 1) panel.append(buttons(pending.map(j => j.id), t("Все Cold"), t("Все Hot")));
  if (newJump) showRolling();
  list.scrollTop = newJump ? list.scrollHeight : scroll;
}

function renderCharacters() {
  const strip = characterStrip;
  const characters = myCharacters();
  const total = characters.filter(pilot => pilot.status !== "revoked").length;
  $("account-button").querySelector("span").textContent = total ? t("Персонажи · ") + total : t("Персонажи");
  $("account-button").title = t("Профиль · ") + state.me.user.name + (total ? " · " + t("Авторизовано ") + total : "");
  const online = characters.filter(pilot => pilotStatus(pilot) === "online");
  const onlyOnline = characters.length > 1 && localStorage.getItem(stripPreference()) === "true";
  onlineCharacters.hidden = characters.length < 2;
  onlineCharacters.setAttribute("aria-pressed", String(onlyOnline));
  onlineCharacters.title = onlyOnline ? t("Показать всех персонажей") : t("Показать только тех, кто в игре");
  onlineCharacters.querySelector("b").textContent = online.length || "";
  const visible = characterGroups(onlyOnline ? online : characters).flatMap(([, pilots]) => pilots);
  characterNav.hidden = !visible.length;
  const existing = new Map([...strip.children].map(element => [Number(element.dataset.id), element]));
  for (const [index, pilot] of visible.entries()) {
    const id = pilot.id;
    let portrait = existing.get(id);
    if (!portrait) {
      portrait = button("", "character-avatar", () => runAction(() => navigateToCharacter(id)));
      portrait.dataset.id = id;
      bindShipPanel(portrait, id);
      portrait.append(elem("span", "", pilot.name.split(/\s+/).slice(0, 2).map(part => part[0]).join("")));
      if (id > 0) {
        const image = elem("img");
        image.alt = "";
        image.loading = "lazy";
        image.referrerPolicy = "no-referrer";
        image.addEventListener("error", () => image.remove(), { once: true });
        image.src = "https://images.evetech.net/characters/" + id + "/portrait?size=64";
        portrait.append(image);
      }
    }
    const title = [pilot.name, pilot.group, characterDetail(pilot)].filter(Boolean).join(" · ");
    portrait.classList.toggle("account-start", index > 0 && visible[index - 1].group !== pilot.group);
    portrait.classList.toggle("configured", Boolean(shipSettings(state.me.ships, pilot)));
    portrait.setAttribute("aria-label", title);
    portrait.dataset.status = pilotStatus(pilot);
    if (strip.children[index] !== portrait) strip.insertBefore(portrait, strip.children[index] || null);
    existing.delete(id);
  }
  for (const old of existing.values()) old.remove();
  updateCharacterArrows();
}

let characterRequest = 0;
async function refreshCharacters() {
  const request = ++characterRequest;
  const current = state.me;
  const { body } = await api("/api/session");
  if (request !== characterRequest) return;
  if (body.user?.id !== current.user.id) return location.reload();
  state.me = body;
  if (state.routeOrigin != null) updateTravel();
  renderCharacters();
  renderRolling();
  if (shipPanel.matches(":popover-open")) {
    const pilot = body.characters.find(c => c.id === Number(shipPanel.dataset.pilot));
    if (!pilot || String(pilot.ship_item_id ?? "") !== shipPanel.dataset.item) shipPanel.hidePopover();
  }
  queueDraw();
  $("dialog-body").querySelector(".account-characters")?.dispatchEvent(new Event("session-update"));
}

function stopTrackingDialog(pilot) {
  const map = state.map;
  const path = mapUrl("/tracked/" + pilot.id);
  const box = openDialog(t("Перестать показывать ") + pilot.name + "?");
  const { form, finish } = dialogForm(box, t("Остановить"), async () => {
    await api(path, { method: "DELETE" });
    await refreshAfterEdit();
  });
  form.append(elem("p", "dialog-note", map.require_tracking
    ? t("Все персонажи этого профиля исчезнут с карты «") + map.name + t("». Для возврата участнику придётся заново принять приглашение.")
    : t("Пилот исчезнет с карты «") + map.name + t("». Другие карты и привязка к профилю сохранятся.")));
  finish();
}

function gateTracking(character) {
  const label = elem("label", "gate-toggle");
  const control = input("", { type: "checkbox", checked: character.track_gates });
  control.setAttribute("aria-label", t("Отслеживать прыжки через врата · ") + character.name);
  control.setAttribute("aria-describedby", "gate-hint");
  label.append(control, pathIcon("M16 5a8.5 8.5 0 1 0 0 14M3 12H1M11 3.5V1M11 20.5V23M7 12h15m-5-5 5 5-5 5"));
  control.addEventListener("change", () => runAction(async () => {
    const enabled = control.checked;
    try {
      await api("/api/characters/" + character.id + "/gates", { method: "PUT", body: { enabled } });
      // Discard session refreshes that started before the change was saved.
      state.me = { ...state.me, characters: state.me.characters.map(c =>
        c.id === character.id ? { ...c, track_gates: enabled } : c) };
    } catch (error) {
      control.checked = !enabled;
      throw error;
    }
  }, control));
  return label;
}

function setWaypointPermission(id, waypoint) {
  state.me = { ...state.me, characters: state.me.characters.map(c => c.id === id ? { ...c, waypoint } : c) };
}

const rosterReturnKey = "holr.rosterReturn";

function eveCharacterLink(id) {
  const label = id ? t("Обновить вход") : t("Подключить персонажа");
  const link = elem(state.me.demo ? "button" : "a", id ? "button small quiet reconnect" : "button primary", label);
  if (state.me.demo) {
    link.disabled = true;
    link.title = t("Для входа через EVE требуется SSO");
  } else {
    link.href = id ? "/auth/eve?reconnect=" + id : "/auth/eve?track=true";
    link.draggable = false;
  }
  return link;
}

function characterEntry(character, editInline, tracking) {
  const entry = elem("div", "data-row");
  const label = elem("div", "label");
  const locate = button("", "roster-location", () => {
    $("dialog").close();
    runAction(() => navigateToCharacter(character.id));
  });
  locate.title = t("Перейти к системе персонажа");
  locate.setAttribute("aria-label", locate.title + " · " + character.name);
  const portrait = pilotPopupIcon("portrait", character.id);
  portrait.querySelector("img")?.setAttribute("draggable", "false");
  portrait.append(elem("i", "status"));
  const name = elem("span", "", character.name);
  if (character.id === state.me.user.id) {
    const main = elem("b", "main-pilot", t("Основной"));
    main.title = t("Профиль открыт на этого персонажа. Входите в HOLR им.");
    name.append(main);
  }
  name.append(elem("small", "", characterDetail(character)));
  locate.append(portrait, name);
  label.append(locate);
  entry.append(label);
  entry.dataset.revoked = String(character.status === "revoked");
  const actions = elem("div", "pilot-actions");
  const reconnect = eveCharacterLink(character.id);
  reconnect.setAttribute("aria-label", t("Обновить вход · ") + character.name);
  const detach = button(t("Отключить"), "button small danger", () => {
    editInline(entry, t("Отключить ") + character.name + t("? Персонаж исчезнет из профиля и с карт, где вы им поделились."), t("Отключить"), async () => {
      await api("/api/characters/" + character.id, { method: "DELETE" });
      await refreshCharacters();
      await refreshAfterEdit();
    });
  });
  detach.setAttribute("aria-label", t("Отключить · ") + character.name);
  const visibility = elem("label", "tracking-toggle");
  visibility.append(tracking, t("На карте"));
  actions.append(visibility, gateTracking(character), reconnect, detach);
  entry.append(actions);
  return entry;
}

function accountRoster(box, restore) {
  const total = elem("span", "roster-total");
  total.setAttribute("aria-live", "polite");
  box.querySelector("h2").after(total);
  const tools = elem("div", "roster-tools");
  const search = input(restore?.search || "", { type: "search", placeholder: t("Персонаж или группа"), autocomplete: "off" });
  search.setAttribute("aria-label", t("Поиск по персонажам и группам"));
  const filter = choose({ all: t("Все"), online: t("В игре"), free: t("Без группы"), revoked: t("Нужен вход") }, restore?.filter || "all");
  filter.setAttribute("aria-label", t("Показывать персонажей"));
  const list = elem("div", "account-characters");
  const gateTip = elem("div", "map-pilot-popup inspector-info gate-tip");
  gateTip.hidden = true;
  gateTip.setAttribute("role", "tooltip");
  const gateHint = elem("small", "", t("Добавлять системы и врата на всех картах, где отслеживается этот персонаж. Проходы через червоточины отслеживаются всегда."));
  gateHint.id = "gate-hint";
  const gateTitle = elem("div", "map-pilot-heading", t("Отслеживать прыжки через врата"));
  gateTitle.append(gateHint);
  gateTip.append(gateTitle);
  const showGateTip = event => {
    const toggle = event.target.closest(".gate-toggle");
    if (toggle) positionPilotPopup(toggle, gateTip);
  };
  list.addEventListener("pointerover", showGateTip);
  list.addEventListener("focusin", showGateTip);
  for (const type of ["pointerout", "focusout", "scroll", "dragstart", "change"]) {
    list.addEventListener(type, () => { gateTip.hidden = true; });
  }
  const empty = elem("p", "dialog-note", t("Нет подходящих персонажей"));
  const selected = new Set(restore?.selected);
  const folded = new Set(restore?.folded);
  const entries = new Map();
  const pendingTracking = new Set();
  let sections = [];
  let dragging = null;
  let saving = false;
  const fold = button("", "button small quiet", () => {
    const collapse = sections.some(section => !section.root.hidden && !section.rows.hidden);
    for (const section of sections) {
      if (section.root.hidden) continue;
      if (collapse) folded.add(section.name);
      else folded.delete(section.name);
    }
    update();
  });
  tools.append(search, filter, fold);
  const hint = elem("p", "dialog-note", t("Отметьте персонажей, чтобы объединить их по аккаунтам."));
  const form = elem("form", "roster-tools group-editor");
  const clear = button("", "button small quiet", () => {
    selected.clear();
    update();
  });
  clear.title = t("Снять выделение");
  const target = input(restore?.target || "", { maxLength: 48, placeholder: t("Новая или существующая группа"), autocomplete: "off" });
  target.setAttribute("aria-label", t("Название группы"));
  const names = elem("datalist");
  names.id = "character-group-names";
  target.setAttribute("list", names.id);
  const submit = elem("button", "button small primary", t("В группу"));
  const remove = button(t("Без группы"), "button small", () => move([...selected], ""));
  const error = elem("p", "form-error");
  error.setAttribute("role", "alert");
  form.append(clear, target, names, submit, remove);
  box.append(tools, list, hint, form, error, gateTip);

  // The EVE sign-in page uses this tab. Restore the roster only for the same profile.
  function rememberRoster() {
    sessionStorage.setItem(rosterReturnKey, JSON.stringify({
      user: state.me.user.id, search: search.value, filter: filter.value,
      selected: [...selected], folded: [...folded], target: target.value, scrollTop: list.scrollTop,
    }));
  }
  list.addEventListener("click", event => {
    if (event.target.closest("a.reconnect")) rememberRoster();
  });

  function editInline(anchor, description, action, save, field) {
    if (saving) return;
    list.querySelector(".roster-action")?.remove();
    const panel = elem("form", "roster-action");
    const message = elem("p", "form-error");
    message.setAttribute("role", "alert");
    const cancel = button(t("Отмена"), "button small quiet", () => panel.remove());
    const apply = elem("button", "button small " + (field ? "primary" : "danger"), action);
    panel.append(elem("p", "", description));
    if (field) panel.append(field);
    panel.append(cancel, apply, message);
    panel.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      panel.remove();
    });
    panel.addEventListener("submit", async event => {
      event.preventDefault();
      if (saving) return;
      if (field && !field.value.trim()) return field.focus();
      saving = panel.inert = true;
      try {
        await save(field?.value.trim());
        panel.remove();
      } catch (reason) {
        message.textContent = reason.message;
      } finally {
        saving = panel.inert = false;
      }
    });
    anchor.after(panel);
    (field || cancel).focus({ preventScroll: true });
    field?.select();
    panel.scrollIntoView({ block: "nearest" });
  }

  function groupMenu(head, name, size) {
    const menu = elem("div", "context-menu roster-menu");
    menu.popover = "auto";
    const more = elem("button", "icon-button", "⋮");
    more.type = "button";
    more.title = t("Действия с группой «") + name + "»";
    more.setAttribute("aria-label", more.title);
    more.popoverTargetElement = menu;
    menu.addEventListener("toggle", () => {
      if (!menu.matches(":popover-open")) return;
      const rect = more.getBoundingClientRect();
      placeContextMenu(menu, rect.right - menu.offsetWidth, rect.bottom + 2);
    });
    function edit(rename) {
      menu.hidePopover();
      const field = rename ? input(name, { maxLength: 48, required: true, autocomplete: "off" }) : null;
      field?.setAttribute("aria-label", t("Новое название группы"));
      const description = rename ? t("Переименовать группу «") + name + "»"
        : t("Удалить группу «") + name + "» (" + countText(size, [t("персонаж"), t("персонажа"), t("персонажей")]) +
          t(")? Все персонажи останутся в профиле.");
      editInline(head, description, rename ? t("Сохранить") : t("Удалить группу"), async next => {
        const body = rename ? { action: "rename", name, new_name: next } : { action: "remove", name };
        await api("/api/characters/group", { method: "PATCH", body });
        if (folded.delete(name) && rename) folded.add(next);
        if (search.value && name.toLowerCase().includes(search.value.trim().toLowerCase())) {
          search.value = next || "";
        }
        await refreshCharacters();
      }, field);
    }
    menu.append(button(t("Переименовать"), "context-item", () => edit(true)),
      button(t("Удалить группу"), "context-item danger", () => edit(false)));
    head.append(more, menu);
  }

  async function move(characters, name) {
    if (saving || !characters.length) return;
    saving = true;
    list.inert = form.inert = true;
    error.textContent = "";
    try {
      await api("/api/characters/group", { method: "PUT", body: { characters, name } });
      const moved = new Set(characters);
      state.me = { ...state.me, characters: state.me.characters.map(c =>
        moved.has(c.id) ? { ...c, group: name || null } : c) };
      renderCharacters();
      for (const id of moved) selected.delete(id);
      folded.delete(name);
      rebuild();
      if (search.value && !selected.size && list.isConnected) search.select();
    } catch (reason) {
      error.textContent = reason.message;
    } finally {
      saving = false;
      list.inert = form.inert = false;
    }
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    if (target.value.trim()) move([...selected], target.value.trim());
    else target.focus();
  });

  function checkbox(label, ids) {
    const check = input("", { type: "checkbox", className: "group-check" });
    check.setAttribute("aria-label", label);
    check.addEventListener("change", () => {
      for (const id of ids()) {
        if (check.checked) selected.add(id);
        else selected.delete(id);
      }
      update();
    });
    return check;
  }

  function createEntry(pilot) {
    const tracking = input("", { type: "checkbox" });
    const entry = characterEntry(pilot, editInline, tracking);
    tracking.addEventListener("change", () => runAction(async () => {
      const map = state.map;
      if (!map || map.require_tracking) return update();
      const method = tracking.checked ? "PUT" : "DELETE";
      pendingTracking.add(tracking);
      tracking.disabled = true;
      try {
        await api(mapUrl("/tracked/" + pilot.id), { method });
        if (state.mapId === map.id) await refreshAfterEdit();
      } finally {
        pendingTracking.delete(tracking);
        update();
      }
    }));
    const check = checkbox(t("Выбрать ") + pilot.name, () => [pilot.id]);
    entry.prepend(check);
    entry.draggable = true;
    entry.addEventListener("dragstart", event => {
      dragging = selected.has(pilot.id) ? [...selected] : [pilot.id];
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", pilot.name);
    });
    entry.addEventListener("dragend", () => {
      dragging = null;
      list.querySelector(".drop-target")?.classList.remove("drop-target");
    });
    return { entry, check, tracking, detail: entry.querySelector("small") };
  }

  function createSection(name, pilots) {
    const root = elem("section", "roster-group");
    const head = elem("div", "roster-heading");
    const rows = elem("div", "data-list");
    const label = name || t("Без группы");
    const toggle = button("", "section-toggle", () => {
      if (rows.hidden) folded.delete(name);
      else folded.add(name);
      update();
    });
    const count = elem("span", "source");
    toggle.append(elem("span", "truncate", label), count);
    toggle.title = label;
    const ids = pilots.map(p => p.id);
    const check = checkbox(t("Выбрать видимых персонажей · ") + label,
      () => ids.filter(id => !entries.get(id).entry.hidden));
    head.append(check, toggle);
    if (name) groupMenu(head, name, ids.length);
    root.append(head, rows);
    root.addEventListener("dragover", event => {
      if (!dragging) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      root.classList.add("drop-target");
    });
    root.addEventListener("dragleave", event => {
      if (!root.contains(event.relatedTarget)) root.classList.remove("drop-target");
    });
    root.addEventListener("drop", event => {
      if (!dragging) return;
      event.preventDefault();
      root.classList.remove("drop-target");
      move(dragging, name);
      dragging = null;
    });
    for (const pilot of pilots) {
      if (!entries.has(pilot.id)) entries.set(pilot.id, createEntry(pilot));
      rows.append(entries.get(pilot.id).entry);
    }
    return { root, name, rows, check, toggle, ids, count };
  }

  function update() {
    const query = search.value.trim().toLowerCase();
    const pilots = new Map(myCharacters().map(p => [p.id, p]));
    const map = state.map;
    const tracked = new Map(map?.pilots.map(p => [p.id, p.user_id]));
    const revoked = [...pilots.values()].filter(pilot => pilot.status === "revoked").length;
    const authorized = pilots.size - revoked;
    const summary = authorized ? t("Авторизовано ") + authorized + (revoked ? t(" из ") + pilots.size : "")
      : revoked ? t("Требуется повторный вход") : "";
    if (total.textContent !== summary) total.textContent = summary;
    const loginFilter = filter.querySelector('[value="revoked"]');
    loginFilter.hidden = !revoked && filter.value !== "revoked";
    loginFilter.textContent = revoked ? t("Нужен вход (") + revoked + ")" : t("Нужен вход");
    for (const { root, name, rows, check, toggle, ids, count } of sections) {
      let shown = 0, checked = 0, online = 0;
      for (const id of ids) {
        const pilot = pilots.get(id);
        const item = entries.get(id);
        const active = pilotStatus(pilot) === "online";
        item.entry.dataset.revoked = String(pilot.status === "revoked");
        item.entry.hidden = (filter.value === "online" && !active) || (filter.value === "free" && !!name)
          || (filter.value === "revoked" && pilot.status !== "revoked")
          || !(name.toLowerCase().includes(query) || pilot.name.toLowerCase().includes(query));
        if (item.entry.hidden) continue;
        item.entry.dataset.status = pilotStatus(pilot);
        item.detail.textContent = characterDetail(pilot);
        const { tracking } = item;
        tracking.parentElement.hidden = !map;
        if (map) {
          const reason = map.require_tracking ? requiredTrackingLabel
            : tracked.has(id) && tracked.get(id) !== state.me.user.id ? t("Персонаж подключён из другого профиля")
            : id === map.creator ? t("Персонаж входа создателя отслеживается автоматически")
            : !tracked.has(id) && pilot.status === "revoked" ? t("Сначала обновите вход через EVE") : "";
          if (reason || !pendingTracking.has(tracking)) tracking.checked = map.require_tracking || tracked.has(id);
          tracking.disabled = Boolean(reason) || pendingTracking.has(tracking);
          tracking.parentElement.title = (reason || t("Показывать участникам карты статус, корабль и систему")) + " · " + map.name;
          tracking.setAttribute("aria-label", t("На карте «") + map.name + "» · " + pilot.name);
        }
        item.check.checked = selected.has(id);
        checked += Number(item.check.checked);
        online += Number(active);
        shown++;
      }
      root.hidden = !shown;
      rows.hidden = folded.has(name);
      toggle.setAttribute("aria-expanded", String(!rows.hidden));
      count.textContent = online ? online + t(" в игре · ") + shown : String(shown);
      check.checked = shown > 0 && checked === shown;
      check.indeterminate = checked > 0 && checked < shown;
    }
    const visible = sections.filter(section => !section.root.hidden);
    fold.hidden = visible.length < 2;
    fold.textContent = visible.some(section => !section.rows.hidden) ? t("Свернуть") : t("Развернуть");
    empty.hidden = !!visible.length;
    hint.hidden = !!selected.size || !visible.length;
    form.hidden = !selected.size;
    clear.textContent = t("Выбрано ") + selected.size + " ×";
    remove.hidden = ![...selected].some(id => pilots.get(id)?.group);
    if (!selected.size) target.value = "";
  }

  let rosterKey, rosterMap;
  function rebuild() {
    const pilots = myCharacters();
    if (rosterMap !== state.map?.id) {
      entries.clear();
      rosterKey = null;
      rosterMap = state.map?.id;
    }
    const key = JSON.stringify(pilots.map(p => [p.id, p.name, p.group]));
    if (rosterKey === key) return update();
    rosterKey = key;
    const scrollTop = list.scrollTop;
    list.classList.toggle("long-roster", pilots.length >= 10);
    const ids = new Set(pilots.map(p => p.id));
    for (const id of selected) if (!ids.has(id)) selected.delete(id);
    for (const id of entries.keys()) {
      if (ids.has(id)) continue;
      entries.delete(id);
    }
    const groups = characterGroups(pilots);
    names.replaceChildren(...groups.filter(([name]) => name).map(([name]) => option(name, name)));
    sections = groups.map(([name, members]) => createSection(name, members));
    list.replaceChildren(...sections.map(section => section.root), empty);
    update();
    list.scrollTop = scrollTop;
  }

  function applyFilter() {
    list.querySelector(".roster-action")?.remove();
    folded.clear();
    list.scrollTop = 0;
    update();
  }
  search.addEventListener("input", applyFilter);
  filter.addEventListener("change", applyFilter);
  list.addEventListener("map-update", rebuild);
  list.addEventListener("session-update", rebuild);
  list.addEventListener("scroll", () => list.querySelector(":popover-open")?.hidePopover());
  rebuild();
  if (restore) list.scrollTop = restore.scrollTop;
  if (list.classList.contains("long-roster") && matchMedia("(pointer: fine)").matches) search.focus();
  return rememberRoster;
}

function accountDialog(restore, notice) {
  const box = openDialog(t("Персонажи"));
  if (state.me.demo) box.append(elem("p", "dialog-note", t("Демо · Для авторизации через EVE требуется SSO.")));
  else {
    const profile = elem("p", "dialog-note", t("Профиль · "));
    const extra = state.me.characters.filter(c => c.id !== state.me.user.id).length;
    profile.append(elem("strong", "", state.me.user.name),
      (extra ? t(" · дополнительных: ") + extra : "") + t(" · ID для приглашения в карту: ") + state.me.user.id);
    box.append(profile);
  }
  if (notice) box.append(elem("p", "roster-notice", notice));
  const remember = accountRoster(box, restore);
  const link = eveCharacterLink();
  link.addEventListener("click", remember);
  const actions = elem("div", "dialog-actions");
  const logout = button(t("Выйти"), "button quiet", () => runAction(async () => {
    await api("/api/logout", { method: "POST" });
    location.reload();
  }, logout));
  if (!state.me.demo) actions.append(logout);
  actions.append(link);
  box.append(actions);
}

const canvas = $("graph");
const ground = $("map-plane");
const cardLayer = $("map-cards");
const orbitStart = $("orbit-start");
const pilotPopup = $("map-pilot-popup");
const mapView = $("map-view");
const offscreenSystem = $("offscreen-system");
offscreenSystem.addEventListener("click", () => {
  const node = selectedNode();
  if (!node) return;
  canvas.focus({ preventScroll: true });
  focusSystem(node.id, true);
});
const context = canvas.getContext("2d");
const groundContext = ground.getContext("2d");
const radians = Math.PI / 180;
const tiltStretch = 1.32;
const minFitScale = .06;
const maxFitScale = 1.3;
const minManualScale = .32;
const maxManualScale = 2.2;
const systemMarkerSize = 20;
const systemMarkerGap = 4;
const cardPadding = 9;
const mapCards = new Map();
for (const [name, value] of Object.entries({
  "width": cardWidth, "height": cardHeight, "padding": cardPadding,
  "marker": systemMarkerSize, "marker-gap": systemMarkerGap,
})) cardLayer.style.setProperty("--card-" + name, value);
const view = { width: 1, height: 1, scale: 1, fitScale: 1, x: 0, y: 0, frame: 0, flight: null, motion: null, fitted: true,
  perspective: false, distance: 0, dpr: 1, plane: null, scene: null,
  edgeLabels: [], nodeLabels: [], systemMarkers: [], cardBounds: [],
  yaw: 0, pitch: 55 };
const freePortOffsets = [[0, -cardHeight / 2], [cardWidth / 2, 0], [0, cardHeight / 2], [-cardWidth / 2, 0]];
const maxK162Diameter = 22;
let pointer = null;
let hoveredCard = null, hoveredLink = null, tooltipPoint = null, tooltipGraph = null;
let pilotHover = null;
let pilotHoverTimer;
let lastCanvasClick = null;
let doubleClickTarget = null;
const mapFont = '"Arial", "Liberation Sans", sans-serif';
document.documentElement.style.setProperty("--map-font", mapFont);

const timeStyle = (lifetime) => lifetime === "expired" || lifetime === "possible_expiry" || lifetime === "eol_1h" ? "critical"
  : lifetime === "eol" ? "eol" : lifetimes[lifetime] ? "stable" : "unknown";
const massStyle = (mass) => mass === "critical" ? "critical" : mass === "reduced" ? "eol"
  : mass === "fresh" ? "stable" : "unknown";
const linkShipSize = (link) => link.kind === "medium" ? "medium" : (wormholeCode(link.code) && shipSizeByMass[link.max_jump_t])
  || (link.kind === "unknown" ? shipSizeByMass[link.max_jump_t] : link.kind);
// Themes are kept in this browser. A custom theme stores its base palette and
// the colors and options that differ from it.
const themeStorage = "holr.themes";
const inkKeys = ["star", "star-bright", "orbit", "orbit-active", "gate", "gate-active", "gate-dash",
  "background", "pane", "surface", "text", "cyan", "danger", "amber", "on-accent", "focus", "route", "badge", "strong-line",
  "choice-expiry", "choice-eol", "choice-normal", "choice-short", "choice-critical", "choice-long", "choice-fresh",
  "time-stable", "time-eol", "time-critical", "time-unknown", "mass-stable", "mass-eol", "mass-critical", "mass-unknown",
  "frigate", "badge-ink", "save-mass", "size-frigate", "size-medium", "size-heavy", "size-capital"];
let mapInk, themeStyle;

function savedThemes() {
  try {
    return JSON.parse(localStorage.getItem(themeStorage) || "[]")
      .filter(theme => /^custom-\w+$/.test(theme?.id)).map(theme => ({ ...readTheme(theme), id: theme.id }));
  } catch { return []; }
}

let customThemes = savedThemes();
const builtInTheme = id => ({ id, base: id, name: palettes[id].name, colors: {}, options: {} });
const findTheme = id => customThemes.find(theme => theme.id === id) || builtInTheme(Object.hasOwn(palettes, id) ? id : "holr");
const isCustom = theme => customThemes.includes(theme);
let activeTheme = findTheme(localStorage.getItem("holr.palette"));

// Another tab may have saved its own themes, so only this one is replaced.
function saveTheme(theme, removed = false) {
  const themes = savedThemes();
  const index = themes.findIndex(item => item.id === theme.id);
  if (removed) themes.splice(index, index < 0 ? 0 : 1);
  else if (index < 0) themes.push(theme);
  else themes[index] = theme;
  customThemes = themes;
  try { localStorage.setItem(themeStorage, JSON.stringify(themes)); }
  catch { notify(t("Браузер не сохранил тему. Экспортируйте её в файл.")); }
}

// Canvas doesn't resolve CSS variables. Cache the drawing colors until the theme changes.
function applyTheme(theme = activeTheme) {
  const root = document.documentElement;
  root.dataset.palette = theme.base;
  for (const key of themeColors) {
    if (theme.colors[key]) root.style.setProperty("--" + key, theme.colors[key]);
    else root.style.removeProperty("--" + key);
  }
  themeStyle = optionsFor(theme);
  root.dataset.security = themeStyle.security;
  root.dataset.factionFill = themeStyle["faction-fill"];
  root.style.setProperty("--card-corner", themeStyle.corners);
  const light = theme.colors.pane && isLight(theme.colors.pane);
  root.style.colorScheme = theme.colors.pane ? (light ? "light" : "dark") : "";
  if (theme.colors.pane) root.style.setProperty("--text-shadow", light ? "none" : "0 1px 0 #000a");
  else root.style.removeProperty("--text-shadow");
  const styles = getComputedStyle(root);
  const read = key => styles.getPropertyValue("--" + key).trim();
  document.querySelector('meta[name="theme-color"]').content = read("bar");
  mapInk = Object.fromEntries(inkKeys.map(key => [key, read(key)]));
  if (view.plane) starfield(groundContext, view.plane.width, view.plane.height);
  queueDraw();
}

// Resolve derived colors to plain hex for the editor and for theme files.
function themeValues() {
  const probe = elem("i");
  document.body.append(probe);
  const styles = getComputedStyle(probe);
  const values = {};
  for (const key of themeColors) {
    probe.style.color = `var(--${key})`;
    values[key] = computedColor(styles.color) || "#000000";
  }
  probe.remove();
  return values;
}

function selectTheme(theme) {
  activeTheme = theme;
  localStorage.setItem("holr.palette", theme.id);
  applyTheme();
  renderPalettes();
  if ($("dialog-body").querySelector(".theme-editor")) openThemeEditor();
}

function renderPalettes() {
  const customize = $("customize-theme");
  for (const label of $("palettes").querySelectorAll("label")) label.remove();
  for (const theme of [...Object.keys(palettes).map(builtInTheme), ...customThemes]) {
    const radio = input(theme.id, { type: "radio", name: "palette", checked: theme.id === activeTheme.id });
    radio.dataset.palette = theme.base;
    for (const key of ["pane", "cyan"]) if (theme.colors[key]) radio.style.setProperty("--" + key, theme.colors[key]);
    const label = elem("label");
    label.title = isCustom(theme) ? theme.name : palettes[theme.id].title || "";
    label.append(radio, elem("span", "", theme.name));
    $("palettes").append(label);
  }
  $("palettes").append(customize);
}

function newTheme(source) {
  const names = new Set([...Object.values(palettes), ...customThemes].map(theme => theme.name));
  const stem = source.name.replace(/ \d+$/, "").slice(0, 36);
  let name = source.name;
  for (let number = 2; names.has(name); number++) name = stem + " " + number;
  return { id: "custom-" + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36), base: source.base, name,
    colors: { ...source.colors }, options: { ...source.options } };
}

// The first change to a built-in palette continues in a copy of it.
function editTheme(change) {
  const theme = isCustom(activeTheme) ? activeTheme : newTheme(activeTheme);
  themePreview = null;
  change(theme);
  saveTheme(theme);
  activeTheme = findTheme(theme.id);
  localStorage.setItem("holr.palette", theme.id);
  applyTheme();
  renderPalettes();
  $("dialog-body").querySelector(".theme-editor")?.dispatchEvent(new Event("theme-change"));
}

async function importTheme(file) {
  if (file.size > 65536) throw new Error(t("Это не файл темы HOLR."));
  const theme = newTheme(parseTheme(await file.text()));
  // Drop what the base already has, so derived colors keep following it.
  applyTheme(builtInTheme(theme.base));
  const base = themeValues();
  applyTheme();
  const options = optionsFor({ base: theme.base });
  for (const key of Object.keys(theme.colors)) if (theme.colors[key] === base[key]) delete theme.colors[key];
  for (const key of Object.keys(theme.options)) if (theme.options[key] === options[key]) delete theme.options[key];
  saveTheme(theme);
  selectTheme(findTheme(theme.id));
  notify(t("Тема добавлена: ") + theme.name);
}

function exportTheme() {
  const link = elem("a");
  link.href = URL.createObjectURL(new Blob([themeFile(activeTheme, themeValues())], { type: "application/json" }));
  link.download = themeFileName(activeTheme.name);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function deleteTheme() {
  const theme = activeTheme;
  saveTheme(theme, true);
  selectTheme(builtInTheme(theme.base));
  notify(t("Тема удалена: ") + theme.name, () => {
    saveTheme(theme);
    selectTheme(findTheme(theme.id));
  });
}

function openThemeEditor() {
  const previous = $("dialog").open && $("dialog-body").querySelector(".theme-editor");
  const opened = new Set(previous ? [...previous.querySelectorAll("details[open]")].map(group => group.dataset.group) : ["0"]);
  const editor = elem("div", "theme-editor");
  const name = input("", { maxLength: 40, autocomplete: "off" });
  name.setAttribute("aria-label", t("Название темы"));
  name.addEventListener("change", () => {
    const value = cleanThemeName(name.value);
    if (value && value !== activeTheme.name) editTheme(theme => { theme.name = value; });
    else name.value = activeTheme.name;
  });
  const file = input("", { type: "file", accept: ".json,application/json", hidden: true });
  file.addEventListener("change", () => {
    const [chosen] = file.files;
    file.value = "";
    if (chosen) importTheme(chosen).catch(error => notify(error.message));
  });
  const actions = elem("div", "theme-actions");
  const remove = button(t("Удалить"), "button small danger", deleteTheme);
  actions.append(button(t("Импорт"), "button small", () => file.click()), button(t("Экспорт"), "button small", exportTheme), remove);
  editor.append(name, actions, file);

  const syncs = [];
  const group = (index, title, rows) => {
    const details = elem("details");
    details.dataset.group = index;
    details.open = opened.has(String(index));
    const body = elem("div", "theme-rows");
    body.append(...rows);
    details.append(elem("summary", "", title), body);
    editor.append(details);
  };
  const resetButton = (label, kind, key) => {
    const reset = button("↺", "theme-reset", () => editTheme(theme => { delete theme[kind][key]; }));
    reset.title = t("Вернуть как в основе");
    reset.setAttribute("aria-label", reset.title + " · " + label);
    syncs.push(() => { reset.style.visibility = Object.hasOwn(activeTheme[kind], key) ? "" : "hidden"; });
    return reset;
  };
  const colorRow = ([key, label]) => {
    const row = elem("div", "theme-row");
    const picker = input("#000000", { type: "color" });
    const hex = input("", { className: "theme-hex", maxLength: 9, spellcheck: false, autocomplete: "off" });
    picker.setAttribute("aria-label", label);
    hex.setAttribute("aria-label", label + " · HEX");
    const set = color => editTheme(theme => { theme.colors[key] = color; });
    // The picker has no opacity, so keep what the hex field says.
    picker.addEventListener("input", () => {
      hex.value = picker.value + (normalizeColor(hex.value) || "").slice(7);
      previewColor(key, hex.value);
    });
    picker.addEventListener("change", () => set(hex.value));
    hex.addEventListener("input", () => hex.setAttribute("aria-invalid", String(!normalizeColor(hex.value))));
    hex.addEventListener("change", () => {
      const color = normalizeColor(hex.value);
      if (color) set(color);
      else editor.dispatchEvent(new Event("theme-change"));
    });
    syncs.push(values => {
      picker.value = values[key].slice(0, 7);
      hex.value = values[key];
      hex.setAttribute("aria-invalid", "false");
    });
    row.append(elem("span", "", label), picker, hex, resetButton(label, "colors", key));
    return row;
  };
  const optionRow = ([key, option]) => {
    const row = elem("div", "theme-row option");
    const control = option.values ? choose(option.values) : input("", { type: "range", min: option.min, max: option.max });
    control.setAttribute("aria-label", option.name);
    control.addEventListener(option.values ? "change" : "input", () => {
      const value = cleanOption(key, option.values ? control.value : control.valueAsNumber);
      if (value !== null) editTheme(theme => { theme.options[key] = value; });
    });
    syncs.push(() => { control.value = themeStyle[key]; });
    row.append(elem("span", "", option.name), control, resetButton(option.name, "options", key));
    return row;
  };
  const optionRows = id => Object.entries(themeOptions).filter(([, option]) => option.group === id).map(optionRow);
  themeGroups.forEach(({ id, name: title, colors }, index) => {
    group(index, title, [...(id ? optionRows(id) : []), ...Object.entries(colors).map(colorRow)]);
    if (!index) group("shape", t("Форма"), optionRows());
  });
  const sync = () => {
    const values = themeValues();
    for (const update of syncs) update(values);
    if (document.activeElement !== name) name.value = activeTheme.name;
    remove.hidden = !isCustom(activeTheme);
  };
  editor.addEventListener("theme-change", sync);
  if (previous) previous.replaceWith(editor);
  else openDialog(t("Настройка темы"), { child: editor, floating: true });
  sync();
}

// A color picker reports every movement. Show it once per frame and save the final color.
let themePreview = null;
function previewColor(key, color) {
  if (!themePreview) requestAnimationFrame(() => {
    if (themePreview) applyTheme(themePreview);
    themePreview = null;
  });
  themePreview = { ...activeTheme, colors: { ...activeTheme.colors, [key]: color } };
}

$("palettes").addEventListener("change", ({ target }) => selectTheme(findTheme(target.value)));
$("customize-theme").addEventListener("click", () => {
  $("viewport-settings").hidePopover();
  openThemeEditor();
});
applyTheme();
renderPalettes();

function mapScene() {
  if (!state.layout) return null;
  if (!view.scene) {
    view.scene = view.perspective
      ? projectLayout(state.layout, state.graph.links, view.yaw * radians, view.pitch * radians)
      : state.layout;
  }
  return view.scene;
}

// The canvas always fills the workspace. Only a new focus operation reserves
// space for the inspector, so toggling it cannot move the scene.
function focusArea() {
  const panel = $("inspector");
  const { width, height } = view;
  if (panel.hidden) return { width, height, dx: 0, dy: 0 };
  if (matchMedia("(max-width: 800px)").matches) {
    const top = panel.offsetTop + panel.offsetHeight;
    return { width, height: height - top, dx: 0, dy: top / 2 };
  }
  const right = panel.offsetLeft;
  return { width: right, height, dx: (right - width) / 2, dy: 0 };
}

function finishReflow() {
  if (!view.motion) return;
  view.scene = view.motion.to;
  view.motion = null;
}

function reflowGraph(from, fixedRoot = null) {
  const to = mapScene();
  const added = state.graph.links.filter(link => !from.edges.has(link.id));
  const moved = from.points.size !== to.points.size || from.cardScale !== to.cardScale
    || [...to.points].some(([id, p]) => {
      const old = from.points.get(id);
      return !old || old.x !== p.x || old.y !== p.y;
    });
  if (!moved) return;
  const start = { x: view.x, y: view.y, scale: view.scale };
  if (view.fitted && !pointer) fitView();
  else if (!pointer && !view.flight) {
    // At manual zoom keep the new connection centred where it was drawn.
    // A remote change off screen should not pull the camera across the map.
    const visible = id => {
      const point = from.points.get(id);
      if (!point || !to.points.has(id)) return false;
      const { x, y } = toScreen(point);
      return x >= 0 && x <= view.width && y >= 0 && y <= view.height;
    };
    const edge = added.length === 1 && added[0];
    const anchors = edge ? [edge.a, edge.b].filter(visible) : [];
    const selected = fixedRoot ?? selectedNode()?.id ?? selectedLink()?.a;
    if (!anchors.length && (fixedRoot !== null || visible(selected))) anchors.push(selected);
    for (const id of anchors) {
      const a = from.points.get(id), b = to.points.get(id);
      view.x += (a.x - b.x) * view.scale / anchors.length;
      view.y += (a.y - b.y) * view.scale / anchors.length;
    }
  }
  if (!from.points.size || !to.points.size || document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const end = { x: view.x, y: view.y, scale: view.scale };
  view.motion = { from, to, start, end, time: performance.now(), camera: !pointer && !view.flight };
  Object.assign(view, start);
  view.scene = transitionScene(from, to, state.graph.links, 0);
  queueDraw();
}

function advanceReflow(time) {
  const { from, to, start, end, time: began, camera } = view.motion;
  const t = Math.max(0, Math.min(1, (time - began) / 440));
  const eased = t * t * (3 - 2 * t);
  if (camera) {
    for (const key of ["x", "y", "scale"]) view[key] = start[key] + (end[key] - start[key]) * eased;
  }
  // Keep the screen path straight while the fit scale is changing.
  const progress = eased * end.scale / (start.scale * (1 - eased) + end.scale * eased);
  view.scene = transitionScene(from, to, state.graph.links, progress);
  if (t === 1) view.motion = null;
}

function fitView() {
  finishReflow();
  view.flight = null;
  hidePilotPopup();
  view.fitted = true;
  view.x = 0;
  view.y = 0;
  const scene = mapScene();
  if (scene?.points.size) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const point of scene.points.values()) {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }
    minX -= cardWidth / 2 * scene.cardScale;
    maxX += cardWidth / 2 * scene.cardScale;
    minY -= (cardHeight / 2 + 28) * scene.cardScale;
    maxY += cardHeight / 2 * scene.cardScale;
    for (const edge of scene.edges.values()) {
      for (let i = 1; i < edge.length - 1; i++) {
        minX = Math.min(minX, edge[i].x);
        maxX = Math.max(maxX, edge[i].x);
        minY = Math.min(minY, edge[i].y);
        maxY = Math.max(maxY, edge[i].y);
      }
    }
    if (state.splitOrbits && scene.groups.length > 1) {
      for (const group of scene.groups) {
        const outer = group.rings.at(-1);
        if (!outer) continue;
        const x = outer.x ?? group.x, y = outer.y ?? group.y;
        const halfWidth = Math.hypot(outer.rx, outer.shear || 0);
        minX = Math.min(minX, x - halfWidth);
        maxX = Math.max(maxX, x + halfWidth);
        minY = Math.min(minY, y - outer.ry);
        maxY = Math.max(maxY, y + outer.ry);
      }
    }
    const w = maxX - minX, h = maxY - minY;
    const area = focusArea();
    view.scale = Math.max(minFitScale, Math.min(maxFitScale, (area.width - 26) / w, (area.height - 70) / h));
    view.x = area.dx - (minX + maxX) * view.scale / 2;
    view.y = area.dy - (minY + maxY) * view.scale / 2 - 18;
  }
  view.fitScale = view.scale;
  queueDraw();
}

function focusSystem(id, smooth = false) {
  finishReflow();
  const point = mapScene()?.points.get(id);
  if (!point) return;
  hidePilotPopup();
  select("node", id);
  view.fitted = false;
  const { dx, dy } = focusArea();
  const scale = Math.max(1, Math.min(maxFitScale, view.scale));
  view.flight = null;
  if (smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    view.flight = { id, start: performance.now(), x: view.x, y: view.y, dx, dy, scale: view.scale, targetScale: scale };
  } else {
    view.scale = scale;
    view.x = dx - point.x * scale;
    view.y = dy - point.y * scale;
  }
  queueDraw();
}

function advanceFocus(time) {
  const flight = view.flight;
  const point = mapScene()?.points.get(flight.id);
  if (!point || selectedNode()?.id !== flight.id) {
    view.flight = null;
    return;
  }
  const t = Math.max(0, Math.min(1, (time - flight.start) / 360));
  const eased = t * t * (3 - 2 * t);
  view.scale = flight.scale + (flight.targetScale - flight.scale) * eased;
  view.x = flight.x * (1 - eased) + (flight.dx - point.x * flight.targetScale) * eased;
  view.y = flight.y * (1 - eased) + (flight.dy - point.y * flight.targetScale) * eased;
  if (t === 1) view.flight = null;
}

function queueDraw() {
  if (view.frame) return;
  view.frame = requestAnimationFrame((time) => {
    view.frame = 0;
    if (view.motion) advanceReflow(time);
    if (view.flight) advanceFocus(time);
    draw();
    if (view.flight || view.motion) queueDraw();
  });
}

function stroke(path, ink, width = 1, dashes = []) {
  context.beginPath();
  context.moveTo(path[0].x, path[0].y);
  for (let i = 1; i < path.length; i++) context.lineTo(path[i].x, path[i].y);
  context.lineJoin = "round";
  context.lineWidth = width;
  context.setLineDash(dashes);
  context.strokeStyle = ink;
  context.stroke();
  context.setLineDash([]);
}

function starfield(ctx, width, height) {
  ctx.clearRect(0, 0, width, height);
  if (themeStyle.pattern === "none") return;
  if (themeStyle.pattern === "dots") {
    ctx.fillStyle = mapInk.star;
    for (let y = 7; y < height; y += 15) for (let x = 7; x < width; x += 15) ctx.fillRect(x, y, 1, 1);
    return;
  }
  for (let y = 17; y < height; y += 31) {
    for (let x = 16; x < width; x += 31) {
      const hash = ((x * 73856093) ^ (y * 19349663)) >>> 0;
      ctx.fillStyle = hash % 17 === 0 ? mapInk["star-bright"] : mapInk.star;
      ctx.fillRect(x + hash % 9, y + hash % 13, hash % 17 === 0 ? 2 : 1, 1);
    }
  }
}

// Orbits share the graph's device-pixel transform and the very same camera
// as the card centres. The CSS-tilted background only contains stars.
function drawOrbits(scene) {
  const activeRoot = state.layout.points.get(selectedNode()?.id)?.root;
  context.lineWidth = Math.max(1, .75 / view.scale);
  for (const group of scene.groups) {
    if (!group.rings.length) continue;
    context.beginPath();
    for (const ring of group.rings) {
      context.save();
      context.transform(ring.rx, 0, ring.shear || 0, ring.ry, ring.x ?? group.x, ring.y ?? group.y);
      context.moveTo(1, 0);
      context.arc(0, 0, 1, 0, tau);
      context.restore();
    }
    context.strokeStyle = group.root === activeRoot ? mapInk["orbit-active"] : mapInk.orbit;
    context.stroke();
  }
}

function connectionPorts({ points, edges }, links) {
  const ports = new Map();
  for (const link of links) {
    const edge = edges.get(link.id);
    if (!edge) continue;
    const markedEnd = k162End(link);
    for (const [index, id] of [link.a, link.b].entries()) {
      const point = index ? edge.at(-1) : edge[0];
      const center = points.get(id);
      const dx = (point.x - center.x) / cardWidth;
      const dy = (point.y - center.y) / cardHeight;
      const side = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : (dy > 0 ? 2 : 0);
      if (!ports.has(id)) ports.set(id, []);
      ports.get(id).push({ key: "link-" + link.id, side, point, next: index ? edge.at(-2) : edge[1],
        attached: true, k162: index === markedEnd });
    }
  }
  for (const [id, center] of points) {
    const entries = ports.get(id) || [];
    const occupied = new Set(entries.map((port) => port.side));
    const scale = center.scale || 1;
    let hasFree = false;
    for (const [side, [dx, dy]] of freePortOffsets.entries()) {
      if (occupied.has(side)) continue;
      entries.push({ key: "side-" + side, defaultFree: !hasFree, point: { x: center.x + dx * scale, y: center.y + dy * scale } });
      hasFree = true;
    }
    if (!hasFree) entries.push({ key: "free-gap", defaultFree: true, point: freePortInGap(center, entries) });
    ports.set(id, entries);
  }
  return ports;
}

function freePortInGap(center, entries) {
  const scale = center.scale || 1;
  let bestGap = -1;
  let bestPoint;
  for (const [side, [dx, dy]] of freePortOffsets.entries()) {
    const horizontal = dy !== 0;
    const axis = horizontal ? "x" : "y";
    const span = (horizontal ? cardWidth : cardHeight) * scale / 2;
    const offsets = entries.filter((entry) => entry.side === side)
      .map((entry) => entry.point[axis] - center[axis]).sort((a, b) => a - b);
    let previous = -span;
    for (const offset of [...offsets, span]) {
      const gap = offset - previous;
      if (gap > bestGap) {
        bestGap = gap;
        bestPoint = { x: center.x + dx * scale, y: center.y + dy * scale };
        bestPoint[axis] += (offset + previous) / 2;
      }
      previous = offset;
    }
  }
  return bestPoint;
}

// Draw in map coordinates so the guide lines follow zoom, pan and 3D rotation.
function drawManualGrid(scene, { point, blocked }) {
  const project = p => scene.project?.(p) ?? p;
  const corners = [[0, 0], [view.width, 0], [0, view.height], [view.width, view.height]].map(([x, y]) => {
    const p = graphPoint({ x, y });
    return scene.unproject?.(p) ?? p;
  });
  const line = (axis, cross, value, low, high) => {
    const a = project({ [axis]: value, [cross]: low });
    const b = project({ [axis]: value, [cross]: high });
    context.moveTo(a.x, a.y);
    context.lineTo(b.x, b.y);
  };
  const axes = [["x", "y"], ["y", "x"]];
  const low = {}, high = {};
  for (const [axis] of axes) {
    low[axis] = Math.min(...corners.map(p => p[axis]));
    high[axis] = Math.max(...corners.map(p => p[axis]));
  }
  context.save();
  context.lineWidth = 1 / view.scale;
  context.beginPath();
  for (const [axis, cross] of axes) {
    let step = manualGrid[axis];
    while (step * view.scale < 9) step *= 2;
    for (let i = Math.ceil(low[axis] / step); i <= high[axis] / step; i++) {
      line(axis, cross, i * step, low[cross], high[cross]);
    }
  }
  context.globalAlpha = .14;
  context.strokeStyle = mapInk.cyan;
  context.stroke();
  context.beginPath();
  for (const [axis, cross] of axes) line(axis, cross, point[axis], low[cross], high[cross]);
  context.globalAlpha = blocked ? .85 : .55;
  context.strokeStyle = blocked ? mapInk.danger : mapInk.cyan;
  context.stroke();
  context.restore();
}

function draw() {
  const { width, height, scale, x, y, dpr } = view;
  if (!view.plane) return;
  // Kill counts and intel can appear or expire without a topology change.
  if (state.layout?.labelled && !pointer && !view.motion &&
    state.graph.nodes.some(node => hasMapLabel(node) !== state.layout.labelled.has(node.id))) updateGraph(true);
  const map = state.graph;
  $("zoom-out").disabled = scale <= Math.min(minManualScale, view.fitScale);
  $("zoom-in").disabled = scale >= maxManualScale;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, view.width, height);
  view.edgeLabels.length = 0;
  view.nodeLabels.length = 0;
  view.systemMarkers.length = 0;
  view.cardBounds.length = 0;
  if (!map?.nodes.length || !mapScene()) {
    offscreenSystem.hidden = true;
    cardLayer.replaceChildren();
    mapCards.clear();
    canvas.title = "";
    hidePilotPopup();
    return;
  }
  context.save();
  context.translate(width / 2 + x, height / 2 + y);
  context.scale(scale, scale);
  if (pointer?.manual && pointer.moved) {
    const { scene } = pointer.manual;
    const target = dragTarget(pointer, pointer.current);
    drawManualGrid(scene, target);
    view.scene = dragScene(scene, map.links, target.targets);
  }
  drawOrbits(view.scene);
  context.lineCap = "round";
  const activeLink = (hoveredLink !== null && linkById(hoveredLink)) || selectedLink();
  const raised = [];
  for (const link of map.links) {
    if (link === activeLink) continue;
    if (view.scene.edges.get(link.id)?.height) raised.push(link);
    else drawEdge(link);
  }
  for (const link of raised) drawEdge(link);
  if (activeLink) drawEdge(activeLink, true);
  if (view.scene.portLinks !== map.links) {
    view.scene.ports = connectionPorts(view.scene, map.links);
    view.scene.portLinks = map.links;
  }
  const portsEditable = hasEdits();
  const drag = portsEditable && pointer?.source && pointer.moved ? pointer : null;
  const from = drag && portLocation(drag.source);
  const cursor = from && graphPoint(drag.current);
  const target = cursor && connectionTarget(cursor, drag.source.id);
  if (from) stroke([from, portLocation(target) || cursor], mapInk.cyan, 2 / scale, [5 / scale, 4 / scale]);
  if (pointer?.branch && pointer.moved) {
    const preview = branchPreview(pointer, pointer.current);
    if (preview) {
      const { x, y } = preview.point;
      const parent = state.layout.points.get(pointer.branch.id).parent;
      const size = view.scene.cardScale;
      stroke([view.scene.points.get(parent), preview.point], mapInk.cyan, 2 / scale, [5 / scale, 4 / scale]);
      context.beginPath();
      context.roundRect(x - cardWidth * size / 2, y - cardHeight * size / 2,
        cardWidth * size, cardHeight * size, themeStyle.corners * size);
      context.fillStyle = mapInk.surface;
      context.fill();
      context.stroke();
    }
  }
  renderMapCards(map.nodes, portsEditable, pointer?.source, target, activeLink);
  if (pointer?.moved && pointer.orbitMarker) {
    const scene = view.motion?.to ?? view.scene;
    const point = toScreen(pointer.orbitMarker(scene, view.yaw, view.pitch));
    orbitStart.style.left = point.x + "px";
    orbitStart.style.top = point.y + "px";
    orbitStart.hidden = point.x < 0 || point.x > width || point.y < 0 || point.y > height;
  }
  context.restore();
  drawEdgeNotes(map.links);
  drawOffscreenSystem();
  if (pilotHover?.intel) updateIntelPopup(pilotHover.id);
  else if (pilotHover?.kills) updateKillPopup(pilotHover.id);
  else if (pilotHover) updatePilotPopup(pilotHover.id, pilotHover.source);
  if (tooltipPoint && !pointer && tooltipGraph !== map) updateMapTooltip(tooltipPoint);
}

function drawOffscreenSystem() {
  const node = selectedNode();
  const projected = node && view.scene.points.get(node.id);
  if (!projected || view.flight) {
    offscreenSystem.hidden = true;
    return;
  }
  const point = toScreen(projected);
  const panel = $("inspector");
  const covered = !panel.hidden && point.x >= panel.offsetLeft && point.y <= panel.offsetTop + panel.offsetHeight;
  if (!covered && point.x >= 0 && point.x <= view.width && point.y >= 0 && point.y <= view.height) {
    offscreenSystem.hidden = true;
    return;
  }
  const label = offscreenSystem.lastElementChild;
  if (label.textContent !== node.name) {
    label.textContent = node.name;
    offscreenSystem.title = t("Центрировать на карте") + " · " + node.name;
    offscreenSystem.setAttribute("aria-label", offscreenSystem.title);
  }
  offscreenSystem.hidden = false;
  const area = focusArea();
  const bounds = { left: 8, right: area.width - 8, top: view.height - area.height + 8,
    bottom: $("map-tools").offsetTop - 8 };
  const handle = $("toggle-inspector");
  const clear = box => !view.cardBounds.some(card => overlaps(box, card))
    && !view.nodeLabels.some(label => overlaps(box, label))
    && !view.edgeLabels.some(label => overlaps(box, label));
  const place = () => edgeIndicator(point, bounds, offscreenSystem.offsetWidth, offscreenSystem.offsetHeight, clear);
  let box = place();
  if (panel.hidden && box.top < handle.offsetTop + handle.offsetHeight + 4 && box.right > handle.offsetLeft - 4) {
    bounds.top = handle.offsetTop + handle.offsetHeight + 4;
    box = place();
  }
  offscreenSystem.style.transform = "translate(" + box.left + "px," + box.top + "px)";
  offscreenSystem.firstElementChild.style.transform = "rotate(" + box.angle + "rad)";
}

function drawEdge(link, active = false) {
  const edge = view.scene.edges.get(link.id);
  if (!edge) return;
  if (edge.length === 2 && edge[0].x === edge[1].x && edge[0].y === edge[1].y) return;
  const a = view.scene.points.get(link.a);
  const b = view.scene.points.get(link.b);
  const edgeZoom = Math.min(a.scale || 1, b.scale || 1) * view.scale;
  const selected = selectedNode();
  const nearby = selected && (selected.id === link.a || selected.id === link.b);
  const gate = link.kind === "gate";
  const minWidth = gate ? .85 : active ? 2 : 1.35;
  const width = linkWidth * Math.min(3.2, Math.max(minWidth, (active ? 2.7 : nearby ? 2 : 1.5) * edgeZoom));
  const rim = linkWidth * Math.min(2.4, Math.max(active ? 1.5 : 1, (active ? 2.4 : 1.7) * edgeZoom));
  const bodyWidth = gate ? linkWidth * Math.min(10, Math.max(2.3, (active ? 9 : 6) * edgeZoom)) : width + 2 * rim;
  const onRoute = state.routePreview?.edges.has(link.id);
  // A gap at crossings makes the foreground line continuous and distinct.
  stroke(edge, mapInk.background, (bodyWidth + (active || onRoute ? 8 : 3)) / view.scale);
  if (onRoute) {
    stroke(edge, mapInk.route, (bodyWidth + 4) / view.scale);
  } else if (active) {
    stroke(edge, mapInk.focus, (bodyWidth + 3) / view.scale);
  }
  if (gate) {
    context.globalAlpha = Math.min(1, Math.max(active ? .88 : .66, .64 + .36 * edgeZoom));
    stroke(edge, active ? mapInk["gate-active"] : mapInk.gate, bodyWidth / view.scale);
    stroke(edge, mapInk["gate-dash"], width / view.scale, themeStyle.gates === "solid" ? [] : [2, 6]);
    context.globalAlpha = 1;
  } else {
    stroke(edge, mapInk["time-" + timeStyle(link.lifetime)], bodyWidth / view.scale);
    const own = themeStyle.frigates === "own" && linkShipSize(link) === "frigate";
    stroke(edge, own ? mapInk.frigate : mapInk["mass-" + massStyle(link.mass_state)], width / view.scale);
  }
}

function toScreen(point) {
  return { x: view.width / 2 + view.x + point.x * view.scale, y: view.height / 2 + view.y + point.y * view.scale };
}

function edgeTitle(link) {
  const end = id => [systemLabel(nodeById(id)), systemName(id)].filter(Boolean).join(" ");
  const pair = end(link.a) + " ↔ " + end(link.b);
  if (link.kind === "gate") return pair + t(" · Звёздные врата");
  const marked = k162End(link);
  const type = wormholeTypeLabel(link, compactTonnes);
  const k162 = marked >= 0 && end(marked === 0 ? link.a : link.b);
  const origin = marked >= 0 && end(marked === 0 ? link.b : link.a);
  const time = lifetimes[link.lifetime];
  const mass = massBadge(link);
  return [origin ? (type || t("ИЗ")) + " · " + origin : pair, !origin && type, link.signature, k162 && "K162 · " + k162, shipSizeChoices[linkShipSize(link)],
    link.auto_size && t("размер подобран автоматически"), link.max_jump_t && formatTonnes(link.max_jump_t) + t(" за проход"), time && t("Время ") + time, linkExpiry(link),
    link.mass_range_t && massRangeLabel(link.mass_range_t), mass && t("Масса ") + mass, link.save_mass && t("Save Mass · беречь массу")].filter(Boolean).join(" · ") || t("Червоточина");
}

function edgeBox(point, normal, width, height, gap = 5) {
  const distance = (Math.abs(normal.x) * width + Math.abs(normal.y) * height) / 2 + gap;
  const x = point.x + distance * normal.x;
  const y = point.y + distance * normal.y;
  return { x, y, left: x - width / 2, right: x + width / 2, top: y - height / 2, bottom: y + height / 2 };
}

function edgeTextBox(text, point, normal, fontSize, gap) {
  return { text, ...edgeBox(point, normal, context.measureText(text).width + 4, fontSize + 4, gap) };
}

function overlaps(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function clearEdgeText(box, owner, segments) {
  const { left, right, top, bottom } = box;
  const padded = { left: left - 3, right: right + 3, top: top - 3, bottom: bottom + 3 };
  if (left < 1 || top < 1 || right > view.width - 1 || bottom > view.height - 1
    || view.cardBounds.some(card => overlaps(card, padded))
    || view.nodeLabels.some(label => overlaps(label, padded))
    || view.edgeLabels.some(label => overlaps(label, padded))) return false;
  // Only the badge's own segment may pass underneath it. Include the
  // thickness of neighbouring strokes and both elbows of a detour.
  const gap = Math.max(6, 5 * linkWidth + 1);
  return !segments.some(segment => segment !== owner && !(owner?.anchor.atOffset && segment.link === owner.link)
    && overlaps(segment, padded) && visibleEdge(
    { x: segment.from.x - left + gap, y: segment.from.y - top + gap },
    { x: segment.to.x - left + gap, y: segment.to.y - top + gap },
    right - left + 2 * gap, bottom - top + 2 * gap));
}

function drawEdgeText(box, color) {
  context.strokeStyle = mapInk.pane;
  context.lineWidth = 3.5;
  context.strokeText(box.text, box.x, box.y);
  context.fillStyle = color;
  context.fillText(box.text, box.x, box.y);
}

function drawMassLock(x, y, size) {
  context.save();
  context.translate(x, y);
  context.scale(size / 12, size / 12);
  context.strokeStyle = context.fillStyle;
  context.lineWidth = 1.5;
  context.beginPath();
  context.roundRect(-4.5, -1, 9, 6.5, 1.5);
  context.moveTo(-2.7, -1);
  context.arc(0, -2.6, 2.7, Math.PI, 2 * Math.PI);
  context.lineTo(2.7, -1);
  context.stroke();
  context.restore();
}

function drawLinkAlert(x, y, radius) {
  context.fillStyle = mapInk.amber;
  context.beginPath();
  context.arc(x, y, radius, 0, tau);
  context.fill();
  context.fillStyle = mapInk["on-accent"];
  context.fillText("!", x, y + .5);
}

// Short projected segments may fit only the existing warning. Try the
// nearest free side of the badge without covering a card or another edge.
function placeLinkAlert(segment, box, diameter, clear) {
  const { anchor, link } = segment;
  const vertical = Math.abs(anchor.nx) > Math.abs(anchor.ny);
  const sides = vertical ? [[1, 0], [-1, 0], [0, -1], [0, 1]] : [[0, -1], [0, 1], [1, 0], [-1, 0]];
  for (const [x, y] of sides) {
    const gap = box ? (x ? box.right - box.left : box.bottom - box.top) / 2 + 2 : 4;
    const icon = edgeBox(box || anchor, { x, y }, diameter, diameter, gap);
    if (!clear(icon)) continue;
    context.save();
    drawLinkAlert(icon.x, icon.y, diameter / 2);
    context.restore();
    view.edgeLabels.push({ ...icon, linkId: link.id });
    break;
  }
}

function drawLinkWarning(link, warning, sizeWidth, sizeInk) {
  const { box, time, timeWidth, mass, massWidth, iconWidth } = warning;
  const start = box.left + sizeWidth;
  context.strokeStyle = mapInk["strong-line"];
  context.lineWidth = 1;
  context.stroke();
  context.clip();
  if (sizeWidth) {
    context.fillStyle = sizeInk;
    context.fillRect(box.left, box.top, sizeWidth, box.bottom - box.top);
  }
  if (time && mass) {
    context.fillStyle = mapInk["strong-line"];
    context.fillRect(Math.floor(start + timeWidth), box.top + 4, 1, box.bottom - box.top - 8);
  }
  if (time) {
    context.fillStyle = mapInk["choice-" + timeTones[link.lifetime]];
    context.fillText(time, start + timeWidth / 2, box.y + .5);
  }
  if (mass) {
    context.fillStyle = mapInk["choice-" + massTones[link.mass_state]];
    context.fillText(mass, box.right - iconWidth - massWidth / 2, box.y + .5);
  }
  if (iconWidth) drawLinkAlert(box.right - iconWidth / 2, box.y, iconWidth / 2 - 2);
}

function drawLinkBadge(segment, fontSize, segments) {
  const { link, anchor } = segment;
  const size = linkShipSize(link);
  const label = size === "large" ? "" : shipSizeChoices[size];
  const shortTime = eolTimes[link.lifetime];
  const time = link.lifetime === "possible_expiry" ? "EOL?" : (shortTime || link.lifetime === "expired") && lifetimes[link.lifetime];
  const mass = link.mass_state !== "fresh" && massBadge(link);
  const uncertain = link.mass_range_t || variableTime(link.lifetime_window);
  if (!link.save_mass && !label && !time && !mass && !uncertain) return;
  const marked = k162End(link);
  const zoom = view.scene.cardScale * view.scale;
  const portGap = k162Diameter(zoom) / 2 + 3;
  const clear = box => clearEdgeText(box, segment, segments);
  const height = fontSize + 7;
  const place = (w, h = height) => inlineBadgeBox(anchor, w, h,
    marked === 0 ? portGap : 6, marked === 1 ? portGap : 6, clear);
  const measure = text => context.measureText(text).width;
  const width = label ? Math.max(height, Math.ceil(measure(label)) + 8) : height;
  const paired = link.save_mass && label;
  const offset = paired ? (height - 3) / 2 : 0;
  const sizeWidth = label || link.save_mass ? width + 2 * offset : 0;
  const iconWidth = uncertain ? height : 0;
  const warning = linkWarningBox({ time, shortTime, mass, iconWidth }, sizeWidth, cardWidth * zoom, measure, place);
  let box = warning?.box || (sizeWidth && place(sizeWidth));
  const stacked = !box && paired;
  if (stacked) box = place(width, height + 2 * offset);
  // Keep the text at full size on short, foreshortened connections.
  if (!box && label && !paired) box = place(width - 4, height - 4);
  if (iconWidth && !warning?.iconWidth) placeLinkAlert(segment, box, height - 4, clear);
  if (!box) return;
  context.save();
  context.beginPath();
  context.roundRect(box.left, box.top, box.right - box.left, box.bottom - box.top, 5);
  const sizeInk = mapInk[label ? "size-" + size : "save-mass"];
  context.fillStyle = warning ? mapInk.surface : sizeInk;
  context.fill();
  if (warning) drawLinkWarning(link, warning, sizeWidth, sizeInk);
  context.fillStyle = mapInk["badge-ink"];
  const center = warning ? box.left + sizeWidth / 2 : box.x;
  const dx = stacked ? 0 : offset, dy = stacked ? offset : 0;
  if (link.save_mass) drawMassLock(center - dx, box.y - dy, fontSize);
  if (label) context.fillText(label, center + dx, box.y + dy + .5);
  context.restore();
  view.edgeLabels.push({ ...box, linkId: link.id });
}

function edgeSpan(edge, link, segments) {
  let longest = null;
  const arc = edge.curved ? [] : null;
  let from = toScreen(edge[0]);
  for (let i = 1; i < edge.length; i++) {
    const to = toScreen(edge[i]);
    const anchor = visibleEdge(from, to, view.width, view.height);
    if (anchor && anchor.length >= (arc ? .01 : 1)) {
      const segment = { link, from, to, anchor, left: Math.min(from.x, to.x) - 3, right: Math.max(from.x, to.x) + 3,
        top: Math.min(from.y, to.y) - 3, bottom: Math.max(from.y, to.y) + 3 };
      segments?.push(segment);
      arc?.push(anchor);
      if (!longest || anchor.length > longest.anchor.length) longest = segment;
    }
    from = to;
  }
  if (!arc?.length) return longest;
  const length = arc.reduce((sum, part) => sum + part.length, 0);
  const atOffset = offset => {
    let remaining = length / 2 + offset;
    for (const part of arc) {
      if (remaining <= part.length || part === arc.at(-1)) {
        const distance = remaining - part.length / 2;
        return { x: part.x + distance * part.ny, y: part.y - distance * part.nx, nx: part.nx, ny: part.ny };
      }
      remaining -= part.length;
    }
  };
  return { link, from: toScreen(edge[0]), to: toScreen(edge.at(-1)), anchor: { ...atOffset(0), length, atOffset } };
}

function drawTypeCallout(link, fontSize, segments) {
  const marked = k162End(link);
  const code = wormholeTypeLabel(link);
  if (marked < 0 || !code) return;
  const origin = marked === 1 ? link.a : link.b;
  const port = view.scene.ports.get(origin)?.find(p => p.key === "link-" + link.id);
  if (!port) return;
  const start = toScreen(port.point);
  if (start.x < 0 || start.y < 0 || start.x > view.width || start.y > view.height) return;
  const place = text => portCallout(start, toScreen(port.next), port.side, Math.ceil(context.measureText(text).width) + 6,
    fontSize + 5, candidate => clearEdgeText(candidate, null, segments));
  let text = wormholeTypeLabel(link, compactTonnes);
  let box = place(text);
  if (!box && text !== code) {
    text = code;
    box = place(text);
  }
  if (!box) return;
  context.beginPath();
  context.moveTo(start.x, start.y);
  context.lineTo(box.elbow, box.bottom);
  context.lineTo(box.end, box.bottom);
  context.lineWidth = 3.5;
  context.strokeStyle = mapInk.pane;
  context.stroke();
  context.lineWidth = 1.25;
  context.strokeStyle = mapInk.cyan;
  context.stroke();
  drawEdgeText({ ...box, text }, mapInk.text);
}

function drawEdgeNotes(links) {
  const fontSize = Math.round(Math.min(14, Math.max(11, 13 * view.scale)));
  context.font = `700 ${fontSize}px ` + mapFont;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.lineJoin = "round";
  const segments = [], spans = [];
  for (const link of links) {
    const edge = view.scene.edges.get(link.id);
    if (!edge) continue;
    const span = edgeSpan(edge, link, segments);
    if (span) spans.push(span);
  }
  for (const span of spans) {
    if (span.link.kind !== "gate") drawLinkBadge(span, fontSize, segments);
  }
  for (const span of spans) {
    const { link, anchor } = span;
    if (link.kind !== "gate") continue;
    const above = anchor.ny > 0 ? -1 : 1;
    for (const side of [above, -above]) {
      const normal = { x: anchor.nx * side, y: anchor.ny * side };
      const box = edgeTextBox(t("Врата"), anchor, normal, fontSize, Math.max(5, 5 * linkWidth));
      if (!clearEdgeText(box, span, segments)) continue;
      drawEdgeText(box, mapInk.text);
      view.edgeLabels.push({ ...box, linkId: link.id });
      break;
    }
  }
  const hovered = hoveredLink !== null && linkById(hoveredLink);
  if (hovered) drawTypeCallout(hovered, fontSize, segments);
}

function createMapCard() {
  const element = elem("div", "map-card");
  const labels = elem("div", "map-card-labels");
  const kills = elem("span", "map-card-kills");
  const intel = elem("span", "map-card-labels map-card-intel");
  const npc = elem("span", "map-card-npc");
  const nearby = elem("span", "map-card-nearby");
  intel.append(npc, nearby);
  const shattered = elem("span", "map-card-shattered");
  shattered.append(pathIcon("M12 12 5 5 M12 12l7-6 M12 12l6 7 M12 12l-7 6 M9.5 12a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0"
    + " M3 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M17 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M16 19a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M3 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0"));
  const tag = elem("span", "map-card-tag");
  labels.append(kills, shattered, tag);
  const title = elem("div", "map-card-row map-card-heading");
  const detail = elem("div", "map-card-row map-card-detail");
  const ports = elem("div", "map-card-ports");
  const faction = elem("i", "map-card-faction");
  element.append(faction, labels, intel, title, detail, ports);
  cardLayer.append(element);
  return { element, faction, tag, kills, shattered, intel, npc, nearby, title, detail, ports, portElements: new Map(), badgeTitles: [] };
}

function renderCardPorts(card, entries, center, editable, showFree, active) {
  const visible = new Set();
  const scale = center.scale || 1;
  for (const { key, point, attached, k162, defaultFree } of entries) {
    if (!editable && !k162) continue;
    if (!attached && !showFree) continue;
    visible.add(key);
    let port = card.portElements.get(key);
    if (!port) {
      port = elem("i", "map-card-port");
      port.toggleAttribute("data-attached", Boolean(attached));
      card.portElements.set(key, port);
      card.ports.append(port);
    }
    const left = Number((50 + 100 * (point.x - center.x) / (cardWidth * scale)).toFixed(3)) + "%";
    const top = Number((50 + 100 * (point.y - center.y) / (cardHeight * scale)).toFixed(3)) + "%";
    if (port.style.left !== left) port.style.left = left;
    if (port.style.top !== top) port.style.top = top;
    port.toggleAttribute("data-default-free", Boolean(defaultFree));
    port.toggleAttribute("data-k162", Boolean(k162));
    port.classList.toggle("active", active === key);
  }
  for (const [key, port] of card.portElements) {
    if (visible.has(key)) continue;
    port.remove();
    card.portElements.delete(key);
  }
}

function mapClassLabel(target, marker = false) {
  const label = { Thera: "TH", POCH: "PC" }[target] || target;
  const element = elem("span", marker ? "map-card-class map-card-static" : "map-card-class", label);
  element.style.color = systemClassInk[target] || "var(--subtle)";
  return element;
}

function mapSystemPrefix(node) {
  if (!hasSecurityRating(node)) return mapClassLabel(node.class);
  const step = Math.round(node.security * 10) || (node.security > 0 ? 1 : 0);
  const badge = elem("span", "map-card-security", (step / 10).toFixed(1));
  badge.style.setProperty("--sec", `var(--sec-${Math.max(0, step)})`);
  badge.classList.toggle("bright", step >= 4);
  return badge;
}

function updateMapCard(card, node) {
  const online = state.pilotsBySystem.get(node.id)?.online;
  const times = state.feeds.get(node.id)?.times;
  const killCount = times ? recentKillCount(times, Date.now()) : 0;
  const tag = systemLabel(node);
  const intel = state.kspace.get(node.id);
  const rally = hasRally(node.id);
  const inputs = [node, state.statics, systemWeather(node), online, killCount, canEditNode(node), tag, intel, state.me.characters, rally];
  if (inputs.every((value, index) => value === card.inputs?.[index])) return;
  card.inputs = inputs;
  const effect = inputs[2];
  const statusInk = statusColors[node.status];
  card.tag.textContent = tag;
  card.tag.hidden = !tag;
  card.shattered.hidden = !isShattered(node);
  card.tooltip = [node.name, node.label, intel?.region, statusInk && systemStatuses[node.status], canEditNode(node) && t("Двойной клик — настройки системы")].filter(Boolean).join(" · ");
  card.killCount = killCount;
  card.kills.hidden = !killCount;
  card.kills.textContent = killCount ? String(killCount) : "";
  const npc = intel?.npc, nearby = intel?.nearby?.count;
  card.intel.hidden = !npc && !nearby;
  card.npc.hidden = !npc;
  card.nearby.hidden = !nearby;
  const trend = intel?.previous == null || intel.previous === npc ? "" : npc > intel.previous ? "↑" : "↓";
  card.npc.textContent = npc ? String(npc) + trend : "";
  card.nearby.textContent = nearby ? "+" + nearby : "";

  const name = elem("span", "map-card-name", node.name);
  card.title.replaceChildren(mapSystemPrefix(node), name);
  card.badgeTitles = [];
  for (const code of systemStatics(node)) {
    const destinations = state.statics.types[code];
    const target = destinations.length > 1 ? "K" : destinations[0];
    card.title.append(mapClassLabel(target, true));
    card.badgeTitles.push({ title: code + " · " + destinations.join(" / "), width: 1.4 });
  }
  if (weatherColors[effect]) {
    const badge = elem("span", "map-card-marker");
    badge.dataset.effect = effect;
    badge.style.backgroundColor = weatherColors[effect];
    card.title.append(badge);
    card.badgeTitles.push({ title: effect, width: 1 });
  }

  const status = statusInk && systemStatuses[node.status];
  const region = intel?.region;
  const subtitle = node.label || region || status || "";
  const caption = elem("span", "map-card-caption", subtitle);
  caption.style.color = node.label ? "var(--caption)" : region ? "var(--muted)" : statusInk || "";
  card.detail.replaceChildren();
  card.detail.append(caption);
  card.comment = null;
  if (node.description?.trim()) {
    card.comment = pathIcon("M6 3h12a4 4 0 0 1 4 4v7a4 4 0 0 1-4 4h-5l-6 4v-4H6a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4Z M7 9h10 M7 13h6");
    card.comment.classList.add("map-card-comment");
    card.detail.append(card.comment);
  }
  if (node.pinned) card.detail.append(elem("i", "map-card-lock"));
  if (rally) card.detail.append(elem("span", "map-card-rally", "RALLY"));
  card.pilotBadge = null;
  if (online?.length) {
    const pilots = elem("span", "map-card-pilots");
    // A different profile may have shared one of our characters with the map.
    if (online.some(p => state.me.characters.some(c => c.id === p.id))) pilots.classList.add("has-own");
    pilots.append(elem("i", "map-card-person"), elem("span", "", String(online.length)));
    card.detail.append(pilots);
    card.pilotBadge = pilots;
  }
}

function renderMapCards(nodes, portsEditable, source, target, connection) {
  const visible = new Set();
  const activeId = selectedNode()?.id;
  const selection = selectedNodes();
  const fade = (color, opacity) => opacity === 1 ? color : `color-mix(in srgb, ${color} ${opacity * 100}%, transparent)`;
  const zoom = view.scene.cardScale * view.scale;
  const nameSize = Math.max(7, Math.round(Math.max(systemMarkerSize * zoom, Math.min(12, 22 * zoom))));
  const tagFontSize = Math.max(9, Math.round(12.5 * zoom));
  const tagHeight = Math.max(19, (tagFontSize + 4) / zoom);
  const gradient = themeStyle.statuses === "gradient";
  const tinted = themeStyle.factions === "on";
  for (const [index, node] of nodes.entries()) {
    const point = view.scene.points.get(node.id);
    const screen = toScreen(point);
    const width = cardWidth * zoom;
    const height = cardHeight * zoom;
    const left = Math.round((screen.x - width / 2) * view.dpr) / view.dpr;
    const top = Math.round((screen.y - height / 2) * view.dpr) / view.dpr;
    const topClearance = tagHeight + 4;
    if (left + width < 0 || left > view.width || top + height < 0 || top - topClearance * zoom > view.height) continue;

    const active = activeId === node.id;
    const endpoint = connection?.a === node.id || connection?.b === node.id;
    // Keep badge placement stable as the pointer crosses a link.
    const boundsPadding = active || selection?.has(node.id) ? 6 : 3;
    visible.add(node.id);
    view.cardBounds.push({ left: left - boundsPadding, right: left + width + boundsPadding,
      top: top - boundsPadding, bottom: top + height + boundsPadding });
    for (const port of view.scene.ports.get(node.id)) {
      if (!port.k162) continue;
      const { x, y } = toScreen(port.point);
      const r = k162Diameter(zoom) / 2;
      view.cardBounds.push({ left: x - r, right: x + r, top: y - r, bottom: y + r });
    }
    let card = mapCards.get(node.id);
    if (!card) {
      card = createMapCard();
      mapCards.set(node.id, card);
    }
    updateMapCard(card, node);
    const tag = card.tag.textContent;
    const killText = card.kills.textContent;
    const intelText = card.intel.textContent;
    if (card.tagFontSize !== tagFontSize || card.tagText !== tag || card.killText !== killText || card.intelText !== intelText) {
      context.font = "700 " + tagFontSize + "px " + mapFont;
      card.intelText = intelText;
      card.intelWidth = context.measureText(intelText).width + (card.npc.hidden ? 0 : tagFontSize * 1.05);
      card.tagTextWidth = tag ? context.measureText(tag).width : 0;
      card.killText = killText;
      card.killWidth = killText ? context.measureText(killText).width + tagFontSize * 0.9 : 0;
      card.tagFontSize = tagFontSize;
      card.tagText = tag;
    }
    let tagOffset = cardPadding * zoom, intelOffset = tagOffset;
    const shattered = !card.shattered.hidden;
    if (tag || killText || intelText || shattered) {
      const tagTop = top - (tagHeight + 4) * zoom;
      const killWidth = killText ? card.killWidth + 8 * zoom : 0;
      const badges = Number(!card.npc.hidden) + Number(!card.nearby.hidden);
      const gap = 3 * zoom;
      const intelWidth = badges ? card.intelWidth + 8 * zoom * badges + (badges - 1) * gap + 1 : 0;
      const shatteredWidth = shattered ? tagFontSize + 8 * zoom : 0;
      const parts = [killWidth, shatteredWidth, tag ? card.tagTextWidth + 10 * zoom + 2 * Math.max(1, zoom) : 0].filter(Boolean);
      const tagWidth = Math.min(width - 2 * cardPadding * zoom, parts.reduce((sum, part) => sum + part, 0) + Math.max(0, parts.length - 1) * gap);
      const start = left + cardPadding * zoom;
      const [tagX, intelX] = labelPositions(view.scene.ports.get(node.id), start, tagWidth, intelWidth, tagTop, zoom);
      tagOffset = tagX - left;
      intelOffset = intelX - left;
      const bounds = { id: node.id, top: tagTop, bottom: tagTop + tagHeight * zoom };
      if (shattered) {
        const from = tagX + (killWidth && killWidth + gap);
        view.systemMarkers.push({ ...bounds, left: from, right: from + shatteredWidth, title: "Shattered" });
      }
      if (tagWidth) view.nodeLabels.push({ ...bounds, left: tagX, right: tagX + tagWidth, killWidth });
      if (intelWidth) view.nodeLabels.push({ ...bounds, left: intelX, right: intelX + intelWidth, intel: true });
    }

    let markerRight = left + width - cardPadding * zoom;
    const markerTop = top + 18 * zoom - nameSize / 2;
    for (let i = card.badgeTitles.length - 1; i >= 0; i--) {
      const badge = card.badgeTitles[i];
      view.systemMarkers.push({ left: markerRight - badge.width * nameSize, right: markerRight,
        top: markerTop, bottom: markerTop + nameSize, title: badge.title });
      markerRight -= badge.width * nameSize + systemMarkerGap * zoom;
    }

    const statusInk = statusColors[node.status];
    const statusLine = statusInk && `var(--${node.status}-line)`;
    const ink = statusLine || (active || node.pinned ? "var(--card-pinned)" : "var(--card-border)");
    const fill = statusInk && !gradient ? `var(--${node.status}-bg)` : active ? "var(--card-active)" : "var(--card)";
    const opacity = point.opacity ?? 1;
    const outline = active || statusInk ? Math.min(5, Math.max(1.7, 1.2 / zoom)) : 1;
    const wash = statusInk && gradient ? `linear-gradient(${node.status === "home" ? 45 : 275}deg, ${
      fade(`var(--${node.status}-bg)`, opacity)}, ${node.status === "looking" ? fade("var(--looking-end)", opacity) : "transparent"})` : "none";
    const faction = tinted && state.kspace.get(node.id)?.faction;
    const style = [
      "left:" + left + "px", "top:" + top + "px", "z-index:" + (pointer?.manual?.ids.has(node.id) ? nodes.length : index),
      "--card-unit:" + zoom + "px", "--card-name-size:" + nameSize + "px",
      "--card-caption-size:" + Math.max(7, Math.round(nameSize * .875)) + "px",
      "--card-bg:" + fade(fill, opacity), "--card-ink:" + fade(ink, Math.max(.65, opacity)),
      "--card-wash:" + wash, "--card-fade:" + opacity,
      "--card-outline:" + outline * zoom + "px",
      "--card-tag-height:" + tagHeight * zoom + "px", "--card-tag-font:" + tagFontSize + "px",
      "--card-tag-left:" + tagOffset + "px",
      "--card-intel-left:" + intelOffset + "px",
      "--card-port-size:" + Math.min(24 * zoom, 8) + "px",
      "--card-k162-size:" + k162Diameter(zoom) + "px",
    ].join(";");
    if (style !== card.geometry) {
      card.geometry = style;
      card.element.style.cssText = style + ";--card-status:" + (gradient ? "transparent" : statusLine || "transparent")
        + ";--card-tag-ink:" + (statusLine || "var(--card-border)") + ";--card-k162-ink:" + (statusInk || "var(--muted)");
    }
    card.faction.hidden = !faction;
    if (faction) card.faction.dataset.faction = faction;
    card.element.toggleAttribute("data-route", Boolean(state.routePreview?.nodes.has(node.id)));
    if (active) card.element.dataset.selected = "single";
    else if (endpoint) card.element.dataset.selected = "endpoint";
    else if (selection?.has(node.id)) card.element.dataset.selected = "group";
    else card.element.removeAttribute("data-selected");
    const activePort = target?.id === node.id ? target.key : source?.id === node.id ? source.key : null;
    const showFree = activePort !== null || hoveredCard === node.id;
    renderCardPorts(card, view.scene.ports.get(node.id), point, portsEditable && canEditNode(node), showFree, activePort);
  }
  for (const [id, card] of mapCards) {
    if (visible.has(id)) continue;
    card.element.remove();
    mapCards.delete(id);
  }
}

// Reserve the band immediately above the card. A diagonal can cross the tag
// even when its port is outside the tag's horizontal bounds.
function labelPositions(ports, start, width, extra, top, zoom) {
  const blocked = [];
  for (const port of ports) {
    if (!port.attached || port.side !== 0) continue;
    const from = toScreen(port.point), to = toScreen(port.next);
    if (to.y >= from.y) continue;
    const clearance = port.k162 ? k162Diameter(zoom) / 2 + 3 : 7;
    const x = from.x + (to.x - from.x) * Math.min(1, (from.y - top + 3) / (from.y - to.y));
    blocked.push([Math.min(x - 6, from.x - clearance), Math.max(x + 6, from.x + clearance)]);
  }
  blocked.sort((a, b) => a[0] - b[0]);
  const end = start + (cardWidth - 2 * cardPadding) * zoom;
  const gap = width && extra ? 3 * zoom : 0;
  const fit = (left, size) => {
    for (const [low, high] of blocked) {
      if (left + size <= low) break;
      left = Math.max(left, high);
    }
    return left;
  };
  // Split the two groups around a top port. At minimum zoom let them
  // overhang evenly instead of clipping the counters or the system tag.
  const x = fit(start, width || extra);
  const next = fit(x + width + gap, extra);
  if ((extra ? next + extra : x + width) <= end) return [x, next];
  if (!extra) {
    // At low zoom a rising arc can leave just too little room for the tag.
    // Allow a small overhang rather than covering the connection point.
    const overhang = 14;
    const candidates = [x, ...blocked.map(([low]) => low - width)]
      .filter(left => left >= start - overhang && left + width <= end + overhang && fit(left, width) === left);
    candidates.sort((a, b) => Math.abs(a - start) - Math.abs(b - start));
    return [candidates[0] ?? start, start];
  }
  let best, cost = Infinity;
  for (const [first, second] of [[width, extra], [extra, width]]) {
    for (const left of [start, (start + end - first - second - gap) / 2, ...blocked.map(([low]) => low - first)]) {
      const a = fit(left, first);
      const b = fit(a + first + gap, second);
      const overflow = Math.max(0, start - a) + Math.max(0, b + second - end);
      const score = overflow + Math.abs(start - a) * .1;
      if (score < cost) {
        cost = score;
        best = first === width ? [a, b] : [b, a];
      }
    }
  }
  return best;
}

function overCardBadge(screen, badge) {
  if (!badge) return false;
  const bounds = mapView.getBoundingClientRect();
  return containsPoint(badge.getBoundingClientRect(), { x: screen.x + bounds.left, y: screen.y + bounds.top });
}

function cancelPilotPopupHide() {
  clearTimeout(pilotHoverTimer);
  pilotHoverTimer = undefined;
}

function hidePilotPopup() {
  cancelPilotPopupHide();
  if (!pilotHover) return;
  pilotHover = null;
  pilotPopup.hidden = true;
  pilotPopup.replaceChildren();
}

function deferPilotPopupHide() {
  if (!pilotHover || pilotHoverTimer !== undefined) return;
  pilotHoverTimer = setTimeout(hidePilotPopup, 180);
}

function pilotPopupIcon(kind, id) {
  const icon = elem("span", "map-pilot-icon map-pilot-" + kind);
  if (Number.isSafeInteger(id) && id > 0) {
    const image = elem("img");
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error", () => image.remove(), { once: true });
    const path = kind === "portrait" ? "characters/" + id + "/portrait"
      : kind === "corporation" || kind === "alliance" ? kind + "s/" + id + "/logo" : "types/" + id + "/icon";
    image.src = "https://images.evetech.net/" + path + "?size=32";
    icon.append(image);
  }
  return icon;
}

function pilotRow(pilot, kind) {
  const label = pilotStatuses[kind];
  const portrait = pilotPopupIcon("portrait", pilot.id);
  const indicator = elem("i", "status" + (kind === "online" ? " live" : kind === "unknown" ? " stale" : ""));
  indicator.setAttribute("role", "img");
  indicator.setAttribute("aria-label", label);
  portrait.title = label;
  portrait.append(indicator);
  const name = elem("span", "map-pilot-name", pilot.name);
  name.title = pilot.name;
  const entry = elem("li", "map-pilot-entry");
  entry.append(portrait, name);
  const shipName = pilot.ship || (pilot.ship_type_id && t("Тип #") + pilot.ship_type_id);
  if (shipName) {
    const ship = elem("span", "map-pilot-ship", shipName);
    ship.title = shipName;
    entry.append(ship, pilotPopupIcon("hull", pilot.ship_type_id));
  }
  if (pilot.seen_at) entry.title = t("Проверено ") + timeAgo(pilot.seen_at * 1000);
  return entry;
}

function updateIntelPopup(id) {
  const card = mapCards.get(id), intel = state.kspace.get(id);
  if (!card || card.intel.hidden || !intel) return hidePilotPopup();
  const minute = Math.floor(Date.now() / 60000);
  if (pilotHover?.intel !== intel || pilotHover.minute !== minute) {
    const lines = kspaceLines(intel).map(text => elem("div", "", text));
    const body = elem("div", "map-intel-details");
    body.append(...lines);
    pilotPopup.replaceChildren(body);
    pilotHover = { id, intel, minute };
  }
  positionPilotPopup(card.intel);
}

function updateKillPopup(id) {
  const card = mapCards.get(id);
  const feed = state.feeds.get(id);
  if (!card?.killCount || !feed?.data) return hidePilotPopup();
  const now = Date.now();
  if (pilotHover?.kills !== feed || pilotHover.count !== card.killCount || pilotHover.minute !== Math.floor(now / 60000)) {
    const heading = elem("div", "map-pilot-heading", systemName(id) + t(" · Киллы за час · ") + card.killCount);
    const entries = elem("ul", "map-pilot-list");
    for (const kill of feed.data.kills) {
      const time = Date.parse(kill.time);
      if (!(time <= now && time > now - 3600000)) continue;
      const entry = elem("li", "map-pilot-entry map-kill-entry");
      const victim = kill.victim || kill.ship || t("Структура");
      const name = elem("span", "map-pilot-name", victim);
      const ship = elem("span", "map-pilot-ship", kill.victim ? kill.ship : "");
      entry.append(pilotPopupIcon("hull", kill.ship_id), name, ship, elem("small", "", timeAgo(time)));
      entries.append(entry);
    }
    if (card.killCount > entries.childElementCount) {
      entries.append(elem("li", "map-kill-more", t("Ещё ") + (card.killCount - entries.childElementCount)));
    }
    pilotPopup.replaceChildren(heading, entries);
    pilotHover = { id, kills: feed, count: card.killCount, minute: Math.floor(now / 60000) };
  }
  positionPilotPopup(card.kills);
}

function updatePilotPopup(id, source = null) {
  const badge = source || mapCards.get(id)?.pilotBadge;
  const pilots = state.pilotsBySystem.get(id);
  if (!badge?.isConnected || !pilots?.online.length) return hidePilotPopup();
  if (pilotHover?.pilots !== pilots) {
    const heading = elem("div", "map-pilot-heading", systemName(id));
    const entries = elem("ul", "map-pilot-list");
    for (const pilot of pilots.online) entries.append(pilotRow(pilot, "online"));
    pilotPopup.replaceChildren(heading, entries);
  }
  pilotHover = { id, pilots, source };
  positionPilotPopup(badge);
}

function positionPilotPopup(badge, popup = pilotPopup, bounds = badge) {
  popup.hidden = false;
  const anchor = badge.getBoundingClientRect();
  const width = popup.offsetWidth;
  const height = popup.offsetHeight;
  const gap = 6;
  const { top, bottom } = anchor;
  const { left, right } = bounds === badge ? anchor : bounds.getBoundingClientRect();
  const maxX = Math.max(gap, innerWidth - width - gap);
  const maxY = Math.max(gap, innerHeight - height - gap);
  const fitsRight = right + gap <= maxX;
  const fitsLeft = left - width - gap >= gap;
  const x = fitsRight ? right + gap : fitsLeft ? left - width - gap : Math.min(maxX, Math.max(gap, left));
  const y = fitsRight || fitsLeft ? top - 8 : bottom + gap <= maxY ? bottom + gap : top - height - gap;
  popup.style.left = x + "px";
  popup.style.top = Math.min(maxY, Math.max(gap, y)) + "px";
}

function screenPoint(event) {
  const bounds = mapView.getBoundingClientRect();
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
}

function selectionRectangle(from, to) {
  const x = Math.max(0, Math.min(view.width, to.x));
  const y = Math.max(0, Math.min(view.height, to.y));
  return { left: Math.min(from.x, x), top: Math.min(from.y, y), right: Math.max(from.x, x), bottom: Math.max(from.y, y) };
}

function showSelectionRectangle(rect) {
  const box = $("selection-box");
  box.style.left = rect.left + "px";
  box.style.top = rect.top + "px";
  box.style.width = rect.right - rect.left + "px";
  box.style.height = rect.bottom - rect.top + "px";
  box.hidden = false;
}

function nodesInRectangle(rect) {
  const first = graphPoint({ x: rect.left, y: rect.top });
  const last = graphPoint({ x: rect.right, y: rect.bottom });
  const ids = [];
  for (const [id, point] of view.scene?.points || []) {
    const scale = point.scale || 1;
    const halfWidth = cardWidth * scale / 2;
    const halfHeight = cardHeight * scale / 2;
    if (point.x + halfWidth >= first.x && point.x - halfWidth <= last.x
      && point.y + halfHeight >= first.y && point.y - halfHeight <= last.y) ids.push(id);
  }
  return ids;
}

function inverseTilt(x, y, pitchSin, pitchCos) {
  const depth = pitchSin / view.distance;
  const stretchedY = y / Math.max(pitchCos / 4, pitchCos + y * depth);
  return { x: x * (1 - stretchedY * depth), y: stretchedY / tiltStretch };
}

function graphPoint(point) {
  return { x: (point.x - view.width / 2 - view.x) / view.scale, y: (point.y - view.height / 2 - view.y) / view.scale };
}

function zoom(factor, point) {
  if (!point) {
    const { dx, dy } = focusArea();
    point = { x: view.width / 2 + dx, y: view.height / 2 + dy };
  }
  view.flight = null;
  const scale = Math.min(maxManualScale, Math.max(Math.min(minManualScale, view.fitScale), view.scale * factor));
  if (scale === view.scale) return;
  if (view.motion) view.motion.camera = false;
  hidePilotPopup();
  view.fitted = false;
  Object.assign(view, zoomAt(view, point, scale));
  queueDraw();
}

function edgeDistance(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const fraction = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(point.x - start.x - fraction * dx, point.y - start.y - fraction * dy);
}

function hitNode(point) {
  let front = null;
  for (const [id, node] of view.scene.points) {
    const scale = node.scale || 1;
    if (Math.abs(node.x - point.x) <= cardWidth * scale / 2 && Math.abs(node.y - point.y) <= cardHeight * scale / 2
      && (front === null || node.y >= view.scene.points.get(front).y)) front = id;
  }
  return front;
}

function portLocation(port) {
  return port && view.scene?.ports?.get(port.id)?.find((entry) => entry.key === port.key)?.point;
}

function k162Diameter(zoom) {
  return Math.min(maxK162Diameter, cardHeight * zoom * .65, Math.max(12, 21 * zoom));
}

function nearestPort(point, id, includeK162Radius = false) {
  let key = null;
  let distance = Infinity;
  const center = view.scene.points.get(id);
  const radius = includeK162Radius ? k162Diameter((center.scale || 1) * view.scale) / (2 * view.scale) : 0;
  for (const port of view.scene.ports.get(id)) {
    const d = Math.hypot(port.point.x - point.x, port.point.y - point.y) - (port.k162 ? radius : 0);
    if (d >= distance) continue;
    key = port.key;
    distance = d;
  }
  return { id, key, distance };
}

function hitPort(point) {
  if (!view.scene?.ports || !hasEdits()) return null;
  let hit = null;
  let tolerance = Math.min(cardHeight / 3, 10 / view.scale);
  const searchPadding = tolerance + maxK162Diameter / (2 * view.scale);
  for (const [id, center] of view.scene.points) {
    const scale = center.scale || 1;
    if (Math.abs(center.x - point.x) > cardWidth * scale / 2 + searchPadding
      || Math.abs(center.y - point.y) > cardHeight * scale / 2 + searchPadding) continue;
    // At low zoom keep a draggable centre, even beside a large K162 marker.
    if (state.chainLayout === "manual" && Math.abs(center.x - point.x) < cardWidth * scale / 3
      && Math.abs(center.y - point.y) < cardHeight * scale / 4) continue;
    if (!canEditNode(nodeById(id))) continue;
    const port = nearestPort(point, id, true);
    if (port.distance > tolerance) continue;
    tolerance = port.distance;
    hit = port;
  }
  return hit;
}

function connectionTarget(point, sourceId) {
  const id = hitNode(point);
  if (id === sourceId) return null;
  if (id !== null) return canEditNode(nodeById(id)) ? nearestPort(point, id) : null;
  const port = hitPort(point);
  return port?.id !== sourceId ? port : null;
}

function containsPoint(rect, point) {
  return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
}

function hitTest(screen) {
  if (!state.layout || !view.scene) return null;
  const badge = edgeLabelAt(screen);
  if (badge) return { type: "link", id: badge.linkId };
  const point = graphPoint(screen);
  const id = hitNode(point) ?? view.nodeLabels.findLast((label) => containsPoint(label, screen))?.id;
  if (id !== undefined) return { type: "node", id };
  let best = null;
  let threshold = Math.min(32, Math.max(9, 5 * linkWidth + 1) / view.scale);
  for (const link of state.graph.links) {
    const edge = view.scene.edges.get(link.id);
    if (!edge) continue;
    for (let i = 1; i < edge.length; i++) {
      const distance = edgeDistance(point, edge[i - 1], edge[i]);
      if (distance < threshold) {
        threshold = distance;
        best = { type: "link", id: link.id };
      }
    }
  }
  return best;
}

let menuAnchor = null;
let submenuTrigger = null;
const linkSettings = $("link-settings");
let linkSettingsPosition = null;

function closeSubmenu(restoreFocus = false) {
  $("context-submenu").hidden = true;
  if (!submenuTrigger) return;
  submenuTrigger.setAttribute("aria-expanded", "false");
  if (restoreFocus) submenuTrigger.focus();
  submenuTrigger = null;
}

function closeContextMenu(restoreFocus = false) {
  const menu = $("context-menu");
  if (menu.hidden && linkSettings.hidden) return;
  closeSubmenu();
  menu.hidden = true;
  linkSettings.hidden = true;
  linkSettings.replaceChildren();
  linkSettingsPosition = null;
  if (restoreFocus) (menuAnchor?.isConnected ? menuAnchor : canvas).focus({ preventScroll: true });
  menuAnchor = null;
}

function placeContextMenu(menu, x, y) {
  menu.style.left = Math.max(6, Math.min(x, window.innerWidth - menu.offsetWidth - 6)) + "px";
  menu.style.top = Math.max(6, Math.min(y, window.innerHeight - menu.offsetHeight - 6)) + "px";
}

function resetDialogPosition(dialog) {
  dialog.classList.remove("moved", "front");
  dialog.style.left = dialog.style.top = "";
}

function raiseDialog(dialog) {
  document.querySelector("dialog.front")?.classList.remove("front");
  dialog.classList.add("front");
}

function showFloating(dialog) {
  if (!dialog.open) dialog.show();
  raiseDialog(dialog);
}

function keepDialogsInView() {
  for (const dialog of document.querySelectorAll("dialog.moved[open]")) {
    placeContextMenu(dialog, dialog.offsetLeft, dialog.offsetTop);
  }
}
const dialogObserver = new ResizeObserver(keepDialogsInView);
for (const dialog of [$("dialog"), rollingDialog]) {
  dialogObserver.observe(dialog);
  for (const type of ["pointerdown", "focusin"]) dialog.addEventListener(type, () => {
    if (dialog.classList.contains("floating")) raiseDialog(dialog);
  });
}
window.addEventListener("resize", keepDialogsInView);
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog:modal") ||
      !$("context-menu").hidden || !linkSettings.hidden || document.querySelector(":popover-open")) return;
  const dialog = document.querySelector("dialog.floating.front[open]") || document.querySelector("dialog.floating[open]");
  if (dialog) {
    event.preventDefault();
    dialog.close();
  }
});

function enablePanelDrag(panel, header, onMove) {
  let drag;
  header.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || event.target.closest("button")) return;
    event.preventDefault();
    const rect = panel.getBoundingClientRect();
    drag = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
    header.setPointerCapture(event.pointerId);
  });
  header.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    if (panel instanceof HTMLDialogElement) panel.classList.add("moved");
    placeContextMenu(panel, event.clientX - drag.x, event.clientY - drag.y);
    onMove?.();
  });
  header.addEventListener("lostpointercapture", () => { drag = null; });
}

function openLinkSettings(link, origin) {
  closeContextMenu();
  menuAnchor = origin?.anchor || canvas;
  const bounds = mapView.getBoundingClientRect();
  const edge = view.scene?.edges.get(link.id);
  const midpoint = edge && edgeSpan(edge)?.anchor;
  linkSettingsPosition = {
    x: origin?.x ?? bounds.left + (midpoint?.x ?? view.width / 2),
    y: origin?.y ?? bounds.top + (midpoint?.y ?? view.height / 2),
  };
  const header = elem("div", "link-settings-heading");
  const close = button("×", "icon-button", () => closeContextMenu(true));
  close.setAttribute("aria-label", t("Закрыть настройки связи"));
  header.append(elem("h2", "", systemName(link.a) + " ↔ " + systemName(link.b)), close);
  enablePanelDrag(linkSettings, header, () => {
    linkSettingsPosition = { x: linkSettings.offsetLeft, y: linkSettings.offsetTop };
  });
  linkSettings.replaceChildren(header);
  linkSettings.hidden = false;
  return linkSettings;
}

function placeLinkSettings() {
  if (linkSettingsPosition) placeContextMenu(linkSettings, linkSettingsPosition.x, linkSettingsPosition.y);
}
new ResizeObserver(placeLinkSettings).observe(linkSettings);
window.addEventListener("resize", placeLinkSettings);

function contextItem(label, action, icon, ink) {
  const item = button("", "context-item", action);
  item.setAttribute("role", "menuitem");
  if (icon) {
    const symbol = elem("span", "context-icon", icon);
    symbol.setAttribute("aria-hidden", "true");
    if (ink) symbol.style.setProperty("--icon-color", ink);
    item.append(symbol);
  }
  item.append(elem("span", "context-label", label));
  return item;
}

function contextAction(label, action, icon, ink) {
  return contextItem(label, () => {
    closeContextMenu(true);
    action();
  }, icon, ink);
}

function contextHeaderAction(label, icon, action) {
  const item = contextAction(label, action);
  item.className = "context-main-action";
  item.setAttribute("aria-label", label);
  item.title = label;
  item.textContent = icon;
  return item;
}

async function updateSystem(node, fields, recenter = false) {
  const map = state.mapId;
  await api(mapUrl("/nodes/" + node.id), { method: "PATCH", body: fields });
  if (state.mapId !== map) return;
  await refreshAfterEdit();
  if (recenter && state.mapId === map && !view.fitted) focusSystem(node.id);
}

function submenuItem(label, icon, choices, ink) {
  const trigger = contextItem(label, () => openSubmenu(label, trigger, choices, true), icon, ink);
  const arrow = elem("span", "context-icon", "›");
  arrow.setAttribute("aria-hidden", "true");
  trigger.append(arrow);
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-controls", "context-submenu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.addEventListener("pointerenter", event => {
    if (event.pointerType === "mouse") openSubmenu(label, trigger, choices);
  });
  return trigger;
}

function openSubmenu(label, trigger, choices, focus = false) {
  const submenu = $("context-submenu");
  if (submenuTrigger !== trigger) {
    closeSubmenu();
    submenuTrigger = trigger;
    trigger.setAttribute("aria-expanded", "true");
    submenu.setAttribute("aria-label", label);
    const back = contextItem(label, () => closeSubmenu(true), "‹");
    submenu.replaceChildren(back, ...choices());
    submenu.hidden = false;
    const menuRect = $("context-menu").getBoundingClientRect();
    const right = menuRect.right + submenu.offsetWidth <= window.innerWidth - 6;
    const left = menuRect.left - submenu.offsetWidth >= 6;
    back.hidden = right || left;
    const x = right ? menuRect.right - 1 : left ? menuRect.left - submenu.offsetWidth + 1 : menuRect.left;
    placeContextMenu(submenu, x, right || left ? trigger.getBoundingClientRect().top : menuRect.top);
  }
  if (focus) (submenu.querySelector('[aria-checked="true"]:enabled') || submenu.querySelector('button:not([hidden]):enabled'))?.focus();
}

function statusChoices(node) {
  const current = nodeById(node.id)?.status || node.status;
  return Object.entries(systemStatuses).map(([status, name]) => {
    const option = contextAction(status === "none" ? t("Сбросить") : name, () => {
      if (status !== current) runAction(() => updateSystem(node, { status }));
    }, status === "none" ? "⊘" : "ϟ", statusColors[status]);
    option.setAttribute("role", "menuitemradio");
    option.setAttribute("aria-checked", String(status === current));
    return option;
  });
}

function chainTreeChoices(id) {
  const current = state.layout.positions.get(id)?.tree?.direction ?? null;
  return [
    ["down", "↓", t("Дерево вниз")], ["up", "↑", t("Дерево вверх")],
    ["right", "→", t("Дерево вправо")], ["left", "←", t("Дерево влево")],
    [null, "✥", t("Вручную")],
  ].map(([tree, icon, label]) => {
    const option = contextAction(label, () => {
      if (state.chainLayout !== "manual" || !nodeById(id)?.pinned) return;
      const before = mapScene();
      updateGraph(true, { id, tree });
      render();
      reflowGraph(before, before.points.has(id) ? id : null);
      queueDraw();
    }, icon);
    option.setAttribute("role", "menuitemradio");
    option.setAttribute("aria-checked", String(current === tree));
    return option;
  });
}

function originChoices(node) {
  return state.map.nodes.filter(n => n.pinned).map(pin => {
    const checked = node.origins.includes(pin.id);
    const option = contextAction(pin.label || pin.name, () => {
      const origins = checked ? node.origins.filter(id => id !== pin.id) : [...node.origins, pin.id];
      runAction(() => updateSystem(node, { origins }));
    }, "⚑", statusColors[pin.status]);
    option.setAttribute("role", "menuitemcheckbox");
    option.setAttribute("aria-checked", String(checked));
    option.disabled = pin.id === node.id || (checked && node.origins.length === 1);
    return option;
  });
}

const canMoveSystems = ids => canAdmin() && state.map.nodes.some(node => node.pinned)
  && [...ids].some(id => nodeById(id) && !nodeById(id).pinned);

async function moveSystems(ids, pin) {
  const map = state.mapId;
  const systems = [...ids].filter(id => nodeById(id));
  const { body: moved } = await api(mapUrl("/origins"), { method: "PUT", body: { systems, origin: pin.id } });
  if (state.mapId === map) await refreshAfterEdit();
  notify(t("Перенесено в цепочку «") + (pin.label || pin.name) + "»: " + countText(moved, [t("система"), t("системы"), t("систем")])
    + (moved < systems.length ? t(" · закреплённые пропущены (") + number.format(systems.length - moved) + ")" : ""));
}

function openGroupMenu(ids, clientX, clientY, anchor) {
  closeContextMenu();
  const menu = $("context-menu");
  menu.setAttribute("aria-label", t("Действия на карте"));
  const items = [];
  if (canMoveSystems(ids)) {
    items.push(elem("div", "context-title", t("Перенести в цепочку")));
    for (const pin of state.map.nodes.filter(node => node.pinned)) {
      items.push(contextAction(pin.label || pin.name, () => runAction(() => moveSystems(ids, pin)), "⚑", statusColors[pin.status]));
    }
  }
  if ([...ids].every(canRemove)) {
    if (items.length) items.push(elem("hr", "context-divider"));
    items.push(contextAction(t("Удалить выделенные"), () => runAction(() => deleteSystems([...ids])), "×", "var(--red)"));
  }
  if (!items.length) return;
  menu.replaceChildren(...items);
  menuAnchor = anchor;
  menu.hidden = false;
  placeContextMenu(menu, clientX, clientY);
  menu.querySelector("[role=menuitem]").focus();
}

const pendingWaypoints = new Set();
function openRouteWaypoints(cell, destination, event, route = null) {
  event.preventDefault();
  closeContextMenu();
  hideRoutePreview();
  const entrances = route?.entrances ?? [];
  const menu = $("context-menu");
  const title = elem("div", "context-title route-waypoint-title", (route ? route.mode + " · " : "") + t("Заменить маршрут в EVE"));
  title.append(elem("strong", "", [...entrances, destination].map(s => s.name).join(" → ")));
  if (route?.warnings.blocked.size) title.append(elem("div", "form-error", t("Выбранный корабль не проходит")));
  menu.setAttribute("aria-label", t("Задать маршрут в EVE · ") + destination.name);
  menu.replaceChildren(title, elem("hr", "context-divider"), ...waypointChoices(destination, entrances));
  menuAnchor = cell;
  menu.hidden = false;
  const rect = cell.getBoundingClientRect();
  placeContextMenu(menu, event.clientX || rect.right, event.clientY || rect.bottom);
  menu.tabIndex = -1;
  (menu.querySelector("button:not(:disabled)") || menu).focus({ preventScroll: true });
}

async function setDestination(node, pilots, entrances = null) {
  const path = mapUrl((entrances ? "/routes/" : "/nodes/") + node.id + "/waypoint");
  const results = await Promise.all(pilots.map(async pilot => {
    if (!pilot.waypoint) return pilot.name + t(" — обновите вход через EVE");
    if (pendingWaypoints.has(pilot.id)) return pilot.name + t(" — уже отправляется");
    pendingWaypoints.add(pilot.id);
    try {
      const body = { character_id: pilot.id, replace_route: true };
      if (entrances) body.via = waypointIds(entrances, pilot.system_id);
      await api(path, { method: "POST", body });
      return null;
    } catch (error) {
      if (error.status === 428) setWaypointPermission(pilot.id, false);
      return pilot.name + " — " + error.message;
    } finally {
      pendingWaypoints.delete(pilot.id);
    }
  }));
  const errors = results.filter(Boolean);
  const count = pilots.length - errors.length;
  const success = pilots.length === 1 ? pilots[0].name : count + t(" из ") + pilots.length;
  notify([count ? t("Назначение — ") + node.name + " · " + success : t("Не удалось задать назначение ") + node.name,
    ...errors].join(" · "));
}

function waypointChoices(node, entrances = null) {
  const online = myCharacters().filter(c => pilotStatus(c) === "online");
  if (state.me.demo || !online.length) {
    return [elem("div", "context-title", state.me.demo ? t("В демо отправка отключена") : t("Нет персонажей в игре"))];
  }
  const ready = online.filter(c => c.waypoint);
  const all = contextAction(t("Все"), () => setDestination(node, ready, entrances), "⚑", "var(--cyan)");
  all.disabled = !ready.length;
  all.title = ready.length ? t("Заменить маршрут у всех подключённых пилотов в игре")
    : t("Обновите вход для персонажа в игре");
  if (ready.length) all.append(elem("small", "", String(ready.length)));
  const items = [all, elem("hr", "context-divider")];
  for (const pilot of online) {
    const option = contextAction(pilot.name, () => pilot.waypoint ? setDestination(node, [pilot], entrances) : location.assign("/auth/eve?reconnect=" + pilot.id));
    option.prepend(pilotPopupIcon("portrait", pilot.id));
    option.classList.add("waypoint-option");
    if (!pilot.waypoint) {
      option.append(elem("small", "", t("Обновить вход")));
      option.title = t("Повторно войти через EVE за ") + pilot.name;
    } else option.title = t("Заменить маршрут · ") + node.name;
    items.push(option);
  }
  return items;
}

function buildSystemContextMenu(menu, node) {
  menu.setAttribute("aria-label", t("Действия на карте"));
  const editable = canEditNode(node);
  const title = elem("div", "context-title", node.name);
  title.append(elem("small", "", systemDetail(node)));
  const header = elem("div", "context-header");
  header.append(title, contextHeaderAction(t("Копировать название системы"), "⧉", () => copySystemName(node)));
  if (editable) header.append(contextHeaderAction(t("Настройки системы"), "✎", () => nodeDialog(node)));
  menu.replaceChildren(header, elem("hr", "context-divider"));
  let status;
  if (editable) {
    status = submenuItem(t("Статус"), "ϟ", () => statusChoices(node), statusColors[node.status]);
    menu.append(status,
      contextAction(hasRally(node.id) ? t("Снять пинг RALLY") : t("Пинг RALLY"),
        () => runAction(() => toggleRally(node.id)), "◎", "var(--cyan)"));
  }
  if (canAdmin()) {
    menu.append(elem("hr", "context-divider"));
    // A cut-off branch always becomes a chain of its own, so there is nothing to choose.
    if (!node.pinned && node.origins.length && !isCutOff(node.id, state.map.nodes, state.map.links)) {
      menu.append(submenuItem(t("Закрепить"), "🔒︎", () => [
        contextAction(t("Добавить цепочку"), () => runAction(() => updateSystem(node, { pinned: true }, true)), "+"),
        contextAction(t("Отделить ветку"), () => runAction(() => updateSystem(node, { pinned: true, split_branch: true }, true)), "⑂"),
      ]));
    } else {
      menu.append(contextAction(node.pinned ? t("Открепить") : t("Закрепить"), () => runAction(() => updateSystem(node, { pinned: !node.pinned }, true)), node.pinned ? "🔓︎" : "🔒︎"));
    }
    if (state.map.nodes.some(n => n.pinned && n.id !== node.id)) {
      menu.append(submenuItem(t("Принадлежность"), "⚑", () => originChoices(node)));
    }
  }
  const kspace = node.id >= 30000000 && node.id < 31000000;
  if (kspace || (!state.me.demo && myCharacters().some(c => pilotStatus(c) === "online"))) {
    const label = kspace ? t("Задать маршрут в EVE") : t("Задать назначение");
    menu.append(submenuItem(label, "⚑", () => waypointChoices(node), "var(--cyan)"));
  }
  if (node.pinned && state.chainLayout === "manual") {
    menu.append(submenuItem(t("Разложить цепочку"), "⑂", () => chainTreeChoices(node.id)));
  }
  menu.append(contextAction(t("Центрировать на карте"), () => focusSystem(node.id), "⊙"));
  const p = state.layout.points.get(node.id);
  if (!state.layout.tree && p?.depth && branchDirections().has(branchKey(p.root, p.parent, node.id))) {
    menu.append(contextAction(t("Сбросить направление ветви"), () => setBranchDirection(node.id, null), "↺"));
  }
  if (editable && !node.pinned && canRemove(node.id)) {
    menu.append(contextAction(t("Удалить систему"), () => runAction(() => deleteSystems([node.id])), "×", "var(--red)"));
  }
  return status;
}

function openContextMenu(hit, clientX, clientY, anchor = canvas) {
  const node = hit.type === "node" ? nodeById(hit.id) : null;
  const link = hit.type === "link" ? linkById(hit.id) : null;
  if (!node && !link) return;
  const group = selectedNodes();
  if (node && group?.has(node.id)) return openGroupMenu(group, clientX, clientY, anchor);
  closeContextMenu();
  select(hit.type, hit.id);
  if (link) {
    if (canEditLink(link)) linkDialog(link, null, { x: clientX, y: clientY, anchor });
    return;
  }
  const menu = $("context-menu");
  const status = buildSystemContextMenu(menu, node);
  menuAnchor = anchor;
  menu.hidden = false;
  placeContextMenu(menu, clientX, clientY);
  (status || menu.querySelector("[role=menuitem]")).focus();
}

function handleContextMenuKey(event) {
  const submenu = event.currentTarget.id === "context-submenu";
  const items = [...event.currentTarget.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]')].filter((item) => !item.hidden && !item.disabled);
  const current = items.indexOf(document.activeElement);
  if (submenu && (event.key === "ArrowLeft" || event.key === "Escape")) {
    event.preventDefault();
    closeSubmenu(true);
  } else if (event.key === "ArrowRight" && document.activeElement?.getAttribute("aria-haspopup") === "menu") {
    event.preventDefault();
    document.activeElement.click();
  } else if (event.key === "Escape" || event.key === "Tab") {
    event.preventDefault();
    closeContextMenu(true);
  } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (items.length + current + (event.key === "ArrowDown" ? 1 : -1)) % items.length;
    items[next]?.focus();
  }
}

$("context-menu").addEventListener("keydown", handleContextMenuKey);
$("context-submenu").addEventListener("keydown", handleContextMenuKey);
linkSettings.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  event.preventDefault();
  closeContextMenu(true);
});
// On release the browser can target an overlay that just opened above the canvas.
document.addEventListener("contextmenu", (event) => {
  const target = event.target;
  if (target.isContentEditable || target.closest("input, textarea, select, a[href]")) return;
  if (target.closest("#workspace, .context-menu, #link-settings, #map-pilot-popup")) event.preventDefault();
});
function dismissOutsideMenu(event) {
  if (!event.target.closest(".context-menu, #link-settings")) closeContextMenu();
}
document.addEventListener("focusin", dismissOutsideMenu);
document.addEventListener("pointerdown", (event) => {
  dismissOutsideMenu(event);
  if (event.target !== canvas && !pilotPopup.contains(event.target)) hidePilotPopup();
});
window.addEventListener("resize", () => closeContextMenu());
window.addEventListener("blur", () => {
  clearPointer();
  closeContextMenu();
});

function clearPointer() {
  const current = pointer;
  pointer = null;
  canvas.classList.remove("dragging", "rotating", "connecting", "selecting", "over-port");
  orbitStart.hidden = true;
  if (current?.selecting) $("selection-box").hidden = true;
  if (current && canvas.hasPointerCapture(current.id)) canvas.releasePointerCapture(current.id);
  if (current?.manual) view.scene = current.manual.scene;
  if (current?.source || current?.branch || current?.manual) queueDraw();
}

// A manual camera keeps its zoom. Pan only if shrinking the viewport would
// clip the selection, without pulling off-screen selections back into view.
function keepSelectionVisible(width, height) {
  const scene = view.scene;
  const node = scene.points.get(selectedNode()?.id);
  const edge = scene.edges.get(selectedLink()?.id);
  const point = node ? toScreen(node) : edge && edgeSpan(edge)?.anchor;
  if (!point) return;
  const scale = scene.cardScale * view.scale;
  const padX = node ? cardWidth / 2 * scale + 12 : 40;
  const padY = node ? cardHeight / 2 * scale + 32 : 24;
  if (point.x < -padX || point.x > view.width + padX || point.y < -padY || point.y > view.height + padY) return;
  const shift = (value, before, after, pad) => {
    if (after >= before) return 0;
    const offset = value - before / 2;
    const limit = Math.max(0, after / 2 - pad);
    return Math.max(-limit, Math.min(limit, offset)) - offset;
  };
  view.x += shift(point.x, view.width, width, padX);
  view.y += shift(point.y, view.height, height, padY);
}

function resizeCanvas() {
  const width = mapView.clientWidth;
  const height = mapView.clientHeight;
  if (!width || !height) return;
  const first = view.width === 1;
  if (view.scene && !view.fitted && !view.flight && (width < view.width || height < view.height)) {
    keepSelectionVisible(width, height);
  }
  view.width = width;
  view.height = height;
  view.dpr = Math.min(devicePixelRatio || 1, 2);
  view.distance = Math.max(500, height * 1.85);
  // Size the ground for the steepest angle so dragging never reallocates the canvas.
  const far = inverseTilt(-width / 2, -height / 2, Math.sin(maxPitch * radians), Math.cos(maxPitch * radians));
  const near = inverseTilt(0, height / 2, Math.sin(maxPitch * radians), Math.cos(maxPitch * radians));
  const shiftX = view.perspective ? Math.ceil(Math.max(0, -width / 2 - far.x)) + 2 : 0;
  const shiftY = view.perspective ? Math.ceil(Math.max(0, -height / 2 - far.y)) + 2 : 0;
  const planeWidth = width + 2 * shiftX;
  const planeHeight = (view.perspective ? Math.max(height, Math.ceil(height / 2 + near.y)) + 2 : height) + shiftY;
  const planeDpr = view.perspective ? Math.min(view.dpr, 1.25) : view.dpr;
  view.plane = { width: planeWidth, height: planeHeight, shiftX, shiftY, dpr: planeDpr };
  ground.style.left = -shiftX + "px";
  ground.style.top = -shiftY + "px";
  ground.style.width = planeWidth + "px";
  ground.style.height = planeHeight + "px";
  ground.style.transformOrigin = `${width / 2 + shiftX}px ${height / 2 + shiftY}px`;
  updateGroundTilt();
  const gw = Math.ceil(planeWidth * planeDpr), gh = Math.ceil(planeHeight * planeDpr);
  if (first || ground.width !== gw || ground.height !== gh) {
    ground.width = gw;
    ground.height = gh;
    groundContext.setTransform(planeDpr, 0, 0, planeDpr, 0, 0);
    starfield(groundContext, planeWidth, planeHeight);
  }
  const canvasWidth = Math.round(width * view.dpr);
  const canvasHeight = Math.round(height * view.dpr);
  if (canvas.width !== canvasWidth) canvas.width = canvasWidth;
  if (canvas.height !== canvasHeight) canvas.height = canvasHeight;
  if (first || view.fitted) fitView();
  else queueDraw();
}

function updateGroundTilt() {
  ground.style.transform = view.perspective ? `perspective(${view.distance}px) rotateX(${view.pitch}deg) scaleY(${tiltStretch})` : "";
}

function changeCamera(perspective, yaw, pitch, pivot) {
  finishReflow();
  view.flight = null;
  const center = { x: -view.x / view.scale, y: -view.y / view.scale };
  const anchor = pivot ?? mapScene()?.unproject?.(center) ?? center;
  view.perspective = perspective;
  view.yaw = yaw % 360;
  view.pitch = Math.max(minPitch, Math.min(maxPitch, pitch));
  view.scene = null;
  const next = mapScene()?.project?.(anchor) ?? anchor;
  view.x = -next.x * view.scale;
  view.y = -next.y * view.scale;
}

function rotateCamera(follow, dx, dy) {
  const { yaw, pitch } = orbitAngles(view, follow, dx, dy);
  changeCamera(true, yaw, pitch, follow?.pivot);
  updateGroundTilt();
  queueDraw();
}

function setPerspective(enabled) {
  if (view.perspective === enabled) return;
  clearPointer();
  hidePilotPopup();
  changeCamera(enabled, view.yaw, view.pitch);
  $("map-2d").setAttribute("aria-pressed", String(!enabled));
  $("map-3d").setAttribute("aria-pressed", String(enabled));
  resizeCanvas();
}

const cameraSettings = $("camera-settings");
let bindings = cameraBindings(localStorage.getItem("holr.camera"));
choiceGroup(cameraSettings, "pan", t("Перемещение · Pan"), cameraGestures, bindings.pan);
choiceGroup(cameraSettings, "orbit", t("Вращение · Orbit 3D"), cameraGestures, bindings.orbit);
const followOrbit = input("", { type: "checkbox", checked: localStorage.getItem("holr.followOrbit") === "true" });
const followLabel = elem("label", "tracking-toggle");
followLabel.title = t("Вращать карту вокруг центра экрана, ведя выбранную точку за курсором");
followLabel.append(followOrbit, t("Следовать за мышью"));
cameraSettings.append(followLabel);

function updateCameraControls() {
  const pan = cameraGestures[bindings.pan], orbit = cameraGestures[bindings.orbit];
  $("camera-button").title = t("Управление мышью\nPan · ") + pan + "\nOrbit 3D · " + orbit;
  $("map-2d").title = t("Вид сверху · Перемещение ") + pan;
  $("map-3d").title = t("Перспектива · Перемещение ") + pan + t(" · Вращение ") + orbit;
  for (const action of ["pan", "orbit"]) cameraSettings.elements.namedItem(action).value = bindings[action];
}

updateCameraControls();
cameraSettings.addEventListener("change", ({ target }) => {
  if (target === followOrbit) {
    localStorage.setItem("holr.followOrbit", String(followOrbit.checked));
    return;
  }
  if (target.name !== "pan" && target.name !== "orbit") return;
  bindings = bindCamera(bindings, target.name, target.value);
  updateCameraControls();
  localStorage.setItem("holr.camera", bindings.pan + "," + bindings.orbit);
});

for (const trigger of $("map-tools").querySelectorAll("[popovertarget]")) {
  const panel = trigger.popoverTargetElement;
  function placeSettings() {
    if (!panel.matches(":popover-open")) return;
    const rect = trigger.getBoundingClientRect();
    const left = Math.max($("map-tools").getBoundingClientRect().left, rect.left + (rect.width - panel.offsetWidth) / 2);
    placeContextMenu(panel, left, rect.top - panel.offsetHeight - 9);
  }
  panel.addEventListener("toggle", placeSettings);
  new ResizeObserver(placeSettings).observe($("map-tools"));
  window.addEventListener("resize", placeSettings);
}

new ResizeObserver(resizeCanvas).observe(mapView);
const overlayObserver = new ResizeObserver(queueDraw);
overlayObserver.observe($("inspector"));
overlayObserver.observe($("map-tools"));
setPerspective(localStorage.getItem("holr.mapView") === "3d");
for (const mode of ["2d", "3d"]) $("map-" + mode).addEventListener("click", () => {
  setPerspective(mode === "3d");
  localStorage.setItem("holr.mapView", mode);
});

canvas.addEventListener("wheel", (event) => {
  if (!state.map?.nodes.length) return;
  event.preventDefault();
  if (pointer) return;
  closeContextMenu();
  zoom(Math.exp(-Math.max(-160, Math.min(160, event.deltaY)) / 430), screenPoint(event));
}, { passive: false });
canvas.addEventListener("contextmenu", (event) => {
  // Browsers dispatch this on either press or release. Resolve mouse clicks
  // on pointerup, once we know whether the camera has been dragged.
  if (event.button === 2 && event.pointerType !== "touch") return;
  hidePilotPopup();
  const hit = hitTest(screenPoint(event));
  if (!hit) return closeContextMenu();
  openContextMenu(hit, event.clientX, event.clientY);
});
canvas.addEventListener("dblclick", (event) => {
  if (event.button !== 0 || $("dialog").open || !hasEdits() || event.altKey || event.shiftKey) return;
  const hit = hitTest(screenPoint(event));
  if (canEditMap() && !hit && (!state.map.nodes.length || doubleClickTarget?.type === "background")) {
    nodeDialog();
    return;
  }
  if (hit?.type === "node") {
    const node = nodeById(hit.id);
    if (canEditNode(node)) {
      hidePilotPopup();
      nodeDialog(node);
    }
    return;
  }
  if (doubleClickTarget?.type !== "link") return;
  const link = linkById(doubleClickTarget.id);
  if (canEditLink(link)) linkDialog(link, null, { x: event.clientX, y: event.clientY, anchor: canvas });
});
canvas.addEventListener("keydown", (event) => {
  if (event.defaultPrevented) return;
  if (event.key === "Escape") hidePilotPopup();
  if (pointer) {
    if (event.key === "Escape") {
      event.preventDefault();
      clearPointer();
    }
    return;
  }
  if (event.key === "Escape" && state.selection && $("context-menu").hidden && $("link-settings").hidden) {
    event.preventDefault();
    setSelection(null);
  } else if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
    if (!state.selection) return;
    event.preventDefault();
    const bounds = mapView.getBoundingClientRect();
    const group = selectedNodes();
    openContextMenu(group ? { type: "node", id: [...group][0] } : state.selection,
      bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
  } else if (["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(event.key) && state.map?.nodes.length) {
    event.preventDefault();
    const nodes = state.graph.nodes;
    const current = nodes.findIndex((node) => node.id === selectedNode()?.id);
    const direction = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : -1;
    const index = current < 0 ? 0 : (nodes.length + current + direction) % nodes.length;
    focusSystem(nodes[index].id);
  }
});
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || pointer || document.querySelector("dialog[open]") || !hasEdits() ||
      !$("workspace").clientHeight) return;
  const target = event.target;
  if (!(target instanceof Element) || editingField(target)) return;
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey &&
    (event.code === "KeyZ" || event.key.toLowerCase() === "z")) {
    const undoHide = $("undo-hide-chain");
    if (undoHide && !$("toast").hidden) {
      event.preventDefault();
      if (!event.repeat) undoHide.click();
      return;
    }
    if (pendingSignatureUndo()) {
      event.preventDefault();
      if (!event.repeat && !signatureUndo.disabled) runAction(undoSignatures, signatureUndo);
      return;
    }
    if (target.closest(".system-signatures")) return;
    event.preventDefault();
    closeContextMenu();
    if (!event.repeat && canEditMap()) runAction(undoDeletion);
    return;
  }
  if (event.key !== "Delete" || event.repeat || target.closest(".system-signatures") || !target.closest(".map-workspace, #system-list, #inspector")) return;
  const group = selectedNodes();
  const node = selectedNode();
  if (!group && !node) return;
  event.preventDefault();
  closeContextMenu();
  runAction(() => deleteSystems(group ? [...group] : [node.id]));
});
function edgeLabelAt(screen) {
  return view.edgeLabels.findLast((label) => containsPoint(label, screen));
}

function branchHandle(screen, wholeCard) {
  if (!state.layout || state.chainLayout !== "radial" || view.motion || edgeLabelAt(screen)) return null;
  const label = view.nodeLabels.findLast(item => containsPoint(item, screen));
  const id = label?.id ?? (wholeCard ? hitNode(graphPoint(screen)) : null);
  if (!state.layout.points.get(id)?.depth) return null;
  return { id, center: toScreen(view.scene.points.get(id)), layout: state.layout };
}

function branchPreview(gesture, screen) {
  const { id, center, layout } = gesture.branch;
  if (state.layout !== layout) return null;
  const cursor = graphPoint({ x: center.x + screen.x - gesture.screen.x, y: center.y + screen.y - gesture.screen.y });
  return branchTarget(layout, view.scene, id, cursor);
}

function manualViewport(scene) {
  // Freeze visibility at grab time. During a drag the card being moved may
  // cover another one or leave the canvas, but that must not change the rules.
  const visible = new Set();
  const panel = $("inspector");
  const cover = panel.hidden ? null : panel.getBoundingClientRect();
  const bounds = canvas.getBoundingClientRect();
  for (const [id, card] of mapCards) {
    const box = card.element.getBoundingClientRect();
    const left = Math.max(bounds.left, box.left), right = Math.min(bounds.right, box.right);
    const top = Math.max(bounds.top, box.top), bottom = Math.min(bounds.bottom, box.bottom);
    if (left >= right || top >= bottom) continue;
    if (cover && left >= cover.left && right <= cover.right && top >= cover.top && bottom <= cover.bottom) continue;
    visible.add(id);
  }
  return { visible, project: scene.project, cardScale: scene.cardScale };
}

function dragTarget(gesture, screen) {
  const { id, ids, scene, viewport } = gesture.manual;
  const start = scene.points.get(id);
  const center = { x: start.x + (screen.x - gesture.screen.x) / view.scale,
    y: start.y + (screen.y - gesture.screen.y) / view.scale };
  return manualTarget(state.layout.points, id, scene.unproject?.(center) ?? center, viewport, ids);
}

canvas.addEventListener("pointerdown", (event) => {
  if (!state.map?.nodes.length || pointer || (event.button !== 0 && event.button !== 2)) return;
  if (view.motion) view.motion.camera = false;
  view.flight = null;
  hidePilotPopup();
  const screen = screenPoint(event);
  const right = event.button === 2;
  const selecting = !right && event.shiftKey && hasEdits();
  const branch = right || event.altKey || selecting ? null : branchHandle(screen, event.ctrlKey);
  const source = right || event.altKey || selecting || branch || edgeLabelAt(screen) ? null : hitPort(graphPoint(screen));
  const hit = state.chainLayout === "manual" && !right && !event.altKey && !selecting && !source && !view.motion
    ? hitTest(screen) : null;
  let manual = null;
  if (hit?.type === "node") {
    const group = selectedNodes();
    const ids = group?.has(hit.id) ? group : new Set([hit.id]);
    manual = { id: hit.id, ids, scene: view.scene, viewport: manualViewport(view.scene) };
  }
  const drag = source || selecting || branch || manual ? null : cameraDrag(bindings, event, view.perspective);
  let follow = null, orbitMarker = null;
  if (drag === "orbit" && followOrbit.checked) {
    const point = graphPoint(screen);
    const scene = view.motion?.to ?? mapScene();
    const center = { x: -view.x / view.scale, y: -view.y / view.scale };
    follow = scene.beginOrbit(center, point, hitNode(point), view.scale);
    if (follow) orbitMarker = follow.marker;
    else {
      // Within the pivot dead zone the camera uses ordinary orbit controls.
      const start = scene.unproject(point);
      orbitMarker = current => current.project(start);
    }
  }
  pointer = { id: event.pointerId, screen, x: view.x, y: view.y, right, alt: event.altKey, drag,
    moved: false, source, current: screen, follow, orbitMarker, selecting, branch, manual };
  canvas.classList.remove("over-port");
  if (selecting) {
    event.preventDefault();
    canvas.focus({ preventScroll: true });
    canvas.classList.add("selecting");
  } else if (manual) {
    canvas.focus({ preventScroll: true });
    canvas.classList.add("dragging");
  } else if (branch) {
    canvas.focus({ preventScroll: true });
    canvas.classList.add("rotating");
  } else if (source) {
    canvas.focus({ preventScroll: true });
    canvas.classList.add("connecting");
  } else if (right || event.altKey) {
    event.preventDefault();
    canvas.focus({ preventScroll: true });
  }
  canvas.setPointerCapture(event.pointerId);
});
function updateMapTooltip(screen, hit = hitTest(screen), port = hitPort(graphPoint(screen))) {
  tooltipGraph = state.graph;
  const marker = view.systemMarkers.findLast(item => containsPoint(item, screen));
  canvas.classList.toggle("over-port", !edgeLabelAt(screen) && Boolean(port));
  const link = hit?.type === "link" && linkById(hit.id);
  const hint = hit?.type === "node" && state.chainLayout === "manual"
    ? (selectedNodes()?.has(hit.id) ? t("Тяните всю группу") : t("Тяните карточку по сетке")) + t(" · Esc для отмены")
    : hit?.type === "node" && state.chainLayout === "radial" && state.layout.points.get(hit.id)?.depth
    ? t("Направление ветви · ") + (systemLabel(nodeById(hit.id)) ? t("потяните метку или ") : "") + t("Ctrl + ЛКМ по карточке") : "";
  const comment = hit?.type === "node" && overCardBadge(screen, mapCards.get(hit.id)?.comment) && nodeById(hit.id)?.description;
  const title = marker?.title || comment || (link ? edgeTitle(link) : [mapCards.get(hit?.id)?.tooltip,
    ...kspaceLines(state.kspace.get(hit?.id)), hint].filter(Boolean).join("\n"));
  if (canvas.title !== title) canvas.title = title;
}

canvas.addEventListener("pointermove", (event) => {
  const screen = screenPoint(event);
  if (!pointer) {
    const hit = hitTest(screen);
    const port = hitPort(graphPoint(screen));
    const hover = hasEdits() && (hit?.type === "node" ? hit.id : port?.id) || null;
    const linkHover = hit?.type === "link" ? hit.id : null;
    if (hover !== hoveredCard || linkHover !== hoveredLink) {
      hoveredCard = hover;
      hoveredLink = linkHover;
      queueDraw();
    }
    const label = view.nodeLabels.findLast(item => containsPoint(item, screen));
    const killBadge = label && screen.x < label.left + label.killWidth;
    const overIntel = label?.intel;
    if (event.pointerType !== "touch" && (killBadge || overIntel || hit?.type === "node" && overCardBadge(screen, mapCards.get(hit.id)?.pilotBadge))) {
      cancelPilotPopupHide();
      if (killBadge) updateKillPopup(label.id);
      else if (overIntel) updateIntelPopup(label.id);
      else if (pilotHover?.id !== hit.id || pilotHover.source || !pilotHover.pilots) updatePilotPopup(hit.id);
      canvas.classList.remove("over-port");
      tooltipPoint = null;
      canvas.title = "";
      return;
    }
    deferPilotPopupHide();
    tooltipPoint = screen;
    updateMapTooltip(screen, hit, port);
    return;
  }
  if (pointer.id !== event.pointerId) return;
  const dx = screen.x - pointer.screen.x;
  const dy = screen.y - pointer.screen.y;
  if (!pointer.moved && Math.hypot(dx, dy) < (pointer.source ? 2 : 4)) return;
  if (!pointer.moved && (hoveredCard !== null || hoveredLink !== null)) {
    hoveredLink = hoveredCard = null;
    queueDraw();
  }
  pointer.moved = true;
  if (pointer.drag === "orbit") {
    canvas.classList.add("rotating");
    view.fitted = false;
    rotateCamera(pointer.follow, screen.x - pointer.current.x, screen.y - pointer.current.y);
    pointer.current = screen;
    return;
  }
  if (pointer.selecting) {
    showSelectionRectangle(selectionRectangle(pointer.screen, screen));
    return;
  }
  if (pointer.source || pointer.branch || pointer.manual) {
    pointer.current = screen;
    queueDraw();
    return;
  }
  if (pointer.drag !== "pan") return;
  view.fitted = false;
  canvas.classList.add("dragging");
  view.x = pointer.x + dx;
  view.y = pointer.y + dy;
  queueDraw();
});
canvas.addEventListener("pointerup", (event) => {
  if (pointer?.id !== event.pointerId) return;
  const { source, moved, right, alt, selecting, screen: start } = pointer;
  const screen = screenPoint(event);
  const { branch, manual } = pointer;
  const drop = manual && moved ? dragTarget(pointer, screen) : null;
  const preview = branch && moved ? branchPreview(pointer, screen) : null;
  const previous = lastCanvasClick;
  lastCanvasClick = doubleClickTarget = null;
  clearPointer();
  if (right) {
    if (!moved && Math.hypot(screen.x - start.x, screen.y - start.y) < 4) {
      const hit = hitTest(start);
      if (hit) openContextMenu(hit, event.clientX, event.clientY);
    }
    return;
  }
  if (alt && !selecting) return;
  if (drop) {
    if (screen.x < 0 || screen.y < 0 || screen.x > view.width || screen.y > view.height) return;
    if (drop.blocked) return notify(t("Место занято другой системой"));
    view.fitted = false;
    updateGraph(true, { ...drop, viewport: manual.viewport });
    queueDraw();
  } else if (branch && moved) {
    if (preview && screen.x >= 0 && screen.x <= view.width && screen.y >= 0 && screen.y <= view.height) {
      setBranchDirection(branch.id, preview.direction);
    }
  } else if (selecting && moved) {
    setSelection(selectionForNodes(nodesInRectangle(selectionRectangle(start, screen))));
  } else if (source && moved && canEditNode(nodeById(source.id)) && portLocation(source)) {
    if (screen.x < 0 || screen.y < 0 || screen.x > view.width || screen.y > view.height) return;
    const point = graphPoint(screen);
    const target = connectionTarget(point, source.id);
    if (target) linkDialog(null, { a: source.id, b: target.id });
    else if (!hitTest(screen) && !hitPort(point)) linkTargetDialog(source.id);
  } else if (!moved) {
    const hit = hitTest(screen) || (source && { type: "node", id: source.id });
    if (!selecting && !event.altKey) {
      lastCanvasClick = hit || { type: "background" };
      if (previous?.type === lastCanvasClick.type && previous.id === lastCanvasClick.id) {
        doubleClickTarget = lastCanvasClick;
      }
    }
    if (hit) {
      const panel = $("inspector");
      const opening = panel.hidden;
      select(hit.type, hit.id);
      // Only delay the overlay if it would intercept the second click.
      const editable = hit.type === "node" ? canEditNode(nodeById(hit.id)) : canEditLink(linkById(hit.id));
      if (opening && !panel.hidden && editable && !selecting && screen.x >= panel.offsetLeft
          && screen.y <= panel.offsetTop + panel.offsetHeight) {
        panel.classList.add("pending-click");
        setTimeout(() => panel.classList.remove("pending-click"), 300);
      }
    } else if (state.selection) setSelection(null);
    if (!selecting && !event.altKey && hit?.type === "node" && overCardBadge(screen, mapCards.get(hit.id)?.pilotBadge)) updatePilotPopup(hit.id);
  }
});
canvas.addEventListener("pointerleave", () => {
  if (hoveredCard !== null || hoveredLink !== null) {
    hoveredLink = hoveredCard = null;
    queueDraw();
  }
  deferPilotPopupHide();
  canvas.classList.remove("over-port");
  tooltipPoint = null;
  canvas.title = "";
});
pilotPopup.addEventListener("pointerenter", cancelPilotPopupHide);
pilotPopup.addEventListener("pointerleave", deferPilotPopupHide);
for (const type of ["pointercancel", "lostpointercapture"]) canvas.addEventListener(type, (event) => {
  if (pointer?.id === event.pointerId) {
    lastCanvasClick = doubleClickTarget = null;
    clearPointer();
  }
});

$("new-map").addEventListener("click", createMapDialog);
$("all-chains").addEventListener("click", () => openChain(null));
$("repack").addEventListener("click", () => {
  rememberPlacement(true);
  updateGraph(true);
  render();
  fitView();
});
let radialYaw = 0;
for (const button of $("chain-layout").querySelectorAll("[data-layout]")) {
  button.addEventListener("click", () => {
    const next = button.dataset.layout;
    if (!state.map || next === state.chainLayout) return;
    clearPointer();
    closeContextMenu();
    const before = mapScene();
    if (state.chainLayout === "radial") radialYaw = view.yaw;
    view.yaw = next === "radial" ? radialYaw : 0;
    state.chainLayout = next;
    localStorage.setItem("holr.chainLayout", next);
    updateGraph(true);
    render();
    view.fitted = true;
    view.flight = null;
    if (next === "manual") fitView();
    else reflowGraph(before);
  });
}
function adjustSpacing() {
  if (!state.map) return;
  finishReflow();
  view.flight = null;
  hidePilotPopup();
  // Keep the system nearest the centre stationary, even on a zoomed-in chain.
  const { dx, dy } = focusArea();
  const before = mapScene();
  let anchor, nearest = Infinity;
  for (const [id, point] of before.points) {
    const distance = Math.hypot(view.x + point.x * view.scale - dx, view.y + point.y * view.scale - dy);
    if (distance < nearest) {
      anchor = id;
      nearest = distance;
    }
  }
  updateGraph(true);
  if (anchor !== undefined) {
    const old = before.points.get(anchor), next = mapScene().points.get(anchor);
    view.x += (old.x - next.x) * view.scale;
    view.y += (old.y - next.y) * view.scale;
    view.fitted = false;
  }
  queueDraw();
}
$("split-orbits").addEventListener("click", () => {
  if (!state.map || state.chain !== null) return;
  clearPointer();
  closeContextMenu();
  state.splitOrbits = !state.splitOrbits;
  localStorage.setItem("holr.orbits", state.splitOrbits ? "separate" : "compact");
  updateGraph(true);
  fitView();
  render();
});
$("new-system").addEventListener("click", () => nodeDialog());
$("toggle-inspector").addEventListener("click", () => toggleInspector(!state.inspectorCollapsed));
$("activity-button").addEventListener("click", () => reportDialog(false));
$("audit-button").addEventListener("click", () => reportDialog(true));
$("deleted-systems").addEventListener("click", deletionsDialog);
$("access-button").addEventListener("click", accessDialog);
$("account-button").addEventListener("click", () => accountDialog());
$("empty-action").addEventListener("click", () => state.map ? nodeDialog() : createMapDialog());
$("new-common").addEventListener("click", () => destinationDialog(true));
$("new-destination").addEventListener("click", () => destinationDialog(false));
for (const filter of [$("route-category"), $("route-band")]) {
  filter.addEventListener("change", () => {
    storePersonalRoutes();
    updateRoutes();
  });
}
$("zoom-in").addEventListener("click", () => zoom(1.25));
$("zoom-out").addEventListener("click", () => zoom(.8));
$("fit").addEventListener("click", fitView);

async function start() {
  state.me = takeInitialSession() || (await api("/api/session")).body;
  const params = new URLSearchParams(location.search);
  const auth = params.get("auth");
  const fitReturn = ["fit", "fit_wrong", "fit_failed"].includes(auth);
  const pending = takeFitRequest(fitReturn && params.get("request"));
  let roster, notice;
  if (auth) {
    history.replaceState(null, "", "/");
    if (auth === "linked") notice = (state.me.user ? t("Вы вошли как ") + state.me.user.name + ". " : "")
      + t("Выбранный пилот уже привязан к другому профилю HOLR. Чтобы работать от его имени, выйдите и войдите им через EVE.");
    if (auth === "owner_changed") notice = t("У этого персонажа сменился владелец в EVE, поэтому вход в его профиль закрыт. Напишите администратору HOLR.");
    if (auth === "failed") notice = t("Не удалось завершить авторизацию EVE.");
    if (fitReturn && (!state.me.user || pending?.user !== state.me.user.id)) {
      notice = t("Запрос фита истёк или открыт в другом сеансе. Начните заново.");
    }
    if (auth === "reconnect_failed") notice = t("Не удалось обновить вход. Выберите того же персонажа в EVE.");
    if (auth === "tracking") notice = t("Авторизация завершена. Ждём данных ESI.");
    const saved = sessionStorage.getItem(rosterReturnKey);
    if (saved && state.me.user) {
      try {
        const previous = JSON.parse(saved);
        if (previous?.user === state.me.user.id) roster = previous;
      } catch { /* Ignore obsolete roster preferences. */ }
    }
    if (notice && !roster) notify(notice);
  }
  sessionStorage.removeItem(rosterReturnKey);
  if (!state.me.user) {
    $("login").hidden = false;
    setInterval(() => {
      if (!document.hidden) fetch("/healthz", { method: "HEAD", cache: "no-store" }).then(checkBuild).catch(() => {});
    }, 60000);
    return;
  }
  $("workspace").hidden = false;
  try {
    for (const [key, until] of JSON.parse(sessionStorage.getItem(rallyStorage()) || "[]")) {
      if (/^rally-\d+-\d+$/.test(key) && Number.isFinite(until) && until > Date.now()) activeRallies.set(key, until);
    }
  } catch { /* Ignore obsolete tab data. */ }
  if (activeRallies.size) scheduleRallyExpiry();
  $("account-button").hidden = false;
  renderCharacters();
  renderRolling();
  if (state.me.demo) {
    $("mode").textContent = t("Демо");
    $("mode").hidden = false;
  }
  await loadMapList(Number(localStorage.getItem("holr.map"))).catch(handleSyncError);
  if (fitReturn && pending?.user === state.me.user.id) {
    if (state.me.characters.some(c => c.id === pending.id && c.ship_item_id === pending.item && c.ship_type_id === pending.type)) {
      showShip(pending.id, true, auth);
    } else notify(t("Корабль чара изменился. Выберите его заново."));
  }
  if (roster) accountDialog(roster, notice);
  if (!socket) connectLive();
  setInterval(refreshVisibleKills, 1200);
  setInterval(() => {
    if (!document.hidden && socket?.readyState !== WebSocket.OPEN) {
      refresh().catch(handleSyncError);
      loadMapList().catch(handleSyncError);
    }
  }, 8000);
  setInterval(() => {
    if (!document.hidden) {
      refreshCharacters().catch(() => {});
      loadMapList().catch(handleSyncError);
      loadSelectionData();
      loadWeather();
      loadKspace();
      if (state.map) updateRoutes();
    }
  }, 60000);
  window.addEventListener("online", connectLive);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      if (activeRallies.size) scheduleRallyExpiry();
      updateSignatureTimes();
      if (!socket) connectLive();
      loadKspace();
      loadMapList().catch(handleSyncError);
      refresh().catch(handleSyncError);
      refreshCharacters().catch(() => {});
      if (state.map) updateRoutes();
    }
  });
}

start().catch((error) => notify(error.message));
