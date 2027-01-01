/*
 * asciiflora/flora.js — Flora Physics V2.1 (Unified Master Plan)
 *
 * Physically grounded, empirically validated ASCII flower simulation in SI units
 * (meters, kilograms, seconds) with Y-up physics coordinates converted to canvas
 * pixels only during rendering (pxPerMeter = H / 1.2).
 *
 * Subsystems:
 *   1. FixedStepper   — 480 Hz fixed-timestep accumulator + render interpolation
 *   2. WindField      — Phase-integrated 2D divergence-free curl/spectral turbulence,
 *                       log-law boundary layer (z0 = 0.03 m, kappa = 0.41), slow gust
 *                       envelope G(t), depth sweep, zero slider teleportation
 *   3. StemSolver     — N=6 clamped Hybrid Rod (nodes 0 & 1 pinned at soil clamp),
 *                       tapered EI(u) ∝ r(u)^4, PBD distance constraints (exact arc
 *                       length), explicit angular bending springs with safe wrapPi,
 *                       normal/tangential relative-velocity drag (Vogel streamlining),
 *                       exponential internal damping, auto 960 Hz guard if ω·h > 0.32
 *   4. LeafSolver     — 2-segment compliant blade (3 nodes), drag reconfiguration
 *                       fold σ, 2.5D midrib roll/twist ψ (edge-on load dumping &
 *                       foreshortened rendering), parent stem inertial lag, SI gravity,
 *                       growth scaling (L·g, A·g², m·g², k·g³) — zero fake sine flutter
 *   5. HeadSolver     — Rigid-body blossom head (mass m_h, inertia 0.4·m_h·r_h²),
 *                       compliant neck spring, mandatory Newton's 3rd law reaction
 *                       (-F_neck) on stem tip, implicit exponential torsional damping,
 *                       anisotropic sail drag, 6-sector petal micro-deflection, and
 *                       acceleration-triggered pollen shedding
 *   6. GrassSolver    — Per-blade 3-node PBD chains (SoA typed arrays, zero GC)
 *   7. ContactSolver  — Depth-band filtered spatial hash (|Δdepth| < 0.14), soft
 *                       positional separation, low restitution, brush friction, and
 *                       ground plane clamp (y >= r_pad)
 *
 * ASCII art direction & species inspired by https://github.com/M1ralai/asciiflora
 * Required Notice: Copyright 2026 Atahan Demirer (https://asciiflora.com)
 */
