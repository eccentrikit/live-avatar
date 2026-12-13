import { ExpressionId } from '../types/avatar';
import { EXPRESSIONS } from '../engine/expressions';

interface ExpressionDockProps {
  activeExpression: ExpressionId;
  hidden?: boolean;
  onSelectExpression: (id: ExpressionId) => void;
}

export function ExpressionDock({
  activeExpression,
  hidden = false,
  onSelectExpression,
}: ExpressionDockProps) {
  return (
    <nav
      className={`expression-dock ${hidden ? 'rail-hidden' : ''}`}
      aria-label="Avatar expressions"
    >
      <div className="dock-rail-header">
        <span className="dock-rail-title">Expressions</span>
      </div>

      <div className="expression-dock-list">
        {EXPRESSIONS.map((expr) => (
          <button
            key={expr.id}
            type="button"
            className={`expr-btn ${activeExpression === expr.id ? 'active' : ''}`}
            onClick={() => onSelectExpression(expr.id)}
          >
            <span className="hotkey-badge">{expr.hotkey}</span>
            <span className="expr-btn-label">{expr.label}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}
