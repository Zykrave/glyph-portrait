/* Glyph Portrait — Core Pure Algorithms (UMD: Browser + Node unit tests)
 * Handles validation, tone adjustments, Sobel edge detection, flood-fill
 * background removal, adaptive importance-weighted particle placement,
 * ink-coverage glyph mapping, color modes, tiled export planning, and SVG export.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.GlyphCore = Object.assign(root.GlyphCore || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CHARSETS = {
    mixed: '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
    letters: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
    numbers: '0123456789',
    binary: '01',
  };

  const MOTION_PRESETS = {
    calm: {
      windStrength: 18,
      windSpeed: 28,
      windDirection: 20,
      touchRadius: 100,
      scatterStrength: 100,
      returnSpeed: 95,
      still: false,
    },
    breeze: {
      windStrength: 46,
      windSpeed: 48,
      windDirection: 35,
      touchRadius: 115,
      scatterStrength: 120,
      returnSpeed: 85,
      still: false,
    },
    sandstorm: {
      windStrength: 92,
      windSpeed: 88,
      windDirection: 15,
      touchRadius: 145,
      scatterStrength: 170,
      returnSpeed: 65,
      still: false,
    },
    still: {
      windStrength: 0,
      windSpeed: 0,
      windDirection: 20,
      touchRadius: 100,
      scatterStrength: 100,
      returnSpeed: 100,
      still: true,
    },
  };

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function createRng(seed) {
    let s = seed >>> 0;
    return function next() {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function parseHexColor(hex, fallback) {
    const fb = fallback || [255, 255, 255];
    if (typeof hex !== 'string') return fb;
    const clean = hex.trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fb;
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }

  function rgbToHex(r, g, b) {
    const toHex = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
    return '#' + toHex(r) + toHex(g) + toHex(b);
  }

  function isLightColor(rgb) {
    const lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
    return lum > 0.56;
  }

  function resolveBackgroundRgb(bgMode, customBgHex) {
    if (bgMode === 'white') return [255, 255, 255];
    if (bgMode === 'custom') return parseHexColor(customBgHex, [21, 25, 33]);
    if (bgMode === 'transparent') return [0, 0, 0];
    return [0, 0, 0];
  }

  function isLightBackground(bgMode, customBgHex) {
    if (bgMode === 'white') return true;
    if (bgMode === 'transparent' || bgMode === 'black') return false;
    return isLightColor(resolveBackgroundRgb(bgMode, customBgHex));
  }

  function getActiveCharset(mode, customText) {
    let raw = CHARSETS[mode];
    if (mode === 'custom') {
      raw = typeof customText === 'string' ? customText.replace(/\s+/g, '') : '';
      if (!raw) raw = CHARSETS.mixed;
    }
    if (!raw) raw = CHARSETS.mixed;

    // Deduplicate while preserving Unicode code points safely
    const seen = new Set();
    const chars = [];
    for (const ch of Array.from(raw)) {
      if (!seen.has(ch) && ch.trim() !== '') {
        seen.add(ch);
        chars.push(ch);
      }
    }
    return chars.length > 0 ? chars : Array.from(CHARSETS.numbers);
  }

  function validateFileType(file) {
    if (!file) return { ok: false, error: 'No file selected.' };
    const mime = (file.type || '').toLowerCase();
    const name = (file.name || '').toLowerCase();
    const allowedMime = mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp';
    const allowedExt = /\.(jpe?g|png|webp)$/.test(name);
    if (!allowedMime && !allowedExt) {
      return {
        ok: false,
        error: 'Unsupported file format. Please choose a JPG, PNG, or WebP image.',
      };
    }
    return { ok: true, error: null };
  }

  function computeAnalysisSize(srcW, srcH, maxEdge) {
    const w = Math.max(0, Math.floor(srcW || 0));
    const h = Math.max(0, Math.floor(srcH || 0));
    const limit = Math.max(64, maxEdge || 720);
    if (w < 1 || h < 1) {
      return { width: 0, height: 0, downscaled: false, warning: 'Image has invalid dimensions.' };
    }
    let warning = null;
    if (w < 32 || h < 32) {
      warning = 'Very small image (' + w + '×' + h + 'px). Results may appear soft.';
    }
    const maxDim = Math.max(w, h);
    if (maxDim <= limit) {
      return { width: w, height: h, downscaled: false, warning };
    }
    const scale = limit / maxDim;
    const nw = Math.max(1, Math.round(w * scale));
    const nh = Math.max(1, Math.round(h * scale));
    if (maxDim > 4096) {
      warning = 'Large image (' + w + '×' + h + 'px) downscaled for analysis to keep rendering fast.';
    }
    return { width: nw, height: nh, downscaled: true, warning };
  }

  /**
   * Adjust pixel brightness (-50..50) and contrast (-50..80) in 0..1 space.
   */
  function adjustTone(value, brightness, contrast) {
    const b = (brightness || 0) / 100; // -0.5 .. +0.5
    // Smooth photographic contrast curve
    const c = clamp(contrast || 0, -80, 95);
    const factor = (259 * (c + 255)) / (255 * (259 - c));
    const v = factor * (value - 0.5) + 0.5 + b;
    return clamp(v, 0, 1);
  }

  /**
   * Compute Rec. 709 luminance (0..1) array after brightness/contrast adjustment.
   */
  function computeLuminance(rgba, width, height, brightness, contrast) {
    const count = width * height;
    const lum = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      const raw = (0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2]) / 255;
      lum[i] = adjustTone(raw, brightness, contrast);
    }
    return lum;
  }

  /**
   * Compute normalized 3x3 Sobel edge magnitude (0..1) using 98th-percentile scaling
   * so isolated bright speckles never crush subtle facial edges.
   */
  function computeSobelEdges(lum, width, height) {
    const count = width * height;
    const edges = new Float32Array(count);
    if (width < 3 || height < 3) return edges;

    const hist = new Uint32Array(256);
    let maxMag = 0.0001;
    const raw = new Float32Array(count);

    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const i = row + x;
        const tl = lum[i - width - 1];
        const tc = lum[i - width];
        const tr = lum[i - width + 1];
        const ml = lum[i - 1];
        const mr = lum[i + 1];
        const bl = lum[i + width - 1];
        const bc = lum[i + width];
        const br = lum[i + width + 1];

        const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
        const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
        const mag = Math.sqrt(gx * gx + gy * gy);
        raw[i] = mag;
        if (mag > maxMag) maxMag = mag;
      }
    }

    // Build coarse histogram relative to maxMag to find ~98th percentile
    const invMax = 255 / maxMag;
    let nonZero = 0;
    for (let i = 0; i < count; i++) {
      if (raw[i] > 0.0001) {
        const bin = Math.min(255, Math.floor(raw[i] * invMax));
        hist[bin]++;
        nonZero++;
      }
    }

    let refMag = maxMag * 0.6;
    if (nonZero > 20) {
      const target = Math.floor(nonZero * 0.96);
      let acc = 0;
      for (let b = 0; b < 256; b++) {
        acc += hist[b];
        if (acc >= target) {
          refMag = Math.max(0.08, (b / 255) * maxMag);
          break;
        }
      }
    }

    const invRef = 1 / refMag;
    for (let i = 0; i < count; i++) {
      edges[i] = clamp(raw[i] * invRef, 0, 1);
    }
    return edges;
  }

  function median(arr) {
    if (arr.length === 0) return 0;
    const sorted = arr.slice().sort((a, b) => a - b);
    return sorted[sorted.length >> 1];
  }

  /**
   * Estimate plain background RGB from image border pixels using channel medians.
   */
  function detectBackgroundColor(rgba, width, height) {
    const rs = [];
    const gs = [];
    const bs = [];
    const stepX = Math.max(1, Math.floor(width / 48));
    const stepY = Math.max(1, Math.floor(height / 48));

    const pushPixel = (x, y) => {
      const o = (y * width + x) * 4;
      if (rgba[o + 3] > 20) {
        rs.push(rgba[o]);
        gs.push(rgba[o + 1]);
        bs.push(rgba[o + 2]);
      }
    };

    for (let x = 0; x < width; x += stepX) {
      pushPixel(x, 0);
      pushPixel(x, height - 1);
    }
    for (let y = 0; y < height; y += stepY) {
      pushPixel(0, y);
      pushPixel(width - 1, y);
    }

    if (rs.length === 0) return [0, 0, 0];
    return [median(rs), median(gs), median(bs)];
  }

  /**
   * Border-connected flood-fill removal for plain studio backgrounds.
   * Returns Float32Array alpha mask (0..1) preserving interior pixels matching bg color.
   */
  function computeBackgroundMask(rgba, width, height, tolerance) {
    const count = width * height;
    const mask = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      mask[i] = rgba[i * 4 + 3] / 255;
    }

    const tol = clamp(tolerance || 0, 0, 100);
    if (tol <= 0) return mask;

    const bg = detectBackgroundColor(rgba, width, height);
    // Max RGB Euclidean distance is ~441.67; map slider 0..60 to useful perceptual range
    const hardDist = (tol / 100) * 320;
    const softDist = hardDist * 1.45 + 8;

    const visited = new Uint8Array(count);
    const queue = new Int32Array(count);
    let head = 0;
    let tail = 0;

    const colorDist = (idx) => {
      const o = idx * 4;
      const dr = rgba[o] - bg[0];
      const dg = rgba[o + 1] - bg[1];
      const db = rgba[o + 2] - bg[2];
      return Math.sqrt(dr * dr * 0.30 + dg * dg * 0.59 + db * db * 0.11) * 1.732;
    };

    const tryEnqueue = (x, y) => {
      if (x < 0 || x >= width || y < 0 || y >= height) return;
      const idx = y * width + x;
      if (visited[idx]) return;
      visited[idx] = 1;
      const d = colorDist(idx);
      if (d <= softDist) {
        if (d <= hardDist) {
          mask[idx] = 0;
        } else {
          const feather = (d - hardDist) / (softDist - hardDist);
          mask[idx] *= clamp(feather, 0, 1);
        }
        queue[tail++] = idx;
      }
    };

    for (let x = 0; x < width; x++) {
      tryEnqueue(x, 0);
      tryEnqueue(x, height - 1);
    }
    for (let y = 0; y < height; y++) {
      tryEnqueue(0, y);
      tryEnqueue(width - 1, y);
    }

    while (head < tail) {
      const idx = queue[head++];
      const x = idx % width;
      const y = (idx - x) / width;
      tryEnqueue(x - 1, y);
      tryEnqueue(x + 1, y);
      tryEnqueue(x, y - 1);
      tryEnqueue(x, y + 1);
    }

    return mask;
  }

  /**
   * Apply chosen color mode to source RGB pixel.
   */
  function applyColorMode(r, g, b, lum, mode, customRgb, lightBg) {
    if (mode === 'grayscale') {
      const v = clamp(Math.round(lum * 255), 0, 255);
      return [v, v, v];
    }
    if (mode === 'matrix') {
      if (lightBg) {
        const shade = clamp(1 - lum, 0.08, 1);
        return [
          Math.round(8 + (1 - shade) * 24),
          Math.round(52 + (1 - shade) * 105),
          Math.round(16 + (1 - shade) * 32),
        ];
      }
      const glow = clamp(lum, 0.14, 1);
      return [
        Math.round(glow * glow * 155),
        Math.round(70 + glow * 185),
        Math.round(28 + glow * 90),
      ];
    }
    if (mode === 'custom') {
      const c = customRgb || [232, 210, 166];
      if (lightBg) {
        // Keep chosen hue readable against white backdrop
        return [clamp(c[0], 0, 240), clamp(c[1], 0, 240), clamp(c[2], 0, 240)];
      }
      // Subtle tonal modulation around single custom color
      const t = clamp(0.45 + lum * 0.65, 0.35, 1.15);
      return [
        clamp(Math.round(c[0] * t), 0, 255),
        clamp(Math.round(c[1] * t), 0, 255),
        clamp(Math.round(c[2] * t), 0, 255),
      ];
    }
    return [r, g, b];
  }

  /**
   * Rank glyph records strictly by real measured ink coverage (ascending).
   */
  function rankGlyphsByCoverage(entries) {
    return entries
      .slice()
      .sort((a, b) => a.coverage - b.coverage || a.index - b.index);
  }

  /**
   * Choose glyph index from coverage-sorted list matching tonal strength.
   * Dark background: bright tones -> dense high-coverage glyph.
   * Light background: dark tones -> dense high-coverage glyph.
   */
  function pickGlyphIndex(visualTone, glyphCount, lightBg, rngValue) {
    if (glyphCount <= 1) return 0;
    const t = clamp(visualTone, 0, 1);
    const mapped = lightBg ? 1 - t : t;
    // Slight ±0.5 slot dithering eliminates contour banding on smooth skin gradients
    const jitter = (rngValue - 0.5) * 0.85;
    const rawIdx = Math.round(mapped * (glyphCount - 1) + jitter);
    return clamp(rawIdx, 0, glyphCount - 1);
  }

  /**
   * Adaptive importance-weighted particle placement engine.
   * Returns typed arrays ready for direct upload into WebGL2 instanced buffers:
   * - count
   * - aspect (width / height)
   * - targetX/Y (in normalized portrait space: x in [-aspect, aspect], y in [-1, 1])
   * - startX/Y/Z (scattered start positions for shader formation animation)
   * - colors (Uint8Array RGB * count)
   * - sizes (Float32Array normalized glyph scale)
   * - glyphIndices (Float32Array atlas slot indices sorted ascending by ink coverage)
   * - delays (Float32Array staggered start timing 0..1)
   * - seeds (Float32Array per-particle hash for subtle drift & spin)
   */
  function generateParticles(options) {
    const {
      rgba,
      width,
      height,
      targetCount,
      edgeStrength = 65,
      contrast = 10,
      brightness = 0,
      bgRemoveTolerance = 0,
      colorMode = 'original',
      customColorHex = '#e8d2a6',
      bgMode = 'black',
      customBgHex = '#151921',
      glyphCount = 62,
      seed = 1337,
    } = options;

    const pixelCount = width * height;
    const aspect = width / Math.max(1, height);
    const lightBg = isLightBackground(bgMode, customBgHex);
    const customRgb = parseHexColor(customColorHex, [232, 210, 166]);
    const edgeWeight = clamp((edgeStrength || 0) / 100, 0, 2.0);
    const desiredCount = clamp(Math.round(targetCount || 40000), 100, 220000);
    const rng = createRng(seed);

    const lum = computeLuminance(rgba, width, height, brightness, contrast);
    const edges = computeSobelEdges(lum, width, height);
    const mask = computeBackgroundMask(rgba, width, height, bgRemoveTolerance);

    // Build per-pixel importance weights
    const weights = new Float32Array(pixelCount);
    const pixelTone = new Float32Array(pixelCount);
    let totalWeight = 0;

    for (let i = 0; i < pixelCount; i++) {
      const a = mask[i];
      if (a < 0.05) {
        weights[i] = 0;
        continue;
      }

      const l = lum[i];
      const e = edges[i];

      // Visual salience: bright on dark bg, dark on light bg, plus strong edges everywhere
      const rawTone = lightBg ? 1 - l : l;
      pixelTone[i] = l;

      // Suppress near-empty backdrop pixels so particle budget focuses on subject
      if (rawTone < 0.025 && e < 0.09) {
        weights[i] = 0;
        continue;
      }

      // Gamma-balanced salience gives hair, shadow cheek, eyes & neck rich coverage
      // instead of starving them behind forehead highlights.
      const baseSalience = Math.pow(clamp(rawTone, 0.02, 1), 0.56);
      const edgeBoost = Math.pow(e, 0.78) * edgeWeight * 1.45;
      // Softly cap extreme single-pixel spikes to prevent salt-and-pepper clumping
      const w = a * Math.min(2.2, baseSalience + edgeBoost);
      weights[i] = w > 0.001 ? w : 0;
      totalWeight += weights[i];
    }

    if (totalWeight <= 0.0001) {
      return {
        count: 0,
        aspect,
        targetXY: new Float32Array(0),
        startXYZ: new Float32Array(0),
        colors: new Uint8Array(0),
        sizes: new Float32Array(0),
        glyphIndices: new Float32Array(0),
        delays: new Float32Array(0),
        seeds: new Float32Array(0),
        details: new Float32Array(0),
      };
    }

    // Two-pass exact budget scaling: slight headroom so rounding never exceeds array cap
    const maxCap = Math.min(220000, Math.round(desiredCount * 1.18) + 64);
    const targetXY = new Float32Array(maxCap * 2);
    const startXYZ = new Float32Array(maxCap * 3);
    const colors = new Uint8Array(maxCap * 3);
    const sizes = new Float32Array(maxCap);
    const glyphIndices = new Float32Array(maxCap);
    const delays = new Float32Array(maxCap);
    const seeds = new Float32Array(maxCap);
    const details = new Float32Array(maxCap);

    const scaleToTarget = desiredCount / totalWeight;
    const invW = 2 * aspect / width;
    const invH = 2 / height;
    const halfH = height * 0.5;
    const halfW = width * 0.5;
    // Reference base size inversely proportional to sqrt(desiredCount) for clean fill
    const densityRef = Math.sqrt(40000 / Math.max(4000, desiredCount));

    let out = 0;
    for (let y = 0; y < height && out < maxCap; y++) {
      const row = y * width;
      for (let x = 0; x < width && out < maxCap; x++) {
        const i = row + x;
        const w = weights[i];
        if (w <= 0) continue;

        const expected = w * scaleToTarget;
        let k = Math.floor(expected);
        if (rng() < expected - k) k++;
        // Cap per-pixel particles cleanly so bright highlights never pile into noisy clumps
        if (k > 3 && desiredCount < 90000) k = 3;
        if (k <= 0) continue;

        const e = edges[i];
        const l = pixelTone[i];
        const o = i * 4;

        // Gentle perceptual gamma lift on dark backgrounds so eyes, lips & hair remain readable
        const lift = lightBg ? 0 : 0.06;
        const crRaw = adjustTone(rgba[o] / 255, brightness * 0.45, contrast * 0.35);
        const cgRaw = adjustTone(rgba[o + 1] / 255, brightness * 0.45, contrast * 0.35);
        const cbRaw = adjustTone(rgba[o + 2] / 255, brightness * 0.45, contrast * 0.35);
        const gamma = lightBg ? 1.0 : 0.78;
        const cr = clamp(Math.round((Math.pow(crRaw, gamma) + lift * e) * 255), 0, 255);
        const cg = clamp(Math.round((Math.pow(cgRaw, gamma) + lift * e) * 255), 0, 255);
        const cb = clamp(Math.round((Math.pow(cbRaw, gamma) + lift * e) * 255), 0, 255);
        const rgb = applyColorMode(cr, cg, cb, l, colorMode, customRgb, lightBg);

        // Edge pixels: tight organic jitter & crisp smaller glyphs
        // Flat areas: wider organic jitter (breaks every grid line) & larger expressive glyphs
        const jitterSpan = e > 0.35 ? 0.65 : e > 0.14 ? 1.15 : 1.75;
        const sizeEdgeFactor = clamp(1.30 - e * 0.62, 0.62, 1.32);
        const sizeDensityFactor = clamp(1.0 / Math.pow(Math.max(0.25, expected * 1.15), 0.14), 0.72, 1.38);
        const baseScale = clamp(densityRef * sizeEdgeFactor * sizeDensityFactor, 0.50, 2.25);

        for (let p = 0; p < k && out < maxCap; p++) {
          const jx = (rng() - 0.5) * jitterSpan;
          const jy = (rng() - 0.5) * jitterSpan;
          const px = x + 0.5 + jx;
          const py = y + 0.5 + jy;

          // Normalized portrait space: y = +1 top, -1 bottom; x = -aspect left, +aspect right
          const tx = (px - halfW) * invW;
          const ty = -(py - halfH) * invH;

          const p2 = out * 2;
          const p3 = out * 3;
          targetXY[p2] = tx;
          targetXY[p2 + 1] = ty;

          // Scatter smoothly across 3D disk/cloud for formation animation
          const angle = rng() * Math.PI * 2;
          const radius = 0.85 + Math.pow(rng(), 0.7) * 2.15;
          startXYZ[p3] = tx * 0.35 + Math.cos(angle) * radius * Math.max(1, aspect * 0.85);
          startXYZ[p3 + 1] = ty * 0.35 + Math.sin(angle) * radius;
          startXYZ[p3 + 2] = (rng() - 0.5) * 1.8;

          colors[p3] = rgb[0];
          colors[p3 + 1] = rgb[1];
          colors[p3 + 2] = rgb[2];

          const microVar = 0.86 + rng() * 0.28;
          sizes[out] = baseScale * microVar;
          // Use tone gently boosted by edge strength for dark bg so eyes/lips stay defined
          const glyphTone = lightBg ? l : clamp(l * 0.92 + e * 0.12, 0, 1);
          glyphIndices[out] = pickGlyphIndex(glyphTone, glyphCount, lightBg, rng());

          // Radial + edge-first staggered timing so eyes/center lock crisply
          const distFromCenter = Math.min(1, Math.hypot(tx / Math.max(0.5, aspect), ty) * 0.72);
          delays[out] = clamp(distFromCenter * 0.55 + (1 - e) * 0.16 + rng() * 0.28, 0, 1);
          seeds[out] = rng();
          details[out] = e;
          out++;
        }
      }
    }

    // If rounding slightly overshot desiredCount, keep exact tight count via random swap-shuffle trim
    const finalCount = Math.min(out, desiredCount);
    if (out > desiredCount) {
      for (let i = out - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        if (i === j) continue;
        // Swap only if needed to preserve unbiased spatial distribution when trimming
        const i2 = i * 2;
        const j2 = j * 2;
        const i3 = i * 3;
        const j3 = j * 3;

        let t = targetXY[i2]; targetXY[i2] = targetXY[j2]; targetXY[j2] = t;
        t = targetXY[i2 + 1]; targetXY[i2 + 1] = targetXY[j2 + 1]; targetXY[j2 + 1] = t;

        t = startXYZ[i3]; startXYZ[i3] = startXYZ[j3]; startXYZ[j3] = t;
        t = startXYZ[i3 + 1]; startXYZ[i3 + 1] = startXYZ[j3 + 1]; startXYZ[j3 + 1] = t;
        t = startXYZ[i3 + 2]; startXYZ[i3 + 2] = startXYZ[j3 + 2]; startXYZ[j3 + 2] = t;

        let c = colors[i3]; colors[i3] = colors[j3]; colors[j3] = c;
        c = colors[i3 + 1]; colors[i3 + 1] = colors[j3 + 1]; colors[j3 + 1] = c;
        c = colors[i3 + 2]; colors[i3 + 2] = colors[j3 + 2]; colors[j3 + 2] = c;

        t = sizes[i]; sizes[i] = sizes[j]; sizes[j] = t;
        t = glyphIndices[i]; glyphIndices[i] = glyphIndices[j]; glyphIndices[j] = t;
        t = delays[i]; delays[i] = delays[j]; delays[j] = t;
        t = seeds[i]; seeds[i] = seeds[j]; seeds[j] = t;
        t = details[i]; details[i] = details[j]; details[j] = t;
      }
    }

    return {
      count: finalCount,
      aspect,
      targetXY: targetXY.subarray(0, finalCount * 2),
      startXYZ: startXYZ.subarray(0, finalCount * 3),
      colors: colors.subarray(0, finalCount * 3),
      sizes: sizes.subarray(0, finalCount),
      glyphIndices: glyphIndices.subarray(0, finalCount),
      delays: delays.subarray(0, finalCount),
      seeds: seeds.subarray(0, finalCount),
      details: details.subarray(0, finalCount),
    };
  }

  /**
   * Subdivide a pointer swipe segment so fast swipes never leave gaps.
   * Returns an array of interpolated points excluding the start point.
   */
  function interpolateSwipeSegment(prevX, prevY, currX, currY, maxStep, maxSteps) {
    const dx = currX - prevX;
    const dy = currY - prevY;
    const dist = Math.hypot(dx, dy);
    const stepCap = Math.max(0.01, maxStep || 0.05);
    const limit = Math.max(1, maxSteps || 14);
    if (dist <= stepCap) {
      return [{ x: currX, y: currY }];
    }
    const steps = Math.min(limit, Math.ceil(dist / stepCap));
    const pts = [];
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      pts.push({
        x: prevX + dx * t,
        y: prevY + dy * t,
      });
    }
    return pts;
  }

  /**
   * Closed-form overdamped sand-touch displacement envelope (no spring bounce, no snap).
   * Mirrors the GPU vertex shader math so unit tests can assert exact smooth return.
   */
  function sandTouchEnvelope(age, delay, returnSpeed, weight) {
    const tau = age - (delay || 0);
    if (tau <= 0) return 0;
    const rSpeed = Math.max(0.25, returnSpeed || 1.0);
    const w = clamp(weight || 1.0, 0.5, 1.8);
    // Smooth coast out then gentle monotonic exponential drift back home
    const launch = 1 - Math.exp(-tau * 10.5);
    const settle = Math.exp(-tau * rSpeed * (0.85 + 0.35 / w));
    const env = launch * settle;
    return env < 0.0005 ? 0 : env;
  }

  /**
   * Build morph starting positions & colors from a previous portrait so changing
   * images flows smoothly from the old artwork into the new one.
   */
  function buildMorphStartArrays(prevParticles, newCount, seed) {
    const outPos = new Float32Array(newCount * 3);
    const outColors = new Uint8Array(newCount * 3);
    if (!prevParticles || prevParticles.count <= 0 || newCount <= 0) {
      return { startXYZ: outPos, startColors: outColors, hasMorph: false };
    }
    const prevN = prevParticles.count;
    const rng = createRng(seed || 9001);
    const stride = prevN > 1 ? Math.max(1, Math.floor(prevN * 0.6180339)) : 1;
    let cursor = Math.floor(rng() * prevN);

    for (let i = 0; i < newCount; i++) {
      const srcIdx = (cursor + i * stride) % prevN;
      const s2 = srcIdx * 2;
      const s3 = srcIdx * 3;
      const d3 = i * 3;
      outPos[d3] = prevParticles.targetXY[s2];
      outPos[d3 + 1] = prevParticles.targetXY[s2 + 1];
      outPos[d3 + 2] = (rng() - 0.5) * 0.25;
      outColors[d3] = prevParticles.colors[s3];
      outColors[d3 + 1] = prevParticles.colors[s3 + 1];
      outColors[d3 + 2] = prevParticles.colors[s3 + 2];
    }
    return { startXYZ: outPos, startColors: outColors, hasMorph: true };
  }

  /**
   * Pure decision helper for automatic performance downgrade when FPS stays low.
   */
  function computeQualityAction(avgFps, currentDpr, currentCount, isSoftwareGl) {
    if (isSoftwareGl || avgFps >= 28 || avgFps <= 0) {
      return { action: 'none' };
    }
    if (currentDpr > 1.05) {
      return { action: 'lower-dpr', nextDpr: Math.max(1.0, +(currentDpr - 0.5).toFixed(2)) };
    }
    if (currentCount > 14000) {
      return { action: 'lower-particles', nextCount: Math.max(12000, Math.round((currentCount * 0.75) / 1000) * 1000) };
    }
    return { action: 'none' };
  }

  /**
   * Compute safe tile grid for high-resolution offscreen export
   * when requested output exceeds GPU MAX_TEXTURE_SIZE / MAX_RENDERBUFFER_SIZE.
   */
  function computeTilePlan(outWidth, outHeight, maxTileSize) {
    const w = Math.max(1, Math.round(outWidth));
    const h = Math.max(1, Math.round(outHeight));
    const cap = Math.max(64, Math.floor(maxTileSize || 2048));
    const tiles = [];

    for (let y = 0; y < h; y += cap) {
      const th = Math.min(cap, h - y);
      for (let x = 0; x < w; x += cap) {
        const tw = Math.min(cap, w - x);
        tiles.push({ x, y, width: tw, height: th });
      }
    }
    return {
      totalWidth: w,
      totalHeight: h,
      maxTileSize: cap,
      tiles,
    };
  }

  function estimateSvgBytes(particleCount) {
    // Average <text x="..." y="..." font-size="..." fill="#rrggbb">X</text> is ~70 bytes
    return Math.max(512, Math.round((particleCount || 0) * 72 + 420));
  }

  function formatBytes(bytes) {
    if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB';
    return bytes + ' B';
  }

  function escapeXml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  /**
   * Build crisp standalone SVG document representing the still particle portrait.
   */
  function buildSvgDocument(particles, glyphChars, options) {
    const opts = options || {};
    const count = particles ? particles.count : 0;
    const aspect = particles ? particles.aspect : 0.75;
    const width = Math.max(100, Math.round(opts.width || 1600));
    const height = Math.max(100, Math.round(width / Math.max(0.05, aspect)));
    const charSize = opts.charSize || 1.0;
    const bgMode = opts.bgMode || 'black';
    const bgHex = bgMode === 'white'
      ? '#ffffff'
      : bgMode === 'custom'
        ? (opts.customBgHex || '#151921')
        : '#000000';

    const basePx = (height / 145) * charSize;
    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width + ' ' + height + '" width="' + width + '" height="' + height + '">',
    ];

    if (bgMode !== 'transparent') {
      lines.push('  <rect width="100%" height="100%" fill="' + escapeXml(bgHex) + '"/>');
    }

    lines.push('  <g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-weight="600" text-anchor="middle" dominant-baseline="central">');

    const { targetXY, colors, sizes, glyphIndices } = particles;
    const halfW = width * 0.5;
    const halfH = height * 0.5;
    const scaleX = width / (2 * aspect);
    const scaleY = height / 2;

    for (let i = 0; i < count; i++) {
      const i2 = i * 2;
      const i3 = i * 3;
      const sx = (halfW + targetXY[i2] * scaleX).toFixed(1);
      const sy = (halfH - targetXY[i2 + 1] * scaleY).toFixed(1);
      const fs = Math.max(1.5, sizes[i] * basePx).toFixed(1);
      const hex = rgbToHex(colors[i3], colors[i3 + 1], colors[i3 + 2]);
      const gIdx = clamp(Math.round(glyphIndices[i]), 0, Math.max(0, glyphChars.length - 1));
      const ch = escapeXml(glyphChars[gIdx] || '0');
      lines.push('    <text x="' + sx + '" y="' + sy + '" font-size="' + fs + '" fill="' + hex + '">' + ch + '</text>');
    }

    lines.push('  </g>');
    lines.push('</svg>');
    return lines.join('\n');
  }

  return {
    CHARSETS,
    MOTION_PRESETS,
    clamp,
    createRng,
    parseHexColor,
    rgbToHex,
    isLightColor,
    isLightBackground,
    resolveBackgroundRgb,
    getActiveCharset,
    validateFileType,
    computeAnalysisSize,
    adjustTone,
    computeLuminance,
    computeSobelEdges,
    detectBackgroundColor,
    computeBackgroundMask,
    applyColorMode,
    rankGlyphsByCoverage,
    pickGlyphIndex,
    generateParticles,
    interpolateSwipeSegment,
    sandTouchEnvelope,
    buildMorphStartArrays,
    computeQualityAction,
    computeTilePlan,
    estimateSvgBytes,
    formatBytes,
    escapeXml,
    buildSvgDocument,
  };
});
