"""NHL pipeline: ESPN data -> backtest -> skater projections and team win chances -> DB; and odds refresh -> DB.

The slate is the next two game dates (Eastern) with games still to start. The first run fetches every rostered skater's
game logs for three seasons (a few minutes); after that, finished seasons are cached for good and a run takes seconds.
"""
import math
import time
from datetime import datetime, timedelta
from typing import Callable, Optional

import pandas as pd
import requests

from ..db import NhlAltLine, NhlOddsLine, NhlProjection, NhlRun, NhlRunTables, SessionLocal
from ..engine import correlation as cm
from ..engine import moneyline as mlm
from ..engine import odds as nfl_odds
from ..odds_keys import KeyRing
from ..pipeline import _correlation_line, _s, archive_quotes, store_lines
from . import espn, grading, model
from . import odds as nhl_odds

Log = Callable[[str], None]
# statuses that keep a skater off the board ("Day-To-Day" players are projected: most of them play)
DROP = {"Out", "Injured Reserve", "Long Term Injured Reserve", "Suspension", "Suspended", "Doubtful"}
PROPS_WINDOW_HOURS = 20   # props are fetched for games starting within this long (books post them the day of)
KEEP_RUNS = 16            # two syncs a day: eight days, so a forgotten bet can be added late (bets.LATE_DAYS)
BACKTEST_FROM = (10, 20)  # the walk-forward starts on this (month, day) of the season before last


def run_projections(log: Log = print, now: Optional[datetime] = None) -> Optional[int]:
    """Project the slate and store an NhlRun. Returns its id (None when there are no games coming up)."""
    now = now or datetime.utcnow()
    today = espn.today_et(now)
    season = espn.season_for(today)
    log("NHL: schedule...")
    slate = espn.slate(now)
    if not slate:
        log("  no NHL games in the next 10 days; nothing to project")
        return None
    dates = sorted({g["gameday"] for g in slate})
    log(f"  slate: {len(slate)} games on {', '.join(dates)}")
    log("NHL: rosters and game logs...")
    ro = espn.rosters()
    logs = espn.gamelogs(list(ro.player_id), [season - 2, season - 1, season], season, log)
    logs = logs[logs.date < today.isoformat()]
    with SessionLocal() as s:
        grading.grade_logged(s, logs, today, log)
    pos = {p: espn.position_group(x) for p, x in zip(ro.player_id, ro.pos)}

    log("NHL: walk-forward backtest (pricing tables, accuracy)...")
    start = datetime(season - 2, *BACKTEST_FROM).date()
    end = today - timedelta(days=1)
    bt = model.walk_forward(logs, pos, start, end)
    backtest, dists = model.calibrate(bt)
    for k, b in backtest.items():
        if b.get("metric") == "brier":
            log(f"  {k}: Brier {b['mae_model']:.4f} vs the skater's last-10 rate {b['mae_naive']:.4f} over {b['n']:,} games")
        else:
            log(f"  {k}: RMSE {b['mae_model']:.3f} vs last-10 average {b['mae_naive']:.3f} over {b['n']:,} games"
                f" (negative binomial size {round(dists[k]['nb'], 1) if dists[k].get('nb') else 'Poisson'})")
    corr = cm.fit(model.with_chances(bt, dists), dists)
    log("  " + _correlation_line(corr))
    games = espn.team_games(logs)
    ml_bt = model.ml_walk_forward(games, start, end)
    sigma = mlm.fit_sigma(ml_bt, model.SIGMA_GRID)
    backtest["ml"] = mlm.summary(ml_bt, sigma)
    teams = model.ml_project(games, slate, sigma, today)
    form = mlm.form(games[games.season == season], {t for g in teams.values() for t in (g["home"], g["away"])})
    for g in teams.values():
        g["form"] = {t: form[t] for t in (g["home"], g["away"])}
    log(f"  team ratings: win-probability curve sd {sigma:.2f} goals, Brier {backtest['ml']['mae_model']:.3f}"
        f" (always the home team's usual rate: {backtest['ml']['mae_naive']:.3f})")

    log("NHL: injuries and projections...")
    try:
        inj, _ = espn.injuries()
    except Exception as e:  # the report is context; projections still go out without it
        log(f"  couldn't load the injury report ({e}); projecting everyone")
        inj = []
    status = {r["player_id"]: r["status"] for r in inj if r["player_id"]}
    on_slate = {t for g in slate for t in (g["home"], g["away"])}
    roster = ro[ro.team.isin(on_slate)]
    st = model.states(logs[logs.player_id.isin(set(roster.player_id))], pos, season, model.priors(logs, pos))
    opp = model.opp_factors(logs, today)
    matchups = model.dvp(logs, today, pos)
    by_team = {t: g for t, g in roster.groupby("team")}
    rows, excluded = [], []
    for g in slate:
        for team, other, home in ((g["away"], g["home"], False), (g["home"], g["away"], True)):
            for p in by_team.get(team, pd.DataFrame()).itertuples():
                s = st.get(p.player_id)
                stat = status.get(p.player_id, "")
                if not s or s["toi"] < model.MIN_TOI:
                    continue
                if stat in DROP:
                    excluded.append(f"{p.name} ({stat})")
                    continue
                base = model.project_base(s, opp, other)
                kinds = {k: (mu, math.sqrt(max(mu, 1e-9) * (1 + mu / (dists[k].get("nb") or math.inf))), mu / max(s["toi"], 1e-9))
                         for k, mu in model.market_mus(base).items()}
                chance = model.goal_chance(base["g"], dists)
                kinds["ags"] = (chance, math.sqrt(chance * (1 - chance)), base["g"])
                grp = pos.get(p.player_id, "F")
                for k, (mu, sd, eff) in kinds.items():
                    parts_ = model.SOURCE.get(k, ("g",))
                    rate = sum(s[b] for b in parts_)
                    raw = s["toi"] * rate
                    parts = dict(min=s["toi"], tm_min=1.0, out=[], rate=rate, opp=sum(base[b] for b in parts_) / max(raw, 1e-9), tm=1.0)
                    dv = matchups.get(k, {}).get((other, grp))
                    rows.append(NhlProjection(player_id=p.player_id, name=p.name, pos=p.pos or grp, team=team, opp=other,
                                              home=home, kind=k, mu=float(mu), sd=float(sd), vol=float(s["toi"]), eff=float(eff),
                                              spread=0.0, status=stat, game_id=g["game_id"], gameday=g["gameday"],
                                              gametime=g["gametime"], last5=s["last5_" + k], wx=1.0, teammate_out="", parts=parts,
                                              dvp=dv[0] if dv else None, dvp_rank=dv[1] if dv else None, dvp_n=dv[2] if dv else None))
    with SessionLocal() as s:
        run = NhlRun(season=season, slate=dates, backtest=backtest, created_at=now,
                     variance={**dists, "_correlation": corr, "_moneyline": dict(sigma=sigma, halflife_days=model.ML_HL_DAYS,
                                                                                min_market_weight=model.ML_MIN_MARKET_WEIGHT)},
                     excluded=sorted(set(excluded)), games=slate, teams=teams)
        run.projections = rows
        s.add(run)
        s.commit()
        s.add(NhlRunTables(run_id=run.id, created_at=now, tables=run_tables(run.variance)))
        s.commit()
        for old in s.query(NhlRun).order_by(NhlRun.id.desc()).offset(KEEP_RUNS).all():
            s.delete(old)
        s.commit()
        log(f"Stored NHL run {run.id}: {len(rows) // len(model.ALL_KINDS)} skaters projected, {len(set(excluded))} ruled out")
        return run.id


