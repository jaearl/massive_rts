import { UNIT_STATS, UT } from './config';
import { planLine } from './sim';
import type { Battalion, LinePlacement, Sim as World } from './sim';

/** Receives one sub-line of the army (e.g. the archer line). */
export type LineSink = (bs: Battalion[], x0: number, z0: number, x1: number, z1: number) => void;

/**
 * Arrange a group of battalions as a classic battle line centred on (cx,cz) facing (fx,fz):
 * melee in front, archers behind, cavalry on the flanks, siege at the back.
 */
export function formArmy(world: World, group: Battalion[], cx: number, cz: number, fx: number, fz: number,
  maxWidth = 160, attack = false, sink?: LineSink) {
  if (!group.length) return;
  const fl = Math.hypot(fx, fz) || 1;
  fx /= fl; fz /= fl;
  const ux = -fz, uz = fx; // along the line, chosen so orderLine faces (fx,fz)
  const melee = group.filter((b) => b.type === UT.Pike || b.type === UT.Sword);
  const archers = group.filter((b) => b.type === UT.Archer);
  const cav = group.filter((b) => b.type === UT.Cav);
  const siege = group.filter((b) => b.type === UT.Siege);
  const lineLen = (bs: Battalion[], ranks: number) => {
    let s = 0;
    for (const b of bs) s += b.count * UNIT_STATS[b.type].spacing;
    return Math.max(12, Math.min(maxWidth, s / ranks));
  };
  /** Place a sub-line centred on (ox,oz); returns how deep it is (rows wrap when the line is full). */
  const line = (bs: Battalion[], ox: number, oz: number, len: number) => {
    if (!bs.length) return 0;
    const x0 = ox - ux * len / 2, z0 = oz - uz * len / 2, x1 = ox + ux * len / 2, z1 = oz + uz * len / 2;
    if (sink) sink(bs, x0, z0, x1, z1);
    else world.orderLine(bs, x0, z0, x1, z1, attack);
    let depth = 0;
    for (const p of planLine(bs, x0, z0, x1, z1)) depth = Math.max(depth, p.back);
    return depth;
  };
  const Lm = melee.length ? lineLen(melee, 5) : 0;
  const dm = line(melee, cx, cz, Lm);
  const offA = melee.length ? dm + 8 : 0;
  const da = line(archers, cx - fx * offA, cz - fz * offA, Math.max(lineLen(archers, 4), Lm * 0.8));
  const offS = offA + (archers.length ? da + 10 : 14);
  line(siege, cx - fx * offS, cz - fz * offS, lineLen(siege, 1) + 10);
  if (cav.length) {
    const half = Math.max(Lm, 30) / 2 + 20;
    const left = cav.filter((_, k) => k % 2 === 0), right = cav.filter((_, k) => k % 2 === 1);
    for (const [bs, side] of [[left, -1], [right, 1]] as [Battalion[], number][]) {
      if (!bs.length) continue;
      // flanks extend backwards if there's a lot of cavalry
      const L = Math.min(lineLen(bs, 4), Math.max(40, maxWidth * 0.3));
      line(bs, cx + ux * (half + L / 2 - 10) * side - fx * 4, cz + uz * (half + L / 2 - 10) * side - fz * 4, L);
    }
  }
}
export function centroid(bs: Battalion[]) {
  let x = 0, z = 0, n = 0;
  for (const b of bs) { x += b.cx * b.count; z += b.cz * b.count; n += b.count; }
  return n ? { x: x / n, z: z / n } : { x: 0, z: 0 };
}

/**
 * Battle line along a dragged segment (x0,z0)->(x1,z1), facing the segment's right-hand normal
 * (the same facing a plain line order uses). The melee line spans the drag; the rest is arranged around it.
 */
export function formArmyAlong(world: World, group: Battalion[], x0: number, z0: number, x1: number, z1: number,
  attack = false, sink?: LineSink) {
  const lx = x1 - x0, lz = z1 - z0, L = Math.hypot(lx, lz) || 1;
  const fx = lz / L, fz = -lx / L;
  formArmy(world, group, (x0 + x1) / 2, (z0 + z1) / 2, fx, fz, Math.max(20, L), attack, sink);
}

/** Where each battalion would stand for formArmyAlong, for previews. */
export function planArmyAlong(world: World, group: Battalion[], x0: number, z0: number, x1: number, z1: number) {
  const out: LinePlacement[] = [];
  formArmyAlong(world, group, x0, z0, x1, z1, false, (bs, a, b, c, d) => { out.push(...planLine(bs, a, b, c, d)); });
  return out;
}

/** True when a selection mixes roles (melee / ranged / cavalry / siege), so a smart battle line helps. */
export function isMixed(group: Battalion[]) {
  const roles = new Set(group.map((b) => (b.type === UT.Pike || b.type === UT.Sword ? 0 : b.type)));
  return roles.size > 1;
}