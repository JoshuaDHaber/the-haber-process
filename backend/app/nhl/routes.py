"""/api/nhl/*: the NHL side of the app, the NBA's routes (nba/routes.py) in the same response shapes, so the UI shares
its components. No promos: King of the Court and the early-win token are basketball promotions."""
import threading
import time
from datetime import datetime
from functools import lru_cache
from typing import Callable, Literal, Optional

import numpy as np
import pandas as pd
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import books, config, market_fit, standings, started
from .. import teams as teamsm
from ..db import NhlAltLine, NhlOddsLine, NhlPickLog, NhlProjection, NhlRun, SessionLocal, current_lines, player_quotes
from ..engine import hot as hotm
from ..engine import moneyline as mlm
from ..engine import dvp as dvp_mod
from ..engine import gamectx, odds
from ..engine.ladder import ALT_OVER_LONG_SHOT, build_ladder, calibrated_mu, ladder_curve
from ..engine.market import curve_for, main_quotes, weight_for
from ..engine.picks import MAX_EV, best_picks, build_picks
from ..engine.search import rank_hits
from ..grading import base_rates as base_rates_for
from ..schemas import (TeamDetail, GameContext, BaseRates, SoftSpot, MarketBoard, AutoSync, BacktestStat, Correlations, Game, GameLogEntry, GradeReport, HistoryPoint, HotOut, HotTeamOut, InjuredPlayer, InjuryReport, KingBoard,
                       LadderOut, MoneylineGame, NhlMeta, NbaRunInfo, NhlSlate, OddsInfo, PickOut, PlayerDetail, PlayerHit, ProjectionOut)
from . import espn, grading, model
from . import odds as nhl_odds

NhlKind = Literal["sog", "hpts", "hast", "ags"]
router = APIRouter(prefix="/api/nhl", tags=["nhl"])
# main.py sets these: who may see owner-only bits, and the next scheduled NHL sync
is_admin: Callable[[Request], bool] = lambda request: False
auto_sync: Callable[[], AutoSync] = lambda: AutoSync(enabled=False)


def get_db():
    with SessionLocal() as s:
        yield s


def latest_run(db: Session) -> Optional[NhlRun]:
    return db.scalars(select(NhlRun).order_by(NhlRun.id.desc()).limit(1)).first()


def _records(df: pd.DataFrame) -> list[dict]:
    return df.replace({np.nan: None}).to_dict("records")


def _label(gid: str) -> str:
    _, away, home = espn.split_game_id(gid)
    return f"{away} @ {home}"


def _upcoming(run: NhlRun, now: Optional[datetime] = None) -> list[dict]:
    """The run's games that haven't started yet (a game in progress has no pregame prices worth showing)."""
    now = now or datetime.utcnow()
    return [g for g in run.games or [] if datetime.fromisoformat(g["start"].replace("Z", "+00:00")).replace(tzinfo=None) > now]


@router.get("/meta", response_model=NhlMeta)
def meta(request: Request, db: Session = Depends(get_db)):
    run = latest_run(db)
    # every game on the run, started ones too: the Games page lists those last, so their projections stay in view
    slate = started.slate(db, NhlRun, run)   # and today's started games an earlier run had
    recs = standings.records("hockey/nhl", run.season, config.NHL_CACHE, espn.ABBR) if slate else {}
    games = [Game(game_id=g["game_id"], label=_label(g["game_id"]), gameday=g["gameday"], gametime=g["gametime"],
                  records={t: recs[t] for t in (g["away"], g["home"]) if t in recs})
             for g in slate]
    fetched = dict(db.execute(select(NhlOddsLine.market, func.max(NhlOddsLine.fetched_at)).group_by(NhlOddsLine.market)).all())
    counts = current_lines(db, NhlOddsLine).groupby("market").size().to_dict()
    return NhlMeta(
        run=None if not run else NbaRunInfo(id=run.id, season=run.season, slate=run.slate or [],
                                            created_at=run.created_at.isoformat(), excluded=run.excluded or []),
        backtest={k: BacktestStat(**v) for k, v in (run.backtest or {}).items()} if run else {},
        odds={m: OddsInfo(fetched_at=t.isoformat(), lines=int(counts.get(m, 0))) for m, t in fetched.items()},
        games=games, has_odds_key=bool(config.ODDS_API_KEY_NHL()), auto_sync=auto_sync(), can_write=is_admin(request),
        books=books.shown((b for (b,) in db.execute(select(NhlOddsLine.book).distinct()).all()), books.hide_offshore(db)))


