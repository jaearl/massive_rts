// Men on the walls, and how to get at them: stairs inside, ladders and siege towers outside, rams at the gate, stones from
// above, fire in the streets. Works on whole battalions; which man stands on which rung is up to soldiers.ts.
import { BT, TICK, UNIT_STATS, UT } from './config';
import type { Battalion, Building, Obstacle, Sim } from './sim';
import { WALL_PARTS, wrapAngle } from './walls';

/** What a battalion brings along to a siege. */
export enum Gear { None = 0, Ladders, Ram, Tower }
export const GEAR_NAMES = ['', 'Ladders', 'Battering ram', 'Siege tower'];
/** Ladders to a battalion, and the space between them (m). */
export const LADDERS = 6, LADDER_GAP = 2.7;
/** Men deep on the wall walk. */
export const WALL_RANKS = 3;

/** Ladders or a siege tower standing against a piece of wall: a way up for everybody on that side. */
export interface Dock { id: number; k: number; a: number; kind: Gear.Ladders | Gear.Tower; team: number; /** 0 arriving, 1 in place. */ up: number; hp: number; }

/** Foot soldiers and archers can go up; horses and engines cannot. */
export const climbs = (b: Battalion) => b.type !== UT.Cav && b.type !== UT.Siege;

/** Straight onto the wall walk at angle `a`. */
export function mount(w: Sim, b: Battalion, a: number) {
  if (!b.aloft) b.floor = b.wide || b.width;
  b.wide = 0; b.pass = -1; b.aloft = true; b.climb = 1; b.post = b.wa = a; b.dock = null; b.charge = 0;
  stand(w, b, a);
  b.ox = b.tx = b.ax; b.oz = b.tz = b.az;
}
/** Put the anchor on the wall walk, facing out. */
function stand(w: Sim, b: Battalion, a: number) {
  const r = w.ring!, rad = r.poly(a), p = r.point(a, rad + 0.6), q = r.point(a, rad + 1.6);
  b.wa = a; b.ax = b.tx = p.x; b.az = b.tz = p.z; b.dx = b.odx = q.x - p.x; b.dz = b.odz = q.z - p.z;
  b.width = Math.max(1, Math.ceil(b.count / WALL_RANKS));
}
/** Back on the ground, on one side or the other. */
function land(w: Sim, b: Battalion, inside: boolean) {
  const r = w.ring!, p = r.point(b.wa, inside ? r.r - 6 : r.r + 8);
  b.aloft = false; b.climb = 0; b.post = NaN; b.dock = null;
  b.width = Math.max(1, b.floor || UNIT_STATS[b.type].width);
  b.ax = p.x; b.az = p.z;
}

/** Up onto the wall, or along it. From the ground that takes stairs: only the wall's own side has those. */
export function orderPost(w: Sim, b: Battalion, a: number) {
  const r = w.ring;
  if (!r || !b.alive || b.deaf || !climbs(b)) return false;
  if (!b.aloft && b.team !== r.team && !r.open) return false;
  let k = r.index(a);
  // no standing on rubble: the next whole piece will do
  for (let i = 1; !r.parts[k].alive && i < WALL_PARTS; i++) { const q = (r.index(a) + (i % 2 ? (i + 1) >> 1 : WALL_PARTS - (i >> 1))) % WALL_PARTS; if (r.parts[q].alive) { k = q; a = r.angleOf(q); } }
  if (!r.parts[k].alive) return false;
  if (b.aloft) { b.post = a; b.mode = 'idle'; b.target = b.targetBld = -1; b.raze = null; return true; }
  // stairs are on every piece but the gates
  const foot = r.point(a, r.r - 6), out = r.point(a, r.r + 5);
  w.orderMove(b, foot.x, foot.z, out.x - foot.x, out.z - foot.z);
  b.post = a;
  return true;
}

/** Whoever bars the way at the head of the ladders, or is coming up them. */
export function wallFoe(w: Sim, b: Battalion): Battalion | null {
  const r = w.ring;
  if (!r || b.broken || (!b.aloft && !(b.dock && b.dock.up >= 1 && b.climb > 0))) return null;
  let best: Battalion | null = null, bd = Infinity;
  for (const e of w.batList) {
    if (e.team === b.team || !e.count || e.broken || e.aloft === b.aloft) continue;
    const dn = b.aloft ? e : b, up = b.aloft ? b : e;
    if (!dn.dock || dn.dock.up < 1 || dn.climb <= 0) continue;
    const d = Math.abs(wrapAngle(up.wa - dn.dock.a)) * r.r - up.frontage / 2;
    if (d < 8 && d < bd) { bd = d; best = e; }
  }
  return best;
}

