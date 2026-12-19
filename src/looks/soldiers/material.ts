import * as THREE from 'three';
import { LAYERS, SURFACE, materialAtlas } from './textures';

/** Linear-space vec3 literal from an sRGB hex. */
function v3(hex: number) {
  const c = new THREE.Color(hex);
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
}

export const shared = {
  uTime: { value: 0 },
  uAtlas: { value: null as THREE.DataArrayTexture | null },
};

/**
 * Vertex-side animation and per-soldier variation. Instance data iData = (seed, moving, fighting, shooting),
 * the three states are smoothed 0..1 blends written by the CPU.
 */
const ANIM = /* glsl */`
uniform float uTime;
attribute vec4 aPart;
attribute vec4 aAnim;
attribute vec4 iData;
vec3 rotX(vec3 p, float a, vec2 piv) {
  vec2 q = p.yz - piv; float c = cos(a), s = sin(a);
  return vec3(p.x, vec2(q.x * c - q.y * s, q.x * s + q.y * c) + piv);
}
vec3 nrotX(vec3 n, float a) { float c = cos(a), s = sin(a); return vec3(n.x, n.y * c - n.z * s, n.y * s + n.z * c); }
float hashS(float s, float k) { return fract(sin(s * 91.7 + k * 13.1) * 43758.5453); }
void animate(inout vec3 p, inout vec3 n) {
  float seed = iData.x, mv = iData.y, ft = iData.z, sh = iData.w;
  int limb = int(aAnim.x + 0.5); int rig = int(aAnim.w + 0.5); int vk = int(aPart.y + 0.5);
  vec2 piv = aAnim.yz;
  // helmet choice: A / B / bare-headed (cap, hood or coif)
  float hh = hashS(seed, 3.0);
  if ((vk == 3 && hh >= 0.45) || (vk == 4 && (hh < 0.45 || hh >= 0.8)) || (vk == 5 && hh < 0.8)) { p = vec3(0.0, 1.5, 0.0); return; }
  if (rig == 2) return;
  float ph = uTime * 6.2 + seed * 40.0;           // stride
  float sw = sin(ph);
  float fph = uTime * (4.0 + 1.5 * hashS(seed, 5.0)) + seed * 73.0; // weapon cycle, everyone a bit out of step
  float cyc = fract(fph / 6.2832);
  float raise = cyc < 0.7 ? smoothstep(0.0, 0.7, cyc) : 1.0 - smoothstep(0.7, 0.82, cyc); // slow wind-up, fast blow
  float a = 0.0; vec3 off = vec3(0.0);
  if (rig == 1) {
    float gph = uTime * 8.5 + seed * 20.0;
    if (limb == 6) a = sin(gph) * 0.75 * mv;
    else if (limb == 7) a = sin(gph + 0.6) * 0.75 * mv;
    else if (limb == 8) a = sin(gph + 3.4) * 0.65 * mv;
    else if (limb == 9) a = sin(gph + 4.0) * 0.65 * mv;
    else if (limb == 10) a = sin(gph + 1.0) * 0.14 * mv - 0.05 * ft;
    else if (limb == 14) a = sin(gph * 0.5) * 0.25 * mv + 0.2 * sin(uTime * 1.3 + seed * 9.0);
    else if (limb == 4) a = -ft * (0.6 + 1.9 * raise);
    else if (limb == 5) { a = mix(-0.05, 1.42, ft); off.z = ft * 0.35 * max(0.0, sin(fph)); }
  } else {
    if (limb == 1) a = sw * 0.5 * mv;
    else if (limb == 2) a = -sw * 0.5 * mv;
    else if (limb == 3) a = -sw * 0.25 * mv * (1.0 - ft) - 0.55 * ft;
    else if (limb == 4) a = sw * 0.32 * mv * (1.0 - ft) - ft * (0.7 + 1.9 * raise);
    else if (limb == 5) {
      // pike: carried upright on the march, levelled and thrust in melee
      a = mix(-0.06 + 0.04 * sw * mv + (hashS(seed, 7.0) - 0.5) * 0.1, 1.38 + (hashS(seed, 8.0) - 0.5) * 0.08, ft);
      off.y = ft * 0.12;
      off.z = ft * 0.45 * max(0.0, sin(fph));
    }
    else if (limb == 11) a = mix(-sw * 0.2 * mv, -1.45, sh) - 0.6 * ft;
    else if (limb == 12) {
      float draw = smoothstep(0.1, 0.8, cyc);
      a = mix(sw * 0.3 * mv - ft * (0.7 + 1.6 * raise), -1.45, sh);
      off.z = -sh * 0.35 * draw;
    }
    else if (limb == 15) {
      // the bow follows the hand but stays upright
      float ab = mix(-sw * 0.2 * mv, -1.45, sh) - 0.6 * ft;
      vec3 hr = vec3(0.0, piv.x - 0.5, piv.y + 0.08);
      off = rotX(hr, ab, piv) - hr;
    }
    else if (limb == 13) a = -(0.5 + 1.6 * raise) * ft - sw * 0.3 * mv * (1.0 - ft);
  }
  if (a != 0.0) { p = rotX(p, a, piv); n = nrotX(n, a); }
  p += off;
  if (rig == 1) {
    // the horse rocks and bounds at the gallop; the rider rises with it
    float gph = uTime * 8.5 + seed * 20.0;
    float pitch = 0.05 * sin(gph) * mv;
    p = rotX(p, pitch, vec2(1.1, 0.0)); n = nrotX(n, pitch);
    p.y += (0.08 * sin(gph * 2.0) + 0.03) * mv;
  } else p.y += abs(sw) * 0.05 * mv;
}
`;

