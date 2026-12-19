// One World rules on top of the battalion simulation: armies that travel and fight as one, towns that change
// hands and raise men, battles as places where armies have met. There is one clock and one scale: an army on
// the far side of the map is the same battalions, marching the same metres, as the one under the camera.
import { TICK, UNIT_STATS, UT } from '../../core/config';
import { Battalion, Sim, planLine } from '../../core/sim';
import { formArmy } from '../../core/tactics';
import { MARCH, P, Roads, Route, TOWNS, TOWN_FRONT, makeTerrain, nearestTown, placeName } from './geo';

export const NEUTRAL = 2;
export const PRICE = [260, 310, 300, 380, 450];
export const RAISE_TIME = 34;
export const ARMY_MAX = 10;
export const GARRISON_MAX = 4;
export const FIELD_MAX = 6;
/** Armies notice each other, stop marching and form up at this distance between their nearest battalions. */
const CONTACT = 150;
const SPEED0 = UNIT_STATS.map((s) => s.speed * 0.92);
/** Marching files per type: a column about 15 m wide. */
const FILES = [13, 13, 10, 7, 4];
/** Place in the marching column per type: horse first, then swords, pikes, archers, engines. */
const MARCH_ORDER = [2, 1, 3, 0, 4];

const GENERALS = [
  ['Ysolde Marr', 'Bram Tarrow', 'Edric Vance', 'Nell Ashby', 'Corin Hale', 'Maud Ferrow', 'Tam Oxley'],
  ['Gorran Vask', 'Hesta Kroll', 'Odo Rusk', 'Ingra Thorne', 'Varl Dresk', 'Sefa Morn', 'Ulric Pell'],
];

export type ArmyState = 'idle' | 'march' | 'battle';

export class Army {
  state: ArmyState = 'idle';
  /** Alive battalions, refreshed several times a second. */
  bats: Battalion[] = [];
  x = 0; z = 0;
  /** Where this army has been told to go (null = nowhere). */
  goal: { x: number; z: number; town: number; foe: number } | null = null;
  route: Route | null = null;
  /** Distance the head of the column has covered along the route. */
  s = 0;
  /** Each battalion's place behind the head. */
  order: { b: Battalion; back: number }[] = [];
  /** Battle phases: form a line, close in, then every battalion for itself. */
  phase: 'form' | 'advance' | 'melee' = 'form';
  phaseT = 0;
  formed = false;
  /** Stands and receives the enemy instead of going to them. */
  holds = false;
  /** Contact is ignored until this time (an army breaking away). */
  grace = 0;
  /** Last time an enemy was near during a battle. */
  quiet = 0;
  men0 = 0; kills0 = 0;
  peak = 0;
  /** Last time the player was told about a fight of this army. */
  told = -999;
  dead = false;
  constructor(public id: number, public team: number, public name: string, /** Town it belongs to (garrisons only). */ public town = -1) {}
  get garrison() { return this.town >= 0; }
  get men() { let n = 0; for (const b of this.bats) n += b.count; return n; }
  get strength() { let n = 0; for (const b of this.bats) n += b.count * UNIT_STATS[b.type].cost; return n; }
  get label() { return this.garrison ? `${TOWNS[this.town].name} garrison` : this.name; }
}

export class Town {
  owner: number;
  garrison: Army | null = null;
  /** Battalion type being raised (-1 = none). */
  focus = -1;
  timer = 0;
  /** 0..1 progress of `taker` capturing it. */
  capture = 0;
  taker = -1;
  contested = false;
  warned = -999;
  constructor(public id: number, public x: number, public z: number, public name: string, public income: number, public capital: number) {
    this.owner = capital >= 0 ? capital : NEUTRAL;
  }
}

export interface Battle { id: number; x: number; z: number; men: number[]; age: number; seen: number; place: string; }

export interface Alert { id: number; time: number; text: string; x: number; z: number; tone: 'bad' | 'good' | 'info'; urgent: boolean; }

/** The battalion sim with this world's ground, three sides, and one-click orders for whole armies. */
export class OneSim extends Sim {
  roads: Roads;
  world!: OneWorld;
  /** True while the game itself gives orders (so player orders can be told apart). */
  auto = false;
  constructor() {
    const terrain = makeTerrain();
    super({ popCap: 10000, seed: 23, world: { terrain, homes: [TOWNS[0], TOWNS[1], { x: 0, z: 1 }] } });
    this.roads = new Roads(terrain);
    this.econ = false;
    for (const t of this.teams) t.gold = 0;
  }
  protected goAt(x: number, z: number) { return this.roads.goAt(x, z); }

