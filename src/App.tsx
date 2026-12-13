import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eye } from 'lucide-react';
import {
  AccessoryConfig,
  CameraPreset,
  DEFAULT_ACCESSORIES,
  ExpressionId,
  PoseId,
  StageBackground,
  THEME_PRESETS,
  ThemeConfig,
  createDefaultParameters,
} from './types/avatar';
import { AvatarScene, AvatarTouchEvent } from './engine/AvatarScene';
import { MotionStateLabel } from './engine/bodyMotionController';
import { ExpressionController, EXPRESSIONS } from './engine/expressions';
import { EXPRESSION_TO_POSE, POSES } from './engine/poseController';
import { IdleController } from './engine/idleController';
import { AudioLipSync, VowelId } from './tracking/audioLipSync';
import { CameraDeviceInfo, CameraPoseTelemetry, FaceTracker } from './tracking/faceTracker';
import { MouseGazeTracker } from './tracking/mouseGaze';
import { ExcitementMeter } from './ui/ExcitementMeter';
import { ExpressionDock } from './ui/ExpressionDock';
import { PoseDock } from './ui/PoseDock';
import { StudioDrawer } from './ui/StudioDrawer';
import { TopBar } from './ui/TopBar';

export function App() {
  const initialQuery = useMemo(() => {
    const sp = new URLSearchParams(window.location.search);
    const obsParam = sp.get('obs') === '1';
    const bgParam = sp.get('bg') as StageBackground | null;
    const themeParam = sp.get('theme');

    const validBgs: StageBackground[] = ['studio', 'green', 'blue', 'transparent'];
    const bg: StageBackground = bgParam && validBgs.includes(bgParam) ? bgParam : 'studio';
    const theme = THEME_PRESETS.find((t) => t.id === themeParam) ?? THEME_PRESETS[0];
    return { obsParam, bg, theme };
  }, []);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const sceneRef = useRef<AvatarScene | null>(null);
  const expressionCtrlRef = useRef(new ExpressionController());
  const idleCtrlRef = useRef(new IdleController());
  const faceTrackerRef = useRef(new FaceTracker());
  const audioLipSyncRef = useRef(new AudioLipSync());
  const mouseGazeRef = useRef(new MouseGazeTracker());

  const [theme, setTheme] = useState<ThemeConfig>(initialQuery.theme);
  const [accessories, setAccessories] = useState<AccessoryConfig>(DEFAULT_ACCESSORIES);
  const [stageBackground, setStageBackground] = useState<StageBackground>(initialQuery.bg);
  const [activeExpression, setActiveExpression] = useState<ExpressionId>('neutral');
  const [activePose, setActivePose] = useState<PoseId>('idle');
  const [activeCamera, setActiveCamera] = useState<CameraPreset>('full');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [obsCleanMode, setObsCleanMode] = useState(initialQuery.obsParam);

  const [webcamActive, setWebcamActive] = useState(false);
  const [webcamLoading, setWebcamLoading] = useState(false);
  const [webcamError, setWebcamError] = useState<string | null>(null);
  const [cameraDevices, setCameraDevices] = useState<CameraDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [mirrorWebcam, setMirrorWebcam] = useState(true);
  const [smoothing, setSmoothing] = useState(0.55);
  const [sensitivity, setSensitivity] = useState(1.0);
  const [blinkSensitivity, setBlinkSensitivity] = useState(1.0);
  const [cameraPoseEnabled, setCameraPoseEnabled] = useState(true);
  const [motionLabel, setMotionLabel] = useState<MotionStateLabel>('Grounded');
  const [cameraPoseTelemetry, setCameraPoseTelemetry] = useState<CameraPoseTelemetry>({
    activeLabel: '',
    candidateLabel: '',
    source: 'none',
    gestureState: 'loading',
  });

  const [micActive, setMicActive] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [micVolume, setMicVolume] = useState(0);
  const [activeVowel, setActiveVowel] = useState<VowelId>('-');
  const [noiseGate, setNoiseGate] = useState(0.08);
  const [micGain, setMicGain] = useState(1.75);

  const [mouseGazeEnabled, setMouseGazeEnabled] = useState(true);
  const [demoTalk, setDemoTalk] = useState(false);
  const [baseExcitement, setBaseExcitement] = useState(0.25);
  const [liveExcitement, setLiveExcitement] = useState(0.25);
  const [touchRipples, setTouchRipples] = useState<Array<{ id: number; x: number; y: number; label: string }>>([]);
  const nextRippleIdRef = useRef(1);

  const liveFlagsRef = useRef({
    mouseGaze: true,
    demoTalk: false,
    obsClean: initialQuery.obsParam,
    autoPose: DEFAULT_ACCESSORIES.autoPose,
    cameraPose: true,
  });
  const baseExcitementRef = useRef(0.25);
  const dynamicExcitementRef = useRef(0);
  const prevMotionRef = useRef({ yaw: 0, pitch: 0, hx: 0, hy: 0, sx: 0, sy: 0 });
  const lastExciteSyncRef = useRef(0);
  const touchHandlerRef = useRef<(ev: AvatarTouchEvent) => void>(() => {});

  useEffect(() => {
    liveFlagsRef.current.mouseGaze = mouseGazeEnabled;
    mouseGazeRef.current.setEnabled(mouseGazeEnabled);
  }, [mouseGazeEnabled]);

  useEffect(() => {
    liveFlagsRef.current.demoTalk = demoTalk;
  }, [demoTalk]);

  useEffect(() => {
    liveFlagsRef.current.obsClean = obsCleanMode;
  }, [obsCleanMode]);

  useEffect(() => {
    liveFlagsRef.current.autoPose = accessories.autoPose;
  }, [accessories.autoPose]);

  useEffect(() => {
    liveFlagsRef.current.cameraPose = cameraPoseEnabled;
    faceTrackerRef.current.setCameraPoseEnabled(cameraPoseEnabled);
  }, [cameraPoseEnabled]);

  useEffect(() => {
    baseExcitementRef.current = baseExcitement;
  }, [baseExcitement]);

  useEffect(() => {
    faceTrackerRef.current.setPreviewCanvas(previewCanvasRef.current);
  }, [drawerOpen]);

  useEffect(() => {
    const container = viewportRef.current;
    if (!container) return;

    mouseGazeRef.current.bind();

    const scene = new AvatarScene(container, theme, accessories, (dt) => {
      const params = createDefaultParameters();
      const ft = faceTrackerRef.current;
      const mic = audioLipSyncRef.current;
      const webcamOn = ft.isActive();
      const micOn = mic.isActive();

      if (webcamOn) {
        ft.update(dt, params, micOn);
        const autoPose = ft.consumeAutoPose();
        if (autoPose && liveFlagsRef.current.cameraPose) {
          setActivePose(autoPose);
          sceneRef.current?.setPose(autoPose);
          if (autoPose === 'wave' || autoPose === 'peace') {
            dynamicExcitementRef.current = Math.min(1, dynamicExcitementRef.current + 0.18);
            sceneRef.current?.triggerBounce(0.65);
          }
        }
      }

      const micSpeaking = micOn ? mic.update(dt, params) : false;
      mouseGazeRef.current.update(dt, params, webcamOn);

      // Decay dynamic excitement spike and build organically from voice, head motion & stage movement
      dynamicExcitementRef.current *= Math.exp(-0.52 * dt);
      const motionDelta =
        Math.abs(params.headYaw - prevMotionRef.current.yaw) +
        Math.abs(params.headPitch - prevMotionRef.current.pitch) +
        Math.abs(params.headX - prevMotionRef.current.hx) +
        Math.abs(params.headY - prevMotionRef.current.hy) +
        (Math.abs(params.stageX - prevMotionRef.current.sx) +
          Math.abs(params.stageY - prevMotionRef.current.sy)) *
          0.65;
      prevMotionRef.current.yaw = params.headYaw;
      prevMotionRef.current.pitch = params.headPitch;
      prevMotionRef.current.hx = params.headX;
      prevMotionRef.current.hy = params.headY;
      prevMotionRef.current.sx = params.stageX;
      prevMotionRef.current.sy = params.stageY;

      const landImpact = sceneRef.current?.consumeLandingImpact() ?? 0;
      const motionBoost = motionDelta > 0.008 ? (motionDelta - 0.008) * 1.4 : 0;
      const voiceBoost = params.audioLevel * 0.22 * dt;
      dynamicExcitementRef.current = Math.min(
        1,
        dynamicExcitementRef.current + motionBoost + voiceBoost + landImpact * 0.18
      );

      const excitement = Math.min(1, baseExcitementRef.current + dynamicExcitementRef.current);
      params.excitement = excitement;

      const now = performance.now();
      if (!liveFlagsRef.current.obsClean && now - lastExciteSyncRef.current >= 66) {
        lastExciteSyncRef.current = now;
        setLiveExcitement(excitement);
      }

      idleCtrlRef.current.update(dt, params, {
        webcamActive: webcamOn,
        mouseGazeActive: liveFlagsRef.current.mouseGaze,
        micActive: micOn,
        demoTalk: liveFlagsRef.current.demoTalk,
      });

      expressionCtrlRef.current.update(
        dt,
        params,
        micSpeaking || liveFlagsRef.current.demoTalk
      );

      return params;
    });

    scene.setStageBackground(stageBackground);
    scene.setOnAvatarTouch((ev) => touchHandlerRef.current(ev));
    sceneRef.current = scene;

    return () => {
      mouseGazeRef.current.unbind();
      faceTrackerRef.current.dispose();
      audioLipSyncRef.current.stop();
      scene.dispose();
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!micActive || !drawerOpen) return;
    const id = window.setInterval(() => {
      const t = audioLipSyncRef.current.getTelemetry();
      setMicVolume(t.volume);
      setActiveVowel(t.vowel);
    }, 60);
    return () => window.clearInterval(id);
  }, [micActive, drawerOpen]);

  useEffect(() => {
    if (!drawerOpen) return;
    if (!webcamActive) {
      setCameraPoseTelemetry(faceTrackerRef.current.getPoseTelemetry());
      setMotionLabel(sceneRef.current?.getMotionLabel() ?? 'Grounded');
    }
    const id = window.setInterval(() => {
      if (webcamActive) {
        setCameraPoseTelemetry(faceTrackerRef.current.getPoseTelemetry());
      }
      setMotionLabel(sceneRef.current?.getMotionLabel() ?? 'Grounded');
    }, 120);
    return () => window.clearInterval(id);
  }, [webcamActive, drawerOpen, cameraPoseEnabled]);

  const handleTriggerBounce = useCallback(() => {
    dynamicExcitementRef.current = Math.min(1, dynamicExcitementRef.current + 0.3);
    setLiveExcitement(Math.min(1, baseExcitementRef.current + dynamicExcitementRef.current));
    sceneRef.current?.triggerBounce(1.15);
  }, []);

  const handleTriggerJump = useCallback(() => {
    dynamicExcitementRef.current = Math.min(1, dynamicExcitementRef.current + 0.22);
    setLiveExcitement(Math.min(1, baseExcitementRef.current + dynamicExcitementRef.current));
    sceneRef.current?.triggerJump(1.0);
  }, []);

  const spawnTouchRipple = useCallback((x: number, y: number, label: string) => {
    if (liveFlagsRef.current.obsClean) return;
    const id = nextRippleIdRef.current++;
    setTouchRipples((prev) => [...prev.slice(-4), { id, x, y, label }]);
    window.setTimeout(() => {
      setTouchRipples((prev) => prev.filter((r) => r.id !== id));
    }, 560);
  }, []);

  useEffect(() => {
    touchHandlerRef.current = (ev: AvatarTouchEvent) => {
      if (ev.gesture === 'flick-up' || ev.gesture === 'double-tap' || ev.zone === 'lower') {
        handleTriggerJump();
        spawnTouchRipple(ev.clientX, ev.clientY, 'Jump!');
      } else if (ev.zone === 'chest') {
        handleTriggerBounce();
        spawnTouchRipple(ev.clientX, ev.clientY, 'Bounce!');
      } else {
        dynamicExcitementRef.current = Math.min(1, dynamicExcitementRef.current + 0.14);
        setLiveExcitement(Math.min(1, baseExcitementRef.current + dynamicExcitementRef.current));
        sceneRef.current?.triggerBounce(0.75);
        spawnTouchRipple(ev.clientX, ev.clientY, 'Pat!');
      }
    };
  }, [handleTriggerBounce, handleTriggerJump, spawnTouchRipple]);

  const handleChangeBaseExcitement = useCallback((value: number) => {
    const clamped = Math.max(0, Math.min(1, value));
    baseExcitementRef.current = clamped;
    setBaseExcitement(clamped);
    setLiveExcitement(Math.min(1, clamped + dynamicExcitementRef.current));
  }, []);

  const handleSelectPose = useCallback((id: PoseId) => {
    faceTrackerRef.current.notifyManualPose();
    setActivePose(id);
    sceneRef.current?.setPose(id);
    if (id === 'wave') {
      dynamicExcitementRef.current = Math.min(1, dynamicExcitementRef.current + 0.22);
      setLiveExcitement(Math.min(1, baseExcitementRef.current + dynamicExcitementRef.current));
      sceneRef.current?.triggerBounce(0.75);
    }
  }, []);

  const handleSelectExpression = useCallback((id: ExpressionId) => {
    expressionCtrlRef.current.setExpression(id);
    setActiveExpression(id);
    if (id === 'happy' || id === 'surprised' || id === 'star' || id === 'heart') {
      sceneRef.current?.triggerBounce(0.55);
    }
    if (liveFlagsRef.current.autoPose) {
      const mappedPose = EXPRESSION_TO_POSE[id];
      setActivePose(mappedPose);
      sceneRef.current?.setPose(mappedPose);
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT')) return;

      if (e.code === 'Space') {
        if (target && (target.tagName === 'BUTTON' || target.tagName === 'TEXTAREA')) return;
        e.preventDefault();
        handleTriggerBounce();
        return;
      }

      if (e.key === 'h' || e.key === 'H') {
        if (!initialQuery.obsParam) {
          setObsCleanMode((prev) => !prev);
        }
        return;
      }
      if (e.key === 'j' || e.key === 'J') {
        handleTriggerJump();
        return;
      }
      if (e.key === 'c' || e.key === 'C') {
        faceTrackerRef.current.calibrateNeutral();
        return;
      }
      if (e.key === '0') {
        handleSelectExpression('neutral');
        return;
      }
      const match = EXPRESSIONS.find((ex) => ex.hotkey === e.key);
      if (match) {
        handleSelectExpression(match.id);
        return;
      }
      const poseMatch = POSES.find((p) => p.hotkey.toLowerCase() === e.key.toLowerCase());
      if (poseMatch) {
        handleSelectPose(poseMatch.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [initialQuery.obsParam, handleTriggerBounce, handleTriggerJump, handleSelectExpression, handleSelectPose]);

  const handleToggleWebcam = useCallback(async () => {
    const ft = faceTrackerRef.current;
    if (ft.isActive()) {
      ft.stop();
      setWebcamActive(false);
      setWebcamError(null);
      return;
    }

    setWebcamLoading(true);
    setWebcamError(null);
    const status = await ft.start(selectedCameraId || undefined);
    setWebcamLoading(false);
    setWebcamActive(status.active);
    setWebcamError(status.error);
    setCameraDevices(status.devices);
    if (status.selectedDeviceId) setSelectedCameraId(status.selectedDeviceId);
  }, [selectedCameraId]);

  const handleSelectCamera = useCallback(async (deviceId: string) => {
    setSelectedCameraId(deviceId);
    if (faceTrackerRef.current.isActive()) {
      setWebcamLoading(true);
      const status = await faceTrackerRef.current.start(deviceId);
      setWebcamLoading(false);
      setWebcamActive(status.active);
      setWebcamError(status.error);
    }
  }, []);

  const handleToggleMic = useCallback(async () => {
    const mic = audioLipSyncRef.current;
    if (mic.isActive()) {
      mic.stop();
      setMicActive(false);
      setMicVolume(0);
      setActiveVowel('-');
      setMicError(null);
      return;
    }

    const res = await mic.start();
    setMicActive(res.active);
    setMicError(res.error);
  }, []);

  const handleSelectThemePreset = useCallback((preset: ThemeConfig) => {
    setTheme(preset);
    sceneRef.current?.setTheme(preset);
  }, []);

  const handleUpdateAccentColor = useCallback((value: string) => {
    setTheme((prev) => {
      const next: ThemeConfig = {
        ...prev,
        id: 'custom',
        accentColor: value,
        streakColor: value,
        eyeColor: value,
      };
      sceneRef.current?.setTheme(next);
      return next;
    });
  }, []);

  const handleUpdateAccessories = useCallback((patch: Partial<AccessoryConfig>) => {
    setAccessories((prev) => {
      const next = { ...prev, ...patch };
      sceneRef.current?.setAccessories(next);
      return next;
    });
  }, []);

  const handleChangeBackground = useCallback((bg: StageBackground) => {
    setStageBackground(bg);
    sceneRef.current?.setStageBackground(bg);
  }, []);

  const handleSelectCameraPreset = useCallback((preset: CameraPreset) => {
    setActiveCamera(preset);
    sceneRef.current?.setCameraPreset(preset);
  }, []);

  return (
    <main className="studio-shell">
      {stageBackground === 'studio' && <div className="stage-grid-overlay" />}

      <div ref={viewportRef} className="viewport-canvas" />

      {!obsCleanMode &&
        touchRipples.map((r) => (
          <div
            key={r.id}
            className="touch-ripple"
            style={{ left: r.x, top: r.y }}
          >
            <span>{r.label}</span>
          </div>
        ))}

      {!obsCleanMode && (
        <>
          <TopBar
            webcamActive={webcamActive}
            webcamLoading={webcamLoading}
            micActive={micActive}
            mouseGaze={mouseGazeEnabled}
            demoTalk={demoTalk}
            drawerOpen={drawerOpen}
            activeCamera={activeCamera}
            onSelectCameraPreset={handleSelectCameraPreset}
            onToggleWebcam={handleToggleWebcam}
            onToggleMic={handleToggleMic}
            onToggleMouseGaze={() => setMouseGazeEnabled((v) => !v)}
            onCalibrate={() => faceTrackerRef.current.calibrateNeutral()}
            onToggleDemoTalk={() => setDemoTalk((v) => !v)}
            onToggleDrawer={() => setDrawerOpen((v) => !v)}
            onEnterObsCleanMode={() => setObsCleanMode(true)}
          />

          {drawerOpen && (
            <StudioDrawer
              webcamActive={webcamActive}
              webcamLoading={webcamLoading}
              webcamError={webcamError}
              cameraDevices={cameraDevices}
              selectedCameraId={selectedCameraId}
              mirrorWebcam={mirrorWebcam}
              smoothing={smoothing}
              sensitivity={sensitivity}
              blinkSensitivity={blinkSensitivity}
              cameraPoseEnabled={cameraPoseEnabled}
              cameraPoseTelemetry={cameraPoseTelemetry}
              motionLabel={motionLabel}
              previewCanvasRef={previewCanvasRef}
              onToggleWebcam={handleToggleWebcam}
              onSelectCamera={handleSelectCamera}
              onCalibrate={() => faceTrackerRef.current.calibrateNeutral()}
              onChangeMirror={(v) => {
                setMirrorWebcam(v);
                faceTrackerRef.current.setMirror(v);
              }}
              onChangeSmoothing={(v) => {
                setSmoothing(v);
                faceTrackerRef.current.setSmoothing(v);
              }}
              onChangeSensitivity={(v) => {
                setSensitivity(v);
                faceTrackerRef.current.setSensitivity(v);
              }}
              onChangeBlinkSensitivity={(v) => {
                setBlinkSensitivity(v);
                faceTrackerRef.current.setBlinkSensitivity(v);
              }}
              onChangeCameraPose={(v) => setCameraPoseEnabled(v)}
              micActive={micActive}
              micError={micError}
              micVolume={micVolume}
              activeVowel={activeVowel}
              noiseGate={noiseGate}
              micGain={micGain}
              onToggleMic={handleToggleMic}
              onChangeNoiseGate={(v) => {
                setNoiseGate(v);
                audioLipSyncRef.current.setNoiseGate(v);
              }}
              onChangeMicGain={(v) => {
                setMicGain(v);
                audioLipSyncRef.current.setGain(v);
              }}
              theme={theme}
              accessories={accessories}
              onSelectThemePreset={handleSelectThemePreset}
              onUpdateAccentColor={handleUpdateAccentColor}
              onUpdateAccessories={handleUpdateAccessories}
              stageBackground={stageBackground}
              onChangeBackground={handleChangeBackground}
              onSelectCameraPreset={handleSelectCameraPreset}
              onClose={() => setDrawerOpen(false)}
            />
          )}

          <ExcitementMeter
            liveExcitement={liveExcitement}
            baseExcitement={baseExcitement}
            onChangeBaseExcitement={handleChangeBaseExcitement}
            onTriggerBounce={handleTriggerBounce}
            onTriggerJump={handleTriggerJump}
          />

          <div className="bottom-docks">
            <PoseDock
              activePose={activePose}
              autoPose={accessories.autoPose}
              cameraPoseActive={webcamActive && cameraPoseEnabled}
              onSelectPose={handleSelectPose}
              onToggleAutoPose={() => handleUpdateAccessories({ autoPose: !accessories.autoPose })}
            />

            <ExpressionDock
              activeExpression={activeExpression}
              onSelectExpression={handleSelectExpression}
            />
          </div>
        </>
      )}

      {obsCleanMode && !initialQuery.obsParam && (
        <button
          type="button"
          className="pill-btn obs-exit-pill"
          onClick={() => setObsCleanMode(false)}
          title="Exit OBS Clean Mode (H)"
        >
          <Eye size={14} />
          <span>Show Studio (H)</span>
        </button>
      )}
    </main>
  );
}

export default App;
