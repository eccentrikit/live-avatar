import { AudioBands, AvatarParameters } from '../types/avatar';

export class IdleController {
  private time = 0;
  private blinkTimer = 2.4;
  private blinkProgress = -1;
  private doubleBlinkQueued = false;

  private gazeTimer = 1.8;
  private targetGazeX = 0;
  private targetGazeY = 0;
  private currentGazeX = 0;
  private currentGazeY = 0;

  private demoTalkPhase = 0;
  private breathPhase = 0;

  public update(
    dt: number,
    params: AvatarParameters,
    options: {
      webcamActive: boolean;
      mouseGazeActive: boolean;
      micActive: boolean;
      demoTalk: boolean;
    }
  ): void {
    const safeDt = Math.max(0, Math.min(0.05, dt));
    this.time += safeDt;

    const excitement = Math.max(0, Math.min(1, Number.isFinite(params.excitement) ? params.excitement : 0));

    // 1. Calm poised breathing (continuous phase integration avoids jumps when slider moves)
    const breathFreq = 0.22 + excitement * 0.14;
    this.breathPhase += safeDt * Math.PI * 2 * breathFreq;
    params.breath = (Math.sin(this.breathPhase) * 0.5 + 0.5) * (1 + excitement * 0.25);

    // 2. Natural randomized auto-blinking when webcam is off
    if (!options.webcamActive) {
      this.blinkTimer -= safeDt;
      if (this.blinkTimer <= 0 && this.blinkProgress < 0) {
        this.blinkProgress = 0;
        this.doubleBlinkQueued = Math.random() < 0.24;
      }

      if (this.blinkProgress >= 0) {
        this.blinkProgress += safeDt / 0.16; // ~160ms crisp blink
        if (this.blinkProgress >= 1) {
          this.blinkProgress = -1;
          if (this.doubleBlinkQueued) {
            this.doubleBlinkQueued = false;
            this.blinkTimer = 0.12;
          } else {
            this.blinkTimer = 2.4 + Math.random() * 3.1;
          }
        } else {
          const blinkVal = Math.sin(this.blinkProgress * Math.PI);
          params.blinkLeft = Math.max(params.blinkLeft, blinkVal);
          params.blinkRight = Math.max(params.blinkRight, blinkVal);
        }
      }
    }

    // 3. Poised idle head micro-sway when webcam is off (calm enough not to trigger idle bounce)
    if (!options.webcamActive) {
      const exciteScale = 1 + excitement * 0.25;
      const swayYaw = (Math.sin(this.time * 0.72) * 0.045 + Math.sin(this.time * 0.31) * 0.03) * exciteScale;
      const swayPitch = (Math.sin(this.time * 0.95) * 0.025 + 0.02) * exciteScale;
      const swayRoll = Math.cos(this.time * 0.54) * 0.035 * exciteScale;

      params.headYaw += swayYaw;
      params.headPitch += swayPitch;
      params.headRoll += swayRoll;
      params.bodyYaw += Math.sin(this.time * 0.42) * 0.025 * exciteScale;
    }

    // 4. Gentle eye saccades when neither webcam nor mouse gaze is driving eyes
    if (!options.webcamActive && !options.mouseGazeActive) {
      this.gazeTimer -= safeDt;
      if (this.gazeTimer <= 0) {
        this.gazeTimer = 1.4 + Math.random() * 2.4;
        if (Math.random() < 0.45) {
          this.targetGazeX = 0;
          this.targetGazeY = 0;
        } else {
          this.targetGazeX = (Math.random() - 0.5) * 0.55;
          this.targetGazeY = (Math.random() - 0.5) * 0.28;
        }
      }
      const lerpFactor = 1 - Math.exp(-8 * safeDt);
      this.currentGazeX += (this.targetGazeX - this.currentGazeX) * lerpFactor;
      this.currentGazeY += (this.targetGazeY - this.currentGazeY) * lerpFactor;
      params.eyeLookX = this.currentGazeX;
      params.eyeLookY = this.currentGazeY;
    }

    // 5. Demo Talk mode: realistic multi-vowel speech cadence + subtle head nods + EQ bars
    if (options.demoTalk && !options.micActive) {
      this.demoTalkPhase += safeDt;
      const syllableEnv = Math.max(
        0,
        Math.sin(this.demoTalkPhase * 6.8) * 0.65 +
          Math.sin(this.demoTalkPhase * 11.3) * 0.35
      );
      const pauseGate = Math.sin(this.demoTalkPhase * 1.45) > -0.45 ? 1 : 0.08;
      const speech = Math.min(1, syllableEnv * pauseGate * 1.15);

      const vowelCycle = (this.demoTalkPhase * 1.8) % 5;
      const weights = [0, 0, 0, 0, 0];
      const idxA = Math.floor(vowelCycle);
      const idxB = (idxA + 1) % 5;
      const blend = vowelCycle - idxA;
      weights[idxA] = (1 - blend) * speech;
      weights[idxB] = blend * speech;

      params.mouthOpen = Math.max(params.mouthOpen, speech * 0.85);
      params.visemeA = Math.max(params.visemeA, weights[0]);
      params.visemeE = Math.max(params.visemeE, weights[1]);
      params.visemeI = Math.max(params.visemeI, weights[2]);
      params.visemeO = Math.max(params.visemeO, weights[3]);
      params.visemeU = Math.max(params.visemeU, weights[4]);

      // Subtle talking head emphasis
      params.headPitch += Math.sin(this.demoTalkPhase * 5.2) * 0.032 * speech;
      params.headRoll += Math.cos(this.demoTalkPhase * 2.6) * 0.024 * speech;

      params.audioLevel = Math.max(params.audioLevel, speech * 0.9);
      const bands: AudioBands = [
        speech * (0.65 + 0.35 * Math.sin(this.demoTalkPhase * 14)),
        speech * (0.85 + 0.15 * Math.cos(this.demoTalkPhase * 17)),
        speech * (0.75 + 0.25 * Math.sin(this.demoTalkPhase * 21)),
        speech * (0.65 + 0.35 * Math.cos(this.demoTalkPhase * 25)),
        speech * (0.50 + 0.35 * Math.sin(this.demoTalkPhase * 29)),
        speech * (0.40 + 0.35 * Math.cos(this.demoTalkPhase * 33)),
      ];
      params.audioBands = bands;
    }
  }
}
