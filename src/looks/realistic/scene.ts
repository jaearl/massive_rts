import * as THREE from 'three';
import { BUILDING_TYPE_COUNT, HALF, TICK, UNIT_TYPE_COUNT, UT } from '../../core/config';
import type { Game } from '../../core/game';
import { Cause } from '../../core/soldiers';
import { rng } from '../../core/terrain';
import type { CamInfo } from '../../render/effects';
import { flagGeometry } from '../../render/models';
import { Scene3D } from '../../render/scene3d';
import { GREY_HAZE, SUN_DIR, SUN_GREY, distantHills, fogFarFor, installAtmosphere, rainMesh, skyEnvironment, skyMaterial } from './atmosphere';
import { Grass } from './grass';
import { LandData, WxU, groundGeometry, groundMaterial, makeLandData, updateGround } from './ground';
import { LandTextures, makeTextures } from './landTextures';
import { FALL_TIME, Fall } from './menDying';
import { menDepthMaterial, menMaterial, shared } from './menMaterial';
import { buildingGeo, builderGeo, fallGeo, houseGeo, unitGeo } from './menModels';
import { broadleaf, conifer, treeMaterial } from './trees';
import { waterMaterial } from './water';

const MAX_BLD = 400;
const OCC_N = 512;
/** The dead kept on the field, the floats kept for each (see takeDeaths), and how many may be falling at once. */
const DEAD_MAX = 7000, DEAD = 31, FALL_MAX = 600, PILED_MAX = 1500;
/** How long the dead lie there (s of battle), how long they take to sink away, and how many of the oldest go early when there are too many. */
const LIE = 300, SINK = 14, EARLY = 900;
/** Distance (m, camera to tile edge) inside which trees use the detailed model. */
const TREE_LOD = 110;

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

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** PBR material for the few things still built with the shared ModelBuilder (village flags, voxel trees). */
function teamStandardMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.82, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = 'attribute float teamMask;\nattribute vec3 iColor;\n' + sh.vertexShader.replace(
      '#include <color_vertex>',
      `vColor = vec3(color.rgb);
  {
    vec3 tc = vColor * iColor;
    float tl = dot(tc, vec3(0.2126, 0.7152, 0.0722));
    vColor = mix(vColor, mix(vec3(tl), tc, 0.85) * 0.92, teamMask);
    vColor *= mix(0.55, 1.0, smoothstep(0.0, 1.1, position.y));
  }`,
    );
  };
  m.customProgramCacheKey = () => 'realistic-team';
  return m;
}

interface TreeTile { near: THREE.InstancedMesh[]; far: THREE.InstancedMesh[]; cx: number; cz: number; r: number; }

/** Lighting of one weather; the scene blends between the two. */
interface Light {
  sunCol: THREE.Color; sunI: number; sunDir: THREE.Vector3; env: number; hemi: number; exposure: number; shadow: number;
  haze: THREE.Color; water: THREE.Color; skyA: THREE.Color; skyB: THREE.Color; glint: number; banner: THREE.Color; dust: THREE.Color; mud: THREE.Color;
}
/** Grey-weather team colours. */
const MUTED = [new THREE.Color(0x3f64a4), new THREE.Color(0x9c2e28)];

/**
 * Dyes for the golden evening. The low sun is warm and strong, and bright cloth bleaches in the tone curve (red to
 * orange, blue to lavender), so these are deep, with the hue pushed away from the sun's.
 */
const DEEP = [new THREE.Color().setRGB(0.018, 0.085, 0.4), new THREE.Color().setRGB(0.34, 0.008, 0.022)];

const CLEAR: Light = {
  sunCol: new THREE.Color().setRGB(1.0, 0.76, 0.54), sunI: 6.3, sunDir: SUN_DIR, env: 0.5, hemi: 0.06, exposure: 1.08, shadow: 1,
  haze: new THREE.Color().setRGB(0.6, 0.62, 0.66), water: new THREE.Color(0x24434a),
  skyA: new THREE.Color().setRGB(1.05, 0.78, 0.6), skyB: new THREE.Color().setRGB(0.22, 0.36, 0.66), glint: 1,
  banner: new THREE.Color().setRGB(1.0, 0.86, 0.72), dust: new THREE.Color(0xb7a27c), mud: new THREE.Color(0x7d6a4c),
};
const GREY: Light = {
  sunCol: new THREE.Color(0xe9ecee), sunI: 0.7, sunDir: SUN_GREY, env: 2.3, hemi: 0.0, exposure: 1.12, shadow: 0,
  haze: new THREE.Color(GREY_HAZE), water: new THREE.Color(0x47534f),
  skyA: new THREE.Color().setRGB(0.3, 0.33, 0.35), skyB: new THREE.Color().setRGB(0.26, 0.3, 0.33), glint: 0,
  banner: new THREE.Color().setRGB(0.82, 0.84, 0.86), dust: new THREE.Color(0x8c8476), mud: new THREE.Color(0x4f4232),
};

/**
 * "Realistic": the combined look.
 *  - men, horses, buildings, corpses, builders and villages: procedural texture-array atlas, PBR, per-man variation,
 *    vertex-shader animation, four detail tiers (from "Men at arms")
 *  - ground, grass, trees, water: generated material arrays blended per pixel, grass blades near the camera,
 *    leafy trees with near/far models in culled tiles (from "Living land")
 *  - light and air: sky dome + image-based light, low warm sun with fitted soft shadows, aerial haze, cloud shadows,
 *    ACES + grade, vignette (from "Golden hour")
 *  - a second weather, switchable live with Y or &weather=grey: overcast light, crowd occlusion, ground mist,
 *    wet mud and puddles, rain (from "Grey morning")
 */
