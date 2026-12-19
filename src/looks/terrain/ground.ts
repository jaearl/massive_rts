import * as THREE from 'three';
import { HALF } from '../../core/config';
import { BASE_SITES, EXPANSION_SITES, Terrain } from '../../core/terrain';
import type { GroundUniforms } from '../../render/effects';
import { LAYER_SCALE, LandTextures } from './textures';

/** Terrain data as textures: exact heights (R32F, sampled by hand) and a control map (forest, settlement). */
export interface LandData {
  height: THREE.DataTexture;
  ctrl: THREE.DataTexture;
}

export function makeLandData(t: Terrain, villages: { x: number; z: number }[]): LandData {
  const n = t.n;
  const height = new THREE.DataTexture(new Float32Array(t.heights), n, n, THREE.RedFormat, THREE.FloatType);
  height.minFilter = height.magFilter = THREE.NearestFilter;
  height.needsUpdate = true;
  const c = new Uint8Array(n * n * 4);
  const sites = [
    ...BASE_SITES.map((p) => ({ ...p, r: 72 })),
    ...EXPANSION_SITES.map((p) => ({ ...p, r: 58 })),
    ...villages.map((p) => ({ ...p, r: 20 })),
  ];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = -t.extent + i * t.res, z = -t.extent + j * t.res, k = j * n + i;
    let s = 0;
    for (const p of sites) {
      const d = Math.hypot(x - p.x, z - p.z);
      if (d < p.r) s = Math.max(s, Math.min(1, (p.r - d) / (p.r * 0.7)));
    }
    const edge = Math.max(Math.abs(x), Math.abs(z));
    c[k * 4] = Math.round(t.forest[k] * 255);
    c[k * 4 + 1] = Math.round(s * 255);
    c[k * 4 + 2] = Math.round(Math.min(1, Math.max(0, (edge - HALF + 10) / 30)) * 255); // shore band beyond the playfield
    c[k * 4 + 3] = 255;
  }
  const ctrl = new THREE.DataTexture(c, n, n, THREE.RGBAFormat);
  ctrl.minFilter = ctrl.magFilter = THREE.LinearFilter;
  ctrl.needsUpdate = true;
  return { height, ctrl };
}

/** GLSL shared by the ground, grass and water shaders. */
export const LAND_GLSL = /* glsl */`
uniform sampler2D uHeight; uniform sampler2D uCtrl; uniform sampler2D uNoise;
uniform vec3 uTerr; // extent, res, n
float terrainH(vec2 xz) {
  vec2 g = clamp((xz + uTerr.x) / uTerr.y, vec2(0.0), vec2(uTerr.z - 1.001));
  ivec2 i = ivec2(floor(g)); vec2 f = g - vec2(i);
  float a = texelFetch(uHeight, i, 0).r, b = texelFetch(uHeight, i + ivec2(1, 0), 0).r;
  float c = texelFetch(uHeight, i + ivec2(0, 1), 0).r, d = texelFetch(uHeight, i + ivec2(1, 1), 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
vec2 ctrlUv(vec2 xz) { return (xz + uTerr.x) / (2.0 * uTerr.x) * (uTerr.z - 1.0) / uTerr.z + 0.5 / uTerr.z; }
// Layer weights (before height blending). m1/m2 = macro noise at two scales, ctrl = control map, w = wear map.
// order: 0 grass (base) 1 dry 2 dirt 3 rock 4 sand 5 mud 6 forest
void landWeights(float h, float slope, vec4 ctrl, vec3 w, vec4 m1, vec4 m2, out float wDry, out float wDirt, out float wRock,
                 out float wSand, out float wMud, out float wForest, out float burn) {
  float nn = m2.a - 0.5;
  wDry = smoothstep(0.52, 0.7, m1.r + (h - 3.0) * 0.02 + nn * 0.25) * 0.85;
  wForest = smoothstep(0.08, 0.45, ctrl.r + (m2.r - 0.5) * 0.25);
  wRock = smoothstep(0.16, 0.30, slope + (m2.b - 0.5) * 0.12) + smoothstep(10.0, 14.0, h + m2.g * 3.0) * 0.7;
  wSand = max(smoothstep(0.2, -0.15, h + (m2.g - 0.5) * 0.4), ctrl.b);
  float road = smoothstep(0.06, 0.4, w.r + nn * 0.25);
  float settle = smoothstep(0.3, 0.7, ctrl.g * 0.9 + (m2.r - 0.5) * 0.9 + nn * 0.5);
  wDirt = max(road, settle * 0.85);
  wMud = smoothstep(0.06, 0.45, w.g + nn * 0.3);
  burn = smoothstep(0.05, 0.45, w.b + nn * 0.3);
}
`;

