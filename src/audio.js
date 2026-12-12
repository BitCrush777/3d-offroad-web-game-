import { AUDIO_SPEC, ENGINE_SPEC, WATER_SPEC } from './config.js';

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

/**
 * Generates a soft-clipping WaveShaper curve for warm 4x4 diesel/V6 engine saturation.
 */
function createDriveCurve(amount = 18) {
  const samples = 256;
  const curve = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = ((3 + amount) * x * 20 * (Math.PI / 180)) / (Math.PI + amount * Math.abs(x));
  }
  return curve;
}

/**
 * Generates a seamless 2-second procedural pink-ish noise buffer for tire, river, mud & PSI audio.
 */
function createProceduralNoiseBuffer(ctx) {
  const length = Math.floor(ctx.sampleRate * 2.0);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.997 * b0 + white * 0.029;
    b1 = 0.985 * b1 + white * 0.032;
    b2 = 0.95 * b2 + white * 0.048;
    // Blend pink body with crisp white texture for gravel/splash detail
    data[i] = clamp((b0 + b1 + b2) * 0.65 + white * 0.35, -1, 1);
  }
  return buffer;
}

/**
 * Phase 4 Zero-Asset Procedural Web Audio Engine
 *
 * Synthesizes:
 *  1. 4x4 Engine Rumble (sawtooth + triangle sub-oscillator -> WaveShaper -> dynamic LP filter)
 *  2. Surface-Reactive Tire Noise (DIRT gravel, MUD squelch, ROCK slip chirp)
 *  3. River Ambient Flow, Wading Splash Surge, Underwater Exhaust Burble & Underwater Camera Muffle
 *  4. Electric Winch Motor Whine + Mechanical One-Shots (PSI Air-Down Hiss, Hard Impact Thud, Winch Latch)
 */
