#!/usr/bin/env python3
"""Расписание Dota 2 для Telegram Mini App.

Ключ PandaScore читается из .env и остаётся на сервере.
Без ключа отдаются примеры, чтобы страницу можно было открыть сразу.
"""

from __future__ import annotations

import copy
import gzip
import hashlib
import json
import os
import re
import ssl
import struct
import threading
import time
import zlib
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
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
        "logo": dark_logo or light_logo,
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
    league = match.get("league") or {}
    serie = match.get("serie") or {}
    tournament = match.get("tournament") or {}
    return {
        "id": match.get("id"),
        "status": match.get("status") or "not_started",
        "scheduled_at": when,
        "bo": match.get("number_of_games") or 1,
        "tournament": title,
        "stage": stage,
        "league": (league.get("name") or "").strip(),
        "league_logo": league.get("dark_mode_image_url") or league.get("image_url") or league_logo((league.get("name") or "").strip(), network=False),
        "league_logo_light": league.get("image_url") or "",
        "league_logo_dark": league.get("dark_mode_image_url") or "",
        "serie_id": serie.get("id"),
        "tournament_id": tournament.get("id"),
        "map": map_number(match),
        "teams": [team_view(opponents[0], results), team_view(opponents[1], results)],
        "games": games_view(match),
    }


def panda_json(token: str, path: str, params: dict | None = None):
    query = urllib.parse.urlencode(params or {})
    url = f"https://api.pandascore.co{path}"
    if query:
        url += "?" + query
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "Authorization": f"Bearer {token}",
            "User-Agent": "dotaprobezos/0.1",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=8, context=SSL_CONTEXT) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        error.read()
        raise RuntimeError(f"PandaScore ответил {error.code}") from error
    except urllib.error.URLError as error:
        raise RuntimeError("Нет связи с PandaScore") from error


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
        with urllib.request.urlopen(request, timeout=8, context=SSL_CONTEXT) as response:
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
    jobs = (
        ("/dota2/matches/running", {"per_page": 50}),
        ("/dota2/matches/upcoming", {"per_page": 50, "sort": "scheduled_at"}),
        ("/dota2/matches/past", {"per_page": 100, "sort": "-scheduled_at"}),
    )
    with ThreadPoolExecutor(max_workers=3) as pool:
        running, upcoming, past = pool.map(lambda job: fetch_list(token, job[0], job[1]), jobs)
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
_steam_teams: dict[int, str] = {}
_history_cache: dict[int, dict] = {}
_opendota_cache: dict[int, dict] = {}
_hero_names: dict[int, str] = {}
_hero_slugs: dict[int, str] = {}


def norm_name(value: str | None) -> str:
    text = (value or "").lower().replace("team", " ").replace("esports", " ").replace("gaming", " ")
    return "".join(char for char in text if char.isalnum())


def same_team(team: dict, steam_name: str) -> bool:
    other = norm_name(steam_name)
    if not other:
        return False
    keys = [norm_name(team.get("name")), norm_name(team.get("acronym"))]
    keys = [key for key in keys if key]
    if other in keys:
        return True
    if len(other) < 2:
        return False
    keys = [key for key in keys if len(key) >= 2]
    for key in keys:
        if len(key) >= 5 and len(other) >= 5 and (key in other or other in key):
            return True
        short, long = (other, key) if len(other) <= len(key) else (key, other)
        if 2 <= len(short) <= 4 and long.startswith(short) and len(long) - len(short) <= 3:
            return True
    return False


def steam_get(path: str, params: dict) -> dict:
    query = urllib.parse.urlencode(params)
    request = urllib.request.Request(
        f"https://api.steampowered.com{path}?{query}",
        headers={"Accept": "application/json", "User-Agent": "dotaprobezos/0.1"},
    )
    with urllib.request.urlopen(request, timeout=6, context=SSL_CONTEXT) as response:
        payload_json = json.loads(response.read().decode("utf-8"))
    if not isinstance(payload_json, dict):
        raise RuntimeError("Steam вернул не объект")
    return payload_json


def remember_hero(hero_id: object, name: object, code: object) -> None:
    if not isinstance(hero_id, int) or not isinstance(name, str) or not name:
        return
    _hero_names[hero_id] = name
    slug = str(code or "")
    if slug.startswith("npc_dota_hero_"):
        slug = slug[len("npc_dota_hero_") :]
    if slug:
        _hero_slugs[hero_id] = slug


def hero_names(token: str) -> dict[int, str]:
    if _hero_names:
        return _hero_names
    if token:
        try:
            body = steam_get("/IEconDOTA2_570/GetHeroes/v1/", {"key": token, "language": "ru"})
        except (urllib.error.URLError, RuntimeError, json.JSONDecodeError, TimeoutError):
            body = {}
        for hero in ((body.get("result") or {}).get("heroes") or []):
            if isinstance(hero, dict):
                remember_hero(hero.get("id"), hero.get("localized_name"), hero.get("name"))
    if _hero_names:
        return _hero_names
    request = urllib.request.Request(
        "https://api.opendota.com/api/heroes",
        headers={"Accept": "application/json", "User-Agent": "dotaprobezos/0.1"},
    )
    try:
        with urllib.request.urlopen(request, timeout=20, context=SSL_CONTEXT) as response:
            rows = json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError):
        return _hero_names
    if isinstance(rows, list):
        for hero in rows:
            if isinstance(hero, dict):
                remember_hero(hero.get("id"), hero.get("localized_name"), hero.get("name"))
    return _hero_names


def player_deaths(raw: dict) -> int | None:
    values = [raw.get(key) for key in ("deaths", "death", "death_count", "deaths_count")]
    numbers = [int(value) for value in values if isinstance(value, (int, float)) and not isinstance(value, bool)]
    return next((value for value in numbers if value != 0), numbers[0] if numbers else None)


def player_view(raw: dict, names: dict[int, str], heroes: dict[int, str]) -> dict:
    account_id = raw.get("account_id")
    hero_id = raw.get("hero_id")
    return {
        "name": names.get(account_id) or "",
        "hero": heroes.get(hero_id) or "",
        "hero_slug": _hero_slugs.get(hero_id) if isinstance(hero_id, int) else "",
        "kills": raw.get("kills"),
        "deaths": player_deaths(raw),
        "assists": raw.get("assists"),
        "last_hits": raw.get("last_hits"),
        "denies": raw.get("denies"),
        "net_worth": raw.get("net_worth"),
        "level": raw.get("level"),
        "gpm": raw.get("gold_per_min"),
        "xpm": raw.get("xp_per_min"),
        "items": held_items(raw, "item"),
    }


def side_view(raw: dict, team_name: str, names: dict[int, str], heroes: dict[int, str]) -> dict:
    ordered = [player for player in raw.get("players") or [] if isinstance(player, dict)]
    ordered.sort(key=lambda player: player.get("player_slot") if isinstance(player.get("player_slot"), int) else 0)
    players = [player_view(player, names, heroes) for player in ordered]
    return {
        "name": team_name,
        "score": raw.get("score"),
        "players": players,
        "tower_state": raw.get("tower_state"),
        "barracks_state": raw.get("barracks_state"),
    }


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
        "gold_advantage": current_gold_advantage(scoreboard),
    }


def current_gold_advantage(scoreboard: dict) -> int | None:
    def net_worth(side: object) -> int | None:
        if not isinstance(side, dict):
            return None
        values = [
            player.get("net_worth")
            for player in side.get("players") or []
            if isinstance(player, dict)
        ]
        values = [value for value in values if isinstance(value, (int, float)) and not isinstance(value, bool)]
        return int(sum(values)) if len(values) >= 5 else None

    radiant = net_worth(scoreboard.get("radiant"))
    dire = net_worth(scoreboard.get("dire"))
    return radiant - dire if radiant is not None and dire is not None else None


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
    for game in games:
        for side in ("radiant_team", "dire_team"):
            team = game.get(side) or {}
            team_id = team.get("team_id")
            name = (team.get("team_name") or "").strip()
            if isinstance(team_id, int) and name:
                _steam_teams[team_id] = name
    _steam_cache.update(at=now, games=games)
    return games


def find_live_game(match: dict, games: list[dict]) -> dict | None:
    teams = match.get("teams") or []
    if len(teams) < 2:
        return None
    left, right = teams[0], teams[1]
    for game in games:
        radiant = ((game.get("radiant_team") or {}).get("team_name")) or ""
        dire = ((game.get("dire_team") or {}).get("team_name")) or ""
        paired = (same_team(left, radiant) and same_team(right, dire)) or (
            same_team(left, dire) and same_team(right, radiant)
        )
        if paired:
            return game
    return None


def forced_logo(name: str, tag: str = "", network: bool = True) -> str:
    key = norm_name(name) or norm_name(tag)
    if key in {"lgd", "lgdgaming"}:
        return public_image(file_url("File:LGD Gaming allmode.png", network=network))
    if key in {"поверренджерс", "powerrangers"}:
        return public_image(file_url("File:Power Rangers allmode.png", network=network))
    return ""


def spare_logo(name: str, network: bool = True) -> str:
    clean = re.sub(r"\s+", " ", name or "").strip()
    if len(clean) < 3 or clean.upper() == "TBD":
        return ""
    return public_image(file_url(f"File:{clean} allmode.png", network=network))


def ensure_logo(row: dict, network: bool = True) -> None:
    forced = forced_logo(row.get("name") or "", row.get("tag") or row.get("acronym") or "", network=network)
    if forced:
        row["logo"] = forced
        return
    if row.get("logo") or row.get("logo_dark") or row.get("logo_light"):
        return
    found = spare_logo(row.get("name") or "", network=network)
    if found:
        row["logo"] = found


def fill_logo(team: dict, network: bool = True) -> None:
    ensure_logo(team, network=network)
    if team.get("logo") or team.get("logo_dark") or team.get("logo_light"):
        return
    club = catalog_team(team.get("name") or "") or catalog_team(team.get("acronym") or "")
    if not club:
        return
    if club.get("logo"):
        team["logo"] = club["logo"]
    if not team.get("acronym") and club.get("tag"):
        team["acronym"] = club["tag"]


