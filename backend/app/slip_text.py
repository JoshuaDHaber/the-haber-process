"""Reading a bet slip from its text (My bets → Add a bet → Upload a screenshot, when Claude isn't set up): the browser reads
the screenshot with OCR (Tesseract.js, on the bettor's device) and sends only the text here. Each sportsbook lays its slip
out differently, so each has its own rules; the result has bet_screens.SCHEMA's shape, and bet_screens.to_draft matches it
to players exactly as it does Claude's reading. Rules exist for bet365, FanDuel, DraftKings (its bet slip and its bet card) and Fanatics.
"""
import re
from difflib import SequenceMatcher
from typing import Optional

# American odds standing alone (+1300, -110): not part of a dollar amount or a longer number
ODDS = re.compile(r"(?<![\w$.,])([+-]\d{3,5})(?![\d.,])")
MONEY = re.compile(r"\$\s?(\d[\d,]*\.\d{2})")
# OCR's misreadings of a roman suffix (Luther Burden III → "lll", "Ill", "1II")
ROMAN = {"iii": "III", "ii": "II", "iv": "IV"}

# What a leg's words mean, most specific first: the first pattern found in the leg's text gives its market
MARKETS = [
    (r"longest (reception|catch)", "lng"), (r"longest rush", "rlng"),
    (r"pass(ing)? (\+|and|&) r", "other"),   # passing + rushing yards (FanDuel cuts it to "PASSING + R..."): not projected
    (r"rush(ing)? (\+|and|&) rec|rush(ing)? \+ re|rush ?\+ ?rec", "rr"),
    (r"pass(ing)? (td|tds|touchdowns?)", "ptd"), (r"first (td|touchdown)", "ftd"),
    # the NHL's (checked before "to score" and "points"): an NHL slip's points and assists are made hockey's in parse()
    (r"shots on goal|\bsog\b", "sog"), (r"goal ?scorer|to score (a )?goal|any ?time goal", "ags"),
    (r"any ?time (td|touchdown)|to score|anytime scorer", "td"),
    (r"pass(ing)? (yds|yards)|\bpass(ing)?\b", "pass"), (r"rush(ing)? (yds|yards)|\brush(ing)?\b", "rush"),
    (r"receptions|\bcatches\b", "recs"), (r"rec(eiving)? (yds|yards)|\breceiv", "rec"),
    (r"points ?\+ ?rebounds ?\+ ?assists|pts ?\+ ?reb\w* ?\+ ?a|\bpra\b", "pra"),   # "PTS + REB + A..." cut short
    (r"points ?\+ ?rebounds|pts ?\+ ?reb", "pr"), (r"points ?\+ ?assists|pts ?\+ ?ast", "pa"),
    # combos the site does not project (checked after PRA, PR and PA): kept for marking by hand, never read as one stat
    (r"rebounds ?\+ ?assists|reb\w* ?\+ ?ast|steals ?\+ ?blocks|stl ?\+ ?blk", "other"),
    (r"double.double", "dd"), (r"triple.double", "tpl"),
    (r"three|3.pt|3.point", "threes"), (r"rebounds", "reb"), (r"assists", "ast"), (r"steals", "stl"), (r"blocks", "blk"),
    (r"points", "pts"),
]
YES_NO = {"td", "ftd", "dd", "tpl", "ags"}
HOCKEY = {"pts": "hpts", "ast": "hast"}   # an NHL slip's points and assists


def _kind(text: str) -> str:
    t = " ".join(text.lower().split())
    return next((kind for pat, kind in MARKETS if re.search(pat, t)), "other")


def _name(raw: str) -> str:
    """A player's name from an OCR line: drop the marks a bullet or icon reads as ("©", "O", "T", "“="), fix roman suffixes."""
    words = raw.replace("’", "'").split()
    while words and (not re.search(r"[A-Za-z]{2}", words[0]) or len(words[0]) == 1):
        words.pop(0)
    out = []
    for w in words:
        roman = re.fullmatch(r"[lI1|]{2,3}|[lI1|]V", w)
        out.append(ROMAN.get(w.lower().replace("l", "i").replace("1", "i").replace("|", "i"), w) if roman else w)
    name = " ".join(out).strip(" :-")
    if name.isupper():
        name = " ".join(ROMAN.get(w.lower(), w.title()) for w in name.split())
    return name


