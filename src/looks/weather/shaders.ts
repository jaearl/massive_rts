import * as THREE from 'three';

/** Uniforms shared by every weather-patched material (one object, so updating it updates all). */
export interface WxUniforms {
  uTime: { value: number };
  uOcc: { value: THREE.Texture };
  uHalf: { value: number };
  uDetail: { value: THREE.Texture };
  uRain: { value: number };
  uSkyLo: { value: THREE.Color };
  uSkyHi: { value: THREE.Color };
}

// small noise helpers shared by the patched shaders
const NOISE = `
float wxHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float wxNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(wxHash(i), wxHash(i + vec2(1.0, 0.0)), f.x), mix(wxHash(i + vec2(0.0, 1.0)), wxHash(i + vec2(1.0, 1.0)), f.x), f.y); }
`;

/**
 * Replace three's fog with aerial haze plus a drifting ground mist that pools in low ground.
 * Needs only the stock fog uniforms, so it reaches every fogged material (ground, units, dust, banners).
 * The Fog object is rigged so fogNear carries the clock and fogFar the war-table blend (see MistFog).
 * Only call this when the Grey morning look is active.
 */
export function installMistFog() {
  const C = THREE.ShaderChunk as unknown as Record<string, string>;
  C.fog_pars_vertex = `
#ifdef USE_FOG
varying float vFogDepth; varying vec3 vFogWP;
#endif`;
  C.fog_vertex = `
#ifdef USE_FOG
vFogDepth = - mvPosition.z;
vFogWP = cameraPosition + transpose(mat3(viewMatrix)) * mvPosition.xyz;
#endif`;
  C.fog_pars_fragment = `
#ifdef USE_FOG
uniform vec3 fogColor; varying float vFogDepth; varying vec3 vFogWP;
uniform float fogNear; uniform float fogFar;
float mfHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float mfNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mfHash(i), mfHash(i + vec2(1.0, 0.0)), f.x), mix(mfHash(i + vec2(0.0, 1.0)), mfHash(i + vec2(1.0, 1.0)), f.x), f.y); }
#endif`;
  C.fog_fragment = `
#ifdef USE_FOG
{
  float mfT = fogNear;
  float mfTbl = clamp((fogFar - 1100.0) / 1600.0, 0.0, 1.0);
  vec3 mfRd = vFogWP - cameraPosition;
  float mfDist = length(mfRd);
  // aerial haze: starts beyond the area the camera looks at, so the battle stays crisp
  float mfStart = max(110.0, cameraPosition.y * 1.2);
  float mfHaze = 1.0 - exp(-max(mfDist - mfStart, 0.0) * 0.0026);
  mfHaze = mix(mfHaze, smoothstep(380.0 + 900.0 * mfTbl, fogFar, mfDist), mfTbl);
  // ground mist: a layer of uneven depth that drifts slowly; deeper in hollows, thin on rises
  vec2 mfQ = vFogWP.xz * 0.012 + vec2(mfT * 0.006, mfT * 0.0022);
  float mfN = mfNoise(mfQ) * 0.62 + mfNoise(mfQ * 2.9 + vec2(3.1, 7.7) - vec2(mfT * 0.009, 0.0)) * 0.38;
  float mfTop = 0.2 + 6.5 * mfN * mfN;
  float mfL = max(mfTop - vFogWP.y, 0.0);
  float mfPath = mfL / max(abs(mfRd.y) / max(mfDist, 1e-3), 0.1);
  float mfMist = (1.0 - exp(-mfPath * 0.075)) * 0.8 * (1.0 - mfTbl);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, mfHaze);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor * vec3(1.07, 1.08, 1.09), mfMist);
}
#endif`;
}

/** THREE.Fog whose near/far uniforms carry the mist clock and the war-table far distance. */
export function mistFog(color: THREE.ColorRepresentation, clock: () => number) {
  const f = new THREE.Fog(color, 380, 1100);
  let far = 1100;
  Object.defineProperty(f, 'near', { get: clock, set: () => {}, configurable: true });
  Object.defineProperty(f, 'far', { get: () => far, set: (v: number) => { far = v; }, configurable: true });
  return f;
}

/**
 * Soldiers, buildings, corpses: muted model colours, darker feet, and ranks shading each other
 * (inner ranks of a dense block see less sky), read from the occupancy map in the vertex shader.
 */
