// Bundles the headless campaign (src/campaign/realm/cli.ts) for Node and runs AI-vs-AI games:
// node tools/realm.mjs [first seed] [last seed] [days] [-v]
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

globalThis.RTS_MAP_SIZE = 640;
globalThis.realmArgs = process.argv.slice(2);
const out = resolve(`lab-out/.build/realm-${process.pid}.mjs`);
await build({ entryPoints: ['src/campaign/realm/cli.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node20', outfile: out, logLevel: 'warning' });
await import(pathToFileURL(out).href);