  orderMove(b: Battalion, x: number, z: number, dx: number, dz: number, width?: number, attack = false) {
    super.orderMove(b, x, z, dx, dz, width, attack);
    if (!this.auto) { this.world.manual.add(b.id); b.pace = 1.15; }
  }

  /** A plain right-click: a whole army sent some way off marches by road under its general; anything else walks. */
  orderGroupMove(group: Battalion[], x: number, z: number, attack = false) {
    const rest: Battalion[] = [];
    for (const a of new Set(group.map((b) => this.world.armyOf(b)))) {
      const mine = group.filter((b) => this.world.armyOf(b) === a);
      if (a && !a.garrison && mine.length === a.bats.length && Math.hypot(a.x - x, a.z - z) > 140) this.world.march(a, x, z);
      else rest.push(...mine);
    }
    if (rest.length) super.orderGroupMove(rest, x, z, attack);
  }
}

export class OneWorld {
  readonly sim = new OneSim();
  armies: Army[] = [];
  towns: Town[] = TOWNS.map((t, i) => new Town(i, t.x, t.z, t.name, t.income, t.capital));
  battles: Battle[] = [];
  alerts: Alert[] = [];
  gold = [500, 500, 0];
  /** Battalions under the player's own orders: their general leaves them alone until the fight is over. */
  manual = new Set<number>();
  private byId = new Map<number, Army>();
  private ids = 1;
  private names = [0, 0];
  private tickN = 0;
  /** A route has been worked out this tick. */
  private routing = false;
  /** Who the alerts are written for. */
  me = 0;
  winner = -1;
  /** Bumped when a town changes hands (the map's colour wash listens). */
  ownership = 0;
  /** Teams whose generals break off hopeless fights by themselves (computer players). */
  cautious = [false, true, false];
  get time() { return this.sim.time; }

  constructor() {
    this.sim.world = this;
    for (const t of this.towns) {
      this.garrisonOf(t, TOWNS[t.id].guard >= 3 ? [1, 1, 1, 0, 0] : [1, 0, 1, 0, 0]);
      if (t.owner < 2) t.focus = UT.Sword;
    }
    for (const team of [0, 1]) {
      const c = this.towns[team], m = team ? -1 : 1;
      const starts: [number, number, number[]][] = [[130, -40, [2, 2, 1, 1, 0]], [20, -190, [2, 1, 2, 1, 0]], [210, 130, [1, 2, 2, 0, 1]]];
      for (const [x, z, comp] of starts) this.newArmy(team, c.x + x * m, c.z + z * m, comp, m * 0.7, -m * 0.7);
    }
    this.refresh();
  }

  // ------------------------------------------------------------------ armies

  armyOf(b: Battalion) { return this.byId.get(b.tag); }
  army(id: number) { return this.byId.get(id); }
  field(team: number) { return this.armies.filter((a) => a.team === team && !a.garrison && a.bats.length); }

  private add(a: Army) { this.armies.push(a); this.byId.set(a.id, a); return a; }

  private nextName(team: number) {
    const list = GENERALS[team], used = new Set(this.armies.map((a) => a.name));
    for (let k = 0; k < list.length; k++) { const n = list[this.names[team]++ % list.length]; if (!used.has(n)) return n; }
    return list[0];
  }

  private battalion(a: Army, type: number, x: number, z: number) {
    const b = this.sim.createBattalion(a.team, type, x, z, 0, 1);
    b.count = this.sim.batSize(type); b.forming = false; b.tag = a.id;
    b.selected = a.bats.length > 0 && a.bats.every((q) => q.selected); // joins the player's selection with its army
    this.sim.teams[a.team].typeCount[type] += b.count;
    a.bats.push(b);
    return b;
  }

  private newArmy(team: number, x: number, z: number, comp: number[], fx: number, fz: number) {
    const a = this.add(new Army(this.ids++, team, this.nextName(team)));
    comp.forEach((n, ty) => { for (let k = 0; k < n; k++) this.battalion(a, ty, x, z); });
    this.stand(a, x, z, fx, fz, true);
  }

