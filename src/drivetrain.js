import * as CANNON from 'cannon-es';
import {
  DRIVETRAIN_SPEC,
  ENGINE_SPEC,
  PHYSICS_SPEC,
  SURVIVAL_SPEC,
  SUSPENSION_SPEC,
  VEHICLE_SPEC,
} from './config.js';

// Pre-allocated scratch vectors for zero-GC 60 Hz physics step
const _forwardWorld = new CANNON.Vec3();
const _localForward = new CANNON.Vec3(0, 0, -1);
const _wheelVelWorld = new CANNON.Vec3();
const _mudDragForce = new CANNON.Vec3();

const TWO_PI = Math.PI * 2;
const RAD_S_TO_RPM = 60 / TWO_PI;

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

/**
 * Surface-aware off-road traction multiplier curve f(|slip|, surfaceType, tirePsi):
 *  - ROCK / DIRT: Peaks at 12%–22% slip (feathering throttle crawls 35° ledges;
 *                 mashing 100% throttle breaks traction, spikes wheelOmega & drops grip).
 *  - MUD:         Low static grip at low slip; moderate 35%–70% wheelspin cleans tread lugs
 *                 and delivers steady paddle-thrust; excessive open-diff spin digs in.
 *  - WATER:       Wet river cobbles peaking around 14%–24% slip.
 */
function evaluateOffroadTractionCurve(absSlip, surfaceType, tirePsi) {
  const lowPsiNorm = clamp(
    (DRIVETRAIN_SPEC.psiMax - tirePsi) / (DRIVETRAIN_SPEC.psiMax - DRIVETRAIN_SPEC.psiMin),
    0,
    1
  );

  if (surfaceType === 'MUD') {
    if (absSlip < 0.001) return 0;
    if (absSlip < 0.18) {
      // Low static/creep bite before tread lugs start paddling mud
      return (absSlip / 0.18) * (0.34 + lowPsiNorm * 0.14);
    }
    if (absSlip < 0.35) {
      const t = (absSlip - 0.18) / 0.17;
      const base = 0.34 + lowPsiNorm * 0.14;
      const paddlePeak = 0.72 + lowPsiNorm * 0.24;
      return base + t * (paddlePeak - base);
    }
    if (absSlip <= 0.7) {
      // Lug-cleaning mud paddle-thrust plateau (35%–70% slip)
      return 0.72 + lowPsiNorm * 0.24;
    }
    // Excessive spin digs into bog and reduces net thrust
    const over = clamp((absSlip - 0.7) / 0.75, 0, 1);
    const paddlePeak = 0.72 + lowPsiNorm * 0.24;
    const digFloor = 0.44 + lowPsiNorm * 0.12;
    return paddlePeak - over * (paddlePeak - digFloor);
  }

  if (surfaceType === 'ROCK') {
    if (absSlip < 0.001) return 0;
    if (absSlip < 0.12) {
      return Math.sin((absSlip / 0.12) * (Math.PI * 0.5));
    }
    if (absSlip <= 0.22) {
      // Peak granite crawl grip plateau (12%–22% slip)
      return 1.0;
    }
    // Breaking traction on rock drops net grip sharply when over-throttled
    const over = clamp((absSlip - 0.22) / 0.85, 0, 1);
    return 1.0 - over * (0.42 - lowPsiNorm * 0.08);
  }

  if (surfaceType === 'WATER') {
    if (absSlip < 0.001) return 0;
    if (absSlip < 0.14) {
      return Math.sin((absSlip / 0.14) * (Math.PI * 0.5)) * 0.92;
    }
    if (absSlip <= 0.24) {
      return 0.92;
    }
    const over = clamp((absSlip - 0.24) / 0.85, 0, 1);
    return 0.92 - over * 0.32;
  }

  // Packed DIRT (default)
  if (absSlip < 0.001) return 0;
  if (absSlip < 0.12) {
    return Math.sin((absSlip / 0.12) * (Math.PI * 0.5));
  }
  if (absSlip <= 0.22) {
    return 1.0;
  }
  const over = clamp((absSlip - 0.22) / 0.95, 0, 1);
  return 1.0 - over * 0.34;
}

/**
 * Computes signed longitudinal slip ratio:
 *   slip = (wheelOmega * R - wheelGroundSpeed) / max(|wheelGroundSpeed|, 0.6)
 */
function computeSlipRatio(omega, radius, groundSpeedMs) {
  const denom = Math.max(Math.abs(groundSpeedMs), DRIVETRAIN_SPEC.slipMinDenomMs);
  return clamp((omega * radius - groundSpeedMs) / denom, -3.5, 3.5);
}

/**
 * True Torque-Driven Off-Road 4x4 Drivetrain & Tyre-Slip Solver (60 Hz)
 *
 * Integrates independent per-wheel angular velocities wheelOmega[0..3] (I = 2.2 kg·m²),
 * normal load wheelLoad[0..3] (N), surface-aware off-road traction curves (ROCK/DIRT/MUD/WATER),
 * authentic Open vs. Locked differential torque/velocity coupling, brake lockup, 4L engine braking,
 * and spinning front/rear driveshaft angular speeds.
 */
