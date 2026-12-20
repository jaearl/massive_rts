import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BUILDING_STATS, HALF, TEAM_COLORS, UNIT_TYPE_COUNT } from '../core/config';
import type { Building, Sim } from '../core/sim';
import type { Soldiers } from '../core/soldiers';

/**
 * Battlefield dressing that works per battalion (never per soldier), so it stays cheap at 20k units:
 *  - banners: one standard per battalion, emblem by unit type, gold trim once ranked, leans as the battalion breaks
 *  - dust: marching columns kick up dust, melee lines throw dust and sparks, damaged buildings smoke
 *  - wear: a ground texture that remembers traffic (roads), fighting (churned mud) and fire (scorch, craters)
 *  - war table: zoomed far out, the map turns to parchment and battalions become tokens with painted order arrows
 */

export interface CamInfo { x: number; z: number; dist: number; yaw: number; }

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Camera distances over which the view turns into the war table (a page may change them before starting). */
export const TABLE_ZOOM = { from: 380, to: 560 };

// ------------------------------------------------------------------ ground wear

const WEAR_N = 512;

/** Shared uniforms for the ground material: the wear texture and the war-table blend. */
export interface GroundUniforms { uWear: { value: THREE.Texture }; uWearExt: { value: number }; uTable: { value: number }; }

class Wear {
  readonly acc = new Float32Array(WEAR_N * WEAR_N * 3); // r = trodden, g = churned/bloody, b = scorched
  readonly tex: THREE.DataTexture;
  private data = new Uint8Array(WEAR_N * WEAR_N * 4);
  private dirty = false;
  private x0 = WEAR_N; private x1 = -1; private z0 = WEAR_N; private z1 = -1;
  private texel = (HALF * 2) / WEAR_N;

  constructor() {
    this.tex = new THREE.DataTexture(this.data, WEAR_N, WEAR_N, THREE.RGBAFormat);
    this.tex.magFilter = THREE.LinearFilter;
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.needsUpdate = true;
  }

  /** Add `amt` to channel `ch` in a soft disc of radius r (metres). */
  stamp(ch: number, x: number, z: number, r: number, amt: number) {
    const s = this.texel, cx = (x + HALF) / s, cz = (z + HALF) / s, rr = Math.max(0.8, r / s);
    const i0 = Math.max(0, Math.floor(cx - rr)), i1 = Math.min(WEAR_N - 1, Math.ceil(cx + rr));
    const j0 = Math.max(0, Math.floor(cz - rr)), j1 = Math.min(WEAR_N - 1, Math.ceil(cz + rr));
    if (i0 > i1 || j0 > j1) return;
    const a = this.acc, inv = 1 / (rr * rr);
    for (let j = j0; j <= j1; j++) {
      const dz = j + 0.5 - cz;
      for (let i = i0; i <= i1; i++) {
        const dx = i + 0.5 - cx;
        const f = 1 - (dx * dx + dz * dz) * inv;
        if (f <= 0) continue;
        const o = (j * WEAR_N + i) * 3 + ch;
        a[o] = Math.min(1, a[o] + amt * f);
      }
    }
    this.dirty = true;
    if (i0 < this.x0) this.x0 = i0; if (i1 > this.x1) this.x1 = i1;
    if (j0 < this.z0) this.z0 = j0; if (j1 > this.z1) this.z1 = j1;
  }

  /** Slowly let grass grow back: unused roads fade over ~20 min, mud over ~8, scorch over ~40. */
  decay(seconds: number) {
    const kr = Math.pow(0.5, seconds / 700), kg = Math.pow(0.5, seconds / 300), kb = Math.pow(0.5, seconds / 1500);
    const a = this.acc;
    for (let o = 0; o < a.length; o += 3) { a[o] *= kr; a[o + 1] *= kg; a[o + 2] *= kb; }
    this.x0 = 0; this.z0 = 0; this.x1 = WEAR_N - 1; this.z1 = WEAR_N - 1; this.dirty = true;
  }

  upload() {
    if (!this.dirty) return;
    const a = this.acc, d = this.data;
    for (let j = this.z0; j <= this.z1; j++) {
      for (let i = this.x0; i <= this.x1; i++) {
        const k = j * WEAR_N + i;
        d[k * 4] = a[k * 3] * 255; d[k * 4 + 1] = a[k * 3 + 1] * 255; d[k * 4 + 2] = a[k * 3 + 2] * 255;
      }
    }
    this.tex.needsUpdate = true;
    this.dirty = false;
    this.x0 = WEAR_N; this.x1 = -1; this.z0 = WEAR_N; this.z1 = -1;
  }
}

