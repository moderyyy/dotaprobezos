const tg = window.Telegram?.WebApp;

const THEME_KEY = "dotaprobezos.theme";
const SKIN_KEY = "dotaprobezos.skin";
const THEME_COLOR = { dark: "#141210", light: "#f3efe6", board: "#070b14" };

function paintChrome() {
  const skin = document.documentElement.dataset.skin === "board" ? "board" : "classic";
  const theme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
  const color = skin === "board" ? THEME_COLOR.board : THEME_COLOR[theme];
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = color;
  tg?.setHeaderColor?.(color);
  tg?.setBackgroundColor?.(color);
}

function applyTheme(theme) {
  const next = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  const button = document.querySelector("#theme");
  if (button) {
    button.setAttribute("aria-label", next === "dark" ? "Светлая тема" : "Тёмная тема");
    button.setAttribute("aria-pressed", next === "light" ? "true" : "false");
  }
  document.querySelectorAll(".crest-img").forEach((img) => {
    const src = next === "light"
      ? img.dataset.logoLight || img.dataset.logoDark
      : img.dataset.logoDark || img.dataset.logoLight;
    if (src) img.src = src;
  });
  paintChrome();
}

function applySkin(skin) {
  const next = skin === "board" ? "board" : "classic";
  document.documentElement.dataset.skin = next;
  const button = document.querySelector("#skin");
  if (button) {
    button.setAttribute("aria-pressed", next === "board" ? "true" : "false");
    button.setAttribute("aria-label", next === "board" ? "Обычный стиль" : "Стиль статистики");
  }
  paintChrome();
}

if (tg) {
  tg.ready();
  tg.expand();
  tg.disableVerticalSwipes?.();
}

applyTheme(document.documentElement.dataset.theme || "dark");
applySkin(document.documentElement.dataset.skin || "classic");

const TZ = "Europe/Moscow";
const listEl = document.querySelector("#list");
const bannerEl = document.querySelector("#banner");
const sheetEl = document.querySelector("#sheet");
const sheetBody = document.querySelector("#sheet-body");
const todayLabel = document.querySelector("#today-label");

const FAV_KEY = "dotaprobezos.favorites";

const state = {
  matches: [],
  live: [],
  source: "demo",
  error: null,
  scope: "running",
  openId: null,
  favorites: loadFavorites(),
};

function loadFavorites() {
  try {
    const raw = JSON.parse(localStorage.getItem(FAV_KEY) || "[]");
    return new Set(Array.isArray(raw) ? raw : []);
  } catch (error) {
    return new Set();
  }
}

function saveFavorites() {
  localStorage.setItem(FAV_KEY, JSON.stringify([...state.favorites]));
}

function favoriteKey(team) {
  if (!team || team.name === "TBD") return "";
  if (team.id != null) return `id:${team.id}`;
  return `name:${String(team.name).toLowerCase()}`;
}

function isFavorite(team) {
  const key = favoriteKey(team);
  return Boolean(key) && state.favorites.has(key);
}

function matchHasFavorite(match) {
  return match.teams.some(isFavorite);
}

const timeFmt = new Intl.DateTimeFormat("ru-RU", {
  timeZone: TZ,
  hour: "2-digit",
  minute: "2-digit",
});

const dayFmt = new Intl.DateTimeFormat("ru-RU", {
  timeZone: TZ,
  weekday: "long",
  day: "numeric",
  month: "long",
});

const shortDayFmt = new Intl.DateTimeFormat("ru-RU", {
  timeZone: TZ,
  weekday: "short",
  day: "numeric",
  month: "short",
});

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function dayKey(iso) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

function todayKey() {
  return dayKey(new Date().toISOString());
}

function hue(name) {
  let hash = 0;
  for (const char of name) hash = (hash * 33 + char.charCodeAt(0)) % 360;
  return hash;
}

function formatTime(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return timeFmt.format(date);
}

function preferredLogo(team) {
  const light = team.logo_light || "";
  const dark = team.logo_dark || "";
  const theme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
  if (theme === "light") return light || dark || team.logo || "";
  return dark || light || team.logo || "";
}

