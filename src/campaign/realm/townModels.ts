// What a growing town is made of besides the main game's buildings: bigger houses, market, church, and the timber frames
// and scaffolding that stand wherever something is going up. Doors face +z.
import { L } from '../../looks/realistic/menTextures';
import { PartBuilder, PartOpts, Rig, V3 } from '../../looks/realistic/menBuilder';

const STONE = 0xa39a88, DARK = 0x857c6c, OAK = 0x5b4128, BEAM = 0x4a3524, LIME = 0xcdbd9c, FRESH = 0xa98a5c;
const beam = (pos: V3, rot?: V3, c = BEAM): PartOpts => ({ c, m: L.Wood, pos, rot });

interface HouseSpec {
  /** Along the ridge and across it, in metres. */
  len: number; span: number;
  /** Gable to the street (else the long side). */
  gable?: boolean;
  /** Height of the ground floor, how many floors on top, how far each leans out, and the height of the roof. */
  low: number; floors?: number; jetty?: number; rise: number;
  wall: number; boards?: boolean; stone?: boolean; roof: 'thatch' | 'tile' | 'shingle'; tint: number; chimney?: boolean; byre?: boolean; shop?: boolean;
}
/** A timber house on a stone footing. Front at +z. */
function houseGeo(o: HouseSpec) {
  const b = new PartBuilder(Rig.Static), g = !!o.gable, Q = Math.PI / 2, dark = 0x1c1510;
  // `a` along the ridge, `c` across; the front is +c, or +a for a gable house
  const at = (a: number, y: number, c: number): V3 => (g ? [c, y, a] : [a, y, c]);
  const box = (da: number, dy: number, dc: number, a: number, y: number, c: number, m: Partial<PartOpts> & { c: number }) => b.box(g ? dc : da, dy, g ? da : dc, { m: L.Wood, ...m, pos: at(a, y, c) } as PartOpts);
  const wood = { c: BEAM }, floors = o.floors ?? 0, jut = o.jetty ?? 0, fill = o.boards ? { m: L.Planks, uv: 1.4 } : { m: L.Plaster, uv: 2.5 };
  let L0 = o.len, S0 = o.span, y = 0.3, F = 0;
  box(L0 + 0.3, 0.55, S0 + 0.3, 0, 0.15, 0, { c: DARK, m: L.Rubble, uv: 1.6 });
  for (let k = 0; k <= floors; k++) {
    const h = k ? 2.35 : o.low - 0.3;
    if (k) { if (g) { L0 += jut; F += jut / 2; } S0 += g ? 0 : jut; }
    const c0 = !g && k ? (jut * k) / 2 : 0;
    box(L0, h, S0, F, y + h / 2, c0, k || !o.stone ? { c: o.wall, ...fill } : { c: STONE, m: L.Ashlar, uv: 1.9 });
    if (k || !o.stone) {
      const n = Math.max(2, Math.round(L0 / 2.4)), q = Math.max(1, Math.round(S0 / 2.4));
      for (let i = 0; i <= n; i++) for (const e of [-1, 1]) box(0.2, h, 0.14, F + (i / n - 0.5) * (L0 - 0.15), y + h / 2, c0 + e * (S0 / 2 + 0.01), wood);
      for (let i = 1; i < q; i++) for (const e of [-1, 1]) box(0.14, h, 0.2, F + e * (L0 / 2 + 0.01), y + h / 2, c0 + (i / q - 0.5) * S0, wood);
    }
    for (const e of [-1, 1]) { box(L0 + 0.1, 0.2, 0.16, F, y + h - 0.08, c0 + e * (S0 / 2 + 0.02), wood); box(0.16, 0.2, S0 + 0.1, F + e * (L0 / 2 + 0.02), y + h - 0.08, c0, wood); }
    // windows up there, shutters open; small ones below
    const front = g ? F + L0 / 2 + 0.05 : c0 + S0 / 2 + 0.05, width = g ? S0 : L0;
    for (let i = 0, n = Math.max(1, Math.round(width / (k ? 2 : 3.6))); i < n; i++) { const t = ((i + 0.5) / n - 0.5) * width * 0.92, w = k ? 0.75 : 0.6; if (!k && Math.abs(t - (o.shop ? -width * 0.27 : 0)) < 1) continue; if (g) box(0.1, k ? 0.95 : 0.6, w, front, y + h * 0.55, t, { c: dark, m: L.Flat }); else box(w, k ? 0.95 : 0.6, 0.1, t, y + h * 0.55, front, { c: dark, m: L.Flat }); }
    y += h;
  }
  const c0 = !g ? (jut * floors) / 2 : 0, A = Math.atan2(o.rise, S0 / 2), eave = o.roof === 'thatch' ? 0.75 : 0.5, thick = o.roof === 'thatch' ? 0.42 : 0.2, side = Math.hypot(o.rise, S0 / 2) + eave, over = L0 + (o.roof === 'thatch' ? 0.9 : 0.7);
  b.gable(L0, o.rise, S0, { c: o.wall, ...fill, pos: at(F, y, c0), rot: g ? [0, Q, 0] : [0, 0, 0] } as PartOpts);
  const skin = { c: o.tint, m: o.roof === 'thatch' ? L.Thatch : L.Shingle, uv: o.roof === 'thatch' ? 1.6 : 1.3 };
  // the slabs hang down past the wall tops
  const mid = side / 2 - 0.06, up = y + o.rise + thick * 0.35 - Math.sin(A) * mid, out = Math.cos(A) * mid;
  for (const e of [-1, 1]) b.box(g ? side : over, thick, g ? over : side, { ...skin, pos: at(F, up, c0 + e * out), rot: g ? [0, 0, -e * A] : [e * A, 0, 0] });
  box(over, o.roof === 'thatch' ? 0.3 : 0.16, o.roof === 'thatch' ? 0.75 : 0.34, F, y + o.rise + thick * 0.75, c0, { ...skin, c: o.roof === 'thatch' ? 0x7a6e58 : o.tint });
  if (g && floors) for (const e of [-1, 0, 1]) box(0.12, e ? o.rise * 0.6 : o.rise * 0.92, 0.18, F + L0 / 2 + 0.03, y + (e ? o.rise * 0.28 : o.rise * 0.45), e * S0 * 0.2, wood);
  // doors: people in the middle, animals and carts at the far end; a shop has its counter open to the street
  const f0 = (g ? o.len : o.span) / 2 + 0.06, door = (t: number, w: number, h: number) => (g ? box(0.12, h, w, f0, 0.3 + h / 2, t, { c: OAK, m: L.Planks, uv: 1 }) : box(w, h, 0.12, t, 0.3 + h / 2, f0, { c: OAK, m: L.Planks, uv: 1 }));
  const wide = g ? o.span : o.len;
  door(o.shop ? -wide * 0.27 : 0, 1.05, 1.95);
  if (o.byre) door(wide * 0.3, 2, 2);
  if (o.shop) { const t = wide * 0.17; if (g) { box(0.1, 1.1, 1.9, f0, 1.75, t, { c: dark, m: L.Flat }); box(0.75, 0.1, 2.1, f0 + 0.35, 1.15, t, { c: OAK, m: L.Planks, uv: 1 }); } else { box(1.9, 1.1, 0.1, t, 1.75, f0, { c: dark, m: L.Flat }); box(2.1, 0.1, 0.75, t, 1.15, f0 + 0.35, { c: OAK, m: L.Planks, uv: 1 }); } }
  if (o.chimney) box(0.95, o.rise * 0.6 + 1.5, 0.95, -o.len * 0.22, y + o.rise * 0.75 + 0.3, c0 + S0 * 0.2, { c: DARK, m: L.Rubble, uv: 1.4 });
  return b.build();
}
/** Houses as people first build them, by look: cottage, longhouse with the animals under the same roof, small boarded cottage, narrow town house. */
export const cottageGeo = () => houseGeo({ len: 9, span: 5, low: 2.35, rise: 3, wall: 0xcdbd9c, roof: 'thatch', tint: 0x9b8c6c });
export const longhouseGeo = () => houseGeo({ len: 13.5, span: 5.6, low: 2.3, rise: 3.3, wall: 0xbca985, roof: 'thatch', tint: 0x8a7d62, byre: true });
export const hutGeo = () => houseGeo({ len: 6.4, span: 4.8, low: 2.2, rise: 2.7, wall: 0x84684a, boards: true, roof: 'shingle', tint: 0x6e5a48 });
export const narrowGeo = () => houseGeo({ len: 10, span: 5.4, gable: true, low: 2.6, rise: 3.2, wall: 0xc6b48f, roof: 'thatch', tint: 0x938466, shop: true });
/** What the better-off put in their place. */
export const townhouseGeo = () => houseGeo({ len: 9, span: 5, low: 2.7, floors: 1, jetty: 0.5, rise: 3, stone: true, wall: 0xd2c3a0, roof: 'tile', tint: 0x774a3a, chimney: true });
export const gabledGeo = () => houseGeo({ len: 10, span: 5.4, gable: true, low: 2.8, floors: 1, jetty: 0.6, rise: 3.6, stone: true, wall: 0xd6c8a4, roof: 'tile', tint: 0x7e4c3c, chimney: true, shop: true });
export const merchantGeo = () => houseGeo({ len: 10, span: 5.4, gable: true, low: 2.9, floors: 2, jetty: 0.55, rise: 3.8, wall: 0xc9a97a, roof: 'tile', tint: 0x6f4436, chimney: true, shop: true });

