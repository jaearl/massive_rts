// Strategic computer player: takes neutral towns, guards its own, gathers strength and goes for the capital.
import { UNIT_STATS } from '../../core/config';
import { Army, Campaign, MAX_BATS, Town } from './campaign';
import { CAPITAL, P2 } from './map';

const dist = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.z - b.z);

export class Strategist {
  private t = 0.5;
  constructor(private c: Campaign, private f: number) {}

  update(d: number) {
    this.t -= d;
    if (this.t > 0) return;
    this.t = 0.8 + this.c.random() * 0.4;
    // short of men: raise troops; at full strength: let the towns grow
    const { n, most } = this.c.strength(this.f), focus = n < most * 0.55 && this.c.gold[this.f] > 250 ? 'troops' : n > most * 0.9 ? 'growth' : 'even';
    for (const t of this.c.townsOf(this.f)) t.focus = focus;
    this.command();
  }

  /** Odds wanted before attacking; patience runs out as the war drags on, so nobody sits still for ever. */
  private get nerve() { return Math.max(0.85, 1.4 - this.c.day / 450); }

  /** Who would stand in the way at a town, garrison included. */
  private defence(t: Town) {
    let p = t.power;
    for (const e of this.c.armies) if (e.faction === t.owner && e.state !== 'flee' && dist(e, t) < 45) p += e.power;
    return p;
  }

  private command() {
    const c = this.c, f = this.f;
    const free = c.armiesOf(f).filter((a) => a.joins < 0 && !c.blocker(a));
    if (!free.length) return;
    const busy = new Set<Army>();
    const foes = c.armies.filter((a) => a.faction !== f && a.state !== 'flee');

    // 1. our own battles first: whoever is near goes to help
    for (const s of c.battles) {
      if (s.sideOf(f) < 0) continue;
      for (const a of free) if (!busy.has(a) && dist(a, s) < 130 && a.power > 1500) { busy.add(a); c.order(a, s.x, s.z); }
    }
    // 2. guard towns that are threatened
    for (const t of c.townsOf(f)) {
      const near = foes.filter((e) => dist(e, t) < (t.id === CAPITAL[f] ? 150 : 95));
      if (!near.length) continue;
      const threat = near.reduce((q, e) => q + e.power, 0);
      let guard = t.power;
      const helpers = free.filter((a) => !busy.has(a) && dist(a, t) < 260).sort((a, b) => dist(a, t) - dist(b, t));
      const all = guard + helpers.reduce((q, h) => q + h.power, 0);
      if (all < threat * 0.7 && t.id !== CAPITAL[f]) continue; // lost cause
      for (const a of helpers) {
        if (guard > threat * 1.25) break;
        guard += a.power; busy.add(a);
        const e = near.sort((p, q) => dist(p, a) - dist(q, a))[0];
        if (a.power > e.power * 1.25 && dist(a, e) < 80) c.order(a, e.x, e.z, 'army', e.id);
        else if (dist(a, t) > 8) c.order(a, t.x, t.z, 'town', t.id);
      }
    }
    // 3. worn-out armies go home to fill up
    for (const a of free) {
      if (busy.has(a) || !a.alive) continue;
      if (a.men >= a.full * 0.6 && a.units.length >= 5 && a.morale >= 0.5) continue;
      const here = c.townAt(a.x, a.z);
      const home = here?.owner === f ? here : c.townsOf(f).filter((t) => t.battle < 0).sort((p, q) => dist(p, a) - p.pop * 0.012 - (dist(q, a) - q.pop * 0.012))[0];
      if (!home) continue;
      // nothing left to gain here and too few to fight alone: join another army
      if (here === home && a.men >= a.full * 0.9 && a.units.length < 5 && a.morale >= 0.5) {
        const host = free.filter((b) => b !== a && b.alive && b.units.length + a.units.length <= MAX_BATS).sort((p, q) => dist(p, a) - dist(q, a))[0];
        if (host) { busy.add(a); if (!c.merge(host, a)) c.order(a, host.x, host.z); continue; }
      }
      busy.add(a);
      if (home !== here) c.order(a, home.x, home.z, 'town', home.id);
      else if (a.state === 'march') c.halt(a);
    }
    // 4. keep going with what was started, unless it turned sour
    const idle = free.filter((a) => a.alive && !busy.has(a));
    for (const a of idle) {
      if (a.state !== 'march' || !a.goal) continue;
      const g = a.goal;
      const need = g.kind === 'town' ? (c.towns[g.id].owner === f ? 0 : this.defence(c.towns[g.id])) : g.kind === 'army' ? c.army(g.id)?.power ?? 0 : 0;
      const pals = idle.filter((b) => b !== a && b.goal?.kind === g.kind && b.goal.id === g.id).reduce((q, b) => q + b.power, 0);
      if (a.power + pals > need * 0.95) busy.add(a);
    }
    // 5. attack: the best target the free armies can take, alone or together
    const ready = idle.filter((a) => !busy.has(a)).sort((a, b) => b.power - a.power);
    for (const a of ready) {
      if (busy.has(a) || !a.alive) continue;
      let best: Town | null = null, bs = -Infinity, bt: Army[] = [];
      for (const t of c.towns) {
        if (t.owner === f || t.battle >= 0) continue;
        const d = dist(a, t), def = this.defence(t);
        const pals = ready.filter((b) => b !== a && b.alive && !busy.has(b) && dist(b, t) < d + 140);
        const team = [a];
        let p = a.power;
        for (const b of pals) { if (p > def * this.nerve) break; team.push(b); p += b.power; }
        if (p < def * this.nerve) continue;
        const value = (t.owner < 0 ? 100 : 130) + t.def.income * 5 + (t.id === CAPITAL[1 - f] ? 260 : 0);
        const s = value * Math.min(1.5, p / def) - d * 1.1 - (team.length - 1) * 45;
        if (s > bs) { bs = s; best = t; bt = team; }
      }
      // an enemy army close by that we can beat is worth more than a village
      const prey = foes.filter((e) => dist(e, a) < 120 && e.state !== 'battle' && a.power > e.power * (this.nerve + 0.1) && !c.townAt(e.x, e.z)).sort((p, q) => dist(p, a) - dist(q, a))[0];
      if (prey && (!best || dist(a, prey) < dist(a, best))) { busy.add(a); c.order(a, prey.x, prey.z, 'army', prey.id); continue; }
      if (best) { for (const b of bt) { busy.add(b); c.order(b, best.x, best.z, 'town', best.id); } continue; }
      // nothing winnable: gather where troops are trained, towards the front
      busy.add(a);
      const here = c.townAt(a.x, a.z);
      if (here?.owner === f && here.pop > 2500 && a.units.length < 14) continue;
      const front = c.towns[CAPITAL[1 - f]];
      const worth = (t: Town) => t.pop * 0.02 - dist(t, a) * 0.5 - dist(t, front) * 0.15;
      const rally = c.townsOf(f).filter((t) => t.battle < 0).sort((p, q) => worth(q) - worth(p))[0];
      if (rally && rally !== here) c.order(a, rally.x, rally.z, 'town', rally.id);
      else {
        const host = ready.find((b) => b !== a && b.alive && dist(a, b) < 20 && a.units.length + b.units.length <= MAX_BATS);
        if (host) c.merge(a, host);
      }
    }
  }
}
