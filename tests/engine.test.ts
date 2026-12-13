import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  computeContinuousRigWeights,
  computeHead25DOffset,
  evalFullBodyProportionPosition,
  evaluateDeformedWorldPoint,
  imgYToGlV,
  selectCrispMouthViseme,
} from '../src/avatar/live2dMath';
import { OneEuroFilter } from '../src/engine/filters';
import { SpringPhysicsSystem } from '../src/engine/springPhysics';
import { JigglePhysicsSystem } from '../src/engine/jigglePhysics';
import { BodyMotionController } from '../src/engine/bodyMotionController';
import { ExpressionController } from '../src/engine/expressions';
import {
  EXPRESSION_TO_POSE,
  PoseController,
  resolvePoseTextureKey,
} from '../src/engine/poseController';
import { IdleController } from '../src/engine/idleController';
import { analyzeSpectrumToVisemes } from '../src/tracking/audioLipSync';
import {
  CameraFaceCueInput,
  CameraPoseClassifier,
  mapFaceCueToPose,
  mapGestureToPose,
} from '../src/tracking/cameraPoseClassifier';
import { detectHandNearChin, isValidTaskArchive } from '../src/tracking/faceTracker';
import { EyeBlinkCalibrator } from '../src/tracking/eyeBlinkCalibrator';
import { resolveAppAssetUrl } from '../src/utils/assetUrl';
import { createDefaultParameters } from '../src/types/avatar';

describe('OneEuroFilter', () => {
  it('smooths noisy jitter while remaining responsive to large steps', () => {
    const filter = new OneEuroFilter(1.0, 0.12);
    const noisy = [0, 0.04, -0.03, 0.05, -0.04, 0.02];
    let last = 0;
    for (const v of noisy) {
      last = filter.filter(v, 1 / 60);
    }
    expect(Math.abs(last)).toBeLessThan(0.03);

    for (let i = 0; i < 20; i++) {
      last = filter.filter(1.0, 1 / 60);
    }
    expect(last).toBeGreaterThan(0.85);
    expect(Number.isFinite(last)).toBe(true);
  });

  it('handles edge-case dt and non-finite inputs safely', () => {
    const filter = new OneEuroFilter();
    expect(filter.filter(0.5, 0)).toBe(0.5);
    const safe = filter.filter(Number.NaN, 1 / 60);
    expect(Number.isFinite(safe)).toBe(true);
  });
});

describe('SpringPhysicsSystem', () => {
  it('remains bounded under huge dt spikes and returns smoothly to rest', () => {
    const sys = new SpringPhysicsSystem();
    const pivot = new THREE.Group();
    sys.addBone({
      pivot,
      stiffness: 60,
      damping: 8,
      gravityFactor: 0.4,
      inertiaScale: 0.8,
      maxAngleX: 0.35,
      maxAngleY: 0.25,
      maxAngleZ: 0.4,
    });

    sys.update(0.016, 0, 0, 0, 0, 0);
    sys.update(0.8, 0.65, -0.4, 0.5, 0.2, -0.1);

    const angles = sys.getBoneAngles()[0];
    expect(Math.abs(angles.x)).toBeLessThanOrEqual(0.35 + 1e-6);
    expect(Math.abs(angles.y)).toBeLessThanOrEqual(0.25 + 1e-6);
    expect(Math.abs(angles.z)).toBeLessThanOrEqual(0.4 + 1e-6);

    for (let i = 0; i < 180; i++) {
      sys.update(1 / 60, 0, 0, 0, 0, 0);
    }
    const settled = sys.getBoneAngles()[0];
    expect(Math.abs(settled.x)).toBeLessThan(0.02);
    expect(Math.abs(settled.y)).toBeLessThan(0.02);
    expect(Math.abs(settled.z)).toBeLessThan(0.02);
  });
});

describe('analyzeSpectrumToVisemes', () => {
  const sampleRate = 48000;
  const binCount = 512;
  const hzPerBin = sampleRate / (binCount * 2);

  function fillBand(minHz: number, maxHz: number, val: number): Uint8Array {
    const buf = new Uint8Array(binCount);
    const start = Math.floor(minHz / hzPerBin);
    const end = Math.min(binCount - 1, Math.ceil(maxHz / hzPerBin));
    for (let i = start; i <= end; i++) {
      buf[i] = val;
    }
    return buf;
  }

  it('rejects background noise below noiseGate', () => {
    const quiet = fillBand(100, 3000, 12);
    const res = analyzeSpectrumToVisemes(quiet, sampleRate, 0.15, 1.5);
    expect(res.volume).toBe(0);
    expect(res.activeVowel).toBe('-');
    expect(res.visemes.A).toBe(0);
  });

  it('distinguishes low/mid/high vowel spectra (U, A, I)', () => {
    const lowHeavyU = fillBand(150, 480, 220);
    const resU = analyzeSpectrumToVisemes(lowHeavyU, sampleRate, 0.05, 1.8);
    expect(resU.volume).toBeGreaterThan(0.1);
    expect(resU.activeVowel).toBe('U');

    const midHeavyA = fillBand(600, 1100, 230);
    const resA = analyzeSpectrumToVisemes(midHeavyA, sampleRate, 0.05, 1.8);
    expect(resA.volume).toBeGreaterThan(0.1);
    expect(resA.activeVowel).toBe('A');

    const highBrightI = fillBand(2100, 3400, 230);
    const resI = analyzeSpectrumToVisemes(highBrightI, sampleRate, 0.05, 1.8);
    expect(resI.volume).toBeGreaterThan(0.1);
    expect(resI.activeVowel).toBe('I');
    expect(resI.bands).toHaveLength(6);
  });
});

