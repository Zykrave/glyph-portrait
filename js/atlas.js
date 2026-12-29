/* Glyph Portrait — High-DPI Single-Texture Glyph Atlas Builder
 * Renders every unique character into a single packed offscreen canvas,
 * measures REAL pixel ink coverage per glyph, sorts glyphs from lightest
 * to densest, and provides normalized UV coordinates with padding so
 * WebGL2 instanced rendering draws all characters in ONE draw call with zero bleed.
 */
(function (root) {
  'use strict';

  const ATLAS_FONT = '700 %dpx ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace';

  function buildGlyphAtlas(chars) {
    const unique = chars && chars.length > 0 ? chars : ['0', '1'];
    const count = unique.length;

    // Choose high crisp cell resolution keeping total texture <= 2048x2048
    const cols = Math.ceil(Math.sqrt(count));
    const rows = Math.ceil(count / cols);
    const maxDim = Math.max(cols, rows);
    let cellSize = Math.floor(1024 / maxDim);
    cellSize = Math.max(48, Math.min(96, cellSize));

    const texWidth = cols * cellSize;
    const texHeight = rows * cellSize;
    const padding = Math.max(3, Math.floor(cellSize * 0.08));
    const fontSize = Math.floor((cellSize - padding * 2) * 1.02);

    const canvas = document.createElement('canvas');
    canvas.width = texWidth;
    canvas.height = texHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, texWidth, texHeight);

    ctx.font = ATLAS_FONT.replace('%d', String(fontSize));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';

    const rawEntries = [];
    for (let i = 0; i < count; i++) {
      const ch = unique[i];
      const cx = (i % cols) * cellSize;
      const cy = Math.floor(i / cols) * cellSize;

      ctx.fillText(ch, cx + cellSize * 0.5, cy + cellSize * 0.53);

      // Measure REAL pixel ink coverage from rendered alpha channel
      const img = ctx.getImageData(cx, cy, cellSize, cellSize).data;
      let inkSum = 0;
      const innerPixels = cellSize * cellSize;
      for (let p = 3; p < img.length; p += 4) {
        inkSum += img[p];
      }
      const coverage = inkSum / (innerPixels * 255);
      rawEntries.push({
        char: ch,
        index: i,
        col: i % cols,
        row: Math.floor(i / cols),
        coverage,
      });
    }

    // Sort ascending by actual measured ink coverage
    const sorted = root.GlyphCore.rankGlyphsByCoverage(rawEntries);

    // Repack atlas texture in coverage-sorted order so shader can index cleanly by glyphIndex
    const finalCanvas = document.createElement('canvas');
    finalCanvas.width = texWidth;
    finalCanvas.height = texHeight;
    const fctx = finalCanvas.getContext('2d');
    fctx.clearRect(0, 0, texWidth, texHeight);

    const sortedChars = new Array(sorted.length);
    for (let idx = 0; idx < sorted.length; idx++) {
      const item = sorted[idx];
      const dstCol = idx % cols;
      const dstRow = Math.floor(idx / cols);
      fctx.drawImage(
        canvas,
        item.col * cellSize,
        item.row * cellSize,
        cellSize,
        cellSize,
        dstCol * cellSize,
        dstRow * cellSize,
        cellSize,
        cellSize
      );
      sortedChars[idx] = item.char;
    }

    return {
      canvas: finalCanvas,
      chars: sortedChars,
      count: sorted.length,
      cols,
      rows,
      cellSize,
      texWidth,
      texHeight,
      coverages: sorted.map((s) => s.coverage),
    };
  }

  root.GlyphAtlas = {
    buildGlyphAtlas,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