  private garrisonOf(t: Town, comp?: number[]) {
    if (t.garrison) return t.garrison;
    const a = t.garrison = this.add(new Army(this.ids++, t.owner, '', t.id));
    a.x = t.x; a.z = t.z;
    if (comp) {
      comp.forEach((n, ty) => { for (let k = 0; k < n; k++) this.battalion(a, ty, t.x, t.z); });
      const p = this.post(t);
      this.stand(a, p.x, p.z, p.fx, p.fz, true);
    }
    return a;
  }

  /** Where a town's garrison stands: before the houses, facing the open field. */
  private post(t: Town) {
    const f = TOWN_FRONT[t.id];
    return { x: t.x + f.x * 12, z: t.z + f.z * 12, fx: f.x, fz: f.z };
  }

  /** Draw an army up in line at a spot (teleport = it was always there). */
  private stand(a: Army, x: number, z: number, fx: number, fz: number, teleport = false) {
    const sim = this.sim, bs = a.bats.filter((b) => b.alive && b.count && !this.manual.has(b.id));
    if (!bs.length) return;
    sim.auto = true;
    if (teleport) {
      formArmy(sim, bs, x, z, fx, fz, 130, false, (g, x0, z0, x1, z1) => {
        for (const p of planLine(g, x0, z0, x1, z1)) {
          const b = p.b;
          b.ax = b.tx = b.ox = b.cx = p.x; b.az = b.tz = b.oz = b.cz = p.z;
          b.dx = b.odx = p.fx; b.dz = b.odz = p.fz; b.width = p.width; b.mode = 'idle';
        }
      });
    } else {
      formArmy(sim, bs, x, z, fx, fz, 130, false);
      for (const b of bs) b.pace = 6.2 / UNIT_STATS[b.type].speed;
    }
    sim.auto = false;
  }

  /** Send an army somewhere. Towns attract: a click near one means that town. `foe` chases another army. */
  march(a: Army, x: number, z: number, foe = -1) {
    if (a.garrison || !a.bats.length) return;
    const near = nearestTown(x, z);
    const town = near.d < 120 && foe < 0 ? near.i : -1;
    if (town >= 0) { const p = this.campAt(a, this.towns[town]); x = p.x; z = p.z; }
    a.goal = { x, z, town, foe };
    for (const b of a.bats) this.manual.delete(b.id);
    if (a.state === 'battle') { a.grace = this.time + 14; this.leaveBattle(a); }
    this.setOff(a);
  }

  halt(a: Army) {
    a.goal = null;
    if (a.state !== 'march') return;
    a.state = 'idle'; a.route = null;
    const lead = a.bats[0];
    if (lead) this.stand(a, a.x, a.z, lead.dx, lead.dz);
  }

  /** A free camping spot on a town's field (several armies may share a town). */
  private campAt(a: Army, t: Town): P {
    const f = TOWN_FRONT[t.id], rx = -f.z, rz = f.x;
    if (t.owner !== a.team) return { x: t.x + f.x * 14, z: t.z + f.z * 14 };
    for (const [d, l] of [[62, 0], [40, 150], [40, -150], [120, 40], [130, -120], [130, 190]]) {
      const x = t.x + f.x * d + rx * l, z = t.z + f.z * d + rz * l;
      if (this.sim.terrain.height(x, z) < 0.5) continue;
      if (!this.armies.some((o) => o !== a && !o.garrison && o.bats.length && Math.hypot((o.goal ?? o).x - x, (o.goal ?? o).z - z) < 70)) return { x, z };
    }
    return { x: t.x + f.x * 62, z: t.z + f.z * 62 };
  }

  /** Start marching to the goal. Finding a way costs a few ms, so the computer's armies take turns. */
  private setOff(a: Army) {
    a.state = 'march';
    a.route = null;
    if (a.team === this.me || !this.routing) this.findWay(a);
  }

  private findWay(a: Army) {
    this.routing = true;
    a.route = this.sim.roads.route(a, a.goal!);
    a.s = 0;
    const p = a.route.at(Math.min(40, a.route.len));
    // march order: horse ahead of foot, engines last, and the battalions nearest the way out first
    const rank = (b: Battalion) => MARCH_ORDER[b.type] * 14 + Math.hypot(b.cx - p.x, b.cz - p.z) * 0.35;
    let back = 0;
    a.order = a.bats.filter((b) => b.alive).sort((u, v) => rank(u) - rank(v)).map((b) => {
      const o = { b, back };
      back += Math.ceil(b.count / FILES[b.type]) * b.spacing + 7;
      return o;
    });
  }

