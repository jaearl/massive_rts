// How time runs: the only thing that differs between "Two Clocks" and "Time Lens".

/** What the player is looking at. */
export interface Lens {
  /** Map zoom 0 (whole realm) .. 1 (one army fills the view). */
  zoom: number;
  inBattle: boolean;
  /** Battle camera distance in metres. */
  dist: number;
  /** One of the player's battles is undecided. */
  fighting: boolean;
}
export interface Rate {
  /** Campaign days per real second. */
  days: number;
  /** Battle seconds per real second (every battle). */
  battle: number;
}

export interface TimePolicy {
  id: 'twoclocks' | 'timelens';
  title: string;
  /** The rule, in a sentence. */
  rule: string;
  tips: string[];
  /** Map zoom the game opens at. */
  startZoom: number;
  rate(l: Lens): Rate;
  /** Slow down by itself when something big happens while time flies. */
  brakes: boolean;
  /** Text for the time display, plus where the needle stands (0 slow .. 1 fast). */
  describe(r: Rate, l: Lens): { big: string; small: string; needle: number };
}

const DAY = 86400;
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** A day on the map is always worth this many seconds of battle, whichever clock is in gear. */
const MAP_DAY = 5.5, BATTLE_DAY = 22, CAPTAIN = 4;

export const twoClocks: TimePolicy = {
  id: 'twoclocks',
  title: 'Two Clocks',
  rule: 'The realm never stops. On the map a day takes about 5 seconds; while you stand in a battle, the battle is in real time and the realm crawls on at a quarter of that, so help can still arrive and other towns can still fall.',
  tips: ['Battles you are not watching are fought by your captains, four times as fast while you are on the map.', 'Jump between battles with the list on the right.'],
  startZoom: 0.3,
  brakes: false,
  rate: (l) => (l.inBattle ? { days: 1 / BATTLE_DAY, battle: 1 } : { days: 1 / MAP_DAY, battle: CAPTAIN }),
  describe(r) {
    const inB = r.battle < 2;
    return { big: `1 day = ${(1 / r.days).toFixed(0)} s`, small: inB ? 'battle in real time' : 'battles at captain\'s pace ×4', needle: inB ? 0.25 : 1 };
  },
};

/** Days per second at the two ends of the map zoom, and in battle. */
const FAR = 0.55, NEAR = 0.0012, REAL = 1 / DAY;

export const timeLens: TimePolicy = {
  id: 'timelens',
  title: 'Time Lens',
  rule: 'Zoom is the speed of time. Pull back and days fly past; lean in and the whole world slows with you, until on the battlefield it is real time and the rest of the realm stands still.',
  tips: ['When something important happens while time flies, the lens slows by itself and points at it. Scroll out to wave it off.', 'Help will not reach a battle while you are down in it: pull back to let it march, and your captain holds the field meanwhile.'],
  startZoom: 0.3,
  brakes: true,
  rate(l) {
    if (l.inBattle) {
      // real time in the fight; a little quicker from high above, on the way out
      const battle = 1 + 3 * smooth(300, 430, l.dist);
      return { days: REAL * battle, battle };
    }
    const k = Math.pow(l.zoom, 1.5);
    let days = Math.exp(Math.log(FAR) * (1 - k) + Math.log(NEAR) * k);
    // a battle weighs on the lens: until it is decided, weeks cannot rush past it
    if (l.fighting) days = Math.min(days, 0.16);
    return { days, battle: 1.5 + 8.5 * smooth(0.95, 0.35, l.zoom) };
  },
  describe(r) {
    const s = r.days * DAY;
    const big = r.days > 0.095 ? `${r.days.toFixed(1)} days / second` : s > 3000 ? `${(s / 3600).toFixed(s > 36000 ? 0 : 1)} hours / second` : s > 90 ? `${Math.round(s / 60)} minutes / second` : s > 1.5 ? `${s.toFixed(0)}× real time` : 'real time';
    const needle = Math.log(s + 0.001) / Math.log(FAR * DAY);
    return { big, small: s < 1.5 ? 'the realm holds its breath' : r.battle > 1.6 ? `battles at ×${r.battle.toFixed(0)}` : '', needle: Math.max(0, Math.min(1, needle)) };
  },
};
