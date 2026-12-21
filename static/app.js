const tg = window.Telegram?.WebApp;

function paintChrome() {
  const color = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() || "#09090b";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = color;
  tg?.setHeaderColor?.(color);
  tg?.setBackgroundColor?.(color);
}

function setTheme(theme, persist = true) {
  const value = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = value;
  const toggle = document.querySelector("#themeToggle");
  const next = value === "dark" ? "светлую" : "тёмную";
  if (toggle) {
    toggle.setAttribute("aria-label", `Включить ${next} тему`);
    toggle.title = `Включить ${next} тему`;
    toggle.innerHTML = value === "dark"
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"></path></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.2 15.4A8.4 8.4 0 0 1 8.6 3.8 8.5 8.5 0 1 0 20.2 15.4Z"></path></svg>';
  }
  paintChrome();
  if (persist) {
    try { localStorage.setItem("nexus-theme", value); } catch {}
  }
}

if (tg) {
  tg.ready();
  tg.expand();
  tg.disableVerticalSwipes?.();
}
setTheme(document.documentElement.dataset.theme || "dark", false);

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
  liveOnly: false,
  tournament: "",
  day: todayKey(),
  openId: null,
  page: "schedule",
  teamKey: null,
  playerKey: null,
  heroKey: null,
  heroSort: "picks",
  heroSortDirection: "desc",
  serieId: null,
  series: {},
  returnTo: null,
  division: "europe",
  ladderLimit: 100,
  listStamp: "",
  scrolledDay: "",
  scheduleScroll: 0,
  loaded: false,
  dataStamp: "",
  people: new Map(),
  peopleReady: false,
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

function matchWord(count) {
  const n10 = count % 10;
  const n100 = count % 100;
  if (n10 === 1 && n100 !== 11) return "матч";
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return "матча";
  return "матчей";
}

function tourKey(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^a-z0-9а-я]+/g, " ")
    .replace(/\b20\d{2}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function canonicalTour(name) {
  const key = tourKey(name);
  const titles = [...new Set(state.matches.map((match) => match.tournament).filter(Boolean))];
  const exact = titles.find((title) => tourKey(title) === key);
  if (exact) return exact;
  const extended = titles.filter((title) => {
    const other = tourKey(title);
    return other.startsWith(`${key} `) || key.startsWith(`${other} `);
  });
  if (extended.length === 1) return extended[0];
  return name || "Турнир";
}

function shortNameOnly(team) {
  const name = String(team.name || "");
  const letters = (team.acronym || name || "?").slice(0, 3);
  return !preferredLogo(team) && name.length > 0 && name.length <= 3 && letters.toLowerCase() === name.toLowerCase();
}

function cardKind(match) {
  if (match.status === "running") return "live";
  if (match.status === "finished") return "done";
  return "soon";
}

function normTeam(name) {
  return String(name || "").toLowerCase().replace(/team|esports|gaming/g, " ").replace(/[^a-z0-9]/g, "");
}

function sameName(a, b) {
  const left = normTeam(a);
  const right = normTeam(b);
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.length >= 5 && right.length >= 5 && (left.includes(right) || right.includes(left))) return true;
  const short = left.length <= right.length ? left : right;
  const long = left.length <= right.length ? right : left;
  return short.length >= 2 && short.length <= 4 && long.startsWith(short) && long.length - short.length <= 3;
}

function samePair(left, right) {
  const names = (match) => (match.teams || []).map((team) => team.name || team.acronym || "");
  const a = names(left);
  const b = names(right);
  if (a.length < 2 || b.length < 2) return false;
  return (sameName(a[0], b[0]) && sameName(a[1], b[1])) || (sameName(a[0], b[1]) && sameName(a[1], b[0]));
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

function scopeMatches() {
  const rows = allCards();
  if (state.liveOnly) return rows.filter((match) => match.status === "running");
  return rows.filter((match) => onDay(match, state.day));
}

function shownMatches() {
  let rows = scopeMatches();
  if (state.tournament) rows = rows.filter((match) => canonicalTour(match.tournament) === state.tournament);
  return rows.sort((a, b) => new Date(a.scheduled_at || 0) - new Date(b.scheduled_at || 0));
}

function preferredLogo(team) {
  return team.logo_dark || team.logo_light || team.logo || "";
}

const inkCache = new Map();
const inkCacheVersion = "v6";
const inkQueue = [];
let inkActive = 0;

function rememberInk(src, dark) {
  inkCache.set(src, dark);
  try {
    sessionStorage.setItem(`ink:${inkCacheVersion}:${src}`, dark ? "1" : "0");
  } catch (error) {
    /* private mode */
  }
}

function pumpInk() {
  while (inkActive < 2 && inkQueue.length) {
    const job = inkQueue.shift();
    inkActive += 1;
    fetch(`/api/ink?u=${encodeURIComponent(job.src)}`)
      .then((response) => (response.ok ? response.json() : { dark: false }))
      .then((body) => {
        rememberInk(job.src, !!body.dark);
        if (body.dark) {
          job.img.classList.add("ink-light");
        }
      })
      .catch(() => rememberInk(job.src, false))
      .finally(() => {
        inkActive -= 1;
        pumpInk();
      });
  }
}

function watchInk(img) {
  const src = img.getAttribute("src") || "";
  if (!src) return;
  if (inkCache.has(src)) {
    if (inkCache.get(src)) {
      img.classList.add("ink-light");
    }
    return;
  }
  try {
    const saved = sessionStorage.getItem(`ink:${inkCacheVersion}:${src}`);
    if (saved === "0" || saved === "1") {
      rememberInk(src, saved === "1");
      if (saved === "1") {
        img.classList.add("ink-light");
      }
      return;
    }
  } catch (error) {
    /* private mode */
  }
  inkQueue.push({ src, img });
  pumpInk();
}

function fitLogo(img, frame) {
  const ratio = img.naturalWidth / Math.max(1, img.naturalHeight);
  frame.classList.toggle("logo-wide", ratio > 1.28);
  frame.classList.toggle("logo-tall", ratio < 0.76);
  frame.classList.toggle("logo-square", ratio >= 0.76 && ratio <= 1.28);
}

function crest(team, size) {
  const node = el("span", `crest ${size || "sm"}`);
  const src = preferredLogo(team);
  const letters = (team.acronym || team.name || "?").slice(0, 3);
  if (!src) {
    node.textContent = letters;
    node.setAttribute("aria-hidden", "true");
    return node;
  }
  node.classList.add("has-logo");
  const img = document.createElement("img");
  img.alt = "";
  img.loading = "lazy";
  img.decoding = "async";
  img.src = src;
  img.addEventListener("error", () => {
    node.classList.remove("has-logo");
    node.textContent = letters;
    img.remove();
  });
  img.addEventListener("load", () => { fitLogo(img, node); watchInk(img); });
  node.append(img);
  if (img.complete && img.naturalWidth) { fitLogo(img, node); watchInk(img); }
  return node;
}

function centerMark(match) {
  if (match.status !== "running" && match.status !== "finished") return null;
  const [left, right] = match.teams;
  return [left.score ?? 0, right.score ?? 0];
}

function paintScore(node, score) {
  if (!score) {
    node.textContent = "– : –";
    return;
  }
  const leftLead = score[0] > score[1];
  const rightLead = score[1] > score[0];
  node.append(
    el("span", leftLead ? "lead" : "", String(score[0])),
    document.createTextNode(" : "),
    el("span", rightLead ? "lead" : "", String(score[1])),
  );
}

function matchCard(match) {
  const kind = cardKind(match);
  const card = el("article", `mcard${kind === "live" ? " live" : ""}${kind === "done" ? " done" : ""}`);
  card.dataset.id = String(match.id);
  card.dataset.payloadStamp = JSON.stringify(match);
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  const [left, right] = match.teams;
  const score = centerMark(match);
  const scoreText = score ? `${score[0]}:${score[1]}` : "счёт ещё не начался";
  const statusText = kind === "live" ? "в эфире" : kind === "done" ? "завершён" : formatTime(match.scheduled_at);
  card.setAttribute("aria-label", `${left.name} — ${right.name}, ${statusText}, ${scoreText}`);
  const scoreNode = el("div", score ? "m-score" : "m-score none");
  paintScore(scoreNode, score);
  const mid = el("div", "m-mid");
  if (kind === "live") mid.append(el("b", "live-t", "В эфире"));
  else if (kind === "done") mid.append(el("span", "ok-t", "Завершён"));
  else mid.append(el("span", "time-t", formatTime(match.scheduled_at)));
  mid.append(scoreNode, el("span", "bo-label", `до ${match.bo}`));
  if (kind === "live") {
    const advantage = liveGoldAdvantage(match.live);
    if (Number.isFinite(advantage)) {
      const leader = advantage > 0 ? "Свет" : advantage < 0 ? "Тьма" : "ровно";
      const amount = advantage === 0 ? "0" : `${advantage > 0 ? "+" : "−"}${gold(Math.abs(advantage))}`;
      mid.append(el("span", "gold-badge", `Золото · ${leader} ${amount}`));
    }
  }
  const leftTeam = el("div", "team");
  leftTeam.append(crest(left, "sm"));
  if (!shortNameOnly(left)) leftTeam.append(el("b", null, left.name));
  const rightTeam = el("div", "team");
  rightTeam.append(crest(right, "sm"));
  if (!shortNameOnly(right)) rightTeam.append(el("b", null, right.name));
  const footBits = [canonicalTour(match.tournament)];
  if (match.stage) footBits.push(match.stage);
  card.append(leftTeam, mid, rightTeam, el("div", "m-foot", footBits.filter(Boolean).join(" · ")));
  const open = () => {
    const fresh = allCards().find((item) => item.id === match.id);
    openMatch(fresh || match);
  };
  card.addEventListener("click", open);
  card.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open();
    }
  });
  return card;
}

function eventSpan(matches) {
  const times = matches.map((match) => new Date(match.scheduled_at)).filter((date) => !Number.isNaN(date.getTime()));
  if (!times.length) return "";
  times.sort((a, b) => a - b);
  const start = times[0];
  const end = times[times.length - 1];
  const parts = (date) => {
    const bag = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone: TZ, day: "numeric", month: "numeric" })
        .formatToParts(date)
        .map((part) => [part.type, part.value]),
    );
    return { day: Number(bag.day), month: Number(bag.month) };
  };
  const months = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
  const left = parts(start);
  const right = parts(end);
  if (left.day === right.day && left.month === right.month) return `${left.day} ${months[left.month - 1]}`;
  if (left.month === right.month) return `${left.day} – ${right.day} ${months[right.month - 1]}`;
  return `${left.day} ${months[left.month - 1]} – ${right.day} ${months[right.month - 1]}`;
}

function featuredEvent() {
  const groups = new Map();
  for (const match of allCards()) {
    if (match.tier !== "1" || !match.tournament) continue;
    if (!groups.has(match.tournament)) groups.set(match.tournament, []);
    groups.get(match.tournament).push(match);
  }
  const events = [...groups.entries()].map(([name, matches]) => ({ name, matches }));
  const live = events.find((event) => event.matches.some((match) => match.status === "running"));
  if (live) return live;
  const upcoming = events
    .map((event) => ({
      ...event,
      next: event.matches
        .filter((match) => match.status !== "finished")
        .sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at))[0],
    }))
    .filter((event) => event.next)
    .sort((a, b) => new Date(a.next.scheduled_at) - new Date(b.next.scheduled_at));
  return upcoming[0] || null;
}

function paintHero() {
  const title = document.querySelector("#heroTitle");
  const sub = document.querySelector("#heroSub");
  const dayRows = allCards().filter((match) => onDay(match, state.day));
  const liveNow = allCards().filter((match) => match.status === "running").length;
  title.hidden = true;
  sub.textContent = `${dayRows.length} ${matchWord(dayRows.length)} · ${liveNow} в эфире`;
}

