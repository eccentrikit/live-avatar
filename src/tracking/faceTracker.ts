import * as THREE from 'three';
import { FaceLandmarker, FilesetResolver, GestureRecognizer } from '@mediapipe/tasks-vision';
import { AvatarParameters, PoseHandSide, PoseId } from '../types/avatar';
import { OneEuroFilter } from '../engine/filters';
import {
  CameraGestureInput,
  CameraPoseClassifier,
  CameraPoseSource,
} from './cameraPoseClassifier';
import { EyeBlinkCalibrator } from './eyeBlinkCalibrator';
import { resolveAppAssetUrl } from '../utils/assetUrl';

export interface CameraDeviceInfo {
  deviceId: string;
  label: string;
}

export interface FaceTrackerStatus {
  active: boolean;
  loading: boolean;
  error: string | null;
  devices: CameraDeviceInfo[];
  selectedDeviceId: string;
}

export type GestureEngineState = 'ready' | 'loading' | 'face-only' | 'off';

export interface CameraPoseTelemetry {
  activeLabel: string;
  candidateLabel: string;
  source: CameraPoseSource;
  gestureState: GestureEngineState;
}

export interface AutoPoseDecision {
  pose: PoseId;
  handSide: PoseHandSide;
}

const REMOTE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const REMOTE_GESTURE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task';

const HAND_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

const EXPLICIT_OVERRIDE_GESTURES = new Set([
  'Victory',
  'Thumb_Up',
  'Thumb_Down',
  'Open_Palm',
  'ILoveYou',
  'Closed_Fist',
]);

/**
 * Checks whether any key fingertip or index knuckle rests near the user's chin/lower jawline
 * (mirror-aware normalized coordinates) so resting a hand on the chin triggers the Thinking pose.
 */
export function detectHandNearChin(
  handLandmarks: ReadonlyArray<{ x: number; y: number }>,
  chinX: number,
  chinY: number,
  faceHeight: number,
  mirror = true
): boolean {
  if (!handLandmarks || handLandmarks.length < 13) return false;
  const normH = Math.max(0.08, faceHeight);
  for (const idx of [4, 6, 8, 12] as const) {
    const lm = handLandmarks[idx];
    if (!lm) continue;
    const px = mirror ? 1 - lm.x : lm.x;
    const py = lm.y;
    const dist = Math.hypot((px - chinX) / 1.15, py - chinY);
    if (dist < normH * 0.58 && py > chinY - normH * 0.42 && py < chinY + normH * 0.45) {
      return true;
    }
  }
  return false;
}

/**
 * Validates that a fetched MediaPipe .task payload is an actual ZIP archive (`PK` header)
 * rather than Vite's `200 OK` HTML SPA fallback when a local `/mediapipe/*.task` is absent.
 */
