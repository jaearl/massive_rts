// The living campaign: towns, armies on the march, money, sieges and the battles they cause. Headless and continuous:
// update(days, battleSeconds) takes any small step, so each prototype decides how fast time runs.
import { BT, UNIT_STATS } from '../../core/config';
import { rng } from '../../core/terrain';
import { BAT_SIZE, Battle, Force, GARRISON, Unit, rankFor, townOn } from './battle';
import { fieldTerrainSlowly } from './field';
import { BLUE, CAPITAL, FACTION_NAMES, NEUTRAL, P2, RED, ROAD_LINES, Realm, TOWNS, TownDef } from './map';
import { Strategist } from './strategy';

/** Map units an army covers in a day on open ground (roads are ~1.6x). */
export const MARCH = 22;
export const MAX_BATS = 22;
export const MAX_ARMIES = 6;
/** People a town needs before it walls itself in, and the days that takes. */
export const WALL_POP = 3000, WALL_DAYS = 8;
export const TOWER_COST = 180, ARMY_COST = 200, MAX_TOWERS = 8;
/** Gold for a full battalion of each type. */
export const BAT_COST = UNIT_STATS.map((s, t) => Math.round((s.cost * BAT_SIZE[t]) / 100) * 10);
const MEET = 11, JOIN = 17;

const LEADERS = [
  ['Isolde Marrack', 'Tobin Feldgate', 'Oswin Harke', 'Maud Tressel', 'Perrin Lisk', 'Annis Corrow', 'Edric Holt', 'Wenna Dray'],
  ['Varro Keld', 'Hesk Aldane', 'Ysolt Graven', 'Brune Skarrow', 'Dorn Keverel', 'Cassia Thole', 'Ragn Omber', 'Lute Varrick'],
];

export interface Goal { kind: 'point' | 'town' | 'army'; id: number; x: number; z: number; }

export class Army {
  units: Unit[] = [];
  fx = 1; fz = 0;
  state: 'idle' | 'march' | 'battle' | 'flee' = 'idle';
  path: P2[] = [];
  leg = 0;
  goal: Goal | null = null;
  battle = -1;
  alive = true;
  /** Beaten armies cannot be caught again before this day. */
  safeUntil = 0;
  repath = 0;
  constructor(public id: number, public faction: number, public name: string, public x: number, public z: number) {}
  get men() { let n = 0; for (const u of this.units) n += u.count; return Math.round(n); }
  get power() { return powerOf(this.units); }
  get full() { let n = 0; for (const u of this.units) n += BAT_SIZE[u.type]; return n; }
}
export const powerOf = (us: Unit[]) => { let p = 0; for (const u of us) p += u.count * UNIT_STATS[u.type].cost * (1 + u.rank * 0.15); return p; };
export const newUnit = (type: number, full = 1): Unit => ({ type, count: Math.round(BAT_SIZE[type] * full), kills: 0, rank: 0 });

