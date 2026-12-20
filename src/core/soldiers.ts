// Client-side soldiers. Purely visual: every player's machine places, animates and removes individual
// soldiers to match the authoritative battalion state (count, anchor, facing, width, melee contact)
// and the events from the sim. Nothing here feeds back into the simulation, so none of it is networked.
import { BT, HALF, RUN, TICK, UNIT_STATS, UT } from './config';
import { SpatialGrid } from './grid';
import { Piles } from './piles';
import type { Battalion, Sim, SimEvent } from './sim';

/** What killed a man: a blow in melee, an arrow, a catapult stone, or being ridden down by charging cavalry. */
export enum Cause { Blow = 0, Arrow, Stone, Charge }

export interface DeathEvent {
  x: number; z: number; team: number; type: number;
  /** His slot in the soldier arrays (may be reused soon), battalion, facing and velocity. */
  i: number; bat: number; face: number; vx: number; vz: number;
  cause: Cause;
  /** Unit vector: the way the blow pushed him. */
  hx: number; hz: number;
}

const MAXP = 6000;

interface Vis { ax: number; az: number; ang: number; crowded: boolean; settled: boolean; n: number; width: number; sp: number; /** Seconds in melee so far. */ contact: number; /** 0 in ranks, 1 a running crowd. */ rabble: number; }

const PI2 = Math.PI * 2;
function wrap(a: number) { return a > Math.PI ? a - PI2 : a < -Math.PI ? a + PI2 : a; }

interface Frame {
  b: Battalion;
  v: Vis;
  cx: number; cz: number; r: number;
  fx: number; fz: number; hw: number; hd: number;
}

/** Separating-axis test for two formation rectangles (centre, facing, half width/depth). */
function boxesOverlap(A: Frame, B: Frame) {
  const dx = B.cx - A.cx, dz = B.cz - A.cz;
  const axes = [[A.fx, A.fz], [-A.fz, A.fx], [B.fx, B.fz], [-B.fz, B.fx]];
  for (const [ax, az] of axes) {
    const ra = A.hd * Math.abs(ax * A.fx + az * A.fz) + A.hw * Math.abs(-ax * A.fz + az * A.fx);
    const rb = B.hd * Math.abs(ax * B.fx + az * B.fz) + B.hw * Math.abs(-ax * B.fz + az * B.fx);
    if (Math.abs(dx * ax + dz * az) > ra + rb) return false;
  }
  return true;
}

export interface SoldierOptions {
  /** Most soldiers shown at once (default: both teams at the population cap). */
  max?: number;
  /** Half-size of the area around `focus` where soldiers push each other apart (default: the whole map). */
  reach?: number;
}

export class Soldiers {
  /** On huge maps: only battalions this accepts get individual soldiers; the others stay pure sim state. */
  shown: ((b: Battalion) => boolean) | null = null;
  /** Battalions entering the shown set appear standing in formation, not walking in. */
  private placed = new Set<number>();
  readonly max: number;
  alive: Uint8Array; team: Uint8Array; type: Uint8Array; moving: Uint8Array;
  bat: Int32Array; slot: Int32Array; cellIdx: Int32Array;
  x: Float32Array; z: Float32Array; px: Float32Array; pz: Float32Array; face: Float32Array; rad: Float32Array;
  vx: Float32Array; vz: Float32Array;
  private sepMask: Uint8Array;
  /** Smoothed copy of each battalion's anchor and facing: soldiers follow this, not the raw sim state. */
  private vis = new Map<number, Vis>();
  hi = 0;
  count = 0;
  private free: number[] = [];
  private lists = new Map<number, number[]>();
  private shape = new Map<number, { dx: number; dz: number; width: number }>();
  private grid: SpatialGrid;
  /** Seconds of battle shown so far, and the length of the last update: `time - (1 - alpha) * step` is the moment on screen. */
  time = 0;
  step = TICK;
  /** Missiles on their way to a battalion: where from, and when stones land (to tell who dies of what). */
  private shots = new Map<number, { x: number; z: number; sx: number; sz: number; stones: number[] }>();
  private rnd = Math.random;
  deaths: DeathEvent[] = [];
  /** Where a man joining this battalion appears (default: in its middle). */
  doors: ((b: Battalion) => { x: number; z: number } | null) | null = null;
  /** Heaps of the dead; whoever draws the dead lays them there. */
  piles = new Piles();
  /** How high each man stands on the dead (m), and how much he leans into the climb. */
  lift: Float32Array; lean: Float32Array;
  /** Where catapult stones landed since the renderer last looked (cosmetic). */
  impacts: number[] = [];

