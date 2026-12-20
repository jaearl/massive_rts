import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BT, UT } from '../../core/config';
import { Limb, PartBuilder, PartOpts, Rig, V3, Var } from './menBuilder';
import { L } from './menTextures';

// Base colours (sRGB). Textures add the detail; variation channels override some of these per soldier.
const C = {
  skin: 0xd9a585, hair: 0x4a3524, steel: 0x8a929c, iron: 0x5d6168, mail: 0x8a9098, leather: 0x6a4a30, darkLeather: 0x3e2c1e,
  wood: 0x8a6440, darkWood: 0x4d3522, cloth: 0xe8e2d2, linen: 0xb3a688, team: 0xf2f0ea, hose: 0x6d6248, gambeson: 0xd9cfb0,
  horse: 0x6b4a30, hoof: 0x2a221c, straw: 0xa88f52, stone: 0xa19886, stoneDark: 0x7e7669, plaster: 0xc4b89e, timber: 0x4a3626,
  thatch: 0x86704a, shingle: 0x8c8378, crop: 0x9aa64e, field: 0x6a5a3a, rope: 0xb8a27a, white: 0xf2efe6, gold: 0xc9a54a,
  feather: 0xe9e4d8,
};

const o = (c: number, extra: Partial<PartOpts> = {}): PartOpts => ({ c, ...extra });

// ---------------------------------------------------------------------------------------------
// Foot soldiers (forward +Z, feet at y = 0). Three detail levels share the same animation channels.
// ---------------------------------------------------------------------------------------------

type Kit = 'pike' | 'sword' | 'archer' | 'rider' | 'builder';

interface BodyOpt { kit: Kit; y0?: number; torsoLayer: L; torsoTeam: number; sleeve: L; sleeveC: number; sleeveTeam: number;
  /** Split legs at the knee (models of the dying). */
  joints?: boolean; }

const SHOULDER = 1.4, HIP = 0.9;

/** Head with hair and three alternative headgear pieces (only one is shown per man, chosen in the shader). */
function head(b: PartBuilder, kit: Kit, y0: number, near: boolean) {
  const hy = 1.6 + y0;
  const ws = near ? 10 : 6, hs = near ? 7 : 4;
  b.cyl(0.05, 0.055, 0.1, near ? 6 : 4, o(C.skin, { m: L.Skin, vk: Var.Skin, pos: [0, 1.48 + y0, 0] }));
  b.sphere(0.105, ws, hs, o(C.skin, { m: L.Skin, vk: Var.Skin, pos: [0, hy, 0.005], scl: [0.95, 1.12, 1.05] }));
  if (near) {
    b.box(0.03, 0.05, 0.04, o(C.skin, { m: L.Skin, vk: Var.Skin, pos: [0, hy - 0.01, 0.11] }));
    b.box(0.13, 0.06, 0.06, o(C.hair, { m: L.Horse, vk: Var.Hair, pos: [0, hy - 0.085, 0.075] })); // beard / jaw shadow
  }
  const steel = o(C.steel, { m: L.Steel });
  const hA = { ...steel, vk: Var.HelmA }, hB = { ...steel, vk: Var.HelmB }, hN = { vk: Var.NoHelm };
  switch (kit) {
    case 'pike':
    case 'archer':
      // A: kettle hat, B: round skull-cap helm, bare: felt cap / hood
      b.sphere(0.125, ws, near ? 4 : 2, { ...hA, pos: [0, hy + 0.02, 0] }, Math.PI / 2);
      b.cyl(0.215, 0.215, 0.018, near ? 14 : 8, { ...hA, pos: [0, hy + 0.025, 0] });
      b.sphere(0.12, ws, near ? 4 : 2, { ...hB, pos: [0, hy + 0.01, -0.005], scl: [1, 1.15, 1.05] }, Math.PI / 2);
      b.cyl(0.123, 0.123, 0.03, ws, { ...hB, m: L.Leather, c: C.leather, pos: [0, hy + 0.01, -0.005] });
      if (kit === 'archer') {
        b.sphere(0.135, ws, near ? 5 : 3, { ...hN, c: 0x6a6a44, m: L.Cloth, vk: Var.NoHelm, pos: [0, hy + 0.0, -0.02], scl: [1, 1.12, 1.1] }, Math.PI * 0.62);
        b.cone(0.1, 0.25, 5, { ...hN, c: 0x6a6a44, m: L.Cloth, pos: [0, hy + 0.04, -0.15], rot: [-1.9, 0, 0] });
      } else {
        b.sphere(0.115, ws, near ? 4 : 2, { ...hN, c: 0x5a4a36, m: L.Cloth, pos: [0, hy + 0.02, 0], scl: [1.02, 0.9, 1.04] }, Math.PI / 2);
      }
      break;
    case 'sword':
    case 'rider':
      // A: nasal helm over a mail coif, B: bascinet-like pointed helm, bare: mail coif
      b.sphere(0.122, ws, near ? 4 : 2, { ...hA, pos: [0, hy + 0.015, 0], scl: [1, 1.22, 1.05] }, Math.PI / 2);
      if (near) b.box(0.022, 0.1, 0.02, { ...hA, pos: [0, hy - 0.02, 0.12] });
      b.cone(0.125, 0.22, ws, { ...hB, pos: [0, hy + 0.1, -0.01] });
      b.cyl(0.125, 0.125, 0.07, ws, { ...hB, pos: [0, hy - 0.005, -0.01] });
      b.sphere(0.12, ws, near ? 5 : 3, { ...hN, c: C.mail, m: L.Mail, pos: [0, hy + 0.005, -0.012], scl: [1, 1.1, 1.08] }, Math.PI * 0.6);
      // the coif shows under the helmets too
      b.cyl(0.1, 0.15, 0.12, ws, o(C.mail, { m: L.Mail, pos: [0, 1.46 + y0, -0.01] }));
      break;
    case 'builder':
      b.cyl(0.08, 0.27, 0.12, near ? 12 : 6, o(C.straw, { m: L.Thatch, pos: [0, hy + 0.1, 0], uv: 0.4 }));
      break;
  }
}

/** Legs that bend at the knee. */
function legs(b: PartBuilder, near: boolean, boots: boolean, y0: number) {
  for (const [sx, limb] of [[-1, Limb.LegL], [1, Limb.LegR]] as [number, Limb][]) {
    const x = sx * 0.1, leg = { limb, piv: [HIP, 0] as [number, number] }, n = near ? 6 : 4;
    const hose = o(C.hose, { m: L.Cloth, vk: Var.Hose, ...leg }), dark = o(C.darkLeather, { m: L.Leather, ...leg });
    b.seg([x, HIP + y0, 0], [x, 0.46 + y0, 0], 0.085, 0.071, n, hose);
    b.seg([x, 0.5 + y0, 0], [x, 0.09 + y0, 0], 0.07, 0.058, n, { ...(boots ? dark : hose), seg: 1 });
    b.box(0.1, 0.08, 0.25, { ...dark, seg: 2, pos: [x, 0.04 + y0, 0.04] });
  }
}

