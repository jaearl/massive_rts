// The land of One World: towns, roads, the river, ridges, and how armies find their way over it.
// One continuous heightmap; the strategic map and the battlefields are the same ground.
import { HALF } from '../../core/config';
import { Terrain, fbm } from '../../core/terrain';

export interface P { x: number; z: number; }

export interface TownSpec extends P {
  name: string;
  /** Team that starts here as its capital (-1 = a neutral town). */
  capital: number;
  /** Battalions in the starting garrison. */
  guard: number;
  income: number;
}

export const REALMS = ['Caldry', 'Vorrenholt', 'Free towns'];

// x grows east, z grows south. Towns are placed in pairs mirrored through the centre, so neither side has better ground.
export const TOWNS: TownSpec[] = [
  { name: 'Casterwyn', x: -1130, z: 1080, capital: 0, guard: 3, income: 5 },
  { name: 'Vorrengard', x: 1130, z: -1080, capital: 1, guard: 3, income: 5 },
  { name: 'Wickfold', x: -520, z: 1210, capital: -1, guard: 2, income: 2 },
  { name: 'Hesk', x: 520, z: -1210, capital: -1, guard: 2, income: 2 },
  { name: 'Marrowfen', x: -1210, z: 430, capital: -1, guard: 2, income: 2 },
  { name: 'Drossel', x: 1210, z: -430, capital: -1, guard: 2, income: 2 },
  { name: 'Pell Hollow', x: -560, z: 570, capital: -1, guard: 3, income: 2.5 },
  { name: 'Grenmoor', x: 560, z: -570, capital: -1, guard: 3, income: 2.5 },
  { name: 'Ostrey', x: -800, z: -210, capital: -1, guard: 3, income: 2.5 },
  { name: 'Sallowby', x: 800, z: 210, capital: -1, guard: 3, income: 2.5 },
  { name: 'Tollen', x: 120, z: 590, capital: -1, guard: 3, income: 2.5 },
  { name: 'Brackwater', x: -120, z: -590, capital: -1, guard: 3, income: 2.5 },
];

/** Roads as town index pairs, with optional bends in between. */
const ROADS: { a: number; b: number; via?: P[] }[] = [
  { a: 0, b: 2, via: [{ x: -830, z: 1230 }] },
  { a: 0, b: 4, via: [{ x: -1260, z: 760 }] },
  { a: 0, b: 6, via: [{ x: -860, z: 790 }] },
  { a: 2, b: 6, via: [{ x: -480, z: 890 }] },
  { a: 4, b: 6, via: [{ x: -900, z: 440 }] },
  { a: 4, b: 8, via: [{ x: -1090, z: 90 }] },
  { a: 6, b: 8, via: [{ x: -620, z: 180 }] },
  { a: 6, b: 10, via: [{ x: -220, z: 640 }] },
  { a: 2, b: 10, via: [{ x: -170, z: 980 }] },
  { a: 8, b: 11, via: [{ x: -480, z: -480 }] }, // north crossing (its mirror image is the south one)
  { a: 6, b: 7, via: [{ x: -270, z: 190 }, { x: 0, z: 0 }, { x: 270, z: -190 }] }, // middle crossing
];
/** Mirror a town index through the centre. */
const flip = (i: number) => i ^ 1;
const opposite = (p: P): P => ({ x: -p.x, z: -p.z });

const RIVER: P[] = (() => {
  const half: P[] = [{ x: 0, z: 0 }, { x: -230, z: -190 }, { x: -400, z: -410 }, { x: -560, z: -640 }, { x: -760, z: -960 }, { x: -860, z: -1300 }, { x: -1080, z: -1620 }, { x: -1200, z: -1980 }];
  return [...half.slice(1).reverse(), ...half.map(opposite)];
})();
const RIDGES: P[][] = [
  [{ x: -1480, z: 130 }, { x: -1200, z: 110 }, { x: -880, z: 160 }, { x: -600, z: 200 }, { x: -380, z: 330 }],
  [{ x: -1050, z: -700 }, { x: -1250, z: -980 }],
  [{ x: 420, z: 1120 }, { x: 560, z: 1330 }],
];

/** Smooth curve through the points, sampled about every `step` metres. */
function curve(pts: P[], step: number): P[] {
  const out: P[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    const n = Math.max(1, Math.ceil(Math.hypot(p2.x - p1.x, p2.z - p1.z) / step));
    for (let k = 0; k < n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (3 * b - a - 3 * c + d) * t3);
      out.push({ x: f(p0.x, p1.x, p2.x, p3.x), z: f(p0.z, p1.z, p2.z, p3.z) });
    }
  }
  const e = pts[pts.length - 1];
  out.push({ x: e.x, z: e.z });
  return out;
}

