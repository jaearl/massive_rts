import * as THREE from 'three';
import { HALF } from '../../core/config';
import { BASE_SITES, EXPANSION_SITES, Terrain } from '../../core/terrain';
import type { GroundUniforms } from '../../render/effects';
import { LAYER_SCALE, LandTextures } from './landTextures';

/** Terrain data as textures: exact heights (R32F, sampled by hand) and a control map (forest, settlement). */
export interface LandData {
  height: THREE.DataTexture;
  ctrl: THREE.DataTexture;
  /** Tilled land (red ploughed, green young, blue ripe) over a square: middle x, z and half its side. */
  crop: { value: THREE.Texture }; cropBox: { value: THREE.Vector3 };
}
const noCrop = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
noCrop.needsUpdate = true;

/** Weather uniforms shared with the scene (one object, so updating it updates every material). */
export interface WxU {
  uWx: { value: number }; uOcc: { value: THREE.Texture }; uHalf: { value: number };
  uTime: { value: number }; uRain: { value: number }; uSkyLo: { value: THREE.Color }; uSkyHi: { value: THREE.Color };
}

export function makeLandData(t: Terrain, villages: { x: number; z: number }[], bases = true): LandData {
  const n = t.n;
  const height = new THREE.DataTexture(new Float32Array(t.heights), n, n, THREE.RedFormat, THREE.FloatType);
  height.minFilter = height.magFilter = THREE.NearestFilter;
  height.needsUpdate = true;
  const c = new Uint8Array(n * n * 4);
  const sites = [
    ...(bases ? BASE_SITES.map((p) => ({ ...p, r: 72 })) : []),
    ...(bases ? EXPANSION_SITES.map((p) => ({ ...p, r: 58 })) : []),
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
  return { height, ctrl, crop: { value: noCrop }, cropBox: { value: new THREE.Vector3(0, 0, 1) } };
}

/** GLSL shared by the ground, grass and water shaders. */
export const LAND_GLSL = /* glsl */`
uniform sampler2D uHeight; uniform sampler2D uCtrl; uniform sampler2D uNoise;
uniform vec3 uTerr; // extent, res, n
uniform sampler2D uCrop; uniform vec3 uCropBox;
vec2 cropUv(vec2 xz) { return (xz - uCropBox.xy) / (2.0 * uCropBox.z) + 0.5; }
float terrainH(vec2 xz) {
  vec2 g = clamp((xz + uTerr.x) / uTerr.y, vec2(0.0), vec2(uTerr.z - 1.001));
  ivec2 i = ivec2(floor(g)); vec2 f = g - vec2(i);
  float a = texelFetch(uHeight, i, 0).r, b = texelFetch(uHeight, i + ivec2(1, 0), 0).r;
  float c = texelFetch(uHeight, i + ivec2(0, 1), 0).r, d = texelFetch(uHeight, i + ivec2(1, 1), 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
vec2 ctrlUv(vec2 xz) { return (xz + uTerr.x) / (2.0 * uTerr.x) * (uTerr.z - 1.0) / uTerr.z + 0.5 / uTerr.z; }
// Layer weights (before height blending). m1/m2 = macro noise at two scales, ctrl = control map, w = wear map,
// fine = small-scale noise (0.5 = neutral) that leaves tufts of grass standing in lightly worn ground.
// order: 0 grass (base) 1 dry 2 dirt 3 rock 4 sand 5 mud 6 forest
// The wear map saturates where armies keep passing, so the thresholds are high: a single march leaves
// only a faint trace, a road needs repeated traffic, and only sustained fighting churns the ground to mud.
void landWeights(float h, float slope, vec4 ctrl, vec3 w, vec4 m1, vec4 m2, float fine, out float wDry, out float wDirt, out float wRock,
                 out float wSand, out float wMud, out float wForest, out float burn) {
  float nn = m2.a - 0.5;
  float fn = fine - 0.5;
  wDry = smoothstep(0.52, 0.7, m1.r + (h - 3.0) * 0.02 + nn * 0.25) * 0.85;
  wForest = smoothstep(0.08, 0.45, ctrl.r + (m2.r - 0.5) * 0.25);
  wRock = smoothstep(0.16, 0.30, slope + (m2.b - 0.5) * 0.12) + smoothstep(10.0, 14.0, h + m2.g * 3.0) * 0.7;
  wSand = max(smoothstep(0.2, -0.15, h + (m2.g - 0.5) * 0.4), ctrl.b);
  float road = smoothstep(0.34, 0.85, w.r + nn * 0.18 + fn * 0.45) * 0.9;
  float settle = smoothstep(0.3, 0.7, ctrl.g * 0.9 + (m2.r - 0.5) * 0.9 + nn * 0.5);
  wDirt = max(road, settle * 0.85);
  wMud = smoothstep(0.42, 0.9, w.g + nn * 0.2 + fn * 0.4);
  burn = smoothstep(0.12, 0.6, w.b + nn * 0.3) * 0.85;
}
`;

/** Ground material: a smooth-shaded mesh textured per pixel from the layer arrays. */
export function groundMaterial(tex: LandTextures, data: LandData, ground: GroundUniforms, terr: Terrain, wx: WxU) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
  const u = {
    uAlb: { value: tex.albedo }, uNrm: { value: tex.normal }, uNoise: { value: tex.noise },
    uHeight: { value: data.height }, uCtrl: { value: data.ctrl }, uCrop: data.crop, uCropBox: data.cropBox,
    uTerr: { value: new THREE.Vector3(terr.extent, terr.res, terr.n) },
    uScale: { value: LAYER_SCALE.map((s) => 1 / s) },
  };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, ground, u, wx);
    sh.vertexShader = 'attribute float aCav;\nvarying vec3 vWP; varying vec3 vNW; varying float vCav;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
  vWP = (modelMatrix * vec4(transformed, 1.0)).xyz;
  vNW = normalize(mat3(modelMatrix) * objectNormal);
  vCav = aCav;`);
    sh.fragmentShader = `varying vec3 vWP; varying vec3 vNW; varying float vCav;