  private marchStep(a: Army) {
    const r = a.route!, sim = this.sim;
    const lead = a.order.find((o) => o.b.alive && !this.manual.has(o.b.id));
    if (!lead) { a.state = 'idle'; a.route = null; return; }
    // the head waits if the leading battalion cannot keep up (rough ground, or still falling in)
    const head = r.at(a.s - lead.back);
    const lag = Math.hypot(head.x - lead.b.ax, head.z - lead.b.az);
    const v = MARCH * sim.roads.speedAt(lead.b.ax, lead.b.az);
    a.s += v * TICK * Math.max(0, Math.min(1, 1.6 - lag / 25));
    for (const o of a.order) {
      const b = o.b;
      if (!b.alive || !b.count || this.manual.has(b.id)) continue;
      const s = a.s - o.back;
      if (s < 0) continue; // not its turn yet
      const p = r.at(s + 3), d = Math.hypot(p.x - b.ax, p.z - b.az);
      // straight at the slot while falling in, along the road once there
      const far = d > 14, dx = far ? (p.x - b.ax) / d : p.dx, dz = far ? (p.z - b.az) / d : p.dz;
      b.width = FILES[b.type];
      b.mode = 'move';
      b.ox = b.tx = p.x; b.oz = b.tz = p.z;
      b.odx = dx; b.odz = dz;
      // turn the column gradually
      const cur = Math.atan2(b.dx, b.dz), want = Math.atan2(dx, dz), da = Math.atan2(Math.sin(want - cur), Math.cos(want - cur));
      const ang = cur + Math.max(-0.07, Math.min(0.07, da * 0.2));
      b.dx = Math.sin(ang); b.dz = Math.cos(ang);
      // ease towards the moving slot instead of running to it and stopping
      const go = Math.max(0.25, sim.roads.goAt(b.ax, b.az));
      b.pace = Math.min(v * 1.7, v * 0.2 + d * 2.4) / (SPEED0[b.type] * go);
    }
    if (a.s >= r.len) {
      a.state = 'idle'; a.route = null;
      const e = r.at(r.len), g = a.goal;
      a.goal = null;
      const t = g && g.town >= 0 ? this.towns[g.town] : null;
      const f = t && t.owner === a.team ? TOWN_FRONT[t.id] : { x: e.dx, z: e.dz };
      this.stand(a, e.x, e.z, f.x, f.z);
      if (a.team === this.me && (!t || t.owner === a.team)) this.alert(`${a.label} has reached ${t ? t.name : 'the spot you chose'}`, a.x, a.z, 'info', false);
    }
  }

  // ------------------------------------------------------------------ battle

  /** Enemy battalions within r of a point. */
  private foes(team: number, x: number, z: number, r: number) {
    const out: Battalion[] = [];
    for (const b of this.sim.batList) if (b.team !== team && b.count && Math.abs(b.cx - x) < r && Math.hypot(b.cx - x, b.cz - z) < r) out.push(b);
    return out;
  }

  private gapTo(a: Army, foes: Battalion[]) {
    let g = Infinity;
    for (const b of a.bats) for (const f of foes) g = Math.min(g, Math.hypot(b.cx - f.cx, b.cz - f.cz) - b.radius - f.radius);
    return g;
  }

  private killsOf(a: Army) { let n = 0; for (const b of a.bats) n += b.kills; return n; }

  private enterBattle(a: Army, foes: Battalion[]) {
    a.holds = a.garrison || a.state !== 'march';
    a.state = 'battle';
    a.phase = 'form'; a.formed = false; a.phaseT = a.quiet = this.time;
    a.route = null;
    a.men0 = a.men;
    a.kills0 = this.killsOf(a);
    if (a.team === this.me && this.time - a.told > 50) {
      a.told = this.time;
      const who = this.armyOf(foes[0]), place = placeName(a.x, a.z);
      this.alert(a.holds ? `${a.label} is under attack ${place}` : `${a.label} meets ${who ? who.label : 'the enemy'} ${place}`, a.x, a.z, 'bad', true);
    }
  }

  private leaveBattle(a: Army) {
    a.state = 'idle';
    for (const b of a.bats) { this.manual.delete(b.id); b.pace = 1; }
  }

