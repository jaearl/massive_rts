import * as THREE from 'three';
import { HALF } from '../../core/config';
import { BASE_SITES, EXPANSION_SITES } from '../../core/terrain';
import type { Game } from '../../core/game';
import { Scene3D } from '../../render/scene3d';
import { CamInfo, patchGround } from '../../render/effects';
import { SUN_DIR, detailTexture, installChunks, skyMaterial } from './shaders';

/** THREE.Fog whose near/far carry time and effect strength for the patched fog chunk (see shaders.ts). */
class GoldenFog extends THREE.Fog {
  t = 0;
  k = 1;
  // the base renderer writes near/far every frame; ignore that and serve our values
  // @ts-ignore accessor overrides a property
  get near() { return this.t ?? 0; }
  set near(_v: number) { /* ignored */ }
  // @ts-ignore accessor overrides a property
  get far() { return this.k ?? 1; }
  set far(_v: number) { /* ignored */ }
}

/** Standard (PBR) material for everything built with ModelBuilder: team tint, dyed-cloth desaturation, steel detection. */
function goldenTeamMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.82, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = 'attribute float teamMask;\nattribute vec3 iColor;\nvarying float vMetal;\n' + sh.vertexShader.replace(
      '#include <color_vertex>',
      `vColor = vec3(color.rgb);
  {
    vec3 tc = vColor * iColor;
    float tl = dot(tc, vec3(0.2126, 0.7152, 0.0722));
    tc = mix(vec3(tl), tc, 0.8) * 0.92; // dyed wool, not plastic
    vColor = mix(vColor, tc, teamMask);
    // bluish grey, untinted parts are steel
    vMetal = (1.0 - teamMask) * smoothstep(0.04, 0.08, color.b - color.r) * step(0.25, color.r);
    // cheap baked occlusion: darker towards the feet and the underside of things
    vColor *= mix(0.55, 1.0, smoothstep(0.0, 1.1, position.y));
  }`,
    );
    sh.fragmentShader = 'varying float vMetal;\n' + sh.fragmentShader
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  roughnessFactor = mix(roughnessFactor, 0.32, vMetal);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n  metalnessFactor = mix(metalnessFactor, 0.9, vMetal);');
  };
  m.customProgramCacheKey = () => 'golden-team';
  return m;
}

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export class GoldenScene extends Scene3D {
  protected ready?: boolean;
  protected detail!: THREE.DataTexture;
  protected sky!: THREE.Mesh;
  protected skyMat!: THREE.ShaderMaterial;
  protected hemi!: THREE.HemisphereLight;
  protected gfog!: GoldenFog;
  protected camInfo: CamInfo = { x: 0, z: 0, dist: 190, yaw: 0 };
  protected waterU = { uDetail: { value: null as THREE.Texture | null } };

  constructor(game: Game, container: HTMLElement) {
    installChunks();
    super(game, container, 'lowpoly');
    const r = this.renderer;
    r.toneMapping = THREE.CustomToneMapping;
    r.toneMappingExposure = 0.8;
    this.sun.shadow.radius = 2.5;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.06; // a large normal bias eats the long shadows of a low sun
    this.sun.color.setRGB(1.0, 0.70, 0.44);
    this.sun.intensity = 7;
    this.detail = detailTexture();
    this.waterU.uDetail.value = this.detail;

    // replace the flat hemisphere fill with image-based light from our own sky
    this.scene.children.filter((o) => (o as THREE.HemisphereLight).isHemisphereLight).forEach((o) => this.scene.remove(o));
    this.hemi = new THREE.HemisphereLight(0xa9bcd6, 0x5a4a32, 0.06);
    this.scene.add(this.hemi);
    this.skyMat = skyMaterial(false);
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1500, 48, 24), this.skyMat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -1000;
    this.scene.add(this.sky);
    {
      const pm = new THREE.PMREMGenerator(r);
      const envScene = new THREE.Scene();
      envScene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), skyMaterial(true)));
      this.scene.environment = pm.fromScene(envScene, 0, 0.1, 1000).texture;
      this.scene.environmentIntensity = 0.45;
      pm.dispose();
    }

    this.skyC.setRGB(0.6, 0.62, 0.66);
    this.waterC.set(0x24434a);
    this.gfog = new GoldenFog(this.skyC.getHex(), 0, 1);
    this.scene.fog = this.gfog;
    this.scene.onBeforeRender = () => this.preRender();

    // vignette in CSS: costs nothing on the GPU
    const vig = document.createElement('div');
    vig.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:1;background:radial-gradient(ellipse at 50% 45%, rgba(0,0,0,0) 55%, rgba(20,10,0,0.28) 100%)';
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    container.appendChild(vig);

    this.mat = goldenTeamMaterial() as unknown as THREE.MeshLambertMaterial;
    // banners are unlit in the shared Effects; give them the evening light so they sit in the scene
    const bm = (this.fx as unknown as { bannerMat?: THREE.ShaderMaterial }).bannerMat;
    if (bm) {
      bm.fragmentShader = bm.fragmentShader.replace('gl_FragColor = vec4(col * vShade, 1.0);', `gl_FragColor = vec4(col * vShade * vec3(1.0, 0.86, 0.70) * 0.95, 1.0);`);
      bm.needsUpdate = true;
    }
    this.ready = true;
    this.buildStyle();
  }

  protected buildStyle() {
    if (!this.ready) return; // the base constructor calls this before our fields exist; we rebuild afterwards
    super.buildStyle();
    const wm = new THREE.MeshStandardMaterial({ color: this.waterC, roughness: 0.06, metalness: 0, transparent: true, opacity: 0.86 });
    wm.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.waterU);
      sh.fragmentShader = 'uniform sampler2D uDetail;\n' + sh.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  #ifdef USE_FOG
  {
    vec2 wp = vFogW.xz;
    vec2 g1 = texture2D(uDetail, wp * 0.09 + vec2(fogNear * 0.013, fogNear * 0.006)).ba - 0.5;
    vec2 g2 = texture2D(uDetail, wp * 0.031 - vec2(fogNear * 0.004, fogNear * 0.009)).ba - 0.5;
    vec2 g = (g1 * 0.5 + g2 * 0.9) * 0.35;
    normal = normalize(normal + (viewMatrix * vec4(g.x, 0.0, g.y, 0.0)).xyz);
  }
  #endif`);
    };
    wm.customProgramCacheKey = () => 'golden-water';
    (this.water.material as THREE.Material).dispose();
    this.water.material = wm;
    (this.stones.material as THREE.Material).dispose();
    this.stones.material = new THREE.MeshStandardMaterial({ color: 0x6d6a64, roughness: 0.9, flatShading: true });
  }

  /** Trees: darker, less saturated foliage than the base look. */
  protected trees() {
    const g = super.trees();
    const c = new THREE.Color(), hsl = { h: 0, s: 0, l: 0 };
    g.traverse((o) => {
      const a = (o as THREE.Mesh).geometry?.getAttribute('iColor') as THREE.BufferAttribute | undefined;
      if (!a) return;
      for (let k = 0; k < a.count; k++) {
        c.setRGB(a.getX(k), a.getY(k), a.getZ(k)).getHSL(hsl);
        c.setHSL(hsl.h + 0.01, Math.min(1, hsl.s * 1.05), hsl.l * 0.27); // real foliage albedo is low
        a.setXYZ(k, c.r, c.g, c.b);
      }
      a.needsUpdate = true;
      (o as THREE.Mesh).receiveShadow = true; // forests shade themselves
    });
    return g;
  }

  /** Smooth-shaded, indexed terrain with natural vertex colours; detail comes from the shader. */
  protected lowpolyTerrain() {
    const t = this.sim.terrain, step = 4, ext = t.extent;
    const n = Math.floor((ext * 2) / step);
    const nv = n + 1;
    const pos = new Float32Array(nv * nv * 3), nor = new Float32Array(nv * nv * 3), col = new Float32Array(nv * nv * 3);
    const c = new THREE.Color();
    for (let j = 0; j < nv; j++) for (let i = 0; i < nv; i++) {
      const x = -ext + i * step, z = -ext + j * step, h = t.height(x, z);
      const k = (j * nv + i) * 3;
      pos[k] = x; pos[k + 1] = h; pos[k + 2] = z;
      const hx = t.height(x + 1.5, z) - t.height(x - 1.5, z), hz = t.height(x, z + 1.5) - t.height(x, z - 1.5);
      const nl = Math.hypot(hx, 3, hz);
      nor[k] = -hx / nl; nor[k + 1] = 3 / nl; nor[k + 2] = -hz / nl;
      const hash = Math.abs(Math.sin(i * 12.9898 + j * 78.233) * 43758.5453) % 1;
      this.groundColor(c, x, z, h, hash);
      const slope = Math.hypot(hx, hz) / 3;
      if (slope > 0.25 && h > t.waterLevel + 0.5) c.lerp(new THREE.Color(0x6e5f48), Math.min(0.7, (slope - 0.25) * 2));
      col[k] = c.r; col[k + 1] = c.g; col[k + 2] = c.b;
    }
    const idx: number[] = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * nv + i, b = a + 1, d = a + nv, e = d + 1;
      if ((i + j) % 2) idx.push(a, d, b, b, d, e);
      else idx.push(a, d, e, a, e, b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setIndex(idx);
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.93, metalness: 0 });
    this.patchNaturalGround(mat);
    const m = new THREE.Mesh(g, mat as unknown as THREE.MeshLambertMaterial);
    m.receiveShadow = true;
    return m;
  }

  protected patchNaturalGround(mat: THREE.MeshStandardMaterial) {
    patchGround(mat as unknown as THREE.MeshLambertMaterial, this.fx.ground);
    const wear = mat.onBeforeCompile;
    const detail = this.detail;
    mat.onBeforeCompile = (sh, r) => {
      wear(sh, r);
      // earthier, darker trodden ground and wetter mud than the base look's beige
      sh.fragmentShader = sh.fragmentShader.replace('vec3(0.50, 0.41, 0.28)', 'vec3(0.25, 0.20, 0.135)').replace('vec3(0.26, 0.20, 0.13)', 'vec3(0.10, 0.075, 0.05)');
      sh.uniforms.uDetail = { value: detail };
      sh.fragmentShader = 'uniform sampler2D uDetail;\n' + sh.fragmentShader
        .replace('#include <color_fragment>', `#include <color_fragment>
  {
    vec4 m1 = texture2D(uDetail, vWP.xz * (1.0 / 330.0));
    vec4 m2 = texture2D(uDetail, vWP.xz * (1.0 / 61.0) + vec2(0.31, 0.71));
    vec4 m3 = texture2D(uDetail, vWP.xz * (1.0 / 9.7) + vec2(0.57, 0.13));
    vec4 m4 = texture2D(uDetail, vWP.xz * (1.0 / 2.3));
    vec3 c = diffuseColor.rgb;
    float grass = smoothstep(0.0, 0.03, c.g - c.r) * (1.0 - uTable);
    // dry, sun-bleached patches and darker lush hollows
    float dry = smoothstep(0.38, 0.78, m1.r * 0.6 + m2.r * 0.4);
    c = mix(c, c * vec3(1.22, 1.08, 0.72), dry * 0.6 * grass);
    float lush = smoothstep(0.55, 0.85, m2.g * 0.5 + m3.r * 0.5);
    c = mix(c, c * vec3(0.72, 0.86, 0.66), lush * 0.6 * grass);
    // bare earth showing through in small spots
    float bare = smoothstep(0.66, 0.82, m3.g * 0.6 + m4.r * 0.4) * grass;
    c = mix(c, vec3(0.12, 0.095, 0.065), bare * 0.4);
    c *= 0.80 + 0.30 * m3.r + 0.18 * (m4.g - 0.5);
    diffuseColor.rgb = mix(diffuseColor.rgb, c, 1.0 - uTable);
  }`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  {
    vec2 g = (texture2D(uDetail, vWP.xz * (1.0 / 2.3)).ba - 0.5) * 0.6 + (texture2D(uDetail, vWP.xz * (1.0 / 7.9) + 0.4).ba - 0.5) * 0.5;
    g *= 1.0 - uTable;
    normal = normalize(normal + (viewMatrix * vec4(-g.x, 0.0, -g.y, 0.0)).xyz);
  }`);
    };
    mat.customProgramCacheKey = () => 'golden-ground';
  }

  protected groundColor(c: THREE.Color, x: number, z: number, h: number, noise: number) {
    const t = this.sim.terrain;
    const f = t.forestAt(x, z);
    const edge = Math.max(Math.abs(x), Math.abs(z));
    if (h < 0.0 || edge > HALF + 6) c.setHex(0xb3a27c); // sand / shore
    else if (h > 9) c.setHex(0x6f7046).lerp(new THREE.Color(0x8a8272), Math.min(1, (h - 9) / 4));
    else c.setHex(0x6c7a3a).lerp(new THREE.Color(0x56662f), Math.min(1, h / 9));
    if (h >= 0 && h < 0.8 && edge <= HALF + 6) c.lerp(new THREE.Color(0x8d8560), (0.8 - h) / 0.8 * 0.6);
    if (f > 0.05) c.lerp(new THREE.Color(0x3f4526), Math.min(1, f * 1.4));
    for (const p of [...BASE_SITES.map((q) => ({ ...q, r: 80 })), ...EXPANSION_SITES.map((q) => ({ ...q, r: 55 }))]) {
      const d = Math.hypot(x - p.x, z - p.z);
      if (d < p.r) c.lerp(new THREE.Color(0x8a7456), Math.min(0.5, (p.r - d) / 40));
    }
    for (const v of this.sim.villages) {
      const d = Math.hypot(x - v.x, z - v.z);
      if (d < 14) c.lerp(new THREE.Color(0x927f5c), 0.45 * Math.min(1, (14 - d) / 5));
    }
    c.multiplyScalar(0.94 + noise * 0.12);
  }

  render(alpha: number, dt: number, cam: CamInfo) {
    this.camInfo = cam;
    super.render(alpha, dt, cam);
  }

  /** Runs inside renderer.render, after the base class has positioned things and before the shadow pass. */
  protected preRender() {
    const cam = this.camInfo, table = this.fx.table;
    const time = this.time % 20000;
    this.gfog.t = time;
    this.gfog.k = 1 - table;
    this.skyMat.uniforms.uTime.value = time;
    this.skyMat.uniforms.uTable.value = table;
    this.sky.position.copy(this.camera.position);
    this.sky.visible = table < 0.999;

    // low sun; the shadow box follows the view and is squeezed along the sun's direction
    const R = Math.min(300, Math.max(70, cam.dist * 1.05));
    const fx = cam.x - Math.sin(cam.yaw) * cam.dist * 0.15, fz = cam.z - Math.cos(cam.yaw) * cam.dist * 0.15;
    this.sun.position.set(fx + SUN_DIR.x * 400, 400 * SUN_DIR.y, fz + SUN_DIR.z * 400);
    this.sun.target.position.set(fx, 0, fz);
    const sc = this.sun.shadow.camera;
    const vert = R * SUN_DIR.y + 18;
    sc.left = -R; sc.right = R; sc.top = vert; sc.bottom = -vert; sc.near = 50; sc.far = 400 + R * 1.2;
    sc.updateProjectionMatrix();
    // brighter, more neutral light over the war table
    const k = smooth(0, 1, table);
    this.sun.intensity = 7 - 3.5 * k;
    this.hemi.intensity = 0.06 + 1.0 * k;
    this.scene.environmentIntensity = 0.45 * (1 - k) + 0.2 * k;
    this.sun.updateMatrixWorld(); this.sun.target.updateMatrixWorld(); this.sky.updateMatrixWorld();
  }
}
