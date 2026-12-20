// The table the campaign is played on: planks, the framed board with its cut-away edge, and what the players left lying about.
import * as THREE from 'three';
import { rng } from '../../core/terrain';
import { ModelBuilder } from '../../render/models';
import { RH, RW } from './map';

/** Height of the table top below the board, width of the frame and how high it stands. */
const DOWN = -30, RAIL = 24, TOP = 3;
/** Candles: x, z, height. */
const CANDLES = [[-92, 84, 62], [-124, 112, 42], [RW + 100, RH - 70, 54]];

/** Planks, drawn once: long boards with grain, knots and dark joints. */
function plankTexture(base: [number, number, number], rows: number, seed: number) {
  const N = 1024, c = document.createElement('canvas'), r = rng(seed);
  c.width = c.height = N;
  const g = c.getContext('2d')!, H = N / rows, rgb = (k: number, a = 1) => `rgba(${base.map((v) => Math.round(Math.min(255, v * k))).join()},${a})`;
  for (let j = 0; j < rows; j++) {
    const y = j * H, cut = r() * N, tone = [0.85 + r() * 0.3, 0.85 + r() * 0.3];
    g.save(); g.beginPath(); g.rect(0, y, N, H); g.clip();
    for (let s = 0; s < 2; s++) { g.fillStyle = rgb(tone[s]); g.fillRect(s ? cut : 0, y, s ? N - cut : cut, H); }
    for (let k = 0; k < 70; k++) {
      // whole waves only, so the tile repeats without a seam
      const y0 = y + r() * H, a = 1 + r() * 5, f = 1 + Math.floor(r() * 3), p = r() * 6.28;
      g.strokeStyle = rgb(r() < 0.65 ? 0.55 : 1.45, 0.1 + r() * 0.2); g.lineWidth = 0.6 + r() * 2.2;
      g.beginPath();
      for (let x = 0; x <= N; x += 16) g.lineTo(x, y0 + Math.sin((x / N) * 6.2832 * f + p) * a);
      g.stroke();
    }
    if (r() < 0.6) {
      const x = 60 + r() * (N - 120), q = y + H * (0.3 + r() * 0.4);
      for (let k = 5; k > 0; k--) { g.strokeStyle = rgb(0.4, 0.45); g.lineWidth = 1.6; g.beginPath(); g.ellipse(x, q, k * 5, k * 2.6, 0, 0, 6.3); g.stroke(); }
    }
    g.fillStyle = rgb(0.22); g.fillRect(cut - 1.5, y, 3, H); g.fillRect(0, y, N, 2.5);
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  return t;
}

/** The lamp hangs over the board: away from it the room is dark. */
function lampLit(m: THREE.MeshStandardMaterial) {
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = 'varying vec2 vLamp;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvLamp = (modelMatrix * vec4(position, 1.0)).xz;');
    sh.fragmentShader = 'varying vec2 vLamp;\n' + sh.fragmentShader.replace('#include <opaque_fragment>', `float lamp = length((vLamp - vec2(${RW / 2}.0, ${RH / 2}.0)) / vec2(1150.0, 900.0));
      outgoingLight *= mix(0.04, 1.0, exp(-lamp * lamp * 1.5));\n#include <opaque_fragment>`);
  };
  return m;
}

