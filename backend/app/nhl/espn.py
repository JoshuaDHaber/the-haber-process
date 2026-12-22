"""NHL data from ESPN's public JSON API (no key): schedule, rosters, per-skater game logs and the injury report.

The same endpoints and caching as the NBA's (nba/espn.py), under config.NHL_CACHE: a finished season's game logs are
fetched once, the current season's re-read every few hours. Goalies are left out: their game logs carry saves, not the
skater stats the props are on.
"""
import hashlib
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from typing import Optional

import pandas as pd
import requests

from .. import config
from ..nba import espn as nba_espn
from ..nba.espn import _athlete_id, _et, _num, season_for, today_et  # noqa: F401  (the same in both leagues)
from .odds import TEAM_NAMES

# site.web.api.espn.com, not site.api.espn.com: since 2026-12-22 ESPN's CDN refuses the production host's IP on
# site.api, while site.web serves the same /apis/site/v2 paths
SITE = "https://site.web.api.espn.com/apis/site/v2/sports/hockey/nhl"
WEB = "https://site.web.api.espn.com/apis/common/v3/sports/hockey/nhl"
GAME_TYPES = {2, 3}   # regular season and playoffs (not the preseason or the All-Star game)
NHL_TEAMS = set(TEAM_NAMES)
# ESPN spells one team two ways: its teams and rosters say UTAH, its scoreboard, game logs and injury report say UTA.
# Read every one as the app's code (TEAM_NAMES), or Utah's games fall out of the slate and everyone's logs.
ABBR = {"UTA": "UTAH"}


def abbr(code: Optional[str]) -> Optional[str]:
    """ESPN's team abbreviation as the app's team code."""
    return ABBR.get(code, code)
LOG_COLUMNS = ["player_id", "event_id", "season", "date", "team", "opp", "home", "toi", "g", "a", "pts", "sog", "ppp",
               "home_score", "away_score"]
GAMELOG_DIR = "gamelogs_v1"
GAME_ID_PREFIX = "nhl"   # nhl_2027_20261212_PIT_TB: NBA ids are the same without it, and a game id names its league


def _cache_path(url: str) -> str:
    os.makedirs(config.NHL_CACHE, exist_ok=True)
    return os.path.join(config.NHL_CACHE, hashlib.sha1(url.encode()).hexdigest()[:20] + ".json")


def get_json(url: str, max_age_hours: Optional[float] = 6) -> dict:
    """GET a JSON document through the disk cache (a failed fetch falls back to the last good copy)."""
    return nba_espn._cached(_cache_path(url), max_age_hours, lambda: nba_espn._download(url))


# ---------- teams and rosters ----------
def teams() -> list[dict]:
    """[{id, abbr, name}] for all 32 teams."""
    js = get_json(f"{SITE}/teams", max_age_hours=24 * 7)
    return [dict(id=t["team"]["id"], abbr=abbr(t["team"]["abbreviation"]), name=t["team"]["displayName"])
            for t in js["sports"][0]["leagues"][0]["teams"]]


def position_group(pos: str) -> str:
    """F (C, LW, RW, W) or D; G for goalies."""
    p = (pos or "").upper()
    return "D" if p.startswith("D") else "G" if p == "G" else "F"


def rosters() -> pd.DataFrame:
    """Every rostered skater: player_id, name, pos, team, headshot (goalies left out)."""
    def one(t):
        js = get_json(f"{SITE}/teams/{t['id']}/roster", max_age_hours=3)
        groups = js.get("athletes", [])
        people = [a for g in groups for a in g.get("items", [])] if groups and "items" in groups[0] else groups
        return [dict(player_id=str(a["id"]), name=a["displayName"], pos=(a.get("position") or {}).get("abbreviation", ""),
                     team=t["abbr"], headshot=(a.get("headshot") or {}).get("href"))
                for a in people if position_group((a.get("position") or {}).get("abbreviation", "")) != "G"]
    with ThreadPoolExecutor(8) as ex:
        rows = [r for rs in ex.map(one, teams()) for r in rs]
    return pd.DataFrame(rows, columns=["player_id", "name", "pos", "team", "headshot"]).drop_duplicates("player_id")


# ---------- schedule ----------
def _moneyline(o: dict, side: str):
    v = ((o.get(f"{side}TeamOdds") or {}).get("moneyLine"))
    return _num(v)


