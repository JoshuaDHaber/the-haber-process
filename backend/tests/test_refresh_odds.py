"""refresh_odds: one API call per upcoming game, storing main and alternate lines."""
from datetime import datetime, timedelta

import pandas as pd
import pytest

from app import config, pipeline
from app.db import AltLine, EmptyMarket, OddsHistory, OddsLine, Projection, Run, SessionLocal

GAME = "2026_99_AWY_HOM"


@pytest.fixture(autouse=True)
def clean_and_stub(monkeypatch):
    with SessionLocal() as s:
        s.query(AltLine).delete(); s.query(OddsLine).delete(); s.query(OddsHistory).delete(); s.query(EmptyMarket).delete()
        s.commit()
    monkeypatch.setattr(config, "ODDS_API_KEY", lambda: "test-key")
    monkeypatch.setattr(pipeline.config, "ODDS_API_KEY", lambda: "test-key")
    games = pd.DataFrame([dict(game_id=GAME, away_team="AWY", home_team="HOM")])
    monkeypatch.setattr(pipeline, "upcoming_games", lambda: games)
    monkeypatch.setattr(pipeline.odds, "list_events", lambda key: [dict(id="evt1", away="AWY", home="HOM"), dict(id="evt2", away="CCC", home="DDD")])
    calls = []

    def fake_fetch(key, event_id, main_kinds, alt_kinds=()):
        calls.append((event_id, sorted(main_kinds), sorted(alt_kinds)))
        rows = []
        player = {"evt1": "Test Back", "evt2": "Other Back"}[event_id]
        for kind in main_kinds:
            for side, odds in (("over", -110), ("under", -110)):
                rows.append(dict(player=player, market=kind, alt=False, side=side, line=60.5, odds=odds, book="X", link=None, event_link="https://sportsbook.draftkings.com/event/1"))
        for kind in alt_kinds:
            rows.append(dict(player=player, market=kind, alt=True, side="over", line=80.5, odds=250, book="X", link="https://sportsbook.draftkings.com/?outcomes=A", event_link=None))
        return pd.DataFrame(rows), "400"

    monkeypatch.setattr(pipeline.odds, "fetch_game_odds", fake_fetch)
    return calls


def test_first_refresh_fetches_main_and_alternate_lines_for_every_game(clean_and_stub):
    pipeline.refresh_odds("missing", log=lambda m: None)
    # anytime TD is a main market with no alternates
    assert clean_and_stub == [("evt1", ["ftd", "lng", "ml", "pass", "ptd", "rec", "recs", "rlng", "rr", "rush", "td"], ["lng", "pass", "ptd", "rec", "recs", "rlng", "rr", "rush"])]
    with SessionLocal() as s:
        assert {m for (m,) in s.query(OddsLine.market).distinct()} == {"rush", "rec", "pass", "rr", "td", "recs", "ptd", "lng", "rlng", "ftd", "ml"}
        assert s.query(AltLine).filter(AltLine.game_id == GAME).count() == 8
        assert s.query(AltLine).first().over_link == "https://sportsbook.draftkings.com/?outcomes=A"


def test_second_refresh_spends_nothing_when_everything_is_stored(clean_and_stub):
    pipeline.refresh_odds("missing", log=lambda m: None)
    clean_and_stub.clear()
    pipeline.refresh_odds("missing", log=lambda m: None)
    assert clean_and_stub == []


def test_missing_mode_adds_only_alternates_for_games_that_lack_them(clean_and_stub):
    pipeline.refresh_odds("missing", log=lambda m: None)
    with SessionLocal() as s:
        s.query(AltLine).delete(); s.commit()
    clean_and_stub.clear()
    pipeline.refresh_odds("missing", log=lambda m: None)
    assert clean_and_stub == [("evt1", [], ["lng", "pass", "ptd", "rec", "recs", "rlng", "rr", "rush"])]  # no main markets re-bought


def test_a_game_synced_before_a_market_existed_gets_only_that_markets_alternates(clean_and_stub):
    pipeline.refresh_odds("missing", log=lambda m: None)
    with SessionLocal() as s:
        s.query(AltLine).filter(AltLine.market == "recs").delete(); s.commit()     # synced before receptions were added
    clean_and_stub.clear()
    pipeline.refresh_odds("missing", log=lambda m: None)
    assert clean_and_stub == [("evt1", [], ["recs"])]                             # one credit, not the whole game again
    with SessionLocal() as s:
        assert s.query(AltLine).filter(AltLine.game_id == GAME).count() == 8      # the other markets' alternates are kept


