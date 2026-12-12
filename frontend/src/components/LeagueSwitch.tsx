import { useLeague } from "../LeagueContext";
import { LEAGUES, LEAGUE_NAME, type League } from "../league";
import { prefetchLeague } from "../slateQueries";
import { LeagueIcon } from "./icons";
import Menu, { MenuItem } from "./Menu";

const OPTIONS: [League, string][] = LEAGUES.map((l) => [l, LEAGUE_NAME[l]]);

/** The switch between the NFL, NBA and NHL sides of the app: a small menu in the top bar. */
export default function LeagueSwitch() {
  const { league, setLeague } = useLeague();
  const [, label] = OPTIONS.find(([l]) => l === league)!;
  // reaching for the switch: make sure the other leagues are ready (the page already fetched them once idle; this catches
  // a switch made before that, or after their data went stale)
  const warm = () => LEAGUES.filter((l) => l !== league).forEach(prefetchLeague);
  return (
    <span className="league-switch" onPointerEnter={warm} onFocus={warm}>
      <Menu label={<><LeagueIcon league={league} />{label}</>} ariaLabel={`League: ${label}`}>
        {(close) => OPTIONS.map(([l, name]) => (
          <MenuItem key={l} on={league === l} onClick={() => { close(); if (league !== l) setLeague(l); }}>
            <span className="with-icon"><LeagueIcon league={l} />{name}</span>
          </MenuItem>
        ))}
      </Menu>
    </span>
  );
}
