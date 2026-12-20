// What a growing town is made of besides the main game's buildings: bigger houses, market, church, and the timber frames
// and scaffolding that stand wherever something is going up. Doors face +z.
import { L } from '../../looks/realistic/menTextures';
import { PartBuilder, PartOpts, Rig, V3 } from '../../looks/realistic/menBuilder';

const STONE = 0xa39a88, DARK = 0x857c6c, OAK = 0x5b4128, BEAM = 0x4a3524, LIME = 0xcdbd9c, FRESH = 0xa98a5c;
const beam = (pos: V3, rot?: V3, c = BEAM): PartOpts => ({ c, m: L.Wood, pos, rot });

/** Two storeys of timber and plaster over a stone ground floor, shingled. */
export function townhouseGeo() {
  const b = new PartBuilder(Rig.Static), W = 4.4, D = 3.5;
  b.box(W, 2.2, D, { c: STONE, m: L.Ashlar, uv: 1.8, pos: [0, 1.1, 0] });
  b.box(W + 0.5, 2.1, D + 0.5, { c: LIME, m: L.Plaster, uv: 2.5, pos: [0, 3.3, 0] });
  b.gable(W + 0.5, 2.3, D + 0.5, { c: LIME, m: L.Plaster, uv: 2.5, pos: [0, 4.35, 0] });
  for (const z of [-1, 1]) {
    const q = z * (D / 2 + 0.27);
    for (const y of [2.3, 3.3, 4.3]) b.box(W + 0.6, 0.16, 0.12, beam([0, y, q]));
    for (const x of [-2.4, -0.8, 0.8, 2.4]) b.box(0.17, 2, 0.12, beam([x, 3.3, q]));
    for (const x of [-1.6, 1.6]) b.box(0.6, 0.7, 0.1, { c: 0x1c1510, m: L.Flat, pos: [x, 3.75, q] });
  }
  for (const x of [-1, 1]) for (const z of [-1.9, 0, 1.9]) b.box(0.12, 2, 0.17, beam([x * (W / 2 + 0.27), 3.3, z]));
  const a = Math.atan2(2.3, D / 2 + 0.25), len = Math.hypot(2.3, D / 2 + 0.25) + 0.5;
  for (const s of [-1, 1]) b.box(W + 1, 0.2, len, { c: 0x7a4b38, m: L.Shingle, uv: 1.3, pos: [0, 5.5, s * 1.12], rot: [s * a, 0, 0] });
  b.box(0.95, 1.7, 0.1, { c: OAK, m: L.Planks, uv: 1, pos: [-1, 0.9, D / 2 + 0.03] });
  b.box(0.7, 0.55, 0.08, { c: 0x1c1510, m: L.Flat, pos: [1, 1.35, D / 2 + 0.02] });
  b.box(0.8, 2.4, 0.8, { c: DARK, m: L.Rubble, uv: 1.4, pos: [1.5, 6.2, -0.8] });
  return b.build();
}

/** A long low house, people at one end and animals at the other: stone footing, hipped thatch, cart door. */
export function longhouseGeo() {
  const b = new PartBuilder(Rig.Static), W = 5.6, D = 2.9, a = Math.atan2(1.7, 1.45), len = Math.hypot(1.7, 1.45) + 0.6;
  b.box(W + 0.3, 0.9, D + 0.25, { c: DARK, m: L.Rubble, uv: 1.6, pos: [0, 0.4, 0] });
  b.box(W, 1.9, D, { c: 0xbfae8c, m: L.Plaster, uv: 2.5, pos: [0, 1.3, 0] });
  b.gable(W, 1.7, D, { c: 0x8a6a48, m: L.Planks, uv: 1.4, pos: [0, 2.25, 0] });
  for (const x of [-2.82, -1, 0.9, 2.82]) for (const z of [-1, 1]) b.box(0.16, 1.5, 0.12, beam([x, 1.55, z * (D / 2 + 0.02)]));
  for (const s of [-1, 1]) b.box(W + 0.8, 0.36, len, { c: 0x94804f, m: L.Thatch, uv: 1.6, pos: [0, 3.02, s * 0.95], rot: [s * a, 0, 0] });
  b.box(W + 0.8, 0.22, 0.45, { c: 0x7e6a42, m: L.Thatch, uv: 1.6, pos: [0, 3.98, 0] });
  b.box(1.5, 1.75, 0.1, { c: OAK, m: L.Planks, uv: 1, pos: [1.85, 0.95, D / 2 + 0.08] });
  b.box(0.8, 1.55, 0.1, { c: OAK, m: L.Planks, uv: 1, pos: [-0.5, 0.95, D / 2 + 0.08] });
  b.box(0.5, 0.45, 0.08, { c: 0x1c1510, m: L.Flat, pos: [-1.9, 1.6, D / 2 + 0.05] });
  b.box(0.65, 1.4, 0.65, { c: DARK, m: L.Rubble, uv: 1.4, pos: [1.2, 3.8, -0.6] });
  return b.build();
}