  // cosmetic projectiles
  pAlive = new Uint8Array(MAXP);
  pT = new Float32Array(MAXP); pDur = new Float32Array(MAXP);
  pSx = new Float32Array(MAXP); pSy = new Float32Array(MAXP); pSz = new Float32Array(MAXP);
  pEx = new Float32Array(MAXP); pEy = new Float32Array(MAXP); pEz = new Float32Array(MAXP);
  pArc = new Float32Array(MAXP); pKind = new Uint8Array(MAXP);
  pHi = 0;
  private pFree: number[] = [];

  constructor(readonly sim: Sim, opts: SoldierOptions = {}) {
    const m = opts.max ?? sim.popCap * 2 + 400;
    this.max = m;
    this.alive = new Uint8Array(m); this.team = new Uint8Array(m); this.type = new Uint8Array(m); this.moving = new Uint8Array(m);
    this.bat = new Int32Array(m); this.slot = new Int32Array(m); this.cellIdx = new Int32Array(m);
    this.lift = new Float32Array(m); this.lean = new Float32Array(m);
    this.x = new Float32Array(m); this.z = new Float32Array(m); this.px = new Float32Array(m); this.pz = new Float32Array(m);
    this.face = new Float32Array(m); this.rad = new Float32Array(m);
    this.vx = new Float32Array(m); this.vz = new Float32Array(m); this.sepMask = new Uint8Array(m);
    this.grid = new SpatialGrid(3, m, opts.reach);
  }

  /** Centre of the area where soldiers are shown (with `reach`). */
  focus(x: number, z: number) { this.grid.ox = x; this.grid.oz = z; }

  /** Show a battalion's soldiers at their slots, already in step, so nobody sees them appear. */
  private place(b: Battalion) {
    const ang = Math.atan2(b.dx, b.dz);
    this.vis.set(b.id, { ax: b.ax, az: b.az, ang, crowded: false, settled: false, n: 0, width: 0, sp: 0, contact: 0, rabble: 0 });
    this.shape.set(b.id, { dx: b.dx, dz: b.dz, width: b.width });
    const n = b.count, w = Math.max(1, Math.min(b.width, n)), rows = Math.ceil(n / w), sp = b.spacing;
    const d = Math.hypot(b.tx - b.ax, b.tz - b.az), mods = this.sim.teams[b.team].mods;
    const v = b.moving && d > 0.5 ? UNIT_STATS[b.type].speed * mods.speed * mods.speedT[b.type] * b.pace * 0.92 : 0;
    const vx = v ? ((b.tx - b.ax) / d) * v : 0, vz = v ? ((b.tz - b.az) / d) * v : 0;
    for (let k = 0; k < n; k++) {
      const row = (k / w) | 0, inRow = row === rows - 1 ? n - row * w : w, lat = (k - row * w - (inRow - 1) / 2) * sp;
      const before = this.count;
      this.add(b, 0, 0);
      if (this.count === before) return; // full
      const list = this.lists.get(b.id)!, i = list[list.length - 1];
      this.x[i] = this.px[i] = b.ax - b.dz * lat - b.dx * row * sp;
      this.z[i] = this.pz[i] = b.az + b.dx * lat - b.dz * row * sp;
      this.vx[i] = vx; this.vz[i] = vz; this.moving[i] = v ? 1 : 0;
    }
  }

  /** Forget a battalion's soldiers without corpses (it left the shown set). */
  private unplace(id: number) {
    const list = this.lists.get(id);
    if (list) { while (list.length) this.removeAt(list, list.length - 1, false); this.lists.delete(id); }
    this.vis.delete(id); this.shape.delete(id); this.placed.delete(id);
  }

  /** Battalion's soldier list (slot order: front rank first). */
  of(batId: number) { return this.lists.get(batId); }

  // ------------------------------------------------------------------ add / remove

