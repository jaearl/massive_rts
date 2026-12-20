// How a settlement lies, after real medieval towns: a through road that widens into a market, roads joining it from the
// sides, lanes between them; narrow houses gable to the street in the middle with long strips of land behind, farmsteads
// with room around them further out, ribbons of houses along the roads outside the gates. A castle, where there is one,
// stands at the edge. Open fields all around. Nobody planned it, but the same town always comes out the same.
// Coordinates are the town's own: `f` metres towards the main gate, `l` metres sideways. Facing is an angle from +f to +l.
import { rng } from '../../core/terrain';
import { Outline, WALL_PARTS } from '../../core/walls';

/** A bend or a corner in a street. */
export interface Node {
  l: number; f: number;
  /** Half the width left open here, and half of what is worn bare before there is a market. */
  half: number; track: number;
  next: number[];
  /** Steps from the middle, in metres of good road. */
  cost: number;
  /** The way back to the middle. */
  up: number;
}
/** Something that stands by a street: `w` along its front, `d` deep. */
export interface Lot { l: number; f: number; face: number; w: number; d: number; /** The corner it belongs to. */ node: number; cost: number; }
export interface HousePlot extends Lot { /** Which model (see LOOKS). */ look: number; }
/** The strip of land behind a house. */
export interface Croft extends Lot { house: HousePlot; /** 0 beds, 1 ploughed, 2 animals. */ use: number; }
/** One furlong of the open fields: a bundle of strips, all with the same crop. 0 ploughed, 1 green, 2 ripe. */
export interface Field { l: number; f: number; face: number; w: number; d: number; /** 0 ploughed, 1 green, 2 ripe, 3 garden beds, 4 orchard, 5 paddock. */ crop: number; /** A small close inside the walls, tilled once there are walls. */ inner?: boolean; }
export interface TownPlan { /** Where the wall will run. */ line: Outline; nodes: Node[]; /** Where each road leaves the town. */ gates: number[]; market: number[]; works: Lot[]; church: Lot; castle: Lot | null; houses: HousePlot[]; crofts: Croft[]; wells: Lot[]; fields: Field[]; }

/** Houses by look: cottage, longhouse, small cottage, and the narrow town house with its gable to the street. Front and depth in metres. */
export const LOOKS: [number, number][] = [[9, 5], [13.5, 5.6], [6.4, 4.8], [5.4, 10]];
/** Distance from the middle to the wall, give or take: no town is round. */
export const WALL_R = 150;
/** The watch needs room behind the wall, and nothing is built right in front of it. */
const EDGE = -11, OUTSIDE = 16, FAR = 74, MOST = 304;
/** Length of one piece of wall. */
export const PIECE = 2 * WALL_R * Math.tan(Math.PI / WALL_PARTS);
/** What a work wants to be near, and how much ground it needs. */
export interface Need { like: number; w: number; d: number; }