def test_all_mode_refetches_everything_and_replaces_old_alternates(clean_and_stub):
    pipeline.refresh_odds("missing", log=lambda m: None)
    clean_and_stub.clear()
    pipeline.refresh_odds("all", log=lambda m: None)
    assert len(clean_and_stub) == 1 and clean_and_stub[0][1] == ["ftd", "lng", "ml", "pass", "ptd", "rec", "recs", "rlng", "rr", "rush", "td"]
    with SessionLocal() as s:
        assert s.query(AltLine).filter(AltLine.game_id == GAME).count() == 8  # replaced, not doubled


def test_none_mode_and_missing_key_do_nothing(clean_and_stub, monkeypatch):
    pipeline.refresh_odds("none", log=lambda m: None)
    monkeypatch.setattr(pipeline.config, "ODDS_API_KEY", lambda: None)
    pipeline.refresh_odds("missing", log=lambda m: None)
    assert clean_and_stub == []


# ---------- a new week, and games whose lines post at different times ----------
GAME2 = "2026_99_CCC_DDD"
TWO = pd.DataFrame([dict(game_id=GAME, away_team="AWY", home_team="HOM", season=2026, week=99, gameday="2026-10-11"),
                    dict(game_id=GAME2, away_team="CCC", home_team="DDD", season=2026, week=99, gameday="2026-10-12")])


def test_a_new_weeks_games_are_fetched_in_full_even_though_every_market_already_has_lines(clean_and_stub, monkeypatch):
    pipeline.refresh_odds("missing", log=lambda m: None)            # last week: GAME
    clean_and_stub.clear()
    monkeypatch.setattr(pipeline, "upcoming_games", lambda: TWO.iloc[[1]])   # the next week's game is a different one
    pipeline.refresh_odds("missing", log=lambda m: None)
    assert clean_and_stub == [("evt2", ["ftd", "lng", "ml", "pass", "ptd", "rec", "recs", "rlng", "rr", "rush", "td"], ["lng", "pass", "ptd", "rec", "recs", "rlng", "rr", "rush"])]  # main AND alternates
    from app.db import current_lines
    with SessionLocal() as s:
        assert set(current_lines(s).player) == {"Test Back", "Other Back"}      # last week's lines are not hidden by the new fetch


def test_lines_fetched_for_a_later_game_do_not_hide_the_earlier_ones(clean_and_stub, monkeypatch):
    monkeypatch.setattr(pipeline, "upcoming_games", lambda: TWO.iloc[[0]])
    pipeline.refresh_odds("missing", log=lambda m: None)            # Thursday: only game 1 has lines
    clean_and_stub.clear()
    monkeypatch.setattr(pipeline, "upcoming_games", lambda: TWO)
    pipeline.refresh_odds("missing", log=lambda m: None)            # Sunday: game 1 is already covered, game 2 is not
    assert [c[0] for c in clean_and_stub] == ["evt2"]
    from app.db import current_lines
    with SessionLocal() as s:
        assert set(current_lines(s).player) == {"Test Back", "Other Back"}


def test_only_the_markets_a_game_lacks_are_fetched(clean_and_stub, monkeypatch):
    monkeypatch.setattr(pipeline, "upcoming_games", lambda: TWO.iloc[[0]])
    pipeline.refresh_odds("missing", log=lambda m: None)
    with SessionLocal() as s:
        s.query(OddsLine).filter(OddsLine.market == "td").delete(); s.commit()          # TD lines vanished for this game
    clean_and_stub.clear()
    pipeline.refresh_odds("missing", log=lambda m: None)
    assert clean_and_stub == [("evt1", ["td"], [])]


def test_refetching_a_game_replaces_its_old_quotes_instead_of_piling_up(clean_and_stub, monkeypatch):
    monkeypatch.setattr(pipeline, "upcoming_games", lambda: TWO.iloc[[0]])
    pipeline.refresh_odds("missing", log=lambda m: None)
    with SessionLocal() as s:
        before = s.query(OddsLine).count()
    pipeline.refresh_odds("all", log=lambda m: None)
    with SessionLocal() as s:
        assert s.query(OddsLine).count() == before


