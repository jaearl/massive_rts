// Massive RTS — "Battalions": composition sliders build the base; you command numbered battalions
// directly and drag lines on the ground to put them into formation.
import './ui/style.css';
import { BUILDING_STATS, FOUND_COST, RANK_NAMES, TEAM_COLORS, UNIT_ICONS, UNIT_NAMES, UNIT_SHORT, UPGRADES } from './core/config';
import { AIController, AI_LEVELS, levelParams } from './core/ai';
import { Game } from './core/game';
import { Battalion, Stance, planLine } from './core/sim';
import { centroid, formArmy, formArmyAlong, isMixed, planArmyAlong } from './core/tactics';
import { LineBatch } from './render/overlay';
import { Scene3D } from './render/scene3d';
import { RTSCamera } from './ui/camera';
import { HUD, compositionPanel, el, upgradePanel } from './ui/hud';
import { startLoop } from './ui/loop';
import { bannerTop } from './render/effects';
import type { Look } from './looks/types';
import { installBench } from './ui/bench';

const game = new Game({ popCap: 20000 });
const world = game.sim;
// opponent skill: ?ai=easy|normal|hard|brutal (picked in the help panel)
const aiLevel = AI_LEVELS[new URLSearchParams(location.search).get('ai') ?? ''] ? new URLSearchParams(location.search).get('ai')! : 'normal';
const ai = new AIController(world, 1, 1, levelParams(aiLevel));
const container = el('div', 'viewport', document.body);
// alternative renderers ("looks") live in src/looks/<name>/index.ts; pick one with ?look=<name>.
// Realistic is the default; ?look=standard is the plain low-poly renderer
const LOOKS = Object.fromEntries(Object.entries(import.meta.glob<{ default: Look }>('./looks/*/index.ts', { eager: true }))
  .map(([path, mod]) => [path.split('/')[2], mod.default]));
const lookName = new URLSearchParams(location.search).get('look') ?? 'realistic';
const view: Scene3D = LOOKS[lookName] ? LOOKS[lookName].make(game, container) : new Scene3D(game, container, 'lowpoly');
const me = world.teams[0];
const cam = new RTSCamera(view.camera, view.renderer.domElement, (me.baseX + me.rallyX) / 2, (me.baseZ + me.rallyZ) / 2, -Math.PI / 4, (x, z) => view.heightAt(x, z));
cam.dist = 190;
(window as any).world = world;
(window as any).game = game;
(window as any).cam = cam;
(window as any).view = view;
(window as any).ai = ai;
installBench(game, ai, view, cam);
const lines = new LineBatch((x, z) => view.heightAt(x, z));
view.overlay.add(lines.mesh);

