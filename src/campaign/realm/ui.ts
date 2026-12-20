// Everything in HTML around the map and the battlefield: clock, panels, labels, alerts, battle list, realm inset, help.
import { GEAR_NAMES, Gear } from '../../core/siege';
import { GEAR_DAYS } from './town';
import { mood } from '../../core/morale';
import { BT, UNIT_ICONS, UNIT_NAMES } from '../../core/config';
import { el } from '../../ui/hud';
import { BAT_SIZE } from './battle';
import type { App } from './app';
import { Army, BAT_COST, BattleSite, CampaignEvent, MAX_BATS, Town } from './campaign';
import { FOCUS, FORM, Focus, MAX_HOUSES, WALL_POP } from './town';
import { BLUE, FACTION_NAMES, NEUTRAL, RED, RH, RW } from './map';

const num = (n: number) => Math.round(n).toLocaleString('en');
const cls = (f: number) => (f === BLUE ? 'blue' : f === RED ? 'redf' : 'grey');
const setText = (e: HTMLElement, s: string) => { if (e.textContent !== s) e.textContent = s; };
const setHtml = (e: HTMLElement & { _h?: string }, s: string) => { if (e._h !== s) { e._h = s; e.innerHTML = s; } };

const GEAR_TIPS: Record<number, [string, string]> = {
  [Gear.Ladders]: ['one battalion', 'Six ladders for one battalion of foot. Quick to make and quick to bring up, but a hard climb against men on the wall'],
  [Gear.Ram]: ['for a gate', 'A roofed battering ram: breaks a gate in under a minute and shields its crew from arrows'],
  [Gear.Tower]: ['best way over', 'Slow to build and slow to move. Men cross from it onto the wall on equal terms'],
};

export class RealmUI {
  readonly bottom: HTMLElement;
  /** The help or the end screen is open. */
  modal = true;
  private root: HTMLElement; private day: HTMLElement; private gold: HTMLElement; private towns: HTMLElement; private clock: HTMLElement; private pause: HTMLElement;
  private panel: HTMLElement; private list: HTMLElement; private toasts: HTMLElement; private hintEl: HTMLElement; private labels: HTMLElement;
  private bar: HTMLElement; private inset: HTMLCanvasElement; private insetBox: HTMLElement; private insetBg: HTMLCanvasElement;
  private help: HTMLElement; private startBtn: HTMLButtonElement; private result: HTMLElement; private arrow: HTMLElement; private dbg: HTMLElement;
  private townL: HTMLElement[]; private armyL = new Map<number, HTMLElement>(); private swords = new Map<number, HTMLElement>(); private rows = new Map<number, HTMLElement>();
  private hintT = 0; private slow = 0; private needle: HTMLElement | null = null; private hands: HTMLElement[] = []; private ang = [0, 0];
  private big: HTMLElement; private small: HTMLElement; private brakeEl: HTMLElement; private ended = false;
  private speedNow: (() => void) | null = null;

