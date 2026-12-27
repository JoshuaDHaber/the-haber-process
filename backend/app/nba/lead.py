"""Lead chances: the chance an NBA team leads by `threshold` points or more at any point in a game.

FanDuel's early-win tokens pay a moneyline as a winner once the team goes up by a set number of points (10 in the NBA),
so the token's bet cashes if the team goes up by that much OR wins. This module prices both chances.

History: each game in the blowout history (blowout.HISTORY_CSV) gets both teams' largest lead from ESPN's core API (the
competitors list, then each competitor's statistics: three small requests a game). They are stored in the same CSV as
home_lead and away_lead, and later runs fetch them only for the games that don't have them yet.

Model: the home margin moves through the game like a Brownian motion, and a team "goes up N" when that path reaches
N - c (c makes up for the score moving in 2s and 3s: a jump overshoots the line a continuous path would just touch).
- Its spread over the game is one number, exp(a), times the blowout model's recent rescale. Tying it to the blowout
  scale (which grows with |spread|, since big spreads miss their final margin by more) made big underdogs go up 10 far
  more often than they do (31% against 23% for 10-point dogs).
- It drifts to the market's spread (plus the blowout fit's bias) times m + q |spread| / 10: lopsided games tilt harder
  than their spread says (about x1.1 at 10 points, x1.25 at 15), likely because garbage time shrinks final margins.
- Going up N and still losing (the games the token saves) is the chance of going up N times the chance of losing from
  there, a logistic curve in the team's own spread and N: a 14-point dog that goes up 10 still loses over half the time,
  a 10-point favorite about one time in ten. (A reflected-path formula with its own settings stayed flat at 17% for
  every big underdog, against 11-15% past 10 points, which put their cash chances and token EVs too high.)
a, m, q and c are fitted by maximum likelihood on both teams' largest leads, then the losing-from-there curve on the
team-games that went up. Walk-forward (main()) prints both chances by spread band: check the cash one too, since it's
what the token's EV comes from.
"""
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

import numpy as np
import pandas as pd
import requests
from scipy.optimize import minimize
from scipy.special import expit
from scipy.stats import norm

from ..engine.odds import american_to_dec
from . import blowout, espn

THRESHOLD = 10            # FanDuel's NBA early win: up by 10
LEADS_FIRST_SEASON = 2019
MAX_LEAD = 60             # largest leads above this are lumped together in the fit
TOPUP_LIMIT = 1500        # games whose leads one run fetches at most (a missing CSV fills over a few runs)


# ---------- history ----------
def _leads(event_id: str) -> tuple[Optional[float], Optional[float]]:
    """(home team's largest lead, away team's) in one finished game, from ESPN's core API (None, None if missing)."""
    base = f"{blowout.CORE}/events/{event_id}/competitions/{event_id}/competitors"
    try:
        out = {}
        for c in blowout._get(base).get("items", []):
            js = blowout._get(f"{base}/{c['id']}/statistics")
            stats = {s["name"]: s.get("value") for cat in js.get("splits", {}).get("categories", []) for s in cat.get("stats", [])}
            out[c.get("homeAway")] = stats.get("largestLead")
        home, away = out.get("home"), out.get("away")
        return (float(home), float(away)) if home is not None and away is not None else (None, None)
    except (requests.RequestException, ValueError, KeyError):
        return None, None


def add_leads(df: pd.DataFrame, log=print, path: str = blowout.HISTORY_CSV, limit: int = TOPUP_LIMIT,
              workers: int = 12) -> pd.DataFrame:
    """Fill home_lead/away_lead for the games that lack them (newest first, at most `limit`), and save to path."""
    df = df.copy()
    for col in ("home_lead", "away_lead"):
        if col not in df:
            df[col] = np.nan
    todo = df[df.home_lead.isna() & (df.season >= LEADS_FIRST_SEASON)].sort_values("date", ascending=False).head(limit)
    if todo.empty:
        return df
    log(f"  largest leads for {len(todo)} games...")
    with ThreadPoolExecutor(workers) as ex:
        leads = list(ex.map(_leads, todo.event_id))
    # a game ESPN has no stats for yet comes back (None, None): NaN, so it's asked again next run (pandas 3 won't take None)
    df.loc[todo.index, "home_lead"] = np.array([h for h, _ in leads], dtype=float)
    df.loc[todo.index, "away_lead"] = np.array([a for _, a in leads], dtype=float)
    df.to_csv(path, index=False)
    log(f"  {int(df.home_lead.notna().sum())} games with largest leads")
    return df


