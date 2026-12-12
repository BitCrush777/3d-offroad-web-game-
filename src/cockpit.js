import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { COCKPIT_SPEC, COLORS, DRIVER_SIDE, ENGINE_SPEC, SURVIVAL_SPEC } from './config.js';

// Pre-allocated scratch helpers (Zero GC in render loop)
const _mat4 = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3(1, 1, 1);
const _euler = new THREE.Euler();
const _colLed = new THREE.Color();

const LED_COLORS = {
  off: new THREE.Color(0x1f252b),
  frontDiffOn: new THREE.Color(0xff8c1a),
  rearDiffOn: new THREE.Color(0xff4222),
  lowRangeOn: new THREE.Color(0xf59e0b),
  lightsOn: new THREE.Color(0x2ce37a),
  winchOn: new THREE.Color(0x38bdf8),
  climateOn: new THREE.Color(0x88d4ff),
};

const COMPASS_POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

function normalizePart(geo, vertexColorHex = null) {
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

function mergeParts(parts) {
  if (!parts.length) return new THREE.BufferGeometry();
  const merged = mergeGeometries(parts, false);
  for (let i = 0; i < parts.length; i++) {
    parts[i].dispose();
  }
  if (!merged) {
    throw new Error('Cockpit geometry merge failed: mismatched attributes.');
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Rounded beveled automotive panel primitive — zero raw sharp BoxGeometry inside cabin!
 */
function pushRoundedBox(
  bucket,
  sx,
  sy,
  sz,
  radius,
  segs,
  px,
  py,
  pz,
  rx = 0,
  ry = 0,
  rz = 0,
  colorHex = null
) {
  const safeR = Math.max(0.001, Math.min(radius, sx * 0.44, sy * 0.44, sz * 0.44));
  const g = new RoundedBoxGeometry(sx, sy, sz, segs, safeR);
  if (rx || ry || rz) {
    _euler.set(rx, ry, rz);
    g.applyMatrix4(_mat4.makeRotationFromEuler(_euler));
  }
  g.translate(px, py, pz);
  bucket.push(normalizePart(g, colorHex));
  g.dispose();
}

function pushCyl(bucket, rTop, rBot, h, segs, px, py, pz, rx = 0, ry = 0, rz = 0, colorHex = null) {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, segs);
  if (rx || ry || rz) {
    _euler.set(rx, ry, rz);
    g.applyMatrix4(_mat4.makeRotationFromEuler(_euler));
  }
  g.translate(px, py, pz);
  bucket.push(normalizePart(g, colorHex));
  g.dispose();
}

function pushTubeSeg(bucket, p0, p1, radius, segs = 10, colorHex = null) {
  const dir = new THREE.Vector3().subVectors(p1, p0);
  const len = dir.length();
  if (len < 0.0005) return;
  const g = new THREE.CylinderGeometry(radius, radius, len, segs);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  const mid = new THREE.Vector3().addVectors(p0, p1).multiplyScalar(0.5);
  g.applyMatrix4(new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1)));
  bucket.push(normalizePart(g, colorHex));
  g.dispose();
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/**
 * Sample analytical flat-bottom D-shaped steering wheel curve (outerRadius = 0.185m).
 * t = 0.25 corresponds to 12-o'clock top (+Y), t = 0.75 is flat bottom (-Y).
 */
function sampleFlatBottomWheelPoint(t, outerRadius = 0.185) {
  const ang = t * Math.PI * 2;
  const x = Math.cos(ang) * outerRadius;
  let y = Math.sin(ang) * outerRadius;
  const flatY = -outerRadius * 0.815; // Smooth D-shaped flat bottom chord
  const blendBand = 0.034;
  if (y < flatY + blendBand) {
    const h = Math.max(blendBand - Math.abs(y - flatY), 0) / blendBand;
    y = Math.max(y, flatY) + h * h * blendBand * 0.24;
  }
  return new THREE.Vector3(x, y, 0);
}

/**
 * Builds the 512x220 Modern Wide Digital Instrument Cluster CanvasTexture (15 Hz in Cockpit).
 * Crisp dual-ring digital Speedometer + Tachometer, live Gear (D/N/R + 2H/4H/4L),
 * Tire PSI, Fuel & Rig Health bars, and glowing telltale warning icons.
 */
function createInstrumentClusterRenderer() {
  const width = 512;
  const height = 220;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;

  function drawDigitalRing(
    cx,
    cy,
    r,
    maxVal,
    majorStep,
    value,
    centerText,
    unitLabel,
    redStart,
    accentHex,
    nightMode
  ) {
    const startAngle = Math.PI * 0.78;
    const endAngle = Math.PI * 2.22;
    const span = endAngle - startAngle;
    const clampedVal = Math.min(maxVal, Math.max(0, value));
    const frac = clampedVal / maxVal;

    ctx.save();

    // Subtle brushed dark ring backing
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = '#070a0f';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = nightMode ? '#2b394a' : '#24303e';
    ctx.stroke();

    // Track arc background
    ctx.beginPath();
    ctx.arc(cx, cy, r - 10, startAngle, endAngle);
    ctx.lineWidth = 8;
    ctx.strokeStyle = '#18222e';
    ctx.stroke();

    // Redline zone on tachometer
    if (redStart !== null) {
      const redFrac = redStart / maxVal;
      ctx.beginPath();
      ctx.arc(cx, cy, r - 10, startAngle + span * redFrac, endAngle);
      ctx.lineWidth = 8;
      ctx.strokeStyle = 'rgba(220, 38, 38, 0.42)';
      ctx.stroke();
    }

    // Active illuminated sweep arc
    if (frac > 0.005) {
      const isOverRed = redStart !== null && clampedVal >= redStart;
      ctx.beginPath();
      ctx.arc(cx, cy, r - 10, startAngle, startAngle + span * frac);
      ctx.lineWidth = 8;
      ctx.strokeStyle = isOverRed ? '#ef4444' : accentHex;
      ctx.stroke();
    }

    // Precision tick marks & crisp numerals
    for (let v = 0; v <= maxVal; v += majorStep * 0.5) {
      const tf = v / maxVal;
      const ang = startAngle + span * tf;
      const isMajor = Math.abs(v % majorStep) < 0.001;
      const isRed = redStart !== null && v >= redStart;
      const inner = isMajor ? r - 23 : r - 18;
      const outer = r - 14;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * inner, cy + Math.sin(ang) * inner);
      ctx.lineTo(cx + Math.cos(ang) * outer, cy + Math.sin(ang) * outer);
      ctx.lineWidth = isMajor ? 2.2 : 1.1;
      ctx.strokeStyle = isRed ? '#f87171' : isMajor ? '#d7e3f0' : '#5c6c7d';
      ctx.stroke();

      if (isMajor) {
        const nr = r - 34;
        ctx.fillStyle = isRed ? '#f87171' : '#9fb0c2';
        ctx.font = 'bold 11px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const disp = maxVal >= 1000 ? String(Math.round(v / 1000)) : String(Math.round(v));
        ctx.fillText(disp, cx + Math.cos(ang) * nr, cy + Math.sin(ang) * nr);
      }
    }

    // Bold digital center readout
    ctx.fillStyle = '#f3f7fc';
    ctx.font = 'bold 31px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(centerText, cx, cy - 2);

    ctx.fillStyle = '#7e93a8';
    ctx.font = 'bold 10px sans-serif';
    ctx.fillText(unitLabel, cx, cy + 23);

    ctx.restore();
  }

  function drawTelltale(x, y, w, h, label, active, activeBg, activeFg) {
    drawRoundedRectPath(ctx, x, y, w, h, 3);
    ctx.fillStyle = active ? activeBg : '#11171f';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = active ? activeFg : '#232e3b';
    ctx.stroke();

    ctx.fillStyle = active ? activeFg : '#3f4d5c';
    ctx.font = 'bold 9px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + w * 0.5, y + h * 0.54);
  }

  function render(state) {
    const night = Boolean(state.nightBacklight);
    const speedVal = Math.round(state.speedKmh || 0);
    const rpmVal = state.engineRpm || ENGINE_SPEC.idleRpm;
    const gearLetter = state.gearMode || 'D';
    const tc = state.transferCase || '4H';

    // Deep OLED automotive cluster backing
    const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
    bgGrad.addColorStop(0, '#070a0f');
    bgGrad.addColorStop(1, '#0d131c');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    // Subtle outer hairline frame
    ctx.strokeStyle = night ? '#2e4157' : '#24303d';
    ctx.lineWidth = 2;
    ctx.strokeRect(3, 3, width - 6, height - 6);

    // Left Digital Ring: Speedometer (0–100 km/h)
    drawDigitalRing(
      98,
      114,
      82,
      100,
      20,
      state.speedKmh || 0,
      String(speedVal),
      'KM/H',
      null,
      night ? '#38bdf8' : '#60a5fa',
      night
    );

    // Right Digital Ring: Tachometer (0–5000 RPM)
    drawDigitalRing(
      414,
      114,
      82,
      5000,
      1000,
      rpmVal,
      gearLetter,
      'RPM x1000',
      4000,
      tc === '4L' ? '#f59e0b' : '#38bdf8',
      night
    );

    // Center Multi-Function Telemetry Card
    const cx = 190;
    const cy = 20;
    const cw = 132;
    const ch = 136;
    drawRoundedRectPath(ctx, cx, cy, cw, ch, 6);
    ctx.fillStyle = '#0c121a';
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = '#223040';
    ctx.stroke();

    // Transfer Case Mode + Tire PSI header
    ctx.fillStyle = tc === '4L' ? '#fb923c' : '#e2eef8';
    ctx.font = 'bold 26px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tc, cx + cw * 0.5, cy + 25);

    ctx.fillStyle = '#89a3bd';
    ctx.font = 'bold 11.5px monospace';
    ctx.fillText(`${Math.round(state.tirePsi ?? 28)} PSI`, cx + cw * 0.5, cy + 48);

    // Subtle divider
    ctx.fillStyle = '#1e2c3b';
    ctx.fillRect(cx + 10, cy + 60, cw - 20, 1);

    // Fuel bar
    const fuelPct = Math.min(1, Math.max(0, (state.fuel ?? 100) / SURVIVAL_SPEC.fuelMax));
    const fuelLow = (state.fuel ?? 100) <= SURVIVAL_SPEC.fuelLowThreshold;
    ctx.fillStyle = fuelLow ? '#f87171' : '#8aa2ba';
    ctx.font = 'bold 9.5px monospace';
    ctx.textAlign = 'left';
    ctx.fillText('FUEL', cx + 10, cy + 75);
    ctx.textAlign = 'right';
    ctx.fillText(`${Math.round(fuelPct * 100)}%`, cx + cw - 10, cy + 75);

    ctx.fillStyle = '#16202b';
    ctx.fillRect(cx + 10, cy + 83, cw - 20, 9);
    ctx.fillStyle = fuelLow ? '#ef4444' : '#38bdf8';
    ctx.fillRect(cx + 10, cy + 83, Math.round((cw - 20) * fuelPct), 9);

    // Rig Durability bar
    const hpPct = Math.min(1, Math.max(0, (state.durability ?? 100) / SURVIVAL_SPEC.durabilityMax));
    const hpCrit = (state.durability ?? 100) < SURVIVAL_SPEC.criticalThreshold;
    const hpWarn = (state.durability ?? 100) < SURVIVAL_SPEC.damagedThreshold;
    ctx.fillStyle = hpCrit ? '#f87171' : hpWarn ? '#fbbf24' : '#8aa2ba';
    ctx.textAlign = 'left';
    ctx.fillText('RIG', cx + 10, cy + 108);
    ctx.textAlign = 'right';
    ctx.fillText(`${Math.round(hpPct * 100)}%`, cx + cw - 10, cy + 108);

    ctx.fillStyle = '#16202b';
    ctx.fillRect(cx + 10, cy + 116, cw - 20, 9);
    ctx.fillStyle = hpCrit ? '#ef4444' : hpWarn ? '#f59e0b' : '#22c55e';
    ctx.fillRect(cx + 10, cy + 116, Math.round((cw - 20) * hpPct), 9);

    // Lower Center Telltale Warning Strip (2x3 crisp badges)
    const bw = 42;
    const bh = 18;
    const row1 = 166;
    const row2 = 190;
    const colA = 190;
    const colB = 235;
    const colC = 280;

    drawTelltale(colA, row1, bw, bh, 'F-LCK', Boolean(state.frontDiffLocked), '#4a2008', '#ff942e');
    drawTelltale(colB, row1, bw, bh, 'R-LCK', Boolean(state.rearDiffLocked), '#4a120a', '#ff4d36');
    drawTelltale(colC, row1, bw, bh, 'LIGHT', Boolean(state.lightsEnabled), '#0a3822', '#34e87e');

    drawTelltale(colA, row2, bw, bh, 'WINCH', Boolean(state.winchAttached), '#0e2f4a', '#38bdf8');
    drawTelltale(colB, row2, bw, bh, 'FUEL!', fuelLow, '#4f0c0c', '#ff4545');
    const snorkOn = Boolean(state.hydrolocked || state.snorkelWarning);
    drawTelltale(
      colC,
      row2,
      bw,
      bh,
      state.hydrolocked ? 'HYDRO' : 'SNORK',
      snorkOn,
      state.hydrolocked ? '#5c0808' : '#4a2f08',
      state.hydrolocked ? '#ff3b3b' : '#fbbf24'
    );

    texture.needsUpdate = true;
  }

  return {
    texture,
    render,
    dispose: () => texture.dispose(),
  };
}

