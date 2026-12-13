import { AvatarParameters, ExpressionId } from '../types/avatar';
import { damp } from './filters';

export interface ExpressionMeta {
  id: ExpressionId;
  label: string;
  hotkey: string;
  overrides: Partial<AvatarParameters>;
}

export const EXPRESSIONS: ExpressionMeta[] = [
  {
    id: 'neutral',
    label: 'Neutral',
    hotkey: '1',
    overrides: {
      mouthSmile: 0.22,
      mouthSmirk: 0.35,
      blush: 0.14,
    },
  },
  {
    id: 'smug',
    label: 'Smug',
    hotkey: '2',
    overrides: {
      eyeSquint: 0.42,
      browLeftY: 0.28,
      browRightY: -0.15,
      mouthSmile: 0.45,
      mouthSmirk: 0.85,
      blush: 0.18,
    },
  },
  {
    id: 'happy',
    label: 'Happy',
    hotkey: '3',
    overrides: {
      eyeHappy: 0.92,
      browLeftY: 0.32,
      browRightY: 0.32,
      mouthSmile: 0.95,
      mouthOpen: 0.38,
      visemeA: 0.35,
      blush: 0.45,
    },
  },
  {
    id: 'surprised',
    label: 'Surprised',
    hotkey: '4',
    overrides: {
      eyeWide: 0.9,
      browLeftY: 0.72,
      browRightY: 0.72,
      mouthOpen: 0.56,
      visemeO: 0.75,
      mouthSmirk: 0,
      mouthSmile: 0,
    },
  },
  {
    id: 'shy',
    label: 'Shy',
    hotkey: '5',
    overrides: {
      eyeSquint: 0.18,
      browInnerUp: 0.72,
      browLeftY: 0.15,
      browRightY: 0.15,
      mouthSmile: 0.18,
      mouthSmirk: 0,
      catMouth: 0.45,
      blush: 0.88,
      sweatDrop: 0.85,
    },
  },
  {
    id: 'angry',
    label: 'Fierce',
    hotkey: '6',
    overrides: {
      browFurrow: 0.9,
      browLeftY: -0.28,
      browRightY: -0.28,
      eyeSquint: 0.34,
      mouthFrown: 0.68,
      mouthSmirk: 0.25,
      mouthSmile: 0,
    },
  },
  {
    id: 'star',
    label: 'Star-Eyed',
    hotkey: '7',
    overrides: {
      eyeWide: 0.38,
      browLeftY: 0.45,
      browRightY: 0.45,
      mouthSmile: 0.88,
      mouthOpen: 0.42,
      visemeA: 0.35,
      starEyes: 1.0,
      sparkleAura: 1.0,
      blush: 0.52,
    },
  },
  {
    id: 'wink',
    label: 'Wink',
    hotkey: '8',
    overrides: {
      winkLeft: 1.0,
      browLeftY: 0.22,
      browRightY: 0.12,
      mouthSmile: 0.65,
      mouthSmirk: 0.55,
      blush: 0.36,
    },
  },
  {
    id: 'heart',
    label: 'Heart-Eyes',
    hotkey: '9',
    overrides: {
      heartEyes: 1.0,
      eyeWide: 0.32,
      browLeftY: 0.28,
      browRightY: 0.28,
      mouthSmile: 0.78,
      mouthOpen: 0.32,
      visemeA: 0.28,
      blush: 0.72,
      sparkleAura: 0.85,
    },
  },
];

const BLEND_KEYS: Array<keyof AvatarParameters> = [
  'eyeWide',
  'eyeSquint',
  'eyeHappy',
  'winkLeft',
  'browLeftY',
  'browRightY',
  'browFurrow',
  'browInnerUp',
  'mouthOpen',
  'mouthSmile',
  'mouthFrown',
  'mouthSmirk',
  'visemeA',
  'visemeO',
  'catMouth',
  'blush',
  'starEyes',
  'heartEyes',
  'sweatDrop',
  'sparkleAura',
];

export class ExpressionController {
  private activeId: ExpressionId = 'neutral';
  private readonly currentWeights: Record<string, number> = {};

  constructor() {
    for (const k of BLEND_KEYS) {
      this.currentWeights[k] = 0;
    }
    this.setExpression('neutral');
  }

  public getActiveExpression(): ExpressionId {
    return this.activeId;
  }

  public setExpression(id: ExpressionId): void {
    this.activeId = id;
  }

  public reset(): void {
    this.activeId = 'neutral';
  }

  public update(dt: number, targetParams: AvatarParameters, isSpeaking: boolean): void {
    const preset = EXPRESSIONS.find((e) => e.id === this.activeId) ?? EXPRESSIONS[0];
    const lambda = 11;

    for (const key of BLEND_KEYS) {
      const targetVal = (preset.overrides[key] as number | undefined) ?? 0;
      const nextVal = damp(this.currentWeights[key] ?? 0, targetVal, lambda, dt);
      this.currentWeights[key] = nextVal;

      if (key === 'mouthOpen' || key === 'visemeA' || key === 'visemeO') {
        if (!isSpeaking && this.activeId !== 'neutral') {
          (targetParams[key] as number) = Math.max(targetParams[key] as number, nextVal);
        }
      } else if (this.activeId !== 'neutral' || key === 'mouthSmirk' || key === 'mouthSmile' || key === 'blush') {
        (targetParams[key] as number) = Math.max(targetParams[key] as number, nextVal);
      }
    }

    if (this.activeId === 'angry') {
      targetParams.mouthSmile = this.currentWeights.mouthSmile;
    }
    if (this.activeId === 'surprised' || this.activeId === 'shy') {
      targetParams.mouthSmirk = this.currentWeights.mouthSmirk;
    }
  }
}
