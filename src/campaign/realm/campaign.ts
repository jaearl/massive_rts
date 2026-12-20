// The living campaign: towns, armies on the march, money, sieges and the battles they cause. Headless and continuous:
// update(days, battleSeconds) takes any small step, so each prototype decides how fast time runs.
import { UNIT_STATS } from '../../core/config';
import { rng } from '../../core/terrain';
import { BAT_SIZE, Battle, Camp, DRILL, Force, GARRISON, MUSTER, Unit, rankFor, townOn } from './battle';
import { fieldTerrainSlowly } from './field';
import { BLUE, CAPITAL, FACTION_NAMES, NEUTRAL, P2, RED, ROAD_LINES, Realm, TOWNS, TownDef } from './map';
import { Strategist } from './strategy';
import { Gear } from '../../core/siege';
import { FORM, GEAR_DAYS, Siege, Town, WAIT, newUnit, powerOf } from './town';
export { Town };

/** Map units an army covers in a day on open ground (roads are ~1.6x). */
export const MARCH = 22;
export const MAX_BATS = 22;
export const MAX_ARMIES = 6;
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
  state: 'idle' | 'march' | 'battle' | 'flee' | 'siege' = 'idle';
  /** The town it lies around (-1: none). */
  siege = -1;
  path: P2[] = [];
  leg = 0;
  goal: Goal | null = null;
  battle = -1;
  alive = true;
  /** Beaten armies cannot be caught again before this day. */
  safeUntil = 0;
  repath = 0;
  /** Reinforcements on their way to this army (-1: an army of its own). */
  joins = -1;
  /** New troops on their way to a rally point: the town they come from (-1: no), and where they are going. */
  recruits = -1;
  post: P2 | null = null;
  /** A beaten army gathering itself: 0 when it left the field, 1 when its men stand in ranks and take orders again. */
  rally = 1;
  /** Days that takes. */
  rallyDays = 1;
  /** They left because they were told to. */
  orderly = false;
  /** Orders given on the run, carried out once the men have rallied. */
  next: Goal | null = null;
  constructor(public id: number, public faction: number, public name: string, public x: number, public z: number) {}
  /** Heart in the men, 0 to 1. */
  get morale() { let n = 0, m = 0; for (const u of this.units) { n += u.count; m += u.count * (u.morale ?? 1); } return n ? m / n : 1; }
  /** Days until it can be commanded again. */
  get gather() { return this.state === 'flee' ? (1 - this.rally) * this.rallyDays : 0; }
  cheer(by: number) { for (const u of this.units) u.morale = Math.max(0.1, Math.min(1, (u.morale ?? 1) + by)); }
  get men() { let n = 0; for (const u of this.units) n += u.count; return Math.round(n); }
  get power() { return powerOf(this.units) * (0.65 + 0.35 * this.morale); }
  get full() { let n = 0; for (const u of this.units) n += BAT_SIZE[u.type]; return n; }
}
export interface CampaignEvent {
  kind: 'rally' | 'battle' | 'result' | 'capture' | 'threat' | 'info' | 'reinforce' | 'victory' | 'muster' | 'siege';
  town?: number;
  text: string; x: number; z: number;
  /** Worth slowing down for. */
  big: boolean;
  battle: number; day: number; good: boolean;
  /** Only worth telling somebody who is there. */
  small?: boolean;
  army?: number;
}

export interface Report { title: string; won: boolean; text: string; }

/** An ongoing battle with its campaign context. */
export class BattleSite {
  armies: [number[], number[]] = [[], []];
  report: Report | null = null;
  /** The player's groups, and where they were looking, for when they come back. */
  memory = { groups: Array.from({ length: 10 }, () => [] as number[]), locks: [] as Set<number>[] };
  eye: { x: number; z: number; dist: number } | null = null;
  /** The day it was decided, and where the winners stood. */
  ended = 0;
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
  upkeep(f: number) { let s = 0; for (const a of this.armies) if (a.faction === f) s += a.units.length * 0.8; return s; }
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

  /** Still on the battlefield, but only to get away from it. */
  beaten(a: Army) { const s = a.state === 'battle' ? this.site(a.battle) : null; return !!s && s.battle.sides[s.sideOf(a.faction)].routing; }
  /** Why this army cannot take orders (null = it can). */
  blocker(a: Army): string | null {
    return !a.alive ? 'gone' : a.state === 'battle' ? 'in battle' : a.state === 'flee' ? 'fleeing' : null;
  }