export class RealisticScene extends Scene3D {
  // `declare`: the base constructor calls buildStyle() before subclass field initialisers would run
  declare protected ready: boolean;
  declare protected land: LandTextures;
  declare protected data: LandData;
  declare protected grass: Grass | null;
  declare protected tiles: TreeTile[];
  declare protected timeU: { value: number };
  declare protected waterMat: THREE.ShaderMaterial | null;
  declare protected menMat: THREE.MeshStandardMaterial;
  declare protected menDepth: THREE.MeshDepthMaterial;
  declare protected unitMid: THREE.InstancedMesh[];
  declare protected unitTiny: THREE.InstancedMesh[];
  /** The dying (with shadows) and the dead, by detail level and unit type. */
  declare protected fallMeshes: THREE.InstancedMesh[][];
  declare protected lieMeshes: THREE.InstancedMesh[][];
  declare protected dieMat: THREE.MeshStandardMaterial;
  declare protected dieDepth: THREE.MeshDepthMaterial;
  /** Frames left in which the meshes of the dying are drawn without anybody in them. */
  declare protected warm: number;
  /** Men falling in the last frame. */
  declare protected falling: number;
  declare protected groundGeo: THREE.BufferGeometry;
  declare protected seeds: Float32Array;
  declare protected mvB: Float32Array;
  declare protected ftB: Float32Array;
  declare protected shB: Float32Array;
  declare protected batFt: Float32Array;
  declare protected batSh: Float32Array;
  declare protected batW: Float32Array;
  declare protected sky: THREE.Mesh;
  declare protected skyMat: THREE.ShaderMaterial;
  declare protected hemi: THREE.HemisphereLight;
  declare protected envClear: THREE.Texture;
  declare protected envGrey: THREE.Texture;
  declare protected rain: THREE.Mesh;
  declare protected hills: THREE.Group;
  declare protected wx: WxU;
  declare protected occ: Uint8ClampedArray;
  declare protected occTex: THREE.DataTexture;
  declare protected camInfo: CamInfo;
  declare protected toast: HTMLDivElement;
  declare protected toastT: number;
  declare protected frame: number;
  declare protected sunDirNow: THREE.Vector3;
  declare protected tmpC: THREE.Color;
  declare protected teamBase: THREE.Color[];
  /** Current (smoothed) weather 0 = golden clear, 1 = grey overcast, and where it is heading. */
  weather = 0;
  weatherTarget = 0;
  /** The two weathers' light settings (exposed for live tuning from the console). */
  readonly lights = { clear: CLEAR, grey: GREY };
  rainTarget = 0.55;
  rainNow = 0;

  /** Heights of the buildings (m), by type: they are drawn rising from the ground, and as ruins when they are gone. Not set: the plain way. */
  declare protected cut: number[] | undefined;

  constructor(game: Game, container: HTMLElement) {
    installAtmosphere(); // replaces three's fog chunks; only done when this look is picked
    super(game, container, 'lowpoly');
    const r = this.renderer;
    r.toneMapping = THREE.CustomToneMapping;
    r.toneMappingExposure = CLEAR.exposure;
    this.sun.shadow.radius = 2.5;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.06; // a large normal bias eats the long shadows of a low sun

    this.land = makeTextures(r);
    this.data = this.makeLand();
    this.timeU = { value: 0 };
    this.grass = null;
    this.tiles = [];
    this.waterMat = null;
    this.frame = 0;
    this.tmpC = new THREE.Color();
    this.teamBase = this.teamCol.map((c) => c.clone());
    this.sunDirNow = SUN_DIR.clone();
    this.camInfo = { x: 0, z: 0, dist: 190, yaw: 0 };

    // weather state: crowd occupancy map and the uniforms every weather-aware material shares
    this.occ = new Uint8ClampedArray(OCC_N * OCC_N);
    this.occTex = new THREE.DataTexture(new Uint8Array(this.occ.buffer as ArrayBuffer), OCC_N, OCC_N, THREE.RedFormat, THREE.UnsignedByteType);
    this.occTex.magFilter = this.occTex.minFilter = THREE.LinearFilter;
    this.occTex.needsUpdate = true;
    this.wx = {
      uWx: shared.uWx, uOcc: { value: this.occTex }, uHalf: { value: HALF }, uTime: this.timeU, uRain: { value: 0 },
      uSkyLo: { value: new THREE.Color(0.62, 0.66, 0.68) }, uSkyHi: { value: new THREE.Color(0.52, 0.57, 0.62) },
    };
    shared.uOcc.value = this.occTex;
    shared.uHalf.value = HALF;

    // men, horses and buildings share one PBR material (and an animated shadow material)
    this.menMat = menMaterial();
    this.menDepth = menDepthMaterial();
    this.dieMat = menMaterial(true);
    this.dieDepth = menDepthMaterial(true);
    this.falling = 0;
    this.corpseData = new Float32Array(DEAD_MAX * DEAD).fill(-1);
    const n = this.view.max;
    this.seeds = new Float32Array(n);
    for (let i = 0; i < n; i++) this.seeds[i] = hash01(i + 1);
    this.mvB = new Float32Array(n); this.ftB = new Float32Array(n); this.shB = new Float32Array(n);
    this.batFt = new Float32Array(1024); this.batSh = new Float32Array(1024); this.batW = new Float32Array(1024);
    this.mat = teamStandardMaterial() as unknown as THREE.MeshLambertMaterial;

    // light: sky dome + image-based light from it; the flat hemisphere fill only helps the war table and voxels
    this.scene.children.filter((o) => (o as THREE.HemisphereLight).isHemisphereLight).forEach((o) => this.scene.remove(o));
    this.hemi = new THREE.HemisphereLight(0xa9bcd6, 0x5a4a32, CLEAR.hemi);
    this.scene.add(this.hemi);
    this.skyMat = skyMaterial('');
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1500, 48, 24), this.skyMat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -1000;
    this.envClear = skyEnvironment(r, 'clear');
    this.envGrey = skyEnvironment(r, 'grey');
    this.scene.environment = this.envClear;
    this.scene.environmentIntensity = CLEAR.env;
    this.hills = distantHills();
    this.rain = rainMesh(9000, this.timeU, this.wx.uRain);
    this.rain.visible = false;
    this.scene.add(this.sky, this.hills, this.rain);
    this.scene.fog = new THREE.Fog(0xffffff, 0, 1);

    // banners are unlit in the shared Effects; tint them with the light of the weather
    const bm = (this.fx as unknown as { bannerMat?: THREE.ShaderMaterial }).bannerMat;
    if (bm) {
      bm.uniforms.uLightTint = { value: CLEAR.banner.clone() };
      bm.fragmentShader = 'uniform vec3 uLightTint;\n' + bm.fragmentShader.replace('gl_FragColor = vec4(col * vShade, 1.0);', 'gl_FragColor = vec4(col * vShade * uLightTint, 1.0);');
      bm.needsUpdate = true;
    }