function paintDates() {
  chipsEl.replaceChildren();
  const start = new Date();
  for (let offset = -14; offset <= 6; offset += 1) {
    const date = new Date(start);
    date.setDate(start.getDate() + offset);
    const key = dayKey(date.toISOString());
    const label = offset === 0 ? "Сегодня" : offset === 1 ? "Завтра" : offset === -1 ? "Вчера" : weekFmt.format(date);
    const button = el("button", !state.liveOnly && key === state.day ? "active" : "");
    button.type = "button";
    button.dataset.day = key;
    button.setAttribute("aria-pressed", !state.liveOnly && key === state.day ? "true" : "false");
    button.append(document.createTextNode(label), document.createElement("br"), document.createTextNode(chipDayFmt.format(date)));
    button.addEventListener("click", () => {
      state.day = key;
      state.liveOnly = false;
      state.cal = new Date(date.getFullYear(), date.getMonth(), 1);
      paint();
    });
    chipsEl.append(button);
  }
  const jump = document.querySelector("#jumpToday");
  if (jump) jump.hidden = state.day === todayKey();
  const active = chipsEl.querySelector(".active");
  if (active && state.scrolledDay !== state.day) {
    state.scrolledDay = state.day;
    chipsEl.scrollLeft = Math.max(0, active.offsetLeft - chipsEl.clientWidth / 2 + active.clientWidth / 2);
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
  const stamp = JSON.stringify([year, month, state.day, state.liveOnly, [...busy].sort()]);
  if (state.calendarStamp === stamp && calEl.childElementCount) return;
  state.calendarStamp = stamp;
  calEl.replaceChildren();
  for (const name of WEEK) calEl.append(el("b", null, name));
  for (let index = 0; index < cells; index += 1) {
    const date = new Date(year, month, 1 - offset + index);
    const key = dayKey(date.toISOString());
    const node = el("button", [
      "day",
      date.getMonth() !== month ? "out" : "",
      key === todayKey() ? "today" : "",
      busy.has(key) ? "has" : "",
      !state.liveOnly && key === state.day ? "picked" : "",
    ].filter(Boolean).join(" "), String(date.getDate()));
    node.type = "button";
    const stamp = new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, day: "numeric", month: "long", year: "numeric" }).format(date);
    node.setAttribute("aria-label", `${stamp}${busy.has(key) ? ", есть матчи" : ""}${key === state.day ? ", выбрано" : ""}`);
    node.addEventListener("click", () => {
      state.day = key;
      state.liveOnly = false;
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
  const stamp = JSON.stringify(done);
  if (state.resultsStamp === stamp && resGrid.childElementCount) return;
  const focusedId = resGrid.contains(document.activeElement) ? document.activeElement.dataset.id : "";
  state.resultsStamp = stamp;
  resGrid.replaceChildren();
  for (const match of done) {
    const [left, right] = match.teams;
    const box = el("button", "res");
    box.type = "button";
    box.dataset.id = String(match.id);
    box.setAttribute("aria-label", `${left.name} ${left.score ?? 0} : ${right.score ?? 0} ${right.name}`);
    const row = el("div");
    row.append(crest(left, "xs"), document.createTextNode(`${left.score ?? 0} : ${right.score ?? 0}`), crest(right, "xs"));
    box.append(row, el("small", null, `${left.name} — ${right.name}`));
    box.addEventListener("click", () => openMatch(match));
    resGrid.append(box);
  }
  if (focusedId) {
    resGrid.querySelectorAll("[data-id]").forEach((button) => {
      if (button.dataset.id === focusedId) button.focus({ preventScroll: true });
    });
  }
}

function paintList() {
  const matches = shownMatches();
  const liveRows = state.liveOnly || state.tournament
    ? []
    : allCards().filter((match) => match.status === "running");
  const rest = state.liveOnly ? matches : matches.filter((match) => match.status !== "running");
  const renderedRows = [...liveRows, ...rest];
  const structureStamp = JSON.stringify(renderedRows.map((match) => [match.id, match.status, canonicalTour(match.tournament)]));
  if (state.listStructureStamp === structureStamp && listEl.childElementCount) {
    const activeId = listEl.contains(document.activeElement) ? document.activeElement.dataset.id : "";
    const cardsById = new Map([...listEl.querySelectorAll(".mcard")].map((card) => [card.dataset.id, card]));
    for (const match of renderedRows) {
      const current = cardsById.get(String(match.id));
      const stamp = JSON.stringify(match);
      if (current && current.dataset.payloadStamp !== stamp) {
        const next = matchCard(match);
        current.replaceWith(next);
        if (activeId && activeId === String(match.id)) next.focus({ preventScroll: true });
      }
    }
    return;
  }
  state.listStructureStamp = structureStamp;
  listEl.replaceChildren();
  emptyEl.classList.toggle("show", !matches.length && !liveRows.length);
  if (!state.loaded && !matches.length) emptyEl.textContent = "Загружаю матчи…";
  else if (state.error && !matches.length) emptyEl.textContent = state.error;
  else if (!matches.length) emptyEl.textContent = state.liveOnly ? "Сейчас матчей в эфире нет" : "В этот день матчей нет";
  if (liveRows.length) {
    listEl.append(el("div", "tour-head", "Сейчас"));
    for (const match of liveRows) listEl.append(matchCard(match));
  }
  const groups = new Map();
  for (const match of rest) {
    const title = canonicalTour(match.tournament);
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title).push(match);
  }
  for (const [title, rows] of groups) {
    listEl.append(el("div", "tour-head", title));
    for (const match of rows) listEl.append(matchCard(match));
  }
}

function paintFilters() {
  const box = document.querySelector("#filterScroll");
  const names = [...new Set(scopeMatches().map((match) => canonicalTour(match.tournament)).filter(Boolean))];
  if (state.tournament && !names.includes(state.tournament)) state.tournament = "";
  const liveCount = allCards().filter((match) => match.status === "running").length;
  const stamp = JSON.stringify([names, liveCount, state.liveOnly, state.tournament]);
  if (state.filterStamp === stamp && box.childElementCount) return;
  const focusedKey = box.contains(document.activeElement) ? document.activeElement.dataset.filterKey : "";
  state.filterStamp = stamp;
  box.replaceChildren();
  const all = el("button", `chip-filter${!state.liveOnly && !state.tournament ? " active" : ""}`, "Все");
  all.type = "button";
  all.dataset.filterKey = "all";
  all.setAttribute("aria-pressed", !state.liveOnly && !state.tournament ? "true" : "false");
  all.addEventListener("click", () => {
    state.liveOnly = false;
    state.tournament = "";
    paint();
  });
  const live = el("button", `chip-filter live${state.liveOnly ? " active" : ""}`, liveCount ? `В эфире · ${liveCount}` : "В эфире");
  live.type = "button";
  live.dataset.filterKey = "live";
  live.setAttribute("aria-pressed", state.liveOnly ? "true" : "false");
  live.addEventListener("click", () => {
    state.liveOnly = !state.liveOnly;
    state.tournament = "";
    paint();
  });
  box.append(all, live);
  for (const name of names) {
    const button = el("button", `chip-filter${state.tournament === name ? " active" : ""}`, name);
    button.type = "button";
    button.dataset.filterKey = `tournament-${name}`;
    button.title = name;
    button.setAttribute("aria-pressed", state.tournament === name ? "true" : "false");
    button.addEventListener("click", () => {
      state.liveOnly = false;
      state.tournament = state.tournament === name ? "" : name;
      paint();
    });
    box.append(button);
  }
  if (focusedKey) {
    box.querySelectorAll("[data-filter-key]").forEach((button) => {
      if (button.dataset.filterKey === focusedKey) button.focus({ preventScroll: true });
    });
  }
}

function paintLiveData() {
  paintHero();
  paintDates();
  paintFilters();
  paintCalendar();
  paintList();
  paintResults();
}

function paint() {
  paintFilters();
  paintHero();
  paintDates();
  paintCalendar();
  paintResults();
  paintList();
}

function showPage(id) {
  if (state.page === "schedule" && id === "match") state.scheduleScroll = window.scrollY;
  const restore = id === "schedule" && state.page === "match" ? state.scheduleScroll : 0;
  state.page = id;
  if (id !== "match") state.openId = null;
  for (const page of document.querySelectorAll(".page")) {
    page.classList.toggle("active", page.id === id);
  }
  document.querySelectorAll("[data-page]").forEach((button) => {
    const on = button.dataset.page === id || (id === "match" && button.dataset.page === "schedule");
    button.classList.toggle("active", on);
    if (on) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  document.querySelector(".hero").hidden = id !== "schedule";
  document.body.style.overflow = "";
  if (id === "schedule" && !state.teamKey && !state.playerKey) tg?.BackButton?.hide?.();
  else tg?.BackButton?.show?.();
  if (restore) {
    state.scheduleScroll = 0;
    requestAnimationFrame(() => window.scrollTo(0, restore));
  } else window.scrollTo(0, 0);
}

function showSchedule() {
  state.teamKey = null;
  state.playerKey = null;
  showPage("schedule");
}

function goBack() {
  if (state.page === "match") {
    const back = state.returnTo;
    state.returnTo = null;
    state.openId = null;
    if (back === "teams") {
      showPage("teams");
      renderTeams();
      return;
    }
    if (back === "players") {
      showPage("players");
      renderPlayers();
      return;
    }
    if (back === "tournaments") {
      showPage("tournaments");
      if (state.serieId) renderSerie(state.serieId);
      else renderTournaments();
      return;
    }
    showSchedule();
    return;
  }
  if (state.page === "teams" && state.teamKey) {
    state.teamKey = null;
    renderTeams();
    tg?.BackButton?.show?.();
    return;
  }
  if (state.page === "players" && state.playerKey) {
    state.playerKey = null;
    renderPlayers();
    tg?.BackButton?.show?.();
    return;
  }
  if (state.page === "heroes" && state.heroKey) {
    state.heroKey = null;
    renderHeroes();
    tg?.BackButton?.show?.();
    return;
  }
  if (state.page === "tournaments" && state.serieId) {
    state.serieId = null;
    renderTournaments();
    tg?.BackButton?.show?.();
    return;
  }
  showSchedule();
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

function heroPhoto(player, large) {
  const wrap = el("span", large ? "face photo" : "hero-photo-wrap");
  if (player.hero_slug) {
    const img = document.createElement("img");
    if (!large) img.className = "hero-photo";
    img.alt = player.hero || "";
    img.loading = "lazy";
    img.decoding = "async";
    img.src = `https://cdn.cloudflare.steamstatic.com/apps/dota2/images/dota_react/heroes/${player.hero_slug}.png`;
    img.addEventListener("error", () => img.remove());
    wrap.append(img);
  } else {
    wrap.append(document.createTextNode((player.hero || player.name || "?").slice(0, 2)));
  }
  if (!large && player.level) wrap.append(el("i", null, String(player.level)));
  return wrap;
}

function kdaNode(player) {
  const node = el("span", "player-kda");
  const deaths = Number.isFinite(Number(player.deaths)) && player.deaths != null ? String(player.deaths) : "—";
  node.append(
    el("span", "wl-k", String(player.kills ?? 0)),
    document.createTextNode("/"),
    el("span", "wl-d", deaths),
    document.createTextNode("/"),
    el("span", "wl-a", String(player.assists ?? 0)),
  );
  return node;
}

function rememberPlayer(player, teamName, match) {
  if (!player?.name) return;
  const source = match || findOpenMatch();
  const key = `${player.name.toLowerCase()}|${(teamName || "").toLowerCase()}`;
  const prev = state.people.get(key);
  state.people.set(key, {
    ...player,
    team: teamName || "",
    matchId: source?.id ?? prev?.matchId ?? null,
    tournament: source?.tournament || prev?.tournament || "",
  });
}

function itemTime(seconds) {
  const total = Math.round(Number(seconds));
  if (!Number.isFinite(total)) return "";
  const sign = total < 0 ? "−" : "";
  const abs = Math.abs(total);
  return `${sign}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, "0")}`;
}

function itemRow(player) {
  const items = [...(player.items || [])].sort((left, right) => {
    if (left.time == null) return 1;
    if (right.time == null) return -1;
    return left.time - right.time;
  });
  if (!items.length) return null;
  const row = el("div", "item-row");
  for (const item of items) {
    const cell = el("span", "item");
    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.src = `https://cdn.cloudflare.steamstatic.com/apps/dota2/images/dota_react/items/${item.slug}.png`;
    img.addEventListener("error", () => cell.remove());
    cell.append(img);
    if (item.time != null) cell.append(el("small", null, itemTime(item.time)));
    row.append(cell);
  }
  return row;
}

function playerLine(player, sideName) {
  rememberPlayer(player, sideName);
  const block = el("div", "player-block");
  const row = el("button", "player");
  row.type = "button";
  row.dataset.refreshFocus = `player-${player.account_id || player.name || "unknown"}`;
  const who = el("div", "player-who");
  const text = el("div");
  text.append(el("span", "player-name", player.name || "Игрок"));
  text.append(el("span", "player-hero", player.hero || "герой не выбран"));
  who.append(heroPhoto(player), text);
  row.append(
    who,
    kdaNode(player),
    el("span", "player-cs", creepStat(player)),
    el("span", "player-gpm", player.gpm == null ? "" : String(player.gpm)),
    el("span", "player-gold", gold(player.net_worth)),
  );
  row.addEventListener("click", () => openPlayer(player, sideName));
  block.append(row);
  const items = itemRow(player);
  if (items) block.append(items);
  return block;
}

function sameSide(side, winner) {
  if (!winner || !side?.name) return false;
  return String(side.name).toLowerCase() === String(winner).toLowerCase();
}

function boardSide(side, won, live) {
  const block = el("section", `board-side${won ? " is-win" : ""}`);
  const title = el("p", "board-title");
  const name = el("span", "board-team-name", side.name || "Команда");
  const lead = netWorthLead({ live });
  const isLeader = lead && (side.name === lead.radiant ? lead.value > 0 : side.name === lead.dire && lead.value < 0);
  if (isLeader) name.append(el("span", "networth-value", `+${gold(Math.abs(lead.value))}`));
  title.append(name, el("span", null, side.score == null ? "" : String(side.score)));
  if (won) title.append(el("em", "win-tag", "ПОБЕДА"));
  const heads = el("div", "player player-cols");
  for (const label of ["Игрок", "KDA", "КС", "GPM", "NW"]) heads.append(el("span", null, label));
  block.append(title, heads);
  for (const player of side.players || []) block.append(playerLine(player, side.name));
  return block;
}

function liveBoard(live, winner) {
  if (!live) return null;
  const block = el("div", "board");
  if (live.roshan) block.append(el("p", "stat-clock", `Рошан ${formatLength(live.roshan)}`));
  block.append(boardSide(live.radiant, sameSide(live.radiant, winner), live), boardSide(live.dire, sameSide(live.dire, winner), live));
  return block;
}

function liveGoldAdvantage(live) {
  if (Number.isFinite(Number(live?.gold_advantage)) && live?.gold_advantage != null) return Number(live.gold_advantage);
  const total = (side) => {
    const players = side?.players || [];
    const values = players.map((player) => Number(player.net_worth)).filter(Number.isFinite);
    return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
  };
  const radiant = total(live?.radiant);
  const dire = total(live?.dire);
  return radiant == null || dire == null ? null : radiant - dire;
}

function liveGoldSamples(game, advantage) {
  if (!Number.isFinite(advantage)) return [];
  const matchId = game.live?.match_id || state.openId || "unknown";
  const key = `nexus-gold:${matchId}:${game.position}`;
  let samples = [];
  try { samples = JSON.parse(sessionStorage.getItem(key) || "[]"); } catch {}
  if (!Array.isArray(samples)) samples = [];
  const now = Date.now();
  const last = samples[samples.length - 1];
  if (!last || now - last.at >= 10000) {
    samples.push({ at: now, t: Number(game.live?.duration) || 0, v: advantage });
    samples = samples.slice(-120);
    try { sessionStorage.setItem(key, JSON.stringify(samples)); } catch {}
  }
  return samples;
}

function goldAdvantageChart(game) {
  const live = game.live;
  let samples = [];
  let current = null;
  const history = live?.gold_advantage;
  if (Array.isArray(history) && history.length) {
    samples = history.map((value, index) => ({ t: index * 60, v: Number(value) })).filter((sample) => Number.isFinite(sample.v));
  } else if (game.status === "running") {
    samples = liveGoldSamples(game, liveGoldAdvantage(live));
  }
  if (!samples.length) return null;
  samples = samples.filter((sample, index) => index === 0 || sample.t >= samples[index - 1].t);
  current = samples[samples.length - 1]?.v ?? null;

  const chart = el("section", "gold-chart");
  const heading = el("div", "gold-chart-head");
  heading.append(el("b", null, "Перевес по золоту"));
  chart.append(heading);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 500 226");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "График преимущества по золоту: преимущество Света выше нуля, Тьмы ниже нуля");
  const values = samples.map((sample) => sample.v);
  const scale = Math.max(4000, Math.ceil(Math.max(...values.map((value) => Math.abs(value))) / 4000) * 4000);
  const start = Array.isArray(history) && history.length ? 0 : samples[0].t;
  const end = Math.max(start + 60, Number(live?.duration) || samples[samples.length - 1].t);
  const left = 48; const right = 494; const zeroY = 98;
  const x = (sample) => left + ((sample.t - start) / (end - start)) * (right - left);
  const y = (value) => zeroY - (value / scale) * 76;
  const addSvg = (name, attrs, cls, label) => {
    const node = document.createElementNS(svg.namespaceURI, name);
    for (const [key, val] of Object.entries(attrs)) node.setAttribute(key, String(val));
    if (cls) node.setAttribute("class", cls);
    if (label != null) node.textContent = label;
    svg.append(node); return node;
  };
  for (const value of [scale, scale / 2, 0, -scale / 2, -scale]) {
    const yy = y(value);
    addSvg("line", { x1: left, x2: right, y1: yy, y2: yy }, value === 0 ? "gold-zero" : "gold-grid");
    const label = value === 0 ? "0" : `${Math.round(Math.abs(value) / 1000)}K`;
    addSvg("text", { x: left - 7, y: yy + 3, "text-anchor": "end" }, "gold-axis-label", label);
  }
  for (let i = 0; i <= 6; i += 1) {
    const xx = left + (right - left) * i / 6;
    const grid = document.createElementNS(svg.namespaceURI, "line");
    grid.setAttribute("x1", String(xx)); grid.setAttribute("x2", String(xx));
    grid.setAttribute("y1", String(y(scale))); grid.setAttribute("y2", String(y(-scale)));
    grid.setAttribute("class", "gold-grid gold-grid-vertical"); svg.append(grid);
    const seconds = start + (end - start) * i / 6;
    const timeLabel = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
    addSvg("text", { x: xx, y: 205, "text-anchor": "middle", transform: `rotate(-38 ${xx} 205)` }, "gold-time-label", timeLabel);
  }
  if (samples.length > 1) {
    let segments = [];
    let sign = Math.sign(samples[0].v) || 1;
    let segment = [samples[0]];
    for (let i = 1; i < samples.length; i += 1) {
      const previous = samples[i - 1]; const next = samples[i];
      if (previous.v * next.v < 0) {
        const ratio = Math.abs(previous.v) / (Math.abs(previous.v) + Math.abs(next.v));
        const crossing = { t: previous.t + (next.t - previous.t) * ratio, v: 0 };
        segment.push(crossing); segments.push({ sign, points: segment });
        sign = Math.sign(next.v); segment = [crossing, next];
      } else segment.push(next);
    }
    segments.push({ sign, points: segment });
    for (const part of segments) {
      const coords = part.points.map((sample) => `${x(sample)},${y(sample.v)}`);
      addSvg("polygon", { points: `${x(part.points[0])},${zeroY} ${coords.join(" ")} ${x(part.points.at(-1))},${zeroY}` }, `gold-area ${part.sign >= 0 ? "radiant-area" : "dire-area"}`);
      addSvg("polyline", { points: coords.join(" ") }, `gold-line ${part.sign >= 0 ? "radiant-line" : "dire-line"}`);
    }
  }
  const last = samples[samples.length - 1];
  const point = document.createElementNS(svg.namespaceURI, "circle");
  point.setAttribute("cx", String(x(last))); point.setAttribute("cy", String(y(last.v))); point.setAttribute("r", "3.5");
  point.setAttribute("class", current >= 0 ? "gold-point radiant-point" : "gold-point dire-point"); svg.append(point);
  chart.append(svg);
  if (game.status === "running" && samples.length < 2) chart.append(el("small", "gold-chart-note", "История начнёт строиться, пока эта страница открыта."));
  return chart;
}

function structureMarker(label, alive) {
  return el("span", `structure-marker${alive === false ? " is-destroyed" : alive == null ? " is-unknown" : ""}`, label);
}

function sideNetWorth(side) {
  const players = side?.players || [];
  const values = players.map((player) => Number(player.net_worth)).filter(Number.isFinite);
  return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
}

function netWorthLead(game) {
  const live = game.live;
  if (!live) return null;
  const radiant = sideNetWorth(live.radiant);
  const dire = sideNetWorth(live.dire);
  if (radiant == null || dire == null) return null;
  return { value: radiant - dire, radiant: live.radiant?.name || "Свет", dire: live.dire?.name || "Тьма" };
}

function buildingOverview(game) {
  const live = game.live;
  if (!live || ![live.radiant, live.dire].some((side) => Number.isInteger(side?.tower_state))) return null;
  const board = el("section", "building-board");
  board.append(el("div", "building-title", "Состояние строений"));
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "dota-map"); svg.setAttribute("viewBox", "0 0 360 360");
  svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Схема состояния башен и бараков обеих команд");
  const addPath = (d, cls) => { const path = document.createElementNS(svg.namespaceURI, "path"); path.setAttribute("d", d); path.setAttribute("class", cls); svg.append(path); };
  addPath("M0 0 H360 V360 H0 Z", "map-ground");
  addPath("M0 55 Q55 78 96 48 T185 64 T275 42 T360 60 V0 H0 Z M0 302 Q52 278 104 306 T204 291 T300 311 T360 292 V360 H0 Z", "map-forest");
  addPath("M166 0 C145 52 207 79 184 128 S140 198 181 235 S222 302 194 360", "map-river");
  addPath("M34 330 L34 72 Q34 34 72 34 H326", "map-lane map-top");
  addPath("M34 330 L326 34", "map-lane map-main");
  addPath("M34 330 H288 Q326 330 326 292 V34", "map-lane map-bottom");
  const addNode = (x, y, label, sideKey, state) => {
    const group = document.createElementNS(svg.namespaceURI, "g");
    group.setAttribute("class", `map-building ${sideKey}${state === false ? " destroyed" : state == null ? " unknown" : ""}`);
    const icon = document.createElementNS(svg.namespaceURI, "path");
    const shape = label === "◆" ? "M-9 5 L-9 -4 L-5 -4 L-5 -9 L-1 -9 L-1 -4 L3 -4 L3 -9 L7 -9 L7 -4 L10 -4 L10 5 Z" : label === "▪" ? "M-8 -4 H8 V5 H-8 Z M-5 -7 H5 V-4 H-5 Z" : "M-7 6 V-3 H-10 L0 -10 L10 -3 H7 V6 H3 V0 H-3 V6 Z";
    icon.setAttribute("d", shape); icon.setAttribute("transform", `translate(${x} ${y})`);
    group.append(icon); svg.append(group);
  };
  for (const [key, side] of [["radiant", live.radiant], ["dire", live.dire]]) {
    const throneAlive = game.status === "running" ? true : game.winner ? side.name === game.winner : null;
    const radiant = key === "radiant";
    const lanes = radiant
      ? [[[10,34,275],[9,34,225],[8,34,175]],[[7,76,290],[6,112,252],[5,148,216]],[[4,86,330],[3,142,330],[2,198,330]]]
      : [[[10,174,34],[9,226,34],[8,278,34]],[[7,216,148],[6,254,110],[5,292,72]],[[4,278,330],[3,326,282],[2,326,226]]];
    lanes.flat().forEach(([bit,x,y]) => addNode(x,y,"tower",key,Number.isInteger(side.tower_state) ? Boolean(side.tower_state & (1 << bit)) : null));
    const barrackBits = radiant ? [[5,34,130],[4,45,124],[3,180,182],[2,188,174],[1,130,330],[0,141,330]] : [[5,282,34],[4,293,34],[3,234,128],[2,242,120],[1,326,204],[0,326,193]];
    for (const [bit,x,y] of barrackBits) addNode(x,y,"▪",key,Number.isInteger(side.barracks_state) ? Boolean(side.barracks_state & (1 << bit)) : null);
    const base = radiant ? [[1,23,350],[0,34,341]] : [[1,350,28],[0,340,39]];
    base.forEach(([bit,x,y]) => addNode(x,y,"tower",key,Number.isInteger(side.tower_state) ? Boolean(side.tower_state & (1 << bit)) : null));
    addNode(radiant ? 20 : 340,radiant ? 348 : 14,"◆",key,throneAlive);
  }
  board.append(svg);
  const legend = el("div", "map-legend");
  legend.append(el("span", null, "Свет"), el("span", null, "Тьма"), el("span", "destroyed-key", "Разрушено"));
  board.append(legend);
  return board;
}

function fillMapBody(body, game) {
  body.replaceChildren();
  if (game.winner) {
    const banner = el("div", "winner-banner");
    banner.append(el("span", null, "Победитель карты"), el("strong", null, game.winner));
    body.append(banner);
  } else if (game.status === "running") {
    body.append(el("p", "stat-clock", "Карта ещё идёт"));
  }
  if (game.live) {
    const buildings = buildingOverview(game);
    if (buildings) body.append(buildings);
    body.append(liveBoard(game.live, game.winner));
    const chart = goldAdvantageChart(game);
    if (chart) body.append(chart);
  }
  else if (game.status === "finished") body.append(el("p", "hint", "Источник не отдал статистику этой карты."));
  else body.append(el("p", "hint", "Статистика этой карты ещё не готова."));
}

function mapLabel(game) {
  const bits = [`Карта ${game.position}`];
  const clock = formatLength(game.length || game.live?.duration);
  if (clock) bits.push(clock);
  return bits.join(" · ");
}

function renderMapStats(holder, maps, selected) {
  for (const game of maps || []) {
    if (game?.status === "running" && game.live) liveGoldSamples(game, liveGoldAdvantage(game.live));
  }
  const snapshot = JSON.stringify(maps || []);
  if (holder.dataset.snapshot === snapshot) return;
  const focusedKey = holder.contains(document.activeElement) ? document.activeElement.dataset.refreshFocus : "";
  holder.dataset.snapshot = snapshot;
  holder.replaceChildren();
  const playable = (maps || []).filter((game) => game && (game.live || game.status));
  if (!playable.length) {
    holder.append(el("p", "hint", "По этим картам цифр пока нет."));
    return;
  }
  const current = playable.find((game) => String(game.position) === String(selected || ""))
    || playable.find((game) => game.status === "running")
    || playable[0];
  const list = el("div", "map-list");
  holder.append(list);
  holder.dataset.selected = String(current.position);
  const draw = (opened) => {
    const fragment = document.createDocumentFragment();
    for (const game of playable) {
      const card = el("article", `map-card${game === opened ? " is-on" : ""}`);
      const top = el("button", "map-card-top");
      top.type = "button";
      top.dataset.refreshFocus = `map-${game.position}`;
      top.setAttribute("aria-expanded", game === opened ? "true" : "false");
      top.append(el("b", null, mapLabel(game)));
      if (game.winner) top.append(el("span", "map-win", game.winner));
      else if (game.status === "running") top.append(el("span", "map-live", "В эфире"));
      else top.append(el("span", null, "Открыть"));
      top.addEventListener("click", () => {
        holder.dataset.selected = String(game.position);
        draw(game);
        list.querySelectorAll("[data-refresh-focus]").forEach((button) => {
          if (button.dataset.refreshFocus === `map-${game.position}`) button.focus({ preventScroll: true });
        });
      });
      card.append(top);
      if (game === opened) {
        const body = el("div", "map-stat-body");
        try {
          fillMapBody(body, game);
        } catch (error) {
          console.error("Не удалось отрисовать карту", game.position, error);
          body.replaceChildren(el("p", "hint", "Статистика этой карты пока не загрузилась."));
        }
        card.append(body);
      }
      fragment.append(card);
    }
    list.replaceChildren(fragment);
    holder.dataset.selected = String(opened.position);
  };
  draw(current);
  if (focusedKey) {
    list.querySelectorAll("[data-refresh-focus]").forEach((button) => {
      if (button.dataset.refreshFocus === focusedKey) button.focus({ preventScroll: true });
    });
  }
}

const mapFetchIds = new Map();

async function fetchMaps(match) {
  const key = String(match.id);
  const requestId = (mapFetchIds.get(key) || 0) + 1;
  mapFetchIds.set(key, requestId);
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
  if (mapFetchIds.get(key) !== requestId) return null;
  return maps;
}

function playerFace(person) {
  const face = el("span", "face photo portrait");
  if (person.avatar) {
    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.src = person.avatar;
    img.addEventListener("error", () => {
      face.textContent = (person.name || "?").slice(0, 1);
      img.remove();
    });
    face.append(img);
  } else {
    face.textContent = (person.name || "?").slice(0, 1);
  }
  return face;
}

function ladderText(place) {
  return place ? `#${place} в ладдере` : "вне топ-листа";
}

function signatureRow(heroes) {
  const row = el("div", "sig");
  for (const hero of heroes || []) {
    const chip = heroFace(hero.hero_slug, hero.hero);
    chip.title = hero.hero ? `${hero.hero} · ${hero.games} игр` : "";
    row.append(chip);
  }
  return row;
}

function rosterGrid(players, onOpen) {
  const grid = el("div", "roster");
  for (const player of players || []) {
    const card = el("button", "roster-card");
    card.type = "button";
    card.append(playerFace(player), el("b", null, player.name), el("small", "ladder", ladderText(player.ladder)));
    if ((player.heroes || []).length) card.append(signatureRow(player.heroes));
    card.addEventListener("click", () => onOpen(player));
    grid.append(card);
  }
  return grid;
}

function openRosterPlayer(player, teamName) {
  if (!player.account_id) return;
  state.playerKey = String(player.account_id);
  state.playerTeam = teamName || "";
  state.returnTo = null;
  showPage("players");
  renderPlayers();
}

function lineupBlock(side) {
  if (!side) return null;
  const card = el("article", "card lineup-card");
  const title = el("div", "card-title");
  title.append(document.createTextNode(side.name), el("span", null, side.rank ? ` · Valve #${side.rank}` : ""));
  card.append(title);
  if (!(side.players || []).length) {
    card.append(el("p", "hint", "Состав не найден."));
    return card;
  }
  card.append(rosterGrid(side.players, (player) => openRosterPlayer(player, side.name)));
  return card;
}

async function attachLineups(box, match) {
  const [left, right] = match.teams || [];
  if (!left || !right) return;
  try {
    const response = await fetch(`/api/lineups?left=${encodeURIComponent(left.name)}&right=${encodeURIComponent(right.name)}`);
    if (!response.ok) return;
    const body = await response.json();
    if (state.openId !== match.id) return;
    box.replaceChildren();
    const leftCard = lineupBlock(body.left);
    const rightCard = lineupBlock(body.right);
    if (!leftCard && !rightCard) return;
    box.append(el("div", "card-title", "Составы"));
    const wrap = el("div", "lineup-grid");
    if (leftCard) wrap.append(leftCard);
    if (rightCard) wrap.append(rightCard);
    box.append(wrap);
  } catch (error) {
    box.replaceChildren();
  }
}

function openMatch(match) {
  const keep = state.openId === match.id ? sheetBody.querySelector(".map-stats")?.dataset.selected : "";
  state.returnTo = null;
  state.openId = match.id;
  const [left, right] = match.teams;
  const score = centerMark(match);
  sheetBody.replaceChildren();
  const head = el("div", "section-head");
  const titles = el("div");
  titles.append(el("h2", null, match.tournament || `${left.name} — ${right.name}`));
  titles.append(el("p", null, [match.stage, match.scheduled_at ? `${formatTime(match.scheduled_at)} МСК` : "", `серия до ${match.bo}`].filter(Boolean).join(" · ")));
  head.append(titles, el("span", match.status === "running" ? "pill live" : "pill good", match.status === "running" ? "В эфире" : match.status === "finished" ? "Завершён" : "Скоро"));
  const feature = el("article", "card match-feature");
  const teams = el("div", "match-teams");
  const leftSide = el("div", "team");
  leftSide.append(crest(left, ""), el("b", null, left.name));
  const rightSide = el("div", "team");
  rightSide.append(crest(right, ""), el("b", null, right.name));
  const scoreBox = el("div");
  const scoreLine = el("div", "score");
  paintScore(scoreLine, score);
  scoreBox.append(scoreLine, el("div", "muted small", `Серия до ${match.bo}`));
  teams.append(leftSide, scoreBox, rightSide);
  const holder = el("div", "map-stats");
  holder.append(el("p", "hint", "Собираю статистику карт…"));
  feature.append(teams, el("div", "card-title", "Карты"), holder);
  sheetBody.append(head, feature);
  showPage("match");
  state.openId = match.id;
  fetchMaps(match).then((maps) => {
    if (state.openId !== match.id || !maps) return;
    renderMapStats(holder, maps, keep);
  });
}

function findOpenMatch() {
  if (state.openId == null) return null;
  return allCards().find((match) => match.id === state.openId) || null;
}

let loadBusy = false;

async function load({ quiet = false } = {}) {
  if (loadBusy) return;
  loadBusy = true;
  let changed = false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const response = await fetch("/api/matches", { signal: controller.signal });
    clearTimeout(timer);
    const body = await response.json();
    if (body.source === "loading" && state.matches.length) {
      state.source = "loading";
    } else {
      const matches = body.matches || [];
      const live = body.live || [];
      const source = body.source || "error";
      const error = body.error || (response.ok ? null : "Не получилось получить расписание");
      const stamp = JSON.stringify([source, error, matches, live]);
      changed = stamp !== state.dataStamp;
      if (changed) {
        state.matches = matches;
        state.live = live;
        state.source = source;
        state.error = error;
        state.dataStamp = stamp;
      }
    }
    if (body.source === "loading") setTimeout(() => load({ quiet: true }), 1500);
    else state.loaded = true;
  } catch (error) {
    if (!quiet) {
      changed = true;
      state.dataStamp = "";
      state.matches = [];
      state.live = [];
      state.error = "Сервер не ответил.";
      state.loaded = true;
    }
  } finally {
    loadBusy = false;
  }
  const matchOpen = sheetEl.classList.contains("active");
  if (changed) {
    paintLiveData();
    if (state.page === "tournaments" && !state.serieId && (!quiet || !document.querySelector(".tour-card"))) renderTournaments();
    if (state.page === "insights" && (!quiet || !document.querySelector("#insights-body .tile"))) renderInsights();
  }
  if (matchOpen && state.page === "match") {
    scheduleEl.classList.remove("active");
    sheetEl.classList.add("active");
    const opened = findOpenMatch();
    const score = sheetBody.querySelector(".score");
    if (opened && score) {
      const pair = centerMark(opened);
      const nextScore = pair ? `${pair[0]} : ${pair[1]}` : "";
      if (score.textContent.trim() !== nextScore) {
        score.replaceChildren();
        if (pair) score.append(el("span", null, String(pair[0])), document.createTextNode(` : ${pair[1]}`));
      }
    }
    const holder = sheetBody.querySelector(".map-stats");
    if (opened && holder && opened.status === "running") {
      const maps = await fetchMaps(opened);
      if (state.openId === opened.id && maps) renderMapStats(holder, maps, holder.dataset.selected || "");
    }
  }
}

function teamKeyOf(team) {
  if (!team?.name || team.name === "TBD") return "";
  return team.id != null ? `id:${team.id}` : `name:${String(team.name).toLowerCase()}`;
}

function teamGroups() {
  const groups = new Map();
  for (const match of allCards()) {
    for (const team of match.teams || []) {
      const key = teamKeyOf(team);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, { team, matches: [] });
      const group = groups.get(key);
      if (!group.matches.some((item) => item.id === match.id)) group.matches.push(match);
    }
  }
  return [...groups.entries()].sort((a, b) => a[1].team.name.localeCompare(b[1].team.name, "ru"));
}

function seriesResult(team, match) {
  if (match.status !== "finished") return "";
  const mine = (match.teams || []).find((item) => teamKeyOf(item) === teamKeyOf(team));
  const other = (match.teams || []).find((item) => item !== mine);
  if (!mine || !other) return "";
  if ((mine.score ?? 0) > (other.score ?? 0)) return "win";
  if ((mine.score ?? 0) < (other.score ?? 0)) return "loss";
  return "";
}

function formatUnix(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return "";
  return new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, day: "2-digit", month: "2-digit" }).format(new Date(value * 1000));
}

