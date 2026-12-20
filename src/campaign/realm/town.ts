// Towns run themselves: people settle, houses go up one after another, then workshops, a market, a church, towers and
// walls, and men are trained for the armies. Everything here is continuous, so a town can be watched while it grows.
import { BT, UNIT_STATS, UT } from '../../core/config';
import type { Gear } from '../../core/siege';
import { BAT_SIZE, Unit } from './battle';
import type { TownDef } from './map';

/** People a town needs before it walls itself in, and the days that takes. */
export const WALL_POP = 3000, WALL_DAYS = 12;
export const MAX_TOWERS = 8;
/** Battalions that make a new army. */
export const FORM = 4;
/** Battalions that may wait in a town when there is no army for them. */
export const WAIT = 5;
/** People to a house, houses at most, and how many are worked on at a time. */
export const HOUSE = 50, MAX_HOUSES = 300, AT_ONCE = 3;

/** What a town puts its back into: how fast people come, how fast it builds and trains, and how many troops it keeps. */
export type Focus = 'growth' | 'even' | 'troops';
export const FOCUS: Record<Focus, { name: string; grow: number; build: number; train: number; support: number; about: string }> = {
  growth: { name: 'Development', grow: 1.5, build: 1.6, train: 0.5, support: 1, about: 'grows 50% and builds 60% faster, trains at half speed' },
  even: { name: 'Balanced', grow: 1, build: 1, train: 1, support: 1, about: 'a bit of everything' },
  troops: { name: 'Troops', grow: 0.5, build: 0.5, train: 1.8, support: 1.25, about: 'trains 80% faster and supports a quarter more battalions, but grows and builds at half speed' },
};

export const powerOf = (us: Unit[]) => { let p = 0; for (const u of us) p += u.count * UNIT_STATS[u.type].cost * (1 + u.rank * 0.15); return p; };
export const newUnit = (type: number, full = 1): Unit => ({ type, count: Math.round(BAT_SIZE[type] * full), kills: 0, rank: 0 });

/** Buildings with a model of their own outside the main game's set. */
export const MARKET = -1, CHURCH = -2;
/** What gets built, in order: each waits for enough people. */
export const WORKS: { type: number; name: string; pop: number; days: number }[] = [
  { type: BT.Farm, name: 'a farm', pop: 0, days: 2 },
  { type: BT.Barracks, name: 'a barracks', pop: 700, days: 4 },
  { type: BT.Farm, name: 'a farm', pop: 900, days: 2.5 },
  { type: BT.Range, name: 'an archery range', pop: 1150, days: 3.5 },
  { type: CHURCH, name: 'a church', pop: 1350, days: 8 },
  { type: MARKET, name: 'a market', pop: 1500, days: 3 },
  { type: BT.PikeHall, name: 'a pike hall', pop: 1800, days: 4 },
  { type: BT.Farm, name: 'a farm', pop: 2050, days: 2.5 },
  { type: BT.Stable, name: 'stables', pop: 2400, days: 4 },
  { type: BT.Farm, name: 'a farm', pop: 3200, days: 2.5 },
  { type: BT.Workshop, name: 'a siege workshop', pop: 3800, days: 5 },
  { type: BT.Farm, name: 'a farm', pop: 4400, days: 2.5 },
  { type: BT.Barracks, name: 'a second barracks', pop: 5000, days: 4 },
  { type: MARKET, name: 'a second market', pop: 5800, days: 3 },
  { type: BT.Range, name: 'a second archery range', pop: 6600, days: 3.5 },
  { type: BT.Stable, name: 'more stables', pop: 7400, days: 4 },
];
const STAGES: [number, string][] = [[0, 'Hamlet'], [1400, 'Village'], [2600, 'Town'], [5000, 'City'], [10000, 'Great city']];
/** What has to stand before each kind of soldier can be trained. */
const NEEDS: Partial<Record<number, number>> = { [UT.Sword]: BT.Barracks, [UT.Archer]: BT.Range, [UT.Cav]: BT.Stable, [UT.Siege]: BT.Workshop };

/** Damage, by what was hit: h house, w work, t tower, p piece of wall, k keep (then its number). `v` of it stands; `down`: it collapsed and has to be built anew. */
export type Harm = Record<string, { v: number; down: boolean }>;
/** How far a town has come; enough to draw it. */
export interface Built { homes: number; works: number; towers: number; towerWork: number; wall: number; pop: number; harm?: Harm; mending?: string[]; /** Only some places have one. */ castle?: boolean; }
/** Days a crew takes to put each kind of thing up again, and the order things are seen to. */
const MEND: Record<string, number> = { p: 1.6, k: 3, t: 2, w: 1.8, h: 0.8 }, FIRST = 'pktwh';

