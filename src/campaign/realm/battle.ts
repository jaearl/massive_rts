// One battle: a battlefield cut to fit its place, the real battalion simulation, a captain per side, routs and retreats.
// Runs headless; a watched battle also drives the visual Soldiers.
import { BT, HALF, RANK_KILLS, TICK, UNIT_STATS, UT } from '../../core/config';
import { Battalion, Builder, Sim, planLine } from '../../core/sim';
import { WALL_PARTS } from '../../core/walls';
import type { Soldiers } from '../../core/soldiers';
import { LineSink, centroid, formArmy } from '../../core/tactics';
import { Captain } from './captain';
import type { Terrain } from '../../core/terrain';
import type { Piles } from '../../core/piles';
import { fieldTerrain, groundName } from './field';
import type { P2, Place } from './map';

/** A battalion as the campaign knows it. */
export interface Unit { type: number; count: number; kills: number; rank: number; }

export interface Force {
  /** Army id, or GARRISON for a town's own men. */
  id: number;
  name: string;
  units: Unit[];
  /** Direction the force comes from (unit vector, from the battle outwards). */
  from: P2;
}
export const GARRISON = -1;

export interface BattleSpec {
  id: number; seed: number; place: Place; title: string;
  /** Which side (0/1) defends. */
  defender: number;
  towers: number;
  /** A town is being assaulted. */
  assault: boolean;
  forces: [Force[], Force[]];
  /** The town has walls. */
  walls?: boolean;
  /** Nobody is fighting: somebody came down to look at a town or an army. The town's gate faces this way. */
  visit?: P2;
  /** The army being visited is on the march (across the field, along `visit`). */
  march?: boolean;
  /** Townspeople (how many houses there are). */
  people?: number;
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

class Side {
  /** Strength and men that ever took part. */
  brought = 0; men = 0;
  routing = false; routT = 0;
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
  private slots = new Map<string, number>();
  private check = 0;
  /** Townspeople about their business (visits only): they walk the streets between the house plots. */
  private folk: { b: Builder; u: number; v: number; wait: number }[] = [];
  /** Things to tell the player ("The garrison breaks!"). */
  news: { text: string; side: number; arrival: boolean }[] = [];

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
    w.builders.length = 0;
    if (this.town) { this.buildTown(spec.towers, !!spec.walls); this.buildHouses(spec.people ?? 1500); }
    for (let s = 0; s < 2; s++) for (const f of spec.forces[s]) this.deploy(f, s, true);
    this.captains = [new Captain(this, 0), new Captain(this, 1)];
    if (spec.visit && this.town) for (let i = 0; i < 46; i++) {
      const u = Math.floor(w.random() * 10) - 5, v = Math.floor(w.random() * 10) - 5, p = this.street(u, v);
      this.folk.push({ b: new Builder(i, this.defender, 0, p.x, p.z), u, v, wait: w.random() * 6 });
    }
  }

  private street(u: number, v: number) {
    const t = this.sim.teams[this.defender], a = (u + 0.5) * 12, b = (v + 0.5) * 12;
    return { x: this.town!.x - t.fdz * a + t.fdx * b, z: this.town!.z + t.fdx * a + t.fdz * b };
  }
  private stroll(dt: number) {
    const rnd = this.sim.random;
    for (const f of this.folk) {
      const b = f.b;
      b.px = b.x; b.pz = b.z;
      if (f.wait > 0) { f.wait -= dt; b.state = 'idle'; continue; }
      const p = this.street(f.u, f.v), dx = p.x - b.x, dz = p.z - b.z, d = Math.hypot(dx, dz), s = 1.5 * dt;
      if (d > s) { b.x += (dx / d) * s; b.z += (dz / d) * s; b.dx = dx / d; b.dz = dz / d; b.state = 'walk'; continue; }
      if (rnd() < 0.25) f.wait = 2 + rnd() * 9;
      const k = Math.floor(rnd() * 4), lim = (q: number) => Math.max(-5, Math.min(4, q));
      f.u = lim(f.u + (k === 0 ? 1 : k === 1 ? -1 : 0)); f.v = lim(f.v + (k === 2 ? 1 : k === 3 ? -1 : 0));
    }
    this.sim.builders = this.folk.map((f) => f.b);
  }