/** A great barn of boards under thatch, with a rick beside it. */
export function barnGeo() {
  const b = new PartBuilder(Rig.Static), W = 15, D = 7.4, h = 3.4, R = 4.2, a = Math.atan2(R, D / 2), len = Math.hypot(R, D / 2) + 0.9;
  b.box(W + 0.3, 0.7, D + 0.3, { c: DARK, m: L.Rubble, uv: 1.7, pos: [0, 0.2, 0] });
  b.box(W, h, D, { c: 0x6f5840, m: L.Planks, uv: 1.8, pos: [0, h / 2, 0] }); b.gable(W, R, D, { c: 0x6f5840, m: L.Planks, uv: 1.8, pos: [0, h, 0] });
  for (let x = -W / 2; x <= W / 2 + 0.1; x += W / 5) for (const z of [-1, 1]) b.box(0.26, h, 0.2, beam([x, h / 2, z * (D / 2 + 0.03)]));
  for (const s of [-1, 1]) b.box(W + 1.2, 0.45, len, { c: 0x8f8166, m: L.Thatch, uv: 1.7, pos: [0, h + R + 0.1 - Math.sin(a) * (len / 2 - 0.05), s * Math.cos(a) * (len / 2 - 0.05)], rot: [s * a, 0, 0] });
  b.box(W + 1.2, 0.35, 0.9, { c: 0x766a54, m: L.Thatch, uv: 1.6, pos: [0, h + R + 0.35, 0] });
  for (const s of [-1, 1]) b.box(1.7, 3.1, 0.14, { c: OAK, m: L.Planks, uv: 1.2, pos: [s * 0.88, 1.6, D / 2 + 0.1] });
  b.cyl(1.5, 1.9, 2.2, 12, { c: 0xb99c56, m: L.Thatch, uv: 1, pos: [9.2, 1.1, 1.2] }); b.cone(1.9, 1.8, 12, { c: 0xa88c4a, m: L.Thatch, uv: 1, pos: [9.2, 3.1, 1.2] });
  return b.build();
}