def test_the_plan_prices_a_sync_before_it_runs(clean_and_stub):
    with SessionLocal() as s:
        plan = pipeline.sync_plan(s, TWO, "missing")
        assert plan["week"] == 99 and plan["total_games"] == 2 and len(plan["games"]) == 2
        assert plan["credits"] == 2 * (11 + 8)                      # eleven main markets + eight alternate markets, per game
        pipeline.refresh_odds("missing", log=lambda m: None)
    with SessionLocal() as s:
        covered = pipeline.sync_plan(s, TWO.iloc[[0]], "missing")
        assert covered["games"] == [] and covered["credits"] == 0   # nothing left to buy for game 1
        assert pipeline.sync_plan(s, TWO.iloc[[0]], "all")["credits"] == 19


# ---------- thin games and progress ----------
def age_everything(hours):
    from datetime import datetime, timedelta
    with SessionLocal() as s:
        for model_ in (OddsLine, AltLine):
            s.query(model_).update({"fetched_at": datetime.utcnow() - timedelta(hours=hours)})
        s.commit()


def test_games_with_few_old_quotes_are_topped_up_in_thin_mode_only(clean_and_stub, monkeypatch):
    monkeypatch.setattr(pipeline, "upcoming_games", lambda: TWO)
    pipeline.refresh_odds("missing", log=lambda m: None)         # both games stored, 12 quotes each: thin
    with SessionLocal() as s:
        fresh = pipeline.sync_plan(s, TWO, "thin")
        assert fresh["games"] == []                              # just fetched: lines may still be arriving, don't re-buy yet
    age_everything(5)
    with SessionLocal() as s:
        assert pipeline.sync_plan(s, TWO, "missing")["games"] == []          # 'missing' never re-buys a covered game
        thin = pipeline.sync_plan(s, TWO, "thin")
    assert [g["reason"] for g in thin["games"]] == ["thin", "thin"]
    assert [g["stored_quotes"] for g in thin["games"]] == [19, 19] and thin["credits"] == 38
    monkeypatch.setattr(pipeline, "THIN_MIN_QUOTES", 5)           # a game with plenty of lines isn't thin
    with SessionLocal() as s:
        assert pipeline.sync_plan(s, TWO, "thin")["games"] == []


def test_thin_mode_refetches_those_games_in_full_and_buys_missing_ones_too(clean_and_stub, monkeypatch):
    monkeypatch.setattr(pipeline, "upcoming_games", lambda: TWO.iloc[[0]])
    pipeline.refresh_odds("missing", log=lambda m: None)         # game 1 only, early in the week
    age_everything(5)
    clean_and_stub.clear()
    monkeypatch.setattr(pipeline, "upcoming_games", lambda: TWO)  # now game 2 exists too
    pipeline.refresh_odds("thin", log=lambda m: None)
    assert [c[0] for c in clean_and_stub] == ["evt1", "evt2"]     # game 1 topped up, game 2 fetched for the first time
    assert all(c[1] == ["ftd", "lng", "ml", "pass", "ptd", "rec", "recs", "rlng", "rr", "rush", "td"] and c[2] == ["lng", "pass", "ptd", "rec", "recs", "rlng", "rr", "rush"] for c in clean_and_stub)


def test_progress_is_reported_game_by_game(clean_and_stub, monkeypatch):
    monkeypatch.setattr(pipeline, "upcoming_games", lambda: TWO)
    seen = []
    pipeline.refresh_odds("missing", log=lambda m: None, progress=lambda done, total: seen.append((done, total)))
    assert seen == [(0, 2), (1, 2), (2, 2)]


def test_credit_floor_skips_games_that_would_drain_the_key(clean_and_stub, monkeypatch):
    monkeypatch.setattr(pipeline.odds, "credits_remaining", lambda key: 80)
    res = pipeline.refresh_odds("missing", log=lambda m: None, credit_floor=75)
    assert clean_and_stub == []   # the game costs 16 credits: 80 - 16 is under the floor
    assert res["skipped_for_credits"] == 1 and res["fetched"] == 0 and res["credits_before"] == 80


def test_credit_floor_lets_a_fetch_through_and_reports_the_balance(clean_and_stub, monkeypatch):
    monkeypatch.setattr(pipeline.odds, "credits_remaining", lambda key: 412)
    res = pipeline.refresh_odds("missing", log=lambda m: None, credit_floor=75)
    assert len(clean_and_stub) == 1
    assert res == dict(games=1, fetched=1, skipped_for_credits=0, credits_before=412, credits_after=400)