def _line(text: str, kind: str) -> tuple[str, Optional[float]]:
    """Side and line: "90+" and "90 or more" are Over 89.5; "Over 45.5" / "Under 45.5" as written; yes/no markets 0.5."""
    t = text.lower()
    m = re.search(r"\b(over|under|o|u)\s?(\d+(\.\d)?)\b", t)
    if m and (m.group(1) in ("over", "under") or m.group(3)):
        return ("Under" if m.group(1).startswith("u") else "Over"), float(m.group(2))
    m = re.search(r"(\d+(\.\d)?)\s?(\+|or more)", t)
    if m:
        return "Over", float(m.group(1)) - 0.5
    if kind in YES_NO:
        return ("Under" if re.search(r"\bno\b", t) else "Over"), 0.5
    return "Over", None


def _leg(name: str, market_text: str, title: str) -> dict:
    kind = _kind(market_text)
    side, line = _line(title, kind)
    return {"player": name or None, "kind": kind, "side": side, "line": line, "odds": None,
            "text": " ".join(title.split())}


def _label(ln: str) -> bool:
    """A market line under a leg ("Receiving Yds", "Longest Reception"): short, no numbers, and a market."""
    return len(ln.split()) <= 4 and not re.search(r"\d", ln) and _kind(ln) != "other"


def _bet365(lines: list[str]) -> list[dict]:
    """bet365: "Jaxon Smith-Njigba: 90+ Rec Yards", wrapping onto further lines, then the market ("Receiving Yds")."""
    blocks, cur = [], None
    for ln in lines:
        # a leg starts "Name: ..."; the name ends in a letter, so a time ("17:33", "8:15 PM") isn't one
        if re.match(r"^.*[A-Za-z]{2}[A-Za-z.'\- ]*?[A-Za-z.]:\s*\S", ln) and not re.match(r"(?i)^\W*(wager|stake|net return|to win)", ln):
            cur = [ln]
            blocks.append(cur)
        elif cur is not None:
            cur.append(ln)
            if _label(ln):
                cur = None   # the market line ends the leg
    out = []
    for block in blocks:
        name, rest = block[0].split(":", 1)
        name = _name(name)
        words = block[1:-1] if len(block) > 1 and _label(block[-1]) else block[1:]
        title = " ".join([rest.strip(), *words])
        out.append(_leg(name, " ".join([rest, *block[1:]]), f"{name} {title}"))
    return out


def _caps(ln: str) -> bool:
    letters = re.sub(r"[^A-Za-z]", "", ln)
    return len(letters) >= 8 and sum(c.isupper() for c in letters) / len(letters) > 0.85


def _fanduel(lines: list[str]) -> list[dict]:
    """FanDuel: "Jaxon Smith-Njigba 90+ Yards" over the market in capitals ("JAXON SMITH-NJIGBA - ALT RECEIV..."), or over
    just the market for a yes/no leg ("ANY TIME TOUCHDOWN SCORER")."""
    out = []
    for i, ln in enumerate(lines):
        if not i or not _caps(ln) or _caps(lines[i - 1]):
            continue
        # the title line, the leg's own price beside it or on a line of its own between (Apple's reader)
        j, leg_odds = i - 1, None
        if ODDS.fullmatch(lines[j].strip()) and j > 0 and not _caps(lines[j - 1]):
            leg_odds, j = int(lines[j].strip()), j - 1
        title = lines[j]
        priced = re.search(r"\s([+-]\d{3,5})\s*$", title)
        if priced:
            leg_odds, title = int(priced.group(1)), title[:priced.start()].rstrip()
        m = re.match(r"^\W*([A-Z][A-Z'.\-|1 ]+?)\s+-\s+(.+)$", ln)   # "|" and "1": a misread roman suffix (I||)
        if m:
            name, market = _name(m.group(1)), m.group(2)
        elif _kind(ln) != "other":
            name, market = _name(re.split(r"\s\d", title)[0]), ln
        else:
            continue
        # the title line is the name and what the leg needs ("Rome Odunze 20+ Yards"), the bullet's marks before it
        at = title.lower().find(name.lower())
        if at > 0 and re.search(r"[A-Za-z]{2}", title[:at]):
            at = -1   # only the end of the name ("K TOWNS" → "Towns" in "Karl-Anthony Towns"): take the title's whole name
        if at >= 0:
            name, title = title[at:at + len(name)], title[at:]   # the name as the slip writes it ("AJ", not "Aj")
        else:
            # the capitals shorten it ("K TOWNS"): the title has it whole ("Karl-Anthony Towns Over 31.5")
            title = _name(title)
            name = re.split(r"(?i)\s+(?:over|under)\b|\s+\d", title)[0].strip() or name
        market = re.sub(r"^\W+|[.…]+$", "", market.split(" - ")[-1]).strip().title()
        leg = _leg(name, f"{market} {title}", title)
        leg["odds"] = leg_odds
        if leg["kind"] in YES_NO and leg["line"] == 0.5:
            leg["text"] = f"{name} {market}"
        elif re.search(r"(?i)pass(ing)? \+ r", market):
            leg["text"] = re.sub(r"(?i)\byards\b", "Passing + Rushing Yards", title)
        elif leg["kind"] == "other":
            leg["text"] = f"{title} ({market}…)"   # "Yards" alone doesn't say which: keep the slip's market
        out.append(leg)
    return out


