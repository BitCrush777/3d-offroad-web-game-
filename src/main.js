import * as THREE from 'three';
import { DEFAULT_TEXTURE_TIER, DEVICE, VEHICLE_SPEC, WATER_SPEC, WORLD_SPEC } from './config.js';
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

// Pre-allocated scratch vectors for zero-GC particle emissions
const _pWheelPos = new THREE.Vector3();
const _pBumperPos = new THREE.Vector3();
const _pExhaustPos = new THREE.Vector3();
const _pVel = new THREE.Vector3();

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

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, DEVICE.dprCap));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = WORLD_SPEC.toneMappingExposure;
  renderer.shadowMap.enabled = !DEVICE.isSoftwareGl;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(WORLD_SPEC.fogColor);

  // Non-blocking async Ultra PBR texture synthesis with smooth loading bar progress
  let textures = await createProceduralTexturesAsync(renderer, DEFAULT_TEXTURE_TIER, (pct, label) => {
    ui.setLoadingProgress(pct, label);
  });

  // Build modular Phase 1–4 + 3D Depth subsystems in strict dependency order
  const physics = createPhysicsWorld();
  const terrain = createTerrain(scene, physics, textures);
  const world = createWorld(scene, renderer, textures, physics, terrain);
  terrain.setSunDirection(world.sunDirection);
  terrain.setGraphicsTier(textures.meta);
  const water = createWaterSystem(scene, terrain, textures, world.sunDirection);
  const particles = createParticleSystem(scene, textures);
  const drivetrain = createDrivetrain();
  const sound = createSoundEngine();
  const vehicle = createVehicle(scene, physics, textures, {
    onImpact: (intensity) => sound.playImpactThud(intensity),
    onBumpStop: (intensity) => sound.playBumpStopThud(intensity),
  });
  vehicle.setGraphicsTier(textures.meta.vehicleLodTier);
  const cameraRig = createCameraRig(window.innerWidth / Math.max(1, window.innerHeight));
  const postfx = createPostFX(renderer, scene, cameraRig.camera);
  postfx.setGraphicsTier(textures.meta);
  const winch = createWinchSystem({
    scene,
    camera: cameraRig.camera,
    canvasContainer: container,
    winchAnchors: world.winchAnchors,
    onAttach: () => sound.playWinchClick(true),
    onDetach: () => sound.playWinchClick(false),
  });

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
        vehicle.setLights(enabled);
        ui.setLightsState(enabled);
      },
      onToggleMute: () => toggleMute(),
      onToggleTelemetry: () => ui.toggleTelemetry(),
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

  ui.syncDrivetrainUI(input.state);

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
    vehicle.setLights(enabled);
    input.setLightsState(enabled);
  };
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
      water.applyTextures(nextTextures);
      particles.applyTextures(nextTextures);

      const prevTextures = textures;
      textures = nextTextures;
      prevTextures.dispose();

      const nextDpr = Math.min(
        window.devicePixelRatio || 1,
        DEVICE.dprCap * (textures.meta.dprMultiplier || 1)
      );
      renderer.setPixelRatio(nextDpr);
      postfx.setGraphicsTier(textures.meta);
      postfx.setSize(window.innerWidth, Math.max(1, window.innerHeight), nextDpr);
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

  function onResize() {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    const dprMult = textures.meta?.dprMultiplier || 1;
    const pr = Math.min(window.devicePixelRatio || 1, DEVICE.dprCap * dprMult);
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h);
    postfx.setSize(w, h, pr);
    cameraRig.resize(w, h);
  }
  window.addEventListener('resize', onResize);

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

      // Sync 3D chassis, wheels, live axles, mud/wetness finish & contact shadow
      vehicle.syncVisuals(
        inputState,
        drivetrain.telemetry,
        rawDt,
        surfaceContext,
        water.state,
        terrain
      );

      const telemetry = vehicle.getTelemetry();

      // Update 3D steel winch cable & glowing reachable anchor target rings
      winch.updateVisuals(rawDt, vehicle);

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

      // Keep tight shadow frustum centered on the 4x4 rig across valley & ridge elevation
      world.updateSunFollow(telemetry.position);

      // Update exponential-damped showcase / chase camera
      cameraRig.update(rawDt, telemetry);

      // Update procedural Web Audio channels (engine, surface tire, river/wading, winch, underwater muffle)
      sound.update({
        isPlaying,
        inputState,
        vehicleTelemetry: telemetry,
        drivetrainTelemetry: drivetrain.telemetry,
        surfaceInfo: surfaceContext.dominantSurface,
        waterState: water.state,
        winchState: winch.state,
        cameraPos: cameraRig.camera.position,
      });

      // Render Golden-Hour PBR frame (GTAO EffectComposer on HIGH/ULTRA; direct render on AUTO/LOW/Mobile)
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
        winch.state
      );
    }

    scheduleNextFrame();
  }

  // Kick off main loop
  tick();

  window.addEventListener('beforeunload', () => {
    window.cancelAnimationFrame(frameId);
    window.clearTimeout(frameId);
    window.removeEventListener('resize', onResize);
    input.dispose();
    ui.dispose();
    winch.dispose();
    sound.dispose();
    postfx.dispose();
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
