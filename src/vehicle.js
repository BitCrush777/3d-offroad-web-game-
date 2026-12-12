import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import {
  COLORS,
  DEVICE,
  DRIVETRAIN_SPEC,
  SURVIVAL_SPEC,
  SUSPENSION_SPEC,
  VEHICLE_SPEC,
} from './config.js';
import { createCockpitInterior } from './cockpit.js';

// Pre-allocated scratch math helpers (Zero GC inside physics/render loop)
const _vec3A = new THREE.Vector3();
const _vec3B = new THREE.Vector3();
const _vec3C = new THREE.Vector3();
const _vec3D = new THREE.Vector3();
const _vec3E = new THREE.Vector3();
const _vec3F = new THREE.Vector3();
const _vec3G = new THREE.Vector3();
const _scaleVec = new THREE.Vector3();
const _unitY = new THREE.Vector3(0, 1, 0);
const _quatA = new THREE.Quaternion();
const _quatB = new THREE.Quaternion();
const _quatC = new THREE.Quaternion();
const _quatD = new THREE.Quaternion();
const _mat4A = new THREE.Matrix4();
const _mat4B = new THREE.Matrix4();
const _mat4C = new THREE.Matrix4();
const _mat4D = new THREE.Matrix4();
const _spinMat = new THREE.Matrix4();
const _squatMat = new THREE.Matrix4();
const _knucklePos = [
  new THREE.Vector3(),
  new THREE.Vector3(),
  new THREE.Vector3(),
  new THREE.Vector3(),
];
const _knuckleQuat = [
  new THREE.Quaternion(),
  new THREE.Quaternion(),
  new THREE.Quaternion(),
  new THREE.Quaternion(),
];
const _knuckleMat = [
  new THREE.Matrix4(),
  new THREE.Matrix4(),
  new THREE.Matrix4(),
  new THREE.Matrix4(),
];
const _rotYPiMat = new THREE.Matrix4().makeRotationY(Math.PI);
const _zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
const _cForward = new CANNON.Vec3();
const _cLocalForward = new CANNON.Vec3(0, 0, -1);
const _cLocalRight = new CANNON.Vec3(1, 0, 0);
const _cRight = new CANNON.Vec3();
const _colA = new THREE.Color();
const _colB = new THREE.Color();
const _mudBrown = new THREE.Color(0x523c28);
const _tireCleanColor = new THREE.Color(0xffffff);
const _charcoalCleanColor = new THREE.Color(0x262928);
const _bedlinerCleanColor = new THREE.Color(0x181a1a);
const _terrainNormal = new THREE.Vector3(0, 1, 0);

/**
 * Normalizes any BufferGeometry before mergeGeometries so index state and
 * vertex attributes (position, normal, uv, optional vertex color) match 100%.
 */
function normalizeForMerge(geo, vertexColorHex = null) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!g.attributes.normal) {
    g.computeVertexNormals();
  }
  const vertCount = g.attributes.position.count;
  if (!g.attributes.uv) {
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(vertCount * 2), 2));
  }
  for (const key of Object.keys(g.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv') {
      g.deleteAttribute(key);
    }
  }
  if (vertexColorHex !== null) {
    const c = new THREE.Color(vertexColorHex);
    const colors = new Float32Array(vertCount * 3);
    for (let i = 0; i < vertCount; i++) {
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  return g;
}

/**
 * Safely merges a bucket of BufferGeometries and disposes all temporary pieces.
 */
function mergeBucket(parts) {
  if (!parts.length) return new THREE.BufferGeometry();
  const merged = mergeGeometries(parts, false);
  for (let i = 0; i < parts.length; i++) {
    parts[i].dispose();
  }
  if (!merged) {
    throw new Error('Vehicle geometry merge failed: mismatched BufferGeometry attributes.');
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Projects planar automotive side-elevation UVs onto body shell geometry so the
 * procedural vehicleBody panel-gap atlas (door shut lines, fender seams, fuel cap,
 * lower dust gradient) aligns cleanly to vehicle length (Z) and height (Y).
 */
function applyAutomotiveBodyUVs(geo, sillY) {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = new Float32Array(pos.count * 2);
  const zFront = -2.26;
  const bodyLen = 4.55;
  const yBot = 0.62;
  const ySpan = 0.82;

  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i);
    const py = pos.getY(i) + sillY;
    const pz = pos.getZ(i);
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));

    if (nx >= 0.45) {
      // Side doors, front fenders & rear quarters -> exact 1:1 side elevation atlas mapping
      uv[i * 2] = Math.min(0.995, Math.max(0.005, (pz - zFront) / bodyLen));
      uv[i * 2 + 1] = Math.min(0.995, Math.max(0.005, (py - yBot) / ySpan));
    } else if (ny >= 0.55) {
      // Hood & roof horizontal surfaces -> map cleanly into clean upper paint region
      uv[i * 2] = Math.min(0.96, Math.max(0.04, (px + 0.92) / 1.84 * 0.28 + 0.01));
      uv[i * 2 + 1] = Math.min(0.96, Math.max(0.55, (pz - zFront) / bodyLen * 0.35 + 0.58));
    } else {
      // Front nose / rear tailgate vertical surfaces -> map cleanly into rear tailgate/clean strip
      uv[i * 2] = Math.min(0.99, Math.max(0.01, (px + 0.92) / 1.84 * 0.16 + 0.35));
      uv[i * 2 + 1] = Math.min(0.99, Math.max(0.01, (py - yBot) / ySpan));
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

/**
 * Helper to create a transformed, normalized BoxGeometry and push into a merge bucket.
 */
function pushBox(bucket, w, h, d, x, y, z, rx = 0, ry = 0, rz = 0, colorHex = null) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  bucket.push(normalizeForMerge(g, colorHex));
  g.dispose();
}

/**
 * Helper to create a cylinder connecting two 3D points (tubular bullbar, rack, sliders, ladder).
 */
function pushTubeSegment(bucket, p1, p2, radiusTop, radiusBottom = radiusTop, radialSegs = 8, colorHex = null) {
  const dir = _vec3A.subVectors(p2, p1);
  const len = dir.length();
  if (len < 0.0005) return;
  const g = new THREE.CylinderGeometry(radiusTop, radiusBottom, len, radialSegs);
  const quat = _quatA.setFromUnitVectors(_unitY, dir.normalize());
  const mid = _vec3B.addVectors(p1, p2).multiplyScalar(0.5);
  _mat4A.compose(mid, quat, _scaleVec.set(1, 1, 1));
  g.applyMatrix4(_mat4A);
  bucket.push(normalizeForMerge(g, colorHex));
  g.dispose();
}

/**
 * Helper to create a smooth 3D tubular path via TubeGeometry and push into a bucket.
 */
function pushCurveTube(bucket, pts, radius, tubularSegs = 20, radialSegs = 8, closed = false, colorHex = null) {
  const curve = new THREE.CatmullRomCurve3(pts, closed, 'catmullrom', 0.25);
  const g = new THREE.TubeGeometry(curve, tubularSegs, radius, radialSegs, closed);
  bucket.push(normalizeForMerge(g, colorHex));
  g.dispose();
}

/**
 * Helper to build a sculpted side body band (extruded along X) with true arched
 * circular wheel-arch cutouts around Front (z = -1.38) and Rear (z = +1.38) hubs!
 * Returns geometry positioned symmetrically for Left (-1) or Right (+1) side.
 */
function createArchedSideBandGeometry(zFront, zRear, yBottom, yTop, archRadius, hubY, thickness, sideSign, sillY) {
  const shape = new THREE.Shape();
  // Shape 2D coordinates: sx = Z coordinate, sy = World Y coordinate
  const fz = VEHICLE_SPEC.frontAxleZ; // -1.38
  const rz = VEHICLE_SPEC.rearAxleZ; // +1.38

  // Compute where the horizontal bottom edge intersects each circular wheel arch
  const dy = yBottom - hubY;
  const frontArcHalfSpan = dy < archRadius ? Math.sqrt(Math.max(0.0001, archRadius * archRadius - dy * dy)) : 0;
  const rearArcHalfSpan = frontArcHalfSpan;
  const startAngle = Math.asin(Math.min(0.999, Math.max(-0.999, dy / archRadius)));

  shape.moveTo(zFront, yBottom);

  if (frontArcHalfSpan > 0.01 && fz - frontArcHalfSpan > zFront && fz + frontArcHalfSpan < rz - rearArcHalfSpan) {
    // Line to front edge of front wheel arch
    shape.lineTo(fz - frontArcHalfSpan, yBottom);
    // Circular arch curving UP over the front wheel (from PI - startAngle to startAngle clockwise)
    const steps = 14;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const ang = (Math.PI - startAngle) * (1 - t) + startAngle * t;
      const az = fz + Math.cos(ang) * archRadius;
      const ay = Math.min(yTop - 0.02, hubY + Math.sin(ang) * archRadius);
      shape.lineTo(az, ay);
    }
    // Sill between front & rear wheel arches
    shape.lineTo(rz - rearArcHalfSpan, yBottom);
    // Circular arch curving UP over the rear wheel
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const ang = (Math.PI - startAngle) * (1 - t) + startAngle * t;
      const az = rz + Math.cos(ang) * archRadius;
      const ay = Math.min(yTop - 0.02, hubY + Math.sin(ang) * archRadius);
      shape.lineTo(az, ay);
    }
  }

  shape.lineTo(zRear, yBottom);
  shape.lineTo(zRear, yTop);
  shape.lineTo(zFront, yTop);
  shape.closePath();

  const extrudeGeo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: 0.014,
    bevelSize: 0.012,
    bevelSegments: 2,
    curveSegments: 12,
  });

  // ExtrudeGeometry builds in XY extruded along +Z.
  // Rotate -PI/2 around Y so: old X -> new +Z, old Y -> new +Y, old +Z (extrusion) -> new -X!
  extrudeGeo.rotateY(-Math.PI / 2);
  // Shift Y into chassis-local space (ly = worldY - sillY)
  extrudeGeo.translate(0, -sillY, 0);

  // Position flush on outer body width (±0.92m)
  const halfBodyW = VEHICLE_SPEC.bodyWidth * 0.5;
  if (sideSign > 0) {
    // Extrusion went along -X (0..-thickness), so placing at +halfBodyW puts outer face at +halfBodyW
    extrudeGeo.translate(halfBodyW, 0, 0);
  } else {
    // Placing at -(halfBodyW - thickness) puts outer face at -halfBodyW
    extrudeGeo.translate(-(halfBodyW - thickness), 0, 0);
  }

  extrudeGeo.computeVertexNormals();
  applyAutomotiveBodyUVs(extrudeGeo, sillY);
  return extrudeGeo;
}

/**
 * Unit-height helical coil spring geometry (y = 0..1) via TubeGeometry.
 */
class HelicalCoilCurve extends THREE.Curve {
  constructor(radius = 0.068, turns = 6.5) {
    super();
    this.radius = radius;
    this.turns = turns;
  }

  getPoint(t, optionalTarget = new THREE.Vector3()) {
    const angle = t * Math.PI * 2 * this.turns;
    return optionalTarget.set(
      Math.cos(angle) * this.radius,
      t,
      Math.sin(angle) * this.radius
    );
  }
}

function createHelicalCoilGeometry() {
  const curve = new HelicalCoilCurve(0.068, 6.5);
  return new THREE.TubeGeometry(curve, 56, 0.0125, 7, false);
}

/**
 * Builds the Hero 3D-Lugged Mud-Terrain Tire & Deep-Dish 6-Hole Beadlock Rim geometries.
 * STRICT WHEEL LOCAL AXES:
 *   Local X = Axle / Spin Axis
 *   Local Y = Up
 *   Local Z = Forward
 * All revolved/cylindrical geometries receive geometry.rotateZ(Math.PI / 2) BEFORE positioning/merging.
 */
function buildHeroWheelGeometries() {
  // Exact 0.48m outer radius matches CANNON.RaycastVehicle radius so tires sit flush on y = 0.00m
  const outerR = VEHICLE_SPEC.tireOuterRadius; // 0.48m
  const lugH = 0.022; // Deep 22mm sculpted off-road mud-terrain lugs
  const R = outerR - lugH; // 0.458m carcass crown -> lugs crest right at 0.480m
  const W = 0.335; // Chunky 35x12.50 mud-terrain stance
  const halfW = W * 0.5;
  const rimR = 0.252;

  // 1. Contoured Tire Carcass (LatheGeometry revolved around Y, then rotateZ(PI/2) -> axis along Local X)
  //    Vertex-colored with dark cavity AO inside the recessed tread valleys between lugs!
  const profile = [
    new THREE.Vector2(rimR - 0.008, -halfW * 0.72),
    new THREE.Vector2(rimR + 0.032, -halfW * 0.9),
    new THREE.Vector2(R * 0.78, -halfW * 0.99),
    new THREE.Vector2(R * 0.9, -halfW),
    new THREE.Vector2(R * 0.97, -halfW * 0.92),
    new THREE.Vector2(R, -halfW * 0.74),
    new THREE.Vector2(R + 0.003, 0),
    new THREE.Vector2(R, halfW * 0.74),
    new THREE.Vector2(R * 0.97, halfW * 0.92),
    new THREE.Vector2(R * 0.9, halfW),
    new THREE.Vector2(R * 0.78, halfW * 0.99),
    new THREE.Vector2(rimR + 0.032, halfW * 0.9),
    new THREE.Vector2(rimR - 0.008, halfW * 0.72),
  ];
  const carcassGeo = new THREE.LatheGeometry(profile, 32);
  carcassGeo.rotateZ(Math.PI / 2);
  carcassGeo.computeVertexNormals();

  // Apply cavity AO vertex shading to carcass: deep dark recessed tread valleys vs clean sidewall shoulders
  const carcassNorm = normalizeForMerge(carcassGeo, 0xffffff);
  carcassGeo.dispose();
  const cPos = carcassNorm.attributes.position;
  const cCol = carcassNorm.attributes.color;
  for (let k = 0; k < cPos.count; k++) {
    const px = Math.abs(cPos.getX(k));
    const rad = Math.hypot(cPos.getY(k), cPos.getZ(k));
    // Darken inner tread crown grooves where lugs sit (high radius, inside tread width)
    const inCrown = rad > R * 0.94 && px < halfW * 0.84 ? 1.0 : 0.0;
    const beadDark = rad < rimR + 0.04 ? 0.78 : 1.0;
    const shade = (inCrown > 0.5 ? 0.48 : 0.9) * beadDark;
    cCol.setXYZ(k, shade, shade, shade);
  }

  // 2. 24 Staggered 3D Tread & Sidewall Biter Lugs merged seamlessly into the tire geometry!
  //    Merging carcass + lugs into 1 draw call per instanced mesh keeps vehicle under 22 DCs
  const tireParts = [carcassNorm];

  const lugCount = 24;
  const shoulderLugBase = new THREE.BoxGeometry(0.118, lugH, 0.062);
  const centerLugBase = new THREE.BoxGeometry(0.088, lugH * 0.95, 0.056);
  const sidewallBiterBase = new THREE.BoxGeometry(0.036, 0.058, 0.048);

  // Set lug UVs into the tread-band center of the tire texture so mud/rubber shading matches seamlessly
  const assignTreadUV = (g) => {
    const uv = g.attributes.uv;
    for (let k = 0; k < uv.count; k++) {
      uv.setXY(k, uv.getX(k) * 0.15 + 0.1, 0.5);
    }
  };
  assignTreadUV(shoulderLugBase);
  assignTreadUV(centerLugBase);
  assignTreadUV(sidewallBiterBase);

  for (let i = 0; i < lugCount; i++) {
    const theta = (i / lugCount) * Math.PI * 2;
    const radialR = R + lugH * 0.49; // Crests right at 0.480m exact tireOuterRadius
    const sideSign = i % 2 === 0 ? 1 : -1;

    // Staggered outer shoulder mud-terrain block (angled chevron)
    const shLug = shoulderLugBase.clone();
    shLug.rotateY(sideSign * 0.26);
    shLug.translate(sideSign * (halfW * 0.52), radialR, 0);
    shLug.rotateX(theta);
    tireParts.push(normalizeForMerge(shLug, 0xffffff));
    shLug.dispose();

    // Opposite-side secondary shoulder block offset half pitch for dense interlocking teeth
    const thetaHalf = theta + Math.PI / lugCount;
    const shOpp = shoulderLugBase.clone();
    shOpp.scale(0.86, 0.96, 0.9);
    shOpp.rotateY(-sideSign * 0.24);
    shOpp.translate(-sideSign * (halfW * 0.54), radialR - 0.001, 0);
    shOpp.rotateX(thetaHalf);
    tireParts.push(normalizeForMerge(shOpp, 0xf8f8f8));
    shOpp.dispose();

    // Alternating center-rib traction lug
    const cLug = centerLugBase.clone();
    cLug.rotateY(-sideSign * 0.22);
    cLug.translate(-sideSign * 0.032, radialR - 0.001, 0);
    cLug.rotateX(theta + 0.04);
    tireParts.push(normalizeForMerge(cLug, 0xf4f4f4));
    cLug.dispose();

    // Aggressive 3D Sidewall Biter Lug wrapping down BOTH outer & inner shoulders
    for (let s = -1; s <= 1; s += 2) {
      const biter = sidewallBiterBase.clone();
      biter.rotateZ(-s * 0.38);
      biter.translate(s * (halfW * 0.94), R * 0.915, 0);
      biter.rotateX(theta + (s > 0 ? 0 : Math.PI / lugCount));
      tireParts.push(normalizeForMerge(biter, 0xf0f0f0));
      biter.dispose();
    }
  }
  shoulderLugBase.dispose();
  centerLugBase.dispose();
  sidewallBiterBase.dispose();

  const tireMergedGeo = mergeBucket(tireParts);

  // 3. Vertex-Colored Deep-Dish Matte Charcoal 6-Hole Beadlock Rim + 16 Silver Bolts + 4x4 Locking Hub + Brake Rotor
  //    Outer face sits on +X (Right side); Left-side wheels rotate PI around Y (positive determinant, clean FrontSide normals!)
  const rimCharcoal = 0x26292c;
  const rimRingDark = 0x1d2022;
  const silverHardware = 0xd6dce0;
  const rotorSteel = 0x9aa2a8;
  const hubAccentRed = 0xaa2424;
  const wheelMetalParts = [];

  // Outer rim barrel drum (Cylinder rotated Z by PI/2 -> axis along Local X)
  const barrel = new THREE.CylinderGeometry(rimR, rimR, W * 0.72, 24, 1, true);
  barrel.rotateZ(Math.PI / 2);
  wheelMetalParts.push(normalizeForMerge(barrel, rimCharcoal));
  barrel.dispose();

  // Deep-dish stepped outer beadlock lip ring (+X face)
  const outerLip = new THREE.TorusGeometry(rimR - 0.014, 0.022, 10, 24);
  outerLip.rotateY(Math.PI / 2);
  outerLip.translate(W * 0.34, 0, 0);
  wheelMetalParts.push(normalizeForMerge(outerLip, rimRingDark));
  outerLip.dispose();

  // Inner lip ring (-X face)
  const innerLip = new THREE.TorusGeometry(rimR - 0.012, 0.016, 8, 24);
  innerLip.rotateY(Math.PI / 2);
  innerLip.translate(-W * 0.33, 0, 0);
  wheelMetalParts.push(normalizeForMerge(innerLip, rimCharcoal));
  innerLip.dispose();

  // Recessed central dish plate & 6 sculpted wide spokes forming 6 deep circular/D-shaped windows
  const dishRing = new THREE.TorusGeometry(rimR * 0.72, 0.036, 8, 24);
  dishRing.rotateY(Math.PI / 2);
  dishRing.translate(W * 0.14, 0, 0);
  wheelMetalParts.push(normalizeForMerge(dishRing, rimCharcoal));
  dishRing.dispose();

  const spokeGeo = new THREE.BoxGeometry(0.036, rimR * 0.74, 0.072);
  for (let s = 0; s < 6; s++) {
    const a = (s / 6) * Math.PI * 2;
    const sp = spokeGeo.clone();
    sp.translate(W * 0.12, rimR * 0.45, 0);
    sp.rotateX(a);
    wheelMetalParts.push(normalizeForMerge(sp, rimCharcoal));
    sp.dispose();
  }
  spokeGeo.dispose();

  // Recessed inner hub boss + protruding 4x4 manual locking hub dial
  const hubBoss = new THREE.CylinderGeometry(0.088, 0.104, 0.08, 16);
  hubBoss.rotateZ(Math.PI / 2);
  hubBoss.translate(W * 0.13, 0, 0);
  wheelMetalParts.push(normalizeForMerge(hubBoss, rimCharcoal));
  hubBoss.dispose();

  const lockHubBody = new THREE.CylinderGeometry(0.048, 0.056, 0.075, 14);
  lockHubBody.rotateZ(Math.PI / 2);
  lockHubBody.translate(W * 0.21, 0, 0);
  wheelMetalParts.push(normalizeForMerge(lockHubBody, rimRingDark));
  lockHubBody.dispose();

  const lockHubCap = new THREE.CylinderGeometry(0.034, 0.036, 0.024, 12);
  lockHubCap.rotateZ(Math.PI / 2);
  lockHubCap.translate(W * 0.255, 0, 0);
  wheelMetalParts.push(normalizeForMerge(lockHubCap, hubAccentRed));
  lockHubCap.dispose();

  // 16 Silver Beadlock Perimeter Bolts
  const boltGeo = new THREE.CylinderGeometry(0.008, 0.008, 0.02, 6);
  boltGeo.rotateZ(Math.PI / 2);
  for (let b = 0; b < 16; b++) {
    const a = (b / 16) * Math.PI * 2;
    const bolt = boltGeo.clone();
    bolt.translate(W * 0.362, rimR - 0.015, 0);
    bolt.rotateX(a);
    wheelMetalParts.push(normalizeForMerge(bolt, silverHardware));
    bolt.dispose();
  }

  // 6 Chrome Lug Nuts
  for (let n = 0; n < 6; n++) {
    const a = (n / 6) * Math.PI * 2 + Math.PI / 6;
    const nut = boltGeo.clone();
    nut.scale(1.2, 1.35, 1.35);
    nut.translate(W * 0.18, 0.068, 0);
    nut.rotateX(a);
    wheelMetalParts.push(normalizeForMerge(nut, silverHardware));
    nut.dispose();
  }
  boltGeo.dispose();

  // Inner Ventilated Steel Brake Rotor (-X inner hub side)
  const rotor = new THREE.CylinderGeometry(0.188, 0.188, 0.024, 22);
  rotor.rotateZ(Math.PI / 2);
  rotor.translate(-W * 0.13, 0, 0);
  wheelMetalParts.push(normalizeForMerge(rotor, rotorSteel));
  rotor.dispose();

  const rotorHat = new THREE.CylinderGeometry(0.095, 0.105, 0.055, 16);
  rotorHat.rotateZ(Math.PI / 2);
  rotorHat.translate(-W * 0.11, 0, 0);
  wheelMetalParts.push(normalizeForMerge(rotorHat, rimRingDark));
  rotorHat.dispose();

  const wheelMetalMergedGeo = mergeBucket(wheelMetalParts);

  return {
    tireMergedGeo,
    wheelMetalMergedGeo,
  };
}