export const RIVER_LINE = curve(RIVER, 6);
export const ROAD_LINES: P[][] = [];
for (const r of ROADS) {
  const pts: P[] = [TOWNS[r.a], ...(r.via ?? []), TOWNS[r.b]];
  ROAD_LINES.push(curve(pts, 6));
  if (flip(r.a) === r.b) continue; // the middle road is its own mirror image
  ROAD_LINES.push(curve(pts.map(opposite), 6));
}
const RIDGE_LINES = RIDGES.flatMap((r) => [curve(r, 10), curve(r.map(opposite), 10)]);

/** Where a road crosses the river (for bridges and for naming battles). */
export const CROSSINGS: { x: number; z: number; dx: number; dz: number }[] = [];
for (const line of ROAD_LINES) {
  let best = Infinity, at = 0;
  line.forEach((p, i) => { for (const q of RIVER_LINE) { const d = (p.x - q.x) ** 2 + (p.z - q.z) ** 2; if (d < best) { best = d; at = i; } } });
  if (best > 60) continue;
  const a = line[Math.max(0, at - 3)], b = line[Math.min(line.length - 1, at + 3)], l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  CROSSINGS.push({ x: line[at].x, z: line[at].z, dx: (b.x - a.x) / l, dz: (b.z - a.z) / l });
}

/** Which way a town's open field faces; its houses stand on the other side, away from the roads. */
export const TOWN_FRONT: P[] = TOWNS.map((t) => {
  const exits: number[] = [];
  for (const l of ROAD_LINES) {
    if (Math.hypot(l[0].x - t.x, l[0].z - t.z) < 5) exits.push(Math.atan2(l[14].x - t.x, l[14].z - t.z));
    const n = l.length - 1;
    if (Math.hypot(l[n].x - t.x, l[n].z - t.z) < 5) exits.push(Math.atan2(l[n - 14].x - t.x, l[n - 14].z - t.z));
  }
  let best = 0, bd = -1;
  for (let k = 0; k < 48; k++) {
    const a = (k / 48) * Math.PI * 2;
    let d = Math.PI;
    for (const e of exits) { const q = a - e; d = Math.min(d, Math.abs(Math.atan2(Math.sin(q), Math.cos(q)))); }
    if (d > bd) { bd = d; best = a; }
  }
  return { x: -Math.sin(best), z: -Math.cos(best) };
});

export const smooth = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Distance from every grid point to the nearest of `lines`, up to R. */
function field(t: Terrain, lines: P[][], R: number) {
  const n = t.n, out = new Float32Array(n * n).fill(R * R), c = Math.ceil(R / t.res);
  for (const pts of lines) for (const p of pts) {
    const pi = (p.x + t.extent) / t.res, pj = (p.z + t.extent) / t.res;
    for (let j = Math.max(0, Math.floor(pj - c)); j <= Math.min(n - 1, pj + c); j++) {
      const dz = (j - pj) * t.res;
      for (let i = Math.max(0, Math.floor(pi - c)); i <= Math.min(n - 1, pi + c); i++) {
        const dx = (i - pi) * t.res, d = dx * dx + dz * dz, k = j * n + i;
        if (d < out[k]) out[k] = d;
      }
    }
  }
  for (let k = 0; k < out.length; k++) out[k] = Math.sqrt(out[k]);
  return out;
}

/** Distance to the nearest road, on the terrain grid (capped at 110 m). */
export let roadField: Float32Array = new Float32Array(0);

