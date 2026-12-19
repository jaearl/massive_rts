// Prototype 2 — "Fronts": you never select units. Draw front lines on the map and drag attack arrows;
// the army assigns itself to fronts, forms a battle line and pushes when told to. Voxel style by default.
import '../ui/style.css';
import { AIController } from '../core/ai';
import { formArmy } from '../core/tactics';
import { Game } from '../core/game';
import { Battalion } from '../core/sim';
import { LineBatch } from '../render/overlay';
import { Scene3D } from '../render/scene3d';
import { RTSCamera } from '../ui/camera';
import { HUD, compositionPanel, el } from '../ui/hud';
import { startLoop } from '../ui/loop';

const game = new Game({ popCap: 2500 });
const world = game.sim;
const ai = new AIController(world, 1);
const container = el('div', 'viewport', document.body);
const view = new Scene3D(game, container, 'voxel');
const me = world.teams[0], foe = world.teams[1];
const cam = new RTSCamera(view.camera, view.renderer.domElement, (me.baseX + me.rallyX) / 2, (me.baseZ + me.rallyZ) / 2, -Math.PI / 4, (x, z) => view.heightAt(x, z));
cam.dist = 230;
const lines = new LineBatch((x, z) => view.heightAt(x, z), 30000, 1.2);
view.overlay.add(lines.mesh);
(window as any).world = world;
(window as any).game = game;
(window as any).cam = cam;

interface Front {
  id: number;
  x0: number; z0: number; x1: number; z1: number;
  push: { x: number; z: number } | null;
  members: Set<number>;
  dirty: boolean;
  reorder: number;
}
const fronts: Front[] = [];
let nextFrontId = 1;

function frontGeom(f: Front) {
  const lx = f.x1 - f.x0, lz = f.z1 - f.z0, L = Math.hypot(lx, lz) || 1;
  const ux = lx / L, uz = lz / L;
  const mx = (f.x0 + f.x1) / 2, mz = (f.z0 + f.z1) / 2;
  // face away from our keep, toward the enemy
  let nx = uz, nz = -ux;
  if (nx * (foe.baseX - mx) + nz * (foe.baseZ - mz) < 0) { nx = -nx; nz = -nz; }
  if (f.push) {
    const px = f.push.x - mx, pz = f.push.z - mz, pl = Math.hypot(px, pz) || 1;
    if (nx * px + nz * pz < 0) { nx = -nx; nz = -nz; }
    void pl;
  }
  return { L, ux, uz, mx, mz, nx, nz };
}

function distToFront(f: Front, x: number, z: number) {
  const g = frontGeom(f);
  const t = Math.max(-g.L / 2, Math.min(g.L / 2, (x - g.mx) * g.ux + (z - g.mz) * g.uz));
  return Math.hypot(x - (g.mx + g.ux * t), z - (g.mz + g.uz * t));
}

function strengthOf(f: Front) {
  let s = 0;
  for (const id of f.members) { const b = world.bats[id]; if (b) s += b.count; }
  return s;
}

