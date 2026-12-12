import * as THREE from 'three';
import { DEFAULT_TEXTURE_TIER, resolveTextureTierConfig } from './config.js';

/**
 * Deterministic tileable value noise & PRNG helpers for seamless procedural PBR textures
 */
function hash2D(ix, iy, seed) {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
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

function smoothstep(t) {
  return t * t * (3 - 2 * t);
}

function tileableValueNoise(u, v, period, seed) {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smoothstep(x - ix);
  const fy = smoothstep(y - iy);

  const x0 = ((ix % period) + period) % period;
  const y0 = ((iy % period) + period) % period;
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;

  const v00 = hash2D(x0, y0, seed);
  const v10 = hash2D(x1, y0, seed);
  const v01 = hash2D(x0, y1, seed);
  const v11 = hash2D(x1, y1, seed);

  const top = v00 + (v10 - v00) * fx;
  const bot = v01 + (v11 - v01) * fx;
  return top + (bot - top) * fy;
}

function tileableFbm(u, v, basePeriod, octaves, seed) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let period = basePeriod;
  for (let i = 0; i < octaves; i++) {
    sum += tileableValueNoise(u, v, period, seed + i * 31) * amp;
    norm += amp;
    amp *= 0.5;
    period *= 2;
  }
  return sum / norm;
}

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function makeCanvas(size) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return c;
}

/**
 * Draws a tile-wrapped callback so Canvas 2D details remain 100% seamless across UV borders.
 */
function drawWrapped(size, x, y, pad, drawFn) {
  const oxList = [0];
  const oyList = [0];
  if (x < pad) oxList.push(size);
  else if (x > size - pad) oxList.push(-size);
  if (y < pad) oyList.push(size);
  else if (y > size - pad) oyList.push(-size);

  for (let i = 0; i < oxList.length; i++) {
    for (let j = 0; j < oyList.length; j++) {
      drawFn(x + oxList[i], y + oyList[j]);
    }
  }
}

/**
 * Configures high-sharpness trilinear mipmapping + hardware anisotropy on CanvasTextures.
 */
function finalizeTexture(canvas, isColor, anisotropy, repeat = true) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = anisotropy;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Converts a scalar heightfield Float32Array [0..1] into a seamless Sobel tangent-space Normal map.
 */
