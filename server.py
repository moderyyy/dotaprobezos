#!/usr/bin/env python3
"""Расписание Dota 2 для Telegram Mini App.

Ключ PandaScore читается из .env и остаётся на сервере.
Без ключа отдаются примеры, чтобы страницу можно было открыть сразу.
"""

from __future__ import annotations

import json
import os
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
HOST = "127.0.0.1"
PORT = 8787
MOSCOW = timezone(timedelta(hours=3))
CACHE_TTL = 30
_cache = {"at": 0.0, "matches": None, "source": None, "error": None}


def build_ssl_context() -> ssl.SSLContext:
    context = ssl.create_default_context()
    system_bundle = Path("/etc/ssl/cert.pem")
    if not context.get_ca_certs() and system_bundle.is_file():
        context.load_verify_locations(system_bundle)
    return context


SSL_CONTEXT = build_ssl_context()


def load_env() -> None:
    path = ROOT / ".env"
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def competition(match: dict) -> tuple[str, str | None]:
    league = ((match.get("league") or {}).get("name") or "").strip()
    serie_info = match.get("serie") or {}
    serie = (serie_info.get("full_name") or serie_info.get("name") or "").strip()
    tournament = ((match.get("tournament") or {}).get("name") or "").strip()
    if league and serie and serie.lower() not in league.lower() and league.lower() not in serie.lower():
        title = f"{league} · {serie}"
    else:
        title = league or serie or tournament or "Турнир"
    stage = tournament if tournament and tournament.lower() not in title.lower() else None
    return title, stage


def team_view(entry: dict | None, results: list) -> dict:
    opponent = (entry or {}).get("opponent") or {}
    if not opponent:
        return {"name": "TBD", "acronym": "TBD", "logo": None, "score": None}
    team_id = opponent.get("id")
    score = None
    for result in results or []:
        if result.get("team_id") == team_id:
            score = result.get("score")
    name = opponent.get("name") or "TBD"
    acronym = opponent.get("acronym") or name[:3].upper()
    light_logo = opponent.get("image_url")
    dark_logo = opponent.get("dark_mode_image_url")
    return {
        "id": team_id,
        "name": name,
        "acronym": acronym,
        "logo": light_logo or dark_logo,
        "logo_light": light_logo,
        "logo_dark": dark_logo,
        "score": score,
    }


def streams_view(match: dict) -> list[dict]:
    streams = []
    for item in match.get("streams_list") or []:
        url = item.get("raw_url") or item.get("embed_url")
        if not url:
            continue
        streams.append({"url": url, "language": item.get("language") or ""})
    return streams


def map_number(match: dict) -> int | None:
    for game in match.get("games") or []:
        if game.get("status") == "running":
            position = game.get("position")
            return position if isinstance(position, int) else None
    return None


def games_view(match: dict) -> list[dict]:
    games = []
    for game in match.get("games") or []:
        winner = game.get("winner") or {}
        games.append(
            {
                "position": game.get("position"),
                "status": game.get("status") or "",
                "length": game.get("length"),
                "winner_id": winner.get("id"),
                "begin_at": game.get("begin_at"),
            }
        )
    games.sort(key=lambda item: item["position"] or 0)
    return games


def normalize(match: dict) -> dict:
    title, stage = competition(match)
    results = match.get("results") or []
    opponents = match.get("opponents") or []
    while len(opponents) < 2:
        opponents.append(None)
    when = match.get("scheduled_at") or match.get("begin_at")
    return {
        "id": match.get("id"),
        "status": match.get("status") or "not_started",
        "scheduled_at": when,
        "bo": match.get("number_of_games") or 1,
        "tournament": title,
        "stage": stage,
        "map": map_number(match),
        "teams": [team_view(opponents[0], results), team_view(opponents[1], results)],
        "games": games_view(match),
        "streams": streams_view(match),
    }


def fetch_list(token: str, path: str, params: dict) -> list:
    query = urllib.parse.urlencode(params)
    url = f"https://api.pandascore.co{path}?{query}"
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "Authorization": f"Bearer {token}",
            "User-Agent": "dotaprobezos/0.1",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=20, context=SSL_CONTEXT) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        body = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"PandaScore ответил {error.code}: {body[:180]}") from error
    except urllib.error.URLError as error:
        raise RuntimeError(f"Нет связи с PandaScore: {error.reason}") from error
    if isinstance(payload, dict):
        message = payload.get("error") or payload.get("message") or "неожиданный ответ"
        raise RuntimeError(str(message))
    if not isinstance(payload, list):
        raise RuntimeError("PandaScore вернул не список матчей")
    return payload


