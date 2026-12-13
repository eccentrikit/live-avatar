import { PoseHandSide, PoseId } from '../types/avatar';
import { isSidedPose } from '../engine/poseController';

export type CameraPoseSource = 'gesture' | 'face' | 'none';

export interface CameraGestureInput {
  name: string;
  score: number;
  handSide?: PoseHandSide;
}

export interface CameraFaceCueInput {
  blinkLeft: number;
  blinkRight: number;
  browFurrow: number;
  browInnerUp: number;
  mouthSmile: number;
  headPitch: number;
  headRoll: number;
}

export interface CameraPoseStepResult {
  triggeredPose: PoseId | null;
  triggeredHandSide: PoseHandSide;
  activePose: PoseId | null;
  activeHandSide: PoseHandSide;
  candidateLabel: string;
  activeLabel: string;
  source: CameraPoseSource;
}

interface PoseCueMatch {
  pose: PoseId;
  handSide: PoseHandSide;
  label: string;
  source: Exclude<CameraPoseSource, 'none'>;
  holdSec?: number;
}

const MIN_GESTURE_SCORE = 0.48;
const GESTURE_HOLD_SEC = 0.18;
const UNCLASSIFIED_WAVE_HOLD_SEC = 0.45;
const FACE_HOLD_SEC = 0.25;
const ACTIVE_LOCK_SEC = 0.22;
const MANUAL_GRACE_SEC = 1.2;
const GESTURE_RETURN_SEC = 0.65;
const FACE_RETURN_SEC = 1.4;

function formatSidedGestureLabel(pose: PoseId, fallbackLabel: string, side: PoseHandSide): string {
  const tag = side === 'left' ? 'Left' : 'Right';
  switch (pose) {
    case 'wave':
      return `✋ ${tag} Wave`;
    case 'peace':
      return `✌️ ${tag} Peace`;
    case 'flirty':
      return `👍 ${tag} Flirty`;
    default:
      return fallbackLabel;
  }
}

export function mapGestureToPose(name: string, score: number): { pose: PoseId; label: string } | null {
  if (!Number.isFinite(score) || score < MIN_GESTURE_SCORE || !name || name === 'None') {
    return null;
  }

  switch (name) {
    case 'Victory':
      return { pose: 'peace', label: '✌️ Peace' };
    case 'Open_Palm':
      return { pose: 'wave', label: '✋ Wave' };
    case 'Closed_Fist':
      return { pose: 'fierce', label: '✊ Fierce' };
    case 'ILoveYou':
    case 'Thumb_Up':
    case 'Pointing_Up':
      return { pose: 'flirty', label: '👍 Flirty' };
    case 'Thumb_Down':
      return { pose: 'shy', label: '👎 Shy' };
    default:
      return null;
  }
}

export function mapFaceCueToPose(face: CameraFaceCueInput): { pose: PoseId; label: string } | null {
  const minBlink = Math.min(face.blinkLeft, face.blinkRight);
  const maxBlink = Math.max(face.blinkLeft, face.blinkRight);
  if (Math.abs(face.blinkLeft - face.blinkRight) > 0.42 && minBlink < 0.28 && maxBlink > 0.62) {
    return { pose: 'flirty', label: '😉 Wink → Flirty' };
  }

  if (face.browFurrow > 0.54) {
    return { pose: 'fierce', label: '😠 Glare → Fierce' };
  }

  if (
    (face.headPitch < -0.15 && Math.abs(face.headRoll) > 0.12) ||
    (face.browInnerUp > 0.46 && face.headPitch < -0.1)
  ) {
    return { pose: 'shy', label: '😳 Shy Tilt' };
  }

  if (face.mouthSmile > 0.62) {
    return { pose: 'peace', label: '😊 Smile → Peace' };
  }

  return null;
}

export class CameraPoseClassifier {
  private candidatePose: PoseId | null = null;
  private candidateHandSide: PoseHandSide = 'right';
  private candidateSource: CameraPoseSource = 'none';
  private candidateLabel = '';
  private candidateHold = 0;

