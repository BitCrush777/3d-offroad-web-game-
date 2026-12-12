import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { PERF_CAPS, VEHICLE_SPEC, WATER_SPEC, WORLD_SPEC } from './config.js';

// Pre-allocated scratch math helpers (Zero GC inside 60 Hz physics/render loop)
const _cLocalPt = new CANNON.Vec3();
const _cWorldPt = new CANNON.Vec3();
const _cPointVel = new CANNON.Vec3();
const _cForce = new CANNON.Vec3();
const _cRelPos = new CANNON.Vec3();
const _vSnorkel = new THREE.Vector3();
const _vExhaust = new THREE.Vector3();
const _vBumper = new THREE.Vector3();
const _vWheel = new THREE.Vector3();

// 6 chassis-local buoyancy sampling points (FL, FR, ML, MR, RL, RR)
const BUOYANCY_POINTS = [
  new CANNON.Vec3(-0.78, -0.06, -1.78), // FL
  new CANNON.Vec3(0.78, -0.06, -1.78), // FR
  new CANNON.Vec3(-0.82, -0.06, 0.0), // ML
  new CANNON.Vec3(0.82, -0.06, 0.0), // MR
  new CANNON.Vec3(-0.78, -0.06, 1.78), // RL
  new CANNON.Vec3(0.78, -0.06, 1.78), // RR
];

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

/**
 * Bakes river bed terrain elevation into a 256x256 RGBA UnsignedByte DataTexture
 * with 16-bit R+G encoding so the fragment shader computes exact waterDepth = uWaterLevel - bedHeight
 * on every WebGL GPU without needing float-linear texture extensions.
 */