_league_book = {"at": 0.0, "tiers": {}, "names": {}}
PRO_TIERS = {"premium", "professional"}


def league_book() -> dict:
    now = time.time()
    if _league_book["tiers"] and now - _league_book["at"] < 6 * 3600:
        return _league_book
    saved = disk_load("leagues.json")
    if isinstance(saved, dict) and saved.get("tiers") and now - float(saved.get("at") or 0) < 6 * 3600:
        _league_book.update(
            at=float(saved.get("at") or 0),
            tiers={int(key): value for key, value in saved["tiers"].items()},
            names={int(key): value for key, value in (saved.get("names") or {}).items()},
        )
        if now - _league_book["at"] < 6 * 3600:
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
    if tiers:
        disk_store("leagues.json", {"at": now, "tiers": tiers, "names": names})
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
    radiant_wins = game.get("radiant_series_wins") if isinstance(game.get("radiant_series_wins"), int) else 0
    dire_wins = game.get("dire_series_wins") if isinstance(game.get("dire_series_wins"), int) else 0

    def team_card(raw: dict, name: str, fallback: str, wins: int) -> dict:
        team_id = raw.get("team_id")
        title = name or fallback
        club = catalog_team(title)
        return {
            "id": f"steam:{team_id}" if team_id else None,
            "name": (club or {}).get("name") or title,
            "acronym": (club or {}).get("tag") or title[:3],
            "logo": (club or {}).get("logo") or "",
            "score": wins,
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
            team_card(radiant, radiant_name, "Свет", radiant_wins),
            team_card(dire, dire_name, "Тьма", dire_wins),
        ],
        "games": [],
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
        for team in match.get("teams") or []:
            if isinstance(team, dict):
                fill_logo(team, network=False)
        game = find_live_game(match, games) if games else None
        board = board_view(game, heroes) if game else None
        if board is None:
            match["live"] = None
            continue
        board["match_id"] = game.get("match_id")
        match["live"] = board
        if match.get("status") != "finished":
            match["status"] = "running"
        teams = match.get("teams") or []
        if len(teams) < 2:
            continue
        left, right = teams
        radiant = ((game.get("radiant_team") or {}).get("team_name")) or ""
        radiant_wins = game.get("radiant_series_wins") if isinstance(game.get("radiant_series_wins"), int) else 0
        dire_wins = game.get("dire_series_wins") if isinstance(game.get("dire_series_wins"), int) else 0
        series = (radiant_wins, dire_wins) if same_team(left, radiant) else (dire_wins, radiant_wins)
        if left.get("score") in (None, 0) and right.get("score") in (None, 0) and (series[0] or series[1]):
            left["score"] = series[0]
            right["score"] = series[1]


def live_duplicates(matches: list[dict]) -> list[dict]:
    cards = []
    for card in steam_cards():
        teams = card.get("teams") or []
        if len(teams) < 2:
            continue
        covered = False
        for match in matches:
            sides = match.get("teams") or []
            if len(sides) < 2:
                continue
            same = (same_team(sides[0], teams[0].get("name") or "") and same_team(sides[1], teams[1].get("name") or "")) or (
                same_team(sides[0], teams[1].get("name") or "") and same_team(sides[1], teams[0].get("name") or "")
            )
            if same:
                covered = True
                break
        if not covered:
            cards.append(card)
    return cards


def names_match(left: str, right: str) -> bool:
    return same_team({"name": left, "acronym": ""}, right)


def scheduled_unix(match: dict) -> float | None:
    raw = match.get("scheduled_at")
    if not raw:
        return None
    try:
        return datetime.fromisoformat(str(raw).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


_item_slugs: dict[int, str] = {}
_items_loaded = False


def item_slugs() -> dict[int, str]:
    global _items_loaded
    if _items_loaded:
        return _item_slugs
    _items_loaded = True
    request = urllib.request.Request(
        "https://api.opendota.com/api/constants/items",
        headers={"Accept": "application/json", "User-Agent": "dotaprobezos/0.1"},
    )
    try:
        with urllib.request.urlopen(request, timeout=20, context=SSL_CONTEXT) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError):
        _items_loaded = False
        return _item_slugs
    if isinstance(payload, dict):
        for slug, item in payload.items():
            if not isinstance(item, dict):
                continue
            item_id = item.get("id")
            if isinstance(item_id, int) and isinstance(slug, str) and slug:
                _item_slugs[item_id] = slug
    return _item_slugs


def held_items(raw: dict, prefix: str) -> list[dict]:
    slugs = item_slugs()
    bought: dict[str, int] = {}
    for entry in raw.get("purchase_log") or []:
        if not isinstance(entry, dict):
            continue
        key = entry.get("key")
        moment = entry.get("time")
        if isinstance(key, str) and isinstance(moment, (int, float)):
            bought[key] = int(moment)
    items = []
    for slot in range(6):
        item_id = raw.get(f"{prefix}{slot}")
        slug = slugs.get(item_id) if isinstance(item_id, int) else None
        if not slug:
            continue
        items.append({"slug": slug, "time": bought.get(slug)})
    items.sort(key=lambda item: (item["time"] is None, item["time"] if item["time"] is not None else 0))
    return items


TIER1_MARKS = (
    "dreamleague",
    "blast",
    "theinternational",
    "eslone",
    "riyadhmasters",
    "betboomdacha",
    "pglwallachia",
)


def tier_for_title(title: str) -> str:
    key = norm_name(title)
    if "qualifier" in key:
        return ""
    if any(mark in key for mark in TIER1_MARKS):
        return "1"
    book = league_book()
    for league_id in league_ids_for(title):
        if book["tiers"].get(league_id) == "premium":
            return "1"
    return ""


def stamp_tiers(matches: list[dict]) -> None:
    for match in matches:
        match["tier"] = tier_for_title(match.get("tournament") or "")


_tier_index = {"at": 0.0, "rows": []}


def tier_index() -> list[tuple[int, str, int]]:
    book = league_book()
    stamp = float(book.get("at") or 0)
    if _tier_index["rows"] and _tier_index["at"] == stamp:
        return _tier_index["rows"]
    rows = []
    for league_id, name in (book.get("names") or {}).items():
        key = norm_name(name)
        if len(key) >= 10:
            rows.append((len(key), key, league_id))
    rows.sort(reverse=True)
    _tier_index.update(at=stamp, rows=rows)
    return rows


def league_bits(key: str) -> tuple[str, str | None, str | None]:
    year = None
    season = None
    core = key
    if len(core) > 4 and core[-4:].isdigit() and core[-4:].startswith("20"):
        year = core[-4:]
        core = core[:-4]
    marker = core.rfind("season")
    if marker >= 0 and core[marker + 6 :].isdigit():
        season = core[marker + 6 :]
        core = core[:marker]
    elif core and core[-1].isdigit():
        digits = ""
        while core and core[-1].isdigit():
            digits = core[-1] + digits
            core = core[:-1]
        if 1 <= len(digits) <= 2:
            season = str(int(digits))
        else:
            core += digits
    return core, season, year


def leagues_match(target: str, key: str) -> bool:
    if key in target or target in key:
        return True
    target_core, target_season, target_year = league_bits(target)
    key_core, key_season, key_year = league_bits(key)
    if len(target_core) < 6 or target_core != key_core:
        return False
    if target_season and key_season and target_season != key_season:
        return False
    if target_year and key_year and target_year != key_year:
        return False
    return True


def league_ids_for(title: str) -> list[int]:
    target = norm_name(title)
    if len(target) < 6:
        return []
    found = []
    for _, key, league_id in tier_index():
        if leagues_match(target, key):
            found.append(league_id)
            if len(found) == 3:
                break
    return found


def league_history(token: str, league_id: int) -> list[dict]:
    cached = _history_cache.get(league_id)
    now = time.time()
    if cached and now - cached["at"] < 120:
        return cached["rows"]
    rows = []
    try:
        body = steam_get(
            "/IDOTA2Match_570/GetMatchHistory/v1/",
            {"key": token, "league_id": league_id, "matches_requested": 20},
        )
        rows = ((body.get("result") or {}).get("matches") or [])
        if not isinstance(rows, list):
            rows = []
    except (urllib.error.URLError, RuntimeError, json.JSONDecodeError, TimeoutError):
        rows = []
    _history_cache[league_id] = {"at": now, "rows": rows}
    return rows


def team_ids_for(name: str) -> set[int]:
    return {team_id for team_id, team_name in _steam_teams.items() if names_match(team_name, name)}


_opendota_lock = threading.Lock()


def opendota_match(match_id: int) -> dict | None:
    with _opendota_lock:
        cached = _opendota_cache.get(match_id)
    if cached:
        return cached
    request = urllib.request.Request(
        f"https://api.opendota.com/api/matches/{match_id}",
        headers={"Accept": "application/json", "User-Agent": "dotaprobezos/0.1"},
    )
    try:
        with urllib.request.urlopen(request, timeout=20, context=SSL_CONTEXT) as response:
            data = json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError):
        return None
    if not isinstance(data, dict) or not data.get("players"):
        return None
    for side, key in (("radiant_name", "radiant_team_id"), ("dire_name", "dire_team_id")):
        team_id = data.get(key)
        name = (data.get(side) or "").strip()
        if isinstance(team_id, int) and name:
            _steam_teams[team_id] = name
    with _opendota_lock:
        _opendota_cache[match_id] = data
    return data


def history_player(player: dict, heroes: dict[int, str]) -> dict:
    hero_id = player.get("hero_id")
    return {
        "name": player.get("personaname") or "",
        "hero": heroes.get(hero_id) or "",
        "hero_slug": _hero_slugs.get(hero_id) if isinstance(hero_id, int) else "",
        "kills": player.get("kills"),
        "deaths": player_deaths(player),
        "assists": player.get("assists"),
        "last_hits": player.get("last_hits"),
        "denies": player.get("denies"),
        "net_worth": player.get("net_worth"),
        "level": player.get("level"),
        "gpm": player.get("gold_per_min"),
        "xpm": player.get("xp_per_min"),
        "items": held_items(player, "item_"),
    }


