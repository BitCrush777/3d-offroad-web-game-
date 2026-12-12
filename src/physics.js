import * as CANNON from 'cannon-es';
import { PHYSICS_SPEC } from './config.js';

/**
 * Fixed-timestep (60 Hz) Cannon-es physics world with accumulator guard
 * so browser tab switches never explode simulation state.
 *
 * Phase 3: Terrain authority is the synchronized CANNON.Heightfield (added via addHeightfield),
 * plus static box/cylinder/sphere colliders for trailside trees and granite boulders.
 */
export function createPhysicsWorld() {
  const world = new CANNON.World({
    gravity: new CANNON.Vec3(0, PHYSICS_SPEC.gravity, 0),
  });

  world.broadphase = new CANNON.SAPBroadphase(world);
  world.allowSleep = false;
  world.defaultContactMaterial.friction = 0.28;
  world.defaultContactMaterial.restitution = 0.02;

  const groundMaterial = new CANNON.Material('ground');
  const chassisMaterial = new CANNON.Material('chassis');

  const chassisGroundContact = new CANNON.ContactMaterial(
    chassisMaterial,
    groundMaterial,
    {
      friction: 0.16,
      restitution: 0.02,
      contactEquationStiffness: 1e7,
      contactEquationRelaxation: 4,
    }
  );
  world.addContactMaterial(chassisGroundContact);

  // Deep safety floor far below riverbed (-22m) so nothing can ever fall to -Infinity
  const safetyFloor = new CANNON.Body({
    mass: 0,
    material: groundMaterial,
    shape: new CANNON.Box(new CANNON.Vec3(500, 1, 500)),
  });
  safetyFloor.position.set(0, -23, 0);
  world.addBody(safetyFloor);

  let accumulator = 0;

  /**
   * Registers the synchronized CANNON.Heightfield terrain collider.
   * Rotated -PI/2 around X so matrix[xi][yi] maps to:
   *   worldX = originX + xi * elementSize
   *   worldZ = originZ - yi * elementSize
   *   worldY = matrix[xi][yi]
   */
  function addHeightfield(matrix, elementSize, originX, originZ) {
    const hfShape = new CANNON.Heightfield(matrix, { elementSize });
    const body = new CANNON.Body({
      mass: 0,
      material: groundMaterial,
      shape: hfShape,
    });
    body.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    body.position.set(originX, 0, originZ);
    world.addBody(body);
    return body;
  }

  /**
   * Registers a static box collider matching a Three.js BoxGeometry.
   */
  function addStaticBox(spec) {
    const halfExtents = new CANNON.Vec3(
      spec.width * 0.5,
      spec.height * 0.5,
      spec.depth * 0.5
    );
    const body = new CANNON.Body({
      mass: 0,
      material: groundMaterial,
      shape: new CANNON.Box(halfExtents),
    });
    body.position.set(spec.position.x, spec.position.y, spec.position.z);
    if (spec.quaternion) {
      body.quaternion.set(
        spec.quaternion.x,
        spec.quaternion.y,
        spec.quaternion.z,
        spec.quaternion.w
      );
    }
    world.addBody(body);
    return body;
  }

  /**
   * Registers a vertical static cylinder collider (trailside tree trunks).
   */
  function addStaticCylinder({ radiusTop, radiusBottom, height, x, y, z, numSegments = 8 }) {
    const body = new CANNON.Body({
      mass: 0,
      material: groundMaterial,
      shape: new CANNON.Cylinder(radiusTop, radiusBottom, height, numSegments),
    });
    body.position.set(x, y, z);
    world.addBody(body);
    return body;
  }

  /**
   * Registers a static sphere collider (trailside granite boulders).
   */
  function addStaticSphere({ radius, x, y, z }) {
    const body = new CANNON.Body({
      mass: 0,
      material: groundMaterial,
      shape: new CANNON.Sphere(radius),
    });
    body.position.set(x, y, z);
    world.addBody(body);
    return body;
  }

  /**
   * Steps physics with fixed 60 Hz accumulator and clamped delta.
   */
  function step(rawDt, preStep) {
    const clampedDt = Math.min(Math.max(rawDt, 0), PHYSICS_SPEC.maxDelta);
    accumulator += clampedDt;

    let steps = 0;
    while (accumulator >= PHYSICS_SPEC.fixedTimeStep && steps < PHYSICS_SPEC.maxSubSteps) {
      if (preStep) {
        preStep(PHYSICS_SPEC.fixedTimeStep);
      }
      world.step(PHYSICS_SPEC.fixedTimeStep);
      accumulator -= PHYSICS_SPEC.fixedTimeStep;
      steps++;
    }

    if (steps === PHYSICS_SPEC.maxSubSteps && accumulator > PHYSICS_SPEC.fixedTimeStep) {
      accumulator = 0;
    }
  }

  function resetAccumulator() {
    accumulator = 0;
  }

  return {
    world,
    groundMaterial,
    chassisMaterial,
    addHeightfield,
    addStaticBox,
    addStaticCylinder,
    addStaticSphere,
    step,
    resetAccumulator,
  };
}
