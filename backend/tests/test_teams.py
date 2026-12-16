import pandas as pd
from app import teams


def _g(week, away, home, a=None, h=None, spread=None, total=None, season=2026):
    return dict(game_id=f"{season}_{week:02d}_{away}_{home}", season=season, week=week, gameday=f"2026-09-{10 + week:02d}", gametime="13:00",
                game_type="REG", away_team=away, home_team=home, away_score=a, home_score=h, spread_line=spread, total_line=total)


SCHED = pd.DataFrame([
    _g(1, "AAA", "BBB", 20, 17, spread=3.0, total=40.0),    # AAA wins as a 3-pt dog on the road: covers, under
    _g(2, "CCC", "AAA", 10, 24, spread=7.0, total=34.0),    # AAA -7 at home, wins by 14: covers, push on 34
    _g(4, "AAA", "DDD", 21, 28, spread=-2.5, total=44.0),   # AAA favored 2.5 away, loses: no cover, over
    _g(5, "EEE", "AAA", 30, 30, spread=None, total=None),   # a tie, no lines
    _g(6, "AAA", "FFF", spread=1.0, total=41.5),             # next, unplayed
    _g(1, "AAA", "BBB", 3, 0, season=2025),                  # last season: not counted
])


def test_season_games_take_the_teams_side_of_each_line():
    gs = teams.season_games(SCHED, 2026, "AAA")
    assert [g["week"] for g in gs] == [1, 2, 4, 5]
    assert [(g["opp"], g["home"], g["pf"], g["pa"]) for g in gs[:2]] == [("BBB", False, 20.0, 17.0), ("CCC", True, 24.0, 10.0)]
    assert [g["spread"] for g in gs] == [-3.0, 7.0, 2.5, None]   # positive = favored, from AAA's side
    assert [g["ats"] for g in gs] == ["W", "W", "L", None]
    assert [g["ou"] for g in gs] == ["U", "P", "O", None]


def test_records_streak_and_ties():
    gs = teams.season_games(SCHED, 2026, "AAA")
    assert teams.record(gs) == "2-1-1"
    assert teams.record(gs, "ats") == "2-1" and teams.record(gs, "ou") == "1-1-1"
    assert teams.streak(gs) == "T1" and teams.streak(gs[:2]) == "W2" and teams.streak([]) is None


def test_next_game_and_bye():
    n = teams.next_game(SCHED, 2026, "AAA")
    assert (n["game_id"], n["week"], n["opp"], n["home"], n["spread"], n["total"]) == ("2026_06_AAA_FFF", 6, "FFF", False, -1.0, 41.5)
    assert teams.next_game(SCHED, 2026, "BBB") is None   # its season (here) is over
    assert teams.bye_week(SCHED, 2026, "AAA") == 3
    assert teams.bye_week(SCHED, 2026, "ZZZ") is None


def _ev(date, home, away, hs=None, as_=None, detail="Final", completed=True, season_type=2, state="post", year=2027):
    sc = lambda v: None if v is None else {"value": float(v), "displayValue": str(v)}
    return {"date": date, "season": {"year": year}, "seasonType": {"type": season_type},
            "competitions": [{"competitors": [{"homeAway": "home", "team": {"abbreviation": home}, "score": sc(hs)},
                                              {"homeAway": "away", "team": {"abbreviation": away}, "score": sc(as_)}],
                              "status": {"type": {"completed": completed, "detail": detail, "state": state}}}]}


ESPN = {"requestedSeason": {"displayName": "2026-27"}, "events": [
    _ev("2026-10-20T23:00Z", "BOS", "NY", 110, 100),                          # won at home
    _ev("2026-10-01T23:00Z", "BOS", "PHI", 99, 90, season_type=1),           # preseason: left out
    _ev("2026-10-23T00:30Z", "MIA", "BOS", 3, 2, detail="Final/OT"),          # lost on the road, in overtime
    _ev("2026-10-25T00:00Z", "TOR", "BOS", 1, 2, detail="Final/SO"),          # won a shootout
    {**_ev("2026-10-26T01:00Z", "BOS", "SA", 120, 110), "competitions": [{**_ev("2026-10-26T01:00Z", "BOS", "SA", 120, 110)["competitions"][0],
                                                                          "type": {"slug": "commissioners-cup"}}]},   # the NBA Cup final: not in the standings
    _ev("2026-10-28T23:30Z", "BOS", "DET", completed=False, state="pre"),    # next: 7:30 PM Eastern on the 28th
    _ev("2026-10-30T23:30Z", "CHI", "BOS", completed=False, state="pre"),
]}


def test_espn_season_reads_scores_overtime_and_the_next_game():
    gs, nxt, label = teams.espn_season(ESPN, "BOS", "nhl_")
    assert label == "2026-27"
    assert [(g["date"], g["opp"], g["home"], g["pf"], g["pa"], g["ot"]) for g in gs] == [
        ("2026-10-20", "NY", True, 110.0, 100.0, None), ("2026-10-22", "MIA", False, 2.0, 3.0, "OT"), ("2026-10-24", "TOR", False, 2.0, 1.0, "SO")]
    assert nxt["game_id"] == "nhl_2027_20261028_DET_BOS" and (nxt["gameday"], nxt["gametime"], nxt["opp"], nxt["home"]) == ("2026-10-28", "19:30", "DET", True)
    assert teams.hockey_record(gs) == "2-0-1"
    assert teams.split_record(gs, hockey=True) == {"overall": "2-0-1", "home": "1-0-0", "road": "1-0-1"}
    assert teams.split_record(gs) == {"overall": "2-1", "home": "1-0", "road": "1-1"}
    assert teams.espn_season({}, "BOS") == ([], None, None)


def test_slate_next_takes_the_runs_kickoff_and_lines_from_the_teams_side():
    nxt = dict(game_id="2027_20261028_DET_BOS", week=None, gameday="2026-10-28", gametime="19:30", opp="DET", home=True, spread=None, total=None)
    slate = [dict(game_id="2027_20261028_DET_BOS", gameday="2026-10-28", gametime="19:00", spread_line=4.5, total=221.5)]
    on = teams.slate_next(nxt, slate)
    assert on["on_slate"] and on["gametime"] == "19:00" and on["spread"] == 4.5   # BOS at home, favored by 4.5 and on["total"] == 221.5
    assert teams.slate_next(nxt, [])["on_slate"] is False and teams.slate_next(None, slate) is None