/**
 * Builds the Cast-Iron Solid Axle Assembly (tube + offset spherical differential pumpkin
 * + bolted diff cover + steering knuckle ends + lower coil spring perches) in 1 merged geometry.
 */
function buildSolidAxleGeometry() {
  const parts = [];
  const castIron = 0x1b1d1e;
  const coverSteel = 0x2b2f30;
  const boltCol = 0x9aa2a8;

  // Heavy axle housing tube along Local X
  const tube = new THREE.CylinderGeometry(0.054, 0.054, VEHICLE_SPEC.trackWidth - 0.14, 14);
  tube.rotateZ(Math.PI / 2);
  parts.push(normalizeForMerge(tube, castIron));
  tube.dispose();

  // Offset spherical differential pumpkin (+0.18m right on front; rotated PI around Y -> -0.18m on rear!)
  const diffX = 0.18;
  const pumpkin = new THREE.SphereGeometry(0.148, 16, 12);
  pumpkin.scale(1.06, 0.98, 1.12);
  pumpkin.translate(diffX, 0, 0);
  parts.push(normalizeForMerge(pumpkin, castIron));
  pumpkin.dispose();

  // Bolted differential cover & pinion snout
  const cover = new THREE.CylinderGeometry(0.116, 0.124, 0.045, 14);
  cover.rotateX(Math.PI / 2);
  cover.translate(diffX, 0, -0.145);
  parts.push(normalizeForMerge(cover, coverSteel));
  cover.dispose();

  const pinion = new THREE.CylinderGeometry(0.048, 0.068, 0.16, 10);
  pinion.rotateX(Math.PI / 2);
  pinion.translate(diffX, 0.015, 0.14);
  parts.push(normalizeForMerge(pinion, castIron));
  pinion.dispose();

  // Diff cover perimeter bolts
  const bGeo = new THREE.CylinderGeometry(0.008, 0.008, 0.016, 6);
  bGeo.rotateX(Math.PI / 2);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const b = bGeo.clone();
    b.translate(diffX + Math.cos(a) * 0.102, Math.sin(a) * 0.102, -0.168);
    parts.push(normalizeForMerge(b, boltCol));
    b.dispose();
  }
  bGeo.dispose();

  // Steering knuckle C-yokes & lower coil spring perches on both sides
  [-0.5, 0.5].forEach((px) => {
    const perch = new THREE.CylinderGeometry(0.078, 0.074, 0.032, 12);
    perch.translate(px, 0.056, 0);
    parts.push(normalizeForMerge(perch, coverSteel));
    perch.dispose();
  });

  [-1, 1].forEach((s) => {
    const knuckle = new THREE.SphereGeometry(0.088, 12, 10);
    knuckle.translate(s * (VEHICLE_SPEC.halfTrack - 0.14), 0, 0);
    parts.push(normalizeForMerge(knuckle, castIron));
    knuckle.dispose();
  });

  return mergeBucket(parts);
}

/**
 * Creates a flexible multi-segment CB Whip Antenna BufferGeometry (10 segments along +Y)
 * whose vertices bend smoothly in real-time with chassis acceleration & lateral roll.
 */
function createWhipAntennaGeometry(height = 1.32, segments = 10) {
  const geo = new THREE.CylinderGeometry(0.0038, 0.011, height, 6, segments, false);
  geo.translate(0, height * 0.5, 0);
  const restPositions = new Float32Array(geo.attributes.position.array);
  return { geo, restPositions, height };
}

/**
 * Builds a unit-length (0 -> +1 along Local Y) driveshaft geometry with visible U-joint yokes,
 * flange collars, and a hexagonal splined slip-joint tube so axial spin is unmistakably visible.
 */
function buildDriveshaftUnitGeometry() {
  const parts = [];
  // Hexagonal main driveshaft tube (6-sided so specular highlights visibly rotate as shaft spins!)
  const mainTube = new THREE.CylinderGeometry(0.032, 0.032, 0.78, 6);
  mainTube.translate(0, 0.5, 0);
  parts.push(normalizeForMerge(mainTube));
  mainTube.dispose();

  // Splined slip-yoke collar (slightly thicker mid-front section with longitudinal key ribs)
  const slipCollar = new THREE.CylinderGeometry(0.044, 0.044, 0.2, 6);
  slipCollar.translate(0, 0.28, 0);
  parts.push(normalizeForMerge(slipCollar));
  slipCollar.dispose();

  // U-Joint cross-yokes at both ends (y = 0.05 and y = 0.95) — clearly rotating hardware!
  [0.055, 0.945].forEach((yPos, idx) => {
    const yokeBar = new THREE.BoxGeometry(0.095, 0.052, 0.046);
    if (idx === 1) yokeBar.rotateY(Math.PI * 0.5);
    yokeBar.translate(0, yPos, 0);
    parts.push(normalizeForMerge(yokeBar));
    yokeBar.dispose();

    const flange = new THREE.CylinderGeometry(0.052, 0.052, 0.024, 8);
    flange.translate(0, idx === 0 ? 0.015 : 0.985, 0);
    parts.push(normalizeForMerge(flange));
    flange.dispose();
  });

  return mergeBucket(parts);
}

/**
 * - Exact Phase 1–4 CANNON.RaycastVehicle physics, coordinates, suspension & survival loop preserved 100%
 */