(function (global) {
  'use strict';

  const TAU = Math.PI * 2;
  const PI = Math.PI;
  const GOLDEN = PI * (3 - Math.sqrt(5));

  // ── Physical Constants (SI) ───────────────────────────────────────────────
  const G_ACCEL = 9.81;        // m/s²
  const RHO_AIR = 1.225;       // kg/m³
  const KAPPA = 0.41;          // von Kármán constant
  const Z0 = 0.03;             // roughness length (m)
  const CANVAS_HEIGHT_M = 1.2; // viewport height in meters
  const DEPTH_BAND = 0.14;     // contact parallax filter
  const HYSTERESIS_RAD = 4 * PI / 180; // ±4° ASCII glyph angle deadband
  const FIXED_H = 1 / 480;     // 480 Hz physics substep

  // Safe angle wrap (no while loop — safe even if input is huge)
  function wrapPi(a) {
    return (((a % TAU) + 3 * PI) % TAU) - PI;
  }

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  function smooth(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0 || 1e-6), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function norm3(x, y, z) {
    const len = Math.hypot(x, y, z) || 1;
    return [x / len, y / len, z / len];
  }

  function cross3(a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0]
    ];
  }

  function hexToRgb(hex) {
    const h = hex.replace('#', '');
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16)
    ];
  }

  function buildColorLUT(stops, steps) {
    const rgbStops = stops.map(hexToRgb);
    const out = new Array(steps);
    const maxIdx = rgbStops.length - 1;
    for (let i = 0; i < steps; i++) {
      const f = (i / (steps - 1)) * maxIdx;
      const idx = Math.min(Math.floor(f), maxIdx - 1);
      const t = f - idx;
      const c0 = rgbStops[idx];
      const c1 = rgbStops[idx + 1];
      out[i] = `rgb(${Math.round(lerp(c0[0], c1[0], t))},${Math.round(lerp(c0[1], c1[1], t))},${Math.round(lerp(c0[2], c1[2], t))})`;
    }
    return out;
  }

  // ── Species Presets (Visual + Appendix A.1 Biomechanics) ──────────────────
  // bio: { dBase (m), taper (0..1), E (Pa), rho (kg/m³), mHead (kg), rHead (m),
  //        cdStem, cfStem, cdHead, rhoLeaf (kg/m²), cdLeaf, rReconfig }
  const SPECIES = {
    rose: {
      petals: 38, spiral: true, rings: 2,
      length: [0.60, 1.20], width: [0.30, 0.74], open: [0.10, 1.50], curl: [0.20, 1.35],
      cup: [0.22, 0.74], shoulder: 0.62, tip: 0.0, ruffle: 0.035, notch: 0.0,
      veins: 1.0, sink: 0.22, heart: 0.0, stamens: 0, stamenLength: 1.0,
      face: [-0.25, 0.50, 0.80], blueprintPetals: 8, blueprintDepth: 0.26,
      leafShape: 'serrated', leafScale: 1.05,
      bio: { dBase: 0.0064, taper: 0.34, E: 1250e6, rho: 800, mHead: 0.007, rHead: 0.042, cdStem: 1.1, cfStem: 0.04, cdHead: 1.05, rhoLeaf: 0.09, cdLeaf: 1.35, rReconfig: 0.68 }
    },
    ranunculus: {
      petals: 84, spiral: true, rings: 2,
      length: [0.42, 1.02], width: [0.34, 0.62], open: [0.05, 1.32], curl: [-0.35, 0.25],
      cup: [0.20, 0.60], shoulder: 0.66, tip: 0.0, ruffle: 0.018, notch: 0.0,
      veins: 0.9, sink: 0.30, heart: 0.0, stamens: 0, stamenLength: 1.0,
      face: [-0.25, 0.50, 0.80], blueprintPetals: 10, blueprintDepth: 0.20,
      leafShape: 'lobed', leafScale: 1.00,
      bio: { dBase: 0.0058, taper: 0.36, E: 1150e6, rho: 800, mHead: 0.005, rHead: 0.035, cdStem: 1.1, cfStem: 0.04, cdHead: 1.05, rhoLeaf: 0.08, cdLeaf: 1.30, rReconfig: 0.70 }
    },
    peony: {
      petals: 64, spiral: true, rings: 2,
      length: [0.62, 1.22], width: [0.26, 0.80], open: [0.16, 1.42], curl: [0.10, 0.25],
      cup: [0.30, 0.95], shoulder: 0.70, tip: 0.0, ruffle: 0.085, notch: 0.10,
      veins: 1.0, sink: 0.18, heart: 0.10, stamens: 36, stamenLength: 0.8,
      face: [-0.25, 0.50, 0.80], blueprintPetals: 9, blueprintDepth: 0.24,
      leafShape: 'split', leafScale: 1.12,
      bio: { dBase: 0.0074, taper: 0.34, E: 1300e6, rho: 800, mHead: 0.011, rHead: 0.048, cdStem: 1.1, cfStem: 0.04, cdHead: 1.08, rhoLeaf: 0.10, cdLeaf: 1.40, rReconfig: 0.65 }
    },
    anemone: {
      petals: 11, spiral: false, rings: 2,
      length: [0.98, 1.10], width: [0.44, 0.50], open: [1.18, 1.36], curl: [-0.25, -0.10],
      cup: [0.80, 1.10], shoulder: 0.62, tip: 0.0, ruffle: 0.030, notch: 0.02,
      veins: 1.0, sink: 0.03, heart: 0.24, stamens: 42, stamenLength: 0.95,
      face: [-0.25, 0.50, 0.80], blueprintPetals: 11, blueprintDepth: 0.28,
      leafShape: 'cut', leafScale: 1.05,
      bio: { dBase: 0.0056, taper: 0.36, E: 1100e6, rho: 800, mHead: 0.0045, rHead: 0.036, cdStem: 1.1, cfStem: 0.04, cdHead: 1.06, rhoLeaf: 0.07, cdLeaf: 1.28, rReconfig: 0.72 }
    },
    cosmos: {
      petals: 8, spiral: false, rings: 2,
      length: [1.02, 1.14], width: [0.31, 0.34], open: [1.24, 1.44], curl: [-0.10, 0.05],
      cup: [0.55, 0.60], shoulder: 0.78, tip: 0.0, ruffle: 0.022, notch: 0.13,
      veins: 1.0, sink: 0.02, heart: 0.17, stamens: 32, stamenLength: 0.8,
      face: [-0.25, 0.50, 0.80], blueprintPetals: 8, blueprintDepth: 0.38,
      leafShape: 'feathery', leafScale: 1.12,
      bio: { dBase: 0.0055, taper: 0.38, E: 1100e6, rho: 800, mHead: 0.004, rHead: 0.035, cdStem: 1.1, cfStem: 0.04, cdHead: 1.05, rhoLeaf: 0.055, cdLeaf: 1.22, rReconfig: 0.76 }
    },
    poppy: {
      petals: 6, spiral: false, rings: 2,
      length: [1.00, 1.12], width: [0.84, 0.98], open: [0.98, 1.26], curl: [-0.25, 0.15],
      cup: [0.75, 0.95], shoulder: 0.74, tip: 0.0, ruffle: 0.090, notch: 0.0,
      veins: 1.1, sink: 0.05, heart: 0.20, stamens: 40, stamenLength: 0.9,
      face: [-0.25, 0.50, 0.80], blueprintPetals: 6, blueprintDepth: 0.28,
      leafShape: 'jagged', leafScale: 1.15,
      bio: { dBase: 0.0057, taper: 0.36, E: 1100e6, rho: 800, mHead: 0.005, rHead: 0.038, cdStem: 1.1, cfStem: 0.04, cdHead: 1.08, rhoLeaf: 0.08, cdLeaf: 1.35, rReconfig: 0.72 }
    },
    tulip: {
      petals: 6, spiral: false, rings: 2,
      length: [1.25, 1.32], width: [0.52, 0.56], open: [0.42, 0.56], curl: [-0.55, -0.35],
      cup: [0.46, 0.52], shoulder: 0.45, tip: 0.0, ruffle: 0.012, notch: 0.0,
      veins: 0.9, sink: 0.02, heart: 0.10, stamens: 12, stamenLength: 0.8,
      face: [-0.20, 0.93, 0.32], blueprintPetals: 6, blueprintDepth: 0.32,
      leafShape: 'strap', leafScale: 1.36,
      bio: { dBase: 0.0062, taper: 0.30, E: 1350e6, rho: 800, mHead: 0.008, rHead: 0.031, cdStem: 1.0, cfStem: 0.03, cdHead: 1.00, rhoLeaf: 0.13, cdLeaf: 1.45, rReconfig: 0.62 }
    },
    daisy: {
      petals: 19, spiral: false, rings: 2,
      length: [0.88, 0.94], width: [0.125, 0.135], open: [1.42, 1.50], curl: [-0.05, 0.10],
      cup: [0.30, 0.34], shoulder: 0.74, tip: 0.0, ruffle: 0.006, notch: 0.0,
      veins: 0.7, sink: 0.0, heart: 0.55, stamens: 0, stamenLength: 1.0,
      face: [-0.25, 0.50, 0.80], blueprintPetals: 12, blueprintDepth: 0.36,
      leafShape: 'spatulate', leafScale: 1.05,
      bio: { dBase: 0.0056, taper: 0.36, E: 1120e6, rho: 800, mHead: 0.004, rHead: 0.033, cdStem: 1.1, cfStem: 0.04, cdHead: 1.04, rhoLeaf: 0.08, cdLeaf: 1.30, rReconfig: 0.70 }
    },
    lily: {
      petals: 6, spiral: false, rings: 2,
      length: [1.35, 1.45], width: [0.27, 0.34], open: [0.78, 0.86], curl: [1.25, 1.45],
      cup: [0.40, 0.46], shoulder: 0.46, tip: 0.90, ruffle: 0.030, notch: 0.0,
      veins: 1.0, sink: 0.0, heart: 0.09, stamens: 6, stamenLength: 2.2,
      face: [-0.25, 0.50, 0.80], blueprintPetals: 6, blueprintDepth: 0.44,
      leafShape: 'lance', leafScale: 1.18,
      bio: { dBase: 0.0064, taper: 0.32, E: 1320e6, rho: 800, mHead: 0.0085, rHead: 0.042, cdStem: 1.0, cfStem: 0.03, cdHead: 1.04, rhoLeaf: 0.11, cdLeaf: 1.28, rReconfig: 0.66 }
    },
    sunflower: {
      petals: 30, spiral: false, rings: 2,
      length: [0.66, 0.80], width: [0.12, 0.14], open: [1.34, 1.50], curl: [-0.15, 0.20],
      cup: [0.30, 0.36], shoulder: 0.42, tip: 0.85, ruffle: 0.012, notch: 0.0,
      veins: 0.8, sink: -0.02, heart: 0.95, stamens: 0, stamenLength: 1.0,
      face: [-0.25, 0.50, 0.80], blueprintPetals: 14, blueprintDepth: 0.32,
      leafShape: 'heart', leafScale: 1.18,
      bio: { dBase: 0.0098, taper: 0.34, E: 1650e6, rho: 800, mHead: 0.028, rHead: 0.060, cdStem: 1.1, cfStem: 0.04, cdHead: 1.12, rhoLeaf: 0.14, cdLeaf: 1.55, rReconfig: 0.60 }
    }
  };

  const SPECIES_NAMES = Object.keys(SPECIES);

  function pickRandomSpecies(exclude) {
    const pool = exclude ? SPECIES_NAMES.filter((n) => !exclude.includes(n)) : SPECIES_NAMES;
    const list = pool.length ? pool : SPECIES_NAMES;
    return list[Math.floor(Math.random() * list.length)];
  }

  const DEFAULT_SPECIES = pickRandomSpecies();

  const PALETTE = {
    ground: '#000000',
    petal:  ['#303030', '#5e5e5e', '#949494', '#cbcbca', '#f4f3ef'],
    core:   ['#4a361a', '#8c6a38', '#c79d5b', '#ecc988'],
    stem:   ['#3a3a3a', '#646464', '#949492', '#babab6'],
    leaf:   ['#484848', '#737372', '#a0a09e', '#c8c8c4', '#e3e2dd'],
    grass:  ['#323232', '#595958', '#868684', '#b0b0ac']
  };

  const GLYPHS = {
    petal: " .:-~=+*xX#%@",
    core:  " .':;+o*xX#%@",
    stem:  " .,:;-/|\\|#",
    leaf:  " .:-~=+*xoOX#%@"
  };

  const MAT_GLYPHS = [null, GLYPHS.petal, GLYPHS.core, GLYPHS.stem, GLYPHS.leaf];

  const COLOR_LUT = {
    1: buildColorLUT(PALETTE.petal, 16),
    2: buildColorLUT(PALETTE.core, 12),
    3: buildColorLUT(PALETTE.stem, 10),
    4: buildColorLUT(PALETTE.leaf, 12),
    5: buildColorLUT(PALETTE.grass, 10)
  };

  const MAT_OFFSET = [0, 0, 16, 28, 38];
  const TOTAL_BUCKETS = 50;
  const BUCKET_COLORS = new Array(TOTAL_BUCKETS);
  for (let m = 1; m <= 4; m++) {
    const lut = COLOR_LUT[m];
    for (let i = 0; i < lut.length; i++) {
      BUCKET_COLORS[MAT_OFFSET[m] + i] = lut[i];
    }
  }

  function cubicBezierPoint(p0, p1, p2, p3, t, out) {
    const u = 1 - t;
    const tt = t * t;
    const uu = u * u;
    const uuu = uu * u;
    const ttt = tt * t;
    out[0] = uuu * p0[0] + 3 * uu * t * p1[0] + 3 * u * tt * p2[0] + ttt * p3[0];
    out[1] = uuu * p0[1] + 3 * uu * t * p1[1] + 3 * u * tt * p2[1] + ttt * p3[1];
  }

  function buildBasis(face, spin) {
    const z = norm3(face[0], face[1], face[2]);
    const ref = Math.abs(z[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const x = norm3(...cross3(ref, z));
    const y = norm3(...cross3(z, x));
    const c = Math.cos(spin);
    const s = Math.sin(spin);
    return [
      x[0] * c + y[0] * s, x[1] * c + y[1] * s, x[2] * c + y[2] * s,
      -x[0] * s + y[0] * c, -x[1] * s + y[1] * c, -x[2] * s + y[2] * c,
      z[0], z[1], z[2]
    ];
  }

  // ASCII glyph angle hysteresis helper (±4° deadband prevents '|' <-> '/' strobing)
  // Angle convention: 0 = straight up (+Y), + = leaning right, - = leaning left
  // Glyph codes: 0='|', 1='/', 2='\\', 3='(', 4=')', 5='_'
  const TANGENT_CHARS = ['|', '/', '\\', '(', ')', '_'];
  const THRESH_SLANT = 0.24; // ~13.8°
  const THRESH_FLAT = 1.18;  // ~67.6°

  function pickGlyphWithHysteresis(angleRad, prevCode) {
    const absA = Math.abs(angleRad);
    // Keep previous glyph inside the ±4° deadband around switching thresholds
    if (prevCode === 0 && absA < THRESH_SLANT + HYSTERESIS_RAD) return 0;
    if (prevCode === 1 && angleRad > THRESH_SLANT - HYSTERESIS_RAD && angleRad < THRESH_FLAT + HYSTERESIS_RAD) return 1;
    if (prevCode === 2 && angleRad < -THRESH_SLANT + HYSTERESIS_RAD && angleRad > -THRESH_FLAT - HYSTERESIS_RAD) return 2;
    if (prevCode === 5 && absA > THRESH_FLAT - HYSTERESIS_RAD) return 5;
    if (absA >= THRESH_FLAT) return 5;
    if (angleRad >= THRESH_SLANT) return 1;
    if (angleRad <= -THRESH_SLANT) return 2;
    return 0;
  }

  // ── 1. FixedStepper (480 Hz Accumulator + Render Interpolation) ───────────
  class FixedStepper {
    constructor(h = FIXED_H, maxSteps = 24) {
      this.h = h;
      this.acc = 0;
      this.maxSteps = maxSteps;
      this.alpha = 0;
      this.stepsLastFrame = 0;
    }

    reset() {
      this.acc = 0;
      this.alpha = 0;
      this.stepsLastFrame = 0;
    }

    accumulate(realDt, stepFn) {
      const clampedDt = clamp(Number.isFinite(realDt) ? realDt : 0, 0, 0.05);
      this.acc = Math.min(this.acc + clampedDt, this.h * this.maxSteps);
      let n = 0;
      while (this.acc + 1e-9 >= this.h && n < this.maxSteps) {
        stepFn(this.h);
        this.acc = Math.max(0, this.acc - this.h);
        n++;
      }
      this.alpha = clamp(this.acc / this.h, 0, 1);
      this.stepsLastFrame = n;
    }
  }

  // ── 2. WindField V2.1 (Phase-Integrated 2D Divergence-Free Curl/Spectral) ─
  const WIND_MODE_COUNT = 12;
  const WIND_GRID_STRIDE = 8; // rebuild double-buffered grid at 60 Hz, lerp smoothly @ 480 Hz

  class WindField {
    constructor(seed = 2027) {
      const rng = mulberry32(seed);
      this.kx = new Float32Array(WIND_MODE_COUNT);
      this.ky = new Float32Array(WIND_MODE_COUNT);
      this.amp = new Float32Array(WIND_MODE_COUNT);
      this.omega = new Float32Array(WIND_MODE_COUNT);
      this.phase0 = new Float32Array(WIND_MODE_COUNT);

      // Wavelengths from 0.45 m to 3.5 m (Kolmogorov -5/6 energy spectrum, zero aliasing),
      // normalized so RMS(u_turb) = 1.0
      let varU = 0;
      for (let i = 0; i < WIND_MODE_COUNT; i++) {
        const frac = i / (WIND_MODE_COUNT - 1);
        const lambda = 3.5 * Math.pow(0.45 / 3.5, frac);
        const kMag = TAU / lambda;
        const dir = rng() * TAU;
        const kx = Math.cos(dir) * kMag;
        const ky = Math.sin(dir) * kMag;
        const vAmp = Math.pow(kMag, -5 / 6);
        const aPsi = vAmp / kMag;
        this.kx[i] = kx;
        this.ky[i] = ky;
        this.amp[i] = aPsi;
        this.omega[i] = 0.22 + 0.36 * Math.sqrt(kMag);
        this.phase0[i] = rng() * TAU;
        varU += 0.5 * (aPsi * ky) * (aPsi * ky);
      }
      const normFactor = varU > 1e-12 ? 1 / Math.sqrt(varU) : 1;
      for (let i = 0; i < WIND_MODE_COUNT; i++) {
        this.amp[i] *= normFactor;
      }

      // Double-buffered coarse bilinear turbulence grid (rebuilt at 120 Hz, C0-lerped at 480 Hz)
      this.gridCols = 12;
      this.gridRows = 5;
      this.gridWidthM = 2.6;
      this.gridHeightM = 1.3;
      const gSize = this.gridCols * this.gridRows;
      this.gridU0 = new Float32Array(gSize);
      this.gridV0 = new Float32Array(gSize);
      this.gridU1 = new Float32Array(gSize);
      this.gridV1 = new Float32Array(gSize);
      this._gridSub = 0;
      this._gridNeedsSync = true;

      // Low-frequency gust envelope harmonics (0.05..0.2 Hz -> range ~0.6..1.6)
      this.gustFreqs = new Float32Array([0.055 * TAU, 0.092 * TAU, 0.137 * TAU, 0.189 * TAU]);
      this.gustPhases = new Float32Array([0.4, 2.1, 4.3, 1.2]);
      this.gustWeights = new Float32Array([0.42, 0.28, 0.18, 0.12]);

      // Continuous phase-integrated advection + critically-damped 2nd-order slider filter (C1!)
      this.targetSlider = 1.2;
      this.slider = 1.2;
      this.sliderVel = 0;
      this.advectX = 0;
      this.gustTime = 0;
      this.uStar = 0;
      this.gustEnv = 1.0;
      this.windDir = 1.0; // smoothly shifts left<->right at low/moderate speeds
      this.turbulenceIntensity = 0.25;
      this.enabled = true;

      // Interactive pointer wake (SI Y-up meters, velocity in m/s)
      this.pointerActive = false;
      this.pointerX = -10;
      this.pointerY = -10;
      this.pointerVX = 0;
      this.pointerVY = 0;
      this.pointerSigma = 0.13;  // Gaussian wake radius (m)
      this.pointerBrushR = 0.06; // Soft physical brush collider radius (m)

      // Mobile shake sensor state (D'Alembert inertial accel + coherent gust burst)
      this.shakeAX = 0; // m/s²
      this.shakeAY = 0; // m/s²
      this.shakeVX = 0; // m/s
      this.shakeVY = 0; // m/s

      this._scratch = { u: 0, v: 0 };
      this._syncDerived();
      this._rebuildTargetGrid(this.gridU0, this.gridV0, this.advectX, this.gustTime);
      this.gridU1.set(this.gridU0);
      this.gridV1.set(this.gridV0);
      this._gridNeedsSync = false;
    }

    _syncDerived() {
      const s = this.enabled ? this.slider : 0;
      this.uStar = s * 0.65; // friction velocity (m/s)
      this.turbulenceIntensity = 0.15 + 0.25 * Math.min(1, s / 2.0);
      // Filtered 1/f gust envelope in [0.6, 1.6]
      const gt = this.gustTime;
      let gSum = 0;
      for (let i = 0; i < 4; i++) {
        gSum += Math.sin(this.gustFreqs[i] * gt + this.gustPhases[i]) * this.gustWeights[i];
      }
      this.gustEnv = clamp(1.0 + 0.55 * gSum, 0.6, 1.6);

      // Slow bidirectional wind-direction shift (~26s lull & reverse cycle) for calm/breeze/fresh wind,
      // blending smoothly to a steady prevailing direction in high gales & storms (slider >= 2.5)
      const dirWave = Math.sin(TAU * 0.038 * gt + 0.5) + 0.35 * Math.sin(TAU * 0.019 * gt + 2.1);
      const dirShape = Math.tanh(dirWave * 1.45);
      const shiftBlend = 1 - smooth(1.6, 2.5, s);
      this.windDir = lerp(1.0, dirShape, shiftBlend);
    }

    setTargetSlider(val) {
      const v = Number(val);
      if (!Number.isFinite(v)) return this.targetSlider;
      this.targetSlider = clamp(v, 0, 3);
      return this.targetSlider;
    }

    // Immediate snap helper used by static tests
    setSliderImmediate(val) {
      const v = clamp(Number(val) || 0, 0, 3);
      this.targetSlider = v;
      this.slider = v;
      this.sliderVel = 0;
      this._syncDerived();
      this._gridNeedsSync = true;
    }

    step(h) {
      // Critically-damped 2nd-order slider filter (C1 continuous velocity -> zero kink on reversal!)
      const omegaS = 4.2;
      const acc = omegaS * omegaS * (this.targetSlider - this.slider) - 2 * omegaS * this.sliderVel;
      this.sliderVel += acc * h;
      this.slider = clamp(this.slider + this.sliderVel * h, 0, 3);
      this._syncDerived();

      // Continuous phase-integrated advection (smooth, zero aliasing, reverses with windDir!)
      const uAdv = (this.uStar / KAPPA) * Math.log((0.5 + Z0) / Z0) * 0.22 * this.windDir;
      this.advectX += uAdv * h;
      this.gustTime += h;

      // Smoothly decay pointer wake velocity so swipes ring down naturally
      if (this.pointerActive || this.pointerVX !== 0 || this.pointerVY !== 0) {
        const pDecay = Math.exp(-h * 10);
        this.pointerVX *= pDecay;
        this.pointerVY *= pDecay;
        if (Math.abs(this.pointerVX) < 1e-3 && Math.abs(this.pointerVY) < 1e-3) {
          this.pointerVX = 0;
          this.pointerVY = 0;
        }
      }

      // Smoothly decay mobile shake acceleration & coherent wind burst
      if (this.shakeAX !== 0 || this.shakeAY !== 0 || this.shakeVX !== 0 || this.shakeVY !== 0) {
        const aDecay = Math.exp(-h * 8.0);
        const vDecay = Math.exp(-h * 3.8);
        this.shakeAX *= aDecay;
        this.shakeAY *= aDecay;
        this.shakeVX *= vDecay;
        this.shakeVY *= vDecay;
        if (Math.abs(this.shakeAX) < 1e-2 && Math.abs(this.shakeAY) < 1e-2) {
          this.shakeAX = 0;
          this.shakeAY = 0;
        }
        if (Math.abs(this.shakeVX) < 1e-2 && Math.abs(this.shakeVY) < 1e-2) {
          this.shakeVX = 0;
          this.shakeVY = 0;
        }
      }

      if (this._gridNeedsSync) {
        this._rebuildTargetGrid(this.gridU0, this.gridV0, this.advectX, this.gustTime);
        this._rebuildTargetGrid(this.gridU1, this.gridV1, this.advectX + uAdv * h * WIND_GRID_STRIDE, this.gustTime + h * WIND_GRID_STRIDE);
        this._gridSub = 0;
        this._gridNeedsSync = false;
      } else {
        this._gridSub++;
        if (this._gridSub >= WIND_GRID_STRIDE) {
          this._gridSub = 0;
          // Swap buffers (zero allocation) and compute next 120 Hz lookahead snapshot
          const tmpU = this.gridU0; this.gridU0 = this.gridU1; this.gridU1 = tmpU;
          const tmpV = this.gridV0; this.gridV0 = this.gridV1; this.gridV1 = tmpV;
          const dtLook = h * WIND_GRID_STRIDE;
          this._rebuildTargetGrid(this.gridU1, this.gridV1, this.advectX + uAdv * dtLook, this.gustTime + dtLook);
        }
      }
    }

    _rebuildTargetGrid(gU, gV, adv, gt) {
      const cols = this.gridCols;
      const rows = this.gridRows;
      const dx = this.gridWidthM / (cols - 1);
      const dz = this.gridHeightM / (rows - 1);
      const kxArr = this.kx, kyArr = this.ky;
      const ampArr = this.amp, omArr = this.omega, phArr = this.phase0;

      for (let r = 0; r < rows; r++) {
        const z = r * dz;
        const off = r * cols;
        for (let c = 0; c < cols; c++) {
          const xEff = c * dx - adv;
          let uT = 0, vT = 0;
          for (let i = 0; i < WIND_MODE_COUNT; i++) {
            const cs = Math.cos(kxArr[i] * xEff + kyArr[i] * z - omArr[i] * gt + phArr[i]);
            const a = ampArr[i] * cs;
            uT += a * kyArr[i];
            vT -= a * kxArr[i];
          }
          gU[off + c] = uT;
          gV[off + c] = vT;
        }
      }
    }

    meanSpeedAt(zMeters) {
      if (this.uStar <= 1e-6) return 0;
      // Monin-Obukhov log-law: 5.51× ratio between z=0.50m and z=0.05m for z0=0.03m
      const ratio = Math.max(zMeters, Z0) / Z0;
      return (this.uStar / KAPPA) * Math.log(ratio);
    }

    sampleVector(xMeters, zMeters, depth, outVec2) {
      if (!this.enabled) {
        outVec2.u = 0;
        outVec2.v = 0;
        return outVec2;
      }

      const uMean = this.meanSpeedAt(zMeters);
      let uOut = 0;
      let vOut = 0;

      if (uMean > 1e-6) {
        if (this._gridNeedsSync) {
          this._rebuildTargetGrid(this.gridU0, this.gridV0, this.advectX, this.gustTime);
          this.gridU1.set(this.gridU0);
          this.gridV1.set(this.gridV0);
          this._gridSub = 0;
          this._gridNeedsSync = false;
        }

        // Bilinear + temporal lookup into double-buffered divergence-free spectral grid
        const cols = this.gridCols;
        const rows = this.gridRows;
        const gw = this.gridWidthM;
        let gx = (xMeters - depth * 0.4) % gw;
        if (gx < 0) gx += gw;
        const fx = (gx / gw) * (cols - 1);
        const fz = clamp(zMeters / this.gridHeightM, 0, 1) * (rows - 1);

        const c0 = Math.min(cols - 2, fx | 0);
        const r0 = Math.min(rows - 2, fz | 0);
        const tx = fx - c0;
        const tz = fz - r0;
        const i00 = r0 * cols + c0;
        const i10 = i00 + 1;
        const i01 = i00 + cols;
        const i11 = i01 + 1;
        const tt = this._gridSub / WIND_GRID_STRIDE;

        const u00 = this.gridU0[i00] + (this.gridU1[i00] - this.gridU0[i00]) * tt;
        const u10 = this.gridU0[i10] + (this.gridU1[i10] - this.gridU0[i10]) * tt;
        const u01 = this.gridU0[i01] + (this.gridU1[i01] - this.gridU0[i01]) * tt;
        const u11 = this.gridU0[i11] + (this.gridU1[i11] - this.gridU0[i11]) * tt;
        const u0 = u00 + (u10 - u00) * tx;
        const u1 = u01 + (u11 - u01) * tx;
        const uTurb = u0 + (u1 - u0) * tz;

        const v00 = this.gridV0[i00] + (this.gridV1[i00] - this.gridV0[i00]) * tt;
        const v10 = this.gridV0[i10] + (this.gridV1[i10] - this.gridV0[i10]) * tt;
        const v01 = this.gridV0[i01] + (this.gridV1[i01] - this.gridV0[i01]) * tt;
        const v11 = this.gridV0[i11] + (this.gridV1[i11] - this.gridV0[i11]) * tt;
        const v0 = v00 + (v10 - v00) * tx;
        const v1 = v01 + (v11 - v01) * tx;
        const vTurb = v0 + (v1 - v0) * tz;

        const I = this.turbulenceIntensity;
        const vertWall = smooth(0.0, 0.14, zMeters);
        uOut = uMean * (this.windDir * this.gustEnv + I * uTurb);
        vOut = uMean * I * vTurb * vertWall;
      }

      // V2.2 Gap C: Zero-mean convective thermal meander dominates calm air (< 0.4)
      // and fades out smoothly as log-law wind rises — eliminates "frozen lean"!
      if (this.slider < 0.75) {
        const meanderBlend = 1 - smooth(0.15, 0.75, this.slider);
        const gt = this.gustTime;
        const phase = xMeters * 0.65 + depth * 1.3;
        const heightGain = 0.35 + 0.65 * clamp(zMeters / 0.5, 0, 1);
        const mU = (0.24 * Math.sin(TAU * 0.085 * gt + phase) + 0.14 * Math.sin(TAU * 0.155 * gt - phase * 0.7)) * heightGain;
        const mV = (0.06 * Math.cos(TAU * 0.115 * gt + phase * 1.1)) * smooth(0.0, 0.14, zMeters);
        uOut += mU * meanderBlend;
        vOut += mV * meanderBlend;
      }

      // High-ROI V2.2: Local Gaussian interactive cursor wake
      if (this.pointerVX !== 0 || this.pointerVY !== 0) {
        const dx = xMeters - this.pointerX;
        const dy = zMeters - this.pointerY;
        const rSq = dx * dx + dy * dy;
        const twoSigSq = 2 * this.pointerSigma * this.pointerSigma;
        if (rSq < twoSigSq * 5) {
          const w = Math.exp(-rSq / twoSigSq) * 0.85;
          uOut += this.pointerVX * w;
          vOut += this.pointerVY * w;
        }
      }

      // Mobile shake sensor coherent gust (whips leaves, grass, and pollen motes together!)
      if (this.shakeVX !== 0 || this.shakeVY !== 0) {
        const hGain = 0.45 + 0.55 * clamp(zMeters / 0.45, 0, 1);
        uOut += this.shakeVX * hGain;
        vOut += this.shakeVY * hGain * smooth(0.0, 0.14, zMeters);
      }

      outVec2.u = uOut;
      outVec2.v = vOut;
      return outVec2;
    }

    // Backward-compatible scalar shim
    sampleWind(t, normX, heightFrac, windSpeed, x, y) {
      if (windSpeed != null && Math.abs(windSpeed - this.targetSlider) > 1e-4) {
        this.setTargetSlider(windSpeed);
      }
      const xm = (x != null ? (normX != null ? normX : 0.5) : (normX || 0.5)) * 1.6;
      const zm = clamp(heightFrac == null ? 0.5 : heightFrac, 0, 1) * 0.85;
      this.sampleVector(xm, zm, 0.5, this._scratch);
      return this._scratch.u;
    }
  }

  // ── 3. StemSolver V2.1 (N=6 Clamped Hybrid Rod, Zero-GC SoA) ──────────────
  //
  // Particle layout (Y-up SI meters):
  //   node[0] = buried clamp anchor (below soil surface along -restDir)
  //   node[1] = soil emergence point (y = 0 or base offset)
  //   nodes[2..5] = 4 free cantilevered segments (total above-ground length = L)
  // Pinning nodes 0 & 1 enforces an exact cantilever clamp at soil emergence.
  const STEM_N = 6;
  const STEM_SEGS = STEM_N - 1;
  const STEM_FREE_SEGS = STEM_N - 2; // 4 free segments

  class StemSolver {
    constructor(config) {
      const cfg = config || {};
      this.length = cfg.length != null ? cfg.length : 0.45; // above-ground free length (m)
      this.dBase = cfg.dBase != null ? cfg.dBase : 0.0045;  // m
      this.taper = cfg.taper != null ? cfg.taper : 0.5;     // 0..0.85
      this.E = cfg.E != null ? cfg.E : 800e6;               // Pa
      this.rho = cfg.rho != null ? cfg.rho : 800;           // kg/m³
      this.cd = cfg.cd != null ? cfg.cd : 1.1;
      this.cf = cfg.cf != null ? cfg.cf : 0.04;
      this.zetaJoint = cfg.zetaJoint != null ? cfg.zetaJoint : 0.15;
      this.gammaInt = cfg.gammaInt != null ? cfg.gammaInt : 1.0;
      this.rootX = cfg.rootX != null ? cfg.rootX : 0;
      this.rootY = cfg.rootY != null ? cfg.rootY : 0;
      this.baseAngle = cfg.baseAngle != null ? cfg.baseAngle : 0; // 0 = straight up (+Y)
      this.depth = cfg.depth != null ? cfg.depth : 1.0;
      this.growth = cfg.growth != null ? cfg.growth : 1.0;

      // Zero-GC SoA typed arrays
      this.x = new Float32Array(STEM_N);
      this.y = new Float32Array(STEM_N);
      this.px = new Float32Array(STEM_N); // previous substep (for interpolation)
      this.py = new Float32Array(STEM_N);
      this.vx = new Float32Array(STEM_N);
      this.vy = new Float32Array(STEM_N);
      this.prevVx = new Float32Array(STEM_N);
      this.prevVy = new Float32Array(STEM_N);
      this.ax = new Float32Array(STEM_N); // parent node acceleration (for leaf lag)
      this.ay = new Float32Array(STEM_N);
      this.fx = new Float32Array(STEM_N);
      this.fy = new Float32Array(STEM_N);
      this.mass = new Float32Array(STEM_N);
      this.invMass = new Float32Array(STEM_N);
      this.dSeg = new Float32Array(STEM_SEGS);
      this.EI = new Float32Array(STEM_N);
      this.kTheta = new Float32Array(STEM_N);
      this.cTheta = new Float32Array(STEM_N);
      this.restTheta = new Float32Array(STEM_N);
      this.dsBase = this.length / STEM_FREE_SEGS;
      this.ds = this.dsBase;

      // External tip force hook (tests/extensions) + synchronous attached HeadSolver (zero lag!)
      this.pendingTipFx = 0;
      this.pendingTipFy = 0;
      this.attachedHead = null;
      this.tipMass = 0;
      this._bloomScale = 1.0;
      this.uniformLoadX = 0;
      this.gravityEnabled = true;

      // Last chosen glyph codes for ±4° angle hysteresis
      this.glyphCodes = new Int8Array(STEM_SEGS);
      this.glyphCodes.fill(0);

      // Scratch wind & head-drag vectors (zero GC)
      this._wind = { u: 0, v: 0 };
      this._headDrag = { fx: 0, fy: 0 };

      // Auto substep count so ω_joint * h_local <= 0.40 even for stiff sunflowers
      this.localSubSteps = 1;

      this.recomputeProperties();
      this.resetPose();
    }

    attachHead(head) {
      this.attachedHead = head || null;
      this.tipMass = head ? head.mass : 0;
      this.recomputeProperties();
    }

    // V2.2 Gap D: Translate x & px together on resize -> ZERO phantom velocity spike!
    remapRoot(newRootX, newRootY) {
      const dx = newRootX - this.rootX;
      const dy = newRootY - this.rootY;
      this.rootX = newRootX;
      this.rootY = newRootY;
      for (let i = 0; i < STEM_N; i++) {
        this.x[i] += dx;
        this.px[i] += dx;
        this.y[i] += dy;
        this.py[i] += dy;
      }
      return { dx, dy };
    }

    recomputeProperties() {
      const ds = this.dsBase;
      this.ds = ds;
      let maxOmega = 0;

      for (let i = 0; i < STEM_N; i++) {
        // u=0 at soil node[1], u=1 at tip node[5]
        const u = clamp((i - 1) / STEM_FREE_SEGS, 0, 1);
        const d = this.dBase * (1 - u * this.taper);
        const area = PI * 0.25 * d * d;
        const I = (PI / 64) * d * d * d * d;
        const ei = this.E * I;
        this.EI[i] = ei;

        // End node gets half segment mass (+ attached blossom mass if HeadSolver attached)
        const lenFactor = (i === STEM_N - 1) ? 0.5 : 1.0;
        const extra = (i === STEM_N - 1) ? this.tipMass : 0;
        const m = Math.max(1e-7, this.rho * area * ds * lenFactor + extra);
        this.mass[i] = m;
        this.invMass[i] = i <= 1 ? 0 : (1 / m);

        if (i < STEM_SEGS) {
          const uMid = clamp((i - 0.5) / STEM_FREE_SEGS, 0, 1);
          this.dSeg[i] = this.dBase * (1 - uMid * this.taper);
        }

        // Interior bending joints: i = 1 (soil clamp), 2, 3, 4
        if (i >= 1 && i <= STEM_N - 2) {
          // Exact Euler-Bernoulli midpoint-rule stiffness:
          // clamp joint i=1 spans half-segment [0, ds/2] -> k_1 = 2*EI/ds
          const k = (i === 1 ? 2.0 : 1.0) * ei / ds;
          const mRef = Math.max(1e-7, this.rho * area * ds);
          const c = 2 * this.zetaJoint * Math.sqrt(k * mRef * ds * ds);
          this.kTheta[i] = k;
          this.cTheta[i] = c;
          const om = Math.sqrt(k / (mRef * ds * ds));
          if (om > maxOmega) maxOmega = om;
        }
      }

      // Coupled high-mode stability check (supports up to 8 local substeps for stiff sunflowers!)
      const coupledMaxOmega = maxOmega * (1.35 + 0.65 * this.zetaJoint);
      const ratio = coupledMaxOmega * FIXED_H;
      this.localSubSteps = ratio > 0.42 ? Math.min(8, Math.ceil(ratio / 0.40)) : 1;
    }

    setRestShapeFromAngles(jointAngles) {
      for (let i = 1; i <= STEM_N - 2; i++) {
        this.restTheta[i] = jointAngles ? (jointAngles[i] || 0) : 0;
      }
      this.resetPose();
    }

    resetPose() {
      const ds = this.dsBase;
      // Node 0 is buried clamp behind soil node 1
      let ang = this.baseAngle; // 0 = +Y straight up, + = tilted right
      this.x[1] = this.rootX;
      this.y[1] = this.rootY;
      this.x[0] = this.rootX - Math.sin(ang) * ds;
      this.y[0] = this.rootY - Math.cos(ang) * ds;
      for (let i = 2; i < STEM_N; i++) {
        if (i > 2) ang += this.restTheta[i - 1];
        this.x[i] = this.x[i - 1] + Math.sin(ang) * ds;
        this.y[i] = this.y[i - 1] + Math.cos(ang) * ds;
      }
      // Note: sign convention of θ = atan2(e1 x e2, e1 . e2) is CCW-positive.
      // Store exact rest θ from rest positions so zero-load equilibrium matches exactly!
      for (let i = 1; i <= STEM_N - 2; i++) {
        const e1x = this.x[i] - this.x[i - 1];
        const e1y = this.y[i] - this.y[i - 1];
        const e2x = this.x[i + 1] - this.x[i];
        const e2y = this.y[i + 1] - this.y[i];
        this.restTheta[i] = Math.atan2(e1x * e2y - e1y * e2x, e1x * e2x + e1y * e2y);
      }
      for (let i = 0; i < STEM_N; i++) {
        this.px[i] = this.x[i];
        this.py[i] = this.y[i];
        this.vx[i] = 0; this.vy[i] = 0;
        this.prevVx[i] = 0; this.prevVy[i] = 0;
        this.ax[i] = 0; this.ay[i] = 0;
        this.fx[i] = 0; this.fy[i] = 0;
      }
      this.pendingTipFx = 0;
      this.pendingTipFy = 0;
    }

    setGrowth(g) {
      const clamped = clamp(g, 0.08, 1.0);
      if (Math.abs(clamped - this.growth) < 1e-4) return;
      const oldDs = this.ds;
      this.growth = clamped;
      const newDs = this.dsBase * clamped;
      this.ds = newDs;
      // Scale positions smoothly relative to soil emergence node 1 when growing
      if (oldDs > 1e-6) {
        const r = newDs / oldDs;
        this.x[0] = this.x[1] + (this.x[0] - this.x[1]) * r;
        this.y[0] = this.y[1] + (this.y[0] - this.y[1]) * r;
        for (let i = 2; i < STEM_N; i++) {
          this.x[i] = this.x[1] + (this.x[i] - this.x[1]) * r;
          this.y[i] = this.y[1] + (this.y[i] - this.y[1]) * r;
        }
      }
    }

    getTipTangentAngle() {
      // Angle from +Y (0 = upright, + = right)
      const dx = this.x[STEM_N - 1] - this.x[STEM_N - 2];
      const dy = this.y[STEM_N - 1] - this.y[STEM_N - 2];
      return Math.atan2(dx, dy);
    }

    totalArcLength() {
      let s = 0;
      for (let i = 1; i < STEM_SEGS; i++) {
        s += Math.hypot(this.x[i + 1] - this.x[i], this.y[i + 1] - this.y[i]);
      }
      return s;
    }

    step(hOuter, windField) {
      const subs = this.localSubSteps;
      const h = hOuter / subs;
      const ds = this.ds;
      const dampExp = Math.exp(-this.gammaInt * h);
      const x = this.x, y = this.y;
      const px = this.px, py = this.py;
      const vx = this.vx, vy = this.vy;
      const fx = this.fx, fy = this.fy;
      const windOut = this._wind;
      const gGrowth = this.growth;
      const tipFxExt = this.pendingTipFx;
      const tipFyExt = this.pendingTipFy;
      this.pendingTipFx = 0;
      this.pendingTipFy = 0;

      // Save start-of-outer-step positions for render interpolation
      for (let i = 0; i < STEM_N; i++) {
        px[i] = x[i];
        py[i] = y[i];
        this.prevVx[i] = vx[i];
        this.prevVy[i] = vy[i];
      }

      for (let sub = 0; sub < subs; sub++) {
        const stemGravScale = gGrowth;
        const headGravScale = this.attachedHead ? this._bloomScale : 0;
        const stemTipMass = Math.max(0, this.mass[STEM_N - 1] - this.tipMass);
        const sAX = windField && windField.shakeAX ? -windField.shakeAX * 0.85 : 0;
        const sAY = windField && windField.shakeAY ? -windField.shakeAY * 0.45 : 0;
        for (let i = 0; i < STEM_N; i++) {
          if (i >= 2) {
            // Sprouting stems carry only opened bloom weight + D'Alembert shake inertia!
            const effMass = i === STEM_N - 1
              ? (stemTipMass * stemGravScale + this.tipMass * headGravScale)
              : (this.mass[i] * stemGravScale);
            fx[i] = sAX !== 0 ? effMass * sAX : 0;
            fy[i] = (this.gravityEnabled ? -effMass * G_ACCEL : 0) + (sAY !== 0 ? effMass * sAY : 0);
          } else {
            fx[i] = 0;
            fy[i] = 0;
          }
        }

        // Optional uniform lateral test load (for Section 11 transverse statics test)
        if (this.uniformLoadX !== 0) {
          for (let i = 1; i < STEM_SEGS; i++) {
            const halfF = 0.5 * this.uniformLoadX * ds;
            fx[i] += halfF;
            fx[i + 1] += halfF;
          }
        }

        // 1. Explicit angular bending springs (tapered EI/ds) with exact atan2 gradient
        // V2.2 Gap A: Biomechanical lignification E_eff(g) = E * g^4 cancels the 1/ds^2 sprout spike,
        // plus hard stability ceiling kThetaMax = 0.12 * m_eff * ds^2 / h^2 prevents NaN unconditionally!
        const g2 = gGrowth * gGrowth;
        const kScale = g2 * g2; // g^4 -> ω_joint ∝ sqrt(g) -> 0 as g → 0.08!
        const cScale = g2;      // sqrt(kScale) keeps damping ratio constant during sprouting
        const invH2 = 1 / (h * h);
        const ds2 = ds * ds;
        for (let i = 1; i <= STEM_N - 2; i++) {
          const ax = x[i - 1], ay = y[i - 1];
          const bx = x[i],     by = y[i];
          const cx = x[i + 1], cy = y[i + 1];
          const e1x = bx - ax, e1y = by - ay;
          const e2x = cx - bx, e2y = cy - by;
          const l1sq = e1x * e1x + e1y * e1y;
          const l2sq = e2x * e2x + e2y * e2y;
          if (l1sq < 1e-10 || l2sq < 1e-10) continue;

          const theta = Math.atan2(e1x * e2y - e1y * e2x, e1x * e2x + e1y * e2y);
          const C = wrapPi(theta - this.restTheta[i]);

          const g1x = -e1y / l1sq, g1y = e1x / l1sq;
          const g2x = -e2y / l2sq, g2y = e2x / l2sq;
          const gbx = -g1x - g2x,  gby = -g1y - g2y;

          const cDot = g1x * vx[i - 1] + g1y * vy[i - 1]
                     + gbx * vx[i]     + gby * vy[i]
                     + g2x * vx[i + 1] + g2y * vy[i + 1];

          const mEffJoint = this.mass[i + 1];
          const kCap = 0.12 * mEffJoint * ds2 * invH2;
          const kJoint = Math.min(this.kTheta[i] * kScale, kCap);
          const cJoint = Math.min(this.cTheta[i] * cScale, 0.35 * mEffJoint * ds2 / h);
          const tau = kJoint * C + cJoint * cDot;
          fx[i - 1] -= tau * g1x; fy[i - 1] -= tau * g1y;
          fx[i]     -= tau * gbx; fy[i]     -= tau * gby;
          fx[i + 1] -= tau * g2x; fy[i + 1] -= tau * g2y;
        }

        // 2. Per-segment Normal + Tangential relative-velocity drag (Vogel streamlining!)
        // Runs even in calm air (u=0, v=0) so plucked stems experience physical still-air damping
        if (windField) {
          const hasWind = windField.enabled;
          const halfRhoCdDs = 0.5 * RHO_AIR * this.cd * ds;
          const halfRhoCfPiDs = 0.5 * RHO_AIR * this.cf * PI * ds;
          const dSegArr = this.dSeg;
          for (let i = 1; i < STEM_SEGS; i++) {
            const x0 = x[i], y0 = y[i];
            const x1 = x[i + 1], y1 = y[i + 1];
            const ex = x1 - x0, ey = y1 - y0;
            const len = Math.sqrt(ex * ex + ey * ey);
            if (len < 1e-6) continue;
            const invLen = 1 / len;
            const tx = ex * invLen, ty = ey * invLen;
            const nx = -ty, ny = tx;

            if (hasWind) {
              const mx = 0.5 * (x0 + x1);
              const my = 0.5 * (y0 + y1);
              windField.sampleVector(mx, my > 0 ? my : 0, this.depth, windOut);
            } else {
              windOut.u = 0; windOut.v = 0;
            }

            const rvx = windOut.u - 0.5 * (vx[i] + vx[i + 1]);
            const rvy = windOut.v - 0.5 * (vy[i] + vy[i + 1]);
            const vn = rvx * nx + rvy * ny;
            const vt = rvx * tx + rvy * ty;
            const dSeg = dSegArr[i];

            const fN = halfRhoCdDs * dSeg * (vn < 0 ? -vn : vn) * vn;
            const fT = halfRhoCfPiDs * dSeg * (vt < 0 ? -vt : vt) * vt;
            const hdx = 0.5 * (fN * nx + fT * tx);
            const hdy = 0.5 * (fN * ny + fT * ty);

            fx[i] += hdx;     fy[i] += hdy;
            fx[i + 1] += hdx; fy[i + 1] += hdy;
          }
        }

        // 3. V2.2 Gap B: Synchronous blossom sail drag on tip particle N-1 (zero lag, exact Newton 3rd!)
        if (this.attachedHead) {
          const tip = STEM_N - 1;
          const hd = this._headDrag;
          this.attachedHead.computeAeroDrag(h, x[tip], y[tip], vx[tip], vy[tip], windField, this._bloomScale, this.depth, hd);
          fx[tip] += hd.fx;
          fy[tip] += hd.fy;
        }
        if (tipFxExt !== 0 || tipFyExt !== 0) {
          fx[STEM_N - 1] += tipFxExt;
          fy[STEM_N - 1] += tipFyExt;
        }

        // 4. Save substep-start coords for PBD velocity update, then predict
        const invMassArr = this.invMass;
        const h2 = h * h;
        for (let i = 2; i < STEM_N; i++) {
          const im = invMassArr[i];
          const ox = x[i], oy = y[i];
          const nxp = ox + vx[i] * h + fx[i] * im * h2;
          const nyp = oy + vy[i] * h + fy[i] * im * h2;
          vx[i] = ox;
          vy[i] = oy;
          x[i] = nxp;
          y[i] = nyp;
        }

        // 5. Project rigid PBD distance constraints (6 Gauss-Seidel passes -> <0.05% arc error)
        const dSegArr2 = this.dSeg;
        const headPad = this.attachedHead ? this.attachedHead.rHead * 0.55 : 0;
        const pActive = windField && windField.pointerActive;
        const pX = pActive ? windField.pointerX : -10;
        const pY = pActive ? windField.pointerY : -10;
        const pR = pActive ? windField.pointerBrushR : 0;
        for (let iter = 0; iter < 6; iter++) {
          for (let i = 1; i < STEM_SEGS; i++) {
            const x0 = x[i], y0 = y[i];
            const x1 = x[i + 1], y1 = y[i + 1];
            const dx = x1 - x0;
            const dy = y1 - y0;
            const dist = Math.sqrt(dx * dx + dy * dy) || 1e-9;
            const diff = (dist - ds) / dist;
            const w0 = invMassArr[i];
            const w1 = invMassArr[i + 1];
            const wSum = w0 + w1;
            if (wSum <= 0) continue;
            const invWSum = diff / wSum;
            const s0 = w0 * invWSum;
            const s1 = w1 * invWSum;
            x[i]     = x0 + dx * s0;
            y[i]     = y0 + dy * s0;
            x[i + 1] = x1 - dx * s1;
            y[i + 1] = y1 - dy * s1;
          }
          // Soft circular cursor brush collider + ground plane clamp
          for (let i = 2; i < STEM_N; i++) {
            const pad = (i === STEM_N - 1 && headPad > 0) ? headPad : dSegArr2[i - 1] * 0.5;
            if (pActive) {
              const cdx = x[i] - pX;
              const cdy = y[i] - pY;
              const minR = pR + (i === STEM_N - 1 ? headPad * 0.65 : 0.008);
              const d2 = cdx * cdx + cdy * cdy;
              if (d2 < minR * minR && d2 > 1e-9) {
                const d = Math.sqrt(d2);
                const push = (minR - d) * 0.35;
                x[i] += (cdx / d) * push;
                y[i] += (cdy / d) * push;
              }
            }
            if (y[i] < pad) {
              y[i] = pad;
            }
          }
        }

        // 6. Velocity update with exact exponential internal damping (NaN-guarded)
        const invH = 1 / h;
        for (let i = 2; i < STEM_N; i++) {
          const ox = vx[i];
          const oy = vy[i];
          let nvx = (x[i] - ox) * invH * dampExp;
          let nvy = (y[i] - oy) * invH * dampExp;
          // Ground soil friction when resting on floor
          if (y[i] <= this.dSeg[i - 1] * 0.5 + 1e-4) {
            nvx *= 0.75;
          }
          if (!Number.isFinite(nvx) || !Number.isFinite(nvy) || !Number.isFinite(x[i]) || !Number.isFinite(y[i])) {
            this.resetPose();
            return;
          }
          vx[i] = nvx;
          vy[i] = nvy;
        }
      }

      // Compute smoothed parent node accelerations for leaf inertial lag
      const invHO = 1 / Math.max(hOuter, 1e-6);
      for (let i = 2; i < STEM_N; i++) {
        const rawAx = (vx[i] - this.prevVx[i]) * invHO;
        const rawAy = (vy[i] - this.prevVy[i]) * invHO;
        this.ax[i] = lerp(this.ax[i], clamp(rawAx, -60, 60), 0.35);
        this.ay[i] = lerp(this.ay[i], clamp(rawAy, -60, 60), 0.35);
      }
    }

    // Apply positional separation impulse from ContactSolver directly to tip node
    applyContactOffset(dx, dy, dvx, dvy) {
      const tip = STEM_N - 1;
      this.x[tip] += dx;
      this.y[tip] += dy;
      this.vx[tip] += dvx;
      this.vy[tip] += dvy;
    }
  }

  // ── 4. LeafSolver V2.1 (2-Segment Blade + Reconfiguration + 2.5D Twist) ───
  // Keep exported alias SeamlessLeaf for backward compatibility!
  class LeafSolver {
    constructor(stemNodeIdx, side, sizeScale, baseElev, shape, bio) {
      this.stemNodeIdx = stemNodeIdx;
      this.side = side;          // -1 = left, +1 = right
      this.sizeScale = sizeScale;
      this.baseElev = baseElev;
      this.shape = shape || 'serrated';
      this.bio = bio || {};

      // SI blade dimensions (meters)
      this.baseLength = 0.085 * sizeScale;
      this.baseWidth = this.baseLength * (this.shape === 'lance' ? 0.32 : this.shape === 'strap' ? 0.42 : 0.64);
      this.rhoAreal = this.bio.rhoLeaf != null ? this.bio.rhoLeaf : 0.09;
      this.cd = this.bio.cdLeaf != null ? this.bio.cdLeaf : 1.45;
      this.rReconfig = this.bio.rReconfig != null ? this.bio.rReconfig : 0.68;

      // 3-node compliant chain (base pinned to stem node, mid, tip) in SI Y-up meters
      this.x = new Float32Array(3);
      this.y = new Float32Array(3);
      this.px = new Float32Array(3);
      this.py = new Float32Array(3);
      this.vx = new Float32Array(3);
      this.vy = new Float32Array(3);

      // Reconfiguration fold state σ ∈ [0, 1]
      this.sigma = 0;
      // 2.5D midrib roll/twist ψ ∈ [-π/2, π/2] (edge-on load dumping & foreshortening!)
      this.psi = 0;
      this.psiVel = 0;

      this.growth = 1.0;
      this.segLen = this.baseLength * 0.5;
      this.massMid = 0.001;
      this.massTip = 0.0007;

      this._wind = { u: 0, v: 0 };
      this._leafBuckets = new Array(COLOR_LUT[4].length);
      for (let i = 0; i < this._leafBuckets.length; i++) this._leafBuckets[i] = [];

      // Render-space interpolated length (px) updated in layout
      this.leafLenPx = 80;
    }

    _restAngle(segIdx) {
      // Y-up angle from +X: right leaf points near +baseElev; left leaf near PI - baseElev
      const arch = this.shape === 'strap' ? [0.16, -0.20] : [0.10, -0.32];
      const elev = this.baseElev + arch[segIdx];
      return this.side > 0 ? elev : (PI - elev);
    }

    resetToAnchor(ax, ay) {
      const seg = Math.max(0.005, this.baseLength * 0.5 * this.growth);
      this.segLen = seg;
      this.x[0] = ax; this.y[0] = ay;
      const a0 = this._restAngle(0);
      const a1 = this._restAngle(1);
      this.x[1] = ax + Math.cos(a0) * seg;
      this.y[1] = ay + Math.sin(a0) * seg;
      this.x[2] = this.x[1] + Math.cos(a1) * seg;
      this.y[2] = this.y[1] + Math.sin(a1) * seg;
      for (let i = 0; i < 3; i++) {
        this.px[i] = this.x[i];
        this.py[i] = this.y[i];
        this.vx[i] = 0;
        this.vy[i] = 0;
      }
      this.sigma = 0;
      this.psi = 0;
      this.psiVel = 0;
    }

    step(h, ax, ay, avx, avy, aParentX, aParentY, stemTilt, windField, depth, growFactor) {
      const g = clamp(growFactor, 0.08, 1.0);
      this.growth = g;
      const seg = this.baseLength * 0.5 * g;
      this.segLen = seg;

      // Growth scaling: length ∝ g, area ∝ g², mass ∝ g², bending stiffness ∝ g³
      const A0 = 0.62 * this.baseLength * this.baseWidth * g * g;
      const mTotal = Math.max(1e-5, this.rhoAreal * A0);
      this.massMid = mTotal * 0.58;
      this.massTip = mTotal * 0.42;
      const kBendBase = 0.00055 * (this.shape === 'strap' ? 2.4 : 1.0) * (g * g * g + 0.0005);

      const x = this.x, y = this.y;
      const vx = this.vx, vy = this.vy;
      for (let i = 0; i < 3; i++) {
        this.px[i] = x[i];
        this.py[i] = y[i];
      }

      // Pin base to live stem node
      x[0] = ax; y[0] = ay;
      vx[0] = avx; vy[0] = avy;

      const windOut = this._wind;
      const midX = 0.5 * (x[1] + x[2]);
      const midY = 0.5 * (y[1] + y[2]);
      if (windField && windField.enabled) {
        windField.sampleVector(midX, Math.max(0, midY), depth, windOut);
      } else {
        windOut.u = 0; windOut.v = 0;
      }

      const rvx = windOut.u - 0.5 * (vx[1] + vx[2]);
      const rvy = windOut.v - 0.5 * (vy[1] + vy[2]);
      const vrSq = rvx * rvx + rvy * rvy;
      const vrMag = Math.sqrt(vrSq);

      // 1. Midrib fold / drag reconfiguration σ ∈ [0, 1] (7 Hz response to dynamic pressure)
      const qDyn = 0.5 * RHO_AIR * vrSq;
      const sigmaTarget = clamp(qDyn / (qDyn + 7.5), 0, 1);
      this.sigma += (sigmaTarget - this.sigma) * (1 - Math.exp(-h * TAU * 7.0));

      // 2. 2.5D Midrib Roll / Twist Oscillator ψ ∈ [-π/2, π/2]
      const bdx = x[2] - x[0];
      const bdy = y[2] - y[0];
      const bLen = Math.hypot(bdx, bdy) || 1e-4;
      const bnx = -bdy / bLen;
      const bny = bdx / bLen;
      const vn = rvx * bnx + rvy * bny;
      const iRoll = Math.max(1e-7, 0.25 * mTotal * this.baseWidth * this.baseWidth * g * g);
      const kRoll = iRoll * (TAU * 3.8) * (TAU * 3.8);
      const cRoll = 2 * 0.28 * Math.sqrt(kRoll * iRoll);
      const tauAero = Math.sign(vn) * vn * vn * Math.cos(this.psi) * 0.5 * RHO_AIR * A0 * this.baseWidth * 0.55;
      const tauRoll = tauAero - kRoll * this.psi;
      this.psiVel += (tauRoll / iRoll) * h;
      this.psiVel *= Math.exp(-cRoll * h / iRoll); // implicit exponential damping
      this.psi = clamp(this.psi + this.psiVel * h, -PI * 0.5, PI * 0.5);

      // Effective drag area shrinks with BOTH reconfiguration fold σ AND edge-on roll ψ!
      const cosPsi = Math.abs(Math.cos(this.psi));
      const aEff = A0 * (1 - this.rReconfig * this.sigma) * (0.25 + 0.75 * cosPsi);

      // NO fake sine flutter! Pure aerodynamic drag + compliance + roll!
      const fDragMag = 0.5 * RHO_AIR * this.cd * aEff * vrMag;
      const fdx = fDragMag * rvx;
      const fdy = fDragMag * rvy;

      // Save pre-step coords
      const ox1 = x[1], oy1 = y[1];
      const ox2 = x[2], oy2 = y[2];

      // Rest-pose angular springs (base relative to stemTilt + mid arch)
      const r0 = this._restAngle(0) - stemTilt * 0.85;
      const r1 = this._restAngle(1) - stemTilt * 0.85;
      const t1x = x[0] + Math.cos(r0) * seg;
      const t1y = y[0] + Math.sin(r0) * seg;
      const t2x = x[1] + Math.cos(r1) * seg;
      const t2y = y[1] + Math.sin(r1) * seg;
      const kPos1 = kBendBase / (seg * seg);
      const kPos2 = kBendBase * 0.55 / (seg * seg);

      // Forces: gravity + parent stem inertial lag (-m * a_parent) + drag + bending
      const f1x = (t1x - x[1]) * kPos1 - this.massMid * aParentX + fdx * 0.42;
      const f1y = (t1y - y[1]) * kPos1 - this.massMid * (G_ACCEL + aParentY) + fdy * 0.42;
      const f2x = (t2x - x[2]) * kPos2 - this.massTip * aParentX + fdx * 0.58;
      const f2y = (t2y - y[2]) * kPos2 - this.massTip * (G_ACCEL + aParentY) + fdy * 0.58;

      x[1] += vx[1] * h + (f1x / this.massMid) * h * h;
      y[1] += vy[1] * h + (f1y / this.massMid) * h * h;
      x[2] += vx[2] * h + (f2x / this.massTip) * h * h;
      y[2] += vy[2] * h + (f2y / this.massTip) * h * h;

      // 3 Gauss-Seidel distance passes keeping exact blade length
      for (let iter = 0; iter < 3; iter++) {
        x[0] = ax; y[0] = ay;
        let dx = x[1] - x[0], dy = y[1] - y[0];
        let dist = Math.hypot(dx, dy) || 1e-6;
        let diff = (dist - seg) / dist;
        x[1] -= dx * diff;
        y[1] -= dy * diff;

        dx = x[2] - x[1]; dy = y[2] - y[1];
        dist = Math.hypot(dx, dy) || 1e-6;
        diff = (dist - seg) / dist;
        x[1] += dx * diff * 0.30;
        y[1] += dy * diff * 0.30;
        x[2] -= dx * diff * 0.70;
        y[2] -= dy * diff * 0.70;
      }

      // Ground plane clamp
      if (y[1] < 0.004) y[1] = 0.004;
      if (y[2] < 0.004) y[2] = 0.004;

      // Exact exponential internal damping
      const damp = Math.exp(-3.2 * h);
      const invH = 1 / h;
      vx[1] = Number.isFinite(x[1]) ? (x[1] - ox1) * invH * damp : 0;
      vy[1] = Number.isFinite(y[1]) ? (y[1] - oy1) * invH * damp : 0;
      vx[2] = Number.isFinite(x[2]) ? (x[2] - ox2) * invH * damp : 0;
      vy[2] = Number.isFinite(y[2]) ? (y[2] - oy2) * invH * damp : 0;
      if (!Number.isFinite(x[1]) || !Number.isFinite(x[2])) {
        this.resetToAnchor(ax, ay);
      }
    }

    draw(ctx, growFactor, cellW, cellH, fontSize, pxPerMeter, H, alpha) {
      if (growFactor <= 0.03) return;

      const lut = COLOR_LUT[4];
      const ramp = GLYPHS.leaf;
      const buckets = this._leafBuckets;
      for (let i = 0; i < buckets.length; i++) buckets[i].length = 0;

      // Interpolate physics coords (SI Y-up) -> canvas pixels (Y-down)
      const x0 = lerp(this.px[0], this.x[0], alpha) * pxPerMeter;
      const y0 = H - lerp(this.py[0], this.y[0], alpha) * pxPerMeter;
      const x1 = lerp(this.px[1], this.x[1], alpha) * pxPerMeter;
      const y1 = H - lerp(this.py[1], this.y[1], alpha) * pxPerMeter;
      const x2 = lerp(this.px[2], this.x[2], alpha) * pxPerMeter;
      const y2 = H - lerp(this.py[2], this.y[2], alpha) * pxPerMeter;

      const cx = 2 * x1 - 0.5 * (x0 + x2);
      const cy = 2 * y1 - 0.5 * (y0 + y2);

      // 2.5D roll foreshortening + underside flash when |ψ| > 0.65!
      const foreshorten = Math.max(0.22, Math.abs(Math.cos(this.psi)));
      const undersideFlash = Math.abs(this.psi) > 0.65 ? 0.14 : 0.0;

      const currentLen = this.leafLenPx * growFactor;
      const stepAlong = Math.max(cellW * 0.92, 6.2);
      const stepAcross = Math.max(cellH * 0.80, 7.6);
      const stations = Math.max(3, Math.ceil(currentLen / stepAlong));
      const widthMaturity = smooth(0.08, 0.92, growFactor);

      for (let i = 1; i <= stations; i++) {
        const t = i / stations;
        const u = 1 - t;
        const px = u * u * x0 + 2 * u * t * cx + t * t * x2;
        const py = u * u * y0 + 2 * u * t * cy + t * t * y2;
        const tx = 2 * u * (cx - x0) + 2 * t * (x2 - cx);
        const ty = 2 * u * (cy - y0) + 2 * t * (y2 - cy);
        const tLen = Math.hypot(tx, ty) || 1;
        const nx = -ty / tLen;
        const ny = tx / tLen;

        const s = t * growFactor;
        const taperTip = growFactor < 0.98 ? smooth(1.0, 0.72, t) : 1.0;
        const halfW = this.leafLenPx * leafProfile(this.shape, s) * widthMaturity * (0.35 + 0.65 * taperTip) * foreshorten;

        if (s <= 0.16 || this.shape === 'feathery') {
          const ci = Math.min(lut.length - 1, 8);
          buckets[ci].push(s < 0.08 ? '=' : '-', px, py);
        }
        if (halfW < 1.8) continue;

        const rows = Math.max(1, Math.round(halfW / stepAcross));
        for (let r = -rows; r <= rows; r++) {
          const v = r / rows;
          const av = Math.abs(v);
          if (this.shape === 'feathery' && halfW < this.leafLenPx * 0.11 && av > 0.25) continue;

          const rib = Math.exp(-(v / 0.14) * (v / 0.14));
          const lateral = Math.pow(Math.max(0, Math.sin((s * 14 - av * 4.8) * PI)), 6);
          const rim = smooth(0.72, 1.0, av);
          const tone = clamp(0.42 + 0.22 * s + 0.16 * (1 - av) + 0.20 * rib + 0.14 * lateral + 0.20 * rim + undersideFlash, 0.34, 1.0);
          const gIdx = clamp(Math.round(tone * (ramp.length - 1)), 2, ramp.length - 1);
          const cIdx = clamp(Math.round(tone * (lut.length - 1)), 1, lut.length - 1);

          let ch = ramp[gIdx];
          if (rib > 0.74) ch = s < 0.7 ? '-' : '.';
          else if (rim > 0.80 && this.shape === 'serrated') ch = '*';
          else if (lateral > 0.78) ch = v < 0 ? '/' : '\\';

          buckets[cIdx].push(ch, px + nx * v * halfW, py + ny * v * halfW);
        }
      }

      ctx.font = `500 ${fontSize}px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < buckets.length; i++) {
        const arr = buckets[i];
        if (!arr.length) continue;
        ctx.fillStyle = lut[i];
        for (let j = 0; j < arr.length; j += 3) {
          ctx.fillText(arr[j], arr[j + 1], arr[j + 2]);
        }
      }
    }
  }

  // ── 5. HeadSolver V2.1 (Rigid-Body Blossom + Compliant Neck + Newton 3rd) ─
  class HeadSolver {
    constructor(bio, scale = 1.0) {
      const b = bio || {};
      this.mass = Math.max(0.002, (b.mHead != null ? b.mHead : 0.012) * Math.pow(scale, 2.2));
      this.rHead = Math.max(0.018, (b.rHead != null ? b.rHead : 0.038) * scale);
      this.inertia = 0.4 * this.mass * this.rHead * this.rHead; // solid sphere 2/5 m r²
      this.cd = b.cdHead != null ? b.cdHead : 1.18;
      this.aFace = PI * this.rHead * this.rHead;
      this.aProfile = 0.48 * this.aFace;

      // Compliant neck spring (stable at 480 Hz: ω_neck·h ≈ 0.09 << 0.4)
      const wNeck = TAU * 7.2;
      this.neckK = this.mass * wNeck * wNeck;
      this.neckC = 2 * 0.72 * this.mass * wNeck;

      // Torsional neck stiffness + MANDATORY implicit damping
      const wRot = TAU * 3.8;
      this.neckThetaK = this.inertia * wRot * wRot;
      this.neckThetaC = 2 * 0.48 * Math.sqrt(this.neckThetaK * this.inertia);

      this.x = 0; this.y = 0;
      this.px = 0; this.py = 0;
      this.vx = 0; this.vy = 0;
      this.prevVx = 0; this.prevVy = 0;
      this.ax = 0; this.ay = 0;
      this.theta = 0;
      this.pTheta = 0;
      this.omega = 0;

      // 6-sector lightweight petal micro-deflection polish
      this.petalOffset = new Float32Array(6);
      this.petalVel = new Float32Array(6);

      // Blossom reconfiguration fold in strong storms (petals cup inward to dump drag!)
      this.fold = 0;

      // Pollen shedding cooldown & burst trigger
      this.shedAccumulator = 0;
      this._wind = { u: 0, v: 0 };
    }

    resetToStem(stem) {
      const tip = STEM_N - 1;
      const tang = stem.getTipTangentAngle();
      this.x = stem.x[tip];
      this.y = stem.y[tip];
      this.px = this.x;
      this.py = this.y;
      this.vx = 0; this.vy = 0;
      this.prevVx = 0; this.prevVy = 0;
      this.ax = 0; this.ay = 0;
      this.theta = tang;
      this.pTheta = tang;
      this.omega = 0;
      this.fold = 0;
      this.petalOffset.fill(0);
      this.petalVel.fill(0);
      this.shedAccumulator = 0;
      // V2.2 Gap B: Attach blossom center directly as particle N-1 of stem rod
      // (zero stretch, zero 1-substep lag, exact Newton's 3rd law automatically!)
      stem.attachHead(this);
    }

    computeAeroDrag(h, hx, hy, hvx, hvy, windField, bloomScale, depth, outForce) {
      outForce.fx = 0;
      outForce.fy = 0;
      if (!windField) return outForce;
      const windOut = this._wind;
      if (windField.enabled) {
        windField.sampleVector(hx, Math.max(0, hy + this.rHead * 0.6), depth, windOut);
      } else {
        windOut.u = 0;
        windOut.v = 0;
      }
      const rvx = windOut.u - hvx;
      const rvy = windOut.v - hvy;
      const vrSq = rvx * rvx + rvy * rvy;
      const vrMag = Math.sqrt(vrSq);
      if (vrMag <= 1e-5) return outForce;

      // Gentle petal cupping under storm dynamic pressure
      const aScale = Math.max(0.12, bloomScale * bloomScale);
      const qDyn = 0.5 * RHO_AIR * vrSq;
      const foldTarget = clamp(qDyn / (qDyn + 130), 0, 1);
      this.fold += (foldTarget - this.fold) * (1 - Math.exp(-h * 14));
      const reconfig = 1 - 0.25 * this.fold;

      const hxDir = Math.sin(this.theta);
      const hyDir = Math.cos(this.theta);
      const align = Math.abs((rvx * hxDir + rvy * hyDir) / vrMag);
      const aEff = (this.aProfile + (this.aFace - this.aProfile) * align) * aScale * reconfig;
      const fMag = 0.5 * RHO_AIR * this.cd * aEff * vrMag;
      outForce.fx = fMag * rvx;
      outForce.fy = fMag * rvy;
      return outForce;
    }

    step(h, stem, windField, bloomScale, depth, onPollenShed) {
      const tip = STEM_N - 1;
      const tipTang = stem.getTipTangentAngle();

      this.px = this.x;
      this.py = this.y;
      this.pTheta = this.theta;
      this.prevVx = this.vx;
      this.prevVy = this.vy;

      // Ensure stem carries blossom synchronously if caller didn't resetToStem first
      if (stem.attachedHead !== this) {
        stem.attachHead(this);
      }
      stem._bloomScale = bloomScale;

      // Blossom center IS particle N-1 of the stem rod (zero stretch, zero lag!)
      this.x = stem.x[tip];
      this.y = stem.y[tip];
      this.vx = stem.vx[tip];
      this.vy = stem.vy[tip];

      // Torsional neck spring with MANDATORY implicit exponential damping
      const tauNeck = this.neckThetaK * wrapPi(tipTang - this.theta);
      this.omega += (tauNeck / this.inertia) * h;
      this.omega *= Math.exp(-this.neckThetaC * h / this.inertia);
      this.theta = wrapPi(this.theta + this.omega * h);

      // Acceleration tracking (for petal micro-deflection & pollen shedding)
      this.ax = (this.vx - this.prevVx) / h;
      this.ay = (this.vy - this.prevVy) / h;
      const aMag = Math.sqrt(this.ax * this.ax + this.ay * this.ay);

      // 6-sector petal micro-deflection
      const wp = TAU * 4.6;
      const kp = wp * wp;
      const cp = 2 * 0.32 * wp;
      const fdx = stem._headDrag.fx;
      for (let s = 0; s < 6; s++) {
        const sAng = (s / 6) * TAU;
        const drive = (this.ax * Math.cos(sAng) + fdx * 12) * 0.008;
        this.petalVel[s] += (kp * (clamp(drive, -0.22, 0.22) - this.petalOffset[s]) - cp * this.petalVel[s]) * h;
        this.petalOffset[s] += this.petalVel[s] * h;
      }

      // Acceleration-triggered pollen shedding when gusts whip blossom hard
      if (onPollenShed && bloomScale > 0.75 && aMag > 7.5) {
        this.shedAccumulator += (aMag - 7.5) * h * 0.45;
        if (this.shedAccumulator >= 1.0) {
          this.shedAccumulator -= 1.0;
          onPollenShed(this.x, this.y + this.rHead * 0.75, this.vx, this.vy, depth);
        }
      }

      if (!Number.isFinite(this.x) || !Number.isFinite(this.y) || !Number.isFinite(this.theta)) {
        this.resetToStem(stem);
      }
    }
  }

  // ── 6. GrassSolver V2.1 (Per-Blade 3-Node PBD Chains, Zero-GC SoA) ────────
  class GrassSolver {
    constructor(count = 100, seed = 4242) {
      this.count = count;
      this.seed = seed;
      const totalNodes = count * 3;
      this.x = new Float32Array(totalNodes);
      this.y = new Float32Array(totalNodes);
      this.px = new Float32Array(totalNodes);
      this.py = new Float32Array(totalNodes);
      this.vx = new Float32Array(totalNodes);
      this.vy = new Float32Array(totalNodes);
      this.restAngle = new Float32Array(count);
      this.segLen = new Float32Array(count);
      this.diam = new Float32Array(count);
      this.kBend = new Float32Array(count);
      this.mass = new Float32Array(count);
      this.tone = new Float32Array(count);
      this.glyph1 = new Int8Array(count);
      this.glyph2 = new Int8Array(count);
      this._wind = { u: 0, v: 0 };
      this.widthM = 1.6;
    }

    build(widthM) {
      this.widthM = Math.max(0.4, widthM);
      const rng = mulberry32(this.seed);
      const n = this.count;
      for (let i = 0; i < n; i++) {
        // Length 0.05..0.12 m, diameter 0.5..1.0 mm, E = 5..20 MPa (target f1 ≈ 2..5 Hz)
        const baseX = ((i + 0.1 + rng() * 0.8) / n) * this.widthM;
        const L = 0.05 + rng() * 0.075;
        const d = 0.0005 + rng() * 0.0005;
        const E = (5 + rng() * 15) * 1e6;
        const I = (PI / 64) * d * d * d * d;
        const seg = L * 0.5;
        const mSeg = Math.max(1e-6, 750 * PI * 0.25 * d * d * seg);
        const lean = (rng() - 0.5) * 0.36;

        this.segLen[i] = seg;
        this.diam[i] = d;
        this.kBend[i] = (E * I) / seg;
        this.mass[i] = mSeg;
        this.restAngle[i] = lean;
        this.tone[i] = 0.34 + rng() * 0.62;
        this.glyph1[i] = 0;
        this.glyph2[i] = 0;

        const b = i * 3;
        this.x[b] = baseX;
        this.y[b] = 0;
        this.x[b + 1] = baseX + Math.sin(lean) * seg;
        this.y[b + 1] = Math.cos(lean) * seg;
        this.x[b + 2] = this.x[b + 1] + Math.sin(lean * 1.4) * seg;
        this.y[b + 2] = this.y[b + 1] + Math.cos(lean * 1.4) * seg;

        this.px[b] = this.x[b]; this.py[b] = this.y[b];
        this.px[b + 1] = this.x[b + 1]; this.py[b + 1] = this.y[b + 1];
        this.px[b + 2] = this.x[b + 2]; this.py[b + 2] = this.y[b + 2];
        this.vx[b] = 0; this.vy[b] = 0;
        this.vx[b + 1] = 0; this.vy[b + 1] = 0;
        this.vx[b + 2] = 0; this.vy[b + 2] = 0;
      }
    }

    step(h, windField) {
      const n = this.count;
      const x = this.x, y = this.y;
      const vx = this.vx, vy = this.vy;
      const segArr = this.segLen;
      const mArr = this.mass;
      const kArr = this.kBend;
      const dArr = this.diam;
      const rArr = this.restAngle;
      const windOut = this._wind;
      const hasWind = windField && windField.enabled;
      const damp = Math.exp(-3.4 * h);
      const invH = 1 / h;
      const h2 = h * h;
      const rhoCd = 0.5 * RHO_AIR * 1.2 * 2.2;

      for (let i = 0; i < n; i++) {
        const b = i * 3;
        const seg = segArr[i];
        const m = mArr[i];
        const invM = 1 / m;
        const rAng = rArr[i];

        const bx0 = x[b], by0 = y[b];
        const ox1 = x[b + 1], oy1 = y[b + 1];
        const ox2 = x[b + 2], oy2 = y[b + 2];

        // Sample coherent wind at blade mid height
        if (hasWind) {
          windField.sampleVector(ox1, oy1 + 0.02 > 0.032 ? oy1 + 0.02 : 0.032, 0.72, windOut);
        } else {
          windOut.u = 0; windOut.v = 0;
        }

        const kPos = Math.min(m * 1600, kArr[i] / (seg * seg));
        const rvx1 = windOut.u - vx[b + 1], rvy1 = windOut.v - vy[b + 1];
        const rvx2 = windOut.u - vx[b + 2], rvy2 = windOut.v - vy[b + 2];
        const areaK = rhoCd * dArr[i] * seg;
        const cd1 = areaK * Math.sqrt(rvx1 * rvx1 + rvy1 * rvy1);
        const cd2 = areaK * Math.sqrt(rvx2 * rvx2 + rvy2 * rvy2);

        const s1 = Math.sin(rAng), c1 = Math.cos(rAng);
        const tx1 = bx0 + s1 * seg;
        const ty1 = by0 + c1 * seg;
        const rAng2 = rAng * 1.35;
        const tx2 = ox1 + Math.sin(rAng2) * seg;
        const ty2 = oy1 + Math.cos(rAng2) * seg;

        let x1 = ox1 + vx[b + 1] * h + ((tx1 - ox1) * kPos + cd1 * rvx1) * invM * h2;
        let y1 = oy1 + vy[b + 1] * h + ((ty1 - oy1) * kPos - m * G_ACCEL + cd1 * rvy1) * invM * h2;
        let x2 = ox2 + vx[b + 2] * h + ((tx2 - ox2) * kPos * 0.55 + cd2 * rvx2) * invM * h2;
        let y2 = oy2 + vy[b + 2] * h + ((ty2 - oy2) * kPos * 0.55 - m * G_ACCEL + cd2 * rvy2) * invM * h2;

        // 2 Gauss-Seidel distance passes
        for (let iter = 0; iter < 2; iter++) {
          let dx = x1 - bx0, dy = y1 - by0;
          let dist = Math.sqrt(dx * dx + dy * dy) || 1e-6;
          let diff = (dist - seg) / dist;
          x1 -= dx * diff;
          y1 -= dy * diff;

          dx = x2 - x1; dy = y2 - y1;
          dist = Math.sqrt(dx * dx + dy * dy) || 1e-6;
          diff = (dist - seg) / dist;
          x1 += dx * diff * 0.30;
          y1 += dy * diff * 0.30;
          x2 -= dx * diff * 0.70;
          y2 -= dy * diff * 0.70;
        }

        if (y1 < 0.002) y1 = 0.002;
        if (y2 < 0.002) y2 = 0.002;

        x[b + 1] = x1; y[b + 1] = y1;
        x[b + 2] = x2; y[b + 2] = y2;
        vx[b + 1] = (x1 - ox1) * invH * damp;
        vy[b + 1] = (y1 - oy1) * invH * damp;
        vx[b + 2] = (x2 - ox2) * invH * damp;
        vy[b + 2] = (y2 - oy2) * invH * damp;
      }
    }

    draw(ctx, grow, pxPerMeter, H, fontSize) {
      if (grow <= 0.02) return;
      const lut = COLOR_LUT[5];
      ctx.font = `500 ${fontSize}px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (let i = 0; i < this.count; i++) {
        const b = i * 3;
        const x0 = this.x[b] * pxPerMeter;
        const y0 = H - this.y[b] * pxPerMeter;
        const x1 = this.x[b + 1] * pxPerMeter;
        const y1 = H - lerp(0, this.y[b + 1], grow) * pxPerMeter;
        const x2 = this.x[b + 2] * pxPerMeter;
        const y2 = H - lerp(0, this.y[b + 2], grow) * pxPerMeter;

        const a1 = Math.atan2(x1 - x0, y0 - y1);
        const a2 = Math.atan2(x2 - x1, y1 - y2);
        const g1 = pickGlyphWithHysteresis(a1, this.glyph1[i]);
        const g2 = pickGlyphWithHysteresis(a2, this.glyph2[i]);
        this.glyph1[i] = g1;
        this.glyph2[i] = g2;

        const baseColor = Math.min(lut.length - 1, Math.round(this.tone[i] * (lut.length - 1) * 0.72));
        const tipColor = Math.min(lut.length - 1, Math.round(this.tone[i] * (lut.length - 1)));
        ctx.fillStyle = lut[baseColor];
        ctx.fillText(TANGENT_CHARS[g1], 0.5 * (x0 + x1), 0.5 * (y0 + y1));
        ctx.fillStyle = lut[tipColor];
        const tipCh = g2 === 0 ? "'" : TANGENT_CHARS[g2];
        ctx.fillText(tipCh, x2, y2);
        // Subtle mid fill for taller blades so grass reads gracefully curved
        const bladePx = Math.hypot(x2 - x0, y2 - y0);
        if (bladePx > 26) {
          ctx.fillText(TANGENT_CHARS[g2], 0.5 * (x1 + x2), 0.5 * (y1 + y2));
        }
      }
    }
  }

  // Backward-compatible GroundTuft wrapper around real PBD grass blades
  class GroundTuft {
    constructor(xFrac, heightPx, seed) {
      this.xFrac = xFrac;
      this.heightPx = heightPx;
      this.seed = seed;
      this.solver = new GrassSolver(6, seed);
    }
    buildCache(W, H) {
      this.solver.build(W / (H / CANVAS_HEIGHT_M));
    }
    stepPhysics(dt, windField) {
      this.solver.step(dt, windField);
    }
    draw(ctx, grow, pxPerMeter, H, fontSize) {
      this.solver.draw(ctx, grow, pxPerMeter || 750, H || 900, fontSize || 9.4);
    }
  }

  // ── 7. ContactSolver V2.1 (Depth-Band Filtered Spatial Hash + Friction) ───
  class ContactSolver {
    constructor() {
      this.grid = new Map();
      this._listPool = [];
      this._poolCursor = 0;
      this.restitution = 0.1;
      this.friction = 0.3;
      this.depthBand = DEPTH_BAND;
    }

    _acquireList() {
      if (this._poolCursor < this._listPool.length) {
        const arr = this._listPool[this._poolCursor++];
        arr.length = 0;
        return arr;
      }
      const arr = [];
      this._listPool.push(arr);
      this._poolCursor++;
      return arr;
    }

    resolveBlossoms(items) {
      const n = items.length;
      if (n < 2) return 0;

      // broad phase: spatial hash sized to max visual head diameter
      let maxD = 0.08;
      for (let i = 0; i < n; i++) {
        const h = items[i].head;
        const rc = h.rCollide != null ? h.rCollide : h.rHead;
        const d = rc * 2.1;
        if (d > maxD) maxD = d;
      }
      const invCell = 1 / maxD;
      this.grid.clear();
      this._poolCursor = 0;

      for (let i = 0; i < n; i++) {
        const h = items[i].head;
        const cx = Math.floor(h.x * invCell);
        const cy = Math.floor(h.y * invCell);
        const key = (cx + 512) * 1024 + (cy + 512);
        let bucket = this.grid.get(key);
        if (!bucket) {
          bucket = this._acquireList();
          this.grid.set(key, bucket);
        }
        bucket.push(i);
      }

      let resolved = 0;
      for (let i = 0; i < n; i++) {
        const A = items[i];
        const hA = A.head;
        const cx = Math.floor(hA.x * invCell);
        const cy = Math.floor(hA.y * invCell);

        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            const key = (cx + ox + 512) * 1024 + (cy + oy + 512);
            const bucket = this.grid.get(key);
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k++) {
              const j = bucket[k];
              if (j <= i) continue;
              const B = items[j];
              // Depth-band filter: preserve 3D parallax!
              if (Math.abs(A.depth - B.depth) >= this.depthBand) continue;

              const hB = B.head;
              const dx = hB.x - hA.x;
              const dy = hB.y - hA.y;
              const rcA = hA.rCollide != null ? hA.rCollide : hA.rHead;
              const rcB = hB.rCollide != null ? hB.rCollide : hB.rHead;
              const minDist = (rcA + rcB) * 0.92;
              const distSq = dx * dx + dy * dy;
              if (distSq >= minDist * minDist || distSq < 1e-10) continue;

              const dist = Math.sqrt(distSq);
              const nx = dx / dist;
              const ny = dy / dist;
              const pen = minDist - dist;

              const wA = 1 / hA.mass;
              const wB = 1 / hB.mass;
              const wSum = wA + wB;
              const sA = wA / wSum;
              const sB = wB / wSum;

              // Mass-weighted soft positional separation (syncs stem tip because head IS particle N-1!)
              const corr = pen * 0.65;
              const dAx = -nx * corr * sA;
              const dAy = -ny * corr * sA;
              const dBx =  nx * corr * sB;
              const dBy =  ny * corr * sB;
              hA.x += dAx; hA.y += dAy;
              hB.x += dBx; hB.y += dBy;
              A.stem.applyContactOffset(dAx, dAy, 0, 0);
              B.stem.applyContactOffset(dBx, dBy, 0, 0);

              // Low-restitution normal impulse + tangential brush friction
              const rvx = hB.vx - hA.vx;
              const rvy = hB.vy - hA.vy;
              const vn = rvx * nx + rvy * ny;
              if (vn < 0) {
                const jn = -(1 + this.restitution) * vn / wSum;
                const dvAx = -nx * jn * wA;
                const dvAy = -ny * jn * wA;
                const dvBx =  nx * jn * wB;
                const dvBy =  ny * jn * wB;

                const tx = -ny, ty = nx;
                const vt = rvx * tx + rvy * ty;
                const jt = clamp(-vt / wSum, -this.friction * jn, this.friction * jn);
                hA.vx += dvAx - tx * jt * wA;
                hA.vy += dvAy - ty * jt * wA;
                hB.vx += dvBx + tx * jt * wB;
                hB.vy += dvBy + ty * jt * wB;
                A.stem.applyContactOffset(0, 0, dvAx - tx * jt * wA, dvAy - ty * jt * wA);
                B.stem.applyContactOffset(0, 0, dvBx + tx * jt * wB, dvBy + ty * jt * wB);
              }
              resolved++;
            }
          }
        }
      }
      return resolved;
    }
  }

  // ── 7b. WindVisuals (Zero-GC Advected ASCII Ribbons, Eddies & Motes) ──────
  const WIND_MAX_RIBBONS = 36;
  const WIND_MAX_TRAIL = 20;
  const WIND_MAX_EDDIES = 8;
  const WIND_HYSTERESIS_RAD = 6 * PI / 180; // ±6° deadband for ribbon angle glyphs
  const WIND_MODES = ['auto', 'minimal', 'streaks', 'off'];
  const EDDY_GENTLE = ['(', '~', ')', ','];
  const EDDY_STORM = ['c', 'o', 'e', '@'];

  // Angle code: 0=horiz, 1=up(/), 2=down(\), 3=curlUp((), 4=curlDown())
  function pickRibbonAngleCode(angleRad, prevCode) {
    const absA = Math.abs(angleRad);
    const tSlant = 15 * PI / 180;
    const tCurl = 50 * PI / 180;
    if (prevCode === 0 && absA < tSlant + WIND_HYSTERESIS_RAD) return 0;
    if (prevCode === 1 && angleRad > tSlant - WIND_HYSTERESIS_RAD && angleRad < tCurl + WIND_HYSTERESIS_RAD) return 1;
    if (prevCode === 2 && angleRad < -tSlant + WIND_HYSTERESIS_RAD && angleRad > -tCurl - WIND_HYSTERESIS_RAD) return 2;
    if (prevCode === 3 && angleRad > tCurl - WIND_HYSTERESIS_RAD) return 3;
    if (prevCode === 4 && angleRad < -tCurl + WIND_HYSTERESIS_RAD) return 4;
    if (absA >= tCurl) return angleRad >= 0 ? 3 : 4;
    if (absA >= tSlant) return angleRad >= 0 ? 1 : 2;
    return 0;
  }

  class WindVisuals {
    constructor(seed = 7717) {
      this._rng = mulberry32(seed);
      this.mode = 'auto'; // 'auto' | 'minimal' | 'streaks' | 'off'
      this.maxRibbons = 22;
      this.maxEddies = 6;
      this.widthM = 2.0;
      this.heightM = CANVAS_HEIGHT_M;

      // Flat typed-array ribbon pool (zero GC!)
      this.rActive = new Uint8Array(WIND_MAX_RIBBONS);
      this.rDepth = new Float32Array(WIND_MAX_RIBBONS);
      this.rAge = new Float32Array(WIND_MAX_RIBBONS);
      this.rLife = new Float32Array(WIND_MAX_RIBBONS);
      this.rHeadIdx = new Uint8Array(WIND_MAX_RIBBONS);
      this.rCount = new Uint8Array(WIND_MAX_RIBBONS);
      this.rHX = new Float32Array(WIND_MAX_RIBBONS);
      this.rHY = new Float32Array(WIND_MAX_RIBBONS);
      this.rGlyphCode = new Int8Array(WIND_MAX_RIBBONS);
      this.rStyle = new Uint8Array(WIND_MAX_RIBBONS); // per-ribbon glyph flavor

      const totalPts = WIND_MAX_RIBBONS * WIND_MAX_TRAIL;
      this.rX = new Float32Array(totalPts);
      this.rY = new Float32Array(totalPts);
      this.rAng = new Float32Array(totalPts);
      this.rCode = new Int8Array(totalPts);

      // Flat typed-array vorticity eddy pool (zero GC!)
      this.eActive = new Uint8Array(WIND_MAX_EDDIES);
      this.eX = new Float32Array(WIND_MAX_EDDIES);
      this.eY = new Float32Array(WIND_MAX_EDDIES);
      this.eDepth = new Float32Array(WIND_MAX_EDDIES);
      this.eAge = new Float32Array(WIND_MAX_EDDIES);
      this.eLife = new Float32Array(WIND_MAX_EDDIES);
      this.eSpin = new Uint8Array(WIND_MAX_EDDIES); // 0=gentle, 1=storm

      this._w = { u: 0, v: 0 };
      this._w1 = { u: 0, v: 0 };
      this._w2 = { u: 0, v: 0 };
      this._spawnCd = 0;
      this._eddyCd = 0;
      this._effSpeed = 0.8;
    }

    setMode(mode) {
      const m = String(mode || 'auto').toLowerCase();
      if (WIND_MODES.indexOf(m) === -1) return this.mode;
      this.mode = m;
      return this.mode;
    }

    resize(W, H, pxPerMeter) {
      this.widthM = Math.max(0.4, W / Math.max(100, pxPerMeter));
      this.heightM = Math.max(0.4, H / Math.max(100, pxPerMeter));
      if (W < 640) {
        this.maxRibbons = 12;
        this.maxEddies = 4;
      } else if (W <= 1440) {
        this.maxRibbons = 22;
        this.maxEddies = 6;
      } else {
        this.maxRibbons = 36;
        this.maxEddies = 8;
      }
      // Trim excess ribbons cleanly if shrinking viewport
      for (let i = this.maxRibbons; i < WIND_MAX_RIBBONS; i++) {
        this.rActive[i] = 0;
      }
    }

    _effectiveSpeed(windField) {
      const s = windField ? windField.slider : 0;
      const shakeSpd = windField
        ? Math.sqrt(windField.shakeVX * windField.shakeVX + windField.shakeVY * windField.shakeVY) * 0.42
        : 0;
      return clamp(Math.max(s, shakeSpd), 0, 3);
    }

    _targetActiveRibbons(effSpeed) {
      if (this.mode === 'off' || effSpeed < 0.25) return 0;
      const modeScale = this.mode === 'minimal' ? 0.35 : (this.mode === 'streaks' ? 1.15 : 1.0);
      const frac = clamp((effSpeed - 0.25) / 2.75, 0, 1);
      return Math.min(this.maxRibbons, Math.round(this.maxRibbons * (0.28 + 0.72 * frac) * modeScale));
    }

    _ribbonLenForSpeed(effSpeed) {
      // Smoothly matches the 5 regimes: 0 -> 3..5 -> 5..9 -> 8..14 -> 12..20
      if (effSpeed < 0.25) return 0;
      if (effSpeed < 0.85) return Math.round(lerp(3, 5, (effSpeed - 0.25) / 0.60));
      if (effSpeed < 1.65) return Math.round(lerp(5, 9, (effSpeed - 0.85) / 0.80));
      if (effSpeed < 2.40) return Math.round(lerp(8, 14, (effSpeed - 1.65) / 0.75));
      return Math.round(lerp(14, 20, (effSpeed - 2.40) / 0.60));
    }

    _alphaForSpeed(effSpeed) {
      // Brightened to remain clearly legible over pure black (accounting for #tree-canvas opacity)
      let a;
      if (effSpeed < 0.25) a = 0.42;
      else if (effSpeed < 0.85) a = lerp(0.46, 0.64, (effSpeed - 0.25) / 0.60);
      else if (effSpeed < 1.65) a = lerp(0.64, 0.78, (effSpeed - 0.85) / 0.80);
      else if (effSpeed < 2.40) a = lerp(0.78, 0.90, (effSpeed - 1.65) / 0.75);
      else a = lerp(0.90, 1.00, (effSpeed - 2.40) / 0.60);
      if (this.mode === 'minimal') a *= 0.62;
      else if (this.mode === 'streaks') a = Math.min(1.0, a * 1.25);
      return a;
    }

    _spawnRibbon(idx, windField, effSpeed) {
      const rng = this._rng;
      const ws = this._w;
      // Height-aware rejection sampling: denser in canopy air where |W| is stronger!
      let sx = 0, sy = 0.5, depth = 0.7;
      for (let attempt = 0; attempt < 3; attempt++) {
        depth = 0.45 + rng() * 0.55;
        sy = 0.10 + Math.pow(rng(), 0.78) * (this.heightM * 0.86);
        sx = rng() * this.widthM;
        windField.sampleVector(sx, sy, depth, ws);
        const spd = Math.sqrt(ws.u * ws.u + ws.v * ws.v);
        if (spd > 0.35 + attempt * 0.1 || attempt === 2) break;
      }

      // If strong steady breeze blows left->right, bias some spawns slightly left of center
      if (ws.u > 1.2 && rng() < 0.55) {
        sx = -0.06 + rng() * this.widthM * 0.45;
      } else if (ws.u < -1.2 && rng() < 0.55) {
        sx = this.widthM * 0.55 + rng() * this.widthM * 0.51;
      }

      const ang = Math.atan2(ws.v, ws.u);
      const code = pickRibbonAngleCode(ang, 0);
      const base = idx * WIND_MAX_TRAIL;

      this.rActive[idx] = 1;
      this.rDepth[idx] = depth;
      this.rAge[idx] = 0;
      this.rLife[idx] = lerp(1.9, 1.0, clamp(effSpeed / 3.0, 0, 1)) + rng() * 0.9;
      this.rHeadIdx[idx] = 0;
      this.rCount[idx] = 1;
      this.rHX[idx] = sx;
      this.rHY[idx] = sy;
      this.rGlyphCode[idx] = code;
      this.rStyle[idx] = (rng() * 3) | 0;

      this.rX[base] = sx;
      this.rY[base] = sy;
      this.rAng[base] = ang;
      this.rCode[base] = code;
    }

    _trySpawnEddy(windField, effSpeed) {
      if (this.mode === 'off' || this.mode === 'minimal' || effSpeed <= 0.9) return;
      let slot = -1;
      for (let i = 0; i < this.maxEddies; i++) {
        if (!this.eActive[i]) { slot = i; break; }
      }
      if (slot < 0) return;

      const rng = this._rng;
      const eps = 0.035;
      const w1 = this._w1, w2 = this._w2;
      const thresh = lerp(2.8, 1.6, clamp((effSpeed - 0.9) / 2.1, 0, 1));

      for (let attempt = 0; attempt < 3; attempt++) {
        const depth = 0.48 + rng() * 0.50;
        const ex = rng() * this.widthM;
        const ey = 0.16 + rng() * (this.heightM * 0.72);
        // Central-difference 2D vorticity: ω = ∂v/∂x - ∂u/∂y
        windField.sampleVector(ex + eps, ey, depth, w1);
        windField.sampleVector(ex - eps, ey, depth, w2);
        const dvdx = (w1.v - w2.v) / (2 * eps);
        windField.sampleVector(ex, ey + eps, depth, w1);
        windField.sampleVector(ex, Math.max(0.03, ey - eps), depth, w2);
        const dudy = (w1.u - w2.u) / (2 * eps);
        const vort = Math.abs(dvdx - dudy);
        if (vort >= thresh) {
          this.eActive[slot] = 1;
          this.eX[slot] = ex;
          this.eY[slot] = ey;
          this.eDepth[slot] = depth;
          this.eAge[slot] = 0;
          this.eLife[slot] = 0.45 + rng() * 0.45;
          this.eSpin[slot] = effSpeed > 1.85 ? 1 : 0;
          return;
        }
      }
    }

    step(dt, windField) {
      if (this.mode === 'off' || !windField || !windField.enabled) {
        this._effSpeed = 0;
        return;
      }
      const effSpeed = this._effectiveSpeed(windField);
      this._effSpeed = effSpeed;
      const targetActive = this._targetActiveRibbons(effSpeed);
      const ws = this._w;
      const minSpacingM = 0.017; // ~12-15 px between trail glyphs at any wind speed
      const minSpacingSq = minSpacingM * minSpacingM;
      const wM = this.widthM;
      const hM = this.heightM;

      let activeCount = 0;
      for (let i = 0; i < this.maxRibbons; i++) {
        if (!this.rActive[i]) continue;
        const age = this.rAge[i] + dt;
        if (age >= this.rLife[i]) {
          this.rActive[i] = 0;
          continue;
        }
        this.rAge[i] = age;

        const depth = this.rDepth[i];
        let hx = this.rHX[i];
        let hy = this.rHY[i];
        windField.sampleVector(hx, hy > 0.032 ? hy : 0.032, depth, ws);

        // Exact physical advection (scaled slightly for visual readability in storm!)
        const advScale = 0.34 + 0.16 * (depth - 0.45) / 0.55;
        hx += ws.u * advScale * dt;
        hy += ws.v * advScale * dt;

        // Kill cleanly if advected far offscreen (no wrap-line artifacts!)
        if (hx < -0.22 || hx > wM + 0.22 || hy < 0.02 || hy > hM + 0.15) {
          this.rActive[i] = 0;
          continue;
        }
        this.rHX[i] = hx;
        this.rHY[i] = hy;

        const base = i * WIND_MAX_TRAIL;
        const hi = this.rHeadIdx[i];
        const px = this.rX[base + hi];
        const py = this.rY[base + hi];
        const dx = hx - px;
        const dy = hy - py;
        if (dx * dx + dy * dy >= minSpacingSq) {
          const next = (hi + 1) % WIND_MAX_TRAIL;
          const ang = Math.atan2(ws.v, ws.u);
          const code = pickRibbonAngleCode(ang, this.rGlyphCode[i]);
          this.rGlyphCode[i] = code;
          this.rHeadIdx[i] = next;
          this.rX[base + next] = hx;
          this.rY[base + next] = hy;
          this.rAng[base + next] = ang;
          this.rCode[base + next] = code;
          if (this.rCount[i] < WIND_MAX_TRAIL) this.rCount[i]++;
        }
        activeCount++;
      }

      // Stagger spawns smoothly so ribbons fade in organically
      this._spawnCd -= dt;
      if (activeCount < targetActive && this._spawnCd <= 0) {
        for (let i = 0; i < this.maxRibbons; i++) {
          if (!this.rActive[i]) {
            this._spawnRibbon(i, windField, effSpeed);
            this._spawnCd = lerp(0.14, 0.025, clamp(effSpeed / 3.0, 0, 1));
            break;
          }
        }
      }

      // Layer 2: Vorticity eddy curls
      for (let i = 0; i < this.maxEddies; i++) {
        if (!this.eActive[i]) continue;
        const age = this.eAge[i] + dt;
        if (age >= this.eLife[i]) {
          this.eActive[i] = 0;
          continue;
        }
        this.eAge[i] = age;
        windField.sampleVector(this.eX[i], this.eY[i] > 0.032 ? this.eY[i] : 0.032, this.eDepth[i], ws);
        this.eX[i] += ws.u * 0.34 * dt;
        this.eY[i] += ws.v * 0.34 * dt;
      }

      this._eddyCd -= dt;
      if (this._eddyCd <= 0) {
        this._eddyCd = lerp(0.45, 0.14, clamp((effSpeed - 0.9) / 2.1, 0, 1));
        this._trySpawnEddy(windField, effSpeed);
      }
    }

    _pickGlyph(code, stepFromHead, segLen, effSpeed, style) {
      if (code === 1) return '/';
      if (code === 2) return '\\';
      if (code === 3) return '(';
      if (code === 4) return ')';
      // Horizontal/silky regime glyphs (0.25 -> 3.0)
      const tailFrac = stepFromHead / Math.max(1, segLen);
      if (tailFrac > 0.72) return '·';
      if (effSpeed < 0.85) {
        return style === 0 ? '~' : (tailFrac < 0.3 ? '-' : '~');
      }
      if (effSpeed < 1.65) {
        if (tailFrac < 0.25) return style === 0 ? '—' : '-';
        return style === 1 ? '~' : '-';
      }
      if (effSpeed < 2.40) {
        if (tailFrac < 0.32) return style === 0 ? '—' : '=';
        return '-';
      }
      // Storm / Tempest
      if (tailFrac < 0.30) return style === 0 ? '≡' : (style === 1 ? '=' : '—');
      if (tailFrac < 0.58) return '=';
      return '~';
    }

    drawBand(ctx, minDepth, maxDepth, pxPerM, H, fontSize) {
      if (this.mode === 'off') return;
      const effSpeed = this._effSpeed;
      if (effSpeed < 0.25) return;

      const drawLen = this._ribbonLenForSpeed(effSpeed);
      if (drawLen <= 0) return;

      const baseAlpha = this._alphaForSpeed(effSpeed);
      ctx.font = `500 ${fontSize + 1.2}px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      // Layer 1: Streamline Ribbons in [minDepth, maxDepth)
      for (let i = 0; i < this.maxRibbons; i++) {
        if (!this.rActive[i]) continue;
        const d = this.rDepth[i];
        if (d < minDepth || d >= maxDepth) continue;

        const lifeFrac = this.rAge[i] / this.rLife[i];
        const envIn = lifeFrac < 0.20 ? lifeFrac / 0.20 : 1;
        const envOut = lifeFrac > 0.75 ? (1 - lifeFrac) / 0.25 : 1;
        const env = clamp(Math.min(envIn, envOut), 0, 1);
        if (env <= 0.02) continue;

        const count = Math.min(this.rCount[i], drawLen);
        const hi = this.rHeadIdx[i];
        const base = i * WIND_MAX_TRAIL;
        const style = this.rStyle[i];
        const depthAlpha = Math.min(1.0, baseAlpha * env * lerp(0.76, 1.12, (d - 0.45) / 0.55));

        ctx.fillStyle = effSpeed >= 2.0 ? '#ffffff' : '#f4f3ee';
        for (let s = 0; s < count; s++) {
          const idx = (hi - s + WIND_MAX_TRAIL) % WIND_MAX_TRAIL;
          const tail = 1 - s / Math.max(1, drawLen);
          const a = depthAlpha * Math.pow(tail, 1.05);
          if (a <= 0.02) continue;
          ctx.globalAlpha = a;
          const ch = this._pickGlyph(this.rCode[base + idx], s, count, effSpeed, style);
          ctx.fillText(ch, this.rX[base + idx] * pxPerM, H - this.rY[base + idx] * pxPerM);
        }
      }

      // Layer 2: Vorticity Eddy Curls in [minDepth, maxDepth)
      if (this.mode !== 'minimal' && effSpeed > 0.9) {
        const eddyAlpha = clamp(baseAlpha * 1.05, 0.35, 0.96);
        for (let i = 0; i < this.maxEddies; i++) {
          if (!this.eActive[i]) continue;
          const d = this.eDepth[i];
          if (d < minDepth || d >= maxDepth) continue;
          const lf = this.eAge[i] / this.eLife[i];
          const env = Math.sin(PI * clamp(lf, 0, 1));
          const a = eddyAlpha * env;
          if (a <= 0.03) continue;
          const seq = this.eSpin[i] ? EDDY_STORM : EDDY_GENTLE;
          const frame = ((this.eAge[i] * 10) | 0) & 3;
          ctx.globalAlpha = a;
          ctx.fillStyle = this.eSpin[i] ? '#f3cf86' : '#f4f3ee';
          ctx.fillText(seq[frame], this.eX[i] * pxPerM, H - this.eY[i] * pxPerM);
        }
      }
      ctx.globalAlpha = 1;
    }
  }

  // ── Species Leaf Profiles (narrow petiole at s=0, clean tip at s=1) ───────
  function leafProfile(shape, s) {
    if (s < 0.14) return 0.0;
    const b = clamp((s - 0.14) / 0.86, 0, 1);
    const bell = Math.sin(PI * Math.pow(b, 0.72));
    switch (shape) {
      case 'serrated': return 0.36 * Math.pow(bell, 0.84) * (0.86 + 0.22 * Math.pow(Math.abs(Math.sin(PI * 6.5 * b)), 0.55));
      case 'lobed':    return 0.40 * Math.pow(bell, 0.78) * (0.44 + 0.58 * Math.abs(Math.sin(PI * 3.0 * b)));
      case 'split':    return 0.40 * Math.pow(Math.sin(PI * Math.pow(b, 0.70)), 0.82) * (0.84 + 0.18 * Math.cos(PI * 2.2 * b));
      case 'cut':      return 0.38 * Math.pow(bell, 0.78) * (0.30 + 0.72 * Math.pow(Math.abs(Math.sin(PI * 4.8 * b)), 0.55));
      case 'feathery': return 0.34 * Math.pow(bell, 0.82) * (0.14 + 0.86 * Math.pow(Math.abs(Math.sin(PI * 8.5 * b)), 3.0));
      case 'jagged':   return 0.34 * Math.pow(bell, 0.82) * (0.46 + 0.56 * Math.pow(Math.abs(Math.sin(PI * 4.5 * b)), 0.65));
      case 'strap':    return 0.22 * Math.pow(Math.sin(PI * Math.pow(b, 0.62)), 0.72);
      case 'spatulate':return 0.30 * Math.pow(Math.sin(PI * Math.pow(b, 0.90)), 0.72) * (0.88 + 0.14 * Math.abs(Math.sin(PI * 5.0 * b)));
      case 'lance':    return 0.16 * Math.pow(Math.sin(PI * Math.pow(b, 0.78)), 0.86);
      case 'heart':    return 0.42 * Math.pow(Math.sin(PI * Math.pow(b, 0.56)), 0.82) * (0.90 + 0.12 * Math.abs(Math.sin(PI * 6.0 * b)));
      default:         return 0.32 * Math.pow(bell, 0.84);
    }
  }

  // ── FlowerInstance (Combines StemSolver + LeafSolvers + HeadSolver) ───────
  class FlowerInstance {
    constructor(speciesName, seed, slot) {
      this.speciesName = SPECIES[speciesName] ? speciesName : DEFAULT_SPECIES;
      this.species = SPECIES[this.speciesName];
      this.seed = seed;
      this.slot = slot || { headX: 0.5, headY: 0.35, rootX: 0.5, bend: 0, scale: 1.0, startDelay: 0, spin: 0.3, depth: 1.0 };
      this.depth = this.slot.depth != null ? this.slot.depth : 1.0;

      this.petalData = [];
      this.corePoints = [];
      this.stamenTips = [];
      this.leaves = [];

      this.stem = new StemSolver({
        length: 0.48,
        dBase: this.species.bio.dBase,
        taper: this.species.bio.taper,
        E: this.species.bio.E,
        rho: this.species.bio.rho,
        cd: this.species.bio.cdStem,
        cf: this.species.bio.cfStem,
        depth: this.depth
      });
      this.head = new HeadSolver(this.species.bio, this.slot.scale);

      this.flowerSize = 160;
      this.blossomCanvas = null;
      this.blossomCtx = null;
      this.blossomCX = 0;
      this.blossomCY = 0;
      this.blossomValid = false;

      this._initSpeciesData();
    }

    setSpecies(name) {
      if (!SPECIES[name]) return false;
      this.speciesName = name;
      this.species = SPECIES[name];
      this.blossomValid = false;
      this._initSpeciesData();
      this.stem.dBase = this.species.bio.dBase * lerp(0.75, 1.05, clamp(this.slot.scale, 0.35, 1.1));
      this.stem.taper = this.species.bio.taper;
      this.stem.E = this.species.bio.E;
      this.stem.rho = this.species.bio.rho;
      this.stem.cd = this.species.bio.cdStem;
      this.stem.cf = this.species.bio.cfStem;
      this.stem.recomputeProperties();
      this.head = new HeadSolver(this.species.bio, this.slot.scale);
      this.head.resetToStem(this.stem);
      return true;
    }

    _initSpeciesData() {
      const sp = this.species;
      const rng = mulberry32(this.seed);
      const n = sp.petals;
      const rings = Math.min(sp.rings || 2, n);

      this.petalData = new Array(n);
      for (let k = 0; k < n; k++) {
        const L = sp.spiral
          ? (k + 0.5) / n
          : ((k % rings) / Math.max(rings - 1, 1)) * 0.9 + 0.05;
        const phi = sp.spiral
          ? k * GOLDEN
          : (k * TAU) / n + (k % rings) * 0.06;
        this.petalData[k] = {
          L, phi,
          j0: rng() * 2 - 1,
          j1: rng() * 2 - 1,
          j2: rng() * 2 - 1,
          j3: rng() * 2 - 1,
          j4: rng() * 2 - 1
        };
      }

      this.corePoints = [];
      if (sp.heart > 0) {
        const count = Math.min(300, Math.max(85, Math.round(165 * (sp.heart / 0.24))));
        for (let i = 0; i < count; i++) {
          this.corePoints.push([Math.sqrt((i + 0.5) / count), (i + 0.5) * GOLDEN]);
        }
      }

      this.stamenTips = [];
      if (sp.stamens > 0) {
        const stCount = Math.min(sp.stamens, 32);
        for (let i = 0; i < stCount; i++) {
          const a = i * GOLDEN;
          const far = sp.stamenLength;
          const rr = sp.heart * (0.75 + 0.55 * rng()) * (far < 1 ? far : Math.pow(far, 0.6));
          this.stamenTips.push([rr * Math.cos(a), rr * Math.sin(a), (0.10 + 0.14 * rng()) * far]);
        }
      }

      const flip = rng() > 0.5 ? 1 : -1;
      const shape = sp.leafShape || 'serrated';
      const ls = sp.leafScale || 1.0;

      // Attach leaves cleanly to interior stem nodes (2, 3, 4 on N=6 rod)
      if (shape === 'strap') {
        this.leaves = [
          new LeafSolver(2, flip,  1.22 * ls, 0.92, shape, sp.bio),
          new LeafSolver(3, -flip, 1.04 * ls, 0.80, shape, sp.bio)
        ];
      } else {
        this.leaves = [
          new LeafSolver(2, flip,  1.15 * ls, 0.34, shape, sp.bio),
          new LeafSolver(3, -flip, 0.98 * ls, 0.40, shape, sp.bio),
          new LeafSolver(4, flip,  0.74 * ls, 0.46, shape, sp.bio)
        ];
      }
    }

    layout(W, H, minSide, mobile) {
      this.blossomValid = false;
      const sl = this.slot;
      this.depth = sl.depth != null ? sl.depth : 1.0;

      const pxPerMeter = H / CANVAS_HEIGHT_M;
      this.flowerSize = clamp(minSide * (mobile ? 0.28 : 0.235), mobile ? 72 : 76, 225) * sl.scale;

      // Physical SI root & rest stem length derived directly from screen placement
      const rootXM = (W * sl.rootX) / pxPerMeter;
      const headXM = (W * sl.headX) / pxPerMeter;
      const headYM = ((H - H * sl.headY) / pxPerMeter);
      const calyxYM = Math.max(0.18, headYM - (this.flowerSize * 0.56) / pxPerMeter);
      const dx = headXM - rootXM;
      const L = clamp(Math.hypot(dx, calyxYM), 0.24, 0.95);

      // V2.2 High-ROI: Intrinsic emergence tilt (±3°–9°) + phototropic rest curve
      // breaks vertical-column symmetry so heavy heads arch gracefully at windSpeed = 0
      const minTilt = 3 * PI / 180;
      const maxTilt = 9 * PI / 180;
      const rawTilt = Math.atan2(dx * 0.55, calyxYM);
      const tiltSign = rawTilt !== 0 ? Math.sign(rawTilt) : (this.seed & 1 ? 1 : -1);
      const baseAngle = tiltSign * clamp(Math.abs(rawTilt), minTilt, maxTilt);

      // V2.2 Gap D: Translate x & px together on resize (zero phantom velocity spike!)
      const canRemap = this._layoutReady && Math.abs(L - this.stem.length) / Math.max(0.1, this.stem.length) < 0.25;

      this.stem.length = L;
      this.stem.dsBase = L / STEM_FREE_SEGS;
      // Elastic-similarity allometry: taller flowers get proportionally thicker stalks
      // so every slot stands proud in calm air (zero ground-dragging droop!)
      const scaleFac = lerp(0.84, 1.08, clamp(sl.scale, 0.35, 1.1));
      const allometry = Math.pow(L / 0.50, 0.72);
      this.stem.dBase = Math.max(this.species.bio.dBase * scaleFac, this.species.bio.dBase * allometry * 0.95);
      this.stem.taper = this.species.bio.taper;
      this.stem.E = this.species.bio.E;
      this.stem.rho = this.species.bio.rho;
      this.stem.cd = this.species.bio.cdStem;
      this.stem.cf = this.species.bio.cfStem;
      this.stem.baseAngle = baseAngle;
      this.stem.depth = this.depth;

      const bSize = Math.ceil(this.flowerSize * 3.1) + 40;
      if (typeof document !== 'undefined') {
        if (!this.blossomCanvas) {
          this.blossomCanvas = document.createElement('canvas');
          this.blossomCtx = this.blossomCanvas.getContext('2d', { alpha: true });
        }
        this.blossomCanvas.width = bSize;
        this.blossomCanvas.height = bSize;
        this.blossomCX = bSize * 0.5;
        this.blossomCY = bSize * 0.5;
      }

      // Physical drag radius uses species.bio.rHead (NOT oversized visual flowerSize/pxPerMeter!),
      // while rCollide keeps blossoms from visually overlapping each other.
      const physRHead = Math.max(0.020, this.species.bio.rHead * lerp(0.68, 1.08, clamp(sl.scale, 0.35, 1.1)));
      const visCollideR = clamp((this.flowerSize * 0.72) / pxPerMeter, physRHead, 0.11);

      if (canRemap) {
        const delta = this.stem.remapRoot(rootXM, 0);
        this.head.rHead = physRHead;
        this.head.rCollide = visCollideR;
        this.head.aFace = PI * physRHead * physRHead;
        this.head.aProfile = 0.48 * this.head.aFace;
        this.head.inertia = 0.4 * this.head.mass * physRHead * physRHead;
        this.head.x += delta.dx; this.head.px += delta.dx;
        this.head.y += delta.dy; this.head.py += delta.dy;
        this.stem.attachHead(this.head);
        for (let i = 0; i < this.leaves.length; i++) {
          const lf = this.leaves[i];
          const pxLen = Math.max(54, this.flowerSize * 0.78 * lf.sizeScale);
          lf.leafLenPx = pxLen;
          lf.baseLength = pxLen / pxPerMeter;
          lf.baseWidth = lf.baseLength * (lf.shape === 'lance' ? 0.32 : lf.shape === 'strap' ? 0.42 : 0.64);
          for (let j = 0; j < 3; j++) {
            lf.x[j] += delta.dx; lf.px[j] += delta.dx;
            lf.y[j] += delta.dy; lf.py[j] += delta.dy;
          }
        }
      } else {
        this.stem.rootX = rootXM;
        this.stem.rootY = 0;
        const b = sl.bend * 1.4;
        this.head = new HeadSolver(this.species.bio, sl.scale);
        this.head.rHead = physRHead;
        this.head.rCollide = visCollideR;
        this.head.aFace = PI * physRHead * physRHead;
        this.head.aProfile = 0.48 * this.head.aFace;
        this.head.inertia = 0.4 * this.head.mass * physRHead * physRHead;
        this.stem.attachHead(this.head);
        this.stem.setRestShapeFromAngles([0, 0, b * 0.24, b * 0.18, -b * 0.10]);
        this.head.resetToStem(this.stem);
        for (let i = 0; i < this.leaves.length; i++) {
          const lf = this.leaves[i];
          const pxLen = Math.max(54, this.flowerSize * 0.78 * lf.sizeScale);
          lf.leafLenPx = pxLen;
          lf.baseLength = pxLen / pxPerMeter;
          lf.baseWidth = lf.baseLength * (lf.shape === 'lance' ? 0.32 : lf.shape === 'strap' ? 0.42 : 0.64);
          lf.resetToAnchor(this.stem.x[lf.stemNodeIdx], this.stem.y[lf.stemNodeIdx]);
        }
      }
      this._layoutReady = true;
    }

    stepPhysics(h, windField, localProgress, onPollenShed) {
      const stemGrow = smooth(0.0, 0.44, localProgress);
      const bloomScale = smooth(0.26, 0.98, localProgress);
      this.stem.setGrowth(Math.max(0.08, stemGrow));
      this.stem._bloomScale = bloomScale;

      // Step stem with synchronous blossom mass & sail drag inside every local substep!
      this.stem.step(h, windField);

      // Sync head center + integrate torsional neck spring + petal sectors + pollen shedding
      this.head.step(h, this.stem, windField, bloomScale, this.depth, onPollenShed);

      // Step leaves at 120 Hz (every 4th 480 Hz substep — 17–30× Nyquist & 2× faster!)
      this._leafTick = ((this._leafTick | 0) + 1) & 3;
      if (this._leafTick === 0) {
        const hLeaf = h * 4;
        const stemRest = this.stem.baseAngle;
        for (let i = 0; i < this.leaves.length; i++) {
          const lf = this.leaves[i];
          const ni = lf.stemNodeIdx;
          const u = (ni - 1) / STEM_FREE_SEGS;
          const lGrow = smooth(0.14 + u * 0.24, 0.62 + u * 0.22, localProgress);
          const segAng = Math.atan2(this.stem.x[ni] - this.stem.x[ni - 1], this.stem.y[ni] - this.stem.y[ni - 1]) - stemRest;
          lf.step(
            hLeaf,
            this.stem.x[ni], this.stem.y[ni],
            this.stem.vx[ni], this.stem.vy[ni],
            this.stem.ax[ni], this.stem.ay[ni],
            segAng, windField, this.depth, lGrow
          );
        }
      }
    }
  }

  // ── Flower Tattoo / Blueprint Reveal Helpers ──────────────────────────────
  function buildRevealPolygon(cx, cy, radius, speciesName, options) {
    const sp = SPECIES[speciesName] || SPECIES[DEFAULT_SPECIES];
    const opts = options || {};
    const petals = opts.petals || sp.blueprintPetals || 8;
    const depth = opts.depth != null ? opts.depth : (sp.blueprintDepth || 0.28);
    const twist = opts.twist || 0;
    const points = opts.points || 72;

    const coords = new Array(points);
    for (let i = 0; i < points; i++) {
      const a = (i / points) * TAU;
      const lobe = Math.pow(Math.abs(Math.cos(petals * (a - twist) * 0.5)), 0.72);
      const sub = 0.04 * Math.sin(petals * (a - twist) * 1.5);
      const r = radius * ((1 - depth) + depth * lobe + sub);
      coords[i] = `${(cx + Math.cos(a) * r).toFixed(1)}px ${(cy + Math.sin(a) * r).toFixed(1)}px`;
    }
    return `polygon(${coords.join(',')})`;
  }

  function buildBlueprintSVG(speciesName) {
    const sp = SPECIES[speciesName] || SPECIES[DEFAULT_SPECIES];
    const n = sp.blueprintPetals || 8;
    const isSpiral = !!sp.spiral;
    const cx = 200;
    const cy = 200;

    let outerPetals = '';
    let innerPetals = '';
    let veins = '';
    let ticks = '';

    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * TAU;
      const r1 = i % 3 === 0 ? 174 : 178;
      const r2 = 185;
      ticks += `<line x1="${(cx + Math.cos(a) * r1).toFixed(1)}" y1="${(cy + Math.sin(a) * r1).toFixed(1)}" x2="${(cx + Math.cos(a) * r2).toFixed(1)}" y2="${(cy + Math.sin(a) * r2).toFixed(1)}" stroke="rgba(215,215,210,0.34)" stroke-width="0.9"/>`;
    }

    const outerLen = 148;
    const outerSpread = (TAU / n) * (sp.tip > 0.5 ? 0.34 : 0.48);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU - PI / 2;
      const tipX = cx + Math.cos(a) * outerLen;
      const tipY = cy + Math.sin(a) * outerLen;
      const c1X = cx + Math.cos(a - outerSpread) * (outerLen * 0.62);
      const c1Y = cy + Math.sin(a - outerSpread) * (outerLen * 0.62);
      const c2X = cx + Math.cos(a + outerSpread) * (outerLen * 0.62);
      const c2Y = cy + Math.sin(a + outerSpread) * (outerLen * 0.62);
      const baseX = cx + Math.cos(a) * 26;
      const baseY = cy + Math.sin(a) * 26;

      if (sp.tip > 0.5) {
        outerPetals += `<path d="M ${baseX.toFixed(1)} ${baseY.toFixed(1)} Q ${c1X.toFixed(1)} ${c1Y.toFixed(1)} ${tipX.toFixed(1)} ${tipY.toFixed(1)} Q ${c2X.toFixed(1)} ${c2Y.toFixed(1)} ${baseX.toFixed(1)} ${baseY.toFixed(1)} Z" fill="none" stroke="rgba(242,241,237,0.82)" stroke-width="1.25"/>`;
      } else {
        const s1X = cx + Math.cos(a - outerSpread * 0.72) * (outerLen * 0.98);
        const s1Y = cy + Math.sin(a - outerSpread * 0.72) * (outerLen * 0.98);
        const s2X = cx + Math.cos(a + outerSpread * 0.72) * (outerLen * 0.98);
        const s2Y = cy + Math.sin(a + outerSpread * 0.72) * (outerLen * 0.98);
        outerPetals += `<path d="M ${baseX.toFixed(1)} ${baseY.toFixed(1)} C ${c1X.toFixed(1)} ${c1Y.toFixed(1)}, ${s1X.toFixed(1)} ${s1Y.toFixed(1)}, ${tipX.toFixed(1)} ${tipY.toFixed(1)} C ${s2X.toFixed(1)} ${s2Y.toFixed(1)}, ${c2X.toFixed(1)} ${c2Y.toFixed(1)}, ${baseX.toFixed(1)} ${baseY.toFixed(1)}" fill="none" stroke="rgba(242,241,237,0.82)" stroke-width="1.25"/>`;
      }

      const vEndX = cx + Math.cos(a) * (outerLen * 0.76);
      const vEndY = cy + Math.sin(a) * (outerLen * 0.76);
      veins += `<line x1="${baseX.toFixed(1)}" y1="${baseY.toFixed(1)}" x2="${vEndX.toFixed(1)}" y2="${vEndY.toFixed(1)}" stroke="rgba(190,190,185,0.4)" stroke-width="0.7" stroke-dasharray="3 3"/>`;
    }

    const innerLen = 96;
    const innerSpread = (TAU / n) * 0.44;
    for (let i = 0; i < n; i++) {
      const a = ((i + 0.5) / n) * TAU - PI / 2;
      const tipX = cx + Math.cos(a) * innerLen;
      const tipY = cy + Math.sin(a) * innerLen;
      const c1X = cx + Math.cos(a - innerSpread) * (innerLen * 0.72);
      const c1Y = cy + Math.sin(a - innerSpread) * (innerLen * 0.72);
      const c2X = cx + Math.cos(a + innerSpread) * (innerLen * 0.72);
      const c2Y = cy + Math.sin(a + innerSpread) * (innerLen * 0.72);
      const baseX = cx + Math.cos(a) * 18;
      const baseY = cy + Math.sin(a) * 18;
      innerPetals += `<path d="M ${baseX.toFixed(1)} ${baseY.toFixed(1)} Q ${c1X.toFixed(1)} ${c1Y.toFixed(1)} ${tipX.toFixed(1)} ${tipY.toFixed(1)} Q ${c2X.toFixed(1)} ${c2Y.toFixed(1)} ${baseX.toFixed(1)} ${baseY.toFixed(1)}" fill="none" stroke="rgba(198,198,194,0.62)" stroke-width="0.95"/>`;
    }

    let centerSVG = '';
    if (isSpiral) {
      let d = '';
      for (let i = 0; i <= 56; i++) {
        const t = i / 56;
        const a = t * TAU * 2.4;
        const r = 4 + t * 30;
        d += (i === 0 ? 'M ' : ' L ') + `${(cx + Math.cos(a) * r).toFixed(1)} ${(cy + Math.sin(a) * r).toFixed(1)}`;
      }
      centerSVG = `<path d="${d}" fill="none" stroke="rgba(226,189,128,0.9)" stroke-width="1.2" stroke-linecap="round"/>`;
    } else {
      let dots = '';
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TAU;
        dots += `<circle cx="${(cx + Math.cos(a) * 20).toFixed(1)}" cy="${(cy + Math.sin(a) * 20).toFixed(1)}" r="1.5" fill="rgba(226,189,128,0.92)"/>`;
      }
      centerSVG = `<circle cx="${cx}" cy="${cy}" r="14" fill="none" stroke="rgba(226,189,128,0.8)" stroke-width="1" stroke-dasharray="2 2"/>${dots}`;
    }

    return `
      <svg viewBox="0 0 400 400" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <g>
          <circle cx="${cx}" cy="${cy}" r="185" fill="none" stroke="rgba(200,200,196,0.32)" stroke-width="0.9"/>
          <circle cx="${cx}" cy="${cy}" r="158" fill="none" stroke="rgba(200,200,196,0.26)" stroke-width="0.8" stroke-dasharray="5 5"/>
          <circle cx="${cx}" cy="${cy}" r="96" fill="none" stroke="rgba(226,189,128,0.26)" stroke-width="0.7" stroke-dasharray="3 4"/>
          <line x1="12" y1="${cy}" x2="388" y2="${cy}" stroke="rgba(190,190,185,0.2)" stroke-width="0.7" stroke-dasharray="6 6"/>
          <line x1="${cx}" y1="12" x2="${cx}" y2="388" stroke="rgba(190,190,185,0.2)" stroke-width="0.7" stroke-dasharray="6 6"/>
          ${ticks}
          ${veins}
          ${outerPetals}
          ${innerPetals}
          ${centerSVG}
          <circle cx="${cx}" cy="${cy}" r="2.6" fill="rgba(242,241,237,0.95)"/>
        </g>
      </svg>`;
  }

  // ── Main Renderer: Orchestrates All V2.1 Subsystems ───────────────────────
  class AsciiFloraRenderer {
    constructor(primarySpecies) {
      this.speciesName = SPECIES[primarySpecies] ? primarySpecies : DEFAULT_SPECIES;
      this.W = 0;
      this.H = 0;
      this.pxPerMeter = 750;
      this.mobile = false;
      this.activeCount = 4;

      this.cellW = 6.4;
      this.cellH = 9.4;
      this.cols = 0;
      this.rows = 0;
      this.depthBuf = null;
      this.charBuf = null;
      this.colorIdxBuf = null;
      this.matBuf = null;

      this.minCol = 0;
      this.maxCol = 0;
      this.minRow = 0;
      this.maxRow = 0;

      this._buckets = new Array(TOTAL_BUCKETS);
      for (let i = 0; i < TOTAL_BUCKETS; i++) this._buckets[i] = [];

      // Core V2.1 Physics Subsystems
      this.stepper = new FixedStepper(FIXED_H, 24);
      this.windField = new WindField(2027);
      this.windVisuals = new WindVisuals(7717);
      this.contacts = new ContactSolver();
      this.grass = null;

      this._lastTimeSec = -1;
      this._currentProgress = 0;
      this._grassTick = 0;
      this._activeList = []; // reused zero-GC list for contact solver & depth sort
      this._windScratch = { u: 0, v: 0 };

      // SoA typed-array pollen pool (ambient + acceleration-triggered blossom bursts!)
      this.MAX_MOTES = 128;
      this.moteX = new Float32Array(this.MAX_MOTES);
      this.moteY = new Float32Array(this.MAX_MOTES);
      this.moteVX = new Float32Array(this.MAX_MOTES);
      this.moteVY = new Float32Array(this.MAX_MOTES);
      this.moteDepth = new Float32Array(this.MAX_MOTES);
      this.motePhase = new Float32Array(this.MAX_MOTES);
      this.moteLife = new Float32Array(this.MAX_MOTES); // <0 = persistent ambient, >0 = shed burst countdown
      this.moteWarm = new Uint8Array(this.MAX_MOTES);
      this.moteCharIdx = new Uint8Array(this.MAX_MOTES);
      this.moteIsPetal = new Uint8Array(this.MAX_MOTES);
      this.moteChars = ['.', '·', "'", ',', '`', '*', '°', '~'];
      this.ambientCount = 42;
      this._shedCursor = 42;

      this.keyLight = norm3(-0.55, 0.62, 0.56);
      this.reducedMotion = typeof window !== 'undefined' &&
        window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      this.flowers = [];
      this.groundStrip = [];
      this.lastPhysicsMs = 0;

      // Bound zero-GC pollen shed callback
      this._onPollenShed = (xm, ym, vx, vy, depth) => this._emitPollen(xm, ym, vx, vy, depth);

      this._initGarden();
    }

    _initGarden() {
      const used = [this.speciesName];
      const baseSeed = Math.floor(Math.random() * 100000) + 1320;

      this.slots = [
        { headX: 0.72, headY: 0.34, rootX: 0.84, bend:  0.045, scale: 1.00, startDelay: 0.00, spin:  0.30, depth: 1.00 },
        { headX: 0.19, headY: 0.44, rootX: 0.11, bend: -0.050, scale: 0.78, startDelay: 0.10, spin: -0.44, depth: 0.82 },
        { headX: 0.89, headY: 0.56, rootX: 0.94, bend:  0.030, scale: 0.56, startDelay: 0.20, spin:  0.62, depth: 0.64 },
        { headX: 0.40, headY: 0.68, rootX: 0.36, bend: -0.035, scale: 0.46, startDelay: 0.28, spin: -0.20, depth: 0.54 },
        { headX: 0.08, headY: 0.62, rootX: 0.04, bend:  0.025, scale: 0.40, startDelay: 0.34, spin:  0.48, depth: 0.46 },
        { headX: 0.56, headY: 0.24, rootX: 0.60, bend: -0.035, scale: 0.62, startDelay: 0.16, spin:  0.18, depth: 0.70 }
      ];

      this.mobileSlots = [
        { headX: 0.66, headY: 0.34, rootX: 0.85, bend:  0.050, scale: 1.00, startDelay: 0.00, spin:  0.30, depth: 1.00 },
        { headX: 0.24, headY: 0.58, rootX: 0.11, bend: -0.045, scale: 0.64, startDelay: 0.16, spin: -0.42, depth: 0.68 }
      ];

      this.flowers = [];
      for (let i = 0; i < this.slots.length; i++) {
        const sp = i === 0 ? this.speciesName : pickRandomSpecies(used.length < SPECIES_NAMES.length ? used : undefined);
        used.push(sp);
        this.flowers.push(new FlowerInstance(sp, baseSeed + i * 97, this.slots[i]));
      }
    }

    _buildMotes(W, H, mobile) {
      const rng = mulberry32(9911);
      // Plan §4 responsive mote budgets: 24 mobile / 42 laptop / 60 desktop
      const count = W < 640 ? 24 : (W > 1440 ? 60 : 42);
      this.ambientCount = count;
      this._shedCursor = count;
      const wM = W / this.pxPerMeter;
      const hM = H / this.pxPerMeter;

      for (let i = 0; i < count; i++) {
        this.moteX[i] = rng() * wM;
        this.moteY[i] = rng() * hM;
        this.moteVX[i] = 0;
        this.moteVY[i] = 0;
        this.moteDepth[i] = 0.25 + rng() * 0.75;
        this.motePhase[i] = rng() * TAU;
        this.moteLife[i] = -1; // persistent ambient mote
        this.moteWarm[i] = rng() < 0.30 ? 1 : 0;
        this.moteCharIdx[i] = Math.floor(rng() * 5);
        this.moteIsPetal[i] = 0;
      }
      for (let i = count; i < this.MAX_MOTES; i++) {
        this.moteLife[i] = 0; // inactive burst slot
        this.moteIsPetal[i] = 0;
      }
    }

    _emitPollen(xm, ym, vx, vy, depth) {
      const idx = this._shedCursor;
      this._shedCursor = this._shedCursor + 1 >= this.MAX_MOTES ? this.ambientCount : this._shedCursor + 1;
      const effSpeed = this.windVisuals ? this.windVisuals._effSpeed : this.windField.slider;
      const isPetal = effSpeed > 1.2 && Math.random() < 0.45 ? 1 : 0;
      const jitterX = (Math.random() - 0.5) * 0.45;
      const jitterY = (Math.random() - 0.25) * 0.45;
      this.moteX[idx] = xm;
      this.moteY[idx] = ym;
      this.moteVX[idx] = vx + jitterX;
      this.moteVY[idx] = vy + jitterY;
      this.moteDepth[idx] = depth;
      this.motePhase[idx] = Math.random() * TAU;
      this.moteLife[idx] = isPetal ? (3.0 + Math.random() * 2.4) : (2.6 + Math.random() * 2.2);
      this.moteWarm[idx] = isPetal ? 0 : 1; // pollen golden, shed petals monochrome silver!
      this.moteIsPetal[idx] = isPetal;
      this.moteCharIdx[idx] = isPetal
        ? (5 + Math.floor(Math.random() * 3)) // '*', '°', '~'
        : Math.floor(Math.random() * 2);      // '.', '·'
    }

    _buildGroundStrip(W, H, mobile) {
      const rng = mulberry32(4242);
      this.groundStrip = [];
      const chars = ['.', ',', ':', ';', '-', '~', '_', "'", '.'];
      const step = mobile ? 10 : 9;
      for (let x = 4; x < W; x += step) {
        if (rng() < 0.22) continue;
        const y = H - 3 - Math.floor(rng() * 14);
        const ch = chars[Math.floor(rng() * chars.length)];
        const cIdx = Math.min(COLOR_LUT[5].length - 1, Math.floor(rng() * COLOR_LUT[5].length));
        this.groundStrip.push(ch, x, y, COLOR_LUT[5][cIdx]);
      }
    }

    get windSpeed() {
      return this.windField.targetSlider;
    }

    setWindSpeed(value) {
      return this.windField.setTargetSlider(value);
    }

    get windVisualMode() {
      return this.windVisuals.mode;
    }

    setWindVisualMode(mode) {
      return this.windVisuals.setMode(mode);
    }

    setPointer(xPx, yPx, vxPx, vyPx, active) {
      const wf = this.windField;
      if (!active) {
        wf.pointerActive = false;
        return;
      }
      const pxPerM = this.pxPerMeter || 750;
      wf.pointerActive = true;
      wf.pointerX = xPx / pxPerM;
      wf.pointerY = (this.H - yPx) / pxPerM;
      wf.pointerVX = clamp(vxPx / pxPerM, -8, 8);
      wf.pointerVY = clamp(-vyPx / pxPerM, -8, 8);
    }

    // Mobile accelerometer shake -> D'Alembert stem inertia + coherent wind burst
    applyShake(axMs2, ayMs2) {
      const wf = this.windField;
      const ax = clamp(Number(axMs2) || 0, -22, 22);
      const ay = clamp(Number(ayMs2) || 0, -22, 22);
      wf.shakeAX = clamp(wf.shakeAX * 0.35 + ax * 0.85, -22, 22);
      wf.shakeAY = clamp(wf.shakeAY * 0.35 + ay * 0.70, -16, 16);
      wf.shakeVX = clamp(wf.shakeVX - ax * 0.42, -11, 11);
      wf.shakeVY = clamp(wf.shakeVY - ay * 0.18, -4.5, 4.5);
    }

    setSpecies(name) {
      if (!SPECIES[name]) return false;
      this.speciesName = name;
      if (this.flowers[0]) this.flowers[0].setSpecies(name);
      return true;
    }

    resize(W, H) {
      this.W = W;
      this.H = H;
      this.mobile = W < 768;
      this.pxPerMeter = Math.max(100, H / CANVAS_HEIGHT_M);
      this.activeCount = this.mobile ? 2 : (W >= 1440 ? 6 : 4);

      const minSide = Math.min(W, H);
      this.cellW = this.mobile ? 7.0 : 6.4;
      this.cellH = this.mobile ? 10.6 : 9.4;
      this.cols = Math.max(20, Math.ceil(W / this.cellW));
      this.rows = Math.max(20, Math.ceil(H / this.cellH));

      const total = this.cols * this.rows;
      if (!this.depthBuf || this.depthBuf.length !== total) {
        this.depthBuf = new Float32Array(total);
        this.charBuf = new Uint8Array(total);
        this.colorIdxBuf = new Uint8Array(total);
        this.matBuf = new Uint8Array(total);
      }

      const activeSlots = this.mobile ? this.mobileSlots : this.slots;
      for (let i = 0; i < this.activeCount; i++) {
        const fl = this.flowers[i];
        fl.slot = activeSlots[i];
        fl.layout(W, H, minSide, this.mobile);
      }

      // Per-blade 3-node PBD grass meadow (zero rigid bitmaps!)
      // Reuse & translate blades softly if only aspect width changed marginally
      const bladeCount = this.mobile ? 56 : (W >= 1440 ? 156 : 108);
      const newWidthM = W / this.pxPerMeter;
      if (this.grass && this.grass.count === bladeCount && this.grass.widthM > 0.2) {
        const rx = newWidthM / this.grass.widthM;
        this.grass.widthM = newWidthM;
        for (let i = 0; i < this.grass.count * 3; i++) {
          this.grass.x[i] *= rx;
          this.grass.px[i] *= rx;
        }
      } else {
        this.grass = new GrassSolver(bladeCount, 4242);
        this.grass.build(newWidthM);
      }

      this._buildGroundStrip(W, H, this.mobile);
      this._buildMotes(W, H, this.mobile);
      this.windVisuals.resize(W, H, this.pxPerMeter);
      this.stepper.reset();
      this._lastTimeSec = -1;
    }

    _clearBuffers() {
      this.depthBuf.fill(-1e9);
      this.matBuf.fill(0);
      this.minCol = this.cols;
      this.maxCol = -1;
      this.minRow = this.rows;
      this.maxRow = -1;
    }

    _plot(px, py, z, matId, tone) {
      const col = (px / this.cellW) | 0;
      const row = (py / this.cellH) | 0;
      if (col < 0 || col >= this.cols || row < 0 || row >= this.rows) return;
      const idx = row * this.cols + col;
      if (z < this.depthBuf[idx]) return;

      const t = tone < 0 ? 0 : tone > 1 ? 1 : tone;
      const ramp = MAT_GLYPHS[matId];
      const lutLen = COLOR_LUT[matId].length - 1;
      const gIdx = Math.max(1, Math.min(ramp.length - 1, (t * (ramp.length - 1) + 0.5) | 0));
      const cIdx = Math.min(lutLen, (t * lutLen + 0.5) | 0);

      this.depthBuf[idx] = z;
      this.matBuf[idx] = matId;
      this.charBuf[idx] = gIdx;
      this.colorIdxBuf[idx] = MAT_OFFSET[matId] + cIdx;

      if (col < this.minCol) this.minCol = col;
      if (col > this.maxCol) this.maxCol = col;
      if (row < this.minRow) this.minRow = row;
      if (row > this.maxRow) this.maxRow = row;
    }

    _renderBlossomToBuffers(fl, cx, cy, localProgress, colsLimit, rowsLimit) {
      const overallBloom = smooth(0.26, 0.98, localProgress);
      if (overallBloom <= 0.01) return;

      const sp = fl.species;
      const s = fl.flowerSize;
      const m = buildBasis(sp.face || [-0.25, 0.50, 0.80], fl.slot.spin || 0.35);
      const m0 = m[0], m1 = m[1], m2 = m[2];
      const m3 = m[3], m4 = m[4], m5 = m[5];
      const m6 = m[6], m7 = m[7], m8 = m[8];

      const sRes = this.mobile ? 12 : 17;
      const vRes = this.mobile ? 8 : 11;
      const kx = this.keyLight[0], ky = this.keyLight[1], kz = this.keyLight[2];
      const sh = sp.shoulder;
      const invSh = 1 / sh;
      const invTipSpan = 1 / (1.01 - sh);
      const hasRuffle = sp.ruffle > 0.001;
      const hasNotch = sp.notch > 0.001;
      const radialBase = sp.heart > 0.25 ? (sp.heart - 0.25) * 0.45 : 0;

      for (let k = 0; k < fl.petalData.length; k++) {
        const pd = fl.petalData[k];
        const L = pd.L;

        const localStart = 0.26 + L * 0.38;
        const localEnd = localStart + 0.38 < 1 ? localStart + 0.38 : 1;
        const localBloom = smooth(localStart, localEnd, localProgress);
        if (localBloom <= 0.015) continue;

        const scaleBirth = 0.22 + 0.78 * localBloom;
        const length = (sp.length[0] + (sp.length[1] - sp.length[0]) * L) * (1 + 0.07 * pd.j1) * scaleBirth;
        const width = (sp.width[0] + (sp.width[1] - sp.width[0]) * L) * scaleBirth;
        const wide = sp.spiral
          ? sp.open[0] + (sp.open[1] - sp.open[0]) * Math.pow(L, 1.15)
          : sp.open[0] + (sp.open[1] - sp.open[0]) * L;
        const shut = Math.min(wide, 0.05 + 0.16 * L);
        const th = shut + (wide - shut) * localBloom + 0.06 * pd.j2 * localBloom;
        const curl = (sp.curl[0] + (sp.curl[1] - sp.curl[0]) * L) * localBloom;
        const cup = (sp.cup[0] + (sp.cup[1] - sp.cup[0]) * L) * (0.6 + 0.4 * localBloom);
        const invCup = 1 / cup;
        const phi = pd.phi + pd.j0 * 0.10;
        const cosP = Math.cos(phi);
        const sinP = Math.sin(phi);
        const ds = length / sRes;

        let outAcc = (sp.spiral ? 0.03 + 0.10 * L : 0.05) + radialBase;
        let upAcc = -sp.sink * L;

        for (let si = 1; si <= sRes; si++) {
          const S = si / sRes;
          const S2 = S * S;
          const S3 = S2 * S;
          const S4 = S2 * S2;
          const ang = th * (1.32 - 0.58 * S) + curl * S4;
          const sinA = Math.sin(ang);
          const cosA = Math.cos(ang);
          outAcc += sinA * ds;
          upAcc += cosA * ds;

          const upT = S * invSh < 1 ? S * invSh : 1;
          const tipX = clamp((S - sh) * invTipSpan, 0, 1);
          const roundTip = Math.sqrt(Math.max(0, 1 - Math.pow(tipX, 2.4)));
          const tipShape = sp.tip === 0 ? roundTip : lerp(roundTip, Math.pow(Math.max(0, 1 - tipX), 1.1), sp.tip);
          const half = width * Math.pow(Math.sin(PI * 0.5 * upT), 0.85) * tipShape;
          const baseS = 0.22 + 0.54 * smooth(0.05, 0.94, S) + 0.22 * smooth(0.84, 1.0, S);
          const cosAng7 = Math.cos(ang * 0.7);
          const nzLocal = Math.sin(ang * 0.7) * 0.7 + 0.48;
          const veinFreq = (13 + 4 * L) * (1 - 0.25 * S);
          const veinPhase = 1.2 * Math.sin(3 * S + 5 * pd.j3);
          const veinFade = 1 - 0.4 * S;

          for (let vi = 0; vi < vRes; vi++) {
            const V = (vi / (vRes - 1)) * 2 - 1;
            const d = V * half;
            const bow = clamp(d * invCup, -1.9, 1.9);
            const sinBow = Math.sin(bow);
            const side = cup * sinBow;
            const inward = cup * (1 - Math.cos(bow));

            let rip = -0.012 * Math.exp(-(V / 0.07) * (V / 0.07)) * S * (1 - S);
            if (hasRuffle) {
              rip += sp.ruffle * S3 * (Math.sin(4.6 * V + 6 * pd.j3) + 0.5 * Math.sin(11 * V + 9 * pd.j4)) * (0.4 + L);
            }
            const cut = hasNotch
              ? sp.notch * (S3 * S3) * (Math.exp(-(V / 0.16) * (V / 0.16)) + 0.6 * Math.exp(-((Math.abs(V) - 0.5) / 0.13) * ((Math.abs(V) - 0.5) / 0.13)))
              : 0;

            const r = outAcc - inward + rip * cosA - cut * sinA;
            const zLocal = upAcc - rip * sinA - cut * cosA;
            const lx = r * cosP - side * sinP;
            const ly = r * sinP + side * cosP;

            const wx = lx * m0 + ly * m3 + zLocal * m6;
            const wy = lx * m1 + ly * m4 + zLocal * m7;
            const wz = lx * m2 + ly * m5 + zLocal * m8;

            const nxL = cosP * cosAng7 - sinP * sinBow * 0.55;
            const nyL = sinP * cosAng7 + cosP * sinBow * 0.55;
            const wnx = nxL * m0 + nyL * m3 + nzLocal * m6;
            const wny = nxL * m1 + nyL * m4 + nzLocal * m7;
            const wnz = nxL * m2 + nyL * m5 + nzLocal * m8;
            const nLen = Math.hypot(wnx, wny, wnz) || 1;
            const ndl = Math.abs((wnx * kx + wny * ky + wnz * kz) / nLen);

            const vein = Math.abs(Math.sin(V * veinFreq + veinPhase));
            const iv = 1 - vein;
            const baseTone = baseS - 0.16 * sp.veins * (iv * iv * iv) * veinFade;
            const px = cx + wx * s;
            const py = cy - wy * s;
            if (px >= 0 && py >= 0 && px < colsLimit && py < rowsLimit) {
              this._plot(px, py, wz * s, 1, baseTone * (0.46 + 0.80 * ndl) + 0.05 * pd.j4);
            }
          }
        }
      }

      if (fl.corePoints.length && overallBloom > 0.16) {
        const coreGrow = smooth(0.16, 0.56, overallBloom);
        const R = sp.heart * coreGrow;
        const domeScale = Math.max(1, R / 0.3);
        for (let i = 0; i < fl.corePoints.length; i++) {
          const rr = fl.corePoints[i][0];
          const aa = fl.corePoints[i][1];
          const lx = R * 0.55 * rr * Math.cos(aa);
          const ly = R * 0.55 * rr * Math.sin(aa);
          const lz = 0.06 + 0.13 * (1 - rr * rr) * domeScale;
          const wx = lx * m0 + ly * m3 + lz * m6;
          const wy = lx * m1 + ly * m4 + lz * m7;
          const wz = lx * m2 + ly * m5 + lz * m8;
          const px = cx + wx * s;
          const py = cy - wy * s;
          if (px >= 0 && py >= 0 && px < colsLimit && py < rowsLimit) {
            this._plot(px, py, wz * s + 14, 2, 0.36 + 0.56 * (1 - rr * rr) + 0.16 * (-Math.cos(aa) * 0.6 + Math.sin(aa) * 0.5) * rr);
          }
        }

        if (fl.stamenTips.length && overallBloom > 0.28) {
          const stGrow = smooth(0.28, 0.78, overallBloom);
          for (let i = 0; i < fl.stamenTips.length; i++) {
            const tip = fl.stamenTips[i];
            for (let uI = 1; uI <= 5; uI++) {
              const u = (uI / 5) * stGrow;
              const lx = tip[0] * u;
              const ly = tip[1] * u;
              const lz = tip[2] * u + 0.08 * Math.sin(PI * u * 0.5);
              const wx = lx * m0 + ly * m3 + lz * m6;
              const wy = lx * m1 + ly * m4 + lz * m7;
              const wz = lx * m2 + ly * m5 + lz * m8;
              const px = cx + wx * s;
              const py = cy - wy * s;
              if (px >= 0 && py >= 0 && px < colsLimit && py < rowsLimit) {
                this._plot(px, py, wz * s + 20, 2, uI === 5 ? 1.0 : 0.56);
              }
            }
          }
        }
      }
    }

    _flushToContext(ctx) {
      if (this.maxCol < this.minCol || this.maxRow < this.minRow) return;

      for (let i = 0; i < TOTAL_BUCKETS; i++) {
        this._buckets[i].length = 0;
      }

      const halfW = this.cellW * 0.5;
      const halfH = this.cellH * 0.5;
      const cols = this.cols;

      for (let r = this.minRow; r <= this.maxRow; r++) {
        const rowOff = r * cols;
        const py = r * this.cellH + halfH;
        for (let c = this.minCol; c <= this.maxCol; c++) {
          const idx = rowOff + c;
          const mat = this.matBuf[idx];
          if (!mat) continue;
          const b = this._buckets[this.colorIdxBuf[idx]];
          b.push(MAT_GLYPHS[mat][this.charBuf[idx]], c * this.cellW + halfW, py);
        }
      }

      const fontSize = this.mobile ? 9.6 : 9.4;
      ctx.font = `500 ${fontSize}px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (let i = 0; i < TOTAL_BUCKETS; i++) {
        const arr = this._buckets[i];
        if (!arr.length) continue;
        ctx.fillStyle = BUCKET_COLORS[i];
        for (let j = 0; j < arr.length; j += 3) {
          ctx.fillText(arr[j], arr[j + 1], arr[j + 2]);
        }
      }
    }

    _stepPhysicsSubstep(h) {
      this.windField.step(h);

      const progress = this._currentProgress;
      const list = this._activeList;
      list.length = 0;

      for (let i = 0; i < this.activeCount; i++) {
        const fl = this.flowers[i];
        if (!fl) continue;
        const sl = fl.slot;
        const span = Math.max(0.42, 1 - sl.startDelay);
        const localProgress = clamp((progress - sl.startDelay) / span, 0, 1);
        if (localProgress <= 0.005) continue;

        fl.stepPhysics(h, this.windField, localProgress, this._onPollenShed);
        fl._localProgress = localProgress;
        list.push(fl);
      }

      // Depth-band filtered soft blossom contact + friction
      if (list.length >= 2) this.contacts.resolveBlossoms(list);

      // Step grass & pollen motes at 60 Hz (every 8th 480 Hz substep — 12–30× Nyquist!)
      this._grassTick = (this._grassTick + 1) & 7;
      if (this._grassTick === 0) {
        const hSlow = h * 8;
        if (this.grass) {
          this.grass.step(hSlow, this.windField);
        }

        // Zero-GC SoA wind visuals (advected streamline ribbons + curl eddies) at 60 Hz
        if (this.windVisuals) {
          this.windVisuals.step(hSlow, this.windField);
        }

        // Zero-GC SoA pollen & shed petal advection (ambient + gust-shed bursts)
        const wM = this.W / this.pxPerMeter;
        const hM = this.H / this.pxPerMeter;
        const ws = this._windScratch;
        const gt = this.windField.gustTime;
        for (let i = 0; i < this.MAX_MOTES; i++) {
          const life = this.moteLife[i];
          if (life === 0) continue;

          this.windField.sampleVector(this.moteX[i], this.moteY[i] > 0.032 ? this.moteY[i] : 0.032, this.moteDepth[i], ws);
          if (life < 0) {
            const scale = 0.30 + 0.65 * this.moteDepth[i];
            const bob = Math.sin(gt * 1.4 + this.motePhase[i]) * 0.022;
            this.moteX[i] += ws.u * scale * hSlow;
            this.moteY[i] += (ws.v * scale + bob - 0.014 * this.moteDepth[i]) * hSlow;
            if (this.moteX[i] > wM + 0.05) this.moteX[i] = -0.04;
            if (this.moteX[i] < -0.05) this.moteX[i] = wM + 0.04;
            if (this.moteY[i] < -0.02) { this.moteY[i] = hM + 0.03; this.moteX[i] = Math.random() * wM; }
            if (this.moteY[i] > hM + 0.05) this.moteY[i] = 0.02;
          } else {
            const nl = life - hSlow;
            if (nl <= 0 || this.moteY[i] < 0) {
              this.moteLife[i] = 0;
              continue;
            }
            this.moteLife[i] = nl;
            const isPetal = this.moteIsPetal[i];
            const kDrag = isPetal ? 3.4 : 4.2;
            const flutter = isPetal ? Math.sin(gt * 7.5 + this.motePhase[i]) * 0.35 : 0;
            this.moteVX[i] += (ws.u - this.moteVX[i]) * kDrag * hSlow;
            this.moteVY[i] += (ws.v + flutter - this.moteVY[i]) * kDrag * hSlow - (isPetal ? 0.11 : 0.16) * hSlow;
            this.moteX[i] += this.moteVX[i] * hSlow;
            this.moteY[i] += this.moteVY[i] * hSlow;
          }
        }
      }
    }

    _drawLiveStem(ctx, fl, stemGrow, fontSize, alpha) {
      if (stemGrow <= 0.01) return;
      const stem = fl.stem;
      const pxPerM = this.pxPerMeter;
      const H = this.H;
      const lut = COLOR_LUT[3];
      const baseW = Math.max(4.5, fl.flowerSize * 0.042);

      // Render smooth Catmull-Rom curve through interpolated nodes [1..5]
      const nx = [0, 0, 0, 0, 0, 0];
      const ny = [0, 0, 0, 0, 0, 0];
      for (let i = 0; i < STEM_N; i++) {
        nx[i] = lerp(stem.px[i], stem.x[i], alpha) * pxPerM;
        ny[i] = H - lerp(stem.py[i], stem.y[i], alpha) * pxPerM;
      }

      ctx.font = `500 ${fontSize}px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      ctx.save();
      const baseAlpha = ctx.globalAlpha;
      const segSub = 5;

      for (let i = 1; i < STEM_SEGS; i++) {
        const p0x = nx[i - 1], p0y = ny[i - 1];
        const p1x = nx[i],     p1y = ny[i];
        const p2x = nx[i + 1], p2y = ny[i + 1];
        const p3x = i + 2 < STEM_N ? nx[i + 2] : p2x + (p2x - p1x);
        const p3y = i + 2 < STEM_N ? ny[i + 2] : p2y + (p2y - p1y);

        // Glyph hysteresis on segment tangent
        const segAng = Math.atan2(p2x - p1x, p1y - p2y);
        const gCode = pickGlyphWithHysteresis(segAng, stem.glyphCodes[i]);
        stem.glyphCodes[i] = gCode;
        const chMain = TANGENT_CHARS[gCode];

        for (let s = 0; s <= segSub; s++) {
          const t = s / segSub;
          const t2 = t * t;
          const t3 = t2 * t;
          // Catmull-Rom spline
          const px = 0.5 * ((2 * p1x) + (-p0x + p2x) * t + (2 * p0x - 5 * p1x + 4 * p2x - p3x) * t2 + (-p0x + 3 * p1x - 3 * p2x + p3x) * t3);
          const py = 0.5 * ((2 * p1y) + (-p0y + p2y) * t + (2 * p0y - 5 * p1y + 4 * p2y - p3y) * t2 + (-p0y + 3 * p1y - 3 * p2y + p3y) * t3);

          const u = ((i - 1) + t) / STEM_FREE_SEGS;
          // Smoothly fade the stem out completely before reaching the petals!
          const fade = 1 - smooth(0.62, 0.98, u);
          if (fade <= 0.04) continue;

          const r = baseW * (1 - 0.55 * u);
          const dx = p2x - p1x;
          const dy = p2y - p1y;
          const len = Math.hypot(dx, dy) || 1;
          const normX = -dy / len;
          const normY = dx / len;

          ctx.globalAlpha = baseAlpha * fade;
          ctx.fillStyle = lut[Math.min(lut.length - 1, Math.round(4 + 3 * fade))];
          ctx.fillText(chMain, px, py);
          if (r > 3.2 && u < 0.78) {
            ctx.fillStyle = lut[4];
            ctx.fillText(':', px - normX * r * 0.72, py - normY * r * 0.72);
            ctx.fillStyle = lut[6];
            ctx.fillText('|', px + normX * r * 0.68, py + normY * r * 0.68);
          }
        }
      }
      ctx.restore();
    }

    draw(ctx, progress, timeSec) {
      if (!this.cols || !this.rows) return;
      ctx.clearRect(0, 0, this.W, this.H);
      if (progress <= 0.002) return;

      this._currentProgress = progress;
      const realDt = this._lastTimeSec < 0 ? (1 / 60) : Math.max(0, timeSec - this._lastTimeSec);
      this._lastTimeSec = timeSec;
      const fontSize = this.mobile ? 9.6 : 9.4;
      const pxPerM = this.pxPerMeter;
      const H = this.H;

      // Advance fixed 480 Hz physics accumulator
      if (!this.reducedMotion) {
        const tStart = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
        this.stepper.accumulate(realDt, (h) => this._stepPhysicsSubstep(h));
        if (tStart) this.lastPhysicsMs = performance.now() - tStart;
      } else {
        this._stepPhysicsSubstep(FIXED_H);
      }

      const alpha = this.stepper.alpha;

      // 0. Helper to render motes/petals in a depth band (interleaved with wind & flowers!)
      const drawMotesBand = (minD, maxD) => {
        ctx.font = `500 ${fontSize}px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let i = 0; i < this.MAX_MOTES; i++) {
          const life = this.moteLife[i];
          if (life === 0) continue;
          const md = this.moteDepth[i];
          if (md < minD || md >= maxD) continue;
          const fade = life < 0 ? 1 : Math.min(1, life / 1.2);
          const mx = this.moteX[i] * pxPerM;
          const my = H - this.moteY[i] * pxPerM;
          const isPetal = this.moteIsPetal[i];
          ctx.globalAlpha = clamp((isPetal ? (0.48 + 0.42 * md) : (0.24 + 0.36 * md)) * fade, 0.08, 0.88);
          ctx.fillStyle = this.moteWarm[i] ? '#f3cf86' : '#f4f3ee';
          ctx.fillText(this.moteChars[this.moteCharIdx[i]], mx, my);
        }
        ctx.globalAlpha = 1;
      };

      // 1. Gather & depth-sort active flowers back-to-front (preserves parallax!)
      const active = this._activeList;
      active.length = 0;
      for (let i = 0; i < this.activeCount; i++) {
        const fl = this.flowers[i];
        if (!fl) continue;
        const sl = fl.slot;
        const span = Math.max(0.42, 1 - sl.startDelay);
        const localProgress = clamp((progress - sl.startDelay) / span, 0, 1);
        if (localProgress <= 0.005) continue;
        fl._localProgress = localProgress;
        active.push(fl);
      }
      active.sort((a, b) => a.depth - b.depth);

      // Depth-interleaved rendering (Plan §4):
      // Back wind (<0.65) -> back flowers -> Mid wind (0.65..0.85) -> mid/front flowers -> Front wind (>=0.85)
      drawMotesBand(0.0, 0.65);
      this.windVisuals.drawBand(ctx, 0.0, 0.65, pxPerM, H, fontSize);
      let midWindDrawn = false;

      for (let idx = 0; idx < active.length; idx++) {
        const fl = active[idx];
        if (!midWindDrawn && fl.depth >= 0.65) {
          drawMotesBand(0.65, 0.85);
          this.windVisuals.drawBand(ctx, 0.65, 0.85, pxPerM, H, fontSize);
          midWindDrawn = true;
        }
        const localProgress = fl._localProgress;
        // Depth-only alpha (V2.1 §9.4: removes velocity flicker shimmer!)
        const flowerAlpha = clamp(lerp(0.45, 0.96, fl.depth), 0.40, 0.98);

        ctx.save();
        ctx.globalAlpha = flowerAlpha;

        // Smooth Catmull-Rom stem with ±4° glyph hysteresis + petal fade
        const stemGrow = smooth(0.0, 0.44, localProgress);
        this._drawLiveStem(ctx, fl, stemGrow, fontSize, alpha);

        // Seamless leaves with 2.5D roll foreshortening + parent lag
        for (let li = 0; li < fl.leaves.length; li++) {
          const lf = fl.leaves[li];
          const u = (lf.stemNodeIdx - 1) / STEM_FREE_SEGS;
          const lGrow = smooth(0.14 + u * 0.24, 0.62 + u * 0.22, localProgress);
          lf.draw(ctx, lGrow, this.cellW, this.cellH, fontSize, pxPerM, H, alpha);
        }

        // Rigid-body blossom anchored to live HeadSolver position & angle
        const head = fl.head;
        const hx = lerp(head.px, head.x, alpha) * pxPerM;
        const hyBase = H - lerp(head.py, head.y, alpha) * pxPerM;
        const hTheta = lerp(head.pTheta, head.theta, alpha);
        const offsetPx = fl.flowerSize * 0.56;
        // Offset center cleanly along head normal so petals sit right above calyx!
        const tipX = hx + Math.sin(hTheta) * offsetPx;
        const tipY = hyBase - Math.cos(hTheta) * offsetPx;

        const overallBloom = smooth(0.26, 0.98, localProgress);
        if (overallBloom > 0.01) {
          // Soft feathered black occlusion disc behind blossom
          const occR = fl.flowerSize * (0.28 + 0.68 * overallBloom);
          const occGrad = ctx.createRadialGradient(tipX, tipY, occR * 0.35, tipX, tipY, occR);
          occGrad.addColorStop(0, 'rgba(0,0,0,0.96)');
          occGrad.addColorStop(0.75, 'rgba(0,0,0,0.78)');
          occGrad.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = occGrad;
          ctx.beginPath();
          ctx.arc(tipX, tipY, occR, 0, TAU);
          ctx.fill();

          if (fl.blossomCanvas && fl.blossomCtx) {
            // Use the EXACT same offscreen coordinate grid & hTheta rotation during
            // BOTH growth and full bloom — zero blink/snap when localProgress hits 1.0!
            if (localProgress >= 1) {
              if (!fl.blossomValid) {
                this._clearBuffers();
                this._renderBlossomToBuffers(fl, fl.blossomCX, fl.blossomCY, 1, fl.blossomCanvas.width, fl.blossomCanvas.height);
                fl.blossomCtx.clearRect(0, 0, fl.blossomCanvas.width, fl.blossomCanvas.height);
                this._flushToContext(fl.blossomCtx);
                fl.blossomValid = true;
                fl._blossomProgress = 1;
              }
            } else if (fl._blossomProgress === undefined || Math.abs(localProgress - fl._blossomProgress) > 0.003 || fl.blossomValid) {
              this._clearBuffers();
              this._renderBlossomToBuffers(fl, fl.blossomCX, fl.blossomCY, localProgress, fl.blossomCanvas.width, fl.blossomCanvas.height);
              fl.blossomCtx.clearRect(0, 0, fl.blossomCanvas.width, fl.blossomCanvas.height);
              this._flushToContext(fl.blossomCtx);
              fl.blossomValid = false;
              fl._blossomProgress = localProgress;
            }
            // Subtle trailing motion smear only during high-speed whipping (> 0.85 m/s)
            const speed = Math.hypot(head.vx, head.vy);
            if (localProgress >= 1 && speed > 0.85) {
              ctx.save();
              ctx.globalAlpha = flowerAlpha * 0.16;
              ctx.translate(head.px * pxPerM + Math.sin(head.pTheta) * offsetPx, (H - head.py * pxPerM) - Math.cos(head.pTheta) * offsetPx);
              ctx.rotate(head.pTheta);
              ctx.drawImage(fl.blossomCanvas, -fl.blossomCX, -fl.blossomCY);
              ctx.restore();
            }
            ctx.save();
            ctx.translate(tipX, tipY);
            ctx.rotate(hTheta);
            ctx.drawImage(fl.blossomCanvas, -fl.blossomCX, -fl.blossomCY);
            ctx.restore();
          } else {
            // Headless canvas fallback (still rotated identically with hTheta!)
            const cxOff = fl.flowerSize * 1.6;
            const cyOff = fl.flowerSize * 1.6;
            ctx.save();
            ctx.translate(tipX, tipY);
            ctx.rotate(hTheta);
            ctx.translate(-cxOff, -cyOff);
            this._clearBuffers();
            this._renderBlossomToBuffers(fl, cxOff, cyOff, localProgress, this.W, this.H);
            this._flushToContext(ctx);
            ctx.restore();
          }
        }
        ctx.restore();
      }

      if (!midWindDrawn) {
        drawMotesBand(0.65, 0.85);
        this.windVisuals.drawBand(ctx, 0.65, 0.85, pxPerM, H, fontSize);
      }
      // Foreground wind ribbons, eddies, & shed petals (>= 0.85)
      drawMotesBand(0.85, 1.05);
      this.windVisuals.drawBand(ctx, 0.85, 1.05, pxPerM, H, fontSize);

      // 2. Per-blade 3-node PBD grass meadow (coherent traveling waves!)
      const meadowGrow = smooth(0.0, 0.45, progress);
      if (meadowGrow > 0.01 && this.grass) {
        this.grass.draw(ctx, meadowGrow, pxPerM, H, fontSize);

        ctx.font = `500 ${fontSize}px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let g = 0; g < this.groundStrip.length; g += 4) {
          ctx.fillStyle = this.groundStrip[g + 3];
          ctx.fillText(this.groundStrip[g], this.groundStrip[g + 1], this.groundStrip[g + 2]);
        }
      }
    }
  }

  // Backward-compatible top-level helper
  const _defaultWind = new WindField(2027);
  function sampleWind(t, normX, heightFrac, windSpeed, x, y) {
    return _defaultWind.sampleWind(t, normX, heightFrac, windSpeed, x, y);
  }

  global.AsciiFlora = {
    DEFAULT_SPECIES,
    SPECIES_NAMES,
    SPECIES,
    PALETTE,
    FIXED_H,
    G_ACCEL,
    RHO_AIR,
    KAPPA,
    Z0,
    DEPTH_BAND,
    wrapPi,
    pickRandomSpecies,
    sampleWind,
    FixedStepper,
    WindField,
    WindVisuals,
    StemSolver,
    LeafSolver,
    SeamlessLeaf: LeafSolver,
    HeadSolver,
    GrassSolver,
    GroundTuft,
    ContactSolver,
    FlowerInstance,
    AsciiFloraRenderer,
    buildRevealPolygon,
    buildBlueprintSVG
  };
})(typeof window !== 'undefined' ? window : globalThis);