const hud = new HUD(game, {
  title: 'Massive RTS · Battalions',
  help: [
    '<b>Left-drag</b> box-select · <b>click</b> a battalion',
    '<b>Right-click</b> move · <b>right-drag</b> draw a formation line',
    'Mixed selections form a battle line (melee front, archers behind, cavalry on flanks) · hold <b>Alt</b> for one plain line',
    'Hold <b>Ctrl</b> while ordering = attack-move · <b>F</b> re-form selection where it stands',
    '<b>T</b> found a base: move troops onto a dashed site ring, then press T (' + FOUND_COST + ' gold)',
    '<b>R</b> rally point at the cursor (new battalions march there) · <b>Shift+R</b> clear it · <b>Ctrl+click</b> a card = all of that type',
    'Builders put up and repair buildings; keep enemies away from them · <b>U</b> show/hide upgrades (click one you cannot afford yet to save up) · battalions rank up ★ from kills',
    '<b>Space</b> select all · <b>Ctrl+1-9</b> group · <b>1-9</b> recall',
    '<b>G/H/K</b> stance: aggressive / hold / skirmish',
    '<b>WASD</b> pan · <b>Q/E</b> rotate · wheel zoom · <b>V</b> voxel/low-poly · <b>B</b> shadows · <b>P</b> pause · <b>+/-</b> speed',
  ],
  onMinimap: (x, z) => cam.lookAt(x, z),
  viewCenter: () => ({ x: cam.x, z: cam.z, dist: cam.dist, ...(() => { const f = cam.forward(); return { fx: f.x, fz: f.z }; })() }),
});
{
  // difficulty picker: changing it starts a new match against that opponent
  const row = el('div', 'ai-pick', hud.left);
  row.append('Opponent: ');
  const sel = el('select', '', row) as HTMLSelectElement;
  for (const [k, L] of Object.entries(AI_LEVELS)) {
    const o = new Option(L.name, k, false, k === aiLevel);
    o.title = L.about;
    sel.add(o);
  }
  el('span', 'muted', row, ' (restarts the match)');
  sel.title = AI_LEVELS[aiLevel].about;
  sel.onchange = () => { const q = new URLSearchParams(location.search); q.set('ai', sel.value); location.search = q.toString(); };
  sel.onkeydown = (e) => e.stopPropagation();
  if (Object.keys(LOOKS).length) {
    const lr = el('div', 'ai-pick', hud.left);
    lr.append('Look: ');
    const ls = el('select', '', lr) as HTMLSelectElement;
    ls.add(new Option('Standard', 'standard', false, !LOOKS[lookName]));
    for (const [k, L] of Object.entries(LOOKS)) { const o = new Option(L.name, k, false, k === lookName); o.title = L.about; ls.add(o); }
    ls.onchange = () => { const q = new URLSearchParams(location.search); q.set('look', ls.value); location.search = q.toString(); };
    ls.onkeydown = (e) => e.stopPropagation();
  }
}
const updateComposition = compositionPanel(hud.left, world, 0);
const updateUpgrades = upgradePanel(hud.left, world, 0);
const toasts = el('div', 'toasts', document.body);
function toast(html: string) {
  const t = el('div', 'toast', toasts, html);
  setTimeout(() => t.remove(), 4000);
  while (toasts.children.length > 4) toasts.firstChild!.remove();
}

// ---------------------------------------------------------------- selection
const selected = () => world.batList.filter((b) => b.selected && b.team === 0 && b.count);
const groups: number[][] = Array.from({ length: 10 }, () => []);
function select(bs: Battalion[], add = false) {
  if (!add) for (const b of world.batList) b.selected = false;
  for (const b of bs) b.selected = true;
}
function setStance(s: Stance) { for (const b of selected()) b.stance = s; }

