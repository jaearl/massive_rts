// AI lab command line: runs scenarios headless in parallel and compares AI parameter variants.
// Built and started by tools/lab.mjs (`npm run lab -- ...`). See README "AI lab".

import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { AIParams, AI_LEVELS, DEFAULT_AI, levelParams } from '../core/ai';
import { Result, RunSpec, runSpec } from './run';
import { SCENARIOS } from './scenarios';

const HELP = `AI lab: run scenarios headless and compare AI variants.

  npm run lab -- <scenario> [options]
  npm run lab -- list                      scenarios, their options and every AI param

Options
  --seeds 1-8 | 1,4,9     seeds to run (default 1-6)
  --opt army=40,def=12    scenario options (see list)
  --a k=v,...             AI params for variant A (the focus team; default: current defaults)
                          @easy / @normal / @hard / @brutal pull in a skill level
  --b k=v,...             also run variant B and compare it with A seed by seed
  --vs                    head to head: A on one side, B on the other, sides swapped per seed
  --duration 300          cut-off in game seconds
  --trace                 print each run's AI decisions
  --replay                save replays to lab-out/ (open in the viewer: /lab.html?replay=...)
  --json out.json         save all results (no frames)
  --jobs N                worker threads (default: cores - 1)
  --quiet                 summary only

Examples
  npm run lab -- siege --seeds 1-8
  npm run lab -- siege --b siegeEdge=1.2,siegeRing=40
  npm run lab -- field --vs --b flank=0 --seeds 1-10
  npm run lab -- defend --a recall=1.5 --trace --seeds 3
`;

/** Columns shown per scenario (metric keys from run.ts). */
const COLS: Record<string, string[]> = {
  siege: ['keepTime', 'assaultAt', 'sieges', 'maxCover', 'cover', 'lossFrac0', 'lossFrac1', 'idle0', 'retreats'],
  field: ['time', 'lossFrac0', 'lossFrac1', 'idle0', 'idle1', 'retreats', 'pushes'],
  defend: ['keepHp', 'lossFrac0', 'lossFrac1', 'idle1', 'retreats', 'time'],
  match: ['winner', 'time', 'endStr0', 'endStr1', 'sieges', 'retreats'],
};

function parseKV(s: string | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  if (!s) return out;
  for (const part of s.split(',')) {
    if (!part.trim()) continue;
    const [k, v] = part.split('=');
    const n = v === undefined || v === 'true' ? 1 : v === 'false' ? 0 : Number(v);
    if (!Number.isFinite(n)) throw new Error(`bad value in '${part}'`);
    out[k.trim()] = n;
  }
  return out;
}

/** AI params from 'k=v,...', where '@level' pulls in a skill level's preset. */
function parseParams(s: string | undefined): Partial<AIParams> {
  let out: Partial<AIParams> = {};
  const rest: string[] = [];
  for (const part of (s ?? '').split(',')) {
    if (part.trim().startsWith('@')) out = { ...out, ...levelParams(part.trim().slice(1)) };
    else rest.push(part);
  }
  const p = parseKV(rest.join(','));
  for (const k of Object.keys(p)) if (!(k in DEFAULT_AI)) throw new Error(`unknown AI param '${k}' (npm run lab -- list)`);
  return { ...out, ...(p as Partial<AIParams>) };
}

function parseSeeds(s: string) {
  const out: number[] = [];
  for (const part of s.split(',')) {
    const m = part.match(/^(\d+)-(\d+)$/);
    if (m) for (let i = +m[1]; i <= +m[2]; i++) out.push(i);
    else if (part.trim()) out.push(+part);
  }
  return out;
}

function parseArgs(argv: string[]) {
  const a: Record<string, string | boolean> = {};
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x.startsWith('--')) {
      const k = x.slice(2);
      const nx = argv[i + 1];
      if (['vs', 'trace', 'replay', 'quiet', 'help'].includes(k)) a[k] = true;
      else { a[k] = nx ?? ''; i++; }
    } else pos.push(x);
  }
  return { a, pos };
}