const VARY = /* glsl */`
{
  float seed = iData.x;
  int vk = int(aPart.y + 0.5);
  float h1 = hashS(seed, 11.0), h2 = hashS(seed, 12.0), h3 = hashS(seed, 13.0);
  vec3 c = vColor.rgb;
  if (vk == 1) c = mix(mix(${v3(0xe8bfa0)}, ${v3(0xc99272)}, h1), ${v3(0x8a5a3c)}, h2 * h2 * 0.6);
  else if (vk == 2) c = h1 < 0.3 ? ${v3(0x3a2a1c)} : h1 < 0.55 ? ${v3(0x5c4026)} : h1 < 0.75 ? ${v3(0x1e1a17)} : h1 < 0.9 ? ${v3(0x9a7444)} : ${v3(0x8c8580)};
  else if (vk == 6) c = h2 < 0.25 ? ${v3(0x4e4438)} : h2 < 0.5 ? ${v3(0x6b5a44)} : h2 < 0.75 ? ${v3(0x3e4038)} : ${v3(0x7a6a52)};
  else if (vk == 7) c = h1 < 0.3 ? ${v3(0x5a3a22)} : h1 < 0.55 ? ${v3(0x7a4a2a)} : h1 < 0.7 ? ${v3(0x2a221c)} : h1 < 0.85 ? ${v3(0x9a8a78)} : ${v3(0xa0703c)};
  else if (vk == 8) c *= 0.75 + 0.5 * h3;
  else if (vk == 9) c = mix(${v3(0x6d6248)}, ${v3(0x8a7a5a)}, h2) * (0.85 + 0.3 * h3);
  // team cloth: dyed, faded and soiled differently on every man
  float tm = aPart.z;
  if (tm > 0.0) {
    vec3 t = c * iColor * (0.78 + 0.32 * h2);
    float lum = dot(t, vec3(0.3, 0.59, 0.11));
    t = mix(t, vec3(lum) * vec3(1.05, 1.0, 0.9), 0.08 + 0.15 * h3);
    c = mix(c, t, tm);
  }
  // cheap ambient occlusion: darker toward the feet and under the horse
  float ao = aAnim.w > 1.5 ? 0.72 + 0.28 * smoothstep(0.0, 1.6, position.y) : 0.55 + 0.45 * smoothstep(0.05, 1.0, position.y);
  vColor.rgb = c * ao;
}
`;