# DraftKings' market names, longest first so "Points + Assists" wins over "Points"
DK_MARKETS = re.compile(r"(?i)\b(points\s?\+\s?rebounds\s?\+\s?assists|points\s?\+\s?rebounds|points\s?\+\s?assists|rebounds\s?\+\s?assists"
                        r"|steals\s?\+\s?blocks|three pointers made|threes made|points|rebounds|assists|steals|blocks|turnovers"
                        r"|rushing\s?\+\s?receiving yards|passing yards|rushing yards|receiving yards|receptions|passing touchdowns"
                        r"|longest reception|longest rush|anytime (?:td|touchdown) scorer|interceptions thrown|pass completions"
                        r"|shots on goal|anytime goal ?scorer)\b")   # the NHL's
# what a leg needs on a line of its own: "35+", or "Over 24.5" / "O 24.5" for a main line
DK_NEED = re.compile(r"(?i)(?<![\d.])(\d+(?:\.\d)?)\+|\b(over|under|o|u)\s?(\d+\.\d)\b")


# the same names as plain words, for a market OCR misspelt ("Ja'Marr Chase RggaiVing Yards" in a photo of the screen)
DK_PHRASES = ["points + rebounds + assists", "points + rebounds", "points + assists", "rebounds + assists", "steals + blocks",
              "three pointers made", "rushing + receiving yards", "passing yards", "rushing yards", "receiving yards",
              "passing touchdowns", "longest reception", "longest rush", "anytime td scorer", "interceptions thrown", "pass completions",
              "shots on goal", "anytime goalscorer"]
# the header's list of every leg's need, in the legs' order ("100+, 60+, 40+, 40+"): a leg whose own need OCR lost takes it
DK_NEEDS = re.compile(r"^\W*((?:\d+(?:\.\d)?\+\s*,\s*)+\d+(?:\.\d)?\+)")


def _dk_market(line: str) -> Optional[tuple]:
    """(where it starts, its name) for the DraftKings market in the line: as written, or else the market whose name the
    words are closest to, when that's close (4 letters in 5 right) and clearly closer than any other."""
    m = DK_MARKETS.search(line)
    if m:
        return m.start(), m.group(1)
    words = list(re.finditer(r"\S+", line))
    scores = {}
    for phrase in DK_PHRASES:
        n = len(phrase.split())
        for i in range(len(words) - n + 1):
            r = SequenceMatcher(None, " ".join(w.group(0) for w in words[i:i + n]).lower(), phrase).ratio()
            if r > scores.get(phrase, (0,))[0]:
                scores[phrase] = (r, words[i].start())
    ranked = sorted(scores.items(), key=lambda kv: -kv[1][0])
    if ranked and ranked[0][1][0] >= 0.78 and (len(ranked) == 1 or ranked[0][1][0] - ranked[1][1][0] >= 0.05):
        return ranked[0][1][1], ranked[0][0]
    return None


