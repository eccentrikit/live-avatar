import * as THREE from 'three';
import {
  AccessoryConfig,
  AvatarParameters,
  CameraPreset,
  PoseHandSide,
  PoseId,
  StageBackground,
  ThemeConfig,
} from '../types/avatar';
import { AvatarTouchZone, Live2DAvatarRig } from '../avatar/Live2DAvatarRig';
import { MotionStateLabel } from './bodyMotionController';
import { damp } from './filters';

export type AvatarTouchGesture = 'tap' | 'double-tap' | 'flick-up';

export interface AvatarTouchEvent {
  zone: AvatarTouchZone;
  gesture: AvatarTouchGesture;
  clientX: number;
  clientY: number;
}

interface CameraFrameTarget {
  distance: number;
  targetY: number;
}

const CAMERA_PRESETS: Record<CameraPreset, CameraFrameTarget> = {
  full: { distance: 10.75, targetY: -0.44 },
  upper: { distance: 5.75, targetY: 0.86 },
  bust: { distance: 4.25, targetY: 1.18 },
  closeup: { distance: 2.65, targetY: 1.56 },
};

export class AvatarScene {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly rig: Live2DAvatarRig;
  private motesPoints: THREE.Points | null = null;
  private motesGeom: THREE.BufferGeometry | null = null;
  private motesMat: THREE.ShaderMaterial | null = null;

  private readonly targetCam: CameraFrameTarget = { ...CAMERA_PRESETS.full };
  private readonly currentCam: CameraFrameTarget = { ...CAMERA_PRESETS.full };

  private rafId: number | null = null;
  private lastTime = performance.now();
  private elapsed = 0;
  private disposed = false;

  private readonly onFrameCallback: (dt: number) => AvatarParameters;
  private onAvatarTouch: ((ev: AvatarTouchEvent) => void) | null = null;

  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly activePointers = new Map<number, { x: number; y: number }>();
  private pinchStartDist = 0;
  private pinchStartCamDist = CAMERA_PRESETS.full.distance;
  private touchCandidate: {
    pointerId: number;
    startX: number;
    startY: number;
    startTime: number;
    zone: AvatarTouchZone;
  } | null = null;
  private lastTapTime = 0;

  constructor(
    container: HTMLElement,
    initialTheme: ThemeConfig,
    initialAccessories: AccessoryConfig,
    onFrame: (dt: number) => AvatarParameters
  ) {
    this.container = container;
    this.onFrameCallback = onFrame;

    this.scene = new THREE.Scene();

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 50);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';

    container.appendChild(this.renderer.domElement);

    this.rig = new Live2DAvatarRig(initialTheme, initialAccessories);
    this.scene.add(this.rig.root);
    this.buildAmbientCyberMotes(initialTheme.accentColor);
    void this.rig.load().catch((err) => {
      console.error('Failed to load Live2D avatar assets:', err);
    });

