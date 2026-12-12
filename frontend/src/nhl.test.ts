import { describe, expect, it } from "vitest";
import { kindLeague } from "./api";
import { legLeague, EARLY_WIN } from "./bets";
import { legDesc } from "./copula";
import { decimals, effText, fmtEdge, fmtProj, isYesNo, playLabel, projCaption, unit, volLabel } from "./format";
import { leaguePath } from "./route";
import { leagueOfGame, setLeague } from "./league";
import { mlLeague, parseMlId } from "./moneyline";
import { luminance, matchupColors, teamLogo, teamsOf } from "./teams";
import { legLink } from "./slip";

const GAME = "nhl_2027_20261212_BOS_NYR";

describe("NHL markets", () => {
  it("belong to the NHL, by market or by game", () => {
    expect(["sog", "hpts", "hast", "ags"].map((k) => kindLeague(k as never))).toEqual(["nhl", "nhl", "nhl", "nhl"]);
    expect(kindLeague("pts")).toBe("nba");
    expect(kindLeague("rush")).toBe("nfl");
    expect(legLeague({ kind: "ml", gameId: GAME })).toBe("nhl");
    expect(mlLeague(GAME)).toBe("nhl");
    expect(leagueOfGame(GAME)).toBe("nhl");
    expect(parseMlId(`NYR@${GAME}`)).toEqual({ team: "NYR", gameId: GAME });
  });

  it("reads anytime goal as yes/no, the rest as counts", () => {
    expect(isYesNo("ags")).toBe(true);
    expect(playLabel("ags", "Over", 0.5)).toBe("Anytime goal");
    expect(playLabel("ags", "Under", 0.5)).toBe("No goal");
    expect(fmtProj("ags", 0.312)).toBe("31%");
    expect(projCaption("ags")).toBe("chance to score a goal");
    expect(playLabel("sog", "Over", 2.5)).toBe("Over 2.5");
    expect(fmtProj("sog", 2.84)).toBe("2.8");
    expect(decimals("hpts")).toBe(2);
    expect(unit("sog")).toBe("SOG");
    expect(volLabel("hast")).toBe("Time on ice");
    expect(effText("sog", 0.15)).toEqual(["Per 60 min", "9.00"]);
  });

  it("has no early-win token", () => {
    expect(EARLY_WIN.nhl).toBeUndefined();
  });

  it("describes a parlay leg by forward or defense, as the backend does", () => {
    expect(legDesc("sog", "LW")).toBe("sog:F");
    expect(legDesc("hast", "D")).toBe("hast:D");
  });

  it("lives under /nhl", () => {
    expect(leaguePath("nhl", "props")).toMatch(/\/nhl\/props$/);
  });

  it("knows its 32 teams and their logos", () => {
    expect(teamsOf("nhl")).toHaveLength(32);
    expect(teamLogo("NYR", "nhl", 80)).toContain("/nhl/500/nyr.png");
    expect(teamLogo("KC", "nhl")).toBeNull();
  });
});

describe("game ids", () => {
  it("give their teams as the last two parts, whatever the league", async () => {
    const { gameTeams } = await import("./league");
    expect(gameTeams(GAME)).toEqual(["BOS", "NYR"]);
    expect(gameTeams("2026_09_KC_DEN")).toEqual(["KC", "DEN"]);
    expect(gameTeams("2027_20261020_BOS_DET")).toEqual(["BOS", "DET"]);
  });
});

describe("NHL review fixes", () => {
  it("prints an edge with the market's decimals and never a signed zero", () => {
    expect(fmtEdge("hpts", 0.034)).toBe("+0.03");
    expect(fmtEdge("hast", -0.001)).toBe("0.00");
    expect(fmtEdge("sog", 0.81)).toBe("+0.8");
    expect(fmtEdge("pass", -0.02)).toBe("0.0");
  });
  it("never draws a team's half of the bar in near-white on the light theme", () => {
    setLeague("nhl");
    for (const [away, home] of [["FLA", "DET"], ["VGK", "TOR"], ["PIT", "TB"], ["TB", "VAN"], ["CHI", "CBJ"], ["BOS", "PIT"], ["OTT", "CGY"]]) {
      const [a, h] = matchupColors(away, home);
      expect(luminance(a.light)).toBeLessThan(0.8);
      expect(luminance(h.light)).toBeLessThan(0.8);
      expect(h.light).not.toBe(a.light);
      expect(h.dark).not.toBe(a.dark);
    }
  });
  it("falls back to the book's page for the leg's own league", () => {
    expect(legLink({ link: null, eventLink: null, book: "DraftKings", gameId: GAME }, "")).toContain("/hockey/nhl");
    expect(legLink({ link: null, eventLink: null, book: "FanDuel", gameId: "2026_14_KC_DEN" }, "")).toContain("/nfl");
    expect(legLink({ link: null, eventLink: null, book: "BetMGM", gameId: GAME }, "")).toBe("https://sports.betmgm.com");
  });
});
