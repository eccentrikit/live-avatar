import * as THREE from 'three';

export interface RawEyeBlendshapes {
  rawBlinkLeft: number;
  rawBlinkRight: number;
  rawSquint: number;
  headPitch: number;
}

export interface CalibratedEyeOutput {
  blinkLeft: number;
  blinkRight: number;
  eyeSquint: number;
  baselineLeft: number;
  baselineRight: number;
}

/**
 * Adaptive open-eye baseline calibrator so narrower/monolid eye shapes or low webcam angles
 * read as 100% open at rest instead of falsely triggering blink or half-lidded smug states.
 */
export class EyeBlinkCalibrator {
  private baseLeft = 0.08;
  private baseRight = 0.08;
  private baseSquint = 0.08;
  private seeded = false;
  private seedCount = 0;
  private sensitivity = 1.0;

  public reset(): void {
    this.baseLeft = 0.08;
    this.baseRight = 0.08;
    this.baseSquint = 0.08;
    this.seeded = false;
    this.seedCount = 0;
  }

  public setSensitivity(val: number): void {
    const safe = Number.isFinite(val) ? val : 1.0;
    this.sensitivity = THREE.MathUtils.clamp(safe, 0.5, 1.6);
  }

  public calibrate(rawLeft: number, rawRight: number, rawSquint: number): void {
    this.baseLeft = THREE.MathUtils.clamp(Number.isFinite(rawLeft) ? rawLeft : 0.08, 0, 0.55);
    this.baseRight = THREE.MathUtils.clamp(Number.isFinite(rawRight) ? rawRight : 0.08, 0, 0.55);
    this.baseSquint = THREE.MathUtils.clamp(Number.isFinite(rawSquint) ? rawSquint : 0.08, 0, 0.50);
    this.seeded = true;
    this.seedCount = 12;
  }

  private adaptChannel(currentBase: number, rawVal: number, frameScale: number): number {
    const clampedRaw = THREE.MathUtils.clamp(rawVal, 0, 0.55);
    if (clampedRaw < currentBase) {
      // Snap downward rapidly to lock onto true wide-open baseline
      return currentBase + (clampedRaw - currentBase) * Math.min(1, 0.22 * frameScale);
    }
    if (rawVal <= currentBase + 0.14) {
      // Drift slowly upward only inside the open-eye envelope (never during a blink)
      return currentBase + (clampedRaw - currentBase) * Math.min(1, 0.03 * frameScale);
    }
    return currentBase;
  }

  public update(dt: number, input: RawEyeBlendshapes): CalibratedEyeOutput {
    const safeDt = Math.max(1e-4, Math.min(0.08, Number.isFinite(dt) ? dt : 1 / 60));
    const frameScale = safeDt * 60;

    const rawL = THREE.MathUtils.clamp(Number.isFinite(input.rawBlinkLeft) ? input.rawBlinkLeft : 0, 0, 1);
    const rawR = THREE.MathUtils.clamp(Number.isFinite(input.rawBlinkRight) ? input.rawBlinkRight : 0, 0, 1);
    const rawSq = THREE.MathUtils.clamp(Number.isFinite(input.rawSquint) ? input.rawSquint : 0, 0, 1);
    const pitch = Number.isFinite(input.headPitch) ? input.headPitch : 0;

    if (!this.seeded) {
      if (this.seedCount === 0) {
        this.baseLeft = Math.min(0.55, rawL);
        this.baseRight = Math.min(0.55, rawR);
        this.baseSquint = Math.min(0.50, rawSq);
      } else {
        // Track the low resting open-eye envelope over the first ~10 frames
        this.baseLeft = this.baseLeft * 0.65 + Math.min(0.55, rawL) * 0.35;
        this.baseRight = this.baseRight * 0.65 + Math.min(0.55, rawR) * 0.35;
        this.baseSquint = this.baseSquint * 0.65 + Math.min(0.50, rawSq) * 0.35;
      }
      this.seedCount++;
      if (this.seedCount >= 10) {
        this.seeded = true;
      }
    } else {
      this.baseLeft = this.adaptChannel(this.baseLeft, rawL, frameScale);
      this.baseRight = this.adaptChannel(this.baseRight, rawR, frameScale);
      this.baseSquint = this.adaptChannel(this.baseSquint, rawSq, frameScale);
    }

    // Downward gaze lowers upper eyelids slightly in ARKit metrics; widen open deadzone when looking down
    const pitchOffset = pitch < -0.08 ? THREE.MathUtils.clamp((-pitch - 0.08) * 0.28, 0, 0.14) : 0;
    const deadzone = THREE.MathUtils.clamp(0.15 / this.sensitivity + pitchOffset, 0.08, 0.28);
    const closeSpan = THREE.MathUtils.clamp(0.34 / this.sensitivity, 0.20, 0.44);

    const mapEye = (raw: number, base: number): number => {
      const openFloor = base + deadzone;
      const denom = Math.max(0.18, Math.min(closeSpan, 0.90 - openFloor));
      return THREE.MathUtils.clamp((raw - openFloor) / denom, 0, 1);
    };

    const blinkLeft = mapEye(rawL, this.baseLeft);
    const blinkRight = mapEye(rawR, this.baseRight);
    const eyeSquint = THREE.MathUtils.clamp(
      (rawSq - (this.baseSquint + 0.22 / this.sensitivity)) / 0.36,
      0,
      1
    );

    return {
      blinkLeft,
      blinkRight,
      eyeSquint,
      baselineLeft: this.baseLeft,
      baselineRight: this.baseRight,
    };
  }
}
