// Battlefields cut to fit a place on the campaign map: woods, hills, a pass, a river to wade, a town's flat ground.
import { HALF } from '../../core/config';
import { Terrain, fbm } from '../../core/terrain';
import type { P2, Place } from './map';

export interface FieldSpec {
  seed: number;
  place: Place;
  /** Unit vector from the defenders towards the attackers. */
  axis: P2;
  /** Where the town stands (assaults). */
  town: P2 | null;
}

/** One-word description of the ground, for the battle banner. */
export function groundName(p: Place, town: boolean) {
  if (town) return p.mountain > 0.1 ? 'the pass fort' : p.river < 22 ? 'the bridge town' : p.forest > 0.3 ? 'the forest town' : 'the town';
  return p.mountain > 0.12 ? 'a mountain pass' : p.river < 22 ? 'the river fords' : p.forest > 0.35 ? 'deep woods' : p.height > 14 ? 'high ground' : p.coast > 0.1 ? 'the shore' : 'open fields';
}

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function fieldTerrain(s: FieldSpec): Terrain {
  return new Terrain(s.seed, { fill(t) { for (const _ of fill(t, s)) { /* all at once */ } } });
}
/** The same in slices of a few ms, for when somebody is watching the map meanwhile. */
export function* fieldTerrainSlowly(s: FieldSpec): Generator<void, Terrain> {
  const t = new Terrain(s.seed, { fill() { /* below */ } });
  yield* fill(t, s);
  return t;
}

function* fill(t: Terrain, s: FieldSpec): Generator<void> {
  {
    // noise on a 4 m grid, interpolated to the terrain's 2 m: four times cheaper and just as smooth
    const n = t.n, c = (n >> 1) + 2, P = s.place;
    const H = new Float32Array(c * c), F = new Float32Array(c * c);
    const hilly = Math.min(1, smooth(8, 20, P.height) + P.mountain * 2);
    const amp = 9 + hilly * 14, pass = P.mountain > 0.08;
    const river = P.river < 22;
    const rd = P.riverDir;
    // the river runs where it does on the map; keep it off the town and between the lines
    const off = s.town ? 218 : 10;
    const rside = s.town && (-rd.z * s.town.x + rd.x * s.town.z) > 0 ? -1 : 1;
    const wood = 0.62 - Math.min(0.22, P.forest * 0.34);
    for (let j = 0; j < c; j++) {
      if (j % 30 === 29) yield;
      for (let i = 0; i < c; i++) {
      const x = -t.extent + i * 4, z = -t.extent + j * 4;
      let h = fbm(x / 130, z / 130, s.seed) * amp - amp * 0.36;
      h += Math.pow(fbm(x / 50 + 9, z / 50 - 3, s.seed + 5, 3), 2) * (5 + hilly * 4);
      h = Math.max(h, 0.4);
      const edge = Math.max(Math.abs(x), Math.abs(z));
      // country goes on past the field and rises into wooded hills, then drops out of sight
      h += smooth(HALF - 10, t.extent - 25, edge) * (9 + fbm(x / 45, z / 45, s.seed + 31, 3) * 16);
      const lat = Math.abs(-s.axis.z * x + s.axis.x * z);
      if (pass) h += smooth(95, 230, lat) * (26 + fbm(x / 34, z / 34, s.seed + 71, 4) * 26);
      let f = (fbm(x / 60 - 40, z / 60 + 11, s.seed + 99, 3) - wood) * 5.5;
      if (edge > HALF - 20) f += 0.5;
      // both lines get room to form up
      for (const d of [100, -100]) f -= smooth(95, 25, Math.hypot(x - s.axis.x * d, z - s.axis.z * d)) * 0.9;
      if (river) {
        const wob = (fbm((x * rd.x + z * rd.z) / 70, 3.3, s.seed + 7, 2) - 0.5) * 50;
        const r = Math.abs(-rd.z * x + rd.x * z - off * rside + wob);
        h = h * smooth(9, 34, r) + 0.5 * (1 - smooth(9, 34, r));
        h -= smooth(13, 7, r) * 2.35; // knee-deep bed (water level -1.2): wading is slow
        f = r < 13 ? 0.95 : f - smooth(30, 12, r);
      }
      if (P.coast > 0.1 && !s.town) h -= smooth(HALF - 70, HALF, z) * (h + 4);
      if (s.town) {
        const d = Math.hypot(x - s.town.x, z - s.town.z), k = smooth(265, 188, d);
        h += (2 - h) * k; f -= smooth(255, 190, d) * 2 + smooth(355, 262, d) * 0.75; // cleared for fields
      }
      if (h > 22) f *= 0.4;
      h -= smooth(t.extent - 14, t.extent, edge) * (h + 6);
      H[j * c + i] = h; F[j * c + i] = Math.max(0, Math.min(1, f));
      }
    }
    yield;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = (j >> 1) * c + (i >> 1), u = (i & 1) / 2, v = (j & 1) / 2, k = j * n + i;
      const mix = (A: Float32Array) => (A[a] * (1 - u) + A[a + 1] * u) * (1 - v) + (A[a + c] * (1 - u) + A[a + c + 1] * u) * v;
      t.heights[k] = mix(H); t.forest[k] = mix(F);
    }
  }
}
