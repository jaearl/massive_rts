// One battle: a battlefield cut to fit its place, the real battalion simulation, a captain per side, routs and retreats.
// Runs headless; a watched battle also drives the visual Soldiers.
import { BT, HALF, RANK_KILLS, TICK, UNIT_STATS, UT } from '../../core/config';
import { Battalion, Builder, Building, Obstacle, Sim, planLine } from '../../core/sim';
import { Gear, WALL_RANKS, climbs, mount } from '../../core/siege';
import { WALL_PARTS, WallRing, wrapAngle } from '../../core/walls';
import type { Soldiers } from '../../core/soldiers';
import { LineSink, centroid, formArmy } from '../../core/tactics';
import { breakUp } from '../../core/morale';
import { Captain } from './captain';
import { rng, type Terrain } from '../../core/terrain';
import type { Piles } from '../../core/piles';
import { fieldTerrain, groundName } from './field';
import type { P2, Place } from './map';
import { Field, LOOKS, Lot, Need, TownPlan, WALL_R, over, townPlan } from './streets';
export { WALL_R } from './streets';
import { AT_ONCE, Built, CHURCH, Harm, MARKET, Siege, WORKS } from './town';

/** A battalion as the campaign knows it. */
export interface Unit {
  type: number; count: number; kills: number; rank: number;
  /** The town that raised it and keeps it supplied (none: undefined). */
  home?: number;
  /** Heart in the men, 0 to 1 (undefined: 1). */
  morale?: number;
}

export interface Force {
  /** Army id, or GARRISON for a town's own men. */
  id: number;
  name: string;
  units: Unit[];
  /** Direction the force comes from (unit vector, from the battle outwards). */
  from: P2;
}
export const GARRISON = -1;
/** Battalions trained in a town and waiting there for an army. */
export const MUSTER = -100;
/** The battalion in training, on the practice yard. */
export const DRILL = -200;
/** A group of battalions at rest by a visited town: an army, or the MUSTER. */
export interface Camp { id: number; units: Unit[]; }
/** What an obstacle is. */
export const COTTAGE = 0, TOWNHOUSE = 1, MARKETPLACE = 2, CHAPEL = 3, YARD = 4, TENT = 5, RACK = 6, RAMSHED = 7, TOWERYARD = 8, TIMBER = 9, FIRE = 10, GARDEN = 11, WELL = 12, PEN = 13, CROFT = 14, BAILEY = 15;
/** What it takes to bring each of them down, in the measure of buildings. */
const TOUGH = [520, 900, 600, 3000];
interface Shown { b: Battalion; u: Unit; camp: number; x: number; z: number; leaving: '' | 'home' | 'off'; }

export interface BattleSpec {
  id: number; seed: number; place: Place; title: string;
  /** Which side (0/1) defends. */
  defender: number;
  /** A town is being assaulted. */
  assault: boolean;
  forces: [Force[], Force[]];
  /** Nobody is fighting: somebody came down to look at a town or an army. The town's gate faces this way. */
  visit?: P2;
  /** The town is under siege: its men are on the walls, the enemy lies before it, nobody strikes yet. */
  siege?: boolean;
  /** What the attackers have built for the assault, by kind (see Gear). */
  gear?: number[];
  /** The army being visited is on the march (across the field, along `visit`). */
  march?: boolean;
  /** The town as it stands, and which town it is (every town keeps its own street plan). */
  built?: Built;
  plan?: number;
  /** The ground, if it has been made already. */
  terrain?: Terrain;
}
/** Where the town stands on a field whose front faces `axis`. */
export const townOn = (axis: P2): P2 => ({ x: -axis.x * 170, z: -axis.z * 170 });
/** How much ground each work needs, and how far from the market it likes to be (the market itself is in the street). */
let needs: Need[] | null = null;
const NEEDS = () => needs ??= WORKS.map(({ type: t }) => (t === MARKET ? { like: -1, w: 10, d: 10 } : t === CHURCH ? { like: 60, w: 1, d: 1 } : t === BT.Farm ? { like: 112, w: 22, d: 11 } : { like: 78, w: 16, d: 15 }));
/** Workshops and stables are this much bigger than in the main game, where everything is a little small. */
const WORK_SIZE = 1.45, KEEP_SIZE = 1.7;

export const POP = 10000;
/** Full battalion sizes used everywhere in the campaign. */
export const BAT_SIZE = UNIT_STATS.map((s) => s.batSize * 2);

interface P2like { l: number; f: number; }
export interface Site { x: number; z: number; r: number; /** How high the work has got (m), for cranes. */ h?: number; }

class Side {
  /** Strength and men that ever took part. */
  brought = 0; men = 0;
  routing = false; routT = 0;
  /** Going because they were told to, not because they broke. */
  orderly = false;
  /** Battalions that left the field, by force. */
  escaped = new Map<number, Unit[]>();
  forces: Force[] = [];
}

const weight = (type: number, n: number) => UNIT_STATS[type].cost * n;

export class Battle {
  readonly sim: Sim;
  readonly sides = [new Side(), new Side()];
  readonly captains: Captain[];
  readonly defender: number;
  /** Centre of the assaulted town (null = open field). */
  readonly town: P2 | null = null;
  readonly ground: string;
  over = false;
  winner = -1;
  reason = '';
  /** Visual soldiers while somebody is watching. */
  view: Soldiers | null = null;
  /** The dead left on the field when the player last looked away, and the time then. */
  grave: { piles: Piles; time: number } | null = null;
  /** Interpolation between the last two ticks. */
  alpha = 0;
  /** CPU ms per tick, smoothed. */
  ms = 0;
  private acc = 0;
  private owner = new Map<number, number>();
  private homes = new Map<number, number | undefined>();
  private slots = new Map<string, number>();
  private check = 0;
  /** Townspeople about their business (visits only): they walk the streets between the house plots. */
  private folk: { b: Builder; /** The corner they are going to, and the one before. */ n: number; was: number; wait: number; site: Site | null; x: number; z: number; near: boolean; /** Fetching something from the pile of materials. */ fetch: number; /** Off on some business of their own (as a site), until then. */ till: number }[] = [];
  /** Where something is being built or mended right now. */
  sites: Site[] = [];
  /** The besiegers' carpenters. */
  private crew: { b: Builder; from: P2; to: P2; wait: number; back: boolean }[] = [];
  private keep: Building | null = null;
  private plots: Obstacle[] = [];
  private lots: (P2 & { yaw: number; node: number })[] = [];
  private works: (Building | Obstacle)[] = [];
  private towers: Building[] = [];
  /** Whether a castle guards the place (else the church is its heart), and how far it reaches towards the enemy. */
  private castle = false;
  front = 60;
  /** From the middle of the town to the main gate, and to where the ground before the walls is clear right across. */
  private gate = WALL_R;
  private apron = WALL_R;
  /** Things to tell the player ("The garrison breaks!"). */
  news: { text: string; side: number; arrival: boolean; /** One battalion: no more than a hint on the spot. */ small?: boolean }[] = [];

  constructor(readonly spec: BattleSpec) {
    this.defender = spec.defender;
    const axis = spec.visit ?? spec.forces[1 - this.defender][0].from;
    if (spec.assault) this.town = townOn(axis);
    const bases: (P2 | null)[] = [null, null];
    if (this.town) bases[this.defender] = this.town;
    this.ground = groundName(spec.place, spec.assault);
    const terrain = spec.terrain ?? fieldTerrain({ seed: spec.seed, place: spec.place, axis, town: this.town });
    const w = this.sim = new Sim({ popCap: POP, seed: spec.seed, terrain, bases });
    w.econ = false;
    w.merging = !spec.visit;
    w.nerve = !spec.visit;
    w.refuge = (b) => this.refuge(b);
    w.builders.length = 0;
    if (this.town) {
      w.townTeam = this.defender;
      this.castle = !!spec.built?.castle;
      this.planTown(spec.plan ?? 99);
      this.develop(spec.built ?? { homes: 20, works: 2, towers: 1, towerWork: 0, wall: 0, pop: 1000 });
      // prepared ground, stakes and parapets: defenders are harder to hurt, in a fortress most of all
      const t = w.teams[this.defender];
      for (let k = 0; k < t.mods.hp.length; k++) { t.mods.hp[k] = 1.12 + this.towers.length * 0.035; t.mods.arrowTaken[k] = 0.8; }
      w.truce = !!spec.siege;
      w.grit[this.defender] = w.ring ? 0.72 : 0.85; // their own homes behind them
    }
    for (let s = 0; s < 2; s++) for (const f of spec.forces[s]) this.deploy(f, s, true);
    if (spec.gear && this.town) { this.hand(); this.pitch(this.sides[1 - this.defender].men); }
    this.captains = [new Captain(this, 0), new Captain(this, 1)];
  }