def run_tables(variance: dict) -> dict:
    """The part of a run's variance that prices props: the per-market tables and the anytime correction."""
    return {k: v for k, v in (variance or {}).items() if not k.startswith("_") or k == "_ags"}


# ---------- odds ----------
def _start(g: dict) -> datetime:
    """Naive UTC puck drop."""
    return datetime.fromisoformat(g["start"].replace("Z", "+00:00")).replace(tzinfo=None)


def sync_plan(session, slate: list[dict], mode: str = "missing", now: Optional[datetime] = None) -> dict:
    """What an odds sync would buy, as the NBA's (nba/pipeline.sync_plan): moneylines one credit for the slate, props
    one credit per market per game starting within PROPS_WINDOW_HOURS, alternate lines once per game and market."""
    now = now or datetime.utcnow()
    if mode == "none":
        return dict(total_games=len(slate), games=[], moneylines=False, credits=0)
    have, have_alt = {}, {}
    for gid, market in session.query(NhlOddsLine.game_id, NhlOddsLine.market).distinct():
        have.setdefault(gid, set()).add(market)
    for gid, market in session.query(NhlAltLine.game_id, NhlAltLine.market).distinct():
        have_alt.setdefault(gid, set()).add(market)
    out = []
    for g in slate:
        at = _start(g)
        if at <= now or at - now > timedelta(hours=PROPS_WINDOW_HOURS):
            continue
        need = list(nhl_odds.PROP_KINDS) if mode == "all" else [k for k in nhl_odds.PROP_KINDS if k not in have.get(g["game_id"], set())]
        need_alt = [k for k in nhl_odds.ALT_KINDS if k not in have_alt.get(g["game_id"], set())]
        if need or need_alt:
            out.append(dict(game_id=g["game_id"], away=g["away"], home=g["home"], label=f"{g['away']} @ {g['home']}",
                            gameday=g["gameday"], need=need, need_alt=need_alt, credits=len(need) + len(need_alt)))
    return dict(total_games=len(slate), games=out, moneylines=True, credits=1 + sum(g["credits"] for g in out))