/** Patch a ground material (Lambert, vertex coloured) to draw wear and the war-table parchment look. */
export function patchGround(mat: THREE.MeshLambertMaterial, u: GroundUniforms) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = 'varying vec3 vWP;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
  vec4 wpos = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
  wpos = instanceMatrix * wpos;
  #endif
  vWP = (modelMatrix * wpos).xyz;`);
    sh.fragmentShader = `varying vec3 vWP;
uniform sampler2D uWear; uniform float uWearExt; uniform float uTable;
float gHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float gNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(gHash(i), gHash(i + vec2(1.0, 0.0)), f.x), mix(gHash(i + vec2(0.0, 1.0)), gHash(i + vec2(1.0, 1.0)), f.x), f.y); }
` + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
  {
    float n = 0.6 * gNoise(vWP.xz * 0.35) + 0.4 * gNoise(vWP.xz * 1.3);
    vec2 wuv = (vWP.xz + uWearExt) / (2.0 * uWearExt);
    vec3 w = vec3(0.0);
    if (wuv.x > 0.0 && wuv.x < 1.0 && wuv.y > 0.0 && wuv.y < 1.0) w = texture2D(uWear, wuv).rgb;
    float road = smoothstep(0.08, 0.45, w.r + (n - 0.5) * 0.25);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.50, 0.41, 0.28) * (0.9 + 0.2 * n), road * 0.8);
    float mud = smoothstep(0.08, 0.55, w.g + (n - 0.5) * 0.3);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.26, 0.20, 0.13), mud * 0.75);
    float burn = smoothstep(0.06, 0.5, w.b + (n - 0.5) * 0.3);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.07, 0.06, 0.05), burn * 0.85);
    if (uTable > 0.0) {
      float lum = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
      vec3 parch = vec3(0.80, 0.70, 0.50) * (0.55 + 1.6 * lum);
      vec3 tc = mix(parch, diffuseColor.rgb * vec3(1.05, 0.95, 0.7), 0.3);
      float hc = vWP.y / 2.5;
      float line = 1.0 - min(abs(fract(hc + 0.5) - 0.5) / max(fwidth(hc), 1e-4), 1.0);
      tc = mix(tc, vec3(0.36, 0.25, 0.14), line * 0.45);
      tc *= 0.92 + 0.12 * gNoise(vWP.xz * 0.9);
      diffuseColor.rgb = mix(diffuseColor.rgb, tc, uTable);
    }
  }`);
  };
  mat.customProgramCacheKey = () => 'ground-wear';
}

// ------------------------------------------------------------------ particles

const PUFF_VS = `
attribute vec4 iPos; // xyz, size
attribute vec4 iCol; // rgb, alpha
varying vec2 vUv; varying vec4 vCol;
#include <fog_pars_vertex>
void main() {
  vUv = uv; vCol = iCol;
  vec4 mvPosition = modelViewMatrix * vec4(iPos.xyz, 1.0);
  mvPosition.xy += position.xy * iPos.w;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const PUFF_FS = `