def history_board(data: dict, heroes: dict[int, str]) -> dict:
    radiant_players = []
    dire_players = []
    for player in data.get("players") or []:
        if not isinstance(player, dict):
            continue
        radiant = player.get("isRadiant")
        if radiant is None and isinstance(player.get("player_slot"), int):
            radiant = player["player_slot"] < 128
        (radiant_players if radiant else dire_players).append(history_player(player, heroes))
    radiant_name = data.get("radiant_name") or "Свет"
    dire_name = data.get("dire_name") or "Тьма"
    return {
        "duration": data.get("duration"),
        "roshan": None,
        "radiant": {
            "name": radiant_name,
            "score": data.get("radiant_score"),
            "players": radiant_players,
            "tower_state": data.get("tower_status_radiant"),
            "barracks_state": data.get("barracks_status_radiant"),
        },
        "dire": {
            "name": dire_name,
            "score": data.get("dire_score"),
            "players": dire_players,
            "tower_state": data.get("tower_status_dire"),
            "barracks_state": data.get("barracks_status_dire"),
        },
        "gold_advantage": data.get("radiant_gold_adv") if isinstance(data.get("radiant_gold_adv"), list) else [],
        "winner": radiant_name if data.get("radiant_win") else dire_name,
    }


def sides_match(board: dict, left: str, right: str) -> bool:
    radiant = (board.get("radiant") or {}).get("name") or ""
    dire = (board.get("dire") or {}).get("name") or ""
    return (names_match(radiant, left) and names_match(dire, right)) or (
        names_match(radiant, right) and names_match(dire, left)
    )


def winner_name(match: dict, winner_id) -> str:
    for team in match.get("teams") or []:
        if winner_id is not None and team.get("id") == winner_id:
            return team.get("name") or ""
    return ""


def series_maps(match: dict) -> list[dict]:
    key = str(match.get("id"))
    cached = _maps_cache.get(key)
    now = time.time()
    ttl = 15 if match.get("status") == "running" else 180
    if cached and now - cached["at"] < ttl and cached.get("rows"):
        return cached["rows"]
    rows = build_series_maps(match)
    if rows:
        _maps_cache[key] = {"at": now, "rows": rows}
    return rows


def steam_league_rows(token: str, title: str) -> list[dict]:
    rows = []
    seen = set()
    league_ids = league_ids_for(title)
    with ThreadPoolExecutor(max_workers=3) as pool:
        histories = pool.map(lambda league_id: league_history(token, league_id), league_ids)
    for history in histories:
        for row in history:
            match_id = row.get("match_id")
            if match_id in seen or not isinstance(match_id, int):
                continue
            seen.add(match_id)
            rows.append(row)
    return rows


def build_series_maps(match: dict) -> list[dict]:
    token = os.environ.get("STEAM_API_KEY", "").strip()
    heroes = hero_names(token) if token else {}
    if token and match.get("status") == "running":
        live_games(token)
    teams = match.get("teams") or []
    left = (teams[0].get("name") if teams else "") or ""
    right = (teams[1].get("name") if len(teams) > 1 else "") or ""
    when = scheduled_unix(match)
    with ThreadPoolExecutor(max_workers=2) as pool:
        steam_job = pool.submit(steam_league_rows, token, match.get("tournament") or "") if token else None
        team_job = pool.submit(team_series_rows, left, right, when)
        rows = steam_job.result() if steam_job else []
        team_rows = team_job.result()
    limit = match.get("bo") if isinstance(match.get("bo"), int) else 3
    limit = max(1, min(limit, 5))
    chosen = list(team_rows)
    have = {row.get("match_id") for row in chosen}
    left_ids = team_ids_for(left)
    right_ids = team_ids_for(right)
    if len(chosen) < limit and left_ids and right_ids:
        for row in rows:
            radiant_id = row.get("radiant_team_id")
            dire_id = row.get("dire_team_id")
            paired = (radiant_id in left_ids and dire_id in right_ids) or (
                radiant_id in right_ids and dire_id in left_ids
            )
            if paired and row.get("match_id") not in have:
                chosen.append(row)
                have.add(row.get("match_id"))
    if not chosen and when is not None:
        near = [
            row
            for row in rows
            if isinstance(row.get("start_time"), int) and abs(row["start_time"] - when) < 14 * 3600
        ]
        near.sort(key=lambda row: abs(row["start_time"] - when))
        chosen = near[:12]
    if when is not None:
        chosen.sort(key=lambda row: abs((row.get("start_time") or 0) - when))
    ordered = chosen[: max(limit, 12)]
    ordered.sort(key=lambda item: item.get("start_time") or 0)

    def board_for(row: dict) -> dict | None:
        data = opendota_match(row["match_id"])
        if not data:
            return None
        board = history_board(data, heroes)
        board["match_id"] = row["match_id"]
        if not sides_match(board, left, right):
            return None
        return board

    with ThreadPoolExecutor(max_workers=4) as pool:
        finished = [board for board in pool.map(board_for, ordered) if board][:limit]
    live = match.get("live")
    live_id = (live or {}).get("match_id")
    if live_id:
        finished = [board for board in finished if board.get("match_id") != live_id]
    pages = match.get("games") or []
    if not pages:
        result = []
        for index, board in enumerate(finished, start=1):
            result.append(
                {
                    "position": index,
                    "status": "finished",
                    "length": board.get("duration"),
                    "winner": board.get("winner") or "",
                    "live": board,
                }
            )
        if live:
            result.append(
                {
                    "position": len(result) + 1,
                    "status": "running",
                    "length": live.get("duration"),
                    "winner": "",
                    "live": live,
                }
            )
        return result
    used = 0
    result = []
    for game in pages:
        entry = {
            "position": game.get("position"),
            "status": game.get("status") or "",
            "length": game.get("length"),
            "winner": winner_name(match, game.get("winner_id")),
            "live": None,
        }
        if game.get("status") == "running" and live:
            entry["live"] = live
            entry["length"] = live.get("duration") or entry["length"]
        elif game.get("status") == "finished" and used < len(finished):
            board = finished[used]
            used += 1
            entry["live"] = board
            entry["length"] = board.get("duration") or entry["length"]
            entry["winner"] = board.get("winner") or entry["winner"]
        result.append(entry)
    return result


def opendota_get(path: str):
    request = urllib.request.Request(
        f"https://api.opendota.com{path}",
        headers={"Accept": "application/json", "User-Agent": "dotaprobezos/0.1"},
    )
    with urllib.request.urlopen(request, timeout=20, context=SSL_CONTEXT) as response:
        return json.loads(response.read().decode("utf-8"))


_rank_teams = {"at": 0.0, "rows": []}
_team_match_cache: dict[int, dict] = {}


def valve_teams() -> list[dict]:
    now = time.time()
    if _rank_teams["rows"] and now - _rank_teams["at"] < 600:
        return _rank_teams["rows"]
    try:
        payload = opendota_get("/api/teams")
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError):
        return _rank_teams["rows"]
    rows = []
    if isinstance(payload, list):
        for index, item in enumerate(payload, start=1):
            if not isinstance(item, dict) or not item.get("name") or not isinstance(item.get("team_id"), int):
                continue
            rows.append(
                {
                    "rank": index,
                    "id": item["team_id"],
                    "name": item["name"],
                    "tag": item.get("tag") or "",
                    "rating": round(item.get("rating") or 0),
                    "wins": item.get("wins") or 0,
                    "losses": item.get("losses") or 0,
                    "logo": item.get("logo_url") or "",
                    "last": item.get("last_match_time") or 0,
                }
            )
    if rows:
        _rank_teams.update(at=now, rows=rows)
    return _rank_teams["rows"]


# Старые карточки OpenDota, которые уже не являются текущей командой.
REPLACED_TEAMS = {
    9572001: 9824702,  # TEAM VISION -> PARIVISION
    10150538: 15,  # пустая LGD -> действующая LGD
}
NAME_ALIASES = {
    "vision": 9824702,
    "vsn": 9824702,
    "parivision": 9824702,
    "pv": 9824702,
}


def team_by_id(team_id: int) -> dict | None:
    team_id = REPLACED_TEAMS.get(team_id, team_id)
    return next((row for row in valve_teams() if row["id"] == team_id), None)


def catalog_team(name: str) -> dict | None:
    target = norm_name(name)
    if len(target) < 2:
        return None
    alias = NAME_ALIASES.get(target)
    if alias:
        found = team_by_id(alias)
        if found:
            return found
    exact = [
        row
        for row in valve_teams()
        if row["id"] not in REPLACED_TEAMS and norm_name(row["name"]) == target
    ]
    if exact:
        exact.sort(key=lambda row: row.get("last") or 0, reverse=True)
        return exact[0]
    tagged = [
        row
        for row in valve_teams()
        if row["id"] not in REPLACED_TEAMS and norm_name(row.get("tag")) == target and len(target) >= 2
    ]
    if not tagged:
        return None
    tagged.sort(key=lambda row: row.get("last") or 0, reverse=True)
    return tagged[0]


_pro_matches = {"at": 0.0, "by_id": {}}


def pro_match_index() -> dict:
    now = time.time()
    if _pro_matches["by_id"] and now - _pro_matches["at"] < 600:
        return _pro_matches["by_id"]
    try:
        payload = opendota_get("/api/proMatches")
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError):
        return _pro_matches["by_id"]
    by_id = {}
    if isinstance(payload, list):
        for row in payload:
            if isinstance(row, dict) and isinstance(row.get("match_id"), int):
                by_id[row["match_id"]] = row
    if by_id:
        _pro_matches.update(at=now, by_id=by_id)
    return _pro_matches["by_id"]


