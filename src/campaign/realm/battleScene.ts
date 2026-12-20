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
import { cottageGeo, doorGeo, gateGeo, rubbleGeo, wallGeo } from './wallModels';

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
  declare private houses: THREE.InstancedMesh | undefined;
  declare private housed: unknown;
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

  /** Dirt only where a town stands, and no beach at the edge of the field: the country goes on. */
  private *landFor(town: { x: number; z: number } | null): Generator<void, ReturnType<typeof makeLandData>> {
    const t = this.sim.terrain, data = makeLandData(t, [], false), c = data.ctrl.image.data as unknown as Uint8Array, n = t.n;
    yield;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = (j * n + i) * 4;
      const x = -t.extent + i * t.res, z = -t.extent + j * t.res, R = this.road;
      let dirt = town ? Math.min(1, Math.max(0, (96 - Math.hypot(x - town.x, z - town.z)) / 40)) : 0;
      if (R) {
        const a = (x - R.x) * R.dx + (z - R.z) * R.dz, l = -(x - R.x) * R.dz + (z - R.z) * R.dx + Math.sin(a * 0.021) * Math.min(9, Math.abs(a) * 0.05);
        if (!town || a > 0) dirt = Math.max(dirt, Math.min(1, Math.max(0, (6.5 - Math.abs(l)) / 3)));
      }
      c[k + 1] = Math.round(255 * dirt);
      c[k + 2] = 0;
    }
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

  private placeWalls() {
    if (!this.walls) {
      this.walls = [wallGeo(), gateGeo(), doorGeo(false), doorGeo(true), rubbleGeo()].map((g) => this.mk(g, WALL_PARTS));
      this.houses = this.mk(cottageGeo(), 140);
      this.dyn.add(...this.walls, this.houses);
    }
    if (this.housed !== this.sim) {
      this.housed = this.sim;
      const h = this.houses!, col = h.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute, dat = h.geometry.getAttribute('iData') as THREE.InstancedBufferAttribute, m = new THREE.Matrix4(), sc = new THREE.Vector3();
      h.count = Math.min(140, this.sim.obstacles.length);
      for (let k = 0; k < h.count; k++) {
        const o = this.sim.obstacles[k], q = (k * 0.618) % 1;
        h.setMatrixAt(k, m.makeRotationY(o.yaw).scale(sc.set(0.92 + q * 0.2, 0.9 + ((k * 0.37) % 1) * 0.3, 1)).setPosition(o.x, this.heightAt(o.x, o.z), o.z));
        col.setXYZ(k, 1, 1, 1); dat.setXYZW(k, q, 0, 0, 0);
      }
      h.instanceMatrix.needsUpdate = col.needsUpdate = dat.needsUpdate = true;
    }
    const ring = this.sim.ring, n = [0, 0, 0, 0, 0], m4 = new THREE.Matrix4();
    const put = (m: number, x: number, z: number, yaw: number, drop: number) => {
      const me = this.walls![m], k = n[m]++, col = this.teamCol[ring!.team], g = me.geometry;
      me.setMatrixAt(k, m4.makeRotationY(yaw).setPosition(x, this.heightAt(x, z) - drop, z));
      (g.getAttribute('iColor') as THREE.InstancedBufferAttribute).setXYZ(k, col.r, col.g, col.b);
      (g.getAttribute('iData') as THREE.InstancedBufferAttribute).setXYZW(k, (k * 0.37) % 1, 0, 0, 0);
    };
    if (ring) ring.parts.forEach((p) => {
      const yaw = Math.atan2(p.x - ring.x, p.z - ring.z);
      if (!p.alive) { put(4, p.x, p.z, yaw, 0); return; }
      if (p.type === BT.Wall) { put(0, p.x, p.z, yaw, 0); return; }
      put(1, p.x, p.z, yaw, 0);
      // the doors swing open for the town's own men
      const own = ring.open || this.sim.batList.some((b) => b.team === ring.team && b.wide > 0 && Math.hypot(b.ax - p.x, b.az - p.z) < 40);
      put(own ? 3 : 2, p.x, p.z, yaw, 0);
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