  private add(b: Battalion, x: number, z: number) {
    let i: number;
    if (this.free.length) i = this.free.pop()!;
    else if (this.hi < this.max) i = this.hi++;
    else return;
    let list = this.lists.get(b.id);
    if (!list) { list = []; this.lists.set(b.id, list); }
    this.alive[i] = 1; this.team[i] = b.team; this.type[i] = b.type; this.bat[i] = b.id;
    this.x[i] = this.px[i] = x + (this.rnd() - 0.5) * 3;
    this.z[i] = this.pz[i] = z + (this.rnd() - 0.5) * 3;
    this.face[i] = Math.atan2(b.dx, b.dz);
    this.vx[i] = 0; this.vz[i] = 0; this.lift[i] = 0; this.lean[i] = 0;
    this.rad[i] = UNIT_STATS[b.type].radius;
    this.slot[i] = list.length;
    list.push(i);
    this.count++;
  }

  private removeAt(list: number[], k: number, corpse: boolean, cause = Cause.Blow, hx = 0, hz = 0) {
    const i = list[k];
    const last = list.pop()!;
    if (last !== i) { list[k] = last; this.slot[last] = k; } // a soldier from the back steps into the gap
    this.alive[i] = 0;
    this.free.push(i);
    this.count--;
    if (corpse && this.deaths.length < 800) {
      if (!hx && !hz) { hx = -Math.sin(this.face[i]); hz = -Math.cos(this.face[i]); }
      this.deaths.push({ x: this.x[i], z: this.z[i], team: this.team[i], type: this.type[i], i, bat: this.bat[i], face: this.face[i], vx: this.vx[i], vz: this.vz[i], cause, hx, hz });
    }
  }

  private kill(b: Battalion | undefined, list: number[], n: number, melee: boolean) {
    const files = b ? b.files : 10;
    // what did it, and from which side
    let cause = Cause.Blow, hx = 0, hz = 0, stone = -1;
    if (melee) {
      const e = b && b.melee >= 0 ? this.sim.bats[b.melee] : undefined;
      if (b && e) {
        const d = Math.hypot(b.cx - e.cx, b.cz - e.cz) || 1;
        hx = (b.cx - e.cx) / d; hz = (b.cz - e.cz) / d;
        if (e.type === UT.Cav && (this.vis.get(e.id)?.contact ?? 1) < 0.15) cause = Cause.Charge;
      }
    } else if (list.length) {
      const s = this.shots.get(this.bat[list[0]]), tol = this.step * 1.5 + 0.02;
      cause = Cause.Arrow;
      if (s) {
        const hit = s.stones.findIndex((t) => Math.abs(t - this.time) < tol);
        if (hit >= 0) { cause = Cause.Stone; s.stones.splice(hit, 1); stone = this.landing(list); }
        const x0 = this.x[list[0]] - (hit >= 0 ? s.sx : s.x), z0 = this.z[list[0]] - (hit >= 0 ? s.sz : s.z), d = Math.hypot(x0, z0) || 1;
        hx = x0 / d; hz = z0 / d;
      }
    }
    for (let k = 0; k < n && list.length; k++) {
      // melee losses come from the fighting ranks, missile losses from anywhere
      const span = melee ? Math.min(list.length, files * 2) : list.length;
      let at = (this.rnd() * span) | 0;
      if (stone >= 0) {
        // men standing where the stone comes down are thrown away from it
        let best = Infinity;
        for (let q = 0; q < 24; q++) {
          const c = (this.rnd() * span) | 0, i = list[c], dx = this.x[i] - this.pEx[stone], dz = this.z[i] - this.pEz[stone], dd = dx * dx + dz * dz;
          if (dd < best) { best = dd; at = c; const d = Math.sqrt(dd) + 0.01; if (d < 8) { hx = dx / d; hz = dz / d; } }
        }
      }
      this.removeAt(list, at, true, cause, hx, hz);
    }
  }

  /** The catapult stone that is coming down on these men right now, or -1. */
  private landing(list: number[]) {
    const i = list[(list.length / 2) | 0];
    let best = -1, bt = 0.5;
    for (let p = 0; p < this.pHi; p++) {
      if (!this.pAlive[p] || this.pKind[p] !== 1 || Math.hypot(this.pEx[p] - this.x[i], this.pEz[p] - this.z[i]) > 40) continue;
      const left = Math.abs(this.pDur[p] - this.pT[p]);
      if (left < bt) { bt = left; best = p; }
    }
    return best;
  }

