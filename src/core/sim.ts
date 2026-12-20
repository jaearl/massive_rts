// Authoritative simulation. Works only with battalions (a soldier COUNT, an anchor, a facing and orders),
// never with individual soldiers. This is the part a multiplayer server runs. Clients draw the soldiers
// themselves (see soldiers.ts) from the battalion state plus the events emitted here.
import { chargeShock, lossShare, shake, stepMorale } from './morale';
import {
  BT, BUILDER, BUILDING_KILL_REWARD, BUILDING_STATS, FOUND_COST, HALF, KILL_REWARD, PRODUCER, RANK_BONUS, RANK_KILLS, RUN,
  START_GOLD, TICK, UNIT_STATS, UNIT_TYPE_COUNT, UPGRADES, UT, VILLAGE_INCOME,
} from './config';
import { BASE_SITES, EXPANSION_SITES, Terrain, VILLAGE_SITES, rng } from './terrain';

import { Dock, Gear, crater, escalade, hitObstacle, narrow, orderPost, overTheTop, pelt, razing, stepFires, stepRing, stepWall, wallFoe } from './siege';
import { Outline, WALL_PARTS, WallRing } from './walls';

export type Stance = 'aggressive' | 'hold' | 'skirmish';
export type Mode = 'idle' | 'move' | 'attack';

/** Per-team multipliers. Arms upgrades and handicaps change these. */
export interface Mods {
  hp: number[];
  dmg: number[];
  range: number[];
  /** Per-type speed (upgrades); multiplies the global speed below. */
  speedT: number[];
  /** Damage taken from arrows, per type. */
  arrowTaken: number[];
  /** Cavalry charge strength / damage taken from charges, per type. */
  charge: number[];
  chargeTaken: number[];
  speed: number;
  cost: number;
  income: number;
  buildingHp: number;
  towers: number;
  /** Units produced per training cycle. */
  batch: number;
}

export function defaultMods(): Mods {
  const ones = () => [1, 1, 1, 1, 1];
  return { hp: ones(), dmg: ones(), range: ones(), speedT: ones(), arrowTaken: ones(), charge: ones(), chargeTaken: ones(), speed: 1, cost: 1, income: 1, buildingHp: 1, towers: 0, batch: 1 };
}

/** Things that happened this tick. Broadcast to clients alongside the state snapshot. */
export type SimEvent =
  | { k: 'spawn'; bat: number; n: number; x: number; z: number }
  | { k: 'death'; bat: number; n: number; melee: boolean }
  /** `at`: practice shots at a mark, at nobody (`to` is then -1). */
  | { k: 'volley'; from: number; to: number; n: number; stone: boolean; t: number; at?: { x: number; z: number; /** Spread (m). */ r?: number } }
  | { k: 'gone'; bat: number }
  | { k: 'arms'; team: number; level: number }
  /** n soldiers of battalion 'from' joined battalion 'to' (they walk over, nobody dies). */
  | { k: 'merge'; from: number; to: number; n: number }
  | { k: 'upgrade'; team: number; type: number; idx: number }
  | { k: 'rank'; bat: number; rank: number }
  | { k: 'break'; bat: number };

interface LayoutSlot { x: number; z: number; kind: 'front' | 'back' | 'tower'; used: number; d: number; base: number; }

/** One base of a team: the main base or an expansion founded at a site. */
export class Base {
  alive = true;
  keep = -1;
  /** Battalion currently filling up at this base, per unit type. */
  forming = [-1, -1, -1, -1, -1];
  rallyX: number;
  rallyZ: number;
  readyCounter = 0;
  /** Seconds until the keep finishes training the next builder (-1 = not training). */
  builderTimer = -1;
  constructor(public id: number, public team: number, public x: number, public z: number,
    public fdx: number, public fdz: number, public main: boolean, public site: number) {
    const r = main ? 82 : 52;
    this.rallyX = x + fdx * r;
    this.rallyZ = z + fdz * r;
  }
}

/** A neutral expansion site. */
export class Site {
  /** Base standing here (or null). */
  base: Base | null = null;
  constructor(public id: number, public x: number, public z: number) {}
  get owner() { return this.base && this.base.alive ? this.base.team : -1; }
}

export class Team {
  gold = START_GOLD;
  income = 0;
  /** Desired army composition weights per unit type. */
  mix = [1, 1, 1, 0.5, 0.15];
  /** 0 = all-in on army, 1 = all-in on economy. */
  eco = 0.5;
  mods = defaultMods();
  typeCount = [0, 0, 0, 0, 0];
  queued = [0, 0, 0, 0, 0];
  bases: Base[] = [];
  /** Upgrades finished, per unit type (UPGRADES[type][idx]). */
  upgrades: boolean[][] = UPGRADES.map((list) => list.map(() => false));
  /** Upgrade being researched per unit type (one at a time per type). */
  research: ({ idx: number; left: number } | null)[] = [null, null, null, null, null];
  /** Upgrades the team is saving up for, per unit type (-1 = none). Production leaves their cost alone. */
  pendingResearch = [-1, -1, -1, -1, -1];
  /** Where finished battalions march (null = the staging area in front of their base). */
  rally: { x: number; z: number } | null = null;
  rallyCounter = 0;
  /** Site the team is saving up to found a base at (-1 = none). Production leaves the gold alone meanwhile. */
  pendingFound = -1;
  kills = 0;
  losses = 0;
  /** Arms upgrades bought automatically with surplus gold (+6% hp and damage each). */
  arms = 0;
  goldFromKills = 0;
  nextBatNum = 1;
  keep = -1;
  layout: LayoutSlot[] = [];
  fdx: number;
  fdz: number;
  rallyX: number;
  rallyZ: number;
  /** Called when a forming battalion fills up. Return true if handled (otherwise it moves to staging). */
  onReady: ((b: Battalion) => boolean) | null = null;
  constructor(public id: number, public baseX: number, public baseZ: number, public popCap: number) {
    const len = Math.hypot(baseX, baseZ) || 1;
    this.fdx = -baseX / len;
    this.fdz = -baseZ / len;
    this.rallyX = baseX + this.fdx * 82;
    this.rallyZ = baseZ + this.fdz * 82;
  }
  get pop() {
    let s = 0;
    for (let t = 0; t < UNIT_TYPE_COUNT; t++) s += this.typeCount[t] + this.queued[t];
    return s;
  }
  get armsMul() { return 1 + this.arms * 0.06; }
  armsScale = 1;
  get armsCost() { return Math.round(1200 * this.armsScale * Math.pow(1.55, this.arms)); }
  get liveBases() { return this.bases.filter((b) => b.alive); }
  shares() {
    let sum = 0;
    for (const m of this.mix) sum += m;
    return this.mix.map((m) => (sum > 0 ? m / sum : 0));
  }
}

export class Battalion {
  /** Soldiers alive. The only "unit" state the simulation keeps. */
  count = 0;
  /** Damage taken by the current front soldier (carries over between ticks). */
  wounds = 0;
  /** Going through the motions on a practice yard (cosmetic). */
  drill = false;
  num = 0;
  ax: number; az: number; // anchor = front-centre of the formation
  tx: number; tz: number; // where the anchor is heading this tick
  ox: number; oz: number; // the ordered destination
  odx = 0; odz = 1; // the ordered facing
  dx = 0; dz = 1; // current facing
  width: number;
  mode: Mode = 'idle';
  stance: Stance = 'aggressive';
  forming = true;
  alive = true;
  /** Enemy battalion we are in melee contact with (-1 = none). */
  melee = -1;
  /** Enemy battalion / building we are going after or shooting at. */
  engageBat = -1;
  engageBld = -1;
  /** Enemy soldiers this battalion has killed (veterancy). */
  kills = 0;
  rank = 0;
  cd = 0; // ranged volley cooldown
  charge = 0; // distance run since last contact (cavalry charge)
  moving = false;
  cx = 0; cz = 0; radius = 5;
  /** Ordered to run; `wind` is the breath left for it (1 = fresh). Winded men fight worse. */
  run = false;
  wind = 1;
  /** Enemy battalion / building this one was told to attack (-1 = none). */
  target = -1;
  targetBld = -1;
  /** Loose order: wider gaps, so missiles do less harm. */
  loose = false;
  /** Archers and engines shoot at whatever comes into range; otherwise only at what they are told to. */
  fire = true;
  /** Normal width while the men squeeze through a gate (0 = not doing that), and the opening they are using. */
  wide = 0;
  /** Narrowed to file through the castle gate (see `courtWay`). */
  squeeze = false;
  pass = -1;
  /** Standing within the town walls. */
  inside = false;
  /** Up on the wall walk, and how far up (or down) the battalion is: 0 to 1. `wa` is where on the ring, `post` where it was sent (NaN: down). */
  aloft = false;
  climb = 0;
  wa = 0;
  post = NaN;
  /** Width on level ground, for when they come down. */
  floor = 0;
  /** Ladders, ram or tower they carry; the stretch of wall it is meant for, and the ladders they climb by. */
  gear: Gear = Gear.None;
  site = -1;
  dock: Dock | null = null;
  /** A house they were told to bring down. */
  raze: Obstacle | null = null;
  /** Speed multiplier for controllers (a marching column moves faster than a battle line). */
  pace = 1;
  /** Heart left in the men, 1 to 0 (see morale.ts). `start` is how many they were when the battle began. */
  morale = 1;
  start = 0;
  /** Running for their lives; `lost`: until they are off the field. `breaks`: how often it has come to this. */
  broken = false;
  lost = false;
  breaks = 0;
  /** Ordered off the field: marching away in good order. */
  leaving = false;
  /** When they were last hurt. */
  hitAt = -99;
  /** Takes no orders. */
  get deaf() { return this.broken || this.leaving; }
  /** Client-only UI state (never sent over the network). */
  selected = false;
  /** Free-form tag for controllers (front id, banner id, AI role...). */
  tag = -1;
  constructor(public id: number, public team: number, public type: number, x: number, z: number) {
    this.ax = this.tx = this.ox = this.cx = x;
    this.az = this.tz = this.oz = this.cz = z;
    this.width = UNIT_STATS[type].width;
  }
  get spacing() { return this.aloft ? Math.min(1.15, UNIT_STATS[this.type].spacing) : this.loose ? UNIT_STATS[this.type].spacing * 1.8 : UNIT_STATS[this.type].spacing; }
  get files() { return Math.max(1, Math.min(this.width, this.count)); }
  get ranks() { return Math.max(1, Math.ceil(this.count / this.files)); }
  get frontage() { return this.files * this.spacing; }
  get depth() { return this.ranks * this.spacing; }
  /** Half-extent of the formation rectangle along unit direction (ux,uz). */
  extent(ux: number, uz: number) {
    const f = Math.abs(ux * this.dx + uz * this.dz), r = Math.abs(-ux * this.dz + uz * this.dx);
    return f * this.depth / 2 + r * this.frontage / 2;
  }
}

export class Building {
  alive = true;
  progress = 0;
  hp: number;
  maxHp: number;
  prodType = -1;
  prodTimer = 0;
  prodCount = 1;
  atkCd = 0;
  /** On fire, 0 to 1. */
  fire = 0;
  /** Facing of the base this building belongs to. */
  fx = 0; fz = 1;
  base = -1;
  constructor(public id: number, public team: number, public type: number, public x: number, public z: number,
    public slot: number, hpMul: number) {
    this.maxHp = BUILDING_STATS[type].hp * hpMul;
    this.hp = this.maxHp * 0.25;
  }
  /** Built this many times bigger than usual. */
  size = 1;
  /** The main building of a place without a castle: how far its church has come (-1: it is a keep). */
  look = -1;
  get radius() { return BUILDING_STATS[this.type].radius * this.size; }
  get done() { return this.progress >= 1; }
}

export class Village {
  owner = -1;
  capture = 0; // -1..1, positive favours team 0
  contested = false;
  constructor(public x: number, public z: number) {}
}

