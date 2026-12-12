import * as THREE from 'three';
import { PERF_CAPS } from './config.js';

/**
 * Phase 3 Pooled Soft Alpha-Blended Sprite Particle System (1 Single Draw Call)
 * Cap: 200 active sprites on Desktop, 80 on Mobile.
 *
 * Supports:
 *  - Warm tan dust plumes on DIRT
 *  - Dark heavy mud clods & spray in MUD
 *  - Foamy white bow-wave splashes & wheel spray mist in WATER
 *  - Rising underwater exhaust bubbles from getExhaustWorld()
 */
export function createParticleSystem(scene, textures) {
  const maxCount = PERF_CAPS.maxParticles;

  const positions = new Float32Array(maxCount * 3);
  const colors = new Float32Array(maxCount * 3);
  const sizes = new Float32Array(maxCount);
  const alphas = new Float32Array(maxCount);

  const pool = [];
  for (let i = 0; i < maxCount; i++) {
    pool.push({
      active: false,
      age: 0,
      maxAge: 1,
      x: 0,
      y: -999,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      gravity: 0,
      drag: 1.5,
      startSize: 0.4,
      endSize: 1.2,
      maxAlpha: 0.5,
      r: 1,
      g: 1,
      b: 1,
      waterCapY: 999,
    });
    positions[i * 3 + 1] = -999;
    sizes[i] = 0;
    alphas[i] = 0;
  }

  let cursor = 0;

  const geometry = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  const colAttr = new THREE.BufferAttribute(colors, 3);
  const sizeAttr = new THREE.BufferAttribute(sizes, 1);
  const alphaAttr = new THREE.BufferAttribute(alphas, 1);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  colAttr.setUsage(THREE.DynamicDrawUsage);
  sizeAttr.setUsage(THREE.DynamicDrawUsage);
  alphaAttr.setUsage(THREE.DynamicDrawUsage);

  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('aColor', colAttr);
  geometry.setAttribute('aSize', sizeAttr);
  geometry.setAttribute('aAlpha', alphaAttr);

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uSprite: { value: textures.particleSprite },
      uPixelScale: { value: 360.0 },
    },
    vertexShader: `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aAlpha;
      varying vec3 vColor;
      varying float vAlpha;
      uniform float uPixelScale;

      void main() {
        vColor = aColor;
        vAlpha = aAlpha;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        float dist = max(1.2, -mvPosition.z);
        gl_PointSize = clamp((aSize * uPixelScale) / dist, 0.0, 96.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uSprite;
      varying vec3 vColor;
      varying float vAlpha;

      void main() {
        if (vAlpha <= 0.004) discard;
        vec4 tex = texture2D(uSprite, gl_PointCoord);
        float alpha = tex.a * vAlpha;
        if (alpha <= 0.004) discard;
        gl_FragColor = vec4(vColor * tex.rgb, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 4;
  scene.add(points);

  function spawn(spec) {
    const p = pool[cursor];
    cursor = (cursor + 1) % maxCount;

    p.active = true;
    p.age = 0;
    p.maxAge = spec.maxAge;
    p.x = spec.x;
    p.y = spec.y;
    p.z = spec.z;
    p.vx = spec.vx;
    p.vy = spec.vy;
    p.vz = spec.vz;
    p.gravity = spec.gravity;
    p.drag = spec.drag;
    p.startSize = spec.startSize;
    p.endSize = spec.endSize;
    p.maxAlpha = spec.maxAlpha;
    p.r = spec.r;
    p.g = spec.g;
    p.b = spec.b;
    p.waterCapY = spec.waterCapY ?? 999;
  }

  function emitDirtDust(pos, vel, intensity = 1) {
    const spread = 0.45;
    spawn({
      x: pos.x + (Math.random() - 0.5) * 0.28,
      y: pos.y + 0.08,
      z: pos.z + (Math.random() - 0.5) * 0.28,
      vx: vel.x * 0.2 + (Math.random() - 0.5) * spread,
      vy: 0.45 + Math.random() * 0.65 * intensity,
      vz: vel.z * 0.2 + (Math.random() - 0.5) * spread,
      gravity: -0.15,
      drag: 1.6,
      startSize: 0.48,
      endSize: 1.75 + Math.random() * 0.5,
      maxAge: 0.85 + Math.random() * 0.45,
      maxAlpha: Math.min(0.42, 0.24 * intensity),
      r: 0.72,
      g: 0.58,
      b: 0.43,
    });
  }

  function emitMudClod(pos, vel, intensity = 1) {
    spawn({
      x: pos.x + (Math.random() - 0.5) * 0.24,
      y: pos.y + 0.12,
      z: pos.z + (Math.random() - 0.5) * 0.24,
      vx: vel.x * 0.35 + (Math.random() - 0.5) * 1.4,
      vy: 1.4 + Math.random() * 1.9 * intensity,
      vz: vel.z * 0.35 + (Math.random() - 0.5) * 1.4,
      gravity: -7.8,
      drag: 0.65,
      startSize: 0.28 + Math.random() * 0.16,
      endSize: 0.42,
      maxAge: 0.52 + Math.random() * 0.25,
      maxAlpha: Math.min(0.82, 0.65 * intensity),
      r: 0.24,
      g: 0.18,
      b: 0.13,
    });
  }

  function emitWaterSplash(pos, vel, intensity = 1) {
    spawn({
      x: pos.x + (Math.random() - 0.5) * 0.42,
      y: pos.y + 0.08,
      z: pos.z + (Math.random() - 0.5) * 0.42,
      vx: vel.x * 0.25 + (Math.random() - 0.5) * 2.2 * intensity,
      vy: 1.3 + Math.random() * 2.1 * intensity,
      vz: vel.z * 0.25 + (Math.random() - 0.5) * 2.2 * intensity,
      gravity: -5.2,
      drag: 1.15,
      startSize: 0.42,
      endSize: 1.45 + Math.random() * 0.5,
      maxAge: 0.58 + Math.random() * 0.3,
      maxAlpha: Math.min(0.7, 0.52 * intensity),
      r: 0.9,
      g: 0.94,
      b: 0.95,
    });
  }

  function emitWaterMist(pos, vel, intensity = 1) {
    spawn({
      x: pos.x + (Math.random() - 0.5) * 0.3,
      y: pos.y + 0.14,
      z: pos.z + (Math.random() - 0.5) * 0.3,
      vx: vel.x * 0.2 + (Math.random() - 0.5) * 1.1,
      vy: 0.7 + Math.random() * 0.95 * intensity,
      vz: vel.z * 0.2 + (Math.random() - 0.5) * 1.1,
      gravity: -1.6,
      drag: 1.8,
      startSize: 0.38,
      endSize: 1.2,
      maxAge: 0.55 + Math.random() * 0.25,
      maxAlpha: Math.min(0.45, 0.32 * intensity),
      r: 0.86,
      g: 0.92,
      b: 0.93,
    });
  }

  function emitExhaustBubble(pos, waterLevel) {
    spawn({
      x: pos.x + (Math.random() - 0.5) * 0.16,
      y: pos.y,
      z: pos.z + (Math.random() - 0.5) * 0.16,
      vx: 0.45 + (Math.random() - 0.5) * 0.35, // Drift slightly downstream with current
      vy: 0.9 + Math.random() * 0.55,
      vz: (Math.random() - 0.5) * 0.35,
      gravity: 0.55, // Buoyant upward bubble rise
      drag: 1.4,
      startSize: 0.16,
      endSize: 0.34,
      maxAge: 0.75 + Math.random() * 0.35,
      maxAlpha: 0.72,
      r: 0.94,
      g: 0.97,
      b: 0.99,
      waterCapY: waterLevel + 0.03,
    });
  }

  function update(dt, viewportHeight = 800) {
    material.uniforms.uPixelScale.value = Math.max(240, viewportHeight * 0.48);

    for (let i = 0; i < maxCount; i++) {
      const p = pool[i];
      if (!p.active) {
        alphas[i] = 0;
        sizes[i] = 0;
        continue;
      }

      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        alphas[i] = 0;
        sizes[i] = 0;
        continue;
      }

      const damp = Math.max(0, 1 - p.drag * dt);
      p.vx *= damp;
      p.vz *= damp;
      p.vy += p.gravity * dt;

      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      if (p.y > p.waterCapY) {
        p.y = p.waterCapY;
        p.vy = 0;
        p.age += dt * 1.4; // Pop bubbles cleanly at water surface
      }

      const t = p.age / p.maxAge;
      const fadeIn = Math.min(1, t * 5.0);
      const fadeOut = 1 - t * t;

      positions[i * 3] = p.x;
      positions[i * 3 + 1] = p.y;
      positions[i * 3 + 2] = p.z;
      colors[i * 3] = p.r;
      colors[i * 3 + 1] = p.g;
      colors[i * 3 + 2] = p.b;
      sizes[i] = p.startSize + (p.endSize - p.startSize) * t;
      alphas[i] = p.maxAlpha * fadeIn * fadeOut;
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    sizeAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
  }

  function applyTextures(newTextures) {
    if (newTextures?.particleSprite) {
      material.uniforms.uSprite.value = newTextures.particleSprite;
    }
  }

  function dispose() {
    scene.remove(points);
    geometry.dispose();
    material.dispose();
  }

  return {
    emitDirtDust,
    emitMudClod,
    emitWaterSplash,
    emitWaterMist,
    emitExhaustBubble,
    update,
    applyTextures,
    dispose,
  };
}
