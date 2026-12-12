import * as THREE from 'three';
import { CAMERA_MODES, COCKPIT_SPEC, DEVICE } from './config.js';

// Pre-allocated scratch helpers (Zero GC in render loop)
const _vehicleForward = new THREE.Vector3();
const _desiredPos = new THREE.Vector3();
const _desiredLookAt = new THREE.Vector3();
const _currentLookAt = new THREE.Vector3();
const _invQuat = new THREE.Quaternion();
const _worldVel = new THREE.Vector3();
const _localVel = new THREE.Vector3();
const _localAccel = new THREE.Vector3();
const _eyeLocal = new THREE.Vector3();
const _headOffset = new THREE.Vector3();
const _headVel = new THREE.Vector3();
const _lookEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _lookQuat = new THREE.Quaternion();
const _finalQuat = new THREE.Quaternion();
const _bonnetTargetLocal = new THREE.Vector3();
const _bonnetLookWorld = new THREE.Vector3();
const _prevWorldPos = new THREE.Vector3();

const SCROLLABLE_SELECTOR = '.menu-drawer, .hud-popover, [data-scrollable]';
const HUD_INTERACTIVE_SELECTOR =
  '.menu-drawer, .menu-backdrop, .hud-popover, [data-scrollable], button, [role="slider"], .touch-controls, .winch-controls, .hud-top-right, .status-alert, .title-content, .rotate-prompt';

/**
 * Multi-Mode Off-Road Camera Rig:
 *  - CHASE: Exponential-damped 3rd-person orbit camera with 4.5m–20m zoom & terrain collision guard
 *  - COCKPIT: 1st-person driver camera with near=0.05, clamped ±0.035m spring-damped head physics,
 *             natural yaw/pitch freelook (±105° / -22°..+28°), 2.5s auto-recenter, double-tap/click
 *             instant recenter, and subtle 55°–78° FOV zoom
 *  - BONNET: Low trail-spotter hood camera overlooking bullbar & front wheel approach lines
 */