export function isValidTaskArchive(bytes: Uint8Array, contentType?: string | null): boolean {
  if (contentType && contentType.toLowerCase().includes('text/html')) {
    return false;
  }
  return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

async function fetchLocalTaskArchive(path: string): Promise<Uint8Array | undefined> {
  try {
    const res = await fetch(path);
    if (!res.ok) return undefined;
    const contentType = res.headers.get('content-type');
    const bytes = new Uint8Array(await res.arrayBuffer());
    return isValidTaskArchive(bytes, contentType) ? bytes : undefined;
  } catch {
    return undefined;
  }
}

export class FaceTracker {
  private visionPromise: Promise<Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>> | null = null;
  private landmarker: FaceLandmarker | null = null;
  private gestureRecognizer: GestureRecognizer | null = null;
  private gestureLoading = false;
  private gestureFailed = false;

  private videoEl: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private previewCanvas: HTMLCanvasElement | null = null;

  private active = false;
  private loading = false;
  private error: string | null = null;
  private mirror = true;
  private sensitivity = 1.0;
  private smoothing = 0.55;
  private selectedDeviceId = '';
  private lastVideoTime = -1;
  private lastDetectMs = 0;
  private lastGestureMs = 0;
  private lastGestureRunWallMs = 0;

  // Neutral pose calibration offsets (rotation + center translation)
  private baseYaw = 0;
  private basePitch = 0;
  private baseRoll = 0;
  private rawYaw = 0;
  private rawPitch = 0;
  private rawRoll = 0;
  private baseFaceX = 0.5;
  private baseFaceY = 0.5;
  private rawFaceX = 0.5;
  private rawFaceY = 0.5;
  private baseEyeDist = 0.1;
  private rawEyeDist = 0.1;
  private hasCalibratedCenter = false;

  private cameraPoseEnabled = true;
  private readonly eyeCalibrator = new EyeBlinkCalibrator();
  private lastRawBlinkLeft = 0;
  private lastRawBlinkRight = 0;
  private lastRawSquint = 0;
  private readonly poseClassifier = new CameraPoseClassifier();
  private latestGestures: CameraGestureInput[] = [];
  private latestHandLandmarks: Array<Array<{ x: number; y: number; z: number }>> = [];
  private latestHandsRaised = 0;
  private latestPrimaryHandSide: PoseHandSide = 'right';
  private lastSingleHandSide: PoseHandSide = 'right';
  private anchorHandLX: number | null = null;
  private anchorHandRX: number | null = null;
  private latestWaveLX = 0;
  private latestWaveLY = 0;
  private latestWaveRX = 0;
  private latestWaveRY = 0;
  private pendingAutoPose: AutoPoseDecision | null = null;
  private latestActiveCue = '';
  private latestCandidateCue = '';
  private latestCueSource: CameraPoseSource = 'none';

  private readonly filters: Record<string, OneEuroFilter> = {
    yaw: new OneEuroFilter(1.2, 0.12),
    pitch: new OneEuroFilter(1.2, 0.12),
    roll: new OneEuroFilter(1.2, 0.12),
    headX: new OneEuroFilter(1.1, 0.12),
    headY: new OneEuroFilter(1.1, 0.12),
    stageX: new OneEuroFilter(1.6, 0.22),
    stageY: new OneEuroFilter(3.2, 0.45),
    proximityZ: new OneEuroFilter(1.1, 0.14),
    bodyYaw: new OneEuroFilter(1.0, 0.1),
    bodyRoll: new OneEuroFilter(1.0, 0.1),
    blinkL: new OneEuroFilter(2.5, 0.3),
    blinkR: new OneEuroFilter(2.5, 0.3),
    eyeWide: new OneEuroFilter(2.4, 0.25),
    eyeSquint: new OneEuroFilter(2.2, 0.22),
    lookX: new OneEuroFilter(2.0, 0.25),
    lookY: new OneEuroFilter(2.0, 0.25),
    browL: new OneEuroFilter(1.5, 0.18),
    browR: new OneEuroFilter(1.5, 0.18),
    furrow: new OneEuroFilter(1.5, 0.18),
    jawOpen: new OneEuroFilter(3.0, 0.35),
    smile: new OneEuroFilter(1.8, 0.2),
    frown: new OneEuroFilter(1.8, 0.2),
    pucker: new OneEuroFilter(2.2, 0.25),
    handLX: new OneEuroFilter(3.8, 0.45),
    handLY: new OneEuroFilter(3.8, 0.45),
    handRX: new OneEuroFilter(3.8, 0.45),
    handRY: new OneEuroFilter(3.8, 0.45),
  };

  private readonly latest: Partial<AvatarParameters> = {};
  private readonly mat4 = new THREE.Matrix4();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');

  private getVision() {
    if (!this.visionPromise) {
      this.visionPromise = FilesetResolver.forVisionTasks(
        resolveAppAssetUrl('mediapipe/wasm').replace(/\/$/, '')
      );
    }
    return this.visionPromise;
  }

  private async ensureModel(): Promise<FaceLandmarker> {
    if (this.landmarker) return this.landmarker;

    const vision = await this.getVision();
    const modelBuffer = await fetchLocalTaskArchive(
      resolveAppAssetUrl('mediapipe/face_landmarker.task')
    );

    const buildLandmarker = async (delegate: 'GPU' | 'CPU') =>
      FaceLandmarker.createFromOptions(vision, {
        baseOptions: {
          ...(modelBuffer ? { modelAssetBuffer: modelBuffer } : { modelAssetPath: REMOTE_MODEL_URL }),
          delegate,
        },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      });

    try {
      this.landmarker = await buildLandmarker('GPU');
    } catch {
      this.landmarker = await buildLandmarker('CPU');
    }

    return this.landmarker;
  }

  private async ensureGestureRecognizer(): Promise<void> {
    if (this.gestureRecognizer || this.gestureLoading || this.gestureFailed) return;
    this.gestureLoading = true;

    try {
      const vision = await this.getVision();
      const modelBuffer = await fetchLocalTaskArchive(
        resolveAppAssetUrl('mediapipe/gesture_recognizer.task')
      );

      const buildRecognizer = async (delegate: 'GPU' | 'CPU') =>
        GestureRecognizer.createFromOptions(vision, {
          baseOptions: {
            ...(modelBuffer
              ? { modelAssetBuffer: modelBuffer }
              : { modelAssetPath: REMOTE_GESTURE_MODEL_URL }),
            delegate,
          },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.42,
          minHandPresenceConfidence: 0.42,
          minTrackingConfidence: 0.42,
        });

      try {
        this.gestureRecognizer = await buildRecognizer('GPU');
      } catch {
        this.gestureRecognizer = await buildRecognizer('CPU');
      }
    } catch {
      // Non-fatal: facial cues + head/body tracking keep working even if CDN gesture model is unavailable
      this.gestureFailed = true;
    } finally {
      this.gestureLoading = false;
    }
  }

  public async listDevices(): Promise<CameraDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'videoinput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Camera ${idx + 1}`,
      }));
  }

  public setPreviewCanvas(canvas: HTMLCanvasElement | null): void {
    this.previewCanvas = canvas;
  }

  public setMirror(mirror: boolean): void {
    this.mirror = mirror;
  }

  public setSensitivity(val: number): void {
    this.sensitivity = Math.max(0.4, Math.min(1.8, val));
  }

  public setBlinkSensitivity(val: number): void {
    this.eyeCalibrator.setSensitivity(val);
  }

  public setSmoothing(val: number): void {
    this.smoothing = Math.max(0, Math.min(1, val));
    // Higher smoothing -> lower minCutoff
    const headCutoff = THREE.MathUtils.lerp(2.8, 0.55, this.smoothing);
    const faceCutoff = THREE.MathUtils.lerp(4.2, 1.1, this.smoothing);
    this.filters.yaw.setParams(headCutoff, 0.14);
    this.filters.pitch.setParams(headCutoff, 0.14);
    this.filters.roll.setParams(headCutoff, 0.14);
    this.filters.headX.setParams(headCutoff, 0.12);
    this.filters.headY.setParams(headCutoff, 0.12);
    this.filters.stageX.setParams(THREE.MathUtils.lerp(3.2, 0.85, this.smoothing), 0.22);
    this.filters.stageY.setParams(THREE.MathUtils.lerp(4.4, 2.2, this.smoothing), 0.45);
    this.filters.proximityZ.setParams(THREE.MathUtils.lerp(2.4, 0.65, this.smoothing), 0.14);
    this.filters.bodyYaw.setParams(headCutoff * 0.9, 0.1);
    this.filters.bodyRoll.setParams(headCutoff * 0.9, 0.1);
    this.filters.lookX.setParams(faceCutoff, 0.25);
    this.filters.lookY.setParams(faceCutoff, 0.25);
  }

  public setCameraPoseEnabled(enabled: boolean): void {
    this.cameraPoseEnabled = enabled;
    if (!enabled) {
      this.poseClassifier.reset();
      this.latestGestures = [];
      this.latestHandLandmarks = [];
      this.latestHandsRaised = 0;
      this.anchorHandLX = null;
      this.anchorHandRX = null;
      this.latestWaveLX = 0;
      this.latestWaveLY = 0;
      this.latestWaveRX = 0;
      this.latestWaveRY = 0;
      this.pendingAutoPose = null;
      this.latestActiveCue = '';
      this.latestCandidateCue = '';
      this.latestCueSource = 'none';
    } else if (this.active) {
      void this.ensureGestureRecognizer();
    }
  }

  public notifyManualPose(): void {
    this.poseClassifier.notifyManualPose();
    this.pendingAutoPose = null;
    this.latestActiveCue = '';
  }

  public consumeAutoPose(): AutoPoseDecision | null {
    const next = this.pendingAutoPose;
    this.pendingAutoPose = null;
    return next;
  }

  public getPoseTelemetry(): CameraPoseTelemetry {
    let gestureState: GestureEngineState = 'off';
    if (this.cameraPoseEnabled) {
      if (this.gestureRecognizer) gestureState = 'ready';
      else if (this.gestureLoading) gestureState = 'loading';
      else gestureState = 'face-only';
    }

    return {
      activeLabel: this.latestActiveCue,
      candidateLabel: this.latestCandidateCue,
      source: this.latestCueSource,
      gestureState,
    };
  }

  public calibrateNeutral(): void {
    this.baseYaw = this.rawYaw;
    this.basePitch = this.rawPitch;
    this.baseRoll = this.rawRoll;
    this.baseFaceX = this.rawFaceX;
    this.baseFaceY = this.rawFaceY;
    this.baseEyeDist = Math.max(0.025, this.rawEyeDist);
    this.hasCalibratedCenter = true;
    this.eyeCalibrator.calibrate(this.lastRawBlinkLeft, this.lastRawBlinkRight, this.lastRawSquint);
  }

  public async start(deviceId?: string): Promise<FaceTrackerStatus> {
    if (this.loading) return this.getStatus([]);
    this.loading = true;
    this.error = null;

    try {
      this.stopStreamOnly();

      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Webcam capture is unavailable in this browser.');
      }

      const targetId = deviceId || this.selectedDeviceId;
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: targetId
          ? { deviceId: { exact: targetId }, width: { ideal: 640 }, height: { ideal: 480 } }
          : { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });

      const video = document.createElement('video');
      video.playsInline = true;
      video.muted = true;
      video.srcObject = this.stream;
      await video.play();
      this.videoEl = video;

      const track = this.stream.getVideoTracks()[0];
      const settings = track?.getSettings();
      if (settings?.deviceId) {
        this.selectedDeviceId = settings.deviceId;
      }

      await this.ensureModel();

      Object.values(this.filters).forEach((f) => f.reset());
      this.eyeCalibrator.reset();
      this.lastRawBlinkLeft = 0;
      this.lastRawBlinkRight = 0;
      this.lastRawSquint = 0;
      this.poseClassifier.reset();
      this.latestGestures = [];
      this.latestHandLandmarks = [];
      this.latestHandsRaised = 0;
      this.anchorHandLX = null;
      this.anchorHandRX = null;
      this.latestWaveLX = 0;
      this.latestWaveLY = 0;
      this.latestWaveRX = 0;
      this.latestWaveRY = 0;
      this.pendingAutoPose = null;
      this.latestActiveCue = '';
      this.latestCandidateCue = '';
      this.latestCueSource = 'none';
      this.hasCalibratedCenter = false;
      this.lastVideoTime = -1;
      this.active = true;
      this.loading = false;

      if (this.cameraPoseEnabled) {
        void this.ensureGestureRecognizer();
      }

      const devices = await this.listDevices();
      return this.getStatus(devices);
    } catch (err) {
      this.stop();
      this.loading = false;
      const msg = err instanceof Error ? err.message : 'Unable to start webcam face tracking.';
      this.error = msg.includes('Permission') || msg.includes('NotAllowed')
        ? 'Camera permission denied. Allow camera access in your browser settings.'
        : msg;
      const devices = await this.listDevices().catch(() => []);
      return this.getStatus(devices);
    }
  }

  private stopStreamOnly(): void {
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
      this.videoEl = null;
    }
  }

  public stop(): void {
    this.active = false;
    this.stopStreamOnly();
    this.poseClassifier.reset();
    this.latestGestures = [];
    this.latestHandLandmarks = [];
    this.latestHandsRaised = 0;
    this.anchorHandLX = null;
    this.anchorHandRX = null;
    this.latestWaveLX = 0;
    this.latestWaveLY = 0;
    this.latestWaveRX = 0;
    this.latestWaveRY = 0;
    this.pendingAutoPose = null;
    this.latestActiveCue = '';
    this.latestCandidateCue = '';
    this.latestCueSource = 'none';
    if (this.previewCanvas) {
      const ctx = this.previewCanvas.getContext('2d');
      ctx?.clearRect(0, 0, this.previewCanvas.width, this.previewCanvas.height);
    }
  }

  public dispose(): void {
    this.stop();
    if (this.landmarker) {
      this.landmarker.close();
      this.landmarker = null;
    }
    if (this.gestureRecognizer) {
      this.gestureRecognizer.close();
      this.gestureRecognizer = null;
    }
    this.lastDetectMs = 0;
    this.lastGestureMs = 0;
  }

  public isActive(): boolean {
    return this.active;
  }

  public getStatus(devices: CameraDeviceInfo[] = []): FaceTrackerStatus {
    return {
      active: this.active,
      loading: this.loading,
      error: this.error,
      devices,
      selectedDeviceId: this.selectedDeviceId,
    };
  }

  public update(dt: number, outParams: AvatarParameters, micActive: boolean): boolean {
    if (!this.active || !this.landmarker || !this.videoEl) return false;
    if (this.videoEl.readyState < 2) return false;

    const videoTime = this.videoEl.currentTime;
    if (videoTime !== this.lastVideoTime) {
      this.lastVideoTime = videoTime;
      const wallNow = performance.now();
      const nowMs = Math.max(this.lastDetectMs + 1, Math.round(wallNow));
      this.lastDetectMs = nowMs;
      const result = this.landmarker.detectForVideo(this.videoEl, nowMs);

      const mirrorSign = this.mirror ? -1 : 1;

      // Head pose from 4x4 facial transformation matrix
      const matrixData = result.facialTransformationMatrixes?.[0]?.data;
      if (matrixData && matrixData.length === 16) {
        this.mat4.fromArray(matrixData);
        this.euler.setFromRotationMatrix(this.mat4, 'YXZ');

        this.rawYaw = this.euler.y;
        this.rawPitch = this.euler.x;
        this.rawRoll = this.euler.z;

        const dyaw = THREE.MathUtils.clamp((this.rawYaw - this.baseYaw) * mirrorSign * this.sensitivity, -0.68, 0.68);
        const dpitch = THREE.MathUtils.clamp(-(this.rawPitch - this.basePitch) * this.sensitivity, -0.45, 0.45);
        const droll = THREE.MathUtils.clamp((this.rawRoll - this.baseRoll) * mirrorSign * this.sensitivity, -0.48, 0.48);

        this.latest.headYaw = this.filters.yaw.filter(dyaw, dt);
        this.latest.headPitch = this.filters.pitch.filter(dpitch, dt);
        this.latest.headRoll = this.filters.roll.filter(droll, dt);
      }

      // Upper-body lean, full-stage movement, jump/crouch & proximity depth from nose-tip + eye separation
      const faceLandmarks = result.faceLandmarks?.[0];
      const noseTip = faceLandmarks?.[1];
      if (noseTip) {
        this.rawFaceX = noseTip.x;
        this.rawFaceY = noseTip.y;
        const leftOuter = faceLandmarks && faceLandmarks.length > 263 ? faceLandmarks[33] : undefined;
        const rightOuter = faceLandmarks && faceLandmarks.length > 263 ? faceLandmarks[263] : undefined;
        if (leftOuter && rightOuter) {
          this.rawEyeDist = Math.max(
            0.02,
            Math.hypot(rightOuter.x - leftOuter.x, rightOuter.y - leftOuter.y)
          );
        }

        if (!this.hasCalibratedCenter) {
          this.baseFaceX = this.rawFaceX;
          this.baseFaceY = this.rawFaceY;
          this.baseEyeDist = Math.max(0.025, this.rawEyeDist);
          this.hasCalibratedCenter = true;
        }
        const dx = (this.rawFaceX - this.baseFaceX) * mirrorSign;
        const dy = -(this.rawFaceY - this.baseFaceY);

        const targetHeadX = THREE.MathUtils.clamp(dx * 2.2 * this.sensitivity, -0.45, 0.45);
        const targetHeadY = THREE.MathUtils.clamp(dy * 2.4 * this.sensitivity, -0.4, 0.4);
        const targetStageX = THREE.MathUtils.clamp(dx * 3.1 * this.sensitivity, -1, 1);
        const targetStageY = THREE.MathUtils.clamp(dy * 3.8 * this.sensitivity, -1, 1);
        const targetProximityZ = THREE.MathUtils.clamp(
          ((this.rawEyeDist - this.baseEyeDist) / Math.max(0.025, this.baseEyeDist)) *
            2.4 *
            this.sensitivity,
          -1,
          1
        );
        const targetBodyYaw = THREE.MathUtils.clamp(dx * 1.45 * this.sensitivity, -0.34, 0.34);
        const targetBodyRoll = THREE.MathUtils.clamp(
          -dx * 0.95 * this.sensitivity + (this.latest.headRoll ?? 0) * 0.18,
          -0.26,
          0.26
        );

        this.latest.headX = this.filters.headX.filter(targetHeadX, dt);
        this.latest.headY = this.filters.headY.filter(targetHeadY, dt);
        this.latest.stageX = this.filters.stageX.filter(targetStageX, dt);
        this.latest.stageY = this.filters.stageY.filter(targetStageY, dt);
        this.latest.proximityZ = this.filters.proximityZ.filter(targetProximityZ, dt);
        this.latest.bodyYaw = this.filters.bodyYaw.filter(targetBodyYaw, dt);
        this.latest.bodyRoll = this.filters.bodyRoll.filter(targetBodyRoll, dt);
      }

      // ARKit blendshapes
      const categories = result.faceBlendshapes?.[0]?.categories;
      if (categories && categories.length > 0) {
        const map = new Map<string, number>();
        for (const c of categories) {
          map.set(c.categoryName, c.score);
        }
        const bs = (name: string) => map.get(name) ?? 0;

        const rawBlinkL = bs('eyeBlinkLeft');
        const rawBlinkR = bs('eyeBlinkRight');
        const blinkLeft = this.mirror ? rawBlinkR : rawBlinkL;
        const blinkRight = this.mirror ? rawBlinkL : rawBlinkR;
        const rawSquint = (bs('eyeSquintLeft') + bs('eyeSquintRight')) * 0.5;

        this.lastRawBlinkLeft = blinkLeft;
        this.lastRawBlinkRight = blinkRight;
        this.lastRawSquint = rawSquint;

        const calibratedEyes = this.eyeCalibrator.update(dt, {
          rawBlinkLeft: blinkLeft,
          rawBlinkRight: blinkRight,
          rawSquint,
          headPitch: this.latest.headPitch ?? 0,
        });

        this.latest.blinkLeft = this.filters.blinkL.filter(calibratedEyes.blinkLeft, dt);
        this.latest.blinkRight = this.filters.blinkR.filter(calibratedEyes.blinkRight, dt);
        this.latest.eyeWide = this.filters.eyeWide.filter(
          THREE.MathUtils.clamp((bs('eyeWideLeft') + bs('eyeWideRight')) * 0.72, 0, 1),
          dt
        );
        this.latest.eyeSquint = this.filters.eyeSquint.filter(calibratedEyes.eyeSquint, dt);

        const lookH =
          ((bs('eyeLookOutLeft') + bs('eyeLookInRight')) -
            (bs('eyeLookInLeft') + bs('eyeLookOutRight'))) *
          0.65 *
          mirrorSign;
        const lookV =
          ((bs('eyeLookUpLeft') + bs('eyeLookUpRight')) -
            (bs('eyeLookDownLeft') + bs('eyeLookDownRight'))) *
          0.65;

        this.latest.eyeLookX = this.filters.lookX.filter(THREE.MathUtils.clamp(lookH, -1, 1), dt);
        this.latest.eyeLookY = this.filters.lookY.filter(THREE.MathUtils.clamp(lookV, -1, 1), dt);

        const browInner = bs('browInnerUp');
        const browOuterL = bs('browOuterUpLeft');
        const browOuterR = bs('browOuterUpRight');
        const browDown = (bs('browDownLeft') + bs('browDownRight')) * 0.5;

        this.latest.browLeftY = this.filters.browL.filter(
          (browInner * 0.6 + (this.mirror ? browOuterR : browOuterL) * 0.7 - browDown * 0.8),
          dt
        );
        this.latest.browRightY = this.filters.browR.filter(
          (browInner * 0.6 + (this.mirror ? browOuterL : browOuterR) * 0.7 - browDown * 0.8),
          dt
        );
        this.latest.browFurrow = this.filters.furrow.filter(THREE.MathUtils.clamp(browDown * 1.3, 0, 1), dt);
        this.latest.browInnerUp = browInner;

        const jawOpen = this.filters.jawOpen.filter(THREE.MathUtils.clamp(bs('jawOpen') * 1.35, 0, 1), dt);
        const smile = this.filters.smile.filter(
          THREE.MathUtils.clamp((bs('mouthSmileLeft') + bs('mouthSmileRight')) * 0.75, 0, 1),
          dt
        );
        const frown = this.filters.frown.filter(
          THREE.MathUtils.clamp((bs('mouthFrownLeft') + bs('mouthFrownRight')) * 0.85, 0, 1),
          dt
        );
        const pucker = this.filters.pucker.filter(
          THREE.MathUtils.clamp(bs('mouthPucker') + bs('mouthFunnel') * 0.7, 0, 1),
          dt
        );
        const cheekSquint = (bs('cheekSquintLeft') + bs('cheekSquintRight')) * 0.5;
        const mouthSmirk = THREE.MathUtils.clamp(
          Math.abs(bs('mouthSmileLeft') - bs('mouthSmileRight')) * 1.4,
          0,
          1
        );
        const mouthStretch = (bs('mouthStretchLeft') + bs('mouthStretchRight')) * 0.5;

        this.latest.eyeHappy =
          smile > 0.58 && cheekSquint > 0.36
            ? THREE.MathUtils.clamp(cheekSquint * 1.25, 0, 1)
            : 0;
        this.latest.mouthOpen = jawOpen;
        this.latest.mouthSmile = smile;
        this.latest.mouthFrown = frown;
        this.latest.mouthSmirk = mouthSmirk;
        this.latest.visemeA = jawOpen * (1 - pucker * 0.6);
        this.latest.visemeO = jawOpen * pucker;
        this.latest.visemeU = pucker * 0.85;
        this.latest.visemeE = THREE.MathUtils.clamp(mouthStretch * 1.15, 0, 1);
        this.latest.visemeI = THREE.MathUtils.clamp(mouthStretch * 0.85, 0, 1);
      }

      // Fast dual-hand gesture + wave oscillation tracking (~30Hz) on the same video stream
      if (this.cameraPoseEnabled && this.gestureRecognizer && wallNow - this.lastGestureRunWallMs >= 33) {
        const gestureDt = Math.max(
          0.008,
          Math.min(0.1, this.lastGestureRunWallMs > 0 ? (wallNow - this.lastGestureRunWallMs) / 1000 : dt)
        );
        this.lastGestureRunWallMs = wallNow;
        const gestureTs = Math.max(this.lastGestureMs + 1, Math.round(wallNow));
        this.lastGestureMs = gestureTs;
        try {
          const gResult = this.gestureRecognizer.recognizeForVideo(this.videoEl, gestureTs);
          const mirroredFaceX = this.hasCalibratedCenter
            ? this.mirror
              ? 1 - this.rawFaceX
              : this.rawFaceX
            : 0.5;
          const classifySide = (wx: number): PoseHandSide => {
            const dxFace = wx - mirroredFaceX;
            if (Math.abs(dxFace) < 0.025) {
              return this.lastSingleHandSide;
            }
            return dxFace < 0 ? 'left' : 'right';
          };

          const rawLandmarks = gResult.landmarks ?? [];
          const rawGestures = gResult.gestures ?? [];
          const nextGestures: CameraGestureInput[] = [];
          const raised: Array<{ wx: number; wy: number; tiltX: number; handSide: PoseHandSide }> = [];
          const chinLm = faceLandmarks && faceLandmarks.length > 152 ? faceLandmarks[152] : undefined;
          const foreheadLm = faceLandmarks && faceLandmarks.length > 10 ? faceLandmarks[10] : undefined;
          const chinX = chinLm ? (this.mirror ? 1 - chinLm.x : chinLm.x) : 0.5;
          const chinY = chinLm?.y ?? 0.5;
          const faceHeight =
            chinLm && foreheadLm ? Math.max(0.08, Math.abs(chinLm.y - foreheadLm.y)) : 0.25;

          for (let i = 0; i < rawLandmarks.length; i++) {
            const hand = rawLandmarks[i];
            const handCats = rawGestures[i];
            let handSide: PoseHandSide = 'right';

            if (hand && hand.length >= 13) {
              const wx = this.mirror ? 1 - hand[0].x : hand[0].x;
              const wy = hand[0].y;
              const tx = this.mirror ? 1 - hand[12].x : hand[12].x;
              const ty = hand[12].y;
              handSide = classifySide(wx);
              if (wy < 0.86 || ty < 0.78) {
                raised.push({ wx, wy, tiltX: tx - wx, handSide });
              }
            }

            const topCat = handCats?.[0];
            if (topCat) {
              nextGestures.push({
                name: topCat.categoryName,
                score: topCat.score,
                handSide,
              });
            }

            const hasStrongExplicit = Boolean(
              topCat && topCat.score >= 0.65 && EXPLICIT_OVERRIDE_GESTURES.has(topCat.categoryName)
            );
            if (
              chinLm &&
              foreheadLm &&
              hand &&
              !hasStrongExplicit &&
              detectHandNearChin(hand, chinX, chinY, faceHeight, this.mirror)
            ) {
              nextGestures.push({
                name: 'Hand_On_Chin',
                score: 0.92,
                handSide,
              });
            }
          }

          this.latestGestures = nextGestures;
          this.latestHandLandmarks = rawLandmarks;
          this.latestHandsRaised = raised.length;

          let targetLX = 0;
          let targetLY = 0;
          let targetRX = 0;
          let targetRY = 0;

          if (raised.length >= 2) {
            raised.sort((a, b) => a.wx - b.wx);
            const leftHand = raised[0];
            const rightHand = raised[raised.length - 1];
            this.anchorHandLX =
              this.anchorHandLX === null
                ? leftHand.wx
                : this.anchorHandLX + (leftHand.wx - this.anchorHandLX) * 0.04;
            this.anchorHandRX =
              this.anchorHandRX === null
                ? rightHand.wx
                : this.anchorHandRX + (rightHand.wx - this.anchorHandRX) * 0.04;
            targetLX = THREE.MathUtils.clamp(
              leftHand.tiltX * 2.8 + (leftHand.wx - this.anchorHandLX) * 4.5,
              -1,
              1
            );
            targetLY = THREE.MathUtils.clamp((0.68 - leftHand.wy) * 2.4, -1, 1);
            targetRX = THREE.MathUtils.clamp(
              rightHand.tiltX * 2.8 + (rightHand.wx - this.anchorHandRX) * 4.5,
              -1,
              1
            );
            targetRY = THREE.MathUtils.clamp((0.68 - rightHand.wy) * 2.4, -1, 1);
          } else if (raised.length === 1) {
            const single = raised[0];
            this.lastSingleHandSide = single.handSide;
            this.latestPrimaryHandSide = single.handSide;

            if (single.handSide === 'left') {
              this.anchorHandRX = null;
              this.anchorHandLX =
                this.anchorHandLX === null
                  ? single.wx
                  : this.anchorHandLX + (single.wx - this.anchorHandLX) * 0.04;
              targetLX = THREE.MathUtils.clamp(
                single.tiltX * 2.8 + (single.wx - this.anchorHandLX) * 4.5,
                -1,
                1
              );
              targetLY = THREE.MathUtils.clamp((0.68 - single.wy) * 2.4, -1, 1);
            } else {
              this.anchorHandLX = null;
              this.anchorHandRX =
                this.anchorHandRX === null
                  ? single.wx
                  : this.anchorHandRX + (single.wx - this.anchorHandRX) * 0.04;
              targetRX = THREE.MathUtils.clamp(
                single.tiltX * 2.8 + (single.wx - this.anchorHandRX) * 4.5,
                -1,
                1
              );
              targetRY = THREE.MathUtils.clamp((0.68 - single.wy) * 2.4, -1, 1);
            }
          } else {
            this.anchorHandLX = null;
            this.anchorHandRX = null;
          }

          this.latestWaveLX = this.filters.handLX.filter(targetLX, gestureDt);
          this.latestWaveLY = this.filters.handLY.filter(targetLY, gestureDt);
          this.latestWaveRX = this.filters.handRX.filter(targetRX, gestureDt);
          this.latestWaveRY = this.filters.handRY.filter(targetRY, gestureDt);
        } catch {
          this.latestGestures = [];
          this.latestHandLandmarks = [];
          this.latestHandsRaised = 0;
        }
      }

      this.drawPreview(faceLandmarks);
    }

    // Evaluate camera auto-pose classifier smoothly per animation frame
    if (this.cameraPoseEnabled) {
      const step = this.poseClassifier.update(
        dt,
        this.latestGestures,
        {
          blinkLeft: this.latest.blinkLeft ?? 0,
          blinkRight: this.latest.blinkRight ?? 0,
          browFurrow: this.latest.browFurrow ?? 0,
          browInnerUp: this.latest.browInnerUp ?? 0,
          mouthSmile: this.latest.mouthSmile ?? 0,
          headPitch: this.latest.headPitch ?? 0,
          headRoll: this.latest.headRoll ?? 0,
        },
        this.latestHandsRaised,
        this.latestPrimaryHandSide
      );
      this.latestActiveCue = step.activeLabel;
      this.latestCandidateCue = step.candidateLabel;
      this.latestCueSource = step.source;
      if (step.triggeredPose) {
        this.pendingAutoPose = {
          pose: step.triggeredPose,
          handSide: step.triggeredHandSide,
        };
      }
    }

    // Apply latest smoothed tracking values to output AvatarParameters
    outParams.headYaw = this.latest.headYaw ?? 0;
    outParams.headPitch = this.latest.headPitch ?? 0;
    outParams.headRoll = this.latest.headRoll ?? 0;
    outParams.headX = this.latest.headX ?? 0;
    outParams.headY = this.latest.headY ?? 0;
    outParams.stageX = this.latest.stageX ?? 0;
    outParams.stageY = this.latest.stageY ?? 0;
    outParams.proximityZ = this.latest.proximityZ ?? 0;
    outParams.bodyYaw = this.latest.bodyYaw ?? 0;
    outParams.bodyRoll = this.latest.bodyRoll ?? 0;
    outParams.handWaveLeftX = this.latestWaveLX;
    outParams.handWaveLeftY = this.latestWaveLY;
    outParams.handWaveRightX = this.latestWaveRX;
    outParams.handWaveRightY = this.latestWaveRY;
    outParams.handsRaisedCount = this.latestHandsRaised;
    outParams.blinkLeft = this.latest.blinkLeft ?? 0;
    outParams.blinkRight = this.latest.blinkRight ?? 0;
    outParams.eyeWide = Math.max(outParams.eyeWide, this.latest.eyeWide ?? 0);
    outParams.eyeSquint = Math.max(outParams.eyeSquint, this.latest.eyeSquint ?? 0);
    outParams.eyeHappy = Math.max(outParams.eyeHappy, this.latest.eyeHappy ?? 0);
    if ((this.latest.blinkLeft ?? 0) > 0.62 && (this.latest.blinkRight ?? 0) < 0.28) {
      outParams.winkLeft = Math.max(outParams.winkLeft, this.latest.blinkLeft ?? 0);
    }
    outParams.eyeLookX = this.latest.eyeLookX ?? 0;
    outParams.eyeLookY = this.latest.eyeLookY ?? 0;
    outParams.browLeftY = this.latest.browLeftY ?? 0;
    outParams.browRightY = this.latest.browRightY ?? 0;
    outParams.browFurrow = this.latest.browFurrow ?? 0;
    outParams.browInnerUp = this.latest.browInnerUp ?? 0;
    outParams.mouthSmile = Math.max(outParams.mouthSmile, this.latest.mouthSmile ?? 0);
    outParams.mouthFrown = Math.max(outParams.mouthFrown, this.latest.mouthFrown ?? 0);
    outParams.mouthSmirk = Math.max(outParams.mouthSmirk, this.latest.mouthSmirk ?? 0);

    // Let Mic take priority for mouth open/visemes if both are active
    if (!micActive) {
      outParams.mouthOpen = Math.max(outParams.mouthOpen, this.latest.mouthOpen ?? 0);
      outParams.visemeA = Math.max(outParams.visemeA, this.latest.visemeA ?? 0);
      outParams.visemeO = Math.max(outParams.visemeO, this.latest.visemeO ?? 0);
      outParams.visemeU = Math.max(outParams.visemeU, this.latest.visemeU ?? 0);
      outParams.visemeE = Math.max(outParams.visemeE, this.latest.visemeE ?? 0);
      outParams.visemeI = Math.max(outParams.visemeI, this.latest.visemeI ?? 0);
    }

    return true;
  }

  private drawPreview(landmarks?: Array<{ x: number; y: number; z: number }>): void {
    const canvas = this.previewCanvas;
    const video = this.videoEl;
    if (!canvas || !video) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.save();
    ctx.clearRect(0, 0, w, h);

    if (this.mirror) {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, w, h);

    if (landmarks && landmarks.length > 0) {
      ctx.fillStyle = '#ff2442';
      for (let i = 0; i < landmarks.length; i += 4) {
        const lm = landmarks[i];
        ctx.fillRect(lm.x * w - 1, lm.y * h - 1, 2, 2);
      }
    }

    // Draw tracked hand skeleton edges and landmarks when detected
    if (this.cameraPoseEnabled && this.latestHandLandmarks.length > 0) {
      for (const hand of this.latestHandLandmarks) {
        if (!hand || hand.length < 21) continue;
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.78)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (const [a, b] of HAND_CONNECTIONS) {
          const pa = hand[a];
          const pb = hand[b];
          ctx.moveTo(pa.x * w, pa.y * h);
          ctx.lineTo(pb.x * w, pb.y * h);
        }
        ctx.stroke();

        for (let i = 0; i < hand.length; i++) {
          const pt = hand[i];
          const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
          ctx.fillStyle = isTip ? '#ff2442' : '#67e8f9';
          ctx.beginPath();
          ctx.arc(pt.x * w, pt.y * h, isTip ? 2.6 : 1.7, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    ctx.restore();

    // Un-mirrored cue pill overlay on the preview corner
    const cueLabel = this.latestActiveCue || this.latestCandidateCue;
    if (this.cameraPoseEnabled && cueLabel) {
      ctx.save();
      ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif';
      const padX = 7;
      const textW = ctx.measureText(cueLabel).width;
      const boxW = Math.min(w - 12, textW + padX * 2);
      ctx.fillStyle = 'rgba(12, 12, 18, 0.78)';
      ctx.strokeStyle = 'rgba(255, 36, 66, 0.72)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(6, 6, boxW, 18, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(cueLabel, 6 + padX, 18);
      ctx.restore();
    }
  }
}