export class Town {
  owner: number;
  garrison: Unit[] = [];
  towers: number;
  /** Battalions that can be raised here right now. */
  levies: number;
  /** Recruits called up: they stand under arms in the town, defend it, and go along when an army is raised here. */
  called: Unit[] = [];
  private turn = 0;
  /** taxes: more gold; those called up go home. levies: recruits turn out, and more come forward. */
  focus: 'taxes' | 'levies' = 'taxes';
  battle = -1;
  /** Townspeople. At WALL_POP they start on walls; `work` is how far those are (1 = standing). */
  pop: number;
  work: number;
  private readonly born: number;
  private regrow = 0;
  constructor(public id: number, public def: TownDef) {
    this.owner = def.owner; this.towers = def.towers; this.levies = this.maxLevies;
    this.pop = this.born = def.kind === 'capital' ? 9200 : def.kind === 'fort' ? 1700 + def.income * 25 : 1000 + def.income * 100;
    this.work = def.kind === 'town' ? 0 : 1;
  }
  get walls() { return this.work >= 1; }
  /** Busy putting walls up (or mending them). */
  get walling() { return !this.walls && (this.pop >= WALL_POP || this.def.kind !== 'town'); }
  get x() { return this.def.x; }
  get z() { return this.def.z; }
  get name() { return this.def.name; }
  get maxLevies() { return this.def.kind === 'capital' ? 6 : 3; }
  get income() { return this.def.income * Math.min(1.6, 0.7 + 0.3 * (this.pop / this.born)) * (this.focus === 'taxes' ? 1.4 : 0.7); }
  get power() { return powerOf(this.defenders) * (1.12 + this.towers * 0.035) * (this.walls ? 1.3 : 1) + this.towers * 300 + 500 + (this.walls ? 1500 : 0); }
  get men() { let n = 0; for (const u of this.defenders) n += u.count; return Math.round(n); }
  get defenders() { return this.called.length ? [...this.garrison, ...this.called] : this.garrison; }
  /** Battalions that could be had here now, under arms or not. */
  get recruits() { return this.levies + this.called.length; }
  /** One battalion leaves for an army. */
  take(type: number) {
    if (this.levies >= 1) { this.levies--; return; }
    const k = this.called.findIndex((u) => u.type === type);
    this.called.splice(k < 0 ? this.called.length - 1 : k, 1);
  }
  grow(d: number) {
    if (this.battle >= 0) return;
    this.pop += this.pop * 0.012 * (1 - this.pop / (this.def.kind === 'capital' ? 16000 : 8000)) * (this.focus === 'taxes' ? 1 : 0.6) * d;
    if (this.walling) this.work = Math.min(1, this.work + d / WALL_DAYS);
    this.levies = Math.min(this.maxLevies, this.levies + (d / (this.def.kind === 'capital' ? 7 : 12)) * (this.focus === 'levies' ? 2.5 : 1));
    this.turn += d;
    if (this.focus === 'levies') {
      if (this.levies < 1 || this.called.length >= this.maxLevies) this.turn = Math.min(this.turn, 0.1);
      else if (this.turn > 0.15) { this.turn = 0; this.levies--; this.called.push(newUnit([0, 2, 1][this.called.length % 3])); }
    } else if (this.called.length && this.turn > 0.15) { this.turn = 0; this.called.pop(); this.levies = Math.min(this.maxLevies, this.levies + 1); }
    for (const u of this.defenders) u.count = Math.min(BAT_SIZE[u.type], u.count + BAT_SIZE[u.type] * 0.05 * d);
    this.regrow += d;
    if (this.regrow > 14) { this.regrow = 0; if (this.garrison.length < this.def.guard) this.garrison.push(newUnit([0, 2, 1][this.garrison.length % 3], 0.4)); }
  }
}

export interface CampaignEvent {
  kind: 'battle' | 'result' | 'capture' | 'threat' | 'info' | 'reinforce' | 'victory';
  text: string; x: number; z: number;
  /** Worth slowing down for. */
  big: boolean;
  battle: number; day: number; good: boolean;
}

export interface Report { title: string; won: boolean; text: string; }

/** An ongoing battle with its campaign context. */
export class BattleSite {
  armies: [number[], number[]] = [[], []];
  report: Report | null = null;
  /** Real seconds the armies still take to draw up: time for the player to get there. */
  hold = 0;
  /** `factions`: who is behind each side of the simulation. */
  constructor(public id: number, public battle: Battle, public x: number, public z: number, public town: Town | null, public factions: [number, number], public title: string) {}
  sideOf(f: number) { return this.factions.indexOf(f); }
  get player() { return this.factions.includes(BLUE); }
  /** Not a battle: we came down to look at a town or an army. */
  get visit() { return !!this.battle.spec.visit; }
}

export interface CampaignOptions { seed?: number; /** Let the computer play blue too (testing). */ autoBlue?: boolean; }

export class Campaign {
  readonly realm = new Realm();
  readonly random: () => number;
  day = 0;
  gold = [420, 420];
  towns: Town[];
  armies: Army[] = [];
  battles: BattleSite[] = [];
  events: CampaignEvent[] = [];
  winner = -1;
  strategists: (Strategist | null)[];
  /** Battles fought so far (testing). */
  fought = 0;
  private nextArmy = 0; private nextBattle = 0; private names = [0, 0];
  private lastThreat = new Map<string, number>();