  private aim(from: number, to: number, stone: boolean, t: number) {
    const a = from <= -2 ? this.sim.buildings[-from - 2] : this.sim.bats[from];
    if (!a || to < 0) return;
    const x = 'cx' in a ? a.cx : a.x, z = 'cz' in a ? a.cz : a.z;
    let s = this.shots.get(to);
    if (!s) { s = { x, z, sx: x, sz: z, stones: [] }; this.shots.set(to, s); }
    if (stone) { s.sx = x; s.sz = z; s.stones.push(this.time + t); if (s.stones.length > 8) s.stones.shift(); } else { s.x = x; s.z = z; }
  }

  // ------------------------------------------------------------------ events from the sim

  applyEvents(events: SimEvent[]) {
    const sim = this.sim;
    for (const e of events) {
      if (e.k === 'spawn') {
        const b = sim.bats[e.bat];
        if (b && (!this.shown || this.placed.has(b.id))) for (let k = 0; k < e.n; k++) this.add(b, e.x, e.z);
      } else if (e.k === 'death') {
        const list = this.lists.get(e.bat);
        if (list) this.kill(sim.bats[e.bat], list, e.n, e.melee);
      } else if (e.k === 'volley') {
        if (!e.at) this.aim(e.from, e.to, e.stone, e.t);
        if (!this.shown || this.placed.has(e.from) || this.placed.has(e.to)) this.volley(e.from, e.to, e.n, e.stone, e.t, e.at);
      } else if (e.k === 'merge') {
        // move the soldiers over to the other battalion's list (no corpses)
        const from = this.lists.get(e.from), b = sim.bats[e.to];
        if (from && b && (!this.shown || this.placed.has(b.id))) {
          let to = this.lists.get(e.to);
          if (!to) { to = []; this.lists.set(e.to, to); }
          for (const i of from) { this.bat[i] = e.to; this.slot[i] = to.length; to.push(i); }
          from.length = 0;
          this.lists.delete(e.from);
          this.vis.delete(e.from);
          const v = this.vis.get(e.to);
          if (v) v.settled = false;
        }
      } else if (e.k === 'gone') {
        this.shots.delete(e.bat);
        const list = this.lists.get(e.bat);
        if (list) { while (list.length) this.removeAt(list, list.length - 1, true); this.lists.delete(e.bat); }
      }
    }
  }

  private pointOf(ref: number, top: boolean) {
    const sim = this.sim;
    if (ref <= -2) {
      const bl = sim.buildings[-ref - 2];
      return { x: bl.x + (this.rnd() - 0.5) * bl.radius, z: bl.z + (this.rnd() - 0.5) * bl.radius, y: top ? 10 : 1.5 };
    }
    const list = this.lists.get(ref);
    if (list && list.length) {
      const i = list[(this.rnd() * list.length) | 0];
      return { x: this.x[i], z: this.z[i], y: 1.4 };
    }
    const b = sim.bats[ref];
    return b ? { x: b.cx, z: b.cz, y: 1.4 } : null;
  }

  private volley(from: number, to: number, n: number, stone: boolean, t: number, at?: { x: number; z: number }) {
    const shots = stone ? Math.min(n, 8) : Math.min(n, 28);
    for (let k = 0; k < shots; k++) {
      const s = this.pointOf(from, true), e = at ? { x: at.x + (this.rnd() - 0.5) * 22, z: at.z + (this.rnd() - 0.5) * 22, y: 0 } : this.pointOf(to, false);
      if (!s || !e) return;
      let p: number;
      if (this.pFree.length) p = this.pFree.pop()!;
      else if (this.pHi < MAXP) p = this.pHi++;
      else return;
      const ter = this.sim.terrain;
      const dist = Math.hypot(e.x - s.x, e.z - s.z);
      this.pAlive[p] = 1;
      this.pT[p] = -this.rnd() * 0.25; // stagger the volley a little
      this.pDur[p] = t * (0.9 + this.rnd() * 0.2);
      this.pSx[p] = s.x; this.pSz[p] = s.z; this.pSy[p] = ter.height(s.x, s.z) + s.y;
      const sc = stone ? 1.5 : 0.8;
      this.pEx[p] = e.x + (this.rnd() - 0.5) * sc; this.pEz[p] = e.z + (this.rnd() - 0.5) * sc;
      this.pEy[p] = ter.height(this.pEx[p], this.pEz[p]) + 0.5;
      this.pArc[p] = dist * (stone ? 0.35 : 0.18);
      this.pKind[p] = stone ? 1 : 0;
    }
  }

