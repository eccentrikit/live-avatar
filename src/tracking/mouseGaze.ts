import { AvatarParameters } from '../types/avatar';
import { damp } from '../engine/filters';

export class MouseGazeTracker {
  private targetX = 0;
  private targetY = 0;
  private currentX = 0;
  private currentY = 0;
  private enabled = true;
  private bound = false;

  public bind(): void {
    if (this.bound) return;
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerdown', this.handlePointerMove);
    this.bound = true;
  }

  public unbind(): void {
    if (!this.bound) return;
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerdown', this.handlePointerMove);
    this.bound = false;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  private readonly handlePointerMove = (e: PointerEvent) => {
    if (!this.enabled) return;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.targetX = Math.max(-1, Math.min(1, (e.clientX / w) * 2 - 1));
    this.targetY = Math.max(-1, Math.min(1, -((e.clientY / h) * 2 - 1)));
  };

  public update(dt: number, outParams: AvatarParameters, webcamActive: boolean): void {
    if (!this.enabled || webcamActive) return;

    this.currentX = damp(this.currentX, this.targetX, 10, dt);
    this.currentY = damp(this.currentY, this.targetY, 10, dt);

    outParams.eyeLookX = this.currentX * 0.85;
    outParams.eyeLookY = this.currentY * 0.72;
    outParams.headYaw += this.currentX * 0.16;
    outParams.headPitch += this.currentY * 0.11;
    outParams.headRoll += -this.currentX * 0.04;
  }
}
