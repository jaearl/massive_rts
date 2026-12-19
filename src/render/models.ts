import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BT, UT } from '../core/config';

export type Style = 'lowpoly' | 'voxel';

const C = {
  skin: 0xe2b48c, steel: 0xa7b0ba, wood: 0x7a5232, dark: 0x3a3129, horse: 0x6e4b2e, horseDark: 0x4a3220,
  white: 0xffffff, cloth: 0xd9cfb8, straw: 0xd1ad4e, stone: 0xb3ab9c, stoneDark: 0x8d867a, green: 0x5c8c3a,
  leaf: 0xffffff, bark: 0x5e4129, crop: 0x8fb04a, target: 0xe9e0c8, red: 0xb33a2a,
};

type V3 = [number, number, number];

/**
 * Builds a merged geometry out of primitive parts. Every vertex carries a colour and a "teamMask"
 * (1 = tinted by the per-instance colour). In voxel style every primitive becomes a box snapped to 0.1.
 */
export class ModelBuilder {
  private parts: THREE.BufferGeometry[] = [];
  constructor(public style: Style) {}

  add(geo: THREE.BufferGeometry, color: number, team: boolean, pos: V3, rot: V3 = [0, 0, 0]) {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    geo.dispose();
    g.deleteAttribute('uv');
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2], 'YXZ'));
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(...pos), q, new THREE.Vector3(1, 1, 1)));
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    const c = new THREE.Color(color);
    for (let k = 0; k < n; k++) { col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('teamMask', new THREE.BufferAttribute(new Float32Array(n).fill(team ? 1 : 0), 1));
    this.parts.push(g);
    return this;
  }

  private snap(v: number) { return this.style === 'voxel' ? Math.max(0.1, Math.round(v * 10) / 10) : v; }

  box(w: number, h: number, d: number, color: number, team: boolean, pos: V3, rot: V3 = [0, 0, 0]) {
    return this.add(new THREE.BoxGeometry(this.snap(w), this.snap(h), this.snap(d)), color, team, pos, this.vrot(rot));
  }

  cyl(rt: number, rb: number, h: number, seg: number, color: number, team: boolean, pos: V3, rot: V3 = [0, 0, 0]) {
    if (this.style === 'voxel') { const r = Math.max(rt, rb) * 1.7; return this.box(r, h, r, color, team, pos, rot); }
    return this.add(new THREE.CylinderGeometry(rt, rb, h, seg), color, team, pos, rot);
  }

  cone(r: number, h: number, seg: number, color: number, team: boolean, pos: V3, rot: V3 = [0, 0, 0]) {
    if (this.style === 'voxel') {
      // stepped pyramid
      const steps = Math.max(2, Math.round(h / 0.6));
      for (let s = 0; s < steps; s++) {
        const f = 1 - s / steps;
        this.box(r * 1.7 * f, h / steps, r * 1.7 * f, color, team, [pos[0], pos[1] - h / 2 + (s + 0.5) * (h / steps), pos[2]], rot);
      }
      return this;
    }
    return this.add(new THREE.ConeGeometry(r, h, seg), color, team, pos, rot);
  }

  ball(r: number, color: number, team: boolean, pos: V3) {
    if (this.style === 'voxel') return this.box(r * 1.7, r * 1.7, r * 1.7, color, team, pos);
    return this.add(new THREE.IcosahedronGeometry(r, 0), color, team, pos);
  }

  /** In voxel style, keep blocks axis-aligned except for big tilts. */
  private vrot(rot: V3): V3 {
    if (this.style !== 'voxel') return rot;
    const q = (a: number) => Math.round(a / (Math.PI / 8)) * (Math.PI / 8);
    return [q(rot[0]), q(rot[1]), q(rot[2])];
  }

  build() {
    const g = mergeGeometries(this.parts)!;
    this.parts = [];
    g.computeBoundingSphere();
    return g;
  }
}

// ---------------------------------------------------------------------------------------------
// Units (forward is +Z)
// ---------------------------------------------------------------------------------------------

function infantry(b: ModelBuilder, helmet: number) {
  b.box(0.17, 0.55, 0.2, C.dark, false, [-0.11, 0.28, 0]);
  b.box(0.17, 0.55, 0.2, C.dark, false, [0.11, 0.28, 0]);
  b.cyl(0.24, 0.3, 0.72, 6, C.white, true, [0, 0.9, 0]);
  b.ball(0.18, C.skin, false, [0, 1.42, 0]);
  b.cone(0.22, 0.24, 6, helmet, false, [0, 1.6, 0]);
}