def test_every_fetch_is_kept_in_the_history_even_after_the_board_replaces_it(clean_and_stub, monkeypatch):
    monkeypatch.setattr(pipeline, "upcoming_games", lambda: TWO.iloc[[0]])
    pipeline.refresh_odds("missing", log=lambda m: None)
    with SessionLocal() as s:
        main, alt = s.query(OddsLine).count(), s.query(AltLine).count()
        assert s.query(OddsHistory).count() == main + alt
    pipeline.refresh_odds("all", log=lambda m: None)                     # the board keeps one copy, the history both
    with SessionLocal() as s:
        assert s.query(OddsLine).count() == main and s.query(AltLine).count() == alt
        assert s.query(OddsHistory).count() == 2 * (main + alt)
        assert len({t for (t,) in s.query(OddsHistory.fetched_at).distinct()}) >= 2
        h = s.query(OddsHistory).filter(OddsHistory.alt.is_(True)).first()
        assert h.game_id == GAME and h.line == 80.5 and h.over_odds == 250


def test_today_mode_re_pulls_main_lines_only_for_games_still_to_kick_off_today(clean_and_stub, monkeypatch):
    from datetime import datetime
    slate = pd.DataFrame([dict(game_id="2026_99_AAA_BBB", away_team="AAA", home_team="BBB", gameday="2026-10-18", gametime="13:00"),
                          dict(game_id="2026_99_CCC_DDD", away_team="CCC", home_team="DDD", gameday="2026-10-18", gametime="16:25"),
                          dict(game_id="2026_99_EEE_FFF", away_team="EEE", home_team="FFF", gameday="2026-10-19", gametime="20:15")])
    monkeypatch.setattr(pipeline, "upcoming_games", lambda: slate)
    monkeypatch.setattr(pipeline.odds, "list_events", lambda key: [dict(id=g.game_id, away=g.away_team, home=g.home_team) for g in slate.itertuples()])
    monkeypatch.setattr(pipeline.odds, "fetch_game_odds", lambda *a, **k: (pd.DataFrame(), "400"))
    with SessionLocal() as s:
        s.add_all(OddsLine(fetched_at=datetime(2026, 10, 15), player="P", market=m, line=1.5, over_odds=-110, under_odds=-110,
                           book="X", game_id=g) for g in slate.game_id for m in pipeline.ALL_MARKETS)
        s.add_all(AltLine(fetched_at=datetime(2026, 10, 15), game_id=g, player="P", market=m, line=9.5, book="X")
                  for g in slate.game_id for m in pipeline.ALT_KINDS)
        s.commit()
        at_1pm_kickoff = datetime(2026, 10, 18, 17, 0)   # 1:00 PM Eastern, in UTC: the early game has started
        plan = pipeline.sync_plan(s, slate, "today", now=at_1pm_kickoff)
        morning = pipeline.sync_plan(s, slate, "today", now=datetime(2026, 10, 18, 15, 30))   # 11:30 AM Eastern
        assert pipeline.sync_plan(s, slate, "missing", now=at_1pm_kickoff)["games"] == []
        s.query(AltLine).delete(); s.query(OddsLine).delete(); s.commit()   # later tests count stored games
    assert [g["game_id"] for g in plan["games"]] == ["2026_99_CCC_DDD"]
    [g] = plan["games"]
    assert g["reason"] == "today" and g["alt_kinds"] == [] and g["credits"] == 11   # main markets only: alternates aren't re-bought
    assert [g["game_id"] for g in morning["games"]] == ["2026_99_AAA_BBB", "2026_99_CCC_DDD"]   # Monday's game waits


def test_credit_floor_switches_to_the_spare_key_and_says_to_rotate(clean_and_stub, monkeypatch):
    monkeypatch.setattr(pipeline.config, "ODDS_API_KEY_NFL_SECONDARY", lambda: "spare-key")
    monkeypatch.setattr(pipeline.odds, "credits_remaining", lambda key: {"test-key": 80, "spare-key": 450}[key])
    used = []
    fetch = pipeline.odds.fetch_game_odds
    monkeypatch.setattr(pipeline.odds, "fetch_game_odds", lambda key, *a, **k: used.append(key) or fetch(key, *a, **k))
    res = pipeline.refresh_odds("missing", log=lambda m: None, credit_floor=75)
    assert used == ["spare-key"] and res["fetched"] == 1 and res["skipped_for_credits"] == 0
    assert res["rotate"] == ["ODDS_API_KEY"] and res["credits_before"] == 530 and res["credits_after"] == 480