/**
 * Builds the 512x320 Floating Landscape Center Infotainment Tablet CanvasTexture (15 Hz in Cockpit).
 * Dark modern 4x4 off-road UI (#0c1117):
 *  - Top bar: Live Compass Heading, Next Checkpoint Distance, Time & Weather icon
 *  - Left card: Clean vector 4x4 Chassis Pitch & Roll wireframe SUV inclinometers
 *  - Right card: Live 4-wheel drivetrain & diff-lock axle diagram (glowing amber when locked/4x4)
 */
function createInfotainmentRenderer() {
  const width = 512;
  const height = 320;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;

  function drawVectorSuvFront(cx, cy, tiltRad, strokeCol) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(tiltRad);

    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Tires
    ctx.fillStyle = 'rgba(20, 28, 38, 0.85)';
    drawRoundedRectPath(ctx, -38, 5, 13, 22, 3);
    ctx.fill();
    ctx.stroke();
    drawRoundedRectPath(ctx, 25, 5, 13, 22, 3);
    ctx.fill();
    ctx.stroke();

    // Axle & differential pumpkin
    ctx.beginPath();
    ctx.moveTo(-25, 16);
    ctx.lineTo(25, 16);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 16, 4.5, 0, Math.PI * 2);
    ctx.stroke();

    // Lower body & bumper
    drawRoundedRectPath(ctx, -34, -10, 68, 17, 4);
    ctx.fill();
    ctx.stroke();

    // Greenhouse cabin trapezoid
    ctx.beginPath();
    ctx.moveTo(-27, -10);
    ctx.lineTo(-22, -28);
    ctx.lineTo(22, -28);
    ctx.lineTo(27, -10);
    ctx.closePath();
    ctx.stroke();

    // Roof rack hairline + round headlights
    ctx.beginPath();
    ctx.moveTo(-20, -32);
    ctx.lineTo(20, -32);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-23, -2, 3.8, 0, Math.PI * 2);
    ctx.arc(23, -2, 3.8, 0, Math.PI * 2);
    ctx.stroke();

    ctx.restore();
  }

  function drawVectorSuvSide(cx, cy, tiltRad, strokeCol) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(tiltRad);

    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Front & rear wheels
    ctx.fillStyle = 'rgba(20, 28, 38, 0.9)';
    [-26, 26].forEach((wx) => {
      ctx.beginPath();
      ctx.arc(wx, 14, 11.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(wx, 14, 4.5, 0, Math.PI * 2);
      ctx.stroke();
    });

    // Crisp side-elevation 4x4 body outline (hood left, cargo right)
    ctx.beginPath();
    ctx.moveTo(-44, 8);
    ctx.lineTo(-44, -6);
    ctx.lineTo(-20, -8);
    ctx.lineTo(-10, -26);
    ctx.lineTo(38, -26);
    ctx.lineTo(42, -6);
    ctx.lineTo(42, 8);
    ctx.lineTo(37, 8);
    ctx.moveTo(14, 8);
    ctx.lineTo(-14, 8);
    ctx.moveTo(-37, 8);
    ctx.lineTo(-44, 8);
    ctx.stroke();

    // Window beltline + B/C pillars
    ctx.beginPath();
    ctx.moveTo(-17, -9);
    ctx.lineTo(37, -9);
    ctx.moveTo(3, -26);
    ctx.lineTo(3, -9);
    ctx.moveTo(22, -26);
    ctx.lineTo(22, -9);
    ctx.stroke();

    // Rear spare wheel silhouette
    drawRoundedRectPath(ctx, 42, -14, 6, 19, 2);
    ctx.stroke();

    ctx.restore();
  }

  function drawTiltArc(cx, cy, r) {
    ctx.save();
    ctx.strokeStyle = '#243447';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI * 0.25, Math.PI * 0.25);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, r, Math.PI * 0.75, Math.PI * 1.25);
    ctx.stroke();

    // Horizon zero line
    ctx.strokeStyle = 'rgba(120, 152, 184, 0.35)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(cx - r - 6, cy + 16);
    ctx.lineTo(cx + r + 6, cy + 16);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  function formatWeatherBadge(timePreset, weatherPreset) {
    const t = String(timePreset || 'AFTERNOON').toUpperCase();
    const w = String(weatherPreset || 'CLEAR').toUpperCase();
    const icon =
      w === 'RAIN' ? 'RAIN' : w === 'FOG' ? 'FOG' : w === 'CLOUDY' ? 'CLDY' : t === 'NIGHT' ? 'NIGHT' : 'CLEAR';
    const timeShort = t === 'MORNING' ? 'AM' : t === 'EVENING' ? 'DUSK' : t === 'NIGHT' ? 'PM' : 'DAY';
    return `${timeShort} · ${icon}`;
  }

  function render(state) {
    // Rich dark luxury off-road UI background
    const bg = ctx.createLinearGradient(0, 0, 0, height);
    bg.addColorStop(0, '#0b1016');
    bg.addColorStop(1, '#101822');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Outer thin illuminated UI frame
    ctx.strokeStyle = '#243447';
    ctx.lineWidth = 2;
    ctx.strokeRect(2, 2, width - 4, height - 4);

    // -------------------------------------------------------------------------
    // Top Navigation / Status Header Bar (Compass + Checkpoint + Time/Weather)
    // -------------------------------------------------------------------------
    ctx.fillStyle = '#090e14';
    ctx.fillRect(4, 4, width - 8, 44);
    ctx.fillStyle = '#1f2e40';
    ctx.fillRect(4, 48, width - 8, 1.5);

    const heading = ((Math.round(state.headingDeg || 0) % 360) + 360) % 360;
    const cardinal = COMPASS_POINTS[Math.round(heading / 45) % 8];
    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 14px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`HDG ${cardinal} ${String(heading).padStart(3, '0')}°`, 16, 26);

    // Center Checkpoint Distance pill
    const cpLabel = state.checkpointLabel || 'CP 1';
    const cpDist = Math.max(0, Math.round(state.checkpointDistM ?? 0));
    drawRoundedRectPath(ctx, 166, 11, 184, 28, 6);
    ctx.fillStyle = '#122030';
    ctx.fill();
    ctx.strokeStyle = '#2c4866';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#f1f5f9';
    ctx.font = 'bold 12px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`${cpLabel} · ${cpDist}m`, 258, 26);

    // Right Weather / Time Badge
    ctx.fillStyle = '#cbd5e1';
    ctx.font = 'bold 12px monospace';
    ctx.textAlign = 'right';
    ctx.fillText(formatWeatherBadge(state.timePreset, state.weatherPreset), width - 16, 26);

    // -------------------------------------------------------------------------
    // Left Card: Clean Vector 4x4 Chassis Pitch & Roll Inclinometers
    // -------------------------------------------------------------------------
    drawRoundedRectPath(ctx, 12, 60, 266, 248, 8);
    ctx.fillStyle = '#0e151e';
    ctx.fill();
    ctx.strokeStyle = '#203042';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = '#7e96ae';
    ctx.font = 'bold 10.5px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('CHASSIS ATTITUDE · 4x4 TELEMETRY', 24, 78);

    const rollDeg = state.rollDeg || 0;
    const pitchDeg = state.pitchDeg || 0;
    const absRoll = Math.abs(rollDeg);
    const absPitch = Math.abs(pitchDeg);
    const rollCol = absRoll >= 35 ? '#ef4444' : absRoll >= 24 ? '#f59e0b' : '#5eead4';
    const pitchCol = absPitch >= 35 ? '#ef4444' : absPitch >= 24 ? '#f59e0b' : '#5eead4';

    // Top sub-panel: ROLL (Front SUV Wireframe)
    drawTiltArc(110, 134, 48);
    drawVectorSuvFront(110, 134, THREE.MathUtils.degToRad(THREE.MathUtils.clamp(rollDeg, -45, 45)), rollCol);

    ctx.fillStyle = '#7c92a8';
    ctx.font = 'bold 10px monospace';
    ctx.textAlign = 'right';
    ctx.fillText('ROLL', 262, 118);
    ctx.fillStyle = rollCol;
    ctx.font = 'bold 24px monospace';
    ctx.fillText(`${Math.round(absRoll)}°`, 262, 144);

    // Divider between Roll & Pitch
    ctx.fillStyle = '#1b2938';
    ctx.fillRect(24, 184, 242, 1);

    // Bottom sub-panel: PITCH (Side SUV Wireframe)
    drawTiltArc(110, 242, 48);
    drawVectorSuvSide(110, 242, THREE.MathUtils.degToRad(THREE.MathUtils.clamp(pitchDeg, -45, 45)), pitchCol);

    ctx.fillStyle = '#7c92a8';
    ctx.font = 'bold 10px monospace';
    ctx.textAlign = 'right';
    ctx.fillText('PITCH', 262, 226);
    ctx.fillStyle = pitchCol;
    ctx.font = 'bold 24px monospace';
    ctx.fillText(`${Math.round(absPitch)}°`, 262, 252);

    // -------------------------------------------------------------------------
    // Right Card: Live 4-Wheel Drivetrain & Diff-Lock Axle Diagram
    // -------------------------------------------------------------------------
    drawRoundedRectPath(ctx, 290, 60, 210, 248, 8);
    ctx.fillStyle = '#0e151e';
    ctx.fill();
    ctx.strokeStyle = '#203042';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = '#7e96ae';
    ctx.font = 'bold 10.5px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('DRIVETRAIN & LOCKS', 302, 78);

    const tc = state.transferCase || '4H';
    const is4wd = tc === '4H' || tc === '4L';
    const fLock = Boolean(state.frontDiffLocked);
    const rLock = Boolean(state.rearDiffLocked);

    const dx = 395;
    const frontY = 128;
    const centerY = 178;
    const rearY = 228;

    const inactiveCol = '#334457';
    const driveAmber = '#f59e0b';
    const lockHot = '#ff5a26';

    // Subtle chassis rail outline
    ctx.strokeStyle = '#1c2a38';
    ctx.lineWidth = 2;
    drawRoundedRectPath(ctx, dx - 34, frontY - 22, 68, rearY - frontY + 44, 10);
    ctx.stroke();

    // Center driveshafts (front lights up in 4H/4L, rear always driven)
    ctx.lineWidth = 4;
    ctx.strokeStyle = is4wd ? driveAmber : inactiveCol;
    ctx.beginPath();
    ctx.moveTo(dx, frontY);
    ctx.lineTo(dx, centerY);
    ctx.stroke();

    ctx.strokeStyle = driveAmber;
    ctx.beginPath();
    ctx.moveTo(dx, centerY);
    ctx.lineTo(dx, rearY);
    ctx.stroke();

    // Front & Rear solid axle shafts
    ctx.strokeStyle = fLock ? lockHot : is4wd ? driveAmber : inactiveCol;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(dx - 44, frontY);
    ctx.lineTo(dx + 44, frontY);
    ctx.stroke();

    ctx.strokeStyle = rLock ? lockHot : driveAmber;
    ctx.beginPath();
    ctx.moveTo(dx - 44, rearY);
    ctx.lineTo(dx + 44, rearY);
    ctx.stroke();

    // 4 Wheels (glow amber border when powered)
    const drawWheelIcon = (wx, wy, powered, locked) => {
      drawRoundedRectPath(ctx, wx - 11, wy - 19, 22, 38, 5);
      ctx.fillStyle = locked ? '#3b170b' : powered ? '#2b200e' : '#141d26';
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = locked ? lockHot : powered ? driveAmber : '#445569';
      ctx.stroke();
    };
    drawWheelIcon(dx - 48, frontY, is4wd, fLock);
    drawWheelIcon(dx + 48, frontY, is4wd, fLock);
    drawWheelIcon(dx - 48, rearY, true, rLock);
    drawWheelIcon(dx + 48, rearY, true, rLock);

    // Front Diff Pumpkin
    ctx.beginPath();
    ctx.arc(dx, frontY, 10, 0, Math.PI * 2);
    ctx.fillStyle = fLock ? lockHot : '#182430';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = fLock ? '#ffd0a6' : is4wd ? driveAmber : '#475a6e';
    ctx.stroke();

    // Center Transfer Case Box
    drawRoundedRectPath(ctx, dx - 18, centerY - 12, 36, 24, 5);
    ctx.fillStyle = tc === '4L' ? '#5c2808' : is4wd ? '#3d2809' : '#182430';
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = is4wd ? driveAmber : '#556a80';
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 11px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tc, dx, centerY + 1);

    // Rear Diff Pumpkin
    ctx.beginPath();
    ctx.arc(dx, rearY, 10, 0, Math.PI * 2);
    ctx.fillStyle = rLock ? lockHot : '#182430';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = rLock ? '#ffd0a6' : driveAmber;
    ctx.stroke();

    // Bottom status pills inside right card (F-LOCK / R-LOCK / PSI)
    const drawMiniPill = (px, py, pw, text, active, fg, bgHex) => {
      drawRoundedRectPath(ctx, px, py, pw, 20, 4);
      ctx.fillStyle = active ? bgHex : '#131c26';
      ctx.fill();
      ctx.strokeStyle = active ? fg : '#273748';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = active ? fg : '#5d7186';
      ctx.font = 'bold 9.5px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(text, px + pw * 0.5, py + 11);
    };
    drawMiniPill(302, 276, 58, 'F-LOCK', fLock, '#ff9a3c', '#451d07');
    drawMiniPill(366, 276, 58, 'R-LOCK', rLock, '#ff5b3c', '#451209');
    drawMiniPill(430, 276, 58, `${Math.round(state.tirePsi ?? 28)}PSI`, true, '#7dd3fc', '#10283d');

    texture.needsUpdate = true;
  }

  return {
    texture,
    render,
    dispose: () => texture.dispose(),
  };
}

