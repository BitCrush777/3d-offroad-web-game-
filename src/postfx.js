import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { DEVICE } from './config.js';

/**
 * Ground-Truth Ambient Occlusion (GTAO) + Calibrated HDR Bloom Post-Processing Pipeline
 *
 * - Active ONLY on HIGH and ULTRA desktop hardware tiers (cleanly bypassed on AUTO, LOW, Mobile, and Software WebGL)
 * - Uses Three.js EffectComposer + RenderPass + GTAOPass + UnrealBloomPass + OutputPass
 * - UnrealBloomPass threshold is strictly locked to 1.05 (strength 0.22) so ONLY true HDR emissives
 *   (solar disc, LED headlights/halos, brake lights, lightning flashes) bloom — NEVER blue sky or clouds!
 */
export function createPostFX(renderer, scene, camera) {
  let composer = null;
  let gtaoPass = null;
  let bloomPass = null;
  let enabled = false;
  let isUltra = false;
  let width = typeof window !== 'undefined' ? window.innerWidth : 1280;
  let height = typeof window !== 'undefined' ? Math.max(1, window.innerHeight) : 720;

  function ensureComposer() {
    if (composer || DEVICE.isSoftwareGl || DEVICE.isMobile) return;
    try {
      const pixelRatio = renderer.getPixelRatio ? renderer.getPixelRatio() : 1;
      composer = new EffectComposer(renderer);
      composer.setPixelRatio(pixelRatio);
      composer.setSize(width, height);

      const renderPass = new RenderPass(scene, camera);
      composer.addPass(renderPass);

      gtaoPass = new GTAOPass(scene, camera, width, height);
      gtaoPass.output = GTAOPass.OUTPUT.Default;
      gtaoPass.blendIntensity = 0.85;
      gtaoPass.updateGtaoMaterial({
        radius: 0.45,
        distanceExponent: 1.45,
        thickness: 0.82,
        scale: 1.0,
        samples: isUltra ? 16 : 12,
        distanceFallOff: 0.92,
      });
      gtaoPass.updatePdMaterial({
        lumaPhi: 10,
        depthPhi: 2.2,
        normalPhi: 3.0,
        radius: 4,
        radiusExponent: 1,
        rings: 2,
        samples: isUltra ? 16 : 12,
      });
      composer.addPass(gtaoPass);

      // Calibrated HDR Bloom: threshold = 1.05 prevents sky/cloud washout while making sun/LEDs/lightning glow
      bloomPass = new UnrealBloomPass(
        new THREE.Vector2(width, height),
        0.22, // subtle strength
        0.42, // controlled radius
        1.05  // strict HDR threshold > 1.0
      );
      composer.addPass(bloomPass);

      const outputPass = new OutputPass();
      composer.addPass(outputPass);
    } catch {
      composer = null;
      gtaoPass = null;
      bloomPass = null;
      enabled = false;
    }
  }

  function setGraphicsTier(meta) {
    const wantsGtao = Boolean(meta?.gtaoEnabled) && !DEVICE.isSoftwareGl && !DEVICE.isMobile;
    const wantsBloom = Boolean(meta?.bloomEnabled) && !DEVICE.isSoftwareGl && !DEVICE.isMobile;
    isUltra = meta?.tier === 'ULTRA';

    if (wantsGtao || wantsBloom) {
      ensureComposer();
      enabled = Boolean(composer);
      if (gtaoPass) {
        gtaoPass.enabled = wantsGtao;
        if (wantsGtao) {
          gtaoPass.updateGtaoMaterial({
            radius: 0.45,
            distanceExponent: 1.45,
            thickness: 0.82,
            scale: 1.0,
            samples: isUltra ? 16 : 12,
            distanceFallOff: 0.92,
          });
          gtaoPass.updatePdMaterial({
            lumaPhi: 10,
            depthPhi: 2.2,
            normalPhi: 3.0,
            radius: 4,
            radiusExponent: 1,
            rings: 2,
            samples: isUltra ? 16 : 12,
          });
        }
      }
      if (bloomPass) {
        bloomPass.enabled = wantsBloom;
        bloomPass.threshold = 1.05;
        bloomPass.strength = 0.22;
        bloomPass.radius = 0.42;
      }
    } else {
      enabled = false;
    }
  }

  function setSize(w, h, pixelRatio = 1) {
    width = Math.max(1, w);
    height = Math.max(1, h);
    if (composer) {
      composer.setPixelRatio(pixelRatio);
      composer.setSize(width, height);
    }
    if (gtaoPass) {
      gtaoPass.setSize(width, height);
    }
    if (bloomPass) {
      bloomPass.setSize(width, height);
    }
  }

  function render() {
    if (enabled && composer) {
      composer.render();
    } else {
      renderer.render(scene, camera);
    }
  }

  function isEnabled() {
    return enabled;
  }

  function dispose() {
    if (gtaoPass) {
      gtaoPass.dispose();
      gtaoPass = null;
    }
    if (bloomPass) {
      bloomPass.dispose();
      bloomPass = null;
    }
    if (composer) {
      composer.dispose();
      composer = null;
    }
    enabled = false;
  }

  return {
    setGraphicsTier,
    setSize,
    render,
    isEnabled,
    dispose,
  };
}