  // ------------------------------------------------------------------ per-tick update

  update(dt = TICK) {
    this.time += dt; this.step = dt;
    const sim = this.sim;
    if (this.shown) {
      for (const b of sim.batList) {
        const on = b.count > 0 && this.shown(b), was = this.placed.has(b.id);
        if (on && !was) { this.unplace(b.id); this.place(b); this.placed.add(b.id); }
        else if (!on && was) this.unplace(b.id);
      }
      for (const id of this.placed) if (!sim.bats[id]) this.placed.delete(id);
    }
    // reconcile with the authoritative counts (handles late joiners / dropped events)
    for (const [id, list] of this.lists) {
      const b = sim.bats[id];
      if (!b) { while (list.length) this.removeAt(list, list.length - 1, true); this.lists.delete(id); this.vis.delete(id); continue; }
      if (list.length > b.count) this.kill(b, list, list.length - b.count, b.melee >= 0);
    }
    for (const b of sim.batList) {
      if (this.shown && !this.placed.has(b.id)) continue;
      const list = this.lists.get(b.id);
      const have = list ? list.length : 0;
      for (let k = have; k < b.count; k++) { const p = this.doors?.(b); this.add(b, p ? p.x : b.cx, p ? p.z : b.cz); }
    }

    for (let k = 0; k < this.pHi; k++) {
      if (!this.pAlive[k]) continue;
      this.pT[k] += dt;
      if (this.pT[k] >= this.pDur[k]) {
        this.pAlive[k] = 0; this.pFree.push(k);
        if (this.pKind[k] === 1 && this.impacts.length < 400) this.impacts.push(this.pEx[k], this.pEz[k]);
      }
    }

    // ---- smoothed battalion frames: filters out any twitch in the sim's anchor/facing
    const kPos = 1 - Math.exp(-dt * 6), kAng = 1 - Math.exp(-dt * 4);
    const frames: Frame[] = [];
    for (const b of sim.batList) {
      const list = this.lists.get(b.id);
      if (!list || !list.length) continue;
      const want = Math.atan2(b.dx, b.dz);
      let v = this.vis.get(b.id);
      if (!v) { v = { ax: b.ax, az: b.az, ang: want, crowded: false, settled: false, n: 0, width: 0, sp: 0, contact: 0, rabble: 0 }; this.vis.set(b.id, v); }
      const oax = v.ax, oaz = v.az, oang = v.ang;
      if (Math.abs(b.ax - v.ax) + Math.abs(b.az - v.az) > 40) { v.ax = b.ax; v.az = b.az; }
      v.ax += (b.ax - v.ax) * kPos;
      v.az += (b.az - v.az) * kPos;
      let da = want - v.ang;
      da = Math.atan2(Math.sin(da), Math.cos(da));
      v.ang = wrap(v.ang + da * kAng);
      // a settled formation whose frame didn't move can skip the per-soldier update entirely
      const still = Math.abs(v.ax - oax) + Math.abs(v.az - oaz) < 0.002 && Math.abs(v.ang - oang) < 0.0005 && v.n === list.length && v.width === b.width && v.sp === b.spacing && b.melee < 0;
      v.rabble += ((b.broken ? 1 : 0) - v.rabble) * (1 - Math.exp(-dt * (b.broken ? 1.6 : 0.9)));
      if (v.rabble < 0.01) v.rabble = 0;
      if (!still || v.rabble) v.settled = false;
      v.n = list.length; v.width = b.width; v.sp = b.spacing;
      v.contact = b.melee >= 0 ? v.contact + dt : 0;
      v.crowded = false;
      this.maybeReform(b, list, v.ang);
      const fdx = Math.sin(v.ang), fdz = Math.cos(v.ang);
      const half = b.depth / 2;
      frames.push({ b, v, cx: v.ax - fdx * half, cz: v.az - fdz * half, r: b.radius + 1, fx: fdx, fz: fdz, hw: b.frontage / 2 + 0.6, hd: half + 0.6 });
    }
    // formations that overlap another formation (friend or foe) are the only ones that need soldier separation
    for (let a = 0; a < frames.length; a++) {
      const A = frames[a];
      for (let c = a + 1; c < frames.length; c++) {
        const C = frames[c];
        const dx = A.cx - C.cx, dz = A.cz - C.cz, rr = A.r + C.r;
        if (dx * dx + dz * dz < rr * rr && boxesOverlap(A, C)) { A.v.crowded = true; C.v.crowded = true; }
      }
    }

    const X = this.x, Z = this.z, VX = this.vx, VZ = this.vz, ter = sim.terrain, mask = this.sepMask;
    const heaps = this.piles.empty ? null : this.piles, kLift = 1 - Math.exp(-dt * 7);
    const kVel = Math.min(1, dt * 10), kFace = 1 - Math.exp(-dt * 6);
    for (const { b, v } of frames) {
      const list = this.lists.get(b.id)!;
      if (v.settled && !v.crowded) {
        for (const i of list) { this.px[i] = X[i]; this.pz[i] = Z[i]; mask[i] = 0; }
        if (heaps) for (const i of list) { this.lift[i] += (heaps.height(X[i], Z[i]) * 0.9 - this.lift[i]) * kLift; this.lean[i] *= 1 - kLift; }
        continue;
      }
      let maxErr = 0, maxV = 0, maxTurn = 0;
      // on the way somewhere men look where they walk; they turn to the front again as they arrive
      const going = b.melee < 0 && Math.hypot(b.tx - v.ax, b.tz - v.az) > 2;
      const forest = 1 - ter.forestAt(v.ax, v.az) * 0.45;
      const st = UNIT_STATS[b.type];
      const n = list.length;
      const w = Math.max(1, Math.min(b.width, n));
      const rows = Math.ceil(n / w);
      const sp = b.spacing;
      const fdx = Math.sin(v.ang), fdz = Math.cos(v.ang);
      const rx = -fdz, rz = fdx;
      const e = b.melee >= 0 ? sim.bats[b.melee] : undefined;
      let ux = 0, uz = 0;
      if (e) { const dx = e.cx - b.cx, dz = e.cz - b.cz, d = Math.sqrt(dx * dx + dz * dz) || 1; ux = dx / d; uz = dz / d; }
      const target = !e && b.engageBat >= 0; // shooting: the sim already turns the formation to face the target
      const mods = sim.teams[b.team].mods;
      const spd = st.speed * mods.speed * mods.speedT[b.type] * b.pace * (b.run || b.broken ? RUN.speed : 1);
      // near town walls every man has to find the opening for himself
      const ring = sim.ring && Math.abs(Math.hypot(b.cx - sim.ring.x, b.cz - sim.ring.z) - sim.ring.r) < b.radius + 22 ? sim.ring : null;
      const crowded = v.crowded ? 1 : 0;
      for (let k = 0; k < n; k++) {
        const i = list[k];
        this.px[i] = X[i]; this.pz[i] = Z[i];
        mask[i] = crowded;
        const row = (k / w) | 0;
        const col = k - row * w;
        const rowCount = row === rows - 1 ? n - row * w : w;
        const lat = (col - (rowCount - 1) / 2) * sp;
        let gx = v.ax + rx * lat - fdx * row * sp;
        let gz = v.az + rz * lat - fdz * row * sp;
        let fx = fdx, fz = fdz;
        if (v.rabble) {
          // a crowd, not a formation: every man keeps a place of his own in it
          const h = Math.sin(i * 12.9898) * 43758.5453, h2 = Math.sin(i * 78.233) * 12543.853, p = (h - Math.floor(h) - 0.5) * 9 * v.rabble, q = (h2 - Math.floor(h2) - 0.6) * 14 * v.rabble;
          gx += rx * p + fdx * q; gz += rz * p + fdz * q;
        }
        if (e && row < 2) {
          // front ranks lean into the enemy, swaying slowly
          const press = 0.6 + 0.15 * Math.sin(this.time * 1.1 + i * 2.3);
          gx += ux * press; gz += uz * press;
          fx = ux; fz = uz;
        }
        let side = false;
        if (ring) {
          side = ring.inside(X[i], Z[i]);
          if (side !== ring.inside(gx, gz)) { const p = ring.way(b.team, X[i], Z[i], gx, gz, b.pass); gx = p.x; gz = p.z; }
        }
        // steer toward the slot: speed proportional to distance (no overshoot), velocity eased (no snapping)
        const ex = gx - X[i], ez = gz - Z[i];
        const dist = Math.sqrt(ex * ex + ez * ez);
        let maxS = spd * forest * (dist > 4 ? 1.5 : 1.15);
        if (heaps) {
          // up and over the dead: slow on the way up, unsure of foot on top
          const h = heaps.height(X[i], Z[i]), v0 = Math.sqrt(VX[i] * VX[i] + VZ[i] * VZ[i]);
          let up = 0;
          if (v0 > 0.15) up = (heaps.height(X[i] + VX[i] / v0 * 0.6, Z[i] + VZ[i] / v0 * 0.6) - h) / 0.6;
          if (h > 0.04 || up > 0.04) maxS *= Math.max(0.32, 1 / (1 + 0.8 * Math.min(h, 1) + 1.6 * Math.max(0, up)) * (0.85 + 0.15 * Math.sin(this.time * 5 + i * 1.7)));
          this.lift[i] += (h * 0.9 - this.lift[i]) * kLift;
          const want = Math.max(-0.22, Math.min(0.42, up * 0.45));
          this.lean[i] += (want - this.lean[i]) * kLift;
        }
        if (dist > maxErr) maxErr = dist;
        let wx = 0, wz = 0;
        if (dist > 0.02) { const s = Math.min(maxS, dist * 2.5) / dist; wx = ex * s; wz = ez * s; }
        VX[i] += (wx - VX[i]) * kVel;
        VZ[i] += (wz - VZ[i]) * kVel;
        X[i] += VX[i] * dt;
        Z[i] += VZ[i] * dt;
        if (ring && ring.inside(X[i], Z[i]) !== side) {
          // through an opening, or not at all
          const a = ring.angle(X[i], Z[i]), q = ring.index(a), off = Math.hypot(X[i] - ring.x, Z[i] - ring.z) * Math.sin(a - ring.angleOf(q));
          if (!ring.passable(q, b.team) || Math.abs(off) > ring.half(q)) { X[i] = this.px[i]; Z[i] = this.pz[i]; }
        }
        const speed = Math.sqrt(VX[i] * VX[i] + VZ[i] * VZ[i]);
        if (speed > maxV) maxV = speed;
        if (speed > spd * 0.35) this.moving[i] = 1; else if (speed < spd * 0.15) this.moving[i] = 0;
        if (going ? speed > spd * 0.3 : speed > spd * 0.5 && dist > 1.5) { fx = VX[i]; fz = VZ[i]; }
        const da = wrap(Math.atan2(fx, fz) - this.face[i]);
        if (da > 0.002 || da < -0.002) this.face[i] = wrap(this.face[i] + da * kFace);
        if (da > maxTurn) maxTurn = da; else if (-da > maxTurn) maxTurn = -da;
      }
      // everyone in place and at rest: skip this formation until its frame moves again
      if (!e && !target && maxErr < 0.06 && maxV < 0.05 && maxTurn < 0.03) v.settled = true;
    }
    this.separate(frames);
  }