def load_live(token: str) -> list[dict]:
    running = fetch_list(token, "/dota2/matches/running", {"per_page": 50})
    upcoming = fetch_list(
        token,
        "/dota2/matches/upcoming",
        {"per_page": 50, "sort": "scheduled_at"},
    )
    past = fetch_list(
        token,
        "/dota2/matches/past",
        {"per_page": 50, "sort": "-scheduled_at"},
    )
    by_id = {}
    for match in past + upcoming + running:
        if isinstance(match, dict) and match.get("id") is not None:
            by_id[match["id"]] = match
    return [normalize(match) for match in by_id.values()]


def demo_matches(now: datetime) -> list[dict]:
    def at(hours: float) -> str:
        return (now + timedelta(hours=hours)).replace(microsecond=0).isoformat()

    def match(match_id, status, hours, bo, tournament, stage, left, right, scores, map_no=None):
        teams = []
        for name, acronym, score in (
            (left[0], left[1], scores[0]),
            (right[0], right[1], scores[1]),
        ):
            teams.append({"name": name, "acronym": acronym, "logo": None, "score": score})
        streams = []
        if status == "running":
            streams.append(
                {
                    "url": "https://www.twitch.tv/directory/category/dota-2",
                    "language": "ru",
                }
            )
        return {
            "id": match_id,
            "status": status,
            "scheduled_at": at(hours),
            "bo": bo,
            "tournament": tournament,
            "stage": stage,
            "map": map_no,
            "teams": teams,
            "streams": streams,
        }

    return [
        match(
            "demo-live",
            "running",
            -0.7,
            5,
            "BLAST SLAM",
            "Плей-офф",
            ("Team Yandex", "YNDX"),
            ("Team Liquid", "Liquid"),
            (1, 0),
            1,
        ),
        match(
            "demo-done",
            "finished",
            -5,
            3,
            "European Pro League",
            "Группа A",
            ("PARIVISION", "PARI"),
            ("1WIN", "1WIN"),
            (2, 1),
        ),
        match(
            "demo-soon",
            "not_started",
            2.5,
            3,
            "Esports Pro Circuit",
            "Группа B",
            ("TEIKO", "TEIKO"),
            ("Shinigami", "SHNG"),
            (None, None),
        ),
        match(
            "demo-later",
            "not_started",
            5,
            3,
            "Ultras Dota Pro League",
            "Группа",
            ("Hokori", "HKR"),
            ("Troll Division", "TD"),
            (None, None),
        ),
        match(
            "demo-tomorrow",
            "not_started",
            26,
            3,
            "DreamLeague",
            "Групповая стадия",
            ("Team Spirit", "Spirit"),
            ("Team Falcons", "Falcons"),
            (None, None),
        ),
        match(
            "demo-later-week",
            "not_started",
            50,
            5,
            "DreamLeague",
            "Плей-офф",
            ("Gaimin Gladiators", "GG"),
            ("Tundra", "Tundra"),
            (None, None),
        ),
        match(
            "demo-moved",
            "postponed",
            30,
            3,
            "PGL Wallachia",
            "Плей-офф",
            ("BetBoom", "BB"),
            ("Aurora", "Aurora"),
            (None, None),
        ),
    ]


_steam_cache = {"at": 0.0, "games": []}
_hero_names: dict[int, str] = {}


def norm_name(value: str | None) -> str:
    text = (value or "").lower().replace("team", " ").replace("esports", " ").replace("gaming", " ")
    return "".join(char for char in text if char.isalnum())


def same_team(team: dict, steam_name: str) -> bool:
    other = norm_name(steam_name)
    if len(other) < 3:
        return False
    keys = [norm_name(team.get("name")), norm_name(team.get("acronym"))]
    keys = [key for key in keys if len(key) >= 3]
    if other in keys:
        return True
    return any(len(key) >= 5 and (key in other or other in key) for key in keys)


def steam_get(path: str, params: dict) -> dict:
    query = urllib.parse.urlencode(params)
    request = urllib.request.Request(
        f"https://api.steampowered.com{path}?{query}",
        headers={"Accept": "application/json", "User-Agent": "dotaprobezos/0.1"},
    )
    with urllib.request.urlopen(request, timeout=20, context=SSL_CONTEXT) as response:
        payload_json = json.loads(response.read().decode("utf-8"))
    if not isinstance(payload_json, dict):
        raise RuntimeError("Steam вернул не объект")
    return payload_json


def hero_names(token: str) -> dict[int, str]:
    if _hero_names:
        return _hero_names
    try:
        body = steam_get("/IEconDOTA2_570/GetHeroes/v1/", {"key": token, "language": "ru"})
    except (urllib.error.URLError, RuntimeError, json.JSONDecodeError, TimeoutError):
        return _hero_names
    for hero in ((body.get("result") or {}).get("heroes") or []):
        hero_id = hero.get("id")
        name = hero.get("localized_name")
        if isinstance(hero_id, int) and name:
            _hero_names[hero_id] = name
    return _hero_names


