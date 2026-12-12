import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { WINCH_SPEC } from './config.js';

// Pre-allocated scratch helpers (Zero GC in 60 Hz physics & render loops)
const _origin = new THREE.Vector3();
const _toAnchor = new THREE.Vector3();
const _pullDir = new THREE.Vector3();
const _unitY = new THREE.Vector3(0, 1, 0);
const _ndc = new THREE.Vector2();
const _raycaster = new THREE.Raycaster();
const _toAnchorFromCam = new THREE.Vector3();
const _cForce = new CANNON.Vec3();
const _cRelPos = new CANNON.Vec3();
const _cPointVel = new CANNON.Vec3();
const _cOriginWorld = new CANNON.Vec3();

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

/**
 * Phase 4 Interactive Winch Recovery System
 *
 * Features:
 *  - Reachable anchor highlights (glowing target rings on sturdy trees/boulders within 25m)
 *  - Tap/Click vs. Camera-Orbit Drag separation (< 12px movement & < 220ms duration)
 *  - Forgiving 1.4m invisible hit-spheres for effortless phone thumb taps & desktop clicks
 *  - Dynamic taut metallic 3D steel cable mesh (CylinderGeometry, r = 0.018m) spanning fairlead -> anchor
 *  - Tension-clamped electric reel-in physics with upward nose lift (powered even at 0% fuel or hydrolocked)
 */
