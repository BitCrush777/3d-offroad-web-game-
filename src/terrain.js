import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import {
  CHECKPOINTS_SPEC,
  DRIVETRAIN_SPEC,
  PERF_CAPS,
  SURFACE_SPEC,
  TERRAIN_SPEC,
  VEHICLE_SPEC,
  WATER_SPEC,
} from './config.js';

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash2(ix, iy) {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + 1442695041;
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function valueNoise2D(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm2D(x, z, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise2D(x * freq, z * freq) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.02;
  }
  return sum / norm;
}

/**
 * Trail centerline control nodes from CP 1 (Trailhead Camp) to CP 5 (Lookout Summit).
 * Each node: [x, z, targetElevation, halfWidth, biomeCode]
 *   biomeCode: 0 = DIRT, 1 = MUD, 2 = WATER/RIVER, 3 = ROCK
 */
const TRAIL_CONTROL = [
  { x: 0, z: 94, y: 0.0, w: 7.5, biome: 0 },
  { x: 0, z: 82, y: 0.0, w: 9.0, biome: 0 }, // CP 1 Trailhead Camp (flat plateau)
  { x: -1, z: 68, y: 0.0, w: 6.2, biome: 0 },
  { x: -6, z: 54, y: -0.32, w: 6.4, biome: 1 }, // Enter Boggy Basin
  { x: -13, z: 40, y: -0.62, w: 7.4, biome: 1 }, // Deep Boggy Basin
  { x: -17, z: 26, y: -0.52, w: 7.0, biome: 1 },
  { x: -14, z: 16, y: 0.06, w: 6.6, biome: 0 }, // CP 2 Boggy Basin exit
  { x: -6, z: 4, y: 0.14, w: 6.2, biome: 0 }, // South River Bank approach
  { x: -1, z: -10, y: -1.36, w: 7.5, biome: 2 }, // Munja River Ford (~1.01m deep)
  { x: 4, z: -21, y: -0.18, w: 6.6, biome: 1 }, // Steep muddy north exit bank
  { x: 6, z: -30, y: 0.65, w: 6.8, biome: 0 }, // CP 3 Munja River Crossing
  { x: 14, z: -40, y: 2.8, w: 6.4, biome: 3 }, // Enter Billy Goat Granite Ridge
  { x: 23, z: -51, y: 6.4, w: 6.2, biome: 3 }, // Steep stepped granite climb
  { x: 30, z: -63, y: 10.6, w: 6.2, biome: 3 }, // Off-camber granite ruts
  { x: 34, z: -74, y: 14.0, w: 6.8, biome: 3 }, // CP 4 Billy Goat Granite Ridge
  { x: 24, z: -87, y: 15.6, w: 6.8, biome: 3 },
  { x: 10, z: -98, y: 16.2, w: 10.0, biome: 0 }, // CP 5 Lookout Summit overlook plateau
];

/**
 * Dense Catmull-Rom spline samples along the continuous 5-stage trail
 */
function buildTrailSamples(subdivisionsPerSeg = 14) {
  const samples = [];
  const n = TRAIL_CONTROL.length;
  let accumDist = 0;

  for (let i = 0; i < n - 1; i++) {
    const p0 = TRAIL_CONTROL[Math.max(0, i - 1)];
    const p1 = TRAIL_CONTROL[i];
    const p2 = TRAIL_CONTROL[i + 1];
    const p3 = TRAIL_CONTROL[Math.min(n - 1, i + 2)];

    const steps = i === n - 2 ? subdivisionsPerSeg + 1 : subdivisionsPerSeg;
    for (let s = 0; s < steps; s++) {
      const t = s / subdivisionsPerSeg;
      const t2 = t * t;
      const t3 = t2 * t;

      const catmull = (a, b, c, d) =>
        0.5 *
        (2 * b +
          (-a + c) * t +
          (2 * a - 5 * b + 4 * c - d) * t2 +
          (-a + 3 * b - 3 * c + d) * t3);

      const x = catmull(p0.x, p1.x, p2.x, p3.x);
      const z = catmull(p0.z, p1.z, p2.z, p3.z);
      const y = catmull(p0.y, p1.y, p2.y, p3.y);
      const w = p1.w + (p2.w - p1.w) * t;

      if (samples.length > 0) {
        const prev = samples[samples.length - 1];
        accumDist += Math.hypot(x - prev.x, z - prev.z);
      }

      samples.push({ x, z, y, w, sDist: accumDist });
    }
  }

  // Compute unit tangents & right normals along spline
  for (let i = 0; i < samples.length; i++) {
    const prev = samples[Math.max(0, i - 1)];
    const next = samples[Math.min(samples.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const len = Math.max(1e-5, Math.hypot(dx, dz));
    samples[i].tx = dx / len;
    samples[i].tz = dz / len;
    // Right perpendicular (+90 deg clockwise in XZ where forward is -Z)
    samples[i].rx = -dz / len;
    samples[i].rz = dx / len;
  }

  return samples;
}

const TRAIL_SAMPLES = buildTrailSamples(14);

/**
 * River centerline Z coordinate as a gentle meander across the entire X valley
 */
export function getRiverCenterZ(x) {
  return -10.5 + Math.sin(x * 0.032 + 0.35) * 3.6 + Math.cos(x * 0.015) * 1.4;
}

/**
 * Computes closest point on the trail spline + signed lateral offset
 */
export function queryTrailDistance(x, z) {
  let bestDistSq = Infinity;
  let bestIdx = 0;

  for (let i = 0; i < TRAIL_SAMPLES.length; i++) {
    const p = TRAIL_SAMPLES[i];
    const dx = x - p.x;
    const dz = z - p.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      bestIdx = i;
    }
  }

  const p = TRAIL_SAMPLES[bestIdx];
  const dx = x - p.x;
  const dz = z - p.z;
  const dist = Math.sqrt(bestDistSq);
  const lateral = dx * p.rx + dz * p.rz;

  return {
    dist,
    lateral,
    sDist: p.sDist,
    trailY: p.y,
    halfWidth: p.w,
    sample: p,
  };
}

/**
 * Analytical terrain generator returning exact elevation and biome weights [dirt, mud, rock, moss]
 * for any (x, z) in the 240m x 240m valley.
 */
function sampleProceduralField(x, z) {
  const trail = queryTrailDistance(x, z);
  const riverZ = getRiverCenterZ(x);
  const riverDist = Math.abs(z - riverZ);
  const riverHalfWidth = 11.5 + Math.sin(x * 0.055) * 1.6;

  // 1. Macro valley topography: gentle forest ridges surrounding the central trail corridor
  const macroNoise = fbm2D(x * 0.016 + 11.3, z * 0.016 - 4.7, 4);
  const medNoise = fbm2D(x * 0.055 - 3.1, z * 0.055 + 7.2, 3);
  const fineNoise = valueNoise2D(x * 0.16 + 2.1, z * 0.16 - 8.4);

  // North half rises into the Billy Goat Granite Highlands; South half is a gently rolling wooded basin
  const northClimb = smoothstep(-24, -84, z) * 15.8;
  const edgeBowl =
    smoothstep(74, 118, Math.abs(x)) * 12.5 +
    smoothstep(88, 118, z) * 9.0 +
    smoothstep(-96, -118, z) * 10.0;

  let baseHeight =
    (macroNoise - 0.42) * 8.5 +
    (medNoise - 0.5) * 2.1 +
    northClimb +
    edgeBowl;

  // Carve the Munja River canyon East-West across the whole valley
  const riverCanyonMask = 1.0 - smoothstep(riverHalfWidth * 0.55, riverHalfWidth + 9.5, riverDist);
  const riverChannelMask = 1.0 - smoothstep(riverHalfWidth * 0.28, riverHalfWidth, riverDist);

  // Ford zone near x = -6..+8 stays passable (~1.05m deep below waterLevel -0.35m => bed ~-1.40m).
  // Downstream east (x > +16) deepens to ~-2.30m (1.95m deep pool where snorkel can submerge!).
  const downstreamDeep = smoothstep(10, 34, x) * 0.92;
  const upstreamShallow = smoothstep(-10, -45, x) * 0.35;
  const cobbleNoise = (fineNoise - 0.5) * 0.16;
  const targetRiverBed = -1.42 - downstreamDeep + upstreamShallow + cobbleNoise;

  // Blend surrounding terrain down into the river valley
  baseHeight = baseHeight * (1 - riverCanyonMask * 0.72) + (-0.15) * (riverCanyonMask * 0.72);
  baseHeight = baseHeight * (1 - riverChannelMask) + targetRiverBed * riverChannelMask;

  // 2. Carve & sculpt the continuous 5-stage off-road trail corridor
  const trailBlend = 1.0 - smoothstep(trail.halfWidth * 0.52, trail.halfWidth + 6.5, trail.dist);
  let targetTrailY = trail.trailY;

  // Stage-specific micro-features along the trail:
  // (a) Stage 2: Boggy Basin (z = +56 down to +18) — rutted 38m mud pit
  const inBogZ = smoothstep(58, 50, z) * smoothstep(15, 22, z);
  const bogMask = inBogZ * (1.0 - smoothstep(4.5, 11.5, trail.dist));
  if (bogMask > 0.001) {
    // Twin deep tire ruts at lateral ±0.95m with a center crown mound
    const rutGroove =
      Math.exp(-Math.pow((Math.abs(trail.lateral) - 0.95) / 0.72, 2)) * -0.22;
    const bogRipple = Math.sin(trail.sDist * 0.85) * 0.08 + (medNoise - 0.5) * 0.18;
    targetTrailY += (rutGroove + bogRipple) * bogMask;
  }

  // (b) Stage 3: Munja River Crossing (z = +6 to -26) — smooth ford + muddy exit bank
  const fordMask =
    smoothstep(7, -1, z) *
    smoothstep(-27, -20, z) *
    (1.0 - smoothstep(5.5, 11.0, trail.dist));
  if (fordMask > 0.001) {
    // Keep ford bed well-defined so entry/exit banks have realistic pitch
    const bankCurve = Math.sin(clamp((z + 24) / 28, 0, 1) * Math.PI);
    const fordBed = -0.05 - bankCurve * 1.38 + cobbleNoise * 0.75;
    targetTrailY = targetTrailY * (1 - fordMask * 0.72) + fordBed * (fordMask * 0.72);
  }

  // (c) Stage 4: Billy Goat Granite Ridge (z = -34 to -78) — stepped ledges + off-camber cross-axle ruts
  const rockClimbZ = smoothstep(-32, -39, z) * smoothstep(-80, -72, z);
  const rockMask = rockClimbZ * (1.0 - smoothstep(4.2, 10.5, trail.dist));
  if (rockMask > 0.001) {
    // Transverse stepped rock ledges every ~4.2m along the climb
    const stepPhase = trail.sDist / 4.2;
    const stepFract = stepPhase - Math.floor(stepPhase);
    const ledgeBump = (smoothstep(0.0, 0.25, stepFract) - stepFract) * 0.34;
    // Off-camber diagonal cross-axle mogul twist (tests 4L + Diff Locks)
    const crossAxle =
      Math.sin(trail.sDist * 0.95) * Math.sin(trail.lateral * 1.15) * 0.28;
    // Slight lateral side-hill camber along mid-ridge
    const sideCamber = clamp(trail.lateral / 4.5, -1, 1) * 0.32 * Math.sin(rockClimbZ * Math.PI);
    targetTrailY += (ledgeBump + crossAxle + sideCamber) * rockMask;
  }

  let height = baseHeight * (1 - trailBlend) + targetTrailY * trailBlend;

  // Enforce river channel depth cleanly everywhere inside the river (including the ford)
  if (riverChannelMask > 0.01) {
    const fordShallowClamp = 1.0 - smoothstep(5.5, 13.0, Math.hypot(x + 0.5, z + 10.5));
    const desiredBed = targetRiverBed * (1 - fordShallowClamp * 0.14) + -1.36 * (fordShallowClamp * 0.14);
    height = Math.min(height, height * (1 - riverChannelMask) + desiredBed * riverChannelMask);
  }

  // 3. EXACT FLAT SPAWN PLATEAU at CP 1 Trailhead Camp (x = 0, z = 82) -> y = 0.000m
  //    Guarantees all 4 tires settle flush on y = 0.00m with zero drop, floating, or clipping!
  const cp1Dist = Math.hypot(x - VEHICLE_SPEC.spawnPosition.x, z - VEHICLE_SPEC.spawnPosition.z);
  const cp1FlatLock = 1.0 - smoothstep(10.5, 19.5, cp1Dist);
  height = height * (1 - cp1FlatLock) + 0.0 * cp1FlatLock;

  // 4. Flat Scenic Overlook Plateau at CP 5 Lookout Summit (x = 10, z = -98, y = 16.2m)
  const cp5 = CHECKPOINTS_SPEC[4];
  const cp5Dist = Math.hypot(x - cp5.x, z - cp5.z);
  const cp5FlatLock = 1.0 - smoothstep(9.0, 17.5, cp5Dist);
  height = height * (1 - cp5FlatLock) + 16.2 * cp5FlatLock;

  // 5. Biome surface weights [dirt, mud, rock, moss]
  const onTrail = 1.0 - smoothstep(trail.halfWidth * 0.65, trail.halfWidth + 2.8, trail.dist);

  // Mud weight: Boggy Basin + muddy north river exit bank + wet river shoreline fringes
  const northRiverMud =
    smoothstep(-16, -19, z) *
    smoothstep(-29, -24, z) *
    (1.0 - smoothstep(5.0, 12.0, Math.abs(x - 4.5)));
  const riverBankWet =
    smoothstep(WATER_SPEC.waterLevel + 0.45, WATER_SPEC.waterLevel - 0.1, height) *
    riverCanyonMask;

  let wMud = clamp(bogMask * 1.15 + northRiverMud * 0.95 + riverBankWet * 0.48, 0, 1);

  // Rock weight: Billy Goat Granite Ridge + steep highland slopes + submerged river cobbles
  const highlandRock = smoothstep(3.2, 9.5, height) * 0.85;
  const trailRock = rockClimbZ * onTrail * 1.15;
  const riverCobble = riverChannelMask * 0.72;
  let wRock = clamp(Math.max(trailRock, highlandRock * 0.75, riverCobble), 0, 1);

  // Dirt weight: packed trail road + CP 1 plateau + CP 5 summit pad
  let wDirt = clamp(Math.max(onTrail * (1 - wMud * 0.85) * (1 - trailRock * 0.85), cp1FlatLock, cp5FlatLock * 0.65), 0, 1);

  // Moss weight: off-trail forest floor in non-rocky, non-submerged areas
  let wMoss = clamp((1 - onTrail) * (1 - riverChannelMask) * (1 - smoothstep(9.0, 16.0, height)) * 0.95, 0, 1);

  // Normalize weights to sum to 1.0
  const sumW = wDirt + wMud + wRock + wMoss;
  if (sumW > 1e-4) {
    wDirt /= sumW;
    wMud /= sumW;
    wRock /= sumW;
    wMoss /= sumW;
  } else {
    wDirt = 1;
  }

  return { height, wDirt, wMud, wRock, wMoss, riverChannelMask, trailDist: trail.dist };
}

/**
 * Builds the 128x128 synchronized heightfield (240m x 240m) with 1:1 CANNON.Heightfield
 * registration, multi-biome PBR shader blending, and fast getTerrainHeight / getSurfaceAt lookups.
 */
export function createTerrain(scene, physics, textures) {
  const segs = TERRAIN_SPEC.segments; // 128
  const verts = segs + 1; // 129
  const halfSize = TERRAIN_SPEC.halfSize; // 120
  const elemSize = TERRAIN_SPEC.elementSize; // 1.875

  // CANNON.Heightfield matrix[xi][yi]:
  //   worldX = -halfSize + xi * elemSize
  //   worldZ = +halfSize - yi * elemSize
  const heightMatrix = new Array(verts);
  const biomeGrid = new Float32Array(verts * verts * 4);
  const positions = new Float32Array(verts * verts * 3);
  const uvs = new Float32Array(verts * verts * 2);
  const colors = new Float32Array(verts * verts * 3);

  for (let xi = 0; xi < verts; xi++) {
    heightMatrix[xi] = new Array(verts);
    const wx = -halfSize + xi * elemSize;

    for (let yi = 0; yi < verts; yi++) {
      const wz = halfSize - yi * elemSize;
      const sample = sampleProceduralField(wx, wz);

      heightMatrix[xi][yi] = sample.height;

      const vIdx = yi * verts + xi;
      positions[vIdx * 3] = wx;
      positions[vIdx * 3 + 1] = sample.height;
      positions[vIdx * 3 + 2] = wz;

      // World-meter UVs (1 texture tile per 6.5m)
      uvs[vIdx * 2] = wx / 6.5;
      uvs[vIdx * 2 + 1] = wz / 6.5;

      biomeGrid[vIdx * 4] = sample.wDirt;
      biomeGrid[vIdx * 4 + 1] = sample.wMud;
      biomeGrid[vIdx * 4 + 2] = sample.wRock;
      biomeGrid[vIdx * 4 + 3] = sample.wMoss;

      // Subtle macro lighting & moisture AO vertex tint (keeps PBR texture detail crisp)
      const wetDark =
        sample.height < WATER_SPEC.waterLevel + 0.35
          ? 0.72 + 0.28 * smoothstep(WATER_SPEC.waterLevel - 0.5, WATER_SPEC.waterLevel + 0.35, sample.height)
          : 1.0;
      const elevWarm = 0.94 + clamp(sample.height / 24, -0.06, 0.12);
      colors[vIdx * 3] = clamp(elevWarm * wetDark, 0.55, 1.08);
      colors[vIdx * 3 + 1] = clamp((elevWarm - 0.01) * wetDark, 0.55, 1.06);
      colors[vIdx * 3 + 2] = clamp((elevWarm - 0.03) * wetDark, 0.52, 1.04);
    }
  }

  // Exact triangulation matching CANNON.Heightfield.getConvexTrianglePillar(xi, yi, upper)
  const indices = new Uint32Array(segs * segs * 6);
  let ptr = 0;
  for (let yi = 0; yi < segs; yi++) {
    for (let xi = 0; xi < segs; xi++) {
      const a = yi * verts + xi; // (xi, yi)
      const b = yi * verts + (xi + 1); // (xi+1, yi)
      const c = (yi + 1) * verts + xi; // (xi, yi+1)
      const d = (yi + 1) * verts + (xi + 1); // (xi+1, yi+1)

      // Lower triangle: (a, b, c) -> +Y normal
      indices[ptr++] = a;
      indices[ptr++] = b;
      indices[ptr++] = c;

      // Upper triangle: (b, d, c) -> +Y normal
      indices[ptr++] = b;
      indices[ptr++] = d;
      indices[ptr++] = c;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('aBiome', new THREE.BufferAttribute(biomeGrid, 4));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();

  // Multi-Scale POM + Micro Self-Shadowing + Cavity AO PBR Terrain Material
  // Sampler budget proof (STRICTLY 15 <= 16 WebGL2 floor):
  //   Built-in MeshStandardMaterial: map, normalMap, roughnessMap, envMap, directionalShadowMap (5)
  //   Custom: uMudMap, uRockMap, uMossMap (3), uMudNormal, uRockNormal, uMossNormal (3),
  //           uBiomeRough (1), uBiomeHeights (1), uBiomeAO (1), uMicroDetailMap (1) -> Total = 15!
  const terrainUniforms = {
    uMudMap: { value: textures.mud.map },
    uRockMap: { value: textures.rock.map },
    uMossMap: { value: textures.moss.map },
    uMudNormal: { value: textures.mud.normalMap },
    uRockNormal: { value: textures.rock.normalMap },
    uMossNormal: { value: textures.moss.normalMap },
    uBiomeRough: { value: textures.terrainRoughness },
    uBiomeHeights: { value: textures.terrainHeights },
    uBiomeAO: { value: textures.terrainAO },
    uMicroDetailMap: { value: textures.microDetail },
    uMicroDetailEnabled: { value: textures.meta?.microDetailEnabled === false ? 0.0 : 1.0 },
    uPomSteps: { value: Number(textures.meta?.pomSteps ?? 8) },
    uPomSelfShadow: { value: textures.meta?.pomSelfShadow ? 1.0 : 0.0 },
    uSunDir: { value: new THREE.Vector3(0.66, 0.33, -0.67).normalize() },
    uWaterLevel: { value: WATER_SPEC.waterLevel },
    uRainWetness: { value: 0.0 },
  };

  const terrainMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.dirt.map,
    normalMap: textures.dirt.normalMap,
    normalScale: new THREE.Vector2(2.15, 2.15),
    roughnessMap: textures.dirt.roughnessMap,
    roughness: 1.0,
    metalness: 0.03,
    vertexColors: true,
  });

  terrainMat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, terrainUniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aBiome;
        varying vec4 vBiome;
        varying vec2 vTerrainUv;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vBiome = aBiome;
        vTerrainUv = uv;
        vec4 wpTerrain = modelMatrix * vec4(transformed, 1.0);
        vWorldPos = wpTerrain.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uMudMap;
        uniform sampler2D uRockMap;
        uniform sampler2D uMossMap;
        uniform sampler2D uMudNormal;
        uniform sampler2D uRockNormal;
        uniform sampler2D uMossNormal;
        uniform sampler2D uBiomeRough;
        uniform sampler2D uBiomeHeights;
        uniform sampler2D uBiomeAO;
        uniform sampler2D uMicroDetailMap;
        uniform float uMicroDetailEnabled;
        uniform float uPomSteps;
        uniform float uPomSelfShadow;
        uniform vec3 uSunDir;
        uniform float uWaterLevel;
        uniform float uRainWetness;
        varying vec4 vBiome;
        varying vec2 vTerrainUv;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;

        // Screen-space cotangent frame via dFdx/dFdy (zero vertex tangent attribute dependency)
        mat3 lrCotangentFrame(vec3 N, vec3 p, vec2 uv) {
          vec3 dp1 = dFdx(p);
          vec3 dp2 = dFdy(p);
          vec2 duv1 = dFdx(uv);
          vec2 duv2 = dFdy(uv);
          vec3 dp2perp = cross(dp2, N);
          vec3 dp1perp = cross(N, dp1);
          vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
          vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
          float invmax = inversesqrt(max(dot(T, T), dot(B, B)) + 1e-6);
          return mat3(T * invmax, B * invmax, N);
        }

        // Dual-UV rotated anti-tiling sampler (faded in beyond POM close-range so pebbles stay 1:1 locked)
        float lrAntiTileWeight(vec2 wp) {
          float w = sin(wp.x * 0.17 + cos(wp.y * 0.13) * 1.4) * cos(wp.y * 0.19 - sin(wp.x * 0.11) * 1.2);
          return smoothstep(-0.45, 0.45, w);
        }

        vec2 lrRotUv(vec2 uv) {
          return vec2(uv.x * 0.8 - uv.y * 0.6, uv.x * 0.6 + uv.y * 0.8) * 1.13 + vec2(0.37, 0.61);
        }

        vec4 lrSampleAntiTile(sampler2D tex, vec2 uv, float blend) {
          vec4 sA = texture2D(tex, uv);
          if (blend <= 0.005) return sA;
          vec4 sB = texture2D(tex, lrRotUv(uv));
          return mix(sA, sB, blend);
        }

        // Steep-slope tri-planar sampler so 35+ deg granite cliffs never stretch vertically
        vec4 lrSampleTriplanar(sampler2D tex, vec3 wp, vec3 wn, float scale) {
          vec3 tw = pow(abs(wn), vec3(4.0));
          tw /= max(0.0001, tw.x + tw.y + tw.z);
          vec4 cx = texture2D(tex, wp.zy * scale);
          vec4 cy = texture2D(tex, wp.xz * scale);
          vec4 cz = texture2D(tex, wp.xy * scale);
          return cx * tw.x + cy * tw.y + cz * tw.z;
        }

        float lrSampleBiomeHeight(vec2 uv, vec4 w) {
          vec4 h4 = texture2D(uBiomeHeights, uv);
          return clamp(dot(h4, w), 0.0, 1.0);
        }`
      )
      .replace(
        '#include <map_fragment>',
        `vec3 lrWN = normalize(vWorldNormal);
        float lrSlopeRock = smoothstep(0.14, 0.42, 1.0 - clamp(abs(lrWN.y), 0.0, 1.0));
        vec4 lrW = vBiome;
        float lrExtraRock = lrSlopeRock * 0.55;
        lrW.z = clamp(lrW.z + lrExtraRock, 0.0, 1.0);
        lrW.xyw *= (1.0 - lrExtraRock * 0.65);
        lrW /= max(0.0001, lrW.x + lrW.y + lrW.z + lrW.w);

        float lrCamDist = length(cameraPosition - vWorldPos);
        float lrPomFade = 1.0 - smoothstep(16.0, 32.0, lrCamDist);
        float lrMicroFade = (1.0 - smoothstep(5.5, 19.0, lrCamDist)) * uMicroDetailEnabled;

        // Screen-space Steep Parallax Occlusion Mapping + Binary Refinement + 5-Step Sun Micro Self-Shadowing
        vec2 lrPomUv = vTerrainUv;
        float lrPomShadow = 1.0;

        float lrHeightScale = (lrW.x * 0.032 + lrW.y * 0.046 + lrW.z * 0.048 + lrW.w * 0.026) * lrPomFade;
        if (uPomSteps >= 1.0 && lrHeightScale > 0.0008 && lrSlopeRock < 0.72) {
          mat3 lrTbnW = lrCotangentFrame(lrWN, vWorldPos, vTerrainUv);
          vec3 lrViewW = normalize(cameraPosition - vWorldPos);
          float lrVz = max(0.28, abs(dot(lrViewW, lrTbnW[2])));
          vec2 lrViewXY = vec2(dot(lrViewW, lrTbnW[0]), dot(lrViewW, lrTbnW[1]));
          vec2 lrMaxOff = (lrViewXY / lrVz) * lrHeightScale * (1.0 - lrSlopeRock * 0.65);

          float lrLayerDepth = 1.0 / max(1.0, uPomSteps);
          vec2 lrDeltaUv = lrMaxOff * lrLayerDepth;

          float lrCurrLayerDepth = 0.0;
          vec2 lrCurrUv = vTerrainUv;
          float lrCurrH = lrSampleBiomeHeight(lrCurrUv, lrW);
          vec2 lrPrevUv = lrCurrUv;
          float lrPrevH = lrCurrH;
          float lrPrevDepth = 0.0;

          for (int i = 0; i < 16; i++) {
            if (float(i) >= uPomSteps) break;
            if (lrCurrLayerDepth >= (1.0 - lrCurrH)) break;
            lrPrevUv = lrCurrUv;
            lrPrevH = lrCurrH;
            lrPrevDepth = lrCurrLayerDepth;
            lrCurrUv -= lrDeltaUv;
            lrCurrLayerDepth += lrLayerDepth;
            lrCurrH = lrSampleBiomeHeight(lrCurrUv, lrW);
          }

          // Linear / binary refinement between the bracketing POM layers
          float lrAfterD = (1.0 - lrCurrH) - lrCurrLayerDepth;
          float lrBeforeD = (1.0 - lrPrevH) - lrPrevDepth;
          float lrInterp = clamp(lrAfterD / (lrAfterD - lrBeforeD - 1e-5), 0.0, 1.0);
          lrPomUv = mix(lrCurrUv, lrPrevUv, lrInterp);

          // One extra midpoint binary refinement probe on HIGH/ULTRA (steps >= 12)
          if (uPomSteps >= 12.0) {
            vec2 lrMidUv = (lrCurrUv + lrPrevUv) * 0.5;
            float lrMidDepth = (lrCurrLayerDepth + lrPrevDepth) * 0.5;
            float lrMidH = lrSampleBiomeHeight(lrMidUv, lrW);
            lrPomUv = (lrMidDepth < (1.0 - lrMidH)) ? mix(lrMidUv, lrCurrUv, 0.5) : mix(lrPrevUv, lrMidUv, 0.5);
          }

          // 5-Step POM Micro Self-Shadowing toward directional sun (HIGH / ULTRA)
          if (uPomSelfShadow > 0.5 && lrPomFade > 0.04) {
            float lrSunZ = dot(uSunDir, lrTbnW[2]);
            if (lrSunZ > 0.08) {
              vec2 lrSunXY = vec2(dot(uSunDir, lrTbnW[0]), dot(uSunDir, lrTbnW[1]));
              vec2 lrSunStepUv = (lrSunXY / max(0.24, lrSunZ)) * lrHeightScale * 0.22;
              float lrStartH = lrSampleBiomeHeight(lrPomUv, lrW);
              float lrOccl = 0.0;
              for (int s = 1; s <= 5; s++) {
                float sf = float(s);
                float sampleH = lrSampleBiomeHeight(lrPomUv + lrSunStepUv * sf, lrW);
                float rayH = lrStartH + sf * 0.14;
                lrOccl = max(lrOccl, (sampleH - rayH) * (1.25 - sf * 0.14));
              }
              lrPomShadow = mix(1.0, clamp(1.0 - lrOccl * 1.15, 0.26, 1.0), lrPomFade);
            }
          }
        }

        #ifdef USE_MAP
          // Anti-tiling blends in smoothly beyond POM close-range so close pebbles/ruts stay 100% locked
          float lrAntiBlend = lrAntiTileWeight(vWorldPos.xz) * smoothstep(10.0, 28.0, lrCamDist);

          vec4 dirtCol = lrSampleAntiTile(map, lrPomUv, lrAntiBlend);
          vec4 mudCol  = lrSampleAntiTile(uMudMap, lrPomUv, lrAntiBlend);
          vec4 mossCol = lrSampleAntiTile(uMossMap, lrPomUv, lrAntiBlend);
          vec4 rockCol = lrSlopeRock > 0.16
            ? lrSampleTriplanar(uRockMap, vWorldPos, lrWN, 0.155)
            : lrSampleAntiTile(uRockMap, lrPomUv, lrAntiBlend);

          vec4 biomeCol = dirtCol * lrW.x + mudCol * lrW.y + rockCol * lrW.z + mossCol * lrW.w;

          // Per-biome Cavity AO darkening in crevices, mud rut bottoms, rock fissures & pebble skirts
          vec4 lrAo4 = texture2D(uBiomeAO, lrPomUv);
          float lrCavityAo = clamp(dot(lrAo4, lrW), 0.35, 1.0);
          biomeCol.rgb *= mix(1.0, lrCavityAo, 0.85);

          // High-frequency 16x micro-detail cavity & grain modulation within 19m of camera
          vec4 lrMicro = lrMicroFade > 0.01 ? texture2D(uMicroDetailMap, lrPomUv * 16.0) : vec4(0.5, 0.5, 0.5, 1.0);
          biomeCol.rgb *= mix(1.0, lrMicro.a, lrMicroFade * 0.52);

          // Dampen & darken shoreline soil near river water level + rain-soaked terrain
          float shorelineWet = 1.0 - smoothstep(uWaterLevel - 0.1, uWaterLevel + 0.36, vWorldPos.y);
          float rainDark = uRainWetness * 0.32;
          biomeCol.rgb *= mix(1.0, 0.72, clamp(shorelineWet * 0.76 + rainDark, 0.0, 0.86));
          diffuseColor *= biomeCol;
        #endif`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
        #ifdef USE_ROUGHNESSMAP
          float rDirt = texture2D(roughnessMap, lrPomUv).g;
          vec3 rOther = texture2D(uBiomeRough, lrPomUv).rgb;
          float rMud  = rOther.r;
          float rRock = lrSlopeRock > 0.16
            ? lrSampleTriplanar(uBiomeRough, vWorldPos, lrWN, 0.155).g
            : rOther.g;
          float rMoss = rOther.b;

          float biomeRough = rDirt * lrW.x + rMud * lrW.y + rRock * lrW.z + rMoss * lrW.w;

          // 16x micro-grain roughness crispness within 19m
          if (lrMicroFade > 0.01) {
            float microGrain = texture2D(uMicroDetailMap, lrPomUv * 16.0).b;
            biomeRough += (microGrain - 0.5) * 0.28 * lrMicroFade;
          }

          // Glossy wet-bank sheen near river waterline + rain puddle sheen in low height depressions
          float shoreGloss = 1.0 - smoothstep(uWaterLevel - 0.05, uWaterLevel + 0.3, vWorldPos.y);
          float rainH = lrSampleBiomeHeight(lrPomUv, lrW);
          float rainPuddle = (1.0 - smoothstep(0.24, 0.56, rainH)) * uRainWetness * (1.0 - lrSlopeRock * 0.65);
          float wetGloss = clamp(max(shoreGloss * 0.82, max(rainPuddle * 0.92, uRainWetness * 0.42)), 0.0, 0.95);
          biomeRough = mix(biomeRough, 0.10, wetGloss);
          roughnessFactor *= clamp(biomeRough, 0.06, 0.99);
        #endif`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_TANGENTSPACE
          vec3 nDirt = texture2D(normalMap, lrPomUv).xyz * 2.0 - 1.0;
          vec3 nMud  = texture2D(uMudNormal, lrPomUv).xyz * 2.0 - 1.0;
          vec3 nMoss = texture2D(uMossNormal, lrPomUv).xyz * 2.0 - 1.0;
          vec3 nRock = (lrSlopeRock > 0.16
            ? lrSampleTriplanar(uRockNormal, vWorldPos, lrWN, 0.155).xyz
            : texture2D(uRockNormal, lrPomUv).xyz) * 2.0 - 1.0;
          nRock.xy *= 1.38;

          vec3 mapN = nDirt * lrW.x + nMud * lrW.y + nRock * lrW.z + nMoss * lrW.w;

          // Blend 16x-tiled high-frequency micro-detail normal smoothly within 19m
          if (lrMicroFade > 0.01) {
            vec2 microN = texture2D(uMicroDetailMap, lrPomUv * 16.0).rg * 2.0 - 1.0;
            mapN.xy += microN * (0.68 * lrMicroFade);
          }

          mapN.xy *= normalScale;
          normal = normalize(tbn * normalize(mapN));
        #endif`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        reflectedLight.directDiffuse *= lrPomShadow;
        reflectedLight.directSpecular *= mix(1.0, lrPomShadow, 0.85);`
      );
  };
  terrainMat.customProgramCacheKey = () => 'lowrange_terrain_pom_3d_v5';

  // ---------------------------------------------------------------------------
  // Real-Time 3D Tire Tracks in Mud & Dirt (120 pooled stamps, 1 single InstancedMesh)
  // ---------------------------------------------------------------------------
  const maxTrackStamps = PERF_CAPS.maxTireTrackStamps || 120;
  const tireTrackGeo = new THREE.PlaneGeometry(0.42, 0.72);
  tireTrackGeo.rotateX(-Math.PI / 2);
  const tireTrackMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.tireTrack?.map || null,
    normalMap: textures.tireTrack?.normalMap || null,
    normalScale: new THREE.Vector2(2.35, 2.35),
    roughness: 0.36,
    metalness: 0.02,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const tireTrackInst = new THREE.InstancedMesh(tireTrackGeo, tireTrackMat, maxTrackStamps);
  tireTrackInst.name = 'Terrain_TireTracks3D';
  tireTrackInst.receiveShadow = true;
  tireTrackInst.castShadow = false;
  tireTrackInst.renderOrder = 1;
  tireTrackInst.frustumCulled = false;

  const _ttZeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
  const _ttCol = new THREE.Color(0xffffff);
  for (let i = 0; i < maxTrackStamps; i++) {
    tireTrackInst.setMatrixAt(i, _ttZeroMat);
    tireTrackInst.setColorAt(i, _ttCol);
  }
  tireTrackInst.instanceMatrix.needsUpdate = true;
  if (tireTrackInst.instanceColor) tireTrackInst.instanceColor.needsUpdate = true;
  scene.add(tireTrackInst);

  // Zero-GC ring buffer state for per-wheel tire track stamping
  let trackHead = 0;
  const trackRecords = Array.from({ length: maxTrackStamps }, () => ({
    active: false,
    pos: new THREE.Vector3(),
    quat: new THREE.Quaternion(),
    baseScaleX: 1,
    baseScaleZ: 1,
    isMud: false,
    stampOrder: 0,
  }));
  let totalStampsPlaced = 0;
  const wheelLastStampPos = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];
  const wheelHasLastStamp = [false, false, false, false];
  const _ttPos = new THREE.Vector3();
  const _ttNorm = new THREE.Vector3();
  const _ttFwd = new THREE.Vector3();
  const _ttRight = new THREE.Vector3();
  const _ttBasis = new THREE.Matrix4();
  const _ttMat = new THREE.Matrix4();
  const _ttScale = new THREE.Vector3();
  const _ttMudTint = new THREE.Color(0x523b27);
  const _ttDirtTint = new THREE.Color(0x8e7252);

  function setGraphicsTier(meta) {
    if (!meta) return;
    terrainUniforms.uPomSteps.value = Number(meta.pomSteps ?? 8);
    terrainUniforms.uPomSelfShadow.value = meta.pomSelfShadow ? 1.0 : 0.0;
    terrainUniforms.uMicroDetailEnabled.value = meta.microDetailEnabled === false ? 0.0 : 1.0;
    // Slightly boost Sobel normal scale on LOW tier where POM is bypassed
    const nScale = (meta.pomSteps ?? 8) <= 0 ? 2.35 : 2.15;
    terrainMat.normalScale.set(nScale, nScale);
  }

  function setSunDirection(dir) {
    if (!dir) return;
    terrainUniforms.uSunDir.value.copy(dir).normalize();
  }

  function setRainWetness(wetness) {
    terrainUniforms.uRainWetness.value = clamp(Number(wetness) || 0, 0, 1);
  }

  function applyTextures(newTextures) {
    if (!newTextures) return;
    terrainMat.map = newTextures.dirt.map;
    terrainMat.normalMap = newTextures.dirt.normalMap;
    terrainMat.roughnessMap = newTextures.dirt.roughnessMap;

    terrainUniforms.uMudMap.value = newTextures.mud.map;
    terrainUniforms.uRockMap.value = newTextures.rock.map;
    terrainUniforms.uMossMap.value = newTextures.moss.map;
    terrainUniforms.uMudNormal.value = newTextures.mud.normalMap;
    terrainUniforms.uRockNormal.value = newTextures.rock.normalMap;
    terrainUniforms.uMossNormal.value = newTextures.moss.normalMap;
    terrainUniforms.uBiomeRough.value = newTextures.terrainRoughness;
    terrainUniforms.uBiomeHeights.value = newTextures.terrainHeights;
    terrainUniforms.uBiomeAO.value = newTextures.terrainAO;
    terrainUniforms.uMicroDetailMap.value = newTextures.microDetail;
    setGraphicsTier(newTextures.meta);
    terrainMat.needsUpdate = true;

    if (newTextures.tireTrack) {
      tireTrackMat.map = newTextures.tireTrack.map;
      tireTrackMat.normalMap = newTextures.tireTrack.normalMap;
      tireTrackMat.needsUpdate = true;
    }
  }

  const terrainMesh = new THREE.Mesh(geometry, terrainMat);
  terrainMesh.receiveShadow = true;
  terrainMesh.castShadow = false;
  scene.add(terrainMesh);

  // Register exact synchronized CANNON.Heightfield collider
  const heightfieldBody = physics.addHeightfield(heightMatrix, elemSize, -halfSize, halfSize);

  /**
   * Exact barycentric terrain height lookup matching both CANNON.Heightfield triangles
   * and Three.js terrain geometry at every (x, z).
   */
  function getTerrainHeight(x, z) {
    const fx = clamp((x + halfSize) / elemSize, 0, segs - 1e-5);
    const fy = clamp((halfSize - z) / elemSize, 0, segs - 1e-5);
    const xi = Math.floor(fx);
    const yi = Math.floor(fy);
    const u = fx - xi;
    const v = fy - yi;

    const h00 = heightMatrix[xi][yi];
    const h10 = heightMatrix[xi + 1][yi];
    const h01 = heightMatrix[xi][yi + 1];
    const h11 = heightMatrix[xi + 1][yi + 1];

    if (u + v <= 1.0) {
      // Lower triangle (0,0)-(1,0)-(0,1)
      return h00 + u * (h10 - h00) + v * (h01 - h00);
    }
    // Upper triangle (1,0)-(1,1)-(0,1)
    return h11 + (1 - u) * (h01 - h11) + (1 - v) * (h10 - h11);
  }

  /**
   * Startup 5-point self-test verifying 1:1 CANNON.Heightfield raycast alignment
   * against visual mesh height getTerrainHeight(x, z) along all 5 trail stages.
   */
  function verifyHeightfieldAlignment() {
    const probePoints = [
      { label: 'CP1 Trailhead', x: 0.0, z: 82.0 },
      { label: 'Boggy Basin', x: -12.3, z: 41.7 },
      { label: 'Munja River', x: -1.4, z: -10.2 },
      { label: 'Granite Ridge', x: 23.8, z: -51.4 },
      { label: 'Lookout Summit', x: 10.5, z: -97.2 },
    ];
    const rayFrom = new CANNON.Vec3();
    const rayTo = new CANNON.Vec3();
    const result = new CANNON.RaycastResult();
    const samples = [];
    let maxDeltaM = 0;

    for (let i = 0; i < probePoints.length; i++) {
      const pt = probePoints[i];
      const visualY = getTerrainHeight(pt.x, pt.z);
      rayFrom.set(pt.x, visualY + 25, pt.z);
      rayTo.set(pt.x, visualY - 25, pt.z);
      result.reset();
      physics.world.raycastClosest(rayFrom, rayTo, {}, result);

      const hitY = result.hasHit && result.body === heightfieldBody ? result.hitPointWorld.y : NaN;
      const deltaM = Number.isFinite(hitY) ? Math.abs(hitY - visualY) : Infinity;
      if (deltaM > maxDeltaM) maxDeltaM = deltaM;

      if (deltaM > 0.02) {
        console.warn(
          `[Terrain] Heightfield mismatch at ${pt.label} (${pt.x}, ${pt.z}): physics=${hitY.toFixed(4)}m vs visual=${visualY.toFixed(4)}m (delta=${(deltaM * 1000).toFixed(1)}mm)`
        );
      }

      samples.push({
        label: pt.label,
        x: pt.x,
        z: pt.z,
        visualY,
        physicsY: hitY,
        deltaMm: Number.isFinite(deltaM) ? Math.round(deltaM * 1000) : 999,
      });
    }

    return {
      ok: maxDeltaM <= 0.005,
      maxDeltaM,
      maxDeltaMm: Number.isFinite(maxDeltaM) ? Math.round(maxDeltaM * 1000) : 999,
      samples,
    };
  }

  const alignmentAudit = verifyHeightfieldAlignment();

  /**
   * Fast bilinear biome weight sample at (x, z)
   */
  function sampleBiomeWeights(x, z) {
    const fx = clamp((x + halfSize) / elemSize, 0, segs - 1e-5);
    const fy = clamp((halfSize - z) / elemSize, 0, segs - 1e-5);
    const xi = Math.floor(fx);
    const yi = Math.floor(fy);
    const u = fx - xi;
    const v = fy - yi;

    const i00 = (yi * verts + xi) * 4;
    const i10 = (yi * verts + (xi + 1)) * 4;
    const i01 = ((yi + 1) * verts + xi) * 4;
    const i11 = ((yi + 1) * verts + (xi + 1)) * 4;

    const bilerp = (offset) => {
      const top = biomeGrid[i00 + offset] + (biomeGrid[i10 + offset] - biomeGrid[i00 + offset]) * u;
      const bot = biomeGrid[i01 + offset] + (biomeGrid[i11 + offset] - biomeGrid[i01 + offset]) * u;
      return top + (bot - top) * v;
    };

    return {
      dirt: bilerp(0),
      mud: bilerp(1),
      rock: bilerp(2),
      moss: bilerp(3),
    };
  }

  /**
   * Checks whether (x, z) is within the Munja River surface bounds.
   */
  function isInRiverZone(x, z) {
    return (
      x >= WATER_SPEC.riverMinX &&
      x <= WATER_SPEC.riverMaxX &&
      z >= WATER_SPEC.riverMinZ &&
      z <= WATER_SPEC.riverMaxZ
    );
  }

  /**
   * Computes exact surface type, PSI-responsive gripFactor, viscous rollingDrag, and visual tire sinkOffset.
   */
  function getSurfaceAt(x, z, tirePsi = DRIVETRAIN_SPEC.psiDefault) {
    const height = getTerrainHeight(x, z);
    const inRiver = isInRiverZone(x, z);
    const waterDepth = inRiver ? Math.max(0, WATER_SPEC.waterLevel - height) : 0;

    if (waterDepth > 0.06) {
      return {
        type: 'WATER',
        label: SURFACE_SPEC.WATER.label,
        gripFactor: SURFACE_SPEC.WATER.gripFactor,
        rollingDrag: SURFACE_SPEC.WATER.rollingDrag,
        sinkOffset: SURFACE_SPEC.WATER.sinkOffset,
        height,
        waterDepth,
        mudWeight: 0,
        rockWeight: 0.7,
      };
    }

    const w = sampleBiomeWeights(x, z);

    // Dominant biome classification
    if (w.mud >= 0.44) {
      // MUD: 0.65 at high PSI (26-32), improving up to 0.95 at aired-down 10-14 PSI
      const lowPsiBonus = 1.0 - smoothstep(12, 28, tirePsi);
      const gripFactor =
        SURFACE_SPEC.MUD.gripFactorHighPsi +
        lowPsiBonus * (SURFACE_SPEC.MUD.gripFactorLowPsi - SURFACE_SPEC.MUD.gripFactorHighPsi);
      const mudIntensity = clamp((w.mud - 0.35) / 0.5, 0.35, 1.0);
      return {
        type: 'MUD',
        label: SURFACE_SPEC.MUD.label,
        gripFactor,
        rollingDrag: SURFACE_SPEC.MUD.rollingDrag * mudIntensity,
        sinkOffset: SURFACE_SPEC.MUD.sinkOffset * mudIntensity,
        height,
        waterDepth: 0,
        mudWeight: w.mud,
        rockWeight: w.rock,
      };
    }

    if (w.rock >= 0.36) {
      // ROCK: 1.25 when <= 16 PSI, drops to 0.85 at >= 26 PSI
      const highPsiPenalty = smoothstep(16, 26, tirePsi);
      const gripFactor =
        SURFACE_SPEC.ROCK.gripFactorLowPsi +
        highPsiPenalty * (SURFACE_SPEC.ROCK.gripFactorHighPsi - SURFACE_SPEC.ROCK.gripFactorLowPsi);
      return {
        type: 'ROCK',
        label: SURFACE_SPEC.ROCK.label,
        gripFactor,
        rollingDrag: SURFACE_SPEC.ROCK.rollingDrag,
        sinkOffset: SURFACE_SPEC.ROCK.sinkOffset,
        height,
        waterDepth: 0,
        mudWeight: w.mud,
        rockWeight: w.rock,
      };
    }

    // Packed Dirt / Forest Trail default
    return {
      type: 'DIRT',
      label: SURFACE_SPEC.DIRT.label,
      gripFactor: SURFACE_SPEC.DIRT.gripFactor,
      rollingDrag: SURFACE_SPEC.DIRT.rollingDrag,
      sinkOffset: SURFACE_SPEC.DIRT.sinkOffset,
      height,
      waterDepth: 0,
      mudWeight: w.mud,
      rockWeight: w.rock,
    };
  }

  /**
   * Computes approximate unit surface normal at (x, z) via central differences
   */
  function getTerrainNormal(x, z, out = new THREE.Vector3()) {
    const eps = 0.6;
    const hL = getTerrainHeight(x - eps, z);
    const hR = getTerrainHeight(x + eps, z);
    const hD = getTerrainHeight(x, z - eps);
    const hU = getTerrainHeight(x, z + eps);
    return out.set(hL - hR, 2 * eps, hD - hU).normalize();
  }

  /**
   * Stamps pooled 3D normal-mapped tyre tread decals onto MUD and DIRT surfaces
   * behind the 4 grounded wheels, fading out gracefully after 120 stamps.
   */
  function updateTireTracks(vehicle, surfaceContext) {
    if (!vehicle || !surfaceContext) return;
    const wheelInfos = vehicle.raycastVehicle?.wheelInfos;
    if (!wheelInfos) return;

    let anyStamped = false;
    for (let i = 0; i < 4; i++) {
      const wi = wheelInfos[i];
      const surf = surfaceContext.wheelSurfaces?.[i];
      if (!wi?.isInContact || !surf || (surf.type !== 'MUD' && surf.type !== 'DIRT')) {
        wheelHasLastStamp[i] = false;
        continue;
      }

      const wp = wi.worldTransform.position;
      const gy = getTerrainHeight(wp.x, wp.z);
      _ttPos.set(wp.x, gy, wp.z);

      if (!wheelHasLastStamp[i]) {
        wheelLastStampPos[i].copy(_ttPos);
        wheelHasLastStamp[i] = true;
        continue;
      }

      const dx = _ttPos.x - wheelLastStampPos[i].x;
      const dz = _ttPos.z - wheelLastStampPos[i].z;
      const distSq = dx * dx + dz * dz;

      // Reset cleanly on recovery / teleport jumps
      if (distSq > 16.0) {
        wheelLastStampPos[i].copy(_ttPos);
        continue;
      }
      if (distSq < 0.25) continue; // Stamp every ~0.50m

      const dist = Math.sqrt(distSq);
      getTerrainNormal(_ttPos.x, _ttPos.z, _ttNorm);

      // Build tangent-aligned orientation along actual wheel travel vector
      _ttFwd.set(dx / dist, 0, dz / dist);
      _ttFwd.addScaledVector(_ttNorm, -_ttFwd.dot(_ttNorm));
      if (_ttFwd.lengthSq() < 1e-5) {
        _ttFwd.set(0, 0, -1);
      } else {
        _ttFwd.normalize();
      }
      _ttRight.crossVectors(_ttNorm, _ttFwd).normalize();
      _ttFwd.crossVectors(_ttRight, _ttNorm).normalize();
      _ttBasis.makeBasis(_ttRight, _ttNorm, _ttFwd);

      const rec = trackRecords[trackHead];
      rec.active = true;
      rec.pos.copy(_ttPos).addScaledVector(_ttNorm, 0.018);
      rec.quat.setFromRotationMatrix(_ttBasis);
      const isMud = surf.type === 'MUD';
      rec.isMud = isMud;
      rec.baseScaleX = isMud ? 1.08 : 0.94;
      rec.baseScaleZ = clamp(dist / 0.56, 0.85, 1.35);
      rec.stampOrder = ++totalStampsPlaced;

      _ttScale.set(rec.baseScaleX, 1.0, rec.baseScaleZ);
      _ttMat.compose(rec.pos, rec.quat, _ttScale);
      tireTrackInst.setMatrixAt(trackHead, _ttMat);
      tireTrackInst.setColorAt(trackHead, isMud ? _ttMudTint : _ttDirtTint);

      trackHead = (trackHead + 1) % maxTrackStamps;
      wheelLastStampPos[i].copy(_ttPos);
      anyStamped = true;
    }

    if (anyStamped) {
      // Smoothly shrink/fade the oldest 24 stamps in the 120-stamp ring buffer before wraparound
      for (let s = 0; s < maxTrackStamps; s++) {
        const rec = trackRecords[s];
        if (!rec.active) continue;
        const age = totalStampsPlaced - rec.stampOrder;
        if (age > maxTrackStamps - 28) {
          const fade = clamp((maxTrackStamps - age) / 28, 0.05, 1.0);
          _ttScale.set(rec.baseScaleX * fade, 1.0, rec.baseScaleZ * fade);
          _ttMat.compose(rec.pos, rec.quat, _ttScale);
          tireTrackInst.setMatrixAt(s, _ttMat);
        }
      }
      tireTrackInst.instanceMatrix.needsUpdate = true;
      if (tireTrackInst.instanceColor) tireTrackInst.instanceColor.needsUpdate = true;
    }
  }

  function dispose() {
    scene.remove(terrainMesh);
    scene.remove(tireTrackInst);
    geometry.dispose();
    terrainMat.dispose();
    tireTrackGeo.dispose();
    tireTrackMat.dispose();
  }

  return {
    mesh: terrainMesh,
    tireTrackInst,
    heightfieldBody,
    heightMatrix,
    alignmentAudit,
    verifyHeightfieldAlignment,
    getTerrainHeight,
    getVisualTerrainHeight: getTerrainHeight,
    getTerrainNormal,
    getSurfaceAt,
    isInRiverZone,
    queryTrailDistance,
    getRiverCenterZ,
    setGraphicsTier,
    setSunDirection,
    setRainWetness,
    updateTireTracks,
    applyTextures,
    dispose,
  };
}
