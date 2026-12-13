import { AvatarParameters } from '../types/avatar';

export interface RigPoint {
  x: number;
  y: number;
}

export interface RigRegion extends RigPoint {
  rx: number;
  ry: number;
}

export interface Live2DRigConfig {
  width: number;
  height: number;
  aspect: number;
  faceScale: number;
  landmarks: {
    crownTop: RigPoint;
    headCenter: RigPoint;
    neckPivot: RigPoint;
    hipPivot: RigPoint;
    bustLeft: RigPoint;
    bustRight: RigPoint;
    leftEye: RigRegion;
    rightEye: RigRegion;
    leftBrow: RigRegion;
    rightBrow: RigRegion;
    blushLeft: RigPoint;
    blushRight: RigPoint;
    mouth: RigRegion;
    earpiece: RigPoint;
  };
}

export type MouthShapeId = 'closed' | 'small' | 'open' | 'round' | 'happy' | 'frown';

export interface ContinuousRigWeights {
  headWeight: number;
  bodyWeight: number;
  hairSwayWeight: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * Converts top-down normalized image Y (0 = top, 1 = bottom) to WebGL bottom-up UV V (0 = bottom, 1 = top).
 */
export function imgYToGlV(yImg: number): number {
  return 1 - yImg;
}

/**
 * Computes continuous smooth weights across the single unified character mesh
 * so the head, neck, shoulders, and hanging hair deform seamlessly with zero cuts.
 */
export function computeContinuousRigWeights(
  u: number,
  v: number,
  neckPivotU: number,
  neckPivotV: number
): ContinuousRigWeights {
  const headWeight = smoothstep(neckPivotV - 0.09, neckPivotV + 0.04, v);
  const bodyWeight = 1 - headWeight;

  const sideDist = Math.abs(u - neckPivotU);
  const hairSwayWeight =
    smoothstep(0.14, 0.28, sideDist) *
    smoothstep(0.18, 0.40, v) *
    (1 - smoothstep(0.66, 0.84, v));

  return { headWeight, bodyWeight, hairSwayWeight };
}

/**
 * Computes the pseudo-3D Live2D head-turn displacement (in normalized UV units) for any point (u, v).
 */
export function computeHead25DOffset(
  u: number,
  v: number,
  centerU: number,
  centerV: number,
  yaw: number,
  pitch: number,
  parallaxDepth: number
): { du: number; dv: number } {
  const dx = u - centerU;
  const dy = v - centerV;
  const r2 = (dx / 0.20) * (dx / 0.20) + (dy / 0.22) * (dy / 0.22);
  const bell = Math.exp(-r2 * 1.15);

  const foreshortenX = -yaw * dx * 0.14 * bell;
  const foreshortenY = -pitch * dy * 0.10 * bell;

  const du = (yaw * (0.044 * bell + 0.010) + foreshortenX) * parallaxDepth;
  const dv = (pitch * (0.036 * bell + 0.008) + foreshortenY) * parallaxDepth;

  return { du, dv };
}

/**
 * Selects a single crisp Nano Banana painted mouth viseme/expression with zero blurry alpha crossfade.
 */
export function selectCrispMouthViseme(params: AvatarParameters): MouthShapeId {
  const maxViseme = Math.max(
    params.visemeA,
    params.visemeI,
    params.visemeU,
    params.visemeE,
    params.visemeO
  );
  const openLevel = Math.max(params.mouthOpen, maxViseme);

  if (params.eyeHappy > 0.45 && openLevel < 0.45) {
    return 'happy';
  }

  if (openLevel > 0.14) {
    const roundScore = params.visemeO + params.visemeU;
    const flatScore = params.visemeA + params.visemeE + params.visemeI;
    if ((params.visemeO > 0.38 || params.visemeU > 0.38) && roundScore >= flatScore * 0.85) {
      return 'round';
    }
    if (openLevel < 0.44 || (params.visemeI > 0.45 && params.visemeA < 0.45)) {
      return 'small';
    }
    return 'open';
  }

  if (params.mouthFrown > 0.42) {
    return 'frown';
  }

  return 'closed';
}

export interface DeformPointParams {
  planeW: number;
  planeH: number;
  faceScale: number;
  headCenterU: number;
  headCenterV: number;
  neckU: number;
  neckV: number;
  hipU: number;
  hipV: number;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  bodyYaw: number;
  bodyRoll: number;
  parallax: number;
  poseSwayX: number;
  poseDipY: number;
  torsoBounce: number;
  jumpKneeBend?: number;
}

/**
 * Inverse-perspective proportion remap so SERA reads at eye-level (~7.2 heads tall) rather than
 * high-angle foreshortened: strict 1:1 isotropic scaling across the head (<= 0.24), sleek leg
 * elongation across thighs/shins (0.55..0.85), and anti-keystone lower-leg/boot expansion.
 */
const PROPORTION_STEPS = 256;

function proportionDyDv(vImg: number): number {
  const upper = 0.9 + 0.14 * smoothstep(0.24, 0.52, vImg);
  const legBoost = 0.24 * smoothstep(0.55, 0.66, vImg) * (1 - 0.52 * smoothstep(0.83, 0.91, vImg));
  return upper + legBoost;
}

function proportionScaleX(vImg: number): number {
  return 0.9 + 0.12 * smoothstep(0.24, 0.5, vImg) + 0.16 * smoothstep(0.5, 0.9, vImg);
}

const PROPORTION_Y_TABLE: Float64Array = (() => {
  const table = new Float64Array(PROPORTION_STEPS + 1);
  for (let i = 0; i < PROPORTION_STEPS; i++) {
    const vMid = (i + 0.5) / PROPORTION_STEPS;
    table[i + 1] = table[i] + proportionDyDv(vMid) / PROPORTION_STEPS;
  }
  return table;
})();

function sampleProportionY(vImg: number): number {
  const scaled = clamp01(vImg) * PROPORTION_STEPS;
  const idx = Math.min(PROPORTION_STEPS - 1, Math.floor(scaled));
  const frac = scaled - idx;
  return PROPORTION_Y_TABLE[idx] * (1 - frac) + PROPORTION_Y_TABLE[idx + 1] * frac;
}

const PROPORTION_Y_REF = sampleProportionY(0.533);

/**
 * Maps normalized UV (u, glV) into reshaped full-body world coordinates preserving 1:1 head aspect
 * while compensating for top-down perspective compression of legs and boots.
 */
export function evalFullBodyProportionPosition(
  u: number,
  glV: number,
  planeW: number,
  planeH: number
): { x: number; y: number } {
  const vImg = clamp01(1 - glV);
  return {
    x: (u - 0.5) * planeW * proportionScaleX(vImg),
    y: (PROPORTION_Y_REF - sampleProportionY(vImg)) * planeH,
  };
}

/**
 * Exact CPU mirror of `deformContinuous25D` in Live2DAvatarRig.ts for landmarks above the bust,
 * keeping head-attached overlays (earpiece EQ, cat-ears, FX) locked to the deformed shader mesh.
 */
export function evaluateDeformedWorldPoint(
  u: number,
  glV: number,
  p: DeformPointParams
): { x: number; y: number } {
  const fsX = p.faceScale;
  const fsY = p.faceScale * 0.72;

  const headW = smoothstep(p.neckV - 0.045, p.neckV + 0.025, glV);
  const footAnchor = smoothstep(0.06, 0.22, glV);
  const torsoW = smoothstep(p.hipV - 0.08, p.hipV + 0.12, glV) * (1 - headW);

  const neckPt = evalFullBodyProportionPosition(p.neckU, p.neckV, p.planeW, p.planeH);
  const basePt = evalFullBodyProportionPosition(u, glV, p.planeW, p.planeH);
  const neckWorldX = neckPt.x;
  const neckWorldY = neckPt.y;
  const baseX = basePt.x;
  const baseY = basePt.y;

  const rollAngle = p.headRoll * 0.65 * headW + p.bodyRoll * 0.35 * torsoW;
  const relX = baseX - neckWorldX;
  const relY = baseY - neckWorldY;
  const c = Math.cos(rollAngle);
  const s = Math.sin(rollAngle);

  const rotX = neckWorldX + relX * c - relY * s;
  const rotY = neckWorldY + relX * s + relY * c;

  const dx = (u - p.headCenterU) / fsX;
  const dy = (glV - p.headCenterV) / fsY;
  const r2 = (dx / 0.2) * (dx / 0.2) + (dy / 0.22) * (dy / 0.22);
  const bell = Math.exp(-r2 * 1.15);

  const foreshortenX = -p.headYaw * (u - p.headCenterU) * 0.14 * bell;
  const foreshortenY = -p.headPitch * (glV - p.headCenterV) * 0.1 * bell;

  let du = (p.headYaw * (0.044 * bell + 0.01) * fsX + foreshortenX) * p.parallax * headW;
  let dv = (p.headPitch * (0.036 * bell + 0.008) * fsY + foreshortenY) * p.parallax * headW;

  du +=
    (p.bodyYaw * 0.018 + p.poseSwayX * 0.008) *
    smoothstep(p.hipV - 0.16, p.neckV, glV) *
    footAnchor;
  dv += p.poseDipY * footAnchor;
  dv += p.torsoBounce * 0.0085 * footAnchor * smoothstep(p.hipV - 0.14, p.neckV, glV);
  dv -= (p.jumpKneeBend ?? 0) * 0.042 * smoothstep(0.24, p.hipV + 0.04, glV);

  return {
    x: rotX + du * p.planeW,
    y: rotY + dv * p.planeH,
  };
}