def test_a_market_no_book_posts_is_not_asked_for_again_until_a_day_later(clean_and_stub, monkeypatch):
    from datetime import datetime, timedelta
    fetch, posted = pipeline.odds.fetch_game_odds, {"rlng": False}   # no book posts longest-rush alternates...
    monkeypatch.setattr(pipeline.odds, "fetch_game_odds", lambda key, event_id, main_kinds, alt_kinds=(): fetch(
        key, event_id, main_kinds, [k for k in alt_kinds if posted.get(k, True)]))
    logs = []
    pipeline.refresh_odds("missing", log=logs.append)
    assert any("none posted for rlng alt" in m for m in logs)
    clean_and_stub.clear()
    pipeline.refresh_odds("missing", log=lambda m: None)
    assert clean_and_stub == []                                              # not re-asked on every sync
    with SessionLocal() as s:
        [row] = s.query(EmptyMarket).all()
        assert (row.game_id, row.market, row.alt) == (GAME, "rlng", True)
        row.checked_at = datetime.utcnow() - timedelta(hours=pipeline.EMPTY_RETRY_HOURS + 1)
        s.commit()
    posted["rlng"] = True                                                    # ...until one does
    pipeline.refresh_odds("missing", log=lambda m: None)
    assert clean_and_stub == [("evt1", [], ["rlng"])]                         # asked again a day later
    with SessionLocal() as s:
        assert s.query(EmptyMarket).count() == 0                             # and forgotten once it has quotes


def test_a_missing_market_doesnt_stop_game_day_and_thin_refreshes(clean_and_stub, monkeypatch):
    """Longest-rush alternates are never posted: that one missing market used to make every game 'missing', so the
    Sunday and daily refreshes only ever asked for it and the board kept Thursday's prices."""
    from datetime import datetime
    slate = pd.DataFrame([dict(game_id=GAME, away_team="AWY", home_team="HOM", gameday="2026-10-26", gametime="20:15")])
    with SessionLocal() as s:
        s.add_all(OddsLine(fetched_at=datetime(2026, 10, 22), player="P", market=m, line=1.5, over_odds=-110, under_odds=-110,
                           book="X", game_id=GAME) for m in pipeline.ALL_MARKETS)
        s.add_all(AltLine(fetched_at=datetime(2026, 10, 22), game_id=GAME, player="P", market=m, line=9.5, book="X")
                  for m in pipeline.ALT_KINDS - {"rlng"})
        s.commit()
        monday_4pm = datetime(2026, 10, 26, 20, 0)                          # 4:00 PM Eastern, in UTC
        [today] = pipeline.sync_plan(s, slate, "today", now=monday_4pm)["games"]
        [thin] = pipeline.sync_plan(s, slate, "thin", now=monday_4pm)["games"]   # 19 quotes, four days old
        s.add(EmptyMarket(game_id=GAME, market="rlng", alt=True, checked_at=monday_4pm))
        s.commit()
        [asked_today] = pipeline.sync_plan(s, slate, "today", now=monday_4pm)["games"]
        assert pipeline.sync_plan(s, slate, "missing", now=monday_4pm)["games"] == []
    assert today["reason"] == "today" and today["need_main"] == sorted(pipeline.ALL_MARKETS) and today["alt_kinds"] == ["rlng"]
    assert thin["reason"] == "thin" and thin["need_main"] == sorted(pipeline.ALL_MARKETS) and thin["alt_kinds"] == sorted(pipeline.ALT_KINDS)
    assert asked_today["reason"] == "today" and asked_today["alt_kinds"] == [] and asked_today["credits"] == 11


# ---------- a regular ruled out after the lines were fetched ----------
WEEK98 = pd.DataFrame([dict(game_id=GAME, away_team="AWY", home_team="HOM", season=2026, week=98, gameday="2026-12-24", gametime="20:15")])
TUE, WED, THU, THU_LATER = (datetime(2026, 12, d, h) for d, h in ((22, 14), (23, 14), (24, 14), (24, 15)))


