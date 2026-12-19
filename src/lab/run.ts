// Runs one scenario to the end (or step by step, for the viewer), recording metrics, the AI's
// decision trace and, optionally, a replay.

import { AIParams, AIShape, AITrace, ROLE_WAVE } from '../core/ai';
import { TICK } from '../core/config';
import type { Battalion, Sim } from '../core/sim';
import { Opts, SCENARIOS, Scenario, Setup } from './scenarios';

export interface RunSpec {
  scenario: string;
  seed: number;
  /** Scenario option overrides. */
  opts?: Opts;
  /** AI params per team. */
  ai?: Partial<AIParams>[];
  /** Record replay frames every this many seconds (0 = no replay). */
  frameEvery?: number;
  /** Cut-off override (s of game time). */
  duration?: number;
  /** Label for tables (e.g. 'A' or 'B'). */
  label?: string;
}

/** A replay frame. Battalions: BAT_FIELDS numbers each; buildings: BLD_FIELDS each. */
export interface Frame { t: number; b: number[]; g: number[]; v: number[]; s: AIShape[]; }
export const BAT_FIELDS = 14; // id team type count ax az dx dz frontage depth state tag ox oz (ordered destination)
export const BLD_FIELDS = 7; // id team type x z hpFrac progress
export interface Sample { t: number; str: number[]; n: number[]; idle: number[]; fight: number[]; cover: number; }

export interface Result {
  spec: RunSpec;
  outcome: string;
  /** Game seconds simulated. */
  time: number;
  metrics: Record<string, number>;
  score: number;
  trace: AITrace[];
  samples: Sample[];
  frames?: Frame[];
  /** Wall-clock ms spent, and the slowest tick. */
  ms: number;
  maxTickMs: number;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** How much of the circle round (x,z) the battalions cover, in degrees (360 = fully surrounded). */
export function coverage(bats: Battalion[], x: number, z: number, maxR: number) {
  const angs: number[] = [];
  for (const b of bats) {
    const d = Math.hypot(b.cx - x, b.cz - z);
    if (d < maxR && d > 1) angs.push(Math.atan2(b.cz - z, b.cx - x));
  }
  if (angs.length < 2) return 0;
  angs.sort((a, b) => a - b);
  let gap = angs[0] + Math.PI * 2 - angs[angs.length - 1];
  for (let i = 1; i < angs.length; i++) gap = Math.max(gap, angs[i] - angs[i - 1]);
  return Math.round(360 - (gap * 180) / Math.PI);
}

export class Run {
  readonly sc: Scenario;
  readonly setup: Setup;
  readonly sim: Sim;
  readonly duration: number;
  outcome: string | null = null;
  trace: AITrace[] = [];
  samples: Sample[] = [];
  frames: Frame[] = [];
  private start: number[];
  private nextSample = 0;
  private nextFrame = 0;
  private aiTimer = 0;
  private t0: number;
  private ms = 0;
  maxTickMs = 0;
  private m: Record<string, number> = {};
  private idleAcc = [0, 0];
  private waveSamples = [0, 0];
  private coverAcc = 0;
  private coverN = 0;

  constructor(readonly spec: RunSpec) {
    const sc = SCENARIOS[spec.scenario];
    if (!sc) throw new Error(`unknown scenario '${spec.scenario}' (have: ${Object.keys(SCENARIOS).join(', ')})`);
    this.sc = sc;
    const opts = { ...sc.opts, ...(spec.opts ?? {}) };
    this.setup = sc.setup(spec.seed, opts, spec.ai ?? []);
    this.sim = this.setup.sim;
    this.t0 = this.sim.time;
    this.duration = spec.duration ?? sc.duration;
    // trace times are relative to the scenario start
    const rel = (e: AITrace): AITrace => ({ ...e, t: r1(e.t - this.t0) });
    for (const ai of this.setup.ais) if (ai) {
      for (const e of ai.trace) this.trace.push(rel(e)); // decisions made during setup
      ai.onTrace = (e) => this.trace.push(rel(e));
    }
    this.start = [0, 1].map((t) => this.sim.strength(this.sim.teamBattalions(t)));
    this.sample();
    if (spec.frameEvery) this.frame();
  }

  get elapsed() { return this.sim.time - this.t0; }
  get done() { return this.outcome !== null; }

  /** Advance n ticks (stops early when the run ends). */
  step(n = 1) {
    const w = this.sim;
    for (let i = 0; i < n && !this.outcome; i++) {
      const a = performance.now();
      w.step();
      w.events.length = 0;
      this.aiTimer += TICK;
      for (const ai of this.setup.ais) ai?.update(TICK);
      if (this.aiTimer >= 2) { this.aiTimer -= 2; this.setup.script?.(w); }
      const dt = performance.now() - a;
      this.ms += dt;
      if (this.elapsed > 1) this.maxTickMs = Math.max(this.maxTickMs, dt);
      if (this.elapsed >= this.nextSample) this.sample();
      if (this.spec.frameEvery && this.elapsed >= this.nextFrame) this.frame();
      const end = this.setup.done?.(w) ?? (w.winner >= 0 ? `team ${w.winner} wins` : null);
      if (end) this.finish(end);
      else if (this.elapsed >= this.duration) this.finish('time up');
    }
  }

  runToEnd() {
    while (!this.outcome) this.step(200);
    return this.result();
  }

