import * as THREE from 'three';
import {
  AccessoryConfig,
  AvatarParameters,
  DEFAULT_ACCESSORIES,
  PoseHandSide,
  PoseId,
  PoseTextureKey,
  ThemeConfig,
} from '../types/avatar';
import { SpringPhysicsSystem } from '../engine/springPhysics';
import { JigglePhysicsSystem } from '../engine/jigglePhysics';
import { PoseController, resolvePoseTextureKey } from '../engine/poseController';
import { BodyMotionController, MotionStateLabel } from '../engine/bodyMotionController';
import { damp } from '../engine/filters';
import { resolveAppAssetUrl } from '../utils/assetUrl';
import {
  Live2DRigConfig,
  MouthShapeId,
  evalFullBodyProportionPosition,
  evaluateDeformedWorldPoint,
  imgYToGlV,
  selectCrispMouthViseme,
} from './live2dMath';

const CORE_POSE_KEYS: PoseTextureKey[] = ['idle', 'jump'];

const ALL_POSE_KEYS: PoseTextureKey[] = [
  'idle',
  'jump',
  'wave',
  'wave_left',
  'wave_both',
  'peace',
  'peace_left',
  'peace_both',
  'thumbsup',
  'thumbsup_left',
  'thumbsup_both',
  'thinking',
  'thinking_left',
  'thinking_both',
  'flirty',
  'flirty_left',
  'flirty_both',
  'fierce',
  'fierce_left',
  'fierce_both',
  'shy',
  'shy_left',
  'shy_both',
];

const CONTINUOUS_DEFORM_GLSL = /* glsl */ `
  uniform vec2 uHeadCenter;
  uniform vec2 uNeckPivot;
  uniform vec2 uHipPivot;
  uniform vec2 uNeckWorld;
  uniform float uFaceScale;
  uniform float uYaw;
  uniform float uPitch;
  uniform float uHeadRoll;
  uniform float uBodyYaw;
  uniform float uBodyRoll;
  uniform float uBreath;
  uniform float uParallax;
  uniform vec2 uPlaneSize;

  uniform vec2 uLeftBrow;
  uniform vec2 uRightBrow;
  uniform float uBrowLeftY;
  uniform float uBrowRightY;
  uniform float uBrowFurrow;
  uniform float uBrowInnerUp;

  uniform vec2 uMouthCenter;
  uniform float uSmile;
  uniform float uSmirk;
  uniform float uFrown;
  uniform float uMouthClosed;

  uniform float uHairSpringX;
  uniform float uHairSpringY;

  uniform vec2 uBustLeft;
  uniform vec2 uBustRight;
  uniform vec2 uBustJiggleL;
  uniform vec2 uBustJiggleR;
  uniform float uTorsoBounce;
  uniform float uBustMobility;
  uniform float uPoseSwayX;
  uniform float uPoseDipY;
  uniform float uUseChestMap;
  uniform sampler2D uChestMapA;
  uniform sampler2D uChestMapB;
  uniform float uPoseMix;
  uniform float uPelvisDropY;
  uniform vec3 uLegAnglesL;
  uniform vec3 uLegAnglesR;
  uniform vec2 uHipLWorld;
  uniform vec2 uHipRWorld;
  uniform vec2 uKneeLWorld;
  uniform vec2 uKneeRWorld;
  uniform vec2 uAnkleLWorld;
  uniform vec2 uAnkleRWorld;
  uniform float uJumpHairFloat;
  uniform float uWaveActiveL;
  uniform float uWaveActiveR;
  uniform vec2 uWaveLeft;
  uniform vec2 uWaveRight;

  vec2 rot2(vec2 p, float a) {
    float c = cos(a);
    float s = sin(a);
    return vec2(p.x * c - p.y * s, p.x * s + p.y * c);
  }

  vec3 deformContinuous25D(vec3 pos, vec2 uv, float legSide) {
    vec2 fs = vec2(uFaceScale, uFaceScale * 0.72);

    // 1. Continuous smooth weights across full-body legs/hips, torso, and neck
    float headW = smoothstep(uNeckPivot.y - 0.045, uNeckPivot.y + 0.025, uv.y);
    float footAnchor = smoothstep(0.06, 0.22, uv.y);
    float torsoW = smoothstep(uHipPivot.y - 0.08, uHipPivot.y + 0.12, uv.y) * (1.0 - headW);

    // 2. Rotate upper head smoothly around neckPivot, subtle hip sway above anchored boots
    float rollAngle = uHeadRoll * 0.65 * headW + uBodyRoll * 0.35 * torsoW;
    vec2 rel = pos.xy - uNeckWorld;
    float c = cos(rollAngle);
    float s = sin(rollAngle);
    pos.x = uNeckWorld.x + rel.x * c - rel.y * s;
    pos.y = uNeckWorld.y + rel.x * s + rel.y * c;

    // 3. Radial bell-curve 2.5D head-turn parallax + turning-cheek foreshortening (face-scale proportional)
    vec2 d = (uv - uHeadCenter) / fs;
    float r2 = pow(d.x / 0.20, 2.0) + pow(d.y / 0.22, 2.0);
    float bell = exp(-r2 * 1.15);

    float foreshortenX = -uYaw * (uv.x - uHeadCenter.x) * 0.14 * bell;
    float foreshortenY = -uPitch * (uv.y - uHeadCenter.y) * 0.10 * bell;

    float du = (uYaw * (0.044 * bell + 0.010) * fs.x + foreshortenX) * uParallax * headW;
    float dv = (uPitch * (0.036 * bell + 0.008) * fs.y + foreshortenY) * uParallax * headW;

    // 4. Full-body torso breathing & hip/waist sway (boots remain grounded via footAnchor)
    float chestMask = smoothstep(uHipPivot.y - 0.02, uNeckPivot.y - 0.06, uv.y) *
      (1.0 - smoothstep(uNeckPivot.y - 0.03, uNeckPivot.y + 0.03, uv.y));
    dv += uBreath * 0.009 * chestMask;
    du += (uv.x - uHipPivot.x) * uBreath * 0.005 * chestMask;
    du += (uBodyYaw * 0.018 + uPoseSwayX * 0.008) * smoothstep(uHipPivot.y - 0.16, uNeckPivot.y, uv.y) * footAnchor;
    dv += uPoseDipY * footAnchor;

    // 5. Brow vertex warp
    vec2 lb = (uv - uLeftBrow) / (vec2(0.055, 0.025) * fs);
    float lbW = exp(-dot(lb, lb) * 1.4);
    dv += lbW * (uBrowLeftY * 0.009 + uBrowInnerUp * 0.007 * clamp(lb.x + 0.4, 0.0, 1.0)) * fs.y;

    vec2 rb = (uv - uRightBrow) / (vec2(0.062, 0.026) * fs);
    float rbW = exp(-dot(rb, rb) * 1.4);
    dv += rbW * (uBrowRightY * 0.009 + uBrowInnerUp * 0.007 * clamp(-rb.x + 0.4, 0.0, 1.0)) * fs.y;

    // 6. Subtle closed-lip corner lift when resting mouth is visible
    if (uMouthClosed > 0.5) {
      vec2 md = (uv - uMouthCenter) / (vec2(0.052, 0.024) * fs);
      float mW = exp(-dot(md, md) * 1.6);
      float cornerMask = clamp(abs(md.x) - 0.15, 0.0, 1.0);
      float rightCornerMask = clamp(md.x - 0.1, 0.0, 1.0);
      dv += mW * (cornerMask * (uSmile * 0.005 - uFrown * 0.006) + rightCornerMask * uSmirk * 0.004) * fs.y;
    }

    // 7. Continuous elastic hair sway along outer side locks & lower strands
    float sideDist = abs(uv.x - uNeckPivot.x) / fs.x;
    float hairZone = smoothstep(0.14, 0.28, sideDist) *
      smoothstep(uHipPivot.y + 0.04, uHeadCenter.y - 0.04, uv.y) *
      (1.0 - smoothstep(uHeadCenter.y + 0.06, uHeadCenter.y + 0.14, uv.y));
    du += hairZone * uHairSpringX * 0.014 * fs.x;
    dv += hairZone * uHairSpringY * 0.009 * fs.y;

    // 8. Coherent torso bounce + chest weight + inner hair lock float (zero shoulder/arm squishing)
    dv += uTorsoBounce * 0.0085 * footAnchor * smoothstep(uHipPivot.y - 0.14, uNeckPivot.y, uv.y);

    if (abs(uJumpHairFloat) > 0.001) {
      float hairLockMask = hairZone * (1.0 - smoothstep(0.18, 0.23, abs(uv.x - 0.5)));
      du += sign(uv.x - uNeckPivot.x) * hairLockMask * max(0.0, uJumpHairFloat) * 0.015 * fs.x;
      dv += hairLockMask * uJumpHairFloat * 0.020 * fs.y;
    }

    // 8c. Live dual-hand forearm/palm wave following around wrist cuffs (aspect-correct rigid pendulum)
    if (uWaveActiveR > 0.005) {
      float maskR = smoothstep(0.68, 0.76, uv.x) *
        smoothstep(0.54, 0.63, uv.y) *
        (1.0 - smoothstep(0.76, 0.84, uv.y)) *
        uWaveActiveR;
      if (maskR > 0.002) {
        vec2 pivotR = vec2(0.79, 0.64);
        vec2 dWorld = (uv - pivotR) * uPlaneSize;
        float angR = -uWaveRight.x * 0.28 * maskR;
        float cr = cos(angR);
        float sr = sin(angR);
        vec2 dRot = vec2(dWorld.x * cr - dWorld.y * sr, dWorld.x * sr + dWorld.y * cr);
        vec2 offR = (dRot - dWorld) / uPlaneSize;
        du += offR.x + uWaveRight.x * 0.012 * maskR;
        dv += offR.y + uWaveRight.y * 0.022 * maskR;
      }
    }

    if (uWaveActiveL > 0.005) {
      float maskL = (1.0 - smoothstep(0.24, 0.32, uv.x)) *
        smoothstep(0.54, 0.63, uv.y) *
        (1.0 - smoothstep(0.76, 0.84, uv.y)) *
        uWaveActiveL;
      if (maskL > 0.002) {
        vec2 pivotL = vec2(0.21, 0.64);
        vec2 dWorld = (uv - pivotL) * uPlaneSize;
        float angL = -uWaveLeft.x * 0.28 * maskL;
        float cl = cos(angL);
        float sl = sin(angL);
        vec2 dRot = vec2(dWorld.x * cl - dWorld.y * sl, dWorld.x * sl + dWorld.y * cl);
        vec2 offL = (dRot - dWorld) / uPlaneSize;
        du += offL.x + uWaveLeft.x * 0.012 * maskL;
        dv += offL.y + uWaveLeft.y * 0.022 * maskL;
      }
    }

    if (uUseChestMap > 0.5) {
      vec3 cw = mix(texture2D(uChestMapA, uv).rgb, texture2D(uChestMapB, uv).rgb, uPoseMix);
      float chestW = cw.r;
      if (chestW > 0.002) {
        float wL = cw.g;
        float wR = 1.0 - wL;
        vec2 cupShift = wL * uBustJiggleL + wR * uBustJiggleR;
        float hangFactor = mix(0.68, 1.24, cw.b);
        float duBust = cupShift.x * 0.0155 * fs.x * hangFactor * chestW * uBustMobility;
        float dvBust = cupShift.y * 0.0225 * fs.y * hangFactor * chestW * uBustMobility;
        float cupLocalX = wR - wL;
        duBust += cupLocalX * (-cupShift.y) * 0.0065 * fs.x * chestW * uBustMobility;
        du += duBust;
        dv += dvBust;
      }
    }

    pos.xy += vec2(du, dv) * uPlaneSize;

    // 9. True 3-bone hierarchical Left/Right leg articulation (Hip -> Knee -> Ankle) on split-leg mesh
    float handGuard = 1.0 - smoothstep(0.21, 0.25, abs(uv.x - 0.5)) * smoothstep(0.30, 0.36, uv.y);
    float wLeg = (1.0 - smoothstep(0.325, 0.368, uv.y)) * handGuard;
    if (wLeg <= 0.0001) {
      pos.y += uPelvisDropY;
    } else {
      float wShin = (1.0 - smoothstep(0.215, 0.275, uv.y)) * handGuard;
      float wFoot = (1.0 - smoothstep(0.095, 0.145, uv.y)) * handGuard;
      bool isRight = legSide > 0.0;
      vec2 H = isRight ? uHipRWorld : uHipLWorld;
      vec2 K = isRight ? uKneeRWorld : uKneeLWorld;
      vec2 A = isRight ? uAnkleRWorld : uAnkleLWorld;
      vec3 ang = isRight ? uLegAnglesR : uLegAnglesL;

      vec2 H_p = H + vec2(0.0, uPelvisDropY);
      vec2 p1 = H_p + rot2(pos.xy - H, ang.x * wLeg);
      vec2 K_p = H_p + rot2(K - H, ang.x);
      vec2 p2 = K_p + rot2(p1 - K_p, ang.y * wShin);
      vec2 A_p = K_p + rot2(A - K, ang.x + ang.y);
      pos.xy = A_p + rot2(p2 - A_p, ang.z * wFoot);
    }

    return pos;
  }
`;

