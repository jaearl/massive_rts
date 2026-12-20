import * as THREE from 'three';
import { DYING, FALL_TIME } from './menDying';
import { LAYERS, SURFACE, materialAtlas } from './menTextures';

/** Linear-space vec3 literal from an sRGB hex. */
function v3(hex: number) {
  const c = new THREE.Color(hex);
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
}

export const shared = {
  uTime: { value: 0 },
  uAtlas: { value: null as THREE.DataArrayTexture | null },
  /** Crowd occupancy map (grey weather: inner ranks of a dense block see less sky). */
  uOcc: { value: null as THREE.Texture | null },
  uHalf: { value: 450 },
  /** Weather 0 = golden, 1 = grey. */
  uWx: { value: 0 },
};

/**
 * Vertex-side animation and per-soldier variation. Instance data iData = (seed, moving, fighting, shooting),
 * the three states are smoothed 0..1 blends written by the CPU.
 */
const ANIM = /* glsl */`
uniform float uTime;
uniform sampler2D uOcc; uniform float uHalf; uniform float uWx;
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
  #ifdef DYING
  // the models of the dying have extra joints: map them back to the living rigs
  rig = rig == 4 ? 0 : 1;
  if (limb == 16) limb = 3; else if (limb == 17) limb = 4;
  if (int(aAnim.w + 0.5) == 6 && limb != 5) limb = 0;
  #endif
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
  #ifdef DYING
  float high = mix(position.y, animPos.y, gLie);
  float ao = mix(aAnim.w > 6.5 ? 1.0 : 0.55 + 0.45 * smoothstep(0.05, 1.0, high), 0.72 + 0.28 * smoothstep(0.0, 1.6, high), aAnim.w > 6.5 ? 1.0 : gLie);
  #else
  float high = position.y;
  float ao = aAnim.w > 1.5 ? 0.72 + 0.28 * smoothstep(0.0, 1.6, high) : 0.55 + 0.45 * smoothstep(0.05, 1.0, high);
  #endif
  #ifdef USE_INSTANCING
  if (uWx > 0.0) {
    vec3 ip = vec3(instanceMatrix[3]);
    float occ = texture(uOcc, (ip.xz + uHalf) / (2.0 * uHalf)).r;
    ao *= 1.0 - 0.38 * uWx * smoothstep(0.2, 1.0, occ) * (1.0 - smoothstep(0.4, 2.6, high));
  }
  #endif
  vColor.rgb = c * ao;
  vTeam = tm;
}
`;

const FRAG_HEAD = /* glsl */`
precision highp sampler2DArray;
uniform sampler2DArray uAtlas;
varying vec3 vTex;
varying float vTeam;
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

/**
 * Buildings (iData = seed, cut, ruin, fire): drawn only up to `cut` metres (0: whole) while they go up. `ruin` 0 to 1 knocks
 * holes and blackens them; 1 is a burnt-out shell with ragged walls.
 */
const HOUSE_V = 'varying vec3 vL;\nvarying vec4 vB;\n';
const HOUSE_F = /* glsl */`
varying vec3 vL; varying vec4 vB;
float hN(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float vN(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hN(i), hN(i + vec3(1,0,0)), f.x), mix(hN(i + vec3(0,1,0)), hN(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hN(i + vec3(0,0,1)), hN(i + vec3(1,0,1)), f.x), mix(hN(i + vec3(0,1,1)), hN(i + vec3(1,1,1)), f.x), f.y), f.z);
}
void cutHouse() {
  if (vB.y > 0.0 && vL.y > vB.y) discard;
  float r = vB.z;
  if (r <= 0.0) return;
  vec3 q = vL + vB.x * 37.0;
  if (r > 0.99) { if (vL.y > 0.5 + 3.4 * pow(vN(vec3(q.x * 0.9, 0.0, q.z * 0.9)), 1.6) + 0.35 * vN(q * 3.0)) discard; }
  else if (vL.y > 1.0 && vN(q * 0.85) * 0.75 + vN(q * 2.6) * 0.25 < (r - 0.12) * 0.62 * smoothstep(0.8, 4.0, vL.y)) discard;
}
`;

const PRE = (dying: boolean) => (dying ? '#define DYING\n' + ANIM + DYING : ANIM);

/** The single physically-based material every soldier, horse and building uses (and a variant for the dying and the dead). */
export function menMaterial(dying = false, house = false) {
  shared.uAtlas.value = materialAtlas();
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0, side: house ? THREE.DoubleSide : THREE.FrontSide });
  // ambient and reflections come from the scene's sky environment (see atmosphere.ts)
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = shared.uTime;
    sh.uniforms.uAtlas = shared.uAtlas;
    sh.uniforms.uOcc = shared.uOcc; sh.uniforms.uHalf = shared.uHalf; sh.uniforms.uWx = shared.uWx;
    sh.vertexShader = PRE(dying) + 'attribute vec3 iColor;\nvarying vec3 vTex;\nvarying float vTeam;\n' + sh.vertexShader
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(normal);\nvec3 animPos = vec3(position);\n' + (dying ? 'die' : 'animate') + '(animPos, objectNormal);')
      // the dying are shaded by where they lie, so their colours come after the pose
      .replace('#include <begin_vertex>', 'vec3 transformed = animPos;' + (dying ? '\n' + VARY : ''))
      .replace('#include <color_vertex>', '#include <color_vertex>\n' + (dying ? '' : VARY) + '\nvTex = vec3(uv, aPart.x);');
    sh.fragmentShader = FRAG_HEAD + sh.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
  int layer = int(vTex.z + 0.5);
  vec4 tx = texture(uAtlas, vTex);
  diffuseColor.rgb *= tx.rgb * 2.0;`)
      // dyed cloth keeps a little light of its own, so men under trees and in long shadows still show their side
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += diffuseColor.rgb * vTeam * 0.3;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = ROUGH[layer] * (1.15 - 0.3 * tx.a);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = METAL[layer];')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  if (BUMP[layer] > 0.0) normal = bumpN(-vViewPosition, normal, vec2(dFdx(tx.a), dFdy(tx.a)) * BUMP[layer] * 0.02, faceDirection);`);
  };
  const men = m.onBeforeCompile;
  if (house) m.onBeforeCompile = (sh, r) => { men.call(m, sh, r); houseShader(sh, true); };
  m.customProgramCacheKey = () => (house ? 'realistic-house' : dying ? 'realistic-men-dying' : 'realistic-men');
  return m;
}