/** A small house of boards with a lean-to at its side. */
export function hutGeo() {
  const b = new PartBuilder(Rig.Static), a = Math.atan2(1.35, 1.25), len = Math.hypot(1.35, 1.25) + 0.45;
  b.box(2.9, 0.35, 2.7, { c: DARK, m: L.Rubble, uv: 1.6, pos: [0.35, 0.12, 0] });
  b.box(2.6, 2, 2.4, { c: 0x84684a, m: L.Planks, uv: 1.4, pos: [0.4, 1.25, 0] });
  b.gable(2.6, 1.35, 2.4, { c: 0x84684a, m: L.Planks, uv: 1.4, pos: [0.4, 2.25, 0] });
  for (const s of [-1, 1]) b.box(3.2, 0.16, len, { c: 0x6e5a48, m: L.Shingle, uv: 1.3, pos: [0.4, 2.95, s * 0.78], rot: [s * a, 0, 0] });
  // the lean-to, open in front, with the firewood in it
  b.box(1.35, 0.13, 2.5, { c: 0x8c7648, m: L.Thatch, uv: 1.4, pos: [-1.45, 1.95, 0], rot: [0, 0, 0.3] });
  for (const z of [-1.05, 1.05]) b.box(0.13, 1.7, 0.13, beam([-1.95, 0.85, z]));
  for (let y = 0; y < 4; y++) for (let k = 0; k < 4; k++) b.cyl(0.1, 0.1, 0.9, 6, beam([-1.1 - k * 0.2, 0.12 + y * 0.19, -0.5], [Math.PI / 2, 0, 0], (y + k) % 3 ? 0x7a5a38 : 0x9a7a50));
  b.box(0.8, 1.55, 0.1, { c: OAK, m: L.Planks, uv: 1, pos: [0.1, 1.05, 1.24] });
  b.box(0.45, 0.45, 0.08, { c: 0x1c1510, m: L.Flat, pos: [1.15, 1.5, 1.22] });
  b.box(0.6, 1.5, 0.6, { c: DARK, m: L.Rubble, uv: 1.4, pos: [1.2, 3.1, -0.6] });
  return b.build();
}

