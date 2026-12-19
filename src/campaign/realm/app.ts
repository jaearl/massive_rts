// One campaign on screen: the map, the battlefields and the way between them. The live campaign and both prototypes run this; the TimePolicy
// they pass in is the only difference.
import '../../ui/style.css';
import './realm.css';
import { HALF, UNIT_TYPE_COUNT } from '../../core/config';
import { Game } from '../../core/game';
import { Soldiers } from '../../core/soldiers';
import { fbm } from '../../core/terrain';
import { centroid } from '../../core/tactics';
import { Controls, battleControls } from '../../ui/controls';
import type { RTSCamera } from '../../ui/camera';
import { el } from '../../ui/hud';
import { Battle, seat } from './battle';
import { BattleScene } from './battleScene';
import { Army, BattleSite, Campaign, Town, newUnit } from './campaign';
import { BLUE, NEUTRAL, P2, RH, RW } from './map';
import { MapView, mapDist } from './mapView';
import type { Lens, Rate, TimePolicy } from './time';
import { RealmUI } from './ui';

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
/** Battle camera limits (m); pulling back past OUT leaves for the map. */
const B_MIN = 24, B_MAX = 470, OUT = 440;

/** Camera over a battlefield: the fields battleControls needs plus smooth zoom. */
class FieldCam {
  x = 0; z = 0; dist = 250; goal = 250; yaw = 0; pitch = 0.92;
  lookAt(x: number, z: number) { this.x = x; this.z = z; }
}

export class App {
  readonly campaign: Campaign;
  readonly map: MapView;
  scene!: BattleScene;
  readonly ui: RealmUI;
  readonly cam = new FieldCam();
  /** Map camera: where it looks, zoom now and zoom wanted. */
  mx = 235; mz = 500; zoom: number; zoomGoal: number; yaw = 0;
  mode: 'map' | 'battle' = 'map';
  /** The battle on screen. */
  watch: BattleSite | null = null;
  paused = true;
  /** Map speed chosen by the player (kept between games). */
  speed = 1;
  selArmy: Army | null = null;
  selTown: Town | null = null;
  rate: Rate = { days: 0, battle: 0 };
  /** Seconds the lens still holds back because something happened. */
  brake = 0;
  /** CPU ms per second of play: campaign + battles, for the read-out. */
  perf = { sim: 0, frame: 0, worstFrame: 0 };
  private controls: Controls | null = null;
  private seen = new Set<number>();
  private keys = new Set<string>();
  private trans: { kind: 'in' | 'out'; t: number; site: BattleSite | null; work: Generator<void> | null; ready: boolean } | null = null;
  private anchor: { x: number; z: number; cx: number; cz: number; t: number } | null = null;
  private push = 0;
  private lastBrake = -99;
  private now = 0;
  private clouds: HTMLElement;
  private mapBox: HTMLElement; private fieldBox: HTMLElement;
  private cursor = { x: 0, y: 0 };
  private events = 0;
  private settle = 0;

  constructor(readonly policy: TimePolicy) {
    const q = new URLSearchParams(location.search);
    this.campaign = new Campaign({ seed: Number(q.get('seed') ?? 1) });
    this.zoom = this.zoomGoal = policy.startZoom;
    const kept = Number(localStorage.getItem('realm.speed'));
    if (policy.speeds?.includes(kept)) this.speed = kept;
    this.fieldBox = el('div', 'viewport field', document.body);
    this.mapBox = el('div', 'viewport mapbox', document.body);
    this.clouds = el('div', 'clouds', document.body);
    this.clouds.append(cloudSheet(3, false), cloudSheet(9, true));
    this.map = new MapView(this.campaign, this.mapBox);
    this.ui = new RealmUI(this);
    this.input();
  }

  /** Build the battlefield renderer and compile its shaders on a small mock battle, behind the opening screen. */
  load() {
    const units = Array.from({ length: UNIT_TYPE_COUNT }, (_, t) => newUnit(t, 0.4));
    const b = new Battle({
      id: -1, seed: 5, place: this.campaign.realm.place(290, 455), title: '', defender: 1, towers: 3, assault: true,
      forces: [[{ id: 0, name: '', units, from: { x: 1, z: 0 } }], [{ id: 1, name: '', units, from: { x: -1, z: 0 } }]],
    });
    const v = new Soldiers(b.sim);
    v.update(); seat(v, b.sim.batList);
    this.scene = new BattleScene(this.gameOf(b, v), this.fieldBox);
    for (const _ of this.scene.swap(this.gameOf(b, v), b.town, 1)) { /* all at once here */ }
    this.cam.x = b.town!.x; this.cam.z = b.town!.z;
    for (const d of [30, 90, 250, 430]) { this.cam.dist = d; this.placeFieldCam(); this.scene.render(0, 0.016, this.cam); }
  }

