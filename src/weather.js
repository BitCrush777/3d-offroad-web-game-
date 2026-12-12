import * as THREE from 'three';
import {
  DEFAULT_SKY_TIME,
  DEFAULT_WEATHER,
  DEVICE,
  SKY_TIME_ORDER,
  SKY_TIME_PRESETS,
  WEATHER_ORDER,
  WEATHER_PRESETS,
} from './config.js';

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sphericalDir(elevDeg, azimDeg, target) {
  const phi = THREE.MathUtils.degToRad(90 - elevDeg);
  const theta = THREE.MathUtils.degToRad(azimDeg);
  return target.setFromSphericalCoords(1, phi, theta).normalize();
}

function lerpAngleDeg(a, b, t) {
  let diff = ((b - a + 540) % 360) - 180;
  return (a + diff * t + 360) % 360;
}

/**
 * Generates a crisp 256x256 procedural Lunar Surface Texture:
 * dark basalt maria, highlands albedo variation, circular shadowed craters & bright ejecta rims.
 */
function createProceduralMoonTextures() {
  const size = 256;
  const rng = makeRng(19690720);

  // 1. Cratered Moon Disc Texture
  const discCanvas = document.createElement('canvas');
  discCanvas.width = size;
  discCanvas.height = size;
  const ctx = discCanvas.getContext('2d');
  const cx = size * 0.5;
  const cy = size * 0.5;
  const radius = size * 0.44;

  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();

  // Base bright lunar regolith with subtle spherical limb shading
  const baseGrad = ctx.createRadialGradient(
    cx - radius * 0.22,
    cy - radius * 0.2,
    radius * 0.08,
    cx,
    cy,
    radius
  );
  baseGrad.addColorStop(0, '#eef3fa');
  baseGrad.addColorStop(0.65, '#cfd8e4');
  baseGrad.addColorStop(0.92, '#9ba8bc');
  baseGrad.addColorStop(1, '#6f7e94');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, size, size);

  // Large dark basalt maria (Mare Tranquillitatis / Imbrium / Serenitatis style patches)
  const maria = [
    { x: -0.22, y: -0.18, rx: 0.34, ry: 0.28, a: 0.36, rot: 0.3 },
    { x: 0.16, y: -0.22, rx: 0.25, ry: 0.2, a: 0.34, rot: -0.4 },
    { x: 0.24, y: 0.04, rx: 0.24, ry: 0.22, a: 0.32, rot: 0.2 },
    { x: -0.06, y: 0.14, rx: 0.28, ry: 0.18, a: 0.24, rot: -0.2 },
    { x: -0.34, y: 0.12, rx: 0.22, ry: 0.26, a: 0.26, rot: 0.6 },
    { x: 0.04, y: -0.02, rx: 0.18, ry: 0.16, a: 0.22, rot: 0.1 },
  ];
  for (let i = 0; i < maria.length; i++) {
    const m = maria[i];
    ctx.save();
    ctx.translate(cx + m.x * radius, cy + m.y * radius);
    ctx.rotate(m.rot);
    const mg = ctx.createRadialGradient(0, 0, radius * 0.02, 0, 0, Math.max(m.rx, m.ry) * radius);
    mg.addColorStop(0, `rgba(66, 76, 94, ${m.a})`);
    mg.addColorStop(0.65, `rgba(82, 92, 110, ${m.a * 0.65})`);
    mg.addColorStop(1, 'rgba(82, 92, 110, 0)');
    ctx.fillStyle = mg;
    ctx.scale(1, m.ry / m.rx);
    ctx.beginPath();
    ctx.arc(0, 0, m.rx * radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Fine regolith mottling
  for (let i = 0; i < 220; i++) {
    const ang = rng() * Math.PI * 2;
    const dist = Math.sqrt(rng()) * radius * 0.96;
    const px = cx + Math.cos(ang) * dist;
    const py = cy + Math.sin(ang) * dist;
    const r = 2 + rng() * 9;
    const dark = rng() < 0.55;
    ctx.fillStyle = dark
      ? `rgba(60, 70, 86, ${0.04 + rng() * 0.09})`
      : `rgba(242, 247, 255, ${0.04 + rng() * 0.08})`;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Shadowed impact craters with bright sunlit ejecta rims
  for (let i = 0; i < 42; i++) {
    const ang = rng() * Math.PI * 2;
    const dist = Math.sqrt(rng()) * radius * 0.88;
    const px = cx + Math.cos(ang) * dist;
    const py = cy + Math.sin(ang) * dist;
    const cr = 2.4 + Math.pow(rng(), 2.2) * 16;

    // Subtle bright ejecta halo on major craters
    if (cr > 8) {
      const ej = ctx.createRadialGradient(px, py, cr * 0.85, px, py, cr * 1.9);
      ej.addColorStop(0, 'rgba(235, 242, 255, 0.24)');
      ej.addColorStop(1, 'rgba(235, 242, 255, 0)');
      ctx.fillStyle = ej;
      ctx.beginPath();
      ctx.arc(px, py, cr * 1.9, 0, Math.PI * 2);
      ctx.fill();
    }

    // Bright upper-left rim highlight
    ctx.strokeStyle = `rgba(245, 250, 255, ${0.26 + rng() * 0.22})`;
    ctx.lineWidth = Math.max(1.0, cr * 0.16);
    ctx.beginPath();
    ctx.arc(px - cr * 0.08, py - cr * 0.08, cr, Math.PI * 0.85, Math.PI * 1.95);
    ctx.stroke();

    // Crater floor shadow
    const cg = ctx.createRadialGradient(
      px - cr * 0.25,
      py - cr * 0.25,
      cr * 0.1,
      px,
      py,
      cr
    );
    cg.addColorStop(0, `rgba(54, 64, 80, ${0.32 + rng() * 0.24})`);
    cg.addColorStop(0.75, `rgba(98, 108, 126, ${0.18 + rng() * 0.14})`);
    cg.addColorStop(1, 'rgba(130, 142, 160, 0.06)');
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.arc(px, py, cr * 0.92, 0, Math.PI * 2);
    ctx.fill();
  }

  // Soft anti-aliased limb feathering
  const edgeGrad = ctx.createRadialGradient(cx, cy, radius * 0.88, cx, cy, radius);
  edgeGrad.addColorStop(0, 'rgba(0,0,0,0)');
  edgeGrad.addColorStop(1, 'rgba(20,28,44,0.32)');
  ctx.fillStyle = edgeGrad;
  ctx.fillRect(0, 0, size, size);
  ctx.restore();

  const discTex = new THREE.CanvasTexture(discCanvas);
  discTex.colorSpace = THREE.SRGBColorSpace;
  discTex.minFilter = THREE.LinearMipmapLinearFilter;
  discTex.magFilter = THREE.LinearFilter;
  discTex.needsUpdate = true;

  // 2. Soft Silver-Blue Atmospheric Moon Halo Glow Texture
  const haloCanvas = document.createElement('canvas');
  haloCanvas.width = 128;
  haloCanvas.height = 128;
  const hctx = haloCanvas.getContext('2d');
  const hg = hctx.createRadialGradient(64, 64, 6, 64, 64, 62);
  hg.addColorStop(0.0, 'rgba(198, 220, 255, 0.62)');
  hg.addColorStop(0.24, 'rgba(148, 184, 240, 0.34)');
  hg.addColorStop(0.55, 'rgba(92, 136, 206, 0.12)');
  hg.addColorStop(1.0, 'rgba(40, 72, 132, 0.0)');
  hctx.fillStyle = hg;
  hctx.fillRect(0, 0, 128, 128);

  const haloTex = new THREE.CanvasTexture(haloCanvas);
  haloTex.colorSpace = THREE.SRGBColorSpace;
  haloTex.needsUpdate = true;

  return { discTex, haloTex };
}

/**
 * Shared GLSL Atmospheric Sky Dome Shader (Zero White Washout)
 * Renders physically grounded Rayleigh + Mie sky gradient, crisp HDR solar disc,
 * golden forward-scattering corona, and warm low-elevation horizon reddening.
 */
const SKY_VERTEX_SHADER = `
  varying vec3 vWorldDir;
  void main() {
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAGMENT_SHADER = `
  uniform vec3 uZenithColor;
  uniform vec3 uMidColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uGroundColor;
  uniform vec3 uSunDir;
  uniform vec3 uSunDiscColor;
  uniform float uSunIntensity;
  uniform float uOvercastDesat;
  uniform float uLightningFlash;

  varying vec3 vWorldDir;

  void main() {
    vec3 dir = normalize(vWorldDir);
    float y = dir.y;

    // 3-band physically calibrated atmospheric gradient (Zenith -> Mid -> Horizon)
    vec3 skyCol;
    if (y >= 0.0) {
      float tLow = smoothstep(0.0, 0.28, y);
      float tHigh = smoothstep(0.18, 0.86, y);
      skyCol = mix(uHorizonColor, uMidColor, tLow);
      skyCol = mix(skyCol, uZenithColor, tHigh);
    } else {
      float tGnd = smoothstep(0.0, -0.22, y);
      skyCol = mix(uHorizonColor, uGroundColor, tGnd);
    }

    // Subtle overcast desaturation when Cloudy / Foggy / Rain
    if (uOvercastDesat > 0.001) {
      float luma = dot(skyCol, vec3(0.299, 0.587, 0.114));
      vec3 mutedSky = vec3(luma * 0.90, luma * 0.93, luma * 0.98);
      skyCol = mix(skyCol, mutedSky, clamp(uOvercastDesat * 0.72, 0.0, 0.82));
    }

    // Real Sun Disc + Mie Forward-Scattering Corona (only when sun is above/near horizon)
    float sunVis = smoothstep(-0.08, 0.06, uSunDir.y) * uSunIntensity;
    if (sunVis > 0.002) {
      float cosTheta = max(dot(dir, normalize(uSunDir)), 0.0);

      // Subtle atmospheric horizon scatter band around sun azimuth
      float lowSunFactor = 1.0 - smoothstep(0.04, 0.34, max(uSunDir.y, 0.0));
      float horizonGlow = pow(cosTheta, 5.0) * (1.0 - smoothstep(0.0, 0.38, max(y, 0.0))) * (0.28 + lowSunFactor * 0.42);
      skyCol += uSunDiscColor * horizonGlow * sunVis * 0.52;

      // Controlled Mie corona halo (kept strictly below bloom threshold so sky stays crisp)
      float mieHalo = pow(cosTheta, 52.0) * 0.32 + pow(cosTheta, 360.0) * 0.48;
      skyCol += uSunDiscColor * mieHalo * sunVis * 0.62;

      // Crisp solar disc (~1.8 deg angular radius => cos(1.8 deg) = 0.99951)
      // Strictly localized HDR peak (> 1.05) so ONLY the solar disc triggers subtle bloom
      float sunDisc = smoothstep(0.99925, 0.99972, cosTheta);
      skyCol += uSunDiscColor * sunDisc * (1.35 * sunVis);
    }

    // Storm lightning atmospheric sky flash
    if (uLightningFlash > 0.001) {
      float upperMask = smoothstep(-0.05, 0.45, y);
      skyCol += vec3(0.52, 0.64, 0.88) * uLightningFlash * upperMask * 0.65;
    }

    gl_FragColor = vec4(max(skyCol, vec3(0.0)), 1.0);
  }
`;

/**
 * Multi-Layer Twinkling Starfield Shaders (Upper Hemisphere + Milky Way Dust Band)
 */
const STAR_VERTEX_SHADER = `
  attribute float aSize;
  attribute float aPhase;
  attribute float aFreq;
  attribute float aBrightness;
  attribute vec3 aColor;

  uniform float uTime;
  uniform float uStarAlpha;
  uniform float uPixelRatio;

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;

    // Gentle organic per-star scintillation
    float twinkle = 0.68 + 0.32 * sin(uTime * aFreq + aPhase);
    // Horizon extinction so stars near ground fade gracefully into atmospheric haze
    float elevFade = smoothstep(0.02, 0.24, normalize(position).y);

    vColor = aColor;
    vAlpha = aBrightness * twinkle * elevFade * uStarAlpha;
    gl_PointSize = clamp(aSize * uPixelRatio * (0.85 + 0.15 * twinkle), 1.0, 5.5);
  }
`;

const STAR_FRAGMENT_SHADER = `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.004) discard;
    vec2 c = gl_PointCoord - 0.5;
    float r2 = dot(c, c);
    if (r2 > 0.25) discard;
    float core = exp(-r2 * 22.0);
    gl_FragColor = vec4(vColor, core * vAlpha);
  }
