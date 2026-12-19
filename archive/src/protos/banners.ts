// Prototype 3 — "Doctrine & Banners": a flat top-down view built for huge armies (7,500 per side).
// No sliders: pick up to 3 doctrine cards that shape the base, the army mix and unit stats.
// No selection: plant Rally and Assault banners; the army distributes itself by banner weight.
import '../ui/style.css';
import { AIController } from '../core/ai';
import { TEAM_COLORS, UNIT_NAMES, UNIT_TYPE_COUNT } from '../core/config';
import { centroid, formArmy } from '../core/tactics';
import { Game } from '../core/game';
import { Battalion, Mods, defaultMods } from '../core/sim';
import { LineBatch } from '../render/overlay';
import { Scene2D } from '../render/scene2d';
import { HUD, el } from '../ui/hud';
import { startLoop } from '../ui/loop';

const game = new Game({ popCap: 7500 });
const world = game.sim;
const ai = new AIController(world, 1, 1.2);
const me = world.teams[0], foe = world.teams[1];
const container = el('div', 'viewport', document.body);
const view = new Scene2D(game, container, (me.baseX + me.rallyX) / 2, (me.baseZ + me.rallyZ) / 2);
view.zoom = 0.35;
const lines = new LineBatch(() => 0, 20000, 0);
view.overlay.add(lines.mesh);
(window as any).world = world;
(window as any).game = game;
(window as any).view = view;

// ------------------------------------------------------------------ doctrines
interface Doctrine { name: string; desc: string; mix?: number[]; eco?: number; apply?: (m: Mods) => void; }
const DOCTRINES: Doctrine[] = [
  { name: 'Pike Squares', desc: 'More pikemen. Pikes +25% HP.', mix: [1.6, 0, 0, 0, 0], apply: (m) => { m.hp[0] *= 1.25; } },
  { name: 'Shield Wall', desc: 'More swordsmen. Swords +20% HP.', mix: [0, 1.6, 0, 0, 0], apply: (m) => { m.hp[1] *= 1.2; } },
  { name: 'Longbow Guild', desc: 'More archers. Archer range +20%.', mix: [0, 0, 1.6, 0, 0], apply: (m) => { m.range[2] *= 1.2; } },
  { name: 'Knightly Orders', desc: 'More cavalry. Cavalry +20% damage.', mix: [0, 0, 0, 1.3, 0], apply: (m) => { m.dmg[3] *= 1.2; } },
  { name: 'Siege Engineers', desc: 'Catapults. Siege +25% damage.', mix: [0, 0, 0, 0, 0.45], apply: (m) => { m.dmg[4] *= 1.25; } },
  { name: 'Bountiful Fields', desc: 'Economy focus. Income +20%.', eco: 0.3, apply: (m) => { m.income *= 1.2; } },
  { name: 'Peasant Levy', desc: 'Units 30% cheaper but 15% frailer.', eco: -0.15, apply: (m) => { m.cost *= 0.7; for (let k = 0; k < 5; k++) m.hp[k] *= 0.85; } },
  { name: 'Fortify', desc: '+4 towers. Buildings +50% HP.', apply: (m) => { m.towers += 4; m.buildingHp *= 1.5; } },
  { name: 'Forced March', desc: 'All units move 15% faster.', apply: (m) => { m.speed *= 1.15; } },
];
const active = new Set<number>([1, 2, 5]);
let doctrineCooldown = 0;
function applyDoctrines() {
  const mix = [0.5, 0.7, 0.5, 0.2, 0.04];
  let eco = 0.45;
  const mods = defaultMods();
  // massive-scale mode: every training cycle yields a squad, and the economy is scaled up to pay for it
  mods.batch = 3;
  mods.income = 2.5;
  for (const k of active) {
    const d = DOCTRINES[k];
    if (d.mix) for (let t = 0; t < UNIT_TYPE_COUNT; t++) mix[t] += d.mix[t];
    if (d.eco) eco += d.eco;
    d.apply?.(mods);
  }
  me.mix = mix;
  me.eco = Math.max(0.05, Math.min(0.95, eco));
  me.mods = mods;
}
applyDoctrines();
foe.mods.batch = 3;
foe.mods.income = 2.5;

// ------------------------------------------------------------------ banners
interface Banner { id: number; x: number; z: number; kind: 'rally' | 'assault'; weight: number; members: Set<number>; dirty: boolean; }
const banners: Banner[] = [];
let nextBannerId = 1;
let tool: 'rally' | 'assault' = 'rally';