/** How many can get at each other up there, and what the ground is worth to them. */
export function narrow(b: Battalion, e: Battalion): [number, number] {
  if (!b.aloft && !e.aloft) return [Infinity, 1];
  if (b.aloft && e.aloft) return [12, 1];
  const d = b.dock ?? e.dock;
  if (b.aloft) return d ? (d.kind === Gear.Ladders ? [16, 1.35] : [16, 1]) : [12, 1.25];
  return d ? [d.kind === Gear.Ladders ? 11 : 18, 1] : [12, 0.9];
}

/** Where ladders or a tower go up: a whole stretch of wall near `a`, away from gates and other crews. */
function site(w: Sim, b: Battalion, told: number) {
  const r = w.ring!, a = r.angle(b.ax, b.az);
  let best = -1, bs = Infinity;
  for (let k = 0; k < WALL_PARTS; k++) {
    if (!r.parts[k].alive || r.parts[k].type !== BT.Wall) continue;
    let s = Math.abs(wrapAngle(r.angleOf(k) - (told >= 0 ? r.angleOf(told) : a))) * r.r;
    if (r.docks.some((d) => d.k === k)) s += 500;
    for (const q of w.batList) if (q !== b && q.team === b.team && q.site === k) s += 400;
    // a stretch with nobody on it is worth a walk
    for (const e of w.batList) if (e.aloft && e.team !== b.team && Math.abs(wrapAngle(e.wa - r.angleOf(k))) * r.r < e.frontage / 2 + 6) s += told >= 0 ? 0 : 26;
    if (s < bs) { bs = s; best = k; }
  }
  return best;
}

/** Outside the walls with orders that lead in: use what there is to get over them. False: no ladders, no way. */
export function escalade(w: Sim, b: Battalion): boolean {
  const r = w.ring!;
  if (UNIT_STATS[b.type].ranged || b.type === UT.Cav) return false;
  const told = b.targetBld >= 0 ? w.buildings[b.targetBld] : undefined, tk = told && told.type >= BT.Wall ? r.parts.indexOf(told) : -1;
  if (!b.dock && (b.gear === Gear.Ladders || b.gear === Gear.Tower)) {
    if (b.site < 0 || !r.parts[b.site].alive || r.docks.some((d) => d.k === b.site)) b.site = site(w, b, tk);
    if (b.site < 0) return false;
    const a = r.angleOf(b.site), p = r.point(a, r.r + (b.gear === Gear.Tower ? 9.5 : 6));
    head(w, b, p, a);
    if (Math.hypot(p.x - b.ax, p.z - b.az) < 3) {
      const d: Dock = { id: ++w.docked, k: b.site, a, kind: b.gear, team: b.team, up: 0, hp: 1 };
      r.docks.push(d); b.dock = d; b.gear = Gear.None; b.site = -1;
    }
    return true;
  }
  if (!b.dock) {
    if (tk >= 0 && told!.type === BT.Gate) return false;
    // the nearest way up that is not crowded
    let best: Dock | null = null, bs = Infinity;
    for (const d of r.docks) {
      if (d.team !== b.team) continue;
      let s = Math.abs(wrapAngle(d.a - r.angle(b.ax, b.az))) * r.r + (tk >= 0 && d.k !== tk ? 300 : 0);
      for (const q of w.batList) if (q !== b && q.dock === d) s += 90;
      if (s < bs) { bs = s; best = d; }
    }
    if (!best || bs > 420) return false;
    b.dock = best;
  }
  let ahead = 0;
  for (const q of w.batList) if (q !== b && q.dock === b.dock && (q.climb > b.climb || (q.climb === b.climb && q.id < b.id))) ahead++;
  head(w, b, r.point(b.dock.a, r.r + (b.dock.kind === Gear.Tower ? 9.5 : 6) + ahead * 16), b.dock.a);
  return true;
}
function head(w: Sim, b: Battalion, p: { x: number; z: number }, a: number) {
  const r = w.ring!, q = r.point(a, r.r);
  b.tx = p.x; b.tz = p.z; b.engageBat = -1;
  w.turnToward(b, q.x - b.ax, q.z - b.az, 0.08);
}

