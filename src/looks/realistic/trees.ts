import * as THREE from 'three';
import { ATLAS } from './landTextures';

/**
 * Procedural trees: a tapered trunk with a few branches and foliage made of alpha-tested leaf cards
 * (generated leaf texture). Card normals point away from the crown centre so the crown shades like a volume
 * instead of like flat cards. Two species (broadleaf, conifer), each with a near model and a cheap far model.
 * Vertex attribute aLeaf: x = wind weight (0 at the trunk base), y = 1 for foliage (tinted per instance).
 */
type V3 = [number, number, number];

class TB {
  pos: number[] = []; nor: number[] = []; uv: number[] = []; leaf: number[] = [];
  private seed: number;
  constructor(seed: number) { this.seed = seed; }
  r() { this.seed = (this.seed * 16807) % 2147483647; return this.seed / 2147483647; }

  private vtx(p: V3, n: V3, u: number, v: number, wind: number, isLeaf: number) {
    this.pos.push(...p); this.nor.push(...n); this.uv.push(u, v); this.leaf.push(wind, isLeaf);
  }

  /** Tapered cylinder from a to b, bark-mapped. */
  trunk(a: V3, b: V3, ra: number, rb: number, seg: number, H: number) {
    const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
    const axis = B.clone().sub(A).normalize();
    const t1 = Math.abs(axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0).cross(axis).normalize() : new THREE.Vector3(1, 0, 0).cross(axis).normalize();
    const t2 = axis.clone().cross(t1);
    const [u0, v0, u1, v1] = ATLAS.bark;
    const ring = (C: THREE.Vector3, r: number, k: number) => {
      const ang = (k / seg) * Math.PI * 2;
      const d = t1.clone().multiplyScalar(Math.cos(ang)).add(t2.clone().multiplyScalar(Math.sin(ang)));
      return { p: C.clone().add(d.clone().multiplyScalar(r)), n: d };
    };
    for (let k = 0; k < seg; k++) {
      const q = [ring(A, ra, k), ring(A, ra, k + 1), ring(B, rb, k), ring(B, rb, k + 1)];
      const ua = u0 + (u1 - u0) * (k / seg), ub = u0 + (u1 - u0) * ((k + 1) / seg);
      const wa = Math.max(0, A.y / H) ** 2, wb = Math.max(0, B.y / H) ** 2;
      const P = (x: THREE.Vector3) => [x.x, x.y, x.z] as V3;
      this.vtx(P(q[0].p), P(q[0].n), ua, v0, wa, 0); this.vtx(P(q[1].p), P(q[1].n), ub, v0, wa, 0); this.vtx(P(q[2].p), P(q[2].n), ua, v1, wb, 0);
      this.vtx(P(q[2].p), P(q[2].n), ua, v1, wb, 0); this.vtx(P(q[1].p), P(q[1].n), ub, v0, wa, 0); this.vtx(P(q[3].p), P(q[3].n), ub, v1, wb, 0);
    }
  }

  /**
   * A leaf card: centre c, in-plane axes ax (along u) and ay (along v), each of half-length given by their length.
   * Normals point from `from` (crown centre) through each corner, bent upward a little.
   */
  card(c: V3, ax: THREE.Vector3, ay: THREE.Vector3, rect: readonly [number, number, number, number], from: V3, H: number, up = 0.35) {
    const C = new THREE.Vector3(...c), F = new THREE.Vector3(...from);
    const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const pts = corners.map(([a, b]) => C.clone().addScaledVector(ax, a).addScaledVector(ay, b));
    const nrm = pts.map((p) => p.clone().sub(F).normalize().add(new THREE.Vector3(0, up, 0)).normalize());
    const [u0, v0, u1, v1] = rect;
    const uvs: [number, number][] = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
    for (const k of [0, 1, 2, 0, 2, 3]) {
      const p = pts[k];
      this.vtx([p.x, p.y, p.z], [nrm[k].x, nrm[k].y, nrm[k].z], uvs[k][0], uvs[k][1], Math.max(0, p.y / H) ** 2, 1);
    }
  }

  /** A leaf clump: three crossed cards around a centre. */
  clump(c: V3, size: number, from: V3, H: number) {
    const yaw = this.r() * Math.PI;
    const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    const s = size;
    // roughly horizontal card (most visible from an RTS camera), tilted a little
    const tilt = (this.r() - 0.5) * 0.6;
    this.card(c, v(Math.cos(yaw) * s, tilt * s, Math.sin(yaw) * s), v(-Math.sin(yaw) * s, (this.r() - 0.5) * 0.4 * s, Math.cos(yaw) * s), ATLAS.leaf, from, H);
    // two upright cards
    for (let k = 0; k < 2; k++) {
      const a = yaw + k * Math.PI / 2 + 0.4;
      this.card(c, v(Math.cos(a) * s, 0, Math.sin(a) * s), v(0, s * 0.85, 0), ATLAS.leaf, from, H);
    }
  }