function crest(team) {
  const slot = el("span", "logo-slot");
  const src = preferredLogo(team);
  if (!src) {
    slot.append(initials(team));
    return slot;
  }
  const img = el("img", "crest-img");
  img.alt = "";
  img.src = src;
  if (team.logo_light) img.dataset.logoLight = team.logo_light;
  if (team.logo_dark) img.dataset.logoDark = team.logo_dark;
  if (!team.logo_light && !team.logo_dark && team.logo) img.dataset.logoLight = team.logo;
  img.addEventListener("error", () => {
    const fallback = img.dataset.logoLight === img.src ? img.dataset.logoDark : img.dataset.logoLight;
    if (fallback && img.dataset.tried !== "1" && !img.src.endsWith(fallback)) {
      img.dataset.tried = "1";
      img.src = fallback;
      return;
    }
    img.replaceWith(initials(team));
  });
  slot.append(img);
  return slot;
}

function initials(team) {
  const node = el("span", "crest", (team.acronym || team.name || "?").slice(0, 3));
  const color = hue(team.name || "?");
  node.style.background = `linear-gradient(145deg, hsl(${color} 62% 62%), hsl(${(color + 28) % 360} 48% 42%))`;
  return node;
}

function statusWord(match) {
  if (match.status === "postponed") return "перенесён";
  if (match.status === "finished") return "сыгран";
  if (match.status === "running") return "сейчас";
  return "ожидается";
}

function metaLine(match) {
  const bits = [match.tournament];
  if (match.stage) bits.push(match.stage);
  bits.push(`BO${match.bo}`);
  if (match.kind === "steam" && match.spectators) bits.push(`${match.spectators} в клиенте`);
  if (match.status === "running" && match.map) bits.push(`карта ${match.map}`);
  if (match.status === "postponed") bits.push("перенесён");
  return bits.filter(Boolean).join(" · ");
}

function matchButton(match) {
  const button = el("button", "match" + (match.status === "running" ? " is-live" : ""));
  button.type = "button";
  button.addEventListener("click", () => openMatch(match));

  const when = el("div", "when");
  if (match.status === "running") {
    const pill = el("span", "live-pill");
    pill.append(el("i"), document.createTextNode("LIVE"));
    when.append(pill);
    const clock = formatLength(match.live?.duration);
    if (clock) when.append(el("span", "time", clock));
  } else if (match.status === "finished") {
    when.append(el("span", "time", formatTime(match.scheduled_at)));
    when.append(el("span", "ended", "конец"));
  } else if (match.status === "postponed") {
    when.append(el("span", "ended", "позже"));
  } else {
    when.append(el("span", "time", formatTime(match.scheduled_at)));
  }

  when.append(el("span", "bo-tag", `BO${match.bo}`));

  const teams = el("div", "teams");
  const showScore = match.status === "running" || match.status === "finished";
  for (const team of match.teams) {
    const row = el("div", "team" + (isFavorite(team) ? " is-fav" : ""));
    row.append(crest(team));
    row.append(el("span", "team-name", team.name));
    row.append(el("span", "score", showScore && team.score != null ? String(team.score) : ""));
    teams.append(row);
  }
  teams.append(el("p", "meta", metaLine(match)));

  const [left, right] = match.teams;
  const versus = el("div", "versus");
  versus.append(teamFace(left), el("div", "versus-score", centerMark(match)), teamFace(right));
  const boardMeta = el("p", "meta meta-board", metaLine(match));
  button.append(when, teams, versus, boardMeta);
  if (match.status === "running") {
    const bar = el("span", "live-bar");
    const dur = Number(match.live?.duration) || 12 * 60;
    const pct = Math.max(12, Math.min(100, (dur / (42 * 60)) * 100));
    bar.style.setProperty("--fill", `${pct}%`);
    button.append(bar);
  }
  return button;
}

function teamFace(team) {
  const node = el("div", "face" + (isFavorite(team) ? " is-fav" : ""));
  node.append(crest(team), el("span", "face-name", team.name));
  return node;
}

function centerMark(match) {
  if (match.status !== "running" && match.status !== "finished") return "vs";
  const [left, right] = match.teams;
  return `${left.score ?? 0} : ${right.score ?? 0}`;
}

