from datetime import datetime, timedelta

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app import bets, main
from app import teams as teamsm
from app.db import NhlOddsLine, NhlProjection, NhlRun, SessionLocal
from app.engine import model as engine_model
from app.nhl import espn, model, odds
from app.nhl import routes as nhl_routes

GID = "nhl_2027_20261212_BOS_NYR"


def test_scoreboard_keeps_nhl_games_with_total_and_moneylines_but_no_puck_line():
    js = {"events": [
        {"id": "1", "date": "2026-12-13T00:00Z", "season": {"year": 2027, "type": 2},
         "competitions": [{"competitors": [
             {"homeAway": "home", "team": {"abbreviation": "NYR", "displayName": "New York Rangers"}},
             {"homeAway": "away", "team": {"abbreviation": "BOS", "displayName": "Boston Bruins"}}],
             "status": {"type": {"state": "pre"}},
             "odds": [{"spread": 1.5, "overUnder": 6.5, "homeTeamOdds": {"moneyLine": -140}, "awayTeamOdds": {"moneyLine": 120}}]}]},
        {"id": "2", "date": "2026-12-13T00:00Z", "season": {"year": 2027, "type": 2},   # an exhibition side: left out
         "competitions": [{"competitors": [
             {"homeAway": "home", "team": {"abbreviation": "XYZ", "displayName": "X"}},
             {"homeAway": "away", "team": {"abbreviation": "BOS", "displayName": "Boston Bruins"}}],
             "status": {"type": {"state": "pre"}}}]},
    ]}
    [g] = espn.parse_scoreboard(js)
    assert g["game_id"] == GID and (g["gameday"], g["gametime"]) == ("2026-12-12", "19:00")
    assert g["spread_line"] is None and g["total"] == 6.5 and (g["home_ml"], g["away_ml"]) == (-140, 120)
    assert espn.split_game_id(GID) == ("20261212", "BOS", "NYR")


def test_espns_uta_reads_as_utah_everywhere():
    """ESPN's teams and rosters say UTAH, its scoreboard, game logs, standings and team schedules say UTA: a Utah game
    must stay on the slate under the app's code, or it (and every opponent's game against Utah) silently drops."""
    side = lambda ha, ab: {"homeAway": ha, "team": {"abbreviation": ab, "displayName": ab}}
    js = {"events": [{"id": "1", "date": "2026-12-19T20:30Z", "season": {"year": 2027, "type": 2},
                      "competitions": [{"competitors": [side("home", "EDM"), side("away", "UTA")], "status": {"type": {"state": "pre"}}}]}]}
    [g] = espn.parse_scoreboard(js)
    assert g["game_id"] == "nhl_2027_20261219_UTAH_EDM" and g["away"] == "UTAH"
    names = ["goals", "assists", "points", "plusMinus", "penaltyMinutes", "shotsTotal", "powerPlayGoals", "powerPlayAssists",
             "timeOnIcePerGame"]
    log = {"names": names, "events": {"9": {"atVs": "@", "gameDate": "2026-12-19T20:30:00.000+00:00", "team": {"abbreviation": "UTA"},
                                            "opponent": {"abbreviation": "EDM"}, "homeTeamScore": "3", "awayTeamScore": "2"}},
           "seasonTypes": [{"displayName": "2026-27 Regular Season", "categories": [
               {"type": "event", "events": [{"eventId": "9", "stats": ["1", "0", "1", "1", "0", "3", "0", "0", "18:00"]}]}]}]}
    [r] = espn.parse_gamelog(log, "p1")
    assert (r["team"], r["opp"]) == ("UTAH", "EDM")
    sched = {"events": [{"date": "2026-12-19T20:30Z", "seasonType": {"type": 2}, "season": {"year": 2027},
                         "competitions": [{"competitors": [side("home", "EDM"), side("away", "UTA")], "status": {"type": {"state": "pre"}}}]}]}
    _, nxt, _ = teamsm.espn_season(sched, "UTAH", "nhl_", espn.ABBR)
    assert nxt["game_id"] == "nhl_2027_20261219_UTAH_EDM" and nxt["home"] is False and nxt["opp"] == "EDM"


