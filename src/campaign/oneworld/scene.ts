// The Realistic look stretched over a 3.6 km world: same light, men, ground and trees near the camera, with towns,
// roads and bridges added, and a painted map (instead of the plain war table) when the camera is far out.
import * as THREE from 'three';
import { BT, HALF } from '../../core/config';
import type { Game } from '../../core/game';
import { rng } from '../../core/terrain';
import { makeLandData } from '../../looks/realistic/ground';
import { buildingGeo, houseGeo } from '../../looks/realistic/menModels';
import { RealisticScene } from '../../looks/realistic/scene';
import type { CamInfo } from '../../render/effects';
import { flagGeometry } from '../../render/models';
import { CROSSINGS, P, ROAD_LINES, TOWNS, TOWN_FRONT, roadField, smooth } from './geo';
import { NEUTRAL, OneWorld } from './world';

const OWN_N = 256;
const OWNER_TINT = [[0.10, 0.22, 0.62], [0.62, 0.09, 0.07], [0.45, 0.40, 0.30]];

function yawMatrix(m: THREE.InstancedMesh, k: number, x: number, y: number, z: number, yaw: number, s: number) {
  const c = Math.cos(yaw) * s, n = Math.sin(yaw) * s;
  (m.instanceMatrix.array as Float32Array).set([c, 0, -n, 0, 0, s, 0, 0, n, 0, c, 0, x, y, z, 1], k * 16);
}

/** Flat coloured bands on the ground, rebuilt every frame: marching routes on the map. */
export class Ribbons {
  readonly mesh: THREE.Mesh;
  private pos = new Float32Array(60000 * 3);
  private col = new Float32Array(60000 * 4);
  private n = 0;
  constructor(private heightAt: (x: number, z: number) => number) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    this.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, fog: false }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 7;
  }
  begin() { this.n = 0; }
  private put(x: number, z: number, c: THREE.Color, a: number) {
    if (this.n >= 60000) return;
    const o = this.n++;
    this.pos[o * 3] = x; this.pos[o * 3 + 1] = Math.max(-1, this.heightAt(x, z)) + 2; this.pos[o * 3 + 2] = z;
    this.col[o * 4] = c.r; this.col[o * 4 + 1] = c.g; this.col[o * 4 + 2] = c.b; this.col[o * 4 + 3] = a;
  }
  /** A band through the points with an arrow head at the end. */
  arrow(pts: P[], width: number, c: THREE.Color, alpha: number) {
    if (pts.length < 2) return;
    const head = width * 3.2, e = pts[pts.length - 1];
    let k = pts.length - 1;
    while (k > 0 && Math.hypot(pts[k].x - e.x, pts[k].z - e.z) < head) k--;
    const b = pts[k], d = Math.hypot(e.x - b.x, e.z - b.z) || 1, ux = (e.x - b.x) / d, uz = (e.z - b.z) / d;
    const base = { x: e.x - ux * Math.min(d, head), z: e.z - uz * Math.min(d, head) };
    const line = [...pts.slice(0, k + 1), base];
    let px = 0, pz = 0;
    for (let i = 0; i + 1 < line.length; i++) {
      const p = line[i], q = line[i + 1], l = Math.hypot(q.x - p.x, q.z - p.z);
      if (l < 0.01) continue;
      const r = line[Math.min(line.length - 1, i + 2)], l2 = Math.hypot(r.x - p.x, r.z - p.z) || 1;
      const nx = -(r.z - p.z) / l2 * width / 2, nz = (r.x - p.x) / l2 * width / 2;
      if (!px && !pz) { px = -(q.z - p.z) / l * width / 2; pz = (q.x - p.x) / l * width / 2; }
      const a0 = alpha * Math.min(1, 0.35 + i / line.length), a1 = alpha * Math.min(1, 0.35 + (i + 1) / line.length);
      this.put(p.x + px, p.z + pz, c, a0); this.put(p.x - px, p.z - pz, c, a0); this.put(q.x + nx, q.z + nz, c, a1);
      this.put(q.x + nx, q.z + nz, c, a1); this.put(p.x - px, p.z - pz, c, a0); this.put(q.x - nx, q.z - nz, c, a1);
      px = nx; pz = nz;
    }
    this.put(base.x - uz * width * 1.5, base.z + ux * width * 1.5, c, alpha);
    this.put(base.x + uz * width * 1.5, base.z - ux * width * 1.5, c, alpha);
    this.put(e.x, e.z, c, alpha);
  }
  ring(x: number, z: number, r: number, width: number, c: THREE.Color, alpha: number, part = 1) {
    const N = 40;
    for (let k = 0; k < N * part; k++) {
      const a = (k / N) * Math.PI * 2, b = (Math.min(k + 1, N * part) / N) * Math.PI * 2, q = r + width;
      const sa = Math.sin(a), ca = -Math.cos(a), sb = Math.sin(b), cb = -Math.cos(b);
      this.put(x + sa * r, z + ca * r, c, alpha); this.put(x + sa * q, z + ca * q, c, alpha); this.put(x + sb * r, z + cb * r, c, alpha);
      this.put(x + sb * r, z + cb * r, c, alpha); this.put(x + sa * q, z + ca * q, c, alpha); this.put(x + sb * q, z + cb * q, c, alpha);
    }
  }
  end() {
    const g = this.mesh.geometry;
    g.setDrawRange(0, this.n);
    g.attributes.position.needsUpdate = true; g.attributes.color.needsUpdate = true;
  }
}

