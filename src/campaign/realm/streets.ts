// How a settlement lies, after real medieval towns: a through road that widens into a market, roads joining it from the
// sides, lanes between them; narrow houses gable to the street in the middle with long strips of land behind, farmsteads
// with room around them further out, ribbons of houses along the roads outside the gates. A castle, where there is one,
// stands at the edge. Open fields all around. Nobody planned it, but the same town always comes out the same.
// Coordinates are the town's own: `f` metres towards the main gate, `l` metres sideways. Facing is an angle from +f to +l.
import { rng } from '../../core/terrain';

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
export interface Field { l: number; f: number; face: number; w: number; d: number; crop: number; /** A small close inside the walls, tilled once there are walls. */ inner?: boolean; }
export interface TownPlan { nodes: Node[]; /** Where each road leaves the town. */ gates: number[]; market: number[]; works: Lot[]; church: Lot; castle: Lot | null; houses: HousePlot[]; crofts: Croft[]; wells: Lot[]; fields: Field[]; }

/** Houses by look: cottage, longhouse, small cottage, and the narrow town house with its gable to the street. Front and depth in metres. */
export const LOOKS: [number, number][] = [[9, 5], [13.5, 5.6], [6.4, 4.8], [5.4, 10]];
/** Distance from the middle to the wall. */
export const WALL_R = 150;
/** The watch needs room behind the wall, and nothing is built right in front of it. */
const EDGE = WALL_R - 11, OUTSIDE = WALL_R + 16, FAR = WALL_R + 74, MOST = 304;
/** What a work wants to be near, and how much ground it needs. */
export interface Need { like: number; w: number; d: number; }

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
  const main: number[] = [];
  for (let f = -FAR; f <= WALL_R + 1; f += 7) {
    const t = f / WALL_R, bend = Math.abs(t) >= 1 ? 0 : (A * Math.cos(t * Math.PI / 2) + B * Math.sin(t * Math.PI)) * Math.min(1, (1 - Math.abs(t)) * 4);
    const k = node(bend + (t < -1 ? Math.sin((t + 1) * 5) * 7 : 0), f, 3.2 + wide * bump((f - mid) / long), 3.1);
    if (main.length) link(main[main.length - 1], k);
    main.push(k);
  }
  streets.push(main);
  const heart = closest(main, nodes[main[0]].l, mid), centre = nodes[heart];
  const market = main.filter((k) => nodes[k].half > 4.2);

  // ---- roads from the side gates, meeting it where they happen to
  const roads: number[][] = [];
  for (const s of [1, -1]) {
    const join = closest(main, A, mid + s * (12 + r() * 26) * (r() < 0.5 ? 1 : -1)), p = nodes[join], a = (r() - 0.5) * 34, b = (r() - 0.5) * 16, line = [join];
    const n = Math.round((FAR - 6) / 7);
    for (let i = 1; i <= n; i++) {
      const l = s * (i / n) * FAR, t = Math.min(1, Math.abs(l) / WALL_R), f = Math.abs(l) >= WALL_R - 8 ? Math.sin((Math.abs(l) - WALL_R) * 0.04) * (Math.abs(l) > WALL_R ? 8 : 0) : p.f * (1 - t) ** 1.3 * 1 + a * Math.sin(t * Math.PI) + b * Math.sin(t * Math.PI * 2);
      if (Math.abs(l - p.l) < 5 || (l - p.l) * s < 0) continue;
      const k = node(l, f, 2.5);
      link(line[line.length - 1], k); line.push(k);
    }
    roads.push(line); streets.push(line);
  }

  // ---- the castle, at the edge with its back to the wall
  let castle: Lot | null = null;
  const side = r() < 0.5 ? 1 : -1;
  if (castled) {
    const a = side * (2.2 + r() * 0.3), d = WALL_R - 34;
    castle = { l: Math.sin(a) * d, f: Math.cos(a) * d, face: a + Math.PI, w: 46, d: 46, node: 0, cost: 0 };
  }
  const inCastle = (l: number, f: number, by: number) => !!castle && Math.hypot(l - castle.l, f - castle.f) < 27 + by;

  // ---- lanes: from one road across to the next, starting wherever somebody first walked; alleys between them
  const lane = (from: number, to: number, bend: number, half: number, step = 7) => {
    const p = nodes[from], q = nodes[to], L = Math.hypot(q.l - p.l, q.f - p.f), n = Math.max(1, Math.round(L / step)), pts: [number, number][] = [], ph = r() * 6;
    for (let i = 1; i < n; i++) {
      const t = i / n, o = bend * Math.sin(t * Math.PI) + Math.sin(t * 7 + ph) * Math.min(2.6, L * 0.03);
      let l = p.l + (q.l - p.l) * t + ((q.f - p.f) / L) * o, f = p.f + (q.f - p.f) * t - ((q.l - p.l) / L) * o;
      const d = Math.hypot(l, f);
      if (d > EDGE - 8) { l *= (EDGE - 8) / d; f *= (EDGE - 8) / d; }
      if (inCastle(l, f, 3)) return null;
      pts.push([l, f]);
    }
    const line = [from];
    for (const [l, f] of pts) { const k = node(l, f, half); link(line[line.length - 1], k); line.push(k); }
    link(line[line.length - 1], to); line.push(to); streets.push(line);
    return line;
  };
  const front = main.slice(main.indexOf(heart)), back = main.slice(0, main.indexOf(heart) + 1).reverse();
  for (const [P, Q] of [[front, roads[0]], [roads[0], back], [back, roads[1]], [roads[1], front]]) {
    const across: number[][] = [];
    const at = (line: number[], want: number) => line.reduce((b, k) => (Math.abs(dist(k, 0, 0) - want) < Math.abs(dist(b, 0, 0) - want) ? k : b), line[0]);
    for (const d of [47, 82, 118]) {
      if (r() < 0.12) continue;
      // bulging outwards, more or less: lanes cut corners
      const l = lane(at(P, d + (r() - 0.5) * 24), at(Q, d + (r() - 0.5) * 24), -d * (0.12 + r() * 0.38), 1.9);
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
    const R = Math.hypot(o.w, o.d) / 2, ds = corners(o).map(([l, f]) => Math.hypot(l, f)), lo = Math.min(...ds), hi = Math.max(...ds);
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
    const o = best(n.w, n.d, (q) => Math.abs(Math.hypot(q.l - centre.l, q.f - centre.f) - n.like) + (Math.hypot(q.l, q.f) > WALL_R ? 60 : 0));
    take(o);
    return o;
  });

  const houses: HousePlot[] = [], crofts: Croft[] = [];
  const house = (o: Lot | null, look: number) => {
    if (!o || !free(o)) return null;
    // people settle near the others, but never quite in order; now and then somebody likes it lonely; outside the gates they come last
    const at = Math.hypot(o.l, o.f), h: HousePlot = { ...o, look, cost: (o.cost + at * 0.3) * (0.62 + r() * 0.8) * (at > 60 && at < WALL_R && r() < 0.06 ? 0.3 : 1) + (at > WALL_R ? 55 : 0) };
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
  for (const k of [heart, ...nodes.map((_, i) => i).filter((i) => i !== heart && nodes[i].next.length > 2 && dist(i, 0, 0) < EDGE && r() < 0.35)]) {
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
  const big = [...works.filter((_, i) => needs[i].like >= 0), church, ...(castle ? [castle] : [])], closes: Lot[] = [];
  for (let k = 0; k < 500; k++) {
    const a = r() * Math.PI * 2, d = 40 + r() * 92, n = nodes[closest(nodes.map((_, i) => i), Math.sin(a) * d, Math.cos(a) * d)], w = 15 + r() * 11, e = 20 + r() * 14;
    const o: Lot = { l: Math.sin(a) * d, f: Math.cos(a) * d, face: Math.atan2(n.l - Math.sin(a) * d, n.f - Math.cos(a) * d), w, d: e, node: 0, cost: 0 }, R = Math.hypot(w, e) / 2;
    if (d + R > EDGE + 3 || around(ways, o, R + 4, (q) => q.half > 2.4 && off(o, q.l, q.f) < q.half + 1.5) || [...big, ...closes].some((q) => clash({ ...o, w: w + 2, d: e + 2 }, q))) continue;
    closes.push(o); fields.push({ l: o.l, f: o.f, face: o.face, w, d: e, crop: Math.floor(r() * 4), inner: true });
  }
  fields.sort((p, q) => Math.hypot(p.l, p.f) - Math.hypot(q.l, q.f));
  return { nodes, gates: [main[main.length - 1], main[0], roads[0][roads[0].length - 1], roads[1][roads[1].length - 1]], market, works, church, castle, houses, crofts, wells, fields };
}
/** Is this point on (or within `by` metres of) a lot? */
export function over(o: { l: number; f: number; face: number; w: number; d: number }, l: number, f: number, by = 0) {
  const c = Math.cos(o.face), s = Math.sin(o.face), dl = l - o.l, df = f - o.f;
  return Math.abs(dl * c - df * s) < o.w / 2 + by && Math.abs(dl * s + df * c) < o.d / 2 + by;
}
