import { useState } from 'react';
import { Activity, Check, Copy, Palette, Video, X } from 'lucide-react';
import {
  AccessoryConfig,
  CameraPreset,
  StageBackground,
  THEME_PRESETS,
  ThemeConfig,
} from '../types/avatar';
import { CameraDeviceInfo, CameraPoseTelemetry, GestureEngineState } from '../tracking/faceTracker';
import { MotionStateLabel } from '../engine/bodyMotionController';
import { VowelId } from '../tracking/audioLipSync';

const GESTURE_ENGINE_LABELS: Record<GestureEngineState, string> = {
  ready: 'Hand + Face',
  loading: 'Loading Hands...',
  'face-only': 'Face Cues',
  off: 'Off',
};

type TabId = 'tracking' | 'customize' | 'stage';

interface StudioDrawerProps {
  webcamActive: boolean;
  webcamLoading: boolean;
  webcamError: string | null;
  cameraDevices: CameraDeviceInfo[];
  selectedCameraId: string;
  mirrorWebcam: boolean;
  smoothing: number;
  sensitivity: number;
  blinkSensitivity: number;
  cameraPoseEnabled: boolean;
  cameraPoseTelemetry: CameraPoseTelemetry;
  motionLabel: MotionStateLabel;
  previewCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  onToggleWebcam: () => void;
  onSelectCamera: (id: string) => void;
  onCalibrate: () => void;
  onChangeMirror: (v: boolean) => void;
  onChangeSmoothing: (v: number) => void;
  onChangeSensitivity: (v: number) => void;
  onChangeBlinkSensitivity: (v: number) => void;
  onChangeCameraPose: (v: boolean) => void;

  micActive: boolean;
  micError: string | null;
  micVolume: number;
  activeVowel: VowelId;
  noiseGate: number;
  micGain: number;
  onToggleMic: () => void;
  onChangeNoiseGate: (v: number) => void;
  onChangeMicGain: (v: number) => void;

  theme: ThemeConfig;
  accessories: AccessoryConfig;
  onSelectThemePreset: (preset: ThemeConfig) => void;
  onUpdateAccentColor: (value: string) => void;
  onUpdateAccessories: (patch: Partial<AccessoryConfig>) => void;

  stageBackground: StageBackground;
  onChangeBackground: (bg: StageBackground) => void;
  onSelectCameraPreset: (preset: CameraPreset) => void;
  onClose?: () => void;
}