export function createDrivetrain() {
  const wheelForces = [0, 0, 0, 0];
  const wheelBrakes = [0, 0, 0, 0];
  const wheelTorquesNm = [0, 0, 0, 0];

  // Independent per-wheel rotational dynamics state (0: FL, 1: FR, 2: RL, 3: RR)
  const wheelOmega = [0, 0, 0, 0]; // rad/s (positive = forward rolling toward -Z)
  const wheelSlip = [0, 0, 0, 0]; // signed slip ratio
  const wheelAbsSlip = [0, 0, 0, 0]; // 0..1.5 slip magnitude
  const wheelSlipSpeedMs = [0, 0, 0, 0]; // |wheelOmega * R - groundSpeed| in m/s
  const wheelLoad = [0, 0, 0, 0]; // Normal load in Newtons (from suspensionForce)
  const wheelRpm = [0, 0, 0, 0]; // Wheel RPM
  const wheelGroundSpeed = [0, 0, 0, 0]; // Per-wheel signed ground speed m/s
  const wheelPeakGripN = [0, 0, 0, 0]; // Max longitudinal traction capacity per wheel (N)
  const wheelSurfaceType = ['DIRT', 'DIRT', 'DIRT', 'DIRT'];
  const wheelSurfaceDrag = [0.04, 0.04, 0.04, 0.04];

  let smoothedRpm = ENGINE_SPEC.idleRpm;
  let smoothedSlip = 0;
  let peakGroundedSlip = 0;
  let frontShaftOmega = 0;
  let rearShaftOmega = 0;

  const telemetry = {
    transferCase: '4H',
    frontDiffLocked: false,
    rearDiffLocked: false,
    tirePsi: DRIVETRAIN_SPEC.psiDefault,
    frictionSlip: DRIVETRAIN_SPEC.frictionSlipAtMaxPsi,
    effectiveGrip: DRIVETRAIN_SPEC.frictionSlipAtMaxPsi,
    sidewallWidthScale: 1.0,
    steerRateMultiplier: 1.0,
    maxSteerMultiplier: 1.0,
    engineBrakingActive: false,
    staticHoldActive: false,
    hydrolocked: false,
    outOfFuel: false,
    durabilityFactor: 1.0,
    damageTier: 'OK',
    engineRpm: ENGINE_SPEC.idleRpm,
    wheelSlip: 0,
    peakGroundedSlip: 0,
    frontShaftOmega: 0,
    rearShaftOmega: 0,
    wheelForces,
    wheelTorquesNm,
    wheelOmega,
    wheelSlipRatio: wheelSlip,
    wheelAbsSlip,
    wheelSlipSpeedMs,
    wheelLoad,
    wheelRpm,
    wheelGroundSpeed,
  };

  function resetWheelStates() {
    for (let i = 0; i < 4; i++) {
      wheelOmega[i] = 0;
      wheelSlip[i] = 0;
      wheelAbsSlip[i] = 0;
      wheelSlipSpeedMs[i] = 0;
      wheelRpm[i] = 0;
      wheelForces[i] = 0;
      wheelBrakes[i] = 0;
      wheelTorquesNm[i] = 0;
    }
    smoothedSlip = 0;
    peakGroundedSlip = 0;
    frontShaftOmega = 0;
    rearShaftOmega = 0;
    telemetry.wheelSlip = 0;
    telemetry.peakGroundedSlip = 0;
    telemetry.frontShaftOmega = 0;
    telemetry.rearShaftOmega = 0;
  }

  /**
   * Computes Tire PSI derived physics & visual parameters.
   */
  function evaluateTirePsi(psi) {
    const clampedPsi = clamp(psi, DRIVETRAIN_SPEC.psiMin, DRIVETRAIN_SPEC.psiMax);
    const lowNorm =
      (DRIVETRAIN_SPEC.psiMax - clampedPsi) /
      (DRIVETRAIN_SPEC.psiMax - DRIVETRAIN_SPEC.psiMin);

    const frictionSlip =
      DRIVETRAIN_SPEC.frictionSlipAtMaxPsi +
      lowNorm * (DRIVETRAIN_SPEC.frictionSlipAtMinPsi - DRIVETRAIN_SPEC.frictionSlipAtMaxPsi);

    let sidewallWidthScale = 1.0;
    if (clampedPsi <= DRIVETRAIN_SPEC.sidewallSquatStartPsi) {
      const squatNorm =
        (DRIVETRAIN_SPEC.sidewallSquatStartPsi - clampedPsi) /
        (DRIVETRAIN_SPEC.sidewallSquatStartPsi - DRIVETRAIN_SPEC.psiMin);
      sidewallWidthScale = 1.0 + clamp(squatNorm, 0, 1) * DRIVETRAIN_SPEC.sidewallMaxWidthBoost;
    }

    const dampingCompression =
      SUSPENSION_SPEC.dampingCompression - lowNorm * DRIVETRAIN_SPEC.lowPsiDampingRelief;
    const rollingBrake = lowNorm * DRIVETRAIN_SPEC.lowPsiRollingBrake;
    const steerRateMultiplier = 1.0 - lowNorm * DRIVETRAIN_SPEC.lowPsiSteerSlowdown;

    return {
      clampedPsi,
      lowNorm,
      frictionSlip,
      sidewallWidthScale,
      dampingCompression,
      rollingBrake,
      steerRateMultiplier,
    };
  }

  /**
   * Integrates one axle's Left & Right wheel angular velocities & traction forces across 4
   * unconditionally stable, zero-overshoot micro-substeps (240 Hz inside each 60 Hz step).
   *
   * Guarantees:
   *  - Ground reaction pulls wheelOmega smoothly toward targetOmega = groundSpeed / R and NEVER overshoots.
   *  - Service braking, 4L engine braking & rolling resistance only oppose current spin direction
   *    and are strictly clamped by |wheelOmega| so they NEVER flip rotation sign.
   *  - Airborne/unloaded wheels in Open Diff mode ONLY spin up when real drive throttle is applied;
   *    with zero throttle they coast cleanly to 0.00 rad/s.
   */
  function integrateAxleDynamics({
    wheelInfos,
    leftIdx,
    rightIdx,
    axleDriveTorqueNm,
    hasActiveDrivePedal,
    isDriven,
    isLocked,
    brakeTorquePerWheelNm,
    engineBrakeTorqueNm,
    rollingResistNm,
    tirePsi,
    speedMs,
    fixedDt,
  }) {
    const R = VEHICLE_SPEC.tireOuterRadius;
    const I = VEHICLE_SPEC.wheelInertiaKgM2;
    const maxOmega = DRIVETRAIN_SPEC.maxWheelOmegaRadS;
    const subSteps = 4;
    const subDt = fixedDt / subSteps;

    const wL = wheelInfos[leftIdx];
    const wR = wheelInfos[rightIdx];
    const loadL = wheelLoad[leftIdx];
    const loadR = wheelLoad[rightIdx];
    const peakNL = wheelPeakGripN[leftIdx];
    const peakNR = wheelPeakGripN[rightIdx];
    const surfL = wheelSurfaceType[leftIdx];
    const surfR = wheelSurfaceType[rightIdx];
    const dragL = wheelSurfaceDrag[leftIdx];
    const dragR = wheelSurfaceDrag[rightIdx];
    const groundL = wheelGroundSpeed[leftIdx];
    const groundR = wheelGroundSpeed[rightIdx];

    const targetOmegaL = groundL / R;
    const targetOmegaR = groundR / R;
    const drivenNow = isDriven && hasActiveDrivePedal && Math.abs(axleDriveTorqueNm) > 0.01;

    // Open differential torque distribution (bleeds torque toward unloaded/airborne side ONLY when throttle > 0.04)
    let driveTorqueL = 0;
    let driveTorqueR = 0;
    if (drivenNow) {
      if (isLocked) {
        driveTorqueL = axleDriveTorqueNm * 0.5;
        driveTorqueR = axleDriveTorqueNm * 0.5;
      } else {
        const capL = peakNL * R;
        const capR = peakNR * R;
        const totalCap = capL + capR;
        const bleed = DRIVETRAIN_SPEC.openDiffBleedRatio;

        if (!wL.isInContact && wR.isInContact) {
          driveTorqueL = axleDriveTorqueNm * bleed;
          driveTorqueR = axleDriveTorqueNm * (1 - bleed);
        } else if (!wR.isInContact && wL.isInContact) {
          driveTorqueR = axleDriveTorqueNm * bleed;
          driveTorqueL = axleDriveTorqueNm * (1 - bleed);
        } else if (totalCap > 1.0) {
          const shareL = capL / totalCap;
          const shareR = capR / totalCap;
          if (shareL < DRIVETRAIN_SPEC.openDiffLoadThreshold) {
            const sev = clamp(1 - shareL / DRIVETRAIN_SPEC.openDiffLoadThreshold, 0, 1);
            const leftShare = 0.5 + (bleed - 0.5) * sev;
            driveTorqueL = axleDriveTorqueNm * leftShare;
            driveTorqueR = axleDriveTorqueNm * (1 - leftShare);
          } else if (shareR < DRIVETRAIN_SPEC.openDiffLoadThreshold) {
            const sev = clamp(1 - shareR / DRIVETRAIN_SPEC.openDiffLoadThreshold, 0, 1);
            const rightShare = 0.5 + (bleed - 0.5) * sev;
            driveTorqueR = axleDriveTorqueNm * rightShare;
            driveTorqueL = axleDriveTorqueNm * (1 - rightShare);
          } else {
            driveTorqueL = axleDriveTorqueNm * 0.5;
            driveTorqueR = axleDriveTorqueNm * 0.5;
          }
        } else {
          driveTorqueL = axleDriveTorqueNm * 0.5;
          driveTorqueR = axleDriveTorqueNm * 0.5;
        }
      }
    }

    let omegaL = wheelOmega[leftIdx];
    let omegaR = wheelOmega[rightIdx];

    if (isLocked) {
      const avg = (omegaL + omegaR) * 0.5;
      omegaL = avg;
      omegaR = avg;
    }

    const totalBrakePerWheelNm =
      brakeTorquePerWheelNm + (isDriven ? engineBrakeTorqueNm : 0) + rollingResistNm;

    for (let s = 0; s < subSteps; s++) {
      if (isLocked) {
        // Locked Spool (rigid coupling, combined inertia = 2 * I)
        const spoolI = 2.0 * I;
        let omegaSpool = omegaL;

        // 1. Apply drive torque (only when driven & pedal active)
        if (drivenNow) {
          omegaSpool += (axleDriveTorqueNm / spoolI) * subDt;
        }

        // 2. Zero-overshoot ground reaction from whichever wheel(s) are grounded
        const groundedLoadSum = (loadL > 1 ? loadL : 0) + (loadR > 1 ? loadR : 0);
        if (groundedLoadSum > 1) {
          const avgTargetOmega =
            ((loadL > 1 ? loadL * targetOmegaL : 0) + (loadR > 1 ? loadR * targetOmegaR : 0)) /
            groundedLoadSum;
          const slipL = computeSlipRatio(omegaSpool, R, groundL);
          const slipR = computeSlipRatio(omegaSpool, R, groundR);
          const fMaxL =
            loadL > 1
              ? Math.max(
                  peakNL * evaluateOffroadTractionCurve(Math.abs(slipL), surfL, tirePsi),
                  drivenNow ? 0 : loadL * 0.28
                )
              : 0;
          const fMaxR =
            loadR > 1
              ? Math.max(
                  peakNR * evaluateOffroadTractionCurve(Math.abs(slipR), surfR, tirePsi),
                  drivenNow ? 0 : loadR * 0.28
                )
              : 0;
          const omegaErr = omegaSpool - avgTargetOmega;
          if (Math.abs(omegaErr) > 1e-6) {
            const maxGroundDelta = (((fMaxL + fMaxR) * R) / spoolI) * subDt;
            const groundDelta = Math.min(Math.abs(omegaErr), maxGroundDelta);
            omegaSpool -= Math.sign(omegaErr) * groundDelta;
          }
        }

        // 3. Unconditionally stable exponential viscous hub drag
        const mudVisc =
          ((surfL === 'MUD' && loadL > 1 ? 26.0 : 5.5) +
            dragL * 40.0 +
            (surfR === 'MUD' && loadR > 1 ? 26.0 : 5.5) +
            dragR * 40.0) /
          spoolI;
        omegaSpool *= Math.exp(-mudVisc * subDt);

        // 4. Zero-overshoot dry brake + 4L engine brake + rolling resistance clamp
        const totalSpoolBrake = totalBrakePerWheelNm * 2.0;
        if (totalSpoolBrake > 0.01 && Math.abs(omegaSpool) > 0) {
          const maxStopDelta = Math.abs(omegaSpool);
          const brakeDelta = Math.min(maxStopDelta, (totalSpoolBrake / spoolI) * subDt);
          omegaSpool -= Math.sign(omegaSpool) * brakeDelta;
        }

        omegaSpool = clamp(omegaSpool, -maxOmega, maxOmega);
        omegaL = omegaSpool;
        omegaR = omegaSpool;
      } else {
        // Open Diff / Independent wheels — zero-overshoot per-wheel integration
        // Left wheel
        if (drivenNow) {
          omegaL += (driveTorqueL / I) * subDt;
        }
        if (loadL > 1) {
          const slipL = computeSlipRatio(omegaL, R, groundL);
          const fMaxL = Math.max(
            peakNL * evaluateOffroadTractionCurve(Math.abs(slipL), surfL, tirePsi),
            drivenNow ? 0 : loadL * 0.28
          );
          const errL = omegaL - targetOmegaL;
          if (Math.abs(errL) > 1e-6) {
            const maxDeltaL = ((fMaxL * R) / I) * subDt;
            omegaL -= Math.sign(errL) * Math.min(Math.abs(errL), maxDeltaL);
          }
        }
        const viscRateL = ((surfL === 'MUD' && loadL > 1 ? 26.0 : 5.5) + dragL * 40.0) / I;
        omegaL *= Math.exp(-viscRateL * subDt);
        if (totalBrakePerWheelNm > 0.01 && Math.abs(omegaL) > 0) {
          const brakeDeltaL = Math.min(Math.abs(omegaL), (totalBrakePerWheelNm / I) * subDt);
          omegaL -= Math.sign(omegaL) * brakeDeltaL;
        }

        // Right wheel
        if (drivenNow) {
          omegaR += (driveTorqueR / I) * subDt;
        }
        if (loadR > 1) {
          const slipR = computeSlipRatio(omegaR, R, groundR);
          const fMaxR = Math.max(
            peakNR * evaluateOffroadTractionCurve(Math.abs(slipR), surfR, tirePsi),
            drivenNow ? 0 : loadR * 0.28
          );
          const errR = omegaR - targetOmegaR;
          if (Math.abs(errR) > 1e-6) {
            const maxDeltaR = ((fMaxR * R) / I) * subDt;
            omegaR -= Math.sign(errR) * Math.min(Math.abs(errR), maxDeltaR);
          }
        }
        const viscRateR = ((surfR === 'MUD' && loadR > 1 ? 26.0 : 5.5) + dragR * 40.0) / I;
        omegaR *= Math.exp(-viscRateR * subDt);
        if (totalBrakePerWheelNm > 0.01 && Math.abs(omegaR) > 0) {
          const brakeDeltaR = Math.min(Math.abs(omegaR), (totalBrakePerWheelNm / I) * subDt);
          omegaR -= Math.sign(omegaR) * brakeDeltaR;
        }

        omegaL = clamp(omegaL, -maxOmega, maxOmega);
        omegaR = clamp(omegaR, -maxOmega, maxOmega);
      }
    }

    // Airborne / unloaded wheel coast-down when no throttle is applied (never spins freely while idle!)
    if (!drivenNow) {
      if (!wL.isInContact) {
        omegaL *= 0.92;
        if (Math.abs(omegaL) < 0.05) omegaL = 0;
      }
      if (!wR.isInContact) {
        omegaR *= 0.92;
        if (Math.abs(omegaR) < 0.05) omegaR = 0;
      }
      // Snap tiny residual jitter to exact 0.00 when nearly stopped
      if (speedMs < 0.1) {
        if (Math.abs(omegaL) < 0.05) omegaL = 0;
        if (Math.abs(omegaR) < 0.05) omegaR = 0;
      }
    }

    wheelOmega[leftIdx] = omegaL;
    wheelOmega[rightIdx] = omegaR;

    // Update final per-wheel slip, slip speed, RPM, and torque telemetry
    const finalSlipL = computeSlipRatio(omegaL, R, groundL);
    const finalSlipR = computeSlipRatio(omegaR, R, groundR);

    wheelSlip[leftIdx] = finalSlipL;
    wheelSlip[rightIdx] = finalSlipR;
    wheelAbsSlip[leftIdx] = Math.abs(finalSlipL);
    wheelAbsSlip[rightIdx] = Math.abs(finalSlipR);
    wheelSlipSpeedMs[leftIdx] = Math.abs(omegaL * R - groundL);
    wheelSlipSpeedMs[rightIdx] = Math.abs(omegaR * R - groundR);
    wheelRpm[leftIdx] = omegaL * RAD_S_TO_RPM;
    wheelRpm[rightIdx] = omegaR * RAD_S_TO_RPM;

    // Effective longitudinal drive force delivered to RaycastVehicle chassis (strictly 0 when no throttle!)
    if (drivenNow) {
      if (isLocked) {
        const desiredTotal = axleDriveTorqueNm / R;
        const capSum = peakNL + peakNR;
        if (capSum > 1) {
          const effL = loadL > 1 ? evaluateOffroadTractionCurve(Math.max(0.14, Math.abs(finalSlipL)), surfL, tirePsi) : 0;
          const effR = loadR > 1 ? evaluateOffroadTractionCurve(Math.max(0.14, Math.abs(finalSlipR)), surfR, tirePsi) : 0;
          const wLShare = loadL > 1 ? peakNL / capSum : 0;
          const wRShare = loadR > 1 ? peakNR / capSum : 0;
          wheelForces[leftIdx] = loadL > 1 ? desiredTotal * wLShare * clamp(effL * 1.05, 0.25, 1.05) : 0;
          wheelForces[rightIdx] = loadR > 1 ? desiredTotal * wRShare * clamp(effR * 1.05, 0.25, 1.05) : 0;
        } else {
          wheelForces[leftIdx] = 0;
          wheelForces[rightIdx] = 0;
        }
        wheelTorquesNm[leftIdx] = loadL > 1 ? wheelForces[leftIdx] * R : driveTorqueL;
        wheelTorquesNm[rightIdx] = loadR > 1 ? wheelForces[rightIdx] * R : driveTorqueR;
      } else {
        const effL = loadL > 1 ? evaluateOffroadTractionCurve(Math.max(0.12, Math.abs(finalSlipL)), surfL, tirePsi) : 0;
        const effR = loadR > 1 ? evaluateOffroadTractionCurve(Math.max(0.12, Math.abs(finalSlipR)), surfR, tirePsi) : 0;
        wheelForces[leftIdx] = loadL > 1 ? (driveTorqueL / R) * clamp(effL * 1.05, 0.2, 1.05) : 0;
        wheelForces[rightIdx] = loadR > 1 ? (driveTorqueR / R) * clamp(effR * 1.05, 0.2, 1.05) : 0;
        wheelTorquesNm[leftIdx] = driveTorqueL;
        wheelTorquesNm[rightIdx] = driveTorqueR;
      }
    } else {
      wheelForces[leftIdx] = 0;
      wheelForces[rightIdx] = 0;
      wheelTorquesNm[leftIdx] = 0;
      wheelTorquesNm[rightIdx] = 0;
    }
  }

  /**
   * Main 60 Hz Drivetrain & Tyre-Slip Solver Step.
   */
  function update(
    raycastVehicle,
    inputState,
    surfaceContext = null,
    waterState = null,
    survivalState = null
  ) {
    const chassisBody = raycastVehicle.chassisBody;
    const wheelInfos = raycastVehicle.wheelInfos;
    const fixedDt = PHYSICS_SPEC.fixedTimeStep;
    const R = VEHICLE_SPEC.tireOuterRadius;

    const modeKey = DRIVETRAIN_SPEC.transferCases[inputState.transferCase]
      ? inputState.transferCase
      : '4H';
    const mode = DRIVETRAIN_SPEC.transferCases[modeKey];
    const psiParams = evaluateTirePsi(inputState.tirePsi);

    const hydrolocked = Boolean(waterState?.hydrolocked);
    const fuel = survivalState ? survivalState.fuel : SURVIVAL_SPEC.fuelMax;
    const durability = survivalState ? survivalState.durability : SURVIVAL_SPEC.durabilityMax;
    const outOfFuel = fuel <= 0.01;
    const engineStalled = hydrolocked || outOfFuel;

    // Durability torque scaling: 100-50% full, 49-15% -20% torque, <15% limp mode (40% cap)
    let durabilityFactor = 1.0;
    let damageTier = 'OK';
    if (durability < SURVIVAL_SPEC.criticalThreshold) {
      durabilityFactor = SURVIVAL_SPEC.criticalTorqueFactor;
      damageTier = 'LIMP';
    } else if (durability < SURVIVAL_SPEC.damagedThreshold) {
      durabilityFactor = SURVIVAL_SPEC.damagedTorqueFactor;
      damageTier = 'DAMAGED';
    }

    // Signed longitudinal velocity along vehicle visual forward (-Z)
    chassisBody.quaternion.vmult(_localForward, _forwardWorld);
    const forwardSpeedMs = chassisBody.velocity.dot(_forwardWorld);
    const forwardSpeedKmh = forwardSpeedMs * 3.6;

    // Sample per-wheel normal load (N), ground velocity (m/s), surface type & PSI grip
    let avgGripFactor = 0;
    let avgRollingDrag = 0;
    let mudWheelCount = 0;
    let mudExcessSpinCount = 0;

    for (let i = 0; i < 4; i++) {
      const wi = wheelInfos[i];
      const ws = surfaceContext?.wheelSurfaces?.[i];
      const gf = ws ? ws.gripFactor : 1.0;
      const rd = ws ? ws.rollingDrag : 0.04;
      const sType = ws?.type || 'DIRT';
      if (sType === 'MUD') mudWheelCount++;

      wheelSurfaceType[i] = sType;
      wheelSurfaceDrag[i] = rd;

      // Exact per-wheel normal load (N) from Cannon RaycastVehicle suspension
      const normalLoadN = wi.isInContact ? Math.max(0, wi.suspensionForce) : 0;
      wheelLoad[i] = normalLoadN;

      // Per-wheel ground velocity along vehicle forward (accounts for cornering yaw rate)
      chassisBody.getVelocityAtWorldPoint(wi.chassisConnectionPointWorld, _wheelVelWorld);
      wheelGroundSpeed[i] = _wheelVelWorld.dot(_forwardWorld);

      // Peak longitudinal traction capacity (N) for our tyre spin solver (scaled from PSI & biome)
      const muPhysical = clamp((0.55 + psiParams.lowNorm * 0.45) * gf, 0.35, 1.38);
      wheelPeakGripN[i] = normalLoadN * muPhysical;

      // Lateral & longitudinal Cannon frictionSlip (slightly modulated down if wheel is spinning wildly)
      const prevSlipPenalty =
        sType === 'MUD'
          ? 1.0
          : 1.0 - clamp((wheelAbsSlip[i] - 0.25) / 1.2, 0, 0.32);
      wi.frictionSlip = psiParams.frictionSlip * gf * prevSlipPenalty;

      avgGripFactor += gf;
      avgRollingDrag += rd;
    }
    avgGripFactor *= 0.25;
    avgRollingDrag *= 0.25;

    const throttle = engineStalled ? 0 : inputState.throttle;
    const brake = inputState.brake;
    const speedMs = chassisBody.velocity.length();
    const holdThresholdMs = DRIVETRAIN_SPEC.staticHoldSpeedThresholdMs ?? 0.25;
    const holdBrakeForce = DRIVETRAIN_SPEC.staticHoldBrakeForce ?? 56;
    const staticHoldActive = throttle < 0.02 && brake < 0.02 && speedMs < holdThresholdMs;

    for (let i = 0; i < 4; i++) {
      wheelForces[i] = 0;
      wheelBrakes[i] = 0;
    }

    let totalDriveForce = 0;
    let serviceBrakePerWheel = 0;
    let serviceBrakeTorqueNm = 0;
    let engineBrakingActive = false;
    let engineBrakeTorqueNm = 0;
    let reversing = false;

    const maxFwdKmh = mode.maxSpeedKmh;
    const maxRevKmh = mode.maxReverseKmh;

    if (staticHoldActive) {
      // Zero-Speed Static Park / Hill-Hold Brake: keeps vehicle & all 4 wheels dead still (0.00 rad/s)
      serviceBrakePerWheel = holdBrakeForce;
      for (let i = 0; i < 4; i++) {
        wheelOmega[i] *= 0.65;
        if (Math.abs(wheelOmega[i]) < 0.08) {
          wheelOmega[i] = 0;
        }
        wheelSlip[i] = 0;
        wheelAbsSlip[i] = 0;
        wheelSlipSpeedMs[i] = 0;
        wheelRpm[i] = wheelOmega[i] * RAD_S_TO_RPM;
        wheelForces[i] = 0;
        wheelTorquesNm[i] = 0;
      }
    } else {
      // 1. Throttle (Zero drive torque if engine hydrolocked or out of fuel)
      if (!engineStalled && throttle > 0.02) {
        const speedRatio = clamp(forwardSpeedKmh / maxFwdKmh, 0, 1.35);
        if (forwardSpeedKmh < maxFwdKmh) {
          const governor = speedRatio > 0.78 ? clamp((1.0 - speedRatio) / 0.22, 0, 1) : 1.0;
          const stallBoost = 1.0 + clamp(1.0 - Math.abs(forwardSpeedKmh) / 6.0, 0, 1) * 0.28;
          totalDriveForce =
            throttle *
            DRIVETRAIN_SPEC.baseEngineForce *
            mode.torqueMultiplier *
            durabilityFactor *
            governor *
            stallBoost;
        } else {
          const overSpeed = forwardSpeedKmh - maxFwdKmh;
          serviceBrakePerWheel = Math.max(
            serviceBrakePerWheel,
            clamp(overSpeed * 12, 0, DRIVETRAIN_SPEC.lowRangeEngineBrakeMax)
          );
        }
      }

      // 2. Brake / Reverse Pedal (Service brake locks wheels cleanly on dirt/mud; reverse requires running engine)
      if (brake > 0.02) {
        if (forwardSpeedMs > 0.45 || engineStalled) {
          totalDriveForce = 0;
          serviceBrakePerWheel = Math.max(
            serviceBrakePerWheel,
            brake * DRIVETRAIN_SPEC.serviceBrakeForce
          );
          serviceBrakeTorqueNm = brake * DRIVETRAIN_SPEC.serviceBrakeTorqueNm;
        } else if (-forwardSpeedKmh < maxRevKmh) {
          reversing = true;
          const revRatio = clamp(-forwardSpeedKmh / maxRevKmh, 0, 1);
          const revGovernor = revRatio > 0.75 ? clamp((1.0 - revRatio) / 0.25, 0, 1) : 1.0;
          totalDriveForce =
            -brake *
            DRIVETRAIN_SPEC.baseEngineForce *
            mode.torqueMultiplier *
            durabilityFactor *
            0.78 *
            revGovernor;
        }
      }

      // 3. Automatic 4L Engine Braking & Rolling Resistance
      if (throttle < 0.05 && brake < 0.02) {
        const absKmh = Math.abs(forwardSpeedKmh);
        if (engineStalled) {
          serviceBrakePerWheel = Math.max(serviceBrakePerWheel, 6.0);
          engineBrakeTorqueNm = 45;
        } else if (modeKey === '4L') {
          engineBrakingActive = true;
          const descentBrake =
            DRIVETRAIN_SPEC.handholdBrake +
            clamp(absKmh * 17.5, 0, DRIVETRAIN_SPEC.lowRangeEngineBrakeMax);
          serviceBrakePerWheel = Math.max(serviceBrakePerWheel, descentBrake);
          engineBrakeTorqueNm = DRIVETRAIN_SPEC.lowRangeEngineBrakeTorqueNm;
        } else {
          const drag =
            (absKmh > 0.2 ? 4.5 + absKmh * 0.65 : 14.0) * mode.engineBrakeFactor +
            psiParams.rollingBrake;
          serviceBrakePerWheel = Math.max(serviceBrakePerWheel, drag);
          engineBrakeTorqueNm = 180 * mode.engineBrakeFactor;
        }
      } else if (psiParams.rollingBrake > 0.5 && serviceBrakePerWheel === 0) {
        serviceBrakePerWheel = psiParams.rollingBrake * 0.45;
      }

      // 4. Integrate Per-Wheel Angular Velocities & Open/Locked Differential Torque Split
      const totalDriveTorqueNm = totalDriveForce * R;
      const frontAxleTorqueNm = totalDriveTorqueNm * mode.frontSplit;
      const rearAxleTorqueNm = totalDriveTorqueNm * mode.rearSplit;
      const rollingResistNm = 18 + psiParams.rollingBrake * 12;
      const hasActiveDrivePedal = !engineStalled && (throttle > 0.04 || (reversing && brake > 0.04));

      integrateAxleDynamics({
        wheelInfos,
        leftIdx: 0,
        rightIdx: 1,
        axleDriveTorqueNm: frontAxleTorqueNm,
        hasActiveDrivePedal,
        isDriven: mode.frontSplit > 0.01,
        isLocked: Boolean(inputState.frontDiffLocked),
        brakeTorquePerWheelNm: serviceBrakeTorqueNm,
        engineBrakeTorqueNm,
        rollingResistNm,
        tirePsi: psiParams.clampedPsi,
        speedMs,
        fixedDt,
      });

      integrateAxleDynamics({
        wheelInfos,
        leftIdx: 2,
        rightIdx: 3,
        axleDriveTorqueNm: rearAxleTorqueNm,
        hasActiveDrivePedal,
        isDriven: mode.rearSplit > 0.01,
        isLocked: Boolean(inputState.rearDiffLocked),
        brakeTorquePerWheelNm: serviceBrakeTorqueNm,
        engineBrakeTorqueNm,
        rollingResistNm,
        tirePsi: psiParams.clampedPsi,
        speedMs,
        fixedDt,
      });

      // 5. Viscous Deep-Mud Drag (Excessive open-diff mud wheelspin digs in harder!)
      if (avgRollingDrag > 0.08 && mudWheelCount > 0) {
        for (let i = 0; i < 4; i++) {
          if (wheelSurfaceType[i] === 'MUD' && wheelAbsSlip[i] > 0.85) {
            mudExcessSpinCount++;
          }
        }
        const mudDragNorm = clamp((avgRollingDrag - 0.04) / 0.32, 0, 1);
        const psiSinkPenalty = 0.58 + clamp((psiParams.clampedPsi - 10) / 22, 0, 1) * 0.72;
        const digInPenalty = 1.0 + mudExcessSpinCount * 0.14;
        const viscousCoeff = mudDragNorm * psiSinkPenalty * digInPenalty * 2300;
        const vx = chassisBody.velocity.x;
        const vz = chassisBody.velocity.z;
        _mudDragForce.set(-vx * viscousCoeff, 0, -vz * viscousCoeff);
        chassisBody.applyForce(_mudDragForce, CANNON.Vec3.ZERO);

        const mudWheelBrake = mudDragNorm * psiSinkPenalty * 21;
        serviceBrakePerWheel = Math.max(serviceBrakePerWheel, mudWheelBrake);
      }
    }

    // 6. Commit Traction-Modulated Forces & Brakes to CANNON.RaycastVehicle + Compute Slip Telemetry
    let slipSum = 0;
    let rawPeakGroundedSlip = 0;

    for (let i = 0; i < 4; i++) {
      const f =
        engineStalled || (serviceBrakePerWheel > 38 && Math.abs(totalDriveForce) < 1)
          ? 0
          : wheelForces[i];
      wheelBrakes[i] = serviceBrakePerWheel;
      raycastVehicle.applyEngineForce(f, i);
      raycastVehicle.setBrake(wheelBrakes[i], i);

      const wi = wheelInfos[i];
      const normSlip = clamp(wheelAbsSlip[i], 0, 1);
      slipSum += normSlip;
      if (wi.isInContact && normSlip > rawPeakGroundedSlip) {
        rawPeakGroundedSlip = normSlip;
      }
    }

    const rawSlip = clamp(slipSum * 0.25, 0, 1);
    smoothedSlip += (rawSlip - smoothedSlip) * Math.min(1, 10.0 * fixedDt);
    peakGroundedSlip += (rawPeakGroundedSlip - peakGroundedSlip) * Math.min(1, 12.0 * fixedDt);

    // 7. Front & Rear Driveshaft Angular Speeds (3.9:1 ring-and-pinion differential ratio)
    const diffRatio = VEHICLE_SPEC.diffFinalDriveRatio || 3.9;
    frontShaftOmega = (wheelOmega[0] + wheelOmega[1]) * 0.5 * diffRatio;
    rearShaftOmega = (wheelOmega[2] + wheelOmega[3]) * 0.5 * diffRatio;

    // 8. Simulated Engine RPM (750–4500 RPM driven by actual driven-wheel omega + throttle load)
    let targetRpm = 0;
    if (!engineStalled) {
      const activePedal = Math.max(throttle, reversing ? brake * 0.85 : 0);
      const drivenWheelOmega =
        mode.frontSplit > 0.01
          ? (Math.abs(wheelOmega[0]) +
              Math.abs(wheelOmega[1]) +
              Math.abs(wheelOmega[2]) +
              Math.abs(wheelOmega[3])) *
            0.25
          : (Math.abs(wheelOmega[2]) + Math.abs(wheelOmega[3])) * 0.5;
      const maxModeOmega = (maxFwdKmh / 3.6) / R;
      const wheelSpeedNorm = clamp(drivenWheelOmega / Math.max(4.5, maxModeOmega), 0, 1.15);
      const lowRangeBoost = modeKey === '4L' ? 0.24 : modeKey === '4H' ? 0.08 : 0.0;
      const loadNorm = clamp(
        wheelSpeedNorm * 0.65 + activePedal * (0.35 + lowRangeBoost) + smoothedSlip * 0.22,
        0,
        1
      );
      targetRpm = ENGINE_SPEC.idleRpm + loadNorm * (ENGINE_SPEC.maxRpm - ENGINE_SPEC.idleRpm);
      if (damageTier === 'LIMP') {
        targetRpm = Math.min(targetRpm, 2650);
      }
    }

    const rpmLambda = targetRpm > smoothedRpm ? 8.5 : 5.2;
    smoothedRpm += (targetRpm - smoothedRpm) * Math.min(1, rpmLambda * fixedDt);
    if (engineStalled && smoothedRpm < 30) smoothedRpm = 0;

    telemetry.transferCase = modeKey;
    telemetry.frontDiffLocked = Boolean(inputState.frontDiffLocked);
    telemetry.rearDiffLocked = Boolean(inputState.rearDiffLocked);
    telemetry.tirePsi = psiParams.clampedPsi;
    telemetry.frictionSlip = psiParams.frictionSlip;
    telemetry.effectiveGrip = psiParams.frictionSlip * avgGripFactor;
    telemetry.sidewallWidthScale = psiParams.sidewallWidthScale;
    telemetry.steerRateMultiplier = psiParams.steerRateMultiplier;
    telemetry.maxSteerMultiplier = inputState.frontDiffLocked
      ? VEHICLE_SPEC.frontDiffLockSteerFactor
      : 1.0;
    telemetry.engineBrakingActive = engineBrakingActive;
    telemetry.staticHoldActive = staticHoldActive;
    telemetry.hydrolocked = hydrolocked;
    telemetry.outOfFuel = outOfFuel;
    telemetry.durabilityFactor = durabilityFactor;
    telemetry.damageTier = damageTier;
    telemetry.engineRpm = Math.round(smoothedRpm);
    telemetry.wheelSlip = smoothedSlip;
    telemetry.peakGroundedSlip = peakGroundedSlip;
    telemetry.frontShaftOmega = frontShaftOmega;
    telemetry.rearShaftOmega = rearShaftOmega;

    return telemetry;
  }

  return {
    update,
    resetWheelStates,
    telemetry,
    get engineRpm() {
      return telemetry.engineRpm;
    },
    get wheelSlip() {
      return telemetry.wheelSlip;
    },
    get peakGroundedSlip() {
      return telemetry.peakGroundedSlip;
    },
  };
}
