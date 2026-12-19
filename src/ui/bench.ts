import { AIController, levelParams } from '../core/ai';
import type { Game } from '../core/game';
import type { Scene3D } from '../render/scene3d';
import type { RTSCamera } from './camera';

/**
 * Shared frame-time benchmark, used from the browser console (or a browser tool) to compare looks fairly.
 *   await benchPrepare()  -> fast-forwards a Hard-vs-Hard match; call again until it returns done: true
 *   await benchMeasure()  -> GPU ms (timer query), render CPU ms, fps and soldier counts at fixed camera views
 * benchPrepare() works in slices of about 20 s of wall time so a single call never blocks for long.
 */
export function installBench(game: Game, enemyAI: AIController, view: Scene3D, cam: RTSCamera) {
  const w = game.sim;
  let mine: AIController | null = null;
  const W = window as any;
  W.benchPrepare = async (target = 780, sliceMs = 20000) => {
    if (!mine) {
      mine = new AIController(w, 0, 1, levelParams('hard'));
      setInterval(() => mine!.update(0.05), 50);
    }
    const t0 = performance.now();
    while (w.time < target && performance.now() - t0 < sliceMs) {
      for (let s = 0; s < 40; s++) {
        for (let i = 0; i < 10; i++) { game.step(); mine.update(0.05); enemyAI.update(0.05); }
        (view as any).fx?.update(0.016, cam);
        game.view.deaths.length = 0;
      }
    }
    return { time: Math.round(w.time), done: w.time >= target, soldiers: game.view.count };
  };
  W.benchMeasure = async () => {
    const gl = view.renderer.getContext() as WebGL2RenderingContext;
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const r = view.renderer, orig = r.render.bind(r);
    const qs: WebGLQuery[] = [];
    let cpu = 0, frames = 0;
    r.render = (s, c) => {
      const t = performance.now();
      let q: WebGLQuery | null = null;
      if (ext) { q = gl.createQuery()!; gl.beginQuery(ext.TIME_ELAPSED_EXT, q); }
      orig(s, c);
      if (ext && q) { gl.endQuery(ext.TIME_ELAPSED_EXT); qs.push(q); }
      cpu += performance.now() - t; frames++;
    };
    const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
    const fight = w.batList.find((b) => b.count && b.melee >= 0) ?? w.batList.find((b) => b.count);
    const views: [string, () => void][] = [
      ['default 190', () => { cam.dist = 190; cam.pitch = 0.95; if (fight) cam.lookAt(fight.ax, fight.az); }],
      ['close 60', () => { cam.dist = 60; cam.pitch = 0.7; }],
      ['far 330', () => { cam.dist = 330; cam.pitch = 0.95; }],
      ['low 300', () => { cam.dist = 300; cam.pitch = 0.6; cam.lookAt(0, 0); }],
    ];
    const out: Record<string, unknown> = { size: `${innerWidth}x${innerHeight}`, soldiers: game.view.count, timerQuery: !!ext };
    for (const [label, set] of views) {
      set();
      await sleep(700);
      qs.length = 0; cpu = 0; frames = 0;
      const s0 = performance.now();
      await sleep(1500);
      const el = performance.now() - s0, n = qs.length, f = frames, c = cpu;
      await sleep(300);
      let sum = 0, k = 0;
      for (const q of qs.slice(0, n)) {
        if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) { sum += gl.getQueryParameter(q, gl.QUERY_RESULT); k++; }
        gl.deleteQuery(q);
      }
      out[label] = { gpuMs: k ? +(sum / k / 1e6).toFixed(2) : null, renderCpuMs: +(c / Math.max(1, f)).toFixed(2), fps: Math.round(f / el * 1000),
        tris: r.info.render.triangles, calls: r.info.render.calls };
    }
    r.render = orig;
    return out;
  };
}