export function patchTeam(mat: THREE.MeshLambertMaterial, u: WxUniforms) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uOcc = u.uOcc; sh.uniforms.uHalf = u.uHalf;
    sh.vertexShader = 'attribute float teamMask;\nattribute vec3 iColor;\nuniform sampler2D uOcc; uniform float uHalf;\n' + sh.vertexShader.replace(
      '#include <color_vertex>',
      `vColor = vec3(color.rgb);
  float wxL = dot(vColor, vec3(0.3, 0.59, 0.11));
  vColor = mix(vec3(wxL), vColor, 0.7) * mix(vec3(0.8, 0.81, 0.83), vec3(1.0), teamMask);
  vColor = mix(vColor, vColor * iColor, teamMask);
  float wxY = position.y;
  float wxAo = mix(0.5, 1.0, smoothstep(0.0, 1.2, wxY));
  #ifdef USE_INSTANCING
  vec3 wxIp = vec3(instanceMatrix[3]);
  float wxOcc = texture(uOcc, (wxIp.xz + uHalf) / (2.0 * uHalf)).r;
  wxAo *= 1.0 - 0.38 * smoothstep(0.2, 1.0, wxOcc) * (1.0 - smoothstep(0.4, 2.6, wxY));
  #endif
  vColor *= wxAo;`,
    );
  };
  mat.customProgramCacheKey = () => 'wx-team';
  mat.needsUpdate = true;
}

/** Trees: smooth-shaded foliage that breathes in the wind, darker toward the ground. */
export function treeMaterial(u: WxUniforms) {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = u.uTime;
    sh.vertexShader = 'attribute float teamMask;\nattribute vec3 iColor;\nuniform float uTime;\n' + sh.vertexShader
      .replace('#include <color_vertex>', `vColor = mix(vec3(color.rgb), vec3(color.rgb) * iColor, teamMask);
  vColor *= mix(0.45, 1.0, smoothstep(0.3, 3.6, position.y));`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
  #ifdef USE_INSTANCING
  {
    vec3 ip = vec3(instanceMatrix[3]);
    float sway = max(position.y - 1.0, 0.0); sway *= sway * 0.0075;
    float gust = 0.55 + 0.45 * sin(uTime * 0.33 + ip.x * 0.011 + ip.z * 0.007);
    float ph = uTime * 1.6 + ip.x * 0.13 + ip.z * 0.11;
    transformed.x += (sin(ph) * 0.6 + 0.7) * sway * gust;
    transformed.z += sin(ph * 0.77 + 1.3) * sway * 0.45 * gust;
  }
  #endif`);
  };
  mat.customProgramCacheKey = () => 'wx-tree';
  return mat;
}

/** Shared sky reflection used by wet ground and water (linear colours, before tone mapping). */
const SKY_REFL = `
vec3 wxSky(vec3 R) {
  float y = clamp(R.y, 0.0, 1.0);
  vec3 c = mix(uSkyLo, uSkyHi, smoothstep(0.0, 0.6, y));
  vec2 cp = R.xz / (y + 0.2) * 0.9 + uTime * 0.004;
  c *= 0.86 + 0.24 * wxNoise(cp * 3.0) * smoothstep(0.0, 0.4, y);
  return c;
}
vec2 wxRipple(vec2 p, float t) {
  vec2 i = floor(p); vec2 f = fract(p) - 0.5;
  float h = wxHash(i);
  vec2 d = f - (vec2(wxHash(i + 7.1), wxHash(i + 3.3)) - 0.5) * 0.5;
  float r = length(d);
  float ph = fract(t * 1.3 + h);
  float w = exp(-pow((r - ph * 0.45) * 22.0, 2.0)) * (1.0 - ph) * step(r, 0.48);
  return d / max(r, 1e-3) * w;
}`;

export interface GroundOpts { voxel?: boolean; }

/**
 * The ground: muted meadow with procedural detail, wear map (roads, churned mud, scorch) turned into wet
 * mud with a sky sheen, puddles in low and trodden spots that mirror the overcast sky (and ripple in rain),
 * soft occlusion under formations, and the war-table parchment when zoomed far out.
 */