/** Days an army of 1,500 needs for each piece of siege gear (see Gear): ladders for a battalion, a ram, a tower. */
export const GEAR_DAYS = [0, 0.45, 1.1, 2.2];
/** An army lies around a town and builds what it needs to get in. */
export class Siege {
  armies: number[] = [];
  /** Finished gear, by kind. */
  gear = [0, 0, 0, 0];
  queue: Gear[] = [];
  /** How far along the first in the queue is. */
  work = 0;
  constructor(public by: number, public since: number) {}
  planned(g: Gear) { return this.gear[g] + this.queue.filter((q) => q === g).length; }
}

export class Town implements Built {
  owner: number;
  garrison: Unit[] = [];
  /** Trained battalions waiting for an army. They defend the town meanwhile. */
  muster: Unit[] = [];
  /** The battalion being trained (its men turn up over the first half), and how far along it is. */
  trainee: Unit | null = null;
  drill = 0;
  /** The kinds its owner wants trained here; empty = whatever the war calls for. */
  picks: number[] = [];
  focus: Focus = 'even';
  /** Where new battalions march (`town`: by which town that is, or -1). None: they wait here for an army. */
  rally: { x: number; z: number; town: number } | null = null;
  /** No road there at the moment; look again on this day. */
  noRoad = 0;
  /** Battalions raised from this town and still in the field, the one in training included (kept up to date by the campaign). */
  raised = 0;
  battle = -1;
  pop: number;
  /** Houses: whole ones plus those begun. Never goes down. */
  homes: number;
  /** Works finished (see WORKS); the fraction is the one being built. */
  works = 0;
  towers: number;
  towerWork = 0;
  /** Town wall, 0 to 1. */
  wall: number;
  /** What is still broken, and what is being worked on at the moment. */
  harm: Harm = {};
  mending: string[] = [];
  siege: Siege | null = null;
  private regrow = 0;
  constructor(public id: number, public def: TownDef) {
    this.owner = def.owner; this.towers = def.towers;
    this.pop = def.kind === 'capital' ? 3600 : def.kind === 'fort' ? 1100 + def.income * 30 : 450 + def.income * 45;
    this.wall = def.kind === 'town' ? 0 : 1;
    this.homes = this.pop / HOUSE;
    while (this.works < WORKS.length && WORKS[this.works].pop <= this.pop * 0.95) this.works++;
  }
  get x() { return this.def.x; }
  get z() { return this.def.z; }
  get name() { return this.def.name; }
  get castle() { return this.def.kind !== 'town'; }
  get walls() { return this.wall >= 1; }
  /** Walls all the way round: nobody just walks in. */
  get fort() { return this.walls && !Object.keys(this.harm).some((k) => k[0] === 'p' && this.harm[k].down); }
  private down(kind: string) { let n = 0; for (const k in this.harm) if (k[0] === kind && this.harm[k].down) n++; return n; }
  /** Houses lying in ruins, and things still to be repaired. */
  get ruins() { return this.down('h'); }
  get broken() { return Object.keys(this.harm).length; }
  /** Share of all the damage done that is still there to mend, for a progress bar. */
  worst = 0;
  get left() { let s = 0; for (const k in this.harm) s += (1 - this.harm[k].v) * MEND[k[0]]; return s; }
  /** Busy putting walls up (or mending them). */
  get walling() { return !this.walls && (this.pop >= WALL_POP || this.def.kind !== 'town' || this.wall > 0); }
  get most() { return this.def.kind === 'capital' ? 16000 : 8000; }
  /** New people a day. */
  get growth() { return this.battle >= 0 || this.siege ? 0 : this.pop * 0.026 * FOCUS[this.focus].grow * (1 - this.pop / this.most); }
  get stage() { let k = 0; while (k + 1 < STAGES.length && this.pop >= STAGES[k + 1][0]) k++; return k; }
  get stageName() { return this.def.kind === 'fort' && this.stage < 2 ? 'Fort' : STAGES[this.stage][1]; }
  get income() { return this.def.income * (0.9 + this.pop / (this.def.kind === 'capital' ? 7000 : 3500)); }
  get defenders() { return this.muster.length ? [...this.garrison, ...this.muster] : this.garrison; }
  get power() { return powerOf(this.defenders) * (1.12 + this.towers * 0.035) * (1 + 0.3 * (this.walls && !this.fort ? 0.4 : this.wall)) + Math.max(0, this.towers - this.down('t')) * 300 + 500 + (this.walls && !this.fort ? 600 : this.wall * 1500); }
  get men() { let n = 0; for (const u of this.defenders) n += u.count; return Math.round(n); }
  /** Battalions this town can keep in the field. Its garrison is its own affair. */
  get support() { return Math.floor(((this.def.kind === 'capital' ? 9 : 4) + Math.floor(this.pop / 900)) * FOCUS[this.focus].support); }
  get drilling() { return this.trainee ? this.trainee.type : -1; }
  /** What still has to be built before this kind can be trained (null = nothing). */
  lacks(type: number) { return this.can(type) ? null : WORKS.find((w) => w.type === NEEDS[type]) ?? null; }
  /** Days to train a battalion here. */
  get drillDays() { return Math.max(2, 14000 / this.pop) / FOCUS[this.focus].train; }
  /** The work going on now, or null. */
  get project() { const w = WORKS[Math.floor(this.works)]; return w && (this.works % 1 > 0 || this.pop >= w.pop) ? w : null; }
  get towersWanted() { return Math.max(this.def.towers, Math.min(MAX_TOWERS, Math.floor((this.pop - 1800) / 700))); }
  can(type: number) {
    const need = NEEDS[type];
    return need === undefined || WORKS.slice(0, Math.floor(this.works)).some((w, k) => w.type === need && !this.harm['w' + k]?.down);
  }

