"""Games that started earlier today but fell off the newest run (NBA and NHL).

A sync builds its slate from games that haven't started, so the 2:30 PM run drops the 1 PM game. The Games page keeps
today's started games at the bottom with their pregame projections: these read them from the newest earlier run that
had each one. Nothing is copied between runs, so grading and the model check never see a game twice.
"""
from datetime import datetime, timedelta
from typing import Optional

from sqlalchemy import select

from .nba.espn import today_et

LOOKBACK = timedelta(hours=24)   # runs this recent can hold a game that started today
LATE = timedelta(hours=6)        # a game that started late last night stays up past midnight


def _start(g: dict) -> datetime:
    return datetime.fromisoformat(g["start"].replace("Z", "+00:00")).replace(tzinfo=None)


def carried(db, run_cls, run, now: Optional[datetime] = None) -> dict[str, tuple[dict, int]]:
    """game_id -> (game, run id) for each game that started today (Eastern), or in the last few hours, and isn't on `run`,
    from the newest earlier run that had it."""
    if run is None:
        return {}
    now = now or datetime.utcnow()
    today = today_et(now).isoformat()
    have = {g["game_id"] for g in run.games or []}
    out: dict[str, tuple[dict, int]] = {}
    rows = db.execute(select(run_cls.id, run_cls.games).where(run_cls.id < run.id, run_cls.created_at >= now - LOOKBACK)
                      .order_by(run_cls.id.desc())).all()
    for rid, games in rows:
        for g in games or []:
            gid = g["game_id"]
            if gid in have or gid in out or _start(g) > now:
                continue
            if g["gameday"] == today or now - _start(g) < LATE:
                out[gid] = (g, rid)
    return out


def slate(db, run_cls, run, now: Optional[datetime] = None) -> list[dict]:
    """The run's games plus today's started games it no longer has, by start time."""
    if run is None:
        return []
    return sorted([*(run.games or []), *(g for g, _ in carried(db, run_cls, run, now).values())], key=lambda g: g["start"])


def run_for_game(db, run_cls, run, game_id: str) -> Optional[int]:
    """The run that holds a game's projections: the newest run when it's on it, else the earlier run it was carried from."""
    if run is None:
        return None
    if any(g["game_id"] == game_id for g in run.games or []):
        return run.id
    hit = carried(db, run_cls, run).get(game_id)
    return hit[1] if hit else None