/** Torso, arms, legs. Arms: left = ArmL (pivot at the shoulder), right = ArmR or a kit-specific channel. */
function body(b: PartBuilder, p: BodyOpt, near: boolean) {
  const y0 = p.y0 ?? 0;
  const s6 = near ? 8 : 5;
  const seated = p.kit === 'rider';
  // legs
  if (p.joints) legs(b, near, seated, y0);
  else if (!seated) {
    for (const [sx, limb] of [[-1, Limb.LegL], [1, Limb.LegR]] as [number, Limb][]) {
      const x = sx * 0.1;
      b.seg([x, HIP, 0], [x, 0.09, 0], 0.085, 0.058, near ? 6 : 4, o(C.hose, { m: L.Cloth, vk: Var.Hose, limb, piv: [HIP, 0] }));
      b.box(0.1, 0.08, 0.25, o(C.darkLeather, { m: L.Leather, limb, piv: [HIP, 0], pos: [x, 0.04, 0.04] }));
    }
  } else {
    for (const sx of [-1, 1]) {
      b.seg([sx * 0.14, HIP + y0, 0.02], [sx * 0.36, HIP + y0 - 0.32, 0.2], 0.08, 0.065, near ? 6 : 4, o(C.hose, { m: L.Cloth, vk: Var.Hose }));
      b.seg([sx * 0.36, HIP + y0 - 0.32, 0.2], [sx * 0.37, HIP + y0 - 0.75, 0.05], 0.06, 0.05, near ? 6 : 4, o(C.darkLeather, { m: L.Leather }));
    }
  }
  // tunic skirt (team), torso, shoulders, belt
  const team = { team: 1 };
  if (p.kit === 'builder') b.cyl(0.2, 0.25, 0.42, s6, o(C.linen, { m: L.Cloth, vk: Var.Cloth, pos: [0, 0.78, 0] }));
  else b.cyl(0.2, seated ? 0.3 : 0.27, 0.42, s6, o(C.team, { m: p.torsoLayer, ...team, pos: [0, 0.78 + y0, 0], uv: 0.4 }));
  b.cyl(0.225, 0.17, 0.47, s6, o(p.kit === 'builder' ? C.linen : C.team,
    { m: p.torsoLayer, team: p.torsoTeam, vk: p.kit === 'builder' ? Var.Cloth : Var.None, pos: [0, 1.18 + y0, 0], scl: [1, 1, 0.78], uv: 0.4 }));
  b.sphere(0.22, s6, near ? 4 : 2, o(p.kit === 'builder' ? C.linen : C.team,
    { m: p.torsoLayer, team: p.torsoTeam, vk: p.kit === 'builder' ? Var.Cloth : Var.None, pos: [0, 1.41 + y0, 0], scl: [1, 0.4, 0.78], uv: 0.4 }), Math.PI / 2);
  b.cyl(0.192, 0.192, 0.055, s6, o(C.leather, { m: L.Leather, vk: Var.Leather, pos: [0, 0.97 + y0, 0], scl: [1, 1, 0.8] }));
  if (near && p.kit !== 'builder') b.box(0.05, 0.05, 0.02, o(C.gold, { m: L.Steel, pos: [0, 0.97 + y0, 0.155] }));
  // arms
  const sh = SHOULDER + y0;
  const armL = p.kit === 'archer' ? Limb.BowArm : Limb.ArmL;
  const armR = p.kit === 'archer' ? Limb.DrawArm : p.kit === 'builder' ? Limb.Hammer : p.kit === 'pike' || p.kit === 'rider' ? (p.joints ? Limb.ArmHold : Limb.None) : Limb.ArmR;
  const handFwd = p.kit === 'pike' ? 0.22 : 0.06;
  for (const [sx, limb] of [[-1, armL], [1, armR]] as [number, Limb][]) {
    const fwd = sx > 0 ? handFwd : (p.kit === 'pike' ? 0.18 : 0.08);
    const hand: V3 = [sx * 0.27, sh - (p.kit === 'pike' ? 0.42 : 0.5), fwd];
    const elbow: V3 = [sx * 0.27, sh - 0.27, 0.0];
    const so = o(p.sleeveC, { m: p.sleeve, team: p.sleeveTeam, vk: p.kit === 'builder' ? Var.Cloth : Var.None, limb, piv: [sh, 0], uv: 0.3 });
    b.seg([sx * 0.24, sh, 0], elbow, 0.068, 0.058, near ? 6 : 4, so);
    const seg = 1 + Math.atan2(fwd, elbow[1] - hand[1]) / 2;
    b.seg(elbow, hand, 0.058, 0.048, near ? 6 : 4, { ...so, seg });
    b.ico(0.045, o(C.skin, { m: L.Skin, vk: Var.Skin, seg, limb, piv: [sh, 0], pos: [hand[0], hand[1] - 0.03, hand[2]] }));
  }
}

/** Bend of the right / left elbow at rest with a sword or shield, as the forearm's segment code. */
const SWORD_SEG = 1 + Math.atan2(0.06, 0.23) / 2, SHIELD_SEG = 1 + Math.atan2(0.08, 0.23) / 2;

function footSoldier(type: number, near: boolean, joints = false) {
  const b = new PartBuilder(joints ? Rig.DyingMan : Rig.Foot);
  switch (type) {
    case UT.Pike: {
      body(b, { joints, kit: 'pike', torsoLayer: L.Quilt, torsoTeam: 1, sleeve: L.Quilt, sleeveC: C.gambeson, sleeveTeam: 0.8 }, near);
      head(b, 'pike', 0, near);
      // 5 m pike, upright at rest, held at the hand (pivot); levelled in the shader
      const hx = 0.27, hy = SHOULDER - 0.42, hz = 0.2;
      const pole = o(C.wood, { m: L.Wood, limb: Limb.Pole, piv: [hy, hz], uv: 0.6 });
      b.cyl(0.022, 0.026, 5.0, near ? 5 : 4, { ...pole, pos: [hx, hy + 1.45, hz] });
      b.cone(0.032, 0.3, 4, { ...pole, c: C.steel, m: L.Steel, pos: [hx, hy + 4.1, hz] });
      if (near) b.box(0.04, 0.12, 0.04, { ...pole, c: C.iron, m: L.Steel, pos: [hx, hy + 3.9, hz] });
      // sword at the hip
      b.seg([-0.22, 0.95, -0.02], [-0.3, 0.38, 0.12], 0.025, 0.02, 4, o(C.darkLeather, { m: L.Leather }));
      break;
    }
    case UT.Sword: {
      body(b, { joints, kit: 'sword', torsoLayer: L.Cloth, torsoTeam: 1, sleeve: L.Mail, sleeveC: C.mail, sleeveTeam: 0 }, near);
      head(b, 'sword', 0, near);
      // mail skirt below the surcoat
      b.cyl(0.25, 0.29, 0.14, near ? 8 : 5, o(C.mail, { m: L.Mail, pos: [0, 0.52, 0], uv: 0.25 }));
      // arming sword in the right hand
      const hand: V3 = [0.27, SHOULDER - 0.5, 0.06];
      const sw = o(C.steel, { m: L.Steel, limb: joints ? Limb.Sword : Limb.ArmR, seg: SWORD_SEG, piv: [SHOULDER, 0] });
      const tip: V3 = [0.27, hand[1] + 0.62, hand[2] + 0.55];
      b.seg([hand[0], hand[1] + 0.06, hand[2] + 0.05], tip, 0.022, 0.006, 4, { ...sw, flat: true });
      b.seg([0.27, hand[1], hand[2] - 0.02], [0.27, hand[1] + 0.06, hand[2] + 0.04], 0.018, 0.018, 4, { ...sw, c: C.darkLeather, m: L.Leather });
      b.box(0.2, 0.025, 0.03, { ...sw, c: C.iron, pos: [0.27, hand[1] + 0.06, hand[2] + 0.05], rot: [-0.73, 0, 0] });
      // heater shield on the left arm, painted in team colours with a pale cross
      shield(b, [-0.3, 1.05, 0.24], near, [SHOULDER, 0], joints ? Limb.Shield : Limb.ArmL);
      break;
    }
    case UT.Archer: {
      body(b, { joints, kit: 'archer', torsoLayer: L.Cloth, torsoTeam: 1, sleeve: L.Cloth, sleeveC: C.linen, sleeveTeam: 0.5 }, near);
      head(b, 'archer', 0, near);
      // leather jerkin over the tunic
      b.cyl(0.226, 0.2, 0.36, near ? 8 : 5, o(C.leather, { m: L.Leather, vk: Var.Leather, pos: [0, 1.2, 0], scl: [1, 1, 0.8] }), true);
      // longbow held in the left hand, kept upright (moves with the hand)
      const hand: V3 = [-0.27, SHOULDER - 0.5, 0.08];
      const bow = new THREE.TorusGeometry(0.85, near ? 0.014 : 0.02, 3, near ? 10 : 6, 1.8);
      bow.rotateZ(-0.9); // arc symmetric around +x
      bow.translate(-0.85, 0, 0); // grip on the origin, tips toward -x
      bow.rotateY(-Math.PI / 2); // tips curve back toward the archer
      b.add(bow, o(C.wood, { m: L.Wood, limb: Limb.Bow, piv: [SHOULDER, 0], pos: [hand[0], hand[1] + 0.05, hand[2] + 0.04] }));
      // quiver on the back
      b.cyl(0.06, 0.05, 0.55, 6, o(C.leather, { m: L.Leather, pos: [0.12, 1.12, -0.2], rot: [-0.25, 0, -0.25] }));
      if (near) b.box(0.1, 0.1, 0.06, o(C.feather, { m: L.Cloth, pos: [0.19, 1.42, -0.28], rot: [-0.25, 0, -0.25] }));
      break;
    }
  }
  return b.build();
}