describe('ExpressionController', () => {
  it('smoothly blends into expressions and resets to neutral', () => {
    const ctrl = new ExpressionController();
    ctrl.setExpression('surprised');

    const p = createDefaultParameters();
    for (let i = 0; i < 40; i++) {
      const next = createDefaultParameters();
      ctrl.update(1 / 60, next, false);
      Object.assign(p, next);
    }
    expect(p.eyeWide).toBeGreaterThan(0.75);
    expect(p.visemeO).toBeGreaterThan(0.6);

    ctrl.reset();
    for (let i = 0; i < 60; i++) {
      const next = createDefaultParameters();
      ctrl.update(1 / 60, next, false);
      Object.assign(p, next);
    }
    expect(p.eyeWide).toBeLessThan(0.05);
    expect(p.mouthSmirk).toBeGreaterThan(0.25);
  });
});

describe('Live2D Continuous Rig & Crisp Viseme Math', () => {
  it('converts top-down image Y to bottom-up WebGL V', () => {
    expect(imgYToGlV(0)).toBe(1);
    expect(imgYToGlV(1)).toBe(0);
    expect(imgYToGlV(0.25)).toBeCloseTo(0.75, 5);
  });

  it('produces smooth continuous weights across head, neck, and shoulders', () => {
    const head = computeContinuousRigWeights(0.5, 0.68, 0.51, 0.46);
    const torso = computeContinuousRigWeights(0.5, 0.20, 0.51, 0.46);
    const outerHair = computeContinuousRigWeights(0.20, 0.50, 0.51, 0.46);

    expect(head.headWeight).toBe(1);
    expect(torso.headWeight).toBe(0);
    expect(torso.bodyWeight).toBe(1);
    expect(outerHair.hairSwayWeight).toBeGreaterThan(0.5);
  });

  it('produces larger 2.5D parallax shift at face center than outer hair edge', () => {
    const center = computeHead25DOffset(0.5, 0.62, 0.5, 0.62, 0.4, 0.1, 1.0);
    const outer = computeHead25DOffset(0.15, 0.62, 0.5, 0.62, 0.4, 0.1, 1.0);
    expect(center.du).toBeGreaterThan(outer.du);
    expect(center.dv).toBeGreaterThan(outer.dv);
  });

  it('evaluates deformed world position for head/earpiece landmarks matching shader warp', () => {
    const baseCfg = {
      planeW: 2.8,
      planeH: 5.2,
      faceScale: 0.59,
      headCenterU: 0.5,
      headCenterV: 0.806,
      neckU: 0.508,
      neckV: 0.733,
      hipU: 0.5,
      hipV: 0.44,
      headYaw: 0,
      headPitch: 0,
      headRoll: 0,
      bodyYaw: 0,
      bodyRoll: 0,
      parallax: 1,
      poseSwayX: 0,
      poseDipY: 0,
      torsoBounce: 0,
    };

    const rest = evaluateDeformedWorldPoint(0.6, 0.798, baseCfg);
    const turnedYaw = evaluateDeformedWorldPoint(0.6, 0.798, {
      ...baseCfg,
      headYaw: 0.35,
      headPitch: 0.2,
      bodyYaw: 0.08,
      poseSwayX: 0.25,
    });
    const rollOnly = evaluateDeformedWorldPoint(0.6, 0.798, {
      ...baseCfg,
      headRoll: 0.25,
    });
    const bounceOnly = evaluateDeformedWorldPoint(0.6, 0.798, {
      ...baseCfg,
      torsoBounce: 0.5,
    });
    const pelvisDropOnly = evaluateDeformedWorldPoint(0.6, 0.798, {
      ...baseCfg,
      pelvisDropY: -0.045,
    });

    // Scales displacement by planeW/planeH rather than tiny unscaled normalized UVs
    expect(turnedYaw.x - rest.x).toBeGreaterThan(0.015);
    expect(turnedYaw.x - rest.x).toBeGreaterThan(0.35 * 0.04 * 0.59);
    expect(turnedYaw.y - rest.y).toBeGreaterThan(0.008);
    expect(turnedYaw.y - rest.y).toBeGreaterThan(0.2 * 0.03 * 0.59 * 0.72);
    expect(Math.hypot(rollOnly.x - rest.x, rollOnly.y - rest.y)).toBeGreaterThan(0.05);
    expect(bounceOnly.y - rest.y).toBeGreaterThan(0.015);
    expect(pelvisDropOnly.y - rest.y).toBeCloseTo(-0.045, 5);
    expect(pelvisDropOnly.x - rest.x).toBeCloseTo(0, 5);
    expect(Number.isFinite(rollOnly.x)).toBe(true);
    expect(Number.isFinite(bounceOnly.y)).toBe(true);
  });

  it('selects distinct crisp mouth shapes without blurry crossfade', () => {
    expect(selectCrispMouthViseme(createDefaultParameters())).toBe('closed');
    expect(selectCrispMouthViseme({ ...createDefaultParameters(), mouthOpen: 0.25 })).toBe('small');
    expect(selectCrispMouthViseme({ ...createDefaultParameters(), mouthOpen: 0.75, visemeA: 0.8 })).toBe('open');
    expect(selectCrispMouthViseme({ ...createDefaultParameters(), mouthOpen: 0.6, visemeO: 0.8 })).toBe('round');
    expect(selectCrispMouthViseme({ ...createDefaultParameters(), eyeHappy: 0.9 })).toBe('happy');
    expect(selectCrispMouthViseme({ ...createDefaultParameters(), mouthFrown: 0.7 })).toBe('frown');
  });

  it('remaps full-body mesh with 1:1 isotropic head aspect, >7 head height, >=50% legs, and monotonic Y', () => {
    const planeW = 2.79;
    const planeH = 5.2;
    const headTop = evalFullBodyProportionPosition(0.5, imgYToGlV(0.085), planeW, planeH);
    const chin = evalFullBodyProportionPosition(0.5, imgYToGlV(0.235), planeW, planeH);
    const skirtHem = evalFullBodyProportionPosition(0.5, imgYToGlV(0.575), planeW, planeH);
    const feet = evalFullBodyProportionPosition(0.5, imgYToGlV(0.981), planeW, planeH);

    // Isotropic 1:1 head scaling: dx / du ratio matches dy / dv ratio across head
    const headEdge = evalFullBodyProportionPosition(0.6, imgYToGlV(0.16), planeW, planeH);
    const dxNorm = (headEdge.x - headTop.x) / (0.1 * planeW);
    const dyNorm = (headTop.y - chin.y) / (0.15 * planeH);
    expect(dxNorm).toBeCloseTo(0.9, 3);
    expect(dyNorm).toBeCloseTo(0.9, 3);

    const totalH = headTop.y - feet.y;
    const headH = headTop.y - chin.y;
    const legH = skirtHem.y - feet.y;
    expect(totalH / headH).toBeGreaterThanOrEqual(7.0);
    expect(legH / totalH).toBeGreaterThanOrEqual(0.5);

    // Strictly monotonic Y across glV in [0..1]
    let prevY = -Infinity;
    for (let i = 0; i <= 50; i++) {
      const y = evalFullBodyProportionPosition(0.5, i / 50, planeW, planeH).y;
      expect(y).toBeGreaterThan(prevY);
      prevY = y;
    }
  });
});