/**
 * Rebuilt Modern Luxury-Offroad 4x4 Cabin Interior (LHD default via DRIVER_SIDE = -1):
 *  - Zero raw BoxGeometry inside cabin (RoundedBoxGeometry + cylinders + TubeGeometry throughout)
 *  - Authentic PBR materials: matteLeather, softDarkPlastic, brushedSilver, pianoBlack, seatQuilt, headliner
 *  - Subtle interior ceiling PointLight (0.45, 2.2m, castShadow=false, active ONLY in COCKPIT view)
 *  - Multi-layer dash pad, recessed wide digital cluster (512x220), floating center infotainment tablet (512x320),
 *    vertical corner & twin center brushed-silver AC vents, passenger tray & grab handle,
 *    dual-row physical switch bank with chunky silver rotary collars + 6 live LEDs,
 *    sculpted pistol-grip gear selector (D/N/R), flat-bottom 3-spoke steering wheel (±420°),
 *    molded overhead dome console & slim rounded rearview mirror, A-pillar & door grab handles,
 *    and honeycomb-quilted bucket seats with auto-hidden driver headrest.
 *
 * Draw Call Breakdown (13 in Chase, 12 in Cockpit -> full vehicle strictly < 38 DCs!):
 *   1. Cabin_MatteLeather
 *   2. Cabin_SoftDarkPlastic
 *   3. Cabin_BrushedSilver
 *   4. Cabin_PianoBlack
 *   5. Cabin_SeatQuilt
 *   6. Cabin_Headliner
 *   7. Cabin_DriverHeadrest (hidden in COCKPIT)
 *   8. Cabin_SteeringWheel_Leather (child of Cabin_SteeringWheel group)
 *   9. Cabin_SteeringWheel_Silver  (child of Cabin_SteeringWheel group)
 *  10. Cabin_InstrumentCluster     (512x220 live CanvasTexture)
 *  11. Cabin_InfotainmentScreen    (512x320 live CanvasTexture, clearcoat glass)
 *  12. Cabin_GearSelector          (sculpted pistol-grip shifter, pivots D/N/R)
 *  13. Cabin_EmissiveSwitches_Instanced (6 glowing LED indicator dots)
 */
