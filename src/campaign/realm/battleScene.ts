// The battlefield renderer: the main game's Realistic look, kept alive for the whole session. Going from one battle to
// the next swaps the land and the armies only, so the generated textures, soldier models, shaders and the WebGL context
// are made once.
import * as THREE from 'three';
import type { Game } from '../../core/game';
import { Grass } from '../../looks/realistic/grass';
import { makeLandData } from '../../looks/realistic/ground';
import { shared } from '../../looks/realistic/menMaterial';
import { RealisticScene } from '../../looks/realistic/scene';
import { waterMaterial } from '../../looks/realistic/water';
import { BT } from '../../core/config';
import { WALL_PARTS } from '../../core/walls';
import { CHAPEL, COTTAGE, TOWNHOUSE, WALL_R, YARD } from './battle';
import { churchGeo, frameGeo, marketGeo, scaffoldGeo, townhouseGeo, yardGeo } from './townModels';
import { PIECE, cottageGeo, doorGeo, gateGeo, rubbleGeo, wallGeo } from './wallModels';

/** Cloth of towns that belong to nobody: undyed wool. */
const NEUTRAL_DEEP = new THREE.Color().setRGB(0.3, 0.235, 0.12), NEUTRAL_FLAG = new THREE.Color(0xc2a867);

/** The parts of Effects that remember the last battle (private there; reset here instead of building a new one). */
interface FxInner {
  sim: unknown; view: unknown; lastSim: number; stampAcc: number; decayAcc: number;
  vis: Map<number, unknown>; bldAlive: Set<unknown>;
  wear: { acc: Float32Array; decay(s: number): void; upload(): void };
  dust: { update(dt: number): void }; sparks: { update(dt: number): void };
  teamCol: THREE.Color[]; teamSel: THREE.Color[];
}

export class BattleScene extends RealisticScene {
  // `declare`: the base constructor calls overridden methods before field initialisers would run
  declare private groundMesh: THREE.Mesh | undefined;
  declare private town: { x: number; z: number } | null;
  declare private flagCols: THREE.Color[];
  declare private neutral: number;
  /** Wall, gatehouse, doors shut, doors open, rubble. */
  declare private walls: THREE.InstancedMesh[] | undefined;
  declare private graves: WeakMap<object, { data: Float32Array; head: number }> | undefined;
  /** Cottages, town houses, markets, churches (by obstacle kind), then bare frames and scaffolding. */
  declare private houses: THREE.InstancedMesh[] | undefined;
  declare private housed: unknown;
  declare private stage: number;
  /** How far the town reaches (trodden ground). */
  declare private reach: number;
  /** A road across the field (army visits) or out of the town gate. */
  road: { x: number; z: number; dx: number; dz: number } | null = null;
  private trash: (() => void)[] = [];
  private trashIn = 0;

  // no villages, no voxel style here
  protected buildVillages() { this.flags = null; this.rings = []; }
  setStyle() { /* one style only */ }

  protected lowpolyTerrain() {
    const m = super.lowpolyTerrain();
    this.groundMesh = m as unknown as THREE.Mesh;
    return m;
  }