function flag(code) {
  if (!code || code.length !== 2) return "";
  const points = [...code.toUpperCase()].map((char) => 127397 + char.charCodeAt(0));
  return String.fromCodePoint(...points);
}

function formStrip(points) {
  if (!points || !points.length) return null;
  const wrap = el("div", "form-wrap");
  const row = el("div", "form-strip");
  for (const win of points) row.append(el("span", win ? "form-cell win" : "form-cell loss", win ? "В" : "П"));
  wrap.append(row, el("p", "hint", "Каждая клетка — одна карта. Слева старые, справа новые. В — победа, П — поражение."));
  return wrap;
}

function formChart(points) {
  if (!points || points.length < 2) return null;
  const width = 620;
  const height = 160;
  let score = 0;
  const values = points.map((win) => {
    score += win ? 1 : -1;
    return score;
  });
  const min = Math.min(...values);
  const max = Math.max(...values, min + 1);
  const step = width / (values.length - 1);
  const coords = values.map((value, index) => {
    const x = index * step;
    const y = height - 16 - ((value - min) / (max - min)) * (height - 32);
    return `${x.toFixed(0)} ${y.toFixed(0)}`;
  });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "chart");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("preserveAspectRatio", "none");
  const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
  line.setAttribute("d", `M${coords.join(" L")}`);
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", getComputedStyle(document.documentElement).getPropertyValue("--chart-accent").trim());
  line.setAttribute("stroke-width", "3");
  const fill = document.createElementNS("http://www.w3.org/2000/svg", "path");
  fill.setAttribute("d", `M${coords.join(" L")} L${width} ${height} L0 ${height}Z`);
  fill.setAttribute("fill", getComputedStyle(document.documentElement).getPropertyValue("--chart-accent").trim());
  fill.setAttribute("opacity", "0.08");
  svg.append(fill, line);
  return svg;
}