  constructor(private app: App) {
    const P = app.policy;
    const r = this.root = el('div', 'realm ' + P.id, document.body);
    this.labels = el('div', 'rlabels', r);
    const top = el('div', 'rtop', r);
    this.day = el('span', 'rday', top);
    this.clock = el('div', 'rclock', top);
    if (P.id === 'twoclocks') {
      for (const n of ['Realm', 'Battle']) { const d = el('div', 'dial', this.clock); this.hands.push(el('i', '', d)); el('b', '', d, n); }
    }
    const tx = el('div', 'rrate', this.clock);
    this.big = el('b', '', tx); this.small = el('span', '', tx);
    if (P.speeds) {
      const box = el('span', 'rspeed', top);
      const step = (by: number, label: string, title: string) => { const b = el('button', '', box, label); b.title = title; b.onclick = () => { app.changeSpeed(by); b.blur(); }; return b; };
      const down = step(-1, '−', 'Slower (− key)'), val = el('b', '', box), up = step(1, '+', 'Faster (+ key)');
      this.speedNow = () => { const inB = app.mode === 'battle', l = inB ? P.paces! : P.speeds!, v = inB ? app.pace : app.speed; setText(val, `${v}×`); down.disabled = v === l[0]; up.disabled = v === l.at(-1); };
    }
    this.gold = el('span', 'rgold', top); this.towns = el('span', 'rtowns', top);
    this.pause = el('button', '', top, 'Pause <kbd>P</kbd>');
    this.pause.onclick = () => { app.paused = !app.paused; };
    el('button', '', top, 'Help').onclick = () => this.openHelp();
    if (P.scale) {
      // the lens: a scale beside the map that moves with the zoom
      const s = el('div', 'lens', r);
      for (const [p, t] of P.scale) { const m = el('span', '', s, t); m.style.bottom = `${p * 100}%`; }
      this.needle = el('i', '', s);
    }
    this.brakeEl = el('div', 'brake hidden', r);
    this.toasts = el('div', 'log', r);
    this.list = el('div', 'rbattles', r);
    this.panel = el('div', 'panel rpanel hidden', r);
    this.hintEl = el('div', 'rhint', r);
    this.arrow = el('div', 'rarrow hidden', r, '➤');
    // battle view
    this.bar = el('div', 'bbar hidden', r);
    this.bottom = el('div', 'bottombar rbottom hidden', r);
    this.insetBox = el('div', 'panel rinset hidden', r);
    el('div', 'panel-title', this.insetBox, 'The realm');
    this.inset = el('canvas', '', this.insetBox); this.inset.width = 250; this.inset.height = 175;
    this.inset.title = 'Click to go there';
    this.inset.onclick = (e) => { const b = this.inset.getBoundingClientRect(); app.leave({ x: ((e.clientX - b.left) / b.width) * RW, z: ((e.clientY - b.top) / b.height) * RH }); };
    this.insetBg = this.drawInsetBg();
    this.result = el('div', 'panel rresult hidden', r);
    this.dbg = el('div', 'rdbg', r);
    this.townL = app.campaign.towns.map((t) => el('div', 'tl', this.labels, `<b>${t.name}</b><span></span>`));

    this.help = el('div', 'rhelp', document.body);
    const box = el('div', 'panel', this.help);
    box.innerHTML = `<h1>${P.title}</h1>
      <p class="rrule">${P.rule}</p>
      <div class="cols"><div><h2>The war</h2>
      <p>You are <b class="blue">House Merrow</b>. Take <b class="redf">Korvath</b>, the seat of House Tarrock in the north-east, before they take Merrowgate. Towns pay gold, grow, and build by themselves: houses, workshops, a church, towers and at last walls. The more people, the more there is.</p>
      <p><b>Armies raise themselves.</b> Towns train battalions as long as there is gold. Click a town of yours to choose its priority (development or troops) and which kinds it trains. Bigger towns support more battalions. They join an army resting in town, form a new one, or march out to one in the field.</p>
      <p>Two armies are ready. <b>Send one to Fernby or Oxenholt</b> and your first battle is half a minute away.</p>${P.tips.map((t) => `<p>${t}</p>`).join('')}</div>
      <div><h2>On the map</h2><ul><li><b>Click</b> an army, <b>right-click</b> a town, an enemy or any ground to send it; <kbd>X</kbd> splits it</li><li>With one of your towns selected, <b>right-click</b> to set where its new troops gather</li><li><b>Scroll in</b> on a battle, a town or an army (or <b>double-click</b> it) to go down to it; scroll out to come back (<kbd>M</kbd>)</li><li>A <b>walled town</b> is besieged first: your army camps around it and builds ladders, rams and towers until you press Assault. What was wrecked is rebuilt afterwards, and you can watch</li><li><b>Drag</b> or <kbd>WASD</kbd> to pan, <kbd>Q</kbd><kbd>E</kbd> turn, <kbd>Tab</kbd> next army, <kbd>Space</kbd> pause</li></ul>
      <h2>In battle (<kbd>P</kbd> pauses)</h2><ul><li><b>Right-click</b> to march, <b>right-click an enemy</b> to attack, twice to <b>run</b>; <b>right-drag</b> to draw the line</li><li><b>Click</b> or <b>drag a box</b> to select, <kbd>Ctrl</kbd> adds, double-click = all of a kind, <kbd>Ctrl+A</kbd> = all, <kbd>Ctrl+1</kbd>…<kbd>9</kbd> groups</li><li><kbd>Alt</kbd>+right-drag moves a formation as it stands; hold <kbd>Space</kbd> to see all placements</li><li><kbd>⌫</kbd> halt, <kbd>R</kbd> run, <kbd>G</kbd> guard, <kbd>F</kbd> fire at will, <kbd>L</kbd> loose, <kbd>K</kbd> skirmish; <b>middle-drag</b> turns and tilts the view</li><li><b>Morale</b> is the thin bar on each card. Losses, enemies in the flank or back, cavalry charges and friends running wear it down; at nothing a battalion breaks and runs (⚑). Left alone it rallies and is yours again. A beaten army does the same on the map</li><li>Orders can be given while paused. Any foot can hack down a gate, a <b>ram</b> is far quicker; only catapults bring down walls</li><li><b>On the walls:</b> right-click your own wall (or <kbd>U</kbd>) to send foot and archers up: they shoot further and are hard to hit. Right-click an enemy wall with <b>ladders</b> or a <b>siege tower</b> to go over it, a house to burn it</li></ul></div></div>`;
    this.startBtn = el('button', 'go', box, 'Mustering the armies…') as HTMLButtonElement;
    this.startBtn.disabled = true;
    this.startBtn.onclick = () => this.closeHelp();
  }

  ready() { this.startBtn.disabled = false; this.startBtn.textContent = 'Begin'; }
  openHelp() { this.modal = true; this.app.paused = true; this.startBtn.textContent = 'Back to the war'; this.help.classList.remove('hidden'); }
  closeHelp() { if (this.startBtn.disabled) return; this.modal = false; this.help.classList.add('hidden'); this.app.paused = false; }

  hint(s: string) { setText(this.hintEl, s); this.hintEl.classList.add('on'); this.hintT = 4.5; }

  event(e: CampaignEvent) {
    const a = this.app, s = a.campaign.site(e.battle);
    if (e.kind === 'battle' && a.watch?.id === e.battle && a.mode === 'battle') { this.mode(); this.hint(e.text); } // the next enemy, on the field we are looking at
    if (e.kind === 'victory') { this.end(e.good, e.text); return; }
    if (e.battle >= 0 && a.watch?.id === e.battle && (e.kind === 'info' || e.small)) this.hint(e.text);
    if (e.small) return;
    if (e.kind === 'info' && !(s?.player) && e.battle >= 0) return; // other people's wars stay on the map
    const t = el('div', `ev ${e.kind} ${e.good ? 'good' : 'bad'}`, this.toasts, `<span>${e.text}</span>`);
    const go = el('button', '', t, e.kind === 'battle' || e.kind === 'rally' ? 'Command' : 'Go');
    go.onclick = () => { const st = a.campaign.site(e.battle); const r = e.army === undefined ? null : a.campaign.army(e.army); if (r) { a.selArmy = r; a.selTown = null; a.focus(r.x, r.z, 0.6); this.selection(); } else if (st) a.enter(st); else a.focus(e.x, e.z, 0.6); t.remove(); };
    setTimeout(() => t.remove(), e.big ? 14000 : 8000);
    while (this.toasts.children.length > 5) this.toasts.firstChild!.remove();
    if (e.kind === 'result' && a.watch?.battle.over) {
      const R = a.watch.report!;
      this.result.innerHTML = `<h1 class="${R.won ? 'blue' : 'redf'}">${R.won ? 'Victory' : 'Defeat'}</h1><p>${R.title}</p><p>${R.text}</p>`;
      const beaten = R.won ? undefined : a.campaign.armiesOf(BLUE).find((q) => q.state === 'flee' && a.watch!.armies.some((l) => l.includes(q.id)));
      if (beaten) el('button', 'go', this.result, `Follow ${beaten.name}`).onclick = () => a.follow();
      el('button', 'go', this.result, 'Back to the realm <kbd>M</kbd>').onclick = () => a.leave();
      this.result.classList.remove('hidden');
    }
  }

