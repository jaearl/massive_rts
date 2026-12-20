// How a town lies: crooked roads from the keep to the gates, lanes that wandered off them, and houses that settled along
// whatever was closest. Nobody planned it, but the same town always comes out the same.
// Coordinates are the town's own: `f` metres towards the main gate, `l` metres sideways. Facing is an angle from +f to +l.
import { rng } from '../../core/terrain';

/** A bend or a corner in a street. */
export interface Node { l: number; f: number; /** Half the width of the street here. */ half: number; next: number[]; /** Steps from the keep, in metres of good road. */ cost: number; /** The way home. */ up: number; }
/** Something that stands by a street: `w` along its front, `d` deep. */
export interface Lot { l: number; f: number; face: number; w: number; d: number; /** The corner it belongs to. */ node: number; cost: number; }
export interface HousePlot extends Lot { /** Which model (see LOOKS). */ look: number; }
export interface TownPlan { nodes: Node[]; works: Lot[]; houses: HousePlot[]; yards: (Lot & { well: boolean })[]; }

/** Room a house needs by look: cottage, longhouse, small cottage with a lean-to. */
const LOOKS: [number, number][] = [[4.9, 4], [6.6, 4.1], [4.2, 3.7]];
/** Nothing is built beyond this: the watch needs room behind the wall. */
const EDGE = 84;
const MOST = 304;
/** What a work wants to be near, and how much ground it needs. */
export interface Need { like: number; w: number; d: number; }

const plans = new Map<number, TownPlan>();
export function townPlan(id: number, needs: Need[]): TownPlan {
  let p = plans.get(id);
  if (!p) plans.set(id, p = lay(id, needs));
  return p;
}