  start() { this.paused = false; requestAnimationFrame(this.frame); }

  private gameOf(b: Battle, v: Soldiers) { return { sim: b.sim, view: v } as unknown as Game; }

  // ------------------------------------------------------------------ frame

  private last = performance.now();
  private frame = () => {
    requestAnimationFrame(this.frame);
    const now = performance.now(), dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.tick(dt);
  };

  /** One frame of dt real seconds (public so tests can drive it). */
  tick(dt: number) {
    const t0 = performance.now();
    this.now += dt;
    const lens = this.lens();
    let want = this.policy.rate(lens);
    if (this.brake > 0) { this.brake -= dt; want = this.policy.braked?.(want) ?? { days: want.days * 0.04, battle: Math.min(want.battle, 1.5) }; }
    // the clocks change gear smoothly
    const k = 1 - Math.exp(-dt * (this.brake > 0 ? 7 : 4));
    if (!this.rate.days) this.rate = { ...want };
    this.rate.days = Math.exp(Math.log(this.rate.days) * (1 - k) + Math.log(want.days) * k);
    this.rate.battle += (want.battle - this.rate.battle) * (this.mode === 'battle' && !this.trans ? 1 : k);
    const go = this.paused || this.trans?.work ? 0 : dt;
    this.campaign.update(this.rate.days * go, this.rate.battle * go, go);
    // a battle that was just decided plays on while somebody is still looking
    const w = this.watch;
    if (w && w.battle.over && w.battle.view) w.battle.advance(go);
    this.seatNew();
    this.drain();
    const t1 = performance.now();

    this.moveCameras(dt);
    this.transition(dt);
    if (this.mode === 'map' || (this.trans && !this.trans.ready)) { if (!this.trans?.work) this.map.render(dt, this.selArmy, this.selTown); }
    if (this.mode === 'battle' && w?.battle.view) {
      this.controls?.drawOverlay();
      this.scene.render(w.battle.alpha, this.paused ? 0 : dt, this.cam);
      this.controls?.update();
    }
    this.ui.update(dt);
    const t2 = performance.now();
    this.perf.sim += ((t1 - t0) - this.perf.sim) * 0.05;
    this.perf.frame += ((t2 - t0) - this.perf.frame) * 0.05;
    this.perf.worstFrame = Math.max(this.perf.worstFrame * 0.995, t2 - t0);
  }

  /** Between map and battlefield. */
  get busy() { return !!this.trans; }

  lens(): Lens {
    return {
      zoom: this.zoom, inBattle: this.mode === 'battle', dist: this.cam.dist,
      fighting: this.campaign.battles.some((s) => s.player && !s.battle.over),
      speed: this.speed,
    };
  }

  /** One step faster (1) or slower (-1) on the map. */
  changeSpeed(by: number) {
    const all = this.policy.speeds;
    if (!all) return;
    this.speed = all[clamp(all.indexOf(this.speed) + by, 0, all.length - 1)];
    localStorage.setItem('realm.speed', String(this.speed));
  }

  /** Men who just marched on (or were here before we looked) stand in their ranks from the first frame. */
  private seatNew() {
    const b = this.watch?.battle, v = b?.view;
    if (!b || !v) return;
    const fresh = b.sim.batList.filter((q) => !this.seen.has(q.id) && v.of(q.id));
    if (!fresh.length) return;
    seat(v, fresh);
    for (const q of fresh) this.seen.add(q.id);
  }

  private drain() {
    const ev = this.campaign.events;
    if (this.events > ev.length) this.events = 0;
    for (; this.events < ev.length; this.events++) {
      const e = ev[this.events];
      this.ui.event(e);
      if (!e.big) continue;
      if (this.mode === 'map') this.map.pingAt = { x: e.x, z: e.z, t: 7, good: e.good };
      if (this.policy.brakes && this.mode === 'map' && this.now - this.lastBrake > 9) { this.brake = 5; this.lastBrake = this.now; }
    }
  }

