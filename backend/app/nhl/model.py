"""NHL skater projections: goals, assists and shots on goal = projected time on ice x per-minute rate x opponent factor.

- Time on ice: recency-weighted average of the skater's recent games (half-life TOI_HL games), so a promotion to the
  top line or the power play shows quickly.
- Rate: per-minute production with a longer half-life (RATE_HL games), shrunk toward the position group's average
  (forwards, defensemen) by PSEUDO_MIN minutes of league-average play: goals are rare, so a hot week can't run away.
- Last season counts PRIOR_SEASON as much as this one.
- Opponent: how much each team allows against each opposing skater's usual per-minute rate, shrunk to 1.

Markets: shots on goal ("sog"), assists ("hast"), points ("hpts" = goals + assists, the sum of the parts' projections)
and anytime goalscorer ("ags", yes/no: mu is the chance of 1+ goals). Counts are priced as negative binomials (Poisson
when the backtest finds no extra spread) whose size is fit on the walk-forward backtest's own misses, and the anytime
chance comes from the goals projection through the same curve, then a logistic correction fit on the backtest.

Team win chances: the NBA's ridge regression of margins on team ratings (nba/model.ratings), in goals. A hockey
moneyline includes overtime and the shootout, and every final has a winner, so the final margin's sign is the result.
"""
from datetime import date, timedelta

import numpy as np
import pandas as pd
from scipy.optimize import minimize, minimize_scalar
from scipy.stats import nbinom

from ..engine import dvp as dvp_mod
from ..nba import model as nba_model
from . import espn

BASE = ("g", "a", "sog")                  # per-minute rates the model keeps
STAT_KINDS = ("sog", "hast", "hpts")      # the over/under markets
SOURCE = {"sog": ("sog",), "hast": ("a",), "hpts": ("g", "a")}   # each market's parts
YES_NO = ("ags",)
ALL_KINDS = STAT_KINDS + YES_NO
GROUPS = ("F", "D")
TOI_HL = 8.0            # games
RATE_HL = 40.0          # games
PRIOR_SEASON = 0.6
PSEUDO_MIN = {"g": 400.0, "a": 300.0, "sog": 150.0}   # minutes of position-average play mixed into each rate (~20, 15, 8 games)
MIN_GAMES = 5
MIN_TOI = 8.0           # projected minutes below this aren't a prop market (a fourth-liner's spare shifts)
OPP_HL_DAYS = 45.0
OPP_PRIOR = {"g": 30.0, "a": 50.0, "sog": 300.0}   # pseudo-totals pulling each team's factor toward 1 (about 10 games)
OPP_CLIP = (0.85, 1.15)
NAIVE_N = 10
NB_BOUNDS = (1.0, 500.0)   # negative binomial size: at the top it's Poisson in all but name, and left as Poisson

# team ratings, in goals. Hockey results are close to coin flips: on the 2025-26 and 2026-27 walk-forward the ratings'
# Brier score was 0.2453 against 0.2496 for always the home team's rate, best with a heavy ridge (8; 0.08 to 2 scored
# 0.2454-0.2455), and the curve's spread came out at 3.4 goals. The market carries most of the moneyline's weight.
ML_HL_DAYS = 60.0
ML_RIDGE = 8.0
ML_MIN_MARKET_WEIGHT = 0.8
SIGMA_GRID = np.arange(1.0, 8.01, 0.05)


def actual(r, kind: str) -> float:
    """A game log row's value for any market: anytime goalscorer 1 or 0."""
    if kind == "ags":
        return float(r.g >= 1)
    return float(sum(getattr(r, k) for k in SOURCE[kind]))


def _weights(g: pd.DataFrame, season: int, hl: float) -> np.ndarray:
    ago = np.arange(len(g))[::-1]
    return 0.5 ** (ago / hl) * np.where(g.season.to_numpy() < season, PRIOR_SEASON, 1.0)