  /** March to a point, a town (assault it if it is not ours) or after an enemy army. Returns a remark for the player. */
  order(a: Army, x: number, z: number, kind: Goal['kind'] = 'point', id = -1): string | null {
    if (a.state === 'flee' || this.beaten(a)) {
      a.next = { kind, id, x, z };
      return `${a.name} will see to it as soon as the men have rallied${a.state === 'flee' ? `, in ${a.gather.toFixed(1)} days` : ''}.`;
    }
    if (this.blocker(a)) return null;
    if (a.siege >= 0 && kind === 'town' && id === a.siege) return `${a.name} already lies around ${this.towns[id].name}. Build what you need, then assault.`;
    this.leaveSiege(a);
    if (a.recruits >= 0) this.commission(a);
    const note = this.route(a, { kind, id, x, z });
    if (note === false) return 'There is no way there';
    a.joins = -1;
    a.state = 'march';
    return note;
  }

  halt(a: Army) { if (this.blocker(a)) return; this.leaveSiege(a); if (a.recruits >= 0) this.commission(a); a.joins = -1; a.state = 'idle'; a.goal = null; a.path = []; }

  // ------------------------------------------------------------------ sieges

  /** Camp around a walled town (or join those who already do) and start on ladders. */
  private besiege(a: Army, t: Town) {
    a.state = 'siege'; a.siege = t.id; a.path = [];
    let s = t.siege;
    if (!s) {
      s = t.siege = new Siege(a.faction, this.day);
      s.queue = Array.from({ length: Math.min(4, Math.max(2, a.units.filter((u) => u.type <= 1).length)) }, () => Gear.Ladders);
      if (a.faction === BLUE) this.say('siege', `${a.name} lays siege to ${t.name}. The men are making ladders`, t.x, t.z, { big: true, town: t.id, army: a.id });
      else if (t.owner === BLUE) this.say('siege', `${a.name} of ${FACTION_NAMES[RED]} lays siege to ${t.name}! Nobody gets in or out`, t.x, t.z, { big: true, good: false, town: t.id });
    }
    if (!s.armies.includes(a.id)) s.armies.push(a.id);
  }
  leaveSiege(a: Army) {
    if (a.siege < 0) return;
    const t = this.towns[a.siege], s = t.siege;
    a.siege = -1;
    if (a.state === 'siege') a.state = 'idle';
    if (!s) return;
    s.armies = s.armies.filter((id) => id !== a.id);
    if (s.armies.length) return;
    t.siege = null;
    if (t.owner === BLUE) this.say('siege', `The siege of ${t.name} is lifted`, t.x, t.z, { town: t.id });
  }
  besiegers(t: Town) { return (t.siege?.armies ?? []).map((id) => this.army(id)).filter((a): a is Army => !!a); }
  /** Add something to what the besiegers build. */
  craft(t: Town, g: Gear) { const s = t.siege; if (s && s.queue.length < 12) s.queue.push(g); }
  /** Over the top, with whatever has been built. */
  assault(t: Town) {
    const l = this.besiegers(t).filter((a) => a.state === 'siege').sort((p, q) => q.power - p.power);
    if (!t.siege || !l.length || t.battle >= 0) return false;
    const gear = [...t.siege.gear], def = this.resting(t).sort((p, q) => q.power - p.power)[0] ?? null;
    t.siege = null;
    for (const a of l) { a.siege = -1; a.state = 'idle'; a.goal = null; }
    this.startBattle(l[0], t, def, gear);
    return true;
  }
  private sieges(d: number) {
    for (const t of this.towns) {
      const s = t.siege;
      if (!s) continue;
      const l = this.besiegers(t).filter((a) => a.state === 'siege');
      if (!l.length) { if (!this.besiegers(t).length) t.siege = null; continue; }
      if (s.by === t.owner) { for (const a of l) this.leaveSiege(a); continue; }
      if (s.queue.length) {
        s.work += (d * Math.min(2.5, l.reduce((n, a) => n + a.men, 0) / 1500)) / GEAR_DAYS[s.queue[0]];
        if (s.work >= 1) {
          s.gear[s.queue.shift()!]++; s.work = 0;
          if (!s.queue.length && s.by === BLUE) this.say('siege', `Everything is ready before ${t.name}: assault when you like`, t.x, t.z, { big: true, town: t.id });
        }
      }
      // hunger: nothing at first, then worse and worse
      const thin = Math.max(0, Math.min(0.05, (this.day - s.since - 2) * 0.006)) * d;
      for (const u of t.defenders) u.count = Math.max(6, u.count * (1 - thin));
      for (const a of this.resting(t)) for (const u of a.units) u.count = Math.max(6, u.count * (1 - thin));
      t.pop = Math.max(300, t.pop * (1 - thin * 0.4));
    }
  }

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

  // ------------------------------------------------------------------ new troops