def test_gamelog_parses_skater_games_and_time_on_ice():
    names = ["goals", "assists", "points", "plusMinus", "penaltyMinutes", "shotsTotal", "powerPlayGoals", "powerPlayAssists",
             "timeOnIcePerGame"]
    js = {"names": names,
          "events": {"9": {"atVs": "vs", "gameDate": "2026-01-10T00:30:00.000+00:00", "team": {"abbreviation": "NYR"},
                           "opponent": {"abbreviation": "BOS"}, "homeTeamScore": "4", "awayTeamScore": "2"}},
          "seasonTypes": [{"displayName": "2025-26 Regular Season", "categories": [
              {"type": "event", "events": [{"eventId": "9", "stats": ["1", "2", "3", "1", "0", "5", "1", "1", "20:15"]}]}]},
              {"displayName": "2025-26 Preseason", "categories": [{"type": "event", "events": [{"eventId": "9", "stats": ["1"] * 9}]}]}]}
    [r] = espn.parse_gamelog(js, "p1")
    assert r["season"] == 2026 and r["date"] == "2026-01-09" and r["home"] is True
    assert (r["g"], r["a"], r["pts"], r["sog"], r["ppp"], r["toi"]) == (1.0, 2.0, 3.0, 5.0, 2.0, 20.25)
    assert espn.parse_gamelog({"names": ["saves"], "events": {}, "seasonTypes": []}, "g1") == []   # a goalie's log
    assert espn.position_group("LW") == "F" and espn.position_group("D") == "D" and espn.position_group("G") == "G"


def test_every_team_has_its_odds_api_name():
    assert len(odds.TEAM_NAMES) == 32 and set(odds.TEAM_NAMES) == espn.NHL_TEAMS
    assert odds._abbr("Montréal Canadiens") == "MTL" and odds._abbr("St Louis Blues") == "STL"


def test_negative_binomial_prices_spread_out_counts():
    nb = model.table(4.0)
    over, under = engine_model.prob_over_under_dist(3.0, 2.5, nb)
    p_over, _ = engine_model.prob_over_under_dist(3.0, 2.5, {"poisson": True})
    assert abs(over + under - 1) < 1e-9 and over < p_over   # a wider curve puts less weight above a line under the mean
    assert engine_model.sd_at(3.0, nb) > engine_model.sd_at(3.0, {"poisson": True})
    assert model.table(None) == {"poisson": True}


def test_goal_chance_follows_the_goals_curve_and_its_correction():
    dists = {"g": {"poisson": True}}
    assert abs(model.goal_chance(0.4, dists) - (1 - np.exp(-0.4))) < 1e-9
    assert model.goal_chance(0.2, dists) < model.goal_chance(0.6, dists)
    shrunk = model.goal_chance(0.4, {**dists, "_ags": {"a": 0.0, "b": 0.5}})
    assert 0.5 > shrunk > model.goal_chance(0.4, dists) - 0.2


def test_fit_size_finds_the_spread_and_poisson_when_there_is_none():
    rng = np.random.default_rng(1)
    mu = rng.uniform(1, 4, 20_000)
    r = 5.0
    y = rng.negative_binomial(r, r / (r + mu))
    assert abs(model.fit_size(mu, y) - r) < 1.0
    assert model.fit_size(mu, rng.poisson(mu)) is None


def test_bets_know_nhl_markets_and_games():
    assert bets.league_of("sog", GID) == "nhl" and bets.league_of("ags", GID) == "nhl"
    assert bets.league_of("ml", GID) == "nhl" and bets.league_of("ml", "2027_20261020_BOS_DET") == "nba"
    assert bets.league_of("ml", "2026_09_KC_DEN") == "nfl"


