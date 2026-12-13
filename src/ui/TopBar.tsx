import {
  Camera,
  Crosshair,
  EyeOff,
  MessageSquare,
  Mic,
  MousePointer,
  SlidersHorizontal,
} from 'lucide-react';

import { CameraPreset } from '../types/avatar';

interface TopBarProps {
  webcamActive: boolean;
  webcamLoading: boolean;
  micActive: boolean;
  mouseGaze: boolean;
  demoTalk: boolean;
  drawerOpen: boolean;
  activeCamera: CameraPreset;
  onSelectCameraPreset: (preset: CameraPreset) => void;
  onToggleWebcam: () => void;
  onToggleMic: () => void;
  onToggleMouseGaze: () => void;
  onCalibrate: () => void;
  onToggleDemoTalk: () => void;
  onToggleDrawer: () => void;
  onEnterObsCleanMode: () => void;
}

export function TopBar({
  webcamActive,
  webcamLoading,
  micActive,
  mouseGaze,
  demoTalk,
  drawerOpen,
  activeCamera,
  onSelectCameraPreset,
  onToggleWebcam,
  onToggleMic,
  onToggleMouseGaze,
  onCalibrate,
  onToggleDemoTalk,
  onToggleDrawer,
  onEnterObsCleanMode,
}: TopBarProps) {
  return (
    <header className="top-bar">
      <div className="top-bar-group">
        <div className="brand-pill">
          <span className="brand-dot" />
          <span className="brand-label">SERA // STUDIO</span>
        </div>

        <button
          type="button"
          className={`pill-btn ${webcamActive ? 'active' : ''}`}
          disabled={webcamLoading}
          onClick={onToggleWebcam}
          title="Toggle local MediaPipe webcam face tracking"
        >
          <Camera size={14} />
          <span>{webcamLoading ? 'Loading...' : webcamActive ? 'Webcam On' : 'Webcam'}</span>
        </button>

        <button
          type="button"
          className={`pill-btn ${micActive ? 'active' : ''}`}
          onClick={onToggleMic}
          title="Toggle microphone vowel lip-sync"
        >
          <Mic size={14} />
          <span>{micActive ? 'Mic On' : 'Mic'}</span>
        </button>

        <button
          type="button"
          className={`pill-btn desktop-only ${mouseGaze ? 'active' : ''}`}
          onClick={onToggleMouseGaze}
          title="Follow cursor gaze when webcam is off"
        >
          <MousePointer size={14} />
          <span>Gaze</span>
        </button>

        {webcamActive && (
          <button
            type="button"
            className="pill-btn"
            onClick={onCalibrate}
            title="Recenter neutral head pose (C)"
          >
            <Crosshair size={14} />
            <span>Calibrate</span>
          </button>
        )}

        <button
          type="button"
          className={`pill-btn ${demoTalk ? 'active' : ''}`}
          onClick={onToggleDemoTalk}
          title="Simulate live speech visemes and reactive LEDs"
        >
          <MessageSquare size={14} />
          <span>Demo Talk</span>
        </button>
      </div>

      <div className="top-bar-group">
        <div className="cam-pill-group" role="group" aria-label="Camera framing">
          {(
            [
              ['full', 'Full'],
              ['bust', 'Bust'],
              ['closeup', 'Close-Up'],
            ] as const
          ).map(([preset, label]) => (
            <button
              key={preset}
              type="button"
              className={`cam-mini-btn ${activeCamera === preset ? 'active' : ''}`}
              onClick={() => onSelectCameraPreset(preset)}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className={`pill-btn ${drawerOpen ? 'active' : ''}`}
          onClick={onToggleDrawer}
          title="Open tracking, customization, and OBS panel"
        >
          <SlidersHorizontal size={14} />
          <span>Studio</span>
        </button>

        <button
          type="button"
          className="pill-btn desktop-only"
          onClick={onEnterObsCleanMode}
          title="Hide all UI for OBS capture (Shortcut: H)"
        >
          <EyeOff size={14} />
          <span>OBS Clean (H)</span>
        </button>
      </div>
    </header>
  );
}
