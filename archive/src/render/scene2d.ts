import * as THREE from 'three';
import { BT, BUILDING_TYPE_COUNT, HALF, TEAM_COLORS, TICK, UNIT_TYPE_COUNT, UT } from '../core/config';
import type { Game } from '../core/game';
import type { Sim } from '../core/sim';
import type { Soldiers } from '../core/soldiers';

/**
 * Top-down 2D view: a painted terrain texture plus flat instanced glyphs.
 * Cheapest possible renderer, meant for very large unit counts.
 */
export class Scene2D {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.OrthographicCamera;
  readonly overlay = new THREE.Group();
  x: number;
  z: number;
  zoom = 1; // world units per pixel
  private units: THREE.InstancedMesh[] = [];
  private blds: THREE.InstancedMesh[] = [];
  private shots: THREE.InstancedMesh;
  private corpses: THREE.InstancedMesh;
  private corpseData = new Float32Array(4000 * 4).fill(-1);
  private corpseHead = 0;
  private villageDisks: THREE.Mesh[] = [];
  private teamCol = TEAM_COLORS.map((c) => new THREE.Color(c));
  private teamSel = TEAM_COLORS.map((c) => new THREE.Color(c).lerp(new THREE.Color(1, 1, 0.8), 0.5));
  private time = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3();
  private p = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);
  heightAt = (_x: number, _z: number) => 0;

  private sim: Sim;
  private view: Soldiers;

  constructor(game: Game, private container: HTMLElement, x: number, z: number) {
    this.sim = game.sim;
    this.view = game.view;
    const world = game.sim;
    this.x = x; this.z = z;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    container.appendChild(this.renderer.domElement);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100);
    this.camera.position.set(0, 50, 0);
    this.camera.up.set(0, 0, -1);
    this.camera.lookAt(0, 0, 0);
    this.scene.background = new THREE.Color(0x2f5d78);

    this.scene.add(this.terrainPlane());
    // glyphs per unit type (forward = +z)
    const shape = (pts: number[][]) => {
      const s = new THREE.Shape();
      s.moveTo(pts[0][0], pts[0][1]);
      for (const p of pts.slice(1)) s.lineTo(p[0], p[1]);
      return new THREE.ShapeGeometry(s).rotateX(Math.PI / 2);
    };
    const glyphs = [
      shape([[-0.35, -0.45], [0.35, -0.45], [0.35, 0.2], [0.08, 0.2], [0.08, 1.6], [-0.08, 1.6], [-0.08, 0.2], [-0.35, 0.2]]), // pike
      shape([[-0.45, -0.45], [0.45, -0.45], [0.45, 0.45], [-0.45, 0.45]]), // sword
      shape([[0, 0.6], [0.45, -0.45], [-0.45, -0.45]]), // archer
      shape([[0, 1.1], [0.55, 0], [0.4, -0.9], [-0.4, -0.9], [-0.55, 0]]), // cav
      shape([[-1.0, -1.2], [1.0, -1.2], [1.0, 1.2], [0.25, 1.2], [0.25, 0.6], [-0.25, 0.6], [-0.25, 1.2], [-1.0, 1.2]]), // siege
    ];
    const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
      const cap = Math.ceil(game.view.max * (ty === UT.Siege ? 0.2 : 0.75));
      const m = new THREE.InstancedMesh(glyphs[ty], mat, cap);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      m.frustumCulled = false; m.count = 0; m.position.y = 2;
      this.units.push(m);
      this.scene.add(m);
    }
    const bldMat = new THREE.MeshBasicMaterial();
    for (let bt = 0; bt < BUILDING_TYPE_COUNT; bt++) {
      const r = bt === BT.Keep ? 6 : bt === BT.Tower ? 2.4 : bt === BT.Farm ? 4 : 4;
      const geo = bt === BT.Tower ? new THREE.CircleGeometry(r, 10).rotateX(-Math.PI / 2)
        : new THREE.PlaneGeometry(r * 2, r * (bt === BT.Farm ? 1.8 : 1.5)).rotateX(-Math.PI / 2);
      const m = new THREE.InstancedMesh(geo, bldMat, 400);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(400 * 3), 3);
      m.frustumCulled = false; m.count = 0; m.position.y = 1;
      this.blds.push(m);
      this.scene.add(m);
    }
    this.shots = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.15, 1.3).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x241a10 }), 6000);
    this.shots.frustumCulled = false; this.shots.count = 0; this.shots.position.y = 3;
    this.corpses = new THREE.InstancedMesh(new THREE.CircleGeometry(0.45, 6).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial(), 4000);
    this.corpses.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(4000 * 3), 3);
    this.corpses.frustumCulled = false; this.corpses.count = 0; this.corpses.position.y = 0.5;
    this.scene.add(this.shots, this.corpses, this.overlay);
    this.overlay.position.y = 4;
    for (const v of world.villages) {
      const d = new THREE.Mesh(new THREE.CircleGeometry(16, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.15 }));
      d.position.set(v.x, 0.3, v.z);
      this.villageDisks.push(d);
      this.scene.add(d);
      for (let k = 0; k < 5; k++) {
        const a = k * 1.25, r = 4 + (k % 2) * 2;
        const h = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x8a5a3a }));
        h.position.set(v.x + Math.cos(a) * r, 0.6, v.z + Math.sin(a) * r);
        h.rotation.y = a;
        this.scene.add(h);
      }
    }

    // pan & zoom
    const dom = this.renderer.domElement;
    dom.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom = Math.max(0.08, Math.min(1.2, this.zoom * Math.pow(1.0015, e.deltaY)));
    }, { passive: false });
    let drag: { x: number; y: number } | null = null;
    dom.addEventListener('mousedown', (e) => { if (e.button === 1) { drag = { x: e.clientX, y: e.clientY }; e.preventDefault(); } });
    window.addEventListener('mouseup', (e) => { if (e.button === 1) drag = null; });
    window.addEventListener('mousemove', (e) => {
      if (!drag) return;
      this.x -= (e.clientX - drag.x) * this.zoom;
      this.z -= (e.clientY - drag.y) * this.zoom;
      drag = { x: e.clientX, y: e.clientY };
    });
    window.addEventListener('resize', () => this.renderer.setSize(container.clientWidth, container.clientHeight));
  }

  private terrainPlane() {
    const t = this.sim.terrain;
    const S = 2048, ext = t.extent;
    const data = new Uint8Array(S * S * 4);
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
      const x = -ext + (i / S) * ext * 2, z = -ext + (j / S) * ext * 2;
      const h = t.height(x, z), f = t.forestAt(x, z);
      const shade = 1 + (h - t.height(x - 2, z - 2)) * 0.18;
      let r: number, g: number, b: number;
      if (h < t.waterLevel) { r = 52; g = 104; b = 138; }
      else if (h < 0.1 || Math.max(Math.abs(x), Math.abs(z)) > HALF + 2) { r = 214; g = 196; b = 140; }
      else { r = 124 - h * 2; g = 170 - h * 2; b = 80; }
      if (f > 0.08 && h >= t.waterLevel) {
        // dappled forest canopy
        const n = Math.sin(x * 1.7) * Math.cos(z * 1.9) * 0.5 + 0.5;
        const k = Math.min(1, f * 1.5) * (0.75 + n * 0.25);
        r = r * (1 - k) + 54 * k; g = g * (1 - k) + 92 * k; b = b * (1 - k) + 42 * k;
      }
      for (const tm of this.sim.teams) {
        const d = Math.hypot(x - tm.baseX, z - tm.baseZ);
        if (d < 68) { const k = Math.min(0.45, (68 - d) / 40); r = r * (1 - k) + 170 * k; g = g * (1 - k) + 148 * k; b = b * (1 - k) + 110 * k; }
      }
      const o = (j * S + i) * 4;
      data[o] = Math.min(255, r * shade); data[o + 1] = Math.min(255, g * shade); data[o + 2] = Math.min(255, b * shade); data[o + 3] = 255;
    }
    const tex = new THREE.DataTexture(data, S, S);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.flipY = false;
    tex.needsUpdate = true;
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(ext * 2, ext * 2).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: tex }));
    // PlaneGeometry rotated: uv v=1 at z=-ext; our texture row 0 is z=-ext, so flip v
    const uv = plane.geometry.attributes.uv as THREE.BufferAttribute;
    for (let k = 0; k < uv.count; k++) uv.setY(k, 1 - uv.getY(k));
    return plane;
  }

  pan(dx: number, dz: number) { this.x += dx; this.z += dz; }

  pick(clientX: number, clientY: number) {
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: this.x + (clientX - r.left - r.width / 2) * this.zoom, z: this.z + (clientY - r.top - r.height / 2) * this.zoom };
  }

  project(x: number, _y: number, z: number) {
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + r.width / 2 + (x - this.x) / this.zoom, y: r.top + r.height / 2 + (z - this.z) / this.zoom };
  }

  render(alpha: number, dt: number) {
    this.time += dt;
    const w = this.sim, s = this.view;
    const W = this.container.clientWidth, H = this.container.clientHeight;
    this.x = Math.max(-HALF, Math.min(HALF, this.x));
    this.z = Math.max(-HALF, Math.min(HALF, this.z));
    const cam = this.camera;
    cam.left = -W / 2 * this.zoom; cam.right = W / 2 * this.zoom; cam.top = H / 2 * this.zoom; cam.bottom = -H / 2 * this.zoom;
    cam.position.set(this.x, 50, this.z);
    cam.lookAt(this.x, 0, this.z);
    cam.updateProjectionMatrix();

    // glyph scale grows when zoomed out so armies stay readable
    const gs = Math.max(1, this.zoom * 1.6);
    const counts = [0, 0, 0, 0, 0];
    const caps = this.units.map((m) => m.instanceMatrix.count);
    const mats = this.units.map((m) => m.instanceMatrix.array as Float32Array);
    const cols = this.units.map((m) => m.instanceColor!.array as Float32Array);
    for (let i = 0; i < s.hi; i++) {
      if (!s.alive[i]) continue;
      const ty = s.type[i];
      const k = counts[ty];
      if (k >= caps[ty]) continue;
      counts[ty]++;
      const x = s.px[i] + (s.x[i] - s.px[i]) * alpha, z = s.pz[i] + (s.z[i] - s.pz[i]) * alpha;
      const yaw = s.face[i];
      const c = Math.cos(yaw) * gs, sn = Math.sin(yaw) * gs;
      const a = mats[ty], o = k * 16;
      a[o] = c; a[o + 1] = 0; a[o + 2] = -sn; a[o + 3] = 0;
      a[o + 4] = 0; a[o + 5] = 1; a[o + 6] = 0; a[o + 7] = 0;
      a[o + 8] = sn; a[o + 9] = 0; a[o + 10] = c; a[o + 11] = 0;
      a[o + 12] = x; a[o + 13] = 0; a[o + 14] = z; a[o + 15] = 1;
      const b = w.bats[s.bat[i]];
      const col = b && b.selected ? this.teamSel[s.team[i]] : this.teamCol[s.team[i]];
      const co = k * 3;
      cols[ty][co] = col.r; cols[ty][co + 1] = col.g; cols[ty][co + 2] = col.b;
    }
    this.units.forEach((m, ty) => { m.count = counts[ty]; m.instanceMatrix.needsUpdate = true; m.instanceColor!.needsUpdate = true; });

    const bc = new Array(BUILDING_TYPE_COUNT).fill(0);
    for (const b of w.buildings) {
      if (!b.alive) continue;
      const m = this.blds[b.type];
      const k = bc[b.type]++;
      if (k >= 400) continue;
      this.q.setFromAxisAngle(this.up, Math.atan2(b.fx, b.fz));
      const sc = 0.4 + 0.6 * b.progress;
      this.m.compose(this.p.set(b.x, 0, b.z), this.q, this.s.set(sc, 1, sc));
      m.setMatrixAt(k, this.m);
      const c = this.teamCol[b.team].clone().multiplyScalar(b.type === BT.Farm ? 0.6 : b.done ? 0.85 : 0.45);
      m.setColorAt(k, c);
    }
    this.blds.forEach((m, bt) => { m.count = Math.min(400, bc[bt]); m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; });

    let n = 0;
    for (let p = 0; p < s.pHi && n < 6000; p++) {
      if (!s.pAlive[p] || s.pT[p] < 0) continue;
      const u = Math.min(1, (s.pT[p] + alpha * TICK) / s.pDur[p]);
      const x = s.pSx[p] + (s.pEx[p] - s.pSx[p]) * u, z = s.pSz[p] + (s.pEz[p] - s.pSz[p]) * u;
      this.q.setFromAxisAngle(this.up, Math.atan2(s.pEx[p] - s.pSx[p], s.pEz[p] - s.pSz[p]));
      const big = s.pKind[p] === 1 ? 4 : gs;
      this.m.compose(this.p.set(x, 0, z), this.q, this.s.set(big, 1, s.pKind[p] === 1 ? 1 : gs));
      this.shots.setMatrixAt(n++, this.m);
    }
    this.shots.count = n;
    this.shots.instanceMatrix.needsUpdate = true;

    const cd = this.corpseData, CN = 4000;
    for (const d of s.deaths) {
      const o = this.corpseHead * 4;
      cd[o] = d.x; cd[o + 1] = d.z; cd[o + 2] = this.time; cd[o + 3] = d.team;
      this.corpseHead = (this.corpseHead + 1) % CN;
    }
    s.deaths.length = 0;
    let nc = 0;
    for (let k = 0; k < CN; k++) {
      const o = k * 4;
      if (cd[o + 2] < 0) continue;
      const age = this.time - cd[o + 2];
      if (age > 30) { cd[o + 2] = -1; continue; }
      this.m.makeTranslation(cd[o], 0, cd[o + 1]);
      this.corpses.setMatrixAt(nc, this.m);
      const c = this.teamCol[cd[o + 3]].clone().multiplyScalar(0.35).lerp(new THREE.Color(0x5a6a3a), age / 30);
      this.corpses.setColorAt(nc, c);
      nc++;
    }
    this.corpses.count = nc;
    this.corpses.instanceMatrix.needsUpdate = true;
    if (this.corpses.instanceColor) this.corpses.instanceColor.needsUpdate = true;

    w.villages.forEach((v, k) => {
      const mat = this.villageDisks[k].material as THREE.MeshBasicMaterial;
      mat.color.copy(v.owner >= 0 ? this.teamCol[v.owner] : new THREE.Color(1, 1, 1));
      mat.opacity = v.contested ? 0.2 + 0.2 * Math.abs(Math.sin(this.time * 6)) : 0.08 + Math.abs(v.capture) * 0.2;
    });

    this.renderer.render(this.scene, this.camera);
  }
}
