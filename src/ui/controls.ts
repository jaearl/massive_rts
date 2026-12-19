// Battlefield controls: selection, battalion cards and labels, formation dragging, hotkeys and the order overlay.
// Everything is local to this player (team 0). Used by the main game and by the campaign prototypes.
import { BUILDING_STATS, FOUND_COST, RANK_NAMES, TEAM_COLORS, UNIT_ICONS, UNIT_NAMES, UNIT_SHORT } from '../core/config';
import { Battalion, Sim, Stance, planLine } from '../core/sim';
import { centroid, formArmy, formArmyAlong, isMixed, planArmyAlong } from '../core/tactics';
import { bannerTop } from '../render/effects';
import { LineBatch, SlotMarks } from '../render/overlay';
import type { Scene3D } from '../render/scene3d';
import type { RTSCamera } from './camera';
import { el } from './hud';

export interface ControlOptions {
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
}

export interface Controls {
  selected(): Battalion[];
  select(bs: Battalion[], add?: boolean): void;
  /** Draw order lines and formation previews. Call before view.render. */
  drawOverlay(): void;
  /** Refresh labels, cards and buttons. Call after view.render. */
  update(): void;
  /** Remove all DOM, listeners and the overlay mesh. */
  dispose(): void;
}

export function battleControls(o: ControlOptions): Controls {
  const { world, view, cam, bottom } = o;
  const econ = o.econ ?? true, active = o.active ?? (() => true);
  const me = world.teams[0];
  const dom: HTMLElement[] = [];
  const abort = new AbortController();
  function on<K extends keyof WindowEventMap>(t: Window | HTMLElement, type: K, fn: (e: WindowEventMap[K]) => void) {
    t.addEventListener(type, (e) => { if (active()) fn(e as WindowEventMap[K]); }, { signal: abort.signal });
  }
  const lines = new LineBatch((x, z) => view.heightAt(x, z));
  view.overlay.add(lines.mesh);
  const marks = new SlotMarks((x, z) => view.heightAt(x, z));
  view.overlay.add(marks.mesh);

  // ---------------------------------------------------------------- selection
  const selected = () => world.batList.filter((b) => b.selected && b.team === 0 && b.count);
  const groups: number[][] = Array.from({ length: 10 }, () => []);
  function select(bs: Battalion[], add = false) {
    if (!add) for (const b of world.batList) b.selected = false;
    for (const b of bs) b.selected = true;
  }
  function setStance(s: Stance) { for (const b of selected()) b.stance = s; }

  // ---------------------------------------------------------------- bottom bar: battalion cards
  const toolbar = el('div', 'toolbar', bottom);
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
  const allBtn = el('button', '', toolbar, 'Select all <kbd>Ctrl+A</kbd>') as HTMLButtonElement;
  /** Held down: show where every unit has been ordered to stand. */
  let showPlaces = false, placesAt = 0;
  const placeBtn = el('button', '', toolbar, 'Placement <kbd>Space</kbd>') as HTMLButtonElement;
  placeBtn.title = 'Hold to see where every unit is ordered to stand and which way it will face';
  placeBtn.onmousedown = () => { showPlaces = true; };
  on(window, 'mouseup', () => { showPlaces = false; });
  on(window, 'blur', () => { showPlaces = false; });
  const foundBtn = el('button', '', toolbar, `Found base <kbd>T</kbd>`) as HTMLButtonElement;
  const rallyBtn = el('button', '', toolbar, 'Rally point <kbd>R</kbd>') as HTMLButtonElement;
  if (!econ) { foundBtn.remove(); rallyBtn.remove(); }
  rallyBtn.title = 'Click, then click the ground: new battalions march there. Shift+R or right-click the button clears it.';
  let placingRally = false;
  rallyBtn.onclick = () => { placingRally = !placingRally; rallyBtn.classList.toggle('armed', placingRally); };
  rallyBtn.oncontextmenu = (e) => { e.preventDefault(); world.setRally(0, null); };
  foundBtn.onclick = () => foundBase();
  const selectAll = () => select(world.teamBattalions(0).filter((b) => !b.forming));
  allBtn.onclick = selectAll;
  const cards = el('div', 'cards', bottom);
  dom.push(toolbar, cards);
  let cardKey = '';
  const cardEls = new Map<number, { root: HTMLElement; count: HTMLElement; fill: HTMLElement; rank: HTMLElement; state: string }>();
  const stars = (n: number) => '★'.repeat(n);
  let lastClick = { id: -1, t: 0 };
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
  dom.push(box);
  let leftDown: { x: number; y: number } | null = null;
  let rightDown: { x: number; y: number; gx: number; gz: number } | null = null;
  let rightCur: { gx: number; gz: number } | null = null;
  let ctrl = false, alt = false;
  let cursor = { x: 0, y: 0 };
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
  on(window, 'mouseup', (e) => {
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
  on(window, 'keydown', (e) => {
    if (/^(INPUT|SELECT|TEXTAREA)$/.test((e.target as HTMLElement).tagName ?? '') && (e.target as HTMLInputElement).type !== 'range') return;
    ctrl = e.ctrlKey; alt = e.altKey;
    if (e.key === 'Alt') e.preventDefault();
    const k = e.key.toLowerCase();
    if (k === ' ') { e.preventDefault(); showPlaces = true; }
    if (k === 'a' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); selectAll(); }
    if (k === 'g') setStance('aggressive');
    if (k === 'h') setStance('hold');
    if (k === 'k') setStance('skirmish');
    if (k === 'escape') { select([]); placingRally = false; rallyBtn.classList.remove('armed'); }
    if (k === 'f') reform();
    if (econ && k === 't') foundBase();
    if (econ && k === 'r' && !e.ctrlKey) { if (e.shiftKey) world.setRally(0, null); else setRally(); }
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
      const sp = b.spacing, w = Math.min(b.width, b.count), away = Math.hypot(b.ox - b.ax, b.oz - b.az) > 3;
      const col = !away ? STAND_COL : b.mode === 'attack' ? ATTACK_COL : ORDER_COL;
      if (fresh) marks.formation(b.ox, b.oz, b.odx, b.odz, b.count, w, sp, col);
      // the front rank stands on the ordered point, so the outline starts half a step ahead of it
      lines.footprint(b.ox + b.odx * sp / 2, b.oz + b.odz * sp / 2, b.odx, b.odz, w * sp, Math.ceil(b.count / w) * sp, b.selected ? 0xffffff : col);
      if (away) lines.arrow(b.ax, b.az, b.ox, b.oz, col, 4);
    }
    if (fresh) marks.end();
    marks.mesh.visible = marks.mesh.count > 0;
  }
  function drawOverlay() {
    lines.begin();
    const sel = selected();
    if (!active()) showPlaces = false;
    if (showPlaces) drawPlaces(); else { marks.hide(); placesAt = 0; }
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
      const plan = isMixed(sel) && !alt
        ? planArmyAlong(world, sel, rightDown.gx, rightDown.gz, rightCur.gx, rightCur.gz)
        : planLine(sel, rightDown.gx, rightDown.gz, rightCur.gx, rightCur.gz);
      for (const p of plan) {
        const sp = p.b.spacing, rows = Math.ceil(p.b.count / p.width);
        lines.footprint(p.x, p.z, p.fx, p.fz, p.width * sp, rows * sp, col);
      }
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
    update() { updateLabels(); refreshCards(); if (econ) refreshFoundBtn(); },
    dispose() {
      abort.abort();
      for (const d of dom) d.remove();
      view.overlay.remove(lines.mesh);
      lines.mesh.geometry.dispose();
      view.overlay.remove(marks.mesh);
      marks.dispose();
    },
  };
}