export function createVehicle(scene, physics, textures, options = {}) {
  const onImpactCallback = typeof options?.onImpact === 'function' ? options.onImpact : null;
  const onBumpStopCallback = typeof options?.onBumpStop === 'function' ? options.onBumpStop : null;
  let graphicsTier = options?.graphicsTier || (DEVICE.isMobile ? 'AUTO' : 'HIGH');
  const disposables = [];

  // Chassis rigid-body equilibrium origin (y = 0.78m); ly(worldY) maps world height to chassis-local Y
  const sillY = VEHICLE_SPEC.bodySillY; // 0.78m
  const ly = (worldY) => worldY - sillY;

  // Dynamic clean base color for setBodyColor(hex)
  const oliveCleanColor = new THREE.Color(0x535e43);

  // ---------------------------------------------------------------------------
  // 1. Photorealistic PBR Material Library (Three-Band Livery + Glass + Chrome)
  // ---------------------------------------------------------------------------
  const bodyAtlas = textures.vehicleBody || textures.bodyMetal;
  const bedlinerTex = textures.vehicleBedliner || textures.bodyMetal;

  // Band 2: Mid-Body Metallic Olive Drab with 18x18 Clearcoat Metallic Flake Normal Map
  const olivePaintMat = new THREE.MeshPhysicalMaterial({
    color: oliveCleanColor.clone(),
    map: bodyAtlas.map || null,
    normalMap: bodyAtlas.normalMap || null,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: bodyAtlas.roughnessMap || null,
    roughness: 0.32,
    metalness: 0.42,
    clearcoat: 0.9,
    clearcoatRoughness: 0.12,
    clearcoatNormalMap: textures.paintFlakeNormal || null,
    clearcoatNormalScale: new THREE.Vector2(0.18, 0.18),
    envMapIntensity: 1.32,
  });

  // Band 1: Upper Greenhouse, Pillars & Hood — Satin Matte Charcoal with Subtle Metallic Flake
  const charcoalMat = new THREE.MeshPhysicalMaterial({
    color: _charcoalCleanColor.clone(),
    map: bodyAtlas.map || null,
    normalMap: bodyAtlas.normalMap || null,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap: bodyAtlas.roughnessMap || null,
    roughness: 0.4,
    metalness: 0.38,
    clearcoat: 0.42,
    clearcoatRoughness: 0.28,
    clearcoatNormalMap: textures.paintFlakeNormal || null,
    clearcoatNormalScale: new THREE.Vector2(0.1, 0.1),
    envMapIntensity: 1.15,
  });

  // Band 3: Lower Rocker Panels, Wheel Arch Flares, Bullbar, Rack, Snorkel & Bumpers — Textured Matte Black Bedliner
  const bedlinerMat = new THREE.MeshStandardMaterial({
    color: _bedlinerCleanColor.clone(),
    normalMap: bedlinerTex.normalMap || null,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: bedlinerTex.roughnessMap || null,
    roughness: 0.78,
    metalness: 0.25,
    envMapIntensity: 0.85,
  });

  // Flush Reflective Tinted Automotive Glass (Rear doors, Cargo, Tailgate & Lens Covers)
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0a1014,
    roughness: 0.05,
    metalness: 0.1,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    transparent: true,
    opacity: 0.56,
    depthWrite: false,
    side: THREE.DoubleSide,
    envMapIntensity: 1.6,
  });

  // Front Windshield & Front Side Door Glass (drops to crystal-clear opacity 0.14 in COCKPIT view!)
  const frontGlassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0b1217,
    roughness: 0.04,
    metalness: 0.08,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    transparent: true,
    opacity: 0.56,
    depthWrite: false,
    side: THREE.DoubleSide,
    envMapIntensity: 1.55,
  });

  // Chrome Reflector Dishes, Hawse Fairlead, Grille Emblem & Mirror Glass
  const chromeMetalMat = new THREE.MeshStandardMaterial({
    color: 0xd8dde2,
    metalness: 0.92,
    roughness: 0.16,
    envMapIntensity: 1.55,
  });

  // Vertex-Colored Expedition Hardware (Orange Traction Boards, Jerrycans, Tan Duffel, Red Shackles, Amber Lenses)
  const accentPropsMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.48,
    metalness: 0.22,
    envMapIntensity: 1.0,
  });

  // Emissive Multi-Layer Headlight LED Halo Rings & Central Projector Lenses
  const ledHaloMat = new THREE.MeshStandardMaterial({
    color: 0xf7fbff,
    emissive: 0xedf6ff,
    emissiveIntensity: 1.15,
    roughness: 0.12,
    metalness: 0.1,
  });

  // Emissive Multi-Chamber Rear Red Brake/Tail Lights
  const brakeTailMat = new THREE.MeshStandardMaterial({
    color: 0x8a1414,
    emissive: 0xe62020,
    emissiveIntensity: 0.45,
    roughness: 0.22,
    metalness: 0.12,
  });

  // Emissive Rear White Reverse Lights
  const reverseLightMat = new THREE.MeshStandardMaterial({
    color: 0xdadfe4,
    emissive: 0xffffff,
    emissiveIntensity: 0.05,
    roughness: 0.18,
    metalness: 0.1,
  });

  // Mud-Terrain Tire Rubber (carcass + 24 staggered 3D lugs + dark cavity-shaded tread valleys)
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: textures.tire.map,
    normalMap: textures.tire.normalMap,
    normalScale: new THREE.Vector2(1.85, 1.85),
    roughnessMap: textures.tire.roughnessMap,
    roughness: 0.88,
    metalness: 0.04,
    envMapIntensity: 0.82,
  });

  // Vertex-Colored Brushed Gunmetal Deep-Dish Beadlock Rim + Silver Bolts + Cross-Drilled Brake Rotor
  const wheelMetalMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    normalMap: textures.wheelMetal?.normalMap || null,
    normalScale: new THREE.Vector2(0.42, 0.42),
    roughnessMap: textures.wheelMetal?.roughnessMap || null,
    metalness: 0.84,
    roughness: 0.32,
    envMapIntensity: 1.4,
  });

  // Live Solid Axle Cast Iron & Diff Covers
  const solidAxleMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    metalness: 0.45,
    roughness: 0.56,
    envMapIntensity: 0.9,
  });

  // Helical Coil Springs (Satin Gunmetal Powdercoat)
  const coilSpringMat = new THREE.MeshStandardMaterial({
    color: 0x2a2f32,
    metalness: 0.58,
    roughness: 0.36,
    envMapIntensity: 1.05,
  });

  // Telescoping Shocks, Driveshafts & Steering Tie-Rod (Per-Instance Colored)
  const suspensionTubeMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    metalness: 0.72,
    roughness: 0.28,
    envMapIntensity: 1.25,
  });

  // Red Brake Calipers
  const caliperMat = new THREE.MeshStandardMaterial({
    color: COLORS.caliperRed,
    metalness: 0.38,
    roughness: 0.36,
    envMapIntensity: 1.1,
  });

  disposables.push(
    olivePaintMat,
    charcoalMat,
    bedlinerMat,
    glassMat,
    frontGlassMat,
    chromeMetalMat,
    accentPropsMat,
    ledHaloMat,
    brakeTailMat,
    reverseLightMat,
    tireMat,
    wheelMetalMat,
    solidAxleMat,
    coilSpringMat,
    suspensionTubeMat,
    caliperMat
  );

  // ---------------------------------------------------------------------------
  // 2. Root Chassis Group & Static Geometry Merge Buckets (Strictly < 32 DCs!)
  // ---------------------------------------------------------------------------
  const chassisGroup = new THREE.Group();
  chassisGroup.name = 'ExpeditionSUV_Chassis';
  scene.add(chassisGroup);

  const bodyGroup = new THREE.Group();
  bodyGroup.name = 'ProceduralBodyShell';
  chassisGroup.add(bodyGroup);

  const oliveParts = [];
  const charcoalParts = [];
  const blackParts = [];
  const glassParts = [];
  const frontGlassParts = [];
  const chromeParts = [];
  const accentParts = [];
  const headlightEmissiveParts = [];
  const brakeEmissiveParts = [];
  const reverseEmissiveParts = [];

  // Exact Proportions matching 4-View Showcase & Phase 1-4 Physics
  const bodyW = VEHICLE_SPEC.bodyWidth; // 1.84m
  const halfW = bodyW * 0.5; // 0.92m
  const zFront = -2.26; // Total body length = 4.55m (-2.26 .. +2.29)
  const zRear = 2.29;
  const hubY = VEHICLE_SPEC.hubY; // 0.48m
  const archR = VEHICLE_SPEC.archClearanceRadius; // 0.58m -> arch crest at y = 1.06m

  // Three-Band Vertical Levels (seated directly onto ladder frame rails at y = 0.62m!)
  const yRockerBot = 0.64; // Directly meets ladder rails -> zero floating air gap
  const yBandMidBot = 0.86; // Olive Drab lower edge (edged by black rub strip)
  const yBandMidTop = 1.24; // Olive Drab upper edge (edged by black rub strip)
  const yBeltline = 1.38; // Upper Charcoal shoulder / window sill / hood top
  const yRoof = 1.94; // Greenhouse roofline (beveled cap rises to 1.99m)
  const cabinWBot = 1.76; // Slight automotive tumblehome inward from 1.84m body
  const cabinWTop = 1.58; // Roof cap width

  // ---------------------------------------------------------------------------
  // 3. Ladder Chassis Rails, Full Underbody Skid Pan & Enclosed Wheel Wells (blackParts)
  // ---------------------------------------------------------------------------
  // Twin steel ladder rails at y = 0.60m
  pushBox(blackParts, 0.09, 0.11, 4.38, -0.42, ly(0.6), 0.0);
  pushBox(blackParts, 0.09, 0.11, 4.38, 0.42, ly(0.6), 0.0);
  // Ladder crossmembers
  pushBox(blackParts, 0.94, 0.08, 0.13, 0, ly(0.6), -2.02);
  pushBox(blackParts, 0.94, 0.09, 0.2, 0, ly(0.6), -0.14);
  pushBox(blackParts, 0.94, 0.08, 0.14, 0, ly(0.6), 2.04);

  // Full solid dark underbody engine/transmission skid pan & floor tub (tapered to ±0.37m for full Ackermann clearance)
  pushBox(blackParts, 0.74, 0.22, 4.24, 0, ly(0.8), 0.02);
  // Wide cabin floor sill pan strictly between front & rear wheel wells (z = -0.68..+0.68)
  pushBox(blackParts, 1.38, 0.16, 1.32, 0, ly(0.76), 0.0);
  // Angled front engine/diff armored bash plate
  pushBox(blackParts, 0.78, 0.04, 0.56, 0, ly(0.68), -2.06, 0.44, 0, 0);
  // Rear fuel tank skid guard
  pushBox(blackParts, 0.78, 0.18, 0.54, 0, ly(0.72), 1.82);

  // 4 Enclosed Dark Inner Wheel-Well Liners + Sculpted Wide Flared Overfenders
  const wheelPositions = [
    { x: -VEHICLE_SPEC.halfTrack, z: VEHICLE_SPEC.frontAxleZ, side: -1, isFront: true },
    { x: VEHICLE_SPEC.halfTrack, z: VEHICLE_SPEC.frontAxleZ, side: 1, isFront: true },
    { x: -VEHICLE_SPEC.halfTrack, z: VEHICLE_SPEC.rearAxleZ, side: -1, isFront: false },
    { x: VEHICLE_SPEC.halfTrack, z: VEHICLE_SPEC.rearAxleZ, side: 1, isFront: false },
  ];

  wheelPositions.forEach((wp) => {
    // Solid inner wheel-well drum liner (radius = archR + 0.005 = 0.585m for guaranteed bump-stop clearance)
    const liner = new THREE.CylinderGeometry(archR + 0.005, archR + 0.005, 0.54, 20, 1, true, 0, Math.PI);
    liner.rotateZ(Math.PI / 2);
    liner.translate(wp.side * (halfW - 0.27), ly(hubY), wp.z);
    blackParts.push(normalizeForMerge(liner));
    liner.dispose();

    // Inner wheel-well vertical back wall tucked at ±0.37m (clears full 35.5° Ackermann inner lock + 6.4° camber!)
    const wall = new THREE.CircleGeometry(archR + 0.002, 18, 0, Math.PI);
    wall.rotateY(wp.side > 0 ? Math.PI / 2 : -Math.PI / 2);
    wall.translate(wp.side * 0.37, ly(hubY), wp.z);
    blackParts.push(normalizeForMerge(wall));
    wall.dispose();

    // Sculpted Wide Flared Matte-Black Overfender Arch (inner lip flush at archR = 0.580m -> zero overhang clipping)
    const flareOuter = new THREE.TorusGeometry(archR + 0.048, 0.048, 8, 22, Math.PI * 0.94);
    flareOuter.rotateY(Math.PI / 2);
    flareOuter.rotateX(0.03 * Math.PI);
    flareOuter.scale(1.9, 1.0, 1.0);
    flareOuter.translate(wp.side * (halfW + 0.028), ly(hubY), wp.z);
    blackParts.push(normalizeForMerge(flareOuter));
    flareOuter.dispose();

    // Mudflap behind each wheel arch
    pushBox(blackParts, 0.24, 0.26, 0.024, wp.side * (halfW - 0.06), ly(0.6), wp.z + 0.59);
  });

  // ---------------------------------------------------------------------------
  // 4. Three-Band Sculpted Bodywork (Band 3 Black Rocker -> Band 2 Olive Mid -> Band 1 Charcoal Upper)
  // ---------------------------------------------------------------------------
  // Band 3: Lower Matte-Black Bedliner Rocker Panels (between wheels & front/rear valances)
  [-1, 1].forEach((side) => {
    const rockerSide = createArchedSideBandGeometry(
      zFront + 0.02,
      zRear - 0.02,
      yRockerBot,
      yBandMidBot,
      archR + 0.015,
      hubY,
      0.16,
      side,
      sillY
    );
    blackParts.push(normalizeForMerge(rockerSide));
    rockerSide.dispose();
  });
  // Lower front valance & rear lower skirt
  pushBox(blackParts, bodyW - 0.08, yBandMidBot - yRockerBot, 0.22, 0, ly((yRockerBot + yBandMidBot) * 0.5), zFront + 0.14);
  pushBox(blackParts, bodyW - 0.06, yBandMidBot - yRockerBot, 0.24, 0, ly((yRockerBot + yBandMidBot) * 0.5), zRear - 0.14);

  // Band 2: Mid-Body Metallic Olive Drab Belt Band (Doors, Fenders & Rear Tailgate — with TRUE wheel-arch cutouts!)
  [-1, 1].forEach((side) => {
    const oliveSide = createArchedSideBandGeometry(
      zFront + 0.01,
      zRear - 0.01,
      yBandMidBot,
      yBandMidTop,
      archR + 0.015,
      hubY,
      0.22,
      side,
      sillY
    );
    oliveParts.push(normalizeForMerge(oliveSide));
    oliveSide.dispose();
  });
  // Mid-band solid inner cabin/cargo core & rear tailgate olive band
  const oliveTailgate = new THREE.BoxGeometry(bodyW - 0.04, yBandMidTop - yBandMidBot, 0.18);
  oliveTailgate.translate(0, ly((yBandMidBot + yBandMidTop) * 0.5), zRear - 0.1);
  applyAutomotiveBodyUVs(oliveTailgate, sillY);
  oliveParts.push(normalizeForMerge(oliveTailgate));
  oliveTailgate.dispose();

  const oliveFrontCornerL = new THREE.BoxGeometry(0.28, yBandMidTop - yBandMidBot, 0.24);
  oliveFrontCornerL.translate(-halfW + 0.15, ly((yBandMidBot + yBandMidTop) * 0.5), zFront + 0.14);
  applyAutomotiveBodyUVs(oliveFrontCornerL, sillY);
  oliveParts.push(normalizeForMerge(oliveFrontCornerL));
  oliveFrontCornerL.dispose();

  const oliveFrontCornerR = new THREE.BoxGeometry(0.28, yBandMidTop - yBandMidBot, 0.24);
  oliveFrontCornerR.translate(halfW - 0.15, ly((yBandMidBot + yBandMidTop) * 0.5), zFront + 0.14);
  applyAutomotiveBodyUVs(oliveFrontCornerR, sillY);
  oliveParts.push(normalizeForMerge(oliveFrontCornerR));
  oliveFrontCornerR.dispose();

  // Crisp Thin Black Rubber Rub-Strips edging TOP (y = 1.24m) and BOTTOM (y = 0.86m) of Olive Band!
  [-1, 1].forEach((side) => {
    // Upper belt rub-strip running full side length
    pushBox(blackParts, 0.032, 0.032, 4.46, side * (halfW + 0.008), ly(yBandMidTop), 0.01);
    // Lower rub-strip between wheel arches
    pushBox(blackParts, 0.032, 0.03, 1.54, side * (halfW + 0.008), ly(yBandMidBot), 0.0);
    // Rear rub-strip behind rear wheel
    pushBox(blackParts, 0.032, 0.03, 0.3, side * (halfW + 0.008), ly(yBandMidBot), 2.13);
    // Front rub-strip ahead of front wheel
    pushBox(blackParts, 0.032, 0.03, 0.26, side * (halfW + 0.008), ly(yBandMidBot), -2.11);
  });

  // Band 1: Upper Satin Matte Charcoal Body Shoulder, Sculpted Stepped Hood & Fender Cheeks
  // Main upper body shoulder band (y = 1.24m .. 1.38m) behind cowl (z = -0.88 .. +2.29)
  const upperCabinBody = new THREE.BoxGeometry(bodyW - 0.02, yBeltline - yBandMidTop, zRear - -0.88);
  upperCabinBody.translate(0, ly((yBandMidTop + yBeltline) * 0.5), (-0.88 + zRear) * 0.5);
  applyAutomotiveBodyUVs(upperCabinBody, sillY);
  charcoalParts.push(normalizeForMerge(upperCabinBody));
  upperCabinBody.dispose();

  // Sculpted Front Fender Upper Shoulders (L & R, z = -2.26 .. -0.88)
  [-1, 1].forEach((side) => {
    const fenderTop = new THREE.BoxGeometry(0.32, 0.145, 1.38);
    fenderTop.translate(side * (halfW - 0.165), ly(1.315), -1.57);
    applyAutomotiveBodyUVs(fenderTop, sillY);
    charcoalParts.push(normalizeForMerge(fenderTop));
    fenderTop.dispose();
  });

  // Stepped Sculpted Front Hood Deck (slightly sloped forward for authentic Patrol Y60 profile)
  const hoodBase = new THREE.BoxGeometry(bodyW - 0.16, 0.13, 1.36);
  hoodBase.rotateX(0.032);
  hoodBase.translate(0, ly(1.32), -1.56);
  applyAutomotiveBodyUVs(hoodBase, sillY);
  charcoalParts.push(normalizeForMerge(hoodBase));
  hoodBase.dispose();

  // Raised Contoured Center Hood Power Bulge (beveled profile via ExtrudeGeometry!)
  const bulgeShape = new THREE.Shape();
  bulgeShape.moveTo(-0.56, 0);
  bulgeShape.lineTo(0.56, 0);
  bulgeShape.lineTo(0.46, 0.058);
  bulgeShape.lineTo(-0.46, 0.058);
  bulgeShape.closePath();
  const bulgeGeo = new THREE.ExtrudeGeometry(bulgeShape, {
    depth: 1.24,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.022,
    bevelSegments: 2,
  });
  bulgeGeo.translate(0, ly(1.375), -2.18);
  bulgeGeo.rotateX(0.028);
  applyAutomotiveBodyUVs(bulgeGeo, sillY);
  charcoalParts.push(normalizeForMerge(bulgeGeo));
  bulgeGeo.dispose();

  // Recessed Matte-Black Hood Cowl Vent Strip & Front Brow Trim
  pushBox(blackParts, 1.46, 0.022, 0.12, 0, ly(1.395), -0.94);

  // 3D Raised Hood Cooling Louver Vents (Left & Right recessed trays + 4 angled louver slats each!)
  [-0.56, 0.56].forEach((lx) => {
    pushBox(blackParts, 0.24, 0.016, 0.34, lx, ly(1.395), -1.44, 0.032, 0, 0);
    for (let s = 0; s < 4; s++) {
      pushBox(charcoalParts, 0.21, 0.014, 0.042, lx, ly(1.408), -1.56 + s * 0.078, 0.24, 0, 0);
    }
  });

  // ---------------------------------------------------------------------------
  // 5. Open Pillar-Framed Greenhouse (32° A-Pillars, B/C/D Pillars), Roof Cap & Flush Tinted Glass
  // ---------------------------------------------------------------------------
  const glassH = yRoof - yBeltline; // 0.56m
  const aRad = THREE.MathUtils.degToRad(VEHICLE_SPEC.aPillarAngleDeg); // Exact 32°
  const aRunZ = glassH * Math.tan(aRad); // ~0.35m
  const aBaseZ = -0.86;
  const aTopZ = aBaseZ + aRunZ; // ~-0.51m
  const aLen = Math.hypot(glassH, aRunZ);
  const tumbleIn = (cabinWBot - cabinWTop) * 0.5; // 0.09m inward lean per side
  const tumbleAngle = Math.atan2(tumbleIn, glassH);

  // 4 Pairs of Structural Pillars (A angled 32°, slim B, C, sturdy D) in Satin Matte Charcoal
  [-1, 1].forEach((side) => {
    const xBot = side * (cabinWBot * 0.5 - 0.032);
    const xTop = side * (cabinWTop * 0.5 - 0.032);
    const xMid = (xBot + xTop) * 0.5;

    // A-Pillar (exact 32° rake + subtle inward tumblehome)
    pushTubeSegment(
      charcoalParts,
      new THREE.Vector3(xBot, ly(yBeltline), aBaseZ),
      new THREE.Vector3(xTop, ly(yRoof), aTopZ),
      0.036,
      0.042,
      8
    );

    // Slim B-Pillar (between front & rear doors, z = 0.22)
    pushTubeSegment(
      charcoalParts,
      new THREE.Vector3(xBot, ly(yBeltline), 0.22),
      new THREE.Vector3(xTop, ly(yRoof), 0.22),
      0.034,
      0.038,
      6
    );

    // C-Pillar (behind rear door, z = 1.15)
    pushTubeSegment(
      charcoalParts,
      new THREE.Vector3(xBot, ly(yBeltline), 1.15),
      new THREE.Vector3(xTop, ly(yRoof), 1.15),
      0.04,
      0.044,
      6
    );

    // Sturdy D-Pillar (rear corner, slightly raked forward at top, z = 2.22 -> 2.16)
    pushTubeSegment(
      charcoalParts,
      new THREE.Vector3(xBot, ly(yBeltline), 2.22),
      new THREE.Vector3(xTop, ly(yRoof), 2.16),
      0.056,
      0.064,
      8
    );

    // Upper window frame rail & rain-gutter drip rail (black rubber/steel trim)
    pushBox(charcoalParts, 0.065, 0.055, 2.18 - aTopZ, xTop, ly(yRoof - 0.015), (aTopZ + 2.18) * 0.5);
    pushBox(blackParts, 0.032, 0.022, 2.22 - aTopZ, xTop + side * 0.042, ly(yRoof - 0.01), (aTopZ + 2.2) * 0.5);

    // Extruded 3D Black Rubber Window Gasket Frames standing proud of flush glass (side + A-pillar border)
    pushBox(blackParts, 0.044, 0.034, 2.24 - aBaseZ, xBot + side * 0.024, ly(yBeltline + 0.012), (aBaseZ + 2.24) * 0.5);
    pushBox(blackParts, 0.036, 0.028, 2.18 - aTopZ, xTop + side * 0.032, ly(yRoof - 0.022), (aTopZ + 2.18) * 0.5);

    // Raised Sculpted Beltline & Lower Door Rub-Strip Moldings + Recessed Vertical Door Panel Gaps (0 extra DCs)
    pushBox(blackParts, 0.026, 0.032, 1.88, side * (halfW + 0.008), ly(yBandMidTop + 0.004), 0.18);
    pushBox(blackParts, 0.028, 0.038, 1.84, side * (halfW + 0.01), ly(yBandMidBot + 0.004), 0.18);
    [-0.76, 0.22, 1.15].forEach((gapZ) => {
      pushBox(blackParts, 0.016, 0.52, 0.012, side * (halfW + 0.002), ly(1.06), gapZ);
    });

    // Black window divider mullions (proud extruded rubber seals around B, C, and rear quarter windows)
    [0.22, 1.15].forEach((mz) => {
      pushBox(blackParts, 0.03, glassH - 0.02, 0.056, xMid + side * 0.022, ly(yBeltline + glassH * 0.5), mz, 0, 0, side * tumbleAngle);
    });
    // Rear cargo sliding window vertical divider bar (matches Side Elevation!)
    pushBox(blackParts, 0.024, glassH - 0.05, 0.028, xMid + side * 0.02, ly(yBeltline + glassH * 0.5), 1.66, 0, 0, side * tumbleAngle);

    // 3D Sculpted Door Handles with Recessed Finger Pockets + Brushed Silver Pull Bar & Key Cylinder
    [0.02, 0.96].forEach((hz) => {
      pushBox(blackParts, 0.038, 0.068, 0.16, side * (halfW + 0.008), ly(1.265), hz);
      pushBox(charcoalParts, 0.02, 0.044, 0.115, side * (halfW + 0.02), ly(1.265), hz);
      pushBox(chromeParts, 0.022, 0.022, 0.125, side * (halfW + 0.028), ly(1.265), hz);
      pushBox(chromeParts, 0.016, 0.02, 0.02, side * (halfW + 0.016), ly(1.265), hz + 0.065);
    });

    // Sleek Aerodynamic Sculpted Wing Mirrors on Single Contoured Arm + Inset Reflective Glass
    const mirrorArmGeo = new RoundedBoxGeometry(0.115, 0.028, 0.034, 2, 0.01);
    mirrorArmGeo.rotateZ(side * 0.14);
    mirrorArmGeo.translate(side * (cabinWBot * 0.5 + 0.052), ly(1.445), -0.59);
    blackParts.push(normalizeForMerge(mirrorArmGeo));
    mirrorArmGeo.dispose();

    const mirrorHousingGeo = new RoundedBoxGeometry(0.145, 0.128, 0.058, 3, 0.022);
    mirrorHousingGeo.rotateY(-side * 0.09);
    mirrorHousingGeo.translate(side * (cabinWBot * 0.5 + 0.135), ly(1.468), -0.575);
    blackParts.push(normalizeForMerge(mirrorHousingGeo));
    mirrorHousingGeo.dispose();

    const mirrorGlassGeo = new RoundedBoxGeometry(0.122, 0.104, 0.008, 2, 0.003);
    mirrorGlassGeo.rotateY(-side * 0.09);
    mirrorGlassGeo.translate(side * (cabinWBot * 0.5 + 0.136), ly(1.468), -0.546);
    chromeParts.push(normalizeForMerge(mirrorGlassGeo));
    mirrorGlassGeo.dispose();
  });

  // Beveled Matte-Charcoal Roof Cap (layered stepped automotive crown)
  const roofStartZ = aTopZ - 0.02;
  const roofEndZ = 2.2;
  const roofLen = roofEndZ - roofStartZ;
  const roofMidZ = (roofStartZ + roofEndZ) * 0.5;
  pushBox(charcoalParts, cabinWTop + 0.04, 0.052, roofLen, 0, ly(yRoof + 0.012), roofMidZ);
  pushBox(charcoalParts, cabinWTop - 0.12, 0.036, roofLen - 0.12, 0, ly(yRoof + 0.048), roofMidZ);
  // Roof header beams (front windshield header + rear tailgate header)
  pushBox(blackParts, cabinWTop - 0.06, 0.038, 0.045, 0, ly(yRoof - 0.012), aTopZ);
  pushBox(charcoalParts, cabinWTop - 0.02, 0.065, 0.09, 0, ly(yRoof - 0.015), 2.18);

  // Flush Glass Panes: Front Windshield & Front Door Windows -> frontGlassParts (clear in Cockpit!)
  const wsGeo = new THREE.PlaneGeometry(cabinWTop - 0.04, aLen - 0.04);
  wsGeo.rotateX(aRad);
  wsGeo.translate(0, ly(yBeltline + glassH * 0.5), (aBaseZ + aTopZ) * 0.5 - 0.008);
  frontGlassParts.push(normalizeForMerge(wsGeo));
  wsGeo.dispose();

  // Wiper Pivot Studs on Cowl (live animated wiper blades are built via Exterior_Wipers_Instanced!)
  const wiperPivotXs = [-0.54, 0.02];
  const wiperPivotY = ly(yBeltline + 0.028);
  const wiperPivotZ = aBaseZ - 0.022;
  wiperPivotXs.forEach((wx) => {
    pushBox(blackParts, 0.028, 0.032, 0.028, wx, ly(yBeltline + 0.018), aBaseZ - 0.016);
  });

  // Side Door & Rear Cargo Tinted Windows (L & R, angled to match cabin tumblehome)
  const sideWinSpecs = [
    { z0: aTopZ - 0.06, z1: 0.19, isFrontDoor: true }, // Front door window (clears in Cockpit!)
    { z0: 0.25, z1: 1.12, isFrontDoor: false }, // Rear door window
    { z0: 1.18, z1: 2.14, isFrontDoor: false }, // Rear cargo window
  ];
  [-1, 1].forEach((side) => {
    const xMid = side * ((cabinWBot + cabinWTop) * 0.25 - 0.015);
    sideWinSpecs.forEach((sw) => {
      const len = sw.z1 - sw.z0;
      const g = new THREE.PlaneGeometry(len, glassH - 0.05);
      g.rotateY(side > 0 ? Math.PI / 2 : -Math.PI / 2);
      g.rotateZ(side * tumbleAngle);
      g.translate(xMid, ly(yBeltline + glassH * 0.5), (sw.z0 + sw.z1) * 0.5);
      if (sw.isFrontDoor) {
        frontGlassParts.push(normalizeForMerge(g));
      } else {
        glassParts.push(normalizeForMerge(g));
      }
      g.dispose();
    });
  });

  // Split Rear Tailgate Tinted Glass (left wider pane + right narrow pane with black center divider)
  const rearGlassL = new THREE.PlaneGeometry(0.76, glassH - 0.07);
  rearGlassL.translate(-0.36, ly(yBeltline + glassH * 0.5), 2.21);
  glassParts.push(normalizeForMerge(rearGlassL));
  rearGlassL.dispose();

  const rearGlassR = new THREE.PlaneGeometry(0.68, glassH - 0.07);
  rearGlassR.translate(0.4, ly(yBeltline + glassH * 0.5), 2.21);
  glassParts.push(normalizeForMerge(rearGlassR));
  rearGlassR.dispose();

  // Rear split tailgate center mullion & extruded 3D black window surround gasket frame
  pushBox(blackParts, 0.064, glassH, 0.055, 0.04, ly(yBeltline + glassH * 0.5), 2.218);
  pushBox(blackParts, cabinWTop - 0.02, 0.036, 0.045, 0, ly(yRoof - 0.022), 2.215);
  pushBox(blackParts, cabinWBot - 0.04, 0.036, 0.045, 0, ly(yBeltline + 0.016), 2.215);
  // Windshield lower & upper proud rubber gasket molding
  pushBox(blackParts, cabinWBot - 0.04, 0.032, 0.04, 0, ly(yBeltline + 0.012), aBaseZ - 0.008);
  pushBox(blackParts, cabinWTop - 0.02, 0.032, 0.04, 0, ly(yRoof - 0.012), aTopZ - 0.008);

  // ---------------------------------------------------------------------------
  // 6. Realistic 3D Interior Cockpit (Live Gauges, Multi-Turn Wheel, Levers, Switches, Inclinometer)
  // ---------------------------------------------------------------------------
  const cockpit = createCockpitInterior(chassisGroup, textures, sillY);
  disposables.push(cockpit);

  // Live Animated Exterior Windshield Wipers (2 arms in 1 InstancedMesh = 1 DC!)
  const wiperArmParts = [];
  // Tapered wiper arm extending +X from pivot (0..0.46m) + rubber squeegee blade
  pushBox(wiperArmParts, 0.34, 0.012, 0.014, 0.17, 0, -0.006);
  pushBox(wiperArmParts, 0.38, 0.016, 0.012, 0.27, 0.004, 0.002);
  const wiperArmGeo = mergeBucket(wiperArmParts);
  const wipersInstancedMesh = new THREE.InstancedMesh(wiperArmGeo, bedlinerMat, 2);
  wipersInstancedMesh.name = 'Exterior_Wipers_Instanced';
  wipersInstancedMesh.frustumCulled = false;
  bodyGroup.add(wipersInstancedMesh);
  disposables.push(wiperArmGeo);

  // ---------------------------------------------------------------------------
  // 7. Front Fascia: Slatted Grille, Multi-Layer Round LED Halo Headlights & Winch Bullbar
  // ---------------------------------------------------------------------------
  // Recessed matte-black grille surround box (between headlights)
  pushBox(blackParts, 1.06, 0.34, 0.08, 0, ly(1.16), zFront + 0.02);
  // 5 Crisp Horizontal Grille Slats + Central Emblem Bar + Chrome Badge
  for (let i = 0; i < 5; i++) {
    pushBox(blackParts, 0.98, 0.02, 0.05, 0, ly(1.04 + i * 0.058), zFront - 0.015);
  }
  // Vertical grille center dividers
  pushBox(blackParts, 0.032, 0.31, 0.055, -0.26, ly(1.16), zFront - 0.012);
  pushBox(blackParts, 0.032, 0.31, 0.055, 0.26, ly(1.16), zFront - 0.012);
  // Central Emblem Ring & Horizontal Bar (Chrome)
  const emblemRing = new THREE.TorusGeometry(0.056, 0.012, 8, 18);
  emblemRing.translate(0, ly(1.16), zFront - 0.044);
  chromeParts.push(normalizeForMerge(emblemRing));
  emblemRing.dispose();
  pushBox(chromeParts, 0.14, 0.026, 0.018, 0, ly(1.16), zFront - 0.045);

  // 4-Layer Round LED Halo Headlights (Bucket -> Chrome Reflector Dish -> LED Halo + Projector -> Clear Curved Glass Lens)
  const spotLights = [];
  const reflectorProfile = [
    new THREE.Vector2(0.02, 0.0),
    new THREE.Vector2(0.068, 0.018),
    new THREE.Vector2(0.104, 0.055),
    new THREE.Vector2(0.112, 0.062),
  ];

  [-0.67, 0.67].forEach((hx) => {
    const hy = ly(1.16);
    const hz = zFront;

    // Layer 1: Dark recessed rectangular headlight housing bucket
    pushBox(blackParts, 0.28, 0.27, 0.1, hx, hy, hz + 0.03);

    // Layer 2: Chrome parabolic reflector dish (LatheGeometry facing -Z)
    const dish = new THREE.LatheGeometry(reflectorProfile, 20);
    dish.rotateX(-Math.PI / 2);
    dish.translate(hx, hy, hz + 0.02);
    chromeParts.push(normalizeForMerge(dish));
    dish.dispose();

    // Layer 3A: Bright white circular LED Halo Ring (TorusGeometry)
    const halo = new THREE.TorusGeometry(0.088, 0.014, 10, 24);
    halo.translate(hx, hy, hz - 0.026);
    headlightEmissiveParts.push(normalizeForMerge(halo));
    halo.dispose();

    // Layer 3B: Central Projector Lens Core
    const proj = new THREE.SphereGeometry(0.036, 12, 10);
    proj.scale(1, 1, 0.55);
    proj.translate(hx, hy, hz - 0.018);
    headlightEmissiveParts.push(normalizeForMerge(proj));
    proj.dispose();

    // Layer 4: Clear curved headlight glass cover dome
    const cover = new THREE.SphereGeometry(0.108, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.35);
    cover.rotateX(-Math.PI / 2);
    cover.translate(hx, hy, hz - 0.008);
    glassParts.push(normalizeForMerge(cover));
    cover.dispose();

    // Flanking Vertical Recessed Amber Corner Turn-Signal Lenses wrapping front fender corner
    const s = Math.sign(hx);
    pushBox(accentParts, 0.085, 0.24, 0.095, hx + s * 0.205, hy, hz + 0.045, 0, 0, 0, 0xd97706);
    // Small Amber Side-Repeater Indicator on Front Fenders (matches Hero 3/4 & Side Elevation!)
    pushBox(accentParts, 0.026, 0.042, 0.075, s * (halfW + 0.01), ly(1.17), -1.04, 0, 0, 0, 0xd97706);

    // Toggleable Physical Headlight SpotLights (L key / Auto Night & Rain)
    const spot = new THREE.SpotLight(0xfff4dc, 0, 52, Math.PI * 0.27, 0.55, 1.3);
    spot.position.set(hx, hy, hz - 0.14);
    spot.target.position.set(hx * 0.72, ly(0.24), -18.5);
    chassisGroup.add(spot);
    chassisGroup.add(spot.target);
    spotLights.push(spot);
  });

  // Roof Expedition LED Lightbar (0 extra draw calls — merged into blackParts + headlightEmissiveParts)
  pushBox(blackParts, 1.18, 0.065, 0.085, 0, ly(yRoof + 0.155), -0.46);
  pushBox(blackParts, 0.036, 0.08, 0.06, -0.6, ly(yRoof + 0.115), -0.45);
  pushBox(blackParts, 0.036, 0.08, 0.06, 0.6, ly(yRoof + 0.115), -0.45);
  pushBox(headlightEmissiveParts, 1.12, 0.038, 0.022, 0, ly(yRoof + 0.155), -0.506);

  // Primary High-Mount Roof LED Trail Flood Beam (casts shadows on HIGH/ULTRA desktop when ON)
  const roofFloodSpot = new THREE.SpotLight(0xf6f8ff, 0, 64, Math.PI * 0.34, 0.62, 1.25);
  roofFloodSpot.position.set(0, ly(yRoof + 0.16), -0.58);
  roofFloodSpot.target.position.set(0, ly(0.05), -24.0);
  roofFloodSpot.castShadow = false;
  roofFloodSpot.shadow.mapSize.set(512, 512);
  roofFloodSpot.shadow.camera.near = 1.2;
  roofFloodSpot.shadow.camera.far = 56;
  roofFloodSpot.shadow.bias = -0.0005;
  chassisGroup.add(roofFloodSpot);
  chassisGroup.add(roofFloodSpot.target);
  spotLights.push(roofFloodSpot);

  // Heavy-Duty Faceted Steel Winch Bullbar + Upper Triple-Hoop Brush Guard (matches Hero 3/4 & Front Elevation!)
  const bullbarZ = -2.42;
  // Central lower faceted steel winch bumper pan
  pushBox(blackParts, 1.18, 0.22, 0.26, 0, ly(0.89), bullbarZ + 0.04);
  // Angled faceted left & right bullbar wings tapering up for approach clearance
  [-1, 1].forEach((side) => {
    pushBox(blackParts, 0.44, 0.19, 0.24, side * 0.75, ly(0.92), bullbarZ + 0.08, 0, -side * 0.16, side * 0.09);
    // Recessed horizontal amber bullbar turn/park lamps in outer wings
    pushBox(accentParts, 0.18, 0.042, 0.03, side * 0.72, ly(0.93), bullbarZ - 0.035, 0, -side * 0.16, side * 0.06, 0xe07a06);
    // Heavy vertical bullbar recovery uprights (overriders)
    pushBox(blackParts, 0.062, 0.46, 0.12, side * 0.38, ly(1.18), bullbarZ - 0.01);
  });
  // Small red/silver bullbar spec badge on left wing
  pushBox(accentParts, 0.065, 0.034, 0.015, 0.52, ly(0.92), bullbarZ - 0.07, 0, 0, 0, 0xc82626);

  // Upper Triple-Hoop Tubular Steel Brush Guard (Center hoop + Left & Right headlight-wrapping outer hoops!)
  const tubeR = 0.028;
  // Center upper bar
  pushTubeSegment(
    blackParts,
    new THREE.Vector3(-0.38, ly(1.38), bullbarZ - 0.02),
    new THREE.Vector3(0.38, ly(1.38), bullbarZ - 0.02),
    tubeR
  );
  // Mid cross-bar across grille
  pushTubeSegment(
    blackParts,
    new THREE.Vector3(-0.38, ly(1.16), bullbarZ - 0.02),
    new THREE.Vector3(0.38, ly(1.16), bullbarZ - 0.02),
    tubeR * 0.85
  );
  // Left & Right headlight-wrapping outer tubular hoops
  [-1, 1].forEach((side) => {
    pushCurveTube(
      blackParts,
      [
        new THREE.Vector3(side * 0.38, ly(1.35), bullbarZ - 0.02),
        new THREE.Vector3(side * 0.84, ly(1.33), bullbarZ + 0.02),
        new THREE.Vector3(side * 0.94, ly(1.24), bullbarZ + 0.1),
        new THREE.Vector3(side * 0.94, ly(1.0), bullbarZ + 0.14),
      ],
      tubeR,
      16,
      8
    );
    // Lower headlight guard crossbar
    pushTubeSegment(
      blackParts,
      new THREE.Vector3(side * 0.38, ly(1.03), bullbarZ - 0.01),
      new THREE.Vector3(side * 0.92, ly(1.03), bullbarZ + 0.11),
      tubeR * 0.78
    );
  });

  // Integrated Winch Housing, Spool Drum, Aluminum Hawse Fairlead & Steel Hook
  pushBox(blackParts, 0.58, 0.15, 0.18, 0, ly(0.97), bullbarZ - 0.01);
  const winchDrum = new THREE.CylinderGeometry(0.056, 0.056, 0.32, 14);
  winchDrum.rotateZ(Math.PI / 2);
  winchDrum.translate(0, ly(0.97), bullbarZ - 0.02);
  chromeParts.push(normalizeForMerge(winchDrum));
  winchDrum.dispose();
  // Brushed Aluminum Hawse Fairlead (exact getWinchOriginWorld anchor!)
  pushBox(chromeParts, 0.28, 0.068, 0.036, 0, ly(0.91), bullbarZ - 0.115);
  pushBox(blackParts, 0.2, 0.024, 0.04, 0, ly(0.91), bullbarZ - 0.12); // Fairlead slot
  // Steel Winch Hook & Short Loop
  const hookRing = new THREE.TorusGeometry(0.03, 0.01, 6, 12);
  hookRing.translate(0.14, ly(0.87), bullbarZ - 0.125);
  chromeParts.push(normalizeForMerge(hookRing));
  hookRing.dispose();

  // Two Bright Red Forged D-Ring Recovery Shackles (Front Bullbar)
  const shackleGeo = new THREE.TorusGeometry(0.046, 0.016, 8, 16);
  [-0.44, 0.44].forEach((sx) => {
    pushBox(blackParts, 0.048, 0.07, 0.09, sx, ly(0.84), bullbarZ - 0.07);
    const sh = shackleGeo.clone();
    sh.rotateY(Math.PI / 2);
    sh.translate(sx, ly(0.79), bullbarZ - 0.105);
    accentParts.push(normalizeForMerge(sh, COLORS.shackleRed));
    sh.dispose();
  });

  // ---------------------------------------------------------------------------
  // 8. Signature Expedition Hardware: 32° Snorkel, Roof Rack + Gear, Rock Sliders & Rear Tailgate Rig
  // ---------------------------------------------------------------------------
  // Fitted Matte-Black A-Pillar Snorkel (Vehicle Left -X, matching Side, Front & Rear 3/4 Views!)
  const snorkelSide = -1;
  const snorkelX = snorkelSide * (halfW + 0.02);
  const snorkelTopX = snorkelSide * (cabinWTop * 0.5 + 0.055);
  // Horizontal fender intake duct exiting front left fender cleanly into A-pillar riser
  pushCurveTube(
    blackParts,
    [
      new THREE.Vector3(snorkelSide * (halfW - 0.02), ly(1.23), -1.56),
      new THREE.Vector3(snorkelX, ly(1.26), -1.22),
      new THREE.Vector3(snorkelX, ly(1.36), aBaseZ - 0.04),
      new THREE.Vector3(snorkelTopX, ly(yRoof - 0.02), aTopZ - 0.03),
      new THREE.Vector3(snorkelTopX, ly(yRoof + 0.1), aTopZ - 0.01),
    ],
    0.044,
    24,
    10
  );
  // Forward-facing louvered ram-air snorkel intake head
  pushBox(blackParts, 0.115, 0.135, 0.19, snorkelTopX, ly(yRoof + 0.135), aTopZ - 0.05);
  pushBox(charcoalParts, 0.092, 0.095, 0.02, snorkelTopX, ly(yRoof + 0.135), aTopZ - 0.145);

  // Heavy-Duty Tubular Steel Side Rock Sliders (tucked cleanly beneath doors at y = 0.63m)
  [-1, 1].forEach((side) => {
    const sx = side * (halfW + 0.045);
    pushTubeSegment(
      blackParts,
      new THREE.Vector3(sx, ly(0.63), -0.76),
      new THREE.Vector3(sx, ly(0.63), 0.76),
      0.034
    );
    // Outrigger tie-ins to ladder frame rails
    [-0.58, 0.0, 0.58].forEach((oz) => {
      pushTubeSegment(
        blackParts,
        new THREE.Vector3(side * 0.42, ly(0.61), oz),
        new THREE.Vector3(sx, ly(0.63), oz),
        0.024
      );
    });
  });

  // Low-Profile Tubular Steel Roof Expedition Basket on Gutter-Clamp Feet
  const rackBaseY = yRoof + 0.095;
  const rackTopY = yRoof + 0.2;
  const rackHalfW = 0.74;
  const rackZ0 = -0.34;
  const rackZ1 = 2.08;
  const rackTubeR = 0.018;

  // Lower & Upper perimeter tubular rails
  [rackBaseY, rackTopY].forEach((ry) => {
    const yL = ly(ry);
    pushTubeSegment(blackParts, new THREE.Vector3(-rackHalfW, yL, rackZ0), new THREE.Vector3(rackHalfW, yL, rackZ0), rackTubeR);
    pushTubeSegment(blackParts, new THREE.Vector3(-rackHalfW, yL, rackZ1), new THREE.Vector3(rackHalfW, yL, rackZ1), rackTubeR);
    pushTubeSegment(blackParts, new THREE.Vector3(-rackHalfW, yL, rackZ0), new THREE.Vector3(-rackHalfW, yL, rackZ1), rackTubeR);
    pushTubeSegment(blackParts, new THREE.Vector3(rackHalfW, yL, rackZ0), new THREE.Vector3(rackHalfW, yL, rackZ1), rackTubeR);
  });
  // Vertical basket stanchions, gutter feet & floor crossbars
  const stanchionZs = [-0.28, 0.34, 1.02, 1.66, 2.02];
  stanchionZs.forEach((sz) => {
    [-1, 1].forEach((side) => {
      pushTubeSegment(
        blackParts,
        new THREE.Vector3(side * rackHalfW, ly(rackBaseY), sz),
        new THREE.Vector3(side * rackHalfW, ly(rackTopY), sz),
        rackTubeR * 0.9
      );
      // Gutter clamp foot down to roof rain gutter
      pushBox(blackParts, 0.032, 0.11, 0.06, side * (cabinWTop * 0.5 + 0.01), ly(yRoof + 0.045), sz);
    });
    // Floor deck slat
    pushBox(blackParts, rackHalfW * 2 - 0.02, 0.024, 0.04, 0, ly(rackBaseY), sz);
  });

  // Roof Cargo 1: 2 Bright Orange Ribbed Traction Recovery Boards angled along the side rail (+X, matching Hero 3/4!)
  for (let board = 0; board < 2; board++) {
    const offset = board * 0.044;
    const bx = rackHalfW - 0.04 - offset;
    const by = ly(rackTopY + 0.045);
    const bz = 0.94;
    const tiltZ = 0.42;
    pushBox(accentParts, 0.032, 0.28, 1.06, bx, by, bz, 0, 0, tiltZ, COLORS.tractionOrange);
    // Molded transverse traction teeth rows along outer face
    for (let r = 0; r < 8; r++) {
      const rz = bz - 0.42 + r * 0.12;
      pushBox(accentParts, 0.018, 0.22, 0.036, bx + 0.02, by + 0.008, rz, 0, 0, tiltZ, 0xd4560e);
    }
  }

  // Roof Cargo 2: 2 Vertical Expedition Jerrycans (Olive Green + Matte Dark Charcoal) strapped near front-right
  const jY = ly(rackBaseY + 0.22);
  // Olive Green Jerrycan
  pushBox(accentParts, 0.17, 0.42, 0.34, 0.32, jY, 0.1, 0, 0, 0, 0x455436);
  pushBox(accentParts, 0.055, 0.055, 0.24, 0.32, jY + 0.23, 0.1, 0, 0, 0, 0x354229); // Top handle
  pushBox(blackParts, 0.048, 0.05, 0.048, 0.32, jY + 0.23, -0.02); // Spout cap
  // Matte Dark Charcoal Jerrycan right beside it
  pushBox(accentParts, 0.17, 0.42, 0.34, 0.11, jY, 0.1, 0, 0, 0, 0x282b2c);
  pushBox(accentParts, 0.055, 0.055, 0.24, 0.11, jY + 0.23, 0.1, 0, 0, 0, 0x1e2021);
  pushBox(blackParts, 0.048, 0.05, 0.048, 0.11, jY + 0.23, -0.02);
  // Black tie-down strap wrapping both vertical jerrycans
  pushBox(blackParts, 0.42, 0.025, 0.045, 0.215, jY + 0.12, 0.1);

  // Roof Cargo 3: Tan Rolled Canvas Duffel/Gear Bag strapped near front-left + Folded Dark Roof Storage Pack
  const duffel = new THREE.CylinderGeometry(0.125, 0.125, 0.66, 12);
  duffel.rotateX(Math.PI / 2);
  duffel.scale(1.12, 0.86, 1.0);
  duffel.translate(-0.34, ly(rackBaseY + 0.12), 0.14);
  accentParts.push(normalizeForMerge(duffel, 0xa8926d));
  duffel.dispose();
  // Duffel tie-down straps
  pushBox(blackParts, 0.29, 0.21, 0.036, -0.34, ly(rackBaseY + 0.12), -0.02);
  pushBox(blackParts, 0.29, 0.21, 0.036, -0.34, ly(rackBaseY + 0.12), 0.3);

  // Rear folded dark canvas expedition pack / roof gear case
  pushBox(blackParts, 0.88, 0.15, 0.82, -0.16, ly(rackBaseY + 0.085), 1.46);
  // Small amber/yellow rear utility beacon/dry-bag accent on rear-right corner (visible in Rear 3/4)
  pushBox(accentParts, 0.16, 0.14, 0.22, 0.44, ly(rackBaseY + 0.1), 1.78, 0, 0, 0, 0xd4a22a);

  // Rear Steel Bumper + Twin Red D-Ring Shackles + Hitch Receiver + Exhaust Tailpipe
  pushBox(blackParts, bodyW + 0.08, 0.18, 0.2, 0, ly(0.76), zRear + 0.05);
  pushBox(blackParts, 0.15, 0.12, 0.14, 0, ly(0.69), zRear + 0.14); // Tow hitch receiver
  [-0.56, 0.56].forEach((rx) => {
    pushBox(blackParts, 0.045, 0.06, 0.08, rx, ly(0.76), zRear + 0.15);
    const sh = shackleGeo.clone();
    sh.rotateY(Math.PI / 2);
    sh.translate(rx, ly(0.72), zRear + 0.19);
    accentParts.push(normalizeForMerge(sh, COLORS.shackleRed));
    sh.dispose();
  });
  shackleGeo.dispose();

  // Rear Chrome Exhaust Tailpipe Tip (left rear)
  const exhaustTip = new THREE.CylinderGeometry(0.038, 0.038, 0.32, 10);
  exhaustTip.rotateX(Math.PI / 2);
  exhaustTip.translate(-0.56, ly(0.62), zRear - 0.04);
  chromeParts.push(normalizeForMerge(exhaustTip));
  exhaustTip.dispose();

  // Rear Vertical Tubular Steel Access Ladder (Left tailgate door, -X, matching Rear 3/4 View!)
  const ladderX = -0.48;
  const ladderZ = zRear + 0.055;
  [-0.145, 0.145].forEach((dx) => {
    pushTubeSegment(
      blackParts,
      new THREE.Vector3(ladderX + dx, ly(0.9), ladderZ),
      new THREE.Vector3(ladderX + dx, ly(yRoof + 0.04), ladderZ - 0.03),
      0.016
    );
    // Top hook bracket onto roof edge
    pushTubeSegment(
      blackParts,
      new THREE.Vector3(ladderX + dx, ly(yRoof + 0.04), ladderZ - 0.03),
      new THREE.Vector3(ladderX + dx, ly(yRoof + 0.04), ladderZ - 0.14),
      0.015
    );
  });
  for (let rung = 0; rung < 5; rung++) {
    const ry = ly(1.0 + rung * 0.21);
    pushTubeSegment(
      blackParts,
      new THREE.Vector3(ladderX - 0.145, ry, ladderZ - rung * 0.006),
      new THREE.Vector3(ladderX + 0.145, ry, ladderZ - rung * 0.006),
      0.014
    );
  }

  // Heavy Swing-Out Spare Tire Carrier Arm (Right side of Rear Bumper/Tailgate, +X)
  const spareLocalPos = new THREE.Vector3(0.32, ly(1.24), zRear + 0.25);
  pushTubeSegment(
    blackParts,
    new THREE.Vector3(0.84, ly(0.82), zRear + 0.1),
    new THREE.Vector3(0.32, ly(0.88), zRear + 0.14),
    0.032
  );
  pushTubeSegment(
    blackParts,
    new THREE.Vector3(0.32, ly(0.88), zRear + 0.14),
    new THREE.Vector3(0.32, ly(1.24), zRear + 0.12),
    0.034
  );
  pushBox(blackParts, 0.24, 0.24, 0.12, 0.32, ly(1.24), zRear + 0.08);

  // Illuminated Multi-Chamber Vertical Taillights (Recessed Bezel + Internal Chambers + Clear Outer Glass Lens)
  [-0.84, 0.84].forEach((tx) => {
    // Deep dark recessed taillight bezel surround
    pushBox(blackParts, 0.15, 0.37, 0.062, tx, ly(1.06), zRear - 0.004);
    // Upper chamber: Amber Turn Signal
    pushBox(accentParts, 0.105, 0.09, 0.034, tx, ly(1.175), zRear + 0.014, 0, 0, 0, 0xd97706);
    // Center chamber: Bright Red Brake / Tail Light
    pushBox(brakeEmissiveParts, 0.105, 0.125, 0.036, tx, ly(1.06), zRear + 0.015);
    // Lower chamber: Crisp White Reverse Light
    pushBox(reverseEmissiveParts, 0.105, 0.075, 0.034, tx, ly(0.955), zRear + 0.014);
    // Clear protective outer glass lens standing proud of recessed chambers
    pushBox(glassParts, 0.124, 0.34, 0.014, tx, ly(1.06), zRear + 0.036);
  });

  // ---------------------------------------------------------------------------
  // 9. Finalize Merged Body Shell Meshes (ONLY 10 static chassis meshes!)
  // ---------------------------------------------------------------------------
  function buildMergedMesh(parts, mat, name, castShadow = true, receiveShadow = true, renderOrder = 0) {
    const geo = mergeBucket(parts);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.renderOrder = renderOrder;
    disposables.push(geo);
    return mesh;
  }

  const bodyOliveMesh = buildMergedMesh(oliveParts, olivePaintMat, 'Body_OliveBand', true, true);
  const bodyCharcoalMesh = buildMergedMesh(charcoalParts, charcoalMat, 'Body_CharcoalUpper', true, true);
  const bodyBlackBedlinerMesh = buildMergedMesh(blackParts, bedlinerMat, 'Body_BlackBedliner', true, true);
  const bodyGlassMesh = buildMergedMesh(glassParts, glassMat, 'Body_TintedGlass', false, false, 2);
  const bodyFrontGlassMesh = buildMergedMesh(frontGlassParts, frontGlassMat, 'Body_FrontGlass', false, false, 2);
  const bodyChromeMetalMesh = buildMergedMesh(chromeParts, chromeMetalMat, 'Body_ChromeHardware', false, true);
  const bodyAccentPropsMesh = buildMergedMesh(accentParts, accentPropsMat, 'Body_ExpeditionProps', true, true);
  const emissiveHeadlightMesh = buildMergedMesh(headlightEmissiveParts, ledHaloMat, 'Lights_LEDHalos', false, false);
  const emissiveBrakeTailMesh = buildMergedMesh(brakeEmissiveParts, brakeTailMat, 'Lights_BrakeTail', false, false);
  const emissiveReverseLightMesh = buildMergedMesh(reverseEmissiveParts, reverseLightMat, 'Lights_Reverse', false, false);

  bodyGroup.add(
    bodyOliveMesh,
    bodyCharcoalMesh,
    bodyBlackBedlinerMesh,
    bodyGlassMesh,
    bodyFrontGlassMesh,
    bodyChromeMetalMesh,
    bodyAccentPropsMesh,
    emissiveHeadlightMesh,
    emissiveBrakeTailMesh,
    emissiveReverseLightMesh
  );

  // ---------------------------------------------------------------------------
  // 10. Tall Flexible CB Whip Antenna (1 DC, dynamic spring-damped vertex bend!)
  // ---------------------------------------------------------------------------
  const whipData = createWhipAntennaGeometry(1.34, 10);
  const whipAntennaMesh = new THREE.Mesh(whipData.geo, bedlinerMat);
  whipAntennaMesh.name = 'Bullbar_CBWhipAntenna';
  whipAntennaMesh.position.set(-0.38, ly(1.38), bullbarZ - 0.02);
  whipAntennaMesh.castShadow = !DEVICE.isMobile;
  bodyGroup.add(whipAntennaMesh);
  disposables.push(whipData.geo);

  // ---------------------------------------------------------------------------
  // 11. Hero 3D-Lugged Mud-Terrain Wheels (wheelMeshes[0..3] + Spare -> ONLY 2 InstancedMeshes!)
  // ---------------------------------------------------------------------------
  const wheelGeos = buildHeroWheelGeometries();
  disposables.push(wheelGeos.tireMergedGeo, wheelGeos.wheelMetalMergedGeo);

  // 5 instances total: 0=FL, 1=FR, 2=RL, 3=RR, 4=Rear Spare Wheel
  const tireInstancedMesh = new THREE.InstancedMesh(wheelGeos.tireMergedGeo, tireMat, 5);
  tireInstancedMesh.name = 'Wheels_MudTerrainTires_Instanced';
  tireInstancedMesh.castShadow = true;
  tireInstancedMesh.receiveShadow = true;
  tireInstancedMesh.frustumCulled = false;

  const wheelMetalInstancedMesh = new THREE.InstancedMesh(wheelGeos.wheelMetalMergedGeo, wheelMetalMat, 5);
  wheelMetalInstancedMesh.name = 'Wheels_BeadlockRims_Instanced';
  wheelMetalInstancedMesh.castShadow = true;
  wheelMetalInstancedMesh.receiveShadow = true;
  wheelMetalInstancedMesh.frustumCulled = false;

  scene.add(tireInstancedMesh, wheelMetalInstancedMesh);

  // Clean 2-node wheel hierarchy per corner (wheelMeshes[i] = non-spinning wheelPivot[i] -> wheelSpinNodes[i])
  const wheelMeshes = [];
  const wheelPivots = [];
  const wheelSpinNodes = [];
  const wheelLabels = ['FL', 'FR', 'RL', 'RR'];
  wheelPositions.forEach((wp, idx) => {
    const pivot = new THREE.Group();
    pivot.name = `WheelPivot_${wheelLabels[idx]}`;
    pivot.userData = { side: wp.side, isFront: wp.isFront };
    const spinNode = new THREE.Group();
    spinNode.name = `WheelSpin_${wheelLabels[idx]}`;
    pivot.add(spinNode);
    scene.add(pivot);
    wheelPivots.push(pivot);
    wheelSpinNodes.push(spinNode);
    wheelMeshes.push(pivot);
  });

  // Reusable transform node for the Rear Swing-Out Spare Wheel (deep-dish face pointing +Z rearward)
  const spareWheelTransform = new THREE.Object3D();
  spareWheelTransform.position.copy(spareLocalPos);
  spareWheelTransform.rotation.set(0, -Math.PI / 2, 0);
  spareWheelTransform.scale.setScalar(0.94);
  chassisGroup.add(spareWheelTransform);

  // ---------------------------------------------------------------------------
  // 12. Full Mechanical Solid-Axle Undercarriage (ONLY 5 InstancedMeshes -> 20 Total Vehicle DCs!)
  //     - solidAxleInstancedMesh (count 2: Front & Rear cast-iron solid axles + offset pumpkins)
  //     - coilInstancedMesh (count 4: Live helical coil springs)
  //     - suspensionTubeInstancedMesh (count 16:
  //         0..3:  4 Fixed-length Red upper telescopic shock damper bodies
  //         4..7:  4 Fixed-length Chrome lower telescopic shock piston rods
  //         8:     Front steering Tie-Rod (connects left & right steering knuckles!)
  //         9:     Front steering Drag Link (frame steering box -> right front knuckle!)
  //         10..13: 4 Lower Radius / Trailing Arms (frame brackets -> front & rear axles!)
  //         14..15: 2 Lateral Panhard (Track) Bars (frame rails -> front & rear axles!))
  //     - driveshaftInstancedMesh (count 2: Spinning front & rear U-joint driveshafts)
  //     - caliperInstancedMesh (count 4: Red brake calipers; front pair steers with knuckles!)
  // ---------------------------------------------------------------------------
  const liveSuspensionGroup = new THREE.Group();
  liveSuspensionGroup.name = 'LiveUndercarriage';
  scene.add(liveSuspensionGroup);

  const solidAxleGeo = buildSolidAxleGeometry();
  const coilGeo = createHelicalCoilGeometry();
  const unitTubeGeo = new THREE.CylinderGeometry(1, 1, 1, 10);
  unitTubeGeo.translate(0, 0.5, 0);
  const driveshaftUnitGeo = buildDriveshaftUnitGeometry();
  const caliperGeo = new THREE.BoxGeometry(0.062, 0.132, 0.096);
  disposables.push(solidAxleGeo, coilGeo, unitTubeGeo, driveshaftUnitGeo, caliperGeo);

  const solidAxleInstancedMesh = new THREE.InstancedMesh(solidAxleGeo, solidAxleMat, 2);
  solidAxleInstancedMesh.name = 'Undercarriage_SolidAxles';
  solidAxleInstancedMesh.castShadow = true;
  solidAxleInstancedMesh.receiveShadow = true;
  solidAxleInstancedMesh.frustumCulled = false;

  const coilInstancedMesh = new THREE.InstancedMesh(coilGeo, coilSpringMat, 4);
  coilInstancedMesh.name = 'Undercarriage_CoilSprings';
  coilInstancedMesh.castShadow = !DEVICE.isMobile;
  coilInstancedMesh.frustumCulled = false;

  const suspensionTubeInstancedMesh = new THREE.InstancedMesh(unitTubeGeo, suspensionTubeMat, 16);
  suspensionTubeInstancedMesh.name = 'Undercarriage_ShocksArmsPanhardsSteering';
  suspensionTubeInstancedMesh.frustumCulled = false;
  const colShockRed = new THREE.Color(COLORS.caliperRed);
  const colShockRod = new THREE.Color(0xdbe2e8);
  const colTieRod = new THREE.Color(0x464d52);
  const colDragLink = new THREE.Color(0x525a60);
  const colRadiusArm = new THREE.Color(0x272b2d);
  const colPanhard = new THREE.Color(0x3a4044);
  for (let i = 0; i < 4; i++) {
    suspensionTubeInstancedMesh.setColorAt(i, colShockRed);
    suspensionTubeInstancedMesh.setColorAt(i + 4, colShockRod);
    suspensionTubeInstancedMesh.setColorAt(i + 10, colRadiusArm);
  }
  suspensionTubeInstancedMesh.setColorAt(8, colTieRod);
  suspensionTubeInstancedMesh.setColorAt(9, colDragLink);
  suspensionTubeInstancedMesh.setColorAt(14, colPanhard);
  suspensionTubeInstancedMesh.setColorAt(15, colPanhard);
  if (suspensionTubeInstancedMesh.instanceColor) {
    suspensionTubeInstancedMesh.instanceColor.needsUpdate = true;
  }

  const driveshaftInstancedMesh = new THREE.InstancedMesh(driveshaftUnitGeo, solidAxleMat, 2);
  driveshaftInstancedMesh.name = 'Undercarriage_SpinningDriveshafts';
  driveshaftInstancedMesh.frustumCulled = false;

  const caliperInstancedMesh = new THREE.InstancedMesh(caliperGeo, caliperMat, 4);
  caliperInstancedMesh.name = 'Undercarriage_BrakeCalipers';
  caliperInstancedMesh.frustumCulled = false;

  liveSuspensionGroup.add(
    solidAxleInstancedMesh,
    coilInstancedMesh,
    suspensionTubeInstancedMesh,
    driveshaftInstancedMesh,
    caliperInstancedMesh
  );

  // Invisible axle transform nodes so spring/shock/arm/panhard/driveshaft anchors follow exact live axle articulation
  const frontAxleNode = new THREE.Object3D();
  const rearAxleNode = new THREE.Object3D();

  const cornerMountSpecs = [
    { axleNode: frontAxleNode, x: -0.5, shockX: -0.42, z: VEHICLE_SPEC.frontAxleZ, shockZOff: 0.09, calSide: -1, isFront: true },
    { axleNode: frontAxleNode, x: 0.5, shockX: 0.42, z: VEHICLE_SPEC.frontAxleZ, shockZOff: 0.09, calSide: 1, isFront: true },
    { axleNode: rearAxleNode, x: -0.5, shockX: -0.42, z: VEHICLE_SPEC.rearAxleZ, shockZOff: -0.09, calSide: -1, isFront: false },
    { axleNode: rearAxleNode, x: 0.5, shockX: 0.42, z: VEHICLE_SPEC.rearAxleZ, shockZOff: -0.09, calSide: 1, isFront: false },
  ];

  const liveSuspensionCorners = cornerMountSpecs.map((spec) => ({
    axleNode: spec.axleNode,
    isFront: spec.isFront,
    calSide: spec.calSide,
    chassisCoilLocal: new THREE.Vector3(spec.x, ly(0.84), spec.z),
    axleCoilLocal: new THREE.Vector3(spec.x, 0.06, 0),
    chassisShockLocal: new THREE.Vector3(spec.shockX, ly(0.88), spec.z + spec.shockZOff),
    axleShockLocal: new THREE.Vector3(spec.shockX, 0.02, spec.shockZOff * 0.7),
    // Front caliper is in knuckle-local frame (hub origin); rear caliper is in rearAxleNode frame
    caliperKnuckleLocal: new THREE.Vector3(-spec.calSide * 0.115, 0.055, -0.115),
    caliperAxleLocal: new THREE.Vector3(spec.calSide * (VEHICLE_SPEC.halfTrack - 0.115), 0.055, -0.115),
  }));

  // 4 Lower Radius / Trailing Arms (chassis frame brackets -> front & rear axle lower brackets)
  const radiusArmMounts = [
    {
      axleNode: frontAxleNode,
      chassisLocal: new THREE.Vector3(-0.42, ly(0.57), -0.56),
      axleLocal: new THREE.Vector3(-0.48, -0.04, 0.03),
    },
    {
      axleNode: frontAxleNode,
      chassisLocal: new THREE.Vector3(0.42, ly(0.57), -0.56),
      axleLocal: new THREE.Vector3(0.48, -0.04, 0.03),
    },
    {
      axleNode: rearAxleNode,
      chassisLocal: new THREE.Vector3(-0.42, ly(0.57), 0.56),
      axleLocal: new THREE.Vector3(-0.48, -0.04, -0.03),
    },
    {
      axleNode: rearAxleNode,
      chassisLocal: new THREE.Vector3(0.42, ly(0.57), 0.56),
      axleLocal: new THREE.Vector3(0.48, -0.04, -0.03),
    },
  ];

  // 2 Lateral Panhard (Track) Bars locating front & rear solid axles laterally
  const panhardMounts = [
    {
      axleNode: frontAxleNode,
      chassisLocal: new THREE.Vector3(-0.44, ly(0.62), VEHICLE_SPEC.frontAxleZ - 0.08),
      axleLocal: new THREE.Vector3(0.44, 0.04, -0.08),
    },
    {
      axleNode: rearAxleNode,
      chassisLocal: new THREE.Vector3(0.44, ly(0.62), VEHICLE_SPEC.rearAxleZ + 0.08),
      axleLocal: new THREE.Vector3(-0.44, 0.04, 0.08),
    },
  ];

  // Driveshaft & Steering Linkage Mounts
  const tCaseFrontLocal = new THREE.Vector3(0.06, ly(0.59), -0.18);
  const tCaseRearLocal = new THREE.Vector3(-0.04, ly(0.59), 0.18);
  const frontDiffLocal = new THREE.Vector3(0.18, 0.015, 0.15);
  const rearDiffLocal = new THREE.Vector3(-0.18, 0.015, -0.15);
  // Steering arm offsets in Front Left / Front Right knuckle-local space (moves live with Ackermann steering!)
  const flTieRodKnuckleLocal = new THREE.Vector3(0.16, -0.055, -0.13);
  const frTieRodKnuckleLocal = new THREE.Vector3(-0.16, -0.055, -0.13);
  const frDragLinkKnuckleLocal = new THREE.Vector3(-0.15, -0.02, -0.16);
  const chassisPitmanArmLocal = new THREE.Vector3(-0.42, ly(0.61), VEHICLE_SPEC.frontAxleZ - 0.2);

  // ---------------------------------------------------------------------------
  // 13. Soft Ground Contact Shadow Plane + 4 Per-Wheel Grounded Contact AO Patches (2 DCs -> 21 total < 26)
  // ---------------------------------------------------------------------------
  const shadowPlaneGeo = new THREE.PlaneGeometry(2.85, 5.35);
  shadowPlaneGeo.rotateX(-Math.PI / 2);
  const shadowPlaneMat = new THREE.MeshBasicMaterial({
    map: textures.contactShadow,
    transparent: true,
    opacity: 0.56,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const contactShadowMesh = new THREE.Mesh(shadowPlaneGeo, shadowPlaneMat);
  contactShadowMesh.name = 'Vehicle_ContactShadow';
  contactShadowMesh.position.y = 0.018;
  contactShadowMesh.renderOrder = 1;
  scene.add(contactShadowMesh);
  disposables.push(shadowPlaneGeo, shadowPlaneMat);

  const wheelShadowGeo = new THREE.PlaneGeometry(0.68, 0.94);
  wheelShadowGeo.rotateX(-Math.PI / 2);
  const wheelShadowMat = new THREE.MeshBasicMaterial({
    map: textures.contactShadow,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const wheelContactShadowMesh = new THREE.InstancedMesh(wheelShadowGeo, wheelShadowMat, 4);
  wheelContactShadowMesh.name = 'Vehicle_WheelContactPatches';
  wheelContactShadowMesh.renderOrder = 2;
  wheelContactShadowMesh.frustumCulled = false;
  scene.add(wheelContactShadowMesh);
  disposables.push(wheelShadowGeo, wheelShadowMat);

  // ---------------------------------------------------------------------------
  // 14. CANNON.RaycastVehicle Physics (100% PRESERVED PHASE 1-4 DIMENSIONS & TUNING)
  // ---------------------------------------------------------------------------
  const chassisBody = new CANNON.Body({
    mass: VEHICLE_SPEC.massKg,
    material: physics.chassisMaterial,
    linearDamping: VEHICLE_SPEC.linearDamping,
    angularDamping: VEHICLE_SPEC.angularDamping,
  });

  // Lowered CoM compound chassis shapes for realistic 1850 kg off-road roll, squat & dive stability
  chassisBody.addShape(
    new CANNON.Box(new CANNON.Vec3(0.76, 0.22, 2.02)),
    new CANNON.Vec3(0, ly(0.98), 0.0)
  );
  chassisBody.addShape(
    new CANNON.Box(new CANNON.Vec3(0.78, 0.28, 1.28)),
    new CANNON.Vec3(0, ly(1.64), 0.56)
  );

  const spawn = VEHICLE_SPEC.spawnPosition;
  chassisBody.position.set(spawn.x, spawn.y, spawn.z);

  const raycastVehicle = new CANNON.RaycastVehicle({
    chassisBody,
    indexRightAxis: 0,
    indexUpAxis: 1,
    indexForwardAxis: 2,
  });

  const baseWheelOptions = {
    radius: VEHICLE_SPEC.tireOuterRadius, // 0.48m
    directionLocal: new CANNON.Vec3(0, -1, 0),
    axleLocal: new CANNON.Vec3(-1, 0, 0),
    suspensionRestLength: SUSPENSION_SPEC.suspensionRestLength, // 0.54m
    maxSuspensionTravel: SUSPENSION_SPEC.maxSuspensionTravel, // 0.185m (hard safe bump-stop 0.355m)
    suspensionStiffness: SUSPENSION_SPEC.primaryStiffness, // 24.5 supple primary spring
    dampingCompression: SUSPENSION_SPEC.dampingCompression, // 3.2
    dampingRelaxation: SUSPENSION_SPEC.dampingRelaxation, // 5.2
    rollInfluence: SUSPENSION_SPEC.rollInfluence, // 0.19
    maxSuspensionForce: SUSPENSION_SPEC.maxSuspensionForce,
    frictionSlip: 1.85,
    customSlidingRotationalSpeed: SUSPENSION_SPEC.customSlidingRotationalSpeed,
    useCustomSlidingRotationalSpeed: SUSPENSION_SPEC.useCustomSlidingRotationalSpeed,
    chassisConnectionPointLocal: new CANNON.Vec3(),
  };

  // Register wheels in strict order: 0: FL, 1: FR, 2: RL, 3: RR
  wheelPositions.forEach((wp) => {
    raycastVehicle.addWheel({
      ...baseWheelOptions,
      chassisConnectionPointLocal: new CANNON.Vec3(
        wp.x,
        SUSPENSION_SPEC.connectionPointLocalY,
        wp.z
      ),
    });
  });

  raycastVehicle.addToWorld(physics.world);

  // Local anchor coordinates for snorkel intake, rear exhaust tip, front bumper, and winch fairlead
  const snorkelIntakeLocal = new THREE.Vector3(snorkelTopX, ly(yRoof + 0.14), aTopZ - 0.14);
  const exhaustTipLocal = new THREE.Vector3(-0.56, ly(0.62), zRear + 0.12);
  const frontBumperLocal = new THREE.Vector3(0, ly(0.9), bullbarZ - 0.12);
  const winchOriginLocal = new THREE.Vector3(0, ly(0.91), bullbarZ - 0.13);

  // ---------------------------------------------------------------------------
  // 15. Runtime State, Ackermann Steering, Torque-Driven Spin & Progressive Suspension State
  // ---------------------------------------------------------------------------
  let currentSteerAngle = 0;
  let steerAngleFL = 0;
  let steerAngleFR = 0;
  let lightsEnabled = false;
  let lastSpeedKmh = 0;
  let lastSignedForwardMs = 0;
  let prevForwardMs = 0;
  let prevLateralMs = 0;
  let lastAvgWheelY = VEHICLE_SPEC.hubY;
  let mudFactor = 0;
  let wetnessFactor = 0;
  const smoothSinkOffsets = [0, 0, 0, 0];

  // Independent visual wheel spin angles integrated directly from drivetrain wheelOmega[i]
  const wheelSpinAngle = [0, 0, 0, 0];
  let frontShaftAngle = 0;
  let rearShaftAngle = 0;

  // Per-wheel smoothed sidewall squat/bulge & bump-stop velocity tracking
  const smoothWheelSquat = [0, 0, 0, 0];
  const smoothWheelBulge = [0, 0, 0, 0];
  const prevSuspensionLen = [
    SUSPENSION_SPEC.suspensionRestLength,
    SUSPENSION_SPEC.suspensionRestLength,
    SUSPENSION_SPEC.suspensionRestLength,
    SUSPENSION_SPEC.suspensionRestLength,
  ];
  let lastBumpStopAudioSec = -10;
  let frontAxleTiltDeg = 0;
  let rearAxleTiltDeg = 0;

  // Flexible CB Whip Antenna spring-damper state
  let whipBendZ = 0;
  let whipVelZ = 0;
  let whipBendX = 0;
  let whipVelX = 0;

  // Phase 4 Survival, Impact Durability & Attitude State
  let fuel = SURVIVAL_SPEC.fuelMax;
  let durability = SURVIVAL_SPEC.durabilityMax;
  let steeringPullSign = 1;
  let lastImpactTimeSec = -10;
  let survivalClockSec = 0;
  let serviceActive = false;
  let serviceCheckpointName = '';
  let pitchDeg = 0;
  let rollDeg = 0;
  let glbOverrideMesh = null;

  const survivalState = {
    fuel,
    durability,
    outOfFuel: false,
    damageTier: 'OK',
    serviceActive: false,
    serviceCheckpointName: '',
    clearHydrolock: false,
    pitchDeg: 0,
    rollDeg: 0,
  };

  let isCockpitView = false;
  let wiperPhase = 0;
  let wiperAngleRad = 0;

  function updateWiperTransforms(angleRad) {
    for (let i = 0; i < 2; i++) {
      _vec3A.set(wiperPivotXs[i], wiperPivotY, wiperPivotZ);
      // Tilt wiper pivot into exact 32° windshield plane (rotateX(aRad)) then sweep around plane normal (rotateZ)
      _quatA.setFromAxisAngle(_vec3B.set(1, 0, 0), aRad);
      _quatB.setFromAxisAngle(_vec3C.set(0, 0, 1), angleRad + 0.04);
      _quatA.multiply(_quatB);
      _mat4A.compose(_vec3A, _quatA, _scaleVec.set(1, 1, 1));
      wipersInstancedMesh.setMatrixAt(i, _mat4A);
    }
    wipersInstancedMesh.instanceMatrix.needsUpdate = true;
  }
  updateWiperTransforms(0);

  function setCockpitView(active) {
    isCockpitView = Boolean(active);
    cockpit.setCockpitView(isCockpitView);
    frontGlassMat.opacity = isCockpitView ? 0.12 : 0.56;
    frontGlassMat.roughness = isCockpitView ? 0.03 : 0.04;
    frontGlassMat.needsUpdate = true;
  }

  function setGraphicsTier(tier) {
    graphicsTier = String(tier || 'AUTO').toUpperCase();
    const isLow = graphicsTier === 'LOW';
    if (!glbOverrideMesh) {
      cockpit.setGraphicsTier(graphicsTier);
    }
    caliperInstancedMesh.visible = !isLow;
    driveshaftInstancedMesh.visible = !isLow;
    whipAntennaMesh.castShadow = !isLow && !DEVICE.isMobile;
    coilInstancedMesh.castShadow = !isLow && !DEVICE.isMobile;
  }
  setGraphicsTier(graphicsTier);

  function setBodyColor(hex) {
    oliveCleanColor.set(hex);
    olivePaintMat.color.copy(oliveCleanColor).lerp(_mudBrown, mudFactor * 0.24);
  }

  function onChassisCollide(event) {
    if (!event?.contact) return;
    const impactSpeed = Math.abs(event.contact.getImpactVelocityAlongNormal());
    if (impactSpeed <= SURVIVAL_SPEC.impactSpeedThresholdMs) return;
    if (survivalClockSec - lastImpactTimeSec < SURVIVAL_SPEC.impactCooldownSec) return;

    lastImpactTimeSec = survivalClockSec;
    const excess = impactSpeed - SURVIVAL_SPEC.impactSpeedThresholdMs;
    const damage = Math.min(48, excess * SURVIVAL_SPEC.impactDamageScale);
    const wasHealthy = durability >= SURVIVAL_SPEC.damagedThreshold;
    durability = Math.max(0, durability - damage);

    if (wasHealthy && durability < SURVIVAL_SPEC.damagedThreshold) {
      steeringPullSign = event.contact.ri?.x >= 0 ? 1 : -1;
    }

    const intensity = Math.min(1, Math.max(0.22, excess / 9.0));
    onImpactCallback?.(intensity, impactSpeed);
  }
  chassisBody.addEventListener('collide', onChassisCollide);

  const wheelTelemetry = wheelLabels.map((label) => ({
    label,
    isInContact: true,
    compressionPct: 0,
    travelCm: 0,
    torqueNm: 0,
    rpm: 0,
    omegaRadS: 0,
    slipPct: 0,
    slipSpeedMs: 0,
    loadKn: 0,
    hitY: 0,
    visualGroundY: 0,
    groundSyncDeltaMm: 0,
    hubY: VEHICLE_SPEC.hubY,
    suspensionLength: SUSPENSION_SPEC.suspensionRestLength,
  }));
  let maxGroundSyncDeltaMm = 0;
  let lastStaticHoldActive = false;

  function chassisLocalToWorld(localPt, target) {
    _quatA.set(
      chassisBody.quaternion.x,
      chassisBody.quaternion.y,
      chassisBody.quaternion.z,
      chassisBody.quaternion.w
    );
    target.copy(localPt).applyQuaternion(_quatA);
    target.x += chassisBody.position.x;
    target.y += chassisBody.position.y;
    target.z += chassisBody.position.z;
    return target;
  }

  function getSnorkelIntakeWorld(target = new THREE.Vector3()) {
    return chassisLocalToWorld(snorkelIntakeLocal, target);
  }

  function getExhaustWorld(target = new THREE.Vector3()) {
    return chassisLocalToWorld(exhaustTipLocal, target);
  }

  function getFrontBumperWorld(target = new THREE.Vector3()) {
    return chassisLocalToWorld(frontBumperLocal, target);
  }

  function getWinchOriginWorld(target = new THREE.Vector3()) {
    return chassisLocalToWorld(winchOriginLocal, target);
  }

  function getWheelWorldPos(idx, target = new THREE.Vector3()) {
    const wm = wheelMeshes[idx];
    return wm ? target.copy(wm.position) : target.set(0, 0, 0);
  }

  let headlightShadowsAllowed = false;

  function setLights(enabled) {
    lightsEnabled = Boolean(enabled);
    // Keep daytime DRL below 1.05 HDR bloom threshold; push ON headlights cleanly into HDR bloom
    ledHaloMat.emissiveIntensity = lightsEnabled ? 3.8 : 0.62;
    const beamIntensity = lightsEnabled ? 34 : 0;
    const floodIntensity = lightsEnabled ? 28 : 0;
    for (let i = 0; i < spotLights.length; i++) {
      spotLights[i].intensity = i === 2 ? floodIntensity : beamIntensity;
    }
    roofFloodSpot.castShadow = lightsEnabled && headlightShadowsAllowed;
  }

  function setHeadlightShadowEnabled(enabled) {
    headlightShadowsAllowed = Boolean(enabled);
    roofFloodSpot.castShadow = lightsEnabled && headlightShadowsAllowed;
  }

  function resetUpright(terrain = null) {
    const inBounds =
      Math.abs(chassisBody.position.x) < 110 && Math.abs(chassisBody.position.z) < 110;
    const rx = inBounds ? chassisBody.position.x : spawn.x;
    const rz = inBounds ? chassisBody.position.z : spawn.z;

    _quatA.set(
      chassisBody.quaternion.x,
      chassisBody.quaternion.y,
      chassisBody.quaternion.z,
      chassisBody.quaternion.w
    );
    _vec3A.set(0, 0, -1).applyQuaternion(_quatA);
    const yaw = Math.atan2(-_vec3A.x, -_vec3A.z);

    const groundY = terrain ? terrain.getTerrainHeight(rx, rz) : 0;
    const safeY = Math.max(groundY + 1.05, chassisBody.position.y + 0.45);
    chassisBody.position.set(rx, safeY, rz);
    chassisBody.velocity.set(0, 0, 0);
    chassisBody.angularVelocity.set(0, 0, 0);
    chassisBody.quaternion.setFromEuler(0, yaw, 0);
    currentSteerAngle = 0;
    steerAngleFL = 0;
    steerAngleFR = 0;
    raycastVehicle.setSteeringValue(0, 0);
    raycastVehicle.setSteeringValue(0, 1);
  }

  function recoverToCheckpoint(x, groundY, z, yaw = 0) {
    chassisBody.position.set(x, groundY + VEHICLE_SPEC.bodySillY + 0.08, z);
    chassisBody.velocity.set(0, 0, 0);
    chassisBody.angularVelocity.set(0, 0, 0);
    chassisBody.quaternion.setFromEuler(0, yaw, 0);
    currentSteerAngle = 0;
    steerAngleFL = 0;
    steerAngleFR = 0;
    raycastVehicle.setSteeringValue(0, 0);
    raycastVehicle.setSteeringValue(0, 1);
    mudFactor *= 0.4;
    wetnessFactor *= 0.4;
  }

  function resetRunState(terrain = null) {
    const gy = terrain ? terrain.getTerrainHeight(spawn.x, spawn.z) : 0;
    recoverToCheckpoint(spawn.x, gy, spawn.z, VEHICLE_SPEC.spawnYaw || 0);
    mudFactor = 0;
    wetnessFactor = 0;
    whipBendX = 0;
    whipBendZ = 0;
    whipVelX = 0;
    whipVelZ = 0;
    refuelAndRepair(SURVIVAL_SPEC.fuelMax, SURVIVAL_SPEC.durabilityMax);
  }

  function refuelAndRepair(
    targetFuel = SURVIVAL_SPEC.fuelMax,
    targetDurability = SURVIVAL_SPEC.durabilityMax
  ) {
    fuel = Math.min(SURVIVAL_SPEC.fuelMax, Math.max(fuel, targetFuel));
    durability = Math.min(SURVIVAL_SPEC.durabilityMax, Math.max(durability, targetDurability));
    survivalState.fuel = fuel;
    survivalState.durability = durability;
    survivalState.outOfFuel = fuel <= 0.01;
    survivalState.damageTier =
      durability < SURVIVAL_SPEC.criticalThreshold
        ? 'LIMP'
        : durability < SURVIVAL_SPEC.damagedThreshold
          ? 'DAMAGED'
          : 'OK';
  }

  function updateSolidAxleNode(axleNode, leftHubPos, rightHubPos, chassisUp) {
    axleNode.position.addVectors(leftHubPos, rightHubPos).multiplyScalar(0.5);
    _vec3C.subVectors(rightHubPos, leftHubPos).normalize(); // +X left -> right
    _vec3D.crossVectors(_vec3C, chassisUp).normalize(); // +Z rearward
    _vec3E.crossVectors(_vec3D, _vec3C).normalize(); // +Y orthonormal up
    _mat4A.makeBasis(_vec3C, _vec3E, _vec3D);
    axleNode.quaternion.setFromRotationMatrix(_mat4A);
    axleNode.updateMatrixWorld();
  }

  function composeSpanMatrix(targetMat, startWorld, endWorld, radiusX, radiusZ, fixedLen = null) {
    _vec3F.subVectors(endWorld, startWorld);
    const len = Math.max(0.04, _vec3F.length());
    _vec3F.multiplyScalar(1 / len);
    _quatB.setFromUnitVectors(_unitY, _vec3F);
    _scaleVec.set(radiusX, fixedLen !== null ? fixedLen : len, radiusZ);
    targetMat.compose(startWorld, _quatB, _scaleVec);
  }

  /**
   * Composes a world transform spanning startWorld -> endWorld while rotating around its own
   * local longitudinal shaft axis (+Y) by spinAngleRad (used for live spinning driveshafts!).
   */
  function composeSpinningSpanMatrix(targetMat, startWorld, endWorld, spinAngleRad) {
    _vec3F.subVectors(endWorld, startWorld);
    const len = Math.max(0.08, _vec3F.length());
    _vec3F.multiplyScalar(1 / len);
    _quatB.setFromUnitVectors(_unitY, _vec3F);
    _quatC.setFromAxisAngle(_unitY, spinAngleRad);
    _quatB.multiply(_quatC);
    _scaleVec.set(1, len, 1);
    targetMat.compose(startWorld, _quatB, _scaleVec);
  }

  function updateWhipAntenna(dt) {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    chassisBody.quaternion.vmult(_cLocalForward, _cForward);
    chassisBody.quaternion.vmult(_cLocalRight, _cRight);
    const fwdMs = chassisBody.velocity.dot(_cForward);
    const latMs = chassisBody.velocity.dot(_cRight);

    const accelFwd = THREE.MathUtils.clamp((fwdMs - prevForwardMs) / safeDt, -18, 18);
    const accelLat = THREE.MathUtils.clamp((latMs - prevLateralMs) / safeDt, -18, 18);
    prevForwardMs = fwdMs;
    prevLateralMs = latMs;

    // Aerodynamic drag + acceleration inertia + lateral chassis roll bend the whip naturally
    const targetBendZ = THREE.MathUtils.clamp(
      fwdMs * 0.018 + accelFwd * 0.022 - pitchDeg * 0.004,
      -0.42,
      0.52
    );
    const targetBendX = THREE.MathUtils.clamp(
      -accelLat * 0.02 + rollDeg * 0.009,
      -0.45,
      0.45
    );

    const stiffness = 36;
    const damping = 5.4;
    whipVelZ += ((targetBendZ - whipBendZ) * stiffness - whipVelZ * damping) * safeDt;
    whipBendZ += whipVelZ * safeDt;
    whipVelX += ((targetBendX - whipBendX) * stiffness - whipVelX * damping) * safeDt;
    whipBendX += whipVelX * safeDt;

    const posAttr = whipData.geo.attributes.position;
    const rest = whipData.restPositions;
    const invH = 1 / whipData.height;

    for (let i = 0; i < posAttr.count; i++) {
      const rx = rest[i * 3];
      const ry = rest[i * 3 + 1];
      const rz = rest[i * 3 + 2];
      const t = Math.max(0, ry * invH);
      const t2 = t * t;
      // Preserve approximate whip length with gentle arc drop as tip bends
      const bendMagSq = whipBendX * whipBendX + whipBendZ * whipBendZ;
      const dropY = 0.28 * bendMagSq * t2 * t;
      posAttr.setXYZ(i, rx + whipBendX * t2, ry - dropY, rz + whipBendZ * t2);
    }
    posAttr.needsUpdate = true;
  }

  /**
   * Fixed-60Hz Fuel Burn, Checkpoint Service (Refuel & Repair) & Pitch/Roll Attitude Extraction
   */
  function updateSurvival(fixedDt, inputState, waterState = null, checkpoints = []) {
    survivalClockSec += fixedDt;
    const hydrolocked = Boolean(waterState?.hydrolocked);

    if (!hydrolocked && fuel > 0) {
      const modeMult = SURVIVAL_SPEC.fuelModeMultipliers[inputState.transferCase] ?? 1.15;
      const throttleLoad = Math.max(inputState.throttle || 0, (inputState.brake || 0) * 0.35);
      const burnPerSec =
        SURVIVAL_SPEC.fuelIdleBurnPerSec +
        throttleLoad * SURVIVAL_SPEC.fuelBaseThrottleBurnPerSec * modeMult;
      fuel = Math.max(0, fuel - burnPerSec * fixedDt);
    }

    let insideCp = null;
    if (checkpoints && checkpoints.length > 0) {
      const cx = chassisBody.position.x;
      const cz = chassisBody.position.z;
      for (let i = 0; i < checkpoints.length; i++) {
        const cp = checkpoints[i];
        const dist = Math.hypot(cx - cp.x, cz - cp.z);
        if (dist <= cp.triggerRadius) {
          insideCp = cp;
          break;
        }
      }
    }

    let clearHydrolock = false;
    const needsService =
      fuel < SURVIVAL_SPEC.fuelMax - 0.05 ||
      durability < SURVIVAL_SPEC.durabilityMax - 0.05 ||
      hydrolocked;

    if (insideCp && lastSpeedKmh < SURVIVAL_SPEC.serviceMaxSpeedKmh && needsService) {
      serviceActive = true;
      serviceCheckpointName = insideCp.name;
      const rate = SURVIVAL_SPEC.serviceRatePerSec * fixedDt;
      fuel = Math.min(SURVIVAL_SPEC.fuelMax, fuel + rate);
      durability = Math.min(SURVIVAL_SPEC.durabilityMax, durability + rate);
      if (hydrolocked) clearHydrolock = true;
    } else {
      serviceActive = false;
      serviceCheckpointName = insideCp ? insideCp.name : '';
    }

    // Gimbal-free Pitch & Roll degrees
    _quatA.set(
      chassisBody.quaternion.x,
      chassisBody.quaternion.y,
      chassisBody.quaternion.z,
      chassisBody.quaternion.w
    );
    _vec3A.set(0, 0, -1).applyQuaternion(_quatA);
    _vec3B.set(1, 0, 0).applyQuaternion(_quatA);
    _vec3C.set(0, 1, 0).applyQuaternion(_quatA);

    const clampedFwdY = Math.min(1, Math.max(-1, _vec3A.y));
    pitchDeg = Math.asin(clampedFwdY) * (180 / Math.PI);
    rollDeg = Math.atan2(-_vec3B.y, _vec3C.y) * (180 / Math.PI);

    survivalState.fuel = fuel;
    survivalState.durability = durability;
    survivalState.outOfFuel = fuel <= 0.01;
    survivalState.damageTier =
      durability < SURVIVAL_SPEC.criticalThreshold
        ? 'LIMP'
        : durability < SURVIVAL_SPEC.damagedThreshold
          ? 'DAMAGED'
          : 'OK';
    survivalState.serviceActive = serviceActive;
    survivalState.serviceCheckpointName = serviceCheckpointName;
    survivalState.clearHydrolock = clearHydrolock;
    survivalState.pitchDeg = pitchDeg;
    survivalState.rollDeg = rollDeg;

    return survivalState;
  }

  /**
   * Fixed-60Hz Ackermann Steering, Progressive Dual-Rate Suspension, Bump-Stop Audio,
   * Ledge-Climbing Filter, Torque-Driven Spin Integration & Bounds Update
   */
  function updatePhysics(fixedDt, inputState, drivetrainTelemetry) {
    const maxSteerFactor = drivetrainTelemetry?.maxSteerMultiplier ?? 1.0;
    const steerRateFactor = drivetrainTelemetry?.steerRateMultiplier ?? 1.0;

    let alignmentPull = 0;
    if (durability < SURVIVAL_SPEC.damagedThreshold && lastSpeedKmh > 1.5) {
      const severity = durability < SURVIVAL_SPEC.criticalThreshold ? 1.45 : 1.0;
      alignmentPull = SURVIVAL_SPEC.damagedSteerPullRad * severity * steeringPullSign;
    }

    const rawTargetSteer =
      inputState.steer * VEHICLE_SPEC.maxSteerAngleRad * maxSteerFactor + alignmentPull;
    const targetSteer = Math.min(
      VEHICLE_SPEC.maxSteerAngleRad,
      Math.max(-VEHICLE_SPEC.maxSteerAngleRad, rawTargetSteer)
    );
    const baseRate =
      Math.abs(inputState.steer) > 0.01 ? VEHICLE_SPEC.steerRate : VEHICLE_SPEC.steerReturnRate;
    const rate = baseRate * steerRateFactor;

    currentSteerAngle += (targetSteer - currentSteerAngle) * Math.min(1, rate * fixedDt);

    // Ackermann Steering Geometry (wheelbase L = 2.76m, track T = 1.66m):
    // Inside front wheel turns noticeably sharper than outside front wheel!
    const absSteer = Math.abs(currentSteerAngle);
    if (absSteer > 0.0005) {
      const L = VEHICLE_SPEC.wheelbase;
      const halfT = VEHICLE_SPEC.halfTrack;
      const turnRadius = L / Math.tan(absSteer);
      const innerAngle = Math.atan(L / Math.max(0.5, turnRadius - halfT));
      const outerAngle = Math.atan(L / (turnRadius + halfT));
      if (currentSteerAngle > 0) {
        // Turning Right (+X): FR is inner, FL is outer
        steerAngleFL = outerAngle;
        steerAngleFR = innerAngle;
      } else {
        // Turning Left (-X): FL is inner, FR is outer
        steerAngleFL = -innerAngle;
        steerAngleFR = -outerAngle;
      }
    } else {
      steerAngleFL = 0;
      steerAngleFR = 0;
    }

    // Cannon-es positive steering turns -Z nose toward -X (Left); negate right-positive angles
    raycastVehicle.setSteeringValue(-steerAngleFL, 0);
    raycastVehicle.setSteeringValue(-steerAngleFR, 1);

    // Progressive Dual-Rate Springs + Hydraulic Bump-Stops + Bump-Stop Thud & Ledge Filter
    const wheelInfos = raycastVehicle.wheelInfos;
    const restLen = SUSPENSION_SPEC.suspensionRestLength;
    const maxTravel = SUSPENSION_SPEC.maxSuspensionTravel;
    const minSafeLen = SUSPENSION_SPEC.minSuspensionLength;
    const primaryK = SUSPENSION_SPEC.primaryStiffness;
    const bumpStart = SUSPENSION_SPEC.bumpStopStartRatio;
    const bumpMult = SUSPENSION_SPEC.bumpStopMaxMultiplier;
    const lowPsiNorm = Math.min(
      1,
      Math.max(
        0,
        (DRIVETRAIN_SPEC.psiMax - (drivetrainTelemetry?.tirePsi ?? DRIVETRAIN_SPEC.psiDefault)) /
          (DRIVETRAIN_SPEC.psiMax - DRIVETRAIN_SPEC.psiMin)
      )
    );
    const baseCompDamp =
      SUSPENSION_SPEC.dampingCompression - lowPsiNorm * DRIVETRAIN_SPEC.lowPsiDampingRelief;

    let frontSuddenStep = false;
    let peakBumpIntensity = 0;

    for (let i = 0; i < 4; i++) {
      const wi = wheelInfos[i];
      if (wi.suspensionLength < minSafeLen) {
        wi.suspensionLength = minSafeLen;
      }
      const c = wi.isInContact
        ? Math.min(1, Math.max(0, (restLen - wi.suspensionLength) / maxTravel))
        : 0;
      const compVel = (prevSuspensionLen[i] - wi.suspensionLength) / fixedDt;
      prevSuspensionLen[i] = wi.suspensionLength;

      if (c < bumpStart) {
        // Supple primary spring rate for deep cross-axle articulation
        wi.suspensionStiffness = primaryK;
        wi.dampingCompression = baseCompDamp;
      } else {
        // Progressive hydraulic bump-stop: smooth c^2 stiffness ramp up to 2.4x + boosted compression damping
        const u = Math.min(1, Math.max(0, (c - bumpStart) / (1.0 - bumpStart)));
        wi.suspensionStiffness = primaryK * (1.0 + (bumpMult - 1.0) * u * u);
        wi.dampingCompression = baseCompDamp + SUSPENSION_SPEC.bumpStopDampingBoost * u;
      }
      wi.dampingRelaxation = SUSPENSION_SPEC.dampingRelaxation;

      if (
        wi.isInContact &&
        c >= SUSPENSION_SPEC.bumpStopAudioThreshold &&
        compVel >= SUSPENSION_SPEC.bumpStopAudioMinVel
      ) {
        const hitIntensity = Math.min(1, Math.max(0.25, compVel / 2.6));
        if (hitIntensity > peakBumpIntensity) peakBumpIntensity = hitIntensity;
      }

      if (i < 2 && wi.isInContact && compVel > 1.25) {
        frontSuddenStep = true;
      }
    }

    if (peakBumpIntensity > 0 && survivalClockSec - lastBumpStopAudioSec > 0.24) {
      lastBumpStopAudioSec = survivalClockSec;
      onBumpStopCallback?.(peakBumpIntensity);
    }

    // Smooth Ledge-Climbing Filter: damp abrupt upward launch spikes on vertical rock steps in 4L / slow crawl
    const isLowCrawl =
      inputState.transferCase === '4L' || lastSpeedKmh < SUSPENSION_SPEC.ledgeFilterLowSpeedKmh;
    if (isLowCrawl && frontSuddenStep && chassisBody.velocity.y > SUSPENSION_SPEC.ledgeFilterMaxUpVel) {
      chassisBody.velocity.y =
        SUSPENSION_SPEC.ledgeFilterMaxUpVel +
        (chassisBody.velocity.y - SUSPENSION_SPEC.ledgeFilterMaxUpVel) * 0.35;
    }

    // Direct Torque-Driven Wheel & Driveshaft Spin Angle Integration (zero-speed deadband guard)
    const twoPi = Math.PI * 2;
    const bodySpeedMs = chassisBody.velocity.length();
    const wheelOmega = drivetrainTelemetry?.wheelOmega;
    lastStaticHoldActive = Boolean(drivetrainTelemetry?.staticHoldActive);
    for (let i = 0; i < 4; i++) {
      let omega = wheelOmega ? wheelOmega[i] : 0;
      if (lastStaticHoldActive || (Math.abs(omega) < 0.05 && bodySpeedMs < 0.1)) {
        omega = 0;
        if (wheelOmega) wheelOmega[i] = 0;
      }
      wheelSpinAngle[i] = (wheelSpinAngle[i] + omega * fixedDt) % twoPi;
    }
    const fShaftOmega = lastStaticHoldActive ? 0 : (drivetrainTelemetry?.frontShaftOmega ?? 0);
    const rShaftOmega = lastStaticHoldActive ? 0 : (drivetrainTelemetry?.rearShaftOmega ?? 0);
    frontShaftAngle = (frontShaftAngle + fShaftOmega * fixedDt) % twoPi;
    rearShaftAngle = (rearShaftAngle + rShaftOmega * fixedDt) % twoPi;

    // Soft heightfield boundary keep-in beyond ±114m
    const bound = 114;
    if (Math.abs(chassisBody.position.x) > bound) {
      chassisBody.position.x = Math.sign(chassisBody.position.x) * bound;
      chassisBody.velocity.x *= -0.25;
    }
    if (Math.abs(chassisBody.position.z) > bound) {
      chassisBody.position.z = Math.sign(chassisBody.position.z) * bound;
      chassisBody.velocity.z *= -0.25;
    }

    chassisBody.quaternion.vmult(_cLocalForward, _cForward);
    lastSignedForwardMs = chassisBody.velocity.dot(_cForward);
    lastSpeedKmh = Math.abs(lastSignedForwardMs) * 3.6;
  }

  /**
   * Syncs 3D chassis, 5 instanced 3D-lugged wheels (with solid-axle camber, Ackermann front
   * knuckles, torque-driven Local X spin & rubber-only sidewall flex), solid axles, helical coils,
   * 2-piece telescopic shocks, radius/trailing arms, Panhard track bars, tie-rod, drag link,
   * spinning U-joint driveshafts, steered front brake calipers, whip antenna, lights & mud/wet finish.
   */
  function syncVisuals(
    inputState,
    drivetrainTelemetry,
    dt = 0.016,
    surfaceContext = null,
    waterState = null,
    terrain = null,
    rainWetness = 0,
    cockpitContext = null
  ) {
    // 1. Sync Chassis Group
    chassisGroup.position.set(
      chassisBody.position.x,
      chassisBody.position.y,
      chassisBody.position.z
    );
    chassisGroup.quaternion.set(
      chassisBody.quaternion.x,
      chassisBody.quaternion.y,
      chassisBody.quaternion.z,
      chassisBody.quaternion.w
    );
    chassisGroup.updateMatrixWorld(true);

    // 2A. Update Raycast Wheel Hub Positions & Compute Live Solid-Axle Orientation First
    let hubYSum = 0;
    const restLen = SUSPENSION_SPEC.suspensionRestLength;
    const travelSpan = SUSPENSION_SPEC.maxSuspensionTravel;
    const tireR = VEHICLE_SPEC.tireOuterRadius;
    const currentPsi = drivetrainTelemetry?.tirePsi ?? DRIVETRAIN_SPEC.psiDefault;
    const psiSoftness =
      0.24 +
      0.76 *
        Math.min(
          1,
          Math.max(
            0,
            (DRIVETRAIN_SPEC.psiMax - currentPsi) /
              (DRIVETRAIN_SPEC.psiMax - DRIVETRAIN_SPEC.psiMin)
          )
        );
    let inMudAny = false;
    let worstSyncDeltaMm = 0;

    for (let i = 0; i < 4; i++) {
      const wi = raycastVehicle.wheelInfos[i];
      const inContact = Boolean(wi.isInContact || wi.raycastResult?.hasHit);
      raycastVehicle.updateWheelTransform(i);
      wi.isInContact = inContact;

      const wt = wi.worldTransform;
      const ws = surfaceContext?.wheelSurfaces?.[i];
      const surfType = ws?.type || 'DIRT';
      const isMud = surfType === 'MUD';
      if (isMud && inContact) inMudAny = true;

      // Strict sinkOffset: 0.0m on DIRT/ROCK/WATER; clamped 0.06m–0.09m ONLY inside deep MUD
      const rawMudSink = isMud && inContact ? Math.min(0.09, Math.max(0.0, ws.sinkOffset || 0)) : 0;
      smoothSinkOffsets[i] += (rawMudSink - smoothSinkOffsets[i]) * Math.min(1, dt * 8.0);

      // Measure visual vs. physics Ground Sync Delta at the exact raycast hit point
      const hitPt = wi.raycastResult?.hitPointWorld;
      const hitY = inContact && hitPt ? hitPt.y : 0;
      const visualAtHitY =
        inContact && hitPt && terrain ? terrain.getTerrainHeight(hitPt.x, hitPt.z) : hitY;
      const syncDeltaMm = inContact ? Math.abs(hitY - visualAtHitY) * 1000 : 0;
      if (syncDeltaMm > worstSyncDeltaMm) worstSyncDeltaMm = syncDeltaMm;

      // Derive hub world position directly from Cannon RaycastVehicle + hard non-mud ground floor clamp
      let hubY = wt.position.y - smoothSinkOffsets[i];
      if (!isMud) {
        const visualGroundY = terrain
          ? terrain.getTerrainHeight(wt.position.x, wt.position.z)
          : inContact
            ? hitY
            : -1e6;
        const minTerrainHubY = visualGroundY + tireR - 0.015;
        if (hubY < minTerrainHubY) hubY = minTerrainHubY;
        if (inContact) {
          const minHitHubY = hitY + tireR - 0.015;
          if (hubY < minHitHubY) hubY = minHitHubY;
        }
      }

      wheelPivots[i].position.set(wt.position.x, hubY, wt.position.z);
      wheelTelemetry[i].hitY = hitY;
      wheelTelemetry[i].visualGroundY = visualAtHitY;
      wheelTelemetry[i].groundSyncDeltaMm = syncDeltaMm;
      hubYSum += hubY;
    }
    maxGroundSyncDeltaMm = worstSyncDeltaMm;

    // Compute live Front & Rear Solid-Axle transforms & live Axle Tilt degrees relative to chassis
    _vec3A.set(0, 1, 0).applyQuaternion(chassisGroup.quaternion).normalize();
    updateSolidAxleNode(frontAxleNode, wheelPivots[0].position, wheelPivots[1].position, _vec3A);
    updateSolidAxleNode(rearAxleNode, wheelPivots[2].position, wheelPivots[3].position, _vec3A);

    // Measure front & rear axle roll relative to chassis (+deg = right hub higher than left hub)
    _vec3B.subVectors(wheelPivots[1].position, wheelPivots[0].position);
    frontAxleTiltDeg =
      Math.atan2(_vec3B.dot(_vec3A), VEHICLE_SPEC.trackWidth) * (180 / Math.PI);
    _vec3B.subVectors(wheelPivots[3].position, wheelPivots[2].position);
    rearAxleTiltDeg =
      Math.atan2(_vec3B.dot(_vec3A), VEHICLE_SPEC.trackWidth) * (180 / Math.PI);

    solidAxleInstancedMesh.setMatrixAt(0, frontAxleNode.matrixWorld);
    _mat4B.multiplyMatrices(rearAxleNode.matrixWorld, _rotYPiMat);
    solidAxleInstancedMesh.setMatrixAt(1, _mat4B);
    solidAxleInstancedMesh.instanceMatrix.needsUpdate = true;

    // 2B. Clean 2-Node Wheel Orientation (Zero Double-Spin, Zero Downward Hub-Drop Hack!):
    //     Node 1 (wheelPivots[i]): chassis/axle camber + front Ackermann steer ONLY (no spin! calipers attach here)
    //     Node 2 (wheelSpinNodes[i]): local X spin ONLY from integrated wheelSpinAngle[i]
    const wheelLoads = drivetrainTelemetry?.wheelLoad;
    const wheelRpms = drivetrainTelemetry?.wheelRpm;
    const wheelOmegas = drivetrainTelemetry?.wheelOmega;
    const wheelAbsSlips = drivetrainTelemetry?.wheelAbsSlip;
    const wheelSlipSpeeds = drivetrainTelemetry?.wheelSlipSpeedMs;
    const wheelTorques = drivetrainTelemetry?.wheelTorquesNm;
    const flexSmooth = Math.min(1, dt * 14.0);

    for (let i = 0; i < 4; i++) {
      const wi = raycastVehicle.wheelInfos[i];
      const inContact = wi.isInContact;
      const isFront = i < 2;
      const axleNode = isFront ? frontAxleNode : rearAxleNode;

      // Dynamic rubber-only sidewall bulge under load/low PSI (no downward hub-drop pushing tyre underground!)
      const loadN = inContact ? (wheelLoads ? wheelLoads[i] : Math.max(0, wi.suspensionForce)) : 0;
      const loadNorm = Math.min(1.25, Math.max(0, loadN / 6000));
      const targetBulge = inContact
        ? Math.min(
            DRIVETRAIN_SPEC.sidewallMaxWidthBoost,
            loadNorm * psiSoftness * DRIVETRAIN_SPEC.sidewallMaxWidthBoost
          )
        : 0;
      smoothWheelBulge[i] += (targetBulge - smoothWheelBulge[i]) * flexSmooth;
      smoothWheelSquat[i] = 0;

      // Node 1: Non-spinning wheelPivot[i] orientation = Solid Axle basis (chassis + axle roll) + Front Ackermann steer
      const kQuat = _knuckleQuat[i].copy(axleNode.quaternion);
      if (isFront) {
        const steerRad = i === 0 ? steerAngleFL : steerAngleFR;
        _quatB.setFromAxisAngle(_unitY, -steerRad);
        kQuat.multiply(_quatB);
      }

      const pivot = wheelPivots[i];
      const kPos = _knucklePos[i].copy(pivot.position);
      pivot.quaternion.copy(kQuat);
      pivot.scale.set(1, 1, 1);

      // Node 2: Child wheelSpinNodes[i] rotates STRICTLY around Local X by -wheelSpinAngle[i] (forward -Z roll)
      const spinNode = wheelSpinNodes[i];
      spinNode.rotation.set(-wheelSpinAngle[i], 0, 0);
      pivot.updateMatrixWorld(true);

      const kMat = _knuckleMat[i].copy(pivot.matrixWorld);
      const isLeftSide = wheelPositions[i].side < 0;

      // RIGID METAL RIM: wheelSpinNodes[i].matrixWorld * (isLeft ? rotY(PI) : I)
      _mat4C.copy(spinNode.matrixWorld);
      if (isLeftSide) _mat4C.multiply(_rotYPiMat);
      wheelMetalInstancedMesh.setMatrixAt(i, _mat4C);

      // RUBBER TYRE: pivot.matrixWorld * lateralBulge * spinX * (isLeft ? rotY(PI) : I)
      // Keeps exact outer radius 0.48m kissing terrain cleanly while sidewall bulges laterally at low PSI!
      _squatMat.makeScale(1.0 + smoothWheelBulge[i], 1.0, 1.0);
      _spinMat.makeRotationX(-wheelSpinAngle[i]);
      _mat4D.multiplyMatrices(kMat, _squatMat);
      _mat4D.multiply(_spinMat);
      if (isLeftSide) _mat4D.multiply(_rotYPiMat);
      tireInstancedMesh.setMatrixAt(i, _mat4D);

      // Update per-wheel telemetry (HitY, HubY, Comp %, Omega rad/s, RPM, Slip %, Load kN, Travel cm)
      const wtRec = wheelTelemetry[i];
      wtRec.isInContact = inContact;
      wtRec.hubY = kPos.y;
      wtRec.suspensionLength = wi.suspensionLength;
      const compression = inContact
        ? Math.min(1, Math.max(0, (restLen - wi.suspensionLength) / travelSpan))
        : 0;
      wtRec.compressionPct = Math.round(compression * 100);
      wtRec.travelCm = Math.round((restLen - wi.suspensionLength) * 100);
      wtRec.torqueNm = wheelTorques ? wheelTorques[i] : 0;
      wtRec.rpm = wheelRpms ? wheelRpms[i] : 0;
      wtRec.omegaRadS = wheelOmegas ? wheelOmegas[i] : 0;
      wtRec.slipPct = Math.round((wheelAbsSlips ? wheelAbsSlips[i] : 0) * 100);
      wtRec.slipSpeedMs = wheelSlipSpeeds ? wheelSlipSpeeds[i] : 0;
      wtRec.loadKn = loadN * 0.001;
    }

    // Instance #4: Rear Swing-Out Full-Size Spare Wheel (hidden if external GLB body replaces shell)
    if (glbOverrideMesh) {
      tireInstancedMesh.setMatrixAt(4, _zeroMat);
      wheelMetalInstancedMesh.setMatrixAt(4, _zeroMat);
    } else {
      spareWheelTransform.updateMatrixWorld();
      tireInstancedMesh.setMatrixAt(4, spareWheelTransform.matrixWorld);
      wheelMetalInstancedMesh.setMatrixAt(4, spareWheelTransform.matrixWorld);
    }
    tireInstancedMesh.instanceMatrix.needsUpdate = true;
    wheelMetalInstancedMesh.instanceMatrix.needsUpdate = true;
    lastAvgWheelY = hubYSum * 0.25;

    // 2C. Dynamic Mud Coating, River Rinse & Rain Wetness Gloss Finish
    const speedMs = Math.hypot(chassisBody.velocity.x, chassisBody.velocity.z);
    const inWater = Boolean(waterState?.inWater);
    const envWetTarget = Math.min(1, Math.max(0, Number(rainWetness) || 0));

    if (inWater) {
      mudFactor = Math.max(0, mudFactor - dt * (0.42 + speedMs * 0.18));
      const targetWet = Math.max(envWetTarget, Math.min(1, 0.45 + (waterState.waterDepth || 0) * 0.65));
      wetnessFactor = Math.min(targetWet, wetnessFactor + dt * 1.15);
    } else {
      if (inMudAny && (speedMs > 0.15 || inputState.throttle > 0.1)) {
        mudFactor = Math.min(
          1,
          mudFactor + dt * (0.14 + speedMs * 0.08 + inputState.throttle * 0.06)
        );
      } else if (speedMs > 1.5 || envWetTarget > 0.5) {
        mudFactor = Math.max(0, mudFactor - dt * (envWetTarget > 0.5 ? 0.045 : 0.015));
      }
      if (envWetTarget > wetnessFactor) {
        wetnessFactor = Math.min(envWetTarget, wetnessFactor + dt * 0.55);
      } else {
        wetnessFactor = Math.max(envWetTarget, wetnessFactor - dt * 0.075);
      }
    }

    _colA.copy(_tireCleanColor).lerp(_mudBrown, mudFactor * 0.72);
    tireMat.color.copy(_colA);
    const wetTireSheen = Math.min(1, Math.max(wetnessFactor, mudFactor * 0.45));
    tireMat.roughness = 0.88 - wetTireSheen * 0.76;

    _colB.copy(_bedlinerCleanColor).lerp(_mudBrown, mudFactor * 0.46);
    bedlinerMat.color.copy(_colB);
    bedlinerMat.roughness = 0.78 - wetnessFactor * 0.48 + mudFactor * 0.1;

    charcoalMat.color.copy(_charcoalCleanColor).lerp(_mudBrown, mudFactor * 0.18);
    charcoalMat.roughness = 0.4 - wetnessFactor * 0.22 + mudFactor * 0.18;
    charcoalMat.clearcoat = 0.35 + wetnessFactor * 0.45 - mudFactor * 0.2;

    olivePaintMat.color.copy(oliveCleanColor).lerp(_mudBrown, mudFactor * 0.24);
    olivePaintMat.roughness = 0.34 - wetnessFactor * 0.18 + mudFactor * 0.2;
    olivePaintMat.clearcoat = 0.78 + wetnessFactor * 0.22 - mudFactor * 0.36;
    olivePaintMat.clearcoatRoughness = Math.max(
      0.04,
      0.16 - wetnessFactor * 0.11 + mudFactor * 0.22
    );
    olivePaintMat.envMapIntensity = 1.25 + wetnessFactor * 0.42;

    // 3. Live Helical Coil Springs, 2-Piece Telescopic Shocks & Steered Brake Calipers
    const isLowTier = graphicsTier === 'LOW';
    for (let i = 0; i < 4; i++) {
      const c = liveSuspensionCorners[i];

      // Coil spring compressing cleanly between lower axle perch and upper frame bucket
      _vec3A.copy(c.axleCoilLocal).applyMatrix4(c.axleNode.matrixWorld);
      _vec3B.copy(c.chassisCoilLocal).applyMatrix4(chassisGroup.matrixWorld);
      composeSpanMatrix(_mat4B, _vec3A, _vec3B, 1.0, 1.0, null);
      coilInstancedMesh.setMatrixAt(i, _mat4B);

      // True 2-Piece Telescopic Shock Absorbers (fixed-length upper red body + fixed-length lower chrome rod)
      _vec3A.copy(c.axleShockLocal).applyMatrix4(c.axleNode.matrixWorld);
      _vec3B.copy(c.chassisShockLocal).applyMatrix4(chassisGroup.matrixWorld);
      composeSpanMatrix(_mat4B, _vec3B, _vec3A, 0.031, 0.031, 0.24);
      suspensionTubeInstancedMesh.setMatrixAt(i, _mat4B);
      composeSpanMatrix(_mat4B, _vec3A, _vec3B, 0.015, 0.015, 0.26);
      suspensionTubeInstancedMesh.setMatrixAt(i + 4, _mat4B);

      // Red Brake Calipers: Front calipers pivot WITH Ackermann steering knuckles; rear mount on rear axle
      if (!isLowTier) {
        if (c.isFront) {
          _vec3A.copy(c.caliperKnuckleLocal).applyMatrix4(_knuckleMat[i]);
          _mat4B.compose(_vec3A, _knuckleQuat[i], _scaleVec.set(1, 1, 1));
        } else {
          _vec3A.copy(c.caliperAxleLocal).applyMatrix4(c.axleNode.matrixWorld);
          _mat4B.compose(_vec3A, c.axleNode.quaternion, _scaleVec.set(1, 1, 1));
        }
        caliperInstancedMesh.setMatrixAt(i, _mat4B);
      }
    }
    coilInstancedMesh.instanceMatrix.needsUpdate = true;
    if (!isLowTier) {
      caliperInstancedMesh.instanceMatrix.needsUpdate = true;
    }

    // 4. Live Steering Tie-Rod (connects Left & Right steered knuckles!) & Drag Link (chassis pitman -> FR knuckle)
    _vec3A.copy(flTieRodKnuckleLocal).applyMatrix4(_knuckleMat[0]);
    _vec3B.copy(frTieRodKnuckleLocal).applyMatrix4(_knuckleMat[1]);
    composeSpanMatrix(_mat4B, _vec3A, _vec3B, 0.019, 0.019, null);
    suspensionTubeInstancedMesh.setMatrixAt(8, _mat4B);

    _vec3A.copy(chassisPitmanArmLocal).applyMatrix4(chassisGroup.matrixWorld);
    _vec3B.copy(frDragLinkKnuckleLocal).applyMatrix4(_knuckleMat[1]);
    composeSpanMatrix(_mat4B, _vec3A, _vec3B, 0.018, 0.018, null);
    suspensionTubeInstancedMesh.setMatrixAt(9, _mat4B);

    // 4 Lower Radius / Trailing Arms (instances 10..13) pivoting from frame brackets to front & rear axles
    for (let i = 0; i < 4; i++) {
      const arm = radiusArmMounts[i];
      _vec3A.copy(arm.chassisLocal).applyMatrix4(chassisGroup.matrixWorld);
      _vec3B.copy(arm.axleLocal).applyMatrix4(arm.axleNode.matrixWorld);
      composeSpanMatrix(_mat4B, _vec3A, _vec3B, 0.024, 0.024, null);
      suspensionTubeInstancedMesh.setMatrixAt(10 + i, _mat4B);
    }

    // 2 Lateral Panhard (Track) Bars (instances 14..15) on front & rear solid axles
    for (let i = 0; i < 2; i++) {
      const bar = panhardMounts[i];
      _vec3A.copy(bar.chassisLocal).applyMatrix4(chassisGroup.matrixWorld);
      _vec3B.copy(bar.axleLocal).applyMatrix4(bar.axleNode.matrixWorld);
      composeSpanMatrix(_mat4B, _vec3A, _vec3B, 0.018, 0.018, null);
      suspensionTubeInstancedMesh.setMatrixAt(14 + i, _mat4B);
    }
    suspensionTubeInstancedMesh.instanceMatrix.needsUpdate = true;

    // 5. Spinning Front & Rear U-Joint Driveshafts (rotate around their own shaft axes!)
    if (!isLowTier) {
      _vec3A.copy(tCaseFrontLocal).applyMatrix4(chassisGroup.matrixWorld);
      _vec3B.copy(frontDiffLocal).applyMatrix4(frontAxleNode.matrixWorld);
      composeSpinningSpanMatrix(_mat4B, _vec3A, _vec3B, frontShaftAngle);
      driveshaftInstancedMesh.setMatrixAt(0, _mat4B);

      _vec3A.copy(tCaseRearLocal).applyMatrix4(chassisGroup.matrixWorld);
      _vec3B.copy(rearDiffLocal).applyMatrix4(rearAxleNode.matrixWorld);
      composeSpinningSpanMatrix(_mat4B, _vec3A, _vec3B, rearShaftAngle);
      driveshaftInstancedMesh.setMatrixAt(1, _mat4B);
      driveshaftInstancedMesh.instanceMatrix.needsUpdate = true;
    }

    // 6. Realistic 3D Cockpit Interior (Multi-Turn Steering Wheel, 20Hz Live Gauges, Transfer Lever, Switches, Inclinometer)
    //    + Animated Exterior Windshield Wipers & Dynamic Flexible CB Whip Antenna
    const maxSteer = VEHICLE_SPEC.maxSteerAngleRad || 0.62;
    const steerNorm = THREE.MathUtils.clamp(currentSteerAngle / maxSteer, -1, 1);
    const weatherPreset = cockpitContext?.weatherPreset || 'CLEAR';
    const rainIntensity = cockpitContext?.rainIntensity ?? (rainWetness > 0.35 ? rainWetness : 0);
    const isRaining = weatherPreset === 'RAIN' || rainIntensity > 0.15;

    if (isRaining) {
      wiperPhase = (wiperPhase + dt * 3.1) % (Math.PI * 2);
      const sweepNorm = 0.5 - 0.5 * Math.cos(wiperPhase); // Smooth 0 -> 1 -> 0 sweep
      const targetWiperRad = sweepNorm * THREE.MathUtils.degToRad(78);
      wiperAngleRad = THREE.MathUtils.damp(wiperAngleRad, targetWiperRad, 18, dt);
    } else {
      wiperPhase = 0;
      wiperAngleRad = THREE.MathUtils.damp(wiperAngleRad, 0, 8, dt);
    }
    updateWiperTransforms(wiperAngleRad);

    // Subtle rainy sheen on front windshield while keeping Cockpit crystal clear (0.12 dry)
    if (isCockpitView) {
      frontGlassMat.opacity = isRaining ? 0.15 : 0.12;
      frontGlassMat.roughness = isRaining ? 0.08 : 0.03;
    }

    if (!glbOverrideMesh) {
      // Compute compass heading (0° = North/-Z, 90° = East/+X, 180° = South/+Z, 270° = West/-X)
      _vec3A.set(0, 0, -1).applyQuaternion(chassisGroup.quaternion);
      const liveHeadingDeg =
        cockpitContext?.headingDeg ??
        ((Math.atan2(_vec3A.x, -_vec3A.z) * 180) / Math.PI + 360) % 360;

      cockpit.update({
        dt,
        steerNorm,
        speedKmh: lastSpeedKmh,
        signedForwardMs: lastSignedForwardMs,
        throttle: inputState?.throttle ?? 0,
        brake: inputState?.brake ?? 0,
        engineRpm: drivetrainTelemetry?.engineRpm ?? 750,
        transferCase: inputState?.transferCase || '4H',
        tirePsi: drivetrainTelemetry?.tirePsi ?? DRIVETRAIN_SPEC.psiDefault,
        fuel,
        durability,
        frontDiffLocked: Boolean(inputState?.frontDiffLocked),
        rearDiffLocked: Boolean(inputState?.rearDiffLocked),
        lightsEnabled,
        winchAttached: Boolean(cockpitContext?.winchAttached),
        hydrolocked: Boolean(waterState?.hydrolocked),
        snorkelWarning: Boolean(waterState?.snorkelWarning),
        pitchDeg,
        rollDeg,
        headingDeg: liveHeadingDeg,
        checkpointLabel: cockpitContext?.checkpointLabel || 'CP 1',
        checkpointDistM: cockpitContext?.checkpointDistM ?? 0,
        timePreset: cockpitContext?.timePreset || 'AFTERNOON',
        weatherPreset,
        chaseDistance: cockpitContext?.chaseDistance ?? 8.5,
      });
      updateWhipAntenna(dt);
    }

    // 7. Multi-Chamber Taillight Feedback (Red Brake Flare + White Reverse Illumination)
    const isReversing = lastSignedForwardMs < -0.35 || (inputState.brake > 0.15 && lastSignedForwardMs <= 0.15);
    const isBraking = inputState.brake > 0.08 && lastSignedForwardMs > 0.15;
    brakeTailMat.emissiveIntensity = isBraking ? 3.2 : lightsEnabled ? 1.15 : 0.42;
    reverseLightMat.emissiveIntensity = isReversing ? 3.0 : 0.04;

    // 8. Soft Ground Contact Shadow Anchoring directly beneath chassis
    const groundY = terrain
      ? terrain.getTerrainHeight(chassisGroup.position.x, chassisGroup.position.z)
      : 0;
    const groundClearance = Math.max(0, chassisGroup.position.y - (groundY + sillY));

    if (inWater && waterState.waterDepth > 0.15) {
      contactShadowMesh.visible = false;
      wheelContactShadowMesh.visible = false;
    } else {
      contactShadowMesh.visible = true;
      wheelContactShadowMesh.visible = true;
      contactShadowMesh.position.set(
        chassisGroup.position.x,
        groundY + 0.032,
        chassisGroup.position.z
      );
      if (terrain) {
        terrain.getTerrainNormal(
          chassisGroup.position.x,
          chassisGroup.position.z,
          _terrainNormal
        );
        _vec3B.set(0, 0, -1).applyQuaternion(chassisGroup.quaternion);
        const yaw = Math.atan2(-_vec3B.x, -_vec3B.z);
        _quatA.setFromUnitVectors(_unitY, _terrainNormal);
        contactShadowMesh.quaternion.copy(_quatA);
        contactShadowMesh.rotateY(yaw);
      } else {
        _vec3B.set(0, 0, -1).applyQuaternion(chassisGroup.quaternion);
        contactShadowMesh.rotation.set(0, Math.atan2(-_vec3B.x, -_vec3B.z), 0);
      }
      shadowPlaneMat.opacity = Math.max(0.08, 0.56 - groundClearance * 0.24);

      // Update 4 grounded per-wheel contact AO shadow patches directly beneath each tire footprint
      for (let i = 0; i < 4; i++) {
        const wi = raycastVehicle.wheelInfos[i];
        const wp = _knucklePos[i];
        const wGroundY = terrain ? terrain.getTerrainHeight(wp.x, wp.z) : 0;
        const wheelAirGap = Math.max(0, wp.y - tireR - wGroundY);
        const groundedScale = wi.isInContact ? Math.max(0.2, 1.0 - wheelAirGap * 2.2) : Math.max(0, 0.7 - wheelAirGap * 2.8);

        if (groundedScale <= 0.05) {
          wheelContactShadowMesh.setMatrixAt(i, _zeroMat);
        } else {
          if (terrain) {
            terrain.getTerrainNormal(wp.x, wp.z, _terrainNormal);
            _quatA.setFromUnitVectors(_unitY, _terrainNormal);
          } else {
            _quatA.identity();
          }
          _vec3B.set(0, 0, -1).applyQuaternion(_knuckleQuat[i]);
          const wYaw = Math.atan2(-_vec3B.x, -_vec3B.z);
          _quatB.setFromAxisAngle(_unitY, wYaw);
          _quatA.multiply(_quatB);

          _vec3A.set(wp.x, wGroundY + 0.022, wp.z);
          _scaleVec.set(groundedScale, 1.0, groundedScale);
          _mat4B.compose(_vec3A, _quatA, _scaleVec);
          wheelContactShadowMesh.setMatrixAt(i, _mat4B);
        }
      }
      wheelContactShadowMesh.instanceMatrix.needsUpdate = true;
    }
  }

  function getDrawCallCount() {
    let count = 0;
    const countVisible = (obj) => {
      if (!obj || !obj.visible) return;
      if (obj.isMesh) count++;
      if (obj.children) {
        for (let i = 0; i < obj.children.length; i++) {
          countVisible(obj.children[i]);
        }
      }
    };
    countVisible(chassisGroup);
    countVisible(tireInstancedMesh);
    countVisible(wheelMetalInstancedMesh);
    countVisible(liveSuspensionGroup);
    countVisible(contactShadowMesh);
    countVisible(wheelContactShadowMesh);
    return count;
  }

  function getTelemetry() {
    return {
      speedKmh: lastSpeedKmh,
      wheelY: lastAvgWheelY,
      chassisY: chassisGroup.position.y,
      steerRad: currentSteerAngle,
      steerFLRad: steerAngleFL,
      steerFRRad: steerAngleFR,
      frontAxleTiltDeg,
      rearAxleTiltDeg,
      lightsEnabled,
      mudFactor,
      wetnessFactor,
      fuel,
      durability,
      outOfFuel: fuel <= 0.01,
      damageTier: survivalState.damageTier,
      serviceActive,
      serviceCheckpointName,
      pitchDeg,
      rollDeg,
      groundSyncDeltaMm: maxGroundSyncDeltaMm,
      staticHoldActive: lastStaticHoldActive,
      position: chassisGroup.position,
      quaternion: chassisGroup.quaternion,
      wheels: wheelTelemetry,
    };
  }

  /**
   * Silent, Non-Blocking External GLB Override Hook (/models/truck.glb)
   * Replaces ONLY the body shell while retaining the 4 live 3D wheels, solid axles, and physics.
   */
  async function loadOptionalGLB(url = '/models/truck.glb') {
    try {
      const headRes = await fetch(url, { method: 'HEAD' });
      if (!headRes.ok) return false;
      const contentType = headRes.headers.get('content-type') || '';
      if (contentType.includes('text/html')) return false;

      const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
      const loader = new GLTFLoader();
      const gltf = await loader.loadAsync(url);

      gltf.scene.traverse((child) => {
        if (child.isMesh) {
          child.castShadow = true;
          child.receiveShadow = true;
        }
      });

      bodyGroup.visible = false;
      cockpit.cabinGroup.visible = false;
      gltf.scene.position.y = ly(0);
      glbOverrideMesh = gltf.scene;
      chassisGroup.add(glbOverrideMesh);
      return true;
    } catch {
      return false;
    }
  }

  function applyTextures(newTextures) {
    if (!newTextures) return;
    const nextBody = newTextures.vehicleBody || newTextures.bodyMetal;
    const nextBedliner = newTextures.vehicleBedliner || newTextures.bodyMetal;

    olivePaintMat.map = nextBody?.map || null;
    olivePaintMat.normalMap = nextBody?.normalMap || null;
    olivePaintMat.roughnessMap = nextBody?.roughnessMap || null;
    olivePaintMat.clearcoatNormalMap = newTextures.paintFlakeNormal || null;
    olivePaintMat.needsUpdate = true;

    charcoalMat.map = nextBody?.map || null;
    charcoalMat.normalMap = nextBody?.normalMap || null;
    charcoalMat.roughnessMap = nextBody?.roughnessMap || null;
    charcoalMat.clearcoatNormalMap = newTextures.paintFlakeNormal || null;
    charcoalMat.needsUpdate = true;

    bedlinerMat.normalMap = nextBedliner?.normalMap || null;
    bedlinerMat.roughnessMap = nextBedliner?.roughnessMap || null;
    bedlinerMat.needsUpdate = true;

    cockpit.applyTextures(newTextures);

    if (newTextures.tire) {
      tireMat.map = newTextures.tire.map;
      tireMat.normalMap = newTextures.tire.normalMap;
      tireMat.roughnessMap = newTextures.tire.roughnessMap;
      tireMat.needsUpdate = true;
    }

    if (newTextures.wheelMetal) {
      wheelMetalMat.normalMap = newTextures.wheelMetal.normalMap;
      wheelMetalMat.roughnessMap = newTextures.wheelMetal.roughnessMap;
      wheelMetalMat.needsUpdate = true;
    }

    if (newTextures.contactShadow) {
      shadowPlaneMat.map = newTextures.contactShadow;
      shadowPlaneMat.needsUpdate = true;
      wheelShadowMat.map = newTextures.contactShadow;
      wheelShadowMat.needsUpdate = true;
    }
  }

  function dispose() {
    chassisBody.removeEventListener('collide', onChassisCollide);
    scene.remove(chassisGroup);
    scene.remove(liveSuspensionGroup);
    scene.remove(tireInstancedMesh);
    scene.remove(wheelMetalInstancedMesh);
    scene.remove(contactShadowMesh);
    scene.remove(wheelContactShadowMesh);
    wheelMeshes.forEach((wm) => scene.remove(wm));
    raycastVehicle.removeFromWorld(physics.world);
    disposables.forEach((d) => d?.dispose?.());
  }

  // Initial sync so Frame 0 renders at exact resting stance (y = 0.00m tire contact at CP 1)
  syncVisuals({ throttle: 0, brake: 0, steer: 0 }, null, 0.016, null, null, null);

  const api = {
    chassisGroup,
    chassisBody,
    raycastVehicle,
    wheelMeshes,
    survivalState,
    cockpit,
    frontGlassMat,
    getSnorkelIntakeWorld,
    getExhaustWorld,
    getFrontBumperWorld,
    getWinchOriginWorld,
    getWheelWorldPos,
    setBodyColor,
    setGraphicsTier,
    setCockpitView,
    applyTextures,
    setLights,
    setHeadlightShadowEnabled,
    resetUpright,
    recoverToCheckpoint,
    resetRunState,
    refuelAndRepair,
    updateSurvival,
    update: updatePhysics,
    syncVisuals,
    getTelemetry,
    getDrawCallCount,
    loadOptionalGLB,
    dispose,
  };

  Object.defineProperty(api, 'mudFactor', {
    get() {
      return mudFactor;
    },
    set(val) {
      mudFactor = Math.min(1, Math.max(0, Number(val) || 0));
    },
    enumerable: true,
  });

  return api;
}
