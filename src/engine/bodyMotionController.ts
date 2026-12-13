import * as THREE from 'three';
import { AvatarParameters } from '../types/avatar';
import { damp } from './filters';

export type MotionStateLabel = 'Grounded' | 'Airborne ↑' | 'Crouching' | 'Moving' | 'Lean-In';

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
}

/**
 * Pure kinetic stage-motion, ballistic jump arc, squash-and-stretch, and lean-in controller.
 */
export class BodyMotionController {
  private enabled = true;
  private range = 1.0;

  private posX = 0;
  private crouchY = 0;
  private bankRoll = 0;
  private depthZoom = 0;

  private jumpY = 0;
  private jumpVelY = 0;
  private airborne = false;
  private jumpCooldown = 0;
  private landingPulse = 0;

  private squashPos = 0;
  private squashVel = 0;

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

  public triggerJump(intensity = 1.0): void {
    if (this.airborne && this.jumpY > 0.25 && this.jumpVelY > 0.5) {
      return;
    }
    const safeIntensity = Number.isFinite(intensity)
      ? THREE.MathUtils.clamp(intensity, 0.35, 1.5)
      : 1.0;
    this.jumpVelY = THREE.MathUtils.clamp(
      4.8 * safeIntensity * Math.sqrt(this.range),
      3.2,
      6.6
    );
    this.airborne = true;
    this.squashVel = THREE.MathUtils.clamp(this.squashVel + 3.2, -12, 12);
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

    // 1. Webcam jump detection (requires displacement + upward velocity so idle never triggers)
    const stageVelY = THREE.MathUtils.clamp((stageY - this.prevStageY) / dt, -15, 15);
    this.prevStageY = stageY;

    if (this.enabled && !this.airborne && this.jumpCooldown <= 0) {
      if (stageY > 0.14 && stageVelY > 0.85) {
        const autoIntensity = THREE.MathUtils.clamp(
          0.75 + stageVelY * 0.22 + stageY * 0.45,
          0.75,
          1.35
        );
        this.triggerJump(autoIntensity);
        this.jumpCooldown = 0.42;
      }
    }

    // 2. Ballistic jump arc & landing impact
    let landedIntensity = 0;
    let targetStretch = 0;
    if (this.airborne) {
      this.jumpVelY -= 16.5 * dt;
      this.jumpY += this.jumpVelY * dt;

      if (this.jumpY > 0) {
        targetStretch = THREE.MathUtils.clamp(this.jumpVelY * 0.015, -0.03, 0.07);
      } else {
        const impactVel = this.jumpVelY;
        this.jumpY = 0;
        this.jumpVelY = 0;
        this.airborne = false;
        landedIntensity = THREE.MathUtils.clamp(Math.abs(impactVel) / 5.2, 0.45, 1.35);
        this.landingPulse = 1.0;
        this.squashVel = THREE.MathUtils.clamp(
          this.squashVel - landedIntensity * 4.8,
          -14,
          14
        );
      }
    }

    // 3. Crouch / duck when grounded
    let targetCrouchY = 0;
    let crouchSquashTarget = 0;
    if (this.enabled && !this.airborne && stageY < -0.14) {
      targetCrouchY = THREE.MathUtils.clamp(
        (stageY + 0.14) * 0.42 * this.range,
        -0.32,
        0
      );
      crouchSquashTarget = THREE.MathUtils.clamp((stageY + 0.14) * 0.16, -0.09, 0);
    }
    this.crouchY = damp(this.crouchY, targetCrouchY, 12, dt);

    // 4. Horizontal stage strafing + inertial banking
    const targetX = this.enabled
      ? THREE.MathUtils.clamp(stageX * 1.35 * this.range * xScale, -1.65, 1.65)
      : 0;
    const prevPosX = this.posX;
    this.posX = damp(this.posX, targetX, 11, dt);
    const vx = (this.posX - prevPosX) / dt;

    const targetBank = this.enabled
      ? THREE.MathUtils.clamp(-vx * 0.032 - targetX * 0.014, -0.085, 0.085)
      : 0;
    this.bankRoll = damp(this.bankRoll, targetBank, 12, dt);

    // 5. Lean-in / step-back depth zoom
    const targetZoom = this.enabled
      ? THREE.MathUtils.clamp(proximityZ * this.range, -0.85, 1.0)
      : 0;
    this.depthZoom = damp(this.depthZoom, targetZoom, 9, dt);

    // 6. Volume-preserving squash-and-stretch spring
    const squashTarget = this.airborne
      ? targetStretch
      : this.enabled
        ? crouchSquashTarget
        : 0;
    const subDt = dt * 0.5;
    for (let i = 0; i < 2; i++) {
      const acc = -135 * (this.squashPos - squashTarget) - 12.5 * this.squashVel;
      this.squashVel = THREE.MathUtils.clamp(this.squashVel + acc * subDt, -14, 14);
      this.squashPos = THREE.MathUtils.clamp(this.squashPos + this.squashVel * subDt, -0.16, 0.14);
    }

    const squashY = THREE.MathUtils.clamp(1 + this.squashPos, 0.86, 1.12);
    const squashX = 1 / Math.sqrt(squashY);

    this.landingPulse *= Math.exp(-4.8 * dt);

    let motionLabel: MotionStateLabel = 'Grounded';
    if (this.airborne) {
      motionLabel = 'Airborne ↑';
    } else if (this.crouchY < -0.04) {
      motionLabel = 'Crouching';
    } else if (Math.abs(vx) > 0.35 || Math.abs(this.posX) > 0.25) {
      motionLabel = 'Moving';
    } else if (this.depthZoom > 0.22) {
      motionLabel = 'Lean-In';
    }

    return {
      posX: this.posX,
      jumpY: this.jumpY,
      crouchY: this.crouchY,
      squashX,
      squashY,
      bankRoll: this.bankRoll,
      depthZoom: this.depthZoom,
      airborne: this.airborne,
      landedIntensity,
      landingPulse: this.landingPulse,
      motionLabel,
    };
  }
}
