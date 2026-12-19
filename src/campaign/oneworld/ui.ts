// Everything drawn over the world: town and army labels, battle markers, the army list, news, and the panels for
// the selected town or army. Also the map-height mouse controls (armies, not battalions).
import * as THREE from 'three';
import { UNIT_ICONS, UNIT_NAMES } from '../../core/config';
import { el } from '../../ui/hud';
import type { WorldCamera } from './camera';
import { MARCH, REALMS, TOWNS, placeName } from './geo';
import type { OneWorldScene } from './scene';
import { Alert, Army, FIELD_MAX, NEUTRAL, OneWorld, PRICE, Town } from './world';

/** Above this camera distance the mouse commands whole armies; below it, battalions. */
export const MAP_FROM = 430;
const SIDES = ['blue', 'red', 'free'];
const ROUTE_COL = [new THREE.Color(0x1d4fb8), new THREE.Color(0xa82418), new THREE.Color(0x5c5040)];
const DOT_COL = [new THREE.Color(0x2c62d0), new THREE.Color(0xc23325), new THREE.Color(0xe6d6a4)], INK = new THREE.Color(0x24190e);
const WHITE = new THREE.Color(0xfff2b0), FIRE = new THREE.Color(0xd8421a);

export interface UIOptions {
  world: OneWorld; view: OneWorldScene; cam: WorldCamera;
  speed: () => number;
  setSpeed: (n: number) => void;
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function makeUI(o: UIOptions) {
  const { world, view, cam } = o, sim = world.sim;
  const canvas = view.renderer.domElement;
  const root = el('div', 'ow', document.body);
  const onMap = () => cam.dist > MAP_FROM;
  let town: Town | null = null;

  // ---------------------------------------------------------------- selection
  const armies = () => world.field(0);
  const chosen = () => armies().filter((a) => a.bats.length && a.bats.every((b) => b.selected));
  function pickArmy(a: Army | null, add = false) {
    town = null;
    if (!add) for (const b of sim.batList) b.selected = false;
    if (a) { const on = !(add && a.bats.every((b) => b.selected)); for (const b of a.bats) b.selected = on; }
  }
  function pickTown(t: Town) { for (const b of sim.batList) b.selected = false; town = t; }
  const visit = (x: number, z: number) => cam.flyTo(x, z, Math.min(cam.dist, 240));

  function send(x: number, z: number, foe?: Army) {
    const sel = armies().filter((a) => a.bats.some((b) => b.selected)); // part of an army picked on the ground sends all of it
    for (const a of sel) {
      // several armies sent to open ground stand side by side
      const k = sel.indexOf(a) - (sel.length - 1) / 2;
      if (foe) world.march(a, foe.x, foe.z, foe.garrison ? -1 : foe.id); else world.march(a, x + k * 150, z);
    }
    if (sel.length) pulses.push({ x, z, t: 0 });
    return sel.length > 0;
  }
  const pulses: { x: number; z: number; t: number }[] = [];

  // ---------------------------------------------------------------- top bar
  const top = el('div', 'ow-top ow-box', root);
  const gold = el('span', 'ow-gold', top), men = el('span', '', top), held = el('span', '', top), time = el('span', 'ow-time', top);
  const speeds = el('span', 'ow-speeds', top);
  const speedBtns = [0, 1, 2, 4, 8].map((s) => {
    const b = el('button', '', speeds, s ? `${s}×` : '❚❚') as HTMLButtonElement;
    b.title = s ? `Speed ${s}×  (+ and − keys)` : 'Pause (P)';
    b.onclick = () => { o.setSpeed(s); b.blur(); };
    return { s, b };
  });
  const slowLabel = el('label', 'ow-slow', top);
  const slow = el('input', '', slowLabel) as HTMLInputElement;
  slow.type = 'checkbox'; slow.checked = true;
  slow.onchange = () => slow.blur();
  slowLabel.append(' 1× when attacked');
  slowLabel.title = 'Drops back to normal speed when one of your armies or towns comes under attack';

  // ---------------------------------------------------------------- army list
  const list = el('div', 'ow-list', root);
  let listKey = '';
  function refreshList() {
    const mine = armies();
    const html = mine.map((a, i) => {
      const full = a.bats.reduce((s, b) => s + sim.batSize(b.type), 0) || 1;
      return `<div class="ow-card${a.bats.every((b) => b.selected) ? ' on' : ''}${a.state === 'battle' ? ' war' : ''}" data-army="${a.id}" title="Click to select, double-click to go there (key ${i + 1})">
        <kbd>${i + 1}</kbd><b>${a.name}</b><i>${a.men}</i><div class="ow-bar"><div style="width:${Math.min(100, Math.round(a.men / full * 50) * 2)}%"></div></div><small>${status(a)}</small></div>`;
    }).join('');
    if (html !== listKey) { listKey = html; list.innerHTML = html; }
  }
  const go = (a: Army) => (a.goal ? (a.goal.foe >= 0 ? `after ${world.army(a.goal.foe)?.name ?? 'the enemy'}` : a.goal.town >= 0 ? `to ${TOWNS[a.goal.town].name}` : placeName(a.goal.x, a.goal.z)) : '');
  function status(a: Army) {
    if (a.state === 'battle') return a.phase === 'form' ? '⚔ forming line' : a.phase === 'advance' ? '⚔ closing in' : '⚔ fighting';
    if (a.state === 'march') return `➜ ${go(a)}${a.route ? ` · ${Math.max(1, Math.round((a.route.len - a.s) / MARCH / 5) * 5)} s` : ''}`;
    return `resting ${placeName(a.x, a.z)}`;
  }
  let lastPick = { id: -1, t: 0 };
  function tapArmy(a: Army, add: boolean) {
    const now = performance.now();
    if (lastPick.id === a.id && now - lastPick.t < 400) visit(a.x, a.z);
    lastPick = { id: a.id, t: now };
    if (a.team === 0) pickArmy(a, add);
  }
  list.addEventListener('mousedown', (e) => {
    const c = (e.target as HTMLElement).closest<HTMLElement>('[data-army]'), a = c && world.army(Number(c.dataset.army));
    if (a) tapArmy(a, e.shiftKey);
  });

  // ---------------------------------------------------------------- news
  const news = el('div', 'ow-news', root);
  let seen = 0;
  let last: Alert | null = null;
  function refreshNews() {
    for (const a of world.alerts) {
      if (a.id <= seen) continue;
      seen = a.id; last = a;
      const n = el('div', `ow-note ${a.tone}${a.urgent ? ' urgent' : ''}`, news, `<small>${clock(a.time)}</small> ${a.text}`);
      n.title = 'Click to go there';
      n.onmousedown = () => visit(a.x, a.z);
      setTimeout(() => n.classList.add('old'), 14000);
      setTimeout(() => n.remove(), 45000);
      while (news.children.length > 7) news.firstChild!.remove();
      if (a.urgent && slow.checked && o.speed() > 1) o.setSpeed(1);
    }
  }

  // ---------------------------------------------------------------- help
  const help = el('div', 'ow-help ow-box', root, `
    <h3>One World</h3>
    <p><b>Goal:</b> take <em>Vorrengard</em>, the red capital in the north-east, before they take <em>Casterwyn</em>. Towns pay gold and raise men.</p>
    <ul>
      <li><b>Wheel</b> zooms from one soldier to the whole realm. <b>M</b> jumps between map and ground.</li>
      <li><b>Click</b> an army, <b>right-click</b> where it should go. It marches by road, forms up and fights by itself.</li>
      <li>A town is yours once its defenders are gone and your men stand on its field.</li>
      <li><b>Click a town</b> to choose what it raises. Armies resting at your towns refill their ranks.</li>
      <li><b>Zoomed in</b> you can command battalions: click or box-select, right-click to move, <b>right-drag</b> to draw a line, <b>Ctrl</b> = attack. The general leaves those to you.</li>
      <li>Ordering an army away during a fight makes it <b>withdraw</b>.</li>
    </ul>
    <p class="ow-keys"><kbd>1</kbd>–<kbd>6</kbd> armies · <kbd>P</kbd> pause · hold <kbd>Space</kbd> up close: where units will stand · <kbd>+</kbd> <kbd>−</kbd> speed · <kbd>C</kbd> latest news · <kbd>WASD</kbd> pan · <kbd>Q</kbd> <kbd>E</kbd> turn</p>
    <button>Got it</button>`);
  const helpBtn = el('button', 'ow-helpbtn', root, '?') as HTMLButtonElement;
  helpBtn.title = 'Goal and controls';
  const toggleHelp = () => { help.classList.toggle('hidden'); helpBtn.blur(); };
  helpBtn.onclick = toggleHelp;
  (help.querySelector('button') as HTMLButtonElement).onclick = toggleHelp;

  // ---------------------------------------------------------------- bottom panel: the selected town or army
  const panel = el('div', 'ow-panel ow-box hidden', root);
  const bottom = el('div', 'bottombar ow-battalions', root);
  let panelKey = '';
  const comp = (bs: { type: number; count: number }[]) => {
    const n = [0, 0, 0, 0, 0], c = [0, 0, 0, 0, 0];
    for (const b of bs) { n[b.type] += b.count; c[b.type]++; }
    return n.map((k, ty) => (k ? `<span title="${c[ty]} battalion${c[ty] > 1 ? 's' : ''} of ${UNIT_NAMES[ty].toLowerCase()}">${UNIT_ICONS[ty]} ${k}</span>` : '')).join('');
  };
  function townPanel(t: Town) {
    const g = t.garrison, gm = g?.men ?? 0;
    let h = `<h3 class="${SIDES[t.owner]}">${t.name}<small>${t.capital >= 0 ? 'Capital of ' : ''}${REALMS[t.owner]} · ${t.income} gold/s</small></h3>`;
    h += `<div class="ow-comp">${gm ? `Garrison ${comp(g!.bats)}` : 'No garrison'}</div>`;
    if (t.owner === 0) {
      const btns = [-1, 0, 1, 2, 3, ...(t.capital >= 0 ? [4] : [])].map((ty) => `<button data-raise="${ty}" class="${t.focus === ty ? 'active' : ''}">${ty < 0 ? 'Nothing' : `${UNIT_ICONS[ty]} ${UNIT_NAMES[ty]}<small>${PRICE[ty]}</small>`}</button>`).join('');
      h += `<div class="ow-row"><span>Raise</span>${btns}</div>`;
      const host = world.camped(t)[0];
      const why = t.focus < 0 ? 'Not raising anyone.' : t.timer > 0 ? `${UNIT_NAMES[t.focus]} ready in <b data-left></b> s` : world.gold[0] < PRICE[t.focus] ? `Waiting for gold (${PRICE[t.focus]})` : world.men(0) + sim.batSize(t.focus) > world.cap(0) ? 'Your realm cannot feed more men: take more towns' : host ? 'Ready' : 'Garrison is full: send an army to collect it, or raise a new one';
      h += `<div class="ow-row muted">${why}</div><div class="ow-row">`;
      if (g && g.bats.length >= 2) h += `<button data-act="raise" ${armies().length >= FIELD_MAX ? 'disabled title="You already have as many generals as you can have"' : ''}>New army from garrison</button>`;
      if (host && g?.bats.length) h += `<button data-act="take">${host.name} takes the garrison</button>`;
      h += '</div>';
    } else h += `<div class="ow-row muted">Select an army and right-click ${t.name} to attack it.</div>`;
    return h;
  }
  function armyPanel(sel: Army[]) {
    const a = sel[0];
    if (sel.length > 1) return `<h3 class="blue">${sel.length} armies<small>${sel.map((q) => q.name).join(', ')}</small></h3><div class="ow-comp">${comp(sel.flatMap((q) => q.bats))}</div><div class="ow-row"><button data-act="halt">Halt</button><span class="muted">Right-click to march</span></div>`;
    const t = world.towns.find((q) => q.owner === 0 && world.camped(q).includes(a));
    let h = `<h3 class="blue">${a.name}<small>${status(a)}</small></h3><div class="ow-comp">${comp(a.bats)}</div><div class="ow-row">`;
    if (a.state === 'march') h += '<button data-act="halt">Halt</button>';
    h += '<button data-act="visit">Go there</button>';
    if (t?.garrison?.bats.length) h += `<button data-act="take" data-town="${t.id}">Take ${t.name}'s garrison (${t.garrison.bats.length})</button>`;
    return h + `<span class="muted">${a.state === 'battle' ? 'Right-click far away to withdraw' : 'Right-click to march'}</span></div>`;
  }
  function refreshPanel() {
    const sel = chosen();
    if (sel.length) town = null;
    const html = town ? townPanel(town) : sel.length ? armyPanel(sel) : '';
    if (html !== panelKey) { panelKey = html; panel.innerHTML = html; panel.classList.toggle('hidden', !html); }
    const left = panel.querySelector('[data-left]');
    if (left && town) left.textContent = String(Math.ceil(town.timer));
    bottom.classList.toggle('hidden', onMap() || !sim.batList.some((b) => b.selected));
    panel.classList.toggle('above', !bottom.classList.contains('hidden'));
  }
  panel.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    if (b.dataset.raise !== undefined && town) {
      // changing your mind about a battalion that was already paid for gives the gold back
      if (town.timer > 0) { world.gold[0] += PRICE[town.focus]; town.timer = 0; }
      town.focus = Number(b.dataset.raise);
    }
    const sel = chosen();
    if (b.dataset.act === 'halt') for (const a of sel) world.halt(a);
    if (b.dataset.act === 'visit' && sel[0]) visit(sel[0].x, sel[0].z);
    if (b.dataset.act === 'raise' && town) { const a = world.raiseArmy(town); if (a) pickArmy(a); }
    if (b.dataset.act === 'take') {
      const t = town ?? world.towns[Number(b.dataset.town)], a = town ? world.camped(town)[0] : sel[0];
      if (a) { world.takeGarrison(a, t); pickArmy(a); }
    }
  });

  // ---------------------------------------------------------------- labels in the world
  const layer = el('div', 'ow-labels');
  root.prepend(layer); // under the panels
  layer.addEventListener('wheel', (e) => { e.preventDefault(); canvas.dispatchEvent(new WheelEvent('wheel', e)); }, { passive: false });
  layer.addEventListener('contextmenu', (e) => e.preventDefault());
  interface Tag { root: HTMLElement; html: string; cls: string; }
  const tags = new Map<string, Tag>();
  const used = new Set<string>();
  function tag(key: string, cls: string, html: string, x: number, y: number) {
    let t = tags.get(key);
    if (!t) { t = { root: el('div', '', layer), html: '', cls: '' }; t.root.dataset.key = key; tags.set(key, t); }
    if (t.cls !== cls) { t.cls = cls; t.root.className = cls; }
    if (t.html !== html) { t.html = html; t.root.innerHTML = html; }
    t.root.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`;
    used.add(key);
  }
  /** Army positions eased to frame rate (the sim moves them 20 times a second and casualties shift the centre). */
  const eased = new Map<number, { x: number; z: number }>();

  function refreshLabels(dt: number) {
    used.clear();
    const W = window.innerWidth, H = window.innerHeight, far = cam.dist;
    const at = (x: number, z: number, up: number) => {
      const p = view.project(x, Math.max(0, view.heightAt(x, z)) + up, z);
      return p && p.x > -60 && p.x < W + 60 && p.y > -30 && p.y < H + 30 ? p : null;
    };
    const k = 1 - Math.exp(-dt * 5);
    const boxes: { x: number; y: number }[] = [];
    for (const t of world.towns) {
      if (far < 130) break;
      const p = at(t.x, t.z, 0);
      if (!p) continue;
      const g = t.garrison?.men ?? 0;
      const bar = t.taker >= 0 ? `<div class="ow-bar ${SIDES[t.taker]}"><div style="width:${Math.round(t.capture * 100)}%"></div></div>` : '';
      const y = p.y + Math.min(26, 8 + far / 90);
      tag(`t${t.id}`, `ow-town ${SIDES[t.owner]}${t.capital >= 0 ? ' cap' : ''}${town === t ? ' on' : ''}`, `${t.capital >= 0 ? '♜ ' : ''}${t.name}${g ? `<small>${g}</small>` : ''}${bar}`, p.x, y);
    }
    for (const m of world.battles) {
      if (far < MAP_FROM) break;
      const p = at(m.x, m.z, 0);
      if (!p) continue;
      const a = m.men[0] || m.men[NEUTRAL], b = m.men[1] || (m.men[0] ? m.men[NEUTRAL] : 0);
      const share = Math.round(a / Math.max(1, a + b) * 100);
      tag(`b${m.id}`, `ow-battle${m.men[0] ? ' mine' : ''}`, `<span>⚔</span><div class="ow-odds ${m.men[0] ? 'blue' : 'free'} ${m.men[1] ? 'vred' : 'vfree'}"><div style="width:${share}%"></div></div>`, p.x, p.y);
      boxes.push({ x: p.x, y: p.y + 8 }, { x: p.x, y: p.y - 14 });
    }
    const plates: { a: Army; x: number; y: number }[] = [];
    for (const a of world.armies) {
      if (a.garrison || !a.bats.length) continue;
      let e = eased.get(a.id);
      if (!e || Math.hypot(e.x - a.x, e.z - a.z) > 120) eased.set(a.id, e = { x: a.x, z: a.z });
      e.x += (a.x - e.x) * k; e.z += (a.z - e.z) * k;
      if (far < 150) continue;
      const p = at(e.x, e.z, far < 600 ? 14 : 4);
      if (p) plates.push({ a, x: p.x, y: p.y - 22 });
    }
    plates.sort((p, q) => q.y - p.y || p.a.id - q.a.id);
    for (const p of plates) {
      // plates that would cover each other stack upwards
      for (let n = 0; n < 8; n++) { const hit = boxes.find((b) => Math.abs(b.x - p.x) < 92 && Math.abs(b.y - p.y) < 25); if (!hit) break; p.y = hit.y - 25.5; }
      boxes.push(p);
      const a = p.a;
      tag(`a${a.id}`, `ow-plate ${SIDES[a.team]}${a.team === 0 && a.bats.every((b) => b.selected) ? ' on' : ''}`, `${a.state === 'battle' ? '<em>⚔</em>' : ''}<b>${a.name.split(' ')[far > 2600 ? 1 : 0]}${far > 2600 ? '' : ' ' + a.name.split(' ')[1]}</b><i>${a.men}</i>`, p.x, p.y);
    }
    for (const [key, t] of tags) if (!used.has(key)) { t.root.remove(); tags.delete(key); }
  }
  layer.addEventListener('mousedown', (e) => {
    const key = (e.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key;
    if (!key) return;
    e.preventDefault(); e.stopPropagation();
    const id = Number(key.slice(1));
    if (key[0] === 't') { const t = world.towns[id]; if (e.button === 2) send(t.x, t.z); else if (e.button === 0) { if (town === t && performance.now() - lastPick.t < 400) visit(t.x, t.z); lastPick = { id: -1, t: performance.now() }; pickTown(t); } }
    if (key[0] === 'a') { const a = world.army(id); if (a) { if (e.button === 0) tapArmy(a, e.shiftKey); else if (e.button === 2) { if (a.team === 0) send(a.x, a.z); else send(a.x, a.z, a); } } }
    if (key[0] === 'b') { const m = world.battles.find((q) => q.id === id); if (m) { if (e.button === 2) send(m.x, m.z); else visit(m.x, m.z); } }
  });

  // ---------------------------------------------------------------- mouse on the map
  let grab: { x: number; y: number; gx: number; gz: number; moved: boolean } | null = null;
  let press: { x: number; y: number } | null = null;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('mousedown', (e) => {
    if (!onMap()) { town = null; return; }
    const g = view.pick(e.clientX, e.clientY);
    if (e.button === 0 && g) grab = { x: e.clientX, y: e.clientY, gx: g.x, gz: g.z, moved: false };
    if (e.button === 2) press = { x: e.clientX, y: e.clientY };
  });
  window.addEventListener('mousemove', (e) => {
    if (!grab) return;
    if (!grab.moved && Math.hypot(e.clientX - grab.x, e.clientY - grab.y) < 6) return;
    grab.moved = true;
    const g = view.pick(e.clientX, e.clientY);
    if (g) { cam.follow = null; cam.x += grab.gx - g.x; cam.z += grab.gz - g.z; cam.update(0); view.camera.updateMatrixWorld(); }
  });
  window.addEventListener('mouseup', (e) => {
    if (e.button === 0 && grab) {
      const was = grab; grab = null;
      if (was.moved) return;
      // nearest army or town under the cursor, by distance on screen
      let best: (() => void) | null = null, bd = 34;
      const near = (x: number, z: number, fn: () => void) => {
        const p = view.project(x, view.heightAt(x, z), z);
        const d = p ? Math.hypot(p.x - e.clientX, p.y - e.clientY) : Infinity;
        if (d < bd) { bd = d; best = fn; }
      };
      for (const t of world.towns) near(t.x, t.z, () => pickTown(t));
      for (const a of armies()) near(a.x, a.z, () => tapArmy(a, e.shiftKey));
      if (best) (best as () => void)(); else if (!e.shiftKey) pickArmy(null);
    }
    if (e.button === 2 && press) {
      const still = Math.hypot(e.clientX - press.x, e.clientY - press.y) < 8;
      press = null;
      const g = still && view.pick(e.clientX, e.clientY);
      if (!g) return;
      const foe = world.armies.find((a) => a.team !== 0 && !a.garrison && Math.hypot(a.x - g.x, a.z - g.z) < Math.max(50, cam.dist * 0.018));
      send(g.x, g.z, foe);
    }
  });
  // on the ground, a double click on a battalion selects its whole army
  canvas.addEventListener('dblclick', (e) => {
    if (onMap()) return;
    const g = view.pick(e.clientX, e.clientY);
    const b = g && sim.batList.find((q) => q.team === 0 && q.count && Math.hypot(q.cx - g.x, q.cz - g.z) < q.radius), a = b && world.armyOf(b);
    if (a) for (const q of a.bats) q.selected = true;
  });

  // ---------------------------------------------------------------- keys (ahead of the battalion controls)
  let lowDist = 200;
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const key = e.key.toLowerCase();
    let used = true;
    if (key === 'p') { if (!e.repeat) o.setSpeed(o.speed() ? 0 : -1); }
    else if (key === '+' || key === '=') o.setSpeed(Math.min(8, Math.max(1, o.speed() * 2)));
    else if (key === '-' || key === '_') o.setSpeed(Math.max(1, o.speed() / 2));
    else if (/^[1-9]$/.test(key)) { const a = armies()[Number(key) - 1]; if (a && !e.repeat) tapArmy(a, e.shiftKey); }
    else if (key === 'm') {
      if (cam.dist > 1400) { const s = chosen()[0]; cam.flyTo(s ? s.x : cam.x, s ? s.z : cam.z, lowDist); }
      else { lowDist = Math.min(400, cam.dist); cam.flyTo(0, 60, 4000); }
    }
    else if (key === 'c') { if (last) visit(last.x, last.z); }
    else if (key === 'escape') { pickArmy(null); }
    else if (key !== 'v') used = false;
    if (used) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, { capture: true });

  // ---------------------------------------------------------------- routes and rings
  function drawRoutes(dt: number) {
    const R = view.ribbons, far = cam.dist;
    R.begin();
    const show = Math.min(1, Math.max(0, (far - 180) / 150));
    if (show > 0) {
      const w = Math.max(2.2, far * 0.0055);
      for (const a of world.armies) {
        if (a.garrison || !a.bats.length) continue;
        const e = eased.get(a.id) ?? a, on = a.team === 0 && a.bats.every((b) => b.selected);
        if (a.state === 'march' && a.route) {
          // own orders in full; of the enemy you only see which way a column is heading
          const end = a.team === 0 ? a.route.len : Math.min(a.route.len, a.s + 260);
          const pts = [{ x: e.x, z: e.z }];
          for (let s = Math.max(0, a.s + 12); s < end; s += 14) { const p = a.route.at(s); pts.push({ x: p.x, z: p.z }); }
          const p = a.route.at(end); pts.push({ x: p.x, z: p.z });
          R.arrow(pts, w * (on ? 1.35 : 1), ROUTE_COL[a.team], show * (on ? 0.95 : 0.65));
        }
        if (on) R.ring(e.x, e.z, Math.max(45, far * 0.013), w * 0.8, WHITE, show * 0.9);
      }
    }
    const dots = Math.min(1, Math.max(0, (far - 900) / 200));
    if (dots > 0) for (const t of world.towns) {
      const r = far * (t.capital >= 0 ? 0.0085 : 0.006);
      R.ring(t.x, t.z, 0, r * 1.35, INK, dots); R.ring(t.x, t.z, 0, r, DOT_COL[t.owner], dots);
    }
    for (const t of world.towns) if (t.taker >= 0) R.ring(t.x, t.z, 84, Math.max(2.5, far * 0.005), ROUTE_COL[t.taker], 0.85, t.capture);
    if (far > MAP_FROM) for (const m of world.battles) { const q = (performance.now() / 1400) % 1; R.ring(m.x, m.z, far * 0.012 + q * far * 0.014, far * 0.004, FIRE, 0.8 * (1 - q)); }
    for (const p of pulses) { p.t += dt * 1.8; R.ring(p.x, p.z, (1 - p.t) * Math.max(14, far * 0.016) + 2, Math.max(1.2, far * 0.003), WHITE, 1 - p.t * 0.6); }
    for (let i = pulses.length - 1; i >= 0; i--) if (pulses[i].t >= 1) pulses.splice(i, 1);
    R.end();
  }

  // ---------------------------------------------------------------- end of the war
  let over = false;
  function checkEnd() {
    if (over || world.winner < 0) return;
    over = true;
    const t = sim.teams, box = el('div', 'gameover', document.body);
    el('div', 'panel', box, `<h1>${world.winner === 0 ? 'Victory' : 'Defeat'}</h1><p>${world.winner === 0 ? 'Vorrengard has fallen. The realm is yours.' : 'Casterwyn has fallen to Vorrenholt.'}</p><p class="muted">${clock(world.time)} · ${t[0].kills} killed · ${t[0].losses} lost</p><button onclick="location.reload()">Play again</button>`);
  }

  let slowT = 0;
  return {
    bottom, chosen, pickArmy, onMap,
    frame(dt: number) {
      document.body.classList.toggle('ow-far', onMap());
      refreshLabels(dt);
      drawRoutes(dt);
      slowT -= dt;
      if (slowT > 0) return;
      slowT = 0.12;
      gold.innerHTML = `${Math.floor(world.gold[0])} gold <small>+${world.income(0)}/s</small>`;
      men.innerHTML = `${world.men(0)} <small>/ ${world.cap(0)} men</small>`;
      held.innerHTML = `${world.towns.filter((t) => t.owner === 0).length} <small>towns</small> <small class="ow-red">${world.towns.filter((t) => t.owner === 1).length} enemy</small>`;
      time.textContent = clock(world.time);
      for (const { s, b } of speedBtns) b.classList.toggle('active', o.speed() === s);
      refreshList(); refreshNews(); refreshPanel(); checkEnd();
    },
  };
}
export type OneUI = ReturnType<typeof makeUI>;