  /** Town defenders inside their walls: archers up at the parapet, the rest a little way behind the gate. */
  manWalls(bats: Battalion[], d: P2, sink: LineSink) {
    const t = this.town!, line = (bs: Battalion[], r: number, w: number) => { if (bs.length) sink(bs, t.x + d.x * r + d.z * w / 2, t.z + d.z * r - d.x * w / 2, t.x + d.x * r - d.z * w / 2, t.z + d.z * r + d.x * w / 2); };
    line(bats.filter((b) => b.type === UT.Archer), 86, 76);
    line(bats.filter((b) => b.type === UT.Pike || b.type === UT.Sword), 66, 124);
    line(bats.filter((b) => b.type === UT.Cav || b.type === UT.Siege), -62, 120);
  }

  private buildTown(towers: number, walls: boolean) {
    const w = this.sim, t = w.teams[this.defender];
    const kinds = [BT.Farm, BT.Barracks, BT.PikeHall, BT.Farm, BT.Range, BT.Stable, BT.Farm, BT.Workshop];
    // prepared ground, stakes and parapets: defenders are harder to hurt, in a fortress most of all
    const works = 1.12 + towers * 0.035;
    for (let k = 0; k < t.mods.hp.length; k++) { t.mods.hp[k] = works; t.mods.arrowTaken[k] = 0.7; }
    let placed = 0, tw = 0;
    if (walls) {
      const ring = w.raiseWalls(t.id, this.town!.x, this.town!.z, WALL_R, t.fdx, t.fdz);
      ring.open = !!this.spec.visit;
      t.mods.range[UT.Archer] = 1.25; // shooting down from the parapet
      // towers stand in the wall, flanking the main gate first
      for (let k = 0; k < towers; k++) {
        const a = ring.angleOf((k % 2 ? -1 : 1) * (Math.floor(k / 2) * 2 + 1.5)), p = ring.point(a, WALL_R + 0.5);
        const b = w.placeBuilding(t, BT.Tower, -1, t.bases[0]);
        b.x = p.x; b.z = p.z; b.progress = 1; b.hp = b.maxHp;
      }
      tw = WALL_PARTS;
    }
    t.layout.forEach((sl, i) => {
      let type = -1;
      if (sl.kind === 'tower') { if (tw < towers) { type = BT.Tower; tw++; } }
      else if (placed < 16 && sl.d < 4.7) type = kinds[placed++ % kinds.length];
      if (type < 0) return;
      const b = w.placeBuilding(t, type, i, t.bases[0]);
      b.progress = 1; b.hp = b.maxHp;
    });
  }

  /** Cottages on the plots the base leaves free, along the streets, from the middle outwards. */
  private buildHouses(people: number) {
    const w = this.sim, t = w.teams[this.defender], R = this.town!, want = Math.min(130, Math.round(people / 70));
    const plots: { u: number; v: number; d: number }[] = [];
    for (let u = -5; u <= 5; u++) for (let v = -5; v <= 5; v++) {
      const d = Math.hypot(u, v);
      if (d < 1.9 || d > 5.05 || (u === 0 && v > 0)) continue; // the street from the gate to the keep stays open
      const x = R.x - t.fdz * u * 12 + t.fdx * v * 12, z = R.z + t.fdx * u * 12 + t.fdz * v * 12;
      if (w.buildings.some((b) => b.type < BT.Wall && Math.hypot(b.x - x, b.z - z) < 7)) continue;
      plots.push({ u, v, d: d + w.random() * 0.9 });
    }
    plots.sort((a, b) => a.d - b.d);
    const yaw = Math.atan2(t.fdx, t.fdz);
    for (const p of plots) for (const [a, b, r] of [[-2.6, -2.6, 0], [2.7, -2.2, 1], [-2.2, 2.7, 1], [2.6, 2.6, 0]]) {
      if (w.obstacles.length >= want) return;
      if (w.random() < 0.12) continue; // a yard here and there
      const u = p.u * 12 + a + w.random() * 0.8, v = p.v * 12 + b + w.random() * 0.8;
      w.obstacles.push({ x: R.x - t.fdz * u + t.fdx * v, z: R.z + t.fdx * u + t.fdz * v, radius: 1.9, yaw: yaw + r * Math.PI / 2 + (w.random() < 0.5 ? Math.PI : 0) + (w.random() - 0.5) * 0.16 });
    }
  }