  private plan!: TownPlan;
  /** Corners of the street plan on the field, the ones in use, and the way to each job from everywhere. */
  private corners: P2[] = [];
  private used = new Set<number>();
  private ways = new Map<number, Int16Array>();
  /** The street corner nearest to a place (people live only where the town has got to). */
  private corner(p: P2) {
    let k = 0, bd = Infinity;
    for (const i of this.used) { const q = this.corners[i], d = Math.hypot(q.x - p.x, q.z - p.z); if (d < bd) { bd = d; k = i; } }
    return k;
  }
  /** From every corner, the next one on the way to this one. */
  private wayTo(goal: number) {
    let w = this.ways.get(goal);
    if (w) return w;
    if (this.ways.size > 60) this.ways.clear();
    this.ways.set(goal, w = new Int16Array(this.corners.length).fill(-1));
    w[goal] = goal;
    for (let q = [goal]; q.length;) { const on: number[] = []; for (const k of q) for (const j of this.plan.nodes[k].next) if (w[j] < 0 && this.used.has(j)) { w[j] = k; on.push(j); } q = on; }
    return w;
  }
  /** A street has come into use, all the way back to the keep. */
  private wear(k: number) {
    const N = this.plan.nodes, T = this.sim.trod;
    for (; k >= 0 && !this.used.has(k); k = N[k].up) {
      this.used.add(k);
      for (const j of N[k].next) if (this.used.has(j)) {
        const p = this.corners[k], q = this.corners[j], n = Math.ceil(Math.hypot(q.x - p.x, q.z - p.z) / 1.6), r = Math.min(N[k].track, N[j].track);
        for (let i = 0; i <= n; i++) T.push({ x: p.x + ((q.x - p.x) * i) / n, z: p.z + ((q.z - p.z) * i) / n, r, k: 1 });
      }
      this.ways.clear();
    }
  }
  private stroll(dt: number) {
    const rnd = this.sim.random;
    const go = (b: Builder, x: number, z: number, pace: number) => {
      const dx = x - b.x, dz = z - b.z, d = Math.hypot(dx, dz);
      if (d <= pace) return true;
      b.x += (dx / d) * pace; b.z += (dz / d) * pace; b.dx = dx / d; b.dz = dz / d; b.state = 'walk';
      return false;
    };
    this.folk.forEach((f) => {
      const b = f.b, pace = (f.site ? 2.3 : 1.5) * dt;
      b.px = b.x; b.pz = b.z;
      if (f.near) {
        // a while at work, then off to the pile for more timber or stone
        const q = f.site!, pile = f.fetch === 1, o = pile ? pileOf(q) : f;
        if (f.till && this.sim.time > f.till) { f.site = null; f.near = false; f.till = 0; b.load = 0; return; }
        if (!go(b, o.x, o.z, pace)) return;
        if (pile) { b.state = 'idle'; if ((f.wait -= dt) <= 0) { f.fetch = 2; b.load = 1; } return; }
        if (f.fetch === 2) { f.fetch = 0; b.load = 0; f.wait = 5 + rnd() * 7; }
        b.state = 'build';
        const dx = q.x - b.x, dz = q.z - b.z, d = Math.hypot(dx, dz) || 1; b.dx = dx / d; b.dz = dz / d;
        if (!f.till && (f.wait -= dt) <= 0) { f.fetch = 1; f.wait = 1.2; }
        return;
      }
      if (f.wait > 0) { f.wait -= dt; b.state = 'idle'; return; }
      const p = this.corners[f.n];
      if (!go(b, p.x, p.z, pace)) return;
      if (f.site) {
        // the next corner towards the job
        const to = this.wayTo(this.corner(f.site))[f.n];
        if (to < 0 || to === f.n) f.near = true; else f.n = to;
        return;
      }
      if (rnd() < 0.25) f.wait = 2 + rnd() * 9;
      // the fields, the market, the well: everybody has something to do
      if (b.load !== 2 && rnd() < 0.16) {
        const C = rnd() < 0.45 && this.land.length ? this.land : this.chores, q = C[Math.floor(rnd() * C.length)] ?? this.land[0] ?? { ...this.town!, r: 3 }, a = rnd() * 6.28, r = q.r * (0.75 + rnd() * 0.4);
        if (Math.hypot(q.x - b.x, q.z - b.z) < 130) { f.site = q; f.near = false; f.fetch = 0; f.x = q.x + Math.sin(a) * r; f.z = q.z + Math.cos(a) * r; f.till = this.sim.time + 25 + rnd() * 40; if (rnd() < 0.4) b.load = 3; return; }
      }
      const on = this.plan.nodes[f.n].next.filter((k) => this.used.has(k) && k !== f.was), k = on.length ? on[Math.floor(rnd() * on.length)] : f.was;
      f.was = f.n; f.n = k;
    });
    // carpenters in the siege camp carry timber to whatever is being made
    for (const q of this.crew) {
      const b = q.b, o = q.back ? q.from : q.to;
      b.px = b.x; b.pz = b.z;
      if (!go(b, o.x, o.z, 2 * dt)) continue;
      b.state = q.back ? 'idle' : 'build';
      if (!q.back) { const dx = q.from.x - q.to.x, dz = q.from.z - q.to.z, d = Math.hypot(dx, dz) || 1; b.dx = -dx / d; b.dz = -dz / d; }
      if ((q.wait -= dt) > 0) continue;
      q.back = !q.back; b.load = q.back ? 0 : 1; q.wait = q.back ? 1.5 : 5 + rnd() * 6;
    }
    this.sim.builders = [...this.folk, ...this.crew].map((f) => f.b);
  }
  /** Where people go about their business: fields, stalls, the well. */
  private chores: Site[] = [];

  /** Town defenders with walls around them: archers and half the foot up on the wall walk, the rest a little way behind the gate. `now`: they are there already. */
  manWalls(bats: Battalion[], d: P2, sink: LineSink, now = false) {
    const t = this.town!, w = this.sim, r = w.ring!, line = (bs: Battalion[], q: number, wide: number) => { if (bs.length) sink(bs, t.x + d.x * q + d.z * wide / 2, t.z + d.z * q - d.x * wide / 2, t.x + d.x * q - d.z * wide / 2, t.z + d.z * q + d.x * wide / 2); };
    const whole = r.parts.filter((p) => p.alive).length > WALL_PARTS / 2, foot = bats.filter((b) => b.type === UT.Pike || b.type === UT.Sword), arch = bats.filter((b) => b.type === UT.Archer);
    if (!whole) { line(arch, this.front + 20, 76); line(foot, this.front, 124); line(bats.filter((b) => !climbs(b)), -62, 120); return; }
    const half = foot.sort((p, q) => Number(q.aloft) - Number(p.aloft)).slice(0, foot.length >> 1), a0 = r.angle(t.x + d.x * 200, t.z + d.z * 200);
    // from the main gate outwards, on both sides at once
    const spots: number[] = [], size = (b: Battalion) => Math.ceil(b.count / WALL_RANKS) * 1.15 + 5, ups = [...arch, ...half];
    let L = 0, R = 0;
    ups.forEach((b, i) => { const s = size(b); if (!i) { spots.push(0); L = R = s / 2; } else if (R <= L) { spots.push(R + s / 2); R += s; } else { spots.push(-L - s / 2); L += s; } });
    if (Math.max(L, R) > r.r * 3) { const k = (r.r * 3) / Math.max(L, R); spots.forEach((_, i) => { spots[i] *= k; }); }
    // nobody changes places who does not have to
    if (!now) { const at = (b: Battalion) => wrapAngle((b.aloft ? b.wa : r.angle(b.cx, b.cz)) - a0); ups.sort((p, q) => at(p) - at(q)); spots.sort((p, q) => p - q); }
    ups.forEach((b, i) => { const a = a0 + spots[i] / r.r; if (!now) w.orderPost(b, a); else { w.orderPost(b, a); if (b.post === b.post) mount(w, b, b.post); b.mode = 'idle'; } });
    line(foot.filter((b) => !half.includes(b)), this.gate - 30, 112);
    line(bats.filter((b) => !climbs(b)), -62, 120);
  }
  /** Give out the ladders, rams and towers: one thing to a battalion, the biggest first. */
  private hand() {
    const gear = this.spec.gear!;
    const foot = this.sim.batList.filter((b) => b.team !== this.defender && !b.gear && (b.type === UT.Pike || b.type === UT.Sword)).sort((p, q) => q.count - p.count);
    for (const [g, want] of [[Gear.Ram, UT.Pike], [Gear.Tower, UT.Sword], [Gear.Ladders, UT.Sword]] as [Gear, number][]) for (let n = gear[g]; n > 0 && foot.length; n--) {
      const k = Math.max(0, foot.findIndex((b) => b.type === want));
      foot.splice(k, 1)[0].gear = g;
      gear[g]--;
    }
  }

