// Bundles the AI lab (src/lab/cli.ts + the sim) for Node with esbuild, then runs it.
// Usage: npm run lab -- <scenario> [options]   (npm run lab -- --help)
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const out = resolve('lab-out/.build/lab.mjs');
await build({
  entryPoints: ['src/lab/cli.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: out,
  logLevel: 'warning',
});
await import(pathToFileURL(out).href);