def team_match_rows(team_id: int) -> list[dict]:
    cached = _team_match_cache.get(team_id)
    now = time.time()
    if cached and now - cached["at"] < 600:
        return cached["rows"]
    try:
        payload = opendota_get(f"/api/teams/{team_id}/matches")
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError):
        return cached["rows"] if cached else []
    rows = payload if isinstance(payload, list) else []
    _team_match_cache[team_id] = {"at": now, "rows": rows}
    return rows


def team_series_rows(left: str, right: str, when: float | None) -> list[dict]:
    home = catalog_team(left)
    other = right
    if not home:
        home = catalog_team(right)
        other = left
    if not home:
        return []
    picked = []
    for row in team_match_rows(home["id"]):
        if not isinstance(row, dict) or not isinstance(row.get("match_id"), int):
            continue
        if not names_match(row.get("opposing_team_name") or "", other):
            continue
        start = row.get("start_time")
        if when is not None and isinstance(start, int) and abs(start - when) > 36 * 3600:
            continue
        picked.append(row)
    if when is not None:
        picked.sort(key=lambda row: abs((row.get("start_time") or 0) - when))
    return picked[:6]


FRESH_TEAM_SECONDS = 150 * 86400
DIVISIONS = ("europe", "americas", "se_asia", "china")
_ladder_lock = threading.Lock()
_ladder: dict[str, dict] = {}
_pros = {"at": 0.0, "by_account": {}, "by_name_tag": {}, "by_name": {}}
_hero_rows: dict[int, dict] = {}
_roster_cache: dict[tuple, dict] = {}


def active_teams() -> list[dict]:
    now = time.time()
    fresh = []
    for row in valve_teams():
        last = row.get("last") or 0
        if row["id"] in REPLACED_TEAMS:
            continue
        if isinstance(last, int) and last > 0 and now - last <= FRESH_TEAM_SECONDS:
            ensure_logo(row)
            fresh.append(row)
    ranked = []
    for index, row in enumerate(fresh, start=1):
        ranked.append({**row, "rank": index})
    return ranked


def dota_get(url: str):
    request = urllib.request.Request(
        url,
        headers={"Accept": "application/json", "User-Agent": "Mozilla/5.0"},
    )
    with urllib.request.urlopen(request, timeout=25, context=SSL_CONTEXT) as response:
        return json.loads(response.read().decode("utf-8"))


_pro_lock = threading.Lock()


def pro_book() -> dict:
    now = time.time()
    with _pro_lock:
        if _pros["by_account"] and now - _pros["at"] < 3600:
            return _pros
    try:
        payload = opendota_get("/api/proPlayers")
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError):
        return _pros
    by_account = {}
    by_name_tag = {}
    by_name: dict[str, list] = {}
    if isinstance(payload, list):
        for player in payload:
            if not isinstance(player, dict) or not isinstance(player.get("account_id"), int):
                continue
            by_account[player["account_id"]] = player
            name = norm_name(player.get("name"))
            tag = norm_name(player.get("team_tag"))
            if name:
                by_name_tag[(name, tag)] = player
                by_name.setdefault(name, []).append(player)
    if by_account:
        with _pro_lock:
            _pros.update(at=now, by_account=by_account, by_name_tag=by_name_tag, by_name=by_name)
    return _pros


def match_pro(name: str, tag: str) -> dict | None:
    book = pro_book()
    found = book["by_name_tag"].get((norm_name(name), norm_name(tag)))
    if found:
        return found
    same = book["by_name"].get(norm_name(name)) or []
    if tag:
        tagged = [player for player in same if norm_name(player.get("team_tag")) == norm_name(tag)]
        if len(tagged) == 1:
            return tagged[0]
    if len(same) == 1:
        return same[0]
    return None


def load_division(division: str) -> dict:
    if division not in DIVISIONS:
        division = "europe"
    now = time.time()
    with _ladder_lock:
        cached = _ladder.get(division)
        if cached and now - cached["at"] < 600:
            return cached
    try:
        payload = dota_get(
            "https://www.dota2.com/webapi/ILeaderboard/GetDivisionLeaderboard/v0001"
            f"?division={division}&leaderboard=0"
        )
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError):
        with _ladder_lock:
            return _ladder.get(division) or {"at": 0.0, "rows": [], "index": {}}
    board = payload.get("leaderboard") if isinstance(payload, dict) else []
    if not isinstance(board, list):
        board = []
    index = {}
    rows = []
    for item in board:
        if not isinstance(item, dict):
            continue
        name = item.get("name") or ""
        tag = item.get("team_tag") or ""
        rank = item.get("rank")
        key = (norm_name(name), norm_name(tag))
        if key[0] and isinstance(rank, int) and key not in index:
            index[key] = rank
        if len(rows) >= 300 or not isinstance(rank, int):
            continue
        pro = match_pro(name, tag)
        raw_team = item.get("team_id")
        team_id = raw_team if isinstance(raw_team, int) else None
        club = team_by_id(team_id) if team_id else None
        if club is None and tag:
            club = catalog_team(tag)
        rows.append(
            {
                "rank": rank,
                "name": name,
                "team_tag": (club or {}).get("tag") or tag,
                "account_id": pro.get("account_id") if pro else None,
                "logo": (club or {}).get("logo") or "",
                "team": (club or {}).get("name") or (pro or {}).get("team_name") or "",
            }
        )
    stored = {"at": time.time(), "rows": rows, "index": index}
    with _ladder_lock:
        _ladder[division] = stored
    return stored


def warm_ladder() -> None:
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(load_division, DIVISIONS))


def ladder_place(name: str, tag: str) -> int | None:
    if "europe" not in _ladder:
        load_division("europe")
    target = (norm_name(name), norm_name(tag))
    best = None
    for division in DIVISIONS:
        rank = load_division(division)["index"].get(target)
        if isinstance(rank, int) and (best is None or rank < best):
            best = rank
    return best


def player_hero_rows(account_id: int, names: dict[int, str]) -> list[dict]:
    cached = _hero_rows.get(account_id)
    now = time.time()
    if cached and now - cached["at"] < 1800:
        return cached["rows"]
    try:
        payload = opendota_get(f"/api/players/{account_id}/heroes")
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError):
        return cached["rows"] if cached else []
    rows = []
    for hero in payload if isinstance(payload, list) else []:
        if not isinstance(hero, dict):
            continue
        games = hero.get("games") or 0
        if games <= 0:
            continue
        hero_id = hero.get("hero_id")
        rows.append(
            {
                "hero": names.get(hero_id) or "",
                "hero_slug": _hero_slugs.get(hero_id) if isinstance(hero_id, int) else "",
                "games": games,
                "winrate": round(100 * (hero.get("win") or 0) / games),
            }
        )
    rows.sort(key=lambda item: item["games"], reverse=True)
    _hero_rows[account_id] = {"at": now, "rows": rows}
    return rows


_media_lock = threading.Lock()
_portrait_cache: dict[str, dict] = {}
_league_logos: dict[str, str] = {}
_file_urls: dict[str, str] = {}
LEAGUE_FILES = (
    ("dreamleague", "File:DreamLeague 2023 icon lightmode.png"),
    ("blast", "File:BLAST SLAM Dota icon lightmode.png"),
    ("esportsprocircuit", "File:Esports Pro Circuit icon lightmode.png"),
    ("epl", "File:European Pro League allmode.png"),
    ("cisbattle", "File:NarodCast allmode.png"),
    ("esl", "File:ESL One 2025 icon lightmode.png"),
    ("worldcup", "File:Esports World Cup 2024 icon lightmode.png"),
    ("international", "File:The International 2025 icon lightmode.png"),
)


def liquipedia_get(params: dict):
    query = urllib.parse.urlencode(params)
    request = urllib.request.Request(
        f"https://liquipedia.net/dota2/api.php?{query}",
        headers={
            "User-Agent": "dotaprobezos/0.1 (personal dota schedule)",
            "Accept": "application/json",
            "Accept-Encoding": "gzip",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=6, context=SSL_CONTEXT) as response:
            raw = response.read()
            if response.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return json.loads(raw.decode("utf-8"))
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError, OSError, gzip.BadGzipFile):
        return {}


def file_url(title: str, network: bool = True) -> str:
    if not title:
        return ""
    if title in _file_urls:
        return _file_urls[title]
    if not network:
        return ""
    body = liquipedia_get(
        {"action": "query", "format": "json", "prop": "imageinfo", "iiprop": "url", "titles": title}
    )
    url = ""
    pages = ((body.get("query") or {}).get("pages") or {}) if isinstance(body, dict) else {}
    for page in pages.values():
        info = page.get("imageinfo") if isinstance(page, dict) else None
        if info and isinstance(info[0], dict):
            url = info[0].get("url") or ""
    _file_urls[title] = url
    disk_store("file-urls.json", {"urls": _file_urls})
    return url


def page_images(title: str) -> tuple[list, str]:
    body = liquipedia_get(
        {
            "action": "query",
            "format": "json",
            "prop": "images",
            "imlimit": "50",
            "redirects": "1",
            "titles": title,
        }
    )
    if not isinstance(body, dict):
        return [], title
    query = body.get("query") or {}
    redirects = query.get("redirects") or []
    resolved = title
    if redirects and isinstance(redirects[-1], dict) and redirects[-1].get("to"):
        resolved = redirects[-1]["to"]
    images = []
    for page in (query.get("pages") or {}).values():
        if isinstance(page, dict) and not page.get("missing"):
            images.extend(page.get("images") or [])
    return images, resolved


def portrait_needles(name: str) -> list[str]:
    raw = re.sub(r"\s*\(.*\)", "", name).strip().lower().replace("_", " ")
    plain = re.sub(r"[^0-9a-z ]", "", raw).strip()
    needles = []
    for item in (raw, plain):
        if len(item) >= 3 and item not in needles:
            needles.append(item)
    return needles


