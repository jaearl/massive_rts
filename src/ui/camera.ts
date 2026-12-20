import * as THREE from 'three';
import { HALF } from '../core/config';

/** Classic RTS camera: WASD/arrows to pan, wheel to zoom, Q/E or middle-drag to rotate. */
export class RTSCamera {
  x: number;
  z: number;
  dist = 150;
  yaw: number;
  pitch = 0.95;
  private keys = new Set<string>();
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  minDist = 25;
  maxDist = 800;

  constructor(private cam: THREE.PerspectiveCamera, dom: HTMLElement, x: number, z: number, yaw: number,
    private heightAt: (x: number, z: number) => number) {
    this.x = x; this.z = z; this.yaw = yaw;
    window.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      this.keys.add(e.key.toLowerCase());
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));
    window.addEventListener('blur', () => this.keys.clear());
    dom.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.dist = Math.max(this.minDist, Math.min(this.maxDist, this.dist * Math.pow(1.0015, e.deltaY)));
    }, { passive: false });
    dom.addEventListener('mousedown', (e) => {
      if (e.button === 1) { this.dragging = true; this.lastX = e.clientX; this.lastY = e.clientY; e.preventDefault(); }
    });
    window.addEventListener('mouseup', (e) => { if (e.button === 1) this.dragging = false; });
    window.addEventListener('mousemove', (e) => {
      if (!this.dragging) return;
      this.yaw -= (e.clientX - this.lastX) * 0.006;
      this.pitch = Math.max(0.45, Math.min(1.45, this.pitch + (e.clientY - this.lastY) * 0.004));
      this.lastX = e.clientX; this.lastY = e.clientY;
    });
  }

  lookAt(x: number, z: number) { this.x = x; this.z = z; }

  /** Push from the edge of the screen (set by the battle controls). */
  edge: (() => { x: number; z: number }) | null = null;

  update(dt: number) {
    const k = this.keys;
    let mx = 0, mz = 0;
    if (k.has('w') || k.has('arrowup')) mz -= 1;
    if (k.has('s') || k.has('arrowdown')) mz += 1;
    if (k.has('a') && !k.has('control') || k.has('arrowleft')) mx -= 1;
    if (k.has('d') || k.has('arrowright')) mx += 1;
    const e = this.edge?.();
    if (e) { mx += e.x; mz += e.z; }
    if (k.has('q')) this.yaw += dt * 1.6;
    if (k.has('e')) this.yaw -= dt * 1.6;
    const speed = this.dist * 1.1 * dt * (k.has('shift') ? 2.2 : 1);
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    // forward on screen = -(sin,cos) of yaw
    this.x += (mx * c + mz * s) * speed;
    this.z += (-mx * s + mz * c) * speed;
    this.x = Math.max(-HALF, Math.min(HALF, this.x));
    this.z = Math.max(-HALF, Math.min(HALF, this.z));
    const gy = Math.max(0, this.heightAt(this.x, this.z));
    const hd = Math.cos(this.pitch) * this.dist;
    this.cam.position.set(this.x + s * hd, gy + Math.sin(this.pitch) * this.dist, this.z + c * hd);
    this.cam.lookAt(this.x, gy, this.z);
  }

  /** Ground-plane corners of the view (approx) for the minimap. */
  forward() { return { x: -Math.sin(this.yaw), z: -Math.cos(this.yaw) }; }
}