export function createCockpitInterior(chassisGroup, textures, sillY) {
  const ly = (worldY) => worldY - sillY;
  const side = DRIVER_SIDE; // -1 = Left-Hand Drive (default), +1 = Right-Hand Drive
  const driverX = 0.39 * side;
  const passX = -0.39 * side;

  const cabinGroup = new THREE.Group();
  cabinGroup.name = 'Cabin_InteriorRoot';
  chassisGroup.add(cabinGroup);

  const disposables = [];
  const leatherTex = textures.interiorLeather || null;
  const silverTex = textures.brushedSilver || null;
  const quiltTex = textures.seatQuilt || null;

  // ---------------------------------------------------------------------------
  // Realistic Automotive Interior PBR Materials
  // ---------------------------------------------------------------------------
  const matteLeatherMat = new THREE.MeshStandardMaterial({
    color: 0x1c1e21,
    normalMap: leatherTex?.normalMap || null,
    normalScale: new THREE.Vector2(0.62, 0.62),
    roughnessMap: leatherTex?.roughnessMap || null,
    roughness: 0.84,
    metalness: 0.04,
    envMapIntensity: 0.72,
  });

  const softDarkPlasticMat = new THREE.MeshStandardMaterial({
    color: 0x24272c,
    normalMap: leatherTex?.normalMap || null,
    normalScale: new THREE.Vector2(0.22, 0.22),
    roughness: 0.66,
    metalness: 0.08,
    envMapIntensity: 0.78,
  });

  const brushedSilverMat = new THREE.MeshStandardMaterial({
    color: 0xb8bec6,
    normalMap: silverTex?.normalMap || null,
    normalScale: new THREE.Vector2(0.35, 0.35),
    roughnessMap: silverTex?.roughnessMap || null,
    metalness: 0.82,
    roughness: 0.28,
    envMapIntensity: 1.15,
  });

  const pianoBlackMat = new THREE.MeshPhysicalMaterial({
    color: 0x0c0e11,
    roughness: 0.1,
    metalness: 0.15,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    envMapIntensity: 1.25,
  });

  const seatQuiltMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: quiltTex?.map || null,
    normalMap: quiltTex?.normalMap || null,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughness: 0.78,
    metalness: 0.04,
    envMapIntensity: 0.65,
  });

  const headlinerMat = new THREE.MeshStandardMaterial({
    color: 0x3b3f44,
    roughness: 0.94,
    metalness: 0.02,
    envMapIntensity: 0.45,
  });

  const clusterRenderer = createInstrumentClusterRenderer();
  const clusterMat = new THREE.MeshStandardMaterial({
    map: clusterRenderer.texture,
    emissive: new THREE.Color(0xdcebff),
    emissiveMap: clusterRenderer.texture,
    emissiveIntensity: 0.72,
    roughness: 0.16,
    metalness: 0.04,
  });

  const infotainmentRenderer = createInfotainmentRenderer();
  const infotainmentMat = new THREE.MeshPhysicalMaterial({
    map: infotainmentRenderer.texture,
    emissive: new THREE.Color(0xe6f2ff),
    emissiveMap: infotainmentRenderer.texture,
    emissiveIntensity: 0.82,
    roughness: 0.08,
    metalness: 0.05,
    clearcoat: 0.9,
    clearcoatRoughness: 0.05,
    envMapIntensity: 0.9,
  });

  const emissiveSwitchMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
  });

  // Subtle Cabin Ceiling Fill Light (active ONLY in COCKPIT view so dash bevels & silver trim read crisply)
  const cabinLight = new THREE.PointLight(0xdce4ee, 0.45, 2.2, 1.4);
  cabinLight.name = 'Cabin_CeilingLight';
  cabinLight.position.set(0, ly(1.86), -0.08);
  cabinLight.castShadow = false;
  cabinLight.visible = false;
  cabinGroup.add(cabinLight);

  disposables.push(
    matteLeatherMat,
    softDarkPlasticMat,
    brushedSilverMat,
    pianoBlackMat,
    seatQuiltMat,
    headlinerMat,
    clusterRenderer,
    clusterMat,
    infotainmentRenderer,
    infotainmentMat,
    emissiveSwitchMat
  );

  // ---------------------------------------------------------------------------
  // 1. Sculpted Static Cabin Buckets (Strictly RoundedBoxGeometry / Cylinders / Tubes)
  // ---------------------------------------------------------------------------
  const leatherParts = [];
  const plasticParts = [];
  const silverParts = [];
  const pianoParts = [];
  const quiltParts = [];
  const headlinerParts = [];

  const yBelt = 1.38;
  const yRoof = 1.94;
  const aBaseZ = -0.86;
  const aTopZ = -0.51;
  const cabinWBot = 1.76;
  const cabinWTop = 1.58;

  // --- A. Multi-Tiered Sculpted Matte-Leather Upper Dash & Instrument Hood ---
  // Broad upper dash pad sweeping across windshield cowl
  pushRoundedBox(leatherParts, 1.62, 0.085, 0.35, 0.028, 3, 0, ly(1.318), -0.68);
  // Sculpted stitched mid-tier dash brow stepping cleanly beneath upper pad
  pushRoundedBox(leatherParts, 1.6, 0.19, 0.24, 0.024, 2, 0, ly(1.19), -0.64);
  // Lower contoured knee bolster & firewall kickboard + cabin floor pan
  pushRoundedBox(plasticParts, 1.58, 0.14, 0.14, 0.02, 2, 0, ly(1.04), -0.68, 0.18, 0, 0);
  pushRoundedBox(plasticParts, 1.64, 0.04, 2.68, 0.01, 2, 0, ly(0.81), 0.54);
  pushRoundedBox(plasticParts, 1.6, 0.36, 0.05, 0.012, 2, 0, ly(0.98), -0.84, 0.28, 0, 0);

  // Driver Recessed Instrument Binnacle Hood (sculpted rounded brow over digital cluster)
  pushRoundedBox(leatherParts, 0.48, 0.04, 0.23, 0.018, 3, driverX, ly(1.448), -0.62, -0.07, 0, 0);
  pushRoundedBox(leatherParts, 0.044, 0.15, 0.22, 0.016, 2, driverX - 0.224, ly(1.365), -0.62, 0, 0, 0.1);
  pushRoundedBox(leatherParts, 0.044, 0.15, 0.22, 0.016, 2, driverX + 0.224, ly(1.365), -0.62, 0, 0, -0.1);
  pushRoundedBox(plasticParts, 0.44, 0.14, 0.04, 0.01, 2, driverX, ly(1.35), -0.7);
  // Subtle brushed-silver inner trim accent along lower binnacle lip
  pushRoundedBox(silverParts, 0.4, 0.008, 0.014, 0.003, 2, driverX, ly(1.278), -0.6);

  // Passenger-Side Flat Dash Utility Tray + Thick Matte-Leather & Brushed-Silver Grab Handle
  pushRoundedBox(plasticParts, 0.46, 0.024, 0.16, 0.008, 2, passX, ly(1.345), -0.66); // Recessed utility tray floor
  pushRoundedBox(leatherParts, 0.48, 0.032, 0.024, 0.01, 2, passX, ly(1.362), -0.585); // Raised front tray lip
  // Thick horizontal passenger grab bar (leather-wrapped center + brushed-silver end caps)
  pushTubeSeg(
    leatherParts,
    new THREE.Vector3(passX - 0.14, ly(1.255), -0.475),
    new THREE.Vector3(passX + 0.14, ly(1.255), -0.475),
    0.019,
    12
  );
  [-0.175, 0.175].forEach((gx) => {
    pushRoundedBox(silverParts, 0.056, 0.044, 0.072, 0.012, 2, passX + gx, ly(1.255), -0.505);
  });
  // Glovebox sculpted panel & subtle silver latch bar
  pushRoundedBox(leatherParts, 0.46, 0.14, 0.03, 0.012, 2, passX, ly(1.135), -0.525);
  pushRoundedBox(silverParts, 0.075, 0.014, 0.016, 0.004, 2, passX - 0.14 * side, ly(1.185), -0.51);

  // --- B. Vertical Outer Corner AC Vents & Twin Center Horizontal AC Vents (Brushed Silver Bezels) ---
  [-0.71, 0.71].forEach((vx) => {
    const vy = ly(1.265);
    const vz = -0.54;
    // Outer brushed-silver tall vertical bezel surround
    pushRoundedBox(silverParts, 0.088, 0.145, 0.024, 0.012, 2, vx, vy, vz, 0, -Math.sign(vx) * 0.12, 0);
    // Dark recessed vent cavity + 5 horizontal louvers
    pushRoundedBox(plasticParts, 0.068, 0.125, 0.022, 0.008, 2, vx, vy, vz + 0.004, 0, -Math.sign(vx) * 0.12, 0);
    for (let l = -2; l <= 2; l++) {
      pushRoundedBox(
        plasticParts,
        0.058,
        0.007,
        0.022,
        0.002,
        1,
        vx,
        vy + l * 0.02,
        vz + 0.01,
        0,
        -Math.sign(vx) * 0.12,
        0
      );
    }
    // Center chrome airflow toggle tab
    pushRoundedBox(silverParts, 0.014, 0.018, 0.012, 0.003, 1, vx, vy, vz + 0.018);
  });

  // Twin Center Horizontal AC Vents directly beneath the floating infotainment tablet
  [-0.085, 0.085].forEach((vx) => {
    const vy = ly(1.242);
    const vz = -0.522;
    pushRoundedBox(silverParts, 0.132, 0.056, 0.022, 0.01, 2, vx, vy, vz, -0.06, 0, 0);
    pushRoundedBox(plasticParts, 0.114, 0.04, 0.022, 0.006, 2, vx, vy, vz + 0.003, -0.06, 0, 0);
    for (let l = -1; l <= 1; l++) {
      pushRoundedBox(plasticParts, 0.104, 0.006, 0.022, 0.002, 1, vx, vy + l * 0.011, vz + 0.008, -0.06, 0, 0);
    }
    // Central chrome vent slider tab
    pushRoundedBox(silverParts, 0.018, 0.014, 0.012, 0.003, 1, vx, vy, vz + 0.016, -0.06, 0, 0);
  });

  // --- C. Floating Center Infotainment Tablet Bezel & Mounting Pedestal (0.30m × 0.18m screen) ---
  const screenPos = new THREE.Vector3(0, ly(1.385), -0.555);
  const screenTiltX = -0.08;
  const screenCantY = 0.055 * side; // Subtle ergonomic cant toward driver
  // Tapered matte-black pedestal rising from center dash into back of tablet
  pushRoundedBox(plasticParts, 0.14, 0.09, 0.06, 0.014, 2, 0, ly(1.335), -0.585);
  // Thin rounded brushed-silver rear shell trim frame
  pushRoundedBox(
    silverParts,
    0.324,
    0.202,
    0.012,
    0.009,
    3,
    screenPos.x,
    screenPos.y,
    screenPos.z - 0.007,
    screenTiltX,
    screenCantY,
    0
  );
  // Rounded glossy piano-black bezel framing the floating tablet
  pushRoundedBox(
    pianoParts,
    0.318,
    0.196,
    0.015,
    0.008,
    3,
    screenPos.x,
    screenPos.y,
    screenPos.z - 0.003,
    screenTiltX,
    screenCantY,
    0
  );

  // --- D. Dual-Row Tactile Physical Switch Bank & Chunky Brushed-Silver Rotary Collars ---
  // Center HVAC / Off-Road switch stack housing
  pushRoundedBox(pianoParts, 0.31, 0.19, 0.09, 0.016, 2, 0, ly(1.148), -0.54, -0.14, 0, 0);
  // Upper row: Two chunky knurled brushed-silver rotary climate collars flanking recessed climate buttons
  [-0.108, 0.108].forEach((kx) => {
    pushCyl(silverParts, 0.025, 0.027, 0.024, 18, kx, ly(1.182), -0.495, Math.PI / 2 - 0.14, 0, 0);
    pushCyl(pianoParts, 0.018, 0.018, 0.027, 16, kx, ly(1.182), -0.494, Math.PI / 2 - 0.14, 0, 0);
  });
  // 4 sculpted physical climate/mode keys between the rotary dials
  for (let i = 0; i < 4; i++) {
    const bx = -0.054 + i * 0.036;
    pushRoundedBox(plasticParts, 0.028, 0.022, 0.016, 0.004, 2, bx, ly(1.182), -0.497, -0.14, 0, 0);
  }
  // Thin brushed-silver horizontal divider accent bar between upper & lower switch banks
  pushRoundedBox(silverParts, 0.26, 0.007, 0.012, 0.002, 1, 0, ly(1.152), -0.494, -0.14, 0, 0);

  // Lower row: 6 physical off-road toggle switches (F-Lock, R-Lock, 4L, Lights, Winch, Climate)
  const switchRowXs = [-0.105, -0.063, -0.021, 0.021, 0.063, 0.105];
  const switchRowY = ly(1.116);
  const switchRowZ = -0.488;
  switchRowXs.forEach((sx) => {
    pushRoundedBox(plasticParts, 0.032, 0.032, 0.018, 0.005, 2, sx, switchRowY, switchRowZ, -0.14, 0, 0);
    pushRoundedBox(silverParts, 0.034, 0.005, 0.018, 0.002, 1, sx, switchRowY - 0.014, switchRowZ + 0.004, -0.14, 0, 0);
  });

  // --- E. Raised Center Console, Brushed-Silver U-Surround, Piano-Black Deck, Cupholders & Armrest ---
  // Main matte-leather console spine sweeping from dash to rear armrest
  pushRoundedBox(leatherParts, 0.32, 0.25, 0.98, 0.028, 2, 0, ly(0.96), -0.02);
  // Glossy piano-black shift & cupholder deck plate
  pushRoundedBox(pianoParts, 0.25, 0.022, 0.56, 0.008, 2, 0, ly(1.084), -0.2);
  // Brushed-silver U-shaped perimeter console trim rails (left, right, rear bridge)
  [-0.132, 0.132].forEach((rx) => {
    pushRoundedBox(silverParts, 0.016, 0.028, 0.58, 0.006, 2, rx, ly(1.088), -0.2);
  });
  pushRoundedBox(silverParts, 0.28, 0.026, 0.018, 0.006, 2, 0, ly(1.088), 0.088);

  // Sculpted Gated Shifter Surround Base + Adjacent 4x4 Drive-Mode Rotary Dial
  const shifterX = 0.048 * side;
  const shifterBaseY = ly(1.095);
  const shifterBaseZ = -0.29;
  pushRoundedBox(silverParts, 0.095, 0.014, 0.155, 0.006, 2, shifterX, shifterBaseY, shifterBaseZ);
  pushRoundedBox(leatherParts, 0.072, 0.035, 0.12, 0.012, 2, shifterX, shifterBaseY + 0.012, shifterBaseZ);

  // Knurled 4x4 Transfer Case Mode Dial beside shifter (-0.065 * side)
  const modeDialX = -0.065 * side;
  pushCyl(silverParts, 0.03, 0.033, 0.022, 18, modeDialX, ly(1.102), -0.27);
  pushCyl(pianoParts, 0.022, 0.022, 0.025, 16, modeDialX, ly(1.104), -0.27);

  // Dual Recessed Cupholders with Brushed-Silver Accent Rings
  [-0.056, 0.056].forEach((cx) => {
    pushCyl(silverParts, 0.044, 0.044, 0.008, 18, cx, ly(1.094), -0.045);
    pushCyl(plasticParts, 0.038, 0.035, 0.026, 16, cx, ly(1.086), -0.045);
  });

  // Lush Padded Matte-Leather Center Armrest Lid
  pushRoundedBox(leatherParts, 0.29, 0.115, 0.44, 0.032, 3, 0, ly(1.148), 0.27);
  pushRoundedBox(silverParts, 0.07, 0.012, 0.018, 0.004, 1, 0, ly(1.132), 0.048); // Armrest latch

  // --- F. Driver Footwell Pedals (Brushed Aluminum Sport Pads) ---
  pushRoundedBox(silverParts, 0.046, 0.095, 0.014, 0.004, 2, driverX + 0.11 * side, ly(0.92), -0.72, -0.35, 0, 0);
  pushRoundedBox(silverParts, 0.076, 0.072, 0.014, 0.004, 2, driverX, ly(0.935), -0.71, -0.35, 0, 0);
  pushRoundedBox(plasticParts, 0.056, 0.078, 0.016, 0.005, 2, driverX - 0.12 * side, ly(0.935), -0.71, -0.35, 0, 0);

  // --- G. Steering Column Shroud & Control Stalks ---
  // Steering wheel center at (driverX, ly(1.325), -0.32) -> exact 0.52m in front of driver eye at z = 0.20!
  const wheelPos = new THREE.Vector3(driverX, ly(1.325), -0.32);
  const wheelTiltX = THREE.MathUtils.degToRad(22); // Exact 22° ergonomic column tilt
  pushCyl(
    plasticParts,
    0.048,
    0.058,
    0.29,
    14,
    driverX,
    wheelPos.y - 0.045,
    wheelPos.z - 0.12,
    Math.PI / 2 + wheelTiltX,
    0,
    0
  );
  // Indicator & wiper stalks flanking steering column
  [-1, 1].forEach((s) => {
    pushTubeSeg(
      plasticParts,
      new THREE.Vector3(driverX + s * 0.036, wheelPos.y - 0.012, wheelPos.z - 0.068),
      new THREE.Vector3(driverX + s * 0.165, wheelPos.y + 0.022, wheelPos.z - 0.074),
      0.0075,
      8
    );
    pushCyl(
      silverParts,
      0.009,
      0.009,
      0.016,
      10,
      driverX + s * 0.156,
      wheelPos.y + 0.02,
      wheelPos.z - 0.073,
      0,
      0,
      Math.PI / 2 - s * 0.2
    );
  });

  // --- H. Overhead Dome Console, Sleek Rounded Rearview Mirror, Visors, Pillars & Door Cards ---
  // Roof Headliner Panel
  pushRoundedBox(headlinerParts, cabinWTop - 0.05, 0.026, 2.56, 0.01, 2, 0, ly(yRoof - 0.038), 0.8);
  // Molded Overhead Dome-Light, Sunglass & ADAS Sensor Console at top-center of windshield
  pushRoundedBox(plasticParts, 0.24, 0.046, 0.22, 0.016, 3, 0, ly(yRoof - 0.054), aTopZ + 0.12);
  pushRoundedBox(headlinerParts, 0.085, 0.012, 0.055, 0.004, 2, 0, ly(yRoof - 0.076), aTopZ + 0.14); // Dome diffuser
  pushRoundedBox(silverParts, 0.095, 0.006, 0.065, 0.002, 1, 0, ly(yRoof - 0.072), aTopZ + 0.14);
  // Sleek Sensor Housing behind rearview mirror
  pushRoundedBox(plasticParts, 0.095, 0.072, 0.08, 0.016, 2, 0, ly(yRoof - 0.075), aTopZ + 0.02, 0.35, 0, 0);

  // Folded Sculpted Sun Visors
  [-0.38, 0.38].forEach((vx) => {
    pushRoundedBox(headlinerParts, 0.44, 0.018, 0.145, 0.008, 2, vx, ly(yRoof - 0.07), aTopZ + 0.045, 0.44, 0, 0);
  });

  // Slim Dark-Charcoal Rounded-Rectangle Rearview Mirror on Slender Stalk
  pushTubeSeg(
    plasticParts,
    new THREE.Vector3(0, ly(yRoof - 0.082), aTopZ + 0.025),
    new THREE.Vector3(0, ly(1.795), aTopZ + 0.045),
    0.008,
    8
  );
  pushRoundedBox(plasticParts, 0.215, 0.054, 0.018, 0.012, 3, 0, ly(1.795), aTopZ + 0.052);
  pushRoundedBox(silverParts, 0.202, 0.044, 0.004, 0.009, 2, 0, ly(1.795), aTopZ + 0.062);

  // Inner A/B/C Pillars, A-Pillar Vertical Assist Grab Handles, Door Cards & Brushed-Silver Door Grab Handles
  [-1, 1].forEach((s) => {
    const xBot = s * (cabinWBot * 0.5 - 0.078);
    const xTop = s * (cabinWTop * 0.5 - 0.068);
    // Inner A-pillar trim
    pushTubeSeg(
      headlinerParts,
      new THREE.Vector3(xBot, ly(yBelt), aBaseZ + 0.03),
      new THREE.Vector3(xTop, ly(yRoof - 0.04), aTopZ + 0.03),
      0.029,
      8
    );
    // Contoured A-Pillar Assist Grab Handle
    pushTubeSeg(
      plasticParts,
      new THREE.Vector3(xBot - s * 0.032, ly(yBelt + 0.14), aBaseZ + 0.145),
      new THREE.Vector3(xTop - s * 0.028, ly(yRoof - 0.14), aTopZ + 0.068),
      0.015,
      10
    );
    // Inner B & C Pillar trim
    pushTubeSeg(
      plasticParts,
      new THREE.Vector3(xBot, ly(yBelt), 0.22),
      new THREE.Vector3(xTop, ly(yRoof - 0.04), 0.22),
      0.026,
      8
    );
    pushTubeSeg(
      plasticParts,
      new THREE.Vector3(xBot, ly(yBelt), 1.15),
      new THREE.Vector3(xTop, ly(yRoof - 0.04), 1.15),
      0.03,
      8
    );

    // Molded Inner Door Panels (Front & Rear)
    const doorX = s * (cabinWBot * 0.5 - 0.052);
    pushRoundedBox(leatherParts, 0.058, 0.52, 0.92, 0.016, 2, doorX, ly(1.1), -0.25);
    pushRoundedBox(leatherParts, 0.058, 0.52, 0.88, 0.016, 2, doorX, ly(1.1), 0.68);
    // Padded leather door armrests
    pushRoundedBox(leatherParts, 0.088, 0.058, 0.44, 0.022, 2, doorX - s * 0.032, ly(1.16), -0.14);
    pushRoundedBox(leatherParts, 0.088, 0.058, 0.38, 0.022, 2, doorX - s * 0.032, ly(1.16), 0.68);
    // Distinctive Brushed-Silver Vertical Door Grab Handle + Window Switch Bezel + Chrome Latch
    pushTubeSeg(
      silverParts,
      new THREE.Vector3(doorX - s * 0.054, ly(1.17), -0.34),
      new THREE.Vector3(doorX - s * 0.046, ly(1.31), -0.39),
      0.013,
      10
    );
    pushRoundedBox(pianoParts, 0.054, 0.018, 0.14, 0.005, 2, doorX - s * 0.038, ly(1.192), -0.22);
    pushRoundedBox(silverParts, 0.018, 0.026, 0.082, 0.005, 2, doorX - s * 0.032, ly(1.275), -0.31);
  });

  // --- I. Honeycomb-Quilted Bolstered Front Bucket Seats & Rear Bench ---
  // Driver backrest positioned cleanly behind eye (z = 0.34) so freelook never clips
  [driverX, passX].forEach((sx) => {
    const isDriver = sx === driverX;
    // Quilted seat bottom center insert + sculpted leather side thigh bolsters
    pushRoundedBox(quiltParts, 0.34, 0.11, 0.46, 0.024, 2, sx, ly(1.1), 0.08);
    pushRoundedBox(leatherParts, 0.09, 0.145, 0.48, 0.028, 2, sx - 0.195, ly(1.125), 0.08, 0, 0, 0.14);
    pushRoundedBox(leatherParts, 0.09, 0.145, 0.48, 0.028, 2, sx + 0.195, ly(1.125), 0.08, 0, 0, -0.14);

    // Quilted backrest center insert + contoured shoulder side bolsters
    pushRoundedBox(quiltParts, 0.33, 0.54, 0.1, 0.024, 2, sx, ly(1.43), 0.33, 0.16, 0, 0);
    pushRoundedBox(leatherParts, 0.09, 0.55, 0.135, 0.03, 2, sx - 0.19, ly(1.43), 0.31, 0.16, 0, 0);
    pushRoundedBox(leatherParts, 0.09, 0.55, 0.135, 0.03, 2, sx + 0.19, ly(1.43), 0.31, 0.16, 0, 0);
    pushRoundedBox(leatherParts, 0.42, 0.11, 0.125, 0.032, 2, sx, ly(1.69), 0.365, 0.14, 0, 0);

    // Passenger headrest merged into static interior; Driver headrest separated below!
    if (!isDriver) {
      pushCyl(silverParts, 0.008, 0.008, 0.075, 8, sx - 0.06, ly(1.755), 0.378, 0.16, 0, 0);
      pushCyl(silverParts, 0.008, 0.008, 0.075, 8, sx + 0.06, ly(1.755), 0.378, 0.16, 0, 0);
      pushRoundedBox(leatherParts, 0.23, 0.155, 0.095, 0.034, 3, sx, ly(1.83), 0.388, 0.12, 0, 0);
    }
  });

  // Rear Quilted Bench Seat & Rounded Headrests
  pushRoundedBox(quiltParts, 1.38, 0.13, 0.46, 0.028, 2, 0, ly(1.15), 0.92);
  pushRoundedBox(quiltParts, 1.38, 0.5, 0.13, 0.028, 2, 0, ly(1.45), 1.13, 0.14, 0, 0);
  [-0.44, 0.44].forEach((hx) => {
    pushRoundedBox(leatherParts, 0.24, 0.15, 0.09, 0.032, 2, hx, ly(1.75), 1.17);
  });

  // Build the 6 batched PBR interior meshes
  const leatherMesh = new THREE.Mesh(mergeParts(leatherParts), matteLeatherMat);
  leatherMesh.name = 'Cabin_MatteLeather';
  leatherMesh.castShadow = false;
  leatherMesh.receiveShadow = true;

  const plasticMesh = new THREE.Mesh(mergeParts(plasticParts), softDarkPlasticMat);
  plasticMesh.name = 'Cabin_SoftDarkPlastic';
  plasticMesh.castShadow = false;
  plasticMesh.receiveShadow = true;

  const silverMesh = new THREE.Mesh(mergeParts(silverParts), brushedSilverMat);
  silverMesh.name = 'Cabin_BrushedSilver';
  silverMesh.castShadow = false;
  silverMesh.receiveShadow = true;

  const pianoMesh = new THREE.Mesh(mergeParts(pianoParts), pianoBlackMat);
  pianoMesh.name = 'Cabin_PianoBlack';
  pianoMesh.castShadow = false;
  pianoMesh.receiveShadow = true;

  const quiltMesh = new THREE.Mesh(mergeParts(quiltParts), seatQuiltMat);
  quiltMesh.name = 'Cabin_SeatQuilt';
  quiltMesh.castShadow = false;
  quiltMesh.receiveShadow = true;

  const headlinerMesh = new THREE.Mesh(mergeParts(headlinerParts), headlinerMat);
  headlinerMesh.name = 'Cabin_Headliner';
  headlinerMesh.castShadow = false;
  headlinerMesh.receiveShadow = true;

  cabinGroup.add(leatherMesh, plasticMesh, silverMesh, pianoMesh, quiltMesh, headlinerMesh);
  disposables.push(
    leatherMesh.geometry,
    plasticMesh.geometry,
    silverMesh.geometry,
    pianoMesh.geometry,
    quiltMesh.geometry,
    headlinerMesh.geometry
  );

  // ---------------------------------------------------------------------------
  // 2. Separate Rounded Driver Seat Headrest (auto-hidden in COCKPIT view!)
  // ---------------------------------------------------------------------------
  const headrestParts = [];
  pushRoundedBox(headrestParts, 0.23, 0.155, 0.095, 0.034, 3, driverX, ly(1.83), 0.388, 0.12, 0, 0);
  const driverHeadrestGeo = mergeParts(headrestParts);
  const driverHeadrestMesh = new THREE.Mesh(driverHeadrestGeo, matteLeatherMat);
  driverHeadrestMesh.name = 'Cabin_DriverHeadrest';
  driverHeadrestMesh.castShadow = false;
  driverHeadrestMesh.receiveShadow = true;
  cabinGroup.add(driverHeadrestMesh);
  disposables.push(driverHeadrestGeo);

  // ---------------------------------------------------------------------------
  // 3. Flat-Bottom Rugged 3-Spoke Steering Wheel (outerRadius=0.185m, ±420° turn)
  //    Uses 2 meshes (Matte Leather + Brushed Silver) inside steeringWheelGroup!
  // ---------------------------------------------------------------------------
  const steeringWheelGroup = new THREE.Group();
  steeringWheelGroup.name = 'Cabin_SteeringWheel';
  steeringWheelGroup.position.copy(wheelPos);
  steeringWheelGroup.rotation.x = wheelTiltX;

  const swLeatherParts = [];
  const swSilverParts = [];

  // D-shaped flat-bottom leather outer rim (TubeGeometry along closed analytical curve)
  const rimPts = [];
  const rimSamples = 40;
  for (let i = 0; i < rimSamples; i++) {
    rimPts.push(sampleFlatBottomWheelPoint(i / rimSamples, 0.185));
  }
  const rimCurve = new THREE.CatmullRomCurve3(rimPts, true, 'centripetal');
  const rimTubeGeo = new THREE.TubeGeometry(rimCurve, 48, 0.019, 10, true);
  swLeatherParts.push(normalizePart(rimTubeGeo));
  rimTubeGeo.dispose();

  // Crisp brushed-silver 12-o'clock top centering stripe band (t = 0.232..0.268)
  const stripePts = [];
  for (let i = 0; i <= 6; i++) {
    stripePts.push(sampleFlatBottomWheelPoint(0.234 + (i / 6) * 0.032, 0.185));
  }
  const stripeCurve = new THREE.CatmullRomCurve3(stripePts, false);
  const stripeGeo = new THREE.TubeGeometry(stripeCurve, 8, 0.0203, 10, false);
  swSilverParts.push(normalizePart(stripeGeo));
  stripeGeo.dispose();

  // Subtle ergonomic thumb grips at 10-o'clock & 2-o'clock
  [-1, 1].forEach((s) => {
    pushRoundedBox(swLeatherParts, 0.022, 0.032, 0.036, 0.01, 2, s * 0.145, 0.088, 0.003, 0, 0, -s * 0.52);
  });

  // Chunky Circular Central Airbag Boss + Brushed-Silver Trim Hoop + Center Emblem Bar
  pushCyl(swLeatherParts, 0.062, 0.068, 0.048, 22, 0, 0.002, -0.008, Math.PI / 2, 0, 0);
  const hoopGeo = new THREE.TorusGeometry(0.056, 0.0045, 8, 24);
  hoopGeo.translate(0, 0.002, 0.017);
  swSilverParts.push(normalizePart(hoopGeo));
  hoopGeo.dispose();
  // Stylized modern "4x4" silver emblem ring & bar
  const badgeRing = new THREE.TorusGeometry(0.018, 0.0032, 6, 18);
  badgeRing.translate(0, 0.002, 0.019);
  swSilverParts.push(normalizePart(badgeRing));
  badgeRing.dispose();
  pushRoundedBox(swSilverParts, 0.044, 0.006, 0.005, 0.002, 1, 0, 0.002, 0.02);

  // Left & Right Sculpted Multifunction Control Pods (satin-silver rimmed + tactile dark buttons)
  [-1, 1].forEach((s) => {
    // Satin-silver outer pod frame bridging airbag hub to outer rim
    pushRoundedBox(swSilverParts, 0.088, 0.052, 0.024, 0.01, 2, s * 0.106, 0.008, -0.008, 0, 0, -s * 0.08);
    // Dark leather/tactile switch pad inset
    pushRoundedBox(swLeatherParts, 0.068, 0.04, 0.024, 0.007, 2, s * 0.106, 0.008, -0.003, 0, 0, -s * 0.08);
    // Tactile roller thumbwheel + mini button reliefs
    pushCyl(swSilverParts, 0.0065, 0.0065, 0.014, 10, s * 0.098, 0.008, 0.011, 0, 0, Math.PI / 2);
    pushRoundedBox(swLeatherParts, 0.014, 0.012, 0.008, 0.002, 1, s * 0.122, 0.014, 0.01);
    pushRoundedBox(swLeatherParts, 0.014, 0.012, 0.008, 0.002, 1, s * 0.122, -0.002, 0.01);
  });

  // Hollow Brushed-Silver Bottom Spoke (two angled sculptural struts meeting the flat bottom rim!)
  pushTubeSeg(
    swSilverParts,
    new THREE.Vector3(-0.036, -0.048, -0.006),
    new THREE.Vector3(-0.022, -0.15, -0.003),
    0.011,
    10
  );
  pushTubeSeg(
    swSilverParts,
    new THREE.Vector3(0.036, -0.048, -0.006),
    new THREE.Vector3(0.022, -0.15, -0.003),
    0.011,
    10
  );
  pushRoundedBox(swSilverParts, 0.064, 0.022, 0.022, 0.007, 2, 0, -0.148, -0.003);

  const swLeatherMesh = new THREE.Mesh(mergeParts(swLeatherParts), matteLeatherMat);
  swLeatherMesh.name = 'Cabin_SteeringWheel_Leather';
  const swSilverMesh = new THREE.Mesh(mergeParts(swSilverParts), brushedSilverMat);
  swSilverMesh.name = 'Cabin_SteeringWheel_Silver';

  steeringWheelGroup.add(swLeatherMesh, swSilverMesh);
  cabinGroup.add(steeringWheelGroup);
  disposables.push(swLeatherMesh.geometry, swSilverMesh.geometry);

  // ---------------------------------------------------------------------------
  // 4. Recessed Wide Digital Instrument Cluster (512x220 live CanvasTexture)
  // ---------------------------------------------------------------------------
  const clusterGeo = new THREE.PlaneGeometry(0.36, 0.145);
  const clusterMesh = new THREE.Mesh(clusterGeo, clusterMat);
  clusterMesh.name = 'Cabin_InstrumentCluster';
  clusterMesh.position.set(driverX, ly(1.352), -0.642);
  clusterMesh.rotation.x = -0.12;
  cabinGroup.add(clusterMesh);
  disposables.push(clusterGeo);

  // ---------------------------------------------------------------------------
  // 5. Floating Landscape Center Infotainment Tablet (0.30m × 0.18m, 512x320)
  // ---------------------------------------------------------------------------
  const infotainmentGeo = new THREE.PlaneGeometry(0.3, 0.18);
  const infotainmentMesh = new THREE.Mesh(infotainmentGeo, infotainmentMat);
  infotainmentMesh.name = 'Cabin_InfotainmentScreen';
  infotainmentMesh.position.set(screenPos.x, screenPos.y, screenPos.z + 0.0055);
  infotainmentMesh.rotation.set(screenTiltX, screenCantY, 0);
  cabinGroup.add(infotainmentMesh);
  disposables.push(infotainmentGeo);

  // ---------------------------------------------------------------------------
  // 6. Sculpted Modern Leather-and-Silver Pistol-Grip Gear Selector (D / N / R)
  // ---------------------------------------------------------------------------
  const shifterParts = [];
  // Brushed metallic shaft + ergonomic chunky pistol-grip head
  pushCyl(shifterParts, 0.01, 0.012, 0.115, 10, 0, 0.058, 0, 0.06, 0, 0, 0xaab2ba);
  pushRoundedBox(shifterParts, 0.048, 0.072, 0.064, 0.018, 3, 0, 0.128, -0.008, -0.14, 0, 0, 0x1e2126);
  // Satin-silver top cap insert + front trigger bar on pistol-grip head
  pushRoundedBox(shifterParts, 0.036, 0.012, 0.048, 0.005, 2, 0, 0.164, -0.012, -0.14, 0, 0, 0xc3cad2);
  pushRoundedBox(shifterParts, 0.028, 0.036, 0.014, 0.005, 2, 0, 0.122, -0.038, -0.14, 0, 0, 0xb8bec6);

  const gearSelectorMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    normalMap: leatherTex?.normalMap || null,
    normalScale: new THREE.Vector2(0.35, 0.35),
    roughness: 0.42,
    metalness: 0.48,
    envMapIntensity: 1.0,
  });
  const gearSelectorGeo = mergeParts(shifterParts);
  const gearSelectorMesh = new THREE.Mesh(gearSelectorGeo, gearSelectorMat);
  gearSelectorMesh.name = 'Cabin_GearSelector';
  gearSelectorMesh.position.set(shifterX, shifterBaseY + 0.018, shifterBaseZ);
  cabinGroup.add(gearSelectorMesh);
  disposables.push(gearSelectorGeo, gearSelectorMat);

  // ---------------------------------------------------------------------------
  // 7. 6 Illuminated Physical Switch LED Indicator Dots (1 InstancedMesh = 1 DC!)
  //    0: Front Diff | 1: Rear Diff | 2: 4L Low Range | 3: Lights | 4: Winch | 5: Climate
  // ---------------------------------------------------------------------------
  const ledGeo = new RoundedBoxGeometry(0.012, 0.005, 0.006, 1, 0.0015);
  const switchesInstanced = new THREE.InstancedMesh(ledGeo, emissiveSwitchMat, 6);
  switchesInstanced.name = 'Cabin_EmissiveSwitches_Instanced';
  switchesInstanced.frustumCulled = false;
  cabinGroup.add(switchesInstanced);
  disposables.push(ledGeo);

  // ---------------------------------------------------------------------------
  // Runtime Animation & 15 Hz Gated Dual-Display State
  // ---------------------------------------------------------------------------
  let isCockpitView = false;
  let graphicsTier = 'HIGH';
  let smoothWheelRad = 0;
  let smoothShifterPitch = 0;
  let screenAccumSec = 1.0;
  let staticRendered = false;

  const clusterData = {
    speedKmh: 0,
    engineRpm: ENGINE_SPEC.idleRpm,
    transferCase: '4H',
    gearMode: 'N',
    tirePsi: 28,
    fuel: 100,
    durability: 100,
    frontDiffLocked: false,
    rearDiffLocked: false,
    lightsEnabled: false,
    winchAttached: false,
    hydrolocked: false,
    snorkelWarning: false,
    nightBacklight: false,
  };

  const infotainmentData = {
    headingDeg: 0,
    checkpointLabel: 'CP 1',
    checkpointDistM: 0,
    timePreset: 'AFTERNOON',
    weatherPreset: 'CLEAR',
    pitchDeg: 0,
    rollDeg: 0,
    transferCase: '4H',
    frontDiffLocked: false,
    rearDiffLocked: false,
    tirePsi: 28,
  };

  function updateSwitchLeds(frontLocked, rearLocked, isLowRange, lightsOn, winchOn) {
    const states = [
      Boolean(frontLocked),
      Boolean(rearLocked),
      Boolean(isLowRange),
      Boolean(lightsOn),
      Boolean(winchOn),
      true,
    ];
    const onCols = [
      LED_COLORS.frontDiffOn,
      LED_COLORS.rearDiffOn,
      LED_COLORS.lowRangeOn,
      LED_COLORS.lightsOn,
      LED_COLORS.winchOn,
      LED_COLORS.climateOn,
    ];
    for (let i = 0; i < 6; i++) {
      _pos.set(switchRowXs[i], switchRowY + 0.008, switchRowZ + 0.009);
      _euler.set(-0.14, 0, 0);
      _quat.setFromEuler(_euler);
      _mat4.compose(_pos, _quat, _scale);
      switchesInstanced.setMatrixAt(i, _mat4);
      _colLed.copy(states[i] ? onCols[i] : LED_COLORS.off);
      switchesInstanced.setColorAt(i, _colLed);
    }
    switchesInstanced.instanceMatrix.needsUpdate = true;
    if (switchesInstanced.instanceColor) {
      switchesInstanced.instanceColor.needsUpdate = true;
    }
  }

  function applyVisibility() {
    const isLow = graphicsTier === 'LOW';
    cabinGroup.visible = isCockpitView || !isLow;
    driverHeadrestMesh.visible = !isCockpitView;
    cabinLight.visible = isCockpitView;
  }

  function setCockpitView(active) {
    isCockpitView = Boolean(active);
    applyVisibility();
    if (isCockpitView) {
      screenAccumSec = 1.0; // Refresh both displays immediately on entering cockpit
    }
  }

  function setGraphicsTier(tier) {
    graphicsTier = String(tier || 'HIGH').toUpperCase();
    applyVisibility();
  }

  function applyTextures(newTextures) {
    const nextLeather = newTextures?.interiorLeather || null;
    const nextSilver = newTextures?.brushedSilver || null;
    const nextQuilt = newTextures?.seatQuilt || null;

    matteLeatherMat.normalMap = nextLeather?.normalMap || null;
    matteLeatherMat.roughnessMap = nextLeather?.roughnessMap || null;
    matteLeatherMat.needsUpdate = true;

    softDarkPlasticMat.normalMap = nextLeather?.normalMap || null;
    softDarkPlasticMat.needsUpdate = true;

    gearSelectorMat.normalMap = nextLeather?.normalMap || null;
    gearSelectorMat.needsUpdate = true;

    brushedSilverMat.normalMap = nextSilver?.normalMap || null;
    brushedSilverMat.roughnessMap = nextSilver?.roughnessMap || null;
    brushedSilverMat.needsUpdate = true;

    seatQuiltMat.map = nextQuilt?.map || null;
    seatQuiltMat.normalMap = nextQuilt?.normalMap || null;
    seatQuiltMat.needsUpdate = true;
  }

  function update({
    dt = 0.016,
    steerNorm = 0,
    speedKmh = 0,
    signedForwardMs = 0,
    throttle = 0,
    brake = 0,
    engineRpm = ENGINE_SPEC.idleRpm,
    transferCase = '4H',
    tirePsi = 28,
    fuel = 100,
    durability = 100,
    frontDiffLocked = false,
    rearDiffLocked = false,
    lightsEnabled = false,
    winchAttached = false,
    hydrolocked = false,
    snorkelWarning = false,
    pitchDeg = 0,
    rollDeg = 0,
    headingDeg = 0,
    checkpointLabel = 'CP 1',
    checkpointDistM = 0,
    timePreset = 'AFTERNOON',
    weatherPreset = 'CLEAR',
    chaseDistance = 8.5,
  }) {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));

    // 1. Flat-Bottom Steering Wheel Rotation (±420° smoothly mapped around tilted 22° column axis)
    const maxWheelRad = THREE.MathUtils.degToRad(COCKPIT_SPEC.steeringWheelMaxDeg);
    const targetWheelRad = -THREE.MathUtils.clamp(steerNorm, -1, 1) * maxWheelRad;
    smoothWheelRad = THREE.MathUtils.damp(smoothWheelRad, targetWheelRad, 14, safeDt);
    steeringWheelGroup.rotation.z = smoothWheelRad;

    // 2. Sculpted Pistol-Grip Gear Selector (smoothly shifts between D, N, R)
    let gearMode = 'N';
    let targetShifterPitch = 0.0;
    if (signedForwardMs < -0.25 || (brake > 0.18 && signedForwardMs <= 0.12)) {
      gearMode = 'R';
      targetShifterPitch = 0.18;
    } else if (signedForwardMs > 0.25 || throttle > 0.08) {
      gearMode = 'D';
      targetShifterPitch = -0.16;
    }
    smoothShifterPitch = THREE.MathUtils.damp(smoothShifterPitch, targetShifterPitch, 12, safeDt);
    gearSelectorMesh.rotation.x = smoothShifterPitch;

    // 3. Live Glowing Physical Switch LEDs
    updateSwitchLeds(
      frontDiffLocked,
      rearDiffLocked,
      transferCase === '4L',
      lightsEnabled,
      winchAttached
    );

    // 4. Subtle Cabin Ceiling Light & Screen Backlight Adaptation (Day vs Evening/Night)
    const isDarkTime = timePreset === 'NIGHT' || timePreset === 'EVENING';
    const nightBacklight = Boolean(lightsEnabled) || isDarkTime;
    if (isCockpitView) {
      cabinLight.color.setHex(isDarkTime ? 0x445577 : 0xdce4ee);
      cabinLight.intensity = isDarkTime ? 0.38 : 0.45;
    }
    clusterMat.emissiveIntensity = nightBacklight ? 1.05 : 0.68;
    infotainmentMat.emissiveIntensity = nightBacklight ? 1.0 : 0.78;

    // 5. Dual-Display CanvasTexture Updates — Strictly Gated to 15 Hz ONLY in Cockpit (static on LOW)
    const isLow = graphicsTier === 'LOW';
    const syncDisplayPayloads = () => {
      clusterData.speedKmh = speedKmh;
      clusterData.engineRpm = engineRpm;
      clusterData.transferCase = transferCase;
      clusterData.gearMode = gearMode;
      clusterData.tirePsi = tirePsi;
      clusterData.fuel = fuel;
      clusterData.durability = durability;
      clusterData.frontDiffLocked = frontDiffLocked;
      clusterData.rearDiffLocked = rearDiffLocked;
      clusterData.lightsEnabled = lightsEnabled;
      clusterData.winchAttached = winchAttached;
      clusterData.hydrolocked = hydrolocked;
      clusterData.snorkelWarning = snorkelWarning;
      clusterData.nightBacklight = nightBacklight;

      infotainmentData.headingDeg = headingDeg;
      infotainmentData.checkpointLabel = checkpointLabel;
      infotainmentData.checkpointDistM = checkpointDistM;
      infotainmentData.timePreset = timePreset;
      infotainmentData.weatherPreset = weatherPreset;
      infotainmentData.pitchDeg = pitchDeg;
      infotainmentData.rollDeg = rollDeg;
      infotainmentData.transferCase = transferCase;
      infotainmentData.frontDiffLocked = frontDiffLocked;
      infotainmentData.rearDiffLocked = rearDiffLocked;
      infotainmentData.tirePsi = tirePsi;
    };

    if (!staticRendered) {
      syncDisplayPayloads();
      clusterRenderer.render(clusterData);
      infotainmentRenderer.render(infotainmentData);
      staticRendered = true;
      screenAccumSec = 0;
      return;
    }

    if (isLow) return;

    const shouldUpdateLive =
      isCockpitView || chaseDistance <= COCKPIT_SPEC.clusterCloseChaseDistM;
    if (!shouldUpdateLive) return;

    screenAccumSec += safeDt;
    const minInterval = 1 / (COCKPIT_SPEC.clusterUpdateHz || 15);
    if (screenAccumSec >= minInterval) {
      screenAccumSec = 0;
      syncDisplayPayloads();
      clusterRenderer.render(clusterData);
      infotainmentRenderer.render(infotainmentData);
    }
  }

  // Render clean initial state on Frame 0
  updateSwitchLeds(false, false, false, false, false);
  clusterRenderer.render(clusterData);
  infotainmentRenderer.render(infotainmentData);
  staticRendered = true;
  applyVisibility();

  function dispose() {
    chassisGroup.remove(cabinGroup);
    disposables.forEach((d) => d?.dispose?.());
  }

  return {
    cabinGroup,
    cabinLight,
    wheelPos,
    steeringWheelMesh: steeringWheelGroup,
    steeringWheelGroup,
    gearSelectorMesh,
    transferLeverMesh: gearSelectorMesh,
    driverHeadrestMesh,
    clusterMesh,
    clusterMat,
    infotainmentMesh,
    infotainmentMat,
    switchesInstanced,
    setCockpitView,
    setGraphicsTier,
    applyTextures,
    update,
    dispose,
  };
}