export function createWinchSystem({
  scene,
  camera,
  canvasContainer,
  winchAnchors = [],
  onAttach = null,
  onDetach = null,
}) {
  let drivingEnabled = false;
  let attachedAnchor = null;
  let attachedAnchorIndex = -1;
  let currentVehicleRef = null;
  let animClock = 0;

  // Tap vs. Orbit-Drag pointer tracking
  let trackPointerId = null;
  let downX = 0;
  let downY = 0;
  let downTime = 0;
  let maxMovePx = 0;

  const state = {
    attached: false,
    reeling: false,
    distanceM: 0,
    anchorType: null,
    reachableCount: 0,
    tensionNorm: 0,
    canReel: false,
  };

  // ---------------------------------------------------------------------------
  // 1. 3D Steel Cable Mesh & Recovery Hook Collar
  // ---------------------------------------------------------------------------
  const cableGeo = new THREE.CylinderGeometry(
    WINCH_SPEC.cableRadiusM,
    WINCH_SPEC.cableRadiusM,
    1.0,
    8,
    1,
    false
  );
  // Shift pivot to base (y = 0..1) so mesh stretches cleanly from fairlead -> anchor
  cableGeo.translate(0, 0.5, 0);

  const cableMat = new THREE.MeshStandardMaterial({
    color: 0xc8d1da,
    metalness: 0.88,
    roughness: 0.26,
  });

  const cableMesh = new THREE.Mesh(cableGeo, cableMat);
  cableMesh.visible = false;
  cableMesh.castShadow = false;
  cableMesh.frustumCulled = false;
  scene.add(cableMesh);

  const hookCollarGeo = new THREE.TorusGeometry(0.11, 0.026, 8, 16);
  const hookCollarMat = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    metalness: 0.55,
    roughness: 0.36,
  });
  const hookCollarMesh = new THREE.Mesh(hookCollarGeo, hookCollarMat);
  hookCollarMesh.visible = false;
  scene.add(hookCollarMesh);

  // ---------------------------------------------------------------------------
  // 2. Pooled Glowing Anchor Target Rings (Within 25m of Front Bumper)
  // ---------------------------------------------------------------------------
  const indicatorGroup = new THREE.Group();
  indicatorGroup.name = 'WinchAnchorIndicators';
  scene.add(indicatorGroup);

  const outerRingGeo = new THREE.RingGeometry(0.46, 0.6, 24);
  const innerRingGeo = new THREE.RingGeometry(0.14, 0.24, 16);

  const reachableMat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0.82,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  const attachedMat = new THREE.MeshBasicMaterial({
    color: 0x22c55e,
    transparent: true,
    opacity: 0.95,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  const indicatorPool = [];
  for (let i = 0; i < WINCH_SPEC.maxVisibleIndicators; i++) {
    const holder = new THREE.Group();
    const outer = new THREE.Mesh(outerRingGeo, reachableMat);
    const inner = new THREE.Mesh(innerRingGeo, reachableMat);
    outer.renderOrder = 6;
    inner.renderOrder = 6;
    holder.add(outer, inner);
    holder.visible = false;
    indicatorGroup.add(holder);
    indicatorPool.push({ holder, outer, inner });
  }

  // Reusable list of currently reachable anchors (sorted by distance, Zero GC)
  const reachableList = [];

  function setDrivingEnabled(enabled) {
    drivingEnabled = Boolean(enabled);
    if (!drivingEnabled) {
      trackPointerId = null;
    }
  }

  function attachToAnchor(index) {
    if (index < 0 || index >= winchAnchors.length) return false;
    attachedAnchor = winchAnchors[index];
    attachedAnchorIndex = index;
    state.attached = true;
    state.anchorType = attachedAnchor.type;
    onAttach?.(attachedAnchor);
    return true;
  }

  function detach() {
    if (!attachedAnchor) return;
    attachedAnchor = null;
    attachedAnchorIndex = -1;
    state.attached = false;
    state.reeling = false;
    state.distanceM = 0;
    state.anchorType = null;
    state.tensionNorm = 0;
    state.canReel = false;
    cableMesh.visible = false;
    hookCollarMesh.visible = false;
    onDetach?.();
  }

  /**
   * Convenience hook for touch/gamepad: attaches to the nearest reachable anchor
   * (preferring anchors ahead of the front bumper).
   */
  function attachNearest(vehicle) {
    const v = vehicle || currentVehicleRef;
    if (!v) return false;

    v.getWinchOriginWorld(_origin);
    const maxRangeSq = WINCH_SPEC.maxRangeM * WINCH_SPEC.maxRangeM;
    let bestIdx = -1;
    let bestScore = Infinity;

    // Forward direction (-Z local)
    _pullDir.set(0, 0, -1).applyQuaternion(v.chassisGroup.quaternion);

    for (let i = 0; i < winchAnchors.length; i++) {
      const a = winchAnchors[i];
      const dx = a.position.x - _origin.x;
      const dy = a.position.y - _origin.y;
      const dz = a.position.z - _origin.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq > maxRangeSq || distSq < WINCH_SPEC.stopReelDistanceM ** 2) continue;

      const dist = Math.sqrt(distSq);
      const fwdDot = (dx * _pullDir.x + dz * _pullDir.z) / Math.max(0.01, Math.hypot(dx, dz));
      // Prefer anchors ahead of the nose, while still allowing side/rear recovery
      const score = dist * (1.28 - fwdDot * 0.42);
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0) {
      return attachToAnchor(bestIdx);
    }
    return false;
  }

  /**
   * Raycasts against reachable anchors using forgiving 1.4m invisible hit-spheres.
   */
  function tryRaycastAnchor(clientX, clientY) {
    if (!drivingEnabled || !currentVehicleRef || !canvasContainer) return false;

    const rect = canvasContainer.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;

    _ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    _ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    _raycaster.setFromCamera(_ndc, camera);
    const ray = _raycaster.ray;

    currentVehicleRef.getWinchOriginWorld(_origin);
    const maxRangeSq = WINCH_SPEC.maxRangeM * WINCH_SPEC.maxRangeM;
    const hitRadiusSq = WINCH_SPEC.anchorHitRadiusM * WINCH_SPEC.anchorHitRadiusM;

    let bestIndex = -1;
    let bestCamDistSq = Infinity;

    for (let i = 0; i < winchAnchors.length; i++) {
      const anchor = winchAnchors[i];
      const rangeSq = anchor.position.distanceToSquared(_origin);
      // Allow clicking already-attached anchor up to autoDetachRangeM to toggle off
      const allowedRangeSq =
        i === attachedAnchorIndex
          ? WINCH_SPEC.autoDetachRangeM * WINCH_SPEC.autoDetachRangeM
          : maxRangeSq;
      if (rangeSq > allowedRangeSq) continue;

      // Must be in front of the camera
      _toAnchorFromCam.subVectors(anchor.position, ray.origin);
      if (_toAnchorFromCam.dot(ray.direction) <= 0.25) continue;

      const perpDistSq = ray.distanceSqToPoint(anchor.position);
      if (perpDistSq <= hitRadiusSq) {
        const camDistSq = _toAnchorFromCam.lengthSq();
        if (camDistSq < bestCamDistSq) {
          bestCamDistSq = camDistSq;
          bestIndex = i;
        }
      }
    }

    if (bestIndex >= 0) {
      if (bestIndex === attachedAnchorIndex) {
        detach();
      } else {
        attachToAnchor(bestIndex);
      }
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // 3. Tap vs. Orbit-Drag Disambiguation Listeners (Coexists with camera orbit)
  // ---------------------------------------------------------------------------
  function onPointerDown(e) {
    if (!drivingEnabled) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (trackPointerId !== null) return;

    trackPointerId = e.pointerId;
    downX = e.clientX;
    downY = e.clientY;
    downTime = performance.now();
    maxMovePx = 0;
  }

  function onPointerMove(e) {
    if (e.pointerId !== trackPointerId) return;
    const move = Math.hypot(e.clientX - downX, e.clientY - downY);
    if (move > maxMovePx) maxMovePx = move;
  }

  function onPointerUp(e) {
    if (e.pointerId !== trackPointerId) return;
    const elapsedMs = performance.now() - downTime;
    const moved = maxMovePx;
    trackPointerId = null;

    if (
      drivingEnabled &&
      moved < WINCH_SPEC.tapMaxMovePx &&
      elapsedMs < WINCH_SPEC.tapMaxDurationMs
    ) {
      tryRaycastAnchor(e.clientX, e.clientY);
    }
  }

  function onPointerCancel(e) {
    if (e.pointerId === trackPointerId) {
      trackPointerId = null;
    }
  }

  if (canvasContainer) {
    canvasContainer.addEventListener('pointerdown', onPointerDown);
    canvasContainer.addEventListener('pointermove', onPointerMove);
    canvasContainer.addEventListener('pointerup', onPointerUp);
    canvasContainer.addEventListener('pointercancel', onPointerCancel);
  }

  // ---------------------------------------------------------------------------
  // 4. Fixed 60 Hz Electric Winch Tension & Pull Physics
  // ---------------------------------------------------------------------------
  function updatePhysics(fixedDt, vehicle, isReeling) {
    currentVehicleRef = vehicle;

    if (!attachedAnchor) {
      state.attached = false;
      state.reeling = false;
      state.tensionNorm = 0;
      state.canReel = false;
      return state;
    }

    vehicle.getWinchOriginWorld(_origin);
    _toAnchor.subVectors(attachedAnchor.position, _origin);
    const dist = _toAnchor.length();
    state.distanceM = dist;

    // Auto-detach if vehicle slides past maximum cable length (28m)
    if (dist > WINCH_SPEC.autoDetachRangeM) {
      detach();
      return state;
    }

    const canReel = dist > WINCH_SPEC.stopReelDistanceM;
    state.canReel = canReel;
    state.reeling = Boolean(isReeling && canReel);

    if (state.reeling) {
      // Pull vector toward anchor with subtle upward lift so bumper climbs over mud lips & rock ledges
      _pullDir.copy(_toAnchor).divideScalar(Math.max(0.001, dist));
      _pullDir.y = clamp(_pullDir.y + WINCH_SPEC.upwardLiftRatio, -0.25, 0.58);
      _pullDir.normalize();

      const body = vehicle.chassisBody;
      _cOriginWorld.set(_origin.x, _origin.y, _origin.z);
      body.getVelocityAtWorldPoint(_cOriginWorld, _cPointVel);

      // Speed along pull vector
      const approachSpeed =
        _cPointVel.x * _pullDir.x + _cPointVel.y * _pullDir.y + _cPointVel.z * _pullDir.z;

      // Smooth tension-clamped force: max grunt from stall/stuck, tapers cleanly near maxReelSpeedMs
      const speedAllowance = clamp(1.0 - approachSpeed / WINCH_SPEC.maxReelSpeedMs, 0.08, 1.15);
      // Gently taper right near the 2.5m stop boundary so there's zero abrupt snap
      const nearStopRamp = clamp((dist - WINCH_SPEC.stopReelDistanceM) / 1.2, 0.2, 1.0);
      const tensionMag = WINCH_SPEC.pullForceN * speedAllowance * nearStopRamp;

      _cForce.set(
        _pullDir.x * tensionMag,
        _pullDir.y * tensionMag,
        _pullDir.z * tensionMag
      );

      // Apply at attenuated fairlead offset so nose aims into pull without pitching onto roof
      _cRelPos.set(
        (_origin.x - body.position.x) * 0.72,
        (_origin.y - body.position.y) * 0.45,
        (_origin.z - body.position.z) * 0.68
      );
      body.applyForce(_cForce, _cRelPos);

      // Subtle velocity damping when winching out of deep mud/ledges for composed crawling feel
      state.tensionNorm = clamp(tensionMag / WINCH_SPEC.pullForceN, 0.15, 1.0);
    } else {
      state.tensionNorm = 0;
    }

    return state;
  }

  // ---------------------------------------------------------------------------
  // 5. Render-Frame 3D Cable Mesh & Reachable Anchor Ring Updates
  // ---------------------------------------------------------------------------
  function updateVisuals(dt, vehicle) {
    currentVehicleRef = vehicle;
    animClock += dt;

    vehicle.getWinchOriginWorld(_origin);

    // A. Update taut metallic 3D steel cable spanning front fairlead -> attached anchor
    if (attachedAnchor) {
      _toAnchor.subVectors(attachedAnchor.position, _origin);
      const len = _toAnchor.length();
      state.distanceM = len;

      if (len > 0.05) {
        cableMesh.visible = true;
        cableMesh.position.copy(_origin);
        _pullDir.copy(_toAnchor).divideScalar(len);
        cableMesh.quaternion.setFromUnitVectors(_unitY, _pullDir);
        cableMesh.scale.set(1, len, 1);

        hookCollarMesh.visible = true;
        hookCollarMesh.position.copy(attachedAnchor.position);
        hookCollarMesh.quaternion.copy(cableMesh.quaternion);
      } else {
        cableMesh.visible = false;
        hookCollarMesh.visible = false;
      }
    } else {
      cableMesh.visible = false;
      hookCollarMesh.visible = false;
    }

    // B. Highlight reachable anchors within 25m (hidden on title screen)
    reachableList.length = 0;
    const maxRangeSq = WINCH_SPEC.maxRangeM * WINCH_SPEC.maxRangeM;

    if (drivingEnabled) {
      for (let i = 0; i < winchAnchors.length; i++) {
        const a = winchAnchors[i];
        const dSq = a.position.distanceToSquared(_origin);
        if (dSq <= maxRangeSq || i === attachedAnchorIndex) {
          reachableList.push({ index: i, anchor: a, distSq: dSq });
        }
      }
    }

    state.reachableCount = reachableList.length;

    if (reachableList.length > WINCH_SPEC.maxVisibleIndicators) {
      reachableList.sort((a, b) => a.distSq - b.distSq);
    }

    const showCount = Math.min(reachableList.length, indicatorPool.length);
    const gentleBreath = 1.0 + Math.sin(animClock * 3.4) * 0.06;

    for (let i = 0; i < indicatorPool.length; i++) {
      const slot = indicatorPool[i];
      if (i < showCount) {
        const entry = reachableList[i];
        const isHooked = entry.index === attachedAnchorIndex;
        const mat = isHooked ? attachedMat : reachableMat;

        slot.holder.visible = true;
        slot.holder.position.copy(entry.anchor.position);
        slot.holder.lookAt(camera.position);

        const s = isHooked ? 1.18 : gentleBreath;
        slot.holder.scale.setScalar(s);

        if (slot.outer.material !== mat) {
          slot.outer.material = mat;
          slot.inner.material = mat;
        }
      } else {
        slot.holder.visible = false;
      }
    }
  }

  function dispose() {
    if (canvasContainer) {
      canvasContainer.removeEventListener('pointerdown', onPointerDown);
      canvasContainer.removeEventListener('pointermove', onPointerMove);
      canvasContainer.removeEventListener('pointerup', onPointerUp);
      canvasContainer.removeEventListener('pointercancel', onPointerCancel);
    }
    scene.remove(cableMesh, hookCollarMesh, indicatorGroup);
    cableGeo.dispose();
    cableMat.dispose();
    hookCollarGeo.dispose();
    hookCollarMat.dispose();
    outerRingGeo.dispose();
    innerRingGeo.dispose();
    reachableMat.dispose();
    attachedMat.dispose();
  }

  return {
    state,
    setDrivingEnabled,
    attachNearest,
    detach,
    tryRaycastAnchor,
    updatePhysics,
    updateVisuals,
    dispose,
  };
}