/** Ground material: a smooth-shaded mesh textured per pixel from the layer arrays. */
export function groundMaterial(tex: LandTextures, data: LandData, ground: GroundUniforms, terr: Terrain) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
  const u = {
    uAlb: { value: tex.albedo }, uNrm: { value: tex.normal }, uNoise: { value: tex.noise },
    uHeight: { value: data.height }, uCtrl: { value: data.ctrl },
    uTerr: { value: new THREE.Vector3(terr.extent, terr.res, terr.n) },
    uScale: { value: LAYER_SCALE.map((s) => 1 / s) },
  };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, ground, u);
    sh.vertexShader = 'varying vec3 vWP; varying vec3 vNW;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
  vWP = (modelMatrix * vec4(transformed, 1.0)).xyz;
  vNW = normalize(mat3(modelMatrix) * objectNormal);`);
    sh.fragmentShader = `varying vec3 vWP; varying vec3 vNW;
uniform sampler2D uWear; uniform float uWearExt; uniform float uTable;
uniform highp sampler2DArray uAlb; uniform highp sampler2DArray uNrm; uniform float uScale[7];
${LAND_GLSL}
vec3 gN; float gRough;
struct Smp { vec4 a; vec3 n; };
// two differently scaled and rotated reads blended by height and macro noise (hides the tiling)
Smp sampleLayer(int L, vec2 xz, float k) {
  float s = uScale[L];
  vec2 uv1 = xz * s;
  vec2 uv2 = mat2(0.8, -0.6, 0.6, 0.8) * xz * (s * 0.57) + vec2(0.37, 0.11);
  Smp r;
  vec4 a1 = texture(uAlb, vec3(uv1, float(L))), n1 = texture(uNrm, vec3(uv1, float(L)));
  vec4 a2 = texture(uAlb, vec3(uv2, float(L))), n2 = texture(uNrm, vec3(uv2, float(L)));
  n2.xy = mat2(0.8, 0.6, -0.6, 0.8) * (n2.xy * 2.0 - 1.0) * 0.5 + 0.5;
  float t = clamp((a2.a - a1.a) * 1.5 + (k - 0.5) * 2.5 + 0.5, 0.0, 1.0);
  r.a = mix(a1, a2, t); r.n = mix(n1.xyz, n2.xyz, t);
  return r;
}
// height blend of layer b over a with target weight w
float hblend(float ha, float hb, float w) {
  if (w <= 0.0) return 0.0;
  if (w >= 1.0) return 1.0;
  float d = 0.18;
  float A = ha + 1.0 - w, B = hb + w;
  float m = max(A, B) - d;
  float ba = max(A - m, 0.0), bb = max(B - m, 0.0);
  return bb / (ba + bb);
}
` + sh.fragmentShader
      .replace('#include <map_fragment>', `
  {
    vec2 xz = vWP.xz;
    vec3 N = normalize(vNW);
    float slope = 1.0 - N.y;
    vec4 m1 = texture(uNoise, xz / 211.0);
    vec4 m2 = texture(uNoise, xz / 47.0);
    vec4 ctrl = texture(uCtrl, ctrlUv(xz));
    vec2 wuv = (xz + uWearExt) / (2.0 * uWearExt);
    vec3 w = vec3(0.0);
    if (wuv.x > 0.0 && wuv.x < 1.0 && wuv.y > 0.0 && wuv.y < 1.0) w = texture(uWear, wuv).rgb;
    float wDry, wDirt, wRock, wSand, wMud, wForest, burn;
    landWeights(vWP.y, slope, ctrl, w, m1, m2, wDry, wDirt, wRock, wSand, wMud, wForest, burn);
    float k = m2.g;
    vec4 m3 = texture(uNoise, xz / 13.0 + vec2(0.31, 0.77));
    // churned ground alternates between trampled dirt and wet mud
    wDirt = max(wDirt, wMud * 0.9);
    wMud *= smoothstep(0.3, 0.6, m3.b * 0.6 + m2.b * 0.4 + w.g * 0.3);
    // base: grass blended with dry grass
    Smp cur = sampleLayer(0, xz, k);
    if (wDry > 0.01) { Smp s = sampleLayer(1, xz, k); float t = hblend(cur.a.a, s.a.a, wDry); cur.a = mix(cur.a, s.a, t); cur.n = mix(cur.n, s.n, t); }
    if (wForest > 0.01) { Smp s = sampleLayer(6, xz, k); float t = hblend(cur.a.a, s.a.a, wForest); cur.a = mix(cur.a, s.a, t); cur.n = mix(cur.n, s.n, t); }
    if (wSand > 0.01) { Smp s = sampleLayer(4, xz, k); float t = hblend(cur.a.a, s.a.a, wSand); cur.a = mix(cur.a, s.a, t); cur.n = mix(cur.n, s.n, t); }
    if (wRock > 0.01) { Smp s = sampleLayer(3, xz, k); float t = hblend(cur.a.a, s.a.a, min(wRock, 1.0)); cur.a = mix(cur.a, s.a, t); cur.n = mix(cur.n, s.n, t); }
    if (wDirt > 0.01) { Smp s = sampleLayer(2, xz, k); float t = hblend(cur.a.a, s.a.a, wDirt); cur.a = mix(cur.a, s.a, t); cur.n = mix(cur.n, s.n, t); }
    if (wMud > 0.01) { Smp s = sampleLayer(5, xz, k); float t = hblend(cur.a.a, s.a.a, wMud); cur.a = mix(cur.a, s.a, t); cur.n = mix(cur.n, s.n, t); }
    vec3 alb = cur.a.rgb;
    // large-scale tone variation so no two fields look alike
    float veg = (1.0 - wDirt) * (1.0 - wMud) * (1.0 - wSand) * (1.0 - min(wRock, 1.0));
    alb *= 0.8 + 0.4 * m1.g;
    // mottling of meadows: sunburnt yellow-green patches, lush dark blue-green hollows, small-scale clumps
    alb = mix(alb, alb * vec3(1.18, 1.08, 0.72), smoothstep(0.45, 0.8, m2.r) * 0.7 * veg);
    alb = mix(alb, alb * vec3(0.78, 0.9, 0.86), smoothstep(0.5, 0.8, m1.b + (m3.g - 0.5) * 0.4) * 0.8 * veg);
    alb *= 1.0 + (m3.r - 0.5) * 0.35 * veg + (m2.a - 0.5) * 0.2;
    // scorch: soot and grey ash
    if (burn > 0.0) {
      // charred earth with fine grey ash on the high spots of the texture underneath
      vec3 ash = mix(alb * 0.25 + vec3(0.02, 0.018, 0.016), vec3(0.13, 0.125, 0.12), smoothstep(0.55, 0.85, cur.a.a + (m3.a - 0.5) * 0.5) * 0.7);
      alb = mix(alb, ash, burn * 0.85);
    }
    // a little cavity darkening from the height channel
    alb *= 0.82 + 0.25 * cur.a.a;
    diffuseColor.rgb = alb;
    gRough = mix(cur.n.z, 1.0, burn * 0.5);
    vec2 tn = cur.n.xy * 2.0 - 1.0;
    gN = normalize(N + vec3(tn.x, 0.0, tn.y) * 1.2);
    if (uTable > 0.0) {
      float lum = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
      vec3 parch = vec3(0.80, 0.70, 0.50) * (0.55 + 1.6 * lum);
      vec3 tc = mix(parch, diffuseColor.rgb * vec3(1.05, 0.95, 0.7), 0.3);
      float hc = vWP.y / 2.5;
      float line = 1.0 - min(abs(fract(hc + 0.5) - 0.5) / max(fwidth(hc), 1e-4), 1.0);
      tc = mix(tc, vec3(0.36, 0.25, 0.14), line * 0.45);
      tc *= 0.92 + 0.12 * m2.a;
      diffuseColor.rgb = mix(diffuseColor.rgb, tc, uTable);
      gN = normalize(mix(gN, N, uTable));
      gRough = mix(gRough, 1.0, uTable);
    }
  }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(gN, 0.0)).xyz);');
  };
  mat.customProgramCacheKey = () => 'living-ground';
  return mat;
}