/** Painted models on the table: everything the two players need, and some things they don't. */
function props() {
  const b = new ModelBuilder('lowpoly'), r = rng(8), Y = DOWN;
  // dice, pips and all
  const FACES = [[[0, 0]], [[-1, -1], [1, 1]], [[-1, -1], [0, 0], [1, 1]], [[-1, -1], [1, 1], [-1, 1], [1, -1]], [[-1, -1], [1, 1], [-1, 1], [1, -1], [0, 0]], [[-1, -1], [-1, 0], [-1, 1], [1, -1], [1, 0], [1, 1]]];
  const die = (x: number, z: number, yaw: number, s: number, col: number, top: number, ink = 0x18130f) => {
    b.box(s, s, s, col, false, [x, Y + s / 2, z], [0, yaw, 0]);
    const c = Math.cos(yaw), q = Math.sin(yaw);
    const pip = (u: number, y: number, v: number, tilt: number) => b.cyl(s * 0.085, s * 0.085, 0.4, 10, ink, false, [x + (u * c + v * q) * s, Y + y * s, z + (v * c - u * q) * s], [tilt, yaw, 0]);
    for (const [u, v] of FACES[top - 1]) pip(u * 0.26, 1, v * 0.26, 0);
    for (const [u, v] of FACES[(top + 1) % 6]) pip(u * 0.26, 0.5 + v * 0.26, 0.5, Math.PI / 2);
  };
  const PALE = 0xf2e6cc;
  die(410, RH + 78, 0.4, 19, 0xe9dfc6, 5); die(446, RH + 92, 1.2, 19, 0xe9dfc6, 2); die(424, RH + 116, 2.1, 19, 0x8f2119, 6, PALE);
  die(-84, 250, 0.7, 19, 0x24488f, 3, PALE); die(-108, 222, 0.1, 19, 0x24488f, 1, PALE);
  // candlesticks
  for (const [x, z, h] of CANDLES) {
    b.cyl(24, 27, 4, 24, 0xb08a3c, false, [x, Y + 2, z]).cyl(21, 24, 2.5, 24, 0x8a6a2a, false, [x, Y + 5, z]).cyl(10, 12, 7, 18, 0xb08a3c, false, [x, Y + 8, z]);
    b.cyl(7.6, 8.2, h, 16, 0xe9dcb8, false, [x, Y + 10 + h / 2, z]).cyl(0.5, 0.5, 5, 5, 0x201812, false, [x, Y + 12 + h, z]);
    for (let k = 0; k < 6; k++) { const a = r() * 6.3, l = 8 + r() * h * 0.5; b.cyl(1.6, 2.2, l, 7, 0xe2d3a8, false, [x + Math.cos(a) * 7.4, Y + 10 + h - l / 2, z + Math.sin(a) * 7.4]); }
  }
  // a mug of ale
  {
    const x = RW + 120, z = 170, R = 35;
    for (let k = 0; k < 14; k++) { const a = (k / 14) * 6.2832; b.box(R * 0.455, 78, 5, k % 2 ? 0x7a5230 : 0x6a4526, false, [x + Math.sin(a) * R, Y + 39, z + Math.cos(a) * R], [0, a, 0]); }
    for (const y of [12, 64]) b.add(new THREE.TorusGeometry(R + 2.6, 2.2, 6, 28), 0x55504a, false, [x, Y + y, z], [Math.PI / 2, 0, 0]);
    b.cyl(R - 2, R - 2, 66, 24, 0xc98f2e, false, [x, Y + 33.5, z]);
    for (let k = 0; k < 26; k++) { const a = r() * 6.3, d = Math.sqrt(r()) * (R - 8), s = 4 + r() * 5; b.add(new THREE.IcosahedronGeometry(s, 1), 0xf3ead2, false, [x + Math.cos(a) * d, Y + 68, z + Math.sin(a) * d]); }
    b.add(new THREE.TorusGeometry(21, 4.5, 8, 18, Math.PI), 0x6a4526, false, [x + R, Y + 38, z], [0, 0, -Math.PI / 2]);
  }
  // paint pots, and a brush lying beside them
  [0x2f62b5, 0xb0352c, 0x4f7a34, 0xd2a73c, 0xded5c0].forEach((c, k) => {
    const x = RW + 76 + (k % 3) * 31, z = 336 + Math.floor(k / 3) * 34 + (k % 2) * 7;
    b.cyl(11, 11, 20, 18, 0xcfc8b8, false, [x, Y + 10, z]).cyl(11.4, 11.4, 9, 18, c, false, [x, Y + 9, z]);
    if (k < 3) b.cyl(9.6, 9.6, 0.6, 18, c, false, [x, Y + 20.1, z]); else b.cyl(11.8, 11.8, 6, 18, 0x26221e, false, [x, Y + 22, z]);
  });
  b.cyl(1.4, 2.2, 74, 8, 0x9a3a28, false, [RW + 104, Y + 2.2, 420], [Math.PI / 2, 1.15, 0]).cyl(2, 2, 9, 8, 0xb9b4a8, false, [RW + 66, Y + 2.2, 403], [Math.PI / 2, 1.15, 0]).cone(2, 10, 8, 0x2f62b5, false, [RW + 57.5, Y + 2.2, 399], [-Math.PI / 2, 1.15, 0]);
  // the rule book, open
  for (const s of [-1, 1]) {
    b.box(88, 3, 112, 0x5a2a1c, false, [180 + s * 44, Y + 1.5, RH + 108]).box(82, 7, 104, 0xeadfc0, false, [180 + s * 41.5, Y + 6, RH + 108]);
    for (let k = 0; k < 15; k++) { const short = k % 5 === 4, w = (short ? 34 : 60) + r() * 4; b.box(w, 0.4, 2, k ? 0x6d5a46 : 0x9a3a28, false, [180 + s * 42 - (64 - w) / 2, Y + 9.6, RH + 64 + k * 6.2]); }
  }
  // a ruler
  b.box(250, 2, 17, 0xc9a052, false, [660, Y + 1, RH + 84], [0, 0.07, 0]);
  for (let k = 0; k <= 48; k++) { const u = k * 5 - 120, l = k % 4 ? 4.5 : 9, v = l / 2 - 8; b.box(0.7, 0.4, l, 0x2a1c12, false, [660 + u * Math.cos(0.07) + v * Math.sin(0.07), Y + 2, RH + 84 - u * Math.sin(0.07) + v * Math.cos(0.07)], [0, 0.07, 0]); }
  // a compass in a brass case
  {
    const x = 880, z = RH + 96;
    b.cyl(31, 33, 9, 32, 0xb08a3c, false, [x, Y + 4.5, z]).cyl(27, 27, 0.8, 32, 0xeadfc0, false, [x, Y + 9.2, z]).cyl(2.4, 2.4, 2.4, 12, 0xb08a3c, false, [x, Y + 10.6, z]);
    for (let k = 0; k < 16; k++) { const a = (k / 16) * 6.2832; b.box(k % 4 ? 0.9 : 2.2, 0.4, k % 4 ? 4 : 7.5, 0x3a2a1c, false, [x + Math.sin(a) * 22, Y + 9.7, z + Math.cos(a) * 22], [0, a, 0]); }
    for (const s of [-1, 1]) b.box(3, 0.9, 20, s < 0 ? 0xa32a20 : 0x2c3c55, false, [x + s * 2.7, Y + 10.6, z + s * 9.6], [0, 0.27, 0]);
  }
  // rolled maps behind the board
  for (const [x, z, a, l] of [[260, -86, 1.45, 170], [300, -108, 1.62, 140], [700, -92, 1.5, 200]]) b.cyl(9, 9, l, 16, 0xd9c69a, false, [x, Y + 9, z], [Math.PI / 2, a, 0]).cyl(9.5, 9.5, 7, 16, 0x8c2a20, false, [x, Y + 9, z], [Math.PI / 2, a, 0]).cyl(5.5, 5.5, l + 0.6, 12, 0x6a583a, false, [x, Y + 9, z], [Math.PI / 2, a, 0]);
  // coins
  for (let k = 0; k < 17; k++) b.cyl(8.5, 8.5, 1.7, 20, k % 3 ? 0xc79a38 : 0xb0862c, false, k < 11 ? [530 + (r() - 0.5) * 2.5, Y + 0.9 + k * 1.75, RH + 112 + (r() - 0.5) * 2.5] : [552 + (k - 11) * 18, Y + 0.9 + (k - 11) * 0.05, RH + 122 + r() * 22]);
  return b.build();
}

