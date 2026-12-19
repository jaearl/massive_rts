// One camera from a soldier's shoulder to the whole realm: smooth wheel zoom towards the cursor, a tilt that turns
// to map view with height, and flights to places the news mentions.
import type * as THREE from 'three';
import { HALF } from '../../core/config';
import { RTSCamera } from '../../ui/camera';

export class WorldCamera extends RTSCamera {
  private want: number;
  /** World point that stays under the cursor while zooming. */
  private hold: { x: number; z: number } | null = null;
  private fly: { x: number; z: number; d: number; x0: number; z0: number; d0: number; t: number; T: number } | null = null;
  /** Moving thing the camera keeps in view. */
  follow: (() => { x: number; z: number } | null) | null = null;

  constructor(cam: THREE.PerspectiveCamera, dom: HTMLElement, x: number, z: number, heightAt: (x: number, z: number) => number,
    pick: (x: number, y: number) => { x: number; z: number } | null) {
    super(cam, dom, x, z, 0, heightAt);
    this.minDist = 22; this.maxDist = 4300;
    this.want = this.dist;
    // runs before the base camera's own wheel handler and replaces it
    dom.addEventListener('wheel', (e) => {
      e.preventDefault(); e.stopImmediatePropagation();
      this.fly = null;
      this.want = Math.max(this.minDist, Math.min(this.maxDist, this.want * Math.pow(1.0017, Math.max(-400, Math.min(400, e.deltaY)))));
      this.hold = pick(e.clientX, e.clientY);
    }, { passive: false, capture: true });
    window.addEventListener('keydown', (e) => { if (/^(w|a|s|d|arrow\w+)$/i.test(e.key)) { this.fly = null; this.hold = null; this.follow = null; } });
  }

  /** Glide to a place; long trips swing up for an overview on the way. */
  flyTo(x: number, z: number, dist = this.dist) {
    const far = Math.hypot(x - this.x, z - this.z);
    this.hold = null;
    this.follow = null;
    this.want = dist;
    this.fly = { x, z, d: dist, x0: this.x, z0: this.z, d0: this.dist, t: 0, T: 0.55 + Math.min(0.9, far / 2600) };
  }

  setDist(d: number) { this.dist = this.want = d; this.hold = this.fly = null; }

  update(dt: number) {
    const f = this.fly;
    if (f) {
      f.t = Math.min(1, f.t + dt / f.T);
      const k = f.t * f.t * (3 - 2 * f.t);
      this.x = f.x0 + (f.x - f.x0) * k; this.z = f.z0 + (f.z - f.z0) * k;
      const lift = Math.max(0, Math.hypot(f.x - f.x0, f.z - f.z0) * 0.5 - Math.max(f.d, f.d0)) * Math.sin(Math.PI * k);
      this.dist = Math.exp(Math.log(f.d0) + (Math.log(f.d) - Math.log(f.d0)) * k) + lift;
      if (f.t >= 1) this.fly = null;
    } else {
      const p = this.follow?.();
      if (p) { const k = 1 - Math.exp(-dt * 3); this.x += (p.x - this.x) * k; this.z += (p.z - this.z) * k; }
      const old = this.dist;
      this.dist = Math.abs(this.want - old) < old * 0.0005 ? this.want : old + (this.want - old) * (1 - Math.exp(-dt * 10));
      if (this.hold && this.dist !== old) {
        const r = this.dist / old;
        this.x = this.hold.x + (this.x - this.hold.x) * r; this.z = this.hold.z + (this.z - this.hold.z) * r;
      }
    }
    // the whole realm is in sight from the top: drift to its middle instead of showing empty table
    const room = HALF * Math.min(1, Math.max(0, (this.maxDist * 0.95 - this.dist) / (this.maxDist * 0.6)));
    this.x = Math.max(-room, Math.min(room, this.x)); this.z = Math.max(-room, Math.min(room, this.z));
    // look down more steeply from high up
    const own = this.pitch, t = Math.min(1, Math.max(0, (this.dist - 450) / 1300));
    this.pitch = own + (1.42 - own) * t * t * (3 - 2 * t) * (own < 1.42 ? 1 : 0);
    super.update(dt);
    this.pitch = own;
  }
}