def priors(hist: pd.DataFrame, pos_group: dict) -> dict:
    """Position group -> per-minute rate of goals, assists and shots (minute-weighted)."""
    h = hist[hist.toi > 0]
    grp = h.player_id.map(pos_group).fillna("F")
    out = {}
    for g in GROUPS:
        sel = h[grp == g]
        tot = sel.toi.sum()
        out[g] = {k: float(sel[k].sum() / tot) if tot else float(h[k].sum() / max(h.toi.sum(), 1)) for k in BASE}
    return out


def _recency(h: pd.DataFrame, at: date) -> np.ndarray:
    days = (pd.Timestamp(at) - pd.to_datetime(h.date)).dt.days.to_numpy()
    return 0.5 ** (days / OPP_HL_DAYS) * np.where(h.season.to_numpy() < espn.season_for(at), 0.5, 1.0)


def opp_factors(hist: pd.DataFrame, at: date) -> dict:
    """stat -> {team: factor}: what a team allows against each opposing skater's usual per-minute rate."""
    h = hist[hist.toi > 0]
    if h.empty:
        return {k: {} for k in BASE}
    w = _recency(h, at)
    out = {}
    for k in BASE:
        rate = h.groupby("player_id")[k].sum() / h.groupby("player_id").toi.sum()
        exp = h.player_id.map(rate).to_numpy() * h.toi.to_numpy()
        s = pd.DataFrame({"opp": h.opp.to_numpy(), "act": h[k].to_numpy() * w, "exp": exp * w}).groupby("opp")[["act", "exp"]].sum()
        f = (s.act + OPP_PRIOR[k]) / (s.exp + OPP_PRIOR[k])
        out[k] = {t: float(np.clip(v, *OPP_CLIP)) for t, v in f.items()}
    return out


DVP_K_ROWS = 40.0   # skater-games of par mixed into each team's factor against a position group (engine/dvp.py)


def dvp(hist: pd.DataFrame, at: date, pos_group: dict) -> dict:
    """kind -> {(defense, F/D): (factor, rank, teams)}: the matchup grades, context for the board and Soft spots."""
    h = hist[hist.toi > 0]
    if h.empty:
        return {}
    frame = pd.DataFrame({"opp": h.opp.to_numpy(), "grp": h.player_id.map(pos_group).fillna("F").to_numpy(), "w": _recency(h, at)})
    mins = h.groupby("player_id").toi.sum()
    kinds = STAT_KINDS + YES_NO
    for k in kinds:
        cols = list(SOURCE.get(k, ("g",)))
        val = h[cols].sum(axis=1)
        rate = val.groupby(h.player_id).sum() / mins
        frame[f"act_{k}"] = val.to_numpy()
        frame[f"exp_{k}"] = h.player_id.map(rate).to_numpy() * h.toi.to_numpy()
    return dvp_mod.ranks(dvp_mod.factors(frame, kinds, DVP_K_ROWS))


def player_state(g: pd.DataFrame, season: int, prior: dict) -> dict:
    """Projected time on ice and shrunk per-minute rates from one skater's games (oldest first, toi > 0)."""
    wm, wr = _weights(g, season, TOI_HL), _weights(g, season, RATE_HL)
    toi = g.toi.to_numpy()
    out = dict(toi=float((wm * toi).sum() / wm.sum()), n=len(g))
    for k in BASE:
        out[k] = float(((wr * g[k].to_numpy()).sum() + PSEUDO_MIN[k] * prior[k]) / ((wr * toi).sum() + PSEUDO_MIN[k]))
    for k, parts in SOURCE.items():
        v = g[list(parts)].sum(axis=1)
        out["naive_" + k] = float(v.tail(NAIVE_N).mean())
        out["last5_" + k] = [float(x) for x in v.tail(5)]
    hit = (g.g >= 1).astype(float)
    out["naive_ags"] = float(hit.tail(NAIVE_N).mean())
    out["last5_ags"] = [float(x) for x in hit.tail(5)]
    return out


def states(hist: pd.DataFrame, pos_group: dict, season: int, prior: dict) -> dict:
    """player_id -> player_state, for every skater with at least MIN_GAMES games in hist."""
    out = {}
    for pid, g in hist[hist.toi > 0].groupby("player_id", sort=False):
        if len(g) >= MIN_GAMES:
            out[pid] = player_state(g, season, prior[pos_group.get(pid, "F")])
    return out