  private cameraDrivenPose: PoseId | null = null;
  private cameraDrivenHandSide: PoseHandSide = 'right';
  private activeLabel = '';
  private activeSource: CameraPoseSource = 'none';
  private lockRemaining = 0;
  private neutralElapsed = 0;

  public reset(): void {
    this.candidatePose = null;
    this.candidateHandSide = 'right';
    this.candidateSource = 'none';
    this.candidateLabel = '';
    this.candidateHold = 0;
    this.cameraDrivenPose = null;
    this.cameraDrivenHandSide = 'right';
    this.activeLabel = '';
    this.activeSource = 'none';
    this.lockRemaining = 0;
    this.neutralElapsed = 0;
  }

  public notifyManualPose(): void {
    this.cameraDrivenPose = null;
    this.cameraDrivenHandSide = 'right';
    this.activeLabel = '';
    this.activeSource = 'none';
    this.candidatePose = null;
    this.candidateHandSide = 'right';
    this.candidateSource = 'none';
    this.candidateLabel = '';
    this.candidateHold = 0;
    this.neutralElapsed = 0;
    this.lockRemaining = MANUAL_GRACE_SEC;
  }

  private pickBestMatch(
    gestures: CameraGestureInput[],
    face: CameraFaceCueInput,
    raisedHandCount: number,
    primaryHandSide: PoseHandSide
  ): PoseCueMatch | null {
    const hasBlockingFistOrDown = gestures.some(
      (g) => g.score >= MIN_GESTURE_SCORE && (g.name === 'Closed_Fist' || g.name === 'Thumb_Down')
    );

    if (raisedHandCount >= 2 && !hasBlockingFistOrDown) {
      return { pose: 'cheer', handSide: 'right', label: '🙌 Both Up', source: 'gesture' };
    }

    let bestGesture: { pose: PoseId; label: string; score: number; handSide: PoseHandSide } | null = null;
    for (const g of gestures) {
      const mapped = mapGestureToPose(g.name, g.score);
      if (mapped && (!bestGesture || g.score > bestGesture.score)) {
        bestGesture = {
          ...mapped,
          score: g.score,
          handSide: g.handSide ?? primaryHandSide,
        };
      }
    }
    if (bestGesture) {
      const effectiveSide: PoseHandSide = isSidedPose(bestGesture.pose)
        ? bestGesture.handSide
        : 'right';
      return {
        pose: bestGesture.pose,
        handSide: effectiveSide,
        label: isSidedPose(bestGesture.pose)
          ? formatSidedGestureLabel(bestGesture.pose, bestGesture.label, effectiveSide)
          : bestGesture.label,
        source: 'gesture',
      };
    }

    // Motion-blur resilient wave fallback:
    // - While already waving, preserve zero-flicker wave continuity on brief 'None' frames.
    // - While transitioning from another active hand pose (e.g., Thumb_Up -> Thumb_Down), never hijack into Wave.
    // - From idle/neutral, require a deliberate 0.45s hold before falling back to Wave so intentional gestures can form cleanly.
    if (raisedHandCount === 1) {
      if (this.cameraDrivenPose === 'wave') {
        return {
          pose: 'wave',
          handSide: primaryHandSide,
          label: formatSidedGestureLabel('wave', '✋ Wave', primaryHandSide),
          source: 'gesture',
        };
      }
      if (this.cameraDrivenPose === null || this.cameraDrivenPose === 'idle') {
        return {
          pose: 'wave',
          handSide: primaryHandSide,
          label: formatSidedGestureLabel('wave', '✋ Wave', primaryHandSide),
          source: 'gesture',
          holdSec: UNCLASSIFIED_WAVE_HOLD_SEC,
        };
      }
      return null;
    }

    const faceMatch = mapFaceCueToPose(face);
    if (faceMatch) {
      return { pose: faceMatch.pose, handSide: 'right', label: faceMatch.label, source: 'face' };
    }
    return null;
  }