  /** Opaque inner crown volume: a jittered ellipsoid (icosphere) with outward normals, foliage-mapped. */
  blob(c: V3, rad: V3, detail: number, H: number) {
    const g = new THREE.IcosahedronGeometry(1, detail);
    const p = g.getAttribute('position');
    const jit = new Map<string, number>();
    const [u0, v0, u1, v1] = ATLAS.mass;
    const out: { p: V3; n: V3; u: number; v: number }[] = [];
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k), y = p.getY(k), z = p.getZ(k);
      const key = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
      if (!jit.has(key)) jit.set(key, 0.82 + this.r() * 0.3);
      const j = jit.get(key)! * (y < -0.5 ? 0.8 : 1);
      const P: V3 = [c[0] + x * rad[0] * j, c[1] + y * rad[1] * j, c[2] + z * rad[2] * j];
      const n = new THREE.Vector3(x, y + 0.25, z).normalize();
      out.push({ p: P, n: [n.x, n.y, n.z], u: u0 + (u1 - u0) * (0.5 + 0.5 * (x + z) * 0.7), v: v0 + (v1 - v0) * (0.5 + 0.5 * y) });
    }
    for (const o of out) this.vtx(o.p, o.n, o.u, o.v, Math.max(0, o.p[1] / H) ** 2, 1);
    g.dispose();
  }

  /** Opaque cone (conifer inner volume), open at the bottom. */
  cone(y0: number, y1: number, r: number, seg: number, H: number) {
    const [u0, v0, u1, v1] = ATLAS.mass;
    for (let k = 0; k < seg; k++) {
      const a0 = (k / seg) * Math.PI * 2, a1 = ((k + 1) / seg) * Math.PI * 2;
      const s = r / (y1 - y0);
      const n = (a: number) => new THREE.Vector3(Math.cos(a), s + 0.3, Math.sin(a)).normalize();
      const n0 = n(a0), n1 = n(a1), nt = n((a0 + a1) / 2);
      const wb = Math.max(0, y0 / H) ** 2;
      this.vtx([Math.cos(a0) * r, y0, Math.sin(a0) * r], [n0.x, n0.y, n0.z], u0 + (u1 - u0) * k / seg, v0, wb, 1);
      this.vtx([0, y1, 0], [nt.x, nt.y, nt.z], u0 + (u1 - u0) * (k + 0.5) / seg, v1, 1, 1);
      this.vtx([Math.cos(a1) * r, y0, Math.sin(a1) * r], [n1.x, n1.y, n1.z], u0 + (u1 - u0) * (k + 1) / seg, v0, wb, 1);
    }
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aLeaf', new THREE.Float32BufferAttribute(this.leaf, 2));
    g.computeBoundingSphere();
    return g;
  }
}

export function broadleaf(far: boolean, seed = 7) {
  const b = new TB(seed);
  const H = 7.5;
  const crown: V3 = [0, 4.3, 0];
  b.trunk([0, -0.3, 0], [0, 3.0, 0], 0.3, 0.17, far ? 4 : 6, H);
  if (!far) {
    b.trunk([0, 2.2, 0], [1.2, 3.8, 0.3], 0.12, 0.05, 4, H);
    b.trunk([0, 2.5, 0], [-0.9, 4.0, -0.8], 0.11, 0.05, 4, H);
    b.blob(crown, [2.0, 1.6, 2.0], 1, H);
    const n = 11;
    for (let k = 0; k < n; k++) {
      // clumps spread over the upper part of the crown surface
      const a = (k / n) * Math.PI * 2 * 2.618 + b.r() * 0.5;
      const el = k === 0 ? Math.PI / 2 : -0.25 + b.r() * 1.2;
      const p: V3 = [crown[0] + Math.cos(a) * Math.cos(el) * 2.1, crown[1] + Math.sin(el) * 1.6, crown[2] + Math.sin(a) * Math.cos(el) * 2.1];
      b.clump(p, 1.2 + b.r() * 0.35, crown, H);
    }
  } else {
    b.blob(crown, [2.2, 1.7, 2.2], 0, H);
    for (const p of [[0, 5.7, 0], [1.5, 4.6, 0.6], [-1.4, 4.7, -0.7], [0.2, 4.4, 1.6]] as V3[]) b.clump(p, 1.6, crown, H);
  }
  return b.build();
}

