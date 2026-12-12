import * as THREE from 'three';
import {
  DEVICE,
  VEHICLE_SPEC,
  WATER_SPEC,
  WORLD_SPEC,
  getInitialTextureTier,
  resolveEffectiveDpr,
  saveTextureTier,
} from './config.js';
import { createProceduralTexturesAsync, loadExternalTexturePack } from './textures.js';
import { createPhysicsWorld } from './physics.js';
import { createTerrain } from './terrain.js';
import { createWorld } from './world.js';
import { createWaterSystem } from './water.js';
import { createParticleSystem } from './particles.js';
import { createDrivetrain } from './drivetrain.js';
import { createVehicle } from './vehicle.js';
import { createCameraRig } from './camera.js';
import { createWinchSystem } from './winch.js';
import { createSoundEngine } from './audio.js';
import { createInputManager } from './input.js';
import { createUI } from './ui.js';
import { createPostFX } from './postfx.js';
import { createWeatherSystem } from './weather.js';

// Pre-allocated scratch vectors for zero-GC particle emissions
const _pWheelPos = new THREE.Vector3();
const _pBumperPos = new THREE.Vector3();
const _pExhaustPos = new THREE.Vector3();
const _pVel = new THREE.Vector3();
const cockpitContext = {
  weatherPreset: 'CLEAR',
  rainIntensity: 0,
  timePreset: 'AFTERNOON',
  winchAttached: false,
  chaseDistance: 8.5,
  checkpointLabel: 'CP 1',
  checkpointDistM: 0,
};

/**
 * Low Range: Offroad 4x4 Web — Main Entry Point
 * Hardware-Safe Async Ultra PBR Pipeline, Multi-Biome Trail,
 * Interactive Winch Recovery, Fuel & Durability Survival Loop & Procedural Web Audio
 */