/** Keeps every battalion assigned to a front and lined up on it. */
const controller = {
  timer: 0,
  update(dt: number) {
    // pushing fronts advance while their troops aren't busy fighting
    for (const f of fronts) {
      if (!f.push) continue;
      const g = frontGeom(f);
      const members = [...f.members].map((id) => world.bats[id]).filter((b): b is Battalion => !!b);
      const fighting = members.filter((b) => b.engageBat >= 0 || b.engageBld >= 0).length;
      const lagging = members.some((b) => b.moving && Math.hypot(b.tx - b.ax, b.tz - b.az) > 12);
      if (fighting > members.length * 0.3 || lagging) continue;
      const dx = f.push.x - g.mx, dz = f.push.z - g.mz, d = Math.hypot(dx, dz);
      if (d < 6) { f.push = null; f.dirty = true; continue; }
      const s = Math.min(d, 2.2 * dt);
      f.x0 += (dx / d) * s; f.z0 += (dz / d) * s; f.x1 += (dx / d) * s; f.z1 += (dz / d) * s;
      f.reorder -= dt;
      if (f.reorder <= 0) { f.dirty = true; }
    }
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 1;
    this.assign();
  },
  assign() {
    const mine = world.teamBattalions(0).filter((b) => !b.forming);
    const alive = new Set(mine.map((b) => b.id));
    for (const f of fronts) for (const id of [...f.members]) if (!alive.has(id)) { f.members.delete(id); f.dirty = true; }
    if (!fronts.length) return;
    const assigned = new Set<number>();
    for (const f of fronts) for (const id of f.members) assigned.add(id);
    const totalLen = fronts.reduce((s, f) => s + frontGeom(f).L, 0);
    let totalUnits = 0;
    for (const b of mine) totalUnits += b.count;
    for (const b of mine) {
      if (assigned.has(b.id)) continue;
      // send reinforcements to the front most under-strength for its length
      let best: Front | null = null, bestRatio = Infinity;
      for (const f of fronts) {
        const want = (frontGeom(f).L / totalLen) * totalUnits;
        const ratio = strengthOf(f) / Math.max(1, want) + distToFront(f, b.cx, b.cz) / 2000;
        if (ratio < bestRatio) { bestRatio = ratio; best = f; }
      }
      if (best) { best.members.add(b.id); best.dirty = true; b.tag = best.id; }
    }
    for (const f of fronts) {
      if (!f.dirty) continue;
      f.dirty = false;
      f.reorder = 6;
      const g = frontGeom(f);
      const members = [...f.members].map((id) => world.bats[id]).filter((b): b is Battalion => !!b);
      formArmy(world, members, g.mx, g.mz, g.nx, g.nz, Math.max(30, g.L), !!f.push);
    }
  },
};

function removeFront(f: Front) {
  fronts.splice(fronts.indexOf(f), 1);
  for (const id of f.members) { const b = world.bats[id]; if (b) { b.tag = -1; } }
  controller.timer = 0;
}

const hud = new HUD(game, {
  title: 'Prototype 2 · Fronts',
  help: [
    '<b>Left-drag</b> on the ground: draw a front line',
    '<b>Left-drag from a front\'s centre</b>: attack arrow (front pushes)',
    '<b>Right-click</b> a front: remove it · <b>X</b> halt all pushes',
    'Troops spread over fronts by length; reinforcements go to the weakest front',
    '<b>WASD</b> pan · <b>Q/E</b> rotate · wheel zoom · <b>V</b> voxel/low-poly · <b>B</b> shadows · <b>P</b> pause · <b>+/-</b> speed',
  ],
  onMinimap: (x, z) => cam.lookAt(x, z),
  viewCenter: () => { const f = cam.forward(); return { x: cam.x, z: cam.z, dist: cam.dist, fx: f.x, fz: f.z }; },
});
const updateComposition = compositionPanel(hud.left, world, 0);
const status = el('div', 'cards', hud.bottom);
status.style.minHeight = '0';

// ---------------------------------------------------------------- input
const canvas = view.renderer.domElement;
let drag: { mode: 'front' | 'arrow'; front?: Front; x: number; z: number; cx: number; cz: number } | null = null;
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('mousedown', (e) => {
  const g = view.pick(e.clientX, e.clientY);
  if (!g) return;
  if (e.button === 0) {
    const handle = fronts.find((f) => { const fg = frontGeom(f); return Math.hypot(fg.mx - g.x, fg.mz - g.z) < 10; });
    drag = handle ? { mode: 'arrow', front: handle, x: g.x, z: g.z, cx: g.x, cz: g.z } : { mode: 'front', x: g.x, z: g.z, cx: g.x, cz: g.z };
  }
  if (e.button === 2) {
    let best: Front | null = null, bd = 12;
    for (const f of fronts) { const d = distToFront(f, g.x, g.z); if (d < bd) { bd = d; best = f; } }
    if (best) removeFront(best);
  }
});
window.addEventListener('mousemove', (e) => {
  if (!drag) return;
  const g = view.pick(e.clientX, e.clientY);
  if (g) { drag.cx = g.x; drag.cz = g.z; }
});
window.addEventListener('mouseup', (e) => {
  if (e.button !== 0 || !drag) return;
  const d = Math.hypot(drag.cx - drag.x, drag.cz - drag.z);
  if (drag.mode === 'front' && d > 12) {
    fronts.push({ id: nextFrontId++, x0: drag.x, z0: drag.z, x1: drag.cx, z1: drag.cz, push: null, members: new Set(), dirty: true, reorder: 0 });
    // rebalance: everyone re-flows across fronts
    for (const f of fronts) { for (const id of f.members) { const b = world.bats[id]; if (b) b.tag = -1; } f.members.clear(); }
    controller.timer = 0;
  } else if (drag.mode === 'arrow' && drag.front && d > 10) {
    drag.front.push = { x: drag.cx, z: drag.cz };
    drag.front.dirty = true;
    controller.timer = 0;
  }
  drag = null;
});
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (k === 'v') view.setStyle(view.style === 'lowpoly' ? 'voxel' : 'lowpoly');
  if (k === 'b') view.setShadows(!view.shadows);
  if (k === 'x') for (const f of fronts) { f.push = null; f.dirty = true; controller.timer = 0; }
});