function plate(text: string) {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 80;
  const g = c.getContext('2d')!, f = g.createLinearGradient(0, 0, 1024, 80);
  f.addColorStop(0, '#9a762f'); f.addColorStop(0.35, '#d9b766'); f.addColorStop(0.6, '#b08a3c'); f.addColorStop(1, '#c9a450');
  g.fillStyle = f; g.fillRect(0, 0, 1024, 80);
  g.strokeStyle = '#4a3414'; g.lineWidth = 4; g.strokeRect(9, 9, 1006, 62);
  g.font = '600 46px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  (g as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = '16px';
  g.fillStyle = '#f2dc9c'; g.fillText(text, 521, 44); g.fillStyle = '#3a280e'; g.fillText(text, 520, 42);
  for (const x of [32, 992]) { g.beginPath(); g.arc(x, 40, 7, 0, 6.3); g.fillStyle = '#5a431c'; g.fill(); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!, f = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  f.addColorStop(0, 'rgba(255,255,255,0.9)'); f.addColorStop(0.12, 'rgba(255,255,255,0.42)'); f.addColorStop(0.45, 'rgba(255,255,255,0.1)'); f.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = f; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

/** Everything around and under the board. Returns the candle flames, which flicker. */
export function setTable(scene: THREE.Scene, paint: THREE.Material, h: (x: number, z: number) => number) {
  const add = (g: THREE.BufferGeometry, m: THREE.Material, cast = true) => { const o = new THREE.Mesh(g, m); o.castShadow = cast; o.receiveShadow = true; o.matrixAutoUpdate = false; scene.add(o); return o; };
  const oak = plankTexture([122, 78, 46], 6, 3), walnut = plankTexture([86, 48, 26], 2, 5);
  const top = new THREE.PlaneGeometry(6400, 6400).rotateX(-Math.PI / 2).translate(RW / 2, DOWN, RH / 2), uv = top.getAttribute('uv') as THREE.BufferAttribute;
  for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) * 9, uv.getY(k) * 9);
  add(top, lampLit(new THREE.MeshStandardMaterial({ map: oak, roughness: 0.62 })), false);

  // ---- the frame, with brass corners
  const rail = new THREE.MeshStandardMaterial({ map: walnut, roughness: 0.42 }), brass = new THREE.MeshStandardMaterial({ color: 0xb48c3e, roughness: 0.38, metalness: 0.35 });
  const beam = (w: number, d: number, x: number, z: number) => {
    const H = TOP - DOWN, g = new THREE.BoxGeometry(w, H, d).translate(x, DOWN + H / 2, z), P = g.getAttribute('position'), N = g.getAttribute('normal'), U = g.getAttribute('uv') as THREE.BufferAttribute;
    // grain along the beam
    for (let k = 0; k < P.count; k++) { const across = Math.abs(N.getY(k)) > 0.5 ? (w > d ? P.getZ(k) : P.getX(k)) : P.getY(k); U.setXY(k, (w > d ? P.getX(k) : P.getZ(k)) / 260, across / 62 + 0.1); }
    add(g, rail);
  };
  beam(RW + RAIL * 2, RAIL, RW / 2, -RAIL / 2); beam(RW + RAIL * 2, RAIL, RW / 2, RH + RAIL / 2); beam(RAIL, RH, -RAIL / 2, RH / 2); beam(RAIL, RH, RW + RAIL / 2, RH / 2);
  for (const x of [0, 1]) for (const z of [0, 1]) {
    const cx = x ? RW + RAIL / 2 : -RAIL / 2, cz = z ? RH + RAIL / 2 : -RAIL / 2, H = TOP - DOWN + 1.5, sx = x ? -1 : 1, sz = z ? -1 : 1;
    add(new THREE.BoxGeometry(RAIL + 2, H, RAIL + 2).translate(cx, DOWN + H / 2, cz), brass);
    add(new THREE.BoxGeometry(34, 1.4, RAIL + 1.6).translate(cx + sx * 28, TOP + 0.5, cz), brass); add(new THREE.BoxGeometry(RAIL + 1.6, 1.4, 34).translate(cx, TOP + 0.5, cz + sz * 28), brass);
    for (const [u, v] of [[0, 0], [sx * 36, 0], [0, sz * 36]]) add(new THREE.SphereGeometry(2.6, 12, 6, 0, 6.3, 0, 1.5).translate(cx + u, TOP + 1.2, cz + v), brass);
  }
  add(new THREE.BoxGeometry(230, 1.2, 19).translate(RW / 2, TOP + 0.5, RH + RAIL / 2), brass);
  add(new THREE.PlaneGeometry(226, 17.5).rotateX(-Math.PI / 2).translate(RW / 2, TOP + 1.3, RH + RAIL / 2), new THREE.MeshStandardMaterial({ map: plate('HARROWMERE'), roughness: 0.45 }), false);

  // ---- where hills run off the board you see what they are made of
  const pos: number[] = [], col: number[] = [], c = new THREE.Color(), BAND: [number, number][] = [[0, 0x4d5a26], [1.2, 0x3d2a1a], [4, 0x6a4a2c], [13, 0x85653f], [80, 0x9a8562]];
  const strip = (n: number, at: (k: number) => [number, number]) => {
    for (let k = 0; k < n; k++) {
      const [x0, z0] = at(k), [x1, z1] = at(k + 1), a = h(x0, z0), b = h(x1, z1);
      for (let i = 0; i + 1 < BAND.length; i++) {
        const y = (t: number, d: number) => Math.max(-1, t - d);
        const v = [[x0, y(a, BAND[i][0]), z0], [x1, y(b, BAND[i][0]), z1], [x1, y(b, BAND[i + 1][0]), z1], [x0, y(a, BAND[i + 1][0]), z0]];
        c.setHex(BAND[i][1]);
        const f = 0.88 + 0.12 * Math.sin(x0 * 0.7 + z0 * 0.9 + i * 2);
        for (const q of [0, 1, 2, 0, 2, 3]) { pos.push(v[q][0], v[q][1], v[q][2]); col.push(c.r * f, c.g * f, c.b * f); }
      }
    }
  };
  const E = 0.4;
  strip(200, (k) => [(k / 200) * RW, RH + E]); strip(200, (k) => [RW - (k / 200) * RW, -E]); strip(140, (k) => [RW + E, RH - (k / 140) * RH]); strip(140, (k) => [-E, (k / 140) * RH]);
  const s = new THREE.BufferGeometry();
  s.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); s.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); s.computeVertexNormals();
  add(s, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));

  // ---- things on the table
  const g = props();
  g.setAttribute('iColor', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count * 3).fill(1), 3));
  add(g, paint);
  const flame = new THREE.MeshBasicMaterial({ color: 0xffcf6a }), glow = new THREE.SpriteMaterial({ map: glowTexture(), color: 0xff9a3c, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.5 });
  return CANDLES.map(([x, z, l]) => {
    const f = new THREE.Mesh(new THREE.SphereGeometry(3.2, 10, 8).scale(1, 2.5, 1).translate(0, 7, 0), flame), q = new THREE.Sprite(glow);
    f.position.set(x, DOWN + 13 + l, z); q.position.set(x, DOWN + 21 + l, z); q.scale.setScalar(150);
    scene.add(f, q);
    return f;
  });
}