def player_view(raw: dict, names: dict[int, str], heroes: dict[int, str]) -> dict:
    account_id = raw.get("account_id")
    hero_id = raw.get("hero_id")
    return {
        "name": names.get(account_id) or "",
        "hero": heroes.get(hero_id) or "",
        "kills": raw.get("kills"),
        "deaths": raw.get("deaths"),
        "assists": raw.get("assists"),
        "last_hits": raw.get("last_hits"),
        "denies": raw.get("denies"),
        "net_worth": raw.get("net_worth"),
        "level": raw.get("level"),
        "gpm": raw.get("gold_per_min"),
    }


def side_view(raw: dict, team_name: str, names: dict[int, str], heroes: dict[int, str]) -> dict:
    ordered = [player for player in raw.get("players") or [] if isinstance(player, dict)]
    ordered.sort(key=lambda player: player.get("player_slot") if isinstance(player.get("player_slot"), int) else 0)
    players = [player_view(player, names, heroes) for player in ordered]
    return {"name": team_name, "score": raw.get("score"), "players": players}


def board_view(game: dict, heroes: dict[int, str]) -> dict | None:
    scoreboard = game.get("scoreboard")
    if not isinstance(scoreboard, dict):
        return None
    names = {}
    for player in game.get("players") or []:
        if isinstance(player, dict) and player.get("account_id") is not None:
            names[player["account_id"]] = player.get("name") or ""
    radiant_name = ((game.get("radiant_team") or {}).get("team_name")) or "Свет"
    dire_name = ((game.get("dire_team") or {}).get("team_name")) or "Тьма"
    def whole(value):
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return None
        return int(round(value))

    return {
        "duration": whole(scoreboard.get("duration")),
        "roshan": whole(scoreboard.get("roshan_respawn_timer")),
        "radiant": side_view(scoreboard.get("radiant") or {}, radiant_name, names, heroes),
        "dire": side_view(scoreboard.get("dire") or {}, dire_name, names, heroes),
    }


def live_games(token: str) -> list[dict]:
    now = time.time()
    if now - _steam_cache["at"] < 12:
        return _steam_cache["games"]
    try:
        body = steam_get("/IDOTA2Match_570/GetLiveLeagueGames/v0001/", {"key": token})
        games = ((body.get("result") or {}).get("games") or [])
        if not isinstance(games, list):
            games = []
    except (urllib.error.URLError, RuntimeError, json.JSONDecodeError, TimeoutError):
        games = []
    _steam_cache.update(at=now, games=games)
    return games


def matching_board(match: dict, games: list[dict], heroes: dict[int, str]) -> dict | None:
    teams = match.get("teams") or []
    if len(teams) < 2:
        return None
    book = league_book()
    for game in games:
        if book["tiers"].get(game.get("league_id")) not in PRO_TIERS:
            continue
        radiant = ((game.get("radiant_team") or {}).get("team_name")) or ""
        dire = ((game.get("dire_team") or {}).get("team_name")) or ""
        left, right = teams[0], teams[1]
        paired = (same_team(left, radiant) and same_team(right, dire)) or (
            same_team(left, dire) and same_team(right, radiant)
        )
        if paired:
            return board_view(game, heroes)
    return None


_league_book = {"at": 0.0, "tiers": {}, "names": {}}
PRO_TIERS = {"premium", "professional"}


def league_book() -> dict:
    now = time.time()
    if _league_book["tiers"] and now - _league_book["at"] < 6 * 3600:
        return _league_book
    request = urllib.request.Request(
        "https://api.opendota.com/api/leagues",
        headers={"Accept": "application/json", "User-Agent": "dotaprobezos/0.1"},
    )
    try:
        with urllib.request.urlopen(request, timeout=20, context=SSL_CONTEXT) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError):
        return _league_book
    tiers: dict[int, str] = {}
    names: dict[int, str] = {}
    if isinstance(payload, list):
        for item in payload:
            league_id = item.get("leagueid")
            if not isinstance(league_id, int):
                continue
            tiers[league_id] = item.get("tier") or ""
            if item.get("name"):
                names[league_id] = item["name"]
    _league_book.update(at=now, tiers=tiers, names=names)
    return _league_book


