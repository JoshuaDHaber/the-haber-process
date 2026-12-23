"""app/archive.py: old odds rows move to compressed files, only after they read back whole."""
from datetime import datetime, timedelta

import pandas as pd
import pytest

from app import archive, scheduler
from app.db import NbaAltLine, NbaOddsLine, OddsHistory, SessionLocal, Setting

NEWEST = datetime(2026, 12, 20, 12)
OLD = NEWEST - archive.KEEP_HISTORY - timedelta(days=1)   # older than either table's window


def hist(at, game="g1", player="Test Back", line=60.5, alt=False):
    return OddsHistory(fetched_at=at, game_id=game, player=player, market="rush", line=line, over_odds=-110,
                       under_odds=-115, book="X", alt=alt)


@pytest.fixture(autouse=True)
def clean():
    def wipe():
        with SessionLocal() as s:
            for t in (OddsHistory, NbaOddsLine, NbaAltLine):
                s.query(t).delete()
            s.query(Setting).filter(Setting.key.like("archive:%")).delete(synchronize_session=False)
            s.commit()
    wipe()
    yield
    wipe()


@pytest.fixture
def st(tmp_path):
    return archive.DirStore(str(tmp_path))


def store(*rows):
    with SessionLocal() as s:
        s.add_all(rows); s.commit()


def remaining(table=OddsHistory):
    with SessionLocal() as s:
        return sorted((r.game_id, r.line) for r in s.query(table))


def test_old_rows_move_and_recent_ones_stay(st):
    store(hist(OLD, "old", line=1.5), hist(OLD - timedelta(days=3), "old", line=2.5, alt=True),
          hist(NEWEST - archive.KEEP_HISTORY, "edge"), hist(NEWEST, "new"))
    with SessionLocal() as s:
        assert archive.archive_table(s, OddsHistory, st, log=lambda m: None) == 2
    assert remaining() == [("edge", 60.5), ("new", 60.5)]
    back = archive.frame(OddsHistory, st)
    assert sorted(back.line) == [1.5, 2.5]
    assert back.fetched_at.dtype.kind == "M" and back.alt.dtype == bool and set(back.alt) == {True, False}
    assert list(back.columns) == [c.name for c in OddsHistory.__table__.columns]
    assert [k.split("/")[0] for k in st.keys("")] == ["odds_history"]


def test_the_cutoff_follows_the_newest_fetch_not_the_clock(st):
    long_ago = NEWEST - timedelta(days=300)   # an offseason: nothing fetched for months
    store(hist(long_ago, "last"), hist(long_ago - archive.KEEP_HISTORY - timedelta(days=1), "before"))
    with SessionLocal() as s:
        archive.archive_table(s, OddsHistory, st, log=lambda m: None)
    assert remaining() == [("last", 60.5)]


def test_big_backlogs_go_in_chunks(st, monkeypatch):
    monkeypatch.setattr(archive, "CHUNK", 2)
    store(*[hist(OLD - timedelta(hours=i), f"g{i}", line=i + 0.5) for i in range(5)], hist(NEWEST))
    with SessionLocal() as s:
        assert archive.archive_table(s, OddsHistory, st, log=lambda m: None) == 5
    assert len(st.keys("odds_history/")) == 3
    assert sorted(archive.frame(OddsHistory, st).line) == [0.5, 1.5, 2.5, 3.5, 4.5]
    assert remaining() == [("g1", 60.5)]


def test_nothing_is_deleted_when_the_file_does_not_read_back_whole(st):
    class Lossy(archive.DirStore):
        def get(self, key):
            df = archive._decode(super().get(key))
            return archive._encode(df.iloc[:-1])
    store(hist(OLD, "a"), hist(OLD, "b"), hist(NEWEST))
    with SessionLocal() as s, pytest.raises(archive.ArchiveError):
        archive.archive_table(s, OddsHistory, Lossy(st.root), log=lambda m: None)
    assert len(remaining()) == 3


def test_a_run_cut_off_after_writing_finishes_cleanly_next_time(st):
    store(hist(OLD, "a"), hist(OLD, "b"), hist(NEWEST))

    class Crash(archive.DirStore):
        def get(self, key):   # the file is written, then the job dies before deleting anything
            raise SystemExit
    with SessionLocal() as s, pytest.raises(SystemExit):
        archive.archive_table(s, OddsHistory, Crash(st.root), log=lambda m: None)
    assert len(remaining()) == 3 and len(st.keys("")) == 1
    with SessionLocal() as s:
        assert archive.archive_table(s, OddsHistory, st, log=lambda m: None) == 2
    assert len(st.keys("")) == 1                                  # the same file, rewritten
    assert sorted(archive.frame(OddsHistory, st).game_id) == ["a", "b"]   # no duplicates