/** Heater shield (team colour face, iron rim, pale cross) on the left arm. */
function shield(b: PartBuilder, c: V3, near: boolean, piv: [number, number] = [SHOULDER, 0], limb = Limb.ArmL) {
  const sh = new THREE.Shape();
  sh.moveTo(-0.27, 0.32); sh.lineTo(0.27, 0.32); sh.lineTo(0.27, 0.05);
  sh.quadraticCurveTo(0.25, -0.25, 0, -0.42); sh.quadraticCurveTo(-0.25, -0.25, -0.27, 0.05); sh.closePath();
  const face = new THREE.ExtrudeGeometry(sh, { depth: 0.035, bevelEnabled: false, curveSegments: near ? 4 : 2 });
  const rot: V3 = [0, -0.35, 0];
  b.add(face, o(C.team, { m: L.Wood, team: 1, limb, seg: SHIELD_SEG, piv, pos: c, rot, uv: 0.7 }));
  if (near) {
    const sx = Math.sin(-0.35), cz = Math.cos(-0.35);
    const fz = 0.04; // in front of the face
    const fp: V3 = [c[0] + sx * fz, c[1], c[2] + cz * fz];
    b.box(0.07, 0.6, 0.012, o(C.white, { m: L.Cloth, limb, seg: SHIELD_SEG, piv, pos: [fp[0], fp[1] - 0.04, fp[2]], rot }));
    b.box(0.46, 0.07, 0.012, o(C.white, { m: L.Cloth, limb, seg: SHIELD_SEG, piv, pos: [fp[0], fp[1] + 0.1, fp[2]], rot }));
  }
}

function midArm(b: PartBuilder, sx: number, arm: PartOpts, y0 = 0) {
  b.box(0.1, 0.3, 0.11, { ...arm, pos: [sx * 0.27, SHOULDER - 0.13 + y0, 0.02] });
  b.box(0.09, 0.27, 0.1, { ...arm, seg: 1, pos: [sx * 0.27, SHOULDER - 0.37 + y0, 0.02] });
}
function midLeg(b: PartBuilder, sx: number, leg: PartOpts, y0 = 0) {
  b.box(0.13, 0.46, 0.15, { ...leg, pos: [sx * 0.1, 0.69 + y0, 0.01] });
  b.box(0.12, 0.46, 0.15, { ...leg, seg: 1, pos: [sx * 0.1, 0.27 + y0, 0.01] });
}

/** Middle distance (roughly 10-30 px tall): same silhouette and animation, a fraction of the triangles. */
function footSoldierMid(type: number, joints = false) {
  const b = new PartBuilder(joints ? Rig.DyingMan : Rig.Foot);
  const team = type === UT.Pike ? L.Quilt : L.Cloth;
  for (const [sx, limb] of [[-1, Limb.LegL], [1, Limb.LegR]] as [number, Limb][]) {
    const leg = o(C.hose, { m: L.Cloth, vk: Var.Hose, limb, piv: [HIP, 0] });
    if (joints) midLeg(b, sx, leg);
    else b.box(0.13, 0.86, 0.15, { ...leg, pos: [sx * 0.1, 0.47, 0.01] });
  }
  b.cyl(0.21, 0.27, 0.95, 5, o(C.team, { m: team, team: 1, pos: [0, 1.04, 0], scl: [1, 1, 0.8] }));
  b.ico(0.12, o(C.skin, { m: L.Skin, vk: Var.Skin, pos: [0, 1.6, 0] }));
  const steel = o(C.steel, { m: L.Steel });
  if (type === UT.Archer) {
    b.sphere(0.13, 5, 2, { ...steel, vk: Var.HelmA, pos: [0, 1.63, 0] }, Math.PI / 2);
    b.sphere(0.13, 5, 2, { ...steel, vk: Var.HelmB, pos: [0, 1.63, 0] }, Math.PI / 2);
    b.sphere(0.14, 5, 2, o(0x6a6a44, { m: L.Cloth, vk: Var.NoHelm, pos: [0, 1.6, -0.01], scl: [1, 1.2, 1.1] }), Math.PI * 0.6);
  } else {
    b.cone(0.14, 0.2, 5, { ...steel, vk: Var.HelmA, pos: [0, 1.72, 0] });
    b.sphere(0.13, 5, 2, { ...steel, vk: Var.HelmB, pos: [0, 1.63, 0] }, Math.PI / 2);
    b.sphere(0.13, 5, 2, o(type === UT.Sword ? C.mail : 0x5a4a36, { m: type === UT.Sword ? L.Mail : L.Cloth, vk: Var.NoHelm, pos: [0, 1.62, 0] }), Math.PI / 2);
  }
  const sleeve = type === UT.Sword ? C.mail : type === UT.Pike ? C.gambeson : C.linen;
  const armL = type === UT.Archer ? Limb.BowArm : Limb.ArmL;
  const armR = type === UT.Archer ? Limb.DrawArm : type === UT.Pike ? (joints ? Limb.ArmHold : Limb.None) : Limb.ArmR;
  for (const [sx, limb] of [[-1, armL], [1, armR]] as [number, Limb][]) {
    const arm = o(sleeve, { m: type === UT.Sword ? L.Mail : L.Cloth, team: type === UT.Sword ? 0 : 0.6, limb, piv: [SHOULDER, 0] });
    if (joints) midArm(b, sx, arm);
    else b.box(0.1, 0.52, 0.11, { ...arm, pos: [sx * 0.27, SHOULDER - 0.24, 0.03] });
  }
  if (type === UT.Pike) {
    const hy = SHOULDER - 0.42;
    b.cyl(0.03, 0.03, 5.0, 3, o(C.wood, { m: L.Wood, limb: Limb.Pole, piv: [hy, 0.2], pos: [0.27, hy + 1.45, 0.2] }));
    b.cone(0.045, 0.3, 3, o(C.steel, { m: L.Steel, limb: Limb.Pole, piv: [hy, 0.2], pos: [0.27, hy + 4.1, 0.2] }));
  } else if (type === UT.Sword) {
    b.box(0.03, 0.75, 0.05, o(C.steel, { m: L.Steel, limb: joints ? Limb.Sword : Limb.ArmR, seg: SWORD_SEG, piv: [SHOULDER, 0], pos: [0.27, 1.22, 0.35], rot: [0.73, 0, 0] }));
    b.box(0.55, 0.68, 0.05, o(C.team, { m: L.Wood, team: 1, limb: joints ? Limb.Shield : Limb.ArmL, seg: SHIELD_SEG, piv: [SHOULDER, 0], pos: [-0.3, 1.05, 0.26], rot: [0, -0.35, 0] }));
  } else {
    b.box(0.04, 1.6, 0.05, o(C.wood, { m: L.Wood, limb: Limb.Bow, piv: [SHOULDER, 0], pos: [-0.27, 0.95, 0.15] }));
    b.box(0.1, 0.5, 0.1, o(C.leather, { m: L.Leather, pos: [0.12, 1.12, -0.2], rot: [-0.25, 0, -0.25] }));
  }
  return b.build();
}

/** Far: a handful of boxes, no shadow. Pikes still rise and fall with the battalion's state. */
function footSoldierFar(type: number) {
  const b = new PartBuilder(Rig.Foot);
  b.box(0.36, 0.9, 0.2, o(C.hose, { m: L.Flat, vk: Var.Hose, pos: [0, 0.45, 0] }));
  b.box(0.48, 0.78, 0.36, o(C.team, { m: L.Flat, team: 1, pos: [0, 1.05, 0] }));
  b.box(0.24, 0.3, 0.26, o(type === UT.Archer ? 0x6a6a44 : C.steel, { m: L.Flat, pos: [0, 1.6, 0] }));
  if (type === UT.Pike) b.box(0.07, 5.0, 0.07, o(C.wood, { m: L.Flat, limb: Limb.Pole, piv: [0.98, 0.2], pos: [0.27, 2.43, 0.2] }));
  else if (type === UT.Sword) b.box(0.55, 0.68, 0.08, o(C.team, { m: L.Flat, team: 1, pos: [-0.25, 1.05, 0.26] }));
  else b.box(0.07, 1.6, 0.08, o(C.wood, { m: L.Flat, pos: [-0.3, 0.95, 0.12] }));
  return b.build();
}