/** An open square: a covered hall on posts, stalls with striped awnings, barrels and sacks. */
export function marketGeo() {
  const b = new PartBuilder(Rig.Static);
  b.box(9.4, 0.12, 9.4, { c: DARK, m: L.Rubble, uv: 2, pos: [0, 0.06, 0] });
  for (const x of [-2, 0, 2]) for (const z of [-1.3, 1.3]) b.box(0.24, 2.6, 0.24, beam([x, 1.3, z - 1.2]));
  const a = Math.atan2(1.5, 1.8);
  b.gable(4.6, 1.4, 3, { c: 0x8a6a48, m: L.Planks, uv: 1.5, pos: [0, 2.6, -1.2] });
  for (const s of [-1, 1]) b.box(5.2, 0.18, 2.7, { c: 0x7a4b38, m: L.Shingle, uv: 1.3, pos: [0, 3.35, -1.2 + s * 0.95], rot: [s * a, 0, 0] });
  const cloth = [0xb8473a, 0xd8c48c, 0x4f7a58, 0xc08a3a, 0x55708f];
  [[-3.2, 2.4, 0.3], [0, 3.1, 0], [3.2, 2.4, -0.3], [-3.6, -2.6, 1.5], [3.6, -2.6, -1.5]].forEach(([x, z, r], i) => {
    const co = Math.cos(r), si = Math.sin(r), at = (u: number, y: number, v: number): V3 => [x + u * co + v * si, y, z - u * si + v * co];
    b.box(2, 0.12, 0.9, { c: OAK, m: L.Planks, uv: 1, pos: at(0, 0.95, 0), rot: [0, r, 0] });
    for (const u of [-0.95, 0.95]) for (const v of [-0.6, 0.6]) b.box(0.1, v > 0 ? 1.9 : 2.3, 0.1, beam(at(u, v > 0 ? 0.95 : 1.15, v)));
    for (let k = 0; k < 4; k++) b.box(0.55, 0.06, 1.7, { c: k % 2 ? 0xe2d6b8 : cloth[i], m: L.Cloth, uv: 0.7, pos: at(-0.83 + k * 0.555, 2.1, 0), rot: [0.24, r, 0] });
    for (const u of [-0.6, 0, 0.6]) b.box(0.4, 0.22, 0.5, { c: [0x9c5a2c, 0x7f8a3a, 0xc9a24a][(i + Math.round(u + 1)) % 3], m: L.Flat, pos: at(u, 1.1, 0), rot: [0, r, 0] });
  });
  for (const [x, z] of [[-1.7, 0.9], [-1.1, 1.2], [4.1, 0.2]]) b.cyl(0.32, 0.3, 0.85, 9, { c: OAK, m: L.Planks, uv: 0.8, pos: [x, 0.5, z] });
  return b.build();
}

