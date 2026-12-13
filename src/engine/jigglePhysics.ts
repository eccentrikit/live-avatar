import * as THREE from 'three';
import { AvatarParameters } from '../types/avatar';

export interface JiggleOutput {
  leftX: number;
  leftY: number;
  rightX: number;
  rightY: number;
  torsoBounce: number;
}

interface Spring1D {
  pos: number;
  vel: number;
}

function softDeadzone(value: number, threshold: number): number {
  const mag = Math.abs(value);
  return mag <= threshold ? 0 : Math.sign(value) * (mag - threshold);
}

/**
 * Coupled cause -> secondary follow-through soft-body spring system:
 * Stage A: Deliberate vertical motion, head nods, and speech impulses drive the torso bounce spring.
 * Stage B: Torso acceleration and turns drive coupled dual-lobe bust springs with soft saturation.
 * Idle breathing and gentle ambient sway remain below motion deadzones so resting idle stays calm.
 */
export class JigglePhysicsSystem {
  private strength = 1.15;
  private lastExcitement = 0;

  private leftX: Spring1D = { pos: 0, vel: 0 };
  private leftY: Spring1D = { pos: 0, vel: 0 };
  private rightX: Spring1D = { pos: 0, vel: 0 };
  private rightY: Spring1D = { pos: 0, vel: 0 };
  private torsoY: Spring1D = { pos: 0, vel: 0 };

  private prevYaw = 0;
  private prevPitch = 0;
  private prevRoll = 0;
  private prevX = 0;
  private prevY = 0;
  private prevBodyYaw = 0;
  private initialized = false;

  public setStrength(strength: number): void {
    const safe = Number.isFinite(strength) ? strength : 1.15;
    this.strength = THREE.MathUtils.clamp(safe, 0, 2.5);
  }

  public triggerBounce(intensity = 1.0): void {
    if (this.strength <= 0.001) return;
    const safe = Number.isFinite(intensity) ? THREE.MathUtils.clamp(intensity, 0, 2.5) : 1.0;
    const kick = safe * Math.max(0.45, this.strength) * (1 + this.lastExcitement * 0.35) * 4.4;

    this.torsoY.vel = THREE.MathUtils.clamp(this.torsoY.vel + kick * 0.95, -16, 16);
    this.leftY.vel = THREE.MathUtils.clamp(this.leftY.vel + kick * 0.72, -16, 16);
    this.rightY.vel = THREE.MathUtils.clamp(this.rightY.vel + kick * 0.68, -16, 16);
  }

  private stepSpring(
    s: Spring1D,
    target: number,
    stiffness: number,
    damping: number,
    subDt: number
  ): void {
    const acc = -stiffness * (s.pos - target) - damping * s.vel;
    s.vel = THREE.MathUtils.clamp(s.vel + acc * subDt, -16, 16);
    s.pos = THREE.MathUtils.clamp(s.pos + s.vel * subDt, -1, 1);
  }