  private sample() {
    const w = this.sim;
    this.nextSample = Math.floor(this.elapsed) + 1;
    const s: Sample = { t: r1(this.elapsed), str: [], n: [], idle: [], fight: [], cover: 0 };
    for (let t = 0; t < 2; t++) {
      const bats = w.teamBattalions(t);
      s.str.push(Math.round(w.strength(bats)));
      s.n.push(bats.length);
      // of the attacking wave: how much stands idle (not walking, not fighting), and how much is fighting
      const wave = bats.filter((b) => b.tag === ROLE_WAVE);
      const ws = w.strength(wave) || 1;
      const idle = w.strength(wave.filter((b) => b.mode === 'idle' && b.engageBat < 0 && b.engageBld < 0 && b.melee < 0)) / ws;
      const fight = w.strength(wave.filter((b) => b.engageBat >= 0 || b.engageBld >= 0 || b.melee >= 0)) / ws;
      s.idle.push(r1(idle * 100) / 100);
      s.fight.push(r1(fight * 100) / 100);
      if (wave.length) { this.idleAcc[t] += idle; this.waveSamples[t]++; }
    }
    if (this.setup.keep !== undefined) {
      const k = w.buildings[this.setup.keep];
      const atk = 1 - w.teams[k.team].id;
      s.cover = coverage(w.teamBattalions(atk).filter((b) => b.tag === ROLE_WAVE || b.tag === 900), k.x, k.z, 260);
      if (k.alive) {
        this.m.maxCover = Math.max(this.m.maxCover ?? 0, s.cover);
        const near = w.teamBattalions(atk).some((b) => Math.hypot(b.cx - k.x, b.cz - k.z) < 140);
        if (near) { this.coverAcc += s.cover; this.coverN++; }
      }
    }
    this.samples.push(s);
  }

  private frame() {
    this.nextFrame = this.elapsed + (this.spec.frameEvery ?? 1);
    this.frames.push(this.snapshot());
  }

  /** The current state as a replay frame. */
  snapshot(): Frame {
    const w = this.sim;
    const b: number[] = [];
    for (const x of w.batList) {
      if (!x.count) continue;
      const st = (x.mode === 'idle' ? 0 : x.mode === 'move' ? 1 : 2) | (x.engageBat >= 0 ? 4 : 0) | (x.engageBld >= 0 ? 8 : 0) | (x.melee >= 0 ? 16 : 0);
      b.push(x.id, x.team, x.type, x.count, r1(x.ax), r1(x.az), Math.round(x.dx * 100) / 100, Math.round(x.dz * 100) / 100, r1(x.frontage), r1(x.depth), st, x.tag, r1(x.ox), r1(x.oz));
    }
    const g: number[] = [];
    for (const x of w.buildings) if (x.alive) g.push(x.id, x.team, x.type, r1(x.x), r1(x.z), Math.round((x.hp / x.maxHp) * 100) / 100, Math.round(x.progress * 100) / 100);
    const shapes: AIShape[] = [];
    for (const ai of this.setup.ais) if (ai) shapes.push(...ai.debugShapes());
    return { t: r1(this.elapsed), b, g, v: w.villages.map((v) => v.owner), s: shapes };
  }

  private finish(outcome: string) {
    this.outcome = outcome;
    this.sample();
    if (this.spec.frameEvery) this.frame();
  }

  result(): Result {
    const w = this.sim, m = this.m;
    m.time = r1(this.elapsed);
    for (let t = 0; t < 2; t++) {
      const end = w.strength(w.teamBattalions(t));
      m['endStr' + t] = Math.round(end);
      m['lossFrac' + t] = this.start[t] ? Math.round((1 - end / this.start[t]) * 100) / 100 : 0;
      m['idle' + t] = this.waveSamples[t] ? Math.round((this.idleAcc[t] / this.waveSamples[t]) * 100) / 100 : 0;
      m['kills' + t] = w.teams[t].kills;
    }
    m.winner = w.winner;
    if (this.setup.keep !== undefined) {
      const k = w.buildings[this.setup.keep];
      m.keepDown = k.alive ? 0 : 1;
      m.keepTime = k.alive ? this.duration : m.time;
      m.keepHp = Math.round((k.alive ? k.hp / k.maxHp : 0) * 100) / 100;
      m.cover = this.coverN ? Math.round(this.coverAcc / this.coverN) : 0;
      m.maxCover = m.maxCover ?? 0;
    }
    const ai = this.setup.ais[this.sc.focus];
    if (ai) { m.sieges = ai.sieges; m.pushes = ai.pushes; }
    const at = this.trace.find((e) => e.team === this.sc.focus && e.kind === 'assault');
    if (at) m.assaultAt = at.t;
    m.retreats = this.trace.filter((e) => e.team === this.sc.focus && e.kind === 'retreat').length;
    return {
      spec: this.spec, outcome: this.outcome ?? 'running', time: m.time, metrics: { ...m },
      score: Math.round(this.sc.score.fn(m) * 10) / 10, trace: this.trace, samples: this.samples,
      frames: this.spec.frameEvery ? this.frames : undefined, ms: Math.round(this.ms), maxTickMs: r1(this.maxTickMs),
    };
  }
}

export function runSpec(spec: RunSpec): Result {
  return new Run(spec).runToEnd();
}