  public update(
    dt: number,
    gestures: CameraGestureInput[],
    face: CameraFaceCueInput,
    raisedHandCount = 0,
    primaryHandSide: PoseHandSide = 'right'
  ): CameraPoseStepResult {
    const safeDt = Math.max(0, Math.min(0.1, Number.isFinite(dt) ? dt : 0));
    this.lockRemaining = Math.max(0, this.lockRemaining - safeDt);

    const match = this.pickBestMatch(gestures, face, raisedHandCount, primaryHandSide);
    let triggeredPose: PoseId | null = null;
    let triggeredHandSide: PoseHandSide = this.cameraDrivenHandSide;

    if (!match) {
      this.candidatePose = null;
      this.candidateHandSide = 'right';
      this.candidateSource = 'none';
      this.candidateLabel = '';
      this.candidateHold = 0;

      if (this.cameraDrivenPose !== null && this.cameraDrivenPose !== 'idle') {
        this.neutralElapsed += safeDt;
        const returnDelay =
          this.activeSource === 'gesture' ? GESTURE_RETURN_SEC : FACE_RETURN_SEC;
        if (this.neutralElapsed >= returnDelay) {
          this.cameraDrivenPose = null;
          this.cameraDrivenHandSide = 'right';
          this.activeLabel = '';
          this.activeSource = 'none';
          this.neutralElapsed = 0;
          triggeredPose = 'idle';
          triggeredHandSide = 'right';
        }
      } else {
        this.neutralElapsed = 0;
      }

      return {
        triggeredPose,
        triggeredHandSide,
        activePose: this.cameraDrivenPose,
        activeHandSide: this.cameraDrivenHandSide,
        candidateLabel: this.candidateLabel,
        activeLabel: this.activeLabel,
        source: this.activeSource,
      };
    }

    this.neutralElapsed = 0;

    if (match.pose === this.cameraDrivenPose && match.handSide === this.cameraDrivenHandSide) {
      this.candidatePose = match.pose;
      this.candidateHandSide = match.handSide;
      this.candidateSource = match.source;
      this.candidateLabel = match.label;
      this.activeLabel = match.label;
      this.activeSource = match.source;
      this.candidateHold = 0;

      return {
        triggeredPose: null,
        triggeredHandSide: this.cameraDrivenHandSide,
        activePose: this.cameraDrivenPose,
        activeHandSide: this.cameraDrivenHandSide,
        candidateLabel: this.candidateLabel,
        activeLabel: this.activeLabel,
        source: this.activeSource,
      };
    }

    if (
      this.candidatePose === match.pose &&
      this.candidateHandSide === match.handSide &&
      this.candidateSource === match.source
    ) {
      this.candidateHold += safeDt;
      this.candidateLabel = match.label;
    } else {
      this.candidatePose = match.pose;
      this.candidateHandSide = match.handSide;
      this.candidateSource = match.source;
      this.candidateLabel = match.label;
      this.candidateHold = safeDt;
    }

    const requiredHold =
      match.holdSec ?? (match.source === 'gesture' ? GESTURE_HOLD_SEC : FACE_HOLD_SEC);
    if (this.candidateHold >= requiredHold && this.lockRemaining <= 0) {
      this.cameraDrivenPose = match.pose;
      this.cameraDrivenHandSide = match.handSide;
      this.activeLabel = match.label;
      this.activeSource = match.source;
      this.lockRemaining = ACTIVE_LOCK_SEC;
      this.candidateHold = 0;
      triggeredPose = match.pose;
      triggeredHandSide = match.handSide;
    }

    return {
      triggeredPose,
      triggeredHandSide,
      activePose: this.cameraDrivenPose,
      activeHandSide: this.cameraDrivenHandSide,
      candidateLabel: this.candidateLabel,
      activeLabel: this.activeLabel,
      source: match.source,
    };
  }
}
