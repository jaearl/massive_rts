// What armies and crews leave standing about: ladders, rams and siege towers, tents and fires, building materials and cranes,
// carts, wells, gardens and the remains of burnt houses. Fronts face +z.
import { L } from '../../looks/realistic/menTextures';
import { PartBuilder, PartOpts, Rig, V3 } from '../../looks/realistic/menBuilder';
import { rng } from '../../core/terrain';

const OAK = 0x5b4128, BEAM = 0x4a3524, FRESH = 0xa98a5c, STONE = 0xa39a88, DARK = 0x857c6c, IRON = 0x3a3734, HIDE = 0x7a6248, CHAR = 0x1d1815;
const wood = (c: number, pos: V3, rot?: V3): PartOpts => ({ c, m: L.Wood, pos, rot });
const planks = (c: number, pos: V3, rot?: V3): PartOpts => ({ c, m: L.Planks, uv: 1.2, pos, rot });
const wheel = (b: PartBuilder, x: number, z: number, r: number) => {
  b.cyl(r, r, 0.16, 14, planks(OAK, [x, r, z], [0, 0, Math.PI / 2]));
  b.cyl(r * 1.04, r * 1.04, 0.06, 14, { c: IRON, m: L.Steel, uv: 0.6, pos: [x, r, z], rot: [0, 0, Math.PI / 2] });
  b.cyl(0.13, 0.13, 0.3, 8, wood(BEAM, [x, r, z], [0, 0, Math.PI / 2]));
};