/** Low wall round a churchyard, and the graves. */
function churchyard(b: PartBuilder) {
  const W = 35, D = 20, R = (k: number) => { const v = Math.sin(k * 91.7) * 4375.5; return v - Math.floor(v); };
  for (const [x, z, w, d] of [[0, -D / 2, W, 0.5], [-W / 2, 0, 0.5, D], [W / 2, 0, 0.5, D], [-W / 4 - 1, D / 2, W / 2 - 2, 0.5], [W / 4 + 1, D / 2, W / 2 - 2, 0.5]]) b.box(w, 0.95, d, { c: DARK, m: L.Rubble, uv: 1.6, pos: [x, 0.45, z] });
  for (let k = 0; k < 24; k++) { const x = -15.5 + (k % 12) * 2.8 + R(k) * 0.8, z = k < 12 ? 8 + R(k + 40) * 0.9 : -8 - R(k + 40) * 0.8; if (Math.abs(x) < 1.6 && z > 0) continue; b.box(0.5, 0.65 + R(k + 9) * 0.3, 0.14, { c: STONE, m: L.Rubble, uv: 0.8, pos: [x, 0.35, z], rot: [(R(k + 3) - 0.5) * 0.3, (R(k + 5) - 0.5) * 0.5, (R(k + 7) - 0.5) * 0.25] }); }
}
function nave(b: PartBuilder, x: number, w: number, h: number, d: number, rise: number) {
  const a = Math.atan2(rise, d / 2), len = Math.hypot(rise, d / 2) + 0.5, st = (pos: V3): PartOpts => ({ c: STONE, m: L.Ashlar, uv: 2.2, pos });
  b.box(w, h, d, st([x, h / 2, 0])); b.gable(w, rise, d, st([x, h, 0]));
  for (const s of [-1, 1]) b.box(w + 0.5, 0.26, len, { c: 0x6a5a52, m: L.Shingle, uv: 1.6, pos: [x, h + rise + 0.1 - Math.sin(a) * (len / 2 - 0.05), s * Math.cos(a) * (len / 2 - 0.05)], rot: [s * a, 0, 0] });
  const n = Math.max(2, Math.round(w / 3.8));
  for (let i = 0; i < n; i++) for (const s of [-1, 1]) {
    const q = x + ((i + 0.5) / n - 0.5) * w;
    b.box(0.95, h * 0.52, 0.12, { c: 0x243040, m: L.Flat, pos: [q, h * 0.52, s * (d / 2 + 0.02)] });
    b.box(0.8, h * 0.82, 1, st([q + w / n / 2, h * 0.41, s * (d / 2 + 0.35)]));
  }
}
/** What a hamlet has: one small nave with a bell in the gable. */
export function chapelGeo() {
  const b = new PartBuilder(Rig.Static);
  churchyard(b); nave(b, 0, 12, 3.8, 6.4, 3.8);
  b.box(0.8, 3.2, 1.9, { c: STONE, m: L.Ashlar, uv: 2, pos: [-5.8, 8, 0] }); b.box(1.2, 0.3, 2.4, { c: DARK, m: L.Ashlar, uv: 2, pos: [-5.8, 9.7, 0] }); b.box(0.86, 1.2, 0.8, { c: 0x15110d, m: L.Flat, pos: [-5.8, 8.5, 0] });
  b.box(1.5, 2.4, 0.2, { c: OAK, m: L.Planks, uv: 1, pos: [-3.4, 1.2, 3.25] });
  return b.build();
}
/** The parish church of a town: tower and spire at -x, nave, lower chancel at +x. */
export function churchGeo() {
  const b = new PartBuilder(Rig.Static), st = (pos: V3): PartOpts => ({ c: STONE, m: L.Ashlar, uv: 2.4, pos });
  churchyard(b); nave(b, -0.2, 18, 7.4, 8.8, 5.6); nave(b, 12.4, 7.6, 5.2, 6.4, 4.2);
  b.box(6.6, 18.5, 6.6, st([-12.2, 9.25, 0]));
  for (const x of [-1, 1]) for (const z of [-1, 1]) { b.box(1.3, 16, 1.3, st([-12.2 + x * 3.3, 8, z * 3.3])); b.cone(0.75, 2.2, 4, { c: STONE, m: L.Ashlar, uv: 2, pos: [-12.2 + x * 3, 20, z * 3], rot: [0, Math.PI / 4, 0] }); }
  for (const y of [6.4, 12.4, 18.5]) b.box(7.2, 0.45, 7.2, { c: DARK, m: L.Ashlar, uv: 2.2, pos: [-12.2, y, 0] });
  b.cone(4.2, 11, 8, { c: 0x5d5048, m: L.Shingle, uv: 1.6, pos: [-12.2, 24.2, 0] }); b.box(0.14, 2, 0.14, { c: 0xc9a24a, m: L.Flat, pos: [-12.2, 30.6, 0] });
  for (const s of [-1, 1]) { b.box(1.5, 3, 0.12, { c: 0x15110d, m: L.Flat, pos: [-12.2, 15.6, s * 3.32] }); b.box(0.12, 3, 1.5, { c: 0x15110d, m: L.Flat, pos: [-12.2 + s * 3.32, 15.6, 0] }); }
  b.box(2.2, 3.4, 0.16, { c: OAK, m: L.Planks, uv: 1, pos: [-12.2, 1.7, 3.36] });
  return b.build();
}

