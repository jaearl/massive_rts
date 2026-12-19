import * as THREE from 'three';
import { HALF } from '../../core/config';
import { BASE_SITES, EXPANSION_SITES, rng } from '../../core/terrain';
import type { Game } from '../../core/game';
import type { CamInfo } from '../../render/effects';
import { Scene3D } from '../../render/scene3d';
import { WxUniforms, distantHills, mistFog, patchGround, patchTeam, patchWater, rainMesh, skyMaterial, treeMaterial } from './shaders';
import { groundDetailTexture } from './textures';
import { broadleaf, conifer } from './trees';

const SKY = 0x9aa3a6; // overcast haze
const OCC_N = 512;

interface Wx {
  u: WxUniforms;
  occ: Uint8ClampedArray;
  occTex: THREE.DataTexture;
  treeMat: THREE.MeshLambertMaterial;
  time: number;
  frame: number;
  rain: number;
  rainTarget: number;
}

/**
 * "Grey morning": an overcast, damp northern morning. Soft sky light instead of a hard sun, soft occlusion
 * under formations instead of shadows, muted colours, wet mud and sky-mirroring puddles on the worn ground,
 * mist pooling in low ground and drifting, light rain near the camera (N toggles), trees moving in the wind,
 * and distant hills fading into grey.
 */
export class GreyMorning extends Scene3D {
  declare protected wx: Wx;
  declare protected sky: THREE.Mesh;
  declare protected rain: THREE.Mesh;
  declare protected hills: THREE.Group;

