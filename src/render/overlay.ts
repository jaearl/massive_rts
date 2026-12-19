import * as THREE from 'three';

/** Immediate-mode line drawing for order previews and formation lines. Rebuilt every frame. */
export class LineBatch {
  readonly mesh: THREE.LineSegments;
  private pos: Float32Array;
  private col: Float32Array;
  private n = 0;
  private c = new THREE.Color();

  constructor(private heightAt: (x: number, z: number) => number, private max = 20000, private lift = 0.6) {
    this.pos = new Float32Array(max * 6);
    this.col = new Float32Array(max * 6);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    this.mesh = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.9 }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
  }

  begin() { this.n = 0; }

  seg(x0: number, z0: number, x1: number, z1: number, color: number) {
    // subdivide so lines hug the terrain
    const len = Math.hypot(x1 - x0, z1 - z0);
    const steps = Math.max(1, Math.min(40, Math.ceil(len / 4)));
    this.c.setHex(color);
    let px = x0, pz = z0, py = this.heightAt(x0, z0) + this.lift;
    for (let s = 1; s <= steps; s++) {
      if (this.n >= this.max) return;
      const t = s / steps;
      const x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t, y = this.heightAt(x, z) + this.lift;
      const o = this.n * 6;
      this.pos[o] = px; this.pos[o + 1] = py; this.pos[o + 2] = pz;
      this.pos[o + 3] = x; this.pos[o + 4] = y; this.pos[o + 5] = z;
      for (let k = 0; k < 2; k++) { this.col[o + k * 3] = this.c.r; this.col[o + k * 3 + 1] = this.c.g; this.col[o + k * 3 + 2] = this.c.b; }
      this.n++;
      px = x; py = y; pz = z;
    }
  }

  /** Formation footprint: front edge centred on (x,z), extending `depth` behind along -facing. */
  footprint(x: number, z: number, fx: number, fz: number, width: number, depth: number, color: number) {
    const rx = -fz, rz = fx, hw = width / 2;
    const ax = x - rx * hw, az = z - rz * hw, bx = x + rx * hw, bz = z + rz * hw;
    const cx = bx - fx * depth, cz = bz - fz * depth, dx = ax - fx * depth, dz = az - fz * depth;
    this.seg(ax, az, bx, bz, color);
    this.seg(bx, bz, cx, cz, color);
    this.seg(cx, cz, dx, dz, color);
    this.seg(dx, dz, ax, az, color);
    // facing tick
    this.seg(x, z, x + fx * 3, z + fz * 3, color);
  }

  arrow(x0: number, z0: number, x1: number, z1: number, color: number, head = 6) {
    this.seg(x0, z0, x1, z1, color);
    const l = Math.hypot(x1 - x0, z1 - z0) || 1;
    const ux = (x1 - x0) / l, uz = (z1 - z0) / l;
    this.seg(x1, z1, x1 - ux * head - uz * head * 0.6, z1 - uz * head + ux * head * 0.6, color);
    this.seg(x1, z1, x1 - ux * head + uz * head * 0.6, z1 - uz * head - ux * head * 0.6, color);
  }

  circle(x: number, z: number, r: number, color: number, seg = 24) {
    for (let k = 0; k < seg; k++) {
      const a0 = (k / seg) * Math.PI * 2, a1 = ((k + 1) / seg) * Math.PI * 2;
      this.seg(x + Math.cos(a0) * r, z + Math.sin(a0) * r, x + Math.cos(a1) * r, z + Math.sin(a1) * r, color);
    }
  }

  end() {
    const g = this.mesh.geometry;
    g.setDrawRange(0, this.n * 2);
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
  }
}