describe('JigglePhysicsSystem', () => {
  it('stays bounded across huge/NaN dt, responds in-phase to triggerBounce, and settles at rest', () => {
    const sys = new JigglePhysicsSystem();
    const params = { ...createDefaultParameters(), excitement: 0.95 };

    sys.triggerBounce(1.5);
    const outKick = sys.update(0.032, params);
    expect(Number.isFinite(outKick.leftY)).toBe(true);
    expect(Number.isFinite(outKick.rightY)).toBe(true);
    expect(outKick.leftY).toBeGreaterThan(0.04);
    expect(outKick.rightY).toBeGreaterThan(0.04);
    expect(outKick.torsoBounce).toBeGreaterThan(0.03);

    const outSpike = sys.update(Number.NaN, { ...params, headPitch: 0.8, headY: -0.5 });
    const outHugeDt = sys.update(2.0, params);
    for (const v of [
      outSpike.leftX,
      outSpike.leftY,
      outHugeDt.leftX,
      outHugeDt.leftY,
      outHugeDt.rightX,
      outHugeDt.rightY,
      outHugeDt.torsoBounce,
    ]) {
      expect(Number.isFinite(v)).toBe(true);
      expect(Math.abs(v)).toBeLessThanOrEqual(1);
    }

    const zeroParams = { ...createDefaultParameters(), excitement: 0 };
    for (let i = 0; i < 240; i++) {
      sys.update(1 / 60, zeroParams);
    }
    const settled = sys.update(1 / 60, zeroParams);
    expect(Math.abs(settled.leftY)).toBeLessThan(0.015);
    expect(Math.abs(settled.rightY)).toBeLessThan(0.015);
    expect(Math.abs(settled.torsoBounce)).toBeLessThan(0.015);
  });

  it('produces shared-sign lateral sway and gentle opposite-phase vertical tilt from turns', () => {
    const sys = new JigglePhysicsSystem();
    const rest = { ...createDefaultParameters(), excitement: 0 };
    sys.update(1 / 60, rest);

    const turnOut = sys.update(1 / 60, { ...rest, headYaw: 0.35, headRoll: 0.25 });
    expect(turnOut.leftX * turnOut.rightX).toBeGreaterThanOrEqual(0);
    expect(turnOut.leftY * turnOut.rightY).toBeLessThan(0);
  });

  it('stays still during calm idle even at high excitement and only bounces on real movement', () => {
    const sys = new JigglePhysicsSystem();
    const idle = new IdleController();
    const idleOpts = { webcamActive: false, mouseGazeActive: false, micActive: false, demoTalk: false };

    const p0 = { ...createDefaultParameters(), excitement: 0.95 };
    idle.update(1 / 60, p0, idleOpts);
    let lastOut = sys.update(1 / 60, p0);
    let maxIdleMag = 0;
    for (let i = 0; i < 180; i++) {
      const p = { ...createDefaultParameters(), excitement: 0.95 };
      idle.update(1 / 60, p, idleOpts);
      lastOut = sys.update(1 / 60, p);
      maxIdleMag = Math.max(
        maxIdleMag,
        Math.abs(lastOut.leftY),
        Math.abs(lastOut.rightY),
        Math.abs(lastOut.torsoBounce)
      );
    }
    expect(maxIdleMag).toBeLessThan(0.005);

    // Deliberate brisk head nod drives crisp bounce, then settles back down
    let nodOut = lastOut;
    for (let i = 0; i < 6; i++) {
      nodOut = sys.update(1 / 60, {
        ...createDefaultParameters(),
        excitement: 0.95,
        headPitch: -0.22 * ((i + 1) / 6),
      });
    }
    expect(Math.abs(nodOut.leftY)).toBeGreaterThan(0.04);

    for (let i = 0; i < 240; i++) {
      lastOut = sys.update(1 / 60, { ...createDefaultParameters(), excitement: 0.95 });
    }
    expect(Math.abs(lastOut.leftY)).toBeLessThan(0.01);
    expect(Math.abs(lastOut.torsoBounce)).toBeLessThan(0.01);
  });
});