function heroFace(slug, label) {
  const face = el("span", "face photo");
  if (slug) {
    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.src = `https://cdn.cloudflare.steamstatic.com/apps/dota2/images/dota_react/heroes/${slug}.png`;
    img.addEventListener("error", () => img.remove());
    face.append(img);
  } else {
    face.textContent = (label || "?").slice(0, 1);
  }
  return face;
}

async function renderValveTeams() {
  const root = document.querySelector("#teams-body");
  if (state.teamKey) {
    root.replaceChildren(el("p", "hint", "Открываю команду…"));
    const key = state.teamKey;
    let page = null;
    try {
      const response = await fetch(`/api/rankings/teams/${encodeURIComponent(key)}`);
      if (response.ok) page = await response.json();
    } catch (error) {
      page = null;
    }
    if (state.page !== "teams" || state.teamKey !== key) return;
    if (!page || !page.team) {
      root.replaceChildren(el("p", "hint", "Не получилось открыть команду."));
      return;
    }
    renderValveTeam(root, page);
    return;
  }
  root.replaceChildren(el("p", "hint", "Собираю рейтинг Valve…"));
  let teams = [];
  try {
    const response = await fetch("/api/rankings/teams");
    if (response.ok) teams = (await response.json()).teams || [];
  } catch (error) {
    teams = [];
  }
  if (state.page !== "teams" || state.teamKey) return;
  root.replaceChildren();
  const head = el("div", "section-head");
  const titles = el("div");
  titles.append(el("h2", null, "Команды"));
  titles.append(el("p", null, "Рейтинг Valve"));
  head.append(titles);
  const card = el("article", "card");
  if (!teams.length) card.append(el("p", "hint", "Рейтинг сейчас не загрузился."));
  for (const team of teams) {
    const row = el("button", "rank-row");
    row.type = "button";
    const name = el("span", "rank-name");
    name.append(el("b", null, team.name));
    if (team.tag) name.append(el("small", null, team.tag));
    row.append(el("span", "rank", String(team.rank)), crest({ name: team.name, acronym: team.tag, logo: team.logo }, "xs"), name);
    row.append(el("b", null, String(team.rating)));
    row.addEventListener("click", () => {
      state.teamKey = String(team.id);
      renderTeams();
    });
    card.append(row);
  }
  for (const node of [head, card]) node.classList.add("rise-in");
  root.append(head, card);
}