export class OneWorldScene extends RealisticScene {
  // `declare`: the base constructor builds the world before subclass fields would be initialised
  declare private townFlags: THREE.InstancedMesh;
  declare private townBlds: { mesh: THREE.InstancedMesh; town: number[] }[];
  declare private ownTex: THREE.DataTexture;
  declare private roadMat: THREE.MeshStandardMaterial;
  declare private roadW: { value: number };
  declare private ownSeen: number;
  declare private ownRow: number;
  readonly ribbons: Ribbons;
  private world: OneWorld;

  constructor(game: Game, container: HTMLElement, world: OneWorld) {
    super(game, container);
    this.world = world;
    this.ribbons = new Ribbons((x, z) => this.heightAt(x, z));
    this.scene.add(this.ribbons.mesh);
    this.hills.scale.set(3.3, 1.6, 3.3);
    this.paintOwners();
  }

  protected treeSpec() { return { step: 8.2, max: 30000, tiles: 26, size: 1.35 }; }

  protected applyLight(W: number) {
    super.applyLight(W);
    // whole armies are selected most of the time here, so selected men keep their colours (the outline shows it)
    this.teamSel.forEach((c, i) => c.copy(this.teamCol[i]).lerp(this.tmpC.setRGB(1, 1, 0.75), 0.12));
  }

  protected makeLand() {
    const t = this.sim.terrain, d = makeLandData(t, TOWNS.map((p, i) => ({ x: p.x - TOWN_FRONT[i].x * 45, z: p.z - TOWN_FRONT[i].z * 45 })), false);
    // no grass blades on the roads, and packed earth round the houses
    const c = d.ctrl.image.data as Uint8Array;
    for (let k = 0; k < roadField.length; k++) if (roadField[k] < 8) c[k * 4 + 1] = Math.max(c[k * 4 + 1], 200 * Math.min(1, (8 - roadField[k]) / 4));
    TOWNS.forEach((p, i) => {
      const hx = p.x - TOWN_FRONT[i].x * 66, hz = p.z - TOWN_FRONT[i].z * 66, r = 62;
      const i0 = Math.floor((hx - r + t.extent) / t.res), j0 = Math.floor((hz - r + t.extent) / t.res), m = Math.ceil((2 * r) / t.res);
      for (let j = j0; j <= j0 + m; j++) for (let q = i0; q <= i0 + m; q++) {
        const dd = Math.hypot(-t.extent + q * t.res - hx, -t.extent + j * t.res - hz), o = (j * t.n + q) * 4 + 1;
        c[o] = Math.max(c[o], 190 * smooth(r, r * 0.6, dd));
      }
    });
    d.ctrl.needsUpdate = true;
    return d;
  }

