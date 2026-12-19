import * as THREE from 'three';
import { BUILDING_TYPE_COUNT, TICK, UNIT_TYPE_COUNT, UT } from '../../core/config';
import type { Game } from '../../core/game';
import type { CamInfo } from '../../render/effects';
import { flagGeometry } from '../../render/models';
import { Scene3D } from '../../render/scene3d';
import { menDepthMaterial, menMaterial, shared } from './material';
import { buildingGeo, builderGeo, corpseGeo, houseGeo, unitGeo } from './models';

const MAX_BLD = 400;

function writeYaw(arr: Float32Array, k: number, x: number, y: number, z: number, yaw: number, s: number, sy = s) {
  const c = Math.cos(yaw) * s, n = Math.sin(yaw) * s;
  const o = k * 16;
  arr[o] = c; arr[o + 1] = 0; arr[o + 2] = -n; arr[o + 3] = 0;
  arr[o + 4] = 0; arr[o + 5] = sy; arr[o + 6] = 0; arr[o + 7] = 0;
  arr[o + 8] = n; arr[o + 9] = 0; arr[o + 10] = c; arr[o + 11] = 0;
  arr[o + 12] = x; arr[o + 13] = y; arr[o + 14] = z; arr[o + 15] = 1;
}

function hash01(i: number) {
  let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * "Men at arms": the standard battlefield, but every soldier, horse and building is rebuilt with
 * procedural textures (texture array), PBR shading, per-man variation and shader-driven animation.
 * Soldiers come in three detail levels: near (full model), mid (simplified, still animated, shadowed)
 * and far (boxes, no shadow).
 */
export class MenAtArmsScene extends Scene3D {
  // Fields set during buildStyle(), which the base constructor calls before subclass initialisers run,
  // so they are declared only (no initialisers that would overwrite them afterwards).
  declare protected menMat: THREE.MeshStandardMaterial;
  declare protected menDepth: THREE.MeshDepthMaterial;
  declare protected unitMid: THREE.InstancedMesh[];
  declare protected seeds: Float32Array;
  declare protected mvB: Float32Array;
  declare protected ftB: Float32Array;
  declare protected shB: Float32Array;
  declare protected batFt: Float32Array;
  declare protected batSh: Float32Array;
  declare protected batW: Float32Array;

  constructor(game: Game, container: HTMLElement) {
    super(game, container, 'lowpoly');
  }

  protected ensureMaterials() {
    if (!this.menMat) {
      this.menMat = menMaterial(this.renderer);
      this.menDepth = menDepthMaterial();
      const n = this.view.max;
      this.seeds = new Float32Array(n);
      for (let i = 0; i < n; i++) this.seeds[i] = hash01(i + 1);
      this.mvB = new Float32Array(n); this.ftB = new Float32Array(n); this.shB = new Float32Array(n);
      this.batFt = new Float32Array(1024); this.batSh = new Float32Array(1024); this.batW = new Float32Array(1024);
    }
  }

  protected mk(geo: THREE.BufferGeometry, count: number, shadow = true) {
    const col = new THREE.InstancedBufferAttribute(new Float32Array(count * 3).fill(1), 3);
    col.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iColor', col);
    const dat = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
    dat.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iData', dat);
    const m = new THREE.InstancedMesh(geo, this.menMat, count);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.customDepthMaterial = this.menDepth;
    m.frustumCulled = false;
    m.count = 0;
    m.castShadow = shadow;
    m.receiveShadow = true;
    return m;
  }

  protected buildStyle() {
    this.ensureMaterials();
    super.buildStyle();
    for (const m of [...this.unitMeshes, ...this.unitLow, ...this.bldMeshes, this.corpses, this.builderMesh]) {
      this.dyn.remove(m);
      m.geometry.dispose();
    }
    const max = this.view.max;
    const cap = (ty: number) => Math.ceil(max * (ty === UT.Siege ? 0.2 : 0.75));
    this.unitMeshes = []; this.unitMid = []; this.unitLow = [];
    for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
      this.unitMeshes.push(this.mk(unitGeo(ty, 0), cap(ty)));
      this.unitMid.push(this.mk(unitGeo(ty, 1), cap(ty)));
      this.unitLow.push(this.mk(unitGeo(ty, 2), cap(ty), false));
    }
    this.bldMeshes = [];
    for (let bt = 0; bt < BUILDING_TYPE_COUNT; bt++) this.bldMeshes.push(this.mk(buildingGeo(bt), MAX_BLD));
    this.corpses = this.mk(corpseGeo(), 2500, false);
    this.builderMesh = this.mk(builderGeo(), 600);
    this.dyn.add(...this.unitMeshes, ...this.unitMid, ...this.unitLow, ...this.bldMeshes, this.corpses, this.builderMesh);
  }

  protected buildVillages() {
    this.ensureMaterials();
    const w = this.sim;
    const houses = this.mk(houseGeo(), Math.max(1, w.villages.length));
    houses.count = w.villages.length;
    const arr = houses.instanceMatrix.array as Float32Array;
    w.villages.forEach((v, k) => writeYaw(arr, k, v.x, this.heightAt(v.x, v.z), v.z, k * 1.3, 1));
    this.dyn.add(houses);
    // village flag and capture ring work exactly like the standard look
    const fl = flagGeometry(this.style);
    const col = new THREE.InstancedBufferAttribute(new Float32Array(w.villages.length * 3).fill(1), 3);
    fl.setAttribute('iColor', col);
    this.flags = new THREE.InstancedMesh(fl, this.mat, w.villages.length);
    this.flags.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.flags.frustumCulled = false;
    this.flags.castShadow = true;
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

  render(alpha: number, dt: number, cam: CamInfo) {
    this.time += dt;
    shared.uTime.value = this.time;
    const w = this.sim, s = this.view;
    const table = this.fx.update(dt, cam);
    const bg = this.scene.background as THREE.Color;
    bg.copy(this.skyC).lerp(this.tableC, table);
    const fog = this.scene.fog as THREE.Fog;
    fog.color.copy(bg);
    fog.near = 380 + table * 900; fog.far = 1100 + table * 1600;
    (this.water.material as THREE.MeshLambertMaterial).color.copy(this.waterC).lerp(this.inkC, table);
    const pieces = table < 0.55;
    for (const m of this.unitMeshes) m.visible = pieces;
    for (const m of this.unitMid) m.visible = pieces;
    for (const m of this.unitLow) m.visible = pieces;
    this.corpses.visible = this.arrows.visible = this.stones.visible = pieces;
    this.treeMesh.visible = table < 0.5;
    this.sun.position.set(cam.x - 120, 220, cam.z + 70);
    this.sun.target.position.set(cam.x, 0, cam.z);

    // ---- per-battalion animation targets ----
    if (this.batFt.length < w.bats.length) { const n = w.bats.length * 2; this.batFt = new Float32Array(n); this.batSh = new Float32Array(n); this.batW = new Float32Array(n); }
    for (let id = 0; id < w.bats.length; id++) {
      const b = w.bats[id];
      if (!b) continue;
      const charge = b.type === UT.Cav && b.moving && b.engageBat >= 0;
      this.batFt[id] = b.melee >= 0 || charge ? 1 : 0;
      this.batW[id] = Math.max(1, Math.min(b.width, b.count));
      this.batSh[id] = b.type === UT.Archer && b.melee < 0 && !b.moving && (b.engageBat >= 0 || b.engageBld >= 0) ? 1 : 0;
    }

    // ---- units: three detail levels ----
    const time = this.time;
    const counts = [0, 0, 0, 0, 0], midCounts = [0, 0, 0, 0, 0], lowCounts = [0, 0, 0, 0, 0];
    const meshes = [this.unitMeshes, this.unitMid, this.unitLow];
    const cnts = [counts, midCounts, lowCounts];
    if (pieces) {
      const cam3 = this.camera;
      cam3.updateMatrixWorld();
      this.frustum.setFromProjectionMatrix(this.projView.multiplyMatrices(cam3.projectionMatrix, cam3.matrixWorldInverse));
      const pl = this.frustum.planes;
      const p0 = pl[0].normal, p1 = pl[1].normal, p2 = pl[2].normal, p3 = pl[3].normal;
      const d0 = pl[0].constant + 4, d1 = pl[1].constant + 4, d2 = pl[2].constant + 4, d3 = pl[3].constant + 4;
      const cx = cam3.position.x, cy = cam3.position.y, cz = cam3.position.z;
      const H = this.renderer.domElement.clientHeight;
      const lodFar = H * 0.24, lodFar2 = lodFar * lodFar;
      const lodNear = H * 0.075, lodNear2 = lodNear * lodNear;
      const mats = meshes.map((ms) => ms.map((m) => m.instanceMatrix.array as Float32Array));
      const cols = meshes.map((ms) => ms.map((m) => (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).array as Float32Array));
      const dats = meshes.map((ms) => ms.map((m) => (m.geometry.getAttribute('iData') as THREE.InstancedBufferAttribute).array as Float32Array));
      const caps = this.unitMeshes.map((m) => m.instanceMatrix.count);
      const ease = Math.min(1, dt * 5);
      const seeds = this.seeds, mvB = this.mvB, ftB = this.ftB, shB = this.shB, batFt = this.batFt, batSh = this.batSh, batW = this.batW;
      for (let i = 0; i < s.hi; i++) {
        if (!s.alive[i]) continue;
        const x = s.px[i] + (s.x[i] - s.px[i]) * alpha;
        const z = s.pz[i] + (s.z[i] - s.pz[i]) * alpha;
        const y = this.heightAt(x, z);
        if (p0.x * x + p0.y * y + p0.z * z + d0 < 0 || p1.x * x + p1.y * y + p1.z * z + d1 < 0 ||
            p2.x * x + p2.y * y + p2.z * z + d2 < 0 || p3.x * x + p3.y * y + p3.z * z + d3 < 0) continue;
        const ty = s.type[i];
        const ex = x - cx, ey = y - cy, ez = z - cz;
        const dd = ex * ex + ey * ey + ez * ez;
        const lod = dd < lodNear2 ? 0 : dd < lodFar2 ? 1 : 2;
        const cnt = cnts[lod];
        const k = cnt[ty];
        if (k >= caps[ty]) continue;
        cnt[ty]++;
        const seed = seeds[i];
        const sc = ty === UT.Siege ? 1 : 0.95 + 0.09 * seed;
        const sy = ty === UT.Siege ? 1 : sc * (0.95 + 0.1 * ((seed * 7.31) % 1));
        writeYaw(mats[lod][ty], k, x, y, z, s.face[i], sc, sy);
        const bi = s.bat[i];
        const b = w.bats[bi];
        const c = b && b.selected ? this.teamSel[s.team[i]] : this.teamCol[s.team[i]];
        const col = cols[lod][ty], o = k * 3;
        col[o] = c.r; col[o + 1] = c.g; col[o + 2] = c.b;
        mvB[i] += ((s.moving[i] ? 1 : 0) - mvB[i]) * ease;
        // in melee only the front ranks level their pikes / swing; those behind hold pikes slanted over them
        let ft = batFt[bi];
        if (ft > 0 && ty <= UT.Sword) {
          const rank = (s.slot[i] / batW[bi]) | 0;
          ft *= ty === UT.Pike ? (rank < 4 ? 1 : rank < 6 ? 0.45 : 0.2) : (rank < 3 ? 1 : 0.3);
        }
        ftB[i] += (ft - ftB[i]) * ease;
        shB[i] += (batSh[bi] - shB[i]) * ease;
        const dat = dats[lod][ty], q = k * 4;
        dat[q] = seed; dat[q + 1] = mvB[i]; dat[q + 2] = ftB[i]; dat[q + 3] = shB[i];
      }
    }
    const flush = (m: THREE.InstancedMesh, n: number) => {
      m.count = n;
      if (!n) return;
      m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, n * 16); m.instanceMatrix.needsUpdate = true;
      const ca = m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute;
      ca.clearUpdateRanges(); ca.addUpdateRange(0, n * 3); ca.needsUpdate = true;
      const da = m.geometry.getAttribute('iData') as THREE.InstancedBufferAttribute;
      da.clearUpdateRanges(); da.addUpdateRange(0, n * 4); da.needsUpdate = true;
    };
    meshes.forEach((ms, l) => ms.forEach((m, ty) => flush(m, cnts[l][ty])));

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
      (m.geometry.getAttribute('iData') as THREE.InstancedBufferAttribute).setXYZW(k, hash01(b.id + 7), 0, 0, 0);
    }
    this.bldMeshes.forEach((m, bt) => {
      m.count = Math.min(MAX_BLD, bc[bt]);
      m.instanceMatrix.needsUpdate = true;
      (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).needsUpdate = true;
      (m.geometry.getAttribute('iData') as THREE.InstancedBufferAttribute).needsUpdate = true;
    });

    // ---- builders: walk cycle while walking, hammering while building ----
    {
      const arr = this.builderMesh.instanceMatrix.array as Float32Array;
      const col = this.builderMesh.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute;
      const dat = this.builderMesh.geometry.getAttribute('iData') as THREE.InstancedBufferAttribute;
      let n = 0;
      for (const b of w.builders) {
        if (!b.alive || n >= 600) continue;
        const x = b.px + (b.x - b.px) * alpha, z = b.pz + (b.z - b.pz) * alpha;
        writeYaw(arr, n, x, this.heightAt(x, z), z, Math.atan2(b.dx, b.dz), 1);
        const c = this.teamCol[b.team];
        col.setXYZ(n, c.r, c.g, c.b);
        dat.setXYZW(n, hash01(b.id + 99), b.state === 'walk' || b.state === 'flee' ? 1 : 0, b.state === 'build' ? 1 : 0, 0);
        n++;
      }
      this.builderMesh.count = n;
      this.builderMesh.instanceMatrix.needsUpdate = true;
      col.needsUpdate = true; dat.needsUpdate = true;
    }

    // ---- projectiles ----
    let na = 0, ns = 0;
    const tm = this.tmpM, q = this.tmpQ, dir = this.tmpV;
    const one = new THREE.Vector3(1, 1, 1), at = new THREE.Vector3();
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
        tm.compose(at.set(x, y, z), q, one);
        this.arrows.setMatrixAt(na++, tm);
      }
    }
    this.arrows.count = na; this.arrows.instanceMatrix.needsUpdate = true;
    this.stones.count = ns; this.stones.instanceMatrix.needsUpdate = true;

    // ---- corpses ----
    const cd = this.corpseData, CN = 2500;
    for (const d of s.deaths) {
      const o = this.corpseHead * 5;
      cd[o] = d.x; cd[o + 1] = d.z; cd[o + 2] = Math.random() * 6.28; cd[o + 3] = this.time; cd[o + 4] = d.team;
      this.corpseHead = (this.corpseHead + 1) % CN;
    }
    s.deaths.length = 0;
    let nc = 0;
    const carr = this.corpses.instanceMatrix.array as Float32Array;
    const ccol = this.corpses.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute;
    const cdat = this.corpses.geometry.getAttribute('iData') as THREE.InstancedBufferAttribute;
    for (let k = 0; k < CN; k++) {
      const o = k * 5;
      if (cd[o + 3] < 0) continue;
      const age = this.time - cd[o + 3];
      if (age > 40) { cd[o + 3] = -1; continue; }
      const sink = age > 30 ? (age - 30) / 10 * 0.4 : 0;
      writeYaw(carr, nc, cd[o], this.heightAt(cd[o], cd[o + 1]) - sink, cd[o + 1], cd[o + 2], 1);
      const c = this.teamCol[cd[o + 4]];
      ccol.setXYZ(nc, c.r * 0.45, c.g * 0.45, c.b * 0.45);
      cdat.setXYZW(nc, hash01(k + 5), 0, 0, 0);
      nc++;
    }
    this.corpses.count = nc;
    this.corpses.instanceMatrix.needsUpdate = true;
    ccol.needsUpdate = true; cdat.needsUpdate = true;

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
    void time;
    this.renderer.render(this.scene, this.camera);
  }
}