  /** Lay out the streets: where every work and every house will stand one day. The same town always gets the same plan. */
  private planTown(plan: number) {
    const R = this.town!, t = this.sim.teams[this.defender], P = this.plan = townPlan(plan, this.castle, NEEDS()), w = this.sim;
    this.gate = P.line.c[0][1]; this.apron = Math.max(...P.line.v.filter(([l]) => Math.abs(l) < 125).map(([, f]) => f));
    const at = (o: P2like) => ({ x: R.x - t.fdz * o.l + t.fdx * o.f, z: R.z + t.fdx * o.l + t.fdz * o.f });
    const yaw = (face: number) => { const l = Math.sin(face), f = Math.cos(face); return Math.atan2(-t.fdz * l + t.fdx * f, t.fdx * l + t.fdz * f); };
    const lot = (o: Lot) => ({ ...at(o), yaw: yaw(o.face), node: o.node }), church = lot(P.church);
    this.corners = P.nodes.map(at);
    this.lots = P.works.map((o, k) => (WORKS[k].type === CHURCH ? church : lot(o)));
    this.plots = P.houses.map((o) => ({ ...at(o), radius: Math.min(...LOOKS[o.look]) / 2, long: Math.max(...LOOKS[o.look]), yaw: yaw(o.face), turned: o.look === 3, kind: COTTAGE, look: o.look, built: 0, hp: 1, fire: 0, tough: TOUGH[COTTAGE] }));
    this.strips = P.crofts.map((o) => ({ ...lot(o), w: o.w, d: o.d, use: o.use, house: P.houses.indexOf(o.house), until: P.houses.findIndex((h) => h !== o.house && Math.abs(h.l - o.l) < 20 && Math.abs(h.f - o.f) < 20 && over(o, h.l, h.f, 3)), o: null as Obstacle | null })).sort((p, q) => p.house - q.house);
    this.wells = P.wells.map((o) => ({ o: { ...at(o), radius: 0, yaw: yaw(o.face), kind: WELL, built: 1, hp: 1, fire: 0, tough: 90 }, cost: o.cost }));
    this.fields = P.fields.map((o) => ({ ...at(o), yaw: yaw(o.face), w: o.w, d: o.d, crop: o.crop, f: o })).filter((q) => {
      // only where a plough can go
      let lo = Infinity, hi = -Infinity, wood = 0;
      for (const [u, v] of [[0, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]]) { const c = Math.cos(q.yaw), s = Math.sin(q.yaw), a = (u * q.w) / 2, b = (v * q.d) / 2, x = q.x + a * c + b * s, z = q.z - a * s + b * c, h = w.terrain.height(x, z); lo = Math.min(lo, h); hi = Math.max(hi, h); wood = Math.max(wood, w.terrain.forestAt(x, z)); if (Math.max(Math.abs(x), Math.abs(z)) > HALF + 25) return false; }
      return lo > 0.5 && hi - lo < 9 && wood < 0.3;
    });
    // the heart of the place: a castle at the edge, or the church by the market
    const keep = w.buildings.find((b) => b.type === BT.Keep && b.team === this.defender)!, home = this.castle ? lot(P.castle!) : church;
    this.keep = keep; keep.x = home.x; keep.z = home.z; keep.fx = Math.sin(home.yaw); keep.fz = Math.cos(home.yaw);
    if (this.castle) { keep.size = KEEP_SIZE; keep.x -= keep.fx * 4; keep.z -= keep.fz * 4; this.wear(home.node); w.trod.push({ x: home.x, z: home.z, r: 19, k: 0.75 }); w.obstacles.push({ x: home.x, z: home.z, radius: 0, yaw: home.yaw, kind: BAILEY, built: 1, hp: 1, fire: 0 }); w.court = { x: home.x, z: home.z, fx: Math.sin(home.yaw), fz: Math.cos(home.yaw), h: 22, gate: 7.4 }; }
    else { keep.size = 1.2; keep.look = 0; keep.atkCd = Infinity; this.wear(home.node); }
    // the road people came by
    this.wear(P.gates[0]); this.wear(P.gates[1]);
  }

  private strips: (P2 & { yaw: number; w: number; d: number; use: number; house: number; /** The house that will be built on it (-1: none). */ until: number; o: Obstacle | null })[] = [];
  private fields: (P2 & { yaw: number; w: number; d: number; crop: number; f: Field; /** The fence (and trees) of an orchard or paddock. */ o?: Obstacle | null })[] = [];
  private tilled = '';
  /** Which fields are worked: more people, more land; what has been built on is no field any more. */
  private till(g: Built) {
    const key = `${this.begun}|${g.wall > 0}|${Math.floor(g.works)}|${Math.floor(g.pop / 400)}`;
    if (key === this.tilled) return;
    this.tilled = key;
    const P = this.plan, w = this.sim, H = P.houses.slice(0, this.begun), W = P.works.slice(0, Math.ceil(g.works)), most = 20 + g.pop / 70;
    w.crops = [];
    this.land = [];
    let big = 0;
    const lanes = [...this.used].map((k) => P.nodes[k]); // a garden gives way to a street run through it
    for (const q of this.fields) {
      const f = q.f, d = P.line.rim(f.l, f.f), R = Math.hypot(f.w, f.d) / 2;
      const used = !(!!f.inner !== (g.wall > 0 && d < 0) || (!f.inner && big++ >= most) || (g.wall > 0 && !f.inner && Math.abs(d) < R + 7) || H.some((h) => Math.abs(h.l - f.l) < R + 8 && Math.abs(h.f - f.f) < R + 8 && over(f, h.l, h.f, f.inner ? 4.5 : 6)) || W.some((h) => over(f, h.l, h.f, 10)) || over(f, P.church.l, P.church.f, 18) || (!!f.inner && lanes.some((n) => over(f, n.l, n.f, n.half + 2))));
      if (q.crop >= 4) {
        // an orchard or a paddock: a fence all round, and trees or a pen in it
        if (used && !q.o) w.obstacles.push(q.o = { x: q.x, z: q.z, radius: 0, yaw: q.yaw, kind: CROFT, look: q.crop - 1, built: 1, hp: 1, fire: 0, long: q.w, deep: q.d });
        else if (!used && q.o) { const o = q.o; w.obstacles = w.obstacles.filter((p) => p !== o); q.o = null; }
      }
      if (!used) continue;
      if (q.crop < 4) w.crops.push({ x: q.x, z: q.z, yaw: q.yaw, w: q.w, d: q.d, crop: q.crop });
      this.land.push({ x: q.x, z: q.z, r: Math.min(q.w, q.d) * 0.4 });
    }
    for (const q of this.strips) {
      if (q.house < this.begun) { if (q.use < 2) w.crops.push({ x: q.x, z: q.z, yaw: q.yaw, w: q.w - 0.8, d: q.d - 0.8, crop: q.use ? 0 : 3 }); continue; }
      // inside the walls the plots are marked out long before anyone builds on them, and dug as gardens meanwhile
      if (g.wall <= 0 || q.house > this.begun + 120 || !this.sim.ring?.inside(q.x, q.z)) continue;
      const h = (q.house * 0.618) % 1;
      if (h < 0.8) w.crops.push({ x: q.x, z: q.z, yaw: q.yaw, w: q.w - 1.2, d: q.d - 1.2, crop: h < 0.35 ? 3 : h < 0.6 ? 0 : 1 });
    }
  }
  private land: Site[] = [];