  constructor(o: CampaignOptions = {}) {
    this.random = rng((o.seed ?? 1) * 7919 + 3);
    this.towns = TOWNS.map((d, i) => new Town(i, d));
    const mix = [0, 2, 1, 0, 2];
    for (const t of this.towns) for (let i = 0; i < t.def.guard; i++) t.garrison.push(newUnit(mix[(i + t.id) % mix.length], 0.75 + this.random() * 0.25));
    const start = (f: number, town: number, dx: number, dz: number, comp: number[]) => {
      const t = this.towns[town], a = this.newArmy(f, t.x + dx, t.z + dz);
      comp.forEach((n, ty) => { for (let i = 0; i < n; i++) a.units.push(newUnit(ty)); });
    };
    start(BLUE, 0, 12, -14, [3, 3, 2, 2, 0]);
    start(BLUE, 1, 10, -14, [2, 1, 2, 1, 0]);
    start(RED, 13, -12, 14, [3, 3, 2, 2, 0]);
    start(RED, 12, -14, 10, [2, 1, 2, 1, 0]);
    this.strategists = [o.autoBlue ? new Strategist(this, BLUE) : null, new Strategist(this, RED)];
  }

  // ------------------------------------------------------------------ queries

  army(id: number) { return this.armies.find((q) => q.id === id && q.alive); }
  townAt(x: number, z: number, r = 20) { return this.towns.find((t) => Math.hypot(t.x - x, t.z - z) < r); }
  townsOf(f: number) { return this.towns.filter((t) => t.owner === f); }
  armiesOf(f: number) { return this.armies.filter((a) => a.faction === f); }
  site(id: number) { return this.battles.find((b) => b.id === id); }
  upkeep(f: number) { let s = 0; for (const a of this.armies) if (a.faction === f) s += a.units.length * 0.6; return s; }
  income(f: number) { let s = 0; for (const t of this.towns) if (t.owner === f) s += t.income; return s - this.upkeep(f); }
  /** Days of marching left. */
  eta(a: Army) {
    let d = 0, px = a.x, pz = a.z;
    for (let i = a.leg; i < a.path.length; i++) { const p = a.path[i]; d += Math.hypot(p.x - px, p.z - pz) * this.realm.costAt(p.x, p.z); px = p.x; pz = p.z; }
    return d / MARCH;
  }

  /** Days until a marching army is close enough to join the battle at the end of its road. */
  etaBattle(a: Army) {
    const g = a.path[a.path.length - 1];
    let x = a.x, z = a.z, d = 0;
    for (let i = a.leg; g && i < a.path.length;) {
      if (Math.hypot(g.x - x, g.z - z) <= JOIN) break;
      const p = a.path[i], l = Math.hypot(p.x - x, p.z - z), s = Math.min(l, 1.5);
      if (l < 1e-3) { i++; continue; }
      d += s * this.realm.costAt(x, z);
      x += ((p.x - x) / l) * s; z += ((p.z - z) / l) * s;
      if (s >= l - 1e-6) i++;
    }
    return d / MARCH;
  }

  say(kind: CampaignEvent['kind'], text: string, x: number, z: number, o: Partial<CampaignEvent> = {}) {
    this.events.push({ kind, text, x, z, big: false, battle: -1, day: this.day, good: true, ...o });
    if (this.events.length > 200) this.events.splice(0, 100);
  }

  // ------------------------------------------------------------------ orders

  private newArmy(f: number, x: number, z: number) {
    const a = new Army(this.nextArmy++, f, LEADERS[f][this.names[f]++ % LEADERS[f].length], x, z);
    this.armies.push(a);
    return a;
  }

  /** Why this army cannot take orders (null = it can). */
  blocker(a: Army): string | null {
    return !a.alive ? 'gone' : a.state === 'battle' ? 'in battle' : a.state === 'flee' ? 'fleeing' : null;
  }

