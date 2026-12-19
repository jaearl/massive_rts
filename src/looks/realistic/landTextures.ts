import * as THREE from 'three';

/**
 * All surface textures of the "Living land" look, generated at startup on the GPU (one fullscreen pass per
 * layer, read back once) so nothing is downloaded. Every texture tiles seamlessly: all noise is periodic.
 *
 * Ground material layers (DataArrayTexture, 512², mipmapped):
 *   0 grass · 1 dry grass · 2 dirt · 3 rock · 4 sand · 5 mud · 6 forest floor
 *   albedo array: rgb = sRGB albedo, a = height (for height-based blending)
 *   normal array: rg = normal xy (world x/z), b = roughness
 */
export const LAYERS = 7;
export const L = { grass: 0, dry: 1, dirt: 2, rock: 3, sand: 4, mud: 5, forest: 6 };
/** World size (m) of one texture tile per layer. */
export const LAYER_SCALE = [2.6, 2.8, 3.2, 7.0, 3.5, 3.4, 3.0];

const GEN_VS = `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const GEN_FS = /* glsl */`
precision highp float;
uniform int uMode; uniform float uSize;
varying vec2 vUv;

vec2 hash22(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 sd(float s) { return s * vec2(13.71, 71.37); }

// periodic gradient noise (period P cells), ~0..1
float gnoise(vec2 p, float P, float s) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 ga = hash22(mod(i, P) + sd(s)) * 2.0 - 1.0;
  vec2 gb = hash22(mod(i + vec2(1, 0), P) + sd(s)) * 2.0 - 1.0;
  vec2 gc = hash22(mod(i + vec2(0, 1), P) + sd(s)) * 2.0 - 1.0;
  vec2 gd = hash22(mod(i + vec2(1, 1), P) + sd(s)) * 2.0 - 1.0;
  float a = dot(ga, f), b = dot(gb, f - vec2(1, 0)), c = dot(gc, f - vec2(0, 1)), d = dot(gd, f - vec2(1, 1));
  return 0.5 + 0.9 * mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float fbm(vec2 uv, float P, int oct, float s) {
  float sum = 0.0, amp = 0.5, nrm = 0.0;
  for (int k = 0; k < 7; k++) { if (k >= oct) break; sum += amp * gnoise(uv * P, P, s + float(k) * 3.0); nrm += amp; amp *= 0.5; P *= 2.0; }
  return clamp(sum / nrm, 0.0, 1.0);
}
// periodic worley: x = F1, y = F2, z = id of nearest cell
vec3 worley(vec2 uv, float P, float s) {
  vec2 p = uv * P, i = floor(p), f = fract(p);
  float d1 = 9.0, d2 = 9.0, id = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(x, y); vec2 c = mod(i + g, P) + sd(s);
    vec2 r = g + hash22(c) * 0.85 + 0.075 - f;
    float d = dot(r, r);
    if (d < d1) { d2 = d1; d1 = d; id = hash12(c + 17.0); } else if (d < d2) d2 = d;
  }
  return vec3(sqrt(d1), sqrt(d2), id);
}
// tapered strokes (blades, needles, twigs) rooted in a periodic grid: x = height, y = random id, z = 0..1 along
vec3 strokes(vec2 uv, float P, float len, float wid, float s, float keep) {
  vec2 p = uv * P, i = floor(p), f = fract(p);
  vec3 best = vec3(0.0);
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    vec2 g = vec2(x, y); vec2 c = mod(i + g, P) + sd(s);
    float r = hash12(c + 5.3);
    if (r > keep) continue;
    vec2 d = f - (g + hash22(c));
    float a = hash12(c + 1.7) * 6.2831;
    vec2 ax = vec2(cos(a), sin(a));
    float l = len * (0.55 + 0.9 * hash12(c + 9.1));
    float t = dot(d, ax) / l;
    if (t < 0.0 || t > 1.0) continue;
    float w = wid * (1.0 - t * 0.9);
    float q = abs(dot(d, vec2(-ax.y, ax.x)));
    float m = 1.0 - smoothstep(w * 0.5, w, q);
    float h = m * (0.45 + 0.55 * t) * (0.7 + 0.3 * (1.0 - q / max(w, 1e-4)));
    if (h > best.x) best = vec3(h, hash12(c + 2.2), t);
  }
  return best;
}
// leaf-shaped ellipses: x = height, y = random id, z = midrib mask
vec3 leaves(vec2 uv, float P, float len, float wid, float s) {
  vec2 p = uv * P, i = floor(p), f = fract(p);
  vec3 best = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(x, y); vec2 c = mod(i + g, P) + sd(s);
    vec2 d = f - (g + hash22(c));
    float a = hash12(c + 1.7) * 6.2831;
    vec2 ax = vec2(cos(a), sin(a));
    float l = len * (0.7 + 0.6 * hash12(c + 9.1));
    float t = dot(d, ax) / l;
    if (abs(t) > 1.0) continue;
    float w = wid * l * sqrt(1.0 - t * t) * (1.0 - 0.3 * t);
    float q = dot(d, vec2(-ax.y, ax.x));
    float m = 1.0 - smoothstep(w * 0.75, w, abs(q));
    float h = m * (0.6 + 0.25 * (q / max(w, 1e-4)) + 0.15 * hash12(c + 4.0));
    if (h > best.x) best = vec3(h, hash12(c + 2.2), 1.0 - smoothstep(0.0, 0.05, abs(q)));
  }
  return best;
}

