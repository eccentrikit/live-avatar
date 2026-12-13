import * as THREE from 'three';
import { AvatarParameters } from '../types/avatar';
import { damp } from './filters';

export type MotionStateLabel = 'Grounded' | 'Airborne ↑' | 'Crouching' | 'Moving' | 'Lean-In';

type JumpPhase = 'grounded' | 'anticipation' | 'airborne';

export interface BodyMotionOutput {
  posX: number;
  jumpY: number;
  crouchY: number;
  squashX: number;
  squashY: number;
  bankRoll: number;
  depthZoom: number;
  airborne: boolean;
  landedIntensity: number;
  landingPulse: number;
  motionLabel: MotionStateLabel;
  kneeBend: number;
  airPhase: number;
  armLift: number;
  hairFloat: number;
  jumpSide: number;
  jumpHeadPitch: number;
  jumpHeadRoll: number;
  pelvisDropRatio: number;
  leftHipAngle: number;
  leftKneeAngle: number;
  leftAnkleAngle: number;
  rightHipAngle: number;
  rightKneeAngle: number;
  rightAnkleAngle: number;
  jumpPoseMix: number;
}

const L1_RATIO = 0.425;
const L2_RATIO = 0.575;

/**
 * Pure kinetic stage-motion, articulated 4-phase zero-squish jump arc, and lean-in controller.
 */
export class BodyMotionController {
  private enabled = true;
  private range = 1.0;

  private posX = 0;
  private bankRoll = 0;
  private depthZoom = 0;

  private phase: JumpPhase = 'grounded';
  private anticipationTimer = 0;
  private pendingJumpIntensity = 1.0;
  private jumpY = 0;
  private jumpVelY = 0;
  private jumpCooldown = 0;
  private landingPulse = 0;
  private jumpSide = -1;

  private kneeBend = 0;
  private landingBendPos = 0;
  private landingBendVel = 0;
  private airPhase = 0;
  private armLift = 0;
  private hairFloat = 0;
  private jumpHeadPitch = 0;
  private jumpHeadRoll = 0;

  private pelvisDropRatio = 0;
  private leftHipAngle = 0;
  private leftKneeAngle = 0;
  private leftAnkleAngle = 0;
  private rightHipAngle = 0;
  private rightKneeAngle = 0;
  private rightAnkleAngle = 0;
  private jumpPoseMix = 0;

  private prevStageY = 0;
  private hasPrevStageY = false;

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setRange(range: number): void {
    const safe = Number.isFinite(range) ? range : 1.0;
    this.range = THREE.MathUtils.clamp(safe, 0.3, 1.6);
  }

  private launchNow(intensity: number): void {
    const safeIntensity = Number.isFinite(intensity)
      ? THREE.MathUtils.clamp(intensity, 0.35, 1.5)
      : 1.0;
    this.phase = 'airborne';
    this.anticipationTimer = 0;
    this.jumpVelY = THREE.MathUtils.clamp(
      3.15 * safeIntensity * Math.sqrt(this.range),
      2.6,
      3.9
    );
    this.hairFloat = -0.55;
    this.jumpCooldown = Math.max(this.jumpCooldown, 0.28);
  }

  public triggerJump(intensity = 1.0): void {
    if (
      this.phase === 'anticipation' ||
      (this.phase === 'airborne' && this.jumpY > 0.25 && this.jumpVelY > 0.5)
    ) {
      return;
    }
    const safeIntensity = Number.isFinite(intensity)
      ? THREE.MathUtils.clamp(intensity, 0.35, 1.5)
      : 1.0;
    this.jumpSide = -this.jumpSide;
    this.pendingJumpIntensity = safeIntensity;
    this.phase = 'anticipation';
    this.anticipationTimer = 0.095;
    this.jumpCooldown = Math.max(this.jumpCooldown, 0.25);
  }

