import { DRIVETRAIN_SPEC, GAMEPAD_SPEC } from './config.js';

const TRANSFER_CASE_ORDER = ['2H', '4H', '4L'];

function applyDeadzone(value, deadzone) {
  const abs = Math.abs(value);
  if (abs <= deadzone) return 0;
  return Math.sign(value) * ((abs - deadzone) / (1 - deadzone));
}

/**
 * Unified Cross-Platform Input Manager
 * (Desktop Keyboard/Mouse + Mobile Multi-Touch + HTML5 Gamepad API)
 *
 * Phase 4 Normalized Output State:
 * {
 *   throttle: 0..1,
 *   brake: 0..1,
 *   steer: -1..1,
 *   winchReel: boolean,
 *   lights: boolean,
 *   reset: boolean,
 *   transferCase: '2H' | '4H' | '4L',
 *   frontDiffLocked: boolean,
 *   rearDiffLocked: boolean,
 *   tirePsi: 10..32,
 *   gamepadConnected: boolean
 * }
 */
export function createInputManager({ canvasContainer, cameraRig, callbacks }) {
  const state = {
    throttle: 0,
    brake: 0,
    steer: 0,
    winchReel: false,
    lights: false,
    reset: false,
    transferCase: '4H',
    frontDiffLocked: false,
    rearDiffLocked: false,
    tirePsi: DRIVETRAIN_SPEC.psiDefault,
    gamepadConnected: false,
  };

  let drivingEnabled = false;
  let audioUnlockedSent = false;

  // Held digital keyboard flags
  const keys = {
    forward: false,
    backward: false,
    left: false,
    right: false,
    winchReel: false,
  };

  // On-screen touch/mouse Winch Reel button hold state
  let touchWinchReel = false;

  // Multi-touch steering pad pointer sets
  const leftSteerPointers = new Set();
  const rightSteerPointers = new Set();

  // Progressive vertical touch pedal values (0 or 0.10..1.00)
  let touchGasValue = 0;
  let touchBrakeValue = 0;
  let gasPointerId = null;
  let brakePointerId = null;

  // Center-screen orbit drag pointer state
  let orbitPointerId = null;
  let lastOrbitX = 0;
  let lastOrbitY = 0;

  // Smooth analog ramp values for keyboard feel
  let smoothThrottle = 0;
  let smoothBrake = 0;
  let smoothSteer = 0;

  // Gamepad rising-edge button tracking
  const prevPadButtons = {
    a: false,
    b: false,
    x: false,
    y: false,
    lb: false,
    rb: false,
    dpadLeft: false,
    dpadRight: false,
  };

  // DOM Elements for Touch Controls
  const elSteerLeft = document.getElementById('touch-steer-left');
  const elSteerRight = document.getElementById('touch-steer-right');
  const elPedalGas = document.getElementById('touch-pedal-gas');
  const elPedalBrake = document.getElementById('touch-pedal-brake');
  const elGasFill = document.getElementById('touch-gas-fill');
  const elBrakeFill = document.getElementById('touch-brake-fill');
  const elGasPct = document.getElementById('touch-gas-pct');
  const elBrakePct = document.getElementById('touch-brake-pct');

  function triggerFirstInteraction() {
    if (!audioUnlockedSent) {
      audioUnlockedSent = true;
      callbacks?.onFirstInteraction?.();
    }
  }

  function notifyDrivetrainChanged() {
    callbacks?.onDrivetrainChange?.({
      transferCase: state.transferCase,
      frontDiffLocked: state.frontDiffLocked,
      rearDiffLocked: state.rearDiffLocked,
      tirePsi: state.tirePsi,
    });
  }

  function setTransferCase(mode) {
    if (!TRANSFER_CASE_ORDER.includes(mode)) return;
    state.transferCase = mode;
    notifyDrivetrainChanged();
  }

  function cycleTransferCase() {
    const idx = TRANSFER_CASE_ORDER.indexOf(state.transferCase);
    const next = TRANSFER_CASE_ORDER[(idx + 1) % TRANSFER_CASE_ORDER.length];
    setTransferCase(next);
  }

  function toggleFrontDiff() {
    state.frontDiffLocked = !state.frontDiffLocked;
    notifyDrivetrainChanged();
  }

  function toggleRearDiff() {
    state.rearDiffLocked = !state.rearDiffLocked;
    notifyDrivetrainChanged();
  }

  function adjustTirePsi(delta) {
    const prev = state.tirePsi;
    const next = Math.min(
      DRIVETRAIN_SPEC.psiMax,
      Math.max(DRIVETRAIN_SPEC.psiMin, prev + delta)
    );
    if (next !== prev) {
      state.tirePsi = next;
      if (next < prev) {
        callbacks?.onPsiLowered?.(next);
      }
      notifyDrivetrainChanged();
    }
  }

  function setTouchWinchReel(active) {
    touchWinchReel = Boolean(active);
  }

  function updatePedalVisual(fillEl, pctEl, trackEl, value) {
    const pct = Math.round(value * 100);
    if (fillEl) fillEl.style.height = `${pct}%`;
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (trackEl) {
      trackEl.classList.toggle('is-pressed', value > 0);
      trackEl.setAttribute('aria-valuenow', String(pct));
    }
  }

  /**
   * Computes progressive 10%..100% output based on vertical thumb position inside pedal track.
   */
  function computeProgressivePedal(el, clientY) {
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return 0.5;
    const normFromBottom = 1 - (clientY - rect.top) / rect.height;
    const clamped = Math.min(1, Math.max(0, normFromBottom));
    return 0.1 + clamped * 0.9;
  }

  // ---------------------------------------------------------------------------
  // 1. Keyboard Controls (Desktop)
  // ---------------------------------------------------------------------------
  const nonRepeatCodes = new Set([
    'KeyR',
    'KeyC',
    'KeyL',
    'KeyH',
    'KeyG',
    'KeyF',
    'KeyV',
    'KeyX',
    'KeyM',
    'KeyT',
    'KeyY',
    'Escape',
    'Digit1',
    'Digit2',
    'Digit3',
  ]);

  function onKeyDown(e) {
    triggerFirstInteraction();

    if (e.repeat && nonRepeatCodes.has(e.code)) {
      return;
    }

    if (!drivingEnabled && (e.code === 'Enter' || e.code === 'Space')) {
      e.preventDefault();
      callbacks?.onStartDrive?.();
      return;
    }

    switch (e.code) {
      case 'KeyW':
      case 'ArrowUp':
        e.preventDefault();
        keys.forward = true;
        break;
      case 'KeyS':
      case 'ArrowDown':
        e.preventDefault();
        keys.backward = true;
        break;
      case 'KeyA':
      case 'ArrowLeft':
        e.preventDefault();
        keys.left = true;
        break;
      case 'KeyD':
      case 'ArrowRight':
        e.preventDefault();
        keys.right = true;
        break;
      case 'KeyE':
        if (drivingEnabled) {
          keys.winchReel = true;
        }
        break;
      case 'KeyX':
        if (drivingEnabled) {
          callbacks?.onWinchDetach?.();
        }
        break;
      case 'KeyM':
        callbacks?.onToggleMute?.();
        break;
      case 'KeyR':
        if (drivingEnabled) {
          state.reset = true;
          callbacks?.onReset?.();
        }
        break;
      case 'KeyC':
        if (drivingEnabled) {
          callbacks?.onRecoverCheckpoint?.();
        }
        break;
      case 'KeyL':
        if (drivingEnabled) {
          state.lights = !state.lights;
          callbacks?.onToggleLights?.(state.lights);
        }
        break;
      case 'KeyH':
        if (drivingEnabled) {
          callbacks?.onToggleTelemetry?.();
        }
        break;
      case 'KeyT':
        callbacks?.onCycleTime?.();
        break;
      case 'KeyY':
        callbacks?.onCycleWeather?.();
        break;
      case 'Escape':
        callbacks?.onEscape?.();
        break;
      case 'KeyG':
        if (drivingEnabled) cycleTransferCase();
        break;
      case 'Digit1':
        if (drivingEnabled) setTransferCase('2H');
        break;
      case 'Digit2':
        if (drivingEnabled) setTransferCase('4H');
        break;
      case 'Digit3':
        if (drivingEnabled) setTransferCase('4L');
        break;
      case 'KeyF':
        if (drivingEnabled) toggleFrontDiff();
        break;
      case 'KeyV':
        if (drivingEnabled) toggleRearDiff();
        break;
      case 'BracketLeft':
      case 'Minus':
        if (drivingEnabled) adjustTirePsi(-DRIVETRAIN_SPEC.psiStep);
        break;
      case 'BracketRight':
      case 'Equal':
        if (drivingEnabled) adjustTirePsi(DRIVETRAIN_SPEC.psiStep);
        break;
      default:
        break;
    }
  }

  function onKeyUp(e) {
    switch (e.code) {
      case 'KeyW':
      case 'ArrowUp':
        keys.forward = false;
        break;
      case 'KeyS':
      case 'ArrowDown':
        keys.backward = false;
        break;
      case 'KeyA':
      case 'ArrowLeft':
        keys.left = false;
        break;
      case 'KeyD':
      case 'ArrowRight':
        keys.right = false;
        break;
      case 'KeyE':
        keys.winchReel = false;
        break;
      default:
        break;
    }
  }

  function onGlobalPointerDown() {
    triggerFirstInteraction();
  }

  function clearAllHeldInputs() {
    keys.forward = false;
    keys.backward = false;
    keys.left = false;
    keys.right = false;
    keys.winchReel = false;
    touchWinchReel = false;

    leftSteerPointers.clear();
    rightSteerPointers.clear();
    elSteerLeft?.classList.remove('is-pressed');
    elSteerRight?.classList.remove('is-pressed');

    gasPointerId = null;
    brakePointerId = null;
    touchGasValue = 0;
    touchBrakeValue = 0;
    updatePedalVisual(elGasFill, elGasPct, elPedalGas, 0);
    updatePedalVisual(elBrakeFill, elBrakePct, elPedalBrake, 0);

    orbitPointerId = null;
    cameraRig.setDragging(false);
  }

  // ---------------------------------------------------------------------------
  // 2. Canvas Orbit Drag (Mouse-Drag + Single-Finger Touch) & Scroll Zoom
  // ---------------------------------------------------------------------------
  function onCanvasPointerDown(e) {
    if (!drivingEnabled) return;
    if (orbitPointerId !== null) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    orbitPointerId = e.pointerId;
    lastOrbitX = e.clientX;
    lastOrbitY = e.clientY;
    canvasContainer.setPointerCapture?.(e.pointerId);
    cameraRig.setDragging(true);
  }

  function onCanvasPointerMove(e) {
    if (e.pointerId !== orbitPointerId) return;
    const dx = e.clientX - lastOrbitX;
    const dy = e.clientY - lastOrbitY;
    lastOrbitX = e.clientX;
    lastOrbitY = e.clientY;
    cameraRig.addOrbitDelta(dx, dy);
  }

  function onCanvasPointerUp(e) {
    if (e.pointerId !== orbitPointerId) return;
    orbitPointerId = null;
    cameraRig.setDragging(false);
  }

  function onCanvasWheel(e) {
    if (!drivingEnabled) return;
    e.preventDefault();
    cameraRig.addZoomDelta(e.deltaY);
  }

  // ---------------------------------------------------------------------------
  // 3. Multi-Touch Steering Pads (Bottom-Left)
  // ---------------------------------------------------------------------------
  function bindSteerPad(el, pointerSet) {
    if (!el) return;

    const handleDown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      triggerFirstInteraction();
      pointerSet.add(e.pointerId);
      el.setPointerCapture?.(e.pointerId);
      el.classList.add('is-pressed');
    };

    const handleUp = (e) => {
      if (!pointerSet.has(e.pointerId)) return;
      pointerSet.delete(e.pointerId);
      if (pointerSet.size === 0) {
        el.classList.remove('is-pressed');
      }
    };

    el.addEventListener('pointerdown', handleDown);
    el.addEventListener('pointerup', handleUp);
    el.addEventListener('pointercancel', handleUp);
    el.addEventListener('lostpointercapture', handleUp);
  }

  bindSteerPad(elSteerLeft, leftSteerPointers);
  bindSteerPad(elSteerRight, rightSteerPointers);

  // ---------------------------------------------------------------------------
  // 4. Progressive Vertical Gas & Brake Pedals (Bottom-Right, 10% -> 100%)
  // ---------------------------------------------------------------------------
  function bindProgressivePedal(el, isGas) {
    if (!el) return;

    const setVal = (v) => {
      if (isGas) {
        touchGasValue = v;
        updatePedalVisual(elGasFill, elGasPct, elPedalGas, v);
      } else {
        touchBrakeValue = v;
        updatePedalVisual(elBrakeFill, elBrakePct, elPedalBrake, v);
      }
    };

    const handleDown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      triggerFirstInteraction();
      if (isGas) gasPointerId = e.pointerId;
      else brakePointerId = e.pointerId;
      el.setPointerCapture?.(e.pointerId);
      setVal(computeProgressivePedal(el, e.clientY));
    };

    const handleMove = (e) => {
      const activeId = isGas ? gasPointerId : brakePointerId;
      if (e.pointerId !== activeId) return;
      e.preventDefault();
      setVal(computeProgressivePedal(el, e.clientY));
    };

    const handleUp = (e) => {
      const activeId = isGas ? gasPointerId : brakePointerId;
      if (e.pointerId !== activeId) return;
      if (isGas) gasPointerId = null;
      else brakePointerId = null;
      setVal(0);
    };

    el.addEventListener('pointerdown', handleDown);
    el.addEventListener('pointermove', handleMove);
    el.addEventListener('pointerup', handleUp);
    el.addEventListener('pointercancel', handleUp);
    el.addEventListener('lostpointercapture', handleUp);
  }

  bindProgressivePedal(elPedalGas, true);
  bindProgressivePedal(elPedalBrake, false);

  // ---------------------------------------------------------------------------
  // 5. HTML5 Gamepad API Polling (Standard Mapping: RT/LT, Left Stick, A/B/Y/X, LB/RB, D-Pad)
  // ---------------------------------------------------------------------------
  function pollGamepad() {
    let padThrottle = 0;
    let padBrake = 0;
    let padSteer = 0;
    let padWinchReel = false;
    let connected = false;

    if (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function') {
      const pads = navigator.getGamepads();
      let pad = null;
      for (let i = 0; i < pads.length; i++) {
        if (pads[i] && pads[i].connected) {
          pad = pads[i];
          break;
        }
      }

      if (pad) {
        connected = true;
        const rawAxisX = pad.axes?.[0] ?? 0;
        padSteer = applyDeadzone(rawAxisX, GAMEPAD_SPEC.stickDeadzone);

        const rtVal = pad.buttons?.[7]?.value ?? 0;
        const ltVal = pad.buttons?.[6]?.value ?? 0;
        padThrottle = rtVal > GAMEPAD_SPEC.triggerDeadzone ? (rtVal - GAMEPAD_SPEC.triggerDeadzone) / (1 - GAMEPAD_SPEC.triggerDeadzone) : 0;
        padBrake = ltVal > GAMEPAD_SPEC.triggerDeadzone ? (ltVal - GAMEPAD_SPEC.triggerDeadzone) / (1 - GAMEPAD_SPEC.triggerDeadzone) : 0;

        const aPressed = Boolean(pad.buttons?.[0]?.pressed);
        const bPressed = Boolean(pad.buttons?.[1]?.pressed);
        const xPressed = Boolean(pad.buttons?.[2]?.pressed);
        const yPressed = Boolean(pad.buttons?.[3]?.pressed);
        const lbPressed = Boolean(pad.buttons?.[4]?.pressed);
        const rbPressed = Boolean(pad.buttons?.[5]?.pressed);
        const dpadLeft = Boolean(pad.buttons?.[14]?.pressed);
        const dpadRight = Boolean(pad.buttons?.[15]?.pressed);

        if (aPressed || bPressed || yPressed || padThrottle > 0.1) {
          triggerFirstInteraction();
        }

        if (!drivingEnabled && aPressed && !prevPadButtons.a) {
          callbacks?.onStartDrive?.();
        } else if (drivingEnabled) {
          padWinchReel = aPressed;
          if (aPressed && !prevPadButtons.a) {
            callbacks?.onWinchGamepadPress?.();
          }
          if (bPressed && !prevPadButtons.b) {
            callbacks?.onWinchDetach?.();
          }
          if (yPressed && !prevPadButtons.y) {
            cycleTransferCase();
          }
          if (xPressed && !prevPadButtons.x) {
            state.reset = true;
            callbacks?.onReset?.();
          }
          if (lbPressed && !prevPadButtons.lb) {
            toggleFrontDiff();
          }
          if (rbPressed && !prevPadButtons.rb) {
            toggleRearDiff();
          }
          if (dpadLeft && !prevPadButtons.dpadLeft) {
            adjustTirePsi(-DRIVETRAIN_SPEC.psiStep);
          }
          if (dpadRight && !prevPadButtons.dpadRight) {
            adjustTirePsi(DRIVETRAIN_SPEC.psiStep);
          }
        }

        prevPadButtons.a = aPressed;
        prevPadButtons.b = bPressed;
        prevPadButtons.x = xPressed;
        prevPadButtons.y = yPressed;
        prevPadButtons.lb = lbPressed;
        prevPadButtons.rb = rbPressed;
        prevPadButtons.dpadLeft = dpadLeft;
        prevPadButtons.dpadRight = dpadRight;
      }
    }

    state.gamepadConnected = connected;
    return { padThrottle, padBrake, padSteer, padWinchReel };
  }

  // Attach global listeners
  window.addEventListener('keydown', onKeyDown, { passive: false });
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('pointerdown', onGlobalPointerDown, { passive: true });
  window.addEventListener('blur', clearAllHeldInputs);

  function preventContextMenu(e) {
    e.preventDefault();
  }

  canvasContainer.addEventListener('pointerdown', onCanvasPointerDown);
  canvasContainer.addEventListener('pointermove', onCanvasPointerMove);
  canvasContainer.addEventListener('pointerup', onCanvasPointerUp);
  canvasContainer.addEventListener('pointercancel', onCanvasPointerUp);
  canvasContainer.addEventListener('wheel', onCanvasWheel, { passive: false });
  canvasContainer.addEventListener('contextmenu', preventContextMenu);
  elSteerLeft?.addEventListener('contextmenu', preventContextMenu);
  elSteerRight?.addEventListener('contextmenu', preventContextMenu);
  elPedalGas?.addEventListener('contextmenu', preventContextMenu);
  elPedalBrake?.addEventListener('contextmenu', preventContextMenu);

  function setDrivingEnabled(enabled) {
    drivingEnabled = Boolean(enabled);
    if (!drivingEnabled) clearAllHeldInputs();
  }

  function setLightsState(val) {
    state.lights = Boolean(val);
  }

  /**
   * Computes smoothed normalized InputState every frame (Keyboard + Touch + Gamepad).
   */
  function update(dt) {
    const safeDt = Math.min(Math.max(dt, 0.0001), 0.05);
    const pad = pollGamepad();

    if (!drivingEnabled) {
      state.throttle = 0;
      state.brake = 0;
      state.steer = 0;
      state.winchReel = false;
      state.reset = false;
      return state;
    }

    const rawThrottle = Math.max(keys.forward ? 1 : 0, touchGasValue, pad.padThrottle);
    const rawBrake = Math.max(keys.backward ? 1 : 0, touchBrakeValue, pad.padBrake);

    const hasAnalogThrottle = touchGasValue > 0 || pad.padThrottle > 0;
    const hasAnalogBrake = touchBrakeValue > 0 || pad.padBrake > 0;

    const throttleRate = hasAnalogThrottle ? 18 : rawThrottle > smoothThrottle ? 6.5 : 10.0;
    const brakeRate = hasAnalogBrake ? 18 : rawBrake > smoothBrake ? 7.5 : 10.0;

    smoothThrottle += (rawThrottle - smoothThrottle) * Math.min(1, throttleRate * safeDt);
    smoothBrake += (rawBrake - smoothBrake) * Math.min(1, brakeRate * safeDt);
    if (smoothThrottle < 0.004 && rawThrottle === 0) smoothThrottle = 0;
    if (smoothBrake < 0.004 && rawBrake === 0) smoothBrake = 0;

    const leftActive = keys.left || leftSteerPointers.size > 0;
    const rightActive = keys.right || rightSteerPointers.size > 0;
    let rawSteer = 0;
    if (leftActive && !rightActive) rawSteer = -1;
    else if (rightActive && !leftActive) rawSteer = 1;
    else if (Math.abs(pad.padSteer) > 0) rawSteer = pad.padSteer;

    const steerRate = Math.abs(pad.padSteer) > 0 ? 14.0 : rawSteer !== 0 ? 6.2 : 8.5;
    smoothSteer += (rawSteer - smoothSteer) * Math.min(1, steerRate * safeDt);
    if (Math.abs(smoothSteer) < 0.004 && rawSteer === 0) smoothSteer = 0;

    state.throttle = smoothThrottle;
    state.brake = smoothBrake;
    state.steer = smoothSteer;
    state.winchReel = Boolean(keys.winchReel || touchWinchReel || pad.padWinchReel);

    return state;
  }

  function consumeResetFlag() {
    const r = state.reset;
    state.reset = false;
    return r;
  }

  function dispose() {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('pointerdown', onGlobalPointerDown);
    window.removeEventListener('blur', clearAllHeldInputs);
    canvasContainer.removeEventListener('pointerdown', onCanvasPointerDown);
    canvasContainer.removeEventListener('pointermove', onCanvasPointerMove);
    canvasContainer.removeEventListener('pointerup', onCanvasPointerUp);
    canvasContainer.removeEventListener('pointercancel', onCanvasPointerUp);
    canvasContainer.removeEventListener('wheel', onCanvasWheel);
    canvasContainer.removeEventListener('contextmenu', preventContextMenu);
    elSteerLeft?.removeEventListener('contextmenu', preventContextMenu);
    elSteerRight?.removeEventListener('contextmenu', preventContextMenu);
    elPedalGas?.removeEventListener('contextmenu', preventContextMenu);
    elPedalBrake?.removeEventListener('contextmenu', preventContextMenu);
  }

  return {
    state,
    setDrivingEnabled,
    setLightsState,
    setTransferCase,
    cycleTransferCase,
    toggleFrontDiff,
    toggleRearDiff,
    adjustTirePsi,
    setTouchWinchReel,
    clearAllHeldInputs,
    update,
    consumeResetFlag,
    dispose,
  };
}