export function unitGeometry(type: number, style: Style) {
  const b = new ModelBuilder(style);
  switch (type) {
    case UT.Pike:
      infantry(b, C.steel);
      b.cyl(0.035, 0.035, 4.2, 4, C.wood, false, [0.22, 1.25, 1.0], [1.25, 0, 0]);
      b.cone(0.07, 0.3, 4, C.steel, false, [0.22, 1.66, 3.05], [1.25, 0, 0]);
      break;
    case UT.Sword:
      infantry(b, C.steel);
      b.box(0.6, 0.7, 0.08, C.white, true, [-0.12, 0.95, 0.33]);
      b.box(0.08, 0.1, 0.1, C.target, false, [-0.12, 0.95, 0.38]);
      b.box(0.06, 0.06, 0.85, C.steel, false, [0.33, 1.0, 0.4], [0.9, 0, 0]);
      break;
    case UT.Archer:
      infantry(b, C.white);
      if (style === 'voxel') b.box(0.06, 0.9, 0.12, C.wood, false, [0.32, 1.0, 0.2]);
      else b.add(new THREE.TorusGeometry(0.45, 0.03, 3, 8, Math.PI), C.wood, false, [0.32, 1.0, 0.18], [0, Math.PI / 2, Math.PI / 2]);
      b.box(0.16, 0.5, 0.16, C.wood, false, [-0.1, 1.05, -0.28], [0.3, 0, 0]);
      break;
    case UT.Cav:
      b.box(0.55, 0.6, 1.45, C.horse, false, [0, 1.05, 0]);
      b.box(0.62, 0.32, 1.2, C.white, true, [0, 0.92, -0.05]);
      b.box(0.28, 0.65, 0.34, C.horse, false, [0, 1.45, 0.72], [-0.5, 0, 0]);
      b.box(0.24, 0.28, 0.52, C.horseDark, false, [0, 1.72, 0.98]);
      for (const [lx, lz] of [[-0.2, 0.52], [0.2, 0.52], [-0.2, -0.52], [0.2, -0.52]] as [number, number][]) {
        b.box(0.14, 0.78, 0.14, C.horseDark, false, [lx, 0.39, lz]);
      }
      b.cyl(0.2, 0.26, 0.6, 6, C.white, true, [0, 1.72, -0.05]);
      b.ball(0.17, C.skin, false, [0, 2.15, -0.05]);
      b.cone(0.2, 0.26, 6, C.steel, false, [0, 2.33, -0.05]);
      b.cyl(0.035, 0.035, 3.0, 4, C.wood, false, [0.3, 1.9, 0.7], [1.35, 0, 0]);
      break;
    case UT.Siege:
      b.box(1.4, 0.35, 2.1, C.wood, false, [0, 0.6, 0]);
      for (const [wx, wz] of [[-0.78, 0.7], [0.78, 0.7], [-0.78, -0.7], [0.78, -0.7]] as [number, number][]) {
        b.cyl(0.42, 0.42, 0.16, 8, C.dark, false, [wx, 0.42, wz], [0, 0, Math.PI / 2]);
      }
      b.box(0.16, 1.1, 0.16, C.wood, false, [-0.42, 1.25, 0.2]);
      b.box(0.16, 1.1, 0.16, C.wood, false, [0.42, 1.25, 0.2]);
      b.box(1.0, 0.14, 0.14, C.wood, false, [0, 1.75, 0.2]);
      b.box(0.16, 0.16, 2.5, C.wood, false, [0, 1.55, -0.35], [-0.45, 0, 0]);
      b.box(0.5, 0.25, 0.5, C.dark, false, [0, 2.1, -1.45]);
      b.box(0.6, 0.6, 0.5, C.stoneDark, false, [0, 1.0, 0.75]);
      b.box(0.05, 0.6, 0.45, C.white, true, [0.62, 1.4, -0.6]);
      break;
  }
  return b.build();
}

/**
 * Distant soldier: the same silhouette and colours from a handful of boxes (about 40% of the triangles).
 * Used when a soldier is only a few pixels tall; never casts a shadow.
 */
