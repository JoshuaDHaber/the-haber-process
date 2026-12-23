"""Move old odds rows (see keep) out of Postgres into compressed CSV files, so the database stops growing.

The odds tables keep every quote fetched (odds_history alone gains ~40,000 rows a day), but nothing the site serves
reads far back: odds_history feeds the market-weight refit (42 days for the NFL, market_fit.BOOK_WINDOW_DAYS), and the
line tables feed the cached lines (14 days, db.LINES_WINDOW), share links (10) and a parlay leg's price when it's voided
after its game (bets.fill_dropped_prices; past KEEP_LINES the bettor enters the payout, as when no price was stored).
Older rows go to object storage (a Railway bucket in production), ~25-30x smaller than in Postgres, where the offline
backtests (app/starter_backtest.py) read them back with frame().

Each league's sync job archives its own tables (odds_history, shared by every league, with the NFL's) at most once
per ONCE_EVERY, in chunks: write a file, read it back and check every row is in it, and only then delete those rows.
A run cut off part way leaves nothing half done: the next one writes the same chunk to the same file and goes on.
Like the cached lines, the cutoff is measured from the table's newest fetch, not the clock, so an offseason keeps its
last weeks of odds.

Files: <table>/<YYYY-MM of the chunk's first fetch>/<first id>-<last id>.csv.gz, every column of the table.
"""
import gzip
import io
import os
from datetime import datetime, timedelta
from typing import Callable, Optional

import pandas as pd
from sqlalchemy import delete, func, select

from . import config
from .db import AltLine, NbaAltLine, NbaOddsLine, NhlAltLine, NhlOddsLine, OddsHistory, OddsLine, SessionLocal, Setting

KEEP_HISTORY = timedelta(days=45)    # odds_history: past the NFL refit's 42-day window
KEEP_LINES = timedelta(days=30)      # main and alternate line tables: past every reader's window (14 days at most)
ONCE_EVERY = timedelta(hours=20)     # a league's first sync of the day archives; its later ones skip
CHUNK = 100_000                      # rows per file (a few MB in memory, ~1 MB compressed)
TABLES = {"nfl": (OddsHistory, OddsLine, AltLine), "nba": (NbaOddsLine, NbaAltLine), "nhl": (NhlOddsLine, NhlAltLine)}


def keep(table) -> timedelta:
    """How long a table's rows stay in Postgres, counted back from its newest fetch."""
    return KEEP_HISTORY if table is OddsHistory else KEEP_LINES


class ArchiveError(RuntimeError):
    """A file didn't read back with exactly the rows written: nothing was deleted."""


# ---------- where the files go ----------
class DirStore:
    """A local folder: tests, and a laptop with ARCHIVE_DIR set."""

    def __init__(self, root: str):
        self.root = root

    def put(self, key: str, data: bytes) -> None:
        path = os.path.join(self.root, key)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path + ".tmp", "wb") as f:
            f.write(data)
        os.replace(path + ".tmp", path)

    def get(self, key: str) -> bytes:
        with open(os.path.join(self.root, key), "rb") as f:
            return f.read()

    def keys(self, prefix: str) -> list[str]:
        base = os.path.join(self.root, prefix)
        out = []
        for d, _, files in os.walk(base):
            out += [os.path.relpath(os.path.join(d, f), self.root) for f in files if f.endswith(".csv.gz")]
        return sorted(k.replace(os.sep, "/") for k in out)


class S3Store:
    """An S3-compatible bucket. boto3 reads the endpoint, region and keys from AWS_ENDPOINT_URL, AWS_REGION (or
    AWS_DEFAULT_REGION), AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY."""

    def __init__(self, bucket: str):
        import boto3   # here, not at the top: only the sync job's process ever needs it
        self.bucket, self.s3 = bucket, boto3.client("s3")

    def put(self, key: str, data: bytes) -> None:
        self.s3.put_object(Bucket=self.bucket, Key=key, Body=data, ContentType="text/csv", ContentEncoding="gzip")

    def get(self, key: str) -> bytes:
        return self.s3.get_object(Bucket=self.bucket, Key=key)["Body"].read()

    def keys(self, prefix: str) -> list[str]:
        out = []
        for page in self.s3.get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=prefix):
            out += [o["Key"] for o in page.get("Contents", []) if o["Key"].endswith(".csv.gz")]
        return sorted(out)