/** Seven and a half metres tall, standing on its foot. */
export function ladderGeo() {
  const b = new PartBuilder(Rig.Static);
  for (const x of [-0.3, 0.3]) b.box(0.1, 7.5, 0.12, wood(FRESH, [x, 3.75, 0]));
  for (let y = 0.35; y < 7.4; y += 0.42) b.box(0.6, 0.06, 0.07, wood(FRESH, [0, y, 0]));
  for (const x of [-0.3, 0.3]) b.box(0.09, 0.4, 0.2, { c: IRON, m: L.Steel, uv: 0.4, pos: [x, 7.35, -0.08] });
  return b.build();
}
/** Two trestles to build ladders on. */
export function trestleGeo() {
  const b = new PartBuilder(Rig.Static);
  for (const z of [-2.2, 2.2]) {
    b.box(5, 0.16, 0.16, wood(BEAM, [0, 0.85, z]));
    for (const x of [-2.1, 2.1]) for (const s of [-1, 1]) b.box(0.12, 1, 0.12, wood(BEAM, [x, 0.42, z + s * 0.25], [s * 0.45, 0, 0]));
  }
  return b.build();
}
/** The wheeled shed over a ram: frame, then roof of planks and wet hides. */
export function ramGeo() {
  const b = new PartBuilder(Rig.Static);
  for (const x of [-1.15, 1.15]) {
    b.box(0.2, 0.22, 6.6, wood(OAK, [x, 0.75, 0]));
    for (const z of [-2.2, 2.2]) wheel(b, x * 1.15, z, 0.6);
    for (const z of [-3, -1, 1, 3]) b.box(0.16, 1.7, 0.16, wood(BEAM, [x, 1.6, z]));
    b.box(0.16, 0.16, 6.6, wood(BEAM, [x, 2.45, 0]));
  }
  for (const z of [-3, -1, 1, 3]) b.box(2.4, 0.16, 0.16, wood(BEAM, [0, 2.45, z]));
  b.box(0.18, 0.18, 6.8, wood(BEAM, [0, 3.55, 0]));
  const a = Math.atan2(1.15, 1.35);
  for (const s of [-1, 1]) {
    b.box(1.95, 0.12, 7, planks(OAK, [s * 0.75, 3, 0], [0, 0, -s * a]));
    for (let z = -2.8; z < 3; z += 1.4) b.box(1.7, 0.06, 1.25, { c: z % 2.8 ? HIDE : 0x8a7256, m: L.Cloth, uv: 0.9, pos: [s * 0.8, 3.09, z + 0.1], rot: [0.05, 0, -s * a] });
  }
  return b.build();
}
/** The log itself, hung on chains, iron on its nose. */
export function ramLogGeo() {
  const b = new PartBuilder(Rig.Static);
  b.cyl(0.27, 0.3, 6.4, 10, wood(0x6a4c30, [0, 1.35, 0.4], [Math.PI / 2, 0, 0]));
  b.cyl(0.2, 0.36, 0.7, 10, { c: IRON, m: L.Steel, uv: 0.5, pos: [0, 1.35, 3.8], rot: [Math.PI / 2, 0, 0] });
  for (const z of [-1, 1]) for (const x of [-0.25, 0.25]) b.box(0.05, 1.1, 0.05, { c: IRON, m: L.Steel, uv: 0.3, pos: [x, 1.9, z] });
  return b.build();
}
/** Siege tower: wheels and lower floors. It is drawn cut off at whatever height it has reached. */
export function siegeTowerGeo() {
  const b = new PartBuilder(Rig.Static), W = 3.8, D = 4;
  for (const x of [-1, 1]) for (const z of [-1.3, 1.3]) wheel(b, x * 2.05, z, 0.75);
  b.box(W + 0.4, 0.3, D + 0.4, wood(OAK, [0, 0.95, 0]));
  for (const x of [-1, 1]) for (const z of [-1, 1]) b.box(0.28, 10.4, 0.28, wood(BEAM, [x * (W / 2 - 0.1), 5.8, z * (D / 2 - 0.1)]));
  for (const y of [3.6, 6.2, 7.5]) b.box(W, 0.14, D, planks(FRESH, [0, y, 0]));
  for (let y = 1.3; y < 10.6; y += 0.62) {
    // planking on three sides, hung with hides; open at the back
    for (const x of [-1, 1]) b.box(0.1, 0.58, D, planks(y % 1.24 < 0.62 ? OAK : 0x654a30, [x * W / 2, y, 0]));
    if (y < 7.2 || y > 10) b.box(W, 0.58, 0.1, planks(y % 1.24 < 0.62 ? 0x654a30 : OAK, [0, y, D / 2]));
  }
  for (const [x, y] of [[-1, 3], [0.9, 4.6], [-0.7, 6]]) b.box(1.5, 1.9, 0.07, { c: HIDE, m: L.Cloth, uv: 0.9, pos: [x, y, D / 2 + 0.09], rot: [0, 0, x * 0.06] });
  for (const s of [-1, 1]) { b.box(0.07, 2, 1.7, { c: 0x8a7256, m: L.Cloth, uv: 0.9, pos: [s * (W / 2 + 0.09), 4, 0.4] }); b.box(0.12, 0.12, 5.2, wood(BEAM, [s * (W / 2 + 0.08), 5.6, 0], [0.9 * s, 0, 0])); }
  for (let y = 1.3; y < 7.4; y += 0.45) b.box(0.8, 0.07, 0.09, wood(FRESH, [0.9, y, -D / 2 + 0.1 + (y - 1.3) * 0.1]));
  for (let x = -1.5; x <= 1.5; x += 1) for (const z of [-1, 1]) if (z > 0) b.box(0.6, 0.7, 0.12, planks(OAK, [x, 11.1, z * D / 2]));
  b.box(0.08, 2.6, 0.08, wood(BEAM, [-1.7, 12.2, -1.8])); b.box(0.05, 1, 1.5, { c: 0xffffff, m: L.Cloth, team: 1, uv: 0.6, pos: [-1.7, 12.9, -1] });
  return b.build();
}
/** Its drawbridge, hinged at the origin and reaching out to +z. */
export function bridgeGeo() {
  const b = new PartBuilder(Rig.Static);
  b.box(3, 0.12, 3, planks(FRESH, [0, 0, 1.5]));
  for (const x of [-1.2, 1.2]) b.box(0.14, 0.14, 3, wood(BEAM, [x, 0.1, 1.5]));
  return b.build();
}

