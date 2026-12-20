// Town walls for the battlefield renderer: one stretch of wall, the gatehouse, its doors, and the heap left by a breach.
// Models face outwards along +z; the team's colour is on the roofs and banners.
import { L } from '../../looks/realistic/menTextures';
import { PartBuilder, PartOpts, Rig, V3 } from '../../looks/realistic/menBuilder';
import { rng } from '../../core/terrain';
import { WALL_PARTS } from '../../core/walls';
import { WALL_R } from './battle';

/** Length of one piece along the wall. */
export const PIECE = 2 * WALL_R * Math.tan(Math.PI / WALL_PARTS);
const STONE = 0xa39a88, DARK = 0x857c6c, OAK = 0x5b4128;
const stone = (c: number, pos: V3, rot?: V3): PartOpts => ({ c, m: L.Ashlar, uv: 2.2, pos, rot });

function merlons(b: PartBuilder, x0: number, x1: number, y: number, z: number, step = 1.5) {
  for (let x = x0 + step / 2; x < x1; x += step) b.box(step * 0.58, 0.95, 0.5, stone(STONE, [x, y + 0.47, z]));
}
/** Curtain wall from x0 to x1: battered foot, wall walk with a parapet outside and a rail inside (left open where the stairs come up, around `gap`). */
function curtain(b: PartBuilder, x0: number, x1: number, h: number, gap = Infinity) {
  const w = x1 - x0, x = (x0 + x1) / 2;
  b.box(w, h, 2.1, stone(STONE, [x, h / 2, 0]));
  b.box(w, 1.3, 2.9, stone(DARK, [x, 0.5, 0]));
  b.box(w, 0.28, 2.6, stone(DARK, [x, h, 0]));
  b.box(w, 0.55, 0.45, stone(STONE, [x, h + 0.35, 1.0]));
  merlons(b, x0, x1, h + 0.6, 1.0);
  for (const [p, q] of gap < x1 ? [[x0, gap - 1], [gap + 1, x1]] : [[x0, x1]]) b.box(q - p, 0.1, 0.1, { c: OAK, m: L.Wood, pos: [(p + q) / 2, h + 1.05, -1.2] });
  for (let k = x0 + 1; k < x1; k += 2.4) if (Math.abs(k - gap) > 0.9) b.box(0.12, 1, 0.12, { c: OAK, m: L.Wood, pos: [k, h + 0.6, -1.2] });
}
function turret(b: PartBuilder, x: number, z: number, r: number, h: number, roof: number) {
  b.cyl(r, r * 1.14, h, 14, stone(STONE, [x, h / 2, z]));
  b.cyl(r * 1.16, r * 1.04, 0.7, 14, stone(DARK, [x, h, z]));
  for (let k = 0; k < 8; k++) { const a = (k / 8) * Math.PI * 2; b.box(0.75, 0.9, 0.4, stone(STONE, [x + Math.sin(a) * r * 1.06, h + 0.75, z + Math.cos(a) * r * 1.06], [0, a, 0])); }
  if (roof) b.cone(r * 1.1, roof, 14, { c: 0x6b5a4a, m: L.Shingle, team: 0.8, uv: 1.2, pos: [x, h + 0.9 + roof / 2, z] });
  for (const a of [-0.6, 0.6]) b.box(0.14, 1, 0.12, { c: 0x15110d, m: L.Flat, pos: [x + Math.sin(a) * r * 1.04, h * 0.62, z + Math.cos(a) * r * 1.04], rot: [0, a, 0] });
}

export function wallGeo() {
  const b = new PartBuilder(Rig.Static), H = PIECE / 2;
  curtain(b, -H - 0.1, H + 0.1, 6, 3);
  // stairs up the inside
  const n = 18;
  for (let k = 0; k < n; k++) { const y = ((k + 1) / n) * 6.1; b.box(7.4 / n + 0.03, y, 1.5, stone(k % 2 ? STONE : DARK, [-4.4 + ((k + 0.5) / n) * 7.4, y / 2, -2.2])); }
  b.box(1.6, 6.1, 1.5, stone(STONE, [3.7, 3.05, -2.2]));
  for (const x of [-7.5, 7]) { b.box(1.1, 0.9, 0.9, { c: OAK, m: L.Planks, uv: 1, pos: [x, 0.45, -2] }); b.cyl(0.35, 0.33, 0.9, 9, { c: OAK, m: L.Planks, uv: 0.8, pos: [x + 1.1, 0.45, -1.9] }); }
  for (let k = 0; k < 5; k++) b.box(0.35, 0.3, 0.35, stone(DARK, [-5 + k * 0.4 + (k > 2 ? 5 : 0), 6.28, 0.5])); // stones to throw
  // a solid half-round turret where this piece meets the next
  turret(b, -H, 0.2, 1.9, 7.6, 0);
  b.box(1.1, 2.2, 0.05, { c: 0xffffff, m: L.Cloth, team: 1, uv: 0.6, pos: [0, 3.9, 1.1] });
  return b.build();
}