  private battleStep(a: Army) {
    const sim = this.sim, t = this.time;
    const home = a.garrison ? this.towns[a.town] : null;
    const foes = this.foes(a.team, home ? home.x : a.x, home ? home.z : a.z, home ? 250 : 300)
      .filter((f) => f.team !== NEUTRAL || this.armyOf(f)?.state === 'battle');
    if (!foes.length) {
      if (t - a.quiet < 3) return;
      this.leaveBattle(a);
      const lost = Math.max(0, a.men0 - a.men), killed = Math.max(0, this.killsOf(a) - a.kills0);
      if (a.team === this.me && lost + killed > 20) this.alert(`${a.label} holds the field ${placeName(a.x, a.z)}: ${lost} lost, ${killed} killed`, a.x, a.z, 'good', false);
      if (a.goal) this.resume(a);
      else if (home) { const p = this.post(home); this.stand(a, p.x, p.z, p.fx, p.fz); }
      else this.stand(a, a.x, a.z, a.bats[0].dx, a.bats[0].dz);
      return;
    }
    a.quiet = t;
    let fx = 0, fz = 0, fn = 0;
    for (const f of foes) { fx += f.cx * f.count; fz += f.cz * f.count; fn += f.count; }
    fx /= fn; fz /= fn;
    const dx = fx - a.x, dz = fz - a.z, d = Math.hypot(dx, dz) || 1;
    const gap = this.gapTo(a, foes);

    // computer generals break off a fight they have clearly lost
    if (this.cautious[a.team] && !a.garrison && a.phase === 'melee') {
      let own = 0, his = 0;
      for (const b of sim.batList) {
        if (!b.count || Math.hypot(b.cx - a.x, b.cz - a.z) > 300) continue;
        const s = b.count * UNIT_STATS[b.type].cost;
        if (b.team === a.team) own += s; else his += s;
      }
      const cap = this.towns[a.team];
      if (own < his * 0.38 && Math.hypot(cap.x - a.x, cap.z - a.z) > 320) {
        const to = this.refuge(a);
        if (to) { this.march(a, to.x, to.z); return; }
      }
    }
    const mine = a.bats.filter((b) => b.alive && !this.manual.has(b.id));
    if (!mine.length) return;
    sim.auto = true;
    if (a.phase === 'form') {
      if (!a.formed) {
        // face the enemy where we stand; men run to their places
        a.formed = true;
        formArmy(sim, mine, a.x + (dx / d) * 8, a.z + (dz / d) * 8, dx, dz, 150, false);
        for (const b of mine) b.pace = Math.min(2.6, 6.6 / UNIT_STATS[b.type].speed);
      }
      const late = mine.reduce((m, b) => Math.max(m, Math.hypot(b.ox - b.ax, b.oz - b.az)), 0);
      if (gap < 34) { a.phase = 'melee'; a.phaseT = t; }
      else if (late < 8 || t - a.phaseT > 13) {
        for (const b of mine) if (b.mode === 'move') { b.mode = 'attack'; b.ox = b.ax; b.oz = b.az; b.pace = 1; }
        // whoever was standing here receives the attack; if nobody comes, go and get them
        if (!a.holds || t - a.phaseT > (a.garrison ? 75 : 40)) { a.phase = 'advance'; a.phaseT = t; }
      }
    }
    if (a.phase === 'advance') {
      if (gap < 34) { a.phase = 'melee'; a.phaseT = t; }
      else {
        formArmy(sim, mine, fx - (dx / d) * 6, fz - (dz / d) * 6, dx, dz, 170, true);
        for (const b of mine) b.pace = Math.min(1.6, 5.2 / UNIT_STATS[b.type].speed); // one pace for the whole line
      }
    }
    if (a.phase === 'melee') {
      if (gap > 80) { a.phase = 'form'; a.phaseT = t; a.formed = false; if (!a.garrison) a.holds = false; }
      else for (const b of mine) {
        b.pace = b.type === UT.Cav ? 1.1 : 1.2;
        if (b.mode === 'move') b.mode = 'attack';
        if (b.melee >= 0 || b.engageBat >= 0) continue;
        const ranged = UNIT_STATS[b.type].ranged;
        let best: Battalion | null = null, bs = Infinity;
        for (const f of foes) {
          let s = Math.hypot(f.cx - b.cx, f.cz - b.cz);
          if (b.type === UT.Cav) s += f.type === UT.Pike ? 70 : UNIT_STATS[f.type].ranged ? -50 : 0;
          if (s < bs) { bs = s; best = f; }
        }
        if (!best) continue;
        const ex = best.cx - b.ax, ez = best.cz - b.az, e = Math.hypot(ex, ez) || 1;
        const go = ranged ? Math.max(0, e - UNIT_STATS[b.type].range * 0.75) : e;
        sim.orderMove(b, b.ax + (ex / e) * go, b.az + (ez / e) * go, ex, ez, undefined, true);
      }
    }
    sim.auto = false;
  }