/** The line of the wall: straight runs from corner to corner, longer one way than the other, no two towns alike. */
export function outline(id: number): Outline {
  const r = rng(id * 131 + 5), tilt = r() * Math.PI, long = 1.08 + r() * 0.2, N = 9 + Math.floor(r() * 3), front = 0.9 + r() * 0.14, w = 0.24 + r() * 0.16, pts: [number, number][] = [];
  // the main gate looks (almost) straight ahead
  pts.push([-w, front + (r() - 0.5) * 0.05], [w * (0.8 + r() * 0.5), front + (r() - 0.5) * 0.05]);
  for (let k = 1; k < N; k++) {
    const a = 0.45 + ((k - 0.5 + (r() - 0.5) * 0.75) / (N - 1)) * (Math.PI * 2 - 0.9), c = Math.cos(a - tilt), q = Math.sin(a - tilt), R = (0.9 + r() * 0.22) / Math.sqrt((c / long) ** 2 + (q * long) ** 2);
    pts.push([Math.sin(a) * R, Math.cos(a) * R]);
  }
  // hull, going round from +f to +l
  pts.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const half = (P: [number, number][]) => { const h: [number, number][] = []; for (const p of P) { while (h.length > 1) { const [a, b] = h.slice(-2); if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) < 0) break; h.pop(); } h.push(p); } h.pop(); return h; };
  const hull = [...half(pts), ...half([...pts].reverse())];
  // pace it out in pieces of one length, the first one with its middle straight ahead
  const at: number[] = [0]; hull.forEach((p, i) => { const q = hull[(i + 1) % hull.length]; at.push(at[i] + Math.hypot(q[0] - p[0], q[1] - p[1])); });
  const all = at[hull.length], spot = (s: number): [number, number] => { s = ((s % all) + all) % all; let i = 0; while (at[i + 1] < s) i++; const p = hull[i], q = hull[(i + 1) % hull.length], t = (s - at[i]) / (at[i + 1] - at[i]); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; };
  let s0 = 0;
  for (let i = 0, bd = Infinity; i < 2000; i++) { const s = (i / 2000) * all, p = spot(s), d = p[1] > 0 ? Math.abs(p[0]) : Infinity; if (d < bd) { bd = d; s0 = s; } }
  const pace = (L: number) => {
    const v: [number, number][] = []; let s = s0 - L / 2;
    for (let k = 0; k < WALL_PARTS; k++) { const p = spot(s); v.push(p); let lo = s + L, hi = s + L * 2.2; for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2, q = spot(m); if (Math.hypot(q[0] - p[0], q[1] - p[1]) < L) lo = m; else hi = m; } s = lo; }
    return { v, short: s0 - L / 2 + all - s };
  };
  let lo = (all / WALL_PARTS) * 0.85, hi = all / WALL_PARTS;
  for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (pace(m).short > 0) lo = m; else hi = m; }
  return new Outline(pace(lo).v.map(([l, f]) => [(l * PIECE) / lo, (f * PIECE) / lo]));
}

const plans = new Map<number, TownPlan>();
export function townPlan(id: number, castle: boolean, needs: Need[]): TownPlan {
  const key = id * 2 + Number(castle);
  let p = plans.get(key);
  if (!p) plans.set(key, p = lay(id, castle, needs));
  return p;
}