# ---------- model ----------
LOSE_LEADS = (5, 8, 10, 12, 15)   # leads the losing-from-there curve is fitted on (the board's choices)
# the curve's settings on the 10,000 NBA games of 2018-19 to 2025-26, for runs stored before they were kept
LOSE_DEFAULT = dict(l0=0.20, ls=-1.12, lt=-1.29)


def _log_reflect(a, mu, sd):
    """log(exp(2 a mu / sd^2) * Phi((-a - mu) / sd)): the reflected path's term, kept finite for big spreads."""
    return 2 * a * mu / sd ** 2 + norm.logcdf((-a - mu) / sd)


def p_lead(threshold, mu, sd, c: float) -> np.ndarray:
    """P(the home margin reaches +threshold at some point): the first-passage chance of a Brownian path drifting to mu
    with spread sd over the game, at the line threshold - c (the overshoot allowance). Use -mu for the away team."""
    a = np.maximum(np.asarray(threshold, float) - c, 1e-6)
    mu, sd = np.asarray(mu, float), np.asarray(sd, float)
    return np.clip(norm.cdf((mu - a) / sd) + np.exp(_log_reflect(a, mu, sd)), 0, 1)


def p_lose_from(fit_: dict, threshold, spread) -> np.ndarray:
    """P(a team that went up by threshold still loses), from its own spread (+ favored): expit(l0 + ls spread / 10 +
    lt threshold / 10)."""
    return expit(fit_["l0"] + fit_["ls"] * np.asarray(spread, float) / 10 + fit_["lt"] * np.asarray(threshold, float) / 10)


def path(fit_: dict, spread_line, bias: float, mult) -> tuple[np.ndarray, np.ndarray]:
    """Each game's drift (the home margin's) and path spread: (spread + bias) * (m + q |spread| / 10) and exp(a) * mult."""
    s = np.asarray(spread_line, float)
    return (s + bias) * (fit_["m"] + fit_["q"] * np.abs(s) / 10), np.exp(fit_["a"]) * np.asarray(mult, float) * np.ones_like(s)


def chances(fit_: dict, threshold, drift, sd, spread) -> tuple[np.ndarray, np.ndarray]:
    """(P(up by threshold), P(up by threshold and still lose)) for a side whose margin drifts to `drift` (path()) and
    whose own market spread is `spread` (+ favored)."""
    up = p_lead(threshold, drift, sd, fit_["c"])
    return up, up * p_lose_from(fit_, threshold, spread)


def _lead_nll(th, s, bias, mult, home_lead, away_lead) -> float:
    drift, sd = path(dict(a=th[0], m=th[1], q=th[2]), s, bias, mult)
    total = 0.0
    for d, lead in ((drift, home_lead), (-drift, away_lead)):
        n = np.minimum(lead, MAX_LEAD)
        hi = np.where(n >= MAX_LEAD, 0.0, p_lead(n + 1, d, sd, th[3]))
        lo = np.where(n <= 0, 1.0, p_lead(n, d, sd, th[3]))
        total -= np.log(np.clip(lo - hi, 1e-9, 1)).sum()
    return total / len(s)


def _fit_lose(spread, lead, lost) -> dict:
    """The losing-from-there curve (l0, ls, lt) by logistic regression, on the team-games that went up by each of
    LOSE_LEADS. spread, lead and lost are per team-game, each from that team's side."""
    ups = [lead >= t for t in LOSE_LEADS]
    X = np.vstack([np.column_stack([np.ones(u.sum()), spread[u] / 10, np.full(u.sum(), t / 10)]) for t, u in zip(LOSE_LEADS, ups)])
    y = np.concatenate([lost[u] for u in ups]).astype(float)
    w = minimize(lambda w: (np.logaddexp(0, X @ w) - y * (X @ w)).mean(), np.zeros(3), jac=lambda w: X.T @ (expit(X @ w) - y) / len(y),
                 method="L-BFGS-B", bounds=[(-10, 10)] * 3).x
    return dict(l0=float(w[0]), ls=float(w[1]), lt=float(w[2]))


