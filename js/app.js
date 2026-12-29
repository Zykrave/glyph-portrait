/* Glyph Portrait — Main Application Controller
 * Plain JavaScript, zero frameworks, zero external dependencies.
 * Processes all images locally in the browser and never uploads anything.
 */
(function (root) {
  'use strict';

  const Core = root.GlyphCore;
  const Atlas = root.GlyphAtlas;
  const Renderer = root.GlyphRenderer;
  const Export = root.GlyphExport;

  const isMobileViewport = () => window.matchMedia('(max-width: 768px)').matches;

  function makeDefaults() {
    const calm = Core.MOTION_PRESETS.calm;
    return {
      particleCount: isMobileViewport() ? 18000 : 40000,
      charSize: 1.0,
      charset: 'mixed',
      customChars: 'PORTRAIT0123456789',
      edgeStrength: 65,
      contrast: 10,
      brightness: 0,
      bgRemoveTolerance: 0,
      colorMode: 'original',
      customColorHex: '#e8d2a6',
      bgMode: 'black',
      customBgHex: '#151921',
      motionPreset: 'calm',
      windStrength: calm.windStrength,
      windSpeed: calm.windSpeed,
      windDirection: calm.windDirection,
      touchRadius: calm.touchRadius,
      scatterStrength: calm.scatterStrength,
      returnSpeed: calm.returnSpeed,
      still: false,
    };
  }

  const state = makeDefaults();
  let renderer = null;
  let currentAtlas = null;
  let currentParticles = null;
  let sourceImage = null; // { rgba, width, height, origW, origH, label }
  let rebuildTimer = 0;
  let noticeTimer = 0;
  let hintDismissed = false;
  let isRecording = false;
  let lastLightBg = Core.isLightBackground(state.bgMode, state.customBgHex);

  // DOM refs
  const el = {
    app: document.getElementById('app'),
    stage: document.getElementById('stage'),
    backdrop: document.getElementById('canvas-backdrop'),
    canvas: document.getElementById('gl-canvas'),
    metricParticles: document.getElementById('metric-particles'),
    metricFps: document.getElementById('metric-fps'),
    btnReplay: document.getElementById('btn-replay'),
    btnStill: document.getElementById('btn-still'),
    btnTogglePanel: document.getElementById('btn-toggle-panel'),
    btnClosePanel: document.getElementById('btn-close-panel'),
    sheetHandle: document.getElementById('sheet-handle'),
    panel: document.getElementById('control-panel'),
    stageHint: document.getElementById('stage-hint'),
    dropOverlay: document.getElementById('drop-overlay'),
    noticeBanner: document.getElementById('notice-banner'),
    noticeText: document.getElementById('notice-text'),
    noticeClose: document.getElementById('notice-close'),
    fallback: document.getElementById('webgl-fallback'),
    fallbackTitle: document.getElementById('fallback-title'),
    fallbackBody: document.getElementById('fallback-body'),
    fallbackRetry: document.getElementById('fallback-retry'),
    fileInput: document.getElementById('file-input'),
    btnSample: document.getElementById('btn-sample'),
    imageMeta: document.getElementById('image-meta'),
    sliderCount: document.getElementById('slider-count'),
    outCount: document.getElementById('out-count'),
    sliderSize: document.getElementById('slider-size'),
    outSize: document.getElementById('out-size'),
    customCharsetWrap: document.getElementById('custom-charset-wrap'),
    inputCustomChars: document.getElementById('input-custom-chars'),
    sliderEdge: document.getElementById('slider-edge'),
    outEdge: document.getElementById('out-edge'),
    sliderContrast: document.getElementById('slider-contrast'),
    outContrast: document.getElementById('out-contrast'),
    sliderBrightness: document.getElementById('slider-brightness'),
    outBrightness: document.getElementById('out-brightness'),
    sliderBgRemove: document.getElementById('slider-bg-remove'),
    outBgRemove: document.getElementById('out-bg-remove'),
    customColorWrap: document.getElementById('custom-color-wrap'),
    inputCustomColor: document.getElementById('input-custom-color'),
    outCustomColor: document.getElementById('out-custom-color'),
    customBgWrap: document.getElementById('custom-bg-wrap'),
    inputCustomBg: document.getElementById('input-custom-bg'),
    outCustomBg: document.getElementById('out-custom-bg'),
    motionPresetLabel: document.getElementById('motion-preset-label'),
    sliderWindStrength: document.getElementById('slider-wind-strength'),
    outWindStrength: document.getElementById('out-wind-strength'),
    sliderWindSpeed: document.getElementById('slider-wind-speed'),
    outWindSpeed: document.getElementById('out-wind-speed'),
    sliderWindDir: document.getElementById('slider-wind-dir'),
    outWindDir: document.getElementById('out-wind-dir'),
    sliderTouchRadius: document.getElementById('slider-touch-radius'),
    outTouchRadius: document.getElementById('out-touch-radius'),
    sliderScatterStrength: document.getElementById('slider-scatter-strength'),
    outScatterStrength: document.getElementById('out-scatter-strength'),
    sliderReturnSpeed: document.getElementById('slider-return-speed'),
    outReturnSpeed: document.getElementById('out-return-speed'),
    btnScatter: document.getElementById('btn-scatter'),
    btnResetMotion: document.getElementById('btn-reset-motion'),
    btnExportPng2: document.getElementById('btn-export-png2'),
    btnExportPng4: document.getElementById('btn-export-png4'),
    btnExportSvg: document.getElementById('btn-export-svg'),
    btnExportWebm: document.getElementById('btn-export-webm'),
    exportStatus: document.getElementById('export-status'),
    webmNote: document.getElementById('webm-note'),
    btnReset: document.getElementById('btn-reset'),
    svgDialog: document.getElementById('svg-dialog'),
    svgDialogText: document.getElementById('svg-dialog-text'),
    svgCancel: document.getElementById('svg-cancel'),
    svgConfirm: document.getElementById('svg-confirm'),
  };

  function showNotice(msg, isInfo, durationMs) {
    if (!msg) return;
    clearTimeout(noticeTimer);
    el.noticeText.textContent = msg;
    el.noticeBanner.classList.toggle('is-info', Boolean(isInfo));
    el.noticeBanner.hidden = false;
    if (durationMs !== 0) {
      noticeTimer = setTimeout(() => {
        el.noticeBanner.hidden = true;
      }, durationMs || 4800);
    }
  }

  function hideNotice() {
    clearTimeout(noticeTimer);
    el.noticeBanner.hidden = true;
  }

  function setPanelOpen(open) {
    el.app.classList.toggle('panel-open', open);
    el.btnTogglePanel.setAttribute('aria-expanded', open ? 'true' : 'false');
    el.sheetHandle.setAttribute('aria-expanded', open ? 'true' : 'false');
    // Re-measure stage canvas after CSS drawer transition settles
    setTimeout(() => {
      if (renderer) renderer.resize();
    }, 240);
    if (renderer) renderer.resize();
  }

  function formatSigned(val) {
    return val > 0 ? '+' + val : String(val);
  }

  function syncUiFromState() {
    el.sliderCount.value = String(state.particleCount);
    el.outCount.textContent = state.particleCount.toLocaleString();

    el.sliderSize.value = String(state.charSize);
    el.outSize.textContent = state.charSize.toFixed(2) + '×';

    el.sliderEdge.value = String(state.edgeStrength);
    el.outEdge.textContent = state.edgeStrength + '%';

    el.sliderContrast.value = String(state.contrast);
    el.outContrast.textContent = formatSigned(state.contrast);

    el.sliderBrightness.value = String(state.brightness);
    el.outBrightness.textContent = formatSigned(state.brightness);

    el.sliderBgRemove.value = String(state.bgRemoveTolerance);
    el.outBgRemove.textContent = state.bgRemoveTolerance === 0 ? 'Off' : state.bgRemoveTolerance + '%';

    el.inputCustomChars.value = state.customChars;
    el.customCharsetWrap.hidden = state.charset !== 'custom';

    el.inputCustomColor.value = state.customColorHex;
    el.outCustomColor.textContent = state.customColorHex;
    el.customColorWrap.hidden = state.colorMode !== 'custom';

    el.inputCustomBg.value = state.customBgHex;
    el.outCustomBg.textContent = state.customBgHex;
    el.customBgWrap.hidden = state.bgMode !== 'custom';

    document.querySelectorAll('[data-charset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.charset === state.charset);
    });
    document.querySelectorAll('[data-color]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.color === state.colorMode);
    });
    document.querySelectorAll('[data-bg]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.bg === state.bgMode);
    });

    el.sliderWindStrength.value = String(state.windStrength);
    el.outWindStrength.textContent = state.windStrength + '%';

    el.sliderWindSpeed.value = String(state.windSpeed);
    el.outWindSpeed.textContent = state.windSpeed + '%';

    el.sliderWindDir.value = String(state.windDirection);
    el.outWindDir.textContent = state.windDirection + '°';

    el.sliderTouchRadius.value = String(state.touchRadius);
    el.outTouchRadius.textContent = state.touchRadius + '%';

    el.sliderScatterStrength.value = String(state.scatterStrength);
    el.outScatterStrength.textContent = state.scatterStrength + '%';

    el.sliderReturnSpeed.value = String(state.returnSpeed);
    el.outReturnSpeed.textContent = state.returnSpeed + '%';

    const presetNames = { calm: 'Calm', breeze: 'Breeze', sandstorm: 'Sandstorm', still: 'Still', custom: 'Custom' };
    el.motionPresetLabel.textContent = presetNames[state.motionPreset] || 'Custom';
    document.querySelectorAll('[data-motion-preset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.motionPreset === state.motionPreset);
    });

    el.btnStill.setAttribute('aria-pressed', state.still ? 'true' : 'false');
    el.stageHint.classList.toggle('is-hidden', hintDismissed || state.still);

    applyBackdropVisuals();
    syncMotionToRenderer();
  }

  function syncMotionToRenderer() {
    if (!renderer) return;
    renderer.setMotionConfig({
      windStrength: state.windStrength,
      windSpeed: state.windSpeed,
      windDirection: state.windDirection,
      touchRadius: state.touchRadius,
      scatterStrength: state.scatterStrength,
      returnSpeed: state.returnSpeed,
    });
  }

  function applyMotionPreset(presetKey) {
    const p = Core.MOTION_PRESETS[presetKey];
    if (!p) return;
    state.motionPreset = presetKey;
    state.windStrength = p.windStrength;
    state.windSpeed = p.windSpeed;
    state.windDirection = p.windDirection;
    state.touchRadius = p.touchRadius;
    state.scatterStrength = p.scatterStrength;
    state.returnSpeed = p.returnSpeed;
    state.still = p.still;
    if (renderer) renderer.setStillMode(state.still);
    document.body.dataset.state = state.still ? 'still' : 'active';
    syncUiFromState();
  }

  function applyBackdropVisuals() {
    el.backdrop.dataset.bgMode = state.bgMode;
    if (state.bgMode === 'custom') {
      el.backdrop.style.backgroundColor = state.customBgHex;
    } else {
      el.backdrop.style.backgroundColor = '';
    }
    const isLight = Core.isLightBackground(state.bgMode, state.customBgHex);
    el.stage.classList.toggle('light-backdrop', isLight);
    if (renderer) {
      renderer.setBackground(state.bgMode, state.customBgHex);
    }
  }

  function rebuildAtlas() {
    const chars = Core.getActiveCharset(state.charset, state.customChars);
    currentAtlas = Atlas.buildGlyphAtlas(chars);
    if (renderer) {
      renderer.uploadAtlas(currentAtlas);
    }
  }

  function rebuildParticles(mode) {
    if (!sourceImage || !currentAtlas || !renderer) return;
    currentParticles = Core.generateParticles({
      rgba: sourceImage.rgba,
      width: sourceImage.width,
      height: sourceImage.height,
      targetCount: state.particleCount,
      edgeStrength: state.edgeStrength,
      contrast: state.contrast,
      brightness: state.brightness,
      bgRemoveTolerance: state.bgRemoveTolerance,
      colorMode: state.colorMode,
      customColorHex: state.customColorHex,
      bgMode: state.bgMode,
      customBgHex: state.customBgHex,
      glyphCount: currentAtlas.count,
      seed: 1337,
    });

    const uploadMode = mode === true ? 'replay' : mode === 'morph' ? 'morph' : 'none';
    renderer.uploadParticles(currentParticles, uploadMode);
    el.metricParticles.textContent = currentParticles.count.toLocaleString() + ' particles';
    document.body.dataset.particles = String(currentParticles.count);
    document.body.dataset.state = state.still ? 'still' : 'active';
  }

  function scheduleRebuild(mode, delayMs) {
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => {
      rebuildParticles(mode);
    }, delayMs == null ? 110 : delayMs);
  }

  /**
   * Extract downscaled RGBA pixel data honoring aspect ratio and EXIF orientation.
   */
  function analyzeImageSource(drawable, origW, origH, label) {
    const maxEdge = isMobileViewport() ? 420 : 560;
    const sized = Core.computeAnalysisSize(origW, origH, maxEdge);
    if (sized.width < 1 || sized.height < 1) {
      showNotice(sized.warning || 'Could not read image dimensions.', false);
      return;
    }

    const off = document.createElement('canvas');
    off.width = sized.width;
    off.height = sized.height;
    const ctx = off.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, sized.width, sized.height);
    ctx.drawImage(drawable, 0, 0, sized.width, sized.height);

    const imgData = ctx.getImageData(0, 0, sized.width, sized.height);
    sourceImage = {
      rgba: imgData.data,
      width: sized.width,
      height: sized.height,
      origW,
      origH,
      label,
    };

    el.imageMeta.textContent = label + ' · ' + origW + '×' + origH;
    if (sized.warning) {
      showNotice(sized.warning, true, 5200);
    }

    const hasPrevious = Boolean(currentParticles && currentParticles.count > 0);
    rebuildParticles(hasPrevious ? 'morph' : 'replay');
  }

  function loadImageFromDataUrl(url, label) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        try {
          analyzeImageSource(img, img.naturalWidth || img.width, img.naturalHeight || img.height, label);
          resolve();
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => reject(new Error('Could not decode image. The file may be corrupted.'));
      img.src = url;
    });
  }

  async function loadImageFile(file) {
    const check = Core.validateFileType(file);
    if (!check.ok) {
      showNotice(check.error, false);
      return;
    }

    const label = file.name ? file.name.replace(/\.[^.]+$/, '').slice(0, 18) : 'Uploaded';

    // Respect EXIF orientation cleanly via createImageBitmap when available
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
        analyzeImageSource(bitmap, bitmap.width, bitmap.height, label);
        if (typeof bitmap.close === 'function') bitmap.close();
        hideNotice();
        return;
      } catch (_) {
        // Fall through to FileReader + HTMLImageElement fallback
      }
    }

    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Could not read the selected file.'));
        reader.readAsDataURL(file);
      });
      await loadImageFromDataUrl(dataUrl, label);
      hideNotice();
    } catch (err) {
      showNotice(err.message || 'Unable to load image.', false);
    }
  }

  function loadSamplePortrait() {
    if (!root.GlyphSamplePortrait) {
      showNotice('Sample artwork asset is unavailable.', false);
      return;
    }
    loadImageFromDataUrl(root.GlyphSamplePortrait, 'Sample artwork').catch((err) => {
      showNotice(err.message || 'Could not load sample artwork.', false);
    });
  }

  function setExportStatus(text) {
    el.exportStatus.textContent = text || '';
  }

  function runPngExport(scale) {
    if (!renderer || !currentParticles) return;
    setExportStatus('Rendering ' + scale + '×…');
    // Yield one micro-tick so status text paints before synchronous FBO tiling
    setTimeout(() => {
      Export.exportPng(renderer, scale)
        .then((res) => {
          const tileMsg = res.tileCount > 1 ? ' (' + res.tileCount + ' tiles)' : '';
          setExportStatus(res.width + '×' + res.height + tileMsg);
          setTimeout(() => setExportStatus(''), 3500);
        })
        .catch((err) => {
          setExportStatus('');
          showNotice(err.message || 'PNG export failed.', false);
        });
    }, 30);
  }

  function runSvgExportWithWarning() {
    if (!currentParticles || !currentAtlas) return;
    const estBytes = Core.estimateSvgBytes(currentParticles.count);
    const estLabel = Core.formatBytes(estBytes);
    const countLabel = currentParticles.count.toLocaleString();

    if (currentParticles.count > 12000) {
      el.svgDialogText.textContent =
        'This portrait contains ' +
        countLabel +
        ' individual text nodes. The SVG file will be approximately ' +
        estLabel +
        ' and may open slowly in some vector editors or browsers.';
      if (typeof el.svgDialog.showModal === 'function') {
        el.svgDialog.showModal();
        return;
      }
    }
    completeSvgExport();
  }

  function completeSvgExport() {
    if (!currentParticles || !currentAtlas) return;
    setExportStatus('Building SVG…');
    setTimeout(() => {
      try {
        const size = Export.exportSvg(currentParticles, currentAtlas.chars, {
          width: 1600,
          charSize: state.charSize,
          bgMode: state.bgMode,
          customBgHex: state.customBgHex,
        });
        setExportStatus(Core.formatBytes(size));
        setTimeout(() => setExportStatus(''), 3500);
      } catch (err) {
        setExportStatus('');
        showNotice(err.message || 'SVG export failed.', false);
      }
    }, 20);
  }

  function runWebmExport() {
    if (!renderer || isRecording) return;
    if (state.still) {
      state.still = false;
      renderer.setStillMode(false);
      syncUiFromState();
    }
    isRecording = true;
    el.btnExportWebm.disabled = true;
    el.btnExportWebm.classList.add('is-recording');
    el.btnExportWebm.textContent = 'Recording…';
    setExportStatus('Live 4s — swipe canvas');

    Export.recordFormationWebm(el.canvas, renderer, { durationMs: 4000, triggerReplay: false })
      .then((size) => {
        setExportStatus(Core.formatBytes(size));
        setTimeout(() => setExportStatus(''), 3500);
      })
      .catch((err) => {
        setExportStatus('');
        showNotice(err.message || 'WebM recording failed.', false);
      })
      .finally(() => {
        isRecording = false;
        el.btnExportWebm.disabled = false;
        el.btnExportWebm.classList.remove('is-recording');
        el.btnExportWebm.textContent = 'Record WebM';
      });
  }

  function bindEvents() {
    // Quick toolbar
    el.btnReplay.addEventListener('click', () => {
      state.still = false;
      syncUiFromState();
      if (renderer) renderer.replay();
    });

    el.btnStill.addEventListener('click', () => {
      state.still = !state.still;
      state.motionPreset = state.still ? 'still' : (state.windStrength === 0 ? 'custom' : 'calm');
      if (renderer) renderer.setStillMode(state.still);
      document.body.dataset.state = state.still ? 'still' : 'active';
      syncUiFromState();
    });

    el.btnTogglePanel.addEventListener('click', () => {
      setPanelOpen(!el.app.classList.contains('panel-open'));
    });

    el.btnClosePanel.addEventListener('click', () => setPanelOpen(false));
    el.sheetHandle.addEventListener('click', () => {
      setPanelOpen(!el.app.classList.contains('panel-open'));
    });

    el.noticeClose.addEventListener('click', hideNotice);
    el.fallbackRetry.addEventListener('click', () => window.location.reload());

    // Source image
    el.fileInput.addEventListener('change', (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (file) loadImageFile(file);
      ev.target.value = '';
    });

    el.btnSample.addEventListener('click', loadSamplePortrait);

    // Drag & Drop anywhere on window
    let dragDepth = 0;
    window.addEventListener('dragenter', (ev) => {
      if (ev.dataTransfer && Array.from(ev.dataTransfer.types).includes('Files')) {
        ev.preventDefault();
        dragDepth++;
        el.dropOverlay.hidden = false;
      }
    });
    window.addEventListener('dragover', (ev) => {
      if (ev.dataTransfer && Array.from(ev.dataTransfer.types).includes('Files')) {
        ev.preventDefault();
      }
    });
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) el.dropOverlay.hidden = true;
    });
    window.addEventListener('drop', (ev) => {
      dragDepth = 0;
      el.dropOverlay.hidden = true;
      const file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
      if (file) {
        ev.preventDefault();
        loadImageFile(file);
      }
    });

    // Clipboard Paste
    window.addEventListener('paste', (ev) => {
      const items = ev.clipboardData && ev.clipboardData.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          const blob = items[i].getAsFile();
          if (blob) {
            ev.preventDefault();
            loadImageFile(blob);
            return;
          }
        }
      }
    });

    // Multi-touch sand swipe, tap ripple, press-and-hold vortex swirl, and parallax
    const activePointers = new Map();

    const dismissHint = () => {
      if (!hintDismissed) {
        hintDismissed = true;
        el.stageHint.classList.add('is-hidden');
      }
    };

    const endPointer = (ev, allowRipple) => {
      const info = activePointers.get(ev.pointerId);
      if (info) {
        clearTimeout(info.holdTimer);
        if (allowRipple && !info.swirling && info.travelPx < 14 && (performance.now() - info.downTime) < 360) {
          if (renderer) renderer.triggerRipple(ev.clientX, ev.clientY, 1.0);
        }
        if (info.swirling && renderer) {
          renderer.releaseHold(ev.pointerId);
        }
        activePointers.delete(ev.pointerId);
      }
      if (activePointers.size === 0 && renderer) {
        renderer.clearParallax();
      }
    };

    el.canvas.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      dismissHint();
      if (typeof el.canvas.setPointerCapture === 'function') {
        try { el.canvas.setPointerCapture(ev.pointerId); } catch (_) { /* ignore */ }
      }
      const now = performance.now();
      const info = {
        x: ev.clientX,
        y: ev.clientY,
        t: now,
        downTime: now,
        travelPx: 0,
        swirling: false,
        holdTimer: 0,
      };
      // Trigger gentle vortex swirl after pressing & holding still
      info.holdTimer = setTimeout(() => {
        const cur = activePointers.get(ev.pointerId);
        if (cur && cur.travelPx < 18) {
          cur.swirling = true;
          if (renderer) renderer.setHold(ev.pointerId, cur.x, cur.y);
        }
      }, 220);

      activePointers.set(ev.pointerId, info);
      if (renderer) {
        renderer.setParallaxPointer(ev.clientX, ev.clientY);
        renderer.pushSwipeSegment(null, null, ev.clientX, ev.clientY, 0.016, ev.pointerType === 'touch' ? 0.55 : 0.42);
      }
    });

    el.canvas.addEventListener('pointermove', (ev) => {
      const info = activePointers.get(ev.pointerId);
      if (info) {
        ev.preventDefault();
        dismissHint();
        const now = performance.now();
        const dt = Math.max(0.006, (now - info.t) * 0.001);
        const dist = Math.hypot(ev.clientX - info.x, ev.clientY - info.y);
        info.travelPx += dist;

        if (info.swirling) {
          if (renderer) {
            renderer.setHold(ev.pointerId, ev.clientX, ev.clientY);
            renderer.setParallaxPointer(ev.clientX, ev.clientY);
          }
        } else if (dist > 1) {
          if (info.travelPx >= 18) clearTimeout(info.holdTimer);
          const strength = ev.pointerType === 'touch' ? 1.2 : 1.0;
          if (renderer) renderer.pushSwipeSegment(info.x, info.y, ev.clientX, ev.clientY, dt, strength);
        }
        info.x = ev.clientX;
        info.y = ev.clientY;
        info.t = now;
      } else if (ev.pointerType === 'mouse' && renderer) {
        // Gentle sand trail & parallax even on desktop hover
        dismissHint();
        const prevHover = el.canvas._lastHover;
        const now = performance.now();
        if (prevHover) {
          const dt = Math.max(0.006, (now - prevHover.t) * 0.001);
          renderer.pushSwipeSegment(prevHover.x, prevHover.y, ev.clientX, ev.clientY, dt, 0.52);
        } else {
          renderer.setParallaxPointer(ev.clientX, ev.clientY);
        }
        el.canvas._lastHover = { x: ev.clientX, y: ev.clientY, t: now };
      }
    });

    el.canvas.addEventListener('pointerup', (ev) => endPointer(ev, true));
    el.canvas.addEventListener('pointercancel', (ev) => endPointer(ev, false));
    el.canvas.addEventListener('pointerleave', (ev) => {
      if (ev.pointerType === 'mouse') {
        el.canvas._lastHover = null;
        if (activePointers.size === 0 && renderer) renderer.clearParallax();
      }
    });

    // Explicitly block touch scrolling on mobile Safari/Chrome while interacting with artwork
    el.canvas.addEventListener('touchstart', (ev) => ev.preventDefault(), { passive: false });
    el.canvas.addEventListener('touchmove', (ev) => ev.preventDefault(), { passive: false });

    // Sliders (live debounced updates)
    el.sliderCount.addEventListener('input', () => {
      state.particleCount = parseInt(el.sliderCount.value, 10);
      el.outCount.textContent = state.particleCount.toLocaleString();
      scheduleRebuild(false, 120);
    });

    el.sliderSize.addEventListener('input', () => {
      state.charSize = parseFloat(el.sliderSize.value);
      el.outSize.textContent = state.charSize.toFixed(2) + '×';
      if (renderer) renderer.setCharScale(state.charSize);
    });

    el.sliderEdge.addEventListener('input', () => {
      state.edgeStrength = parseInt(el.sliderEdge.value, 10);
      el.outEdge.textContent = state.edgeStrength + '%';
      scheduleRebuild(false, 100);
    });

    el.sliderContrast.addEventListener('input', () => {
      state.contrast = parseInt(el.sliderContrast.value, 10);
      el.outContrast.textContent = formatSigned(state.contrast);
      scheduleRebuild(false, 100);
    });

    el.sliderBrightness.addEventListener('input', () => {
      state.brightness = parseInt(el.sliderBrightness.value, 10);
      el.outBrightness.textContent = formatSigned(state.brightness);
      scheduleRebuild(false, 100);
    });

    el.sliderBgRemove.addEventListener('input', () => {
      state.bgRemoveTolerance = parseInt(el.sliderBgRemove.value, 10);
      el.outBgRemove.textContent = state.bgRemoveTolerance === 0 ? 'Off' : state.bgRemoveTolerance + '%';
      scheduleRebuild(false, 140);
    });

    // Character set segmented buttons
    document.querySelectorAll('[data-charset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.charset = btn.dataset.charset;
        syncUiFromState();
        rebuildAtlas();
        rebuildParticles(false);
      });
    });

    el.inputCustomChars.addEventListener('input', () => {
      state.customChars = el.inputCustomChars.value;
      clearTimeout(rebuildTimer);
      rebuildTimer = setTimeout(() => {
        rebuildAtlas();
        rebuildParticles(false);
      }, 150);
    });

    // Color mode segmented buttons
    document.querySelectorAll('[data-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.colorMode = btn.dataset.color;
        syncUiFromState();
        rebuildParticles(false);
      });
    });

    el.inputCustomColor.addEventListener('input', () => {
      state.customColorHex = el.inputCustomColor.value;
      el.outCustomColor.textContent = state.customColorHex;
      scheduleRebuild(false, 80);
    });

    // Background segmented buttons
    document.querySelectorAll('[data-bg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.bgMode = btn.dataset.bg;
        const nowLight = Core.isLightBackground(state.bgMode, state.customBgHex);
        syncUiFromState();
        if (nowLight !== lastLightBg || state.colorMode === 'matrix' || state.colorMode === 'custom') {
          lastLightBg = nowLight;
          rebuildParticles(false);
        }
      });
    });

    el.inputCustomBg.addEventListener('input', () => {
      state.customBgHex = el.inputCustomBg.value;
      el.outCustomBg.textContent = state.customBgHex;
      const nowLight = Core.isLightBackground(state.bgMode, state.customBgHex);
      applyBackdropVisuals();
      if (nowLight !== lastLightBg) {
        lastLightBg = nowLight;
        scheduleRebuild(false, 100);
      }
    });

    // Motion presets & sliders
    document.querySelectorAll('[data-motion-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyMotionPreset(btn.dataset.motionPreset);
      });
    });

    const bindMotionSlider = (inputEl, outEl, stateKey, suffix) => {
      inputEl.addEventListener('input', () => {
        state[stateKey] = parseInt(inputEl.value, 10);
        outEl.textContent = state[stateKey] + suffix;
        state.motionPreset = 'custom';
        if (state.still) {
          state.still = false;
          if (renderer) renderer.setStillMode(false);
        }
        el.motionPresetLabel.textContent = 'Custom';
        document.querySelectorAll('[data-motion-preset]').forEach((b) => b.classList.remove('active'));
        el.btnStill.setAttribute('aria-pressed', 'false');
        syncMotionToRenderer();
      });
    };

    bindMotionSlider(el.sliderWindStrength, el.outWindStrength, 'windStrength', '%');
    bindMotionSlider(el.sliderWindSpeed, el.outWindSpeed, 'windSpeed', '%');
    bindMotionSlider(el.sliderWindDir, el.outWindDir, 'windDirection', '°');
    bindMotionSlider(el.sliderTouchRadius, el.outTouchRadius, 'touchRadius', '%');
    bindMotionSlider(el.sliderScatterStrength, el.outScatterStrength, 'scatterStrength', '%');
    bindMotionSlider(el.sliderReturnSpeed, el.outReturnSpeed, 'returnSpeed', '%');

    el.btnScatter.addEventListener('click', () => {
      state.still = false;
      el.btnStill.setAttribute('aria-pressed', 'false');
      document.body.dataset.state = 'active';
      if (renderer) renderer.triggerScatter();
    });

    el.btnResetMotion.addEventListener('click', () => {
      applyMotionPreset('calm');
    });

    // Export actions
    el.btnExportPng2.addEventListener('click', () => runPngExport(2));
    el.btnExportPng4.addEventListener('click', () => runPngExport(4));
    el.btnExportSvg.addEventListener('click', runSvgExportWithWarning);
    el.btnExportWebm.addEventListener('click', runWebmExport);

    el.svgCancel.addEventListener('click', () => el.svgDialog.close());
    el.svgConfirm.addEventListener('click', () => {
      el.svgDialog.close();
      completeSvgExport();
    });

    // Reset defaults
    el.btnReset.addEventListener('click', () => {
      const def = makeDefaults();
      Object.assign(state, def);
      lastLightBg = Core.isLightBackground(state.bgMode, state.customBgHex);
      syncUiFromState();
      if (renderer) {
        renderer.setCharScale(state.charSize);
        renderer.setStillMode(state.still);
      }
      rebuildAtlas();
      rebuildParticles(true);
    });

    // Window resize
    window.addEventListener('resize', () => {
      if (renderer) renderer.resize();
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (ev) => {
      const tag = (ev.target && ev.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (ev.key === 'r' || ev.key === 'R') {
        state.still = false;
        syncUiFromState();
        if (renderer) renderer.replay();
      } else if (ev.key === 's' || ev.key === 'S') {
        state.still = !state.still;
        state.motionPreset = state.still ? 'still' : (state.windStrength === 0 ? 'custom' : 'calm');
        if (renderer) renderer.setStillMode(state.still);
        document.body.dataset.state = state.still ? 'still' : 'active';
        syncUiFromState();
      } else if (ev.key === 'c' || ev.key === 'C') {
        setPanelOpen(!el.app.classList.contains('panel-open'));
      }
    });
  }

  function init() {
    // Respect prefers-reduced-motion gently (start in Still preset)
    const reducedMotionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reducedMotionMq.matches) {
      Object.assign(state, Core.MOTION_PRESETS.still, { motionPreset: 'still' });
    }
    if (typeof reducedMotionMq.addEventListener === 'function') {
      reducedMotionMq.addEventListener('change', (ev) => {
        if (ev.matches) applyMotionPreset('still');
      });
    }

    // Default panel open on desktop, collapsed on mobile so portrait shines first
    setPanelOpen(!isMobileViewport());
    syncUiFromState();

    // Initialize WebGL2 renderer
    renderer = Renderer.createRenderer(el.canvas, {
      onFps: (fps) => {
        el.metricFps.textContent = state.still ? 'still' : fps + ' fps';
      },
      onQualityChange: (msg) => {
        showNotice(msg, true, 3600);
      },
      onLowerParticles: (nextCount) => {
        if (nextCount < state.particleCount) {
          state.particleCount = nextCount;
          el.sliderCount.value = String(nextCount);
          el.outCount.textContent = nextCount.toLocaleString();
          showNotice('Adjusted particles to ' + nextCount.toLocaleString() + ' to keep motion smooth.', true, 4000);
          rebuildParticles('none');
        }
      },
      onContextLost: () => {
        el.fallbackTitle.textContent = 'Graphics Context Lost';
        el.fallbackBody.textContent = 'WebGL2 was interrupted by your browser or GPU. Waiting to restore automatically.';
        el.fallbackRetry.hidden = false;
        el.fallback.hidden = false;
      },
      onContextRestored: () => {
        el.fallback.hidden = true;
        showNotice('Graphics context restored.', true, 3000);
      },
      onError: (msg) => showNotice(msg, false),
    });

    if (!renderer) {
      el.fallbackTitle.textContent = 'WebGL2 Unavailable';
      el.fallbackBody.textContent =
        'Your browser or device does not support WebGL2, which is required to render particle portraits. Please try a current version of Chrome, Edge, Firefox, or Safari with hardware acceleration enabled.';
      el.fallbackRetry.hidden = true;
      el.fallback.hidden = false;
      document.body.dataset.state = 'no-webgl2';
      return;
    }

    renderer.setBackground(state.bgMode, state.customBgHex);
    renderer.setCharScale(state.charSize);
    syncMotionToRenderer();
    renderer.setStillMode(state.still);

    // WebM availability check
    if (!Export.supportsWebm(el.canvas)) {
      el.btnExportWebm.disabled = true;
      el.webmNote.hidden = false;
    }

    rebuildAtlas();
    bindEvents();
    loadSamplePortrait();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