function fill(t: Terrain) {
  const n = t.n, seed = 23;
  const road = roadField = field(t, ROAD_LINES, 110), river = field(t, [RIVER_LINE], 200), ridge = field(t, RIDGE_LINES, 230);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = -t.extent + i * t.res, z = -t.extent + j * t.res, k = j * n + i;
    const big = fbm(x / 270, z / 270, seed), low = 1.4 + big * big * 14;
    let h = low + fbm(x / 70 + 5, z / 70, seed + 3) * 2.6 * smooth(6, 30, road[k]);
    // ridges rise away from roads, so every road that crosses one leaves a pass
    const prof = smooth(230, 30, ridge[k]) * smooth(70, 200, river[k]);
    if (prof > 0) h += prof * (4 + 54 * smooth(24, 105, road[k]) * (0.55 + 0.75 * fbm(x / 80, z / 80 + 7, seed + 11)));
    let f = (fbm(x / 150 - 40, z / 150 + 11, seed + 99, 3) - 0.53) * 7 + (fbm(x / 35, z / 35, seed + 55, 2) - 0.5) * 1.4;
    f -= smooth(34, 14, road[k]) * 4 + smooth(60, 34, river[k]) * 4 + smooth(26, 40, h) * 4;
    for (const q of TOWNS) {
      const d = Math.hypot(x - q.x, z - q.z);
      if (d < 190) { h += (2.6 - h) * smooth(170, 85, d); f -= smooth(190, 130, d) * 4; }
    }
    // a ragged coast round the whole realm
    const edge = Math.max(Math.abs(x), Math.abs(z)) + (fbm(x / 190, z / 190, seed + 31) - 0.5) * 330;
    const sea = smooth(HALF - 210, HALF - 60, edge);
    h = h * (1 - sea) - 9 * sea;
    if (sea < 0.02) h = Math.max(h, 0.8); else f = 0;
    // the river, with a causeway under each road
    const w = 17 + 7 * fbm(x / 120, z / 120, seed + 71);
    const wet = smooth(w + 24, w - 4, river[k]);
    if (wet > 0) {
      h = h * (1 - wet) + Math.min(h, -3.1) * wet;
      const way = smooth(21, 12, road[k]) * (1 - sea);
      if (h < 1) h += (1 - h) * way;
      if (wet > 0.1) f = 0;
    }
    t.heights[k] = h;
    t.forest[k] = Math.max(0, Math.min(1, f));
  }
}

export function makeTerrain() { return new Terrain(23, { extent: HALF + 150, res: 5, fill }); }

// ---------------------------------------------------------------------------------------------- travel

/** Metres per second of a marching column on a road; everything else is a share of it. */
export const MARCH = 9;
const CELL = 12;

/** A polyline with distances along it. */
export class Route {
  readonly cum: Float32Array;
  readonly len: number;
  constructor(readonly pts: P[]) {
    this.cum = new Float32Array(pts.length);
    for (let i = 1; i < pts.length; i++) this.cum[i] = this.cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    this.len = this.cum[pts.length - 1];
  }
  at(s: number) {
    const c = this.cum, p = this.pts;
    let lo = 0, hi = p.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m] <= s) lo = m; else hi = m; }
    const a = p[lo], b = p[hi], L = c[hi] - c[lo] || 1, t = Math.max(0, Math.min(1, (s - c[lo]) / L));
    const dl = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, dx: (b.x - a.x) / dl, dz: (b.z - a.z) / dl };
  }
}

export class Roads {
  private n = Math.ceil((HALF * 2) / CELL);
  private cost: Float32Array;
  private g: Float32Array; private from: Int32Array; private stamp: Int32Array; private run = 0;
  private samples = ROAD_LINES.flat();
  private hk: Float32Array; private hv: Int32Array; private hn = 0;