varying vec2 vUv; varying vec4 vCol;
#include <fog_pars_fragment>
void main() {
  float r = length(vUv - 0.5) * 2.0;
  float a = (1.0 - smoothstep(0.25, 1.0, r)) * vCol.a;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vCol.rgb, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

/** Pool of camera-facing soft sprites (dust, smoke, sparks). Oldest are recycled when full. */
class Puffs {
  readonly mesh: THREE.Mesh;
  private st: Float32Array; // x y z vx vy vz age life s0 s1 a0 r g b drag
  private n = 0; private head = 0;
  private pos: THREE.InstancedBufferAttribute; private col: THREE.InstancedBufferAttribute;
  private geo: THREE.InstancedBufferGeometry;
  static S = 15;

  constructor(readonly max: number, additive: boolean) {
    this.st = new Float32Array(max * Puffs.S);
    const plane = new THREE.PlaneGeometry(1, 1);
    const g = new THREE.InstancedBufferGeometry();
    g.index = plane.index; g.setAttribute('position', plane.getAttribute('position')); g.setAttribute('uv', plane.getAttribute('uv'));
    this.pos = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.col = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('iPos', this.pos); g.setAttribute('iCol', this.col);
    g.instanceCount = 0;
    this.geo = g;
    const mat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      vertexShader: PUFF_VS, fragmentShader: PUFF_FS,
      transparent: true, depthWrite: false, fog: !additive,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 6 : 5;
  }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, s0: number, s1: number, a0: number, c: THREE.Color, drag = 0.6) {
    const k = this.n < this.max ? this.n++ : (this.head = (this.head + 1) % this.max);
    const o = k * Puffs.S, s = this.st;
    s[o] = x; s[o + 1] = y; s[o + 2] = z; s[o + 3] = vx; s[o + 4] = vy; s[o + 5] = vz;
    s[o + 6] = 0; s[o + 7] = life; s[o + 8] = s0; s[o + 9] = s1; s[o + 10] = a0;
    s[o + 11] = c.r; s[o + 12] = c.g; s[o + 13] = c.b; s[o + 14] = drag;
  }

  update(dt: number, gravity = 0) {
    const s = this.st, P = this.pos.array as Float32Array, C = this.col.array as Float32Array;
    let w = 0;
    for (let k = 0; k < this.n; k++) {
      const o = k * Puffs.S;
      if (s[o + 7] <= 0) continue;
      s[o + 6] += dt;
      const t = s[o + 6] / s[o + 7];
      if (t >= 1) { s[o + 7] = 0; continue; }
      const dr = Math.exp(-s[o + 14] * dt);
      s[o + 3] *= dr; s[o + 5] *= dr; s[o + 4] = s[o + 4] * dr - gravity * dt;
      s[o] += s[o + 3] * dt; s[o + 1] += s[o + 4] * dt; s[o + 2] += s[o + 5] * dt;
      const q = w * 4;
      P[q] = s[o]; P[q + 1] = s[o + 1]; P[q + 2] = s[o + 2];
      P[q + 3] = s[o + 8] + (s[o + 9] - s[o + 8]) * Math.sqrt(t);
      C[q] = s[o + 11]; C[q + 1] = s[o + 12]; C[q + 2] = s[o + 13];
      C[q + 3] = s[o + 10] * Math.min(1, t * 6) * (1 - t) * (1 - t);
      w++;
    }
    this.geo.instanceCount = w;
    this.pos.needsUpdate = true; this.col.needsUpdate = true;
  }
}

// ------------------------------------------------------------------ banners

const BANNER_VS = `
attribute float part;
attribute vec3 iColor;
attribute vec4 iAnim; // phase, lean, emblem cell, ranked
uniform float uTime;
varying vec2 vUv; varying float vPart; varying vec3 vCol; varying vec4 vA; varying float vShade;
#include <fog_pars_vertex>
void main() {
  vec3 p = position;
  float wv = 0.0;
  if (part > 0.5) {
    float free = 1.0 - uv.y;
    wv = sin(uTime * 3.2 + iAnim.x + uv.x * 2.4 + free * 2.8);
    p.z += wv * 0.32 * (0.25 + free);
    p.x += sin(uTime * 2.1 + iAnim.x) * 0.12 * free;
  }
  float c = cos(iAnim.y), s = sin(iAnim.y);
  p = vec3(p.x * c - p.y * s, p.x * s + p.y * c, p.z);
  vUv = uv; vPart = part; vCol = iColor; vA = iAnim;
  vShade = part > 0.5 ? 0.82 + 0.18 * wv : 1.0;
  vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const BANNER_FS = `
