import { HALF } from './config';

/** Uniform grid rebuilt every tick with a counting sort. Cheap for thousands of units. */
export class SpatialGrid {
  readonly cell: number;
  readonly dim: number;
  readonly start: Int32Array;
  readonly count: Int32Array;
  items: Int32Array;
  /** Centre of the covered square (movable between rebuilds). */
  ox = 0;
  oz = 0;

  constructor(cell: number, maxItems: number, readonly half = HALF) {
    this.cell = cell;
    this.dim = Math.ceil((half * 2) / cell) + 1;
    this.start = new Int32Array(this.dim * this.dim + 1);
    this.count = new Int32Array(this.dim * this.dim);
    this.items = new Int32Array(maxItems);
  }

  cellOf(x: number, z: number) {
    const d = this.dim;
    let cx = ((x - this.ox + this.half) / this.cell) | 0;
    let cz = ((z - this.oz + this.half) / this.cell) | 0;
    if (cx < 0) cx = 0; else if (cx >= d) cx = d - 1;
    if (cz < 0) cz = 0; else if (cz >= d) cz = d - 1;
    return cz * d + cx;
  }

  rebuild(alive: Uint8Array, xs: Float32Array, zs: Float32Array, n: number, cellIdx: Int32Array) {
    const count = this.count;
    count.fill(0);
    for (let i = 0; i < n; i++) {
      if (!alive[i]) { cellIdx[i] = -1; continue; }
      const c = this.cellOf(xs[i], zs[i]);
      cellIdx[i] = c;
      count[c]++;
    }
    const start = this.start;
    let acc = 0;
    for (let c = 0; c < count.length; c++) {
      start[c] = acc;
      acc += count[c];
      count[c] = 0;
    }
    start[count.length] = acc;
    for (let i = 0; i < n; i++) {
      const c = cellIdx[i];
      if (c < 0) continue;
      this.items[start[c] + count[c]++] = i;
    }
  }

  /** Calls fn for every item in cells overlapping the square around (x,z). */
  query(x: number, z: number, r: number, fn: (i: number) => void) {
    const d = this.dim, cell = this.cell, H = this.half;
    x -= this.ox; z -= this.oz;
    const x0 = Math.max(0, ((x - r + H) / cell) | 0);
    const x1 = Math.min(d - 1, ((x + r + H) / cell) | 0);
    const z0 = Math.max(0, ((z - r + H) / cell) | 0);
    const z1 = Math.min(d - 1, ((z + r + H) / cell) | 0);
    const start = this.start, items = this.items;
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        const c = cz * d + cx;
        for (let k = start[c], e = start[c + 1]; k < e; k++) fn(items[k]);
      }
    }
  }
}