async function initApp() {
  const container = document.getElementById('canvas-container');
  if (!container) return;

  let renderer;

  const actionHooks = {
    startDrive: null,
    reset: null,
    recoverCheckpoint: null,
    toggleLights: null,
    toggleMute: null,
    setTransferCase: null,
    toggleFrontDiff: null,
    toggleRearDiff: null,
    adjustPsi: null,
    setTouchWinchReel: null,
    winchDetach: null,
    winchAttachNearest: null,
    selectGraphicsTier: null,
    loadExternalPack: null,
    selectTimePreset: null,
    selectWeatherPreset: null,
    toggleAutoCycle: null,
    cycleCamera: null,
    selectCameraMode: null,
  };

  const ui = createUI({
    onStartDrive: () => actionHooks.startDrive?.(),
    onReset: () => actionHooks.reset?.(),
    onRecoverCheckpoint: () => actionHooks.recoverCheckpoint?.(),
    onToggleLights: (enabled) => actionHooks.toggleLights?.(enabled),
    onToggleMute: () => actionHooks.toggleMute?.(),
    onSetTransferCase: (mode) => actionHooks.setTransferCase?.(mode),
    onToggleFrontDiff: () => actionHooks.toggleFrontDiff?.(),
    onToggleRearDiff: () => actionHooks.toggleRearDiff?.(),
    onAdjustPsi: (delta) => actionHooks.adjustPsi?.(delta),
    onWinchReelChange: (reeling) => actionHooks.setTouchWinchReel?.(reeling),
    onWinchDetach: () => actionHooks.winchDetach?.(),
    onWinchAttachNearest: () => actionHooks.winchAttachNearest?.(),
    onSelectGraphicsTier: (tier) => actionHooks.selectGraphicsTier?.(tier),
    onLoadExternalPack: () => actionHooks.loadExternalPack?.(),
    onSelectTimePreset: (id) => actionHooks.selectTimePreset?.(id),
    onSelectWeatherPreset: (id) => actionHooks.selectWeatherPreset?.(id),
    onToggleAutoCycle: () => actionHooks.toggleAutoCycle?.(),
    onCycleCamera: () => actionHooks.cycleCamera?.(),
    onSelectCameraMode: (camMode) => actionHooks.selectCameraMode?.(camMode),
  });

  try {
    renderer = new THREE.WebGLRenderer({
      antialias: !DEVICE.isSoftwareGl,
      powerPreference: 'high-performance',
    });
  } catch {
    ui.showWebGLFallback();
    return;
  }

  function getViewportSize() {
    const vv = window.visualViewport;
    return {
      width: Math.max(1, Math.round(vv?.width || window.innerWidth)),
      height: Math.max(1, Math.round(vv?.height || window.innerHeight)),
    };
  }

  const initialTier = getInitialTextureTier();
  const initialVp = getViewportSize();
  renderer.setPixelRatio(resolveEffectiveDpr({ tier: initialTier }));
  renderer.setSize(initialVp.width, initialVp.height);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = WORLD_SPEC.toneMappingExposure;
  renderer.shadowMap.enabled = !DEVICE.isSoftwareGl;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(WORLD_SPEC.fogColor);

  // Non-blocking async Ultra PBR texture synthesis with smooth loading bar progress
  let textures = await createProceduralTexturesAsync(renderer, initialTier, (pct, label) => {
    ui.setLoadingProgress(pct, label);
  });
  renderer.setPixelRatio(resolveEffectiveDpr(textures.meta));

  // Build modular Phase 1–4 + 3D Depth subsystems in strict dependency order
  const physics = createPhysicsWorld();
  const terrain = createTerrain(scene, physics, textures);
  const world = createWorld(scene, renderer, textures, physics, terrain);
  const sound = createSoundEngine();
  const weather = createWeatherSystem(scene, renderer, {
    onThunder: (intensity) => sound.playThunderRoll(intensity),
    onStateChange: (wState) => ui.syncWeatherUI(wState),
  });
  weather.setGraphicsTier(textures.meta);
  terrain.setSunDirection(weather.state.activeLightDir);
  terrain.setGraphicsTier(textures.meta);
  const water = createWaterSystem(scene, terrain, textures, weather.state.activeLightDir);
  const particles = createParticleSystem(scene, textures);
  const drivetrain = createDrivetrain();
  const vehicle = createVehicle(scene, physics, textures, {
    onImpact: (intensity) => sound.playImpactThud(intensity),
    onBumpStop: (intensity) => sound.playBumpStopThud(intensity),
  });
  vehicle.setGraphicsTier(textures.meta.vehicleLodTier);
  vehicle.setHeadlightShadowEnabled(Boolean(textures.meta.headlightShadows));
  const cameraRig = createCameraRig(initialVp.width / Math.max(1, initialVp.height));
  cameraRig.bindViewportControls(container);
  const postfx = createPostFX(renderer, scene, cameraRig.camera);
  postfx.setGraphicsTier(textures.meta);
  postfx.setSize(initialVp.width, initialVp.height, resolveEffectiveDpr(textures.meta));
  const winch = createWinchSystem({
    scene,
    camera: cameraRig.camera,
    canvasContainer: container,
    winchAnchors: world.winchAnchors,
    onAttach: () => sound.playWinchClick(true),
    onDetach: () => sound.playWinchClick(false),
  });

  // Sync initial calibrated Afternoon Clear atmosphere before first rendered frame
  weather.update(0.016, cameraRig.camera.position, { world, terrain, water });
  ui.syncWeatherUI(weather.state);
  ui.setGraphicsMeta(textures.meta);
  ui.hideLoader();

  // Reusable per-step surface lookup structure (Zero GC)
  const surfaceContext = {
    wheelSurfaces: [null, null, null, null],
    dominantSurface: terrain.getSurfaceAt(
      VEHICLE_SPEC.spawnPosition.x,
      VEHICLE_SPEC.spawnPosition.z
    ),
  };

  function sampleVehicleSurfaces(tirePsi) {
    const wheelInfos = vehicle.raycastVehicle.wheelInfos;
    let mudVotes = 0;
    let waterVotes = 0;
    let rockVotes = 0;

    for (let i = 0; i < 4; i++) {
      const wp = wheelInfos[i].worldTransform.position;
      const surf = terrain.getSurfaceAt(wp.x, wp.z, tirePsi);
      surfaceContext.wheelSurfaces[i] = surf;
      if (surf.type === 'WATER') waterVotes++;
      else if (surf.type === 'MUD') mudVotes++;
      else if (surf.type === 'ROCK') rockVotes++;
    }

    const cp = vehicle.chassisBody.position;
    const centerSurf = terrain.getSurfaceAt(cp.x, cp.z, tirePsi);
    if (waterVotes >= 2 || centerSurf.type === 'WATER') {
      surfaceContext.dominantSurface =
        surfaceContext.wheelSurfaces.find((s) => s.type === 'WATER') || centerSurf;
    } else if (mudVotes >= 2 || centerSurf.type === 'MUD') {
      surfaceContext.dominantSurface =
        surfaceContext.wheelSurfaces.find((s) => s.type === 'MUD') || centerSurf;
    } else if (rockVotes >= 2 || centerSurf.type === 'ROCK') {
      surfaceContext.dominantSurface =
        surfaceContext.wheelSurfaces.find((s) => s.type === 'ROCK') || centerSurf;
    } else {
      surfaceContext.dominantSurface = centerSurf;
    }

    return surfaceContext;
  }

  function recoverToCheckpoint() {
    winch.detach();
    const pt = world.getRecoveryPoint();
    vehicle.recoverToCheckpoint(pt.x, pt.y, pt.z, pt.yaw);
    drivetrain.resetWheelStates();
    water.clearHydrolock();
  }

  function toggleMute() {
    sound.unlock();
    const isMuted = sound.toggleMute();
    ui.setMuteState(isMuted);
  }

  function applyCameraMode(nextCamMode, showToast = true) {
    const resolved = cameraRig.setCameraMode(nextCamMode);
    const isCockpit = resolved === 'COCKPIT';
    vehicle.setCockpitView(isCockpit);
    sound.setInteriorMode(isCockpit);
    ui.syncCameraModeUI(resolved, showToast);
    return resolved;
  }

  function cycleCameraMode() {
    const next = cameraRig.cycleCameraMode();
    const isCockpit = next === 'COCKPIT';
    vehicle.setCockpitView(isCockpit);
    sound.setInteriorMode(isCockpit);
    ui.syncCameraModeUI(next, true);
    return next;
  }

  const input = createInputManager({
    canvasContainer: container,
    cameraRig,
    callbacks: {
      onFirstInteraction: () => sound.unlock(),
      onStartDrive: () => startDrive(),
      onReset: () => {
        winch.detach();
        vehicle.resetUpright(terrain);
        drivetrain.resetWheelStates();
      },
      onRecoverCheckpoint: () => recoverToCheckpoint(),
      onToggleLights: (enabled) => {
        lightsAutoActivated = false;
        vehicle.setLights(enabled);
        ui.setLightsState(enabled);
      },
      onToggleMute: () => toggleMute(),
      onToggleTelemetry: () => ui.toggleTelemetry(),
      onCycleTime: () => weather.cycleTimePreset(),
      onCycleWeather: () => weather.cycleWeatherPreset(),
      onCycleCamera: () => cycleCameraMode(),
      onEscape: () => ui.closeOverlays(),
      onDrivetrainChange: (dtState) => ui.syncDrivetrainUI(dtState),
      onPsiLowered: () => sound.playPsiHiss(),
      onWinchDetach: () => winch.detach(),
      onWinchGamepadPress: () => {
        if (!winch.state.attached) {
          winch.attachNearest(vehicle);
        }
      },
    },
  });

  let lastAutoLightsWanted = weather.state.autoHeadlightsWanted;
  let lightsAutoActivated = false;

  ui.syncDrivetrainUI(input.state);
  ui.syncCameraModeUI(cameraRig.getCameraMode(), false);

  let isPlaying = false;
  let dryGroundHydrolockClearTimer = 0;

  function startDrive() {
    if (isPlaying) return;
    isPlaying = true;
    sound.unlock();
    cameraRig.setMode('playing');
    input.setDrivingEnabled(true);
    winch.setDrivingEnabled(true);
    ui.enterDrivingMode();
  }

  actionHooks.startDrive = startDrive;
  actionHooks.reset = () => {
    winch.detach();
    vehicle.resetUpright(terrain);
    drivetrain.resetWheelStates();
  };
  actionHooks.recoverCheckpoint = recoverToCheckpoint;
  actionHooks.toggleLights = (enabled) => {
    lightsAutoActivated = false;
    vehicle.setLights(enabled);
    input.setLightsState(enabled);
  };
  actionHooks.selectTimePreset = (id) => weather.setTimePreset(id);
  actionHooks.selectWeatherPreset = (id) => weather.setWeatherPreset(id);
  actionHooks.toggleAutoCycle = () => weather.toggleAutoCycle();
  actionHooks.cycleCamera = () => cycleCameraMode();
  actionHooks.selectCameraMode = (camMode) => applyCameraMode(camMode, true);
  actionHooks.toggleMute = toggleMute;
  actionHooks.setTransferCase = (mode) => input.setTransferCase(mode);
  actionHooks.toggleFrontDiff = () => input.toggleFrontDiff();
  actionHooks.toggleRearDiff = () => input.toggleRearDiff();
  actionHooks.adjustPsi = (delta) => input.adjustTirePsi(delta);
  actionHooks.setTouchWinchReel = (reeling) => {
    sound.unlock();
    input.setTouchWinchReel(reeling);
  };
  actionHooks.winchDetach = () => winch.detach();
  actionHooks.winchAttachNearest = () => {
    sound.unlock();
    winch.attachNearest(vehicle);
  };

  let isUpdatingTextures = false;

  actionHooks.selectGraphicsTier = async (nextTier) => {
    if (isUpdatingTextures || nextTier === textures.meta?.tier) return;
    isUpdatingTextures = true;
    ui.setGraphicsBusy(true, `Building ${nextTier} PBR... 0%`);
    try {
      const nextTextures = await createProceduralTexturesAsync(renderer, nextTier, (pct) => {
        ui.setGraphicsBusy(true, `Building ${nextTier} PBR... ${pct}%`);
      });

      // Rebind every material cleanly BEFORE disposing old textures (zero VRAM leaks)
      terrain.applyTextures(nextTextures);
      world.applyTextures(nextTextures);
      vehicle.applyTextures(nextTextures);
      vehicle.setGraphicsTier(nextTextures.meta.vehicleLodTier);
      vehicle.setHeadlightShadowEnabled(Boolean(nextTextures.meta.headlightShadows));
      weather.setGraphicsTier(nextTextures.meta);
      water.applyTextures(nextTextures);
      particles.applyTextures(nextTextures);

      const prevTextures = textures;
      textures = nextTextures;
      prevTextures.dispose();
      saveTextureTier(textures.meta.tier);

      const vp = getViewportSize();
      const nextDpr = resolveEffectiveDpr(textures.meta);
      renderer.setPixelRatio(nextDpr);
      renderer.setSize(vp.width, vp.height);
      postfx.setGraphicsTier(textures.meta);
      postfx.setSize(vp.width, vp.height, nextDpr);
      ui.setGraphicsMeta(textures.meta);
      ui.setGraphicsBusy(
        false,
        `${textures.meta.tier} active (${textures.meta.macroSize}px · ${textures.meta.pomSteps > 0 ? `${textures.meta.pomSteps}-step POM` : 'Sobel+AO'}${postfx.isEnabled() ? ' · GTAO' : ''})`
      );
    } catch {
      ui.setGraphicsBusy(false, 'Texture switch failed — kept current tier');
    } finally {
      isUpdatingTextures = false;
    }
  };

  actionHooks.loadExternalPack = async () => {
    if (isUpdatingTextures) return;
    isUpdatingTextures = true;
    ui.setGraphicsBusy(true, 'Scanning /textures/manifest.json...');
    try {
      const result = await loadExternalTexturePack(textures, renderer, '/textures');
      if (result.loadedCount > 0) {
        terrain.applyTextures(textures);
        world.applyTextures(textures);
        vehicle.applyTextures(textures);
        ui.setGraphicsMeta(textures.meta);
      }
      ui.setGraphicsBusy(false, result.message);
    } catch {
      ui.setGraphicsBusy(false, 'No external pack found in /textures/');
    } finally {
      isUpdatingTextures = false;
    }
  };

  // Pre-warm shaders once on hardware GPU
  if (!DEVICE.isSoftwareGl) {
    renderer.compile(scene, cameraRig.camera);
  }

  let resizeDebounceId = 0;
  function applyViewportResize() {
    const vp = getViewportSize();
    const pr = resolveEffectiveDpr(textures.meta);
    renderer.setPixelRatio(pr);
    renderer.setSize(vp.width, vp.height);
    postfx.setSize(vp.width, vp.height, pr);
    cameraRig.resize(vp.width, vp.height);
  }
  function onResize() {
    window.clearTimeout(resizeDebounceId);
    resizeDebounceId = window.setTimeout(applyViewportResize, 100);
  }
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);
  window.visualViewport?.addEventListener('resize', onResize);

  let contextLost = false;
  renderer.domElement.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    contextLost = true;
  });
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    lastTime = performance.now();
    physics.resetAccumulator();
    scheduleNextFrame();
  });

  let lastTime = performance.now();
  let frameId = 0;
  let wheelParticleAccum = 0;
  let bubbleAccum = 0;

  document.addEventListener('visibilitychange', () => {
    sound.setHidden(document.hidden);
    if (document.hidden) {
      input.clearAllHeldInputs();
    } else {
      lastTime = performance.now();
      physics.resetAccumulator();
    }
  });

  function afterDraw(cb) {
    const gl = renderer.getContext();
    if (gl && typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (status === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    } else {
      frameId = window.setTimeout(cb, 80);
    }
  }

  function scheduleNextFrame() {
    if (contextLost) return;
    if (DEVICE.isSoftwareGl) {
      afterDraw(tick);
    } else {
      frameId = window.requestAnimationFrame(tick);
    }
  }

  function emitTrailParticles(dt, inputState, telemetry, waterState) {
    const speedMs = telemetry.speedKmh / 3.6;
    const bodyVel = vehicle.chassisBody.velocity;
    _pVel.set(bodyVel.x, bodyVel.y, bodyVel.z);

    // 1. Underwater Exhaust Bubbles whenever exhaust pipe is submerged and engine is running
    const engineRunning = !waterState.hydrolocked && !telemetry.outOfFuel;
    if (waterState.exhaustSubmerged && engineRunning) {
      bubbleAccum += dt;
      const bubbleInterval = inputState.throttle > 0.1 ? 0.055 : 0.13;
      if (bubbleAccum >= bubbleInterval) {
        bubbleAccum = 0;
        vehicle.getExhaustWorld(_pExhaustPos);
        particles.emitExhaustBubble(_pExhaustPos, WATER_SPEC.waterLevel);
      }
    }

    // 2. Bow-Wave Water Splash when plunging through the Munja River
    wheelParticleAccum += dt;
    const rate = DEVICE.isMobile ? 0.085 : 0.045;
    if (wheelParticleAccum < rate) return;
    wheelParticleAccum = 0;

    if (waterState.inWater && speedMs > 1.2 && waterState.waterDepth > 0.25) {
      vehicle.getFrontBumperWorld(_pBumperPos);
      particles.emitWaterSplash(_pBumperPos, _pVel, waterState.bowSplashStrength);
    }

    // 3. Per-Wheel Slip-Driven Dust, Mud Clods & Water Mist
    // Driven individually by THAT wheel's |wheelOmega[i] * R - wheelGroundSpeed[i]| (slipSpeedMs)
    const wheels = telemetry.wheels;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      if (!w.isInContact) continue;

      const surf = surfaceContext.wheelSurfaces[i];
      if (!surf) continue;

      vehicle.getWheelWorldPos(i, _pWheelPos);
      _pWheelPos.y -= VEHICLE_SPEC.tireOuterRadius * 0.78;

      const slipSpeed = w.slipSpeedMs || 0;
      const wheelRollMs = Math.abs(w.rpm || 0) * ((Math.PI * 2) / 60) * VEHICLE_SPEC.tireOuterRadius;

      if (surf.type === 'WATER') {
        if (speedMs > 1.0 || slipSpeed > 0.75) {
          const intensity = Math.min(1.25, speedMs * 0.16 + slipSpeed * 0.24);
          particles.emitWaterMist(_pWheelPos, _pVel, intensity);
        }
      } else if (surf.type === 'MUD') {
        if (slipSpeed > 0.55 || wheelRollMs > 0.9) {
          const intensity = Math.min(1.35, slipSpeed * 0.28 + wheelRollMs * 0.1);
          particles.emitMudClod(_pWheelPos, _pVel, intensity);
          if (slipSpeed > 2.4 && !DEVICE.isMobile) {
            particles.emitMudClod(_pWheelPos, _pVel, Math.min(1.4, intensity * 1.1));
          }
        }
      } else if (surf.type === 'DIRT') {
        if (slipSpeed > 0.85 || speedMs > 2.2) {
          const intensity = Math.min(1.3, speedMs * 0.12 + slipSpeed * 0.24);
          particles.emitDirtDust(_pWheelPos, _pVel, intensity);
        }
      } else if (surf.type === 'ROCK') {
        if (slipSpeed > 1.8) {
          particles.emitDirtDust(_pWheelPos, _pVel, Math.min(0.65, slipSpeed * 0.12));
        }
      }
    }
  }

  function tick() {
    if (contextLost) return;

    const now = performance.now();
    const rawDt = Math.max(0.0001, (now - lastTime) * 0.001);
    lastTime = now;

    if (!document.hidden) {
      const inputState = input.update(rawDt);

      // Fixed 60 Hz Terrain, Water, Survival, Winch, Drivetrain & RaycastVehicle Step
      physics.step(rawDt, (fixedDt) => {
        sampleVehicleSurfaces(inputState.tirePsi);
        const waterState = water.updatePhysics(fixedDt, vehicle);

        // Auto-clear hydrolock once winched back onto dry ground (>0.65s out of water)
        if (waterState.hydrolocked) {
          const onDryLand =
            !waterState.inWater && surfaceContext.dominantSurface?.type !== 'WATER';
          if (onDryLand) {
            dryGroundHydrolockClearTimer += fixedDt;
            if (dryGroundHydrolockClearTimer >= 0.65) {
              water.clearHydrolock();
              dryGroundHydrolockClearTimer = 0;
            }
          } else {
            dryGroundHydrolockClearTimer = 0;
          }
        } else {
          dryGroundHydrolockClearTimer = 0;
        }

        // Fuel burn, checkpoint refuel/repair & pitch/roll extraction (only drain fuel once playing)
        const survivalState = isPlaying
          ? vehicle.updateSurvival(fixedDt, inputState, waterState, world.checkpoints)
          : vehicle.survivalState;

        if (survivalState.clearHydrolock) {
          water.clearHydrolock();
        }

        // Electric winch stays powered even at 0% fuel or while hydrolocked
        winch.updatePhysics(fixedDt, vehicle, inputState.winchReel);

        const dtTelemetry = drivetrain.update(
          vehicle.raycastVehicle,
          inputState,
          surfaceContext,
          waterState,
          survivalState
        );
        vehicle.update(fixedDt, inputState, dtTelemetry);
      });

      // Pre-allocated cockpit visual context (Zero GC in render loop)
      const zoomState = cameraRig.getZoomState();
      cockpitContext.weatherPreset = weather.state.weatherPreset;
      cockpitContext.rainIntensity = weather.state.rainIntensity;
      cockpitContext.timePreset = weather.state.timePreset;
      cockpitContext.winchAttached = winch.state.attached;
      cockpitContext.chaseDistance = zoomState.currentDistance;

      // Sync 3D chassis, wheels, live axles, 3D cockpit gauges/wipers, mud/rain wetness & contact shadow
      vehicle.syncVisuals(
        inputState,
        drivetrain.telemetry,
        rawDt,
        surfaceContext,
        water.state,
        terrain,
        weather.state.wetness,
        cockpitContext
      );

      const telemetry = vehicle.getTelemetry();

      // Update 3D steel winch cable & glowing reachable anchor target rings
      winch.updateVisuals(rawDt, vehicle);

      // Update Dynamic Sky, Time-of-Day, Moon/Stars, 3D-Lit Clouds, Rain & Lightning
      const weatherState = weather.update(rawDt, cameraRig.camera.position, {
        world,
        terrain,
        water,
      });

      // Auto-headlights when entering Night or Rain/Storm (manual L toggle always overrides cleanly)
      if (weatherState.autoHeadlightsWanted !== lastAutoLightsWanted) {
        lastAutoLightsWanted = weatherState.autoHeadlightsWanted;
        if (weatherState.autoHeadlightsWanted && !input.state.lights) {
          lightsAutoActivated = true;
          vehicle.setLights(true);
          input.setLightsState(true);
          ui.setLightsState(true);
        } else if (!weatherState.autoHeadlightsWanted && lightsAutoActivated) {
          lightsAutoActivated = false;
          vehicle.setLights(false);
          input.setLightsState(false);
          ui.setLightsState(false);
        }
      }

      // Animate river water shader clock & live tire/bow wake rings
      water.updateVisuals(rawDt, vehicle);

      // Emit and integrate pooled dust, mud, splash & underwater exhaust bubble sprites
      emitTrailParticles(rawDt, inputState, telemetry, water.state);
      particles.update(rawDt, window.innerHeight);

      // Stamp pooled 3D normal-mapped tyre tread decals onto mud & dirt behind grounded wheels
      terrain.updateTireTracks(vehicle, surfaceContext);

      // Animate volumetric 3D grass wind sway & advance 5-checkpoint trail progression
      world.update(rawDt);
      const checkpointState = world.updateCheckpoints(telemetry.position);
      cockpitContext.checkpointLabel = checkpointState.completed
        ? 'SUMMIT'
        : `CP ${checkpointState.nextNumber}`;
      cockpitContext.checkpointDistM = checkpointState.completed
        ? 0
        : checkpointState.nextDistanceM;

      // Keep tight shadow frustum centered on the 4x4 rig across valley & ridge elevation
      world.updateSunFollow(telemetry.position);

      // Update exponential-damped showcase / chase camera with terrain collision guard
      cameraRig.update(rawDt, telemetry, terrain);

      // Update procedural Web Audio channels (engine, tire, river, winch, rain patter, underwater muffle)
      sound.update({
        isPlaying,
        inputState,
        vehicleTelemetry: telemetry,
        drivetrainTelemetry: drivetrain.telemetry,
        surfaceInfo: surfaceContext.dominantSurface,
        waterState: water.state,
        winchState: winch.state,
        weatherState,
        cameraPos: cameraRig.camera.position,
      });

      // Render calibrated ACESFilmic frame (GTAO + HDR Bloom on HIGH/ULTRA; direct render on AUTO/LOW/Mobile)
      postfx.render();

      // Update HUD gauges, RPM bar, Fuel/Rig Health, Inclinometer, Winch Bar & Telemetry
      ui.update(
        rawDt,
        inputState,
        telemetry,
        drivetrain.telemetry,
        surfaceContext.dominantSurface,
        checkpointState,
        water.state,
        winch.state,
        weatherState
      );
    }

    scheduleNextFrame();
  }

  // Kick off main loop
  tick();

  window.addEventListener('beforeunload', () => {
    window.cancelAnimationFrame(frameId);
    window.clearTimeout(frameId);
    window.clearTimeout(resizeDebounceId);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('orientationchange', onResize);
    window.visualViewport?.removeEventListener('resize', onResize);
    input.dispose();
    cameraRig.dispose();
    ui.dispose();
    winch.dispose();
    sound.dispose();
    postfx.dispose();
    weather.dispose();
    vehicle.dispose();
    particles.dispose();
    water.dispose();
    world.dispose();
    terrain.dispose();
    textures.dispose();
    renderer.dispose();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp, { once: true });
} else {
  initApp();
}