  private begun = 0;
  private wells: { o: Obstacle; cost: number }[] = [];
  private dug = 0;
  private fenced = 0;
  /** Bring what stands on the field in line with how far the town has come. Called again and again while somebody looks on. */
  develop(g: Built) {
    const w = this.sim, t = w.teams[this.defender], R = this.town!, sites: Site[] = [];
    const part = (v: number) => Math.max(0, Math.min(1, v)), harm = g.harm ?? {}, busy = new Set(g.mending ?? []);
    // houses, from the middle outwards; later the oldest ones are rebuilt bigger
    for (let k = 0; k < this.plots.length && k < g.homes; k++) {
      const o = this.plots[k], up = part((g.homes - 90 - k * 1.5 - ((k * 0.618) % 1) * 34) / 4); // some can afford it sooner than others
      if (k >= this.begun) {
        const h = this.plan.houses[k], deep = LOOKS[h.look][1] / 2;
        w.obstacles.push(o); this.begun = k + 1;
        if (Math.abs(h.l) < 70 && h.f < this.gate) this.front = Math.max(this.front, Math.min(this.gate - 8, h.f + 14));
        this.wear(h.node);
        w.trod.push({ x: o.x + Math.sin(o.yaw) * deep, z: o.z + Math.cos(o.yaw) * deep, r: 1.6, k: 0.8 });
      }
      o.kind = up > 0 ? TOWNHOUSE : COTTAGE;
      o.built = up > 0 ? up : part((g.homes - k) / AT_ONCE);
      o.tough = TOUGH[o.kind];
      const q = this.hurt(o, harm['h' + k], busy.has('h' + k));
      if (o.built < 1 || q) sites.push({ x: o.x, z: o.z, r: Math.max(...LOOKS[o.look ?? 0]) / 2 + 0.6 });
    }
    for (; this.dug < this.wells.length && this.begun && this.wells[this.dug].cost < this.plan.houses[this.begun - 1].cost; this.dug++) { const o = this.wells[this.dug].o; w.obstacles.push(o); this.chores.push({ x: o.x, z: o.z, r: 1.7 }); }
    for (; this.fenced < this.strips.length && this.strips[this.fenced].house < this.begun; this.fenced++) {
      const q = this.strips[this.fenced];
      w.obstacles.push(q.o = { x: q.x, z: q.z, radius: 0, yaw: q.yaw, kind: CROFT, look: q.use, built: 1, hp: 1, fire: 0, long: q.w, deep: q.d });
      if (q.use === 2 && q.w > 5 && q.until < 0) w.obstacles.push({ x: q.x - Math.sin(q.yaw) * (q.d / 2 - 3), z: q.z - Math.cos(q.yaw) * (q.d / 2 - 3), radius: 0, yaw: q.yaw, kind: PEN, built: 1, hp: 1, fire: 0, tough: 90 });
      if (this.fenced % 3 === 0) this.chores.push({ x: q.x, z: q.z, r: 1.6 });
    }
    for (const q of this.strips) if (q.o && q.until >= 0 && q.until < this.begun) q.o.look = -1;
    // works
    for (let k = 0; k < g.works; k++) {
      const type = WORKS[k].type, p = this.lots[k], done = part(g.works - k);
      let b = this.works[k];
      if (!b) {
        if (type === CHURCH && !this.castle) { this.works[k] = b = this.keep!; }
        else if (type < 0) { b = { x: p.x, z: p.z, radius: type === CHURCH ? 4.4 : 4, long: type === CHURCH ? 32 : undefined, yaw: p.yaw, kind: type === MARKET ? MARKETPLACE : CHAPEL, built: 0, hp: 1, fire: 0, tough: TOUGH[type === MARKET ? MARKETPLACE : CHAPEL] }; w.obstacles.push(b); }
        else { b = w.placeBuilding(t, type, -1, t.bases[0]); b.x = p.x; b.z = p.z; b.fx = Math.sin(p.yaw); b.fz = Math.cos(p.yaw); b.size = WORK_SIZE; b.maxHp *= 2.5; b.hp = b.maxHp; }
        this.works[k] = b;
        { const f = this.plan.works[k]; if (type !== CHURCH && Math.abs(f.l) < 80 && f.f < this.gate) this.front = Math.max(this.front, Math.min(this.gate - 8, f.f + 18)); }
        this.wear(p.node);
        if (type === MARKET) for (const m of this.plan.market) { const N = this.plan.nodes; for (const j of N[m].next) if (N[j].half > 3.2) for (let i = 0; i < 4; i++) w.trod.push({ x: this.corners[m].x + ((this.corners[j].x - this.corners[m].x) * i) / 8, z: this.corners[m].z + ((this.corners[j].z - this.corners[m].z) * i) / 8, r: N[m].half - 1, k: 1 }); }
        else if (type !== CHURCH) w.trod.push({ x: p.x, z: p.z, r: 7.5, k: type === BT.Farm ? 0.6 : 0.9 });
        if (type === BT.Farm || type === MARKET) this.chores.push({ x: p.x, z: p.z, r: type === MARKET ? 5.4 : 8 });
      }
      if (b === this.keep) { this.keep.look = done; if (done < 1) sites.push({ x: p.x, z: p.z, r: 11, h: 9 }); continue; }
      let q = false;
      if ('built' in b) { b.built = done; q = this.hurt(b, harm['w' + k], busy.has('w' + k)); } else { b.progress = done; q = this.hurt(b, harm['w' + k], busy.has('w' + k)); }
      if (done < 1 || q) sites.push({ x: p.x, z: p.z, r: type === CHURCH ? 11 : type === MARKET ? 5.2 : 8, h: type === CHURCH ? 9 : 5 });
    }
    // walls, piece by piece
    if (g.wall > 0) {
      const first = !w.ring, ring = w.ring ?? w.raiseWalls(t.id, R.x, R.z, this.plan.line, t.fdx, t.fdz), n = g.wall * WALL_PARTS;
      if (first) { for (const k of this.plan.gates) this.wear(k); ring.open = !!this.spec.visit && !this.spec.siege; ring.gaps = ring.breaches = WALL_PARTS; for (const q of ring.parts) q.alive = false; }
      for (let i = 0; i < WALL_PARTS; i++) {
        // two crews at a time
        const k = WallRing.nth(i), done = part(n / 2 - Math.floor(i / 2) + 1e-9), q = ring.parts[k];
        if (ring.raised[k] !== 1) {
          ring.raised[k] = done;
          if (done >= 1) { q.alive = true; ring.gaps--; ring.breaches--; } else if (done > 0) { const a = ring.angleOf(k); for (const l of [-4, 4]) sites.push({ ...ring.point(a, ring.r - 3, l), r: 2.2, h: l < 0 ? 7 : 0 }); }
        }
        if (ring.raised[k] === 1) {
          const h = harm['p' + k], b = q as Building;
          if (h?.down) { if (b.alive) { b.alive = false; ring.breaches++; } ring.mend[k] = h.v; } else { if (!b.alive) { b.alive = true; ring.breaches--; } ring.mend[k] = -1; b.hp = b.maxHp * (h?.v ?? 1); }
          if (busy.has('p' + k)) { const a = ring.angleOf(k); for (const l of [-4, 4]) sites.push({ ...ring.point(a, ring.r - 3, l), r: 2.2, h: l < 0 ? 7 : 0 }); }
        }
      }
    }
    // towers flank the main gate first; the wall will run through them
    for (let k = 0; k < g.towers + (g.towerWork > 0 ? 1 : 0); k++) {
      let b = this.towers[k];
      if (!b) {
        const a = (k % 2 ? -1 : 1) * (Math.floor(k / 2) * 2 + 1.5) * ((Math.PI * 2) / WALL_PARTS), [q, c] = this.plan.line.at(a, 0.5);
        b = this.towers[k] = w.placeBuilding(t, BT.Tower, -1, t.bases[0]);
        b.x = R.x + t.fdx * c - t.fdz * q; b.z = R.z + t.fdz * c + t.fdx * q; b.maxHp *= 3; b.hp = b.maxHp;
      }
      b.progress = k < g.towers ? 1 : g.towerWork;
      const q = k < g.towers && this.hurt(b, harm['t' + k], busy.has('t' + k));
      if (k >= g.towers || q) sites.push({ x: b.x, z: b.z, r: 3.6, h: 9 });
    }
    this.till(g);
    if (this.keep && this.hurt(this.keep, harm.k0, busy.has('k0'))) sites.push({ x: this.keep.x, z: this.keep.z, r: 12, h: 9 });
    // crews stay at a site for as long as it is the same one
    this.sites = sites.map((q) => this.sites.find((o) => o.x === q.x && o.z === q.z) ?? q);
    w.crews = this.sites;
    if (!this.spec.visit) return;
    const first = !this.folk.length;
    const people = Math.min(150, Math.round(14 + g.pop / 65));
    while (this.folk.length < people) {
      const n = [...this.used][Math.floor(w.random() * this.used.size)], p = this.corners[n];
      this.folk.push({ b: new Builder(this.folk.length, this.defender, 0, p.x, p.z), n, was: n, wait: w.random() * 6, site: null, x: 0, z: 0, near: false, fetch: 0, till: 0 });
      if (this.folk.length % 11 === 5) this.folk[this.folk.length - 1].b.load = 2; // carters
    }
    // three to a site: whoever is nearest and free takes the job, and keeps it until it is done
    for (const f of this.folk) if (f.site && !f.till && !this.sites.includes(f.site)) { f.site = null; f.near = false; f.wait = 0; f.fetch = 0; f.b.load = 0; }
    let free = Math.floor(this.folk.length * 0.8) - this.folk.filter((f) => f.site || f.b.load === 2).length;
    for (const q of this.sites) for (let have = this.folk.filter((f) => f.site === q).length; have < 3 && free > 0; have++, free--) {
      let best = null, bd = Infinity;
      for (const f of this.folk) if (!f.site && f.b.load !== 2) { const d = Math.hypot(f.b.x - q.x, f.b.z - q.z); if (d < bd) { bd = d; best = f; } }
      if (!best) break;
      const a = have * 2.1 + q.x;
      best.site = q; best.near = false; best.fetch = 0; best.wait = 3 + w.random() * 6; best.x = q.x + Math.sin(a) * q.r; best.z = q.z + Math.cos(a) * q.r;
      // already at work when somebody comes to look; and along the wall it is a short walk to the next stretch
      if (first) { best.b.x = best.b.px = best.x; best.b.z = best.b.pz = best.z; }
      best.near = first || (bd < 34 && !!w.ring && w.ring.rim(q.x, q.z) > -8 && w.ring.rim(best.b.x, best.b.z) > -14);
      if (best.near) best.n = this.corner(q);
    }
  }
  /** Put the damage on a thing; true while somebody works on it. */
  private hurt(o: Obstacle | Building, h: Harm[string] | undefined, busy: boolean) {
    if ('type' in o) {
      o.alive = !h?.down || (busy && h.v > 0.04);
      if (h?.down) { o.progress = h.v; o.hp = o.maxHp; } else if (h) o.hp = o.maxHp * h.v; else if (this.spec.visit) o.hp = o.maxHp;
    } else { o.hp = h ? (h.down ? 0 : h.v) : 1; o.mend = busy ? h!.v : undefined; }
    return busy;
  }
  /** What is broken now, for the town to remember. */
  wreckage(): Harm {
    const out: Harm = {}, r = this.sim.ring;
    const was = this.spec.built?.harm ?? {};
    const note = (k: string, v: number, down: boolean) => { if (was[k]?.down && (down || v < 1)) { out[k] = { v: Math.min(v, was[k].v), down: true }; return; } if (down || v < 0.97) out[k] = { v: down ? 0 : v, down }; };
    for (let k = 0; k < this.begun; k++) if (this.plots[k].built > 0.3) note('h' + k, this.plots[k].hp, this.plots[k].hp <= 0);
    this.works.forEach((b, k) => { if ('built' in b) { if (b.built >= 1) note('w' + k, b.hp, b.hp <= 0); } else if (b === this.keep) return; else if (b.done || !b.alive) note('w' + k, b.hp / b.maxHp, !b.alive); else if (was['w' + k]) out['w' + k] = was['w' + k]; });
    this.towers.forEach((b, k) => { if (b.done || !b.alive) note('t' + k, b.hp / b.maxHp, !b.alive); else if (was['t' + k]) out['t' + k] = was['t' + k]; });
    if (this.keep) note('k0', this.keep.hp / this.keep.maxHp, !this.keep.alive);
    if (r) r.parts.forEach((p, k) => { if (r.raised[k] === 1) note('p' + k, (p as Building).hp / (p as Building).maxHp, !p.alive); });
    return out;
  }

