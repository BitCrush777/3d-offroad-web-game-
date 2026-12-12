import * as THREE from 'three';

// Pre-allocated scratch helpers (Zero GC in render loop)
const _vehicleForward = new THREE.Vector3();
const _desiredPos = new THREE.Vector3();
const _desiredLookAt = new THREE.Vector3();
const _currentLookAt = new THREE.Vector3();

const SCROLLABLE_SELECTOR = '.menu-drawer, .hud-popover, [data-scrollable]';
const HUD_INTERACTIVE_SELECTOR =
  '.menu-drawer, .menu-backdrop, .hud-popover, [data-scrollable], button, [role="slider"], .touch-controls, .winch-controls, .hud-top-right, .status-alert, .title-content, .rotate-prompt';

/**
 * Exponential-damped chase camera with:
 *  - Live golden-hour showcase orbit on Title Screen (zoomable)
 *  - Smooth chase transition & vehicle heading tracking in Playing mode
 *  - Window wheel / laptop trackpad pinch zoom (ignoring scrollable menus/popovers)
 *  - Multi-touch 1-finger orbit & 2-finger Euclidean pinch-to-zoom without snap/jump
 *  - Terrain surface collision guard (never clips below map when zoomed out low)
 */
export function createCameraRig(aspect) {
  const camera = new THREE.PerspectiveCamera(52, aspect, 0.15, 950);

  const MIN_DISTANCE = 4.5;
  const MAX_DISTANCE = 20.0;
  const DEFAULT_DISTANCE = 8.5;

  let mode = 'title'; // 'title' | 'playing'
  let showcaseAngle = 0.62;

  // Orbit & zoom state (targetDistance is NEVER overwritten by update())
  let orbitYawOffset = 0;
  let targetOrbitYawOffset = 0;
  let orbitPitch = 0.27;
  let targetOrbitPitch = 0.27;
  let currentDistance = DEFAULT_DISTANCE;
  let targetDistance = DEFAULT_DISTANCE;

  let isDragging = false;
  let timeSinceDrag = 10;
  let initialized = false;

  // Multi-pointer tracking for 1-finger orbit & 2-finger pinch-to-zoom
  const activeCameraPointers = new Map();
  let lastOrbitX = 0;
  let lastOrbitY = 0;
  let lastPinchDist = null;
  let boundContainer = null;

  function setMode(nextMode) {
    mode = nextMode;
    if (nextMode === 'playing') {
      // Smoothly swing behind the 4x4 rig while preserving user's chosen zoom distance
      targetOrbitYawOffset = 0;
      targetOrbitPitch = 0.26;
      timeSinceDrag = 10;
    }
  }

  function setDragging(active) {
    isDragging = active;
    if (active) {
      timeSinceDrag = 0;
    }
  }

  function addOrbitDelta(dx, dy) {
    if (mode !== 'playing') return;
    targetOrbitYawOffset -= dx * 0.0055;
    targetOrbitPitch = THREE.MathUtils.clamp(targetOrbitPitch + dy * 0.0048, 0.06, 1.18);
    timeSinceDrag = 0;
  }

  /**
   * Adjusts target camera distance from normalized pixel wheel delta or trackpad pinch.
   * Works everywhere in the open world (driving, stationary, or preview).
   */
  function addZoomDelta(rawDeltaY, deltaMode = 0, isTrackpadPinch = false) {
    let deltaPx = rawDeltaY;
    if (deltaMode === 1) {
      // DOM_DELTA_LINE (Firefox mouse wheel)
      deltaPx *= 16;
    } else if (deltaMode === 2) {
      // DOM_DELTA_PAGE
      deltaPx *= 300;
    }
    if (isTrackpadPinch) {
      // Trackpad Ctrl+wheel pinch gestures emit small deltaY values
      deltaPx *= 3.2;
    }
    const clampedImpulse = THREE.MathUtils.clamp(deltaPx, -280, 280);
    targetDistance = THREE.MathUtils.clamp(
      targetDistance + clampedImpulse * 0.012,
      MIN_DISTANCE,
      MAX_DISTANCE
    );
  }

  /**
   * Adjusts target camera distance directly in meters (used by keyboard shortcuts & pinch).
   */
  function zoomByStep(deltaMeters) {
    targetDistance = THREE.MathUtils.clamp(
      targetDistance + deltaMeters,
      MIN_DISTANCE,
      MAX_DISTANCE
    );
  }

  function getZoomState() {
    return {
      currentDistance,
      targetDistance,
      minDistance: MIN_DISTANCE,
      maxDistance: MAX_DISTANCE,
      activePointerCount: activeCameraPointers.size,
    };
  }

  function clearPointers() {
    activeCameraPointers.clear();
    lastPinchDist = null;
    setDragging(false);
  }

  // ---------------------------------------------------------------------------
  // Global Window Wheel & Trackpad Pinch Listener (Menu-Scroll Safe)
  // ---------------------------------------------------------------------------
  function onWindowWheel(e) {
    // Never intercept or preventDefault wheel events inside scrollable menus/popovers
    if (e.target && e.target.closest?.(SCROLLABLE_SELECTOR)) return;
    if (e.target && e.target.closest?.('.menu-backdrop')) return;

    e.preventDefault();
    addZoomDelta(e.deltaY, e.deltaMode, Boolean(e.ctrlKey));
  }

  // ---------------------------------------------------------------------------
  // Canvas Multi-Touch 1-Finger Orbit & 2-Finger Pinch-to-Zoom
  // ---------------------------------------------------------------------------
  function getTwoPointerDistance() {
    const iter = activeCameraPointers.values();
    const p1 = iter.next().value;
    const p2 = iter.next().value;
    if (!p1 || !p2) return 0;
    return Math.hypot(p1.x - p2.x, p1.y - p2.y);
  }

  function onPointerDown(e) {
    if (e.target && e.target.closest?.(HUD_INTERACTIVE_SELECTOR)) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    activeCameraPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    boundContainer?.setPointerCapture?.(e.pointerId);

    if (activeCameraPointers.size === 1) {
      lastOrbitX = e.clientX;
      lastOrbitY = e.clientY;
      lastPinchDist = null;
      setDragging(mode === 'playing');
    } else if (activeCameraPointers.size === 2) {
      // Immediately pause single-finger orbit when 2nd finger lands
      setDragging(false);
      lastPinchDist = getTwoPointerDistance();
    }
  }

  function onPointerMove(e) {
    if (!activeCameraPointers.has(e.pointerId)) return;
    const entry = activeCameraPointers.get(e.pointerId);
    entry.x = e.clientX;
    entry.y = e.clientY;

    if (activeCameraPointers.size === 2) {
      const pinchDist = getTwoPointerDistance();
      if (lastPinchDist !== null && lastPinchDist > 0 && pinchDist > 0) {
        const pinchDelta = pinchDist - lastPinchDist;
        // Spread fingers apart (+) => zoom IN (smaller distance); pinch together (-) => zoom OUT
        zoomByStep(-pinchDelta * 0.032);
      }
      lastPinchDist = pinchDist;
    } else if (activeCameraPointers.size === 1) {
      const dx = e.clientX - lastOrbitX;
      const dy = e.clientY - lastOrbitY;
      lastOrbitX = e.clientX;
      lastOrbitY = e.clientY;
      if (mode === 'playing') {
        addOrbitDelta(dx, dy);
      }
    }
  }

  function onPointerEnd(e) {
    if (!activeCameraPointers.has(e.pointerId)) return;
    activeCameraPointers.delete(e.pointerId);

    if (activeCameraPointers.size === 1) {
      // Cleanly reset orbit reference to the remaining finger so camera never jumps
      const remaining = activeCameraPointers.values().next().value;
      lastOrbitX = remaining.x;
      lastOrbitY = remaining.y;
      lastPinchDist = null;
      setDragging(mode === 'playing');
    } else if (activeCameraPointers.size === 2) {
      lastPinchDist = getTwoPointerDistance();
      setDragging(false);
    } else {
      lastPinchDist = null;
      setDragging(false);
    }
  }

  function bindViewportControls(canvasContainer) {
    if (boundContainer) return;
    boundContainer = canvasContainer;
    if (typeof window !== 'undefined') {
      window.addEventListener('wheel', onWindowWheel, { passive: false });
    }
    if (boundContainer) {
      boundContainer.addEventListener('pointerdown', onPointerDown);
      boundContainer.addEventListener('pointermove', onPointerMove);
      boundContainer.addEventListener('pointerup', onPointerEnd);
      boundContainer.addEventListener('pointercancel', onPointerEnd);
      boundContainer.addEventListener('lostpointercapture', onPointerEnd);
    }
  }

  function resize(width, height) {
    if (height <= 0) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  function update(dt, vehicleTelemetry, terrain = null) {
    const safeDt = Math.min(Math.max(dt, 0.0001), 0.05);
    const pos = vehicleTelemetry.position;
    const quat = vehicleTelemetry.quaternion;

    // Smoothly interpolate currentDistance toward targetDistance every frame (never overwrite targetDistance!)
    currentDistance = THREE.MathUtils.damp(currentDistance, targetDistance, 8.5, safeDt);

    // Derive vehicle heading yaw around +Y from local forward (-Z)
    _vehicleForward.set(0, 0, -1).applyQuaternion(quat);
    const vehicleYaw = Math.atan2(-_vehicleForward.x, -_vehicleForward.z);

    if (mode === 'title') {
      showcaseAngle += safeDt * 0.14;
      const radius = THREE.MathUtils.clamp(currentDistance * 0.82, 4.2, 18.0);
      const elevation = Math.max(1.5, radius * 0.31);
      _desiredPos.set(
        pos.x + Math.sin(showcaseAngle) * radius,
        pos.y + elevation,
        pos.z + Math.cos(showcaseAngle) * radius
      );
      if (terrain?.getHeightAt) {
        const groundY = terrain.getHeightAt(_desiredPos.x, _desiredPos.z);
        _desiredPos.y = Math.max(_desiredPos.y, groundY + 0.65);
      }

      _desiredLookAt.set(pos.x, pos.y + 0.32, pos.z);

      if (!initialized) {
        camera.position.copy(_desiredPos);
        _currentLookAt.copy(_desiredLookAt);
        initialized = true;
      } else {
        camera.position.x = THREE.MathUtils.damp(camera.position.x, _desiredPos.x, 5.0, safeDt);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, _desiredPos.y, 5.0, safeDt);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, _desiredPos.z, 5.0, safeDt);
        _currentLookAt.x = THREE.MathUtils.damp(_currentLookAt.x, _desiredLookAt.x, 5.5, safeDt);
        _currentLookAt.y = THREE.MathUtils.damp(_currentLookAt.y, _desiredLookAt.y, 5.5, safeDt);
        _currentLookAt.z = THREE.MathUtils.damp(_currentLookAt.z, _desiredLookAt.z, 5.5, safeDt);
      }

      camera.lookAt(_currentLookAt);
      return;
    }

    // Playing Mode: gentle auto-center behind truck only after idle & driving forward
    if (!isDragging) {
      timeSinceDrag += safeDt;
      if (timeSinceDrag > 3.2 && vehicleTelemetry.speedKmh > 3.0) {
        targetOrbitYawOffset = THREE.MathUtils.damp(targetOrbitYawOffset, 0, 1.4, safeDt);
      }
    }

    orbitYawOffset = THREE.MathUtils.damp(orbitYawOffset, targetOrbitYawOffset, 9.0, safeDt);
    orbitPitch = THREE.MathUtils.damp(orbitPitch, targetOrbitPitch, 9.0, safeDt);

    // Camera sits behind the vehicle (+Z local) rotated by vehicleYaw + user orbit offset
    const totalYaw = vehicleYaw + orbitYawOffset;
    const horizDist = Math.cos(orbitPitch) * currentDistance;
    const vertDist = Math.sin(orbitPitch) * currentDistance;

    const desiredX = pos.x + Math.sin(totalYaw) * horizDist;
    const desiredZ = pos.z + Math.cos(totalYaw) * horizDist;
    let desiredY = pos.y + 0.55 + vertDist;

    // Terrain collision guard: never clip below ground when zooming out low
    if (terrain?.getHeightAt) {
      const groundAtDesired = terrain.getHeightAt(desiredX, desiredZ);
      desiredY = Math.max(desiredY, groundAtDesired + 0.65);
    } else {
      desiredY = Math.max(desiredY, 0.65);
    }

    _desiredPos.set(desiredX, desiredY, desiredZ);
    _desiredLookAt.set(pos.x, pos.y + 0.58, pos.z);

    if (!initialized) {
      camera.position.copy(_desiredPos);
      _currentLookAt.copy(_desiredLookAt);
      initialized = true;
    } else {
      const posLambda = isDragging || activeCameraPointers.size >= 2 ? 14.0 : 7.5;
      camera.position.x = THREE.MathUtils.damp(camera.position.x, _desiredPos.x, posLambda, safeDt);
      camera.position.y = THREE.MathUtils.damp(camera.position.y, _desiredPos.y, posLambda, safeDt);
      camera.position.z = THREE.MathUtils.damp(camera.position.z, _desiredPos.z, posLambda, safeDt);

      // Final hard terrain floor guard on damped position
      if (terrain?.getHeightAt) {
        const groundAtCam = terrain.getHeightAt(camera.position.x, camera.position.z);
        if (camera.position.y < groundAtCam + 0.65) {
          camera.position.y = groundAtCam + 0.65;
        }
      }

      _currentLookAt.x = THREE.MathUtils.damp(_currentLookAt.x, _desiredLookAt.x, 10.0, safeDt);
      _currentLookAt.y = THREE.MathUtils.damp(_currentLookAt.y, _desiredLookAt.y, 10.0, safeDt);
      _currentLookAt.z = THREE.MathUtils.damp(_currentLookAt.z, _desiredLookAt.z, 10.0, safeDt);
    }

    // Subtle speed-linked FOV widening for tactile sense of motion
    const targetFov = 52 + Math.min(vehicleTelemetry.speedKmh, 60) * 0.11;
    if (Math.abs(camera.fov - targetFov) > 0.02) {
      camera.fov = THREE.MathUtils.damp(camera.fov, targetFov, 4.0, safeDt);
      camera.updateProjectionMatrix();
    }

    camera.lookAt(_currentLookAt);
  }

  function dispose() {
    clearPointers();
    if (typeof window !== 'undefined') {
      window.removeEventListener('wheel', onWindowWheel);
    }
    if (boundContainer) {
      boundContainer.removeEventListener('pointerdown', onPointerDown);
      boundContainer.removeEventListener('pointermove', onPointerMove);
      boundContainer.removeEventListener('pointerup', onPointerEnd);
      boundContainer.removeEventListener('pointercancel', onPointerEnd);
      boundContainer.removeEventListener('lostpointercapture', onPointerEnd);
      boundContainer = null;
    }
  }

  return {
    camera,
    setMode,
    setDragging,
    addOrbitDelta,
    addZoomDelta,
    zoomByStep,
    getZoomState,
    clearPointers,
    bindViewportControls,
    resize,
    update,
    dispose,
  };
}