  /** Nearest own town that isn't where the trouble is. */
  private refuge(a: Army): Town | null {
    let best: Town | null = null, bs = Infinity;
    for (const t of this.towns) {
      if (t.owner !== a.team) continue;
      const d = Math.hypot(t.x - a.x, t.z - a.z);
      if (d < 260) continue;
      const s = d + this.foes(a.team, t.x, t.z, 300).length * 300;
      if (s < bs) { bs = s; best = t; }
    }
    return best;
  }

  /** Pick the interrupted march up again after a fight. */
  private resume(a: Army) {
    const g = a.goal!;
    if (g.foe >= 0 && !this.army(g.foe)?.bats.length) { a.goal = null; this.stand(a, a.x, a.z, a.bats[0].dx, a.bats[0].dz); return; }
    if (Math.hypot(g.x - a.x, g.z - a.z) < 40) { a.goal = null; this.stand(a, g.x, g.z, a.bats[0].dx, a.bats[0].dz); return; }
    this.setOff(a);
  }

  // ------------------------------------------------------------------ step

  step() {
    if (this.winner >= 0) return;
    const sim = this.sim, n = this.tickN++;
    this.routing = false;
    if (n % 5 === 0) this.refresh();
    for (const a of this.armies) if (a.state === 'march' && a.bats.length) {
      if (a.route) this.marchStep(a); else if (!this.routing) this.findWay(a);
    }
    this.armies.forEach((a, i) => {
      const turn = n + i * 3;
      if (turn % 10 || !a.bats.length) return;
      if (a.state === 'battle') { if (turn % 20 === 0) this.battleStep(a); return; }
      if (a.grace > this.time) return;
      let foes = this.foes(a.team, a.x, a.z, 420);
      if (!foes.length) return;
      // free towns fight only those who come to take them, and passing armies leave them alone too
      foes = foes.filter((f) => a.team === NEUTRAL ? this.comesFor(this.armyOf(f), a) : f.team !== NEUTRAL || this.comesFor(a, this.armyOf(f)));
      if (foes.length && this.gapTo(a, foes) < CONTACT) { this.enterBattle(a, foes); this.battleStep(a); }
    });
    if (n % 60 === 0) for (const a of this.armies) {
      // chasing another army: keep the route pointed at it
      const g = a.goal;
      if (!g || g.foe < 0 || a.state !== 'march') continue;
      const f = this.army(g.foe);
      if (!f || !f.bats.length) { this.halt(a); continue; }
      if (Math.hypot(f.x - g.x, f.z - g.z) > 60) { g.x = f.x; g.z = f.z; this.setOff(a); }
    }
    if (n % 10 === 0) { this.capture(0.5); this.findBattles(); }
    if (n % 20 === 0) this.economy();
    sim.step();
    for (const e of sim.events) if (e.k === 'gone') this.manual.delete(e.bat);
  }

  /** Is this army here to take the free garrison's town? Anything that stands close by counts. */
  private comesFor(a: Army | undefined, g: Army | undefined) {
    if (!a || !g || !g.garrison) return false;
    if (g.state === 'battle' && a.state === 'battle') return true;
    const t = this.towns[g.town];
    if (a.goal) return a.goal.town === t.id || a.goal.foe === g.id || Math.hypot(a.goal.x - t.x, a.goal.z - t.z) < 160;
    return Math.hypot(a.x - t.x, a.z - t.z) < 150;
  }