/** Moving on, up to and down from the wall. True: that was all the moving this battalion does this tick. */
export function stepWall(w: Sim, b: Battalion, dt: number): boolean {
  const r = w.ring!;
  if (b.aloft) {
    if (!r.parts[r.index(b.wa)].alive) { tumble(w, b); return false; }
    const own = b.team === r.team;
    if (b.broken || b.leaving || Number.isNaN(b.post)) {
      b.climb -= dt / (b.broken ? 3 : 7);
      b.moving = true;
      if (b.climb <= 0) land(w, b, own ? true : !b.deaf && r.inside(b.ox, b.oz));
      return true;
    }
    b.climb = Math.min(1, b.climb + dt / 7);
    const d = wrapAngle(b.post - b.wa), far = Math.abs(d) * r.r;
    b.moving = far > 0.3 && b.melee < 0;
    if (b.moving) {
      const a = b.wa + Math.sign(d) * Math.min(Math.abs(d), (UNIT_STATS[b.type].speed * 0.7 * dt) / r.r), lead = a + (Math.sign(d) * b.frontage * 0.25) / r.r;
      if (r.parts[r.index(lead)].alive) stand(w, b, a); else b.post = b.wa; // a gap in the wall: no further
    } else stand(w, b, b.wa);
    if (b.melee < 0 && b.mode !== 'attack') { b.ox = b.ax; b.oz = b.az; }
    return true;
  }
  if (b.broken || b.deaf) { b.dock = null; b.post = NaN; b.climb = 0; return false; }
  if (!Number.isNaN(b.post)) {
    // our own stairs
    if (b.melee >= 0 || Math.hypot(b.ox - b.ax, b.oz - b.az) > 2.5 || !r.inside(b.ax, b.az)) { b.climb = 0; return false; }
    b.wa = b.post; b.climb += dt / 9; b.moving = false;
    if (b.climb >= 1) mount(w, b, b.post);
    return true;
  }
  const d = b.dock;
  if (!d) return false;
  if (!r.docks.includes(d)) { b.dock = null; b.climb = 0; return false; }
  if (d.up < 1 || Math.hypot(b.tx - b.ax, b.tz - b.az) > 3 || Math.hypot(b.ax - r.x, b.az - r.z) > r.r + 14) return false;
  b.moving = false; b.wa = d.a;
  if (b.melee >= 0) { b.climb = Math.max(0.12, b.climb - dt * 0.02); return true; }
  b.climb += dt / (d.kind === Gear.Tower ? 8 : 6 + 14 * Math.min(1, b.count / 160));
  if (b.climb >= 1) {
    const over = b.mode === 'attack' && b.targetBld < 0, ox = b.ox, oz = b.oz;
    mount(w, b, d.a);
    b.targetBld = -1;
    if (over) { b.ox = ox; b.oz = oz; b.mode = 'attack'; b.hitAt = Math.max(b.hitAt, w.time - 3); } else b.mode = 'idle';
  }
  return true;
}

/** The wall goes down under them. */
function tumble(w: Sim, b: Battalion) {
  const r = w.ring!, own = b.team === r.team;
  land(w, b, own);
  w.orderHalt(b);
  w.damageBattalion(b, b.count * 0.12 * UNIT_STATS[b.type].hp, -1, false);
}

/** Attackers who are up and meant to get in: clear the wall, then down into the town. */
export function overTheTop(w: Sim, b: Battalion) {
  const r = w.ring!;
  if (b.team === r.team || b.mode !== 'attack' || Number.isNaN(b.post) || b.melee >= 0) return;
  let foe: Battalion | null = null, fd = 45;
  for (const e of w.batList) if (e.team !== b.team && e.aloft && e.count && !e.broken) { const d = Math.abs(wrapAngle(e.wa - b.wa)) * r.r - (e.frontage + b.frontage) / 2; if (d < fd) { fd = d; foe = e; } }
  if (foe) b.post = foe.wa;
  else { b.post = b.wa; if (r.inside(b.ox, b.oz) && w.time - b.hitAt > 2) b.post = NaN; }
}

/** Once a tick for the whole ring: ladders go up, gates are opened from within, stones come down from the wall. */
export function stepRing(w: Sim) {
  const r = w.ring!;
  for (const d of r.docks) d.up = Math.min(1, d.up + TICK / (d.kind === Gear.Tower ? 3 : 4));
  if (r.docks.length) r.docks = r.docks.filter((d) => r.parts[d.k].alive && d.hp > 0);
  if (w.tick % 10) return;
  for (let k = 0; k < WALL_PARTS; k += WALL_PARTS / 4) {
    const g = r.parts[k];
    if (!g.alive || r.forced[k] || r.open) continue;
    const by = w.batList.find((b) => b.team !== r.team && b.count > 6 && b.melee < 0 && !b.deaf && !b.aloft && UNIT_STATS[b.type].ranged === false && r.inside(b.ax, b.az) && Math.hypot(b.ax - g.x, b.az - g.z) < 20);
    if (!by) { r.work[k] = 0; continue; }
    r.work[k] += 0.5;
    if (r.work[k] >= 4) { r.forced[k] = true; for (const b of w.batList) if (b.targetBld === g.id) b.targetBld = -1; w.notes.push({ k: 'gate', team: by.team }); }
  }
}

