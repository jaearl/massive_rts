// Battlefield controls in the manner of the classic battle games: left button selects, right button orders (drag to draw the line,
// double-click to run, click an enemy to attack). Also selection, battalion cards and labels, formation dragging, hotkeys and the order overlay.
// Everything is local to this player (team 0). Used by the main game and by the campaign prototypes.
import { GEAR_NAMES, Gear, climbs } from '../core/siege';
import { WALL_PARTS, wrapAngle } from '../core/walls';
import type { Obstacle } from '../core/sim';
import { mood } from '../core/morale';
import { BT, BUILDING_STATS, FOUND_COST, RANK_NAMES, TEAM_COLORS, UT, UNIT_ICONS, UNIT_NAMES, UNIT_SHORT, UNIT_STATS } from '../core/config';
import { Battalion, Building, Sim, Stance, planLine } from '../core/sim';
import { centroid, formArmy, formArmyAlong, isMixed, planArmyAlong } from '../core/tactics';
import { bannerTop } from '../render/effects';
import { LineBatch, SlotMarks } from '../render/overlay';
import type { Scene3D } from '../render/scene3d';
import type { RTSCamera } from './camera';
import { el } from './hud';

export interface ControlOptions {
  /** Tell the player something. */
  hint?: (s: string) => void;
  world: Sim;
  view: Scene3D;
  cam: RTSCamera;
  /** Element that receives the stance toolbar and the battalion cards. */
  bottom: HTMLElement;
  /** Show base-building controls (found base, rally point). Default true. */
  econ?: boolean;
  /** Return false to ignore mouse and keys for now (e.g. while the campaign map is on screen). */
  active?: () => boolean;
  /** Which of the player's battalions get a card (default: all). */
  cardFilter?: (b: Battalion) => boolean;
  /** Whose orders are drawn on the ground (default: all). The others just get an outline where they stand. */
  orderFilter?: (b: Battalion) => boolean;
  /** Where groups are kept, for somebody who comes back to the same battle. */
  memory?: { groups: number[][]; locks: Set<number>[] };
}

export interface Controls {
  selected(): Battalion[];
  select(bs: Battalion[], add?: boolean): void;
  /** Draw order lines and formation previews. Call before view.render. */
  drawOverlay(): void;
  /** Refresh labels, cards and buttons. Call after view.render. */
  update(): void;
  /** Which way the mouse pushes the camera from the edge of the screen (-1, 0, 1). */
  edge(): { x: number; z: number };
  /** Remove all DOM, listeners and the overlay mesh. */
  dispose(): void;
}

/** Signs on the cards: ladders, ram, siege tower. */
const GEAR_ICONS = ['', '≣', '➤', '♖'];
const HOUSES: Record<number, string> = { 0: 'Cottage', 1: 'Town house', 2: 'Market', 3: 'Church', 5: 'Tent', 11: 'Garden', 12: 'Well', 13: 'Pen' };