def fit(df: pd.DataFrame, params: dict, mult) -> dict:
    """The lead path (a, m, q, c) by maximum likelihood on both teams' largest leads, then the losing-from-there curve
    (l0, ls, lt) on the team-games that went up. df: games with a spread and leads; params: the blowout fit; mult: each game's
    recent rescale."""
    s, bias = df.spread_line.to_numpy(float), params["bias"]
    home_lead, away_lead = df.home_lead.to_numpy(float), df.away_lead.to_numpy(float)
    th = minimize(_lead_nll, np.array([np.log(14.0), 1.0, 0.0, 1.0]), args=(s, bias, mult, home_lead, away_lead),
                  method="L-BFGS-B", bounds=[(np.log(5), np.log(30)), (0.5, 2), (-1, 1), (-3, 5)]).x
    home_lost = df.margin.to_numpy() < 0
    lose = _fit_lose(np.r_[s, -s], np.r_[home_lead, away_lead], np.r_[home_lost, ~home_lost])
    return dict(a=float(th[0]), m=float(th[1]), q=float(th[2]), c=float(th[3]), **lose, n=int(len(df)))


def _usable(df: pd.DataFrame) -> pd.DataFrame:
    return df.dropna(subset=["spread_line"]).sort_values(["date", "event_id"]).reset_index(drop=True)


def walk_forward(df: pd.DataFrame, first_test: int, thresholds=(5, THRESHOLD, 15, 20)) -> pd.DataFrame:
    """Each season from first_test on, predicted from fits (blowout and lead) on the seasons before it. One row per
    team-game: season, spread (the team's), lead, won, and per threshold p_lead<t> and p_cash<t> (up by t or wins; the
    win chance here is the blowout model's, from the spread)."""
    df = _usable(df)
    out = []
    for season in sorted(s for s in df.season.unique() if s >= first_test):
        params = blowout.fit(df[df.season < season])
        mult = blowout.rolling_mult(params, df)
        tr = df[(df.season < season) & df.home_lead.notna()]
        lf = fit(tr, params, mult.loc[tr.index].to_numpy())
        te = df[(df.season == season) & df.home_lead.notna()]
        drift, sd = path(lf, te.spread_line, params["bias"], mult.loc[te.index])
        p_home_win = blowout.probs(params, te.spread_line, 0.5, mult.loc[te.index].to_numpy()).p_home.to_numpy()
        s = te.spread_line.to_numpy()
        for d, spread, lead, won, p_win in ((drift, s, te.home_lead, te.margin > 0, p_home_win),
                                            (-drift, -s, te.away_lead, te.margin < 0, 1 - p_home_win)):
            o = pd.DataFrame({"season": season, "spread": spread, "lead": lead.to_numpy(), "won": won.to_numpy()})
            for t in thresholds:
                up, lost = chances(lf, t, d, sd, spread)
                o[f"p_lead{t}"] = up
                o[f"p_cash{t}"] = np.clip(p_win + lost, 0, 1)
            out.append(o)
    return pd.concat(out, ignore_index=True)


def summary(bt: pd.DataFrame, thresholds=(5, THRESHOLD, 15, 20)) -> dict:
    """Per threshold and outcome (lead: up by t; cash: up by t or won): team-games, predicted and actual rates, Brier
    score vs. the season-before base rate, and a five-bin calibration table."""
    out = {}
    for t in thresholds:
        for what in ("lead", "cash"):
            y = (bt.lead >= t).to_numpy(float)
            if what == "cash":
                y = np.maximum(y, bt.won.to_numpy(float))
            p = bt[f"p_{what}{t}"].to_numpy()
            rate = pd.Series(y).groupby(bt.season.to_numpy()).mean()
            base = bt.season.map(lambda s: rate.get(s - 1, y.mean())).to_numpy()
            brier, brier0 = float(np.mean((p - y) ** 2)), float(np.mean((base - y) ** 2))
            cal = pd.DataFrame({"p": p, "y": y, "bin": pd.qcut(p, 5, duplicates="drop")}).groupby("bin", observed=True) \
                .agg(p=("p", "mean"), y=("y", "mean"), n=("y", "size"))
            out[f"{what}{t}"] = dict(n=int(len(y)), pred=float(p.mean()), actual=float(y.mean()), brier=brier,
                                     brier_base=brier0, skill=float(1 - brier / brier0),
                                     calibration=[dict(p=float(r.p), y=float(r.y), n=int(r.n)) for r in cal.itertuples()])
    return out