// ---------------------------------------------------------------------------------------------
// Cavalry: a proper horse (barrel body, arched neck, jointed legs, tail) in a team caparison, with a knight.
// ---------------------------------------------------------------------------------------------

function horse(b: PartBuilder, lod: 0 | 1 | 2) {
  const near = lod === 0;
  const coat = o(C.horse, { m: L.Horse, vk: Var.Coat, uv: 0.8 });
  if (lod === 2) {
    b.box(0.56, 0.6, 1.5, { ...coat, m: L.Flat, pos: [0, 1.2, 0] });
    b.box(0.26, 0.7, 0.45, { ...coat, m: L.Flat, pos: [0, 1.6, 0.85], rot: [-0.5, 0, 0] });
    b.box(0.5, 0.9, 0.2, { ...coat, m: L.Flat, pos: [0, 0.45, 0.5] });
    b.box(0.5, 0.9, 0.2, { ...coat, m: L.Flat, pos: [0, 0.45, -0.5] });
    b.box(0.66, 0.5, 1.2, o(C.team, { m: L.Flat, team: 1, pos: [0, 1.0, -0.05] }));
    return;
  }
  // barrel
  const body = new THREE.CapsuleGeometry(0.33, 0.85, near ? 4 : 2, near ? 10 : 6);
  b.add(body, { ...coat, pos: [0, 1.2, -0.02], rot: [Math.PI / 2, 0, 0], scl: [1, 1, 1.05] });
  // chest and hindquarters
  b.sphere(0.34, near ? 10 : 6, near ? 6 : 3, { ...coat, pos: [0, 1.22, 0.55], scl: [0.95, 1.0, 0.85] });
  b.sphere(0.34, near ? 10 : 6, near ? 6 : 3, { ...coat, pos: [0, 1.2, -0.58], scl: [1.0, 0.95, 0.9] });
  // neck and head (they nod together)
  const nk = { ...coat, limb: Limb.HorseHead, piv: [1.4, 0.6] as [number, number] };
  b.seg([0, 1.35, 0.62], [0, 1.88, 0.98], 0.2, 0.13, near ? 8 : 5, nk);
  b.seg([0, 1.92, 0.98], [0, 1.6, 1.36], 0.11, 0.07, near ? 7 : 5, { ...nk, scl: [1, 1, 1] });
  b.ico(0.1, { ...nk, pos: [0, 1.9, 1.0] });
  if (near) {
    b.cone(0.03, 0.1, 4, { ...nk, pos: [-0.06, 2.04, 0.96] });
    b.cone(0.03, 0.1, 4, { ...nk, pos: [0.06, 2.04, 0.96] });
    b.box(0.04, 0.12, 0.5, { ...nk, c: C.hair, vk: Var.Hair, pos: [0, 1.78, 0.78], rot: [-0.95, 0, 0] });
    // bridle
    b.cyl(0.075, 0.075, 0.03, 6, { ...nk, c: C.darkLeather, m: L.Leather, vk: Var.None, pos: [0, 1.62, 1.3], rot: [0.9, 0, 0] });
  }
  // legs: upper and lower segments plus hoof, swinging from the shoulder / hip
  const legs: [Limb, number, number, number][] = [
    [Limb.HorseFL, -0.17, 0.5, 1], [Limb.HorseFR, 0.17, 0.5, 1], [Limb.HorseHL, -0.17, -0.55, -1], [Limb.HorseHR, 0.17, -0.55, -1],
  ];
  for (const [limb, x, z, f] of legs) {
    const top = f > 0 ? 1.12 : 1.2;
    const leg = { ...coat, limb, piv: [top, z] as [number, number] };
    const knee: V3 = [x, 0.58, z + (f > 0 ? 0.04 : -0.1)];
    b.seg([x, top, z], knee, f > 0 ? 0.1 : 0.13, 0.06, near ? 6 : 4, leg);
    b.seg(knee, [x, 0.1, z], 0.05, 0.045, near ? 5 : 4, { ...leg, seg: 1 });
    b.cyl(0.06, 0.065, 0.1, near ? 6 : 4, { ...leg, seg: 1, c: C.hoof, m: L.Leather, vk: Var.None, pos: [x, 0.05, z + 0.01] });
  }
  // tail
  b.seg([0, 1.4, -0.85], [0, 0.85, -1.05], 0.07, 0.035, 5, { ...coat, c: C.hair, vk: Var.Hair, limb: Limb.Tail, piv: [1.4, -0.85] });
  // caparison (team cloth) and saddle
  const cap = o(C.team, { m: L.Cloth, team: 1, uv: 0.5 });
  // caparison: cloth draped over the barrel (open underneath), falling in side panels toward the knees
  const capGeo = new THREE.CylinderGeometry(0.375, 0.375, 1.5, near ? 12 : 7, 1, true, 1.15, Math.PI * 2 - 2.3);
  b.add(capGeo, { ...cap, pos: [0, 1.2, -0.04], rot: [Math.PI / 2, 0, 0] });
  for (const sx of [-1, 1]) b.box(0.025, 0.42, 1.5, { ...cap, pos: [sx * 0.345, 0.93, -0.04], rot: [0, 0, sx * 0.08] });
  b.box(0.5, 0.1, 0.5, o(C.darkLeather, { m: L.Leather, pos: [0, 1.56, -0.05] }));
  b.box(0.42, 0.18, 0.08, o(C.darkLeather, { m: L.Leather, pos: [0, 1.65, -0.28] }));
}

function cavalry(lod: 0 | 1 | 2, joints = false) {
  const b = new PartBuilder(joints ? Rig.DyingHorse : Rig.Horse);
  horse(b, lod);
  if (joints) b.rig = Rig.DyingRider;
  const y0 = 0.72; // rider's hip on the saddle
  if (lod === 2) {
    b.box(0.46, 0.7, 0.36, o(C.team, { m: L.Flat, team: 1, pos: [0, 1.95, -0.05] }));
    b.box(0.26, 0.3, 0.26, o(C.steel, { m: L.Flat, pos: [0, 2.45, -0.05] }));
    b.box(0.06, 3.4, 0.06, o(C.wood, { m: L.Flat, limb: Limb.Pole, piv: [1.75, 0.2], pos: [0.3, 2.85, 0.2] }));
    return b.build();
  }
  const near = lod === 0;
  if (near) {
    body(b, { joints, kit: 'rider', y0, torsoLayer: L.Cloth, torsoTeam: 1, sleeve: L.Mail, sleeveC: C.mail, sleeveTeam: 0 }, true);
    head(b, 'rider', y0, true);
    shield(b, [-0.32, 1.05 + y0, 0.18], true, [SHOULDER + y0, 0], joints ? Limb.Shield : Limb.ArmL);
  } else {
    b.cyl(0.21, 0.27, 0.95, 5, o(C.team, { m: L.Cloth, team: 1, pos: [0, 1.04 + y0, 0], scl: [1, 1, 0.8] }));
    b.ico(0.12, o(C.skin, { m: L.Skin, vk: Var.Skin, pos: [0, 1.6 + y0, 0] }));
    b.cone(0.14, 0.22, 5, o(C.steel, { m: L.Steel, pos: [0, 1.72 + y0, 0] }));
    if (joints) for (const [sx, leg, arm] of [[-1, Limb.LegL, Limb.ArmL], [1, Limb.LegR, Limb.ArmR]] as [number, Limb, Limb][]) {
      midLeg(b, sx, o(C.hose, { m: L.Cloth, vk: Var.Hose, limb: leg }), y0);
      midArm(b, sx, o(C.mail, { m: L.Mail, limb: arm }), y0);
    } else for (const sx of [-1, 1]) b.box(0.12, 0.6, 0.14, o(C.hose, { m: L.Cloth, vk: Var.Hose, pos: [sx * 0.32, 1.0 + y0 - 0.35, 0.1], rot: [0.3, 0, 0] }));
    b.box(0.5, 0.6, 0.05, o(C.team, { m: L.Wood, team: 1, limb: joints ? Limb.Shield : Limb.None, seg: SHIELD_SEG, pos: [-0.32, 1.05 + y0, 0.18], rot: [0, -0.35, 0] }));
  }
  // lance: upright on the march, couched at the charge and in melee
  const hy = SHOULDER + y0 - 0.45, hz = 0.2;
  const lance = o(C.wood, { m: L.Wood, limb: Limb.Pole, piv: [hy, hz], uv: 0.6 });
  b.cyl(0.026, 0.04, 3.6, near ? 6 : 4, { ...lance, pos: [0.3, hy + 1.0, hz] });
  b.cone(0.035, 0.25, 4, { ...lance, c: C.steel, m: L.Steel, pos: [0.3, hy + 2.9, hz] });
  if (near) {
    // pennon in team colours below the lance head
    b.box(0.012, 0.14, 0.34, { ...lance, c: C.team, m: L.Cloth, team: 1, pos: [0.3, hy + 2.6, hz - 0.18] });
    b.cone(0.05, 0.12, 6, { ...lance, c: C.iron, m: L.Steel, pos: [0.3, hy + 0.05, hz], rot: [Math.PI, 0, 0] });
  }
  return b.build();
}

