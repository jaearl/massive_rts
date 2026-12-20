// The realm of Harrowmere: towns, roads, rivers, mountains and forests, plus marching paths over them.
// Headless (no rendering). Map units: x 0..1000 (east), z 0..700 (south).
import { fbm } from '../../core/terrain';

export const RW = 1000, RH = 700;
/** Factions. Neutral towns belong to nobody. */
export const BLUE = 0, RED = 1, NEUTRAL = -1;
export const FACTION_NAMES = ['House Merrow', 'House Tarrock'];

export interface P2 { x: number; z: number; }
export interface TownDef extends P2 {
  name: string;
  kind: 'capital' | 'town' | 'fort';
  owner: number;
  /** Gold a day. */
  income: number;
  /** Battalions in the starting garrison (neutral towns). */
  guard: number;
  towers: number;
  about: string;
}

const T = (name: string, x: number, z: number, kind: TownDef['kind'], owner: number, income: number, guard: number, towers: number, about: string): TownDef =>
  ({ name, x, z, kind, owner, income, guard, towers, about });

export const TOWNS: TownDef[] = [
  T('Merrowgate', 130, 570, 'capital', BLUE, 24, 11, 8, 'Seat of House Merrow'),
  T('Siltwick', 285, 605, 'town', BLUE, 14, 3, 2, 'Reed-cutters on the south shore'),
  T('Oxenholt', 115, 395, 'town', NEUTRAL, 13, 3, 1, 'Rich grazing land'),
  T('Fernby', 290, 455, 'town', NEUTRAL, 12, 3, 1, 'A clearing in the Fernwood'),
  T('Stonnet', 435, 575, 'fort', NEUTRAL, 12, 4, 2, 'Holds the lower bridge over the Tamble'),
  T('Highmere', 250, 255, 'town', NEUTRAL, 12, 3, 1, 'Hill town above a cold lake'),
  T('Tollbridge', 478, 405, 'fort', NEUTRAL, 18, 5, 3, 'Every cart across the Tamble pays here'),
  T('Crowpass', 405, 165, 'fort', NEUTRAL, 8, 4, 3, 'Shuts the only pass through the Sawback'),
  T('Dunmarrow', 605, 545, 'town', NEUTRAL, 12, 3, 1, 'Barley country east of the river'),
  T('Ashlow', 630, 275, 'town', NEUTRAL, 10, 3, 1, 'Charcoal burners of the Ashwood'),
  T('Kettlemoor', 745, 420, 'town', NEUTRAL, 12, 3, 1, 'Crossroads on the moor'),
  T('Brackwater', 815, 590, 'town', NEUTRAL, 14, 4, 1, 'Salt port'),
  T('Tarnholt', 840, 275, 'town', RED, 10, 3, 2, 'Mines of House Tarrock'),
  T('Korvath', 885, 110, 'capital', RED, 24, 11, 8, 'Seat of House Tarrock'),
  T('Vellin', 675, 110, 'town', NEUTRAL, 10, 3, 1, 'Wool market under the Sawback'),
];
export const CAPITAL = [0, 13];

const ROADS: [number, number][] = [
  [0, 1], [0, 2], [0, 3], [1, 3], [1, 4], [2, 5], [2, 3], [3, 5], [3, 6], [4, 6], [4, 8], [5, 7], [7, 14], [7, 9],
  [6, 9], [6, 10], [8, 10], [8, 11], [10, 11], [10, 12], [9, 14], [9, 12], [12, 13], [13, 14], [6, 8],
];

