import * as THREE from 'three';
import type { Game } from '../../core/game';
import { Scene3D } from '../../render/scene3d';
import type { CamInfo } from '../../render/effects';
import { AO_BLUR_FRAG, AO_FRAG, COMPOSITE_FRAG, DOWN_FRAG, FS_VERT, UP_FRAG } from './shaders';

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function rt(w: number, h: number, type: THREE.TextureDataType, format: THREE.PixelFormat = THREE.RGBAFormat) {
  const t = new THREE.WebGLRenderTarget(w, h, { type, format, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  t.texture.generateMipmaps = false;
  return t;
}

/** Direction toward the sun: lower than Standard's for longer, more legible shadows. */
const SUN_DIR = new THREE.Vector3(-135, 165, 85).normalize();
const SHADOW_MAP = 4096;

/**
 * "Cinematic": the Standard scene rendered into an HDR multisampled target, then a film-style post chain:
 * half-res ambient occlusion, restrained bloom, close-zoom depth of field, depth-based aerial perspective,
 * a sky gradient, ACES tone map + colour grade, light vignette and grain. The shadow map is fitted to the
 * visible ground every frame. Every pass runs inside one renderer.render call, so the shared benchmark
 * times the whole frame.
 */
export class CinematicScene extends Scene3D {
  protected raw: (s: THREE.Object3D, c: THREE.Camera) => void;
  protected camInfo: CamInfo = { x: 0, z: 0, dist: 190, yaw: 0 };
  protected sceneRT!: THREE.WebGLRenderTarget;
  protected aoA!: THREE.WebGLRenderTarget;
  protected aoB!: THREE.WebGLRenderTarget;
  protected down: THREE.WebGLRenderTarget[] = [];
  protected up: THREE.WebGLRenderTarget[] = [];
  protected dofA!: THREE.WebGLRenderTarget;
  protected dofB!: THREE.WebGLRenderTarget;
  protected w = 0; protected h = 0;
  protected quad: THREE.Mesh;
  protected quadScene = new THREE.Scene();
  protected quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  protected mAO: THREE.RawShaderMaterial;
  protected mBlur: THREE.RawShaderMaterial;
  protected mDown: THREE.RawShaderMaterial;
  protected mUp: THREE.RawShaderMaterial;
  protected mComp: THREE.RawShaderMaterial;
  protected black = rt(1, 1, THREE.UnsignedByteType);
  protected white: THREE.DataTexture;
  protected sunCol = new THREE.Color(0xffefd2);
  /** Tweakables, exposed on window.cine for live tuning. */
  readonly params = {
    post: true, ao: 0.85, aoRadius: 1.6, aoIntensity: 1.4, bloom: 0.2, bloomThreshold: 3.5, dof: 0.75,
    haze: 0.42, clouds: 0.3, grain: 0.012, vignette: 0.22, grade: 1, exposure: 1.0,
  };
  protected lb = { m: new THREE.Matrix4(), ax: new THREE.Vector3(), ay: new THREE.Vector3(), az: new THREE.Vector3(),
    v: new THREE.Vector3(), o: new THREE.Vector3(), c: new THREE.Vector3(), ray: new THREE.Ray() };

  constructor(game: Game, container: HTMLElement) {
    super(game, container, 'lowpoly');
    const r = this.renderer;
    this.raw = r.render.bind(r);
    r.render = (s, c) => {
      if (s === this.scene && this.params.post) this.frame();
      else this.raw(s, c);
    };
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    // stronger key light, weaker cooler fill: deeper, more legible shadows and a warm/cool split like late-morning sun
    const hemi = this.scene.children.find((o) => (o as THREE.HemisphereLight).isHemisphereLight) as THREE.HemisphereLight | undefined;
    if (hemi) { hemi.intensity = 0.95; hemi.color.set(0xbcd4ff); hemi.groundColor.set(0x5a4a34); }
    this.sun.intensity = 3.3;
    this.sun.color.set(0xffe2b8);
    this.sunCol.set(0xffe2b8);
    this.sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
    this.patchSteel();

    const mk = (frag: string, uniforms: Record<string, THREE.IUniform>) => new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: FS_VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false,
    });
    this.white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    this.white.needsUpdate = true;
    this.mAO = mk(AO_FRAG, {
      tDepth: { value: null }, uProjInv: { value: new THREE.Matrix4() }, uFullTexel: { value: new THREE.Vector2() },
      uRadius: { value: 1.5 }, uProjScale: { value: 1 }, uIntensity: { value: 1 }, uBias: { value: 0.03 },
    });
    this.mBlur = mk(AO_BLUR_FRAG, { tAO: { value: null }, uDir: { value: new THREE.Vector2() } });
    this.mDown = mk(DOWN_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uPrefilter: { value: 0 }, uThreshold: { value: 1 } });
    this.mUp = mk(UP_FRAG, { tSmall: { value: null }, tCur: { value: null }, uTexel: { value: new THREE.Vector2() }, uMix: { value: 1 } });
    this.mComp = mk(COMPOSITE_FRAG, {
      tColor: { value: null }, tDepth: { value: null }, tAO: { value: null }, tBloom: { value: null }, tDofA: { value: null }, tDofB: { value: null },
      uAORes: { value: new THREE.Vector2(1, 1) }, uProjInv: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() },
      uAO: { value: 0 }, uBloom: { value: 0 }, uDof: { value: 0 }, uFocus: { value: 100 },
      uHazeStart: { value: 100 }, uHazeDens: { value: 0.002 }, uHazeMax: { value: 0.4 },
      uHorizon: { value: new THREE.Color() }, uZenith: { value: new THREE.Color() }, uSunDir: { value: SUN_DIR.clone() },
      uSunCol: { value: new THREE.Color() }, uTable: { value: 0 }, uExposure: { value: 1 }, uTime: { value: 0 },
      uGrain: { value: 0 }, uVignette: { value: 0 }, uGrade: { value: 1 }, uClouds: { value: 0 },
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new THREE.Mesh(g, this.mComp);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
    (window as any).cine = this;
  }

  /** Steel (helmets, pike heads, blades) gets a sharp sun glint; the rest of the shared Lambert material is untouched. */
  protected patchSteel() {
    const steel = new THREE.Color(0xa7b0ba);
    const prev = this.mat.onBeforeCompile;
    this.mat.onBeforeCompile = (sh, r) => {
      prev.call(this.mat, sh, r);
      sh.uniforms.uSteel = { value: steel };
      sh.vertexShader = 'uniform vec3 uSteel;\nvarying float vSteel;\n' + sh.vertexShader.replace('#include <color_vertex>',
        '#include <color_vertex>\n vSteel = 1.0 - smoothstep(0.01, 0.03, distance(color.rgb, uSteel));');
      sh.fragmentShader = 'varying float vSteel;\n' + sh.fragmentShader.replace('#include <lights_fragment_begin>', `#include <lights_fragment_begin>
  #if NUM_DIR_LIGHTS > 0
  if (vSteel > 0.0) {
    vec3 hv = normalize(directLight.direction + geometryViewDir);
    float sp = pow(max(dot(geometryNormal, hv), 0.0), 48.0);
    totalEmissiveRadiance += directLight.color * sp * vSteel * 2.2;
  }
  #endif`);
    };
    this.mat.customProgramCacheKey = () => 'team-steel';
  }

  render(alpha: number, dt: number, cam: CamInfo) {
    this.camInfo = cam;
    this.mComp.uniforms.uTime.value += dt;
    super.render(alpha, dt, cam);
  }

  protected resize() {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const w = Math.max(1, size.x), h = Math.max(1, size.y);
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    this.sceneRT?.depthTexture?.dispose();
    for (const t of [this.sceneRT, this.aoA, this.aoB, this.dofA, this.dofB, ...this.down, ...this.up]) t?.dispose();
    const depth = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
    this.sceneRT = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4, depthTexture: depth, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.sceneRT.texture.generateMipmaps = false;
    const hw = Math.ceil(w / 2), hh = Math.ceil(h / 2);
    this.aoA = rt(hw, hh, THREE.HalfFloatType, THREE.RGFormat);
    this.aoB = rt(hw, hh, THREE.HalfFloatType, THREE.RGFormat);
    this.down = []; this.up = [];
    for (let k = 1; k <= 5; k++) this.down.push(rt(Math.max(1, Math.ceil(w / 2 ** k)), Math.max(1, Math.ceil(h / 2 ** k)), THREE.HalfFloatType));
    for (let k = 1; k <= 4; k++) this.up.push(rt(Math.max(1, Math.ceil(w / 2 ** k)), Math.max(1, Math.ceil(h / 2 ** k)), THREE.HalfFloatType));
    this.dofA = rt(hw, hh, THREE.HalfFloatType);
    this.dofB = rt(Math.ceil(w / 4), Math.ceil(h / 4), THREE.HalfFloatType);
    this.mComp.uniforms.uAORes.value.set(hw, hh);
  }

  protected pass(mat: THREE.Material, target: THREE.WebGLRenderTarget | null) {
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    this.raw(this.quadScene, this.quadCam);
  }

  /** Fit the sun's shadow box to the ground the camera can see (texel-snapped so it does not shimmer when panning). */
  protected fitShadow() {
    const cam = this.camera, ci = this.camInfo, L = this.lb;
    cam.updateMatrixWorld();
    const gy = this.heightAt(ci.x, ci.z);
    L.m.lookAt(SUN_DIR, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0));
    L.ax.setFromMatrixColumn(L.m, 0); L.ay.setFromMatrixColumn(L.m, 1); L.az.setFromMatrixColumn(L.m, 2);
    const maxD = Math.min(520, ci.dist * 2.4 + 40);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const o = L.o.copy(cam.position);
    const add = (p: THREE.Vector3) => {
      for (const dy of [-8, 22]) {
        const px = p.x, py = p.y + dy, pz = p.z;
        const lx = L.ax.x * px + L.ax.y * py + L.ax.z * pz, ly = L.ay.x * px + L.ay.y * py + L.ay.z * pz;
        x0 = Math.min(x0, lx); x1 = Math.max(x1, lx); y0 = Math.min(y0, ly); y1 = Math.max(y1, ly);
      }
    };
    for (const [nx, ny] of [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 1], [0, -1], [-1, 0], [1, 0]]) {
      const dir = L.v.set(nx, ny, 0.5).unproject(cam).sub(o).normalize();
      let t = dir.y < -1e-3 ? (gy - o.y) / dir.y : Infinity;
      const horiz = Math.hypot(dir.x, dir.z);
      if (horiz * t > maxD) t = maxD / Math.max(horiz, 1e-3);
      add(L.c.copy(o).addScaledVector(dir, t));
    }
    const q = 16;
    const hx = Math.ceil((x1 - x0) / 2 / q) * q, hy = Math.ceil((y1 - y0) / 2 / q) * q;
    const tx = (2 * hx) / SHADOW_MAP, ty = (2 * hy) / SHADOW_MAP;
    const cx = Math.round((x0 + x1) / 2 / tx) * tx, cy = Math.round((y0 + y1) / 2 / ty) * ty;
    const focus = L.v.set(ci.x, gy, ci.z);
    const cz = focus.dot(L.az);
    const center = L.c.set(0, 0, 0).addScaledVector(L.ax, cx).addScaledVector(L.ay, cy).addScaledVector(L.az, cz);
    this.sun.target.position.copy(center);
    this.sun.position.copy(center).addScaledVector(L.az, 350);
    this.sun.target.updateMatrixWorld();
    this.sun.updateMatrixWorld();
    const sc = this.sun.shadow.camera;
    sc.left = -hx; sc.right = hx; sc.bottom = -hy; sc.top = hy; sc.near = 1; sc.far = 800;
    sc.updateProjectionMatrix();
    const texel = Math.max(tx, ty);
    this.sun.shadow.normalBias = texel * 1.4;
    this.sun.shadow.bias = -0.0004;
  }

  protected frame() {
    const r = this.renderer, P = this.params, ci = this.camInfo, table = this.fx.table;
    this.resize();
    if (this.shadows) this.fitShadow();
    const w = this.w, h = this.h;

    // 1. scene (without the overlay) into the HDR multisampled target
    this.overlay.visible = false;
    r.setRenderTarget(this.sceneRT);
    this.raw(this.scene, this.camera);
    this.overlay.visible = true;
    const q = this.beginTiming();

    const cam = this.camera;
    const dist = ci.dist;
    const aoK = P.ao * (1 - smooth(260, 380, dist));
    const dofK = P.dof * (1 - smooth(55, 110, dist));
    const bloomK = P.bloom * (1 - table);
    const cu = this.mComp.uniforms;

    // 2. ambient occlusion at half resolution + separable depth-aware blur
    if (aoK > 0.01) {
      const u = this.mAO.uniforms;
      u.tDepth.value = this.sceneRT.depthTexture;
      u.uProjInv.value.copy(cam.projectionMatrixInverse);
      u.uFullTexel.value.set(1 / w, 1 / h);
      // radius grows a little with distance so ranks of men still read as a mass at the default zoom
      const rad = P.aoRadius * THREE.MathUtils.clamp(dist / 140, 0.75, 1.8);
      u.uRadius.value = rad;
      u.uProjScale.value = h / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2));
      u.uIntensity.value = P.aoIntensity;
      u.uBias.value = 0.02 + dist * 0.0002;
      this.pass(this.mAO, this.aoA);
      this.mBlur.uniforms.tAO.value = this.aoA.texture;
      this.mBlur.uniforms.uDir.value.set(1 / this.aoA.width, 0);
      this.pass(this.mBlur, this.aoB);
      this.mBlur.uniforms.tAO.value = this.aoB.texture;
      this.mBlur.uniforms.uDir.value.set(0, 1 / this.aoA.height);
      this.pass(this.mBlur, this.aoA);
      cu.tAO.value = this.aoA.texture;
    } else cu.tAO.value = this.white;

    // 3. bloom: thresholded 13-tap downsample chain, tent upsample back to half resolution
    if (bloomK > 0.001) {
      const d = this.mDown.uniforms;
      let src: THREE.Texture = this.sceneRT.texture, sw = w, sh = h;
      for (let k = 0; k < this.down.length; k++) {
        d.tSrc.value = src; d.uTexel.value.set(1 / sw, 1 / sh);
        d.uPrefilter.value = k === 0 ? 1 : 0; d.uThreshold.value = P.bloomThreshold;
        this.pass(this.mDown, this.down[k]);
        src = this.down[k].texture; sw = this.down[k].width; sh = this.down[k].height;
      }
      const uu = this.mUp.uniforms;
      let small = this.down[this.down.length - 1];
      for (let k = this.up.length - 1; k >= 0; k--) {
        uu.tSmall.value = small.texture; uu.tCur.value = this.down[k].texture;
        uu.uTexel.value.set(1 / small.width, 1 / small.height); uu.uMix.value = 1;
        this.pass(this.mUp, this.up[k]);
        small = this.up[k];
      }
      cu.tBloom.value = this.up[0].texture;
    } else cu.tBloom.value = this.black.texture;

    // 4. depth of field source (only up close): half and quarter resolution blurred copies
    if (dofK > 0.01) {
      const d = this.mDown.uniforms;
      d.uPrefilter.value = 0;
      d.tSrc.value = this.sceneRT.texture; d.uTexel.value.set(1 / w, 1 / h);
      this.pass(this.mDown, this.dofA);
      d.tSrc.value = this.dofA.texture; d.uTexel.value.set(1 / this.dofA.width, 1 / this.dofA.height);
      this.pass(this.mDown, this.dofB);
      cu.tDofA.value = this.dofA.texture; cu.tDofB.value = this.dofB.texture;
    } else { cu.tDofA.value = this.black.texture; cu.tDofB.value = this.black.texture; }

    // 5. composite to the screen
    const fog = this.scene.fog as THREE.Fog;
    cu.tColor.value = this.sceneRT.texture;
    cu.tDepth.value = this.sceneRT.depthTexture;
    cu.uProjInv.value.copy(cam.projectionMatrixInverse);
    cu.uCamWorld.value.copy(cam.matrixWorld);
    cu.uAO.value = aoK;
    cu.uBloom.value = bloomK;
    cu.uDof.value = dofK;
    cu.uFocus.value = dist;
    cu.uHazeStart.value = dist * 0.75;
    cu.uHazeDens.value = 1 / (260 + dist * 1.4);
    cu.uHazeMax.value = P.haze * (1 - table);
    cu.uHorizon.value.copy(fog.color).multiplyScalar(1.02);
    cu.uZenith.value.setRGB(0.16, 0.32, 0.62);
    cu.uSunDir.value.copy(SUN_DIR);
    cu.uSunCol.value.copy(this.sunCol);
    cu.uTable.value = table;
    cu.uClouds.value = P.clouds * (1 - table);
    cu.uExposure.value = 1.05 * P.exposure;
    cu.uGrain.value = P.grain * (1 - 0.5 * table);
    cu.uVignette.value = P.vignette;
    cu.uGrade.value = P.grade * (1 - 0.6 * table);
    this.pass(this.mComp, null);

    // 6. overlay lines straight on top, crisp and unaffected by AO or haze
    const ac = r.autoClear;
    r.autoClear = false;
    this.raw(this.overlay, this.camera);
    r.autoClear = ac;
    this.endTiming(q);
  }

  /** Debug: GPU time of the post chain alone (cine.timePost(); not while benchMeasure runs, queries cannot nest). */
  postTimes: number[] = [];
  protected timing = false;
  protected pending: WebGLQuery[] = [];
  protected beginTiming() {
    if (!this.timing) return null;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    if (!ext) return null;
    const q = gl.createQuery()!;
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    return q;
  }
  protected endTiming(q: WebGLQuery | null) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (q) { gl.endQuery(gl.getExtension('EXT_disjoint_timer_query_webgl2')!.TIME_ELAPSED_EXT); this.pending.push(q); }
    this.pending = this.pending.filter((p) => {
      if (!gl.getQueryParameter(p, gl.QUERY_RESULT_AVAILABLE)) return true;
      this.postTimes.push(gl.getQueryParameter(p, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(p);
      return false;
    });
  }
  setTiming(on: boolean) { this.timing = on; this.postTimes = []; }
}