  /** March to a point, a town (assault it if it is not ours) or after an enemy army. Returns a remark for the player. */
  order(a: Army, x: number, z: number, kind: Goal['kind'] = 'point', id = -1): string | null {
    if (this.blocker(a)) return null;
    const note = this.route(a, { kind, id, x, z });
    if (note === false) return 'There is no way there';
    a.state = 'march';
    return note;
  }

  halt(a: Army) { if (this.blocker(a)) return; a.state = 'idle'; a.goal = null; a.path = []; }

  /** Find a road; if a hostile town bars every way, it becomes the target. False = no way at all. */
  private route(a: Army, goal: Goal): string | null | false {
    const hostile = this.towns.filter((t) => t.owner !== a.faction && !(goal.kind === 'town' && goal.id === t.id) && Math.hypot(t.x - goal.x, t.z - goal.z) > 19);
    let p = this.realm.path(a, goal, a.state === 'flee' ? [] : hostile), note: string | null = null;
    if (!p) {
      p = this.realm.path(a, goal);
      if (!p) return false;
      for (const q of p) {
        const t = hostile.find((h) => Math.hypot(h.x - q.x, h.z - q.z) < 14);
        if (!t) continue;
        goal = { kind: 'town', id: t.id, x: t.x, z: t.z };
        p = this.realm.path(a, goal) ?? p;
        note = `${t.name} bars the way: we must take it first`;
        break;
      }
    }
    a.goal = goal; a.path = p; a.leg = 1; a.repath = 0;
    return note;
  }

  hireBlocker(a: Army, type: number): string | null {
    const t = this.townAt(a.x, a.z);
    if (!t || t.owner !== a.faction) return 'the army must stand in one of our towns';
    if (a.state === 'battle' || t.battle >= 0) return 'in battle';
    if (a.units.length >= MAX_BATS) return 'the army is full';
    if (t.recruits < 1) return `no recruits left in ${t.name} for now`;
    if (this.gold[a.faction] < BAT_COST[type]) return `needs ${BAT_COST[type]} gold`;
    return null;
  }
  hire(a: Army, type: number) {
    if (this.hireBlocker(a, type)) return false;
    const t = this.townAt(a.x, a.z)!;
    t.take(type); this.gold[a.faction] -= BAT_COST[type];
    a.units.push(newUnit(type));
    return true;
  }
  raiseBlocker(t: Town, f: number): string | null {
    if (t.owner !== f) return 'not ours';
    if (t.battle >= 0) return 'under attack';
    if (t.recruits < 1) return 'no recruits left for now';
    if (this.armiesOf(f).length >= MAX_ARMIES) return `${MAX_ARMIES} armies at most`;
    const cost = this.levyFor(t, f).cost;
    if (this.gold[f] < cost) return `needs ${cost} gold`;
    return null;
  }
  /** Who would march with a new army: everybody called up here, as far as the gold goes, or else one battalion of recruits. */
  levyFor(t: Town, f: number) {
    const units = [t.called[0] ?? newUnit(0)];
    let cost = ARMY_COST + BAT_COST[units[0].type];
    for (const u of t.called.slice(1, MAX_BATS)) if (cost + BAT_COST[u.type] <= this.gold[f]) { units.push(u); cost += BAT_COST[u.type]; }
    return { units, cost };
  }
  raiseArmy(t: Town, f: number) {
    if (this.raiseBlocker(t, f)) return null;
    const { units, cost } = this.levyFor(t, f);
    this.gold[f] -= cost;
    if (t.called.length) t.called = t.called.filter((u) => !units.includes(u)); else t.levies--;
    const a = this.newArmy(f, t.x + 9, t.z + 11);
    a.units.push(...units);
    return a;
  }
  towerBlocker(t: Town, f: number): string | null {
    return t.owner !== f ? 'not ours' : t.battle >= 0 ? 'under attack' : t.towers >= MAX_TOWERS ? 'fully fortified' : this.gold[f] < TOWER_COST ? `needs ${TOWER_COST} gold` : null;
  }
  buildTower(t: Town, f: number) {
    if (this.towerBlocker(t, f)) return false;
    this.gold[f] -= TOWER_COST; t.towers++;
    return true;
  }
  /** Two armies standing together become one (b joins a). */
  merge(a: Army, b: Army) {
    if (a === b || a.faction !== b.faction || this.blocker(a) || this.blocker(b) || Math.hypot(a.x - b.x, a.z - b.z) > 26) return false;
    if (a.units.length + b.units.length > MAX_BATS) return false;
    a.units.push(...b.units); b.units = [];
    this.disband(b);
    return true;
  }
  private disband(a: Army) { a.alive = false; const k = this.armies.indexOf(a); if (k >= 0) this.armies.splice(k, 1); }