  private end(won: boolean, text: string) {
    if (this.ended) return;
    this.ended = true;
    const w = el('div', 'rhelp', document.body), b = el('div', 'panel', w, `<h1>${won ? 'The realm is yours' : 'The war is lost'}</h1><p>${text}</p><p>Day ${Math.floor(this.app.campaign.day) + 1} · ${this.app.campaign.fought} battles</p>`);
    el('button', 'go', b, 'Play again').onclick = () => { const q = new URLSearchParams(location.search); q.set('seed', String(1 + Math.floor(Math.random() * 999))); location.search = q.toString(); };
    el('button', '', b, 'Look around').onclick = () => w.remove();
  }

  /** Switch what is shown between map and battle. */
  mode() {
    const a = this.app, inB = a.mode === 'battle', tr = a.busy;
    this.labels.classList.toggle('hidden', inB || tr);
    this.panel.classList.toggle('away', inB || tr);
    for (const e of [this.bar, this.bottom, this.insetBox]) e.classList.toggle('hidden', !inB || tr);
    this.root.classList.toggle('inbattle', inB);
    if (!inB || !a.watch?.battle.over) this.result.classList.add('hidden');
    if (inB && a.watch) this.battleBar(a.watch);
    if (!tr) this.selection();
  }

  // ------------------------------------------------------------------ battle bar

  private cap!: HTMLElement; private str!: HTMLElement[]; private bmsg!: HTMLElement;
  private orders: HTMLElement[] = [];
  private battleBar(s: BattleSite) {
    const a = this.app, my = s.visit ? -1 : s.sideOf(BLUE), b = this.bar;
    for (const e of this.town2.keys()) if (b.contains(e)) this.town2.delete(e);
    b.innerHTML = '';
    el('div', 'btitle', b, `<b>${s.title}</b> <span>${s.visit && s.town ? '' : s.battle.ground}</span>`);
    const row = el('div', s.visit ? 'bstr hidden' : 'bstr', b);
    this.str = [el('div', cls(s.factions[0]), row), el('div', cls(s.factions[1]), row)];
    this.bmsg = el('div', 'bmsg', b);
    const ours = s.visit && s.town?.owner === BLUE ? s.town : null;
    if (ours) this.choices(el('div', 'choices', b), ours);
    if (s.visit && s.town?.siege?.by === BLUE) this.siegeBox(el('div', 'siege', b), s.town);
    const btn = el('div', 'bbtn', b);
    if (ours) el('button', '', btn, 'Watch the training').onclick = () => a.lookAtYard();
    this.cap = el('button', '', btn);
    this.cap.onclick = () => a.captain(!a.captain());
    const ret = el('button', '', btn, 'Retreat');
    ret.onclick = () => { if (ret.dataset.away) { a.follow(); return; } if (ret.dataset.sure) { delete ret.dataset.sure; a.retreat(); } else { ret.dataset.sure = '1'; ret.textContent = 'Sure? Retreat'; setTimeout(() => { delete ret.dataset.sure; if (!ret.dataset.away) ret.textContent = 'Retreat'; }, 3000); } };
    if (my < 0) { this.cap.remove(); ret.remove(); }
    if (my >= 0) this.orders = [this.cap, ret];
    el('button', '', btn, 'To the map <kbd>M</kbd>').onclick = () => a.leave();
  }

  // ------------------------------------------------------------------ selection panel

  selection() {
    const a = this.app, p = this.panel, c = a.campaign;
    const o = a.selArmy ?? a.selTown;
    p.classList.toggle('hidden', !o);
    for (const e of this.town2.keys()) if (p.contains(e)) this.town2.delete(e);
    if (!o) return;
    p.innerHTML = '';
    if (o instanceof Army) {
      el('div', `pname ${cls(o.faction)}`, p, o.name);
      el('div', 'muted pline', p); el('div', 'comp', p);
      el('div', 'heart', p, '<span></span><i><u></u></i><em></em>');
      if (o.faction !== BLUE) return;
      el('div', 'muted small hwhy', p);
      const r = el('div', 'prow', p);
      el('button', '', r, 'Halt <kbd>H</kbd>').onclick = () => c.halt(o);
      const m = el('button', 'merge', r, 'Join armies');
      m.onclick = () => { const b = this.partner(o); if (b && c.merge(o, b)) { this.fill(); this.hint(`${b.name}'s men join ${o.name}.`); } };
      el('button', 'cut', r, 'Split <kbd>X</kbd>').onclick = () => this.startSplit(o);
      el('button', '', r, 'Go down to them <kbd>Enter</kbd>').onclick = () => a.enter(o);
      if (o.siege >= 0 && c.towns[o.siege].siege) this.siegeBox(el('div', 'siege', p), c.towns[o.siege]);
      if (this.cut?.army === o) this.splitter(el('div', 'split', p), o, this.cut.n); else this.cut = null;
    } else {
      el('div', `pname ${cls(o.owner)}`, p, o.name);
      el('div', 'muted pline', p, o.def.about);
      el('div', 'comp', p);
      if (o.owner === BLUE) this.choices(el('div', 'choices', p), o);
      el('div', 'works', p);
      if (o.siege?.by === BLUE) this.siegeBox(el('div', 'siege', p), o);
      else if (o.owner !== BLUE) el('div', 'muted small', p, 'Select an army, then right-click the town to attack it.');
      el('button', '', el('div', 'prow', p), 'Visit the town <kbd>Enter</kbd>').onclick = () => a.enter(o);
    }
    this.fill();
  }