def _proj_frame(db: Session, run_id: int) -> pd.DataFrame:
    rows = db.scalars(select(NhlProjection).where(NhlProjection.run_id == run_id).order_by(NhlProjection.id)).all()
    return pd.DataFrame([{c.name: getattr(r, c.name) for c in NhlProjection.__table__.columns} for r in rows])


def _dists(run: NhlRun) -> dict:
    return {k: v for k, v in (run.variance or {}).items() if isinstance(v, dict) and not k.startswith("_")}


_pick_cache: dict = {}
_priced_cache: dict = {}
_priced_lock = threading.Lock()


def _wkey(w: Optional[float]):
    return None if w is None else round(w, 3)


def _priced(db: Session, run: NhlRun, version: tuple, w: Optional[float]) -> tuple[pd.DataFrame, pd.DataFrame]:
    """(projections, every book's priced quotes): one pricing of the board serves every book filter. The Parlays tab
    asks for each book at once, so the lock makes those requests wait for one pricing instead of each doing its own.
    w=None prices with the fitted market weights (app/market_fit.py)."""
    key = (run.id, version, _wkey(w), market_fit.fit_state(db, "nhl").get("fitted_at"))
    with _priced_lock:
        if key not in _priced_cache:
            _priced_cache.clear()   # only the newest odds and run are asked for
            proj = _proj_frame(db, run.id)
            priced = build_picks(proj, current_lines(db, NhlOddsLine), w, dists=_dists(run), best_only=False,
                                 book_weights=market_fit.book_weights(db, "nhl"), fitted=market_fit.market_weights(db, "nhl"),
                                 max_ev=MAX_EV)
            _priced_cache[key] = proj, market_fit.add_moves(db, "nhl", priced, proj, _dists(run))
        return _priced_cache[key]


def all_picks(db: Session, run: NhlRun, w: Optional[float], book: Optional[str] = None) -> pd.DataFrame:
    version = tuple(sorted(db.execute(select(NhlOddsLine.market, func.max(NhlOddsLine.fetched_at)).group_by(NhlOddsLine.market)).all()))
    live = frozenset(g["game_id"] for g in _upcoming(run))   # a game that starts leaves the board
    hide = books.hide_offshore(db)
    key = (run.id, version, _wkey(w), book, live, hide, market_fit.fit_state(db, "nhl").get("fitted_at"))
    if key not in _pick_cache:
        if len(_pick_cache) > 40:
            _pick_cache.clear()
        proj, priced = _priced(db, run, version, w)
        all_books = priced.book.unique() if not priced.empty else []
        picks = best_picks(priced, books.pricing_books(book, all_books, hide)) if not priced.empty else priced.copy()
        if not picks.empty:
            l5 = dict(zip(zip(proj.player_id, proj.kind), proj.last5))
            picks["last5"] = [l5.get(k, []) for k in zip(picks.player_id, picks.kind)]
            picks = picks[picks.game_id.isin(live)]
        else:
            picks["last5"] = []
        _pick_cache[key] = picks
    return _pick_cache[key]


SPOT_KINDS = ("sog", "hpts", "hast", "ags")   # the soft-spots board's markets