export function gateGeo() {
  const b = new PartBuilder(Rig.Static), H = PIECE / 2, W = 4.3;
  turret(b, -H, 0.2, 1.9, 7.6, 0);
  curtain(b, -H - 0.1, -W, 6); curtain(b, W, H + 0.1, 6);
  for (const s of [-1, 1]) turret(b, s * (W + 1.7), 0.9, 2.3, 10, 3.6);
  // the passage: flat arch, chamber above it, banner between the towers
  b.box(W * 2 + 0.4, 3.6, 3.4, stone(STONE, [0, 7, 0.3]));
  b.box(W * 2 + 0.6, 0.35, 3.8, stone(DARK, [0, 5.25, 0.3]));
  for (const s of [-1, 1]) b.box(1.7, 1.1, 3.2, stone(STONE, [s * (W - 0.6), 4.9, 0.3], [0, 0, s * 0.65]));
  merlons(b, -W, W, 8.8, 1.8, 1.4); merlons(b, -W, W, 8.8, -1.2, 1.4);
  b.box(2.6, 3, 0.06, { c: 0xffffff, m: L.Cloth, team: 1, uv: 0.6, pos: [0, 7, 2.08] });
  b.box(0.5, 2.2, 0.07, { c: 0xc9a24a, m: L.Cloth, pos: [0, 7, 2.1] });
  return b.build();
}

/** The two doors: shut, or folded back against the passage. */
export function doorGeo(open: boolean) {
  const b = new PartBuilder(Rig.Static), w = 4.2, h = 5;
  for (const s of [-1, 1]) {
    const P = (x: number, y: number, z: number): V3 => (open ? [s * (4.1 - z), y, -0.9 - x] : [s * (w / 2 + 0.02 - x) , y, z + 0.4]);
    const r: V3 = open ? [0, Math.PI / 2, 0] : [0, 0, 0];
    b.box(w, h, 0.26, { c: OAK, m: L.Planks, uv: 1.3, pos: P(0, h / 2, 0), rot: r });
    for (const y of [0.7, 2.5, 4.3]) b.box(w, 0.28, 0.34, { c: 0x2c2a28, m: L.Steel, uv: 0.8, pos: P(0, y, 0), rot: r });
  }
  return b.build();
}

/** Tumbled stones where a piece of wall (or a gate) used to be, with its broken ends still standing. */
export function rubbleGeo() {
  const b = new PartBuilder(Rig.Static), r = rng(77), H = PIECE / 2;
  for (const s of [-1, 1]) {
    b.box(1.6, 4.4, 2.1, stone(STONE, [s * (H - 0.6), 2.2, 0], [0, 0, s * 0.05]));
    b.box(1.3, 2.2, 2.1, stone(STONE, [s * (H - 1.9), 1.1, 0], [0, 0, s * 0.12]));
  }
  turret(b, -H, 0.2, 1.9, 5.4, 0);
  for (let k = 0; k < 90; k++) {
    const x = (r() * 2 - 1) * (H - 1), z = (r() + r() - 1) * 5, s = 0.35 + r() * 0.75, pile = Math.max(0, 0.7 - Math.abs(z) * 0.2) * (0.4 + Math.abs(x) / H);
    b.box(s * 1.3, s * 0.8, s, stone(k % 3 ? STONE : DARK, [x, pile * r() + 0.15, z], [r() * 0.9, r() * 6, r() * 0.9]));
  }
  return b.build();
}

/** One cottage: plaster and timber under thatch, door to +z. */
export function cottageGeo() {
  const b = new PartBuilder(Rig.Static), beam = (pos: V3): PartOpts => ({ c: 0x4a3524, m: L.Wood, pos });
  b.box(4.2, 0.4, 3.2, { c: DARK, m: L.Rubble, uv: 1.6, pos: [0, 0.15, 0] });
  b.box(3.8, 2.1, 2.8, { c: 0xcdbd9c, m: L.Plaster, uv: 2.5, pos: [0, 1.35, 0] });
  b.gable(3.8, 1.6, 2.8, { c: 0xcdbd9c, m: L.Plaster, uv: 2.5, pos: [0, 2.4, 0] });
  for (const x of [-1.92, 0.5, 1.92]) for (const z of [-1.42, 1.42]) b.box(0.16, 2.1, 0.12, beam([x, 1.35, z]));
  for (const z of [-1.42, 1.42]) { b.box(4, 0.14, 0.12, beam([0, 2.36, z])); b.box(4, 0.1, 0.1, beam([0, 1.4, z])); }
  const a = Math.atan2(1.6, 1.4), len = Math.hypot(1.6, 1.4) + 0.55;
  for (const s of [-1, 1]) b.box(4.5, 0.32, len, { c: 0xa08a58, m: L.Thatch, uv: 1.6, pos: [0, 3.15, s * 0.92], rot: [s * a, 0, 0] });
  b.box(4.5, 0.2, 0.4, { c: 0x8a744a, m: L.Thatch, uv: 1.6, pos: [0, 4.05, 0] });
  b.box(0.85, 1.6, 0.1, { c: OAK, m: L.Planks, uv: 1, pos: [-0.7, 1.15, 1.46] });
  b.box(0.55, 0.5, 0.08, { c: 0x1c1510, m: L.Flat, pos: [1.2, 1.65, 1.44] });
  b.box(0.7, 1.6, 0.7, { c: DARK, m: L.Rubble, uv: 1.4, pos: [1.2, 3.9, -0.6] });
  return b.build();
}