  private refresh() {
    const lists = new Map<number, Battalion[]>();
    for (const b of this.sim.batList) {
      if (!b.count) continue;
      const l = lists.get(b.tag);
      if (l) l.push(b); else lists.set(b.tag, [b]);
    }
    let gone = false;
    for (const a of this.armies) {
      const had = a.bats.length;
      a.bats = lists.get(a.id) ?? [];
      let x = 0, z = 0, n = 0;
      for (const b of a.bats) { x += b.cx * b.count; z += b.cz * b.count; n += b.count; }
      if (n) { a.x = x / n; a.z = z / n; a.peak = Math.max(a.peak, a.strength); continue; }
      if (a.garrison) { a.state = 'idle'; if (this.towns[a.town].garrison !== a) a.dead = gone = true; continue; }
      if (!had) continue;
      a.dead = gone = true;
      if (a.team === this.me) this.alert(`${a.name}'s army has been destroyed ${placeName(a.x, a.z)}`, a.x, a.z, 'bad', true);
      else this.alert(`${a.name}'s army is destroyed ${placeName(a.x, a.z)}`, a.x, a.z, 'good', false);
    }
    if (!gone) return;
    for (const a of this.armies) if (a.dead) this.byId.delete(a.id);
    this.armies = this.armies.filter((a) => !a.dead);
  }

  private capture(dt: number) {
    for (const t of this.towns) {
      const men = [0, 0, 0];
      for (const b of this.sim.batList) if (b.count && Math.abs(b.cx - t.x) < 85 && Math.hypot(b.cx - t.x, b.cz - t.z) < 85) men[b.team] += b.count;
      const taker = men[0] > 0 && t.owner !== 0 ? 0 : men[1] > 0 && t.owner !== 1 ? 1 : -1;
      const others = taker < 0 ? 0 : men[0] + men[1] + men[2] - men[taker];
      t.contested = taker >= 0 && others > 0;
      if (taker >= 0 && !others && men[taker] > 15) {
        if (t.taker !== taker) { t.taker = taker; t.capture = 0; if (t.owner === this.me) this.alert(`${t.name} is being taken!`, t.x, t.z, 'bad', true); }
        t.capture += dt / (t.capital >= 0 ? 20 : 9);
        if (t.capture >= 1) this.take(t, taker);
      } else if (!t.contested && t.capture > 0) { t.capture = Math.max(0, t.capture - dt / 9); if (!t.capture) t.taker = -1; }
      // warn the player when a field army closes in on one of his towns
      if (t.owner === this.me && this.time - t.warned > 75) {
        const a = this.armies.find((o) => o.team === 1 - this.me && !o.garrison && o.goal?.town === t.id && Math.hypot(o.x - t.x, o.z - t.z) < 620);
        if (a) { t.warned = this.time; this.alert(`${a.name} is marching on ${t.name} with ${a.men} men`, t.x, t.z, 'bad', false); }
      }
    }
  }

  private take(t: Town, team: number) {
    const from = t.owner;
    t.owner = team; t.capture = 0; t.taker = -1; t.timer = 0;
    t.focus = UT.Pike;
    t.garrison = null;
    this.gold[team] += 150;
    this.ownership++;
    if (team === this.me) this.alert(`${t.name} is ours (+150 gold)`, t.x, t.z, 'good', false);
    else this.alert(from === this.me ? `${t.name} has fallen to the enemy` : `The enemy has taken ${t.name}`, t.x, t.z, from === this.me ? 'bad' : 'info', from === this.me);
    if (t.capital >= 0 && t.capital !== team) this.winner = team;
  }

  // ------------------------------------------------------------------ towns

  men(team: number) { let n = 0; for (const b of this.sim.batList) if (b.team === team) n += b.count; return n; }
  cap(team: number) { let n = 2900; for (const t of this.towns) if (t.owner === team) n += 560; return n; }
  income(team: number) { let n = 0; for (const t of this.towns) if (t.owner === team) n += t.income; return n; }

  /** Idle friendly armies camped at a town, smallest first. */
  camped(t: Town) {
    return this.armies.filter((a) => !a.garrison && a.team === t.owner && a.state === 'idle' && a.bats.length && Math.hypot(a.x - t.x, a.z - t.z) < 230)
      .sort((a, b) => a.bats.length - b.bats.length);
  }