/** A peasant who walks to construction sites and builds or repairs. Not part of any battalion. */
/** Something in the way that is not a Building. `kind` picks the model, `built` is how much of it stands (both up to the renderer). */
export interface Obstacle {
  x: number; z: number; radius: number; yaw: number; kind: number; built: number;
  /** What it takes to bring it down (missing: it cannot be harmed), how much of it is left, and how fiercely it burns. */
  tough?: number; hp: number; fire: number;
  /** Whose it is, when it does not belong to the town. */
  team?: number;
  /** Being rebuilt from rubble, or patched up, this far (the renderer's business). */
  mend?: number;
  /** Which of the models for its kind; how long it is across its front (it gets in the way along all of that). */
  look?: number; long?: number; deep?: number; /** Its long side runs back from the street. */ turned?: boolean;
}

export class Builder {
  alive = true;
  /** Previous tick's position (for smooth drawing). */
  px: number; pz: number;
  /** Building being built or repaired (-1 = none). */
  task = -1;
  /** Planned building this builder is walking to, to start it (-1 = none). */
  plan = -1;
  state: 'idle' | 'walk' | 'build' | 'flee' = 'idle';
  dx = 0; dz = 1;
  /** What they carry: 1 planks, 2 pulling a cart, 3 a basket (cosmetic). */
  load = 0;
  /** Where a fleeing builder is running to. */
  fleeX = 0; fleeZ = 0;
  constructor(public id: number, public team: number, public home: number, public x: number, public z: number) {
    this.px = x; this.pz = z;
  }
}

/** A building the base wants, waiting for a builder to arrive and break ground (nothing stands there yet). */
export class Plan {
  constructor(public id: number, public team: number, public type: number, public slot: number, public base: number,
    public x: number, public z: number, public cost: number) {}
}

interface PendingHit { t: number; team: number; bat: number; bld: number; dmg: number; type: number; splash: number; from: number; }

export interface SimOptions {
  popCap: number;
  seed?: number;
  /** A world without bases, villages or sites: own terrain and one team per home (two or more). */
  world?: { terrain: Terrain; homes: { x: number; z: number }[] };
  /** Fight on this ground instead of the standard map for the seed. */
  terrain?: Terrain;
  /** Custom battlefield: where each team's main base stands (null = the team has none). No villages or expansion sites. */
  bases?: ({ x: number; z: number } | null)[];
}

const MELEE_REACH = [2.2, 1.4, 1.2, 1.6, 1.2];
const FIGHTING_RANKS = [2, 1, 1, 1, 1]; // pikes fight two ranks deep
const RANGED_IN_MELEE = 0.35; // archers/siege are poor brawlers
const MELEE_PACE = 1.35; // global melee lethality: higher = shorter, more decisive fights

const FALLEN_CELL = 5, FALLEN_N = Math.ceil((2 * HALF) / FALLEN_CELL);

export class Sim {
  readonly terrain: Terrain;
  readonly teams: Team[];
  time = 0;
  winner = -1;
  random: () => number;
  bats: (Battalion | undefined)[] = [];
  batList: Battalion[] = [];
  buildings: Building[] = [];
  villages: Village[];
  sites: Site[];
  /** Town walls on this battlefield. */
  ring: WallRing | null = null;
  /** A castle courtyard: walls `h` metres each way from its middle, and a gate `gate` metres wide in the side that faces (fx, fz). */
  court: { x: number; z: number; fx: number; fz: number; h: number; gate: number } | null = null;
  /** Houses and the like: soldiers step around them, nothing else. */
  obstacles: Obstacle[] = [];
  /** Nobody fights (somebody came to look at a siege). `spare`: nothing is wrecked any more, the town has fallen. */
  truce = false;
  spare = false;
  /** Whose town stands here (-1: nobody's), and where crews are at work (for the renderer). */
  townTeam = -1;
  crews: { x: number; z: number; r: number; h?: number }[] = [];
  /** Ground worn bare by feet and wheels: how wide and how badly (for the renderer). */
  trod: { x: number; z: number; r: number; k: number }[] = [];
  /** Tilled land: strips `w` wide side by side, `d` long. 0 ploughed, 1 green, 2 ripe (for the renderer). */
  crops: { x: number; z: number; yaw: number; w: number; d: number; crop: number }[] = [];
  docked = 0;
  /** Missiles on their way to houses; what collapsed and what else happened since somebody last looked. */
  thrown: { t: number; o: Obstacle; dmg: number; fire: number }[] = [];
  falls: { x: number; z: number; r: number }[] = [];
  notes: { k: 'gate' | 'breach'; team: number }[] = [];
  /** Worn-down battalions may join up. */
  merging = true;
  /** Battalions can lose heart and run. How badly each side takes it, where its men run to, and who broke or rallied lately. */
  nerve = false;
  grit = [1, 1];
  refuge: ((b: Battalion) => { x: number; z: number }) | null = null;
  turns: { b: Battalion; broke: boolean }[] = [];
  builders: Builder[] = [];
  private nextBuilderId = 0;
  /** Buildings waiting for a builder to start them. */
  plans = new Map<number, Plan>();
  private nextPlanId = 0;
  events: SimEvent[] = [];
  readonly popCap: number;
  /** Economy/production multiplier: big armies need a faster economy (1 at 5k pop, up to 4 at 20k). */
  readonly scale: number;
  /** Battalions are bigger in huge games so the count of battalions stays manageable. */
  readonly batMul: number;
  private pending: PendingHit[] = [];
  private meleeHits: { bat: number; dmg: number; team: number; from: number }[] = [];
  tick = 0;
  /** False freezes income, production and base building (the AI lab uses this to test armies alone). */
  econ = true;
  private econTimer = 0;
  private villageTimer = 0;

  constructor(opts: SimOptions) {
    this.terrain = opts.world?.terrain ?? opts.terrain ?? new Terrain(opts.seed ?? 7);
    this.random = rng((opts.seed ?? 7) * 31 + 1);
    this.popCap = opts.popCap;
    this.scale = Math.max(1, Math.min(4, opts.popCap / 5000));
    this.batMul = this.scale >= 2 ? 2 : 1;
    const bases = opts.bases, custom = !!opts.world || !!bases;
    this.teams = (opts.world?.homes ?? BASE_SITES).map((s, i) => new Team(i, (bases?.[i] ?? s).x, (bases?.[i] ?? s).z, opts.popCap));
    this.villages = custom ? [] : VILLAGE_SITES.map((s) => new Village(s.x, s.z));
    this.sites = custom ? [] : EXPANSION_SITES.map((s, i) => new Site(i, s.x, s.z));
    if (opts.world) return;
    for (const t of this.teams) {
      if (bases && !bases[t.id]) continue;
      t.armsScale = this.scale;
      const base = this.addBase(t, t.baseX, t.baseZ, t.fdx, t.fdz, true, -1);
      const k = this.buildings[base.keep];
      k.progress = 1;
      k.hp = k.maxHp;
      t.keep = k.id;
      for (let i = 0; i < BUILDER.perMain; i++) this.spawnBuilder(t, base);
    }
  }

  private addBase(t: Team, x: number, z: number, fdx: number, fdz: number, main: boolean, site: number, placeKeep = true) {
    const base = new Base(t.bases.length, t.id, x, z, fdx, fdz, main, site);
    t.bases.push(base);
    this.buildLayout(t, base);
    if (placeKeep) base.keep = this.placeBuilding(t, BT.Keep, -1, base).id;
    else this.addPlan(t, BT.Keep, -1, base, FOUND_COST); // the keep waits for settlers to arrive
    return base;
  }

  private addPlan(t: Team, type: number, slot: number, base: Base, cost: number) {
    const sl = slot >= 0 ? t.layout[slot] : undefined;
    if (sl) sl.used = -2; // reserved
    const pl = new Plan(this.nextPlanId++, t.id, type, slot, base.id, sl ? sl.x : base.x, sl ? sl.z : base.z, cost);
    this.plans.set(pl.id, pl);
    return pl;
  }

  /** Drop a plan (refunding it). A keep plan takes its unbuilt base with it. */
  private cancelPlan(pl: Plan) {
    const t = this.teams[pl.team];
    this.plans.delete(pl.id);
    t.gold += pl.cost;
    if (pl.slot >= 0 && t.layout[pl.slot].used === -2) t.layout[pl.slot].used = -1;
    for (const w of this.builders) if (w.plan === pl.id) w.plan = -1;
    const base = t.bases[pl.base];
    if (pl.type === BT.Keep && base && base.keep < 0 && base.alive) {
      base.alive = false;
      for (const s of this.sites) if (s.base === base) s.base = null;
      for (const other of [...this.plans.values()]) if (other.team === t.id && other.base === base.id) this.cancelPlan(other);
    }
  }

  /** Plans with enemies standing on them, or whose base is gone, are dropped. */
  private checkPlans() {
    for (const pl of [...this.plans.values()]) {
      if (!this.plans.has(pl.id)) continue;
      const base = this.teams[pl.team].bases[pl.base];
      if (!base || !base.alive) { this.cancelPlan(pl); continue; }
      for (const e of this.batList) {
        if (e.team === pl.team || !e.count) continue;
        if (Math.abs(e.cx - pl.x) < 25 + e.radius && Math.abs(e.cz - pl.z) < 25 + e.radius && Math.hypot(e.cx - pl.x, e.cz - pl.z) < 20 + e.radius) {
          this.cancelPlan(pl);
          break;
        }
      }
    }
  }

  /** A builder arrived at a plan: the building is placed and construction starts. */
  private breakGround(pl: Plan) {
    const t = this.teams[pl.team];
    const base = t.bases[pl.base];
    this.plans.delete(pl.id);
    const b = this.placeBuilding(t, pl.type, pl.slot, base);
    if (pl.type === BT.Keep) {
      base.keep = b.id;
      if (!this.buildings[t.keep]?.alive) t.keep = b.id;
    }
    return b;
  }

  /** Why the team can't found a base at this site right now (null = it can). */
  foundBlocker(teamId: number, siteId: number): string | null {
    const site = this.sites[siteId], t = this.teams[teamId];
    if (!site) return 'no such site';
    if (site.owner >= 0) return 'site already taken';
    if (t.gold < FOUND_COST) return `need ${FOUND_COST} gold`;
    if (!this.builders.some((w) => w.alive && w.team === teamId && w.state !== 'flee')) return 'no builders to send';
    let mine = 0;
    for (const b of this.batList) {
      if (!b.count || b.forming) continue;
      const d = Math.hypot(b.cx - site.x, b.cz - site.z);
      if (b.team !== teamId && d < 50) return 'enemies nearby';
      if (b.team === teamId && d < 40) mine += b.count;
    }
    if (!mine) return 'move troops onto the site';
    return null;
  }

  /** Found a new base at an expansion site (a keep goes up, then the base builds itself there too). */
  foundBase(teamId: number, siteId: number) {
    if (this.foundBlocker(teamId, siteId)) return null;
    const site = this.sites[siteId], t = this.teams[teamId];
    t.gold -= FOUND_COST;
    // face the enemy's main base
    const foe = this.teams[1 - teamId];
    let fx = foe.baseX - site.x, fz = foe.baseZ - site.z;
    const l = Math.hypot(fx, fz) || 1;
    fx /= l; fz /= l;
    // the keep plan holds the founding cost (refunded if the site is abandoned before work starts)
    const base = this.addBase(t, site.x, site.z, fx, fz, false, siteId, false);
    site.base = base;
    // the nearest builders walk over as settlers; nothing stands on the site until they break ground
    let planId = -1;
    for (const pl of this.plans.values()) if (pl.team === teamId && pl.base === base.id) planId = pl.id;
    const free = this.builders.filter((w) => w.alive && w.team === teamId && w.state !== 'flee')
      .sort((a, b) => Math.hypot(a.x - site.x, a.z - site.z) - Math.hypot(b.x - site.x, b.z - site.z));
    for (const w of free.slice(0, BUILDER.settlers)) { w.home = base.id; w.task = -1; w.plan = planId; w.state = 'walk'; }
    return base;
  }

