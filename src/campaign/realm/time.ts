// How time runs: the only thing that differs between the live campaign, "Two Clocks" and "Time Lens".

/** What the player is looking at. */
export interface Lens {
  /** Map zoom 0 (whole realm) .. 1 (one army fills the view). */
  zoom: number;
  inBattle: boolean;
  /** Battle camera distance in metres. */
  dist: number;
  /** One of the player's battles is undecided. */
  fighting: boolean;
  /** The player's own map speed setting (1 = normal). */
  speed: number;
  /** Speed the player chose for the battle he is in (1 = real time). */
  pace: number;
}
export interface Rate {
  /** Campaign days per real second. */
  days: number;
  /** Battle seconds per real second (every battle). */
  battle: number;
}

export interface TimePolicy {
  id: 'live' | 'twoclocks' | 'timelens';
  title: string;
  /** The rule, in a sentence. */
  rule: string;
  tips: string[];
  /** Map zoom the game opens at. */
  startZoom: number;
  rate(l: Lens): Rate;
  /** Slow down by itself when something big happens while time flies. */
  brakes: boolean;
  /** The slowed-down rate while braking (default: nearly stop the realm). */
  braked?(r: Rate): Rate;
  /** Marks on the zoom scale beside the map (0 bottom .. 1 top); none = no scale. */
  scale?: [number, string][];
  /** Map speeds the player can choose from; none = no speed control. */
  speeds?: number[];
  /** Speeds for the battle the player is in. */
  paces?: number[];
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
  scale: [[1, 'days'], [0.72, 'hours'], [0.36, 'minutes'], [0, 'real time']],
  rate(l) {
    if (l.inBattle) {
      // real time in the fight; a little quicker from high above, on the way out
      const battle = 1 + 3 * smooth(365, 440, l.dist);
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

/**
 * The live campaign: zoom sets the pace of the map, from battle pace close in to a day every 5 s far out, times the
 * player's speed setting. While he commands a battle the realm goes on at battle pace.
 */
const LIVE_FAR = 0.2, LIVE_NEAR = 1 / BATTLE_DAY, LIVE_FIGHT = 0.12;
/** One exchange everywhere: a day on the map is BATTLE_DAY seconds of every battle. */
const live = (days: number): Rate => ({ days, battle: days * BATTLE_DAY });
const liveNeedle = (days: number) => Math.max(0, Math.min(1, Math.log(days / LIVE_NEAR) / Math.log(LIVE_FAR / LIVE_NEAR)));

export const liveCampaign: TimePolicy = {
  id: 'live',
  title: 'Live Campaign',
  rule: 'Zoom sets the pace, and the realm never stops. Pull back and the days go by; lean in and everything slows to battle pace. In a battle the rest of the realm marches on at that same pace, so help can arrive and towns can fall while you fight.',
  tips: [
    'Too fast or too slow? <kbd>−</kbd> and <kbd>+</kbd> change the speed of the map.',
    'Battles you are not watching are fought by your captains, and they speed up and slow down with the map.',
    'When something important happens while time flies, it slows by itself and points at it. Scroll out to wave it off.',
  ],
  startZoom: 0.3,
  brakes: true,
  scale: [[1, 'faster'], [0, 'slower']],
  speeds: [0.25, 0.5, 0.75, 1, 1.5, 2, 3],
  paces: [0.5, 1, 2, 3],
  rate(l) {
    if (l.inBattle) return live(LIVE_NEAR * l.pace);
    const days = LIVE_FAR * Math.pow(LIVE_NEAR / LIVE_FAR, Math.pow(l.zoom, 1.5));
    return live((l.fighting ? Math.min(days, LIVE_FIGHT) : days) * l.speed);
  },
  braked: (r) => live(Math.min(r.days, LIVE_NEAR)),
  describe(r, l) {
    const s = 1 / r.days;
    return {
      big: `1 day = ${s < 9.5 ? s.toFixed(1) : s.toFixed(0)} s`,
      small: l.inBattle ? 'the realm marches on' : Math.abs(r.battle - 1) < 0.15 ? 'battle pace' : l.fighting ? `your battle runs at ×${r.battle.toFixed(1)}` : '',
      needle: liveNeedle(r.days / (l.inBattle ? l.pace : l.speed)),
    };
  },
};