  private tents = 0;
  private made = '';
  /** A place in the siege lines: `r` out from the middle of the town, `l` sideways. */
  private line(r: number, l: number) { const t = this.town!, d = this.axis; return { x: t.x + d.x * r - d.z * l, z: t.z + d.z * r + d.x * l }; }
  private get axis() { return this.spec.visit ?? this.spec.forces[1 - this.defender][0].from; }
  private put(kind: number, r: number, l: number, built = 1, turn = 0, radius = 0) { const d = this.axis, o: Obstacle = { ...this.line(r, l), radius, yaw: Math.atan2(-d.x, -d.z) + turn, kind, built, hp: 1, fire: 0 }; this.sim.obstacles.push(o); return o; }
  /** Tents and fires for so many men. */
  private pitch(men: number) {
    for (const n = Math.min(44, 6 + Math.round(men / 70)); this.tents < n; this.tents++) {
      const k = this.tents, row = Math.floor(k / 11), l = ((k % 11) - 5) * 13 + (row % 2) * 5;
      const o = this.put(TENT, WALL_R + 157 + row * 13, l, 1, ((k * 0.37) % 1 - 0.5) * 0.5, 2);
      o.tough = 90; o.team = 1 - this.defender;
      if (k % 5 === 2) this.put(FIRE, WALL_R + 151 + row * 13, l + 6);
    }
  }
  /** The besiegers' camp: tents and fires, timber, and the gear they have made or are making. */
  camp(s: Siege, men: number) {
    const w = this.sim, put = this.put.bind(this), at = this.line.bind(this);
    this.pitch(men);
    const key = `${s.gear.join()}|${s.queue.join()}`;
    if (this.made !== key) {
      this.made = key;
      w.obstacles = w.obstacles.filter((o) => o.kind < RACK || o.kind >= FIRE);
      const kinds = [0, RACK, RAMSHED, TOWERYARD], x = [0, 0, 0, 0];
      for (const g of [1, 2, 3]) for (let n = 0; n < s.gear[g]; n++) put(kinds[g], WALL_R + 101 + (g === 1 ? Math.floor(n / 4) * 8 : 0), g === 1 ? -58 + (x[1]++ % 4) * 11 : g === 2 ? 8 + x[2]++ * 10 : 34 + x[3]++ * 13);
      this.job = null; this.crew = this.crew.slice(0, 0);
      if (s.queue.length) {
        const g = s.queue[0], l = g === 1 ? -58 + (x[1] % 4) * 11 : g === 2 ? 8 + x[2] * 10 : 34 + x[3] * 13, r = WALL_R + 101 + (g === 1 ? Math.floor(x[1] / 4) * 8 : 0);
        this.job = put(kinds[g], r, l, 0.05);
        for (const s2 of [-1, 1]) put(TIMBER, WALL_R + 116, l + s2 * 7, 1, s2 * 0.3);
        for (let i = 0; i < 9; i++) {
          const a = i * 0.7, q = this.job, from = at(WALL_R + 114, l + (i % 2 ? 6 : -6) + (i % 3) - 1);
          const to = { x: q.x + Math.sin(a) * (g === 3 ? 4 : 2.6), z: q.z + Math.cos(a) * (g === 3 ? 4 : 2.6) }, b = new Builder(900 + i, 1 - this.defender, 0, to.x, to.z);
          this.crew.push({ b, from, to, wait: 1 + i * 0.8, back: false });
        }
      }
    }
    if (this.job) this.job.built = Math.max(0.05, s.work);
  }
  private job: Obstacle | null = null;

  /** Put battalions straight into a line, ready formed. */
  private stand: LineSink = (bs, x0, z0, x1, z1) => {
    const clamp = (v: number) => Math.max(-HALF + 4, Math.min(HALF - 4, v));
    for (const p of planLine(bs, x0, z0, x1, z1)) {
      const b = p.b;
      b.ax = b.tx = b.ox = b.cx = clamp(p.x);
      b.az = b.tz = b.oz = b.cz = clamp(p.z);
      b.dx = b.odx = p.fx; b.dz = b.odz = p.fz;
      b.width = p.width; b.mode = 'idle';
    }
  };

  /** Put a force on the field: in line at the start, or marching on at the edge it comes from. */
  deploy(f: Force, side: number, initial: boolean) {
    const w = this.sim, S = this.sides[side], team = w.teams[side];
    const bats: Battalion[] = [];
    for (const u of f.units) {
      if (u.count <= 0) continue;
      const b = w.createBattalion(side, u.type, 0, 0, 0, 1);
      b.count = u.count; b.kills = u.kills; b.rank = u.rank; b.forming = false; b.tag = f.id; b.start = u.count; b.morale = Math.max(0.3, u.morale ?? 1);
      team.typeCount[u.type] += u.count;
      this.owner.set(b.id, f.id); this.homes.set(b.id, u.home);
      S.brought += weight(u.type, u.count); S.men += u.count;
      bats.push(b);
    }
    S.forces.push({ ...f, units: [] });
    if (!bats.length) return;
    const d = f.from;
    const stand = this.stand;
    const clamp = (v: number) => Math.max(-HALF + 4, Math.min(HALF - 4, v));
    // several forces on one road line up beside each other
    const key = `${side}:${Math.round(Math.atan2(d.z, d.x) * 1.3)}`, k = this.slots.get(key) ?? 0;
    this.slots.set(key, k + 1);
    const lat = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 110;
    const garrison = f.id === GARRISON, home = !!this.town && side === this.defender;
    let x: number, z: number;
    if (home && initial && garrison && w.ring) {
      const o = this.spec.visit ?? this.spec.forces[1 - side][0].from;
      this.manWalls(bats, o, stand, true);
      return;
    }
    if (home && initial) {
      // town defenders stand before the gate, relief armies a little to the side of the garrison
      const o = this.spec.visit ?? this.spec.forces[1 - side][0].from, at = this.spec.visit && !this.spec.siege, r = garrison ? this.front : w.ring ? (at ? this.apron + 52 : 46) : this.front + 24, sd = garrison ? 0 : w.ring && !at ? 24 : 40;
      x = this.town!.x + o.x * r - o.z * sd; z = this.town!.z + o.z * r + o.x * sd;
    } else {
      const r = this.spec.siege ? 45 : this.spec.visit ? (this.spec.march ? -190 : 0) : initial ? (this.town ? 112 : 88) : HALF - 42;
      x = d.x * r - d.z * lat; z = d.z * r + d.x * lat;
    }
    const lim = HALF - 25;
    x = Math.max(-lim, Math.min(lim, x)); z = Math.max(-lim, Math.min(lim, z));
    const face = this.spec.visit && !this.spec.siege && !home ? d : home && initial ? this.spec.visit ?? this.spec.forces[1 - side][0].from : { x: -d.x, z: -d.z };
    formArmy(w, bats, x, z, face.x, face.z, home && initial && w.ring ? 110 : Math.min(260, 80 + bats.length * 14), false, stand);
    if (this.spec.march) for (const b of bats) {
      b.pace = 3.1 / UNIT_STATS[b.type].speed; // everybody keeps step with the slowest foot
      w.orderMove(b, b.ax + d.x * 400, b.az + d.z * 400, d.x, d.z);
    }
    if (!initial && this.spec.gear && side !== this.defender) this.hand(); // there are ladders left for them
    if (!initial) {
      // march on towards the fight and form up; captain or player takes it from there
      formArmy(w, bats, d.x * 120, d.z * 120, -d.x, -d.z, 200, true);
      this.news.push({ text: `${f.name} arrives from the ${compass(d)}`, side, arrival: true });
    }
  }

