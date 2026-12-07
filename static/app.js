const tg = window.Telegram?.WebApp;

function paintChrome() {
  const color = "#0b111a";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = color;
  tg?.setHeaderColor?.(color);
  tg?.setBackgroundColor?.(color);
}

if (tg) {
  tg.ready();
  tg.expand();
  tg.disableVerticalSwipes?.();
}
paintChrome();

const TZ = "Europe/Moscow";
const MONTHS = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const WEEK = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

const listEl = document.querySelector("#list");
const emptyEl = document.querySelector("#emptyMsg");
const sheetEl = document.querySelector("#match");
const scheduleEl = document.querySelector("#schedule");
const sheetBody = document.querySelector("#sheet-body");
const chipsEl = document.querySelector("#dateChips");
const calEl = document.querySelector("#cal");
const calTitle = document.querySelector("#calTitle");
const resGrid = document.querySelector("#resGrid");

const state = {
  matches: [],
  live: [],
  source: "demo",
  error: null,
  filter: "all",
  day: todayKey(),
  openId: null,
  cal: new Date(),
};

const timeFmt = new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const chipDayFmt = new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, day: "numeric", month: "short" });
const weekFmt = new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, weekday: "short" });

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

function formatTime(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return timeFmt.format(date);
}

function formatLength(seconds) {
  const total = Number(seconds);
  if (!Number.isFinite(total) || total <= 0) return "";
  const rounded = Math.round(total);
  return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, "0")}`;
}

function toast(message) {
  const node = document.querySelector("#toast");
  node.textContent = message;
  node.classList.add("show");
  clearTimeout(window.toastTimer);
  window.toastTimer = setTimeout(() => node.classList.remove("show"), 2200);
}

function cardKind(match) {
  if (match.status === "running") return "live";
  if (match.status === "finished") return "done";
  return "soon";
}

function samePair(left, right) {
  const names = (match) => (match.teams || []).map((team) => String(team.name || "").toLowerCase());
  const a = names(left);
  const b = names(right);
  if (a.length < 2 || b.length < 2) return false;
  return (a[0] === b[0] && a[1] === b[1]) || (a[0] === b[1] && a[1] === b[0]);
}

function allCards() {
  const schedule = state.matches.filter((match) => match.status !== "canceled");
  const steam = state.live.filter((card) => !schedule.some((match) => samePair(card, match)));
  return [...schedule, ...steam];
}

function onDay(match, day) {
  if (!day) return true;
  if (dayKey(match.scheduled_at) === day) return true;
  return day === todayKey() && !match.scheduled_at && match.status === "running";
}

function shownMatches() {
  return allCards()
    .filter((match) => onDay(match, state.day) && (state.filter === "all" || cardKind(match) === state.filter))
    .sort((a, b) => new Date(a.scheduled_at || 0) - new Date(b.scheduled_at || 0));
}

function preferredLogo(team) {
  return team.logo_dark || team.logo_light || team.logo || "";
}

function crest(team, size) {
  const node = el("span", `crest ${size || "sm"}`);
  const src = preferredLogo(team);
  const letters = (team.acronym || team.name || "?").slice(0, 3);
  if (!src) {
    node.textContent = letters;
    return node;
  }
  const img = document.createElement("img");
  img.alt = "";
  img.src = src;
  img.addEventListener("error", () => {
    node.textContent = letters;
    img.remove();
  });
  node.append(img);
  return node;
}

function centerMark(match) {
  if (match.status !== "running" && match.status !== "finished") return null;
  const [left, right] = match.teams;
  return [left.score ?? 0, right.score ?? 0];
}

function matchCard(match) {
  const kind = cardKind(match);
  const card = el("article", `mcard${kind === "live" ? " live" : ""}${kind === "done" ? " done" : ""}`);
  card.dataset.id = String(match.id);
  const status = el("div", "m-status");
  if (kind === "live") {
    status.append(el("b", "live-t", "LIVE"));
    status.append(el("span", null, match.map ? `Карта ${match.map} из ${match.bo}` : "Идёт карта"));
    const prog = el("div", "prog");
    const total = Math.max(1, Math.min(match.bo || 1, 5));
    const current = match.map || 1;
    for (let index = 1; index <= total; index += 1) {
      prog.append(el("i", index <= current ? "on" : ""));
    }
    status.append(prog);
  } else if (kind === "done") {
    status.append(el("b", "ok-t", "Завершён"));
    status.append(el("span", null, formatTime(match.scheduled_at)));
  } else {
    status.append(el("span", "time-t", formatTime(match.scheduled_at)));
    status.append(el("span", null, "МСК"));
  }
  const teams = el("div", "m-teams");
  const [left, right] = match.teams;
  const score = centerMark(match);
  const scoreNode = el("div", score ? "m-score" : "m-score none");
  if (score) {
    scoreNode.append(el("span", null, String(score[0])), document.createTextNode(` : ${score[1]}`));
  } else {
    scoreNode.textContent = "– : –";
  }
  const leftTeam = el("div", "team");
  leftTeam.append(crest(left, "sm"), el("b", null, left.name));
  const rightTeam = el("div", "team");
  rightTeam.append(crest(right, "sm"), el("b", null, right.name));
  teams.append(leftTeam, scoreNode, rightTeam);
  const footBits = [match.tournament];
  if (match.stage) footBits.push(match.stage);
  card.append(status, teams, el("span", "pill", `BO${match.bo}`), el("div", "m-foot", footBits.filter(Boolean).join(" · ")));
  card.addEventListener("click", () => {
    const fresh = allCards().find((item) => item.id === match.id);
    openMatch(fresh || match);
  });
  return card;
}

function paintCounts() {
  const cards = allCards();
  document.querySelector("#countAll").textContent = String(cards.length);
  document.querySelector("#countLive").textContent = String(cards.filter((match) => cardKind(match) === "live").length);
  document.querySelector("#countSoon").textContent = String(cards.filter((match) => cardKind(match) === "soon").length);
  document.querySelector("#countDone").textContent = String(cards.filter((match) => cardKind(match) === "done").length);
}

function paintHero() {
  const title = document.querySelector("#heroTitle");
  const sub = document.querySelector("#heroSub");
  const live = allCards().find((match) => match.status === "running");
  title.textContent = live?.tournament || "Матчи Dota 2";
  sub.textContent = document.querySelector("#heroSub").dataset.base || sub.textContent;
}

function paintDates() {
  chipsEl.replaceChildren();
  const start = new Date();
  for (let offset = 0; offset < 7; offset += 1) {
    const date = new Date(start);
    date.setDate(start.getDate() + offset);
    const key = dayKey(date.toISOString());
    const label = offset === 0 ? "Сегодня" : offset === 1 ? "Завтра" : weekFmt.format(date);
    const button = el("button", key === state.day ? "active" : "");
    button.type = "button";
    button.dataset.day = key;
    button.append(document.createTextNode(label), document.createElement("br"), document.createTextNode(chipDayFmt.format(date)));
    button.addEventListener("click", () => {
      state.day = key;
      state.cal = new Date(date.getFullYear(), date.getMonth(), 1);
      paint();
    });
    chipsEl.append(button);
  }
}

function paintCalendar() {
  const year = state.cal.getFullYear();
  const month = state.cal.getMonth();
  calTitle.textContent = `${MONTHS[month]} ${year}`;
  const offset = (new Date(year, month, 1).getDay() + 6) % 7;
  const days = new Date(year, month + 1, 0).getDate();
  const cells = Math.ceil((offset + days) / 7) * 7;
  const busy = new Set(allCards().map((match) => dayKey(match.scheduled_at)).filter(Boolean));
  calEl.replaceChildren();
  for (const name of WEEK) calEl.append(el("b", null, name));
  for (let index = 0; index < cells; index += 1) {
    const date = new Date(year, month, 1 - offset + index);
    const key = dayKey(date.toISOString());
    const node = el("span", [
      date.getMonth() !== month ? "out" : "",
      key === todayKey() ? "today" : "",
      busy.has(key) ? "has" : "",
      key === state.day ? "picked" : "",
    ].filter(Boolean).join(" "), String(date.getDate()));
    node.addEventListener("click", () => {
      state.day = key;
      paint();
    });
    calEl.append(node);
  }
}

function paintResults() {
  const done = allCards()
    .filter((match) => match.status === "finished")
    .sort((a, b) => new Date(b.scheduled_at || 0) - new Date(a.scheduled_at || 0))
    .slice(0, 4);
  resGrid.replaceChildren();
  for (const match of done) {
    const [left, right] = match.teams;
    const box = el("button", "res");
    box.type = "button";
    const row = el("div");
    row.append(crest(left, "xs"), document.createTextNode(`${left.score ?? 0} : ${right.score ?? 0}`), crest(right, "xs"));
    box.append(row, el("small", null, `BO${match.bo}`));
    box.addEventListener("click", () => openMatch(match));
    resGrid.append(box);
  }
}

function paintList() {
  const matches = shownMatches();
  listEl.replaceChildren();
  emptyEl.classList.toggle("show", !matches.length);
  if (state.error && !matches.length) emptyEl.textContent = state.error;
  else if (!matches.length) emptyEl.textContent = "По выбранным фильтрам матчей нет";
  for (const match of matches) listEl.append(matchCard(match));
}

function paint() {
  const heroSub = document.querySelector("#heroSub");
  heroSub.textContent = new Intl.DateTimeFormat("ru-RU", {
    timeZone: TZ,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date());
  paintCounts();
  paintHero();
  paintDates();
  paintCalendar();
  paintResults();
  paintList();
  document.querySelectorAll("[data-filter]").forEach((button) => {
    button.classList.toggle("active", button.dataset.filter === state.filter);
  });
}

function showSchedule() {
  state.openId = null;
  scheduleEl.classList.add("active");
  sheetEl.classList.remove("active");
  document.querySelector(".hero").hidden = false;
  document.body.style.overflow = "";
  tg?.BackButton?.hide?.();
}

function gold(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "";
  if (amount >= 1000) return `${(amount / 1000).toFixed(1).replace(".0", "")}k`;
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
  const kda = [player.kills, player.deaths, player.assists].map((part) => part ?? 0).join(" / ");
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

function boardSide(side) {
  const block = el("section", "board-side");
  const title = el("p", "board-title");
  title.append(el("span", null, side.name || "Команда"), el("span", null, side.score == null ? "" : String(side.score)));
  const heads = el("div", "player player-cols");
  for (const label of ["Игрок", "KDA", "КС", "GPM", "XPM", "NW"]) heads.append(el("span", null, label));
  block.append(title, heads);
  for (const player of side.players || []) block.append(playerLine(player));
  return block;
}

function liveBoard(live) {
  if (!live) return null;
  const block = el("div", "board");
  if (live.roshan) block.append(el("p", "stat-clock", `Рошан ${formatLength(live.roshan)}`));
  block.append(boardSide(live.radiant), boardSide(live.dire));
  return block;
}

function fillMapBody(body, game) {
  body.replaceChildren();
  const bits = [`Карта ${game.position}`];
  const clock = formatLength(game.length || game.live?.duration);
  if (clock) bits.push(clock);
  if (game.winner) bits.push(game.winner);
  else if (game.status === "running") bits.push("идёт");
  body.append(el("p", "stat-clock", bits.join(" · ")));
  if (game.live) body.append(liveBoard(game.live));
  else body.append(el("p", "hint", "Статистика этой карты ещё не готова."));
}

function renderMapStats(holder, maps, selected) {
  holder.replaceChildren();
  const playable = (maps || []).filter((game) => game && (game.live || game.status));
  if (!playable.length) {
    holder.append(el("p", "hint", "По этим картам цифр пока нет."));
    return;
  }
  const current = playable.find((game) => String(game.position) === String(selected || ""))
    || playable.find((game) => game.status === "running")
    || playable[playable.length - 1];
  const switcher = el("div", "map-switch");
  const body = el("div", "map-stat-body");
  holder.append(switcher, body);
  holder.dataset.selected = String(current.position);
  for (const game of playable) {
    const button = el("button", "map-tab" + (game === current ? " is-on" : ""), String(game.position));
    button.type = "button";
    button.dataset.position = String(game.position);
    button.addEventListener("click", () => {
      holder.dataset.selected = button.dataset.position;
      for (const tab of switcher.children) tab.classList.toggle("is-on", tab === button);
      fillMapBody(body, game);
    });
    switcher.append(button);
  }
  fillMapBody(body, current);
}

async function fetchMaps(match) {
  let maps = [];
  try {
    const response = await fetch(`/api/matches/${encodeURIComponent(match.id)}/maps`);
    if (response.ok) maps = (await response.json()).maps || [];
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

function openMatch(match) {
  const keep = state.openId === match.id ? sheetBody.querySelector(".map-tab.is-on")?.dataset.position : "";
  state.openId = match.id;
  const [left, right] = match.teams;
  const score = centerMark(match);
  sheetBody.replaceChildren();
  const head = el("div", "section-head");
  const titles = el("div");
  titles.append(el("h2", null, match.tournament || `${left.name} — ${right.name}`));
  titles.append(el("p", null, [match.stage, match.scheduled_at ? `${formatTime(match.scheduled_at)} МСК` : "", `серия до ${match.bo}`].filter(Boolean).join(" · ")));
  head.append(titles, el("span", match.status === "running" ? "pill live" : "pill good", match.status === "running" ? "LIVE" : match.status === "finished" ? "ЗАВЕРШЁН" : "СКОРО"));
  const feature = el("article", "card match-feature");
  const teams = el("div", "match-teams");
  const leftSide = el("div", "team");
  leftSide.append(crest(left, ""), el("b", null, left.name));
  const rightSide = el("div", "team");
  rightSide.append(crest(right, ""), el("b", null, right.name));
  const scoreBox = el("div");
  const scoreLine = el("div", "score");
  if (score) scoreLine.append(el("span", null, String(score[0])), document.createTextNode(` : ${score[1]}`));
  else scoreLine.textContent = "– : –";
  scoreBox.append(scoreLine, el("div", "muted small", `Серия до ${match.bo}`));
  teams.append(leftSide, scoreBox, rightSide);
  const holder = el("div", "map-stats");
  holder.append(el("p", "hint", "Собираю статистику карт…"));
  feature.append(teams, el("div", "card-title", "Карты"), holder);
  sheetBody.append(head, feature);
  scheduleEl.classList.remove("active");
  sheetEl.classList.add("active");
  document.querySelector(".hero").hidden = true;
  window.scrollTo({ top: 0, behavior: "smooth" });
  tg?.BackButton?.show?.();
  fetchMaps(match).then((maps) => {
    if (state.openId !== match.id) return;
    renderMapStats(holder, maps, keep);
  });
}

function findOpenMatch() {
  if (state.openId == null) return null;
  return allCards().find((match) => match.id === state.openId) || null;
}

async function load({ quiet = false } = {}) {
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
      state.error = "Сервер не ответил.";
    }
  }
  const matchOpen = sheetEl.classList.contains("active");
  paint();
  if (matchOpen) {
    scheduleEl.classList.remove("active");
    sheetEl.classList.add("active");
    const opened = findOpenMatch();
    const score = sheetBody.querySelector(".score");
    if (opened && score) {
      const pair = centerMark(opened);
      score.replaceChildren();
      if (pair) score.append(el("span", null, String(pair[0])), document.createTextNode(` : ${pair[1]}`));
    }
    const holder = sheetBody.querySelector(".map-stats");
    if (opened && holder && opened.status === "running") {
      const selected = holder.dataset.selected || "";
      const maps = await fetchMaps(opened);
      if (state.openId === opened.id) renderMapStats(holder, maps, selected);
    }
  }
}

document.querySelector("#brandHome").addEventListener("click", (event) => {
  event.preventDefault();
  showSchedule();
});
document.querySelector("#sheet-close").addEventListener("click", showSchedule);
document.querySelector("#calPrev").addEventListener("click", () => {
  state.cal.setMonth(state.cal.getMonth() - 1);
  paintCalendar();
});
document.querySelector("#calNext").addEventListener("click", () => {
  state.cal.setMonth(state.cal.getMonth() + 1);
  paintCalendar();
});
document.querySelector("#dateNext").addEventListener("click", () => {
  chipsEl.scrollBy({ left: 150, behavior: "smooth" });
});
document.querySelectorAll("[data-filter]").forEach((button) => {
  button.addEventListener("click", () => {
    state.filter = button.dataset.filter;
    paint();
  });
});
document.querySelectorAll("[data-soon]").forEach((button) => {
  button.addEventListener("click", () => toast(`${button.dataset.soon} — скоро`));
});
document.querySelector("#search").addEventListener("click", () => toast("Поиск появится в следующем обновлении"));
tg?.BackButton?.onClick?.(showSchedule);
setInterval(() => {
  if (!document.hidden) load({ quiet: true });
}, 15000);
load();