  /** The siege works: what is done, what is being made, what else to make, and the word to go. */
  private siegeBox(box: HTMLElement, t: Town) {
    const c = this.app.campaign;
    el('div', 'chead', box, `The siege of ${t.name}`);
    el('div', 'shave', box);
    const bar = el('div', 'works', box); el('div', 'sbar', bar);
    const r = el('div', 'smake', box);
    for (const g of [Gear.Ladders, Gear.Ram, Gear.Tower]) {
      const b = el('button', '', r, `+ ${GEAR_NAMES[g]}<em>${GEAR_TIPS[g][0]}</em>`);
      b.title = GEAR_TIPS[g][1]; b.onclick = () => { c.craft(t, g); b.blur(); this.showSiege(box, t); };
    }
    const q = el('div', 'prow', box);
    el('button', 'go sgo', q, 'Assault now').onclick = () => { if (c.assault(t)) this.selection(); else this.hint('The army is not free to attack right now.'); };
    el('button', '', q, 'Cancel the rest').onclick = () => { if (t.siege) { t.siege.queue.length = 0; t.siege.work = 0; } this.showSiege(box, t); };
    el('button', '', q, 'Lift the siege').onclick = () => { for (const a of c.besiegers(t)) c.halt(a); this.selection(); };
    this.sieges.set(box, t);
    this.showSiege(box, t);
  }
  private sieges = new Map<HTMLElement, Town>();
  private showSiege(box: HTMLElement, t: Town) {
    const s = t.siege, c = this.app.campaign;
    if (!box.isConnected) { this.sieges.delete(box); return; }
    if (!s) { this.sieges.delete(box); if (this.panel.contains(box)) this.selection(); else box.remove(); return; }
    const men = c.besiegers(t).reduce((n, a) => n + a.men, 0), has = [1, 2, 3].filter((g) => s.gear[g]).map((g) => `${s.gear[g]} × ${GEAR_NAMES[g].toLowerCase()}`).join(', ');
    setHtml(box.querySelector('.shave')!, `<b>Ready:</b> ${has || 'nothing yet'}<br><span class="muted">${num(men)} of ours around ${num(t.men + c.resting(t).reduce((n, a) => n + a.men, 0))} of theirs, day ${Math.floor(c.day - s.since) + 1}. Cut off, they go hungry after the second day.</span>`);
    const days = (g: number) => GEAR_DAYS[g] / Math.min(2.5, Math.max(0.05, men / 1500)), next = s.queue.slice(1).map((g) => GEAR_NAMES[g].toLowerCase());
    setHtml(box.querySelector('.sbar')!, s.queue.length ? `<span>Building ${GEAR_NAMES[s.queue[0]].toLowerCase()}</span><em>${((1 - s.work) * days(s.queue[0])).toFixed(1)} days</em><u style="width:${(s.work * 100).toFixed(0)}%"></u>` : '<span>The carpenters have nothing to do</span><em></em><u style="width:0"></u>');
    box.querySelector('.sbar')!.setAttribute('title', next.length ? `Then: ${next.join(', ')}` : '');
    (box.querySelector('.smake') as HTMLElement).dataset.next = next.length ? `then ${next.length} more` : '';
  }

  /** The army being divided, and how many battalions of each kind are to go. */
  private cut: { army: Army; n: number[] } | null = null;
  startSplit(o: Army) {
    if (this.cut) { this.cut = null; this.selection(); return; }
    const why = this.app.campaign.blocker(o);
    if (why) { this.hint(`${o.name} is ${why}.`); return; }
    if (o.units.length < 2) { this.hint('One battalion cannot be divided.'); return; }
    const n = [0, 0, 0, 0, 0];
    for (const u of o.units) n[u.type]++;
    // half of everything to begin with; odd ones by turns
    let up = false;
    this.cut = { army: o, n: n.map((k) => { if (k % 2) up = !up; return (k >> 1) + (k % 2 && !up ? 1 : 0); }) };
    this.selection();
  }
  private splitter(box: HTMLElement, o: Army, n: number[]) {
    el('div', 'chead', box, 'Battalions for the new army');
    const has = (ty: number) => o.units.filter((u) => u.type === ty).length, rows: (() => void)[] = [];
    UNIT_NAMES.forEach((name, ty) => {
      if (!has(ty)) return;
      const r = el('div', 'srow', box, `<i>${UNIT_ICONS[ty]}</i><span>${name}</span>`);
      const less = el('button', '', r, '−') as HTMLButtonElement, val = el('b', '', r), more = el('button', '', r, '+') as HTMLButtonElement;
      const step = (d: number) => { n[ty] = Math.max(0, Math.min(has(ty), n[ty] + d)); show(); };
      less.onclick = () => { step(-1); less.blur(); }; more.onclick = () => { step(1); more.blur(); };
      rows.push(() => { n[ty] = Math.min(n[ty], has(ty)); setText(val, `${n[ty]} of ${has(ty)}`); less.disabled = !n[ty]; more.disabled = n[ty] >= has(ty); });
    });
    const r = el('div', 'prow', box), go = el('button', 'go', r) as HTMLButtonElement;
    go.onclick = () => {
      const b = this.app.campaign.split(o, n);
      if (!b) { this.hint('That cannot be done now.'); return; }
      this.cut = null; this.app.selArmy = b; this.app.selTown = null;
      this.selection();
      this.hint(`${b.name} takes ${b.units.length} battalions (${num(b.men)} men) from ${o.name}. Right-click where they should go.`);
    };
    el('button', '', r, 'Cancel').onclick = () => { this.cut = null; this.selection(); };
    const show = this.cutShow = () => {
      rows.forEach((f) => f());
      const k = n.reduce((x, y) => x + y, 0);
      setText(go, k && k < o.units.length ? `Split off ${k} of ${o.units.length}` : k ? 'Somebody has to stay' : 'Choose battalions');
      go.disabled = !k || k >= o.units.length;
    };
    show();
  }
  private cutShow: (() => void) | null = null;

  /** Everything a town is busy with: what, a word about it, and how far along (0 to 1). */
  private busy(t: Town) {
    const out: [string, string, number][] = [], pc = (v: number) => `${Math.floor(v * 100)}%`;
    if (t.battle >= 0) return out;
    const bad = t.broken;
    if (bad) out.push([t.mending.some((k) => k[0] === 'p') ? 'Rebuilding the walls' : t.mending.some((k) => k[0] !== 'h') ? 'Repairing the town' : 'Rebuilding houses', `${bad} to go`, t.worst ? 1 - t.left / t.worst : 0]);
    if (t.siege) return out;
    const w = t.project;
    if (w) out.push([`Building ${w.name}`, pc(t.works % 1), t.works % 1]);
    if (t.walling) out.push([t.wall > 0 || t.pop >= WALL_POP ? 'Building the walls' : 'Walls', pc(t.wall), t.wall]);
    if (t.towerWork > 0) out.push(['Building a tower', pc(t.towerWork), t.towerWork]);
    if (t.homes < MAX_HOUSES) out.push(['Houses', `${Math.floor(t.homes)}, more going up`, t.homes % 1]);
    return out;
  }

