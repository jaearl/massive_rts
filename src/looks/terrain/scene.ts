import * as THREE from 'three';
import type { Game } from '../../core/game';
import { rng } from '../../core/terrain';
import { Scene3D } from '../../render/scene3d';
import type { CamInfo } from '../../render/effects';
import { groundGeometry, groundMaterial, LandData, makeLandData } from './ground';
import { Grass } from './grass';
import { LandTextures, makeTextures } from './textures';
import { broadleaf, conifer, treeMaterial } from './trees';
import { waterMaterial } from './water';

interface TreeTile { near: THREE.InstancedMesh[]; far: THREE.InstancedMesh[]; cx: number; cz: number; r: number; }

/** Distance (m, camera to tile edge) inside which trees use the detailed model. */
const TREE_LOD = 170;

/**
 * "Living land": the Standard renderer with a new ground, grass, trees and water, all generated at startup.
 */
export class LivingLand extends Scene3D {
  // `declare` so these are not reset after the base constructor (which already calls buildStyle)
  declare protected tex: LandTextures;
  declare protected data: LandData;
  declare protected grass: Grass | null;
  declare protected tiles: TreeTile[];
  declare protected timeU: { value: number };
  declare protected sunDir: THREE.Vector3;
  declare protected waterMat: THREE.ShaderMaterial;

  constructor(game: Game, container: HTMLElement) {
    super(game, container, 'lowpoly');
    this.tex = makeTextures(this.renderer);
    this.data = makeLandData(this.sim.terrain, this.sim.villages);
    this.timeU = { value: 0 };
    this.sunDir = new THREE.Vector3(-120, 220, 70).normalize();
    this.grass = null;
    this.tiles = [];
    this.buildStyle();
  }

  protected buildStyle() {
    if (!this.tex) return; // first call comes from the base constructor, before our resources exist
    super.buildStyle();
    const t = this.sim.terrain;
    this.waterMat = waterMaterial(this.tex, this.data, this.fx.ground, t, this.sunDir);
    (this.water.material as THREE.Material).dispose();
    this.water.material = this.waterMat;
    this.water.renderOrder = 1;
    if (this.style === 'lowpoly') {
      this.grass = new Grass(this.tex, this.data, this.fx.ground, t);
      this.dyn.add(this.grass.mesh);
    } else this.grass = null;
  }

  protected lowpolyTerrain(): any {
    if (!this.tex) return new THREE.Group();
    const t = this.sim.terrain;
    const m = new THREE.Mesh(groundGeometry(t), groundMaterial(this.tex, this.data, this.fx.ground, t));
    m.receiveShadow = true;
    return m;
  }

  protected trees() {
    const group = new THREE.Group();
    if (!this.tex) return group;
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
    const TILES = 12, size = (ext * 2) / TILES;
    const byTile: number[][] = Array.from({ length: TILES * TILES }, () => []);
    for (let k = 0; k < spots.length; k += 3) {
      const ti = Math.min(TILES - 1, Math.floor((spots[k] + ext) / size)), tj = Math.min(TILES - 1, Math.floor((spots[k + 1] + ext) / size));
      byTile[tj * TILES + ti].push(k);
    }
    const mat = treeMaterial(this.tex.leaves, this.timeU);
    const geos = [[broadleaf(false), broadleaf(true)], [conifer(false), conifer(true)]];
    const c = new THREE.Color();
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    this.tiles = [];
    byTile.forEach((list, ti) => {
      if (!list.length) return;
      // species by stand: a slow noise decides, so forests have broadleaf and pine groves rather than salt and pepper
      const sp: number[][] = [[], []];
      for (const k of list) {
        const x = spots[k], z = spots[k + 1];
        const stand = Math.sin(x * 0.021 + Math.sin(z * 0.017) * 2.0) + Math.sin(z * 0.025 - x * 0.008) * 0.8;
        sp[stand + (r() - 0.5) * 0.9 > 0.15 ? 1 : 0].push(k);
      }
      const tile: TreeTile = { near: [], far: [], cx: -ext + ((ti % TILES) + 0.5) * size, cz: -ext + (Math.floor(ti / TILES) + 0.5) * size, r: size * 0.72 };
      sp.forEach((ks, s) => {
        if (!ks.length) return;
        const meshes = geos[s].map((g, lod) => {
          const geo = g.clone();
          const col = new THREE.InstancedBufferAttribute(new Float32Array(ks.length * 3), 3);
          geo.setAttribute('iColor', col);
          const m = new THREE.InstancedMesh(geo, mat, ks.length);
          m.castShadow = true;
          m.receiveShadow = lod === 0;
          m.visible = lod === 0;
          return m;
        });
        ks.forEach((k, n) => {
          const sz = (s === 1 ? 0.8 : 0.75) + r() * 0.55;
          q.setFromAxisAngle(up, r() * 6.28);
          sc.set(sz * (0.9 + r() * 0.2), sz * (0.85 + r() * 0.3), sz * (0.9 + r() * 0.2));
          m4.compose(p.set(spots[k], spots[k + 2], spots[k + 1]), q, sc);
          if (s === 0) c.setHSL(0.2 + r() * 0.08, 0.35 + r() * 0.3, 0.42 + r() * 0.16);
          else c.setHSL(0.36 + r() * 0.08, 0.2 + r() * 0.2, 0.42 + r() * 0.14);
          // the leaf texture is already green: the tint is a modest variation around white
          c.lerp(new THREE.Color(1, 1, 1), 0.35).multiplyScalar(s === 1 ? 1.8 : 1.55);
          for (const m of meshes) {
            m.setMatrixAt(n, m4);
            (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).setXYZ(n, c.r, c.g, c.b);
          }
        });
        for (const m of meshes) { m.computeBoundingSphere(); group.add(m); }
        tile.near.push(meshes[0]); tile.far.push(meshes[1]);
      });
      this.tiles.push(tile);
    });
    return group;
  }

  render(alpha: number, dt: number, cam: CamInfo) {
    const time = this.time + dt;
    this.timeU.value = time;
    if (this.waterMat) this.waterMat.uniforms.uTime.value = time;
    const cp = this.camera.position;
    for (const t of this.tiles) {
      const d = Math.max(0, Math.hypot(t.cx - cp.x, t.cz - cp.z, cp.y) - t.r);
      const near = d < TREE_LOD;
      for (const m of t.near) m.visible = near;
      for (const m of t.far) m.visible = !near;
    }
    this.grass?.update(this.camera, time, this.fx.table < 0.05);
    super.render(alpha, dt, cam);
  }
}
