"""First-quarter projections: rushing, receiving and passing yards, and receptions, in the first quarter only.

No book lines are fetched for them (period markets cost Odds API credits per market), so they're shown for reference
and never priced. Each one comes from the player's full-game projection:

    q1 = full-game projection x share(market, position) x (1 + per-point slope on the team's spread)

fitted on the walk-forward backtest, whose full-game projections are matched to each player's real first quarter
(play-by-play, data.load_q1). On 2025 week 6 to 2026 week 14, fitted on 2025 and checked on 2026:
  * shares: about 22% of yards (a quarter of the game, a little less than its share of plays); running backs' carries
    lean early (29%), backs' targets late (18%)
  * the spread moves the share: a 7-point favorite's passing game does about 26% of its work in the first quarter, a
    7-point underdog's about 19% (it throws late to catch up). The slope cut held-out error in every market
  * a player's own past first-quarter share added only noise, shrunk or not: two seasons of a receiver's first
    quarters say almost nothing about the next (season-to-season correlation 0.09)
  * spread of outcomes: the error tables (model.fit_dist) for yards, within 2 to 4 points of the real chance at
    typical lines; receptions as a Poisson count (variance / mean 1.02), which beat the table at 0.5, 1.5 and 2.5.
    With a fifth of a game's yards in each table, its bins are thin (about 130 quarterbacks each) and their spreads
    bounced (30, 31, 30, 38 yards for projections of 46 to 60): smooth_dist puts a straight line through them
"""
import numpy as np
import pandas as pd

from . import model

KINDS = {"rush": "q1_rush", "rec": "q1_rec", "pass": "q1_pass", "recs": "q1_recs"}   # full-game kind -> data.load_q1 column
MIN_POS_ROWS = 150          # a position with fewer backtest rows in a market uses the market's pooled share
MIN_ROWS = 50               # a market with fewer backtest rows gets no first-quarter projections
SHARE_CLIP = (0.05, 0.6)    # a share past these would be a fit gone wrong (or a spread far out of the backtest's range)
LAST_N = 5


