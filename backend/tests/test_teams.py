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