#if MAT == 0 || MAT == 1
void grassMat(vec2 uv, bool dry, out vec3 col, out float h, out float rough) {
  float clump = fbm(uv, 3.0, 3, 1.0);
  float soilN = fbm(uv, 24.0, 3, 2.0);
  col = dry ? mix(vec3(.30, .24, .15), vec3(.40, .33, .21), soilN) : mix(vec3(.17, .15, .08), vec3(.25, .23, .12), soilN);
  h = 0.12 * soilN;
  rough = 0.92;
  vec3 g1 = dry ? vec3(.56, .50, .30) : vec3(.26, .38, .11);
  vec3 g2 = dry ? vec3(.44, .40, .22) : vec3(.36, .45, .15);
  vec3 tip = dry ? vec3(.68, .60, .40) : vec3(.48, .52, .22);
  int layers = dry ? 3 : 4;
  for (int k = 0; k < 4; k++) {
    if (k >= layers) break;
    float fk = float(k);
    vec3 b = strokes(uv, 26.0 + fk * 10.0, 1.7, 0.2, 10.0 + fk * 3.0, dry ? 0.75 : 0.95);
    if (b.x <= 0.0) continue;
    float hh = 0.25 + 0.75 * b.x * (0.55 + 0.45 * fk / 3.0);
    if (hh > h) {
      h = hh;
      vec3 bc = mix(g1, g2, b.y);
      if (dry && b.y > 0.8) bc = vec3(.38, .42, .20);
      bc = mix(bc, tip, b.z * b.z * 0.6);
      col = bc * (0.6 + 0.55 * b.x) * (0.95 + 0.1 * clump);
    }
  }
}
#endif

#if MAT == 2
void dirtMat(vec2 uv, out vec3 col, out float h, out float rough) {
  float n = fbm(uv, 6.0, 5, 60.0);
  col = mix(vec3(.33, .26, .18), vec3(.46, .37, .26), n);
  col *= 0.86 + 0.28 * fbm(uv, 96.0, 2, 61.0);
  h = 0.3 * n + 0.05 * fbm(uv, 64.0, 2, 62.0);
  rough = 0.9;
  for (int k = 0; k < 2; k++) {
    float P = k == 0 ? 14.0 : 34.0;
    vec3 w = worley(uv, P, 63.0 + float(k));
    if (w.z < (k == 0 ? 0.62 : 0.5)) continue;
    float r = 0.22 + 0.22 * fract(w.z * 7.13);
    float m = 1.0 - smoothstep(r * 0.8, r, w.x);
    if (m <= 0.0) continue;
    float dome = sqrt(max(0.0, 1.0 - (w.x / r) * (w.x / r)));
    float ph = 0.3 + 0.55 * dome * (k == 0 ? 1.0 : 0.7);
    if (ph > h) {
      vec3 pc = mix(vec3(.38, .34, .29), vec3(.50, .45, .38), fract(w.z * 13.7)) * (0.6 + 0.45 * dome);
      col = mix(col, pc, m); h = mix(h, ph, m);
    }
  }
  // fine cracks of dried earth
  vec3 c = worley(uv, 9.0, 66.0);
  float crack = 1.0 - smoothstep(0.0, 0.035, c.y - c.x);
  col *= 1.0 - 0.35 * crack * smoothstep(0.4, 0.7, fbm(uv, 4.0, 2, 67.0));
}
#endif