function createSobelNormalFromArray(heights, size, strength, anisotropy) {
  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const mask = size - 1;
  const isPow2 = (size & mask) === 0;

  for (let y = 0; y < size; y++) {
    const ym1 = isPow2 ? (y - 1) & mask : (y - 1 + size) % size;
    const yp1 = isPow2 ? (y + 1) & mask : (y + 1) % size;
    const rowM1 = ym1 * size;
    const row0 = y * size;
    const rowP1 = yp1 * size;

    for (let x = 0; x < size; x++) {
      const xm1 = isPow2 ? (x - 1) & mask : (x - 1 + size) % size;
      const xp1 = isPow2 ? (x + 1) & mask : (x + 1) % size;

      const tl = heights[rowM1 + xm1];
      const t = heights[rowM1 + x];
      const tr = heights[rowM1 + xp1];
      const l = heights[row0 + xm1];
      const r = heights[row0 + xp1];
      const bl = heights[rowP1 + xm1];
      const b = heights[rowP1 + x];
      const br = heights[rowP1 + xp1];

      const dX = tr + 2 * r + br - (tl + 2 * l + bl);
      const dY = bl + 2 * b + br - (tl + 2 * t + tr);

      let nx = -dX * strength;
      let ny = -dY * strength;
      let nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (row0 + x) * 4;
      data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return finalizeTexture(canvas, false, anisotropy);
}

/**
 * Generates a sharp Sobel Normal map directly from a grayscale height HTMLCanvasElement.
 */
function createSobelNormalFromCanvas(heightCanvas, targetSize, strength, anisotropy) {
  let srcCanvas = heightCanvas;
  if (heightCanvas.width !== targetSize) {
    srcCanvas = makeCanvas(targetSize);
    const sCtx = srcCanvas.getContext('2d');
    sCtx.imageSmoothingEnabled = true;
    sCtx.imageSmoothingQuality = 'high';
    sCtx.drawImage(heightCanvas, 0, 0, targetSize, targetSize);
  }
  const pixels = srcCanvas.getContext('2d').getImageData(0, 0, targetSize, targetSize).data;
  const heights = new Float32Array(targetSize * targetSize);
  const inv255 = 1 / 255;
  for (let i = 0; i < heights.length; i++) {
    heights[i] = pixels[i * 4] * inv255;
  }
  return createSobelNormalFromArray(heights, targetSize, strength, anisotropy);
}

/**
 * Helper to upscale a fast 512px seamless macro canvas to target 1K/2K/4K resolution
 * before stamping crisp native-resolution pebbles, cracks, strata, and needles.
 */
function upscaleBaseCanvas(srcCanvas, targetSize) {
  if (srcCanvas.width === targetSize) return srcCanvas;
  const dst = makeCanvas(targetSize);
  const ctx = dst.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(srcCanvas, 0, 0, targetSize, targetSize);
  return dst;
}

/**
 * Computes a high-contrast Cavity AO canvas from a grayscale height canvas.
 * Deep cracks, mud ruts, and pebble skirts darken cleanly while raised crowns stay bright.
 */
function createCavityAOCanvas(heightCanvas, targetSize, creviceStrength = 0.58) {
  const src = heightCanvas.width === targetSize ? heightCanvas : upscaleBaseCanvas(heightCanvas, targetSize);
  const srcData = src.getContext('2d').getImageData(0, 0, targetSize, targetSize).data;
  const aoCanvas = makeCanvas(targetSize);
  const aoCtx = aoCanvas.getContext('2d');
  const aoImg = aoCtx.createImageData(targetSize, targetSize);
  const dst = aoImg.data;
  const mask = targetSize - 1;
  const isPow2 = (targetSize & mask) === 0;
  const inv255 = 1 / 255;

  const sampleH = (x, y) => {
    const wx = isPow2 ? x & mask : ((x % targetSize) + targetSize) % targetSize;
    const wy = isPow2 ? y & mask : ((y % targetSize) + targetSize) % targetSize;
    return srcData[(wy * targetSize + wx) * 4] * inv255;
  };

  for (let y = 0; y < targetSize; y++) {
    for (let x = 0; x < targetSize; x++) {
      const h = sampleH(x, y);
      // Compare center height against multi-ring neighbors (r = 2 and r = 5) for true cavity darkening
      const avgNear =
        (sampleH(x - 2, y) +
          sampleH(x + 2, y) +
          sampleH(x, y - 2) +
          sampleH(x, y + 2)) *
        0.25;
      const avgWide =
        (sampleH(x - 5, y - 5) +
          sampleH(x + 5, y - 5) +
          sampleH(x - 5, y + 5) +
          sampleH(x + 5, y + 5)) *
        0.25;
      const concavity = Math.max(0, (avgNear * 0.55 + avgWide * 0.45) - h);
      const lowBias = Math.max(0, 0.55 - h) * 0.42;
      const ao = Math.min(1, Math.max(0.32, 1.0 - (concavity * 2.4 + lowBias) * creviceStrength));
      const b = clampByte(ao * 255);
      const idx = (y * targetSize + x) * 4;
      dst[idx] = b;
      dst[idx + 1] = b;
      dst[idx + 2] = b;
      dst[idx + 3] = 255;
    }
  }

  aoCtx.putImageData(aoImg, 0, 0);
  return aoCanvas;
}

/**
 * Packs up to 4 grayscale HTMLCanvasElements into a single RGBA linear DataTexture/CanvasTexture
 * (NoColorSpace) so the terrain POM shader stays strictly under WebGL's 16-sampler floor.
 */
function packBiomeChannels(canvasR, canvasG, canvasB, canvasA, targetSize, anisotropy) {
  const getGray = (c) => {
    if (!c) return null;
    const resized = c.width === targetSize ? c : upscaleBaseCanvas(c, targetSize);
    return resized.getContext('2d').getImageData(0, 0, targetSize, targetSize).data;
  };

  const dR = getGray(canvasR);
  const dG = getGray(canvasG);
  const dB = getGray(canvasB);
  const dA = getGray(canvasA);

  const out = new Uint8Array(targetSize * targetSize * 4);
  const pixelCount = targetSize * targetSize;
  for (let i = 0; i < pixelCount; i++) {
    const p = i * 4;
    out[p] = dR ? dR[p] : 128;
    out[p + 1] = dG ? dG[p] : 128;
    out[p + 2] = dB ? dB[p] : 128;
    out[p + 3] = dA ? dA[p] : 255;
  }

  const tex = new THREE.DataTexture(out, targetSize, targetSize, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = anisotropy;
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 1. Packed Trail Dirt & Gravel PBR Set (Up to 4096px Albedo + 2048px Normal/Roughness)
 *    Multi-scale embedded gravel pebbles with cavity AO, compressed tire ruts, dry soil cracks.
 */
function createDirtTextures(macroSize, auxSize, anisotropy) {
  const baseSize = Math.min(512, macroSize);
  const baseAlb = makeCanvas(baseSize);
  const baseRgh = makeCanvas(baseSize);
  const baseHgt = makeCanvas(baseSize);
  const aImg = baseAlb.getContext('2d').createImageData(baseSize, baseSize);
  const rImg = baseRgh.getContext('2d').createImageData(baseSize, baseSize);
  const hImg = baseHgt.getContext('2d').createImageData(baseSize, baseSize);

  for (let y = 0; y < baseSize; y++) {
    const v = y / baseSize;
    for (let x = 0; x < baseSize; x++) {
      const u = x / baseSize;
      const macro = tileableFbm(u, v, 4, 4, 11);
      const detail = tileableFbm(u, v, 16, 3, 73);
      const grit = tileableValueNoise(u, v, 64, 197);
      const rut = Math.sin((u * 2.0 + macro * 0.65) * Math.PI * 2) * 0.5 + 0.5;
      const rutTrack = Math.pow(rut, 2.2) * 0.14;
      const h = Math.min(1, Math.max(0, macro * 0.44 + detail * 0.34 + grit * 0.12 - rutTrack + 0.1));

      // Warm sun-baked ochre/tan desert trail dirt with subtle compressed darker wheel ruts
      const rutDark = 1.0 - rutTrack * 0.85;
      const r = (146 + (macro - 0.5) * 38 + (detail - 0.5) * 24 + (grit - 0.5) * 14) * rutDark;
      const g = (113 + (macro - 0.5) * 28 + (detail - 0.5) * 18 + (grit - 0.5) * 11) * rutDark;
      const b = (80 + (macro - 0.5) * 20 + (detail - 0.5) * 14 + (grit - 0.5) * 8) * rutDark;

      const idx = (y * baseSize + x) * 4;
      aImg.data[idx] = clampByte(r);
      aImg.data[idx + 1] = clampByte(g);
      aImg.data[idx + 2] = clampByte(b);
      aImg.data[idx + 3] = 255;

      const rv = clampByte((0.88 + (detail - 0.5) * 0.1 - rutTrack * 0.25) * 255);
      rImg.data[idx] = rv;
      rImg.data[idx + 1] = rv;
      rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;

      const hv = clampByte(h * 255);
      hImg.data[idx] = hv;
      hImg.data[idx + 1] = hv;
      hImg.data[idx + 2] = hv;
      hImg.data[idx + 3] = 255;
    }
  }

  baseAlb.getContext('2d').putImageData(aImg, 0, 0);
  baseRgh.getContext('2d').putImageData(rImg, 0, 0);
  baseHgt.getContext('2d').putImageData(hImg, 0, 0);

  const albedoCanvas = upscaleBaseCanvas(baseAlb, macroSize);
  const roughCanvas = upscaleBaseCanvas(baseRgh, auxSize);
  const heightCanvas = upscaleBaseCanvas(baseHgt, auxSize);

  const aCtx = albedoCanvas.getContext('2d');
  const rCtx = roughCanvas.getContext('2d');
  const hCtx = heightCanvas.getContext('2d');
  const rng = makeRng(104729);
  const scaleAux = auxSize / macroSize;

  // Crisp dry soil micro-cracks & tire tread striations
  const crackCount = Math.round(55 * (macroSize / 512));
  aCtx.lineCap = 'round';
  hCtx.lineCap = 'round';
  for (let i = 0; i < crackCount; i++) {
    const cx = rng() * macroSize;
    const cy = rng() * macroSize;
    const angle = rng() * Math.PI * 2;
    const segs = 3 + Math.floor(rng() * 4);
    const stepLen = macroSize * (0.008 + rng() * 0.016);
    const pts = [[0, 0]];
    let px = 0;
    let py = 0;
    let a = angle;
    for (let s = 0; s < segs; s++) {
      a += (rng() - 0.5) * 0.9;
      px += Math.cos(a) * stepLen;
      py += Math.sin(a) * stepLen;
      pts.push([px, py]);
    }
    const lineW = Math.max(1, macroSize * (0.0009 + rng() * 0.0012));

    drawWrapped(macroSize, cx, cy, stepLen * segs + 8, (wx, wy) => {
      aCtx.strokeStyle = 'rgba(48, 35, 24, 0.36)';
      aCtx.lineWidth = lineW;
      aCtx.beginPath();
      aCtx.moveTo(wx, wy);
      for (let s = 1; s < pts.length; s++) aCtx.lineTo(wx + pts[s][0], wy + pts[s][1]);
      aCtx.stroke();

      hCtx.strokeStyle = 'rgba(26, 26, 26, 0.52)';
      hCtx.lineWidth = Math.max(0.8, lineW * scaleAux * 1.15);
      hCtx.beginPath();
      hCtx.moveTo(wx * scaleAux, wy * scaleAux);
      for (let s = 1; s < pts.length; s++) {
        hCtx.lineTo((wx + pts[s][0]) * scaleAux, (wy + pts[s][1]) * scaleAux);
      }
      hCtx.stroke();
    });
  }

  // Multi-scale angular pebbles & coarse gravel with cavity AO rings & smooth mineral highlights
  const pebbleCount = Math.round(760 * (macroSize / 512));
  for (let i = 0; i < pebbleCount; i++) {
    const x = rng() * macroSize;
    const y = rng() * macroSize;
    const isLarge = rng() < 0.14;
    const rx = macroSize * (isLarge ? 0.0045 + rng() * 0.0075 : 0.0014 + rng() * 0.0034);
    const ry = rx * (0.55 + rng() * 0.55);
    const rot = rng() * Math.PI;
    const tone = 92 + Math.floor(rng() * 88);
    const warm = Math.floor(rng() * 24);
    const roughByte = clampByte((0.64 + rng() * 0.22) * 255);
    const heightByte = clampByte((0.68 + rng() * 0.28) * 255);

    drawWrapped(macroSize, x, y, rx * 2.2, (wx, wy) => {
      // Dark cavity AO rim seated into the dirt
      aCtx.save();
      aCtx.translate(wx, wy);
      aCtx.rotate(rot);
      aCtx.fillStyle = 'rgba(34, 24, 16, 0.44)';
      aCtx.beginPath();
      aCtx.ellipse(rx * 0.14, ry * 0.18, rx * 1.24, ry * 1.24, 0, 0, Math.PI * 2);
      aCtx.fill();

      // Main angular pebble stone
      aCtx.fillStyle = `rgb(${clampByte(tone + warm)}, ${clampByte(tone + warm * 0.55)}, ${clampByte(tone - warm * 0.2)})`;
      aCtx.beginPath();
      aCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      aCtx.fill();

      // Subtle sunlit upper facet
      aCtx.fillStyle = 'rgba(255, 242, 218, 0.22)';
      aCtx.beginPath();
      aCtx.ellipse(-rx * 0.22, -ry * 0.22, rx * 0.52, ry * 0.44, 0, 0, Math.PI * 2);
      aCtx.fill();
      aCtx.restore();

      // Height + roughness stamp on aux canvases
      const ax = wx * scaleAux;
      const ay = wy * scaleAux;
      const arx = Math.max(0.9, rx * scaleAux);
      const ary = Math.max(0.8, ry * scaleAux);

      hCtx.save();
      hCtx.translate(ax, ay);
      hCtx.rotate(rot);
      hCtx.fillStyle = 'rgba(42, 42, 42, 0.45)';
      hCtx.beginPath();
      hCtx.ellipse(0, 0, arx * 1.28, ary * 1.28, 0, 0, Math.PI * 2);
      hCtx.fill();
      hCtx.fillStyle = `rgb(${heightByte},${heightByte},${heightByte})`;
      hCtx.beginPath();
      hCtx.ellipse(0, 0, arx, ary, 0, 0, Math.PI * 2);
      hCtx.fill();
      hCtx.restore();

      rCtx.save();
      rCtx.translate(ax, ay);
      rCtx.rotate(rot);
      rCtx.fillStyle = `rgb(${roughByte},${roughByte},${roughByte})`;
      rCtx.beginPath();
      rCtx.ellipse(0, 0, arx, ary, 0, 0, Math.PI * 2);
      rCtx.fill();
      rCtx.restore();
    });
  }

  const aoCanvas = createCavityAOCanvas(heightCanvas, Math.min(auxSize, 512), 0.62);

  return {
    map: finalizeTexture(albedoCanvas, true, anisotropy),
    normalMap: createSobelNormalFromCanvas(heightCanvas, auxSize, 3.85, anisotropy),
    roughnessMap: finalizeTexture(roughCanvas, false, anisotropy),
    heightMap: finalizeTexture(heightCanvas, false, anisotropy),
    aoMap: finalizeTexture(aoCanvas, false, anisotropy),
    _heightCanvas: heightCanvas,
    _aoCanvas: aoCanvas,
    _roughCanvas: roughCanvas,
  };
}

/**
 * 2. Deep Wet Mud PBR Set (Dark rich clay, slick glossy wheel-rut puddles 0.06-0.20 roughness, embedded grit & twigs)
 */
function createMudTextures(macroSize, auxSize, anisotropy) {
  const baseSize = Math.min(512, macroSize);
  const baseAlb = makeCanvas(baseSize);
  const baseRgh = makeCanvas(baseSize);
  const baseHgt = makeCanvas(baseSize);
  const aImg = baseAlb.getContext('2d').createImageData(baseSize, baseSize);
  const rImg = baseRgh.getContext('2d').createImageData(baseSize, baseSize);
  const hImg = baseHgt.getContext('2d').createImageData(baseSize, baseSize);

  for (let y = 0; y < baseSize; y++) {
    const v = y / baseSize;
    for (let x = 0; x < baseSize; x++) {
      const u = x / baseSize;
      const macro = tileableFbm(u, v, 4, 4, 313);
      const clod = tileableFbm(u, v, 16, 3, 419);
      const stria = Math.sin((u * 5.0 + macro * 1.25) * Math.PI * 2) * 0.5 + 0.5;
      const puddleMask = macro < 0.46 ? Math.min(1, (0.46 - macro) * 4.8) : 0;

      const rawH = macro * 0.44 + clod * 0.34 + stria * 0.22;
      const h = rawH * (1 - puddleMask * 0.78) + 0.18 * (puddleMask * 0.78);

      // Rich saturated dark wet peat/clay (darkens sharply inside glossy puddles)
      const wetDark = 1.0 - puddleMask * 0.4;
      const r = (66 + (macro - 0.5) * 26 + (clod - 0.5) * 18) * wetDark;
      const g = (48 + (macro - 0.5) * 20 + (clod - 0.5) * 14) * wetDark;
      const b = (34 + (macro - 0.5) * 14 + (clod - 0.5) * 10) * wetDark;

      const idx = (y * baseSize + x) * 4;
      aImg.data[idx] = clampByte(r);
      aImg.data[idx + 1] = clampByte(g);
      aImg.data[idx + 2] = clampByte(b);
      aImg.data[idx + 3] = 255;

      // Mirror-slick glossy wet puddles (~0.08-0.18) vs tacky churned clay ridges (~0.56)
      const rough = 0.58 - puddleMask * 0.48 + (clod - 0.5) * 0.12;
      const rv = clampByte(rough * 255);
      rImg.data[idx] = rv;
      rImg.data[idx + 1] = rv;
      rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;

      const hv = clampByte(Math.min(1, Math.max(0, h)) * 255);
      hImg.data[idx] = hv;
      hImg.data[idx + 1] = hv;
      hImg.data[idx + 2] = hv;
      hImg.data[idx + 3] = 255;
    }
  }

  baseAlb.getContext('2d').putImageData(aImg, 0, 0);
  baseRgh.getContext('2d').putImageData(rImg, 0, 0);
  baseHgt.getContext('2d').putImageData(hImg, 0, 0);

  const albedoCanvas = upscaleBaseCanvas(baseAlb, macroSize);
  const roughCanvas = upscaleBaseCanvas(baseRgh, auxSize);
  const heightCanvas = upscaleBaseCanvas(baseHgt, auxSize);

  const aCtx = albedoCanvas.getContext('2d');
  const rCtx = roughCanvas.getContext('2d');
  const hCtx = heightCanvas.getContext('2d');
  const rng = makeRng(214793);
  const scaleAux = auxSize / macroSize;

  // Slick mud-tire lug grooves & churned clay smears
  const streakCount = Math.round(90 * (macroSize / 512));
  for (let i = 0; i < streakCount; i++) {
    const x = rng() * macroSize;
    const y = rng() * macroSize;
    const len = macroSize * (0.04 + rng() * 0.12);
    const w = macroSize * (0.004 + rng() * 0.009);
    const tilt = (rng() - 0.5) * 0.28;

    drawWrapped(macroSize, x, y, len + w * 2, (wx, wy) => {
      const ex = wx + Math.sin(tilt) * len;
      const ey = wy + Math.cos(tilt) * len;

      aCtx.strokeStyle = 'rgba(24, 17, 11, 0.34)';
      aCtx.lineWidth = w;
      aCtx.lineCap = 'round';
      aCtx.beginPath();
      aCtx.moveTo(wx, wy);
      aCtx.lineTo(ex, ey);
      aCtx.stroke();

      // Glossy wet specular channel inside rut
      rCtx.strokeStyle = 'rgba(22, 22, 22, 0.55)';
      rCtx.lineWidth = w * scaleAux * 0.85;
      rCtx.lineCap = 'round';
      rCtx.beginPath();
      rCtx.moveTo(wx * scaleAux, wy * scaleAux);
      rCtx.lineTo(ex * scaleAux, ey * scaleAux);
      rCtx.stroke();

      // Raised displaced mud lip next to groove
      hCtx.strokeStyle = 'rgba(218, 218, 218, 0.28)';
      hCtx.lineWidth = w * scaleAux * 1.45;
      hCtx.lineCap = 'round';
      hCtx.beginPath();
      hCtx.moveTo((wx + w * 0.55) * scaleAux, wy * scaleAux);
      hCtx.lineTo((ex + w * 0.55) * scaleAux, ey * scaleAux);
      hCtx.stroke();

      hCtx.strokeStyle = 'rgba(22, 22, 22, 0.52)';
      hCtx.lineWidth = w * scaleAux * 0.78;
      hCtx.beginPath();
      hCtx.moveTo(wx * scaleAux, wy * scaleAux);
      hCtx.lineTo(ex * scaleAux, ey * scaleAux);
      hCtx.stroke();
    });
  }

  // Embedded wet gravel chunks & small fallen pine twigs pressed into mud
  const gritCount = Math.round(320 * (macroSize / 512));
  for (let i = 0; i < gritCount; i++) {
    const x = rng() * macroSize;
    const y = rng() * macroSize;
    const isTwig = rng() < 0.2;
    if (isTwig) {
      const len = macroSize * (0.012 + rng() * 0.025);
      const ang = rng() * Math.PI * 2;
      const w = Math.max(1, macroSize * 0.0014);
      drawWrapped(macroSize, x, y, len + 4, (wx, wy) => {
        aCtx.strokeStyle = 'rgba(72, 54, 36, 0.78)';
        aCtx.lineWidth = w;
        aCtx.beginPath();
        aCtx.moveTo(wx, wy);
        aCtx.lineTo(wx + Math.cos(ang) * len, wy + Math.sin(ang) * len);
        aCtx.stroke();

        hCtx.strokeStyle = 'rgba(205, 205, 205, 0.5)';
        hCtx.lineWidth = Math.max(1, w * scaleAux);
        hCtx.beginPath();
        hCtx.moveTo(wx * scaleAux, wy * scaleAux);
        hCtx.lineTo((wx + Math.cos(ang) * len) * scaleAux, (wy + Math.sin(ang) * len) * scaleAux);
        hCtx.stroke();
      });
    } else {
      const r = macroSize * (0.0015 + rng() * 0.0038);
      drawWrapped(macroSize, x, y, r * 2, (wx, wy) => {
        aCtx.fillStyle = 'rgba(54, 46, 38, 0.75)';
        aCtx.beginPath();
        aCtx.arc(wx, wy, r, 0, Math.PI * 2);
        aCtx.fill();

        hCtx.fillStyle = 'rgba(210, 210, 210, 0.55)';
        hCtx.beginPath();
        hCtx.arc(wx * scaleAux, wy * scaleAux, Math.max(0.8, r * scaleAux), 0, Math.PI * 2);
        hCtx.fill();
      });
    }
  }

  const aoCanvas = createCavityAOCanvas(heightCanvas, Math.min(auxSize, 512), 0.72);

  return {
    map: finalizeTexture(albedoCanvas, true, anisotropy),
    normalMap: createSobelNormalFromCanvas(heightCanvas, auxSize, 4.35, anisotropy),
    roughnessMap: finalizeTexture(roughCanvas, false, anisotropy),
    heightMap: finalizeTexture(heightCanvas, false, anisotropy),
    aoMap: finalizeTexture(aoCanvas, false, anisotropy),
    _heightCanvas: heightCanvas,
    _aoCanvas: aoCanvas,
    _roughCanvas: roughCanvas,
  };
}

/**
 * 3. Stratified Granite Rock PBR Set (Crystalline grain, fractured fissures, crevice AO, golden-olive lichen)
 */
function createRockTextures(macroSize, auxSize, anisotropy) {
  const baseSize = Math.min(512, macroSize);
  const baseAlb = makeCanvas(baseSize);
  const baseRgh = makeCanvas(baseSize);
  const baseHgt = makeCanvas(baseSize);
  const aImg = baseAlb.getContext('2d').createImageData(baseSize, baseSize);
  const rImg = baseRgh.getContext('2d').createImageData(baseSize, baseSize);
  const hImg = baseHgt.getContext('2d').createImageData(baseSize, baseSize);

  for (let y = 0; y < baseSize; y++) {
    const v = y / baseSize;
    for (let x = 0; x < baseSize; x++) {
      const u = x / baseSize;
      // Stratified horizontal & fractured diagonal granite ledges
      const warp = tileableFbm(u, v, 4, 3, 593) * 0.22;
      const strataBand = Math.sin((v * 5.0 + warp * 4.5) * Math.PI * 2) * 0.5 + 0.5;
      const strata = tileableFbm(u, v, 4, 4, 601);
      const ridgeRaw = tileableFbm(u, v, 10, 4, 733);
      const fissure = Math.abs(ridgeRaw - 0.5) * 2.0;
      const crack = fissure < 0.14 ? (0.14 - fissure) / 0.14 : 0;
      const crystal = tileableValueNoise(u, v, 64, 881);
      const quartz = crystal > 0.82 ? (crystal - 0.82) * 4.8 : 0;
      const mica = crystal < 0.14 ? (0.14 - crystal) * 4.5 : 0;

      const h = Math.min(
        1,
        Math.max(
          0,
          0.52 + (strata - 0.5) * 0.36 + (strataBand - 0.5) * 0.18 + (ridgeRaw - 0.5) * 0.24 - crack * 0.48
        )
      );

      // Granite mineral tone with dark crevice AO, bright quartz sparkle, and weathered golden lichen dust
      const tone = 114 + (strata - 0.5) * 34 + (strataBand - 0.5) * 18 - crack * 58 + quartz * 38 - mica * 26;
      const warmLichen = Math.max(0, strata - 0.56) * 0.38;
      const r = tone * (1 - warmLichen) + 144 * warmLichen;
      const g = (tone - 2) * (1 - warmLichen) + 126 * warmLichen;
      const b = (tone - 6) * (1 - warmLichen) + 86 * warmLichen;

      const idx = (y * baseSize + x) * 4;
      aImg.data[idx] = clampByte(r);
      aImg.data[idx + 1] = clampByte(g);
      aImg.data[idx + 2] = clampByte(b);
      aImg.data[idx + 3] = 255;

      const rv = clampByte((0.84 - quartz * 0.32 + crack * 0.14) * 255);
      rImg.data[idx] = rv;
      rImg.data[idx + 1] = rv;
      rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;

      const hv = clampByte(h * 255);
      hImg.data[idx] = hv;
      hImg.data[idx + 1] = hv;
      hImg.data[idx + 2] = hv;
      hImg.data[idx + 3] = 255;
    }
  }

  baseAlb.getContext('2d').putImageData(aImg, 0, 0);
  baseRgh.getContext('2d').putImageData(rImg, 0, 0);
  baseHgt.getContext('2d').putImageData(hImg, 0, 0);

  const albedoCanvas = upscaleBaseCanvas(baseAlb, macroSize);
  const roughCanvas = upscaleBaseCanvas(baseRgh, auxSize);
  const heightCanvas = upscaleBaseCanvas(baseHgt, auxSize);

  const aCtx = albedoCanvas.getContext('2d');
  const rCtx = roughCanvas.getContext('2d');
  const hCtx = heightCanvas.getContext('2d');
  const rng = makeRng(331883);
  const scaleAux = auxSize / macroSize;

  // Razor-sharp fractured granite veins & horizontal strata cleavage lines
  const veinCount = Math.round(68 * (macroSize / 512));
  for (let i = 0; i < veinCount; i++) {
    const x = rng() * macroSize;
    const y = rng() * macroSize;
    const isStrata = rng() < 0.55;
    let a = isStrata ? (rng() - 0.5) * 0.25 : rng() * Math.PI * 2;
    const segs = 4 + Math.floor(rng() * 5);
    const step = macroSize * (0.015 + rng() * 0.025);
    const pts = [[0, 0]];
    let px = 0;
    let py = 0;
    for (let s = 0; s < segs; s++) {
      a += (rng() - 0.5) * (isStrata ? 0.35 : 0.95);
      px += Math.cos(a) * step;
      py += Math.sin(a) * step;
      pts.push([px, py]);
    }
    const w = Math.max(1, macroSize * (0.001 + rng() * 0.0022));

    drawWrapped(macroSize, x, y, step * segs + 8, (wx, wy) => {
      // Sunlit fractured ledge bevel edge
      aCtx.strokeStyle = 'rgba(182, 176, 165, 0.26)';
      aCtx.lineWidth = w * 2.1;
      aCtx.beginPath();
      aCtx.moveTo(wx, wy - w);
      for (let s = 1; s < pts.length; s++) aCtx.lineTo(wx + pts[s][0], wy + pts[s][1] - w);
      aCtx.stroke();

      // Deep dark crevice AO crack
      aCtx.strokeStyle = 'rgba(22, 23, 24, 0.62)';
      aCtx.lineWidth = w;
      aCtx.beginPath();
      aCtx.moveTo(wx, wy);
      for (let s = 1; s < pts.length; s++) aCtx.lineTo(wx + pts[s][0], wy + pts[s][1]);
      aCtx.stroke();

      hCtx.strokeStyle = 'rgba(16, 16, 16, 0.78)';
      hCtx.lineWidth = Math.max(1, w * scaleAux * 1.2);
      hCtx.beginPath();
      hCtx.moveTo(wx * scaleAux, wy * scaleAux);
      for (let s = 1; s < pts.length; s++) {
        hCtx.lineTo((wx + pts[s][0]) * scaleAux, (wy + pts[s][1]) * scaleAux);
      }
      hCtx.stroke();
    });
  }

  // Crystalline granite mineral flecks (quartz glints + biotite black specs + olive lichen specks)
  const fleckCount = Math.round(1400 * (macroSize / 512));
  for (let i = 0; i < fleckCount; i++) {
    const x = rng() * macroSize;
    const y = rng() * macroSize;
    const r = Math.max(0.8, macroSize * (0.0007 + rng() * 0.0022));
    const kind = rng();
    if (kind < 0.42) {
      aCtx.fillStyle = 'rgba(216, 212, 204, 0.34)'; // Quartz
      rCtx.fillStyle = 'rgba(98, 98, 98, 0.55)';
    } else if (kind < 0.82) {
      aCtx.fillStyle = 'rgba(38, 39, 41, 0.36)'; // Biotite mica
      rCtx.fillStyle = 'rgba(170, 170, 170, 0.45)';
    } else {
      aCtx.fillStyle = 'rgba(116, 118, 72, 0.32)'; // Dry lichen fleck
      rCtx.fillStyle = 'rgba(235, 235, 235, 0.5)';
    }
    aCtx.fillRect(x, y, r, r * 0.85);
    rCtx.fillRect(x * scaleAux, y * scaleAux, Math.max(1, r * scaleAux), Math.max(1, r * scaleAux));
  }

  const aoCanvas = createCavityAOCanvas(heightCanvas, Math.min(auxSize, 512), 0.78);

  return {
    map: finalizeTexture(albedoCanvas, true, anisotropy),
    normalMap: createSobelNormalFromCanvas(heightCanvas, auxSize, 4.75, anisotropy),
    roughnessMap: finalizeTexture(roughCanvas, false, anisotropy),
    heightMap: finalizeTexture(heightCanvas, false, anisotropy),
    aoMap: finalizeTexture(aoCanvas, false, anisotropy),
    _heightCanvas: heightCanvas,
    _aoCanvas: aoCanvas,
    _roughCanvas: roughCanvas,
  };
}

/**
 * 4. Forest Undergrowth & Moss PBR Set (Overlapping pine needles, damp leaf litter, dark humus)
 */
function createMossTextures(macroSize, auxSize, anisotropy) {
  const baseSize = Math.min(512, macroSize);
  const baseAlb = makeCanvas(baseSize);
  const baseRgh = makeCanvas(baseSize);
  const baseHgt = makeCanvas(baseSize);
  const aImg = baseAlb.getContext('2d').createImageData(baseSize, baseSize);
  const rImg = baseRgh.getContext('2d').createImageData(baseSize, baseSize);
  const hImg = baseHgt.getContext('2d').createImageData(baseSize, baseSize);

  for (let y = 0; y < baseSize; y++) {
    const v = y / baseSize;
    for (let x = 0; x < baseSize; x++) {
      const u = x / baseSize;
      const clump = tileableFbm(u, v, 6, 4, 919);
      const blade = tileableFbm(u, v, 24, 3, 1021);
      const litter = tileableValueNoise(u, v, 48, 1117);
      const h = Math.min(1, Math.max(0, clump * 0.5 + blade * 0.35 + litter * 0.15));

      const humusMix = clump < 0.44 ? (0.44 - clump) * 2.1 : 0;
      const r = (60 + (blade - 0.5) * 22) * (1 - humusMix) + 84 * humusMix;
      const g = (82 + (clump - 0.5) * 28 + (blade - 0.5) * 20) * (1 - humusMix) + 64 * humusMix;
      const b = (42 + (blade - 0.5) * 14) * (1 - humusMix) + 42 * humusMix;

      const idx = (y * baseSize + x) * 4;
      aImg.data[idx] = clampByte(r);
      aImg.data[idx + 1] = clampByte(g);
      aImg.data[idx + 2] = clampByte(b);
      aImg.data[idx + 3] = 255;

      const rv = clampByte((0.91 + (blade - 0.5) * 0.1) * 255);
      rImg.data[idx] = rv;
      rImg.data[idx + 1] = rv;
      rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;

      const hv = clampByte(h * 255);
      hImg.data[idx] = hv;
      hImg.data[idx + 1] = hv;
      hImg.data[idx + 2] = hv;
      hImg.data[idx + 3] = 255;
    }
  }

  baseAlb.getContext('2d').putImageData(aImg, 0, 0);
  baseRgh.getContext('2d').putImageData(rImg, 0, 0);
  baseHgt.getContext('2d').putImageData(hImg, 0, 0);

  const albedoCanvas = upscaleBaseCanvas(baseAlb, macroSize);
  const roughCanvas = upscaleBaseCanvas(baseRgh, auxSize);
  const heightCanvas = upscaleBaseCanvas(baseHgt, auxSize);

  const aCtx = albedoCanvas.getContext('2d');
  const hCtx = heightCanvas.getContext('2d');
  const rng = makeRng(449211);
  const scaleAux = auxSize / macroSize;

  // Crisp overlapping fallen pine needles & organic forest litter
  const needleCount = Math.round(1150 * (macroSize / 512));
  for (let i = 0; i < needleCount; i++) {
    const x = rng() * macroSize;
    const y = rng() * macroSize;
    const len = macroSize * (0.008 + rng() * 0.018);
    const ang = rng() * Math.PI * 2;
    const w = Math.max(0.85, macroSize * 0.0011);
    const isGreen = rng() < 0.45;
    const color = isGreen
      ? `rgba(${68 + Math.floor(rng() * 34)}, ${96 + Math.floor(rng() * 38)}, ${46 + Math.floor(rng() * 20)}, 0.62)`
      : `rgba(${104 + Math.floor(rng() * 36)}, ${78 + Math.floor(rng() * 26)}, ${48 + Math.floor(rng() * 18)}, 0.62)`;

    drawWrapped(macroSize, x, y, len + 2, (wx, wy) => {
      const ex = wx + Math.cos(ang) * len;
      const ey = wy + Math.sin(ang) * len;
      aCtx.strokeStyle = color;
      aCtx.lineWidth = w;
      aCtx.beginPath();
      aCtx.moveTo(wx, wy);
      aCtx.lineTo(ex, ey);
      aCtx.stroke();

      hCtx.strokeStyle = 'rgba(218, 218, 218, 0.36)';
      hCtx.lineWidth = Math.max(0.8, w * scaleAux);
      hCtx.beginPath();
      hCtx.moveTo(wx * scaleAux, wy * scaleAux);
      hCtx.lineTo(ex * scaleAux, ey * scaleAux);
      hCtx.stroke();
    });
  }

  const aoCanvas = createCavityAOCanvas(heightCanvas, Math.min(auxSize, 512), 0.54);

  return {
    map: finalizeTexture(albedoCanvas, true, anisotropy),
    normalMap: createSobelNormalFromCanvas(heightCanvas, auxSize, 3.6, anisotropy),
    roughnessMap: finalizeTexture(roughCanvas, false, anisotropy),
    heightMap: finalizeTexture(heightCanvas, false, anisotropy),
    aoMap: finalizeTexture(aoCanvas, false, anisotropy),
    _heightCanvas: heightCanvas,
    _aoCanvas: aoCanvas,
    _roughCanvas: roughCanvas,
  };
}

/**
 * 5. Dedicated Packed Micro-Detail Normal + Grain Roughness + Cavity AO Map (16x Tiled in Terrain Shader)
 *    Packs 3 maps into ONE RGBA texture (keeps WebGL sampler count <= 14 total!):
 *      R = micro tangent normal X [0..1] -> [-1..1]
 *      G = micro tangent normal Y [0..1] -> [-1..1]
 *      B = micro roughness grain modulation (0.5 neutral)
 *      A = micro cavity AO (0.70..1.00)
 */
function createMicroDetailTexture(size, anisotropy) {
  const heights = new Float32Array(size * size);
  const grainRough = new Float32Array(size * size);
  const cavity = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // High-frequency crisp sand, pebble grit, mineral pores, and micro-fissures
      const med = tileableFbm(u, v, 8, 3, 2111);
      const fine = tileableValueNoise(u, v, 32, 2347);
      const ultra = tileableValueNoise(u, v, 64, 2617);
      const sharpGrain = hash2D(x, y, 2897);

      const pebbleMask = fine > 0.72 ? (fine - 0.72) * 3.2 : 0;
      const pore = med < 0.24 ? (0.24 - med) * 2.8 : 0;

      const h = Math.min(
        1,
        Math.max(0, med * 0.36 + fine * 0.28 + ultra * 0.22 + sharpGrain * 0.14 + pebbleMask * 0.35 - pore * 0.35)
      );
      const i = y * size + x;
      heights[i] = h;
      // Roughness grain modulation around 0.5 (smooth glints on pebble peaks, matte in pores)
      grainRough[i] = Math.min(1, Math.max(0, 0.5 - pebbleMask * 0.28 + pore * 0.25 + (sharpGrain - 0.5) * 0.22));
      // Subtle micro-cavity AO darkening in pores & around pebble skirts
      cavity[i] = Math.min(1, Math.max(0.68, 0.94 - pore * 0.3 + (h - 0.5) * 0.16));
    }
  }

  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const mask = size - 1;
  const strength = 2.6;

  for (let y = 0; y < size; y++) {
    const ym1 = (y - 1) & mask;
    const yp1 = (y + 1) & mask;
    const rowM1 = ym1 * size;
    const row0 = y * size;
    const rowP1 = yp1 * size;

    for (let x = 0; x < size; x++) {
      const xm1 = (x - 1) & mask;
      const xp1 = (x + 1) & mask;

      const tl = heights[rowM1 + xm1];
      const t = heights[rowM1 + x];
      const tr = heights[rowM1 + xp1];
      const l = heights[row0 + xm1];
      const r = heights[row0 + xp1];
      const bl = heights[rowP1 + xm1];
      const b = heights[rowP1 + x];
      const br = heights[rowP1 + xp1];

      const dX = tr + 2 * r + br - (tl + 2 * l + bl);
      const dY = bl + 2 * b + br - (tl + 2 * t + tr);

      let nx = -dX * strength;
      let ny = -dY * strength;
      const nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen;
      ny *= invLen;

      const idx = (row0 + x) * 4;
      data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = clampByte(grainRough[row0 + x] * 255);
      data[idx + 3] = clampByte(cavity[row0 + x] * 255);
    }
  }

  ctx.putImageData(img, 0, 0);
  return finalizeTexture(canvas, false, anisotropy);
}

/**
 * 6. Dual-Layer Seamless Tileable Water Ripple Normal Map
 */
function createWaterNormalTexture(size, anisotropy) {
  const heights = new Float32Array(size * size);
  const tau = Math.PI * 2;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const fbmA = tileableFbm(u, v, 6, 4, 1301);
      const fbmB = tileableFbm(u, v, 14, 3, 1427);
      const wave1 = Math.sin((u * 4 + v * 2) * tau + fbmA * 3.2) * 0.14;
      const wave2 = Math.cos((u * 7 - v * 5) * tau + fbmB * 2.4) * 0.09;
      const wave3 = Math.sin((u * 11 + v * 9) * tau) * 0.04;
      heights[y * size + x] = 0.5 + (fbmA - 0.5) * 0.42 + (fbmB - 0.5) * 0.24 + wave1 + wave2 + wave3;
    }
  }

  return createSobelNormalFromArray(heights, size, 3.6, anisotropy);
}