  constructor(private t: Terrain) {
    const n = this.n;
    this.cost = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = -HALF + (i + 0.5) * CELL, z = -HALF + (j + 0.5) * CELL;
      this.cost[j * n + i] = t.height(x, z) < -4 ? Infinity : 1 / this.speedAt(x, z);
    }
    this.g = new Float32Array(n * n); this.from = new Int32Array(n * n); this.stamp = new Int32Array(n * n);
    this.hk = new Float32Array(n * n * 8); this.hv = new Int32Array(n * n * 8);
  }

  roadDist(x: number, z: number) {
    const t = this.t, i = Math.round((x + t.extent) / t.res), j = Math.round((z + t.extent) / t.res);
    return i < 0 || j < 0 || i >= t.n || j >= t.n ? 110 : roadField[j * t.n + i];
  }

  /** How the ground itself slows a formation: woods, steep slopes, wading. */
  goAt(x: number, z: number) {
    const t = this.t, h = t.height(x, z);
    if (h < t.waterLevel + 0.2) return 0.3;
    const sx = (t.height(x + 6, z) - t.height(x - 6, z)) / 12, sz = (t.height(x, z + 6) - t.height(x, z - 6)) / 12;
    const slope = Math.sqrt(sx * sx + sz * sz);
    return (1 - 0.45 * t.forestAt(x, z)) * (1 - 0.65 * smooth(0.18, 0.55, slope));
  }

  /** Marching speed here as a share of road speed. */
  speedAt(x: number, z: number) {
    return this.goAt(x, z) * (this.roadDist(x, z) < 11 ? 1 : 0.6);
  }

  private push(k: number, v: number) {
    const K = this.hk, V = this.hv;
    let i = this.hn++;
    while (i > 0) { const p = (i - 1) >> 1; if (K[p] <= k) break; K[i] = K[p]; V[i] = V[p]; i = p; }
    K[i] = k; V[i] = v;
  }
  private pop() {
    const K = this.hk, V = this.hv, top = V[0], n = --this.hn, k = K[n], v = V[n];
    let i = 0;
    for (;;) {
      let c = i * 2 + 1;
      if (c >= n) break;
      if (c + 1 < n && K[c + 1] < K[c]) c++;
      if (K[c] >= k) break;
      K[i] = K[c]; V[i] = V[c]; i = c;
    }
    K[i] = k; V[i] = v;
    return top;
  }

  /** Quickest way between two points: A* over ground cost, then pulled onto the road's centre line and smoothed. */
  route(a: P, b: P): Route {
    const n = this.n, cost = this.cost;
    const cell = (p: P) => {
      const i = Math.max(1, Math.min(n - 2, Math.floor((p.x + HALF) / CELL))), j = Math.max(1, Math.min(n - 2, Math.floor((p.z + HALF) / CELL)));
      return j * n + i;
    };
    const s = cell(a), e = cell(b), ei = e % n, ej = (e / n) | 0, run = ++this.run;
    this.hn = 0;
    this.g[s] = 0; this.from[s] = -1; this.stamp[s] = run;
    this.push(0, s);
    const closed = new Uint8Array(n * n);
    let found = s === e;
    while (this.hn && !found) {
      const c = this.pop();
      if (closed[c]) continue;
      closed[c] = 1;
      if (c === e) { found = true; break; }
      const ci = c % n, cj = (c / n) | 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const i = ci + di, j = cj + dj;
        if (i < 0 || j < 0 || i >= n || j >= n) continue;
        const k = j * n + i;
        if (closed[k] || (cost[k] === Infinity && k !== e)) continue;
        const step = (di && dj ? Math.SQRT2 : 1) * (Math.min(cost[k], 12) + Math.min(cost[c], 12)) / 2, g = this.g[c] + step;
        if (this.stamp[k] === run && this.g[k] <= g) continue;
        this.stamp[k] = run; this.g[k] = g; this.from[k] = c;
        this.push(g + Math.hypot(i - ei, j - ej), k);
      }
    }
    let pts: P[] = [];
    if (found) for (let c = e; c >= 0; c = this.from[c]) pts.push({ x: -HALF + ((c % n) + 0.5) * CELL, z: -HALF + (((c / n) | 0) + 0.5) * CELL });
    pts.reverse();
    if (pts.length < 3) return new Route([{ x: a.x, z: a.z }, { x: b.x + 0.01, z: b.z }]);
    pts[0] = { x: a.x, z: a.z }; pts[pts.length - 1] = { x: b.x, z: b.z };
    pts = pts.map((p, i) => {
      if (!i || i === pts.length - 1 || this.roadDist(p.x, p.z) > 16) return p;
      let best = p, bd = 400;
      for (const q of this.samples) { const d = (q.x - p.x) ** 2 + (q.z - p.z) ** 2; if (d < bd) { bd = d; best = q; } }
      return best;
    });
    for (let it = 0; it < 3; it++) pts = pts.map((p, i) => {
      if (!i || i === pts.length - 1) return p;
      const u = pts[i - 1], v = pts[i + 1];
      return { x: (u.x + 2 * p.x + v.x) / 4, z: (u.z + 2 * p.z + v.z) / 4 };
    });
    // drop points that fall on top of each other (several cells can share one road sample)
    const out: P[] = [pts[0]];
    for (const p of pts) { const l = out[out.length - 1]; if (Math.hypot(p.x - l.x, p.z - l.z) > 5) out.push(p); }
    if (out.length < 2) out.push({ x: b.x + 0.01, z: b.z });
    out[out.length - 1] = { x: b.x, z: b.z };
    return new Route(out);
  }
}

/** Nearest town to a point. */
export function nearestTown(x: number, z: number) {
  let best = 0, bd = Infinity;
  TOWNS.forEach((t, i) => { const d = Math.hypot(t.x - x, t.z - z); if (d < bd) { bd = d; best = i; } });
  return { i: best, d: bd };
}

/** "at Ostrey", "near Tollen", "at the middle crossing". */
export function placeName(x: number, z: number) {
  for (const c of CROSSINGS) if (Math.hypot(c.x - x, c.z - z) < 170) return Math.abs(c.x) < 60 ? 'at the middle crossing' : c.x < 0 ? 'at the north crossing' : 'at the south crossing';
  const t = nearestTown(x, z);
  return `${t.d < 170 ? 'at' : 'near'} ${TOWNS[t.i].name}`;
}