uniform sampler2D uAtlas;
varying vec2 vUv; varying float vPart; varying vec3 vCol; varying vec4 vA; varying float vShade;
#include <fog_pars_fragment>
void main() {
  vec3 col;
  if (vPart < 0.5) col = vec3(0.13, 0.08, 0.04);
  else {
    vec4 t = texture2D(uAtlas, vec2((vA.z + vUv.x) / ${UNIT_TYPE_COUNT}.0, vUv.y));
    if (t.b < 0.5) discard;
    col = mix(vCol, vec3(0.92, 0.86, 0.70), t.r);
    vec3 trim = vA.w > 0.5 ? vec3(0.95, 0.68, 0.18) : vCol * 0.35;
    col = mix(col, trim, t.g * (1.0 - t.r));
  }
  gl_FragColor = vec4(col * vShade, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

const POLE = 7.5;
/** Banners grow with zoom so they stay readable from far out. */
export const bannerScale = (dist: number) => Math.min(4, Math.max(1.2, dist / 130));
/** Height above the ground of a banner's top, plus the war-table token under it. */
export const bannerTop = (dist: number) => (POLE + 1) * bannerScale(dist) + 2 * bannerScale(dist) * smooth(TABLE_ZOOM.from, TABLE_ZOOM.to, dist);

function bannerGeometry() {
  const tag = (g: THREE.BufferGeometry, part: number) => {
    const n = g.getAttribute('position').count;
    g.setAttribute('part', new THREE.Float32BufferAttribute(new Float32Array(n).fill(part), 1));
    return g;
  };
  const pole = tag(new THREE.BoxGeometry(0.2, POLE, 0.2).translate(0, POLE / 2, 0), 0);
  const bar = tag(new THREE.BoxGeometry(2.4, 0.14, 0.14).translate(0, POLE - 0.25, 0), 0);
  const tip = tag(new THREE.ConeGeometry(0.22, 0.6, 4).toNonIndexed().translate(0, POLE + 0.3, 0), 0);
  const cloth = tag(new THREE.PlaneGeometry(2.1, 3, 4, 8).translate(0, POLE - 0.35 - 1.5, 0.12), 1);
  const parts = [pole, bar, cloth].map((g) => g.toNonIndexed());
  return mergeGeometries([...parts, tip]);
}

/** One atlas cell per unit type: R = emblem, G = border trim, B = cloth shape (swallowtail). */
function emblemAtlas() {
  const W = 64, H = 96, cv = document.createElement('canvas');
  cv.width = W * UNIT_TYPE_COUNT; cv.height = H;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#000'; g.fillRect(0, 0, cv.width, H);
  g.globalCompositeOperation = 'lighter';
  g.lineCap = 'round'; g.lineJoin = 'round';
  for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
    g.save();
    g.translate(ty * W, 0);
    const shape = () => { g.beginPath(); g.moveTo(1, 0); g.lineTo(W - 1, 0); g.lineTo(W - 1, H); g.lineTo(W / 2, H - 20); g.lineTo(1, H); g.closePath(); };
    shape(); g.fillStyle = '#0000ff'; g.fill();
    g.save(); shape(); g.clip(); g.strokeStyle = '#00ff00'; g.lineWidth = 11; g.stroke(); g.restore();
    g.strokeStyle = '#ff0000'; g.fillStyle = '#ff0000'; g.lineWidth = 6;
    const line = (a: number, b: number, c: number, d: number) => { g.beginPath(); g.moveTo(a, b); g.lineTo(c, d); g.stroke(); };
    if (ty === 0) { // pike
      line(32, 22, 32, 70);
      g.beginPath(); g.moveTo(32, 10); g.lineTo(24, 26); g.lineTo(40, 26); g.closePath(); g.fill();
    } else if (ty === 1) { // crossed swords
      line(18, 20, 46, 62); line(46, 20, 18, 62);
      g.lineWidth = 5; line(18, 54, 30, 60); line(46, 54, 34, 60);
    } else if (ty === 2) { // bow and arrow
      g.beginPath(); g.arc(20, 42, 24, -1.15, 1.15); g.stroke();
      g.lineWidth = 2; line(29, 20, 29, 64);
      g.lineWidth = 4; line(14, 42, 50, 42);
      g.beginPath(); g.moveTo(54, 42); g.lineTo(45, 36); g.lineTo(45, 48); g.closePath(); g.fill();
    } else if (ty === 3) { // horseshoe
      g.lineWidth = 9; g.beginPath(); g.arc(32, 44, 15, Math.PI * 0.72, Math.PI * 2.28); g.stroke();
    } else { // catapult stone
      g.beginPath(); g.arc(36, 40, 12, 0, Math.PI * 2); g.fill();
      g.lineWidth = 4; line(12, 30, 20, 34); line(10, 42, 19, 42); line(12, 54, 20, 50);
    }
    g.restore();
  }
  const t = new THREE.CanvasTexture(cv);
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.anisotropy = 4;
  return t;
}

// ------------------------------------------------------------------ the effects layer

interface BatVis { x: number; z: number; ang: number; max: number; phase: number; seen: boolean; }

const MAX_BANNERS = 1500;
const MAX_ARROWS = 500;
const ARROW_SEG = 14;

export class Effects {
  readonly group = new THREE.Group();
  readonly ground: GroundUniforms;
  /** 0 = normal view, 1 = fully the war-table map. */
  table = 0;
  private wear = new Wear();
  private dust = new Puffs(6000, false);
  private sparks = new Puffs(1500, true);
  private banners: THREE.InstancedMesh;
  private bannerMat: THREE.ShaderMaterial;
  private bCol: THREE.InstancedBufferAttribute;
  private bAnim: THREE.InstancedBufferAttribute;
  private tokens: THREE.InstancedMesh;
  private arrowMesh: THREE.Mesh;
  private arrowPos: Float32Array; private arrowCol: Float32Array;
  private vis = new Map<number, BatVis>();
  private bldAlive = new Set<Building>();
  private lastSim = -1;
  private stampAcc = 0;
  private decayAcc = 0;
  private time = 0;
  private teamCol = TEAM_COLORS.map((c) => new THREE.Color(c));
  private teamSel = TEAM_COLORS.map((c) => new THREE.Color(c).lerp(new THREE.Color(1, 1, 0.75), 0.5));
  private cDust = new THREE.Color(0xb7a27c);
  private cMud = new THREE.Color(0x7d6a4c);
  private cSmoke = new THREE.Color(0x3c3833);
  private cSpark = new THREE.Color(0xffc070);
  private cAttack = new THREE.Color(0x9c2418);
  private tmpC = new THREE.Color();
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private sc = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);

  constructor(private sim: Sim, private view: Soldiers, private heightAt: (x: number, z: number) => number) {
    this.ground = { uWear: { value: this.wear.tex }, uWearExt: { value: HALF }, uTable: { value: 0 } };

    const geo = bannerGeometry();
    this.bCol = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BANNERS * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.bAnim = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BANNERS * 4), 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iColor', this.bCol);
    geo.setAttribute('iAnim', this.bAnim);
    const uniforms = THREE.UniformsUtils.clone(THREE.UniformsLib.fog) as Record<string, THREE.IUniform>;
    uniforms.uTime = { value: 0 };
    uniforms.uAtlas = { value: emblemAtlas() };
    this.bannerMat = new THREE.ShaderMaterial({ uniforms, vertexShader: BANNER_VS, fragmentShader: BANNER_FS, fog: true, side: THREE.DoubleSide });
    this.banners = new THREE.InstancedMesh(geo, this.bannerMat, MAX_BANNERS);
    this.banners.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.banners.frustumCulled = false;
    this.banners.count = 0;

    this.tokens = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
      new THREE.MeshLambertMaterial({ color: 0xffffff }), MAX_BANNERS);
    this.tokens.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tokens.setColorAt(0, this.tmpC.set(1, 1, 1));
    this.tokens.frustumCulled = false;
    this.tokens.count = 0;
    this.tokens.castShadow = true;

    const nv = MAX_ARROWS * (ARROW_SEG * 6 + 3);
    this.arrowPos = new Float32Array(nv * 3);
    this.arrowCol = new Float32Array(nv * 3);
    const ag = new THREE.BufferGeometry();
    ag.setAttribute('position', new THREE.BufferAttribute(this.arrowPos, 3).setUsage(THREE.DynamicDrawUsage));
    ag.setAttribute('color', new THREE.BufferAttribute(this.arrowCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.arrowMesh = new THREE.Mesh(ag, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide }));
    this.arrowMesh.frustumCulled = false;
    this.arrowMesh.renderOrder = 8;

    this.group.add(this.banners, this.tokens, this.dust.mesh, this.sparks.mesh, this.arrowMesh);
  }

  /** Call once per frame before the soldier view's death list is consumed. */
  update(frameDt: number, cam: CamInfo) {
    const w = this.sim, s = this.view, R = Math.random;
    const gdt = this.lastSim < 0 ? 0 : Math.max(0, Math.min(0.5, w.time - this.lastSim));
    this.lastSim = w.time;
    this.time += frameDt;
    this.table = smooth(TABLE_ZOOM.from, TABLE_ZOOM.to, cam.dist);
    this.ground.uTable.value = this.table;
    const k = this.table;

    // ---- smoothed battalion frames (sim runs at 20 Hz; banners and tokens move at frame rate)
    const kp = 1 - Math.exp(-frameDt * 8);
    for (const v of this.vis.values()) v.seen = false;
    for (const b of w.batList) {
      if (!b.count) continue;
      const cx = b.ax - b.dx * b.depth / 2, cz = b.az - b.dz * b.depth / 2, ang = Math.atan2(b.dx, b.dz);
      let v = this.vis.get(b.id);
      if (!v) { v = { x: cx, z: cz, ang, max: b.count, phase: R() * 6.28, seen: true }; this.vis.set(b.id, v); }
      if (Math.abs(cx - v.x) + Math.abs(cz - v.z) > 40) { v.x = cx; v.z = cz; }
      v.x += (cx - v.x) * kp; v.z += (cz - v.z) * kp;
      let da = ang - v.ang; da = Math.atan2(Math.sin(da), Math.cos(da));
      v.ang += da * kp;
      v.max = Math.max(v.max, b.count);
      v.seen = true;
    }
    for (const [id, v] of this.vis) if (!v.seen) this.vis.delete(id);

    // ---- ground wear + dust emission (game time, so pause freezes it)
    if (gdt > 0) this.emit(gdt);
    this.stampAcc += gdt;
    if (this.stampAcc >= 0.5) { this.stampWear(this.stampAcc); this.stampAcc = 0; }
    this.decayAcc += gdt;
    if (this.decayAcc >= 5) { this.wear.decay(this.decayAcc); this.decayAcc = 0; }
    this.wear.upload();
    this.dust.update(gdt);
    this.sparks.update(gdt, 9);

    // ---- banners and war-table tokens
    this.bannerMat.uniforms.uTime.value = this.time;
    const bs = bannerScale(cam.dist);
    const marr = this.banners.instanceMatrix.array as Float32Array;
    const BC = this.bCol.array as Float32Array, BA = this.bAnim.array as Float32Array;
    const yaw = cam.yaw, cy = Math.cos(yaw), sy = Math.sin(yaw);
    const tokH = 2 * bs * k;
    let n = 0, nt = 0;
    for (const b of w.batList) {
      if (!b.count || n >= MAX_BANNERS) continue;
      const v = this.vis.get(b.id)!;
      const gy = this.heightAt(v.x, v.z) + (b.aloft ? 6 : 0);
      if (k > 0.01) {
        // token: a wooden block the size of the formation, in team colour
        this.q.setFromAxisAngle(this.up, v.ang);
        this.sc.set(Math.max(4, b.frontage), Math.max(0.05, tokH), Math.max(4, b.depth));
        this.m4.compose(this.v.set(v.x, gy, v.z), this.q, this.sc);
        this.tokens.setMatrixAt(nt, this.m4);
        const c = (b.selected ? this.teamSel : this.teamCol)[b.team];
        this.tokens.setColorAt(nt, this.tmpC.copy(c).multiplyScalar(0.85));
        nt++;
      }
      // standard: leans over as the battalion is cut down, shakes in melee
      const frac = b.count / v.max;
      let lean = frac < 0.4 ? (0.4 - frac) * 1.6 : 0;
      if (b.melee >= 0) lean += Math.sin(this.time * 7 + v.phase) * 0.06;
      const o = n * 16, sc = bs;
      marr[o] = cy * sc; marr[o + 1] = 0; marr[o + 2] = -sy * sc; marr[o + 3] = 0;
      marr[o + 4] = 0; marr[o + 5] = sc; marr[o + 6] = 0; marr[o + 7] = 0;
      marr[o + 8] = sy * sc; marr[o + 9] = 0; marr[o + 10] = cy * sc; marr[o + 11] = 0;
      marr[o + 12] = v.x; marr[o + 13] = gy + tokH; marr[o + 14] = v.z; marr[o + 15] = 1;
      const c = (b.selected ? this.teamSel : this.teamCol)[b.team];
      BC[n * 3] = c.r; BC[n * 3 + 1] = c.g; BC[n * 3 + 2] = c.b;
      BA[n * 4] = v.phase; BA[n * 4 + 1] = lean; BA[n * 4 + 2] = b.type; BA[n * 4 + 3] = b.rank > 0 ? 1 : 0;
      n++;
    }
    this.banners.count = n;
    this.banners.instanceMatrix.needsUpdate = true;
    this.bCol.needsUpdate = true; this.bAnim.needsUpdate = true;
    this.tokens.count = nt;
    this.tokens.visible = nt > 0;
    this.tokens.instanceMatrix.needsUpdate = true;
    if (this.tokens.instanceColor) this.tokens.instanceColor.needsUpdate = true;

    this.drawArrows(k, bs);
    return k;
  }

  private emit(dt: number) {
    const w = this.sim, R = Math.random;
    for (const b of w.batList) {
      if (!b.count) continue;
      const v = this.vis.get(b.id);
      if (!v) continue;
      const fx = Math.sin(v.ang), fz = Math.cos(v.ang), rx = -fz, rz = fx;
      const half = b.depth / 2, hw = b.frontage / 2;
      if (b.moving && !b.aloft) {
        // dust rises from the whole column, heaviest at the rear; horses kick up far more
        const cav = b.type === 3;
        const rate = (b.frontage / 5 + Math.sqrt(b.count) * 0.25) * (cav ? 3 : 1);
        let m = rate * dt;
        while (m > 0) {
          if (m < 1 && R() > m) break;
          m--;
          const along = -half * (0.2 + R() * 1.0), side = (R() - 0.5) * 2 * hw;
          const x = v.x + fx * along + rx * side, z = v.z + fz * along + rz * side;
          this.dust.emit(x, this.heightAt(x, z) + 0.6, z, (R() - 0.5) * 0.8 - fx * 0.4, 0.35 + R() * 0.4, (R() - 0.5) * 0.8 - fz * 0.4,
            2.6 + R() * 2.2, 1.6, 5.5 + R() * 3, cav ? 0.32 : 0.22, this.cDust);
        }
      }
      if (b.melee >= 0) {
        // the clash line: churned dust and the odd spark along the front rank
        const fx0 = v.x + fx * half, fz0 = v.z + fz * half;
        const up = b.aloft ? 6 : 0;
        let m = up ? 0 : (2 + hw * 0.25) * dt;
        while (m > 0) {
          if (m < 1 && R() > m) break;
          m--;
          const side = (R() - 0.5) * 2 * hw, x = fx0 + rx * side, z = fz0 + rz * side;
          this.dust.emit(x, this.heightAt(x, z) + 0.8, z, (R() - 0.5), 0.5 + R() * 0.5, (R() - 0.5), 2 + R() * 1.5, 2, 6, 0.3, this.cMud);
        }
        m = (4 + hw * 0.6) * dt;
        while (m > 0) {
          if (m < 1 && R() > m) break;
          m--;
          const side = (R() - 0.5) * 2 * hw, x = fx0 + rx * side, z = fz0 + rz * side;
          this.sparks.emit(x, this.heightAt(x, z) + up + 1.2 + R() * 0.6, z, (R() - 0.5) * 5, 2 + R() * 3, (R() - 0.5) * 5, 0.25 + R() * 0.2, 0.35, 0.15, 1.6, this.cSpark, 1.5);
        }
      }
    }
    // damaged buildings smoke; destroyed ones collapse in a cloud and leave a scorch mark
    for (const bd of w.buildings) {
      const r = BUILDING_STATS[bd.type].radius;
      if (bd.alive) {
        this.bldAlive.add(bd);
        if (bd.done && bd.hp < bd.maxHp * 0.5 && R() < dt * (2 + 6 * (1 - bd.hp / bd.maxHp))) {
          const x = bd.x + (R() - 0.5) * r, z = bd.z + (R() - 0.5) * r;
          this.dust.emit(x, this.heightAt(x, z) + r * 1.2, z, 0.6 + R() * 0.4, 2.2 + R(), 0.3, 6 + R() * 3, 2, 9, 0.5, this.cSmoke, 0.15);
        }
      } else if (this.bldAlive.delete(bd)) {
        this.wear.stamp(2, bd.x, bd.z, r * 2.4, 1);
        for (let i = 0; i < 30; i++) {
          const a = R() * 6.28, d = R() * r;
          const x = bd.x + Math.cos(a) * d, z = bd.z + Math.sin(a) * d;
          this.dust.emit(x, this.heightAt(x, z) + 1, z, Math.cos(a) * 3, 1 + R() * 2, Math.sin(a) * 3, 3 + R() * 3, 3, 11, 0.45, i % 3 ? this.cDust : this.cSmoke, 0.8);
        }
      }
    }
    // catapult strikes: a burst of dirt and a small crater
    const im = this.view.impacts;
    for (let i = 0; i < im.length; i += 2) {
      const x = im[i], z = im[i + 1], y = this.heightAt(x, z);
      this.wear.stamp(2, x, z, 2.2, 0.5);
      for (let j = 0; j < 7; j++) {
        const a = R() * 6.28;
        this.dust.emit(x, y + 0.5, z, Math.cos(a) * 2.5, 2 + R() * 2.5, Math.sin(a) * 2.5, 1.5 + R(), 1, 4.5, 0.45, this.cMud, 1.2);
      }
    }
    im.length = 0;
  }

  private stampWear(dt: number) {
    const w = this.sim, wear = this.wear, f = dt / 0.5;
    for (const b of w.batList) {
      if (!b.count) continue;
      const v = this.vis.get(b.id);
      if (!v) continue;
      if (b.moving && !b.aloft) {
        // repeated marching wears a road; a big battalion wears more than a small one
        const r = Math.max(2.5, Math.min(14, Math.min(b.frontage, b.depth) * 0.5));
        wear.stamp(0, v.x, v.z, r, 0.015 * f * Math.min(2, Math.max(0.5, b.count / 80)));
      }
      if (b.melee >= 0) {
        const fx = Math.sin(v.ang), fz = Math.cos(v.ang);
        wear.stamp(1, v.x + fx * b.depth / 2, v.z + fz * b.depth / 2, Math.max(3, b.frontage * 0.45), 0.03 * f);
      }
    }
    for (const bd of w.builders) {
      if (bd.alive && (bd.state === 'walk' || bd.state === 'build')) wear.stamp(0, bd.x, bd.z, 1.6, (bd.state === 'walk' ? 0.03 : 0.015) * f);
    }
    for (const d of this.view.deaths) wear.stamp(1, d.x, d.z, 1.6, 0.06);
  }

  /** Painted order arrows on the war table: own battalions only, curved like a quill stroke. */
  private drawArrows(k: number, bs: number) {
    const mesh = this.arrowMesh;
    mesh.visible = k > 0.02;
    if (!mesh.visible) return;
    (mesh.material as THREE.MeshBasicMaterial).opacity = k * 0.85;
    const P = this.arrowPos, C = this.arrowCol;
    let nv = 0, na = 0;
    const put = (x: number, z: number, c: THREE.Color) => {
      const o = nv * 3;
      P[o] = x; P[o + 1] = this.heightAt(x, z) + 2.5 * bs * k + 0.5; P[o + 2] = z;
      C[o] = c.r; C[o + 1] = c.g; C[o + 2] = c.b; nv++;
    };
    // battalions that share an order (same start area, same destination area) get one arrow, sized by their numbers
    const groups: { sx: number; sz: number; ex: number; ez: number; n: number; atk: number }[] = [];
    for (const b of this.sim.batList) {
      if (!b.count || b.team !== 0 || b.mode === 'idle') continue;
      const v = this.vis.get(b.id);
      if (!v) continue;
      const ex = b.ox - b.odx * b.depth / 2, ez = b.oz - b.odz * b.depth / 2;
      if (Math.hypot(ex - v.x, ez - v.z) < 25) continue;
      const n = b.count;
      let g = groups.find((q) => Math.hypot(q.sx / q.n - v.x, q.sz / q.n - v.z) < 90 && Math.hypot(q.ex / q.n - ex, q.ez / q.n - ez) < 90);
      if (!g) { g = { sx: 0, sz: 0, ex: 0, ez: 0, n: 0, atk: 0 }; groups.push(g); }
      g.sx += v.x * n; g.sz += v.z * n; g.ex += ex * n; g.ez += ez * n; g.n += n;
      if (b.mode === 'attack') g.atk += n;
    }
    for (const g of groups) {
      if (na >= MAX_ARROWS) break;
      const gx = g.sx / g.n, gz = g.sz / g.n, ex = g.ex / g.n, ez = g.ez / g.n;
      const dx = ex - gx, dz = ez - gz, L = Math.hypot(dx, dz);
      if (L < 30) continue;
      const ux = dx / L, uz = dz / L, px = -uz, pz = ux;
      const wid = bs * (0.8 + Math.min(1.6, Math.sqrt(g.n) / 35));
      const bend = L * 0.12;
      const c = g.atk * 2 > g.n ? this.cAttack : this.tmpC.copy(this.teamCol[0]).multiplyScalar(0.55);
      const sx = gx + ux * Math.min(L * 0.25, 20), sz = gz + uz * Math.min(L * 0.25, 20);
      const hl = Math.min(L * 0.35, 3.2 * wid);
      const tx = ex - ux * hl, tz = ez - uz * hl;
      const mx = (sx + tx) / 2 + px * bend, mz = (sz + tz) / 2 + pz * bend;
      const pt = (t: number) => {
        const a = (1 - t) * (1 - t), m = 2 * (1 - t) * t, e = t * t;
        return [a * sx + m * mx + e * tx, a * sz + m * mz + e * tz];
      };
      let [ax, az] = pt(0);
      for (let i = 1; i <= ARROW_SEG; i++) {
        const t0 = (i - 1) / ARROW_SEG, t1 = i / ARROW_SEG;
        const [bx, bz] = pt(t1);
        const sdx = bx - ax, sdz = bz - az, sl = Math.hypot(sdx, sdz) || 1;
        const nx = -sdz / sl, nz = sdx / sl;
        const w0 = wid * (0.3 + 0.7 * t0) / 2, w1 = wid * (0.3 + 0.7 * t1) / 2;
        put(ax + nx * w0, az + nz * w0, c); put(ax - nx * w0, az - nz * w0, c); put(bx + nx * w1, bz + nz * w1, c);
        put(bx + nx * w1, bz + nz * w1, c); put(ax - nx * w0, az - nz * w0, c); put(bx - nx * w1, bz - nz * w1, c);
        ax = bx; az = bz;
      }
      const hdx = ex - ax, hdz = ez - az, hlen = Math.hypot(hdx, hdz) || 1, hnx = -hdz / hlen, hnz = hdx / hlen;
      put(ax + hnx * wid * 1.2, az + hnz * wid * 1.2, c); put(ax - hnx * wid * 1.2, az - hnz * wid * 1.2, c); put(ex, ez, c);
      na++;
    }
    const g = mesh.geometry;
    g.setDrawRange(0, nv);
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
  }
}
