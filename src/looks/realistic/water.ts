import * as THREE from 'three';
import type { GroundUniforms } from '../../render/effects';
import type { Terrain } from '../../core/terrain';
import { LAND_GLSL, LandData, WxU } from './ground';
import { LandTextures } from './landTextures';

/**
 * Water: two scrolling samples of a generated wave normal map, Fresnel reflection of a sky gradient,
 * a sharp sun glint, depth-tinted colour and opacity from the terrain height under each pixel,
 * and broken foam along the shoreline. Exposes `color` so the base renderer can tint it for the war table.
 */
export function waterMaterial(tex: LandTextures, data: LandData, ground: GroundUniforms, terr: Terrain, sunDir: THREE.Vector3, wx: WxU) {
  const color = new THREE.Color(0x3f7fa6);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    uniforms: Object.assign(THREE.UniformsUtils.clone(THREE.UniformsLib.fog), {
      uWN: { value: tex.waterNormal }, uNoise: { value: tex.noise }, uHeight: { value: data.height }, uCtrl: { value: data.ctrl }, uCrop: data.crop, uCropBox: data.cropBox,
      uTerr: { value: new THREE.Vector3(terr.extent, terr.res, terr.n) },
      uTime: { value: 0 }, uLevel: { value: terr.waterLevel }, uSun: { value: sunDir },
      uInk: { value: color }, uTable: ground.uTable,
      uSkyA: { value: new THREE.Color(0.70, 0.80, 0.88) }, uSkyB: { value: new THREE.Color(0.32, 0.50, 0.74) }, uGlint: { value: 1 },
      uRain: wx.uRain, uWx: wx.uWx,
    }),
    vertexShader: /* glsl */`
varying vec3 vWP;
#include <fog_pars_vertex>
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWP = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
    fragmentShader: /* glsl */`
varying vec3 vWP;
uniform sampler2D uWN; uniform float uTime; uniform float uLevel; uniform vec3 uSun; uniform vec3 uInk; uniform float uTable;
uniform vec3 uSkyA; uniform vec3 uSkyB; uniform float uGlint; uniform float uRain; uniform float uWx;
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
${LAND_GLSL}
#include <common>
#include <fog_pars_fragment>
void main() {
  vec2 xz = vWP.xz;
  float depth = uLevel - terrainH(xz);
  vec2 n1 = texture(uWN, xz / 23.0 + uTime * vec2(0.011, 0.006)).xy * 2.0 - 1.0;
  vec2 n2 = texture(uWN, xz / 9.0 * mat2(0.8, -0.6, 0.6, 0.8) - uTime * vec2(0.017, -0.012)).xy * 2.0 - 1.0;
  vec2 nn = (n1 + n2 * 0.7) * mix(0.45, 1.0, smoothstep(0.0, 2.5, depth)) * mix(1.0, 0.6, uWx);
  if (uRain > 0.0) nn += (wxRipple(xz * 1.3, uTime) + wxRipple(xz * 1.9 + 3.0, uTime * 0.9)) * uRain * 0.6;
  vec3 N = normalize(vec3(nn.x, 1.0, nn.y));
  vec3 V = normalize(cameraPosition - vWP);
  float NV = max(dot(N, V), 0.0);
  float fres = 0.02 + 0.98 * pow(1.0 - NV, 5.0);
  vec3 R = reflect(-V, N);
  vec3 sky = mix(uSkyA, uSkyB, smoothstep(0.0, 0.7, R.y));
  #ifdef USE_FOG
  // golden hour: reflect the same sky the dome shows (blue away from the sun, amber toward it)
  vec3 Rh = normalize(vec3(R.x, max(R.y, 0.02), R.z));
  vec3 gsky = mix(gHaze(Rh), vec3(0.10, 0.23, 0.55), pow(clamp(R.y, 0.0, 1.0), 0.5)) * 0.75;
  sky = mix(gsky, sky, uWx);
  #endif
  float spec = (pow(max(dot(R, normalize(uSun)), 0.0), 400.0) * 6.0 + pow(max(dot(R, normalize(uSun)), 0.0), 40.0) * 0.15) * uGlint;
  vec3 deep = vec3(0.012, 0.03, 0.04), shallow = vec3(0.09, 0.16, 0.13);
  float dk = 1.0 - exp(-max(depth, 0.0) * 0.45);
  vec3 body = mix(shallow, deep, dk) * (0.75 + 0.5 * max(uSun.y, 0.0));
  vec3 col = mix(body, sky, fres) + vec3(1.0, 0.95, 0.85) * spec;
  float alpha = mix(0.35, 0.92, smoothstep(0.0, 2.0, depth));
  alpha = max(alpha, fres);
  // shoreline foam, broken up and pulsing
  vec4 m = texture(uNoise, xz / 9.0 + vec2(uTime * 0.012, uTime * 0.004));
  vec4 m3 = texture(uNoise, xz / 3.1 - vec2(uTime * 0.02, 0.0));
  float reach = 0.35 + 0.3 * sin(uTime * 0.7 + m.r * 9.0);
  float band = 1.0 - smoothstep(0.0, reach, depth);
  float foam = band * smoothstep(0.5, 0.75, m3.a * 0.6 + m.g * 0.4 + band * 0.25);
  col = mix(col, vec3(0.85, 0.88, 0.86), foam * 0.8);
  alpha = max(alpha, foam * 0.9);
  alpha *= smoothstep(-0.05, 0.04, depth);
  col = mix(col, uInk, uTable);
  alpha = mix(alpha, 0.85, uTable);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`,
  });
  // the base renderer recolours the water towards the war-table ink through material.color
  (mat as any).color = color;
  return mat;
}
