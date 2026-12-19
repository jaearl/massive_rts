import { HALF, MAP_SIZE, TEAM_COLORS, UNIT_ICONS, UNIT_NAMES, UNIT_TYPE_COUNT, UPGRADES } from '../core/config';
import type { Game } from '../core/game';
import type { Sim as World } from '../core/sim';

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parent?: HTMLElement, html = '') {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  if (parent) parent.appendChild(e);
  return e;
}

const hex = (c: number) => '#' + c.toString(16).padStart(6, '0');

export interface HudOptions {
  title: string;
  help: string[];
  onMinimap: (x: number, z: number) => void;
  viewCenter: () => { x: number; z: number; dist: number; fx: number; fz: number };
}

/** Shared top bar, minimap, help box, FPS and game-over screen. */
export class HUD {
  root: HTMLElement;
  private top: HTMLElement;
  private mini: HTMLCanvasElement;
  private miniBg: HTMLCanvasElement;
  private miniTimer = 0;
  private fpsEl: HTMLElement;
  private frames = 0;
  private fpsTime = 0;
  private over: HTMLElement;
  left: HTMLElement;
  bottom: HTMLElement;
  right: HTMLElement;

  private world: World;

  constructor(private game: Game, private opts: HudOptions) {
    this.world = game.sim;
    this.root = el('div', 'hud', document.body);
    this.top = el('div', 'topbar', this.root);
    this.left = el('div', 'panel left', this.root);
    this.right = el('div', 'rightcol', this.root);
    this.bottom = el('div', 'bottombar', this.root);
    const miniWrap = el('div', 'panel minimap', this.right);
    this.mini = el('canvas', '', miniWrap) as HTMLCanvasElement;
    this.mini.width = this.mini.height = 200;
    this.miniBg = this.renderMiniBg();
    const help = el('div', 'panel help', this.right);
    el('div', 'help-title', help, `${opts.title}`);
    for (const h of opts.help) el('div', 'help-line', help, h);
    this.fpsEl = el('div', 'fps', this.root);
    this.over = el('div', 'gameover hidden', this.root);

    const toMap = (e: MouseEvent) => {
      const r = this.mini.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * MAP_SIZE - HALF;
      const z = ((e.clientY - r.top) / r.height) * MAP_SIZE - HALF;
      opts.onMinimap(x, z);
    };
    let down = false;
    this.mini.addEventListener('mousedown', (e) => { down = true; toMap(e); e.stopPropagation(); });
    window.addEventListener('mouseup', () => (down = false));
    this.mini.addEventListener('mousemove', (e) => { if (down) toMap(e); });
  }

