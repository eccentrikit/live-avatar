import { ArrowUp, Flame, Zap } from 'lucide-react';

interface ExcitementMeterProps {
  liveExcitement: number;
  baseExcitement: number;
  onChangeBaseExcitement: (value: number) => void;
  onTriggerBounce: () => void;
  onTriggerJump: () => void;
}

function getExcitementTier(pct: number): { label: string; className: string } {
  if (pct >= 85) return { label: 'Overdrive', className: 'overdrive' };
  if (pct >= 60) return { label: 'Hyped', className: 'hyped' };
  if (pct >= 30) return { label: 'Flirty', className: 'flirty' };
  return { label: 'Chill', className: 'chill' };
}

export function ExcitementMeter({
  liveExcitement,
  baseExcitement,
  onChangeBaseExcitement,
  onTriggerBounce,
  onTriggerJump,
}: ExcitementMeterProps) {
  const clamped = Math.max(0, Math.min(1, liveExcitement));
  const pct = Math.round(clamped * 100);
  const tier = getExcitementTier(pct);

  return (
    <section className="excitement-panel" aria-label="Excitement meter">
      <div className="excitement-header">
        <div className="excitement-title">
          <Flame size={13} className="excitement-flame" />
          <span>EXCITEMENT</span>
        </div>
        <div className="excitement-badges">
          <span className={`excitement-tier ${tier.className}`}>{tier.label}</span>
          <span className="excitement-pct">{pct}%</span>
        </div>
      </div>

      <div className="excitement-bar-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div
          className={`excitement-bar-fill ${pct >= 75 ? 'overdrive' : ''}`}
          style={{ width: `${pct}%` }}
        />
      </div>

      <label className="slider-field excitement-slider excitement-base-wrap">
        <span className="slider-header">
          <span>Base Level</span>
          <span className="slider-val">{Math.round(baseExcitement * 100)}%</span>
        </span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={baseExcitement}
          aria-label="Excitement Base Level"
          onChange={(e) => onChangeBaseExcitement(parseFloat(e.target.value))}
        />
      </label>

      <div className="excitement-actions">
        <button
          type="button"
          className="bounce-trigger-btn"
          onClick={onTriggerBounce}
          title="Inject bounce impulse & boost Excitement (Space)"
        >
          <Zap size={13} />
          <span>Bounce! (Space)</span>
        </button>
        <button
          type="button"
          className="bounce-trigger-btn"
          onClick={onTriggerJump}
          title="Launch full-body stage jump with landing squash & bounce (J)"
        >
          <ArrowUp size={13} />
          <span>Jump! (J)</span>
        </button>
      </div>
    </section>
  );
}