@pytest.fixture()
def nhl_client(monkeypatch):
    with SessionLocal() as s:
        s.query(NhlOddsLine).delete()
        s.query(NhlProjection).delete()
        s.query(NhlRun).delete()
        start = (datetime.utcnow() + timedelta(hours=6)).strftime("%Y-%m-%dT%H:%MZ")
        game = dict(event_id="1", game_id=GID, season=2027, gameday="2026-12-12", gametime="19:00", start=start,
                    home="NYR", away="BOS", state="pre", spread_line=None, total=6.5)
        run = NhlRun(season=2027, slate=["2026-12-12"], backtest={"sog": dict(n=10, mae_model=1.3, mae_naive=1.4, bias=0.0, metric="rmse")},
                     variance={"sog": {"poisson": True, "nb": 17.0}, "g": {"poisson": True}, "ags": {"poisson": True}},
                     excluded=[], games=[game],
                     teams={GID: dict(home="NYR", away="BOS", gameday="2026-12-12", gametime="19:00", margin=0.3,
                                      p_home=0.55, home_rating=0.2, away_rating=0.0, spread=None, total=6.5)})
        run.projections = [NhlProjection(player_id="p1", name="Top Winger", pos="RW", team="NYR", opp="BOS", home=True,
                                         kind=k, mu=mu, sd=sd, vol=19.0, eff=eff, spread=0.0, status="", game_id=GID,
                                         gameday="2026-12-12", gametime="19:00", last5=[3.0] * 5, wx=1.0, teammate_out="")
                           for k, mu, sd, eff in (("sog", 3.4, 2.0, 3.4 / 19), ("hpts", 1.0, 1.0, 1.0 / 19), ("ags", 0.38, 0.49, 0.48))]
        s.add(run)
        t = datetime.utcnow()
        s.add_all([NhlOddsLine(fetched_at=t, player="Top Winger", market="sog", line=2.5, over_odds=-130, under_odds=100, book="FanDuel", game_id=GID),
                   NhlOddsLine(fetched_at=t, player="Top Winger", market="ags", line=0.5, over_odds=170, under_odds=None, book="FanDuel", game_id=GID),
                   NhlOddsLine(fetched_at=t, player="New York Rangers", market="ml", line=0.0, over_odds=-130, under_odds=110, book="FanDuel", game_id=GID)])
        s.commit()
    nhl_routes.clear_caches()
    monkeypatch.setattr(nhl_routes, "_injuries", lambda slot: ([
        dict(player_id="p8", name="Hurt Center", team="NYR", pos="C", status="Injured Reserve", injury="Knee", comment="ir",
             updated=None, return_date="2027-01-05"),
        dict(player_id="p9", name="Sore Winger", team="BOS", pos="LW", status="Day-To-Day", injury="Upper Body",
             comment="Sat out the morning skate.", updated=None, return_date=None)], None))
    with TestClient(main.app) as c:
        yield c


def test_nhl_meta_picks_and_moneylines(nhl_client):
    m = nhl_client.get("/api/nhl/meta").json()
    assert m["league"] == "nhl" and m["run"]["slate"] == ["2026-12-12"] and [g["label"] for g in m["games"]] == ["BOS @ NYR"]
    assert m["backtest"]["sog"]["metric"] == "rmse" and m["odds"]["sog"]["lines"] == 1
    picks = nhl_client.get("/api/nhl/picks", params={"min_ev": -1, "include_flagged": True}).json()
    sog = next(p for p in picks if p["kind"] == "sog" and p["side"] == "Over")
    assert sog["line"] == 2.5 and 0.5 < sog["prob"] < 0.9
    ags = nhl_client.get("/api/nhl/picks", params={"min_ev": -1, "include_flagged": True, "kind": "ags"}).json()
    assert [(p["side"], p["odds"]) for p in ags] == [("Over", 170)]
    [ml] = nhl_client.get("/api/nhl/moneylines").json()
    assert [s["team"] for s in ml["sides"]] == ["BOS", "NYR"] and ml["sides"][1]["odds"] == -130
    assert len(nhl_client.get("/api/nhl/projections", params={"kind": "hpts"}).json()) == 1
    # the other leagues never see NHL quotes
    assert all(g["game_id"] != GID for g in nhl_client.get("/api/nba/moneylines").json())
    assert all(g["game_id"] != GID for g in nhl_client.get("/api/moneylines").json())


