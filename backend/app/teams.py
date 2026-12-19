"""One NFL team's season for the team drawer: its results with the closing spread and total (so against the spread and
over/under), its streak, and its next game. All from the nflverse schedule a sync already downloaded."""
from typing import Optional

import pandas as pd


def _num(v) -> Optional[float]:
    return None if v is None or pd.isna(v) else float(v)


def _mark(diff: Optional[float], yes: str, no: str) -> Optional[str]:
    """yes/no/"P" (a push) for a result against a number, None when there was no number."""
    if diff is None:
        return None
    return "P" if diff == 0 else yes if diff > 0 else no


def season_games(sched: pd.DataFrame, season: int, team: str) -> list[dict]:
    """The team's finished regular-season games this season, oldest first: week, date, opponent, home, points for and
    against, its closing spread (positive = favored, nflverse's spread_line from its side), the total, and how it did
    against both (ats W/L/P, ou O/U/P; None without a line)."""
    s = sched[(sched.season == season) & sched.home_score.notna() & ((sched.home_team == team) | (sched.away_team == team))]
    out = []
    for g in s.sort_values(["week", "gameday"]).itertuples():
        home = g.home_team == team
        pf, pa = float(g.home_score if home else g.away_score), float(g.away_score if home else g.home_score)
        line = _num(getattr(g, "spread_line", None))
        spread = None if line is None else (line if home else -line)
        total = _num(getattr(g, "total_line", None))
        out.append(dict(week=int(g.week), date=str(g.gameday)[:10], opp=g.away_team if home else g.home_team, home=bool(home),
                        pf=pf, pa=pa, spread=spread, total=total,
                        ats=_mark(None if spread is None else pf - pa - spread, "W", "L"),
                        ou=_mark(None if total is None else pf + pa - total, "O", "U")))
    return out


def streak(games: list[dict]) -> Optional[str]:
    """"W3", "L1", "T1": the run of same results, most recent back; None before a game."""
    if not games:
        return None
    res = ["W" if g["pf"] > g["pa"] else "L" if g["pf"] < g["pa"] else "T" for g in games]
    n = 0
    for r in reversed(res):
        if r != res[-1]:
            break
        n += 1
    return f"{res[-1]}{n}"


def record(games: list[dict], key: str = None) -> str:
    """"7-4" (or "7-3-1" with ties/pushes): straight up from the scores, or against a mark (key "ats": W/L/P, "ou": O/U/P)."""
    if key is None:
        w, l, t = (sum(f(g["pf"], g["pa"]) for g in games) for f in (lambda a, b: a > b, lambda a, b: a < b, lambda a, b: a == b))
    else:
        yes, no = ("W", "L") if key == "ats" else ("O", "U")
        marks = [g[key] for g in games if g[key]]
        w, l, t = marks.count(yes), marks.count(no), marks.count("P")
    return f"{w}-{l}" + (f"-{t}" if t else "")


def next_game(sched: pd.DataFrame, season: int, team: str) -> Optional[dict]:
    """The team's next unplayed regular-season game this season (game_id, week, gameday, gametime, opp, home, spread,
    total), or None once its season is over."""
    s = sched[(sched.season == season) & sched.home_score.isna() & ((sched.home_team == team) | (sched.away_team == team))]
    if s.empty:
        return None
    g = s.sort_values(["week", "gameday"]).iloc[0]
    home = g.home_team == team
    line = _num(g.get("spread_line"))
    return dict(game_id=g.game_id, week=int(g.week), gameday=str(g.gameday)[:10], gametime=str(g.gametime or ""),
                opp=g.away_team if home else g.home_team, home=bool(home),
                spread=None if line is None else (line if home else -line), total=_num(g.get("total_line")))


def bye_week(sched: pd.DataFrame, season: int, team: str) -> Optional[int]:
    """The week the team doesn't play this season (the first, in the rare season with more than one); None without a schedule."""
    s = sched[sched.season == season]
    if s.empty:
        return None
    played = set(s[(s.home_team == team) | (s.away_team == team)].week.astype(int))
    if not played:
        return None
    free = [w for w in range(1, int(s.week.max()) + 1) if w not in played]
    return free[0] if free else None


