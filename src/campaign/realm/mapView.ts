// The campaign map: a painted parchment relief of Harrowmere with towns, forests and little armies marching across it.
import { CHURCH, WORKS } from './town';
import * as THREE from 'three';
import { UNIT_STATS } from '../../core/config';
import { fbm, rng } from '../../core/terrain';
import { ModelBuilder, teamMaterial, unitGeometry } from '../../render/models';
import type { Army, Campaign, Town } from './campaign';
import { BLUE, P2, RED, RH, RIVER, ROAD_LINES, RW } from './map';

export const BLUE_INK = 0x2f62b5, RED_INK = 0xb0352c, GREY_INK = 0xb59f6c;
export const ownerColor = (o: number) => (o === BLUE ? BLUE_INK : o === RED ? RED_INK : GREY_INK);

const FAR = 800, NEAR = 64;
export const mapZoom = (dist: number) => Math.log(FAR / dist) / Math.log(FAR / NEAR);
export const mapDist = (zoom: number) => Math.exp(Math.log(FAR) * (1 - zoom) + Math.log(NEAR) * zoom);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

const GROUND_VS = /* glsl */`
varying vec3 vP;
void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const GROUND_FS = /* glsl */`
#define RWF ${RW}.0
#define RHF ${RH}.0
varying vec3 vP;
uniform sampler2D uA; uniform sampler2D uB; uniform sampler2D uId; uniform sampler2D uRoad; uniform sampler2D uRiver; uniform vec4 uOwner[16]; uniform float uTime; uniform float uDist;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y); }
float fb(vec2 p) { return noise(p) * 0.5 + noise(p * 2.1 + 7.3) * 0.3 + noise(p * 4.3 + 1.7) * 0.2; }
vec2 uvOf(vec2 p) { return (p / 2.5 + 0.5) / vec2(401.0, 281.0); }
void main() {
  vec2 p = vP.xz, uv = uvOf(p);
  vec4 a = texture2D(uA, uv), b = texture2D(uB, (p + 0.5) / vec2(RWF, RHF));
  vec2 lv = vec2(p.x / RWF, 1.0 - p.y / RHF);
  a.a = (1.0 - texture2D(uRoad, lv).r) * 6.0; a.b = (1.0 - texture2D(uRiver, lv).r) * 10.0;
  float h = a.r, px = fwidth(p.x) + fwidth(p.y);
  vec2 e = vec2(1.0 / 401.0, 0.0), g = vec2(0.0, 1.0 / 281.0);
  vec3 N = normalize(vec3(texture2D(uA, uv - e).r - texture2D(uA, uv + e).r, 4.2, texture2D(uA, uv - g).r - texture2D(uA, uv + g).r));
  float n1 = fb(p * 0.035), n2 = fb(p * 0.16 + 3.0), n3 = fb(p * 0.9);
  // crags: broken ridges on the high ground
  float crag = smoothstep(12.0, 28.0, h);
  if (crag > 0.0) { vec2 cp = p * 0.11 + n2; float r0 = abs(fb(cp) - 0.5), rx = abs(fb(cp + vec2(0.12, 0.0)) - 0.5), rz = abs(fb(cp + vec2(0.0, 0.12)) - 0.5); N = normalize(N + vec3(rx - r0, 0.0, rz - r0) * 7.0 * crag); }
  vec3 ink = vec3(0.23, 0.15, 0.085);
  vec3 parch = vec3(0.80, 0.69, 0.47) * (0.9 + 0.2 * n1) * (0.95 + 0.1 * n3);
  // washes: meadows, downs, bare heights
  float low = 1.0 - smoothstep(6.0, 17.0, h);
  vec3 c = mix(parch, vec3(0.55, 0.60, 0.30), (0.30 + 0.35 * n2) * low);
  c = mix(c, vec3(0.70, 0.55, 0.33), smoothstep(10.0, 20.0, h) * 0.6);
  c = mix(c, vec3(0.50, 0.42, 0.35), smoothstep(22.0, 42.0, h + n2 * 8.0) * 0.85);
  c = mix(c, vec3(0.92, 0.89, 0.82), smoothstep(44.0, 56.0, h + n2 * 9.0) * 0.8);
  c = mix(c, vec3(0.27, 0.36, 0.17), smoothstep(0.12, 0.7, a.g) * 0.72);
  // light from the north-west, and ink hatching on the far slopes
  float sh = dot(N, normalize(vec3(-0.55, 0.75, -0.5)));
  c *= mix(0.42, 1.0, clamp(sh / 0.75, 0.0, 1.15));
  float steep = smoothstep(0.25, 0.6, 1.0 - N.y) * smoothstep(0.55, 0.2, sh);
  float hatch = smoothstep(0.62, 0.8, abs(fract((p.x * 0.8 + p.y * 0.6 + n2 * 4.0) * 0.36) - 0.5) * 2.0);
  c = mix(c, ink, steep * hatch * 0.5 * smoothstep(2.2, 0.6, px));
  // contour lines
  float hc = h / 5.0, cl = 1.0 - min(abs(fract(hc + 0.5) - 0.5) / max(fwidth(hc), 1e-4), 1.0);
  c = mix(c, ink, cl * 0.13 * step(0.5, h));
  // whose land: a wash over the province, a strong band along the frontier
  vec4 id = texture2D(uId, (p + 0.5) / vec2(RWF, RHF)) * 255.0;
  vec4 o1 = uOwner[int(id.r + 0.5)], o2 = uOwner[int(id.g + 0.5)];
  float land = smoothstep(0.1, 0.8, h);
  float bd = b.r + (n3 - 0.5) * 0.5;
  bool front = o1.a != o2.a;
  float lum = dot(c, vec3(0.3, 0.59, 0.11));
  float own = step(0.5, o1.a);
  c = mix(c, o1.rgb * (0.45 + lum * 0.95), land * own * (0.17 + (front ? 0.5 * (1.0 - smoothstep(0.0, 13.0, bd)) : 0.0)));
  float line = 1.0 - smoothstep(0.0, 1.0, (bd - max(0.8, px * 0.7)) / max(px, 0.4));
  float dash = front ? 1.0 : step(0.5, fract((p.x + p.y) * 0.3)) * 0.22;
  c = mix(c, ink, line * land * dash * 0.75);
  // roads: pale dust between two ink lines
  float rw = max(1.0, px * 0.8), rd = a.a + (n3 - 0.5) * 0.25;
  c = mix(c, ink, (1.0 - smoothstep(rw + 0.35, rw + 0.35 + max(px, 0.35), rd)) * 0.65 * land);
  c = mix(c, vec3(0.86, 0.74, 0.50), 1.0 - smoothstep(rw - 0.2, rw + max(px, 0.2) * 0.6, rd));
  // water
  float shore = h - 0.35;
  float wet = 1.0 - smoothstep(-0.15, 0.15 + px * 0.05, shore);
  float rv = a.b + (n3 - 0.5) * 0.7;
  float rwid = 2.5, river = (1.0 - smoothstep(rwid, rwid + max(0.5, px), rv));
  c = mix(c, ink, (1.0 - smoothstep(rwid + 0.6, rwid + 0.6 + max(0.5, px), rv)) * 0.55);
  c = mix(c, ink, (1.0 - smoothstep(0.0, 0.8, abs(shore) / max(fwidth(h), 0.03))) * 0.5);
  vec3 wat = mix(vec3(0.36, 0.50, 0.52), vec3(0.24, 0.37, 0.43), smoothstep(0.0, -5.0, h)) * (0.94 + 0.12 * n1);
  float rings = smoothstep(0.75, 0.95, sin(h * 5.5 + uTime * 0.5 + n2 * 2.0)) * smoothstep(-5.0, -0.3, h) * 0.35;
  wat = mix(wat, vec3(0.75, 0.80, 0.74), rings);
  vec3 rwat = vec3(0.33, 0.47, 0.50) * (0.95 + 0.12 * sin(p.y * 0.5 - uTime * 1.6));
  c = mix(c, rwat, river);
  c = mix(c, wat, wet);
  // bridges where roads meet the river
  float br = (1.0 - smoothstep(1.3, 1.7, a.a)) * (1.0 - smoothstep(4.2, 4.8, a.b));
  c = mix(c, vec3(0.45, 0.33, 0.20) * (0.8 + 0.3 * step(0.5, fract(p.x * 0.9))), br);
  // clouds passing over the realm
  float cloud = smoothstep(0.5, 0.75, fb(p * 0.006 + vec2(uTime * 0.006, uTime * 0.002)));
  c *= 1.0 - 0.2 * cloud;
  // the sheet: worn edges on a dark table
  vec2 q = min(p, vec2(${RW}.0, ${RH}.0) - p);
  float edge = min(q.x, q.y) + (fb(p * 0.08) - 0.5) * 14.0;
  c = mix(c, vec3(0.36, 0.24, 0.13), (1.0 - smoothstep(0.0, 26.0, edge)) * 0.7);
  if (edge < 1.0) discard;
  gl_FragColor = vec4(c, 1.0); // painted directly in display colours
}`;

const FLAG_VS = /* glsl */`
attribute vec3 iColor; attribute vec2 iKind;
attribute float part;
uniform float uTime;
varying vec2 vUv; varying float vPart; varying vec3 vC; varying float vS; varying float vK;
void main() {
  vec3 p = position; float w = 0.0;
  if (part > 0.5) { w = sin(uTime * 4.0 + iKind.x - uv.x * 4.5); p.z += w * 0.28 * uv.x; p.y -= uv.x * 0.22; }
  vUv = uv; vPart = part; vC = iColor; vK = iKind.y; vS = part > 0.5 ? 0.88 + 0.16 * w * uv.x : 1.0;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(p, 1.0);
}`;
const FLAG_FS = /* glsl */`
varying vec2 vUv; varying float vPart; varying vec3 vC; varying float vS; varying float vK;
void main() {
  vec3 c = vec3(0.16, 0.10, 0.06);
  if (vPart > 0.5) {
    c = vC;
    vec2 q = vUv - vec2(0.42, 0.5);
    vec3 pale = vec3(0.93, 0.87, 0.70);
    if (vK < 0.5) { float w = abs(q.y - sin(q.x * 16.0) * 0.07); if (w < 0.075 && abs(q.x) < 0.3) c = pale; }           // Merrow: a wave
    else if (vK < 1.5) { if (abs(q.x) * 0.9 + abs(q.y) * 0.75 < 0.26 && abs(q.x) * 0.9 + abs(q.y) * 0.75 > 0.13) c = pale; } // Tarrock: a lozenge
    if (vUv.y < 0.08 || vUv.y > 0.92) c = mix(c, pale, 0.65);
    if (vUv.x > 0.82 && abs(vUv.y - 0.5) < (vUv.x - 0.82) * 2.2) discard;
  }
  gl_FragColor = vec4(c * vS, 1.0);
  #include <colorspace_fragment>
}`;

/** Distance to a set of lines, painted into a texture as nested strokes: 1 on the line, 0 at `range` units. Smooth at any zoom. */
function lineTexture(lines: P2[][], range: number) {
  const K = 2, c = document.createElement('canvas');
  c.width = RW * K; c.height = RH * K;
  const g = c.getContext('2d')!;
  g.fillRect(0, 0, c.width, c.height);
  g.lineCap = g.lineJoin = 'round';
  for (let i = 1; i <= 32; i++) {
    const v = Math.round((i / 32) * 255);
    g.strokeStyle = `rgb(${v},${v},${v})`; g.lineWidth = Math.max(0.5, 2 * range * K * (1 - i / 32));
    g.beginPath();
    for (const l of lines) l.forEach((p, k) => (k ? g.lineTo(p.x * K, p.z * K) : g.moveTo(p.x * K, p.z * K)));
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 8;
  return t;
}

function flagGeometry() {
  const geos: [THREE.BufferGeometry, number][] = [
    [new THREE.BoxGeometry(0.16, 6, 0.16).translate(0, 3, 0), 0],
    [new THREE.ConeGeometry(0.2, 0.6, 4).translate(0, 6.2, 0), 0],
    [new THREE.PlaneGeometry(3.4, 2.1, 10, 2).translate(1.75, 4.8, 0), 1],
  ];
  const pos: number[] = [], uv: number[] = [], part: number[] = [];
  for (const [g0, k] of geos) {
    const g = g0.toNonIndexed(), P = g.getAttribute('position'), U = g.getAttribute('uv');
    for (let i = 0; i < P.count; i++) { pos.push(P.getX(i), P.getY(i), P.getZ(i)); uv.push(U.getX(i), U.getY(i)); part.push(k); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('part', new THREE.Float32BufferAttribute(part, 1));
  return g;
}

/** Town models: a town gets its ring of walls once it has grown. */
/** Pieces a town on the map is put together from: keep, wall piece (a tower and the stretch to the next), house, church. */
const KEEP = 0, WALL = 1, HOUSE = 2, CHURCH_M = 3;
const WALL_N = 10, MAP_HOUSES = 60;
function townParts() {
  const stone = 0xb9ad94, dark = 0x8d8371, plaster = 0xd8c9a4, M = () => new ModelBuilder('lowpoly');
  const keep = M().box(3.6, 4.6, 3.6, stone, false, [0, 2.3, 0]);
  for (const [x, z] of [[-1.8, -1.8], [1.8, -1.8], [-1.8, 1.8], [1.8, 1.8]]) keep.cyl(0.62, 0.7, 6, 7, stone, false, [x, 3, z]).cone(0.9, 1.8, 7, 0xffffff, true, [x, 6.9, z]);
  keep.cone(2.4, 2.4, 4, 0xffffff, true, [0, 5.8, 0], [0, Math.PI / 4, 0]);
  // one tenth of a ring of radius 1 (stretched to the town's size when placed)
  const L = 2 * Math.sin(Math.PI / WALL_N);
  const wall = M().cyl(0.8, 0.9, 3.4, 7, stone, false, [0, 1.7, 0]).cone(1.1, 1.5, 7, 0xffffff, true, [0, 4.1, 0]).box(L * 7.4, 2, 0.6, dark, false, [L * 3.7, 1, 0]);
  const house = M().box(1.3, 0.9, 1, plaster, false, [0, 0.45, 0]).box(1.5, 0.78, 0.78, 0xffffff, true, [0, 0.95, 0], [Math.PI / 4, 0, 0]);
  const church = M().box(2.1, 1.3, 1.1, stone, false, [0.3, 0.65, 0]).box(2.2, 0.85, 0.85, 0x6b4a36, false, [0.3, 1.35, 0], [Math.PI / 4, 0, 0]).box(0.9, 2.7, 0.9, stone, false, [-1.1, 1.35, 0]).cone(0.75, 1.9, 4, 0x5d4a40, false, [-1.1, 3.6, 0], [0, Math.PI / 4, 0]);
  return [keep, wall, house, church].map((m) => m.build());
}

interface Fig { type: number; x: number; z: number; yaw: number; ph: number; }
interface ArmyVis { figs: Fig[]; trail: P2[]; x: number; z: number; fx: number; fz: number; moving: number; seen: boolean; }

const MAX_FIG = 500, MAX_FLAG = 60;

export class MapView {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera: THREE.PerspectiveCamera;
  private scene = new THREE.Scene();
  private ground: THREE.ShaderMaterial;
  private owners: THREE.Vector4[];
  private towns: THREE.InstancedMesh[] = [];
  private figs: THREE.InstancedMesh[] = [];
  private flags: THREE.InstancedMesh; private flagCol: THREE.InstancedBufferAttribute; private flagKind: THREE.InstancedBufferAttribute;
  private flagMat: THREE.ShaderMaterial;
  private shadow: THREE.InstancedMesh;
  private path: THREE.Mesh; private pathPos = new Float32Array(9000 * 3); private pathCol = new Float32Array(9000 * 4);
  private ring: THREE.Mesh; private ring2: THREE.Mesh; private ping: THREE.Mesh; private puffs: THREE.InstancedMesh;
  private vis = new Map<number, ArmyVis>();
  private time = 0;
  private m4 = new THREE.Matrix4(); private q = new THREE.Quaternion(); private v = new THREE.Vector3(); private s = new THREE.Vector3(); private e = new THREE.Euler(); private c = new THREE.Color();
  /** Figure and town size on the map for the current zoom. */
  scale = 1;
  pingAt: { x: number; z: number; t: number; good: boolean } | null = null;

  constructor(private world: Campaign, private container: HTMLElement) {
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    container.appendChild(r.domElement);
    this.camera = new THREE.PerspectiveCamera(45, 1, 4, 4000);
    this.scene.background = new THREE.Color(0x1d140d);
    this.scene.add(new THREE.HemisphereLight(0xfff3d8, 0x7a6448, 2.1));
    const sun = new THREE.DirectionalLight(0xffe9c4, 2.4);
    sun.position.set(-0.55, 0.75, -0.5);
    this.scene.add(sun);

    const R = world.realm, n = R.n, m = R.m;
    // ---- field textures
    const half = (f: (k: number) => number[]) => {
      const a = new Uint16Array(n * m * 4);
      for (let k = 0; k < n * m; k++) { const v = f(k); for (let j = 0; j < 4; j++) a[k * 4 + j] = THREE.DataUtils.toHalfFloat(v[j] ?? 0); }
      const t = new THREE.DataTexture(a, n, m, THREE.RGBAFormat, THREE.HalfFloatType);
      t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
      return t;
    };
    // which town each point belongs to, and how far off the next town's land is
    const ids = new Uint8Array(RW * RH * 4), border = new Uint16Array(RW * RH);
    const step = 10, wn = RW / step + 2, warp = (s: number) => Float32Array.from({ length: wn * (RH / step + 2) }, (_, k) => (fbm((k % wn) * step / 80, Math.floor(k / wn) * step / 80, s, 2) - 0.5) * 60);
    const wa = warp(61), wb = warp(77);
    for (let z = 0; z < RH; z++) for (let x = 0; x < RW; x++) {
      const k = z * RW + x, i = Math.floor(x / step), j = Math.floor(z / step), u = x / step - i, v = z / step - j, o = j * wn + i;
      const at = (w: Float32Array) => (w[o] * (1 - u) + w[o + 1] * u) * (1 - v) + (w[o + wn] * (1 - u) + w[o + wn + 1] * u) * v;
      const wx = x + at(wa), wz = z + at(wb);
      let d1 = Infinity, d2 = Infinity, a = 0, b = 0;
      for (let q = 0; q < world.towns.length; q++) { const t = world.towns[q], d = Math.hypot(t.x - wx, t.z - wz); if (d < d1) { d2 = d1; b = a; d1 = d; a = q; } else if (d < d2) { d2 = d; b = q; } }
      ids[k * 4] = a; ids[k * 4 + 1] = b; border[k] = THREE.DataUtils.toHalfFloat(Math.min(60, (d2 - d1) / 2));
    }
    const idTex = new THREE.DataTexture(ids, RW, RH, THREE.RGBAFormat), bTex = new THREE.DataTexture(border, RW, RH, THREE.RedFormat, THREE.HalfFloatType);
    idTex.minFilter = idTex.magFilter = THREE.NearestFilter; bTex.minFilter = bTex.magFilter = THREE.LinearFilter;
    idTex.needsUpdate = bTex.needsUpdate = true;
    this.owners = Array.from({ length: 16 }, () => new THREE.Vector4());
    this.ground = new THREE.ShaderMaterial({
      uniforms: {
        uA: { value: half((k) => [R.height[k], R.forest[k], R.river[k], R.road[k]]) },
        uB: { value: bTex },
        uRoad: { value: lineTexture(ROAD_LINES, 6) }, uRiver: { value: lineTexture([RIVER], 10) },
        uId: { value: idTex }, uOwner: { value: this.owners }, uTime: { value: 0 }, uDist: { value: 1 },
      },
      vertexShader: GROUND_VS, fragmentShader: GROUND_FS,
    });
    const g = new THREE.PlaneGeometry(RW, RH, n - 1, m - 1).rotateX(-Math.PI / 2).translate(RW / 2, 0, RH / 2);
    const P = g.getAttribute('position') as THREE.BufferAttribute;
    for (let k = 0; k < P.count; k++) P.setY(k, Math.max(0, R.heightAt(P.getX(k), P.getZ(k))));
    this.scene.add(new THREE.Mesh(g, this.ground));
    const table = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000).rotateX(-Math.PI / 2).translate(RW / 2, -3, RH / 2), new THREE.MeshBasicMaterial({ color: 0x2a1c12 }));
    this.scene.add(table);

    const mat = teamMaterial();
    const inst = (geo: THREE.BufferGeometry, count: number) => {
      const col = new THREE.InstancedBufferAttribute(new Float32Array(count * 3).fill(1), 3).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('iColor', col);
      const me = new THREE.InstancedMesh(geo, mat, count);
      me.frustumCulled = false; me.count = 0;
      me.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.scene.add(me);
      return me;
    };
    // ---- forests
    {
      const spots: number[] = [], rr = rng(17);
      for (let z = 4; z < RH; z += 5.2) for (let x = 4; x < RW; x += 5.2) {
        const px = x + (rr() - 0.5) * 5, pz = z + (rr() - 0.5) * 5, f = R.forestAt(px, pz);
        if (f > 0.15 && rr() < f * 1.3) spots.push(px, pz);
      }
      const b = new ModelBuilder('lowpoly');
      b.cone(1.5, 3.4, 6, 0xffffff, true, [0, 2.2, 0]).cone(1.05, 2.5, 6, 0xffffff, true, [0, 3.7, 0]).cyl(0.2, 0.25, 0.8, 4, 0x4b3522, false, [0, 0.3, 0]);
      const t = inst(b.build(), spots.length / 2), col = t.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute;
      t.count = spots.length / 2;
      for (let k = 0; k < t.count; k++) {
        const x = spots[k * 2], z = spots[k * 2 + 1], s = 0.8 + rr() * 0.6;
        t.setMatrixAt(k, this.m4.compose(this.v.set(x, R.heightAt(x, z) - 0.2, z), this.q.setFromEuler(this.e.set(0, rr() * 6, 0)), this.s.set(s, s * (0.85 + rr() * 0.4), s)));
        this.c.setHSL(0.24 + rr() * 0.07, 0.34 + rr() * 0.12, 0.2 + rr() * 0.1);
        col.setXYZ(k, this.c.r, this.c.g, this.c.b);
      }
    }
    // ---- towns
    const most = [15, 15 * WALL_N, 15 * MAP_HOUSES, 15];
    this.towns = townParts().map((g, i) => inst(g, most[i]));
    // ---- army figures, banners, blob shadows
    for (let ty = 0; ty < 5; ty++) this.figs.push(inst(unitGeometry(ty, 'lowpoly'), MAX_FIG));
    const fg = flagGeometry();
    this.flagCol = new THREE.InstancedBufferAttribute(new Float32Array(MAX_FLAG * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.flagKind = new THREE.InstancedBufferAttribute(new Float32Array(MAX_FLAG * 2), 2).setUsage(THREE.DynamicDrawUsage);
    fg.setAttribute('iColor', this.flagCol); fg.setAttribute('iKind', this.flagKind);
    this.flagMat = new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0 } }, vertexShader: FLAG_VS, fragmentShader: FLAG_FS, side: THREE.DoubleSide });
    this.flags = new THREE.InstancedMesh(fg, this.flagMat, MAX_FLAG);
    this.flags.frustumCulled = false;
    const disc = new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2);
    this.shadow = new THREE.InstancedMesh(disc, new THREE.MeshBasicMaterial({ color: 0x1a0f06, transparent: true, opacity: 0.28, depthWrite: false, depthTest: false }), 800);
    this.shadow.frustumCulled = false; this.shadow.renderOrder = 2;
    this.puffs = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0xcdb58a, transparent: true, opacity: 0.35, depthWrite: false }), 60);
    this.puffs.frustumCulled = false; this.puffs.renderOrder = 4;
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(this.pathPos, 3).setUsage(THREE.DynamicDrawUsage));
    pg.setAttribute('color', new THREE.BufferAttribute(this.pathCol, 4).setUsage(THREE.DynamicDrawUsage));
    this.path = new THREE.Mesh(pg, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide }));
    this.path.frustumCulled = false; this.path.renderOrder = 3;
    const ringMat = (c: number) => new THREE.MeshBasicMaterial({ color: c, transparent: true, depthTest: false, depthWrite: false });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 40).rotateX(-Math.PI / 2), ringMat(0xfff2a8));
    this.ring2 = new THREE.Mesh(this.ring.geometry, ringMat(0xffffff));
    this.ring2.renderOrder = 5;
    this.ping = new THREE.Mesh(new THREE.RingGeometry(0.86, 1, 48).rotateX(-Math.PI / 2), ringMat(0xffffff));
    this.ring.renderOrder = 5; this.ping.renderOrder = 6;
    this.scene.add(this.shadow, this.path, this.ring, this.ring2, this.ping, this.puffs, this.flags);
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  h(x: number, z: number) { return Math.max(0, this.world.realm.heightAt(x, z)); }

  /** Put the camera over a point. Higher up it looks more straight down, like a map; lower it leans in. */
  look(x: number, z: number, d: number, yaw: number) {
    const pitch = 1.22 - 0.3 * Math.pow(clamp(mapZoom(d), 0, 1), 1.4), y = this.h(x, z), c = Math.cos(pitch) * d;
    this.camera.position.set(x + Math.sin(yaw) * c, y + Math.sin(pitch) * d, z + Math.cos(yaw) * c);
    this.camera.lookAt(x, y, z);
    this.camera.updateMatrixWorld();
    this.scale = clamp(Math.pow(d / 120, 0.72), 0.75, 2.9);
  }

  project(x: number, y: number, z: number) {
    const v = this.v.set(x, y, z).project(this.camera);
    if (v.z > 1) return null;
    return { x: (v.x + 1) / 2 * this.container.clientWidth, y: (1 - v.y) / 2 * this.container.clientHeight };
  }

  pick(cx: number, cy: number): P2 | null {
    const o = this.camera.position, d = this.v.set((cx / this.container.clientWidth) * 2 - 1, 1 - (cy / this.container.clientHeight) * 2, 0.5).unproject(this.camera).sub(o).normalize();
    if (d.y > -0.02) return null;
    let t = 0, lo = 0;
    for (let i = 0; i < 400; i++) {
      const y = o.y + d.y * t, h = this.h(o.x + d.x * t, o.z + d.z * t);
      if (y <= h) {
        let hi = t;
        for (let k = 0; k < 10; k++) { const m = (lo + hi) / 2; if (o.y + d.y * m <= this.h(o.x + d.x * m, o.z + d.z * m)) hi = m; else lo = m; }
        return { x: o.x + d.x * hi, z: o.z + d.z * hi };
      }
      lo = t;
      t += Math.max(0.6, (y - h) * 0.45);
    }
    return null;
  }

  /** Where an army is drawn (armies in battle stand apart, facing each other). */
  spot(a: Army): P2 {
    if (a.state === 'idle') {
      // armies camped at one spot pitch their tents side by side
      let k = 0;
      for (const b of this.world.armies) { if (b === a) break; if (b.state === 'idle' && Math.hypot(b.x - a.x, b.z - a.z) < 8) k++; }
      return k ? { x: a.x + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 13 * Math.max(1, this.scale * 0.75), z: a.z + 2 } : a;
    }
    if (a.state !== 'battle') return a;
    const s = this.world.site(a.battle);
    if (!s) return a;
    const side = s.armies[0].includes(a.id) ? 0 : 1, k = s.armies[side].indexOf(a.id);
    const f = s.battle.sides[side].forces.find((q) => q.id === a.id)?.from ?? { x: 1, z: 0 };
    const r = (s.town && side === s.battle.defender ? 4 : 11) * Math.max(1, this.scale * 0.7);
    return { x: s.x + f.x * r - f.z * k * 6, z: s.z + f.z * r + f.x * k * 6 };
  }

  /** On-screen box of an army: its men, its banner and its name plate. */
  private armyBox(a: Army) {
    const v = this.vis.get(a.id), S = this.scale;
    if (!v) return null;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const add = (x: number, y: number, z: number, px: number, up: number) => {
      const p = this.project(x, y, z);
      if (p) { x0 = Math.min(x0, p.x - px); x1 = Math.max(x1, p.x + px); y0 = Math.min(y0, p.y - up); y1 = Math.max(y1, p.y); }
    };
    const y = this.h(v.x, v.z), p = this.spot(a);
    for (const f of v.figs) { add(f.x, y, f.z, 4, 0); add(f.x, y + S * 3, f.z, 4, 0); }
    add(v.x + v.fx * S, y + S * 9, v.z + v.fz * S, 6, 0);
    const body = { x0, x1, y0, y1 }, q = this.project(p.x, this.h(p.x, p.z) + S * 10.6, p.z);
    return { body, plate: q ? { x0: q.x - 46, x1: q.x + 46, y0: q.y - 22, y1: q.y + 2 } : null };
  }

  /** Armies and towns under a screen point, best first. Measured on what is drawn, name plates included. */
  under(cx: number, cy: number): { army: Army | null; town: Town | null }[] {
    const out: { army: Army | null; town: Town | null; s: number }[] = [], S = this.scale;
    const off = (b: { x0: number; x1: number; y0: number; y1: number }) => Math.hypot(Math.max(b.x0 - cx, 0, cx - b.x1), Math.max(b.y0 - cy, 0, cy - b.y1));
    const mid = (b: { x0: number; x1: number; y0: number; y1: number }) => Math.hypot((cx - (b.x0 + b.x1) / 2) / (b.x1 - b.x0 + 20), (cy - (b.y0 + b.y1) / 2) / (b.y1 - b.y0 + 20));
    for (const a of this.world.armies) {
      const b = this.armyBox(a);
      if (!b) continue;
      const d = off(b.body), p = b.plate ? off(b.plate) : Infinity;
      if (Math.min(d, p) <= 12) out.push({ army: a, town: null, s: p <= 1 ? mid(b.plate!) - 2 : d + mid(b.body) * 10 });
    }
    for (const t of this.world.towns) {
      const s = 0.75 + S * 0.42, y = this.h(t.x, t.z), p = this.project(t.x, y + 1.5 * s, t.z), e = this.project(t.x, y, t.z + 8 * s), f = this.project(t.x, y, t.z + 9 * s);
      if (!p || !e) continue;
      const r = Math.max(10, Math.hypot(e.x - p.x, e.y - p.y)), d = Math.max(0, Math.hypot(cx - p.x, (cy - p.y) * 1.25) - r);
      const plate = f ? off({ x0: f.x - 44, x1: f.x + 44, y0: f.y, y1: f.y + 32 }) : Infinity;
      if (Math.min(d, plate) <= 8) out.push({ army: null, town: t, s: plate <= 0 ? -1.5 : d + (Math.hypot(cx - p.x, cy - p.y) / r) * 6 });
    }
    return out.sort((a, b) => a.s - b.s);
  }

  render(dt: number, sel: Army | null, selTown: Town | null, over: Army | Town | null = null) {
    this.time += dt;
    const w = this.world, S = this.scale, T = this.time;
    this.ground.uniforms.uTime.value = T % 5000;
    this.flagMat.uniforms.uTime.value = T % 5000;
    let nf = 0, ns = 0;
    const flag = (x: number, y: number, z: number, s: number, o: number, ph: number) => {
      if (nf >= MAX_FLAG) return;
      const yaw = Math.atan2(this.camera.position.x - x, this.camera.position.z - z);
      this.flags.setMatrixAt(nf, this.m4.compose(this.v.set(x, y, z), this.q.setFromEuler(this.e.set(0, yaw, 0)), this.s.set(s, s, s)));
      this.c.setHex(ownerColor(o));
      this.flagCol.setXYZ(nf, this.c.r, this.c.g, this.c.b);
      this.flagKind.setXY(nf, ph, o === BLUE ? 0 : o === RED ? 1 : 2);
      nf++;
    };
    const blob = (x: number, z: number, s: number) => {
      if (ns >= 800) return;
      this.shadow.setMatrixAt(ns++, this.m4.compose(this.v.set(x + s * 0.2, this.h(x, z) + 0.15, z + s * 0.2), this.q.identity(), this.s.set(s, 1, s)));
    };

    // ---- towns
    for (const m of this.towns) m.count = 0;
    w.towns.forEach((t, i) => {
      const hex = ownerColor(t.owner);
      this.owners[i].set((hex >> 16) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255, t.owner + 1);
      this.c.setHex(hex);
      const cap = t.def.kind === 'capital', s = 0.75 + S * 0.42, y = this.h(t.x, t.z) - 0.2, turn = i * 1.3, R = cap ? 8.8 : 7.4;
      const put = (mesh: number, u: number, v: number, yaw: number, sx: number, sy: number, col?: number) => {
        const m = this.towns[mesh], k = m.count++, co = Math.cos(turn), si = Math.sin(turn);
        m.setMatrixAt(k, this.m4.compose(this.v.set(t.x + (u * co + v * si) * s, y, t.z + (v * co - u * si) * s), this.q.setFromEuler(this.e.set(0, yaw + turn, 0)), this.s.set(s * sx, s * sy, s * sx)));
        if (col === undefined) this.c.setHex(hex); else this.c.setHex(col);
        (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).setXYZ(k, this.c.r, this.c.g, this.c.b);
      };
      const ks = cap ? 1 : 0.5 + Math.min(0.2, t.pop / 40000);
      put(KEEP, 0, 0, 0, ks, ks);
      // a house on the map for every five or so in the town; the newest is still going up
      const n = Math.min(MAP_HOUSES, 2 + t.homes / (cap ? 5.4 : 5)), full = cap ? 58 : 34;
      for (let k = 0; k < n; k++) {
        const a = k * 2.39996 + i, d = 2.7 * (ks + 0.25) + (R - 1.7 - 2.7 * (ks + 0.25)) * Math.sqrt(k / full), up = Math.min(1, n - k);
        put(HOUSE, Math.sin(a) * d, Math.cos(a) * d, (k * 1.7) % 3.1, 0.86, 0.86 * up, k % 3 === i % 3 ? 0x9c7a4a : 0x8a5a3c);
      }
      const cw = WORKS.findIndex((q) => q.type === CHURCH), church = Math.min(1, t.works - cw);
      if (church > 0) put(CHURCH_M, 0, ks * 3.9, 0, 0.95, 0.95 * church);
      for (let k = 0; k < t.wall * WALL_N - 0.01; k++) {
        const a = (k / WALL_N) * Math.PI * 2 + 0.3, a1 = a + (Math.PI * 2) / WALL_N, q = R / 7.4;
        // the stretch runs from this tower towards the next one
        put(WALL, Math.cos(a) * R, Math.sin(a) * R, Math.atan2(-(Math.sin(a1) - Math.sin(a)), Math.cos(a1) - Math.cos(a)), q, q * Math.min(1, t.wall * WALL_N - k));
      }
      blob(t.x, t.z, (t.wall > 0 ? 8 : 4 + n * 0.1) * s);
      flag(t.x, y + 0.2 + 7 * ks * s, t.z, s * 0.75, t.owner, i);
    });
    for (const m of this.towns) { m.instanceMatrix.needsUpdate = true; (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).needsUpdate = true; }

    // ---- armies
    const cnt = [0, 0, 0, 0, 0];
    for (const v of this.vis.values()) v.seen = false;
    for (const a of w.armies) {
      let v = this.vis.get(a.id);
      const p = this.spot(a), fight = a.state === 'battle';
      if (!v) { v = { figs: [], trail: [], x: p.x, z: p.z, fx: a.fx, fz: a.fz, moving: 0, seen: true }; this.vis.set(a.id, v); }
      v.seen = true;
      const ox = v.x, oz = v.z, kp = 1 - Math.exp(-dt * (fight ? 3 : a.state === 'flee' ? 3 + 11 * a.rally : 14)), wild = a.state === 'flee' ? Math.pow(1 - a.rally, 0.7) : 0;
      v.x += (p.x - v.x) * kp; v.z += (p.z - v.z) * kp;
      const mv = Math.hypot(v.x - ox, v.z - oz) / Math.max(dt, 1e-4);
      let fx = a.fx, fz = a.fz;
      if (fight) { const s = w.site(a.battle); if (s) { fx = s.x - v.x; fz = s.z - v.z; const l = Math.hypot(fx, fz) || 1; fx /= l; fz /= l; } }
      const kt = 1 - Math.exp(-dt * 5);
      v.fx += (fx - v.fx) * kt; v.fz += (fz - v.fz) * kt;
      const on = a.state === 'march' || (a.state === 'flee' && a.leg < a.path.length);
      v.moving += ((on ? 1 : 0) - v.moving) * kt;
      const last = v.trail[0];
      if (!last || Math.hypot(last.x - v.x, last.z - v.z) > 1.2) { v.trail.unshift({ x: v.x, z: v.z }); if (v.trail.length > 60) v.trail.pop(); }
      // a figure stands for about 70 men; its mix follows the army's
      const want = clamp(Math.round(a.men / 75), 5, 40);
      if (v.figs.length !== want) {
        const val = a.units.reduce((q, u) => { q[u.type] += u.count * (UNIT_STATS[u.type].cost > 12 ? 1.7 : 1); return q; }, [0, 0, 0, 0, 0]);
        const sum = val.reduce((x, y) => x + y, 0) || 1, types: number[] = [];
        for (const ty of [3, 1, 0, 2, 4]) for (let i = 0; i < Math.round((val[ty] / sum) * want); i++) types.push(ty);
        while (types.length < want) types.push(1);
        types.length = want;
        while (v.figs.length > want) v.figs.pop();
        types.forEach((ty, i) => { const f = v!.figs[i]; if (f) f.type = ty; else v!.figs.push({ type: ty, x: v!.x, z: v!.z, yaw: Math.atan2(v!.fx, v!.fz), ph: i * 1.7 }); });
      }
      const fs = S * 1.25, gap = fs * 1.55, wide = fight ? 8 : on ? 4 : 7;
      const ff = 1 - Math.exp(-dt * 7);
      // a point `back` units behind the head of the column, along the way it came
      const along = (back: number) => {
        let px = v!.x, pz = v!.z, dx = v!.fx, dz = v!.fz;
        for (const q of v!.trail) {
          const l = Math.hypot(px - q.x, pz - q.z);
          if (l > 1e-3) { dx = (px - q.x) / l; dz = (pz - q.z) / l; if (l >= back) return { x: px - dx * back, z: pz - dz * back, dx, dz }; }
          back -= l; px = q.x; pz = q.z;
        }
        return { x: px - dx * back, z: pz - dz * back, dx, dz };
      };
      this.c.setHex(ownerColor(a.faction));
      if (a === sel) this.c.lerp(new THREE.Color(1, 1, 0.8), 0.3);
      v.figs.forEach((f, i) => {
        const row = Math.floor(i / wide), n = Math.min(wide, v!.figs.length - row * wide), lat = (i - row * wide - (n - 1) / 2) * gap;
        let tx: number, tz: number, dx = v!.fx, dz = v!.fz;
        if (on) { const q = along((row + 0.9) * gap * 1.15); tx = q.x - q.dz * lat; tz = q.z + q.dx * lat; dx = q.dx; dz = q.dz; } else {
          const push = fight ? Math.max(0, Math.sin(T * 2.6 + f.ph * 2.3)) * gap * (row < 2 ? 0.55 : 0.12) : 0;
          tx = v!.x - dz * lat - dx * (row * gap - push); tz = v!.z + dx * lat - dz * (row * gap - push);
        }
        if (wild) { const p1 = Math.sin(f.ph * 127.1) * 1.3, p2 = Math.sin(f.ph * 311.7) * 2.2 - 0.8; tx += (-dz * p1 + dx * p2) * gap * 2 * wild; tz += (dx * p1 + dz * p2) * gap * 2 * wild; }
        f.x += (tx - f.x) * ff; f.z += (tz - f.z) * ff;
        let da = Math.atan2(dx, dz) - f.yaw; da = Math.atan2(Math.sin(da), Math.cos(da));
        f.yaw += da * ff;
        const k = cnt[f.type];
        if (k >= MAX_FIG) return;
        cnt[f.type]++;
        const step = v!.moving * Math.min(1, mv * 0.7 + 0.15), bob = Math.abs(Math.sin(T * 7 + f.ph)) * 0.22 * step * fs, y = this.h(f.x, f.z);
        const m = this.figs[f.type];
        m.setMatrixAt(k, this.m4.compose(this.v.set(f.x, y + bob, f.z), this.q.setFromEuler(this.e.set(0, f.yaw, Math.sin(T * 7 + f.ph) * 0.06 * step)), this.s.set(fs, fs, fs)));
        (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).setXYZ(k, this.c.r, this.c.g, this.c.b);
        if (S < 2.2) blob(f.x, f.z, fs * 0.55);
      });
      if (S >= 2.2) blob(v.x - v.fx * 4, v.z - v.fz * 4, S * 4);
      flag(v.x + v.fx * S, this.h(v.x, v.z), v.z + v.fz * S, S * (a === sel ? 1.65 : 1.45), a.faction, a.id * 2.1);
    }
    // ---- troops waiting by their town
    for (const t of w.towns) {
      if (t.rally && t.owner === BLUE) flag(t.rally.x, this.h(t.rally.x, t.rally.z), t.rally.z, S * (t === selTown ? 1.5 : 1.05), t.owner, t.id * 1.7);
      const ts = 0.75 + S * 0.42, fs = S * 1.25, gap = fs * 1.4;
      t.muster.forEach((u, i) => {
        for (let q = 0; q < 3; q++) {
          const k = cnt[u.type];
          if (k >= MAX_FIG) return;
          cnt[u.type]++;
          const x = t.x - 9.5 * ts - Math.floor(i / 2) * gap * 1.3, z = t.z + 3 * ts + ((i % 2) * 3.6 + q) * gap, m = this.figs[u.type];
          m.setMatrixAt(k, this.m4.compose(this.v.set(x, this.h(x, z), z), this.q.setFromEuler(this.e.set(0, -0.5, 0)), this.s.set(fs, fs, fs)));
          this.c.setHex(ownerColor(t.owner));
          (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).setXYZ(k, this.c.r, this.c.g, this.c.b);
          if (S < 2.2) blob(x, z, fs * 0.55);
        }
      });
    }
    for (const [id, v] of this.vis) if (!v.seen) this.vis.delete(id);
    this.figs.forEach((m, ty) => { m.count = cnt[ty]; m.instanceMatrix.needsUpdate = true; (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).needsUpdate = true; });
    this.flags.count = nf; this.flags.instanceMatrix.needsUpdate = true; this.flagCol.needsUpdate = true; this.flagKind.needsUpdate = true;
    this.shadow.count = ns; this.shadow.instanceMatrix.needsUpdate = true;

    // ---- battle dust
    let np = 0;
    for (const b of w.battles) for (let i = 0; i < 7 && np < 60; i++) {
      const t = (T * 0.35 + i / 7) % 1, a = i * 2.4 + Math.floor(T * 0.35 + i / 7) * 1.9, r = S * (1.5 + t * 3), s = S * (0.8 + t * 2.4) * Math.sin(Math.PI * t);
      this.puffs.setMatrixAt(np++, this.m4.compose(this.v.set(b.x + Math.cos(a) * r, this.h(b.x, b.z) + S * (0.6 + t * 3), b.z + Math.sin(a) * r), this.q.identity(), this.s.set(s, s * 0.8, s)));
    }
    this.puffs.count = np; this.puffs.instanceMatrix.needsUpdate = true;

    this.drawPaths(sel, selTown);
    // ---- rings
    const rings: [THREE.Mesh, Army | Town | null, number][] = [[this.ring, sel ?? selTown, 0.95], [this.ring2, over === sel || over === selTown ? null : over, 0.5]];
    for (const [m, o, op] of rings) {
      m.visible = !!o;
      if (!o) continue;
      const army = 'units' in o, p = army ? this.vis.get(o.id) ?? o : o, r = army ? S * 5.2 : 9.5 * (0.75 + S * 0.42);
      m.position.set(p.x, this.h(p.x, p.z) + 0.5, p.z); m.scale.set(r, 1, r);
      (m.material as THREE.MeshBasicMaterial).opacity = op;
    }
    const pg = this.pingAt;
    this.ping.visible = !!pg;
    if (pg) {
      pg.t -= dt;
      const k = (T * 0.9) % 1, r = S * (4 + k * 16);
      this.ping.position.set(pg.x, this.h(pg.x, pg.z) + 0.6, pg.z); this.ping.scale.set(r, 1, r);
      const m = this.ping.material as THREE.MeshBasicMaterial;
      m.color.setHex(pg.good ? 0xfff2a8 : 0xff5a3c); m.opacity = (1 - k) * Math.min(1, pg.t);
      if (pg.t <= 0) this.pingAt = null;
    }
    this.renderer.render(this.scene, this.camera);
  }

  /** Marching orders as inked dashes with an arrow head. Enemy columns only show where they are heading next. */
  private drawPaths(sel: Army | null, town: Town | null) {
    const P = this.pathPos, C = this.pathCol, S = this.scale;
    let n = 0;
    const put = (x: number, z: number, r: number, g: number, b: number, a: number) => {
      if (n >= 9000) return;
      P[n * 3] = x; P[n * 3 + 1] = this.h(x, z) + 0.4; P[n * 3 + 2] = z;
      C[n * 4] = r; C[n * 4 + 1] = g; C[n * 4 + 2] = b; C[n * 4 + 3] = a; n++;
    };
    if (town?.rally && town.owner === BLUE) {
      // dots from the town to its rally point
      const dx = town.rally.x - town.x, dz = town.rally.z - town.z, L = Math.hypot(dx, dz) || 1, ux = dx / L, uz = dz / L, q = S * 0.55;
      for (let k = 9 * (0.75 + S * 0.42); k < L - S; k += S * 2) {
        const x = town.x + ux * k, z = town.z + uz * k, p = [[x + ux * q, z + uz * q], [x - uz * q, z + ux * q], [x - ux * q, z - uz * q], [x + uz * q, z - ux * q]];
        for (const i of [0, 1, 2, 0, 2, 3]) put(p[i][0], p[i][1], 0.95, 0.78, 0.3, 0.95);
      }
    }
    for (const a of this.world.armies) {
      if (a.state !== 'march' && a.state !== 'flee') continue;
      const v = this.vis.get(a.id);
      if (!v || !a.path.length) continue;
      const mine = a.faction === BLUE, hostile = a.goal && ((a.goal.kind === 'town' && this.world.towns[a.goal.id].owner !== a.faction) || a.goal.kind === 'army');
      this.c.setHex(mine ? (hostile ? 0x7a1f12 : 0x1d3f7a) : 0x8c1f16);
      const al = a === sel ? 0.95 : mine ? 0.7 : 0.55, max = mine ? Infinity : 34 + S * 8;
      const wid = S * (a === sel ? 0.62 : 0.48), dash = S * 2.4;
      let px = v.x, pz = v.z, run = 0, nx = 0, nz = 0, ux = v.fx, uz = v.fz;
      const pts = a.path.slice(a.leg);
      outer: for (const q of pts) {
        let L = Math.hypot(q.x - px, q.z - pz);
        if (L < 0.01) continue;
        ux = (q.x - px) / L; uz = (q.z - pz) / L; nx = -uz * wid; nz = ux * wid;
        while (L > 0) {
          const s = Math.min(L, dash - (run % dash) + 1e-3, S * 1.2), x1 = px + ux * s, z1 = pz + uz * s;
          if (run > S * 5 && Math.floor(run / dash) % 2 === 0) {
            const { r, g, b } = this.c;
            put(px + nx, pz + nz, r, g, b, al); put(px - nx, pz - nz, r, g, b, al); put(x1 + nx, z1 + nz, r, g, b, al);
            put(x1 + nx, z1 + nz, r, g, b, al); put(px - nx, pz - nz, r, g, b, al); put(x1 - nx, z1 - nz, r, g, b, al);
          }
          run += s; L -= s; px = x1; pz = z1;
          if (run > max) break outer;
        }
      }
      const { r, g, b } = this.c, hd = S * 2.6;
      put(px + ux * hd, pz + uz * hd, r, g, b, al); put(px - uz * hd * 0.62, pz + ux * hd * 0.62, r, g, b, al); put(px + uz * hd * 0.62, pz - ux * hd * 0.62, r, g, b, al);
    }
    const g = this.path.geometry;
    g.setDrawRange(0, n);
    g.attributes.position.needsUpdate = true; g.attributes.color.needsUpdate = true;
  }
}
