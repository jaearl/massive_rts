import { BT, HALF, UNIT_TYPE_COUNT, UPGRADES, UT } from './config';
import { centroid, formArmy } from './tactics';
import type { Battalion, Sim as World } from './sim';

export const ROLE_HOME = -1, ROLE_WAVE = 101, ROLE_RAID = 102, ROLE_EXPAND = 103;

/** Tunable knobs of the army AI (the lab varies these: `npm run lab -- siege --b siegeEdge=1.3`). */
export const DEFAULT_AI = {
  /** Home army needed before a wave goes out: min(cap*S, base + perSec*time*scale) / aggression. */
  waveBase: 2600, wavePerSec: 4, waveCap: 7000,
  /** Go out only when home strength > this x the enemy's whole army (or at the pop cap). */
  launchRatio: 0.75,
  /** Retreat when the wave falls below this share of its starting strength... */
  retreatFrac: 0.3,
  /** ...or the enemy near it is this many times stronger (or retreatFight x while barely fighting). */
  retreatLocal: 2, retreatFight: 1.5,
  /** Seconds before the next wave after a retreat. */
  retreatCooldown: 35,
  /** Recall the wave when home guard + towers < this x the threat at a base. */
  recall: 1.2,
  /** Skip targets defended by more than this x our wave. */
  targetDef: 1.1,
  /** Stop short (by stageShort m) before targets further than stageDist; then assault. */
  stageDist: 160, stageShort: 90,
  /** Don't re-order the same objective within this many seconds (army targets: pushArmy). */
  pushThrottle: 15, pushArmy: 10,
  /** Encirclement on/off, and when it's allowed. */
  siege: 1, siegeMinBats: 6, siegeRange: 170, siegeEdge: 1.6,
  /** With more than this edge, don't bother splitting up: just roll over them. */
  siegeMaxEdge: 2.2,
  /** Battalions needed for 4 arms instead of 3. */
  siegeArms4: 16,
  /** Final ring distance outside the base's sprawl, and how much wider the walk round is. */
  siegeRing: 50, siegeOuter: 50,
  /** Main arm's share of the army. */
  siegeMain: 0.4,
  /** Longest wait for late arms (s), and the infantry pace used to estimate the walk. */
  siegeMaxWait: 240, siegePace: 3.1,
  /** Re-order a staging arm after this long; re-send stalled assault arms every siegeResend s. */
  siegeReorder: 25, siegeResend: 12,
  /** 1 = arms wait at their final spot without engaging until the joint assault. */
  siegeHold: 0,
  /** Side arms swing this far round (radians; the 4th arm, if any, goes to the rear). */
  siegeSpread: 2.0,
  /** Everyone closes in as soon as any arm is caught in a real fight (share of its strength fighting). 0 = off. */
  siegeContact: 0.25,
  /** Enemies within this range of a main base (expansion: threatRx) count as a threat to it. */
  threatR: 180, threatRx: 130,
  /** Cavalry flanking on/off, and where it rides to (behind / beside the target). */
  flank: 1, flankBehind: 25, flankSide: 45, flankEvery: 8,
  /** Raiding and expanding on/off. */
  raids: 1, expand: 1,
  // --- skill handicaps (lower levels switch these off or slow them down)
  /** Seconds between army decisions (reaction time). */
  think: 2,
  /** Counter the enemy's mix and balance economy vs army (0 = fixed mix, eco by the clock). */
  adapt: 1,
  /** Research upgrades. */
  research: 1,
  /** Only research once the army is at least this share of the pop cap. */
  researchPop: 0,
  /** 1 = save up for an upgrade (holds back production); 0 = only buy what's affordable right now. */
  researchSave: 0,
  /** Pull back from lost fights (0 = fights to the death). */
  retreat: 1,
  /** Bring the field army home when a base is in danger. */
  defend: 1,
  /** Attack eagerness: divides the wave threshold. */
  aggr: 1,
  /** Income multiplier: a cheat, only the top level uses it. */
  income: 1,
};
export type AIParams = typeof DEFAULT_AI;

/** Skill levels for the game's difficulty picker (and `--a @hard` in the lab). */
export const AI_LEVELS: Record<string, { name: string; about: string; p: Partial<AIParams> }> = {
  easy: {
    name: 'Easy', about: 'slower to react, no raids or tricks, holds back its army to save up for upgrades, fights to the death',
    p: { think: 6, raids: 0, flank: 0, siege: 0, retreat: 0, researchSave: 1 },
  },
  normal: {
    name: 'Normal', about: 'reacts and retreats, counters your mix, no raids or flanking',
    p: { think: 4, raids: 0, flank: 0 },
  },
  hard: { name: 'Hard', about: 'everything it knows: raids, flanking, encirclement, counter-mix', p: {} },
  brutal: { name: 'Brutal', about: 'Hard plus 30% more income', p: { income: 1.3 } },
};

/** Params for a level name, optionally with overrides. */
export function levelParams(level: string, extra: Partial<AIParams> = {}): Partial<AIParams> {
  const L = AI_LEVELS[level];
  if (!L) throw new Error(`unknown AI level '${level}' (have: ${Object.keys(AI_LEVELS).join(', ')})`);
  return { ...L.p, ...extra };
}

/** One logged decision (the lab prints these with --trace and the viewer lists them). */
export interface AITrace { t: number; team: number; kind: string; msg: string; }
/** Something the AI intends, for debug drawing (world coordinates). */
export type AIShape =
  | { k: 'line'; x0: number; z0: number; x1: number; z1: number; c: string; dash?: boolean }
  | { k: 'circle'; x: number; z: number; r: number; c: string; dash?: boolean }
  | { k: 'text'; x: number; z: number; s: string; c: string };