export function createSoundEngine() {
  let ctx = null;
  let initialized = false;
  let muted = false;
  let hidden = false;
  let disposed = false;
  let interiorMode = false;

  // Shared audio graph nodes
  let masterGain = null;
  let underwaterFilter = null;
  let exteriorCabinFilter = null;
  let noiseBuffer = null;

  // Channel 1: 4x4 Engine
  let engineMainOsc = null;
  let engineSubOsc = null;
  let engineFilter = null;
  let engineGain = null;

  // Channel 2: Surface Tire Noise
  let tireSource = null;
  let tireFilter = null;
  let tireGain = null;

  // Channel 3: River Ambient + Wading Splash + Exhaust Bubbles
  let riverSource = null;
  let riverFilter = null;
  let riverGain = null;

  let splashSource = null;
  let splashFilter = null;
  let splashGain = null;

  let bubbleOsc = null;
  let bubbleLfo = null;
  let bubbleLfoGain = null;
  let bubbleGain = null;

  // Channel 4: Electric Winch Motor
  let winchOscA = null;
  let winchOscB = null;
  let winchFilter = null;
  let winchGain = null;

  // Channel 5: Ambient Procedural Rain Patter (Exterior + Warm Cabin Roof Drumming)
  let rainBodySource = null;
  let rainBodyFilter = null;
  let rainPatterFilter = null;
  let rainGain = null;
  let cabinRainFilter = null;
  let cabinRainGain = null;

  function applyMasterMuteState() {
    if (!ctx || !masterGain) return;
    const target = muted || hidden ? 0.0 : AUDIO_SPEC.masterGain;
    masterGain.gain.setTargetAtTime(target, ctx.currentTime, 0.04);
  }

  function applyInteriorAcoustics() {
    if (!ctx || !exteriorCabinFilter) return;
    const targetCutoff = interiorMode
      ? AUDIO_SPEC.cabinCutoffHz ?? 1400
      : AUDIO_SPEC.normalCutoffHz;
    exteriorCabinFilter.frequency.setTargetAtTime(targetCutoff, ctx.currentTime, 0.08);
  }

  /**
   * Lazily initializes and unlocks the native Web Audio graph on first user gesture.
   * Zero autoplay warnings!
   */
  function unlock() {
    if (disposed) return false;
    if (typeof window === 'undefined') return false;

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;

    if (!initialized) {
      try {
        ctx = new AudioCtx();
      } catch {
        return false;
      }

      initialized = true;
      noiseBuffer = createProceduralNoiseBuffer(ctx);

      // Master Underwater Low-Pass Filter -> Master Gain -> Speakers
      underwaterFilter = ctx.createBiquadFilter();
      underwaterFilter.type = 'lowpass';
      underwaterFilter.frequency.value = AUDIO_SPEC.normalCutoffHz;
      underwaterFilter.Q.value = 0.7;

      // Exterior Cabin Acoustic Low-Pass Filter (~1400 Hz in Cockpit, 18000 Hz open-air)
      exteriorCabinFilter = ctx.createBiquadFilter();
      exteriorCabinFilter.type = 'lowpass';
      exteriorCabinFilter.frequency.value = interiorMode
        ? AUDIO_SPEC.cabinCutoffHz ?? 1400
        : AUDIO_SPEC.normalCutoffHz;
      exteriorCabinFilter.Q.value = 0.65;

      masterGain = ctx.createGain();
      masterGain.gain.value = muted || hidden ? 0.0 : AUDIO_SPEC.masterGain;

      exteriorCabinFilter.connect(underwaterFilter);
      underwaterFilter.connect(masterGain);
      masterGain.connect(ctx.destination);

      // -----------------------------------------------------------------------
      // 1. 4x4 Engine Rumble (Sawtooth + Sub Triangle -> WaveShaper -> Dynamic LP)
      // -----------------------------------------------------------------------
      engineMainOsc = ctx.createOscillator();
      engineMainOsc.type = 'sawtooth';
      engineMainOsc.frequency.value = 34;

      engineSubOsc = ctx.createOscillator();
      engineSubOsc.type = 'triangle';
      engineSubOsc.frequency.value = 17;

      const engineSubMix = ctx.createGain();
      engineSubMix.gain.value = 0.78;

      const engineShaper = ctx.createWaveShaper();
      engineShaper.curve = createDriveCurve(16);
      engineShaper.oversample = '2x';

      engineFilter = ctx.createBiquadFilter();
      engineFilter.type = 'lowpass';
      engineFilter.frequency.value = 240;
      engineFilter.Q.value = 2.4;

      engineGain = ctx.createGain();
      engineGain.gain.value = 0.0;

      engineMainOsc.connect(engineShaper);
      engineSubOsc.connect(engineSubMix);
      engineSubMix.connect(engineShaper);
      engineShaper.connect(engineFilter);
      engineFilter.connect(engineGain);
      engineGain.connect(underwaterFilter);

      engineMainOsc.start();
      engineSubOsc.start();

      // -----------------------------------------------------------------------
      // 2. Surface-Reactive Tire Noise (Gravel / Mud Squelch / Rock Chirp)
      // -----------------------------------------------------------------------
      tireSource = ctx.createBufferSource();
      tireSource.buffer = noiseBuffer;
      tireSource.loop = true;

      tireFilter = ctx.createBiquadFilter();
      tireFilter.type = 'bandpass';
      tireFilter.frequency.value = 900;
      tireFilter.Q.value = 1.1;

      tireGain = ctx.createGain();
      tireGain.gain.value = 0.0;

      tireSource.connect(tireFilter);
      tireFilter.connect(tireGain);
      tireGain.connect(exteriorCabinFilter);
      tireSource.start();

      // -----------------------------------------------------------------------
      // 3. River Ambient Flow, Wading Splash Surge & Underwater Exhaust Burble
      // -----------------------------------------------------------------------
      riverSource = ctx.createBufferSource();
      riverSource.buffer = noiseBuffer;
      riverSource.loop = true;

      riverFilter = ctx.createBiquadFilter();
      riverFilter.type = 'bandpass';
      riverFilter.frequency.value = 520;
      riverFilter.Q.value = 0.75;

      riverGain = ctx.createGain();
      riverGain.gain.value = 0.0;

      riverSource.connect(riverFilter);
      riverFilter.connect(riverGain);
      riverGain.connect(exteriorCabinFilter);
      riverSource.start();

      splashSource = ctx.createBufferSource();
      splashSource.buffer = noiseBuffer;
      splashSource.loop = true;

      splashFilter = ctx.createBiquadFilter();
      splashFilter.type = 'bandpass';
      splashFilter.frequency.value = 1150;
      splashFilter.Q.value = 0.85;

      splashGain = ctx.createGain();
      splashGain.gain.value = 0.0;

      splashSource.connect(splashFilter);
      splashFilter.connect(splashGain);
      splashGain.connect(exteriorCabinFilter);
      splashSource.start();

      // Exhaust bubble burble (LFO-modulated low tone)
      bubbleOsc = ctx.createOscillator();
      bubbleOsc.type = 'sine';
      bubbleOsc.frequency.value = 64;

      bubbleLfo = ctx.createOscillator();
      bubbleLfo.type = 'sine';
      bubbleLfo.frequency.value = 11.5;

      bubbleLfoGain = ctx.createGain();
      bubbleLfoGain.gain.value = 22;

      bubbleGain = ctx.createGain();
      bubbleGain.gain.value = 0.0;

      bubbleLfo.connect(bubbleLfoGain);
      bubbleLfoGain.connect(bubbleOsc.frequency);
      bubbleOsc.connect(bubbleGain);
      bubbleGain.connect(exteriorCabinFilter);
      bubbleOsc.start();
      bubbleLfo.start();

      // -----------------------------------------------------------------------
      // 4. Electric Winch Motor Whine
      // -----------------------------------------------------------------------
      winchOscA = ctx.createOscillator();
      winchOscA.type = 'triangle';
      winchOscA.frequency.value = 340;

      winchOscB = ctx.createOscillator();
      winchOscB.type = 'sawtooth';
      winchOscB.frequency.value = 680;

      const winchSubGain = ctx.createGain();
      winchSubGain.gain.value = 0.35;

      winchFilter = ctx.createBiquadFilter();
      winchFilter.type = 'bandpass';
      winchFilter.frequency.value = 1150;
      winchFilter.Q.value = 2.0;

      winchGain = ctx.createGain();
      winchGain.gain.value = 0.0;

      winchOscA.connect(winchFilter);
      winchOscB.connect(winchSubGain);
      winchSubGain.connect(winchFilter);
      winchFilter.connect(winchGain);
      winchGain.connect(exteriorCabinFilter);
      winchOscA.start();
      winchOscB.start();

      // -----------------------------------------------------------------------
      // 5. Continuous Procedural Rain Patter (Exterior + Warm Cabin Roof Drumming)
      // -----------------------------------------------------------------------
      rainBodySource = ctx.createBufferSource();
      rainBodySource.buffer = noiseBuffer;
      rainBodySource.loop = true;

      rainBodyFilter = ctx.createBiquadFilter();
      rainBodyFilter.type = 'bandpass';
      rainBodyFilter.frequency.value = 1450;
      rainBodyFilter.Q.value = 0.55;

      rainPatterFilter = ctx.createBiquadFilter();
      rainPatterFilter.type = 'highpass';
      rainPatterFilter.frequency.value = 2600;
      rainPatterFilter.Q.value = 0.6;

      const rainPatterGain = ctx.createGain();
      rainPatterGain.gain.value = 0.34;

      rainGain = ctx.createGain();
      rainGain.gain.value = 0.0;

      // Warm resonant metal-roof rain drumming heard inside Cockpit view
      cabinRainFilter = ctx.createBiquadFilter();
      cabinRainFilter.type = 'bandpass';
      cabinRainFilter.frequency.value = 520;
      cabinRainFilter.Q.value = 1.35;

      cabinRainGain = ctx.createGain();
      cabinRainGain.gain.value = 0.0;

      rainBodySource.connect(rainBodyFilter);
      rainBodyFilter.connect(rainGain);
      rainBodySource.connect(rainPatterFilter);
      rainPatterFilter.connect(rainPatterGain);
      rainPatterGain.connect(rainGain);
      rainGain.connect(exteriorCabinFilter);

      rainBodySource.connect(cabinRainFilter);
      cabinRainFilter.connect(cabinRainGain);
      cabinRainGain.connect(underwaterFilter);

      rainBodySource.start();
    }

    if (ctx && ctx.state === 'suspended' && !hidden) {
      ctx.resume().catch(() => {});
    }
    return true;
  }

  /**
   * 0.35s high-pass pneumatic air-down hiss when Tire PSI is lowered.
   */
  function playPsiHiss() {
    if (!initialized || !ctx || muted || hidden || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(3200, now);
    hp.Q.value = 1.2;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(AUDIO_SPEC.sfxGain * 0.42, now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);

    src.connect(hp);
    hp.connect(g);
    g.connect(exteriorCabinFilter || underwaterFilter);
    src.start(now);
    src.stop(now + 0.37);
  }

  /**
   * Low pitch-dropping chassis impact thud + brief crunch burst on hard collisions.
   */
  function playImpactThud(intensity = 0.5) {
    if (!initialized || !ctx || muted || hidden || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const norm = clamp(intensity, 0.2, 1.0);

    // Low metallic frame thud
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(105 + norm * 35, now);
    osc.frequency.exponentialRampToValueAtTime(32, now + 0.22);

    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(0.0001, now);
    thudGain.gain.linearRampToValueAtTime(AUDIO_SPEC.sfxGain * (0.45 + norm * 0.55), now + 0.012);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

    osc.connect(thudGain);
    thudGain.connect(underwaterFilter);
    osc.start(now);
    osc.stop(now + 0.26);

    // Short filtered crunch noise transient
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuffer;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(680 + norm * 520, now);

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(AUDIO_SPEC.sfxGain * 0.28 * norm, now);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

    noiseSrc.connect(lp);
    lp.connect(nGain);
    nGain.connect(underwaterFilter);
    noiseSrc.start(now);
    noiseSrc.stop(now + 0.16);
  }

  /**
   * Subtle damped low-frequency hydraulic suspension bump-stop thud when compression > 90%.
   */
  function playBumpStopThud(intensity = 0.5) {
    if (!initialized || !ctx || muted || hidden || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const norm = clamp(intensity, 0.2, 1.0);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(76 + norm * 18, now);
    osc.frequency.exponentialRampToValueAtTime(26, now + 0.15);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(AUDIO_SPEC.sfxGain * (0.28 + norm * 0.34), now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);

    osc.connect(g);
    g.connect(underwaterFilter);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  /**
   * Crisp mechanical latch click when attaching or detaching the winch cable.
   */
  function playWinchClick(attached = true) {
    if (!initialized || !ctx || muted || hidden || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(attached ? 620 : 420, now);
    osc.frequency.exponentialRampToValueAtTime(attached ? 1080 : 210, now + 0.07);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(AUDIO_SPEC.sfxGain * 0.25, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);

    osc.connect(g);
    g.connect(exteriorCabinFilter || underwaterFilter);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  /**
   * Procedural rolling low-frequency thunder rumble (sub-bass + echoing lowpass crack/roll).
   */
  function playThunderRoll(intensity = 0.8) {
    if (!initialized || !ctx || muted || hidden || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const norm = clamp(intensity, 0.35, 1.0);
    const thunderBase = (AUDIO_SPEC.thunderGain ?? 0.44) * norm;

    // 1. Rolling filtered noise body with 2 organic reverberant swells over 3.8s
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(220 + norm * 160, now);
    lp.frequency.exponentialRampToValueAtTime(95, now + 0.75);
    lp.frequency.linearRampToValueAtTime(165, now + 1.35);
    lp.frequency.exponentialRampToValueAtTime(52, now + 3.9);
    lp.Q.value = 1.6;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(thunderBase * 0.95, now + 0.14);
    g.gain.linearRampToValueAtTime(thunderBase * 0.45, now + 0.85);
    g.gain.linearRampToValueAtTime(thunderBase * 0.78, now + 1.35);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 4.1);

    src.connect(lp);
    lp.connect(g);
    g.connect(underwaterFilter);
    src.start(now);
    src.stop(now + 4.2);

    // 2. Deep sub-bass atmospheric shockwave (58 Hz -> 24 Hz)
    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(58, now);
    subOsc.frequency.exponentialRampToValueAtTime(24, now + 2.2);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.linearRampToValueAtTime(thunderBase * 0.48, now + 0.12);
    subGain.gain.exponentialRampToValueAtTime(0.0001, now + 2.4);

    subOsc.connect(subGain);
    subGain.connect(underwaterFilter);
    subOsc.start(now);
    subOsc.stop(now + 2.5);
  }

  /**
   * Continuous per-frame audio modulation synced to drivetrain, terrain surface, river, winch & weather.
   */
  function update({
    isPlaying = false,
    inputState = null,
    vehicleTelemetry = null,
    drivetrainTelemetry = null,
    surfaceInfo = null,
    waterState = null,
    winchState = null,
    weatherState = null,
    cameraPos = null,
  }) {
    if (!initialized || !ctx || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const speedMs = (vehicleTelemetry?.speedKmh || 0) / 3.6;
    const throttle = inputState?.throttle || 0;
    const rpm = drivetrainTelemetry?.engineRpm || 0;
    const wheelSlip = drivetrainTelemetry?.peakGroundedSlip ?? drivetrainTelemetry?.wheelSlip ?? 0;
    const engineRunning =
      isPlaying &&
      !drivetrainTelemetry?.hydrolocked &&
      !drivetrainTelemetry?.outOfFuel &&
      rpm > 100;

    // 1. Underwater Camera Muffle (drop master LP cutoff to ~450 Hz if camera dips underwater)
    const camInRiver =
      cameraPos &&
      cameraPos.x >= WATER_SPEC.riverMinX &&
      cameraPos.x <= WATER_SPEC.riverMaxX &&
      cameraPos.z >= WATER_SPEC.riverMinZ &&
      cameraPos.z <= WATER_SPEC.riverMaxZ;
    const cameraUnderwater = Boolean(camInRiver && cameraPos.y < WATER_SPEC.waterLevel);
    const targetMasterCutoff = cameraUnderwater
      ? AUDIO_SPEC.underwaterCutoffHz
      : AUDIO_SPEC.normalCutoffHz;
    underwaterFilter.frequency.setTargetAtTime(targetMasterCutoff, now, 0.08);

    // 2. 4x4 Engine Rumble (32–135 Hz mapped cleanly from 750–4500 RPM)
    if (engineRunning) {
      const rpmNorm = clamp(
        (rpm - ENGINE_SPEC.idleRpm) / (ENGINE_SPEC.maxRpm - ENGINE_SPEC.idleRpm),
        0,
        1
      );
      const baseHz = 32 + rpmNorm * 103;
      engineMainOsc.frequency.setTargetAtTime(baseHz, now, 0.05);
      engineSubOsc.frequency.setTargetAtTime(baseHz * 0.5, now, 0.05);

      const cutoffHz = 210 + rpmNorm * 720 + throttle * 540;
      engineFilter.frequency.setTargetAtTime(cutoffHz, now, 0.06);

      const targetEngGain = AUDIO_SPEC.engineGain * (0.42 + throttle * 0.42 + rpmNorm * 0.24);
      engineGain.gain.setTargetAtTime(targetEngGain, now, 0.06);
    } else {
      engineGain.gain.setTargetAtTime(0.0, now, 0.08);
    }

    // 3. Surface-Reactive Tire Noise (DIRT gravel, MUD squelch, ROCK chirp)
    const surfType = waterState?.inWater ? 'WATER' : surfaceInfo?.type || 'DIRT';
    const motionEnergy = clamp(speedMs / 10.0 + wheelSlip * 0.75, 0, 1.3);

    if (isPlaying && motionEnergy > 0.04) {
      let targetFreq = 920;
      let targetQ = 1.0;
      let targetTireGain = 0;

      if (surfType === 'MUD') {
        // Low viscous mud squelch & tire churn
        targetFreq = 250 + wheelSlip * 210;
        targetQ = 2.6;
        targetTireGain = AUDIO_SPEC.surfaceGain * clamp(motionEnergy * 0.85, 0, 1.0);
      } else if (surfType === 'ROCK') {
        // Subtle high-slip tire scrub / chirp on granite ledges
        targetFreq = 1850 + wheelSlip * 750;
        targetQ = 3.2;
        const chirpEnergy = wheelSlip > 0.16 ? wheelSlip * 0.95 : speedMs * 0.04;
        targetTireGain = AUDIO_SPEC.surfaceGain * clamp(chirpEnergy * 0.65, 0, 0.7);
      } else if (surfType === 'DIRT') {
        // Crisp packed gravel / dirt rolling crunch
        targetFreq = 880 + clamp(speedMs * 35, 0, 420);
        targetQ = 1.05;
        targetTireGain = AUDIO_SPEC.surfaceGain * clamp(motionEnergy * 0.52, 0, 0.75);
      } else {
        // Submerged cobbles (splash channel takes primary lead)
        targetFreq = 380;
        targetQ = 1.2;
        targetTireGain = AUDIO_SPEC.surfaceGain * clamp(speedMs * 0.04, 0, 0.18);
      }

      tireFilter.frequency.setTargetAtTime(targetFreq, now, 0.07);
      tireFilter.Q.setTargetAtTime(targetQ, now, 0.07);
      tireGain.gain.setTargetAtTime(targetTireGain, now, 0.07);
    } else {
      tireGain.gain.setTargetAtTime(0.0, now, 0.08);
    }

    // 4. River Ambient Flow, Wading Splash & Underwater Exhaust Burble
    const posZ = vehicleTelemetry?.position?.z ?? 82;
    // Munja River spans z = -38..14 (center ~ -12)
    const distFromRiverZ = Math.max(0, Math.abs(posZ + 12) - 18);
    const riverProximity = clamp(1.0 - distFromRiverZ / 36.0, 0, 1);

    const targetRiverGain = isPlaying ? AUDIO_SPEC.waterGain * 0.36 * riverProximity : 0.0;
    riverGain.gain.setTargetAtTime(targetRiverGain, now, 0.14);

    if (isPlaying && waterState?.inWater) {
      const subFrac = waterState.submergedFraction || 0;
      const splashEnergy = clamp((speedMs * 0.28 + wheelSlip * 0.35) * (0.35 + subFrac), 0, 1.0);
      splashFilter.frequency.setTargetAtTime(950 + splashEnergy * 750, now, 0.07);
      splashGain.gain.setTargetAtTime(AUDIO_SPEC.waterGain * splashEnergy * 0.9, now, 0.06);
    } else {
      splashGain.gain.setTargetAtTime(0.0, now, 0.09);
    }

    if (engineRunning && waterState?.exhaustSubmerged) {
      const rpmNorm = clamp(
        (rpm - ENGINE_SPEC.idleRpm) / (ENGINE_SPEC.maxRpm - ENGINE_SPEC.idleRpm),
        0,
        1
      );
      bubbleOsc.frequency.setTargetAtTime(54 + rpmNorm * 36, now, 0.06);
      bubbleLfo.frequency.setTargetAtTime(9 + rpmNorm * 14, now, 0.06);
      bubbleGain.gain.setTargetAtTime(AUDIO_SPEC.waterGain * (0.34 + throttle * 0.25), now, 0.07);
    } else {
      bubbleGain.gain.setTargetAtTime(0.0, now, 0.08);
    }

    // 5. Electric Winch Motor Whine while reeling
    if (isPlaying && winchState?.reeling) {
      const tension = winchState.tensionNorm || 0.5;
      const baseWinchHz = 320 + tension * 185;
      winchOscA.frequency.setTargetAtTime(baseWinchHz, now, 0.06);
      winchOscB.frequency.setTargetAtTime(baseWinchHz * 2.0, now, 0.06);
      winchGain.gain.setTargetAtTime(AUDIO_SPEC.winchGain * (0.65 + tension * 0.35), now, 0.05);
    } else {
      winchGain.gain.setTargetAtTime(0.0, now, 0.06);
    }

    // 6. Continuous Procedural Rain Patter + Warm Cabin Roof Drumming
    if (rainGain) {
      const rainInt = clamp(weatherState?.rainIntensity || 0, 0, 1);
      const extScale = interiorMode ? 0.52 : 1.0;
      const targetRainGain = rainInt > 0.01 ? (AUDIO_SPEC.rainGain ?? 0.2) * rainInt * extScale : 0.0;
      rainGain.gain.setTargetAtTime(targetRainGain, now, 0.16);
      if (cabinRainGain) {
        const targetRoofDrum =
          interiorMode && rainInt > 0.01 ? (AUDIO_SPEC.rainGain ?? 0.2) * rainInt * 0.72 : 0.0;
        cabinRainGain.gain.setTargetAtTime(targetRoofDrum, now, 0.14);
      }
    }
  }

  function setInteriorMode(isCockpit) {
    interiorMode = Boolean(isCockpit);
    applyInteriorAcoustics();
    return interiorMode;
  }

  function isInteriorMode() {
    return interiorMode;
  }

  function setMuted(nextMuted) {
    muted = Boolean(nextMuted);
    applyMasterMuteState();
    return muted;
  }

  function toggleMute() {
    return setMuted(!muted);
  }

  function isMuted() {
    return muted;
  }

  function setHidden(isHidden) {
    hidden = Boolean(isHidden);
    if (!ctx) return;
    applyMasterMuteState();
    if (hidden) {
      if (ctx.state === 'running') {
        ctx.suspend().catch(() => {});
      }
    } else if (!muted) {
      ctx.resume().catch(() => {});
    }
  }

  function dispose() {
    disposed = true;
    if (ctx) {
      ctx.close().catch(() => {});
      ctx = null;
    }
    initialized = false;
  }

  return {
    unlock,
    update,
    playPsiHiss,
    playImpactThud,
    playBumpStopThud,
    playWinchClick,
    playThunderRoll,
    setInteriorMode,
    isInteriorMode,
    setMuted,
    toggleMute,
    isMuted,
    setHidden,
    dispose,
  };
}