#if MAT == 3
void rockMat(vec2 uv, out vec3 col, out float h, out float rough) {
  vec3 w = worley(uv, 4.0, 50.0), w2 = worley(uv, 11.0, 51.0);
  float crack = (1.0 - smoothstep(0.0, 0.05, w.y - w.x)) * smoothstep(0.35, 0.6, fbm(uv, 3.0, 3, 55.0));
  float crack2 = 1.0 - smoothstep(0.0, 0.025, w2.y - w2.x);
  float n = fbm(uv, 4.0, 6, 52.0);
  h = 0.2 + 0.55 * n + 0.2 * w.z - 0.35 * crack - 0.12 * crack2;
  col = mix(vec3(.38, .37, .34), vec3(.56, .54, .50), n) * (0.85 + 0.25 * w.z);
  col = mix(col, vec3(.50, .45, .37), 0.35 * fbm(uv, 8.0, 3, 53.0));
  float lichen = smoothstep(0.6, 0.68, fbm(uv, 12.0, 4, 54.0));
  col = mix(col, vec3(.62, .62, .46), lichen * 0.55);
  col = mix(col, vec3(.22, .26, .13), max(crack, crack2 * 0.5) * 0.5);
  col *= 1.0 - 0.45 * crack - 0.2 * crack2;
  rough = 0.82;
}
#endif

#if MAT == 4
void sandMat(vec2 uv, out vec3 col, out float h, out float rough) {
  float n = fbm(uv, 4.0, 4, 70.0);
  float rip = sin((uv.y * 9.0 + uv.x * 2.0 + 0.6 * fbm(uv, 3.0, 3, 71.0)) * 6.2831853);
  float grain = hash12(mod(floor(uv * uSize), uSize));
  h = 0.5 + 0.16 * rip * (0.4 + 0.6 * n) + 0.08 * fbm(uv, 96.0, 2, 72.0);
  col = mix(vec3(.66, .59, .44), vec3(.76, .70, .55), n) * (0.9 + 0.2 * grain);
  col *= 0.95 + 0.08 * rip;
  rough = 0.95;
}
#endif

#if MAT == 5
void mudMat(vec2 uv, out vec3 col, out float h, out float rough) {
  float n = fbm(uv, 5.0, 5, 40.0);
  vec3 w = worley(uv, 8.0, 41.0);
  float print = (1.0 - smoothstep(0.12, 0.24, w.x)) * step(0.62, w.z) * (0.6 + 0.4 * fract(w.z * 11.3));
  float ruts = fbm(uv, 2.0, 2, 44.0);
  h = 0.65 * n + 0.15 * ruts - print * 0.14;
  float level = 0.36;
  float puddle = smoothstep(level + 0.02, level - 0.02, h);
  h = max(h, level);
  col = mix(vec3(.34, .27, .19), vec3(.45, .36, .25), fbm(uv, 20.0, 3, 42.0));
  float wet = smoothstep(0.55, 0.38, h);
  col *= mix(1.0, 0.68, wet);
  col = mix(col, vec3(.20, .17, .13), puddle);
  rough = mix(mix(0.85, 0.55, wet), 0.12, puddle);
}
#endif

#if MAT == 6
void forestMat(vec2 uv, out vec3 col, out float h, out float rough) {
  col = vec3(.15, .11, .07) * (0.8 + 0.4 * fbm(uv, 16.0, 3, 80.0));
  h = 0.08 * fbm(uv, 32.0, 2, 81.0);
  rough = 0.88;
  for (int k = 0; k < 3; k++) {
    float fk = float(k);
    vec3 l = leaves(uv, 11.0 + fk * 6.0, 0.55, 0.42, 82.0 + fk);
    if (l.x <= 0.0) continue;
    float hh = 0.2 + 0.25 * fk + 0.45 * l.x;
    if (hh > h) {
      h = hh;
      float r = l.y;
      vec3 c = r < 0.3 ? vec3(.40, .26, .13) : r < 0.55 ? vec3(.52, .32, .14) : r < 0.8 ? vec3(.27, .19, .11) : vec3(.42, .38, .19);
      col = c * (0.7 + 0.4 * l.x) * (1.0 - 0.25 * l.z);
    }
  }
  vec3 t = strokes(uv, 7.0, 2.2, 0.05, 85.0, 0.5);
  if (t.x > 0.0) { col = vec3(.20, .14, .09); h = max(h, 0.75 + 0.2 * t.x); }
  float moss = smoothstep(0.58, 0.66, fbm(uv, 5.0, 4, 86.0));
  col = mix(col, vec3(.20, .27, .09) * (0.8 + 0.4 * fbm(uv, 64.0, 2, 87.0)), moss * 0.85);
}
#endif