interface Spot { x: number; z: number; }
interface Target extends Spot { army?: boolean; /** enemy base index, when the target is a keep */ base?: number; }

/** One arm of an encirclement: walks round the base along waypoints, then closes in. */
interface SiegeGroup { ids: Set<number>; path: Spot[]; step: number; ready: boolean; ordered: number; }
interface Siege { x: number; z: number; base: number; keep: number; groups: SiegeGroup[]; phase: 'stage' | 'assault'; /** assault by this time even if arms are late */ t0: number; lastAssault: number; /** reinforcements walking up to the main arm */ joining: Set<number>; meet: Spot; }

/**
 * Computer opponent. Uses the same sliders and orders a player has, and reads the battlefield like one:
 * - weighs local strength before committing (no marching into a bigger army) and falls back to regroup;
 * - attacks the weakest valuable target (expansions, construction, villages) rather than the nearest;
 * - recalls the army when a base is in real danger;
 * - swings cavalry into the enemy's flank and rear once the lines meet;
 * - harasses enemy builders and unfinished buildings with fast raiders, who run from bad fights;
 * - expands to safe sites and researches upgrades that counter what the enemy fields.
 */
export class AIController {
  private mixTimer = 0;
  private armyTimer = 0;
  private waveStart = 0;
  private researchTimer = 8;
  /** No new wave before this time (after a retreat, let reinforcements arrive). */
  private waveCooldown = 0;
  /** Where the current wave is heading. */
  private waveTarget: Target | null = null;
  /** When each cavalry battalion last got a flanking order. */
  private flankOrdered = new Map<number, number>();
  /** The wave has already halted short of its current objective (the next push is the assault). */
  private staged = false;
  private lastPush = -99;
  /** Wave orders issued (for testing). */
  pushes = 0;
  /** Encirclement of an enemy base in progress. */
  siege: Siege | null = null;
  /** Sieges started (for testing). */
  sieges = 0;

  readonly p: AIParams;
  /** Recent decisions, newest last (debugging). */
  trace: AITrace[] = [];
  /** Called for every logged decision (the lab hooks this). */
  onTrace: ((e: AITrace) => void) | null = null;
  private lastSiegeNo = '';

  constructor(private world: World, private teamId: number, private aggression = 1, params: Partial<AIParams> = {}) {
    this.p = { ...DEFAULT_AI, ...params };
    this.aggression *= this.p.aggr;
    const t = world.teams[teamId];
    t.mods.income *= this.p.income;
    t.mix = [1, 1, 1, 0.4, 0.1];
    t.eco = 0.7;
  }

  private get foeId() { return 1 - this.teamId; }

  private log(kind: string, msg: string) {
    const e: AITrace = { t: Math.round(this.world.time * 10) / 10, team: this.teamId, kind, msg };
    this.trace.push(e);
    if (this.trace.length > 300) this.trace.splice(0, 100);
    this.onTrace?.(e);
  }

  /** Current wave objective (debugging / lab). */
  get target(): Readonly<Target> | null { return this.waveTarget; }

  /** Lab hook: make these battalions the attacking wave right now and send them at the best target. */
  commitWave(bats: Battalion[]) {
    for (const b of bats) b.tag = ROLE_WAVE;
    this.waveStart = this.world.strength(bats);
    this.waveTarget = null; this.siege = null;
    this.log('wave', `committed ${bats.length} battalions (${Math.round(this.waveStart)})`);
    this.pushWave(bats, true);
  }

  update(dt: number) {
    this.mixTimer -= dt;
    this.armyTimer -= dt;
    if (this.mixTimer <= 0) { this.mixTimer = 20; this.adapt(); }
    if (this.armyTimer <= 0) { this.armyTimer = this.p.think; this.manageArmy(); }
    this.researchTimer -= dt;
    if (this.researchTimer <= 0) { this.researchTimer = 40; if (this.p.research) this.upgrade(); }
  }

  // ---------------------------------------------------------------------
  // Reading the battlefield
  // ---------------------------------------------------------------------

  /** A team's army value within r of a point. */
  private strengthNear(team: number, x: number, z: number, r: number) {
    const list: Battalion[] = [];
    for (const b of this.world.batList) {
      if (b.team !== team || !b.count) continue;
      if (Math.abs(b.cx - x) > r || Math.abs(b.cz - z) > r) continue;
      if (Math.hypot(b.cx - x, b.cz - z) < r) list.push(b);
    }
    return this.world.strength(list);
  }

  /** Finished towers near a point, valued like a small battalion each. */
  private towerValue(team: number, x: number, z: number, r: number) {
    let n = 0;
    for (const b of this.world.buildings) {
      if (b.alive && b.team === team && b.type === BT.Tower && b.done && Math.hypot(b.x - x, b.z - z) < r) n++;
    }
    return n * 300 * this.world.scale;
  }

  private enemyShares() {
    const e = this.world.teams[this.foeId];
    let total = 0;
    for (let k = 0; k < UNIT_TYPE_COUNT; k++) total += e.typeCount[k];
    return e.typeCount.map((c) => (total ? c / total : 0.2));
  }

  // ---------------------------------------------------------------------
  // Economy decisions
  // ---------------------------------------------------------------------

