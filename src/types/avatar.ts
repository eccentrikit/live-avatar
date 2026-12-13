export type PoseId =
  | 'idle'
  | 'wave'
  | 'peace'
  | 'thumbsup'
  | 'thinking'
  | 'flirty'
  | 'fierce'
  | 'shy';

export type PoseHandSide = 'left' | 'right' | 'both';

export type PoseTextureKey =
  | 'idle'
  | 'jump'
  | 'wave'
  | 'wave_left'
  | 'wave_both'
  | 'peace'
  | 'peace_left'
  | 'peace_both'
  | 'thumbsup'
  | 'thumbsup_left'
  | 'thumbsup_both'
  | 'thinking'
  | 'thinking_left'
  | 'thinking_both'
  | 'flirty'
  | 'flirty_left'
  | 'flirty_both'
  | 'fierce'
  | 'fierce_left'
  | 'fierce_both'
  | 'shy'
  | 'shy_left'
  | 'shy_both';

export type ExpressionId =
  | 'neutral'
  | 'smug'
  | 'happy'
  | 'surprised'
  | 'shy'
  | 'angry'
  | 'star'
  | 'wink'
  | 'heart';

export type StageBackground = 'studio' | 'green' | 'blue' | 'transparent';

export type CameraPreset = 'full' | 'bust' | 'closeup' | 'upper';

export type AudioBands = [number, number, number, number, number, number];

export interface AvatarParameters {
  headYaw: number;
  headPitch: number;
  headRoll: number;
  headX: number;
  headY: number;
  stageX: number;
  stageY: number;
  proximityZ: number;
  bodyYaw: number;
  bodyRoll: number;
  handWaveLeftX: number;
  handWaveLeftY: number;
  handWaveRightX: number;
  handWaveRightY: number;
  handsRaisedCount: number;
  breath: number;
  blinkLeft: number;
  blinkRight: number;
  eyeLookX: number;
  eyeLookY: number;
  eyeWide: number;
  eyeSquint: number;
  eyeHappy: number;
  browLeftY: number;
  browRightY: number;
  browFurrow: number;
  browInnerUp: number;
  mouthOpen: number;
  mouthSmile: number;
  mouthFrown: number;
  mouthSmirk: number;
  visemeA: number;
  visemeI: number;
  visemeU: number;
  visemeE: number;
  visemeO: number;
  catMouth: number;
  blush: number;
  starEyes: number;
  heartEyes: number;
  winkLeft: number;
  sweatDrop: number;
  sparkleAura: number;
  audioLevel: number;
  audioBands: AudioBands;
  excitement: number;
}

export interface ThemeConfig {
  id: string;
  name: string;
  hairColor: string;
  hairShadowColor: string;
  streakColor: string;
  streakShadowColor: string;
  eyeColor: string;
  eyeSecondaryColor: string;
  accentColor: string;
  jacketColor: string;
  jacketShadowColor: string;
  skinColor: string;
  skinShadowColor: string;
  lipColor: string;
  outlineColor: string;
}

export interface AccessoryConfig {
  neonGlow: boolean;
  cyberEars: boolean;
  earpieceEq: boolean;
  autoPose: boolean;
  stageMotion: boolean;
  stageMotionRange: number;
  parallaxDepth: number;
  physicsStrength: number;
  jiggleStrength: number;
}

export function createDefaultParameters(): AvatarParameters {
  return {
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    headX: 0,
    headY: 0,
    stageX: 0,
    stageY: 0,
    proximityZ: 0,
    bodyYaw: 0,
    bodyRoll: 0,
    handWaveLeftX: 0,
    handWaveLeftY: 0,
    handWaveRightX: 0,
    handWaveRightY: 0,
    handsRaisedCount: 0,
    breath: 0,
    blinkLeft: 0,
    blinkRight: 0,
    eyeLookX: 0,
    eyeLookY: 0,
    eyeWide: 0,
    eyeSquint: 0,
    eyeHappy: 0,
    browLeftY: 0,
    browRightY: 0,
    browFurrow: 0,
    browInnerUp: 0,
    mouthOpen: 0,
    mouthSmile: 0.22,
    mouthFrown: 0,
    mouthSmirk: 0.35,
    visemeA: 0,
    visemeI: 0,
    visemeU: 0,
    visemeE: 0,
    visemeO: 0,
    catMouth: 0,
    blush: 0.14,
    starEyes: 0,
    heartEyes: 0,
    winkLeft: 0,
    sweatDrop: 0,
    sparkleAura: 0,
    audioLevel: 0,
    audioBands: [0, 0, 0, 0, 0, 0],
    excitement: 0.25,
  };
}

export const DEFAULT_ACCESSORIES: AccessoryConfig = {
  neonGlow: true,
  cyberEars: false,
  earpieceEq: true,
  autoPose: true,
  stageMotion: true,
  stageMotionRange: 1.0,
  parallaxDepth: 1.0,
  physicsStrength: 1.0,
  jiggleStrength: 1.15,
};

export const THEME_PRESETS: ThemeConfig[] = [
  {
    id: 'crimson-noir',
    name: 'Sera — Crimson Noir',
    hairColor: '#1d1d28',
    hairShadowColor: '#0c0c14',
    streakColor: '#e62243',
    streakShadowColor: '#7a0e22',
    eyeColor: '#dc2626',
    eyeSecondaryColor: '#ff9b3d',
    accentColor: '#ff2442',
    jacketColor: '#20212b',
    jacketShadowColor: '#0e0f15',
    skinColor: '#fce1d6',
    skinShadowColor: '#dfa8a3',
    lipColor: '#e27b79',
    outlineColor: '#1c111a',
  },
  {
    id: 'silver-couture',
    name: 'Lyra — Silver Couture',
    hairColor: '#e6e8f2',
    hairShadowColor: '#989cba',
    streakColor: '#b49bff',
    streakShadowColor: '#6950b5',
    eyeColor: '#8b5cf6',
    eyeSecondaryColor: '#38bdf8',
    accentColor: '#63e6ff',
    jacketColor: '#202238',
    jacketShadowColor: '#111222',
    skinColor: '#fde5dc',
    skinShadowColor: '#ddb0b4',
    lipColor: '#d98899',
    outlineColor: '#221b33',
  },
  {
    id: 'gilded-obsidian',
    name: 'Nyx — Gilded Obsidian',
    hairColor: '#261c33',
    hairShadowColor: '#130c1c',
    streakColor: '#eab308',
    streakShadowColor: '#854d0e',
    eyeColor: '#d97706',
    eyeSecondaryColor: '#fde047',
    accentColor: '#f5b82e',
    jacketColor: '#181820',
    jacketShadowColor: '#0c0c12',
    skinColor: '#fbe0d2',
    skinShadowColor: '#d8a299',
    lipColor: '#d97a72',
    outlineColor: '#17111c',
  },
  {
    id: 'cyber-cyan',
    name: 'Nova — Cyber Cyan',
    hairColor: '#e2e8f0',
    hairShadowColor: '#8fa0ba',
    streakColor: '#06b6d4',
    streakShadowColor: '#0e7490',
    eyeColor: '#0ea5e9',
    eyeSecondaryColor: '#67e8f9',
    accentColor: '#00f0ff',
    jacketColor: '#1b2238',
    jacketShadowColor: '#0e1324',
    skinColor: '#fde4da',
    skinShadowColor: '#dba7aa',
    lipColor: '#df858b',
    outlineColor: '#161b2e',
  },
];
