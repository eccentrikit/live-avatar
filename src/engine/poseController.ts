import { AvatarParameters, ExpressionId, PoseHandSide, PoseId, PoseTextureKey } from '../types/avatar';
import { damp } from './filters';

export interface PoseMeta {
  id: PoseId;
  label: string;
  hotkey: string;
  cameraCue: string;
  cameraHint: string;
  bodyYawBias: number;
  bodyRollBias: number;
  headPitchBias: number;
}

export const POSES: PoseMeta[] = [
  {
    id: 'idle',
    label: 'Stand',
    hotkey: 'Q',
    cameraCue: '',
    cameraHint: 'Returns to Stand when hands & face are neutral',
    bodyYawBias: 0.0,
    bodyRollBias: 0.0,
    headPitchBias: 0.0,
  },
  {
    id: 'wave',
    label: 'Wave',
    hotkey: 'W',
    cameraCue: '✋',
    cameraHint: 'Camera: ✋ Open Palm or Both Hands Up (L / R / Both, follows waves!) · Click again to cycle L / R / Both',
    bodyYawBias: -0.05,
    bodyRollBias: -0.03,
    headPitchBias: 0.03,
  },
  {
    id: 'peace',
    label: 'Peace',
    hotkey: 'E',
    cameraCue: '✌️',
    cameraHint: 'Camera: ✌️ Peace Sign (L / R / Both) or 😊 Smile · Click again to cycle L / R / Both',
    bodyYawBias: -0.06,
    bodyRollBias: -0.03,
    headPitchBias: 0.02,
  },
  {
    id: 'thumbsup',
    label: 'Thumbs Up',
    hotkey: 'R',
    cameraCue: '👍',
    cameraHint: 'Camera: 👍 Thumbs Up (L / R / Both) · Click again to cycle L / R / Both',
    bodyYawBias: 0.06,
    bodyRollBias: 0.03,
    headPitchBias: 0.02,
  },
  {
    id: 'thinking',
    label: 'Thinking',
    hotkey: 'T',
    cameraCue: '🤔',
    cameraHint: 'Camera: 🤔 Hand on Chin or ☝️ Pointing Up (L / R / Both) · Click again to cycle L / R / Both',
    bodyYawBias: 0.05,
    bodyRollBias: -0.035,
    headPitchBias: -0.03,
  },
  {
    id: 'flirty',
    label: 'Flirty',
    hotkey: 'Y',
    cameraCue: '🤟',
    cameraHint: 'Camera: 🤟 Love-You Sign (L / R / Both) or 😉 Wink · Click again to cycle L / R / Both',
    bodyYawBias: 0.08,
    bodyRollBias: 0.04,
    headPitchBias: -0.02,
  },
  {
    id: 'fierce',
    label: 'Fierce',
    hotkey: 'U',
    cameraCue: '✊',
    cameraHint: 'Camera: ✊ Fist (L / R / Both) or 😠 Glare · Click again to cycle L / R / Both',
    bodyYawBias: -0.07,
    bodyRollBias: 0.03,
    headPitchBias: -0.03,
  },
  {
    id: 'shy',
    label: 'Shy',
    hotkey: 'I',
    cameraCue: '👎',
    cameraHint: 'Camera: 👎 Thumbs Down (L / R / Both) or 😳 Shy Tilt · Click again to cycle L / R / Both',
    bodyYawBias: 0.04,
    bodyRollBias: -0.04,
    headPitchBias: -0.05,
  },
];

export const EXPRESSION_TO_POSE: Record<ExpressionId, PoseId> = {
  neutral: 'idle',
  smug: 'flirty',
  happy: 'peace',
  surprised: 'wave',
  shy: 'shy',
  angry: 'fierce',
  star: 'thumbsup',
  wink: 'flirty',
  heart: 'peace',
};

export function isSidedPose(pose: PoseId): boolean {
  return pose !== 'idle';
}

export function resolvePoseTextureKey(pose: PoseId, side: PoseHandSide = 'right'): PoseTextureKey {
  if (pose === 'idle') return 'idle';
  if (side === 'left') return `${pose}_left` as PoseTextureKey;
  if (side === 'both') return `${pose}_both` as PoseTextureKey;
  return pose;
}

export interface PoseRenderState {
  fromPose: PoseId;
  toPose: PoseId;
  fromKey: PoseTextureKey;
  toKey: PoseTextureKey;
  handSide: PoseHandSide;
  mix: number;
  poseShift: number;
  transitionGlow: number;
  swayX: number;
  dipY: number;
  bustMobility: number;
}

export class PoseController {
  private fromPose: PoseId = 'idle';
  private toPose: PoseId = 'idle';
  private fromKey: PoseTextureKey = 'idle';
  private toKey: PoseTextureKey = 'idle';
  private activeHandSide: PoseHandSide = 'right';
  private transitionProgress = 1;
  private readonly transitionDuration = 0.24;
  private mix = 1;
  private kineticImpulse = 0;
  private time = 0;