  /** Who keeps whom: every battalion belongs to the town that raised it. If that town is lost, another with room takes it on. */
  private tally() {
    for (const t of this.towns) t.raised = t.trainee ? 1 : 0;
    const stray: Unit[][] = [[], []];
    const count = (f: number, us: Unit[]) => {
      if (f !== NEUTRAL) for (const u of us) { const t = u.home === undefined ? null : this.towns[u.home]; if (t && t.owner === f) t.raised++; else stray[f].push(u); }
    };
    for (const a of this.armies) count(a.faction, a.units);
    for (const t of this.towns) count(t.owner, t.muster);
    for (const f of [BLUE, RED]) for (const u of stray[f]) {
      let best: Town | null = null;
      for (const t of this.towns) if (t.owner === f && t.battle < 0 && t.raised < t.support && (!best || t.support - t.raised > best.support - best.raised)) best = t;
      if (!best) break;
      u.home = best.id; best.raised++;
    }
  }
  /** Battalions a side has in the field, and how many its towns can support. */
  strength(f: number) { let n = 0, most = 0; for (const a of this.armies) if (a.faction === f) n += a.units.length; for (const t of this.towns) if (t.owner === f) { n += t.muster.length + (t.trainee ? 1 : 0); most += t.support; } return { n, most }; }

  /** Switch a kind of soldier on or off for a town's training (-1: back to automatic). Whoever is in training and no longer wanted goes home. */
  choose(t: Town, type: number) {
    if (type < 0) t.picks = [];
    else if (t.picks.includes(type)) t.picks = t.picks.filter((q) => q !== type);
    else if (t.can(type)) t.picks = [...t.picks, type];
    if (t.trainee && t.picks.length && !t.picks.includes(t.trainee.type)) { this.gold[t.owner] += BAT_COST[t.trainee.type]; t.trainee = null; t.drill = 0; }
  }