def parse_scoreboard(js: dict) -> list[dict]:
    """Games from one scoreboard response, with ESPN's (DraftKings) total and moneylines when posted. The NHL's spread
    is the puck line (always 1.5), so it says nothing about the margin and isn't kept."""
    out = []
    for e in js.get("events", []):
        if (e.get("season") or {}).get("type") not in GAME_TYPES:
            continue
        c = e["competitions"][0]
        side = {t["homeAway"]: t for t in c["competitors"]}
        if "home" not in side or "away" not in side:
            continue
        at = _et(e["date"])
        o = (c.get("odds") or [{}])[0]
        status = c["status"]["type"]
        home, away = abbr(side["home"]["team"]["abbreviation"]), abbr(side["away"]["team"]["abbreviation"])
        if home not in NHL_TEAMS or away not in NHL_TEAMS:
            continue
        season = int(e["season"]["year"])
        out.append(dict(
            event_id=str(e["id"]), game_id=f"{GAME_ID_PREFIX}_{season}_{at:%Y%m%d}_{away}_{home}", season=season,
            gameday=at.strftime("%Y-%m-%d"), gametime=at.strftime("%H:%M"), start=e["date"],
            home=home, away=away, home_name=side["home"]["team"]["displayName"], away_name=side["away"]["team"]["displayName"],
            state=status.get("state", "pre"), neutral=bool(c.get("neutralSite")), spread_line=None,
            total=_num(o.get("overUnder")), home_ml=_moneyline(o, "home"), away_ml=_moneyline(o, "away"),
        ))
    return out


def schedule(start: date, days: int) -> list[dict]:
    """Games from start through start + days - 1 (Eastern dates)."""
    out = []
    for i in range(days):
        d = start + timedelta(days=i)
        age = 0.5 if d <= today_et() + timedelta(days=2) else 6
        out += parse_scoreboard(get_json(f"{SITE}/scoreboard?dates={d:%Y%m%d}", max_age_hours=age))
    return out


def slate(now: Optional[datetime] = None, look_ahead: int = 10, n_days: int = 2) -> list[dict]:
    """The next n_days game dates (Eastern) that still have games to start, looking up to look_ahead days ahead."""
    now = now or datetime.utcnow()
    games = [g for g in schedule(today_et(now), look_ahead) if g["state"] == "pre"]
    dates = sorted({g["gameday"] for g in games})[:n_days]
    return sorted((g for g in games if g["gameday"] in dates), key=lambda g: (g["gameday"], g["gametime"], g["game_id"]))


def split_game_id(gid: str) -> tuple[str, str, str]:
    """(gameday YYYYMMDD, away, home) from an NHL game id."""
    _, _, day, away, home = gid.split("_", 4)
    return day, away, home


# ---------- game logs ----------
def toi_minutes(v) -> float:
    """"20:13" -> 20.2167 minutes."""
    m = re.match(r"^(\d+):(\d{2})$", str(v or "").strip())
    if m:
        return int(m.group(1)) + int(m.group(2)) / 60
    return float(v)


def parse_gamelog(js: dict, player_id: str) -> list[dict]:
    """One skater's regular-season and playoff games from an ESPN gamelog response (a goalie's has none of these stats)."""
    names = js.get("names") or []
    idx = {n: i for i, n in enumerate(names)}
    need = ("goals", "assists", "points", "shotsTotal", "timeOnIcePerGame")
    if not all(n in idx for n in need):
        return []
    events = js.get("events") or {}
    rows = []
    for st in js.get("seasonTypes", []):
        label = st.get("displayName", "")
        if "Regular" not in label and "Postseason" not in label:
            continue
        m = re.match(r"(\d{4})-(\d{2})", label)
        season = int(m.group(1)) + 1 if m else None
        for cat in st.get("categories", []):
            if cat.get("type") != "event":
                continue
            for ev in cat.get("events", []):
                info = events.get(ev["eventId"])
                stats = ev.get("stats") or []
                if not info or len(stats) < len(names):
                    continue
                try:
                    g, a, pts, sog = (float(stats[idx[n]]) for n in ("goals", "assists", "points", "shotsTotal"))
                    toi = toi_minutes(stats[idx["timeOnIcePerGame"]])
                    ppp = sum(float(stats[idx[n]]) for n in ("powerPlayGoals", "powerPlayAssists") if n in idx)
                except ValueError:
                    continue
                at = _et(info["gameDate"])
                rows.append(dict(player_id=player_id, event_id=str(ev["eventId"]), season=season or season_for(at.date()),
                                 date=at.strftime("%Y-%m-%d"), team=abbr((info.get("team") or {}).get("abbreviation")),
                                 opp=abbr((info.get("opponent") or {}).get("abbreviation")), home=info.get("atVs") == "vs",
                                 toi=toi, g=g, a=a, pts=pts, sog=sog, ppp=ppp,
                                 home_score=_num(info.get("homeTeamScore")), away_score=_num(info.get("awayTeamScore"))))
    return rows