// ---------------------------------------------------------------- bottom bar: battalion cards
const toolbar = el('div', 'toolbar', hud.bottom);
const stanceBtns: Record<string, HTMLButtonElement> = {};
for (const [s, label, key] of [['aggressive', 'Aggressive', 'G'], ['hold', 'Hold line', 'H'], ['skirmish', 'Skirmish', 'K']] as [Stance, string, string][]) {
  const b = el('button', '', toolbar, `${label} <kbd>${key}</kbd>`) as HTMLButtonElement;
  b.onclick = () => setStance(s);
  stanceBtns[s] = b;
}
const wider = el('button', '', toolbar, 'Wider ↔') as HTMLButtonElement;
wider.onclick = () => { for (const b of selected()) { world.setWidth(b, Math.min(b.count, Math.round(b.width * 1.3) + 1)); } };
const deeper = el('button', '', toolbar, 'Deeper ↕') as HTMLButtonElement;
deeper.onclick = () => { for (const b of selected()) { world.setWidth(b, Math.max(3, Math.round(b.width / 1.3))); } };
const allBtn = el('button', '', toolbar, 'Select all <kbd>Space</kbd>') as HTMLButtonElement;
const foundBtn = el('button', '', toolbar, `Found base <kbd>T</kbd>`) as HTMLButtonElement;
const rallyBtn = el('button', '', toolbar, 'Rally point <kbd>R</kbd>') as HTMLButtonElement;
rallyBtn.title = 'Click, then click the ground: new battalions march there. Shift+R or right-click the button clears it.';
let placingRally = false;
rallyBtn.onclick = () => { placingRally = !placingRally; rallyBtn.classList.toggle('armed', placingRally); };
rallyBtn.oncontextmenu = (e) => { e.preventDefault(); world.setRally(0, null); };
foundBtn.onclick = () => foundBase();
allBtn.onclick = () => select(world.teamBattalions(0).filter((b) => !b.forming));
const cards = el('div', 'cards', hud.bottom);
let cardKey = '';
const cardEls = new Map<number, { root: HTMLElement; count: HTMLElement; fill: HTMLElement; rank: HTMLElement; state: string }>();
const stars = (n: number) => '★'.repeat(n);
let lastClick = { id: -1, t: 0 };
function refreshCards() {
  const mine = world.teamBattalions(0).sort((a, b) => a.type - b.type || a.num - b.num);
  const key = mine.map((b) => b.id).join(',');
  if (key !== cardKey) {
    cardKey = key;
    cards.innerHTML = '';
    cardEls.clear();
    for (const b of mine) {
      const root = el('div', 'card', cards);
      el('div', 'card-icon', root, UNIT_ICONS[b.type]);
      el('div', 'card-num', root, `#${b.num}`);
      const count = el('div', 'card-count', root);
      const bar = el('div', 'card-bar', root);
      const fill = el('div', 'card-fill', bar);
      const rank = el('div', 'card-rank', root);
      root.title = UNIT_SHORT[b.type];
      root.onmousedown = (e) => {
        e.stopPropagation();
        const now = performance.now();
        if (lastClick.id === b.id && now - lastClick.t < 350) cam.lookAt(b.cx, b.cz);
        lastClick = { id: b.id, t: now };
        if (e.ctrlKey) select(world.teamBattalions(0).filter((o) => o.type === b.type && !o.forming), e.shiftKey);
        else if (e.shiftKey) b.selected = !b.selected; else select([b]);
      };
      cardEls.set(b.id, { root, count, fill, rank, state: '' });
    }
  }
  for (const b of mine) {
    const c = cardEls.get(b.id);
    if (!c) continue;
    // only touch the DOM when something changed (hundreds of cards in big games)
    const state = `${b.selected ? 1 : 0}${b.forming ? 1 : 0}${b.engageBat >= 0 || b.engageBld >= 0 ? 1 : 0}|${b.count}|${b.rank}`;
    if (c.state === state) continue;
    c.state = state;
    c.root.classList.toggle('selected', b.selected);
    c.root.classList.toggle('forming', b.forming);
    c.root.classList.toggle('fighting', b.engageBat >= 0 || b.engageBld >= 0);
    c.count.textContent = String(b.count);
    c.rank.textContent = stars(b.rank);
    c.root.title = `${UNIT_NAMES[b.type]} #${b.num} · ${RANK_NAMES[b.rank]} · ${b.kills} kills`;
    c.fill.style.width = `${Math.min(100, (b.count / world.batSize(b.type)) * 100)}%`;
  }
  const sel = selected();
  for (const s of Object.keys(stanceBtns)) stanceBtns[s].classList.toggle('active', sel.length > 0 && sel.every((b) => b.stance === s));
}

// ---------------------------------------------------------------- floating battalion labels
const labelLayer = el('div', 'labels', document.body);
const labels = new Map<number, HTMLElement>();
function updateLabels() {
  const seen = new Set<number>();
  for (const b of world.batList) {
    if (b.team !== 0 || !b.count) continue;
    if (cam.dist > 260 && !b.selected) continue;
    seen.add(b.id);
    let l = labels.get(b.id);
    if (!l) { l = el('div', 'blabel', labelLayer); labels.set(b.id, l); }
    const p = view.project(b.cx, view.heightAt(b.cx, b.cz) + bannerTop(cam.dist), b.cz);
    if (!p) { if (l.style.display !== 'none') l.style.display = 'none'; continue; }
    if (l.style.display) l.style.display = '';
    l.style.transform = `translate(${p.x | 0}px, ${p.y | 0}px)`;
    const cls = 'blabel' + (b.selected ? ' selected' : '') + (b.forming ? ' forming' : '');
    if (l.className !== cls) l.className = cls;
    const txt = `${UNIT_ICONS[b.type]} ${b.num}${b.rank ? ' <span class="rank">' + stars(b.rank) + '</span>' : ''}`;
    if (l.dataset.t !== txt) { l.dataset.t = txt; l.innerHTML = txt; }
  }
  for (const [id, l] of labels) if (!seen.has(id)) { l.remove(); labels.delete(id); }
}

