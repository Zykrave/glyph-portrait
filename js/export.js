/* Glyph Portrait — Local Export Pipelines
 * - High-res PNG export at 2× and 4× (tiled offscreen WebGL2 render)
 * - Vector SVG export for still version
 * - WebM formation recording via MediaRecorder where supported
 */
(function (root) {
  'use strict';

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function exportPng(renderer, scale) {
    return new Promise((resolve, reject) => {
      try {
        const result = renderer.renderTiledExport(scale);
        result.canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error('Could not encode PNG image.'));
              return;
            }
            const name = 'glyph-portrait-' + scale + 'x-' + result.width + 'x' + result.height + '.png';
            triggerDownload(blob, name);
            resolve(result);
          },
          'image/png'
        );
      } catch (err) {
        reject(err);
      }
    });
  }

  function exportSvg(particles, glyphChars, options) {
    const svg = root.GlyphCore.buildSvgDocument(particles, glyphChars, options);
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    triggerDownload(blob, 'glyph-portrait.svg');
    return blob.size;
  }

  function pickWebmMimeType() {
    if (typeof MediaRecorder === 'undefined') return null;
    const candidates = [
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    for (const mime of candidates) {
      if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    }
    return null;
  }

  function supportsWebm(canvas) {
    return Boolean(
      canvas &&
      typeof canvas.captureStream === 'function' &&
      pickWebmMimeType()
    );
  }

  function recordFormationWebm(canvas, renderer, options) {
    const opts = options || {};
    const durationMs = opts.durationMs || 3200;
    const mimeType = pickWebmMimeType();

    if (!supportsWebm(canvas) || !mimeType) {
      return Promise.reject(new Error('WebM recording is not supported in this browser.'));
    }

    return new Promise((resolve, reject) => {
      let stream;
      let recorder;
      const chunks = [];

      try {
        stream = canvas.captureStream(30);
        recorder = new MediaRecorder(stream, {
          mimeType,
          videoBitsPerSecond: 6000000,
        });
      } catch (err) {
        reject(err);
        return;
      }

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunks.push(ev.data);
        }
      };

      recorder.onerror = (ev) => {
        stream.getTracks().forEach((t) => t.stop());
        reject((ev && ev.error) || new Error('Recording failed.'));
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (chunks.length === 0) {
          reject(new Error('No video frames were captured.'));
          return;
        }
        const blob = new Blob(chunks, { type: mimeType });
        triggerDownload(blob, 'glyph-portrait-formation.webm');
        resolve(blob.size);
      };

      recorder.start();
      if (opts.triggerReplay) {
        renderer.replay();
      }

      setTimeout(() => {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
      }, durationMs);
    });
  }

  root.GlyphExport = {
    exportPng,
    exportSvg,
    supportsWebm,
    recordFormationWebm,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