const RECOLOR_CORE_GLSL = /* glsl */ `
  uniform vec3 uTargetAccent;
  uniform float uThemeMix;
  uniform sampler2D uAccentMask;
  uniform float uUseAccentMask;

  vec3 recolorWithMask(vec3 col, float maskVal) {
    if (uThemeMix <= 0.001 || maskVal <= 0.005) return col;
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    vec3 shifted = mix(uTargetAccent * (lum * 2.25 + 0.16), uTargetAccent * 1.15, smoothstep(0.42, 0.82, lum));
    return mix(col, clamp(shifted, 0.0, 1.0), maskVal * uThemeMix);
  }

  vec3 applyThemeAccent(vec3 col, vec2 uv) {
    if (uThemeMix <= 0.001) return col;
    float maskVal = 1.0;
    if (uUseAccentMask > 1.5) {
      float maxGB = max(col.g, col.b);
      float redness = col.r - maxGB;
      float notSkin = 1.0 - smoothstep(0.30, 0.45, min(col.g, col.b));
      maskVal = smoothstep(0.24, 0.38, redness) * notSkin;
    } else if (uUseAccentMask > 0.5) {
      maskVal = texture2D(uAccentMask, uv).r;
    } else {
      float maxGB = max(col.g, col.b);
      float redness = col.r - maxGB;
      maskVal = smoothstep(0.08, 0.22, redness);
    }
    return recolorWithMask(col, maskVal);
  }
`;

const CONTINUOUS_VERTEX = /* glsl */ `
  attribute float aLegSide;
  varying vec2 vUv;
  ${CONTINUOUS_DEFORM_GLSL}

  void main() {
    vUv = uv;
    vec3 pos = deformContinuous25D(position, uv, aLegSide);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const POSE_MORPH_FRAGMENT = /* glsl */ `
  uniform sampler2D uPoseA;
  uniform sampler2D uPoseB;
  uniform sampler2D uAccentMaskA;
  uniform sampler2D uAccentMaskB;
  uniform float uPoseMix;
  uniform float uPoseShift;
  uniform float uTransitionGlow;
  uniform vec2 uHeadCenter;
  uniform float uFaceScale;
  varying vec2 vUv;
  ${RECOLOR_CORE_GLSL}

  void main() {
    vec2 fs = vec2(uFaceScale, uFaceScale * 0.72);
    float faceDist = length((vUv - uHeadCenter) / fs);
    float notFaceCore = smoothstep(0.11, 0.22, faceDist);

    vec2 uvA = vUv - vec2(uPoseShift * (1.0 - uPoseMix) * notFaceCore, 0.0);
    vec2 uvB = vUv + vec2(uPoseShift * uPoseMix * notFaceCore, 0.0);

    vec4 texA = texture2D(uPoseA, uvA);
    vec4 texB = texture2D(uPoseB, uvB);

    vec3 colA = recolorWithMask(texA.rgb, texture2D(uAccentMaskA, uvA).r);
    vec3 colB = recolorWithMask(texB.rgb, texture2D(uAccentMaskB, uvB).r);

    // Premultiplied alpha blend between pose A & pose B avoids dark fringes along moving limbs
    vec4 preA = vec4(colA * texA.a, texA.a);
    vec4 preB = vec4(colB * texB.a, texB.a);
    vec4 blended = mix(preA, preB, uPoseMix);

    if (blended.a < 0.01) discard;
    vec3 finalRgb = blended.rgb / max(0.001, blended.a);

    // Subtle kinetic neon shimmer along edge during pose transitions
    float edgeBand = smoothstep(0.15, 0.55, blended.a) * (1.0 - smoothstep(0.65, 0.96, blended.a));
    finalRgb += uTargetAccent * edgeBand * uTransitionGlow * 0.55;

    gl_FragColor = vec4(clamp(finalRgb, 0.0, 1.0), blended.a);
  }
`;

const GLOW_MORPH_FRAGMENT = /* glsl */ `
  uniform sampler2D uGlowA;
  uniform sampler2D uGlowB;
  uniform float uPoseMix;
  uniform float uOpacity;
  varying vec2 vUv;
  ${RECOLOR_CORE_GLSL}

  void main() {
    if (uOpacity <= 0.01) discard;
    vec4 texA = texture2D(uGlowA, vUv);
    vec4 texB = texture2D(uGlowB, vUv);
    vec4 blended = mix(texA, texB, uPoseMix);
    float alpha = blended.a * uOpacity;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(applyThemeAccent(blended.rgb, vUv), alpha);
  }
`;

const STANDARD_FRAGMENT = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uOpacity;
  varying vec2 vUv;
  ${RECOLOR_CORE_GLSL}

  void main() {
    if (uOpacity <= 0.01) discard;
    vec4 tex = texture2D(uMap, vUv);
    float alpha = tex.a * uOpacity;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(applyThemeAccent(tex.rgb, vUv), alpha);
  }
`;