function renderValveTeam(root, page) {
  const team = page.team;
  root.replaceChildren();
  const head = el("div", "section-head");
  const titles = el("div");
  titles.append(el("h2", null, "Профиль команды"));
  titles.append(el("p", null, "Рейтинг, состав и последние матчи"));
  head.append(titles, el("span", "pill good", "АКТИВНА"));
  const back = el("button", "button", "← Рейтинг");
  back.type = "button";
  back.style.marginBottom = "12px";
  back.addEventListener("click", () => {
    state.teamKey = null;
    renderTeams();
  });
  const banner = el("div", "team-banner");
  const info = el("div");
  info.append(el("h2", null, team.name));
  info.append(el("p", null, [team.tag, `место #${team.rank}`].filter(Boolean).join(" · ")));
  banner.append(crest({ name: team.name, acronym: team.tag, logo: team.logo }, ""), info);
  const tiles = el("div", "stats-tiles");
  tiles.style.margin = "12px 0";
  for (const [label, value, note] of [
    ["Винрейт", `${page.winrate}%`, "за 15 карт"],
    ["Рейтинг Valve", `#${team.rank}`, String(team.rating)],
    ["Победы", String(team.wins), ""],
    ["Поражения", String(team.losses), ""],
  ]) {
    const tile = el("div", "tile");
    tile.append(el("span", null, label), el("strong", null, value));
    if (note) tile.append(el("em", null, note));
    tiles.append(tile);
  }
  const roster = el("article", "card");
  roster.append(el("div", "card-title", "Состав"));
  if (!(page.roster || []).length) roster.append(el("p", "hint", "Текущий состав не указан."));
  else roster.append(rosterGrid(page.roster, (player) => openRosterPlayer(player, team.name)));
  const formCard = el("article", "card");
  formCard.append(el("div", "card-title", "Последние карты"));
  const strip = formStrip(page.form || []);
  if (strip) formCard.append(strip);
  else formCard.append(el("p", "hint", "Свежих карт пока нет."));
  const matches = el("article", "card");
  matches.append(el("div", "card-title", "История карт"));
  matches.append(el("p", "hint", "Это отдельные карты, не счёт серии. Нажми строку, чтобы открыть статистику."));
  const list = el("div", "hist");
  for (const match of page.matches || []) {
    const row = el("button", "hist-row");
    row.type = "button";
    const league = el("span", "hist-league");
    if (match.league_logo) {
      const img = document.createElement("img");
      img.alt = match.league || "";
      img.title = match.league || "";
      img.loading = "lazy";
      img.decoding = "async";
      img.src = match.league_logo;
      img.addEventListener("load", () => watchInk(img));
      league.append(img);
      if (img.complete && img.naturalWidth) watchInk(img);
    } else {
      league.title = match.league || "";
      league.append(crest({ name: match.league || "?", acronym: (match.league || "?").slice(0, 2) }, "xs"));
    }
    const opp = el("span", "hist-opp");
    opp.append(
      crest({ name: match.opponent, acronym: match.opponent_tag, logo: match.opponent_logo }, "xs"),
      el("b", null, match.opponent || "—"),
    );
    row.append(
      league,
      opp,
      el("b", "hist-score", match.score || "—"),
      el("span", "hist-time", formatLength(match.duration) || "—"),
      el("span", match.result === "win" ? "win" : "loss", match.result === "win" ? "Победа" : "Поражение"),
      el("span", "hist-date", formatUnix(match.start)),
    );
    row.addEventListener("click", () => openReplay(match, team.name));
    list.append(row);
  }
  matches.append(list);
  const stack = el("div", "stack");
  stack.append(roster, formCard, matches);
  for (const node of [head, banner, tiles, stack]) node.classList.add("rise-in");
  root.append(head, back, banner, tiles, stack);
}

function openReplay(row, teamName) {
  if (!row?.match_id) return;
  state.returnTo = state.page;
  state.openId = `replay-${row.match_id}`;
  sheetBody.replaceChildren(el("p", "hint", "Открываю карту…"));
  showPage("match");
  const token = state.openId;
  fetch(`/api/replays/${encodeURIComponent(row.match_id)}`)
    .then((response) => (response.ok ? response.json() : null))
    .then((page) => {
      if (state.openId !== token) return;
      if (!page) {
        sheetBody.replaceChildren(el("p", "hint", "Статистика этой карты не загрузилась."));
        return;
      }
      sheetBody.replaceChildren();
      const head = el("div", "section-head");
      const titles = el("div");
      titles.append(el("h2", null, `${page.radiant} — ${page.dire}`));
      titles.append(el("p", null, [page.league, formatUnix(page.start)].filter(Boolean).join(" · ")));
      head.append(titles, el("span", "pill good", "КАРТА"));
      const holder = el("div", "map-stats");
      sheetBody.append(head, holder);
      renderMapStats(holder, page.maps, "1");
    })
    .catch(() => {
      if (state.openId === token) sheetBody.replaceChildren(el("p", "hint", "Статистика этой карты не загрузилась."));
    });
  void teamName;
}

async function renderValvePlayers() {
  const root = document.querySelector("#players-body");
  if (state.playerKey) {
    root.replaceChildren(el("p", "hint", "Открываю игрока…"));
    const key = state.playerKey;
    let page = null;
    try {
      const response = await fetch(`/api/rankings/players/${encodeURIComponent(key)}`);
      if (response.ok) page = await response.json();
    } catch (error) {
      page = null;
    }
    if (state.page !== "players" || state.playerKey !== key) return;
    if (!page || !page.name) {
      root.replaceChildren(el("p", "hint", "Не получилось открыть игрока."));
      return;
    }
    if (!page.team && state.playerTeam) page.team = state.playerTeam;
    renderValvePlayer(root, page);
    return;
  }
  root.replaceChildren(el("p", "hint", "Собираю ладдер Dota…"));
  let players = [];
  const division = state.division;
  try {
    const response = await fetch(`/api/rankings/ladder?division=${encodeURIComponent(division)}`);
    if (response.ok) players = (await response.json()).players || [];
  } catch (error) {
    players = [];
  }
  if (state.page !== "players" || state.playerKey || state.division !== division) return;
  root.replaceChildren();
  const head = el("div", "section-head");
  const titles = el("div");
  titles.append(el("h2", null, "Игроки"));
  titles.append(el("p", null, "Ладдер Valve. У про-игрока открывается страница."));
  head.append(titles);
  const regions = el("div", "region-row");
  for (const [key, label] of [["europe", "Европа"], ["americas", "Америка"], ["se_asia", "ЮВА"], ["china", "Китай"]]) {
    const button = el("button", state.division === key ? "active" : "", label);
    button.type = "button";
    button.setAttribute("aria-pressed", state.division === key ? "true" : "false");
    button.addEventListener("click", () => {
      state.division = key;
      state.ladderLimit = 100;
      renderPlayers();
    });
    regions.append(button);
  }
  const card = el("article", "card");
  const shown = players.slice(0, state.ladderLimit);
  if (!shown.length) card.append(el("p", "hint", "Ладдер сейчас не загрузился."));
  for (const player of shown) {
    const row = el(player.account_id ? "button" : "div", "mini-player player-pick");
    if (player.account_id) row.type = "button";
    else row.classList.add("locked");
    const text = el("div");
    const teamBits = [player.team_tag, player.team].filter(Boolean).join(" · ");
    text.append(el("b", null, player.name), el("small", null, teamBits || (player.account_id ? "Про-игрок" : "Нет страницы")));
    const right = el("div", "right");
    right.append(el("b", null, `#${player.rank}`));
    row.append(crest({ name: player.team || player.name, acronym: player.team_tag, logo: player.logo }, "xs"), text, right);
    if (player.account_id) {
      row.addEventListener("click", () => {
        state.playerKey = String(player.account_id);
        state.playerTeam = player.team || "";
        renderPlayers();
      });
    }
    card.append(row);
  }
  if (players.length > shown.length) {
    const more = el("button", "button", "Показать топ 300");
    more.type = "button";
    more.addEventListener("click", () => {
      state.ladderLimit = 300;
      renderPlayers();
    });
    card.append(more);
  }
  for (const node of [head, regions, card]) node.classList.add("rise-in");
  root.append(head, regions, card);
}

function renderValvePlayer(root, page) {
  root.replaceChildren();
  const head = el("div", "section-head");
  const titles = el("div");
  titles.append(el("h2", null, "Профиль игрока"));
  titles.append(el("p", null, "Статистика и последние матчи"));
  head.append(titles, el("span", "pill good", "АКТИВНЫЙ ИГРОК"));
  const back = el("button", "button", "← Все игроки");
  back.type = "button";
  back.style.marginBottom = "12px";
  back.addEventListener("click", () => {
    state.playerKey = null;
    renderPlayers();
  });
  const banner = el("div", "team-banner");
  const photo = el("span", "face photo portrait");
  if (page.avatar) {
    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.src = page.avatar;
    img.addEventListener("error", () => {
      photo.textContent = (page.name || "?").slice(0, 1);
      img.remove();
    });
    photo.append(img);
  } else {
    photo.textContent = (page.name || "?").slice(0, 1);
  }
  const info = el("div");
  info.append(el("div", "eyebrow", [page.team, flag(page.country)].filter(Boolean).join(" · ") || "Игрок"));
  info.append(el("h2", null, `${page.name} ${flag(page.country)}`.trim()));
  banner.append(photo, info);
  const tiles = el("div", "player-tiles");
  const place = page.leaderboard ? `#${page.leaderboard}` : page.rank ? `команда #${page.rank}` : "—";
  for (const [label, value, note] of [
    ["Винрейт", `${page.winrate}%`, "за 15 карт"],
    ["Рейтинг", place, ""],
    ["KDA", page.kda, ""],
    ["GPM", String(page.gpm || "—"), ""],
  ]) {
    const tile = el("div", "tile");
    tile.append(el("span", null, label), el("strong", null, value));
    if (note) tile.append(el("em", null, note));
    tiles.append(tile);
  }
  const formCard = el("article", "card");
  formCard.append(el("div", "card-title", "Последние карты"));
  const strip = formStrip(page.form || []);
  if (strip) formCard.append(strip);
  const history = el("article", "card");
  history.append(el("div", "card-title", "История матчей"));
  const table = document.createElement("table");
  const headRow = document.createElement("tr");
  for (const label of ["Герой", "K / D / A", "Результат", "Дата"]) headRow.append(el("th", null, label));
  const thead = document.createElement("thead");
  thead.append(headRow);
  const tbody = document.createElement("tbody");
  for (const match of page.matches || []) {
    const tr = document.createElement("tr");
    tr.append(el("td", null, match.hero || "—"));
    tr.append(el("td", null, `${match.kills} / ${match.deaths} / ${match.assists}`));
    tr.append(el("td", match.result === "win" ? "win" : "loss", match.result === "win" ? "Победа" : "Поражение"));
    tr.append(el("td", null, formatUnix(match.start)));
    tbody.append(tr);
  }
  table.append(thead, tbody);
  const wrap = el("div", "table-wrap");
  wrap.append(table);
  history.append(wrap);
  const heroes = el("article", "card");
  heroes.append(el("div", "card-title", "Любимые герои"));
  for (const hero of page.heroes || []) {
    const row = el("div", "mini-player");
    const text = el("div");
    text.append(el("b", null, hero.hero || "Герой"), el("small", null, `${hero.games} матчей`));
    const right = el("div", "right");
    right.append(el("b", hero.winrate >= 50 ? "win" : "", `${hero.winrate}%`));
    row.append(heroFace(hero.hero_slug, hero.hero), text, right);
    heroes.append(row);
  }
  const gridMain = el("div", "grid-main");
  const stack = el("div", "stack");
  stack.append(formCard, history);
  const side = el("aside", "stack");
  side.append(heroes);
  gridMain.append(stack, side);
  for (const node of [head, banner, tiles, gridMain]) node.classList.add("rise-in");
  root.append(head, back, banner, tiles, gridMain);
}