    // vignette and weather label in CSS: cost nothing on the GPU
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    const vig = document.createElement('div');
    vig.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:1;background:radial-gradient(ellipse at 50% 45%, rgba(0,0,0,0) 55%, rgba(20,10,0,0.26) 100%)';
    container.appendChild(vig);
    this.toast = document.createElement('div');
    this.toast.style.cssText = 'position:absolute;left:50%;top:64px;transform:translateX(-50%);pointer-events:none;z-index:2;padding:4px 12px;border-radius:4px;background:rgba(20,16,10,0.6);color:#eee;font:13px system-ui,sans-serif;opacity:0;transition:opacity 0.4s';
    container.appendChild(this.toast);
    this.toastT = 0;

    const q = new URLSearchParams(location.search);
    const wq = q.get('weather');
    this.weather = this.weatherTarget = wq === 'grey' || wq === 'gray' || wq === '1' ? 1 : 0;
    const rq = q.get('rain');
    if (rq !== null) this.rainTarget = rq === '0' ? 0 : Math.min(1, Number(rq) || 0.55);
    window.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement).tagName === 'INPUT' || e.ctrlKey || e.altKey || e.metaKey) return;
      const k = e.key.toLowerCase();
      if (k === 'y') this.setWeather(this.weatherTarget > 0.5 ? 0 : 1);
      if (k === 'n' && this.weatherTarget > 0.5) {
        this.rainTarget = this.rainTarget > 0 ? 0 : 0.55;
        this.showToast(this.rainTarget > 0 ? 'Rain (N)' : 'No rain (N)');
      }
    });

    this.ready = true;
    this.buildStyle();
    this.applyLight(this.weather);
  }

  /** Terrain textures for the shaders (subclasses with another world add their own marks). */
  protected makeLand(): LandData { return makeLandData(this.sim.terrain, this.sim.villages); }

  /** Tree planting: spacing (m), cap, map tiles per side and size. */
  protected treeSpec() { return { step: 3.4, max: 12000, tiles: 12, size: 1 }; }

  /** 0 = golden clear evening, 1 = grey overcast morning (blends over about two seconds). */
  setWeather(w: number) {
    this.weatherTarget = w > 0.5 ? 1 : 0;
    this.showToast(this.weatherTarget ? 'Weather: grey morning  (Y · N rain)' : 'Weather: golden evening  (Y)');
  }

  protected showToast(text: string) {
    this.toast.textContent = text;
    this.toast.style.opacity = '1';
    this.toastT = 2.2;
  }

  setShadows(on: boolean) {
    this.shadows = on;
    this.sun.castShadow = on;
  }

  // ------------------------------------------------------------------ building the world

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

  protected mkDying(geo: THREE.BufferGeometry, count: number, shadow: boolean) {
    const m = this.mk(geo, count, shadow);
    // all per-man values in one buffer, so a mesh needs two uploads a frame: matrices and this
    const buf = new THREE.InstancedInterleavedBuffer(new Float32Array(count * 16), 16);
    buf.setUsage(THREE.DynamicDrawUsage);
    for (const [name, size, at] of [['iData', 4, 0], ['iFall', 4, 4], ['iMove', 4, 8], ['iColor', 3, 12]] as [string, number, number][]) geo.setAttribute(name, new THREE.InterleavedBufferAttribute(buf, size, at));
    m.userData.perMan = buf;
    m.material = this.dieMat;
    m.customDepthMaterial = this.dieDepth;
    // one invisible man in the first frames, so shaders and models are ready before the first death
    m.count = 1;
    m.instanceMatrix.array.fill(0);
    return m;
  }

  protected buildStyle() {
    if (!this.ready) return; // first call comes from the base constructor, before our resources exist
    super.buildStyle();
    // swap the standard soldiers, buildings, corpses and builders for the detailed ones
    for (const m of [...this.unitMeshes, ...this.unitLow, ...this.bldMeshes, this.corpses, this.builderMesh]) {
      this.dyn.remove(m);
      m.geometry.dispose();
    }
    const max = this.view.max;
    const cap = (ty: number) => Math.ceil(max * (ty === UT.Siege ? 0.2 : 0.75));
    this.unitMeshes = []; this.unitMid = []; this.unitLow = []; this.unitTiny = [];
    for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
      this.unitMeshes.push(this.mk(unitGeo(ty, 0), cap(ty)));
      this.unitMid.push(this.mk(unitGeo(ty, 1), cap(ty)));
      this.unitLow.push(this.mk(unitGeo(ty, 2), cap(ty)));
      this.unitTiny.push(this.mk(unitGeo(ty, 3), cap(ty)));
    }
    this.bldMeshes = [];
    for (let bt = 0; bt < BUILDING_TYPE_COUNT; bt++) this.bldMeshes.push(this.mk(buildingGeo(bt), MAX_BLD));
    this.fallMeshes = []; this.lieMeshes = [];
    for (const lod of [0, 1, 2] as const) {
      if (lod < 2) this.fallMeshes.push([]);
      this.lieMeshes.push([]);
      for (let ty = 0; ty < UNIT_TYPE_COUNT; ty++) {
        if (lod < 2) this.fallMeshes[lod].push(this.mkDying(fallGeo(ty, lod), FALL_MAX + PILED_MAX, true));
        this.lieMeshes[lod].push(this.mkDying(fallGeo(ty, lod), DEAD_MAX, false));
      }
    }
    this.warm = 3;
    this.builderMesh = this.mk(builderGeo(), 600);
    this.dyn.add(...this.unitMeshes, ...this.unitMid, ...this.unitLow, ...this.unitTiny, ...this.bldMeshes, ...this.fallMeshes.flat(), ...this.lieMeshes.flat(), this.builderMesh);

    const t = this.sim.terrain;
    this.waterMat = waterMaterial(this.land, this.data, this.fx.ground, t, this.sunDirNow, this.wx);
    (this.water.material as THREE.Material).dispose();
    this.water.material = this.waterMat;
    this.water.renderOrder = 1;
    (this.stones.material as THREE.Material).dispose();
    this.stones.material = new THREE.MeshStandardMaterial({ color: 0x6d6a64, roughness: 0.9, flatShading: true });
    if (this.style === 'lowpoly') {
      this.grass = new Grass(this.land, this.data, this.fx.ground, t, shared.uWx);
      this.dyn.add(this.grass.mesh);
    } else this.grass = null;
  }

  protected lowpolyTerrain(): ReturnType<Scene3D["lowpolyTerrain"]> {
    const t = this.sim.terrain;
    const mat = groundMaterial(this.land, this.data, this.fx.ground, t, this.wx);
    // a material array makes three draw the geometry's groups: the visible tiles chosen by updateGround
    const m = new THREE.Mesh(this.groundGeo = groundGeometry(t), [mat] as unknown as THREE.MeshLambertMaterial);
    m.receiveShadow = true;
    return m;
  }

  protected trees() {
    if (this.style === 'voxel') { this.tiles = []; return super.trees(); }
    const group = new THREE.Group();
    const t = this.sim.terrain, r = rng(11), ext = t.extent, spec = this.treeSpec();
    const spots: number[] = [];
    for (let z = -ext; z < ext; z += spec.step) {
      for (let x = -ext; x < ext; x += spec.step) {
        const px = x + (r() - 0.5) * 3, pz = z + (r() - 0.5) * 3;
        const f = t.forestAt(px, pz);
        if (f < 0.12 || r() > f * 1.1) continue;
        const h = this.heightAt(px, pz);
        if (h < t.waterLevel + 0.6) continue;
        spots.push(px, pz, h);
        if (spots.length > 3 * spec.max) break;
      }
    }
    // trees go into map tiles: off-screen tiles are skipped in the main and shadow passes, far tiles use the cheap model
    const TILES = spec.tiles, size = (ext * 2) / TILES;
    const byTile: number[][] = Array.from({ length: TILES * TILES }, () => []);
    for (let k = 0; k < spots.length; k += 3) {
      const ti = Math.min(TILES - 1, Math.floor((spots[k] + ext) / size)), tj = Math.min(TILES - 1, Math.floor((spots[k + 1] + ext) / size));
      byTile[tj * TILES + ti].push(k);
    }
    const mat = treeMaterial(this.land.leaves, this.timeU, shared.uWx);
    const geos = [[broadleaf(false), broadleaf(true)], [conifer(false), conifer(true)]];
    const c = new THREE.Color(), white = new THREE.Color(1, 1, 1);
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
          geo.setAttribute('iColor', new THREE.InstancedBufferAttribute(new Float32Array(ks.length * 3), 3));
          const m = new THREE.InstancedMesh(geo, mat, ks.length);
          m.castShadow = true;
          m.receiveShadow = true;
          m.visible = lod === 0;
          return m;
        });
        ks.forEach((k, n) => {
          const sz = ((s === 1 ? 0.8 : 0.75) + r() * 0.55) * spec.size;
          q.setFromAxisAngle(up, r() * 6.28);
          sc.set(sz * (0.9 + r() * 0.2), sz * (0.85 + r() * 0.3), sz * (0.9 + r() * 0.2));
          m4.compose(p.set(spots[k], spots[k + 2], spots[k + 1]), q, sc);
          if (s === 0) c.setHSL(0.2 + r() * 0.08, 0.35 + r() * 0.3, 0.42 + r() * 0.16);
          else c.setHSL(0.36 + r() * 0.08, 0.2 + r() * 0.2, 0.42 + r() * 0.14);
          // the leaf texture is already green: the tint is a modest variation around white
          c.lerp(white, 0.35).multiplyScalar(s === 1 ? 1.25 : 1.1);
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

  protected buildVillages() {
    if (!this.ready) return;
    const w = this.sim;
    const houses = this.mk(houseGeo(), Math.max(1, w.villages.length));
    houses.count = w.villages.length;
    const arr = houses.instanceMatrix.array as Float32Array;
    w.villages.forEach((v, k) => writeYaw(arr, k, v.x, this.heightAt(v.x, v.z), v.z, k * 1.3, 1));
    this.dyn.add(houses);
    // village flag and capture ring work exactly like the standard look
    const fl = flagGeometry(this.style);
    fl.setAttribute('iColor', new THREE.InstancedBufferAttribute(new Float32Array(w.villages.length * 3).fill(1), 3));
    this.flags = new THREE.InstancedMesh(fl, this.mat, w.villages.length);
    this.flags.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.flags.frustumCulled = false;
    this.flags.castShadow = true;
    this.flags.count = w.villages.length;
    this.dyn.add(this.flags);
    this.rings = w.villages.map((v) => {
      const ring = new THREE.Mesh(new THREE.RingGeometry(15.2, 16, 48), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false, fog: false }));
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(v.x, this.heightAt(v.x, v.z) + 0.4, v.z);
      this.dyn.add(ring);
      return ring;
    });
  }

  // ------------------------------------------------------------------ weather

  /** Rebuild the occupancy map (how crowded each ~1.8 m of ground is) from the soldier positions. */
  protected updateOcc() {
    const s = this.view, a = this.occ;
    a.fill(0);
    const inv = OCC_N / (HALF * 2);
    for (let i = 0; i < s.hi; i++) {
      if (!s.alive[i]) continue;
      const gx = (s.x[i] + HALF) * inv - 0.5, gz = (s.z[i] + HALF) * inv - 0.5;
      const ix = gx | 0, iz = gz | 0;
      if (ix < 0 || iz < 0 || ix >= OCC_N - 1 || iz >= OCC_N - 1) continue;
      const fx = gx - ix, fz = gz - iz, o = iz * OCC_N + ix, wt = s.type[i] === UT.Cav ? 190 : 120;
      a[o] += wt * (1 - fx) * (1 - fz); a[o + 1] += wt * fx * (1 - fz);
      a[o + OCC_N] += wt * (1 - fx) * fz; a[o + OCC_N + 1] += wt * fx * fz;
    }
    this.occTex.needsUpdate = true;
  }

  /** Set lights, sky, haze and tints for a weather blend W (0 clear .. 1 grey). */
  /** How much bigger than usual a building is drawn (0: somebody else draws it). */
  protected bigness(_b: { type: number; team: number; size: number }) { return 1; }

  protected applyLight(W: number) {
    const k = smooth(0, 1, W);
    const A = CLEAR, B = GREY, c = this.tmpC;
    this.sun.color.copy(A.sunCol).lerp(B.sunCol, k);
    this.sunDirNow.copy(A.sunDir).lerp(B.sunDir, k).normalize();
    this.skyC.copy(A.haze).lerp(B.haze, k);
    this.waterC.copy(A.water).lerp(B.water, k);
    shared.uWx.value = W;
    // damp morning light: the dyed cloth of men and buildings reads muted (banners keep their full colours)
    for (let i = 0; i < this.teamCol.length; i++) {
      this.teamCol[i].copy(DEEP[i] ?? this.teamBase[i]).lerp(MUTED[i] ?? this.teamBase[i], k);
      this.teamSel[i].copy(this.teamCol[i]).lerp(this.tmpC.setRGB(1, 1, 0.75), 0.55);
    }
    this.skyMat.uniforms.uWeather.value = W;
    const sg = this.skyC.getRGB({ r: 0, g: 0, b: 0 } as THREE.RGB, THREE.SRGBColorSpace);
    (this.skyMat.uniforms.uGrey.value as THREE.Color).setRGB(sg.r, sg.g, sg.b, THREE.LinearSRGBColorSpace);
    // the environment light cannot be blended: switch at the midpoint and let the intensity carry the change
    this.scene.environment = W < 0.5 || this.fx.table > 0.5 ? this.envClear : this.envGrey;
    if (this.waterMat) {
      const u = this.waterMat.uniforms;
      (u.uSkyA.value as THREE.Color).copy(A.skyA).lerp(B.skyA, k);
      (u.uSkyB.value as THREE.Color).copy(A.skyB).lerp(B.skyB, k);
      u.uGlint.value = lerp(A.glint, B.glint, k);
    }
    const bm = (this.fx as unknown as { bannerMat?: THREE.ShaderMaterial }).bannerMat;
    if (bm?.uniforms.uLightTint) (bm.uniforms.uLightTint.value as THREE.Color).copy(A.banner).lerp(B.banner, k);
    const fx = this.fx as unknown as { cDust: THREE.Color; cMud: THREE.Color };
    fx.cDust.copy(A.dust).lerp(B.dust, k);
    fx.cMud.copy(A.mud).lerp(B.mud, k);
    void c;
  }

  // ------------------------------------------------------------------ frame

  render(alpha: number, dt: number, cam: CamInfo) {
    this.time += dt;
    this.frame++;
    this.camInfo = cam;
    const time = this.time;
    shared.uTime.value = time;
    this.timeU.value = time;
    if (this.waterMat) this.waterMat.uniforms.uTime.value = time;
    if (this.toastT > 0) { this.toastT -= dt; if (this.toastT <= 0) this.toast.style.opacity = '0'; }

    // ---- weather blend
    if (this.weather !== this.weatherTarget) {
      const step = dt * 0.6;
      this.weather = Math.abs(this.weatherTarget - this.weather) <= step ? this.weatherTarget : this.weather + Math.sign(this.weatherTarget - this.weather) * step;
    }
    const W = this.weather;
    this.applyLight(W);
    const rainGoal = W > 0.5 ? this.rainTarget : 0;
    this.rainNow += (rainGoal - this.rainNow) * Math.min(1, dt * 0.8);

    const w = this.sim, s = this.view;
    const table = this.fx.update(dt, cam);
    const bg = this.scene.background as THREE.Color;
    bg.copy(this.skyC).lerp(this.tableC, table);
    const fog = this.scene.fog as THREE.Fog;
    fog.color.copy(bg);
    fog.near = time % 20000;
    fog.far = fogFarFor(W, 1 - table);
    this.water.visible = true;
    (this.water.material as unknown as { color: THREE.Color }).color.copy(this.waterC).lerp(this.inkC, table);
    const pieces = table < 0.55;
    for (const m of this.unitMeshes) m.visible = pieces;
    for (const m of this.unitMid) m.visible = pieces;
    for (const m of this.unitLow) m.visible = pieces;
    for (const m of this.unitTiny) m.visible = pieces;
    this.arrows.visible = this.stones.visible = pieces;
    this.treeMesh.visible = table < 0.5;
    this.wx.uRain.value = this.rainNow * (1 - table);
    if (W > 0.001 && this.frame % 2 === 0) this.updateOcc();

    // ---- trees: near/far model per tile; grass near the camera
    const cp = this.camera.position;
    this.camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.projView.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse));
    if (this.style === 'lowpoly') updateGround(this.groundGeo, this.frustum, cp);
    for (const t of this.tiles) {
      const d = Math.max(0, Math.hypot(t.cx - cp.x, t.cz - cp.z, cp.y) - t.r);
      const near = d < TREE_LOD;
      for (const m of t.near) m.visible = near;
      for (const m of t.far) m.visible = !near;
    }
    this.grass?.update(this.camera, time, table < 0.05);

    // ---- per-battalion animation targets
    if (this.batFt.length < w.bats.length) { const n = w.bats.length * 2; this.batFt = new Float32Array(n); this.batSh = new Float32Array(n); this.batW = new Float32Array(n); }
    for (let id = 0; id < w.bats.length; id++) {
      const b = w.bats[id];
      if (!b) continue;
      const charge = b.type === UT.Cav && b.moving && b.engageBat >= 0;
      this.batFt[id] = b.melee >= 0 || charge || (b.drill && b.type !== UT.Archer) ? 1 : 0;
      this.batW[id] = Math.max(1, Math.min(b.width, b.count));
      this.batSh[id] = b.type === UT.Archer && b.melee < 0 && !b.moving && (b.drill || b.engageBat >= 0 || b.engageBld >= 0) ? 1 : 0;
    }

    this.takeDeaths();

    // ---- units: only those in view, in four detail levels by distance
    const counts = [0, 0, 0, 0, 0], midCounts = [0, 0, 0, 0, 0], lowCounts = [0, 0, 0, 0, 0], tinyCounts = [0, 0, 0, 0, 0];
    const meshes = [this.unitMeshes, this.unitMid, this.unitLow, this.unitTiny];
    const cnts = [counts, midCounts, lowCounts, tinyCounts];
    if (pieces) {
      const cam3 = this.camera;
      const pl = this.frustum.planes;
      const p0 = pl[0].normal, p1 = pl[1].normal, p2 = pl[2].normal, p3 = pl[3].normal;
      const d0 = pl[0].constant + 4, d1 = pl[1].constant + 4, d2 = pl[2].constant + 4, d3 = pl[3].constant + 4;
      const cx = cam3.position.x, cy = cam3.position.y, cz = cam3.position.z;
      const H = this.renderer.domElement.clientHeight;
      const lodFar = H * 0.17, lodFar2 = lodFar * lodFar;
      const lodTiny = H * 0.27, lodTiny2 = lodTiny * lodTiny;
      const lodNear = H * 0.055, lodNear2 = lodNear * lodNear;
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
        const y = this.heightAt(x, z) + s.lift[i];
        if (p0.x * x + p0.y * y + p0.z * z + d0 < 0 || p1.x * x + p1.y * y + p1.z * z + d1 < 0 ||
            p2.x * x + p2.y * y + p2.z * z + d2 < 0 || p3.x * x + p3.y * y + p3.z * z + d3 < 0) continue;
        const ty = s.type[i];
        const ex = x - cx, ey = y - cy, ez = z - cz;
        const dd = ex * ex + ey * ey + ez * ez;
        const lod = dd < lodNear2 ? 0 : dd < lodFar2 ? 1 : dd < lodTiny2 ? 2 : 3;
        const cnt = cnts[lod];
        const k = cnt[ty];
        if (k >= caps[ty]) continue;
        cnt[ty]++;
        const seed = seeds[i];
        const sc = ty === UT.Siege ? 1 : 0.95 + 0.09 * seed;
        const sy = ty === UT.Siege ? 1 : sc * (0.95 + 0.1 * ((seed * 7.31) % 1));
        writeYaw(mats[lod][ty], k, x, y, z, s.face[i], sc, sy);
        const lean = s.lean[i];
        if (lean > 0.02 || lean < -0.02) {
          // bent into the climb, swaying as he looks for a foothold
          const mt = mats[lod][ty], q = k * 16, f = s.face[i], sway = 0.35 * Math.abs(lean) * Math.sin(s.time * 4 + i);
          mt[q + 4] = Math.sin(f) * lean + Math.cos(f) * sway; mt[q + 6] = Math.cos(f) * lean - Math.sin(f) * sway;
        }
        const bi = s.bat[i];
        const b = w.bats[bi];
        const c = b && b.selected ? this.teamSel[s.team[i]] : this.teamCol[s.team[i]];
        const col = cols[lod][ty], o = k * 3;
        col[o] = c.r; col[o + 1] = c.g; col[o + 2] = c.b;
        mvB[i] += ((s.moving[i] ? 1 : 0) - mvB[i]) * ease;
        // in melee only the front ranks level their pikes / swing; those behind hold pikes slanted over them
        let ft = batFt[bi];
        if (ft > 0 && ty <= UT.Sword && !b?.drill) {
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

    // ---- buildings
    const bc = new Array(BUILDING_TYPE_COUNT).fill(0);
    for (const b of w.buildings) {
      if (!b.alive && !this.cut) continue;
      const m = this.bldMeshes[b.type];
      if (!m) continue; // town walls are drawn by the campaign's own scene
      const big = this.bigness(b);
      if (!big) continue;
      const k = bc[b.type]++;
      if (k >= MAX_BLD) continue;
      const p = this.cut ? 1 : 0.25 + 0.75 * b.progress;
      const dmg = this.cut ? 1 : b.hp / b.maxHp;
      writeYaw(m.instanceMatrix.array as Float32Array, k, b.x, this.heightAt(b.x, b.z) - (1 - dmg) * 1.2, b.z, Math.atan2(b.fx, b.fz), big, p * big);
      const c = this.teamCol[b.team];
      const shade = b.done || this.cut ? 1 : 0.55;
      (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).setXYZ(k, c.r * shade, c.g * shade, c.b * shade);
      (m.geometry.getAttribute('iData') as THREE.InstancedBufferAttribute).setXYZW(k, hash01(b.id + 7), this.cut && b.alive && b.progress < 1 ? 0.25 + this.cut[b.type] * b.progress : 0, !this.cut ? 0 : !b.alive ? 1 : b.done ? Math.max(0, 0.9 * (1 - b.hp / b.maxHp)) : 0, this.cut ? b.fire : 0);
    }
    this.bldMeshes.forEach((m, bt) => {
      m.count = Math.min(MAX_BLD, bc[bt]);
      m.instanceMatrix.needsUpdate = true;
      (m.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).needsUpdate = true;
      (m.geometry.getAttribute('iData') as THREE.InstancedBufferAttribute).needsUpdate = true;
    });

    // ---- builders: walk cycle while walking, hammering while building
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

    // ---- projectiles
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

    this.drawDead(alpha, pieces);

    // ---- villages
    if (this.flags) {
      const farr = this.flags.instanceMatrix.array as Float32Array;
      const fcol = this.flags.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute;
      w.villages.forEach((v, k) => {
        const h = this.heightAt(v.x, v.z);
        const lvl = Math.abs(v.capture);
        writeYaw(farr, k, v.x, h - 6 + lvl * 6 + 0.01, v.z, this.time * 0.3 + k, 1, 1);
        const c = v.capture > 0 ? this.teamCol[0] : v.capture < 0 ? this.teamCol[1] : this.tmpC.setRGB(0.9, 0.9, 0.85);
        fcol.setXYZ(k, c.r, c.g, c.b);
        const ring = this.rings[k].material as THREE.MeshBasicMaterial;
        if (v.owner >= 0) ring.color.copy(this.teamCol[v.owner]); else ring.color.setRGB(1, 1, 1);
        ring.opacity = v.contested ? 0.35 + 0.35 * Math.abs(Math.sin(this.time * 6)) : 0.45;
      });
      this.flags.instanceMatrix.needsUpdate = true;
      fcol.needsUpdate = true;
    }

    this.placeLights(W, table);
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * Record the men who died since the last frame: how each goes down and how he stood at that moment.
   * Per man: x, z, yaw, time of death (-1 = none), team, type, seed, moving, fighting, shooting, kind, direction, strength,
   * slope x, z and velocity x, z (both in his own frame), y, scale, height scale, selected, no animation,
   * height and place on the heap: base, x, z, yaw; the share of him already sunk, and his share of bulk.
   */
  protected takeDeaths() {
    const s = this.view, cd = this.corpseData, R = Math.random;
    let room = FALL_MAX - this.falling;
    for (const d of s.deaths) {
      const o = this.corpseHead * DEAD;
      this.corpseHead = (this.corpseHead + 1) % DEAD_MAX;
      if (cd[o + 3] >= 0) s.piles.sink(cd[o + 23], cd[o + 24], cd[o + 25], cd[o + 5], (1 - cd[o + 26]) * cd[o + 27]); // his place is taken
      const seed = this.seeds[d.i], siege = d.type === UT.Siege, sc = siege ? 1 : 0.95 + 0.09 * seed;
      const c = Math.cos(d.face), n = Math.sin(d.face);

      let kind = Fall.Topple, power = 0, ang = Math.atan2(d.hx, d.hz) + (R() - 0.5) * 1.5;
      const pick = R();
      if (d.cause === Cause.Stone) { if (pick < 0.85) { kind = Fall.Flung; power = 0.25 + 0.75 * R(); } }
      else if (d.cause === Cause.Charge) { if (pick < 0.65) { kind = Fall.Flung; power = 0.55 * R(); } }
      else if (d.cause === Cause.Arrow) {
        // arrows do not throw a man: most sink down, some drop where they stand, often forward
        kind = pick < 0.4 ? Fall.Kneel : pick < 0.7 ? Fall.Buckle : Fall.Topple;
        power = R() < 0.7 ? 1 : 0; // a hand goes to the wound
        if (R() < 0.45) ang = d.face + (R() - 0.5) * 1.2;
      } else {
        kind = pick < 0.5 ? Fall.Topple : pick < 0.8 ? Fall.Buckle : Fall.Kneel;
        if (kind !== Fall.Topple && R() < 0.4) ang = d.face + (R() - 0.5);
      }
      if (d.type === UT.Cav) {
        // a rider leaves the saddle to one side, clear of the horse rolling over
        const rel = Math.atan2(Math.sin(ang - d.face), Math.cos(ang - d.face));
        ang = d.face + (rel < 0 ? -1 : 1) * Math.min(2, Math.max(0.8, Math.abs(rel)));
      }
      const reach = d.type === UT.Cav ? 1.5 : kind === Fall.Flung ? 1.6 + 2.2 * power : 0.9, piles = s.piles;
      // men stumble and go down over those who fell before them
      if (!piles.empty && !siege && kind !== Fall.Flung) {
        let best = piles.height(d.x + Math.sin(ang) * reach, d.z + Math.cos(ang) * reach) + 0.05, a0 = ang;
        for (const e of [-1.1, -0.55, 0.55, 1.1]) { const h = piles.height(d.x + Math.sin(a0 + e) * reach, d.z + Math.cos(a0 + e) * reach); if (h > best && h < 1.4) { best = h; ang = a0 + e; } }
      }
      const dx = Math.sin(ang), dz = Math.cos(ang);

      // the ground where he will come to lie: the shader follows this slope
      const y = this.heightAt(d.x, d.z);
      const ex = dx * reach + d.vx * 0.27, ez = dz * reach + d.vz * 0.27, el = Math.hypot(ex, ez) || 1, ux = ex / el, uz = ez / el;
      const y1 = this.heightAt(d.x + ex, d.z + ez), along = (y1 - y) / el, side = (this.heightAt(d.x + ex + uz * 0.8, d.z + ez - ux * 0.8) - y1) / 0.8;
      const px = d.x + ex, pz = d.z + ez, rest = piles.lay(px, pz, ang, d.type);
      // onto the heap: up along the way he falls, as steep as the bodies below him
      const tilt = along + rest.along;
      const gx = ux * tilt + uz * side, gz = uz * tilt - ux * side;

      cd[o] = d.x; cd[o + 1] = d.z; cd[o + 2] = d.face; cd[o + 3] = s.time; cd[o + 4] = d.team; cd[o + 5] = d.type;
      cd[o + 6] = seed; cd[o + 7] = this.mvB[d.i]; cd[o + 8] = this.ftB[d.i]; cd[o + 9] = this.shB[d.i];
      cd[o + 10] = kind; cd[o + 11] = ang - d.face; cd[o + 12] = power;
      cd[o + 13] = gx * c - gz * n; cd[o + 14] = gx * n + gz * c;
      cd[o + 15] = d.vx * c - d.vz * n; cd[o + 16] = d.vx * n + d.vz * c;
      cd[o + 17] = y; cd[o + 18] = sc; cd[o + 19] = siege ? 1 : sc * (0.95 + 0.1 * ((seed * 7.31) % 1));
      cd[o + 20] = this.sim.bats[d.bat]?.selected ? 1 : 0;
      cd[o + 21] = room-- > 0 ? 0 : 1;
      cd[o + 22] = rest.y - rest.along * el; cd[o + 23] = rest.x; cd[o + 24] = rest.z; cd[o + 25] = ang; cd[o + 26] = 0; cd[o + 27] = rest.bulk;
      cd[o + 28] = d.h; cd[o + 29] = d.ox; cd[o + 30] = d.oz;
    }
    s.deaths.length = 0;
  }

  /** The dying and the dead: men go down where they were hit, lie there and sink into the ground over time. */
  protected drawDead(alpha: number, pieces: boolean) {
    const sets = [this.fallMeshes, this.lieMeshes];
    if (this.warm > 0) { this.warm--; return; }
    const s = this.view, cd = this.corpseData, cp = this.camera.position, pl = this.frustum.planes, H = this.renderer.domElement.clientHeight;
    const now = s.time - (1 - alpha) * s.step; // deaths follow the battle's clock: they slow down and pause with it
    const near2 = (H * 0.03) ** 2, mid2 = (H * 0.1) ** 2, far2 = (H * 0.27) ** 2;
    const cnt = sets.map((ms) => ms.map((m) => m.map(() => 0)));
    let falling = 0;
    for (let k = 0; k < DEAD_MAX; k++) {
      const o = k * DEAD;
      if (cd[o + 3] < 0) continue;
      const age = Math.max(0, now - cd[o + 3]), X = cd[o + 23], Z = cd[o + 24];
      // the oldest sink away, sooner when there is no room for more: always from the bottom of the heaps
      const left = (k - this.corpseHead + DEAD_MAX) % DEAD_MAX;
      const want = Math.min(1, Math.max((age - LIE) / SINK, age > FALL_TIME ? 1 - left / EARLY : 0)), had = cd[o + 26];
      if (want > had && (want >= 1 || want - had > 0.04)) { s.piles.sink(X, Z, cd[o + 25], cd[o + 5], (want - had) * cd[o + 27]); cd[o + 26] = want; }
      if (want >= 1) { cd[o + 3] = -1; continue; }
      const young = age < FALL_TIME && cd[o + 21] === 0;
      if (young) falling++;
      if (!pieces) continue;
      // off a wall: down he comes
      const t = cd[o + 28] > 0 ? Math.max(0, 1 - (age / (0.45 * Math.sqrt(cd[o + 28]))) ** 2) : 0;
      const x = cd[o] + cd[o + 29] * t, z = cd[o + 1] + cd[o + 30] * t;
      let seen = true;
      for (let p = 0; p < 4 && seen; p++) { const pn = pl[p].normal; seen = pn.x * x + pn.y * (cd[o + 17] + 0.7) + pn.z * z + pl[p].constant > -5; }
      if (!seen) continue;
      const base = Math.max(0, cd[o + 22] - s.piles.sunk(X, Z)), over = age > FALL_TIME ? s.piles.height(X, Z) - base : 0;
      if (over > 1) continue; // buried under the others
      const y = cd[o + 17] + base * (young ? smooth(0.1, 1, age) : 1) - Math.max(0, want) * 0.4 + cd[o + 28] * t;
      const dd = (x - cp.x) ** 2 + (y - cp.y) ** 2 + (z - cp.z) ** 2;
      // far away nobody sees how a man falls: he just lies there
      const heaped = base > 0.12 && dd < mid2 * 1.6; // heaps cast shadows
      const set = (young && dd < far2) || (heaped && cnt[0][dd < near2 ? 0 : 1][cd[o + 5]] < PILED_MAX) ? 0 : 1, lod = dd < near2 ? 0 : set === 0 || dd < mid2 ? 1 : 2, ty = cd[o + 5], m = sets[set][lod][ty], n = cnt[set][lod][ty];
      if (n >= m.instanceMatrix.count) continue;
      cnt[set][lod][ty]++;
      writeYaw(m.instanceMatrix.array as Float32Array, n, x, y, z, cd[o + 2], cd[o + 18], cd[o + 19]);
      // team cloth is soiled and darkened toward the mud he lies in
      const c = (cd[o + 20] && young ? this.teamSel : this.teamCol)[cd[o + 4]], mud = young ? smooth(0.6, FALL_TIME, age) : 1, f = 1 - 0.55 * mud - 0.3 * smooth(0.3, 0.9, over), per = (m.userData.perMan as THREE.InstancedInterleavedBuffer).array as Float32Array, b = n * 16;
      for (let q = 0; q < 4; q++) { per[b + q] = cd[o + 6 + q]; per[b + 8 + q] = cd[o + 13 + q]; }
      per[b + 4] = young ? age : 99; per[b + 5] = cd[o + 10]; per[b + 6] = cd[o + 11]; per[b + 7] = cd[o + 12];
      per[b + 12] = c.r * f + 0.045 * mud; per[b + 13] = c.g * f + 0.036 * mud; per[b + 14] = c.b * f + 0.026 * mud;
    }
    this.falling = falling;
    sets.forEach((ms, e) => ms.forEach((l, lod) => l.forEach((m, ty) => {
      const n = cnt[e][lod][ty];
      m.visible = n > 0;
      m.count = n;
      if (n) for (const a of [m.instanceMatrix, m.userData.perMan as THREE.InstancedInterleavedBuffer]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * 16); a.needsUpdate = true; }
    })));
  }

  /** Sky dome, sun, fitted shadow box, light levels; the war table gets brighter, neutral light and no air. */
  protected placeLights(W: number, table: number) {
    const cam = this.camInfo;
    const k = smooth(0, 1, W), kt = smooth(0, 1, table);
    const A = CLEAR, B = GREY;
    this.skyMat.uniforms.uTime.value = this.time % 20000;
    this.skyMat.uniforms.uTable.value = table;
    this.sky.position.copy(this.camera.position);
    this.sky.visible = table < 0.999;
    this.hills.visible = table < 0.6;
    this.rain.visible = this.rainNow > 0.01 && table < 0.3;
    if (this.rain.visible) {
      // the rain box sits in front of the camera, toward what it looks at
      this.camera.getWorldDirection(this.tmpV);
      (this.rain.material as THREE.ShaderMaterial).uniforms.uCenter.value.copy(this.camera.position).addScaledVector(this.tmpV, 42);
    }

    // the shadow box follows the view and is squeezed along the sun's direction
    const D = this.sunDirNow;
    const R = Math.min(300, Math.max(70, cam.dist * 1.05));
    const fx = cam.x - Math.sin(cam.yaw) * cam.dist * 0.15, fz = cam.z - Math.cos(cam.yaw) * cam.dist * 0.15;
    this.sun.position.set(fx + D.x * 400, 400 * D.y, fz + D.z * 400);
    this.sun.target.position.set(fx, 0, fz);
    const sc = this.sun.shadow.camera;
    const vert = R * D.y + 18;
    sc.left = -R; sc.right = R; sc.top = Math.min(R, vert); sc.bottom = -Math.min(R, vert); sc.near = 50; sc.far = 400 + R * 1.2;
    sc.updateProjectionMatrix();
    // overcast: the sun's shadow fades out and the shadow pass stops rendering
    const sh = lerp(A.shadow, B.shadow, k);
    this.sun.shadow.intensity = sh;
    this.renderer.shadowMap.autoUpdate = sh > 0.01;

    const voxel = this.style === 'voxel' ? 0.9 : 0;
    // the war table: the same warm, even lamp light whatever the weather
    this.sun.intensity = lerp(lerp(A.sunI, B.sunI, k), 3.2, kt);
    this.sun.color.lerp(this.tmpC.setRGB(1.0, 0.9, 0.78), kt);
    this.hemi.intensity = lerp(A.hemi, B.hemi, k) + voxel * (1 - kt) + 1.0 * kt;
    this.scene.environmentIntensity = lerp(A.env, B.env, k) * (1 - kt) + 0.2 * kt;
    this.renderer.toneMappingExposure = lerp(lerp(A.exposure, B.exposure, k), 0.85, kt);
    this.sun.updateMatrixWorld(); this.sun.target.updateMatrixWorld(); this.sky.updateMatrixWorld();
  }
}