describe('PoseController & Expanded Expressions', () => {
  it('transitions smoothly between poses and supports rapid mid-transition re-targeting', () => {
    const ctrl = new PoseController();
    const params = createDefaultParameters();

    expect(ctrl.getActivePose()).toBe('idle');
    expect(ctrl.setPose('peace')).toBe(true);
    expect(ctrl.getActivePose()).toBe('peace');

    const s1 = ctrl.update(0.12, params);
    expect(s1.fromPose).toBe('idle');
    expect(s1.toPose).toBe('peace');
    expect(s1.mix).toBeGreaterThan(0);
    expect(s1.mix).toBeLessThan(1);
    expect(s1.transitionGlow).toBeGreaterThan(0);

    // Mid-transition switch
    ctrl.setPose('wave');
    expect(ctrl.getActivePose()).toBe('wave');
    let settled = ctrl.update(0.016, createDefaultParameters());
    for (let i = 0; i < 30; i++) {
      settled = ctrl.update(1 / 60, createDefaultParameters());
    }
    expect(settled.mix).toBeCloseTo(1, 5);
    expect(settled.transitionGlow).toBeCloseTo(0, 5);
  });

  it('resolves sided pose texture keys and switches smoothly between right, left, and both hand variants', () => {
    expect(resolvePoseTextureKey('idle', 'both')).toBe('idle');
    expect(resolvePoseTextureKey('wave', 'right')).toBe('wave');
    expect(resolvePoseTextureKey('wave', 'left')).toBe('wave_left');
    expect(resolvePoseTextureKey('wave', 'both')).toBe('wave_both');
    expect(resolvePoseTextureKey('peace', 'left')).toBe('peace_left');
    expect(resolvePoseTextureKey('peace', 'both')).toBe('peace_both');
    expect(resolvePoseTextureKey('thumbsup', 'right')).toBe('thumbsup');
    expect(resolvePoseTextureKey('thumbsup', 'left')).toBe('thumbsup_left');
    expect(resolvePoseTextureKey('thumbsup', 'both')).toBe('thumbsup_both');
    expect(resolvePoseTextureKey('thinking', 'left')).toBe('thinking_left');
    expect(resolvePoseTextureKey('thinking', 'both')).toBe('thinking_both');
    expect(resolvePoseTextureKey('flirty', 'left')).toBe('flirty_left');
    expect(resolvePoseTextureKey('flirty', 'both')).toBe('flirty_both');
    expect(resolvePoseTextureKey('fierce', 'left')).toBe('fierce_left');
    expect(resolvePoseTextureKey('fierce', 'both')).toBe('fierce_both');
    expect(resolvePoseTextureKey('shy', 'left')).toBe('shy_left');
    expect(resolvePoseTextureKey('shy', 'both')).toBe('shy_both');

    const ctrl = new PoseController();
    expect(ctrl.setPose('wave', 'right')).toBe(true);
    let rightParams = createDefaultParameters();
    for (let i = 0; i < 20; i++) {
      rightParams = createDefaultParameters();
      ctrl.update(1 / 60, rightParams);
    }

    // Switching the same pose from right hand to left hand creates a new transition & mirrors lean
    expect(ctrl.setPose('wave', 'left')).toBe(true);
    expect(ctrl.getActiveHandSide()).toBe('left');
    let leftState = ctrl.update(0.05, createDefaultParameters());
    expect(leftState.fromKey).toBe('wave');
    expect(leftState.toKey).toBe('wave_left');

    let leftParams = createDefaultParameters();
    for (let i = 0; i < 25; i++) {
      leftParams = createDefaultParameters();
      leftState = ctrl.update(1 / 60, leftParams);
    }
    expect(leftState.handSide).toBe('left');
    expect(Math.sign(leftParams.bodyYaw)).toBe(-Math.sign(rightParams.bodyYaw));

    // Cycling left -> both switches seamlessly to wave_both with balanced symmetric lean
    expect(ctrl.setPose('wave', 'both')).toBe(true);
    expect(ctrl.getActiveHandSide()).toBe('both');
    const bothState = ctrl.update(0.05, createDefaultParameters());
    expect(bothState.fromKey).toBe('wave_left');
    expect(bothState.toKey).toBe('wave_both');
  });

  it('maps wink and heart expressions smoothly and defines EXPRESSION_TO_POSE mappings', () => {
    const ctrl = new ExpressionController();
    ctrl.setExpression('wink');
    let p = createDefaultParameters();
    for (let i = 0; i < 40; i++) {
      const next = createDefaultParameters();
      ctrl.update(1 / 60, next, false);
      p = next;
    }
    expect(p.winkLeft).toBeGreaterThan(0.8);

    ctrl.setExpression('heart');
    for (let i = 0; i < 40; i++) {
      const next = createDefaultParameters();
      ctrl.update(1 / 60, next, false);
      p = next;
    }
    expect(p.heartEyes).toBeGreaterThan(0.8);
    expect(EXPRESSION_TO_POSE.happy).toBe('peace');
    expect(EXPRESSION_TO_POSE.wink).toBe('flirty');
    expect(EXPRESSION_TO_POSE.angry).toBe('fierce');
  });
});

describe('FaceTracker helpers', () => {
  it('rejects Vite HTML SPA fallback responses and accepts real ZIP .task archives', () => {
    const htmlBytes = new TextEncoder().encode('<!doctype html><html><body>SPA</body></html>');
    expect(isValidTaskArchive(htmlBytes, 'text/html')).toBe(false);
    expect(isValidTaskArchive(htmlBytes, null)).toBe(false);
    expect(isValidTaskArchive(new Uint8Array([0x50, 0x4b]), 'application/octet-stream')).toBe(false);

    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    expect(isValidTaskArchive(zipBytes, 'application/octet-stream')).toBe(true);
    expect(isValidTaskArchive(zipBytes, 'text/html')).toBe(false);
  });

  it('detects hand proximity to chin for Thinking while rejecting distant or high-forehead hands', () => {
    const makeHand = (mirroredX: number, y: number) =>
      Array.from({ length: 21 }, () => ({ x: 1 - mirroredX, y }));

    // Chin at mirrored (0.50, 0.56), faceHeight = 0.24
    expect(detectHandNearChin(makeHand(0.51, 0.55), 0.5, 0.56, 0.24, true)).toBe(true);
    expect(detectHandNearChin(makeHand(0.42, 0.53), 0.5, 0.56, 0.24, true)).toBe(true);
    // Far aside (waving) or high above forehead -> false
    expect(detectHandNearChin(makeHand(0.78, 0.50), 0.5, 0.56, 0.24, true)).toBe(false);
    expect(detectHandNearChin(makeHand(0.50, 0.22), 0.5, 0.56, 0.24, true)).toBe(false);
  });
});