  /**
   * Found now if possible; if the only problem is gold, remember the site and save up for it.
   * Returns the reason it can't happen (null = founded or saving).
   */
  requestFound(teamId: number, siteId: number): string | null {
    const why = this.foundBlocker(teamId, siteId);
    if (!why) { this.foundBase(teamId, siteId); return null; }
    if (why.startsWith('need')) { this.teams[teamId].pendingFound = siteId; return null; }
    return why;
  }

  private tryPendingFound(t: Team) {
    if (t.pendingFound < 0) return;
    const why = this.foundBlocker(t.id, t.pendingFound);
    if (!why) { this.foundBase(t.id, t.pendingFound); t.pendingFound = -1; }
    else if (!why.startsWith('need')) t.pendingFound = -1; // troops left, enemies arrived or site taken
  }

  /** Closest living base of a team to a point. */
  nearestBase(teamId: number, x: number, z: number): Base | null {
    let best: Base | null = null, bd = Infinity;
    for (const b of this.teams[teamId].bases) {
      if (!b.alive) continue;
      const d = Math.hypot(b.x - x, b.z - z);
      if (d < bd) { bd = d; best = b; }
    }
    return best;
  }

  batSize(type: number) { return UNIT_STATS[type].batSize * this.batMul; }

  get unitCount() {
    let n = 0;
    for (const b of this.batList) n += b.count;
    return n;
  }

  // =====================================================================
  // Battalions
  // =====================================================================

  /** Adds n soldiers of a type to the team's forming battalion (soldiers appear at x,z on clients). */
  addSoldiers(teamId: number, type: number, n: number, x: number, z: number) {
    const team = this.teams[teamId];
    const base = this.nearestBase(teamId, x, z) ?? team.bases[0];
    while (n > 0) {
      let b = this.bats[base.forming[type]];
      if (!b || !b.alive || !b.forming) {
        const p = this.formingSpot(base, type);
        b = this.createBattalion(teamId, type, p.x, p.z, base.fdx, base.fdz);
        base.forming[type] = b.id;
      }
      const room = this.batSize(type) - b.count;
      const k = Math.min(n, room);
      b.count += k;
      n -= k;
      team.typeCount[type] += k;
      this.events.push({ k: 'spawn', bat: b.id, n: k, x, z });
      if (b.count >= this.batSize(type)) {
        b.forming = false;
        base.forming[type] = -1;
        if (!team.onReady || !team.onReady(b)) this.sendToStaging(b);
      }
    }
  }

  private formingSpot(base: Base, type: number) {
    const lat = [-55, 0, 0, 55, 0][type];
    const dep = [0, 0, -20, -6, -36][type];
    const rx = -base.fdz, rz = base.fdx;
    return { x: base.rallyX + rx * lat + base.fdx * dep, z: base.rallyZ + rz * lat + base.fdz * dep };
  }

  /** Send a finished battalion to a free spot in the staging grid in front of its nearest base. */
  sendToStaging(b: Battalion) {
    const team = this.teams[b.team];
    if (team.rally) {
      // march to the team's rally point and line up there in a 3-wide grid, facing away from home
      const r = team.rally;
      const home = this.nearestBase(b.team, r.x, r.z) ?? team.bases[0];
      let fx = r.x - home.x, fz = r.z - home.z;
      const l = Math.hypot(fx, fz) || 1;
      fx /= l; fz /= l;
      const k = team.rallyCounter++ % 12;
      const m = Math.sqrt(this.batMul);
      const lat = ((k % 3) - 1) * 36 * m, dep = -Math.floor(k / 3) * 18 * m;
      this.orderMove(b, r.x - fz * lat + fx * dep, r.z + fx * lat + fz * dep, fx, fz);
      return;
    }
    const base = this.nearestBase(b.team, b.cx, b.cz) ?? this.teams[b.team].bases[0];
    const cols = base.main ? 6 : 4;
    const k = base.readyCounter++ % (cols * 5);
    const rx = -base.fdz, rz = base.fdx;
    const lat = ((k % cols) - (cols - 1) / 2) * 52;
    const dep = 30 + Math.floor(k / cols) * 26;
    this.orderMove(b, base.rallyX + rx * lat + base.fdx * dep, base.rallyZ + rz * lat + base.fdz * dep, base.fdx, base.fdz);
  }

  createBattalion(teamId: number, type: number, x: number, z: number, dx: number, dz: number) {
    const id = this.bats.length;
    const b = new Battalion(id, teamId, type, x, z);
    b.dx = b.odx = dx; b.dz = b.odz = dz;
    b.num = this.teams[teamId].nextBatNum++;
    b.width = Math.round(UNIT_STATS[type].width * Math.sqrt(this.batMul));
    this.bats.push(b);
    this.batList.push(b);
    return b;
  }

  /** An empty battalion is struck off without anybody having fallen. */
  dismiss(b: Battalion) { if (b.alive) this.removeBattalion(b); }

  private removeBattalion(b: Battalion) {
    b.alive = false;
    b.selected = false;
    this.bats[b.id] = undefined;
    const k = this.batList.indexOf(b);
    if (k >= 0) this.batList.splice(k, 1);
    this.events.push({ k: 'gone', bat: b.id });
  }

  /** Apply damage to a battalion; whole soldiers die as their HP runs out. */
  damageBattalion(b: Battalion, dmg: number, fromTeam: number, melee: boolean, fromBat = -1) {
    if (!b.alive || b.count <= 0) return;
    const team = this.teams[b.team];
    const hp = UNIT_STATS[b.type].hp * team.mods.hp[b.type] * team.armsMul * (1 + b.rank * RANK_BONUS);
    b.wounds += dmg; b.hitAt = this.time;
    let killed = 0;
    while (b.wounds >= hp && b.count > 0) { b.wounds -= hp; b.count--; killed++; }
    if (!killed) return;
    shake(this, b, lossShare(b, killed) * (b.broken ? 0 : 1));
    team.typeCount[b.type] -= killed;
    team.losses += killed;
    if (fromTeam >= 0 && fromTeam !== b.team) {
      const k = this.teams[fromTeam];
      const g = UNIT_STATS[b.type].cost * KILL_REWARD * killed;
      k.gold += g; k.goldFromKills += g; k.kills += killed;
      const killer = fromBat >= 0 ? this.bats[fromBat] : undefined;
      if (killer && killer.alive) this.addKills(killer, killed);
    }
    this.events.push({ k: 'death', bat: b.id, n: killed, melee });
    this.strew(b, killed, melee);
    if (b.count === 0) { b.wounds = 0; if (!b.forming) this.removeBattalion(b); }
  }

  /** Veterancy: count kills and promote at the thresholds. */
  private addKills(b: Battalion, n: number) {
    b.kills += n;
    const size = this.batSize(b.type);
    let rank = 0;
    while (rank < RANK_KILLS.length && b.kills >= RANK_KILLS[rank] * size) rank++;
    if (rank > b.rank) {
      b.rank = rank;
      this.events.push({ k: 'rank', bat: b.id, rank });
    }
  }

  // =====================================================================
  // Orders (the only thing a player sends to the server)
  // =====================================================================

  orderMove(b: Battalion, x: number, z: number, dx: number, dz: number, width?: number, attack = false) {
    if (!b.alive || b.deaf) return;
    const len = Math.hypot(dx, dz) || 1;
    x = Math.max(-HALF + 3, Math.min(HALF - 3, x));
    z = Math.max(-HALF + 3, Math.min(HALF - 3, z));
    b.odx = b.dx = dx / len; b.odz = b.dz = dz / len;
    if (width) this.setWidth(b, width);
    b.tx = b.ox = x; b.tz = b.oz = z;
    b.target = b.targetBld = -1; b.raze = null; b.post = NaN; b.dock = null; b.site = -1;
    if (!b.aloft) b.climb = 0;
    b.mode = attack ? 'attack' : 'move';
    if (b.forming) {
      b.forming = false;
      for (const base of this.teams[b.team].bases) if (base.forming[b.type] === b.id) base.forming[b.type] = -1;
    }
  }

  setWidth(b: Battalion, width: number) { const w = Math.max(1, Math.round(width)); if (b.wide) b.wide = w; else b.width = w; }

  /** Go after one enemy battalion until it is gone. */
  orderAttack(b: Battalion, e: Battalion) {
    if (!b.alive || b.deaf || !e.alive || e.team === b.team) return;
    this.orderMove(b, e.cx, e.cz, e.cx - b.cx, e.cz - b.cz, undefined, true);
    b.target = e.id;
  }
  /** Bring one building (or a gate, or a stretch of wall) down. */
  orderAttackBuilding(b: Battalion, bl: Building) {
    if (!b.alive || b.deaf || !bl.alive || bl.team === b.team) return;
    if (b.aloft && bl.type >= BT.Wall) { orderPost(this, b, this.ring!.angle(bl.x, bl.z)); return; }
    this.orderMove(b, bl.x, bl.z, bl.x - b.cx, bl.z - b.cz, undefined, true);
    b.targetBld = bl.id;
  }
  /** Burn or break down a house. */
  orderRaze(b: Battalion, o: Obstacle) {
    if (!b.alive || b.deaf || !o.tough || o.hp <= 0) return;
    this.orderMove(b, o.x, o.z, o.x - b.cx, o.z - b.cz, undefined, true);
    b.raze = o;
  }
  /** Up onto the town wall at this angle. False: they cannot get there. */
  orderPost(b: Battalion, a: number) { return orderPost(this, b, a); }
  /** Stop and stand here. */
  orderHalt(b: Battalion) {
    if (!b.alive || b.forming || b.deaf) return;
    if (b.aloft) { b.post = b.wa; b.mode = 'idle'; b.target = b.targetBld = -1; b.raze = null; return; }
    this.orderMove(b, b.ax, b.az, b.dx, b.dz);
    b.mode = 'idle'; b.run = false;
  }

  /** Put finished town walls around (x, z), main gate towards (fx, fz). */
  raiseWalls(team: number, x: number, z: number, line: Outline, fx: number, fz: number) {
    const ring = this.ring = new WallRing(team, x, z, line, fx, fz), r = ring.r;
    for (let k = 0; k < WALL_PARTS; k++) {
      const a = ring.angleOf(k), p = ring.point(a, r), q = ring.point(a, r + 1);
      const b = new Building(this.buildings.length, team, WallRing.isGate(k) ? BT.Gate : BT.Wall, p.x, p.z, -1, 1);
      b.progress = 1; b.hp = b.maxHp; b.fx = q.x - p.x; b.fz = q.z - p.z;
      this.buildings.push(b); ring.parts.push(b);
    }
    return ring;
  }

  /** Where newly finished battalions march (null = stage in front of their own base). */
  setRally(teamId: number, x: number | null, z = 0) {
    const t = this.teams[teamId];
    if (x === null) { t.rally = null; return; }
    t.rally = { x: Math.max(-HALF + 10, Math.min(HALF - 10, x)), z: Math.max(-HALF + 10, Math.min(HALF - 10, z)) };
    t.rallyCounter = 0;
  }

  /** Upgrades cost more in big games (their economies are much bigger). */
  upgradeCost(type: number, idx: number) { return Math.round(UPGRADES[type][idx].cost * Math.pow(this.scale, 1.5) / 50) * 50; }

  /** Why the team can't start this upgrade now (null = it can). */
  researchBlocker(teamId: number, type: number, idx: number): string | null {
    const t = this.teams[teamId];
    if (t.upgrades[type][idx]) return 'already researched';
    const r = t.research[type];
    if (r) return r.idx === idx ? 'researching' : 'another upgrade for this unit is in progress';
    const bt = PRODUCER[type];
    if (!this.buildings.some((b) => b.alive && b.team === teamId && b.type === bt && b.done)) return `needs a ${BUILDING_STATS[bt].name}`;
    if (t.gold < this.upgradeCost(type, idx)) return `need ${this.upgradeCost(type, idx)} gold`;
    return null;
  }

  research(teamId: number, type: number, idx: number) {
    if (this.researchBlocker(teamId, type, idx)) return false;
    const t = this.teams[teamId];
    t.gold -= this.upgradeCost(type, idx);
    t.research[type] = { idx, left: UPGRADES[type][idx].time };
    return true;
  }