function group(title, matches) {
  const block = document.createDocumentFragment();
  if (title) block.append(el("p", "group-label", title));
  for (const match of matches) block.append(matchButton(match));
  return block;
}

function sorted(matches) {
  return [...matches].sort(
    (a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at),
  );
}

function visibleMatches() {
  const today = todayKey();
  const usable = state.matches.filter((match) => match.status !== "canceled");
  if (state.scope === "running") {
    return usable.filter((match) => match.status === "running");
  }
  if (state.scope === "today") {
    return sorted(usable.filter((match) => dayKey(match.scheduled_at) === today));
  }
  return sorted(
    usable.filter(
      (match) =>
        dayKey(match.scheduled_at) > today &&
        (match.status === "not_started" || match.status === "postponed"),
    ),
  );
}

function renderEmpty(matches) {
  const box = el("div", "empty");
  if (state.error) {
    box.append(el("strong", null, "Расписание не загрузилось"));
    box.append(document.createTextNode(state.error));
    listEl.append(box);
    return;
  }
  if (state.scope === "running") {
    const next = sorted(
      state.matches.filter((match) => match.status === "not_started"),
    )[0];
    box.append(el("strong", null, "Сейчас тишина"));
    box.append(
      document.createTextNode(
        next
          ? `Ближайший матч в ${formatTime(next.scheduled_at)} МСК.`
          : "Ближайших матчей в ленте нет.",
      ),
    );
    if (next) {
      const jump = el("button", null, "Открыть сегодня");
      jump.type = "button";
      jump.addEventListener("click", () => setScope("today"));
      box.append(jump);
    }
    listEl.append(box);
    return;
  }
  box.append(el("strong", null, "Пусто"));
  box.append(
    document.createTextNode(
      state.scope === "today"
        ? "На сегодня матчей нет."
        : "Дальше по расписанию пока пусто.",
    ),
  );
  listEl.append(box);
}

function withoutFavorites(matches) {
  return matches.filter((match) => !matchHasFavorite(match));
}

function renderRunning() {
  const steam = [...state.live].sort((a, b) => (b.spectators || 0) - (a.spectators || 0));
  const extra = visibleMatches().filter((match) => !match.live);
  const mine = [...steam, ...extra].filter(matchHasFavorite);
  const restSteam = steam.filter((match) => !matchHasFavorite(match));
  const restExtra = extra.filter((match) => !matchHasFavorite(match));
  if (!mine.length && !restSteam.length && !restExtra.length) {
    renderEmpty([]);
    return;
  }
  if (mine.length) listEl.append(group("Мои команды", mine));
  if (restSteam.length) listEl.append(group("Табло из игры", restSteam));
  if (restExtra.length) listEl.append(group("В расписании", restExtra));
}

function render() {
  listEl.replaceChildren();
  if (state.scope === "running") {
    renderRunning();
    return;
  }
  const matches = visibleMatches();
  if (!matches.length) {
    renderEmpty(matches);
    return;
  }

  const mine = matches.filter(matchHasFavorite);
  const rest = withoutFavorites(matches);
  if (mine.length) listEl.append(group("Мои команды", mine));

  if (state.scope === "today") {
    const live = rest.filter((match) => match.status === "running");
    const ahead = rest.filter((match) => match.status === "not_started" || match.status === "postponed");
    const done = rest.filter((match) => match.status === "finished");
    if (live.length) listEl.append(group("Сейчас", live));
    if (ahead.length) listEl.append(group("Дальше сегодня", ahead));
    if (done.length) listEl.append(group("Уже сыграли", done));
    return;
  }

  if (state.scope === "upcoming") {
    const buckets = new Map();
    for (const match of rest) {
      const key = dayKey(match.scheduled_at);
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(match);
    }
    for (const [, items] of buckets) {
      const label = shortDayFmt.format(new Date(items[0].scheduled_at));
      listEl.append(group(label, items));
    }
    return;
  }

  if (rest.length) listEl.append(group(null, rest));
}