const FRAG_HEAD = /* glsl */`
precision highp sampler2DArray;
uniform sampler2DArray uAtlas;
varying vec3 vTex;
const float ROUGH[${LAYERS}] = float[](${SURFACE.map((s) => s[0].toFixed(3)).join(', ')});
const float METAL[${LAYERS}] = float[](${SURFACE.map((s) => s[1].toFixed(3)).join(', ')});
const float BUMP[${LAYERS}] = float[](${SURFACE.map((s) => s[2].toFixed(3)).join(', ')});
vec3 bumpN(vec3 surf_pos, vec3 surf_norm, vec2 dHdxy, float faceDirection) {
  vec3 vSigmaX = normalize(dFdx(surf_pos)); vec3 vSigmaY = normalize(dFdy(surf_pos));
  vec3 R1 = cross(vSigmaY, surf_norm); vec3 R2 = cross(surf_norm, vSigmaX);
  float fDet = dot(vSigmaX, R1) * faceDirection;
  vec3 vGrad = sign(fDet) * (dHdxy.x * R1 + dHdxy.y * R2);
  return normalize(abs(fDet) * surf_norm - vGrad);
}
`;

let envTex: THREE.Texture | null = null;
/** A tiny procedural sky environment (PMREM) so steel and mail have something to reflect. */
export function skyEnv(renderer: THREE.WebGLRenderer) {
  if (envTex) return envTex;
  const sc = new THREE.Scene();
  const geo = new THREE.SphereGeometry(10, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `varying vec3 vD; void main(){
      float y = vD.y;
      vec3 sky = mix(vec3(0.55,0.66,0.78), vec3(0.28,0.42,0.62), smoothstep(0.0, 0.9, y));
      vec3 ground = mix(vec3(0.24,0.25,0.16), vec3(0.16,0.15,0.11), smoothstep(0.0,-0.6,y));
      vec3 c = y > 0.0 ? sky : ground;
      c = mix(c, vec3(0.62,0.66,0.66), exp(-abs(y) * 14.0) * 0.6); // bright haze at the horizon
      vec3 sd = normalize(vec3(-0.45, 0.8, 0.3));
      c += vec3(4.0, 3.6, 3.0) * pow(max(0.0, dot(vD, sd)), 400.0);
      gl_FragColor = vec4(c, 1.0); }`,
  });
  sc.add(new THREE.Mesh(geo, mat));
  const pm = new THREE.PMREMGenerator(renderer);
  envTex = pm.fromScene(sc, 0, 0.1, 100).texture;
  pm.dispose();
  return envTex;
}

/** The single physically-based material every soldier, horse and building uses. */
export function menMaterial(renderer: THREE.WebGLRenderer) {
  shared.uAtlas.value = materialAtlas();
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 });
  m.envMap = skyEnv(renderer);
  m.envMapIntensity = 1.0;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = shared.uTime;
    sh.uniforms.uAtlas = shared.uAtlas;
    sh.vertexShader = ANIM + 'attribute vec3 iColor;\nvarying vec3 vTex;\n' + sh.vertexShader
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(normal);\nvec3 animPos = vec3(position);\nanimate(animPos, objectNormal);')
      .replace('#include <begin_vertex>', 'vec3 transformed = animPos;')
      .replace('#include <color_vertex>', '#include <color_vertex>\n' + VARY + '\nvTex = vec3(uv, aPart.x);');
    sh.fragmentShader = FRAG_HEAD + sh.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
  int layer = int(vTex.z + 0.5);
  vec4 tx = texture(uAtlas, vTex);
  diffuseColor.rgb *= tx.rgb * 2.0;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = ROUGH[layer] * (1.15 - 0.3 * tx.a);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = METAL[layer];')
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n  iblIrradiance *= 0.3; // the sky env is for reflections; diffuse ambient comes from the hemisphere light')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  if (BUMP[layer] > 0.0) normal = bumpN(-vViewPosition, normal, vec2(dFdx(tx.a), dFdy(tx.a)) * BUMP[layer] * 0.02, faceDirection);`);
  };
  m.customProgramCacheKey = () => 'men-at-arms-v1';
  return m;
}

/** Shadow-pass material that animates exactly like the main one (so pikes cast moving shadows). */
export function menDepthMaterial() {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = shared.uTime;
    sh.vertexShader = ANIM + sh.vertexShader
      .replace('#include <begin_vertex>', 'vec3 transformed = vec3(position);\n{ vec3 nn = vec3(0.0, 1.0, 0.0); animate(transformed, nn); }');
  };
  m.customProgramCacheKey = () => 'men-at-arms-depth-v1';
  return m;
}