  /** Research now if possible; if only gold is missing, save up for it (production holds back the cost). */
  requestResearch(teamId: number, type: number, idx: number): string | null {
    const t = this.teams[teamId];
    if (t.pendingResearch[type] === idx) { t.pendingResearch[type] = -1; return null; } // clicking again cancels
    const why = this.researchBlocker(teamId, type, idx);
    if (!why) { this.research(teamId, type, idx); return null; }
    if (why.startsWith('need ') && why.endsWith('gold')) { t.pendingResearch[type] = idx; return null; }
    return why;
  }

  private tryPendingResearch(t: Team) {
    for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
      const idx = t.pendingResearch[ty];
      if (idx < 0 || t.research[ty]) continue;
      const why = this.researchBlocker(t.id, ty, idx);
      if (!why) { this.research(t.id, ty, idx); t.pendingResearch[ty] = -1; }
      else if (!(why.startsWith('need ') && why.endsWith('gold'))) t.pendingResearch[ty] = -1;
    }
  }

  private finishResearch(t: Team, type: number, idx: number) {
    t.upgrades[type][idx] = true;
    const fx = UPGRADES[type][idx].fx, m = t.mods;
    if (fx.hp) m.hp[type] *= fx.hp;
    if (fx.dmg) m.dmg[type] *= fx.dmg;
    if (fx.range) m.range[type] *= fx.range;
    if (fx.speed) m.speedT[type] *= fx.speed;
    if (fx.arrowTaken) m.arrowTaken[type] *= fx.arrowTaken;
    if (fx.charge) m.charge[type] *= fx.charge;
    if (fx.chargeTaken) m.chargeTaken[type] *= fx.chargeTaken;
    this.events.push({ k: 'upgrade', team: t.id, type, idx });
  }

  /** Move a group of battalions, keeping their relative arrangement. */
  orderGroupMove(group: Battalion[], x: number, z: number, attack = false, face?: { x: number; z: number }) {
    group = group.filter((b) => !b.deaf);
    if (!group.length) return;
    let gx = 0, gz = 0, fx = 0, fz = 0;
    for (const b of group) { gx += b.ax; gz += b.az; fx += b.dx; fz += b.dz; }
    gx /= group.length; gz /= group.length;
    let ndx = x - gx, ndz = z - gz;
    const dist = Math.hypot(ndx, ndz);
    const fl = Math.hypot(fx, fz) || 1;
    fx /= fl; fz /= fl;
    if (dist < 6) { ndx = fx; ndz = fz; } else { ndx /= dist; ndz /= dist; }
    if (face) { const l = Math.hypot(face.x, face.z) || 1; ndx = face.x / l; ndz = face.z / l; }
    const a = Math.atan2(ndx, ndz) - Math.atan2(fx, fz);
    const c = Math.cos(a), s = Math.sin(a);
    for (const b of group) {
      const ox = b.ax - gx, oz = b.az - gz;
      const rx = ox * c + oz * s, rz = -ox * s + oz * c;
      this.orderMove(b, x + rx, z + rz, ndx, ndz, undefined, attack);
    }
  }

  /** Spread battalions along a line from (x0,z0) to (x1,z1), facing perpendicular to it. */
  orderLine(group: Battalion[], x0: number, z0: number, x1: number, z1: number, attack = false) {
    for (const p of planLine(group.filter((b) => !b.deaf), x0, z0, x1, z1)) this.orderMove(p.b, p.x, p.z, p.fx, p.fz, p.width, attack);
  }

  // =====================================================================
  // Buildings & base layout
  // =====================================================================

  private buildLayout(t: Team, base: Base) {
    const fx = base.fdx, fz = base.fdz, rx = -fz, rz = fx;
    const S = 12;
    const R = base.main ? 6.5 : 4.4; // in grid cells
    const n = Math.ceil(R);
    // expansions are built up after the main base's inner ring (small distance offset)
    const bias = base.main ? 0 : 1.5;
    for (let v = -n; v <= n; v++) {
      for (let u = -n; u <= n; u++) {
        if (Math.abs(u) <= 1 && Math.abs(v) <= 1) continue;
        const d = Math.hypot(u, v);
        if (d > R) continue;
        const x = base.x + rx * u * S + fx * v * S;
        const z = base.z + rz * u * S + fz * v * S;
        if (Math.abs(x) > HALF - 8 || Math.abs(z) > HALF - 8) continue;
        t.layout.push({ x, z, kind: v >= 0 ? 'front' : 'back', used: -1, d: d + bias + (v >= 0 ? 0 : 0.01), base: base.id });
      }
    }
    const towers = base.main ? 11 : 6, TR = base.main ? 92 : 62;
    for (let k = 0; k < towers; k++) {
      const a = -Math.PI * 0.55 + (k / (towers - 1)) * Math.PI * 1.1;
      const lx = Math.sin(a) * TR, lv = Math.cos(a) * TR;
      t.layout.push({ x: base.x + rx * lx + fx * lv, z: base.z + rz * lx + fz * lv, kind: 'tower', used: -1, d: Math.abs(a) + bias, base: base.id });
    }
    // keep existing slot indices stable (buildings reference them): sort only the new slots, append
    const fresh = t.layout.filter((s) => s.base === base.id && s.used < 0);
    const old = t.layout.filter((s) => s.base !== base.id);
    fresh.sort((a, b) => a.d - b.d);
    t.layout.length = 0;
    t.layout.push(...old, ...fresh);
  }

  placeBuilding(t: Team, type: number, slotIdx: number, baseArg?: Base) {
    const id = this.buildings.length;
    const slot = slotIdx >= 0 ? t.layout[slotIdx] : undefined;
    const base = baseArg ?? (slot ? t.bases[slot.base] : t.bases[0]);
    const x = slot ? slot.x : base.x;
    const z = slot ? slot.z : base.z;
    const b = new Building(id, t.id, type, x, z, slotIdx, t.mods.buildingHp);
    b.fx = base.fdx; b.fz = base.fdz; b.base = base.id;
    if (slot) slot.used = id;
    this.buildings.push(b);
    return b;
  }

  damageBuilding(b: Building, amt: number, fromTeam: number) {
    if (!b.alive || this.spare) return;
    b.hp -= amt;
    if (b.hp > 0) return;
    b.alive = false;
    this.falls.push({ x: b.x, z: b.z, r: b.type >= BT.Wall ? 9 : b.radius + 2 });
    if (b.type >= BT.Wall && this.ring) { this.ring.breaches++; this.notes.push({ k: 'breach', team: 1 - b.team }); }
    const t = this.teams[b.team];
    if (b.slot >= 0) t.layout[b.slot].used = -1;
    if (b.prodType >= 0) t.queued[b.prodType] -= b.prodCount;
    if (fromTeam >= 0 && fromTeam !== b.team) {
      const g = Math.max(60, BUILDING_STATS[b.type].cost) * BUILDING_KILL_REWARD;
      this.teams[fromTeam].gold += g;
      this.teams[fromTeam].goldFromKills += g;
    }
    if (b.type === BT.Keep) {
      const base = t.bases[b.base];
      if (base) {
        base.alive = false;
        for (const s of this.sites) if (s.base === base) s.base = null;
      }
      const alive = t.bases.find((x) => x.alive && x.keep >= 0 && this.buildings[x.keep].alive);
      if (alive) t.keep = alive.keep;
      else {
        // lost every standing keep (an expansion nobody has started yet doesn't count)
        for (const pl of [...this.plans.values()]) if (pl.team === t.id) this.cancelPlan(pl);
        if (this.winner < 0) this.winner = 1 - b.team;
      }
    }
  }

  // =====================================================================
  // Step
  // =====================================================================

  step() {
    if (this.winner >= 0) return;
    const dt = TICK;
    this.tick++;
    this.time += dt;
    this.econTimer += dt;
    if (this.econTimer >= 1) {
      this.econTimer -= 1;
      this.checkPlans();
      if (this.econ) for (const t of this.teams) { this.tryPendingFound(t); this.tryPendingResearch(t); this.baseBuilder(t); }
      this.mergeRemnants();
      if (++this.seconds % 10 === 0) this.bury();
      stepFires(this);
    }
    if (this.econ) for (const t of this.teams) this.economy(t, dt);
    this.villageTimer += dt;
    if (this.villageTimer >= 0.5) { this.villageTimer -= 0.5; this.updateVillages(0.5); }
    for (const b of this.batList) this.geometry(b);
    if (this.nerve && this.tick % 10 === 0) stepMorale(this, dt * 10);
    if (this.ring) stepRing(this);
    for (const b of this.batList) this.think(b);
    // melee is resolved simultaneously: everyone strikes, then casualties are applied
    this.meleeHits.length = 0;
    // alternate the processing order each tick so neither team systematically acts first
    const list = this.batList, odd = (this.tick & 1) === 1;
    for (let k = 0; k < list.length; k++) this.fight(list[odd ? list.length - 1 - k : k], dt);
    for (const h of this.meleeHits) { const e = this.bats[h.bat]; if (e && e.alive) this.damageBattalion(e, h.dmg, h.team, true, h.from); }
    for (const b of this.batList) this.move(b, dt);
    this.resolveHits();
    this.updateDefenses(dt);
    this.updateBuilders(dt);
  }

  private geometry(b: Battalion) {
    const half = b.depth / 2;
    b.cx = b.ax - b.dx * half;
    b.cz = b.az - b.dz * half;
    b.radius = Math.hypot(b.frontage, b.depth) / 2;
    if (this.ring) b.inside = b.aloft || this.ring.inside(b.cx, b.cz);
  }

  /**
   * Worn-down battalions standing idle near another under-strength battalion of the same type merge
   * into it, so a long war doesn't leave hundreds of tiny battalions behind.
   */
  private mergeRemnants() {
    if (!this.merging) return;
    const idle = this.batList.filter((b) => b.count > 0 && !b.aloft && !b.dock && !b.gear && !b.deaf && !b.forming && !b.moving && b.melee < 0
      && b.engageBat < 0 && b.engageBld < 0 && !b.selected && b.count < this.batSize(b.type) * 0.5);
    for (let i = 0; i < idle.length; i++) {
      const a = idle[i];
      if (!a.alive || !a.count) continue;
      for (let j = i + 1; j < idle.length; j++) {
        const b = idle[j];
        if (!b.alive || !b.count || b.team !== a.team || b.type !== a.type || b.tag !== a.tag) continue;
        if (Math.hypot(a.cx - b.cx, a.cz - b.cz) > 60) continue;
        const [big, small] = a.count >= b.count ? [a, b] : [b, a];
        const n = Math.min(small.count, this.batSize(big.type) - big.count);
        if (n < small.count) continue; // only merge whole battalions
        big.kills += small.kills;
        big.rank = Math.max(big.rank, small.rank);
        big.morale = (big.morale * big.count + small.morale * n) / (big.count + n); big.start += small.start;
        big.count += n;
        small.count = 0;
        this.events.push({ k: 'merge', from: small.id, to: big.id, n });
        this.removeBattalion(small);
        break;
      }
    }
  }

  /** Gap between the edges of two formations (negative = overlapping). */
  private gap(a: Battalion, b: Battalion) {
    const dx = b.cx - a.cx, dz = b.cz - a.cz;
    const d = Math.hypot(dx, dz) || 1e-6;
    const ux = dx / d, uz = dz / d;
    return d - a.extent(ux, uz) - b.extent(ux, uz);
  }

  private gapToBuilding(a: Battalion, bl: Building) {
    const dx = bl.x - a.cx, dz = bl.z - a.cz;
    const d = Math.hypot(dx, dz) || 1e-6;
    // men hack at a gate with their front rank; engines only need it in range
    if (bl.type >= BT.Wall) return UNIT_STATS[a.type].ranged ? d - a.extent(dx / d, dz / d) : Math.max(0, Math.hypot(bl.x - a.ax, bl.z - a.az) - 6);
    return d - a.extent(dx / d, dz / d) - bl.radius;
  }

  /** Standing walls between these two? (Arrows fly over, blades do not reach.) */
  private walled(b: Battalion, e: Battalion) {
    const r = this.ring;
    if (!r || b.inside === e.inside) return false;
    const gap = (k: number) => !r.parts[k].alive || ((r.open || r.forced[k]) && r.parts[k].type === BT.Gate);
    return !gap(r.index(r.angle(e.cx, e.cz))) && !gap(r.index(r.angle(b.cx, b.cz)));
  }
  /** This battalion is outside shut gates. */
  private shutOut(b: Battalion) { const r = this.ring; return !!r && !r.open && b.team !== r.team && !r.ways && !b.aloft && !r.inside(b.ax, b.az); }

  /** Outside shut gates with orders that lead inside: break in. Returns false when there is nothing to break. */
  private besiege(b: Battalion) {
    const r = this.ring!, st = UNIT_STATS[b.type], a = r.angle(b.ax, b.az);
    const told = b.targetBld >= 0 ? this.buildings[b.targetBld] : undefined;
    if (escalade(this, b)) return true;
    if (b.type === UT.Siege) {
      const bl = told?.alive && told.type >= BT.Wall ? told : (r.parts[r.index(a)] as Building);
      const range = this.reachOf(b), g = this.gapToBuilding(b, bl);
      b.engageBld = bl.id;
      this.turnToward(b, bl.x - b.ax, bl.z - b.az, 0.08);
      if (g > range * 0.92) { const l = Math.hypot(bl.x - b.ax, bl.z - b.az) || 1, k = g - range * 0.85; b.tx = b.ax + ((bl.x - b.ax) / l) * k; b.tz = b.az + ((bl.z - b.az) / l) * k; } else { b.tx = b.ax; b.tz = b.az; }
      return true;
    }
    if (st.ranged) return false;
    const k = told?.alive && told.type === BT.Gate ? r.parts.indexOf(told) : r.gateNear(a);
    if (k < 0) return false;
    const gate = r.parts[k] as Building, o = r.angleOf(k);
    // room for three battalions at the gate; the rest wait out of bowshot
    let ahead = 0;
    const mine = Math.hypot(b.ax - gate.x, b.az - gate.z);
    for (const q of this.batList) if (q !== b && q.team === b.team && q.engageBld === gate.id && q.type !== UT.Siege && Math.hypot(q.ax - gate.x, q.az - gate.z) < mine) ahead++;
    b.engageBld = gate.id;
    const p = ahead < 3 ? r.point(o, r.r + 1.6 + ahead * 0.8, [0, -4, 4][ahead]) : r.point(o, r.r + 44, ((b.id % 5) - 2) * 26);
    b.tx = p.x; b.tz = p.z;
    this.turnToward(b, gate.x - b.ax, gate.z - b.az, 0.08);
    return true;
  }

  /** How far a battalion shoots: further from up on a wall. */
  reachOf(b: Battalion) { return UNIT_STATS[b.type].range * this.teams[b.team].mods.range[b.type] * (b.aloft ? 1.3 : 1); }
  /** Something thrown at somebody: `n` pieces seen in the air, `dmg` when they land after `t` seconds. */
  shoot(b: Battalion, e: Battalion, dmg: number, n: number, t: number) {
    this.pending.push({ t: this.time + t, team: b.team, bat: e.id, bld: -1, dmg, type: b.type, splash: 0, from: b.id });
    this.events.push({ k: 'volley', from: b.id, to: e.id, n, stone: false, t });
  }

  /** Decide what each battalion is fighting and where its anchor should go. */
  private think(b: Battalion) {
    if (b.count === 0) { b.melee = b.engageBat = b.engageBld = -1; return; }
    if (this.truce) { b.melee = b.engageBat = b.engageBld = -1; b.tx = b.ox; b.tz = b.oz; this.turnToward(b, b.odx, b.odz, 0.06); return; }
    if (b.broken) { b.melee = b.engageBat = b.engageBld = -1; b.tx = b.ox; b.tz = b.oz; this.turnToward(b, b.tx - b.ax, b.tz - b.az, 0.3); return; }
    const st = UNIT_STATS[b.type];
    const mods = this.teams[b.team].mods;
    const range = this.reachOf(b);
    const reach = MELEE_REACH[b.type];
    const told = b.target >= 0 ? this.bats[b.target] : undefined;
    if (b.target >= 0 && (!told || !told.alive || !told.count)) { b.target = -1; this.orderHalt(b); }
    if (b.targetBld >= 0 && (!this.buildings[b.targetBld].alive || this.buildings[b.targetBld].team === b.team)) {
      // a fallen gate is there to go through; after anything else they stand and wait
      const wall = this.buildings[b.targetBld].type >= BT.Wall && !!this.ring;
      b.targetBld = -1;
      if (wall && UNIT_STATS[b.type].ranged) this.orderHalt(b);
    }
    if (told && b.target >= 0) { b.ox = told.cx; b.oz = told.cz; b.mode = 'attack'; }
    const ring = this.ring;

    // hand to hand at the head of the ladders
    const duel = ring ? wallFoe(this, b) : null;
    if (duel) { b.melee = b.engageBat = duel.id; b.engageBld = -1; return; }
    if (b.aloft) overTheTop(this, b);

    // nearest enemy formation
    let near: Battalion | null = null, nearGap = Infinity;
    let threat: Battalion | null = null, threatGap = Infinity;
    const prevId = b.melee >= 0 ? b.melee : b.engageBat;
    let prevGap = Infinity;
    for (const e of this.batList) {
      if (e.team === b.team || e.count === 0) continue;
      // cheap reject: nothing beyond ~80 m of edge-to-edge distance matters to this battalion
      const qx = e.cx - b.cx, qz = e.cz - b.cz, reach = b.radius + e.radius + 80;
      if (qx * qx + qz * qz > reach * reach) continue;
      const g = this.gap(b, e);
      // walls keep blades apart; a unit sent in goes after them only once there is a way through
      if (ring && !st.ranged && this.walled(b, e) && (b.mode !== 'attack' || g < 4 || (b.team !== ring.team && !ring.open && !ring.ways))) continue;
      if (e.id === prevId) prevGap = g;
      if (g < nearGap) { nearGap = g; near = e; }
      if (!UNIT_STATS[e.type].ranged && g < threatGap) { threatGap = g; threat = e; }
    }
    // stick with the current opponent unless another is clearly closer (stops target flip-flopping)
    if (prevGap < nearGap + 2.5) { near = this.bats[prevId] ?? near; nearGap = prevGap; }
    b.melee = near && nearGap < reach && !(ring && this.walled(b, near)) ? near.id : -1;
    // told to attack somebody: nobody else matters until swords cross
    if (told && b.target >= 0 && b.melee < 0) { near = told; nearGap = this.gap(b, told); }
    else if (!b.fire && st.ranged && b.melee < 0) near = null;
    b.engageBat = -1; b.engageBld = -1;

    // default: head for the ordered spot
    b.tx = b.ox; b.tz = b.oz;
    if (b.mode === 'move') {
      if (Math.hypot(b.ox - b.ax, b.oz - b.az) < 0.5) b.mode = 'idle';
      return;
    }
    if (b.melee >= 0) {
      // locked in melee: hold ground and turn toward the enemy (unless holding the line)
      b.engageBat = b.melee;
      b.tx = b.ax; b.tz = b.az;
      if (b.stance !== 'hold') this.turnToward(b, near!.cx - b.ax, near!.cz - b.az, 0.04);
      return;
    }

    const goal = told && b.target >= 0 ? told : null;
    if (b.raze && razing(this, b)) return;
    if (ring && b.dock && !b.aloft && b.team !== ring.team && escalade(this, b)) return;
    if (ring && (this.shutOut(b) || (b.targetBld >= 0 && b.gear !== Gear.None && !b.inside && b.team !== ring.team))) {
      const wants = b.targetBld >= 0 || !!b.raze || (b.mode === 'attack' && (goal ? goal.inside : ring.inside(b.ox, b.oz)));
      const free = near && nearGap < 32 && !near.inside && !goal;
      if (wants && !free && !(st.ranged && b.type !== UT.Siege) && this.besiege(b)) return;
    }
    const hold = b.stance === 'hold' && !goal;
    const R = goal ? Infinity : hold ? (st.ranged ? range : 0) : st.ranged ? range + 10 : b.mode === 'attack' ? 32 : 24;
    if (near && nearGap < R) {
      // melee units won't chase far from where they were told to stand
      const leashOk = !!goal || st.ranged || b.mode === 'attack' || Math.hypot(near.cx - b.ox, near.cz - b.oz) < 50;
      if (leashOk) {
        b.engageBat = near.id;
        const dx = near.cx - b.cx, dz = near.cz - b.cz, d = Math.hypot(dx, dz) || 1;
        const ux = dx / d, uz = dz / d;
        if (st.ranged) {
          const edge = d - near.extent(ux, uz);
          this.turnToward(b, near.cx - b.ax, near.cz - b.az, 0.08);
          if (edge <= range) { b.tx = b.ax; b.tz = b.az; }
          else if (ring && b.mode !== 'attack' && this.walled(b, near)) { b.engageBat = -1; b.tx = b.ox; b.tz = b.oz; } // nobody leaves the walls for a better shot
          else if (!hold) { b.tx = b.ax + ux * (edge - range * 0.9); b.tz = b.az + uz * (edge - range * 0.9); }
          else { b.engageBat = -1; }
        } else if (!hold) {
          this.turnToward(b, near.cx - b.ax, near.cz - b.az, 0.08);
          // bring our front edge onto their nearest edge
          const stop = near.extent(ux, uz) - 0.4;
          b.tx = near.cx - ux * stop; b.tz = near.cz - uz * stop;
        }
      }
    }
    if (b.engageBat < 0 && (!hold || b.targetBld >= 0) && (b.fire || !st.ranged || b.targetBld >= 0)) {
      let bd = R;
      for (const bl of this.buildings) {
        if (!bl.alive || bl.team === b.team) continue;
        if (b.targetBld >= 0 ? bl.id !== b.targetBld : bl.type >= BT.Wall) continue;
        if (ring && !st.ranged && bl.type < BT.Wall && !b.inside && !ring.open && ring.inside(bl.x, bl.z)) continue;
        const g = b.targetBld >= 0 ? 0 : this.gapToBuilding(b, bl);
        if (g < bd) { bd = g; b.engageBld = bl.id; }
      }
      if (b.engageBld >= 0) {
        const bl = this.buildings[b.engageBld];
        const dx = bl.x - b.cx, dz = bl.z - b.cz, d = Math.hypot(dx, dz) || 1;
        this.turnToward(b, bl.x - b.ax, bl.z - b.az, 0.08);
        const want = st.ranged ? range * 0.9 : 0.5;
        const g = this.gapToBuilding(b, bl);
        if (g > want) { b.tx = b.ax + (dx / d) * (g - want); b.tz = b.az + (dz / d) * (g - want); }
        else { b.tx = b.ax; b.tz = b.az; }
      }
    }
    // skirmishers back away from approaching melee
    if (b.stance === 'skirmish' && st.ranged && threat && threatGap < 16) {
      const dx = b.cx - threat.cx, dz = b.cz - threat.cz, l = Math.hypot(dx, dz) || 1;
      b.tx = b.ax + (dx / l) * 14; b.tz = b.az + (dz / l) * 14;
    }
    // nothing to fight: return to the ordered spot and facing
    if (b.engageBat < 0 && b.engageBld < 0) {
      this.turnToward(b, b.odx, b.odz, 0.06);
      if (b.mode === 'attack' && Math.hypot(b.ox - b.ax, b.oz - b.az) < 1) b.mode = 'idle';
    }
  }

  turnToward(b: Battalion, x: number, z: number, rate: number) {
    if (b.aloft) return;
    const l = Math.hypot(x, z);
    if (l < 1e-6) return;
    const want = Math.atan2(x / l, z / l);
    const cur = Math.atan2(b.dx, b.dz);
    let da = want - cur;
    da = Math.atan2(Math.sin(da), Math.cos(da));
    if (Math.abs(da) < 0.03) return; // ~2 degrees: close enough, don't fidget
    const a = cur + Math.max(-rate, Math.min(rate, da * 0.35));
    b.dx = Math.sin(a); b.dz = Math.cos(a);
  }

  /** Melee exchanges and ranged volleys. */
  private fight(b: Battalion, dt: number) {
    if (!b.alive || b.count === 0) return;
    const st = UNIT_STATS[b.type];
    const team = this.teams[b.team];
    const mods = team.mods;
    const dmgMul = mods.dmg[b.type] * team.armsMul * (1 + b.rank * RANK_BONUS) * (b.wind < 0.3 ? 0.85 : 1);
    b.cd -= dt;

    if (b.melee >= 0) {
      const e = this.bats[b.melee];
      if (!e || !e.alive) return;
      // how many of our soldiers can reach them: limited by our frontage and the side we touch
      const dx = b.cx - e.cx, dz = b.cz - e.cz, d = Math.hypot(dx, dz) || 1;
      const side = (dx / d) * e.dx + (dz / d) * e.dz; // +1 = we hit their front, -1 = their rear
      const sideLen = Math.abs(side) > 0.5 ? e.frontage : e.depth;
      const contact = Math.min(b.frontage, sideLen + 2);
      const fighters = Math.min(b.count, FIGHTING_RANKS[b.type] * Math.max(1, Math.ceil(contact / b.spacing)));
      const [room, edge] = narrow(b, e);
      let mult = st.bonus[e.type] * dmgMul * edge;
      if (room < Infinity) { /* no flanks up there */ } else if (side < -0.5) mult *= 2.0; // rear
      else if (side <= 0.5) mult *= 1.5; // flank
      if (st.ranged || b.type === UT.Siege) mult *= RANGED_IN_MELEE;
      let dmg = Math.min(fighters, room) * (st.dmg / st.cooldown) * mult * MELEE_PACE * dt;
      // a running cavalry charge lands one heavy blow on contact
      if (b.type === UT.Cav && b.charge > 10) {
        dmg += fighters * st.dmg * 2.4 * st.bonus[e.type] * dmgMul * mods.charge[b.type] * this.teams[e.team].mods.chargeTaken[e.type];
        shake(this, e, chargeShock(e.type, side));
      }
      b.charge = 0;
      this.meleeHits.push({ bat: e.id, dmg, team: b.team, from: b.id });
      return;
    }
    if (b.aloft && !st.ranged && b.cd <= 0 && !this.truce) pelt(this, b);
    if (st.ranged && b.cd <= 0) {
      const range = this.reachOf(b);
      const e = b.engageBat >= 0 ? this.bats[b.engageBat] : undefined;
      if (e && e.alive && e.count) {
        const dx = e.cx - b.cx, dz = e.cz - b.cz, d = Math.hypot(dx, dz) || 1;
        const edge = d - e.extent(dx / d, dz / d);
        if (edge <= range && edge >= st.minRange) {
          b.cd = st.cooldown;
          const acc = Math.max(0.25, 1.0 - 0.4 * (edge / range));
          const density = Math.min(1, e.count / Math.max(1, e.frontage * e.depth) * 1.5);
          let hits: number;
          // a stone flattens a few packed soldiers; arrows hit more often into dense blocks
          if (b.type === UT.Siege) hits = b.count * Math.min(4, Math.max(1, Math.PI * st.splash * st.splash * density * 0.35)) * acc;
          else hits = b.count * acc * (0.6 + density * 0.4);
          const t = Math.max(0.2, d / st.projSpeed);
          this.pending.push({ t: this.time + t, team: b.team, bat: e.id, bld: -1, dmg: hits * st.dmg * dmgMul * st.bonus[e.type], type: b.type, splash: st.splash, from: b.id });
          this.events.push({ k: 'volley', from: b.id, to: e.id, n: b.count, stone: b.type === UT.Siege, t });
        }
        return;
      }
    }
    if (b.engageBld >= 0) {
      const bl = this.buildings[b.engageBld];
      if (!bl.alive) return;
      const g = this.gapToBuilding(b, bl);
      if (st.ranged) {
        const range = this.reachOf(b);
        if (b.cd <= 0 && g <= range) {
          b.cd = st.cooldown;
          const d = Math.hypot(bl.x - b.cx, bl.z - b.cz);
          const t = Math.max(0.2, d / st.projSpeed);
          this.pending.push({ t: this.time + t, team: b.team, bat: -1, bld: bl.id, dmg: b.count * 0.7 * st.dmg * dmgMul * st.vsBuilding, type: b.type, splash: 0, from: b.id });
          this.events.push({ k: 'volley', from: b.id, to: -(bl.id + 2), n: b.count, stone: b.type === UT.Siege, t });
        }
      } else if (g < MELEE_REACH[b.type] + 1) {
        const fighters = Math.min(b.count, Math.ceil((bl.radius * 2) / b.spacing) * 2);
        // bare hands get nowhere against oak and iron; a ram does
        const ram = bl.type === BT.Gate ? (b.gear === Gear.Ram ? 1 : 0.2) : 1;
        this.damageBuilding(bl, (fighters * (st.dmg / st.cooldown) * dmgMul * st.vsBuilding * ram + (ram === 1 && bl.type === BT.Gate ? 330 : 0)) * dt, b.team);
        if (bl.type < BT.Wall && bl.type !== BT.Keep && bl.type !== BT.Tower && this.ring) bl.fire = Math.min(1, bl.fire + dt * 0.05);
      }
    }
  }

  /** How fast the ground lets formations move (1 = open field). */
  protected goAt(x: number, z: number) { return 1 - this.terrain.forestAt(x, z) * 0.45; }

  /** The fallen per square metre, on a coarse grid: formations slow down where they have to climb over them. */
  private fallen = new Float32Array(FALLEN_N * FALLEN_N);
  private strewn = 0;
  private seconds = 0;
  private bury() { for (let k = 0; k < this.fallen.length; k++) this.fallen[k] *= 0.97; }
  private strew(b: Battalion, n: number, melee: boolean) {
    const hw = b.frontage / 2, add = 1 / (FALLEN_CELL * FALLEN_CELL);
    for (let k = 0; k < n; k++) {
      // evenly along the front rank in a melee, anywhere in the block otherwise
      const u = (++this.strewn * 0.618034) % 1, v = melee ? 0.05 : (this.strewn * 0.754878) % 1, l = (u * 2 - 1) * hw, d = v * b.depth;
      const i = Math.floor((b.ax - b.dz * l - b.dx * d + HALF) / FALLEN_CELL), j = Math.floor((b.az + b.dx * l - b.dz * d + HALF) / FALLEN_CELL);
      if (i >= 0 && j >= 0 && i < FALLEN_N && j < FALLEN_N) this.fallen[j * FALLEN_N + i] += add;
    }
  }
  /** 1 on clear ground, down to 0.5 across heaps of the dead. */
  climb(x: number, z: number) {
    const i = Math.floor((x + HALF) / FALLEN_CELL), j = Math.floor((z + HALF) / FALLEN_CELL);
    return i >= 0 && j >= 0 && i < FALLEN_N && j < FALLEN_N ? Math.max(0.5, 1 - this.fallen[j * FALLEN_N + i] * 0.6) : 1;
  }

  /** Where to head next with town walls about; the men narrow their front to file through an opening. */
  private through(b: Battalion) {
    const r = this.ring!, w = r.way(b.team, b.ax, b.az, b.tx, b.tz, b.pass);
    b.pass = w.pass;
    if (w.near) {
      const fit = Math.max(1, Math.floor((r.half(w.pass) * 2) / b.spacing));
      if (!b.wide && b.width > fit) { b.wide = b.width; b.width = fit; }
      this.turnToward(b, w.x - b.ax, w.z - b.az, 0.16);
    } else if (b.wide && !b.squeeze && (r.inside(b.ax - b.dx * b.depth, b.az - b.dz * b.depth) === r.inside(b.ax, b.az) || b.melee >= 0)) {
      b.width = b.wide; b.wide = 0;
      if (b.mode === 'move') { b.dx = b.odx; b.dz = b.odz; }
    }
    return { tx: w.x, tz: w.z };
  }

  /** Round the castle courtyard, or in and out by its gate. */
  private courtWay(b: Battalion, tx: number, tz: number) {
    const c = this.court!, H = c.h + 1.5, g = c.gate / 2 - 1;
    const loc = (x: number, z: number) => [(x - c.x) * c.fz - (z - c.z) * c.fx, (x - c.x) * c.fx + (z - c.z) * c.fz];
    const at = (u: number, v: number) => ({ tx: c.x + c.fz * u + c.fx * v, tz: c.z - c.fx * u + c.fz * v });
    const [au, av] = loc(b.ax, b.az), [tu, tv] = loc(tx, tz), inA = Math.abs(au) < H && Math.abs(av) < H, inT = Math.abs(tu) < c.h - 1 && Math.abs(tv) < c.h - 1;
    /** Does the way from a to p run through the walls? */
    const shut = (u0: number, v0: number, u1: number, v1: number) => {
      let lo = 0, hi = 1;
      for (const [p, q] of [[u0, u1], [v0, v1]]) {
        const d = q - p;
        if (Math.abs(d) < 1e-9) { if (Math.abs(p) >= H) return false; continue; }
        let a = (-H - p) / d, e = (H - p) / d;
        if (a > e) [a, e] = [e, a];
        lo = Math.max(lo, a); hi = Math.min(hi, e);
        if (lo >= hi) return false;
      }
      return true;
    };
    /** Outside: straight there, or by whichever corner is shorter. */
    const round = (pu: number, pv: number) => {
      if (!shut(au, av, pu, pv)) return at(pu, pv);
      let best = at(pu, pv), bd = Infinity;
      for (const su of [-1, 1]) for (const sv of [-1, 1]) {
        const cu = su * (H + 5), cv = sv * (H + 5), d = Math.hypot(cu - au, cv - av) + Math.hypot(pu - cu, pv - cv);
        if (d < bd && !shut(au, av, cu, cv)) { bd = d; best = at(cu, cv); }
      }
      return best;
    };
    const [ru, rv] = loc(b.ax - b.dx * b.depth, b.az - b.dz * b.depth), inR = Math.abs(ru) < H && Math.abs(rv) < H, crossing = inA !== inT;
    const near = (crossing && Math.abs(av - c.h) < 16 && Math.abs(au) < H + 6) || (inR !== inA && Math.abs(rv - c.h) < 20)
      || (b.squeeze && !(inA && inR && (inT || !crossing)) && Math.hypot(au, av - c.h) < b.depth + 8); // until the column is through
    if (near && !b.wide) { const fit = Math.max(1, Math.floor((c.gate - 1.5) / b.spacing)); if (b.width > fit) { b.wide = b.width; b.width = fit; b.squeeze = true; } }
    else if (!near && b.squeeze) { b.width = b.wide; b.wide = 0; b.squeeze = false; }
    if (!crossing) return inA ? { tx, tz } : round(tu, tv);
    const lane = Math.abs(au) < g;
    if (!inA) return lane && av > c.h - 3 && av < c.h + 12 ? at(Math.max(-g, Math.min(g, tu)) * 0.3, c.h - 9) : round(0, c.h + 10);
    return lane && av > c.h - 10 ? at(0, c.h + 11) : at(0, c.h - 9);
  }

  private move(b: Battalion, dt: number) {
    if (this.ring && (b.aloft || b.dock || b.post === b.post) && stepWall(this, b, dt)) return;
    let way: { tx: number; tz: number } = this.ring ? this.through(b) : b;
    if (this.court) way = this.courtWay(b, way.tx, way.tz);
    const dx = way.tx - b.ax, dz = way.tz - b.az;
    const d = Math.hypot(dx, dz);
    b.moving = d > 0.05;
    const running = b.run && b.moving && b.melee < 0;
    if (running) { b.wind -= dt / RUN.seconds; if (b.wind <= 0) { b.wind = 0; b.run = false; } } else if (b.wind < 1 && b.melee < 0) b.wind = Math.min(1, b.wind + dt / RUN.rest);
    if (!b.moving) return;
    const mods = this.teams[b.team].mods;
    let spd = UNIT_STATS[b.type].speed * mods.speed * mods.speedT[b.type] * 0.92 * this.goAt(b.ax, b.az) * this.climb(b.ax, b.az) * b.pace;
    if (b.gear === Gear.Tower) spd = Math.min(spd, 1.5 * b.pace); else if (b.gear === Gear.Ram) spd = Math.min(spd, 2.1 * b.pace);
    else if (running || b.broken) spd *= RUN.speed;
    if (b.melee >= 0) spd *= 0.25; // shoving
    const s = Math.min(d, spd * dt);
    b.ax += (dx / d) * s;
    b.az += (dz / d) * s;
    b.ax = Math.max(-HALF + 2, Math.min(HALF - 2, b.ax));
    b.az = Math.max(-HALF + 2, Math.min(HALF - 2, b.az));
    b.charge += s;
  }

  private resolveHits() {
    if (this.thrown.length) this.thrown = this.thrown.filter((h) => { if (h.t > this.time) return true; hitObstacle(this, h.o, h.dmg, h.fire); return false; });
    if (!this.pending.length) return;
    const keep: PendingHit[] = [];
    for (const h of this.pending) {
      if (h.t > this.time) { keep.push(h); continue; }
      if (h.bat >= 0) {
        const e = this.bats[h.bat];
        if (e && e.alive) {
          const cover = h.type === UT.Siege ? 1 : e.aloft ? 0.5 : e.gear === Gear.Ram || e.gear === Gear.Tower ? 0.3 : 1;
          if (h.type === UT.Siege && this.obstacles.length) crater(this, e.cx + (this.random() - 0.5) * 12, e.cz + (this.random() - 0.5) * 12, h.dmg * 0.4);
          const shield = cover * (h.type === UT.Archer ? this.teams[e.team].mods.arrowTaken[e.type] : 1);
          this.damageBattalion(e, h.dmg * shield, h.team, false, h.from);
        }
      } else if (h.bld >= 0) {
        this.damageBuilding(this.buildings[h.bld], h.dmg, h.team);
      }
    }
    this.pending = keep;
  }

  private updateDefenses(dt: number) {
    if (this.truce) return;
    for (const bl of this.buildings) {
      if (!bl.alive || !bl.done) continue;
      if (bl.type !== BT.Tower && bl.type !== BT.Keep) continue;
      bl.atkCd -= dt;
      if (bl.atkCd > 0) continue;
      const R = bl.type === BT.Keep ? 34 : 30;
      let best: Battalion | null = null, bd = R;
      for (const e of this.batList) {
        if (e.team === bl.team || !e.count) continue;
        const dx = e.cx - bl.x, dz = e.cz - bl.z, d = Math.hypot(dx, dz) || 1;
        const g = d - e.extent(dx / d, dz / d);
        if (g < bd) { bd = g; best = e; }
      }
      if (!best) { bl.atkCd = 0.5; continue; }
      bl.atkCd = bl.type === BT.Keep ? 0.9 : 1.3;
      const t = Math.max(0.2, Math.hypot(best.cx - bl.x, best.cz - bl.z) / 34);
      this.pending.push({ t: this.time + t, team: bl.team, bat: best.id, bld: -1, dmg: 2 * 13 * UNIT_STATS[UT.Archer].bonus[best.type], type: UT.Archer, splash: 0, from: -1 });
      this.events.push({ k: 'volley', from: -(bl.id + 2), to: best.id, n: 2, stone: false, t });
    }
  }

  // =====================================================================
  // Economy & self-building base
  // =====================================================================

  private economy(t: Team, dt: number) {
    let inc = 0;
    for (const b of this.buildings) {
      if (!b.alive || b.team !== t.id) continue;
      if (!b.done) continue; // builders put it up (updateBuilders)
      inc += BUILDING_STATS[b.type].income;
      if (b.prodType >= 0) {
        b.prodTimer -= dt;
        if (b.prodTimer <= 0) {
          const ty = b.prodType;
          b.prodType = -1;
          t.queued[ty] -= b.prodCount;
          const r = b.radius + 1.5;
          this.addSoldiers(t.id, ty, b.prodCount, b.x + b.fx * r, b.z + b.fz * r);
        }
      }
    }
    for (const v of this.villages) if (v.owner === t.id) inc += VILLAGE_INCOME;
    t.income = inc * t.mods.income * this.scale;
    t.gold += t.income * dt;
    for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
      const r = t.research[ty];
      if (!r) continue;
      r.left -= dt;
      if (r.left <= 0) { t.research[ty] = null; this.finishResearch(t, ty, r.idx); }
    }
    this.trainBuilders(t, dt);
    const capped = t.pop >= t.popCap * 0.97;
    if (t.arms < 10 && t.gold > t.armsCost + (capped ? 300 : 3500)) {
      t.gold -= t.armsCost;
      t.arms++;
      this.events.push({ k: 'arms', team: t.id, level: t.arms });
    }

    const shares = t.shares();
    let reserve = this.builderReserve(t) + (t.pendingFound >= 0 ? FOUND_COST : 0);
    for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) if (t.pendingResearch[ty] >= 0 && !t.research[ty]) reserve += this.upgradeCost(ty, t.pendingResearch[ty]);
    for (let guard = 0; guard < 8; guard++) {
      if (t.pop >= t.popCap) break;
      let total = 0;
      for (let k = 0; k < UNIT_TYPE_COUNT; k++) total += t.typeCount[k] + t.queued[k];
      let best = -1, bestDef = -Infinity, bestBld: Building | null = null;
      for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
        if (shares[ty] <= 0) continue;
        const def = shares[ty] * (total + 1) - (t.typeCount[ty] + t.queued[ty]);
        if (def <= bestDef) continue;
        const bld = this.idleProducer(t, ty);
        if (!bld) continue;
        best = ty; bestDef = def; bestBld = bld;
      }
      if (best < 0 || !bestBld) break;
      const batch = Math.max(1, Math.min(t.mods.batch * Math.round(this.scale * 1.5), t.popCap - t.pop));
      const cost = UNIT_STATS[best].cost * t.mods.cost * batch;
      if (t.gold - cost < reserve) break;
      t.gold -= cost;
      t.queued[best] += batch;
      bestBld.prodType = best;
      bestBld.prodCount = batch;
      bestBld.prodTimer = UNIT_STATS[best].trainTime;
    }
  }

  private idleProducer(t: Team, ty: number): Building | null {
    const bt = PRODUCER[ty];
    for (const b of this.buildings) if (b.alive && b.team === t.id && b.type === bt && b.done && b.prodType < 0) return b;
    return null;
  }

  private builderReserve(t: Team) {
    const next = this.nextBuild(t);
    if (next < 0) return 0;
    return BUILDING_STATS[next].cost * t.mods.cost * (1 + t.eco * 0.5);
  }

  countBuildings(t: Team, type: number) {
    let n = 0;
    for (const b of this.buildings) if (b.alive && b.team === t.id && b.type === type) n++;
    for (const pl of this.plans.values()) if (pl.team === t.id && pl.type === type) n++;
    return n;
  }

  /** What the self-organizing base wants to build next (or -1). */
  nextBuild(t: Team): number {
    const shares = t.shares();
    const army = 1 - t.eco;
    const minutes = this.time / 60;
    // surplus gold means production is the bottleneck: ask for more producers
    const surplus = t.pop < t.popCap * 0.9 ? Math.max(0, Math.floor((t.gold - 900 * this.scale) / (700 * this.scale))) : 0;
    const extra = t.liveBases.length - 1; // each expansion adds room for more farms and producers
    const want: number[] = new Array(8).fill(0);
    want[BT.Farm] = Math.min(20 + extra * 8, Math.round(1 + t.eco * 9 + minutes * (0.4 + t.eco * 0.8)));
    for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
      if (shares[ty] <= 0) continue;
      const scale = 1 + army * 4 + minutes * (0.25 + army * 0.35) + surplus * 1.5;
      // enough producers to actually spend this team's income on this unit type
      const st = UNIT_STATS[ty];
      const perBuilding = (t.mods.batch * Math.round(this.scale * 1.5)) / st.trainTime; // soldiers per second
      const byIncome = Math.ceil((t.income * shares[ty] * 1.2) / (st.cost * t.mods.cost) / perBuilding);
      want[PRODUCER[ty]] = Math.min(10 + extra * 3, Math.max(1, byIncome, Math.round(shares[ty] * scale * (ty === UT.Siege ? 1.6 : 1))));
    }
    want[BT.Tower] = Math.min(11 + extra * 6, Math.floor(minutes / 2.5 + t.mods.towers) + extra * 3);
    let best = -1, bestScore = Infinity;
    for (let bt = 1; bt < 8; bt++) {
      if (want[bt] <= 0) continue;
      const have = this.countBuildings(t, bt);
      if (have >= want[bt]) continue;
      let score = have / want[bt];
      if (bt >= BT.PikeHall && bt <= BT.Workshop && have === 0) score -= 1;
      if (bt === BT.Farm && have < 1) score -= 2;
      else if (bt === BT.Farm && have < 3) score -= 0.6;
      if (score < bestScore) { bestScore = score; best = bt; }
    }
    return best;
  }

  private baseBuilder(t: Team) {
    if (!this.buildings[t.keep]?.alive) return;
    // only open as many construction sites as there are builders to work them
    let sites = 0, crew = 0;
    for (const b of this.buildings) if (b.alive && b.team === t.id && !b.done) sites++;
    for (const pl of this.plans.values()) if (pl.team === t.id) sites++;
    for (const w of this.builders) if (w.alive && w.team === t.id && w.state !== 'flee') crew++;
    if (sites >= crew) return; // no builders, no new buildings
    const bt = this.nextBuild(t);
    if (bt < 0) return;
    const cost = BUILDING_STATS[bt].cost * t.mods.cost;
    if (t.gold < cost) return;
    const kind = bt === BT.Tower ? 'tower' : bt === BT.Farm ? 'back' : 'front';
    // nearest free slot (by ring distance) over all living bases; growth is shared between bases
    const pick = (ok: (s: LayoutSlot) => boolean) => {
      let best = -1, bd = Infinity;
      t.layout.forEach((s, i) => { if (s.used === -1 && s.d < bd && t.bases[s.base].alive && t.bases[s.base].keep >= 0 && ok(s)) { bd = s.d; best = i; } });
      return best;
    };
    let slot = pick((s) => s.kind === kind);
    if (slot < 0 && kind !== 'tower') slot = pick((s) => s.kind !== 'tower');
    if (slot < 0) return;
    t.gold -= cost;
    // only a plan: the building appears when a builder gets there and starts work
    this.addPlan(t, bt, slot, t.bases[t.layout[slot].base], cost);
  }

  // =====================================================================
  // Builders
  // =====================================================================

  builderCount(teamId: number) {
    let n = 0;
    for (const b of this.builders) if (b.alive && b.team === teamId) n++;
    return n;
  }

  /** How many builders a base's keep keeps around (more in big games). */
  builderTarget(base: Base) {
    const extra = Math.round((this.scale - 1) * (base.main ? 2.5 : 1.2));
    return (base.main ? BUILDER.perMain : BUILDER.perExpansion) + extra;
  }

  private spawnBuilder(t: Team, base: Base, x?: number, z?: number) {
    const k = this.buildings[base.keep];
    const bx = x ?? (k ? k.x + base.fdx * (k.radius + 2) : base.x);
    const bz = z ?? (k ? k.z + base.fdz * (k.radius + 2) : base.z);
    const b = new Builder(this.nextBuilderId++, t.id, base.id, bx + (this.random() - 0.5) * 4, bz + (this.random() - 0.5) * 4);
    this.builders.push(b);
    return b;
  }

  /** Each finished keep trains builders (for gold) up to its target. */
  private trainBuilders(t: Team, dt: number) {
    for (const base of t.bases) {
      if (!base.alive || !this.buildings[base.keep]?.done) continue;
      if (base.builderTimer >= 0) {
        base.builderTimer -= dt;
        if (base.builderTimer < 0) this.spawnBuilder(t, base);
        continue;
      }
      let have = 0;
      for (const b of this.builders) if (b.alive && b.team === t.id && b.home === base.id) have++;
      if (have < this.builderTarget(base) && t.gold >= BUILDER.cost) {
        t.gold -= BUILDER.cost;
        base.builderTimer = BUILDER.trainTime;
      }
    }
  }

  private updateBuilders(dt: number) {
    if (!this.builders.length) return;
    const checkThreat = this.tick % 4 === 0;
    const working = new Map<number, number>(); // building id -> builders assigned
    const planCrew = new Map<number, number>(); // plan id -> builders on their way
    for (const w of this.builders) {
      if (!w.alive) continue;
      if (w.plan >= 0 && !this.plans.has(w.plan)) w.plan = -1;
      if (w.task >= 0) working.set(w.task, (working.get(w.task) ?? 0) + 1);
      if (w.plan >= 0) planCrew.set(w.plan, (planCrew.get(w.plan) ?? 0) + 1);
    }
    const unassign = (w: Builder) => {
      if (w.task >= 0) working.set(w.task, (working.get(w.task) ?? 1) - 1);
      if (w.plan >= 0) planCrew.set(w.plan, (planCrew.get(w.plan) ?? 1) - 1);
      w.task = -1; w.plan = -1;
    };
    let dead = false;
    for (const w of this.builders) {
      if (!w.alive) continue;
      w.px = w.x; w.pz = w.z;
      const team = this.teams[w.team];
      if (!team.bases[w.home]?.alive) {
        const nb = this.nearestBase(w.team, w.x, w.z);
        if (!nb) { w.alive = false; dead = true; continue; }
        w.home = nb.id;
      }
      // danger: enemy soldiers on top of us kill us; close ones make us run home
      if (checkThreat) {
        let nearest = Infinity, ne: Battalion | null = null;
        for (const e of this.batList) {
          if (e.team === w.team || !e.count) continue;
          const dx = w.x - e.cx, dz = w.z - e.cz;
          if (Math.abs(dx) > 60 + e.radius || Math.abs(dz) > 60 + e.radius) continue;
          const along = Math.abs(dx * e.dx + dz * e.dz) - e.depth / 2;
          const across = Math.abs(-dx * e.dz + dz * e.dx) - e.frontage / 2;
          const g = Math.max(along, across, 0);
          if (g < nearest) { nearest = g; ne = e; }
          if (g < 1.5) {
            w.alive = false; dead = true;
            unassign(w);
            const k = this.teams[e.team];
            k.gold += BUILDER.bounty; k.goldFromKills += BUILDER.bounty;
            break;
          }
        }
        if (!w.alive) continue;
        if (nearest < 22 && ne) {
          // run directly away from the closest enemy formation
          w.state = 'flee'; unassign(w);
          const ax = w.x - ne.cx, az = w.z - ne.cz, al = Math.hypot(ax, az) || 1;
          w.fleeX = Math.max(-HALF + 4, Math.min(HALF - 4, w.x + (ax / al) * 35));
          w.fleeZ = Math.max(-HALF + 4, Math.min(HALF - 4, w.z + (az / al) * 35));
        }
        else if (w.state === 'flee' && nearest > 40) w.state = 'idle';
      }
      const home = team.bases[w.home];
      const keep = home.keep >= 0 ? this.buildings[home.keep] : undefined;
      // pick a job: unfinished buildings first (fewest builders, then nearest), then repairs
      const cur = w.task >= 0 ? this.buildings[w.task] : undefined;
      const hasJob = (cur && cur.alive && !this.jobDone(cur)) || (w.plan >= 0 && this.plans.has(w.plan));
      if (w.state !== 'flee' && !hasJob) {
        unassign(w);
        let best = -1, bestPlan = -1, bs = Infinity;
        for (const pl of this.plans.values()) {
          if (pl.team !== w.team) continue;
          const n = planCrew.get(pl.id) ?? 0;
          if (n >= BUILDER.perSite) continue;
          const d = Math.hypot(pl.x - w.x, pl.z - w.z);
          const keepPlan = pl.type === BT.Keep;
          if (d > (keepPlan ? 900 : 260)) continue;
          const score = d + n * 60 + (pl.base === w.home ? 0 : 80) - (keepPlan && !n ? 150 : 0);
          if (score < bs) { bs = score; bestPlan = pl.id; }
        }
        for (const bl of this.buildings) {
          if (!bl.alive || bl.team !== w.team || this.jobDone(bl)) continue;
          const n = working.get(bl.id) ?? 0;
          if (n >= BUILDER.perSite) continue;
          const d = Math.hypot(bl.x - w.x, bl.z - w.z);
          const keepSite = bl.type === BT.Keep && !bl.done;
          if (d > (keepSite ? 900 : 260)) continue;
          // construction before repairs, own base first, but a keep with nobody on it is urgent
          const score = d + n * 60 + (bl.done ? 120 : 0) + (bl.base === w.home ? 0 : 80) - (keepSite && !n ? 150 : 0);
          if (score < bs) { bs = score; best = bl.id; bestPlan = -1; }
        }
        if (bestPlan >= 0) { w.plan = bestPlan; planCrew.set(bestPlan, (planCrew.get(bestPlan) ?? 0) + 1); }
        else if (best >= 0) { w.task = best; working.set(best, (working.get(best) ?? 0) + 1); }
      }
      // where to stand
      let tx: number, tz: number;
      const plan = w.plan >= 0 ? this.plans.get(w.plan) : undefined;
      let job = w.task >= 0 ? this.buildings[w.task] : undefined;
      const a = w.id * 2.4;
      if (w.state === 'flee') { tx = w.fleeX; tz = w.fleeZ; }
      else if (plan) {
        const r = BUILDING_STATS[plan.type].radius + 1.2;
        tx = plan.x + Math.sin(a) * r; tz = plan.z + Math.cos(a) * r;
        if (Math.hypot(tx - w.x, tz - w.z) <= 0.6) {
          // arrived: break ground; everyone walking to this plan now works on the new building
          job = this.breakGround(plan);
          working.set(job.id, 0);
          for (const o of this.builders) if (o.alive && o.plan === plan.id) { o.plan = -1; o.task = job.id; working.set(job.id, (working.get(job.id) ?? 0) + 1); }
          planCrew.delete(plan.id);
        }
      }
      else if (!job) {
        const r = (keep ? keep.radius : 4) + 3;
        tx = home.x + Math.sin(a) * r; tz = home.z + Math.cos(a) * r;
      } else {
        const r = job.radius + 1.2;
        tx = job.x + Math.sin(a) * r; tz = job.z + Math.cos(a) * r;
      }
      const dx = tx - w.x, dz = tz - w.z, d = Math.hypot(dx, dz);
      if (d > 0.6) {
        const spd = BUILDER.speed * (w.state === 'flee' ? 1.25 : 1) * (1 - this.terrain.forestAt(w.x, w.z) * 0.4);
        const s = Math.min(d, spd * dt);
        w.x += (dx / d) * s; w.z += (dz / d) * s;
        w.dx = dx / d; w.dz = dz / d;
        if (w.state !== 'flee') w.state = job ? 'walk' : 'idle';
      } else if (job && w.state !== 'flee') {
        w.state = 'build';
        const ex = job.x - w.x, ez = job.z - w.z, el = Math.hypot(ex, ez) || 1;
        w.dx = ex / el; w.dz = ez / el;
        const bt = BUILDING_STATS[job.type].buildTime;
        if (!job.done) {
          // each extra builder on a site helps a little less
          const n = working.get(job.id) ?? 1;
          const eff = 1 / (1 + 0.2 * (n - 1));
          job.progress = Math.min(1, job.progress + (dt / bt) * eff);
          job.hp = Math.min(job.maxHp, job.hp + ((job.maxHp * 0.75 * dt) / bt) * eff);
        } else {
          job.hp = Math.min(job.maxHp, job.hp + (job.maxHp * dt) / (bt * 2));
        }
      } else if (w.state !== 'flee') w.state = 'idle';
    }
    if (dead) this.builders = this.builders.filter((b) => b.alive);
  }

  /** True when a building needs no more work (finished and close to full health). */
  private jobDone(b: Building) { return b.done && b.hp >= b.maxHp * 0.97; }

  private updateVillages(dt: number) {
    for (const v of this.villages) {
      let c0 = 0, c1 = 0;
      for (const b of this.batList) {
        if (!b.count) continue;
        if (Math.hypot(b.cx - v.x, b.cz - v.z) < 16 + b.radius * 0.5) { if (b.team === 0) c0 += b.count; else c1 += b.count; }
      }
      v.contested = c0 > 0 && c1 > 0;
      if (v.contested || (c0 === 0 && c1 === 0)) continue;
      const dir = c0 > 0 ? 1 : -1;
      const rate = (dt / 8) * Math.min(2, 0.6 + Math.max(c0, c1) / 30);
      const before = v.capture;
      v.capture = Math.max(-1, Math.min(1, v.capture + dir * rate));
      if (Math.sign(before) !== Math.sign(v.capture) && v.owner >= 0) v.owner = -1;
      if (v.capture >= 1) v.owner = 0;
      if (v.capture <= -1) v.owner = 1;
    }
  }

  // ---------------------------------------------------------------------
  // Queries for controllers / UI
  // ---------------------------------------------------------------------

  teamBattalions(team: number) {
    return this.batList.filter((b) => b.team === team && b.count > 0);
  }

  strength(bs: Battalion[]) {
    let s = 0;
    for (const b of bs) s += b.count * UNIT_STATS[b.type].cost;
    return s;
  }
}