function lay(id: number, castled: boolean, needs: Need[]): TownPlan {
  const r = rng(id * 97 + 11), nodes: Node[] = [], streets: number[][] = [];
  const link = (a: number, b: number) => { if (a !== b && !nodes[a].next.includes(b)) { nodes[a].next.push(b); nodes[b].next.push(a); } };
  const node = (l: number, f: number, half: number, track = half) => nodes.push({ l, f, half, track, next: [], cost: Infinity, up: -1 }) - 1;
  const dist = (a: number, l: number, f: number) => Math.hypot(nodes[a].l - l, nodes[a].f - f);
  const closest = (of: number[], l: number, f: number) => of.reduce((b, k) => (dist(k, l, f) < dist(b, l, f) ? k : b), of[0]);
  const bump = (x: number) => Math.max(0, Math.cos(Math.max(-1, Math.min(1, x)) * Math.PI / 2));

  // ---- the through road, from the back gate past the market to the main gate; it was here before the town was
  const A = (r() < 0.5 ? -1 : 1) * (7 + r() * 8), B = (r() - 0.5) * 12, mid = (r() - 0.5) * 18, long = 30 + r() * 14, wide = 6 + r() * 3;
  const line = outline(id), rim = (l: number, f: number) => line.rim(l, f);
  /** A gate: `d` metres out from it (or in), `u` metres aside. */
  const gate = (q: number, d: number, u = 0): [number, number] => { const k = (q * WALL_PARTS) / 4, c = line.c[k], n = line.n[k], t = line.t[k]; return [c[0] + n[0] * d + t[0] * u, c[1] + n[1] * d + t[1] * u]; };
  /** A road past these spots, with a bend every seven metres. */
  const curve = (P: [number, number][]) => {
    const out: [number, number][] = [P[0]];
    for (let i = 0; i + 1 < P.length; i++) {
      const a = P[Math.max(0, i - 1)], b = P[i], d = P[i + 1], e = P[Math.min(P.length - 1, i + 2)], L = Math.hypot(d[0] - b[0], d[1] - b[1]), la = Math.hypot(b[0] - a[0], b[1] - a[1]) || L, le = Math.hypot(e[0] - d[0], e[1] - d[1]) || L, n = Math.max(1, Math.round(L / 7));
      const m0 = [0, 1].map((j) => ((d[j] - a[j]) / (L + la)) * L), m1 = [0, 1].map((j) => ((e[j] - b[j]) / (L + le)) * L);
      for (let k = 1; k <= n; k++) { const t = k / n, t2 = t * t, t3 = t2 * t, h = [2 * t3 - 3 * t2 + 1, t3 - 2 * t2 + t, 3 * t2 - 2 * t3, t3 - t2]; out.push([0, 1].map((j) => h[0] * b[j] + h[1] * m0[j] + h[2] * d[j] + h[3] * m1[j]) as [number, number]); }
    }
    return out;
  };
  const wob = () => (r() - 0.5) * 16, g0 = gate(0, -14), g2 = gate(2, -14), main: number[] = [];
  const mids = [0.22, 0.42, 0.62, 0.82].map((t): [number, number] => [g2[0] + (g0[0] - g2[0]) * t + A * Math.sin(t * Math.PI) + B * Math.sin(t * Math.PI * 2), g2[1] + (g0[1] - g2[1]) * t]);
  for (const [l, f] of curve([gate(2, FAR, wob()), gate(2, 42, wob()), gate(2, 10), g2, ...mids, g0, gate(0, 2)])) {
    const k = node(l, f, 3.2 + wide * bump((f - mid) / long), 3.1);
    if (main.length) link(main[main.length - 1], k);
    main.push(k);
  }
  streets.push(main);
  const level = (f: number) => main.reduce((b, k) => (Math.abs(nodes[k].f - f) < Math.abs(nodes[b].f - f) ? k : b), main[0]);
  const heart = level(mid), centre = nodes[heart];
  const market = main.filter((k) => nodes[k].half > 4.2);

  // ---- roads from the side gates, meeting it where they happen to
  const roads: number[][] = [];
  for (const s of [1, -1]) {
    const join = level(mid + s * (12 + r() * 26) * (r() < 0.5 ? 1 : -1)), p = nodes[join], a = (r() - 0.5) * 30, b = (r() - 0.5) * 18, road = [join], g = s > 0 ? 1 : 3, to = gate(g, -14);
    for (const [l, f] of curve([[p.l, p.f], [p.l + (to[0] - p.l) * 0.35, p.f + (to[1] - p.f) * 0.2 + a], [p.l + (to[0] - p.l) * 0.7, p.f + (to[1] - p.f) * 0.6 + b], to, gate(g, 10), gate(g, 42, wob()), gate(g, FAR, wob())]).slice(1)) {
      const k = node(l, f, 2.5);
      link(road[road.length - 1], k); road.push(k);
    }
    roads.push(road); streets.push(road);
  }

  // ---- the castle, at the edge with its back to the wall
  let castle: Lot | null = null;
  const side = r() < 0.5 ? 1 : -1;
  if (castled) {
    // where the wall runs straightest, between the back gate and the side gate
    const bend = (k: number) => [-1, 0].reduce((q, i) => q + Math.abs(line.n[k + i][0] * line.n[k + i + 1][1] - line.n[k + i][1] * line.n[k + i + 1][0]), 0);
    const ks = [15, 16, 17, 18].map((k) => (side > 0 ? k : WALL_PARTS - k)), k = ks.reduce((b, q) => (bend(q) < bend(b) ? q : b), ks[Math.floor(r() * 4)]), n = line.n[k];
    castle = { l: 0, f: 0, face: Math.atan2(-n[0], -n[1]), w: 46, d: 46, node: 0, cost: 0 };
    const t = line.t[k];
    for (let d = 29; d < 60; d++) { castle.l = line.c[k][0] - n[0] * d; castle.f = line.c[k][1] - n[1] * d; if ([-25, 25].every((u) => rim(castle!.l + n[0] * 25 + t[0] * u, castle!.f + n[1] * 25 + t[1] * u) < -3.5)) break; }
  }
  const inCastle = (l: number, f: number, by: number) => !!castle && Math.hypot(l - castle.l, f - castle.f) < 27 + by;

  // ---- lanes: from one road across to the next, starting wherever somebody first walked; alleys between them
  const lane = (from: number, to: number, bend: number, half: number, step = 7, hug = false) => {
    const p = nodes[from], q = nodes[to], L = Math.hypot(q.l - p.l, q.f - p.f), n = Math.max(1, Math.round(L / step)), pts: [number, number][] = [], ph = r() * 6;
    for (let i = 1; i < n; i++) {
      const t = i / n, o = bend * Math.sin(t * Math.PI) + Math.sin(t * 7 + ph) * Math.min(2.6, L * 0.03);
      let l = p.l + (q.l - p.l) * t + ((q.f - p.f) / L) * o, f = p.f + (q.f - p.f) * t - ((q.l - p.l) / L) * o;
      // the outermost lane keeps to the line where the wall will run
      if (hug) for (let k = Math.min(1, Math.sin(t * Math.PI) * 1.7) * 0.5; k > 0 && rim(l, f) < -30; k -= 0.02) { l *= 1.02; f *= 1.02; }
      while (rim(l, f) > EDGE - 8) { l *= 0.97; f *= 0.97; }
      if (inCastle(l, f, 3)) return null;
      pts.push([l, f]);
    }
    const way = [from];
    for (const [l, f] of pts) { const k = node(l, f, half); link(way[way.length - 1], k); way.push(k); }
    link(way[way.length - 1], to); way.push(to); streets.push(way);
    return way;
  };
  const front = main.slice(main.indexOf(heart)), back = main.slice(0, main.indexOf(heart) + 1).reverse();
  for (const [P, Q] of [[front, roads[0]], [roads[0], back], [back, roads[1]], [roads[1], front]]) {
    const across: number[][] = [];
    const at = (road: number[], want: number) => road.filter((k) => rim(nodes[k].l, nodes[k].f) < EDGE - 4).reduce((b, k) => (Math.abs(dist(k, 0, 0) - want) < Math.abs(dist(b, 0, 0) - want) ? k : b), road[0]);
    for (const d of [47, 82, 118]) {
      if (r() < 0.12) continue;
      // bulging outwards, more or less: lanes cut corners
      const l = lane(at(P, d + (r() - 0.5) * 24), at(Q, d + (r() - 0.5) * 24), -d * (0.12 + r() * 0.38), 1.9, 7, d > 100);
      if (l && l.length > 3) across.push(l);
    }
    for (let i = 0; i < across.length; i++) for (let k = 0, n = i && r() < 0.7 ? 2 : 1; k < n; k++) {
      const out = across[i], t = (k + 0.25 + r() * 0.5) / n, a = out[Math.max(1, Math.min(out.length - 2, Math.round(t * (out.length - 1))))];
      lane(a, i ? closest(across[i - 1], nodes[a].l * 0.7 + (r() - 0.5) * 22, nodes[a].f * 0.7 + (r() - 0.5) * 22) : closest(P, nodes[a].l * 0.3, nodes[a].f * 0.3), (r() - 0.5) * 10, 1.4, 6);
    }
  }
  if (castle) {
    // a street up to the castle gate
    const g = node(castle.l + Math.sin(castle.face) * 27, castle.f + Math.cos(castle.face) * 27, 2.3), to = closest(nodes.map((_, k) => k).filter((k) => k !== g), nodes[g].l, nodes[g].f);
    lane(to, g, 2, 2.3); castle.node = g;
  }

  // ---- how far everything is from the market, for somebody who keeps to the good roads
  nodes[heart].cost = 0;
  for (const open = new Set(nodes.map((_, k) => k)); open.size;) {
    let k = -1;
    for (const q of open) if (k < 0 || nodes[q].cost < nodes[k].cost) k = q;
    open.delete(k);
    for (const q of nodes[k].next) {
      const c = nodes[k].cost + dist(k, nodes[q].l, nodes[q].f) * (nodes[q].half > 3 ? 0.55 : nodes[q].half > 2.4 ? 0.75 : 1.1);
      if (c < nodes[q].cost) { nodes[q].cost = c; nodes[q].up = k; }
    }
  }

  // ---- what stands where: no two things on one spot, nothing in the street
  const CELL = 12, grid = new Map<number, Lot[]>(), ways = new Map<number, { l: number; f: number; half: number }[]>(), cell = (l: number, f: number) => Math.floor(l / CELL) * 1000 + Math.floor(f / CELL);
  nodes.forEach((p, i) => { for (const j of p.next) if (j > i) { const q = nodes[j], n = Math.ceil(dist(i, q.l, q.f) / 1.6); for (let k = 0; k <= n; k++) { const t = k / n, o = { l: p.l + (q.l - p.l) * t, f: p.f + (q.f - p.f) * t, half: p.half + (q.half - p.half) * t }, c = cell(o.l, o.f); (ways.get(c) ?? ways.set(c, []).get(c)!).push(o); } } });
  const around = <T,>(m: Map<number, T[]>, o: Lot, R: number, fn: (q: T) => boolean) => {
    for (let i = Math.floor((o.l - R) / CELL); i <= Math.floor((o.l + R) / CELL); i++) for (let j = Math.floor((o.f - R) / CELL); j <= Math.floor((o.f + R) / CELL); j++) { const l = m.get(i * 1000 + j); if (l) for (const q of l) if (fn(q)) return true; }
    return false;
  };
  const corners = (o: Lot) => { const c = Math.cos(o.face), s = Math.sin(o.face); return [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([i, j]) => { const u = (i * o.w) / 2, v = (j * o.d) / 2; return [o.l + u * c + v * s, o.f - u * s + v * c] as const; }); };
  const off = (o: Lot, l: number, f: number) => { const c = Math.cos(o.face), s = Math.sin(o.face), dl = l - o.l, df = f - o.f; return Math.hypot(Math.max(0, Math.abs(dl * c - df * s) - o.w / 2), Math.max(0, Math.abs(dl * s + df * c) - o.d / 2)); };
  const clash = (a: Lot, b: Lot) => {
    if (Math.hypot(a.l - b.l, a.f - b.f) > (Math.hypot(a.w, a.d) + Math.hypot(b.w, b.d)) / 2) return false;
    const X = corners(a), Y = corners(b);
    for (const o of [a, b]) for (const e of [o.face, o.face + Math.PI / 2]) {
      const s = Math.sin(e), c = Math.cos(e), P = X.map(([l, f]) => l * s + f * c), Q = Y.map(([l, f]) => l * s + f * c);
      if (Math.max(...P) <= Math.min(...Q) + 0.02 || Math.max(...Q) <= Math.min(...P) + 0.02) return false;
    }
    return true;
  };
  const take = (o: Lot) => { const R = Math.hypot(o.w, o.d) / 2; for (let i = Math.floor((o.l - R) / CELL); i <= Math.floor((o.l + R) / CELL); i++) for (let j = Math.floor((o.f - R) / CELL); j <= Math.floor((o.f + R) / CELL); j++) { const c = i * 1000 + j; (grid.get(c) ?? grid.set(c, []).get(c)!).push(o); } };
  const free = (o: Lot) => {
    const R = Math.hypot(o.w, o.d) / 2, ds = corners(o).map(([l, f]) => rim(l, f)), lo = Math.min(...ds), hi = Math.max(...ds);
    if ((hi > EDGE && lo < OUTSIDE) || hi > FAR + 30) return false;
    // the ground before the main gate belongs to the soldiers
    if (lo >= OUTSIDE && o.f > 20 && Math.abs(o.l) < 190) return false;
    return !around(ways, o, R + 10, (w) => off(o, w.l, w.f) < w.half) && !around(grid, o, R, (q) => clash(o, q));
  };
  /** A lot beside a street, its front `gap` from the edge of it: at `s` metres along, on this side. */
  const beside = (line: number[], s: number, sd: number, w: number, d: number, gap: number): Lot | null => {
    for (let i = 0; i + 1 < line.length; i++) {
      const p = nodes[line[i]], q = nodes[line[i + 1]], L = Math.hypot(q.l - p.l, q.f - p.f);
      if (s > L) { s -= L; continue; }
      const t = s / L, ul = (q.l - p.l) / L, uf = (q.f - p.f) / L, nl = uf * sd, nf = -ul * sd, o = Math.max(p.half + (q.half - p.half) * t, 0) + gap + d / 2 + Math.abs(q.half - p.half) * 0.3;
      return { l: p.l + ul * s + nl * o, f: p.f + uf * s + nf * o, face: Math.atan2(-nl, -nf), w, d, node: t < 0.5 ? line[i] : line[i + 1], cost: p.cost + (q.cost - p.cost) * t };
    }
    return null;
  };
  const length = (line: number[]) => { let n = 0; for (let i = 0; i + 1 < line.length; i++) n += dist(line[i], nodes[line[i + 1]].l, nodes[line[i + 1]].f); return n; };
  const best = (w: number, d: number, score: (o: Lot) => number, gap = 1): Lot => {
    let b: Lot | null = null, bs = Infinity;
    for (const line of streets) for (const sd of [-1, 1]) for (let s = r() * 4, L = length(line); s < L; s += 4) {
      const o = beside(line, s, sd, w, d, gap);
      if (!o) continue;
      const q = score(o) + r() * 9;
      if (q < bs && free(o)) { bs = q; b = o; }
    }
    return b ?? { l: 0, f: -90, face: 0, w, d, node: main[0], cost: 90 };
  };
  if (castle) take(castle);
  // the church beside the market, in its churchyard, its long side to the street
  const church = best(36, 21, (o) => Math.hypot(o.l - centre.l, o.f - centre.f) * 1.2);
  take(church);
  const works: Lot[] = needs.map((n, i) => {
    // the first market is the wide part of the street itself
    if (n.like < 0) { const k = market[Math.floor(market.length * (i % 2 ? 0.68 : 0.34))] ?? heart, p = nodes[k], q = nodes[p.next[0]]; return { l: p.l, f: p.f, face: Math.atan2(q.l - p.l, q.f - p.f) + Math.PI / 2, w: n.w, d: n.d, node: k, cost: p.cost }; }
    const o = best(n.w, n.d, (q) => Math.abs(Math.hypot(q.l - centre.l, q.f - centre.f) - n.like) + (rim(q.l, q.f) > 0 ? 60 : 0));
    take(o);
    return o;
  });

  const houses: HousePlot[] = [], crofts: Croft[] = [];
  const house = (o: Lot | null, look: number) => {
    if (!o || !free(o)) return null;
    // people settle near the others, but never quite in order; now and then somebody likes it lonely; outside the gates they come last
    const at = Math.hypot(o.l, o.f), away = rim(o.l, o.f) > 0, h: HousePlot = { ...o, look, cost: (o.cost + at * 0.3) * (0.62 + r() * 0.8) * (at > 60 && !away && r() < 0.06 ? 0.3 : 1) + (away ? 55 : 0) };
    houses.push(h); take(o);
    return h;
  };
  for (const line of streets) for (const sd of [-1, 1]) {
    const L = length(line);
    for (let s = 1 + r() * 3; s < L;) {
      const p = beside(line, s, sd, 1, 1, 0);
      if (!p) break;
      // narrow fronts side by side where trade is; farmsteads with a yard elsewhere
      const tight = p.cost + r() * 22 < 62, q = r(), look = tight ? (q < 0.74 ? 3 : q < 0.9 ? 0 : 2) : q < 0.45 ? 0 : q < 0.6 ? 1 : 2, end = !tight && r() < 0.28, [a, b] = LOOKS[look], w = end ? b : a, d = end ? a : b;
      const o = beside(line, s + w / 2, sd, w, d, tight ? 0.15 + r() * r() * 2.2 : 0.8 + r() * r() * 5);
      if (o) o.face += (r() - 0.5) * (tight ? 0.05 : 0.2);
      const h = house(o, look);
      if (!h) { s += 1.6; continue; }
      if (end) { h.face += r() < 0.5 ? Math.PI / 2 : -Math.PI / 2; h.w = a; h.d = b; }
      s += w + (tight ? 0.15 + (r() < 0.2 ? 1.6 : r() * 0.4) : 2.5 + r() * r() * 12);
      // the strip behind: as deep as there is room for, and no deeper than anybody can dig
      const s2 = Math.sin(o!.face), c2 = Math.cos(o!.face), cw = w + (tight ? 0 : 2 + r() * 3);
      for (const depth of tight ? [26, 19, 13, 8] : [24, 18, 12, 8]) {
        const m = (d + depth) / 2 + 0.4, c: Croft = { l: o!.l - s2 * m, f: o!.f - c2 * m, face: o!.face, w: cw, d: depth, node: h.node, cost: h.cost + 3, house: h, use: r() < 0.6 ? 0 : r() < 0.55 ? 1 : 2 };
        if (free(c)) { take(c); crofts.push(c); break; }
      }
    }
  }
  // later comers build on the strips behind, until there is hardly a garden left
  for (const far of [0, 1]) for (const c of [...crofts].sort((p, q) => p.cost - q.cost)) {
    if (houses.length >= MOST) break;
    if (c.d < 12 + far * 10 || c.w < 5) continue;
    const s = Math.sin(c.face), k = Math.cos(c.face), m = c.d * 0.16 + (far ? 0.18 * c.d : 0) - (far ? 0 : c.d * 0.28), look = c.w > 9.6 && r() < 0.5 ? 0 : 2, [w, d] = LOOKS[look], turn = c.w < 6.6 ? Math.PI / 2 : 0;
    houses.push({ l: c.l - s * m, f: c.f - k * m, face: c.face + turn, w, d, node: c.node, look, cost: c.cost + 60 + far * 40 + r() * 40 });
  }
  // wells where people meet
  const wells: Lot[] = [];
  for (const k of [heart, ...nodes.map((_, i) => i).filter((i) => i !== heart && nodes[i].next.length > 2 && rim(nodes[i].l, nodes[i].f) < EDGE && r() < 0.35)]) {
    const p = nodes[k], a = r() * 6.28;
    for (let i = 0; i < 8; i++) { const e = a + i * 0.8, out = k === heart ? p.half * 0.55 : p.half + 1.8, o: Lot = { l: p.l + Math.sin(e) * out, f: p.f + Math.cos(e) * out, face: e + Math.PI, w: 2.8, d: 2.8, node: k, cost: p.cost }; if (k === heart || (free({ ...o, w: 1.5, d: 1.5 }))) { take(o); wells.push(o); break; } }
  }
  houses.sort((a, b) => a.cost - b.cost); crofts.sort((a, b) => a.cost - b.cost); wells.sort((a, b) => a.cost - b.cost);

  // ---- open fields: furlongs of long strips, each bundle lying its own way; near ones give way as the town grows
  const fields: Field[] = [], tilt = r() * 1.5, G = 66, ct = Math.cos(tilt), st = Math.sin(tilt);
  for (let i = -5; i <= 5; i++) for (let j = -5; j <= 5; j++) {
    const u = (i + (j % 2 ? 0.3 : 0)) * G + (r() - 0.5) * 12, v = j * G * 0.94 + (r() - 0.5) * 8, l = u * ct + v * st, f = v * ct - u * st, d = Math.hypot(l, f);
    const o: Lot = { l, f, face: tilt + (r() < 0.45 ? Math.PI / 2 : 0) + (r() - 0.5) * 0.1, w: G - 5 - r() * 12, d: G - 7 - r() * 10, node: 0, cost: 0 };
    if (d < 42 || d > 318 || r() < 0.12 || (f > 100 && Math.abs(l) < 205) || (castle && clash(o, castle))) continue;
    // cut back where a road runs through
    let ok = false;
    for (let n = 0; n < 5 && !ok; n++) { ok = !around(ways, o, Math.hypot(o.w, o.d) / 2 + 4, (q) => q.half > 2.4 && off(o, q.l, q.f) < 3.5); if (!ok) { const near = nodes[closest([...main, ...roads.flat()], o.l, o.f)], k = Math.hypot(o.l - near.l, o.f - near.f) || 1; o.l += ((o.l - near.l) / k) * 5; o.f += ((o.f - near.f) / k) * 5; o.w -= 8; o.d -= 8; } }
    if (ok) fields.push({ l: o.l, f: o.f, face: o.face, w: o.w, d: o.d, crop: Math.floor(r() * 3) });
  }
  // workshops go up later and take the ground then (see Battle.till); church and castle are there from the first
  const big = [church, ...(castle ? [castle] : [])], closes: Lot[] = [], early = houses.slice(0, Math.floor(houses.length * 0.4));
  // inside the walls, ground not built on yet: gardens, orchards, paddocks
  for (let k = 0; k < 1600; k++) {
    const a = r() * Math.PI * 2, d = 30 + r() * 140, l = Math.sin(a) * d, f = Math.cos(a) * d;
    if (rim(l, f) > -16) continue;
    const n = nodes[closest(nodes.map((_, i) => i), l, f)], face = Math.atan2(n.l - l, n.f - f), u = r();
    // as big as the gap allows
    for (let w = 24 + r() * 22, e = 30 + r() * 30, t = 0; t < 5; t++, w *= 0.82, e *= 0.82) {
      const o: Lot = { l, f, face, w, d: e, node: 0, cost: 0 }, R = Math.hypot(w, e) / 2;
      if (w < 13 || Math.max(...corners(o).map(([l, f]) => rim(l, f))) > -9 || around(ways, o, R + 4, (q) => q.half > 2.4 && off(o, q.l, q.f) < q.half + 1.5) || [...big, ...closes].some((q) => clash({ ...o, w: w + 2, d: e + 2 }, q)) || early.some((h) => Math.abs(h.l - o.l) < R + 8 && Math.abs(h.f - o.f) < R + 8 && over(o, h.l, h.f, 4.5))) continue;
      closes.push(o); fields.push({ l, f, face, w, d: e, crop: u < 0.3 ? 4 : u < 0.45 ? 5 : Math.floor(r() * 4), inner: true });
      break;
    }
  }
  fields.sort((p, q) => Math.hypot(p.l, p.f) - Math.hypot(q.l, q.f));
  return { line, nodes, gates: [main[main.length - 1], main[0], roads[0][roads[0].length - 1], roads[1][roads[1].length - 1]], market, works, church, castle, houses, crofts, wells, fields };
}
/** Is this point on (or within `by` metres of) a lot? */
export function over(o: { l: number; f: number; face: number; w: number; d: number }, l: number, f: number, by = 0) {
  const c = Math.cos(o.face), s = Math.sin(o.face), dl = l - o.l, df = f - o.f;
  return Math.abs(dl * c - df * s) < o.w / 2 + by && Math.abs(dl * s + df * c) < o.d / 2 + by;
}
