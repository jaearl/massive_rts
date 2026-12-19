import * as THREE from 'three';
import type { GroundUniforms } from '../../render/effects';
import type { Terrain } from '../../core/terrain';
import { LAND_GLSL, LandData } from './ground';
import { LandTextures } from './textures';

/**
 * Water: two scrolling samples of a generated wave normal map, Fresnel reflection of a sky gradient,
 * a sharp sun glint, depth-tinted colour and opacity from the terrain height under each pixel,
 * and broken foam along the shoreline. Exposes `color` so the base renderer can tint it for the war table.
 */
export function waterMaterial(tex: LandTextures, data: LandData, ground: GroundUniforms, terr: Terrain, sunDir: THREE.Vector3) {
  const color = new THREE.Color(0x3f7fa6);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    uniforms: Object.assign(THREE.UniformsUtils.clone(THREE.UniformsLib.fog), {
      uWN: { value: tex.waterNormal }, uNoise: { value: tex.noise }, uHeight: { value: data.height }, uCtrl: { value: data.ctrl },
      uTerr: { value: new THREE.Vector3(terr.extent, terr.res, terr.n) },
      uTime: { value: 0 }, uLevel: { value: terr.waterLevel }, uSun: { value: sunDir },
      uInk: { value: color }, uTable: ground.uTable,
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
${LAND_GLSL}
#include <common>
#include <fog_pars_fragment>
void main() {
  vec2 xz = vWP.xz;
  float depth = uLevel - terrainH(xz);
  vec2 n1 = texture(uWN, xz / 23.0 + uTime * vec2(0.011, 0.006)).xy * 2.0 - 1.0;
  vec2 n2 = texture(uWN, xz / 9.0 * mat2(0.8, -0.6, 0.6, 0.8) - uTime * vec2(0.017, -0.012)).xy * 2.0 - 1.0;
  vec2 nn = (n1 + n2 * 0.7) * mix(0.45, 1.0, smoothstep(0.0, 2.5, depth));
  vec3 N = normalize(vec3(nn.x, 1.0, nn.y));
  vec3 V = normalize(cameraPosition - vWP);
  float NV = max(dot(N, V), 0.0);
  float fres = 0.02 + 0.98 * pow(1.0 - NV, 5.0);
  vec3 R = reflect(-V, N);
  vec3 sky = mix(vec3(0.70, 0.80, 0.88), vec3(0.32, 0.50, 0.74), smoothstep(0.0, 0.7, R.y));
  float spec = pow(max(dot(R, normalize(uSun)), 0.0), 400.0) * 6.0 + pow(max(dot(R, normalize(uSun)), 0.0), 40.0) * 0.15;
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
