// Fast-forward AI-vs-AI campaigns without a browser: node tools/realm.mjs [first seed] [last seed] [days] [-v]
import { Campaign } from './campaign';

const args = (globalThis as { realmArgs?: string[] }).realmArgs ?? [];
const from = Number(args[0] ?? 1), to = Number(args[1] ?? from), maxDays = Number(args[2] ?? 600), verbose = args[3] === '-v';
for (let seed = from; seed <= to; seed++) {
  const c = new Campaign({ seed, autoBlue: true }), log: string[] = [];
  const t0 = performance.now();
  let worst = 0, steps = 0, stepMs = 0, birth = 0, next = 60, last = 0, fought = 0, atk = 0, mapMs = 0, frames = 0;
  const sieges: string[] = [];
  const lens: number[] = [], how: Record<string, number> = {};
  while (c.winner < 0 && c.day < maxDays) {
    const n0 = c.battles.length, was = [...c.battles], a = performance.now();
    c.update(0.02, 0);
    const m = performance.now() - a;
    if (c.battles.length > n0) birth = Math.max(birth, m); else { mapMs += m; frames++; }
    const k = c.battles.length * 10, b = performance.now();
    c.update(0, 0.5);
    const ms = performance.now() - b;
    for (const s of was) if (s.battle.over) { lens.push(s.battle.sim.time); how[s.battle.reason] = (how[s.battle.reason] ?? 0) + 1; if (s.battle.winner !== s.battle.defender) atk++; if (s.battle.sim.ring) { const w = s.battle.sim.ring; sieges.push(`${s.battle.sim.time.toFixed(0)}s${s.battle.winner !== s.battle.defender ? 'A' : 'D'}${w.breaches}`); } }
    if (k) { steps += k; stepMs += ms; worst = Math.max(worst, ms / k); }
    if (verbose) for (const e of c.events) log.push(`  d${e.day.toFixed(0)} ${e.text}`);
    c.events.length = 0;
    if (c.day > next) {
      next += 60;
      const f = (q: number) => `${c.townsOf(q).length}t ${c.armiesOf(q).length}a ${c.armiesOf(q).reduce((s, x) => s + x.men, 0)}m ${Math.round(c.gold[q])}g (${c.income(q).toFixed(0)}/day) ${Math.round(c.townsOf(q).reduce((s, t) => s + t.pop, 0))}p, battalions ${c.strength(q).n} of ${c.strength(q).most}, muster ${c.townsOf(q).reduce((s, t) => s + t.muster.length, 0)}`;
      log.push(`   day ${Math.round(c.day)}: blue ${f(0)} | red ${f(1)} | fought ${c.fought}`);
    }
    if (c.fought !== fought) { fought = c.fought; last = c.day; }
  }
  lens.sort((p, q) => p - q);
  log.push(`seed ${seed}: winner ${c.winner} day ${c.day.toFixed(0)}, ${c.fought} battles (attacker won ${atk}), last on day ${last.toFixed(0)}; battle seconds min ${lens[0]?.toFixed(0)} med ${lens[lens.length >> 1]?.toFixed(0)} max ${lens[lens.length - 1]?.toFixed(0)}; ${JSON.stringify(how)}`);
  log.push(`   ${(stepMs / steps).toFixed(3)} ms/battle tick avg, ${worst.toFixed(2)} worst; map update ${(mapMs / frames).toFixed(3)} ms; battle birth ${birth.toFixed(0)} ms; run ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  log.push(`   sieges (seconds, Attacker/Defender won, breaches): ${sieges.join(' ')}; walled towns ${c.towns.filter((t) => t.walls).length}, towns ${c.towns.map((t) => `${t.stageName} ${Math.round(t.pop)}p ${Math.floor(t.works)}w ${t.towers}t ${Math.round(t.wall * 100)}%`).join(', ')}`);
  console.log(log.join('\n'));
}
