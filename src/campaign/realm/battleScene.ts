// The battlefield renderer: the main game's Realistic look, kept alive for the whole session. Going from one battle to
// the next swaps the land and the armies only, so the generated textures, soldier models, shaders and the WebGL context
// are made once.
import * as THREE from 'three';
import type { Game } from '../../core/game';
import { Grass } from '../../looks/realistic/grass';
import { makeLandData } from '../../looks/realistic/ground';
import { menDepthMaterial, menMaterial, shared } from '../../looks/realistic/menMaterial';
import { RealisticScene } from '../../looks/realistic/scene';
import { waterMaterial } from '../../looks/realistic/water';
import { BT } from '../../core/config';
import { Gear, LADDERS, LADDER_GAP } from '../../core/siege';
import { WALL_PARTS } from '../../core/walls';
import { LOOKS, PIECE } from './streets';
import { BAILEY, CHAPEL, COTTAGE, CROFT, FIRE, GARDEN, MARKETPLACE, PEN, RACK, RAMSHED, TENT, TIMBER, TOWERYARD, TOWNHOUSE, WALL_R, WELL, YARD, pileOf } from './battle';
import { basketGeo, bridgeGeo, cartGeo, craneGeo, debrisGeo, fireGeo, gardenGeo, ladderGeo, loadGeo, penGeo, pileGeo, ramGeo, ramLogGeo, siegeTowerGeo, tentGeo, timberGeo, trestleGeo, wellGeo, woodpileGeo } from './siegeModels';
import { baileyGeo, barnGeo, chapelGeo, churchGeo, cottageGeo, fenceGeo, frameGeo, gabledGeo, hutGeo, longhouseGeo, marketGeo, merchantGeo, narrowGeo, scaffoldGeo, townhouseGeo, treeGeo, yardGeo } from './townModels';
import { doorGeo, gateGeo, rubbleGeo, wallGeo } from './wallModels';

const FLAME = new THREE.Color(1, 0.42, 0.1), SOOT = new THREE.Color(0.09, 0.08, 0.075), HAZE = new THREE.Color(0.62, 0.6, 0.57);
/** Cloth of towns that belong to nobody: undyed wool. */
const NEUTRAL_DEEP = new THREE.Color().setRGB(0.3, 0.235, 0.12), NEUTRAL_FLAG = new THREE.Color(0xc2a867);

interface Puffs { update(dt: number): void; emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, s0: number, s1: number, a0: number, c: THREE.Color, drag?: number): void; }
/** Heights of the houses (m) by kind, and of the main game's buildings by type. */
const TALL = [5.8, 8.6, 4.6, 31.8], TALL_B = [17, 5, 8.5, 9, 8, 8, 9, 16];
/** Spare colours for swapping sides about (see applyLight). */
const SCRATCH = [0, 1].map(() => [new THREE.Color(), new THREE.Color()]);

/** Meshes for what stands still in a town or a camp, after the houses, the yard, frames and scaffolding. */
enum M { Frame = 5, Scaffold, Tent, Campfire, Timber, Crane, Debris, Pile, Garden, Well, Pen, Woodpile, Trestle, Ladder, Ram, RamLog, Tower, Longhouse, Hut, Gabled, Narrow, Merchant, Chapel, Barn, Bailey, Fence, Tree }
/** Which house it is, by how far it has come and how it was laid out. */
const houseMesh = (kind: number, look: number, k: number) => (kind === COTTAGE ? [COTTAGE, M.Longhouse, M.Hut, M.Narrow][look] : look === 3 ? ((k * 0.618) % 1 < 0.42 ? M.Merchant : M.Gabled) : TOWNHOUSE);
const mostOf: Partial<Record<M, number>> = { [M.Longhouse]: 120, [M.Hut]: 304, [M.Gabled]: 90, [M.Narrow]: 120, [M.Merchant]: 70, [M.Chapel]: 1, [M.Barn]: 14, [M.Bailey]: 1, [M.Fence]: 1400, [M.Tree]: 900 };
/** Tilled land as a picture: this many dots across, over a square reaching this far from the town. */
const CROP_N = 1024, CROP_R = 335;
/** Meshes for what moves. */
enum V { Ladder, Ram, RamLog, Tower, Bridge, Cart, Load, Basket }

/** The parts of Effects that remember the last battle (private there; reset here instead of building a new one). */
interface FxInner {
  sim: unknown; view: unknown; lastSim: number; stampAcc: number; decayAcc: number;
  vis: Map<number, unknown>; bldAlive: Set<unknown>;
  wear: { acc: Float32Array; decay(s: number): void; upload(): void };
  dust: Puffs; sparks: Puffs; cDust: THREE.Color; cSmoke: THREE.Color;
  teamCol: THREE.Color[]; teamSel: THREE.Color[];
}

