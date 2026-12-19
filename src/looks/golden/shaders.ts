import * as THREE from 'three';

/**
 * Shader pieces for the Golden hour look.
 *
 * Global chunk patches (installed only when this look is created, so other looks are untouched):
 *  - fog -> aerial perspective: height fog with per-channel extinction and sun-tinted in-scattering.
 *    Uses the plain THREE.Fog uniforms in a non-standard way: fogNear = time (s), fogFar = strength (0..1).
 *  - lights_fragment_begin -> drifting cloud shadows that dim the sun (not the sky light).
 *  - tonemapping -> CustomToneMapping = AgX followed by a gentle warm/cool split-tone grade.
 */

/** Direction towards the sun (world space): low, warm evening sun, about 19 degrees up. */
export const SUN_DIR = new THREE.Vector3(-0.81, 0.33, 0.47).normalize();

const v3 = (v: THREE.Vector3) => `vec3(${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)})`;

/** Sky / haze colour along a view direction (linear HDR). Shared by the sky dome and the fog so they meet. */
export const HAZE_GLSL = `
const vec3 G_SUN = ${v3(SUN_DIR)};
vec3 gHaze(vec3 d) {
  float mu = dot(d, G_SUN);
  float s = max(mu, 0.0);
  vec3 away = vec3(0.46, 0.58, 0.80);
  vec3 toward = vec3(1.35, 0.84, 0.48);
  vec3 c = mix(away, toward, s * s);
  c += vec3(0.16, 0.06, 0.05) * (1.0 - s) * exp(-max(d.y, 0.0) * 10.0); // dusty pink band opposite the sun
  c += vec3(1.0, 0.62, 0.30) * (0.45 * pow(s, 6.0) + 0.9 * pow(s, 48.0));
  return c;
}
`;

const NOISE_GLSL = `
float gcHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float gcNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(gcHash(i), gcHash(i + vec2(1.0, 0.0)), f.x), mix(gcHash(i + vec2(0.0, 1.0)), gcHash(i + vec2(1.0, 1.0)), f.x), f.y); }
`;

export function installChunks() {
  const C = THREE.ShaderChunk as unknown as Record<string, string>;
  if ((C as any).__golden) return;
  (C as any).__golden = true;

  C.fog_pars_vertex = `
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogW;
#endif
`;
  // world position from the view-space position: viewMatrix is rigid, so its inverse rotation is its transpose
  C.fog_vertex = `
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogW = cameraPosition + (vec4(mvPosition.xyz, 0.0) * viewMatrix).xyz;
#endif
`;
  C.fog_pars_fragment = `
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogW;
  uniform float fogNear; // time in seconds
  uniform float fogFar;  // effect strength (0 on the war table)
${HAZE_GLSL}
${NOISE_GLSL}
  float gCloud(vec3 w) {
    // project along the sun so vertical faces agree with the ground below them
    vec2 p = (w.xz - G_SUN.xz / G_SUN.y * (160.0 - w.y)) * 0.0026 + vec2(fogNear * 0.010, fogNear * 0.0045);
    float n = gcNoise(p) * 0.62 + gcNoise(p * 2.7 + 3.1) * 0.38;
    return 1.0 - 0.55 * smoothstep(0.46, 0.74, n) * fogFar;
  }
#endif
`;
  C.fog_fragment = `
#ifdef USE_FOG
  {
    vec3 fd = vFogW - cameraPosition;
    float fl = max(length(fd), 1e-3);
    fd /= fl;
    float y0 = max(cameraPosition.y, 0.0);
    float dy = vFogW.y - y0;
    const float FB = 0.012;
    float e = exp(-FB * y0) * (abs(dy) > 0.05 ? (1.0 - exp(-FB * dy)) / (FB * dy) : 1.0);
    float od = (0.0013 * e + 0.00008) * fl * fogFar;
    vec3 ext = exp(-od * vec3(0.80, 1.0, 1.30));
    vec3 hz = mix(fogColor, gHaze(normalize(vec3(fd.x, max(fd.y, 0.02), fd.z))), fogFar);
    #ifdef TONE_MAPPING
    hz = toneMapping(hz);
    #endif
    hz = sRGBTransferOETF(vec4(hz, 1.0)).rgb;
    gl_FragColor.rgb = gl_FragColor.rgb * ext + hz * (1.0 - ext);
  }
#endif
`;
  C.lights_fragment_begin = C.lights_fragment_begin.replace(
    'getDirectionalLightInfo( directionalLight, directLight );',
    `getDirectionalLightInfo( directionalLight, directLight );
		#ifdef USE_FOG
		directLight.color *= gCloud(vFogW);
		#endif`,
  );
  // fade the sun's shadow out towards the edge of the (camera-following) shadow box instead of a hard cut
  C.lights_fragment_begin = C.lights_fragment_begin
    .replace('directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ]',
      'directLight.color *= gShadowFade( vDirectionalShadowCoord[ i ], ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ]')
    .replace('vDirectionalShadowCoord[ i ] ) : 1.0;', 'vDirectionalShadowCoord[ i ] ) : 1.0 );');
  C.lights_pars_begin = `
float gShadowFade( vec4 c, float s ) {
  vec2 p = c.xy / c.w;
  float e = min( min( p.x, 1.0 - p.x ), min( p.y, 1.0 - p.y ) );
  return mix( 1.0, s, smoothstep( 0.0, 0.12, e ) );
}
` + C.lights_pars_begin;
  C.tonemapping_pars_fragment = C.tonemapping_pars_fragment.replace(
    'vec3 CustomToneMapping( vec3 color ) { return color; }',
    `vec3 CustomToneMapping( vec3 color ) {
  color = ACESFilmicToneMapping( color );
  float l = dot( color, vec3( 0.2126, 0.7152, 0.0722 ) );
  color = max( mix( vec3( l ), color, 1.08 ), 0.0 );
  // split tone: cool shadows, warm highlights
  color *= mix( vec3( 0.93, 0.99, 1.07 ), vec3( 1.05, 1.0, 0.91 ), smoothstep( 0.02, 0.5, l ) );
  // a little contrast in display space
  vec3 g = pow( clamp( color, 0.0, 1.0 ), vec3( 1.0 / 2.2 ) );
  g = mix( g, g * g * ( 3.0 - 2.0 * g ), 0.12 );
  return pow( g, vec3( 2.2 ) );
}`,
  );
}