def store():
    """Where archives go, from the environment; None when archiving is off (no bucket or folder set)."""
    if config.ARCHIVE_BUCKET():
        return S3Store(config.ARCHIVE_BUCKET())
    if config.ARCHIVE_DIR():
        return DirStore(config.ARCHIVE_DIR())
    return None


# ---------- moving rows ----------
def _encode(df: pd.DataFrame) -> bytes:
    return gzip.compress(df.to_csv(index=False).encode(), compresslevel=9, mtime=0)   # mtime 0: the same rows, the same bytes


def _decode(data: bytes) -> pd.DataFrame:
    return pd.read_csv(io.BytesIO(gzip.decompress(data)))


def archive_table(session, table, st, log: Callable[[str], None] = print) -> int:
    """Move the table's rows fetched more than keep(table) before its newest fetch into st. Returns how many moved."""
    newest = session.scalar(select(func.max(table.fetched_at)))
    if newest is None:
        return 0
    cutoff = newest - keep(table)
    cols = [c.name for c in table.__table__.columns]
    moved = 0
    while True:
        rows = session.execute(select(*(table.__table__.c[c] for c in cols)).where(table.fetched_at < cutoff)
                               .order_by(table.id).limit(CHUNK)).all()
        if not rows:
            break
        df = pd.DataFrame(rows, columns=cols)
        lo, hi = int(df.id.min()), int(df.id.max())
        key = f"{table.__tablename__}/{pd.Timestamp(df.fetched_at.min()):%Y-%m}/{lo:012d}-{hi:012d}.csv.gz"
        st.put(key, _encode(df))
        back = _decode(st.get(key))
        if len(back) != len(df) or set(back.id) != set(df.id):
            raise ArchiveError(f"{key} read back {len(back)} rows of {len(df)}; nothing deleted")
        # these are the smallest ids fetched before the cutoff, so this range and cutoff select exactly them
        gone = session.execute(delete(table).where(table.id >= lo, table.id <= hi, table.fetched_at < cutoff)).rowcount
        if gone != len(df):
            session.rollback()
            raise ArchiveError(f"{table.__tablename__}: would delete {gone} rows for {len(df)} archived; rolled back")
        session.commit()
        moved += gone
    if moved:
        log(f"Archived {moved:,} {table.__tablename__} rows fetched before {cutoff:%b %d, %Y}")
    return moved


def run(league: str, log: Callable[[str], None] = print, now: Optional[datetime] = None, st=None) -> dict:
    """Archive the league's tables if a store is set up and this league hasn't archived in the last ONCE_EVERY.
    Returns {table: rows moved}; empty when it skipped."""
    st = st or store()
    if st is None:
        return {}
    now = now or datetime.utcnow()
    key = f"archive:{league}"
    with SessionLocal() as s:
        last = (s.get(Setting, key) or Setting(value=None)).value or {}
        if last.get("at") and now - datetime.fromisoformat(last["at"]) < ONCE_EVERY:
            return {}
        moved = {t.__tablename__: archive_table(s, t, st, log) for t in TABLES[league]}
        row = s.get(Setting, key) or Setting(key=key)
        row.value = dict(at=now.isoformat(), moved=moved)
        s.add(row)
        s.commit()
    return moved


# ---------- reading them back ----------
def frame(table, st=None, game_ids=None) -> pd.DataFrame:
    """Every archived row of a table (optionally only these games), with the table's columns; empty with no store."""
    st = st or store()
    cols = [c.name for c in table.__table__.columns]
    if st is None:
        return pd.DataFrame(columns=cols)
    parts = [_decode(st.get(k)) for k in st.keys(table.__tablename__ + "/")]
    df = pd.concat(parts, ignore_index=True) if parts else pd.DataFrame(columns=cols)
    # a run cut off between writing a file and deleting its rows can leave them in two files once the cutoff moves on
    df = df.drop_duplicates("id", keep="last")
    if game_ids is not None:
        df = df[df.game_id.isin(set(game_ids))]
    df["fetched_at"] = pd.to_datetime(df.fetched_at)
    if "alt" in df:
        df["alt"] = df.alt.astype(bool)
    return df.reset_index(drop=True)