  grow(d: number) {
    if (this.battle >= 0) return;
    this.repair(this.siege ? d * 0.5 : d);
    if (this.siege) return;
    this.pop += this.growth * d;
    this.homes = Math.max(this.homes, Math.min(MAX_HOUSES + AT_ONCE, this.pop / HOUSE));
    const w = this.project, b = d * FOCUS[this.focus].build * (this.mending.length ? 0.5 : 1);
    if (w) { const k = Math.floor(this.works); this.works = Math.min(k + 1, this.works + b / w.days); if (this.works > k + 0.9999) this.works = k + 1; }
    if (this.towers < this.towersWanted) { this.towerWork += b / 5; if (this.towerWork >= 1) { this.towerWork = 0; this.towers++; } } else this.towerWork = 0;
    if (this.walling) this.wall = Math.min(1, this.wall + b / WALL_DAYS);
    for (const u of this.defenders) u.count = Math.min(BAT_SIZE[u.type], u.count + BAT_SIZE[u.type] * 0.05 * d);
    this.regrow += d;
    if (this.regrow > 14) { this.regrow = 0; if (this.garrison.length < this.def.guard) this.garrison.push(newUnit([0, 2, 1][this.garrison.length % 3], 0.4)); }
  }
  /** Crews put right what was broken: walls first, then keep, towers, workshops, and the houses last. */
  private repair(d: number) {
    const keys = Object.keys(this.harm);
    if (!keys.length) { this.mending = []; this.worst = 0; return; }
    this.worst = Math.max(this.worst, this.left);
    const crews = Math.min(14, 3 + Math.floor(this.pop / 900));
    // whoever has started something finishes it
    const now = this.mending.filter((k) => this.harm[k]);
    if (now.length < crews) for (const k of keys.sort((p, q) => FIRST.indexOf(p[0]) - FIRST.indexOf(q[0]) || Number(p.slice(1)) - Number(q.slice(1)))) { if (now.length >= crews) break; if (!now.includes(k)) now.push(k); }
    for (const k of now) { const h = this.harm[k]; h.v += (d * FOCUS[this.focus].build) / MEND[k[0]]; if (h.v >= 1) delete this.harm[k]; }
    this.mending = now.filter((k) => this.harm[k]);
  }
  /** The town after a battle: people gone, and whatever was wrecked. */
  suffer(taken: boolean, harm: Harm) {
    let lost = 0;
    for (const k in harm) if (k[0] === 'h' && harm[k].down && !this.harm[k]?.down) lost++;
    this.harm = harm; this.mending = []; this.worst = this.left;
    this.pop = Math.max(300, this.pop * (taken ? 0.85 : 0.97) - lost * HOUSE * 0.35);
    this.drill = 0; this.trainee = null;
    if (taken) { this.rally = null; this.picks = []; this.focus = 'even'; }
  }
}