function lay(id: number, needs: Need[]): TownPlan {
  const r = rng(id * 97 + 11), nodes: Node[] = [], streets: number[][] = [];
  const link = (a: number, b: number) => { if (a !== b && !nodes[a].next.includes(b)) { nodes[a].next.push(b); nodes[b].next.push(a); } };
  const node = (l: number, f: number, half: number) => {
    const d = Math.hypot(l, f), k = half < 2 && d > 79 ? 79 / d : 1; // lanes keep clear of the wall
    return nodes.push({ l: l * k, f: f * k, half, next: [], cost: Infinity, up: -1 }) - 1;
  };
  const polar = (a: number, d: number) => [Math.sin(a) * d, Math.cos(a) * d] as const;
  const dist = (a: number, l: number, f: number) => Math.hypot(nodes[a].l - l, nodes[a].f - f);
  const closest = (of: number[], l: number, f: number) => of.reduce((b, k) => (dist(k, l, f) < dist(b, l, f) ? k : b), of[0]);

  // ---- the open ground round the keep
  const square: number[] = [];
  for (let k = 0; k < 12; k++) square.push(node(...polar((k / 12) * Math.PI * 2, 13.5 + r() * 2), 2.4));
  square.forEach((k, i) => link(k, square[(i + 1) % 12]));

  // ---- four roads to the gates; the main one is the widest and the straightest
  const roads: number[][] = [];
  for (let g = 0; g < 4; g++) {
    const a = (g * Math.PI) / 2, A = (r() < 0.5 ? -1 : 1) * (g ? 6 + r() * 7 : 3 + r() * 3), B = (r() - 0.5) * (g ? 9 : 4), line = [square[g * 3]];
    for (let d = 20; d <= 93; d += 5) {
      const t = Math.min(1, (d - 14) / 70), off = A * Math.sin(t * Math.PI) + B * Math.sin(t * Math.PI * 2), c = Math.cos(a), s = Math.sin(a);
      const k = node(s * d + c * off, c * d - s * off, g ? 2.3 : 3.1);
      link(line[line.length - 1], k); line.push(k);
    }
    roads.push(line); streets.push(line);
  }

  // ---- lanes from one road across to the next, each starting where it happened to start, and alleys between them
  const lane = (from: number, to: number, bend: number, half: number, step = 5) => {
    const p = nodes[from], q = nodes[to], L = Math.hypot(q.l - p.l, q.f - p.f), n = Math.max(1, Math.round(L / step)), line = [from], ph = r() * 6;
    for (let i = 1; i < n; i++) {
      const t = i / n, o = bend * Math.sin(t * Math.PI) + Math.sin(t * 7 + ph) * Math.min(1.6, L * 0.03);
      const k = node(p.l + (q.l - p.l) * t + ((q.f - p.f) / L) * o, p.f + (q.f - p.f) * t - ((q.l - p.l) / L) * o, half);
      link(line[line.length - 1], k); line.push(k);
    }
    link(line[line.length - 1], to); line.push(to); streets.push(line);
    return line;
  };
  for (let g = 0; g < 4; g++) {
    const A = roads[g], B = roads[(g + 1) % 4], across: number[][] = [square.slice(g * 3, g * 3 + 3)];
    for (const d of [32, 52, 73]) {
      const at = (line: number[]) => { const want = d + (r() - 0.5) * 11; return line.slice(1).reduce((b, k) => (Math.abs(Math.hypot(nodes[k].l, nodes[k].f) - want) < Math.abs(Math.hypot(nodes[b].l, nodes[b].f) - want) ? k : b), line[1]); };
      // bulging outwards (that side is to the left of the way from A to B), more or less
      across.push(lane(at(A), at(B), -d * (0.3 + r() * 0.24), 1.7));
    }
    for (let i = 1; i < across.length; i++) for (let k = 0, n = i > 1 && r() < 0.6 ? 2 : 1; k < n; k++) {
      const out = across[i], t = (k + 0.3 + r() * 0.4) / n, a = out[Math.max(1, Math.min(out.length - 2, Math.round(t * (out.length - 1))))];
      lane(a, closest(across[i - 1], nodes[a].l + (r() - 0.5) * 14, nodes[a].f + (r() - 0.5) * 14), (r() - 0.5) * 7, 1.3, 4.5);
    }
  }

  // ---- how far everything is from the keep, for somebody who keeps to the good roads
  nodes[square[0]].cost = 0;
  for (const open = new Set(nodes.map((_, k) => k)); open.size;) {
    let k = -1;
    for (const q of open) if (k < 0 || nodes[q].cost < nodes[k].cost) k = q;
    open.delete(k);
    for (const q of nodes[k].next) {
      const c = nodes[k].cost + dist(k, nodes[q].l, nodes[q].f) * (nodes[q].half > 3 ? 0.55 : nodes[q].half > 2 ? 0.8 : 1.1);
      if (c < nodes[q].cost) { nodes[q].cost = c; nodes[q].up = k; }
    }
  }

  // ---- what stands where: no two things on one spot, nothing in the street
  const taken: Lot[] = [], ways: { l: number; f: number; half: number }[] = [];
  nodes.forEach((p, i) => { for (const j of p.next) if (j > i) { const q = nodes[j], n = Math.ceil(dist(i, q.l, q.f) / 1.5); for (let k = 0; k <= n; k++) ways.push({ l: p.l + ((q.l - p.l) * k) / n, f: p.f + ((q.f - p.f) * k) / n, half: Math.min(p.half, q.half) }); } });
  /** Distance from a point to a lot's walls. */
  const off = (o: Lot, l: number, f: number) => {
    const c = Math.cos(o.face), s = Math.sin(o.face), dl = l - o.l, df = f - o.f;
    return Math.hypot(Math.max(0, Math.abs(dl * c - df * s) - o.w / 2), Math.max(0, Math.abs(dl * s + df * c) - o.d / 2));
  };
  const corners = (o: Lot) => { const c = Math.cos(o.face), s = Math.sin(o.face); return [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([i, j]) => { const u = (i * o.w) / 2, v = (j * o.d) / 2; return [o.l + u * c + v * s, o.f - u * s + v * c] as const; }); };
  const clash = (a: Lot, b: Lot) => {
    if (Math.hypot(a.l - b.l, a.f - b.f) > (Math.hypot(a.w, a.d) + Math.hypot(b.w, b.d)) / 2) return false;
    const A = corners(a), B = corners(b);
    for (const o of [a, b]) for (const e of [o.face, o.face + Math.PI / 2]) {
      const s = Math.sin(e), c = Math.cos(e), P = A.map(([l, f]) => l * s + f * c), Q = B.map(([l, f]) => l * s + f * c);
      if (Math.max(...P) <= Math.min(...Q) || Math.max(...Q) <= Math.min(...P)) return false;
    }
    return true;
  };
  const free = (o: Lot) => {
    const R = Math.hypot(o.w, o.d) / 2;
    if (Math.hypot(o.l, o.f) < 11 + R || corners(o).some(([l, f]) => Math.hypot(l, f) > EDGE + 2)) return false;
    return !ways.some((w) => Math.abs(w.l - o.l) < R + 4 && Math.abs(w.f - o.f) < R + 4 && off(o, w.l, w.f) < w.half) && !taken.some((q) => clash(o, q));
  };
  /** A lot beside a street, its front `gap` from the edge of it: at `s` metres along, on this side. */
  const beside = (line: number[], s: number, side: number, w: number, d: number, gap: number): Lot | null => {
    for (let i = 0; i + 1 < line.length; i++) {
      const p = nodes[line[i]], q = nodes[line[i + 1]], L = Math.hypot(q.l - p.l, q.f - p.f);
      if (s > L) { s -= L; continue; }
      const ul = (q.l - p.l) / L, uf = (q.f - p.f) / L, nl = uf * side, nf = -ul * side, o = Math.max(p.half, q.half) + gap + d / 2;
      return { l: p.l + ul * s + nl * o, f: p.f + uf * s + nf * o, face: Math.atan2(-nl, -nf), w, d, node: s < L / 2 ? line[i] : line[i + 1], cost: p.cost + (q.cost - p.cost) * (s / L) };
    }
    return null;
  };
  const length = (line: number[]) => { let n = 0; for (let i = 0; i + 1 < line.length; i++) n += dist(line[i], nodes[line[i + 1]].l, nodes[line[i + 1]].f); return n; };

  // workshops, market, church and farms pick their ground first
  const works: Lot[] = needs.map((n) => {
    let best: Lot | null = null, bs = Infinity;
    for (const line of streets) for (const side of [-1, 1]) for (let s = r() * 4, L = length(line); s < L; s += 4) {
      const o = beside(line, s, side, n.w, n.d, 0.8);
      if (!o) continue;
      const score = Math.abs(Math.hypot(o.l, o.f) - n.like) + r() * 12;
      if (score < bs && free(o)) { bs = score; best = o; }
    }
    best ??= { l: 0, f: -60, face: 0, w: n.w, d: n.d, node: square[6], cost: 60 };
    taken.push(best);
    return best;
  });

  const houses: HousePlot[] = [], yards: (Lot & { well: boolean })[] = [];
  const house = (o: Lot | null, look: number) => {
    if (!o || !free(o)) return false;
    // people settle near the others, but never quite in order; and now and then somebody likes it lonely
    const at = Math.hypot(o.l, o.f);
    houses.push({ ...o, look, cost: (o.cost + at * 0.45) * (0.8 + r() * 0.42) * (at > 45 && r() < 0.05 ? 0.35 : 1) }); taken.push(o);
    return true;
  };
  const pick = () => { const q = r(); return q < 0.5 ? 0 : q < 0.72 ? 1 : 2; };
  for (const line of streets) for (const side of [-1, 1]) {
    const L = length(line);
    for (let s = 1.5 + r() * 2; s < L;) {
      const look = pick(), gable = r() < 0.24, [a, b] = LOOKS[look], w = gable ? b : a, d = gable ? a : b;
      const o = beside(line, s + w / 2, side, w, d, 0.25 + r() * r() * 2.4);
      if (o) o.face += (r() - 0.5) * 0.16;
      // in the middle they stand wall to wall, further out there is room
      if (house(o, look)) { if (gable) { const h = houses[houses.length - 1]; h.face += r() < 0.5 ? Math.PI / 2 : -Math.PI / 2; h.w = a; h.d = b; } const out = Math.hypot(o!.l, o!.f) / EDGE; s += w + 0.1 + r() * r() * (1 + out * 5); } else s += 1.3;
    }
  }
  // behind them: gardens, pens, sheds and a second row where there is room
  for (const h of [...houses]) {
    const back = 5.6 + r() * 2.5, s = Math.sin(h.face), c = Math.cos(h.face), o: Lot = { ...h, l: h.l - s * back, f: h.f - c * back, w: 4.7, d: 4.5 };
    if (r() < 0.55) { if (free(o)) { taken.push(o); yards.push({ ...o, cost: h.cost + 8, well: false }); } } else { const look = pick(); house({ ...o, w: LOOKS[look][0], d: LOOKS[look][1], face: h.face + (r() - 0.5) * 0.7 + (r() < 0.35 ? Math.PI / 2 : 0), cost: h.cost + 14 }, look); }
  }
  // a great city fills up every corner that is left
  for (let k = 0; k < 6000 && houses.length < MOST; k++) {
    const h = houses[Math.floor(r() * houses.length)], a = r() * 6.28, d = 4.6 + r() * 4;
    house({ ...h, l: h.l + Math.sin(a) * d, f: h.f + Math.cos(a) * d, w: LOOKS[2][0], d: LOOKS[2][1], face: h.face + (r() - 0.5) * 0.5 + (r() < 0.3 ? Math.PI / 2 : 0), cost: h.cost + 45 }, 2);
  }
  // wells where people meet
  for (const k of [square[1 + Math.floor(r() * 2)], ...nodes.map((_, i) => i).filter((i) => i >= 12 && nodes[i].next.length > 2 && r() < 0.3)]) {
    const p = nodes[k], a = r() * 6.28;
    for (let i = 0; i < 8; i++) { const e = a + i * 0.8, o: Lot = { l: p.l + Math.sin(e) * (p.half + 1.8), f: p.f + Math.cos(e) * (p.half + 1.8), face: e + Math.PI, w: 2.8, d: 2.8, node: k, cost: p.cost }; if (Math.hypot(o.l, o.f) > 10 && !ways.some((w) => off(o, w.l, w.f) < w.half * 0.6) && !taken.some((q) => clash(o, q))) { taken.push(o); yards.push({ ...o, well: true }); break; } }
  }
  houses.sort((a, b) => a.cost - b.cost); yards.sort((a, b) => a.cost - b.cost);
  return { nodes, works, houses, yards };
}