def test_nhl_injuries_use_the_ir_badge_and_drop_notes_that_only_repeat_the_status(nhl_client):
    teams = nhl_client.get("/api/nhl/injuries").json()["teams"]
    [ir], [dtd] = teams["NYR"], teams["BOS"]
    assert (ir["status"], ir["comment"]) == ("IR", "")
    assert (dtd["status"], dtd["comment"]) == ("Day-To-Day", "Sat out the morning skate.")


def test_nhl_soft_spots_are_by_forwards_and_defensemen(nhl_client):
    with SessionLocal() as s:
        for p in s.query(NhlProjection).filter_by(kind="sog"):
            p.dvp, p.dvp_rank, p.dvp_n = 1.1, 2, 32
        s.commit()
    [spot] = nhl_client.get("/api/nhl/soft-spots").json()
    assert (spot["defense"], spot["key"], spot["kind"]) == ("BOS", "F", "sog")


def test_nhl_implied_goals_follow_the_moneyline_favorite():
    from app.engine import gamectx
    ctx = gamectx.nhl_context(dict(game_id="nhl_2027_20261212_FLA_DET", home="DET", away="FLA", total=5.5, margin=-0.9, sigma=3.4, p_home=0.58))
    det, fla = ctx["teams"][1], ctx["teams"][0]
    assert det["implied"] > fla["implied"] and round(det["implied"] + fla["implied"], 2) == 5.5   # not the model's -0.9
    even = gamectx.nhl_context(dict(game_id="g", home="DET", away="FLA", total=6.0, margin=0.4, sigma=3.4, p_home=0.5))
    assert even["teams"][0]["implied"] == even["teams"][1]["implied"] == 3.0
    assert "coin flip" in even["teams"][1]["script"][0]


def test_nhl_game_script_reads_the_moneyline_the_card_shows(nhl_client):
    ml = next(m for m in nhl_client.get("/api/nhl/moneylines").json() if m["game_id"] == GID)
    p_home = next(s["prob"] for s in ml["sides"] if s["home"])
    teams = {t["team"]: t for t in nhl_client.get(f"/api/nhl/games/{GID}/context").json()["teams"]}
    assert (teams["NYR"]["implied"] > teams["BOS"]["implied"]) == (p_home > 0.5)
    assert round(teams["NYR"]["implied"] + teams["BOS"]["implied"], 2) == 6.5
    assert teams["NYR"]["script"]   # the moneyline's read, which never showed while the run had no moneyline


def test_nhl_team_drawer_counts_overtime_losses(nhl_client, monkeypatch):
    from tests.test_nba import _schedule
    monkeypatch.setattr(espn, "teams", lambda: [dict(id="1", abbr="BOS", name="Boston Bruins")])
    monkeypatch.setattr(espn, "get_json", lambda url, max_age_hours=6: _schedule(
        "BOS", "NYR", False, [("2026-12-01T00:00Z", 2, 3, "Final/SO"), ("2026-12-03T00:00Z", 4, 1, "Final")], "2026-12-13T00:00Z"))
    monkeypatch.setattr(nhl_routes.standings, "records", lambda *a, **k: {})
    d = nhl_client.get("/api/nhl/teams/BOS").json()
    assert d["league"] == "nhl" and d["record"]["overall"] == "1-0-1" and d["streak"] == "W1"
    n = d["next"]
    assert n["game_id"] == GID and n["on_slate"] and n["total"] == 6.5 and n["spread"] is None
    assert n["moneyline"]["team"] == "BOS"


def test_nhl_a_game_a_later_sync_dropped_stays_on_the_games_page(nhl_client):
    """The NBA's rule (test_nba): a game that started earlier today keeps its page after a sync builds a run without it."""
    with SessionLocal() as s:
        old = s.query(NhlRun).one()
        old.games = [dict(old.games[0], start=(datetime.utcnow() - timedelta(hours=1)).strftime("%Y-%m-%dT%H:%MZ"))]
        s.add(NhlRun(season=2027, slate=old.slate, backtest={}, variance={}, excluded=[], games=[], teams={}))
        s.commit()
    assert [g["game_id"] for g in nhl_client.get("/api/nhl/meta").json()["games"]] == [GID]
    assert nhl_client.get("/api/nhl/projections", params={"game_id": GID}).json()
    assert nhl_client.get("/api/nhl/players/p1").json()["picks"] == []