  /** Battalions resting by a visited town, and the recruits still gathering. */
  private shown: Shown[] = [];
  private camps: number[] = [];
  /** The practice yard outside the gate of a visited town (an obstacle nobody bumps into). */
  yard: Obstacle | null = null;
  private door = 0;
  /**
   * Bring the battalions by a visited town in line with who is really there. `ready`: they have been here a while.
   * Otherwise recruits step out of the houses, an army that arrives marches up the road, and one that sets off marches away.
   */
  encamp(camps: Camp[], ready = false) {
    const w = this.sim, t = this.town!, d = this.spec.visit!, team = w.teams[this.defender], far = { x: d.x * (HALF - 42), z: d.z * (HALF - 42) };
    if (!this.yard && camps.some((c) => c.id === DRILL)) {
      let u = 1;
      while (this.plan.line.rim(-122 * u, 147 * u) < 40 && u < 1.4) u += 0.02;
      this.yard = { x: t.x + d.x * 147 * u + d.z * 122 * u, z: t.z + d.z * 147 * u - d.x * 122 * u, radius: 0, yaw: Math.atan2(d.x, d.z), kind: YARD, built: 1, hp: 1, fire: 0 } as Obstacle;
      w.obstacles.push(this.yard);
    }
    const known = new Set(this.camps), moved = new Set<number>(), gone = this.camps.filter((id) => !camps.some((c) => c.id === id));
    this.camps = this.camps.filter((id) => !gone.includes(id));
    for (const c of camps) if (!known.has(c.id)) this.camps.push(c.id);
    for (const l of this.shown) {
      if (l.leaving) continue;
      const c = camps.find((q) => q.units.includes(l.u));
      if (c) {
        if (c.id !== l.camp) { 
          if (c.id === MUSTER) { const p = this.slotAt(this.slot()); l.x = p.x; l.z = p.z; w.orderMove(l.b, p.x, p.z, d.x, d.z); }
          l.camp = c.id; l.b.tag = c.id; l.b.drill = false; moved.add(c.id);
        }
        const n = Math.round(l.u.count) - l.b.count;
        if (!l.b.forming && n > 0) { l.b.count += n; team.typeCount[l.b.type] += n; }
      } else {
        // a finished battalion marches off to its army or rally point; only recruits nobody wants go home
        l.leaving = gone.includes(l.camp) || l.u.count >= BAT_SIZE[l.u.type] * 0.99 ? 'off' : 'home';
        l.b.forming = l.b.drill = false;
        if (l.leaving === 'off') w.orderMove(l.b, far.x + (l.b.ax - far.x) * 0.1, far.z + (l.b.az - far.z) * 0.1, d.x, d.z);
        else w.orderMove(l.b, t.x + d.x * 40, t.z + d.z * 40, -d.x, -d.z);
      }
    }
    for (const c of camps) {
      // a whole army that nobody here has seen before comes up the road
      const march = !ready && c.id >= 0 && !known.has(c.id) && !c.units.some((u) => this.shown.some((l) => l.u === u));
      const fresh: Battalion[] = [];
      for (const u of c.units) {
        if (c.id === DRILL && u.count >= 1 && !this.shown.some((l) => l.u === u)) {
          const y = this.yard!, b = w.createBattalion(this.defender, u.type, y.x, y.z, d.x, d.z);
          b.tag = DRILL; b.forming = false; b.count = Math.round(u.count); b.width = Math.min(b.width, u.type === UT.Cav ? 10 : 24); b.ax = b.tx = b.ox = b.cx; b.az = b.tz = b.oz = b.cz;
          this.owner.set(b.id, DRILL); team.typeCount[u.type] += b.count;
          this.shown.push({ b, u, camp: DRILL, x: y.x, z: y.z, leaving: '' });
        }
        if (u.count < 1 || this.shown.some((l) => l.u === u && !l.leaving)) continue;
        const k = this.slot(), drill = !ready && !march, from = 44 - (k % 3) * 9, side = ((k % 3) - 1) * 16, p = this.slotAt(k);
        const b = drill ? w.createBattalion(this.defender, u.type, t.x + d.x * from - d.z * side, t.z + d.z * from + d.x * side, d.x, d.z) : w.createBattalion(this.defender, u.type, march ? far.x : p.x, march ? far.z : p.z, d.x, d.z);
        b.tag = c.id; b.kills = u.kills; b.rank = u.rank; b.forming = drill;
        b.ax = b.tx = b.ox = b.cx; b.az = b.tz = b.oz = b.cz;
        b.count = drill ? 4 : Math.round(u.count);
        this.owner.set(b.id, c.id);
        team.typeCount[u.type] += b.count;
        this.shown.push({ b, u, camp: c.id, x: p.x, z: p.z, leaving: '' });
        fresh.push(b);
      }
      if (c.id < 0) continue;
      if (march && fresh.length) formArmy(w, fresh, far.x, far.z, -d.x, -d.z, 120, false, this.stand);
      if (ready || march || moved.has(c.id)) this.arrange(c.id, ready);
    }
  }
  /** The first free place in front of the town: both sides of the road, in as many rows as it takes. */
  private slot() {
    let k = 0;
    for (; ; k++) { const p = this.slotAt(k); if (!this.shown.some((l) => !l.leaving && l.camp === MUSTER && l.x === p.x && l.z === p.z)) return k; }
  }
  private slotAt(k: number): P2 {
    const t = this.town!, d = this.spec.visit!, lat = [-30, 30, 82][k % 3], r = this.apron + 25 + Math.floor(k / 3) * 17;
    return { x: t.x + d.x * r - d.z * lat, z: t.z + d.z * r + d.x * lat };
  }
  /** Draw an army up where it camps: beyond the muster, armies side by side. */
  private arrange(id: number, ready: boolean) {
    const bats = this.shown.filter((l) => l.camp === id && !l.leaving && !l.b.forming).map((l) => l.b);
    if (!bats.length) return;
    const t = this.town!, d = this.spec.visit!, k = this.camps.filter((q) => q >= 0).indexOf(id), lat = [0, -165, 165][k % 3], r = this.apron + 90 + Math.floor(k / 3) * 55;
    formArmy(this.sim, bats, t.x + d.x * r - d.z * lat, t.z + d.z * r + d.x * lat, d.x, d.z, Math.min(150, 80 + bats.length * 8), false, ready ? this.stand : undefined);
  }
  /** A recruit steps out of one of the houses nearby. */
  private doorFor(b: Battalion): P2 | null {
    if (b.tag === DRILL && this.seen) {
      // recruits for the yard walk out by the gate
      const t = this.town!, d = this.spec.visit!, r = (this.sim.ring ? this.gate + 4 : this.front) + Math.random() * 5, l = (Math.random() - 0.5) * 6;
      return { x: t.x + d.x * r - d.z * l, z: t.z + d.z * r + d.x * l };
    }
    const H = this.plots, n = Math.min(this.begun, H.length);
    if (!b.forming || !n) return null;
    let best = H[0], bd = Infinity;
    for (let k = 0; k < 6; k++) { const h = H[Math.floor(Math.random() * n)], q = Math.hypot(h.x - b.ax, h.z - b.az); if (q < bd) { bd = q; best = h; } }
    return { x: best.x + Math.sin(best.yaw) * (LOOKS[best.look ?? 0][1] / 2 + 0.8), z: best.z + Math.cos(best.yaw) * (LOOKS[best.look ?? 0][1] / 2 + 0.8) };
  }
  private seen = false;
  /** Practice on the yard: pikes down and up again, sword strokes, volleys at the butts, horse back and forth. */
  private practise() {
    const w = this.sim, y = this.yard!, d = this.spec.visit!, T = Math.round(w.time / TICK);
    for (const l of this.shown) {
      const b = l.b;
      if (l.camp !== DRILL || l.leaving || !b.count) continue;
      const turn = Math.floor(T / 180) % 2 ? 1 : -1;
      b.drill = b.type === UT.Archer || b.type === UT.Siege ? true : b.type === UT.Cav ? T % 180 > 60 : T % 100 < 62;
      if (b.type === UT.Cav && T % 180 === 0) w.orderMove(b, y.x - d.z * 15 * turn, y.z + d.x * 15 * turn, -d.z * turn, d.x * turn);
      const stone = b.type === UT.Siege;
      if ((stone ? T % 140 : b.type === UT.Archer ? T % 70 : 1) === 0) w.events.push({ k: 'volley', from: b.id, to: -1, n: stone ? Math.min(3, b.count) : b.count, stone, t: stone ? 2 : 1, at: { x: y.x + d.x * (stone ? 62 : 34), z: y.z + d.z * (stone ? 62 : 34) } });
    }
  }
  /** Recruits gather man by man, then march out to the others; whoever has left goes out of sight. */
  private gather() {
    const w = this.sim, d = this.spec.visit!, n = w.teams[this.defender].typeCount;
    this.door++;
    for (const l of this.shown) {
      const b = l.b, full = Math.round(l.u.count);
      if (l.leaving) {
        if (b.moving && (l.leaving === 'home' || b.cx * d.x + b.cz * d.z < HALF - 60)) continue;
        if (this.door % 3) continue;
        const k = Math.min(b.count, 8);
        b.count -= k; n[b.type] -= k;
        if (!b.count) w.dismiss(b);
      } else if (b.forming) {
        if (this.door % 2 === 0) { const k = Math.min(3, full - b.count); b.count += k; n[b.type] += k; }
        if (b.count < full) continue;
        b.forming = false;
        if (l.camp === MUSTER) w.orderMove(b, l.x, l.z, d.x, d.z); else this.arrange(l.camp, false);
      }
    }
    this.shown = this.shown.filter((l) => l.b.alive);
  }