  private renderMiniBg() {
    const c = document.createElement('canvas');
    c.width = c.height = 200;
    const g = c.getContext('2d')!;
    const img = g.createImageData(200, 200);
    const t = this.world.terrain;
    for (let j = 0; j < 200; j++) for (let i = 0; i < 200; i++) {
      const x = (i / 200) * MAP_SIZE - HALF, z = (j / 200) * MAP_SIZE - HALF;
      const h = t.height(x, z), f = t.forestAt(x, z);
      const hl = t.height(x - 3, z - 3);
      const shade = 1 + (h - hl) * 0.12;
      let r = 120, gg = 168, b = 78;
      if (f > 0.1) { r = 70; gg = 108; b = 48; }
      r = Math.min(255, r * shade); gg = Math.min(255, gg * shade); b = Math.min(255, b * shade);
      const o = (j * 200 + i) * 4;
      img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = b; img.data[o + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  private drawMini() {
    const g = this.mini.getContext('2d')!;
    const w = this.world;
    g.drawImage(this.miniBg, 0, 0);
    const s = 200 / MAP_SIZE;
    const cols = TEAM_COLORS.map(hex);
    for (const v of w.villages) {
      g.strokeStyle = v.owner >= 0 ? cols[v.owner] : '#fff';
      g.lineWidth = 2;
      g.beginPath(); g.arc((v.x + HALF) * s, (v.z + HALF) * s, 5, 0, Math.PI * 2); g.stroke();
    }
    // expansion sites: dashed ring, solid in the owner's colour once a base stands there
    for (const site of w.sites) {
      g.strokeStyle = site.owner >= 0 ? cols[site.owner] : 'rgba(255,255,255,0.8)';
      g.lineWidth = 1.5;
      g.setLineDash(site.owner >= 0 ? [] : [3, 3]);
      g.beginPath(); g.arc((site.x + HALF) * s, (site.z + HALF) * s, 9, 0, Math.PI * 2); g.stroke();
      g.setLineDash([]);
    }
    for (const b of w.buildings) {
      if (!b.alive) continue;
      g.fillStyle = cols[b.team];
      const r = b.radius * s * 1.6 + 1;
      g.fillRect((b.x + HALF) * s - r, (b.z + HALF) * s - r, r * 2, r * 2);
    }
    // battalions as small oriented blocks (the minimap needs no soldier data)
    for (const b of w.batList) {
      if (!b.count) continue;
      g.fillStyle = b.team === 0 ? (b.selected ? '#fff2a8' : '#9cc4ff') : '#ff9a90';
      g.save();
      g.translate((b.cx + HALF) * s, (b.cz + HALF) * s);
      g.rotate(-Math.atan2(b.dx, b.dz));
      g.fillRect(-b.frontage * s / 2 - 0.5, -b.depth * s / 2 - 0.5, b.frontage * s + 1, b.depth * s + 1);
      g.restore();
    }
    const v = this.opts.viewCenter();
    g.strokeStyle = 'rgba(255,255,255,0.85)';
    g.lineWidth = 1.5;
    const half = v.dist * 0.55 * s;
    g.save();
    g.translate((v.x + HALF) * s, (v.z + HALF) * s);
    g.rotate(Math.atan2(v.fx, -v.fz));
    g.strokeRect(-half * 1.4, -half, half * 2.8, half * 2);
    g.restore();
  }

  update(dt: number) {
    const w = this.world, t = w.teams[0], e = w.teams[1];
    this.frames++;
    this.fpsTime += dt;
    if (this.fpsTime >= 0.5) {
      this.fpsEl.textContent = `${Math.round(this.frames / this.fpsTime)} fps · ${w.unitCount} soldiers · ${w.batList.length} battalions · net ≈ ${(this.game.net.bytesPerSec / 1024).toFixed(1)} KB/s`;
      this.frames = 0; this.fpsTime = 0;
    }
    const mins = Math.floor(w.time / 60), secs = Math.floor(w.time % 60).toString().padStart(2, '0');
    const villages = w.villages.filter((v) => v.owner === 0).length;
    const keep = w.buildings[t.keep], ekeep = w.buildings[e.keep];
    const nb = t.liveBases.length, enb = e.liveBases.length;
    this.top.innerHTML = `
      <span class="stat gold">◆ ${Math.floor(t.gold)}</span>
      <span class="stat">+${t.income.toFixed(1)}/s</span>
      <span class="stat">⚑ ${t.pop}/${t.popCap}</span>
      <span class="stat">⌂ ${villages}/${w.villages.length} villages</span>
      <span class="stat">☠ ${t.kills} kills <span class="muted">(+${Math.floor(t.goldFromKills)}◆)</span></span>
      <span class="stat">♜ ${nb} base${nb > 1 ? 's' : ''} · ${Math.ceil(keep.hp)} <span class="muted">vs</span> <span class="red">${enb} · ${Math.ceil(ekeep.hp)}</span></span>
      <span class="stat muted">${mins}:${secs}</span>`;
    this.miniTimer -= dt;
    if (this.miniTimer <= 0) { this.miniTimer = 0.25; this.drawMini(); }
    if (w.winner >= 0 && this.over.classList.contains('hidden')) {
      this.over.classList.remove('hidden');
      this.over.innerHTML = `<div class="panel"><h1>${w.winner === 0 ? 'Victory' : 'Defeat'}</h1>
        <p>${t.kills} kills · ${t.losses} losses · ${mins}:${secs}</p><button onclick="location.reload()">Play again</button></div>`;
    }
  }
}

/** Army-composition and economy sliders bound to a team . */
export function compositionPanel(parent: HTMLElement, world: World, teamId: number) {
  const team = world.teams[teamId];
  el('div', 'panel-title', parent, 'Army composition');
  el('div', 'muted small', parent, 'The base builds and trains to match this mix.');
  const rows: { bar: HTMLElement; pct: HTMLElement; count: HTMLElement }[] = [];
  for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
    const row = el('div', 'slider-row', parent);
    el('span', 'icon', row, UNIT_ICONS[ty]);
    el('span', 'label', row, UNIT_NAMES[ty]);
    const input = el('input', '', row) as HTMLInputElement;
    input.type = 'range'; input.min = '0'; input.max = '100'; input.value = String(Math.round(team.mix[ty] * 50));
    input.addEventListener('input', () => { team.mix[ty] = Number(input.value) / 50; });
    const pct = el('span', 'pct', row);
    const count = el('span', 'count', row);
    const bar = el('div', 'mixbar', row);
    rows.push({ bar, pct, count });
  }
  el('div', 'panel-title', parent, 'Focus');
  const ecoRow = el('div', 'slider-row eco', parent);
  el('span', 'label', ecoRow, '⚔ Army');
  const eco = el('input', '', ecoRow) as HTMLInputElement;
  eco.type = 'range'; eco.min = '0'; eco.max = '100'; eco.value = String(Math.round(team.eco * 100));
  eco.addEventListener('input', () => { team.eco = Number(eco.value) / 100; });
  el('span', 'label right', ecoRow, 'Economy ◆');
  const next = el('div', 'muted small next', parent);
  return () => {
    const shares = team.shares();
    let total = 0;
    for (const c of team.typeCount) total += c;
    for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
      rows[ty].pct.textContent = `${Math.round(shares[ty] * 100)}%`;
      rows[ty].count.textContent = `${team.typeCount[ty]}${team.queued[ty] ? '+' + team.queued[ty] : ''}`;
      rows[ty].bar.style.width = `${total ? (team.typeCount[ty] / total) * 100 : 0}%`;
    }
    const nb = world.nextBuild(team);
    const names = ['Keep', 'Farm', 'Pike Hall', 'Barracks', 'Archery Range', 'Stables', 'Siege Workshop', 'Tower'];
    let n = 0, busy = 0;
    for (const b of world.builders) if (b.alive && b.team === teamId) { n++; if (b.state === 'build' || b.state === 'walk') busy++; }
    let waiting = 0;
    for (const pl of world.plans.values()) if (pl.team === teamId) waiting++;
    const txt = n === 0 ? '⚒ no builders: nothing can be built until the keep trains more'
      : `⚒ ${n} builders (${busy} working)` + (waiting ? ` · ${waiting} planned` : '') + (nb >= 0 ? ` · next: ${names[nb]}` : '');
    if (next.textContent !== txt) next.textContent = txt;
  };
}

/** Upgrade buttons: three per unit type, researched at that unit's building. */
export function upgradePanel(parent: HTMLElement, world: World, teamId: number) {
  const team = world.teams[teamId];
  const title = el('div', 'panel-title toggle', parent, 'Upgrades');
  const grid = el('div', 'upgrades', parent);
  title.title = 'Show / hide upgrades (U)';
  const toggle = () => { grid.classList.toggle('hidden'); title.classList.toggle('closed'); };
  title.onclick = toggle;
  window.addEventListener('keydown', (e) => { if (e.key.toLowerCase() === 'u' && !e.ctrlKey && !e.altKey) toggle(); });
  const btns: { root: HTMLButtonElement; prog: HTMLElement; cost: HTMLElement; state: string }[][] = [];
  for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
    el('span', 'icon', grid, UNIT_ICONS[ty]).title = UNIT_NAMES[ty];
    btns.push(UPGRADES[ty].map((u, idx) => {
      const root = el('button', 'upg', grid) as HTMLButtonElement;
      el('span', 'name', root, u.name);
      const cost = el('span', 'cost', root);
      const prog = el('div', 'prog', root);
      root.onclick = () => world.requestResearch(teamId, ty, idx);
      return { root, prog, cost, state: '' };
    }));
  }
  return () => {
    for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
      const r = team.research[ty];
      UPGRADES[ty].forEach((u, idx) => {
        const b = btns[ty][idx];
        const done = team.upgrades[ty][idx];
        const busy = !!r && r.idx === idx;
        const saving = team.pendingResearch[ty] === idx;
        const why = done || busy ? null : world.researchBlocker(teamId, ty, idx);
        const locked = !!why && !why.startsWith('need ') ;
        const poor = !!why && why.startsWith('need ') && why.endsWith('gold');
        const cost = world.upgradeCost(ty, idx);
        const state = `${done}|${busy}|${saving}|${why}`;
        if (busy) b.prog.style.width = `${(1 - r!.left / u.time) * 100}%`;
        if (state === b.state) return;
        b.state = state;
        b.root.classList.toggle('done', done);
        b.root.classList.toggle('busy', busy);
        b.root.classList.toggle('locked', locked || (!!r && !busy && !done) || (!saving && team.pendingResearch[ty] >= 0 && !done));
        b.root.classList.toggle('busy', busy || saving);
        b.cost.textContent = done ? '✓ done' : busy ? 'researching…' : saving ? `saving ◆ ${cost}` : `◆ ${cost}`;
        if (!busy) b.prog.style.width = '0';
        b.root.title = `${u.name}: ${u.desc} (${cost} gold, ${u.time}s)` + (saving ? ' — saving up (click again to cancel)' : poor ? ' — click to save up for it' : why && !done && !busy ? ` — ${why}` : '');
      });
    }
  };
}