def pick_portrait(name: str, files: list) -> str:
    needles = portrait_needles(name)
    if not needles:
        return ""
    best = ""
    best_key = (-1, False)
    blocked = ("icon", "allmode", "logo", "gameasset", "wikiasset", "itemicon", "ability", "darkmode", "lightmode")
    for item in files:
        title = item.get("title") if isinstance(item, dict) else ""
        if not isinstance(title, str):
            continue
        low = title.lower().replace("_", " ")
        if any(word in low for word in blocked):
            continue
        label = low[5:].lstrip() if low.startswith("file:") else low
        if not any(label.startswith(needle) for needle in needles):
            continue
        years = [int(year) for year in re.findall(r"20\d\d", label)]
        event = any(word in label for word in ("world cup", "blast", "epicenter", "masters", "slam", "wallachia", "dota 2"))
        key = (label.endswith(".webp"), not event, max(years) if years else 0)
        if key >= best_key:
            best_key = key
            best = title
    return best


def search_titles(name: str) -> list[str]:
    queries = [name.strip()]
    plain = re.sub(r"[^0-9A-Za-z ._-]", "", name).replace("_", " ").strip()
    if plain and plain.lower() not in {item.lower() for item in queries}:
        queries.append(plain)
    found = []
    for query in queries:
        if not query:
            continue
        body = liquipedia_get({"action": "opensearch", "format": "json", "limit": "5", "search": query})
        rows = body[1] if isinstance(body, list) and len(body) > 1 and isinstance(body[1], list) else []
        for title in rows:
            if isinstance(title, str) and "/" not in title and title not in found:
                found.append(title)
    found.sort(key=lambda title: 0 if "player" in title.lower() else 1)
    return found


def fetch_portrait(name: str) -> str:
    titles = [name.strip()]
    for title in search_titles(name):
        if title.lower() not in {item.lower() for item in titles}:
            titles.append(title)
    chosen = ""
    for title in titles[:3]:
        images, resolved = page_images(title)
        chosen = pick_portrait(resolved, images) or pick_portrait(name, images)
        if chosen:
            break
    return file_url(chosen) if chosen else ""


def cached_media(path: str, key: str) -> str | None:
    saved = disk_load(path) or {}
    urls = saved.get("urls") if isinstance(saved.get("urls"), dict) else {}
    entry = urls.get(key)
    if isinstance(entry, dict) and time.time() - float(entry.get("at") or 0) < 7 * 86400:
        return entry.get("url") or ""
    return None


def store_media(path: str, key: str, url: str) -> None:
    with _media_lock:
        saved = disk_load(path) or {}
        urls = saved.get("urls") if isinstance(saved.get("urls"), dict) else {}
        urls[key] = {"url": url, "at": time.time()}
        disk_store(path, {"urls": urls})


def public_image(url: str) -> str:
    parsed = urllib.parse.urlparse(url or "")
    host = (parsed.hostname or "").lower()
    if parsed.scheme == "https" and host in {"liquipedia.net", "www.liquipedia.net"}:
        return "/api/media?u=" + urllib.parse.quote(url, safe="")
    return url or ""


def image_type(data: bytes, fallback: str) -> str:
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:6] in {b"GIF87a", b"GIF89a"}:
        return "image/gif"
    return fallback if fallback.startswith("image/") else ""


def load_media(url: str) -> tuple[bytes, str] | None:
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or host not in {"liquipedia.net", "www.liquipedia.net"}:
        return None
    folder = ROOT / "cache" / "media"
    digest = hashlib.sha256(url.encode()).hexdigest()
    blob = folder / digest
    kind_path = folder / f"{digest}.type"
    if blob.is_file() and kind_path.is_file():
        kind = kind_path.read_text().strip()
        if kind.startswith("image/"):
            return blob.read_bytes(), kind
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "dotaprobezos/0.1 (personal dota schedule)",
            "Accept": "image/webp,image/png,image/jpeg,image/*;q=0.8",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=20, context=SSL_CONTEXT) as response:
            data = response.read()
            kind = image_type(data, response.headers.get("Content-Type") or "")
    except (urllib.error.URLError, TimeoutError, OSError):
        return None
    if not kind.startswith("image/") or len(data) < 32:
        return None
    try:
        folder.mkdir(parents=True, exist_ok=True)
        temporary = folder / f"{digest}.tmp"
        temporary.write_bytes(data)
        temporary.replace(blob)
        kind_path.write_text(kind)
    except OSError:
        return data, kind
    return data, kind


def portrait_url(name: str) -> str:
    key = norm_name(name)
    if not key:
        return ""
    with _media_lock:
        cached = _portrait_cache.get(key)
        if cached and time.time() - cached["at"] < 7 * 86400:
            return public_image(cached["url"])
    stored = cached_media("portraits.json", key)
    if stored is not None:
        with _media_lock:
            _portrait_cache[key] = {"at": time.time(), "url": stored}
        return public_image(stored)
    url = fetch_portrait(name)
    with _media_lock:
        _portrait_cache[key] = {"at": time.time(), "url": url}
    store_media("portraits.json", key, url)
    return public_image(url)


def league_logo(name: str, network: bool = True) -> str:
    key = norm_name(name)
    if not key:
        return ""
    low = (name or "").lower().replace(" ", "")
    filename = ""
    for token, candidate in LEAGUE_FILES:
        if token in low:
            filename = candidate
            break
    if filename:
        url = file_url(filename, network=network)
        if url:
            _league_logos[key] = url
            store_media("league-logos.json", key, url)
            return public_image(url)
        if not network:
            return public_image(_league_logos.get(key) or "")
    if key in _league_logos:
        return public_image(_league_logos[key])
    stored = cached_media("league-logos.json", key)
    if stored is not None:
        _league_logos[key] = stored
        return public_image(stored)
    if not network:
        return ""
    _league_logos[key] = ""
    store_media("league-logos.json", key, "")
    return ""


def roster_cards(team_id: int, tag: str, with_heroes: bool) -> list[dict]:
    key = (team_id, with_heroes)
    cached = _roster_cache.get(key)
    now = time.time()
    if cached and now - cached["at"] < 600:
        return cached["rows"]
    try:
        players = opendota_get(f"/api/teams/{team_id}/players")
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError):
        return cached["rows"] if cached else []
    current = [
        player
        for player in players
        if isinstance(player, dict) and player.get("is_current_team_member") and isinstance(player.get("account_id"), int)
    ] if isinstance(players, list) else []
    current.sort(key=lambda player: player.get("games_played") or 0, reverse=True)
    current = current[:5]
    book = pro_book()
    token = os.environ.get("STEAM_API_KEY", "").strip()
    names = hero_names(token) if with_heroes else {}

    def one(player: dict) -> dict:
        account = player["account_id"]
        pro = book["by_account"].get(account)
        person = player.get("name") or (pro or {}).get("name") or "Игрок"
        person_tag = (pro or {}).get("team_tag") or tag
        return {
            "account_id": account,
            "name": person,
            "avatar": portrait_url(person),
            "ladder": ladder_place(person, person_tag),
            "games": player.get("games_played") or 0,
            "heroes": player_hero_rows(account, names)[:3] if with_heroes else [],
        }

    with ThreadPoolExecutor(max_workers=5) as pool:
        rows = list(pool.map(one, current))
    _roster_cache[key] = {"at": now, "rows": rows}
    return rows


def lineup_for(name: str) -> dict | None:
    team = catalog_team(name)
    if not team:
        return None
    shown = next((row for row in active_teams() if row["id"] == team["id"]), team)
    return {
        "id": team["id"],
        "name": team["name"],
        "tag": team.get("tag") or "",
        "logo": team.get("logo") or "",
        "rank": shown.get("rank"),
        "players": roster_cards(team["id"], team.get("tag") or "", False),
    }


def replay_view(match_id: int) -> dict | None:
    data = opendota_match(match_id)
    if not data:
        return None
    token = os.environ.get("STEAM_API_KEY", "").strip()
    board = history_board(data, hero_names(token) if token else {})
    league = data.get("league")
    league_name = league.get("name") if isinstance(league, dict) else ""
    return {
        "league": league_name or "",
        "radiant": (board.get("radiant") or {}).get("name") or "",
        "dire": (board.get("dire") or {}).get("name") or "",
        "winner": board.get("winner") or "",
        "start": data.get("start_time"),
        "maps": [
            {
                "position": 1,
                "status": "finished",
                "length": data.get("duration"),
                "winner": board.get("winner") or "",
                "live": {
                    "duration": board.get("duration"),
                    "roshan": None,
                    "radiant": board.get("radiant"),
                    "dire": board.get("dire"),
                },
            }
        ],
    }


_team_pages: dict[int, dict] = {}
_maps_cache: dict[str, dict] = {}


def freshen_rank(body: dict) -> dict:
    team = body.get("team") if isinstance(body, dict) else None
    if not isinstance(team, dict):
        return body
    shown = next((row for row in active_teams() if row["id"] == team.get("id")), None)
    if shown:
        team["rank"] = shown.get("rank")
        team["rating"] = shown.get("rating")
    return body


