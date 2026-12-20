import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { L } from './menTextures';

export type V3 = [number, number, number];

/** Animation channels read by the vertex shader (see material.ts). */
export enum Limb {
  None = 0, LegL, LegR, ArmL, ArmR, Pole, HorseFL, HorseFR, HorseHL, HorseHR, HorseHead, BowArm, DrawArm, Hammer, Tail, Bow,
  // only in the models of the dying: shield and sword move with the forearm; a right arm that was holding a pole still
  Shield, Sword, ArmHold,
}
/** Per-soldier variation channels. */
export enum Var {
  None = 0, Skin, Hair, HelmA, HelmB, NoHelm, Hose, Coat, Leather, Cloth,
}
/** Rig: how the whole model moves (0 foot soldier, 1 horse and rider, 2 static; the dying: 4 man, 5 horse, 6 rider, 7 engine, see menDying.ts). */
export enum Rig { Foot = 0, Horse = 1, Static = 2, DyingMan = 4, DyingHorse = 5, DyingRider = 6, DyingEngine = 7 }

export interface PartOpts {
  c: number;            // base colour (sRGB hex)
  m?: L;                // material layer
  team?: number;        // 0..1 tint by team colour
  limb?: Limb;
  piv?: [number, number]; // rotation pivot (y, z) for the limb, rotation is about the x axis
  vk?: Var;
  /** Read for the dying only: 0 upper limb, 1 lower limb (arms: + half the elbow's rest bend), 2 foot; engines: pivot x. */
  seg?: number;
  uv?: number;          // metres per texture repeat
  pos?: V3; rot?: V3; scl?: V3;
  flat?: boolean;       // recompute flat normals
}

/**
 * Builds a merged model out of primitives. Every vertex carries colour, box-projected UVs (metres),
 * aPart = (material layer, variation channel, team mask, limb segment) and aAnim = (limb, pivot y, pivot z, rig).
 */
export class PartBuilder {
  private parts: THREE.BufferGeometry[] = [];
  constructor(public rig: Rig = Rig.Foot) {}

  add(geo: THREE.BufferGeometry, o: PartOpts) {
    const g0 = geo.index ? geo.toNonIndexed() : geo.clone();
    geo.dispose();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', g0.getAttribute('position'));
    g.setAttribute('normal', g0.getAttribute('normal'));
    const rot = o.rot ?? [0, 0, 0];
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2], 'YXZ'));
    const s = o.scl ?? [1, 1, 1];
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(...(o.pos ?? [0, 0, 0])), q, new THREE.Vector3(...s)));
    if (o.flat) g.computeVertexNormals();
    const pos = g.getAttribute('position'), nor = g.getAttribute('normal');
    const n = pos.count;
    const col = new Float32Array(n * 3), uv = new Float32Array(n * 2);
    const part = new Float32Array(n * 4), anim = new Float32Array(n * 4);
    const c = new THREE.Color(o.c);
    const k = 1 / (o.uv ?? 0.5);
    const piv = o.piv ?? [0, 0];
    for (let i = 0; i < n; i++) {
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const ax = Math.abs(nor.getX(i)), ay = Math.abs(nor.getY(i)), az = Math.abs(nor.getZ(i));
      let u: number, v: number;
      if (ax >= ay && ax >= az) { u = z; v = y; } else if (ay >= az) { u = x; v = z; } else { u = x; v = y; }
      uv[i * 2] = u * k; uv[i * 2 + 1] = v * k;
      part[i * 4] = o.m ?? L.Flat; part[i * 4 + 1] = o.vk ?? Var.None; part[i * 4 + 2] = o.team ?? 0; part[i * 4 + 3] = o.seg ?? 0;
      anim[i * 4] = o.limb ?? Limb.None; anim[i * 4 + 1] = piv[0]; anim[i * 4 + 2] = piv[1]; anim[i * 4 + 3] = this.rig;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('aPart', new THREE.BufferAttribute(part, 4));
    g.setAttribute('aAnim', new THREE.BufferAttribute(anim, 4));
    this.parts.push(g);
    return this;
  }

  box(w: number, h: number, d: number, o: PartOpts) { return this.add(new THREE.BoxGeometry(w, h, d), o); }
  /** Cylinder along y. */
  cyl(rt: number, rb: number, h: number, seg: number, o: PartOpts, open = false) {
    return this.add(new THREE.CylinderGeometry(rt, rb, h, seg, 1, open), o);
  }
  cone(r: number, h: number, seg: number, o: PartOpts) { return this.add(new THREE.ConeGeometry(r, h, seg), o); }
  sphere(r: number, ws: number, hs: number, o: PartOpts, phiLen = Math.PI) {
    return this.add(new THREE.SphereGeometry(r, ws, hs, 0, Math.PI * 2, 0, phiLen), o);
  }
  ico(r: number, o: PartOpts, detail = 0) { return this.add(new THREE.IcosahedronGeometry(r, detail), o); }
  /** Limb segment between two points (a cylinder from a to b). */
  seg(a: V3, b: V3, ra: number, rb: number, sides: number, o: PartOpts, open = false) {
    const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
    const len = va.distanceTo(vb);
    const g = new THREE.CylinderGeometry(rb, ra, len, sides, 1, open);
    // cylinder y axis -> a->b direction
    const dir = vb.clone().sub(va).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    const mid = va.clone().add(vb).multiplyScalar(0.5);
    g.applyQuaternion(q);
    g.translate(mid.x, mid.y, mid.z);
    return this.add(g, { ...o, pos: [0, 0, 0], rot: [0, 0, 0] });
  }
  /** Triangular prism (gable) along x: width w (x), base depth d (z), height h (apex up), base at y=0. */
  gable(w: number, h: number, d: number, o: PartOpts) {
    const hw = w / 2, hd = d / 2;
    const p = [
      // end caps
      -hw, 0, -hd, -hw, 0, hd, -hw, h, 0,
      hw, 0, hd, hw, 0, -hd, hw, h, 0,
    ];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.computeVertexNormals();
    return this.add(g, { ...o, flat: true });
  }

  /**
   * Models are authored with the right hand on +x; facing +z that is the figure's left, so soldier
   * rigs are mirrored on build (x negated, triangle winding swapped) to make them right-handed.
   */
  build(mirror = this.rig !== Rig.Static) {
    const g = mergeGeometries(this.parts)!;
    this.parts = [];
    if (mirror) {
      const pos = g.getAttribute('position'), nor = g.getAttribute('normal');
      for (let i = 0; i < pos.count; i++) { pos.setX(i, -pos.getX(i)); nor.setX(i, -nor.getX(i)); }
      for (const name of Object.keys(g.attributes)) {
        const a = g.getAttribute(name) as THREE.BufferAttribute, n = a.itemSize, arr = a.array as Float32Array;
        for (let t = 0; t + 2 < a.count; t += 3) {
          for (let c = 0; c < n; c++) { const k1 = (t + 1) * n + c, k2 = (t + 2) * n + c, tmp = arr[k1]; arr[k1] = arr[k2]; arr[k2] = tmp; }
        }
      }
    }
    g.computeBoundingSphere();
    return g;
  }
}
