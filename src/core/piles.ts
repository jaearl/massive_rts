// Heaps of the dead. Every body adds its bulk to a fine grid of heights over the ground; bodies that fall later come to
// rest on top, and the living climb over. Old bodies sink away from the bottom up. Visual, like the soldiers themselves:
// the sim keeps its own coarse count of the fallen, which slows formations down (see Sim.fallen).
import { HALF } from './config';

const CELL = 0.5, N = 32, K = Math.ceil((2 * HALF) / (CELL * N)) + 1;
/** Half length, half width and bulk (m) of what each unit type leaves behind. */
const BULK = [[0.95, 0.42, 0.3], [0.95, 0.42, 0.3], [0.95, 0.42, 0.28], [1.2, 0.7, 0.5], [1.1, 0.9, 0.4]];
/** No heap grows higher than this: later bodies roll down its side. */
const TOP = 1.7;

export interface Rest { x: number; z: number; /** Height over the ground where he lies. */ y: number; /** Slope of the heap in the direction he lies. */ along: number; /** Share of his bulk that adds to the heap (pass it on to sink). */ bulk: number; }

export class Piles {
  /** Bulk laid down so far, and bulk sunk away again, per cell; chunks exist only where somebody fell. */
  private up: (Float32Array | undefined)[] = [];
  private gone: (Float32Array | undefined)[] = [];
  empty = true;

  clear() { this.up = []; this.gone = []; this.empty = true; }

  private read(g: (Float32Array | undefined)[], x: number, z: number) {
    const fx = (x + HALF) / CELL, fz = (z + HALF) / CELL;
    const ix = Math.floor(fx), iz = Math.floor(fz);
    if (ix < 0 || iz < 0 || ix >= (K - 1) * N || iz >= (K - 1) * N) return 0;
    const c = g[(iz >> 5) * K + (ix >> 5)];
    if (!c) return 0; // deposits always create the chunks of the neighbouring cells too
    const u = fx - ix, v = fz - iz;
    let a: number, b: number, d: number, e: number;
    if ((ix & 31) < 31 && (iz & 31) < 31) {
      const o = (iz & 31) * N + (ix & 31);
      a = c[o]; b = c[o + 1]; d = c[o + N]; e = c[o + N + 1];
    } else { a = this.cell(g, ix, iz); b = this.cell(g, ix + 1, iz); d = this.cell(g, ix, iz + 1); e = this.cell(g, ix + 1, iz + 1); }
    return (a * (1 - u) + b * u) * (1 - v) + (d * (1 - u) + e * u) * v;
  }
  private cell(g: (Float32Array | undefined)[], ix: number, iz: number) { const c = g[(iz >> 5) * K + (ix >> 5)]; return c ? c[(iz & 31) * N + (ix & 31)] : 0; }

  /** Height of the heap at a point (0 on open ground). */
  height(x: number, z: number) { return this.empty ? 0 : this.read(this.up, x, z) - this.read(this.gone, x, z); }
  /** How far whatever lies here has gone down since, because the bodies below are gone. */
  sunk(x: number, z: number) { return this.empty ? 0 : this.read(this.gone, x, z); }

  /** Spread the bulk of one body lying along yaw over the cells under it. */
  private spread(g: (Float32Array | undefined)[], x: number, z: number, yaw: number, type: number, part: number) {
    const [hl, hw, bulk] = BULK[type], s = Math.sin(yaw), c = Math.cos(yaw), r = hl + CELL;
    const x0 = Math.max(1, Math.floor((x - r + HALF) / CELL)), x1 = Math.min((K - 1) * N - 2, Math.ceil((x + r + HALF) / CELL));
    const z0 = Math.max(1, Math.floor((z - r + HALF) / CELL)), z1 = Math.min((K - 1) * N - 2, Math.ceil((z + r + HALF) / CELL));
    for (let cz = (z0 - 1) >> 5; cz <= (z1 + 1) >> 5; cz++) for (let cx = (x0 - 1) >> 5; cx <= (x1 + 1) >> 5; cx++) g[cz * K + cx] ??= new Float32Array(N * N);
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
      const dx = ix * CELL - HALF - x, dz = iz * CELL - HALF - z;
      const a = Math.abs(dx * s + dz * c) - hl, b = Math.abs(dx * c - dz * s) - hw;
      const w = Math.min(1, Math.max(0, 0.5 - a / CELL)) * Math.min(1, Math.max(0, 0.5 - b / CELL));
      if (w > 0) g[(iz >> 5) * K + (ix >> 5)]![(iz & 31) * N + (ix & 31)] += bulk * w * part;
    }
  }

  /**
   * A body comes to rest around here, lying along yaw. It settles on whatever lies there already, and rolls off
   * a heap that is too steep or too high.
   */
  lay(x: number, z: number, yaw: number, type: number): Rest {
    for (let k = 0; k < 12; k++) {
      const h = this.height(x, z);
      if (h < 0.5) break;
      let bx = x, bz = z, low = h;
      for (let q = 0; q < 8; q++) {
        const a = yaw + q * Math.PI / 4, px = x + Math.sin(a) * 0.9, pz = z + Math.cos(a) * 0.9, p = this.height(px, pz);
        if (p < low) { low = p; bx = px; bz = pz; }
      }
      if (h - low < 0.75 && h < TOP) break;
      x = bx; z = bz;
    }
    const s = Math.sin(yaw), c = Math.cos(yaw), L = 0.75;
    const a = this.height(x + s * L, z + c * L), b = this.height(x - s * L, z - c * L), m = this.height(x, z);
    const along = Math.max(-0.8, Math.min(0.8, (a - b) / (2 * L)));
    // he sags a little into the gaps between the bodies below; heights are kept as if nothing had ever sunk
    const y = (Math.max(m, (a + b) / 2) * 0.6 + m * 0.4) * 0.92 + this.sunk(x, z);
    // the higher the heap, the more the bodies press into each other: it levels off at about 2 m
    const bulk = Math.max(0.03, 1 - m / 2.1);
    this.spread(this.up, x, z, yaw, type, bulk);
    this.empty = false;
    return { x, z, y, along, bulk };
  }
  /** Part of a body (0..1) sinks into the ground. */
  sink(x: number, z: number, yaw: number, type: number, part: number) { this.spread(this.gone, x, z, yaw, type, part); }
}
