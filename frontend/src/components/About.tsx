import { IconBrandGithub, IconBrandLinkedin, IconFileText, IconMail } from "@tabler/icons-react";
import { CONTACT_EMAIL, LINKEDIN_URL, REPO_URL, RESUME_FILENAME, RESUME_URL } from "../about";
import { LiveStatus, type LiveFacts } from "./LiveIntro";
import { routeClick } from "./NavLink";

/** /about (and /nba/about, /nhl/about): what the project is, what's interesting about how it's built, and who built it. Written for someone
 *  deciding in a minute whether the work is worth a closer look, so it leads with the summary and the links. Keep the claims
 *  true to the code: README.md's Architecture and Model sections are the long version. */
export default function About({ facts, modelHref, onModel }: { facts: LiveFacts; modelHref: string; onModel: () => void }) {
  return (
    <article className="about stack">
      <section className="card prose about-lead">
        <p className="about-kicker">A full-stack project by JD Haber</p>
        <p>
          The Haber Process projects every NFL, NBA and NHL player's stat line, prices those projections against live lines from the
          sportsbooks, and publishes how accurate the model has been. I designed it, built it and run it in production; it updates
          itself on a schedule.
        </p>
        <LiveStatus facts={facts} />
        <div className="about-links">
          <a className="chip-btn" href={REPO_URL} target="_blank" rel="noreferrer"><IconBrandGithub size={16} aria-hidden /> Source on GitHub</a>
          {LINKEDIN_URL && <a className="chip-btn" href={LINKEDIN_URL} target="_blank" rel="noreferrer"><IconBrandLinkedin size={16} aria-hidden /> LinkedIn</a>}
          {RESUME_URL && <a className="chip-btn" href={RESUME_URL} download={RESUME_FILENAME} target="_blank" rel="noreferrer"><IconFileText size={16} aria-hidden /> Résumé</a>}
          <a className="chip-btn" href={`mailto:${CONTACT_EMAIL}`}><IconMail size={16} aria-hidden /> Email me</a>
        </div>
      </section>

      <section className="card prose">
        <h3>Engineering highlights</h3>
        <ul>
          <li>
            <b>A model that's graded in the open.</b> A walk-forward backtest projects every past game using only what was known before
            kickoff, and scores it against a naive baseline. The results and calibration tables are on the{" "}
            <a href={modelHref} onClick={routeClick(onModel)}>Model check</a> page, including where the betting market beats the model.
          </li>
          <li>
            <b>A scheduled data pipeline.</b> Stats, schedules and rosters from nflverse and ESPN, injury news from ESPN, prop lines from The Odds
            API and kickoff forecasts from Open-Meteo, pulled by background jobs behind a single-flight lock, on a schedule shaped to fit
            the odds API's monthly quota.
          </li>
          <li>
            <b>Pricing on request.</b> Win chances and expected value are computed per request and memoized by run, odds version and
            market weight, so the board re-prices instantly when a setting changes instead of waiting on a batch job.
          </li>
          <li>
            <b>Correlated parlays.</b> Legs in the same game move together, so same-game parlays are priced with a Gaussian copula over
            correlations fitted on the backtest, then checked on held-out weeks.
          </li>
          <li>
            <b>Accounts without passwords.</b> Google or email-link sign-in, httpOnly cookie sessions, an age gate, and saved preferences,
            favorites and a bet tracker that follow you across devices.
          </li>
          <li>
            <b>Built to be used on a phone.</b> A mobile-first, installable app with light and dark themes, keyboard-sortable tables and
            screen-reader announcements.
          </li>
        </ul>
      </section>

      <div className="grid about-grid">
        <section className="card prose">
          <h3>Stack</h3>
          <ul>
            <li><b>Front end:</b> React, TypeScript, Vite, TanStack Query</li>
            <li><b>Back end:</b> Python, FastAPI, SQLAlchemy, PostgreSQL</li>
            <li><b>Model:</b> pandas, NumPy, SciPy</li>
            <li><b>Infrastructure:</b> one Docker container on Railway; GitHub Actions</li>
          </ul>
        </section>
        <section className="card prose">
          <h3>How it's shipped</h3>
          <ul>
            <li>Every change lands through a pull request.</li>
            <li>CI runs the backend tests on SQLite and on a real Postgres, plus the front end's type check, tests and production build.</li>
            <li>The API serves the built app, so one container deploys the whole site.</li>
          </ul>
        </section>
      </div>

      <section className="card prose">
        <h3>How I work</h3>
        <p>
          I own the product, the modeling and the architecture. I write and review the code with an AI pair programmer (Claude Code),
          and hold every change to the same bar: tests, CI and a written pull request explaining what changed and how it was checked.
        </p>
      </section>
    </article>
  );
}
