// A close look at how men die, frame by frame. In the console of the dev server's index.html (nothing else uses this):
//   const L = await import('/tools/deathlab.js'); await L.start();
//   L.set(1, [[0, 180, 0], [3, 90, 0.8]], { ft: 1 });       // unit type; one man per [kind, degrees from his front, strength]
//   L.strip([0, 0.3, 0.6, 1, 2.99]);                        // the same men at several ages, on one sheet over the page
// Kinds are the Fall enum in src/looks/realistic/menDying.ts. start() stops the game's own frame loop.
const DEAD = 22; // floats per man in RealisticScene.corpseData
const { game, view, cam, world } = window;
const s = game.view, v = view;
export let spot = [0, 0];
export let grass = false;
const sheet = document.createElement('canvas');
sheet.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:99;object-fit:contain;background:#000';

export async function start() {
  window.requestAnimationFrame = () => 0;
  await new Promise((r) => setTimeout(r, 100));
  v.rainTarget = 0;
  if (v.grass) { const g = v.grass, up = g.update.bind(g); g.update = (c, t, on) => up(c, t, on && grass); }
  // the flattest open spot
  const t = world.terrain;
  let best = Infinity;
  for (let x = -300; x < 300; x += 10) for (let z = -300; z < 300; z += 10) {
    let f = 0, lo = 1e9, hi = -1e9;
    for (let a = -30; a <= 30; a += 10) for (let b = -30; b <= 30; b += 10) { f += t.forestAt(x + a, z + b); const h = t.height(x + a, z + b); lo = Math.min(lo, h); hi = Math.max(hi, h); }
    const score = f * 3 + hi - lo + (lo < t.waterLevel + 1 ? 50 : 0);
    if (score < best) { best = score; spot = [x, z]; }
  }
  for (let i = 0; i < 5; i++) v.render(1, 0.01, cam);
  document.body.appendChild(sheet);
}
export const at = (x, z, g = false) => { spot = [x, z]; grass = g; };

const place = (k, n, gap) => spot[0] + (k - (n - 1) / 2) * gap;
export function set(type, men, o = {}) {
  v.corpseData.fill(-1); v.corpseHead = 0; v.falling = 0; s.deaths.length = 0; s.time = 100; s.alive.fill(0);
  const face = o.face ?? 0.6;
  men.forEach((q, i) => {
    s.deaths.push({ x: place(i, men.length, o.gap ?? 2.6), z: spot[1], team: i % 2, type, i, bat: -1, face, vx: (o.v ?? 0) * Math.sin(face), vz: (o.v ?? 0) * Math.cos(face), cause: 0, hx: 1, hz: 0 });
    v.mvB[i] = o.mv ?? 0; v.ftB[i] = o.ft ?? 0; v.shB[i] = o.sh ?? 0;
  });
  v.takeDeaths();
  men.forEach((q, i) => { const c = i * DEAD; v.corpseData[c + 10] = q[0]; v.corpseData[c + 11] = q[1] * Math.PI / 180; v.corpseData[c + 12] = q[2]; });
}
/** The same men alive, to compare with the first moment of dying. */
export function alive(type, men, o = {}) {
  set(type, men, o); v.corpseData.fill(-1); s.hi = men.length;
  men.forEach((q, i) => { s.alive[i] = 1; s.type[i] = type; s.team[i] = i % 2; s.bat[i] = 1000; s.face[i] = o.face ?? 0.6; s.x[i] = s.px[i] = place(i, men.length, o.gap ?? 2.6); s.z[i] = s.pz[i] = spot[1]; });
}
export function shot(age, o = {}) {
  s.time = 100 + age; s.step = 0.05;
  const c = v.camera, d = o.d ?? 11, a = o.a ?? -0.3, [x, z] = spot, y = v.heightAt(x, z);
  c.position.set(x + Math.sin(a) * d, y + (o.h ?? 3), z + Math.cos(a) * d); c.lookAt(x, y + 0.7, z);
  c.fov = o.fov ?? 45; c.updateProjectionMatrix(); c.updateMatrixWorld(true);
  v.render(1, 0, { x, z, dist: 60, yaw: a });
  return v.renderer.domElement;
}
export function strip(ages, o = {}) {
  const cols = o.cols ?? 2, rows = Math.ceil(ages.length / cols), W = sheet.width = 1600, H = sheet.height = o.H ?? 1400, g = sheet.getContext('2d'), w = W / cols, h = H / rows;
  ages.forEach((age, k) => {
    const src = shot(age, o), sh = Math.min(src.height, src.width * h / w);
    g.drawImage(src, 0, (src.height - sh) / 2, src.width, sh, (k % cols) * w, Math.floor(k / cols) * h, w, h);
    g.fillStyle = '#ff0'; g.font = '16px sans-serif'; g.fillText('t=' + age, (k % cols) * w + 6, Math.floor(k / cols) * h + 18);
  });
  return sheet;
}
/** Pixels of one frame, for measuring differences. */
export function pixels(age, o) {
  const src = shot(age, o), c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
  const g = c.getContext('2d'); g.drawImage(src, 0, 0);
  return g.getImageData(0, 0, c.width, c.height).data;
}
/** Share (per mille) of pixels that differ visibly between two frames, and the largest difference. */
export function diff(a, b) {
  let n = 0, max = 0;
  for (let i = 0; i < a.length; i += 4) { const d = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); if (d > 45) n++; if (d > max) max = d; }
  return [+(n / a.length * 4000).toFixed(2), max];
}