def test_run_archives_each_league_once_a_day(st):
    store(NbaOddsLine(fetched_at=OLD, game_id="n1", player="P", market="pts", line=20.5, over_odds=-110,
                      under_odds=-110, book="X"),
          NbaOddsLine(fetched_at=NEWEST, game_id="n2", player="P", market="pts", line=21.5, over_odds=-110,
                      under_odds=-110, book="X"))
    moved = archive.run("nba", log=lambda m: None, now=NEWEST, st=st)
    assert moved == {"nba_odds_lines": 1, "nba_alt_lines": 0}
    assert remaining(NbaOddsLine) == [("n2", 21.5)]
    assert archive.run("nba", log=lambda m: None, now=NEWEST + timedelta(hours=5), st=st) == {}   # already done today
    with SessionLocal() as s:
        assert s.get(Setting, "archive:nba").value["moved"] == moved
    assert archive.run("nba", log=lambda m: None, now=NEWEST + archive.ONCE_EVERY, st=st) == {"nba_odds_lines": 0, "nba_alt_lines": 0}


def test_off_without_a_bucket_or_folder(monkeypatch):
    monkeypatch.delenv("ARCHIVE_BUCKET", raising=False)
    monkeypatch.delenv("ARCHIVE_DIR", raising=False)
    store(hist(OLD), hist(NEWEST))
    assert archive.store() is None and archive.run("nfl", log=lambda m: None) == {}
    assert len(remaining()) == 2
    assert archive.frame(OddsHistory).empty


def test_a_failing_archive_never_fails_the_sync(monkeypatch):
    def boom(*a, **k):
        raise ConnectionError("bucket unreachable")
    monkeypatch.setattr(archive, "run", boom)
    lines = []
    scheduler._archive(lines.append, "nfl")
    assert lines == ["  couldn't archive old odds (ConnectionError: bucket unreachable)"]


def test_the_folder_store_comes_from_the_environment(monkeypatch, tmp_path):
    monkeypatch.delenv("ARCHIVE_BUCKET", raising=False)
    monkeypatch.setenv("ARCHIVE_DIR", str(tmp_path))
    store(hist(OLD), hist(NEWEST))
    assert archive.run("nfl", log=lambda m: None, now=NEWEST)["odds_history"] == 1
    assert len(archive.frame(OddsHistory, game_ids=["g1"])) == 1


def test_line_tables_keep_less_than_the_history():
    assert archive.keep(OddsHistory) > timedelta(days=42)          # market_fit.BOOK_WINDOW_DAYS["nfl"]
    assert archive.keep(NbaAltLine) == archive.keep(NbaOddsLine) == archive.KEEP_LINES > timedelta(days=14)   # db.LINES_WINDOW
    from app import market_fit, db, share_links
    assert archive.keep(OddsHistory) > timedelta(days=max(market_fit.BOOK_WINDOW_DAYS.values()))
    assert archive.KEEP_LINES > getattr(db, "LINES_WINDOW", timedelta(days=14)) and archive.KEEP_LINES > timedelta(days=share_links.RECENT_DAYS)


def test_a_line_table_archives_after_its_own_window(st):
    mid = NEWEST - archive.KEEP_LINES - timedelta(days=1)          # past the line tables' window, inside the history's
    store(NbaAltLine(fetched_at=mid, game_id="n1", player="P", market="pts", line=20.5, over_odds=-110, under_odds=-110,
                     book="X"),
          NbaAltLine(fetched_at=NEWEST, game_id="n2", player="P", market="pts", line=21.5, over_odds=-110, under_odds=-110,
                     book="X"),
          hist(mid, "h"), hist(NEWEST, "h2"))
    with SessionLocal() as s:
        assert archive.archive_table(s, NbaAltLine, st, log=lambda m: None) == 1
        assert archive.archive_table(s, OddsHistory, st, log=lambda m: None) == 0


def test_rows_left_in_two_files_read_back_once(st):
    store(hist(OLD, "a"), hist(OLD, "b"), hist(NEWEST))
    with SessionLocal() as s:
        rows = archive.frame(OddsHistory, st)   # empty store: nothing yet
        assert rows.empty
        df = pd.read_sql(s.query(OddsHistory).statement, s.bind)
    st.put("odds_history/2026-10/early.csv.gz", archive._encode(df.iloc[:1]))   # a file from a run that died
    with SessionLocal() as s:
        archive.archive_table(s, OddsHistory, st, log=lambda m: None)
    assert sorted(archive.frame(OddsHistory, st).game_id) == ["a", "b"]