// ---------------------------------------------------------------------------------------------
// Catapult
// ---------------------------------------------------------------------------------------------

function catapult(lod: 0 | 1 | 2, dying = false) {
  const b = new PartBuilder(dying ? Rig.DyingEngine : Rig.Static);
  // how it breaks up (read for the dying only): part number, and its pivot (seg = x, piv = y, z)
  const part = (n: number, x: number, y: number, z: number) => ({ limb: n as Limb, seg: x, piv: [y, z] as [number, number] });
  const wood = o(C.wood, { m: L.Wood, uv: 1.2 }), dark = o(C.darkWood, { m: L.Wood, uv: 1.2 });
  const frame = part(1, 0, 0.6, 0), uprights = part(3, 0, 0.7, 0.25), arm = part(4, 0, 1.4, -0.35), banner = part(6, 0.7, 0.6, -0.5);
  b.box(0.18, 0.22, 2.3, { ...wood, ...frame, pos: [-0.6, 0.6, 0] });
  b.box(0.18, 0.22, 2.3, { ...wood, ...frame, pos: [0.6, 0.6, 0] });
  for (const z of [-0.9, 0.9]) b.box(1.4, 0.16, 0.16, { ...wood, ...frame, pos: [0, 0.62, z] });
  for (const [wx, wz] of [[-0.8, 0.75], [0.8, 0.75], [-0.8, -0.75], [0.8, -0.75]] as [number, number][]) {
    const wheel = part(2, wx, 0.42, wz);
    b.cyl(0.42, 0.42, 0.12, lod === 0 ? 12 : 7, { ...dark, ...wheel, pos: [wx, 0.42, wz], rot: [0, 0, Math.PI / 2] });
    if (lod === 0) b.cyl(0.43, 0.43, 0.05, 12, o(C.iron, { m: L.Steel, ...wheel, pos: [wx, 0.42, wz], rot: [0, 0, Math.PI / 2] }), true);
  }
  // A-frame uprights and crossbar
  for (const sx of [-1, 1]) {
    b.seg([sx * 0.55, 0.7, -0.2], [sx * 0.45, 1.85, 0.25], 0.08, 0.07, 4, { ...wood, ...uprights });
    b.seg([sx * 0.55, 0.7, 0.75], [sx * 0.45, 1.85, 0.25], 0.07, 0.06, 4, { ...wood, ...uprights });
  }
  b.box(1.1, 0.14, 0.14, { ...dark, ...uprights, pos: [0, 1.78, 0.25] });
  // throwing arm, cup and counterweight
  b.box(0.14, 0.14, 2.6, { ...wood, ...arm, pos: [0, 1.4, -0.35], rot: [0.45, 0, 0] });
  b.cyl(0.22, 0.15, 0.18, 8, o(C.darkLeather, { m: L.Leather, ...arm, pos: [0, 1.95, -1.5] }));
  b.box(0.62, 0.55, 0.55, o(C.stoneDark, { m: L.Rubble, ...part(5, 0, 0.95, 0.7), pos: [0, 0.95, 0.7] }));
  b.box(0.05, 0.6, 0.45, o(C.team, { m: L.Cloth, team: 1, ...banner, pos: [0.7, 1.3, -0.6] }));
  b.box(0.04, 1.2, 0.04, o(C.darkWood, { m: L.Wood, ...banner, pos: [0.7, 1.2, -0.38] }));
  if (lod === 0) b.ico(0.22, o(C.stone, { m: L.Rubble, ...part(7, 0, 2.08, -1.5), pos: [0, 2.08, -1.5] }));
  return b.build(dying ? false : undefined);
}

/** Men a few pixels tall: the right colours in the right places out of open tubes, about 20 to 50 triangles. */
function unitTiny(type: number) {
  const steel = o(type === UT.Archer ? 0x6a6a44 : C.steel, { m: L.Flat });
  if (type === UT.Siege) {
    const b = new PartBuilder(Rig.Static);
    const wood = o(C.wood, { m: L.Flat });
    b.box(1.5, 0.35, 2.8, { ...wood, pos: [0, 0.75, 0] });
    b.box(0.2, 0.2, 2.6, { ...wood, pos: [0, 1.4, -0.35], rot: [0.45, 0, 0] });
    for (const sx of [-1, 1]) b.box(0.15, 0.9, 2.5, o(C.darkWood, { m: L.Flat, pos: [sx * 0.85, 0.45, 0] }));
    return b.build();
  }
  const cav = type === UT.Cav;
  const b = new PartBuilder(cav ? Rig.Horse : Rig.Foot);
  const y0 = cav ? 0.75 : 0;
  if (cav) {
    const coat = o(C.horse, { m: L.Flat, vk: Var.Coat });
    b.box(0.66, 0.75, 1.5, o(C.team, { m: L.Flat, team: 1, pos: [0, 1.1, 0] }));
    b.cyl(0.14, 0.24, 0.85, 3, { ...coat, pos: [0, 1.65, 0.9], rot: [0.6, 0, 0] }, true);
    for (const z of [-0.5, 0.5]) b.cyl(0.22, 0.16, 0.8, 3, { ...coat, pos: [0, 0.4, z] }, true);
  } else b.cyl(0.2, 0.15, 0.75, 3, o(C.hose, { m: L.Flat, vk: Var.Hose, pos: [0, 0.37, 0] }), true);
  b.cyl(0.25, 0.3, 0.85, 4, o(C.team, { m: L.Flat, team: 1, pos: [0, 1.05 + y0, 0] }), true);
  b.cyl(0.03, 0.18, 0.36, 4, { ...steel, pos: [0, 1.64 + y0, 0] }, true);
  if (type === UT.Pike) b.cyl(0.05, 0.05, 5.0, 3, o(C.wood, { m: L.Flat, limb: Limb.Pole, piv: [0.98, 0.2], pos: [0.27, 2.43, 0.2] }), true);
  return b.build();
}

export function unitGeo(type: number, lod: 0 | 1 | 2 | 3) {
  if (lod === 3) return unitTiny(type);
  if (type === UT.Cav) return cavalry(lod);
  if (type === UT.Siege) return catapult(lod);
  if (lod === 0) return footSoldier(type, true);
  if (lod === 1) return footSoldierMid(type);
  return footSoldierFar(type);
}

