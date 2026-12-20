import * as THREE from 'three';
import type { GroundUniforms } from '../../render/effects';
import type { Terrain } from '../../core/terrain';
import { LAND_GLSL, LandData } from './ground';
import { LAYER_SCALE, LandTextures } from './landTextures';

/**
 * Grass blades near the camera only. The ground is cut into 4 m chunks; each frame the CPU lists the chunks
 * inside the view and within FADE_END of the camera (a few hundred), and one instanced draw renders them.
 * Each chunk carries 100 clumps of 5 blades. The vertex shader drops blades where the ground is not grassy
 * (forest floor, roads, mud, scorch, rock, sand), colours them from the ground texture underneath, bends
 * them in the wind and shrinks them to nothing towards the fade distance.
 */
const CHUNK = 4, PER = 10, BLADES = 5;
export const FADE_START = 42, FADE_END = 72;
const MAX_CHUNKS = 1400;

function clumpGeometry() {
  const pos: number[] = [], root: number[] = [], rnd: number[] = [];
  let seed = 99;
  const r = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let j = 0; j < PER; j++) for (let i = 0; i < PER; i++) {
    const rx = (i + 0.15 + r() * 0.7) * (CHUNK / PER), rz = (j + 0.15 + r() * 0.7) * (CHUNK / PER);
    const cr = r();
    for (let b = 0; b < BLADES; b++) {
      const a = r() * Math.PI * 2, ox = (r() - 0.5) * 0.22, oz = (r() - 0.5) * 0.22;
      const w = 0.035 + r() * 0.03, hgt = 0.55 + r() * 0.45, lean = 0.15 + r() * 0.35;
      const cx = Math.cos(a), sz = Math.sin(a);
      const lx = Math.cos(a + 1.3) * lean, lz = Math.sin(a + 1.3) * lean;
      // triangle: two base corners and a tip (y = 0..1 is used as the bend weight)
      pos.push(ox - cx * w, 0, oz - sz * w, ox + cx * w, 0, oz + sz * w, ox + lx * hgt * 0.5, hgt, oz + lz * hgt * 0.5);
      for (let k = 0; k < 3; k++) { root.push(rx, rz); rnd.push(cr, b / BLADES); }
    }
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(pos.length).fill(0).map((_, k) => (k % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('aRoot', new THREE.Float32BufferAttribute(root, 2));
  g.setAttribute('aRnd', new THREE.Float32BufferAttribute(rnd, 2));
  return g;
}

export class Grass {
  readonly mesh: THREE.Mesh;
  private geo: THREE.InstancedBufferGeometry;
  private chunks: THREE.InstancedBufferAttribute;
  readonly uniforms: Record<string, THREE.IUniform>;
  private frustum = new THREE.Frustum();
  private pv = new THREE.Matrix4();
  private sphere = new THREE.Sphere();

  constructor(tex: LandTextures, data: LandData, ground: GroundUniforms, private terr: Terrain, uWx: { value: number }) {
    this.geo = clumpGeometry();
    this.chunks = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CHUNKS * 2), 2);
    this.chunks.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('iChunk', this.chunks);
    this.geo.instanceCount = 0;
    this.uniforms = {
      uAlb: { value: tex.albedo }, uNoise: { value: tex.noise }, uHeight: { value: data.height }, uCtrl: { value: data.ctrl }, uCrop: data.crop, uCropBox: data.cropBox,
      uTerr: { value: new THREE.Vector3(terr.extent, terr.res, terr.n) },
      uTime: { value: 0 }, uCamPos: { value: new THREE.Vector3() }, uFade: { value: new THREE.Vector2(FADE_START, FADE_END) },
      uWx, uSG: { value: 1 / LAYER_SCALE[0] }, uSD: { value: 1 / LAYER_SCALE[1] },
    };
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.92, metalness: 0 });
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, ground, this.uniforms);
      sh.vertexShader = `attribute vec2 aRoot; attribute vec2 aRnd; attribute vec2 iChunk;
uniform sampler2D uWear; uniform float uWearExt; uniform float uTable;
uniform highp sampler2DArray uAlb; uniform float uWx; uniform float uTime; uniform vec3 uCamPos; uniform vec2 uFade; uniform float uSG; uniform float uSD;
${LAND_GLSL}
` + sh.vertexShader
        .replace('#include <color_vertex>', '')
        .replace('#include <begin_vertex>', `
  vec2 rootXZ = iChunk + aRoot;
  float gh = terrainH(rootXZ);
  float hx = terrainH(rootXZ + vec2(1.0, 0.0)), hz = terrainH(rootXZ + vec2(0.0, 1.0));
  vec3 gN = normalize(vec3(gh - hx, 1.0, gh - hz));
  vec4 m1 = textureLod(uNoise, rootXZ / 211.0, 0.0);
  vec4 m2 = textureLod(uNoise, rootXZ / 47.0, 0.0);
  vec4 ctrl = textureLod(uCtrl, ctrlUv(rootXZ), 0.0);
  vec2 wuv = (rootXZ + uWearExt) / (2.0 * uWearExt);
  vec3 wr = vec3(0.0);
  if (wuv.x > 0.0 && wuv.x < 1.0 && wuv.y > 0.0 && wuv.y < 1.0) wr = textureLod(uWear, wuv, 0.0).rgb;
  float wDry, wDirt, wRock, wSand, wMud, wForest, burn;
  float fine = textureLod(uNoise, rootXZ / 13.0 + vec2(0.31, 0.77), 0.0).r;
  landWeights(gh, 1.0 - gN.y, ctrl, wr, m1, m2, fine, wDry, wDirt, wRock, wSand, wMud, wForest, burn);
  float bare = max(max(max(wDirt, wMud), max(wRock, wSand)), max(wForest, burn));
  // ground texture height under the clump: blades grow where the grass texture is thick
  vec4 ga = textureLod(uAlb, vec3(rootXZ * uSG, 0.0), 2.0);
  float dens = clamp(1.0 - bare * 1.6, 0.0, 1.0) * (0.6 + 0.6 * m2.a);
  float camD = distance(cameraPosition, vec3(rootXZ.x, gh, rootXZ.y));
  float fade = 1.0 - smoothstep(uFade.x, uFade.y, camD);
  float keep = step(aRnd.x, dens * 1.15 - 0.05);
  float hgt = (0.22 + 0.28 * m2.g + 0.12 * aRnd.x) * (1.0 - 0.45 * wDry) * keep * fade * (1.0 - uTable) * clamp(dens * 1.5, 0.0, 1.0);
  vec2 cuv = cropUv(rootXZ);
  vec3 crop = cuv.x > 0.0 && cuv.x < 1.0 && cuv.y > 0.0 && cuv.y < 1.0 ? smoothstep(0.35, 0.65, textureLod(uCrop, cuv, 0.0).rgb) * (1.0 - clamp(bare * 1.3, 0.0, 1.0)) : vec3(0.0);
  // corn stands knee-high and even, young crops low, plough land bare
  hgt = mix(hgt, 0.0, crop.r);
  hgt = mix(hgt, (0.3 + 0.1 * aRnd.x) * fade * (1.0 - uTable), crop.g);
  hgt = mix(hgt, (0.7 + 0.16 * aRnd.x) * fade * (1.0 - uTable), crop.b);
  vec3 transformed = position * vec3(1.0, hgt, 1.0);
  transformed.xz *= mix(0.6, 1.0, fade) * (hgt > 0.0 ? 1.0 : 0.0);
  // wind: slow swell plus gusts rolling across the field, bend grows with the square of the height
  float y = position.y;
  float gust = sin(uTime * 1.3 + rootXZ.x * 0.07 + rootXZ.y * 0.05) * 0.5 + 0.5;
  float sway = sin(uTime * 2.7 + rootXZ.x * 0.6 + rootXZ.y * 0.4 + aRnd.y * 2.0) * 0.35 + gust * 0.9;
  transformed.xz += vec2(0.8, 0.45) * sway * y * y * hgt * 0.45;
  transformed.y -= sway * sway * y * y * hgt * 0.08;
  transformed += vec3(rootXZ.x, gh, rootXZ.y);
  // colour from the ground layers underneath (dry vs green), darker near the root
  vec3 cg = textureLod(uAlb, vec3(rootXZ * uSG, 0.0), 6.0).rgb;
  vec3 cd = textureLod(uAlb, vec3(rootXZ * uSD, 1.0), 6.0).rgb;
  vec3 bc = mix(cg, cd, wDry) * (0.86 + 0.28 * m1.g);
  bc = mix(bc, bc * vec3(1.08, 1.0, 0.8), (m2.r - 0.5) * 0.6);
  bc = mix(bc, vec3(dot(bc, vec3(0.3, 0.59, 0.11))) * vec3(1.12, 1.0, 0.78), 0.34 + 0.2 * uWx) * (1.0 - 0.1 * uWx);
  bc = mix(bc, vec3(0.12, 0.24, 0.03), crop.g * 0.85);
  bc = mix(bc, vec3(0.44, 0.30, 0.09), crop.b);
  vColor = bc * mix(0.55, 1.45, y) * (0.8 + 0.4 * aRnd.y) * mix(1.0, 1.15, ga.a);
`)
        .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);');
      // keep normals facing up on both sides so blades light like the ground they grow from
      sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', `
  float faceDirection = gl_FrontFacing ? 1.0 : -1.0;
  vec3 normal = normalize(vNormal);
  vec3 nonPerturbedNormal = normal;`);
    };
    mat.customProgramCacheKey = () => 'realistic-grass';
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
  }

  update(cam: THREE.PerspectiveCamera, time: number, on: boolean) {
    this.uniforms.uTime.value = time;
    const cp = cam.position;
    if (!on || cp.y - this.terr.height(cp.x, cp.z) > FADE_END) { this.geo.instanceCount = 0; this.mesh.visible = false; return; }
    this.mesh.visible = true;
    cam.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    const R = FADE_END + CHUNK;
    const i0 = Math.floor((cp.x - R) / CHUNK), i1 = Math.floor((cp.x + R) / CHUNK);
    const j0 = Math.floor((cp.z - R) / CHUNK), j1 = Math.floor((cp.z + R) / CHUNK);
    const arr = this.chunks.array as Float32Array;
    let n = 0;
    const s = this.sphere;
    s.radius = CHUNK * 0.75 + 0.6;
    for (let j = j0; j <= j1 && n < MAX_CHUNKS; j++) for (let i = i0; i <= i1 && n < MAX_CHUNKS; i++) {
      const x = i * CHUNK, z = j * CHUNK;
      const cx = x + CHUNK / 2, cz = z + CHUNK / 2;
      if (Math.abs(cx) > this.terr.extent - 20 || Math.abs(cz) > this.terr.extent - 20) continue;
      const cy = this.terr.height(cx, cz);
      if (cy < 0.2) continue;
      const dx = cx - cp.x, dy = cy - cp.y, dz = cz - cp.z;
      if (dx * dx + dy * dy + dz * dz > R * R) continue;
      s.center.set(cx, cy + 0.3, cz);
      if (!this.frustum.intersectsSphere(s)) continue;
      arr[n * 2] = x; arr[n * 2 + 1] = z; n++;
    }
    this.geo.instanceCount = n;
    this.chunks.clearUpdateRanges(); this.chunks.addUpdateRange(0, n * 2); this.chunks.needsUpdate = true;
  }
}