export function battleControls(o: ControlOptions): Controls {
  const { world, view, cam, bottom } = o;
  const econ = o.econ ?? true, active = o.active ?? (() => true);
  const me = world.teams[0];
  const dom: HTMLElement[] = [];
  const abort = new AbortController();
  function on<K extends keyof WindowEventMap>(t: Window | HTMLElement, type: K, fn: (e: WindowEventMap[K]) => void) {
    t.addEventListener(type, (e) => { if (active()) fn(e as WindowEventMap[K]); }, { signal: abort.signal });
  }
  const topOf = (b: Battalion) => view.heightAt(b.cx, b.cz) + (b.aloft ? 6 : 0) + bannerTop(cam.dist);
  const lines = new LineBatch((x, z) => view.heightAt(x, z));
  view.overlay.add(lines.mesh);
  const marks = new SlotMarks((x, z) => view.heightAt(x, z));
  view.overlay.add(marks.mesh);

  // ---------------------------------------------------------------- selection
  const selected = () => world.batList.filter((b) => b.selected && b.team === 0 && b.count);
  const groups: number[][] = o.memory?.groups ?? Array.from({ length: 10 }, () => []);
  /** Locked groups: clicking one member selects them all. */
  let locks: Set<number>[] = o.memory?.locks ?? [];
  const mates = (b: Battalion) => { const g = locks.find((l) => l.has(b.id)); return g ? world.batList.filter((q) => g.has(q.id) && q.count) : [b]; };
  function select(bs: Battalion[], add = false) {
    if (!add) for (const b of world.batList) b.selected = false;
    for (const b of bs) b.selected = true;
  }
  const toggle = (b: Battalion) => { const on = !b.selected; for (const q of mates(b)) q.selected = on; };
  function setStance(s: Stance) { for (const b of selected()) b.stance = s; }
  /** Commands for the selection: the button lights up when everybody does it. */
  const every = (f: (b: Battalion) => boolean) => { const l = selected(); return l.length > 0 && l.every(f); };
  const guard = () => setStance(every((b) => b.stance === 'hold') ? 'aggressive' : 'hold');
  const skirmish = () => { const on = !every((b) => b.stance === 'skirmish' || !UNIT_STATS[b.type].ranged); for (const b of selected()) if (UNIT_STATS[b.type].ranged) b.stance = on ? 'skirmish' : 'aggressive'; };
  const run = () => { const on = !every((b) => b.run); for (const b of selected()) b.run = on && b.wind > 0.05; };
  const loose = () => { const on = !every((b) => b.loose); for (const b of selected()) b.loose = on; };
  const fire = () => { const on = !every((b) => b.fire); for (const b of selected()) b.fire = on; };
  const halt = () => { for (const b of selected()) world.orderHalt(b); };
  const lock = () => {
    const l = selected(), g = locks.find((q) => l.length > 0 && l.every((b) => q.has(b.id)));
    if (g) locks = locks.filter((q) => q !== g);
    else if (l.length > 1) { for (const q of locks) for (const b of l) q.delete(b.id); locks = [...locks.filter((q) => q.size > 1), new Set(l.map((b) => b.id))]; }
  };

  // ---------------------------------------------------------------- bottom bar: battalion cards
  const toolbar = el('div', 'toolbar', bottom);
  const lamps: [HTMLButtonElement, (b: Battalion) => boolean][] = [];
  const command = (label: string, key: string, tip: string, fn: () => void, lamp?: (b: Battalion) => boolean) => {
    const b = el('button', '', toolbar, `${label} <kbd>${key}</kbd>`) as HTMLButtonElement;
    b.title = tip;
    b.onclick = () => { fn(); b.blur(); };
    if (lamp) lamps.push([b, lamp]);
    return b;
  };
  command('Halt', '⌫', 'Stop and stand here (Backspace)', halt);
  command('Run', 'R', 'Run or walk. Running tires men out, and tired men fight worse. Double right-click also orders a run', run, (b) => b.run);
  command('Guard', 'G', 'Hold the ordered place: do not chase anybody', guard, (b) => b.stance === 'hold');
  command('Skirmish', 'K', 'Archers and engines back away from anybody who comes close', skirmish, (b) => b.stance === 'skirmish');
  command('Fire at will', 'F', 'Shoot at whatever comes into range. Off: only at what you point out', fire, (b) => b.fire);
  command('Loose', 'L', 'Open order: arrows and stones do less harm, but the line is thinner', loose, (b) => b.loose);
  const lockBtn = command('Lock group', 'Ctrl+G', 'Clicking one of them selects all of them', lock);
  const manBtn = command('Man the walls', 'U', 'Foot and archers go up onto the nearest stretch of wall. Or right-click the wall itself. Any march order brings them down again', () => manWalls());
  command('Battle line', 'J', 'Form a line here: foot in front, archers behind, horse on the wings', () => reform());
  const wider = el('button', '', toolbar, 'Wider ↔') as HTMLButtonElement;
  wider.onclick = () => { for (const b of selected()) { world.setWidth(b, Math.min(b.count, Math.round(b.width * 1.3) + 1)); } };
  const deeper = el('button', '', toolbar, 'Deeper ↕') as HTMLButtonElement;
  deeper.onclick = () => { for (const b of selected()) { world.setWidth(b, Math.max(3, Math.round(b.width / 1.3))); } };
  const allBtn = el('button', '', toolbar, 'Select all <kbd>Ctrl+A</kbd>') as HTMLButtonElement;
  /** Held down: show where every unit has been ordered to stand. */
  let showPlaces = false, placesAt = 0;
  const placeBtn = el('button', '', toolbar, 'Placement <kbd>Space</kbd>') as HTMLButtonElement;
  placeBtn.title = 'Hold to see where every unit is ordered to stand and which way it will face';
  placeBtn.onmousedown = () => { showPlaces = true; };
  on(window, 'mouseup', () => { showPlaces = false; });
  on(window, 'blur', () => { showPlaces = false; });
  const foundBtn = el('button', '', toolbar, `Found base <kbd>T</kbd>`) as HTMLButtonElement;
  const rallyBtn = el('button', '', toolbar, 'Rally point <kbd>O</kbd>') as HTMLButtonElement;
  if (!econ) { foundBtn.remove(); rallyBtn.remove(); }
  rallyBtn.title = 'Click, then click the ground: new battalions march there. Shift+O or right-click the button clears it.';
  let placingRally = false;
  rallyBtn.onclick = () => { placingRally = !placingRally; rallyBtn.classList.toggle('armed', placingRally); };
  rallyBtn.oncontextmenu = (e) => { e.preventDefault(); world.setRally(0, null); };
  foundBtn.onclick = () => foundBase();
  const selectAll = () => select(world.teamBattalions(0).filter((b) => !b.forming));
  allBtn.onclick = selectAll;
  const cards = el('div', 'cards', bottom);
  dom.push(toolbar, cards);
  let cardKey = '';
  const cardEls = new Map<number, { root: HTMLElement; count: HTMLElement; fill: HTMLElement; rank: HTMLElement; wind: HTMLElement; grp: HTMLElement; heart: HTMLElement; kit: HTMLElement; state: string }>();
  const stars = (n: number) => '★'.repeat(n);
  let lastClick = { id: -1, t: 0 }, anchor = -1;
  const groupOf = (b: Battalion) => { const n = groups.findIndex((g) => g.includes(b.id)); return `${n > 0 ? n : ''}${locks.some((l) => l.has(b.id)) ? '⛓' : ''}`; };
  function refreshCards() {
    const mine = world.teamBattalions(0).filter((b) => !o.cardFilter || o.cardFilter(b)).sort((a, b) => a.type - b.type || a.num - b.num);
    const key = mine.map((b) => b.id).join(',');
    if (key !== cardKey) {
      cardKey = key;
      cards.innerHTML = '';
      cardEls.clear();
      for (const b of mine) {
        const root = el('div', 'card', cards);
        el('div', 'card-icon', root, UNIT_ICONS[b.type]);
        const count = el('div', 'card-count', root);
        const bar = el('div', 'card-bar', root);
        const fill = el('div', 'card-fill', bar);
        const rank = el('div', 'card-rank', root), wind = el('div', 'card-wind', root), grp = el('div', 'card-grp', root);
        const heart = el('div', 'card-heart', root), kit = el('div', 'card-kit', root);
        root.title = UNIT_SHORT[b.type];
        root.onmousedown = (e) => {
          e.stopPropagation();
          const now = performance.now();
          if (lastClick.id === b.id && now - lastClick.t < 350) cam.lookAt(b.cx, b.cz);
          lastClick = { id: b.id, t: now };
          if (e.ctrlKey) toggle(b);
          else if (e.shiftKey && anchor >= 0) {
            // everything between the last clicked card and this one
            const ids = mine.map((q) => q.id), i = ids.indexOf(anchor), j = ids.indexOf(b.id);
            if (i >= 0) select(ids.slice(Math.min(i, j), Math.max(i, j) + 1).map((id) => world.bats[id]).filter((q): q is Battalion => !!q), true);
          } else select(mates(b));
          if (!e.shiftKey) anchor = b.id;
        };
        cardEls.set(b.id, { root, count, fill, rank, wind, grp, heart, kit, state: '' });
      }
    }
    for (const b of mine) {
      const c = cardEls.get(b.id);
      if (!c) continue;
      // only touch the DOM when something changed (hundreds of cards in big games)
      const state = `${b.gear}${b.aloft ? 'u' : ''}${b.selected ? 1 : 0}${b.forming ? 1 : 0}${b.engageBat >= 0 || b.engageBld >= 0 ? 1 : 0}|${b.count}|${b.rank}|${Math.round(b.wind * 12)}|${groupOf(b)}|${world.nerve ? `${Math.round(b.morale * 24)}${b.broken ? 'b' : ''}${b.leaving ? 'l' : ''}` : ''}`;
      if (c.state === state) continue;
      c.state = state;
      c.root.classList.toggle('selected', b.selected);
      c.root.classList.toggle('forming', b.forming);
      c.root.classList.toggle('fighting', b.engageBat >= 0 || b.engageBld >= 0);
      c.count.textContent = String(b.count);
      c.rank.textContent = stars(b.rank);
      c.kit.textContent = b.gear ? GEAR_ICONS[b.gear] : b.aloft ? '♜' : ''; c.kit.title = b.gear ? GEAR_NAMES[b.gear] : 'On the wall';
      c.root.title = `${b.count} of ${world.batSize(b.type)} ${UNIT_NAMES[b.type].toLowerCase()} · ${RANK_NAMES[b.rank]} · ${b.kills} kills${b.gear ? ` · ${GEAR_NAMES[b.gear].toLowerCase()}` : ''}${world.nerve ? ` · ${b.broken ? 'running' : mood(b.morale)}` : ''}`;
      c.wind.style.width = `${b.wind * 100}%`; c.wind.classList.toggle('low', b.wind < 0.3);
      c.grp.textContent = groupOf(b);
      if (world.nerve) {
        c.heart.style.width = `${b.morale * 100}%`; c.heart.classList.toggle('mid', b.morale < 0.55); c.heart.classList.toggle('low', b.morale < 0.3);
        c.root.classList.toggle('broken', b.broken);
      }
      c.fill.style.width = `${Math.min(100, (b.count / world.batSize(b.type)) * 100)}%`;
    }
    const sel = selected();
    manBtn.classList.toggle('hidden', !world.ring || world.ring.team !== 0 || world.ring.gaps > WALL_PARTS / 2);
    for (const [btn, on] of lamps) btn.classList.toggle('active', sel.length > 0 && sel.every(on));
    lockBtn.classList.toggle('active', sel.length > 0 && locks.some((l) => sel.every((b) => l.has(b.id))));
  }

  // ---------------------------------------------------------------- floating battalion labels
  const labelLayer = el('div', 'labels', document.body);
  dom.push(labelLayer);
  const labels = new Map<number, HTMLElement>();
  function updateLabels() {
    const seen = new Set<number>();
    for (const b of world.batList) {
      if (b.team !== 0 || !b.count) continue;
      if (cam.dist > 260 && !b.selected) continue;
      seen.add(b.id);
      let l = labels.get(b.id);
      if (!l) { l = el('div', 'blabel', labelLayer); labels.set(b.id, l); }
      const p = view.project(b.cx, topOf(b), b.cz);
      if (!p) { if (l.style.display !== 'none') l.style.display = 'none'; continue; }
      if (l.style.display) l.style.display = '';
      l.style.transform = `translate(${p.x | 0}px, ${p.y | 0}px) translateX(-50%)`;
      const cls = 'blabel' + (b.selected ? ' selected' : '') + (b.forming ? ' forming' : '') + (b.broken ? ' broken' : world.nerve && b.morale < 0.3 ? ' shaky' : '');
      if (l.className !== cls) l.className = cls;
      const txt = `${b.broken ? '⚑' : UNIT_ICONS[b.type]} ${b.count}${b.rank ? ' <span class="rank">' + stars(b.rank) + '</span>' : ''}`;
      if (l.dataset.t !== txt) { l.dataset.t = txt; l.innerHTML = txt; }
    }
    for (const [id, l] of labels) if (!seen.has(id)) { l.remove(); labels.delete(id); }
  }

  // ---------------------------------------------------------------- mouse
  const canvas = view.renderer.domElement;
  const box = el('div', 'selbox hidden', document.body);
  dom.push(box);
  let leftDown: { x: number; y: number } | null = null;
  let rightDown: { x: number; y: number; gx: number; gz: number } | null = null;
  let rightCur: { gx: number; gz: number } | null = null;
  let ctrl = false, alt = false, shift = false;
  let cursor = { x: 0, y: 0 }, inView = false, edgeT = 0, lastFrame = 0;
  let lastLeft = { t: 0, id: -1 }, lastRight = { t: 0, x: 0, y: 0 };
  /** What the mouse is over. */
  let over: Hit = {};
  /** The battalion under a screen point (its ranks, or its banner), or an enemy building. */
  type Hit = { bat?: Battalion; bld?: Building; /** Where on the town wall. */ wall?: number; house?: Obstacle };
  /** Which way along the ring the wall under a screen point lies, judged by the wall as drawn. */
  function wallAt(x: number, y: number): { k: number; a: number } | null {
    const r = world.ring;
    if (!r) return null;
    let best: { k: number; a: number } | null = null, deep = Infinity;
    const cp = view.camera.position;
    for (let i = 0; i < WALL_PARTS * 3; i++) {
      const a = (i / (WALL_PARTS * 3)) * Math.PI * 2, k = r.index(a);
      if (!r.parts[k].alive) continue;
      const half = Math.PI / (WALL_PARTS * 3), at = (q: number, h: number) => { const p = r.point(q, r.poly(q)); return view.project(p.x, view.heightAt(p.x, p.z) + h, p.z); };
      const p0 = at(a - half, 0), p1 = at(a + half, 0), q0 = at(a - half, 7.6), q1 = at(a + half, 7.6);
      if (!p0 || !p1 || !q0 || !q1) continue;
      const lo = Math.min(p0.x, p1.x) - 1, hi = Math.max(p0.x, p1.x) + 1, t = (x - p0.x) / (p1.x - p0.x || 1e-6);
      // from afar the wall is a thin line: be generous
      const slack = Math.max(3, 11 - Math.abs(p0.y - q0.y) / 2);
      let hit = false;
      if (hi - lo > 4) hit = x >= lo && x <= hi && y <= p0.y + (p1.y - p0.y) * t + slack && y >= q0.y + (q1.y - q0.y) * t - slack;
      else hit = Math.abs(x - p0.x) < 7 && y <= Math.max(p0.y, p1.y) && y >= Math.min(q0.y, q1.y); // seen end on
      if (!hit) continue;
      const p = r.point(a, r.r), d = Math.hypot(p.x - cp.x, p.z - cp.z);
      if (d < deep) { deep = d; best = { k, a }; }
    }
    return best;
  }
  function under(x: number, y: number): Hit {
    let best: Battalion | undefined, bd = Infinity;
    if (cam.dist < 420) for (const b of world.batList) {
      if (!b.count || b.forming) continue;
      const p = view.project(b.cx, topOf(b), b.cz);
      if (!p) continue;
      const d = Math.hypot(p.x - x, (p.y + 8 - y) * 1.2);
      if (d < 20 && d < bd) { bd = d; best = b; }
    }
    if (best) return { bat: best };
    const on = wallAt(x, y);
    if (on) {
      const r = world.ring!, up = world.batList.find((b) => b.aloft && b.count && Math.abs(wrapAngle(b.wa - on.a)) * r.r < b.frontage / 2 + 1);
      return { wall: on.a, bld: r.team !== 0 ? r.parts[on.k] as Building : undefined, bat: up };
    }
    const g = view.pick(x, y);
    if (!g) return {};
    bd = Math.max(1.5, cam.dist * 0.012);
    for (const b of world.batList) {
      if (!b.count || b.forming || b.aloft) continue;
      const dx = g.x - b.cx, dz = g.z - b.cz, d = Math.max(Math.abs(dx * b.dx + dz * b.dz) - b.depth / 2, Math.abs(-dx * b.dz + dz * b.dx) - b.frontage / 2);
      if (d < bd) { bd = d; best = b; }
    }
    if (best) return { bat: best };
    let bld: Building | undefined, d0 = 2 + cam.dist * 0.01;
    for (const b of world.buildings) if (b.alive && b.team !== 0 && b.type < BT.Wall) { const d = Math.hypot(b.x - g.x, b.z - g.z) - (b.type === BT.Wall ? 9 : BUILDING_STATS[b.type].radius); if (d < d0) { d0 = d; bld = b; } }
    if (bld) return { bld };
    if (world.spare) return {};
    const house = world.obstacles.find((q) => q.tough && q.hp > 0 && q.built > 0 && (q.team ?? world.townTeam) !== 0 && Math.hypot(q.x - g.x, q.z - g.z) < Math.max(1.7, q.radius));
    return house ? { house } : {};
  }
  const tip = el('div', 'unittip hidden', document.body);
  dom.push(tip);
  const doing = (b: Battalion) => b.broken ? (b.lost ? 'running from the field' : 'broken and running') : b.leaving ? 'falling back' : b.melee >= 0 ? (b.aloft ? 'fighting on the wall' : b.climb > 0 ? 'fighting for the top of the ladders' : 'fighting hand to hand') : b.climb > 0 && !b.aloft ? 'climbing' : b.raze ? 'burning a house' : b.gear && b.moving ? `bringing up the ${GEAR_NAMES[b.gear].toLowerCase()}` : b.engageBat >= 0 && UNIT_STATS[b.type].ranged ? 'shooting' : b.engageBld >= 0 ? 'attacking a building' : b.target >= 0 ? 'going in to attack' : b.moving ? (b.run ? 'running' : 'marching') : b.aloft ? 'on the wall' : b.stance === 'hold' ? 'on guard' : 'standing by';
  const breath = (b: Battalion) => (b.wind > 0.8 ? 'fresh' : b.wind > 0.5 ? 'warmed up' : b.wind >= 0.3 ? 'winded' : 'exhausted');
  let hoverAt = 0;
  function hover() {
    const now = performance.now();
    if (now < hoverAt) return;
    hoverAt = now + 60;
    over = inView && active() && !leftDown && !rightDown ? under(cursor.x, cursor.y) : {};
    const { bat, bld, wall, house } = over, foe = (bat && bat.team !== 0) || bld || house, armed = selected().length > 0;
    const cur = foe && armed ? 'crosshair' : bat?.team === 0 || (wall !== undefined && armed) ? 'pointer' : 'default';
    if (canvas.style.cursor !== cur) canvas.style.cursor = cur;
    const t = bat ? `<b>${UNIT_NAMES[bat.type]}</b>${bat.rank ? ' ' + stars(bat.rank) : ''}<br>${bat.count} men · ${bat.kills} kills<br>${doing(bat)}${bat.team === 0 ? ' · ' + breath(bat) : ''}${world.nerve && !bat.broken ? `<br>morale: ${mood(bat.morale)}` : ''}`
      : bld ? `<b>${BUILDING_STATS[bld.type].name}</b><br>${Math.round((bld.hp / bld.maxHp) * 100)}% standing${bld.type === BT.Wall ? '<br>stones break it, ladders and towers go over it' : bld.type === BT.Gate ? '<br>a ram is quickest' : ''}`
      : house ? `<b>${HOUSES[house.kind] ?? 'House'}</b><br>${Math.round(house.hp * 100)}% standing${house.fire > 0.1 ? ' · on fire' : ''}<br>right-click to burn it down`
      : wall !== undefined && armed ? '<b>Our wall</b><br>right-click to man it' : '';
    tip.classList.toggle('hidden', !t);
    if (!t) return;
    if (tip.innerHTML !== t) tip.innerHTML = t;
    tip.style.transform = `translate(${Math.min(innerWidth - 210, cursor.x + 18)}px, ${Math.min(innerHeight - 80, cursor.y + 20)}px)`;
  }
  let gone = true;
  on(document.documentElement, 'mouseleave', () => { inView = false; gone = true; });
  on(window, 'mousemove', () => { gone = false; });
  on(canvas, 'contextmenu', (e) => e.preventDefault());
  on(canvas, 'mousedown', (e) => {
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
  on(window, 'mousemove', (e) => {
    ctrl = e.ctrlKey; alt = e.altKey; shift = e.shiftKey;
    cursor = { x: e.clientX, y: e.clientY }; inView = e.target === canvas;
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
  on(window, 'mouseup', (e) => {
    if (e.button === 0 && leftDown) {
      if (!box.classList.contains('hidden')) {
        const x0 = Math.min(e.clientX, leftDown.x), x1 = Math.max(e.clientX, leftDown.x);
        const y0 = Math.min(e.clientY, leftDown.y), y1 = Math.max(e.clientY, leftDown.y);
        const hit = world.teamBattalions(0).filter((b) => {
          const p = view.project(b.cx, view.heightAt(b.cx, b.cz), b.cz);
          const q = view.project(b.cx, topOf(b), b.cz);
          return [p, q].some((r) => r && r.x >= x0 && r.x <= x1 && r.y >= y0 && r.y <= y1);
        });
        select(hit.flatMap(mates), e.shiftKey || e.ctrlKey);
        box.classList.add('hidden');
      } else if (e.target === canvas) {
        const b = under(e.clientX, e.clientY).bat, now = performance.now();
        if (b?.team === 0) {
          // a second click takes every unit of that kind in view
          if (lastLeft.id === b.id && now - lastLeft.t < 350) select(world.teamBattalions(0).filter((q) => q.type === b.type && !q.forming && onScreen(q)), true);
          else if (e.shiftKey || e.ctrlKey) toggle(b); else select(mates(b));
          lastLeft = { id: b.id, t: now };
        } else if (!e.shiftKey && !e.ctrlKey) select([]);
      }
      leftDown = null;
    }
    if (e.button === 2 && rightDown) {
      const sel = selected(), now = performance.now();
      if (sel.length) {
        const twice = now - lastRight.t < 380 && Math.hypot(e.clientX - lastRight.x, e.clientY - lastRight.y) < 14;
        const t = rightCur ? {} : under(e.clientX, e.clientY);
        if (rightCur) {
          if (e.altKey) world.orderGroupMove(sel, rightDown.gx, rightDown.gz, e.ctrlKey, { x: rightCur.gx - rightDown.gx, z: rightCur.gz - rightDown.gz });
          else if (isMixed(sel) && !e.shiftKey) formArmyAlong(world, sel, rightDown.gx, rightDown.gz, rightCur.gx, rightCur.gz, e.ctrlKey);
          else world.orderLine(sel, rightDown.gx, rightDown.gz, rightCur.gx, rightCur.gz, e.ctrlKey);
        } else if (twice) { /* the same order again, at the double */ } else if (t.wall !== undefined) toWall(sel, t);
        else if (t.bat && t.bat.team !== 0) for (const b of sel) world.orderAttack(b, t.bat);
        else if (t.bld) for (const b of sel) world.orderAttackBuilding(b, t.bld);
        else if (t.house) for (const b of sel) world.orderRaze(b, t.house);
        else world.orderGroupMove(sel, rightDown.gx, rightDown.gz, e.ctrlKey);
        for (const b of sel) b.run = twice && b.wind > 0.05;
        if (!rightCur) flash.push({ x: rightDown.gx, z: rightDown.gz, t: now, foe: !!t.bld || !!t.house || (!!t.bat && t.bat.team !== 0) });
        lastRight = { t: now, x: e.clientX, y: e.clientY };
      }
      rightDown = null; rightCur = null;
    }
  });

  /** Up onto our own wall around `a`, side by side. Returns how many can go. */
  function post(bs: Battalion[], a: number) {
    const r = world.ring!, up = bs.filter(climbs), w = (b: Battalion) => Math.ceil(b.count / 3) * 1.15 + 3, all = up.reduce((q, b) => q + w(b), 0);
    const off = (b: Battalion) => wrapAngle((b.aloft ? b.wa : r.angle(b.cx, b.cz)) - a);
    let at = a - all / 2 / r.r;
    for (const b of up.sort((p, q) => off(p) - off(q))) { world.orderPost(b, at + w(b) / 2 / r.r); at += w(b) / r.r; }
    return up.length;
  }
  function manWalls() {
    const r = world.ring, sel = selected();
    if (!r || r.team !== 0 || !sel.length) return;
    // everybody to the stretch nearest to him, neighbours beside each other
    const left = new Set(sel.filter(climbs)), at = (b: Battalion) => (b.aloft ? b.wa : r.angle(b.cx, b.cz));
    if (!left.size) { o.hint?.('Only foot and archers can go up on the walls.'); return; }
    while (left.size) { const b = [...left][0], a = at(b), g = [...left].filter((q) => Math.abs(wrapAngle(at(q) - a)) < 0.5); for (const q of g) left.delete(q); post(g, a); }
  }
  /** Right click on a wall: man it if it is ours, else get over it, through it, or shoot at whoever is on it. */
  function toWall(sel: Battalion[], t: Hit) {
    const r = world.ring!, a = t.wall!;
    if (r.team === 0 || r.open) { if (!post(sel, a)) o.hint?.('Only foot and archers can go up on the walls.'); return; }
    const gate = t.bld?.type === BT.Gate;
    let stuck = 0;
    for (const b of sel) {
      const st = UNIT_STATS[b.type];
      if (st.ranged && b.type !== UT.Siege && t.bat && t.bat.team !== 0) { world.orderAttack(b, t.bat); continue; }
      if (b.aloft) { world.orderPost(b, a); continue; }
      if (!t.bld) continue;
      if (!gate && b.type !== UT.Siege && (!climbs(b) || st.ranged || ((b.gear === Gear.None || b.gear === Gear.Ram) && !r.docks.some((d) => d.team === 0)))) { stuck++; continue; }
      world.orderAttackBuilding(b, t.bld);
    }
    if (stuck) o.hint?.(stuck === sel.length ? 'They have nothing to climb with. Ladders and towers are built while besieging; any foot can break down a gate.' : 'Those without ladders stay where they are.');
  }

  const onScreen = (b: Battalion) => { const p = view.project(b.cx, view.heightAt(b.cx, b.cz), b.cz); return !!p && p.x > 0 && p.y > 0 && p.x < innerWidth && p.y < innerHeight; };
  /** Rings that close on the spot an order was given. */
  const flash: { x: number; z: number; t: number; foe: boolean }[] = [];

  // ---------------------------------------------------------------- keys
  on(window, 'keydown', (e) => {
    if (/^(INPUT|SELECT|TEXTAREA)$/.test((e.target as HTMLElement).tagName ?? '') && (e.target as HTMLInputElement).type !== 'range') return;
    ctrl = e.ctrlKey; alt = e.altKey;
    if (e.key === 'Alt') e.preventDefault();
    const k = e.key.toLowerCase();
    if (k === ' ') { e.preventDefault(); showPlaces = true; }
    if (k === 'a' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); selectAll(); }
    if (k === 'g') { if (e.ctrlKey) { e.preventDefault(); lock(); } else guard(); }
    if (k === 'k') skirmish();
    if (k === 'backspace') { e.preventDefault(); halt(); }
    if (k === 'r' && !e.ctrlKey) run();
    if (k === 'l' && !e.ctrlKey) loose();
    if (k === 'f' && !e.ctrlKey) fire();
    if (k === 'escape') { select([]); placingRally = false; rallyBtn.classList.remove('armed'); }
    if (k === 'j') reform();
    if (k === 'u' && !e.ctrlKey) manWalls();
    if (econ && k === 't') foundBase();
    if (econ && k === 'o' && !e.ctrlKey) { if (e.shiftKey) world.setRally(0, null); else setRally(); }
    if (k === 'v') view.setStyle(view.style === 'lowpoly' ? 'voxel' : 'lowpoly');
    if (k === 'b') view.setShadows(!view.shadows);
    const digit = /^Digit([1-9])$/.exec(e.code)?.[1] ?? (/^[1-9]$/.test(k) ? k : null);
    if (digit) {
      const n = Number(digit);
      if (e.ctrlKey) { e.preventDefault(); const ids = selected().map((b) => b.id); for (const g of groups) for (const id of ids) { const i = g.indexOf(id); if (i >= 0) g.splice(i, 1); } groups[n] = ids; }
      else {
        const bs = groups[n].map((id) => world.bats[id]).filter((b): b is Battalion => !!b && b.alive);
        select(bs, e.shiftKey);
        if (bs.length && e.repeat === false && (performance.now() - lastGroupKey.t < 350) && lastGroupKey.n === n) {
          cam.lookAt(bs[0].cx, bs[0].cz);
        }
        lastGroupKey = { n, t: performance.now() };
      }
    }
  });
  on(window, 'keyup', (e) => {
    ctrl = e.ctrlKey; alt = e.altKey;
    if (e.key === ' ') { e.preventDefault(); showPlaces = false; } // or it would press the last clicked button
  });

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

  let lastGroupKey = { n: -1, t: 0 };

  // ---------------------------------------------------------------- overlay drawing
  const ORDER_COL = 0x9fe07a, ATTACK_COL = 0xff8a5c, STAND_COL = 0xfff2a8;
  /** Every unit's ordered place: one mark per man, the outline, and a line from the unit to it. */
  function drawPlaces() {
    const fresh = performance.now() > placesAt; // the marks only change with orders and losses
    if (fresh) { placesAt = performance.now() + 120; marks.begin(); }
    for (const b of world.teamBattalions(0)) {
      if (b.forming || !b.count) continue;
      const sp = b.spacing, w = Math.min(b.wide || b.width, b.count), away = Math.hypot(b.ox - b.ax, b.oz - b.az) > 3;
      const col = !away ? STAND_COL : b.mode === 'attack' ? ATTACK_COL : ORDER_COL;
      if (fresh) marks.formation(b.ox, b.oz, b.odx, b.odz, b.count, w, sp, col);
      // the front rank stands on the ordered point, so the outline starts half a step ahead of it
      lines.footprint(b.ox + b.odx * sp / 2, b.oz + b.odz * sp / 2, b.odx, b.odz, w * sp, Math.ceil(b.count / w) * sp, b.selected ? 0xffffff : col);
      if (away) lines.arrow(b.ax, b.az, b.ox, b.oz, col, 4);
    }
    if (fresh) marks.end();
    marks.mesh.visible = marks.mesh.count > 0;
  }
  /** Where a group moved as it stands would end up, for the preview. */
  function groupPlan(g: Battalion[], x: number, z: number, dx: number, dz: number) {
    const l = Math.hypot(dx, dz) || 1, nx = dx / l, nz = dz / l;
    let gx = 0, gz = 0, fx = 0, fz = 0;
    for (const b of g) { gx += b.ax / g.length; gz += b.az / g.length; fx += b.dx; fz += b.dz; }
    const a = Math.atan2(nx, nz) - Math.atan2(fx, fz), c = Math.cos(a), s = Math.sin(a);
    return g.map((b) => { const ox = b.ax - gx, oz = b.az - gz; return { b, x: x + ox * c + oz * s, z: z - ox * s + oz * c, fx: nx, fz: nz, width: Math.min(b.width, b.count), back: 0 }; });
  }
  function drawOverlay() {
    lines.begin();
    hover();
    const now = performance.now();
    while (flash.length && now - flash[0].t > 500) flash.shift();
    for (const f of flash) lines.circle(f.x, f.z, (1 - (now - f.t) / 500) * cam.dist * 0.03 + 0.4, f.foe ? ATTACK_COL : ORDER_COL);
    if (over.house) lines.circle(over.house.x, over.house.z, over.house.radius + 1.2, ATTACK_COL);
    if (over.bat && !over.bat.selected) { const b = over.bat, sp = b.spacing; lines.footprint(b.ax + b.dx * sp / 2, b.az + b.dz * sp / 2, b.dx, b.dz, b.frontage, b.depth, b.team === 0 ? 0xffffff : ATTACK_COL); }
    if (over.bld) lines.circle(over.bld.x, over.bld.z, over.bld.type >= BT.Wall ? 8 : BUILDING_STATS[over.bld.type].radius + 1, ATTACK_COL);
    const sel = selected();
    if (!active()) showPlaces = false;
    const drawing = !!(rightDown && rightCur && sel.length);
    if (showPlaces) drawPlaces(); else if (!drawing) { marks.hide(); placesAt = 0; }
    if (!showPlaces) for (const b of sel) {
      const sp = b.spacing, w = Math.min(b.width, b.count), rows = Math.ceil(b.count / w);
      if (b.mode !== 'idle' && (!o.orderFilter || o.orderFilter(b))) {
        const col = b.mode === 'attack' ? ATTACK_COL : ORDER_COL;
        lines.footprint(b.tx, b.tz, b.dx, b.dz, w * sp, rows * sp, col);
        lines.seg(b.ax, b.az, b.tx, b.tz, col);
      } else lines.footprint(b.ax, b.az, b.dx, b.dz, w * sp, rows * sp, 0xfff2a8);
    }
    if (rightDown && rightCur && sel.length) {
      const col = ctrl ? ATTACK_COL : 0xffffff;
      lines.seg(rightDown.gx, rightDown.gz, rightCur.gx, rightCur.gz, col);
      if (!showPlaces) marks.begin();
      const plan = alt ? groupPlan(sel, rightDown.gx, rightDown.gz, rightCur.gx - rightDown.gx, rightCur.gz - rightDown.gz) : isMixed(sel) && !shift
        ? planArmyAlong(world, sel, rightDown.gx, rightDown.gz, rightCur.gx, rightCur.gz)
        : planLine(sel, rightDown.gx, rightDown.gz, rightCur.gx, rightCur.gz);
      for (const p of plan) {
        const sp = p.b.spacing, rows = Math.ceil(p.b.count / p.width);
        lines.footprint(p.x + p.fx * sp / 2, p.z + p.fz * sp / 2, p.fx, p.fz, p.width * sp, rows * sp, col);
        if (!showPlaces) marks.formation(p.x, p.z, p.fx, p.fz, p.b.count, p.width, sp, ctrl ? ATTACK_COL : 0xffffff);
      }
      if (!showPlaces) marks.end();
    }
    if (econ) lines.circle(me.rallyX, me.rallyZ, 6, TEAM_COLORS[0]);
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
    if (econ) for (const site of world.sites) if (site.owner < 0) { lines.circle(site.x, site.z, 40, 0xffffff); lines.circle(site.x, site.z, 38, 0xffffff); }
    lines.end();
  }

  return {
    selected, select, drawOverlay,
    edge() {
      // the mouse resting against the edge of the window pushes the camera
      const now = performance.now(), dt = now - lastFrame, M = 3;
      lastFrame = now;
      const x = cursor.x <= M ? -1 : cursor.x >= innerWidth - 1 - M ? 1 : 0, z = cursor.y <= M ? -1 : cursor.y >= innerHeight - 1 - M ? 1 : 0;
      if ((!x && !z) || !document.hasFocus() || !active() || gone || leftDown) { edgeT = 0; return { x: 0, z: 0 }; }
      edgeT += Math.min(dt, 100);
      return edgeT > 180 ? { x, z } : { x: 0, z: 0 };
    },
    update() { updateLabels(); refreshCards(); if (econ) refreshFoundBtn(); },
    dispose() {
      abort.abort();
      if (o.memory) o.memory.locks = locks;
      for (const d of dom) d.remove();
      view.overlay.remove(lines.mesh);
      lines.mesh.geometry.dispose();
      view.overlay.remove(marks.mesh);
      marks.dispose();
    },
  };
}