  // ------------------------------------------------------------------ time

  /** Let `days` pass on the map and `seconds` pass in every battle, over `real` seconds in front of the screen. */
  update(days: number, seconds: number, real = 0) {
    if (this.winner < 0) {
      let left = days;
      while (left > 1e-12) { const d = Math.min(left, 0.08); left -= d; this.tick(d); }
      this.watchThreats();
    }
    for (const s of [...this.battles]) {
      if (s.hold > 0) { s.hold -= real; continue; }
      if (seconds > 0) s.battle.advance(seconds);
      const my = s.sideOf(BLUE);
      if (my >= 0) for (const n of s.battle.news) this.say(n.arrival ? 'reinforce' : 'info', n.text, s.x, s.z, { battle: s.id, good: (n.side === my) === n.arrival });
      s.battle.news.length = 0;
      if (s.battle.over) this.conclude(s);
    }
  }

  private tick(d: number) {
    this.day += d;
    for (const f of [BLUE, RED]) this.gold[f] = Math.max(0, this.gold[f] + this.income(f) * d);
    for (const t of this.towns) {
      const was = t.walls, busy = t.walling;
      t.grow(d);
      if (t.owner !== BLUE) continue;
      if (t.walling && !busy) this.say('info', `${t.name} has ${WALL_POP.toLocaleString('en')} people and starts building walls`, t.x, t.z);
      if (t.walls && !was) this.say('info', `The walls of ${t.name} are finished`, t.x, t.z);
    }
    for (const a of [...this.armies]) if (a.alive) this.moveArmy(a, d);
    this.meetings();
    for (const s of this.strategists) s?.update(d);
  }

  private moveArmy(a: Army, d: number) {
    if (a.state === 'idle') {
      // rest in an own town: ranks fill up again
      const t = this.townAt(a.x, a.z);
      if (t && t.owner === a.faction && t.battle < 0) for (const u of a.units) if (u.count < BAT_SIZE[u.type]) u.count = Math.min(BAT_SIZE[u.type], u.count + BAT_SIZE[u.type] * 0.05 * d);
      return;
    }
    if (a.state === 'battle') return;
    if (a.goal?.kind === 'army' && a.state === 'march') {
      const e = this.army(a.goal.id);
      if (!e) { this.halt(a); return; }
      a.repath += d;
      if (a.repath > 0.6 && Math.hypot(e.x - a.goal.x, e.z - a.goal.z) > 6 && this.route(a, { kind: 'army', id: e.id, x: e.x, z: e.z }) === false) { this.halt(a); return; }
    }
    let go = MARCH * d * (a.state === 'flee' ? 1.35 : 1);
    while (go > 0 && a.leg < a.path.length) {
      const p = a.path[a.leg], dx = p.x - a.x, dz = p.z - a.z, L = Math.hypot(dx, dz);
      if (L < 1e-3) { a.leg++; continue; }
      const c = this.realm.costAt(a.x, a.z), s = Math.min(L, go / c);
      a.x += (dx / L) * s; a.z += (dz / L) * s;
      a.fx = dx / L; a.fz = dz / L;
      go -= s * c;
      if (s >= L - 1e-6) a.leg++;
    }
    if (a.leg >= a.path.length) {
      a.state = 'idle'; a.path = [];
      if (a.goal?.kind !== 'town' || this.towns[a.goal.id].owner === a.faction) a.goal = null;
    }
  }

