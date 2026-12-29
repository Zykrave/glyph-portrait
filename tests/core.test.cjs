'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Evaluate js/core.js in global context just like a plain <script> tag
const coreSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'core.js'), 'utf8');
vm.runInThisContext(coreSrc, { filename: 'js/core.js' });
const Core = globalThis.GlyphCore;

test('validateFileType accepts JPG, PNG, WebP and rejects others', () => {
  assert.equal(Core.validateFileType({ name: 'a.jpg', type: 'image/jpeg' }).ok, true);
  assert.equal(Core.validateFileType({ name: 'b.PNG', type: '' }).ok, true);
  assert.equal(Core.validateFileType({ name: 'c.webp', type: 'image/webp' }).ok, true);
  assert.equal(Core.validateFileType({ name: 'notes.txt', type: 'text/plain' }).ok, false);
  assert.equal(Core.validateFileType({ name: 'anim.gif', type: 'image/gif' }).ok, false);
});

test('computeAnalysisSize preserves aspect ratio and warns on extreme dimensions', () => {
  const large = Core.computeAnalysisSize(6000, 3000, 600);
  assert.equal(large.width, 600);
  assert.equal(large.height, 300);
  assert.equal(large.downscaled, true);
  assert.ok(large.warning);

  const tiny = Core.computeAnalysisSize(16, 12, 600);
  assert.equal(tiny.width, 16);
  assert.equal(tiny.height, 12);
  assert.equal(tiny.downscaled, false);
  assert.ok(tiny.warning);
});

test('getActiveCharset handles presets and deduplicates custom text', () => {
  const bin = Core.getActiveCharset('binary');
  assert.deepEqual(bin, ['0', '1']);

  const custom = Core.getActiveCharset('custom', 'AA BB 121');
  assert.deepEqual(custom, ['A', 'B', '1', '2']);

  const emptyCustom = Core.getActiveCharset('custom', '   ');
  assert.ok(emptyCustom.length > 10);
});

test('rankGlyphsByCoverage sorts ascending and pickGlyphIndex reverses for light background', () => {
  const sorted = Core.rankGlyphsByCoverage([
    { char: 'W', index: 0, coverage: 0.72 },
    { char: 'i', index: 1, coverage: 0.14 },
    { char: 'o', index: 2, coverage: 0.42 },
  ]);
  assert.deepEqual(sorted.map((g) => g.char), ['i', 'o', 'W']);

  // Dark background: bright tone -> high coverage glyph index
  assert.equal(Core.pickGlyphIndex(1.0, 10, false, 0.5), 9);
  assert.equal(Core.pickGlyphIndex(0.0, 10, false, 0.5), 0);

  // Light background: dark tone -> high coverage glyph index
  assert.equal(Core.pickGlyphIndex(0.0, 10, true, 0.5), 9);
  assert.equal(Core.pickGlyphIndex(1.0, 10, true, 0.5), 0);
});

test('computeSobelEdges detects vertical edge sharply and stays near zero on flat image', () => {
  const w = 16;
  const h = 16;
  const flat = new Float32Array(w * h).fill(0.5);
  const flatEdges = Core.computeSobelEdges(flat, w, h);
  assert.equal(Math.max(...flatEdges), 0);

  const step = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      step[y * w + x] = x < 8 ? 0.0 : 1.0;
    }
  }
  const stepEdges = Core.computeSobelEdges(step, w, h);
  assert.ok(stepEdges[8 * w + 8] > 0.8);
  assert.ok(stepEdges[8 * w + 2] < 0.05);
});

test('computeBackgroundMask removes border-connected plain background while preserving interior subject', () => {
  const w = 12;
  const h = 12;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const isRing = x >= 3 && x <= 8 && y >= 3 && y <= 8;
      const isHole = x >= 5 && x <= 6 && y >= 5 && y <= 6;
      if (isRing && !isHole) {
        rgba[o] = 200; rgba[o + 1] = 80; rgba[o + 2] = 60; rgba[o + 3] = 255;
      } else {
        // White backdrop + enclosed white center highlight
        rgba[o] = 250; rgba[o + 1] = 250; rgba[o + 2] = 250; rgba[o + 3] = 255;
      }
    }
  }
  const mask = Core.computeBackgroundMask(rgba, w, h, 20);
  // Corner removed
  assert.equal(mask[0], 0);
  // Subject preserved
  assert.equal(mask[4 * w + 4], 1);
  // Enclosed highlight matching bg color preserved because not connected to border
  assert.equal(mask[5 * w + 5], 1);
});