const IRIS_FRAGMENT = /* glsl */ `
  uniform sampler2D uIrisLeft;
  uniform sampler2D uIrisRight;
  uniform sampler2D uEyeMask;
  uniform vec2 uLeftCenter;
  uniform vec2 uRightCenter;
  uniform vec2 uGazeOffset;
  uniform float uFaceScale;
  uniform float uEyeScale;
  uniform float uShowLeft;
  uniform float uShowRight;
  uniform float uStarEyes;
  uniform float uHeartEyes;
  uniform float uTime;
  varying vec2 vUv;
  ${RECOLOR_CORE_GLSL}

  float starShape(vec2 d, vec2 radius) {
    vec2 p = abs(d) / max(vec2(0.0005), radius);
    float crossSpark = exp(-p.x * 5.2) * exp(-p.y * 1.4) + exp(-p.y * 5.2) * exp(-p.x * 1.4);
    float core = exp(-dot(p, p) * 3.8);
    return clamp(crossSpark * 0.85 + core * 0.65, 0.0, 1.0);
  }

  float heartShape(vec2 d, vec2 radius) {
    vec2 p = d / max(vec2(0.0005), radius);
    p.y += 0.20;
    float qx = abs(p.x);
    float a = qx * qx + pow(p.y - sqrt(max(0.0, qx)) * 0.72, 2.0);
    return 1.0 - smoothstep(0.45, 0.82, a);
  }

  void main() {
    float mask = texture2D(uEyeMask, vUv).r;
    if (mask < 0.02) discard;

    bool isLeftSide = vUv.x < 0.5;
    if (isLeftSide && uShowLeft < 0.5) discard;
    if (!isLeftSide && uShowRight < 0.5) discard;

    vec2 uvL = (vUv - uLeftCenter - uGazeOffset) / uEyeScale + uLeftCenter;
    vec2 uvR = (vUv - uRightCenter - uGazeOffset) / uEyeScale + uRightCenter;

    vec4 iris = isLeftSide ? texture2D(uIrisLeft, uvL) : texture2D(uIrisRight, uvR);
    float alpha = iris.a * mask;
    if (alpha < 0.01) discard;

    vec3 rgb = applyThemeAccent(iris.rgb, vUv);
    vec2 fxRadius = vec2(uFaceScale, uFaceScale * 0.72);
    vec2 center = isLeftSide ? uLeftCenter : uRightCenter;

    if (uStarEyes > 0.02) {
      float pulse = 1.0 + sin(uTime * 8.0) * 0.12;
      float star = starShape(vUv - center - uGazeOffset, fxRadius * 0.0175 * pulse) * uStarEyes;
      rgb = mix(rgb, vec3(1.0, 0.99, 0.94), clamp(star * 1.15, 0.0, 0.98));
    }

    if (uHeartEyes > 0.02) {
      float pulse = 1.0 + sin(uTime * 6.5) * 0.10;
      float heart = heartShape(vUv - center - uGazeOffset, fxRadius * 0.0145 * pulse) * uHeartEyes;
      rgb = mix(rgb, vec3(1.0, 0.36, 0.64), clamp(heart * 0.95, 0.0, 0.95));
      float inner = heartShape(vUv - center - uGazeOffset, fxRadius * 0.0085 * pulse) * uHeartEyes;
      rgb = mix(rgb, vec3(1.0, 0.92, 0.97), clamp(inner * 0.9, 0.0, 0.95));
    }

    gl_FragColor = vec4(rgb, alpha);
  }
`;

const BLUSH_FRAGMENT = /* glsl */ `
  uniform vec2 uLeftBlush;
  uniform vec2 uRightBlush;
  uniform float uFaceScale;
  uniform float uBlush;
  varying vec2 vUv;

  float evalBlush(vec2 p, vec2 center) {
    vec2 scale = vec2(0.044 * uFaceScale, 0.022 * uFaceScale * 0.72);
    vec2 d = (p - center) / scale;
    float radial = exp(-dot(d, d) * 1.8);
    float rot = ((p.x - center.x) / uFaceScale) * 140.0 + ((p.y - center.y) / (uFaceScale * 0.72)) * 90.0;
    float hatch = smoothstep(0.45, 0.95, abs(sin(rot * 3.14159))) * exp(-dot(d, d) * 3.2);
    return clamp(radial * 0.48 + hatch * 0.25, 0.0, 0.78);
  }

  void main() {
    if (uBlush <= 0.01) discard;
    float b = max(evalBlush(vUv, uLeftBlush), evalBlush(vUv, uRightBlush)) * uBlush;
    if (b < 0.01) discard;
    gl_FragColor = vec4(1.0, 0.40, 0.48, b);
  }
`;

type EyeState = 'open' | 'wide' | 'smug' | 'blink' | 'happy';
export type AvatarTouchZone = 'head' | 'chest' | 'lower';

export interface AvatarTouchHit {
  zone: AvatarTouchZone;
  u: number;
  v: number;
}

/**
 * Builds a single split-leg ArtMesh divided cleanly at `splitU` (`0.496`) with zero triangles
 * bridging across the inner leg gap, allowing independent 3-bone Left/Right leg articulation
 * while remaining seamless across the upper body and skirt.
 */