  /** Where a battalion runs to: the way it came, or to the heart of its own town. */
  private refuge(b: Battalion): P2 {
    const side = b.team, S = this.sides[side], t = this.town;
    if (t && side === this.defender && b.inside && !b.lost) { const o = this.spec.forces[1 - side][0].from; if (this.castle && this.keep?.alive) return { x: this.keep.x + this.keep.fx * 16, z: this.keep.z + this.keep.fz * 16 }; return { x: t.x - o.x * 70, z: t.z - o.z * 70 }; }
    const d = (S.forces.find((q) => q.id === this.owner.get(b.id)) ?? S.forces[0]).from, k = Math.max(Math.abs(d.x), Math.abs(d.z)) || 1;
    return { x: (d.x / k) * (HALF - 4), z: (d.z / k) * (HALF - 4) };
  }
  /** Men who still stand, and half of those who may yet come back. */
  steady(side: number) {
    let s = 0;
    for (const b of this.sim.batList) if (b.team === side) s += weight(b.type, b.count) * (b.broken ? (b.lost ? 0 : 0.5) : 1);
    return s;
  }
  strengthOf(side: number) {
    let s = 0;
    for (const b of this.sim.batList) if (b.team === side) s += weight(b.type, b.count);
    return s;
  }
  menOf(side: number) {
    let n = 0;
    for (const b of this.sim.batList) if (b.team === side) n += b.count;
    return n;
  }

  /** Run `seconds` of battle; at most maxSteps ticks. Returns the ticks done. */
  advance(seconds: number, maxSteps = 12) {
    this.acc += seconds;
    let n = 0;
    const t0 = performance.now();
    while (this.acc >= TICK) {
      if (n >= maxSteps) { this.acc = 0; break; }
      n++;
      this.step();
      this.acc -= TICK;
    }
    this.alpha = Math.min(1, this.acc / TICK);
    if (n) this.ms += ((performance.now() - t0) / n - this.ms) * 0.05;
    return n;
  }

  step() {
    const w = this.sim, v = this.view;
    if (!this.spec.visit) for (const c of this.captains) c.update(TICK);
    if (this.folk.length) w.builders = [];
    w.step();
    if (this.folk.length) this.stroll(TICK);
    if (this.spec.visit && w.ring) this.patrol();
    if (this.shown.length) { this.gather(); this.practise(); }
    if (v) {
      v.applyEvents(w.events);
      if (this.spec.visit) v.doors ??= (b) => this.doorFor(b);
      v.update(TICK);
      this.seen = true; // whoever joins from now on is seen to arrive
      if (this.spec.visit) v.deaths.length = 0; // nobody dies here: men only go home
      // men who walked off the field did not die there
      if (v.deaths.length) v.deaths = v.deaths.filter((d) => Math.max(Math.abs(d.x), Math.abs(d.z)) < HALF - 22);
    }
    w.events.length = 0;
    if (w.winner >= 0) {
      // the keep fell: the simulation would stop here, but the men still have to get away
      const loser = 1 - w.winner;
      w.winner = -1;
      if (!this.over && !this.sides[loser].routing) this.rout(loser, this.castle ? 'The keep has fallen!' : 'The church has fallen!');
    }
    this.check -= TICK;
    if (this.check <= 0) { this.check = 0.5; this.judge(); }
  }

  /** Watches walk their stretch of wall, to and fro. */
  private patrol() {
    const w = this.sim, T = Math.round(w.time / TICK);
    if (T % 40) return;
    for (const b of w.batList) if (b.aloft && b.post === b.post && !b.moving && (T / 40 + b.id * 5) % 16 === 0) {
      const beat = this.beats.get(b.id) ?? this.beats.set(b.id, b.post).get(b.id)!;
      b.post = beat + (Math.abs(wrapAngle(b.post - beat)) > 0.02 ? 0 : (b.id % 2 ? 9 : -9) / w.ring!.r);
    }
  }
  private beats = new Map<number, number>();

  private judge() {
    if (this.spec.visit) return;
    const w = this.sim;
    const str = [this.steady(0), this.steady(1)];
    this.tell();
    for (let s = 0; s < 2; s++) {
      const S = this.sides[s];
      if (S.routing) { S.routT += 0.5; this.letGo(s); continue; }
      for (const b of w.batList.filter((q) => q.team === s && q.broken && Math.max(Math.abs(q.ax), Math.abs(q.az)) > HALF - 12)) this.depart(b);
      if (this.over) continue;
      const frac = str[s] / (S.brought || 1), odds = str[1 - s] / (str[s] || 1);
      if (!w.batList.some((b) => b.team === s && b.count && !b.broken) || frac < 0.22 || (frac < 0.42 && odds > 1.5) || (frac < 0.5 && odds > 3.2 && this.captains[s].enabled)) this.rout(s);
    }
    if (this.over) return;
    for (let s = 0; s < 2; s++) {
      if (w.batList.some((b) => b.team === s && b.count > 0)) continue;
      this.over = true; this.winner = 1 - s;
      this.reason = this.sides[s].escaped.size ? 'driven from the field' : 'destroyed';
      return;
    }
    // nobody could force a decision: the attackers give up
    if (w.time - this.began > 840 && !this.sides[0].routing && !this.sides[1].routing) this.rout(1 - this.defender, 'Night falls: the attackers withdraw', true);
  }
  private began = 0;
  /** Fresh troops reach a side that was on the run: the fight goes on. (A town that has fallen stays fallen.) */
  canRelieve(side: number) { return !this.over && !(this.town && side === this.defender && this.sides[side].routing); }
  relieve(side: number) {
    const S = this.sides[side], w = this.sim;
    if (!S.routing) return;
    S.routing = S.orderly = false; S.routT = 0; w.teams[side].mods.speed = 1;
    for (const b of w.batList) if (b.team === side && b.leaving) { b.leaving = false; w.orderHalt(b); }
    S.brought = this.steady(side);
  }
  /** Can the winners, standing where the last fight left them, take on somebody new? `sizes`: battalions per army. */
  stands(side: number, sizes: Map<number, number>) {
    const n = new Map<number, number>();
    for (const b of this.sim.batList) {
      if (b.team !== side || b.deaf) return false;
      if (b.count >= BAT_SIZE[b.type] * 0.08) { const id = this.owner.get(b.id)!; n.set(id, (n.get(id) ?? 0) + 1); }
    }
    return n.size === sizes.size && [...sizes].every(([id, k]) => n.get(id) === k);
  }
  /** The next enemy comes up on the same field: everybody stays where they are, the dead included. */
  reopen() {
    const w = this.sim;
    this.over = false; this.winner = -1; this.reason = ''; this.began = w.time; w.turns.length = 0; this.slots.clear();
    for (const b of [...w.batList]) { if (b.count < BAT_SIZE[b.type] * 0.08) this.depart(b); else { b.start = b.count; b.breaks = 0; b.morale = Math.min(1, b.morale + 0.25); } }
    this.sides.forEach((S, i) => { S.routing = S.orderly = false; S.routT = 0; S.escaped.clear(); w.teams[i].mods.speed = 1; S.brought = this.strengthOf(i); S.men = this.menOf(i); if (!S.brought) S.forces = []; });
  }
  /** Battalions that broke or rallied since the last look. */
  private tell() {
    for (const n of this.sim.notes) this.news.push({ text: n.k === 'gate' ? 'men have thrown a gate open from within!' : 'stones have brought the wall down: there is a breach!', side: n.team, arrival: true, small: true });
    this.sim.notes.length = 0;
    const l = this.sim.turns, NAMES = ['pikemen', 'swordsmen', 'archers', 'cavalry', 'engineers'];
    for (const { b, broke } of l) if (!this.sides[b.team].routing) this.news.push({ text: broke ? `${NAMES[b.type]} break and run!` : `${NAMES[b.type]} have rallied`, side: b.team, arrival: !broke, small: true });
    l.length = 0;
  }

