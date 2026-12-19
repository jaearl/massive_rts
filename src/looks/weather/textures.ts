import * as THREE from 'three';

/**
 * Procedural, tileable ground detail texture (built once at start-up, 256 px, mipmapped).
 *  R: fine grass clumps / tufts      G: medium soil-moisture noise
 *  B: pebbles and cracks for mud     A: broad patches (dry grass, puddle placement)
 * Every channel tiles, so the ground shader can sample it at two scales to hide repetition.
 */
export function groundDetailTexture(size = 256) {
  const hash = (x: number, y: number, s: number) => {
    let h = (x * 374761393 + y * 668265263 + s * 982451653) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  // value noise with a lattice period, so it wraps seamlessly
  const vnoise = (x: number, y: number, p: number, s: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const x0 = ((xi % p) + p) % p, y0 = ((yi % p) + p) % p, x1 = (x0 + 1) % p, y1 = (y0 + 1) % p;
    const a = hash(x0, y0, s), b = hash(x1, y0, s), c = hash(x0, y1, s), d = hash(x1, y1, s);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const fbm = (x: number, y: number, p0: number, oct: number, s: number) => {
    let sum = 0, amp = 1, norm = 0, p = p0;
    for (let o = 0; o < oct; o++) {
      const f = p / size;
      sum += vnoise(x * f, y * f, p, s + o * 13) * amp;
      norm += amp; amp *= 0.5; p *= 2;
    }
    return sum / norm;
  };
  // cellular noise (distance to nearest feature point) for pebbles, periodic
  const cells = 24;
  const worley = (x: number, y: number) => {
    const cs = size / cells, cx = Math.floor(x / cs), cy = Math.floor(y / cs);
    let d1 = 1e9, d2 = 1e9;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const gx = cx + i, gy = cy + j;
      const wx = ((gx % cells) + cells) % cells, wy = ((gy % cells) + cells) % cells;
      const px = (gx + hash(wx, wy, 71)) * cs, py = (gy + hash(wx, wy, 93)) * cs;
      const d = Math.hypot(px - x, py - y) / cs;
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
    return { d1, d2 };
  };
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 4;
      // grass tufts: high-frequency fbm sharpened, plus single-texel speckle
      let g = fbm(x, y, 64, 3, 1);
      g = Math.min(1, Math.max(0, (g - 0.5) * 1.8 + 0.5));
      g = g * 0.8 + hash(x, y, 5) * 0.2;
      const m = fbm(x, y, 8, 4, 31);
      const w = worley(x, y);
      const peb = Math.min(1, Math.max(0, (w.d2 - w.d1) * 2.2)); // 0 at cracks between pebbles
      const b = peb * 0.75 + fbm(x, y, 32, 2, 57) * 0.25;
      const a = fbm(x, y, 4, 4, 77);
      data[o] = g * 255; data[o + 1] = m * 255; data[o + 2] = b * 255; data[o + 3] = Math.min(1, Math.max(0, (a - 0.5) * 1.6 + 0.5)) * 255;
    }
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}