def team_page(team_id: int) -> dict | None:
    team_id = REPLACED_TEAMS.get(team_id, team_id)
    cached = _team_pages.get(team_id)
    now = time.time()
    if cached and now - cached["at"] < 900:
        return freshen_rank(cached["body"])
    base = team_by_id(team_id)
    if not base:
        return None
    shown = next((row for row in active_teams() if row["id"] == team_id), base)
    roster = roster_cards(team_id, base.get("tag") or "", True)
    rows = [row for row in team_match_rows(team_id) if isinstance(row, dict)]
    recent = rows[:15]
    recent_wins = 0
    for row in recent:
        radiant = bool(row.get("radiant"))
        if bool(row.get("radiant_win")) == radiant:
            recent_wins += 1
    durations = pro_match_index()
    results = []
    for row in rows[:20]:
        radiant = bool(row.get("radiant"))
        won = bool(row.get("radiant_win")) == radiant
        ours = row.get("radiant_score") if radiant else row.get("dire_score")
        theirs = row.get("dire_score") if radiant else row.get("radiant_score")
        opponent = row.get("opposing_team_name") or ""
        club = catalog_team(opponent)
        extra = durations.get(row.get("match_id")) or {}
        duration = extra.get("duration") if isinstance(extra.get("duration"), int) else None
        results.append(
            {
                "match_id": row.get("match_id"),
                "opponent": opponent,
                "opponent_logo": (club or {}).get("logo") or "",
                "opponent_tag": (club or {}).get("tag") or "",
                "score": f"{ours} : {theirs}",
                "result": "win" if won else "loss",
                "start": row.get("start_time"),
                "league": row.get("league_name") or "",
                "league_logo": league_logo(row.get("league_name") or ""),
                "duration": duration,
            }
        )
    body = {
        "team": {**base, "rank": shown.get("rank") or base.get("rank")},
        "winrate": round(100 * recent_wins / len(recent)) if recent else 0,
        "roster": roster,
        "matches": results,
        "form": [1 if item["result"] == "win" else 0 for item in reversed(results)],
    }
    _team_pages[team_id] = {"at": now, "body": body}
    return body


_player_list = {"at": 0.0, "rows": []}
_player_pages: dict[int, dict] = {}


def player_rankings() -> list[dict]:
    now = time.time()
    if _player_list["rows"] and now - _player_list["at"] < 1800:
        return _player_list["rows"]
    rows = []
    for team in valve_teams()[:12]:
        try:
            members = opendota_get(f"/api/teams/{team['id']}/players")
        except (urllib.error.URLError, json.JSONDecodeError, TimeoutError):
            continue
        if not isinstance(members, list):
            continue
        for member in members:
            if not isinstance(member, dict) or not member.get("is_current_team_member"):
                continue
            games = member.get("games_played") or 0
            wins = member.get("wins") or 0
            rows.append(
                {
                    "account_id": member.get("account_id"),
                    "name": member.get("name") or "Игрок",
                    "team": team["name"],
                    "team_id": team["id"],
                    "rank": team["rank"],
                    "games": games,
                    "winrate": round(100 * wins / games) if games else 0,
                }
            )
    if rows:
        _player_list.update(at=now, rows=rows)
    return _player_list["rows"]


def player_page(account_id: int) -> dict | None:
    cached = _player_pages.get(account_id)
    now = time.time()
    if cached and now - cached["at"] < 600:
        return cached["body"]
    try:
        with ThreadPoolExecutor(max_workers=3) as pool:
            profile_job = pool.submit(opendota_get, f"/api/players/{account_id}")
            recent_job = pool.submit(opendota_get, f"/api/players/{account_id}/recentMatches")
            heroes_job = pool.submit(opendota_get, f"/api/players/{account_id}/heroes")
            profile_body = profile_job.result()
            recent = recent_job.result()
            heroes = heroes_job.result()
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError):
        return cached["body"] if cached else None
    profile = profile_body.get("profile") if isinstance(profile_body, dict) else {}
    if not isinstance(profile, dict):
        profile = {}
    token = os.environ.get("STEAM_API_KEY", "").strip()
    names = hero_names(token) if token else {}
    listed = next((row for row in _player_list["rows"] if row.get("account_id") == account_id), {})
    pro = pro_book()["by_account"].get(account_id) or {}
    games = []
    kills = deaths = assists = gpm_sum = 0
    counted = 0
    recent_wins = 0
    for item in recent if isinstance(recent, list) else []:
        if not isinstance(item, dict):
            continue
        slot = item.get("player_slot") if isinstance(item.get("player_slot"), int) else 0
        won = bool(item.get("radiant_win")) == (slot < 128)
        hero_id = item.get("hero_id")
        kills += item.get("kills") or 0
        deaths += item.get("deaths") or 0
        assists += item.get("assists") or 0
        gpm_sum += item.get("gold_per_min") or 0
        counted += 1
        if won:
            recent_wins += 1
        games.append(
            {
                "hero": names.get(hero_id) or "",
                "hero_slug": _hero_slugs.get(hero_id) if isinstance(hero_id, int) else "",
                "kills": item.get("kills") or 0,
                "deaths": item.get("deaths") or 0,
                "assists": item.get("assists") or 0,
                "gpm": item.get("gold_per_min") or 0,
                "result": "win" if won else "loss",
                "start": item.get("start_time"),
            }
        )
        if len(games) >= 15:
            break
    hero_rows = []
    for hero in heroes if isinstance(heroes, list) else []:
        if not isinstance(hero, dict):
            continue
        played = hero.get("games") or 0
        if played <= 0:
            continue
        hero_id = hero.get("hero_id")
        hero_rows.append(
            {
                "hero": names.get(hero_id) or "",
                "hero_slug": _hero_slugs.get(hero_id) if isinstance(hero_id, int) else "",
                "games": played,
                "winrate": round(100 * (hero.get("win") or 0) / played),
            }
        )
    hero_rows.sort(key=lambda item: item["games"], reverse=True)
    person = profile.get("name") or profile.get("personaname") or listed.get("name") or "Игрок"
    body = {
        "account_id": account_id,
        "name": person,
        "avatar": portrait_url(person),
        "country": profile.get("loccountrycode") or "",
        "team": listed.get("team") or pro.get("team_name") or "",
        "team_id": listed.get("team_id") or pro.get("team_id"),
        "rank": listed.get("rank"),
        "leaderboard": profile_body.get("leaderboard_rank") if isinstance(profile_body, dict) else None,
        "winrate": round(100 * recent_wins / counted) if counted else 0,
        "wins": recent_wins,
        "losses": counted - recent_wins,
        "kda": f"{round(kills / counted, 1)}/{round(deaths / counted, 1)}/{round(assists / counted, 1)}" if counted else "—",
        "gpm": round(gpm_sum / counted) if counted else 0,
        "matches": games,
        "heroes": hero_rows[:5],
        "form": [1 if item["result"] == "win" else 0 for item in reversed(games)],
    }
    _player_pages[account_id] = {"at": now, "body": body}
    return body


def find_match(match_id: str) -> dict | None:
    payload()
    pools = [_cache.get("matches") or []]
    if os.environ.get("STEAM_API_KEY", "").strip():
        pools.append(steam_cards())
    for pool in pools:
        for match in pool:
            if str(match.get("id")) == match_id:
                return match
    return None


_ready_payload = {"at": 0.0, "status": 200, "body": None}
_payload_lock = threading.Lock()
_payload_building = False


def build_payload() -> tuple[int, dict]:
    now = time.time()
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

    live = []
    if status == 200:
        stamp_tiers(matches)
        attached = copy.deepcopy(matches)
        finished = threading.Event()

        def enrich() -> None:
            try:
                attach_live(attached)
                for match in attached:
                    if not match.get("league_logo"):
                        match["league_logo"] = league_logo(match.get("league") or match.get("tournament") or "")
                    for team in match.get("teams") or []:
                        if isinstance(team, dict):
                            fill_logo(team)
                live_rows = live_duplicates(attached)
                _cache.update(at=time.time(), matches=attached, source=source, error=error)
                _ready_payload.update(
                    at=time.time(),
                    status=status,
                    body={"source": source, "error": error, "matches": attached, "live": live_rows},
                )
            finally:
                finished.set()

        worker = threading.Thread(target=enrich, daemon=True)
        worker.start()
        if finished.wait(4):
            body = _ready_payload["body"]
            if isinstance(body, dict):
                return status, body
        _cache.update(at=now, matches=matches, source=source, error=error)
        return status, {"source": source, "error": error, "matches": matches, "live": live}

    _cache.update(at=now, matches=matches, source=source, error=error)
    return status, {"source": source, "error": error, "matches": matches, "live": live}


def refresh_payload() -> None:
    global _payload_building
    with _payload_lock:
        if _payload_building:
            return
        _payload_building = True
    try:
        status, body = build_payload()
        if body.get("matches") or _ready_payload["body"] is None:
            _ready_payload.update(at=time.time(), status=status, body=body)
        threading.Thread(target=fill_missing_logos, daemon=True).start()
    finally:
        with _payload_lock:
            _payload_building = False


def fill_missing_logos() -> None:
    matches = (_ready_payload.get("body") or {}).get("matches") or _cache.get("matches") or []
    for match in matches:
        if not isinstance(match, dict):
            continue
        if not match.get("league_logo"):
            match["league_logo"] = league_logo(match.get("league") or match.get("tournament") or "")
        for team in match.get("teams") or []:
            if isinstance(team, dict):
                fill_logo(team)


def payload() -> tuple[int, dict]:
    body = _ready_payload["body"]
    age = time.time() - float(_ready_payload["at"] or 0)
    if isinstance(body, dict) and age < 20:
        return int(_ready_payload["status"]), body
    if isinstance(body, dict):
        threading.Thread(target=refresh_payload, daemon=True).start()
        return int(_ready_payload["status"]), body
    worker = threading.Thread(target=refresh_payload, daemon=True)
    worker.start()
    worker.join(10)
    body = _ready_payload["body"]
    if isinstance(body, dict):
        return int(_ready_payload["status"]), body
    return 200, {"source": "loading", "error": "Расписание ещё загружается", "matches": [], "live": []}


_hero_stats = {"at": 0.0, "rows": []}


def hero_catalog() -> list[dict]:
    now = time.time()
    if _hero_stats["rows"] and now - _hero_stats["at"] < 3600:
        return _hero_stats["rows"]
    try:
        payload = opendota_get("/api/heroStats")
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError):
        return _hero_stats["rows"]
    rows = []
    if isinstance(payload, list):
        for item in payload:
            if not isinstance(item, dict):
                continue
            picks = item.get("pro_pick") or 0
            wins = item.get("pro_win") or 0
            code = str(item.get("name") or "")
            slug = code[len("npc_dota_hero_") :] if code.startswith("npc_dota_hero_") else ""
            rows.append(
                {
                    "id": item.get("id"),
                    "name": item.get("localized_name") or slug or "Герой",
                    "slug": slug,
                    "attr": item.get("primary_attr") or "",
                    "picks": picks,
                    "bans": item.get("pro_ban") or 0,
                    "winrate": round(100 * wins / picks) if picks else 0,
                }
            )
    rows.sort(key=lambda row: row["picks"], reverse=True)
    if rows:
        _hero_stats.update(at=now, rows=rows)
    return rows


