import * as THREE from 'three';

export interface SpringBoneConfig {
  pivot: THREE.Object3D;
  parentPivot?: THREE.Object3D;
  stiffness: number;
  damping: number;
  gravityFactor: number;
  inertiaScale: number;
  maxAngleX: number;
  maxAngleY: number;
  maxAngleZ: number;
}

interface SpringState {
  config: SpringBoneConfig;
  restRotation: THREE.Euler;
  angle: THREE.Vector3;
  velocity: THREE.Vector3;
}

export class SpringPhysicsSystem {
  private readonly bones: SpringState[] = [];
  private strength = 1.0;

  private prevYaw = 0;
  private prevPitch = 0;
  private prevRoll = 0;
  private prevX = 0;
  private prevY = 0;
  private initialized = false;

  public addBone(config: SpringBoneConfig): void {
    this.bones.push({
      config,
      restRotation: config.pivot.rotation.clone(),
      angle: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
    });
  }

  public setStrength(strength: number): void {
    this.strength = Math.max(0, Math.min(2.0, strength));
  }

  public getBoneAngles(): THREE.Vector3[] {
    return this.bones.map((b) => b.angle.clone());
  }

  public update(
    rawDt: number,
    headYaw: number,
    headPitch: number,
    headRoll: number,
    headX: number,
    headY: number
  ): void {
    // Clamp dt to prevent numerical instability on frame spikes or tab switches
    const dt = Math.max(1e-4, Math.min(0.05, Number.isFinite(rawDt) ? rawDt : 1 / 60));

    if (!this.initialized) {
      this.prevYaw = headYaw;
      this.prevPitch = headPitch;
      this.prevRoll = headRoll;
      this.prevX = headX;
      this.prevY = headY;
      this.initialized = true;
    }

    const vYaw = THREE.MathUtils.clamp((headYaw - this.prevYaw) / dt, -12, 12);
    const vPitch = THREE.MathUtils.clamp((headPitch - this.prevPitch) / dt, -12, 12);
    const vRoll = THREE.MathUtils.clamp((headRoll - this.prevRoll) / dt, -12, 12);
    const vx = THREE.MathUtils.clamp((headX - this.prevX) / dt, -8, 8);
    const vy = THREE.MathUtils.clamp((headY - this.prevY) / dt, -8, 8);

    this.prevYaw = headYaw;
    this.prevPitch = headPitch;
    this.prevRoll = headRoll;
    this.prevX = headX;
    this.prevY = headY;

    // Two substeps for crisp, stable spring integration
    const subDt = dt * 0.5;

    for (const bone of this.bones) {
      const { config, restRotation, angle, velocity } = bone;
      const scale = config.inertiaScale * this.strength;

      // Gravity pulls hair downward when head tilts (pitch/roll)
      const gravTargetX = -headPitch * config.gravityFactor * 0.65;
      const gravTargetZ = -headRoll * config.gravityFactor * 0.72;

      // Inertial impulse opposes head angular & linear velocity
      const forceX = (-vPitch * 0.095 + vy * 0.14) * scale;
      const forceY = -vYaw * 0.085 * scale;
      const forceZ = (-vRoll * 0.11 - vx * 0.16 + vYaw * 0.045) * scale;

      for (let step = 0; step < 2; step++) {
        const ax = -config.stiffness * (angle.x - gravTargetX) - config.damping * velocity.x + forceX * 22;
        const ay = -config.stiffness * angle.y - config.damping * velocity.y + forceY * 22;
        const az = -config.stiffness * (angle.z - gravTargetZ) - config.damping * velocity.z + forceZ * 22;

        velocity.x = THREE.MathUtils.clamp(velocity.x + ax * subDt, -14, 14);
        velocity.y = THREE.MathUtils.clamp(velocity.y + ay * subDt, -14, 14);
        velocity.z = THREE.MathUtils.clamp(velocity.z + az * subDt, -14, 14);

        angle.x = THREE.MathUtils.clamp(angle.x + velocity.x * subDt, -config.maxAngleX, config.maxAngleX);
        angle.y = THREE.MathUtils.clamp(angle.y + velocity.y * subDt, -config.maxAngleY, config.maxAngleY);
        angle.z = THREE.MathUtils.clamp(angle.z + velocity.z * subDt, -config.maxAngleZ, config.maxAngleZ);
      }

      config.pivot.rotation.set(
        restRotation.x + angle.x * this.strength,
        restRotation.y + angle.y * this.strength,
        restRotation.z + angle.z * this.strength
      );
    }
  }
}
