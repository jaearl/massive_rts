// The other realm's strategy: take weak towns, cover threatened ones, rest beaten armies, and go for the enemy
// capital only with the armies gathered. It uses the same orders a player has. One per computer side.
import { UNIT_STATS } from '../../core/config';
import { Army, GARRISON_MAX, OneWorld, Town } from './world';

const MIX = [0.3, 0.27, 0.27, 0.16];

export class Rival {
  /** What it is up to. */
  plan: 'expand' | 'gather' | 'assault' = 'expand';
  private since = 0;
  private cool = 0;
  private resting = new Map<number, number>();
  private idleSince = new Map<number, number>();
  private next = 0;
  constructor(private w: OneWorld, readonly team: number) {}

  private str(t: Town) { return t.garrison?.strength ?? 0; }
  private dist(a: { x: number; z: number }, b: { x: number; z: number }) { return Math.hypot(a.x - b.x, a.z - b.z); }

  update() {
    const w = this.w;
    if (w.time < this.next || w.winner >= 0) return;
    this.next = w.time + 2.5;
    const me = this.team, foe = 1 - me;
    const mine = w.field(me), foes = w.field(foe);
    const towns = w.towns.filter((t) => t.owner === me), cap = w.towns[me], target = w.towns[foe];
    const near = (p: { x: number; z: number }) => towns.slice().sort((a, b) => this.dist(a, p) - this.dist(b, p));
    this.muster(towns, mine);

    const free = new Set(mine.filter((a) => a.state !== 'battle'));
    const go = (a: Army, t: Town) => {
      free.delete(a);
      if (a.goal?.town === t.id) return;
      if (!a.goal && t.owner === me && this.dist(a, t) < 230) return; // already there
      w.march(a, t.x, t.z);
    };

    // ---- beaten armies go home to rest until they are fit again
    for (const a of mine) {
      if ((a.strength < a.peak * 0.45 || a.men < 350) && !this.resting.has(a.id)) this.resting.set(a.id, w.time);
      const t0 = this.resting.get(a.id);
      if (t0 === undefined || !free.has(a)) continue;
      if (a.strength > a.peak * 0.78 || w.time - t0 > 130) { this.resting.delete(a.id); a.peak = a.strength; continue; }
      let home: Town | null = null, bs = Infinity;
      for (const t of towns) { const s = this.dist(t, a) + this.danger(t, foes) * 0.05; if (s < bs) { bs = s; home = t; } }
      if (home) go(a, home);
    }

    // ---- cover towns an enemy army is coming for (the capital first)
    for (const t of [cap, ...towns.filter((q) => q !== cap)]) {
      const threat = this.danger(t, foes);
      if (!threat) continue;
      if (this.plan === 'assault' && t !== cap) continue; // everything on one blow
      let have = this.str(t);
      const help = [...free].filter((a) => this.dist(a, t) < (t === cap ? 3000 : 1100)).sort((p, q) => this.dist(p, t) - this.dist(q, t));
      const sum = have + help.reduce((s, a) => s + a.strength, 0);
      if (sum < threat * 0.65 && t !== cap) continue; // not worth losing an army over
      for (const a of help) { if (have > threat * 1.15) break; have += a.strength; go(a, t); }
    }

    // ---- the big attack: only with a clear edge, and only once the armies stand together
    const field = mine.reduce((s, a) => s + a.strength, 0);
    const against = foes.reduce((s, a) => s + a.strength * (this.dist(a, target) < 900 ? 1 : 0.6), 0) + this.str(target);
    const bold = Math.max(0.6, 1.4 - Math.max(0, w.time / 60 - 7) * 0.035);
    const fit = [...free].filter((a) => !this.resting.has(a.id));
    const stage = near(target)[0] ?? cap;
    if (this.plan === 'expand' && w.time > this.cool && w.time > 240 && field > against * bold && fit.length >= Math.min(2, mine.length)) { this.plan = 'gather'; this.since = w.time; }
    if (this.plan === 'gather') {
      for (const a of fit) go(a, stage);
      if (field < against * bold * 0.75) this.plan = 'expand';
      else if (fit.length && fit.every((a) => this.dist(a, stage) < 330) || w.time - this.since > 130) { this.plan = 'assault'; this.since = w.time; }
      return;
    }
    if (this.plan === 'assault') {
      for (const a of fit) go(a, target);
      if ((field < against * 0.55 && w.time - this.since > 20) || w.time - this.since > 420 || !mine.length) { this.plan = 'expand'; this.cool = w.time + 120; }
      return;
    }

    // ---- otherwise take the towns that are worth the walk and weak enough
    const wanted = new Map<number, number>();
    for (const a of mine) if (a.goal && a.goal.town >= 0 && w.towns[a.goal.town].owner !== me) wanted.set(a.goal.town, (wanted.get(a.goal.town) ?? 0) + a.strength);
    for (const a of fit) {
      if (a.goal && a.goal.town >= 0) {
        const t = w.towns[a.goal.town];
        if (t.owner === me || (wanted.get(t.id) ?? 0) > (this.str(t) + this.around(t, foes, 350)) * 1.05) continue; // carry on
      }
      let best: Town | null = null, bs = 0;
      const patient = w.time - (this.idleSince.get(a.id) ?? w.time) > 45; // waited long enough: go in together
      for (const t of w.towns) {
        if (t.owner === me || t === target) continue;
        const guard = this.str(t) + this.around(t, foes, 420), others = wanted.get(t.id) ?? 0;
        if (others > guard * 1.4 + 1) continue;
        if (a.strength + others < guard * (patient ? 0.95 : 1.3)) continue;
        const s = (t.income + (t.owner === foe ? 1.5 : 0)) / (this.dist(t, a) + 260);
        if (s > bs) { bs = s; best = t; }
      }
      if (best) { wanted.set(best.id, (wanted.get(best.id) ?? 0) + a.strength); this.idleSince.delete(a.id); go(a, best); continue; }
      if (!this.idleSince.has(a.id)) this.idleSince.set(a.id, w.time);
      // nothing to take: stand at the border town nearest the enemy that has no army yet
      if (!a.goal) go(a, near(target).find((t) => !mine.some((o) => o !== a && !o.goal && this.dist(o, t) < 240)) ?? stage);
    }
  }

  private around(t: Town, foes: Army[], r: number) { let s = 0; for (const a of foes) if (this.dist(a, t) < r) s += a.strength; return s; }

  /** Strength of enemy armies heading for (or standing near) a town. */
  private danger(t: Town, foes: Army[]) {
    let s = 0;
    for (const a of foes) if (this.dist(a, t) < 330 || (a.goal?.town === t.id && this.dist(a, t) < 900)) s += a.strength;
    return s;
  }

  private muster(towns: Town[], mine: Army[]) {
    const w = this.w, have = [0, 0, 0, 0, 0];
    let all = 1;
    for (const b of w.sim.batList) if (b.team === this.team) { const c = b.count * UNIT_STATS[b.type].cost; have[b.type] += c; all += c; }
    let type = 0, gap = -Infinity;
    for (let ty = 0; ty < 4; ty++) { const g = MIX[ty] - have[ty] / all; if (g > gap) { gap = g; type = ty; } }
    for (const t of towns) {
      if (t.timer <= 0) t.focus = type;
      const g = t.garrison;
      if (!g || g.state === 'battle') continue;
      const host = w.camped(t)[0];
      if (host && g.bats.length > 1 && host.bats.length < 8) w.takeGarrison(host, t, 1);
      else if (g.bats.length >= GARRISON_MAX && mine.length < 4) w.raiseArmy(t);
    }
  }
}