def _draftkings(lines: list[str]) -> list[dict]:
    """DraftKings: what the leg needs ("35+") on one line, beside the icons OCR reads as noise ("© @ 20+0©"), then the player
    and market on the next ("Luka Doncic Three Pointers Made"). In a photo of the screen OCR loses some of it: a misspelt
    market is still found, and a leg whose own need is lost takes it from the header's list ("100+, 60+, 40+, 40+")."""
    header = next((DK_NEEDS.match(ln) for ln in lines if DK_NEEDS.match(ln)), None)
    header_needs = re.findall(r"\d+(?:\.\d)?\+", header.group(1)) if header else []
    out = []
    marked = [_dk_market(ln) if not re.search(r"(?i)parlay|wager|paid", ln) else None for ln in lines]
    for i, ln in enumerate(lines):
        if not marked[i]:
            continue
        at, market = marked[i]
        # the player is the capitalised words right before the market; icon noise before them ("ify", "a4,", "g") is dropped
        words = ln[:at].split()
        name = []
        for w in reversed(words):
            if re.fullmatch(r"[A-Z][A-Za-z.'\-]*|[A-Z]{2,3}|(?:Jr|Sr)\.?|I{2,3}|IV", w):
                name.insert(0, w)
            elif len(name) == 1 and re.fullmatch(r"[a-z][a-z'\-]{2,}", w):   # OCR lowered the first name ("stefon Diggs")
                name.insert(0, w.capitalize())
                break
            else:
                break
        name = _name(" ".join(name))
        if not name:
            continue
        # its need: before the player on the same line (the bet slip before placing: "30+ © | Stefon Diggs Receiving
        # Yards"), on one of the two lines above (not past another leg's market), else the header's, in order
        need = None
        same = DK_NEED.findall(ln[:at].partition("|")[0]) if "|" in ln[:at] else []
        if len(same) == 1:
            plus, side_word, ou_line = same[0]
            need = f"{plus}+" if plus else f"{'Under' if side_word.lower().startswith('u') else 'Over'} {ou_line}"
        for j in (i - 1, i - 2) if need is None else ():
            if j < 0 or marked[j] or re.search(r"(?i)parlay|wager|paid", lines[j]) or DK_NEEDS.match(lines[j]):
                break
            found = DK_NEED.findall(lines[j])
            if len(found) == 1:
                plus, side_word, ou_line = found[0]
                need = f"{plus}+" if plus else f"{'Under' if side_word.lower().startswith('u') else 'Over'} {ou_line}"
                break
        if need is None and len(header_needs) > len(out):
            need = header_needs[len(out)]
        label = re.sub(r"\s+", " ", market).title().replace(" + ", " + ").replace("Td", "TD").replace(" On ", " on ")
        if need is None and _kind(label) not in YES_NO:
            continue
        out.append(_leg(name, label, " ".join(f"{name} {need or ''} {label}".split())))
    return out


# DraftKings' bet card (My Bets, and what a DraftKings share link shows): a header "4 Pick Parlay | +2800", every leg's
# player on the next line ("Ja'Marr Chase, Mike Gesicki, Tee Higgins, Stefon Diggs"), "Wager: $4.00 | To Pay: $112.00",
# then each leg as the player (after a jersey icon OCR reads as noise: "0 "1 " Lf Chase") over its market ("Anytime TD
# Scorer"). The header's list spells each name cleanly, so a leg is matched to it by surname.
DK_CARD = re.compile(r"(?i)\b(\d{1,2}) pick (?:sgp )?parlay\b")
DK_LABEL = re.compile(DK_MARKETS.pattern + r"\s*(?P<need>\d+(?:\.\d)?\+|(?:over|under|o|u)\s?\d+\.\d)?\s*$")
NAME = re.compile(r"[A-Z][A-Za-z.'\-]+(?: [A-Z][A-Za-z.'\-]+){1,3}")


