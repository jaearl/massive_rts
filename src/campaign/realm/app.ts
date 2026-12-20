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
import { Army, BattleSite, Campaign, Town } from './campaign';
import { newUnit } from './town';
import { BLUE, NEUTRAL, P2, RH, RW } from './map';
import { MapView, mapDist, mapZoom } from './mapView';
import type { Lens, Rate, TimePolicy } from './time';
import { RealmUI } from './ui';

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
/** Battle camera limits (m); pulling back past OUT leaves for the map. */
const B_MIN = 13, B_MAX = 470, OUT = 440;
/** Metres on a battlefield per unit of the map: how the two pictures line up when one fades into the other. */
const U = 7.5, FADE = 0.75, PITCH = 0.92;
const ease = (t: number) => { const k = clamp(t, 0, 1); return k * k * (3 - 2 * k); };

/** Camera over a battlefield: the fields battleControls needs plus smooth zoom. */
class FieldCam {
  x = 0; z = 0; dist = 250; goal = 250; yaw = 0; pitch = PITCH;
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
  /** Speed of the battle we are in (every battle starts in real time). */
  pace = 1;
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
  /** Going down (first the battlefield is made while the map camera falls, then the pictures cross-fade) or coming up. */
  private trans: { kind: 'in' | 'out'; t: number; what: BattleSite | Town | Army; work: Generator<void> | null; fading: boolean } | null = null;
  /** Where to go down next, once we are back over the map. */
  private next: BattleSite | Town | Army | null = null;
  /** The field camera glides here after going down. */
  private aim: P2 | null = null;
  private slowZoom = 0;
  private march: P2 | null = null;
  private look = 0;
  /** What the mouse is over on the map. */
  over: Army | Town | null = null;
  private anchor: { x: number; z: number; cx: number; cz: number; t: number; on?: Army; ox?: number; oz?: number } | null = null;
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
    this.clouds.append(cloudSheet(9, true));
    this.map = new MapView(this.campaign, this.mapBox);
    this.ui = new RealmUI(this);
    this.input();
  }

  /** Build the battlefield renderer and compile its shaders on a small mock battle, behind the opening screen. */
  load() {
    const units = Array.from({ length: UNIT_TYPE_COUNT }, (_, t) => newUnit(t, 0.4));
    const b = new Battle({
      id: -1, seed: 5, place: this.campaign.realm.place(290, 455), title: '', defender: 1, assault: true, built: { homes: 110, works: 10.5, towers: 3, towerWork: 0.5, wall: 0.8, pop: 5000, castle: true },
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
    if (w && w.battle.view && w.visit) { w.battle.advance(this.rate.battle * go); this.keepVisit(dt); } else if (w && w.battle.over && w.battle.view) w.battle.advance(go);
    this.seatNew();
    this.drain();
    const t1 = performance.now();

    this.moveCameras(dt);
    this.transition(dt);
    if (this.mode === 'map' || this.trans?.fading) this.map.render(dt, this.selArmy, this.selTown, this.mode === 'map' && !this.trans ? this.over : null);
    if (this.mode === 'battle' && w?.battle.view) {
      this.controls?.drawOverlay();
      this.scene.render(w.battle.alpha, this.paused ? 0 : dt, this.cam);
      this.controls?.update();
    }
    this.hover();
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
      speed: this.speed, pace: this.pace,
    };
  }

  /** One step faster (1) or slower (-1) on the map. */
  changeSpeed(by: number) {
    const P = this.policy;
    if (this.mode === 'battle') { if (P.paces) this.pace = P.paces[clamp(P.paces.indexOf(this.pace) + by, 0, P.paces.length - 1)]; return; }
    const all = P.speeds;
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
    const battle = this.mode === 'battle';
    if (battle && this.controls) { const e = this.controls.edge(); x += e.x; z += e.z; }
    this.yaw += ((K.has('q') ? 1 : 0) - (K.has('e') ? 1 : 0)) * dt * 1.5;
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw), v = (battle ? this.cam.dist * 1.1 : mapDist(this.zoom) * 0.75) * dt * (K.has('shift') ? 2 : 1);
    const dx = (x * c + z * s) * v, dz = (-x * s + z * c) * v;
    if (battle) {
      const f = this.cam;
      f.yaw = this.yaw;
      if (this.trans) f.pitch += (PITCH - f.pitch) * (1 - Math.exp(-dt * 5)); // level with the map's camera
      if (x || z) this.aim = null;
      if (this.aim) { const k = 1 - Math.exp(-dt * 2.2); f.x += (this.aim.x - f.x) * k; f.z += (this.aim.z - f.z) * k; }
      f.x = clamp(f.x + dx, -HALF, HALF); f.z = clamp(f.z + dz, -HALF, HALF);
      f.dist *= Math.exp(Math.log(f.goal / f.dist) * (1 - Math.exp(-dt * (this.settle > 0 ? 2.4 : 9))));
      this.settle -= dt;
      this.placeFieldCam();
      return;
    }
    if (x || z) this.anchor = null;
    this.mx += dx; this.mz += dz;
    this.slowZoom -= dt;
    this.zoom += (this.zoomGoal - this.zoom) * (1 - Math.exp(-dt * (this.slowZoom > 0 ? 3 : 8)));
    const d = mapDist(this.zoom);
    this.map.look(this.mx, this.mz, d, this.yaw);
    const a = this.anchor;
    if (a) {
      // keep what was under the cursor under the cursor while zooming
      a.t -= dt;
      if (a.on) { a.x += a.on.x - a.ox!; a.z += a.on.z - a.oz!; a.ox = a.on.x; a.oz = a.on.z; } // an army on the march takes it along
      const p = this.map.pick(a.cx, a.cz);
      if (p) { this.mx += (a.x - p.x) * 0.9; this.mz += (a.z - p.z) * 0.9; }
      if (a.t <= 0) this.anchor = null;
    }
    // the view may run well past the edge of the sheet, just not lose it altogether
    const m = 12 + d * 0.2;
    this.mx = clamp(this.mx, -m, RW + m); this.mz = clamp(this.mz, -m, RH + m);
    this.map.look(this.mx, this.mz, d, this.yaw);
  }

  private placeFieldCam() {
    const f = this.cam, cam = this.scene.camera, gy = Math.max(0, this.scene.heightAt(f.x, f.z)), h = Math.cos(f.pitch) * f.dist;
    const x = f.x + Math.sin(f.yaw) * h, z = f.z + Math.cos(f.yaw) * h;
    cam.position.set(x, Math.max(gy + Math.sin(f.pitch) * f.dist, this.scene.heightAt(x, z) + 5), z);
    cam.lookAt(f.x, gy, f.z);
  }

  wheel(dy: number, cx: number, cy: number) {
    if (this.trans && dy > 0) this.next = null; // wants out: don't go down again by ourselves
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
    // leaning in on a battle, an army or a town takes us down to it
    let best: BattleSite | Town | Army | null = null, bd = 9 + 40 * (1 - this.zoomGoal);
    const see = (o: BattleSite | Town | Army, bonus: number) => { const d = Math.min(Math.hypot(o.x - p.x, o.z - p.z), Math.hypot(o.x - this.mx, o.z - this.mz) * 1.3) * bonus; if (d < bd) { bd = d; best = o; } };
    for (const s of this.campaign.battles) see(s, 0.6);
    if (!best) { for (const t of this.campaign.towns) see(t, 1); for (const q of this.campaign.armies) if (q.state !== 'battle') see(q, 0.9); }
    const to = best as BattleSite | Town | Army | null;
    if (to) { this.anchor.x += (to.x - p.x) * 0.5; this.anchor.z += (to.z - p.z) * 0.5; }
    if (to && !(to instanceof BattleSite) && 'units' in to) Object.assign(this.anchor, { on: to, ox: to.x, oz: to.z });
    if (to && this.zoomGoal > (to instanceof BattleSite ? 0.78 : 0.93)) this.enter(to);
    else if (!to && this.zoomGoal >= 1) this.ui.hint('Only fields here. Lean in on a town, an army or a battle to go down to it.');
  }

  // ------------------------------------------------------------------ between map and battlefield

  /** Go down to a battle, a town or an army. From another field this goes up over the map first. */
  enter(o: BattleSite | Town | Army) {
    if (this.trans || this.watch === o || (o instanceof BattleSite && o.battle.over)) return;
    // where there is fighting, that is what there is to see
    const s = o instanceof BattleSite ? null : this.campaign.site(o.battle);
    if (s) { this.enter(s); return; }
    if (this.mode === 'battle') { this.leave(); this.next = o; return; }
    const self = this;
    this.trans = {
      kind: 'in', t: 0, what: o, fading: false,
      work: (function* () {
        const site = o instanceof BattleSite ? o : yield* self.campaign.visitSite(o), b = site.battle;
        yield;
        const v = new Soldiers(b.sim);
        b.view = v;
        if (b.grave) { v.piles = b.grave.piles; v.time = b.grave.time; }
        v.update(); self.seen.clear();
        yield;
        const d = b.spec.visit, road = !d ? null : b.town ? { ...b.town, dx: d.x, dz: d.z } : { x: 0, z: 0, dx: d.x, dz: d.z };
        yield* self.scene.swap(self.gameOf(b, v), b.town, site.factions.indexOf(NEUTRAL), road);
        self.watch = site;
        self.seatNew();
      })(),
    };
    this.glide = null;
    this.ui.mode();
  }

  leave(to?: P2) {
    if (this.trans || this.mode !== 'battle' || !this.watch) return;
    if (!this.watch.visit) { const f = this.cam; this.watch.eye = { x: this.aim?.x ?? f.x, z: this.aim?.z ?? f.z, dist: Math.min(f.goal, 345) }; }
    this.trans = { kind: 'out', t: 0, what: this.watch, work: null, fading: false };
    this.after = to ?? null;
    this.controls?.dispose(); this.controls = null;
    this.cam.goal = mapDist(1) * U; this.settle = 9; this.aim = null;
    this.ui.mode();
  }
  private after: P2 | null = null;

  /** One and the same spot on the map (s) and on the field (o). An army walks on over both, so there it is the army itself. */
  private hinge(w: BattleSite): { s: P2; o: P2 } {
    if (w.visit && !w.town) {
      const a = this.campaign.army(w.armies[0][0]), l = w.battle.sim.batList;
      if (a) { w.x = a.x; w.z = a.z; }
      if (l.length) return { s: w, o: centroid(l) };
    }
    return { s: w, o: w.battle.town ?? { x: 0, z: 0 } };
  }

  /** The map camera hangs exactly where the field camera does. */
  private slave() {
    const { s, o } = this.hinge(this.watch!), f = this.cam;
    this.mx = s.x + (f.x - o.x) / U; this.mz = s.z + (f.z - o.z) / U;
    this.map.look(this.mx, this.mz, f.dist / U, f.yaw);
  }

  private transition(dt: number) {
    const t = this.trans;
    if (!t) {
      const n = this.next;
      if (n && this.mode === 'map') { this.next = null; this.enter(n); }
      return;
    }
    if (t.kind === 'in') {
      if (!t.fading) {
        // fall towards the place, as the scrolling already did; meanwhile one slice of work per frame
        const s = t.what, k = 1 - Math.exp(-dt * 5), far = Math.hypot(s.x - this.mx, s.z - this.mz);
        this.mx += (s.x - this.mx) * k; this.mz += (s.z - this.mz) * k;
        this.zoomGoal = far > 60 ? Math.min(this.zoomGoal, 0.6) : 1; this.anchor = null; this.slowZoom = 1;
        if (t.work && t.work.next().done) t.work = null;
        if (t.work || far > 5 || this.zoom < 0.9) return;
        const site = this.watch!;
        if (site.battle.over) { this.close(); this.trans = null; this.ui.mode(); return; }
        t.fading = true;
        this.open(site);
        this.clouds.className = 'clouds in on';
        return;
      }
      t.t += dt / FADE;
    } else {
      if (!t.fading && this.cam.dist < 400) return;
      if (!t.fading) { t.fading = true; this.mapBox.style.opacity = '0'; this.mapBox.style.visibility = 'visible'; this.clouds.className = 'clouds out on'; }
      t.t += dt / FADE;
    }
    this.slave();
    const k = ease(t.t);
    this.mapBox.style.opacity = String(t.kind === 'in' ? 1 - k : k);
    if (t.t > 0.45) this.clouds.className = this.clouds.className.replace(' on', '');
    if (t.t < 1) return;
    this.mapBox.style.opacity = '';
    this.trans = null;
    if (t.kind === 'in') this.mapBox.style.visibility = 'hidden';
    else {
      this.close();
      this.mode = 'map';
      this.zoom = mapZoom(this.cam.dist / U); this.zoomGoal = 0.68; this.slowZoom = 1.2; this.anchor = null;
      this.fieldBox.style.visibility = 'hidden';
      if (this.after && Math.hypot(this.after.x - this.mx, this.after.z - this.mz) > 30) this.focus(this.after.x, this.after.z);
    }
    this.ui.mode();
  }

  /** The field is ready: put its camera where the map camera is and let it sink on. */
  private open(s: BattleSite) {
    const b = s.battle, my = s.sideOf(BLUE), f = this.cam, o = b.town ?? { x: 0, z: 0 };
    this.mode = 'battle';
    this.fieldBox.style.visibility = 'visible';
    const c = centroid(b.sim.batList.filter((q) => q.team === Math.max(0, my))), e = b.town ?? centroid(b.sim.batList.filter((q) => q.team !== Math.max(0, my)));
    const v = b.spec.visit;
    this.aim = b.spec.siege ? { x: o.x + v!.x * 190, z: o.z + v!.z * 190 } : v ? (b.town ? { x: o.x + v.x * 35, z: o.z + v.z * 35 } : c) : { x: c.x * 0.57 + e.x * 0.43, z: c.z * 0.57 + e.z * 0.43 };
    const h = this.hinge(s);
    f.x = h.o.x + (this.mx - h.s.x) * U; f.z = h.o.z + (this.mz - h.s.z) * U;
    this.pace = 1; f.pitch = PITCH;
    f.yaw = this.yaw; f.dist = mapDist(this.zoom) * U; f.goal = v && !b.town ? 190 : v ? (b.sim.ring ? 340 : 235) : 345; this.settle = 2.8;
    if (s.eye) { this.aim = { x: s.eye.x, z: s.eye.z }; f.goal = s.eye.dist; } // back to where we were looking
    this.march = null;
    s.hold = Math.min(s.hold, 1);
    if (my === 0 && !b.spec.siege) {
      b.captains[0].enabled = false;
      this.controls = battleControls({
        world: b.sim, view: this.scene, cam: f as unknown as RTSCamera, bottom: this.ui.bottom, econ: false, memory: s.visit ? undefined : s.memory,
        active: () => this.mode === 'battle' && !this.trans && !this.ui.modal,
        hint: (t) => this.ui.hint(t),
      });
    }
    this.placeFieldCam();
    this.keys.clear();
  }

  /** While looking at a town or an army at peace: march along with it, and notice when things change. */
  private keepVisit(dt: number) {
    const w = this.watch!, c = this.campaign;
    if (w.battle.spec.march && w.battle.sim.batList.length) {
      const p = centroid(w.battle.sim.batList);
      if (this.march) { const dx = p.x - this.march.x, dz = p.z - this.march.z; this.cam.x += dx; this.cam.z += dz; if (this.aim) { this.aim.x += dx; this.aim.z += dz; } }
      this.march = p;
    }
    this.look -= dt;
    if (this.look > 0 || this.trans) return;
    this.look = 0.4;
    const a = w.town ? null : c.army(w.armies[0][0]);
    if (!w.town && !a) { this.leave(); return; }
    const s = c.site(w.town ? w.town.battle : a!.battle);
    if (s) { this.ui.hint(`${s.title}!`); this.enter(s); return; }
    const lies = w.town ?? (a!.siege >= 0 ? c.towns[a!.siege] : null);
    if (!!lies?.siege !== !!w.battle.spec.siege) { this.enter(w.town ?? a!); return; } // a siege began, or is over
    if (lies?.siege) { w.battle.develop(lies); w.battle.camp(lies.siege, c.besiegers(lies).reduce((n, q) => n + q.men, 0)); return; }
    if (!a) { w.battle.develop(w.town!); w.battle.encamp(c.camps(w.town!)); w.armies[0] = c.resting(w.town!).map((q) => q.id); return; }
    const v = w.battle.spec.visit!, gone = this.march && this.march.x * v.x + this.march.z * v.z > 185; // they halt at about 200
    // men on the run are a crowd; as the army rallies they fall back into ranks before our eyes
    for (const b of w.battle.sim.batList) { const run = a.state === 'flee' && !a.orderly && a.rally < 0.35 + ((b.id * 0.37) % 1) * 0.6; if (run !== b.broken) { b.broken = run; if (run) b.ox = b.tx; } }
    if ((a.state !== 'idle' && a.path.length > 0) !== !!w.battle.spec.march || gone) this.enter(a); // set off, arrived, or marched out of this country
  }

  /** Stop watching: the captain takes over and the visual soldiers are dropped. */
  private close() {
    this.controls?.dispose(); this.controls = null;
    const w = this.watch;
    if (w) { const v = w.battle.view; if (v) w.battle.grave = { piles: v.piles, time: v.time }; w.battle.view = null; const my = w.sideOf(BLUE); if (my >= 0) { const q = w.battle.captains[my]; q.keep = q.enabled ? -1 : w.battle.sim.time; q.enabled = true; } }
    this.watch = null;
  }

  /** Let the captain fight the battle we are watching, or take command back. */
  captain(on?: boolean) {
    const w = this.watch, my = w?.sideOf(BLUE) ?? -1;
    if (!w || my < 0) return false;
    const c = w.battle.captains[my];
    if (on !== undefined) { c.enabled = on; c.keep = -1; }
    return c.enabled;
  }
  /** Over to the practice yard of the town being visited. */
  lookAtYard() { const y = this.watch?.battle.yard; if (y) { const f = this.cam, up = 14; this.aim = { x: y.x + Math.sin(y.yaw) * 9 - Math.sin(f.yaw) * up, z: y.z + Math.cos(y.yaw) * 9 - Math.cos(f.yaw) * up }; f.goal = 64; this.settle = 2.5; } }
  retreat() {
    const w = this.watch, my = w?.sideOf(BLUE) ?? -1;
    if (w && my >= 0) w.battle.rout(my, 'We are falling back', true);
  }
  /** Leave a lost battle with the army: up to the map, where its men come streaming off the field. */
  follow() {
    const w = this.watch, my = w?.sideOf(BLUE) ?? -1;
    if (!w || my < 0) return;
    const l = w.armies[my].map((id) => this.campaign.army(id)).filter((a): a is Army => !!a).sort((a, b) => b.men - a.men);
    if (l.length) { this.selArmy = l[0]; this.selTown = null; }
    this.leave(l[0]);
  }

  // ------------------------------------------------------------------ input

  focus(x: number, z: number, zoom?: number) {
    if (this.mode === 'battle') { this.leave({ x, z }); return; }
    if (this.trans) return;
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

  private input() {
    const box = this.mapBox;
    window.addEventListener('wheel', (e) => {
      if ((e.target as HTMLElement).closest?.('.cards, .log')) return;
      e.preventDefault();
      this.wheel(e.deltaMode ? e.deltaY * 33 : e.deltaY, e.clientX, e.clientY);
    }, { passive: false });
    let drag: { x: number; y: number; moved: boolean; button: number; gx: number; gz: number; under: ReturnType<MapView['under']> } | null = null;
    window.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('mousedown', (e) => {
      const onMap = box.contains(e.target as Node), onField = this.fieldBox.contains(e.target as Node);
      if (!onMap && !(onField && e.button === 1)) return;
      if (e.button === 1) e.preventDefault();
      const g = this.mode === 'map' ? this.map.pick(e.clientX, e.clientY) : null;
      drag = { x: e.clientX, y: e.clientY, moved: false, button: e.button, gx: g?.x ?? 0, gz: g?.z ?? 0, under: g || this.mode === 'map' ? this.map.under(e.clientX, e.clientY) : [] };
      this.glide = null;
    });
    window.addEventListener('mousemove', (e) => {
      this.cursor = { x: e.clientX, y: e.clientY };
      this.onMap = box.contains(e.target as Node);
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (drag.button !== 2 && Math.hypot(dx, dy) > 7) drag.moved = true; // a right click is an order however the hand shakes
      if (!drag.moved) return;
      if (drag.button === 1) { this.yaw -= dx * 0.005; if (this.mode === 'battle') this.cam.pitch = clamp(this.cam.pitch + dy * 0.004, 0.22, 1.45); drag.x = e.clientX; drag.y = e.clientY; } else if (drag.button === 0 && this.mode === 'map') {
        this.anchor = null;
        const p = this.map.pick(e.clientX, e.clientY);
        if (p) { this.mx += drag.gx - p.x; this.mz += drag.gz - p.z; this.map.look(this.mx, this.mz, mapDist(this.zoom), this.yaw); }
      }
    });
    window.addEventListener('mouseup', (e) => {
      const d = drag;
      drag = null;
      if (!d || d.moved || this.mode !== 'map' || this.trans || this.ui.modal) return;
      // what was under the mouse when the button went down: armies move on
      if (this.rallying) { const t = this.rallying; this.rallying = null; if (e.button === 0 || e.button === 2) this.rallyTo(t, e.clientX, e.clientY, d.under); return; }
      if (e.button === 0) this.click(d.under); else if (e.button === 2) this.orderTo(e.clientX, e.clientY, d.under);
    });
    box.addEventListener('dblclick', (e) => {
      const h = this.map.under(e.clientX, e.clientY), o = h.find((q) => (q.army ?? q.town) === (this.selArmy ?? this.selTown)) ?? h[0];
      if (o && !this.rallying && !this.trans && this.mode === 'map') this.enter((o.army ?? o.town)!);
    });
    window.addEventListener('keydown', (e) => {
      if (/^(INPUT|SELECT|TEXTAREA)$/.test((e.target as HTMLElement).tagName)) return;
      const k = e.key.toLowerCase();
      this.keys.add(k);
      if (this.ui.modal) { if (k === 'enter' || k === 'escape') this.ui.closeHelp(); return; }
      if (k === 'p') this.paused = !this.paused;
      if (k === 'm' && this.mode === 'battle') this.leave();
      if (k === '+' || k === '=') this.changeSpeed(1);
      if (k === '-' || k === '_') this.changeSpeed(-1);
      if (this.mode !== 'map') return;
      if (k === ' ') { e.preventDefault(); if (!e.repeat && !this.trans) this.paused = !this.paused; } // in battle it shows the placements
      if (k === 'escape' && this.rallying) { this.rallying = null; return; }
      if (k === 'escape') { this.selArmy = null; this.selTown = null; this.ui.selection(); }
      if (k === 'h' && this.selArmy?.faction === BLUE) this.campaign.halt(this.selArmy);
      if (k === 'x' && this.selArmy?.faction === BLUE) this.ui.startSplit(this.selArmy);
      if (k === 'tab') { e.preventDefault(); this.cycle(); }
      if (k === 'enter') { const o = this.selArmy ?? this.selTown; if (o) this.enter(o); }
      if (k === 'b') { const s = this.campaign.battles.find((q) => q.player); if (s) this.enter(s); }
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.key.toLowerCase());
      if (e.key === ' ' && this.mode === 'map' && !this.ui.modal) e.preventDefault(); // or it would press the last clicked button
    });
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

  private onMap = false;
  private clicked = 0;
  /** Select what was clicked; clicking the same spot again goes on to what lies beneath. */
  private click(u: ReturnType<MapView['under']>) {
    const now = performance.now(), cur = u.findIndex((q) => (q.army && q.army === this.selArmy) || (q.town && q.town === this.selTown));
    const q = u.length ? u[cur >= 0 && now - this.clicked > 450 ? (cur + 1) % u.length : Math.max(cur, 0)] : null;
    this.clicked = now;
    this.selArmy = q?.army ?? null; this.selTown = q?.town ?? null;
    this.ui.selection();
  }
  /** Highlight what a click would pick. */
  private hover() {
    const u = this.onMap && this.mode === 'map' && !this.trans && !this.ui.modal ? this.map.under(this.cursor.x, this.cursor.y)[0] : undefined;
    this.over = u?.army ?? u?.town ?? null;
    const a = this.selArmy, e = this.over, foe = a?.faction === BLUE && e && (e instanceof Army ? e.faction : e.owner) !== BLUE;
    const c = foe || this.rallying ? 'crosshair' : e ? 'pointer' : 'default';
    if (this.mapBox.style.cursor !== c) this.mapBox.style.cursor = c;
  }

  /** The town whose rally point the next click sets. */
  rallying: Town | null = null;
  pickRally(t: Town) {
    if (this.mode === 'battle') this.leave();
    this.selTown = t; this.selArmy = null; this.rallying = t;
    this.ui.selection();
    this.ui.hint(`Click where new troops from ${t.name} should gather: any ground, or one of our towns.`);
  }
  private rallyTo(t: Town, cx: number, cy: number, u: ReturnType<MapView['under']>) {
    const p = this.map.pick(cx, cy), town = u.find((q) => q.town)?.town ?? null;
    if (!p && !town) return;
    const why = this.campaign.setRally(t, town ?? p), r = t.rally;
    if (!why && r) this.map.pingAt = { x: r.x, z: r.z, t: 1.1, good: true };
    this.ui.hint(why ?? (r ? `New troops from ${t.name} will gather ${r.town >= 0 ? `at ${this.campaign.towns[r.town].name}` : 'there'}.` : `New troops from ${t.name} stay at home.`));
    this.ui.selection();
  }

  private orderTo(cx: number, cy: number, u: ReturnType<MapView['under']>) {
    const foe = u.find((q) => q.army && q.army.faction !== BLUE), h = { army: foe?.army ?? null, town: u.find((q) => q.town)?.town ?? null };
    const a = this.selArmy, c = this.campaign;
    if (!a && this.selTown?.owner === BLUE) { this.rallyTo(this.selTown, cx, cy, u); return; }
    if (!a || a.faction !== BLUE) { this.ui.hint('Select one of your armies (blue) first, then right-click where it should go.'); return; }
    const why = c.blocker(a);
    if (why && a.state !== 'flee' && !c.beaten(a)) { this.ui.hint(`${a.name} is ${why}.`); return; }
    const p = this.map.pick(cx, cy);
    if (!p) return;
    let note: string | null;
    if (h.army && h.army.faction !== BLUE) note = c.order(a, h.army.x, h.army.z, 'army', h.army.id);
    else if (h.town) note = c.order(a, h.town.x, h.town.z, 'town', h.town.id);
    else note = c.order(a, p.x, p.z);
    this.map.pingAt = { x: (a.next ?? a.goal)?.x ?? p.x, z: (a.next ?? a.goal)?.z ?? p.z, t: 1.1, good: true };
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
  app.map.look(app.mx, app.mz, mapDist(app.zoom), 0);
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