/** Stones, pots and beams on whoever is at the foot of the wall. */
export function pelt(w: Sim, b: Battalion) {
  const r = w.ring!;
  let best: Battalion | null = null, bd = 13;
  for (const e of w.batList) {
    if (e.team === b.team || !e.count || e.aloft || e.inside) continue;
    const out = Math.hypot(e.ax - r.x, e.az - r.z) - r.r;
    if (out < bd && Math.abs(wrapAngle(r.angle(e.ax, e.az) - b.wa)) * r.r < b.frontage / 2 + 5) { bd = out; best = e; }
  }
  b.cd = best ? 3 : 1;
  if (best) w.shoot(b, best, Math.min(b.count, 45) * 0.4 * 26 * (best.gear === Gear.Ram || best.gear === Gear.Tower ? 0.25 : 1), 7, 0.9);
}

// ------------------------------------------------------------------ everything else that can be knocked down

/** Harm a house, a church or a market: `dmg` in the same measure as buildings, `fire` 0 to 1. */
export function hitObstacle(w: Sim, o: Obstacle, dmg: number, fire = 0) {
  if (w.spare || !o.tough || o.hp <= 0 || o.built <= 0) return;
  o.hp = Math.max(0, o.hp - dmg / o.tough);
  o.fire = Math.min(1, o.fire + fire);
  if (o.hp <= 0) w.falls.push({ x: o.x, z: o.z, r: o.radius + 2 });
}
/** A stone comes down on (x, z): whatever stands there suffers. */
export function crater(w: Sim, x: number, z: number, dmg: number) {
  for (const o of w.obstacles) if (o.tough && Math.hypot(o.x - x, o.z - z) < o.radius + 5) hitObstacle(w, o, dmg, w.random() < 0.12 ? 0.25 : 0);
  for (const b of w.buildings) if (b.alive && b.type < BT.Wall && Math.hypot(b.x - x, b.z - z) < b.radius + 3) w.damageBuilding(b, dmg * 0.5, -1);
}
/** Fires eat, spread now and then, and burn out. Once a second. */
export function stepFires(w: Sim) {
  const lit = (o: Obstacle | Building) => o.fire > 0;
  for (const o of [...w.obstacles.filter(lit), ...w.buildings.filter(lit)]) {
    const left = 'type' in o ? (o.alive ? o.hp / o.maxHp : 0) : o.hp;
    if (w.spare || left <= 0) { o.fire = Math.max(0, o.fire - (w.spare ? 0.08 : 0.035)); continue; }
    o.fire = o.fire < 0.12 ? 0 : Math.min(1, o.fire + 0.035);
    if ('type' in o) w.damageBuilding(o, o.maxHp * 0.012 * o.fire, -1); else hitObstacle(w, o, o.tough! * 0.022 * o.fire);
    if (o.fire < 0.6 || w.random() > 0.014) continue;
    const near = w.obstacles.filter((q) => q !== o && q.tough && q.hp > 0 && q.built > 0.4 && !q.fire && Math.hypot(q.x - o.x, q.z - o.z) < 9);
    if (near.length) near[Math.floor(w.random() * near.length)].fire = 0.2;
  }
}
/** Told to bring down a house: get there and do it. True while there is something to do. */
export function razing(w: Sim, b: Battalion): boolean {
  const o = b.raze!;
  if (o.hp <= 0 || w.spare) { b.raze = null; w.orderHalt(b); return false; }
  const st = UNIT_STATS[b.type], dx = o.x - b.cx, dz = o.z - b.cz, d = Math.hypot(dx, dz) || 1;
  const r = w.ring;
  if (!st.ranged && r && !r.open && !r.ways && b.team !== r.team && !b.inside && r.inside(o.x, o.z)) return false; // first get in
  const gap = d - b.extent(dx / d, dz / d) - o.radius, want = st.ranged ? w.reachOf(b) * 0.9 : 1.2;
  w.turnToward(b, o.x - b.ax, o.z - b.az, 0.08);
  if (gap > want) { const k = gap - want * 0.9; b.tx = b.ax + (dx / d) * k; b.tz = b.az + (dz / d) * k; return true; }
  b.tx = b.ax; b.tz = b.az;
  if (b.cd > 0) return true;
  b.cd = st.ranged ? st.cooldown : 1;
  if (!st.ranged) { hitObstacle(w, o, Math.min(b.count, 20) * 2.4, Math.min(0.2, b.count / 300)); return true; } // axes and torches
  const t = Math.max(0.2, d / st.projSpeed), stone = b.type === UT.Siege;
  w.events.push({ k: 'volley', from: b.id, to: -1, n: b.count, stone, t, at: { x: o.x, z: o.z, r: stone ? 4 : 6 } });
  w.thrown.push({ t: w.time + t, o, dmg: stone ? b.count * 0.7 * st.dmg * st.vsBuilding : b.count * 0.5, fire: stone ? 0 : 0.12 }); // fire arrows
  return true;
}