export interface LinePlacement { b: Battalion; x: number; z: number; fx: number; fz: number; width: number; /** how far behind the line its rear rank ends */ back: number; }

/** Where each battalion would stand if spread along the line (x0,z0)->(x1,z1). Facing is the line's right-hand normal. */
export function planLine(group: Battalion[], x0: number, z0: number, x1: number, z1: number): LinePlacement[] {
  const lx = x1 - x0, lz = z1 - z0;
  const L = Math.hypot(lx, lz);
  if (L < 1 || !group.length) return [];
  const ux = lx / L, uz = lz / L;
  const fx = uz, fz = -ux;
  const sorted = group.slice().sort((a, b) => ((a.cx - x0) * ux + (a.cz - z0) * uz) - ((b.cx - x0) * ux + (b.cz - z0) * uz));
  // a battalion shouldn't be squeezed below ~60% of a squarish frontage: if the line is too short, wrap into rows
  const minFront = (b: Battalion) => Math.max(4, Math.round(Math.sqrt(Math.max(4, b.count) * 4) * 0.6)) * b.spacing;
  const gap = Math.min(4, L * 0.03);
  let need = 0;
  for (const b of sorted) need += minFront(b) + gap;
  const rows = Math.max(1, Math.ceil(need / L));
  // split into rows of similar total frontage, keeping left-to-right order
  const rowsOf: Battalion[][] = Array.from({ length: rows }, () => []);
  let acc = 0;
  for (const b of sorted) {
    const r = Math.min(rows - 1, Math.floor((acc / need) * rows));
    rowsOf[r].push(b);
    acc += minFront(b) + gap;
  }
  const out: LinePlacement[] = [];
  let back = 0; // how far behind the line the current row starts
  for (const row of rowsOf) {
    if (!row.length) continue;
    let total = 0;
    for (const b of row) total += Math.max(4, b.count) * b.spacing;
    const usable = Math.max(1, L - gap * (row.length - 1));
    let pos = 0, rowDepth = 0;
    for (const b of row) {
      const share = (Math.max(4, b.count) * b.spacing) / total * usable;
      const width = Math.max(Math.min(4, b.count), Math.min(b.count, Math.round(share / b.spacing)));
      const mid = pos + share / 2;
      const depth = Math.ceil(b.count / Math.max(1, width)) * b.spacing;
      rowDepth = Math.max(rowDepth, depth);
      out.push({ b, x: x0 + ux * mid - fx * back, z: z0 + uz * mid - fz * back, fx, fz, width, back: back + depth });
      pos += share + gap;
    }
    back += rowDepth + 4;
  }
  return out;
}