  constructor(game: Game, container: HTMLElement) {
    super(game, container, 'lowpoly');
    const wx = this.ensureWx();
    const r = this.renderer;
    r.toneMappingExposure = 1.0;
    this.skyC.set(SKY);
    this.waterC.set(0x47534f);
    this.scene.background = new THREE.Color(SKY);
    this.scene.fog = mistFog(SKY, () => this.wx.time);

    // light: a bright, slightly cool sky dome does nearly all of it; the sun is a faint, high, diffuse glow
    const hemi = this.scene.children.find((o) => (o as THREE.HemisphereLight).isHemisphereLight) as THREE.HemisphereLight;
    hemi.color.set(0xdfe6ea); hemi.groundColor.set(0x4f4b3e); hemi.intensity = 2.15;
    this.sun.color.set(0xe9ecee);
    this.sun.intensity = 0.55;
    this.setShadows(false);

    // muted but distinct team colours (soldiers, buildings and banners)
    const muted = [0x4f6fa3, 0xa8473b];
    const sel = [0x9ab6e0, 0xe19a86];
    muted.forEach((c, i) => { this.teamCol[i].set(c); this.teamSel[i].set(sel[i]); });
    const fx = this.fx as unknown as { teamCol: THREE.Color[]; teamSel: THREE.Color[]; cDust: THREE.Color; cMud: THREE.Color; cSmoke: THREE.Color };
    muted.forEach((c, i) => { fx.teamCol[i].set(c); fx.teamSel[i].set(sel[i]); });
    // damp ground: marching raises a grey-brown spray rather than pale dust
    fx.cDust.set(0x8c8476); fx.cMud.set(0x4f4232); fx.cSmoke.set(0x3a3a3a);

    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1700, 32, 16), skyMaterial(wx.u));
    this.sky.frustumCulled = false; this.sky.renderOrder = 50;
    this.hills = distantHills();
    this.rain = rainMesh(9000, wx.u);
    this.scene.add(this.sky, this.hills, this.rain);

    const q = new URLSearchParams(location.search).get('rain');
    wx.rainTarget = q === '0' ? 0 : q ? Math.min(1, Number(q) || 0.5) : 0.55;
    wx.rain = wx.rainTarget;
    window.addEventListener('keydown', (e) => {
      if (e.key.toLowerCase() === 'n' && !e.ctrlKey) this.wx.rainTarget = this.wx.rainTarget > 0 ? 0 : 0.55;
    });
    (window as any).weather = this;
  }

  /** Rain amount 0..1 (0 = dry). */
  set rainAmount(v: number) { this.wx.rainTarget = Math.max(0, Math.min(1, v)); }
  get rainAmount() { return this.wx.rainTarget; }

  setShadows(on: boolean) {
    // overcast: no hard shadows by default; B brings back a faint, soft sun shadow
    this.shadows = on;
    this.sun.castShadow = on;
    this.sun.intensity = on ? 0.9 : 0.55;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  }

  protected ensureWx() {
    if (this.wx) return this.wx;
    const occ = new Uint8ClampedArray(OCC_N * OCC_N);
    const occTex = new THREE.DataTexture(new Uint8Array(occ.buffer), OCC_N, OCC_N, THREE.RedFormat, THREE.UnsignedByteType);
    occTex.magFilter = THREE.LinearFilter; occTex.minFilter = THREE.LinearFilter;
    occTex.needsUpdate = true;
    const u: WxUniforms = {
      uTime: { value: 0 }, uOcc: { value: occTex }, uHalf: { value: HALF }, uDetail: { value: groundDetailTexture() },
      uRain: { value: 0 }, uSkyLo: { value: new THREE.Color(0.62, 0.66, 0.68) }, uSkyHi: { value: new THREE.Color(0.52, 0.57, 0.62) },
    };
    patchTeam(this.mat, u);
    this.wx = { u, occ, occTex, treeMat: treeMaterial(u), time: 0, frame: 0, rain: 0, rainTarget: 0 };
    return this.wx;
  }

  protected buildStyle() {
    this.ensureWx();
    super.buildStyle();
    patchWater(this.water.material as THREE.MeshLambertMaterial, this.wx.u);
    (this.water.material as THREE.MeshLambertMaterial).opacity = 0.9;
    if (this.style === 'voxel') {
      const ground = this.dyn.children[0] as THREE.Mesh;
      patchGround(ground.material as THREE.MeshLambertMaterial, this.fx.ground, this.wx.u);
    }
  }

  protected groundColor(c: THREE.Color, x: number, z: number, h: number, noise: number) {
    const t = this.sim.terrain;
    const f = t.forestAt(x, z);
    const edge = Math.max(Math.abs(x), Math.abs(z));
    const tmp = new THREE.Color();
    if (h < 0.0 || edge > HALF + 6) c.setHex(h < -1.2 ? 0x45463a : 0x5f5c4a); // wet shore, lake bed
    else if (h > 9) c.setHex(0x59663c).lerp(tmp.setHex(0x6f705f), Math.min(1, (h - 9) / 5));
    else c.setHex(0x55673a).lerp(tmp.setHex(0x4b6034), Math.min(1, h / 9));
    if (f > 0.05) c.lerp(tmp.setHex(0x343c25), Math.min(1, f * 1.4)); // forest floor: needles, shade
    for (const p of [...BASE_SITES.map((q) => ({ ...q, r: 80 })), ...EXPANSION_SITES.map((q) => ({ ...q, r: 55 }))]) {
      const d = Math.hypot(x - p.x, z - p.z);
      if (d < p.r) c.lerp(tmp.setHex(0x6a604b), Math.min(0.45, (p.r - d) / 40));
    }
    for (const v of this.sim.villages) {
      const d = Math.hypot(x - v.x, z - v.z);
      if (d < 14) c.lerp(tmp.setHex(0x6e624c), 0.45);
    }
    c.multiplyScalar(0.94 + noise * 0.12);
  }

  /** Smooth-shaded ground on the heightmap's own 2 m grid, with baked hollows (for mist, puddles and soft occlusion). */
  protected lowpolyTerrain() {
    const wx = this.ensureWx();
    const t = this.sim.terrain, n = t.n, ext = t.extent, res = t.res, H = t.heights;
    // concavity: blurred height minus height (positive in hollows)
    const blur = new Float32Array(n * n), tmp = new Float32Array(n * n), R = 4;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      let s = 0, c = 0;
      for (let k = -R; k <= R; k++) { const ii = i + k; if (ii < 0 || ii >= n) continue; s += H[j * n + ii]; c++; }
      tmp[j * n + i] = s / c;
    }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      let s = 0, c = 0;
      for (let k = -R; k <= R; k++) { const jj = j + k; if (jj < 0 || jj >= n) continue; s += tmp[jj * n + i]; c++; }
      blur[j * n + i] = s / c;
    }
    const pos = new Float32Array(n * n * 3), col = new Float32Array(n * n * 3), cav = new Float32Array(n * n);
    const r = rng(3), c = new THREE.Color();
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = j * n + i, x = -ext + i * res, z = -ext + j * res, h = H[k];
      pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
      this.groundColor(c, x, z, h, r());
      const cv = blur[k] - h;
      cav[k] = cv;
      // baked sky occlusion: hollows a touch darker, crests a touch lighter
      const ao = 1 - Math.max(-0.06, Math.min(0.16, cv * 0.12));
      col[k * 3] = c.r * ao; col[k * 3 + 1] = c.g * ao; col[k * 3 + 2] = c.b * ao;
    }
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    let o = 0;
    for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, d = a + n, e = d + 1;
      idx[o++] = a; idx[o++] = d; idx[o++] = b; idx[o++] = b; idx[o++] = d; idx[o++] = e;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('aCav', new THREE.BufferAttribute(cav, 1));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    patchGround(mat, this.fx.ground, wx.u);
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    return m;
  }

  /** Mixed woods: spruce in the deep forest, broadleaf on the edges; in culled map tiles like the standard renderer. */
  protected trees() {
    const wx = this.ensureWx();
    if (this.style === 'voxel') {
      // keep the voxel trees, just in darker, damper greens
      const grp = super.trees();
      for (const m of grp.children as THREE.InstancedMesh[]) {
        const a = m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute;
        for (let i = 0; i < a.count; i++) {
          const r0 = a.getX(i), g0 = a.getY(i), b0 = a.getZ(i), l = (r0 + g0 + b0) / 3;
          a.setXYZ(i, (l + (r0 - l) * 0.6) * 0.5, (l + (g0 - l) * 0.6) * 0.5, (l + (b0 - l) * 0.6) * 0.5);
        }
      }
      return grp;
    }
    const t = this.sim.terrain, r = rng(11), ext = t.extent;
    const spots: number[] = [];
    for (let z = -ext; z < ext; z += 3.4) {
      for (let x = -ext; x < ext; x += 3.4) {
        const px = x + (r() - 0.5) * 3, pz = z + (r() - 0.5) * 3;
        const f = t.forestAt(px, pz);
        if (f < 0.12 || r() > f * 1.1) continue;
        const h = this.heightAt(px, pz);
        if (h < t.waterLevel + 0.6) continue;
        spots.push(px, pz, h, f);
        if (spots.length > 4 * 12000) break;
      }
    }
    const TILES = 8, size = (ext * 2) / TILES;
    const geos = [conifer(), broadleaf()];
    const byTile: number[][][] = Array.from({ length: TILES * TILES }, () => [[], []]);
    for (let k = 0; k < spots.length; k += 4) {
      const ti = Math.min(TILES - 1, Math.floor((spots[k] + ext) / size)), tj = Math.min(TILES - 1, Math.floor((spots[k + 1] + ext) / size));
      const kind = spots[k + 3] > 0.45 + r() * 0.35 ? 0 : 1;
      byTile[tj * TILES + ti][kind].push(k);
    }
    const group = new THREE.Group();
    const c = new THREE.Color(), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    for (const tile of byTile) {
      tile.forEach((list, kind) => {
        if (!list.length) return;
        const g = geos[kind].clone();
        const col = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 3), 3);
        g.setAttribute('iColor', col);
        const mesh = new THREE.InstancedMesh(g, wx.treeMat, list.length);
        list.forEach((sk, k) => {
          const sc = 0.75 + r() * 0.6;
          q.setFromAxisAngle(up, r() * 6.28);
          m4.compose(v.set(spots[sk], spots[sk + 2] - 0.1, spots[sk + 1]), q, s.set(sc * (0.9 + r() * 0.2), sc * (0.85 + r() * 0.35), sc * (0.9 + r() * 0.2)));
          mesh.setMatrixAt(k, m4);
          if (kind === 0) c.setHSL(0.28 + r() * 0.06, 0.2 + r() * 0.1, 0.075 + r() * 0.035);
          else c.setHSL(0.19 + r() * 0.07, 0.22 + r() * 0.12, 0.11 + r() * 0.05);
          col.setXYZ(k, c.r, c.g, c.b);
        });
        mesh.castShadow = true;
        mesh.receiveShadow = false;
        mesh.computeBoundingSphere();
        group.add(mesh);
      });
    }
    return group;
  }

  /** Rebuild the occupancy map (how crowded each ~1.8 m of ground is) from current soldier positions. */
  protected updateOcc() {
    const wx = this.wx, s = this.view, a = wx.occ;
    a.fill(0);
    const inv = OCC_N / (HALF * 2);
    for (let i = 0; i < s.hi; i++) {
      if (!s.alive[i]) continue;
      const gx = (s.x[i] + HALF) * inv - 0.5, gz = (s.z[i] + HALF) * inv - 0.5;
      const ix = gx | 0, iz = gz | 0;
      if (ix < 0 || iz < 0 || ix >= OCC_N - 1 || iz >= OCC_N - 1) continue;
      const fx = gx - ix, fz = gz - iz, o = iz * OCC_N + ix, w = s.type[i] === 3 ? 190 : 120;
      a[o] += w * (1 - fx) * (1 - fz); a[o + 1] += w * fx * (1 - fz);
      a[o + OCC_N] += w * (1 - fx) * fz; a[o + OCC_N + 1] += w * fx * fz;
    }
    wx.occTex.needsUpdate = true;
  }

  render(alpha: number, dt: number, cam: CamInfo) {
    const wx = this.ensureWx();
    wx.time += dt;
    wx.frame++;
    const u = wx.u;
    u.uTime.value = wx.time;
    const table = this.fx.table;
    wx.rain += (wx.rainTarget - wx.rain) * Math.min(1, dt * 0.8);
    u.uRain.value = wx.rain * (1 - table);
    if (wx.frame % 2 === 0) this.updateOcc();
    const c3 = this.camera;
    this.sky.position.copy(c3.position);
    this.sky.visible = this.hills.visible = table < 0.6;
    this.rain.visible = wx.rain > 0.01 && table < 0.3;
    if (this.rain.visible) {
      // rain box sits in front of the camera, toward what it looks at
      c3.getWorldDirection(this.tmpV);
      (this.rain.material as THREE.ShaderMaterial).uniforms.uCenter.value.copy(c3.position).addScaledVector(this.tmpV, 42);
    }
    super.render(alpha, dt, cam);
  }
}