def backtest_rows(bt: pd.DataFrame, q1: pd.DataFrame, spread_map: dict) -> pd.DataFrame:
    """The backtest's full-game rows for the first-quarter markets, with the player's real first quarter (q1: 0 when
    he played but did nothing in it) and his team's spread (sp, favorite positive). Only seasons with play-by-play."""
    b = bt[bt.kind.isin(KINDS)].copy()
    b["season"], b["week"] = b.t // 100, b.t % 100
    b = b[b.season.isin(set(q1.season))]
    b = b.merge(q1, on=["player_id", "season", "week"], how="left")
    col = b.kind.map(KINDS)
    b["q1"] = [r[c] if pd.notna(r[c]) else 0.0 for c, r in zip(col, b[list(KINDS.values())].to_dict("records"))]
    b["sp"] = [spread_map.get((t // 100, t % 100, tm), 0.0) for t, tm in zip(b.t, b.team)]
    return b.drop(columns=list(KINDS.values()))


def _fit_kind(g: pd.DataFrame) -> dict:
    """Least squares of the first quarter on mu x (share by position) and mu x spread: {"pos": {pos: share}, "all": share,
    "per_pt": slope}. Positions under MIN_POS_ROWS share the pooled fit."""
    big = [p for p, n in g.pos.value_counts().items() if n >= MIN_POS_ROWS]
    grp = g.pos.where(g.pos.isin(big), "_other")
    groups = sorted(grp.unique())
    x = np.column_stack([g.mu * (grp == p) for p in groups] + [g.mu * g.sp])
    coef, *_ = np.linalg.lstsq(x, g.q1.to_numpy(float), rcond=None)
    pooled, *_ = np.linalg.lstsq(np.column_stack([g.mu, g.mu * g.sp]), g.q1.to_numpy(float), rcond=None)
    pos = {p: float(c) for p, c in zip(groups, coef[:-1]) if p != "_other"}
    return {"pos": pos, "all": float(pooled[0]), "per_pt": float(coef[-1])}


def share(f: dict, pos: str, spread: float) -> float:
    """The share of a full-game projection expected in the first quarter, from one market's fit."""
    return float(np.clip(f["pos"].get(pos, f["all"]) + f["per_pt"] * spread, *SHARE_CLIP))


def project(mu, kind: str, pos: str, spread: float, fits: dict):
    """A first-quarter projection from a full-game one, or None when the market has no fit."""
    f = (fits or {}).get(kind)
    return None if f is None else float(mu) * share(f, pos, float(spread))


def smooth_dist(g: pd.DataFrame, table: dict) -> dict:
    """A fit_dist table with its spread by projection size replaced by a least-squares line through the bins (kept
    positive), and the standardized errors' quantiles recomputed against that line, so the chances stay calibrated."""
    mus, sds = np.asarray(table["mu"]), np.asarray(table["sd"])
    slope, icept = np.polyfit(mus, sds, 1) if len(mus) > 1 else (0.0, float(sds[0]))
    sd = np.maximum(icept + slope * mus, 0.25 * sds.mean())
    z = (g.actual - g.mu) / np.interp(g.mu, mus, sd)
    return dict(mu=[float(x) for x in mus], sd=[float(x) for x in sd], z=[float(x) for x in np.quantile(z, model.Z_PROBS)])


def fit(rows: pd.DataFrame) -> dict:
    """From backtest_rows: per market the share fit ("fits"), the error tables keyed q1_<kind> ("dist"; receptions a
    Poisson count), and an in-sample summary per market (n, mae, bias, share)."""
    fits = {k: _fit_kind(g) for k, g in rows.groupby("kind") if len(g) >= MIN_ROWS}
    r = rows[rows.kind.isin(fits)].copy()
    r["q1mu"] = [project(m, k, p, s, fits) for m, k, p, s in zip(r.mu, r.kind, r.pos, r.sp)]
    yards = r[r.kind != "recs"]
    y = yards.assign(mu=yards.q1mu, actual=yards.q1)
    dist = {KINDS[k]: smooth_dist(y[y.kind == k], v) for k, v in model.fit_dist(y).items()}
    if "recs" in fits:
        dist[KINDS["recs"]] = {"poisson": True}
    summary = {k: dict(n=len(g), mae=float((g.q1 - g.q1mu).abs().mean()), bias=float((g.q1 - g.q1mu).mean()),
                       share=float(g.q1.sum() / g.mu.sum())) for k, g in r.groupby("kind")}
    return dict(fits=fits, dist=dist, summary=summary)


def sd(q1mu: float, kind: str, dist: dict) -> float:
    return model.sd_at(q1mu, dist[KINDS[kind]])


def last_n(stats: pd.DataFrame, q1: pd.DataFrame, n: int = LAST_N) -> dict:
    """(player_id, kind) -> his first quarters in his last n games played (0 for a game he played without a touch in it),
    oldest first. Only games with play-by-play count."""
    st = stats[stats.season.isin(set(q1.season))][["player_id", "season", "week", "t"]]
    m = st.merge(q1, on=["player_id", "season", "week"], how="left").fillna({c: 0.0 for c in KINDS.values()})
    m = m.sort_values("t").groupby("player_id").tail(n)
    out = {}
    for pid, g in m.groupby("player_id"):
        for kind, col in KINDS.items():
            out[(pid, kind)] = [float(x) for x in g[col]]
    return out


def describe(q: dict) -> str:
    """e.g. 'rush 27% (+0.10%/pt), rec 22% (+0.34%/pt), ...': each market's pooled share and spread slope."""
    return ", ".join(f"{k} {f['all']:.0%} ({f['per_pt'] * 100:+.2f}%/pt)" for k, f in q.get("fits", {}).items())