// ---------------------------------------------------------------- mouse
const canvas = view.renderer.domElement;
const box = el('div', 'selbox hidden', document.body);
let leftDown: { x: number; y: number } | null = null;
let rightDown: { x: number; y: number; gx: number; gz: number } | null = null;
let rightCur: { gx: number; gz: number } | null = null;
let ctrl = false, alt = false;
let cursor = { x: 0, y: 0 };
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('mousedown', (e) => {
  if (e.button === 0 && placingRally) {
    const g = view.pick(e.clientX, e.clientY);
    if (g) world.setRally(0, g.x, g.z);
    placingRally = false; rallyBtn.classList.remove('armed');
    return;
  }
  if (e.button === 0) leftDown = { x: e.clientX, y: e.clientY };
  if (e.button === 2) {
    const g = view.pick(e.clientX, e.clientY);
    if (g) rightDown = { x: e.clientX, y: e.clientY, gx: g.x, gz: g.z };
  }
});
window.addEventListener('mousemove', (e) => {
  ctrl = e.ctrlKey; alt = e.altKey;
  cursor = { x: e.clientX, y: e.clientY };
  if (leftDown && Math.hypot(e.clientX - leftDown.x, e.clientY - leftDown.y) > 5) {
    box.classList.remove('hidden');
    Object.assign(box.style, {
      left: `${Math.min(e.clientX, leftDown.x)}px`, top: `${Math.min(e.clientY, leftDown.y)}px`,
      width: `${Math.abs(e.clientX - leftDown.x)}px`, height: `${Math.abs(e.clientY - leftDown.y)}px`,
    });
  }
  if (rightDown) {
    const g = view.pick(e.clientX, e.clientY);
    if (g && Math.hypot(e.clientX - rightDown.x, e.clientY - rightDown.y) > 8) rightCur = { gx: g.x, gz: g.z };
  }
});
window.addEventListener('mouseup', (e) => {
  if (e.button === 0 && leftDown) {
    if (!box.classList.contains('hidden')) {
      const x0 = Math.min(e.clientX, leftDown.x), x1 = Math.max(e.clientX, leftDown.x);
      const y0 = Math.min(e.clientY, leftDown.y), y1 = Math.max(e.clientY, leftDown.y);
      const hit = world.teamBattalions(0).filter((b) => {
        const p = view.project(b.cx, view.heightAt(b.cx, b.cz), b.cz);
        return p && p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1;
      });
      select(hit, e.shiftKey);
      box.classList.add('hidden');
    } else if (e.target === canvas) {
      const g = view.pick(e.clientX, e.clientY);
      let best: Battalion | undefined, bd = 2.5;
      if (g) {
        // hit-test formation rectangles (battalion state only, no soldier data needed)
        for (const b of world.teamBattalions(0)) {
          const dx = g.x - b.cx, dz = g.z - b.cz;
          const along = Math.abs(dx * b.dx + dz * b.dz) - b.depth / 2;
          const across = Math.abs(-dx * b.dz + dz * b.dx) - b.frontage / 2;
          const d = Math.max(along, across);
          if (d < bd) { bd = d; best = b; }
        }
      }
      if (best) { if (e.shiftKey) best.selected = !best.selected; else select([best]); }
      else if (!e.shiftKey) select([]);
    }
    leftDown = null;
  }
  if (e.button === 2 && rightDown) {
    const sel = selected();
    if (sel.length) {
      if (rightCur) {
        if (isMixed(sel) && !e.altKey) formArmyAlong(world, sel, rightDown.gx, rightDown.gz, rightCur.gx, rightCur.gz, e.ctrlKey);
        else world.orderLine(sel, rightDown.gx, rightDown.gz, rightCur.gx, rightCur.gz, e.ctrlKey);
      } else world.orderGroupMove(sel, rightDown.gx, rightDown.gz, e.ctrlKey);
    }
    rightDown = null; rightCur = null;
  }
});

