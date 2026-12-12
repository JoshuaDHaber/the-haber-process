"""Prop lines: The Odds API (needs ODDS_API_KEY) or a manual CSV.

CSV columns: player,market,line,over_odds,under_odds,book   (market: rush or rec; American odds)
"""
import os
import re
import unicodedata
import time
from functools import lru_cache
import numpy as np
import pandas as pd
import requests

from .td import YES_NO

API = "https://api.the-odds-api.com/v4/sports/americanfootball_nfl"
# over/under markets that also have alternate lines (yardage, receptions, passing TDs, longest reception and rush)
YARD_MARKETS = {"player_rush_yds": "rush", "player_reception_yds": "rec",
                "player_pass_yds": "pass", "player_rush_reception_yds": "rr", "player_receptions": "recs",
                "player_pass_tds": "ptd", "player_reception_longest": "lng", "player_rush_longest": "rlng"}
# anytime and first TD have no line or alternates: books post a "Yes" price per player (some also "No")
# team moneyline ("h2h"): one row per team, its price as the over and the opponent's as the under (see engine/moneyline.py)
MARKETS = {**YARD_MARKETS, "player_anytime_td": "td", "player_1st_td": "ftd", "h2h": "ml"}
ALT_MARKETS = {k + "_alternate": v for k, v in YARD_MARKETS.items()}
TD_LINE = 0.5  # stored as an "Over 0.5": Yes is the over side, No (if posted) the under side

TEAM_NAMES = {
    "ARI": "Arizona Cardinals", "ATL": "Atlanta Falcons", "BAL": "Baltimore Ravens", "BUF": "Buffalo Bills",
    "CAR": "Carolina Panthers", "CHI": "Chicago Bears", "CIN": "Cincinnati Bengals", "CLE": "Cleveland Browns",
    "DAL": "Dallas Cowboys", "DEN": "Denver Broncos", "DET": "Detroit Lions", "GB": "Green Bay Packers",
    "HOU": "Houston Texans", "IND": "Indianapolis Colts", "JAX": "Jacksonville Jaguars", "KC": "Kansas City Chiefs",
    "LAC": "Los Angeles Chargers", "LA": "Los Angeles Rams", "LV": "Las Vegas Raiders", "MIA": "Miami Dolphins",
    "MIN": "Minnesota Vikings", "NE": "New England Patriots", "NO": "New Orleans Saints", "NYG": "New York Giants",
    "NYJ": "New York Jets", "PHI": "Philadelphia Eagles", "PIT": "Pittsburgh Steelers", "SEA": "Seattle Seahawks",
    "SF": "San Francisco 49ers", "TB": "Tampa Bay Buccaneers", "TEN": "Tennessee Titans", "WAS": "Washington Commanders",
}


@lru_cache(maxsize=20000)   # called on every quote of every request; a slate has only a few hundred names
def norm(name):
    # accents off first (a book's "Tim Stützle" is ESPN's "Tim Stutzle"), or the letter would turn into a space below
    n = unicodedata.normalize("NFKD", str(name)).encode("ascii", "ignore").decode()
    n = re.sub(r"[.'’]", "", n.lower())
    n = re.sub(r"\b(jr|sr|ii|iii|iv|v)\b", "", n)
    return " ".join(re.sub(r"[^a-z ]", " ", n).split())


def load_csv(path):
    return pd.read_csv(path)


def demo_lines(proj, seed=7):
    """Synthetic lines near the projection (for testing the report only)."""
    rng = np.random.default_rng(seed)
    rows = []
    for _, p in proj.iterrows():
        line = np.round((p.mu * rng.normal(1.0, 0.12)) * 2) / 2 - 0.5 + 0.5
        line = np.floor(line) + 0.5
        rows.append(dict(player=p["name"], market=p.kind, line=float(line), over_odds=-115, under_odds=-115, book="DEMO"))
    return pd.DataFrame(rows)


def american_to_dec(a):
    a = np.asarray(a, float)
    return np.where(a > 0, 1 + a / 100, 1 + 100 / -a)


def implied(a):
    return 1 / american_to_dec(a)


RETRY_WAITS = (2.0, 6.0)   # seconds before the second and third tries of a request that hit a server error
_sleep = time.sleep         # tests swap this out


def redact(text) -> str:
    """The text with any Odds API key replaced: requests puts the full URL, apiKey included, in its error messages."""
    return re.sub(r"(apiKey=)[^&\s'\"]+", r"\1<redacted>", str(text))


