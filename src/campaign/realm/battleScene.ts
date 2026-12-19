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
  private landFor(town: { x: number; z: number } | null) {
    const t = this.sim.terrain, data = makeLandData(t, []), c = data.ctrl.image.data as unknown as Uint8Array, n = t.n;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = (j * n + i) * 4;
      c[k + 1] = town ? Math.round(255 * Math.min(1, Math.max(0, (88 - Math.hypot(-t.extent + i * t.res - town.x, -t.extent + j * t.res - town.z)) / 40))) : 0;
      c[k + 2] = 0;
    }
    return data;
  }

  /**
   * Show another battle. A generator so the work can be spread over a few frames behind the clouds:
   * each step takes some tens of milliseconds.
   */
  *swap(game: Game, town: { x: number; z: number } | null, neutralSide: number): Generator<void> {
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
    this.corpseData.fill(-1);
    this.mvB.fill(0); this.ftB.fill(0); this.shB.fill(0);
    this.heightAt = (x, z) => this.sim.terrain.height(x, z);
    yield;

    const old = { ground: this.groundMesh, trees: this.treeMesh, grass: this.grass, water: this.water.material as THREE.Material, data: this.data };
    const t = this.sim.terrain;
    this.data = this.landFor(town);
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
    super.render(alpha, dt, cam);
    if (this.trash.length && --this.trashIn <= 0) { for (const f of this.trash) f(); this.trash.length = 0; }
  }

  get gpu() { const i = this.renderer.info; return { geometries: i.memory.geometries, textures: i.memory.textures, programs: i.programs?.length ?? 0 }; }
}
