/**
 * How men die. The dying are drawn with their own jointed models (fallGeo) and everything happens here in the vertex
 * shader: the CPU only passes how long ago the man was hit, how he dies, which way, and how he stood at that moment.
 * At large ages every curve has settled, so the same function with a large age is the corpse: a man never changes
 * pose, size or kit when he is handed over from the falling to the lying meshes.
 *
 * iFall = (seconds since the blow, kind, direction he goes down, strength); iMove = (ground slope x, z, velocity x, z).
 * Directions are in the man's own frame (+z = where he faced). aPart.w marks the limb segment, see Seg.
 */

/** Ways to die (iFall.y). */
export enum Fall {
  /** Staggers a step, then goes over. */
  Topple = 0,
  /** Legs give way under him. */
  Buckle,
  /** Sinks to his knees, stays there for a moment, then tips over. */
  Kneel,
  /** Knocked off his feet: a short flight, then a slide. */
  Flung,
}
/** Seconds after which everybody lies still and the cheaper, shadowless lying meshes take over. */
export const FALL_TIME = 3;

export const DYING = /* glsl */`
attribute vec4 iFall;
attribute vec4 iMove;
float gLie = 0.0;
const vec3 UP = vec3(0.0, 1.0, 0.0);

float ss(float a, float b, float t) { return smoothstep(a, b, t); }
float bump(float a, float b, float t) { float u = clamp((t - a) / (b - a), 0.0, 1.0); return 4.0 * u * (1.0 - u); }
/** Falling: starts slowly, lands at speed. */
float drop(float a, float b, float t) { float u = clamp((t - a) / (b - a), 0.0, 1.0); return u * u * (1.6 - 0.6 * u); }
/** Turn v so that 'up' goes over toward the horizontal direction d. */
vec3 tip(vec3 v, vec3 d, float a) {
  float c = cos(a), s = sin(a), f = dot(v, d);
  return v + d * (f * c + v.y * s - f) + UP * (v.y * c - f * s - v.y);
}
/** Two-bone limb from R toward T, bending toward pole. J = knee or elbow, E = reached end. */
void ik(vec3 R, vec3 T, float a, float b, vec3 pole, out vec3 J, out vec3 E) {
  vec3 v = T - R;
  float D = clamp(length(v), abs(a - b) + 0.08, (a + b) * 0.998);
  vec3 u = normalize(v);
  float x = (a * a - b * b + D * D) / (2.0 * D);
  vec3 w = normalize(pole - u * dot(pole, u) + vec3(1e-4));
  J = R + u * x + w * sqrt(max(a * a - x * x, 0.0));
  E = R + u * D;
  J.y = max(J.y, 0.06);
}
/** Local limb coordinates (hanging down -y, front +z) to a segment pointing along dn. */
vec3 along(vec3 l, vec3 dn, vec3 hint) {
  vec3 Z = normalize(hint + dn * -dot(hint, dn) + vec3(1e-4));
  return cross(-dn, Z) * l.x - dn * l.y + Z * l.z;
}

/** A pike, lance or bow let go: it tips over about its foot and comes to rest on the ground. */
void dropped(inout vec3 p, inout vec3 n, vec3 c, float butt, float a0, float beta, float t, float delay, float len, vec3 shift) {
  float a = mix(a0, 1.5708, drop(delay, delay + mix(len, 0.4, a0 / 1.5708), t));
  vec3 d = vec3(sin(beta), 0.0, cos(beta));
  vec3 v = tip(p - c, d, a);
  c.y = max(mix(c.y, 0.04, drop(delay, delay + 0.45, t)), butt * cos(a) + 0.04);
  p = c + v + shift * ss(0.0, 0.6, t);
  n = tip(n, d, a);
}

/** Foot soldiers, and riders once they have lost their seat. */
void dieMan(inout vec3 p, inout vec3 n, int limb, bool rider) {
  float seed = iData.x, dir = iFall.z, pw = iFall.w;
  int kind = int(iFall.y + 0.5);
  float t = iFall.x * (0.9 + 0.22 * hashS(seed, 30.0));
  float sd = p.x >= 0.0 ? 1.0 : -1.0;
  float h1 = hashS(seed, 31.0), h2 = hashS(seed, 32.0 + sd), h3 = hashS(seed, 35.0 + sd), h4 = hashS(seed, 38.0);
  vec3 d = vec3(sin(dir), 0.0, cos(dir));
  bool up = cos(dir) + (h1 - 0.5) * 0.9 < 0.0; // ends on his back or on his face
  float face = up ? 1.0 : -1.0;

  // ---- how the hips travel, how far he has gone over, how the back bends
  float TL, hp, off, th, curl, rel, kn = 0.0, stp = 0.0, jolt = bump(0.0, 0.4, t);
  if (rider || kind == 3) {
    float t0 = rider ? 0.26 : 0.0, Tf = rider ? 0.62 : 0.5 + 0.25 * pw, D = rider ? 1.65 : 1.2 + 2.2 * pw;
    TL = t0 + Tf;
    float u = clamp((t - t0) / Tf, 0.0, 1.0);
    hp = (rider ? mix(1.62 - 0.12 * ss(0.0, 0.3, t), 0.17, u * u) + 0.3 * u * (1.0 - u) : mix(0.9, 0.17, u) + (1.8 + 3.2 * pw) * u * (1.0 - u));
    off = D * u + 0.35 * (1.0 - exp(-4.0 * max(t - TL, 0.0)));
    th = 1.5 * ss(0.0, 0.9, u);
    curl = face * 0.55 * bump(t0, TL * 1.1, t);
    rel = ss(t0, t0 + 0.3, t);
  } else if (kind == 0) {
    TL = 1.05; stp = 0.32;
    th = 1.53 * drop(0.2, TL, t);
    hp = max(0.17, 0.9 * cos(th) - 0.07 * bump(0.05, 0.6, t));
    off = stp * ss(0.0, 0.35, t) + 0.72 * sin(th);
    curl = face * (-0.28 * jolt + 0.3 * bump(0.35, 1.1, t));
    rel = ss(TL - 0.3, TL + 0.12, t);
  } else if (kind == 1) {
    TL = 1.0; stp = 0.1;
    th = 1.53 * drop(0.28, TL, t);
    hp = mix(0.9, 0.17, drop(0.06, 0.86, t));
    off = stp * ss(0.0, 0.35, t) + 0.32 * ss(0.25, TL, t);
    curl = 0.5 * bump(0.08, 1.0, t);
    rel = ss(0.5, TL + 0.12, t);
  } else {
    TL = 1.8;
    kn = ss(0.06, 0.48, t) * (1.0 - ss(1.3, 1.65, t));
    th = 0.07 * sin(t * 4.0) * kn + 1.53 * drop(1.12, TL, t);
    hp = mix(mix(0.9, 0.47, drop(0.06, 0.5, t)), 0.17, drop(1.2, TL, t));
    off = 0.55 * ss(1.1, TL, t);
    curl = 0.42 * ss(0.3, 0.75, t) * (1.0 - ss(1.25, 1.75, t)) - 0.15 * jolt;
    rel = ss(1.35, TL + 0.1, t);
  }
  hp += (kind == 3 && !rider ? 0.1 : 0.05) * bump(TL, TL + 0.22, t);
  gLie = ss(TL - 0.12, TL + 0.15, t);
  vec3 carry = vec3(iMove.z, 0.0, iMove.w) * 0.27 * (1.0 - exp(-3.0 * t));
  vec3 P = d * off + carry + UP * hp;

  // ---- body axes: turned so he lands on chest or back, then tipped over
  float tw = mod((up ? dir + 3.14159 : dir) + 3.14159, 6.28318) - 3.14159;
  tw *= ss(0.05, TL, t);
  vec3 Xs = vec3(cos(tw), 0.0, -sin(tw)), Zs = vec3(sin(tw), 0.0, cos(tw));
  mat3 B = mat3(tip(Xs, d, th), tip(UP, d, th), tip(Zs, d, th));

  if (limb == 5) {
    float ft = iData.z, b = ft > 0.3 ? (h1 - 0.5) * 0.9 : h4 * 6.283;
    if (rider) dropped(p, n, vec3(-0.3, 1.67, 0.2), 0.8, 1.42 * ft, b, t, 0.1, 1.0, carry + d * 0.5);
    else dropped(p, n, vec3(-0.27, 0.98, 0.2), 1.05, 1.38 * ft, b, t, 0.12 + 0.2 * h1, 1.15, carry + d * 0.3 * ss(0.0, 1.0, t));
    return;
  }
  if (limb == 15) {
    dropped(p, n, vec3(0.27, 0.95, 0.12), 0.68, 0.0, 1.57 + (h1 - 0.5) * 1.2, t, 0.1, 0.6, carry + d * 0.35 + Xs * 0.25);
    return;
  }
  vec3 q = p;
  if (rider) q.y -= 0.72;
  bool leg = limb == 1 || limb == 2;
  bool skirt = limb == 0 && q.y < 0.88;

  // ---- head, trunk, shoulders
  bool arm = limb > 2;
  vec3 tq = arm ? vec3(sd * 0.255, 1.4, 0.0) : q, tn = n;
  if (!arm && !leg) {
    float hw = ss(1.45, 1.53, tq.y);
    if (hw > 0.0) {
      float a = (h4 - 0.5) * 1.7 * gLie * hw, c = cos(a), s = sin(a);
      tq.xz = vec2(tq.x * c + tq.z * s, -tq.x * s + tq.z * c); tn.xz = vec2(tn.x * c + tn.z * s, -tn.x * s + tn.z * c);
      a = hw * (-face * 0.45 * jolt * (1.0 - kn) + 0.4 * kn + (up ? -0.3 : 0.22) * gLie);
      tq = rotX(tq, a, vec2(1.47, 0.0)); tn = nrotX(tn, a);
    }
    if (tq.y < 0.95) tq.z *= mix(1.0, 0.6, gLie);
  }
  float cw = curl * ss(0.9, 1.3, tq.y);
  tq = rotX(tq, cw, vec2(0.95, 0.0)) - UP * 0.9; tn = nrotX(tn, cw);
  vec3 body = P + B * tq, bodyN = B * tn;

  if (leg || skirt) {
    // feet stay planted, step once with the stagger, and are dragged along or folded under when he goes down
    vec3 hip = P + B * vec3(sd * 0.1, 0.0, 0.0);
    float w0 = sd > 0.0 ? 0.03 : 0.17;
    vec3 F0 = Xs * sd * 0.1 + carry + d * stp * ss(w0, w0 + 0.2, t) + UP * (0.09 + 0.1 * bump(w0, w0 + 0.2, t) * step(0.2, stp));
    F0 += Zs * (-0.36 * kn) + UP * 0.03 * kn;
    float L = (kind == 1 && !rider ? 0.42 : 0.6) + 0.3 * h2;
    vec3 F1 = P - B[1] * L + B[0] * sd * (0.1 + 0.22 * h3);
    F1.y = mix(F1.y, 0.075, gLie);
    vec3 pole0 = Zs;
    if (rider) { F0 = P + vec3(sd * 0.34, -0.66, 0.0); pole0 = vec3(sd * 0.6, 0.0, 0.8); }
    vec3 T = mix(F0, F1, rel) + UP * (rider ? 0.0 : 0.14 * bump(TL - 0.2, TL + 0.3, t));
    vec3 J, E;
    ik(hip, T, 0.42, 0.39, mix(pole0, B[0] * sd + UP * 0.3 * face + B[2] * 0.2, rel), J, E);
    E.y = max(E.y, 0.06);
    vec3 d1 = normalize(J - hip), d2 = normalize(E - J);
    vec3 hint = mix(Zs, normalize(B[2] + B[0] * sd * 0.6), rel);
    if (skirt) {
      float w = 0.8 * ss(0.88, 0.6, q.y);
      vec3 l = vec3(q.x - sd * 0.1, q.y - 0.9, q.z * mix(1.0, 0.6, gLie));
      p = mix(body, hip + along(l, d1, hint), w);
      n = normalize(mix(bodyN, along(n, d1, hint), w));
      return;
    }
    if (aPart.w < 0.5) { p = hip + along(vec3(q.x - sd * 0.1, q.y - 0.9, q.z), d1, hint); n = along(n, d1, hint); }
    else if (aPart.w < 1.9) { p = J + along(vec3(q.x - sd * 0.1, q.y - 0.48, q.z), d2, hint); n = along(n, d2, hint); }
    else {
      // boots: flat on the ground, on the toes when kneeling, rolled outward when lying
      vec3 fy = mix(mix(UP, Zs, kn), -d2, rel), fz = mix(mix(Zs, -UP, kn), normalize(B[0] * sd + (up ? UP * 0.7 : -B[1] * 0.8)), rel);
      if (rider) fy = mix(-d2, fy, rel);
      fy = normalize(fy);
      p = E + along(vec3(q.x - sd * 0.1, q.y - 0.09, q.z), -fy, fz); n = along(n, -fy, fz);
    }
    return;
  }
  if (arm) {
    bool left = limb == 3 || limb == 11 || limb == 16;
    vec3 S = body;
    vec3 rest = S - B[1] * 0.46 + B[2] * 0.16 + B[0] * sd * 0.04;
    // hit by an arrow: one hand goes to the wound; struck down: arms fly out
    bool clutch = kind < 3 && !rider && pw > 0.5 && (h4 > 0.5) == left;
    vec3 mid = clutch ? P + B * vec3(sd * 0.06, 0.34, 0.2) : S + B * vec3(sd * (0.2 + 0.2 * h2), -0.1 + 0.4 * h3, 0.22) - d * 0.12;
    vec3 fin = S + B[0] * sd * (0.2 + 0.28 * h2) + B[1] * (-0.3 + 0.75 * h3);
    fin.y = 0.055;
    vec3 T = mix(mix(rest, mid, ss(0.03, 0.3, t) * (clutch ? 1.0 : 1.0 - 0.7 * kn)), fin, gLie);
    vec3 J, E;
    ik(S, T, 0.272, 0.245, mix(-B[2] + B[0] * sd * 0.5, B[1] * (h3 > 0.45 ? -1.0 : 1.0), gLie), J, E);
    J.y = max(J.y, 0.07); E.y = max(E.y, 0.05);
    vec3 hint = normalize(mix(B[2], left ? UP : B[1], gLie) + vec3(1e-3));
    if (aPart.w < 0.5) { vec3 d1 = normalize(J - S); p = S + along(vec3(q.x - sd * 0.255, q.y - 1.4, q.z), d1, hint); n = along(n, d1, hint); return; }
    // forearm, and the sword or shield on it: straighten the rest bend (aPart.w = 1 + bend / 2), then follow
    float be = (aPart.w - 1.0) * 2.0;
    vec3 l = rotX(vec3(q.x - sd * 0.27, q.y - 1.13, q.z), be, vec2(0.0)), ln = nrotX(n, be), d2 = normalize(E - J);
    if (limb == 16) l.z *= mix(1.0, 0.45, gLie);
    p = J + along(l, d2, hint); n = along(ln, d2, hint);
    return;
  }
  p = body; n = bodyN;
}

/** The horse: forelegs fold or it rears, then it rolls onto its side. */
void dieHorse(inout vec3 p, inout vec3 n, int limb) {
  float seed = iData.x, t = iFall.x * (0.9 + 0.22 * hashS(seed, 30.0));
  float s = sin(iFall.z) >= 0.0 ? 1.0 : -1.0;       // the side its back rolls toward (where the rider goes)
  float rear = hashS(seed, 41.0) < 0.3 ? 1.0 : 0.0, h = hashS(seed, 42.0);
  gLie = ss(0.95, 1.25, t);
  float down = drop(0.3, 1.1, t), r = s * 1.5 * down;
  float pitch = mix(0.42 * ss(0.02, 0.36, t), -0.5 * ss(0.0, 0.34, t), rear) * (1.0 - ss(0.5, 1.1, t));
  float yaw = (h - 0.5) * 0.9 * down;
  float hc = mix(1.2 - (rear > 0.5 ? -0.1 : 0.34) * ss(0.02, 0.4, t), 0.35, drop(0.4, 1.1, t)) + 0.07 * bump(1.1, 1.35, t);
  vec3 carry = vec3(iMove.z, 0.0, iMove.w) * 0.27 * (1.0 - exp(-3.0 * t));
  vec3 C = carry + vec3(s * 0.75 * down, hc, 0.25 * ss(0.0, 0.5, t) * (1.0 - rear));
  float cp = cos(pitch), sp = sin(pitch), cr = cos(r), sr = sin(r), cy = cos(yaw), sy = sin(yaw);
  mat3 B = mat3(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy) * mat3(cr, -sr, 0.0, sr, cr, 0.0, 0.0, 0.0, 1.0) * mat3(1.0, 0.0, 0.0, 0.0, cp, sp, 0.0, -sp, cp);
  if (limb >= 6 && limb <= 9) {
    bool fore = limb < 8;
    vec2 pv = aAnim.yz;
    float sd = p.x >= 0.0 ? 1.0 : -1.0, a = pv.x - 0.58, b = 0.53, hl = hashS(seed, 43.0 + float(limb));
    vec3 hip = C + B * vec3(sd * 0.17, pv.x - 1.2, pv.y);
    vec3 F0 = carry + vec3(sd * 0.17, 0.05, pv.y);
    float fold = fore ? ss(0.0, 0.3, t) : 0.0;
    if (rear > 0.5) F0 = mix(F0, hip + vec3(0.0, -0.55, 0.45), fold); else F0 += vec3(0.0, 0.05, -0.45) * fold;
    vec3 F1 = hip - B[1] * (0.78 + 0.22 * hl) + B[2] * ((hl - 0.5) * 0.7 + (fore ? 0.15 : -0.15));
    F1.y = mix(F1.y, sd == s ? 0.07 : 0.2, gLie);
    vec3 T = mix(F0, F1, ss(0.42, 0.95, t)), J, E, hint = B[2];
    // last kicks
    T += B[2] * 0.12 * sin(t * 11.0 + hl * 6.0) * bump(0.9, 2.2, t);
    ik(hip, T, a, b, fore ? B[2] : -B[2], J, E);
    if (aPart.w < 0.5) { vec3 d1 = normalize(J - hip); p = hip + along(vec3(p.x - sd * 0.17, p.y - pv.x, p.z - pv.y), d1, hint); n = along(n, d1, hint); }
    else { vec3 d2 = normalize(E - J); p = J + along(vec3(p.x - sd * 0.17, p.y - 0.58, p.z - pv.y), d2, hint); n = along(n, d2, hint); }
    return;
  }
  if (limb == 10) {
    // the head is thrown up, then comes down flat on the ground
    float a = -0.45 * bump(0.0, 0.6, t) + 0.35 * gLie;
    p = rotX(p, a, aAnim.yz); n = nrotX(n, a);
    float b = s * 0.36 * ss(0.8, 1.3, t), c = cos(b), q = sin(b);
    p.z -= 0.6; p.xz = vec2(p.x * c + p.z * q, -p.x * q + p.z * c); p.z += 0.6;
    n.xz = vec2(n.x * c + n.z * q, -n.x * q + n.z * c);
  }
  p = C + B * (p - UP * 1.2); n = B * n;
}

/** The engine breaks up: wheels fall flat, the frame drops, the uprights fold and the arm comes down on top. */
void dieEngine(inout vec3 p, inout vec3 n, int part) {
  float seed = iData.x, t = iFall.x, pw = iFall.w;
  vec3 c = vec3(aPart.w, aAnim.yz), mv = vec3(0.0);
  float h = hashS(seed, 50.0 + float(part)), sd = c.x >= 0.0 ? 1.0 : -1.0;
  float ax = 0.0, az = 0.0, ay = 0.0, k;
  float tilt = (hashS(seed, 60.0) - 0.5) * 0.3, frame = drop(0.15, 0.6, t);
  gLie = ss(0.9, 1.2, t);
  if (part == 1) { mv.y = -0.42 * frame + 0.05 * bump(0.6, 0.8, t); ax = (h - 0.5) * 0.12 * frame; az = tilt * 0.35 * frame; }
  else if (part == 2) {
    float hw = hashS(seed, 70.0 + sd + c.z * 2.0);
    k = drop(0.05 + 0.3 * hw, 0.75 + 0.3 * hw, t);
    az = -sd * 1.53 * k; mv = vec3(sd * (0.35 + 0.5 * hw + 0.8 * pw * h), -0.35, (hw - 0.5) * 0.6) * k;
  } else if (part == 3) { k = drop(0.2, 0.95, t); ax = (h < 0.5 ? -1.2 : 1.15) * k; mv.y = -0.36 * frame; mv.x = tilt * k; }
  else if (part == 4) { k = drop(0.12, 0.9, t); ax = -0.4 * k; ay = (h - 0.5) * 1.1 * k; az = tilt * k; mv = vec3(0.3 * (h - 0.5), -0.86, -0.15 - 0.5 * pw) * k + UP * 0.08 * bump(0.9, 1.15, t); }
  else if (part == 5) { k = drop(0.0, 0.5, t); ax = 0.5 * k; ay = (h - 0.5) * k; mv = vec3(0.1, -0.64, 0.75 + 0.4 * pw) * k + UP * 0.04 * bump(0.5, 0.65, t); }
  else if (part == 6) { k = drop(0.3, 1.0, t); az = -sd * 1.5 * k; mv = vec3(sd * 0.3, -c.y + 0.05, 0.0) * k; }
  else if (part == 7) { k = drop(0.0, 0.7, t); mv = vec3((h - 0.5) * 1.5, -1.9, -0.8 - h) * k + UP * 0.15 * bump(0.7, 1.0, t); ax = -3.0 * k; }
  p = rotX(p - c, ax, vec2(0.0)); n = nrotX(n, ax);
  float cs = cos(az), sn = sin(az);
  p.xy = vec2(p.x * cs - p.y * sn, p.x * sn + p.y * cs); n.xy = vec2(n.x * cs - n.y * sn, n.x * sn + n.y * cs);
  cs = cos(ay); sn = sin(ay);
  p.xz = vec2(p.x * cs + p.z * sn, -p.x * sn + p.z * cs); n.xz = vec2(n.x * cs + n.z * sn, -n.x * sn + n.z * cs);
  p += c + mv;
}

void die(inout vec3 p, inout vec3 n) {
  int limb = int(aAnim.x + 0.5), rig = int(aAnim.w + 0.5), vk = int(aPart.y + 0.5);
  float age = iFall.x, hh = hashS(iData.x, 3.0);
  if ((vk == 3 && hh >= 0.45) || (vk == 4 && (hh < 0.45 || hh >= 0.8)) || (vk == 5 && hh < 0.8)) { p = vec3(0.0, -1.0, 0.0); return; }
  vec3 p0 = p, n0 = n;
  if (rig == 5) dieHorse(p, n, limb);
  else if (rig == 7) dieEngine(p, n, limb);
  else dieMan(p, n, limb, rig == 6);
  // soft bodies: what would be under the ground is pressed flat against it; then follow the slope
  float k = smoothstep(0.0, 0.5, age);
  p.y = max(p.y, 0.012 * k);
  p.y += dot(iMove.xy, p.xz) * k;
  // the first moments ease over from whatever he was doing
  if (age < 0.22 && rig != 7) {
    vec3 lp = rig == 6 && (limb == 1 || limb == 2) ? p : p0, ln = n0;
    animate(lp, ln);
    float b = smoothstep(0.0, 0.22, age);
    p = mix(lp, p, b); n = normalize(mix(ln, n, b));
  }
}
`;
