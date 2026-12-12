import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CHECKPOINTS_SPEC, DEVICE, PERF_CAPS, WATER_SPEC, WORLD_SPEC } from './config.js';

function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function normalizeGeo(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) {
    const count = g.attributes.position.count;
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  for (const key of Object.keys(g.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv') {
      g.deleteAttribute(key);
    }
  }
  return g;
}

/**
 * Projects seamless radial UVs onto ruffled conifer bough cones so the alpha-tested
 * pine needle cluster card maps from dark inner apex (0.5, 0.5) to sunlit ragged tips.
 */
function applyRadialCanopyUVs(geo, maxRadius) {
  const pos = geo.attributes.position;
  const uv = new Float32Array(pos.count * 2);
  const invR = 0.48 / Math.max(0.1, maxRadius);
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vz = pos.getZ(i);
    uv[i * 2] = 0.5 + vx * invR;
    uv[i * 2 + 1] = 0.5 + vz * invR;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/**
 * Builds composite multi-part Pine tree geometries (trunk + 2-tier lower canopy + upper crown)
 * batched into 3 InstancedMeshes total across the entire valley.
 */
function createPineTreeGeometries() {
  // 1. Tapered bark trunk (bottom-center pivoted at y = 0, tiled bark UVs)
  const trunkGeo = new THREE.CylinderGeometry(0.14, 0.28, 3.6, 8, 1);
  trunkGeo.translate(0, 1.8, 0);
  const trunkUv = trunkGeo.attributes.uv;
  for (let i = 0; i < trunkUv.count; i++) {
    trunkUv.setXY(i, trunkUv.getX(i) * 2.0, trunkUv.getY(i) * 3.0);
  }

  // 2. Sculpted 2-tier lower/mid bough canopy with open skirts & radial needle-card UVs
  const tier1 = new THREE.ConeGeometry(2.35, 3.0, 9, 1, true);
  const tier2 = new THREE.ConeGeometry(1.88, 2.8, 9, 1, true);
  tier2.rotateY(0.38);

  [
    { g: tier1, r: 2.35, y: 3.45, idx: 0 },
    { g: tier2, r: 1.88, y: 5.15, idx: 1 },
  ].forEach(({ g, r, y, idx }) => {
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const ang = Math.atan2(vz, vx);
      const ruffle = 1.0 + 0.13 * Math.sin(ang * 4 + idx * 1.4);
      pos.setXYZ(i, vx * ruffle, vy, vz * ruffle);
    }
    applyRadialCanopyUVs(g, r * 1.13);
    g.translate(0, y, 0);
    g.computeVertexNormals();
  });

  const lowerCanopyGeo = mergeGeometries([normalizeGeo(tier1), normalizeGeo(tier2)], false);
  tier1.dispose();
  tier2.dispose();

  // 3. Upper pine spire crown with radial needle-card UVs
  const upperCanopyGeo = new THREE.ConeGeometry(1.32, 2.95, 8, 1, true);
  upperCanopyGeo.rotateY(0.72);
  applyRadialCanopyUVs(upperCanopyGeo, 1.32);
  upperCanopyGeo.translate(0, 6.95, 0);
  upperCanopyGeo.computeVertexNormals();

  return { trunkGeo, lowerCanopyGeo, upperCanopyGeo };
}

/**
 * Builds an angular, sharp-edged sculpted granite rock / outcrop geometry
 * using ridged 3D noise + planar cleavage displacement on an Icosahedron.
 */
function createAngularGraniteGeometry(detail = 2, flattenY = 0.72) {
  const geo = new THREE.IcosahedronGeometry(1.0, detail);
  const pos = geo.attributes.position;
  const uv = new Float32Array(pos.count * 2);

  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);

    // Multi-frequency ridged angular cleavage planes (sharp granite ledges & fractured faces)
    const r1 = 1.0 - Math.abs(Math.sin(vx * 2.4 + vz * 1.9 + vy * 1.3));
    const r2 = 1.0 - Math.abs(Math.cos(vx * 4.2 - vy * 3.5 + vz * 2.7));
    const strata = Math.sin(vy * 5.2 + vx * 1.4) * 0.08;
    const disp = 0.72 + r1 * 0.28 + r2 * 0.14 + strata;

    // Slight flat bottom cleavage so boulders & outcrops anchor firmly into terrain
    const yScale = vy < -0.25 ? flattenY * 0.78 : flattenY;
    const nx = vx * disp;
    const ny = vy * disp * yScale;
    const nz = vz * disp;
    pos.setXYZ(i, nx, ny, nz);

    // Tri-planar-like wrapped UVs for crisp high-relief granite PBR textures
    uv[i * 2] = (nx + nz) * 0.55 + 0.5;
    uv[i * 2 + 1] = ny * 0.75 + 0.5;
  }

  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a sharp multi-faceted 3D trail gravel pebble / riverbed cobble geometry.
 */
function createTrailStoneGeometry() {
  const geo = new THREE.IcosahedronGeometry(0.14, 1);
  const pos = geo.attributes.position;
  const uv = new Float32Array(pos.count * 2);

  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const ang = 0.8 + 0.26 * (1.0 - Math.abs(Math.sin(vx * 18.0 + vz * 13.0))) + 0.1 * Math.cos(vy * 21.0);
    const sy = vy < 0 ? 0.52 : 0.72;
    const nx = vx * ang * 1.15;
    const ny = vy * ang * sy;
    const nz = vz * ang * 0.92;
    pos.setXYZ(i, nx, ny, nz);
    uv[i * 2] = nx * 3.5 + 0.5;
    uv[i * 2 + 1] = nz * 3.5 + 0.5;
  }

  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds an organically curved, bark-ridged 3D limb / exposed tree root buttress geometry.
 * Pivoted at y = 0 (base) growing along +Y to y = 1.6m for easy placement as roots or fallen logs.
 */
function createRootLogGeometry() {
  const geo = new THREE.CylinderGeometry(0.085, 0.22, 1.85, 7, 5);
  geo.translate(0, 0.925, 0);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;

  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const t = vy / 1.85;
    const bendX = Math.sin(t * Math.PI * 1.15) * 0.18;
    const bendZ = Math.cos(t * Math.PI * 0.9) * 0.08 - 0.08;
    const ridge = 1.0 + 0.14 * Math.sin(Math.atan2(vz, vx) * 4.0 + t * 5.0);
    pos.setXYZ(i, vx * ridge + bendX, vy, vz * ridge + bendZ);
    uv.setXY(i, uv.getX(i) * 1.5, uv.getY(i) * 2.5);
  }

  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a 3D volumetric multi-blade curved & cupped grass/fern tuft cluster
 * with dark AO vertex-color roots (0.34) transitioning to bright sun-catching tips (1.14).
 */