# ---------- NBA and NHL: from ESPN's team schedule ----------
ESPN_SEASON_TYPES = {2, 3}   # regular season and playoffs


def espn_season(js: dict, team: str, game_id_prefix: str = "", rename: Optional[dict] = None) -> tuple[list[dict], Optional[dict], Optional[str]]:
    """(finished games oldest first, the next game, the season's label "2026-27") from ESPN's /teams/{team}/schedule.
    A game: date (Eastern), opp, home, pf, pa, ot ("OT", "2OT", "SO": decided after regulation, else None); no lines
    (ESPN's schedule has none for past games). The next game carries the app's game id for it (the scoreboard's rule:
    {season}_{YYYYMMDD}_{away}_{home}, Eastern date, with the league's prefix)."""
    from .nba.espn import _et   # Eastern time from ESPN's UTC stamps
    rename = rename or {}
    ab = lambda t: rename.get(t["team"]["abbreviation"], t["team"]["abbreviation"])   # ESPN's code as the app's (NHL: UTA is UTAH)
    games, nxt = [], None
    for e in sorted(js.get("events", []), key=lambda e: e.get("date", "")):
        if int((e.get("seasonType") or {}).get("type") or 0) not in ESPN_SEASON_TYPES:
            continue
        c = (e.get("competitions") or [{}])[0]
        # the NBA Cup final is the one Cup game left out of the standings (its quarter- and semifinals count): leave it out
        # of the record and results too, so they agree with ESPN's standings
        if (c.get("type") or {}).get("slug") == "commissioners-cup":
            continue
        side = {t["homeAway"]: t for t in c.get("competitors", [])}
        if "home" not in side or "away" not in side:
            continue
        home = ab(side["home"]) == team
        me, them = (side["home"], side["away"]) if home else (side["away"], side["home"])
        at = _et(e["date"])
        status = (c.get("status") or {}).get("type") or {}
        if status.get("completed"):
            score = lambda t: float((t.get("score") or {}).get("value") or 0)
            detail = str(status.get("detail") or status.get("shortDetail") or "")
            ot = detail.split("/", 1)[1].strip() if "/" in detail else None
            games.append(dict(week=None, date=at.strftime("%Y-%m-%d"), opp=ab(them), home=home,
                              pf=score(me), pa=score(them), spread=None, total=None, ats=None, ou=None, ot=ot or None))
        elif nxt is None and status.get("state", "pre") == "pre":
            season = int((e.get("season") or {}).get("year") or at.year)
            away_t, home_t = ab(side["away"]), ab(side["home"])
            nxt = dict(game_id=f"{game_id_prefix}{season}_{at:%Y%m%d}_{away_t}_{home_t}", week=None, gameday=at.strftime("%Y-%m-%d"),
                       gametime=at.strftime("%H:%M"), opp=ab(them), home=home, spread=None, total=None)
    label = ((js.get("requestedSeason") or js.get("season") or {}).get("displayName"))
    return games, nxt, label


def hockey_record(games: list[dict]) -> str:
    """"19-13-1": wins, regulation losses, and losses after regulation (overtime or a shootout), as the NHL counts them."""
    w = sum(g["pf"] > g["pa"] for g in games)
    otl = sum(g["pf"] < g["pa"] and bool(g.get("ot")) for g in games)
    return f"{w}-{len(games) - w - otl}-{otl}"


def split_record(games: list[dict], hockey: bool = False) -> dict:
    """{overall, home, road} from the scores (the standings' shape), for when ESPN's standings are missing a team."""
    rec = hockey_record if hockey else record
    return dict(overall=rec(games), home=rec([g for g in games if g["home"]]), road=rec([g for g in games if not g["home"]]))


def slate_next(nxt: Optional[dict], slate: list[dict]) -> Optional[dict]:
    """The next game with the run's view of it when it's on the slate (its kickoff, the team's spread from the home
    margin, and the total)."""
    if not nxt:
        return None
    g = next((g for g in slate if g["game_id"] == nxt["game_id"]), None)
    if not g:
        return dict(nxt, on_slate=False)
    line = _num(g.get("spread_line"))
    return dict(nxt, on_slate=True, gameday=g["gameday"], gametime=g["gametime"], total=_num(g.get("total")),
                spread=None if line is None else (line if nxt["home"] else -line))
