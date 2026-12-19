import * as THREE from 'three';

/**
 * Sky, light and air for the Realistic look, with two weathers blended by one value W:
 *   W = 0  golden hour: low warm sun, long soft shadows, blue-to-amber sky, aerial haze, drifting cloud shadows
 *   W = 1  grey morning: overcast, soft sky light, grey haze, ground mist pooling in hollows
 *
 * three's fog shader chunks are replaced (once, when this look is created) by one chunk that does both.
 * It only needs the stock THREE.Fog uniforms, so it reaches every fogged material (ground, men, dust, banners):
 *   fogNear = clock (s)      fogFar = 2 * round(W * 255) + strength   (strength 0..0.999, 0 on the war table)
 */

/** Direction towards the low evening sun (world space), about 19 degrees up. */
export const SUN_DIR = new THREE.Vector3(-0.81, 0.33, 0.47).normalize();
/** Direction of the faint, high, diffuse sun of the overcast morning. */
export const SUN_GREY = new THREE.Vector3(-0.35, 0.88, 0.3).normalize();
/** Overcast haze colour (display sRGB, used straight by the fog). */
export const GREY_HAZE = 0x9aa3a6;

/** Pack the weather and the effect strength into the fog's far value. */
export const fogFarFor = (weather: number, strength: number) => 2 * Math.round(Math.min(1, Math.max(0, weather)) * 255) + Math.min(0.999, Math.max(0, strength));

const v3 = (v: THREE.Vector3) => `vec3(${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)})`;

/** Golden-hour sky / haze colour along a view direction (linear HDR). Shared by the sky dome and the fog. */
const HAZE_GLSL = `
const vec3 G_SUN = ${v3(SUN_DIR)};
vec3 gHaze(vec3 d) {
  float mu = dot(d, G_SUN);
  float s = max(mu, 0.0);
  vec3 c = mix(vec3(0.46, 0.58, 0.80), vec3(1.35, 0.84, 0.48), s * s);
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

let installed = false;

export function installAtmosphere() {
  if (installed) return;
  installed = true;
  const C = THREE.ShaderChunk as unknown as Record<string, string>;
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
  uniform float fogNear; // clock (s)
  uniform float fogFar;  // 2 * round(weather * 255) + strength
  float wxWeather() { return floor(fogFar * 0.5) / 255.0; }
  float wxStrength() { return fogFar - 2.0 * floor(fogFar * 0.5); }
${HAZE_GLSL}
${NOISE_GLSL}
  // drifting cloud shadows (golden hour only), projected along the sun so walls agree with the ground below them
  float gCloud(vec3 w) {
    float k = wxStrength() * (1.0 - wxWeather());
    if (k <= 0.0) return 1.0;
    vec2 p = (w.xz - G_SUN.xz / G_SUN.y * (160.0 - w.y)) * 0.0026 + vec2(fogNear * 0.010, fogNear * 0.0045);
    float n = gcNoise(p) * 0.62 + gcNoise(p * 2.7 + 3.1) * 0.38;
    return 1.0 - 0.55 * smoothstep(0.46, 0.74, n) * k;
  }
#endif
`;
  C.fog_fragment = `
#ifdef USE_FOG
  {
    float W = wxWeather(), S = wxStrength();
    vec3 fd = vFogW - cameraPosition;
    float fl = max(length(fd), 1e-3);
    fd /= fl;
    vec3 base = gl_FragColor.rgb, outC = base;
    if (W < 0.999) {
      // golden hour: aerial perspective, height fog with per-channel extinction and sun-tinted in-scattering
      float y0 = max(cameraPosition.y, 0.0);
      float dy = vFogW.y - y0;
      const float FB = 0.012;
      float e = exp(-FB * y0) * (abs(dy) > 0.05 ? (1.0 - exp(-FB * dy)) / (FB * dy) : 1.0);
      float od = (0.0013 * e + 0.00008) * fl * S;
      vec3 ext = exp(-od * vec3(0.80, 1.0, 1.30));
      vec3 hz = gHaze(normalize(vec3(fd.x, max(fd.y, 0.02), fd.z)));
      #ifdef TONE_MAPPING
      hz = toneMapping(hz);
      #endif
      hz = sRGBTransferOETF(vec4(hz, 1.0)).rgb;
      outC = base * ext + hz * (1.0 - ext);
    }
    if (W > 0.001) {
      // grey morning: haze beyond the area the camera looks at, and a drifting ground mist, deeper in hollows
      float start = max(110.0, cameraPosition.y * 1.2);
      float haze = (1.0 - exp(-max(fl - start, 0.0) * 0.0026)) * S;
      vec2 q = vFogW.xz * 0.012 + vec2(fogNear * 0.006, fogNear * 0.0022);
      float n = gcNoise(q) * 0.62 + gcNoise(q * 2.9 + vec2(3.1, 7.7) - vec2(fogNear * 0.009, 0.0)) * 0.38;
      float top = 0.2 + 6.5 * n * n;
      float L = max(top - vFogW.y, 0.0);
      float path = L / max(abs(fd.y), 0.1);
      float mist = (1.0 - exp(-path * 0.06)) * 0.6 * S;
      vec3 g = mix(base, fogColor, haze);
      g = mix(g, fogColor * vec3(1.07, 1.08, 1.09), mist);
      outC = mix(outC, g, W);
    }
    gl_FragColor.rgb = outC;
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
      'directLight.color *= rlShadowFade( vDirectionalShadowCoord[ i ], ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ]')
    .replace('vDirectionalShadowCoord[ i ] ) : 1.0;', 'vDirectionalShadowCoord[ i ] ) : 1.0 );');
  C.lights_pars_begin = `