describe('CameraPoseClassifier', () => {
  const neutralFace: CameraFaceCueInput = {
    blinkLeft: 0,
    blinkRight: 0,
    browFurrow: 0,
    browInnerUp: 0,
    mouthSmile: 0.1,
    headPitch: 0,
    headRoll: 0,
  };

  it('maps hand gestures cleanly and enforces minimum confidence', () => {
    expect(mapGestureToPose('Open_Palm', 0.85)?.pose).toBe('wave');
    expect(mapGestureToPose('Victory', 0.8)?.pose).toBe('peace');
    expect(mapGestureToPose('Thumb_Up', 0.75)?.pose).toBe('thumbsup');
    expect(mapGestureToPose('Hand_On_Chin', 0.92)?.pose).toBe('thinking');
    expect(mapGestureToPose('Pointing_Up', 0.8)?.pose).toBe('thinking');
    expect(mapGestureToPose('ILoveYou', 0.9)?.pose).toBe('flirty');
    expect(mapGestureToPose('Closed_Fist', 0.72)?.pose).toBe('fierce');
    expect(mapGestureToPose('Thumb_Down', 0.7)?.pose).toBe('shy');
    expect(mapGestureToPose('Victory', 0.35)).toBeNull();
    expect(mapGestureToPose('None', 0.99)).toBeNull();
  });

  it('triggers poses with debounce, prioritizes hand gestures, and rejects brief transition glitches', () => {
    const clf = new CameraPoseClassifier();

    // Brief 60ms glitch should not trigger a pose
    clf.update(0.03, [{ name: 'Victory', score: 0.9 }], neutralFace);
    const glitch = clf.update(0.03, [{ name: 'Victory', score: 0.9 }], neutralFace);
    expect(glitch.triggeredPose).toBeNull();

    // Returning to neutral resets candidate hold
    clf.update(0.05, [], neutralFace);

    // Holding Victory >= 0.18s triggers peace reliably (even if face disagrees)
    const furiousFace: CameraFaceCueInput = { ...neutralFace, browFurrow: 0.85 };
    clf.update(0.1, [{ name: 'Victory', score: 0.88 }], furiousFace);
    const triggered = clf.update(0.1, [{ name: 'Victory', score: 0.88 }], furiousFace);
    expect(triggered.triggeredPose).toBe('peace');
    expect(triggered.source).toBe('gesture');

    // Wait past active lock, then raising 2 open-palm hands switches to wave (both)
    clf.update(0.25, [{ name: 'Victory', score: 0.88 }], furiousFace);
    let bothWavePose: string | null = null;
    let bothWaveSide: string | null = null;
    for (let i = 0; i < 6; i++) {
      const step = clf.update(
        0.05,
        [
          { name: 'Open_Palm', score: 0.8, handSide: 'left' },
          { name: 'Open_Palm', score: 0.8, handSide: 'right' },
        ],
        neutralFace,
        2
      );
      if (step.triggeredPose) {
        bothWavePose = step.triggeredPose;
        bothWaveSide = step.triggeredHandSide;
      }
    }
    expect(bothWavePose).toBe('wave');
    expect(bothWaveSide).toBe('both');

    // Unclassified 1-hand fallback from idle ignores brief < 0.45s holds, then falls back to wave on matching side
    const blurClf = new CameraPoseClassifier();
    blurClf.update(0.1, [{ name: 'None', score: 0.9 }], neutralFace, 1, 'left');
    const tooBrief = blurClf.update(0.1, [{ name: 'None', score: 0.9 }], neutralFace, 1, 'left');
    expect(tooBrief.triggeredPose).toBeNull();

    let blurWave = tooBrief;
    for (let i = 0; i < 4; i++) {
      const step = blurClf.update(0.1, [{ name: 'None', score: 0.9 }], neutralFace, 1, 'left');
      if (step.triggeredPose) blurWave = step;
    }
    expect(blurWave.triggeredPose).toBe('wave');
    expect(blurWave.triggeredHandSide).toBe('left');
    expect(blurWave.activeLabel).toContain('Left');
  });

  it('ignores brief Open_Palm flashes and unclassified None transitions when switching between Thumb_Up and Thumb_Down', () => {
    const clf = new CameraPoseClassifier();

    // Raising hand with brief 'None' (0.2s) then forming Thumb_Up triggers thumbsup directly without flashing wave
    for (let i = 0; i < 4; i++) {
      const prep = clf.update(0.05, [{ name: 'None', score: 0.85 }], neutralFace, 1, 'right');
      expect(prep.triggeredPose).toBeNull();
    }
    let upTriggered: string | null = null;
    for (let i = 0; i < 5; i++) {
      const step = clf.update(0.05, [{ name: 'Thumb_Up', score: 0.88 }], neutralFace, 1, 'right');
      expect(step.triggeredPose).not.toBe('wave');
      if (step.triggeredPose) upTriggered = step.triggeredPose;
    }
    expect(upTriggered).toBe('thumbsup');

    // Past active lock while rotating wrist from Thumb_Up -> Thumb_Down:
    // 0.25s of 'None' + a 0.10s accidental Open_Palm flash must NEVER trigger wave
    for (let i = 0; i < 5; i++) {
      const turnNone = clf.update(0.05, [{ name: 'None', score: 0.9 }], neutralFace, 1, 'right');
      expect(turnNone.triggeredPose).toBeNull();
    }
    for (let i = 0; i < 2; i++) {
      const palmFlash = clf.update(0.05, [{ name: 'Open_Palm', score: 0.72 }], neutralFace, 1, 'right');
      expect(palmFlash.triggeredPose).toBeNull();
    }

    // Settling on Thumb_Down transitions straight from thumbsup -> shy
    let downTriggered: string | null = null;
    for (let i = 0; i < 5; i++) {
      const step = clf.update(0.05, [{ name: 'Thumb_Down', score: 0.88 }], neutralFace, 1, 'right');
      expect(step.triggeredPose).not.toBe('wave');
      if (step.triggeredPose) downTriggered = step.triggeredPose;
    }
    expect(downTriggered).toBe('shy');

    // While actively waving (explicit Open_Palm), brief 'None' motion-blur still preserves wave continuity
    let waveTriggered: string | null = null;
    for (let i = 0; i < 6; i++) {
      const step = clf.update(0.05, [{ name: 'Open_Palm', score: 0.9 }], neutralFace, 1, 'left');
      if (step.triggeredPose) waveTriggered = step.triggeredPose;
    }
    expect(waveTriggered).toBe('wave');
    for (let i = 0; i < 6; i++) {
      const blurHold = clf.update(0.08, [{ name: 'None', score: 0.85 }], neutralFace, 1, 'left');
      expect(blurHold.triggeredPose).toBeNull();
      expect(blurHold.activePose).toBe('wave');
    }
  });

  it('detects left, right, and both hands across peace, thumbsup, thinking, fierce, shy, flirty, and wave', () => {
    const clf = new CameraPoseClassifier();

    // Right Victory -> peace right (>= 0.18s)
    clf.update(0.1, [{ name: 'Victory', score: 0.9, handSide: 'right' }], neutralFace, 1, 'right');
    const rightPeace = clf.update(
      0.1,
      [{ name: 'Victory', score: 0.9, handSide: 'right' }],
      neutralFace,
      1,
      'right'
    );
    expect(rightPeace.triggeredPose).toBe('peace');
    expect(rightPeace.triggeredHandSide).toBe('right');

    // Swap to Left Victory -> triggers peace left
    clf.update(0.25, [{ name: 'Victory', score: 0.9, handSide: 'right' }], neutralFace, 1, 'right');
    clf.update(0.1, [{ name: 'Victory', score: 0.9, handSide: 'left' }], neutralFace, 1, 'left');
    const leftPeace = clf.update(
      0.1,
      [{ name: 'Victory', score: 0.9, handSide: 'left' }],
      neutralFace,
      1,
      'left'
    );
    expect(leftPeace.triggeredPose).toBe('peace');
    expect(leftPeace.triggeredHandSide).toBe('left');
    expect(leftPeace.activeLabel).toBe('✌️ Left Peace');

    // Both Victory hands -> triggers peace both
    clf.update(0.25, [{ name: 'Victory', score: 0.9, handSide: 'left' }], neutralFace, 1, 'left');
    clf.update(
      0.1,
      [
        { name: 'Victory', score: 0.9, handSide: 'left' },
        { name: 'Victory', score: 0.9, handSide: 'right' },
      ],
      neutralFace,
      2
    );
    const bothPeace = clf.update(
      0.1,
      [
        { name: 'Victory', score: 0.9, handSide: 'left' },
        { name: 'Victory', score: 0.9, handSide: 'right' },
      ],
      neutralFace,
      2
    );
    expect(bothPeace.triggeredPose).toBe('peace');
    expect(bothPeace.triggeredHandSide).toBe('both');
    expect(bothPeace.activeLabel).toBe('✌️ Both Peace');

    // Two Hand_On_Chin hands -> triggers thinking both
    clf.update(0.25, [{ name: 'Victory', score: 0.9, handSide: 'left' }], neutralFace, 2);
    clf.update(
      0.1,
      [
        { name: 'Hand_On_Chin', score: 0.92, handSide: 'left' },
        { name: 'Hand_On_Chin', score: 0.92, handSide: 'right' },
      ],
      neutralFace,
      2
    );
    const bothThinking = clf.update(
      0.1,
      [
        { name: 'Hand_On_Chin', score: 0.92, handSide: 'left' },
        { name: 'Hand_On_Chin', score: 0.92, handSide: 'right' },
      ],
      neutralFace,
      2
    );
    expect(bothThinking.triggeredPose).toBe('thinking');
    expect(bothThinking.triggeredHandSide).toBe('both');
    expect(bothThinking.activeLabel).toBe('🤔 Both Thinking');

    // Left Thumb_Up -> thumbsup left
    clf.update(0.25, [{ name: 'Hand_On_Chin', score: 0.9, handSide: 'left' }], neutralFace, 1, 'left');
    clf.update(0.1, [{ name: 'Thumb_Up', score: 0.9, handSide: 'left' }], neutralFace, 1, 'left');
    const leftThumbs = clf.update(
      0.1,
      [{ name: 'Thumb_Up', score: 0.9, handSide: 'left' }],
      neutralFace,
      1,
      'left'
    );
    expect(leftThumbs.triggeredPose).toBe('thumbsup');
    expect(leftThumbs.triggeredHandSide).toBe('left');
    expect(leftThumbs.activeLabel).toBe('👍 Left Thumbs Up');
  });

  it('detects facial cues as fallback when no hand gesture is shown', () => {
    expect(mapFaceCueToPose({ ...neutralFace, blinkLeft: 0.85, blinkRight: 0.08 })?.pose).toBe('flirty');
    expect(mapFaceCueToPose({ ...neutralFace, browFurrow: 0.72 })?.pose).toBe('fierce');
    expect(mapFaceCueToPose({ ...neutralFace, headPitch: -0.22, headRoll: 0.2 })?.pose).toBe('shy');
    expect(mapFaceCueToPose({ ...neutralFace, mouthSmile: 0.78 })?.pose).toBe('peace');

    const clf = new CameraPoseClassifier();
    let fired = null as string | null;
    for (let i = 0; i < 6; i++) {
      const step = clf.update(0.07, [], { ...neutralFace, blinkLeft: 0.9, blinkRight: 0.05 });
      if (step.triggeredPose) fired = step.triggeredPose;
    }
    expect(fired).toBe('flirty');
  });

  it('returns camera-triggered poses to idle after neutral hold without overriding manual poses', () => {
    const clf = new CameraPoseClassifier();

    // Trigger wave via hand gesture (>= 0.18s)
    clf.update(0.1, [{ name: 'Open_Palm', score: 0.92 }], neutralFace, 1);
    const wave = clf.update(0.1, [{ name: 'Open_Palm', score: 0.92 }], neutralFace, 1);
    expect(wave.triggeredPose).toBe('wave');

    // Hold neutral past 0.65s gesture return -> returns to idle promptly
    let returnPose: string | null = null;
    for (let i = 0; i < 10; i++) {
      const step = clf.update(0.1, [], neutralFace, 0);
      if (step.triggeredPose) returnPose = step.triggeredPose;
    }
    expect(returnPose).toBe('idle');

    // Manual selection stops neutral hold from returning to idle
    clf.notifyManualPose();
    for (let i = 0; i < 30; i++) {
      const step = clf.update(0.1, [], neutralFace);
      expect(step.triggeredPose).toBeNull();
    }
  });
});

