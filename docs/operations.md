# Operations

Notes for running and maintaining the production app. The [README](../README.md) covers what the app does and how to run it locally.

## Hosting: Railway (one service, no sleep)

The `Dockerfile` builds the React app and the API into one container, so on Railway the whole app is one service at one URL. `.railway/railway.ts` describes the Railway project as code (Railway's Infrastructure as Code): build the `Dockerfile`, health-check `/healthz` with a 120 s timeout, restart on failure, one replica, plus the domain and the data volume. Variables stay on Railway; the file never holds them. Run `npm install --prefix .railway` once, then `railway config plan` (read-only) to see what would change. The service reads only this file now (`railway config migrate status` confirms it): the old `railway.json` (Config as Code, which Railway stops reading on 2026-12-01) is gone. Railway doesn't read `.railway/` during deploys; changes to it take effect on `railway config apply`. Use the **Hobby** plan: the Free plan caps a service at 0.5 GB of RAM and $1 of usage a month, which this app outgrows. Leave **Serverless** off so the app never sleeps.

1. **New project → Deploy from GitHub repo** → this repo. Every push to `main` redeploys.
2. **Database:** *+ New → Database → PostgreSQL* (or `railway add --database postgres`).
   **Volume:** right-click the service → *Attach volume*, mount path `/srv/backend/data`, for the ESPN cache, which must survive redeploys.
3. **Variables:** `ODDS_API_KEY`, `DATABASE_URL=${{Postgres.DATABASE_URL}}`, and for accounts `PUBLIC_URL`, `ADMIN_EMAILS` (the
   accounts that get the admin page), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `RESEND_API_KEY` and `EMAIL_FROM` (see
   `docs/auth-plan.md`). There's no admin password: sign in with an `ADMIN_EMAILS` account. Requests from the host itself (a
   `railway ssh` shell) also count as admin, the way back in if that account is ever unreachable. That URL uses Railway's private network, so the database needs no public port. Without `DATABASE_URL` the app uses a SQLite file on the volume.
4. **Settings → Networking → Generate domain** for a public `*.up.railway.app` URL.
5. **Bring your data** (optional), so the odds you already paid for come along. From your machine, open a tunnel with `railway connect Postgres --tunnel-only --port 54329`, then run `python -m app.copy_db --from sqlite:///path/to/app.db --to 'postgresql://postgres:<password>@127.0.0.1:54329/railway' --with-history`. The password is the Postgres service's `PGPASSWORD`.

**Scheduled syncs** (`backend/app/scheduler.py`) run inside the web process, on by default on Railway (`AUTO_SYNC=1`) and off elsewhere, so a laptop never spends credits by itself. Times are Eastern:

| When | Sync | Odds |
|---|---|---|
| Daily 9:00 AM | Model + top-up | games with no lines, or under 100 lines at least 3 h old |
| Tue 10:00 AM | New week: recalibrate and project | none |
| Wed, Thu 10:00 AM | Model + missing odds | games and markets with no lines yet |
| Thu 4:00 PM, Sat 10:00 AM, Sun 11:00 AM | Model only (injury reports, game statuses) | none |
| Sun 11:30 AM | Model + fresh lines before the early kickoffs | the main markets again for every game still to kick off today (9 credits a game, about 100 for a Sunday slate), so picks are priced against Sunday morning's lines rather than Thursday's; alternates aren't re-bought |

Every sync that fetches odds also re-fetches a game's main markets once when a regular in it (8+ projected carries, 5+ targets or 15+ pass attempts) has been ruled out since they were last checked, up to 11 credits a game. A missed practice alone doesn't count, and alternates aren't re-bought.

A slot missed by a redeploy (within 3 hours) runs when the server comes back. Every sync, scheduled or *Run now*, is logged on the admin page.