test('generateParticles skips transparent pixels and respects aspect ratio and color modes', () => {
  const w = 20;
  const h = 10;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (x >= 10) {
        // Right half completely transparent
        rgba[o + 3] = 0;
      } else {
        rgba[o] = 220; rgba[o + 1] = 140; rgba[o + 2] = 90; rgba[o + 3] = 255;
      }
    }
  }
  const p = Core.generateParticles({
    rgba,
    width: w,
    height: h,
    targetCount: 400,
    edgeStrength: 50,
    colorMode: 'original',
    bgMode: 'black',
    glyphCount: 16,
    seed: 42,
  });

  assert.equal(p.aspect, 2);
  assert.ok(p.count > 200 && p.count <= 400);

  // Every particle must stay on the opaque left half (targetX near [-2, 0.2])
  for (let i = 0; i < p.count; i++) {
    assert.ok(p.targetXY[i * 2] < 0.35, 'particle leaked into transparent region');
  }
});

test('generateParticles reverses glyph indices between dark and light backgrounds', () => {
  const w = 8;
  const h = 8;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 230; rgba[i * 4 + 1] = 230; rgba[i * 4 + 2] = 230; rgba[i * 4 + 3] = 255;
  }
  const onDark = Core.generateParticles({
    rgba, width: w, height: h, targetCount: 120, bgMode: 'black', glyphCount: 10, seed: 7, contrast: 0,
  });
  const onLight = Core.generateParticles({
    rgba, width: w, height: h, targetCount: 120, bgMode: 'white', glyphCount: 10, seed: 7, contrast: 0,
  });

  // Bright pixels on dark bg -> high-coverage glyphs near 9
  const avgDark = onDark.glyphIndices.reduce((a, b) => a + b, 0) / onDark.count;
  assert.ok(avgDark > 6.5, 'expected dense glyphs for bright pixels on dark background');

  // Same bright pixels on light bg -> low-coverage glyphs near 0..2
  const avgLight = onLight.glyphIndices.reduce((a, b) => a + b, 0) / onLight.count;
  assert.ok(avgLight < 2.5, 'expected light glyphs for bright pixels on light background');
});

test('computeTilePlan splits large exports into bounded tiles covering exact dimensions', () => {
  const plan = Core.computeTilePlan(5000, 3000, 2048);
  assert.equal(plan.tiles.length, 6);
  let area = 0;
  for (const t of plan.tiles) {
    assert.ok(t.width <= 2048 && t.height <= 2048);
    area += t.width * t.height;
  }
  assert.equal(area, 5000 * 3000);
});

test('buildSvgDocument produces valid escaped SVG with transparent option', () => {
  const particles = {
    count: 2,
    aspect: 1,
    targetXY: new Float32Array([0, 0, 0.5, -0.5]),
    colors: new Uint8Array([255, 0, 0, 0, 255, 0]),
    sizes: new Float32Array([1, 1.2]),
    glyphIndices: new Float32Array([0, 1]),
  };
  const svgSolid = Core.buildSvgDocument(particles, ['<', 'A'], { width: 400, bgMode: 'black' });
  assert.ok(svgSolid.includes('<rect '));
  assert.ok(svgSolid.includes('&lt;'));
  assert.ok(svgSolid.includes('#ff0000'));

  const svgClear = Core.buildSvgDocument(particles, ['<', 'A'], { width: 400, bgMode: 'transparent' });
  assert.ok(!svgClear.includes('<rect '));
});

test('MOTION_PRESETS defines Calm, Breeze, Sandstorm, and Still with calm active defaults', () => {
  assert.deepEqual(Object.keys(Core.MOTION_PRESETS), ['calm', 'breeze', 'sandstorm', 'still']);
  assert.equal(Core.MOTION_PRESETS.calm.still, false);
  assert.equal(Core.MOTION_PRESETS.still.still, true);
  assert.equal(Core.MOTION_PRESETS.still.windStrength, 0);
  assert.ok(Core.MOTION_PRESETS.calm.windStrength < Core.MOTION_PRESETS.breeze.windStrength);
  assert.ok(Core.MOTION_PRESETS.breeze.windStrength < Core.MOTION_PRESETS.sandstorm.windStrength);
});

