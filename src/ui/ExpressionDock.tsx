import { ExpressionId } from '../types/avatar';
import { EXPRESSIONS } from '../engine/expressions';

interface ExpressionDockProps {
  activeExpression: ExpressionId;
  onSelectExpression: (id: ExpressionId) => void;
}

export function ExpressionDock({
  activeExpression,
  onSelectExpression,
}: ExpressionDockProps) {
  return (
    <nav className="expression-dock" aria-label="Avatar expressions">
      {EXPRESSIONS.map((expr) => (
        <button
          key={expr.id}
          type="button"
          className={`expr-btn ${activeExpression === expr.id ? 'active' : ''}`}
          onClick={() => onSelectExpression(expr.id)}
        >
          <span className="hotkey-badge">{expr.hotkey}</span>
          <span>{expr.label}</span>
        </button>
      ))}
    </nav>
  );
}