uniform sampler2D uWear; uniform float uWearExt; uniform float uTable;
uniform float uWx; uniform sampler2D uOcc; uniform float uHalf; uniform float uTime; uniform float uRain;
uniform vec3 uSkyLo; uniform vec3 uSkyHi;
float gPud;
float wxHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec2 wxRipple(vec2 p, float t) {
  vec2 i = floor(p); vec2 f = fract(p) - 0.5;
  float h = wxHash(i);
  vec2 d = f - (vec2(wxHash(i + 7.1), wxHash(i + 3.3)) - 0.5) * 0.5;
  float r = length(d);
  float ph = fract(t * 1.3 + h);
  float w = exp(-pow((r - ph * 0.45) * 22.0, 2.0)) * (1.0 - ph) * step(r, 0.48);
  return d / max(r, 1e-3) * w;
}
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
    vec4 m3 = texture(uNoise, xz / 13.0 + vec2(0.31, 0.77));
    float wDry, wDirt, wRock, wSand, wMud, wForest, burn;
    landWeights(vWP.y, slope, ctrl, w, m1, m2, m3.r, wDry, wDirt, wRock, wSand, wMud, wForest, burn);
    float k = m2.g;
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
    veg = max(veg, smoothstep(0.0, 0.02, alb.g - alb.r)); // grass still showing through worn ground counts as grass
    alb *= 0.8 + 0.4 * m1.g;
    // mottling of meadows: sunburnt yellow-green patches, lush dark blue-green hollows, small-scale clumps
    alb = mix(alb, alb * vec3(1.18, 1.08, 0.72), smoothstep(0.45, 0.8, m2.r) * 0.7 * veg);
    alb = mix(alb, alb * vec3(0.78, 0.9, 0.86), smoothstep(0.5, 0.8, m1.b + (m3.g - 0.5) * 0.4) * 0.8 * veg);
    alb *= 1.0 + (m3.r - 0.5) * 0.35 * veg + (m2.a - 0.5) * 0.2;
    // meadows a touch less saturated than the raw texture: reads less like a lawn under the graded sun
    alb = mix(alb, vec3(dot(alb, vec3(0.3, 0.59, 0.11))) * vec3(1.12, 1.0, 0.78), 0.34 * veg);
    vec2 cuv = cropUv(xz);
    if (cuv.x > 0.0 && cuv.x < 1.0 && cuv.y > 0.0 && cuv.y < 1.0) {
      vec3 crop = texture(uCrop, cuv).rgb * (1.0 - wDirt * 0.9) * (1.0 - burn);
      float t = 0.7 + 0.6 * cur.a.a + (m3.r - 0.5) * 0.5;
      alb = mix(alb, vec3(0.115, 0.064, 0.034) * t, smoothstep(0.1, 0.6, crop.r) * 0.96);
      alb = mix(alb, vec3(0.12, 0.215, 0.03) * t, smoothstep(0.1, 0.6, crop.g) * 0.92);
      alb = mix(alb, vec3(0.40, 0.275, 0.085) * t, smoothstep(0.1, 0.7, crop.b) * 0.88);
    }
    // churned earth dries lighter on top: without this big battlefields turn into black holes
    alb *= 1.0 + 0.4 * wMud;
    // scorch: soot and grey ash
    if (burn > 0.0) {
      // charred earth with fine grey ash on the high spots of the texture underneath
      // (kept well above black: real burnt ground is dark brown-grey, flecked with pale ash)
      vec3 ash = mix(alb * 0.5 + vec3(0.05, 0.044, 0.038), vec3(0.24, 0.23, 0.22), smoothstep(0.5, 0.8, cur.a.a + (m3.a - 0.5) * 0.5) * 0.75);
      alb = mix(alb, ash, burn * 0.75);
    }
    // a little cavity darkening from the height channel
    alb *= 0.82 + 0.25 * cur.a.a;
    gRough = mix(cur.n.z, 1.0, burn * 0.5);
    vec2 tn = cur.n.xy * 2.0 - 1.0;
    gN = normalize(N + vec3(tn.x, 0.0, tn.y) * 1.2);
    gPud = 0.0;
    float Wt = uWx * (1.0 - uTable); // the war table looks the same in any weather
    if (Wt > 0.0) {
      // grey morning: muted damp colours, dark wet soil, puddles in hollows and trodden ground, and the crowd
      // shading the ground under it (overcast light is blocked by a dense block of men, not cast as a shadow)
      float lum = dot(alb, vec3(0.3, 0.59, 0.11));
      alb = mix(alb, mix(vec3(lum), alb, 0.72) * 0.9, Wt * (0.25 + 0.75 * veg)); // wet soil stays brown
      float wet = clamp(wDirt * 0.6 + wMud + w.r * 0.3, 0.0, 1.0) * Wt;
      alb *= 1.0 - 0.1 * wet;
      gRough = mix(gRough, 0.58, wet);
      float flatN = smoothstep(0.975, 0.995, N.y);
      float edge = max(abs(xz.x), abs(xz.y));
      float pn = m3.a * 0.45 + m3.g * 0.35 + m2.a * 0.2;
      float pm = pn * 0.75 + clamp(vCav, -1.0, 2.0) * 0.22 + w.r * 0.08 + w.g * 0.12 - 0.04;
      float pOk = flatN * (1.0 - step(uWearExt - 4.0, edge)) * (1.0 - burn) * step(0.3, vWP.y) * (1.0 - wForest);
      float paa = fwidth(pm);
      gPud = smoothstep(0.6 - paa, 0.64 + paa, pm) * pOk * Wt;
      float rim = smoothstep(0.5, 0.6, pm) * pOk * Wt;
      alb *= 1.0 - 0.2 * rim;
      alb = mix(alb, vec3(0.035, 0.032, 0.027), gPud * 0.9);
      gRough = mix(gRough, 0.05, gPud);
      vec2 rp = (wxRipple(xz * 1.7, uTime) + wxRipple(xz * 2.3 + 5.0, uTime * 1.13)) * uRain;
      gN = normalize(mix(gN, normalize(vec3(rp.x * 0.35, 1.0, rp.y * 0.35)), gPud));
      vec2 ouv = (xz + uHalf) / (2.0 * uHalf);
      vec2 ot = vec2(1.0 / 512.0);
      float occ = 0.25 * (texture(uOcc, ouv + ot * vec2(1.0, 0.4)).r + texture(uOcc, ouv - ot * vec2(1.0, 0.4)).r
        + texture(uOcc, ouv + ot * vec2(-0.4, 1.0)).r + texture(uOcc, ouv - ot * vec2(-0.4, 1.0)).r);
      alb *= 1.0 - 0.45 * Wt * smoothstep(0.03, 0.75, occ);
    }
    diffuseColor.rgb = alb;
    if (uTable > 0.0) {
      float lum = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
      vec3 parch = vec3(0.80, 0.70, 0.50) * (0.88 + 0.45 * lum); // mostly flat parchment; terrain only hints through
      vec3 tc = mix(parch, diffuseColor.rgb * vec3(1.05, 0.95, 0.7), 0.12);
      float hc = vWP.y / 2.5;
      float line = 1.0 - min(abs(fract(hc + 0.5) - 0.5) / max(fwidth(hc), 1e-4), 1.0);
      tc = mix(tc, vec3(0.36, 0.25, 0.14), line * 0.45);
      tc *= 0.92 + 0.12 * m2.a;
      diffuseColor.rgb = mix(diffuseColor.rgb, tc, uTable);
      gN = normalize(mix(gN, N, uTable));
      gRough = mix(gRough, 1.0, uTable);
      gPud *= 1.0 - uTable;
    }
  }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      // soil and grass reflect little of the sky (dark, rough, self-shadowed); standing water reflects it all
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n  reflectedLight.indirectSpecular *= mix(0.3, 1.0, gPud);')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(gN, 0.0)).xyz);')
      // puddles mirror the overcast sky (boosted a little over plain Fresnel so they read from an RTS camera)
      .replace('#include <opaque_fragment>', `if (gPud > 0.0) {
    vec3 V = normalize(cameraPosition - vWP);
    vec3 Nw = normalize(inverseTransformDirection(normal, viewMatrix));
    float F = 0.02 + 0.98 * pow(1.0 - max(dot(Nw, V), 0.0), 5.0);
    vec3 R = reflect(-V, Nw);
    vec3 sky = mix(uSkyLo, uSkyHi, smoothstep(0.0, 0.6, clamp(R.y, 0.0, 1.0)));
    outgoingLight = mix(outgoingLight, sky * 0.45, gPud * clamp(0.12 + 0.85 * F, 0.0, 1.0));
  }
  #include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => 'realistic-ground';
  return mat;
}

/** Ground tile: index ranges of its full and coarse versions. */
interface GroundTile { full: number; nFull: number; coarse: number; nCoarse: number; box: THREE.Box3; }
/** Tile size in 2 m cells, and the distance beyond which tiles use 8 m cells. */
const TILE = 28, COARSE_FROM = 200;

/** Draw only the ground tiles in view (as geometry groups, so the mesh needs a material array). */
export function updateGround(g: THREE.BufferGeometry, frustum: THREE.Frustum, eye: THREE.Vector3) {
  g.clearGroups();
  const coarseFrom = (g.userData.coarseFrom as number | undefined) ?? COARSE_FROM;
  for (const t of g.userData.tiles as GroundTile[]) {
    if (!frustum.intersectsBox(t.box)) continue;
    const far = t.box.distanceToPoint(eye) > coarseFrom;
    const start = far ? t.coarse : t.full, count = far ? t.nCoarse : t.nFull;
    const last = g.groups[g.groups.length - 1];
    if (last && last.start + last.count === start) last.count += count; // neighbours in the buffer: one draw call
    else g.addGroup(start, count, 0);
  }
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
  // The index buffer holds every tile twice: in full, and with cells 4x as wide whose outer edges keep all their
  // vertices, so a coarse tile meets a full one without cracks. GroundTiles picks what to draw each frame.
  // (All full tiles come first, then all coarse ones, so neighbouring tiles merge into one draw call.)
  const idx: number[] = [], idc: number[] = [], tiles: GroundTile[] = [];
  for (let tj = 0; tj < n - 1; tj += TILE) for (let ti = 0; ti < n - 1; ti += TILE) {
    const i1 = Math.min(n - 1, ti + TILE), j1 = Math.min(n - 1, tj + TILE);
    const full = idx.length;
    let lo = Infinity, hi = -Infinity;
    for (let j = tj; j < j1; j++) for (let i = ti; i < i1; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      lo = Math.min(lo, H[a], H[b], H[c], H[d]); hi = Math.max(hi, H[a], H[b], H[c], H[d]);
      // split along the diagonal that matches the bilinear surface best
      if (Math.abs(H[a] - H[d]) < Math.abs(H[b] - H[c])) idx.push(a, c, d, a, d, b);
      else idx.push(a, c, b, b, c, d);
    }
    const nFull = idx.length - full, coarse = idc.length;
    if ((i1 - ti) % 4 === 0 && (j1 - tj) % 4 === 0) {
      for (let j = tj; j < j1; j += 4) for (let i = ti; i < i1; i += 4) {
        // a fan around the cell centre
        const mid = (j + 2) * n + i + 2;
        const edge = (i0: number, j0: number, di: number, dj: number, outer: boolean) => {
          const st = outer ? 1 : 4;
          for (let k = 0; k < 4; k += st) idc.push(mid, (j0 + dj * k) * n + i0 + di * k, (j0 + dj * (k + st)) * n + i0 + di * (k + st));
        };
        edge(i, j, 0, 1, i === ti);
        edge(i, j + 4, 1, 0, j + 4 === j1);
        edge(i + 4, j + 4, 0, -1, i + 4 === i1);
        edge(i + 4, j, -1, 0, j === tj);
      }
    } else for (let k = full; k < idx.length; k++) idc.push(idx[k]);
    const x0 = -ext + ti * res, x1 = -ext + i1 * res, z0 = -ext + tj * res, z1 = -ext + j1 * res;
    tiles.push({
      full, nFull, coarse, nCoarse: idc.length - coarse,
      box: new THREE.Box3(new THREE.Vector3(x0, lo, z0), new THREE.Vector3(x1, hi, z1)),
    });
  }
  for (const tl of tiles) tl.coarse += idx.length;
  const index = new Uint32Array(idx.length + idc.length);
  index.set(idx); index.set(idc, idx.length);
  // concavity (blurred height minus height, positive in hollows): puddles and mist gather there
  const blur = new Float32Array(n * n), tmp = new Float32Array(n * n), R = 4;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let k = -R; k <= R; k++) { const ii = i + k; if (ii < 0 || ii >= n) continue; s += H[j * n + ii]; c++; }
    tmp[j * n + i] = s / c;
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let k = -R; k <= R; k++) { const jj = j + k; if (jj < 0 || jj >= n) continue; s += tmp[jj * n + i]; c++; }
    blur[j * n + i] = s / c - H[j * n + i];
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('aCav', new THREE.BufferAttribute(blur, 1));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  g.computeBoundingSphere();
  g.userData.tiles = tiles;
  return g;
}