  public update(
    rawDt: number,
    params: AvatarParameters,
    presetXScale = 1.0
  ): BodyMotionOutput {
    const dt = Math.max(1e-4, Math.min(0.05, Number.isFinite(rawDt) ? rawDt : 1 / 60));
    const xScale = Number.isFinite(presetXScale)
      ? THREE.MathUtils.clamp(presetXScale, 0.1, 1.5)
      : 1.0;

    const stageX = Number.isFinite(params.stageX)
      ? THREE.MathUtils.clamp(params.stageX, -1, 1)
      : 0;
    const stageY = Number.isFinite(params.stageY)
      ? THREE.MathUtils.clamp(params.stageY, -1, 1)
      : 0;
    const proximityZ = Number.isFinite(params.proximityZ)
      ? THREE.MathUtils.clamp(params.proximityZ, -1, 1)
      : 0;

    if (!this.hasPrevStageY) {
      this.prevStageY = stageY;
      this.hasPrevStageY = true;
    }

    this.jumpCooldown = Math.max(0, this.jumpCooldown - dt);

    // 1. Webcam jump detection (skip anticipation since the user already bent knees on camera)
    const stageVelY = THREE.MathUtils.clamp((stageY - this.prevStageY) / dt, -15, 15);
    this.prevStageY = stageY;

    if (this.enabled && this.phase === 'grounded' && this.jumpCooldown <= 0) {
      if (stageY > 0.14 && stageVelY > 0.85) {
        this.jumpSide = -this.jumpSide;
        const autoIntensity = THREE.MathUtils.clamp(
          0.78 + stageVelY * 0.22 + stageY * 0.45,
          0.78,
          1.35
        );
        this.launchNow(autoIntensity);
        this.jumpCooldown = 0.42;
      }
    }

    // 2. Articulated 4-phase jump state machine
    let landedIntensity = 0;
    let targetAnticipationBend = 0;
    let targetAirPhase = 0;
    let targetHairFloat = 0;
    let targetHeadPitch = 0;
    let targetHeadRoll = 0;

    if (this.phase === 'anticipation') {
      this.anticipationTimer -= dt;
      targetAnticipationBend = 0.72;
      targetHeadPitch = -0.08;
      if (this.anticipationTimer <= 0) {
        this.launchNow(this.pendingJumpIntensity);
      }
    }

    if (this.phase === 'airborne') {
      this.jumpVelY -= 13.6 * dt;
      this.jumpY += this.jumpVelY * dt;

      if (this.jumpY > 0) {
        targetAirPhase = THREE.MathUtils.clamp(this.jumpY * 1.9, 0, 1);
        targetHairFloat = THREE.MathUtils.clamp(-this.jumpVelY * 0.16 + 0.38, -0.75, 1.0);
        targetHeadPitch = THREE.MathUtils.clamp(this.jumpVelY * 0.024, -0.06, 0.14);
        targetHeadRoll = this.jumpSide * 0.1 * targetAirPhase;
      } else {
        const impactVel = this.jumpVelY;
        this.jumpY = 0;
        this.jumpVelY = 0;
        this.jumpPoseMix = 0;
        this.phase = 'grounded';
        landedIntensity = THREE.MathUtils.clamp(Math.abs(impactVel) / 3.6, 0.5, 1.35);
        this.landingPulse = 1.0;
        this.landingBendVel = THREE.MathUtils.clamp(
          this.landingBendVel + landedIntensity * 6.5,
          -12,
          14
        );
        this.hairFloat = -0.35;
      }
    }

    // 3. Elastic knee-bend landing spring (smooth recovery to 0)
    const subDt = dt * 0.5;
    for (let i = 0; i < 2; i++) {
      const acc = -140 * this.landingBendPos - 13.5 * this.landingBendVel;
      this.landingBendVel = THREE.MathUtils.clamp(this.landingBendVel + acc * subDt, -14, 14);
      this.landingBendPos = THREE.MathUtils.clamp(
        this.landingBendPos + this.landingBendVel * subDt,
        -0.1,
        0.95
      );
    }

    // 4. Webcam crouch drives articulated knee bend (zero uniform squishing)
    const crouchKneeBend =
      this.enabled && this.phase === 'grounded' && stageY < -0.14
        ? THREE.MathUtils.clamp(-(stageY + 0.14) * 1.15 * this.range, 0, 0.85)
        : 0;
    const desiredKneeBend = THREE.MathUtils.clamp(
      Math.max(targetAnticipationBend, crouchKneeBend, this.landingBendPos),
      0,
      1
    );
    this.kneeBend = damp(
      this.kneeBend,
      desiredKneeBend,
      this.phase === 'anticipation' ? 28 : 18,
      dt
    );

    this.airPhase = damp(this.airPhase, targetAirPhase, this.phase === 'airborne' ? 16 : 18, dt);
    this.armLift = 0;
    this.hairFloat = damp(this.hairFloat, targetHairFloat, 11, dt);
    this.jumpHeadPitch = damp(this.jumpHeadPitch, targetHeadPitch, 14, dt);
    this.jumpHeadRoll = damp(this.jumpHeadRoll, targetHeadRoll, 12, dt);

    // 4b. 3-bone articulated leg joint kinematics (2-bone floor-locked IK crouch + airborne idol heel-kick)
    let targetPelvisDropRatio = 0;
    let targetLeftHip = 0;
    let targetLeftKnee = 0;
    let targetLeftAnkle = 0;
    let targetRightHip = 0;
    let targetRightKnee = 0;
    let targetRightAnkle = 0;

    if (this.phase === 'airborne' && this.jumpY > 0) {
      const apexFactor =
        THREE.MathUtils.clamp(this.jumpY * 3.1, 0, 1) *
        THREE.MathUtils.clamp(1.0 - Math.max(0, -this.jumpVelY - 1.5) * 0.35, 0, 1);
      // Gentle organic mid-air buoyancy sway on top of painted pose_jump legs (zero sideways knee kink)
      const swing = this.jumpSide * 0.055 * apexFactor;
      targetRightHip = swing * 0.6;
      targetRightKnee = swing * 0.8;
      targetRightAnkle = swing * 0.4;
      targetLeftHip = swing * 0.6;
      targetLeftKnee = swing * 0.8;
      targetLeftAnkle = swing * 0.4;
    } else {
      const theta1 = this.kneeBend * 0.14;
      const theta2 = Math.asin(
        THREE.MathUtils.clamp((L1_RATIO / L2_RATIO) * Math.sin(theta1), -0.92, 0.92)
      );
      targetPelvisDropRatio = -this.kneeBend * 0.055;
      targetLeftHip = -theta1;
      targetLeftKnee = theta1 + theta2;
      targetLeftAnkle = -theta2;
      targetRightHip = theta1;
      targetRightKnee = -(theta1 + theta2);
      targetRightAnkle = theta2;
    }

    let targetJumpPoseMix = 0;
    if (this.phase === 'airborne' && this.jumpY > 0.015) {
      const takeoffMix = THREE.MathUtils.clamp((this.jumpY - 0.01) / 0.07, 0, 1);
      const preLandMix =
        this.jumpVelY < -0.6
          ? THREE.MathUtils.clamp((this.jumpY - 0.06) / 0.11, 0, 1)
          : 1;
      targetJumpPoseMix = Math.min(takeoffMix, preLandMix);
    }
    this.jumpPoseMix =
      this.phase === 'grounded' && this.jumpPoseMix < 0.08
        ? 0
        : THREE.MathUtils.clamp(
            damp(this.jumpPoseMix, targetJumpPoseMix, this.phase === 'airborne' ? 42 : 55, dt),
            0,
            1
          );

    const legDamp = this.phase === 'airborne' ? 16 : 20;
    this.pelvisDropRatio = THREE.MathUtils.clamp(
      damp(this.pelvisDropRatio, targetPelvisDropRatio, legDamp, dt),
      -0.25,
      0.05
    );
    this.leftHipAngle = THREE.MathUtils.clamp(
      damp(this.leftHipAngle, targetLeftHip, legDamp, dt),
      -1.2,
      1.2
    );
    this.leftKneeAngle = THREE.MathUtils.clamp(
      damp(this.leftKneeAngle, targetLeftKnee, legDamp, dt),
      -1.5,
      1.5
    );
    this.leftAnkleAngle = THREE.MathUtils.clamp(
      damp(this.leftAnkleAngle, targetLeftAnkle, legDamp, dt),
      -1.0,
      1.0
    );
    this.rightHipAngle = THREE.MathUtils.clamp(
      damp(this.rightHipAngle, targetRightHip, legDamp, dt),
      -1.2,
      1.2
    );
    this.rightKneeAngle = THREE.MathUtils.clamp(
      damp(this.rightKneeAngle, targetRightKnee, legDamp, dt),
      -1.5,
      1.5
    );
    this.rightAnkleAngle = THREE.MathUtils.clamp(
      damp(this.rightAnkleAngle, targetRightAnkle, legDamp, dt),
      -1.0,
      1.0
    );

    // 5. Horizontal stage strafing + inertial banking + playful hop tilt
    const targetX = this.enabled
      ? THREE.MathUtils.clamp(stageX * 1.35 * this.range * xScale, -1.65, 1.65)
      : 0;
    const prevPosX = this.posX;
    this.posX = damp(this.posX, targetX, 11, dt);
    const vx = (this.posX - prevPosX) / dt;

    const hopTilt = this.jumpSide * 0.045 * this.airPhase;
    const targetBank =
      (this.enabled ? THREE.MathUtils.clamp(-vx * 0.032 - targetX * 0.014, -0.085, 0.085) : 0) +
      hopTilt;
    this.bankRoll = damp(this.bankRoll, targetBank, 12, dt);

    // 6. Lean-in / step-back depth zoom
    const targetZoom = this.enabled
      ? THREE.MathUtils.clamp(proximityZ * this.range, -0.85, 1.0)
      : 0;
    this.depthZoom = damp(this.depthZoom, targetZoom, 9, dt);

    this.landingPulse *= Math.exp(-4.8 * dt);

    const airborne = this.phase === 'airborne';
    let motionLabel: MotionStateLabel = 'Grounded';
    if (airborne || this.phase === 'anticipation') {
      motionLabel = 'Airborne ↑';
    } else if (crouchKneeBend > 0.12) {
      motionLabel = 'Crouching';
    } else if (Math.abs(vx) > 0.35 || Math.abs(this.posX) > 0.25) {
      motionLabel = 'Moving';
    } else if (this.depthZoom > 0.22) {
      motionLabel = 'Lean-In';
    }

    return {
      posX: this.posX,
      jumpY: this.jumpY,
      crouchY: 0,
      squashX: 1,
      squashY: 1,
      bankRoll: this.bankRoll,
      depthZoom: this.depthZoom,
      airborne,
      landedIntensity,
      landingPulse: this.landingPulse,
      motionLabel,
      kneeBend: this.kneeBend,
      airPhase: this.airPhase,
      armLift: this.armLift,
      hairFloat: this.hairFloat,
      jumpSide: this.jumpSide,
      jumpHeadPitch: this.jumpHeadPitch,
      jumpHeadRoll: this.jumpHeadRoll,
      pelvisDropRatio: this.pelvisDropRatio,
      leftHipAngle: this.leftHipAngle,
      leftKneeAngle: this.leftKneeAngle,
      leftAnkleAngle: this.leftAnkleAngle,
      rightHipAngle: this.rightHipAngle,
      rightKneeAngle: this.rightKneeAngle,
      rightAnkleAngle: this.rightAnkleAngle,
      jumpPoseMix: this.jumpPoseMix,
    };
  }
}
