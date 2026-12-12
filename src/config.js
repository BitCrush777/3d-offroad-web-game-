/**
 * Low Range: Offroad 4x4 Web — Phase 3 Configuration & Strict Scale Contract
 *
 * Coordinate System (NEVER VIOLATE):
 *   +Y = Up
 *   -Z = Vehicle Forward
 *   +X = Vehicle Right
 *   Trailhead CP 1 Ground Plane = y: 0.00m
 *   Wheel Local Axes = X: Axle/Spin, Y: Up, Z: Forward
 */

function detectSoftwareWebGL() {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

function detectTouchDevice() {
  return (
    typeof window !== 'undefined' &&
    ('ontouchstart' in window ||
      navigator.maxTouchPoints > 0 ||
      window.matchMedia?.('(pointer: coarse)').matches)
  );
}

function detectMobileProfile() {
  if (typeof window === 'undefined') return false;
  const touchSmall =
    navigator.maxTouchPoints > 0 &&
    Math.min(window.innerWidth, window.innerHeight) <= 560;
  const mobileUA = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  return touchSmall || mobileUA;
}

export const DEVICE = (() => {
  const isTouch = detectTouchDevice();
  const isMobile = detectMobileProfile();
  const hasFinePointer =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(pointer: fine)').matches);
  const isPureTouchPhone = isMobile && !hasFinePointer;
  const isSoftwareGl = detectSoftwareWebGL();
  // Mobile AUTO caps DPR at 1.35 (LOW caps at 1.0) to cut fragment shader heat
  const dprCap = isSoftwareGl ? 1.0 : isMobile ? 1.35 : 2.0;

  return {
    isTouch,
    isMobile,
    isPureTouchPhone,
    isSoftwareGl,
    profileLabel: isMobile ? 'Mobile' : 'Desktop',
    dprCap,
    shadowMapSize: isMobile ? 1024 : 2048,
    shadowFrustumHalfSize: 26,
    textureResolution: isMobile ? 256 : 512,
  };
})();

/**
 * Desktop vs. Mobile Performance Budgets (Locked 60 FPS)
 */
export const PERF_CAPS = {
  maxDrawCalls: DEVICE.isMobile ? 90 : 160,
  treeCount: DEVICE.isMobile ? 64 : 136,
  boulderCount: DEVICE.isMobile ? 52 : 112,
  grassTuftCount: DEVICE.isMobile ? 160 : 420,
  stoneCount: DEVICE.isMobile ? 600 : 1800,
  outcropCount: DEVICE.isMobile ? 28 : 56,
  rootLogCount: DEVICE.isMobile ? 42 : 96,
  maxTireTrackStamps: 120,
  maxParticles: DEVICE.isMobile ? 80 : 200,
  wakeRingCount: DEVICE.isMobile ? 16 : 24,
  waterDepthMapSize: 256,
};

/**
 * Hardware-Safe Ultra PBR Texture & Anisotropy Tiers (LOW / AUTO / HIGH / ULTRA)
 * Clamped safely against renderer.capabilities.maxTextureSize and getMaxAnisotropy().
 */
export const TEXTURE_TIERS = {
  LOW: {
    id: 'LOW',
    label: 'Low',
    desc: 'Battery Saver · 512px · Sobel + AO',
    macroSize: 512,
    microSize: 256,
    vehicleAtlasSize: 512,
    tireSize: 512,
    barkSize: 512,
    foliageSize: 512,
    paintFlakeSize: 256,
    waterNormalSize: 256,
    anisotropyCap: 2,
    microDetailEnabled: false,
    vehicleLodTier: 'LOW',
    dprMultiplier: 0.85,
    pomSteps: 0,
    pomSelfShadow: false,
    gtaoEnabled: false,
    bloomEnabled: false,
    headlightShadows: false,
    cloudOctaves: 2,
    starCount: 700,
    rainCount: 250,
    stoneCount: 240,
    shadowMapSize: 1024,
    grassMultiplier: 0.45,
  },
  AUTO: {
    id: 'AUTO',
    label: 'Auto',
    desc: 'Mobile 60 FPS · 1024px + 8-Step POM',
    macroSize: 1024,
    microSize: 512,
    vehicleAtlasSize: 1024,
    tireSize: 1024,
    barkSize: 512,
    foliageSize: 512,
    paintFlakeSize: 512,
    waterNormalSize: 512,
    anisotropyCap: 4,
    microDetailEnabled: true,
    vehicleLodTier: 'HIGH',
    dprMultiplier: 1.0,
    pomSteps: 8,
    pomSelfShadow: false,
    gtaoEnabled: false,
    bloomEnabled: false,
    headlightShadows: false,
    cloudOctaves: 3,
    starCount: 900,
    rainCount: 450,
    stoneCount: 600,
    shadowMapSize: 1024,
    grassMultiplier: 0.72,
  },
  HIGH: {
    id: 'HIGH',
    label: 'High',
    desc: 'Laptop HD · 12-Step POM + GTAO',
    macroSize: 2048,
    microSize: 1024,
    vehicleAtlasSize: 2048,
    tireSize: 1024,
    barkSize: 1024,
    foliageSize: 1024,
    paintFlakeSize: 512,
    waterNormalSize: 512,
    anisotropyCap: 8,
    microDetailEnabled: true,
    vehicleLodTier: 'HIGH',
    dprMultiplier: 1.0,
    pomSteps: 12,
    pomSelfShadow: true,
    gtaoEnabled: true,
    bloomEnabled: true,
    headlightShadows: true,
    cloudOctaves: 5,
    starCount: 2000,
    rainCount: 1200,
    stoneCount: 1200,
    shadowMapSize: 2048,
    grassMultiplier: 1.0,
  },
  ULTRA: {
    id: 'ULTRA',
    label: 'Ultra',
    desc: 'Dedicated GPU · 16-Step POM + GTAO',
    macroSize: 4096,
    microSize: 1024,
    vehicleAtlasSize: 2048,
    tireSize: 2048,
    barkSize: 1024,
    foliageSize: 1024,
    paintFlakeSize: 512,
    waterNormalSize: 512,
    anisotropyCap: 16,
    microDetailEnabled: true,
    vehicleLodTier: 'HIGH',
    dprMultiplier: 1.0,
    pomSteps: 16,
    pomSelfShadow: true,
    gtaoEnabled: true,
    bloomEnabled: true,
    headlightShadows: true,
    cloudOctaves: 5,
    starCount: 2000,
    rainCount: 1200,
    stoneCount: 1800,
    shadowMapSize: 2048,
    grassMultiplier: 1.0,
  },
};

export const DEFAULT_TEXTURE_TIER = DEVICE.isMobile || DEVICE.isSoftwareGl ? 'AUTO' : 'HIGH';

const TIER_STORAGE_KEY = DEVICE.isMobile
  ? 'lr4x4_gfx_tier_mobile_v1'
  : 'lr4x4_gfx_tier_desktop_v1';

/**
 * Always defaults mobile devices to AUTO on first load (ignoring any stale desktop HIGH/ULTRA defaults),
 * only honoring a tier explicitly selected on that device profile.
 */
export function getInitialTextureTier() {
  try {
    const saved = window.localStorage?.getItem(TIER_STORAGE_KEY);
    if (saved && TEXTURE_TIERS[saved]) {
      return saved;
    }
  } catch {
    // Storage unavailable (private mode / sandbox)
  }
  return DEFAULT_TEXTURE_TIER;
}

export function saveTextureTier(tier) {
  if (!TEXTURE_TIERS[tier]) return;
  try {
    window.localStorage?.setItem(TIER_STORAGE_KEY, tier);
  } catch {
    // Ignore storage quota / sandbox restrictions
  }
}

/**
 * Computes heat-safe WebGL pixel ratio:
 *  - Mobile LOW: <= 1.0
 *  - Mobile AUTO: <= 1.35
 *  - Software GL: <= 1.0
 *  - Desktop: <= 2.0 * tier multiplier
 */
export function resolveEffectiveDpr(meta) {
  const nativeDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  if (DEVICE.isSoftwareGl) return 1.0;
  const tierId = meta?.tier || DEFAULT_TEXTURE_TIER;
  if (DEVICE.isMobile) {
    const cap = tierId === 'LOW' ? 1.0 : tierId === 'AUTO' ? 1.35 : 1.5;
    return Math.min(nativeDpr, cap);
  }
  const mult = meta?.dprMultiplier || 1.0;
  return Math.min(nativeDpr, DEVICE.dprCap * mult);
}

function clampPowerOfTwo(size, maxSize) {
  const capped = Math.min(size, maxSize);
  let p = 128;
  while (p * 2 <= capped) {
    p *= 2;
  }
  return p;
}

/**
 * Resolves safe texture dimensions, POM depth, GTAO & anisotropy for the requested tier
 * using actual WebGL renderer capabilities.
 */
export function resolveTextureTierConfig(requestedTier, renderer) {
  const tierKey = TEXTURE_TIERS[requestedTier] ? requestedTier : DEFAULT_TEXTURE_TIER;
  const spec = TEXTURE_TIERS[tierKey];

  const caps = renderer?.capabilities;
  const maxTextureSize = typeof caps?.maxTextureSize === 'number' && caps.maxTextureSize > 0
    ? caps.maxTextureSize
    : 2048;
  const gpuMaxAniso = typeof caps?.getMaxAnisotropy === 'function'
    ? Math.max(1, caps.getMaxAnisotropy())
    : 4;

  // On software WebGL in AUTO, cap macro safely at 512px to keep startup snappy
  const softAutoCap = tierKey === 'AUTO' && DEVICE.isSoftwareGl ? 512 : maxTextureSize;

  return {
    tier: tierKey,
    label: spec.label,
    desc: spec.desc,
    maxTextureSize,
    gpuMaxAniso,
    anisotropy: Math.min(spec.anisotropyCap, gpuMaxAniso),
    macroSize: clampPowerOfTwo(spec.macroSize, Math.min(maxTextureSize, softAutoCap)),
    microSize: clampPowerOfTwo(spec.microSize, maxTextureSize),
    vehicleAtlasSize: clampPowerOfTwo(spec.vehicleAtlasSize, Math.min(maxTextureSize, softAutoCap * 2)),
    tireSize: clampPowerOfTwo(spec.tireSize, Math.min(maxTextureSize, softAutoCap * 2)),
    barkSize: clampPowerOfTwo(spec.barkSize, maxTextureSize),
    foliageSize: clampPowerOfTwo(spec.foliageSize, maxTextureSize),
    paintFlakeSize: clampPowerOfTwo(spec.paintFlakeSize, maxTextureSize),
    waterNormalSize: clampPowerOfTwo(spec.waterNormalSize, maxTextureSize),
    microDetailEnabled: spec.microDetailEnabled,
    vehicleLodTier: spec.vehicleLodTier,
    dprMultiplier: spec.dprMultiplier,
    pomSteps: DEVICE.isSoftwareGl ? 0 : spec.pomSteps,
    pomSelfShadow: !DEVICE.isSoftwareGl && spec.pomSelfShadow,
    gtaoEnabled: !DEVICE.isSoftwareGl && !DEVICE.isMobile && spec.gtaoEnabled,
    bloomEnabled: !DEVICE.isSoftwareGl && !DEVICE.isMobile && spec.bloomEnabled,
    headlightShadows: !DEVICE.isSoftwareGl && !DEVICE.isMobile && spec.headlightShadows,
    cloudOctaves: DEVICE.isSoftwareGl ? 2 : DEVICE.isMobile ? Math.min(3, spec.cloudOctaves) : spec.cloudOctaves,
    starCount: DEVICE.isMobile ? Math.min(900, spec.starCount) : spec.starCount,
    rainCount: DEVICE.isMobile ? Math.min(450, spec.rainCount) : spec.rainCount,
    stoneCount: Math.min(spec.stoneCount, PERF_CAPS.stoneCount),
    shadowMapSize: DEVICE.isMobile ? Math.min(1024, spec.shadowMapSize) : spec.shadowMapSize,
    grassMultiplier: spec.grassMultiplier,
  };
}

/**
 * Exact Lifted 4x4 Vertical Stack, Suspension & Chassis Dimensions (meters)
 */
export const VEHICLE_SPEC = {
  // Tire & Wheel Geometry
  tireOuterRadius: 0.48,
  tireCarcassRadius: 0.46,
  tireLugHeight: 0.018, // <= 0.018m subtle mud-terrain lugs
  tireWidth: 0.3,
  rimRadius: 0.255,

  // Resting Vertical Stack (bottom of tire flush on y = 0.00m at CP 1)
  groundY: 0.0,
  hubY: 0.48,
  frameRailY: 0.62,
  bodySillY: 0.78, // 0.30m lifted clearance above hubs
  archClearanceRadius: 0.58, // >= 0.56m zero tire clipping

  // Wheelbase & Track Width
  // Wheel indices: 0: FL (-0.83, -1.38), 1: FR (+0.83, -1.38), 2: RL (-0.83, +1.38), 3: RR (+0.83, +1.38)
  wheelbase: 2.76,
  frontAxleZ: -1.38,
  rearAxleZ: 1.38,
  trackWidth: 1.66,
  halfTrack: 0.83,

  // Overall Body Envelope
  bodyWidth: 1.84,
  bodyLength: 4.52,
  beltlineY: 1.46,
  roofY: 2.06,
  aPillarAngleDeg: 32,

  // Rigid Body Mass & Damping (1800 kg balanced 50/50 off-road rig for realistic squat, dive & roll)
  massKg: 1800,
  wheelInertiaKgM2: 2.2,
  diffFinalDriveRatio: 3.9,
  linearDamping: 0.08,
  angularDamping: 0.26,

  // Steering Limits (Center steer angle; Ackermann computes sharper inner / wider outer front angles)
  maxSteerAngleRad: 0.56, // ~32 deg center (~35.5 deg inner Ackermann lock)
  frontDiffLockSteerFactor: 0.88, // ~12% steer reduction when front diff is locked
  steerRate: 4.0,
  steerReturnRate: 5.5,

  // CP 1 Trailhead Camp flat plateau (y = 0.00m) — settles immediately onto y = 0.78m
  spawnPosition: { x: 0, y: 0.82, z: 82.0 },
  spawnYaw: 0,
};

/**
 * Progressive Solid-Axle 4x4 Suspension Tuning (Zero-Collapse >=0.18m Upward Travel Proof)
 *
 * Equilibrium proof (mass = 1800 kg, primaryStiffness = 28.0):
 *   Per-wheel static load = (1800 * 9.81) / 4 = 4414.5 N
 *   Cannon-es spring force = suspensionStiffness * (restLength - length) * chassisMass
 *   => staticSag = 9.81 / (4 * 28.0) = 0.087589 m (8.76 cm natural droop travel!)
 *   => restLength = 0.62 m => staticSuspensionLength = 0.62 - 0.087589 = 0.532411 m
 *   => For exact chassisY = 0.78m and wheelHubY = 0.48m (tire kissing y = 0.00m):
 *      connectionPointLocalY = (0.48 - 0.78) + 0.532411 = +0.232411 m
 *
 * Spare Upward Travel & Bump-Stop proof (maxSuspensionTravel = 0.27 m):
 *   => minSuspensionLength = 0.62 - 0.27 = 0.350 m
 *   => spareUpwardTravel = 0.532411 - 0.350 = +0.1824 m (>= 0.18m before bump-stop!)
 *   => At full bump-stop, hubLocalY = +0.232411 - 0.350 = -0.1176 m (safely below chassis frame!)
 */
export const SUSPENSION_SPEC = {
  suspensionRestLength: 0.62,
  maxSuspensionTravel: 0.27,
  minSuspensionLength: 0.35,
  suspensionStiffness: 28.0,
  primaryStiffness: 28.0,
  bumpStopStartRatio: 0.58,
  bumpStopMaxMultiplier: 3.0,
  dampingCompression: 3.4,
  dampingRelaxation: 5.4,
  bumpStopDampingBoost: 4.2,
  bumpStopAudioThreshold: 0.88,
  bumpStopAudioMinVel: 0.85,
  ledgeFilterMaxUpVel: 1.45,
  ledgeFilterLowSpeedKmh: 12.0,
  rollInfluence: 0.19,
  maxSuspensionForce: 120000,
  connectionPointLocalY: 0.232411,
  customSlidingRotationalSpeed: 22,
  useCustomSlidingRotationalSpeed: true,
};

/**
 * Mechanical Drivetrain, Transfer Case, Diff Lock, Slip Curves & Tire PSI Sidewall Flex
 */
export const DRIVETRAIN_SPEC = {
  baseEngineForce: 5600,
  serviceBrakeForce: 165,
  serviceBrakeTorqueNm: 3800,
  staticHoldBrakeForce: 56,
  staticHoldSpeedThresholdMs: 0.25,
  handholdBrake: 20,
  lowRangeEngineBrakeMax: 84,
  lowRangeEngineBrakeTorqueNm: 1950,

  transferCases: {
    '2H': {
      label: '2H',
      frontSplit: 0.0,
      rearSplit: 1.0,
      torqueMultiplier: 1.0,
      maxSpeedKmh: 55,
      maxReverseKmh: 20,
      engineBrakeFactor: 0.14,
    },
    '4H': {
      label: '4H',
      frontSplit: 0.5,
      rearSplit: 0.5,
      torqueMultiplier: 1.38,
      maxSpeedKmh: 38,
      maxReverseKmh: 16,
      engineBrakeFactor: 0.25,
    },
    '4L': {
      label: '4L',
      frontSplit: 0.5,
      rearSplit: 0.5,
      torqueMultiplier: 2.85,
      maxSpeedKmh: 16,
      maxReverseKmh: 10,
      engineBrakeFactor: 1.0,
    },
  },

  openDiffBleedRatio: 0.88,
  openDiffLoadThreshold: 0.38,

  // Off-road longitudinal slip curve & tyre sidewall flex parameters
  slipMinDenomMs: 0.6,
  rockDirtPeakSlipMin: 0.12,
  rockDirtPeakSlipMax: 0.22,
  mudPaddleSlipMin: 0.35,
  mudPaddleSlipMax: 0.7,
  maxWheelOmegaRadS: 58.0,

  psiMin: 10,
  psiMax: 32,
  psiDefault: 28,
  psiStep: 4,
  frictionSlipAtMaxPsi: 1.65,
  frictionSlipAtMinPsi: 3.15,
  sidewallSquatStartPsi: 16,
  sidewallMaxWidthBoost: 0.08, // +8% sidewall bulge when aired down & heavily loaded
  sidewallMaxVerticalSquat: 0.045, // -4.5% vertical radius flattening under load
  lowPsiRollingBrake: 12.5,
  lowPsiSteerSlowdown: 0.28,
  lowPsiDampingRelief: 0.45,
};

/**
 * Phase 3 Synchronized Heightfield Trail & Surface Specs
 */
export const TERRAIN_SPEC = {
  size: 240,
  halfSize: 120,
  segments: 128, // 129 x 129 vertices, 1.875m grid spacing
  elementSize: 240 / 128,
};

export const SURFACE_SPEC = {
  DIRT: {
    type: 'DIRT',
    label: 'Packed Dirt',
    gripFactor: 1.0,
    rollingDrag: 0.04,
    sinkOffset: 0.0,
  },
  ROCK: {
    type: 'ROCK',
    label: 'Granite Rock',
    gripFactorLowPsi: 1.25, // <= 16 PSI
    gripFactorHighPsi: 0.85, // >= 26 PSI
    rollingDrag: 0.02,
    sinkOffset: 0.0,
  },
  MUD: {
    type: 'MUD',
    label: 'Deep Mud',
    gripFactorHighPsi: 0.65, // 28–32 PSI bogs down
    gripFactorLowPsi: 0.95, // 10–14 PSI digs through
    rollingDrag: 0.36,
    sinkOffset: 0.085, // Clamped 0.06m–0.09m visual mud sinkage ONLY in MUD zones
  },
  WATER: {
    type: 'WATER',
    label: 'Munja River',
    gripFactor: 0.88, // Wet cobble rock grip
    rollingDrag: 0.06, // Hydrodynamic drag handled physically in src/water.js
    sinkOffset: 0.0, // Strict 0.0m sink on rocky riverbed
  },
};

/**
 * Phase 3 River Water Physics, Current & Snorkel Thresholds
 */
export const WATER_SPEC = {
  waterLevel: -0.35, // World Y of Munja River surface
  riverMinX: -118,
  riverMaxX: 118,
  riverMinZ: -38,
  riverMaxZ: 14,
  // 6-point buoyancy tuned so hood-deep water (~1.0–1.2m) offsets 45%–55% of vehicle weight
  maxWeightOffsetRatio: 0.52,
  pointReferenceDepth: 0.62,
  verticalWaterDamping: 420,
  quadraticDragCoeff: 410,
  linearWaterDrag: 260,
  currentSpeedMs: 1.6, // Lateral +X downstream cross-current
  currentActivationDepth: 0.35,
  currentForceGain: 1050,
  snorkelActiveDepth: 0.62, // Hood-deep water threshold -> SNORKEL ACTIVE badge
  hydrolockHoldSeconds: 1.5,
  maxDisplayDepth: 2.0,
};

/**
 * 5 Continuous Off-Road Trail Checkpoints
 */
export const CHECKPOINTS_SPEC = [
  {
    id: 1,
    name: 'Trailhead Camp',
    x: 0,
    z: 82,
    yaw: 0,
    triggerRadius: 9.0,
  },
  {
    id: 2,
    name: 'Boggy Basin',
    x: -14,
    z: 16,
    yaw: -0.22,
    triggerRadius: 9.5,
  },
  {
    id: 3,
    name: 'Munja River Crossing',
    x: 6,
    z: -30,
    yaw: -0.35,
    triggerRadius: 9.5,
  },
  {
    id: 4,
    name: 'Billy Goat Granite Ridge',
    x: 34,
    z: -74,
    yaw: 0.55,
    triggerRadius: 9.5,
  },
  {
    id: 5,
    name: 'Lookout Summit',
    x: 10,
    z: -98,
    yaw: 0.45,
    triggerRadius: 10.5,
  },
];

/**
 * Physics World Constants
 */
export const PHYSICS_SPEC = {
  fixedTimeStep: 1 / 60,
  maxDelta: 0.05,
  maxSubSteps: 4,
  gravity: -9.81,
};

/**
 * Lighting, Atmospheric & Dynamic Sky Constants
 */
export const WORLD_SPEC = {
  arenaSize: 240,
  extendedFloorSize: 760,
  sunElevationDeg: 52,
  sunAzimuthDeg: 165,
  toneMappingExposure: 0.88,
  environmentIntensity: 0.72,
  fogColor: 0x8fbde0,
  fogDensity: 0.0028,
};

export const SKY_TIME_ORDER = ['MORNING', 'AFTERNOON', 'EVENING', 'NIGHT'];

export const SKY_TIME_PRESETS = {
  MORNING: {
    id: 'MORNING',
    label: 'Morning',
    sunElevationDeg: 13,
    sunAzimuthDeg: 75,
    moonElevationDeg: 24,
    moonAzimuthDeg: 255,
    zenithColor: 0x2f5e98,
    midColor: 0x769ec4,
    horizonColor: 0xe6b685,
    groundColor: 0x453b31,
    sunDiscColor: 0xffe0a8,
    lightColor: 0xffcf96,
    lightIntensity: 2.6,
    hemiSkyColor: 0x8ab4dc,
    hemiGroundColor: 0x2c2a24,
    hemiIntensity: 0.54,
    rimColor: 0x8eb8e0,
    rimIntensity: 0.16,
    cloudTopColor: 0xffe4be,
    cloudBottomColor: 0x7a7e92,
    exposure: 0.98,
    envIntensity: 0.72,
    fogDensity: 0.0046,
    starAlpha: 0.12,
    moonAlpha: 0.28,
    isNight: false,
    autoHeadlights: false,
  },
  AFTERNOON: {
    id: 'AFTERNOON',
    label: 'Afternoon',
    sunElevationDeg: 52,
    sunAzimuthDeg: 165,
    moonElevationDeg: -38,
    moonAzimuthDeg: 345,
    zenithColor: 0x1b4e9b,
    midColor: 0x4681c4,
    horizonColor: 0x8fbde0,
    groundColor: 0x5c5444,
    sunDiscColor: 0xfff6e5,
    lightColor: 0xfff4e0,
    lightIntensity: 3.1,
    hemiSkyColor: 0x6ea4d8,
    hemiGroundColor: 0x4a4032,
    hemiIntensity: 0.44,
    rimColor: 0x9ec4e8,
    rimIntensity: 0.14,
    cloudTopColor: 0xe8eff8,
    cloudBottomColor: 0x6d829d,
    exposure: 0.88,
    envIntensity: 0.7,
    fogDensity: 0.0026,
    starAlpha: 0.0,
    moonAlpha: 0.0,
    isNight: false,
    autoHeadlights: false,
  },
  EVENING: {
    id: 'EVENING',
    label: 'Evening',
    sunElevationDeg: 7,
    sunAzimuthDeg: 265,
    moonElevationDeg: 28,
    moonAzimuthDeg: 92,
    zenithColor: 0x182542,
    midColor: 0x7c485a,
    horizonColor: 0xe86f38,
    groundColor: 0x382820,
    sunDiscColor: 0xffa458,
    lightColor: 0xff8e47,
    lightIntensity: 2.8,
    hemiSkyColor: 0x6a5b7a,
    hemiGroundColor: 0x35251a,
    hemiIntensity: 0.42,
    rimColor: 0x7685ad,
    rimIntensity: 0.14,
    cloudTopColor: 0xffad6b,
    cloudBottomColor: 0x4c3749,
    exposure: 0.98,
    envIntensity: 0.66,
    fogDensity: 0.0038,
    starAlpha: 0.42,
    moonAlpha: 0.48,
    isNight: false,
    autoHeadlights: false,
  },
  NIGHT: {
    id: 'NIGHT',
    label: 'Night',
    sunElevationDeg: -24,
    sunAzimuthDeg: 325,
    moonElevationDeg: 36,
    moonAzimuthDeg: 210,
    zenithColor: 0x02050c,
    midColor: 0x050b16,
    horizonColor: 0x0a1424,
    groundColor: 0x05070c,
    sunDiscColor: 0x9fc0f0,
    lightColor: 0x8fb2e8,
    lightIntensity: 0.55,
    hemiSkyColor: 0x1e3358,
    hemiGroundColor: 0x0c1018,
    hemiIntensity: 0.34,
    rimColor: 0x5274a8,
    rimIntensity: 0.12,
    cloudTopColor: 0x304568,
    cloudBottomColor: 0x0b1220,
    exposure: 1.05,
    envIntensity: 0.42,
    fogDensity: 0.0044,
    starAlpha: 1.0,
    moonAlpha: 1.0,
    isNight: true,
    autoHeadlights: true,
  },
};

export const WEATHER_ORDER = ['CLEAR', 'CLOUDY', 'FOGGY', 'RAIN'];

export const WEATHER_PRESETS = {
  CLEAR: {
    id: 'CLEAR',
    label: 'Clear',
    cloudCoverage: 0.22,
    cloudDarkness: 0.0,
    sunScale: 1.0,
    hemiScale: 1.0,
    fogMult: 1.0,
    skyDesaturate: 0.0,
    wetnessTarget: 0.0,
    rainIntensity: 0.0,
    windSpeed: 0.012,
    lightningEnabled: false,
    autoHeadlights: false,
  },
  CLOUDY: {
    id: 'CLOUDY',
    label: 'Cloudy',
    cloudCoverage: 0.58,
    cloudDarkness: 0.24,
    sunScale: 0.72,
    hemiScale: 1.24,
    fogMult: 1.28,
    skyDesaturate: 0.24,
    wetnessTarget: 0.0,
    rainIntensity: 0.0,
    windSpeed: 0.02,
    lightningEnabled: false,
    autoHeadlights: false,
  },
  FOGGY: {
    id: 'FOGGY',
    label: 'Foggy',
    cloudCoverage: 0.76,
    cloudDarkness: 0.32,
    sunScale: 0.52,
    hemiScale: 1.18,
    fogMult: 3.5,
    skyDesaturate: 0.52,
    wetnessTarget: 0.24,
    rainIntensity: 0.0,
    windSpeed: 0.015,
    lightningEnabled: false,
    autoHeadlights: false,
  },
  RAIN: {
    id: 'RAIN',
    label: 'Rain',
    cloudCoverage: 0.9,
    cloudDarkness: 0.58,
    sunScale: 0.38,
    hemiScale: 0.92,
    fogMult: 2.15,
    skyDesaturate: 0.62,
    wetnessTarget: 1.0,
    rainIntensity: 1.0,
    windSpeed: 0.034,
    lightningEnabled: true,
    autoHeadlights: true,
  },
};

export const DEFAULT_SKY_TIME = 'AFTERNOON';
export const DEFAULT_WEATHER = 'CLEAR';

/**
 * Phase 4 Winch Recovery, Survival, Engine RPM, Inclinometer, Audio & Gamepad Specs
 */
export const WINCH_SPEC = {
  maxRangeM: 25.0,
  autoDetachRangeM: 28.0,
  stopReelDistanceM: 2.5,
  pullForceN: 26500,
  upwardLiftRatio: 0.24,
  maxReelSpeedMs: 3.8,
  anchorHitRadiusM: 1.4,
  tapMaxMovePx: 12,
  tapMaxDurationMs: 220,
  cableRadiusM: 0.018,
  maxVisibleIndicators: 16,
};

export const SURVIVAL_SPEC = {
  fuelMax: 100,
  fuelIdleBurnPerSec: 0.045,
  fuelBaseThrottleBurnPerSec: 0.62,
  fuelModeMultipliers: {
    '2H': 1.0,
    '4H': 1.15,
    '4L': 1.4,
  },
  fuelLowThreshold: 20,
  durabilityMax: 100,
  impactSpeedThresholdMs: 5.5,
  impactDamageScale: 4.2,
  impactCooldownSec: 0.45,
  damagedThreshold: 50,
  criticalThreshold: 15,
  damagedTorqueFactor: 0.8,
  criticalTorqueFactor: 0.4,
  damagedSteerPullRad: 0.055,
  serviceRatePerSec: 25.0,
  serviceMaxSpeedKmh: 3.0,
};

export const ENGINE_SPEC = {
  idleRpm: 750,
  maxRpm: 4500,
  redlineRpm: 3900,
};

export const INCLINOMETER_SPEC = {
  amberAngleDeg: 25,
  redAngleDeg: 35,
};

export const AUDIO_SPEC = {
  masterGain: 0.68,
  engineGain: 0.34,
  surfaceGain: 0.25,
  waterGain: 0.26,
  winchGain: 0.16,
  rainGain: 0.2,
  thunderGain: 0.44,
  sfxGain: 0.38,
  underwaterCutoffHz: 450,
  normalCutoffHz: 18000,
  cabinCutoffHz: 1400,
};

export const GAMEPAD_SPEC = {
  stickDeadzone: 0.12,
  triggerDeadzone: 0.06,
};

/**
 * 3D Interior Cockpit & Multi-Camera Specification
 * Flip DRIVER_SIDE between -1 (Left-Hand Drive, matches reference photo 1:1)
 * and +1 (Right-Hand Drive) to mirror steering wheel, binnacle, pedals, headrest, and eye X.
 */
export const DRIVER_SIDE = -1;

export const CAMERA_MODES = ['CHASE', 'COCKPIT', 'BONNET'];

export const COCKPIT_SPEC = {
  driverSide: DRIVER_SIDE,
  // Exact driver eye position in chassis-local coordinates (sillY = 0.78m -> world Y = 1.58m)
  // Positioned 0.52m behind steering wheel center (z = -0.32) for natural panoramic interior framing
  eyeLocal: {
    x: 0.39 * DRIVER_SIDE,
    y: 0.8,
    z: 0.2,
  },
  // Bonnet / Trail-Spotter camera mounted low above windshield base looking down hood & bullbar
  bonnetLocal: {
    x: 0.0,
    y: 0.78,
    z: -0.84,
  },
  cockpitNear: 0.04,
  exteriorNear: 0.25,
  cockpitFovDesktop: 72,
  cockpitFovMobile: 76,
  cockpitFovMin: 56,
  cockpitFovMax: 82,
  cockpitRestPitchDeg: -4.0,
  bonnetFov: 60,
  chaseFov: 52,
  headMaxOffsetM: 0.03,
  freelookMaxYawDeg: 105,
  freelookMinPitchDeg: -28,
  freelookMaxPitchDeg: 25,
  freelookRecenterDelaySec: 2.5,
  steeringWheelMaxDeg: 420,
  clusterUpdateHz: 15,
  infotainmentUpdateHz: 15,
  clusterCloseChaseDistM: 4.5,
};

/**
 * Shared Palette Tokens
 */
export const COLORS = {
  oliveDrab: 0x535e43,
  matteCharcoal: 0x262928,
  matteBlack: 0x181a1a,
  interiorDark: 0x1b1d1f,
  interiorHeadliner: 0x3b3f43,
  interiorTrim: 0x262a2e,
  gunmetalRim: 0x2d3133,
  silverBolt: 0xcbd0d4,
  caliperRed: 0xc42828,
  shackleRed: 0xc82626,
  tractionOrange: 0xe66517,
  jerrycanOlive: 0x3b4731,
  jerrycanRed: 0xb92c24,
  ledWarmWhite: 0xfff5dc,
  tailLightRed: 0xd92525,
};