test('generateParticles outputs normalized detail mask matching Sobel edge intensity', () => {
  const w = 16;
  const h = 16;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const v = x < 8 ? 30 : 230;
      rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255;
    }
  }
  const p = Core.generateParticles({ rgba, width: w, height: h, targetCount: 200, bgMode: 'black', seed: 11 });
  assert.equal(p.details.length, p.count);
  assert.ok(p.details.some((d) => d > 0.7), 'expected high detail values along sharp step edge');
  assert.ok(p.details.some((d) => d < 0.05), 'expected low detail values on flat area');
});

test('interpolateSwipeSegment fills gaps evenly on fast swipes', () => {
  const shortPts = Core.interpolateSwipeSegment(0, 0, 0.02, 0, 0.05, 12);
  assert.equal(shortPts.length, 1);

  const fastPts = Core.interpolateSwipeSegment(0, 0, 0.5, 0, 0.05, 12);
  assert.equal(fastPts.length, 10);
  assert.ok(Math.abs(fastPts[fastPts.length - 1].x - 0.5) < 1e-6);
  for (let i = 1; i < fastPts.length; i++) {
    assert.ok(fastPts[i].x - fastPts[i - 1].x <= 0.051);
  }
});

test('sandTouchEnvelope coasts smoothly and returns monotonically to exact zero with zero bounce', () => {
  assert.equal(Core.sandTouchEnvelope(0.05, 0.1, 1.0, 1.0), 0);

  let peak = -1;
  let peakIdx = 0;
  const samples = [];
  for (let i = 0; i <= 120; i++) {
    const t = i * 0.05;
    const v = Core.sandTouchEnvelope(t, 0, 1.0, 1.0);
    assert.ok(v >= 0, 'envelope must never oscillate negative (no spring bounce)');
    samples.push(v);
    if (v > peak) {
      peak = v;
      peakIdx = i;
    }
  }
  assert.ok(peak > 0.5 && peak < 1.0);
  // After peak, must decay strictly monotonically toward zero
  for (let i = peakIdx + 1; i < samples.length; i++) {
    assert.ok(samples[i] <= samples[i - 1] + 1e-9, 'envelope bounced back up after peak');
  }
  assert.equal(Core.sandTouchEnvelope(12.0, 0, 1.0, 1.0), 0, 'must converge strictly to exact 0');
});

test('buildMorphStartArrays maps old portrait positions and colors onto new particle count', () => {
  const prev = {
    count: 3,
    targetXY: new Float32Array([-0.5, 0.2, 0.3, -0.4, 0.1, 0.8]),
    colors: new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255]),
  };
  const morph = Core.buildMorphStartArrays(prev, 6, 42);
  assert.equal(morph.hasMorph, true);
  assert.equal(morph.startXYZ.length, 18);
  assert.equal(morph.startColors.length, 18);
  // Every start color should match one of the previous RGB triplets
  const valid = new Set(['255,0,0', '0,255,0', '0,0,255']);
  for (let i = 0; i < 6; i++) {
    const key = morph.startColors[i * 3] + ',' + morph.startColors[i * 3 + 1] + ',' + morph.startColors[i * 3 + 2];
    assert.ok(valid.has(key));
  }
});

test('computeQualityAction steps down DPR first, then particles, and ignores software WebGL', () => {
  assert.equal(Core.computeQualityAction(20, 2.0, 40000, true).action, 'none');
  assert.equal(Core.computeQualityAction(55, 2.0, 40000, false).action, 'none');
  const dprStep = Core.computeQualityAction(20, 2.0, 40000, false);
  assert.equal(dprStep.action, 'lower-dpr');
  assert.equal(dprStep.nextDpr, 1.5);
  const countStep = Core.computeQualityAction(20, 1.0, 40000, false);
  assert.equal(countStep.action, 'lower-particles');
  assert.ok(countStep.nextCount < 40000);
});
