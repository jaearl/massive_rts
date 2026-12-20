// A ring of town walls on a battlefield: segments and gates (each a Building), who may pass where, and the way through.
import { BT } from './config';
import type { Dock } from './siege';

export interface RingPart { id: number; alive: boolean; type: number; x: number; z: number; }

export const WALL_PARTS = 44;
const STEP = (Math.PI * 2) / WALL_PARTS;
export const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class WallRing {
  /** Wall pieces in order; piece 0 is the main gate, facing (fx, fz). Every quarter has a gate. */
  parts: RingPart[] = [];
  /** Gates stand open to everybody (the town has fallen or is at peace). */
  open = false;
  /** Pieces knocked down. */
  breaches = 0;
  /** Pieces never built so far (counted as breaches too: anybody can walk through). */
  gaps = 0;
  /** How far each piece has been built, 0 to 1. */
  raised: number[] = [];
  /** Pieces that came down and are being built up again: how far (-1: not). */
  mend: number[] = new Array(WALL_PARTS).fill(-1);
  /** Gates opened by enemies who got in, and how long somebody has been at the bars. */
  forced: boolean[] = new Array(WALL_PARTS).fill(false);
  work: number[] = new Array(WALL_PARTS).fill(0);
  /** Ladders and siege towers standing against the wall. */
  docks: Dock[] = [];
  /** Ways in without climbing: breaches, gaps and gates thrown open. */
  get ways() { return this.breaches + (this.forced.some((f, k) => f && this.parts[k].alive) ? 1 : 0); }
  /** Distance from the middle to the (straight) piece of wall in this direction. */
  poly(a: number) { return this.r / Math.cos(a - Math.round(a / STEP) * STEP); }
  /** How high men stand on the wall walk there: up and over the gatehouses. */
  heightAt(a: number) { const k = this.index(a), off = Math.abs(wrapAngle(a - this.angleOf(k))) * this.r; return this.parts[k]?.alive === false ? 0.8 : WallRing.isGate(k) && off < 4.2 ? 8.85 : 6.15; }
  constructor(public team: number, readonly x: number, readonly z: number, readonly r: number, readonly fx: number, readonly fz: number) {}

  static isGate(k: number) { return k % (WALL_PARTS / 4) === 0; }
  /** Walls are built from the main gate outwards, on both sides at once: the i-th piece to go up. */
  static nth(i: number) { return i === 0 ? 0 : i % 2 ? (i + 1) / 2 : WALL_PARTS - i / 2; }
  angleOf(k: number) { return k * STEP; }
  angle(x: number, z: number) { const dx = x - this.x, dz = z - this.z; return Math.atan2(-dx * this.fz + dz * this.fx, dx * this.fx + dz * this.fz); }
  index(a: number) { return ((Math.round(a / STEP) % WALL_PARTS) + WALL_PARTS) % WALL_PARTS; }
  /** World point at angle `a`, `rad` out from the centre and `lat` sideways. */
  point(a: number, rad: number, lat = 0) {
    const c = Math.cos(a), s = Math.sin(a), u = rad * c - lat * s, v = rad * s + lat * c;
    return { x: this.x + this.fx * u - this.fz * v, z: this.z + this.fz * u + this.fx * v };
  }
  inside(x: number, z: number) {
    const dx = x - this.x, dz = z - this.z, d2 = dx * dx + dz * dz, r = this.r;
    if (d2 < r * r) return true;
    if (d2 > r * r * 1.014) return false;
    const a = this.angle(x, z);
    return Math.sqrt(d2) * Math.cos(a - this.angleOf(Math.round(a / STEP))) < r;
  }
  /** Can a man of this team walk through piece k? */
  passable(k: number, team: number) { const p = this.parts[k]; return !p.alive || (p.type === BT.Gate && (this.open || this.forced[k] || team === this.team)); }
  /** Half the clear width of an opening. */
  half(k: number) { return this.parts[k].alive ? 3.9 : 8.5; }

  /** Best opening for somebody at `from` who wants to be at angle `to` on the other side (-1 = shut out). */
  opening(team: number, from: number, to: number, keep = -1) {
    let best = -1, bd = Infinity;
    for (let k = 0; k < WALL_PARTS; k++) {
      if (!this.passable(k, team)) continue;
      const a = this.angleOf(k), d = Math.abs(wrapAngle(a - from)) + Math.abs(wrapAngle(to - a)) * 0.6 - (k === keep ? 0.35 : 0);
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  }

  /** The nearest whole piece of plain wall: that is where the stairs are. */
  stairs(a: number) {
    const k = this.index(a), side = wrapAngle(a - this.angleOf(k)) < 0 ? -1 : 1;
    for (let i = 0; i < WALL_PARTS; i++) { const q = (((k + (i % 2 ? 1 : -1) * side * ((i + 1) >> 1)) % WALL_PARTS) + WALL_PARTS) % WALL_PARTS; if (this.parts[q].alive && !WallRing.isGate(q)) return q; }
    return k;
  }

  /** Nearest standing gate to an angle. */
  gateNear(a: number) {
    let best = -1, bd = Infinity;
    for (let k = 0; k < WALL_PARTS; k += WALL_PARTS / 4) { const d = Math.abs(wrapAngle(this.angleOf(k) - a)); if (this.parts[k].alive && d < bd) { bd = d; best = k; } }
    return best;
  }

  /** Next waypoint from A to B, going round the ring or through an opening. `pass` tells which opening is being used (-1 none). */
  way(team: number, ax: number, az: number, bx: number, bz: number, keep = -1): { x: number; z: number; pass: number; near: boolean } {
    const inA = this.inside(ax, az), inB = this.inside(bx, bz), a = this.angle(ax, az), ra = Math.hypot(ax - this.x, az - this.z);
    if (inA && inB) return { x: bx, z: bz, pass: -1, near: false };
    const round = (to: number) => {
      const d = wrapAngle(to - a), step = Math.sign(d) * Math.min(Math.abs(d), 0.4);
      return { ...this.point(a + step, Math.max(this.r + 16, Math.min(ra, this.r + 40))), pass: -1, near: false };
    };
    if (!inA && !inB) {
      // straight on unless the town is in between
      const dx = bx - ax, dz = bz - az, L = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((this.x - ax) * dx + (this.z - az) * dz) / L));
      if (t <= 0 || t >= 1 || Math.hypot(ax + dx * t - this.x, az + dz * t - this.z) > this.r + 2) return { x: bx, z: bz, pass: -1, near: false };
      const d = wrapAngle(this.angle(bx, bz) - a);
      return Math.abs(d) < 0.3 ? { x: bx, z: bz, pass: -1, near: false } : round(this.angle(bx, bz));
    }
    const k = this.opening(team, a, this.angle(bx, bz), keep);
    if (k < 0) return { ...this.point(a, this.r + (inA ? -12 : 14)), pass: -1, near: false };
    const o = this.angleOf(k), off = wrapAngle(a - o), rad = ra * Math.cos(off), lat = ra * Math.sin(off), lined = Math.abs(lat) < 4;
    const near = Math.abs(lat) < 34 && Math.abs(rad - this.r) < 46 && Math.abs(off) < 1;
    if (inA) return { ...this.point(o, lined && rad > this.r - 24 ? this.r + 18 : this.r - 18), pass: k, near };
    if (Math.abs(off) > 0.42) return { ...round(o), pass: k };
    return { ...this.point(o, lined && rad < this.r + 26 ? this.r - 18 : this.r + 20), pass: k, near };
  }
}