@router.get("/soft-spots", response_model=list[SoftSpot])
def soft_spots(db: Session = Depends(get_db)):
    """The slate's defenses by how much they give up to forwards and defensemen in each market against those players'
    usual (the matchup grades, which are by that group), softest first, with the slate's players there. Context, not an edge."""
    run = latest_run(db)
    if not run:
        return []
    live = {g["game_id"] for g in _upcoming(run)}
    proj = _proj_frame(db, run.id)
    if proj.empty:
        return []
    proj = proj[proj.game_id.isin(live) & proj.kind.isin(SPOT_KINDS)]
    return dvp_mod.soft_spots(proj.assign(pos=proj.pos.map(espn.position_group)))   # C, LW, RW -> F: one spot per group
@router.get("/market", response_model=MarketBoard)
def market_board(db: Session = Depends(get_db)):
    """The slate's market from stored odds history (no Odds API credits), as GET /api/market."""
    run = latest_run(db)
    live = [g["game_id"] for g in _upcoming(run)] if run else []
    if not live:
        return MarketBoard(moves=[], outliers=[])
    return market_fit.cached_board(db, run.id, _proj_frame(db, run.id), _dists(run), "nhl", live)


@router.get("/games/{game_id}/context", response_model=GameContext)
def game_context(game_id: str, db: Session = Depends(get_db)):
    """One game's context for its page: implied goals and a game-script read (engine/gamectx.nhl_context)."""
    run = latest_run(db)
    g = next((g for g in (run.games or []) if g["game_id"] == game_id), None) if run else None
    if g is None:
        raise HTTPException(404, "That game isn't on the slate")
    margin = ((run.teams or {}).get(game_id) or {}).get("margin")
    sigma = ((run.variance or {}).get("_moneyline") or {}).get("sigma")
    # the win chance the moneyline card shows (the market blended with the model), so the script and the card agree
    priced = next((m for m in build_moneylines(db, run) if m["game_id"] == game_id), None)
    p_home = next((s["prob"] for s in priced["sides"] if s["home"]), None) if priced else None
    return gamectx.nhl_context(dict(game_id=game_id, home=g["home"], away=g["away"], total=g.get("total"), margin=margin, sigma=sigma,
                                    p_home=p_home))


@router.get("/projections", response_model=list[ProjectionOut])
def projections(kind: Optional[NhlKind] = None, game_id: Optional[str] = None, gameday: Optional[str] = None, q: Optional[str] = None,
                db: Session = Depends(get_db)):
    run = latest_run(db)
    if not run:
        return []
    # one game's projections stay up after it starts (its page shows them); the slate-wide boards drop it
    # (from the earlier run it was carried from, when a sync since has dropped it)
    rid = started.run_for_game(db, NhlRun, run, game_id) if game_id else run.id
    if rid is None:
        return []
    live = [game_id] if game_id else [g["game_id"] for g in _upcoming(run)]
    stmt = select(NhlProjection).where(NhlProjection.run_id == rid, NhlProjection.game_id.in_(live)).order_by(NhlProjection.mu.desc(), NhlProjection.id)
    if kind:
        stmt = stmt.where(NhlProjection.kind == kind)
    if game_id:
        stmt = stmt.where(NhlProjection.game_id == game_id)
    if gameday:
        stmt = stmt.where(NhlProjection.gameday == gameday)
    if q:
        stmt = stmt.where(NhlProjection.name.ilike(f"%{q}%"))
    return db.scalars(stmt).all()


@router.get("/picks", response_model=list[PickOut])
def picks(kind: Optional[NhlKind] = None, side: Optional[Literal["Over", "Under"]] = None, game_id: Optional[str] = None,
          gameday: Optional[str] = None, q: Optional[str] = None, book: Optional[str] = None, min_ev: float = Query(0.03, ge=-1, le=1),
          market_weight: Optional[float] = Query(None, ge=0, le=1), include_flagged: bool = False,
          limit: int = Query(200, ge=1, le=1000), db: Session = Depends(get_db)):
    run = latest_run(db)
    if not run:
        return []
    df = all_picks(db, run, market_weight, book)
    if df.empty:
        return []
    df = df[df.ev >= min_ev]
    if not include_flagged:
        df = df[~df.flagged]
    if kind:
        df = df[df.kind == kind]
    if side:
        df = df[df.side == side]
    if game_id:
        df = df[df.game_id == game_id]
    if gameday:
        df = df[df.gameday == gameday]
    if q:
        df = df[df.name.str.contains(q, case=False, regex=False)]
    return _records(df.head(limit))