  protected lowpolyTerrain() {
    const m = super.lowpolyTerrain();
    this.groundGeo.userData.coarseFrom = 1100; // the grid is already coarse here
    this.ownTex = new THREE.DataTexture(new Uint8Array(OWN_N * OWN_N * 4), OWN_N, OWN_N, THREE.RGBAFormat);
    this.ownTex.magFilter = this.ownTex.minFilter = THREE.LinearFilter;
    this.ownSeen = -1;
    // the painted map: woods, hills with relief shading, and each realm's colour washed over its land
    const mat = (m.material as unknown as THREE.Material[])[0];
    const before = mat.onBeforeCompile;
    const own = { value: this.ownTex };
    mat.onBeforeCompile = (sh, r) => {
      before.call(mat, sh, r);
      sh.uniforms.uOwn = own;
      sh.fragmentShader = 'uniform sampler2D uOwn;\n' + sh.fragmentShader.replace('diffuseColor.rgb = mix(diffuseColor.rgb, tc, uTable);', `
      vec3 map = vec3(0.74, 0.66, 0.46);
      map = mix(map, vec3(0.31, 0.38, 0.17), smoothstep(0.1, 0.5, ctrl.r) * 0.85);
      map = mix(map, vec3(0.52, 0.42, 0.30), smoothstep(9.0, 34.0, vWP.y) * 0.75);
      vec4 ow = texture(uOwn, (xz + uHalf) / (2.0 * uHalf));
      map = mix(map, map * 0.35 + ow.rgb * 0.75, ow.a);
      float hs = dot(normalize(vec3(N.x * 3.0, N.y, N.z * 3.0)), normalize(vec3(-0.6, 0.75, -0.5)));
      map *= 0.5 + 0.65 * hs;
      map *= 0.93 + 0.12 * m2.a;
      map = mix(map, vec3(0.20, 0.15, 0.09), smoothstep(0.9, 0.2, vWP.y) * 0.5); // inked shores
      diffuseColor.rgb = mix(diffuseColor.rgb, map, uTable);`);
    };
    mat.customProgramCacheKey = () => 'oneworld-ground';
    return m;
  }

  protected trees() {
    const g = super.trees();
    this.dyn.add(this.roads(), this.bridges()); // not in the tree group: trees are hidden on the map, roads are not
    return g;
  }