describe('BodyMotionController', () => {
  it('morphs smoothly into dedicated jump pose with natural crouch flex, zero sideways knee kinks, and zero arm squishing', () => {
    const ctrl = new BodyMotionController();
    const base = createDefaultParameters();

    ctrl.triggerJump(1.0);
    let anticipationBend = 0;
    let maxAnticipationHip = 0;
    let minPelvisDrop = 0;
    let peakY = 0;
    let maxAirPhase = 0;
    let maxJumpPoseMix = 0;
    let maxAirKneeAngle = 0;
    let maxHairMag = 0;
    let landedImpact = 0;
    let landingPulseAfter = 0;
    let landingKneeBend = 0;
    let maxCrouchBootTilt = 0;

    for (let i = 0; i < 65; i++) {
      const out = ctrl.update(1 / 60, base);
      // Zero uniform squishing and zero shoulder/arm lift squishing on every frame
      expect(out.squashX).toBe(1);
      expect(out.squashY).toBe(1);
      expect(out.armLift).toBe(0);

      if (!out.airborne && out.landedIntensity === 0 && landedImpact === 0) {
        maxCrouchBootTilt = Math.max(
          maxCrouchBootTilt,
          Math.abs(out.leftHipAngle + out.leftKneeAngle + out.leftAnkleAngle),
          Math.abs(out.rightHipAngle + out.rightKneeAngle + out.rightAnkleAngle)
        );
        maxAnticipationHip = Math.max(
          maxAnticipationHip,
          Math.abs(out.leftHipAngle),
          Math.abs(out.rightHipAngle)
        );
        anticipationBend = Math.max(anticipationBend, out.kneeBend);
        minPelvisDrop = Math.min(minPelvisDrop, out.pelvisDropRatio);
      }
      if (out.airborne) {
        peakY = Math.max(peakY, out.jumpY);
        maxAirPhase = Math.max(maxAirPhase, out.airPhase);
        maxJumpPoseMix = Math.max(maxJumpPoseMix, out.jumpPoseMix);
        maxAirKneeAngle = Math.max(
          maxAirKneeAngle,
          Math.abs(out.leftKneeAngle),
          Math.abs(out.rightKneeAngle)
        );
        maxHairMag = Math.max(maxHairMag, Math.abs(out.hairFloat));
      }
      if (out.landedIntensity > 0) {
        landedImpact = out.landedIntensity;
        landingPulseAfter = out.landingPulse;
      }
      if (landedImpact > 0) {
        landingKneeBend = Math.max(landingKneeBend, out.kneeBend);
        minPelvisDrop = Math.min(minPelvisDrop, out.pelvisDropRatio);
      }
    }

    expect(anticipationBend).toBeGreaterThan(0.2);
    expect(maxAnticipationHip).toBeLessThanOrEqual(0.16);
    expect(minPelvisDrop).toBeLessThan(-0.015);
    expect(maxCrouchBootTilt).toBeLessThan(0.02);
    expect(peakY).toBeGreaterThan(0.30);
    expect(maxAirPhase).toBeGreaterThan(0.5);
    expect(maxJumpPoseMix).toBeGreaterThan(0.85);
    expect(maxAirKneeAngle).toBeLessThanOrEqual(0.15);
    expect(maxHairMag).toBeGreaterThan(0.1);
    expect(landedImpact).toBeGreaterThan(0.4);
    expect(landingPulseAfter).toBeGreaterThan(0.8);
    expect(landingKneeBend).toBeGreaterThan(0.15);

    // Settle back down cleanly after landing
    for (let i = 0; i < 60; i++) {
      ctrl.update(1 / 60, base);
    }
    const settled = ctrl.update(1 / 60, base);
    expect(settled.airborne).toBe(false);
    expect(settled.jumpY).toBe(0);
    expect(settled.jumpPoseMix).toBeLessThan(0.02);
    expect(settled.kneeBend).toBeLessThan(0.02);
    expect(Math.abs(settled.pelvisDropRatio)).toBeLessThan(0.002);
    expect(Math.abs(settled.leftHipAngle)).toBeLessThan(0.01);
    expect(Math.abs(settled.leftKneeAngle)).toBeLessThan(0.01);
    expect(Math.abs(settled.leftAnkleAngle)).toBeLessThan(0.01);
    expect(Math.abs(settled.rightHipAngle)).toBeLessThan(0.01);
    expect(Math.abs(settled.rightKneeAngle)).toBeLessThan(0.01);
    expect(Math.abs(settled.rightAnkleAngle)).toBeLessThan(0.01);
    expect(settled.squashY).toBe(1);
  });

  it('detects rapid upward webcam jumps while ignoring slow posture drift', () => {
    const ctrl = new BodyMotionController();
    const base = createDefaultParameters();

    // Slow drift upward should not trigger jump
    for (let i = 1; i <= 25; i++) {
      const out = ctrl.update(0.05, { ...base, stageY: (i / 25) * 0.25 });
      expect(out.airborne).toBe(false);
    }

    // Sudden upward jump spike launches airborne immediately
    const fresh = new BodyMotionController();
    fresh.update(0.016, base);
    const jumpFrame = fresh.update(0.016, { ...base, stageY: 0.35 });
    expect(jumpFrame.airborne).toBe(true);
    expect(jumpFrame.motionLabel).toBe('Airborne ↑');
  });

  it('handles horizontal strafing, articulated crouch knee-bend, lean-in zoom, disable reset, and NaN dt safely', () => {
    const ctrl = new BodyMotionController();
    const base = createDefaultParameters();

    // Strafe right + lean in
    let moveOut = ctrl.update(1 / 60, base);
    for (let i = 0; i < 30; i++) {
      moveOut = ctrl.update(1 / 60, { ...base, stageX: 0.8, proximityZ: 0.7 });
    }
    expect(moveOut.posX).toBeGreaterThan(0.7);
    expect(moveOut.bankRoll).toBeLessThan(0);
    expect(moveOut.depthZoom).toBeGreaterThan(0.45);

    // Articulated crouch (knee bend without squishing)
    let crouchOut = moveOut;
    for (let i = 0; i < 30; i++) {
      crouchOut = ctrl.update(1 / 60, { ...base, stageY: -0.75 });
    }
    expect(crouchOut.kneeBend).toBeGreaterThan(0.2);
    expect(crouchOut.squashY).toBe(1);
    expect(crouchOut.motionLabel).toBe('Crouching');

    // NaN/huge dt safety
    const weird = ctrl.update(Number.NaN, {
      ...base,
      stageX: Number.NaN,
      stageY: 99,
      proximityZ: -99,
    });
    expect(Number.isFinite(weird.posX)).toBe(true);
    expect(Number.isFinite(weird.kneeBend)).toBe(true);
    expect(Number.isFinite(weird.depthZoom)).toBe(true);

    // Disable stageMotion cleanly returns posX, kneeBend, depthZoom toward 0
    ctrl.setEnabled(false);
    let offOut = weird;
    for (let i = 0; i < 90; i++) {
      offOut = ctrl.update(1 / 60, { ...base, stageX: 0.9, stageY: -0.9, proximityZ: 0.9 });
    }
    expect(Math.abs(offOut.posX)).toBeLessThan(0.01);
    expect(Math.abs(offOut.kneeBend)).toBeLessThan(0.01);
    expect(Math.abs(offOut.depthZoom)).toBeLessThan(0.01);
  });
});