def project_base(st: dict, opp: dict, team_opp: str) -> dict:
    """stat (g, a, sog) -> expected count against this opponent."""
    return {k: st["toi"] * st[k] * opp[k].get(team_opp, 1.0) for k in BASE}


def market_mus(base: dict) -> dict:
    """Each over/under market's projection from the parts' (points = goals + assists)."""
    return {k: sum(base[p] for p in parts) for k, parts in SOURCE.items()}


def walk_forward(logs: pd.DataFrame, pos_group: dict, start: date, end: date, step_days: int = 7) -> pd.DataFrame:
    """Every skater-game from start to end projected with only the games before its week. Columns as the NBA's
    walk-forward (kind, mu, actual, naive5, ...) for the over/under markets and goals ("g", for the anytime chance);
    pos is the F/D group and t the date's ordinal, for the same-game correlations."""
    logs = logs[logs.toi > 0]
    rows = []
    d = start
    while d <= end:
        nxt = d + timedelta(days=step_days)
        ds, dn = d.isoformat(), nxt.isoformat()
        hist, todo = logs[logs.date < ds], logs[(logs.date >= ds) & (logs.date < dn)]
        if len(todo) and len(hist):
            st = states(hist[hist.player_id.isin(set(todo.player_id))], pos_group, espn.season_for(d), priors(hist, pos_group))
            opp = opp_factors(hist, d)
            for r in todo.itertuples():
                s = st.get(r.player_id)
                if not s or s["toi"] < MIN_TOI:
                    continue
                base = project_base(s, opp, r.opp)
                ctx = (r.team, r.opp, pos_group.get(r.player_id, "F"), date.fromisoformat(r.date[:10]).toordinal())
                for k, mu in market_mus(base).items():
                    rows.append((r.date, r.player_id, k, mu, actual(r, k), s["naive_" + k], s["toi"], r.toi, *ctx))
                rows.append((r.date, r.player_id, "g", base["g"], float(r.g), np.nan, s["toi"], r.toi, *ctx))
                rows.append((r.date, r.player_id, "ags", np.nan, actual(r, "ags"), s["naive_ags"], s["toi"], r.toi, *ctx))
        d = nxt
    return pd.DataFrame(rows, columns=["date", "player_id", "kind", "mu", "actual", "naive5", "min_proj", "min_actual",
                                       "team", "opp", "pos", "t"])


def fit_size(mu: np.ndarray, y: np.ndarray) -> float:
    """Negative binomial size r that maximizes the likelihood of the counts y at means mu; None when the spread is
    Poisson's (r at the top of NB_BOUNDS)."""
    ok = np.isfinite(mu) & np.isfinite(y)
    mu, y = np.maximum(mu[ok], 1e-6), y[ok]
    if len(y) < 200:
        return None

    def nll(log_r):
        r = np.exp(log_r)
        return -float(np.mean(nbinom.logpmf(y, r, r / (r + mu))))
    res = minimize_scalar(nll, bounds=tuple(np.log(NB_BOUNDS)), method="bounded")
    r = float(np.exp(res.x))
    return None if r >= NB_BOUNDS[1] * 0.95 else r


def table(r) -> dict:
    """A count market's pricing table (engine.model.prob_over_under_dist)."""
    return {"poisson": True, "nb": r} if r else {"poisson": True}


def p_goal(mu_g, dist: dict) -> np.ndarray:
    """P(1+ goals) at each goals projection, through the goals table."""
    mu = np.maximum(np.asarray(mu_g, float), 1e-6)
    r = dist.get("nb")
    return 1 - (np.power(r / (r + mu), r) if r else np.exp(-mu))


def _logit(p):
    p = np.clip(p, 1e-6, 1 - 1e-6)
    return np.log(p / (1 - p))