float rlShadowFade( vec4 c, float s ) {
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
  color = max( mix( vec3( l ), color, 1.06 ), 0.0 );
  // split tone: cool shadows, warm highlights
  color *= mix( vec3( 0.94, 0.99, 1.06 ), vec3( 1.04, 1.0, 0.93 ), smoothstep( 0.02, 0.5, l ) );
  // a little contrast in display space
  vec3 g = pow( clamp( color, 0.0, 1.0 ), vec3( 1.0 / 2.2 ) );
  g = mix( g, g * g * ( 3.0 - 2.0 * g ), 0.12 );
  return pow( g, vec3( 2.2 ) );
}`,
  );
}

// ------------------------------------------------------------------ sky dome

/**
 * The sky. Golden: blue zenith, amber horizon toward the sun, sun disc, sunlit clouds.
 * Grey: overcast haze colour, slightly cooler and mottled above. forEnv renders a linear HDR version
 * (no sun disc, no tone mapping) for the PMREM environment light of one weather.
 */
export function skyMaterial(forEnv: '' | 'clear' | 'grey') {
  const grey = new THREE.Color(GREY_HAZE);
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 }, uTableC: { value: new THREE.Color(0x3a2a1d) }, uTable: { value: 0 },
      uWeather: { value: forEnv === 'grey' ? 1 : 0 }, uGrey: { value: grey },
    },
    vertexShader: `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
    fragmentShader: `
uniform float uTime; uniform vec3 uTableC; uniform float uTable; uniform float uWeather; uniform vec3 uGrey;
varying vec3 vDir;
${HAZE_GLSL}
${NOISE_GLSL}
float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * gcNoise(p); p = p * 2.03 + 1.7; a *= 0.5; } return s; }
vec3 goldenSky(vec3 d) {
  float h = d.y;
  float mu = dot(d, G_SUN);
  vec3 hor = gHaze(normalize(vec3(d.x, max(h, 0.02), d.z)));
  vec3 col = mix(hor, vec3(0.10, 0.23, 0.55), pow(clamp(h, 0.0, 1.0), 0.5));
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
    col = mix(hor * 0.85, vec3(0.13, 0.11, 0.07), smoothstep(0.0, 0.15, -h)); // warm earth bounce
  }
  return col;
}
// overcast: in the same space as uGrey (display sRGB on screen, linear for the environment)
vec3 greySky(vec3 d) {
  float y = d.y;
  vec3 col = mix(uGrey, uGrey * vec3(0.84, 0.88, 0.93), smoothstep(0.02, 0.55, y));
  vec2 cp = d.xz / (max(y, 0.0) + 0.12) * 1.4 + vec2(uTime * 0.006, uTime * 0.002);
  float c = gcNoise(cp) * 0.6 + gcNoise(cp * 2.7 + 4.0) * 0.4;
  col *= 1.0 + (c - 0.5) * 0.16 * smoothstep(0.03, 0.35, y);
  if (y < 0.0) col = mix(col, uGrey * vec3(0.42, 0.42, 0.36), smoothstep(0.0, 0.2, -y));
  return col;
}
void main() {
  vec3 d = normalize(vDir);
  vec3 col = vec3(0.0);
  ${forEnv === 'grey' ? 'col = greySky(d);' : forEnv === 'clear' ? 'col = goldenSky(d);' : `
  if (uWeather < 0.999) {
    col = goldenSky(d);
    #ifdef TONE_MAPPING
    col = toneMapping(col);
    #endif
    col = sRGBTransferOETF(vec4(col, 1.0)).rgb;
  }
  if (uWeather > 0.001) col = mix(col, greySky(d), uWeather);
  col = mix(col, sRGBTransferOETF(vec4(uTableC, 1.0)).rgb, uTable);
  col += (gcHash(gl_FragCoord.xy) - 0.5) / 255.0; // dither against banding`}
  gl_FragColor = vec4(col, 1.0);
}`,
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
    fog: false,
    toneMapped: !forEnv,
  });
}

/** Image-based light for one weather: a PMREM of its sky. */
export function skyEnvironment(renderer: THREE.WebGLRenderer, kind: 'clear' | 'grey') {
  const pm = new THREE.PMREMGenerator(renderer);
  const sc = new THREE.Scene();
  const mat = skyMaterial(kind);
  if (kind === 'grey') (mat.uniforms.uGrey.value as THREE.Color).set(GREY_HAZE).multiplyScalar(1.0); // Color.set converts sRGB hex to linear
  sc.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), mat));
  const tex = pm.fromScene(sc, 0, 0.1, 1000).texture;
  pm.dispose();
  mat.dispose();
  return tex;
}

// ------------------------------------------------------------------ rain

/** Light rain: thin streaks falling through a box in front of the camera, wrapped in world space. */
export function rainMesh(count: number, uTime: { value: number }, uRain: { value: number }) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const seed = new Float32Array(count * 3);
  let s = 77;
  for (let i = 0; i < seed.length; i++) { s = (s * 16807) % 2147483647; seed[i] = s / 2147483647; }
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 3));
  g.instanceCount = count;
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime, uRain, uCenter: { value: new THREE.Vector3() }, uBox: { value: new THREE.Vector3(90, 70, 90) } },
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

// ------------------------------------------------------------------ horizon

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
