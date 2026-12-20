// Morale: what frightens a battalion, what steadies it, when it breaks and when it comes to its senses again.
// Works on whole battalions, twice a second, and only where Sim.nerve is on.
import { HALF, UNIT_STATS } from './config';
import type { Battalion, Sim } from './sim';

/** How much each arm can stand (pikes, swords, archers, cavalry, engines). */
const STEADY = [1.1, 1.15, 0.85, 1.1, 0.8];
export const MORALE = {
  /** Morale gone when a whole battalion has fallen (it breaks long before). */
  loss: 1.7,
  /** Per second with an enemy in the flank, or in the back. */
  flank: 0.022, rear: 0.045,
  /** Per second when facing far more men. */
  odds: 0.014,
  /** Seeing friends break close by; seeing enemies break. */
  panic: 0.1, cheer: 0.07,
  /** Coming back, per second: in ranks and left alone, and after running. */
  rest: 0.012, calm: 0.07,
  /** A broken battalion rallies at this. */
  rally: 0.35,
};
/** The word for it. */
export const mood = (m: number) => (m > 0.8 ? 'eager' : m > 0.55 ? 'steady' : m > 0.3 ? 'uneasy' : m > 0 ? 'wavering' : 'broken');

/** Knock some heart out of a battalion. Veterans and steady arms take less harm. */
export function shake(w: Sim, b: Battalion, by: number) {
  if (w.nerve) b.morale = Math.max(0, b.morale - (by / STEADY[b.type] / (1 + b.rank * 0.18)) * w.grit[b.team]);
}

/** Run: nobody listens to orders any more. `lost`: they will not stop before they are off the field. */
export function breakUp(w: Sim, b: Battalion, lost = false) {
  if (b.broken) { b.lost ||= lost; return; }
  b.broken = true; b.morale = 0; b.breaks++; b.run = false;
  b.lost = lost || b.breaks > 2 || b.count < b.start * 0.2;
  b.target = b.targetBld = b.melee = b.engageBat = b.engageBld = -1;
  w.events.push({ k: 'break', bat: b.id });
  w.turns.push({ b, broke: true });
}
/** Back in ranks, and back under command. */
export function rally(w: Sim, b: Battalion) {
  b.broken = false; b.morale = Math.max(b.morale, MORALE.rally);
  w.orderHalt(b);
  w.turns.push({ b, broke: false });
}

export function stepMorale(w: Sim, dt: number) {
  const list = w.batList.filter((b) => b.count > 0 && !b.forming);
  const men = new Map<number, number>(), worst = new Map<number, number>();
  for (const e of list) {
    const b = e.melee >= 0 ? w.bats[e.melee] : undefined;
    if (!b) continue;
    const dx = e.cx - b.cx, dz = e.cz - b.cz, d = Math.hypot(dx, dz) || 1;
    men.set(b.id, (men.get(b.id) ?? 0) + e.count);
    worst.set(b.id, Math.min(worst.get(b.id) ?? 1, (dx / d) * b.dx + (dz / d) * b.dz));
  }
  const broke: Battalion[] = [];
  for (const b of list) {
    if (b.count > b.start) b.start = b.count;
    let foe = Infinity, friends = 0;
    for (const q of list) {
      if (q === b) continue;
      const d = Math.hypot(q.cx - b.cx, q.cz - b.cz);
      if (q.team === b.team) { if (!q.broken && d < 70) friends++; } else if (!q.broken) foe = Math.min(foe, d - (q.radius + b.radius) * 0.6);
    }
    const quiet = w.time - b.hitAt > 4;
    if (b.broken) {
      if (!b.lost && quiet && foe > 35) { b.morale += MORALE.calm * dt; if (b.morale >= MORALE.rally) { rally(w, b); continue; } }
      flee(w, b, list);
      continue;
    }
    const against = men.get(b.id) ?? 0;
    if (against) {
      const side = worst.get(b.id)!;
      let by = side < -0.5 ? MORALE.rear : side < 0.5 ? MORALE.flank : 0;
      if (against > b.count * 1.6) by += MORALE.odds * Math.min(2, against / b.count / 1.6);
      if (b.wind < 0.3) by += 0.006;
      shake(w, b, by * dt);
      // men on both sides of you: it does not look so bad
      b.morale = Math.min(b.morale + Math.min(3, friends) * 0.0012 * dt, 1);
    } else if (quiet && foe > 30) {
      const most = 0.4 + 0.6 * (b.count / (b.start || 1));
      if (b.morale < most) b.morale = Math.min(most, b.morale + MORALE.rest * (1 + Math.min(3, friends) * 0.25) * dt);
    }
    if (b.morale <= 0) broke.push(b);
  }
  for (const b of broke) {
    if (b.broken) continue;
    breakUp(w, b);
    flee(w, b, list);
    for (const q of list) {
      const d = Math.hypot(q.cx - b.cx, q.cz - b.cz);
      if (q === b || q.broken || d > 75) continue;
      if (q.team === b.team) shake(w, q, MORALE.panic * (1 - d / 110) * Math.min(1, b.start / (q.count || 1)));
      else q.morale = Math.min(1, q.morale + MORALE.cheer * (1 - d / 110));
    }
  }
}

/** Away from whoever is close, and towards home. */
function flee(w: Sim, b: Battalion, list: Battalion[]) {
  const home = w.refuge?.(b) ?? { x: b.ax - b.dx * 100, z: b.az - b.dz * 100 };
  let hx = home.x - b.ax, hz = home.z - b.az;
  const far = Math.hypot(hx, hz);
  if (far < 6) { b.ox = b.ax; b.oz = b.az; b.mode = 'move'; return; }
  hx /= far; hz /= far;
  let x = hx, z = hz;
  if (!b.inside) for (const e of list) {
    if (e.team === b.team || e.broken) continue;
    const dx = b.cx - e.cx, dz = b.cz - e.cz, d = Math.hypot(dx, dz) || 1;
    if (d < 100) { const k = ((1 - d / 100) * 2.2) / d; x += dx * k; z += dz * k; }
  }
  const l = Math.hypot(x, z) || 1, go = b.inside ? far : Math.max(60, Math.min(far, 120)), lim = HALF - 3;
  x /= l; z /= l;
  b.ox = Math.max(-lim, Math.min(lim, b.ax + x * go)); b.oz = Math.max(-lim, Math.min(lim, b.az + z * go));
  b.odx = x; b.odz = z; b.mode = 'move';
}
/** Heart lost to casualties, and to a charge that struck home. */
export const lossShare = (b: Battalion, killed: number) => (killed / Math.max(1, b.start || b.count + killed)) * MORALE.loss;
export const chargeShock = (type: number, side: number) => (side < -0.5 ? 0.3 : side < 0.5 ? 0.2 : 0.1) * (UNIT_STATS[3].bonus[type] < 1 ? 0.3 : 1);