function renderTeams() {
  void renderValveTeams();
}

function renderTeamsLegacy() {
  const root = document.querySelector("#teams-body");
  root.replaceChildren();
  const groups = teamGroups();
  const picked = state.teamKey ? groups.find(([key]) => key === state.teamKey) : null;
  if (picked) {
    renderTeamDetail(root, picked[1]);
    return;
  }
  const head = el("div", "section-head");
  const titles = el("div");
  titles.append(el("h2", null, "Команды"));
  titles.append(el("p", null, "Команды из текущего расписания"));
  head.append(titles);
  const grid = el("div", "team-grid");
  for (const [key, group] of groups) {
    const card = el("button", "roster-card");
    card.type = "button";
    card.append(crest(group.team, "sm"), el("b", null, group.team.name), el("small", null, `${group.matches.length} матч.`));
    card.addEventListener("click", () => {
      state.teamKey = key;
      renderTeams();
    });
    grid.append(card);
  }
  root.append(head, grid);
  if (!groups.length) root.append(el("p", "hint", "Команды появятся вместе с расписанием."));
}

function renderTeamDetail(root, group) {
  const team = group.team;
  const finished = group.matches.filter((match) => match.status === "finished");
  const wins = finished.filter((match) => seriesResult(team, match) === "win").length;
  const losses = finished.filter((match) => seriesResult(team, match) === "loss").length;
  const head = el("div", "section-head");
  const titles = el("div");
  titles.append(el("h2", null, "Профиль команды"));
  titles.append(el("p", null, "Матчи из текущей ленты"));
  head.append(titles);
  const back = el("button", "button", "← Все команды");
  back.type = "button";
  back.style.marginBottom = "12px";
  back.addEventListener("click", () => {
    state.teamKey = null;
    renderTeams();
  });
  const banner = el("div", "team-banner");
  const info = el("div");
  info.append(el("div", "eyebrow", "Команда"));
  info.append(el("h2", null, team.name));
  if (team.acronym) info.append(el("p", null, team.acronym));
  banner.append(crest(team, ""), info);
  const tiles = el("div", "stats-tiles");
  tiles.style.margin = "12px 0";
  for (const [label, value] of [["Матчей", group.matches.length], ["Побед", wins], ["Поражений", losses]]) {
    const tile = el("div", "tile");
    tile.append(el("span", null, label), el("strong", null, String(value)));
    tiles.append(tile);
  }
  const card = el("article", "card");
  card.append(el("div", "card-title", "Матчи"));
  const table = document.createElement("table");
  const headRow = document.createElement("tr");
  for (const label of ["Соперник", "Счёт", "Результат", "Время"]) headRow.append(el("th", null, label));
  const thead = document.createElement("thead");
  thead.append(headRow);
  const tbody = document.createElement("tbody");
  const rows = [...group.matches].sort((a, b) => new Date(b.scheduled_at || 0) - new Date(a.scheduled_at || 0));
  for (const match of rows) {
    const mine = (match.teams || []).find((item) => teamKeyOf(item) === teamKeyOf(team));
    const foe = (match.teams || []).find((item) => item !== mine) || { name: "—" };
    const outcome = seriesResult(team, match);
    const tr = document.createElement("tr");
    const word = outcome === "win" ? "Победа" : outcome === "loss" ? "Поражение" : match.status === "running" ? "В эфире" : "Скоро";
    const open = el("button", "table-open", foe.name || "Матч");
    open.type = "button";
    open.setAttribute("aria-label", `${foe.name || "Соперник"}, открыть матч`);
    open.addEventListener("click", () => openMatch(match));
    const foeCell = document.createElement("td");
    foeCell.append(open);
    tr.append(foeCell);
    tr.append(el("td", null, match.status === "not_started" || match.status === "postponed" ? "– : –" : `${mine?.score ?? 0} : ${foe.score ?? 0}`));
    tr.append(el("td", outcome === "win" ? "win" : outcome === "loss" ? "loss" : "", word));
    tr.append(el("td", null, formatTime(match.scheduled_at)));
    tbody.append(tr);
  }
  table.append(thead, tbody);
  const wrap = el("div", "table-wrap");
  wrap.append(table);
  card.append(wrap);
  root.append(head, back, banner, tiles, card);
}

function openPlayer(player, teamName) {
  rememberPlayer(player, teamName || player.team || "");
  state.playerKey = `${player.name.toLowerCase()}|${(teamName || player.team || "").toLowerCase()}`;
  showPage("players");
  renderPlayersLegacy();
}

function renderPlayers() {
  void renderValvePlayers();
}

function renderPlayersLegacy() {
  const root = document.querySelector("#players-body");
  root.replaceChildren();
  if (state.playerKey && state.people.has(state.playerKey)) {
    renderPlayerDetail(root, state.people.get(state.playerKey));
    return;
  }
  state.playerKey = null;
  const head = el("div", "section-head");
  const titles = el("div");
  titles.append(el("h2", null, "Игроки"));
  titles.append(el("p", null, "Игроки с карт, где уже есть статистика"));
  head.append(titles);
  const card = el("article", "card");
  const people = [...state.people.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name, "ru"));
  if (!people.length) {
    card.append(el("p", "hint", state.peopleLoading ? "Собираю игроков с последних карт…" : "Пока нет игроков со статистикой."));
  }
  for (const [key, person] of people) {
    const row = el("button", "mini-player player-pick");
    row.type = "button";
    const text = el("div");
    text.append(el("b", null, person.name));
    text.append(el("small", null, [person.team, person.hero].filter(Boolean).join(" · ")));
    const right = el("div", "right");
    right.append(el("b", null, `${person.kills ?? 0}/${person.deaths ?? 0}/${person.assists ?? 0}`));
    row.append(heroPhoto(person), text, right);
    row.addEventListener("click", () => {
      state.playerKey = key;
      renderPlayers();
    });
    card.append(row);
  }
  root.append(head, card);
}

function renderPlayerDetail(root, person) {
  const head = el("div", "section-head");
  const titles = el("div");
  titles.append(el("h2", null, "Профиль игрока"));
  titles.append(el("p", null, "Цифры с последней карты в статистике"));
  head.append(titles);
  const back = el("button", "button", "← Все игроки");
  back.type = "button";
  back.style.marginBottom = "12px";
  back.addEventListener("click", () => {
    state.playerKey = null;
    renderPlayers();
  });
  const banner = el("div", "team-banner");
  const info = el("div");
  info.append(el("div", "eyebrow", [person.team, person.hero].filter(Boolean).join(" · ") || "Игрок"));
  info.append(el("h2", null, person.name));
  if (person.tournament) info.append(el("p", null, person.tournament));
  banner.append(heroPhoto(person, true), info);
  const tiles = el("div", "stats-tiles");
  tiles.style.marginTop = "12px";
  const kda = `${person.kills ?? 0}/${person.deaths ?? 0}/${person.assists ?? 0}`;
  for (const [label, value] of [
    ["KDA", kda],
    ["GPM", person.gpm ?? "—"],
    ["Золото", gold(person.net_worth) || "—"],
    ["Крипы", creepStat(person) || "—"],
  ]) {
    const tile = el("div", "tile");
    tile.append(el("span", null, label), el("strong", null, String(value)));
    tiles.append(tile);
  }
  root.append(head, back, banner, tiles);
  if (person.matchId != null) {
    const jump = el("button", "button", "Открыть матч");
    jump.type = "button";
    jump.style.marginTop = "12px";
    jump.addEventListener("click", () => {
      const match = allCards().find((item) => item.id === person.matchId);
      if (match) openMatch(match);
    });
    root.append(jump);
  }
}

