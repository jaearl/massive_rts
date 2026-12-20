// Massive RTS — "Battalions": composition sliders build the base; you command numbered battalions
// directly and drag lines on the ground to put them into formation.
import './ui/style.css';
import { FOUND_COST, RANK_NAMES, UNIT_ICONS, UNIT_NAMES, UPGRADES } from './core/config';
import { AIController, AI_LEVELS, levelParams } from './core/ai';
import { Game } from './core/game';
import { Scene3D } from './render/scene3d';
import { RTSCamera } from './ui/camera';
import { battleControls } from './ui/controls';
import { HUD, compositionPanel, el, upgradePanel } from './ui/hud';
import { startLoop } from './ui/loop';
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

const hud = new HUD(game, {
  title: 'Massive RTS · Battalions',
  help: [
    '<b>Click</b> or <b>left-drag</b> to select · <b>Ctrl</b> adds · <b>double-click</b> all of a kind · <b>Ctrl+A</b> all · <b>Ctrl+1-9</b> group, <b>1-9</b> recall',
    '<b>Right-click</b> march · on an <b>enemy</b>: attack · <b>twice</b>: run · <b>right-drag</b> draw the line',
    'Mixed selections form a battle line (melee front, archers behind, cavalry on flanks) · <b>Shift</b> for one plain line · <b>Alt+right-drag</b> moves a formation as it stands',
    'Hold <b>Ctrl</b> while ordering = attack on the way · <b>J</b> battle line where they stand · hold <b>Space</b> to see where every unit will stand',
    '<b>Backspace</b> halt · <b>R</b> run · <b>G</b> guard · <b>F</b> fire at will · <b>L</b> loose order · <b>K</b> skirmish · <b>Ctrl+G</b> lock group',
    '<b>T</b> found a base: move troops onto a dashed site ring, then press T (' + FOUND_COST + ' gold)',
    '<b>O</b> rally point at the cursor (new battalions march there) · <b>Shift+O</b> clear it',
    'Builders put up and repair buildings; keep enemies away from them · <b>U</b> show/hide upgrades (click one you cannot afford yet to save up) · battalions rank up ★ from kills',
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

const controls = battleControls({ world, view, cam, bottom: hud.bottom });
cam.edge = controls.edge;

// announce finished upgrades and promotions
const stars = (n: number) => '★'.repeat(n);
const seenUpg = me.upgrades.map((l) => l.slice());
const seenRank = new Map<number, number>();
function announce() {
  me.upgrades.forEach((list, ty) => list.forEach((done, i) => {
    if (done && !seenUpg[ty][i]) { seenUpg[ty][i] = true; toast(`⚒ <b>${UPGRADES[ty][i].name}</b> researched for ${UNIT_NAMES[ty]}`); }
  }));
  for (const b of world.batList) {
    if (b.team !== 0 || !b.rank) continue;
    const was = seenRank.get(b.id) ?? 0;
    if (b.rank > was) { seenRank.set(b.id, b.rank); toast(`${UNIT_ICONS[b.type]} ${b.count} men promoted: <b>${RANK_NAMES[b.rank]}</b> ${stars(b.rank)}`); }
  }
}
// ---------------------------------------------------------------- go
startLoop(game, [ai], (dt, alpha) => {
  cam.update(dt);
  controls.drawOverlay();
  view.render(alpha, dt, cam);
  controls.update();
  updateComposition();
  updateUpgrades();
  announce();
  hud.update(dt);
});