  private economy() {
    for (const team of [0, 1]) this.gold[team] += this.income(team);
    const men = [this.men(0), this.men(1)], cap = [this.cap(0), this.cap(1)];
    for (const t of this.towns) {
      const team = t.owner;
      if (team > 1) continue;
      const host = this.camped(t), foe = this.foes(team, t.x, t.z, 220).length > 0;
      // an army resting at a friendly town makes good its losses
      if (!foe) for (const a of host) {
        let fed = 0;
        for (const b of a.bats) {
          const k = Math.min(5, this.sim.batSize(b.type) - b.count), cost = k * (PRICE[b.type] / this.sim.batSize(b.type)) * 0.6;
          if (k <= 0 || fed >= 3 || this.gold[team] < cost || men[team] + k > cap[team]) continue;
          this.gold[team] -= cost; b.count += k; men[team] += k; fed++;
          this.sim.teams[team].typeCount[b.type] += k;
          this.sim.events.push({ k: 'spawn', bat: b.id, n: k, x: t.x, z: t.z });
        }
      }
      if (t.focus < 0) { t.timer = 0; continue; }
      const room = host.find((a) => a.bats.length < ARMY_MAX), g = t.garrison;
      if (t.timer <= 0) {
        const full = !room && g && g.bats.length >= GARRISON_MAX;
        if (full || foe || this.gold[team] < PRICE[t.focus] || men[team] + this.sim.batSize(t.focus) > cap[team]) continue;
        this.gold[team] -= PRICE[t.focus];
        t.timer = RAISE_TIME;
      }
      t.timer -= 1;
      if (t.timer > 0) continue;
      // the first battalion guards the town; after that they join an army camped there
      const a = room && g && g.bats.length ? room : this.garrisonOf(t);
      const f = TOWN_FRONT[t.id];
      const b = this.battalion(a, t.focus, t.x - f.x * 24, t.z - f.z * 24);
      men[team] += b.count;
      b.dx = b.odx = f.x; b.dz = b.odz = f.z;
      if (a.state !== 'idle') continue;
      if (a.garrison) { const p = this.post(t); this.stand(a, p.x, p.z, p.fx, p.fz); } else this.stand(a, a.x, a.z, f.x, f.z);
    }
  }

  /** A town's garrison takes the field as a new army under a new general. */
  raiseArmy(t: Town) {
    const g = t.garrison;
    if (!g || g.bats.length < 2 || g.state === 'battle' || this.field(t.owner).length >= FIELD_MAX) return null;
    const a = this.add(new Army(this.ids++, t.owner, this.nextName(t.owner)));
    for (const b of g.bats) b.tag = a.id;
    this.refresh();
    const p = this.campAt(a, t), f = TOWN_FRONT[t.id];
    this.stand(a, p.x, p.z, f.x, f.z);
    return a;
  }

  /** An army camped at a town takes over its garrison (as many battalions as it has room for). */
  takeGarrison(a: Army, t: Town, leave = 0) {
    const g = t.garrison;
    if (!g || g.state === 'battle') return 0;
    const n = Math.max(0, Math.min(g.bats.length - leave, ARMY_MAX - a.bats.length));
    if (!n) return 0;
    const on = a.bats.every((q) => q.selected);
    for (const b of g.bats.slice(-n)) { b.tag = a.id; b.selected = on; }
    this.refresh();
    if (a.state === 'idle') this.stand(a, a.x, a.z, TOWN_FRONT[t.id].x, TOWN_FRONT[t.id].z);
    return n;
  }

  // ------------------------------------------------------------------ battles and news

  private findBattles() {
    const spots: { x: number; z: number; men: number[]; n: number }[] = [];
    for (const b of this.sim.batList) {
      if (!b.count || (b.melee < 0 && b.engageBat < 0)) continue;
      let s = spots.find((q) => Math.hypot(q.x / q.n - b.cx, q.z / q.n - b.cz) < 260);
      if (!s) { s = { x: 0, z: 0, men: [0, 0, 0], n: 0 }; spots.push(s); }
      s.x += b.cx; s.z += b.cz; s.n++;
    }
    for (const s of spots) {
      const x = s.x / s.n, z = s.z / s.n;
      for (const b of this.sim.batList) if (b.count && Math.hypot(b.cx - x, b.cz - z) < 280) s.men[b.team] += b.count;
      let m = this.battles.find((q) => Math.hypot(q.x - x, q.z - z) < 300);
      if (!m) { m = { id: this.ids++, x, z, men: s.men, age: 0, seen: this.time, place: placeName(x, z) }; this.battles.push(m); }
      m.x += (x - m.x) * 0.3; m.z += (z - m.z) * 0.3; m.men = s.men; m.seen = this.time; m.age += 0.5;
    }
    this.battles = this.battles.filter((m) => this.time - m.seen < 4);
  }

  private alert(text: string, x: number, z: number, tone: Alert['tone'], urgent: boolean) {
    this.alerts.push({ id: this.ids++, time: this.time, text, x, z, tone, urgent });
    if (this.alerts.length > 60) this.alerts.shift();
  }
}