def _dk_card(lines: list[str]) -> list[dict]:
    """DraftKings' bet card. A leg the picture doesn't show (a share link's preview stops after the first) comes back as just
    its player's name, kind "other", for the bettor to finish."""
    head = next((i for i, ln in enumerate(lines) if DK_CARD.search(ln)), None)
    if head is None:
        return []
    count = int(DK_CARD.search(lines[head]).group(1))
    names = []
    for ln in lines[head + 1:head + 4]:   # the list of legs' players: a line of names split by commas
        parts = [p.strip(" .") for p in ln.replace("’", "'").split(",")]
        if len(parts) >= 2 and sum(bool(NAME.fullmatch(p)) for p in parts) >= len(parts) - 1:
            names = [_name(p) for p in parts]
            break
    shown = {}
    for i in range(head + 1, len(lines)):
        m = DK_LABEL.match(re.sub(r"^(?:(?:[^\w\s]|\b\w\b)+\s*)+", "", lines[i]))   # after the leg's status circle ("O !")
        if not m:
            continue
        # the player: whichever listed name's surname is on one of the two lines above (OCR can put the jersey number, "Oo 5",
        # between), else the capitalised words at the end of the line above
        above = [lines[j].replace("’", "'") for j in (i - 1, i - 2) if j > head]
        clean = above[0] if above else ""
        who = next((n for ln in above for n in names if n.split()[-1].lower() in ln.lower()), None)
        if who is None:
            tail = NAME.findall(clean)
            who = _name(tail[-1]) if tail else None
        if not who or who in shown:
            continue
        label = re.sub(r"\s+", " ", m.group(1))
        need = (m.group("need") or "") or (DK_NEED.search(clean).group(0) if DK_NEED.search(clean) else "")
        shown[who] = _leg(who, label, " ".join(f"{who} {need} {label}".split()))
    order = names or list(shown)
    legs = [shown.get(n) or {"player": n, "kind": "other", "side": "Over", "line": None, "odds": None, "text": n} for n in order]
    legs += [leg for n, leg in shown.items() if n not in order]
    return legs if shown or len(names) == count else []


# Fanatics: "Tetairoa McMillan 50+ -230" (the price on the line, or with Apple's reader at the slip's end), then the market
FAN_LEG = re.compile(r"^\W{0,3}(?P<name>[A-Z][A-Za-z.'\- ]+?)\s+(?P<need>\d+(?:\.\d)?\+|(?:Over|Under|O|U)\s?\d+\.\d)"
                     r"(?:\s+(?P<odds>[+-]\d{3,5}))?\s*$")


def _fanatics(lines: list[str]) -> list[dict]:
    """Fanatics: the player and what he needs ("Tetairoa McMillan 50+"), his price beside it, then the market on the next
    line ("Receiving Yards", a check mark before it read as "o") and the game under that. Apple's reader lists the legs'
    prices on their own lines at the end instead: they're matched to the legs in order when there's one for each."""
    out = []
    for ln, nxt in zip(lines, lines[1:]):
        m = FAN_LEG.match(ln)
        market = re.sub(r"^\W*(?:[a-z]\s+)?", "", nxt)
        if not m or not _label(market):
            continue
        name = _name(m.group("name"))
        leg = _leg(name, market, f"{name} {m.group('need')} {market}")
        leg["odds"] = int(m.group("odds")) if m.group("odds") else None
        out.append(leg)
    if not out:
        out = _fanatics_sgp(lines)
    if out and all(leg["odds"] is None for leg in out):
        alone = [int(x.strip()) for x in lines if ODDS.fullmatch(x.strip())]
        if len(alone) == len(out):
            for leg, o in zip(out, alone):
                leg["odds"] = o
    return out


# Fanatics' same game parlay: what the leg needs on a line of its own ("1+", "Over 1.5"), its price beside it (Tesseract can
# garble it: "Over 1.5 gt E10)"), then the player and market on the next ("Karl-Anthony Towns - Three Pointers Made OU")
FAN_NEED = re.compile(r"^\W{0,3}(?P<need>\d+(?:\.\d)?\+|(?:Over|Under)\s?\d+(?:\.\d)?)(?:\s+(?P<odds>[+-]\d{3,5})|\s+\S.{0,12})?\s*$")
FAN_WHO = re.compile(r"^\W{0,3}(?P<name>[A-Z][A-Za-z.'\- ]+?)\s+[-–—]\s+(?P<market>[A-Za-z][A-Za-z +&]+?)(?:\s+OU)?\s*$")


def _fanatics_sgp(lines: list[str]) -> list[dict]:
    """Fanatics' same game parlay. Apple's reader moves the prices, and sometimes the last leg's player and market, past the
    other legs: so the needs and the players are paired in order when there are as many of each, else only where a player
    is right under a need."""
    needs = [(i, FAN_NEED.match(ln)) for i, ln in enumerate(lines) if FAN_NEED.match(ln)]
    whos = [(i, FAN_WHO.match(ln)) for i, ln in enumerate(lines) if FAN_WHO.match(ln) and _kind(FAN_WHO.match(ln).group("market")) != "other"]
    if len(needs) == len(whos):
        pairs = [(n, w) for (_, n), (_, w) in zip(needs, whos)]
    else:
        at = dict(needs)
        pairs = [(at[i - 1], w) for i, w in whos if i - 1 in at]
    out = []
    for need, who in pairs:
        name, market = _name(who.group("name")), " ".join(who.group("market").split())
        leg = _leg(name, market, f"{name} {need.group('need')} {market}")
        leg["odds"] = int(need.group("odds")) if need.group("odds") else None
        out.append(leg)
    return out


