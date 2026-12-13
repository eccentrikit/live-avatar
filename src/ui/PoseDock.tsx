import { ArrowUp, Sparkles, Zap } from 'lucide-react';
import { PoseHandSide, PoseId } from '../types/avatar';
import { POSES, isSidedPose } from '../engine/poseController';

interface PoseDockProps {
  activePose: PoseId;
  activeHandSide: PoseHandSide;
  autoPose: boolean;
  cameraPoseActive: boolean;
  onSelectPose: (id: PoseId) => void;
  onToggleAutoPose: () => void;
  onTriggerBounce: () => void;
  onTriggerJump: () => void;
}

export function PoseDock({
  activePose,
  activeHandSide,
  autoPose,
  cameraPoseActive,
  onSelectPose,
  onToggleAutoPose,
  onTriggerBounce,
  onTriggerJump,
}: PoseDockProps) {
  return (
    <aside className="pose-dock" aria-label="Avatar poses and emotes">
      <div className="dock-rail-header">
        <span className="dock-rail-title">Poses</span>
        <button
          type="button"
          className={`pose-auto-btn ${autoPose ? 'active' : ''}`}
          onClick={onToggleAutoPose}
          title="Automatically switch body pose when changing expressions"
        >
          <Sparkles size={12} />
          <span>Auto-Pose</span>
        </button>
      </div>

      <span className="dock-divider" />

      <div className="pose-dock-list">
        {POSES.map((pose) => {
          const isActive = activePose === pose.id;
          const sideLabel =
            isActive && isSidedPose(pose.id)
              ? activeHandSide === 'left'
                ? ' (L)'
                : activeHandSide === 'both'
                  ? ' (L+R)'
                  : ' (R)'
              : '';
          return (
            <button
              key={pose.id}
              type="button"
              className={`pose-btn ${isActive ? 'active' : ''}`}
              onClick={() => onSelectPose(pose.id)}
              title={`${pose.label}${sideLabel} (Hotkey: ${pose.hotkey}) — ${pose.cameraHint}`}
            >
              <span className="hotkey-badge">{pose.hotkey}</span>
              <span className="pose-btn-label">
                {pose.label}
                {sideLabel && <span className="pose-side-tag">{sideLabel.trim()}</span>}
              </span>
              {pose.cameraCue && (
                <span
                  className={`pose-cam-cue ${cameraPoseActive ? 'live' : ''}`}
                  aria-hidden="true"
                >
                  {pose.cameraCue}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <span className="dock-divider" />

      <div className="pose-dock-actions">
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
    </aside>
  );
}
