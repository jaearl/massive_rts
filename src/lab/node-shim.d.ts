// Just the Node APIs the lab CLI uses (the project has no @types/node).
declare module 'node:fs' {
  export function mkdirSync(path: string, opts?: { recursive?: boolean }): void;
  export function writeFileSync(path: string, data: string): void;
}
declare module 'node:os' { export function cpus(): unknown[]; }
declare module 'node:url' { export function fileURLToPath(url: string | URL): string; }
declare module 'node:worker_threads' {
  interface Port { on(ev: 'message', fn: (msg: any) => void): void; postMessage(msg: unknown): void; }
  export class Worker {
    constructor(file: string);
    once(ev: 'message', fn: (msg: any) => void): void;
    on(ev: 'error', fn: (e: unknown) => void): void;
    postMessage(msg: unknown): void;
    terminate(): void;
  }
  export const isMainThread: boolean;
  export const parentPort: Port | null;
}
declare const process: { argv: string[]; exit(code: number): never };