/** The castle's own wall round its yard: 44 m each way, gate to the town at +z. */
export function baileyGeo() {
  const b = new PartBuilder(Rig.Static), H = 22, h = 7, st = (pos: V3, rot?: V3): PartOpts => ({ c: STONE, m: L.Ashlar, uv: 2.4, pos, rot });
  const run = (x0: number, z0: number, x1: number, z1: number) => {
    const w = Math.hypot(x1 - x0, z1 - z0), r: V3 = [0, Math.atan2(-(z1 - z0), x1 - x0), 0], x = (x0 + x1) / 2, z = (z0 + z1) / 2;
    b.box(w, h, 1.8, st([x, h / 2, z], r)); b.box(w, 1.2, 2.6, { c: DARK, m: L.Ashlar, uv: 2.4, pos: [x, 0.5, z], rot: r }); b.box(w, 0.25, 2.2, { c: DARK, m: L.Ashlar, uv: 2.4, pos: [x, h, z], rot: r });
    for (let k = 0.8, n = w; k < n; k += 1.6) b.box(0.95, 0.95, 0.5, st([x0 + ((x1 - x0) * k) / w, h + 0.5, z0 + ((z1 - z0) * k) / w], r));
  };
  run(-H, -H, H, -H); run(-H, -H, -H, H); run(H, -H, H, H); run(-H, H, -6, H); run(6, H, H, H);
  const tower = (x: number, z: number, r: number, y: number) => { b.cyl(r, r * 1.12, y, 14, st([x, y / 2, z])); b.cyl(r * 1.14, r * 1.02, 0.7, 14, { c: DARK, m: L.Ashlar, uv: 2.2, pos: [x, y, z] }); b.cone(r * 1.12, r * 1.5, 14, { c: 0x6b5a4a, m: L.Shingle, team: 0.8, uv: 1.2, pos: [x, y + 0.4 + r * 0.75, z] }); };
  for (const x of [-H, H]) for (const z of [-H, H]) tower(x, z, 3, 10.5);
  for (const s of [-1, 1]) tower(s * 6, H, 2.3, 10);
  // stable and hall against the wall
  for (const [x, z, w, d] of [[-H + 4, -2, 5.4, 15], [H - 4, 0, 5.4, 12]]) { b.box(w, 3, d, { c: 0xbca985, m: L.Plaster, uv: 2.5, pos: [x, 1.5, z] }); b.box(w + 0.8, 0.35, d + 0.8, { c: 0x86492f, m: L.Shingle, uv: 1.4, pos: [x, 3.9, z], rot: [0, 0, x < 0 ? -0.32 : 0.32] }); }
  return b.build();
}

