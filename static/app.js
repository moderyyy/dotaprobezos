const tg = window.Telegram?.WebApp;

const THEME_KEY = "dotaprobezos.theme";

function currentTheme() {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function paintChrome() {
  const color = currentTheme() === "light" ? "#f3f5f8" : "#070b14";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = color;
  tg?.setHeaderColor?.(color);
  tg?.setBackgroundColor?.(color);
}

function applyTheme(theme) {
  const next = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localStorage.setItem(THEME_KEY, next);
  const button = document.querySelector("#theme");
  if (button) button.setAttribute("aria-label", next === "light" ? "Тёмная тема" : "Светлая тема");
  paintChrome();
  swapLogos();
}

function swapLogos() {
  const light = currentTheme() === "light";
  for (const img of document.querySelectorAll(".crest-img")) {
    const next = light
      ? img.dataset.logoLight || img.dataset.logoDark
      : img.dataset.logoDark || img.dataset.logoLight;
    if (!next || img.src === next) continue;
    img.dataset.tried = "";
    img.src = next;
  }
}

if (tg) {
  tg.ready();
  tg.expand();
  tg.disableVerticalSwipes?.();
}

paintChrome();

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
  if (currentTheme() === "light") return team.logo_light || team.logo || team.logo_dark || "";
  return team.logo_dark || team.logo_light || team.logo || "";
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

function cardCaption(match) {
  const bits = [match.tournament];
  if (match.stage) bits.push(match.stage);
  return bits.filter(Boolean).join(" · ");
}

function matchButton(match) {
  const button = el("button", "match" + (match.status === "running" ? " is-live" : ""));
  button.type = "button";
  button.dataset.id = String(match.id);
  button.dataset.status = match.status;
  button.addEventListener("click", () => {
    const fresh = [...state.live, ...state.matches].find((item) => item.id === match.id);
    openMatch(fresh || match);
  });

  const status = el("div", "match-status");
  if (match.status === "running") {
    const pill = el("span", "live-pill");
    pill.append(el("i"), document.createTextNode("LIVE"));
    status.append(pill);
    status.append(el("span", "map-chip", match.map ? `Карта ${match.map}` : "Идёт карта"));
  } else if (match.status === "finished") {
    status.append(el("span", "time", formatTime(match.scheduled_at)));
    status.append(el("span", "ended", "сыгран"));
  } else if (match.status === "postponed") {
    status.append(el("span", "ended", "перенесён"));
  } else {
    status.append(el("span", "time", `${formatTime(match.scheduled_at)} МСК`));
  }
  status.append(el("span", "bo-tag", `BO${match.bo}`));

  const [left, right] = match.teams;
  const versus = el("div", "versus");
  versus.append(teamFace(left), el("div", "versus-score", centerMark(match)), teamFace(right));
  button.append(status);
  if (match.status === "running") {
    const bar = el("span", "live-bar");
    const dur = Number(match.live?.duration) || 12 * 60;
    const pct = Math.max(12, Math.min(100, (dur / (42 * 60)) * 100));
    bar.style.setProperty("--fill", `${pct}%`);
    button.append(bar);
  }
  button.append(versus, el("p", "meta", cardCaption(match)));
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

function updateCard(button, match) {
  button.classList.toggle("is-live", match.status === "running");
  const score = button.querySelector(".versus-score");
  if (score) score.textContent = centerMark(match);
  const chip = button.querySelector(".map-chip");
  if (chip) chip.textContent = match.map ? `Карта ${match.map}` : "Идёт карта";
  const bar = button.querySelector(".live-bar");
  if (bar && match.status === "running") {
    const dur = Number(match.live?.duration) || 12 * 60;
    const pct = Math.max(12, Math.min(100, (dur / (42 * 60)) * 100));
    bar.style.setProperty("--fill", `${pct}%`);
  }
}

function pushGroup(items, title, matches) {
  if (!matches.length) return;
  if (title) items.push({ type: "label", title });
  for (const match of matches) items.push({ type: "match", match });
}

function layoutItems() {
  const items = [];
  if (state.scope === "running") {
    const schedule = visibleMatches();
    const steam = state.live.filter((card) => !schedule.some((match) => samePair(card, match)));
    const all = [...schedule, ...steam];
    if (!all.length) return [{ type: "empty" }];
    const mine = all.filter(matchHasFavorite);
    const rest = all.filter((match) => !matchHasFavorite(match));
    pushGroup(items, "Мои команды", mine);
    pushGroup(items, mine.length ? "Сейчас" : "", rest);
    return items;
  }
  const matches = visibleMatches();
  if (!matches.length) return [{ type: "empty" }];
  const mine = matches.filter(matchHasFavorite);
  const rest = withoutFavorites(matches);
  pushGroup(items, "Мои команды", mine);
  if (state.scope === "today") {
    pushGroup(items, "Сейчас", rest.filter((match) => match.status === "running"));
    pushGroup(
      items,
      "Дальше сегодня",
      rest.filter((match) => match.status === "not_started" || match.status === "postponed"),
    );
    pushGroup(items, "Уже сыграли", rest.filter((match) => match.status === "finished"));
    return items;
  }
  if (state.scope === "upcoming") {
    const buckets = new Map();
    for (const match of rest) {
      const key = dayKey(match.scheduled_at);
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(match);
    }
    for (const [, groupMatches] of buckets) {
      pushGroup(items, shortDayFmt.format(new Date(groupMatches[0].scheduled_at)), groupMatches);
    }
    return items;
  }
  pushGroup(items, "", rest);
  return items;
}

function sameLayout(items) {
  if (!items.length || items.some((item) => item.type === "empty")) return false;
  const nodes = [...listEl.children];
  if (nodes.length !== items.length) return false;
  return items.every((item, index) => {
    const node = nodes[index];
    if (item.type === "label") {
      return node.classList.contains("group-label") && node.textContent === item.title;
    }
    return (
      node.classList.contains("match") &&
      node.dataset.id === String(item.match.id) &&
      node.dataset.status === item.match.status
    );
  });
}

function paintList(quiet) {
  const items = layoutItems();
  if (quiet && sameLayout(items)) {
    items.forEach((item, index) => {
      if (item.type === "match") updateCard(listEl.children[index], item.match);
    });
    return;
  }
  document.documentElement.classList.toggle("is-quiet", Boolean(quiet));
  listEl.replaceChildren();
  if (items.length === 1 && items[0].type === "empty") {
    renderEmpty();
    return;
  }
  for (const item of items) {
    if (item.type === "label") listEl.append(el("p", "group-label", item.title));
    else if (item.type === "match") listEl.append(matchButton(item.match));
  }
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

function samePair(left, right) {
  const names = (match) => (match.teams || []).map((team) => String(team.name || "").toLowerCase());
  const a = names(left);
  const b = names(right);
  if (a.length < 2 || b.length < 2) return false;
  return (a[0] === b[0] && a[1] === b[1]) || (a[0] === b[1] && a[1] === b[0]);
}

function render() {
  paintList(false);
}

function section(title, node) {
  const panel = el("section", "panel");
  panel.append(el("h3", "section-title", title), node);
  return panel;
}

function openMatch(match) {
  const keep = state.openId === match.id ? sheetBody.querySelector(".map-tab.is-on")?.dataset.position : "";
  state.openId = match.id;
  sheetBody.replaceChildren();
  const [left, right] = match.teams;
  const title = el("h2");
  title.id = "sheet-title";
  title.hidden = true;
  title.textContent = `${left.name} против ${right.name}`;
  const event = el("header", "event");
  event.append(el("p", "kicker", statusWord(match)));
  event.append(el("h2", "event-title", match.tournament || `${left.name} — ${right.name}`));
  const sub = [match.stage, match.scheduled_at ? `${formatTime(match.scheduled_at)} МСК` : "", `серия до ${match.bo}`].filter(Boolean);
  event.append(el("p", "event-sub", sub.join(" · ")));
  const hero = el("section", "hero-score");
  const face = el("div", "versus");
  face.append(side(left, match), el("div", "versus-score", centerMark(match)), side(right, match));
  hero.append(face);
  const mapsHolder = el("div", "map-stats");
  mapsHolder.append(el("p", "hint", "Собираю статистику карт…"));
  sheetBody.append(title, event, hero, section("Карты", mapsHolder));
  loadMapStats(match, mapsHolder, keep);

  sheetEl.hidden = false;
  document.body.style.overflow = "hidden";
  tg?.BackButton?.show?.();
}

function playableMaps(maps) {
  return (maps || []).filter((game) => game && (game.live || game.status));
}

function mapClock(game) {
  const bits = [`Карта ${game.position}`];
  const clock = formatLength(game.length || game.live?.duration);
  if (clock) bits.push(clock);
  if (game.winner) bits.push(game.winner);
  else if (game.status === "running") bits.push("идёт");
  return bits.join(" · ");
}

function fillMapBody(body, game) {
  body.replaceChildren();
  body.append(el("p", "stat-clock", mapClock(game)));
  if (game.live) body.append(liveBoard({ live: game.live }));
  else body.append(el("p", "hint", "Статистика этой карты ещё не готова."));
}

function patchSide(node, side) {
  if (!node || !side) return false;
  const score = node.querySelector(".board-title span:last-child");
  if (score) score.textContent = side.score == null ? "" : String(side.score);
  const rows = [...node.querySelectorAll(".player:not(.player-cols)")];
  const players = side.players || [];
  if (rows.length !== players.length) return false;
  for (let index = 0; index < players.length; index += 1) {
    const player = players[index];
    const row = rows[index];
    const name = row.querySelector(".player-name");
    const hero = row.querySelector(".player-hero");
    const kda = row.querySelector(".player-kda");
    const cs = row.querySelector(".player-cs");
    const gpm = row.querySelector(".player-gpm");
    const xpm = row.querySelector(".player-xpm");
    const goldNode = row.querySelector(".player-gold");
    if (!name || !hero || !kda || !cs || !gpm || !xpm || !goldNode) return false;
    name.textContent = player.name || "Игрок";
    hero.textContent = player.hero || "герой не выбран";
    kda.textContent = [player.kills, player.deaths, player.assists].map((part) => part ?? 0).join("/");
    cs.textContent = creepStat(player);
    gpm.textContent = player.gpm == null ? "" : String(player.gpm);
    xpm.textContent = player.xpm == null ? "" : String(player.xpm);
    goldNode.textContent = gold(player.net_worth);
  }
  return true;
}

function patchMapBody(body, game) {
  const clock = body.querySelector(":scope > .stat-clock");
  if (!clock) return false;
  clock.textContent = mapClock(game);
  const board = body.querySelector(":scope > .board");
  if (!game.live) return !board;
  if (!board) return false;
  const roshan = board.querySelector(":scope > .stat-clock");
  if (Boolean(game.live.roshan) !== Boolean(roshan)) return false;
  if (roshan) roshan.textContent = `Рошан ${formatLength(game.live.roshan)}`;
  const sides = [...board.querySelectorAll(":scope > .board-side")];
  if (sides.length !== 2) return false;
  return patchSide(sides[0], game.live.radiant) && patchSide(sides[1], game.live.dire);
}

function chosenMap(playable, selected) {
  if (!playable.length) return null;
  const picked = playable.find((game) => String(game.position) === String(selected || ""));
  return picked || playable.find((game) => game.status === "running") || playable[playable.length - 1];
}

function bindMapTabs(holder, playable) {
  const switcher = holder.querySelector(".map-switch");
  const body = holder.querySelector(".map-stat-body");
  if (!switcher || !body) return;
  for (const button of switcher.children) {
    button.onclick = () => {
      const game = playable.find((item) => String(item.position) === button.dataset.position);
      if (!game) return;
      holder.dataset.selected = button.dataset.position;
      for (const tab of switcher.children) tab.classList.toggle("is-on", tab === button);
      fillMapBody(body, game);
    };
  }
}

function renderMapStats(holder, maps, selected) {
  holder.replaceChildren();
  const playable = playableMaps(maps);
  if (!playable.length) {
    holder.append(el("p", "hint", "По этим картам цифр пока нет."));
    return;
  }
  const current = chosenMap(playable, selected);
  const switcher = el("div", "map-switch");
  switcher.dataset.key = playable.map((game) => game.position).join(",");
  const body = el("div", "map-stat-body");
  holder.append(switcher, body);
  holder.dataset.selected = String(current.position);
  for (const game of playable) {
    const button = el("button", "map-tab" + (game === current ? " is-on" : ""), String(game.position));
    button.type = "button";
    button.dataset.position = String(game.position);
    switcher.append(button);
  }
  bindMapTabs(holder, playable);
  fillMapBody(body, current);
}

function patchMapStats(holder, maps, selected) {
  const playable = playableMaps(maps);
  const switcher = holder.querySelector(".map-switch");
  const body = holder.querySelector(".map-stat-body");
  if (!switcher || !body || !playable.length) return false;
  const key = playable.map((game) => game.position).join(",");
  if (switcher.dataset.key !== key) return false;
  const current = chosenMap(playable, selected);
  holder.dataset.selected = String(current.position);
  for (const button of switcher.children) {
    button.classList.toggle("is-on", button.dataset.position === String(current.position));
  }
  bindMapTabs(holder, playable);
  const hadBoard = Boolean(body.querySelector(".board"));
  if (!current.live && hadBoard) return true;
  if (!patchMapBody(body, current)) fillMapBody(body, current);
  return true;
}

let mapsRequest = 0;

async function fetchMaps(match) {
  let maps = [];
  try {
    const response = await fetch(`/api/matches/${encodeURIComponent(match.id)}/maps`);
    if (response.ok) {
      const body = await response.json();
      maps = body.maps || [];
    }
  } catch (error) {
    maps = [];
  }
  if (!maps.length && match.live) {
    maps = [{ position: match.map || 1, status: "running", length: match.live.duration, winner: "", live: match.live }];
  }
  if (!maps.length && match.games?.length) {
    maps = match.games.map((game) => ({
      position: game.position,
      status: game.status,
      length: game.length,
      winner: "",
      live: null,
    }));
  }
  return maps;
}

async function loadMapStats(match, holder, selected) {
  const token = ++mapsRequest;
  const maps = await fetchMaps(match);
  if (token !== mapsRequest || state.openId !== match.id) return;
  renderMapStats(holder, maps, selected || holder.dataset.selected || "");
}

async function refreshOpenStats() {
  const match = findOpenMatch();
  if (!match || sheetEl.hidden) return;
  const score = sheetBody.querySelector(".hero-score .versus-score");
  if (score) score.textContent = centerMark(match);
  const kicker = sheetBody.querySelector(".kicker");
  if (kicker) kicker.textContent = statusWord(match);
  const holder = sheetBody.querySelector(".map-stats");
  if (!holder) return;
  const token = ++mapsRequest;
  const maps = await fetchMaps(match);
  if (token !== mapsRequest || state.openId !== match.id || sheetEl.hidden) return;
  if (!maps.length && holder.querySelector(".board, .map-tab")) return;
  const selected = holder.dataset.selected || holder.querySelector(".map-tab.is-on")?.dataset.position || "";
  if (!patchMapStats(holder, maps, selected)) renderMapStats(holder, maps, selected);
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
    el("span", "player-cs", creepStat(player)),
    el("span", "player-gpm", player.gpm == null ? "" : String(player.gpm)),
    el("span", "player-xpm", player.xpm == null ? "" : String(player.xpm)),
    el("span", "player-gold", gold(player.net_worth)),
  );
  return row;
}

function columnHeads() {
  const row = el("div", "player player-cols");
  row.append(
    el("span", null, "Игрок"),
    el("span", null, "KDA"),
    el("span", null, "КС"),
    el("span", null, "GPM"),
    el("span", null, "XPM"),
    el("span", null, "NW"),
  );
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
  if (live.roshan) block.append(el("p", "stat-clock", `Рошан ${formatLength(live.roshan)}`));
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

function statsNeedRefresh() {
  if (state.openId == null || sheetEl.hidden) return false;
  const opened = findOpenMatch();
  if (!opened) return false;
  if (opened.status === "running") return true;
  const holder = sheetBody.querySelector(".map-stats");
  return Boolean(holder && !holder.querySelector(".board") && !holder.querySelector(".map-tab"));
}

async function load({ quiet = false } = {}) {
  const hasList = Boolean(listEl.querySelector(".match, .empty"));
  if (!quiet && !hasList) {
    listEl.replaceChildren(el("div", "skeleton"), el("div", "skeleton"), el("div", "skeleton"));
  }
  const scrollY = window.scrollY;
  try {
    const response = await fetch("/api/matches");
    const body = await response.json();
    state.matches = body.matches || [];
    state.live = body.live || [];
    state.source = body.source || "error";
    state.error = body.error || (response.ok ? null : "Не получилось получить расписание");
  } catch (error) {
    if (!quiet && !hasList) {
      state.matches = [];
      state.live = [];
      state.source = "error";
      state.error = "Сервер не ответил. Проверь, что python3 server.py запущен.";
    }
  }
  showBanner();
  paintList(quiet || hasList);
  if (quiet || hasList) window.scrollTo(0, scrollY);
  if (statsNeedRefresh()) {
    await refreshOpenStats();
  } else if (!sheetEl.hidden) {
    const opened = findOpenMatch();
    const score = sheetBody.querySelector(".hero-score .versus-score");
    if (opened && score) score.textContent = centerMark(opened);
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
  load({ quiet: true });
});
document.querySelector("#theme").addEventListener("click", () => {
  applyTheme(currentTheme() === "light" ? "dark" : "light");
});
applyTheme(currentTheme());
setInterval(() => {
  if (document.hidden) return;
  if (state.scope !== "running" && state.openId == null) return;
  load({ quiet: true });
}, 10000);
document.querySelector("#sheet-close").addEventListener("click", closeSheet);
tg?.BackButton?.onClick?.(closeSheet);

load();
