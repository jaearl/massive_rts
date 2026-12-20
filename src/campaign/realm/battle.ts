// One battle: a battlefield cut to fit its place, the real battalion simulation, a captain per side, routs and retreats.
// Runs headless; a watched battle also drives the visual Soldiers.
import { BT, HALF, RANK_KILLS, TICK, UNIT_STATS, UT } from '../../core/config';
import { Battalion, Builder, Building, Obstacle, Sim, planLine } from '../../core/sim';
import { WALL_PARTS, WallRing } from '../../core/walls';
import type { Soldiers } from '../../core/soldiers';
import { LineSink, centroid, formArmy } from '../../core/tactics';
import { breakUp } from '../../core/morale';
import { Captain } from './captain';
import { rng, type Terrain } from '../../core/terrain';
import type { Piles } from '../../core/piles';
import { fieldTerrain, groundName } from './field';
import type { P2, Place } from './map';
import { AT_ONCE, Built, CHURCH, MARKET, WORKS } from './town';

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
export const COTTAGE = 0, TOWNHOUSE = 1, MARKETPLACE = 2, CHAPEL = 3, YARD = 4;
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
  /** The army being visited is on the march (across the field, along `visit`). */
  march?: boolean;
  /** The town as it stands, and which town it is (every town keeps its own street plan). */
  built?: Built;
  plan?: number;
  /** The ground, if it has been made already. */
  terrain?: Terrain;
}
/** Where the town stands on a field whose front faces `axis`. */
export const townOn = (axis: P2): P2 => ({ x: -axis.x * 105, z: -axis.z * 105 });
/** Radius of town walls on the battlefield. */
export const WALL_R = 95;

export const POP = 10000;
/** Full battalion sizes used everywhere in the campaign. */
export const BAT_SIZE = UNIT_STATS.map((s) => s.batSize * 2);