@router.get("/hot", response_model=list[HotOut])
def hot(kind: Optional[NhlKind] = None, side: Literal["Over", "Under"] = "Over", game_id: Optional[str] = None,
        gameday: Optional[str] = None, q: Optional[str] = None, book: Optional[str] = None,
        window: int = Query(10, ge=3, le=30), limit: int = Query(200, ge=1, le=1000), db: Session = Depends(get_db)):
    """Who's hot: players whose last `window` games mostly cleared the line they're posted at now (Under: stayed below it)."""
    run = latest_run(db)
    if not run:
        return []
    df = all_picks(db, run, None, book)
    if df.empty:
        return []
    df = df[df.side == side]
    if kind:
        df = df[df.kind == kind]
    if game_id:
        df = df[df.game_id == game_id]
    if gameday:
        df = df[df.gameday == gameday]
    if q:
        df = df[df.name.str.contains(q, case=False, regex=False)]
    return hotm.hot_rows(df.replace({np.nan: None}), _hot_logs(run.id, run.season, sorted(df.player_id.unique()), int(time.time() // 10800)), window)[:limit]


_hot_cache: dict = {}


def _hot_logs(run_id: int, season: int, player_ids: list, slot: int) -> dict:
    """(player_id, kind) -> values oldest first, the drawer's logs for every player asked about. Kept per run and
    three-hour slot (ESPN's current-season logs are re-read after three hours), so a page view reads the disk cache once."""
    key = (run_id, slot)
    if _hot_cache.get("key") != key:
        _hot_cache.clear()
        _hot_cache["key"], _hot_cache["logs"] = key, {}
    have = _hot_cache["logs"]
    todo = [pid for pid in player_ids if pid not in have]
    if todo:
        logs = espn.gamelogs(todo, [season - 1, season], season, log=lambda _: None)
        logs = logs[logs.toi > 0]
        by = {pid: g for pid, g in logs.groupby("player_id")}
        for pid in todo:
            g = by.get(pid)
            # anytime goalscorer's log counts goals: one or more clears its 0.5 line
            have[pid] = {} if g is None else {k: [e.yards for e in v] for k, v in _logs_from(g.tail(120)).items()}
    return {(pid, k): v for pid in player_ids for k, v in have[pid].items()}


@router.get("/correlations", response_model=Correlations)
def correlations(db: Session = Depends(get_db)):
    """The latest NHL run's same-game correlations (same shape as /api/correlations), for pricing parlays."""
    return build_correlations(latest_run(db))


def build_correlations(run: Optional[NhlRun]) -> Correlations:
    c = ((run.variance or {}).get("_correlation") if run else None) or {}
    return Correlations(pairs={k: v[0] for k, v in (c.get("pairs") or {}).items()}, check=c.get("check") or {})


@router.get("/base-rates", response_model=BaseRates)
def base_rates(db: Session = Depends(get_db)):
    """GET /api/base-rates for the NHL's graded board (nhl_pick_log)."""
    return base_rates_for(db, NhlPickLog)


@router.get("/grades", response_model=GradeReport)
def grades(request: Request, season: Optional[int] = None, db: Session = Depends(get_db)):
    """How the NHL board did once graded (app/nhl/grading.py), against the close too, and the fitted weights.
    Model check is the owner's page, so this is admin-only."""
    if not is_admin(request):
        raise HTTPException(403, "Admin only")
    return dict(grading.report(db, season), market_fit=market_fit.summary(db, "nhl", current_lines(db, NhlOddsLine).book.unique()))


@router.get("/moneylines", response_model=list[MoneylineGame])
def moneylines(book: Optional[str] = None, market_weight: Optional[float] = Query(None, ge=0, le=1), db: Session = Depends(get_db)):
    """Both teams' win chances (overtime and shootout included) for every slate game still to start (model, market,
    blend) and the best moneyline."""
    return build_moneylines(db, latest_run(db), market_weight, book)


def build_moneylines(db: Session, run: Optional[NhlRun], market_weight: Optional[float] = None, book: Optional[str] = None) -> list[dict]:
    if not run or not run.teams:
        return []
    live = {g["game_id"] for g in _upcoming(run)}
    games = {gid: g for gid, g in run.teams.items() if gid in live}
    lines = current_lines(db, NhlOddsLine)
    w = weight_for(market_fit.market_weights(db, "nhl"), "ml", None) if market_weight is None else market_weight
    return mlm.price(games, lines, w, books.pricing_books(book, lines.get("book", []), books.hide_offshore(db)), names=nhl_odds.TEAM_NAMES,
                     min_market_weight=model.ML_MIN_MARKET_WEIGHT, book_weights=market_fit.book_weights(db, "nhl"))


@router.get("/moneylines/{game_id}/{team}/lines", response_model=LadderOut)
def moneyline_lines(game_id: str, team: str, market_weight: Optional[float] = Query(None, ge=0, le=1), db: Session = Depends(get_db)):
    """One team's moneyline at every book, shaped like a player's line ladder, for shopping a betslip leg between books."""
    run = latest_run(db)
    lines = current_lines(db, NhlOddsLine)
    w = weight_for(market_fit.market_weights(db, "nhl"), "ml", None) if market_weight is None else market_weight
    out = run and run.teams and mlm.side_ladder(run.teams, lines, game_id, team, w, books.pricing_books(None, lines.get("book", []), books.hide_offshore(db)),
                                                names=nhl_odds.TEAM_NAMES, min_market_weight=model.ML_MIN_MARKET_WEIGHT,
                                                book_weights=market_fit.book_weights(db, "nhl"))
    if not out:
        raise HTTPException(404, "That team isn't playing that game")
    return out


@router.get("/hot-teams", response_model=list[HotTeamOut])
def hot_teams(book: Optional[str] = None, game_id: Optional[str] = None, gameday: Optional[str] = None,
              window: int = Query(10, ge=3, le=30), db: Session = Depends(get_db)):
    """Who's hot, teams: those on a winning streak, with their moneyline and its EV (games still to start)."""
    run = latest_run(db)
    priced = [g for g in build_moneylines(db, run, None, book)
              if (not game_id or g["game_id"] == game_id) and (not gameday or g["gameday"] == gameday)]
    return mlm.hot_teams(priced, run.teams, window) if priced else []


@router.get("/injuries", response_model=InjuryReport)
def injuries(db: Session = Depends(get_db)):
    """ESPN's injury report for every team on the slate (re-read at most every 15 minutes)."""
    run = latest_run(db)
    if not run:
        return InjuryReport()
    teams = {t for g in run.games or [] for t in (g["home"], g["away"])}
    props = {pid: kind for pid, kind in db.execute(select(NhlProjection.player_id, NhlProjection.kind)
                                                   .where(NhlProjection.run_id == run.id, NhlProjection.kind == "sog"))}
    rows, fetched = _injuries(int(time.time() // 900))
    out: dict = {}
    for r in rows:
        if r["team"] not in teams:
            continue
        out.setdefault(r["team"], []).append(InjuredPlayer(
            player_id=r["player_id"] or r["name"], name=r["name"], pos=r["pos"], team=r["team"], side="off",
            status=SHOWN_STATUS.get(r["status"], r["status"]), injury=r["injury"], practice="", rest=False, kind=props.get(r["player_id"]),
            comment=_note(r["comment"], r["status"]), return_date=r["return_date"], updated=r["updated"]))
    order = {"Out": 0, "IR": 0, "Suspension": 0, "Doubtful": 1, "Questionable": 2, "Day-To-Day": 2, "Probable": 3}
    for players in out.values():
        players.sort(key=lambda p: (order.get(p.status, 4), p.name))
    return InjuryReport(season=run.season, fetched_at=fetched, teams=out)


# ESPN's hockey statuses as the injury cards name them (the NFL's reserve list is "IR" there too)
SHOWN_STATUS = {"Injured Reserve": "IR", "Long Term Injured Reserve": "IR", "Suspended": "Suspension"}


def _note(comment: str, status: str) -> str:
    """ESPN's hockey notes are often just the status again ("ir", "out"): those say nothing the badge doesn't."""
    c = (comment or "").strip()
    return "" if c.lower() in {status.lower(), "ir", "ltir", "out", "dtd", "day-to-day"} else c


@lru_cache(maxsize=2)
def _injuries(_slot: int):
    return espn.injuries()


HEADSHOT = "https://a.espncdn.com/i/headshots/nhl/players/full/{}.png"


@lru_cache(maxsize=1)
def _rosters(_slot: int) -> pd.DataFrame:
    """Every rostered player, re-read every 3 hours (ESPN's roster pages are cached on disk as long)."""
    try:
        return espn.rosters()
    except Exception:   # search still covers the slate's projected players
        return pd.DataFrame(columns=["player_id", "name", "pos", "team", "headshot"])


@router.get("/slate", response_model=NhlSlate)
def slate(request: Request, book: Optional[str] = None, market_weight: Optional[float] = Query(None, ge=0, le=1),
          parts: str = "meta,picks,moneylines,injuries", db: Session = Depends(get_db)):
    """The games page in one request instead of four (as /api/slate): meta, its plays at any edge, moneylines, injuries."""
    want = set(parts.split(","))
    return NhlSlate(
        meta=meta(request, db) if "meta" in want else None,
        picks=picks(kind=None, side=None, game_id=None, gameday=None, q=None, book=book, min_ev=0, market_weight=market_weight,
                    include_flagged=False, limit=1000, db=db) if "picks" in want else None,
        moneylines=moneylines(book=book, market_weight=market_weight, db=db) if "moneylines" in want else None,
        injuries=injuries(db) if "injuries" in want else None)


@router.get("/player-search", response_model=list[PlayerHit])
def player_search(q: str = Query("", max_length=60), limit: int = Query(12, ge=1, le=50), db: Session = Depends(get_db)):
    """Rostered players whose name matches q: the slate's projected players first, then everyone else (not playing on the slate)."""
    if not q.strip():
        return []
    run = latest_run(db)
    live = [g["game_id"] for g in _upcoming(run)] if run else []
    hits = {pid: dict(player_id=pid, name=n, pos=pos, team=t, headshot=HEADSHOT.format(pid), projected=True)
            for pid, n, pos, t in db.execute(select(NhlProjection.player_id, NhlProjection.name, NhlProjection.pos, NhlProjection.team)
                                             .where(NhlProjection.run_id == run.id, NhlProjection.game_id.in_(live)).distinct())} if run else {}
    for r in _rosters(int(time.time() // 10800)).to_dict("records"):
        shot = r["headshot"] if isinstance(r["headshot"], str) and r["headshot"] else HEADSHOT.format(r["player_id"])  # NaN when ESPN has none
        hits.setdefault(r["player_id"], dict(r, headshot=shot, projected=False))
    return rank_hits(list(hits.values()), q, limit)


@router.get("/players/{player_id}", response_model=PlayerDetail)
def player(player_id: str, market_weight: Optional[float] = Query(None, ge=0, le=1), db: Session = Depends(get_db)):
    run = latest_run(db)
    rows = db.scalars(select(NhlProjection).where(NhlProjection.run_id == run.id, NhlProjection.player_id == player_id).order_by(NhlProjection.id)).all() if run else []
    pp = None
    if not rows:
        # a player whose game started earlier today and has left the newest run: its pregame projections, no prices
        for gid, (_, rid) in started.carried(db, NhlRun, run).items():
            rows = db.scalars(select(NhlProjection).where(NhlProjection.run_id == rid, NhlProjection.game_id == gid, NhlProjection.player_id == player_id).order_by(NhlProjection.id)).all()
            if rows:
                pp = pd.DataFrame()
                break
    if not rows:
        raise HTTPException(404, "Player has no projection in the current run")
    p = rows[0]
    if pp is None:
        df = all_picks(db, run, market_weight)
        pp = df[df.player_id == player_id] if not df.empty else df
    return PlayerDetail(player_id=player_id, name=p.name, pos=p.pos, team=p.team,
                        headshot=HEADSHOT.format(player_id),
                        projections=[ProjectionOut.model_validate(r, from_attributes=True) for r in rows],
                        picks=_records(pp), logs=_game_logs(player_id, run.season))


def _game_logs(player_id: str, season: int, n: int = 120) -> dict:
    """The skater's games per market this season and last (value, with time on ice as the volume, up to the last n), from
    the cached ESPN logs: the drawer charts the last 12 and works out hit rates from the rest. For anytime goalscorer the
    value is his goals."""
    logs = espn.gamelogs([player_id], [season - 1, season], season, log=lambda _: None)
    return _logs_from(logs[logs.toi > 0].tail(n))


def _logs_from(logs: pd.DataFrame) -> dict:
    """One player's game log rows (oldest first) as GameLogEntry lists per stat."""
    label = lambda d: datetime.fromisoformat(d).strftime("%b %-d")  # noqa: E731
    return {k: [GameLogEntry(label=label(r.date), opp=r.opp or "", yards=float(r.g if k == "ags" else model.actual(r, k)),
                             volume=float(r.toi), season=int(r.season), home=bool(r.home))
                for r in logs.itertuples()] for k in model.ALL_KINDS}


@router.get("/players/{player_id}/lines", response_model=LadderOut)
def player_lines(player_id: str, kind: NhlKind, odds_range: int = Query(300, ge=0, le=100000),
                 market_weight: Optional[float] = Query(None, ge=0, le=1), db: Session = Depends(get_db)):
    """Every posted quote for one player and stat, main and alternate lines, all books, priced by the model blended
    with the market's distribution read off the ladder."""
    run = latest_run(db)
    p = _proj(db, run, player_id, kind)
    key = odds.norm(p.name)
    main = player_quotes(db, kind, key, p.game_id, NhlOddsLine).assign(alt=False)
    alts = [r for r in db.scalars(select(NhlAltLine).where(NhlAltLine.game_id == p.game_id, NhlAltLine.market == kind).order_by(NhlAltLine.id)).all()
            if odds.norm(r.player) == key]
    alt_df = pd.DataFrame([dict(player=r.player, market=r.market, line=r.line, over_odds=r.over_odds, under_odds=r.under_odds,
                                book=r.book, over_link=r.over_link, under_link=r.under_link, event_link=r.event_link,
                                game_id=r.game_id, alt=True) for r in alts], columns=list(main.columns))
    quotes = pd.concat([f for f in (main, alt_df) if not f.empty] or [main], ignore_index=True)
    dist = _dists(run).get(kind)
    curve = ladder_curve(quotes, p.mu, kind, dist, market_fit.book_weights(db, "nhl"))
    w = market_fit.ladder_weight(market_weight, market_fit.market_weights(db, "nhl"), p, main)
    # the market's calibration curve, through the projection at the consensus line (the board's: one line per book,
    # market.main_quotes, so Bovada's ladder in the main market doesn't move it), not on each rung
    cons = main_quotes(main.assign(key=key)).line.median() if not main.empty else None
    mu = calibrated_mu(p.mu, p.sd, cons, kind, dist, curve_for(market_fit.market_weights(db, "nhl"), kind))
    if books.hide_offshore(db):
        quotes = quotes[~quotes.book.isin(books.OFFSHORE)]
    fetched = max((r.fetched_at for r in alts), default=None)
    return LadderOut(kind=kind, mu=p.mu, sd=p.sd, game_id=p.game_id, alt_fetched_at=fetched.isoformat() if fetched else None,
                     curve=curve, w=w if curve else None,
                     quotes=build_ladder(mu, p.sd, quotes, odds_range, kind, dist, curve, w, long_shot=ALT_OVER_LONG_SHOT))


def _proj(db: Session, run: Optional[NhlRun], player_id: str, kind: str) -> NhlProjection:
    p = db.scalars(select(NhlProjection).where(NhlProjection.run_id == run.id, NhlProjection.player_id == player_id,
                                               NhlProjection.kind == kind)).first() if run else None
    if not p:
        raise HTTPException(404, "No projection for that player and stat in the current run")
    return p


@router.get("/players/{player_id}/history", response_model=list[HistoryPoint])
def player_history(player_id: str, kind: NhlKind, db: Session = Depends(get_db)):
    """How one player's market moved: per odds fetch, the consensus line and its fair over chance."""
    run = latest_run(db)
    p = _proj(db, run, player_id, kind)
    return market_fit.line_history(db, p.game_id, p.name, kind, p.mu, p.sd, _dists(run).get(kind), "nhl")


def warm_caches() -> None:
    """Build what the games page asks for before a visitor does (main.warm_caches runs it after every job)."""
    try:
        with SessionLocal() as db:
            run = latest_run(db)
            if not run:
                return
            shown = books.shown((b for (b,) in db.execute(select(NhlOddsLine.book).distinct()).all()), books.hide_offshore(db))
            for book in [None, *shown]:
                all_picks(db, run, None, book)
            build_moneylines(db, run)
            injuries(db)
    except Exception as e:   # a request builds it instead
        print(f"Couldn't warm the NHL caches: {e}")


def clear_caches():
    _pick_cache.clear()
    _hot_cache.clear()
    _priced_cache.clear()
    _injuries.cache_clear()


@router.get("/teams/{team}", response_model=TeamDetail)
def team_detail(team: str, book: Optional[str] = None, db: Session = Depends(get_db)):
    """One team for its drawer: this season's scores from ESPN's team schedule (re-read at most hourly; no lines, so no
    record against the spread), its record and streak, its next game with the moneyline at `book` when it's on the slate,
    and then its defense's grades and the game script read."""
    team = team.upper()
    if team not in nhl_odds.TEAM_NAMES:
        raise HTTPException(404, "No such team")
    run = latest_run(db)
    ids = {t["abbr"]: t["id"] for t in _try(espn.teams, [])}
    js = _try(lambda: espn.get_json(f"{espn.SITE}/teams/{ids.get(team, team.lower())}/schedule", max_age_hours=1), {})
    games, nxt, label = teamsm.espn_season(js, team, espn.GAME_ID_PREFIX + "_", espn.ABBR)
    season = run.season if run else int(label.split("-")[0]) + 1 if label else datetime.utcnow().year
    recs = _try(lambda: standings.records("hockey/nhl", season, config.NHL_CACHE, espn.ABBR), {})
    nxt = teamsm.slate_next(nxt, _upcoming(run) if run else [])
    out = dict(team=team, name=nhl_odds.TEAM_NAMES[team], league="nhl", season=season, season_label=label, games=games,
               streak=teamsm.streak(games), record=recs.get(team) or (teamsm.split_record(games, True) if games else None))
    if nxt and nxt["on_slate"]:
        ml = next((g for g in build_moneylines(db, run, None, book) if g["game_id"] == nxt["game_id"]), None)
        nxt["moneyline"] = next((s for s in ml["sides"] if s["team"] == team), None) if ml else None
        out["defense"] = [s for s in soft_spots(db) if s["defense"] == team]
        out["usage"] = _try(lambda: next((t for t in game_context(nxt["game_id"], db)["teams"] if t["team"] == team), None), None)
    out["next"] = nxt
    return out


def _try(fn, default):
    """ESPN or a cached copy, else the default: the drawer still opens with what the app has."""
    try:
        return fn()
    except Exception:
        return default
