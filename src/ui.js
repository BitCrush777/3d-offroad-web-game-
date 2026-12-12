import {
  DEVICE,
  DRIVETRAIN_SPEC,
  ENGINE_SPEC,
  INCLINOMETER_SPEC,
  SURVIVAL_SPEC,
  WATER_SPEC,
} from './config.js';

/**
 * Native DOM HUD Controller (Phase 4):
 *  - Top-Left Speed / Drive Mode / Surface / FPS / Profile + Horizontal RPM Bar + Checkpoint + Fuel/Rig Health Bars
 *  - Contextual Water Depth Bar, Checkpoint Service Banner, Hydrolock & Out-of-Fuel Alerts
 *  - Top-Right 4x4 Setup Drawer (Mobile), Mute (M), Recover CP (C), Reset (R), Lights (L), Touch UI, Telemetry (H)
 *  - Live Cockpit SVG Pitch & Roll Inclinometer (<25° green/white, 25-34° amber, >=35° flashing red)
 *  - Bottom-Center Contextual Winch Controls (stopPropagation so holding REEL IN never orbits camera)
 *  - Expanded Debug Telemetry Panel (Winch, Fuel, Durability, RPM, Pitch/Roll, Per-Wheel)
 */
export function createUI({
  onStartDrive,
  onReset,
  onRecoverCheckpoint,
  onToggleLights,
  onToggleMute,
  onSetTransferCase,
  onToggleFrontDiff,
  onToggleRearDiff,
  onAdjustPsi,
  onWinchReelChange,
  onWinchDetach,
  onWinchAttachNearest,
  onSelectGraphicsTier,
  onLoadExternalPack,
}) {
  const elPbrLoader = document.getElementById('pbr-loader');
  const elPbrLoaderLabel = document.getElementById('pbr-loader-label');
  const elPbrLoaderPct = document.getElementById('pbr-loader-pct');
  const elPbrLoaderFill = document.getElementById('pbr-loader-fill');

  const elTitleOverlay = document.getElementById('title-overlay');
  const elBtnStartDrive = document.getElementById('btn-start-drive');
  const elDrivingHud = document.getElementById('driving-hud');

  const elSpeedVal = document.getElementById('hud-speed-val');
  const elModeBadge = document.getElementById('hud-mode-badge');
  const elSurfacePill = document.getElementById('hud-surface-pill');
  const elFpsVal = document.getElementById('hud-fps-val');
  const elProfileVal = document.getElementById('hud-profile-val');

  // Engine RPM Bar
  const elRpmFill = document.getElementById('hud-rpm-fill');
  const elRpmVal = document.getElementById('hud-rpm-val');

  // Trail Checkpoint Progress
  const elCpProgress = document.getElementById('hud-cp-progress');
  const elCpNext = document.getElementById('hud-cp-next');
  const elCpDist = document.getElementById('hud-cp-dist');

  // Survival Gauges (Fuel & Rig Health)
  const elFuelFill = document.getElementById('hud-fuel-fill');
  const elFuelVal = document.getElementById('hud-fuel-val');
  const elHealthFill = document.getElementById('hud-health-fill');
  const elHealthVal = document.getElementById('hud-health-val');

  // Water Depth, Service & Alert Banners
  const elWaterDepthHud = document.getElementById('water-depth-hud');
  const elWaterDepthVal = document.getElementById('water-depth-val');
  const elWaterDepthFill = document.getElementById('water-depth-fill');
  const elSnorkelBadge = document.getElementById('snorkel-badge');
  const elServiceBanner = document.getElementById('service-banner');
  const elHydrolockAlert = document.getElementById('hydrolock-alert');
  const elBtnHydrolockRecover = document.getElementById('btn-hydrolock-recover');
  const elFuelAlert = document.getElementById('fuel-alert');
  const elBtnFuelRecover = document.getElementById('btn-fuel-recover');

  // Cockpit Inclinometer
  const elInclinometer = document.getElementById('inclinometer-hud');
  const elIncRollRig = document.getElementById('inc-roll-rig');
  const elIncPitchRig = document.getElementById('inc-pitch-rig');
  const elIncRollVal = document.getElementById('inc-roll-val');
  const elIncPitchVal = document.getElementById('inc-pitch-val');

  // Contextual Winch Controls
  const elWinchControls = document.getElementById('winch-controls');
  const elWinchIdleRow = document.getElementById('winch-idle-row');
  const elWinchActiveRow = document.getElementById('winch-active-row');
  const elWinchHintText = document.getElementById('winch-hint-text');
  const elWinchDistLabel = document.getElementById('winch-dist-label');
  const elBtnWinchNearest = document.getElementById('btn-winch-nearest');
  const elBtnWinchReel = document.getElementById('btn-winch-reel');
  const elBtnWinchDetach = document.getElementById('btn-winch-detach');

  // Setup Panel & Top-Right Buttons
  const elBtnSetupDrawer = document.getElementById('btn-setup-drawer');
  const elSetupPanel = document.getElementById('setup-4x4-panel');
  const elTcButtons = [
    document.getElementById('btn-tc-2h'),
    document.getElementById('btn-tc-4h'),
    document.getElementById('btn-tc-4l'),
  ];
  const elBtnDiffFront = document.getElementById('btn-diff-front');
  const elLblDiffFront = document.getElementById('lbl-diff-front');
  const elBtnDiffRear = document.getElementById('btn-diff-rear');
  const elLblDiffRear = document.getElementById('lbl-diff-rear');
  const elBtnPsiDown = document.getElementById('btn-psi-down');
  const elBtnPsiUp = document.getElementById('btn-psi-up');
  const elHudPsiVal = document.getElementById('hud-psi-val');

  const elBtnMute = document.getElementById('btn-mute');
  const elIconAudioOn = document.getElementById('icon-audio-on');
  const elIconAudioOff = document.getElementById('icon-audio-off');
  const elLblMute = document.getElementById('lbl-mute');
  const elBtnRecoverCp = document.getElementById('btn-recover-cp');
  const elBtnReset = document.getElementById('btn-reset');
  const elBtnLights = document.getElementById('btn-lights');
  const elBtnTouchToggle = document.getElementById('btn-touch-toggle');
  const elBtnTelemetry = document.getElementById('btn-telemetry');
  const elBtnGraphics = document.getElementById('btn-graphics');
  const elLblGraphicsTier = document.getElementById('lbl-graphics-tier');
  const elGraphicsMenu = document.getElementById('graphics-menu');
  const elGfxMetaBadge = document.getElementById('gfx-meta-badge');
  const elGfxTierButtons = Array.from(document.querySelectorAll('.gfx-tier-btn'));
  const elBtnScanTextures = document.getElementById('btn-scan-textures');
  const elGfxStatusText = document.getElementById('gfx-status-text');

  // Telemetry Nodes
  const elTelemetryPanel = document.getElementById('telemetry-panel');
  const elTelPedals = document.getElementById('tel-pedals');
  const elTelSteer = document.getElementById('tel-steer');
  const elTelDrivetrain = document.getElementById('tel-drivetrain');
  const elTelSurface = document.getElementById('tel-surface');
  const elTelWinch = document.getElementById('tel-winch');
  const elTelSurvival = document.getElementById('tel-survival');
  const elTelAttitude = document.getElementById('tel-attitude');
  const elTelAxleTilt = document.getElementById('tel-axle-tilt');
  const elTelStance = document.getElementById('tel-stance');
  const elTelChassis = document.getElementById('tel-chassis');
  const elTelTexTier = document.getElementById('tel-tex-tier');
  const elTelTexAniso = document.getElementById('tel-tex-aniso');
  const elTelTexMax = document.getElementById('tel-tex-max');

  const wheelTelNodes = [0, 1, 2, 3].map((i) => ({
    contact: document.getElementById(`tel-w${i}-contact`),
    rpm: document.getElementById(`tel-w${i}-rpm`),
    slip: document.getElementById(`tel-w${i}-slip`),
    load: document.getElementById(`tel-w${i}-load`),
    travel: document.getElementById(`tel-w${i}-travel`),
  }));

  const elTouchControls = document.getElementById('touch-controls');
  const elRotatePrompt = document.getElementById('rotate-prompt');
  const elBtnDismissRotate = document.getElementById('btn-dismiss-rotate');
  const elWebglFallback = document.getElementById('webgl-fallback');

  let isPlaying = false;
  let lightsOn = false;
  let muted = false;
  let telemetryVisible = false;
  let graphicsMenuOpen = false;
  let touchControlsVisible = DEVICE.isTouch || DEVICE.isMobile;
  let mobileSetupDrawerOpen = false;
  let rotatePromptDismissed = false;
  let lastSurfaceType = 'DIRT';
  let reelPointerId = null;

  let fpsFrameCount = 0;
  let fpsAccumTime = 0;
  let displayedFps = 60;
  let hudRefreshAccum = 0;

  if (elProfileVal) {
    elProfileVal.textContent = DEVICE.profileLabel;
  }

  function isCompactSetupMode() {
    return touchControlsVisible || window.innerWidth <= 920;
  }

  function syncSetupLayout() {
    const compact = isCompactSetupMode();
    elBtnSetupDrawer?.classList.toggle('is-hidden', !compact);
    elSetupPanel?.classList.toggle('is-mobile-drawer', compact);
    elWinchControls?.classList.toggle('is-touch-mode', compact);
    elInclinometer?.classList.toggle('is-touch-mode', touchControlsVisible || window.innerWidth <= 760);

    if (compact) {
      elSetupPanel?.classList.toggle('is-hidden', !mobileSetupDrawerOpen);
      elBtnSetupDrawer?.classList.toggle('is-active', mobileSetupDrawerOpen);
      elBtnSetupDrawer?.setAttribute('aria-expanded', String(mobileSetupDrawerOpen));
    } else {
      elSetupPanel?.classList.remove('is-hidden');
    }
  }

  function syncTouchControlsUI() {
    elTouchControls?.classList.toggle('is-hidden', !touchControlsVisible);
    elBtnTouchToggle?.classList.toggle('is-active', touchControlsVisible);
    elBtnTouchToggle?.setAttribute('aria-pressed', String(touchControlsVisible));
    syncSetupLayout();
  }

  function syncLightsUI() {
    elBtnLights?.classList.toggle('is-active', lightsOn);
    elBtnLights?.setAttribute('aria-pressed', String(lightsOn));
  }

  function syncMuteUI() {
    elBtnMute?.classList.toggle('is-active', muted);
    elBtnMute?.setAttribute('aria-pressed', String(muted));
    elIconAudioOn?.classList.toggle('is-hidden', muted);
    elIconAudioOff?.classList.toggle('is-hidden', !muted);
    if (elLblMute) elLblMute.textContent = muted ? 'Muted' : 'Sound';
  }

  function syncTelemetryUI() {
    elTelemetryPanel?.classList.toggle('is-hidden', !telemetryVisible);
    elBtnTelemetry?.classList.toggle('is-active', telemetryVisible);
    elBtnTelemetry?.setAttribute('aria-pressed', String(telemetryVisible));
  }

  function syncDrivetrainUI(dtState) {
    if (!dtState) return;
    if (elModeBadge) elModeBadge.textContent = dtState.transferCase;

    elTcButtons.forEach((btn) => {
      if (!btn) return;
      const active = btn.dataset.tc === dtState.transferCase;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    if (elBtnDiffFront && elLblDiffFront) {
      elBtnDiffFront.classList.toggle('is-locked', dtState.frontDiffLocked);
      elBtnDiffFront.setAttribute('aria-pressed', String(dtState.frontDiffLocked));
      elLblDiffFront.textContent = dtState.frontDiffLocked ? 'LOCK' : 'OPEN';
    }

    if (elBtnDiffRear && elLblDiffRear) {
      elBtnDiffRear.classList.toggle('is-locked', dtState.rearDiffLocked);
      elBtnDiffRear.setAttribute('aria-pressed', String(dtState.rearDiffLocked));
      elLblDiffRear.textContent = dtState.rearDiffLocked ? 'LOCK' : 'OPEN';
    }

    if (elHudPsiVal) {
      elHudPsiVal.textContent = `${dtState.tirePsi} PSI`;
      elHudPsiVal.classList.toggle(
        'is-aired-down',
        dtState.tirePsi <= DRIVETRAIN_SPEC.sidewallSquatStartPsi
      );
    }
  }

  function updateRotatePrompt() {
    if (!elRotatePrompt) return;
    const isPortraitPhone =
      DEVICE.isTouch &&
      window.innerHeight > window.innerWidth &&
      window.innerWidth <= 760;
    const shouldShow = isPlaying && isPortraitPhone && !rotatePromptDismissed;
    elRotatePrompt.classList.toggle('is-hidden', !shouldShow);
  }

  function onViewportChange() {
    syncSetupLayout();
    updateRotatePrompt();
  }

  function enterDrivingMode() {
    if (isPlaying) return;
    isPlaying = true;
    elTitleOverlay?.classList.add('is-fading');
    window.setTimeout(() => {
      elTitleOverlay?.classList.add('is-hidden');
    }, 200);
    elDrivingHud?.classList.remove('is-hidden');
    syncTouchControlsUI();
    syncLightsUI();
    syncMuteUI();
    syncTelemetryUI();
    updateRotatePrompt();
  }

  function setLightsState(enabled) {
    lightsOn = Boolean(enabled);
    syncLightsUI();
  }

  function setMuteState(isMuted) {
    muted = Boolean(isMuted);
    syncMuteUI();
  }

  function toggleTelemetry() {
    telemetryVisible = !telemetryVisible;
    syncTelemetryUI();
  }

  function syncGraphicsMenuUI() {
    elGraphicsMenu?.classList.toggle('is-hidden', !graphicsMenuOpen);
    elBtnGraphics?.classList.toggle('is-active', graphicsMenuOpen);
    elBtnGraphics?.setAttribute('aria-expanded', String(graphicsMenuOpen));
  }

  function setLoadingProgress(pct, label = 'Building Ultra PBR Materials...') {
    const clamped = Math.min(100, Math.max(0, Math.round(pct)));
    if (elPbrLoaderLabel) elPbrLoaderLabel.textContent = label;
    if (elPbrLoaderPct) elPbrLoaderPct.textContent = `${clamped}%`;
    if (elPbrLoaderFill) elPbrLoaderFill.style.width = `${clamped}%`;
  }

  function hideLoader() {
    if (!elPbrLoader) return;
    elPbrLoader.classList.add('is-fading');
    window.setTimeout(() => {
      elPbrLoader.classList.add('is-hidden');
    }, 220);
  }

  function setGraphicsMeta(meta) {
    if (!meta) return;
    const microTag = meta.microDetailEnabled ? ' + 16x Micro' : '';
    const packTag = meta.externalPackLoaded ? ' · PACK' : '';
    if (elLblGraphicsTier) elLblGraphicsTier.textContent = meta.tier;
    if (elGfxMetaBadge) {
      elGfxMetaBadge.textContent = `${meta.macroSize}px · ${meta.anisotropy}x AF`;
    }
    elGfxTierButtons.forEach((btn) => {
      const active = btn.dataset.tier === meta.tier;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    if (elTelTexTier) {
      elTelTexTier.textContent = `${meta.tier} · ${meta.macroSize}px${microTag}${packTag}`;
    }
    if (elTelTexAniso) {
      elTelTexAniso.textContent = `${meta.anisotropy}x`;
    }
    if (elTelTexMax) {
      elTelTexMax.textContent = `${meta.maxTextureSize}px`;
    }
  }

  function setGraphicsBusy(isBusy, statusText = null) {
    elGfxTierButtons.forEach((btn) => {
      btn.disabled = Boolean(isBusy);
    });
    if (elBtnScanTextures) elBtnScanTextures.disabled = Boolean(isBusy);
    if (statusText !== null && elGfxStatusText) {
      elGfxStatusText.textContent = statusText;
    }
  }

  function showWebGLFallback() {
    elPbrLoader?.classList.add('is-hidden');
    elTitleOverlay?.classList.add('is-hidden');
    elDrivingHud?.classList.add('is-hidden');
    elWebglFallback?.classList.remove('is-hidden');
  }

  // Stop pointer propagation on Winch bar so holding REEL IN never orbits the camera
  if (elWinchControls) {
    elWinchControls.addEventListener('pointerdown', (e) => e.stopPropagation());
    elWinchControls.addEventListener('pointermove', (e) => e.stopPropagation());
    elWinchControls.addEventListener('pointerup', (e) => e.stopPropagation());
  }

  if (elBtnWinchReel) {
    const startReel = (e) => {
      e.preventDefault();
      e.stopPropagation();
      reelPointerId = e.pointerId;
      elBtnWinchReel.setPointerCapture?.(e.pointerId);
      elBtnWinchReel.classList.add('is-reeling');
      onWinchReelChange?.(true);
    };
    const stopReel = (e) => {
      if (reelPointerId !== null && e.pointerId !== reelPointerId) return;
      reelPointerId = null;
      elBtnWinchReel.classList.remove('is-reeling');
      onWinchReelChange?.(false);
    };
    elBtnWinchReel.addEventListener('pointerdown', startReel);
    elBtnWinchReel.addEventListener('pointerup', stopReel);
    elBtnWinchReel.addEventListener('pointercancel', stopReel);
    elBtnWinchReel.addEventListener('lostpointercapture', stopReel);
  }

  elBtnWinchDetach?.addEventListener('click', (e) => {
    e.stopPropagation();
    reelPointerId = null;
    elBtnWinchReel?.classList.remove('is-reeling');
    onWinchReelChange?.(false);
    onWinchDetach?.();
  });

  elBtnWinchNearest?.addEventListener('click', (e) => {
    e.stopPropagation();
    onWinchAttachNearest?.();
  });

  // Wire interactive button handlers
  elBtnStartDrive?.addEventListener('click', () => onStartDrive?.());
  elBtnReset?.addEventListener('click', () => onReset?.());
  elBtnRecoverCp?.addEventListener('click', () => onRecoverCheckpoint?.());
  elBtnHydrolockRecover?.addEventListener('click', () => onRecoverCheckpoint?.());
  elBtnFuelRecover?.addEventListener('click', () => onRecoverCheckpoint?.());

  elBtnMute?.addEventListener('click', () => {
    onToggleMute?.();
  });

  elBtnLights?.addEventListener('click', () => {
    lightsOn = !lightsOn;
    syncLightsUI();
    onToggleLights?.(lightsOn);
  });

  elBtnTouchToggle?.addEventListener('click', () => {
    touchControlsVisible = !touchControlsVisible;
    if (touchControlsVisible) mobileSetupDrawerOpen = false;
    syncTouchControlsUI();
  });

  elBtnTelemetry?.addEventListener('click', () => toggleTelemetry());

  if (elGraphicsMenu) {
    elGraphicsMenu.addEventListener('pointerdown', (e) => e.stopPropagation());
    elGraphicsMenu.addEventListener('pointerup', (e) => e.stopPropagation());
  }

  elBtnGraphics?.addEventListener('click', (e) => {
    e.stopPropagation();
    graphicsMenuOpen = !graphicsMenuOpen;
    syncGraphicsMenuUI();
  });

  elGfxTierButtons.forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const tier = btn.dataset.tier;
      if (tier) onSelectGraphicsTier?.(tier);
    });
  });

  elBtnScanTextures?.addEventListener('click', (e) => {
    e.stopPropagation();
    onLoadExternalPack?.();
  });

  const onDocumentClick = (e) => {
    if (!graphicsMenuOpen) return;
    if (elGraphicsMenu?.contains(e.target) || elBtnGraphics?.contains(e.target)) return;
    graphicsMenuOpen = false;
    syncGraphicsMenuUI();
  };
  document.addEventListener('click', onDocumentClick);

  elBtnSetupDrawer?.addEventListener('click', () => {
    mobileSetupDrawerOpen = !mobileSetupDrawerOpen;
    syncSetupLayout();
  });

  elTcButtons.forEach((btn) => {
    btn?.addEventListener('click', () => {
      onSetTransferCase?.(btn.dataset.tc);
    });
  });

  elBtnDiffFront?.addEventListener('click', () => onToggleFrontDiff?.());
  elBtnDiffRear?.addEventListener('click', () => onToggleRearDiff?.());
  elBtnPsiDown?.addEventListener('click', () => onAdjustPsi?.(-DRIVETRAIN_SPEC.psiStep));
  elBtnPsiUp?.addEventListener('click', () => onAdjustPsi?.(DRIVETRAIN_SPEC.psiStep));

  elBtnDismissRotate?.addEventListener('click', () => {
    rotatePromptDismissed = true;
    updateRotatePrompt();
  });

  window.addEventListener('resize', onViewportChange);
  window.addEventListener('orientationchange', onViewportChange);

  /**
   * Helper to set inclinometer risk severity classes (<25° safe, 25-34° amber, >=35° red flash)
   */
  function applyInclinometerSeverity(el, absDeg) {
    if (!el) return;
    const isDanger = absDeg >= INCLINOMETER_SPEC.redAngleDeg;
    const isWarn = !isDanger && absDeg >= INCLINOMETER_SPEC.amberAngleDeg;
    el.classList.toggle('is-warn', isWarn);
    el.classList.toggle('is-danger', isDanger);
  }

  /**
   * Updates throttled HUD, RPM bar, Fuel/Rig Health, Inclinometer, Winch Controls,
   * Checkpoint Service, Water Depth & Debug Telemetry (~16 Hz DOM refresh).
   */
  function update(
    rawDt,
    inputState,
    vehicleTelemetry,
    drivetrainTelemetry,
    surfaceInfo = null,
    checkpointState = null,
    waterState = null,
    winchState = null
  ) {
    fpsFrameCount++;
    fpsAccumTime += rawDt;
    if (fpsAccumTime >= 0.35) {
      displayedFps = Math.round(fpsFrameCount / fpsAccumTime);
      fpsFrameCount = 0;
      fpsAccumTime = 0;
    }

    if (!isPlaying) return;

    // Smooth 60 FPS GPU-composited SVG inclinometer needle rotation
    const pitchDeg = vehicleTelemetry.pitchDeg || 0;
    const rollDeg = vehicleTelemetry.rollDeg || 0;
    if (elIncRollRig) {
      elIncRollRig.style.transform = `rotate(${rollDeg.toFixed(1)}deg)`;
    }
    if (elIncPitchRig) {
      // Side rig faces left: positive pitch (nose up) rotates clockwise (+deg)
      elIncPitchRig.style.transform = `rotate(${pitchDeg.toFixed(1)}deg)`;
    }

    hudRefreshAccum += rawDt;
    if (hudRefreshAccum < 0.06) return;
    hudRefreshAccum = 0;

    if (elSpeedVal) {
      elSpeedVal.textContent = String(Math.round(vehicleTelemetry.speedKmh));
    }
    if (elFpsVal) {
      elFpsVal.textContent = String(displayedFps);
    }

    // Engine RPM Bar (750–4500 RPM)
    const rpm = drivetrainTelemetry?.engineRpm ?? 0;
    const rpmPct =
      rpm > 0
        ? Math.min(
            100,
            Math.max(4, ((rpm - ENGINE_SPEC.idleRpm) / (ENGINE_SPEC.maxRpm - ENGINE_SPEC.idleRpm)) * 100)
          )
        : 0;
    if (elRpmVal) elRpmVal.textContent = rpm > 0 ? String(rpm) : 'OFF';
    if (elRpmFill) {
      elRpmFill.style.width = `${rpmPct.toFixed(1)}%`;
      elRpmFill.classList.toggle('is-redline', rpm >= ENGINE_SPEC.redlineRpm);
    }

    // Surface Indicator Pill
    const surfType = waterState?.inWater ? 'WATER' : surfaceInfo?.type || 'DIRT';
    if (elSurfacePill && surfType !== lastSurfaceType) {
      lastSurfaceType = surfType;
      elSurfacePill.textContent = surfType;
      elSurfacePill.classList.remove('is-dirt', 'is-mud', 'is-rock', 'is-water');
      elSurfacePill.classList.add(`is-${surfType.toLowerCase()}`);
    }

    // Checkpoint Progress
    if (checkpointState) {
      if (elCpProgress) {
        elCpProgress.textContent = `CP ${checkpointState.currentNumber}/${checkpointState.totalCount}`;
        elCpProgress.classList.toggle('is-complete', checkpointState.completed);
      }
      if (elCpNext) {
        elCpNext.textContent = checkpointState.completed
          ? 'Lookout Summit Reached'
          : checkpointState.nextName;
      }
      if (elCpDist) {
        elCpDist.textContent = checkpointState.completed ? 'DONE' : `${checkpointState.nextDistanceM}m`;
      }
    }

    // Fuel & Rig Health Bars
    const fuel = Math.round(vehicleTelemetry.fuel ?? 100);
    const health = Math.round(vehicleTelemetry.durability ?? 100);
    const fuelLow = fuel < SURVIVAL_SPEC.fuelLowThreshold;
    const healthDamaged = health < SURVIVAL_SPEC.damagedThreshold;
    const healthCritical = health < SURVIVAL_SPEC.criticalThreshold;

    if (elFuelVal) {
      elFuelVal.textContent = `${fuel}%`;
      elFuelVal.classList.toggle('is-warn', fuelLow && fuel > 0);
      elFuelVal.classList.toggle('is-danger', fuel <= 0);
    }
    if (elFuelFill) {
      elFuelFill.style.width = `${fuel}%`;
      elFuelFill.classList.toggle('is-warn', fuelLow && fuel > 0);
      elFuelFill.classList.toggle('is-danger', fuel <= 0);
    }

    if (elHealthVal) {
      elHealthVal.textContent = healthCritical ? `${health}% LIMP` : `${health}%`;
      elHealthVal.classList.toggle('is-warn', healthDamaged && !healthCritical);
      elHealthVal.classList.toggle('is-danger', healthCritical);
    }
    if (elHealthFill) {
      elHealthFill.style.width = `${health}%`;
      elHealthFill.classList.toggle('is-warn', healthDamaged && !healthCritical);
      elHealthFill.classList.toggle('is-danger', healthCritical);
    }

    // Inclinometer Digital Readouts & Color Severity
    const absRoll = Math.abs(rollDeg);
    const absPitch = Math.abs(pitchDeg);
    const maxAngle = Math.max(absRoll, absPitch);

    if (elIncRollVal) {
      elIncRollVal.textContent = `ROLL ${Math.round(absRoll)}°`;
      applyInclinometerSeverity(elIncRollVal, absRoll);
    }
    if (elIncPitchVal) {
      elIncPitchVal.textContent = `PITCH ${Math.round(absPitch)}°`;
      applyInclinometerSeverity(elIncPitchVal, absPitch);
    }
    applyInclinometerSeverity(elIncRollRig, absRoll);
    applyInclinometerSeverity(elIncPitchRig, absPitch);
    applyInclinometerSeverity(elInclinometer, maxAngle);

    // Contextual Banners: Checkpoint Service, Hydrolock, Out of Fuel
    const showService = Boolean(vehicleTelemetry.serviceActive);
    const showHydrolock = Boolean(waterState?.hydrolocked);
    const showFuelAlert = Boolean(vehicleTelemetry.outOfFuel && !showHydrolock);

    elServiceBanner?.classList.toggle('is-hidden', !showService);
    elHydrolockAlert?.classList.toggle('is-hidden', !showHydrolock);
    elFuelAlert?.classList.toggle('is-hidden', !showFuelAlert);

    // Contextual Water Depth Bar (auto-hides on dry land)
    const showWaterBar = Boolean(waterState && (waterState.inWater || waterState.hydrolocked));
    elWaterDepthHud?.classList.toggle('is-hidden', !showWaterBar);

    if (showWaterBar && waterState) {
      const depth = waterState.waterDepth || 0;
      const pct = Math.min(100, Math.max(0, (depth / WATER_SPEC.maxDisplayDepth) * 100));
      if (elWaterDepthVal) elWaterDepthVal.textContent = `${depth.toFixed(2)}m`;
      if (elWaterDepthFill) {
        elWaterDepthFill.style.width = `${pct.toFixed(1)}%`;
        elWaterDepthFill.classList.toggle('is-deep', waterState.snorkelActive);
        elWaterDepthFill.classList.toggle(
          'is-danger',
          waterState.hydrolocked || waterState.snorkelSubmergedTimer > 0.1
        );
      }
      elSnorkelBadge?.classList.toggle('is-hidden', !waterState.snorkelActive);
    }

    // Contextual Winch Controls (shows when attached OR when reachable anchors are within 25m)
    if (winchState && elWinchControls) {
      const showWinch = winchState.attached || winchState.reachableCount > 0;
      elWinchControls.classList.toggle('is-hidden', !showWinch);
      elWinchIdleRow?.classList.toggle('is-hidden', winchState.attached);
      elWinchActiveRow?.classList.toggle('is-hidden', !winchState.attached);

      if (winchState.attached) {
        if (elWinchDistLabel) {
          const anchorTag = winchState.anchorType === 'rock' ? 'BOULDER' : 'TREE';
          elWinchDistLabel.textContent = `${winchState.distanceM.toFixed(1)}m · ${anchorTag}`;
        }
        elBtnWinchReel?.classList.toggle('is-reeling', winchState.reeling);
      } else if (elWinchHintText) {
        const count = winchState.reachableCount;
        elWinchHintText.textContent =
          count === 1
            ? '1 winch anchor in range — tap ring'
            : `${count} winch anchors in range — tap ring`;
      }
    }

    // Expanded Telemetry Debug Panel (H)
    if (telemetryVisible) {
      if (elTelPedals) {
        elTelPedals.textContent = `${Math.round(inputState.throttle * 100)}% / ${Math.round(
          inputState.brake * 100
        )}%`;
      }
      if (elTelSteer) {
        const s = inputState.steer;
        const padTag = inputState.gamepadConnected ? ' · PAD' : '';
        elTelSteer.textContent = `${s >= 0 ? '+' : ''}${s.toFixed(2)} · ${rpm} RPM${padTag}`;
      }
      if (elTelDrivetrain && drivetrainTelemetry) {
        const slip = (drivetrainTelemetry.effectiveGrip ?? drivetrainTelemetry.frictionSlip).toFixed(2);
        const tag = drivetrainTelemetry.hydrolocked
          ? ' · HYDROLOCK'
          : drivetrainTelemetry.outOfFuel
            ? ' · NO FUEL'
            : drivetrainTelemetry.damageTier === 'LIMP'
              ? ' · LIMP'
              : drivetrainTelemetry.engineBrakingActive
                ? ' · EB'
                : '';
        elTelDrivetrain.textContent = `${drivetrainTelemetry.transferCase} · ${drivetrainTelemetry.tirePsi} PSI · μ${slip}${tag}`;
      }
      if (elTelSurface) {
        const mudPct = Math.round((vehicleTelemetry.mudFactor || 0) * 100);
        const wetPct = Math.round((vehicleTelemetry.wetnessFactor || 0) * 100);
        elTelSurface.textContent = `${surfType} · M${mudPct}% · W${wetPct}%`;
      }
      if (elTelWinch && winchState) {
        elTelWinch.textContent = winchState.attached
          ? `${winchState.reeling ? 'REELING' : 'HOOKED'} · ${winchState.distanceM.toFixed(1)}m`
          : `IDLE · ${winchState.reachableCount} in 25m`;
      }
      if (elTelSurvival) {
        elTelSurvival.textContent = `${fuel}% / ${health}% (${vehicleTelemetry.damageTier || 'OK'})`;
      }
      if (elTelAttitude) {
        elTelAttitude.textContent = `${pitchDeg >= 0 ? '+' : ''}${pitchDeg.toFixed(1)}° / ${rollDeg >= 0 ? '+' : ''}${rollDeg.toFixed(1)}°`;
      }
      if (elTelAxleTilt) {
        const fTilt = vehicleTelemetry.frontAxleTiltDeg || 0;
        const rTilt = vehicleTelemetry.rearAxleTiltDeg || 0;
        elTelAxleTilt.textContent = `${fTilt >= 0 ? '+' : ''}${fTilt.toFixed(1)}° / ${rTilt >= 0 ? '+' : ''}${rTilt.toFixed(1)}°`;
      }
      if (elTelStance) {
        elTelStance.textContent = `${vehicleTelemetry.chassisY.toFixed(2)}m / ${vehicleTelemetry.wheelY.toFixed(2)}m`;
      }
      if (elTelChassis) {
        const p = vehicleTelemetry.position;
        elTelChassis.textContent = `${p.x.toFixed(1)}, ${p.y.toFixed(2)}, ${p.z.toFixed(1)}`;
      }

      const wheels = vehicleTelemetry.wheels;
      if (wheels) {
        for (let i = 0; i < 4; i++) {
          const w = wheels[i];
          const node = wheelTelNodes[i];
          if (node.contact) {
            node.contact.textContent = w.isInContact ? 'GND' : 'AIR';
            node.contact.classList.toggle('is-gnd', w.isInContact);
            node.contact.classList.toggle('is-air', !w.isInContact);
          }
          if (node.rpm) {
            node.rpm.textContent = String(Math.round(w.rpm ?? 0));
          }
          if (node.slip) {
            node.slip.textContent = `${w.slipPct ?? 0}%`;
          }
          if (node.load) {
            node.load.textContent = `${(w.loadKn ?? 0).toFixed(1)}k`;
          }
          if (node.travel) {
            node.travel.textContent = `${w.travelCm ?? 0}cm`;
          }
        }
      }
    }
  }

  function dispose() {
    document.removeEventListener('click', onDocumentClick);
    window.removeEventListener('resize', onViewportChange);
    window.removeEventListener('orientationchange', onViewportChange);
  }

  return {
    enterDrivingMode,
    setLightsState,
    setMuteState,
    syncDrivetrainUI,
    toggleTelemetry,
    setLoadingProgress,
    hideLoader,
    setGraphicsMeta,
    setGraphicsBusy,
    showWebGLFallback,
    update,
    dispose,
  };
}