function buildSplitLegPlaneGeometry(
  planeW: number,
  planeH: number,
  colsPerSide = 48,
  rows = 192,
  splitU = 0.496
): THREE.BufferGeometry {
  const colsHalf = colsPerSide + 1;
  const rowsCount = rows + 1;
  const vertsPerHalf = colsHalf * rowsCount;
  const totalVerts = vertsPerHalf * 2;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const legSides = new Float32Array(totalVerts);
  const indices: number[] = [];

  const halves: Array<{ uStart: number; uEnd: number; side: number; baseVertex: number }> = [
    { uStart: 0, uEnd: splitU, side: -1, baseVertex: 0 },
    { uStart: splitU, uEnd: 1, side: 1, baseVertex: vertsPerHalf },
  ];

  for (const half of halves) {
    for (let r = 0; r <= rows; r++) {
      const v = r / rows;
      for (let c = 0; c <= colsPerSide; c++) {
        const u = half.uStart + ((half.uEnd - half.uStart) * c) / colsPerSide;
        const idx = half.baseVertex + r * colsHalf + c;
        const pt = evalFullBodyProportionPosition(u, v, planeW, planeH);

        positions[idx * 3] = pt.x;
        positions[idx * 3 + 1] = pt.y;
        positions[idx * 3 + 2] = 0;

        normals[idx * 3] = 0;
        normals[idx * 3 + 1] = 0;
        normals[idx * 3 + 2] = 1;

        uvs[idx * 2] = u;
        uvs[idx * 2 + 1] = v;
        legSides[idx] = half.side;
      }
    }

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < colsPerSide; c++) {
        const a = half.baseVertex + r * colsHalf + c;
        const b = a + 1;
        const d = a + colsHalf;
        const e = d + 1;
        indices.push(a, b, d, b, e, d);
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setAttribute('aLegSide', new THREE.BufferAttribute(legSides, 1));
  geom.setIndex(indices);
  geom.computeBoundingSphere();
  return geom;
}

export class Live2DAvatarRig {
  public readonly root = new THREE.Group();
  private readonly floorGroup = new THREE.Group();
  private readonly avatarPivot = new THREE.Group();
  private readonly avatarContent = new THREE.Group();
  private readonly fxGroup = new THREE.Group();
  private readonly catEarsGroup = new THREE.Group();
  private readonly eqGroup = new THREE.Group();

  private readonly textures: THREE.Texture[] = [];
  private readonly materials: THREE.ShaderMaterial[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly layerShaders: THREE.ShaderMaterial[] = [];

  private poseTextures: Partial<Record<PoseTextureKey, THREE.Texture>> = {};
  private accentTextures: Partial<Record<PoseTextureKey, THREE.Texture>> = {};
  private glowTextures: Partial<Record<PoseTextureKey, THREE.Texture>> = {};
  private readonly chestMapTextures: Partial<Record<PoseTextureKey, THREE.Texture>> = {};
  private readonly poseLoadPromises = new Map<PoseTextureKey, Promise<void>>();
  private loadTexFn: ((url: string, linear?: boolean) => Promise<THREE.Texture>) | null = null;

  private baseMat: THREE.ShaderMaterial | null = null;
  private irisMat: THREE.ShaderMaterial | null = null;
  private eyeMats: Record<'left' | 'right', Record<Exclude<EyeState, 'open'>, THREE.ShaderMaterial>> | null = null;
  private browsFierceMat: THREE.ShaderMaterial | null = null;
  private mouthMats: Record<Exclude<MouthShapeId, 'closed'>, THREE.ShaderMaterial> | null = null;
  private blushMat: THREE.ShaderMaterial | null = null;
  private neonMat: THREE.ShaderMaterial | null = null;
  private baseMesh: THREE.Mesh | null = null;
  private floorMat: THREE.ShaderMaterial | null = null;
  private catEarMat: THREE.ShaderMaterial | null = null;
  private eqBars: Array<{ mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }> = [];

  private sparklesGroup = new THREE.Group();
  private sparkleMeshes: Array<{ mesh: THREE.Mesh; angle: number; y: number; r: number }> = [];
  private sweatMesh: THREE.Mesh | null = null;

  private config: Live2DRigConfig | null = null;
  private planeW = 2.8;
  private planeH = 5.2;
  private neckWorldX = 0;
  private neckWorldY = 0;
  private footWorldY = -2.6;
  private legTotalWorldLen = 1.6;
  private lastDepthZoom = 0;
  private lastMotionLabel: MotionStateLabel = 'Grounded';
  private lastLandedIntensity = 0;
  private waveActiveL = 0;
  private waveActiveR = 0;
  private waveLX = 0;
  private waveLY = 0;
  private waveRX = 0;
  private waveRY = 0;

  private readonly springPhysics = new SpringPhysicsSystem();
  private readonly jigglePhysics = new JigglePhysicsSystem();
  private readonly poseController = new PoseController();
  private readonly bodyMotion = new BodyMotionController();
  private readonly springProxy = new THREE.Group();
  private accessories: AccessoryConfig = { ...DEFAULT_ACCESSORIES };
  private theme: ThemeConfig;
  private ready = false;
  private disposed = false;
  private elapsed = 0;

  constructor(initialTheme: ThemeConfig, initialAccessories: AccessoryConfig) {
    this.root.name = 'live2dFullBodySeraRoot';
    this.root.add(this.floorGroup);
    this.root.add(this.avatarPivot);
    this.avatarPivot.add(this.avatarContent);
    this.theme = initialTheme;
    this.accessories = { ...initialAccessories };

    this.springPhysics.addBone({
      pivot: this.springProxy,
      stiffness: 48,
      damping: 7.5,
      gravityFactor: 0.45,
      inertiaScale: 0.85,
      maxAngleX: 0.45,
      maxAngleY: 0.35,
      maxAngleZ: 0.45,
    });
    this.springPhysics.setStrength(initialAccessories.physicsStrength);
    this.jigglePhysics.setStrength(initialAccessories.jiggleStrength);
  }

  public async load(): Promise<void> {
    const resp = await fetch(resolveAppAssetUrl('avatar/rig-config.json'));
    if (!resp.ok) throw new Error('Failed to load avatar/rig-config.json');
    const cfg = (await resp.json()) as Live2DRigConfig;
    if (this.disposed) return;

    this.config = cfg;
    this.planeH = 5.2;
    this.planeW = this.planeH * cfg.aspect;

    const loader = new THREE.TextureLoader();
    const loadTex = (url: string, linear = false) =>
      new Promise<THREE.Texture>((resolve, reject) => {
        loader.load(
          resolveAppAssetUrl(url),
          (tex) => {
            tex.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
            tex.minFilter = linear ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.generateMipmaps = !linear;
            tex.anisotropy = linear ? 1 : 8;
            this.textures.push(tex);
            resolve(tex);
          },
          undefined,
          reject
        );
      });

    this.loadTexFn = loadTex;

    const coreLoads = Promise.all(CORE_POSE_KEYS.map((id) => this.ensurePoseLoaded(id)));

    const [
      ,
      irisLeftTex,
      irisRightTex,
      eyeMaskTex,
      blinkLeftTex,
      blinkRightTex,
      smugLeftTex,
      smugRightTex,
      wideLeftTex,
      wideRightTex,
      happyLeftTex,
      happyRightTex,
      browsFierceTex,
      mouthSmallTex,
      mouthOpenTex,
      mouthRoundTex,
      mouthHappyTex,
      mouthFrownTex,
    ] = await Promise.all([
      coreLoads,
      loadTex('/avatar/iris_left.png'),
      loadTex('/avatar/iris_right.png'),
      loadTex('/avatar/eye_mask.png', true),
      loadTex('/avatar/eyes_blink_left.png'),
      loadTex('/avatar/eyes_blink_right.png'),
      loadTex('/avatar/eyes_smug_left.png'),
      loadTex('/avatar/eyes_smug_right.png'),
      loadTex('/avatar/eyes_wide_left.png'),
      loadTex('/avatar/eyes_wide_right.png'),
      loadTex('/avatar/eyes_happy_left.png'),
      loadTex('/avatar/eyes_happy_right.png'),
      loadTex('/avatar/brows_fierce.png'),
      loadTex('/avatar/mouth_small.png'),
      loadTex('/avatar/mouth_open.png'),
      loadTex('/avatar/mouth_round.png'),
      loadTex('/avatar/mouth_happy.png'),
      loadTex('/avatar/mouth_frown.png'),
    ]);

    if (this.disposed) return;

    const lm = cfg.landmarks;
    const faceScale = cfg.faceScale || 0.59;
    const neckWorldPt = evalFullBodyProportionPosition(
      lm.neckPivot.x,
      imgYToGlV(lm.neckPivot.y),
      this.planeW,
      this.planeH
    );
    this.neckWorldX = neckWorldPt.x;
    this.neckWorldY = neckWorldPt.y;
    const footWorldPt = evalFullBodyProportionPosition(
      0.5,
      imgYToGlV(0.981),
      this.planeW,
      this.planeH
    );
    this.footWorldY = footWorldPt.y;
    this.avatarPivot.position.set(0, this.footWorldY, 0);
    this.avatarContent.position.set(0, -this.footWorldY, 0);

    // Split-leg unified full-body ArtMesh with inverse-perspective proportion remap
    const geom = buildSplitLegPlaneGeometry(this.planeW, this.planeH, 48, 192, 0.496);
    this.geometries.push(geom);

    const hipLWorld = evalFullBodyProportionPosition(0.415, 0.385, this.planeW, this.planeH);
    const hipRWorld = evalFullBodyProportionPosition(0.585, 0.385, this.planeW, this.planeH);
    const kneeLWorld = evalFullBodyProportionPosition(0.422, 0.245, this.planeW, this.planeH);
    const kneeRWorld = evalFullBodyProportionPosition(0.58, 0.245, this.planeW, this.planeH);
    const ankleLWorld = evalFullBodyProportionPosition(0.426, 0.13, this.planeW, this.planeH);
    const ankleRWorld = evalFullBodyProportionPosition(0.574, 0.13, this.planeW, this.planeH);
    const footSoleWorld = evalFullBodyProportionPosition(0.5, 0.02, this.planeW, this.planeH);
    this.legTotalWorldLen = hipLWorld.y - footSoleWorld.y;

    const idlePoseTex = this.poseTextures.idle!;
    const idleAccentTex = this.accentTextures.idle!;
    const idleGlowTex = this.glowTextures.idle!;
    const idleChestMapTex = this.chestMapTextures.idle!;

    const makeUniforms = (accentMode = 1.0, themeSensitive = true, useChestMap = 0.0) => ({
      uHeadCenter: { value: new THREE.Vector2(lm.headCenter.x, imgYToGlV(lm.headCenter.y)) },
      uNeckPivot: { value: new THREE.Vector2(lm.neckPivot.x, imgYToGlV(lm.neckPivot.y)) },
      uHipPivot: { value: new THREE.Vector2(lm.hipPivot.x, imgYToGlV(lm.hipPivot.y)) },
      uNeckWorld: { value: new THREE.Vector2(this.neckWorldX, this.neckWorldY) },
      uFaceScale: { value: faceScale },
      uYaw: { value: 0 },
      uPitch: { value: 0 },
      uHeadRoll: { value: 0 },
      uBodyYaw: { value: 0 },
      uBodyRoll: { value: 0 },
      uBreath: { value: 0 },
      uParallax: { value: this.accessories.parallaxDepth },
      uPlaneSize: { value: new THREE.Vector2(this.planeW, this.planeH) },
      uLeftBrow: { value: new THREE.Vector2(lm.leftBrow.x, imgYToGlV(lm.leftBrow.y)) },
      uRightBrow: { value: new THREE.Vector2(lm.rightBrow.x, imgYToGlV(lm.rightBrow.y)) },
      uBrowLeftY: { value: 0 },
      uBrowRightY: { value: 0 },
      uBrowFurrow: { value: 0 },
      uBrowInnerUp: { value: 0 },
      uMouthCenter: { value: new THREE.Vector2(lm.mouth.x, imgYToGlV(lm.mouth.y)) },
      uSmile: { value: 0 },
      uSmirk: { value: 0 },
      uFrown: { value: 0 },
      uMouthClosed: { value: 1.0 },
      uHairSpringX: { value: 0 },
      uHairSpringY: { value: 0 },
      uBustLeft: { value: new THREE.Vector2(lm.bustLeft.x, imgYToGlV(lm.bustLeft.y)) },
      uBustRight: { value: new THREE.Vector2(lm.bustRight.x, imgYToGlV(lm.bustRight.y)) },
      uBustJiggleL: { value: new THREE.Vector2(0, 0) },
      uBustJiggleR: { value: new THREE.Vector2(0, 0) },
      uTorsoBounce: { value: 0 },
      uBustMobility: { value: 1.0 },
      uPoseSwayX: { value: 0 },
      uPoseDipY: { value: 0 },
      uPelvisDropY: { value: 0 },
      uLegAnglesL: { value: new THREE.Vector3(0, 0, 0) },
      uLegAnglesR: { value: new THREE.Vector3(0, 0, 0) },
      uHipLWorld: { value: new THREE.Vector2(hipLWorld.x, hipLWorld.y) },
      uHipRWorld: { value: new THREE.Vector2(hipRWorld.x, hipRWorld.y) },
      uKneeLWorld: { value: new THREE.Vector2(kneeLWorld.x, kneeLWorld.y) },
      uKneeRWorld: { value: new THREE.Vector2(kneeRWorld.x, kneeRWorld.y) },
      uAnkleLWorld: { value: new THREE.Vector2(ankleLWorld.x, ankleLWorld.y) },
      uAnkleRWorld: { value: new THREE.Vector2(ankleRWorld.x, ankleRWorld.y) },
      uJumpHairFloat: { value: 0 },
      uWaveActiveL: { value: 0 },
      uWaveActiveR: { value: 0 },
      uWaveLeft: { value: new THREE.Vector2(0, 0) },
      uWaveRight: { value: new THREE.Vector2(0, 0) },
      uUseChestMap: { value: useChestMap },
      uChestMapA: { value: idleChestMapTex },
      uChestMapB: { value: idleChestMapTex },
      uPoseMix: { value: 1.0 },
      uTargetAccent: { value: new THREE.Color(this.theme.accentColor) },
      uThemeMix: { value: themeSensitive && this.theme.id !== 'crimson-noir' ? 0.88 : 0.0 },
      uAccentMask: { value: idleAccentTex },
      uUseAccentMask: { value: accentMode },
    });

    const addLayer = (
      mat: THREE.ShaderMaterial,
      z: number,
      order: number,
      themeSensitive = true
    ): THREE.ShaderMaterial => {
      mat.userData.themeSensitive = themeSensitive;
      this.materials.push(mat);
      this.layerShaders.push(mat);
      const mesh = new THREE.Mesh(geom, mat);
      mesh.position.z = z;
      mesh.renderOrder = order;
      this.avatarContent.add(mesh);
      return mat;
    };

    const makeStandardMat = (
      tex: THREE.Texture,
      opacity = 1.0,
      accentMode = 1.0,
      themeSensitive = true,
      additive = false
    ) =>
      new THREE.ShaderMaterial({
        vertexShader: CONTINUOUS_VERTEX,
        fragmentShader: STANDARD_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
        uniforms: {
          ...makeUniforms(accentMode, themeSensitive),
          uMap: { value: tex },
          uOpacity: { value: opacity },
        },
      });

    // Layer 0: Unified Full-Body ArtMesh with Per-Pose Chest Weight Deformation
    this.baseMat = new THREE.ShaderMaterial({
      vertexShader: CONTINUOUS_VERTEX,
      fragmentShader: POSE_MORPH_FRAGMENT,
      transparent: true,
      depthWrite: false,
      uniforms: {
        ...makeUniforms(1.0, true, 1.0),
        uPoseA: { value: idlePoseTex },
        uPoseB: { value: idlePoseTex },
        uAccentMaskA: { value: idleAccentTex },
        uAccentMaskB: { value: idleAccentTex },
        uPoseShift: { value: 0.0 },
        uTransitionGlow: { value: 0.0 },
      },
    });
    const mesh = new THREE.Mesh(geom, this.baseMat);
    mesh.position.z = 0.0;
    mesh.renderOrder = 0;
    this.avatarContent.add(mesh);
    this.baseMesh = mesh;
    this.baseMat.userData.themeSensitive = true;
    this.materials.push(this.baseMat);
    this.layerShaders.push(this.baseMat);

    // Layer 4: Artifact-free Sliding Irises (with Star-Eyes & Heart-Eyes)
    this.irisMat = new THREE.ShaderMaterial({
      vertexShader: CONTINUOUS_VERTEX,
      fragmentShader: IRIS_FRAGMENT,
      transparent: true,
      depthWrite: false,
      uniforms: {
        ...makeUniforms(0.0, true),
        uIrisLeft: { value: irisLeftTex },
        uIrisRight: { value: irisRightTex },
        uEyeMask: { value: eyeMaskTex },
        uLeftCenter: { value: new THREE.Vector2(lm.leftEye.x, imgYToGlV(lm.leftEye.y)) },
        uRightCenter: { value: new THREE.Vector2(lm.rightEye.x, imgYToGlV(lm.rightEye.y)) },
        uGazeOffset: { value: new THREE.Vector2(0, 0) },
        uEyeScale: { value: 1.0 },
        uShowLeft: { value: 1.0 },
        uShowRight: { value: 1.0 },
        uStarEyes: { value: 0.0 },
        uHeartEyes: { value: 0.0 },
        uTime: { value: 0.0 },
      },
    });
    addLayer(this.irisMat, 0.016, 4);

    // Layer 5: Crisp Painted Eye States (wide, smug half-lid, blink, happy) per eye
    this.eyeMats = {
      left: {
        wide: addLayer(makeStandardMat(wideLeftTex, 0.0, 2.0, true), 0.028, 5),
        smug: addLayer(makeStandardMat(smugLeftTex, 0.0, 2.0, true), 0.030, 6),
        blink: addLayer(makeStandardMat(blinkLeftTex, 0.0, 0.0, false), 0.032, 7, false),
        happy: addLayer(makeStandardMat(happyLeftTex, 0.0, 0.0, false), 0.034, 8, false),
      },
      right: {
        wide: addLayer(makeStandardMat(wideRightTex, 0.0, 2.0, true), 0.028, 5),
        smug: addLayer(makeStandardMat(smugRightTex, 0.0, 2.0, true), 0.030, 6),
        blink: addLayer(makeStandardMat(blinkRightTex, 0.0, 0.0, false), 0.032, 7, false),
        happy: addLayer(makeStandardMat(happyRightTex, 0.0, 0.0, false), 0.034, 8, false),
      },
    };

    // Fierce furrowed brows
    this.browsFierceMat = addLayer(makeStandardMat(browsFierceTex, 0.0, 0.0, false), 0.038, 9, false);

    // Layer 6: Crisp Zero-Blur Mouth Visemes & Expressions
    this.mouthMats = {
      small: addLayer(makeStandardMat(mouthSmallTex, 0.0, 0.0, false), 0.045, 10, false),
      open: addLayer(makeStandardMat(mouthOpenTex, 0.0, 0.0, false), 0.045, 10, false),
      round: addLayer(makeStandardMat(mouthRoundTex, 0.0, 0.0, false), 0.045, 10, false),
      happy: addLayer(makeStandardMat(mouthHappyTex, 0.0, 0.0, false), 0.045, 10, false),
      frown: addLayer(makeStandardMat(mouthFrownTex, 0.0, 0.0, false), 0.045, 10, false),
    };

    // Layer 7: Cheek Blush
    this.blushMat = new THREE.ShaderMaterial({
      vertexShader: CONTINUOUS_VERTEX,
      fragmentShader: BLUSH_FRAGMENT,
      transparent: true,
      depthWrite: false,
      uniforms: {
        ...makeUniforms(0.0, false),
        uLeftBlush: { value: new THREE.Vector2(lm.blushLeft.x, imgYToGlV(lm.blushLeft.y)) },
        uRightBlush: { value: new THREE.Vector2(lm.blushRight.x, imgYToGlV(lm.blushRight.y)) },
        uBlush: { value: 0.0 },
      },
    });
    addLayer(this.blushMat, 0.052, 11, false);

    // Layer 8: Full-Body Pose-Morphed Additive Neon Glow (locked 1:1 to chest weight deformation)
    this.neonMat = new THREE.ShaderMaterial({
      vertexShader: CONTINUOUS_VERTEX,
      fragmentShader: GLOW_MORPH_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        ...makeUniforms(0.0, true, 1.0),
        uGlowA: { value: idleGlowTex },
        uGlowB: { value: idleGlowTex },
        uOpacity: { value: 0.30 },
      },
    });
    addLayer(this.neonMat, 0.060, 12);

    // Head-mounted dynamic overlays (Cat-Ears, Earpiece EQ, Sparkles, Sweatdrop) matching 0.90x head scale
    const overlayScale = (this.planeH / 3.6) * faceScale * 0.90;
    this.buildFloorStageRing();
    this.buildEarpieceEq(overlayScale);
    this.buildHologramCatEars(overlayScale);
    this.buildFxLayer(overlayScale);

    this.setTheme(this.theme);
    this.setAccessories(this.accessories);
    this.ready = true;
    void this.prefetchRemainingPoses();
  }

  private buildFloorStageRing(): void {
    const geom = new THREE.PlaneGeometry(2.75, 0.78);
    this.geometries.push(geom);

    this.floorMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uAccentColor: { value: new THREE.Color(this.theme.accentColor) },
        uTime: { value: 0 },
        uJumpHeight: { value: 0 },
        uLandingPulse: { value: 0 },
        uAudio: { value: 0 },
        uExcitement: { value: 0.25 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uAccentColor;
        uniform float uTime;
        uniform float uJumpHeight;
        uniform float uLandingPulse;
        uniform float uAudio;
        uniform float uExcitement;
        varying vec2 vUv;

        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float heightScale = 1.0 + clamp(uJumpHeight, 0.0, 2.0) * 0.32;
          float r = length(vec2(p.x * 1.02, p.y * 1.15) * heightScale);

          // Soft contact shadow directly under boots
          float shadowRadius = 0.56;
          float shadow = exp(-pow(r / shadowRadius, 2.0) * 2.2) *
            (0.62 / (1.0 + uJumpHeight * 1.45));

          // Reactive crimson/accent neon stage ring + harmonic ripple
          float ringDist = abs(r - 0.72);
          float pulse = 0.78 + 0.22 * sin(uTime * 2.8) + uAudio * 0.45 + uExcitement * 0.28;
          float ringGlow = exp(-ringDist * ringDist * 95.0) * (0.48 + uExcitement * 0.26) * pulse;
          float outerHairline = exp(-pow(abs(r - 0.88), 2.0) * 220.0) * 0.26 * pulse;

          // Expanding landing shockwave ripple
          float rippleRadius = mix(0.66, 1.05, 1.0 - clamp(uLandingPulse, 0.0, 1.0));
          float ripple = exp(-pow(abs(r - rippleRadius), 2.0) * 140.0) * uLandingPulse * 0.82;

          float edgeFade = 1.0 - smoothstep(0.84, 1.0, length(p));
          vec3 ringCol = uAccentColor * (ringGlow + outerHairline + ripple);
          float alpha = clamp(shadow + ringGlow + outerHairline + ripple, 0.0, 0.88) * edgeFade;
          if (alpha < 0.005) discard;
          gl_FragColor = vec4(clamp(ringCol, 0.0, 1.0), alpha);
        }
      `,
    });
    this.materials.push(this.floorMat);

    const mesh = new THREE.Mesh(geom, this.floorMat);
    mesh.position.set(0, this.footWorldY - 0.04, -0.08);
    mesh.renderOrder = -2;
    this.floorGroup.add(mesh);
  }

  private buildEarpieceEq(scale: number): void {
    this.eqGroup.rotation.z = -0.14;
    this.eqGroup.scale.setScalar(scale * 0.90);
    this.avatarContent.add(this.eqGroup);

    const barGeom = new THREE.PlaneGeometry(0.010, 0.068);
    this.geometries.push(barGeom);

    for (let i = 0; i < 6; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: this.theme.accentColor,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(barGeom, mat);
      mesh.position.set((i - 2.5) * 0.013, 0, 0);
      mesh.renderOrder = 10;
      this.eqGroup.add(mesh);
      this.eqBars.push({ mesh, mat });
    }
  }

  private buildHologramCatEars(scale: number): void {
    this.catEarsGroup.scale.setScalar(scale);
    this.catEarsGroup.visible = this.accessories.cyberEars;
    this.avatarContent.add(this.catEarsGroup);

    const outerShape = new THREE.Shape();
    outerShape.moveTo(-0.21, 0);
    outerShape.quadraticCurveTo(-0.08, 0.24, 0.0, 0.36);
    outerShape.quadraticCurveTo(0.12, 0.22, 0.21, 0);
    outerShape.closePath();

    const innerShape = new THREE.Shape();
    innerShape.moveTo(-0.12, 0.03);
    innerShape.quadraticCurveTo(-0.04, 0.18, 0.0, 0.27);
    innerShape.quadraticCurveTo(0.06, 0.17, 0.12, 0.03);
    innerShape.closePath();

    const outerGeom = new THREE.ShapeGeometry(outerShape);
    const innerGeom = new THREE.ShapeGeometry(innerShape);
    this.geometries.push(outerGeom, innerGeom);

    const frameMat = new THREE.MeshBasicMaterial({
      color: '#1b1c24',
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
    });
    this.materials.push(frameMat as unknown as THREE.ShaderMaterial);

    this.catEarMat = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        varying vec2 vPos;
        void main() {
          vPos = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying vec2 vPos;
        void main() {
          float rim = smoothstep(0.08, 0.26, vPos.y);
          vec3 col = mix(uColor * 0.85, vec3(1.0), rim * 0.4);
          gl_FragColor = vec4(col, 0.92);
        }
      `,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uColor: { value: new THREE.Color(this.theme.accentColor) },
      },
    });
    this.materials.push(this.catEarMat);

    for (const side of [-1, 1] as const) {
      const earPivot = new THREE.Group();
      earPivot.position.set(side * 0.40, -0.21, 0);
      earPivot.rotation.z = -side * 0.38;

      const outer = new THREE.Mesh(outerGeom, frameMat);
      outer.renderOrder = 10;
      earPivot.add(outer);

      const inner = new THREE.Mesh(innerGeom, this.catEarMat);
      inner.position.z = 0.005;
      inner.renderOrder = 11;
      earPivot.add(inner);

      this.catEarsGroup.add(earPivot);
    }
  }

  private buildFxLayer(scale: number): void {
    this.fxGroup.scale.setScalar(scale);
    this.avatarContent.add(this.fxGroup);

    this.sparklesGroup.visible = false;
    this.fxGroup.add(this.sparklesGroup);

    const diamondShape = new THREE.Shape();
    diamondShape.moveTo(0, 0.085);
    diamondShape.lineTo(0.032, 0);
    diamondShape.lineTo(0, -0.085);
    diamondShape.lineTo(-0.032, 0);
    diamondShape.closePath();

    const diamondGeom = new THREE.ShapeGeometry(diamondShape);
    this.geometries.push(diamondGeom);

    const sparkleMat = new THREE.MeshBasicMaterial({
      color: '#fff6d6',
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    for (let i = 0; i < 6; i++) {
      const mesh = new THREE.Mesh(diamondGeom, sparkleMat);
      mesh.renderOrder = 12;
      this.sparklesGroup.add(mesh);
      const side = i % 2 === 0 ? -1 : 1;
      const tier = Math.floor(i / 2);
      this.sparkleMeshes.push({
        mesh,
        angle: i * 1.1,
        y: -0.10 + tier * 0.36,
        r: side * (0.82 + tier * 0.10),
      });
    }

    const dropShape = new THREE.Shape();
    dropShape.moveTo(0, 0.11);
    dropShape.quadraticCurveTo(0.055, 0.01, 0.042, -0.04);
    dropShape.quadraticCurveTo(0, -0.085, -0.042, -0.04);
    dropShape.quadraticCurveTo(-0.055, 0.01, 0, 0.11);

    const dropGeom = new THREE.ShapeGeometry(dropShape);
    this.geometries.push(dropGeom);
    const dropMat = new THREE.MeshBasicMaterial({
      color: '#7dd3fc',
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.sweatMesh = new THREE.Mesh(dropGeom, dropMat);
    this.sweatMesh.position.set(-0.52, 0.24, 0.01);
    this.sweatMesh.visible = false;
    this.sweatMesh.renderOrder = 12;
    this.fxGroup.add(this.sweatMesh);
  }

  private resolveEyeState(blink: number, eyeSquint: number, eyeWide: number, eyeHappy: number): EyeState {
    if (eyeHappy > 0.45) return 'happy';
    if (blink > 0.65) return 'blink';
    if (blink > 0.38 || eyeSquint > 0.44) return 'smug';
    if (eyeWide > 0.45) return 'wide';
    return 'open';
  }

  public triggerBounce(intensity = 1.0): void {
    this.jigglePhysics.triggerBounce(intensity);
  }

  public triggerJump(intensity = 1.0): void {
    this.bodyMotion.triggerJump(intensity);
  }

  public setStageVisible(visible: boolean): void {
    this.floorGroup.visible = visible;
  }

  public getDepthZoom(): number {
    return this.lastDepthZoom;
  }

  public getMotionLabel(): MotionStateLabel {
    return this.lastMotionLabel;
  }

  public consumeLandingImpact(): number {
    const val = this.lastLandedIntensity;
    this.lastLandedIntensity = 0;
    return val;
  }

  public hitTest(raycaster: THREE.Raycaster): AvatarTouchHit | null {
    if (!this.ready || !this.baseMesh) return null;
    this.avatarPivot.updateMatrixWorld(true);
    const hits = raycaster.intersectObject(this.baseMesh, false);
    const hit = hits[0];
    if (!hit?.uv) return null;

    const u = hit.uv.x;
    const v = hit.uv.y;
    if (u < 0.18 || u > 0.82 || v < 0.015 || v > 0.95) return null;

    const zone: AvatarTouchZone = v >= 0.72 ? 'head' : v >= 0.48 ? 'chest' : 'lower';
    return { zone, u, v };
  }

  private ensurePoseLoaded(key: PoseTextureKey): Promise<void> {
    if (this.poseTextures[key] || this.disposed || !this.loadTexFn) {
      return Promise.resolve();
    }
    const existing = this.poseLoadPromises.get(key);
    if (existing) return existing;

    const loadTex = this.loadTexFn;
    const p = Promise.all([
      loadTex(`/avatar/pose_${key}.png`),
      loadTex(`/avatar/pose_${key}_accent.png`, true),
      loadTex(`/avatar/pose_${key}_glow.png`),
      loadTex(`/avatar/pose_${key}_chest_weight.png`, true),
    ])
      .then(([poseTex, accentTex, glowTex, chestMapTex]) => {
        if (this.disposed) return;
        this.poseTextures[key] = poseTex;
        this.accentTextures[key] = accentTex;
        this.glowTextures[key] = glowTex;
        this.chestMapTextures[key] = chestMapTex;
      })
      .catch((err) => {
        this.poseLoadPromises.delete(key);
        console.warn(`Deferred pose load skipped for ${key}:`, err);
      });

    this.poseLoadPromises.set(key, p);
    return p;
  }

  private async prefetchRemainingPoses(): Promise<void> {
    const remaining = ALL_POSE_KEYS.filter((k) => !CORE_POSE_KEYS.includes(k));
    for (let i = 0; i < remaining.length; i += 2) {
      if (this.disposed) return;
      await Promise.all(remaining.slice(i, i + 2).map((k) => this.ensurePoseLoaded(k)));
    }
  }

  public setPose(pose: PoseId, handSide: PoseHandSide = 'right'): void {
    const targetKey = resolvePoseTextureKey(pose, handSide);
    void this.ensurePoseLoaded(targetKey);
    const changed = this.poseController.setPose(pose, handSide);
    this.jigglePhysics.triggerBounce(changed ? 0.95 : 0.45);
  }

  public getActivePose(): PoseId {
    return this.poseController.getActivePose();
  }

  public getActiveHandSide(): PoseHandSide {
    return this.poseController.getActiveHandSide();
  }

  public applyParameters(params: AvatarParameters, dt: number, presetXScale = 1.0): void {
    if (!this.ready || !this.config) return;
    this.elapsed += dt;

    const motion = this.bodyMotion.update(dt, params, presetXScale);
    this.lastDepthZoom = motion.depthZoom;
    this.lastMotionLabel = motion.motionLabel;
    if (motion.landedIntensity > 0) {
      this.jigglePhysics.triggerBounce(motion.landedIntensity * 1.15);
      this.lastLandedIntensity = motion.landedIntensity;
    }

    this.avatarPivot.position.set(
      motion.posX,
      this.footWorldY + motion.jumpY,
      0
    );
    this.avatarPivot.scale.set(1, 1, 1);
    this.avatarPivot.rotation.z = motion.bankRoll;

    this.floorGroup.position.x = motion.posX;
    if (this.floorMat) {
      this.floorMat.uniforms.uTime.value = this.elapsed;
      this.floorMat.uniforms.uJumpHeight.value = motion.jumpY;
      this.floorMat.uniforms.uLandingPulse.value = motion.landingPulse;
      this.floorMat.uniforms.uAudio.value = params.audioLevel;
      this.floorMat.uniforms.uExcitement.value = params.excitement;
    }

    const poseState = this.poseController.update(dt, params);
    const totalPitch = THREE.MathUtils.clamp(params.headPitch + motion.jumpHeadPitch, -0.55, 0.55);
    const totalRoll = THREE.MathUtils.clamp(params.headRoll + motion.jumpHeadRoll, -0.55, 0.55);

    this.springPhysics.update(
      dt,
      params.headYaw,
      totalPitch,
      totalRoll,
      params.headX,
      params.headY + motion.jumpY * 0.42
    );
    const jiggle = this.jigglePhysics.update(dt, params);
    const hairAngle = this.springPhysics.getBoneAngles()[0] ?? new THREE.Vector3();
    const hairSpringX = THREE.MathUtils.clamp(
      hairAngle.y + hairAngle.z * 0.8 + poseState.swayX * 0.16,
      -0.6,
      0.6
    );
    const hairSpringY = THREE.MathUtils.clamp(hairAngle.x + jiggle.torsoBounce * 0.28, -0.5, 0.5);

    const activeMouth = selectCrispMouthViseme(params);
    const isMouthClosed = activeMouth === 'closed' ? 1.0 : 0.0;

    // Live hand-wave target: follow real camera hand wave on the raised side(s), or cheerful auto-wave
    const toKey = poseState.toKey;
    const targetWaveActiveR = toKey === 'wave' || toKey === 'wave_both' ? 1.0 : 0.0;
    const targetWaveActiveL = toKey === 'wave_left' || toKey === 'wave_both' ? 1.0 : 0.0;
    this.waveActiveR = damp(this.waveActiveR, targetWaveActiveR, 14, dt);
    this.waveActiveL = damp(this.waveActiveL, targetWaveActiveL, 14, dt);

    const hasCameraHands = params.handsRaisedCount > 0;
    const autoWaveX = Math.sin(this.elapsed * 6.8) * 0.65;
    const autoWaveY = Math.cos(this.elapsed * 3.4) * 0.22;
    const desiredRX =
      targetWaveActiveR > 0.5 ? (hasCameraHands ? params.handWaveRightX : autoWaveX) : 0;
    const desiredRY =
      targetWaveActiveR > 0.5 ? (hasCameraHands ? params.handWaveRightY : autoWaveY) : 0;
    const desiredLX =
      targetWaveActiveL > 0.5 ? (hasCameraHands ? params.handWaveLeftX : -autoWaveX) : 0;
    const desiredLY =
      targetWaveActiveL > 0.5 ? (hasCameraHands ? params.handWaveLeftY : autoWaveY) : 0;

    this.waveRX = damp(this.waveRX, desiredRX, 18, dt);
    this.waveRY = damp(this.waveRY, desiredRY, 18, dt);
    this.waveLX = damp(this.waveLX, desiredLX, 18, dt);
    this.waveLY = damp(this.waveLY, desiredLY, 18, dt);

    const jumpMorphActive = motion.jumpPoseMix > 0.005 && Boolean(this.poseTextures.jump);
    const waveScale = jumpMorphActive ? 1 - motion.jumpPoseMix : 1;
    const pelvisDropWorldY = motion.pelvisDropRatio * this.legTotalWorldLen;

    for (const mat of this.layerShaders) {
      mat.uniforms.uYaw.value = params.headYaw;
      mat.uniforms.uPitch.value = totalPitch;
      mat.uniforms.uHeadRoll.value = totalRoll;
      mat.uniforms.uBodyYaw.value = params.bodyYaw + params.headYaw * 0.22;
      mat.uniforms.uBodyRoll.value = params.bodyRoll;
      mat.uniforms.uBreath.value = params.breath;
      mat.uniforms.uBrowLeftY.value = params.browLeftY;
      mat.uniforms.uBrowRightY.value = params.browRightY;
      mat.uniforms.uBrowFurrow.value = params.browFurrow;
      mat.uniforms.uBrowInnerUp.value = params.browInnerUp;
      mat.uniforms.uSmile.value = params.mouthSmile;
      mat.uniforms.uSmirk.value = params.mouthSmirk;
      mat.uniforms.uFrown.value = params.mouthFrown;
      mat.uniforms.uMouthClosed.value = isMouthClosed;
      mat.uniforms.uHairSpringX.value = hairSpringX;
      mat.uniforms.uHairSpringY.value = hairSpringY;
      mat.uniforms.uBustJiggleL.value.set(jiggle.leftX, jiggle.leftY);
      mat.uniforms.uBustJiggleR.value.set(jiggle.rightX, jiggle.rightY);
      mat.uniforms.uTorsoBounce.value = jiggle.torsoBounce;
      mat.uniforms.uBustMobility.value = poseState.bustMobility;
      mat.uniforms.uPoseSwayX.value = poseState.swayX;
      mat.uniforms.uPoseDipY.value = poseState.dipY;
      mat.uniforms.uPelvisDropY.value = pelvisDropWorldY;
      mat.uniforms.uLegAnglesL.value.set(
        motion.leftHipAngle,
        motion.leftKneeAngle,
        motion.leftAnkleAngle
      );
      mat.uniforms.uLegAnglesR.value.set(
        motion.rightHipAngle,
        motion.rightKneeAngle,
        motion.rightAnkleAngle
      );
      mat.uniforms.uJumpHairFloat.value = motion.hairFloat;
      mat.uniforms.uWaveActiveL.value = this.waveActiveL * waveScale;
      mat.uniforms.uWaveActiveR.value = this.waveActiveR * waveScale;
      mat.uniforms.uWaveLeft.value.set(this.waveLX, this.waveLY);
      mat.uniforms.uWaveRight.value.set(this.waveRX, this.waveRY);
    }

    const activeFromKey = jumpMorphActive ? poseState.toKey : poseState.fromKey;
    const activeToKey: PoseTextureKey = jumpMorphActive ? 'jump' : poseState.toKey;
    const activePoseMix = jumpMorphActive ? motion.jumpPoseMix : poseState.mix;
    const activePoseShift = jumpMorphActive ? 0 : poseState.poseShift;
    const activeTransitionGlow = jumpMorphActive
      ? Math.max(poseState.transitionGlow, motion.jumpPoseMix * (1 - motion.jumpPoseMix) * 0.9)
      : poseState.transitionGlow;

    const chestA = this.chestMapTextures[activeFromKey] ?? this.chestMapTextures.idle;
    const chestB =
      this.chestMapTextures[activeToKey] ?? this.chestMapTextures[activeFromKey] ?? this.chestMapTextures.idle;

    if (this.baseMat) {
      const texA = this.poseTextures[activeFromKey] ?? this.poseTextures.idle;
      const texB =
        this.poseTextures[activeToKey] ?? this.poseTextures[activeFromKey] ?? this.poseTextures.idle;
      const accA = this.accentTextures[activeFromKey] ?? this.accentTextures.idle;
      const accB =
        this.accentTextures[activeToKey] ?? this.accentTextures[activeFromKey] ?? this.accentTextures.idle;
      this.baseMat.uniforms.uPoseA.value = texA;
      this.baseMat.uniforms.uPoseB.value = texB;
      this.baseMat.uniforms.uAccentMaskA.value = accA;
      this.baseMat.uniforms.uAccentMaskB.value = accB;
      this.baseMat.uniforms.uChestMapA.value = chestA;
      this.baseMat.uniforms.uChestMapB.value = chestB;
      this.baseMat.uniforms.uPoseMix.value = activePoseMix;
      this.baseMat.uniforms.uPoseShift.value = activePoseShift;
      this.baseMat.uniforms.uTransitionGlow.value = activeTransitionGlow;
    }

    const leftState = this.resolveEyeState(
      params.blinkLeft,
      params.eyeSquint,
      params.eyeWide,
      Math.max(params.eyeHappy, params.winkLeft)
    );
    const rightState = this.resolveEyeState(
      params.blinkRight,
      params.eyeSquint,
      params.eyeWide,
      params.eyeHappy
    );

    const faceScale = this.config.faceScale || 0.59;
    if (this.irisMat) {
      this.irisMat.uniforms.uShowLeft.value = leftState === 'open' ? 1.0 : 0.0;
      this.irisMat.uniforms.uShowRight.value = rightState === 'open' ? 1.0 : 0.0;
      this.irisMat.uniforms.uGazeOffset.value.set(
        THREE.MathUtils.clamp(params.eyeLookX, -1, 1) * 0.014 * faceScale,
        THREE.MathUtils.clamp(params.eyeLookY, -1, 1) * 0.0085 * faceScale * 0.72
      );
      this.irisMat.uniforms.uEyeScale.value = 1.0 + params.eyeWide * 0.10 - params.eyeSquint * 0.04;
      this.irisMat.uniforms.uStarEyes.value = params.starEyes;
      this.irisMat.uniforms.uHeartEyes.value = params.heartEyes;
      this.irisMat.uniforms.uTime.value = this.elapsed;
    }

    if (this.eyeMats) {
      for (const state of ['wide', 'smug', 'blink', 'happy'] as const) {
        this.eyeMats.left[state].uniforms.uOpacity.value = leftState === state ? 1.0 : 0.0;
        this.eyeMats.right[state].uniforms.uOpacity.value = rightState === state ? 1.0 : 0.0;
      }
    }

    if (this.browsFierceMat) {
      this.browsFierceMat.uniforms.uOpacity.value = params.browFurrow > 0.45 ? 1.0 : 0.0;
    }

    if (this.mouthMats) {
      for (const key of ['small', 'open', 'round', 'happy', 'frown'] as const) {
        this.mouthMats[key].uniforms.uOpacity.value = activeMouth === key ? 1.0 : 0.0;
      }
    }

    if (this.blushMat) {
      this.blushMat.uniforms.uBlush.value = THREE.MathUtils.clamp(
        params.blush + params.excitement * 0.24,
        0,
        1
      );
    }

    const glowOpacity = this.accessories.neonGlow
      ? 0.24 + params.audioLevel * 0.85 + params.excitement * 0.26 + poseState.transitionGlow * 0.25
      : 0.0;

    if (this.neonMat) {
      const glowA = this.glowTextures[activeFromKey] ?? this.glowTextures.idle;
      const glowB =
        this.glowTextures[activeToKey] ?? this.glowTextures[activeFromKey] ?? this.glowTextures.idle;
      this.neonMat.uniforms.uGlowA.value = glowA;
      this.neonMat.uniforms.uGlowB.value = glowB;
      this.neonMat.uniforms.uChestMapA.value = chestA;
      this.neonMat.uniforms.uChestMapB.value = chestB;
      this.neonMat.uniforms.uPoseMix.value = activePoseMix;
      this.neonMat.uniforms.uOpacity.value = glowOpacity;
    }

    // Keep head-mounted overlays (earpiece EQ, cat-ears, sparkles, sweatdrop) locked 1-to-1 to deformed mesh
    const lm = this.config.landmarks;
    const deformParams = {
      planeW: this.planeW,
      planeH: this.planeH,
      faceScale,
      headCenterU: lm.headCenter.x,
      headCenterV: imgYToGlV(lm.headCenter.y),
      neckU: lm.neckPivot.x,
      neckV: imgYToGlV(lm.neckPivot.y),
      hipU: lm.hipPivot.x,
      hipV: imgYToGlV(lm.hipPivot.y),
      headYaw: params.headYaw,
      headPitch: totalPitch,
      headRoll: totalRoll,
      bodyYaw: params.bodyYaw + params.headYaw * 0.22,
      bodyRoll: params.bodyRoll,
      parallax: this.accessories.parallaxDepth,
      poseSwayX: poseState.swayX,
      poseDipY: poseState.dipY,
      torsoBounce: jiggle.torsoBounce,
      pelvisDropY: pelvisDropWorldY,
    };

    const epU = lm.earpiece.x - 0.006;
    const epV = imgYToGlV(lm.earpiece.y + 0.006);
    const eqPt = evaluateDeformedWorldPoint(epU, epV, deformParams);
    this.eqGroup.position.set(eqPt.x, eqPt.y, 0.08);
    this.eqGroup.rotation.z = totalRoll * 0.65 - 0.14;

    const crownPt = evaluateDeformedWorldPoint(lm.crownTop.x, imgYToGlV(lm.crownTop.y), deformParams);
    this.catEarsGroup.position.set(crownPt.x, crownPt.y, 0.07);
    this.catEarsGroup.rotation.z = totalRoll * 0.65;

    const headPt = evaluateDeformedWorldPoint(lm.headCenter.x, imgYToGlV(lm.headCenter.y), deformParams);
    this.fxGroup.position.set(headPt.x, headPt.y, 0.09);
    this.fxGroup.rotation.z = totalRoll * 0.65;

    this.eqGroup.visible = this.accessories.earpieceEq;
    if (this.accessories.earpieceEq) {
      for (let i = 0; i < this.eqBars.length; i++) {
        const band = THREE.MathUtils.clamp(params.audioBands[i] ?? 0, 0, 1);
        this.eqBars[i].mesh.scale.y = 0.2 + band * 1.4;
        this.eqBars[i].mat.opacity = 0.35 + band * 0.65;
      }
    }

    if (params.sparkleAura > 0.02) {
      this.sparklesGroup.visible = true;
      for (const s of this.sparkleMeshes) {
        s.mesh.position.set(
          s.r + Math.sin(this.elapsed * 2.2 + s.angle) * 0.04,
          s.y + Math.cos(this.elapsed * 2.8 + s.angle) * 0.06,
          0
        );
        const pulse = (0.72 + 0.32 * Math.sin(this.elapsed * 6.5 + s.angle)) * params.sparkleAura;
        s.mesh.scale.setScalar(pulse);
      }
    } else {
      this.sparklesGroup.visible = false;
    }

    if (this.sweatMesh) {
      if (params.sweatDrop > 0.05) {
        this.sweatMesh.visible = true;
        this.sweatMesh.position.y = 0.25 - ((this.elapsed * 0.14) % 0.08);
        this.sweatMesh.scale.setScalar(0.85 + params.sweatDrop * 0.2);
      } else {
        this.sweatMesh.visible = false;
      }
    }
  }

  public setTheme(theme: ThemeConfig): void {
    this.theme = theme;
    const mix = theme.id === 'crimson-noir' ? 0.0 : 0.88;
    for (const m of this.layerShaders) {
      m.uniforms.uTargetAccent.value.set(theme.accentColor);
      m.uniforms.uThemeMix.value = m.userData.themeSensitive === false ? 0.0 : mix;
    }
    if (this.catEarMat) this.catEarMat.uniforms.uColor.value.set(theme.accentColor);
    if (this.floorMat) this.floorMat.uniforms.uAccentColor.value.set(theme.accentColor);
    for (const bar of this.eqBars) bar.mat.color.set(theme.accentColor);
  }

  public setAccessories(config: AccessoryConfig): void {
    this.accessories = { ...config };
    this.springPhysics.setStrength(config.physicsStrength);
    this.jigglePhysics.setStrength(config.jiggleStrength);
    this.bodyMotion.setEnabled(config.stageMotion);
    this.bodyMotion.setRange(config.stageMotionRange);
    this.catEarsGroup.visible = config.cyberEars;
    this.eqGroup.visible = config.earpieceEq;
    for (const m of this.layerShaders) {
      m.uniforms.uParallax.value = config.parallaxDepth;
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.geometries.forEach((g) => g.dispose());
    this.materials.forEach((m) => m.dispose());
    this.textures.forEach((t) => t.dispose());
    this.eqBars.forEach((b) => b.mat.dispose());
  }
}