  /** Trodden ground: the town as far as it reaches, and the road. */
  private tread(data: ReturnType<typeof makeLandData>, town: { x: number; z: number } | null) {
    const t = this.sim.terrain, c = data.ctrl.image.data as unknown as Uint8Array, n = t.n, R = this.road, yard = this.sim.obstacles.find((o) => o.kind === YARD);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = (j * n + i) * 4, x = -t.extent + i * t.res, z = -t.extent + j * t.res;
      let dirt = town ? Math.min(1, Math.max(0, (this.reach - Math.hypot(x - town.x, z - town.z)) / Math.min(24, this.reach * 0.5))) : 0;
      if (yard) {
        const u = Math.abs((x - yard.x) * Math.cos(yard.yaw) - (z - yard.z) * Math.sin(yard.yaw)), v = (x - yard.x) * Math.sin(yard.yaw) + (z - yard.z) * Math.cos(yard.yaw);
        dirt = Math.max(dirt, Math.min(1, Math.max(0, Math.min(26 - u, 22 - Math.abs(v - 6)) / 7)));
      }
      if (R) {
        const a = (x - R.x) * R.dx + (z - R.z) * R.dz, l = -(x - R.x) * R.dz + (z - R.z) * R.dx + Math.sin(a * 0.021) * Math.min(9, Math.abs(a) * 0.05);
        if (!town || a > 0) dirt = Math.max(dirt, Math.min(1, Math.max(0, (6.5 - Math.abs(l)) / 3)));
      }
      c[k + 1] = Math.round(255 * dirt);
      c[k + 2] = 0;
    }
    data.ctrl.needsUpdate = true;
  }
  private reachOf(sim: Game['sim'], town: { x: number; z: number } | null) {
    let r = 34;
    if (town) for (const o of sim.obstacles) if (o.kind !== YARD) r = Math.max(r, Math.min(WALL_R + 1, Math.hypot(o.x - town.x, o.z - town.z) + 16));
    return sim.ring && sim.ring.gaps < WALL_PARTS / 2 ? WALL_R + 1 : r;
  }

  /** Dirt only where a town stands, and no beach at the edge of the field: the country goes on. */
  private *landFor(town: { x: number; z: number } | null): Generator<void, ReturnType<typeof makeLandData>> {
    const data = makeLandData(this.sim.terrain, [], false);
    yield;
    this.tread(data, town);
    return data;
  }

  /**
   * Show another battle. A generator so the work can be spread over a few frames behind the clouds:
   * each step takes some tens of milliseconds.
   */
  *swap(game: Game, town: { x: number; z: number } | null, neutralSide: number, road: BattleScene['road'] = null): Generator<void> {
    this.road = road;
    const was = this.graves?.get(this.sim);
    if (was) was.head = this.corpseHead;
    this.sim = game.sim;
    this.view = game.view;
    this.town = town;
    this.reach = this.reachOf(game.sim, town);
    const fx = this.fx as unknown as FxInner;
    fx.sim = game.sim; fx.view = game.view;
    fx.lastSim = -1; fx.stampAcc = fx.decayAcc = 0;
    fx.vis.clear(); fx.bldAlive.clear();
    fx.wear.acc.fill(0); fx.wear.decay(0); fx.wear.upload();
    fx.dust.update(99); fx.sparks.update(99);
    this.flagCols ??= fx.teamCol.map((c) => c.clone());
    this.neutral = neutralSide;
    for (let s = 0; s < 2; s++) {
      fx.teamCol[s].copy(s === neutralSide ? NEUTRAL_FLAG : this.flagCols[s]);
      fx.teamSel[s].copy(fx.teamCol[s]).lerp(new THREE.Color(1, 1, 0.75), 0.5);
    }
    // every field keeps its own dead for as long as it exists
    this.graves ??= new WeakMap();
    const dead = this.graves.get(game.sim) ?? { data: new Float32Array(this.corpseData.length).fill(-1), head: 0 };
    this.graves.set(game.sim, dead);
    this.corpseData = dead.data; this.corpseHead = dead.head;
    this.mvB.fill(0); this.ftB.fill(0); this.shB.fill(0);
    this.heightAt = (x, z) => this.sim.terrain.height(x, z);
    yield;

    const old = { ground: this.groundMesh, trees: this.treeMesh, grass: this.grass, water: this.water.material as THREE.Material, data: this.data };
    const t = this.sim.terrain;
    this.data = yield* this.landFor(town);
    yield;
    if (old.ground) this.dyn.remove(old.ground);
    this.dyn.add(this.lowpolyTerrain());
    yield;
    this.dyn.remove(old.trees);
    this.dyn.add(this.treeMesh = this.trees());
    yield;
    if (old.grass) this.dyn.remove(old.grass.mesh);
    this.grass = new Grass(this.land, this.data, this.fx.ground, t, shared.uWx);
    this.dyn.add(this.grass.mesh);
    this.waterMat = waterMaterial(this.land, this.data, this.fx.ground, t, this.sunDirNow, this.wx);
    this.water.material = this.waterMat;
    this.waterMat.uniforms.uTable = this.fx.ground.uTable;

    // free the old land once the new one has been drawn (by then the shader programs are shared, not rebuilt)
    this.trash.push(() => {
      old.ground?.geometry.dispose();
      for (const m of [old.ground?.material].flat()) (m as THREE.Material | undefined)?.dispose();
      const mats = new Set<THREE.Material>();
      old.trees.traverse((o) => { const m = o as THREE.InstancedMesh; if (m.isInstancedMesh) { m.geometry.dispose(); mats.add(m.material as THREE.Material); m.dispose(); } });
      for (const m of mats) if (m !== this.mat) m.dispose();
      if (old.grass) { old.grass.mesh.geometry.dispose(); (old.grass.mesh.material as THREE.Material).dispose(); }
      old.water.dispose();
      old.data.height.dispose(); old.data.ctrl.dispose();
    });
    this.trashIn = 4;
  }

  protected applyLight(W: number) {
    super.applyLight(W);
    const s = this.neutral;
    if (s === undefined || s < 0) return;
    this.teamCol[s].copy(NEUTRAL_DEEP);
    this.teamSel[s].copy(NEUTRAL_DEEP).lerp(new THREE.Color(1, 1, 0.75), 0.55);
  }

  render(alpha: number, dt: number, cam: { x: number; z: number; dist: number; yaw: number }) {
    this.placeWalls();
    super.render(alpha, dt, cam);
    if (this.trash.length && --this.trashIn <= 0) { for (const f of this.trash) f(); this.trash.length = 0; }
  }

  /** Everything in a town that is not one of the main game's buildings. Only redone when something has changed. */
  private placeHouses() {
    const w = this.sim, H = this.houses!, ring = w.ring;
    let stage = w.obstacles.length * 7;
    for (const o of w.obstacles) stage += o.built + o.kind * 3;
    for (const b of w.buildings) if (b.alive) stage += b.progress * 5;
    if (ring) for (const v of ring.raised) stage += v * 11;
    if (this.housed === w && this.stage === stage) return;
    const reach = this.reachOf(w, this.town);
    if (this.housed === w && reach > this.reach + 3) { this.reach = Math.min(reach, this.reach + 6); this.tread(this.data, this.town); }
    this.housed = w; this.stage = stage;
    const n = H.map(() => 0), m = new THREE.Matrix4(), sc = new THREE.Vector3();
    const put = (i: number, x: number, z: number, yaw: number, sx: number, sy: number, sz: number, q: number) => {
      const k = n[i], g = H[i].geometry;
      if (k >= H[i].instanceMatrix.count) return;
      n[i]++;
      H[i].setMatrixAt(k, m.makeRotationY(yaw).scale(sc.set(sx, sy, sz)).setPosition(x, this.heightAt(x, z), z));
      (g.getAttribute('iColor') as THREE.InstancedBufferAttribute).setXYZ(k, 1, 1, 1);
      (g.getAttribute('iData') as THREE.InstancedBufferAttribute).setXYZW(k, q, 0, 0, 0);
    };
    const scaffold = (x: number, z: number, yaw: number, sx: number, sy: number, sz: number) => put(6, x, z, yaw, sx, sy, sz, 0.5);
    w.obstacles.forEach((o, k) => {
      const q = (k * 0.618) % 1, up = 0.05 + 0.95 * o.built, home = o.kind <= TOWNHOUSE, a = home ? 0.92 + q * 0.16 : 1, b = home ? 0.9 + ((k * 0.37) % 1) * 0.25 : 1;
      if (o.built <= 0) return;
      put(o.kind, o.x, o.z, o.yaw, a, b * up, 1, q);
      if (o.built >= 1) return;
      if (o.kind === COTTAGE) { put(5, o.x, o.z, o.yaw, a, b * Math.min(1, o.built * 4), 1, q); if (o.built > 0.25) scaffold(o.x, o.z, o.yaw, 5, 3.4, 4.1); } else if (o.kind === TOWNHOUSE) scaffold(o.x, o.z, o.yaw, 5.8, 5.6, 5);
      else if (o.kind === CHAPEL) { const c = Math.cos(o.yaw), s = Math.sin(o.yaw); scaffold(o.x + 0.9 * c, o.z - 0.9 * s, o.yaw, 9.6, 5.5, 6.6); scaffold(o.x - 4.2 * c, o.z + 4.2 * s, o.yaw, 4.2, 11, 4.2); }
    });
    for (const b of w.buildings) if (b.alive && b.type < BT.Wall && b.progress < 1) { const r = b.radius * (b.type === BT.Tower ? 2.5 : 2); if (b.type !== BT.Farm) scaffold(b.x, b.z, Math.atan2(b.fx, b.fz), r, b.type === BT.Tower ? 9 : 5.2, r); }
    if (ring) ring.parts.forEach((p, k) => {
      const v = ring.raised[k];
      if (!(v > 0 && v < 1)) return;
      const yaw = Math.atan2(p.x - ring.x, p.z - ring.z), c = Math.cos(yaw), s = Math.sin(yaw);
      for (const l of [-0.25, 0.25]) scaffold(p.x + c * l * PIECE, p.z - s * l * PIECE, yaw, PIECE / 2 - 0.4, 6.6, 4.4);
    });
    H.forEach((h, i) => {
      h.count = n[i];
      h.instanceMatrix.needsUpdate = (h.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).needsUpdate = (h.geometry.getAttribute('iData') as THREE.InstancedBufferAttribute).needsUpdate = true;
    });
  }

  private placeWalls() {
    if (!this.walls) {
      this.walls = [wallGeo(), gateGeo(), doorGeo(false), doorGeo(true), rubbleGeo()].map((g) => this.mk(g, WALL_PARTS));
      const most = [340, 200, 4, 2, 1, 12, 60];
      this.houses = [cottageGeo(), townhouseGeo(), marketGeo(), churchGeo(), yardGeo(), frameGeo(), scaffoldGeo()].map((g, i) => this.mk(g, most[i]));
      this.dyn.add(...this.walls, ...this.houses);
    }
    this.placeHouses();
    const ring = this.sim.ring, n = [0, 0, 0, 0, 0], m4 = new THREE.Matrix4(), size = new THREE.Vector3();
    const put = (m: number, x: number, z: number, yaw: number, up = 1) => {
      const me = this.walls![m], k = n[m]++, col = this.teamCol[ring!.team], g = me.geometry;
      me.setMatrixAt(k, m4.makeRotationY(yaw).scale(size.set(1, up, 1)).setPosition(x, this.heightAt(x, z), z));
      (g.getAttribute('iColor') as THREE.InstancedBufferAttribute).setXYZ(k, col.r, col.g, col.b);
      (g.getAttribute('iData') as THREE.InstancedBufferAttribute).setXYZW(k, (k * 0.37) % 1, 0, 0, 0);
    };
    if (ring) ring.parts.forEach((p, i) => {
      const yaw = Math.atan2(p.x - ring.x, p.z - ring.z);
      const up = ring.raised[i];
      if (up < 1) { if (up > 0) put(p.type === BT.Wall ? 0 : 1, p.x, p.z, yaw, 0.04 + 0.96 * up); return; }
      if (!p.alive) { put(4, p.x, p.z, yaw); return; }
      if (p.type === BT.Wall) { put(0, p.x, p.z, yaw); return; }
      put(1, p.x, p.z, yaw);
      // the doors swing open for the town's own men
      const own = ring.open || this.sim.batList.some((b) => b.team === ring.team && b.wide > 0 && Math.hypot(b.ax - p.x, b.az - p.z) < 40);
      put(own ? 3 : 2, p.x, p.z, yaw);
    });
    this.walls.forEach((m, i) => {
      m.count = n[i];
      if (!n[i]) return;
      m.instanceMatrix.needsUpdate = true;
      (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).needsUpdate = true;
      (m.geometry.getAttribute('iData') as THREE.InstancedBufferAttribute).needsUpdate = true;
    });
  }

  get gpu() { const i = this.renderer.info; return { geometries: i.memory.geometries, textures: i.memory.textures, programs: i.programs?.length ?? 0 }; }
}
