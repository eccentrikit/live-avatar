import { AudioBands, AvatarParameters } from '../types/avatar';

export type VowelId = 'A' | 'I' | 'U' | 'E' | 'O' | '-';

export interface SpectrumAnalysisResult {
  volume: number;
  activeVowel: VowelId;
  visemes: {
    A: number;
    I: number;
    U: number;
    E: number;
    O: number;
  };
  bands: AudioBands;
}

function bandEnergy(
  data: Uint8Array,
  sampleRate: number,
  minHz: number,
  maxHz: number
): number {
  const fftSize = data.length * 2;
  const hzPerBin = sampleRate / fftSize;
  const startBin = Math.max(0, Math.floor(minHz / hzPerBin));
  const endBin = Math.min(data.length - 1, Math.ceil(maxHz / hzPerBin));
  if (endBin < startBin) return 0;

  let sum = 0;
  for (let i = startBin; i <= endBin; i++) {
    sum += data[i] / 255;
  }
  return sum / (endBin - startBin + 1);
}

/**
 * Pure, unit-testable spectral analyzer mapping Web Audio FFT byte frequency data
 * into RMS volume, 6 EQ bands, and anime vowel viseme weights (A / I / U / E / O).
 */
export function analyzeSpectrumToVisemes(
  frequencyData: Uint8Array,
  sampleRate = 48000,
  noiseGate = 0.08,
  gain = 1.6
): SpectrumAnalysisResult {
  if (frequencyData.length === 0) {
    return {
      volume: 0,
      activeVowel: '-',
      visemes: { A: 0, I: 0, U: 0, E: 0, O: 0 },
      bands: [0, 0, 0, 0, 0, 0],
    };
  }

  // 6 EQ bands across voice spectrum (100Hz .. 4800Hz)
  const b0 = Math.min(1, bandEnergy(frequencyData, sampleRate, 90, 260) * gain);
  const b1 = Math.min(1, bandEnergy(frequencyData, sampleRate, 260, 580) * gain);
  const b2 = Math.min(1, bandEnergy(frequencyData, sampleRate, 580, 1100) * gain);
  const b3 = Math.min(1, bandEnergy(frequencyData, sampleRate, 1100, 1950) * gain);
  const b4 = Math.min(1, bandEnergy(frequencyData, sampleRate, 1950, 3100) * gain);
  const b5 = Math.min(1, bandEnergy(frequencyData, sampleRate, 3100, 4800) * gain);

  const weightedLevel = b0 * 0.14 + b1 * 0.26 + b2 * 0.26 + b3 * 0.16 + b4 * 0.12 + b5 * 0.06;
  const peakFormant = Math.max(b1, b2, b3, b4) * 0.18;
  const rawLevel = weightedLevel + peakFormant;
  const gated = rawLevel <= noiseGate ? 0 : Math.min(1, (rawLevel - noiseGate) / Math.max(0.15, 1 - noiseGate));

  if (gated <= 0.01) {
    return {
      volume: 0,
      activeVowel: '-',
      visemes: { A: 0, I: 0, U: 0, E: 0, O: 0 },
      bands: [b0 * 0.2, b1 * 0.2, b2 * 0.2, b3 * 0.2, b4 * 0.2, b5 * 0.2],
    };
  }

  const low = b0 * 0.65 + b1 * 0.85;
  const mid = b2 * 1.1 + b3 * 0.55;
  const high = b3 * 0.55 + b4 * 1.15 + b5 * 0.85;
  const total = low + mid + high + 1e-5;

  const rLow = low / total;
  const rMid = mid / total;
  const rHigh = high / total;

  // Acoustic formant-inspired heuristics:
  // A: strong mid-low + mid (F1 high, F2 mid)
  // O: strong low + mid, minimal high
  // U: concentrated low, low mid & high
  // E: balanced mid + high
  // I: high energy (F2/F3 bright) + low fundamental
  const scoreA = rMid * 1.35 + rLow * 0.35 - rHigh * 0.25;
  const scoreO = rLow * 0.85 + rMid * 0.65 - rHigh * 0.55;
  const scoreU = rLow * 1.30 - rMid * 0.35 - rHigh * 0.45;
  const scoreE = rMid * 0.72 + rHigh * 0.88 - rLow * 0.25;
  const scoreI = rHigh * 1.35 + rLow * 0.22 - rMid * 0.40;

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const rawScores = {
    A: clamp01(scoreA),
    I: clamp01(scoreI),
    U: clamp01(scoreU),
    E: clamp01(scoreE),
    O: clamp01(scoreO),
  };

  let bestVowel: VowelId = 'A';
  let bestVal = -1;
  (Object.keys(rawScores) as Array<keyof typeof rawScores>).forEach((k) => {
    if (rawScores[k] > bestVal) {
      bestVal = rawScores[k];
      bestVowel = k;
    }
  });

  const norm = Math.max(0.25, bestVal);
  return {
    volume: gated,
    activeVowel: bestVowel,
    visemes: {
      A: clamp01((rawScores.A / norm) * gated),
      I: clamp01((rawScores.I / norm) * gated),
      U: clamp01((rawScores.U / norm) * gated),
      E: clamp01((rawScores.E / norm) * gated),
      O: clamp01((rawScores.O / norm) * gated),
    },
    bands: [b0, b1, b2, b3, b4, b5],
  };
}

