import * as THREE from 'three';
import { BUILDING_TYPE_COUNT, HALF, TEAM_COLORS, TICK, UNIT_TYPE_COUNT } from '../core/config';
import { BASE_SITES, EXPANSION_SITES, rng } from '../core/terrain';
import type { Game } from '../core/game';
import type { Sim } from '../core/sim';
import type { Soldiers } from '../core/soldiers';
import { CamInfo, Effects, patchGround } from './effects';
import { ModelBuilder, Style, builderGeometry, buildingGeometry, flagGeometry, houseGeometry, teamMaterial, treeGeometry, unitGeometry, unitGeometryLow } from './models';

const SKY = 0xb9d3e6;
const TABLE = 0x3a2a1d; // the wooden war table beyond the map

function lin(hex: number) { return new THREE.Color(hex); }

/** Instanced mesh with a dynamic per-instance "iColor" attribute. */
const MAX_BLD = 400;

function instanced(geo: THREE.BufferGeometry, count: number, mat: THREE.Material) {
  const g = geo.clone();
  const col = new THREE.InstancedBufferAttribute(new Float32Array(count * 3).fill(1), 3);
  col.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('iColor', col);
  const m = new THREE.InstancedMesh(g, mat, count);
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  m.frustumCulled = false;
  m.count = 0;
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function writeYaw(arr: Float32Array, k: number, x: number, y: number, z: number, yaw: number, s: number, sy = s) {
  const c = Math.cos(yaw) * s, n = Math.sin(yaw) * s;
  const o = k * 16;
  arr[o] = c; arr[o + 1] = 0; arr[o + 2] = -n; arr[o + 3] = 0;
  arr[o + 4] = 0; arr[o + 5] = sy; arr[o + 6] = 0; arr[o + 7] = 0;
  arr[o + 8] = n; arr[o + 9] = 0; arr[o + 10] = c; arr[o + 11] = 0;
  arr[o + 12] = x; arr[o + 13] = y; arr[o + 14] = z; arr[o + 15] = 1;
}

export class Scene3D {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly overlay = new THREE.Group();
  style: Style;
  shadows = true;

  protected sun: THREE.DirectionalLight;
  protected dyn = new THREE.Group();
  protected mat = teamMaterial();
  protected unitMeshes: THREE.InstancedMesh[] = [];
  /** Low-detail soldiers for those far from the camera (no shadows). */
  protected unitLow: THREE.InstancedMesh[] = [];
  protected frustum = new THREE.Frustum();
  protected projView = new THREE.Matrix4();
  protected bldMeshes: THREE.InstancedMesh[] = [];
  protected arrows!: THREE.InstancedMesh;
  protected stones!: THREE.InstancedMesh;
  protected corpses!: THREE.InstancedMesh;
  protected builderMesh!: THREE.InstancedMesh;
  protected corpseData: Float32Array; // x, z, yaw, time, team
  protected corpseHead = 0;
  /** Plain look: men toppling over before they become a corpse. */
  private toppling: { x: number; y: number; z: number; yaw: number; t: number; team: number; type: number }[] = [];
  protected flags: THREE.InstancedMesh | null = null;
  protected rings: THREE.Mesh[] = [];
  protected teamCol = TEAM_COLORS.map(lin);
  protected teamSel = TEAM_COLORS.map((c) => lin(c).lerp(new THREE.Color(1, 1, 0.75), 0.55));
  protected tmpM = new THREE.Matrix4();
  protected tmpQ = new THREE.Quaternion();
  protected tmpV = new THREE.Vector3();
  protected zAxis = new THREE.Vector3(0, 0, 1);
  protected time = 0;
  readonly fx: Effects;
  protected water!: THREE.Mesh;
  protected treeMesh!: THREE.Group;
  protected skyC = new THREE.Color(SKY);
  protected tableC = new THREE.Color(TABLE);
  protected waterC = new THREE.Color(0x3f7fa6);
  protected inkC = new THREE.Color(0x7d9590);
  heightAt: (x: number, z: number) => number;

  protected sim: Sim;
  protected view: Soldiers;

  constructor(game: Game, container: HTMLElement, style: Style) {
    this.sim = game.sim;
    this.view = game.view;
    this.style = style;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 1, 2000);
    this.scene.background = new THREE.Color(SKY);
    this.scene.fog = new THREE.Fog(SKY, 380, 1100);
    this.scene.add(new THREE.HemisphereLight(0xcfe3ff, 0x6b5a3e, 1.4));
    this.sun = new THREE.DirectionalLight(0xffefd2, 2.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -130; sc.right = 130; sc.top = 130; sc.bottom = -130; sc.near = 1; sc.far = 600;
    this.sun.shadow.bias = -0.0008;
    this.sun.shadow.normalBias = 0.4;
    this.scene.add(this.sun, this.sun.target);
    this.scene.add(this.dyn, this.overlay);

    this.corpseData = new Float32Array(2500 * 5).fill(-1);
    this.heightAt = (x, z) => this.sim.terrain.height(x, z);
    this.fx = new Effects(this.sim, this.view, (x, z) => this.heightAt(x, z));
    this.scene.add(this.fx.group);
    this.buildStyle();

    window.addEventListener('resize', () => {
      this.renderer.setSize(container.clientWidth, container.clientHeight);
      this.camera.aspect = container.clientWidth / container.clientHeight;
      this.camera.updateProjectionMatrix();
    });
  }

  setStyle(style: Style) {
    if (style === this.style) return;
    this.style = style;
    this.buildStyle();
  }

  setShadows(on: boolean) {
    this.shadows = on;
    this.sun.castShadow = on;
  }

  protected buildStyle() {
    for (const c of [...this.dyn.children]) {
      this.dyn.remove(c);
      c.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    }
    const w = this.sim, t = w.terrain, style = this.style;
    if (style === 'voxel') {
      const cell = 4, ext = t.extent;
      this.heightAt = (x, z) => {
        const cx = (Math.floor((x + ext) / cell) + 0.5) * cell - ext;
        const cz = (Math.floor((z + ext) / cell) + 0.5) * cell - ext;
        return Math.round(t.height(cx, cz));
      };
    } else this.heightAt = (x, z) => t.height(x, z);

    this.dyn.add(style === 'voxel' ? this.voxelTerrain() : this.lowpolyTerrain());
    const water = this.water = new THREE.Mesh(
      new THREE.PlaneGeometry(t.extent * 6, t.extent * 6),
      new THREE.MeshLambertMaterial({ color: 0x3f7fa6, transparent: true, opacity: 0.82 }),
    );
    water.rotation.x = -Math.PI / 2;
    water.position.y = t.waterLevel;
    water.receiveShadow = true;
    this.dyn.add(water);
    this.dyn.add(this.treeMesh = this.trees());

    const max = this.view.max;
    this.unitMeshes = [];
    for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
      const m = instanced(unitGeometry(ty, style), Math.ceil(max * (ty === 4 ? 0.2 : 0.75)), this.mat);
      this.unitMeshes.push(m);
      this.dyn.add(m);
    }
    this.unitLow = [];
    for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
      const m = instanced(unitGeometryLow(ty, style), Math.ceil(max * (ty === 4 ? 0.2 : 0.75)), this.mat);
      m.castShadow = false;
      this.unitLow.push(m);
      this.dyn.add(m);
    }
    this.bldMeshes = [];
    for (let bt = 0; bt < BUILDING_TYPE_COUNT; bt++) {
      const m = instanced(buildingGeometry(bt, style), MAX_BLD, this.mat);
      this.bldMeshes.push(m);
      this.dyn.add(m);
    }
    const arrowGeo = style === 'voxel' ? new THREE.BoxGeometry(0.12, 0.12, 1.1) : new THREE.CylinderGeometry(0.03, 0.03, 1.1, 3).rotateX(Math.PI / 2);
    this.arrows = new THREE.InstancedMesh(arrowGeo, new THREE.MeshBasicMaterial({ color: 0x3a2a1a }), 6000);
    this.arrows.frustumCulled = false; this.arrows.count = 0;
    this.stones = new THREE.InstancedMesh(
      style === 'voxel' ? new THREE.BoxGeometry(0.7, 0.7, 0.7) : new THREE.IcosahedronGeometry(0.4, 0),
      new THREE.MeshLambertMaterial({ color: 0x6d6a64, flatShading: true }), 600);
    this.stones.frustumCulled = false; this.stones.count = 0; this.stones.castShadow = true;
    this.corpses = instanced(new ModelBuilder(style).box(0.55, 0.12, 1.25, 0xffffff, true, [0, 0.06, 0]).build(), 2500, this.mat);
    this.corpses.castShadow = false;
    this.builderMesh = instanced(builderGeometry(style), 600, this.mat);
    this.dyn.add(this.arrows, this.stones, this.corpses, this.builderMesh);
    this.buildVillages();
  }

  protected lowpolyTerrain() {
    const t = this.sim.terrain, step = 4, ext = t.extent;
    const n = Math.floor((ext * 2) / step);
    const pos: number[] = [], col: number[] = [];
    const r = rng(3);
    const c = new THREE.Color();
    const hv = (i: number, j: number) => t.height(-ext + i * step, -ext + j * step);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x0 = -ext + i * step, z0 = -ext + j * step, x1 = x0 + step, z1 = z0 + step;
        const h00 = hv(i, j), h10 = hv(i + 1, j), h01 = hv(i, j + 1), h11 = hv(i + 1, j + 1);
        const tris: number[][] = (i + j) % 2
          ? [[x0, h00, z0, x0, h01, z1, x1, h10, z0], [x1, h10, z0, x0, h01, z1, x1, h11, z1]]
          : [[x0, h00, z0, x0, h01, z1, x1, h11, z1], [x0, h00, z0, x1, h11, z1, x1, h10, z0]];
        for (const tri of tris) {
          pos.push(...tri);
          const cx = (tri[0] + tri[3] + tri[6]) / 3, cz = (tri[2] + tri[5] + tri[8]) / 3;
          const h = (tri[1] + tri[4] + tri[7]) / 3;
          this.groundColor(c, cx, cz, h, r());
          for (let k = 0; k < 3; k++) col.push(c.r, c.g, c.b);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    patchGround(mat, this.fx.ground);
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    return m;
  }

  protected voxelTerrain() {
    const t = this.sim.terrain, cell = 4, ext = t.extent;
    const n = Math.floor((ext * 2) / cell);
    const r = rng(5);
    const cells: [number, number, number][] = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = -ext + (i + 0.5) * cell, z = -ext + (j + 0.5) * cell;
      const h = Math.round(t.height(x, z));
      if (h < t.waterLevel - 4) continue;
      cells.push([x, z, h]);
    }
    const vmat = new THREE.MeshLambertMaterial();
    patchGround(vmat, this.fx.ground);
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(cell, 1, cell), vmat, cells.length);
    const c = new THREE.Color();
    const m = this.tmpM;
    cells.forEach(([x, z, h], k) => {
      const bottom = -12;
      m.makeScale(1, h - bottom, 1);
      m.setPosition(x, (h + bottom) / 2, z);
      mesh.setMatrixAt(k, m);
      this.groundColor(c, x, z, h, r());
      mesh.setColorAt(k, c);
    });
    mesh.receiveShadow = true;
    return mesh;
  }

  protected groundColor(c: THREE.Color, x: number, z: number, h: number, noise: number) {
    const t = this.sim.terrain;
    const f = t.forestAt(x, z);
    const edge = Math.max(Math.abs(x), Math.abs(z));
    if (h < 0.0 || edge > HALF + 6) c.setHex(0xd8c58f); // sand
    else if (h > 9) c.setHex(0x8b9a6a).lerp(new THREE.Color(0x9c958a), Math.min(1, (h - 9) / 4));
    else c.setHex(0x7fae4d).lerp(new THREE.Color(0x5f8f3a), Math.min(1, h / 9));
    if (f > 0.05) c.lerp(new THREE.Color(0x45692c), Math.min(1, f * 1.4));
    for (const p of [...BASE_SITES.map((q) => ({ ...q, r: 80 })), ...EXPANSION_SITES.map((q) => ({ ...q, r: 55 }))]) {
      const d = Math.hypot(x - p.x, z - p.z);
      if (d < p.r) c.lerp(new THREE.Color(0xa99470), Math.min(0.5, (p.r - d) / 40));
    }
    for (const v of this.sim.villages) {
      const d = Math.hypot(x - v.x, z - v.z);
      if (d < 14) c.lerp(new THREE.Color(0xb09a6c), 0.45);
    }
    c.multiplyScalar(0.92 + noise * 0.16);
  }

  protected trees() {
    const t = this.sim.terrain, r = rng(11), ext = t.extent;
    const spots: number[] = [];
    for (let z = -ext; z < ext; z += 3.4) {
      for (let x = -ext; x < ext; x += 3.4) {
        const px = x + (r() - 0.5) * 3, pz = z + (r() - 0.5) * 3;
        const f = t.forestAt(px, pz);
        if (f < 0.12 || r() > f * 1.1) continue;
        const h = this.heightAt(px, pz);
        if (h < t.waterLevel + 0.6) continue;
        spots.push(px, pz, h);
        if (spots.length > 3 * 12000) break;
      }
    }
    // trees go into map tiles so the renderer can skip tiles outside the view (and outside the shadow map)
    const TILES = 8, size = (ext * 2) / TILES;
    const byTile: number[][] = Array.from({ length: TILES * TILES }, () => []);
    for (let k = 0; k < spots.length; k += 3) {
      const ti = Math.min(TILES - 1, Math.floor((spots[k] + ext) / size)), tj = Math.min(TILES - 1, Math.floor((spots[k + 1] + ext) / size));
      byTile[tj * TILES + ti].push(k);
    }
    const group = new THREE.Group();
    const geo = treeGeometry(this.style);
    const c = new THREE.Color();
    for (const list of byTile) {
      if (!list.length) continue;
      const mesh = instanced(geo, list.length, this.mat);
      mesh.count = list.length;
      const arr = mesh.instanceMatrix.array as Float32Array;
      const col = mesh.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute;
      list.forEach((sk, k) => {
        const s = 0.75 + r() * 0.6;
        writeYaw(arr, k, spots[sk], spots[sk + 2], spots[sk + 1], r() * 6.28, s);
        c.setHSL(0.24 + r() * 0.08, 0.45 + r() * 0.15, 0.26 + r() * 0.1);
        col.setXYZ(k, c.r, c.g, c.b);
      });
      mesh.receiveShadow = false;
      mesh.computeBoundingSphere();
      mesh.frustumCulled = true;
      group.add(mesh);
    }
    return group;
  }

  protected buildVillages() {
    const w = this.sim, style = this.style;
    const houses = instanced(houseGeometry(style), w.villages.length, this.mat);
    houses.count = w.villages.length;
    const arr = houses.instanceMatrix.array as Float32Array;
    w.villages.forEach((v, k) => writeYaw(arr, k, v.x, this.heightAt(v.x, v.z), v.z, k * 1.3, 1));
    const hc = houses.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute;
    for (let k = 0; k < w.villages.length; k++) hc.setXYZ(k, 0.6, 0.35, 0.25);
    this.dyn.add(houses);
    this.flags = instanced(flagGeometry(style), w.villages.length, this.mat);
    this.flags.count = w.villages.length;
    this.dyn.add(this.flags);
    this.rings = w.villages.map((v) => {
      const ring = new THREE.Mesh(new THREE.RingGeometry(15.2, 16, 48), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(v.x, this.heightAt(v.x, v.z) + 0.4, v.z);
      this.dyn.add(ring);
      return ring;
    });
  }

  /** Point on the ground under a screen position (client coords). */
  pick(clientX: number, clientY: number) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const o = ray.ray.origin, d = ray.ray.direction;
    return this.sim.terrain.raycast(o.x, o.y, o.z, d.x, d.y, d.z);
  }

  /** Screen position (client coords) of a world point, or null if behind the camera. */
  project(x: number, y: number, z: number) {
    const v = this.tmpV.set(x, y, z).project(this.camera);
    if (v.z > 1) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    return { x: rect.left + (v.x + 1) / 2 * rect.width, y: rect.top + (1 - v.y) / 2 * rect.height };
  }

  render(alpha: number, dt: number, cam: CamInfo) {
    this.time += dt;
    const w = this.sim, s = this.view;
    const focusX = cam.x, focusZ = cam.z;
    // banners, dust, ground wear and the war-table blend (reads s.deaths, so it runs before corpses consume them)
    const table = this.fx.update(dt, cam);
    const bg = this.scene.background as THREE.Color;
    bg.copy(this.skyC).lerp(this.tableC, table);
    const fog = this.scene.fog as THREE.Fog;
    fog.color.copy(bg);
    fog.near = 380 + table * 900; fog.far = 1100 + table * 1600;
    (this.water.material as THREE.MeshLambertMaterial).color.copy(this.waterC).lerp(this.inkC, table);
    const pieces = table < 0.55; // up close: soldiers; far out: tokens on the map
    for (const m of this.unitMeshes) m.visible = pieces;
    for (const m of this.unitLow) m.visible = pieces;
    this.corpses.visible = this.arrows.visible = this.stones.visible = pieces;
    this.treeMesh.visible = table < 0.5;
    // sun follows the camera focus so the shadow map covers what we see
    this.sun.position.set(focusX - 120, 220, focusZ + 70);
    this.sun.target.position.set(focusX, 0, focusZ);

    // ---- units ----
    // Only soldiers inside the view (with a margin for pikes and shadows) are drawn, and those far from the
    // camera, a few pixels tall, use the low-detail model without shadows.
    const time = this.time;
    const counts = [0, 0, 0, 0, 0], lowCounts = [0, 0, 0, 0, 0];
    if (pieces) {
      const cam3 = this.camera;
      cam3.updateMatrixWorld();
      this.frustum.setFromProjectionMatrix(this.projView.multiplyMatrices(cam3.projectionMatrix, cam3.matrixWorldInverse));
      const pl = this.frustum.planes;
      const p0 = pl[0].normal, p1 = pl[1].normal, p2 = pl[2].normal, p3 = pl[3].normal;
      const d0 = pl[0].constant + 4, d1 = pl[1].constant + 4, d2 = pl[2].constant + 4, d3 = pl[3].constant + 4;
      const cx = cam3.position.x, cy = cam3.position.y, cz = cam3.position.z;
      const lod = this.renderer.domElement.clientHeight * 0.24, lod2 = lod * lod;
      const mats = this.unitMeshes.map((m) => m.instanceMatrix.array as Float32Array);
      const cols = this.unitMeshes.map((m) => (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).array as Float32Array);
      const lmats = this.unitLow.map((m) => m.instanceMatrix.array as Float32Array);
      const lcols = this.unitLow.map((m) => (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).array as Float32Array);
      const caps = this.unitMeshes.map((m) => m.instanceMatrix.count);
      for (let i = 0; i < s.hi; i++) {
        if (!s.alive[i]) continue;
        const x = s.px[i] + (s.x[i] - s.px[i]) * alpha;
        const z = s.pz[i] + (s.z[i] - s.pz[i]) * alpha;
        let y = this.heightAt(x, z) + s.lift[i];
        // side planes only: near/far never cut soldiers at RTS camera heights
        if (p0.x * x + p0.y * y + p0.z * z + d0 < 0 || p1.x * x + p1.y * y + p1.z * z + d1 < 0 ||
            p2.x * x + p2.y * y + p2.z * z + d2 < 0 || p3.x * x + p3.y * y + p3.z * z + d3 < 0) continue;
        const ty = s.type[i];
        const ex = x - cx, ey = y - cy, ez = z - cz;
        const far = ex * ex + ey * ey + ez * ez > lod2;
        const cnt = far ? lowCounts : counts;
        const k = cnt[ty];
        if (k >= caps[ty]) continue;
        cnt[ty]++;
        if (s.moving[i]) y += Math.abs(Math.sin(time * 9 + i)) * 0.12;
        writeYaw(far ? lmats[ty] : mats[ty], k, x, y, z, s.face[i], 1);
        const b = w.bats[s.bat[i]];
        const c = b && b.selected ? this.teamSel[s.team[i]] : this.teamCol[s.team[i]];
        const col = far ? lcols[ty] : cols[ty], o = k * 3;
        col[o] = c.r; col[o + 1] = c.g; col[o + 2] = c.b;
      }
    }
    // the dying go over stiffly, then lie as corpses (s.time: the battle's own clock)
    const now = s.time - (1 - alpha) * s.step, cdT = this.corpseData;
    for (const d of s.deaths) {
      const yaw = Math.atan2(d.hx, d.hz) + (Math.random() - 0.5), o = this.corpseHead * 5, y = this.heightAt(d.x, d.z);
      const fall = pieces && this.toppling.length < 600 ? 0.5 : 0;
      if (fall) this.toppling.push({ x: d.x, y, z: d.z, yaw, t: s.time, team: d.team, type: d.type });
      cdT[o] = d.x + Math.sin(yaw) * 0.6; cdT[o + 1] = d.z + Math.cos(yaw) * 0.6; cdT[o + 2] = yaw; cdT[o + 3] = s.time + fall; cdT[o + 4] = d.team;
      this.corpseHead = (this.corpseHead + 1) % 2500;
    }
    s.deaths.length = 0;
    if (this.toppling.length) {
      this.toppling = this.toppling.filter((f) => now - f.t < 0.5 && now - f.t > -1);
      if (pieces) for (const f of this.toppling) {
        const m = this.unitMeshes[f.type], k = counts[f.type];
        if (k >= m.instanceMatrix.count) continue;
        counts[f.type]++;
        const u = Math.max(0, now - f.t) / 0.5, q = this.tmpQ.setFromAxisAngle(this.tmpV.set(Math.cos(f.yaw), 0, -Math.sin(f.yaw)), 1.5 * u * u);
        this.tmpM.makeRotationFromQuaternion(q).setPosition(f.x, f.y, f.z);
        m.setMatrixAt(k, this.tmpM);
        const c = this.teamCol[f.team];
        (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).setXYZ(k, c.r, c.g, c.b);
      }
    }
    const flush = (m: THREE.InstancedMesh, n: number) => {
      m.count = n;
      if (!n) return;
      m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, n * 16); m.instanceMatrix.needsUpdate = true;
      const ca = m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute;
      ca.clearUpdateRanges(); ca.addUpdateRange(0, n * 3); ca.needsUpdate = true;
    };
    this.unitMeshes.forEach((m, ty) => flush(m, counts[ty]));
    this.unitLow.forEach((m, ty) => flush(m, lowCounts[ty]));

    // ---- buildings ----
    const bc = new Array(BUILDING_TYPE_COUNT).fill(0);
    for (const b of w.buildings) {
      if (!b.alive) continue;
      const m = this.bldMeshes[b.type];
      const k = bc[b.type]++;
      if (k >= MAX_BLD) continue;
      const p = 0.25 + 0.75 * b.progress;
      const dmg = b.hp / b.maxHp;
      writeYaw(m.instanceMatrix.array as Float32Array, k, b.x, this.heightAt(b.x, b.z) - (1 - dmg) * 1.2, b.z, Math.atan2(b.fx, b.fz), 1, p);
      const c = this.teamCol[b.team];
      const shade = b.done ? 1 : 0.55;
      (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).setXYZ(k, c.r * shade, c.g * shade, c.b * shade);
    }
    this.bldMeshes.forEach((m, bt) => {
      m.count = Math.min(MAX_BLD, bc[bt]);
      m.instanceMatrix.needsUpdate = true;
      (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).needsUpdate = true;
    });

    // ---- builders (bob while walking, hammer-nod while building) ----
    {
      const arr = this.builderMesh.instanceMatrix.array as Float32Array;
      const col = this.builderMesh.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute;
      let n = 0;
      for (const b of w.builders) {
        if (!b.alive || n >= 600) continue;
        const x = b.px + (b.x - b.px) * alpha, z = b.pz + (b.z - b.pz) * alpha;
        let y = this.heightAt(x, z);
        if (b.state === 'walk' || b.state === 'flee') y += Math.abs(Math.sin(time * 11 + b.id)) * 0.14;
        if (b.state === 'build') y += Math.max(0, Math.sin(time * 9 + b.id * 1.7)) * 0.1;
        writeYaw(arr, n, x, y, z, Math.atan2(b.dx, b.dz), 1);
        const c = this.teamCol[b.team];
        col.setXYZ(n, c.r, c.g, c.b);
        n++;
      }
      this.builderMesh.count = n;
      this.builderMesh.instanceMatrix.needsUpdate = true;
      col.needsUpdate = true;
    }

    // ---- projectiles ----
    let na = 0, ns = 0;
    const tm = this.tmpM, q = this.tmpQ, dir = this.tmpV;
    const one = new THREE.Vector3(1, 1, 1);
    for (let p = 0; p < s.pHi; p++) {
      if (!s.pAlive[p]) continue;
      if (s.pT[p] < 0) continue;
      const u = Math.min(1, (s.pT[p] + alpha * TICK) / s.pDur[p]);
      const sx = s.pSx[p], sy = s.pSy[p], sz = s.pSz[p], ex = s.pEx[p], ey = s.pEy[p], ez = s.pEz[p];
      const arc = s.pArc[p];
      const x = sx + (ex - sx) * u, z = sz + (ez - sz) * u;
      const y = sy + (ey - sy) * u + arc * 4 * u * (1 - u);
      if (s.pKind[p] === 1) {
        if (ns >= 600) continue;
        tm.makeTranslation(x, y, z);
        this.stones.setMatrixAt(ns++, tm);
      } else {
        if (na >= 6000) continue;
        dir.set(ex - sx, (ey - sy) + arc * 4 * (1 - 2 * u), ez - sz).normalize();
        q.setFromUnitVectors(this.zAxis, dir);
        tm.compose(new THREE.Vector3(x, y, z), q, one);
        this.arrows.setMatrixAt(na++, tm);
      }
    }
    this.arrows.count = na; this.arrows.instanceMatrix.needsUpdate = true;
    this.stones.count = ns; this.stones.instanceMatrix.needsUpdate = true;

    // ---- corpses: fallen soldiers fade into the ground over time ----
    const cd = this.corpseData, CN = 2500;
    let nc = 0;
    const carr = this.corpses.instanceMatrix.array as Float32Array;
    const ccol = this.corpses.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute;
    for (let k = 0; k < CN; k++) {
      const o = k * 5;
      if (cd[o + 3] < 0) continue;
      const age = now - cd[o + 3];
      if (age < 0) continue; // still falling
      if (age > 40) { cd[o + 3] = -1; continue; }
      const sink = age > 30 ? (age - 30) / 10 * 0.3 : 0;
      writeYaw(carr, nc, cd[o], this.heightAt(cd[o], cd[o + 1]) + 0.04 - sink, cd[o + 1], cd[o + 2], 1);
      const c = this.teamCol[cd[o + 4]];
      ccol.setXYZ(nc, c.r * 0.45, c.g * 0.45, c.b * 0.45);
      nc++;
    }
    this.corpses.count = nc;
    this.corpses.instanceMatrix.needsUpdate = true;
    ccol.needsUpdate = true;

    // ---- villages ----
    if (this.flags) {
      const farr = this.flags.instanceMatrix.array as Float32Array;
      const fcol = this.flags.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute;
      w.villages.forEach((v, k) => {
        const h = this.heightAt(v.x, v.z);
        const lvl = Math.abs(v.capture);
        writeYaw(farr, k, v.x, h - 6 + lvl * 6 + 0.01, v.z, this.time * 0.3 + k, 1, 1);
        const c = v.capture > 0 ? this.teamCol[0] : v.capture < 0 ? this.teamCol[1] : new THREE.Color(0.9, 0.9, 0.85);
        fcol.setXYZ(k, c.r, c.g, c.b);
        const ring = this.rings[k].material as THREE.MeshBasicMaterial;
        ring.color.copy(v.owner >= 0 ? this.teamCol[v.owner] : new THREE.Color(1, 1, 1));
        ring.opacity = v.contested ? 0.35 + 0.35 * Math.abs(Math.sin(this.time * 6)) : 0.45;
      });
      this.flags.instanceMatrix.needsUpdate = true;
      fcol.needsUpdate = true;
    }

    this.renderer.render(this.scene, this.camera);
  }
}