function createGrassTuftGeometry() {
  const positions = [];
  const normals = [];
  const colors = [];
  const indices = [];

  const bladeSpecs = [
    { angle: 0.0, lean: 0.42, height: 0.54, width: 0.125, arch: 0.24 },
    { angle: 2.09, lean: 0.36, height: 0.48, width: 0.115, arch: 0.21 },
    { angle: 4.18, lean: 0.46, height: 0.58, width: 0.13, arch: 0.26 },
    { angle: 1.05, lean: 0.52, height: 0.38, width: 0.105, arch: 0.28 },
    { angle: 3.14, lean: 0.32, height: 0.44, width: 0.11, arch: 0.19 },
  ];

  const segs = 4;
  let vertOffset = 0;

  for (let b = 0; b < bladeSpecs.length; b++) {
    const spec = bladeSpecs[b];
    const cosA = Math.cos(spec.angle);
    const sinA = Math.sin(spec.angle);

    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const w = spec.width * (1.0 - t * 0.86);
      const y = spec.height * (t - 0.16 * t * t);
      const out = spec.arch * t * t + spec.lean * t * 0.26;
      const cup = (1.0 - t * 0.7) * 0.024; // Subtle 3D V-cup cross-section for catching side light

      // AO gradient: dark earthy base -> warm sunlit tips
      const ao = 0.34 + 0.8 * Math.pow(t, 0.85);
      const rCol = ao * (0.92 + 0.14 * t);
      const gCol = ao * (0.98 + 0.08 * t);
      const bCol = ao * (0.86 + 0.04 * t);

      // 3 vertices across blade width (left edge, cupped center spine, right edge)
      const localPts = [
        [-w * 0.5, y, out + cup],
        [0, y, out - cup * 0.6],
        [w * 0.5, y, out + cup],
      ];
      const localNorms = [
        [-0.35, 0.42, 0.84],
        [0, 0.55, 0.83],
        [0.35, 0.42, 0.84],
      ];

      for (let k = 0; k < 3; k++) {
        const lx = localPts[k][0];
        const ly = localPts[k][1];
        const lz = localPts[k][2];
        const rx = lx * cosA - lz * sinA;
        const rz = lx * sinA + lz * cosA;
        positions.push(rx, ly, rz);

        const lnx = localNorms[k][0];
        const lny = localNorms[k][1];
        const lnz = localNorms[k][2];
        normals.push(lnx * cosA - lnz * sinA, lny, lnx * sinA + lnz * cosA);
        colors.push(rCol, gCol, bCol);
      }

      if (s < segs) {
        const row0 = vertOffset + s * 3;
        const row1 = row0 + 3;
        // Left half quad
        indices.push(row0, row0 + 1, row1);
        indices.push(row0 + 1, row1 + 1, row1);
        // Right half quad
        indices.push(row0 + 1, row0 + 2, row1 + 1);
        indices.push(row0 + 2, row1 + 2, row1 + 1);
      }
    }

    vertOffset += (segs + 1) * 3;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a continuous distant mountain amphitheater ring (1 single draw call)
 * encircling the 240m valley so golden-hour fog blends seamlessly into alpine ridges.
 */
function createHorizonMountainRing() {
  const radialSegs = 72;
  const innerR = 132;
  const outerR = 310;
  const rng = createRng(77123);

  const positions = [];
  const colors = [];
  const indices = [];

  const ridgeHeights = [];
  for (let i = 0; i < radialSegs; i++) {
    const a = (i / radialSegs) * Math.PI * 2;
    const h =
      26 +
      Math.sin(a * 3.0 + 0.6) * 14 +
      Math.cos(a * 7.0 - 0.9) * 9 +
      Math.sin(a * 13.0) * 5 +
      rng() * 7;
    ridgeHeights.push(Math.max(16, h));
  }

  const colLow = new THREE.Color(0x5f5546);
  const colPeak = new THREE.Color(0x8c7762);
  const tmpCol = new THREE.Color();

  // 3 concentric rings: inner skirt (-4m), dramatic peak ridge (16-58m), outer drop (-6m)
  const rings = [
    { r: innerR, hScale: 0, baseH: -3.5 },
    { r: (innerR + outerR) * 0.48, hScale: 1.0, baseH: 0 },
    { r: outerR, hScale: 0.25, baseH: -6.0 },
  ];

  for (let rIdx = 0; rIdx < rings.length; rIdx++) {
    const ring = rings[rIdx];
    for (let i = 0; i < radialSegs; i++) {
      const a = (i / radialSegs) * Math.PI * 2;
      const rad = ring.r + (rIdx === 1 ? Math.sin(a * 5) * 16 : 0);
      const y = ring.baseH + ridgeHeights[i] * ring.hScale;
      positions.push(Math.cos(a) * rad, y, Math.sin(a) * rad);

      tmpCol.copy(colLow).lerp(colPeak, Math.min(1, Math.max(0, y / 46)));
      colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
    }
  }

  for (let rIdx = 0; rIdx < rings.length - 1; rIdx++) {
    for (let i = 0; i < radialSegs; i++) {
      const next = (i + 1) % radialSegs;
      const a = rIdx * radialSegs + i;
      const b = rIdx * radialSegs + next;
      const c = (rIdx + 1) * radialSegs + i;
      const d = (rIdx + 1) * radialSegs + next;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Phase 3 Multi-Biome Trail World:
 *  - Golden-Hour physical Sky, PMREM IBL & truck-following DirectionalLight shadows
 *  - 5 Expedition Checkpoint Gates + distance / progression / recovery tracking
 *  - Instanced Pine Trees, Granite Boulders & Grass Tufts (ultra-low draw calls)
 *  - Static trailside tree/rock Cannon-es colliders + world.winchAnchors array (Phase 4 ready)
 *  - Distant horizon mountain ring & seamless golden-hour fog
 */
export function createWorld(scene, renderer, textures, physics, terrain) {
  const disposables = [];
  const sunDirection = new THREE.Vector3();

  // ---------------------------------------------------------------------------
  // 1. Golden-Hour Physical Sky & PMREM IBL Reflections
  // ---------------------------------------------------------------------------
  const sky = new Sky();
  sky.scale.setScalar(1400);
  scene.add(sky);

  const skyUniforms = sky.material.uniforms;
  skyUniforms.turbidity.value = 7.2;
  skyUniforms.rayleigh.value = 2.55;
  skyUniforms.mieCoefficient.value = 0.0058;
  skyUniforms.mieDirectionalG.value = 0.84;

  const phi = THREE.MathUtils.degToRad(90 - WORLD_SPEC.sunElevationDeg);
  const theta = THREE.MathUtils.degToRad(WORLD_SPEC.sunAzimuthDeg);
  sunDirection.setFromSphericalCoords(1, phi, theta).normalize();
  skyUniforms.sunPosition.value.copy(sunDirection);

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = WORLD_SPEC.toneMappingExposure;

  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  const skyScene = new THREE.Scene();
  const envSky = new Sky();
  envSky.scale.setScalar(100);
  envSky.material.uniforms.turbidity.value = 7.2;
  envSky.material.uniforms.rayleigh.value = 2.55;
  envSky.material.uniforms.mieCoefficient.value = 0.0058;
  envSky.material.uniforms.mieDirectionalG.value = 0.84;
  envSky.material.uniforms.sunPosition.value.copy(sunDirection);
  skyScene.add(envSky);

  const bounceGeo = new THREE.PlaneGeometry(200, 200);
  bounceGeo.rotateX(-Math.PI / 2);
  const bounceMat = new THREE.MeshBasicMaterial({ color: 0x5c523c });
  const bounceFloor = new THREE.Mesh(bounceGeo, bounceMat);
  bounceFloor.position.y = -2;
  skyScene.add(bounceFloor);

  const envRT = pmremGenerator.fromScene(skyScene, 0.03);
  scene.environment = envRT.texture;
  scene.environmentIntensity = WORLD_SPEC.environmentIntensity;

  bounceGeo.dispose();
  bounceMat.dispose();
  envSky.geometry.dispose();
  envSky.material.dispose();
  pmremGenerator.dispose();

  scene.fog = new THREE.FogExp2(WORLD_SPEC.fogColor, WORLD_SPEC.fogDensity);

  // ---------------------------------------------------------------------------
  // 2. High-Contrast Sculpting Golden-Hour Sun Rig (Low 19-deg Sun vs Deep Shadows)
  // ---------------------------------------------------------------------------
  const sunLight = new THREE.DirectionalLight(0xffdfb0, 3.5);
  sunLight.castShadow = !DEVICE.isSoftwareGl;
  let currentShadowSize = DEVICE.shadowMapSize;
  sunLight.shadow.mapSize.set(currentShadowSize, currentShadowSize);
  const d = DEVICE.shadowFrustumHalfSize;
  sunLight.shadow.camera.left = -d;
  sunLight.shadow.camera.right = d;
  sunLight.shadow.camera.top = d;
  sunLight.shadow.camera.bottom = -d;
  sunLight.shadow.camera.near = 2;
  sunLight.shadow.camera.far = 125;
  sunLight.shadow.bias = -0.0003;
  sunLight.shadow.normalBias = 0.03;
  sunLight.shadow.radius = 2.5;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Lowered HemisphereLight fill so shadows stay rich, dimensional, and grounded
  const hemiLight = new THREE.HemisphereLight(0x8cb3d9, 0x4e3e2d, 0.38);
  scene.add(hemiLight);

  // Subtle cool sky rim bounce (non-shadow-washing)
  const fillLight = new THREE.DirectionalLight(0x9ab8d8, 0.14);
  fillLight.position.set(-sunDirection.x * 32, 16, -sunDirection.z * 32);
  scene.add(fillLight);

  const sunOffset = sunDirection.clone().multiplyScalar(52);

  function updateSunFollow(targetPos) {
    const ty = targetPos.y ?? 0;
    sunLight.target.position.set(targetPos.x, ty, targetPos.z);
    sunLight.position.set(
      targetPos.x + sunOffset.x,
      ty + sunOffset.y,
      targetPos.z + sunOffset.z
    );
    sunLight.target.updateMatrixWorld();
  }
  updateSunFollow({ x: 0, y: 0, z: 82 });

  // ---------------------------------------------------------------------------
  // 3. Distant Horizon Mountain Ring & Outer Valley Skirt (2 draw calls total)
  // ---------------------------------------------------------------------------
  const mountainGeo = createHorizonMountainRing();
  const mountainMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.96,
    metalness: 0.02,
    flatShading: true,
  });
  const mountainRing = new THREE.Mesh(mountainGeo, mountainMat);
  scene.add(mountainRing);
  disposables.push(mountainGeo, mountainMat);

  const outerSkirtGeo = new THREE.RingGeometry(118, 380, 48, 1);
  outerSkirtGeo.rotateX(-Math.PI / 2);
  const outerSkirtMat = new THREE.MeshStandardMaterial({
    color: 0x6b6047,
    roughness: 0.97,
    metalness: 0.0,
  });
  const outerSkirt = new THREE.Mesh(outerSkirtGeo, outerSkirtMat);
  outerSkirt.position.y = -3.2;
  scene.add(outerSkirt);
  disposables.push(outerSkirtGeo, outerSkirtMat);

  // ---------------------------------------------------------------------------
  // 4. 5 Trail Checkpoint Gates (CP 1 -> CP 5)
  // ---------------------------------------------------------------------------
  const postMat = new THREE.MeshStandardMaterial({
    color: 0x3b352c,
    roughness: 0.88,
    metalness: 0.12,
  });
  const crossBeamMat = new THREE.MeshStandardMaterial({
    color: 0x262928,
    roughness: 0.72,
    metalness: 0.35,
  });
  const cpPostGeo = new THREE.CylinderGeometry(0.11, 0.13, 4.4, 8);
  const cpBeamGeo = new THREE.BoxGeometry(6.8, 0.22, 0.18);
  const cpBeaconGeo = new THREE.BoxGeometry(0.46, 0.32, 0.24);
  disposables.push(postMat, crossBeamMat, cpPostGeo, cpBeamGeo, cpBeaconGeo);

  const checkpoints = CHECKPOINTS_SPEC.map((spec, idx) => {
    const gy = terrain.getTerrainHeight(spec.x, spec.z);
    const gateGroup = new THREE.Group();
    gateGroup.position.set(spec.x, gy, spec.z);
    gateGroup.rotation.y = spec.yaw;

    const gateHalfW = 3.25;
    [-gateHalfW, gateHalfW].forEach((px) => {
      const post = new THREE.Mesh(cpPostGeo, postMat);
      post.position.set(px, 1.9, 0);
      post.castShadow = !DEVICE.isMobile;
      post.receiveShadow = true;
      gateGroup.add(post);
    });

    const beam = new THREE.Mesh(cpBeamGeo, crossBeamMat);
    beam.position.set(0, 3.95, 0);
    gateGroup.add(beam);

    // Dual status beacons on gate shoulders (amber = active target, emerald = passed, muted = upcoming)
    const beaconMat = new THREE.MeshStandardMaterial({
      color: idx === 0 ? 0x22c55e : idx === 1 ? 0xf59e0b : 0x57534e,
      emissive: idx === 0 ? 0x16a34a : idx === 1 ? 0xd97706 : 0x1c1917,
      emissiveIntensity: idx <= 1 ? 1.4 : 0.2,
      roughness: 0.35,
    });
    disposables.push(beaconMat);

    [-gateHalfW, gateHalfW].forEach((px) => {
      const beacon = new THREE.Mesh(cpBeaconGeo, beaconMat);
      beacon.position.set(px, 4.12, 0);
      gateGroup.add(beacon);
    });

    // Trailhead CP 1 spawns directly behind the gate so player passes through into the trail;
    // CP 1 starts already unlocked as the active recovery anchor.
    scene.add(gateGroup);

    return {
      ...spec,
      groundY: gy,
      passed: idx === 0,
      beaconMat,
      gateGroup,
    };
  });

  let lastPassedIndex = 0; // CP 1 unlocked at start
  let nextTargetIndex = 1; // Aiming for CP 2 (Boggy Basin)

  const checkpointState = {
    currentNumber: 1,
    totalCount: checkpoints.length,
    currentName: checkpoints[0].name,
    nextNumber: 2,
    nextName: checkpoints[1].name,
    nextDistanceM: 0,
    completed: false,
  };

  function refreshCheckpointBeacons() {
    for (let i = 0; i < checkpoints.length; i++) {
      const cp = checkpoints[i];
      if (cp.passed) {
        cp.beaconMat.color.setHex(0x22c55e);
        cp.beaconMat.emissive.setHex(0x16a34a);
        cp.beaconMat.emissiveIntensity = 1.25;
      } else if (i === nextTargetIndex) {
        cp.beaconMat.color.setHex(0xf59e0b);
        cp.beaconMat.emissive.setHex(0xd97706);
        cp.beaconMat.emissiveIntensity = 1.9;
      } else {
        cp.beaconMat.color.setHex(0x57534e);
        cp.beaconMat.emissive.setHex(0x1c1917);
        cp.beaconMat.emissiveIntensity = 0.2;
      }
    }
  }

  function updateCheckpoints(vehiclePos) {
    if (nextTargetIndex < checkpoints.length) {
      const target = checkpoints[nextTargetIndex];
      const dist = Math.hypot(vehiclePos.x - target.x, vehiclePos.z - target.z);
      checkpointState.nextDistanceM = Math.round(dist);

      if (dist <= target.triggerRadius) {
        target.passed = true;
        lastPassedIndex = nextTargetIndex;
        nextTargetIndex++;
        refreshCheckpointBeacons();
      }
    }

    const activeCp = checkpoints[lastPassedIndex];
    checkpointState.currentNumber = activeCp.id;
    checkpointState.currentName = activeCp.name;

    if (nextTargetIndex < checkpoints.length) {
      const nxt = checkpoints[nextTargetIndex];
      checkpointState.nextNumber = nxt.id;
      checkpointState.nextName = nxt.name;
      checkpointState.nextDistanceM = Math.round(
        Math.hypot(vehiclePos.x - nxt.x, vehiclePos.z - nxt.z)
      );
      checkpointState.completed = false;
    } else {
      checkpointState.nextNumber = checkpoints.length;
      checkpointState.nextName = 'Trail Complete';
      checkpointState.nextDistanceM = 0;
      checkpointState.completed = true;
    }

    return checkpointState;
  }

  function getRecoveryPoint() {
    const cp = checkpoints[lastPassedIndex];
    return {
      x: cp.x,
      y: cp.groundY,
      z: cp.z,
      yaw: cp.yaw,
      name: cp.name,
      id: cp.id,
    };
  }

  // ---------------------------------------------------------------------------
  // 5. Instanced Forest Trees, Granite Boulders, Grass Tufts & Phase 4 Winch Anchors
  //    Total foliage + boulder draw calls = 5 (well under Desktop <150 / Mobile <80 caps)
  // ---------------------------------------------------------------------------
  const rng = createRng(902107);
  const winchAnchors = []; // { position: THREE.Vector3, type: 'tree' | 'rock' }
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();

  // (A) Instanced Composite Pine Trees (3 InstancedMeshes: Trunk + Lower/Mid Canopy + Upper Crown)
  const treeTarget = PERF_CAPS.treeCount;
  const pineGeos = createPineTreeGeometries();
  const trunkMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.bark?.map || null,
    normalMap: textures.bark?.normalMap || null,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughnessMap: textures.bark?.roughnessMap || null,
    roughness: 0.94,
    metalness: 0.02,
  });
  const lowerFoliageMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.foliageCard?.map || null,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    roughness: 0.86,
    metalness: 0.01,
  });
  const upperFoliageMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.foliageCard?.map || null,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    roughness: 0.84,
    metalness: 0.01,
  });
  disposables.push(
    pineGeos.trunkGeo,
    pineGeos.lowerCanopyGeo,
    pineGeos.upperCanopyGeo,
    trunkMat,
    lowerFoliageMat,
    upperFoliageMat
  );

  const treePlacements = [];
  let attempts = 0;
  while (treePlacements.length < treeTarget && attempts < treeTarget * 18) {
    attempts++;
    const tx = (rng() - 0.5) * 222;
    const tz = (rng() - 0.5) * 222;

    const gy = terrain.getTerrainHeight(tx, tz);
    // Never place trees inside the river channel or on ultra-steep granite cliffs
    if (gy < WATER_SPEC.waterLevel + 0.45) continue;
    if (gy > 18.0) continue;

    const trailInfo = terrain.queryTrailDistance(tx, tz);
    // Keep drivable trail corridor & spawn plateau completely clear
    if (trailInfo.dist < trailInfo.halfWidth + 3.2) continue;
    if (Math.hypot(tx, tz - 82) < 13.5) continue;
    if (Math.hypot(tx - 10, tz + 98) < 12.0) continue;

    // Maintain natural spacing between neighboring trunks
    let tooClose = false;
    for (let k = 0; k < treePlacements.length; k++) {
      const other = treePlacements[k];
      if ((tx - other.x) ** 2 + (tz - other.z) ** 2 < 24) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const scale = 0.78 + rng() * 0.54;
    treePlacements.push({
      x: tx,
      y: gy,
      z: tz,
      scale,
      rotY: rng() * Math.PI * 2,
      leanX: (rng() - 0.5) * 0.08,
      leanZ: (rng() - 0.5) * 0.08,
      trailDist: trailInfo.dist,
    });
  }

  const actualTreeCount = treePlacements.length;
  const trunkInst = new THREE.InstancedMesh(pineGeos.trunkGeo, trunkMat, actualTreeCount);
  const lowerCanopyInst = new THREE.InstancedMesh(
    pineGeos.lowerCanopyGeo,
    lowerFoliageMat,
    actualTreeCount
  );
  const upperCanopyInst = new THREE.InstancedMesh(
    pineGeos.upperCanopyGeo,
    upperFoliageMat,
    actualTreeCount
  );

  const castFoliageShadows = !DEVICE.isMobile && !DEVICE.isSoftwareGl;
  trunkInst.castShadow = castFoliageShadows;
  trunkInst.receiveShadow = true;
  lowerCanopyInst.castShadow = castFoliageShadows;
  lowerCanopyInst.receiveShadow = true;
  upperCanopyInst.castShadow = castFoliageShadows;
  upperCanopyInst.receiveShadow = true;

  // Brighter natural tint multipliers so alpha-tested veined foliage card preserves sunlit tips & inner AO
  const pinePalette = [0xb8c7a6, 0xc4d1ae, 0xa8ba9a, 0xcad3b0, 0xb5c2a0];

  for (let i = 0; i < actualTreeCount; i++) {
    const t = treePlacements[i];
    dummy.position.set(t.x, t.y - 0.22, t.z);
    dummy.rotation.set(t.leanX, t.rotY, t.leanZ);
    dummy.scale.set(t.scale, t.scale * (0.94 + rng() * 0.18), t.scale);
    dummy.updateMatrix();

    trunkInst.setMatrixAt(i, dummy.matrix);
    lowerCanopyInst.setMatrixAt(i, dummy.matrix);
    upperCanopyInst.setMatrixAt(i, dummy.matrix);

    const hex = pinePalette[Math.floor(rng() * pinePalette.length)];
    tint.setHex(hex).offsetHSL((rng() - 0.5) * 0.03, (rng() - 0.5) * 0.06, (rng() - 0.5) * 0.05);
    lowerCanopyInst.setColorAt(i, tint);
    tint.offsetHSL(0, 0.02, 0.06);
    upperCanopyInst.setColorAt(i, tint);

    // Register static trunk collider & Phase 4 winchAnchor for sturdy trailside trees (within 25m)
    if (t.trailDist <= 25.0) {
      const trunkR = 0.26 * t.scale;
      physics.addStaticCylinder({
        radiusTop: trunkR * 0.72,
        radiusBottom: trunkR,
        height: 4.2 * t.scale,
        x: t.x,
        y: t.y + 1.8 * t.scale,
        z: t.z,
      });
      winchAnchors.push({
        position: new THREE.Vector3(t.x, t.y + 1.15, t.z),
        type: 'tree',
      });
    }
  }

  trunkInst.instanceMatrix.needsUpdate = true;
  lowerCanopyInst.instanceMatrix.needsUpdate = true;
  upperCanopyInst.instanceMatrix.needsUpdate = true;
  if (lowerCanopyInst.instanceColor) lowerCanopyInst.instanceColor.needsUpdate = true;
  if (upperCanopyInst.instanceColor) upperCanopyInst.instanceColor.needsUpdate = true;
  trunkInst.computeBoundingSphere();
  lowerCanopyInst.computeBoundingSphere();
  upperCanopyInst.computeBoundingSphere();
  scene.add(trunkInst, lowerCanopyInst, upperCanopyInst);

  // (B) Sculpted Angular Granite Boulders & Billy Goat Ridge Ledge Outcrops (2 draw calls)
  const boulderTarget = PERF_CAPS.boulderCount;
  const boulderGeo = createAngularGraniteGeometry(2, 0.72);
  const boulderMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.rock.map,
    normalMap: textures.rock.normalMap,
    normalScale: new THREE.Vector2(2.2, 2.2),
    roughnessMap: textures.rock.roughnessMap,
    roughness: 0.9,
    metalness: 0.05,
    flatShading: true,
  });
  disposables.push(boulderGeo, boulderMat);

  const boulderPlacements = [];
  attempts = 0;
  while (boulderPlacements.length < boulderTarget && attempts < boulderTarget * 14) {
    attempts++;
    const bx = (rng() - 0.5) * 218;
    const bz = (rng() - 0.5) * 218;
    const gy = terrain.getTerrainHeight(bx, bz);
    const trailInfo = terrain.queryTrailDistance(bx, bz);

    // Keep main trail driving lane open, allow riverbank rocks and ridge outcrops alongside
    if (trailInfo.dist < trailInfo.halfWidth + 1.8) continue;
    if (Math.hypot(bx, bz - 82) < 12.0) continue;

    const sx = 0.75 + rng() * 1.85;
    const sy = 0.58 + rng() * 1.3;
    const sz = 0.75 + rng() * 1.8;

    boulderPlacements.push({
      x: bx,
      y: gy,
      z: bz,
      sx,
      sy,
      sz,
      rotX: (rng() - 0.5) * 0.4,
      rotY: rng() * Math.PI * 2,
      rotZ: (rng() - 0.5) * 0.4,
      trailDist: trailInfo.dist,
    });
  }

  const actualBoulderCount = boulderPlacements.length;
  const boulderInst = new THREE.InstancedMesh(boulderGeo, boulderMat, actualBoulderCount);
  boulderInst.castShadow = castFoliageShadows;
  boulderInst.receiveShadow = true;

  const granitePalette = [0x8b867d, 0x7d766d, 0x9b8e7b, 0x6f6c66, 0xa29078];
  for (let i = 0; i < actualBoulderCount; i++) {
    const b = boulderPlacements[i];
    dummy.position.set(b.x, b.y + b.sy * 0.24, b.z);
    dummy.rotation.set(b.rotX, b.rotY, b.rotZ);
    dummy.scale.set(b.sx, b.sy, b.sz);
    dummy.updateMatrix();
    boulderInst.setMatrixAt(i, dummy.matrix);

    const hex = granitePalette[Math.floor(rng() * granitePalette.length)];
    tint.setHex(hex).offsetHSL((rng() - 0.5) * 0.02, (rng() - 0.5) * 0.05, (rng() - 0.5) * 0.06);
    boulderInst.setColorAt(i, tint);

    // Register static sphere collider & Phase 4 winchAnchor for sturdy trailside rocks
    if (b.trailDist <= 25.0 && Math.max(b.sx, b.sz) >= 1.15) {
      const colRadius = ((b.sx + b.sy + b.sz) / 3) * 0.74;
      physics.addStaticSphere({
        radius: colRadius,
        x: b.x,
        y: b.y + b.sy * 0.24,
        z: b.z,
      });
      winchAnchors.push({
        position: new THREE.Vector3(b.x, b.y + b.sy * 0.55, b.z),
        type: 'rock',
      });
    }
  }
  boulderInst.instanceMatrix.needsUpdate = true;
  if (boulderInst.instanceColor) boulderInst.instanceColor.needsUpdate = true;
  boulderInst.computeBoundingSphere();
  scene.add(boulderInst);

  // (B2) Dedicated Sharp Stepped Granite Ridge Outcrops along Billy Goat Granite Ridge & Canyon Walls (1 DC)
  const outcropGeo = createAngularGraniteGeometry(2, 0.52);
  disposables.push(outcropGeo);
  const outcropPlacements = [];
  const outcropTarget = PERF_CAPS.outcropCount;
  const _slopeNorm = new THREE.Vector3();
  const _upAxis = new THREE.Vector3(0, 1, 0);
  const _alignQuat = new THREE.Quaternion();
  const _yawQuat = new THREE.Quaternion();
  attempts = 0;

  while (outcropPlacements.length < outcropTarget && attempts < outcropTarget * 18) {
    attempts++;
    // Bias heavily toward Billy Goat Granite Ridge (z = -34..-96) & rocky escarpments
    const onRidge = rng() < 0.75;
    const ox = onRidge ? -8 + rng() * 64 : (rng() - 0.5) * 190;
    const oz = onRidge ? -96 + rng() * 62 : -22 + (rng() - 0.5) * 90;
    const gy = terrain.getTerrainHeight(ox, oz);
    if (gy < 1.2 && onRidge) continue;
    const trailInfo = terrain.queryTrailDistance(ox, oz);
    if (trailInfo.dist < trailInfo.halfWidth + 0.85 || trailInfo.dist > trailInfo.halfWidth + 16.0) continue;

    outcropPlacements.push({
      x: ox,
      y: gy,
      z: oz,
      sx: 1.45 + rng() * 2.4,
      sy: 0.72 + rng() * 1.45,
      sz: 1.15 + rng() * 2.1,
      rotY: rng() * Math.PI * 2,
    });
  }

  const outcropInst = new THREE.InstancedMesh(outcropGeo, boulderMat, outcropPlacements.length);
  outcropInst.name = 'World_GraniteOutcrops3D';
  outcropInst.castShadow = castFoliageShadows;
  outcropInst.receiveShadow = true;
  for (let i = 0; i < outcropPlacements.length; i++) {
    const o = outcropPlacements[i];
    terrain.getTerrainNormal(o.x, o.z, _slopeNorm);
    _alignQuat.setFromUnitVectors(_upAxis, _slopeNorm);
    _yawQuat.setFromAxisAngle(_upAxis, o.rotY);
    dummy.position.set(o.x, o.y + o.sy * 0.14, o.z);
    dummy.quaternion.copy(_alignQuat).multiply(_yawQuat);
    dummy.scale.set(o.sx, o.sy, o.sz);
    dummy.updateMatrix();
    outcropInst.setMatrixAt(i, dummy.matrix);

    const hex = granitePalette[Math.floor(rng() * granitePalette.length)];
    tint.setHex(hex).offsetHSL((rng() - 0.5) * 0.02, -0.02, (rng() - 0.5) * 0.08);
    outcropInst.setColorAt(i, tint);
  }
  outcropInst.instanceMatrix.needsUpdate = true;
  if (outcropInst.instanceColor) outcropInst.instanceColor.needsUpdate = true;
  outcropInst.computeBoundingSphere();
  scene.add(outcropInst);

  // (C) Real 3D Trail Gravel, Pebbles & Submerged Riverbed Cobble Stones (1 single InstancedMesh)
  const stoneMaxCount = PERF_CAPS.stoneCount;
  const stoneGeo = createTrailStoneGeometry();
  const stoneMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.rock.map,
    normalMap: textures.rock.normalMap,
    normalScale: new THREE.Vector2(1.9, 1.9),
    roughnessMap: textures.rock.roughnessMap,
    roughness: 0.86,
    metalness: 0.04,
    flatShading: true,
  });
  disposables.push(stoneGeo, stoneMat);

  const stonePlacements = [];
  attempts = 0;
  while (stonePlacements.length < stoneMaxCount && attempts < stoneMaxCount * 9) {
    attempts++;
    const pick = rng();
    let sx, sz;

    if (pick < 0.58) {
      // Cluster densely along trail dirt shoulders, Boggy Basin edges & Billy Goat Granite Ridge
      const zBias = -100 + rng() * 194;
      const approxX = zBias > 15 ? -10 + (rng() - 0.5) * 32 : 12 + (rng() - 0.5) * 58;
      sx = approxX;
      sz = zBias;
      const tInfo = terrain.queryTrailDistance(sx, sz);
      if (tInfo.dist < tInfo.halfWidth * 0.32 || tInfo.dist > tInfo.halfWidth + 7.5) continue;
    } else if (pick < 0.82) {
      // Submerged riverbed & shoreline cobble stones across Munja River
      sx = -76 + rng() * 152;
      sz = terrain.getRiverCenterZ(sx) + (rng() - 0.5) * 24;
    } else {
      // Scattered highland gravel & rocks
      sx = (rng() - 0.5) * 204;
      sz = (rng() - 0.5) * 204;
    }

    const gy = terrain.getTerrainHeight(sx, sz);
    const isSubmerged = gy < WATER_SPEC.waterLevel + 0.15;
    const scale = isSubmerged ? 0.85 + rng() * 1.45 : 0.48 + rng() * 1.35;

    stonePlacements.push({
      x: sx,
      y: gy,
      z: sz,
      scaleX: scale * (0.82 + rng() * 0.45),
      scaleY: scale * (0.55 + rng() * 0.48),
      scaleZ: scale * (0.82 + rng() * 0.45),
      rotY: rng() * Math.PI * 2,
      isSubmerged,
    });
  }

  const stoneInst = new THREE.InstancedMesh(stoneGeo, stoneMat, stonePlacements.length);
  stoneInst.name = 'World_TrailCobbles3D';
  stoneInst.castShadow = castFoliageShadows;
  stoneInst.receiveShadow = true;

  const stonePalette = [0x9a8872, 0x7e786f, 0xa89276, 0x67635d, 0x8b7d69, 0x5c5852];
  for (let i = 0; i < stonePlacements.length; i++) {
    const s = stonePlacements[i];
    terrain.getTerrainNormal(s.x, s.z, _slopeNorm);
    _alignQuat.setFromUnitVectors(_upAxis, _slopeNorm);
    _yawQuat.setFromAxisAngle(_upAxis, s.rotY);

    // Half-buried into terrain so stones never appear floating
    dummy.position.set(s.x, s.y + s.scaleY * 0.025, s.z);
    dummy.quaternion.copy(_alignQuat).multiply(_yawQuat);
    dummy.scale.set(s.scaleX, s.scaleY, s.scaleZ);
    dummy.updateMatrix();
    stoneInst.setMatrixAt(i, dummy.matrix);

    const hex = stonePalette[Math.floor(rng() * stonePalette.length)];
    tint.setHex(hex).offsetHSL((rng() - 0.5) * 0.02, (rng() - 0.5) * 0.06, s.isSubmerged ? -0.14 : (rng() - 0.5) * 0.08);
    stoneInst.setColorAt(i, tint);
  }
  stoneInst.instanceMatrix.needsUpdate = true;
  if (stoneInst.instanceColor) stoneInst.instanceColor.needsUpdate = true;
  stoneInst.computeBoundingSphere();
  scene.add(stoneInst);

  // (D) 3D Fallen Logs & Exposed Tree Root Buttresses (1 single InstancedMesh)
  const rootLogGeo = createRootLogGeometry();
  disposables.push(rootLogGeo);
  const rootLogMatrices = [];
  const rootLogColors = [];
  const rootMax = PERF_CAPS.rootLogCount;

  // Exposed flaring root buttresses around trailside pine tree bases
  for (let i = 0; i < treePlacements.length && rootLogMatrices.length < Math.floor(rootMax * 0.65); i++) {
    const t = treePlacements[i];
    if (t.trailDist > 26.0) continue;
    const rootsForTree = 2 + (i % 2);
    for (let r = 0; r < rootsForTree && rootLogMatrices.length < Math.floor(rootMax * 0.65); r++) {
      const ang = t.rotY + (r / rootsForTree) * Math.PI * 2 + (rng() - 0.5) * 0.5;
      dummy.position.set(t.x + Math.cos(ang) * 0.14 * t.scale, t.y + 0.18 * t.scale, t.z + Math.sin(ang) * 0.14 * t.scale);
      dummy.rotation.set(0, -ang + Math.PI * 0.5, 0);
      dummy.rotateX(1.18 + rng() * 0.18); // Flare cleanly downward into terrain
      const rs = (0.58 + rng() * 0.34) * t.scale;
      dummy.scale.set(rs * 0.72, rs * 0.85, rs * 0.72);
      dummy.updateMatrix();
      rootLogMatrices.push(dummy.matrix.clone());
      rootLogColors.push(new THREE.Color(0x6e5a46).offsetHSL(0, 0, (rng() - 0.5) * 0.08));
    }
  }

  // Fallen bark-textured mossy logs along trail shoulders & bog banks
  attempts = 0;
  while (rootLogMatrices.length < rootMax && attempts < rootMax * 12) {
    attempts++;
    const lx = (rng() - 0.5) * 196;
    const lz = (rng() - 0.5) * 196;
    const gy = terrain.getTerrainHeight(lx, lz);
    if (gy < WATER_SPEC.waterLevel + 0.12 || gy > 11.5) continue;
    const tInfo = terrain.queryTrailDistance(lx, lz);
    if (tInfo.dist < tInfo.halfWidth + 1.2 || tInfo.dist > tInfo.halfWidth + 18.0) continue;

    terrain.getTerrainNormal(lx, lz, _slopeNorm);
    _alignQuat.setFromUnitVectors(_upAxis, _slopeNorm);
    _yawQuat.setFromAxisAngle(_upAxis, rng() * Math.PI * 2);
    dummy.position.set(lx, gy + 0.08, lz);
    dummy.quaternion.copy(_alignQuat).multiply(_yawQuat);
    dummy.rotateX(Math.PI * 0.49); // Resting horizontally on earth
    const ls = 0.85 + rng() * 1.15;
    dummy.scale.set(ls * 0.85, ls * 1.45, ls * 0.85);
    dummy.updateMatrix();
    rootLogMatrices.push(dummy.matrix.clone());
    rootLogColors.push(new THREE.Color(0x645440).offsetHSL(0.02, 0.04, (rng() - 0.5) * 0.08));
  }

  const rootLogInst = new THREE.InstancedMesh(rootLogGeo, trunkMat, rootLogMatrices.length);
  rootLogInst.name = 'World_RootsAndLogs3D';
  rootLogInst.castShadow = castFoliageShadows;
  rootLogInst.receiveShadow = true;
  for (let i = 0; i < rootLogMatrices.length; i++) {
    rootLogInst.setMatrixAt(i, rootLogMatrices[i]);
    rootLogInst.setColorAt(i, rootLogColors[i]);
  }
  rootLogInst.instanceMatrix.needsUpdate = true;
  if (rootLogInst.instanceColor) rootLogInst.instanceColor.needsUpdate = true;
  rootLogInst.computeBoundingSphere();
  scene.add(rootLogInst);

  // (E) 3D Volumetric Curved Multi-Blade Grass & Fern Clusters (1 DC, AO vertex colors + wind sway)
  const grassTarget = PERF_CAPS.grassTuftCount;
  const grassGeo = createGrassTuftGeometry();
  const grassUniforms = {
    uTime: { value: 0 },
  };
  const grassMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  grassMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = grassUniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nuniform float uTime;`)
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float grassTipFactor = smoothstep(0.05, 0.55, position.y);
        vec3 instOrigin = vec3(0.0);
        #ifdef USE_INSTANCING
          instOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        #endif
        float gust = sin(uTime * 1.85 + instOrigin.x * 0.28 + instOrigin.z * 0.22) * 0.055
                   + cos(uTime * 2.9 + instOrigin.z * 0.45) * 0.022;
        transformed.x += gust * grassTipFactor;
        transformed.z += gust * 0.55 * grassTipFactor;`
      );
  };
  grassMat.customProgramCacheKey = () => 'lowrange_grass_wind_ao_v1';
  disposables.push(grassGeo, grassMat);

  const grassPlacements = [];
  attempts = 0;
  while (grassPlacements.length < grassTarget && attempts < grassTarget * 10) {
    attempts++;
    const gx = (rng() - 0.5) * 212;
    const gz = (rng() - 0.5) * 212;
    const gy = terrain.getTerrainHeight(gx, gz);
    if (gy < WATER_SPEC.waterLevel + 0.25 || gy > 13.5) continue;

    const trailInfo = terrain.queryTrailDistance(gx, gz);
    if (trailInfo.dist < trailInfo.halfWidth * 0.82) continue;

    grassPlacements.push({
      x: gx,
      y: gy,
      z: gz,
      s: 0.72 + rng() * 0.92,
      rotY: rng() * Math.PI * 2,
    });
  }

  const actualGrassCount = grassPlacements.length;
  const grassInst = new THREE.InstancedMesh(grassGeo, grassMat, actualGrassCount);
  grassInst.name = 'World_VolumetricGrass3D';
  grassInst.receiveShadow = true;
  grassInst.castShadow = false;

  const grassPalette = [0x60703f, 0x727844, 0x526438, 0x827848, 0x626c3f];
  for (let i = 0; i < actualGrassCount; i++) {
    const g = grassPlacements[i];
    terrain.getTerrainNormal(g.x, g.z, _slopeNorm);
    _alignQuat.setFromUnitVectors(_upAxis, _slopeNorm);
    _yawQuat.setFromAxisAngle(_upAxis, g.rotY);
    dummy.position.set(g.x, g.y - 0.04, g.z);
    dummy.quaternion.copy(_alignQuat).multiply(_yawQuat);
    dummy.scale.set(g.s * 1.12, g.s, g.s * 1.12);
    dummy.updateMatrix();
    grassInst.setMatrixAt(i, dummy.matrix);

    const hex = grassPalette[Math.floor(rng() * grassPalette.length)];
    tint.setHex(hex).offsetHSL((rng() - 0.5) * 0.03, (rng() - 0.5) * 0.06, (rng() - 0.5) * 0.05);
    grassInst.setColorAt(i, tint);
  }
  grassInst.instanceMatrix.needsUpdate = true;
  if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
  grassInst.computeBoundingSphere();
  scene.add(grassInst);

  function setGraphicsTier(meta) {
    if (!meta) return;
    const isHighOrUltra = meta.tier === 'HIGH' || meta.tier === 'ULTRA';

    // Dynamically adjust 3D trail stone count & shadow casting per tier (zero geometry rebuild!)
    stoneInst.count = Math.min(stonePlacements.length, Math.max(0, meta.stoneCount ?? stonePlacements.length));
    stoneInst.castShadow = !DEVICE.isSoftwareGl && !DEVICE.isMobile && isHighOrUltra;

    // Dynamically scale volumetric grass density per tier
    const gMult = meta.grassMultiplier ?? 1.0;
    grassInst.count = Math.min(actualGrassCount, Math.max(40, Math.round(actualGrassCount * gMult)));

    // Dynamically update directional sun shadow map size (2048px HIGH/ULTRA vs 1024px AUTO/LOW)
    const desiredShadow = meta.shadowMapSize ?? DEVICE.shadowMapSize;
    if (desiredShadow !== currentShadowSize && sunLight.castShadow) {
      currentShadowSize = desiredShadow;
      sunLight.shadow.mapSize.set(currentShadowSize, currentShadowSize);
      if (sunLight.shadow.map) {
        sunLight.shadow.map.dispose();
        sunLight.shadow.map = null;
      }
      sunLight.shadow.needsUpdate = true;
    }
  }

  function update(dt) {
    grassUniforms.uTime.value += dt;
  }

  function applyTextures(newTextures) {
    if (!newTextures) return;
    if (newTextures.rock) {
      boulderMat.map = newTextures.rock.map;
      boulderMat.normalMap = newTextures.rock.normalMap;
      boulderMat.roughnessMap = newTextures.rock.roughnessMap;
      boulderMat.needsUpdate = true;

      stoneMat.map = newTextures.rock.map;
      stoneMat.normalMap = newTextures.rock.normalMap;
      stoneMat.roughnessMap = newTextures.rock.roughnessMap;
      stoneMat.needsUpdate = true;
    }
    if (newTextures.bark) {
      trunkMat.map = newTextures.bark.map;
      trunkMat.normalMap = newTextures.bark.normalMap;
      trunkMat.roughnessMap = newTextures.bark.roughnessMap;
      trunkMat.needsUpdate = true;
    }
    if (newTextures.foliageCard) {
      lowerFoliageMat.map = newTextures.foliageCard.map;
      lowerFoliageMat.needsUpdate = true;
      upperFoliageMat.map = newTextures.foliageCard.map;
      upperFoliageMat.needsUpdate = true;
    }
    setGraphicsTier(newTextures.meta);
  }

  setGraphicsTier(textures.meta);

  function dispose() {
    envRT.dispose();
    sky.geometry.dispose();
    sky.material.dispose();
    scene.remove(
      trunkInst,
      lowerCanopyInst,
      upperCanopyInst,
      boulderInst,
      outcropInst,
      stoneInst,
      rootLogInst,
      grassInst,
      mountainRing,
      outerSkirt
    );
    checkpoints.forEach((cp) => scene.remove(cp.gateGroup));
    disposables.forEach((item) => item?.dispose?.());
  }

  return {
    sunLight,
    sunDirection,
    winchAnchors,
    checkpoints,
    checkpointState,
    update,
    updateSunFollow,
    updateCheckpoints,
    getRecoveryPoint,
    setGraphicsTier,
    applyTextures,
    dispose,
  };
}