  /** The choices for one of our towns: what it puts its back into, and whom it trains. The same in the panel and in a visit. */
  private town2 = new Map<HTMLElement, Town>();
  private choices(box: HTMLElement, t: Town) {
    const c = this.app.campaign, again = () => { for (const [e, q] of this.town2) this.showChoices(e, q); };
    el('div', 'chead', box, 'Priority');
    const f = el('div', 'cfocus', box);
    for (const k of Object.keys(FOCUS) as Focus[]) {
      const b = el('button', k, f, FOCUS[k].name); b.title = `${FOCUS[k].name}: ${FOCUS[k].about}`;
      b.onclick = () => { t.focus = k; b.blur(); again(); this.hint(`${t.name}: ${FOCUS[k].about}.`); };
    }
    el('div', 'chead ctrain', box);
    const r = el('div', 'ckinds', box);
    const auto = el('button', 'auto', r, '<i>⟳</i>Auto<em>as needed</em>');
    auto.title = 'Train whatever the war calls for'; auto.onclick = () => { c.choose(t, -1); auto.blur(); again(); };
    UNIT_NAMES.forEach((n, ty) => {
      const b = el('button', '', r, `<i>${UNIT_ICONS[ty]}</i>${n}<em>${BAT_COST[ty]} g</em>`);
      b.onclick = () => {
        const w = t.lacks(ty);
        if (w) this.hint(`${n} need ${w.name}, which ${t.name} builds at ${num(w.pop)} people.`); else c.choose(t, ty);
        b.blur(); again();
      };
    });
    el('div', 'muted cwhy', box);
    const g = el('div', 'crally', box, '<span></span>');
    const set = el('button', '', g, '⚑ Rally point'); set.title = 'Choose where new troops gather. On the map: select the town, then right-click the place';
    set.onclick = () => { set.blur(); this.app.pickRally(t); };
    const off = el('button', 'croff', g, 'Clear'); off.title = 'New troops stay in the town';
    off.onclick = () => { off.blur(); c.setRally(t, null); again(); };
    this.town2.set(box, t);
    this.showChoices(box, t);
  }
  private showChoices(box: HTMLElement, t: Town) {
    const Q = (s: string) => box.querySelector<HTMLElement>(s);
    box.querySelectorAll('.cfocus button').forEach((b) => b.classList.toggle('active', b.classList.contains(t.focus)));
    setText(Q('.ctrain')!, `Training · supports ${t.support} battalions, has ${t.raised}`);
    const r = t.rally, road = this.app.campaign.armies.filter((a) => a.recruits === t.id).reduce((n, a) => n + a.units.length, 0);
    setText(Q('.crally span')!, !r ? 'New troops wait here for an army' : t.noRoad > this.app.campaign.day ? 'The road to the rally point is barred' : `New troops gather ${r.town >= 0 ? `at ${this.app.campaign.towns[r.town].name}` : 'at the flag'}${road ? `, ${road} on the way` : ''}`);
    Q('.croff')!.classList.toggle('hidden', !r);
    Q('.auto')!.classList.toggle('active', !t.picks.length);
    box.querySelectorAll('.ckinds button:not(.auto)').forEach((b, ty) => {
      b.classList.toggle('active', t.picks.includes(ty)); b.classList.toggle('locked', !t.can(ty)); b.classList.toggle('now', t.drilling === ty);
      const w = t.lacks(ty); (b as HTMLElement).title = w ? `Needs ${w.name}, built at ${num(w.pop)} people` : `Click to switch ${UNIT_NAMES[ty].toLowerCase()} on or off here`;
    });
    const u = t.trainee;
    setText(Q('.cwhy')!, t.battle >= 0 ? 'Under attack: no training.' : t.siege ? 'Under siege: no training, no income, and food is running out.' : u ? `${num(u.count)} ${UNIT_NAMES[u.type].toLowerCase()} on the yard, ready in ${((1 - t.drill) * t.drillDays).toFixed(1)} days.`
      : t.raised >= t.support ? 'It cannot support any more battalions. More people, or fewer troops, make room.' : t.muster.length >= FORM ? 'Waiting: the troops here have no army to join yet.' : 'Waiting for gold.');
  }

  private partner(o: Army) { return this.app.campaign.armiesOf(BLUE).find((b) => b !== o && Math.hypot(b.x - o.x, b.z - o.z) < 26 && b.units.length + o.units.length <= MAX_BATS && !this.app.campaign.blocker(b)); }