  /** Research upgrades for the units it fields most, favouring ones that counter the enemy's army. */
  private upgrade() {
    const w = this.world, t = w.teams[this.teamId];
    if (t.pendingResearch.some((i) => i >= 0) || w.time < 210) return;
    if (t.pop < t.popCap * this.p.researchPop) return;
    let total = 0;
    for (let k = 0; k < UNIT_TYPE_COUNT; k++) total += t.typeCount[k];
    if (!total) return;
    const es = this.enemyShares();
    let best: { ty: number; i: number; v: number } | null = null;
    for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
      if (!t.typeCount[ty] || t.research[ty]) continue;
      if (w.researchBlocker(this.teamId, ty, 0)?.startsWith('needs a')) continue;
      for (let i = 0; i < UPGRADES[ty].length; i++) {
        if (t.upgrades[ty][i]) continue;
        const fx = UPGRADES[ty][i].fx;
        let gain = 0.2; // flat +20% stat upgrades
        if (fx.arrowTaken) gain = (1 - fx.arrowTaken) * (es[UT.Archer] + es[UT.Siege] * 0.5) * 1.6;
        if (fx.chargeTaken) gain = (1 - fx.chargeTaken) * es[UT.Cav] * 1.6;
        if (fx.charge) gain = (fx.charge - 1) * 0.5;
        if (fx.range) gain = (fx.range - 1) * 1.2;
        const v = (t.typeCount[ty] / total) * gain / w.upgradeCost(ty, i);
        if (!best || v > best.v) best = { ty, i, v };
      }
    }
    if (!best) return;
    if (!this.p.researchSave && w.researchBlocker(this.teamId, best.ty, best.i)) return; // can't afford it now: keep building the army
    w.requestResearch(this.teamId, best.ty, best.i);
    this.log('research', `${UPGRADES[best.ty][best.i].name}`);
  }

  /** Re-weight the composition sliders to counter what the enemy fields, and balance economy vs army. */
  private adapt() {
    const w = this.world, t = w.teams[this.teamId], e = w.teams[this.foeId];
    const min = w.time / 60;
    if (!this.p.adapt) { t.eco = min < 3 ? 0.7 : min < 8 ? 0.5 : 0.4; return; }
    const s = this.enemyShares();
    t.mix = [
      0.5 + s[UT.Cav] * 3,
      0.6 + s[UT.Pike] * 2.5,
      0.5 + s[UT.Sword] * 2,
      0.3 + s[UT.Archer] * 1.5 + s[UT.Siege] * 2 + s[UT.Pike], // cavalry rides down archers and outflanks pike blocks
      0.06 + Math.min(0.12, w.countBuildings(e, BT.Tower) * 0.01), // a few catapults for towers, not a siege park
    ];
    // behind on army: lean on production; well ahead: grow the economy
    const ours = w.strength(w.teamBattalions(this.teamId)), theirs = w.strength(w.teamBattalions(this.foeId));
    let eco = min < 3 ? 0.7 : min < 8 ? 0.5 : 0.35;
    if (min >= 3 && theirs > ours * 1.3) eco -= 0.15;
    else if (min >= 3 && ours > theirs * 1.5) eco += 0.1;
    t.eco = Math.max(0.2, Math.min(0.75, eco));
  }

  // ---------------------------------------------------------------------
  // Army
  // ---------------------------------------------------------------------

  private manageArmy() {
    const w = this.world, me = w.teams[this.teamId];
    const mine = w.teamBattalions(this.teamId).filter((b) => !b.forming);
    const S = w.popCap / 2500;
    const width = Math.min(450, 140 * Math.sqrt(S));

    let home = mine.filter((b) => b.tag === ROLE_HOME);
    let wave = mine.filter((b) => b.tag === ROLE_WAVE);
    const raiders = mine.filter((b) => b.tag === ROLE_RAID);

    // 1. defend the base in the most danger
    let threat: { x: number; z: number; str: number; bx: number; bz: number } | null = null;
    for (const base of me.liveBases) {
      const R = base.main ? this.p.threatR : this.p.threatRx;
      const near = w.teamBattalions(this.foeId).filter((e) => Math.hypot(e.cx - base.x, e.cz - base.z) < R);
      const str = w.strength(near);
      if (str > 0 && (!threat || str > threat.str)) {
        const c = centroid(near); // aim at the enemy's mass, not the base itself
        threat = { x: c.x, z: c.z, str, bx: base.x, bz: base.z };
      }
    }
    if (threat) {
      const guard = w.strength(home) + this.towerValue(this.teamId, threat.bx, threat.bz, 100);
      if (this.p.defend && guard < threat.str * this.p.recall && wave.length) {
        this.log('recall', `base under threat ${Math.round(threat.str)} vs guard ${Math.round(guard)}: wave comes home`);
        // the home guard can't hold: bring the field army back
        for (const b of wave) b.tag = ROLE_HOME;
        home = home.concat(wave); wave = [];
        this.waveTarget = null; this.siege = null;
      }
      for (const r of raiders) if (Math.hypot(r.cx - threat.x, r.cz - threat.z) < 160) { r.tag = ROLE_HOME; home.push(r); }
      const free = home.filter((b) => b.engageBat < 0 && b.melee < 0);
      if (free.length) {
        const fc = centroid(free);
        if (free.length > 3 && Math.hypot(fc.x - threat.x, fc.z - threat.z) > 80) {
          // coming from afar: arrive as a battle line instead of a trickle
          formArmy(w, free, threat.x, threat.z, threat.x - fc.x, threat.z - fc.z, width, true);
        } else {
          for (const b of free) if (b.mode !== 'attack') w.orderMove(b, threat.x, threat.z, threat.x - b.cx, threat.z - b.cz, undefined, true);
        }
      }
    } else {
      // 2. raids: harass builders, construction and villages
      if (this.p.raids) this.manageRaids(home, raiders);
      // 3. expand
      if (this.p.expand) this.expand(mine.filter((b) => b.tag === ROLE_HOME || b.tag === ROLE_EXPAND));
      home = mine.filter((b) => b.tag === ROLE_HOME);
    }

    // 4. waves
    const enemyField = w.strength(w.teamBattalions(this.foeId));
    const homeStr = w.strength(home);
    const threshold = Math.min(this.p.waveCap * S, this.p.waveBase + w.time * this.p.wavePerSec * w.scale) / this.aggression;
    const capped = me.pop >= me.popCap * 0.92; // maxed out: sitting at home wins nothing
    if (!wave.length) {
      if (threat || w.time < 150 / this.aggression || w.time < this.waveCooldown) return;
      // go out only when it's big enough to matter AND not walking into a much bigger army
      if (homeStr > threshold && (homeStr > enemyField * this.p.launchRatio || capped)) {
        for (const b of home) b.tag = ROLE_WAVE;
        this.waveStart = homeStr;
        this.log('wave', `launch ${home.length} battalions (${Math.round(homeStr)} vs enemy field ${Math.round(enemyField)})`);
        this.waveTarget = null; this.siege = null;
        this.pushWave(home, true);
      }
      return;
    }
    const ws = w.strength(wave);
    const c = centroid(wave);
    // local odds: what's in front of us vs what we brought
    const localFoe = this.strengthNear(this.foeId, c.x, c.z, 110) + this.towerValue(this.foeId, c.x, c.z, 80);
    const fighting = w.strength(wave.filter((b) => b.engageBat >= 0 || b.engageBld >= 0 || b.melee >= 0));
    if (this.p.retreat && (ws < this.waveStart * this.p.retreatFrac || localFoe > ws * this.p.retreatLocal || (localFoe > ws * this.p.retreatFight && fighting < ws * 0.5))) {
      this.log('retreat', `wave ${Math.round(ws)} (started ${Math.round(this.waveStart)}), enemy near ${Math.round(localFoe)}, fighting ${Math.round(fighting)}`);
      // beaten, or about to walk into a much bigger army: fall back and regroup with the reinforcements
      for (const b of wave) { b.tag = ROLE_HOME; w.sendToStaging(b); }
      this.waveTarget = null; this.siege = null;
      this.waveCooldown = w.time + this.p.retreatCooldown;
      return;
    }
    // reinforce a wave in progress instead of letting troops pile up at home
    if (!threat && homeStr > Math.max(1500 * w.scale, threshold * 0.35)) {
      for (const b of home) b.tag = ROLE_WAVE;
      // join up a little behind the wave so they arrive in formation
      const back = Math.hypot(c.x - me.baseX, c.z - me.baseZ) || 1;
      const jx = c.x - ((c.x - me.baseX) / back) * 40, jz = c.z - ((c.z - me.baseZ) / back) * 40;
      // (during a siege they join the arm we came in on instead: see manageSiege)
      if (!this.siege) formArmy(w, home, jx, jz, c.x - me.baseX, c.z - me.baseZ, width, true);
      this.waveStart = Math.max(this.waveStart, ws + homeStr);
    }
    // heading for a base and now close to it: split up and surround it
    const tgt = this.waveTarget;
    if (!this.siege && tgt && tgt.base !== undefined && this.p.siege) this.startSiege(wave, tgt);
    if (this.siege && this.manageSiege(wave)) return;
    if (this.p.flank) this.flank(wave);
    const marching = w.strength(wave.filter((b) => b.mode !== 'idle' && b.engageBat < 0 && b.engageBld < 0));
    const busy = fighting > ws * 0.2 || marching > ws * 0.6;
    if (!busy) this.pushWave(wave, false);
  }

  /** Best thing to hit: valuable, weakly defended, not too far. */
  private pickTarget(group: Battalion[], ws: number): Target | null {
    const w = this.world, foe = w.teams[this.foeId];
    const c = centroid(group);
    const enemyField = w.strength(w.teamBattalions(this.foeId));
    const cands: (Target & { value: number })[] = [];
    // an enemy army in the field is the first thing to deal with: never march past it
    const field = w.teamBattalions(this.foeId).filter((e) => Math.hypot(e.cx - c.x, e.cz - c.z) < 260);
    const fs = w.strength(field);
    if (fs > ws * 0.2) {
      const fc = centroid(field);
      cands.push({ x: fc.x, z: fc.z, value: 900, army: true });
    }
    for (const base of foe.liveBases) {
      const k = w.buildings[base.keep];
      if (!k || !k.alive) continue;
      // bases are the real objective (outlying buildings fall on the way); the main base most of all when winning
      const value = !k.done ? 650 : base.main ? (ws > enemyField * 1.4 ? 1000 : 380) : 700;
      cands.push({ x: k.x, z: k.z, value, base: base.id });
    }
    for (const v of w.villages) {
      if (v.owner === this.teamId) continue;
      cands.push({ x: v.x, z: v.z, value: v.owner === this.foeId ? 260 : 160 });
    }
    let best: Target | null = null, bs = -Infinity;
    for (const t of cands) {
      const d = Math.hypot(t.x - c.x, t.z - c.z);
      const def = (t.army ? fs : this.strengthNear(this.foeId, t.x, t.z, 110)) + this.towerValue(this.foeId, t.x, t.z, 80);
      if (def > ws * this.p.targetDef) {
        if (t.army) return null; // outmatched in the field: hold a line at home and make them come to us
        continue; // can't win there
      }
      const score = t.value * (1 - def / (ws * 1.6)) - d * 0.45;
      if (score > bs) { bs = score; best = t; }
    }
    return best;
  }

  private pushWave(group: Battalion[], fresh: boolean) {
    const w = this.world;
    const ws = w.strength(group);
    const c = centroid(group);
    const width = Math.min(450, 160 * Math.sqrt(w.popCap / 2500));
    // keep the same objective until it's taken; re-pick when it's gone or no longer winnable
    let target = fresh || this.waveTarget?.army ? null : this.waveTarget;
    if (target) {
      const t = target;
      const def = this.strengthNear(this.foeId, t.x, t.z, 110);
      const stillThere = w.buildings.some((b) => b.alive && b.team === this.foeId && Math.hypot(b.x - t.x, b.z - t.z) < 30)
        || w.villages.some((v) => v.owner !== this.teamId && Math.hypot(v.x - t.x, v.z - t.z) < 5);
      if (!stillThere || def > ws * this.p.targetDef) target = null;
    }
    target ??= this.pickTarget(group, ws);
    if (target && target.base !== undefined && this.p.siege && this.startSiege(group, target)) { this.waveTarget = target; return; }
    if (!target) {
      if (this.waveTarget || fresh) this.log('hold', 'nothing winnable: holding a line at home');
      // nothing winnable: hold a defensive line in front of the nearest own base
      const base = w.nearestBase(this.teamId, c.x, c.z);
      if (base) formArmy(w, group, base.x + base.fdx * 60, base.z + base.fdz * 60, base.fdx, base.fdz, width, false);
      this.waveTarget = null; this.siege = null;
      return;
    }
    // an enemy army drifts about: treat it as the same objective unless it has really moved
    const same = !!this.waveTarget && !!this.waveTarget.army === !!target.army
      && Math.hypot(this.waveTarget.x - target.x, this.waveTarget.z - target.z) < (target.army ? 45 : 1);
    if (!same) this.staged = false;
    // same objective, ordered recently: let the orders play out instead of reshuffling the line
    if (same && w.time - this.lastPush < (target.army ? this.p.pushArmy : this.p.pushThrottle)) return;
    if (!same) this.log('target', `${target.army ? 'enemy army' : target.base !== undefined ? 'base ' + target.base : 'village'} at (${Math.round(target.x)},${Math.round(target.z)})`);
    this.waveTarget = target;
    this.lastPush = w.time;
    this.pushes++;
    const d = Math.hypot(target.x - c.x, target.z - c.z);
    if (this.staged || target.army || d < this.p.stageDist) {
      formArmy(w, group, target.x, target.z, target.x - c.x, target.z - c.z, width, true);
    } else {
      // long march: stop in line short of the target so the whole line arrives together; attack on the next push
      this.staged = true;
      const k = Math.max(0, (d - this.p.stageShort) / d);
      formArmy(w, group, c.x + (target.x - c.x) * k, c.z + (target.z - c.z) * k, target.x - c.x, target.z - c.z, width, true);
    }
  }

  // ---------------------------------------------------------------------
  // Encirclement: split the wave, walk the arms round the base out of tower range, close in together
  // ---------------------------------------------------------------------

  private startSiege(group: Battalion[], target: Target): boolean {
    const w = this.world, foe = w.teams[this.foeId];
    const base = foe.bases[target.base!];
    if (!base || base.keep < 0) return false;
    if (group.length < this.p.siegeMinBats) return this.noSiege(`only ${group.length} battalions`);
    // how far the base sprawls from its keep
    let R = 40;
    for (const b of w.buildings) {
      if (b.alive && b.team === this.foeId && b.base === base.id) R = Math.max(R, Math.hypot(b.x - target.x, b.z - target.z) + b.radius);
    }
    const c = centroid(group);
    // split up only next to the base, and only with a clear edge over its defenders (else a plain assault)
    const dist = Math.hypot(c.x - target.x, c.z - target.z);
    if (dist > R + this.p.siegeRange) return this.noSiege(`too far (${Math.round(dist)} m > ${Math.round(R + this.p.siegeRange)})`, true);
    const defence = this.strengthNear(this.foeId, target.x, target.z, R + 60) + this.towerValue(this.foeId, target.x, target.z, R + 20);
    if (w.strength(group) < defence * this.p.siegeEdge) return this.noSiege(`edge too small (${Math.round(w.strength(group))} vs defence ${Math.round(defence)})`);
    if (w.strength(group) > defence * this.p.siegeMaxEdge) return this.noSiege(`no need, edge is overwhelming (${Math.round(w.strength(group))} vs defence ${Math.round(defence)})`);
    const a0 = Math.atan2(c.z - target.z, c.x - target.x); // the side we come from
    const k = group.length >= this.p.siegeArms4 ? 4 : 3;
    const sp = this.p.siegeSpread;
    const angles = k === 4 ? [0, sp, -sp, Math.PI] : [0, sp, -sp];
    const D = R + this.p.siegeRing;
    const lim = HALF - 15;
    const pt = (ang: number, d: number): Spot => ({
      x: Math.max(-lim, Math.min(lim, target.x + Math.cos(a0 + ang) * d)),
      z: Math.max(-lim, Math.min(lim, target.z + Math.sin(a0 + ang) * d)),
    });
    // the arm we arrive on is the strongest; the others share the rest
    const quota = angles.map((_, i) => (i === 0 ? this.p.siegeMain : (1 - this.p.siegeMain) / (k - 1)));
    const groups: SiegeGroup[] = angles.map((ang) => {
      const path: Spot[] = [];
      const steps = Math.ceil(Math.abs(ang) / (Math.PI / 3));
      // walk round the outside (wider than the final ring) so arms don't cut through the base
      for (let i = 1; i < steps; i++) path.push(pt((ang * i) / steps, D + this.p.siegeOuter));
      path.push(pt(ang, D));
      return { ids: new Set<number>(), path, step: 0, ready: false, ordered: -99 };
    });
    // spread every unit type across the arms so each one is a proper little army
    const got = angles.map(() => 0);
    const total = w.strength(group) || 1;
    const sorted = [...group].sort((a, b) => a.type - b.type || b.count - a.count);
    for (const b of sorted) {
      // catapults are too slow to walk round: they stay with the main arm
      if (b.type === UT.Siege) { groups[0].ids.add(b.id); got[0] += w.strength([b]); continue; }
      let gi = 0, best = Infinity;
      for (let i = 0; i < k; i++) { const f = got[i] / (quota[i] * total); if (f < best) { best = f; gi = i; } }
      groups[gi].ids.add(b.id);
      got[gi] += w.strength([b]);
    }
    // wait for the arm with the longest walk (infantry pace), but not forever
    let walk = 0;
    for (const g of groups) {
      let len = 0, px = c.x, pz = c.z;
      for (const q of g.path) { len += Math.hypot(q.x - px, q.z - pz); px = q.x; pz = q.z; }
      walk = Math.max(walk, len);
    }
    const deadline = w.time + Math.min(this.p.siegeMaxWait, walk / this.p.siegePace + 30);
    this.siege = { x: target.x, z: target.z, base: base.id, keep: base.keep, groups, phase: 'stage', t0: deadline, lastAssault: -99,
      joining: new Set(), meet: pt(0, D + 40) };
    this.sieges++;
    this.lastSiegeNo = '';
    this.log('siege', `surround base ${base.id} with ${k} arms (${groups.map((g) => g.ids.size).join('/')} battalions), ring ${Math.round(D)} m, assault within ${Math.round(deadline - w.time)}s`);
    for (const g of groups) this.orderSiegeGroup(g, false);
    return true;
  }

  /** Log why an encirclement isn't happening (only when the reason changes). */
  private noSiege(why: string, quiet = false) {
    const key = why.replace(/[0-9]+/g, '#');
    if (key !== this.lastSiegeNo) { this.lastSiegeNo = key; if (!quiet) this.log('nosiege', why); }
    return false;
  }

  private siegeBats(g: SiegeGroup) {
    const out: Battalion[] = [];
    for (const id of g.ids) {
      const b = this.world.bats[id];
      if (b && b.alive && b.count > 0 && b.tag === ROLE_WAVE) out.push(b); else g.ids.delete(id);
    }
    return out;
  }

  private orderSiegeGroup(g: SiegeGroup, assault: boolean) {
    const w = this.world, sg = this.siege!;
    const bats = this.siegeBats(g);
    if (!bats.length) return;
    const c = centroid(bats);
    const width = Math.min(260, 90 * Math.sqrt(w.popCap / 2500) * Math.sqrt(bats.length / 12 + 0.2));
    g.ordered = w.time;
    if (assault) {
      // close in on the keep from this arm's side
      formArmy(w, bats, sg.x, sg.z, sg.x - c.x, sg.z - c.z, width, true);
      return;
    }
    const p = g.path[g.step];
    // walking round: keep moving rather than stopping at every outlying building; fight from the last waypoint on
    formArmy(w, bats, p.x, p.z, sg.x - p.x, sg.z - p.z, width, !this.p.siegeHold && g.step === g.path.length - 1);
  }

  /** Returns false when the siege is over (the caller goes back to ordinary waves). */
  private manageSiege(wave: Battalion[]): boolean {
    const w = this.world, sg = this.siege!;
    const keep = w.buildings[sg.keep];
    if (!keep || !keep.alive) { this.log('siege', `keep down: siege of base ${sg.base} over`); this.siege = null; this.waveTarget = null; return false; }
    // reinforcements walk up to a meeting point behind the main arm, then join it
    const inGroup = new Set<number>();
    for (const g of sg.groups) for (const id of g.ids) inGroup.add(id);
    const main = sg.groups[0];
    let fresh = 0;
    for (const b of wave) {
      if (inGroup.has(b.id)) continue;
      if (Math.hypot(b.cx - sg.meet.x, b.cz - sg.meet.z) < 60) { sg.joining.delete(b.id); main.ids.add(b.id); fresh++; continue; }
      if (!sg.joining.has(b.id) || b.mode === 'idle') {
        sg.joining.add(b.id);
        w.orderMove(b, sg.meet.x, sg.meet.z, sg.x - sg.meet.x, sg.z - sg.meet.z, undefined, true);
      }
    }
    if (sg.phase === 'stage') {
      let allReady = true;
      for (const g of sg.groups) {
        const bats = this.siegeBats(g);
        if (!bats.length) { g.ready = true; continue; }
        const c = centroid(bats);
        const p = g.path[g.step];
        const idle = bats.every((b) => b.mode === 'idle' || b.engageBat >= 0);
        const near = Math.hypot(c.x - p.x, c.z - p.z) < 40;
        if (!g.ready && (near || (idle && w.time - g.ordered > 6))) {
          if (g.step < g.path.length - 1) { g.step++; this.orderSiegeGroup(g, false); }
          else { g.ready = true; this.log('arm', `arm ${sg.groups.indexOf(g)} in place (${bats.length} battalions)`); }
        } else if (!g.ready && w.time - g.ordered > this.p.siegeReorder) this.orderSiegeGroup(g, false); // got pushed off course
        if (!g.ready) allReady = false;
      }
      if (fresh && !main.ready) this.orderSiegeGroup(main, false);
      // an arm caught on its own: don't let it be beaten alone, everyone closes in now
      let caught = -1;
      if (this.p.siegeContact > 0) sg.groups.forEach((g, i) => {
        const bats = this.siegeBats(g);
        const st = w.strength(bats);
        if (st && w.strength(bats.filter((b) => b.engageBat >= 0 || b.melee >= 0)) > st * this.p.siegeContact) caught = i;
      });
      if (caught >= 0 && !allReady) this.log('contact', `arm ${caught} is in a fight: closing in early`);
      // everyone in place (or waited long enough): all arms close in at once
      if (allReady || w.time > sg.t0 || caught >= 0) {
        this.log('assault', allReady ? 'all arms in place: closing in' : `deadline: closing in with ${sg.groups.filter((g) => !g.ready).length} arm(s) late`);
        sg.phase = 'assault';
        sg.lastAssault = w.time;
        for (const g of sg.groups) this.orderSiegeGroup(g, true);
      }
      return true;
    }
    // assault: keep the pressure on; arms that stall get re-sent at the keep
    if (fresh) this.orderSiegeGroup(main, true);
    if (this.p.flank) this.flank(wave);
    if (w.time - sg.lastAssault > this.p.siegeResend) {
      sg.lastAssault = w.time;
      for (const g of sg.groups) {
        const bats = this.siegeBats(g);
        if (bats.length && bats.every((b) => b.engageBat < 0 && b.engageBld < 0 && b.melee < 0)) this.orderSiegeGroup(g, true);
      }
    }
    return true;
  }

  /** Once the lines are close, swing cavalry around into the enemy's flank and rear. */
  private flank(wave: Battalion[]) {
    const w = this.world;
    const cav = wave.filter((b) => b.type === UT.Cav && b.melee < 0);
    if (!cav.length) return;
    const c = centroid(wave);
    const near = w.teamBattalions(this.foeId).filter((e) => Math.hypot(e.cx - c.x, e.cz - c.z) < 130);
    if (!near.length) return;
    // prefer archers and siege; otherwise the enemy's mass
    const soft = near.filter((e) => e.type === UT.Archer || e.type === UT.Siege);
    const tgt = centroid(soft.length ? soft : near);
    const ec = centroid(near);
    let fx = ec.x - c.x, fz = ec.z - c.z;
    const fl = Math.hypot(fx, fz) || 1;
    fx /= fl; fz /= fl;
    cav.forEach((b, i) => {
      if (w.time - (this.flankOrdered.get(b.id) ?? -99) < this.p.flankEvery) return;
      if (b.engageBat >= 0) return; // already riding something down
      this.flankOrdered.set(b.id, w.time);
      const side = i % 2 ? 1 : -1;
      // go around the side, aiming behind the target
      const px = tgt.x + fx * this.p.flankBehind - fz * side * this.p.flankSide, pz = tgt.z + fz * this.p.flankBehind + fx * side * this.p.flankSide;
      w.orderMove(b, px, pz, tgt.x - px, tgt.z - pz, undefined, true);
    });
    if (this.flankOrdered.size > 400) {
      for (const [id, t] of this.flankOrdered) if (w.time - t > 60) this.flankOrdered.delete(id);
    }
  }

  /** Fast raiders go after enemy builders, construction and villages, and run from real fights. */
  private manageRaids(home: Battalion[], raiders: Battalion[]) {
    const w = this.world;
    if (w.time < 40) return;
    for (const r of raiders) {
      const danger = this.strengthNear(this.foeId, r.cx, r.cz, 45) + this.towerValue(this.foeId, r.cx, r.cz, 40);
      if (danger > w.strength([r]) * 1.3) { r.tag = ROLE_HOME; w.sendToStaging(r); continue; } // run
      if (r.mode === 'idle' && r.engageBat < 0 && r.engageBld < 0) r.tag = ROLE_HOME; // job done
    }
    const active = raiders.filter((r) => r.tag === ROLE_RAID);
    const want = Math.min(6, 2 + Math.floor(w.time / 300));
    if (active.length >= want) return;
    const free = home.filter((b) => (b.type === UT.Cav || (b.type === UT.Sword && w.time < 300)) && b.engageBat < 0);
    if (!free.length) return;
    const b = free[0];
    const rs = w.strength([b]);
    const cands: { x: number; z: number; value: number }[] = [];
    for (const wk of w.builders) if (wk.alive && wk.team === this.foeId) cands.push({ x: wk.x, z: wk.z, value: 90 });
    for (const bl of w.buildings) if (bl.alive && bl.team === this.foeId && !bl.done) cands.push({ x: bl.x, z: bl.z, value: bl.type === BT.Keep ? 220 : 120 });
    for (const v of w.villages) if (v.owner !== this.teamId) cands.push({ x: v.x, z: v.z, value: v.owner === this.foeId ? 140 : 100 });
    let best: Spot | null = null, bs = -Infinity;
    for (const t of cands) {
      const def = this.strengthNear(this.foeId, t.x, t.z, 60) + this.towerValue(this.foeId, t.x, t.z, 45);
      if (def > rs * 0.8) continue;
      const taken = active.some((r) => Math.hypot(r.ox - t.x, r.oz - t.z) < 40); // spread raiders out
      const score = t.value - Math.hypot(t.x - b.cx, t.z - b.cz) * 0.3 - (taken ? 80 : 0) - (def / rs) * 60;
      if (score > bs) { bs = score; best = t; }
    }
    if (!best) return;
    b.tag = ROLE_RAID;
    w.orderMove(b, best.x, best.z, best.x - b.cx, best.z - b.cz, undefined, true);
  }

  /** Found extra bases over time at safe sites: send an escort, then found once it holds the site. */
  private expand(pool: Battalion[]) {
    const w = this.world, me = w.teams[this.teamId], foe = w.teams[this.foeId];
    const minutes = w.time / 60;
    const want = 1 + Math.min(3, Math.max(0, Math.floor((minutes - 3) / 3.5)));
    const expanders = pool.filter((b) => b.tag === ROLE_EXPAND);
    if (me.liveBases.length >= want) { for (const b of expanders) b.tag = ROLE_HOME; return; }
    const free = w.sites.filter((s) => s.owner < 0);
    if (!free.length) return;
    // safest first: near us, far from them, nothing hostile parked on it
    const score = (s: Spot) => Math.hypot(s.x - me.baseX, s.z - me.baseZ)
      - 0.6 * Math.hypot(s.x - foe.baseX, s.z - foe.baseZ)
      + this.strengthNear(this.foeId, s.x, s.z, 120) * 0.05;
    free.sort((a, b) => score(a) - score(b));
    const site = free[0];
    const escort = expanders.filter((b) => Math.hypot(b.ox - site.x, b.oz - site.z) < 60);
    if (!escort.length) {
      for (const b of expanders) b.tag = ROLE_HOME;
      const cand = pool.filter((b) => b.tag === ROLE_HOME && b.type !== UT.Siege)
        .sort((a, b) => Math.hypot(a.cx - site.x, a.cz - site.z) - Math.hypot(b.cx - site.x, b.cz - site.z));
      for (const b of cand.slice(0, 3)) { b.tag = ROLE_EXPAND; w.orderMove(b, site.x, site.z, site.x - b.cx, site.z - b.cz, undefined, true); }
      return;
    }
    const why = w.foundBlocker(this.teamId, site.id);
    if (!why || why.startsWith('need')) {
      // there (or only short of gold): found now, or have production save up for it
      w.requestFound(this.teamId, site.id);
      if (!why) for (const b of expanders) b.tag = ROLE_HOME;
    } else if (why === 'move troops onto the site') {
      for (const b of escort) if (b.mode === 'idle' && b.engageBat < 0) w.orderMove(b, site.x, site.z, site.x - b.cx, site.z - b.cz, undefined, true);
    }
  }

  // ---------------------------------------------------------------------
  // Debug drawing
  // ---------------------------------------------------------------------

  /** What the AI currently intends, as shapes for the lab viewer. */
  debugShapes(): AIShape[] {
    const w = this.world, out: AIShape[] = [];
    const col = this.teamId === 0 ? '#7fb4ff' : '#ff8a7a';
    const wave = w.teamBattalions(this.teamId).filter((b) => b.tag === ROLE_WAVE);
    const tgt = this.waveTarget;
    if (wave.length) {
      const c = centroid(wave);
      out.push({ k: 'circle', x: c.x, z: c.z, r: 6, c: col });
      if (tgt) {
        out.push({ k: 'line', x0: c.x, z0: c.z, x1: tgt.x, z1: tgt.z, c: col, dash: true });
        out.push({ k: 'text', x: tgt.x, z: tgt.z - 10, s: tgt.army ? 'army' : tgt.base !== undefined ? 'base ' + tgt.base : 'village', c: col });
      }
    }
    const sg = this.siege;
    if (sg) {
      const armCol = ['#ffe066', '#66e0a3', '#d58cff', '#ff9f43'];
      out.push({ k: 'circle', x: sg.x, z: sg.z, r: Math.hypot(sg.meet.x - sg.x, sg.meet.z - sg.z) - 40, c: '#ffffff', dash: true });
      out.push({ k: 'circle', x: sg.meet.x, z: sg.meet.z, r: 8, c: '#ffffff' });
      out.push({ k: 'text', x: sg.x, z: sg.z + 14, s: sg.phase === 'stage' ? `stage (assault ${Math.max(0, Math.round(sg.t0 - w.time))}s)` : 'assault', c: '#ffffff' });
      sg.groups.forEach((g, i) => {
        const bats = this.siegeBats(g);
        const ac = armCol[i % armCol.length];
        if (!bats.length) return;
        const c = centroid(bats);
        let px = c.x, pz = c.z;
        for (let j = g.step; j < g.path.length; j++) {
          const q = g.path[j];
          out.push({ k: 'line', x0: px, z0: pz, x1: q.x, z1: q.z, c: ac, dash: j > g.step });
          px = q.x; pz = q.z;
        }
        if (sg.phase === 'assault') out.push({ k: 'line', x0: c.x, z0: c.z, x1: sg.x, z1: sg.z, c: ac });
        out.push({ k: 'text', x: c.x, z: c.z - 12, s: `arm ${i}${g.ready ? ' ✓' : ''} ·${bats.length}`, c: ac });
      });
    }
    for (const b of w.teamBattalions(this.teamId)) {
      if (b.tag === ROLE_RAID) out.push({ k: 'line', x0: b.cx, z0: b.cz, x1: b.ox, z1: b.oz, c: '#ffb347', dash: true });
      if (b.tag === ROLE_EXPAND) out.push({ k: 'line', x0: b.cx, z0: b.cz, x1: b.ox, z1: b.oz, c: '#9be27a', dash: true });
    }
    return out;
  }
}