interface Site { x: number; z: number; r: number; }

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
  private folk: { b: Builder; u: number; v: number; wait: number; site: Site | null; x: number; z: number; near: boolean }[] = [];
  /** Where something is being built right now. */
  private sites: Site[] = [];
  private plots: Obstacle[] = [];
  private lots: P2[] = [];
  private works: (Building | Obstacle)[] = [];
  private towers: Building[] = [];
  /** How far out the streets are lived in, in blocks. */
  private reach = 3;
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
      this.planTown(spec.plan ?? 99);
      this.develop(spec.built ?? { homes: 20, works: 2, towers: 1, towerWork: 0, wall: 0, pop: 1000 });
      // prepared ground, stakes and parapets: defenders are harder to hurt, in a fortress most of all
      const t = w.teams[this.defender];
      for (let k = 0; k < t.mods.hp.length; k++) { t.mods.hp[k] = 1.12 + this.towers.length * 0.035; t.mods.arrowTaken[k] = 0.7; }
      w.grit[this.defender] = w.ring ? 0.72 : 0.85; // their own homes behind them
      if (w.ring && w.ring.gaps < WALL_PARTS / 2) t.mods.range[UT.Archer] = 1.25; // shooting down from the parapet
    }
    for (let s = 0; s < 2; s++) for (const f of spec.forces[s]) this.deploy(f, s, true);
    this.captains = [new Captain(this, 0), new Captain(this, 1)];
  }

  private street(u: number, v: number) {
    const t = this.sim.teams[this.defender], a = (u + 0.5) * 12, b = (v + 0.5) * 12;
    return { x: this.town!.x - t.fdz * a + t.fdx * b, z: this.town!.z + t.fdx * a + t.fdz * b };
  }
  /** The street corner nearest to a place. */
  private corner(p: P2) {
    let u = 0, v = 0, bd = Infinity;
    for (let i = -7; i < 7; i++) for (let j = -7; j < 7; j++) { const q = this.street(i, j), d = Math.hypot(q.x - p.x, q.z - p.z); if (d < bd) { bd = d; u = i; v = j; } }
    return { u, v };
  }
  private stroll(dt: number) {
    const rnd = this.sim.random, R = this.reach;
    const go = (b: Builder, x: number, z: number, pace: number) => {
      const dx = x - b.x, dz = z - b.z, d = Math.hypot(dx, dz);
      if (d <= pace) return true;
      b.x += (dx / d) * pace; b.z += (dz / d) * pace; b.dx = dx / d; b.dz = dz / d; b.state = 'walk';
      return false;
    };
    const lim = (q: number) => Math.max(-R, Math.min(R - 1, q));
    this.folk.forEach((f) => {
      const b = f.b, pace = (f.site ? 2.3 : 1.5) * dt;
      b.px = b.x; b.pz = b.z;
      if (f.near) {
        if (go(b, f.x, f.z, pace)) { b.state = 'build'; const dx = f.site!.x - b.x, dz = f.site!.z - b.z, d = Math.hypot(dx, dz) || 1; b.dx = dx / d; b.dz = dz / d; }
        return;
      }
      if (f.wait > 0) { f.wait -= dt; b.state = 'idle'; return; }
      const p = this.street(f.u, f.v);
      if (!go(b, p.x, p.z, pace)) return;
      if (f.site) {
        // the next corner towards the job
        let best = Math.hypot(p.x - f.x, p.z - f.z), bu = f.u, bv = f.v;
        for (const [du, dv] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const u = f.u + du, v = f.v + dv, q = this.street(u, v), d = Math.hypot(q.x - f.x, q.z - f.z);
          if (Math.abs(u + 0.5) < 8 && Math.abs(v + 0.5) < 8 && d < best - 0.01) { best = d; bu = u; bv = v; }
        }
        if (bu === f.u && bv === f.v) f.near = true;
        f.u = bu; f.v = bv;
        return;
      }
      if (rnd() < 0.25) f.wait = 2 + rnd() * 9;
      const k = Math.floor(rnd() * 4);
      f.u = lim(f.u + (k === 0 ? 1 : k === 1 ? -1 : 0)); f.v = lim(f.v + (k === 2 ? 1 : k === 3 ? -1 : 0));
    });
    this.sim.builders = this.folk.map((f) => f.b);
  }

  /** Town defenders inside their walls: archers up at the parapet, the rest a little way behind the gate. */
  manWalls(bats: Battalion[], d: P2, sink: LineSink) {
    const t = this.town!, line = (bs: Battalion[], r: number, w: number) => { if (bs.length) sink(bs, t.x + d.x * r + d.z * w / 2, t.z + d.z * r - d.x * w / 2, t.x + d.x * r - d.z * w / 2, t.z + d.z * r + d.x * w / 2); };
    line(bats.filter((b) => b.type === UT.Archer), 86, 76);
    line(bats.filter((b) => b.type === UT.Pike || b.type === UT.Sword), 66, 124);
    line(bats.filter((b) => b.type === UT.Cav || b.type === UT.Siege), -62, 120);
  }

  /** Lay out the streets: where every work and every house will stand one day. The same town always gets the same plan. */
  private planTown(plan: number) {
    const R = this.town!, t = this.sim.teams[this.defender], r = rng(plan * 97 + 11), yaw = Math.atan2(t.fdx, t.fdz);
    const at = (u: number, v: number) => ({ x: R.x - t.fdz * u * 12 + t.fdx * v * 12, z: R.z + t.fdx * u * 12 + t.fdz * v * 12 });
    const cells: { u: number; v: number; d: number; used: boolean }[] = [];
    for (let u = -7; u <= 7; u++) for (let v = -7; v <= 4; v++) {
      const d = Math.hypot(u, v);
      if (d > 1.9 && d < 6.6 && (u !== 0 || v < 0)) cells.push({ u, v, d, used: false }); // the street from the gate to the keep stays open
    }
    for (const w of WORKS) {
      // the market and the church near the middle, farms on the outskirts
      const like = w.type === MARKET ? 2.2 : w.type === CHURCH ? 2.9 : w.type === BT.Farm ? 5 : 3.7;
      let best = cells[0], bs = Infinity;
      for (const q of cells) if (!q.used) { const s = Math.abs(q.d - like) + r() * 0.9; if (s < bs) { bs = s; best = q; } }
      best.used = true;
      this.lots.push(at(best.u, best.v));
    }
    const spots: { o: Obstacle; d: number }[] = [];
    for (const q of cells) if (!q.used) for (const [a, b, k] of [[-2.6, -2.6, 0], [2.7, -2.2, 1], [-2.2, 2.7, 1], [2.6, 2.6, 0]]) {
      const u = q.u + (a + r() * 0.8) / 12, v = q.v + (b + r() * 0.8) / 12, turn = r() < 0.5 ? Math.PI : 0, p = at(u, v);
      if (r() < 0.1) continue; // a yard here and there
      spots.push({ o: { ...p, radius: 1.9, yaw: yaw + k * Math.PI / 2 + turn + (r() - 0.5) * 0.16, kind: COTTAGE, built: 0 }, d: Math.hypot(u, v) + r() * 1.3 });
    }
    this.plots = spots.sort((p, q) => p.d - q.d).map((q) => q.o);
  }

  private begun = 0;
  /** Bring what stands on the field in line with how far the town has come. Called again and again while somebody looks on. */
  develop(g: Built) {
    const w = this.sim, t = w.teams[this.defender], R = this.town!, sites: Site[] = [];
    const part = (v: number) => Math.max(0, Math.min(1, v));
    const yaw = Math.atan2(t.fdx, t.fdz);
    // houses, from the middle outwards; later the oldest ones are rebuilt bigger
    for (let k = 0; k < this.plots.length && k < g.homes; k++) {
      const o = this.plots[k], up = part((g.homes - 90 - k * 1.5) / 4);
      if (k >= this.begun) { w.obstacles.push(o); this.begun = k + 1; this.reach = Math.max(this.reach, Math.min(6, Math.ceil(Math.hypot(o.x - R.x, o.z - R.z) / 12))); }
      o.kind = up > 0 ? TOWNHOUSE : COTTAGE;
      o.built = up > 0 ? up : part((g.homes - k) / AT_ONCE);
      if (o.built < 1) sites.push({ x: o.x, z: o.z, r: 3.1 });
    }
    // works
    for (let k = 0; k < g.works; k++) {
      const type = WORKS[k].type, p = this.lots[k], done = part(g.works - k);
      let b = this.works[k];
      if (!b) {
        if (type < 0) { b = { x: p.x, z: p.z, radius: 4, yaw: type === CHURCH ? yaw + Math.PI / 2 : yaw, kind: type === MARKET ? MARKETPLACE : CHAPEL, built: 0 }; w.obstacles.push(b); }
        else { b = w.placeBuilding(t, type, -1, t.bases[0]); b.x = p.x; b.z = p.z; b.hp = b.maxHp; }
        this.works[k] = b;
      }
      if ('built' in b) b.built = done; else b.progress = done;
      if (done < 1) sites.push({ ...p, r: 5.2 });
    }
    // walls, piece by piece
    if (g.wall > 0) {
      const first = !w.ring, ring = w.ring ?? w.raiseWalls(t.id, R.x, R.z, WALL_R, t.fdx, t.fdz), n = g.wall * WALL_PARTS;
      if (first) { ring.open = !!this.spec.visit; ring.gaps = ring.breaches = WALL_PARTS; for (const q of ring.parts) q.alive = false; }
      for (let i = 0; i < WALL_PARTS; i++) {
        // two crews at a time
        const k = WallRing.nth(i), done = part(n / 2 - Math.floor(i / 2) + 1e-9), q = ring.parts[k];
        if (ring.raised[k] === 1) continue;
        ring.raised[k] = done;
        if (done >= 1) { q.alive = true; ring.gaps--; ring.breaches--; } else if (done > 0) { const a = ring.angleOf(k); for (const l of [-4, 4]) sites.push({ ...ring.point(a, WALL_R - 1, l), r: 2.4 }); }
      }
    }
    // towers flank the main gate first; the wall will run through them
    for (let k = 0; k < g.towers + (g.towerWork > 0 ? 1 : 0); k++) {
      let b = this.towers[k];
      if (!b) {
        const a = (k % 2 ? -1 : 1) * (Math.floor(k / 2) * 2 + 1.5) * ((Math.PI * 2) / WALL_PARTS), c = Math.cos(a) * (WALL_R + 0.5), q = Math.sin(a) * (WALL_R + 0.5);
        b = this.towers[k] = w.placeBuilding(t, BT.Tower, -1, t.bases[0]);
        b.x = R.x + t.fdx * c - t.fdz * q; b.z = R.z + t.fdz * c + t.fdx * q; b.hp = b.maxHp;
      }
      b.progress = k < g.towers ? 1 : g.towerWork;
      if (!b.done) sites.push({ x: b.x, z: b.z, r: 3.6 });
    }
    // crews stay at a site for as long as it is the same one
    this.sites = sites.map((q) => this.sites.find((o) => o.x === q.x && o.z === q.z) ?? q);
    if (!this.spec.visit) return;
    const first = !this.folk.length;
    const people = Math.min(110, Math.round(14 + g.pop / 70));
    while (this.folk.length < people) {
      const u = Math.floor(w.random() * this.reach * 2) - this.reach, v = Math.floor(w.random() * this.reach * 2) - this.reach, p = this.street(u, v);
      this.folk.push({ b: new Builder(this.folk.length, this.defender, 0, p.x, p.z), u, v, wait: w.random() * 6, site: null, x: 0, z: 0, near: false });
    }
    // three to a site: whoever is nearest and free takes the job, and keeps it until it is done
    for (const f of this.folk) if (f.site && !this.sites.includes(f.site)) { f.site = null; f.near = false; f.wait = 0; }
    let free = Math.floor(this.folk.length * 0.8) - this.folk.filter((f) => f.site).length;
    for (const q of this.sites) for (let have = this.folk.filter((f) => f.site === q).length; have < 3 && free > 0; have++, free--) {
      let best = null, bd = Infinity;
      for (const f of this.folk) if (!f.site) { const d = Math.hypot(f.b.x - q.x, f.b.z - q.z); if (d < bd) { bd = d; best = f; } }
      if (!best) break;
      const a = have * 2.1 + q.x;
      best.site = q; best.near = false; best.wait = 0; best.x = q.x + Math.sin(a) * q.r; best.z = q.z + Math.cos(a) * q.r;
      // already at work when somebody comes to look; and along the wall it is a short walk to the next stretch
      if (first) { best.b.x = best.b.px = best.x; best.b.z = best.b.pz = best.z; }
      best.near = first || (bd < 34 && Math.hypot(q.x - R.x, q.z - R.z) > WALL_R - 8 && Math.hypot(best.b.x - R.x, best.b.z - R.z) > WALL_R - 14);
      if (best.near) { const p = this.corner(q); best.u = p.u; best.v = p.v; }
    }
  }
  /** Works destroyed in this battle. */
  get burnt() { return this.works.filter((b) => 'alive' in b && !b.alive).length; }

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
      this.manWalls(bats, o, stand);
      return;
    }
    if (home && initial) {
      // town defenders stand before the gate, relief armies a little to the side of the garrison
      const o = this.spec.visit ?? this.spec.forces[1 - side][0].from, r = garrison ? 62 : w.ring ? (this.spec.visit ? 150 : 46) : 84, sd = garrison ? 0 : w.ring && !this.spec.visit ? 24 : 40;
      x = this.town!.x + o.x * r - o.z * sd; z = this.town!.z + o.z * r + o.x * sd;
    } else {
      const r = this.spec.visit ? (this.spec.march ? -190 : 0) : initial ? (this.town ? 120 : 88) : HALF - 42;
      x = d.x * r - d.z * lat; z = d.z * r + d.x * lat;
    }
    const lim = HALF - 25;
    x = Math.max(-lim, Math.min(lim, x)); z = Math.max(-lim, Math.min(lim, z));
    const face = this.spec.visit && !home ? d : home && initial ? this.spec.visit ?? this.spec.forces[1 - side][0].from : { x: -d.x, z: -d.z };
    formArmy(w, bats, x, z, face.x, face.z, home && initial && w.ring ? 110 : Math.min(260, 80 + bats.length * 14), false, stand);
    if (this.spec.march) for (const b of bats) {
      b.pace = 3.1 / UNIT_STATS[b.type].speed; // everybody keeps step with the slowest foot
      w.orderMove(b, b.ax + d.x * 400, b.az + d.z * 400, d.x, d.z);
    }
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
      this.yard = { x: t.x + d.x * 92 + d.z * 88, z: t.z + d.z * 92 - d.x * 88, radius: 0, yaw: Math.atan2(d.x, d.z), kind: YARD, built: 1 };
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
    const t = this.town!, d = this.spec.visit!, lat = [-30, 30, 82][k % 3], r = 122 + Math.floor(k / 3) * 17;
    return { x: t.x + d.x * r - d.z * lat, z: t.z + d.z * r + d.x * lat };
  }
  /** Draw an army up where it camps: beyond the muster, armies side by side. */
  private arrange(id: number, ready: boolean) {
    const bats = this.shown.filter((l) => l.camp === id && !l.leaving && !l.b.forming).map((l) => l.b);
    if (!bats.length) return;
    const t = this.town!, d = this.spec.visit!, k = this.camps.filter((q) => q >= 0).indexOf(id), lat = [0, -165, 165][k % 3], r = 188 + Math.floor(k / 3) * 60;
    formArmy(this.sim, bats, t.x + d.x * r - d.z * lat, t.z + d.z * r + d.x * lat, d.x, d.z, Math.min(150, 80 + bats.length * 8), false, ready ? this.stand : undefined);
  }
  /** A recruit steps out of one of the houses nearby. */
  private doorFor(b: Battalion): P2 | null {
    if (b.tag === DRILL && this.seen) {
      // recruits for the yard walk out by the gate
      const t = this.town!, d = this.spec.visit!, r = (this.sim.ring ? WALL_R + 4 : Math.min(WALL_R, this.reach * 12 + 6)) + Math.random() * 5, l = (Math.random() - 0.5) * 6;
      return { x: t.x + d.x * r - d.z * l, z: t.z + d.z * r + d.x * l };
    }
    const H = this.plots, n = Math.min(this.begun, H.length);
    if (!b.forming || !n) return null;
    let best = H[0], bd = Infinity;
    for (let k = 0; k < 6; k++) { const h = H[Math.floor(Math.random() * n)], q = Math.hypot(h.x - b.ax, h.z - b.az); if (q < bd) { bd = q; best = h; } }
    return { x: best.x + Math.sin(best.yaw) * 2.6, z: best.z + Math.cos(best.yaw) * 2.6 };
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
    if (t && side === this.defender && b.inside && !b.lost) { const o = this.spec.forces[1 - side][0].from; return { x: t.x - o.x * 45, z: t.z - o.z * 45 }; }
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
      if (!this.over && !this.sides[loser].routing) this.rout(loser, 'The keep has fallen!');
    }
    this.check -= TICK;
    if (this.check <= 0) { this.check = 0.5; this.judge(); }
  }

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
      for (const b of w.buildings) if (b.team === side && b.alive) { b.team = 1 - side; b.hp = b.maxHp = 1e9; }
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