  private fill() {
    const a = this.app, c = a.campaign, p = this.panel, o = a.selArmy ?? a.selTown;
    if (!o || p.classList.contains('hidden')) return;
    const Q = (s: string) => p.querySelector<HTMLElement>(s);
    const comp = Q('.comp');
    const units = o instanceof Army ? o.units : o.defenders;
    if (comp) {
      const by = [0, 0, 0, 0, 0], n = [0, 0, 0, 0, 0], st = [0, 0, 0, 0, 0];
      for (const u of units) { by[u.type] += u.count; n[u.type]++; st[u.type] += u.rank; }
      setHtml(comp, by.map((v, t) => (n[t] ? `<div title="${UNIT_NAMES[t]}: ${n[t]} battalions"><i>${UNIT_ICONS[t]}</i><b>${num(v)}</b><span>${n[t]}${st[t] ? ' ★' + st[t] : ''}</span><u style="width:${Math.min(100, (v / (n[t] * BAT_SIZE[t])) * 100)}%"></u></div>` : '')).join('') || '<span class="muted">No garrison</span>');
    }
    if (o instanceof Army) {
      if (!o.alive) { a.selArmy = null; this.selection(); return; }
      const g = o.goal, to = !g ? '' : g.kind === 'town' ? c.towns[g.id].name : g.kind === 'army' ? c.army(g.id)?.name ?? '' : 'the field';
      const st = o.state === 'march' ? `marching to ${to}, ${c.eta(o).toFixed(1)} days` : o.state === 'flee' ? `${o.orderly ? 'falling back' : 'routed, running'}${to ? ` to ${to}` : ''}` : c.beaten(o) ? 'running from the field' : o.state === 'battle' ? 'in battle' : o.state === 'siege' ? `besieging ${c.towns[o.siege].name}` : c.townAt(o.x, o.z)?.owner === o.faction ? `resting at ${c.townAt(o.x, o.z)!.name}` : 'encamped';
      setText(Q('.pline')!, o.state === 'battle' && c.site(o.battle) ? `${num(c.site(o.battle)!.battle.menOfForce(c.site(o.battle)!.armies[0].includes(o.id) ? 0 : 1, o.id))} of ${num(o.men)} men still with the army · ${st}` : `${num(o.men)} men in ${o.units.length} of ${MAX_BATS} battalions · ${st}`);
      const H = Q('.heart');
      if (H) {
        const m = o.state === 'battle' ? null : o.morale, run = o.state === 'flee';
        H.classList.toggle('hidden', m === null);
        if (m !== null) {
          setText(H.children[0] as HTMLElement, run ? 'Rallying' : 'Morale');
          const u = H.querySelector('u')!; u.style.width = `${Math.round((run ? o.rally : m) * 100)}%`; u.className = run ? 'run' : m < 0.3 ? 'low' : m < 0.55 ? 'mid' : '';
          setText(H.children[2] as HTMLElement, run ? `yours in ${o.gather.toFixed(1)} days` : mood(m));
        }
      }
      const to2 = o.joins >= 0 ? c.army(o.joins) : null;
      if (Q('.hwhy')) setText(Q('.hwhy')!, o.recruits >= 0 ? 'On their way to the rally point. Give them an order and they become an army of their own.' : o.state === 'flee' || c.beaten(o) ? (o.next ? 'Your orders will be carried out as soon as the men have rallied.' : 'Right-click to give orders now: they will be carried out once the men have rallied.') : to2 ? `Reinforcements for ${to2.name}. Give them an order and they become an army of their own.` : o.units.length < MAX_BATS ? 'New battalions join by themselves, quickest while the army rests in a town.' : 'At full strength.');
      if (this.cut?.army === o) { if (c.blocker(o)) { this.cut = null; this.selection(); return; } this.cutShow?.(); }
      Q('.cut')?.classList.toggle('hidden', !!c.blocker(o) || o.units.length < 2);
      Q('.merge')?.classList.toggle('hidden', !this.partner(o));
    } else {
      setText(Q('.pline')!, `${o.stageName}. ${o.def.about}. ${o.owner === NEUTRAL ? 'Answers to nobody' : FACTION_NAMES[o.owner]}. ${num(o.pop)} people, ${o.growth * 7 >= 1 ? `${num(o.growth * 7)} more a week` : o.siege ? 'cut off by a siege' : 'no longer growing'}. ${o.income.toFixed(0)} gold a day, ${o.towers} towers${o.fort ? ' and walls' : o.walls ? ' and breached walls' : ''}. ${num(o.men)} men${o.muster.length ? `, ${o.muster.length} battalions ready to march` : ''}.`);
      setHtml(Q('.works')!, this.busy(o).map(([a1, b1, f]) => `<div><span>${a1}</span><em>${b1}</em><u style="width:${(f * 100).toFixed(0)}%"></u></div>`).join(''));
    }
  }

  // ------------------------------------------------------------------ every frame

  update(dt: number) {
    const a = this.app, c = a.campaign, P = a.policy, L = a.lens();
    const d = P.describe(a.rate, L);
    setText(this.big, a.paused ? 'paused' : d.big); setText(this.small, a.paused ? '' : d.small);
    this.speedNow?.();
    if (this.needle) this.needle.style.bottom = `${d.needle * 100}%`;
    if (this.hands.length && !a.paused) {
      this.ang[0] += a.rate.days * dt * 360; this.ang[1] += a.rate.battle * dt * 24;
      this.hands.forEach((h, i) => { h.style.transform = `rotate(${this.ang[i] % 360}deg)`; });
    }
    this.brakeEl.classList.toggle('hidden', a.brake <= 0 || a.mode === 'battle');
    if (a.brake > 0) setText(this.brakeEl, 'Time slows: something is happening. Scroll out to go on.');
    if (this.hintT > 0) { this.hintT -= dt; if (this.hintT <= 0) this.hintEl.classList.remove('on'); }
    if (a.mode === 'map' && !a.busy) this.mapLabels();
    this.offscreen();
    this.slow -= dt;
    if (this.slow > 0) return;
    this.slow = 0.15;
    setText(this.pause.lastElementChild as HTMLElement, a.mode === 'map' ? 'Space' : 'P');
    setText(this.day, `Day ${Math.floor(c.day) + 1}`);
    const inc = c.income(BLUE);
    setText(this.gold, `${num(c.gold[BLUE])} gold (${inc >= 0 ? '+' : ''}${inc.toFixed(0)} a day)`);
    setHtml(this.towns, `<b class="blue">${c.townsOf(BLUE).length}</b> towns <b class="redf">${c.townsOf(RED).length}</b>`);
    this.pause.classList.toggle('active', a.paused);
    this.fill();
    for (const [e, t] of this.town2) this.showChoices(e, t);
    for (const [e, t] of this.sieges) this.showSiege(e, t);
    this.battles();
    if (a.mode === 'battle') { this.battleNow(); this.drawInset(); }
    setText(this.dbg, location.search.includes('perf') ? `sim ${a.perf.sim.toFixed(1)} ms · frame ${a.perf.frame.toFixed(1)} ms · worst ${a.perf.worstFrame.toFixed(0)}` : '');
  }