/**
 * 7. Tileable Fine Metallic Paint Flake Normal Map (repeat: 18x18 on MeshPhysicalMaterial clearcoat)
 */
function createPaintFlakeNormalTexture(size, anisotropy) {
  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Micro metallic pigment flakes with gentle clearcoat orange-peel undulation
      const flakeA = hash2D(x, y, 7103);
      const flakeB = hash2D(x + 19, y + 37, 7309);
      const peelX = (tileableValueNoise(u, v, 16, 7507) - 0.5) * 0.14;
      const peelY = (tileableValueNoise(u, v, 16, 7603) - 0.5) * 0.14;

      const isSparkle = flakeA > 0.72 ? 1.0 : 0.28;
      let nx = (flakeA - 0.5) * 0.42 * isSparkle + peelX;
      let ny = (flakeB - 0.5) * 0.42 * isSparkle + peelY;
      let nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      data[idx] = clampByte((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = clampByte((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = clampByte((nz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = finalizeTexture(canvas, false, anisotropy);
  tex.repeat.set(18, 18);
  return tex;
}

/**
 * 8. Ultra-HD Mud-Terrain Tire Sidewall & Tread PBR Set (512px / 1024px / 2048px)
 *    Vulcanized rubber micro-grain, molded ribs, raised sidewall branding, deep tread-groove AO.
 */
function createTireTextures(size, anisotropy) {
  const auxSize = Math.min(size, 1024);
  const baseSize = Math.min(size, 512);

  // Fast vulcanized tread & sidewall height/albedo/roughness synthesis at baseSize
  const baseAlb = makeCanvas(baseSize);
  const baseRgh = makeCanvas(baseSize);
  const baseHgt = makeCanvas(baseSize);
  const aImg = baseAlb.getContext('2d').createImageData(baseSize, baseSize);
  const rImg = baseRgh.getContext('2d').createImageData(baseSize, baseSize);
  const hImg = baseHgt.getContext('2d').createImageData(baseSize, baseSize);

  for (let y = 0; y < baseSize; y++) {
    const v = y / baseSize;
    const distFromCrown = Math.abs(v - 0.5) * 2.0;
    const isTreadBand = distFromCrown < 0.44;
    const isShoulderBand = distFromCrown >= 0.4 && distFromCrown < 0.64;

    for (let x = 0; x < baseSize; x++) {
      const u = x / baseSize;
      const grain = tileableFbm(u, v, 32, 3, 521);
      const micro = tileableValueNoise(u, v, 96, 619);

      let h = 0.38 + (grain - 0.5) * 0.14 + (micro - 0.5) * 0.08;
      let grooveAo = 1.0;

      if (isTreadBand) {
        const chevron = Math.sin((u * 24 + distFromCrown * 2.3) * Math.PI * 2);
        const crossGroove = Math.sin(u * 48 * Math.PI * 2);
        const sipe = Math.abs(Math.sin((u * 96 - distFromCrown * 3.0) * Math.PI * 2));
        const inBlock = chevron > -0.04 && crossGroove > -0.34;
        h += inBlock ? 0.36 - (sipe < 0.12 ? 0.16 : 0) : -0.18;
        grooveAo = inBlock ? 1.0 : 0.54;
      } else if (isShoulderBand) {
        const biter = Math.sin(u * 24 * Math.PI * 2);
        const step = biter > 0.14 ? 0.28 : -0.06;
        h += step * (1.0 - (distFromCrown - 0.4) / 0.24);
        grooveAo = biter > 0.14 ? 1.0 : 0.78;
      } else {
        const radialRib = Math.sin(u * 72 * Math.PI * 2) * 0.035;
        const beadRing = Math.abs(distFromCrown - 0.86) < 0.03 ? 0.12 : 0;
        h += radialRib + beadRing;
      }

      h = Math.min(1, Math.max(0, h));

      // Deep charcoal vulcanized rubber with cavity AO & subtle dried trail dust in deep grooves
      const dustInGroove = isTreadBand ? Math.max(0, 0.44 - h) * 32 : Math.max(0, 0.34 - h) * 14;
      const base = (25 + grain * 10 + micro * 4) * grooveAo;
      const idx = (y * baseSize + x) * 4;
      aImg.data[idx] = clampByte(base + dustInGroove * 1.12);
      aImg.data[idx + 1] = clampByte(base + dustInGroove * 0.9);
      aImg.data[idx + 2] = clampByte(base + dustInGroove * 0.66);
      aImg.data[idx + 3] = 255;

      // Dry vulcanized rubber sits at 0.88 on tread, 0.78 on satin sidewall
      const rough = (isTreadBand ? 0.88 : 0.78) + (1 - h) * 0.1;
      const rv = clampByte(rough * 255);
      rImg.data[idx] = rv;
      rImg.data[idx + 1] = rv;
      rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;

      const hv = clampByte(h * 255);
      hImg.data[idx] = hv;
      hImg.data[idx + 1] = hv;
      hImg.data[idx + 2] = hv;
      hImg.data[idx + 3] = 255;
    }
  }

  baseAlb.getContext('2d').putImageData(aImg, 0, 0);
  baseRgh.getContext('2d').putImageData(rImg, 0, 0);
  baseHgt.getContext('2d').putImageData(hImg, 0, 0);

  const albedoCanvas = upscaleBaseCanvas(baseAlb, size);
  const roughCanvas = upscaleBaseCanvas(baseRgh, auxSize);
  const heightCanvas = upscaleBaseCanvas(baseHgt, auxSize);

  // Stamp razor-sharp native-resolution sidewall lettering, molded rings & siping at full 1K/2K
  const aCtx = albedoCanvas.getContext('2d');
  const hCtx = heightCanvas.getContext('2d');
  const rCtx = roughCanvas.getContext('2d');

  const stampSidewall = (ctx, dim, fillColor, strokeColor, lineMult) => {
    const fontPx = Math.max(12, Math.round(dim * 0.036));
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${fontPx}px "Arial Black", Impact, sans-serif`;
    ctx.fillStyle = fillColor;
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = Math.max(1, dim * 0.0022 * lineMult);

    [0.185, 0.815].forEach((yFrac) => {
      const yPx = yFrac * dim;
      ctx.fillText('LOW RANGE  M/T', dim * 0.25, yPx);
      ctx.fillText('35X12.50R17  LT', dim * 0.75, yPx);
      // Molded circumferential trim rings
      ctx.fillRect(0, yPx - fontPx * 0.72, dim, Math.max(1, dim * 0.0038));
      ctx.fillRect(0, yPx + fontPx * 0.72, dim, Math.max(1, dim * 0.0038));
      // Molded sidewall traction notches
      for (let k = 0; k < 48; k++) {
        const nx = (k / 48) * dim;
        ctx.fillRect(nx, yPx - fontPx * 1.15, Math.max(1, dim * 0.0045), fontPx * 0.32);
      }
    });
    ctx.restore();
  };

  stampSidewall(aCtx, size, 'rgba(62, 65, 66, 0.92)', 'rgba(14, 15, 16, 0.5)', 1.0);
  stampSidewall(hCtx, auxSize, 'rgb(225, 225, 225)', 'rgb(70, 70, 70)', 1.0);
  stampSidewall(rCtx, auxSize, 'rgb(176, 176, 176)', 'rgb(218, 218, 218)', 1.0);

  return {
    map: finalizeTexture(albedoCanvas, true, anisotropy),
    normalMap: createSobelNormalFromCanvas(heightCanvas, auxSize, 3.0, anisotropy),
    roughnessMap: finalizeTexture(roughCanvas, false, anisotropy),
  };
}

/**
 * 9. Ultra-HD Automotive Body Panel-Gap, Rivet & Trail-Dust Atlas (512px / 1024px / 2048px)
 *    Sharp door shut-lines, hood vents/louvers, hinge bolts, rubber window seals, brushed fairlead detail.
 */
function createVehicleBodyAtlas(size, anisotropy) {
  const auxSize = Math.min(size, 1024);
  const albedoCanvas = makeCanvas(size);
  const roughCanvas = makeCanvas(auxSize);
  const heightCanvas = makeCanvas(auxSize);

  const albedoCtx = albedoCanvas.getContext('2d');
  const roughCtx = roughCanvas.getContext('2d');
  const hCtx = heightCanvas.getContext('2d');

  // Neutral metallic coat base (tinted by material.color so setBodyColor(hex) works cleanly)
  albedoCtx.fillStyle = '#efefef';
  albedoCtx.fillRect(0, 0, size, size);

  // Subtle lower-body trail dust gradient
  const dustGrad = albedoCtx.createLinearGradient(0, size, 0, 0);
  dustGrad.addColorStop(0.0, 'rgba(138, 114, 84, 0.24)');
  dustGrad.addColorStop(0.18, 'rgba(138, 114, 84, 0.08)');
  dustGrad.addColorStop(0.45, 'rgba(255, 255, 255, 0.025)');
  dustGrad.addColorStop(1.0, 'rgba(245, 245, 245, 0.0)');
  albedoCtx.fillStyle = dustGrad;
  albedoCtx.fillRect(0, 0, size, size);

  // Base roughness: satin clearcoat center (~0.32 -> byte 82), dustier lower rocker (~0.74)
  roughCtx.fillStyle = 'rgb(84, 84, 84)';
  roughCtx.fillRect(0, 0, auxSize, auxSize);
  const roughDust = roughCtx.createLinearGradient(0, auxSize, 0, auxSize * 0.62);
  roughDust.addColorStop(0.0, 'rgba(208, 208, 208, 0.72)');
  roughDust.addColorStop(0.5, 'rgba(155, 155, 155, 0.25)');
  roughDust.addColorStop(1.0, 'rgba(84, 84, 84, 0.0)');
  roughCtx.fillStyle = roughDust;
  roughCtx.fillRect(0, auxSize * 0.62, auxSize, auxSize * 0.38);

  // Neutral mid-height
  hCtx.fillStyle = 'rgb(148, 148, 148)';
  hCtx.fillRect(0, 0, auxSize, auxSize);

  const px = (f) => f * size;
  const ax = (f) => f * auxSize;
  const seamW = Math.max(1.5, size * 0.0038);
  const seamWAux = Math.max(1.1, auxSize * 0.0038);

  const drawPanelSeam = (u1, v1, u2, v2, widthMult = 1.0) => {
    const w = seamW * widthMult;
    const wa = seamWAux * widthMult;

    // Bevel highlight lip around seam
    hCtx.strokeStyle = 'rgb(184, 184, 184)';
    hCtx.lineWidth = wa * 2.5;
    hCtx.lineCap = 'round';
    hCtx.beginPath();
    hCtx.moveTo(ax(u1), ax(v1));
    hCtx.lineTo(ax(u2), ax(v2));
    hCtx.stroke();

    // Recessed shut-line groove
    hCtx.strokeStyle = 'rgb(20, 20, 20)';
    hCtx.lineWidth = wa;
    hCtx.beginPath();
    hCtx.moveTo(ax(u1), ax(v1));
    hCtx.lineTo(ax(u2), ax(v2));
    hCtx.stroke();

    // Crisp dark AO shadow line in albedo
    albedoCtx.strokeStyle = 'rgba(16, 18, 17, 0.78)';
    albedoCtx.lineWidth = w * 1.1;
    albedoCtx.lineCap = 'round';
    albedoCtx.beginPath();
    albedoCtx.moveTo(px(u1), px(v1));
    albedoCtx.lineTo(px(u2), px(v2));
    albedoCtx.stroke();

    // Matte groove roughness
    roughCtx.strokeStyle = 'rgb(218, 218, 218)';
    roughCtx.lineWidth = wa * 1.8;
    roughCtx.beginPath();
    roughCtx.moveTo(ax(u1), ax(v1));
    roughCtx.lineTo(ax(u2), ax(v2));
    roughCtx.stroke();
  };

  // --- Door, Hood, Fender & Tailgate Shut-Lines ---
  drawPanelSeam(0.305, 0.06, 0.305, 0.95, 1.05); // Front fender -> front door
  drawPanelSeam(0.545, 0.06, 0.545, 0.95, 1.1);  // B-pillar door seam
  drawPanelSeam(0.745, 0.06, 0.745, 0.84, 1.05); // C-pillar rear door seam
  drawPanelSeam(0.03, 0.14, 0.305, 0.14, 1.0);   // Hood shoulder shut-line
  drawPanelSeam(0.965, 0.08, 0.965, 0.94, 1.0);  // Tailgate corner seam

  // Stamped horizontal beltline character crease
  hCtx.strokeStyle = 'rgb(192, 192, 192)';
  hCtx.lineWidth = seamWAux * 3.0;
  hCtx.beginPath();
  hCtx.moveTo(ax(0.02), ax(0.28));
  hCtx.lineTo(ax(0.98), ax(0.28));
  hCtx.stroke();

  // Rubber window-sill weatherstrip seal along upper beltline edge
  albedoCtx.fillStyle = 'rgba(24, 26, 26, 0.84)';
  albedoCtx.fillRect(px(0.305), px(0.04), px(0.655), px(0.022));
  roughCtx.fillStyle = 'rgb(210, 210, 210)';
  roughCtx.fillRect(ax(0.305), ax(0.04), ax(0.655), ax(0.022));

  // Stamped hood cooling louvers / vents near cowl (u ~ 0.14..0.24, v ~ 0.07..0.12)
  for (let i = 0; i < 6; i++) {
    const vu = 0.135 + i * 0.017;
    drawPanelSeam(vu, 0.065, vu, 0.118, 0.75);
  }

  // Heavy-duty exposed exterior door hinge bolts & fender flare rivet studs
  const boltPositions = [
    [0.314, 0.34], [0.314, 0.72], // Front door hinges
    [0.554, 0.34], [0.554, 0.72], // Rear door hinges
    [0.08, 0.88], [0.16, 0.88], [0.24, 0.88], // Front rocker/flare rivets
    [0.80, 0.88], [0.87, 0.88], [0.94, 0.88], // Rear quarter rivets
  ];
  for (const [bu, bv] of boltPositions) {
    const r = Math.max(1.8, size * 0.0044);
    const ra = Math.max(1.3, auxSize * 0.0044);
    albedoCtx.fillStyle = 'rgba(26, 28, 28, 0.75)';
    albedoCtx.beginPath();
    albedoCtx.arc(px(bu), px(bv), r * 1.25, 0, Math.PI * 2);
    albedoCtx.fill();
    albedoCtx.fillStyle = 'rgba(182, 186, 188, 0.78)';
    albedoCtx.beginPath();
    albedoCtx.arc(px(bu), px(bv), r * 0.72, 0, Math.PI * 2);
    albedoCtx.fill();

    hCtx.fillStyle = 'rgb(232, 232, 232)';
    hCtx.beginPath();
    hCtx.arc(ax(bu), ax(bv), ra, 0, Math.PI * 2);
    hCtx.fill();

    roughCtx.fillStyle = 'rgb(64, 64, 64)';
    roughCtx.beginPath();
    roughCtx.arc(ax(bu), ax(bv), ra, 0, Math.PI * 2);
    roughCtx.fill();
  }

  // Fuel-filler cap door with finger notch on rear quarter
  drawPanelSeam(0.835, 0.36, 0.891, 0.36, 0.82);
  drawPanelSeam(0.891, 0.36, 0.891, 0.51, 0.82);
  drawPanelSeam(0.891, 0.51, 0.835, 0.51, 0.82);
  drawPanelSeam(0.835, 0.51, 0.835, 0.36, 0.82);
  albedoCtx.fillStyle = 'rgba(18, 20, 19, 0.7)';
  albedoCtx.fillRect(px(0.841), px(0.412), px(0.008), px(0.045));

  // Recessed door handle pockets
  [0.495, 0.70].forEach((hu) => {
    albedoCtx.fillStyle = 'rgba(16, 18, 17, 0.54)';
    albedoCtx.fillRect(px(hu), px(0.22), px(0.036), px(0.055));
    hCtx.fillStyle = 'rgb(44, 44, 44)';
    hCtx.fillRect(ax(hu), ax(0.22), ax(0.036), ax(0.055));
  });

  // Subtle brush pinstripes & off-road trail scratches along lower doors
  const scratchCount = size >= 2048 ? 64 : size >= 1024 ? 42 : 24;
  for (let i = 0; i < scratchCount; i++) {
    const sx = hash2D(i, 17, 409) * size;
    const sy = (0.34 + hash2D(i, 29, 409) * 0.62) * size;
    const len = (0.04 + hash2D(i, 43, 409) * 0.14) * size;
    const tilt = (hash2D(i, 59, 409) - 0.5) * 0.08 * size;

    albedoCtx.strokeStyle = 'rgba(222, 214, 198, 0.16)';
    albedoCtx.lineWidth = Math.max(0.8, size * 0.0009);
    albedoCtx.beginPath();
    albedoCtx.moveTo(sx, sy);
    albedoCtx.lineTo(sx + len, sy + tilt);
    albedoCtx.stroke();

    const sRatio = auxSize / size;
    roughCtx.strokeStyle = 'rgba(176, 176, 176, 0.38)';
    roughCtx.lineWidth = Math.max(0.9, auxSize * 0.0012);
    roughCtx.beginPath();
    roughCtx.moveTo(sx * sRatio, sy * sRatio);
    roughCtx.lineTo((sx + len) * sRatio, (sy + tilt) * sRatio);
    roughCtx.stroke();
  }

  // Lower-body trail dust splatter speckles
  const rng = makeRng(99311);
  const speckCount = Math.round(450 * (size / 512));
  for (let i = 0; i < speckCount; i++) {
    const x = rng() * size;
    const y = (0.68 + Math.pow(rng(), 0.72) * 0.32) * size;
    const r = Math.max(0.8, size * (0.0008 + rng() * 0.0032));
    albedoCtx.fillStyle = `rgba(114, 92, 66, ${0.12 + rng() * 0.24})`;
    albedoCtx.beginPath();
    albedoCtx.arc(x, y, r, 0, Math.PI * 2);
    albedoCtx.fill();

    const sRatio = auxSize / size;
    roughCtx.fillStyle = `rgba(218, 218, 218, ${0.22 + rng() * 0.25})`;
    roughCtx.beginPath();
    roughCtx.arc(x * sRatio, y * sRatio, Math.max(0.8, r * sRatio), 0, Math.PI * 2);
    roughCtx.fill();
  }

  return {
    map: finalizeTexture(albedoCanvas, true, anisotropy),
    normalMap: createSobelNormalFromCanvas(heightCanvas, auxSize, 2.0, anisotropy),
    roughnessMap: finalizeTexture(roughCanvas, false, anisotropy),
  };
}

/**
 * 10. Textured Matte-Black Bedliner & Powder-Coated Bumper Steel PBR Maps
 */
function createBedlinerTextures(size, anisotropy) {
  const roughCanvas = makeCanvas(size);
  const roughCtx = roughCanvas.getContext('2d');
  const roughImg = roughCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const pebble = tileableFbm(u, v, 32, 3, 1607);
      const stipple = hash2D(x, y, 1723);
      const h = Math.min(1, Math.max(0, pebble * 0.58 + stipple * 0.42));
      heights[y * size + x] = h;

      const roughVal = clampByte((0.72 + (1 - pebble) * 0.18 + (stipple - 0.5) * 0.09) * 255);
      const idx = (y * size + x) * 4;
      roughImg.data[idx] = roughVal;
      roughImg.data[idx + 1] = roughVal;
      roughImg.data[idx + 2] = roughVal;
      roughImg.data[idx + 3] = 255;
    }
  }

  roughCtx.putImageData(roughImg, 0, 0);

  return {
    normalMap: createSobelNormalFromArray(heights, size, 1.85, anisotropy),
    roughnessMap: finalizeTexture(roughCanvas, false, anisotropy),
  };
}

/**
 * 11. Brushed Dark Gunmetal Beadlock Rim & Cross-Drilled Metallic Rotor PBR Set
 */
function createWheelMetalTextures(size, anisotropy) {
  const roughCanvas = makeCanvas(size);
  const rCtx = roughCanvas.getContext('2d');
  const rImg = rCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const latheRing = Math.sin(v * 64 * Math.PI * 2) * 0.5 + 0.5;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Radial/anisotropic brushed aluminum & CNC machined gunmetal streaks
      const brush = tileableValueNoise(u * 0.25, v * 4.0, 32, 3109);
      const grit = hash2D(x, y, 3251);
      const h = Math.min(1, Math.max(0, 0.5 + (brush - 0.5) * 0.26 + (latheRing - 0.5) * 0.14 + (grit - 0.5) * 0.08));
      heights[y * size + x] = h;

      const roughVal = clampByte((0.36 + (brush - 0.5) * 0.16 + (1 - latheRing) * 0.08) * 255);
      const idx = (y * size + x) * 4;
      rImg.data[idx] = roughVal;
      rImg.data[idx + 1] = roughVal;
      rImg.data[idx + 2] = roughVal;
      rImg.data[idx + 3] = 255;
    }
  }

  rCtx.putImageData(rImg, 0, 0);

  return {
    normalMap: createSobelNormalFromArray(heights, size, 1.35, anisotropy),
    roughnessMap: finalizeTexture(roughCanvas, false, anisotropy),
  };
}

/**
 * 12. Crisp Deep Vertical Fissured Pine Bark PBR Set (for instanced forest tree trunks)
 */
function createBarkTextures(size, anisotropy) {
  const baseSize = Math.min(512, size);
  const baseAlb = makeCanvas(baseSize);
  const baseRgh = makeCanvas(baseSize);
  const baseHgt = makeCanvas(baseSize);
  const aImg = baseAlb.getContext('2d').createImageData(baseSize, baseSize);
  const rImg = baseRgh.getContext('2d').createImageData(baseSize, baseSize);
  const hImg = baseHgt.getContext('2d').createImageData(baseSize, baseSize);

  for (let y = 0; y < baseSize; y++) {
    const v = y / baseSize;
    for (let x = 0; x < baseSize; x++) {
      const u = x / baseSize;
      // Vertically elongated pine bark plates & deep dark longitudinal furrows
      const warp = tileableFbm(u, v, 4, 3, 5101) * 0.06;
      const plate = tileableFbm(((u + warp) % 1 + 1) % 1, v * 0.35, 10, 4, 5231);
      const furrowRaw = Math.abs(Math.sin(((u + warp * 1.4) * 10) * Math.PI * 2));
      const furrow = furrowRaw < 0.24 ? (0.24 - furrowRaw) / 0.24 : 0;
      const scaleDetail = tileableFbm(u, v, 24, 3, 5413);

      const h = Math.min(1, Math.max(0, 0.6 + (plate - 0.5) * 0.36 + (scaleDetail - 0.5) * 0.18 - furrow * 0.52));

      // Warm reddish-brown ponderosa pine bark plates with dark crevice shadow & moss tint near base
      const plateShade = 1.0 - furrow * 0.62;
      const r = (92 + (plate - 0.5) * 34 + (scaleDetail - 0.5) * 18) * plateShade;
      const g = (66 + (plate - 0.5) * 24 + (scaleDetail - 0.5) * 14) * plateShade;
      const b = (47 + (plate - 0.5) * 16 + (scaleDetail - 0.5) * 10) * plateShade;

      const idx = (y * baseSize + x) * 4;
      aImg.data[idx] = clampByte(r);
      aImg.data[idx + 1] = clampByte(g);
      aImg.data[idx + 2] = clampByte(b);
      aImg.data[idx + 3] = 255;

      const rv = clampByte((0.88 + furrow * 0.1 + (scaleDetail - 0.5) * 0.08) * 255);
      rImg.data[idx] = rv;
      rImg.data[idx + 1] = rv;
      rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;

      const hv = clampByte(h * 255);
      hImg.data[idx] = hv;
      hImg.data[idx + 1] = hv;
      hImg.data[idx + 2] = hv;
      hImg.data[idx + 3] = 255;
    }
  }

  baseAlb.getContext('2d').putImageData(aImg, 0, 0);
  baseRgh.getContext('2d').putImageData(rImg, 0, 0);
  baseHgt.getContext('2d').putImageData(hImg, 0, 0);

  const albedoCanvas = upscaleBaseCanvas(baseAlb, size);
  const roughCanvas = upscaleBaseCanvas(baseRgh, Math.min(size, 512));
  const heightCanvas = upscaleBaseCanvas(baseHgt, Math.min(size, 512));

  // Crisp vertical bark cracks & flaky plate edges
  const aCtx = albedoCanvas.getContext('2d');
  const hCtx = heightCanvas.getContext('2d');
  const rng = makeRng(56891);
  const sAux = heightCanvas.width / size;
  const crackCount = Math.round(90 * (size / 512));
  for (let i = 0; i < crackCount; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = size * (0.08 + rng() * 0.22);
    const w = Math.max(1, size * (0.002 + rng() * 0.004));
    drawWrapped(size, x, y, len, (wx, wy) => {
      aCtx.strokeStyle = 'rgba(24, 16, 11, 0.55)';
      aCtx.lineWidth = w;
      aCtx.beginPath();
      aCtx.moveTo(wx, wy);
      aCtx.lineTo(wx + (rng() - 0.5) * size * 0.02, wy + len);
      aCtx.stroke();

      hCtx.strokeStyle = 'rgba(18, 18, 18, 0.72)';
      hCtx.lineWidth = Math.max(1, w * sAux);
      hCtx.beginPath();
      hCtx.moveTo(wx * sAux, wy * sAux);
      hCtx.lineTo((wx + (rng() - 0.5) * size * 0.02) * sAux, (wy + len) * sAux);
      hCtx.stroke();
    });
  }

  return {
    map: finalizeTexture(albedoCanvas, true, anisotropy),
    normalMap: createSobelNormalFromCanvas(heightCanvas, heightCanvas.width, 3.2, anisotropy),
    roughnessMap: finalizeTexture(roughCanvas, false, anisotropy),
  };
}

/**
 * 13. Sharpened Alpha-Tested Veined Pine & Conifer Foliage Cluster Card Texture
 *     Rendered cleanly with golden-hour sunlit needle tips & darker inner-branch ambient occlusion.
 */
function createFoliageCardTexture(size, anisotropy) {
  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  const rng = makeRng(77123);
  const cx = size * 0.5;
  const cy = size * 0.52;

  // Draw dense layered conifer boughs radiating from inner shaded core to sunlit outer needle tips
  const branchCount = 26;
  for (let b = 0; b < branchCount; b++) {
    const baseAngle = (b / branchCount) * Math.PI * 2 + (rng() - 0.5) * 0.18;
    const branchLen = size * (0.28 + rng() * 0.17);
    const bx1 = cx + Math.cos(baseAngle) * size * 0.04;
    const by1 = cy + Math.sin(baseAngle) * size * 0.04;
    const bx2 = cx + Math.cos(baseAngle) * branchLen;
    const by2 = cy + Math.sin(baseAngle) * branchLen;

    // Woody inner twig stem
    ctx.strokeStyle = 'rgba(54, 42, 28, 0.92)';
    ctx.lineWidth = Math.max(1.5, size * 0.008);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(bx1, by1);
    ctx.lineTo(bx2, by2);
    ctx.stroke();

    // Fine veined pine needles along each bough
    const needlePairs = 26;
    for (let n = 0; n < needlePairs; n++) {
      const t = n / needlePairs;
      const nx = bx1 + (bx2 - bx1) * t;
      const ny = by1 + (by2 - by1) * t;
      const nLen = size * (0.048 + (1.0 - t * 0.55) * 0.055) * (0.75 + rng() * 0.45);
      const nWidth = Math.max(1.2, size * (0.0055 + (1 - t) * 0.003));

      // Darker inner-branch AO transitioning to warm sunlit golden-olive needle tips
      const ao = 0.42 + t * 0.68;
      const sunTip = Math.pow(t, 1.8);
      const r = clampByte((42 + sunTip * 52 + rng() * 14) * ao);
      const g = clampByte((76 + sunTip * 54 + rng() * 18) * ao);
      const bl = clampByte((34 + sunTip * 18 + rng() * 10) * ao);

      for (const side of [-1, 1]) {
        const na = baseAngle + side * (0.58 + (rng() - 0.5) * 0.25);
        ctx.strokeStyle = `rgb(${r},${g},${bl})`;
        ctx.lineWidth = nWidth;
        ctx.beginPath();
        ctx.moveTo(nx, ny);
        ctx.lineTo(nx + Math.cos(na) * nLen, ny + Math.sin(na) * nLen);
        ctx.stroke();
      }
    }
  }

  // Fill soft inner bough needles so alpha-tested cone silhouettes look rich & lush without hollow gaps
  for (let i = 0; i < 180; i++) {
    const rad = Math.sqrt(rng()) * size * 0.34;
    const ang = rng() * Math.PI * 2;
    const x = cx + Math.cos(ang) * rad;
    const y = cy + Math.sin(ang) * rad;
    const t = rad / (size * 0.34);
    const len = size * (0.045 + rng() * 0.04);
    const na = ang + (rng() - 0.5) * 1.1;
    const r = clampByte(34 + t * 48 + rng() * 14);
    const g = clampByte(64 + t * 56 + rng() * 18);
    const bl = clampByte(28 + t * 18 + rng() * 10);
    ctx.strokeStyle = `rgb(${r},${g},${bl})`;
    ctx.lineWidth = Math.max(1.5, size * 0.0075);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(na) * len, y + Math.sin(na) * len);
    ctx.stroke();
  }

  return {
    map: finalizeTexture(canvas, true, anisotropy, false),
  };
}

/**
 * 14. Legacy Body Metal Micro-Noise (preserved for full API compatibility)
 */
function createBodyMetalTextures(size, anisotropy) {
  const roughCanvas = makeCanvas(size);
  const roughCtx = roughCanvas.getContext('2d');
  const roughImg = roughCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const flake = tileableFbm(u, v, 32, 2, 709);
      const orangePeel = tileableFbm(u, v, 8, 2, 811);
      heights[y * size + x] = 0.5 + (orangePeel - 0.5) * 0.15 + (flake - 0.5) * 0.08;

      const roughVal = clampByte((0.36 + (flake - 0.5) * 0.08) * 255);
      const idx = (y * size + x) * 4;
      roughImg.data[idx] = roughVal;
      roughImg.data[idx + 1] = roughVal;
      roughImg.data[idx + 2] = roughVal;
      roughImg.data[idx + 3] = 255;
    }
  }

  roughCtx.putImageData(roughImg, 0, 0);

  return {
    normalMap: createSobelNormalFromArray(heights, size, 0.35, anisotropy),
    roughnessMap: finalizeTexture(roughCanvas, false, anisotropy),
  };
}

/**
 * 15. Soft Radial Ground Contact Shadow Texture
 */
function createContactShadowTexture() {
  const size = 256;
  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);
  const grad = ctx.createRadialGradient(
    size * 0.5,
    size * 0.5,
    size * 0.08,
    size * 0.5,
    size * 0.5,
    size * 0.48
  );
  grad.addColorStop(0, 'rgba(8, 10, 9, 0.82)');
  grad.addColorStop(0.52, 'rgba(8, 10, 9, 0.48)');
  grad.addColorStop(0.82, 'rgba(8, 10, 9, 0.16)');
  grad.addColorStop(1, 'rgba(8, 10, 9, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * 16. Soft Multi-Lobe Radial Cloud Sprite (Dust / Mud Clods / Splash Foam / Bubbles)
 */
function createParticleSpriteTexture() {
  const size = 128;
  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  const lobes = [
    { x: 0.5, y: 0.5, r: 0.44, a: 0.78 },
    { x: 0.42, y: 0.45, r: 0.31, a: 0.46 },
    { x: 0.59, y: 0.47, r: 0.29, a: 0.44 },
    { x: 0.51, y: 0.58, r: 0.3, a: 0.42 },
  ];

  for (const l of lobes) {
    const cx = l.x * size;
    const cy = l.y * size;
    const rad = l.r * size;
    const g = ctx.createRadialGradient(cx, cy, rad * 0.06, cx, cy, rad);
    g.addColorStop(0, `rgba(255, 255, 255, ${l.a})`);
    g.addColorStop(0.45, `rgba(255, 255, 255, ${l.a * 0.52})`);
    g.addColorStop(0.78, `rgba(255, 255, 255, ${l.a * 0.14})`);
    g.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * 17. Real-Time 3D Mud/Dirt Recessed Tyre Tread Track Decal PBR Set
 *     Darkened lug cavity albedo with smooth feathered alpha + crisp Sobel recessed normal map.
 */
function createTireTrackTextures(anisotropy) {
  const size = 256;
  const albedo = makeCanvas(size);
  const height = makeCanvas(size);
  const aCtx = albedo.getContext('2d');
  const hCtx = height.getContext('2d');

  aCtx.clearRect(0, 0, size, size);
  hCtx.fillStyle = 'rgb(142,142,142)';
  hCtx.fillRect(0, 0, size, size);

  // Subtle depressed tire trough + raised side mud walls in height map
  const troughGrad = hCtx.createLinearGradient(0, 0, size, 0);
  troughGrad.addColorStop(0.0, 'rgb(142,142,142)');
  troughGrad.addColorStop(0.11, 'rgb(218,218,218)');
  troughGrad.addColorStop(0.22, 'rgb(96,96,96)');
  troughGrad.addColorStop(0.5, 'rgb(108,108,108)');
  troughGrad.addColorStop(0.78, 'rgb(96,96,96)');
  troughGrad.addColorStop(0.89, 'rgb(218,218,218)');
  troughGrad.addColorStop(1.0, 'rgb(142,142,142)');
  hCtx.fillStyle = troughGrad;
  hCtx.fillRect(0, 0, size, size);

  // Soft darkened track base across tire width
  const baseGrad = aCtx.createLinearGradient(0, 0, size, 0);
  baseGrad.addColorStop(0.0, 'rgba(32, 22, 14, 0.0)');
  baseGrad.addColorStop(0.14, 'rgba(42, 30, 19, 0.42)');
  baseGrad.addColorStop(0.24, 'rgba(26, 18, 12, 0.56)');
  baseGrad.addColorStop(0.5, 'rgba(34, 24, 16, 0.46)');
  baseGrad.addColorStop(0.76, 'rgba(26, 18, 12, 0.56)');
  baseGrad.addColorStop(0.86, 'rgba(42, 30, 19, 0.42)');
  baseGrad.addColorStop(1.0, 'rgba(32, 22, 14, 0.0)');
  aCtx.fillStyle = baseGrad;
  aCtx.fillRect(0, 0, size, size);

  // Staggered off-road mud-terrain chevron tread lug cavities
  const rows = 5;
  const rowStep = size / rows;
  for (let r = 0; r < rows; r++) {
    const y0 = r * rowStep + rowStep * 0.18;
    const lugH = rowStep * 0.48;

    // Left shoulder angled lug depression
    aCtx.save();
    aCtx.translate(size * 0.31, y0 + lugH * 0.5);
    aCtx.rotate(-0.26);
    aCtx.fillStyle = 'rgba(16, 11, 7, 0.72)';
    aCtx.fillRect(-size * 0.14, -lugH * 0.45, size * 0.28, lugH * 0.9);
    aCtx.restore();

    hCtx.save();
    hCtx.translate(size * 0.31, y0 + lugH * 0.5);
    hCtx.rotate(-0.26);
    hCtx.fillStyle = 'rgb(28, 28, 28)';
    hCtx.fillRect(-size * 0.14, -lugH * 0.45, size * 0.28, lugH * 0.9);
    hCtx.restore();

    // Right shoulder offset angled lug depression
    const y1 = y0 + rowStep * 0.45;
    aCtx.save();
    aCtx.translate(size * 0.69, y1 + lugH * 0.5);
    aCtx.rotate(0.26);
    aCtx.fillStyle = 'rgba(16, 11, 7, 0.72)';
    aCtx.fillRect(-size * 0.14, -lugH * 0.45, size * 0.28, lugH * 0.9);
    aCtx.restore();

    hCtx.save();
    hCtx.translate(size * 0.69, y1 + lugH * 0.5);
    hCtx.rotate(0.26);
    hCtx.fillStyle = 'rgb(28, 28, 28)';
    hCtx.fillRect(-size * 0.14, -lugH * 0.45, size * 0.28, lugH * 0.9);
    hCtx.restore();

    // Center traction block impression
    aCtx.fillStyle = 'rgba(20, 14, 9, 0.55)';
    aCtx.fillRect(size * 0.44, y0 + rowStep * 0.22, size * 0.12, lugH * 0.78);
    hCtx.fillStyle = 'rgb(42, 42, 42)';
    hCtx.fillRect(size * 0.44, y0 + rowStep * 0.22, size * 0.12, lugH * 0.78);
  }

  // Soft vertical top/bottom feathering so stamped tread decals chain cleanly with zero hard edges
  aCtx.globalCompositeOperation = 'destination-in';
  const fadeV = aCtx.createLinearGradient(0, 0, 0, size);
  fadeV.addColorStop(0.0, 'rgba(255,255,255,0)');
  fadeV.addColorStop(0.18, 'rgba(255,255,255,1)');
  fadeV.addColorStop(0.82, 'rgba(255,255,255,1)');
  fadeV.addColorStop(1.0, 'rgba(255,255,255,0)');
  aCtx.fillStyle = fadeV;
  aCtx.fillRect(0, 0, size, size);
  aCtx.globalCompositeOperation = 'source-over';

  return {
    map: finalizeTexture(albedo, true, anisotropy, false),
    normalMap: createSobelNormalFromCanvas(height, size, 4.4, anisotropy),
  };
}

/**
 * Procedural Interior Dashboard Matte Pebble-Grain Leather PBR Normal & Roughness Maps
 * Tileable 512px (256px mobile/LOW) automotive cabin grain with 8x8 repeat.
 */
function createInteriorLeatherTextures(size, anisotropy) {
  const heightCanvas = makeCanvas(size);
  const hCtx = heightCanvas.getContext('2d');
  const roughCanvas = makeCanvas(size);
  const rCtx = roughCanvas.getContext('2d');

  const hImg = hCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const hd = hImg.data;
  const rd = rImg.data;

  // Multi-scale pebble grain using seamless Worley cell domes + subtle crease valleys
  const cells = 38;
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const gx = u * cells;
      const gy = v * cells;
      const ix = Math.floor(gx);
      const iy = Math.floor(gy);
      const fx = gx - ix;
      const fy = gy - iy;

      let minD = 9.0;
      let secondD = 9.0;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const cx = ((ix + ox) % cells + cells) % cells;
          const cy = ((iy + oy) % cells + cells) % cells;
          const h1 = Math.sin(cx * 127.1 + cy * 311.7) * 43758.5453;
          const h2 = Math.sin(cx * 269.5 + cy * 183.3) * 43758.5453;
          const jx = (h1 - Math.floor(h1)) * 0.68 + 0.16;
          const jy = (h2 - Math.floor(h2)) * 0.68 + 0.16;
          const dx = ox + jx - fx;
          const dy = oy + jy - fy;
          const d = Math.hypot(dx, dy);
          if (d < minD) {
            secondD = minD;
            minD = d;
          } else if (d < secondD) {
            secondD = d;
          }
        }
      }

      const ridge = Math.min(1, Math.max(0, (secondD - minD) * 2.5));
      const dome = Math.pow(ridge, 0.54);
      const micro =
        (Math.sin(u * Math.PI * 72 + v * Math.PI * 56) * 0.5 + 0.5) * 0.1;
      const hVal = Math.min(255, Math.max(0, Math.round((dome * 0.9 + micro) * 255)));
      // Raised pebble crowns get subtle satin sheen, deep grain pores stay matte
      const rVal = Math.min(255, Math.max(0, Math.round((0.92 - dome * 0.14) * 255)));

      const idx = (y * size + x) * 4;
      hd[idx] = hVal;
      hd[idx + 1] = hVal;
      hd[idx + 2] = hVal;
      hd[idx + 3] = 255;

      rd[idx] = rVal;
      rd[idx + 1] = rVal;
      rd[idx + 2] = rVal;
      rd[idx + 3] = 255;
    }
  }

  hCtx.putImageData(hImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const normalMap = createSobelNormalFromCanvas(heightCanvas, size, 2.2, anisotropy);
  normalMap.repeat.set(8, 8);
  const roughnessMap = finalizeTexture(roughCanvas, false, anisotropy, true);
  roughnessMap.repeat.set(8, 8);

  return { normalMap, roughnessMap };
}

/**
 * Procedural Directional Brushed Aluminum / Satin Silver Interior Trim PBR Maps
 * Fine horizontal brushed streaks for AC vent bezels, console U-trim & steering wheel spokes.
 */
function createBrushedSilverTextures(size, anisotropy) {
  const roughCanvas = makeCanvas(size);
  const rCtx = roughCanvas.getContext('2d');
  const heightCanvas = makeCanvas(size);
  const hCtx = heightCanvas.getContext('2d');

  const rImg = rCtx.createImageData(size, size);
  const hImg = hCtx.createImageData(size, size);
  const rd = rImg.data;
  const hd = hImg.data;

  for (let y = 0; y < size; y++) {
    const rowSeed = Math.sin(y * 91.7) * 43758.5453;
    const rowStreak = rowSeed - Math.floor(rowSeed);
    const fineBand = Math.sin(y * 1.85) * 0.5 + 0.5;
    for (let x = 0; x < size; x++) {
      const micro = Math.sin(x * 0.14 + y * 23.1) * 0.5 + 0.5;
      const streak = rowStreak * 0.62 + fineBand * 0.22 + micro * 0.16;
      const rVal = Math.min(255, Math.max(0, Math.round((0.24 + streak * 0.2) * 255)));
      const hVal = Math.min(255, Math.max(0, Math.round((0.42 + streak * 0.32) * 255)));
      const idx = (y * size + x) * 4;
      rd[idx] = rVal;
      rd[idx + 1] = rVal;
      rd[idx + 2] = rVal;
      rd[idx + 3] = 255;

      hd[idx] = hVal;
      hd[idx + 1] = hVal;
      hd[idx + 2] = hVal;
      hd[idx + 3] = 255;
    }
  }

  rCtx.putImageData(rImg, 0, 0);
  hCtx.putImageData(hImg, 0, 0);

  const roughnessMap = finalizeTexture(roughCanvas, false, anisotropy, true);
  roughnessMap.repeat.set(4, 4);
  const normalMap = createSobelNormalFromCanvas(heightCanvas, size, 0.75, anisotropy);
  normalMap.repeat.set(4, 4);

  return { roughnessMap, normalMap };
}

/**
 * Procedural Honeycomb / Hexagonal Quilted Stitched Leather Seat Center PBR Maps
 * Matches the dark charcoal stitched hexagonal bolsters visible in modern off-road SUVs.
 */
function createSeatQuiltTextures(size, anisotropy) {
  const albedoCanvas = makeCanvas(size);
  const aCtx = albedoCanvas.getContext('2d');
  const heightCanvas = makeCanvas(size);
  const hCtx = heightCanvas.getContext('2d');

  // Deep charcoal matte leather base
  aCtx.fillStyle = '#1e2024';
  aCtx.fillRect(0, 0, size, size);
  hCtx.fillStyle = 'rgb(215, 215, 215)';
  hCtx.fillRect(0, 0, size, size);

  // Tileable hexagonal honeycomb cushion pads + recessed stitch channels
  const cols = 6;
  const rows = 7;
  const dx = size / cols;
  const dy = size / rows;
  const r = dx * 0.56;

  function drawHex(ctx, cx, cy, rad) {
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const ang = (Math.PI / 3) * i + Math.PI / 6;
      const px = cx + Math.cos(ang) * rad;
      const py = cy + Math.sin(ang) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }

  for (let row = -1; row <= rows + 1; row++) {
    for (let col = -1; col <= cols + 1; col++) {
      const cx = (col + (row % 2 !== 0 ? 0.5 : 0)) * dx;
      const cy = row * dy;

      // Soft pillowed height dome per hex cell
      const hGrad = hCtx.createRadialGradient(cx, cy, r * 0.1, cx, cy, r * 1.05);
      hGrad.addColorStop(0.0, 'rgb(245, 245, 245)');
      hGrad.addColorStop(0.74, 'rgb(190, 190, 190)');
      hGrad.addColorStop(1.0, 'rgb(64, 64, 64)');
      drawHex(hCtx, cx, cy, r * 0.96);
      hCtx.fillStyle = hGrad;
      hCtx.fill();

      // Recessed stitched crease in height map
      drawHex(hCtx, cx, cy, r * 0.96);
      hCtx.strokeStyle = 'rgb(24, 24, 24)';
      hCtx.lineWidth = Math.max(2, size / 96);
      hCtx.stroke();

      // Subtle darker crease + crisp contrast charcoal-silver stitch dashes on albedo
      const aGrad = aCtx.createRadialGradient(cx, cy, r * 0.1, cx, cy, r);
      aGrad.addColorStop(0.0, '#25282d');
      aGrad.addColorStop(0.8, '#1c1f23');
      aGrad.addColorStop(1.0, '#121417');
      drawHex(aCtx, cx, cy, r * 0.96);
      aCtx.fillStyle = aGrad;
      aCtx.fill();

      // Perforated breathable leather micro-dots in cell center
      aCtx.fillStyle = '#141619';
      const dotR = Math.max(0.8, size / 280);
      for (let py = -1; py <= 1; py++) {
        for (let px = -1; px <= 1; px++) {
          aCtx.beginPath();
          aCtx.arc(cx + px * r * 0.28, cy + py * r * 0.28, dotR, 0, Math.PI * 2);
          aCtx.fill();
        }
      }

      // Crisp dashed stitch line along hex edges
      aCtx.save();
      drawHex(aCtx, cx, cy, r * 0.95);
      aCtx.strokeStyle = '#3b4048';
      aCtx.lineWidth = Math.max(1.1, size / 200);
      aCtx.setLineDash([Math.max(3, size / 68), Math.max(2.5, size / 85)]);
      aCtx.stroke();
      aCtx.restore();
    }
  }

  const map = finalizeTexture(albedoCanvas, true, anisotropy, true);
  map.repeat.set(3, 3);
  const normalMap = createSobelNormalFromCanvas(heightCanvas, size, 3.2, anisotropy);
  normalMap.repeat.set(3, 3);

  return { map, normalMap };
}

function yieldFrame() {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      requestAnimationFrame(finish);
      setTimeout(finish, 32);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function packTerrainBiomeMaps(parts, auxSize, anisotropy) {
  const packSize = Math.min(auxSize, 1024);
  const aoPackSize = Math.min(auxSize, 512);
  parts.terrainHeights = packBiomeChannels(
    parts.dirt?._heightCanvas,
    parts.mud?._heightCanvas,
    parts.rock?._heightCanvas,
    parts.moss?._heightCanvas,
    packSize,
    anisotropy
  );
  parts.terrainAO = packBiomeChannels(
    parts.dirt?._aoCanvas,
    parts.mud?._aoCanvas,
    parts.rock?._aoCanvas,
    parts.moss?._aoCanvas,
    aoPackSize,
    anisotropy
  );
  parts.terrainRoughness = packBiomeChannels(
    parts.mud?._roughCanvas,
    parts.rock?._roughCanvas,
    parts.moss?._roughCanvas,
    null,
    packSize,
    anisotropy
  );

  // Release temporary raw staging canvases immediately for low memory footprint
  [parts.dirt, parts.mud, parts.rock, parts.moss].forEach((b) => {
    if (!b) return;
    delete b._heightCanvas;
    delete b._aoCanvas;
    delete b._roughCanvas;
  });
}

function assembleTextureSuite(cfg, parts) {
  const meta = {
    tier: cfg.tier,
    label: cfg.label,
    macroSize: cfg.macroSize,
    microSize: cfg.microSize,
    vehicleAtlasSize: cfg.vehicleAtlasSize,
    tireSize: cfg.tireSize,
    anisotropy: cfg.anisotropy,
    maxTextureSize: cfg.maxTextureSize,
    microDetailEnabled: cfg.microDetailEnabled,
    vehicleLodTier: cfg.vehicleLodTier,
    dprMultiplier: cfg.dprMultiplier,
    pomSteps: cfg.pomSteps,
    pomSelfShadow: cfg.pomSelfShadow,
    gtaoEnabled: cfg.gtaoEnabled,
    stoneCount: cfg.stoneCount,
    shadowMapSize: cfg.shadowMapSize,
    grassMultiplier: cfg.grassMultiplier,
    externalPackLoaded: false,
  };

  function dispose() {
    [
      parts.dirt,
      parts.mud,
      parts.rock,
      parts.moss,
      parts.tire,
      parts.tireTrack,
      parts.vehicleBody,
      parts.vehicleBedliner,
      parts.interiorLeather,
      parts.brushedSilver,
      parts.seatQuilt,
      parts.wheelMetal,
      parts.bark,
      parts.foliageCard,
      parts.bodyMetal,
    ].forEach((set) => {
      if (set) {
        Object.values(set).forEach((tex) => tex?.dispose?.());
      }
    });
    parts.terrainHeights?.dispose?.();
    parts.terrainAO?.dispose?.();
    parts.terrainRoughness?.dispose?.();
    parts.microDetail?.dispose?.();
    parts.paintFlakeNormal?.dispose?.();
    parts.waterNormal?.dispose?.();
    parts.contactShadow?.dispose?.();
    parts.particleSprite?.dispose?.();
  }

  return {
    ...parts,
    meta,
    dispose,
  };
}

/**
 * Non-blocking Async Ultra PBR Texture Suite Generator
 * Yields between each biome/asset build so the browser never freezes and the loading bar updates smoothly.
 */
export async function createProceduralTexturesAsync(
  renderer,
  requestedTier = DEFAULT_TEXTURE_TIER,
  onProgress = null
) {
  const cfg = resolveTextureTierConfig(requestedTier, renderer);
  const auxSize = Math.min(cfg.macroSize, 2048);
  const parts = {};

  const steps = [
    {
      label: 'Synthesizing Packed Dirt, Height & Cavity AO...',
      run: () => {
        parts.dirt = createDirtTextures(cfg.macroSize, auxSize, cfg.anisotropy);
      },
    },
    {
      label: 'Synthesizing Wet Boggy Mud & Rut Relief...',
      run: () => {
        parts.mud = createMudTextures(cfg.macroSize, auxSize, cfg.anisotropy);
      },
    },
    {
      label: 'Synthesizing Stratified Granite & Fissures...',
      run: () => {
        parts.rock = createRockTextures(cfg.macroSize, auxSize, cfg.anisotropy);
      },
    },
    {
      label: 'Synthesizing Forest Undergrowth & Packing POM Maps...',
      run: () => {
        parts.moss = createMossTextures(Math.min(cfg.macroSize, 2048), Math.min(auxSize, 1024), cfg.anisotropy);
        packTerrainBiomeMaps(parts, auxSize, cfg.anisotropy);
      },
    },
    {
      label: 'Baking 16x Micro-Detail Normal & Grain...',
      run: () => {
        parts.microDetail = createMicroDetailTexture(cfg.microSize, cfg.anisotropy);
        parts.tireTrack = createTireTrackTextures(cfg.anisotropy);
      },
    },
    {
      label: 'Building Automotive Clearcoat & Cabin Leather...',
      run: () => {
        parts.paintFlakeNormal = createPaintFlakeNormalTexture(cfg.paintFlakeSize, cfg.anisotropy);
        parts.vehicleBody = createVehicleBodyAtlas(cfg.vehicleAtlasSize, cfg.anisotropy);
        parts.vehicleBedliner = createBedlinerTextures(Math.min(cfg.microSize, 512), cfg.anisotropy);
        parts.interiorLeather = createInteriorLeatherTextures(
          cfg.tier === 'LOW' ? 256 : 512,
          cfg.anisotropy
        );
        parts.brushedSilver = createBrushedSilverTextures(256, cfg.anisotropy);
        parts.seatQuilt = createSeatQuiltTextures(
          cfg.tier === 'LOW' ? 256 : 512,
          cfg.anisotropy
        );
        parts.bodyMetal = createBodyMetalTextures(256, cfg.anisotropy);
      },
    },
    {
      label: 'Molding Mud-Terrain Tires & Gunmetal Rims...',
      run: () => {
        parts.tire = createTireTextures(cfg.tireSize, cfg.anisotropy);
        parts.wheelMetal = createWheelMetalTextures(Math.min(cfg.microSize, 512), cfg.anisotropy);
      },
    },
    {
      label: 'Crafting Fissured Bark, Foliage & River Ripples...',
      run: () => {
        parts.bark = createBarkTextures(cfg.barkSize, cfg.anisotropy);
        parts.foliageCard = createFoliageCardTexture(cfg.foliageSize, cfg.anisotropy);
        parts.waterNormal = createWaterNormalTexture(cfg.waterNormalSize, cfg.anisotropy);
        parts.contactShadow = createContactShadowTexture();
        parts.particleSprite = createParticleSpriteTexture();
      },
    },
  ];

  for (let i = 0; i < steps.length; i++) {
    const pct = Math.round((i / steps.length) * 100);
    onProgress?.(pct, steps[i].label);
    await yieldFrame();
    steps[i].run();
  }

  onProgress?.(100, 'Finalizing 3D POM & GTAO Shaders...');
  await yieldFrame();

  return assembleTextureSuite(cfg, parts);
}

/**
 * Synchronous procedural texture builder (kept for backward compatibility and automated verification)
 */
export function createProceduralTextures(renderer, requestedTier = DEFAULT_TEXTURE_TIER) {
  const cfg = resolveTextureTierConfig(requestedTier, renderer);
  const auxSize = Math.min(cfg.macroSize, 2048);

  const parts = {
    dirt: createDirtTextures(cfg.macroSize, auxSize, cfg.anisotropy),
    mud: createMudTextures(cfg.macroSize, auxSize, cfg.anisotropy),
    rock: createRockTextures(cfg.macroSize, auxSize, cfg.anisotropy),
    moss: createMossTextures(Math.min(cfg.macroSize, 2048), Math.min(auxSize, 1024), cfg.anisotropy),
    microDetail: createMicroDetailTexture(cfg.microSize, cfg.anisotropy),
    tireTrack: createTireTrackTextures(cfg.anisotropy),
    paintFlakeNormal: createPaintFlakeNormalTexture(cfg.paintFlakeSize, cfg.anisotropy),
    vehicleBody: createVehicleBodyAtlas(cfg.vehicleAtlasSize, cfg.anisotropy),
    vehicleBedliner: createBedlinerTextures(Math.min(cfg.microSize, 512), cfg.anisotropy),
    interiorLeather: createInteriorLeatherTextures(
      cfg.tier === 'LOW' ? 256 : 512,
      cfg.anisotropy
    ),
    brushedSilver: createBrushedSilverTextures(256, cfg.anisotropy),
    seatQuilt: createSeatQuiltTextures(
      cfg.tier === 'LOW' ? 256 : 512,
      cfg.anisotropy
    ),
    bodyMetal: createBodyMetalTextures(256, cfg.anisotropy),
    tire: createTireTextures(cfg.tireSize, cfg.anisotropy),
    wheelMetal: createWheelMetalTextures(Math.min(cfg.microSize, 512), cfg.anisotropy),
    bark: createBarkTextures(cfg.barkSize, cfg.anisotropy),
    foliageCard: createFoliageCardTexture(cfg.foliageSize, cfg.anisotropy),
    waterNormal: createWaterNormalTexture(cfg.waterNormalSize, cfg.anisotropy),
    contactShadow: createContactShadowTexture(),
    particleSprite: createParticleSpriteTexture(),
  };

  packTerrainBiomeMaps(parts, auxSize, cfg.anisotropy);
  return assembleTextureSuite(cfg, parts);
}

/**
 * Optional Plug-and-Play 4K/8K Photo-Scanned Texture Pack Loader.
 *
 * Looks for `/textures/manifest.json` (or explicit biome `.webp` files listed in manifest)
 * inside `public/textures/`:
 *   public/textures/manifest.json
 *   public/textures/{dirt,mud,rock,moss}/{albedo,normal,roughness}.webp
 *   public/textures/{bark,tire}/{albedo,normal,roughness}.webp (optional)
 *
 * Never runs unsolicited fetches on startup when `public/textures/` is empty,
 * keeping default DevTools 100% free of 404 console spam.
 */
export async function loadExternalTexturePack(textures, renderer, baseUrl = '/textures') {
  const anisotropy = textures?.meta?.anisotropy ?? Math.min(8, renderer?.capabilities?.getMaxAnisotropy?.() || 4);
  const loader = new THREE.TextureLoader();

  const loadSingleTexture = (url, isColor) =>
    new Promise((resolve) => {
      loader.load(
        url,
        (tex) => {
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.RepeatWrapping;
          tex.generateMipmaps = true;
          tex.minFilter = THREE.LinearMipmapLinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.anisotropy = anisotropy;
          tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
          tex.needsUpdate = true;
          resolve(tex);
        },
        undefined,
        () => resolve(null)
      );
    });

  let manifest = null;
  try {
    const res = await fetch(`${baseUrl}/manifest.json`, { cache: 'no-cache' });
    if (res.ok) {
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        manifest = await res.json();
      }
    }
  } catch {
    manifest = null;
  }

  if (!manifest || typeof manifest !== 'object') {
    return {
      loadedCount: 0,
      biomes: [],
      message: 'No pack in public/textures/manifest.json — keeping Ultra Procedural PBR',
    };
  }

  const supportedTargets = ['dirt', 'mud', 'rock', 'moss', 'bark', 'tire'];
  const loadedBiomes = [];
  let loadedCount = 0;

  for (const key of supportedTargets) {
    const entry = manifest[key];
    if (!entry || !textures[key]) continue;

    const ext = entry.ext || manifest.ext || 'webp';
    const albedoUrl = entry.albedo ? `${baseUrl}/${entry.albedo}` : `${baseUrl}/${key}/albedo.${ext}`;
    const normalUrl = entry.normal ? `${baseUrl}/${entry.normal}` : `${baseUrl}/${key}/normal.${ext}`;
    const roughUrl = entry.roughness ? `${baseUrl}/${entry.roughness}` : `${baseUrl}/${key}/roughness.${ext}`;

    const [albTex, nrmTex, rghTex] = await Promise.all([
      entry.albedo === false ? Promise.resolve(null) : loadSingleTexture(albedoUrl, true),
      entry.normal === false ? Promise.resolve(null) : loadSingleTexture(normalUrl, false),
      entry.roughness === false ? Promise.resolve(null) : loadSingleTexture(roughUrl, false),
    ]);

    let changed = false;
    if (albTex) {
      textures[key].map?.dispose?.();
      textures[key].map = albTex;
      loadedCount++;
      changed = true;
    }
    if (nrmTex) {
      textures[key].normalMap?.dispose?.();
      textures[key].normalMap = nrmTex;
      loadedCount++;
      changed = true;
    }
    if (rghTex) {
      textures[key].roughnessMap?.dispose?.();
      textures[key].roughnessMap = rghTex;
      loadedCount++;
      changed = true;
    }
    if (changed) loadedBiomes.push(key);
  }

  if (loadedCount > 0 && textures.meta) {
    textures.meta.externalPackLoaded = true;
  }

  return {
    loadedCount,
    biomes: loadedBiomes,
    message:
      loadedCount > 0
        ? `Streamed ${loadedCount} scanned maps (${loadedBiomes.join(', ')})`
        : 'Manifest found, but no readable texture files loaded',
  };
}