def _match_events(events: list[dict], slate: list[dict]) -> dict:
    """game_id -> Odds API event id, by teams and Eastern start date."""
    out = {}
    for e in events:
        if not e.get("commence"):
            continue
        day = espn._et(e["commence"]).strftime("%Y-%m-%d")
        for g in slate:
            if (g["away"], g["home"]) == (e["away"], e["home"]) and abs((pd.Timestamp(g["gameday"]) - pd.Timestamp(day)).days) <= 1:
                out[g["game_id"]] = e["id"]
    return out


def refresh_odds(mode: str = "missing", log: Log = print, progress: Callable[[int, int], None] = None,
                 credit_floor: Optional[int] = None, now: Optional[datetime] = None) -> dict:
    """Fetch the slate's moneylines and the props of games starting soon (the shape of the NFL's refresh_odds)."""
    out = dict(games=0, fetched=0, skipped_for_credits=0, credits_before=None, credits_after=None)
    if mode == "none":
        return out
    keys = KeyRing("nhl", credit_floor, log)
    if not keys:
        log("No ODDS_API_KEY_NHL set; skipping NHL odds")
        return out
    slate = espn.slate(now)
    with SessionLocal() as s:
        plan = sync_plan(s, slate, mode, now)
        out["games"] = len(plan["games"])
        if credit_floor is not None:
            keys.check()
            out["credits_before"] = out["credits_after"] = keys.total()
        ids = _match_events(nhl_odds.list_events(keys.key), slate)   # free
        frames = []
        stamp = time.time()
        if keys.afford(1):
            by_event, left = nhl_odds.fetch_moneylines(keys.key)
            if left is not None:
                keys.spent(left)
                out["credits_after"] = keys.total()
            got = {gid: by_event[eid] for gid, eid in ids.items() if eid in by_event and not by_event[eid].empty}
            frames += [nfl_odds.pair_with_links(df).assign(game_id=gid) for gid, df in got.items()]
            log(f"  moneylines for {len(got)} of {len(slate)} games")
        else:
            out["skipped_for_credits"] += 1
            log("  skipped moneylines: under the credit floor")
        todo = plan["games"]
        log(f"Fetching props for {len(todo)} games (about {sum(g['credits'] for g in todo)} credits)...")
        for i, g in enumerate(todo, 1):
            if progress:
                progress(i - 1, len(todo))
            eid = ids.get(g["game_id"])
            if not eid:
                log(f"  no sportsbook event yet for {g['label']}")
                continue
            if not keys.afford(g["credits"]):
                out["skipped_for_credits"] += 1
                log(f"  skipped {g['label']}: {g['credits']} credits would leave {keys.remaining - g['credits']}, under the floor of {credit_floor}")
                continue
            try:
                long, left = nhl_odds.fetch_props(keys.key, eid, g["need"], g["need_alt"])
            except requests.RequestException as e:
                out["failed"] = out.get("failed", 0) + 1
                log(f"  {g['label']}: failed after retries ({e}); the next sync tries again")
                continue
            out["fetched"] += 1
            if left is not None:
                keys.spent(left)
                out["credits_after"] = keys.total()
            paired = nfl_odds.pair_with_links(long)
            is_alt = paired.alt.astype(bool)
            frames.append(paired[~is_alt].assign(game_id=g["game_id"]))
            if is_alt.any():
                _store_alts(s, paired[is_alt].assign(game_id=g["game_id"]))
            log(f"  {g['label']}: {int((~is_alt).sum())} main and {int(is_alt.sum())} alternate quotes (credits left: {left})")
        if progress:
            progress(len(todo), len(todo))
        df = pd.concat([f for f in frames if not f.empty], ignore_index=True) if any(not f.empty for f in frames) else pd.DataFrame()
        if not df.empty:
            df["fetched_at"] = stamp
            store_lines(df.drop(columns="alt", errors="ignore"), s, table=NhlOddsLine)
        log(f"Stored {len(df)} NHL quotes")
    if keys.rotate:
        out["rotate"] = keys.rotate
    return out


def _store_alts(session, alts: pd.DataFrame) -> None:
    """Replace a game's alternate lines market by market (only the markets just fetched), and archive them."""
    now = datetime.utcnow()
    for (gid, market), _ in alts.groupby(["game_id", "market"]):
        session.query(NhlAltLine).filter(NhlAltLine.game_id == gid, NhlAltLine.market == market).delete()
    session.add_all(NhlAltLine(fetched_at=now, game_id=r.game_id, player=r.player, market=r.market, line=float(r.line),
                               over_odds=None if pd.isna(r.over_odds) else float(r.over_odds),
                               under_odds=None if pd.isna(r.under_odds) else float(r.under_odds), book=r.book,
                               over_link=_s(r.over_link), under_link=_s(r.under_link), event_link=_s(r.event_link))
                    for r in alts.itertuples())
    archive_quotes(alts, session, now, alt=True)
    session.commit()