export function unitGeometryLow(type: number, style: Style) {
  const b = new ModelBuilder(style);
  const body = (helmet: number) => {
    b.box(0.38, 0.55, 0.2, C.dark, false, [0, 0.28, 0]);
    b.box(0.5, 0.72, 0.44, C.white, true, [0, 0.9, 0]);
    b.box(0.32, 0.36, 0.32, helmet, false, [0, 1.46, 0]);
  };
  switch (type) {
    case UT.Pike:
      body(C.steel);
      b.box(0.08, 0.08, 4.3, C.wood, false, [0.22, 1.3, 1.1], [-0.32, 0, 0]);
      break;
    case UT.Sword:
      body(C.steel);
      b.box(0.6, 0.7, 0.1, C.white, true, [-0.12, 0.95, 0.33]);
      break;
    case UT.Archer:
      body(C.skin);
      b.box(0.08, 0.9, 0.12, C.wood, false, [0.32, 1.0, 0.2]);
      break;
    case UT.Cav:
      b.box(0.6, 0.62, 1.45, C.horse, false, [0, 1.05, 0]);
      b.box(0.28, 0.7, 0.5, C.horseDark, false, [0, 1.55, 0.8], [-0.5, 0, 0]);
      b.box(0.5, 0.78, 0.18, C.horseDark, false, [0, 0.39, 0.52]);
      b.box(0.5, 0.78, 0.18, C.horseDark, false, [0, 0.39, -0.52]);
      b.box(0.46, 0.62, 0.4, C.white, true, [0, 1.7, -0.05]);
      b.box(0.3, 0.34, 0.3, C.steel, false, [0, 2.2, -0.05]);
      break;
    case UT.Siege:
      b.box(1.4, 0.35, 2.1, C.wood, false, [0, 0.6, 0]);
      b.box(1.7, 0.84, 0.5, C.dark, false, [0, 0.42, 0.7]);
      b.box(1.7, 0.84, 0.5, C.dark, false, [0, 0.42, -0.7]);
      b.box(1.0, 1.1, 0.16, C.wood, false, [0, 1.25, 0.2]);
      b.box(0.16, 0.16, 2.5, C.wood, false, [0, 1.55, -0.35], [-0.45, 0, 0]);
      b.box(0.05, 0.6, 0.45, C.white, true, [0.62, 1.4, -0.6]);
      break;
  }
  return b.build();
}

/** A builder: peasant in a team-coloured tunic and straw hat, hammer in hand. */
export function builderGeometry(style: Style) {
  const b = new ModelBuilder(style);
  b.box(0.15, 0.5, 0.18, C.dark, false, [-0.1, 0.25, 0]);
  b.box(0.15, 0.5, 0.18, C.dark, false, [0.1, 0.25, 0]);
  b.cyl(0.22, 0.28, 0.66, 6, C.white, true, [0, 0.82, 0]);
  b.box(0.5, 0.08, 0.3, C.wood, false, [0, 0.62, 0]);
  b.ball(0.17, C.skin, false, [0, 1.3, 0]);
  b.cone(0.34, 0.16, 8, C.straw, false, [0, 1.48, 0]);
  b.box(0.05, 0.05, 0.55, C.wood, false, [0.3, 0.95, 0.25], [0.5, 0, 0]);
  b.box(0.16, 0.14, 0.12, C.steel, false, [0.3, 1.08, 0.5]);
  b.box(0.4, 0.45, 0.22, C.cloth, false, [0, 0.95, -0.24]);
  return b.build();
}

// ---------------------------------------------------------------------------------------------
// Buildings (forward is +Z, i.e. toward the enemy)
// ---------------------------------------------------------------------------------------------

function hall(b: ModelBuilder, w: number, d: number, h: number, wall: number) {
  b.box(w, h, d, wall, false, [0, h / 2, 0]);
  // ridge roof: a box rotated 45deg sitting on the walls
  const r = d / Math.SQRT2;
  b.box(w + 0.6, r, r, C.white, true, [0, h, 0], [Math.PI / 4, 0, 0]);
  b.box(1.0, 1.6, 0.2, C.dark, false, [0, 0.8, d / 2 + 0.05]);
}