/** Smooth polyline through a few points (Catmull-Rom). */
function curve(pts: P2[], step = 4): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[i], c = pts[i + 1], d = pts[Math.min(pts.length - 1, i + 2)];
    const n = Math.max(2, Math.ceil(Math.hypot(c.x - b.x, c.z - b.z) / step));
    for (let k = 0; k < n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t;
      const f = (p: number, q: number, r: number, s: number) => 0.5 * (2 * q + (r - p) * t + (2 * p - 5 * q + 4 * r - s) * t2 + (3 * q - p - 3 * r + s) * t3);
      out.push({ x: f(a.x, b.x, c.x, d.x), z: f(a.z, b.z, c.z, d.z) });
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** Two crossings only: both bridges, under Tollbridge and Stonnet. */
export const RIVER = curve([{ x: 545, z: 318 }, { x: 515, z: 360 }, { x: 490, z: 405 }, { x: 470, z: 460 }, { x: 466, z: 520 }, { x: 448, z: 575 }, { x: 456, z: 625 }, { x: 482, z: 705 }]);
const RIDGES = [
  curve([{ x: 470, z: -20 }, { x: 492, z: 70 }, { x: 500, z: 165 }, { x: 528, z: 245 }, { x: 552, z: 318 }]),
  curve([{ x: 780, z: -10 }, { x: 790, z: 70 }, { x: 775, z: 130 }]),
  curve([{ x: 150, z: -10 }, { x: 170, z: 90 }, { x: 110, z: 180 }]),
  curve([{ x: 960, z: 300 }, { x: 925, z: 370 }, { x: 935, z: 440 }]),
];
const WOODS = [
  { x: 290, z: 440, r: 85 }, { x: 630, z: 255, r: 80 }, { x: 180, z: 320, r: 45 }, { x: 690, z: 505, r: 45 }, { x: 870, z: 345, r: 45 },
  { x: 60, z: 480, r: 40 }, { x: 370, z: 560, r: 38 }, { x: 330, z: 330, r: 45 }, { x: 570, z: 440, r: 38 }, { x: 960, z: 190, r: 40 }, { x: 330, z: 80, r: 60 }, { x: 900, z: 520, r: 45 },
];
export const LAKES = [{ x: 215, z: 225, r: 20 }, { x: 790, z: 330, r: 14 }];

export const ROAD_LINES: P2[][] = ROADS.map(([a, b], i) => {
  const A = TOWNS[a], B = TOWNS[b], dx = B.x - A.x, dz = B.z - A.z;
  const w = (k: number) => (fbm(i * 7.3 + k * 3.1, k * 5.7, 41, 2) - 0.5) * 0.3;
  const p = (t: number, o: number) => ({ x: A.x + dx * t - dz * o, z: A.z + dz * t + dx * o });
  return curve([A, p(0.33, w(1)), p(0.67, w(2)), B]);
});

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Distance from every field cell to a set of polylines, capped at R (stamped, so it is cheap). */
function stampDist(lines: P2[][], n: number, m: number, cell: number, R: number) {
  const d = new Float32Array(n * m).fill(R);
  for (const l of lines) for (let i = 0; i < l.length - 1; i++) {
    const a = l[i], b = l[i + 1], ex = b.x - a.x, ez = b.z - a.z, q = ex * ex + ez * ez || 1;
    const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - R) / cell)), i1 = Math.min(n - 1, Math.ceil((Math.max(a.x, b.x) + R) / cell));
    const j0 = Math.max(0, Math.floor((Math.min(a.z, b.z) - R) / cell)), j1 = Math.min(m - 1, Math.ceil((Math.max(a.z, b.z) + R) / cell));
    for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) {
      const px = k * cell - a.x, pz = j * cell - a.z, t = Math.max(0, Math.min(1, (px * ex + pz * ez) / q));
      const v = Math.hypot(px - ex * t, pz - ez * t);
      if (v < d[j * n + k]) d[j * n + k] = v;
    }
  }
  return d;
}

export interface Place { forest: number; height: number; river: number; riverDir: P2; mountain: number; coast: number; road: number; }

/** Terrain of the realm as fields on a 2.5-unit grid, plus marching paths on a 5-unit grid. */
export class Realm {
  readonly cell = 2.5;
  readonly n = RW / 2.5 + 1;
  readonly m = RH / 2.5 + 1;
  readonly height: Float32Array; readonly forest: Float32Array; readonly river: Float32Array; readonly road: Float32Array; readonly ridge: Float32Array;
  // path grid
  private gn = RW / 5 + 1; private gm = RH / 5 + 1;
  /** Marching cost per unit of distance (1 = open ground). */
  private cost: Float32Array;