function openMatch(match) {
  state.openId = match.id;
  sheetBody.replaceChildren();
  const kicker = el("p", "sheet-kicker", statusWord(match));
  const face = el("div", "faceoff");
  const [left, right] = match.teams;
  face.append(side(left, match), el("div", "series", seriesScore(match)), side(right, match));
  const meta = el("p", "sheet-meta");
  meta.textContent = match.scheduled_at
    ? `${metaLine(match)}. ${formatTime(match.scheduled_at)} МСК.`
    : metaLine(match);
  sheetBody.append(kicker, face);
  const title = el("h2");
  title.id = "sheet-title";
  title.hidden = true;
  title.textContent = `${left.name} против ${right.name}`;
  sheetBody.append(title, meta);
  const maps = mapList(match);
  if (maps) sheetBody.append(maps);
  const board = liveBoard(match);
  if (board) sheetBody.append(board);

  if (match.streams.length) {
    const links = el("div", "streams");
    for (const stream of match.streams) {
      const link = el("a", null, stream.language === "ru" ? "Смотреть трансляцию" : "Открыть трансляцию");
      link.href = stream.url;
      link.addEventListener("click", (event) => {
        if (!tg?.openLink) return;
        event.preventDefault();
        tg.openLink(stream.url);
      });
      links.append(link);
    }
    sheetBody.append(links);
  } else if (match.kind !== "steam") {
    sheetBody.append(el("p", "hint", "Ссылка на трансляцию появится ближе к матчу."));
  } else if (!match.live) {
    sheetBody.append(el("p", "hint", "Табло появится, когда в игре откроется счёт."));
  }

  sheetEl.hidden = false;
  document.body.style.overflow = "hidden";
  tg?.BackButton?.show?.();
}

function gold(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "";
  if (amount >= 1000) {
    const compact = (amount / 1000).toFixed(1).replace(".0", "");
    return `${compact}k`;
  }
  return String(amount);
}

function creepStat(player) {
  if (player.last_hits == null) return "";
  if (player.denies == null) return String(player.last_hits);
  return `${player.last_hits}/${player.denies}`;
}

function playerLine(player) {
  const row = el("div", "player");
  const who = el("div", "player-who");
  who.append(el("span", "player-name", player.name || "Игрок"));
  who.append(el("span", "player-hero", player.hero || "герой не выбран"));
  const kda = [player.kills, player.deaths, player.assists].map((part) => part ?? 0).join("/");
  row.append(
    who,
    el("span", "player-kda", kda),
    el("span", "player-lh", creepStat(player)),
    el("span", "player-gold", gold(player.net_worth)),
  );
  return row;
}

function columnHeads() {
  const row = el("div", "player player-cols");
  row.append(el("span", null, "Игрок"), el("span", null, "KDA"), el("span", null, "КС"), el("span", null, "NW"));
  return row;
}

function boardSide(side) {
  const block = el("section", "board-side");
  const title = el("p", "board-title");
  title.append(el("span", null, side.name || "Команда"), el("span", null, side.score == null ? "" : String(side.score)));
  block.append(title, columnHeads());
  for (const player of side.players || []) block.append(playerLine(player));
  return block;
}

function liveBoard(match) {
  const live = match.live;
  if (!live) return null;
  const block = el("div", "board");
  const bits = ["Табло из игры"];
  const clock = formatLength(live.duration);
  if (clock) bits.push(clock);
  if (live.roshan) bits.push(`Рошан ${formatLength(live.roshan)}`);
  block.append(el("p", "maps-label", bits.join(" · ")));
  block.append(boardSide(live.radiant), boardSide(live.dire));
  return block;
}