  private currentYawBias = 0;
  private currentRollBias = 0;
  private currentPitchBias = 0;
  private currentBustMobility = 1.0;

  public getActivePose(): PoseId {
    return this.toPose;
  }

  public getActiveHandSide(): PoseHandSide {
    return this.activeHandSide;
  }

  public setPose(next: PoseId, handSide: PoseHandSide = 'right'): boolean {
    const resolvedSide: PoseHandSide = isSidedPose(next) ? handSide : 'right';
    const nextKey = resolvePoseTextureKey(next, resolvedSide);
    if (nextKey === this.toKey) {
      this.kineticImpulse = Math.max(this.kineticImpulse, 0.35);
      return false;
    }
    this.fromPose = this.mix >= 0.5 ? this.toPose : this.fromPose;
    this.fromKey = this.mix >= 0.5 ? this.toKey : this.fromKey;
    this.toPose = next;
    this.toKey = nextKey;
    this.activeHandSide = resolvedSide;
    this.transitionProgress = 0;
    this.mix = 0;
    this.kineticImpulse = 1.0;
    return true;
  }

  public update(rawDt: number, params: AvatarParameters): PoseRenderState {
    const dt = Math.max(0, Math.min(0.05, Number.isFinite(rawDt) ? rawDt : 1 / 60));
    this.time += dt;

    if (this.transitionProgress < 1) {
      this.transitionProgress = Math.min(1, this.transitionProgress + dt / this.transitionDuration);
      const t = this.transitionProgress;
      this.mix = t * t * (3 - 2 * t);
    } else {
      this.mix = 1;
    }

    this.kineticImpulse *= Math.exp(-7.5 * dt);

    const sideSign =
      this.toPose === 'idle' || this.activeHandSide === 'both'
        ? 0
        : this.activeHandSide === 'left'
          ? -1
          : 1;
    const meta = POSES.find((p) => p.id === this.toPose) ?? POSES[0];
    this.currentYawBias = damp(this.currentYawBias, meta.bodyYawBias * sideSign, 10, dt);
    this.currentRollBias = damp(this.currentRollBias, meta.bodyRollBias * sideSign, 10, dt);
    this.currentPitchBias = damp(this.currentPitchBias, meta.headPitchBias, 10, dt);
    const targetMobility =
      this.toPose === 'wave' && this.activeHandSide === 'both'
        ? 0.9
        : this.activeHandSide === 'both' &&
            (this.toPose === 'fierce' || this.toPose === 'shy' || this.toPose === 'thinking')
          ? 0.75
          : 1.0;
    this.currentBustMobility = damp(this.currentBustMobility, targetMobility, 10, dt);

    params.bodyYaw += this.currentYawBias;
    params.bodyRoll += this.currentRollBias;
    params.headPitch += this.currentPitchBias;

    // Lively pose-specific rhythmic accents
    let swayX = 0;
    if (this.toPose === 'wave') {
      if (this.activeHandSide === 'both') {
        swayX = Math.sin(this.time * 4.5) * 0.22;
        params.bodyRoll += Math.sin(this.time * 4.5) * 0.018;
      } else {
        swayX = Math.sin(this.time * 4.2) * 0.25 * sideSign;
        params.bodyRoll += Math.sin(this.time * 4.2) * 0.022 * sideSign;
      }
    } else if (this.toPose === 'flirty') {
      swayX = Math.sin(this.time * 1.9) * 0.32 * (sideSign || 1);
      params.bodyRoll += Math.sin(this.time * 1.9) * 0.018 * (sideSign || 1);
    } else if (this.toPose === 'shy') {
      swayX = Math.sin(this.time * 2.2) * 0.14 * (sideSign || 1);
    } else if (this.toPose === 'peace') {
      swayX = Math.sin(this.time * 2.8) * 0.22 * (sideSign || 1);
    } else if (this.toPose === 'thumbsup') {
      swayX = Math.sin(this.time * 3.1) * 0.2 * (sideSign || 1);
    } else if (this.toPose === 'thinking') {
      swayX = Math.sin(this.time * 1.5) * 0.12 * (sideSign || 1);
    }

    const activeCurve = Math.sin(this.transitionProgress * Math.PI);
    const poseShift = activeCurve * 0.009 * sideSign;
    const transitionGlow = activeCurve * 0.85;
    const dipY = -activeCurve * 0.012 - this.kineticImpulse * 0.004;

    return {
      fromPose: this.fromPose,
      toPose: this.toPose,
      fromKey: this.fromKey,
      toKey: this.toKey,
      handSide: this.activeHandSide,
      mix: this.mix,
      poseShift,
      transitionGlow,
      swayX,
      dipY,
      bustMobility: this.currentBustMobility,
    };
  }
}