export function patchGround(mat: THREE.MeshLambertMaterial, g: { uWear: { value: THREE.Texture }; uWearExt: { value: number }; uTable: { value: number } }, u: WxUniforms) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, g, u);
    sh.vertexShader = 'attribute float aCav;\nvarying float vCav;\nvarying vec3 vWP;\nvarying vec3 vWN;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
  vec4 wpos = vec4(transformed, 1.0);
  vec3 wn = objectNormal;
  #ifdef USE_INSTANCING
  wpos = instanceMatrix * wpos;
  wn = mat3(instanceMatrix) * wn;
  #endif
  vWP = (modelMatrix * wpos).xyz;
  vWN = normalize(mat3(modelMatrix) * wn);
  vCav = aCav;`);
    sh.fragmentShader = `varying vec3 vWP; varying vec3 vWN; varying float vCav;
uniform sampler2D uWear; uniform float uWearExt; uniform float uTable;
uniform sampler2D uOcc; uniform float uHalf; uniform sampler2D uDetail; uniform float uRain; uniform float uTime;
uniform vec3 uSkyLo; uniform vec3 uSkyHi;
float wxWet; float wxPud; vec3 wxPN;
${NOISE}${SKY_REFL}
` + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
  {
    vec4 dA = texture2D(uDetail, vWP.xz * (1.0 / 13.0));
    vec4 dB = texture2D(uDetail, vWP.xz * (1.0 / 67.0) + 0.37);
    vec4 dC = texture2D(uDetail, vWP.xz * (1.0 / 3.1) + 0.11);
    float n = dA.g * 0.5 + dB.g * 0.5;
    vec2 wuv = (vWP.xz + uWearExt) / (2.0 * uWearExt);
    vec3 w = vec3(0.0);
    bool inside = wuv.x > 0.0 && wuv.x < 1.0 && wuv.y > 0.0 && wuv.y < 1.0;
    if (inside) w = texture2D(uWear, wuv).rgb;
    // meadow: dry and lush patches, clumps, fine tufts near the camera
    vec3 col = diffuseColor.rgb;
    float dry = smoothstep(0.42, 0.78, dB.a * 0.7 + dA.a * 0.3);
    col *= mix(vec3(0.92, 0.97, 0.9), vec3(1.12, 1.06, 0.86), dry);
    col *= 0.74 + 0.36 * dA.r + 0.22 * (dC.r - 0.5);
    col *= 0.86 + 0.28 * dB.g;
    col = mix(vec3(dot(col, vec3(0.3, 0.59, 0.11))), col, 0.72);
    float road = smoothstep(0.08, 0.45, w.r + (n - 0.5) * 0.3);
    vec3 roadCol = vec3(0.15, 0.105, 0.068) * (0.8 + 0.25 * dC.b + 0.3 * (dA.g - 0.5) + 0.2 * (dB.r - 0.5));
    col = mix(col, roadCol, road * 0.85);
    float mud = smoothstep(0.08, 0.55, w.g + (n - 0.5) * 0.35);
    vec3 mudCol = vec3(0.085, 0.065, 0.045) * (0.7 + 0.6 * dC.b);
    col = mix(col, mudCol, mud * 0.9);
    float burn = smoothstep(0.06, 0.5, w.b + (n - 0.5) * 0.3);
    col = mix(col, vec3(0.035, 0.032, 0.03) * (0.8 + 0.4 * dA.b), burn * 0.88);
    // puddles: hollows and churned ground on flat spots inside the field
    float flatN = smoothstep(0.975, 0.995, vWN.y);
    float edge = max(abs(vWP.x), abs(vWP.z));
    float pn = dA.a * 0.45 + dC.g * 0.35 + dB.a * 0.2;
    float pm = pn * 0.75 + clamp(vCav, -1.0, 2.0) * 0.2 + w.r * 0.18 + w.g * 0.28 - 0.08;
    float pOk = flatN * (1.0 - step(uWearExt - 4.0, edge)) * (1.0 - burn) * step(0.0, vWP.y);
    float paa = fwidth(pm);
    wxPud = smoothstep(0.6 - paa, 0.64 + paa, pm) * pOk;
    float rim = smoothstep(0.5, 0.6, pm) * pOk;
    wxWet = clamp(road * 0.35 + mud * 0.7 + rim * 0.6 + 0.1, 0.0, 1.0);
    col *= 1.0 - 0.35 * rim;
    col = mix(col, vec3(0.04, 0.035, 0.028), wxPud * 0.9);
    // soft occlusion under formations (overcast light is blocked by the crowd, not cast as a shadow)
    vec2 ouv = (vWP.xz + uHalf) / (2.0 * uHalf);
    vec2 ot = vec2(1.0 / 512.0);
    float occ = 0.25 * (texture2D(uOcc, ouv + ot * vec2(1.0, 0.4)).r + texture2D(uOcc, ouv - ot * vec2(1.0, 0.4)).r
      + texture2D(uOcc, ouv + ot * vec2(-0.4, 1.0)).r + texture2D(uOcc, ouv - ot * vec2(-0.4, 1.0)).r);
    col *= 1.0 - 0.5 * smoothstep(0.03, 0.75, occ);
    diffuseColor.rgb = col;
    // puddle normal with rain ripples
    vec2 rp = (wxRipple(vWP.xz * 1.7, uTime) + wxRipple(vWP.xz * 2.3 + 5.0, uTime * 1.13)) * uRain;
    wxPN = normalize(vec3(rp.x * 0.35, 1.0, rp.y * 0.35));
    if (uTable > 0.0) {
      float lum = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
      vec3 parch = vec3(0.80, 0.70, 0.50) * (0.55 + 1.6 * lum);
      vec3 tc = mix(parch, diffuseColor.rgb * vec3(1.05, 0.95, 0.7), 0.3);
      float hc = vWP.y / 2.5;
      float line = 1.0 - min(abs(fract(hc + 0.5) - 0.5) / max(fwidth(hc), 1e-4), 1.0);
      tc = mix(tc, vec3(0.36, 0.25, 0.14), line * 0.45);
      tc *= 0.92 + 0.12 * dA.g;
      diffuseColor.rgb = mix(diffuseColor.rgb, tc, uTable);
      wxWet *= 1.0 - uTable; wxPud *= 1.0 - uTable;
    }
  }`).replace('#include <opaque_fragment>', `{
    vec3 V = normalize(cameraPosition - vWP);
    vec3 N = normalize(mix(normalize(vWN), wxPN, wxPud));
    float ct = max(dot(N, V), 0.0);
    float F = 0.02 + 0.98 * pow(1.0 - ct, 5.0);
    vec3 R = reflect(-V, N);
    // wet mud: a faint sky sheen; puddles: a dim sky mirror (boosted a little so they read from above)
    float k = clamp(wxWet * min(F * 0.6, 0.3) * (1.0 - wxPud) + wxPud * (0.1 + 0.85 * F), 0.0, 1.0);
    outgoingLight = mix(outgoingLight, wxSky(R) * mix(1.0, 0.55, wxPud), k);
  }
  #include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => 'wx-ground';
  mat.needsUpdate = true;
}

/** Lake: dark grey-green water mirroring the overcast sky, with a slow swell and rain rings. */
export function patchWater(mat: THREE.MeshLambertMaterial, u: WxUniforms) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = 'varying vec3 vWP;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
  vWP = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
    sh.fragmentShader = `varying vec3 vWP;
uniform float uRain; uniform float uTime; uniform vec3 uSkyLo; uniform vec3 uSkyHi;
${NOISE}${SKY_REFL}
` + sh.fragmentShader.replace('#include <opaque_fragment>', `{
    vec2 p = vWP.xz;
    float e = 0.6;
    float h0 = wxNoise(p * 0.08 + uTime * vec2(0.05, 0.02)) + 0.5 * wxNoise(p * 0.21 - uTime * vec2(0.03, 0.06));
    float hx = wxNoise((p + vec2(e, 0.0)) * 0.08 + uTime * vec2(0.05, 0.02)) + 0.5 * wxNoise((p + vec2(e, 0.0)) * 0.21 - uTime * vec2(0.03, 0.06));
    float hz = wxNoise((p + vec2(0.0, e)) * 0.08 + uTime * vec2(0.05, 0.02)) + 0.5 * wxNoise((p + vec2(0.0, e)) * 0.21 - uTime * vec2(0.03, 0.06));
    vec2 rp = (wxRipple(p * 1.3, uTime) + wxRipple(p * 1.9 + 3.0, uTime * 0.9)) * uRain;
    vec3 N = normalize(vec3(-(hx - h0) / e * 0.35 + rp.x * 0.3, 1.0, -(hz - h0) / e * 0.35 + rp.y * 0.3));
    vec3 V = normalize(cameraPosition - vWP);
    float F = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
    outgoingLight = mix(outgoingLight, wxSky(reflect(-V, N)), clamp(0.25 + F, 0.0, 1.0));
    diffuseColor.a = mix(diffuseColor.a, 1.0, F);
  }
  #include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => 'wx-water';
  mat.needsUpdate = true;
}