/** Four metres of wattle fence along x. */
export function fenceGeo() {
  const b = new PartBuilder(Rig.Static), c = 0x7a6248;
  for (const y of [0.3, 0.62, 0.92]) b.box(4, 0.2, 0.06, { c, m: L.Planks, uv: 0.8, pos: [0, y, 0] });
  for (const x of [-1.95, 0]) b.box(0.11, 1.25, 0.11, beam([x, 0.6, 0]));
  return b.build();
}

/** The bare timbers of a cottage, up before its walls are filled in. */
export function frameGeo() {
  const b = new PartBuilder(Rig.Static), O = (pos: V3, rot?: V3) => beam(pos, rot, FRESH), A = Math.atan2(3, 2.5);
  for (const x of [-4.4, -2.2, 0, 2.2, 4.4]) {
    for (const z of [-2.4, 2.4]) b.box(0.22, 2.35, 0.22, O([x, 1.17, z]));
    b.box(0.18, 0.18, 5, O([x, 2.35, 0]));
    for (const s of [-1, 1]) b.box(0.16, 0.16, 3.95, O([x, 3.85, s * 1.25], [s * A, 0, 0]));
  }
  for (const z of [-2.4, 2.4]) { b.box(9, 0.2, 0.2, O([0, 2.35, z])); b.box(9, 0.16, 0.16, O([0, 0.3, z])); for (const x of [-3.3, 3.3]) b.box(0.14, 2.6, 0.14, O([x, 1.3, z], [0, 0, x > 0 ? 0.8 : -0.8])); }
  b.box(9.4, 0.18, 0.18, O([0, 5.35, 0]));
  return b.build();
}

/** An apple tree: short trunk, round crown. */
export function treeGeo() {
  const b = new PartBuilder(Rig.Static), G = [0x55702c, 0x64803a, 0x496426];
  b.cyl(0.13, 0.22, 1.9, 7, { c: 0x5a4632, m: L.Wood, pos: [0, 0.95, 0] });
  for (const s of [-1, 1]) b.box(0.12, 1.2, 0.12, beam([s * 0.35, 2.1, s * 0.15], [0, 0, -s * 0.8], 0x5a4632));
  ([[0, 3.5, 0, 1.35], [0.95, 2.9, 0.3, 1], [-0.85, 3, 0.45, 1.05], [0.1, 2.8, -0.95, 1], [-0.2, 2.7, 0.9, 0.85]] as const).forEach(([x, y, z, r], i) => b.ico(r, { c: G[i % 3], m: L.Thatch, uv: 0.9, pos: [x, y, z], rot: [i, i * 2, 0] }));
  for (let k = 0; k < 14; k++) { const a = k * 2.4, y = 2.5 + (k % 5) * 0.32; b.ico(0.1, { c: 0xb0382a, m: L.Flat, pos: [Math.sin(a) * 1.5, y, Math.cos(a) * 1.4] }); }
  return b.build();
}