const pad = (s: string | number, n: number) => String(s).padEnd(n);
const fmt = (v: number | undefined) => (v === undefined ? '-' : Number.isInteger(v) ? String(v) : v.toFixed(2));
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2))); };

/** Run jobs on a pool of worker threads (results come back in job order). */
async function runAll(specs: RunSpec[], jobs: number, onDone: (r: Result, i: number) => void) {
  const results: Result[] = new Array(specs.length);
  if (jobs <= 1) {
    specs.forEach((s, i) => { results[i] = runSpec(s); onDone(results[i], i); });
    return results;
  }
  let next = 0;
  const file = fileURLToPath(import.meta.url);
  await Promise.all(Array.from({ length: Math.min(jobs, specs.length) }, () => new Promise<void>((resolve, reject) => {
    const wk = new Worker(file);
    const feed = () => {
      if (next >= specs.length) { wk.terminate(); resolve(); return; }
      const i = next++;
      wk.once('message', (r: Result) => { results[i] = r; onDone(r, i); feed(); });
      wk.postMessage(specs[i]);
    };
    wk.on('error', reject);
    feed();
  })));
  return results;
}

async function main(argv: string[]) {
  const { a, pos } = parseArgs(argv);
  const name = pos[0];
  if (!name || a.help) { console.log(HELP); return; }
  if (name === 'list') {
    for (const sc of Object.values(SCENARIOS)) {
      console.log(`${sc.name}  (${sc.duration}s, focus team ${sc.focus})\n  ${sc.about}\n  options: ${Object.entries(sc.opts).map(([k, v]) => `${k}=${v}`).join(' ') || '-'}  (all: pop, start, econ)\n  score: ${sc.score.about}\n`);
    }
    console.log('AI params (defaults):');
    for (const [k, v] of Object.entries(DEFAULT_AI)) console.log(`  ${pad(k, 16)} ${v}`);
    console.log('\nSkill levels (use as --a @hard or --b @easy,think=3):');
    for (const [k, L] of Object.entries(AI_LEVELS)) console.log(`  @${pad(k, 8)} ${L.about}  ${JSON.stringify(L.p)}`);
    return;
  }
  const sc = SCENARIOS[name];
  if (!sc) throw new Error(`unknown scenario '${name}' (try: npm run lab -- list)`);
  const seeds = parseSeeds((a.seeds as string) || '1-6');
  const opts = parseKV(a.opt as string);
  for (const k of Object.keys(opts)) if (!(k in sc.opts) && !['pop', 'start', 'econ'].includes(k)) throw new Error(`unknown option '${k}' for ${name}`);
  const A = parseParams(a.a as string);
  const B = a.b !== undefined ? parseParams(a.b as string) : null;
  const vs = !!a.vs;
  if (vs && !B) throw new Error('--vs needs --b');
  const duration = a.duration ? Number(a.duration) : undefined;
  const frameEvery = a.replay ? 0.5 : 0;
  const jobs = a.jobs ? Number(a.jobs) : Math.max(1, cpus().length - 1);

  const specs: RunSpec[] = [];
  for (const seed of seeds) {
    if (vs) {
      specs.push({ scenario: name, seed, opts, ai: [A, B!], duration, frameEvery, label: 'A|B' });
      specs.push({ scenario: name, seed, opts, ai: [B!, A], duration, frameEvery, label: 'B|A' });
    } else {
      const ai = (p: Partial<AIParams>) => { const x: Partial<AIParams>[] = [{}, {}]; x[sc.focus] = p; return x; };
      specs.push({ scenario: name, seed, opts, ai: ai(A), duration, frameEvery, label: 'A' });
      if (B) specs.push({ scenario: name, seed, opts, ai: ai(B), duration, frameEvery, label: 'B' });
    }
  }
  const cols = COLS[name] ?? [];
  console.log(`${name}: ${specs.length} runs on ${Math.min(jobs, specs.length)} threads${Object.keys(opts).length ? '  opts ' + JSON.stringify(opts) : ''}`);
  if (Object.keys(A).length) console.log(`  A = ${JSON.stringify(A)}`);
  if (B) console.log(`  B = ${JSON.stringify(B)}`);
  if (vs) console.log('  (head to head: score is from A\'s side)');
  if (!a.quiet) console.log('\n' + pad('run', 6) + pad('seed', 5) + pad('score', 7) + pad('outcome', 26) + cols.map((c) => pad(c, 10)).join('') + 'ms');
  const t0 = Date.now();
  const outDir = 'lab-out';
  const results = await runAll(specs, jobs, (r) => {
    if (a.replay) {
      mkdirSync(outDir, { recursive: true });
      const f = `${outDir}/${name}-${r.spec.label!.replace('|', '')}-s${r.spec.seed}.json`;
      writeFileSync(f, JSON.stringify(r));
      r.frames = undefined;
      (r as Result & { file?: string }).file = f;
    }
    if (a.quiet) return;
    const sA = scoreFor(r);
    console.log(pad(r.spec.label!, 6) + pad(r.spec.seed, 5) + pad(fmt(sA), 7) + pad(r.outcome.slice(0, 25), 26)
      + cols.map((c) => pad(fmt(r.metrics[c]), 10)).join('') + `${r.ms} (max tick ${r.maxTickMs})`);
  });
  // summaries
  console.log('');
  const labels = [...new Set(specs.map((s) => s.label!))];
  if (vs) {
    const s = results.map(scoreFor);
    const wins = s.filter((x) => x > 0).length, losses = s.filter((x) => x < 0).length;
    console.log(`A vs B: mean score ${mean(s).toFixed(1)} ± ${sd(s).toFixed(1)}   A ahead in ${wins}, behind in ${losses} of ${s.length}`);
  } else {
    for (const L of labels) {
      const rs = results.filter((r) => r.spec.label === L);
      const s = rs.map((r) => r.score);
      const avg = cols.map((c) => `${c} ${fmt(Math.round(mean(rs.map((r) => r.metrics[c] ?? 0)) * 100) / 100)}`).join('  ');
      console.log(`${L}: score ${mean(s).toFixed(1)} ± ${sd(s).toFixed(1)}   ${avg}`);
    }
    if (B) {
      const d: number[] = [];
      for (const seed of seeds) {
        const ra = results.find((r) => r.spec.seed === seed && r.spec.label === 'A')!;
        const rb = results.find((r) => r.spec.seed === seed && r.spec.label === 'B')!;
        d.push(rb.score - ra.score);
      }
      const better = d.filter((x) => x > 0.5).length, worse = d.filter((x) => x < -0.5).length;
      console.log(`B - A: ${mean(d) >= 0 ? '+' : ''}${mean(d).toFixed(1)} per seed (± ${(sd(d) / Math.sqrt(d.length)).toFixed(1)} s.e.)   B better on ${better}, worse on ${worse}, same on ${d.length - better - worse} seeds`);
    }
  }
  console.log(`score = ${sc.score.about}`);
  console.log(`${((Date.now() - t0) / 1000).toFixed(1)} s wall clock`);
  if (a.trace) {
    for (const r of results) {
      console.log(`\n--- trace ${r.spec.label} seed ${r.spec.seed}: ${r.outcome} at ${r.time}s`);
      for (const e of r.trace) console.log(`  ${pad(e.t.toFixed(1), 7)} T${e.team} ${pad(e.kind, 8)} ${e.msg}`);
    }
  }
  if (a.replay) {
    console.log('\nReplays (with `npm run dev` running):');
    for (const r of results) console.log(`  http://localhost:5173/lab.html?replay=/${(r as Result & { file?: string }).file}`);
  }
  if (a.json) {
    writeFileSync(a.json as string, JSON.stringify(results.map((r) => ({ ...r, frames: undefined, samples: undefined })), null, 1));
    console.log(`results written to ${a.json}`);
  }
}

/** Score from variant A's point of view (in --vs runs A may be on team 1). */
function scoreFor(r: Result) {
  return r.spec.label === 'B|A' ? -r.score : r.score;
}

if (isMainThread) {
  main(process.argv.slice(2)).catch((e) => { console.error(String(e?.message ?? e)); process.exit(1); });
} else {
  parentPort!.on('message', (spec: RunSpec) => {
    const r = runSpec(spec);
    parentPort!.postMessage(r);
  });
}