// ------------------------------------------------------------------ sky dome

export function skyMaterial(forEnv: boolean) {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uTableC: { value: new THREE.Color(0x3a2a1d) }, uTable: { value: 0 } },
    vertexShader: `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
    fragmentShader: `
uniform float uTime; uniform vec3 uTableC; uniform float uTable;
varying vec3 vDir;
${HAZE_GLSL}
${NOISE_GLSL}
float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * gcNoise(p); p = p * 2.03 + 1.7; a *= 0.5; } return s; }
void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  float mu = dot(d, G_SUN);
  vec3 hor = gHaze(normalize(vec3(d.x, max(h, 0.02), d.z)));
  vec3 zen = vec3(0.10, 0.23, 0.55);
  vec3 col = mix(hor, zen, pow(clamp(h, 0.0, 1.0), 0.5));
  ${forEnv ? '' : 'col += vec3(30.0, 22.0, 13.0) * smoothstep(0.99955, 0.99975, mu);'}
  if (h > 0.0) {
    vec2 uv = d.xz / (h + 0.12) * 1.4 + vec2(uTime * 0.004, uTime * 0.0015);
    float c = fbm(uv);
    float cov = smoothstep(0.50, 0.80, c) * smoothstep(0.04, 0.28, h);
    float s = max(mu, 0.0);
    vec3 lit = mix(vec3(0.95, 0.80, 0.78), vec3(1.9, 1.2, 0.7), pow(s, 3.0));
    vec3 cc = mix(lit, vec3(0.55, 0.50, 0.58), smoothstep(0.6, 0.95, c) * 0.6);
    cc += vec3(1.4, 0.8, 0.35) * pow(s, 24.0) * (1.0 - smoothstep(0.5, 0.75, c)) * 2.0;
    col = mix(col, cc, cov * 0.9);
  } else {
    // below the horizon: warm earth bounce for the environment light
    col = mix(hor * 0.85, vec3(0.13, 0.11, 0.07), smoothstep(0.0, 0.15, -h));
  }
  col = mix(col, uTableC, uTable);
  // dither against banding
  col += (gcHash(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
    fog: false,
  });
}

// ------------------------------------------------------------------ detail noise texture

/**
 * 256x256 tiling RGBA noise: R = soft fbm (macro variation), G = mid fbm, B/A = x/z slope of a fine bump
 * field (for a cheap detail normal). Mipmapped, so it fades to neutral in the distance by itself.
 */
export function detailTexture() {
  const N = 256;
  const lattice = (period: number, seed: number) => {
    const g = new Float32Array(period * period);
    let s = seed;
    for (let k = 0; k < g.length; k++) { s = (s * 1664525 + 1013904223) >>> 0; g[k] = s / 4294967296; }
    return g;
  };
  const vnoise = (x: number, y: number, period: number, g: Float32Array) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const i0 = ((xi % period) + period) % period, j0 = ((yi % period) + period) % period;
    const i1 = (i0 + 1) % period, j1 = (j0 + 1) % period;
    const a = g[j0 * period + i0], b = g[j0 * period + i1], c = g[j1 * period + i0], d = g[j1 * period + i1];
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
  const latFor = new Map<number, Float32Array>();
  const vn = (x: number, y: number, period: number, seed: number) => {
    const key = period * 1000 + seed;
    let g = latFor.get(key);
    if (!g) { g = lattice(period, seed * 7919 + period); latFor.set(key, g); }
    return vnoise(x, y, period, g);
  };
  const fb = (u: number, v: number, base: number, oct: number, seed: number) => {
    let s = 0, a = 0.5, f = base, tot = 0;
    for (let o = 0; o < oct; o++) { s += a * vn(u * f, v * f, f, seed + o); tot += a; a *= 0.5; f *= 2; }
    return s / tot;
  };
  const bump = new Float32Array(N * N);
  const data = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const u = i / N, v = j / N;
    const r = fb(u, v, 4, 5, 1);
    const g = fb(u, v, 8, 4, 20);
    // bump: blotchy clumps plus fine grain
    bump[j * N + i] = fb(u, v, 16, 4, 40) * 0.7 + fb(u, v, 64, 2, 60) * 0.3;
    const stretch = (x: number) => Math.min(255, Math.max(0, Math.round((0.5 + (x - 0.5) * 1.9) * 255)));
    data[(j * N + i) * 4] = stretch(r);
    data[(j * N + i) * 4 + 1] = stretch(g);
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const bx = bump[j * N + ((i + 1) % N)] - bump[j * N + ((i + N - 1) % N)];
    const bz = bump[((j + 1) % N) * N + i] - bump[((j + N - 1) % N) * N + i];
    data[(j * N + i) * 4 + 2] = Math.min(255, Math.max(0, Math.round(128 + bx * 900)));
    data[(j * N + i) * 4 + 3] = Math.min(255, Math.max(0, Math.round(128 + bz * 900)));
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}