  private meetings() {
    const list = this.armies;
    // arriving next to a battle our side is in: join it
    for (const a of list) {
      if (a.state === 'battle' || a.state === 'flee') continue;
      for (const s of this.battles) {
        if (Math.hypot(a.x - s.x, a.z - s.z) > JOIN) continue;
        const side = s.sideOf(a.faction);
        if (side >= 0 && !s.battle.over && !s.battle.sides[side].routing) { this.join(s, a, side); break; }
      }
    }
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (a.faction === b.faction || a.state === 'battle' || b.state === 'battle' || a.state === 'flee' || b.state === 'flee') continue;
      if (a.safeUntil > this.day || b.safeUntil > this.day || Math.hypot(a.x - b.x, a.z - b.z) > MEET) continue;
      // whoever was moving towards the other attacks
      const toB = a.state === 'march' ? (b.x - a.x) * a.fx + (b.z - a.z) * a.fz : -1, toA = b.state === 'march' ? (a.x - b.x) * b.fx + (a.z - b.z) * b.fz : -1;
      const [att, def] = toB >= toA ? [a, b] : [b, a];
      const t = this.towns.find((q) => q.owner === def.faction && q.battle < 0 && Math.hypot(q.x - def.x, q.z - def.z) < 15);
      this.startBattle(att, t ?? null, def);
      return;
    }
    for (const a of list) {
      if (a.state === 'battle' || a.state === 'flee' || a.goal?.kind !== 'town') continue;
      const t = this.towns[a.goal.id];
      if (t.owner === a.faction || t.battle >= 0 || Math.hypot(a.x - t.x, a.z - t.z) > 12) continue;
      const def = list.find((b) => b.faction === t.owner && b.state !== 'battle' && b.state !== 'flee' && Math.hypot(b.x - t.x, b.z - t.z) < 22) ?? null;
      this.startBattle(a, t, def);
      return;
    }
  }

  private force(a: Army, x: number, z: number): Force {
    let dx = a.x - x, dz = a.z - z, l = Math.hypot(dx, dz);
    if (l < 2) { dx = -a.fx; dz = -a.fz; l = 1; }
    return { id: a.id, name: a.name, units: a.units.map((u) => ({ ...u, count: Math.round(u.count) })), from: { x: dx / l, z: dz / l } };
  }

  private enter(a: Army, s: BattleSite, side: number) { a.state = 'battle'; a.battle = s.id; a.path = []; a.goal = null; s.armies[side].push(a.id); }

  private startBattle(att: Army, town: Town | null, def: Army | null) {
    const x = town ? town.x : (att.x + def!.x) / 2, z = town ? town.z : (att.z + def!.z) / 2;
    const df = town ? town.owner : def!.faction;
    // the player is always side 0 of the simulation; otherwise neutral is 0 and red is 1
    const ds = df === BLUE || (df === NEUTRAL && att.faction !== BLUE) ? 0 : 1;
    const factions: [number, number] = ds === 0 ? [df, att.faction] : [att.faction, df];
    const forces: [Force[], Force[]] = [[], []];
    const A = this.force(att, x, z), back = { x: -A.from.x, z: -A.from.z };
    forces[1 - ds].push(A);
    if (town && town.defenders.length) forces[ds].push({ id: GARRISON, name: `${town.name}'s garrison`, units: town.defenders.map((u) => ({ ...u, count: Math.round(u.count) })), from: back });
    if (def) forces[ds].push({ ...this.force(def, x, z), from: back });
    if (!forces[ds].length) forces[ds].push({ id: GARRISON, name: `${town!.name}'s watch`, units: [newUnit(0, 0.25)], from: back });
    const title = town ? `Assault on ${town.name}` : `Battle ${this.near(x, z)}`;
    const id = this.nextBattle++;
    const battle = new Battle({ id, seed: 100 + Math.floor(this.random() * 1e6), place: this.realm.place(x, z), title, defender: ds, towers: town?.towers ?? 0, assault: !!town, walls: !!town?.walls, people: town?.pop, forces });
    const s = new BattleSite(id, battle, x, z, town, factions, title);
    if (s.player && !this.strategists[BLUE]) s.hold = 10;
    this.battles.push(s);
    this.enter(att, s, 1 - ds);
    if (def) this.enter(def, s, ds);
    if (town) town.battle = id;
    if (s.player) this.say('battle', att.faction === BLUE ? `${att.name} attacks: ${title}` : `${att.name} of ${FACTION_NAMES[RED]} attacks us! ${title}`, x, z, { big: true, battle: id, good: att.faction === BLUE });
    else this.say('info', title, x, z, { battle: id });
  }

  private join(s: BattleSite, a: Army, side: number) {
    const f = this.force(a, s.x, s.z);
    this.enter(a, s, side);
    s.battle.deploy(f, side, false);
  }

  /** The ground around a town or an army at peace, with everybody who is there. */
  *visitSite(o: Town | Army): Generator<void, BattleSite> {
    const town = o instanceof Town ? o : null, owner = o instanceof Town ? o.owner : o.faction;
    const here = town ? this.armies.filter((a) => a.faction === owner && a.state !== 'battle' && Math.hypot(a.x - town.x, a.z - town.z) < 24) : [o as Army];
    const road = town ? this.roadFrom(town) : { x: o instanceof Army ? o.fx : 1, z: o instanceof Army ? o.fz : 0 };
    const forces: Force[] = here.map((a) => ({ ...this.force(a, o.x, o.z), from: road }));
    if (town?.garrison.length) forces.unshift({ id: GARRISON, name: `${town.name}'s garrison`, units: town.garrison.map((u) => ({ ...u, count: Math.round(u.count) })), from: road });
    const title = town ? town.name : `${(o as Army).name}'s army`;
    const seed = 5000 + o.id * 17 + (town ? 0 : 900 + Math.round(o.x / 40) * 31 + Math.round(o.z / 40)), place = this.realm.place(o.x, o.z);
    const terrain = yield* fieldTerrainSlowly({ seed, place, axis: road, town: town ? townOn(road) : null });
    yield;
    const battle = new Battle({ id: -1, seed, place, terrain, people: town?.pop, title, defender: 0, towers: town?.towers ?? 0, assault: !!town, walls: !!town?.walls, visit: road, march: !town && (o as Army).state !== 'idle', forces: [forces, []] });
    const s = new BattleSite(-1, battle, o.x, o.z, town, [owner, -9], title);
    s.armies[0] = here.map((a) => a.id);
    if (town) battle.levy(town.called, true);
    return s;
  }
  /** Which way the main road leaves a town. */
  roadFrom(t: Town): P2 {
    for (const l of ROAD_LINES) for (const [a, b] of [[l[0], l[4]], [l[l.length - 1], l[l.length - 5]]]) {
      if (Math.hypot(a.x - t.x, a.z - t.z) < 2) { const d = Math.hypot(b.x - a.x, b.z - a.z) || 1; return { x: (b.x - a.x) / d, z: (b.z - a.z) / d }; }
    }
    return { x: 1, z: 0 };
  }

  private near(x: number, z: number) {
    let b = this.towns[0], d = Infinity;
    for (const t of this.towns) { const q = Math.hypot(t.x - x, t.z - z); if (q < d) { d = q; b = t; } }
    return d < 30 ? `at ${b.name}` : `near ${b.name}`;
  }

  private conclude(s: BattleSite) {
    const b = s.battle, win = b.winner, wf = s.factions[win], lf = s.factions[1 - win], t = s.town;
    this.battles.splice(this.battles.indexOf(s), 1);
    this.fought++;
    if (t) t.battle = -1;
    const lost = [b.lossesOf(0), b.lossesOf(1)], brought = [b.sides[0].men, b.sides[1].men];
    const flee: Army[] = [];
    for (let side = 0; side < 2; side++) for (const id of s.armies[side]) {
      const a = this.armies.find((q) => q.id === id);
      if (!a) continue;
      a.units = b.survivors(side, id).filter((u) => u.count >= BAT_SIZE[u.type] * 0.08);
      for (const u of a.units) u.rank = Math.max(u.rank, rankFor(u.type, u.kills));
      a.battle = -1; a.state = 'idle';
      if (a.men < 120) {
        this.say('info', `${a.name}'s army is no more`, s.x, s.z, { good: a.faction !== BLUE });
        this.disband(a);
      } else if (side !== win) flee.push(a);
    }
    const won = wf === BLUE, my = s.sideOf(BLUE);
    if (my >= 0) {
      const n = (v: number) => v.toLocaleString('en');
      s.report = { title: s.title, won, text: `We lost ${n(lost[my])} of ${n(brought[my])} men; they lost ${n(lost[1 - my])} of ${n(brought[1 - my])}.` };
      this.say('result', `${s.title}: ${won ? 'victory' : 'defeat'}. ${s.report.text}`, s.x, s.z, { good: won, big: true });
    }
    if (t) {
      t.pop *= wf === t.owner ? 0.97 : 0.88;
      // breaches have to be mended
      const holes = b.sim.ring?.breaches ?? 0;
      if (holes) t.work = Math.max(0.2, 1 - holes * 0.25);
    }
    if (t && wf !== t.owner) {
      // taken: the attackers leave a small guard
      t.owner = wf; t.garrison = [newUnit(0, 0.4), newUnit(2, 0.4)]; t.called = []; t.levies = Math.min(t.levies, 1); t.focus = 'taxes';
      t.towers = Math.min(t.towers, b.sim.buildings.filter((q) => q.alive && q.type === BT.Tower).length);
      this.say('capture', won ? `${t.name} is ours` : `${FACTION_NAMES[wf]} has taken ${t.name}`, t.x, t.z, { good: won, big: lf === BLUE });
      if (t.id === CAPITAL[1 - wf]) {
        this.winner = wf;
        this.say('victory', won ? 'Korvath has fallen. Harrowmere is yours.' : 'Merrowgate has fallen. House Merrow is finished.', t.x, t.z, { big: true, good: won });
      }
    } else if (t) {
      const left = b.survivors(win, GARRISON).filter((u) => u.count >= 8), n = t.called.length ? t.garrison.length : left.length;
      t.garrison = left.slice(0, n); t.called = left.slice(n, n + t.maxLevies);
    }
    for (const a of flee) this.retreat(a, s);
  }

  /** A beaten army makes for its nearest town and cannot be caught for a while. */
  private retreat(a: Army, s: BattleSite) {
    const home = this.townsOf(a.faction).filter((t) => t !== s.town && t.battle < 0).sort((p, q) => Math.hypot(p.x - a.x, p.z - a.z) - Math.hypot(q.x - a.x, q.z - a.z));
    a.safeUntil = this.day + 4;
    a.state = 'flee';
    for (const t of home.slice(0, 3)) if (this.route(a, { kind: 'town', id: t.id, x: t.x, z: t.z }) !== false) return;
    a.state = 'idle'; a.goal = null; a.path = [];
  }

  /** Tell the player when an enemy closes in on something of theirs (once per threat). */
  private watchThreats() {
    if (this.strategists[BLUE]) return;
    for (const e of this.armies) {
      if (e.faction !== RED || e.state !== 'march' || !e.goal || e.goal.kind === 'point') continue;
      const town = e.goal.kind === 'town' ? this.towns[e.goal.id] : null, army = e.goal.kind === 'army' ? this.army(e.goal.id) : null;
      const tgt = town ?? army;
      if (!tgt || (town ? town.owner : army!.faction) !== BLUE) continue;
      const key = `${e.id}:${e.goal.kind}${e.goal.id}`;
      if (Math.hypot(e.x - tgt.x, e.z - tgt.z) > 110 || this.day - (this.lastThreat.get(key) ?? -99) < 20) continue;
      this.lastThreat.set(key, this.day);
      this.say('threat', `${e.name} (${e.men.toLocaleString('en')} men) marches on ${tgt.name}`, e.x, e.z, { big: true, good: false });
    }
  }
}
