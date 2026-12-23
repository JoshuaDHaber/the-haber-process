"""current_lines keeps only games quoted within LINES_WINDOW of the table's newest fetch."""
from datetime import datetime, timedelta

import pytest

from app.db import LINES_WINDOW, OddsLine, SessionLocal, current_lines

NEWEST = datetime(2026, 12, 20, 12)


def line(game, at, player="Test Back", book="X"):
    return OddsLine(player=player, market="rush", line=60.5, over_odds=-110, under_odds=-110, book=book, game_id=game,
                    fetched_at=at)


@pytest.fixture(autouse=True)
def clean():
    with SessionLocal() as s:
        s.query(OddsLine).delete(); s.commit()
    yield
    with SessionLocal() as s:
        s.query(OddsLine).delete(); s.commit()


def store(*rows):
    with SessionLocal() as s:
        s.add_all(rows); s.commit()


def test_old_games_drop_out_and_recent_ones_stay():
    store(line("old", NEWEST - LINES_WINDOW - timedelta(hours=1)),
          line("edge", NEWEST - LINES_WINDOW),
          line("today", NEWEST))
    with SessionLocal() as s:
        assert sorted(current_lines(s).game_id) == ["edge", "today"]


def test_a_game_quoted_again_recently_keeps_only_its_newest_fetch():
    store(line("g", NEWEST - timedelta(days=30), book="A"),   # a pull long ago, then a fresh one
          line("g", NEWEST, book="B"))
    with SessionLocal() as s:
        assert list(current_lines(s).book) == ["B"]


def test_the_offseason_still_shows_the_last_slate():
    long_ago = NEWEST - timedelta(days=200)                     # nothing fetched for months: measured from the newest fetch
    store(line("last", long_ago), line("before", long_ago - LINES_WINDOW - timedelta(days=1)))
    with SessionLocal() as s:
        assert list(current_lines(s).game_id) == ["last"]


def test_empty_table():
    with SessionLocal() as s:
        assert current_lines(s).empty