# ---------- the slate ----------
FIT_KEYS = ("c", "l0", "ls", "lt")   # the fit's settings each game carries, to price any lead at request time
RECENT = 5                                 # the games the board shows one by one (led by the lead? trailed by it?)


def season_games(df: pd.DataFrame) -> dict:
    """Each team's games in df (date order), as [its largest lead, won, the opponent's largest lead, opponent, date, home]:
    what token() counts a season record, the opponent's trailed-by record and the last few games from."""
    rec: dict = {}
    for r in df.sort_values("date").itertuples():
        rec.setdefault(r.home, []).append([float(r.home_lead), bool(r.margin > 0), float(r.away_lead), r.away, str(r.date)[:10], True])
        rec.setdefault(r.away, []).append([float(r.away_lead), bool(r.margin < 0), float(r.home_lead), r.home, str(r.date)[:10], False])
    return rec


def _record(games: list, threshold: float) -> dict:
    """A team's season against the lead: games, up (went up by it), up_lost (of those, lost), trailed (fell behind by it),
    and its last RECENT games, oldest first. Runs stored before the opponent's lead was kept have [lead, won] only: those
    count no trailed games and no recent ones (the next sync fills them in)."""
    full = [g for g in games if len(g) >= 6]
    return dict(games=len(games), up=sum(g[0] >= threshold for g in games),
                up_lost=sum(g[0] >= threshold and not g[1] for g in games),
                trailed=sum(g[2] >= threshold for g in full) if len(full) == len(games) else None,
                recent=[dict(date=g[4], opp=g[3], home=g[5], lead=g[0], opp_lead=g[2], won=g[1]) for g in full[-RECENT:]])


def project(df: pd.DataFrame, slate: list[dict], blow_fit: dict, season: int) -> tuple[dict, dict]:
    """Each slate game's path from a lead fit on all of history, plus both teams' largest leads this season. Returns
    (game_id -> dict(mu, sd, spread, c, l0, ls, lt, games, season={team: season_games' list}), the fit); mu is the home
    margin's drift and spread the home side's market spread."""
    df = _usable(df)
    tr = df[df.home_lead.notna()]
    lf = fit(tr, blow_fit, blowout.rolling_mult(blow_fit, df).loc[tr.index].to_numpy())
    now = df[(df.season == season) & df.home_lead.notna()]
    rec = season_games(now)
    out = {}
    for g in slate:
        if g.get("spread_line") is None:
            continue
        drift, sd = path(lf, [float(g["spread_line"])], blow_fit["bias"], blow_fit.get("mult", 1.0))
        out[g["game_id"]] = dict(mu=float(drift[0]), sd=float(sd[0]), spread=float(g["spread_line"]), **{k: lf[k] for k in FIT_KEYS}, games=lf["n"],
                                 season={t: rec.get(t, []) for t in (g["home"], g["away"])})
    return out, lf


