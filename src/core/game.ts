import { TICK } from './config';
import { NetMeter } from './net';
import { Sim, SimOptions } from './sim';
import { Soldiers } from './soldiers';

/**
 * One local match: the authoritative battalion simulation (what a server would run) plus this
 * machine's visual soldiers. In multiplayer, `sim` would live on the server and the client would
 * apply received snapshots/events to its own copy instead of stepping it.
 */
export class Game {
  readonly sim: Sim;
  readonly view: Soldiers;
  readonly net = new NetMeter();

  constructor(opts: SimOptions) {
    this.sim = new Sim(opts);
    this.view = new Soldiers(this.sim);
  }

  step() {
    const sim = this.sim;
    sim.step();
    this.net.record(sim, sim.events, TICK);
    this.view.applyEvents(sim.events);
    sim.events.length = 0;
    this.view.update(TICK);
  }
}