/** A merchant's house with its gable to the street: each floor leans out over the one below, tiled roof. */
export function gabledGeo() {
  const b = new PartBuilder(Rig.Static), W = 3.7, D = 3.5, Q = Math.PI / 2, a = Math.atan2(2.6, W / 2 + 0.3), len = Math.hypot(2.6, W / 2 + 0.3) + 0.45, wall = 0xd6c8a4;
  b.box(W - 0.3, 2.1, D, { c: STONE, m: L.Ashlar, uv: 1.8, pos: [0, 1.05, 0] });
  b.box(W, 1.9, D + 0.4, { c: wall, m: L.Plaster, uv: 2.5, pos: [0, 3.05, 0.1] });
  b.gable(D + 0.7, 2.6, W + 0.1, { c: wall, m: L.Plaster, uv: 2.5, pos: [0, 4, 0.2], rot: [0, Q, 0] });
  const z = D / 2 + 0.34;
  for (const y of [2.15, 4]) b.box(W + 0.2, 0.18, 0.14, beam([0, y, z]));
  for (const x of [-1.75, -0.6, 0.6, 1.75]) b.box(0.16, 1.8, 0.12, beam([x, 3.05, z]));
  for (const s of [-1, 1]) { b.box(0.13, 1.5, 0.1, beam([s * 1.18, 3.05, z], [0, 0, s * 0.6])); b.box(0.16, len, 0.12, beam([s * 1.0, 5.25, D / 2 + 0.58], [0, 0, s * (Q - a)])); }
  b.box(0.15, 2.3, 0.12, beam([0, 5.1, D / 2 + 0.56]));
  for (const x of [0, -1.18, 1.18]) b.box(0.55, 0.7, 0.1, { c: 0x1c1510, m: L.Flat, pos: [x, x ? 3.25 : 3.1, z + 0.02] });
  b.box(0.5, 0.6, 0.1, { c: 0x1c1510, m: L.Flat, pos: [0.42, 4.75, D / 2 + 0.56] });
  for (const s of [-1, 1]) b.box(len, 0.2, D + 1.3, { c: 0x8a4a34, m: L.Shingle, uv: 1.3, pos: [s * 1.06, 5.35, 0.2], rot: [0, 0, -s * a] });
  b.box(1, 1.7, 0.1, { c: OAK, m: L.Planks, uv: 1, pos: [-0.7, 0.9, D / 2 + 0.04] });
  b.box(1.1, 0.8, 0.1, { c: 0x1c1510, m: L.Flat, pos: [0.75, 1.3, D / 2 + 0.03] }); b.box(1.3, 0.1, 0.5, { c: OAK, m: L.Planks, uv: 1, pos: [0.75, 0.85, D / 2 + 0.25] });
  b.box(0.75, 2.6, 0.75, { c: DARK, m: L.Rubble, uv: 1.4, pos: [1.1, 5.7, -1] });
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

/** Stone church: nave along x with the tower and spire at -x. */
export function churchGeo() {
  const b = new PartBuilder(Rig.Static), wall = (pos: V3): PartOpts => ({ c: STONE, m: L.Ashlar, uv: 2.2, pos });
  b.box(8.6, 4.2, 4.6, wall([0.9, 2.1, 0]));
  b.gable(8.6, 2.9, 4.6, wall([0.9, 4.2, 0]));
  const a = Math.atan2(2.9, 2.3), len = Math.hypot(2.9, 2.3) + 0.5;
  for (const s of [-1, 1]) b.box(9, 0.22, len, { c: 0x6a5a52, m: L.Shingle, uv: 1.4, pos: [1, 5.7, s * 1.22], rot: [s * a, 0, 0] });
  for (const s of [-1, 1]) for (const x of [-1.6, 0.8, 3.2]) {
    b.box(0.6, 3.6, 0.7, wall([x + 1.2, 1.8, s * 2.6]));
    b.box(0.7, 1.9, 0.08, { c: 0x243040, m: L.Flat, pos: [x, 2.5, s * 2.32] });
  }
  b.box(3.2, 9.6, 3.2, wall([-4.2, 4.8, 0]));
  b.box(3.6, 0.4, 3.6, { c: DARK, m: L.Ashlar, uv: 2.2, pos: [-4.2, 9.6, 0] });
  b.cone(2.35, 5.4, 4, { c: 0x5d5048, m: L.Shingle, uv: 1.4, pos: [-4.2, 12.4, 0], rot: [0, Math.PI / 4, 0] });
  b.box(0.1, 1.3, 0.1, { c: 0xc9a24a, m: L.Flat, pos: [-4.2, 15.6, 0] });
  for (const s of [-1, 1]) b.box(0.9, 1.5, 0.08, { c: 0x15110d, m: L.Flat, pos: [-4.2, 8, s * 1.62] });
  b.box(0.1, 2.5, 1.5, { c: OAK, m: L.Planks, uv: 1, pos: [-5.84, 1.25, 0] });
  return b.build();
}

/** The bare timbers of a cottage, up before its walls are filled in. */
export function frameGeo() {
  const b = new PartBuilder(Rig.Static), O = (pos: V3, rot?: V3) => beam(pos, rot, FRESH);
  for (const x of [-1.9, 0, 1.9]) {
    for (const z of [-1.4, 1.4]) b.box(0.2, 2.4, 0.2, O([x, 1.2, z]));
    b.box(0.16, 0.16, 2.9, O([x, 2.4, 0]));
    for (const s of [-1, 1]) b.box(0.15, 0.15, 2.5, O([x, 3.2, s * 0.8], [s * 0.85, 0, 0]));
  }
  for (const z of [-1.4, 1.4]) { b.box(4, 0.17, 0.17, O([0, 2.4, z])); b.box(4, 0.14, 0.14, O([0, 0.3, z])); }
  b.box(4.2, 0.17, 0.17, O([0, 4.05, 0]));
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