  constructor() {
    const { n, m, cell } = this;
    this.river = stampDist([RIVER], n, m, cell, 60);
    this.road = stampDist(ROAD_LINES, n, m, cell, 60);
    this.ridge = stampDist(RIDGES, n, m, cell, 60);
    this.height = new Float32Array(n * m); this.forest = new Float32Array(n * m);
    for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) {
      const x = i * cell, z = j * cell, k = j * n + i;
      let h = 3 + fbm(x / 90, z / 90, 5, 3) * 9;
      // highlands around Highmere
      h += smooth(120, 30, Math.hypot(x - 250, z - 240)) * 9;
      const rough = fbm(x / 26 + 3, z / 26, 11, 4);
      const pass = smooth(5, 24, this.road[k]); // roads cut through the mountains: that is what a pass is
      h += smooth(46, 4, this.ridge[k]) * (20 + rough * 44) * (0.12 + 0.88 * pass);
      // the sea along the south
      const coast = 664 + Math.sin(x / 60) * 9 + (fbm(x / 70, 2, 9, 3) - 0.5) * 50 - Math.max(0, x - 880) * 0.28;
      h -= smooth(-26, 26, z - coast) * (h + 6);
      const rv = this.river[k];
      if (rv < 12) h = Math.min(h, Math.max(h * smooth(2, 12, rv), 0.8));
      for (const l of LAKES) { const d = Math.hypot(x - l.x, (z - l.z) * 1.3) + (fbm(x / 16, z / 16, 41, 2) - 0.5) * 12; if (d < l.r + 26) h = h * smooth(l.r - 3, l.r + 26, d) ** 1.6 - 1.5 * smooth(l.r, l.r - 6, d); } // a wandering shore, and banks that slope down to it
      let f = 0;
      for (const w of WOODS) f = Math.max(f, 1.25 - Math.hypot(x - w.x, z - w.z) / w.r);
      f = (f + (fbm(x / 22, z / 22, 23, 3) - 0.5) * 1.5) * smooth(1.5, 5, h) * smooth(34, 24, h) * smooth(3, 9, this.road[k]) * smooth(3, 8, rv);
      for (const t of TOWNS) { const d = Math.hypot(x - t.x, z - t.z); if (d < 24) { f *= smooth(12, 24, d); h += (Math.max(h, 4) - h) * smooth(24, 12, d); if (h > 14) h += (14 - h) * smooth(24, 10, d); } }
      this.height[k] = h; this.forest[k] = Math.max(0, Math.min(1, f * 1.4));
    }
    const { gn, gm } = this;
    this.cost = new Float32Array(gn * gm);
    for (let j = 0; j < gm; j++) for (let i = 0; i < gn; i++) {
      const k = j * 2 * n + i * 2, h = this.height[k], rd = this.road[k];
      let c = 1 + this.forest[k] * 0.9 + smooth(10, 20, h) * 0.6;
      if (h > 22) c = 8;
      if (this.river[k] < 6.5) c = Infinity; // the Tamble is too deep to ford
      if (h < 0.4) c = Infinity;
      if (rd < 4) c = 0.62;
      if (i < 2 || j < 2 || i > gn - 3 || j > gm - 3) c = Infinity;
      this.cost[j * gn + i] = c;
    }
  }

  private sample(a: Float32Array, x: number, z: number) {
    const gx = Math.max(0, Math.min(this.n - 1.001, x / this.cell)), gz = Math.max(0, Math.min(this.m - 1.001, z / this.cell));
    const i = gx | 0, j = gz | 0, u = gx - i, v = gz - j, k = j * this.n + i;
    return (a[k] * (1 - u) + a[k + 1] * u) * (1 - v) + (a[k + this.n] * (1 - u) + a[k + this.n + 1] * u) * v;
  }
  heightAt(x: number, z: number) { return this.sample(this.height, x, z); }
  forestAt(x: number, z: number) { return this.sample(this.forest, x, z); }

  costAt(x: number, z: number) {
    const i = Math.max(0, Math.min(this.gn - 1, Math.round(x / 5))), j = Math.max(0, Math.min(this.gm - 1, Math.round(z / 5)));
    return Math.min(4, this.cost[j * this.gn + i]);
  }

  /** What the ground is like around a point: decides the battlefield. */
  place(x: number, z: number): Place {
    let forest = 0, mountain = 0, coast = 0, n = 0;
    for (let a = 0; a < 16; a++) for (const r of [6, 13, 20]) {
      const px = x + Math.cos(a * 0.3927) * r, pz = z + Math.sin(a * 0.3927) * r;
      forest += this.forestAt(px, pz); n++;
      const h = this.heightAt(px, pz);
      if (h > 20) mountain++;
      if (h < 0) coast++;
    }
    let bi = 0, bd = Infinity;
    RIVER.forEach((p, i) => { const d = Math.hypot(p.x - x, p.z - z); if (d < bd) { bd = d; bi = i; } });
    const a = RIVER[Math.max(0, bi - 2)], b = RIVER[Math.min(RIVER.length - 1, bi + 2)], l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    return { forest: forest / n, height: this.heightAt(x, z), river: bd, riverDir: { x: (b.x - a.x) / l, z: (b.z - a.z) / l }, mountain: mountain / n, coast: coast / n, road: this.sample(this.road, x, z) };
  }

  /**
   * Cheapest march from a to b (roads are quick, woods and hills slow, the river needs a bridge).
   * `blocked` towns cannot be walked through. Returns null when there is no way.
   */
  path(a: P2, b: P2, blocked: P2[] = []): P2[] | null {
    const { gn, gm, cost } = this;
    const snap = (p: P2) => {
      const ci = Math.max(2, Math.min(gn - 3, Math.round(p.x / 5))), cj = Math.max(2, Math.min(gm - 3, Math.round(p.z / 5)));
      if (cost[cj * gn + ci] < Infinity) return cj * gn + ci;
      let best = -1, bd = Infinity;
      for (let r = 1; r < 14 && best < 0; r++) for (let j = cj - r; j <= cj + r; j++) for (let i = ci - r; i <= ci + r; i++) {
        if (i < 0 || j < 0 || i >= gn || j >= gm || cost[j * gn + i] === Infinity) continue;
        const d = Math.hypot(i * 5 - p.x, j * 5 - p.z);
        if (d < bd) { bd = d; best = j * gn + i; }
      }
      return best;
    };
    const s = snap(a), e = snap(b);
    if (s < 0 || e < 0) return null;
    const ban = new Uint8Array(gn * gm);
    for (const t of blocked) {
      const i0 = Math.floor((t.x - 20) / 5), j0 = Math.floor((t.z - 20) / 5);
      for (let j = j0; j < j0 + 10; j++) for (let i = i0; i < i0 + 10; i++) {
        if (i >= 0 && j >= 0 && i < gn && j < gm && Math.hypot(i * 5 - t.x, j * 5 - t.z) < 18 && Math.hypot(i * 5 - a.x, j * 5 - a.z) > 9) ban[j * gn + i] = 1;
      }
    }
    ban[s] = 0;
    const g = new Float32Array(gn * gm).fill(Infinity), from = new Int32Array(gn * gm).fill(-1);
    const heap: number[] = [], key: number[] = [];
    const push = (v: number, f: number) => {
      let i = heap.length; heap.push(v); key.push(f);
      while (i > 0) { const p = (i - 1) >> 1; if (key[p] <= f) break; heap[i] = heap[p]; key[i] = key[p]; i = p; }
      heap[i] = v; key[i] = f;
    };
    const pop = () => {
      const top = heap[0], v = heap.pop()!, f = key.pop()!, L = heap.length;
      if (L) {
        let i = 0;
        for (;;) { let c = i * 2 + 1; if (c >= L) break; if (c + 1 < L && key[c + 1] < key[c]) c++; if (key[c] >= f) break; heap[i] = heap[c]; key[i] = key[c]; i = c; }
        heap[i] = v; key[i] = f;
      }
      return top;
    };
    const ex = e % gn, ez = (e / gn) | 0;
    const H = (v: number) => Math.hypot((v % gn) - ex, ((v / gn) | 0) - ez) * 0.62;
    const done = new Uint8Array(gn * gm);
    g[s] = 0; push(s, H(s));
    while (heap.length) {
      const v = pop();
      if (done[v]) continue;
      done[v] = 1;
      if (v === e) break;
      const i = v % gn, j = (v / gn) | 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const a2 = i + di, b2 = j + dj;
        if (a2 < 0 || b2 < 0 || a2 >= gn || b2 >= gm) continue;
        const w = b2 * gn + a2;
        if (done[w] || ban[w] || cost[w] === Infinity) continue;
        const ng = g[v] + (cost[v] + cost[w]) / 2 * (di && dj ? 1.414 : 1);
        if (ng < g[w]) { g[w] = ng; from[w] = v; push(w, ng + H(w)); }
      }
    }
    if (from[e] < 0 && e !== s) return null;
    const pts: P2[] = [];
    for (let v = e; v >= 0; v = from[v]) pts.push({ x: (v % gn) * 5, z: ((v / gn) | 0) * 5 });
    pts.reverse();
    pts[0] = { x: a.x, z: a.z };
    if (cost[Math.round(b.z / 5) * gn + Math.round(b.x / 5)] < Infinity) pts[pts.length - 1] = { x: b.x, z: b.z };
    // round off the grid's corners so armies sweep along curves
    let p = pts;
    for (let r = 0; r < 6; r++) {
      if (r === 4) p = p.map((q, i) => (i === 0 || i === p.length - 1 ? q : onRoad(q)));
      p = p.map((q, i) => (i === 0 || i === p.length - 1 ? q : { x: (p[i - 1].x + q.x * 2 + p[i + 1].x) / 4, z: (p[i - 1].z + q.z * 2 + p[i + 1].z) / 4 }));
    }
    return p;
  }
}

/** The nearest point of a road within a few steps, so columns keep to the road that is drawn. */
function onRoad(p: P2): P2 {
  let best = p, bd = 4.5;
  for (const l of ROAD_LINES) for (let i = 1; i < l.length; i++) {
    const a = l[i - 1], b = l[i], dx = b.x - a.x, dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    const x = a.x + dx * t, z = a.z + dz * t, d = Math.hypot(p.x - x, p.z - z);
    if (d < bd) { bd = d; best = { x, z }; }
  }
  return best;
}