const controller = {
  timer: 0,
  update(dt: number) {
    doctrineCooldown = Math.max(0, doctrineCooldown - dt);
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 2;
    const mine = world.teamBattalions(0).filter((b) => !b.forming);
    const ids = new Set(mine.map((b) => b.id));
    for (const bn of banners) for (const id of [...bn.members]) if (!ids.has(id)) bn.members.delete(id);
    if (!banners.length) return;
    let total = 0;
    for (const b of mine) total += b.count;
    const wsum = banners.reduce((s, b) => s + b.weight, 0);
    const size = (bn: Banner) => { let s = 0; for (const id of bn.members) s += world.bats[id]?.count ?? 0; return s; };
    // shed battalions from over-weight banners, then hand out free ones to the neediest banner
    const free: Battalion[] = mine.filter((b) => !banners.some((bn) => bn.members.has(b.id)));
    for (const bn of banners) {
      const want = (bn.weight / wsum) * total;
      while (bn.members.size > 1 && size(bn) - want > want * 0.35 + 60) {
        const id = [...bn.members].pop()!;
        bn.members.delete(id);
        bn.dirty = true;
        free.push(world.bats[id]!);
      }
    }
    for (const b of free) {
      let best: Banner | null = null, bestR = Infinity;
      for (const bn of banners) {
        const r = size(bn) / ((bn.weight / wsum) * total + 1) + Math.hypot(bn.x - b.cx, bn.z - b.cz) / 3000;
        if (r < bestR) { bestR = r; best = bn; }
      }
      if (best) { best.members.add(b.id); best.dirty = true; }
    }
    for (const bn of banners) {
      const group = [...bn.members].map((id) => world.bats[id]).filter((b): b is Battalion => !!b);
      if (!group.length) continue;
      const idle = group.every((b) => b.mode === 'idle');
      if (!bn.dirty && !(bn.kind === 'assault' && idle && this.farFrom(group, bn))) continue;
      bn.dirty = false;
      const c = centroid(group);
      let fx: number, fz: number;
      if (bn.kind === 'assault') { fx = bn.x - c.x; fz = bn.z - c.z; }
      else { fx = foe.baseX - bn.x; fz = foe.baseZ - bn.z; }
      if (Math.hypot(fx, fz) < 1) { fx = me.fdx; fz = me.fdz; }
      formArmy(world, group, bn.x, bn.z, fx, fz, 220, bn.kind === 'assault');
    }
  },
  farFrom(group: Battalion[], bn: Banner) {
    const c = centroid(group);
    return Math.hypot(c.x - bn.x, c.z - bn.z) > 40;
  },
};

// ------------------------------------------------------------------ HUD
const hud = new HUD(game, {
  title: 'Prototype 3 · Doctrine & Banners',
  help: [
    'Pick up to <b>3 doctrines</b> (30s cooldown to change)',
    '<b>Left-click</b> plant a banner (<b>R</b> rally / <b>T</b> assault)',
    '<b>Right-click</b> a banner to remove it',
    'Army splits between banners by weight',
    '<b>WASD</b>/middle-drag pan · wheel zoom · <b>P</b> pause · <b>+/-</b> speed',
  ],
  onMinimap: (x, z) => { view.x = x; view.z = z; },
  viewCenter: () => ({ x: view.x, z: view.z, dist: view.zoom * 300, fx: 0, fz: -1 }),
});
el('div', 'panel-title', hud.left, 'Doctrines');
const cdEl = el('div', 'muted small', hud.left);
const grid = el('div', 'doctrines', hud.left);
const cardEls = DOCTRINES.map((d, k) => {
  const c = el('div', 'doctrine', grid, `<b>${d.name}</b>${d.desc}`);
  c.onclick = () => {
    if (doctrineCooldown > 0) return;
    if (active.has(k)) active.delete(k);
    else { if (active.size >= 3) return; active.add(k); }
    doctrineCooldown = 30;
    applyDoctrines();
  };
  return c;
});
el('div', 'panel-title', hud.left, 'Army');
const armyEl = el('div', 'small', hud.left);
el('div', 'panel-title', hud.left, 'Banners');
const toolRow = el('div', 'toolbar', hud.left);
const rallyBtn = el('button', '', toolRow, '⚑ Rally <kbd>R</kbd>') as HTMLButtonElement;
const assaultBtn = el('button', '', toolRow, '⚔ Assault <kbd>T</kbd>') as HTMLButtonElement;
rallyBtn.onclick = () => (tool = 'rally');
assaultBtn.onclick = () => (tool = 'assault');
const bannerList = el('div', '', hud.left);
let bannerKey = '';
function refreshPanel() {
  cdEl.textContent = doctrineCooldown > 0 ? `Re-organizing… ${Math.ceil(doctrineCooldown)}s` : `${active.size}/3 active · click to toggle`;
  cardEls.forEach((c, k) => {
    c.classList.toggle('active', active.has(k));
    c.classList.toggle('locked', doctrineCooldown > 0 || (!active.has(k) && active.size >= 3));
  });
  const sh = me.shares();
  armyEl.innerHTML = UNIT_NAMES.map((n, t) => `${n}: <b>${me.typeCount[t]}</b> <span class="muted">(${Math.round(sh[t] * 100)}%)</span>`).join('<br>');
  rallyBtn.classList.toggle('active', tool === 'rally');
  assaultBtn.classList.toggle('active', tool === 'assault');
  const key = banners.map((b) => `${b.id}:${b.weight}:${b.members.size}`).join(',');
  if (key === bannerKey) return;
  bannerKey = key;
  bannerList.innerHTML = banners.length ? '' : '<div class="muted small">No banners: new troops wait at the rally point.</div>';
  for (const bn of banners) {
    const row = el('div', 'banner-row', bannerList);
    el('span', 'name', row, `${bn.kind === 'rally' ? '⚑ Rally' : '⚔ Assault'} ${bn.id} <span class="muted">· ${bn.members.size} bn</span>`);
    const minus = el('button', '', row, '−') as HTMLButtonElement;
    el('span', '', row, '★'.repeat(bn.weight));
    const plus = el('button', '', row, '+') as HTMLButtonElement;
    const del = el('button', '', row, '✕') as HTMLButtonElement;
    minus.onclick = () => { bn.weight = Math.max(1, bn.weight - 1); controller.timer = 0; };
    plus.onclick = () => { bn.weight = Math.min(5, bn.weight + 1); controller.timer = 0; };
    del.onclick = () => removeBanner(bn);
  }
}
function removeBanner(bn: Banner) {
  banners.splice(banners.indexOf(bn), 1);
  controller.timer = 0;
  if (!banners.length) for (const id of bn.members) { const b = world.bats[id]; if (b) world.sendToStaging(b); }
}