export class BattleScene extends RealisticScene {
  // `declare`: the base constructor calls overridden methods before field initialisers would run
  declare private groundMesh: THREE.Mesh | undefined;
  declare private town: { x: number; z: number } | null;
  declare private flagCols: THREE.Color[];
  declare private neutral: number;
  /** Whose each side is (BLUE 0, RED 1, NEUTRAL -1): its colours go by that. */
  declare private factions: readonly number[];
  /** Wall, gatehouse, doors shut, doors open, rubble. */
  declare private walls: THREE.InstancedMesh[] | undefined;
  declare private graves: WeakMap<object, { data: Float32Array; head: number }> | undefined;
  /** Cottages, town houses, markets, churches (by obstacle kind), then bare frames and scaffolding. */
  declare private houses: THREE.InstancedMesh[] | undefined;
  declare private housed: unknown;
  declare private stage: number;
  /** Siege gear on the move, carts, loads on shoulders. */
  declare private movers: THREE.InstancedMesh[] | undefined;
  declare private gearAt: Map<number, { x: number; z: number; yaw: number }> | undefined;
  declare private houseMat: THREE.Material | undefined;
  declare private houseDepth: THREE.Material | undefined;
  declare private cropTex: THREE.DataTexture | undefined;
  declare private cropped: unknown;
  /** Fields being painted anew. */
  declare private sowing: Generator<void> | undefined;
  /** How much trodden ground has been drawn. */
  declare private paths: number;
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