def goal_chance(mu_g: float, dists: dict) -> float:
    """The anytime goalscorer chance from a goals projection: the goals curve, then the fitted logistic correction."""
    c = dists.get("_ags", {"a": 0.0, "b": 1.0})
    p = p_goal([mu_g], dists.get("g", {"poisson": True}))[0]
    return float(np.clip(1 / (1 + np.exp(-(c["a"] + c["b"] * _logit(p)))), 0.005, 0.9))


def calibrate(bt: pd.DataFrame) -> tuple[dict, dict]:
    """(backtest summary per market, pricing tables per market) from a walk-forward frame. The tables also carry "g"
    (the goals curve) and "_ags" (the anytime chance's logistic correction)."""
    dists = {k: {"poisson": True} for k in STAT_KINDS + ("g",)}
    summary = {}
    if bt.empty:
        return summary, dists
    for k in STAT_KINDS + ("g",):
        b = bt[bt.kind == k]
        dists[k] = table(fit_size(b.mu.to_numpy(float), b.actual.to_numpy(float)))
        if k in STAT_KINDS and len(b):
            # root mean squared error, not the NBA's mean absolute: with most games at 0 or 1 points, the absolute
            # error rewards projecting the median (0) over the average, and a last-10 average of mostly zeros "wins"
            summary[k] = dict(n=int(len(b)), mae_model=float(np.sqrt(((b.actual - b.mu) ** 2).mean())),
                              mae_naive=float(np.sqrt(((b.actual - b.naive5) ** 2).mean())), bias=float((b.actual - b.mu).mean()),
                              metric="rmse")
    g = bt[bt.kind == "g"].set_index(["date", "player_id"]).mu
    y = bt[bt.kind == "ags"].set_index(["date", "player_id"])
    y = y[y.index.isin(g.index)]
    if len(y) >= 200:
        x = _logit(p_goal(g.reindex(y.index).to_numpy(), dists["g"]))
        hit, naive = y.actual.to_numpy(float), y.naive5.to_numpy(float)
        nll = lambda ab: float(np.mean(np.logaddexp(0, ab[0] + ab[1] * x) - hit * (ab[0] + ab[1] * x)))  # noqa: E731
        a, b = minimize(nll, [0.0, 1.0]).x
        dists["_ags"] = dict(a=float(a), b=float(b))
        p = 1 / (1 + np.exp(-(a + b * x)))
        cal = pd.DataFrame({"p": p, "y": hit}).assign(bin=lambda d: pd.qcut(d.p.rank(method="first"), 5, labels=False)) \
            .groupby("bin").agg(p=("p", "mean"), y=("y", "mean"), n=("y", "size"))
        summary["ags"] = dict(n=int(len(hit)), mae_model=float(np.mean((p - hit) ** 2)),
                              mae_naive=float(np.mean((naive - hit) ** 2)), bias=float(np.mean(hit - p)), metric="brier",
                              calibration=[dict(predicted=float(r.p), actual=float(r.y), n=int(r.n)) for r in cal.itertuples()])
    return summary, dists


def with_chances(bt: pd.DataFrame, dists: dict) -> pd.DataFrame:
    """The walk-forward frame with each anytime row's mu filled in from its goals projection (for the correlations),
    and the goals rows dropped (no market of their own)."""
    g = bt[bt.kind == "g"].set_index(["date", "player_id"]).mu
    out = bt[bt.kind != "g"].copy()
    sel = out.kind == "ags"
    idx = pd.MultiIndex.from_frame(out.loc[sel, ["date", "player_id"]])
    mu_g = g.reindex(idx).to_numpy()
    out.loc[sel, "mu"] = [goal_chance(m, dists) if np.isfinite(m) else np.nan for m in mu_g]
    return out.dropna(subset=["mu"])


# ---------- team ratings and win probability (nba/model, in goals) ----------
def ml_walk_forward(games: pd.DataFrame, start: date, end: date) -> pd.DataFrame:
    return nba_model.ml_walk_forward(games, start, end, ridge=ML_RIDGE)


def ml_project(games: pd.DataFrame, slate: list[dict], sigma: float, at: date) -> dict:
    return nba_model.ml_project(games, slate, sigma, at, ridge=ML_RIDGE)