  // ------------------------------------------------------------------ cameras

  private moveCameras(dt: number) {
    const K = this.keys;
    let x = 0, z = 0;
    if (K.has('w') || K.has('arrowup')) z--;
    if (K.has('s') || K.has('arrowdown')) z++;
    if ((K.has('a') && !K.has('control')) || K.has('arrowleft')) x--;
    if (K.has('d') || K.has('arrowright')) x++;
    const turn = ((K.has('q') ? 1 : 0) - (K.has('e') ? 1 : 0)) * dt * 1.5, battle = this.mode === 'battle';
    this.yaw += turn;
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw), v = (battle ? this.cam.dist * 1.1 : mapDist(this.zoom) * 0.75) * dt;
    const dx = (x * c + z * s) * v, dz = (-x * s + z * c) * v;
    if (battle) {
      const f = this.cam;
      f.yaw = this.yaw;
      f.x = clamp(f.x + dx, -HALF, HALF); f.z = clamp(f.z + dz, -HALF, HALF);
      f.dist *= Math.exp(Math.log(f.goal / f.dist) * (1 - Math.exp(-dt * (this.settle > 0 ? 2.6 : 9))));
      this.settle -= dt;
      this.placeFieldCam();
      return;
    }
    if (x || z) this.anchor = null;
    this.mx += dx; this.mz += dz;
    this.zoom += (this.zoomGoal - this.zoom) * (1 - Math.exp(-dt * 8));
    this.map.look(this.mx, this.mz, this.zoom, this.yaw, this.push);
    const a = this.anchor;
    if (a) {
      // keep what was under the cursor under the cursor while zooming
      a.t -= dt;
      const p = this.map.pick(a.cx, a.cz);
      if (p) { this.mx += (a.x - p.x) * 0.9; this.mz += (a.z - p.z) * 0.9; }
      if (a.t <= 0) this.anchor = null;
    }
    // from high up there is nothing to see beyond the sheet: stay over its middle
    const far = Math.max(0, 1 - this.zoom / 0.55), ex = 40 + 400 * far, ez = 40 + 290 * far;
    this.mx = clamp(this.mx, Math.min(ex, RW / 2), Math.max(RW - ex, RW / 2)); this.mz = clamp(this.mz, Math.min(ez, RH / 2), Math.max(RH - ez, RH / 2));
    this.map.look(this.mx, this.mz, this.zoom, this.yaw, this.push);
  }

  private placeFieldCam() {
    const f = this.cam, cam = this.scene.camera, gy = Math.max(0, this.scene.heightAt(f.x, f.z)), h = Math.cos(f.pitch) * f.dist;
    const x = f.x + Math.sin(f.yaw) * h, z = f.z + Math.cos(f.yaw) * h;
    cam.position.set(x, Math.max(gy + Math.sin(f.pitch) * f.dist, this.scene.heightAt(x, z) + 5), z);
    cam.lookAt(f.x, gy, f.z);
  }

  wheel(dy: number, cx: number, cy: number) {
    if (this.trans || this.ui.modal) return;
    if (this.mode === 'battle') {
      const f = this.cam;
      f.goal = clamp(f.goal * Math.pow(1.0014, dy), B_MIN, B_MAX);
      this.settle = 0;
      if (dy > 0 && f.goal > OUT) this.leave();
      return;
    }
    if (dy > 0 && this.brake > 0) this.brake = 0; // "never mind, go on"
    this.zoomGoal = clamp(this.zoomGoal - dy * 0.0007, 0, 1);
    const p = this.map.pick(cx, cy);
    if (!p) return;
    this.anchor = { x: p.x, z: p.z, cx, cz: cy, t: 0.6 };
    if (dy >= 0) return;
    // leaning in on a battle takes us down to it
    let best: BattleSite | null = null, bd = 9 + 40 * (1 - this.zoomGoal);
    for (const s of this.campaign.battles) { const d = Math.min(Math.hypot(s.x - p.x, s.z - p.z), Math.hypot(s.x - this.mx, s.z - this.mz) * 1.3); if (d < bd) { bd = d; best = s; } }
    if (best) { this.anchor.x += (best.x - p.x) * 0.5; this.anchor.z += (best.z - p.z) * 0.5; }
    if (best && this.zoomGoal > 0.72) this.enter(best);
    else if (!best && this.zoomGoal >= 1) this.ui.hint('Nothing to fight here. Lean in on a battle (crossed swords) to go down to the field.');
  }

  // ------------------------------------------------------------------ between map and battlefield

  enter(s: BattleSite) {
    if (this.trans || this.watch === s || s.battle.over) return;
    this.trans = { kind: 'in', t: 0, site: s, work: null, ready: false };
    this.cloud('in');
    this.ui.mode();
  }

  leave(to?: P2) {
    if (this.trans || this.mode !== 'battle') return;
    this.trans = { kind: 'out', t: 0, site: null, work: null, ready: false };
    if (to) { this.mx = to.x; this.mz = to.z; } else if (this.watch) { this.mx = this.watch.x; this.mz = this.watch.z; }
    this.cam.goal = B_MAX;
    this.cloud('out');
    this.ui.mode();
  }

  /** Going down the clouds rush outwards past us, coming up they close in below. */
  private cloud(way: 'in' | 'out') {
    this.clouds.className = `clouds pre ${way}`;
    void this.clouds.offsetWidth;
    this.clouds.className = `clouds on ${way}`;
  }

  private transition(dt: number) {
    const t = this.trans;
    if (!t) return;
    t.t += dt;
    if (t.kind === 'in') {
      const s = t.site!;
      if (!t.work && !t.ready) {
        if (this.mode === 'map') {
          // fall towards the place, as the scrolling already did
          const k = 1 - Math.exp(-dt * 7);
          this.mx += (s.x - this.mx) * k; this.mz += (s.z - this.mz) * k;
          this.zoomGoal = 1; this.anchor = null;
          this.push = Math.min(1, this.push + dt * 2);
        }
        if (t.t < 0.36) return;
        this.close();
        if (s.battle.over) { this.finish(); return; }
        const v = new Soldiers(s.battle.sim);
        s.battle.view = v;
        v.update(); this.seen.clear();
        t.work = this.scene.swap(this.gameOf(s.battle, v), s.battle.town, s.factions.indexOf(NEUTRAL));
        this.watch = s;
        this.seatNew();
      }
      // one slice of work per frame: the clouds are animated by the compositor and never stall
      if (t.work && t.work.next().done) { t.work = null; t.ready = true; this.open(s); this.finish(); }
    } else if (t.t > 0.36) {
      this.close();
      this.mode = 'map';
      this.zoom = 1; this.push = 0.6; this.zoomGoal = 0.66; this.anchor = null;
      this.mapBox.style.visibility = 'visible';
      this.fieldBox.style.visibility = 'hidden';
      this.finish();
    }
    if (this.mode === 'map' && t.kind === 'out') this.push = 0;
  }

  private finish() {
    this.trans = null; this.push = 0;
    this.clouds.className = this.clouds.className.replace(' on', '');
    this.ui.mode();
  }

  private open(s: BattleSite) {
    const b = s.battle, my = s.sideOf(BLUE), f = this.cam;
    this.mode = 'battle';
    this.mapBox.style.visibility = 'hidden';
    this.fieldBox.style.visibility = 'visible';
    const c = centroid(b.sim.batList.filter((q) => q.team === Math.max(0, my)));
    const e = b.town ?? centroid(b.sim.batList.filter((q) => q.team !== Math.max(0, my)));
    f.x = c.x * 0.57 + e.x * 0.43; f.z = c.z * 0.57 + e.z * 0.43;
    f.yaw = this.yaw; f.dist = 430; f.goal = 345; this.settle = 2.5;
    s.hold = Math.min(s.hold, 1);
    if (my === 0) {
      b.captains[0].enabled = false;
      this.controls = battleControls({
        world: b.sim, view: this.scene, cam: f as unknown as RTSCamera, bottom: this.ui.bottom, econ: false,
        active: () => this.mode === 'battle' && !this.trans && !this.ui.modal,
      });
    }
    this.selArmy = null; this.selTown = null;
  }

  /** Stop watching: the captain takes over and the visual soldiers are dropped. */
  private close() {
    this.controls?.dispose(); this.controls = null;
    const w = this.watch;
    if (w) { w.battle.view = null; const my = w.sideOf(BLUE); if (my >= 0) w.battle.captains[my].enabled = true; }
    this.watch = null;
  }

  /** Let the captain fight the battle we are watching, or take command back. */
  captain(on?: boolean) {
    const w = this.watch, my = w?.sideOf(BLUE) ?? -1;
    if (!w || my < 0) return false;
    const c = w.battle.captains[my];
    if (on !== undefined) c.enabled = on;
    return c.enabled;
  }
  retreat() {
    const w = this.watch, my = w?.sideOf(BLUE) ?? -1;
    if (w && my >= 0) w.battle.rout(my, 'We are falling back');
  }

  // ------------------------------------------------------------------ input

  focus(x: number, z: number, zoom?: number) {
    if (this.mode === 'battle') { this.leave({ x, z }); return; }
    this.glide = { x, z };
    if (zoom !== undefined) this.zoomGoal = zoom;
    this.anchor = null;
    const step = () => {
      const g = this.glide;
      if (!g || this.mode !== 'map') return;
      this.mx += (g.x - this.mx) * 0.16; this.mz += (g.z - this.mz) * 0.16;
      if (Math.hypot(g.x - this.mx, g.z - this.mz) < 1) this.glide = null; else requestAnimationFrame(step);
    };
    step();
  }
  private glide: P2 | null = null;

  /** Army or town under a screen point. */
  private hit(cx: number, cy: number) {
    const S = this.map.scale;
    let army: Army | null = null, town: Town | null = null, bd = 30;
    for (const a of this.campaign.armies) {
      const p = this.map.spot(a);
      for (const up of [1, 4, 7]) {
        const q = this.map.project(p.x, this.map.h(p.x, p.z) + up * S, p.z);
        const d = q ? Math.hypot(q.x - cx, q.y - cy) : Infinity;
        if (d < bd) { bd = d; army = a; }
      }
    }
    bd = 34;
    for (const t of this.campaign.towns) { const q = this.map.project(t.x, this.map.h(t.x, t.z) + 2 * S, t.z), d = q ? Math.hypot(q.x - cx, q.y - cy) : Infinity; if (d < bd) { bd = d; town = t; } }
    return { army, town };
  }

  private input() {
    const box = this.mapBox;
    window.addEventListener('wheel', (e) => {
      if ((e.target as HTMLElement).closest?.('.cards, .log')) return;
      e.preventDefault();
      this.wheel(e.deltaMode ? e.deltaY * 33 : e.deltaY, e.clientX, e.clientY);
    }, { passive: false });
    let drag: { x: number; y: number; moved: boolean; button: number; gx: number; gz: number } | null = null;
    window.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('mousedown', (e) => {
      const onMap = box.contains(e.target as Node), onField = this.fieldBox.contains(e.target as Node);
      if (!onMap && !(onField && e.button === 1)) return;
      if (e.button === 1) e.preventDefault();
      const g = this.mode === 'map' ? this.map.pick(e.clientX, e.clientY) : null;
      drag = { x: e.clientX, y: e.clientY, moved: false, button: e.button, gx: g?.x ?? 0, gz: g?.z ?? 0 };
      this.glide = null;
    });
    window.addEventListener('mousemove', (e) => {
      this.cursor = { x: e.clientX, y: e.clientY };
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.hypot(dx, dy) > 5) drag.moved = true;
      if (!drag.moved) return;
      if (drag.button === 1) { this.yaw -= dx * 0.005; drag.x = e.clientX; drag.y = e.clientY; } else if (drag.button === 0 && this.mode === 'map') {
        this.anchor = null;
        const p = this.map.pick(e.clientX, e.clientY);
        if (p) { this.mx += drag.gx - p.x; this.mz += drag.gz - p.z; this.map.look(this.mx, this.mz, this.zoom, this.yaw); }
      }
    });
    window.addEventListener('mouseup', (e) => {
      const d = drag;
      drag = null;
      if (!d || d.moved || this.mode !== 'map' || this.trans || this.ui.modal) return;
      const h = this.hit(e.clientX, e.clientY);
      if (e.button === 0) {
        if (h.army) { this.selArmy = h.army; this.selTown = null; } else if (h.town) { this.selTown = h.town; this.selArmy = null; } else { this.selArmy = null; this.selTown = null; }
        this.ui.selection();
      } else if (e.button === 2) this.orderTo(e.clientX, e.clientY, h);
    });
    box.addEventListener('dblclick', (e) => {
      const h = this.hit(e.clientX, e.clientY), o = h.army ?? h.town;
      if (o) this.focus(o.x, o.z, 0.8);
    });
    window.addEventListener('keydown', (e) => {
      if (/^(INPUT|SELECT|TEXTAREA)$/.test((e.target as HTMLElement).tagName)) return;
      const k = e.key.toLowerCase();
      this.keys.add(k);
      if (this.ui.modal) { if (k === 'enter' || k === 'escape') this.ui.closeHelp(); return; }
      if (k === 'p') this.paused = !this.paused;
      if (k === 'm' && this.mode === 'battle') this.leave();
      if (this.mode !== 'map') return;
      if (k === '+' || k === '=') this.changeSpeed(1);
      if (k === '-' || k === '_') this.changeSpeed(-1);
      if (k === 'escape') { this.selArmy = null; this.selTown = null; this.ui.selection(); }
      if (k === 'h' && this.selArmy?.faction === BLUE) this.campaign.halt(this.selArmy);
      if (k === 'tab') { e.preventDefault(); this.cycle(); }
      if (k === 'b') { const s = this.campaign.battles.find((q) => q.player); if (s) this.enter(s); }
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));
    window.addEventListener('blur', () => this.keys.clear());
  }

  cycle() {
    const l = this.campaign.armiesOf(BLUE);
    if (!l.length) return;
    const a = l[(l.indexOf(this.selArmy!) + 1) % l.length];
    this.selArmy = a; this.selTown = null;
    this.ui.selection();
    this.focus(a.x, a.z);
  }

  private orderTo(cx: number, cy: number, h: { army: Army | null; town: Town | null }) {
    const a = this.selArmy, c = this.campaign;
    if (!a || a.faction !== BLUE) { this.ui.hint('Select one of your armies (blue) first, then right-click where it should go.'); return; }
    const why = c.blocker(a);
    if (why) { this.ui.hint(`${a.name} is ${why}.`); return; }
    const p = this.map.pick(cx, cy);
    if (!p) return;
    let note: string | null;
    if (h.army && h.army.faction !== BLUE) note = c.order(a, h.army.x, h.army.z, 'army', h.army.id);
    else if (h.town) note = c.order(a, h.town.x, h.town.z, 'town', h.town.id);
    else note = c.order(a, p.x, p.z);
    this.map.pingAt = { x: a.goal?.x ?? p.x, z: a.goal?.z ?? p.z, t: 1.1, good: true };
    if (note) this.ui.hint(note);
  }

  // ------------------------------------------------------------------ testing

  /** Fast-forward the campaign by some days (battles fought by captains at the usual exchange). */
  ff(days: number) {
    for (let d = 0; d < days && this.campaign.winner < 0; d += 0.05) this.campaign.update(0.05, 1.1, 99);
    return { day: this.campaign.day, battles: this.campaign.battles.length, fought: this.campaign.fought, winner: this.campaign.winner };
  }
}