// ---------------------------------------------------------------- drawing
const labelLayer = el('div', 'labels', document.body);
const labels = new Map<number, HTMLElement>();
function draw() {
  lines.begin();
  for (const f of fronts) {
    const g = frontGeom(f);
    const col = f.push ? 0xff9a5c : 0x8fd0ff;
    lines.seg(f.x0, f.z0, f.x1, f.z1, col);
    lines.seg(f.x0 - g.nx * 1.5, f.z0 - g.nz * 1.5, f.x1 - g.nx * 1.5, f.z1 - g.nz * 1.5, col);
    // hatch marks toward the enemy, like a war-room map
    const ticks = Math.max(2, Math.floor(g.L / 8));
    for (let k = 0; k <= ticks; k++) {
      const t = -g.L / 2 + (k / ticks) * g.L;
      const x = g.mx + g.ux * t, z = g.mz + g.uz * t;
      lines.seg(x, z, x + g.nx * 3, z + g.nz * 3, col);
    }
    lines.circle(g.mx, g.mz, 4, col, 12);
    if (f.push) lines.arrow(g.mx, g.mz, f.push.x, f.push.z, 0xff9a5c, 8);
  }
  if (drag) {
    if (drag.mode === 'front') lines.seg(drag.x, drag.z, drag.cx, drag.cz, 0xffffff);
    else lines.arrow(drag.x, drag.z, drag.cx, drag.cz, 0xffd08a, 8);
  }
  lines.end();

  const seen = new Set<number>();
  for (const f of fronts) {
    seen.add(f.id);
    let l = labels.get(f.id);
    if (!l) { l = el('div', 'blabel', labelLayer); labels.set(f.id, l); }
    const g = frontGeom(f);
    const p = view.project(g.mx, view.heightAt(g.mx, g.mz) + 6, g.mz);
    if (!p) { l.style.display = 'none'; continue; }
    l.style.display = '';
    l.style.transform = `translate(${p.x}px, ${p.y}px)`;
    l.textContent = `Front ${f.id} · ${strengthOf(f)} men · ${f.members.size} bn${f.push ? ' · pushing' : ''}`;
  }
  for (const [id, l] of labels) if (!seen.has(id)) { l.remove(); labels.delete(id); }

  const unassigned = world.teamBattalions(0).filter((b) => !b.forming && !fronts.some((f) => f.members.has(b.id)));
  const forming = world.teamBattalions(0).filter((b) => b.forming);
  status.innerHTML = fronts.length
    ? `<span class="muted">${fronts.length} front(s) · ${unassigned.length} battalions in reserve · ${forming.length} forming at the rally point</span>`
    : `<span class="muted">No fronts yet: <b>left-drag</b> on the map to draw one. ${world.teamBattalions(0).length} battalions waiting at the rally point.</span>`;
}

startLoop(game, [ai, controller], (dt, alpha) => {
  cam.update(dt);
  draw();
  view.render(alpha, dt, cam.x, cam.z);
  updateComposition();
  hud.update(dt);
});
