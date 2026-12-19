import { HALF } from './config';

/** Small seeded PRNG (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x: number, z: number, seed: number) {
  let h = (x * 374761393 + z * 668265263 + seed * 982451653) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function valueNoise(x: number, z: number, seed: number) {
  const xi = Math.floor(x), zi = Math.floor(z);
  const xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi, seed), b = hash2(xi + 1, zi, seed);
  const c = hash2(xi, zi + 1, seed), d = hash2(xi + 1, zi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

export function fbm(x: number, z: number, seed: number, oct = 4) {
  let amp = 1, freq = 1, sum = 0, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += valueNoise(x * freq, z * freq, seed + i * 17) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

export interface Site { x: number; z: number; }

export const BASE_SITES: Site[] = [
  { x: -320, z: 320 },
  { x: 320, z: -320 },
];

/** Neutral flat spots where either side can found an extra base (point-symmetric pairs). */
export const EXPANSION_SITES: Site[] = [
  { x: -340, z: 60 }, { x: 340, z: -60 },
  { x: -60, z: 340 }, { x: 60, z: -340 },
  { x: -190, z: -190 }, { x: 190, z: 190 },
];

export const VILLAGE_SITES: Site[] = [
  { x: 0, z: 0 },
  { x: -250, z: -60 }, { x: 250, z: 60 },
  { x: -60, z: 250 }, { x: 60, z: -250 },
  { x: -140, z: 105 }, { x: 140, z: -105 },
  { x: -95, z: -230 }, { x: 95, z: 230 },
  { x: -230, z: -95 }, { x: 230, z: 95 },
  { x: -330, z: -330 }, { x: 330, z: 330 },
];

/** Build another land than the default 900 m battlefield: coarser grid, bigger margin, own shape. */
export interface TerrainShape { extent?: number; res?: number; /** Writes `heights` and `forest` (n x n each). */ fill(t: Terrain): void; }

/** Heightmap + forest map covering the play area plus a water margin. */
export class Terrain {
  readonly extent: number; // half-size of the rendered terrain
  readonly res: number;
  readonly n: number;
  readonly heights: Float32Array;
  readonly forest: Float32Array;
  readonly waterLevel = -1.2;

  constructor(seed = 7, shape?: TerrainShape) {
    this.extent = shape?.extent ?? HALF + 110;
    this.res = shape?.res ?? 2;
    this.n = Math.floor((this.extent * 2) / this.res) + 1;
    const n = this.n;
    this.heights = new Float32Array(n * n);
    this.forest = new Float32Array(n * n);
    if (shape) { shape.fill(this); return; }
    const flats: { x: number; z: number; r: number; w: number }[] = [
      ...BASE_SITES.map((s) => ({ ...s, r: 75, w: 1 })),
      ...EXPANSION_SITES.map((s) => ({ ...s, r: 55, w: 1 })),
      ...VILLAGE_SITES.map((s) => ({ ...s, r: 16, w: 0.85 })),
    ];
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = -this.extent + i * this.res;
        const z = -this.extent + j * this.res;
        let h = fbm(x / 140, z / 140, seed) * 16 - 6;
        h += Math.pow(fbm(x / 55 + 9, z / 55 - 3, seed + 5), 2) * 7;
        // flatten base and village sites
        for (const f of flats) {
          const d = Math.hypot(x - f.x, z - f.z);
          if (d < f.r * 1.6) {
            const t = Math.min(1, Math.max(0, (f.r * 1.6 - d) / (f.r * 0.6)));
            h = h + (2.0 - h) * t * f.w;
          }
        }
        // keep the playfield above water, fall off into a lake beyond its edges
        const edge = Math.max(Math.abs(x), Math.abs(z));
        if (edge < HALF) h = Math.max(h, 0.3);
        else h = Math.min(h, 0.3) - Math.min(1, (edge - HALF) / 40) * 8;
        this.heights[j * n + i] = h;

        let f = fbm(x / 60 - 40, z / 60 + 11, seed + 99, 3);
        f = (f - 0.56) * 5;
        for (const s of flats) {
          const d = Math.hypot(x - s.x, z - s.z);
          if (d < s.r * 2.2) f -= (s.r * 2.2 - d) / 10;
        }
        if (edge > HALF - 4) f = 0;
        this.forest[j * n + i] = Math.max(0, Math.min(1, f));
      }
    }
    this.mirror();
  }

  /**
   * Make the map point-symmetric about the centre so both bases get the same ground (fair PvP).
   * Each side keeps its own noise and the two are blended across the diagonal between the bases,
   * which gives h(p) = h(-p) without a visible seam.
   */
  private mirror() {
    const n = this.n, h = this.heights.slice(), f = this.forest.slice();
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = -this.extent + i * this.res, z = -this.extent + j * this.res;
        // signed distance from the x = z diagonal; bases sit at opposite signs
        const s = Math.max(-1, Math.min(1, (z - x) / 60));
        const t = 0.5 + 0.5 * Math.sin((s * Math.PI) / 2); // 0..1, t(-p) = 1 - t(p)
        const a = j * n + i, b = (n - 1 - j) * n + (n - 1 - i);
        this.heights[a] = h[a] * t + h[b] * (1 - t);
        this.forest[a] = f[a] * t + f[b] * (1 - t);
      }
    }
  }

  private sample(arr: Float32Array, x: number, z: number) {
    const n = this.n;
    let gx = (x + this.extent) / this.res;
    let gz = (z + this.extent) / this.res;
    gx = Math.max(0, Math.min(n - 1.001, gx));
    gz = Math.max(0, Math.min(n - 1.001, gz));
    const i = gx | 0, j = gz | 0;
    const fx = gx - i, fz = gz - j;
    const k = j * n + i;
    const a = arr[k], b = arr[k + 1], c = arr[k + n], d = arr[k + n + 1];
    return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
  }

  height(x: number, z: number) {
    return this.sample(this.heights, x, z);
  }

  forestAt(x: number, z: number) {
    return this.sample(this.forest, x, z);
  }

  /** Intersect a ray with the terrain; returns null if it misses. */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): { x: number; z: number } | null {
    let t = 0;
    let prev = 0;
    for (let s = 0; s < 3000; s++) {
      const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t;
      const h = Math.max(this.height(x, z), this.waterLevel);
      if (y <= h) {
        // refine between prev and t
        let lo = prev, hi = t;
        for (let k = 0; k < 12; k++) {
          const m = (lo + hi) / 2;
          const mx = ox + dx * m, my = oy + dy * m, mz = oz + dz * m;
          if (my <= Math.max(this.height(mx, mz), this.waterLevel)) hi = m;
          else lo = m;
        }
        return { x: ox + dx * hi, z: oz + dz * hi };
      }
      prev = t;
      t += Math.max(0.5, (y - h) * 0.5);
      if (t > Math.max(5000, this.extent * 6)) break;
    }
    return null;
  }
}