  /** What to train next: the picks in equal shares, or else what this side needs most of against what the enemy brings. */
  private wanted(f: number, t: Town) {
    const foe = [0, 0, 0, 0, 0], own = [0, 0, 0, 0, 0], mine = [0, 0, 0, 0, 0];
    const add = (u: Unit) => { own[u.type]++; if (u.home === t.id) mine[u.type]++; };
    for (const a of this.armies) for (const u of a.units) if (a.faction !== f) foe[u.type] += u.count * UNIT_STATS[u.type].cost; else add(u);
    for (const q of this.towns) if (q.owner === f) { q.muster.forEach(add); if (q.trainee) add(q.trainee); }
    const picks = t.picks.filter((ty) => t.can(ty));
    if (picks.length) return picks.reduce((x, y) => (mine[y] < mine[x] ? y : x));
    const tot = foe.reduce((x, y) => x + y, 0) || 1, s = foe.map((x) => x / tot);
    const want = [0.5 + s[3] * 3, 0.6 + s[0] * 2, 0.6 + s[1], 0.4 + s[2], 0.08];
    let best = 0, bs = -1;
    for (let ty = 0; ty < 5; ty++) { const v = t.can(ty) ? want[ty] / (own[ty] + 0.6) : -1; if (v > bs) { bs = v; best = ty; } }
    return best;
  }
  /** Towns train battalions as fast as people and gold allow. They join the army resting there, or make up a new one. */
  private train(t: Town, d: number) {
    const f = t.owner;
    if (f === NEUTRAL || t.battle >= 0 || t.siege) return;
    if (t.rally) this.sendOut(t);
    const here = t.rally ? undefined : this.armies.find((a) => a.faction === f && a.state === 'idle' && a.units.length < MAX_BATS && Math.hypot(a.x - t.x, a.z - t.z) < 24);
    if (here) while (t.muster.length && here.units.length < MAX_BATS) here.units.push(t.muster.shift()!);
    else if (!t.rally && t.muster.length >= FORM && this.armiesOf(f).filter((a) => a.joins < 0 && a.recruits < 0).length < MAX_ARMIES) {
      const a = this.newArmy(f, t.x + 9, t.z + 11);
      a.units = t.muster; t.muster = [];
      if (f === BLUE) this.say('muster', `${a.name} takes command of a new army at ${t.name}: ${a.units.length} battalions`, t.x, t.z);
    }
    if (!here && !t.rally && t.muster.length >= FORM) this.reinforce(t);
    if (!t.trainee) {
      if (t.muster.length >= WAIT || t.raised >= t.support) return;
      const ty = this.wanted(f, t);
      if (this.gold[f] < BAT_COST[ty]) return;
      this.gold[f] -= BAT_COST[ty]; t.drill = 0; t.raised++;
      t.trainee = { ...newUnit(ty), count: 0, home: t.id };
    }
    const u = t.trainee;
    t.drill += d / t.drillDays;
    u.count = BAT_SIZE[u.type] * Math.min(1, 0.06 + t.drill / 0.5);
    if (t.drill >= 1) { u.count = BAT_SIZE[u.type]; t.muster.push(u); t.trainee = null; t.drill = 0; }
  }
  /** Where a town's new troops go: a spot on the map, one of our towns, or null to keep them at home. Returns why not, or null. */
  setRally(t: Town, to: P2 | Town | null): string | null {
    let r: Town['rally'] = null;
    const near = to && !(to instanceof Town) ? this.townAt(to.x, to.z, 14) : null, town = to instanceof Town ? to : near;
    if (town && town !== t) {
      if (town.owner !== t.owner) return `${town.name} is not ours: new troops cannot gather there.`;
      r = { x: town.x + 9, z: town.z + 11, town: town.id };
    } else if (to && !town) {
      const p = this.realm.path(t, to);
      if (!p) return 'There is no way there.';
      const e = p[p.length - 1]; // clicked on water or a cliff: the nearest place men can stand
      r = Math.hypot(e.x - to.x, e.z - to.z) > 5 ? { x: e.x, z: e.z, town: -1 } : { x: to.x, z: to.z, town: -1 };
    }
    t.rally = r; t.noRoad = 0;
    // whoever is still on the road turns towards the new place
    for (const a of this.armies) if (a.recruits === t.id && r) { a.post = { x: r.x, z: r.z }; if (!this.blocker(a)) this.march(a, a.post); }
    return null;
  }
  private march(a: Army, p: P2) {
    const ok = this.route(a, { kind: 'point', id: -1, x: p.x, z: p.z }) !== false && a.goal?.kind === 'point';
    if (ok) a.state = 'march'; else { a.state = 'idle'; a.goal = null; a.path = []; }
    a.repath = 0;
    return ok;
  }
  private sendOut(t: Town) {
    if (!t.muster.length || t.noRoad > this.day) return;
    const a = new Army(this.nextArmy++, t.owner, `Recruits from ${t.name}`, t.x + 9, t.z + 11), r = t.rally!;
    if (!this.march(a, r)) { t.noRoad = this.day + 1; return; } // an enemy town bars the road: wait
    a.units = t.muster; t.muster = []; a.recruits = t.id; a.post = { x: r.x, z: r.z };
    this.armies.push(a);
  }
  /** Recruits become an army of their own, with somebody to lead them. */
  private commission(a: Army) {
    const f = a.faction;
    a.recruits = -1; a.post = null;
    a.name = LEADERS[f][this.names[f]++ % LEADERS[f].length];
  }
  /** Recruits on the road, or just arrived: fall in with whoever is there, or wait there for the next ones. */
  private recruit(a: Army, d: number) {
    const p = a.post!;
    if (Math.hypot(a.x - p.x, a.z - p.z) > 6) {
      if (a.state === 'idle' && (a.repath += d) > 0.5) this.march(a, p);
      return;
    }
    const o = this.townAt(p.x, p.z) ?? p;
    const host = this.armiesOf(a.faction).filter((b) => b !== a && b.recruits < 0 && b.joins < 0 && b.state === 'idle' && b.units.length + a.units.length <= MAX_BATS && Math.hypot(b.x - o.x, b.z - o.z) < 24).sort((q, r) => Math.hypot(q.x - p.x, q.z - p.z) - Math.hypot(r.x - p.x, r.z - p.z))[0];
    if (host) { host.units.push(...a.units); a.units = []; this.disband(a); return; }
    const from = this.towns[a.recruits].name;
    this.halt(a);
    if (a.faction === BLUE) this.say('muster', `${a.name} takes command of the new troops from ${from} at the rally point`, a.x, a.z, { army: a.id });
  }
  /** Two armies standing together become one (b joins a). */
  merge(a: Army, b: Army) {
    if (a === b || a.faction !== b.faction || this.blocker(a) || this.blocker(b) || Math.hypot(a.x - b.x, a.z - b.z) > 26) return false;
    if (a.units.length + b.units.length > MAX_BATS) return false;
    if (a.recruits >= 0) this.commission(a);
    a.units.push(...b.units); b.units = [];
    this.disband(b);
    return true;
  }
  /** Part of an army goes its own way under a new leader: `n` battalions of each kind. The new army stands beside the old one, which carries on. */
  split(a: Army, n: number[]): Army | null {
    const total = n.reduce((x, y) => x + y, 0);
    if (this.blocker(a) || total < 1 || total >= a.units.length) return null;
    if (a.recruits >= 0) this.commission(a);
    const go = new Set<Unit>();
    n.forEach((want, ty) => {
      // every other one, from the strongest down: both armies get their share of worn battalions
      const l = a.units.filter((u) => u.type === ty).sort((p, q) => q.count - p.count), odd = [...l.filter((_, i) => i % 2), ...l.filter((_, i) => i % 2 === 0)];
      for (const u of odd.slice(0, want)) go.add(u);
    });
    if (!go.size || go.size >= a.units.length) return null;
    const free = (k: number) => { const x = a.x - a.fz * k, z = a.z + a.fx * k; return this.realm.costAt(x, z) < 4 ? { x, z } : null; }, p = free(12) ?? free(-12) ?? { x: a.x, z: a.z };
    const b = this.newArmy(a.faction, p.x, p.z);
    b.units = a.units.filter((u) => go.has(u)); a.units = a.units.filter((u) => !go.has(u));
    b.fx = a.fx; b.fz = a.fz; b.safeUntil = a.safeUntil;
    if (a.state === 'siege') this.besiege(b, this.towns[a.siege]);
    return b;
  }
  /** Battalions with no army to wait for set out after the weakest one in the field. */
  private reinforce(t: Town) {
    const f = t.owner, coming = (a: Army) => this.armies.reduce((n, b) => n + (b.joins === a.id ? b.units.length : 0), a.units.length);
    const to = this.armiesOf(f).filter((a) => a.joins < 0 && a.recruits < 0 && a.state !== 'flee' && coming(a) + t.muster.length <= MAX_BATS).sort((a, b) => coming(a) - coming(b) + (Math.hypot(a.x - t.x, a.z - t.z) - Math.hypot(b.x - t.x, b.z - t.z)) * 0.01)[0];
    if (!to) return;
    const a = this.newArmy(f, t.x + 9, t.z + 11);
    a.units = t.muster; t.muster = []; a.joins = to.id;
    if (!this.follow(a, to)) { t.muster = a.units; a.units = []; this.disband(a); }
  }
  private follow(a: Army, to: Army) {
    this.order(a, to.x, to.z);
    const open = a.state === 'march' && a.goal?.kind === 'point';
    if (!open) { a.state = 'idle'; a.goal = null; a.path = []; } // an enemy town bars the road: wait
    a.joins = to.id; a.repath = 0;
    return open;
  }
  /** Reinforcements on the road: catch up with their army and fall in. */
  private columns(d: number) {
    for (const a of [...this.armies]) {
      if (a.recruits >= 0 && a.alive && a.state !== 'battle' && a.state !== 'flee') { this.recruit(a, d); continue; }
      if (a.joins < 0 || !a.alive || a.state === 'battle' || a.state === 'flee') continue;
      const to = this.army(a.joins);
      if (!to) {
        // their army is gone: go to another, or become one
        const next = this.armiesOf(a.faction).filter((b) => b !== a && b.joins < 0 && b.units.length + a.units.length <= MAX_BATS).sort((p, q) => Math.hypot(p.x - a.x, p.z - a.z) - Math.hypot(q.x - a.x, q.z - a.z))[0];
        if (next) this.follow(a, next); else { a.joins = -1; this.halt(a); }
        continue;
      }
      if (to.state !== 'battle' && Math.hypot(to.x - a.x, to.z - a.z) < 9) {
        if (to.units.length + a.units.length > MAX_BATS) { a.joins = -1; this.halt(a); continue; }
        to.units.push(...a.units); a.units = []; this.disband(a);
        continue;
      }
      a.repath += d;
      if (a.repath > 1 || a.state === 'idle') this.follow(a, to);
    }
  }
  private disband(a: Army) { this.leaveSiege(a); a.alive = false; const k = this.armies.indexOf(a); if (k >= 0) this.armies.splice(k, 1); }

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
      if (my >= 0) for (const n of s.battle.news) this.say(n.arrival ? 'reinforce' : 'info', n.small ? `${n.side === my ? 'Our' : 'Their'} ${n.text}` : n.text, s.x, s.z, { battle: s.id, small: n.small, good: (n.side === my) === n.arrival });
      s.battle.news.length = 0;
      if (s.battle.over) this.conclude(s);
    }
  }

  private tick(d: number) {
    this.day += d;
    for (const f of [BLUE, RED]) this.gold[f] = Math.max(0, this.gold[f] + this.income(f) * d);
    this.tally();
    for (const t of this.towns) {
      const was = t.walls, busy = t.walling, st = t.stage;
      t.grow(d);
      this.train(t, d);
      if (t.owner !== BLUE) continue;
      if (t.stage > st) this.say('info', `${t.name} has grown into a ${t.stageName.toLowerCase()}: ${Math.round(t.pop).toLocaleString('en')} people`, t.x, t.z);
      if (t.walling && !busy) this.say('info', `${t.name} starts building walls`, t.x, t.z);
      if (t.walls && !was) this.say('info', `The walls of ${t.name} are finished`, t.x, t.z);
    }
    for (const a of [...this.armies]) if (a.alive) this.moveArmy(a, d);
    this.columns(d);
    this.sieges(d);
    this.meetings();
    for (const s of this.strategists) s?.update(d);
  }

  /** Beaten men find their banners again, little by little; then the army is the player's once more. */
  private gather(a: Army, d: number) {
    const t = this.townAt(a.x, a.z);
    a.rally = Math.min(1, a.rally + (d / a.rallyDays) * (t && t.owner === a.faction ? 2.5 : 1));
    const low = 0.4 * a.rally;
    for (const u of a.units) if ((u.morale ?? 1) < low) u.morale = low;
    if (a.rally < 1) return;
    a.safeUntil = Math.max(a.safeUntil, this.day + 1.5);
    a.state = a.leg < a.path.length ? 'march' : 'idle'; // they keep going until somebody says otherwise
    if (a.state === 'idle') { a.path = []; a.goal = null; }
    const n = a.next; a.next = null;
    if (a.faction === BLUE) this.say('rally', `${a.name} has rallied ${a.men.toLocaleString('en')} men${n ? ' and carries out your orders' : ' and awaits your orders'}`, a.x, a.z, { army: a.id });
    if (!n) return;
    const e = n.kind === 'army' ? this.army(n.id) : null;
    if (n.kind !== 'army') this.order(a, n.x, n.z, n.kind, n.id); else if (e) this.order(a, e.x, e.z, 'army', e.id);
  }

  private moveArmy(a: Army, d: number) {
    if (a.state === 'flee') this.gather(a, d);
    else if (a.state !== 'battle' && a.morale < 1) { const t = this.townAt(a.x, a.z); a.cheer(d * (a.state === 'march' ? 0.03 : t && t.owner === a.faction ? 0.16 : 0.07)); }
    if (a.state === 'idle') {
      // rest in an own town: ranks fill up again
      const t = this.townAt(a.x, a.z);
      if (t && t.owner === a.faction && t.battle < 0 && !t.siege) for (const u of a.units) if (u.count < BAT_SIZE[u.type]) u.count = Math.min(BAT_SIZE[u.type], u.count + BAT_SIZE[u.type] * 0.05 * d);
      return;
    }
    if (a.state === 'battle' || a.state === 'siege') return;
    if (a.goal?.kind === 'army' && a.state === 'march') {
      const e = this.army(a.goal.id);
      if (!e) { this.halt(a); return; }
      a.repath += d;
      if (a.repath > 0.6 && Math.hypot(e.x - a.goal.x, e.z - a.goal.z) > 6 && this.route(a, { kind: 'army', id: e.id, x: e.x, z: e.z }) === false) { this.halt(a); return; }
    }
    let go = MARCH * d * (a.state === 'flee' ? 1.4 - 0.4 * a.rally : 1);
    while (go > 0 && a.leg < a.path.length) {
      const p = a.path[a.leg], dx = p.x - a.x, dz = p.z - a.z, L = Math.hypot(dx, dz);
      if (L < 1e-3) { a.leg++; continue; }
      const c = this.realm.costAt(a.x, a.z), s = Math.min(L, go / c);
      a.x += (dx / L) * s; a.z += (dz / L) * s;
      a.fx = dx / L; a.fz = dz / L;
      go -= s * c;
      if (s >= L - 1e-6) a.leg++;
    }
    if (a.leg >= a.path.length && a.state !== 'flee') {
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
        if (side >= 0 && s.battle.canRelieve(side)) { this.join(s, a, side); break; }
      }
    }
    /** Resting behind walls, with `e` outside them or on the way there: that takes a siege, not a battle. */
    const safe = (a: Army, e: Army) => a.state === 'idle' && this.towns.some((t) => t.owner === a.faction && t.fort && Math.hypot(a.x - t.x, a.z - t.z) < 22 && (e.siege === t.id || (e.goal?.kind === 'town' && e.goal.id === t.id) || e.goal?.kind === 'army'));
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (a.faction === b.faction || a.state === 'battle' || b.state === 'battle' || a.state === 'flee' || b.state === 'flee') continue;
      if (a.safeUntil > this.day || b.safeUntil > this.day || Math.hypot(a.x - b.x, a.z - b.z) > MEET) continue;
      if (safe(a, b) || safe(b, a)) {
        // sent after an army that stands behind walls: then it is the town we want
        for (const [e, q] of [[a, b], [b, a]]) if (e.goal?.kind === 'army' && e.goal.id === q.id && e.siege < 0) { const t = this.towns.find((v) => v.owner === q.faction && v.fort && Math.hypot(q.x - v.x, q.z - v.z) < 22)!; e.goal = { kind: 'town', id: t.id, x: t.x, z: t.z }; this.besiege(e, t); }
        continue;
      }
      // whoever was moving towards the other attacks
      const toB = a.state === 'march' ? (b.x - a.x) * a.fx + (b.z - a.z) * a.fz : -1, toA = b.state === 'march' ? (a.x - b.x) * b.fx + (a.z - b.z) * b.fz : -1;
      const [att, def] = toB >= toA ? [a, b] : [b, a];
      const t = this.towns.find((q) => q.owner === def.faction && q.battle < 0 && !q.fort && Math.hypot(q.x - def.x, q.z - def.z) < 15);
      this.startBattle(att, t ?? null, def);
      return;
    }
    for (const a of list) {
      if (a.state === 'battle' || a.state === 'flee' || a.state === 'siege' || a.goal?.kind !== 'town') continue;
      const t = this.towns[a.goal.id];
      if (t.owner === a.faction || t.battle >= 0 || Math.hypot(a.x - t.x, a.z - t.z) > 12) continue;
      if (t.fort) { this.besiege(a, t); continue; }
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

  private enter(a: Army, s: BattleSite, side: number) { a.state = 'battle'; a.next = null; a.battle = s.id; a.path = []; a.goal = null; s.armies[side].push(a.id); }

  /** Fields where a battle was decided lately. */
  private fields: BattleSite[] = [];
  /** A second enemy comes upon the winners before they have left the field: the same battle goes on, with everybody where they stood. */
  private resume(p: Army, q: Army) {
    this.fields = this.fields.filter((s) => this.day - s.ended < 2);
    for (const s of this.fields) {
      const win = s.battle.winner, won = s.armies[win].map((id) => this.army(id)).filter((a): a is Army => !!a);
      const [a, e] = won.includes(p) ? [p, q] : [q, p];
      if (!won.includes(a) || e.faction !== s.factions[1 - win] || won.some((b) => b.state === 'battle' || b.state === 'flee' || Math.hypot(b.x - s.x, b.z - s.z) > 14)) continue;
      if (!s.battle.stands(win, new Map(won.map((b) => [b.id, b.units.length])))) continue;
      this.fields.splice(this.fields.indexOf(s), 1);
      s.battle.reopen(); s.report = null; s.armies = [[], []];
      s.hold = s.player && !this.strategists[BLUE] ? 6 : 0;
      this.battles.push(s);
      for (const b of won) this.enter(b, s, win);
      this.join(s, e, 1 - win);
      if (s.player) this.say('battle', `${e.name}${e.faction === BLUE ? ' joins the fight' : ` of ${FACTION_NAMES[RED]} comes up`}: ${s.title} goes on`, s.x, s.z, { big: true, battle: s.id, good: e.faction === BLUE });
      return true;
    }
    return false;
  }

  private startBattle(att: Army, town: Town | null, def: Army | null, gear?: number[]) {
    if (!town && def && this.resume(att, def)) return;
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
    const battle = new Battle({ id, seed: 100 + Math.floor(this.random() * 1e6), place: this.realm.place(x, z), title, defender: ds, assault: !!town, built: town ?? undefined, plan: town?.id, gear, forces });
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
    s.battle.relieve(side);
    s.battle.deploy(f, side, false);
  }

  /** The ground around a town or an army at peace, with everybody who is there. */
  *visitSite(o: Town | Army): Generator<void, BattleSite> {
    const t0 = o instanceof Town ? o : o.siege >= 0 ? this.towns[o.siege] : null;
    if (t0?.siege) return yield* this.visitSiege(t0);
    const town = o instanceof Town ? o : null, owner = o instanceof Town ? o.owner : o.faction;
    const here = town ? this.resting(town) : [o as Army];
    const road = town ? this.roadFrom(town) : { x: o instanceof Army ? o.fx : 1, z: o instanceof Army ? o.fz : 0 };
    const forces: Force[] = town ? [] : here.map((a) => ({ ...this.force(a, o.x, o.z), from: road }));
    if (town?.garrison.length) forces.unshift({ id: GARRISON, name: `${town.name}'s garrison`, units: town.garrison.map((u) => ({ ...u, count: Math.round(u.count) })), from: road });
    const title = town ? town.name : `${(o as Army).name}'s army`;
    const seed = 5000 + o.id * 17 + (town ? 0 : 900 + Math.round(o.x / 40) * 31 + Math.round(o.z / 40)), place = this.realm.place(o.x, o.z);
    const terrain = yield* fieldTerrainSlowly({ seed, place, axis: road, town: town ? townOn(road) : null });
    yield;
    const battle = new Battle({ id: -1, seed, place, terrain, built: town ?? undefined, plan: town?.id, title, defender: 0, assault: !!town, visit: road, march: !town && (o as Army).state !== 'idle' && (o as Army).path.length > 0, forces: [forces, []] });
    const s = new BattleSite(-1, battle, o.x, o.z, town, [owner, -9], title);
    s.armies[0] = here.map((a) => a.id);
    if (town) battle.encamp(this.camps(town), true);
    return s;
  }
  /** A town under siege: its men on the walls, the besiegers' camp before them. */
  private *visitSiege(t: Town): Generator<void, BattleSite> {
    const out = this.besiegers(t), side = t.owner === RED || (t.owner === NEUTRAL && t.siege!.by === BLUE) ? 1 : 0, A = this.force(out[0], t.x, t.z), back = { x: -A.from.x, z: -A.from.z };
    const forces: [Force[], Force[]] = [[], []];
    forces[1 - side] = out.map((a, i) => (i ? { ...this.force(a, t.x, t.z), from: A.from } : A));
    forces[side] = [{ id: GARRISON, name: `${t.name}'s garrison`, units: t.defenders.map((u) => ({ ...u, count: Math.round(u.count) })), from: back }, ...this.resting(t).map((a) => ({ ...this.force(a, t.x, t.z), from: back }))];
    const seed = 5000 + t.id * 17, place = this.realm.place(t.x, t.z), terrain = yield* fieldTerrainSlowly({ seed, place, axis: A.from, town: townOn(A.from) });
    yield;
    const battle = new Battle({ id: -1, seed, place, terrain, built: t, plan: t.id, title: `Siege of ${t.name}`, defender: side, assault: true, visit: A.from, siege: true, forces });
    const s = new BattleSite(-1, battle, t.x, t.z, t, side ? [t.siege!.by, t.owner] : [t.owner, t.siege!.by], `Siege of ${t.name}`);
    s.armies[side] = this.resting(t).map((a) => a.id); s.armies[1 - side] = out.map((a) => a.id);
    battle.camp(t.siege!, out.reduce((n, a) => n + a.men, 0));
    return s;
  }
  /** Armies camped at a town. */
  resting(t: Town) { return this.armies.filter((a) => a.faction === t.owner && a.state === 'idle' && Math.hypot(a.x - t.x, a.z - t.z) < 24); }
  /** Everybody under arms by a town, apart from its garrison. */
  camps(t: Town): Camp[] { return [...(t.owner === NEUTRAL ? [] : [{ id: DRILL, units: t.trainee ? [t.trainee] : [] }]), { id: MUSTER, units: t.muster }, ...this.resting(t)]; }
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
      a.battle = -1; a.state = 'idle'; if (side === win) a.next = null;
      if (a.men < 120) {
        this.say('info', `${a.name}'s army is no more`, s.x, s.z, { good: a.faction !== BLUE });
        this.disband(a);
      } else if (side !== win) { a.orderly = b.sides[side].orderly; flee.push(a); } else { a.cheer(0.25); if (a.siege >= 0 && this.towns[a.siege].siege) { a.state = 'siege'; continue; } }
      this.leaveSiege(a);
    }
    const won = wf === BLUE, my = s.sideOf(BLUE);
    if (my >= 0) {
      const n = (v: number) => v.toLocaleString('en');
      s.report = { title: s.title, won, text: `We lost ${n(lost[my])} of ${n(brought[my])} men; they lost ${n(lost[1 - my])} of ${n(brought[1 - my])}.` };
      this.say('result', `${s.title}: ${won ? 'victory' : 'defeat'}. ${s.report.text}`, s.x, s.z, { good: won, big: true });
    }
    if (t) {
      t.suffer(wf !== t.owner, b.wreckage());
    }
    if (t && wf !== t.owner) {
      // taken: the attackers leave a small guard
      t.owner = wf; t.siege = null; t.garrison = [newUnit(0, 0.4), newUnit(2, 0.4)]; t.muster = [];
      for (const q of this.towns) if (q.rally?.town === t.id && q.owner !== wf) {
        for (const a of this.armies) if (a.recruits === q.id && !this.blocker(a)) this.halt(a);
        q.rally = null;
        if (q.owner === BLUE) this.say('info', `${t.name} is lost: new troops from ${q.name} stay at home`, q.x, q.z, { good: false });
      }
      this.say('capture', won ? `${t.name} is ours` : `${FACTION_NAMES[wf]} has taken ${t.name}`, t.x, t.z, { good: won, big: lf === BLUE });
      if (t.id === CAPITAL[1 - wf]) {
        this.winner = wf;
        this.say('victory', won ? 'Korvath has fallen. Harrowmere is yours.' : 'Merrowgate has fallen. House Merrow is finished.', t.x, t.z, { big: true, good: won });
      }
    } else if (t) {
      const left = b.survivors(win, GARRISON).filter((u) => u.count >= 8), n = t.muster.length ? t.garrison.length : left.length;
      t.garrison = left.slice(0, n); t.muster = left.slice(n, n + WAIT);
    }
    for (const a of flee) this.retreat(a, s);
    s.ended = this.day;
    if (!t) { this.fields.push(s); if (this.fields.length > 3) this.fields.shift(); }
  }

  /** A beaten army makes for its nearest town and cannot be caught for a while. */
  private retreat(a: Army, s: BattleSite) {
    const home = this.townsOf(a.faction).filter((t) => t !== s.town && t.battle < 0).sort((p, q) => Math.hypot(p.x - a.x, p.z - a.z) - Math.hypot(q.x - a.x, q.z - a.z));
    // they come off the field where they ran to: that is where the map picks them up
    const from = s.battle.sides[s.sideOf(a.faction)].forces.find((f) => f.id === a.id)?.from;
    if (from && this.realm.costAt(s.x + from.x * 11, s.z + from.z * 11) < 4) { a.x = s.x + from.x * 11; a.z = s.z + from.z * 11; a.fx = from.x; a.fz = from.z; }
    a.state = 'flee'; a.rally = 0;
    a.rallyDays = a.orderly ? 0.4 : 1 + 1.4 * (1 - a.morale);
    a.safeUntil = this.day + a.rallyDays + 1.5;
    for (const t of home.slice(0, 3)) if (this.route(a, { kind: 'town', id: t.id, x: t.x, z: t.z }) !== false) return;
    a.goal = null; a.path = [];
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