export function conifer(far: boolean, seed = 11) {
  const b = new TB(seed);
  const H = 10;
  if (far) {
    b.trunk([0, -0.3, 0], [0, 2.0, 0], 0.24, 0.2, 4, H);
    b.cone(1.6, H * 0.9, 1.0, 5, H); // fills the gaps between the few sprigs
  } else {
    // up close: a slim bark trunk to the top and just a thin dark core behind the boughs
    b.trunk([0, -0.3, 0], [0, H * 0.88, 0], 0.22, 0.03, 6, H);
    b.cone(2.4, H * 0.86, 0.42, 5, H);
  }
  if (!far) for (const a of [0.4, 0.4 + Math.PI / 2]) {
    // leader shoot: two crossed upright sprigs hide the end of the trunk
    b.card([0, H * 0.9, 0], new THREE.Vector3(0, 1.0, 0), new THREE.Vector3(Math.cos(a) * 0.6, 0, Math.sin(a) * 0.6), ATLAS.pine, [0, H * 0.85, 0], H, 0.5);
  }
  const tiers = far ? 4 : 12;
  for (let t = 0; t < tiers; t++) {
    const f = t / (tiers - 1);
    const y = 1.5 + f * (H - 2.3);
    const len = 3.0 * (1 - f) + 0.7;
    const n = far ? 4 : 6;
    const yaw0 = b.r() * Math.PI * 2;
    for (let k = 0; k < n; k++) {
      const a = yaw0 + (k / n) * Math.PI * 2 + (b.r() - 0.5) * 0.4;
      const dir = new THREE.Vector3(Math.cos(a), -0.3 - (1 - f) * 0.2, Math.sin(a)).normalize();
      const side = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a));
      const half = len / 2;
      // start a little inside the cone so the sprig grows out of the volume
      const c: V3 = [dir.x * half * 0.8, y + 0.3 + dir.y * half, dir.z * half * 0.8];
      b.card(c, dir.clone().multiplyScalar(half), side.clone().multiplyScalar(half * 0.85).add(new THREE.Vector3(0, half * 0.1, 0)), ATLAS.pine, [0, y, 0], H, 0.5);
    }
  }
  return b.build();
}

/** Foliage material: alpha-tested (alpha to coverage with MSAA), per-instance tint, wind sway, no normal flip on back faces. */
export function treeMaterial(leaves: THREE.Texture, time: { value: number }, uWx: { value: number }) {
  const m = new THREE.MeshStandardMaterial({ map: leaves, alphaTest: 0.42, side: THREE.DoubleSide, alphaToCoverage: true, roughness: 0.85, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = time;
    sh.uniforms.uWx = uWx;
    sh.vertexShader = 'attribute vec2 aLeaf;\nattribute vec3 iColor;\nuniform float uTime;\nvarying vec3 vTint;\n' + sh.vertexShader
      .replace('#include <begin_vertex>', `#include <begin_vertex>
  {
    vec3 ip = vec3(instanceMatrix[3][0], 0.0, instanceMatrix[3][2]);
    float ph = ip.x * 0.11 + ip.z * 0.07;
    float gust = 0.6 + 0.4 * sin(uTime * 0.9 + ip.x * 0.02 + ip.z * 0.015);
    vec2 sway = vec2(sin(uTime * 1.4 + ph), cos(uTime * 1.1 + ph * 1.3)) * 0.18 * gust;
    float flutter = sin(uTime * 7.0 + position.x * 3.0 + position.y * 2.0 + ph * 5.0) * 0.05 * aLeaf.y;
    transformed.xz += (sway + vec2(0.25, 0.12) * gust) * aLeaf.x;
    transformed.y += flutter;
  }`)
      .replace('#include <color_vertex>', '#include <color_vertex>\n vTint = mix(vec3(1.0), iColor, aLeaf.y);');
    sh.fragmentShader = 'varying vec3 vTint;\nuniform float uWx;\n' + sh.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
 diffuseColor.rgb *= vTint;
 // damp grey morning: darker, less saturated foliage
 diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11))) * vec3(1.08, 1.0, 0.82), 0.22 + 0.12 * uWx) * (1.0 - 0.25 * uWx);`)
      .replace('#include <normal_fragment_begin>', `
  float faceDirection = gl_FrontFacing ? 1.0 : -1.0;
  vec3 normal = normalize(vNormal);
  vec3 nonPerturbedNormal = normal;`)
      // a touch of light through the leaves where the sun is behind them
      .replace('#include <opaque_fragment>', `
  outgoingLight += diffuseColor.rgb * 0.12 * vTint;
  #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => 'realistic-tree';
  return m;
}