describe('resolveAppAssetUrl', () => {
  it('resolves subpath GitHub Pages URLs and root dev URLs cleanly with query params', () => {
    expect(
      resolveAppAssetUrl('avatar/rig-config.json', './', 'https://eccentrikit.github.io/live-avatar/?obs=1&bg=transparent')
    ).toBe('https://eccentrikit.github.io/live-avatar/avatar/rig-config.json');

    expect(
      resolveAppAssetUrl('/mediapipe/wasm', './', 'https://eccentrikit.github.io/live-avatar/')
    ).toBe('https://eccentrikit.github.io/live-avatar/mediapipe/wasm');

    expect(
      resolveAppAssetUrl('avatar/pose_idle.png', '/', 'http://127.0.0.1:5173/')
    ).toBe('http://127.0.0.1:5173/avatar/pose_idle.png');
  });
});

describe('EyeBlinkCalibrator', () => {
  it('reads narrower/monolid resting eyes and wide resting eyes equally as 100% open at rest', () => {
    const narrow = new EyeBlinkCalibrator();
    let narrowOut = narrow.update(1 / 30, {
      rawBlinkLeft: 0.42,
      rawBlinkRight: 0.40,
      rawSquint: 0.34,
      headPitch: 0,
    });
    for (let i = 0; i < 15; i++) {
      narrowOut = narrow.update(1 / 30, {
        rawBlinkLeft: 0.42,
        rawBlinkRight: 0.40,
        rawSquint: 0.34,
        headPitch: 0,
      });
    }
    expect(narrowOut.blinkLeft).toBe(0);
    expect(narrowOut.blinkRight).toBe(0);
    expect(narrowOut.eyeSquint).toBe(0);

    // Real intentional blink closes cleanly even from higher resting baseline
    const closed = narrow.update(1 / 30, {
      rawBlinkLeft: 0.88,
      rawBlinkRight: 0.86,
      rawSquint: 0.45,
      headPitch: 0,
    });
    expect(closed.blinkLeft).toBeGreaterThan(0.85);
    expect(closed.blinkRight).toBeGreaterThan(0.85);
  });

  it('prevents false blinks when glancing downward and supports asymmetric winks & manual calibration', () => {
    const cal = new EyeBlinkCalibrator();
    cal.calibrate(0.32, 0.31, 0.25);

    // Looking down slightly lifts raw ARKit eyeBlink scores without intending a blink
    const lookingDown = cal.update(1 / 30, {
      rawBlinkLeft: 0.48,
      rawBlinkRight: 0.47,
      rawSquint: 0.35,
      headPitch: -0.25,
    });
    expect(lookingDown.blinkLeft).toBe(0);
    expect(lookingDown.blinkRight).toBe(0);

    // Real left-eye wink stays asymmetric
    const wink = cal.update(1 / 30, {
      rawBlinkLeft: 0.85,
      rawBlinkRight: 0.32,
      rawSquint: 0.35,
      headPitch: 0,
    });
    expect(wink.blinkLeft).toBeGreaterThan(0.8);
    expect(wink.blinkRight).toBe(0);
  });
});
