import * as THREE from 'three';
import { ModelBuilder } from '../../render/models';
import { rng } from '../../core/terrain';

const BARK = 0x4a3a2c, LEAF = 0xffffff;

/** Push every vertex of the foliage (teamMask = 1) in or out by a smooth random amount, so cones and blobs stop looking machined. */
function roughen(g: THREE.BufferGeometry, seed: number, amt: number) {
  const r = rng(seed);
  const pos = g.getAttribute('position') as THREE.BufferAttribute, mask = g.getAttribute('teamMask') as THREE.BufferAttribute;
  // the same displacement for coincident vertices (non-indexed geometry), keyed by rounded position
  const cache = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    if (mask.getX(i) < 0.5) continue;
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const key = `${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`;
    let d = cache.get(key);
    if (d === undefined) { d = 1 + (r() - 0.5) * 2 * amt; cache.set(key, d); }
    pos.setXYZ(i, x * d, y + (r() - 0.5) * amt * 0.0, z * d);
  }
  g.computeVertexNormals();
  // soften: point normals a little outward from the trunk axis (foliage reads as a volume, not facets)
  const nrm = g.getAttribute('normal') as THREE.BufferAttribute;
  const v = new THREE.Vector3(), o = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    if (mask.getX(i) < 0.5) continue;
    o.set(pos.getX(i), 0, pos.getZ(i)).normalize();
    o.y = 0.55;
    v.set(nrm.getX(i), nrm.getY(i), nrm.getZ(i)).lerp(o.normalize(), 0.6).normalize();
    nrm.setXYZ(i, v.x, v.y, v.z);
  }
  return g;
}

/** Spruce: three stacked, slightly irregular cones. */
export function conifer() {
  const b = new ModelBuilder('lowpoly');
  b.cyl(0.16, 0.24, 1.8, 5, BARK, false, [0, 0.9, 0]);
  b.cone(1.8, 2.4, 7, LEAF, true, [0, 2.2, 0]);
  b.cone(1.4, 2.2, 7, LEAF, true, [0, 3.4, 0], [0, 0.4, 0]);
  b.cone(0.95, 2.0, 6, LEAF, true, [0, 4.6, 0], [0, 0.9, 0]);
  return roughen(b.build(), 3, 0.16);
}

/** Broadleaf (oak/ash): a crooked trunk and a crown of three lumpy blobs. */
export function broadleaf() {
  const b = new ModelBuilder('lowpoly');
  b.cyl(0.18, 0.28, 2.4, 5, BARK, false, [0, 1.2, 0], [0.05, 0, 0.04]);
  b.ball(1.55, LEAF, true, [0, 3.3, 0]);
  b.ball(1.1, LEAF, true, [0.9, 3.0, 0.3]);
  b.ball(1.05, LEAF, true, [-0.6, 3.8, -0.5]);
  return roughen(b.build(), 9, 0.2);
}
