// Plays One World with both sides under the computer and no graphics, to see how games go and what a tick costs.
//   npx esbuild src/campaign/oneworld/headless.ts --bundle --platform=node --format=esm --banner:js="globalThis.RTS_MAP_SIZE=3600;" --outfile=lab-out/oneworld.mjs
//   node lab-out/oneworld.mjs <games> <minutes>
import { Rival } from './rival';
import { OneWorld } from './world';

declare const process: { argv: string[] };
const games = Number(process.argv[2] ?? 1), minutes = Number(process.argv[3] ?? 60);
for (let g = 0; g < games; g++) {
  const w = new OneWorld();
  w.cautious = [true, true, false];
  let s = 7919 * (g + 1);
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const ais = [new Rival(w, 0), new Rival(w, 1)];
  // a small nudge so that mirrored games differ
  for (const b of w.sim.batList) b.count -= Math.floor(rnd() * 14);
  let worst = 0, sum = 0, n = 0, seen = 0, marks = 0, most = 0, over = 0;
  while (w.winner < 0 && w.time < minutes * 60) {
    const t0 = performance.now();
    w.step(); for (const a of ais) a.update();
    const d = performance.now() - t0;
    w.sim.events.length = 0;
    sum += d; n++; worst = Math.max(worst, d); if (d > 8) over++;
    if (games === 1) for (const a of w.alerts) if (a.id > seen) { seen = a.id; console.log(`${(a.time / 60).toFixed(1)}m ${a.text}`); }
    if (w.time < marks) continue;
    marks += 120;
    most = Math.max(most, w.sim.unitCount);
    if (games === 1) console.log(`== ${(w.time / 60).toFixed(0)}m towns ${[0, 1, 2].map((t) => w.towns.filter((q) => q.owner === t).length)} men ${[0, 1, 2].map((t) => w.men(t))} armies ${w.field(0).length}/${w.field(1).length} gold ${w.gold.map((q) => q | 0)} plans ${ais.map((a) => a.plan)} bats ${w.sim.batList.length}`);
  }
  console.log(`game ${g}: winner ${w.winner} at ${(w.time / 60).toFixed(1)} min, towns ${[0, 1, 2].map((t) => w.towns.filter((q) => q.owner === t).length)}, most men ${most}, tick ${(sum / n).toFixed(3)} ms avg, ${worst.toFixed(1)} ms worst, ${over} over 8 ms`);
}