void material(vec2 uv, out vec3 col, out float h, out float rough) {
  uv = fract(uv);
#if MAT == 0
  grassMat(uv, false, col, h, rough);
#elif MAT == 1
  grassMat(uv, true, col, h, rough);
#elif MAT == 2
  dirtMat(uv, col, h, rough);
#elif MAT == 3
  rockMat(uv, col, h, rough);
#elif MAT == 4
  sandMat(uv, col, h, rough);
#elif MAT == 5
  mudMat(uv, col, h, rough);
#elif MAT == 6
  forestMat(uv, col, h, rough);
#else
  col = vec3(0.0); h = 0.0; rough = 1.0;
#endif
  h = clamp(h, 0.0, 1.0);
}

float waterH(vec2 uv) {
  return 0.5 * gnoise(uv * 5.0, 5.0, 90.0) + 0.3 * gnoise(uv * 11.0, 11.0, 91.0)
       + 0.15 * gnoise(uv * 23.0, 23.0, 92.0) + 0.05 * gnoise(uv * 47.0, 47.0, 93.0);
}

void main() {
  vec2 uv = vUv;
  float e = 1.0 / uSize;
#if MAT < 0
  if (uMode == 2) {
    // macro noise: r, g = fbm at two scales, b = soft cells, a = fine fbm
    vec3 w = worley(uv, 6.0, 20.0);
    gl_FragColor = vec4(fbm(uv, 4.0, 5, 21.0), fbm(uv, 8.0, 4, 22.0), 1.0 - smoothstep(0.0, 0.9, w.x), fbm(uv, 24.0, 3, 23.0));
  } else {
    float h0 = waterH(uv), hx = waterH(uv + vec2(e, 0.0)), hy = waterH(uv + vec2(0.0, e));
    vec2 n = -vec2(hx - h0, hy - h0) / e * 0.06;
    n /= max(1.0, length(n));
    gl_FragColor = vec4(n * 0.5 + 0.5, 1.0, 1.0);
  }
#else
  vec3 col; float h, rough;
  material(uv, col, h, rough);
  // mode 0: albedo + height; mode 1: roughness (normals are derived from the height on the CPU)
  gl_FragColor = uMode == 0 ? vec4(clamp(col, 0.0, 1.0), h) : vec4(rough, rough, rough, 1.0);
#endif
}`;

class Baker {
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quad: THREE.Mesh;
  private mats = new Map<number, THREE.ShaderMaterial>();
  constructor(private renderer: THREE.WebGLRenderer) {
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }
  /** One small program per material (the driver compiles one huge shader very slowly). */
  private mat(id: number) {
    let m = this.mats.get(id);
    if (!m) {
      m = new THREE.ShaderMaterial({
        vertexShader: GEN_VS, fragmentShader: GEN_FS, defines: { MAT: id },
        uniforms: { uMode: { value: 0 }, uSize: { value: 512 } },
        depthTest: false, depthWrite: false,
      });
      this.mats.set(id, m);
    }
    return m;
  }
  bake(size: number, id: number, mode: number, out: Uint8Array, offset: number) {
    const rt = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false, type: THREE.UnsignedByteType });
    const mat = this.mat(mode >= 2 ? -1 : id);
    this.quad.material = mat;
    mat.uniforms.uMode.value = mode; mat.uniforms.uSize.value = size;
    const prev = this.renderer.getRenderTarget();
    const tm = this.renderer.toneMapping;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setRenderTarget(rt);
    this.renderer.render(this.scene, this.cam);
    const buf = new Uint8Array(size * size * 4);
    this.renderer.readRenderTargetPixels(rt, 0, 0, size, size, buf);
    this.renderer.setRenderTarget(prev);
    this.renderer.toneMapping = tm;
    rt.dispose();
    out.set(buf, offset);
  }
  dispose() { for (const m of this.mats.values()) m.dispose(); }
}

/** Height-to-normal strength per layer (bigger = deeper relief). */
const BUMP = [0.0045, 0.0045, 0.006, 0.010, 0.0025, 0.005, 0.0045];

/** Normals from the height channel of a baked albedo layer (tiling finite differences). */
function normalsFromHeight(alb: Uint8Array, rough: Uint8Array, nrm: Uint8Array, o: number, size: number, bump: number) {
  const k = bump * size / 255;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = o + (y * size + x) * 4;
    const h = alb[i + 3];
    const hx = alb[o + (y * size + ((x + 1) % size)) * 4 + 3], hy = alb[o + (((y + 1) % size) * size + x) * 4 + 3];
    let nx = -(hx - h) * k, ny = -(hy - h) * k;
    const l = Math.max(1, Math.hypot(nx, ny));
    nx /= l; ny /= l;
    nrm[i] = Math.round((nx * 0.5 + 0.5) * 255); nrm[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
    nrm[i + 2] = rough[i]; nrm[i + 3] = 255;
  }
}

export interface LandTextures {
  albedo: THREE.DataArrayTexture;
  normal: THREE.DataArrayTexture;
  noise: THREE.DataTexture;
  waterNormal: THREE.DataTexture;
  leaves: THREE.Texture;
}

export function makeTextures(renderer: THREE.WebGLRenderer, size = 512): LandTextures {
  const t0 = performance.now();
  const baker = new Baker(renderer);
  const alb = new Uint8Array(size * size * 4 * LAYERS);
  const nrm = new Uint8Array(size * size * 4 * LAYERS);
  const rough = new Uint8Array(size * size * 4 * LAYERS);
  for (let k = 0; k < LAYERS; k++) {
    const o = k * size * size * 4;
    baker.bake(size, k, 0, alb, o);
    baker.bake(size, k, 1, rough, o);
    normalsFromHeight(alb, rough, nrm, o, size, BUMP[k]);
  }
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const albedo = new THREE.DataArrayTexture(alb, size, size, LAYERS);
  albedo.colorSpace = THREE.SRGBColorSpace;
  const normal = new THREE.DataArrayTexture(nrm, size, size, LAYERS);
  for (const t of [albedo, normal]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = aniso;
    t.needsUpdate = true;
  }

  const nsz = 256;
  const nbuf = new Uint8Array(nsz * nsz * 4);
  baker.bake(nsz, 0, 2, nbuf, 0);
  const noise = new THREE.DataTexture(nbuf, nsz, nsz, THREE.RGBAFormat);
  const wbuf = new Uint8Array(nsz * nsz * 4);
  baker.bake(nsz, 0, 3, wbuf, 0);
  const waterNormal = new THREE.DataTexture(wbuf, nsz, nsz, THREE.RGBAFormat);
  for (const t of [noise, waterNormal]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = aniso;
    t.needsUpdate = true;
  }
  baker.dispose();
  const leaves = leafAtlas();
  leaves.anisotropy = aniso;
  console.info(`[living land] textures generated in ${(performance.now() - t0).toFixed(0)} ms`);
  return { albedo, normal, noise, waterNormal, leaves };
}

// ------------------------------------------------------------------ foliage atlas (canvas 2D)

/**
 * 1024×1024 atlas, canvas y down (flipY puts canvas top at v = 1):
 *  top-left     (u 0..0.5, v 0.5..1): broadleaf leaf cluster (alpha)
 *  top-right    (u 0.5..1, v 0.5..1): conifer sprig, stem at the left edge, tip at the right (alpha)
 *  bottom-left  (u 0..0.5, v 0..0.5): bark, opaque
 *  bottom-right (u 0.5..1, v 0..0.5): dense foliage, opaque (inner crown volume)
 */
export const ATLAS = {
  leaf: [0.02, 0.52, 0.48, 0.98] as const,
  pine: [0.51, 0.52, 0.99, 0.98] as const,
  bark: [0.03, 0.03, 0.47, 0.47] as const,
  mass: [0.53, 0.03, 0.97, 0.47] as const,
};

function leafAtlas() {
  const S = 1024, H = S / 2;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d')!;
  let seed = 12345;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  g.clearRect(0, 0, S, S);
  const leaf = (x: number, y: number, len: number, wid: number, rot: number, fill: string, vein: string) => {
    g.save(); g.translate(x, y); g.rotate(rot);
    g.fillStyle = fill;
    g.beginPath(); g.moveTo(-len, 0); g.quadraticCurveTo(0, -wid, len, 0); g.quadraticCurveTo(0, wid, -len, 0); g.fill();
    g.strokeStyle = vein; g.lineWidth = 0.8;
    g.beginPath(); g.moveTo(-len, 0); g.lineTo(len, 0); g.stroke();
    g.restore();
  };

  // --- broadleaf cluster: many small leaves, darker inside, lit from the top, ragged outline
  const cx = H / 2, cy = H / 2, R = H * 0.46;
  g.strokeStyle = 'rgba(55,42,30,1)';
  for (let i = 0; i < 9; i++) {
    const a = rnd() * Math.PI * 2;
    g.lineWidth = 2 + rnd() * 2;
    g.beginPath(); g.moveTo(cx, cy + R * 0.2); g.lineTo(cx + Math.cos(a) * R * 0.75, cy + Math.sin(a) * R * 0.7); g.stroke();
  }
  for (let i = 0; i < 1700; i++) {
    const a = rnd() * Math.PI * 2;
    const rr = Math.pow(rnd(), 0.55) * R * (0.8 + 0.2 * Math.sin(a * 5 + 1.3));
    const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr * 0.92;
    const depth = i / 1700;
    const lit = 0.6 + 0.4 * depth - 0.25 * ((y - cy) / R);
    const hue = 72 + rnd() * 28, sat = 22 + rnd() * 20, lum = (15 + rnd() * 11) * lit + 3;
    leaf(x, y, 9 + rnd() * 9, (9 + rnd() * 9) * 0.45, rnd() * Math.PI * 2, `hsl(${hue}, ${sat}%, ${lum}%)`, `hsla(${hue}, ${sat}%, ${lum * 0.7}%, 0.6)`);
  }

  // --- conifer sprig: fills a tapering wedge, stem on the left edge, many needles plus side shoots
  const x0 = H + 6, x1 = S - 8, my = H / 2;
  const needle = (x: number, y: number, ang: number, l: number) => {
    const lum = 9 + rnd() * 13;
    g.strokeStyle = `hsl(${98 + rnd() * 34}, ${20 + rnd() * 16}%, ${lum}%)`;
    g.lineWidth = 2 + rnd() * 1.8;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(ang) * l, y + Math.sin(ang) * l); g.stroke();
  };
  const shoots = 14;
  for (let s = 0; s < shoots; s++) {
    // side shoots leave the main stem at an angle, alternating sides
    const u = 0.04 + (s / shoots) * 0.85;
    const sx = x0 + u * (x1 - x0);
    const half = (1 - u) * H * 0.42 + H * 0.05;
    const side = s % 2 ? 1 : -1;
    const ex = sx + half * 0.55, ey = my + side * half * 0.9;
    for (let i = 0; i < 70; i++) {
      const t = rnd();
      const px = sx + (ex - sx) * t, py = my + (ey - my) * t;
      needle(px, py, Math.atan2(ey - my, ex - sx) + (rnd() < 0.5 ? -1 : 1) * (0.5 + rnd() * 0.5), 10 + rnd() * 16 * (1 - t * 0.5));
    }
  }
  for (let i = 0; i < 700; i++) {
    const u = rnd();
    const px = x0 + u * (x1 - x0);
    needle(px, my + (rnd() - 0.5) * 8, (rnd() < 0.5 ? -1 : 1) * (0.5 + rnd() * 0.7), 10 + rnd() * 20 * (1 - u * 0.6));
  }
  g.strokeStyle = 'rgb(66,48,32)'; g.lineWidth = 4;
  g.beginPath(); g.moveTo(x0, my); g.lineTo(x1 - 40, my); g.stroke();

  // --- bark: vertical furrows
  g.fillStyle = 'rgb(74,60,48)';
  g.fillRect(0, H, H, H);
  for (let i = 0; i < 1400; i++) {
    const x = rnd() * H, y = H + rnd() * H, l = 20 + rnd() * 90;
    const v = 30 + rnd() * 70;
    g.strokeStyle = `rgba(${v + 8},${v * 0.86},${v * 0.7},0.55)`;
    g.lineWidth = 1 + rnd() * 4;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + (rnd() - 0.5) * 6, y + l); g.stroke();
  }
  // --- dense foliage mass: dark leaves over darker shade, opaque
  g.fillStyle = 'rgb(24,32,16)';
  g.fillRect(H, H, H, H);
  for (let i = 0; i < 2600; i++) {
    const x = H + rnd() * H, y = H + rnd() * H;
    const hue = 78 + rnd() * 40, sat = 18 + rnd() * 18, lum = 9 + rnd() * 15;
    leaf(x, y, 7 + rnd() * 8, (7 + rnd() * 8) * 0.45, rnd() * Math.PI * 2, `hsl(${hue}, ${sat}%, ${lum}%)`, `hsla(${hue}, ${sat}%, ${lum * 0.7}%, 0.6)`);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}