export class AudioLipSync {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private freqBuffer: Uint8Array<ArrayBuffer> | null = null;

  private active = false;
  private error: string | null = null;
  private noiseGate = 0.08;
  private gain = 1.75;

  private smoothVolume = 0;
  private smoothA = 0;
  private smoothI = 0;
  private smoothU = 0;
  private smoothE = 0;
  private smoothO = 0;
  private smoothBands: AudioBands = [0, 0, 0, 0, 0, 0];
  private latestVowel: VowelId = '-';

  public setNoiseGate(gate: number): void {
    this.noiseGate = Math.max(0.01, Math.min(0.5, gate));
  }

  public setGain(gain: number): void {
    this.gain = Math.max(0.5, Math.min(4.0, gain));
  }

  public isActive(): boolean {
    return this.active;
  }

  public getError(): string | null {
    return this.error;
  }

  public getTelemetry(): { volume: number; vowel: VowelId } {
    return { volume: this.smoothVolume, vowel: this.latestVowel };
  }

  public async start(): Promise<{ active: boolean; error: string | null }> {
    this.error = null;
    try {
      this.stop();
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Microphone capture is unavailable in this browser.');
      }

      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      this.ctx = new AudioContext();
      const source = this.ctx.createMediaStreamSource(this.stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.45;
      source.connect(this.analyser);

      this.freqBuffer = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
      this.active = true;
      return { active: true, error: null };
    } catch (err) {
      this.stop();
      const msg = err instanceof Error ? err.message : 'Unable to start microphone lip-sync.';
      this.error = msg.includes('Permission') || msg.includes('NotAllowed')
        ? 'Microphone permission denied. Allow mic access in your browser settings.'
        : msg;
      return { active: false, error: this.error };
    }
  }

  public stop(): void {
    this.active = false;
    this.smoothVolume = 0;
    this.latestVowel = '-';
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.analyser = null;
    this.freqBuffer = null;
  }

  public update(dt: number, outParams: AvatarParameters): boolean {
    if (!this.active || !this.analyser || !this.freqBuffer || !this.ctx) return false;

    this.analyser.getByteFrequencyData(this.freqBuffer);
    const result = analyzeSpectrumToVisemes(
      this.freqBuffer,
      this.ctx.sampleRate,
      this.noiseGate,
      this.gain
    );

    // Fast attack (~35ms) and smooth release (~90ms)
    const attackLambda = 28;
    const releaseLambda = 11;
    const envStep = (cur: number, target: number) => {
      const lambda = target > cur ? attackLambda : releaseLambda;
      return cur + (target - cur) * (1 - Math.exp(-lambda * Math.min(0.05, dt)));
    };

    this.smoothVolume = envStep(this.smoothVolume, result.volume);
    this.smoothA = envStep(this.smoothA, result.visemes.A);
    this.smoothI = envStep(this.smoothI, result.visemes.I);
    this.smoothU = envStep(this.smoothU, result.visemes.U);
    this.smoothE = envStep(this.smoothE, result.visemes.E);
    this.smoothO = envStep(this.smoothO, result.visemes.O);
    this.latestVowel = this.smoothVolume > 0.04 ? result.activeVowel : '-';

    for (let i = 0; i < 6; i++) {
      this.smoothBands[i] = envStep(this.smoothBands[i], result.bands[i]);
    }

    outParams.mouthOpen = Math.max(outParams.mouthOpen, Math.min(1, this.smoothVolume * 1.1));
    outParams.visemeA = Math.max(outParams.visemeA, this.smoothA);
    outParams.visemeI = Math.max(outParams.visemeI, this.smoothI);
    outParams.visemeU = Math.max(outParams.visemeU, this.smoothU);
    outParams.visemeE = Math.max(outParams.visemeE, this.smoothE);
    outParams.visemeO = Math.max(outParams.visemeO, this.smoothO);
    outParams.audioLevel = Math.max(outParams.audioLevel, this.smoothVolume);
    outParams.audioBands = [...this.smoothBands] as AudioBands;

    return this.smoothVolume > 0.04;
  }
}
