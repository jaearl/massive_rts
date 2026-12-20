// Battlefield captain: commands one side of a campaign battle when no player does (and every AI side).
// Gives the same orders a player can: battle lines, attack-moves, flank rides.
import { UT } from '../../core/config';
import type { Battalion } from '../../core/sim';
import { centroid, formArmy } from '../../core/tactics';
import type { Battle } from './battle';

/** How far each arm goes out of its way for each kind of enemy (distance multiplier; low = keen). */
const TASTE = [
  [1, 1.1, 1.1, 0.8, 1.2], // pikes
  [0.8, 1, 0.9, 1.4, 1.1], // swords
  [1, 1, 1, 1, 1.2], // archers
  [2.6, 1.0, 0.5, 1.1, 0.5], // cavalry: ride down archers and catapults, avoid pikes
  [1, 1, 1, 1.4, 1], // siege
];

export class Captain {
  enabled = true;
  /** The player stepped out: their battle line and their orders stand (since this time; -1: the captain decides everything). */
  keep = -1;
  private timer = 0;
  private lastForm = -99;
  private formed = false;
  private ordered = new Map<number, number>();
  private flanked = new Set<number>();

  constructor(private b: Battle, private side: number) {}

  update(dt: number) {
    if (!this.enabled || this.b.over || this.b.sides[this.side].routing) return;
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 1;
    this.think();
  }

  private think() {
    const { b, side } = this, w = b.sim, t = w.time;
    const mine: Battalion[] = [], foes: Battalion[] = [];
    const runners: Battalion[] = [];
    for (const q of w.batList) if (q.count) { if (q.team === side) { if (!q.deaf) mine.push(q); } else (q.broken ? runners : foes).push(q); }
    if (!mine.length) return;
    // while anybody still stands, only horsemen go after those who run
    if (!foes.length) foes.push(...runners);
    const town = b.town, defend = b.defender === side;
    const mc = centroid(mine);
    if (!foes.length) {
      if (town && !defend) for (const m of mine) if (m.mode === 'idle') w.orderMove(m, town.x, town.z, town.x - m.cx, town.z - m.cz, undefined, true);
      return;
    }
    const fc = centroid(foes);
    let gap = Infinity;
    const near = new Map<number, number>();
    for (const m of mine) {
      let d0 = Infinity;
      for (const f of foes) d0 = Math.min(d0, Math.hypot(m.cx - f.cx, m.cz - f.cz) - (m.radius + f.radius) * 0.6);
      near.set(m.id, d0);
      gap = Math.min(gap, d0);
    }
    const width = Math.min(300, 90 + Math.sqrt(mine.length) * 34);
    const keep = this.keep >= 0;
    if (gap > 70) {
      // the line stands as it was left; an attack that nobody presses goes on after a while
      if (keep && (defend || t - this.keep < 90)) return;
      if (!defend) {
        // march on them as one line
        if (t - this.lastForm > 11) { this.lastForm = t; formArmy(w, w.ring ? mine.filter((m) => m.engageBld < 0) : mine, fc.x, fc.z, fc.x - mc.x, fc.z - mc.z, width, true); }
      } else if (!this.formed || t - this.lastForm > 30) {
        this.formed = true; this.lastForm = t;
        let dx = fc.x - mc.x, dz = fc.z - mc.z;
        const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
        if (town && w.ring) b.manWalls(mine, { x: dx, z: dz }, (bs, x0, z0, x1, z1) => w.orderLine(bs, x0, z0, x1, z1));
        else if (town) formArmy(w, mine, town.x + dx * 62, town.z + dz * 62, dx, dz, Math.min(width, 190), false);
        else formArmy(w, mine, mc.x + dx * 8, mc.z + dz * 8, dx, dz, width, false);
      }
      return;
    }
    // the lines have met (or are about to): send whoever has nothing to do at a suitable enemy
    for (const m of mine) {
      if (m.melee >= 0 || m.engageBat >= 0 || m.engageBld >= 0) continue;
      if (keep && (m.stance === 'hold' || (near.get(m.id)! > 40 && m.mode !== 'idle') || (defend && near.get(m.id)! > 75))) continue;
      if (t - (this.ordered.get(m.id) ?? -99) < (m.type === UT.Cav ? 6 : 4)) continue;
      if (defend && town && near.get(m.id)! > 75 && m.type !== UT.Cav) continue;
      let best: Battalion | null = null, bs = Infinity;
      for (const f of m.type === UT.Cav && foes[0] !== runners[0] ? [...foes, ...runners] : foes) {
        if (defend && w.ring && !w.ring.open && m.inside && !f.inside) continue; // let them come: the walls are ours
        if (defend && town && Math.hypot(f.cx - town.x, f.cz - town.z) > 150) continue;
        let s = Math.hypot(f.cx - m.cx, f.cz - m.cz) * TASTE[m.type][f.type];
        if (m.type === UT.Cav && f.melee >= 0) s *= 0.75; // already pinned: hit it from behind
        if (s < bs) { bs = s; best = f; }
      }
      if (!best) continue;
      this.ordered.set(m.id, t);
      const dx = best.cx - m.cx, dz = best.cz - m.cz, d = Math.hypot(dx, dz) || 1;
      if (m.type === UT.Cav && !this.flanked.has(m.id) && d > 55) {
        // swing wide once, then charge in
        this.flanked.add(m.id);
        const s = Math.sign((m.cx - mc.x) * -dz + (m.cz - mc.z) * dx) || 1;
        w.orderMove(m, m.cx + dx * 0.6 - (dz / d) * 50 * s, m.cz + dz * 0.6 + (dx / d) * 50 * s, dx, dz);
        continue;
      }
      w.orderMove(m, best.cx, best.cz, dx, dz, undefined, true);
    }
  }
}