def _moneylines(lines: list[str]) -> list[dict]:
    """bet365 moneylines: "LA Lakers -575" over "Money Line" (Apple's reader may put the price on a line of its own)."""
    out = []
    for i, ln in enumerate(lines):
        if not re.fullmatch(r"(?i)\W*money ?line\W*", ln) or i == 0:
            continue
        prev = re.sub(r"(?i)\|?\s*early pay\w*.*$", "", lines[i - 1]).strip(" |")
        if ODDS.fullmatch(prev.strip()) and i > 1:   # the price alone: the team is the line above
            prev = f"{lines[i - 2]} {prev}"
        m = re.match(r"^(.*?)\s*([+-]\d{3,5})\b", prev)
        team = _name(m.group(1) if m else prev)
        if not re.search(r"[A-Za-z]{2}", team):
            continue
        odds = int(m.group(2)) if m else None
        out.append({"player": team, "kind": "ml", "side": "Over", "line": 0.0, "odds": odds,
                    "text": f"{team} moneyline" + (f" {m.group(2)}" if m else "")})
    return out


def _american(dec: float) -> int:
    return round((dec - 1) * 100) if dec >= 2 else -round(100 / (dec - 1))


def parse(text: str) -> dict:
    """The slip in bet_screens.SCHEMA's shape, from OCR text; legs it couldn't make out are simply missing."""
    text = re.sub(r"\$(\s?\d[\d,]*):(\d{2})(?!\d)", r"$\1.\2", text)   # OCR's colon for a cents point ("$33:38")
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    low = text.lower()
    fd, b365, dk = _fanduel(lines), _bet365(lines) + _moneylines(lines), _draftkings(lines)
    legs = fd if len(fd) >= len(b365) else b365
    if dk and ("draftkings" in low or len(dk) > len(legs)):
        legs = dk
    card = _dk_card(lines)
    if card and len(card) >= len(legs):
        legs = card
    fan = _fanatics(lines)
    fanatics = bool(re.search(r"fan\w{0,2}tics", low))   # Apple's reader has made the logo "Fantics"
    if fan and (fanatics or len(fan) > len(legs)):
        legs = fan
    book = "bet365" if "bet365" in low or (legs is b365 and legs) else "FanDuel" if "fanduel" in low or (legs is fd and legs) else None
    for b in ("DraftKings", "BetMGM", "Caesars", "ESPN BET", "Fanatics", "Hard Rock", "BetRivers"):
        if b.lower() in low:
            book = b
    if fanatics:
        book = "Fanatics"
    if re.search(r"\bnhl\b", low) and not re.search(r"\b(nba|nfl)\b", low):
        for leg in legs:
            leg["kind"] = HOCKEY.get(leg["kind"], leg["kind"])
    if card and legs is card or book is None and (legs is dk and legs or re.search(r"\bDK\d{12,}", text)):
        book = "DraftKings"   # its bet card never names the book; its bet id does ("ID: DK639310633167204887")
    # the bet's price: beside "Parlay" / "Single" or on the line after it (Apple's reader splits "SAME GAME PARLAY" / "+1300")
    head = next((ln if ODDS.search(ln) else nxt for ln, nxt in zip(lines, lines[1:] + [""])
                 if re.search(r"(?i)parlay|single|straight", ln) and not re.search(r"(?i)boost", ln)
                 and (ODDS.search(ln) or ODDS.fullmatch(nxt.strip()))), None)
    if head is None:
        # Fanatics: beside the leg count ("3 Leg  +204"), or on a line with only a boost's lightning bolt before it
        head = next((ln for ln in lines if re.search(r"(?i)\b\d+\s?legs?\b", ln) and ODDS.search(ln)), None) \
            or next((ln for ln in lines if re.fullmatch(r"\S{1,2}\s+[+-]\d{3,5}", ln)), None)
    odds_m = ODDS.search(head) if head else ODDS.search(text) if not any(leg["odds"] for leg in legs) else None
    stake = bonus = to_return = None
    paid: list = []   # the payout's amounts: two when a boost is shown as the old payout struck through, then the new
    money = lambda xs: [float(x.replace(",", "")) for x in xs]   # noqa: E731
    # the bet slip before placing: "Place Bet $15.00 (+$0.45)", a fee (bet protection) in brackets. Checked first: the
    # slip's promo text ("Boosted up to max $10 wager") would otherwise read as the stake
    placed = re.search(r"(?i)place bet\s*\$\s?(\d[\d,]*\.\d{2})(?:\s*\(\+\s?\$\s?(\d+\.\d{2})\))?", text)
    fee = float(placed.group(2)) if placed and placed.group(2) else None
    if placed:
        stake = float(placed.group(1).replace(",", ""))
    for i, ln in enumerate(lines):
        if placed:
            break
        if re.search(r"(?i)\b(wager|stake|bet amount)\b", ln):
            here = MONEY.findall(ln)
            amounts = here or (MONEY.findall(lines[i + 1]) if i + 1 < len(lines) else [])
            if amounts:
                stake = float(amounts[0].replace(",", ""))
                if len(amounts) > 1 and re.search(r"(?i)return|payout|to win|to pay|paid", ln):
                    paid = money(amounts[1:3])
                    to_return = paid[0]
            break
    # the payout on its own line, its amount beside it or on the next line (Apple's reader splits "Net Return" / "$110.82")
    for i, ln in enumerate(lines):
        if to_return is None and re.fullmatch(r"(?i)\W*(net return|(total )?to return|returns?|(total )?payout|potential payout|to win|to pay)\W*(\$.*)?", ln):
            amounts = MONEY.findall(ln) or (MONEY.findall(lines[i + 1]) if i + 1 < len(lines) else [])
            if amounts:
                paid = money(amounts[:2])
                to_return = paid[0]
    m = re.search(r"\$\s?(\d[\d,]*\.\d{2})\s*(bonus|free) bet", text, re.I)
    if m:
        bonus = float(m.group(1).replace(",", ""))
    teams = []
    m = re.search(r"([A-Z][A-Za-z.' ]+?)\s+(?:@|vs\.?|at)\s+([A-Z][A-Za-z.' ]+?)(?:\s+\d|\s*$)", text, re.M)
    if m:
        teams = [m.group(1).strip(), m.group(2).strip()]
    odds = int(odds_m.group(1)) if odds_m else None
    from_return = False
    if odds is None and len(legs) == 1:
        odds = legs[0]["odds"]
    elif odds is None and stake and to_return and to_return > stake:
        odds = _american(to_return / stake)   # no price shown (a boosted parlay of priced legs): what it pays says it
        from_return = True
    boost = re.search(r"(\d+(?:\.\d+)?)\s?%[\s|]*(?:parlay |profit |odds |sgp )?boost", text, re.I)
    boost_pct = float(boost.group(1)) if boost else None
    # a boost on only part of the stake: "Boosted up to max $10 wager", "$10.00 of this Bet is Boosted"
    cap_m = re.search(r"(?i)boosted up to (?:a )?max(?:imum)?\s*(?:of\s*)?\$\s?(\d+(?:\.\d{2})?)", text) \
        or re.search(r"(?i)\$\s?(\d+(?:\.\d{2})?) of this bet is boosted", text)
    boost_cap = float(cap_m.group(1)) if cap_m else None
    if stake and len(paid) == 2 and paid[1] > paid[0] > stake:
        # a boosted payout, the old one struck through ("$48.53 $54.64"): it returns the new one, the price before the boost
        # is what the old one says, and the boost is how much more profit the new one pays
        share = min(boost_cap, stake) / stake if boost_cap else 1.0   # a capped boost lifts only that part's winnings
        pct = round(((paid[1] - stake) / (paid[0] - stake) - 1) * 100 / share)
        if 1 <= pct <= 500:
            to_return, odds, from_return = paid[1], _american(paid[0] / stake), False
            boost_pct = boost_pct or float(pct)
    return {"boost": boost_pct, "boost_cap": boost_cap if boost_pct else None, "fee": fee, "odds_from_return": from_return, "no_sweat": False,
            "sportsbook": book, "bet_type": "parlay" if len(legs) > 1 else "single", "odds": odds,
            "stake": stake, "bonus_stake": bonus, "to_return": to_return, "event": {"teams": teams, "starts": None}, "legs": legs}