  private battleNow() {
    const a = this.app, s = a.watch;
    if (!s || !this.str) return;
    if (s.visit) {
      const t = s.town, q = t ? null : a.campaign.army(s.armies[0][0]), g = q?.goal;
      setHtml(this.bmsg, t ? `${t.stageName}, ${num(t.pop)} people<br>${this.busy(t).map(([a1, b1]) => (a1 === 'Houses' ? `${Math.floor(t.homes)} houses` : `${a1}, ${b1}`)).join(' · ')}` : !q ? '' : `${num(q.men)} men, ${q.state === 'flee' ? `${q.orderly ? 'falling back' : 'routed'}: yours to command in ${q.gather.toFixed(1)} days` : q.state === 'idle' ? 'encamped' : `on the march${g ? ` to ${g.kind === 'town' ? a.campaign.towns[g.id].name : 'the field'}, ${a.campaign.eta(q).toFixed(1)} days to go` : ''}`}`);
      return;
    }
    const b = s.battle, st = [b.strengthOf(0), b.strengthOf(1)], sum = st[0] + st[1] || 1;
    this.str.forEach((e, i) => { e.style.width = `${(st[i] / sum) * 100}%`; setText(e, num(b.menOf(i))); });
    const my = s.sideOf(BLUE), cap = my >= 0 && b.captains[my].enabled;
    const coming = my >= 0 ? a.campaign.armiesOf(BLUE).filter((q) => q.state === 'march' && q.goal && Math.hypot(q.goal.x - s.x, q.goal.z - s.z) < 22) : [];
    const foes = my >= 0 ? a.campaign.armiesOf(RED).filter((q) => q.state === 'march' && q.goal && s.sideOf(RED) >= 0 && Math.hypot(q.goal.x - s.x, q.goal.z - s.z) < 22) : [];
    const line = (q: Army) => { const days = a.campaign.etaBattle(q), sec = days / Math.max(1e-9, a.rate.days); return `${q.name} is ${days.toFixed(1)} days away${sec < 600 ? ` (about ${Math.ceil(sec)} s)` : ''}`; };
    setHtml(this.bmsg, b.over ? 'The field is decided.' : s.hold > 0 ? 'The armies are drawing up…' : b.sides[0].routing || b.sides[1].routing ? (b.sides[Math.max(0, my)].routing ? (b.sides[Math.max(0, my)].orderly ? 'We are falling back in good order' : 'Our line has broken: every man for himself') : 'They are running! Ride them down') : my < 0 ? 'You are watching someone else\'s battle' : [...coming.map((q) => `<span class="blue">${line(q)}</span>`), ...foes.map((q) => `<span class="redf">${line(q)}</span>`)].join('<br>') || (this.gates(s) || (cap ? 'Your captain commands' : 'You command')));
    if (b.over) for (const o of this.orders) o.remove();
    else if (my >= 0 && b.sides[my].routing) { const r = this.orders[1]; this.cap.remove(); if (!r.dataset.away) { r.dataset.away = '1'; r.textContent = 'Go with them'; r.title = 'Up to the map with the army: you command it again once it has rallied'; } }
    if (my >= 0) { setHtml(this.cap, cap ? 'Take command' : 'Leave it to the captain'); this.cap.classList.toggle('active', cap); }
  }

  /** How the gates are holding, once somebody is at them. */
  private gates(s: BattleSite) {
    const r = s.battle.sim.ring;
    if (!r || r.open) return '';
    if (r.breaches > r.gaps) return 'The walls are breached';
    if (r.forced.some((f) => f)) return 'A gate stands open';
    if (s.battle.sim.batList.some((b) => b.aloft && b.team !== r.team)) return 'There is fighting on the walls';
    if (r.gaps) return 'The walls are not finished: there are ways in';
    const worst = Math.min(...s.battle.sim.buildings.filter((q) => q.type >= BT.Wall).map((q) => q.hp / q.maxHp));
    return worst < 0.995 ? `The defences hold: ${Math.round(worst * 100)}%` : '';
  }

  /** Every battle under way, with a button to jump to it. */
  private battles() {
    const a = this.app, seen = new Set<number>();
    for (const s of a.campaign.battles) {
      seen.add(s.id);
      let r = this.rows.get(s.id);
      if (!r) {
        r = el('div', 'panel rrow', this.list, `<div class="rt"></div><div class="bstr"><div class="${cls(s.factions[0])}"></div><div class="${cls(s.factions[1])}"></div></div><div class="muted small rs"></div>`);
        r.onclick = () => a.enter(s);
        this.rows.set(s.id, r);
      }
      const b = s.battle, st = [b.strengthOf(0), b.strengthOf(1)], sum = st[0] + st[1] || 1, bars = r.querySelectorAll<HTMLElement>('.bstr div');
      bars.forEach((e, i) => { e.style.width = `${(st[i] / sum) * 100}%`; });
      setText(r.querySelector('.rt')!, s.title);
      const on = a.watch === s;
      setText(r.querySelector('.rs')!, on ? 'You are here' : !s.player ? 'Not our fight · click to watch' : s.hold > 0 ? 'Drawing up · click to command' : 'Your captain is fighting · click to command');
      r.classList.toggle('mine', s.player); r.classList.toggle('active', on);
    }
    for (const [id, r] of this.rows) if (!seen.has(id)) { r.remove(); this.rows.delete(id); }
  }

  private place(e: HTMLElement, x: number, y: number, z: number) {
    const p = this.app.map.project(x, y, z);
    const ok = !!p && p.x > -80 && p.y > -40 && p.x < innerWidth + 80 && p.y < innerHeight + 40;
    e.style.display = ok ? '' : 'none';
    if (ok) e.style.transform = `translate(${p!.x.toFixed(1)}px, ${p!.y.toFixed(1)}px)`;
  }

