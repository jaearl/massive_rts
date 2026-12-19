// One battle: a battlefield cut to fit its place, the real battalion simulation, a captain per side, routs and retreats.
// Runs headless; a watched battle also drives the visual Soldiers.
import { BT, HALF, RANK_KILLS, TICK, UNIT_STATS } from '../../core/config';
import { Battalion, Sim, planLine } from '../../core/sim';
import type { Soldiers } from '../../core/soldiers';
import { centroid, formArmy } from '../../core/tactics';
import { Captain } from './captain';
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
}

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
  /** Interpolation between the last two ticks. */
  alpha = 0;
  /** CPU ms per tick, smoothed. */
  ms = 0;
  private acc = 0;
  private owner = new Map<number, number>();
  private slots = new Map<string, number>();
  private check = 0;
  /** Things to tell the player ("The garrison breaks!"). */
  news: { text: string; side: number; arrival: boolean }[] = [];

  constructor(readonly spec: BattleSpec) {
    this.defender = spec.defender;
    const axis = spec.forces[1 - this.defender][0].from;
    if (spec.assault) this.town = { x: -axis.x * 105, z: -axis.z * 105 };
    const bases: (P2 | null)[] = [null, null];
    if (this.town) bases[this.defender] = this.town;
    this.ground = groundName(spec.place, spec.assault);
    const terrain = fieldTerrain({ seed: spec.seed, place: spec.place, axis, town: this.town });
    const w = this.sim = new Sim({ popCap: POP, seed: spec.seed, terrain, bases });
    w.econ = false;
    w.builders.length = 0;
    if (this.town) this.buildTown(spec.towers);
    for (let s = 0; s < 2; s++) for (const f of spec.forces[s]) this.deploy(f, s, true);
    this.captains = [new Captain(this, 0), new Captain(this, 1)];
  }

  private buildTown(towers: number) {
    const w = this.sim, t = w.teams[this.defender];
    const kinds = [BT.Farm, BT.Barracks, BT.PikeHall, BT.Farm, BT.Range, BT.Stable, BT.Farm, BT.Workshop];
    // prepared ground, stakes and parapets: defenders are harder to hurt, in a fortress most of all
    const works = 1.12 + towers * 0.035;
    for (let k = 0; k < t.mods.hp.length; k++) { t.mods.hp[k] = works; t.mods.arrowTaken[k] = 0.7; }
    let placed = 0, tw = 0;
    t.layout.forEach((sl, i) => {
      let type = -1;
      if (sl.kind === 'tower') { if (tw < towers) { type = BT.Tower; tw++; } }
      else if (placed < 16 && sl.d < 4.7) type = kinds[placed++ % kinds.length];
      if (type < 0) return;
      const b = w.placeBuilding(t, type, i, t.bases[0]);
      b.progress = 1; b.hp = b.maxHp;
    });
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
    // several forces on one road line up beside each other
    const key = `${side}:${Math.round(Math.atan2(d.z, d.x) * 1.3)}`, k = this.slots.get(key) ?? 0;
    this.slots.set(key, k + 1);
    const lat = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 110;
    const garrison = f.id === GARRISON, home = !!this.town && side === this.defender;
    let x: number, z: number;
    if (home && initial) {
      // town defenders stand before the gate, relief armies a little to the side of the garrison
      const o = this.spec.forces[1 - side][0].from, r = garrison ? 62 : 84;
      x = this.town!.x + o.x * r - o.z * (garrison ? 0 : 40); z = this.town!.z + o.z * r + o.x * (garrison ? 0 : 40);
    } else {
      const r = initial ? (this.town ? 120 : 88) : HALF - 42;
      x = d.x * r - d.z * lat; z = d.z * r + d.x * lat;
    }
    const lim = HALF - 25;
    x = Math.max(-lim, Math.min(lim, x)); z = Math.max(-lim, Math.min(lim, z));
    const face = home && initial ? this.spec.forces[1 - side][0].from : { x: -d.x, z: -d.z };
    const clamp = (v: number) => Math.max(-HALF + 4, Math.min(HALF - 4, v));
    formArmy(w, bats, x, z, face.x, face.z, Math.min(260, 80 + bats.length * 14), false, (bs, x0, z0, x1, z1) => {
      for (const p of planLine(bs, x0, z0, x1, z1)) {
        const b = p.b;
        b.ax = b.tx = b.ox = b.cx = clamp(p.x);
        b.az = b.tz = b.oz = b.cz = clamp(p.z);
        b.dx = b.odx = p.fx; b.dz = b.odz = p.fz;
        b.width = p.width; b.mode = 'idle';
      }
    });
    if (!initial) {
      // march on towards the fight and form up; captain or player takes it from there
      formArmy(w, bats, d.x * 120, d.z * 120, -d.x, -d.z, 200, true);
      this.news.push({ text: `${f.name} arrives from the ${compass(d)}`, side, arrival: true });
    }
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
    for (const c of this.captains) c.update(TICK);
    w.step();
    if (v) {
      v.applyEvents(w.events);
      v.update(TICK);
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
      // the town changes hands: nobody burns down what they have just won
      for (const b of w.buildings) if (b.team === side && b.alive) { b.team = 1 - side; b.hp = 1e9; }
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