async function ensurePlayers() {
  if (state.peopleReady || state.peopleLoading) return;
  state.peopleLoading = true;
  const finished = allCards()
    .filter((match) => match.status === "finished")
    .sort((a, b) => new Date(b.scheduled_at || 0) - new Date(a.scheduled_at || 0))
    .slice(0, 4);
  for (const match of finished) {
    const maps = await fetchMaps(match);
    if (!maps) continue;
    for (const game of maps) {
      if (!game.live) continue;
      for (const side of [game.live.radiant, game.live.dire]) {
        for (const player of side?.players || []) rememberPlayer(player, side?.name || "", match);
      }
    }
    if (state.page === "players" && !state.playerKey) renderPlayers();
  }
  state.peopleLoading = false;
  state.peopleReady = true;
  if (state.page === "players" && !state.playerKey) renderPlayers();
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
document.querySelector("#jumpToday").addEventListener("click", () => {
  state.day = todayKey();
  state.liveOnly = false;
  state.cal = new Date();
  state.scrolledDay = "";
  paint();
});
document.querySelector("#datePrev").addEventListener("click", () => {
  chipsEl.scrollBy({ left: -160, behavior: "smooth" });
});
document.querySelector("#dateNext").addEventListener("click", () => {
  chipsEl.scrollBy({ left: 160, behavior: "smooth" });
});
function tournamentGroups() {
  const groups = new Map();
  for (const match of allCards()) {
    if (!match.serie_id) continue;
    const key = String(match.serie_id);
    if (!groups.has(key)) {
      groups.set(key, {
        id: match.serie_id,
        name: match.tournament || "Турнир",
        logo: { logo_dark: match.league_logo_dark || "", logo_light: match.league_logo_light || "", logo: match.league_logo || "" },
        rows: [],
      });
    }
    const group = groups.get(key);
    group.rows.push(match);
    if (!group.logo?.logo && match.league_logo) group.logo = { logo_dark: match.league_logo_dark || "", logo_light: match.league_logo_light || "", logo: match.league_logo };
  }
  const rank = (rows) => (rows.some((match) => match.status === "running") ? 0 : rows.some((match) => match.status !== "finished") ? 1 : 2);
  return [...groups.values()].sort((a, b) => rank(a.rows) - rank(b.rows) || b.rows.length - a.rows.length);
}

function operatorMark(name, logo, large) {
  const mark = el("span", `op-logo${large ? " large" : ""}`);
  const letters = markLetters(name);
  logo = typeof logo === "object" && logo ? (logo.logo_dark || logo.logo_light || logo.logo || "") : logo;
  if (!logo) {
    mark.textContent = letters;
    return mark;
  }
  const img = document.createElement("img");
  img.alt = "";
  img.loading = "lazy";
  img.decoding = "async";
  img.src = logo;
  img.addEventListener("error", () => {
    img.remove();
    mark.textContent = letters;
  });
  img.addEventListener("load", () => { fitLogo(img, mark); watchInk(img); });
  mark.append(img);
  if (img.complete && img.naturalWidth) { fitLogo(img, mark); watchInk(img); }
  return mark;
}

function markLetters(name) {
  const parts = String(name || "").split(/[^A-Za-z0-9А-Яа-яЁё]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return (parts[0] || "?").slice(0, 2).toUpperCase();
}

function renderTournaments() {
  state.serieId = null;
  const root = document.querySelector("#tournaments-body");
  root.replaceChildren();
  const head = el("div", "section-head");
  const titles = el("div");
  titles.append(el("h2", null, "Турниры"));
  titles.append(el("p", null, "События из текущей ленты"));
  const jump = el("button", "button", "Сводка");
  jump.type = "button";
  jump.addEventListener("click", () => {
    showPage("insights");
    renderInsights();
  });
  head.append(titles, jump);
  const list = el("div", "tour-list");
  const groups = tournamentGroups();
  if (!groups.length) list.append(el("p", "hint", "Турниры появятся вместе с расписанием."));
  for (const group of groups) {
    const live = group.rows.filter((match) => match.status === "running").length;
    const soon = group.rows.filter((match) => match.status !== "running" && match.status !== "finished").length;
    const done = group.rows.filter((match) => match.status === "finished").length;
    const card = el("button", "tour-card");
    card.type = "button";
    const copy = el("span", "tour-copy");
    copy.append(el("b", null, group.name));
    copy.append(el("span", null, [`матчей ${group.rows.length}`, live ? `лайв ${live}` : "", soon ? `скоро ${soon}` : "", done ? `итог ${done}` : ""].filter(Boolean).join(" · ")));
    const tier = tierMark(group.rows);
    copy.append(el("em", tier.tier === "1" ? "" : "tier-soft", tier.text));
    card.append(operatorMark(group.name, group.logo), copy);
    card.addEventListener("click", () => renderSerie(group.id));
    list.append(card);
  }
  for (const node of [head, list]) node.classList.add("rise-in");
  root.append(head, list);
}

function tierMark(rows) {
  if (rows.some((match) => match.tier === "1")) return { text: "Тир 1", tier: "1" };
  const title = String(rows[0]?.tournament || "").toLowerCase();
  if (title.includes("qualif")) return { text: "Квалификация", tier: "q" };
  return { text: "Тир 2", tier: "2" };
}

function stageLabel(name) {
  const text = String(name || "Этап");
  const low = text.toLowerCase();
  if (low === "group stage") return "Групповой этап";
  if (low === "playoffs" || low === "playoff") return "Плей-офф";
  const group = low.match(/^group\s+([a-z0-9]+)$/);
  if (group) return `Группа ${group[1].toUpperCase()}`;
  return text;
}

function roundLabel(name) {
  return String(name || "Матч")
    .replace(/Upper Bracket/gi, "Верхняя сетка")
    .replace(/Lower Bracket/gi, "Нижняя сетка")
    .replace(/Grand Final/gi, "Гранд-финал")
    .replace(/Quarterfinal/gi, "четвертьфинал")
    .replace(/Semifinal/gi, "полуфинал")
    .replace(/\bFinal\b/gi, "финал")
    .replace(/\bRound\b/gi, "раунд")
    .replace(/Decider Match/gi, "решающий матч")
    .replace(/Winners Match/gi, "матч победителей")
    .replace(/Elimination Match/gi, "матч на вылет");
}

function roundKey(name) {
  return String(name || "Матч").replace(/\s+match\s+\d+$/i, "").replace(/\s+\d+$/, "").trim();
}

function roundRank(name) {
  const text = name.toLowerCase();
  if (text.includes("grand")) return 100;
  if (text.includes("decider") || text.includes("third")) return 90;
  const side = text.includes("lower") ? 40 : text.includes("upper") ? 0 : 70;
  let step = 20;
  if ((text.includes("round") && !text.includes("final")) || text.includes("round of")) step = 0;
  else if (text.includes("quarter")) step = 8;
  else if (text.includes("semi")) step = 16;
  else if (text.includes("final")) step = 24;
  return side + step;
}

function bracketMatch(match, byId) {
  const [left, right] = match.teams || [];
  const card = el("div", "bmatch");
  card.append(teamLine(left, right, match.status), teamLine(right, left, match.status));
  if (match.bo) card.append(el("small", "bo-mini", `BO${match.bo}`));
  const known = allCards().find((item) => String(item.id) === String(match.id));
  if (known) {
    card.classList.add("link");
    card.addEventListener("click", () => {
      openMatch(known);
      state.returnTo = "tournaments";
    });
  }
  return card;
}

function teamLine(team, other, status) {
  const row = el("div", "bteam");
  const side = team || { name: "TBD", acronym: "TBD", score: null };
  row.append(crest(side, "sm"), el("span", null, side.acronym || side.name || "TBD"));
  const value = side.score == null ? "–" : String(side.score);
  row.append(el("b", null, value));
  if (status === "finished" && side.score != null && other?.score != null && side.score !== other.score) {
    row.classList.add(side.score > other.score ? "win" : "lose");
  }
  return row;
}

function renderSerie(id) {
  state.serieId = id;
  const root = document.querySelector("#tournaments-body");
  const cached = state.series[id];
  if (cached) {
    drawSerie(root, cached);
    return;
  }
  root.replaceChildren(el("p", "hint", "Собираю группы и сетку…"));
  fetch(`/api/series/${id}`)
    .then((response) => (response.ok ? response.json() : null))
    .then((body) => {
      if (String(state.serieId) !== String(id)) return;
      if (!body || !body.stages) {
        root.replaceChildren(el("p", "hint", "Страница турнира не загрузилась."));
        return;
      }
      state.series[id] = body;
      drawSerie(root, body);
    })
    .catch(() => {
      if (String(state.serieId) === String(id)) root.replaceChildren(el("p", "hint", "Страница турнира не загрузилась."));
    });
}

function drawSerie(root, page) {
  root.replaceChildren();
  const back = el("button", "button", "← Все турниры");
  back.type = "button";
  back.addEventListener("click", () => renderTournaments());
  const head = el("div", "serie-head");
  const info = el("div");
  const tier = tierMark(allCards().filter((match) => String(match.serie_id) === String(page.id)));
  info.append(el("h2", null, page.name || "Турнир"));
  info.append(el("p", null, `${tier.text} · группы и сетка по данным турнира`));
  head.append(operatorMark(page.name, page, true), info);
  const stack = el("div", "stack");
  if (!page.stages?.length) stack.append(el("p", "hint", "Этапы этого турнира ещё не опубликованы."));
  for (const stage of page.stages || []) {
    const block = el("section", "stage");
    block.append(el("h3", "stage-title", stageLabel(stage.name || "Этап")));
    if (stage.kind === "group" && stage.table?.length) block.append(groupTable(stage.table));
    else if (stage.kind === "group") {
      const rows = stage.table?.length ? stage.table : groupStandings(stage.matches || []);
      if (rows.length) block.append(groupTable(rows));
      else block.append(el("p", "hint", "Таблица группы появится после первых результатов."));
    }
    else if (stage.kind !== "bracket") {
      const groups = deriveGroupTables(page, stage);
      for (const group of groups) {
        const groupBlock = el("section", "derived-group");
        groupBlock.append(el("h4", null, group.name), groupTable(group.rows));
        block.append(groupBlock);
      }
      if (!groups.length && stage.matches?.length) {
        const list = el("div", "match-list");
        for (const match of stage.matches) list.append(bracketMatch(match));
        block.append(list);
      }
    }
    else if (stage.kind === "bracket" && stage.matches?.length) block.append(bracketGrid(stage.matches));
    else if (stage.matches?.length) {
      const list = el("div", "match-list");
      for (const match of stage.matches) list.append(bracketMatch(match));
      block.append(list);
    } else block.append(el("p", "hint", "Для этого этапа таблицы и сетки пока нет."));
    stack.append(block);
  }
  for (const node of [back, head, stack]) node.classList.add("rise-in");
  root.append(back, head, stack);
}

function groupStandings(matches) {
  const teams = new Map();
  const ensure = (team) => {
    const key = String(team.id || team.name || team.acronym || "");
    if (!teams.has(key)) teams.set(key, {
      rank: 0, wins: 0, losses: 0, map_wins: 0, map_losses: 0,
      name: team.name || team.acronym || "TBD", acronym: team.acronym || "",
      logo: team.logo_dark || team.logo_light || team.logo || "",
    });
    return teams.get(key);
  };
  for (const match of matches) {
    const [left, right] = match.teams || [];
    if (!left?.name || !right?.name) continue;
    const a = ensure(left); const b = ensure(right);
    if (match.status !== "finished" || left.score == null || right.score == null || left.score === right.score) continue;
    a.map_wins += Number(left.score); a.map_losses += Number(right.score);
    b.map_wins += Number(right.score); b.map_losses += Number(left.score);
    if (left.score > right.score) { a.wins += 1; b.losses += 1; }
    else { b.wins += 1; a.losses += 1; }
  }
  const rows = [...teams.values()].sort((a, b) => b.wins - a.wins || (b.map_wins - b.map_losses) - (a.map_wins - a.map_losses) || a.name.localeCompare(b.name));
  rows.forEach((row, index) => { row.rank = index + 1; });
  return rows;
}

function deriveGroupTables(page, stage) {
  const stageName = String(stage.name || "");
  const groupToken = (value) => String(value || "").match(/(?:group|группа)\s*([a-zа-я0-9]+)/i)?.[1]?.toLowerCase() || "";
  const expectedGroup = groupToken(stageName);
  if (!expectedGroup) return [];
  const matches = allCards().filter((match) => {
    if (String(match.serie_id) !== String(page.id)) return false;
    const currentGroup = groupToken(match.stage || "");
    return currentGroup === expectedGroup;
  });
  if (!matches.length) return [];
  const teams = new Map();
  const ensure = (team) => {
    const key = String(team.id || team.name || team.acronym || "");
    if (!teams.has(key)) teams.set(key, {
      rank: 0, wins: 0, losses: 0, map_wins: 0, map_losses: 0,
      name: team.name || team.acronym || "TBD", acronym: team.acronym || "",
      logo: team.logo_dark || team.logo_light || team.logo || "",
    });
    return teams.get(key);
  };
  for (const match of matches) {
    const [left, right] = match.teams || [];
    if (!left?.name || !right?.name) continue;
    const a = ensure(left); const b = ensure(right);
    if (match.status !== "finished" || left.score == null || right.score == null || left.score === right.score) continue;
    if (left.score > right.score) { a.wins += 1; b.losses += 1; a.map_wins += Number(left.score); a.map_losses += Number(right.score); b.map_wins += Number(right.score); b.map_losses += Number(left.score); }
    else { b.wins += 1; a.losses += 1; b.map_wins += Number(right.score); b.map_losses += Number(left.score); a.map_wins += Number(left.score); a.map_losses += Number(right.score); }
  }
  const rows = [...teams.values()].sort((a, b) => b.wins - a.wins || (b.map_wins - b.map_losses) - (a.map_wins - a.map_losses) || a.name.localeCompare(b.name));
  rows.forEach((row, index) => { row.rank = index + 1; });
  return [{ name: `Группа ${expectedGroup.toUpperCase()}`, rows }];
}

function groupTable(rows) {
  const table = el("div", "group-grid");
  const head = el("div", "group-head");
  for (const label of ["#", "Команда", "Серии", "Карты"]) head.append(el("span", null, label));
  table.append(head);
  const sorted = [...rows].sort((a, b) => (a.rank || 99) - (b.rank || 99));
  for (const row of sorted) {
    const line = el("div", "group-line");
    const who = el("span", "table-team");
    who.append(crest({ name: row.name, acronym: row.acronym, logo: row.logo }, "sm"), el("span", null, row.name || row.acronym || "TBD"));
    line.append(el("span", null, row.rank ? String(row.rank) : ""), who, el("span", "num", `${row.wins}–${row.losses}`), el("span", "num", `${row.map_wins}–${row.map_losses}`));
    table.append(line);
  }
  return table;
}

function bracketSide(name) {
  const text = String(name || "").toLowerCase();
  if (text.includes("grand")) return "grand";
  if (text.includes("lower")) return "lower";
  if (text.includes("upper")) return "upper";
  return "other";
}

function shortRound(name) {
  return roundLabel(name)
    .replace(/^Верхняя сетка\s*/i, "")
    .replace(/^Нижняя сетка\s*/i, "")
    .replace(/^Гранд-финал$/i, "Гранд-финал");
}

function bracketGrid(matches) {
  const lanes = [
    ["upper", "Верхняя сетка"],
    ["lower", "Нижняя сетка"],
    ["other", "Сетка"],
  ];
  const board = el("div", "bracket-board");
  for (const [side, title] of lanes) {
    const rows = matches.filter((match) => bracketSide(match.round) === side);
    if (!rows.length) continue;
    const section = el("section", "bracket-lane");
    section.append(el("h3", null, title));
    const columns = new Map();
    for (const match of rows) {
      const key = roundKey(match.round);
      if (!columns.has(key)) columns.set(key, []);
      columns.get(key).push(match);
    }
    const ordered = [...columns.entries()].sort((a, b) => roundRank(a[0]) - roundRank(b[0]) || a[0].localeCompare(b[0]));
    const byId = new Map(matches.map((match) => [match.id, match]));
    const controls = el("div", "bracket-rounds");
    const content = el("div", "bracket-round-content");
    const rounds = ordered.map(([name, list], index) => ({ name, list, index }));
    const active = rounds.find((round) => round.list.some((match) => match.status !== "finished")) || rounds.at(-1);
    const showRound = (selected) => {
      controls.querySelectorAll("button").forEach((button) => {
        const on = button.dataset.round === String(selected.index);
        button.classList.toggle("active", on);
        button.setAttribute("aria-pressed", String(on));
      });
      content.replaceChildren();
      const label = el("h4", "bracket-current-round", bracketRoundLabel(selected.name, selected.index, rounds.length));
      const listEl = el("div", "match-list");
      [...selected.list].sort((a, b) => new Date(a.scheduled_at || 0) - new Date(b.scheduled_at || 0))
        .forEach((match) => listEl.append(bracketMatch(match, byId)));
      content.append(label, listEl);
    };
    rounds.forEach((round) => {
      const button = el("button", "bracket-round-button", bracketRoundLabel(round.name, round.index, rounds.length));
      button.type = "button";
      button.dataset.round = String(round.index);
      button.addEventListener("click", () => showRound(round));
      controls.append(button);
    });
    section.append(controls, content);
    if (active) showRound(active);
    board.append(section);
  }
  return board;
}

function bracketRoundLabel(name, index, total) {
  const text = String(name || "");
  const of = text.match(/round\s+of\s+(\d+)/i);
  if (of) {
    const count = Number(of[1]);
    if ([4, 8, 16, 32, 64].includes(count)) return `1/${count} финала`;
  }
  const lower = text.toLowerCase();
  if (lower.includes("grand final")) return "Гранд-финал";
  if (lower.includes("quarter")) return "1/4 финала";
  if (lower.includes("semi")) return "1/2 финала";
  if (lower.includes("final")) return "Финал";
  return shortRound(text) || `Раунд ${index + 1} из ${total}`;
}

const ATTRS = { str: "Сила", agi: "Ловкость", int: "Интеллект", all: "Универсал" };

function renderHeroes() {
  const root = document.querySelector("#heroes-body");
  if (state.heroKey) {
    const hero = (state.heroes || []).find((item) => String(item.id) === String(state.heroKey));
    root.replaceChildren();
    const back = el("button", "button", "← Все герои");
    back.type = "button";
    back.addEventListener("click", () => {
      state.heroKey = null;
      renderHeroes();
    });
    if (!hero) {
      root.append(back, el("p", "hint", "Герой не найден."));
      return;
    }
    const banner = el("div", "team-banner");
    const photo = el("span", "hero-photo-wrap large");
    if (hero.slug) {
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      img.src = `https://cdn.cloudflare.steamstatic.com/apps/dota2/images/dota_react/heroes/${hero.slug}.png`;
      photo.append(img);
    }
    const info = el("div");
    info.append(el("div", "eyebrow", ATTRS[hero.attr] || "Герой"));
    info.append(el("h2", null, hero.name));
    banner.append(photo, info);
    const tiles = el("div", "player-tiles");
    for (const [label, value, note] of [
      ["Сыграно карт", String(hero.picks), "про-игры"],
      ["Баны", String(hero.bans), "про-игры"],
      ["Винрейт", `${hero.winrate}%`, "среди пиков"],
    ]) {
      const tile = el("div", "tile");
      tile.append(el("span", null, label), el("strong", null, value), el("em", null, note));
      tiles.append(tile);
    }
    const note = el("p", "hint", "Цифры OpenDota по профессиональным играм, не паб.");
    const detail = el("div", "hero-detail");
    for (const node of [back, banner, tiles, note]) node.classList.add("rise-in");
    detail.append(back, banner, tiles, note);
    root.append(detail);
    return;
  }
  root.replaceChildren(el("p", "hint", "Собираю героев…"));
  const token = state.page;
  fetch("/api/heroes")
    .then((response) => (response.ok ? response.json() : { heroes: [] }))
    .then((body) => {
      if (state.page !== "heroes" || state.heroKey) return;
      state.heroes = body.heroes || [];
      const paintCatalog = () => {
        root.replaceChildren();
        const head = el("div", "section-head");
        const titles = el("div");
        titles.append(el("h2", null, "Герои"));
        titles.append(el("p", null, "Пики и винрейт в профессиональных картах"));
        head.append(titles);
        const controls = el("div", "hero-sort");
        for (const [key, label] of [["picks", "Сыграно карт"], ["winrate", "Винрейт"]]) {
          const active = state.heroSort === key;
          const button = el("button", `hero-sort-button${active ? " active" : ""}`);
          button.type = "button";
          button.setAttribute("aria-label", `Сортировать по ${label.toLowerCase()} ${active && state.heroSortDirection === "desc" ? "по возрастанию" : "по убыванию"}`);
          button.setAttribute("aria-pressed", String(active));
          button.append(document.createTextNode(label), el("span", "sort-arrow", active ? state.heroSortDirection === "desc" ? " ↓" : " ↑" : " ↕"));
          button.addEventListener("click", () => {
            if (state.heroSort === key) state.heroSortDirection = state.heroSortDirection === "desc" ? "asc" : "desc";
            else { state.heroSort = key; state.heroSortDirection = "desc"; }
            paintCatalog();
          });
          controls.append(button);
        }
        const grid = el("div", "hero-grid");
        const multiplier = state.heroSortDirection === "asc" ? 1 : -1;
        const heroes = [...state.heroes].sort((a, b) => {
          const order = ((Number(a[state.heroSort]) || 0) - (Number(b[state.heroSort]) || 0)) * multiplier;
          return order || String(a.name || "").localeCompare(String(b.name || ""), "ru");
        });
        if (!heroes.length) grid.append(el("p", "hint", "Список героев сейчас не загрузился."));
        for (const hero of heroes) {
          const card = el("button", "hero-card");
          card.type = "button";
          if (hero.slug) {
            const img = document.createElement("img");
            img.alt = "";
            img.src = `https://cdn.cloudflare.steamstatic.com/apps/dota2/images/dota_react/heroes/${hero.slug}.png`;
            img.loading = "lazy";
            img.decoding = "async";
            card.append(img);
          }
          card.append(el("b", null, hero.name), el("small", null, `${hero.picks} карт · ${hero.winrate}%`));
          card.addEventListener("click", () => {
            state.heroKey = String(hero.id);
            renderHeroes();
          });
          grid.append(card);
        }
        head.classList.add("rise-in");
        root.append(head, controls, grid);
      };
      paintCatalog();
    })
    .catch(() => {
      if (state.page === token) root.replaceChildren(el("p", "hint", "Список героев сейчас не загрузился."));
    });
}

function renderInsights() {
  const root = document.querySelector("#insights-body");
  const rows = allCards();
  const today = rows.filter((match) => onDay(match, todayKey()));
  const counts = new Map();
  for (const match of rows) {
    for (const team of match.teams || []) {
      const name = team.name || "";
      if (!name) continue;
      counts.set(name, (counts.get(name) || 0) + 1);
    }
  }
  const teams = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const groups = tournamentGroups();
  root.replaceChildren();
  const head = el("div", "section-head");
  const titles = el("div");
  titles.append(el("h2", null, "Аналитика"));
  titles.append(el("p", null, "Сводка по матчам, которые сейчас есть в ленте"));
  head.append(titles);
  const tiles = el("div", "player-tiles");
  for (const [label, value] of [
    ["Сегодня", String(today.length)],
    ["В эфире", String(rows.filter((match) => match.status === "running").length)],
    ["Скоро", String(rows.filter((match) => match.status !== "running" && match.status !== "finished").length)],
    ["Турниры", String(groups.length)],
  ]) {
    const tile = el("div", "tile");
    tile.append(el("span", null, label), el("strong", null, value));
    tiles.append(tile);
  }
  const busy = el("article", "card");
  busy.append(el("div", "card-title", "Команды в ленте"));
  busy.append(el("p", "hint", "Сколько матчей команды есть в загруженном расписании. Это не рейтинг силы."));
  if (!teams.length) busy.append(el("p", "hint", "Матчей пока нет."));
  for (const [name, count] of teams) {
    const row = el("div", "mini-player");
    row.append(el("b", null, name), el("span", "right", String(count)));
    busy.append(row);
  }
  const tours = el("article", "card");
  tours.append(el("div", "card-title", "Турниры по числу матчей"));
  for (const group of groups.slice(0, 6)) {
    const row = el("div", "mini-player");
    row.append(el("b", null, group.name), el("span", "right", String(group.rows.length)));
    tours.append(row);
  }
  const stack = el("div", "stack");
  stack.append(busy, tours);
  for (const node of [head, tiles, stack]) node.classList.add("rise-in");
  root.append(head, tiles, stack);
}

document.querySelectorAll("[data-page]").forEach((button) => {
  button.addEventListener("click", () => {
    state.teamKey = null;
    state.playerKey = null;
    state.heroKey = null;
    state.serieId = null;
    const page = button.dataset.page;
    if (page === "schedule") showSchedule();
    else if (page === "teams") {
      showPage("teams");
      renderTeams();
    } else if (page === "players") {
      showPage("players");
      renderPlayers();
    } else if (page === "tournaments") {
      showPage("tournaments");
      renderTournaments();
    } else if (page === "heroes") {
      showPage("heroes");
      renderHeroes();
    } else if (page === "insights") {
      showPage("insights");
      renderInsights();
    }
  });
});
const searchPanel = document.querySelector("#searchPanel");
const searchInput = document.querySelector("#searchInput");
const searchResults = document.querySelector("#searchResults");
let searchTimer = 0;

function closeSearch() {
  searchPanel.hidden = true;
  searchInput.value = "";
  searchResults.replaceChildren();
}

function openSearchResult(item) {
  closeSearch();
  state.teamKey = null;
  state.playerKey = null;
  state.heroKey = null;
  state.serieId = null;
  if (item.kind === "team") {
    state.teamKey = String(item.id);
    showPage("teams");
    renderTeams();
  } else if (item.kind === "player") {
    state.playerKey = String(item.id);
    showPage("players");
    renderPlayers();
  } else if (item.kind === "hero") {
    const open = () => {
      state.heroKey = String(item.id);
      showPage("heroes");
      renderHeroes();
    };
    if (state.heroes?.length) open();
    else {
      fetch("/api/heroes")
        .then((response) => (response.ok ? response.json() : { heroes: [] }))
        .then((body) => {
          state.heroes = body.heroes || [];
          open();
        })
        .catch(() => toast("Герой сейчас не открылся"));
    }
  } else if (item.kind === "tournament") {
    showPage("tournaments");
    renderSerie(item.id);
  }
}

function renderSearch(items) {
  searchResults.replaceChildren();
  if (!items.length) {
    searchResults.append(el("p", "hint", "Ничего не нашлось"));
    return;
  }
  const labels = { team: "Команда", player: "Игрок", hero: "Герой", tournament: "Турнир" };
  for (const item of items) {
    const button = el("button", "search-hit");
    button.type = "button";
    button.append(el("small", null, labels[item.kind] || ""), el("b", null, item.title || ""), el("span", null, item.note || ""));
    button.addEventListener("click", () => openSearchResult(item));
    searchResults.append(button);
  }
}

document.querySelector("#search").addEventListener("click", () => {
  searchPanel.hidden = false;
  searchInput.focus();
});
const calendarToggle = document.querySelector("#calendarToggle");
const calendarContent = document.querySelector("#calendarContent");
calendarToggle.addEventListener("click", () => {
  const expanded = calendarToggle.getAttribute("aria-expanded") !== "true";
  calendarToggle.setAttribute("aria-expanded", String(expanded));
  calendarContent.classList.toggle("is-open", expanded);
});
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  const query = searchInput.value.trim();
  if (query.length < 2) {
    searchResults.replaceChildren();
    return;
  }
  searchTimer = setTimeout(() => {
    fetch(`/api/search?q=${encodeURIComponent(query)}`)
      .then((response) => (response.ok ? response.json() : { results: [] }))
      .then((body) => {
        if (searchInput.value.trim() === query) renderSearch(body.results || []);
      })
      .catch(() => searchResults.replaceChildren(el("p", "hint", "Поиск сейчас не ответил")));
  }, 220);
});
searchInput.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeSearch();
});
document.querySelector("#searchClose").addEventListener("click", closeSearch);
tg?.BackButton?.onClick?.(goBack);
setInterval(() => {
  if (!document.hidden) load({ quiet: true });
}, 15000);
emptyEl.classList.add("show");
emptyEl.textContent = "Загружаю матчи…";
load();