export function tentGeo() {
  const b = new PartBuilder(Rig.Static), a = Math.atan2(2.3, 1.7);
  for (const s of [-1, 1]) b.box(0.07, Math.hypot(2.3, 1.7), 4, { c: 0xd8ccae, m: L.Cloth, uv: 1.1, pos: [s * 0.85, 1.15, 0], rot: [0, 0, s * (Math.PI / 2 - a)] });
  b.box(0.06, 2.1, 1.1, { c: 0xc7b994, m: L.Cloth, uv: 1.1, pos: [0.5, 1, -1.95], rot: [0, 1.2, 0] });
  for (const z of [-2.05, 2.05]) b.box(0.1, 2.6, 0.1, wood(BEAM, [0, 1.3, z]));
  b.box(0.3, 0.06, 4.1, { c: 0xffffff, m: L.Cloth, team: 1, uv: 0.5, pos: [0, 2.33, 0] });
  b.cyl(0.28, 0.28, 0.7, 9, planks(OAK, [1.9, 0.35, 1.2])); b.box(0.7, 0.45, 0.5, planks(0x7a5a38, [1.95, 0.22, 0.3], [0, 0.3, 0]));
  b.box(0.8, 0.3, 1.9, { c: 0xb89a58, m: L.Thatch, uv: 0.8, pos: [0, 0.15, 0] });
  return b.build();
}
export function fireGeo() {
  const b = new PartBuilder(Rig.Static);
  for (let k = 0; k < 9; k++) { const a = (k / 9) * 6.28; b.box(0.34, 0.24, 0.26, { c: DARK, m: L.Rubble, uv: 0.6, pos: [Math.sin(a) * 0.8, 0.1, Math.cos(a) * 0.8], rot: [0, a, 0.2] }); }
  for (let k = 0; k < 4; k++) b.box(0.14, 0.14, 1.1, wood(CHAR, [0, 0.2, 0], [0.25, k * 0.8, 0]));
  for (const s of [-1, 1]) b.box(0.08, 1.5, 0.08, wood(BEAM, [s * 0.95, 0.7, 0], [0, 0, s * 0.1]));
  b.box(2, 0.07, 0.07, wood(BEAM, [0, 1.4, 0])); b.cyl(0.3, 0.22, 0.38, 10, { c: IRON, m: L.Steel, uv: 0.5, pos: [0, 0.95, 0] });
  for (const s of [-1, 1]) b.cyl(0.17, 0.17, 1.6, 8, wood(0x6a4c30, [0, 0.17, s * 1.9], [0, 0, Math.PI / 2]));
  return b.build();
}
/** Tree trunks, hewn and unhewn. */
export function timberGeo() {
  const b = new PartBuilder(Rig.Static);
  [[-0.5, 0.2], [0, 0.2], [0.5, 0.2], [-0.25, 0.58], [0.25, 0.58], [0, 0.95]].forEach(([x, y], i) => b.cyl(0.2, 0.22, 4.6 - (i % 3) * 0.4, 8, wood(0x6a4c30, [x, y, (i % 2) * 0.2], [Math.PI / 2, 0, 0])));
  for (let k = 0; k < 5; k++) b.box(0.28, 0.1, 3.6, planks(FRESH, [1.5 + (k % 2) * 0.32, 0.08 + (k >> 1) * 0.11, 0], [0, (k - 2) * 0.03, 0]));
  b.cyl(0.38, 0.45, 0.6, 9, wood(0x7a5a38, [2.5, 0.3, 1]));
  return b.build();
}
/** Materials beside a building site: planks, cut stone, a tub of mortar, sand. */
export function pileGeo() {
  const b = new PartBuilder(Rig.Static), r = rng(5);
  for (let k = 0; k < 8; k++) b.box(0.24, 0.09, 2.2, planks(FRESH, [-0.85 + (k % 4) * 0.27, 0.06 + (k >> 2) * 0.1, 0], [0, (r() - 0.5) * 0.12, 0]));
  for (let k = 0; k < 9; k++) b.box(0.5, 0.28, 0.34, { c: k % 2 ? STONE : DARK, m: L.Ashlar, uv: 1, pos: [0.65 + (k % 3) * 0.1 + (k % 2) * 0.5, 0.15 + Math.floor(k / 4) * 0.29, -0.7 + (k % 4 >> 1) * 0.4], rot: [0, (r() - 0.5) * 0.2, 0] });
  b.cyl(0.34, 0.3, 0.4, 10, planks(OAK, [0.6, 0.2, 0.75])); b.cyl(0.3, 0.3, 0.05, 10, { c: 0xcfc8ba, m: L.Plaster, pos: [0.6, 0.39, 0.75] });
  b.cone(0.6, 0.45, 9, { c: 0xb79c68, m: L.Flat, pos: [1.35, 0.2, 0.6] });
  return b.build();
}
/** Hoist with a treadwheel, about 9 m tall; the jib points to +z. */
export function craneGeo() {
  const b = new PartBuilder(Rig.Static);
  b.box(0.3, 8.4, 0.3, wood(OAK, [0, 4.2, 0]));
  for (const [x, z] of [[1, 0], [-1, 0], [0, -1]]) b.seg([x * 1.5, 0, z * 1.5], [0, 3.4, 0], 0.1, 0.1, 6, wood(BEAM, [0, 0, 0]));
  b.seg([0, 8.2, -1.2], [0, 9.2, 3.3], 0.13, 0.1, 6, wood(OAK, [0, 0, 0])); b.seg([0, 5.6, 0], [0, 8.8, 1.8], 0.08, 0.08, 6, wood(BEAM, [0, 0, 0]));
  b.box(0.04, 6, 0.04, { c: 0xb89a6a, m: L.Cloth, pos: [0, 6.2, 3.2] }); b.box(0.7, 0.45, 0.5, { c: STONE, m: L.Ashlar, uv: 1, pos: [0, 3, 3.2] });
  for (const x of [0.45, 1.15]) for (let k = 0; k < 10; k++) { const a = (k / 10) * 6.28; b.box(0.08, 0.75, 0.12, wood(BEAM, [x, 1.3 + Math.cos(a) * 1.1, -0.4 + Math.sin(a) * 1.1], [a + Math.PI / 2, 0, 0])); }
  for (let k = 0; k < 10; k++) { const a = (k / 10) * 6.28; b.box(0.8, 0.05, 0.3, planks(FRESH, [0.8, 1.3 + Math.cos(a) * 1.1, -0.4 + Math.sin(a) * 1.1], [a, 0, 0])); }
  return b.build();
}
/** What is left of a house, inside its broken walls: charred beams, stones, thatch. */
export function debrisGeo() {
  const b = new PartBuilder(Rig.Static), r = rng(31);
  for (let k = 0; k < 13; k++) b.box(0.18, 0.18, 1.6 + r() * 2, wood(k % 3 ? CHAR : BEAM, [(r() - 0.5) * 3.4, 0.25 + r() * 0.7, (r() - 0.5) * 2.4], [(r() - 0.5) * 1.1, r() * 6, 0]));
  for (let k = 0; k < 34; k++) { const s = 0.25 + r() * 0.45; b.box(s * 1.3, s, s, { c: k % 3 ? DARK : 0x4c443b, m: L.Rubble, uv: 1, pos: [(r() + r() - 1) * 2.6, r() * 0.35, (r() + r() - 1) * 2.2], rot: [r(), r() * 6, r()] }); }
  b.sphere(1.5, 9, 5, { c: 0x3a332c, m: L.Rubble, uv: 1.2, pos: [0, -0.1, 0], scl: [1.2, 0.35, 0.9] });
  return b.build();
}
export function cartGeo() {
  const b = new PartBuilder(Rig.Static);
  b.box(1.3, 0.12, 2, planks(0x7a5a38, [0, 0.85, -1.9]));
  for (const x of [-0.65, 0.65]) { b.box(0.08, 0.45, 2, planks(OAK, [x, 1.1, -1.9])); wheel(b, x * 1.25, -1.9, 0.62); b.box(0.09, 0.09, 2, wood(BEAM, [x * 0.7, 0.9, 0])); }
  for (const z of [-2.9, -0.9]) b.box(1.3, 0.4, 0.08, planks(OAK, [0, 1.08, z]));
  for (const [x, z, c] of [[-0.3, -2.3, 0xb7a070], [0.3, -2.2, 0xa58c5c], [0, -1.5, 0xc2ab7a]]) b.sphere(0.36, 7, 5, { c, m: L.Cloth, uv: 0.5, pos: [x, 1.25, z], scl: [1, 0.8, 1.2] });
  return b.build();
}
/** Planks on a shoulder (walking man at the origin). */
export function loadGeo() {
  const b = new PartBuilder(Rig.Static);
  for (let k = 0; k < 3; k++) b.box(0.15, 0.06, 2.6, planks(FRESH, [0.26, 1.52 + k * 0.065, 0.05 * k]));
  return b.build();
}
export function basketGeo() {
  const b = new PartBuilder(Rig.Static);
  b.cyl(0.24, 0.17, 0.3, 9, { c: 0x9a7a48, m: L.Thatch, uv: 0.4, pos: [0, 1.05, 0.34] });
  for (const [x, z, c] of [[-0.08, 0.3, 0x9c3a2c], [0.08, 0.36, 0x6f8a3a], [0, 0.42, 0xc9a24a]]) b.sphere(0.09, 6, 4, { c, m: L.Flat, pos: [x, 1.22, z] });
  return b.build();
}