export function StudioDrawer(props: StudioDrawerProps) {
  const [tab, setTab] = useState<TabId>('tracking');
  const [copiedUrl, setCopiedUrl] = useState(false);

  const handleCopyObsUrl = async () => {
    const url = new URL(window.location.href);
    url.searchParams.set('obs', '1');
    url.searchParams.set('bg', props.stageBackground);
    url.searchParams.set('theme', props.theme.id);
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // Ignore clipboard rejection
    }
  };

  return (
    <aside className="studio-drawer">
      <div className="drawer-tabs">
        <button
          type="button"
          className={`drawer-tab ${tab === 'tracking' ? 'active' : ''}`}
          onClick={() => setTab('tracking')}
        >
          <Activity size={13} />
          <span>Tracking</span>
        </button>
        <button
          type="button"
          className={`drawer-tab ${tab === 'customize' ? 'active' : ''}`}
          onClick={() => setTab('customize')}
        >
          <Palette size={13} />
          <span>Customize</span>
        </button>
        <button
          type="button"
          className={`drawer-tab ${tab === 'stage' ? 'active' : ''}`}
          onClick={() => setTab('stage')}
        >
          <Video size={13} />
          <span>Stage / OBS</span>
        </button>
        {props.onClose && (
          <button
            type="button"
            className="drawer-close-btn"
            onClick={props.onClose}
            title="Close Studio panel"
            aria-label="Close Studio panel"
          >
            <X size={14} />
          </button>
        )}
      </div>

      <div className="drawer-body">
        {tab === 'tracking' && (
          <>
            <div className="drawer-section">
              <div className="section-title">
                <span>Webcam Face Tracking</span>
                <button
                  type="button"
                  className={`toggle-btn ${props.webcamActive ? 'on' : ''}`}
                  disabled={props.webcamLoading}
                  onClick={props.onToggleWebcam}
                >
                  {props.webcamLoading ? 'Starting...' : props.webcamActive ? 'Active' : 'Off'}
                </button>
              </div>

              {props.webcamError && <div className="status-banner">{props.webcamError}</div>}

              {props.cameraDevices.length > 0 && (
                <select
                  className="studio-select"
                  value={props.selectedCameraId}
                  onChange={(e) => props.onSelectCamera(e.target.value)}
                >
                  {props.cameraDevices.map((cam) => (
                    <option key={cam.deviceId} value={cam.deviceId}>
                      {cam.label}
                    </option>
                  ))}
                </select>
              )}

              <canvas
                ref={props.previewCanvasRef}
                width={280}
                height={140}
                className="preview-canvas"
              />

              <div className="control-row">
                <button type="button" className="pill-btn" onClick={props.onCalibrate}>
                  Recenter Neutral
                </button>
                <button
                  type="button"
                  className={`toggle-btn ${props.mirrorWebcam ? 'on' : ''}`}
                  onClick={() => props.onChangeMirror(!props.mirrorWebcam)}
                >
                  Mirror: {props.mirrorWebcam ? 'On' : 'Off'}
                </button>
              </div>

              <div className="camera-pose-card">
                <div className="control-row">
                  <span className="camera-pose-title">Camera Auto-Pose</span>
                  <div className="camera-pose-actions">
                    <span className="gesture-status">
                      {GESTURE_ENGINE_LABELS[props.cameraPoseTelemetry.gestureState]}
                    </span>
                    <button
                      type="button"
                      className={`toggle-btn ${props.cameraPoseEnabled ? 'on' : ''}`}
                      onClick={() => props.onChangeCameraPose(!props.cameraPoseEnabled)}
                    >
                      {props.cameraPoseEnabled ? 'On' : 'Off'}
                    </button>
                  </div>
                </div>

                {props.webcamActive && props.cameraPoseEnabled && (
                  <div className="control-row">
                    <span className="gesture-label">Detected:</span>
                    <span className="cue-pill">
                      {props.cameraPoseTelemetry.activeLabel ||
                        props.cameraPoseTelemetry.candidateLabel ||
                        'Neutral'}
                    </span>
                  </div>
                )}

                <div className="camera-actions-grid">
                  <div className="camera-action-chip"><span>✋ 1 Hand</span><span>Wave (follows)</span></div>
                  <div className="camera-action-chip"><span>🙌 2 Hands</span><span>Both Up</span></div>
                  <div className="camera-action-chip"><span>✌️ / 😊</span><span>Peace</span></div>
                  <div className="camera-action-chip"><span>👍 / 😉</span><span>Flirty</span></div>
                  <div className="camera-action-chip"><span>✊ / 😠</span><span>Fierce</span></div>
                  <div className="camera-action-chip"><span>👎 / 😳</span><span>Shy</span></div>
                </div>
                <div className="gesture-guide">
                  Stand = neutral · Jump / Crouch / Lean = Stage Move
                </div>
              </div>

              <div className="camera-pose-card">
                <div className="control-row">
                  <span className="camera-pose-title">Stage Movement (Jump / Move)</span>
                  <div className="camera-pose-actions">
                    <span className="gesture-status">
                      {!props.accessories.stageMotion
                        ? 'Off'
                        : props.webcamActive
                          ? props.motionLabel
                          : 'Ready'}
                    </span>
                    <button
                      type="button"
                      className={`toggle-btn ${props.accessories.stageMotion ? 'on' : ''}`}
                      onClick={() =>
                        props.onUpdateAccessories({ stageMotion: !props.accessories.stageMotion })
                      }
                    >
                      {props.accessories.stageMotion ? 'On' : 'Off'}
                    </button>
                  </div>
                </div>

                {props.accessories.stageMotion && (
                  <label className="slider-field">
                    <span className="slider-header">
                      <span>Movement Range</span>
                      <span className="slider-val">
                        {Math.round(props.accessories.stageMotionRange * 100)}%
                      </span>
                    </span>
                    <input
                      type="range"
                      min={0.3}
                      max={1.6}
                      step={0.05}
                      value={props.accessories.stageMotionRange}
                      onChange={(e) =>
                        props.onUpdateAccessories({ stageMotionRange: parseFloat(e.target.value) })
                      }
                    />
                  </label>
                )}
              </div>

              <label className="slider-field">
                <span className="slider-header">
                  <span>Smoothing</span>
                  <span className="slider-val">{Math.round(props.smoothing * 100)}%</span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={props.smoothing}
                  onChange={(e) => props.onChangeSmoothing(parseFloat(e.target.value))}
                />
              </label>

              <label className="slider-field">
                <span className="slider-header">
                  <span>Head Sensitivity</span>
                  <span className="slider-val">{props.sensitivity.toFixed(2)}x</span>
                </span>
                <input
                  type="range"
                  min={0.5}
                  max={1.6}
                  step={0.05}
                  value={props.sensitivity}
                  onChange={(e) => props.onChangeSensitivity(parseFloat(e.target.value))}
                />
              </label>

              <label className="slider-field">
                <span className="slider-header">
                  <span>Blink Sensitivity</span>
                  <span className="slider-val">{Math.round(props.blinkSensitivity * 100)}%</span>
                </span>
                <input
                  type="range"
                  min={0.5}
                  max={1.5}
                  step={0.05}
                  value={props.blinkSensitivity}
                  onChange={(e) => props.onChangeBlinkSensitivity(parseFloat(e.target.value))}
                />
              </label>

              <div className="tracking-tip">
                Tip: Auto-calibrates your open eyes automatically. Keep eyes relaxed and click{' '}
                <strong>Recenter Neutral (C)</strong> anytime.
              </div>
            </div>

            <div className="drawer-section">
              <div className="section-title">
                <span>Microphone Lip-Sync</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className="vowel-pill">Vowel: {props.activeVowel}</span>
                  <button
                    type="button"
                    className={`toggle-btn ${props.micActive ? 'on' : ''}`}
                    onClick={props.onToggleMic}
                  >
                    {props.micActive ? 'Active' : 'Off'}
                  </button>
                </div>
              </div>

              {props.micError && <div className="status-banner">{props.micError}</div>}

              <div className="meter-track">
                <div
                  className="meter-fill"
                  style={{ width: `${Math.min(100, Math.round(props.micVolume * 100))}%` }}
                />
                <div
                  className="meter-gate"
                  style={{ left: `${Math.round(props.noiseGate * 100)}%` }}
                />
              </div>

              <label className="slider-field">
                <span className="slider-header">
                  <span>Noise Gate</span>
                  <span className="slider-val">{Math.round(props.noiseGate * 100)}%</span>
                </span>
                <input
                  type="range"
                  min={0.02}
                  max={0.4}
                  step={0.01}
                  value={props.noiseGate}
                  onChange={(e) => props.onChangeNoiseGate(parseFloat(e.target.value))}
                />
              </label>

              <label className="slider-field">
                <span className="slider-header">
                  <span>Mic Gain</span>
                  <span className="slider-val">{props.micGain.toFixed(2)}x</span>
                </span>
                <input
                  type="range"
                  min={0.6}
                  max={3.5}
                  step={0.05}
                  value={props.micGain}
                  onChange={(e) => props.onChangeMicGain(parseFloat(e.target.value))}
                />
              </label>
            </div>
          </>
        )}

        {tab === 'customize' && (
          <>
            <div className="drawer-section">
              <div className="section-title">
                <span>Theme Presets</span>
              </div>
              <div className="preset-grid">
                {THEME_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`preset-card ${props.theme.id === preset.id ? 'active' : ''}`}
                    onClick={() => props.onSelectThemePreset(preset)}
                  >
                    <span
                      className="swatch-dot"
                      style={{
                        background: `linear-gradient(135deg, ${preset.hairColor}, ${preset.accentColor})`,
                      }}
                    />
                    <span>{preset.name}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="drawer-section">
              <div className="section-title">
                <span>Live Accent & Glow</span>
              </div>
              <label className="color-chip">
                <span>Eyes, Streaks & Neon Piping</span>
                <input
                  type="color"
                  value={props.theme.accentColor}
                  onChange={(e) => props.onUpdateAccentColor(e.target.value)}
                />
              </label>
            </div>

            <div className="drawer-section">
              <div className="section-title">
                <span>2.5D Rig & Accessories</span>
              </div>

              {(
                [
                  ['neonGlow', 'Neon Audio Glow'],
                  ['earpieceEq', 'Earpiece Equalizer'],
                  ['cyberEars', 'Hologram Cat-Ears'],
                ] as const
              ).map(([key, label]) => (
                <div className="control-row" key={key}>
                  <span>{label}</span>
                  <button
                    type="button"
                    className={`toggle-btn ${props.accessories[key] ? 'on' : ''}`}
                    onClick={() => props.onUpdateAccessories({ [key]: !props.accessories[key] })}
                  >
                    {props.accessories[key] ? 'On' : 'Off'}
                  </button>
                </div>
              ))}

              <label className="slider-field">
                <span className="slider-header">
                  <span>2.5D Parallax Depth</span>
                  <span className="slider-val">{props.accessories.parallaxDepth.toFixed(2)}x</span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={1.8}
                  step={0.05}
                  value={props.accessories.parallaxDepth}
                  onChange={(e) =>
                    props.onUpdateAccessories({ parallaxDepth: parseFloat(e.target.value) })
                  }
                />
              </label>

              <label className="slider-field">
                <span className="slider-header">
                  <span>Hair Physics</span>
                  <span className="slider-val">{props.accessories.physicsStrength.toFixed(2)}x</span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={1.8}
                  step={0.05}
                  value={props.accessories.physicsStrength}
                  onChange={(e) =>
                    props.onUpdateAccessories({ physicsStrength: parseFloat(e.target.value) })
                  }
                />
              </label>

              <label className="slider-field">
                <span className="slider-header">
                  <span>Bounce &amp; Jiggle Physics</span>
                  <span className="slider-val">{props.accessories.jiggleStrength.toFixed(2)}x</span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={2.2}
                  step={0.05}
                  value={props.accessories.jiggleStrength}
                  onChange={(e) =>
                    props.onUpdateAccessories({ jiggleStrength: parseFloat(e.target.value) })
                  }
                />
              </label>
            </div>
          </>
        )}

        {tab === 'stage' && (
          <>
            <div className="drawer-section">
              <div className="section-title">
                <span>Stage Background</span>
              </div>
              <div className="preset-grid">
                {(
                  [
                    ['studio', 'Cyber Studio', '#1c1220'],
                    ['green', 'Chroma Green', '#00ff00'],
                    ['blue', 'Chroma Blue', '#0000ff'],
                    ['transparent', 'Transparent', 'transparent'],
                  ] as const
                ).map(([id, label, color]) => (
                  <button
                    key={id}
                    type="button"
                    className={`preset-card ${props.stageBackground === id ? 'active' : ''}`}
                    onClick={() => props.onChangeBackground(id)}
                  >
                    <span
                      className="swatch-dot"
                      style={{
                        background:
                          color === 'transparent'
                            ? 'repeating-conic-gradient(#555 0% 25%, #222 0% 50%) 50% / 10px 10px'
                            : color,
                      }}
                    />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="drawer-section">
              <div className="section-title">
                <span>Camera Framing</span>
              </div>
              <div className="control-row">
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => props.onSelectCameraPreset('full')}
                >
                  Full Body
                </button>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => props.onSelectCameraPreset('upper')}
                >
                  Upper
                </button>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => props.onSelectCameraPreset('bust')}
                >
                  Bust
                </button>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => props.onSelectCameraPreset('closeup')}
                >
                  Close-Up
                </button>
              </div>
            </div>

            <div className="drawer-section">
              <div className="section-title">
                <span>OBS Browser Source</span>
              </div>
              <button
                type="button"
                className="pill-btn active"
                style={{ justifyContent: 'center' }}
                onClick={handleCopyObsUrl}
              >
                {copiedUrl ? <Check size={14} /> : <Copy size={14} />}
                <span>{copiedUrl ? 'Copied OBS URL!' : 'Copy OBS Browser Source URL'}</span>
              </button>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.4 }}>
                Encodes transparent/chroma background and current theme with all studio controls hidden.
              </span>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
