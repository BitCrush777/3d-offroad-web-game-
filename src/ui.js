import {
  DEVICE,
  DRIVETRAIN_SPEC,
  ENGINE_SPEC,
  INCLINOMETER_SPEC,
  SURVIVAL_SPEC,
  WATER_SPEC,
} from './config.js';

/**
 * Native DOM HUD Controller (Zero-Overlap 4-Corner Mobile Landscape & Desktop Layout):
 *  - Top-Left: Ultra-compact 2-row Driving + Vitals cluster (+ contextual Water Depth mini-pill)
 *  - Top-Right: [4x4] + [☰ MENU] action row + stacked Mini Inclinometer + clean 4x4 popover/desktop dock
 *  - Unified Slide-Over ☰ MENU Drawer: Quick Actions, Sky & Weather, Graphics & Display, Fullscreen
 *  - Bottom-Center: Compact contextual Winch pill ([⚓ HOOK (N)] or [HOLD: REEL] + [✕])
 *  - Throttled 18 Hz DOM updates with dirty-value caching to eliminate mobile layout thrash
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
  onSelectTimePreset,
  onSelectWeatherPreset,
  onToggleAutoCycle,
  onCycleCamera,
  onSelectCameraMode,
}) {
  const elPbrLoader = document.getElementById('pbr-loader');
  const elPbrLoaderLabel = document.getElementById('pbr-loader-label');
  const elPbrLoaderPct = document.getElementById('pbr-loader-pct');
  const elPbrLoaderFill = document.getElementById('pbr-loader-fill');

  const elTitleOverlay = document.getElementById('title-overlay');
  const elBtnStartDrive = document.getElementById('btn-start-drive');
  const elDrivingHud = document.getElementById('driving-hud');

  // Top-Left Compact Drive & Vitals Cluster
  const elModeBadge = document.getElementById('hud-mode-badge');
  const elSpeedVal = document.getElementById('hud-speed-val');
  const elRpmFill = document.getElementById('hud-rpm-fill');
  const elCpCompact = document.getElementById('hud-cp-compact');

  const elFuelFill = document.getElementById('hud-fuel-fill');
  const elFuelVal = document.getElementById('hud-fuel-val');
  const elHealthFill = document.getElementById('hud-health-fill');
  const elHealthVal = document.getElementById('hud-health-val');

  // Contextual Water Depth Mini-Pill & Alerts
  const elWaterDepthHud = document.getElementById('water-depth-hud');
  const elWaterDepthVal = document.getElementById('water-depth-val');
  const elWaterDepthFill = document.getElementById('water-depth-fill');
  const elSnorkelBadge = document.getElementById('snorkel-badge');
  const elServiceBanner = document.getElementById('service-banner');
  const elHydrolockAlert = document.getElementById('hydrolock-alert');
  const elBtnHydrolockRecover = document.getElementById('btn-hydrolock-recover');
  const elFuelAlert = document.getElementById('fuel-alert');
  const elBtnFuelRecover = document.getElementById('btn-fuel-recover');

  // Top-Right Action Row & Mini Inclinometer
  const elBtnCamera = document.getElementById('btn-camera');
  const elCameraToast = document.getElementById('camera-toast');
  const elBtnSetupDrawer = document.getElementById('btn-setup-drawer');
  const elLblSetupBadge = document.getElementById('lbl-setup-badge');
  const elBtnMenu = document.getElementById('btn-menu');
  const elSetupPanel = document.getElementById('setup-4x4-panel');

  const elInclinometer = document.getElementById('inclinometer-hud');
  const elIncRollRig = document.getElementById('inc-roll-rig');
  const elIncPitchRig = document.getElementById('inc-pitch-rig');
  const elIncRollVal = document.getElementById('inc-roll-val');
  const elIncPitchVal = document.getElementById('inc-pitch-val');

  // 4x4 Popover Controls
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

  // Contextual Bottom-Center Winch Pill
  const elWinchControls = document.getElementById('winch-controls');
  const elWinchIdleRow = document.getElementById('winch-idle-row');
  const elWinchActiveRow = document.getElementById('winch-active-row');
  const elWinchHookLabel = document.getElementById('winch-hook-label');
  const elBtnWinchNearest = document.getElementById('btn-winch-nearest');
  const elBtnWinchReel = document.getElementById('btn-winch-reel');
  const elBtnWinchDetach = document.getElementById('btn-winch-detach');

  // Unified Slide-Over ☰ MENU Drawer
  const elMenuBackdrop = document.getElementById('menu-backdrop');
  const elMenuDrawer = document.getElementById('menu-drawer');
  const elMenuBody = document.getElementById('menu-body');
  const elBtnMenuClose = document.getElementById('btn-menu-close');
  const elBtnMenuResume = document.getElementById('btn-menu-resume');

  // Menu Quick Actions
  const elBtnLights = document.getElementById('btn-lights');
  const elLblLights = document.getElementById('lbl-lights');
  const elBtnMute = document.getElementById('btn-mute');
  const elIconAudioOn = document.getElementById('icon-audio-on');
  const elIconAudioOff = document.getElementById('icon-audio-off');
  const elLblMute = document.getElementById('lbl-mute');
  const elBtnReset = document.getElementById('btn-reset');
  const elBtnRecoverCp = document.getElementById('btn-recover-cp');

  // Menu Camera, Sky & Weather Controls
  const elCamButtons = Array.from(document.querySelectorAll('.cam-mode-btn'));
  const elBtnAutoCycle = document.getElementById('btn-weather-autocycle');
  const elTimeButtons = Array.from(document.querySelectorAll('.weather-time-btn'));
  const elWeatherButtons = Array.from(document.querySelectorAll('.weather-mode-btn'));

  // Menu Graphics & Display Controls
  const elGfxMetaBadge = document.getElementById('gfx-meta-badge');
  const elGfxTierButtons = Array.from(document.querySelectorAll('.gfx-tier-btn'));
  const elBtnScanTextures = document.getElementById('btn-scan-textures');
  const elGfxStatusText = document.getElementById('gfx-status-text');
  const elBtnTelemetry = document.getElementById('btn-telemetry');
  const elLblTelemetryState = document.getElementById('lbl-telemetry-state');
  const elBtnTouchToggle = document.getElementById('btn-touch-toggle');
  const elLblTouchState = document.getElementById('lbl-touch-state');
  const elBtnFullscreen = document.getElementById('btn-fullscreen');
  const elLblFullscreenState = document.getElementById('lbl-fullscreen-state');

  // Telemetry Debug Nodes
  const elTelemetryPanel = document.getElementById('telemetry-panel');
  const elTelPerf = document.getElementById('tel-perf');
  const elTelPedals = document.getElementById('tel-pedals');
  const elTelSteer = document.getElementById('tel-steer');
  const elTelDrivetrain = document.getElementById('tel-drivetrain');
  const elTelSurface = document.getElementById('tel-surface');
  const elTelWeather = document.getElementById('tel-weather');
  const elTelWinch = document.getElementById('tel-winch');
  const elTelSurvival = document.getElementById('tel-survival');
  const elTelAttitude = document.getElementById('tel-attitude');
  const elTelAxleTilt = document.getElementById('tel-axle-tilt');
  const elTelStance = document.getElementById('tel-stance');
  const elTelGroundSync = document.getElementById('tel-ground-sync');
  const elTelStaticHold = document.getElementById('tel-static-hold');
  const elTelChassis = document.getElementById('tel-chassis');
  const elTelTexTier = document.getElementById('tel-tex-tier');
  const elTelTexGpu = document.getElementById('tel-tex-gpu');

  const wheelTelNodes = [0, 1, 2, 3].map((i) => ({
    contact: document.getElementById(`tel-w${i}-contact`),
    hitY: document.getElementById(`tel-w${i}-hity`),
    hubY: document.getElementById(`tel-w${i}-huby`),
    comp: document.getElementById(`tel-w${i}-comp`),
    omega: document.getElementById(`tel-w${i}-omega`),
  }));

  const elTouchControls = document.getElementById('touch-controls');
  const elRotatePrompt = document.getElementById('rotate-prompt');
  const elBtnDismissRotate = document.getElementById('btn-dismiss-rotate');
  const elWebglFallback = document.getElementById('webgl-fallback');

  // UI State
  let isPlaying = false;
  let lightsOn = false;
  let muted = false;
  let telemetryVisible = false;
  let menuOpen = false;
  let setupPopoverOpen = false;
  let desktopSetupExpanded = true;
  let touchControlsVisible = DEVICE.isTouch || DEVICE.isMobile;
  let rotatePromptDismissed = false;
  let reelPointerId = null;

  // Performance & 18 Hz DOM throttle state + dirty caches (zero layout thrash)
  let fpsFrameCount = 0;
  let fpsAccumTime = 0;
  let displayedFps = 60;
  let hudRefreshAccum = 0;
  let lastSpeedStr = '';
  let lastRpmPctStr = '';
  let lastCpStr = '';
  let lastFuelStr = '';
  let lastHealthStr = '';
  let lastRollStr = '';
  let lastPitchStr = '';
  let lastRollDeg = 999;
  let lastPitchDeg = 999;
  let lastWaterDepthStr = '';
  let lastWinchHookStr = '';
  let resizeTimerId = 0;

  // Fullscreen API feature detection (Android Chrome / Desktop)
  const fullscreenSupported = Boolean(
    typeof document !== 'undefined' &&
      (document.documentElement?.requestFullscreen ||
        document.documentElement?.webkitRequestFullscreen) &&
      (document.fullscreenEnabled !== false)
  );
  if (elBtnFullscreen) {
    elBtnFullscreen.classList.toggle('is-hidden', !fullscreenSupported);
  }

  // Auto-hide Touch Controls toggle on pure touch phones where pads are always active
  if (elBtnTouchToggle && DEVICE.isPureTouchPhone) {
    elBtnTouchToggle.classList.add('is-hidden');
  }

  function isDesktopDockedMode() {
    return (
      typeof window !== 'undefined' &&
      window.innerWidth >= 1024 &&
      Boolean(window.matchMedia?.('(pointer: fine)').matches) &&
      !touchControlsVisible
    );
  }

  function syncFullscreenUI() {
    if (!elBtnFullscreen) return;
    const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    elBtnFullscreen.classList.toggle('is-active', isFs);
    elBtnFullscreen.setAttribute('aria-pressed', String(isFs));
    if (elLblFullscreenState) elLblFullscreenState.textContent = isFs ? 'ON' : 'OFF';
  }

  function syncMenuUI() {
    elMenuDrawer?.classList.toggle('is-hidden', !menuOpen);
    elMenuBackdrop?.classList.toggle('is-hidden', !menuOpen);
    elBtnMenu?.classList.toggle('is-active', menuOpen);
    elBtnMenu?.setAttribute('aria-expanded', String(menuOpen));
  }

  function syncSetupLayout() {
    const dockedDesktop = isDesktopDockedMode();
    elSetupPanel?.classList.toggle('is-desktop-docked', dockedDesktop);

    const visible = dockedDesktop ? desktopSetupExpanded : setupPopoverOpen;
    elSetupPanel?.classList.toggle('is-hidden', !visible);
    elBtnSetupDrawer?.classList.toggle('is-active', visible);
    elBtnSetupDrawer?.setAttribute('aria-expanded', String(visible));
  }

  function closeOverlays() {
    let changed = false;
    if (menuOpen) {
      menuOpen = false;
      syncMenuUI();
      changed = true;
    }
    if (setupPopoverOpen) {
      setupPopoverOpen = false;
      syncSetupLayout();
      changed = true;
    }
    return changed;
  }

  function syncTouchControlsUI() {
    if (DEVICE.isPureTouchPhone) {
      touchControlsVisible = true;
    }
    elTouchControls?.classList.toggle('is-hidden', !touchControlsVisible);
    elBtnTouchToggle?.classList.toggle('is-active', touchControlsVisible);
    elBtnTouchToggle?.setAttribute('aria-pressed', String(touchControlsVisible));
    if (elLblTouchState) elLblTouchState.textContent = touchControlsVisible ? 'ON' : 'OFF';
    syncSetupLayout();
  }

  function syncLightsUI() {
    elBtnLights?.classList.toggle('is-active', lightsOn);
    elBtnLights?.setAttribute('aria-pressed', String(lightsOn));
    if (elLblLights) elLblLights.textContent = lightsOn ? 'Lights: ON' : 'Lights: OFF';
  }

  function syncMuteUI() {
    elBtnMute?.classList.toggle('is-active', muted);
    elBtnMute?.setAttribute('aria-pressed', String(muted));
    elIconAudioOn?.classList.toggle('is-hidden', muted);
    elIconAudioOff?.classList.toggle('is-hidden', !muted);
    if (elLblMute) elLblMute.textContent = muted ? 'Sound: MUTE' : 'Sound: ON';
  }

  function syncTelemetryUI() {
    elTelemetryPanel?.classList.toggle('is-hidden', !telemetryVisible);
    elBtnTelemetry?.classList.toggle('is-active', telemetryVisible);
    elBtnTelemetry?.setAttribute('aria-pressed', String(telemetryVisible));
    if (elLblTelemetryState) elLblTelemetryState.textContent = telemetryVisible ? 'ON' : 'OFF';
  }

  function syncDrivetrainUI(dtState) {
    if (!dtState) return;
    if (elModeBadge) elModeBadge.textContent = dtState.transferCase;

    // Compact badge on [4x4] top-right button: e.g. "4H", "4L • F", "4L • L/L"
    if (elLblSetupBadge) {
      const f = dtState.frontDiffLocked;
      const r = dtState.rearDiffLocked;
      const lockSuffix = f && r ? ' • L/L' : f ? ' • F' : r ? ' • R' : '';
      elLblSetupBadge.textContent = `${dtState.transferCase}${lockSuffix}`;
    }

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
    const vw = window.visualViewport?.width || window.innerWidth;
    const vh = window.visualViewport?.height || window.innerHeight;
    const isPortraitPhone = DEVICE.isTouch && vh > vw && vw <= 760;
    const shouldShow = isPlaying && isPortraitPhone && !rotatePromptDismissed;
    elRotatePrompt.classList.toggle('is-hidden', !shouldShow);
  }

  function onViewportChange() {
    window.clearTimeout(resizeTimerId);
    resizeTimerId = window.setTimeout(() => {
      syncSetupLayout();
      updateRotatePrompt();
    }, 100);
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
    syncMenuUI();
    syncFullscreenUI();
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

  function syncWeatherUI(weatherState) {
    if (!weatherState) return;
    elTimeButtons.forEach((btn) => {
      const active = btn.dataset.time === weatherState.timePreset;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    elWeatherButtons.forEach((btn) => {
      const active = btn.dataset.weather === weatherState.weatherPreset;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    if (elBtnAutoCycle) {
      const on = Boolean(weatherState.autoCycle);
      elBtnAutoCycle.classList.toggle('is-active', on);
      elBtnAutoCycle.setAttribute('aria-pressed', String(on));
      elBtnAutoCycle.textContent = on ? 'Auto Cycle: ON' : 'Auto Cycle: OFF';
    }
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
    }, 200);
  }

  function setGraphicsMeta(meta) {
    if (!meta) return;
    const microTag = meta.microDetailEnabled ? ' + Micro' : '';
    const packTag = meta.externalPackLoaded ? ' · PACK' : '';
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
    if (elTelTexGpu) {
      elTelTexGpu.textContent = `${meta.anisotropy}x · ${meta.maxTextureSize}px`;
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

  // Helper to stop pointer propagation to WebGL canvas orbit/raycast handlers
  function blockCanvasPointers(el) {
    if (!el) return;
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.addEventListener('pointermove', (e) => e.stopPropagation());
    el.addEventListener('pointerup', (e) => e.stopPropagation());
  }

  // Scroll-safe isolation for scrollable drawers/panels: stops bubbling to 3D orbit/zoom
  // while NEVER calling preventDefault() so native touch & wheel scrolling work seamlessly.
  function isolateScrollablePanel(el) {
    if (!el) return;
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
    el.addEventListener('touchmove', (e) => e.stopPropagation(), { passive: true });
    el.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
  }

  blockCanvasPointers(elWinchControls);
  blockCanvasPointers(elMenuBackdrop);
  blockCanvasPointers(elBtnMenu);
  blockCanvasPointers(elBtnSetupDrawer);

  isolateScrollablePanel(elMenuDrawer);
  isolateScrollablePanel(elMenuBody);
  isolateScrollablePanel(elSetupPanel);
  isolateScrollablePanel(elTelemetryPanel);

  // Winch HOLD: REEL button (pointer capture + stopPropagation)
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

  // Top-Right [☰ MENU] & [4×4] Mutual-Exclusion Popover Controls
  elBtnMenu?.addEventListener('click', (e) => {
    e.stopPropagation();
    menuOpen = !menuOpen;
    if (menuOpen && setupPopoverOpen) {
      setupPopoverOpen = false;
      syncSetupLayout();
    }
    syncMenuUI();
  });

  elBtnMenuClose?.addEventListener('click', (e) => {
    e.stopPropagation();
    menuOpen = false;
    syncMenuUI();
  });

  elBtnMenuResume?.addEventListener('click', (e) => {
    e.stopPropagation();
    menuOpen = false;
    syncMenuUI();
  });

  elMenuBackdrop?.addEventListener('click', (e) => {
    e.stopPropagation();
    menuOpen = false;
    syncMenuUI();
  });

  elBtnCamera?.addEventListener('click', (e) => {
    e.stopPropagation();
    onCycleCamera?.();
  });

  elBtnSetupDrawer?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isDesktopDockedMode()) {
      desktopSetupExpanded = !desktopSetupExpanded;
    } else {
      setupPopoverOpen = !setupPopoverOpen;
      if (setupPopoverOpen && menuOpen) {
        menuOpen = false;
        syncMenuUI();
      }
    }
    syncSetupLayout();
  });

  // Close floating 4x4 popover when tapping canvas outside
  const onDocumentClick = (e) => {
    if (
      setupPopoverOpen &&
      !isDesktopDockedMode() &&
      !elSetupPanel?.contains(e.target) &&
      !elBtnSetupDrawer?.contains(e.target)
    ) {
      setupPopoverOpen = false;
      syncSetupLayout();
    }
  };
  document.addEventListener('click', onDocumentClick);

  // Title, Quick Actions & Recovery Handlers
  elBtnStartDrive?.addEventListener('click', () => onStartDrive?.());

  elBtnReset?.addEventListener('click', () => {
    onReset?.();
    menuOpen = false;
    syncMenuUI();
  });

  elBtnRecoverCp?.addEventListener('click', () => {
    onRecoverCheckpoint?.();
    menuOpen = false;
    syncMenuUI();
  });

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
    if (DEVICE.isPureTouchPhone) return;
    touchControlsVisible = !touchControlsVisible;
    if (touchControlsVisible) setupPopoverOpen = false;
    syncTouchControlsUI();
  });

  elBtnTelemetry?.addEventListener('click', () => toggleTelemetry());

  // Fullscreen helper inside ☰ MENU
  elBtnFullscreen?.addEventListener('click', async () => {
    try {
      const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      if (!isFs) {
        if (document.documentElement.requestFullscreen) {
          await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
        } else if (document.documentElement.webkitRequestFullscreen) {
          document.documentElement.webkitRequestFullscreen();
        }
      } else if (document.exitFullscreen) {
        await document.exitFullscreen();
      } else if (document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
      }
    } catch {
      // Fullscreen rejected by browser policy (e.g. iframe restriction)
    }
    syncFullscreenUI();
  });
  document.addEventListener('fullscreenchange', syncFullscreenUI);
  document.addEventListener('webkitfullscreenchange', syncFullscreenUI);

  // Camera View handlers inside ☰ MENU
  elCamButtons.forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const cam = btn.dataset.cam;
      if (cam) onSelectCameraMode?.(cam);
    });
  });

  // Sky & Weather handlers inside ☰ MENU
  elTimeButtons.forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const t = btn.dataset.time;
      if (t) onSelectTimePreset?.(t);
    });
  });

  elWeatherButtons.forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const w = btn.dataset.weather;
      if (w) onSelectWeatherPreset?.(w);
    });
  });

  elBtnAutoCycle?.addEventListener('click', (e) => {
    e.stopPropagation();
    onToggleAutoCycle?.();
  });

  // Graphics Tier handlers inside ☰ MENU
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

  // 4x4 Popover Drivetrain handlers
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
  window.visualViewport?.addEventListener('resize', onViewportChange);

  function applyInclinometerSeverity(el, absDeg) {
    if (!el) return;
    const isDanger = absDeg >= INCLINOMETER_SPEC.redAngleDeg;
    const isWarn = !isDanger && absDeg >= INCLINOMETER_SPEC.amberAngleDeg;
    el.classList.toggle('is-warn', isWarn);
    el.classList.toggle('is-danger', isDanger);
  }

  /**
   * Throttled HUD refresh (~18 Hz / every 55ms) with dirty-value comparison
   * to prevent mobile layout thrash while keeping gauges crisp and responsive.
   */
  function update(
    rawDt,
    inputState,
    vehicleTelemetry,
    drivetrainTelemetry,
    surfaceInfo = null,
    checkpointState = null,
    waterState = null,
    winchState = null,
    weatherState = null
  ) {
    fpsFrameCount++;
    fpsAccumTime += rawDt;
    if (fpsAccumTime >= 0.4) {
      displayedFps = Math.round(fpsFrameCount / fpsAccumTime);
      fpsFrameCount = 0;
      fpsAccumTime = 0;
    }

    if (!isPlaying) return;

    // Throttle all DOM mutations to ~18 Hz (55ms interval) for flat 60 FPS mobile frame pacing
    hudRefreshAccum += rawDt;
    if (hudRefreshAccum < 0.055) return;
    hudRefreshAccum = 0;

    // 1. Speed & RPM (Top-Left Row 1)
    const speedStr = String(Math.round(vehicleTelemetry.speedKmh));
    if (elSpeedVal && speedStr !== lastSpeedStr) {
      lastSpeedStr = speedStr;
      elSpeedVal.textContent = speedStr;
    }

    const rpm = drivetrainTelemetry?.engineRpm ?? 0;
    const rpmPct =
      rpm > 0
        ? Math.min(
            100,
            Math.max(4, ((rpm - ENGINE_SPEC.idleRpm) / (ENGINE_SPEC.maxRpm - ENGINE_SPEC.idleRpm)) * 100)
          )
        : 0;
    const rpmPctStr = `${Math.round(rpmPct)}%`;
    if (elRpmFill) {
      if (rpmPctStr !== lastRpmPctStr) {
        lastRpmPctStr = rpmPctStr;
        elRpmFill.style.width = rpmPctStr;
      }
      elRpmFill.classList.toggle('is-redline', rpm >= ENGINE_SPEC.redlineRpm);
    }

    // Compact Checkpoint Progress: "CP 1/5 • 60m"
    if (checkpointState && elCpCompact) {
      const cpStr = checkpointState.completed
        ? `CP ${checkpointState.totalCount}/${checkpointState.totalCount} • DONE`
        : `CP ${checkpointState.currentNumber}/${checkpointState.totalCount} • ${checkpointState.nextDistanceM}m`;
      if (cpStr !== lastCpStr) {
        lastCpStr = cpStr;
        elCpCompact.textContent = cpStr;
      }
      elCpCompact.classList.toggle('is-complete', Boolean(checkpointState.completed));
    }

    // 2. Fuel & Rig Health Vitals (Top-Left Row 2)
    const fuel = Math.round(vehicleTelemetry.fuel ?? 100);
    const health = Math.round(vehicleTelemetry.durability ?? 100);
    const fuelLow = fuel < SURVIVAL_SPEC.fuelLowThreshold;
    const healthDamaged = health < SURVIVAL_SPEC.damagedThreshold;
    const healthCritical = health < SURVIVAL_SPEC.criticalThreshold;

    const fuelStr = `${fuel}%`;
    if (fuelStr !== lastFuelStr) {
      lastFuelStr = fuelStr;
      if (elFuelVal) elFuelVal.textContent = fuelStr;
      if (elFuelFill) elFuelFill.style.width = fuelStr;
    }
    elFuelVal?.classList.toggle('is-warn', fuelLow && fuel > 0);
    elFuelVal?.classList.toggle('is-danger', fuel <= 0);
    elFuelFill?.classList.toggle('is-warn', fuelLow && fuel > 0);
    elFuelFill?.classList.toggle('is-danger', fuel <= 0);

    const healthStr = `${health}%`;
    if (healthStr !== lastHealthStr) {
      lastHealthStr = healthStr;
      if (elHealthVal) elHealthVal.textContent = healthStr;
      if (elHealthFill) elHealthFill.style.width = healthStr;
    }
    elHealthVal?.classList.toggle('is-warn', healthDamaged && !healthCritical);
    elHealthVal?.classList.toggle('is-danger', healthCritical);
    elHealthFill?.classList.toggle('is-warn', healthDamaged && !healthCritical);
    elHealthFill?.classList.toggle('is-danger', healthCritical);

    // 3. Mini Inclinometer (Top-Right Stacked Below Buttons)
    const pitchDeg = vehicleTelemetry.pitchDeg || 0;
    const rollDeg = vehicleTelemetry.rollDeg || 0;
    const absRoll = Math.abs(rollDeg);
    const absPitch = Math.abs(pitchDeg);
    const maxAngle = Math.max(absRoll, absPitch);

    if (elIncRollRig && Math.abs(rollDeg - lastRollDeg) >= 0.25) {
      lastRollDeg = rollDeg;
      elIncRollRig.style.transform = `rotate(${rollDeg.toFixed(1)}deg)`;
    }
    if (elIncPitchRig && Math.abs(pitchDeg - lastPitchDeg) >= 0.25) {
      lastPitchDeg = pitchDeg;
      elIncPitchRig.style.transform = `rotate(${pitchDeg.toFixed(1)}deg)`;
    }

    const rollStr = `ROLL ${Math.round(absRoll)}°`;
    if (elIncRollVal && rollStr !== lastRollStr) {
      lastRollStr = rollStr;
      elIncRollVal.textContent = rollStr;
    }
    const pitchStr = `PITCH ${Math.round(absPitch)}°`;
    if (elIncPitchVal && pitchStr !== lastPitchStr) {
      lastPitchStr = pitchStr;
      elIncPitchVal.textContent = pitchStr;
    }
    applyInclinometerSeverity(elIncRollVal, absRoll);
    applyInclinometerSeverity(elIncPitchVal, absPitch);
    applyInclinometerSeverity(elIncRollRig, absRoll);
    applyInclinometerSeverity(elIncPitchRig, absPitch);
    applyInclinometerSeverity(elInclinometer, maxAngle);

    // 4. Contextual Water Depth Mini-Pill (below Row 2, auto-hidden on dry land)
    const showWaterBar = Boolean(waterState && (waterState.inWater || waterState.hydrolocked));
    elWaterDepthHud?.classList.toggle('is-hidden', !showWaterBar);
    if (showWaterBar && waterState) {
      const depth = waterState.waterDepth || 0;
      const depthStr = `${depth.toFixed(1)}m`;
      if (elWaterDepthVal && depthStr !== lastWaterDepthStr) {
        lastWaterDepthStr = depthStr;
        elWaterDepthVal.textContent = depthStr;
      }
      if (elWaterDepthFill) {
        const pct = Math.min(100, Math.max(0, (depth / WATER_SPEC.maxDisplayDepth) * 100));
        elWaterDepthFill.style.width = `${pct.toFixed(0)}%`;
        elWaterDepthFill.classList.toggle('is-deep', waterState.snorkelActive);
        elWaterDepthFill.classList.toggle(
          'is-danger',
          waterState.hydrolocked || waterState.snorkelSubmergedTimer > 0.1
        );
      }
      elSnorkelBadge?.classList.toggle('is-hidden', !waterState.snorkelActive);
    }

    // 5. Contextual Service, Hydrolock & Fuel Banners
    const showService = Boolean(vehicleTelemetry.serviceActive);
    const showHydrolock = Boolean(waterState?.hydrolocked);
    const showFuelAlert = Boolean(vehicleTelemetry.outOfFuel && !showHydrolock);
    elServiceBanner?.classList.toggle('is-hidden', !showService);
    elHydrolockAlert?.classList.toggle('is-hidden', !showHydrolock);
    elFuelAlert?.classList.toggle('is-hidden', !showFuelAlert);

    // 6. Contextual Bottom-Center Winch Pill (strictly hidden when no anchors in range)
    if (winchState && elWinchControls) {
      const showWinch = winchState.attached || winchState.reachableCount > 0;
      elWinchControls.classList.toggle('is-hidden', !showWinch);
      elWinchIdleRow?.classList.toggle('is-hidden', winchState.attached);
      elWinchActiveRow?.classList.toggle('is-hidden', !winchState.attached);

      if (winchState.attached) {
        elBtnWinchReel?.classList.toggle('is-reeling', winchState.reeling);
      } else if (elWinchHookLabel) {
        const hookStr = `HOOK (${winchState.reachableCount})`;
        if (hookStr !== lastWinchHookStr) {
          lastWinchHookStr = hookStr;
          elWinchHookLabel.textContent = hookStr;
        }
      }
    }

    // 7. Expanded Telemetry Debug Panel (only mutates DOM when visible!)
    if (telemetryVisible) {
      const surfType = waterState?.inWater ? 'WATER' : surfaceInfo?.type || 'DIRT';
      if (elTelPerf) {
        elTelPerf.textContent = `${displayedFps} FPS · ${DEVICE.profileLabel}`;
      }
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
      if (elTelWeather && weatherState) {
        const autoTag = weatherState.autoCycle ? ' · AUTO' : '';
        elTelWeather.textContent = `${weatherState.timeLabel} · ${weatherState.weatherLabel}${autoTag}`;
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
      if (elTelGroundSync) {
        const deltaMm = Math.round(vehicleTelemetry.groundSyncDeltaMm ?? 0);
        elTelGroundSync.textContent = `${deltaMm}mm`;
        elTelGroundSync.classList.toggle('is-ok', deltaMm <= 5);
        elTelGroundSync.classList.toggle('is-warn', deltaMm > 5 && deltaMm <= 20);
        elTelGroundSync.classList.toggle('is-danger', deltaMm > 20);
      }
      if (elTelStaticHold) {
        const holdOn = Boolean(
          drivetrainTelemetry?.staticHoldActive ?? vehicleTelemetry.staticHoldActive
        );
        elTelStaticHold.textContent = holdOn ? 'ON' : 'OFF';
        elTelStaticHold.classList.toggle('is-ok', holdOn);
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
          if (node.hitY) {
            node.hitY.textContent = w.isInContact ? (w.hitY ?? 0).toFixed(2) : '--';
          }
          if (node.hubY) node.hubY.textContent = (w.hubY ?? 0).toFixed(2);
          if (node.comp) node.comp.textContent = `${w.compressionPct ?? 0}%`;
          if (node.omega) {
            const om = Math.abs(w.omegaRadS ?? 0) < 0.005 ? 0 : (w.omegaRadS ?? 0);
            node.omega.textContent = om.toFixed(2);
          }
        }
      }
    }
  }

  let cameraToastTimerId = 0;

  function syncCameraModeUI(cameraMode = 'CHASE', showToast = false) {
    const mode = String(cameraMode || 'CHASE').toUpperCase();
    elCamButtons.forEach((btn) => {
      const active = btn.dataset.cam === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    elBtnCamera?.classList.toggle('is-active', mode !== 'CHASE');

    if (showToast && elCameraToast) {
      elCameraToast.textContent = `CAMERA: ${mode}`;
      elCameraToast.classList.remove('is-hidden');
      window.clearTimeout(cameraToastTimerId);
      cameraToastTimerId = window.setTimeout(() => {
        elCameraToast.classList.add('is-hidden');
      }, 1500);
    }
  }

  function dispose() {
    window.clearTimeout(resizeTimerId);
    window.clearTimeout(cameraToastTimerId);
    document.removeEventListener('click', onDocumentClick);
    document.removeEventListener('fullscreenchange', syncFullscreenUI);
    document.removeEventListener('webkitfullscreenchange', syncFullscreenUI);
    window.removeEventListener('resize', onViewportChange);
    window.removeEventListener('orientationchange', onViewportChange);
    window.visualViewport?.removeEventListener('resize', onViewportChange);
  }

  return {
    enterDrivingMode,
    closeOverlays,
    setLightsState,
    setMuteState,
    syncDrivetrainUI,
    syncWeatherUI,
    syncCameraModeUI,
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