/** A painted sheet of clouds; the upper one has holes, so the two slide over each other as we pass through. */
function cloudSheet(seed: number, holes: boolean) {
  const c = document.createElement('canvas'), W = c.width = 480, H = c.height = 300, g = c.getContext('2d')!, im = g.createImageData(W, H);
  const f = (x: number, y: number) => fbm(x / 62, y / 44, seed, 5);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = f(x, y), lit = (v - f(x + 5, y + 6)) * 2.6, k = clamp(0.84 + (v - 0.5) * 0.5 + lit, 0.62, 1), o = (y * W + x) * 4;
    im.data[o] = 255 * k; im.data[o + 1] = 249 * Math.pow(k, 1.15); im.data[o + 2] = 234 * Math.pow(k, 1.5);
    im.data[o + 3] = holes ? 255 * clamp((v - 0.46) * 5, 0, 1) : 255;
  }
  g.putImageData(im, 0, 0);
  return c;
}

/** Opening sequence: draw the map, then prepare the battlefield renderer behind the title screen. */
export function run(policy: TimePolicy) {
  const app = new App(policy);
  (window as unknown as { app: App }).app = app;
  app.map.look(app.mx, app.mz, app.zoom, 0);
  app.map.render(0.016, null, null);
  // setTimeout rather than requestAnimationFrame so that a page opened in the background still loads
  setTimeout(() => setTimeout(() => {
    const t0 = performance.now();
    app.load();
    (app as unknown as { loadMs: number }).loadMs = performance.now() - t0;
    app.ui.ready();
    app.start();
    app.paused = true;
  }, 30), 30);
}
