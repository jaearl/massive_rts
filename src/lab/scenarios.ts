// Ready-made situations for testing army control without playing 20 minutes of economy first.
// Every scenario is deterministic for a given seed and options, so A/B runs compare like with like.

import { AIController, AIParams, ROLE_WAVE } from '../core/ai';
import { BT, UNIT_TYPE_COUNT } from '../core/config';
import { Sim, planLine } from '../core/sim';
import type { Battalion } from '../core/sim';
import { formArmy } from '../core/tactics';
import { rng } from '../core/terrain';

export type Opts = Record<string, number>;

export interface Setup {
  sim: Sim;
  /** AI per team (null = that team is scripted or passive). */
  ais: (AIController | null)[];
  /** Called every AI tick (2 s) for scripted behaviour. */
  script?: (sim: Sim) => void;
  /** Ends the run early with an outcome. */
  done?: (sim: Sim) => string | null;
  /** The keep the scenario is about (siege / defend), for surround metrics. */
  keep?: number;
}

export interface Scenario {
  name: string;
  about: string;
  /** Which team's AI is under test (A/B swaps its params). */
  focus: number;
  /** Seconds of game time before the run is cut off. */
  duration: number;
  /** Default options, overridable with --opt key=value. */
  opts: Opts;
  setup(seed: number, o: Opts, params: Partial<AIParams>[]): Setup;
  /** One number to rank variants by (higher is better for the focus team), plus what it means. */
  score: { about: string; fn: (m: Record<string, number>) => number };
}

/** Typical AI army make-up (share of battalions per unit type). */
const MIX = [0.28, 0.26, 0.26, 0.14, 0.06];

/** Battalion counts per type for an army of n battalions. */
export function composition(n: number, mix = MIX) {
  const sum = mix.reduce((a, b) => a + b, 0);
  const out = mix.map((m) => Math.floor((n * m) / sum));
  let left = n - out.reduce((a, b) => a + b, 0);
  for (let k = 0; left > 0; k = (k + 1) % UNIT_TYPE_COUNT, left--) out[k]++;
  return out;
}

/** Full battalions standing in a battle line at (x,z) facing (fx,fz), already formed up. */
export function spawnArmy(w: Sim, team: number, comp: number[], x: number, z: number, fx: number, fz: number, width = 300) {
  const bats: Battalion[] = [];
  const t = w.teams[team];
  for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
    for (let i = 0; i < comp[ty]; i++) {
      const b = w.createBattalion(team, ty, x, z, fx, fz);
      b.count = w.batSize(ty);
      b.forming = false;
      t.typeCount[ty] += b.count;
      bats.push(b);
    }
  }
  // place them where a battle line would put them (teleport, no walking)
  formArmy(w, bats, x, z, fx, fz, width, false, (bs, x0, z0, x1, z1) => {
    for (const p of planLine(bs, x0, z0, x1, z1)) {
      const b = p.b;
      b.ax = b.tx = b.ox = b.cx = p.x;
      b.az = b.tz = b.oz = b.cz = p.z;
      b.dx = b.odx = p.fx; b.dz = b.odz = p.fz;
      b.width = p.width;
    }
  });
  for (const b of bats) { b.mode = 'idle'; b.moving = false; }
  return bats;
}

/** Finish a team's main base: n producer/farm buildings plus some towers, all complete. */
export function buildOut(w: Sim, team: number, n: number, towers: number) {
  const t = w.teams[team];
  const kinds = [BT.Farm, BT.Barracks, BT.PikeHall, BT.Range, BT.Farm, BT.Stable, BT.Farm, BT.Workshop];
  let placed = 0, tw = 0;
  t.layout.forEach((s, i) => {
    if (s.used !== -1 || s.base !== 0) return;
    let type = -1;
    if (s.kind === 'tower') { if (tw < towers) { type = BT.Tower; tw++; } }
    else if (placed < n) type = kinds[placed++ % kinds.length];
    if (type < 0) return;
    const b = w.placeBuilding(t, type, i, t.bases[0]);
    b.progress = 1;
    b.hp = b.maxHp;
  });
}

