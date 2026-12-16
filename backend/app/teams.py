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
