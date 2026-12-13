/**
 * One-Euro adaptive low-pass filter: eliminates jitter during slow poses
 * while staying snappy on fast head movements.
 */
export class OneEuroFilter {
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;
  private xPrev: number | null = null;
  private dxPrev = 0;

  constructor(minCutoff = 1.2, beta = 0.08, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  public setParams(minCutoff: number, beta: number): void {
    this.minCutoff = minCutoff;
    this.beta = beta;
  }

  public reset(): void {
    this.xPrev = null;
    this.dxPrev = 0;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1.0 / (2 * Math.PI * Math.max(0.001, cutoff));
    return 1.0 / (1.0 + tau / dt);
  }

  public filter(value: number, dt: number): number {
    if (!Number.isFinite(value)) return this.xPrev ?? 0;
    const safeDt = Math.max(1e-4, Math.min(0.25, Number.isFinite(dt) ? dt : 1 / 60));

    if (this.xPrev === null) {
      this.xPrev = value;
      this.dxPrev = 0;
      return value;
    }

    const dx = (value - this.xPrev) / safeDt;
    const aD = this.alpha(this.dCutoff, safeDt);
    const edx = aD * dx + (1 - aD) * this.dxPrev;

    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    const a = this.alpha(cutoff, safeDt);
    const filtered = a * value + (1 - a) * this.xPrev;

    this.xPrev = filtered;
    this.dxPrev = edx;
    return filtered;
  }
}

export function damp(current: number, target: number, lambda: number, dt: number): number {
  const safeDt = Math.max(0, Math.min(0.1, dt));
  return current + (target - current) * (1 - Math.exp(-lambda * safeDt));
}