/** Fenced vegetable garden with a scarecrow. */
export function gardenGeo() {
  const b = new PartBuilder(Rig.Static), r = rng(9), G = [0x5d7a34, 0x74913c, 0x4c6a30, 0x8a9a44];
  for (let k = -2; k <= 2; k++) {
    b.box(0.5, 0.16, 3.4, { c: 0x4a3626, m: L.Flat, pos: [k * 0.78, 0.05, 0] });
    for (let z = -1.5; z <= 1.5; z += 0.43) { const s = 0.13 + r() * 0.1; b.ico(s, { c: G[(k + 2) % 4], m: L.Flat, pos: [k * 0.78 + (r() - 0.5) * 0.1, 0.16 + s * 0.6, z] }); }
  }
  for (const s of [-1, 1]) {
    for (let q = -2.2; q <= 2.25; q += 0.55) { b.box(0.08, 0.85, 0.06, wood(0x7a6248, [q, 0.42, s * 2.15])); b.box(0.06, 0.85, 0.08, wood(0x7a6248, [s * 2.25, 0.42, q * 0.95])); }
    b.box(4.5, 0.07, 0.05, wood(0x7a6248, [0, 0.62, s * 2.15])); b.box(0.05, 0.07, 4.3, wood(0x7a6248, [s * 2.25, 0.62, 0]));
  }
  b.box(0.08, 1.7, 0.08, wood(BEAM, [1.2, 0.85, 0.6])); b.box(1.2, 0.08, 0.08, wood(BEAM, [1.2, 1.25, 0.6])); b.box(0.5, 0.65, 0.18, { c: 0x6f5a44, m: L.Cloth, pos: [1.2, 1.1, 0.6] });
  b.sphere(0.15, 7, 5, { c: 0xc2a45c, m: L.Thatch, uv: 0.4, pos: [1.2, 1.72, 0.6] });
  return b.build();
}
export function wellGeo() {
  const b = new PartBuilder(Rig.Static);
  b.cyl(1, 1.05, 0.95, 14, { c: STONE, m: L.Rubble, uv: 1.2, pos: [0, 0.47, 0] }, true); b.cyl(0.8, 0.8, 0.03, 14, { c: 0x1a2326, m: L.Flat, pos: [0, 0.6, 0] });
  b.cyl(1.08, 1.05, 0.14, 14, { c: DARK, m: L.Ashlar, uv: 1, pos: [0, 0.95, 0] }, true);
  for (const x of [-0.95, 0.95]) b.box(0.15, 2.3, 0.15, wood(BEAM, [x, 1.15, 0]));
  b.cyl(0.11, 0.11, 2, 8, wood(OAK, [0, 1.85, 0], [0, 0, Math.PI / 2]));
  for (const s of [-1, 1]) b.box(2.5, 0.1, 1.1, { c: 0x7a4b38, m: L.Shingle, uv: 1, pos: [0, 2.55, s * 0.42], rot: [s * 0.65, 0, 0] });
  b.box(0.03, 0.7, 0.03, { c: 0xb89a6a, m: L.Cloth, pos: [0.2, 1.5, 0] }); b.cyl(0.17, 0.14, 0.28, 8, planks(OAK, [0.2, 1.1, 0]));
  b.cyl(0.2, 0.17, 0.3, 8, planks(OAK, [1.4, 0.15, 0.5])); b.box(1.6, 0.35, 0.6, { c: STONE, m: L.Ashlar, uv: 1, pos: [0.2, 0.18, 1.7] });
  return b.build();
}
/** Haystack, a pen and a few sheep. */
export function penGeo() {
  const b = new PartBuilder(Rig.Static);
  b.cyl(0.9, 1.15, 1.3, 11, { c: 0xb99c56, m: L.Thatch, uv: 1, pos: [-1.1, 0.65, -0.9] }); b.cone(1.1, 1.1, 11, { c: 0xa88c4a, m: L.Thatch, uv: 1, pos: [-1.1, 1.8, -0.9] });
  for (const [x0, z0, x1, z1] of [[-2.2, -2.1, 2.2, -2.1], [2.2, -2.1, 2.2, 2.1], [2.2, 2.1, -2.2, 2.1], [-2.2, 2.1, -2.2, -2.1]] as number[][]) {
    const l = Math.hypot(x1 - x0, z1 - z0), a = Math.atan2(x1 - x0, z1 - z0);
    for (const y of [0.4, 0.8]) b.box(0.06, 0.09, l, wood(0x7a6248, [(x0 + x1) / 2, y, (z0 + z1) / 2], [0, a, 0]));
    for (const t of [0, 0.33, 0.66]) b.box(0.12, 1.05, 0.12, wood(BEAM, [x0 + (x1 - x0) * t, 0.5, z0 + (z1 - z0) * t]));
  }
  for (const [x, z, a] of [[1, -1, 0.4], [1.3, 0.6, 2.2], [-0.4, 1.2, 4], [0.3, 0, 5.4]]) {
    const at = (u: number, y: number, v: number): V3 => [x + u * Math.cos(a) + v * Math.sin(a), y, z - u * Math.sin(a) + v * Math.cos(a)];
    b.sphere(0.3, 8, 6, { c: 0xd9d0bc, m: L.Plaster, uv: 0.5, pos: at(0, 0.55, 0), rot: [0, a, 0], scl: [0.85, 0.85, 1.4] });
    b.box(0.17, 0.2, 0.3, { c: 0x2c2620, m: L.Flat, pos: at(0, 0.62, 0.5), rot: [0.3, a, 0] });
    for (const u of [-0.13, 0.13]) for (const v of [-0.25, 0.25]) b.box(0.06, 0.35, 0.06, { c: 0x2c2620, m: L.Flat, pos: at(u, 0.17, v) });
  }
  return b.build();
}
/** Against a house wall: firewood under a little roof, barrel, bench. */
export function woodpileGeo() {
  const b = new PartBuilder(Rig.Static);
  for (let y = 0; y < 5; y++) for (let x = 0; x < 8; x++) b.cyl(0.085, 0.085, 0.5, 6, wood((x + y) % 3 ? 0x7a5a38 : 0x9a7a50, [-0.75 + x * 0.17, 0.1 + y * 0.16, 0], [Math.PI / 2, 0, 0]));
  b.box(1.7, 0.06, 0.8, { c: 0x7a4b38, m: L.Shingle, uv: 0.8, pos: [-0.15, 1.1, 0], rot: [-0.25, 0, 0] });
  for (const x of [-0.95, 0.65]) b.box(0.08, 1.1, 0.08, wood(BEAM, [x, 0.55, 0.25]));
  b.cyl(0.26, 0.24, 0.75, 9, planks(OAK, [1.15, 0.37, 0])); 
  return b.build();
}