/** Indexed terrain mesh at the heightmap's own resolution (2 m), with smooth normals. */
export function groundGeometry(t: Terrain) {
  const n = t.n, ext = t.extent, res = t.res, H = t.heights;
  const pos = new Float32Array(n * n * 3), nor = new Float32Array(n * n * 3);
  const h = (i: number, j: number) => H[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = (j * n + i) * 3;
    pos[k] = -ext + i * res; pos[k + 1] = H[j * n + i]; pos[k + 2] = -ext + j * res;
    const dx = (h(i + 1, j) - h(i - 1, j)) / (2 * res), dz = (h(i, j + 1) - h(i, j - 1)) / (2 * res);
    const l = Math.hypot(dx, 1, dz);
    nor[k] = -dx / l; nor[k + 1] = 1 / l; nor[k + 2] = -dz / l;
  }
  const idx = new Uint32Array((n - 1) * (n - 1) * 6);
  let o = 0;
  for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
    const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
    // split along the diagonal that matches the bilinear surface best
    if (Math.abs(H[a] - H[d]) < Math.abs(H[b] - H[c])) { idx[o++] = a; idx[o++] = c; idx[o++] = d; idx[o++] = a; idx[o++] = d; idx[o++] = b; }
    else { idx[o++] = a; idx[o++] = c; idx[o++] = b; idx[o++] = b; idx[o++] = c; idx[o++] = d; }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeBoundingSphere();
  return g;
}