  /** Road strips laid over the ground; on the map they widen into drawn lines. */
  private roads() {
    const pos: number[] = [], side: number[] = [], uv: number[] = [], idx: number[] = [];
    const W = [-1, -0.5, 0, 0.5, 1];
    for (const line of ROAD_LINES) {
      let run = 0;
      line.forEach((p, i) => {
        const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        const nx = -(b.z - a.z) / l, nz = (b.x - a.x) / l;
        if (i) run += Math.hypot(p.x - line[i - 1].x, p.z - line[i - 1].z);
        for (const w of W) {
          const x = p.x + nx * w * 4.6, z = p.z + nz * w * 4.6;
          pos.push(x, this.sim.terrain.height(x, z) + 0.12, z); side.push(nx * w, nz * w, w); uv.push(w, run);
        }
        if (!i) return;
        const o = pos.length / 3 - 10;
        for (let k = 0; k < 4; k++) idx.push(o + k, o + k + 1, o + k + 5, o + k + 1, o + k + 6, o + k + 5);
      });
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(pos.length).fill(0).map((_, k) => (k % 3 === 1 ? 1 : 0)), 3));
    g.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 3));
    g.setIndex(idx);
    this.roadW = { value: 0 };
    const mat = this.roadMat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6, side: THREE.DoubleSide });
    const u = { uAlb: { value: this.land.albedo }, uNoise: { value: this.land.noise }, uGrow: this.roadW, uTable: this.fx.ground.uTable };
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = 'attribute vec3 aSide; uniform float uGrow; varying vec2 vXZ; varying float vW;\n' + sh.vertexShader
        .replace('#include <begin_vertex>', 'vec3 transformed = position + vec3(aSide.x, 0.0, aSide.y) * uGrow;\ntransformed.y += uGrow * 0.25;\nvXZ = transformed.xz; vW = aSide.z;');
      sh.fragmentShader = 'uniform highp sampler2DArray uAlb; uniform sampler2D uNoise; uniform float uTable; varying vec2 vXZ; varying float vW;\n' + sh.fragmentShader
        .replace('#include <map_fragment>', `{
    vec4 n = texture(uNoise, vXZ / 23.0), n2 = texture(uNoise, vXZ / 5.0);
    vec3 d = texture(uAlb, vec3(vXZ / 3.2, 2.0)).rgb * (0.95 + 0.3 * n.r);
    float w = abs(vW);
    d *= 1.0 - 0.22 * smoothstep(0.16, 0.0, abs(w - 0.34)); // wheel ruts
    d = mix(d, d * vec3(0.8, 0.95, 0.6), smoothstep(0.14, 0.0, w) * n2.g * 0.8);
    float a = 1.0 - smoothstep(0.55, 0.95, w + (n2.r - 0.5) * 0.5 + (n.g - 0.5) * 0.25);
    diffuseColor.rgb = mix(d, vec3(0.30, 0.17, 0.08), uTable);
    diffuseColor.a = mix(a * 0.95, 1.0 - smoothstep(0.75, 1.0, w), uTable);
  }`);
    };
    mat.customProgramCacheKey = () => 'oneworld-road';
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    m.renderOrder = 2;
    return m;
  }

  /** Low stone parapets along the causeways. */
  private bridges() {
    const per = 14, mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1.1, 1.5, 6.2), new THREE.MeshStandardMaterial({ color: 0x8d8577, roughness: 0.95 }), CROSSINGS.length * per);
    CROSSINGS.forEach((c, i) => {
      for (let k = 0; k < per; k++) {
        const s = k % 2 ? 1 : -1, along = ((k >> 1) - (per / 2 - 1) / 2) * 6.6;
        const x = c.x + c.dx * along - c.dz * s * 11, z = c.z + c.dz * along + c.dx * s * 11;
        yawMatrix(mesh, i * per + k, x, Math.max(0.2, this.sim.terrain.height(x, z)) + 0.5, z, Math.atan2(c.dx, c.dz), 1);
      }
    });
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    return mesh;
  }

  protected buildVillages() {
    if (!this.ready) return;
    // towns: clusters of cottages with workshops between them, on the side away from the roads; capitals get a castle
    const spots: { type: number; x: number; z: number; yaw: number; town: number; s: number }[] = [];
    TOWNS.forEach((t, i) => {
      const r = rng(100 + i), f = TOWN_FRONT[i], big = t.capital >= 0, face = Math.atan2(f.x, f.z);
      const at = (d: number, l: number) => ({ x: t.x - f.x * d - f.z * l, z: t.z - f.z * d + f.x * l });
      if (big) {
        spots.push({ type: BT.Keep, ...at(92, 0), yaw: face, town: i, s: 1.9 });
        for (const l of [-58, 58]) spots.push({ type: BT.Tower, ...at(46, l), yaw: face, town: i, s: 1.3 });
      }
      const halls = big ? [[60, -34, BT.Barracks], [60, 34, BT.Stable], [112, -46, BT.Workshop], [112, 46, BT.Range]]
        : [[52, i % 4 < 2 ? -18 : 18, [BT.Barracks, BT.Range, BT.PikeHall, BT.Stable][i % 4]]];
      for (const [d, l, type] of halls) spots.push({ type, ...at(d, l), yaw: face, town: i, s: 1.25 });
      let n = big ? 11 : 6 + (TOWNS[i].guard > 2 ? 2 : 0);
      for (let tries = 0; n > 0 && tries < 200; tries++) {
        const p = at(40 + r() * (big ? 100 : 62), (r() - 0.5) * (big ? 190 : 130));
        if (this.sim.terrain.height(p.x, p.z) < 0.8 || spots.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < (q.type === BT.Keep ? 30 : 18))) continue;
        spots.push({ type: -1, ...p, yaw: r() * 6.28, town: i, s: 1.15 }); n--;
      }
    });
    this.townBlds = [];
    for (const type of new Set(spots.map((s) => s.type))) {
      const list = spots.filter((s) => s.type === type);
      const mesh = this.mk(type < 0 ? houseGeo() : buildingGeo(type), list.length);
      mesh.count = list.length;
      const dat = mesh.geometry.getAttribute('iData') as THREE.InstancedBufferAttribute;
      list.forEach((s, k) => { yawMatrix(mesh, k, s.x, this.heightAt(s.x, s.z) - 0.1, s.z, s.yaw, s.s); dat.setXYZW(k, (k * 0.37) % 1, 0, 0, 0); });
      this.townBlds.push({ mesh, town: list.map((s) => s.town) });
      this.dyn.add(mesh);
    }
    // a tall flag on each town's field
    const pole = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.16, 0.24, 17, 6).translate(0, 8.5, 0), new THREE.MeshStandardMaterial({ color: 0x4a3524, roughness: 0.9 }), TOWNS.length);
    pole.castShadow = true; pole.frustumCulled = false;
    const fl = flagGeometry('lowpoly');
    fl.setAttribute('iColor', new THREE.InstancedBufferAttribute(new Float32Array(TOWNS.length * 3).fill(1), 3));
    this.townFlags = new THREE.InstancedMesh(fl, this.mat, TOWNS.length);
    this.townFlags.frustumCulled = false; this.townFlags.castShadow = true;
    TOWNS.forEach((t, i) => yawMatrix(pole, i, t.x, this.heightAt(t.x, t.z), t.z, 0, 1));
    this.dyn.add(pole, this.townFlags);
    this.rings = [];
  }

  /** Repaint some rows of the map's colour wash after a town changes hands (all at once would drop frames). */
  private paintOwners(rows = OWN_N) {
    if (this.ownSeen !== this.world.ownership) { this.ownSeen = this.world.ownership; this.ownRow = 0; }
    const from = this.ownRow, to = this.ownRow = Math.min(OWN_N, from + rows);
    const towns = this.world.towns, d = this.ownTex.image.data as Uint8Array;
    for (let j = from; j < to; j++) for (let i = 0; i < OWN_N; i++) {
      const x = -HALF + (i + 0.5) / OWN_N * HALF * 2, z = -HALF + (j + 0.5) / OWN_N * HALF * 2;
      let a = Infinity, ta = NEUTRAL, other = Infinity;
      for (const t of towns) { const e = Math.hypot(t.x - x, t.z - z); if (e < a) { a = e; ta = t.owner; } }
      for (const t of towns) if (t.owner !== ta) other = Math.min(other, Math.hypot(t.x - x, t.z - z));
      const o = (j * OWN_N + i) * 4, c = OWNER_TINT[ta];
      const edge = smooth(70, 10, other - a); // a darker line where realms meet
      d[o] = c[0] * 255; d[o + 1] = c[1] * 255; d[o + 2] = c[2] * 255;
      d[o + 3] = 255 * (ta === NEUTRAL ? 0 : 0.34 + 0.3 * edge) * smooth(0, 34, other - a) * smooth(820, 480, a);
    }
    if (to === OWN_N) this.ownTex.needsUpdate = true;
  }

  render(alpha: number, dt: number, cam: CamInfo) {
    const c = this.camera, far = cam.dist;
    c.near = Math.max(1, Math.min(60, far * 0.03)); c.far = 2400 + far * 2.2;
    c.updateProjectionMatrix();
    this.roadW.value = this.fx.table * Math.max(0, far * 0.0024 - 2);
    if (this.ownSeen !== this.world.ownership || this.ownRow < OWN_N) this.paintOwners(8);
    const col = this.tmpC;
    for (const { mesh, town } of this.townBlds) {
      const a = mesh.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute;
      town.forEach((t, k) => { const q = this.teamCol[this.world.towns[t].owner]; a.setXYZ(k, q.r, q.g, q.b); });
      a.needsUpdate = true;
      mesh.visible = far < 800;
    }
    const fc = this.townFlags.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute;
    const size = 3.1 * Math.min(2.5, Math.max(1, far / 400));
    this.world.towns.forEach((t, k) => {
      // the old flag comes down and the new one goes up as the town is taken
      const turning = t.taker >= 0 && t.capture > 0.5, lvl = t.taker >= 0 ? Math.abs(1 - t.capture * 2) : 1;
      col.copy(this.teamCol[turning ? t.taker : t.owner]);
      fc.setXYZ(k, col.r, col.g, col.b);
      yawMatrix(this.townFlags, k, t.x, this.heightAt(t.x, t.z) + 3 + 11.5 * lvl - 5.6 * size, t.z, cam.yaw + Math.sin(this.time * 0.9 + k) * 0.25, size);
    });
    fc.needsUpdate = true; this.townFlags.instanceMatrix.needsUpdate = true;
    const banners = (this.fx as unknown as { banners: THREE.InstancedMesh }).banners;
    banners.visible = far < 1500;
    super.render(alpha, dt, cam);
  }
}
