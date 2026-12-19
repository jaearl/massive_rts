import * as THREE from 'three';

/**
 * Procedural material atlas: one tiling 256x256 layer per surface type in a mipmapped texture array.
 * RGB is a detail multiplier (normalised to a mean of 0.5, so the shader does albedo * rgb * 2),
 * A is a height map used for a cheap screen-space bump.
 */
export enum L {
  Flat = 0, Cloth, Quilt, Mail, Leather, Wood, Steel, Skin, Horse,
  Ashlar, Plaster, Thatch, Shingle, Planks, Rubble, Crop,
}
export const LAYERS = 16;
const S = 256;

/** Per-layer surface response: roughness, metalness, bump strength. */
export const SURFACE: [number, number, number][] = [
  [0.85, 0, 0],      // Flat
  [0.95, 0, 0.6],    // Cloth
  [0.95, 0, 1.6],    // Quilt
  [0.45, 0.75, 1.2], // Mail
  [0.6, 0, 0.8],     // Leather
  [0.8, 0, 0.9],     // Wood
  [0.32, 0.85, 0.2], // Steel
  [0.7, 0, 0.1],     // Skin
  [0.75, 0, 0.3],    // Horse
  [0.9, 0, 2.2],     // Ashlar
  [0.95, 0, 0.8],    // Plaster
  [0.95, 0, 2.4],    // Thatch
  [0.85, 0, 2.0],    // Shingle
  [0.85, 0, 1.6],    // Planks
  [0.92, 0, 2.6],    // Rubble
  [0.95, 0, 1.2],    // Crop
];