/** A builder: peasant in an undyed smock and a team-coloured hood-cape, straw hat, hammer. */
export function builderGeo() {
  const b = new PartBuilder(Rig.Foot);
  body(b, { kit: 'builder', torsoLayer: L.Cloth, torsoTeam: 0, sleeve: L.Cloth, sleeveC: C.linen, sleeveTeam: 0 }, true);
  head(b, 'builder', 0, true);
  b.cyl(0.24, 0.28, 0.2, 8, o(C.team, { m: L.Cloth, team: 1, pos: [0, 1.38, 0], scl: [1, 1, 0.82] }));
  const hand: V3 = [0.27, SHOULDER - 0.5, 0.06];
  const hm = o(C.wood, { m: L.Wood, limb: Limb.Hammer, piv: [SHOULDER, 0] });
  b.seg([hand[0], hand[1] - 0.05, hand[2]], [hand[0], hand[1] + 0.3, hand[2] + 0.25], 0.02, 0.02, 4, hm);
  b.box(0.08, 0.08, 0.18, { ...hm, c: C.iron, m: L.Steel, pos: [hand[0], hand[1] + 0.3, hand[2] + 0.25], rot: [0.9, 0, 0] });
  b.box(0.36, 0.42, 0.2, o(C.linen, { m: L.Cloth, pos: [0, 1.0, -0.24] })); // pack
  return b.build();
}

/** The dead from a distance: open tubes, but the same joints, so they lie exactly as they do up close. */
function deadFar(type: number) {
  const cav = type === UT.Cav, b = new PartBuilder(Rig.DyingHorse), y0 = cav ? 0.72 : 0;
  if (cav) {
    const coat = o(C.horse, { m: L.Horse, vk: Var.Coat, uv: 0.8 });
    b.cyl(0.3, 0.3, 1.75, 5, { ...coat, pos: [0, 1.2, -0.02], rot: [Math.PI / 2, 0, 0] });
    b.add(new THREE.CylinderGeometry(0.39, 0.39, 1.5, 5, 1, true, 1.15, Math.PI * 2 - 2.3), o(C.team, { m: L.Cloth, team: 1, uv: 0.5, pos: [0, 1.2, -0.04], rot: [Math.PI / 2, 0, 0] }));
    const nk = { ...coat, limb: Limb.HorseHead, piv: [1.4, 0.6] as [number, number] };
    b.seg([0, 1.35, 0.62], [0, 1.95, 1.0], 0.2, 0.12, 4, nk, true);
    b.seg([0, 1.95, 0.98], [0, 1.6, 1.36], 0.12, 0.07, 4, nk, true);
    for (const [limb, x, z, top] of [[Limb.HorseFL, -0.17, 0.5, 1.12], [Limb.HorseFR, 0.17, 0.5, 1.12], [Limb.HorseHL, -0.17, -0.55, 1.2], [Limb.HorseHR, 0.17, -0.55, 1.2]]) {
      const leg = { ...coat, limb, piv: [top, z] as [number, number] };
      b.seg([x, top, z], [x, 0.56, z], 0.12, 0.07, 3, leg, true);
      b.seg([x, 0.6, z], [x, 0, z], 0.065, 0.06, 3, { ...leg, seg: 1 }, true);
    }
  }
  b.rig = cav ? Rig.DyingRider : Rig.DyingMan;
  const mail = type === UT.Sword || cav;
  b.cyl(0.21, 0.27, 0.95, 5, o(C.team, { m: type === UT.Pike ? L.Quilt : L.Cloth, team: 1, pos: [0, 1.04 + y0, 0], scl: [1, 1, 0.8] }));
  b.cyl(0.11, 0.08, 0.2, 4, o(C.skin, { m: L.Skin, vk: Var.Skin, pos: [0, 1.56 + y0, 0] }), true);
  b.cyl(0.03, 0.14, 0.17, 5, o(type === UT.Archer ? 0x6a6a44 : C.steel, { m: type === UT.Archer ? L.Cloth : L.Steel, pos: [0, 1.71 + y0, 0] }), true);
  for (const [sx, l, a] of [[-1, Limb.LegL, Limb.ArmL], [1, Limb.LegR, Limb.ArmR]] as [number, Limb, Limb][]) {
    const leg = o(C.hose, { m: L.Cloth, vk: Var.Hose, limb: l }), arm = o(mail ? C.mail : type === UT.Pike ? C.gambeson : C.linen, { m: mail ? L.Mail : L.Cloth, team: mail ? 0 : 0.6, limb: a });
    b.seg([sx * 0.1, HIP + y0, 0], [sx * 0.1, 0.46 + y0, 0], 0.09, 0.08, 3, leg, true);
    b.seg([sx * 0.1, 0.5 + y0, 0], [sx * 0.1, y0, 0], 0.08, 0.07, 3, { ...leg, seg: 1 }, true);
    b.seg([sx * 0.26, SHOULDER + y0, 0], [sx * 0.27, 1.12 + y0, 0], 0.07, 0.06, 3, arm, true);
    b.seg([sx * 0.27, 1.15 + y0, 0], [sx * 0.27, 0.88 + y0, 0], 0.06, 0.055, 3, { ...arm, seg: 1 }, true);
  }
  if (type === UT.Pike) b.cyl(0.03, 0.03, 5.2, 3, o(C.wood, { m: L.Wood, limb: Limb.Pole, pos: [0.27, 2.5, 0.2] }), true);
  else if (cav) b.cyl(0.035, 0.035, 3.7, 3, o(C.wood, { m: L.Wood, limb: Limb.Pole, pos: [0.3, 2.7, 0.2] }), true);
  if (mail) b.box(0.52, 0.66, 0.05, o(C.team, { m: L.Wood, team: 1, limb: Limb.Shield, seg: SHIELD_SEG, pos: [-0.3, 1.05 + y0, 0.24], rot: [0, -0.35, 0] }));
  return b.build();
}

/** The dying and the dead: the same men, horses and engines with extra joints, posed by menDying.ts (2: the dead only). */
export function fallGeo(type: number, lod: 0 | 1 | 2) {
  const near = Math.min(lod, 1) as 0 | 1;
  const g = type === UT.Siege ? catapult(near, true) : lod === 2 ? deadFar(type) : type === UT.Cav ? cavalry(near, true) : lod === 0 ? footSoldier(type, true, true) : footSoldierMid(type, true);
  // their pose is costly per vertex: share the vertices
  const shared = mergeVertices(g);
  shared.computeBoundingSphere();
  return shared;
}

// ---------------------------------------------------------------------------------------------
// Buildings: stone masonry, timber framing over lime plaster, shingle and thatch roofs.
// Team colour: painted roof shingles, hanging banners and pennants.
// ---------------------------------------------------------------------------------------------

const ST = Rig.Static;

function roof(b: PartBuilder, w: number, d: number, h: number, rh: number, layer: L, team: number, over = 0.45, rot = 0, at: V3 = [0, 0, 0]) {
  const half = d / 2 + over;
  const ang = Math.atan2(rh, d / 2);
  const len = Math.hypot(half, rh * half / (d / 2));
  const col = layer === L.Thatch ? C.thatch : C.shingle;
  const t = layer === L.Thatch ? 0.4 : 0.6;
  const cs = Math.cos(rot), sn = Math.sin(rot);
  const P = (x: number, y: number, z: number): V3 => [at[0] + x * cs + z * sn, at[1] + y, at[2] - x * sn + z * cs];
  for (const s of [-1, 1]) {
    const cz = s * (d / 4 + over / 2 - 0.02), cy = h + rh / 2 - (over / 2) * Math.tan(ang) + 0.06;
    b.box(w + 2 * over * 0.6, layer === L.Thatch ? 0.32 : 0.12, len, o(col, { m: layer, team, uv: layer === L.Thatch ? 1.6 : 1.4, pos: P(0, cy, cz), rot: [s * ang, rot, 0] }));
  }
  b.box(w + 2 * over * 0.6, 0.14, 0.2, o(layer === L.Thatch ? C.thatch : C.timber, { m: layer === L.Thatch ? L.Thatch : L.Wood, pos: P(0, h + rh + 0.05, 0), rot: [0, rot, 0] }));
  void t;
}