**Archiving old odds** (`backend/app/archive.py`). The odds tables keep every quote fetched, about 18 MB a day across the leagues, so each league's first sync of the day moves its old rows to compressed CSV files in a Railway bucket. It takes `odds_history` rows over 45 days old and main and alternate line rows over 30 days old, counted back from the table's newest fetch. Each chunk is written, read back and checked before its rows are deleted, and a failure only logs a line in the sync. Turn it on by giving the service `ARCHIVE_BUCKET` (the bucket's name) and boto3's standard variables from the bucket: `AWS_ENDPOINT_URL`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`. Without `ARCHIVE_BUCKET` nothing is archived. Locally, `ARCHIVE_DIR=<folder>` uses a folder instead. `python -m app.starter_backtest` reads the archive along with the database. Deleted rows free space that Postgres reuses but don't shrink its files; `VACUUM FULL odds_history, nba_alt_lines, …` gives the disk back, but locks each table while it runs (seconds at today's sizes).

**Credit floor and key rotation.** Before fetching odds, a sync checks the key's balance (a free call) and skips any game whose cost would take it under `ODDS_CREDIT_FLOOR` (default 10). With a spare key set (`ODDS_API_KEY_NFL_SECONDARY`, `ODDS_API_KEY_NBA_SECONDARY` for the NBA, `ODDS_API_KEY_NHL_SECONDARY` for the NHL), a sync switches to it instead once the first key can't afford a game, notes *rotate ODDS_API_KEY* in the sync log, and the admin page shows a banner naming the key to replace. Every sync starts from the first key, so once it's replaced it's spent first again. With no spare left, games are skipped and the sync is logged as *Partial*. To rotate, replace the key in the service's *Variables* and deploy. A free key's 500 credits a month covers roughly two to three weeks of syncs (a full week is about 180 credits before top-ups), so expect to rotate keys during the season.

### Refreshing a local database

Production runs on Postgres, so local development does too. A local database doesn't sync on its own and goes stale. To
bring it up to date, copy production's projections, odds, logged picks and settings down instead of re-fetching them,
which would spend Odds API credits.

**One-time setup** (Homebrew; production is on Postgres 18):

```bash
brew install postgresql@18 && brew services start postgresql@18
createdb haber           # the dev database
createdb haber_test      # optional: for running the tests on Postgres (the suite wipes it)
```

**Refresh from production:**

```bash
railway connect Postgres --tunnel-only --port 54329        # from propmodel/, in another terminal; Ctrl-C when done
cd backend && NFLPROPS_NO_DOTENV=1 .venv/bin/python -m app.copy_db \
  --from 'postgresql://claude_ro@127.0.0.1:54329/railway' --to postgresql://localhost/haber --without-accounts
```

**Run the app on it,** without spending Odds API credits (`NFLPROPS_NO_DOTENV=1` skips `backend/.env` and its real
key; `AUTO_SYNC=0` turns off the schedule):

```bash
cd backend && DATABASE_URL=postgresql://localhost/haber AUTO_SYNC=0 NFLPROPS_NO_DOTENV=1 \
  .venv/bin/uvicorn app.main:app --port 8000
```

On another port, also set `PUBLIC_URL=http://localhost:<port>`, or sign-in is refused as cross-site. With no email key,
the sign-in code is printed in the server log.

- **`--without-accounts`:** leaves production's people out (accounts, sessions, tracked bets, saved slips) and keeps the
  laptop's own test accounts. Always pass it.
- **Odds history:** it stays behind unless you add `--with-history`.
- **Credentials:** `claude_ro` is read-only, so the copy can't change production. Its password comes from `~/.pgpass`;
  without one, use the `postgres` user and the Postgres service's `PGPASSWORD`. Never use it as the `--to` target.
- **Time:** about 25 seconds.
- **SQLite still works:** leave `DATABASE_URL` unset for `backend/data/app.db`, and refresh that file with
  `--to "sqlite:///$PWD/data/app.db"` (back it up first with `sqlite3 data/app.db ".backup <file>"`). The unit tests
  run on in-memory SQLite by default.

### Test accounts

`app/dev_users.py` makes four signed-in accounts (all `@haber.test`) in states worth testing, built from props on the
current boards. Re-run `seed` after each refresh so their bets and slip point at games on the new boards.

```bash
cd backend && DATABASE_URL=postgresql://localhost/haber NFLPROPS_NO_DOTENV=1 .venv/bin/python -m app.dev_users seed
```

| Account   | State                                                                                                      |
|-----------|------------------------------------------------------------------------------------------------------------|
| `new`     | Signed in, 21+ not confirmed: the age gate. Nothing can be saved.                                          |
| `member`  | 21+, nothing saved: every empty state (My bets, favorites, the slip).                                      |
| `regular` | 21+, with prefs, favorites, a saved slip, and 8 bets: open and settled (won, lost, push), NFL, NBA and custom, a same-game parlay, a bonus bet, a profit boost, a no-sweat bet. |
| `admin`   | 21+, the admin page, when the server has `ADMIN_EMAILS=admin@haber.test`.                                  |

**Sign one in** without the emailed code: `python -m app.dev_users cookie regular` (same env as above) prints a
session token and a line to paste in the browser console. The line signs out any current session, sets the cookie, and
reloads the page. With curl, use `-b sid=<token>`.

**See the site as a non-admin.** Every request from this machine counts as admin, so a laptop normally shows admin
controls to everyone. Start the server with `LOCAL_IS_ADMIN=0` to turn that off. Add `ADMIN_EMAILS=admin@haber.test`
to keep the admin account working.

The script refuses any database that isn't on this machine, including the prod tunnel on port 54329.

## Using it from your phone anywhere (Tailscale, free)

[Tailscale](https://tailscale.com) is a free private network between your own devices, so your phone can reach the app on your Mac from any network without hosting anything.

1. Install Tailscale on the Mac and on the phone ([tailscale.com/download](https://tailscale.com/download)) and sign in to the same account on both.
2. On the Mac, run `./run.sh lan`. It prints a Tailscale address like `http://100.x.y.z:8000`.
3. Open that address on the phone.

To use a Tailscale MagicDNS name instead of the numeric address, set `APP_URL=http://your-mac.your-tailnet.ts.net:8000` in `backend/.env`. The Mac must be awake and running the app. Other devices are read-only.

