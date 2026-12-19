// GLSL 3 shaders for the Cinematic post pipeline. All passes draw one full-screen triangle.

export const FS_VERT = /* glsl */ `
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const COMMON = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec2 vUv;
out vec4 fragColor;
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;

/**
 * Scalable ambient obscurance (McGuire et al.) at half resolution, from the depth buffer alone.
 * Output: r = visibility (1 = open), g = view distance (for the depth-aware blur and upsample).
 */
export const AO_FRAG = COMMON + /* glsl */ `
uniform sampler2D tDepth;
uniform mat4 uProjInv;
uniform vec2 uFullTexel;   // 1 / full-res size
uniform float uRadius;     // metres
uniform float uProjScale;  // full-res pixels per metre at 1 m view depth
uniform float uIntensity;
uniform float uBias;
const int N = 10;
vec3 viewPos(vec2 uv, float d) {
  vec4 p = uProjInv * vec4(vec3(uv, d) * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
vec3 viewAt(vec2 uv) { return viewPos(uv, texture(tDepth, uv).r); }
void main() {
  float d = texture(tDepth, vUv).r;
  if (d >= 0.99999) { fragColor = vec4(1.0, 1e4, 0.0, 1.0); return; }
  vec3 P = viewPos(vUv, d);
  // normal from the depth buffer: pick the smaller difference on each axis so silhouettes stay clean
  vec3 pr = viewAt(vUv + vec2(uFullTexel.x, 0.0)), pl = viewAt(vUv - vec2(uFullTexel.x, 0.0));
  vec3 pu = viewAt(vUv + vec2(0.0, uFullTexel.y)), pd = viewAt(vUv - vec2(0.0, uFullTexel.y));
  vec3 dx = abs(pr.z - P.z) < abs(P.z - pl.z) ? pr - P : P - pl;
  vec3 dy = abs(pu.z - P.z) < abs(P.z - pd.z) ? pu - P : P - pd;
  vec3 n = normalize(cross(dx, dy));
  float rPx = min(uRadius * uProjScale / -P.z, 90.0);
  if (rPx < 1.5) { fragColor = vec4(1.0, -P.z, 0.0, 1.0); return; }
  float rot = ign(gl_FragCoord.xy) * 6.2831853;
  float r2 = uRadius * uRadius;
  float sum = 0.0;
  for (int i = 0; i < N; i++) {
    float a = (float(i) + 0.5) / float(N);
    float ang = a * 12.566 + rot; // two turns of a spiral, rotated per pixel
    vec2 off = vec2(cos(ang), sin(ang)) * (a * rPx) * uFullTexel;
    vec3 Q = viewAt(vUv + off);
    vec3 v = Q - P;
    float vv = dot(v, v), vn = dot(v, n);
    float f = max(r2 - vv, 0.0);
    sum += f * f * f * max((vn - uBias) / (0.01 + vv), 0.0);
  }
  float ao = max(0.0, 1.0 - sum * uIntensity * 5.0 / (r2 * r2 * r2 * float(N)));
  fragColor = vec4(ao, -P.z, 0.0, 1.0);
}`;

/** Separable depth-aware blur of the AO buffer. */
export const AO_BLUR_FRAG = COMMON + /* glsl */ `
uniform sampler2D tAO;
uniform vec2 uDir; // texel step
void main() {
  vec4 c = texture(tAO, vUv);
  float sum = c.r, wsum = 1.0;
  float tol = 0.03 * c.g + 0.15;
  for (int i = -3; i <= 3; i++) {
    if (i == 0) continue;
    vec4 s = texture(tAO, vUv + uDir * float(i));
    float w = exp(-float(i * i) * 0.18) * max(0.0, 1.0 - abs(s.g - c.g) / tol);
    sum += s.r * w; wsum += w;
  }
  fragColor = vec4(sum / wsum, c.g, 0.0, 1.0);
}`;

/** 13-tap downsample (Jimenez, CoD:AW). With uPrefilter it applies a soft threshold and a Karis average. */
export const DOWN_FRAG = COMMON + /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel; // source texel
uniform float uPrefilter;
uniform float uThreshold;
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 pre(vec3 c) {
  if (uPrefilter < 0.5) return c;
  float l = luma(c);
  float knee = uThreshold * 0.5;
  float soft = clamp(l - uThreshold + knee, 0.0, 2.0 * knee);
  soft = soft * soft / (4.0 * knee + 1e-4);
  float w = max(soft, l - uThreshold) / max(l, 1e-4);
  return c * w / (1.0 + l * 0.25); // Karis-style weight tames single-pixel fireflies
}
vec3 t(vec2 o) { return texture(tSrc, vUv + o * uTexel).rgb; }
void main() {
  vec3 a = t(vec2(-2, 2)), b = t(vec2(0, 2)), c = t(vec2(2, 2));
  vec3 d = t(vec2(-2, 0)), e = t(vec2(0, 0)), f = t(vec2(2, 0));
  vec3 g = t(vec2(-2, -2)), h = t(vec2(0, -2)), i = t(vec2(2, -2));
  vec3 j = t(vec2(-1, 1)), k = t(vec2(1, 1)), l = t(vec2(-1, -1)), m = t(vec2(1, -1));
  vec3 col = (j + k + l + m) * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + e * 0.125;
  fragColor = vec4(max(pre(col), 0.0), 1.0);
}`;

/** Tent upsample of the smaller level, added to the current level. */
export const UP_FRAG = COMMON + /* glsl */ `
uniform sampler2D tSmall;
uniform sampler2D tCur;
uniform vec2 uTexel; // small texel
uniform float uMix;
vec3 t(vec2 o) { return texture(tSmall, vUv + o * uTexel).rgb; }
void main() {
  vec3 s = (t(vec2(-1, 1)) + t(vec2(1, 1)) + t(vec2(-1, -1)) + t(vec2(1, -1))) * 0.0625
         + (t(vec2(0, 1)) + t(vec2(0, -1)) + t(vec2(-1, 0)) + t(vec2(1, 0))) * 0.125
         + t(vec2(0, 0)) * 0.25;
  fragColor = vec4(texture(tCur, vUv).rgb + s * uMix, 1.0);
}`;

/** Final composite: AO, depth of field, sky, aerial perspective, bloom, filmic tone map, grade, lens. */
export const COMPOSITE_FRAG = COMMON + /* glsl */ `
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform sampler2D tAO;
uniform sampler2D tBloom;
uniform sampler2D tDofA;
uniform sampler2D tDofB;
uniform vec2 uAORes;
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
uniform float uAO;
uniform float uBloom;
uniform float uDof;
uniform float uFocus;
uniform float uHazeStart;
uniform float uHazeDens;
uniform float uHazeMax;
uniform vec3 uHorizon;
uniform vec3 uZenith;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform float uTable;
uniform float uExposure;
uniform float uTime;
uniform float uGrain;
uniform float uVignette;
uniform float uGrade;
uniform float uClouds;

float vhash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(vhash(i), vhash(i + vec2(1, 0)), f.x), mix(vhash(i + vec2(0, 1)), vhash(i + vec2(1, 1)), f.x), f.y);
}
/** Slow-drifting cloud shadow cover over the ground (0 = open sun, 1 = shaded). */
float cloudShade(vec2 xz) {
  vec2 p = xz / 210.0 + vec2(uTime * 0.010, uTime * 0.004);
  float n = vnoise(p) * 0.55 + vnoise(p * 2.03 + 7.1) * 0.28 + vnoise(p * 4.11 + 3.7) * 0.17;
  return smoothstep(0.52, 0.68, n);
}

vec3 RRTAndODTFit(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 aces(vec3 color) {
  const mat3 IN = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 OUT = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  color *= uExposure / 0.6;
  return clamp(OUT * RRTAndODTFit(IN * color), 0.0, 1.0);
}
vec3 srgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

void main() {
  vec3 col = texture(tColor, vUv).rgb;
  float d = texture(tDepth, vUv).r;
  bool sky = d >= 0.99999;
  vec4 vp = uProjInv * vec4(vec3(vUv, sky ? 0.5 : d) * 2.0 - 1.0, 1.0);
  vec3 vpos = vp.xyz / vp.w;
  float z = -vpos.z;
  float dist = length(vpos);
  vec3 dirW = normalize(mat3(uCamWorld) * vpos);

  // depth of field (close zoom only): blend toward pre-blurred copies by circle of confusion
  if (uDof > 0.0) {
    float zz = sky ? 1e4 : z;
    float coc = smoothstep(uFocus * 1.3, uFocus * 3.0, zz);
    coc = clamp(coc * uDof, 0.0, 1.0);
    if (coc > 0.01) {
      vec3 bA = texture(tDofA, vUv).rgb, bB = texture(tDofB, vUv).rgb;
      vec3 bl = mix(bA, bB, smoothstep(0.4, 1.0, coc));
      col = mix(col, bl, smoothstep(0.0, 0.5, coc));
    }
  }

  // ambient occlusion, joint-bilateral upsample from half resolution
  if (uAO > 0.0 && !sky) {
    vec2 p = vUv * uAORes - 0.5;
    ivec2 b = ivec2(floor(p));
    vec2 f = fract(p);
    ivec2 mx = ivec2(uAORes) - 1;
    vec4 s00 = texelFetch(tAO, clamp(b, ivec2(0), mx), 0);
    vec4 s10 = texelFetch(tAO, clamp(b + ivec2(1, 0), ivec2(0), mx), 0);
    vec4 s01 = texelFetch(tAO, clamp(b + ivec2(0, 1), ivec2(0), mx), 0);
    vec4 s11 = texelFetch(tAO, clamp(b + ivec2(1, 1), ivec2(0), mx), 0);
    float tol = 0.02 * z + 0.05;
    vec4 w = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
    w *= vec4(1.0) / (vec4(abs(s00.g - z), abs(s10.g - z), abs(s01.g - z), abs(s11.g - z)) / tol + 0.05);
    float ao = dot(w, vec4(s00.r, s10.r, s01.r, s11.r)) / max(dot(w, vec4(1.0)), 1e-5);
    // bright, sunlit surfaces are dominated by direct light: occlude them a little less
    float k = uAO * (1.0 - 0.35 * smoothstep(0.6, 2.0, luma(col)));
    col *= mix(1.0, ao, k);
  }

  // drifting cloud shadows: the sun-lit share of the ground dims under passing clouds
  if (uClouds > 0.0 && !sky) {
    vec3 wp = uCamWorld[3].xyz + dirW * dist;
    col *= 1.0 - uClouds * cloudShade(wp.xz - uSunDir.xz / max(uSunDir.y, 0.2) * wp.y);
  }

  // sky gradient with a warm glow toward the sun (the war table keeps its flat wood colour)
  float sunAmt = max(dot(dirW, uSunDir), 0.0);
  if (sky) {
    float el = clamp(dirW.y, 0.0, 1.0);
    vec3 s = mix(uHorizon, uZenith, pow(el, 0.55));
    s += uSunCol * (pow(sunAmt, 6.0) * 0.18 + pow(sunAmt, 120.0) * 1.5);
    col = mix(s, col, uTable);
  } else if (uHazeMax > 0.0) {
    // aerial perspective: distant ground fades and cools toward the horizon colour
    float h = (1.0 - exp(-max(dist - uHazeStart, 0.0) * uHazeDens)) * uHazeMax;
    vec3 hc = uHorizon * 0.95 + uSunCol * pow(sunAmt, 4.0) * 0.12;
    col = mix(col, hc, h);
  }

  col += texture(tBloom, vUv).rgb * uBloom;

  vec3 c = aces(col);
  // grade: cooler shadows, warmer highlights, a touch less saturation in the mids, gentle S curve
  float l = luma(c);
  vec3 g = c;
  g += vec3(-0.012, 0.002, 0.016) * (1.0 - smoothstep(0.0, 0.45, l));
  g += vec3(0.022, 0.010, -0.018) * smoothstep(0.45, 1.0, l);
  g = mix(vec3(luma(g)), g, 0.94);
  g = mix(g, g * g * (3.0 - 2.0 * g), 0.18);
  c = mix(c, clamp(g, 0.0, 1.0), uGrade);
  c = srgb(c);

  vec2 q = vUv - 0.5;
  c *= 1.0 - uVignette * pow(dot(q, q) * 2.0, 1.5);
  float n = ign(gl_FragCoord.xy + fract(uTime * 7.31) * 157.0) - 0.5;
  float n2 = ign(gl_FragCoord.yx * 1.37 + fract(uTime * 3.17) * 91.0) - 0.5;
  float lc = luma(c);
  c += (n + n2) * (uGrain * (0.35 + lc * (1.0 - lc) * 2.6) + 1.0 / 255.0);
  fragColor = vec4(c, 1.0);
}`;