  /** Re-sort soldiers into slots when the formation turns or changes width, so they cross paths least. */
  private maybeReform(b: Battalion, list: number[], ang: number) {
    const fx = Math.sin(ang), fz = Math.cos(ang);
    const s = this.shape.get(b.id);
    if (s && s.width === b.width && s.dx * fx + s.dz * fz > 0.96) return;
    this.shape.set(b.id, { dx: fx, dz: fz, width: b.width });
    if (!s) return;
    const w = Math.max(1, Math.min(b.width, list.length));
    const X = this.x, Z = this.z, rx = -fz, rz = fx;
    const arr = list.slice().sort((a, c) => (X[c] * fx + Z[c] * fz) - (X[a] * fx + Z[a] * fz));
    let k = 0;
    for (let r = 0; r < arr.length; r += w) {
      const row = arr.slice(r, r + w).sort((a, c) => (X[a] * rx + Z[a] * rz) - (X[c] * rx + Z[c] * rz));
      for (const i of row) { list[k] = i; this.slot[i] = k; k++; }
    }
  }

  /**
   * Visual-only push apart, run only for soldiers of formations that overlap another formation
   * (inside a formation the slots never overlap). Soft, so it doesn't fight the slot steering.
   */
  private separate(frames: Frame[]) {
    const X = this.x, Z = this.z, R = this.rad, grid = this.grid, mask = this.sepMask;
    let any = false;
    for (const f of frames) if (f.v.crowded) { any = true; break; }
    if (any) {
      for (let i = 0; i < this.hi; i++) if (!this.alive[i]) mask[i] = 0;
      grid.rebuild(mask, X, Z, this.hi, this.cellIdx);
      const d = grid.dim, start = grid.start, items = grid.items;
      // cap the work per cell: a pile-up (e.g. a whole army spawned on one spot) must not go quadratic
      const CAP = 16;
      const pair = (a0: number, a1: number, b0: number, b1: number, same: boolean) => {
        a1 = Math.min(a1, a0 + CAP); b1 = Math.min(b1, b0 + CAP);
        for (let a = a0; a < a1; a++) {
          const i = items[a];
          const ri = R[i];
          let xi = X[i], zi = Z[i];
          for (let q = same ? a + 1 : b0; q < b1; q++) {
            const j = items[q];
            const dx = X[j] - xi, dz = Z[j] - zi;
            const rs = ri + R[j];
            const dd = dx * dx + dz * dz;
            if (dd >= rs * rs) continue;
            if (dd < 1e-6) { X[j] += 0.03; continue; }
            const dist = Math.sqrt(dd);
            const push = (rs - dist) * 0.3 / dist;
            xi -= dx * push; zi -= dz * push;
            X[j] += dx * push; Z[j] += dz * push;
          }
          X[i] = xi; Z[i] = zi;
        }
      };
      for (let cz = 0; cz < d; cz++) {
        for (let cx = 0; cx < d; cx++) {
          const c = cz * d + cx;
          const s0 = start[c], e0 = start[c + 1];
          if (s0 === e0) continue;
          pair(s0, e0, 0, 0, true);
          if (cx + 1 < d) pair(s0, e0, start[c + 1], start[c + 2], false);
          if (cz + 1 < d) {
            const n = c + d;
            pair(s0, e0, start[n], start[n + 1], false);
            if (cx > 0) pair(s0, e0, start[n - 1], start[n], false);
            if (cx + 1 < d) pair(s0, e0, start[n + 1], start[n + 2], false);
          }
        }
      }
    }
    // keep soldiers out of buildings (checked per formation, only near buildings)
    const solid: { x: number; z: number; radius: number }[] = this.sim.buildings.filter((bl) => bl.alive && bl.type < BT.Wall);
    if (this.sim.obstacles.length) for (const o of this.sim.obstacles) if (o.radius > 0) solid.push(o);
    for (const bl of solid) {
      const Rb = bl.radius + 0.4;
      for (const f of frames) {
        const dx0 = f.cx - bl.x, dz0 = f.cz - bl.z, rr = f.r + Rb + 2;
        if (dx0 * dx0 + dz0 * dz0 > rr * rr) continue;
        const list = this.lists.get(f.b.id);
        if (!list) continue;
        for (const j of list) {
          const dx = X[j] - bl.x, dz = Z[j] - bl.z;
          const r = Rb + R[j];
          const dd = dx * dx + dz * dz;
          if (dd < r * r && dd > 1e-8) { const dist = Math.sqrt(dd); X[j] = bl.x + (dx / dist) * r; Z[j] = bl.z + (dz / dist) * r; }
        }
      }
    }
    for (let i = 0; i < this.hi; i++) {
      if (!this.alive[i]) continue;
      if (X[i] < -HALF + 1) X[i] = -HALF + 1; else if (X[i] > HALF - 1) X[i] = HALF - 1;
      if (Z[i] < -HALF + 1) Z[i] = -HALF + 1; else if (Z[i] > HALF - 1) Z[i] = HALF - 1;
    }
  }
}