// ------------------------------------------------------------------ input
const canvas = view.renderer.domElement;
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('mousedown', (e) => {
  const g = view.pick(e.clientX, e.clientY);
  if (e.button === 0) {
    banners.push({ id: nextBannerId++, x: g.x, z: g.z, kind: tool, weight: 1, members: new Set(), dirty: true });
    controller.timer = 0;
  }
  if (e.button === 2) {
    let best: Banner | null = null, bd = 12 * Math.max(1, view.zoom * 3);
    for (const bn of banners) { const d = Math.hypot(bn.x - g.x, bn.z - g.z); if (d < bd) { bd = d; best = bn; } }
    if (best) removeBanner(best);
  }
});
const keys = new Set<string>();
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  keys.add(k);
  if (k === 'r') tool = 'rally';
  if (k === 't') tool = 'assault';
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
window.addEventListener('blur', () => keys.clear());

// ------------------------------------------------------------------ draw
function draw(dt: number) {
  const sp = 600 * view.zoom * dt * (keys.has('shift') ? 2 : 1);
  if (keys.has('w') || keys.has('arrowup')) view.pan(0, -sp);
  if (keys.has('s') || keys.has('arrowdown')) view.pan(0, sp);
  if (keys.has('a') || keys.has('arrowleft')) view.pan(-sp, 0);
  if (keys.has('d') || keys.has('arrowright')) view.pan(sp, 0);
  lines.begin();
  const s = Math.max(1, view.zoom * 3);
  for (const bn of banners) {
    const col = bn.kind === 'rally' ? 0x8fd0ff : 0xff9a5c;
    lines.circle(bn.x, bn.z, 5 * s, col, 20);
    lines.seg(bn.x, bn.z, bn.x, bn.z - 10 * s, col);
    lines.seg(bn.x, bn.z - 10 * s, bn.x + 6 * s, bn.z - 8 * s, col);
    lines.seg(bn.x + 6 * s, bn.z - 8 * s, bn.x, bn.z - 6 * s, col);
    for (const id of bn.members) {
      const b = world.bats[id];
      if (b && Math.hypot(b.cx - bn.x, b.cz - bn.z) > 20) lines.seg(b.cx, b.cz, b.cx + (bn.x - b.cx) * 0.08, b.cz + (bn.z - b.cz) * 0.08, col);
    }
  }
  lines.circle(me.rallyX, me.rallyZ, 6, TEAM_COLORS[0]);
  lines.end();
}

startLoop(game, [ai, controller], (dt, alpha) => {
  draw(dt);
  view.render(alpha, dt);
  refreshPanel();
  hud.update(dt);
});