_series_pages: dict[int, dict] = {}


def playoff_round(name: str) -> bool:
    low = (name or "").lower()
    words = ("bracket", "final", "semi", "quarter", "decider", "playoff", "upper", "lower")
    return any(word in low for word in words)


def group_tournament(name: str) -> bool:
    return bool(re.search(r"\bgroup\s+[a-z0-9]+\b|\bгруппа\s+[a-zа-я0-9]+\b", name or "", re.I))


def brief_match(match: dict) -> dict:
    results = match.get("results") or []
    opponents = list(match.get("opponents") or [])
    while len(opponents) < 2:
        opponents.append(None)
    raw_name = (match.get("name") or "").strip()
    round_name = raw_name.split(":", 1)[0].strip() if ":" in raw_name else raw_name
    sources = []
    for item in match.get("previous_matches") or []:
        if not isinstance(item, dict) or not isinstance(item.get("match_id"), int):
            continue
        kind = item.get("type") if item.get("type") in {"winner", "loser"} else ""
        sources.append({"id": item["match_id"], "type": kind})
    return {
        "id": match.get("id"),
        "round": round_name,
        "status": match.get("status") or "",
        "bo": match.get("number_of_games") or 1,
        "scheduled_at": match.get("scheduled_at") or match.get("begin_at"),
        "teams": [team_view(opponents[0], results), team_view(opponents[1], results)],
        "sources": sources,
    }


def standing_row(item: dict) -> dict:
    team = item.get("team") or {}
    return {
        "rank": item.get("rank"),
        "wins": item.get("wins") or 0,
        "losses": item.get("losses") or 0,
        "map_wins": item.get("game_wins") or 0,
        "map_losses": item.get("game_losses") or 0,
        "name": team.get("name") or "TBD",
        "acronym": team.get("acronym") or "",
        "logo": team.get("dark_mode_image_url") or team.get("image_url") or "",
        "logo_light": team.get("image_url") or "",
        "logo_dark": team.get("dark_mode_image_url") or "",
    }


def serie_page(serie_id: int) -> dict | None:
    now = time.time()
    cached = _series_pages.get(serie_id)
    if cached and cached.get("body") and now - cached["at"] < 600:
        return cached["body"]
    token = os.environ.get("PANDASCORE_TOKEN", "").strip()
    if not token:
        return cached["body"] if cached else None
    try:
        info = panda_json(token, f"/series/{serie_id}")
        tournaments = panda_json(token, f"/series/{serie_id}/tournaments", {"sort": "begin_at", "per_page": 50})
    except (RuntimeError, urllib.error.URLError, json.JSONDecodeError, TimeoutError, OSError):
        return cached["body"] if cached else None
    if not isinstance(info, dict) or not isinstance(tournaments, list):
        return cached["body"] if cached else None
    league = info.get("league") or {}
    league_name = (league.get("name") or "").strip()
    serie_name = (info.get("full_name") or info.get("name") or "").strip()
    if league_name and serie_name and serie_name.lower() not in league_name.lower() and league_name.lower() not in serie_name.lower():
        title = f"{league_name} · {serie_name}"
    else:
        title = league_name or serie_name or "Турнир"
    stages = []
    for tour in tournaments:
        if not isinstance(tour, dict) or not isinstance(tour.get("id"), int):
            continue
        matches = []
        table = []
        if tour.get("has_bracket"):
            try:
                raw = panda_json(token, f"/tournaments/{tour['id']}/brackets", {"per_page": 100})
            except (RuntimeError, urllib.error.URLError, json.JSONDecodeError, TimeoutError, OSError):
                raw = []
            if isinstance(raw, list):
                matches = [brief_match(item) for item in raw if isinstance(item, dict)]
        playoff = any(playoff_round(item["round"]) for item in matches)
        if not playoff:
            try:
                raw = panda_json(token, f"/tournaments/{tour['id']}/standings", {"per_page": 100})
            except (RuntimeError, urllib.error.URLError, json.JSONDecodeError, TimeoutError, OSError):
                raw = []
            if isinstance(raw, list):
                table = [standing_row(item) for item in raw if isinstance(item, dict)]
            if table:
                matches = []
        stages.append(
            {
                "name": tour.get("name") or "Этап",
                "kind": "group" if group_tournament(tour.get("name") or "") else "bracket" if matches and playoff else "group" if table else "matches",
                "begin": tour.get("begin_at") or "",
                "matches": matches,
                "table": table,
            }
        )
    stages.sort(key=lambda stage: (0 if stage["kind"] != "bracket" else 1, stage["begin"] or ""))
    body = {
        "id": serie_id,
        "name": title,
        "logo": league.get("dark_mode_image_url") or league.get("image_url") or league_logo(league_name),
        "logo_light": league.get("image_url") or "",
        "logo_dark": league.get("dark_mode_image_url") or "",
        "stages": stages,
    }
    _series_pages[serie_id] = {"at": now, "body": body}
    return body


INK_HOSTS = {
    "steamcdn-a.akamaihd.net",
    "steamusercontent-a.akamaihd.net",
    "cdn.steamusercontent.com",
    "cdn.cloudflare.steamstatic.com",
    "cdn-api.pandascore.co",
    "cdn.pandascore.co",
    "images.pandascore.co",
    "liquipedia.net",
    "www.liquipedia.net",
}
_ink_cache: dict[str, bool] = {}