function createBedHeightTexture(terrain, minX, maxX, minZ, maxZ, minY, maxY) {
  const size = PERF_CAPS.waterDepthMapSize; // 256
  const data = new Uint8Array(size * size * 4);
  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  const invSpanY = 1.0 / (maxY - minY);

  for (let row = 0; row < size; row++) {
    const v = row / (size - 1);
    const wz = minZ + v * spanZ;
    for (let col = 0; col < size; col++) {
      const u = col / (size - 1);
      const wx = minX + u * spanX;
      const h = terrain.getTerrainHeight(wx, wz);
      const norm = clamp((h - minY) * invSpanY, 0, 1);
      const scaled = Math.round(norm * 65535);
      const hi = (scaled >>> 8) & 255;
      const lo = scaled & 255;

      const idx = (row * size + col) * 4;
      data[idx] = hi;
      data[idx + 1] = lo;
      data[idx + 2] = 0;
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Phase 3 Realistic River Water System:
 *  - 6-point heavy buoyancy (45%-55% weight offset at hood depth) + pitch/roll damping
 *  - Quadratic hydrodynamic drag + steady ~1.6 m/s lateral cross-current
 *  - Snorkel active indicator & >1.5s hydrolock stall
 *  - Custom GLSL ShaderMaterial with Beer-Lambert depth clarity, shoreline fade & foam,
 *    dual-scrolling normals, Fresnel golden-hour reflections, sun sparkle, and live tire/bow wakes.
 */
export function createWaterSystem(scene, terrain, textures, sunDirection) {
  const minX = WATER_SPEC.riverMinX;
  const maxX = WATER_SPEC.riverMaxX;
  const minZ = WATER_SPEC.riverMinZ;
  const maxZ = WATER_SPEC.riverMaxZ;
  const width = maxX - minX;
  const depth = maxZ - minZ;
  const centerX = (minX + maxX) * 0.5;
  const centerZ = (minZ + maxZ) * 0.5;
  const bedMinY = -6.0;
  const bedMaxY = 6.0;

  const bedHeightTex = createBedHeightTexture(terrain, minX, maxX, minZ, maxZ, bedMinY, bedMaxY);

  // Live Wake Ring Buffer: vec4(worldX, worldZ, ageSec, strength)
  const wakeCount = PERF_CAPS.wakeRingCount; // 16 Mobile / 24 Desktop
  const wakes = [];
  for (let i = 0; i < wakeCount; i++) {
    wakes.push(new THREE.Vector4(9999, 9999, 99, 0));
  }
  let wakeCursor = 0;
  let wakeEmitAccum = 0;

  const waterUniforms = {
    uTime: { value: 0 },
    uWaterLevel: { value: WATER_SPEC.waterLevel },
    uBedHeightTex: { value: bedHeightTex },
    uBedMinY: { value: bedMinY },
    uBedMaxY: { value: bedMaxY },
    uRiverBounds: { value: new THREE.Vector4(minX, minZ, width, depth) },
    uNormalMap: { value: textures.waterNormal },
    uSunDir: { value: sunDirection.clone().normalize() },
    uSunColor: { value: new THREE.Color(0xfff4e0) },
    uSkyZenithColor: { value: new THREE.Color(0x1b4e9b) },
    uSkyHorizonColor: { value: new THREE.Color(0x8fbde0) },
    uAmbientScale: { value: 1.0 },
    uRainIntensity: { value: 0.0 },
    uFogColor: { value: new THREE.Color(WORLD_SPEC.fogColor) },
    uFogDensity: { value: WORLD_SPEC.fogDensity },
    uWakes: { value: wakes },
  };

  const vertexShader = `
    varying vec3 vWorldPos;
    varying vec2 vBedUv;
    uniform vec4 uRiverBounds;

    void main() {
      vec4 worldPosition = modelMatrix * vec4(position, 1.0);
      vWorldPos = worldPosition.xyz;
      vBedUv = vec2(
        (worldPosition.x - uRiverBounds.x) / uRiverBounds.z,
        (worldPosition.z - uRiverBounds.y) / uRiverBounds.w
      );
      gl_Position = projectionMatrix * viewMatrix * worldPosition;
    }
  `;

  const fragmentShader = `
    #define WAKE_COUNT ${wakeCount}

    uniform float uTime;
    uniform float uWaterLevel;
    uniform sampler2D uBedHeightTex;
    uniform float uBedMinY;
    uniform float uBedMaxY;
    uniform sampler2D uNormalMap;
    uniform vec3 uSunDir;
    uniform vec3 uSunColor;
    uniform vec3 uSkyZenithColor;
    uniform vec3 uSkyHorizonColor;
    uniform float uAmbientScale;
    uniform float uRainIntensity;
    uniform vec3 uFogColor;
    uniform float uFogDensity;
    uniform vec4 uWakes[WAKE_COUNT];

    varying vec3 vWorldPos;
    varying vec2 vBedUv;

    float hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    float valueNoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
        mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
        u.y
      );
    }

    void main() {
      vec2 hSample = texture2D(uBedHeightTex, clamp(vBedUv, 0.002, 0.998)).rg;
      float hNorm = hSample.r + hSample.g / 255.0;
      float bedHeight = mix(uBedMinY, uBedMaxY, hNorm);
      float waterDepth = max(0.0, uWaterLevel - bedHeight);

      if (waterDepth <= 0.003) discard;

      // Dual-scrolling procedural water ripples drifting downstream (+X), agitated slightly during rain
      float rainSpeed = 1.0 + uRainIntensity * 0.65;
      vec2 uvA = vWorldPos.xz * 0.095 + vec2(-uTime * 0.11 * rainSpeed, uTime * 0.025 * rainSpeed);
      vec2 uvB = vWorldPos.xz * 0.185 + vec2(-uTime * 0.16 * rainSpeed, -uTime * 0.055 * rainSpeed);
      vec3 nA = texture2D(uNormalMap, uvA).rgb * 2.0 - 1.0;
      vec3 nB = texture2D(uNormalMap, uvB).rgb * 2.0 - 1.0;
      vec2 rippleSlope = (nA.xy * 0.58 + nB.xy * 0.42) * (0.24 + uRainIntensity * 0.10);

      // Subtle high-frequency raindrop splatter rings on river surface while raining
      if (uRainIntensity > 0.02) {
        vec2 rUv = vWorldPos.xz * 1.45;
        vec2 cell = floor(rUv);
        vec2 f = fract(rUv) - 0.5;
        float h = hash21(cell);
        float phase = fract(uTime * 2.2 + h * 6.283);
        float ringD = length(f) - phase * 0.46;
        float ring = sin(ringD * 42.0) * exp(-ringD * ringD * 180.0) * (1.0 - phase);
        rippleSlope += normalize(f + vec2(0.0001)) * ring * 0.22 * uRainIntensity;
      }

      // Live expanding concentric wakes + wake foam from bumper and submerged tires
      float wakeFoam = 0.0;
      vec2 wakeSlope = vec2(0.0);
      for (int i = 0; i < WAKE_COUNT; i++) {
        vec4 w = uWakes[i];
        if (w.w > 0.01 && w.z < 3.6) {
          vec2 delta = vWorldPos.xz - w.xy;
          float dist = length(delta);
          float radius = 0.35 + w.z * 2.15;
          float lifeFade = (1.0 - smoothstep(0.4, 3.5, w.z)) * w.w;
          float ringDist = dist - radius;
          float ringEnv = exp(-ringDist * ringDist * 3.8) * lifeFade;
          float ripple = sin(ringDist * 8.5 - w.z * 5.0) * ringEnv;
          vec2 dir = delta / max(dist, 0.08);
          wakeSlope += dir * ripple * 0.34;
          // Trailing bubbly wake core & ring crest foam
          float coreFoam = exp(-dist * dist * 1.45) * (1.0 - smoothstep(0.0, 1.4, w.z)) * w.w;
          wakeFoam += max(0.0, ripple) * 0.55 + coreFoam * 0.65;
        }
      }

      vec3 N = normalize(vec3(rippleSlope.x + wakeSlope.x, 1.0, rippleSlope.y + wakeSlope.y));
      vec3 V = normalize(cameraPosition - vWorldPos);
      float NdotV = max(dot(N, V), 0.02);

      // Beer-Lambert depth absorption scaled gently by ambient day/night level
      vec3 absorption = exp(-waterDepth * vec3(1.55, 0.82, 1.05));
      vec3 shallowCol = vec3(0.26, 0.31, 0.20) * uAmbientScale;
      vec3 deepCol = vec3(0.035, 0.082, 0.072) * uAmbientScale;
      vec3 bodyColor = mix(deepCol, shallowCol, absorption);

      // Live Schlick Fresnel reflection synced to dynamic sky zenith & horizon colors
      float fresnel = 0.03 + 0.97 * pow(1.0 - NdotV, 4.6);
      vec3 R = reflect(-V, N);
      float skyGrad = clamp(R.y * 1.35, 0.0, 1.0);
      vec3 skyReflect = mix(uSkyHorizonColor, uSkyZenithColor, skyGrad);

      // Live Sun / Moon specular sparkle
      vec3 H = normalize(uSunDir + V);
      float spec = pow(max(dot(N, H), 0.0), 120.0) * (1.35 - uRainIntensity * 0.55);
      float broadSpec = pow(max(dot(N, H), 0.0), 18.0) * (0.20 - uRainIntensity * 0.08);
      vec3 sunGlow = uSunColor * (spec + broadSpec);

      vec3 waterColor = mix(bodyColor, skyReflect, clamp(fresnel * 0.88, 0.0, 0.92)) + sunGlow;

      // Animated noise-broken white shoreline foam where waterDepth < 0.25m
      float shoreMask = 1.0 - smoothstep(0.02, 0.26, waterDepth);
      float foamNoiseA = valueNoise(vWorldPos.xz * 2.4 + vec2(-uTime * 0.9, uTime * 0.3));
      float foamNoiseB = valueNoise(vWorldPos.xz * 5.2 + vec2(-uTime * 1.4, -uTime * 0.5));
      float shoreFoam = shoreMask * smoothstep(0.36, 0.72, foamNoiseA * 0.65 + foamNoiseB * 0.35 + shoreMask * 0.28);
      float totalFoam = clamp(shoreFoam * 0.78 + wakeFoam * 0.72, 0.0, 0.92);

      vec3 foamColor = vec3(0.90, 0.90, 0.88) * mix(0.26, 1.0, uAmbientScale);
      waterColor = mix(waterColor, foamColor, totalFoam);

      // Smooth soft-alpha shoreline fade (alpha -> 0 at depth = 0, zero harsh edge seam)
      float edgeFade = smoothstep(0.0, 0.22, waterDepth);
      float depthOpacity = mix(0.42, 0.94, 1.0 - exp(-waterDepth * 1.35));
      float alpha = clamp(edgeFade * max(depthOpacity, totalFoam * 0.92), 0.0, 0.96);

      // Exponential golden-hour atmospheric fog matching scene.fog
      float camDist = length(cameraPosition - vWorldPos);
      float fogFactor = 1.0 - exp(-pow(camDist * uFogDensity, 2.0));
      waterColor = mix(waterColor, uFogColor, clamp(fogFactor, 0.0, 1.0));

      gl_FragColor = vec4(waterColor, alpha);
    }
  `;

  const waterGeo = new THREE.PlaneGeometry(width, depth, 1, 1);
  waterGeo.rotateX(-Math.PI / 2);
  const waterMat = new THREE.ShaderMaterial({
    uniforms: waterUniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
  });

  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.set(centerX, WATER_SPEC.waterLevel, centerZ);
  waterMesh.renderOrder = 3;
  scene.add(waterMesh);

  // Persistent water physics & snorkel state
  const state = {
    inWater: false,
    waterDepth: 0, // Depth of water column beneath chassis (m)
    submergedFraction: 0, // 0..1 across 6 frame points
    snorkelActive: false,
    exhaustSubmerged: false,
    snorkelSubmergedTimer: 0,
    hydrolocked: false,
    waterLevel: WATER_SPEC.waterLevel,
    bowSplashStrength: 0,
  };

  function emitWake(x, z, strength) {
    wakes[wakeCursor].set(x, z, 0.01, clamp(strength, 0.1, 1.25));
    wakeCursor = (wakeCursor + 1) % wakeCount;
  }

  function clearHydrolock() {
    state.hydrolocked = false;
    state.snorkelSubmergedTimer = 0;
  }

  /**
   * 60 Hz River Buoyancy, Hydrodynamic Drag, Cross-Current & Snorkel Depth Solver
   */
  function updatePhysics(fixedDt, vehicle) {
    const chassisBody = vehicle.chassisBody;
    const cx = chassisBody.position.x;
    const cz = chassisBody.position.z;

    if (!terrain.isInRiverZone(cx, cz)) {
      state.inWater = false;
      state.waterDepth = 0;
      state.submergedFraction = 0;
      state.snorkelActive = false;
      state.exhaustSubmerged = false;
      state.snorkelSubmergedTimer = Math.max(0, state.snorkelSubmergedTimer - fixedDt * 2.0);
      state.bowSplashStrength = 0;
      return state;
    }

    const bedY = terrain.getTerrainHeight(cx, cz);
    const columnDepth = Math.max(0, WATER_SPEC.waterLevel - bedY);

    const totalWeightN = VEHICLE_SPEC.massKg * 9.81;
    const maxPointBuoyancy =
      (totalWeightN * WATER_SPEC.maxWeightOffsetRatio) / BUOYANCY_POINTS.length;

    let subSum = 0;
    let anySubmerged = false;

    // 1. 6-Point Buoyancy & Vertical Pitch/Roll Resistance
    for (let i = 0; i < BUOYANCY_POINTS.length; i++) {
      _cLocalPt.copy(BUOYANCY_POINTS[i]);
      chassisBody.pointToWorldFrame(_cLocalPt, _cWorldPt);

      const ptDepth = WATER_SPEC.waterLevel - _cWorldPt.y;
      if (ptDepth > 0 && terrain.isInRiverZone(_cWorldPt.x, _cWorldPt.z)) {
        const ptBed = terrain.getTerrainHeight(_cWorldPt.x, _cWorldPt.z);
        if (WATER_SPEC.waterLevel - ptBed > 0.04) {
          anySubmerged = true;
          const sub = clamp(ptDepth / WATER_SPEC.pointReferenceDepth, 0, 1);
          subSum += sub;

          chassisBody.getVelocityAtWorldPoint(_cWorldPt, _cPointVel);
          const upForce =
            maxPointBuoyancy * sub - _cPointVel.y * WATER_SPEC.verticalWaterDamping * sub;

          _cForce.set(0, Math.max(0, upForce), 0);
          _cRelPos.set(
            _cWorldPt.x - chassisBody.position.x,
            _cWorldPt.y - chassisBody.position.y,
            _cWorldPt.z - chassisBody.position.z
          );
          chassisBody.applyForce(_cForce, _cRelPos);
        }
      }
    }

    // Also count tires standing in shallower water (columnDepth > 0.08m even before frame rails submerge)
    const wheelSubFrac = clamp(columnDepth / 1.15, 0, 1);
    const submergedFraction = Math.max(subSum / BUOYANCY_POINTS.length, wheelSubFrac * 0.45);
    const inWater = anySubmerged || columnDepth > 0.08;

    state.inWater = inWater;
    state.waterDepth = inWater ? columnDepth : 0;
    state.submergedFraction = inWater ? submergedFraction : 0;

    if (inWater && submergedFraction > 0.02) {
      const vx = chassisBody.velocity.x;
      const vy = chassisBody.velocity.y;
      const vz = chassisBody.velocity.z;
      const speed = Math.hypot(vx, vy, vz);

      // 2. Quadratic Hydrodynamic Drag (-kDrag * submergedFraction * v * |v|)
      const quadFactor =
        (WATER_SPEC.quadraticDragCoeff * speed + WATER_SPEC.linearWaterDrag) * submergedFraction;
      _cForce.set(-vx * quadFactor, -vy * quadFactor * 0.55, -vz * quadFactor);
      chassisBody.applyForce(_cForce, CANNON.Vec3.ZERO);

      // Angular water damping stabilizes pitch/roll entries cleanly
      chassisBody.angularVelocity.scale(1.0 - clamp(submergedFraction * 1.8 * fixedDt, 0, 0.15), chassisBody.angularVelocity);

      // 3. Steady Lateral Cross-Current (~1.6 m/s toward +X downstream when waterDepth > 0.35m)
      if (columnDepth > WATER_SPEC.currentActivationDepth) {
        const currentWeight = clamp(
          (columnDepth - WATER_SPEC.currentActivationDepth) / 0.85,
          0.15,
          1.0
        );
        const relVx = WATER_SPEC.currentSpeedMs - vx;
        _cForce.set(relVx * WATER_SPEC.currentForceGain * currentWeight, 0, 0);
        chassisBody.applyForce(_cForce, CANNON.Vec3.ZERO);
      }

      state.bowSplashStrength = clamp(speed * submergedFraction * 0.42, 0, 1.2);
    } else {
      state.bowSplashStrength = 0;
    }

    // 4. Snorkel Depth & Hydrolock Protection
    vehicle.getSnorkelIntakeWorld(_vSnorkel);
    vehicle.getExhaustWorld(_vExhaust);

    state.exhaustSubmerged = inWater && _vExhaust.y < WATER_SPEC.waterLevel + 0.04;
    const snorkelUnder = inWater && _vSnorkel.y < WATER_SPEC.waterLevel;

    if (snorkelUnder) {
      state.snorkelSubmergedTimer += fixedDt;
      if (state.snorkelSubmergedTimer >= WATER_SPEC.hydrolockHoldSeconds) {
        state.hydrolocked = true;
      }
    } else {
      state.snorkelSubmergedTimer = Math.max(0, state.snorkelSubmergedTimer - fixedDt * 1.5);
    }

    state.snorkelActive =
      inWater && columnDepth >= WATER_SPEC.snorkelActiveDepth && !state.hydrolocked;

    return state;
  }

  /**
   * Per-frame visual water shader clock & live tire/bow wake ring updates
   */
  function updateVisuals(dt, vehicle) {
    waterUniforms.uTime.value += dt;

    for (let i = 0; i < wakeCount; i++) {
      if (wakes[i].w > 0.01) {
        wakes[i].z += dt;
        // Drift wake center slightly downstream (+X) with river current
        wakes[i].x += WATER_SPEC.currentSpeedMs * 0.35 * dt;
        if (wakes[i].z > 3.8) {
          wakes[i].w = 0;
        }
      }
    }

    if (!state.inWater) return;

    wakeEmitAccum += dt;
    const speedMs = Math.hypot(vehicle.chassisBody.velocity.x, vehicle.chassisBody.velocity.z);
    const interval = speedMs > 1.2 ? 0.14 : 0.32;

    if (wakeEmitAccum >= interval) {
      wakeEmitAccum = 0;

      // Front bumper bow wake
      vehicle.getFrontBumperWorld(_vBumper);
      if (_vBumper.y < WATER_SPEC.waterLevel + 0.55 && speedMs > 0.35) {
        emitWake(_vBumper.x, _vBumper.z, clamp(0.35 + speedMs * 0.24, 0.25, 1.15));
      }

      // Submerged wheel wakes (alternate front/rear pair to preserve wake ring budget)
      const pairOffset = (wakeCursor & 1) * 2;
      for (let k = 0; k < 2; k++) {
        const idx = pairOffset + k;
        vehicle.getWheelWorldPos(idx, _vWheel);
        if (_vWheel.y - VEHICLE_SPEC.tireOuterRadius < WATER_SPEC.waterLevel) {
          emitWake(_vWheel.x, _vWheel.z, clamp(0.28 + speedMs * 0.18, 0.22, 0.95));
        }
      }
    }
  }

  function syncAtmosphere(weatherState) {
    if (!weatherState) return;
    waterUniforms.uSunDir.value.copy(weatherState.activeLightDir).normalize();
    waterUniforms.uSunColor.value.copy(weatherState.lightColor);
    // Scale specular color strength realistically for night moonlight vs bright midday sun
    const specScale = clamp(weatherState.lightIntensity / 2.8, 0.22, 1.15);
    waterUniforms.uSunColor.value.multiplyScalar(specScale);
    waterUniforms.uSkyZenithColor.value.copy(weatherState.zenithColor);
    waterUniforms.uSkyHorizonColor.value.copy(weatherState.fogColor);
    waterUniforms.uFogColor.value.copy(weatherState.fogColor);
    waterUniforms.uFogDensity.value = weatherState.fogDensity;
    waterUniforms.uRainIntensity.value = weatherState.rainIntensity || 0;
    waterUniforms.uAmbientScale.value = clamp(
      1.0 - (weatherState.nightFactor || 0) * 0.74 - (weatherState.cloudDarkness || 0) * 0.16,
      0.18,
      1.0
    );
  }

  function applyTextures(newTextures) {
    if (newTextures?.waterNormal) {
      waterUniforms.uNormalMap.value = newTextures.waterNormal;
    }
  }

  function dispose() {
    scene.remove(waterMesh);
    waterGeo.dispose();
    waterMat.dispose();
    bedHeightTex.dispose();
  }

  return {
    mesh: waterMesh,
    state,
    updatePhysics,
    updateVisuals,
    syncAtmosphere,
    applyTextures,
    clearHydrolock,
    dispose,
  };
}