def steam_card(game: dict, heroes: dict[int, str]) -> dict | None:
    book = league_book()
    tier = book["tiers"].get(game.get("league_id"))
    if tier not in PRO_TIERS:
        return None
    radiant = game.get("radiant_team") or {}
    dire = game.get("dire_team") or {}
    radiant_name = (radiant.get("team_name") or "").strip()
    dire_name = (dire.get("team_name") or "").strip()
    if not radiant_name or not dire_name:
        return None
    board = board_view(game, heroes)
    series = game.get("series_type")
    best_of = {1: 3, 2: 5}.get(series, 1)
    kill_score = {
        "radiant": ((board or {}).get("radiant") or {}).get("score"),
        "dire": ((board or {}).get("dire") or {}).get("score"),
    }

    def team_card(raw: dict, name: str, fallback: str, side: str) -> dict:
        team_id = raw.get("team_id")
        title = name or fallback
        return {
            "id": f"steam:{team_id}" if team_id else None,
            "name": title,
            "acronym": title[:3],
            "score": kill_score[side],
        }

    spectators = game.get("spectators") if isinstance(game.get("spectators"), int) else 0
    wins = f"{game.get('radiant_series_wins') or 0}:{game.get('dire_series_wins') or 0}"
    return {
        "id": f"steam-{game.get('match_id') or game.get('lobby_id')}",
        "kind": "steam",
        "status": "running",
        "scheduled_at": None,
        "bo": best_of,
        "tournament": book["names"].get(game.get("league_id")) or "Про-лига",
        "stage": f"серия {wins}" if best_of > 1 else None,
        "map": None,
        "teams": [
            team_card(radiant, radiant_name, "Свет", "radiant"),
            team_card(dire, dire_name, "Тьма", "dire"),
        ],
        "games": [],
        "streams": [],
        "live": board,
        "spectators": spectators,
    }


def steam_cards() -> list[dict]:
    token = os.environ.get("STEAM_API_KEY", "").strip()
    if not token:
        return []
    heroes = hero_names(token)
    cards = []
    for game in live_games(token):
        card = steam_card(game, heroes)
        if card:
            cards.append(card)
    cards.sort(key=lambda item: item.get("spectators") or 0, reverse=True)
    return cards


def attach_live(matches: list[dict]) -> None:
    token = os.environ.get("STEAM_API_KEY", "").strip()
    games = live_games(token) if token else []
    heroes = hero_names(token) if token else {}
    for match in matches:
        match["live"] = matching_board(match, games, heroes) if games else None


def payload() -> tuple[int, dict]:
    now = time.time()
    if _cache["matches"] is not None and now - _cache["at"] < CACHE_TTL:
        matches = _cache["matches"]
        live = []
        if _cache["source"] != "error":
            attach_live(matches)
            live = steam_cards()
        return 200, {
            "source": _cache["source"],
            "error": _cache["error"],
            "matches": matches,
            "live": live,
        }

    token = os.environ.get("PANDASCORE_TOKEN", "").strip()
    if not token:
        matches = demo_matches(datetime.now(MOSCOW))
        source = "demo"
        error = None
        status = 200
    else:
        try:
            matches = load_live(token)
            source = "pandascore"
            error = None
            status = 200
        except RuntimeError as error_info:
            matches = []
            source = "error"
            error = str(error_info)
            status = 502

    _cache.update(at=now, matches=matches, source=source, error=error)
    live = []
    if status == 200:
        attach_live(matches)
        live = steam_cards()
    return status, {"source": source, "error": error, "matches": matches, "live": live}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/matches":
            status, body = payload()
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        self.serve_static(path)

    def serve_static(self, path: str) -> None:
        relative = "index.html" if path in ("", "/") else path.lstrip("/")
        file_path = (STATIC / relative).resolve()
        static_root = str(STATIC.resolve())
        if not str(file_path).startswith(static_root + os.sep) or not file_path.is_file():
            self.send_error(404)
            return
        kind = "text/html; charset=utf-8"
        if file_path.suffix == ".css":
            kind = "text/css; charset=utf-8"
        elif file_path.suffix == ".js":
            kind = "text/javascript; charset=utf-8"
        data = file_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt: str, *args) -> None:
        print(f"{self.address_string()} {fmt % args}")


def main() -> None:
    load_env()
    port = int(os.environ.get("PORT", str(PORT)))
    host = os.environ.get("HOST", "0.0.0.0" if "PORT" in os.environ else HOST)
    server = ThreadingHTTPServer((host, port), Handler)
    print(f"dotaprobezos: http://{host}:{port}")
    if not os.environ.get("PANDASCORE_TOKEN", "").strip():
        print("Ключа нет — на экране примеры. Добавь PANDASCORE_TOKEN в .env")
    if not os.environ.get("STEAM_API_KEY", "").strip():
        print("Нет STEAM_API_KEY — живого табло не будет")
    server.serve_forever()


if __name__ == "__main__":
    main()
