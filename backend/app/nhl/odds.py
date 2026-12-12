"""NHL lines from The Odds API (key: ODDS_API_KEY_NHL): moneylines for the whole slate in one call, and shots on goal,
points, assists and anytime goalscorer props one game at a time (one credit per market per game)."""
import pandas as pd

from ..engine import odds as nfl_odds

API = "https://api.the-odds-api.com/v4/sports/icehockey_nhl"
# The app's NHL kinds have names of their own ("hpts", not "pts"): a kind names its league everywhere (bets, the
# player drawer's API calls), and the NBA has points and assists too.
PROP_MARKETS = {"player_shots_on_goal": "sog", "player_points": "hpts", "player_assists": "hast",
                "player_goal_scorer_anytime": "ags"}
YES_NO_KINDS = ("ags",)   # Yes / No, no line: so no alternates either
ALT_MARKETS = {k + "_alternate": v for k, v in PROP_MARKETS.items() if v not in YES_NO_KINDS}   # ladder rungs for the parlays
MARKETS = {**PROP_MARKETS, "h2h": "ml"}
PROP_KINDS = tuple(PROP_MARKETS.values())
ALT_KINDS = tuple(ALT_MARKETS.values())

# ESPN abbreviation -> The Odds API's team name
TEAM_NAMES = {
    "ANA": "Anaheim Ducks", "BOS": "Boston Bruins", "BUF": "Buffalo Sabres", "CGY": "Calgary Flames",
    "CAR": "Carolina Hurricanes", "CHI": "Chicago Blackhawks", "COL": "Colorado Avalanche", "CBJ": "Columbus Blue Jackets",
    "DAL": "Dallas Stars", "DET": "Detroit Red Wings", "EDM": "Edmonton Oilers", "FLA": "Florida Panthers",
    "LA": "Los Angeles Kings", "MIN": "Minnesota Wild", "MTL": "Montréal Canadiens", "NSH": "Nashville Predators",
    "NJ": "New Jersey Devils", "NYI": "New York Islanders", "NYR": "New York Rangers", "OTT": "Ottawa Senators",
    "PHI": "Philadelphia Flyers", "PIT": "Pittsburgh Penguins", "SJ": "San Jose Sharks", "SEA": "Seattle Kraken",
    "STL": "St Louis Blues", "TB": "Tampa Bay Lightning", "TOR": "Toronto Maple Leafs", "UTAH": "Utah Mammoth",
    "VAN": "Vancouver Canucks", "VGK": "Vegas Golden Knights", "WSH": "Washington Capitals", "WPG": "Winnipeg Jets",
}
# other spellings The Odds API has used for a team, read as the same abbreviation
ALIASES = {"Montreal Canadiens": "MTL", "St. Louis Blues": "STL", "Utah Hockey Club": "UTAH"}


def _abbr(name):
    by_name = {v: k for k, v in TEAM_NAMES.items()}
    return by_name.get(name) or ALIASES.get(name)


def list_events(key):
    """Upcoming NHL events {id, away, home, commence} (free)."""
    r = nfl_odds._get(f"{API}/events", {"apiKey": key})
    return [dict(id=e["id"], away=_abbr(e["away_team"]), home=_abbr(e["home_team"]), commence=e.get("commence_time"))
            for e in r.json()]


def fetch_props(key, event_id, kinds, alt_kinds=()):
    """(long DataFrame, credits_remaining) of one game's prop quotes, main and alternate, with betslip links."""
    return nfl_odds.fetch_game_odds(key, event_id, kinds, alt_kinds, api=API, markets=PROP_MARKETS, alt_markets=ALT_MARKETS)


def fetch_moneylines(key, regions="us"):
    """({event_id: long DataFrame of moneyline rows}, credits_remaining) for every upcoming game: one credit in all.
    Hockey moneylines include overtime and the shootout. Team names come back as the app's abbreviations' full names
    (TEAM_NAMES), so a renamed spelling (ALIASES) still matches."""
    r = nfl_odds._get(f"{API}/odds", dict(apiKey=key, regions=regions, markets="h2h", oddsFormat="american", includeLinks="true"))
    out = {}
    for e in r.json():
        rows = []
        for bk in e.get("bookmakers", []):
            for m in bk.get("markets", []):
                if m["key"] == "h2h" and len(m.get("outcomes", [])) == 2:
                    outcomes = [dict(o, name=TEAM_NAMES.get(_abbr(o["name"]), o["name"])) for o in m["outcomes"]]
                    rows.extend(nfl_odds._moneyline_rows(outcomes, bk))
        out[e["id"]] = pd.DataFrame(rows)
    return out, r.headers.get("x-requests-remaining")