  public update(rawDt: number, params: AvatarParameters): JiggleOutput {
    const dt = Math.max(1e-4, Math.min(0.05, Number.isFinite(rawDt) ? rawDt : 1 / 60));

    const yaw = Number.isFinite(params.headYaw) ? params.headYaw : 0;
    const pitch = Number.isFinite(params.headPitch) ? params.headPitch : 0;
    const roll = Number.isFinite(params.headRoll) ? params.headRoll : 0;
    const hx = Number.isFinite(params.headX) ? params.headX : 0;
    const hy = Number.isFinite(params.headY) ? params.headY : 0;
    const bodyYaw = Number.isFinite(params.bodyYaw) ? params.bodyYaw : 0;
    const audio = Number.isFinite(params.audioLevel)
      ? THREE.MathUtils.clamp(params.audioLevel, 0, 1)
      : 0;
    const excitement = Number.isFinite(params.excitement)
      ? THREE.MathUtils.clamp(params.excitement, 0, 1)
      : 0;
    this.lastExcitement = excitement;

    if (!this.initialized) {
      this.prevYaw = yaw;
      this.prevPitch = pitch;
      this.prevRoll = roll;
      this.prevX = hx;
      this.prevY = hy;
      this.prevBodyYaw = bodyYaw;
      this.initialized = true;
    }

    const vYaw = THREE.MathUtils.clamp((yaw - this.prevYaw) / dt, -12, 12);
    const vPitch = THREE.MathUtils.clamp((pitch - this.prevPitch) / dt, -12, 12);
    const vRoll = THREE.MathUtils.clamp((roll - this.prevRoll) / dt, -12, 12);
    const vx = THREE.MathUtils.clamp((hx - this.prevX) / dt, -8, 8);
    const vy = THREE.MathUtils.clamp((hy - this.prevY) / dt, -8, 8);
    const vBodyYaw = THREE.MathUtils.clamp((bodyYaw - this.prevBodyYaw) / dt, -10, 10);

    this.prevYaw = yaw;
    this.prevPitch = pitch;
    this.prevRoll = roll;
    this.prevX = hx;
    this.prevY = hy;
    this.prevBodyYaw = bodyYaw;

    const mYaw = softDeadzone(vYaw, 0.18);
    const mPitch = softDeadzone(vPitch, 0.14);
    const mRoll = softDeadzone(vRoll, 0.12);
    const mBodyYaw = softDeadzone(vBodyYaw, 0.08);
    const mVx = softDeadzone(vx, 0.10);
    const mVy = softDeadzone(vy, 0.10);
    const mRollLean = softDeadzone(roll, 0.08);
    const mAudio = Math.max(0, audio - 0.12);

    const effStrength = this.strength * (1 + excitement * 0.65);
    const subDt = dt * 0.5;

    // Stage A: Strictly motion-driven torso bounce spring (zero idle self-oscillation)
    const targetTorso = THREE.MathUtils.clamp(
      (-mVy * 0.11 - mPitch * 0.09 + mAudio * 0.09) * effStrength,
      -1,
      1
    );

    const prevTorsoVel = this.torsoY.vel;
    for (let i = 0; i < 2; i++) {
      this.stepSpring(this.torsoY, targetTorso, 78, 6.2, subDt);
    }
    const torsoAccel = THREE.MathUtils.clamp((this.torsoY.vel - prevTorsoVel) / dt, -28, 28);

    // Stage B: Coupled Dual-Lobe Bust Follow-Through Springs
    const turnVelocity = mYaw * 0.65 + mBodyYaw * 1.15 + mRoll * 0.55;
    const sharedX = THREE.MathUtils.clamp(
      (-mVx * 0.10 - turnVelocity * 0.05 - mRollLean * 0.06) * effStrength,
      -1,
      1
    );
    const baseY =
      -torsoAccel * 0.068 +
      (-mVy * 0.12 - mPitch * 0.10 + mAudio * 0.08) * effStrength;
    const tiltY = turnVelocity * 0.048 * effStrength;
    const targetLY = THREE.MathUtils.clamp(baseY - tiltY, -1, 1);
    const targetRY = THREE.MathUtils.clamp(baseY + tiltY, -1, 1);

    const damping = Math.max(3.2, 5.4 - excitement * 1.4);
    for (let i = 0; i < 2; i++) {
      this.stepSpring(this.leftX, sharedX, 92, damping, subDt);
      this.stepSpring(this.rightX, sharedX, 96, damping, subDt);
      this.stepSpring(this.leftY, targetLY, 86, damping, subDt);
      this.stepSpring(this.rightY, targetRY, 91, damping, subDt);
    }

    return {
      leftX: Math.tanh(this.leftX.pos * 1.15),
      leftY: Math.tanh(this.leftY.pos * 1.15),
      rightX: Math.tanh(this.rightX.pos * 1.15),
      rightY: Math.tanh(this.rightY.pos * 1.15),
      torsoBounce: Math.tanh(this.torsoY.pos * 1.15),
    };
  }
}
