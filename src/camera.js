import * as THREE from 'three';

// Pre-allocated scratch helpers (Zero GC in render loop)
const _vehicleForward = new THREE.Vector3();
const _desiredPos = new THREE.Vector3();
const _desiredLookAt = new THREE.Vector3();
const _currentLookAt = new THREE.Vector3();

/**
 * Exponential-damped chase camera with:
 *  - Live golden-hour showcase orbit on Title Screen
 *  - Smooth chase transition & vehicle heading tracking in Playing mode
 *  - Mouse-drag / single-finger touch orbit + scroll zoom
 */
export function createCameraRig(aspect) {
  const camera = new THREE.PerspectiveCamera(52, aspect, 0.15, 950);

  let mode = 'title'; // 'title' | 'playing'
  let showcaseAngle = 0.62; // Start at flattering front-three-quarter golden-hour angle

  // Orbit & zoom state (relative to vehicle heading in 'playing' mode)
  let orbitYawOffset = 0;
  let targetOrbitYawOffset = 0;
  let orbitPitch = 0.27;
  let targetOrbitPitch = 0.27;
  let chaseDistance = 7.2;
  let targetDistance = 7.2;

  let isDragging = false;
  let timeSinceDrag = 10;

  let initialized = false;

  function setMode(nextMode) {
    mode = nextMode;
    if (nextMode === 'playing') {
      // Smoothly swing behind the 4x4 rig when entering active drive
      targetOrbitYawOffset = 0;
      targetOrbitPitch = 0.26;
      targetDistance = 7.2;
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
    targetOrbitPitch = THREE.MathUtils.clamp(targetOrbitPitch + dy * 0.0048, 0.08, 1.16);
    timeSinceDrag = 0;
  }

  function addZoomDelta(deltaY) {
    if (mode !== 'playing') return;
    targetDistance = THREE.MathUtils.clamp(targetDistance + deltaY * 0.0045, 4.2, 16.0);
  }

  function resize(width, height) {
    if (height <= 0) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  function update(dt, vehicleTelemetry) {
    const safeDt = Math.min(Math.max(dt, 0.0001), 0.05);
    const pos = vehicleTelemetry.position;
    const quat = vehicleTelemetry.quaternion;

    // Derive vehicle heading yaw around +Y from local forward (-Z)
    _vehicleForward.set(0, 0, -1).applyQuaternion(quat);
    const vehicleYaw = Math.atan2(-_vehicleForward.x, -_vehicleForward.z);

    if (mode === 'title') {
      // Slow golden-hour showcase orbit showcasing the 4x4 stance & desert ramps
      showcaseAngle += safeDt * 0.14;
      const radius = 6.35;
      const elevation = 2.05;
      _desiredPos.set(
        pos.x + Math.sin(showcaseAngle) * radius,
        pos.y + elevation,
        pos.z + Math.cos(showcaseAngle) * radius
      );
      // Offset look target slightly so vehicle sits cleanly above the lower-left title lockup
      _desiredLookAt.set(pos.x, pos.y + 0.32, pos.z);

      if (!initialized) {
        camera.position.copy(_desiredPos);
        _currentLookAt.copy(_desiredLookAt);
        initialized = true;
      } else {
        camera.position.x = THREE.MathUtils.damp(camera.position.x, _desiredPos.x, 4.5, safeDt);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, _desiredPos.y, 4.5, safeDt);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, _desiredPos.z, 4.5, safeDt);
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
    chaseDistance = THREE.MathUtils.damp(chaseDistance, targetDistance, 8.0, safeDt);

    // Camera sits behind the vehicle (+Z local) rotated by vehicleYaw + user orbit offset
    const totalYaw = vehicleYaw + orbitYawOffset;
    const horizDist = Math.cos(orbitPitch) * chaseDistance;
    const vertDist = Math.sin(orbitPitch) * chaseDistance;

    _desiredPos.set(
      pos.x + Math.sin(totalYaw) * horizDist,
      Math.max(0.45, pos.y + 0.55 + vertDist),
      pos.z + Math.cos(totalYaw) * horizDist
    );

    _desiredLookAt.set(pos.x, pos.y + 0.58, pos.z);

    if (!initialized) {
      camera.position.copy(_desiredPos);
      _currentLookAt.copy(_desiredLookAt);
      initialized = true;
    } else {
      const posLambda = isDragging ? 14.0 : 6.2;
      camera.position.x = THREE.MathUtils.damp(camera.position.x, _desiredPos.x, posLambda, safeDt);
      camera.position.y = THREE.MathUtils.damp(camera.position.y, _desiredPos.y, posLambda, safeDt);
      camera.position.z = THREE.MathUtils.damp(camera.position.z, _desiredPos.z, posLambda, safeDt);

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

  return {
    camera,
    setMode,
    setDragging,
    addOrbitDelta,
    addZoomDelta,
    resize,
    update,
  };
}