  private mapLabels() {
    const a = this.app, c = a.campaign, M = a.map, S = M.scale;
    c.towns.forEach((t, i) => {
      const e = this.townL[i];
      const k = `tl ${cls(t.owner)} ${t.def.kind}${a.selTown === t ? ' sel' : ''}${a.over === t ? ' over' : ''}`;
      if (e.className !== k) e.className = k;
      setText(e.lastElementChild as HTMLElement, `${num(t.pop)} people · ${num(t.men)} men${t.siege ? ' · besieged' : t.broken ? ' · repairing' : ''}`);
      this.place(e, t.x, M.h(t.x, t.z), t.z + 9 * (0.75 + S * 0.42));
    });
    const seen = new Set<number>();
    for (const q of c.armies) {
      seen.add(q.id);
      let e = this.armyL.get(q.id);
      if (!e) { e = el('div', '', this.labels, '<b></b><span></span><i></i>'); this.armyL.set(q.id, e); }
      const k = `al ${cls(q.faction)}${a.selArmy === q ? ' sel' : ''}${a.over === q ? ' over' : ''}${q.state === 'flee' ? ' flee' : ''}`;
      if (e.className !== k) e.className = k;
      setText(e.firstElementChild as HTMLElement, q.name.split(' ')[q.faction === BLUE ? 0 : 1]);
      const st = c.site(q.battle);
      const flee = q.state === 'flee';
      if (flee) { e.style.opacity = String(0.6 + 0.4 * q.rally); (e.lastElementChild as HTMLElement).style.width = `${(q.rally * 64).toFixed(0)}px`; } else if (e.style.opacity) e.style.opacity = '';
      setText(e.children[1] as HTMLElement, num(st ? st.battle.menOfForce(st.armies[0].includes(q.id) ? 0 : 1, q.id) : q.men));
      const p = M.spot(q);
      this.place(e, p.x, M.h(p.x, p.z) + S * 10.6, p.z);
    }
    for (const [id, e] of this.armyL) if (!seen.has(id)) { e.remove(); this.armyL.delete(id); }
    const sb = new Set<number>();
    for (const s of c.battles) {
      sb.add(s.id);
      let e = this.swords.get(s.id);
      if (!e) { e = el('div', 'sw', this.labels, '⚔'); e.title = s.title; e.onclick = () => a.enter(s); this.swords.set(s.id, e); }
      e.classList.toggle('mine', s.player);
      this.place(e, s.x, M.h(s.x, s.z) + S * 4, s.z);
    }
    for (const [id, e] of this.swords) if (!sb.has(id)) { e.remove(); this.swords.delete(id); }
  }

  /** Arrow at the edge of the screen towards the last alarm when it is out of sight. */
  private offscreen() {
    const a = this.app, g = a.map.pingAt;
    let show = false;
    if (g && a.mode === 'map' && g.t > 0) {
      const p = a.map.project(g.x, 0, g.z), W = innerWidth, H = innerHeight;
      if (p && (p.x < 20 || p.y < 50 || p.x > W - 20 || p.y > H - 20)) {
        show = true;
        const an = Math.atan2(p.y - H / 2, p.x - W / 2), k = Math.min((W / 2 - 60) / Math.abs(Math.cos(an) || 1e-6), (H / 2 - 90) / Math.abs(Math.sin(an) || 1e-6));
        this.arrow.style.transform = `translate(${W / 2 + Math.cos(an) * k - 22}px, ${H / 2 + Math.sin(an) * k - 22}px) rotate(${an}rad)`;
        this.arrow.onclick = () => a.focus(g.x, g.z);
      }
    }
    this.arrow.classList.toggle('hidden', !show);
  }

  // ------------------------------------------------------------------ realm inset

  private drawInsetBg() {
    const c = document.createElement('canvas'); c.width = 250; c.height = 175;
    const g = c.getContext('2d')!, im = g.createImageData(250, 175), R = this.app.campaign.realm;
    for (let j = 0; j < 175; j++) for (let i = 0; i < 250; i++) {
      const x = i * 4, z = j * 4, h = R.heightAt(x, z), f = R.forestAt(x, z), s = 1 + (h - R.heightAt(x - 4, z - 4)) * 0.035, o = (j * 250 + i) * 4;
      let q = h < 0.35 ? [92, 124, 130] : h > 22 ? [138, 116, 92] : [196, 176, 122];
      if (f > 0.2) q = [112, 122, 70];
      const k = Math.min(this.app.campaign.realm.n - 1, Math.round(x / R.cell)) + Math.round(z / R.cell) * R.n;
      if (R.road[k] < 1.6) q = [222, 200, 150];
      if (R.river[k] < 3) q = [92, 124, 130];
      for (let b = 0; b < 3; b++) im.data[o + b] = Math.min(255, q[b] * s);
      im.data[o + 3] = 255;
    }
    g.putImageData(im, 0, 0);
    return c;
  }

  private drawInset() {
    const g = this.inset.getContext('2d')!, c = this.app.campaign, col = (f: number) => (f === BLUE ? '#2f62b5' : f === RED ? '#b0352c' : '#e6d9b0');
    g.drawImage(this.insetBg, 0, 0);
    g.lineWidth = 1; g.strokeStyle = '#20140a';
    for (const t of c.towns) { const r = t.def.kind === 'capital' ? 5 : 3.4; g.fillStyle = col(t.owner); g.beginPath(); g.rect(t.x / 4 - r, t.z / 4 - r, r * 2, r * 2); g.fill(); g.stroke(); }
    for (const a of c.armies) { g.fillStyle = col(a.faction); g.beginPath(); g.arc(a.x / 4, a.z / 4, 2.5 + Math.sqrt(a.men) / 22, 0, 7); g.fill(); g.stroke(); if (a.state === 'march') { g.beginPath(); g.moveTo(a.x / 4, a.z / 4); g.lineTo(a.x / 4 + a.fx * 11, a.z / 4 + a.fz * 11); g.stroke(); } }
    g.font = '15px serif'; g.textAlign = 'center';
    for (const s of c.battles) { const me = this.app.watch === s; g.lineWidth = 1; g.fillStyle = me ? '#fff' : '#ffd76a'; g.strokeStyle = '#000'; g.lineWidth = 3; g.strokeText('⚔', s.x / 4, s.z / 4 - 5); g.fillText('⚔', s.x / 4, s.z / 4 - 5); if (me) { g.lineWidth = 1.5; g.strokeStyle = '#fff'; g.beginPath(); g.arc(s.x / 4, s.z / 4, 13, 0, 7); g.stroke(); } }
  }
}