  /** Streets and doorsteps, as far as anybody has walked them. */
  private worn() {
    const t = this.sim.terrain, n = t.n, out = new Float32Array(n * n);
    for (const q of this.sim.trod) {
      const R = q.r + 2.2, i0 = Math.max(0, Math.ceil((q.x - R + t.extent) / t.res)), i1 = Math.min(n - 1, Math.floor((q.x + R + t.extent) / t.res)), j0 = Math.max(0, Math.ceil((q.z - R + t.extent) / t.res)), j1 = Math.min(n - 1, Math.floor((q.z + R + t.extent) / t.res));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const v = q.k * Math.min(1, Math.max(0, (R - Math.hypot(i * t.res - t.extent - q.x, j * t.res - t.extent - q.z)) / 2.4)); if (v > out[j * n + i]) out[j * n + i] = v; }
    }
    return out;
  }

  /** Trodden ground: the town's streets, the practice yard and the road. */
  private tread(data: ReturnType<typeof makeLandData>, town: { x: number; z: number } | null) {
    const t = this.sim.terrain, c = data.ctrl.image.data as unknown as Uint8Array, n = t.n, R = this.road, yard = this.sim.obstacles.find((o) => o.kind === YARD), worn = town ? this.worn() : null;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = (j * n + i) * 4, x = -t.extent + i * t.res, z = -t.extent + j * t.res;
      let dirt = worn ? worn[j * n + i] : 0;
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
  /** The same for what has been trodden since. */
  private treadMore(from: number) {
    const t = this.sim.terrain, c = this.data.ctrl.image.data as unknown as Uint8Array, n = t.n, T = this.sim.trod;
    for (let k = from; k < T.length; k++) {
      const q = T[k], R = q.r + 2.2, i0 = Math.max(0, Math.ceil((q.x - R + t.extent) / t.res)), i1 = Math.min(n - 1, Math.floor((q.x + R + t.extent) / t.res)), j0 = Math.max(0, Math.ceil((q.z - R + t.extent) / t.res)), j1 = Math.min(n - 1, Math.floor((q.z + R + t.extent) / t.res));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const o = (j * n + i) * 4 + 1, v = Math.round(255 * q.k * Math.min(1, Math.max(0, (R - Math.hypot(i * t.res - t.extent - q.x, j * t.res - t.extent - q.z)) / 2.4))); if (v > c[o]) c[o] = v; }
    }
    this.data.ctrl.needsUpdate = true;
  }
  /** Fields and gardens: long strips side by side, a little crooked, every one a bit different. */
  private *sow(data: ReturnType<typeof makeLandData>, town: { x: number; z: number } | null): Generator<void> {
    const crops = this.sim.crops, N = CROP_N, k = N / (2 * CROP_R);
    this.cropped = crops;
    if (!town || !crops.length) return;
    this.cropTex ??= Object.assign(new THREE.DataTexture(new Uint8Array(N * N * 4), N, N, THREE.RGBAFormat), { minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, anisotropy: 8 });
    const px = this.cropTex.image.data as unknown as Uint8Array, hash = (v: number) => { const q = Math.sin(v * 127.1) * 43758.5; return q - Math.floor(q); };
    px.fill(0);
    let t0 = performance.now();
    for (const q of crops) {
      // a little at a time: nobody should notice
      if (performance.now() - t0 > 1.5) { yield; t0 = performance.now(); }
      const c = Math.cos(q.yaw), s = Math.sin(q.yaw), R = Math.hypot(q.w, q.d) / 2 + 1, beds = q.crop === 3, W = beds ? 1.7 : 7.4, id = q.x * 0.37 + q.z * 0.71;
      const i0 = Math.max(0, Math.floor((q.x - R - town.x + CROP_R) * k)), i1 = Math.min(N - 1, Math.ceil((q.x + R - town.x + CROP_R) * k)), j0 = Math.max(0, Math.floor((q.z - R - town.z + CROP_R) * k)), j1 = Math.min(N - 1, Math.ceil((q.z + R - town.z + CROP_R) * k));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const dx = (i + 0.5) / k - CROP_R + town.x - q.x, dz = (j + 0.5) / k - CROP_R + town.z - q.z, v = dx * s + dz * c;
        // ox teams swing round at the ends, so the strips bend like a drawn-out S
        const u = dx * c - dz * s + (beds ? 0 : Math.sin((v / q.d) * Math.PI * 2) * q.d * 0.014), e = Math.min(q.w / 2 - Math.abs(u), q.d / 2 - Math.abs(v) + (beds ? 0 : hash(Math.floor((u + q.w / 2) / W) + id) * -5));
        if (e < -0.6) continue;
        const t = (u + q.w / 2) / W, n = Math.floor(t), f = t - n, edge = Math.min(1, (e + 0.6) / 1.2), gap = Math.min(1, (0.5 - Math.abs(f - 0.5)) * W / (beds ? 0.5 : 0.9)), h = hash(n + id);
        let r = 0, g = 0, b = 0;
        if (beds) { if (h < 0.5) r = 0.75; else g = 0.8; r = Math.max(r, 0.45); } else if (h < 0.1) g = 0.25; else { const a = (0.72 + 0.28 * hash(n + id + 5)) * (0.35 + 0.65 * gap); if (q.crop === 0) r = a * (0.82 + 0.18 * Math.sin(u * 2.2)); else if (q.crop === 1) g = a; else b = a; if (gap < 0.5 && q.crop) r = 0.25; }
        const o = (j * N + i) * 4, m = 1 - edge;
        px[o] = px[o] * m + r * 255 * edge; px[o + 1] = px[o + 1] * m + g * 255 * edge; px[o + 2] = px[o + 2] * m + b * 255 * edge; px[o + 3] = 255;
      }
    }
    this.cropTex.needsUpdate = true;
    data.crop.value = this.cropTex; data.cropBox.value.set(town.x, town.z, CROP_R);
  }
  /** Dirt only where a town stands, and no beach at the edge of the field: the country goes on. */
  private *landFor(town: { x: number; z: number } | null): Generator<void, ReturnType<typeof makeLandData>> {
    const data = makeLandData(this.sim.terrain, [], false);
    yield;
    this.tread(data, town);
    yield;
    this.sowing = undefined;
    yield* this.sow(data, town);
    return data;
  }

  /**
   * Show another battle. A generator so the work can be spread over a few frames behind the clouds:
   * each step takes some tens of milliseconds.
   */
  *swap(game: Game, town: { x: number; z: number } | null, factions: readonly number[], road: BattleScene['road'] = null): Generator<void> {
    const neutralSide = factions.indexOf(-1);
    this.road = road;
    const was = this.graves?.get(this.sim);
    if (was) was.head = this.corpseHead;
    this.sim = game.sim;
    this.view = game.view;
    this.town = town;
    this.paths = game.sim.trod.length;
    const fx = this.fx as unknown as FxInner;
    fx.sim = game.sim; fx.view = game.view;
    fx.lastSim = -1; fx.stampAcc = fx.decayAcc = 0;
    fx.vis.clear(); fx.bldAlive.clear();
    fx.wear.acc.fill(0); fx.wear.decay(0); fx.wear.upload();
    fx.dust.update(99); fx.sparks.update(99);
    this.flagCols ??= fx.teamCol.map((c) => c.clone());
    this.neutral = neutralSide; this.factions = factions;
    for (let s = 0; s < 2; s++) {
      fx.teamCol[s].copy(factions[s] < 0 ? NEUTRAL_FLAG : this.flagCols[factions[s] ?? s]);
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

  protected bigness(b: { type: number; size: number; look?: number }) { return b.type === BT.Farm || (b.look ?? -1) >= 0 ? 0 : b.size; }

  protected applyLight(W: number) {
    super.applyLight(W);
    const F = this.factions;
    if (!F) return;
    const col = SCRATCH[0], sel = SCRATCH[1];
    for (let i = 0; i < 2; i++) { col[i].copy(this.teamCol[i]); sel[i].copy(this.teamSel[i]); }
    for (let s = 0; s < 2; s++) {
      if (F[s] < 0) { this.teamCol[s].copy(NEUTRAL_DEEP); this.teamSel[s].copy(NEUTRAL_DEEP).lerp(new THREE.Color(1, 1, 0.75), 0.55); }
      else if (F[s] !== s && col[F[s]]) { this.teamCol[s].copy(col[F[s]]); this.teamSel[s].copy(sel[F[s]]); }
    }
  }

  render(alpha: number, dt: number, cam: { x: number; z: number; dist: number; yaw: number }) {
    if (!this.sowing && this.town && this.cropped !== this.sim.crops) this.sowing = this.sow(this.data, this.town);
    if (this.sowing?.next().done) this.sowing = undefined;
    this.placeWalls();
    this.placeMovers(alpha, dt);
    if (dt > 0) this.smoke(dt, cam);
    super.render(alpha, dt, cam);
    if (this.trash.length && --this.trashIn <= 0) { for (const f of this.trash) f(); this.trash.length = 0; }
  }

  /** Everything in a town that is not one of the main game's buildings. Only redone when something has changed. */
  private placeHouses() {
    const w = this.sim, H = this.houses!, ring = w.ring;
    let stage = w.obstacles.length * 7;
    for (const o of w.obstacles) stage += o.built + o.kind * 3 + o.hp * 1.7 + Math.round(o.fire * 12) + (o.mend ?? -0.3) * 1.3 + o.x * 0.01;
    for (const b of w.buildings) { if (b.alive) stage += b.progress * 5; if (!this.bigness(b)) stage += (b.hp / b.maxHp) * 3 + Math.round(b.fire * 12) * 1.1 + b.look * 7 + (b.alive ? 2 : 0); }
    if (ring) ring.raised.forEach((v, k) => { stage += v * 11 + ring.mend[k] * 3 + (ring.parts[k].alive ? 2 : 0); });
    for (const q of w.crews) stage += q.x * 0.013 + q.z * 0.017;
    if (this.housed === w && this.stage === stage) return;
    if (this.housed === w && w.trod.length > this.paths) { this.treadMore(this.paths); this.paths = w.trod.length; }
    this.housed = w; this.stage = stage;
    const n = H.map(() => 0), m = new THREE.Matrix4(), sc = new THREE.Vector3();
    const put = (i: number, x: number, z: number, yaw: number, sx: number, sy: number, sz: number, q: number, cut = 0, ruin = 0, fire = 0, col: THREE.Color | null = null, y = 0, tilt = 0) => {
      const k = n[i], g = H[i].geometry;
      if (k >= H[i].instanceMatrix.count) return;
      n[i]++;
      m.makeRotationY(yaw);
      if (tilt) m.multiply(this.tiltM.makeRotationX(tilt));
      H[i].setMatrixAt(k, m.scale(sc.set(sx, sy, sz)).setPosition(x, this.heightAt(x, z) + y, z));
      (g.getAttribute('iColor') as THREE.InstancedBufferAttribute).setXYZ(k, col?.r ?? 1, col?.g ?? 1, col?.b ?? 1);
      (g.getAttribute('iData') as THREE.InstancedBufferAttribute).setXYZW(k, q, cut, ruin, fire);
    };
    const scaffold = (x: number, z: number, yaw: number, sx: number, sy: number, sz: number) => put(M.Scaffold, x, z, yaw, sx, sy, sz, 0.5);
    const near = (o: { x: number; z: number; yaw: number }, u: number, v: number) => { const c = Math.cos(o.yaw), q = Math.sin(o.yaw); return [o.x + u * c + v * q, o.z - u * q + v * c] as const; };
    const raise = (x: number, z: number, yaw: number, c: number, s: number, up: number) => { scaffold(x - 0.2 * c, z + 0.2 * s, yaw, 19.4, 7.6, 10.6); scaffold(x + 12.4 * c, z - 12.4 * s, yaw, 8.4, 5.4, 8); if (up > 0.25) scaffold(x - 12.2 * c, z + 12.2 * s, yaw, 8.4, Math.min(19, 4 + 26 * up), 8.4); };
    for (const b of w.buildings) {
      if (this.bigness(b) || (!b.alive && !this.cut)) continue;
      // the church that is the heart of a place grows from a chapel, inside the new walls; barns stand for the farms
      const yaw = Math.atan2(b.fx, b.fz), part = b.alive && b.progress < 1 ? b.progress : 1, ruin = !b.alive ? 1 : Math.max(0, 0.9 * (1 - b.hp / b.maxHp)), q = (b.id * 0.37) % 1;
      if (b.type === BT.Farm) { put(M.Barn, b.x, b.z, yaw, 1, 1, 1, q, part < 1 ? 0.3 + 8 * part : 0, ruin, b.fire); if (b.alive && part < 1) scaffold(b.x, b.z, yaw, 16, 5, 8.4); continue; }
      if (b.look < 0.7) put(M.Chapel, b.x, b.z, yaw, 1, 1, 1, q, part < 1 ? 0.3 + 10.5 * part : 0, ruin, b.fire);
      if (b.look > 0) { const up = b.look * part; put(CHAPEL, b.x, b.z, yaw, 1, 1, 1, q, up < 1 ? 0.2 + TALL[CHAPEL] * up : 0, ruin, b.fire); if (up < 1 && b.alive) raise(b.x, b.z, yaw, Math.cos(yaw), Math.sin(yaw), up); }
    }
    w.obstacles.forEach((o, k) => {
      const look = o.look ?? 0, mesh = o.kind <= TOWNHOUSE ? houseMesh(o.kind, look, k) : o.kind;
      const q = (k * 0.618) % 1, home = o.kind <= TOWNHOUSE, a = !home ? 1 : (0.95 + q * 0.07) * (o.kind === TOWNHOUSE ? [1, 1.36, 0.74, 1][look] : 1), b = home ? 0.92 + ((k * 0.37) % 1) * 0.18 : 1;
      // ground it covers, seen from its ridge
      const [W, D] = home ? (look === 3 ? [LOOKS[3][0], LOOKS[3][1]] : LOOKS[look]) : o.kind === CHAPEL ? [30, 9] : [9, 9], ridge = look === 3 && home ? o.yaw + Math.PI / 2 : o.yaw, len = Math.max(W, D), span = Math.min(W, D);
      if (o.built <= 0) return;
      if (o.kind === YARD) { put(YARD, o.x, o.z, o.yaw, 1, 1, 1, q); return; }
      if (o.kind >= TENT) { this.campThing(o, q, put, near); return; }
      const flat = o.hp <= 0, hurt = flat ? 0 : 1 - o.hp, tall = mesh === M.Merchant ? 12 : mesh === M.Gabled ? 9.2 : mesh === M.Narrow ? 6.4 : TALL[o.kind];
      let up = o.built;
      if (flat) {
        // a burnt-out shell, until the crew has cleared it and builds anew inside
        const v = o.mend ?? 0;
        if (v < 0.35) { put(mesh, o.x, o.z, o.yaw, a, b, 1, q, 0, 1, o.fire); put(M.Debris, o.x, o.z, ridge, len / 4.6, 1.2, span / 3.4, q); }
        if (v <= 0.12) return;
        up = (v - 0.12) / 0.88;
      }
      if (up >= 1) {
        put(mesh, o.x, o.z, o.yaw, a, b, 1, q, 0, hurt > 0.03 ? Math.min(0.95, hurt) : 0, o.fire);
        if (o.mend !== undefined) { if (o.kind === MARKETPLACE) return; scaffold(o.x, o.z, o.yaw, W + 0.9, o.kind === CHAPEL ? 7.5 : 4.6, D + 0.9); return; }
        // firewood and barrels against the back wall
        if (o.kind === COTTAGE && hurt < 0.3 && k % 3 === 0) { const [x, z] = near(o, -W * 0.2, -D / 2 - 0.45); put(M.Woodpile, x, z, o.yaw + Math.PI, 1, 1, 1, q); }
        return;
      }
      // foundation, then timbers, then walls and roof closing from below
      if (o.kind === COTTAGE) {
        if (up > 0.1 && up < 0.93) put(M.Frame, o.x, o.z, ridge, len / 9.3, b, span / 5.1, q, 0.3 + 5.6 * Math.min(1, (up - 0.1) / 0.3));
        put(mesh, o.x, o.z, o.yaw, a, b, 1, q, up < 0.35 ? 0.34 : 0.34 + (tall - 0.34) * ((up - 0.35) / 0.65));
        if (up > 0.25) scaffold(o.x, o.z, o.yaw, W + 0.8, 3.6, D + 0.8);
        return;
      }
      put(mesh, o.x, o.z, o.yaw, a, b, 1, q, 0.15 + tall * up);
      if (o.kind === TOWNHOUSE) scaffold(o.x, o.z, o.yaw, W + 1.4, tall * 0.68, D + 1.4);
      else if (o.kind === CHAPEL) { const c = Math.cos(o.yaw), s = Math.sin(o.yaw); raise(o.x, o.z, o.yaw, c, s, up); }
    });
    for (const b of w.buildings) if (b.alive && b.type < BT.Wall && b.progress < 1) { const r = b.radius * (b.type === BT.Tower ? 2.5 : 2); if (this.bigness(b)) scaffold(b.x, b.z, Math.atan2(b.fx, b.fz), r, b.type === BT.Tower ? 9 : 5.2, r); }
    // wherever crews work: materials, and a hoist for the tall things
    w.crews.forEach((q, i) => {
      const p = pileOf(q), a = (q.x * 1.7 + q.z) % 6.28;
      put(M.Pile, p.x, p.z, a, 1, 1, 1, (i * 0.37) % 1);
      if (q.h) { const c = a + 2.2, d = q.r + 1.5, x = q.x + Math.sin(c) * d, z = q.z + Math.cos(c) * d; put(M.Crane, x, z, c + Math.PI, 1, Math.max(0.85, q.h / 8), 1, 0.4); }
    });
    if (ring) ring.parts.forEach((p, k) => {
      const v = ring.mend[k] >= 0 ? ring.mend[k] : ring.raised[k];
      if (!(v > 0 && v < 1)) return;
      const yaw = ring.yaw(ring.angleOf(k)), c = Math.cos(yaw), s = Math.sin(yaw);
      for (const l of [-0.25, 0.25]) scaffold(p.x + c * l * PIECE, p.z - s * l * PIECE, yaw, PIECE / 2 - 0.4, 6.6, 4.4);
    });
    H.forEach((h, i) => {
      h.count = n[i];
      h.instanceMatrix.needsUpdate = (h.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).needsUpdate = (h.geometry.getAttribute('iData') as THREE.InstancedBufferAttribute).needsUpdate = true;
    });
  }

  private tiltM = new THREE.Matrix4();
  /** Things in the siege camp, and yards between the houses. */
  private campThing(o: Game['sim']['obstacles'][number], q: number, put: (i: number, x: number, z: number, yaw: number, sx: number, sy: number, sz: number, q: number, cut?: number, ruin?: number, fire?: number, col?: THREE.Color | null, y?: number, tilt?: number) => void, near: (o: { x: number; z: number; yaw: number }, u: number, v: number) => readonly [number, number]) {
    const col = this.teamCol[o.team ?? 1 - this.sim.townTeam] ?? null, ruin = o.hp <= 0 ? 1 : o.hp < 0.97 ? 1 - o.hp : 0;
    if (o.kind === BAILEY) put(M.Bailey, o.x, o.z, o.yaw, 1, 1, 1, q, 0, 0, 0, col);
    else if (o.kind === CROFT) {
      // a fence on one side (the neighbour has the other) and across the far end; beds by the house, fruit trees further down
      const W = o.long!, D = o.deep!, n = Math.max(1, Math.round(D / 4)), m = Math.max(1, Math.round(W / 4));
      if (o.look! >= 3) {
        // an orchard or a paddock inside the walls, fenced all round
        for (const s of [-1, 1]) {
          for (let i = 0; i < n; i++) { const [x, z] = near(o, (s * W) / 2, ((i + 0.5) / n - 0.5) * D); put(M.Fence, x, z, o.yaw + Math.PI / 2, D / n / 4, 1, 1, q); }
          for (let i = 0; i < m; i++) { if (s > 0 && i === m >> 1) continue; const [x, z] = near(o, ((i + 0.5) / m - 0.5) * W, (s * D) / 2); put(M.Fence, x, z, o.yaw, W / m / 4, 1, 1, q); }
        }
        if (o.look === 4) { const [x, z] = near(o, W * 0.2, -D * 0.25); put(M.Pen, x, z, o.yaw, 1, 1, 1, q); return; }
        const a = Math.max(1, Math.floor((W - 3) / 6.5)), b = Math.max(1, Math.floor((D - 3) / 6.5));
        for (let i = 0; i < a; i++) for (let j = 0; j < b; j++) { const h = (q * 13 + i * 0.618 + j * 0.382) % 1, [x, z] = near(o, ((i + 0.5) / a - 0.5) * (W - 3) + (h - 0.5) * 1.2, ((j + 0.5) / b - 0.5) * (D - 3)); put(M.Tree, x, z, h * 6, 0.8 + h * 0.35, 0.75 + ((h * 7) % 1) * 0.4, 0.8 + h * 0.35, h); }
        return;
      }
      if (q < 0.85) for (let i = 0; i < n; i++) { const [x, z] = near(o, -W / 2, ((i + 0.5) / n - 0.5) * D); put(M.Fence, x, z, o.yaw + Math.PI / 2, D / n / 4, 1, 1, q); }
      for (let i = 0; i < m; i++) { const [x, z] = near(o, ((i + 0.5) / m - 0.5) * W, -D / 2); put(M.Fence, x, z, o.yaw, W / m / 4, 1, 1, q); }
      if (o.look! < 0) return;
      if (o.look === 0 && W > 4.8) { const [x, z] = near(o, 0, D / 2 - 2.9); put(M.Garden, x, z, o.yaw, 1, 1, 1, q); }
      if (D > 11) for (let i = 0; i < (o.look === 2 ? 1 : W > 9 ? 4 : 2); i++) { const h = (q * 17 + i * 0.618) % 1, [x, z] = near(o, (W > 9 ? (i % 2 ? 0.27 : -0.27) : 0) * W, -D / 2 + (o.look === 2 ? D * 0.7 : 2.4 + (W > 9 ? i >> 1 : i) * 4.6)); put(M.Tree, x, z, h * 6, 0.75 + h * 0.4, 0.75 + ((h * 7) % 1) * 0.4, 0.75 + h * 0.4, h); }
    } else if (o.kind === TENT) put(M.Tent, o.x, o.z, o.yaw, 1, 1, 1, q, 0, ruin, o.fire, col);
    else if (o.kind === FIRE) put(M.Campfire, o.x, o.z, o.yaw, 1, 1, 1, q);
    else if (o.kind === TIMBER) put(M.Timber, o.x, o.z, o.yaw, 1, 1, 1, q);
    else if (o.kind === GARDEN || o.kind === WELL || o.kind === PEN) put(o.kind === GARDEN ? M.Garden : o.kind === WELL ? M.Well : M.Pen, o.x, o.z, o.yaw, 1, 1, 1, q, 0, ruin, o.fire);
    else if (o.kind === RACK) {
      // one ladder after another, laid across the trestles
      put(M.Trestle, o.x, o.z, o.yaw, 1, 1, 1, q);
      for (let k = 0; k < LADDERS; k++) {
        const v = o.built * LADDERS - k;
        if (v <= 0) break;
        const [x, z] = near(o, -1.9 + k * 0.76, -3.75);
        put(M.Ladder, x, z, o.yaw, 1, 1, 1, q, v < 1 ? 7.5 * v + 0.1 : 0, 0, 0, null, 1, Math.PI / 2);
      }
    } else if (o.kind === RAMSHED) {
      put(M.Ram, o.x, o.z, o.yaw, 1, 1, 1, q, o.built < 1 ? 0.3 + 3.6 * o.built : 0);
      if (o.built > 0.7) put(M.RamLog, o.x, o.z, o.yaw, 1, 1, 1, q);
    } else if (o.kind === TOWERYARD) put(M.Tower, o.x, o.z, o.yaw, 1, 1, 1, q, o.built < 1 ? 0.5 + 13 * o.built : 0, 0, 0, col);
  }

  /** Ladders, rams and towers in their bearers' hands or against the wall; carts; loads on shoulders. */
  private placeMovers(alpha: number, dt: number) {
    const w = this.sim, ring = w.ring, mv = this.movers!, n = mv.map(() => 0), m = new THREE.Matrix4(), t = this.tiltM, at = this.gearAt!, T = this.view.time;
    const put = (i: number, x: number, y: number, z: number, yaw: number, tilt = 0, col: THREE.Color | null = null) => {
      const k = n[i], g = mv[i].geometry;
      if (k >= mv[i].instanceMatrix.count) return;
      n[i]++;
      m.makeRotationY(yaw);
      if (tilt) m.multiply(t.makeRotationX(tilt));
      mv[i].setMatrixAt(k, m.setPosition(x, y, z));
      (g.getAttribute('iColor') as THREE.InstancedBufferAttribute).setXYZ(k, col?.r ?? 1, col?.g ?? 1, col?.b ?? 1);
      (g.getAttribute('iData') as THREE.InstancedBufferAttribute).setXYZW(k, (k * 0.37) % 1, 0, 0, 0);
    };
    const ease = 1 - Math.exp(-dt * 5);
    for (const b of w.batList) {
      if (!b.gear || !b.count) continue;
      const yaw = Math.atan2(b.dx, b.dz);
      let p = at.get(b.id);
      if (!p || Math.hypot(p.x - b.ax, p.z - b.az) > 40) at.set(b.id, p = { x: b.ax, z: b.az, yaw });
      p.x += (b.ax - p.x) * ease; p.z += (b.az - p.z) * ease;
      p.yaw += Math.atan2(Math.sin(yaw - p.yaw), Math.cos(yaw - p.yaw)) * ease;
      const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw), y = (x: number, z: number) => this.heightAt(x, z);
      if (b.gear === Gear.Ladders) for (let k = 0; k < LADDERS; k++) {
        const l = ((k + 0.5) / LADDERS - 0.5) * b.frontage * 0.9, x = p.x - fz * l - fx * 6.6, z = p.z + fx * l - fz * 6.6;
        put(V.Ladder, x, y(x, z) + 1.55, z, p.yaw, Math.PI / 2);
      } else if (b.gear === Gear.Ram) {
        const hit = b.engageBld >= 0 ? Math.max(0, Math.sin(T * 2.6)) * 1.5 - 0.7 : 0, x = p.x - fx * 1.2, z = p.z - fz * 1.2;
        put(V.Ram, x, y(x, z), z, p.yaw); put(V.RamLog, x + fx * hit, y(x, z), z + fz * hit, p.yaw);
      } else { const x = p.x + fx * 4.2, z = p.z + fz * 4.2; put(V.Tower, x, y(x, z), z, p.yaw, 0, this.teamCol[b.team]); put(V.Bridge, x + fx * 2, y(x, z) + 7.6, z + fz * 2, p.yaw, -1.45); }
    }
    if (ring) for (const d of ring.docks) {
      const o = ring.point(d.a, ring.r), c = ring.point(d.a, 0), yaw = Math.atan2(c.x - o.x, c.z - o.z), up = d.up * d.up * (3 - 2 * d.up);
      if (d.kind === Gear.Ladders) for (let k = 0; k < LADDERS; k++) { const f = ring.point(d.a, ring.r + 3.2, (k - (LADDERS - 1) / 2) * LADDER_GAP), u = Math.min(1, up * (0.75 + ((k * 0.37) % 1) * 0.5)); put(V.Ladder, f.x, this.heightAt(f.x, f.z), f.z, yaw, -1.45 + 1.69 * u); }
      else { const f = ring.point(d.a, ring.r + 5.4 - 1.1 * up), h = ring.point(d.a, ring.r + 3.4 - 1.1 * up), y = this.heightAt(f.x, f.z); put(V.Tower, f.x, y, f.z, yaw, 0, this.teamCol[d.team]); put(V.Bridge, h.x, y + 7.6, h.z, yaw, -1.45 + 1.95 * up); }
    }
    for (const b of w.builders) {
      if (!b.load || !b.alive) continue;
      const x = b.px + (b.x - b.px) * alpha, z = b.pz + (b.z - b.pz) * alpha;
      put(b.load === 2 ? V.Cart : b.load === 1 ? V.Load : V.Basket, x, this.heightAt(x, z), z, Math.atan2(b.dx, b.dz));
    }
    mv.forEach((q, i) => {
      q.count = n[i];
      if (n[i]) q.instanceMatrix.needsUpdate = (q.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).needsUpdate = (q.geometry.getAttribute('iData') as THREE.InstancedBufferAttribute).needsUpdate = true;
    });
  }

  /** Smoke from chimneys, campfires and burning roofs; dust where something comes down or is being built. */
  private smoke(dt: number, cam: { x: number; z: number; dist: number }) {
    const w = this.sim, fx = this.fx as unknown as FxInner, R = Math.random, far = 130 + cam.dist;
    for (const f of w.falls) for (let i = 0; i < f.r * 6; i++) {
      const a = R() * 6.28, d = R() * f.r, x = f.x + Math.sin(a) * d, z = f.z + Math.cos(a) * d;
      fx.dust.emit(x, this.heightAt(x, z) + R() * 4, z, Math.sin(a) * 4, 0.6 + R() * 2, Math.cos(a) * 4, 3 + R() * 4, 2.5, 9, 0.5, i % 3 ? fx.cDust : fx.cSmoke, 0.9);
    }
    w.falls.length = 0;
    const burn = (x: number, z: number, fire: number, h: number, wide = 3.6) => {
      for (let n = fire * dt * 16; n > R(); n--) { const a = x + (R() - 0.5) * wide, b = z + (R() - 0.5) * wide; fx.sparks.emit(a, this.heightAt(a, b) + h * (0.3 + R() * 0.7), b, 0.4, 4 + R() * 3, 0.2, 0.5 + R() * 0.4, 1.1, 0.3, 1.1, FLAME, 0.6); }
      if (R() < fire * dt * 5) fx.dust.emit(x + R() - 0.5, this.heightAt(x, z) + h, z + R() - 0.5, 0.9 + R() * 0.5, 2.6 + R() * 1.4, 0.4, 7 + R() * 4, 1.6, 10, 0.62, SOOT, 0.12);
    };
    for (const b of w.buildings) if (b.fire > 0.05) burn(b.x, b.z, b.fire, 4);
    w.obstacles.forEach((o, k) => {
      if (o.fire > 0.05) { burn(o.x, o.z, o.fire, o.hp > 0 ? 4.4 : 1, o.kind <= TOWNHOUSE ? 6.5 : 3.6); return; }
      if (Math.abs(o.x - cam.x) + Math.abs(o.z - cam.z) > far) return;
      if (o.kind === FIRE) { burn(o.x, o.z, 0.16, 0.9); return; }
      if (o.kind > TOWNHOUSE || o.built < 1 || o.hp < 0.8 || k % 3 || R() > dt * 0.9) return;
      const c = Math.cos(o.yaw), s = Math.sin(o.yaw), up = o.kind === TOWNHOUSE, narrow = o.look === 3, u = narrow ? (up ? 1.1 : 0) : up ? -2 : 0, v = narrow ? -2.2 : up ? 1 : 0, x = o.x + u * c + v * s, z = o.z - u * s + v * c;
      fx.dust.emit(x, this.heightAt(x, z) + (up ? (narrow ? 9.2 : 8.4) : 5.4), z, 0.5, 0.8 + R() * 0.4, 0.2, 5 + R() * 3, 0.5, 3.2, 0.3, HAZE, 0.1);
    });
    for (const q of w.crews) if (w.builders.length && R() < dt * 0.5) { const x = q.x + (R() - 0.5) * q.r, z = q.z + (R() - 0.5) * q.r; fx.dust.emit(x, this.heightAt(x, z) + 1, z, 0.2, 0.3, 0, 2, 0.6, 2.4, 0.25, fx.cDust, 0.5); }
  }

  private placeWalls() {
    if (!this.walls) {
      this.walls = [wallGeo(), gateGeo(), doorGeo(false), doorGeo(true), rubbleGeo()].map((g) => this.mk(g, WALL_PARTS));
      const most = [160, 260, 4, 2, 1, 40, 90, 44, 20, 8, 24, 60, 60, 120, 40, 50, 120, 16, 120, 12, 12, 12, 160, 200, 160];
      this.cut = TALL_B;
      this.houseMat = menMaterial(false, true); this.houseDepth = menDepthMaterial(false, true);
      this.houses = [cottageGeo(), townhouseGeo(), marketGeo(), churchGeo(), yardGeo(), frameGeo(), scaffoldGeo(), tentGeo(), fireGeo(), timberGeo(), craneGeo(), debrisGeo(), pileGeo(), gardenGeo(), wellGeo(), penGeo(), woodpileGeo(), trestleGeo(), ladderGeo(), ramGeo(), ramLogGeo(), siegeTowerGeo(), longhouseGeo(), hutGeo(), gabledGeo(), narrowGeo(), merchantGeo(), chapelGeo(), barnGeo(), baileyGeo(), fenceGeo(), treeGeo()].map((g, i) => this.mk(g, mostOf[i as M] ?? most[i]));
      this.movers = [ladderGeo(), ramGeo(), ramLogGeo(), siegeTowerGeo(), bridgeGeo(), cartGeo(), loadGeo(), basketGeo()].map((g, i) => this.mk(g, [140, 8, 8, 12, 12, 20, 80, 60][i]));
      this.gearAt = new Map();
      for (const q of [...this.walls, ...this.houses, ...this.bldMeshes]) { q.material = this.houseMat; q.customDepthMaterial = this.houseDepth as THREE.MeshDepthMaterial; }
      this.dyn.add(...this.walls, ...this.houses, ...this.movers);
    }
    this.placeHouses();
    const ring = this.sim.ring, n = [0, 0, 0, 0, 0], m4 = new THREE.Matrix4();
    const put = (m: number, x: number, z: number, yaw: number, cut = 0, ruin = 0) => {
      const me = this.walls![m], k = n[m]++, col = this.teamCol[ring!.team], g = me.geometry;
      me.setMatrixAt(k, m4.makeRotationY(yaw).setPosition(x, this.heightAt(x, z), z));
      (g.getAttribute('iColor') as THREE.InstancedBufferAttribute).setXYZ(k, col.r, col.g, col.b);
      (g.getAttribute('iData') as THREE.InstancedBufferAttribute).setXYZW(k, (k * 0.37) % 1, cut, ruin, 0);
    };
    if (ring) ring.parts.forEach((p, i) => {
      const yaw = ring.yaw(ring.angleOf(i));
      const up = ring.raised[i];
      if (up < 1) { if (up > 0) put(p.type === BT.Wall ? 0 : 1, p.x, p.z, yaw, 0.2 + (p.type === BT.Wall ? 9.4 : 14.6) * up); return; }
      if (!p.alive) {
        // the crew builds up through the rubble
        const v = ring.mend[i];
        if (v < 0.6) put(4, p.x, p.z, yaw);
        if (v > 0) put(p.type === BT.Wall ? 0 : 1, p.x, p.z, yaw, 0.2 + (p.type === BT.Wall ? 9.4 : 14.6) * v);
        return;
      }
      const q = p as unknown as { hp: number; maxHp: number }, hurt = Math.max(0, 1 - q.hp / q.maxHp) * 0.55;
      if (p.type === BT.Wall) { put(0, p.x, p.z, yaw, 0, hurt); return; }
      put(1, p.x, p.z, yaw, 0, hurt);
      // the doors swing open for the town's own men
      const own = ring.open || ring.forced[i] || this.sim.batList.some((b) => b.team === ring.team && b.wide > 0 && Math.hypot(b.ax - p.x, b.az - p.z) < 40);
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