// ---- tileable value noise --------------------------------------------------------------------
function hash(i: number, j: number, s: number) {
  let h = (i * 374761393 + j * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x: number, y: number, period: number, seed: number) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const m = (a: number) => ((a % period) + period) % period;
  const a = hash(m(xi), m(yi), seed), b = hash(m(xi + 1), m(yi), seed);
  const c = hash(m(xi), m(yi + 1), seed), d = hash(m(xi + 1), m(yi + 1), seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
/** Fractal noise over the unit square, tiling, base frequency f cells. */
function fbm(u: number, v: number, f: number, oct = 4, seed = 1) {
  let s = 0, amp = 0.5, norm = 0;
  for (let o = 0; o < oct; o++) {
    s += amp * vnoise(u * f, v * f, f, seed + o * 17);
    norm += amp; amp *= 0.5; f *= 2;
  }
  return s / norm;
}

type Px = (u: number, v: number) => [number, number, number, number]; // rgb 0..1 and height 0..1

function layerData(fn: Px) {
  const d = new Float32Array(S * S * 4);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const p = fn((x + 0.5) / S, (y + 0.5) / S);
    const o = (y * S + x) * 4;
    d[o] = p[0]; d[o + 1] = p[1]; d[o + 2] = p[2]; d[o + 3] = p[3];
  }
  // normalise the rgb mean to 0.5 so the layer never shifts the albedo of a part, only adds detail
  const mean = [0, 0, 0];
  for (let k = 0; k < S * S; k++) for (let c = 0; c < 3; c++) mean[c] += d[k * 4 + c];
  const out = new Uint8Array(S * S * 4);
  for (let c = 0; c < 3; c++) mean[c] = mean[c] / (S * S) || 1;
  for (let k = 0; k < S * S; k++) {
    for (let c = 0; c < 3; c++) out[k * 4 + c] = Math.max(0, Math.min(255, Math.round(d[k * 4 + c] / mean[c] * 0.5 * 255)));
    out[k * 4 + 3] = Math.max(0, Math.min(255, Math.round(d[k * 4 + 3] * 255)));
  }
  return out;
}

const g = (v: number, h = v): [number, number, number, number] => [v, v, v, h];
const sat = (x: number) => Math.max(0, Math.min(1, x));
const tri = (x: number) => 1 - Math.abs(2 * (x - Math.floor(x)) - 1); // 0..1..0 triangle wave

/** Brick/block grid helper: returns [local x, local y, block id hash, edge distance]. */
function blocks(u: number, v: number, cols: number, rows: number, stagger: number, seed: number, jitter = 0) {
  const row = Math.floor(v * rows);
  let x = u * cols + (row % 2) * stagger + (jitter ? (hash(row, 7, seed) - 0.5) * jitter : 0);
  const col = Math.floor(x);
  const lx = x - col, ly = v * rows - row;
  const id = hash(((col % cols) + cols) % cols, row, seed);
  const ex = Math.min(lx, 1 - lx) / cols, ey = Math.min(ly, 1 - ly) / rows;
  return [lx, ly, id, Math.min(ex * 1.0, ey)] as const;
}

const PAINT: Px[] = [
  // Flat
  () => g(0.5),
  // Cloth: plain weave + slub noise + soft stains
  (u, v) => {
    const n = 64;
    const wx = tri(u * n), wy = tri(v * n);
    const over = (Math.floor(u * n) + Math.floor(v * n)) % 2 ? wx : wy;
    const slub = fbm(u, v * 0.1 + u * 0.02, 32, 2, 3);
    const stain = fbm(u, v, 3, 4, 9);
    const t = 0.72 + 0.18 * over + 0.12 * (slub - 0.5) - 0.12 * sat((stain - 0.55) * 4);
    return g(t, 0.4 + 0.6 * over);
  },
  // Quilt: diamond stitched gambeson with puffed cells
  (u, v) => {
    const a = (u + v) * 6, b = (u - v) * 6;
    const da = tri(a), db = tri(b);
    const seam = Math.min(da, db);
    const puff = Math.sqrt(sat(seam * 1.6));
    const n = fbm(u, v, 16, 3, 5);
    const t = 0.55 + 0.4 * puff + 0.1 * (n - 0.5);
    return g(t, puff);
  },
  // Mail: staggered rows of rings
  (u, v) => {
    const rows = 24, cols = 24;
    const r = Math.floor(v * rows);
    const x = u * cols + (r % 2) * 0.5, y = v * rows;
    const fx = x - Math.floor(x) - 0.5, fy = (y - r) - 0.5;
    const d = Math.hypot(fx * 1.0, fy * 1.3);
    const ring = sat(1 - Math.abs(d - 0.36) / 0.13);
    // the ring of the row above overlaps
    const fy2 = fy + 0.6, d2 = Math.hypot(fx - 0.5 * (r % 2 ? -1 : 1) * 0, fy2 * 1.3);
    const ring2 = sat(1 - Math.abs(d2 - 0.36) / 0.13) * 0.6;
    const m = Math.max(ring, ring2);
    const n = fbm(u, v, 8, 3, 11);
    const t = 0.18 + 0.85 * m * (0.85 + 0.3 * n);
    return g(t, m);
  },
  // Leather: mottled with creases
  (u, v) => {
    const n = fbm(u, v, 8, 5, 21);
    const cr = Math.abs(fbm(u, v, 4, 3, 23) - 0.5);
    const crease = sat(1 - cr * 18);
    const t = 0.6 + 0.35 * (n - 0.5) - 0.25 * crease;
    return [t * 1.03, t, t * 0.96, 0.6 - 0.4 * crease + 0.2 * n];
  },
  // Wood: grain along v with knots
  (u, v) => {
    const w = fbm(u, v, 4, 3, 31);
    const grain = tri(u * 22 + w * 3.5 + fbm(u, v, 2, 2, 33) * 2);
    const fine = fbm(u * 1, v, 64, 2, 35);
    const t = 0.55 + 0.25 * grain * grain + 0.12 * (fine - 0.5);
    return [t * 1.04, t, t * 0.92, 0.35 + 0.5 * grain];
  },
  // Steel: brushed with scratches and dark pitting
  (u, v) => {
    const br = fbm(u * 0.05, v, 128, 2, 41);
    const pit = fbm(u, v, 12, 4, 43);
    const scratch = sat(1 - Math.abs(tri(u * 9 + v * 3 + fbm(u, v, 3, 2, 45)) - 0.5) * 40) * 0.25;
    const t = 0.62 + 0.15 * (br - 0.5) - 0.3 * sat((pit - 0.62) * 4) + scratch;
    return g(t, 0.5 + 0.1 * br);
  },
  // Skin: faint mottling
  (u, v) => {
    const n = fbm(u, v, 8, 4, 51);
    const t = 0.9 + 0.12 * (n - 0.5);
    return [t * 1.01, t, t * 0.99, n];
  },
  // Horse coat: fine hair streaks with dappling
  (u, v) => {
    const hair = fbm(u * 0.15, v, 96, 2, 61);
    const dap = fbm(u, v, 6, 3, 63);
    const t = 0.75 + 0.18 * (hair - 0.5) + 0.12 * (dap - 0.5);
    return g(t, hair);
  },
  // Ashlar: dressed stone blocks with recessed mortar, per-block tone
  (u, v) => {
    const [, , id, e] = blocks(u, v, 4, 8, 0.5, 71);
    const n = fbm(u, v, 16, 4, 73), m = fbm(u, v, 4, 3, 75);
    const mortar = sat(1 - (e - 0.004) / 0.008);
    const tone = 0.78 + 0.22 * id + 0.18 * (n - 0.5) - 0.12 * sat((m - 0.6) * 3);
    const t = tone * (1 - mortar) + 0.55 * mortar;
    const warm = 1 + (id - 0.5) * 0.08;
    const chip = sat((n - 0.7) * 6) * 0.3;
    return [t * warm, t, t * (2 - warm), (1 - mortar) * (0.75 + 0.25 * n) - chip];
  },
  // Plaster: lumpy lime render with damp staining
  (u, v) => {
    const n = fbm(u, v, 6, 5, 81), f = fbm(u, v, 48, 2, 83);
    const stain = sat((fbm(u, v, 2, 3, 85) - 0.5) * 3);
    const low = sat(1.2 - v * 3) * fbm(u, v, 12, 2, 87); // damp rising at the foot of the wall (v=0 at the base of a tile)
    const t = 0.9 + 0.16 * (n - 0.5) + 0.06 * (f - 0.5) - 0.28 * stain - 0.15 * low;
    return [t, t * 0.98, t * 0.93, 0.5 * n + 0.5 * f];
  },
  // Thatch: courses of straw bundles, strands along v
  (u, v) => {
    const course = v * 10, cy = course - Math.floor(course);
    const strand = fbm(u * 1, v * 0.06 + Math.floor(course) * 0.37, 160, 2, 91);
    const lip = cy * cy; // each course thickens toward its lower edge
    const n = fbm(u, v, 8, 3, 93);
    const t = 0.45 + 0.4 * strand + 0.25 * lip - 0.15 * (1 - lip) * (1 - lip) + 0.1 * (n - 0.5);
    return [t * 1.05, t, t * 0.8, 0.3 * strand + 0.7 * lip];
  },
  // Shingle: staggered wooden shingles
  (u, v) => {
    const [lx, ly, id, e] = blocks(u, v, 8, 12, 0.5, 101, 0.3);
    const grain = fbm(u * 0.1 + id, v, 64, 2, 103);
    const gap = sat(1 - (e - 0.001) / 0.004);
    const t = (0.62 + 0.3 * id + 0.12 * (grain - 0.5)) * (0.75 + 0.35 * ly) * (1 - 0.7 * gap);
    return [t, t, t, ly * (1 - gap) * 0.9 + 0.1 * lx * 0];
  },
  // Planks: vertical boards
  (u, v) => {
    const nb = 6, b = Math.floor(u * nb), lx = u * nb - b;
    const id = hash(b, 3, 111);
    const grain = tri(lx * 3 + fbm(u, v, 3, 3, 113 + b) * 4 + v * 0.5);
    const gap = sat(1 - Math.min(lx, 1 - lx) / 0.05);
    const t = (0.6 + 0.22 * id + 0.15 * grain) * (1 - 0.75 * gap);
    return [t * 1.03, t, t * 0.94, (1 - gap) * (0.6 + 0.3 * grain)];
  },
  // Rubble: irregular fieldstones in mortar (cellular)
  (u, v) => {
    const n = 6;
    let d1 = 9, d2 = 9, idv = 0;
    const cx = Math.floor(u * n), cy = Math.floor(v * n);
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const gx = cx + i, gy = cy + j;
      const wx = ((gx % n) + n) % n, wy = ((gy % n) + n) % n;
      const px = gx + 0.15 + 0.7 * hash(wx, wy, 121), py = gy + 0.15 + 0.7 * hash(wx, wy, 122);
      const d = Math.hypot(u * n - px, (v * n - py) * 1.25);
      if (d < d1) { d2 = d1; d1 = d; idv = hash(wx, wy, 123); } else if (d < d2) d2 = d;
    }
    const edge = d2 - d1;
    const mortar = sat(1 - (edge - 0.05) / 0.12);
    const s = fbm(u, v, 16, 3, 125);
    const t = (0.62 + 0.35 * idv + 0.2 * (s - 0.5)) * (1 - mortar) + 0.6 * mortar;
    return [t * (1 + (idv - 0.5) * 0.1), t, t, (1 - mortar) * sat(edge * 2.5) * (0.8 + 0.2 * s)];
  },
  // Crop rows (furrows and stalks)
  (u, v) => {
    const row = tri(u * 12);
    const st = fbm(u * 0.2, v, 96, 2, 131);
    const n = fbm(u, v, 6, 3, 133);
    const t = 0.5 + 0.35 * row * (0.7 + 0.6 * st) + 0.1 * (n - 0.5);
    return g(t, row * 0.8 + 0.2 * st);
  },
];

let cached: THREE.DataArrayTexture | null = null;

export function materialAtlas() {
  if (cached) return cached;
  const data = new Uint8Array(S * S * 4 * LAYERS);
  PAINT.forEach((fn, k) => data.set(layerData(fn), k * S * S * 4));
  const tex = new THREE.DataArrayTexture(data, S, S, LAYERS);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  cached = tex;
  return tex;
}