/** Overcast sky dome: matches the haze colour at the horizon, slightly cooler and mottled above. */
export function skyMaterial(u: WxUniforms) {
  const uniforms = THREE.UniformsUtils.clone(THREE.UniformsLib.fog) as Record<string, THREE.IUniform>;
  uniforms.uTime = u.uTime;
  return new THREE.ShaderMaterial({
    uniforms, fog: true, depthWrite: false, side: THREE.BackSide,
    vertexShader: `varying vec3 vDir;
void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform vec3 fogColor; uniform float uTime; varying vec3 vDir;
${NOISE}
void main() {
  vec3 d = normalize(vDir);
  float y = d.y;
  vec3 col = mix(fogColor, fogColor * vec3(0.84, 0.88, 0.93), smoothstep(0.02, 0.55, y));
  vec2 cp = d.xz / (max(y, 0.0) + 0.12) * 1.4 + vec2(uTime * 0.006, uTime * 0.002);
  float c = wxNoise(cp) * 0.6 + wxNoise(cp * 2.7 + 4.0) * 0.4;
  col *= 1.0 + (c - 0.5) * 0.16 * smoothstep(0.03, 0.35, y);
  gl_FragColor = vec4(col, 1.0);
}`,
  });
}

/** Light rain: thin streaks falling through a box that follows the camera, wrapped in world space. */
export function rainMesh(count: number, u: WxUniforms) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const seed = new Float32Array(count * 3);
  for (let i = 0; i < seed.length; i++) seed[i] = Math.random();
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 3));
  g.instanceCount = count;
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: u.uTime, uRain: u.uRain, uCenter: { value: new THREE.Vector3() }, uBox: { value: new THREE.Vector3(90, 70, 90) } },
    transparent: true, depthWrite: false,
    vertexShader: `attribute vec3 aSeed; uniform float uTime; uniform float uRain; uniform vec3 uCenter; uniform vec3 uBox;
varying float vA; varying float vY;
void main() {
  vec3 vel = vec3(1.6, -10.5, 0.7);
  vec3 p = aSeed * uBox + vel * uTime * (0.9 + 0.2 * aSeed.y);
  vec3 o = mod(p - uCenter + 0.5 * uBox, uBox) - 0.5 * uBox;
  p = uCenter + o;
  vec4 va = viewMatrix * vec4(p, 1.0);
  vec4 vb = viewMatrix * vec4(p - vel * 0.075, 1.0);
  vec2 dir = vb.xy - va.xy;
  vec2 side = normalize(vec2(-dir.y, dir.x) + 1e-5);
  float depth = max(-va.z, 0.1);
  vec4 q = mix(va, vb, position.y);
  q.xy += side * position.x * max(0.012, depth * 0.0011);
  vec3 e = abs(o) / (0.5 * uBox);
  float fade = 1.0 - smoothstep(0.6, 1.0, max(max(e.x, e.y), e.z));
  vA = fade * step(aSeed.z, uRain) * smoothstep(1.0, 4.0, depth);
  vY = position.y;
  gl_Position = projectionMatrix * q;
}`,
    fragmentShader: `varying float vA; varying float vY;
void main() {
  float a = vA * sin(vY * 3.14159) * 0.4;
  if (a < 0.003) discard;
  gl_FragColor = vec4(0.80, 0.83, 0.86, a);
}`,
  });
  const m = new THREE.Mesh(g, mat);
  m.frustumCulled = false;
  m.renderOrder = 9;
  return m;
}

/** Two rings of low hills far beyond the lake that fade into the haze. */
export function distantHills() {
  const group = new THREE.Group();
  const rings: [number, number, number, number][] = [[1050, 22, 60, 0x2f3a2c], [1400, 45, 110, 0x2c3530]];
  rings.forEach(([R, hMin, hMax, col], ri) => {
    const seg = 220, pos: number[] = [], idx: number[] = [];
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      let h = 0;
      for (let k = 1; k <= 5; k++) h += Math.sin(a * (k * 3 + ri) + k * 1.7 + ri * 2.1) / k;
      h = hMin + (hMax - hMin) * (0.5 + 0.35 * h);
      const x = Math.cos(a) * R, z = Math.sin(a) * R;
      pos.push(x, -8, z, x, Math.max(hMin * 0.5, h), z);
      if (i < seg) { const o = i * 2; idx.push(o, o + 2, o + 1, o + 1, o + 2, o + 3); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide }));
    m.frustumCulled = false;
    group.add(m);
  });
  return group;
}