// ---------------------------------------------------------------- keys
window.addEventListener('keydown', (e) => {
  ctrl = e.ctrlKey; alt = e.altKey;
  if (e.key === 'Alt') e.preventDefault();
  const k = e.key.toLowerCase();
  if (k === ' ') { e.preventDefault(); select(world.teamBattalions(0).filter((b) => !b.forming)); }
  if (k === 'g') setStance('aggressive');
  if (k === 'h') setStance('hold');
  if (k === 'k') setStance('skirmish');
  if (k === 'escape') { select([]); placingRally = false; rallyBtn.classList.remove('armed'); }
  if (k === 'f') reform();
  if (k === 't') foundBase();
  if (k === 'r' && !e.ctrlKey) { if (e.shiftKey) world.setRally(0, null); else setRally(); }
  if (k === 'v') view.setStyle(view.style === 'lowpoly' ? 'voxel' : 'lowpoly');
  if (k === 'b') view.setShadows(!view.shadows);
  if (/^[1-9]$/.test(k)) {
    const n = Number(k);
    if (e.ctrlKey) { e.preventDefault(); groups[n] = selected().map((b) => b.id); }
    else {
      const bs = groups[n].map((id) => world.bats[id]).filter((b): b is Battalion => !!b && b.alive);
      select(bs);
      if (bs.length && e.repeat === false && (performance.now() - lastGroupKey.t < 350) && lastGroupKey.n === n) {
        cam.lookAt(bs[0].cx, bs[0].cz);
      }
      lastGroupKey = { n, t: performance.now() };
    }
  }
});
window.addEventListener('keyup', (e) => { ctrl = e.ctrlKey; alt = e.altKey; });

/** The free expansion site the current selection is standing on (or the nearest free one). */
function siteForSelection() {
  const sel = selected();
  const free = world.sites.filter((s) => s.owner < 0);
  if (!free.length) return null;
  const c = sel.length ? centroid(sel) : { x: cam.x, z: cam.z };
  free.sort((a, b) => Math.hypot(a.x - c.x, a.z - c.z) - Math.hypot(b.x - c.x, b.z - c.z));
  return free[0];
}
function foundBase() {
  const site = siteForSelection();
  if (!site) return;
  world.requestFound(0, site.id);
}
function refreshFoundBtn() {
  if (me.pendingFound >= 0) {
    foundBtn.disabled = false;
    const txt = `Saving for base ${Math.floor(Math.min(me.gold, FOUND_COST))}/${FOUND_COST}`;
    if (foundBtn.textContent !== txt) foundBtn.textContent = txt;
    foundBtn.title = 'Production holds back gold until the base can be founded (troops must stay on the site)';
    return;
  }
  const site = siteForSelection();
  const why = site ? world.foundBlocker(0, site.id) : 'no free sites';
  const blocked = !!why && !why.startsWith('need');
  foundBtn.disabled = blocked;
  if (foundBtn.textContent !== 'Found base T') foundBtn.innerHTML = 'Found base <kbd>T</kbd>';
  foundBtn.title = blocked ? why! : `Found a base here for ${FOUND_COST} gold (saves up if you're short)`;
}

/** Re-form the selection as a battle line where it stands, facing the way it mostly faces. */
function reform() {
  const sel = selected();
  if (!sel.length) return;
  const c = centroid(sel);
  let fx = 0, fz = 0;
  for (const b of sel) { fx += b.dx * b.count; fz += b.dz * b.count; }
  formArmy(world, sel, c.x, c.z, fx, fz, 200, false);
}

