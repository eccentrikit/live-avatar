import { ArrowUp, Sparkles, Zap } from 'lucide-react';
import { PoseId } from '../types/avatar';
import { POSES } from '../engine/poseController';

interface PoseDockProps {
  activePose: PoseId;
  autoPose: boolean;
  cameraPoseActive: boolean;
  onSelectPose: (id: PoseId) => void;
  onToggleAutoPose: () => void;
  onTriggerBounce: () => void;
  onTriggerJump: () => void;
}

export function PoseDock({
  activePose,
  autoPose,
  cameraPoseActive,
  onSelectPose,
  onToggleAutoPose,
  onTriggerBounce,
  onTriggerJump,
}: PoseDockProps) {
  return (
    <div className="pose-dock" aria-label="Avatar poses and emotes">
      <button
        type="button"
        className={`pose-auto-btn ${autoPose ? 'active' : ''}`}
        onClick={onToggleAutoPose}
        title="Automatically switch body pose when changing expressions"
      >
        <Sparkles size={12} />
        <span>Auto-Pose</span>
      </button>

      <span className="dock-divider" />

      {POSES.map((pose) => (
        <button
          key={pose.id}
          type="button"
          className={`pose-btn ${activePose === pose.id ? 'active' : ''}`}
          onClick={() => onSelectPose(pose.id)}
          title={`${pose.label} (Hotkey: ${pose.hotkey}) — ${pose.cameraHint}`}
        >
          <span className="hotkey-badge">{pose.hotkey}</span>
          <span>{pose.label}</span>
          {pose.cameraCue && (
            <span
              className={`pose-cam-cue ${cameraPoseActive ? 'live' : ''}`}
              aria-hidden="true"
            >
              {pose.cameraCue}
            </span>
          )}
        </button>
      ))}

      <span className="dock-divider" />

      <button
        type="button"
        className="pose-action-btn"
        onClick={onTriggerBounce}
        title="Bounce (Space)"
      >
        <Zap size={12} />
        <span>Bounce</span>
      </button>

      <button
        type="button"
        className="pose-action-btn"
        onClick={onTriggerJump}
        title="Jump (J)"
      >
        <ArrowUp size={12} />
        <span>Jump</span>
      </button>
    </div>
  );
}