function houseShader(sh: { vertexShader: string; fragmentShader: string }, lit: boolean) {
  sh.vertexShader = HOUSE_V + sh.vertexShader.replace('#include <project_vertex>', 'vL = position; vB = iData;\n#include <project_vertex>');
  sh.fragmentShader = HOUSE_F + sh.fragmentShader.replace('#include <clipping_planes_fragment>', 'cutHouse();\n#include <clipping_planes_fragment>');
  if (!lit) return;
  sh.fragmentShader = sh.fragmentShader.replace('totalEmissiveRadiance += diffuseColor.rgb * vTeam * 0.3;', `totalEmissiveRadiance += diffuseColor.rgb * vTeam * 0.3;
  if (vB.z > 0.0) {
    float soot = smoothstep(0.75, 0.2, vN(vL * 0.8 + vB.x * 11.0) - vB.z * 0.45);
    diffuseColor.rgb *= mix(1.0, 0.16, soot * min(1.0, vB.z * 1.3));
  }
  if (vB.w > 0.0) {
    float g = vN(vec3(vL.x * 1.3, vL.y * 1.1 - uFlame * 1.6, vL.z * 1.3));
    totalEmissiveRadiance += vec3(1.0, 0.32, 0.05) * smoothstep(0.62, 0.95, g) * vB.w * 2.6;
  }`).replace('varying vec3 vL;', 'uniform float uFlame; varying vec3 vL;');
  (sh as unknown as { uniforms: Record<string, unknown> }).uniforms.uFlame = shared.uTime;
}

/** Shadow-pass material that animates exactly like the main one (so pikes cast moving shadows). */
export function menDepthMaterial(dying = false, house = false) {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = shared.uTime;
    sh.uniforms.uOcc = shared.uOcc; sh.uniforms.uHalf = shared.uHalf; sh.uniforms.uWx = shared.uWx;
    sh.vertexShader = PRE(dying) + sh.vertexShader
      .replace('#include <begin_vertex>', 'vec3 transformed = vec3(position);\n{ vec3 nn = vec3(0.0, 1.0, 0.0); ' + (dying
        // the shadow of a man at rest shrinks into the ground before the shadowless lying meshes take over
        ? `die(transformed, nn); float g = dot(iMove.xy, transformed.xz); transformed.y = mix(transformed.y, g - 0.02, smoothstep(${(FALL_TIME - 0.8).toFixed(2)}, ${(FALL_TIME - 0.05).toFixed(2)}, iFall.x));`
        : 'animate(transformed, nn);') + ' }');
  };
  const men = m.onBeforeCompile;
  if (house) m.onBeforeCompile = (sh, r) => { men.call(m, sh, r); houseShader(sh, false); };
  m.customProgramCacheKey = () => (house ? 'realistic-house-depth' : dying ? 'realistic-men-dying-depth' : 'realistic-men-depth');
  return m;
}
