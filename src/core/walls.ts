// A ring of town walls on a battlefield: segments and gates (each a Building), who may pass where, and the way through.
import { BT } from './config';
import type { Dock } from './siege';

export interface RingPart { id: number; alive: boolean; type: number; x: number; z: number; }

export const WALL_PARTS = 44;
const STEP = (Math.PI * 2) / WALL_PARTS;
export const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * The line a town wall follows: WALL_PARTS straight pieces of equal length round a convex place, in the town's own
 * coordinates (`l` sideways, `f` towards the main gate, which is in the middle of piece 0). Where something is along the
 * wall is told as an angle, as if the wall were a circle `r` in radius: equal angles are equal stretches of wall.
 */
export class Outline {
  readonly r: number;
  /** Length of one piece. */
  readonly len: number;
  /** Middle of every piece, the way it runs, and the way it looks (outwards). */
  readonly c: [number, number][] = []; readonly t: [number, number][] = []; readonly n: [number, number][] = [];
  private lo = Infinity; private hi = 0;
  /** The piece one sees from the middle, by direction. */
  private seen: number[] = [];
  constructor(readonly v: [number, number][]) {
    let sum = 0;
    for (let k = 0; k < WALL_PARTS; k++) {
      const [a, b] = v[k], [p, q] = v[(k + 1) % WALL_PARTS], L = Math.hypot(p - a, q - b);
      sum += L;
      this.c.push([(a + p) / 2, (b + q) / 2]); this.t.push([(p - a) / L, (q - b) / L]); this.n.push([-(q - b) / L, (p - a) / L]);
      this.lo = Math.min(this.lo, this.c[k][0] * this.n[k][0] + this.c[k][1] * this.n[k][1]); this.hi = Math.max(this.hi, Math.hypot(a, b));
    }
    this.len = sum / WALL_PARTS; this.r = sum / (Math.PI * 2);
    for (let i = 0; i < 256; i++) {
      const a = (i / 256) * Math.PI * 2, l = Math.sin(a), f = Math.cos(a);
      let best = 0;
      for (let k = 0; k < WALL_PARTS; k++) { const p = v[k], q = v[(k + 1) % WALL_PARTS]; if (l * p[1] - f * p[0] >= 0 && q[0] * f - q[1] * l > 0 && l * this.c[k][0] + f * this.c[k][1] > 0) { best = k; break; } }
      this.seen.push(best);
    }
  }
  static circle(r: number) { const v: [number, number][] = [], R = r / Math.cos(STEP / 2); for (let k = 0; k < WALL_PARTS; k++) { const a = (k - 0.5) * STEP; v.push([Math.sin(a) * R, Math.cos(a) * R]); } return new Outline(v); }
  private ahead(l: number, f: number) { return this.seen[Math.round((Math.atan2(l, f) / (Math.PI * 2)) * 256 + 256) % 256]; }
  private out(k: number, l: number, f: number) { return (l - this.c[k][0]) * this.n[k][0] + (f - this.c[k][1]) * this.n[k][1]; }
  /** Metres outside the wall (negative: inside). */
  rim(l: number, f: number) {
    const k = this.ahead(l, f);
    let d = -Infinity;
    for (let i = -4; i <= 4; i++) d = Math.max(d, this.out((k + i + WALL_PARTS) % WALL_PARTS, l, f));
    return d;
  }
  inside(l: number, f: number) {
    const d2 = l * l + f * f;
    if (d2 < this.lo * this.lo) return true;
    if (d2 > this.hi * this.hi) return false;
    const k = this.ahead(l, f);
    return this.out(k, l, f) < 0 && this.out((k + 1) % WALL_PARTS, l, f) < 0 && this.out((k + WALL_PARTS - 1) % WALL_PARTS, l, f) < 0;
  }
  /** Where along the wall the nearest spot of it is. */
  angle(l: number, f: number) {
    const k0 = this.ahead(l, f);
    let best = 0, bd = Infinity;
    for (let i = -3; i <= 3; i++) {
      const k = (k0 + i + WALL_PARTS) % WALL_PARTS, dl = l - this.c[k][0], df = f - this.c[k][1], h = this.len / 2, u = Math.max(-h, Math.min(h, dl * this.t[k][0] + df * this.t[k][1])), x = dl - u * this.t[k][0], y = df - u * this.t[k][1], d = x * x + y * y;
      if (d < bd) { bd = d; best = (k + u / this.len) * STEP; }
    }
    return Math.atan2(Math.sin(best), Math.cos(best));
  }
  /** The spot at `a` along the wall, `out` metres outside it and `lat` further along. Round the corners the way out swings gradually. */
  at(a: number, out = 0, lat = 0): [number, number] {
    const q = a / STEP, i = Math.round(q), k = ((i % WALL_PARTS) + WALL_PARTS) % WALL_PARTS, u = (q - i) * this.len, m = this.normal(a), n = this.n[k], s = out / Math.max(0.5, m[0] * n[0] + m[1] * n[1]);
    return [this.c[k][0] + this.t[k][0] * (u + lat) + m[0] * s, this.c[k][1] + this.t[k][1] * (u + lat) + m[1] * s];
  }
  /** Which way is out, there. */
  normal(a: number): [number, number] {
    const q = a / STEP, i = Math.round(q), k = ((i % WALL_PARTS) + WALL_PARTS) % WALL_PARTS, u = (q - i) * 2, w = Math.max(0, Math.abs(u) - 0.4) / 1.2, n = this.n[k];
    if (!w) return n;
    const o = this.n[(k + (u > 0 ? 1 : WALL_PARTS - 1)) % WALL_PARTS], x = n[0] * (1 - w) + o[0] * w, y = n[1] * (1 - w) + o[1] * w, L = Math.hypot(x, y) || 1;
    return [x / L, y / L];
  }
  /** Does the straight way from one spot to another run through the place (or within `by` metres of it)? */
  blocks(l0: number, f0: number, l1: number, f1: number, by: number) {
    let a = 0, b = 1;
    for (let k = 0; k < WALL_PARTS; k++) {
      const p = this.out(k, l0, f0) - by, q = this.out(k, l1, f1) - by;
      if (p >= 0 && q >= 0) return false;
      if (p > 0) a = Math.max(a, p / (p - q)); else if (q > 0) b = Math.min(b, p / (p - q));
      if (a >= b) return false;
    }
    return true;
  }
}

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
  /** The wall's length is that of a circle this wide. */
  readonly r: number;
  /** How high men stand on the wall walk there: up and over the gatehouses. */
  heightAt(a: number) { const k = this.index(a), off = Math.abs(wrapAngle(a - this.angleOf(k))) * this.r; return this.parts[k]?.alive === false ? 0.8 : WallRing.isGate(k) && off < 4.2 ? 8.85 : 6.15; }
  constructor(public team: number, readonly x: number, readonly z: number, readonly line: Outline, readonly fx: number, readonly fz: number) { this.r = line.r; }

  static isGate(k: number) { return k % (WALL_PARTS / 4) === 0; }
  /** Walls are built from the main gate outwards, on both sides at once: the i-th piece to go up. */
  static nth(i: number) { return i === 0 ? 0 : i % 2 ? (i + 1) / 2 : WALL_PARTS - i / 2; }
  angleOf(k: number) { return k * STEP; }
  private l(x: number, z: number) { return -(x - this.x) * this.fz + (z - this.z) * this.fx; }
  private f(x: number, z: number) { return (x - this.x) * this.fx + (z - this.z) * this.fz; }
  /** Where along the wall the stretch nearest to a spot is (see Outline). */
  angle(x: number, z: number) { return this.line.angle(this.l(x, z), this.f(x, z)); }
  index(a: number) { return ((Math.round(a / STEP) % WALL_PARTS) + WALL_PARTS) % WALL_PARTS; }
  /** World point at `a` along the wall, `rad` - `r` metres outside it and `lat` further along. */
  point(a: number, rad: number, lat = 0) {
    const [l, f] = this.line.at(a, rad - this.r, lat);
    return { x: this.x + this.fx * f - this.fz * l, z: this.z + this.fz * f + this.fx * l };
  }
  /** Which way the wall looks there, as a yaw. */
  yaw(a: number) { const [l, f] = this.line.normal(a); return Math.atan2(this.fx * f - this.fz * l, this.fz * f + this.fx * l); }
  /** Metres outside the wall (negative: inside). */
  rim(x: number, z: number) { return this.line.rim(this.l(x, z), this.f(x, z)); }
  inside(x: number, z: number) { return this.line.inside(this.l(x, z), this.f(x, z)); }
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
    const inA = this.inside(ax, az), inB = this.inside(bx, bz), a = this.angle(ax, az), ra = this.r + this.rim(ax, az);
    if (inA && inB) return { x: bx, z: bz, pass: -1, near: false };
    const la = this.l(ax, az), fa = this.f(ax, az), far = ra - this.r;
    const shut = (p: { x: number; z: number }, by: number) => this.line.blocks(la, fa, this.l(p.x, p.z), this.f(p.x, p.z), by);
    /** Along the outside, as far at a time as the corners allow. */
    const round = (to: number) => {
      const d = wrapAngle(to - a), by = Math.min(4, far - 0.04), out = Math.max(this.r + 16, Math.min(ra, this.r + 40));
      for (const s of [0.4, 0.24, 0.12]) { const p = this.point(a + Math.sign(d) * Math.min(Math.abs(d), s), out); if (!shut(p, by)) return { ...p, pass: -1, near: false }; }
      return { ...this.point(a + Math.sign(d) * Math.min(Math.abs(d), 0.03), out + 4), pass: -1, near: false };
    };
    if (!inA && !inB) {
      // straight on unless the town is in between
      return shut({ x: bx, z: bz }, Math.min(2, far - 0.04, this.rim(bx, bz) - 0.5)) ? round(this.angle(bx, bz)) : { x: bx, z: bz, pass: -1, near: false };
    }
    const k = this.opening(team, a, this.angle(bx, bz), keep);
    if (k < 0) return { ...this.point(a, this.r + (inA ? -12 : 14)), pass: -1, near: false };
    const o = this.angleOf(k), off = wrapAngle(a - o), g = this.parts[k], q = this.yaw(o), gx = ax - g.x, gz = az - g.z, rad = this.r + gx * Math.sin(q) + gz * Math.cos(q), lat = gx * Math.cos(q) - gz * Math.sin(q), lined = Math.abs(lat) < 3.4;
    const near = Math.abs(lat) < 34 && Math.abs(rad - this.r) < 46 && Math.abs(off) < 1;
    if (inA) return { ...this.point(o, lined && rad > this.r - 24 ? this.r + 18 : this.r - 18), pass: k, near };
    if (lined && rad < this.r + 26) return { ...this.point(o, this.r - 18), pass: k, near };
    const p = this.point(o, this.r + 20);
    return Math.abs(off) > 0.42 || shut(p, Math.min(1, far - 0.04)) ? { ...round(o), pass: k } : { ...p, pass: k, near };
  }
}