def gamelogs(player_ids, seasons, current: int, log=print) -> pd.DataFrame:
    """Every listed skater's games in the given seasons (ESPN season years). Finished seasons are cached for good, as
    parsed rows."""
    jobs = [(pid, s) for pid in player_ids for s in seasons]
    folder = os.path.join(config.NHL_CACHE, GAMELOG_DIR)
    os.makedirs(folder, exist_ok=True)

    def one(job):
        pid, s = job
        url = f"{WEB}/athletes/{pid}/gamelog?season={s}"
        try:
            return nba_espn._cached(os.path.join(folder, f"{pid}_{s}.json"), 3 if s >= current else None,
                                    lambda: [r for r in parse_gamelog(nba_espn._download(url), pid) if r["season"] == s])
        except requests.RequestException:
            return []
    t0 = time.time()
    with ThreadPoolExecutor(12) as ex:
        rows = [r for rs in ex.map(one, jobs) for r in rs]
    log(f"  game logs: {len(rows):,} skater-games for {len(player_ids)} players ({time.time() - t0:.0f}s)")
    df = pd.DataFrame(rows, columns=LOG_COLUMNS)
    df["team"], df["opp"] = df.team.replace(ABBR), df.opp.replace(ABBR)   # logs cached before abbr() read UTA as is
    df = df[df.team.isin(NHL_TEAMS) & df.opp.isin(NHL_TEAMS)]   # All-Star and international games
    return df.drop_duplicates(["player_id", "event_id"]).sort_values(["date", "event_id"]).reset_index(drop=True)


def team_games(logs: pd.DataFrame) -> pd.DataFrame:
    """One row per game (home, away, scores, date, season), rebuilt from the skaters' logs."""
    return nba_espn.team_games(logs)


# ---------- injuries ----------
def injuries(max_age_hours: float = 0.25) -> tuple[list[dict], Optional[str]]:
    """(league-wide injury list, when it was fetched as a naive-UTC ISO string)."""
    url = f"{SITE}/injuries"
    js = get_json(url, max_age_hours=max_age_hours)
    path = _cache_path(url)
    fetched = datetime.utcfromtimestamp(os.path.getmtime(path)).isoformat() if os.path.exists(path) else None
    rows = []
    for t in js.get("injuries", []):
        for i in t.get("injuries", []):
            a = i.get("athlete") or {}
            team = abbr((a.get("team") or {}).get("abbreviation"))
            d = i.get("details") or {}
            injury = " ".join(x for x in (d.get("side") if d.get("side") not in (None, "Not Specified") else "", d.get("type"),
                                          d.get("detail") if d.get("detail") not in (None, "Not Specified") else "") if x)
            rows.append(dict(player_id=_athlete_id(a), name=a.get("displayName", ""), team=team,
                             pos=(a.get("position") or {}).get("abbreviation", ""), status=i.get("status", ""),
                             injury=injury.strip(), comment=i.get("shortComment") or "", updated=i.get("date"),
                             return_date=d.get("returnDate")))
    return rows, fetched


def played(event_id: str) -> Optional[set]:
    """The skaters and goalies (ESPN ids) who got into a finished game, from its box score; None if it isn't final or
    can't be read (nba/espn.played, from the NHL's summary)."""
    try:
        js = get_json(f"{SITE}/summary?event={event_id}", max_age_hours=2)
    except (requests.RequestException, ValueError):
        return None
    status = (js.get("header", {}).get("competitions") or [{}])[0].get("status", {}).get("type", {})
    teams_ = js.get("boxscore", {}).get("players") or []
    if not status.get("completed") or len(teams_) < 2:
        return None
    return {str(a["athlete"]["id"]) for t in teams_ for g in t.get("statistics", []) for a in g.get("athletes", [])
            if not a.get("didNotPlay") and a.get("stats") and a.get("athlete", {}).get("id")}