/** Timber-framed hall on a rubble plinth: plaster panels, posts, rails and braces, gable roof. */
function timberHall(b: PartBuilder, w: number, d: number, h: number, roofLayer: L, roofTeam: number, wallLayer = L.Plaster) {
  b.box(w + 0.3, 0.6, d + 0.3, o(C.stoneDark, { m: L.Rubble, uv: 1.6, pos: [0, 0.25, 0] }));
  const wallC = wallLayer === L.Plaster ? C.plaster : wallLayer === L.Planks ? C.wood : C.stone;
  b.box(w, h, d, o(wallC, { m: wallLayer, uv: wallLayer === L.Ashlar ? 2.2 : wallLayer === L.Planks ? 1.6 : 2.5, pos: [0, h / 2 + 0.5, 0] }));
  const rh = d * 0.48;
  b.gable(w, rh, d, o(wallC, { m: wallLayer, uv: 2.5, pos: [0, h + 0.5, 0] }));
  if (wallLayer === L.Plaster) {
    const beam = o(C.timber, { m: L.Wood, uv: 1.0 });
    const t = 0.16, hx = w / 2 + 0.03, hz = d / 2 + 0.03;
    for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as [number, number][]) b.box(t, h, t, { ...beam, pos: [x * hx, h / 2 + 0.5, z * hz] });
    for (const z of [-1, 1]) {
      b.box(w + 0.1, t, t, { ...beam, pos: [0, 0.6, z * hz] });
      b.box(w + 0.1, t, t, { ...beam, pos: [0, h + 0.45, z * hz] });
      b.box(w + 0.1, t * 0.8, t * 0.8, { ...beam, pos: [0, h * 0.55 + 0.5, z * hz] });
      const n = Math.max(2, Math.round(w / 2.2));
      for (let k = 1; k < n; k++) b.box(t, h, t, { ...beam, pos: [-w / 2 + (k * w) / n, h / 2 + 0.5, z * hz] });
      // braces in the end bays
      const bl = Math.hypot(w / n, h * 0.45);
      const ba = Math.atan2(h * 0.45, w / n);
      for (const sx of [-1, 1]) {
        b.box(bl, t * 0.8, t * 0.8, { ...beam, pos: [sx * (w / 2 - w / n / 2), h * 0.775 + 0.5, z * hz], rot: [0, 0, sx * ba] });
      }
    }
    for (const x of [-1, 1]) {
      b.box(t, t, d + 0.1, { ...beam, pos: [x * hx, 0.6, 0] });
      b.box(t, t, d + 0.1, { ...beam, pos: [x * hx, h + 0.45, 0] });
      b.box(t, h, t, { ...beam, pos: [x * hx, h / 2 + 0.5, 0] });
    }
  }
  roof(b, w, d, h + 0.5, rh, roofLayer, roofTeam);
  // door and shuttered windows on the front
  b.box(1.1, 1.9, 0.12, o(C.darkWood, { m: L.Planks, uv: 1.2, pos: [0, 1.45, d / 2 + 0.04] }));
  for (const sx of [-1, 1]) {
    b.box(0.7, 0.6, 0.06, o(0x1c1510, { m: L.Flat, pos: [sx * w * 0.3, h * 0.6 + 0.5, d / 2 + 0.03] }));
    b.box(0.35, 0.62, 0.06, o(C.darkWood, { m: L.Planks, uv: 0.8, pos: [sx * w * 0.3 - 0.55, h * 0.6 + 0.5, d / 2 + 0.06] }));
  }
}

/** Team banner hanging on a wall (front face at z), or a pennant on a pole. */
function wallBanner(b: PartBuilder, x: number, y: number, z: number, w = 0.8, h = 1.6) {
  b.box(w + 0.2, 0.08, 0.08, o(C.darkWood, { m: L.Wood, pos: [x, y + h / 2 + 0.05, z + 0.08] }));
  b.box(w, h, 0.04, o(C.team, { m: L.Cloth, team: 1, uv: 0.6, pos: [x, y, z + 0.1] }));
  b.box(w * 0.18, h * 0.75, 0.045, o(C.gold, { m: L.Cloth, pos: [x, y, z + 0.11] }));
}

function pennant(b: PartBuilder, x: number, z: number, base: number, h: number) {
  b.cyl(0.06, 0.08, h, 5, o(C.darkWood, { m: L.Wood, pos: [x, base + h / 2, z] }));
  b.box(0.05, 0.9, 1.7, o(C.team, { m: L.Cloth, team: 1, uv: 0.6, pos: [x, base + h - 0.55, z + 0.9] }));
}

function merlons(b: PartBuilder, w: number, d: number, y: number, step = 1.1) {
  const stone = o(C.stone, { m: L.Ashlar, uv: 2.2 });
  for (const z of [-d / 2, d / 2]) for (let x = -w / 2 + step / 2; x < w / 2; x += step) b.box(step * 0.55, 0.7, 0.55, { ...stone, pos: [x, y + 0.35, z] });
  for (const x of [-w / 2, w / 2]) for (let z = -d / 2 + step * 1.5; z < d / 2 - step; z += step) b.box(0.55, 0.7, step * 0.55, { ...stone, pos: [x, y + 0.35, z] });
}

function roundTower(b: PartBuilder, x: number, z: number, r: number, h: number, roofH: number) {
  const stone = o(C.stone, { m: L.Ashlar, uv: 2.2 });
  b.cyl(r, r * 1.12, h, 14, { ...stone, pos: [x, h / 2, z] });
  b.cyl(r * 1.15, r * 1.15, 0.5, 14, { ...stone, c: C.stoneDark, pos: [x, h + 0.1, z] });
  b.cone(r * 1.3, roofH, 14, o(C.shingle, { m: L.Shingle, team: 0.8, uv: 1.2, pos: [x, h + 0.35 + roofH / 2, z] }));
  // arrow slits
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + 0.4;
    b.box(0.12, 0.8, 0.1, o(0x15110d, { m: L.Flat, pos: [x + Math.sin(a) * r * 1.03, h * 0.6, z + Math.cos(a) * r * 1.03], rot: [0, a, 0] }));
  }
}