def png_is_dark(data: bytes) -> bool | None:
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    position = 8
    width = height = depth = color = None
    chunks = []
    palette = b""
    transparency = b""
    while position + 8 <= len(data):
        length = struct.unpack(">I", data[position : position + 4])[0]
        kind = data[position + 4 : position + 8]
        position += 8
        if position + length + 4 > len(data):
            return None
        chunk = data[position : position + length]
        position += length + 4
        if kind == b"IHDR":
            width, height, depth, color = struct.unpack(">IIBB", chunk[:10])
        elif kind == b"IDAT":
            chunks.append(chunk)
        elif kind == b"PLTE":
            palette = chunk
        elif kind == b"tRNS":
            transparency = chunk
        elif kind == b"IEND":
            break
    if not width or not height or depth != 8 or color not in (2, 3, 6) or (color == 3 and not palette) or width > 1200 or height > 1200:
        return None
    channels = 1 if color == 3 else 4 if color == 6 else 3
    try:
        raw = zlib.decompress(b"".join(chunks))
    except zlib.error:
        return None
    stride = width * channels
    if len(raw) < height * (stride + 1):
        return None

    def paeth(left: int, up: int, corner: int) -> int:
        estimate = left + up - corner
        distances = (abs(estimate - left), abs(estimate - up), abs(estimate - corner))
        if distances[0] <= distances[1] and distances[0] <= distances[2]:
            return left
        return up if distances[1] <= distances[2] else corner

    previous = bytearray(stride)
    cursor = 0
    dark_pixels = 0
    opaque = 0
    for y in range(height):
        filter_type = raw[cursor]
        cursor += 1
        row = bytearray(raw[cursor : cursor + stride])
        cursor += stride
        if filter_type == 1:
            for index in range(stride):
                left = row[index - channels] if index >= channels else 0
                row[index] = (row[index] + left) & 255
        elif filter_type == 2:
            for index in range(stride):
                row[index] = (row[index] + previous[index]) & 255
        elif filter_type == 3:
            for index in range(stride):
                left = row[index - channels] if index >= channels else 0
                row[index] = (row[index] + ((left + previous[index]) // 2)) & 255
        elif filter_type == 4:
            for index in range(stride):
                left = row[index - channels] if index >= channels else 0
                row[index] = (row[index] + paeth(left, previous[index], previous[index - channels] if index >= channels else 0)) & 255
        elif filter_type != 0:
            return None
        previous = row
        if y % 2:
            continue
        for x in range(0, width, 2):
            pixel = row[x * channels : (x + 1) * channels]
            if color == 3:
                palette_index = pixel[0]
                if palette_index * 3 + 2 >= len(palette):
                    continue
                red, green, blue = palette[palette_index * 3 : palette_index * 3 + 3]
                alpha = transparency[palette_index] if palette_index < len(transparency) else 255
            else:
                alpha = pixel[3] if channels == 4 else 255
                red, green, blue = pixel[0], pixel[1], pixel[2]
            if alpha < 40:
                continue
            opaque += 1
            pixel_luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue
            pixel_sat = max(red, green, blue) - min(red, green, blue)
            if pixel_luma < 72 and pixel_sat < 42:
                dark_pixels += 1
    if opaque < 8:
        return None
    return dark_pixels / opaque >= 0.58


def logo_is_dark(url: str) -> bool:
    parsed = urllib.parse.urlparse(url or "")
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or host not in INK_HOSTS:
        return False
    if url in _ink_cache:
        return _ink_cache[url]
    request = urllib.request.Request(url, headers={"User-Agent": "dotaprobezos/0.1", "Accept": "image/png,image/*"})
    try:
        with urllib.request.urlopen(request, timeout=12, context=SSL_CONTEXT) as response:
            data = response.read(1_500_000)
    except (urllib.error.URLError, TimeoutError, OSError):
        _ink_cache[url] = False
        return False
    stripped = data.lstrip()
    if stripped.startswith(b"<") and b"<svg" in stripped[:512].lower():
        svg = stripped.decode("utf-8", errors="ignore").lower()
        colors = re.findall(r"(?:fill|stroke)\s*[:=]\s*[\"']?\s*(#[0-9a-f]{3,8}|black|white|currentcolor|rgb\([^)]*\))", svg)
        colors = [color for color in colors if color not in {"none", "currentcolor"}]
        def color_is_dark(color: str) -> bool:
            if color == "black":
                return True
            if color == "white":
                return False
            if color.startswith("rgb("):
                channels = [int(value.strip()) for value in color[4:-1].split(",")[:3] if value.strip().isdigit()]
            else:
                value = color.removeprefix("#")[:6]
                if len(value) == 3:
                    value = "".join(character * 2 for character in value)
                try:
                    channels = [int(value[index : index + 2], 16) for index in (0, 2, 4)]
                except ValueError:
                    return False
            if len(channels) != 3:
                return False
            red, green, blue = channels
            luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue
            saturation = max(channels) - min(channels)
            return luma < 80 and saturation < 28
        # A monochrome dark mark needs a light filter. Leave colorful artwork untouched.
        dark = all(color_is_dark(color) for color in colors) if colors else True
    else:
        dark = png_is_dark(data) is True
    _ink_cache[url] = dark
    return dark


def search_catalog(query: str) -> dict:
    needle = query.strip().lower()
    if len(needle) < 2:
        return {"results": []}
    results = []
    teams = 0
    for team in valve_teams():
        if team["id"] in REPLACED_TEAMS:
            continue
        hay = f"{team.get('name') or ''} {team.get('tag') or ''}".lower()
        if needle not in hay:
            continue
        ensure_logo(team)
        results.append(
            {
                "kind": "team",
                "id": team["id"],
                "title": team.get("name") or "",
                "note": team.get("tag") or "",
                "logo": team.get("logo") or "",
            }
        )
        teams += 1
        if teams >= 6:
            break
    players = 0
    for player in pro_book().get("by_account", {}).values():
        hay = f"{player.get('name') or ''} {player.get('team_name') or ''} {player.get('team_tag') or ''}".lower()
        if needle not in hay:
            continue
        results.append(
            {
                "kind": "player",
                "id": player.get("account_id"),
                "title": player.get("name") or "Игрок",
                "note": player.get("team_name") or player.get("team_tag") or "",
            }
        )
        players += 1
        if players >= 6:
            break
    heroes = 0
    for hero in hero_catalog():
        if needle not in str(hero.get("name") or "").lower():
            continue
        results.append({"kind": "hero", "id": hero.get("id"), "title": hero.get("name") or "", "note": "Герой", "hero": hero})
        heroes += 1
        if heroes >= 6:
            break
    seen = set()
    status, body = payload()
    if status == 200:
        for match in body.get("matches") or []:
            serie = match.get("serie_id")
            title = match.get("tournament") or ""
            if not serie or serie in seen or needle not in title.lower():
                continue
            seen.add(serie)
            results.append(
                {
                    "kind": "tournament",
                    "id": serie,
                    "title": title,
                    "note": "Тир 1" if match.get("tier") == "1" else "Турнир",
                    "logo": match.get("league_logo") or "",
                }
            )
            if len(seen) >= 6:
                break
    return {"results": results}


class Handler(BaseHTTPRequestHandler):
    def send_json(self, body: dict, status: int = 200) -> None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        encoding = ""
        if "gzip" in (self.headers.get("Accept-Encoding") or "") and len(data) > 500:
            data = gzip.compress(data, compresslevel=5)
            encoding = "gzip"
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        if encoding:
            self.send_header("Content-Encoding", encoding)
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)
        if path == "/api/media":
            target = (query.get("u") or [""])[0]
            media = load_media(target)
            if not media:
                self.send_error(404)
                return
            data, kind = media
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Cache-Control", "public, max-age=604800")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if path == "/api/heroes":
            self.send_json({"heroes": hero_catalog()})
            return
        if path == "/api/search":
            self.send_json(search_catalog((query.get("q") or [""])[0]))
            return
        if path == "/api/ink":
            target = (query.get("u") or [""])[0]
            dark = False
            if target.startswith("/api/media"):
                inner = urllib.parse.parse_qs(urllib.parse.urlparse(target).query).get("u", [""])[0]
                media = load_media(inner)
                dark = bool(media and png_is_dark(media[0]) is True)
            else:
                dark = logo_is_dark(target)
            self.send_json({"dark": dark})
            return
        if path.startswith("/api/series/"):
            raw_id = path.removeprefix("/api/series/").strip("/")
            if not raw_id.isdigit():
                self.send_error(404)
                return
            page = serie_page(int(raw_id))
            if page is None:
                self.send_json({"error": "Турнир не загрузился"}, 502)
                return
            self.send_json(page)
            return
        if path == "/api/rankings/teams":
            self.send_json({"teams": active_teams()})
            return
        if path == "/api/rankings/ladder":
            division = (query.get("division") or ["europe"])[0]
            if division not in DIVISIONS:
                division = "europe"
            self.send_json({"division": division, "players": load_division(division)["rows"]})
            return
        if path == "/api/lineups":
            left = (query.get("left") or [""])[0]
            right = (query.get("right") or [""])[0]
            self.send_json({"left": lineup_for(left), "right": lineup_for(right)})
            return
        if path.startswith("/api/replays/"):
            raw_id = path.removeprefix("/api/replays/")
            if raw_id.isdigit():
                page = replay_view(int(raw_id))
                self.send_json(page or {"error": "Матч не найден"}, 200 if page else 404)
                return
        if path.startswith("/api/rankings/teams/"):
            raw_id = path.removeprefix("/api/rankings/teams/")
            if raw_id.isdigit():
                page = team_page(int(raw_id))
                self.send_json(page or {"error": "Команда не найдена"}, 200 if page else 404)
                return
        if path == "/api/rankings/players":
            self.send_json({"players": player_rankings()})
            return
        if path.startswith("/api/rankings/players/"):
            raw_id = path.removeprefix("/api/rankings/players/")
            if raw_id.isdigit():
                page = player_page(int(raw_id))
                self.send_json(page or {"error": "Игрок не найден"}, 200 if page else 404)
                return
        if path == "/api/matches":
            status, body = payload()
            self.send_json(body, status)
            return
        prefix = "/api/matches/"
        if path.startswith(prefix) and path.endswith("/maps"):
            match_id = urllib.parse.unquote(path[len(prefix) : -len("/maps")])
            match = find_match(match_id)
            self.send_json({"maps": series_maps(match) if match else []})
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
        elif file_path.suffix == ".png":
            kind = "image/png"
        data = file_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Cache-Control", "public, max-age=3600" if file_path.suffix in {".css", ".js"} else "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt: str, *args) -> None:
        print(f"{self.address_string()} {fmt % args}")


def disk_load(name: str) -> dict | None:
    path = ROOT / "cache" / name
    try:
        body = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError):
        return None
    return body if isinstance(body, dict) else None


def disk_store(name: str, body: dict) -> None:
    folder = ROOT / "cache"
    try:
        folder.mkdir(exist_ok=True)
        temporary = folder / f"{name}.tmp"
        temporary.write_text(json.dumps(body))
        temporary.replace(folder / name)
    except OSError:
        return


def hydrate_caches() -> None:
    now = time.time()
    saved_files = disk_load("file-urls.json")
    if saved_files and isinstance(saved_files.get("urls"), dict):
        _file_urls.update({str(key): str(value) for key, value in saved_files["urls"].items() if value})
    saved_teams = disk_load("teams.json")
    if saved_teams and saved_teams.get("rows") and now - float(saved_teams.get("at") or 0) < 6 * 3600:
        _rank_teams.update(at=float(saved_teams.get("at") or 0), rows=saved_teams["rows"])
    saved_pros = disk_load("pros.json")
    if saved_pros and saved_pros.get("by_account") and now - float(saved_pros.get("at") or 0) < 6 * 3600:
        by_account = {int(key): value for key, value in saved_pros["by_account"].items()}
        by_name_tag = {}
        by_name: dict[str, list] = {}
        for player in by_account.values():
            name = norm_name(player.get("name"))
            tag = norm_name(player.get("team_tag"))
            if name:
                by_name_tag[(name, tag)] = player
                by_name.setdefault(name, []).append(player)
        _pros.update(at=float(saved_pros.get("at") or 0), by_account=by_account, by_name_tag=by_name_tag, by_name=by_name)
    for division in ("europe",):
        saved = disk_load(f"ladder-{division}.json")
        if saved and saved.get("rows") and now - float(saved.get("at") or 0) < 6 * 3600:
            index = {tuple(key): rank for key, rank in (saved.get("index") or [])}
            _ladder[division] = {"at": float(saved.get("at") or 0), "rows": saved["rows"], "index": index}


def remember_disk() -> None:
    if _rank_teams["rows"]:
        disk_store("teams.json", {"at": _rank_teams["at"], "rows": _rank_teams["rows"]})
    if _pros["by_account"]:
        disk_store(
            "pros.json",
            {"at": _pros["at"], "by_account": {str(key): value for key, value in _pros["by_account"].items()}},
        )
    for division, book in list(_ladder.items()):
        if not book.get("rows"):
            continue
        disk_store(
            f"ladder-{division}.json",
            {
                "at": book["at"],
                "rows": book["rows"],
                "index": [[list(key), rank] for key, rank in book.get("index", {}).items()],
            },
        )


def refresh_rankings() -> None:
    _rank_teams["at"] = 0.0
    valve_teams()
    with _ladder_lock:
        for book in _ladder.values():
            book["at"] = 0.0
    for division in DIVISIONS:
        load_division(division)
    remember_disk()


def ranking_loop() -> None:
    while True:
        time.sleep(600)
        try:
            refresh_rankings()
        except Exception:
            continue


def warm_shared() -> None:
    try:
        valve_teams()
        pro_book()
        load_division("europe")
        token = os.environ.get("STEAM_API_KEY", "").strip()
        if token:
            hero_names(token)
        item_slugs()
        league_book()
        refresh_payload()
        remember_disk()
    except Exception:
        return


def main() -> None:
    load_env()
    hydrate_caches()
    threading.Thread(target=warm_shared, daemon=True).start()
    threading.Thread(target=ranking_loop, daemon=True).start()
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