export function buildingGeometry(type: number, style: Style) {
  const b = new ModelBuilder(style);
  switch (type) {
    case BT.Keep:
      b.box(10, 4.5, 10, C.stone, false, [0, 2.25, 0]);
      for (const [x, z] of [[-5, -5], [5, -5], [-5, 5], [5, 5]] as [number, number][]) {
        b.cyl(1.6, 1.8, 8, 8, C.stone, false, [x, 4, z]);
        b.cone(2.1, 3, 8, C.white, true, [x, 9.5, z]);
      }
      b.box(5.5, 9, 5.5, C.stoneDark, false, [0, 4.5, 0]);
      b.cone(4.4, 4, 4, C.white, true, [0, 11, 0], [0, Math.PI / 4, 0]);
      b.box(0.15, 3, 0.15, C.dark, false, [0, 14, 0]);
      b.box(0.08, 1.1, 1.8, C.white, true, [0, 15, 0.9]);
      b.box(2.4, 3.2, 0.4, C.dark, false, [0, 1.6, 5.05]);
      break;
    case BT.Farm:
      b.box(8, 0.2, 7, C.crop, false, [0, 0.1, -0.3]);
      for (let k = -3; k <= 3; k += 1.5) b.box(0.6, 0.45, 6.6, C.straw, false, [k, 0.3, -0.3]);
      b.box(2.4, 1.7, 2.2, C.cloth, false, [2.6, 0.85, 2.6]);
      b.cone(2.0, 1.5, 4, C.white, true, [2.6, 2.4, 2.6], [0, Math.PI / 4, 0]);
      break;
    case BT.PikeHall:
      hall(b, 7, 5, 3, C.cloth);
      for (let k = -2; k <= 2; k++) b.cyl(0.05, 0.05, 4, 4, C.wood, false, [k * 0.7, 2, 3.2], [0.15, 0, 0]);
      break;
    case BT.Barracks:
      hall(b, 7.5, 5.5, 3.2, C.stone);
      for (let k = -1; k <= 1; k++) b.box(0.8, 0.9, 0.1, C.white, true, [k * 1.6 + 0.4, 2.0, 2.85]);
      break;
    case BT.Range:
      hall(b, 6, 4.5, 2.8, C.cloth);
      b.cyl(0.8, 0.8, 0.15, 10, C.target, false, [2.5, 1.3, 3.6], [Math.PI / 2, 0, 0]);
      b.cyl(0.45, 0.45, 0.17, 10, C.red, false, [2.5, 1.3, 3.6], [Math.PI / 2, 0, 0]);
      b.box(0.12, 1.4, 0.12, C.wood, false, [2.5, 0.6, 3.5]);
      break;
    case BT.Stable:
      hall(b, 9, 4.5, 2.4, C.wood);
      b.box(9, 0.12, 0.12, C.wood, false, [0, 0.9, 3.6]);
      b.box(9, 0.12, 0.12, C.wood, false, [0, 0.5, 3.6]);
      for (let k = -4; k <= 4; k += 2) b.box(0.15, 1.1, 0.15, C.wood, false, [k, 0.55, 3.6]);
      break;
    case BT.Workshop:
      hall(b, 7, 6, 3.4, C.stoneDark);
      b.box(0.3, 6, 0.3, C.wood, false, [3.2, 3, 3.2]);
      b.box(0.25, 0.25, 4, C.wood, false, [3.2, 5.8, 1.6], [-0.3, 0, 0]);
      break;
    case BT.Tower:
      b.cyl(1.7, 2.1, 9, 8, C.stone, false, [0, 4.5, 0]);
      b.cyl(2.3, 2.3, 1.2, 8, C.stoneDark, false, [0, 9.4, 0]);
      b.cone(2.6, 3, 8, C.white, true, [0, 11.5, 0]);
      break;
  }
  return b.build();
}

export function houseGeometry(style: Style) {
  const b = new ModelBuilder(style);
  const spots: [number, number, number][] = [[-5, -3, 0.3], [4, -4, -0.5], [-3, 5, 1.2], [5, 4, 0.2], [0, -7, 0.8]];
  for (const [x, z, r] of spots) {
    b.box(3, 2, 2.4, C.cloth, false, [x, 1, z], [0, r, 0]);
    b.box(3.4, 1.7, 1.7, C.wood, false, [x, 2, z], [Math.PI / 4, r, 0]);
  }
  b.box(0.2, 7, 0.2, C.dark, false, [0, 3.5, 0]);
  b.cyl(1.4, 1.6, 1.2, 8, C.stoneDark, false, [-1.8, 0.6, 1.8]);
  return b.build();
}

export function treeGeometry(style: Style) {
  const b = new ModelBuilder(style);
  b.cyl(0.22, 0.3, 1.6, 5, C.bark, false, [0, 0.8, 0]);
  if (style === 'voxel') {
    b.box(2.6, 1.6, 2.6, C.leaf, true, [0, 2.3, 0]);
    b.box(1.8, 1.4, 1.8, C.leaf, true, [0, 3.7, 0]);
    b.box(0.9, 1.0, 0.9, C.leaf, true, [0, 4.8, 0]);
  } else {
    b.cone(1.7, 2.6, 6, C.leaf, true, [0, 2.6, 0]);
    b.cone(1.25, 2.2, 6, C.leaf, true, [0, 3.9, 0]);
  }
  return b.build();
}

export function flagGeometry(style: Style) {
  const b = new ModelBuilder(style);
  b.box(2.2, 1.3, 0.1, C.white, true, [1.15, 6.3, 0]);
  return b.build();
}

/** Lambert material whose teamMask parts are tinted by the per-instance "iColor" attribute. */
export function teamMaterial() {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = 'attribute float teamMask;\nattribute vec3 iColor;\n' + sh.vertexShader.replace(
      '#include <color_vertex>',
      'vColor = vec3(color.rgb);\n vColor = mix(vColor, vColor * iColor, teamMask);',
    );
  };
  return m;
}