  /** Put a force on the field: in line at the start, or marching on at the edge it comes from. */
  deploy(f: Force, side: number, initial: boolean) {
    const w = this.sim, S = this.sides[side], team = w.teams[side];
    const bats: Battalion[] = [];
    for (const u of f.units) {
      if (u.count <= 0) continue;
      const b = w.createBattalion(side, u.type, 0, 0, 0, 1);
      b.count = u.count; b.kills = u.kills; b.rank = u.rank; b.forming = false; b.tag = f.id;
      team.typeCount[u.type] += u.count;
      this.owner.set(b.id, f.id);
      S.brought += weight(u.type, u.count); S.men += u.count;
      bats.push(b);
    }
    S.forces.push({ ...f, units: [] });
    if (!bats.length) return;
    const d = f.from;
    const stand: LineSink = (bs, x0, z0, x1, z1) => {
      for (const p of planLine(bs, x0, z0, x1, z1)) {
        const b = p.b;
        b.ax = b.tx = b.ox = b.cx = clamp(p.x);
        b.az = b.tz = b.oz = b.cz = clamp(p.z);
        b.dx = b.odx = p.fx; b.dz = b.odz = p.fz;
        b.width = p.width; b.mode = 'idle';
      }
    };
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

  /** Levies on show in a visited town, in the order they were called up. */
  private levies: { b: Battalion; u: Unit; x: number; z: number; home: boolean }[] = [];
  private door = 0;
  /** Bring the levies on the field in line with the town's: new ones come out of their houses, others go back in. */
  levy(want: Unit[], ready = false) {
    const w = this.sim, t = this.town, d = this.spec.visit;
    if (!t || !d) return;
    for (const l of this.levies) if (!l.home && !want.includes(l.u)) { l.home = true; w.orderMove(l.b, t.x + d.x * 40, t.z + d.z * 40, -d.x, -d.z); }
    for (const u of want) {
      if (this.levies.some((l) => l.u === u && !l.home)) continue;
      // in front of the town, on both sides of the road, in as many rows as it takes
      let k = 0;
      while (this.levies.some((l) => !l.home && l.b.tag === -100 - k)) k++;
      const row = Math.floor(k / 4), lat = [-30, 30, -82, 82][k % 4], r = (w.ring ? 122 : 106) + row * 17;
      const x = t.x + d.x * r - d.z * lat, z = t.z + d.z * r + d.x * lat, from = 44 - (k % 3) * 9, side = ((k % 3) - 1) * 16;
      const b = w.createBattalion(this.defender, u.type, ready ? x : t.x + d.x * from - d.z * side, ready ? z : t.z + d.z * from + d.x * side, d.x, d.z);
      b.tag = -100 - k; b.kills = u.kills; b.rank = u.rank; b.forming = !ready;
      b.ax = b.tx = b.ox = b.cx; b.az = b.tz = b.oz = b.cz;
      b.count = ready ? Math.round(u.count) : 4;
      this.owner.set(b.id, GARRISON);
      w.teams[this.defender].typeCount[u.type] += b.count;
      this.levies.push({ b, u, x, z, home: false });
    }
  }
  /** A man called up steps out of one of the houses nearby. */
  private doorFor(b: Battalion): P2 | null {
    const H = this.sim.obstacles;
    if (b.tag > -100 || !H.length) return null;
    let best = H[0], bd = Infinity;
    for (let k = 0; k < 6; k++) { const h = H[Math.floor(Math.random() * H.length)], q = Math.hypot(h.x - b.ax, h.z - b.az); if (q < bd) { bd = q; best = h; } }
    return { x: best.x + Math.sin(best.yaw) * 2.6, z: best.z + Math.cos(best.yaw) * 2.6 };
  }
  /** The levies gather man by man, then march out; those sent home walk back and scatter. */
  private gather() {
    const w = this.sim, d = this.spec.visit!;
    this.door++;
    for (const l of this.levies) {
      const b = l.b, full = Math.round(l.u.count), n = w.teams[this.defender].typeCount;
      if (l.home) {
        if (b.moving || this.door % 3) continue;
        const k = Math.min(b.count, 5);
        b.count -= k; n[b.type] -= k;
        if (!b.count) w.dismiss(b);
      } else if (b.forming) {
        if (this.door % 2 === 0) { const k = Math.min(3, full - b.count); b.count += k; n[b.type] += k; }
        if (b.count >= full) w.orderMove(b, l.x, l.z, d.x, d.z);
      }
    }
    this.levies = this.levies.filter((l) => l.b.alive);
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
    if (this.levies.length) this.gather();
    if (v) {
      v.applyEvents(w.events);
      if (this.spec.visit) v.doors ??= (b) => this.doorFor(b);
      v.update(TICK);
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
    const str = [this.strengthOf(0), this.strengthOf(1)];
    for (let s = 0; s < 2; s++) {
      const S = this.sides[s];
      if (S.routing) { S.routT += 0.5; this.letGo(s); continue; }
      if (this.over) continue;
      const frac = str[s] / (S.brought || 1), odds = str[1 - s] / (str[s] || 1);
      if (frac < 0.15 || (frac < 0.3 && odds > 1.3) || (frac < 0.5 && odds > 3.2 && this.captains[s].enabled)) this.rout(s);
    }
    if (this.over) return;
    for (let s = 0; s < 2; s++) {
      if (w.batList.some((b) => b.team === s && b.count > 0)) continue;
      this.over = true; this.winner = 1 - s;
      this.reason = this.sides[s].escaped.size ? 'driven from the field' : 'destroyed';
      return;
    }
    // nobody could force a decision: the attackers give up
    if (w.time > 840 && !this.sides[0].routing && !this.sides[1].routing) this.rout(1 - this.defender, 'Night falls: the attackers withdraw');
  }

  /** The side breaks (or is ordered off): everyone makes for the edge they came from. */
  rout(side: number, text?: string) {
    const S = this.sides[side], w = this.sim;
    if (S.routing || this.over) return;
    S.routing = true; S.routT = 0;
    w.teams[side].mods.speed = 1.3;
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
      this.flee(b, d);
    }
  }

  private flee(b: Battalion, d: P2) {
    const reach = (p: number, v: number) => (Math.abs(v) < 1e-4 ? Infinity : (HALF - 4 - p * Math.sign(v)) / Math.abs(v));
    const t = Math.max(0, Math.min(reach(b.ax, d.x), reach(b.az, d.z)));
    this.sim.orderMove(b, b.ax + d.x * t, b.az + d.z * t, d.x, d.z);
  }

  /** Routers who reach the edge are safe; stragglers get away in the end. */
  private letGo(side: number) {
    const S = this.sides[side], w = this.sim;
    for (const b of w.batList.filter((q) => q.team === side)) {
      const out = Math.max(Math.abs(b.ax), Math.abs(b.az)) > HALF - 16 || (S.routT > 100 && b.melee < 0) || S.routT > 160;
      if (!out) {
        if (b.mode !== 'move') this.flee(b, Math.abs(b.ax) > Math.abs(b.az) ? { x: Math.sign(b.ax) || 1, z: 0 } : { x: 0, z: Math.sign(b.az) || 1 });
        continue;
      }
      const id = this.owner.get(b.id) ?? GARRISON;
      if (!S.escaped.has(id)) S.escaped.set(id, []);
      if (b.count > 0) S.escaped.get(id)!.push({ type: b.type, count: b.count, kills: b.kills, rank: b.rank });
      w.teams[side].typeCount[b.type] -= b.count;
      b.alive = false; b.selected = false;
      w.bats[b.id] = undefined;
      w.batList.splice(w.batList.indexOf(b), 1);
    }
  }

  /** The survivors of one force, wherever they are. */
  survivors(side: number, id: number): Unit[] {
    const out = (this.sides[side].escaped.get(id) ?? []).map((u) => ({ ...u }));
    for (const b of this.sim.batList) if (b.team === side && b.count > 0 && this.owner.get(b.id) === id) out.push({ type: b.type, count: b.count, kills: b.kills, rank: b.rank });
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