@pytest.fixture
def week98(clean_and_stub, monkeypatch):
    """Lines fetched on Tuesday; returns add_run(at, out, projected) to log a model run."""
    monkeypatch.setattr(pipeline, "upcoming_games", lambda: WEEK98)
    pipeline.refresh_odds("missing", log=lambda m: None)
    with SessionLocal() as s:
        s.query(OddsLine).update({"fetched_at": TUE}); s.query(AltLine).update({"fetched_at": TUE})
        s.commit()
    clean_and_stub.clear()
    ids = []

    def add_run(at, out, projected=()):
        with SessionLocal() as s:
            run = Run(season=2026, week=98, created_at=at, backtest={}, variance={} if out is None else {"_out": out}, excluded=[])
            run.projections = [Projection(player_id=pid, name=pid.title(), pos="RB", team="HOM", opp="AWY", home=True, kind=kind, mu=40.0,
                                          sd=20.0, vol=vol, eff=4.0, spread=0.0, game_id=GAME, gameday="2026-12-24", gametime="20:15", last5=[])
                               for pid, kind, vol in projected]
            s.add(run); s.commit()
            ids.append(run.id)
    yield add_run
    with SessionLocal() as s:
        s.query(Projection).filter(Projection.run_id.in_(ids)).delete()
        s.query(Run).filter(Run.id.in_(ids)).delete()
        s.commit()


def _plan(now, mode="missing"):
    with SessionLocal() as s:
        return pipeline.sync_plan(s, WEEK98, mode, now=now)["games"]


def test_a_regular_ruled_out_after_the_fetch_makes_a_games_main_lines_stale(week98):
    week98(TUE, [], [("starter", "rush", 10.5), ("backup", "rush", 5.1)])
    week98(WED, [], [("backup", "rush", 9.6)])                       # a missed practice: no projection, but not ruled out
    assert _plan(WED) == []
    week98(THU, ["starter"], [("backup", "rush", 8.2)])
    [g] = _plan(THU)
    assert g["reason"] == "ruled out" and g["ruled_out"] == ["Starter"]
    assert g["need_main"] == sorted(pipeline.ALL_MARKETS) and g["alt_kinds"] == [] and g["credits"] == 11


def test_the_ruled_out_refetch_happens_once(week98, clean_and_stub, monkeypatch):
    week98(TUE, [], [("starter", "rush", 10.5)])
    week98(THU, ["starter"])
    logs = []
    plan = pipeline.sync_plan                                        # planned as of THU: by the real clock the game has kicked off
    monkeypatch.setattr(pipeline, "sync_plan", lambda s, games, mode, now=THU: plan(s, games, mode, now=now))
    pipeline.refresh_odds("missing", log=logs.append)
    assert len(clean_and_stub) == 1 and any("before Starter was ruled out" in m for m in logs)
    with SessionLocal() as s:
        s.query(OddsLine).update({"fetched_at": THU + timedelta(seconds=5)}); s.commit()
    week98(THU_LATER, ["starter"])
    assert _plan(THU_LATER) == []


def test_only_the_markets_older_than_the_ruling_are_refetched_and_an_empty_answer_counts(week98):
    week98(TUE, [], [("starter", "rush", 10.5)])
    week98(THU, ["starter"])
    with SessionLocal() as s:                                        # longest rush was posted late, on its own
        s.query(OddsLine).filter(OddsLine.market == "rlng").update({"fetched_at": THU_LATER})
        s.add(EmptyMarket(game_id=GAME, market="rr", alt=False, checked_at=THU_LATER))   # asked since, none posted: old quotes stay
        s.commit()
    [g] = _plan(THU_LATER)
    assert set(g["need_main"]) == pipeline.ALL_MARKETS - {"rlng", "rr"}
    assert _plan(THU_LATER + timedelta(days=3)) == []                # kicked off: never re-bought


def test_role_players_early_outs_and_unrecorded_rulings_dont_refetch(week98):
    week98(TUE, None, [("starter", "rush", 10.5)])                   # a run from before rulings were recorded
    week98(WED, ["starter"], [("backup", "rush", 5.1), ("wideout", "rec", 4.9)])
    assert _plan(WED) == []                                          # out since when? unknown
    week98(THU, ["starter", "backup", "wideout"])
    assert _plan(THU) == []                                          # too small a role to move the game's lines
