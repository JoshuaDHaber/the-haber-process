"""NFL first quarter: the play-by-play cut, the share fit (by position, with the spread) and the projections it gives."""
import numpy as np
import pandas as pd
import pytest

from app.engine import data, q1


def test_the_cut_counts_first_quarter_yards_and_catches_without_two_point_tries():
    p = pd.DataFrame([
        dict(season=2025, week=1, qtr=1, rush_attempt=1, rusher_player_id="rb", rushing_yards=12.0, pass_attempt=0),
        dict(season=2025, week=1, qtr=1, rush_attempt=1, rusher_player_id="rb", rushing_yards=3.0, pass_attempt=0, two_point_attempt=1),
        dict(season=2025, week=1, qtr=2, rush_attempt=1, rusher_player_id="rb", rushing_yards=40.0, pass_attempt=0),
        dict(season=2025, week=1, qtr=1, pass_attempt=1, passer_player_id="qb", receiver_player_id="wr", passing_yards=20.0,
             receiving_yards=20.0, complete_pass=1, rush_attempt=0),
        dict(season=2025, week=1, qtr=1, pass_attempt=1, passer_player_id="qb", receiver_player_id="wr", passing_yards=np.nan,
             receiving_yards=np.nan, complete_pass=0, rush_attempt=0),
    ])
    c = data._q1(p).set_index("player_id")
    assert c.loc["rb", "q1_rush"] == 12.0                                     # the 2-point try and the second quarter left out
    assert (c.loc["wr", "q1_rec"], c.loc["wr", "q1_recs"]) == (20.0, 1.0)    # the incompletion is a target, not a catch
    assert c.loc["qb", "q1_pass"] == 20.0 and c.loc["qb", "q1_rush"] == 0.0


def _rows(n=3000, seed=0):
    """Backtest rows whose first quarter is 0.25 of mu for WRs, 0.18 for RBs, plus 0.004 per point of spread."""
    rng = np.random.default_rng(seed)
    pos = rng.choice(["WR", "RB"], n)
    mu = rng.uniform(20, 90, n)
    sp = rng.uniform(-10, 10, n)
    share = np.where(pos == "WR", 0.25, 0.18) + 0.004 * sp
    return pd.DataFrame({"kind": "rec", "pos": pos, "mu": mu, "sp": sp, "q1": rng.normal(mu * share, 5)})


def test_the_fit_recovers_shares_by_position_and_the_spread_slope():
    f = q1.fit(_rows())
    rec = f["fits"]["rec"]
    assert rec["pos"]["WR"] == pytest.approx(0.25, abs=0.01) and rec["pos"]["RB"] == pytest.approx(0.18, abs=0.01)
    assert rec["per_pt"] == pytest.approx(0.004, abs=0.0005)
    assert "q1_rec" in f["dist"] and abs(f["summary"]["rec"]["bias"]) < 0.5


def test_a_rare_position_gets_the_pooled_share_and_shares_stay_in_range():
    rows = pd.concat([_rows(), _rows(20, 1).assign(pos="TE")])
    fits = q1.fit(rows)["fits"]
    assert "TE" not in fits["rec"]["pos"]
    assert q1.project(100, "rec", "TE", 0, fits) == pytest.approx(100 * fits["rec"]["all"])
    assert q1.project(100, "rec", "WR", 500, fits) == pytest.approx(100 * q1.SHARE_CLIP[1])   # a spread far out of range
    assert q1.project(100, "lng", "WR", 0, fits) is None


def test_receptions_are_a_poisson_count():
    rows = pd.concat([_rows(), _rows(seed=2).assign(kind="recs", mu=lambda d: d.mu / 12, q1=lambda d: np.round(d.mu / 48))])
    f = q1.fit(rows)
    assert f["dist"]["q1_recs"] == {"poisson": True}
    assert q1.sd(1.0, "recs", f["dist"]) == pytest.approx(1.0)


def test_backtest_rows_match_real_first_quarters_and_count_a_quiet_one_as_zero():
    bt = pd.DataFrame({"player_id": ["a", "b", "a"], "kind": ["rec", "rec", "lng"], "t": [202503, 202503, 202503],
                       "team": "KC", "pos": "WR", "mu": [50.0, 40.0, 20.0]})
    cut = pd.DataFrame({"player_id": ["a"], "season": [2025], "week": [3], "q1_rush": [0.0], "q1_rec": [14.0], "q1_pass": [0.0], "q1_recs": [2.0]})
    r = q1.backtest_rows(bt, cut, {(2025, 3, "KC"): 3.5}).set_index("player_id")
    assert list(r.index) == ["a", "b"] and r.loc["a", "q1"] == 14.0 and r.loc["b", "q1"] == 0.0 and r.loc["a", "sp"] == 3.5


def test_last_five_first_quarters_count_games_played_without_a_touch_as_zero():
    stats = pd.DataFrame({"player_id": "a", "season": 2025, "week": range(1, 8), "t": [202500 + w for w in range(1, 8)]})
    cut = pd.DataFrame({"player_id": "a", "season": 2025, "week": [3, 7], "q1_rush": 0.0, "q1_rec": [9.0, 21.0], "q1_pass": 0.0, "q1_recs": 1.0})
    assert q1.last_n(stats, cut)[("a", "rec")] == [9.0, 0.0, 0.0, 0.0, 21.0]


def test_smoothing_makes_the_spread_rise_steadily_and_keeps_the_chances_calibrated():
    rng = np.random.default_rng(3)
    mu = rng.uniform(30, 70, 4000)
    g = pd.DataFrame({"kind": "pass", "mu": mu, "actual": mu + rng.normal(0, 0.5 * mu)})
    t = q1.smooth_dist(g, q1.model.fit_dist(g)["pass"])
    assert np.all(np.diff(t["sd"]) > 0)
    line = 50.0
    p = np.mean([q1.model.prob_over_under_dist(m, line, t)[0] for m in g.mu])
    assert p == pytest.approx((g.actual > line).mean(), abs=0.02)