function makeAIs(w: Sim, params: Partial<AIParams>[]) {
  return [0, 1].map((i) => new AIController(w, i, 1, params[i] ?? {}));
}

/** Mid-game start: the clock is past the opening so the AI's timing gates behave as in a real match. */
function midGame(seed: number, o: Opts) {
  const w = new Sim({ popCap: o.pop ?? 20000, seed });
  w.time = o.start ?? 900;
  w.econ = !!o.econ;
  for (const t of w.teams) t.gold = o.econ ? 3000 : 0;
  return w;
}

/** Small per-seed variation so different seeds test different situations. */
function jitter(seed: number) {
  const r = rng(seed * 977 + 13);
  return (amp: number) => (r() * 2 - 1) * amp;
}

const keepDown = (w: Sim, keep: number) => (!w.buildings[keep].alive ? 'keep destroyed' : null);

export const SCENARIOS: Record<string, Scenario> = {
  siege: {
    name: 'siege',
    about: 'AI wave (team 0) attacks a built-up enemy base with towers and a home guard (team 1 AI defends).',
    focus: 0,
    duration: 360,
    opts: { army: 36, def: 20, towers: 6, buildings: 28, dist: 280, angle: 0 },
    setup(seed, o, params) {
      const w = midGame(seed, o);
      const j = jitter(seed);
      const foe = w.teams[1];
      buildOut(w, 1, o.buildings, o.towers);
      const kb = w.buildings[foe.keep];
      // defenders in front of the base
      spawnArmy(w, 1, composition(o.def), foe.rallyX, foe.rallyZ, foe.fdx, foe.fdz, 220);
      // attackers on the approach (towards the map centre, turned by `angle` degrees plus seed jitter)
      const a = Math.atan2(foe.fdz, foe.fdx) + ((o.angle + j(25)) * Math.PI) / 180;
      const ax = kb.x + Math.cos(a) * o.dist, az = kb.z + Math.sin(a) * o.dist;
      const atk = spawnArmy(w, 0, composition(o.army), ax, az, kb.x - ax, kb.z - az, 300);
      const ais = makeAIs(w, params);
      ais[0].commitWave(atk);
      return { sim: w, ais, keep: kb.id, done: (s) => keepDown(s, kb.id) };
    },
    score: {
      about: 'keep taken (+100, +up to 50 for speed) + 60 x (defender losses - attacker losses)',
      fn: (m) => (m.keepDown ? 100 + 50 * (1 - m.keepTime / 360) : 0) + 60 * ((m.lossFrac1 ?? 0) - (m.lossFrac0 ?? 0)),
    },
  },

  field: {
    name: 'field',
    about: 'Two equal AI armies meet in open ground. Use --vs to pit params A against B (sides swapped per seed).',
    focus: 0,
    duration: 240,
    opts: { army: 30, gap: 220, mix1: -1 },
    setup(seed, o, params) {
      const w = midGame(seed, o);
      const j = jitter(seed);
      const a = Math.PI * 0.25 + j(0.3); // across the diagonal between the two bases
      const h = o.gap / 2;
      const cx = j(60), cz = j(60);
      const ux = Math.cos(a), uz = Math.sin(a);
      // team 0 comes from its own base's side (-x,+z), team 1 from the other
      const x0 = cx - ux * h, z0 = cz + uz * h, x1 = cx + ux * h, z1 = cz - uz * h;
      const A = spawnArmy(w, 0, composition(o.army), x0, z0, x1 - x0, z1 - z0);
      const B = spawnArmy(w, 1, composition(o.army), x1, z1, x0 - x1, z0 - z1);
      const ais = makeAIs(w, params);
      ais[0].commitWave(A);
      ais[1].commitWave(B);
      return {
        sim: w, ais,
        done: (s) => {
          const n0 = s.teamBattalions(0).filter((b) => b.tag === ROLE_WAVE).length, n1 = s.teamBattalions(1).filter((b) => b.tag === ROLE_WAVE).length;
          if (!n0 && !n1) return 'both armies gone or withdrawn';
          if (!n0) return 'team 0 army gone or withdrawn';
          if (!n1) return 'team 1 army gone or withdrawn';
          return null;
        },
      };
    },
    score: {
      about: '100 x (share of own army left - share of enemy army left)',
      fn: (m) => 100 * ((1 - (m.lossFrac0 ?? 0)) - (1 - (m.lossFrac1 ?? 0))),
    },
  },

  defend: {
    name: 'defend',
    about: 'Team 1 AI holds its base against a scripted attack (team 0 marches on the keep); part of its army starts out in the field.',
    focus: 1,
    duration: 300,
    opts: { army: 18, def: 16, away: 12, towers: 5, buildings: 24, dist: 300 },
    setup(seed, o, params) {
      const w = midGame(seed, o);
      const j = jitter(seed);
      const foe = w.teams[1];
      buildOut(w, 1, o.buildings, o.towers);
      const kb = w.buildings[foe.keep];
      spawnArmy(w, 1, composition(o.def), foe.rallyX, foe.rallyZ, foe.fdx, foe.fdz, 220);
      // the attack comes in from a flank, not the front door
      const a = Math.atan2(foe.fdz, foe.fdx) + (j(1) > 0 ? 1 : -1) * (0.9 + j(0.3));
      const ax = kb.x + Math.cos(a) * o.dist, az = kb.z + Math.sin(a) * o.dist;
      const atk = spawnArmy(w, 0, composition(o.army), ax, az, kb.x - ax, kb.z - az, 300);
      for (const b of atk) b.tag = 900; // scripted, not the team 0 AI's
      const ais: (AIController | null)[] = [null, new AIController(w, 1, 1, params[1] ?? {})];
      // the rest of team 1's army is out in the field towards the enemy
      if (o.away > 0) {
        const fx = -foe.fdx, fz = -foe.fdz;
        const bx = foe.baseX - fx * 330, bz = foe.baseZ - fz * 330;
        const away = spawnArmy(w, 1, composition(o.away), bx, bz, -fx, -fz);
        ais[1]!.commitWave(away);
      }
      let last = -99;
      return {
        sim: w, ais, keep: kb.id,
        script: (s) => {
          // dumb attacker: re-issue a line attack on the keep every 20 s
          if (s.time - last < 20) return;
          last = s.time;
          const bats = s.teamBattalions(0);
          if (!bats.length) return;
          let cx = 0, cz = 0;
          for (const b of bats) { cx += b.cx; cz += b.cz; }
          cx /= bats.length; cz /= bats.length;
          formArmy(s, bats, kb.x, kb.z, kb.x - cx, kb.z - cz, 300, true);
        },
        done: (s) => keepDown(s, kb.id) ?? (!s.teamBattalions(0).length ? 'attack beaten off' : null),
      };
    },
    score: {
      about: 'keep held (+100) + 60 x (attacker losses - own losses)',
      fn: (m) => (m.keepDown ? 0 : 100) + 60 * ((m.lossFrac0 ?? 0) - (m.lossFrac1 ?? 0)),
    },
  },

  match: {
    name: 'match',
    about: 'A whole game from the start, AI vs AI. Slow (about a minute each); use --vs for A against B.',
    focus: 0,
    duration: 45 * 60,
    opts: { pop: 20000 },
    setup(seed, o, params) {
      const w = new Sim({ popCap: o.pop, seed });
      const ais = makeAIs(w, params);
      return { sim: w, ais, done: (s) => (s.winner >= 0 ? `team ${s.winner} wins` : null) };
    },
    score: {
      about: '100 for a win, -100 for a loss, else 50 x army-strength lead',
      fn: (m) => (m.winner === 0 ? 100 : m.winner === 1 ? -100 : 50 * Math.tanh(((m.endStr0 ?? 0) - (m.endStr1 ?? 0)) / ((m.endStr0 ?? 0) + (m.endStr1 ?? 0) + 1) * 3)),
    },
  },
};

/** Unit types, for printing. */
export const TYPE_LETTER = ['P', 'S', 'A', 'C', 'K'];