`;

/**
 * Realistic 3D-Lit Procedural Drifting Cloud Layer (Curved Dome Projection + Warped FBM + Self-Shadowing)
 * Rendered transparently AFTER sky/stars/moon so thick clouds naturally occlude celestial bodies!
 */
const CLOUD_VERTEX_SHADER = `
  varying vec3 vWorldDir;
  void main() {
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const CLOUD_FRAGMENT_SHADER = `
  uniform float uTime;
  uniform vec2 uWindOffset;
  uniform float uCloudCoverage;
  uniform float uCloudDarkness;
  uniform float uCloudOctaves;
  uniform vec3 uLightDir;
  uniform vec3 uCloudTopColor;
  uniform vec3 uCloudBottomColor;
  uniform vec3 uSunDiscColor;
  uniform vec3 uHorizonColor;
  uniform float uIsNight;
  uniform float uLightningFlash;

  varying vec3 vWorldDir;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float cloudFbm(vec2 p) {
    float val = 0.0;
    float amp = 0.52;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 5; i++) {
      if (float(i) >= uCloudOctaves) break;
      val += amp * vnoise(p);
      p = rot * p * 2.04 + vec2(11.3, 7.1);
      amp *= 0.5;
    }
    return val;
  }

  float sampleCloudDensity(vec2 uv) {
    // Soft domain warp for organic cumulus billows & wispy streaks
    vec2 warp = vec2(
      vnoise(uv * 0.55 + uWindOffset * 0.45),
      vnoise(uv * 0.55 - uWindOffset * 0.35 + vec2(5.2, 1.9))
    ) - 0.5;
    float n = cloudFbm(uv + warp * 0.72 + uWindOffset);
    float threshold = mix(0.72, 0.25, clamp(uCloudCoverage, 0.0, 1.0));
    float d = smoothstep(threshold, threshold + 0.34, n);
    return clamp(d, 0.0, 1.0);
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    if (dir.y < 0.015) discard;

    // Curved virtual cloud altitude dome projection (large overhead, foreshortened toward horizon)
    vec2 cloudUv = (dir.xz / (dir.y + 0.14)) * 0.52;
    float density = sampleCloudDensity(cloudUv);
    if (density < 0.005) discard;

    // Directional self-shadowing probe toward Sun or Moon
    vec3 lightDir = normalize(uLightDir);
    vec2 lightStep = lightDir.xz / (max(lightDir.y, 0.18) + 0.26);
    float shadowSample = sampleCloudDensity(cloudUv + lightStep * 0.16);
    float thickSample = sampleCloudDensity(cloudUv + lightStep * 0.34);

    // Beer-Lambert vertical optical transmittance: sunlit bright tops vs darker sculpted bellies
    float opticalDepth = clamp(shadowSample * 0.72 + thickSample * 0.48 + uCloudDarkness * 0.55, 0.0, 1.45);
    float litFactor = clamp(exp(-opticalDepth * 1.45) * 1.15, 0.08, 1.0);

    vec3 darkBottom = uCloudBottomColor * (1.0 - uCloudDarkness * 0.45);
    vec3 brightTop = uCloudTopColor * (1.0 - uCloudDarkness * 0.32);
    vec3 cloudCol = mix(darkBottom, brightTop, litFactor);

    // Henyey-Greenstein forward-scattering silver lining around Sun or Moon
    float cosTheta = max(dot(dir, lightDir), 0.0);
    float g = 0.72;
    float hg = (1.0 - g * g) / pow(max(0.05, 1.0 + g * g - 2.0 * g * cosTheta), 1.5);
    float edgeMask = (1.0 - density * 0.65) * smoothstep(0.02, 0.32, density);
    float silverStrength = mix(0.18, 0.09, uIsNight) * (1.0 - uCloudDarkness * 0.35);
    cloudCol += uSunDiscColor * hg * edgeMask * silverStrength;

    // Storm lightning internal underside glow
    if (uLightningFlash > 0.001) {
      float bellyGlow = smoothstep(0.25, 0.9, density) * (0.45 + 0.55 * (1.0 - litFactor));
      cloudCol += vec3(0.88, 0.94, 1.15) * uLightningFlash * bellyGlow * 1.25;
    }

    // Distance atmospheric horizon fade (seamless blend into fog with zero hard cutoff)
    float horizonFade = smoothstep(0.015, 0.22, dir.y);
    cloudCol = mix(uHorizonColor, cloudCol, smoothstep(0.015, 0.28, dir.y));

    float alpha = clamp(density * horizonFade * mix(0.86, 0.96, uCloudCoverage), 0.0, 0.96);
    gl_FragColor = vec4(cloudCol, alpha);
  }
`;

/**
 * GPU-Driven 3D Falling Rain Streaks (Zero CPU per-drop loop)
 * Wraps seamlessly around uCameraPos inside a 38m x 22m x 38m volume.
 */
const RAIN_VERTEX_SHADER = `
  attribute vec3 aOffset;
  attribute float aSpeed;
  attribute float aEnd;

  uniform float uTime;
  uniform vec3 uCameraPos;
  uniform vec3 uWindVec;
  uniform float uRainIntensity;

  varying float vAlpha;

  void main() {
    vec3 boxSize = vec3(38.0, 22.0, 38.0);
    vec3 halfBox = boxSize * 0.5;

    // Continuously fall & drift with wind, modulo-wrapped cleanly around camera position
    vec3 drifted = aOffset + vec3(
      uWindVec.x * uTime * aSpeed,
      -uTime * aSpeed * 19.5,
      uWindVec.z * uTime * aSpeed
    );
    vec3 rel = mod(drifted - uCameraPos + halfBox, boxSize) - halfBox;
    vec3 worldHead = uCameraPos + rel;

    // Streak tail extends upward and slightly upwind from drop head
    vec3 streakVec = normalize(vec3(-uWindVec.x * 0.22, 1.0, -uWindVec.z * 0.22)) * (0.48 + aSpeed * 0.16);
    vec3 finalPos = worldHead + streakVec * aEnd;

    // Soft fade near box edges & right in front of lens
    float horizDist = length(rel.xz);
    float nearFade = smoothstep(1.6, 4.2, horizDist);
    float farFade = 1.0 - smoothstep(13.0, 18.8, horizDist);
    float vertFade = 1.0 - smoothstep(7.5, 10.8, abs(rel.y));

    vAlpha = nearFade * farFade * vertFade * uRainIntensity * mix(0.68, 0.22, aEnd);
    gl_Position = projectionMatrix * viewMatrix * vec4(finalPos, 1.0);
  }
`;

const RAIN_FRAGMENT_SHADER = `
  uniform vec3 uRainColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.01) discard;
    gl_FragColor = vec4(uRainColor, vAlpha);
  }
`;

function createStarfieldMesh(maxStars) {
  const rng = makeRng(424242);
  const positions = new Float32Array(maxStars * 3);
  const sizes = new Float32Array(maxStars);
  const phases = new Float32Array(maxStars);
  const freqs = new Float32Array(maxStars);
  const brightness = new Float32Array(maxStars);
  const colors = new Float32Array(maxStars * 3);

  const starPalette = [
    new THREE.Color(0xcfe2ff), // Cool blue-white
    new THREE.Color(0xffffff), // Pure white
    new THREE.Color(0xffe4b8), // Warm gold
  ];
  const milkyAxis = new THREE.Vector3(0.42, 0.34, 0.84).normalize();
  const dir = new THREE.Vector3();

  for (let i = 0; i < maxStars; i++) {
    // 26% of stars cluster softly along the arcing Milky Way dust band
    if (i < maxStars * 0.26) {
      const bandAngle = rng() * Math.PI * 2;
      const bandSpread = (rng() + rng() - 1.0) * 0.16;
      const uVec = new THREE.Vector3(-milkyAxis.z, 0, milkyAxis.x).normalize();
      const vVec = new THREE.Vector3().crossVectors(milkyAxis, uVec).normalize();
      dir
        .copy(uVec)
        .multiplyScalar(Math.cos(bandAngle))
        .addScaledVector(vVec, Math.sin(bandAngle))
        .addScaledVector(milkyAxis, bandSpread)
        .normalize();
      if (dir.y < 0.02) dir.y = Math.abs(dir.y) + 0.04;
      dir.normalize();
      brightness[i] = 0.2 + rng() * 0.38;
      sizes[i] = 1.1 + rng() * 1.4;
    } else {
      const u = rng();
      const v = rng();
      const theta = u * Math.PI * 2;
      const sinElev = 0.02 + Math.pow(v, 0.85) * 0.98;
      const cosElev = Math.sqrt(Math.max(0, 1 - sinElev * sinElev));
      dir.set(Math.cos(theta) * cosElev, sinElev, Math.sin(theta) * cosElev);

      const isProminent = rng() < 0.08;
      brightness[i] = isProminent ? 0.82 + rng() * 0.25 : 0.26 + Math.pow(rng(), 1.8) * 0.52;
      sizes[i] = isProminent ? 2.5 + rng() * 1.9 : 1.15 + rng() * 1.45;
    }

    const r = 430;
    positions[i * 3] = dir.x * r;
    positions[i * 3 + 1] = dir.y * r;
    positions[i * 3 + 2] = dir.z * r;

    phases[i] = rng() * Math.PI * 2;
    freqs[i] = 1.1 + rng() * 2.8;

    const tintPick = rng();
    const c = tintPick < 0.36 ? starPalette[0] : tintPick < 0.78 ? starPalette[1] : starPalette[2];
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
  geo.setAttribute('aFreq', new THREE.BufferAttribute(freqs, 1));
  geo.setAttribute('aBrightness', new THREE.BufferAttribute(brightness, 1));
  geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));

  const uniforms = {
    uTime: { value: 0 },
    uStarAlpha: { value: 0 },
    uPixelRatio: { value: typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1 },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: STAR_VERTEX_SHADER,
    fragmentShader: STAR_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false,
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'Weather_Starfield';
  points.renderOrder = -11;
  points.frustumCulled = false;

  return { points, geo, mat, uniforms };
}

function createRainStreaksMesh(maxDrops) {
  const rng = makeRng(808099);
  const vertCount = maxDrops * 2;
  const positions = new Float32Array(vertCount * 3);
  const offsets = new Float32Array(vertCount * 3);
  const speeds = new Float32Array(vertCount);
  const ends = new Float32Array(vertCount);

  for (let i = 0; i < maxDrops; i++) {
    const ox = (rng() - 0.5) * 38;
    const oy = (rng() - 0.5) * 22;
    const oz = (rng() - 0.5) * 38;
    const spd = 0.82 + rng() * 0.42;

    for (let v = 0; v < 2; v++) {
      const idx = i * 2 + v;
      positions[idx * 3] = 0;
      positions[idx * 3 + 1] = 0;
      positions[idx * 3 + 2] = 0;
      offsets[idx * 3] = ox;
      offsets[idx * 3 + 1] = oy;
      offsets[idx * 3 + 2] = oz;
      speeds[idx] = spd;
      ends[idx] = v; // 0 = head, 1 = tail
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aOffset', new THREE.BufferAttribute(offsets, 3));
  geo.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));
  geo.setAttribute('aEnd', new THREE.BufferAttribute(ends, 1));

  const uniforms = {
    uTime: { value: 0 },
    uCameraPos: { value: new THREE.Vector3() },
    uWindVec: { value: new THREE.Vector3(3.2, 0, 1.4) },
    uRainIntensity: { value: 0 },
    uRainColor: { value: new THREE.Color(0xc8d8eb) },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: RAIN_VERTEX_SHADER,
    fragmentShader: RAIN_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    fog: false,
  });

  const lines = new THREE.LineSegments(geo, mat);
  lines.name = 'Weather_RainStreaks';
  lines.renderOrder = 6;
  lines.frustumCulled = false;
  lines.visible = false;

  return { lines, geo, mat, uniforms };
}

