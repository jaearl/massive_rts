// One World: the whole war on one continuous map at one scale and on one clock. Zooming out is only a camera move.
// The page sets globalThis.RTS_MAP_SIZE before this module loads.
import '../../ui/style.css';
import './oneworld.css';
import { HALF, TEAM_COLORS, TICK } from '../../core/config';
import type { Game } from '../../core/game';
import type { Battalion } from '../../core/sim';
import { Soldiers } from '../../core/soldiers';
import { TABLE_ZOOM } from '../../render/effects';
import { battleControls } from '../../ui/controls';
import { el } from '../../ui/hud';
import { WorldCamera } from './camera';
import { Rival } from './rival';
import { OneWorldScene } from './scene';
import { makeUI } from './ui';
import { OneWorld } from './world';

TEAM_COLORS.push(0xb39a5e); // the free towns
TABLE_ZOOM.from = 620; TABLE_ZOOM.to = 980;

const world = new OneWorld(), sim = world.sim;
const rivals = [new Rival(world, 1)];

// ---- soldiers exist only near the camera; everywhere else a battalion is a count, a place and a facing
const soldiers = new Soldiers(sim, { max: 15000, reach: 480 });
const container = el('div', 'viewport', document.body);
const view = new OneWorldScene({ sim, view: soldiers } as unknown as Game, container, world);
const home = world.towns[0];
const cam = new WorldCamera(view.camera, view.renderer.domElement, home.x + 110, home.z - 60, (x, z) => view.heightAt(x, z), (x, y) => view.pick(x, y));
cam.setDist(300);
const near = new Set<number>();
let hidden = false;
soldiers.shown = (b: Battalion) => {
  // a little beyond the corners of the view, and a little further before they are put away again
  const r = (Math.min(cam.dist, 820) * (cam.pitch < 0.8 ? 2.3 : 1.45) + 110) * (near.has(b.id) ? 1.12 : 1);
  const on = !hidden && cam.dist < 830 && Math.abs(b.cx - cam.x) < r && Math.hypot(b.cx - cam.x, b.cz - cam.z) < r;
  if (on) near.add(b.id); else near.delete(b.id);
  return on;
};

let speed = 1, before = 1;
/** 0 pauses, -1 goes back to the speed before the pause. */
function setSpeed(n: number) {
  if (n === 0) { if (speed) before = speed; speed = 0; } else speed = n < 0 ? before : n;
}
const ui = makeUI({ world, view, cam, speed: () => speed, setSpeed });
const controls = battleControls({
  world: sim, view, cam, bottom: ui.bottom, econ: false, active: () => !ui.onMap(),
  cardFilter: (b) => { const a = world.armyOf(b); return !!a && a.bats.some((q) => q.selected); },
  orderFilter: (b) => world.manual.has(b.id), // what the general orders is his business
});

// ---- the clock. Fast speeds run several sim ticks per soldier update, so 8x costs little more than 2x
let acc = 0, last = performance.now();
const cost = { sim: 0, soldiers: 0, frame: 0, worst: 0 };
function advance(ticks: number) {
  const t0 = performance.now();
  for (let k = 0; k < ticks; k++) { const a = performance.now(); world.step(); for (const r of rivals) r.update(); cost.worst = Math.max(cost.worst, performance.now() - a); }
  const t1 = performance.now();
  soldiers.focus(cam.x, cam.z);
  soldiers.applyEvents(sim.events);
  sim.events.length = 0;
  soldiers.update(TICK * ticks);
  cost.sim += ((t1 - t0) / ticks - cost.sim) * 0.05;
  cost.soldiers += (performance.now() - t1 - cost.soldiers) * 0.05;
}
function frame(now = performance.now()) {
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  const batch = speed >= 8 ? 4 : speed >= 4 ? 2 : 1, step = TICK * batch;
  acc += dt * speed;
  let n = 0;
  while (acc >= step) { advance(batch); acc -= step; if (++n >= 6) { acc = 0; break; } }
  cam.update(dt);
  view.camera.updateMatrixWorld();
  controls.drawOverlay();
  ui.frame(dt);
  view.render(Math.min(1, acc / step), dt, cam);
  controls.update();
  cost.frame += (performance.now() - now - cost.frame) * 0.05;
}
const loop = () => { frame(); requestAnimationFrame(loop); };
requestAnimationFrame(loop);

// ---- for testing from the console
(window as unknown as { ow: unknown }).ow = {
  world, sim, soldiers, view, cam, ui, rivals, controls, cost, setSpeed, frame, HALF,
  /** Skip ahead this many seconds without drawing (the news still arrives). */
  skip(seconds: number) {
    const t0 = performance.now(), n = Math.round(seconds / TICK);
    for (let k = 0; k < n && world.winner < 0; k++) { world.step(); for (const r of rivals) r.update(); sim.events.length = 0; }
    hidden = true; soldiers.update(TICK); hidden = false; soldiers.update(TICK); // put the men back at their new places
    return { time: world.time, ms: performance.now() - t0, winner: world.winner };
  },
  /** Let the computer play blue too (true) or give it back. */
  autoplay(on: boolean) {
    world.cautious[0] = on;
    const i = rivals.findIndex((r) => r.team === 0);
    if (on && i < 0) rivals.push(new Rival(world, 0)); else if (!on && i >= 0) rivals.splice(i, 1);
  },
};