  /** The side breaks, or goes in good order (`orderly`): everyone makes for the edge they came from. */
  rout(side: number, text?: string, orderly = false) {
    const S = this.sides[side], w = this.sim;
    if (S.routing || this.over) return;
    S.routing = true; S.routT = 0; S.orderly = orderly;
    w.teams[side].mods.speed = orderly ? 1.15 : 1.05;
    const first = this.spec.forces[side][0];
    this.news.push({ text: text ?? (first.id === GARRISON ? 'The garrison breaks!' : `${first.name}'s line breaks!`), side, arrival: false });
    if (this.town && side === this.defender) {
      // the town changes hands: nobody burns down what they have just won, and the gates stand open
      if (w.ring) { w.ring.open = true; w.ring.team = 1 - side; }
      w.spare = true;
      for (const b of w.buildings) if (b.team === side && b.alive) b.team = 1 - side;
      for (const b of w.batList) b.raze = null;
      for (const b of w.batList) if (b.team !== side) b.engageBld = -1;
    }
    const foes = w.batList.filter((b) => b.team !== side && b.count);
    const fc = centroid(foes);
    for (const b of w.batList) {
      if (b.team !== side) continue;
      const f = S.forces.find((q) => q.id === this.owner.get(b.id)) ?? S.forces[0];
      let d = f.from;
      // the way home may be behind the enemy: then run directly away from them
      const ax = b.cx - fc.x, az = b.cz - fc.z, al = Math.hypot(ax, az) || 1;
      if ((ax / al) * d.x + (az / al) * d.z < 0.1) d = { x: ax / al, z: az / al };
      if (orderly && !b.broken) { this.flee(b, d); b.leaving = true; } else breakUp(w, b, true);
    }
    w.turns.length = 0;
  }

  private flee(b: Battalion, d: P2) {
    const reach = (p: number, v: number) => (Math.abs(v) < 1e-4 ? Infinity : (HALF - 4 - p * Math.sign(v)) / Math.abs(v));
    const t = Math.max(0, Math.min(reach(b.ax, d.x), reach(b.az, d.z)));
    b.leaving = false;
    this.sim.orderMove(b, b.ax + d.x * t, b.az + d.z * t, d.x, d.z);
    b.leaving = this.sides[b.team].routing;
  }

  /** Routers who reach the edge are safe; stragglers get away in the end. */
  private letGo(side: number) {
    const S = this.sides[side], w = this.sim;
    // with nobody looking on, whoever has shaken off the pursuit is as good as away: the map takes over from here
    const clear = (b: Battalion) => b.melee < 0 && S.routT > 5 && !w.batList.some((e) => e.team !== side && e.count > 0 && (e.melee === b.id || Math.hypot(e.cx - b.cx, e.cz - b.cz) < e.radius + b.radius + 25));
    let gone = 0;
    for (const l of S.escaped.values()) for (const u of l) gone += u.count;
    const tail = !this.view && (S.routT > 12 || (S.routT > 5 && this.menOf(side) < gone * 0.3)); // nobody waits for the last few
    for (const b of w.batList.filter((q) => q.team === side)) {
      const out = tail || (!this.view && clear(b)) || Math.max(Math.abs(b.ax), Math.abs(b.az)) > HALF - 16 || (S.routT > 100 && b.melee < 0) || S.routT > 160;
      if (!out) {
        if (!b.broken && b.mode !== 'move') this.flee(b, Math.abs(b.ax) > Math.abs(b.az) ? { x: Math.sign(b.ax) || 1, z: 0 } : { x: 0, z: Math.sign(b.az) || 1 });
        continue;
      }
      this.depart(b);
    }
  }

  private unit(b: Battalion): Unit { return { type: b.type, count: b.count, kills: b.kills, rank: b.rank, home: this.homes.get(b.id), morale: Math.max(0.1, b.morale) }; }
  /** Off the field, and out of harm's way. */
  private depart(b: Battalion) {
    const S = this.sides[b.team], w = this.sim, id = this.owner.get(b.id) ?? GARRISON;
    if (!S.escaped.has(id)) S.escaped.set(id, []);
    if (b.count > 0) S.escaped.get(id)!.push(this.unit(b));
    w.teams[b.team].typeCount[b.type] -= b.count;
    b.alive = false; b.selected = false;
    w.bats[b.id] = undefined;
    w.batList.splice(w.batList.indexOf(b), 1);
  }

  /** The survivors of one force, wherever they are. */
  survivors(side: number, id: number): Unit[] {
    const out = (this.sides[side].escaped.get(id) ?? []).map((u) => ({ ...u }));
    for (const b of this.sim.batList) if (b.team === side && b.count > 0 && this.owner.get(b.id) === id) out.push(this.unit(b));
    return out;
  }

  /** Men one army still has on this field, escaped ones included. */
  menOfForce(side: number, id: number) {
    let n = 0;
    for (const b of this.sim.batList) if (b.team === side && this.owner.get(b.id) === id) n += b.count;
    for (const u of this.sides[side].escaped.get(id) ?? []) n += u.count;
    return n;
  }

  lossesOf(side: number) {
    let left = this.menOf(side);
    for (const l of this.sides[side].escaped.values()) for (const u of l) left += u.count;
    return Math.max(0, this.sides[side].men - left);
  }
}

/** Where the materials for a building site lie. */
export const pileOf = (q: Site) => { const a = (q.x * 7.3 + q.z * 3.1) % 6.28; return { x: q.x + Math.sin(a) * (q.r + 1.9), z: q.z + Math.cos(a) * (q.r + 1.9) }; };

export function rankFor(type: number, kills: number) {
  let r = 0;
  while (r < RANK_KILLS.length && kills >= RANK_KILLS[r] * BAT_SIZE[type]) r++;
  return r;
}

export function compass(d: P2) {
  return ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'][(Math.round(Math.atan2(d.z, d.x) / (Math.PI / 4)) + 8) % 8];
}

/** Stand the visual soldiers in their ranks right away (a battle joined half-way, or men marching on). */
export function seat(view: Soldiers, bats: Battalion[]) {
  for (const b of bats) {
    const list = view.of(b.id);
    if (!list) continue;
    if (b.aloft) { view.seatWall(b, list); continue; }
    const n = list.length, w = Math.max(1, Math.min(b.width, n)), rows = Math.ceil(n / w), sp = b.spacing;
    for (let k = 0; k < n; k++) {
      const row = (k / w) | 0, col = k - row * w, cnt = row === rows - 1 ? n - row * w : w, lat = (col - (cnt - 1) / 2) * sp, i = list[k];
      view.x[i] = view.px[i] = b.ax - b.dz * lat - b.dx * row * sp;
      view.z[i] = view.pz[i] = b.az + b.dx * lat - b.dz * row * sp;
      view.face[i] = Math.atan2(b.dx, b.dz);
      view.vx[i] = view.vz[i] = 0;
    }
  }
}
