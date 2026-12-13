import { PoseId } from '../types/avatar';

export type CameraPoseSource = 'gesture' | 'face' | 'none';

export interface CameraGestureInput {
  name: string;
  score: number;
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
  activePose: PoseId | null;
  candidateLabel: string;
  activeLabel: string;
  source: CameraPoseSource;
}

interface PoseCueMatch {
  pose: PoseId;
  label: string;
  source: Exclude<CameraPoseSource, 'none'>;
}

const MIN_GESTURE_SCORE = 0.48;
const GESTURE_HOLD_SEC = 0.05;
const FACE_HOLD_SEC = 0.25;
const ACTIVE_LOCK_SEC = 0.20;
const MANUAL_GRACE_SEC = 1.2;
const GESTURE_RETURN_SEC = 0.65;
const FACE_RETURN_SEC = 1.4;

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
  private candidateSource: CameraPoseSource = 'none';
  private candidateLabel = '';
  private candidateHold = 0;

  private cameraDrivenPose: PoseId | null = null;
  private activeLabel = '';
  private activeSource: CameraPoseSource = 'none';
  private lockRemaining = 0;
  private neutralElapsed = 0;

  public reset(): void {
    this.candidatePose = null;
    this.candidateSource = 'none';
    this.candidateLabel = '';
    this.candidateHold = 0;
    this.cameraDrivenPose = null;
    this.activeLabel = '';
    this.activeSource = 'none';
    this.lockRemaining = 0;
    this.neutralElapsed = 0;
  }

  public notifyManualPose(): void {
    this.cameraDrivenPose = null;
    this.activeLabel = '';
    this.activeSource = 'none';
    this.candidatePose = null;
    this.candidateSource = 'none';
    this.candidateLabel = '';
    this.candidateHold = 0;
    this.neutralElapsed = 0;
    this.lockRemaining = MANUAL_GRACE_SEC;
  }

  private pickBestMatch(
    gestures: CameraGestureInput[],
    face: CameraFaceCueInput,
    raisedHandCount: number
  ): PoseCueMatch | null {
    const hasBlockingFistOrDown = gestures.some(
      (g) => g.score >= MIN_GESTURE_SCORE && (g.name === 'Closed_Fist' || g.name === 'Thumb_Down')
    );

    if (raisedHandCount >= 2 && !hasBlockingFistOrDown) {
      return { pose: 'cheer', label: '🙌 Both Up', source: 'gesture' };
    }

    let bestGesture: { pose: PoseId; label: string; score: number } | null = null;
    for (const g of gestures) {
      const mapped = mapGestureToPose(g.name, g.score);
      if (mapped && (!bestGesture || g.score > bestGesture.score)) {
        bestGesture = { ...mapped, score: g.score };
      }
    }
    if (bestGesture) {
      return { pose: bestGesture.pose, label: bestGesture.label, source: 'gesture' };
    }

    // Motion-blur resilient fallback: a raised moving hand whose gesture briefly reads 'None' keeps waving!
    if (raisedHandCount === 1) {
      return { pose: 'wave', label: '✋ Wave', source: 'gesture' };
    }

    const faceMatch = mapFaceCueToPose(face);
    if (faceMatch) {
      return { pose: faceMatch.pose, label: faceMatch.label, source: 'face' };
    }
    return null;
  }

  public update(
    dt: number,
    gestures: CameraGestureInput[],
    face: CameraFaceCueInput,
    raisedHandCount = 0
  ): CameraPoseStepResult {
    const safeDt = Math.max(0, Math.min(0.1, Number.isFinite(dt) ? dt : 0));
    this.lockRemaining = Math.max(0, this.lockRemaining - safeDt);

    const match = this.pickBestMatch(gestures, face, raisedHandCount);
    let triggeredPose: PoseId | null = null;

    if (!match) {
      this.candidatePose = null;
      this.candidateSource = 'none';
      this.candidateLabel = '';
      this.candidateHold = 0;

      if (this.cameraDrivenPose !== null && this.cameraDrivenPose !== 'idle') {
        this.neutralElapsed += safeDt;
        const returnDelay =
          this.activeSource === 'gesture' ? GESTURE_RETURN_SEC : FACE_RETURN_SEC;
        if (this.neutralElapsed >= returnDelay) {
          this.cameraDrivenPose = null;
          this.activeLabel = '';
          this.activeSource = 'none';
          this.neutralElapsed = 0;
          triggeredPose = 'idle';
        }
      } else {
        this.neutralElapsed = 0;
      }

      return {
        triggeredPose,
        activePose: this.cameraDrivenPose,
        candidateLabel: this.candidateLabel,
        activeLabel: this.activeLabel,
        source: this.activeSource,
      };
    }

    this.neutralElapsed = 0;

    if (match.pose === this.cameraDrivenPose) {
      this.candidatePose = match.pose;
      this.candidateSource = match.source;
      this.candidateLabel = match.label;
      this.activeLabel = match.label;
      this.activeSource = match.source;
      this.candidateHold = 0;

      return {
        triggeredPose: null,
        activePose: this.cameraDrivenPose,
        candidateLabel: this.candidateLabel,
        activeLabel: this.activeLabel,
        source: this.activeSource,
      };
    }

    if (this.candidatePose === match.pose && this.candidateSource === match.source) {
      this.candidateHold += safeDt;
      this.candidateLabel = match.label;
    } else {
      this.candidatePose = match.pose;
      this.candidateSource = match.source;
      this.candidateLabel = match.label;
      this.candidateHold = safeDt;
    }

    const requiredHold = match.source === 'gesture' ? GESTURE_HOLD_SEC : FACE_HOLD_SEC;
    if (this.candidateHold >= requiredHold && this.lockRemaining <= 0) {
      this.cameraDrivenPose = match.pose;
      this.activeLabel = match.label;
      this.activeSource = match.source;
      this.lockRemaining = ACTIVE_LOCK_SEC;
      this.candidateHold = 0;
      triggeredPose = match.pose;
    }

    return {
      triggeredPose,
      activePose: this.cameraDrivenPose,
      candidateLabel: this.candidateLabel,
      activeLabel: this.activeLabel,
      source: match.source,
    };
  }
}