    this.updateCameraTransform(1);
    this.bindEvents();
    this.startLoop();
  }

  private buildAmbientCyberMotes(accentColor: string): void {
    const count = 36;
    const positions = new Float32Array(count * 3);
    const seeds = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      // Deterministic golden-ratio-style distribution behind the avatar stage
      const h1 = Math.sin(i * 12.9898 + 1.2) * 43758.5453;
      const h2 = Math.sin(i * 78.233 + 3.4) * 43758.5453;
      const h3 = Math.sin(i * 39.425 + 5.6) * 43758.5453;
      const fx = h1 - Math.floor(h1);
      const fy = h2 - Math.floor(h2);
      const fz = h3 - Math.floor(h3);

      positions[i * 3] = (fx - 0.5) * 4.8;
      positions[i * 3 + 1] = -2.7 + fy * 4.8;
      positions[i * 3 + 2] = -1.6 + fz * 1.1;
      seeds[i] = fz * Math.PI * 2;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uColor: { value: new THREE.Color(accentColor) },
        uTime: { value: 0 },
        uEnergy: { value: 0.25 },
      },
      vertexShader: /* glsl */ `
        attribute float aSeed;
        uniform float uTime;
        uniform float uEnergy;
        varying float vAlpha;

        void main() {
          vec3 p = position;
          p.y = mod(p.y + 2.7 + uTime * (0.08 + uEnergy * 0.06), 4.8) - 2.7;
          p.x += sin(uTime * 0.65 + aSeed) * 0.14;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          float twinkle = 0.45 + 0.55 * sin(uTime * 1.8 + aSeed * 2.0);
          vAlpha = (0.14 + uEnergy * 0.28) * twinkle;
          gl_PointSize = clamp((16.0 + uEnergy * 10.0) / max(1.0, -mv.z), 2.5, 9.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying float vAlpha;

        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float r2 = dot(c, c) * 4.0;
          if (r2 > 1.0) discard;
          float soft = exp(-r2 * 2.6);
          gl_FragColor = vec4(mix(uColor, vec3(1.0), soft * 0.35), soft * vAlpha);
        }
      `,
    });

    const pts = new THREE.Points(geom, mat);
    pts.renderOrder = -3;
    this.motesGeom = geom;
    this.motesMat = mat;
    this.motesPoints = pts;
    this.scene.add(pts);
  }

  private bindEvents(): void {
    const canvas = this.renderer.domElement;
    canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('pointermove', this.handlePointerMove);
    canvas.addEventListener('pointerup', this.handlePointerUp);
    canvas.addEventListener('pointercancel', this.handlePointerCancel);
    window.addEventListener('resize', this.handleResize);
  }

  private unbindEvents(): void {
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('wheel', this.handleWheel);
    canvas.removeEventListener('pointerdown', this.handlePointerDown);
    canvas.removeEventListener('pointermove', this.handlePointerMove);
    canvas.removeEventListener('pointerup', this.handlePointerUp);
    canvas.removeEventListener('pointercancel', this.handlePointerCancel);
    window.removeEventListener('resize', this.handleResize);
  }

  public setOnAvatarTouch(cb: ((ev: AvatarTouchEvent) => void) | null): void {
    this.onAvatarTouch = cb;
  }

  private getPinchDistance(): number {
    const pts = Array.from(this.activePointers.values());
    if (pts.length < 2) return 0;
    return Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
  }

  private readonly handlePointerDown = (e: PointerEvent) => {
    this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.activePointers.size >= 2) {
      this.touchCandidate = null;
      this.pinchStartDist = Math.max(10, this.getPinchDistance());
      this.pinchStartCamDist = this.targetCam.distance;
      return;
    }

    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    this.ndc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const hit = this.rig.hitTest(this.raycaster);
    if (hit) {
      this.touchCandidate = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startTime: performance.now(),
        zone: hit.zone,
      };
    } else {
      this.touchCandidate = null;
    }
  };

  private readonly handlePointerMove = (e: PointerEvent) => {
    if (!this.activePointers.has(e.pointerId)) return;
    this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.activePointers.size === 2 && this.pinchStartDist > 0) {
      const dist = this.getPinchDistance();
      if (dist > 0) {
        const scale = this.pinchStartDist / dist;
        this.targetCam.distance = THREE.MathUtils.clamp(
          this.pinchStartCamDist * scale,
          2.1,
          12.5
        );
      }
    }
  };

  private readonly handlePointerUp = (e: PointerEvent) => {
    this.activePointers.delete(e.pointerId);
    if (this.activePointers.size < 2) {
      this.pinchStartDist = 0;
    }

    const cand = this.touchCandidate;
    if (!cand || cand.pointerId !== e.pointerId) return;
    this.touchCandidate = null;

    const now = performance.now();
    const elapsed = now - cand.startTime;
    const dx = e.clientX - cand.startX;
    const dy = e.clientY - cand.startY;

    if (dy < -34 && elapsed < 340) {
      this.lastTapTime = 0;
      this.onAvatarTouch?.({
        zone: cand.zone,
        gesture: 'flick-up',
        clientX: e.clientX,
        clientY: e.clientY,
      });
      return;
    }

    if (Math.hypot(dx, dy) < 22 && elapsed < 360) {
      const isDouble = now - this.lastTapTime < 300;
      this.lastTapTime = isDouble ? 0 : now;
      this.onAvatarTouch?.({
        zone: cand.zone,
        gesture: isDouble ? 'double-tap' : 'tap',
        clientX: e.clientX,
        clientY: e.clientY,
      });
    }
  };

  private readonly handlePointerCancel = (e: PointerEvent) => {
    this.activePointers.delete(e.pointerId);
    if (this.touchCandidate?.pointerId === e.pointerId) {
      this.touchCandidate = null;
    }
    if (this.activePointers.size < 2) {
      this.pinchStartDist = 0;
    }
  };

  private readonly handleWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.targetCam.distance = THREE.MathUtils.clamp(
      this.targetCam.distance + e.deltaY * 0.0036,
      2.1,
      12.5
    );
  };

  private readonly handleResize = () => {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  public setCameraPreset(preset: CameraPreset): void {
    const p = CAMERA_PRESETS[preset];
    this.targetCam.distance = p.distance;
    this.targetCam.targetY = p.targetY;
  }

  public resetCamera(): void {
    this.setCameraPreset('full');
  }

  public setStageBackground(bg: StageBackground): void {
    document.documentElement.setAttribute('data-stage', bg);
    const isStudio = bg === 'studio';
    this.rig.setStageVisible(isStudio);
    if (this.motesPoints) {
      this.motesPoints.visible = isStudio;
    }
    if (bg === 'green') {
      this.renderer.setClearColor(0x00ff00, 1);
    } else if (bg === 'blue') {
      this.renderer.setClearColor(0x0000ff, 1);
    } else {
      this.renderer.setClearColor(0x000000, 0);
    }
  }

  public setTheme(theme: ThemeConfig): void {
    this.rig.setTheme(theme);
    if (this.motesMat) {
      this.motesMat.uniforms.uColor.value.set(theme.accentColor);
    }
  }

  public setAccessories(config: AccessoryConfig): void {
    this.rig.setAccessories(config);
  }

  public triggerBounce(intensity = 1.0): void {
    this.rig.triggerBounce(intensity);
  }

  public triggerJump(intensity = 1.0): void {
    this.rig.triggerJump(intensity);
  }

  public getMotionLabel(): MotionStateLabel {
    return this.rig.getMotionLabel();
  }

  public consumeLandingImpact(): number {
    return this.rig.consumeLandingImpact();
  }

  public setPose(pose: PoseId, handSide: PoseHandSide = 'right'): void {
    this.rig.setPose(pose, handSide);
  }

  public getActiveHandSide(): PoseHandSide {
    return this.rig.getActiveHandSide();
  }

  private updateCameraTransform(dt: number): void {
    const lambda = 10;
    this.currentCam.distance = damp(this.currentCam.distance, this.targetCam.distance, lambda, dt);
    this.currentCam.targetY = damp(this.currentCam.targetY, this.targetCam.targetY, lambda, dt);

    const { distance, targetY } = this.currentCam;
    const aspect = Math.max(0.35, this.camera.aspect);
    const portraitScale = aspect < 0.68 ? Math.pow(0.68 / aspect, 0.36) : 1.0;
    const effectiveDist = Math.max(
      1.65,
      distance * portraitScale * (1 - this.rig.getDepthZoom() * 0.18)
    );
    this.camera.position.set(0, targetY, effectiveDist);
    this.camera.lookAt(0, targetY, 0);
  }

  private startLoop(): void {
    const tick = (now: number) => {
      if (this.disposed) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
      this.lastTime = now;
      this.elapsed += dt;

      const params = this.onFrameCallback(dt);
      const presetXScale = THREE.MathUtils.clamp(this.currentCam.distance / 10.75, 0.28, 1.0);
      this.rig.applyParameters(params, dt, presetXScale);
      if (this.motesMat) {
        this.motesMat.uniforms.uTime.value = this.elapsed;
        this.motesMat.uniforms.uEnergy.value = Math.min(
          1,
          params.excitement * 0.65 + params.audioLevel * 0.75
        );
      }
      this.updateCameraTransform(dt);
      this.renderer.render(this.scene, this.camera);

      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  public dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.unbindEvents();
    this.rig.dispose();
    this.motesGeom?.dispose();
    this.motesMat?.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