export function createCameraRig(aspect) {
  const camera = new THREE.PerspectiveCamera(
    COCKPIT_SPEC.chaseFov,
    aspect,
    COCKPIT_SPEC.exteriorNear,
    950
  );

  const MIN_DISTANCE = 4.5;
  const MAX_DISTANCE = 20.0;
  const DEFAULT_DISTANCE = 8.5;

  let mode = 'title'; // 'title' | 'playing'
  let cameraMode = 'CHASE'; // 'CHASE' | 'COCKPIT' | 'BONNET'
  let showcaseAngle = 0.62;

  // Chase orbit & zoom state (targetDistance is NEVER overwritten by update())
  let orbitYawOffset = 0;
  let targetOrbitYawOffset = 0;
  let orbitPitch = 0.27;
  let targetOrbitPitch = 0.27;
  let currentDistance = DEFAULT_DISTANCE;
  let targetDistance = DEFAULT_DISTANCE;

  // Cockpit freelook & FOV zoom state
  const defaultCockpitFov = DEVICE.isMobile
    ? COCKPIT_SPEC.cockpitFovMobile
    : COCKPIT_SPEC.cockpitFovDesktop;
  const defaultCockpitPitchRad = THREE.MathUtils.degToRad(COCKPIT_SPEC.cockpitRestPitchDeg ?? -4.0);
  let cockpitYaw = 0;
  let targetCockpitYaw = 0;
  let cockpitPitch = defaultCockpitPitchRad;
  let targetCockpitPitch = defaultCockpitPitchRad;
  let cockpitFov = defaultCockpitFov;
  let targetCockpitFov = defaultCockpitFov;

  // Spring-damped head physics state (strictly clamped within ±0.035m local radius)
  let prevLocalVelX = 0;
  let prevLocalVelY = 0;
  let prevLocalVelZ = 0;
  let hasPrevKinematics = false;

  let isDragging = false;
  let timeSinceDrag = 10;
  let initialized = false;

  // Multi-pointer tracking for 1-finger orbit/freelook, 2-finger pinch, and double-tap recenter
  const activeCameraPointers = new Map();
  let lastOrbitX = 0;
  let lastOrbitY = 0;
  let lastPinchDist = null;
  let lastTapTimeMs = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  let boundContainer = null;

  function syncNearPlane() {
    const desiredNear =
      mode === 'playing' && cameraMode === 'COCKPIT'
        ? COCKPIT_SPEC.cockpitNear
        : COCKPIT_SPEC.exteriorNear;
    if (Math.abs(camera.near - desiredNear) > 0.0001) {
      camera.near = desiredNear;
      camera.updateProjectionMatrix();
    }
  }

  function recenterCockpitLook() {
    targetCockpitYaw = 0;
    targetCockpitPitch = defaultCockpitPitchRad;
    timeSinceDrag = 10;
  }

  function resetHeadPhysics() {
    _headOffset.set(0, 0, 0);
    _headVel.set(0, 0, 0);
    prevLocalVelX = 0;
    prevLocalVelY = 0;
    prevLocalVelZ = 0;
    hasPrevKinematics = false;
  }

  function setMode(nextMode) {
    mode = nextMode;
    if (nextMode === 'playing') {
      targetOrbitYawOffset = 0;
      targetOrbitPitch = 0.26;
      timeSinceDrag = 10;
    }
    syncNearPlane();
  }

  function setCameraMode(nextCamMode) {
    const normalized = CAMERA_MODES.includes(nextCamMode) ? nextCamMode : 'CHASE';
    cameraMode = normalized;
    if (cameraMode === 'COCKPIT') {
      recenterCockpitLook();
      cockpitYaw = 0;
      cockpitPitch = defaultCockpitPitchRad;
      resetHeadPhysics();
      camera.fov = cockpitFov;
      camera.updateProjectionMatrix();
    } else if (cameraMode === 'BONNET') {
      camera.fov = COCKPIT_SPEC.bonnetFov;
      camera.updateProjectionMatrix();
    } else {
      // Returning to CHASE: snap initialized flag so transition feels responsive without clipping through cabin
      camera.fov = COCKPIT_SPEC.chaseFov;
      camera.updateProjectionMatrix();
    }
    syncNearPlane();
    return cameraMode;
  }

  function cycleCameraMode() {
    const idx = CAMERA_MODES.indexOf(cameraMode);
    const next = CAMERA_MODES[(idx + 1) % CAMERA_MODES.length];
    return setCameraMode(next);
  }

  function getCameraMode() {
    return cameraMode;
  }

  function setDragging(active) {
    isDragging = active;
    if (active) {
      timeSinceDrag = 0;
    }
  }

  function addOrbitDelta(dx, dy) {
    if (mode !== 'playing') return;
    if (cameraMode === 'COCKPIT') {
      const maxYaw = THREE.MathUtils.degToRad(COCKPIT_SPEC.freelookMaxYawDeg);
      const minPitch = THREE.MathUtils.degToRad(COCKPIT_SPEC.freelookMinPitchDeg);
      const maxPitch = THREE.MathUtils.degToRad(COCKPIT_SPEC.freelookMaxPitchDeg);
      targetCockpitYaw = THREE.MathUtils.clamp(targetCockpitYaw - dx * 0.0046, -maxYaw, maxYaw);
      targetCockpitPitch = THREE.MathUtils.clamp(
        targetCockpitPitch - dy * 0.0038,
        minPitch,
        maxPitch
      );
      timeSinceDrag = 0;
      return;
    }
    if (cameraMode === 'BONNET') return;

    targetOrbitYawOffset -= dx * 0.0055;
    targetOrbitPitch = THREE.MathUtils.clamp(targetOrbitPitch + dy * 0.0048, 0.06, 1.18);
    timeSinceDrag = 0;
  }

  /**
   * Adjusts chase distance (CHASE/title) or subtle Cockpit FOV zoom (55°–78° in COCKPIT).
   */
  function addZoomDelta(rawDeltaY, deltaMode = 0, isTrackpadPinch = false) {
    let deltaPx = rawDeltaY;
    if (deltaMode === 1) {
      deltaPx *= 16;
    } else if (deltaMode === 2) {
      deltaPx *= 300;
    }
    if (isTrackpadPinch) {
      deltaPx *= 3.2;
    }
    const clampedImpulse = THREE.MathUtils.clamp(deltaPx, -280, 280);

    if (mode === 'playing' && cameraMode === 'COCKPIT') {
      targetCockpitFov = THREE.MathUtils.clamp(
        targetCockpitFov + clampedImpulse * 0.025,
        COCKPIT_SPEC.cockpitFovMin,
        COCKPIT_SPEC.cockpitFovMax
      );
      return;
    }

    targetDistance = THREE.MathUtils.clamp(
      targetDistance + clampedImpulse * 0.012,
      MIN_DISTANCE,
      MAX_DISTANCE
    );
  }

  /**
   * Direct zoom step (keyboard Q/Z or 2-finger pinch).
   */
  function zoomByStep(deltaMeters) {
    if (mode === 'playing' && cameraMode === 'COCKPIT') {
      targetCockpitFov = THREE.MathUtils.clamp(
        targetCockpitFov + deltaMeters * 2.2,
        COCKPIT_SPEC.cockpitFovMin,
        COCKPIT_SPEC.cockpitFovMax
      );
      return;
    }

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
      cameraMode,
      cockpitFov,
      targetCockpitFov,
    };
  }

  function getCockpitState() {
    return {
      cameraMode,
      near: camera.near,
      eyeLocal: { ...COCKPIT_SPEC.eyeLocal },
      headOffset: { x: _headOffset.x, y: _headOffset.y, z: _headOffset.z },
      freelookYawDeg: THREE.MathUtils.radToDeg(cockpitYaw),
      freelookPitchDeg: THREE.MathUtils.radToDeg(cockpitPitch),
      cockpitFov,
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
    if (e.target && e.target.closest?.(SCROLLABLE_SELECTOR)) return;
    if (e.target && e.target.closest?.('.menu-backdrop')) return;

    e.preventDefault();
    addZoomDelta(e.deltaY, e.deltaMode, Boolean(e.ctrlKey));
  }

  function onDoubleClick(e) {
    if (e.target && e.target.closest?.(HUD_INTERACTIVE_SELECTOR)) return;
    if (mode === 'playing' && cameraMode === 'COCKPIT') {
      recenterCockpitLook();
    }
  }

  // ---------------------------------------------------------------------------
  // Canvas Multi-Touch 1-Finger Orbit/Freelook, 2-Finger Pinch & Double-Tap Recenter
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

    // Detect quick double-tap in Cockpit view to instantly re-center driver look
    if (mode === 'playing' && cameraMode === 'COCKPIT' && activeCameraPointers.size === 0) {
      const nowMs = performance.now();
      const dtTap = nowMs - lastTapTimeMs;
      const distTap = Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY);
      if (dtTap > 40 && dtTap < 310 && distTap < 28) {
        recenterCockpitLook();
        lastTapTimeMs = 0;
      } else {
        lastTapTimeMs = nowMs;
        lastTapX = e.clientX;
        lastTapY = e.clientY;
      }
    }

    activeCameraPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    boundContainer?.setPointerCapture?.(e.pointerId);

    if (activeCameraPointers.size === 1) {
      lastOrbitX = e.clientX;
      lastOrbitY = e.clientY;
      lastPinchDist = null;
      setDragging(mode === 'playing');
    } else if (activeCameraPointers.size === 2) {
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
        // Spread fingers apart (+) => zoom IN (smaller distance / tighter FOV)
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
      boundContainer.addEventListener('dblclick', onDoubleClick);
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

    syncNearPlane();

    // Smoothly interpolate chase distance & cockpit FOV
    currentDistance = THREE.MathUtils.damp(currentDistance, targetDistance, 8.5, safeDt);
    cockpitFov = THREE.MathUtils.damp(cockpitFov, targetCockpitFov, 10.0, safeDt);

    // Derive vehicle heading yaw around +Y from local forward (-Z)
    _vehicleForward.set(0, 0, -1).applyQuaternion(quat);
    const vehicleYaw = Math.atan2(-_vehicleForward.x, -_vehicleForward.z);

    // -------------------------------------------------------------------------
    // TITLE SHOWCASE ORBIT MODE
    // -------------------------------------------------------------------------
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

    // -------------------------------------------------------------------------
    // MODE 2: FIRST-PERSON COCKPIT VIEW (Spring-Damped Head Physics + Freelook)
    // -------------------------------------------------------------------------
    if (cameraMode === 'COCKPIT') {
      // Compute chassis local velocity & acceleration for spring-damped head inertia
      _invQuat.copy(quat).invert();
      if (hasPrevKinematics) {
        _worldVel.subVectors(pos, _prevWorldPos).multiplyScalar(1 / safeDt);
        _localVel.copy(_worldVel).applyQuaternion(_invQuat);
        _localAccel.set(
          THREE.MathUtils.clamp((_localVel.x - prevLocalVelX) / safeDt, -24, 24),
          THREE.MathUtils.clamp((_localVel.y - prevLocalVelY) / safeDt, -24, 24),
          THREE.MathUtils.clamp((_localVel.z - prevLocalVelZ) / safeDt, -24, 24)
        );
        prevLocalVelX = _localVel.x;
        prevLocalVelY = _localVel.y;
        prevLocalVelZ = _localVel.z;
      } else {
        _localAccel.set(0, 0, 0);
        prevLocalVelX = 0;
        prevLocalVelY = 0;
        prevLocalVelZ = 0;
        hasPrevKinematics = true;
      }
      _prevWorldPos.copy(pos);

      // Spring-damper reacting to acceleration/braking (-Z fwd), cornering (+X right), rock jolts (+Y up)
      const stiffness = 52.0;
      const damping = 11.2;
      const impulseX = -_localAccel.x * 0.0026;
      const impulseY = -_localAccel.y * 0.0024;
      const impulseZ = -_localAccel.z * 0.0028;

      _headVel.x += ((impulseX - _headOffset.x) * stiffness - _headVel.x * damping) * safeDt;
      _headVel.y += ((impulseY - _headOffset.y) * stiffness - _headVel.y * damping) * safeDt;
      _headVel.z += ((impulseZ - _headOffset.z) * stiffness - _headVel.z * damping) * safeDt;

      _headOffset.addScaledVector(_headVel, safeDt);

      // Strictly clamp head motion inside ±0.035m local radius so camera NEVER clips roof or glass
      const maxOff = COCKPIT_SPEC.headMaxOffsetM;
      const offLen = _headOffset.length();
      if (offLen > maxOff) {
        _headOffset.multiplyScalar(maxOff / offLen);
        _headVel.multiplyScalar(0.35);
      }

      // Natural Freelook auto-recenter after 2.5s of driving forward without drag
      if (!isDragging) {
        timeSinceDrag += safeDt;
        if (timeSinceDrag > COCKPIT_SPEC.freelookRecenterDelaySec && vehicleTelemetry.speedKmh > 2.0) {
          targetCockpitYaw = THREE.MathUtils.damp(targetCockpitYaw, 0, 3.2, safeDt);
          targetCockpitPitch = THREE.MathUtils.damp(
            targetCockpitPitch,
            defaultCockpitPitchRad,
            3.2,
            safeDt
          );
        }
      }

      cockpitYaw = THREE.MathUtils.damp(cockpitYaw, targetCockpitYaw, 12.0, safeDt);
      cockpitPitch = THREE.MathUtils.damp(cockpitPitch, targetCockpitPitch, 12.0, safeDt);

      // Driver eye in chassis-local space + clamped head physics offset -> world position
      _eyeLocal
        .set(COCKPIT_SPEC.eyeLocal.x, COCKPIT_SPEC.eyeLocal.y, COCKPIT_SPEC.eyeLocal.z)
        .add(_headOffset);
      camera.position.copy(_eyeLocal).applyQuaternion(quat).add(pos);

      // Combine chassis orientation with driver freelook yaw/pitch + subtle head sway
      const headPitchNod = THREE.MathUtils.clamp(_headOffset.z * 0.55 - _headOffset.y * 0.4, -0.04, 0.04);
      const headRollSway = THREE.MathUtils.clamp(-_headOffset.x * 0.65, -0.04, 0.04);
      _lookEuler.set(cockpitPitch + headPitchNod, cockpitYaw, headRollSway, 'YXZ');
      _lookQuat.setFromEuler(_lookEuler);
      _finalQuat.copy(quat).multiply(_lookQuat);
      camera.quaternion.copy(_finalQuat);

      if (Math.abs(camera.fov - cockpitFov) > 0.02) {
        camera.fov = cockpitFov;
        camera.updateProjectionMatrix();
      }
      initialized = true;
      return;
    }

    // -------------------------------------------------------------------------
    // MODE 3: BONNET / TRAIL-SPOTTER VIEW (Overlooking Hood & Front Corners)
    // -------------------------------------------------------------------------
    if (cameraMode === 'BONNET') {
      _eyeLocal.set(
        COCKPIT_SPEC.bonnetLocal.x,
        COCKPIT_SPEC.bonnetLocal.y,
        COCKPIT_SPEC.bonnetLocal.z
      );
      camera.position.copy(_eyeLocal).applyQuaternion(quat).add(pos);

      // Look down over the bullbar & front approach line (-Z forward, pitched ~-7.5° down)
      _bonnetTargetLocal.set(0, COCKPIT_SPEC.bonnetLocal.y - 1.05, -8.8);
      _bonnetLookWorld.copy(_bonnetTargetLocal).applyQuaternion(quat).add(pos);
      camera.up.set(0, 1, 0).applyQuaternion(quat);
      camera.lookAt(_bonnetLookWorld);
      camera.up.set(0, 1, 0);

      const targetBonnetFov = COCKPIT_SPEC.bonnetFov;
      if (Math.abs(camera.fov - targetBonnetFov) > 0.02) {
        camera.fov = THREE.MathUtils.damp(camera.fov, targetBonnetFov, 8.0, safeDt);
        camera.updateProjectionMatrix();
      }
      initialized = true;
      return;
    }

    // -------------------------------------------------------------------------
    // MODE 1: 3RD-PERSON CHASE VIEW (100% Preserved Orbit, Zoom & Terrain Guard)
    // -------------------------------------------------------------------------
    if (!isDragging) {
      timeSinceDrag += safeDt;
      if (timeSinceDrag > 3.2 && vehicleTelemetry.speedKmh > 3.0) {
        targetOrbitYawOffset = THREE.MathUtils.damp(targetOrbitYawOffset, 0, 1.4, safeDt);
      }
    }

    orbitYawOffset = THREE.MathUtils.damp(orbitYawOffset, targetOrbitYawOffset, 9.0, safeDt);
    orbitPitch = THREE.MathUtils.damp(orbitPitch, targetOrbitPitch, 9.0, safeDt);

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
    const targetFov = COCKPIT_SPEC.chaseFov + Math.min(vehicleTelemetry.speedKmh, 60) * 0.11;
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
      boundContainer.removeEventListener('dblclick', onDoubleClick);
      boundContainer = null;
    }
  }

  return {
    camera,
    setMode,
    setCameraMode,
    cycleCameraMode,
    getCameraMode,
    recenterCockpitLook,
    setDragging,
    addOrbitDelta,
    addZoomDelta,
    zoomByStep,
    getZoomState,
    getCockpitState,
    clearPointers,
    bindViewportControls,
    resize,
    update,
    dispose,
  };
}