/** Scaffolding round a box one metre each way (stretched to the site): poles, two lifts of planks, ladder and braces. */
export function scaffoldGeo() {
  const b = new PartBuilder(Rig.Static), O = (pos: V3, rot?: V3) => beam(pos, rot, FRESH), t = 0.022;
  for (const x of [-0.5, 0, 0.5]) for (const z of [-0.5, 0.5]) b.box(t, 1.06, t, O([x, 0.53, z]));
  for (const z of [-0.5, 0.5]) for (const y of [0.45, 0.9]) {
    b.box(1.08, t, t, O([0, y, z]));
    b.box(1.04, 0.014, 0.1, { c: FRESH, m: L.Planks, uv: 0.3, pos: [0, y + 0.015, z + Math.sign(z) * 0.03] });
  }
  for (const x of [-0.5, 0.5]) for (const y of [0.45, 0.9]) b.box(t, t, 1.08, O([x, y, 0]));
  for (const s of [-1, 1]) b.box(0.66, t * 0.8, t * 0.8, O([s * 0.25, 0.68, s * 0.51], [0, 0, 0.73 * s]));
  return b.build();
}

/** Practice yard: rails round trampled ground, a row of straw men, archery butts at the far end (+z), weapon racks. */
export function yardGeo() {
  const b = new PartBuilder(Rig.Static), straw = 0xc2a45c;
  for (const x of [-24, 24]) for (let z = -12; z <= 38; z += 5) {
    b.box(0.18, 1.2, 0.18, beam([x, 0.6, z]));
    if (z < 38) for (const y of [0.55, 1.05]) b.box(0.1, 0.12, 5, beam([x, y, z + 2.5]));
  }
  for (let x = -16; x <= 16; x += 4) {
    // straw man on a post, arms out, old helmet on top
    b.box(0.14, 1.9, 0.14, beam([x, 0.95, 9]));
    b.cyl(0.3, 0.24, 0.95, 8, { c: straw, m: L.Thatch, uv: 0.6, pos: [x, 1.25, 9] });
    b.box(1.5, 0.16, 0.16, { c: straw, m: L.Thatch, uv: 0.6, pos: [x, 1.5, 9] });
    b.sphere(0.2, 8, 6, { c: 0x8d8a84, m: L.Steel, uv: 0.5, pos: [x, 1.95, 9] });
  }
  for (const x of [-15, -5, 5, 15]) {
    const lean: V3 = [Math.PI / 2 - 0.2, 0, 0];
    b.cyl(1.25, 1.25, 0.45, 16, { c: straw, m: L.Thatch, uv: 0.8, pos: [x, 1.6, 35], rot: lean });
    [[0.95, 0xe8e0cc], [0.62, 0x35506e], [0.3, 0xa83a2c]].forEach(([r, col], i) => b.cyl(r, r, 0.04, 16, { c: col, m: L.Cloth, pos: [x, 1.6 - 0.02, 34.75 - i * 0.03], rot: lean }));
    for (const s of [-1, 1]) b.box(0.14, 2.9, 0.14, beam([x + s * 0.9, 1.3, 35.5], [0.25, 0, 0]));
  }
  for (const x of [-21.5, 21.5]) for (const z of [-8, 0]) {
    b.box(0.12, 0.12, 4, beam([x, 1.3, z])); for (const e of [-1.9, 1.9]) b.box(0.14, 1.4, 0.14, beam([x, 0.7, z + e]));
    for (let k = -1.6; k < 1.8; k += 0.4) b.box(0.06, 2.4, 0.06, beam([x, 1.2, z + k], [0, 0, x > 0 ? -0.18 : 0.18], FRESH));
  }
  return b.build();
}
