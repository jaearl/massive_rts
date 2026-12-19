import { TICK } from '../core/config';

export interface Ticker { update(dt: number): void; }

/** Fixed-step simulation with interpolated rendering. P pauses, +/- change game speed. */
export function startLoop(world: { step(): void }, tickers: Ticker[], onFrame: (dt: number, alpha: number, speed: number) => void) {
  let acc = 0, last = performance.now(), speed = 1, paused = false;
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    if (e.key === 'p' || e.key === 'P') paused = !paused;
    if (e.key === '=' || e.key === '+') speed = Math.min(4, speed * 2);
    if (e.key === '-' || e.key === '_') speed = Math.max(0.25, speed / 2);
  });
  const frame = () => {
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!paused) acc += dt * speed;
    let steps = 0;
    while (acc >= TICK) {
      world.step();
      for (const t of tickers) t.update(TICK);
      acc -= TICK;
      if (++steps >= 8) { acc = 0; break; }
    }
    onFrame(dt, acc / TICK, paused ? 0 : speed);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