export function buildingGeo(type: number) {
  const b = new PartBuilder(ST);
  switch (type) {
    case BT.Keep: {
      const stone = o(C.stone, { m: L.Ashlar, uv: 2.2 });
      // curtain walls with a wall walk
      b.box(10, 4.5, 10, { ...stone, pos: [0, 2.25, 0] });
      merlons(b, 10, 10, 4.5);
      for (const [x, z] of [[-5, -5], [5, -5], [-5, 5], [5, 5]] as [number, number][]) roundTower(b, x, z, 1.55, 7.5, 3.2);
      // donjon
      b.box(5.5, 9.5, 5.5, { ...stone, c: C.stoneDark, pos: [0, 4.75, 0] });
      merlons(b, 5.5, 5.5, 9.5, 0.95);
      b.cone(3.6, 3.2, 4, o(C.shingle, { m: L.Shingle, team: 0.8, uv: 1.2, pos: [0, 11.3, 0], rot: [0, Math.PI / 4, 0] }));
      b.box(1.0, 1.4, 0.1, o(0x15110d, { m: L.Flat, pos: [0, 7.2, 2.78] }));
      // gatehouse
      b.box(3.2, 5.6, 1.6, { ...stone, pos: [0, 2.8, 5.0] });
      merlons(b, 3.2, 1.6, 5.6, 0.8);
      b.box(1.9, 2.9, 0.2, o(0x15110d, { m: L.Flat, pos: [0, 1.45, 5.75] }));
      b.box(1.7, 2.6, 0.12, o(C.darkWood, { m: L.Planks, uv: 1.2, pos: [0, 1.3, 5.83] }));
      wallBanner(b, -2.6, 2.6, 5.0, 0.9, 2.0);
      wallBanner(b, 2.6, 2.6, 5.0, 0.9, 2.0);
      // great banner over the donjon
      b.cyl(0.07, 0.09, 4, 5, o(C.darkWood, { m: L.Wood, pos: [0, 14.5, 0] }));
      b.box(0.06, 1.3, 2.2, o(C.team, { m: L.Cloth, team: 1, uv: 0.8, pos: [0, 15.8, 1.15] }));
      break;
    }
    case BT.Farm: {
      // ploughed strips with crop, hay ricks and a plank barn under thatch
      b.box(8, 0.12, 7, o(C.field, { m: L.Rubble, uv: 3, pos: [0, 0.06, -0.3] }));
      for (let k = -3.2; k <= 3.2; k += 1.6) b.box(1.2, 0.35, 6.6, o(C.crop, { m: L.Crop, uv: 1.2, pos: [k, 0.25, -0.3] }));
      for (const [x, z] of [[-3, 2.8], [-1.6, 3.1]] as [number, number][]) {
        b.cyl(0.55, 0.7, 1.0, 10, o(C.straw, { m: L.Thatch, uv: 0.8, pos: [x, 0.5, z] }));
        b.cone(0.62, 0.8, 10, o(C.straw, { m: L.Thatch, uv: 0.8, pos: [x, 1.4, z] }));
      }
      const bw = 2.6, bd = 2.4, bh = 1.6;
      b.box(bw, bh, bd, o(C.wood, { m: L.Planks, uv: 1.4, pos: [2.6, bh / 2, 2.6] }));
      b.gable(bw, 1.2, bd, o(C.wood, { m: L.Planks, uv: 1.4, pos: [2.6, bh, 2.6] }));
      roof(b, bw, bd, bh, 1.2, L.Thatch, 0, 0.35, 0, [2.6, 0, 2.6]);
      b.box(0.9, 1.2, 0.08, o(C.darkWood, { m: L.Planks, uv: 1, pos: [2.6, 0.6, 2.6 + bd / 2 + 0.03] }));
      pennant(b, 4.2, 3.9, 0, 4.2);
      break;
    }
    case BT.PikeHall: {
      timberHall(b, 7, 5, 3, L.Shingle, 0.8);
      wallBanner(b, 2.2, 2.3, 2.5);
      // pike rack
      for (let k = -2; k <= 2; k++) b.cyl(0.035, 0.035, 4.4, 4, o(C.wood, { m: L.Wood, pos: [k * 0.5 - 1.2, 2.2, 3.4], rot: [0.12, 0, 0] }));
      b.box(3.0, 0.12, 0.12, o(C.darkWood, { m: L.Wood, pos: [-1.2, 1.4, 3.25] }));
      break;
    }
    case BT.Barracks: {
      timberHall(b, 7.5, 5.5, 3.2, L.Shingle, 0.8, L.Ashlar);
      wallBanner(b, -2.2, 2.3, 2.75);
      wallBanner(b, 2.2, 2.3, 2.75);
      // shields hung along the wall
      for (let k = -1; k <= 1; k++) b.box(0.6, 0.7, 0.06, o(C.team, { m: L.Wood, team: 1, pos: [k * 1.2 + 0.2, 3.1, 2.8] }));
      break;
    }
    case BT.Range: {
      timberHall(b, 6, 4.5, 2.8, L.Thatch, 0);
      wallBanner(b, 1.8, 2.2, 2.25);
      // straw butts with painted targets
      for (const x of [1.6, 3.2]) {
        b.cyl(0.75, 0.75, 0.5, 12, o(C.straw, { m: L.Thatch, uv: 0.6, pos: [x, 1.0, 4.0], rot: [Math.PI / 2, 0, 0] }));
        b.cyl(0.55, 0.55, 0.52, 12, o(C.white, { m: L.Cloth, pos: [x, 1.0, 4.0], rot: [Math.PI / 2, 0, 0] }));
        b.cyl(0.32, 0.32, 0.54, 12, o(C.team, { m: L.Cloth, team: 1, pos: [x, 1.0, 4.0], rot: [Math.PI / 2, 0, 0] }));
        b.box(0.1, 1.2, 0.1, o(C.darkWood, { m: L.Wood, pos: [x, 0.5, 3.7] }));
      }
      break;
    }
    case BT.Stable: {
      timberHall(b, 9, 4.5, 2.4, L.Thatch, 0, L.Planks);
      wallBanner(b, 3.2, 1.9, 2.25, 0.7, 1.3);
      // paddock fence
      for (const y of [0.5, 0.95]) b.box(9, 0.1, 0.1, o(C.wood, { m: L.Wood, pos: [0, y, 3.8] }));
      for (let k = -4.4; k <= 4.4; k += 1.1) b.box(0.14, 1.15, 0.14, o(C.darkWood, { m: L.Wood, pos: [k, 0.57, 3.8] }));
      b.box(1.2, 0.5, 0.6, o(C.straw, { m: L.Thatch, pos: [-2.5, 0.25, 3.1] }));
      break;
    }
    case BT.Workshop: {
      timberHall(b, 7, 6, 3.4, L.Shingle, 0.8, L.Rubble);
      wallBanner(b, -2.2, 2.4, 3.0);
      // treadwheel crane
      b.box(0.3, 6, 0.3, o(C.darkWood, { m: L.Wood, pos: [3.2, 3, 3.2] }));
      b.box(0.25, 0.25, 4, o(C.wood, { m: L.Wood, pos: [3.2, 5.8, 1.6], rot: [-0.3, 0, 0] }));
      b.cyl(1.0, 1.0, 0.4, 14, o(C.wood, { m: L.Planks, pos: [2.2, 1.1, 3.6], rot: [0, 0, Math.PI / 2] }), true);
      b.cyl(0.02, 0.02, 3.2, 3, o(C.rope, { m: L.Cloth, pos: [3.2, 4.2, 0.6] }));
      b.box(0.9, 0.6, 0.9, o(C.stone, { m: L.Ashlar, pos: [3.2, 2.3, 0.6] }));
      break;
    }
    case BT.Tower: {
      roundTower(b, 0, 0, 1.8, 9, 3.4);
      b.box(1.0, 1.8, 0.15, o(C.darkWood, { m: L.Planks, pos: [0, 0.9, 1.95] }));
      pennant(b, 0, 0, 12.4, 2.2);
      break;
    }
  }
  return b.build();
}

/** Village: five cottages (plaster, timber, thatch), a well and a pole for the village flag. */
export function houseGeo() {
  const b = new PartBuilder(ST);
  const spots: [number, number, number][] = [[-5, -3, 0.3], [4, -4, -0.5], [-3, 5, 1.2], [5, 4, 0.2], [0, -7, 0.8]];
  for (const [x, z, r] of spots) {
    const cs = Math.cos(r), sn = Math.sin(r);
    const P = (lx: number, y: number, lz: number): V3 => [x + lx * cs + lz * sn, y, z - lx * sn + lz * cs];
    b.box(3.4, 0.4, 2.8, o(C.stoneDark, { m: L.Rubble, uv: 1.6, pos: P(0, 0.15, 0), rot: [0, r, 0] }));
    b.box(3, 1.9, 2.4, o(C.plaster, { m: L.Plaster, uv: 2.5, pos: P(0, 1.3, 0), rot: [0, r, 0] }));
    b.gable(3, 1.25, 2.4, o(C.plaster, { m: L.Plaster, uv: 2.5, pos: P(0, 2.25, 0), rot: [0, r, 0] }));
    for (const [px, pz] of [[-1.52, -1.22], [1.52, -1.22], [-1.52, 1.22], [1.52, 1.22]]) {
      b.box(0.14, 1.9, 0.14, o(C.timber, { m: L.Wood, pos: P(px, 1.3, pz), rot: [0, r, 0] }));
    }
    b.box(0.8, 1.4, 0.08, o(C.darkWood, { m: L.Planks, uv: 1, pos: P(0.5, 1.05, 1.23), rot: [0, r, 0] }));
    roof(b, 3, 2.4, 2.25, 1.25, L.Thatch, 0, 0.4, r, [x, 0, z]);
  }
  b.box(0.2, 7, 0.2, o(C.darkWood, { m: L.Wood, pos: [0, 3.5, 0] }));
  b.cyl(0.9, 1.0, 0.8, 12, o(C.stoneDark, { m: L.Rubble, uv: 1.2, pos: [-1.8, 0.4, 1.8] }), true);
  b.cyl(0.65, 0.65, 0.82, 12, o(0x101418, { m: L.Flat, pos: [-1.8, 0.4, 1.8] }));
  for (const sx of [-1, 1]) b.box(0.1, 1.5, 0.1, o(C.darkWood, { m: L.Wood, pos: [-1.8 + sx * 0.85, 1.1, 1.8] }));
  b.box(1.9, 0.1, 0.1, o(C.darkWood, { m: L.Wood, pos: [-1.8, 1.85, 1.8] }));
  return b.build();
}