function formatLength(seconds) {
  const total = Number(seconds);
  if (!Number.isFinite(total) || total <= 0) return "";
  const rounded = Math.round(total);
  const minutes = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

function mapStatus(game) {
  if (game.status === "running") return "идёт";
  if (game.status === "not_started") return "ожидается";
  if (game.status === "canceled") return "отменена";
  return "";
}

function mapList(match) {
  const games = match.games || [];
  if (!games.length) return null;
  const block = el("div", "maps");
  block.append(el("p", "maps-label", "Карты"));
  for (const game of games) {
    const row = el("div", "map-row");
    row.append(el("span", "map-no", String(game.position || "")));
    const winner = match.teams.find((team) => team.id != null && team.id === game.winner_id);
    const detail = [formatLength(game.length), mapStatus(game)].filter(Boolean).join(" · ");
    row.append(el("span", "map-detail", detail || "—"));
    row.append(el("span", "map-winner", winner ? winner.name : ""));
    block.append(row);
  }
  return block;
}

function side(team, match) {
  const node = el("div", "side");
  node.append(crest(team), el("div", "side-name", team.name));
  const key = favoriteKey(team);
  if (key) {
    const on = state.favorites.has(key);
    const star = el("button", "star" + (on ? " is-on" : ""), on ? "В моих командах" : "В мои команды");
    star.type = "button";
    star.addEventListener("click", () => {
      if (state.favorites.has(key)) state.favorites.delete(key);
      else state.favorites.add(key);
      saveFavorites();
      openMatch(match);
      render();
    });
    node.append(star);
  }
  return node;
}

function seriesScore(match) {
  const show = match.status === "running" || match.status === "finished";
  if (!show) return "–";
  const [left, right] = match.teams;
  return `${left.score ?? 0}:${right.score ?? 0}`;
}

function closeSheet() {
  state.openId = null;
  sheetEl.hidden = true;
  document.body.style.overflow = "";
  tg?.BackButton?.hide?.();
}

function setScope(scope) {
  state.scope = scope;
  for (const tab of document.querySelectorAll(".tab")) {
    const on = tab.dataset.scope === scope;
    tab.classList.toggle("is-on", on);
    tab.setAttribute("aria-selected", on ? "true" : "false");
  }
  closeSheet();
  render();
}

function showBanner() {
  if (state.source === "demo") {
    bannerEl.hidden = false;
    bannerEl.textContent =
      "Пока примеры. Создай файл .env, вставь туда PANDASCORE_TOKEN и перезапусти сервер — подтянутся настоящие матчи.";
    return;
  }
  bannerEl.hidden = true;
}

function findOpenMatch() {
  if (state.openId == null) return null;
  return [...state.live, ...state.matches].find((match) => match.id === state.openId) || null;
}

async function load({ quiet = false } = {}) {
  if (!quiet) listEl.replaceChildren(el("div", "skeleton"), el("div", "skeleton"), el("div", "skeleton"));
  const scrollY = window.scrollY;
  try {
    const response = await fetch("/api/matches");
    const body = await response.json();
    state.matches = body.matches || [];
    state.live = body.live || [];
    state.source = body.source || "error";
    state.error = body.error || (response.ok ? null : "Не получилось получить расписание");
  } catch (error) {
    if (!quiet) {
      state.matches = [];
      state.live = [];
      state.source = "error";
      state.error = "Сервер не ответил. Проверь, что python3 server.py запущен.";
    }
  }
  showBanner();
  document.documentElement.classList.toggle("is-quiet", quiet);
  render();
  if (quiet) window.scrollTo(0, scrollY);
  const opened = findOpenMatch();
  if (opened && !sheetEl.hidden) {
    const top = sheetBody.scrollTop;
    openMatch(opened);
    sheetBody.scrollTop = top;
  }
}

todayLabel.textContent = `${dayFmt.format(new Date())} · МСК`;

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => setScope(tab.dataset.scope));
});
document.querySelector("#refresh").addEventListener("click", () => {
  const button = document.querySelector("#refresh");
  button.classList.remove("is-busy");
  void button.offsetWidth;
  button.classList.add("is-busy");
  button.addEventListener("animationend", () => button.classList.remove("is-busy"), { once: true });
  load();
});
setInterval(() => {
  if (document.hidden || state.scope !== "running") return;
  load({ quiet: true });
}, 15000);
document.querySelector("#theme").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  localStorage.setItem(THEME_KEY, next);
  applyTheme(next);
});
document.querySelector("#skin").addEventListener("click", () => {
  const next = document.documentElement.dataset.skin === "board" ? "classic" : "board";
  localStorage.setItem(SKIN_KEY, next);
  applySkin(next);
});
document.querySelector("#sheet-close").textContent = "Назад";
document.querySelector("#sheet-close").addEventListener("click", closeSheet);
tg?.BackButton?.onClick?.(closeSheet);
document.querySelector("#sheet-backdrop").addEventListener("click", closeSheet);

load();