def token(priced: list[dict], teams: dict, threshold: float = THRESHOLD, lose_default: dict = LOSE_DEFAULT) -> list[dict]:
    """Add each side's early-win token to priced moneylines (engine/moneyline.price): the chance it goes up by threshold,
    the chance the token's bet cashes (its blended win chance plus going up and still losing), the EV at its best price,
    this season's record (games, games it went up by threshold, of those how many it lost), its last RECENT games (led
    by threshold? trailed by it?), and the opponent's season: games, and how many it trailed by threshold in (None when
    the run predates it). The opponent's trailed-by record lines up with going up 10 (45% against the teams that trail
    least, 71% against the ones that trail most), but the spread already prices that in: a walk-forward check on
    2021-22 to 2026-27 found the model within 1.4 points in every band and no gain from adding it, so it's shown only.
    lose_default: the league's losing-from-there curve, for runs stored before their own was kept."""
    for g in priced:
        run_game = teams.get(g["game_id"]) or {}
        game = run_game.get("lead")
        spread = game.get("spread", run_game.get("spread")) if game else None   # the game's own, on runs stored before the path kept it
        for s in g["sides"]:
            s["token"] = None
            if not game:
                continue
            side = 1 if s["home"] else -1
            up, lost = chances({**lose_default, **game}, threshold, side * game["mu"], game["sd"], side * spread)
            cash = min(1.0, s["prob"] + float(lost))
            ev = None if s.get("odds") is None else cash * float(american_to_dec(s["odds"])) - 1
            own = _record(game["season"].get(s["team"], []), threshold)
            opp = _record(game["season"].get(next((x["team"] for x in g["sides"] if x["team"] != s["team"]), ""), []), threshold)
            s["token"] = dict(threshold=threshold, p_lead=float(up), p_cash=cash, ev=ev, games=own["games"], up=own["up"],
                              up_lost=own["up_lost"], recent=own["recent"], opp_games=opp["games"], opp_trailed=opp["trailed"])
    return priced


def describe(lf: dict) -> str:
    """The fit in a line, for the sync log."""
    return (f"path spread {np.exp(lf['a']):.1f} pts, drift x{lf['m'] + lf['q'] * 0.5:.2f} at a 5-point spread and"
            f" x{lf['m'] + lf['q']:.2f} at 10, overshoot {lf['c']:.2f} pts; over {lf['n']:,} games")


def main():
    """python -m app.nba.lead: refresh history and leads, print the walk-forward backtest and the next slate's chances."""
    df = add_leads(blowout.history(), limit=100_000)
    bt = walk_forward(df, espn.season_for(espn.today_et()) - 5)
    s = summary(bt)
    print("\nWalk-forward backtest, per team-game (each season fitted on the ones before it):")
    print(f"{'outcome':>8} {'n':>7} {'pred':>7} {'actual':>7} {'Brier':>7} {'base':>7} {'skill':>7}")
    for k, v in s.items():
        print(f"{k:>8} {v['n']:>7,} {v['pred']:>7.1%} {v['actual']:>7.1%} {v['brier']:>7.4f} {v['brier_base']:>7.4f} {v['skill']:>7.1%}")
    for k in (f"lead{THRESHOLD}", f"cash{THRESHOLD}"):
        print(f"{k} calibration: " + "  ".join(f"{c['p']:.0%}->{c['y']:.0%}" for c in s[k]["calibration"]))
    band = pd.cut(bt.spread, [-30, -14, -10, -6, -3, 0, 3, 6, 10, 14, 30])
    by = bt.assign(up=bt.lead >= THRESHOLD, cash=(bt.lead >= THRESHOLD) | bt.won).groupby(band, observed=True)
    print(f"\nUp {THRESHOLD}, and the token cashing, by the team's spread:")
    for b, d in by:
        print(f"  {str(b):>11} {len(d):>6,}  up: pred {d[f'p_lead{THRESHOLD}'].mean():.1%} actual {d.up.mean():.1%}"
              f"  cash: pred {d[f'p_cash{THRESHOLD}'].mean():.1%} actual {d.cash.mean():.1%}")
    params = blowout.fit(df)
    params["mult"] = blowout.recent_scale(params, df)
    out, lf = project(df, espn.slate(), params, espn.season_for(espn.today_et()))
    print(f"\nFit: {describe(lf)}")
    for gid, p in out.items():
        h, a = gid.split("_")[-1], gid.split("_")[-2]
        up_h, _ = chances(p, THRESHOLD, p["mu"], p["sd"], p["spread"])
        up_a, _ = chances(p, THRESHOLD, -p["mu"], p["sd"], -p["spread"])
        print(f"  {a + ' @ ' + h:<12} up {THRESHOLD}: {a} {float(up_a):.0%}  {h} {float(up_h):.0%}")


if __name__ == "__main__":
    main()