/**
 * Dynamic Sky, Time-of-Day & Weather Engine
 *
 * Replaces washed-out default Sky with:
 *  - Custom calibrated GLSL atmospheric sky dome (zero white washout)
 *  - Real sun disc + Mie corona, 256px procedural cratered moon, and twinkling starfield + Milky Way
 *  - 3D-lit drifting curved-dome procedural clouds with directional self-shadowing & silver lining
 *  - Independent Morning/Afternoon/Evening/Night + Clear/Cloudy/Foggy/Rain presets + Auto Cycle
 *  - GPU-driven 3D falling rain streaks, storm lightning flashes, and cached PMREM IBL reflections
 */
export function createWeatherSystem(scene, renderer, { onThunder = null, onStateChange = null } = {}) {
  const maxStars = DEVICE.isMobile ? 900 : 2000;
  const maxRain = DEVICE.isMobile ? 450 : 1200;

  // Celestial anchor group follows camera X/Z so sky, stars & moon have infinite parallax
  const skyAnchor = new THREE.Group();
  skyAnchor.name = 'Weather_SkyAnchor';
  scene.add(skyAnchor);

  // 1. Custom Atmospheric Sky Dome (renderOrder = -12)
  const skyGeo = new THREE.SphereGeometry(440, 32, 20);
  const skyUniforms = {
    uZenithColor: { value: new THREE.Color(SKY_TIME_PRESETS[DEFAULT_SKY_TIME].zenithColor) },
    uMidColor: { value: new THREE.Color(SKY_TIME_PRESETS[DEFAULT_SKY_TIME].midColor) },
    uHorizonColor: { value: new THREE.Color(SKY_TIME_PRESETS[DEFAULT_SKY_TIME].horizonColor) },
    uGroundColor: { value: new THREE.Color(SKY_TIME_PRESETS[DEFAULT_SKY_TIME].groundColor) },
    uSunDir: { value: new THREE.Vector3(0.4, 0.78, -0.45).normalize() },
    uSunDiscColor: { value: new THREE.Color(SKY_TIME_PRESETS[DEFAULT_SKY_TIME].sunDiscColor) },
    uSunIntensity: { value: 1.0 },
    uOvercastDesat: { value: 0.0 },
    uLightningFlash: { value: 0.0 },
  };
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyUniforms,
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: SKY_FRAGMENT_SHADER,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.name = 'Weather_SkyDome';
  skyDome.renderOrder = -12;
  skyDome.frustumCulled = false;
  skyAnchor.add(skyDome);

  // 2. Multi-Layer Twinkling Starfield + Milky Way Band (renderOrder = -11)
  const starfield = createStarfieldMesh(maxStars);
  skyAnchor.add(starfield.points);

  // 3. Procedural Cratered Moon Billboard + Silver-Blue Halo (renderOrder = -10)
  const moonTex = createProceduralMoonTextures();
  const moonGroup = new THREE.Group();
  moonGroup.name = 'Weather_Moon';
  moonGroup.renderOrder = -10;

  const moonHaloGeo = new THREE.PlaneGeometry(86, 86);
  const moonHaloMat = new THREE.MeshBasicMaterial({
    map: moonTex.haloTex,
    color: 0xaecbff,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  const moonHaloMesh = new THREE.Mesh(moonHaloGeo, moonHaloMat);
  moonHaloMesh.renderOrder = -10;
  moonHaloMesh.position.z = -0.5;
  moonGroup.add(moonHaloMesh);

  const moonDiscGeo = new THREE.PlaneGeometry(24, 24);
  const moonDiscMat = new THREE.MeshBasicMaterial({
    map: moonTex.discTex,
    color: 0xe6effc,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
    fog: false,
  });
  const moonDiscMesh = new THREE.Mesh(moonDiscGeo, moonDiscMat);
  moonDiscMesh.renderOrder = -10;
  moonGroup.add(moonDiscMesh);
  skyAnchor.add(moonGroup);

  // 4. 3D-Lit Procedural Drifting Cloud Dome (renderOrder = -9, occludes stars & moon naturally!)
  const cloudGeo = new THREE.SphereGeometry(410, 32, 18, 0, Math.PI * 2, 0, Math.PI * 0.52);
  const cloudUniforms = {
    uTime: { value: 0 },
    uWindOffset: { value: new THREE.Vector2(0, 0) },
    uCloudCoverage: { value: WEATHER_PRESETS[DEFAULT_WEATHER].cloudCoverage },
    uCloudDarkness: { value: WEATHER_PRESETS[DEFAULT_WEATHER].cloudDarkness },
    uCloudOctaves: { value: DEVICE.isMobile ? 3.0 : 5.0 },
    uLightDir: { value: new THREE.Vector3(0.4, 0.78, -0.45).normalize() },
    uCloudTopColor: { value: new THREE.Color(SKY_TIME_PRESETS[DEFAULT_SKY_TIME].cloudTopColor) },
    uCloudBottomColor: { value: new THREE.Color(SKY_TIME_PRESETS[DEFAULT_SKY_TIME].cloudBottomColor) },
    uSunDiscColor: { value: new THREE.Color(SKY_TIME_PRESETS[DEFAULT_SKY_TIME].sunDiscColor) },
    uHorizonColor: { value: new THREE.Color(SKY_TIME_PRESETS[DEFAULT_SKY_TIME].horizonColor) },
    uIsNight: { value: 0.0 },
    uLightningFlash: { value: 0.0 },
  };
  const cloudMat = new THREE.ShaderMaterial({
    uniforms: cloudUniforms,
    vertexShader: CLOUD_VERTEX_SHADER,
    fragmentShader: CLOUD_FRAGMENT_SHADER,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    fog: false,
  });
  const cloudDome = new THREE.Mesh(cloudGeo, cloudMat);
  cloudDome.name = 'Weather_CloudDome';
  cloudDome.renderOrder = -9;
  cloudDome.frustumCulled = false;
  skyAnchor.add(cloudDome);

  // 5. GPU-Driven 3D Falling Rain Streaks (renderOrder = 6)
  const rain = createRainStreaksMesh(maxRain);
  scene.add(rain.lines);

  // 6. Dedicated Mini Environment Scene + Cached PMREMGenerator for Real-Time IBL Reflections
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envSkyGeo = new THREE.SphereGeometry(60, 20, 14);
  const envSkyMat = new THREE.ShaderMaterial({
    uniforms: skyUniforms, // Shares live sky uniforms cleanly
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: SKY_FRAGMENT_SHADER,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  const envSkyMesh = new THREE.Mesh(envSkyGeo, envSkyMat);
  envScene.add(envSkyMesh);

  const envFloorGeo = new THREE.PlaneGeometry(120, 120);
  envFloorGeo.rotateX(-Math.PI / 2);
  const envFloorMat = new THREE.MeshBasicMaterial({ color: 0x4a4236 });
  const envFloorMesh = new THREE.Mesh(envFloorGeo, envFloorMat);
  envFloorMesh.position.y = -2;
  envScene.add(envFloorMesh);

  let currentEnvRT = null;
  let iblDirty = true;
  let iblAutoTimer = 0;

  function bakeEnvironmentIBL() {
    if (!pmremGenerator || !renderer) return;
    try {
      envFloorMat.color.copy(skyUniforms.uGroundColor.value);
      const nextRT = pmremGenerator.fromScene(envScene, 0.03);
      scene.environment = nextRT.texture;
      if (currentEnvRT) {
        currentEnvRT.dispose();
      }
      currentEnvRT = nextRT;
    } catch {
      // Safe fallback in headless unit test environments without WebGL context
    }
    iblDirty = false;
  }

  // ---------------------------------------------------------------------------
  // Blended Atmospheric State & Smooth 1.2s Preset Transitions
  // ---------------------------------------------------------------------------
  let activeTimeId = DEFAULT_SKY_TIME;
  let activeWeatherId = DEFAULT_WEATHER;
  let autoCycle = false;
  let cyclePhase = 1.0; // 0=Morning, 1=Afternoon, 2=Evening, 3=Night (wraps smoothly 0..4)

  // Live blended values (Zero GC pre-allocated colors & vectors)
  const state = {
    timePreset: activeTimeId,
    timeLabel: SKY_TIME_PRESETS[activeTimeId].label,
    weatherPreset: activeWeatherId,
    weatherLabel: WEATHER_PRESETS[activeWeatherId].label,
    autoCycle: false,

    sunElevationDeg: SKY_TIME_PRESETS[activeTimeId].sunElevationDeg,
    sunAzimuthDeg: SKY_TIME_PRESETS[activeTimeId].sunAzimuthDeg,
    moonElevationDeg: SKY_TIME_PRESETS[activeTimeId].moonElevationDeg,
    moonAzimuthDeg: SKY_TIME_PRESETS[activeTimeId].moonAzimuthDeg,

    sunDir: new THREE.Vector3(),
    moonDir: new THREE.Vector3(),
    activeLightDir: new THREE.Vector3(),

    zenithColor: new THREE.Color(SKY_TIME_PRESETS[activeTimeId].zenithColor),
    midColor: new THREE.Color(SKY_TIME_PRESETS[activeTimeId].midColor),
    horizonColor: new THREE.Color(SKY_TIME_PRESETS[activeTimeId].horizonColor),
    groundColor: new THREE.Color(SKY_TIME_PRESETS[activeTimeId].groundColor),
    sunDiscColor: new THREE.Color(SKY_TIME_PRESETS[activeTimeId].sunDiscColor),

    lightColor: new THREE.Color(SKY_TIME_PRESETS[activeTimeId].lightColor),
    lightIntensity: SKY_TIME_PRESETS[activeTimeId].lightIntensity,
    hemiSkyColor: new THREE.Color(SKY_TIME_PRESETS[activeTimeId].hemiSkyColor),
    hemiGroundColor: new THREE.Color(SKY_TIME_PRESETS[activeTimeId].hemiGroundColor),
    hemiIntensity: SKY_TIME_PRESETS[activeTimeId].hemiIntensity,
    rimColor: new THREE.Color(SKY_TIME_PRESETS[activeTimeId].rimColor),
    rimIntensity: SKY_TIME_PRESETS[activeTimeId].rimIntensity,

    cloudTopColor: new THREE.Color(SKY_TIME_PRESETS[activeTimeId].cloudTopColor),
    cloudBottomColor: new THREE.Color(SKY_TIME_PRESETS[activeTimeId].cloudBottomColor),
    cloudCoverage: WEATHER_PRESETS[activeWeatherId].cloudCoverage,
    cloudDarkness: WEATHER_PRESETS[activeWeatherId].cloudDarkness,
    overcastDesat: WEATHER_PRESETS[activeWeatherId].skyDesaturate,

    fogColor: new THREE.Color(SKY_TIME_PRESETS[activeTimeId].horizonColor),
    fogDensity: SKY_TIME_PRESETS[activeTimeId].fogDensity,
    exposure: SKY_TIME_PRESETS[activeTimeId].exposure,
    envIntensity: SKY_TIME_PRESETS[activeTimeId].envIntensity,

    starAlpha: SKY_TIME_PRESETS[activeTimeId].starAlpha,
    moonAlpha: SKY_TIME_PRESETS[activeTimeId].moonAlpha,
    wetness: WEATHER_PRESETS[activeWeatherId].wetnessTarget,
    rainIntensity: WEATHER_PRESETS[activeWeatherId].rainIntensity,
    windSpeed: WEATHER_PRESETS[activeWeatherId].windSpeed,
    lightningFlash: 0,
    isNight: SKY_TIME_PRESETS[activeTimeId].isNight,
    nightFactor: 0,
    autoHeadlightsWanted: false,
  };

  // Scratch target objects for zero-GC interpolation
  const _tgtZenith = new THREE.Color();
  const _tgtMid = new THREE.Color();
  const _tgtHorizon = new THREE.Color();
  const _tgtGround = new THREE.Color();
  const _tgtSunDisc = new THREE.Color();
  const _tgtLight = new THREE.Color();
  const _tgtHemiSky = new THREE.Color();
  const _tgtHemiGround = new THREE.Color();
  const _tgtRim = new THREE.Color();
  const _tgtCloudTop = new THREE.Color();
  const _tgtCloudBot = new THREE.Color();
  const _tmpColor = new THREE.Color();

  // Transition progress tracker (0 -> 1 over ~1.2s)
  let transitionElapsed = 1.2;
  let iblPostTransitionPending = false;

  // Lightning & delayed thunder state
  let nextLightningCooldown = 14 + Math.random() * 10;
  let lightningEnvelopeTimer = -1;
  let pendingThunderTimer = -1;
  let pendingThunderIntensity = 0.8;

  // Compute blended target time profile (either fixed preset or continuous auto-cycle)
  function resolveTimeSample(out) {
    if (!autoCycle) {
      const p = SKY_TIME_PRESETS[activeTimeId];
      out.sunElevationDeg = p.sunElevationDeg;
      out.sunAzimuthDeg = p.sunAzimuthDeg;
      out.moonElevationDeg = p.moonElevationDeg;
      out.moonAzimuthDeg = p.moonAzimuthDeg;
      _tgtZenith.setHex(p.zenithColor);
      _tgtMid.setHex(p.midColor);
      _tgtHorizon.setHex(p.horizonColor);
      _tgtGround.setHex(p.groundColor);
      _tgtSunDisc.setHex(p.sunDiscColor);
      _tgtLight.setHex(p.lightColor);
      _tgtHemiSky.setHex(p.hemiSkyColor);
      _tgtHemiGround.setHex(p.hemiGroundColor);
      _tgtRim.setHex(p.rimColor);
      _tgtCloudTop.setHex(p.cloudTopColor);
      _tgtCloudBot.setHex(p.cloudBottomColor);
      out.lightIntensity = p.lightIntensity;
      out.hemiIntensity = p.hemiIntensity;
      out.rimIntensity = p.rimIntensity;
      out.exposure = p.exposure;
      out.envIntensity = p.envIntensity;
      out.fogDensity = p.fogDensity;
      out.starAlpha = p.starAlpha;
      out.moonAlpha = p.moonAlpha;
      out.nightFactor = p.isNight ? 1.0 : 0.0;
      return;
    }

    const wrapped = ((cyclePhase % 4) + 4) % 4;
    const idxA = Math.floor(wrapped);
    const idxB = (idxA + 1) % 4;
    const frac = wrapped - idxA;
    const smoothT = frac * frac * (3 - 2 * frac);

    const pA = SKY_TIME_PRESETS[SKY_TIME_ORDER[idxA]];
    const pB = SKY_TIME_PRESETS[SKY_TIME_ORDER[idxB]];

    // Update display label to nearest time phase
    const nearestIdx = Math.round(wrapped) % 4;
    const nearestId = SKY_TIME_ORDER[nearestIdx];
    if (nearestId !== activeTimeId) {
      activeTimeId = nearestId;
      state.timePreset = nearestId;
      state.timeLabel = SKY_TIME_PRESETS[nearestId].label;
      onStateChange?.(state);
    }

    out.sunElevationDeg = THREE.MathUtils.lerp(pA.sunElevationDeg, pB.sunElevationDeg, smoothT);
    out.sunAzimuthDeg = lerpAngleDeg(pA.sunAzimuthDeg, pB.sunAzimuthDeg, smoothT);
    out.moonElevationDeg = THREE.MathUtils.lerp(pA.moonElevationDeg, pB.moonElevationDeg, smoothT);
    out.moonAzimuthDeg = lerpAngleDeg(pA.moonAzimuthDeg, pB.moonAzimuthDeg, smoothT);

    _tgtZenith.setHex(pA.zenithColor).lerp(_tmpColor.setHex(pB.zenithColor), smoothT);
    _tgtMid.setHex(pA.midColor).lerp(_tmpColor.setHex(pB.midColor), smoothT);
    _tgtHorizon.setHex(pA.horizonColor).lerp(_tmpColor.setHex(pB.horizonColor), smoothT);
    _tgtGround.setHex(pA.groundColor).lerp(_tmpColor.setHex(pB.groundColor), smoothT);
    _tgtSunDisc.setHex(pA.sunDiscColor).lerp(_tmpColor.setHex(pB.sunDiscColor), smoothT);
    _tgtLight.setHex(pA.lightColor).lerp(_tmpColor.setHex(pB.lightColor), smoothT);
    _tgtHemiSky.setHex(pA.hemiSkyColor).lerp(_tmpColor.setHex(pB.hemiSkyColor), smoothT);
    _tgtHemiGround.setHex(pA.hemiGroundColor).lerp(_tmpColor.setHex(pB.hemiGroundColor), smoothT);
    _tgtRim.setHex(pA.rimColor).lerp(_tmpColor.setHex(pB.rimColor), smoothT);
    _tgtCloudTop.setHex(pA.cloudTopColor).lerp(_tmpColor.setHex(pB.cloudTopColor), smoothT);
    _tgtCloudBot.setHex(pA.cloudBottomColor).lerp(_tmpColor.setHex(pB.cloudBottomColor), smoothT);

    out.lightIntensity = THREE.MathUtils.lerp(pA.lightIntensity, pB.lightIntensity, smoothT);
    out.hemiIntensity = THREE.MathUtils.lerp(pA.hemiIntensity, pB.hemiIntensity, smoothT);
    out.rimIntensity = THREE.MathUtils.lerp(pA.rimIntensity, pB.rimIntensity, smoothT);
    out.exposure = THREE.MathUtils.lerp(pA.exposure, pB.exposure, smoothT);
    out.envIntensity = THREE.MathUtils.lerp(pA.envIntensity, pB.envIntensity, smoothT);
    out.fogDensity = THREE.MathUtils.lerp(pA.fogDensity, pB.fogDensity, smoothT);
    out.starAlpha = THREE.MathUtils.lerp(pA.starAlpha, pB.starAlpha, smoothT);
    out.moonAlpha = THREE.MathUtils.lerp(pA.moonAlpha, pB.moonAlpha, smoothT);
    out.nightFactor = THREE.MathUtils.lerp(pA.isNight ? 1 : 0, pB.isNight ? 1 : 0, smoothT);
  }

  const _timeSample = {
    sunElevationDeg: 52,
    sunAzimuthDeg: 165,
    moonElevationDeg: -38,
    moonAzimuthDeg: 345,
    lightIntensity: 3.1,
    hemiIntensity: 0.44,
    rimIntensity: 0.14,
    exposure: 0.88,
    envIntensity: 0.7,
    fogDensity: 0.0026,
    starAlpha: 0,
    moonAlpha: 0,
    nightFactor: 0,
  };

  function syncShaderUniforms(cameraPos) {
    // 1. Update Sun, Moon & Active Directional Light Vectors
    sphericalDir(state.sunElevationDeg, state.sunAzimuthDeg, state.sunDir);
    sphericalDir(state.moonElevationDeg, state.moonAzimuthDeg, state.moonDir);

    if (state.nightFactor > 0.5 || state.sunDir.y < 0.03) {
      state.activeLightDir.copy(state.moonDir);
      if (state.activeLightDir.y < 0.18) {
        state.activeLightDir.y = 0.18;
        state.activeLightDir.normalize();
      }
    } else {
      state.activeLightDir.copy(state.sunDir);
      if (state.activeLightDir.y < 0.1) {
        state.activeLightDir.y = 0.1;
        state.activeLightDir.normalize();
      }
    }

    // 2. Sky Dome Uniforms
    skyUniforms.uZenithColor.value.copy(state.zenithColor);
    skyUniforms.uMidColor.value.copy(state.midColor);
    skyUniforms.uHorizonColor.value.copy(state.horizonColor);
    skyUniforms.uGroundColor.value.copy(state.groundColor);
    skyUniforms.uSunDir.value.copy(state.sunDir);
    skyUniforms.uSunDiscColor.value.copy(state.sunDiscColor);
    skyUniforms.uSunIntensity.value = clamp(1.0 - state.cloudDarkness * 0.85, 0.14, 1.0);
    skyUniforms.uOvercastDesat.value = state.overcastDesat;
    skyUniforms.uLightningFlash.value = state.lightningFlash;

    // 3. Horizon-Matched Fog Color (never pure #ffffff)
    state.fogColor.copy(state.horizonColor);
    if (state.overcastDesat > 0.01) {
      const luma =
        state.fogColor.r * 0.299 + state.fogColor.g * 0.587 + state.fogColor.b * 0.114;
      _tmpColor.setRGB(luma * 0.88, luma * 0.91, luma * 0.95);
      state.fogColor.lerp(_tmpColor, clamp(state.overcastDesat * 0.65, 0, 0.78));
    }

    // 4. Starfield Alpha (fades cleanly by sun elevation & thick storm overcast)
    const starVis = clamp(state.starAlpha * (1.0 - state.cloudDarkness * 0.72), 0, 1);
    starfield.uniforms.uStarAlpha.value = starVis;
    starfield.points.visible = starVis > 0.008;

    // 5. Moon Billboard Position, Orientation & Visibility
    const moonElevFade = smoothstepJS(-0.02, 0.1, state.moonDir.y);
    const moonVis = clamp(state.moonAlpha * moonElevFade * (1.0 - state.cloudDarkness * 0.6), 0, 1);
    moonGroup.visible = moonVis > 0.01;
    if (moonGroup.visible) {
      moonGroup.position.copy(state.moonDir).multiplyScalar(420);
      skyAnchor.updateMatrixWorld(false);
      if (cameraPos) {
        moonGroup.lookAt(cameraPos.x, cameraPos.y, cameraPos.z);
      } else {
        moonGroup.lookAt(0, 0, 0);
      }
      moonDiscMat.opacity = moonVis * 0.96;
      moonHaloMat.opacity = moonVis * 0.72;
    }

    // 6. 3D-Lit Cloud Dome Uniforms
    cloudUniforms.uCloudCoverage.value = state.cloudCoverage;
    cloudUniforms.uCloudDarkness.value = state.cloudDarkness;
    cloudUniforms.uLightDir.value.copy(state.activeLightDir);
    cloudUniforms.uCloudTopColor.value.copy(state.cloudTopColor);
    cloudUniforms.uCloudBottomColor.value.copy(state.cloudBottomColor);
    cloudUniforms.uSunDiscColor.value.copy(state.sunDiscColor);
    cloudUniforms.uHorizonColor.value.copy(state.fogColor);
    cloudUniforms.uIsNight.value = state.nightFactor;
    cloudUniforms.uLightningFlash.value = state.lightningFlash;

    // 7. Rain Streaks Visibility & Tint
    rain.uniforms.uRainIntensity.value = state.rainIntensity;
    rain.lines.visible = state.rainIntensity > 0.02;
    if (rain.lines.visible) {
      const rainBrightness = THREE.MathUtils.lerp(0.84, 0.44, state.nightFactor) + state.lightningFlash * 0.4;
      rain.uniforms.uRainColor.value.setRGB(
        rainBrightness * 0.88,
        rainBrightness * 0.94,
        rainBrightness
      );
    }
  }

  function smoothstepJS(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  // Apply initial default state immediately (snap on startup, zero white flash!)
  resolveTimeSample(_timeSample);
  state.zenithColor.copy(_tgtZenith);
  state.midColor.copy(_tgtMid);
  state.horizonColor.copy(_tgtHorizon);
  state.groundColor.copy(_tgtGround);
  state.sunDiscColor.copy(_tgtSunDisc);
  state.lightColor.copy(_tgtLight);
  state.hemiSkyColor.copy(_tgtHemiSky);
  state.hemiGroundColor.copy(_tgtHemiGround);
  state.rimColor.copy(_tgtRim);
  state.cloudTopColor.copy(_tgtCloudTop);
  state.cloudBottomColor.copy(_tgtCloudBot);
  syncShaderUniforms(null);
  bakeEnvironmentIBL();

  // ---------------------------------------------------------------------------
  // Public Preset & Graphics Tier API
  // ---------------------------------------------------------------------------
  function setTimePreset(id, disableAuto = true) {
    if (!SKY_TIME_PRESETS[id]) return;
    if (disableAuto) {
      autoCycle = false;
      state.autoCycle = false;
    }
    activeTimeId = id;
    cyclePhase = SKY_TIME_ORDER.indexOf(id);
    state.timePreset = id;
    state.timeLabel = SKY_TIME_PRESETS[id].label;
    transitionElapsed = 0;
    iblDirty = true;
    iblPostTransitionPending = true;
    onStateChange?.(state);
  }

  function cycleTimePreset() {
    const idx = SKY_TIME_ORDER.indexOf(activeTimeId);
    const next = SKY_TIME_ORDER[(idx + 1) % SKY_TIME_ORDER.length];
    setTimePreset(next, true);
    return next;
  }

  function setWeatherPreset(id) {
    if (!WEATHER_PRESETS[id]) return;
    activeWeatherId = id;
    state.weatherPreset = id;
    state.weatherLabel = WEATHER_PRESETS[id].label;
    transitionElapsed = 0;
    iblDirty = true;
    iblPostTransitionPending = true;
    if (id === 'RAIN') {
      // Trigger first lightning within 6–12s so storm atmosphere feels alive right away
      nextLightningCooldown = 6 + Math.random() * 6;
    } else {
      lightningEnvelopeTimer = -1;
      pendingThunderTimer = -1;
      state.lightningFlash = 0;
    }
    onStateChange?.(state);
  }

  function cycleWeatherPreset() {
    const idx = WEATHER_ORDER.indexOf(activeWeatherId);
    const next = WEATHER_ORDER[(idx + 1) % WEATHER_ORDER.length];
    setWeatherPreset(next);
    return next;
  }

  function setAutoCycle(enabled) {
    autoCycle = Boolean(enabled);
    state.autoCycle = autoCycle;
    if (autoCycle) {
      cyclePhase = SKY_TIME_ORDER.indexOf(activeTimeId);
      iblAutoTimer = 0;
    }
    onStateChange?.(state);
  }

  function toggleAutoCycle() {
    setAutoCycle(!autoCycle);
    return autoCycle;
  }

  function setGraphicsTier(meta) {
    if (!meta) return;
    cloudUniforms.uCloudOctaves.value = Number(meta.cloudOctaves ?? (DEVICE.isMobile ? 3 : 5));
    const targetStars = Math.min(maxStars, Number(meta.starCount ?? maxStars));
    starfield.geo.setDrawRange(0, targetStars);
    const targetRain = Math.min(maxRain, Number(meta.rainCount ?? maxRain));
    rain.geo.setDrawRange(0, targetRain * 2);
  }

  /**
   * Per-frame atmosphere update:
   *  - Advances smooth 1.2s preset transitions & optional Auto Cycle
   *  - Scrolls clouds, twinkles stars, updates GPU rain volume around camera
   *  - Triggers occasional double-flicker storm lightning + delayed thunder callback
   *  - Syncs renderer exposure, world lights/fog, terrain wetness & water sky reflections
   */
  function update(dt, cameraPos, { world = null, terrain = null, water = null } = {}) {
    const safeDt = clamp(dt, 0.001, 0.05);

    // Anchor sky dome, stars & moon at camera X/Z for infinite horizon parallax
    if (cameraPos) {
      skyAnchor.position.set(cameraPos.x, 0, cameraPos.z);
      rain.uniforms.uCameraPos.value.copy(cameraPos);
    }

    // Advance optional continuous Day/Night Auto Cycle (~140s full revolution)
    if (autoCycle) {
      cyclePhase = (cyclePhase + safeDt * (4.0 / 140.0)) % 4.0;
      iblAutoTimer += safeDt;
      if (iblAutoTimer >= 8.0) {
        iblAutoTimer = 0;
        iblDirty = true;
      }
    }

    // Smooth exponential interpolation (~1.2s preset blend)
    const blend = 1.0 - Math.exp(-safeDt * 3.1);
    const weatherSpec = WEATHER_PRESETS[activeWeatherId];
    resolveTimeSample(_timeSample);

    state.sunElevationDeg = THREE.MathUtils.lerp(state.sunElevationDeg, _timeSample.sunElevationDeg, blend);
    state.sunAzimuthDeg = lerpAngleDeg(state.sunAzimuthDeg, _timeSample.sunAzimuthDeg, blend);
    state.moonElevationDeg = THREE.MathUtils.lerp(state.moonElevationDeg, _timeSample.moonElevationDeg, blend);
    state.moonAzimuthDeg = lerpAngleDeg(state.moonAzimuthDeg, _timeSample.moonAzimuthDeg, blend);

    state.zenithColor.lerp(_tgtZenith, blend);
    state.midColor.lerp(_tgtMid, blend);
    state.horizonColor.lerp(_tgtHorizon, blend);
    state.groundColor.lerp(_tgtGround, blend);
    state.sunDiscColor.lerp(_tgtSunDisc, blend);
    state.lightColor.lerp(_tgtLight, blend);
    state.hemiSkyColor.lerp(_tgtHemiSky, blend);
    state.hemiGroundColor.lerp(_tgtHemiGround, blend);
    state.rimColor.lerp(_tgtRim, blend);
    state.cloudTopColor.lerp(_tgtCloudTop, blend);
    state.cloudBottomColor.lerp(_tgtCloudBot, blend);

    state.cloudCoverage = THREE.MathUtils.lerp(state.cloudCoverage, weatherSpec.cloudCoverage, blend);
    state.cloudDarkness = THREE.MathUtils.lerp(state.cloudDarkness, weatherSpec.cloudDarkness, blend);
    state.overcastDesat = THREE.MathUtils.lerp(state.overcastDesat, weatherSpec.skyDesaturate, blend);
    state.windSpeed = THREE.MathUtils.lerp(state.windSpeed, weatherSpec.windSpeed, blend);
    state.rainIntensity = THREE.MathUtils.lerp(state.rainIntensity, weatherSpec.rainIntensity, blend);

    // Wetness builds during Rain/Fog and dries naturally when Clear/Cloudy
    const wetRate = weatherSpec.wetnessTarget > state.wetness ? safeDt * 0.45 : safeDt * 0.14;
    state.wetness = THREE.MathUtils.lerp(state.wetness, weatherSpec.wetnessTarget, clamp(wetRate, 0, 1));

    const targetLightInt = _timeSample.lightIntensity * weatherSpec.sunScale;
    const targetHemiInt = _timeSample.hemiIntensity * weatherSpec.hemiScale;
    const targetFogDens = _timeSample.fogDensity * weatherSpec.fogMult;
    const targetEnvInt = _timeSample.envIntensity * THREE.MathUtils.lerp(1.0, 0.72, weatherSpec.cloudDarkness);

    state.lightIntensity = THREE.MathUtils.lerp(state.lightIntensity, targetLightInt, blend);
    state.hemiIntensity = THREE.MathUtils.lerp(state.hemiIntensity, targetHemiInt, blend);
    state.rimIntensity = THREE.MathUtils.lerp(state.rimIntensity, _timeSample.rimIntensity, blend);
    state.fogDensity = THREE.MathUtils.lerp(state.fogDensity, targetFogDens, blend);
    state.exposure = clamp(THREE.MathUtils.lerp(state.exposure, _timeSample.exposure, blend), 0.78, 1.12);
    state.envIntensity = THREE.MathUtils.lerp(state.envIntensity, targetEnvInt, blend);
    state.starAlpha = THREE.MathUtils.lerp(state.starAlpha, _timeSample.starAlpha, blend);
    state.moonAlpha = THREE.MathUtils.lerp(state.moonAlpha, _timeSample.moonAlpha, blend);
    state.nightFactor = THREE.MathUtils.lerp(state.nightFactor, _timeSample.nightFactor, blend);
    state.isNight = state.nightFactor > 0.45;
    state.autoHeadlightsWanted = state.isNight || weatherSpec.autoHeadlights;

    // Animate cloud drift, star twinkling & GPU rain streaks
    starfield.uniforms.uTime.value += safeDt;
    cloudUniforms.uTime.value += safeDt;
    cloudUniforms.uWindOffset.value.x += safeDt * state.windSpeed;
    cloudUniforms.uWindOffset.value.y += safeDt * state.windSpeed * 0.42;
    rain.uniforms.uTime.value += safeDt;

    // Storm Lightning Double-Flicker + Delayed Procedural Thunder (12–25s interval)
    if (weatherSpec.lightningEnabled) {
      nextLightningCooldown -= safeDt;
      if (nextLightningCooldown <= 0 && lightningEnvelopeTimer < 0) {
        lightningEnvelopeTimer = 0;
        nextLightningCooldown = 12 + Math.random() * 13;
        pendingThunderTimer = 1.2 + Math.random() * 1.3;
        pendingThunderIntensity = 0.65 + Math.random() * 0.35;
      }
    }

    if (lightningEnvelopeTimer >= 0) {
      lightningEnvelopeTimer += safeDt;
      const t = lightningEnvelopeTimer;
      // Crisp double-flicker flash profile (0..0.46s)
      if (t < 0.08) {
        state.lightningFlash = t / 0.08;
      } else if (t < 0.16) {
        state.lightningFlash = 1.0 - ((t - 0.08) / 0.08) * 0.75;
      } else if (t < 0.23) {
        state.lightningFlash = 0.25 + ((t - 0.16) / 0.07) * 0.9;
      } else if (t < 0.48) {
        state.lightningFlash = 1.15 * (1.0 - (t - 0.23) / 0.25);
      } else {
        state.lightningFlash = 0;
        lightningEnvelopeTimer = -1;
      }
    } else {
      state.lightningFlash = 0;
    }

    if (pendingThunderTimer >= 0) {
      pendingThunderTimer -= safeDt;
      if (pendingThunderTimer <= 0) {
        pendingThunderTimer = -1;
        onThunder?.(pendingThunderIntensity);
      }
    }

    syncShaderUniforms(cameraPos);

    // Re-bake cached PMREM IBL once on preset switch and once when 1.2s blend finishes
    if (transitionElapsed < 1.25) {
      transitionElapsed += safeDt;
      if (transitionElapsed >= 1.25 && iblPostTransitionPending) {
        iblPostTransitionPending = false;
        iblDirty = true;
      }
    }
    if (iblDirty) {
      bakeEnvironmentIBL();
    }

    // Calibrated Filmic Exposure (STRICTLY <= 1.25, zero white washout)
    if (renderer) {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = state.exposure;
    }
    scene.environmentIntensity = state.envIntensity;

    // Sync world lights, fog, terrain wetness/sun POM & river water reflections
    world?.applyAtmosphere?.(state);
    terrain?.setSunDirection?.(state.activeLightDir);
    terrain?.setRainWetness?.(state.wetness);
    water?.syncAtmosphere?.(state);

    return state;
  }

  function dispose() {
    scene.remove(skyAnchor);
    scene.remove(rain.lines);
    skyGeo.dispose();
    skyMat.dispose();
    starfield.geo.dispose();
    starfield.mat.dispose();
    moonHaloGeo.dispose();
    moonHaloMat.dispose();
    moonDiscGeo.dispose();
    moonDiscMat.dispose();
    moonTex.discTex.dispose();
    moonTex.haloTex.dispose();
    cloudGeo.dispose();
    cloudMat.dispose();
    rain.geo.dispose();
    rain.mat.dispose();
    envSkyGeo.dispose();
    envSkyMat.dispose();
    envFloorGeo.dispose();
    envFloorMat.dispose();
    if (currentEnvRT) {
      currentEnvRT.dispose();
      currentEnvRT = null;
    }
    pmremGenerator.dispose();
  }

  return {
    state,
    skyDome,
    cloudDome,
    starfield: starfield.points,
    moonGroup,
    rainLines: rain.lines,
    setTimePreset,
    cycleTimePreset,
    setWeatherPreset,
    cycleWeatherPreset,
    setAutoCycle,
    toggleAutoCycle,
    setGraphicsTier,
    bakeEnvironmentIBL,
    update,
    dispose,
  };
}