def _get(url, params, timeout=30):
    """GET from The Odds API, retrying server errors (5xx), timeouts and dropped connections up to twice. The API
    doesn't charge for a failed request. Errors come back with the key redacted."""
    try:
        for wait in (*RETRY_WAITS, None):
            try:
                r = requests.get(url, params=params, timeout=timeout)
                if r.status_code < 500 or wait is None:
                    break
            except (requests.ConnectionError, requests.Timeout):
                if wait is None:
                    raise
            _sleep(wait)
        r.raise_for_status()
        return r
    except requests.RequestException as e:
        raise type(e)(redact(e), response=getattr(e, "response", None)) from None


def list_events(key, api=API, names=None):
    """Upcoming events as {id, away, home, commence} with the app's team abbreviations (this call is free).
    api and names (abbreviation -> Odds API team name) default to the NFL's."""
    r = _get(f"{api}/events", {"apiKey": key})
    by_name = {v: k for k, v in (names or TEAM_NAMES).items()}
    return [dict(id=e["id"], away=by_name.get(e["away_team"]), home=by_name.get(e["home_team"]),
                 commence=e.get("commence_time")) for e in r.json()]


def credits_remaining(key):
    """Credits left on this key, read from the usage headers of the sports list (a call that costs nothing)."""
    r = _get(API.rsplit("/", 1)[0], {"apiKey": key})
    left = r.headers.get("x-requests-remaining")
    return int(float(left)) if left is not None else None


def find_event_id(key, away, home):
    """Odds API event id for a game given nflverse team abbreviations."""
    return next((e["id"] for e in list_events(key) if e["away"] == away and e["home"] == home), None)


def fetch_game_odds(key, event_id, main_kinds, alt_kinds=(), regions="us", api=API, markets=None, alt_markets=None):
    """Main and/or alternate yardage lines for one game, with bookmaker betslip links where offered.

    Returns (long DataFrame, credits_remaining). Costs one credit per market requested. api and markets (Odds API
    market key -> the app's kind) default to the NFL's.
    """
    markets = MARKETS if markets is None else markets
    alt_markets = ALT_MARKETS if alt_markets is None else alt_markets
    keys = [k for k, v in markets.items() if v in main_kinds] + [k for k, v in alt_markets.items() if v in alt_kinds]
    r = _get(f"{api}/events/{event_id}/odds", dict(
        apiKey=key, regions=regions, markets=",".join(keys), oddsFormat="american", includeLinks="true"))
    rows = []
    for bk in r.json().get("bookmakers", []):
        for m in bk["markets"]:
            kind = {**markets, **alt_markets}.get(m["key"])
            if kind is None:
                continue
            if kind == "ml":
                rows.extend(_moneyline_rows(m["outcomes"], bk))
                continue
            for o in m["outcomes"]:
                is_td = kind in YES_NO
                rows.append(dict(player=o["description"], market=kind, alt=m["key"].endswith("_alternate"),
                                 side={"yes": "over", "no": "under"}.get(o["name"].lower(), o["name"].lower()) if is_td else o["name"].lower(),
                                 line=TD_LINE if is_td else o["point"], odds=o["price"], book=bk["title"],
                                 link=o.get("link"), event_link=bk.get("link")))
    return pd.DataFrame(rows), r.headers.get("x-requests-remaining")


def _moneyline_rows(outcomes, bk):
    """A two-way moneyline as two over/under-shaped rows: each team's price over, its opponent's under."""
    rows = []
    for o in outcomes:
        for other in outcomes:
            side = "over" if other is o else "under"
            rows.append(dict(player=o["name"], market="ml", alt=False, side=side, line=0.0, odds=other["price"],
                             book=bk["title"], link=other.get("link"), event_link=bk.get("link")))
    return rows


def pair_with_links(long):
    """long rows -> one row per (player, market, alt, book, line) with over/under odds and links."""
    cols = ["player", "market", "alt", "book", "line", "event_link", "over_odds", "under_odds", "over_link", "under_link"]
    if long.empty:
        return pd.DataFrame(columns=cols)
    keys = ["player", "market", "alt", "book", "line"]
    o = long[long.side == "over"].rename(columns={"odds": "over_odds", "link": "over_link"}).drop(columns="side")
    u = long[long.side == "under"].rename(columns={"odds": "under_odds", "link": "under_link"}).drop(columns=["side", "event_link"])
    out = o.merge(u, on=keys, how="outer")
    return out.drop_duplicates(keys)[cols]