// rally point (kept in the sim): finished battalions march there instead of waiting at their base
function setRally() {
  const g = view.pick(cursor.x, cursor.y);
  if (g) world.setRally(0, g.x, g.z);
}

// announce finished upgrades and promotions
const seenUpg = me.upgrades.map((l) => l.slice());
const seenRank = new Map<number, number>();
function announce() {
  me.upgrades.forEach((list, ty) => list.forEach((done, i) => {
    if (done && !seenUpg[ty][i]) { seenUpg[ty][i] = true; toast(`⚒ <b>${UPGRADES[ty][i].name}</b> researched for ${UNIT_NAMES[ty]}`); }
  }));
  for (const b of world.batList) {
    if (b.team !== 0 || !b.rank) continue;
    const was = seenRank.get(b.id) ?? 0;
    if (b.rank > was) { seenRank.set(b.id, b.rank); toast(`${UNIT_ICONS[b.type]} #${b.num} promoted: <b>${RANK_NAMES[b.rank]}</b> ${stars(b.rank)}`); }
  }
}
let lastGroupKey = { n: -1, t: 0 };

// ---------------------------------------------------------------- overlay drawing
const ORDER_COL = 0x9fe07a, ATTACK_COL = 0xff8a5c;
function drawOverlay() {
  lines.begin();
  const sel = selected();
  for (const b of sel) {
    const sp = b.spacing, w = Math.min(b.width, b.count), rows = Math.ceil(b.count / w);
    if (b.mode !== 'idle') {
      const col = b.mode === 'attack' ? ATTACK_COL : ORDER_COL;
      lines.footprint(b.tx, b.tz, b.dx, b.dz, w * sp, rows * sp, col);
      lines.seg(b.ax, b.az, b.tx, b.tz, col);
    } else lines.footprint(b.ax, b.az, b.dx, b.dz, w * sp, rows * sp, 0xfff2a8);
  }
  if (rightDown && rightCur && sel.length) {
    const col = ctrl ? ATTACK_COL : 0xffffff;
    lines.seg(rightDown.gx, rightDown.gz, rightCur.gx, rightCur.gz, col);
    const plan = isMixed(sel) && !alt
      ? planArmyAlong(world, sel, rightDown.gx, rightDown.gz, rightCur.gx, rightCur.gz)
      : planLine(sel, rightDown.gx, rightDown.gz, rightCur.gx, rightCur.gz);
    for (const p of plan) {
      const sp = p.b.spacing, rows = Math.ceil(p.b.count / p.width);
      lines.footprint(p.x, p.z, p.fx, p.fz, p.width * sp, rows * sp, col);
    }
  }
  lines.circle(me.rallyX, me.rallyZ, 6, TEAM_COLORS[0]);
  if (me.rally) {
    const r = me.rally, home = world.nearestBase(0, r.x, r.z);
    lines.circle(r.x, r.z, 6, 0xfff2a8); lines.circle(r.x, r.z, 2.5, 0xfff2a8);
    if (home) lines.seg(home.rallyX, home.rallyZ, r.x, r.z, 0xc9b56a);
  }
  if (placingRally) {
    const g = view.pick(cursor.x, cursor.y);
    if (g) { lines.circle(g.x, g.z, 6, 0xffffff); lines.circle(g.x, g.z, 2.5, 0xffffff); }
  }
  // planned buildings: just an outline until a builder arrives and breaks ground
  for (const pl of world.plans.values()) if (pl.team === 0) lines.circle(pl.x, pl.z, BUILDING_STATS[pl.type].radius, 0xd9c27a);
  for (const site of world.sites) if (site.owner < 0) { lines.circle(site.x, site.z, 40, 0xffffff); lines.circle(site.x, site.z, 38, 0xffffff); }
  lines.end();
}

// ---------------------------------------------------------------- go
startLoop(game, [ai], (dt, alpha) => {
  cam.update(dt);
  drawOverlay();
  view.render(alpha, dt, cam);
  updateLabels();
  refreshCards();
  refreshFoundBtn();
  updateComposition();
  updateUpgrades();
  announce();
  hud.update(dt);
});
