/* Glyph Portrait — WebGL2 Instanced Particle Renderer (Upgraded Motion Physics)
 * - Draws ALL particles in ONE instanced draw call (gl.drawArraysInstanced)
 * - Smooth noise wind with traveling gusts (preserves faces & detailed areas)
 * - Sand-touch physics: directional push scaled by swipe speed, per-grain weight
 *   and delay, smooth overdamped coast & exact return (no bounce, no snap)
 * - Multi-touch swipe interpolation, tap ripple, press-hold swirl, image morph,
 *   subtle depth parallax, and dust scatter-and-rebuild blast
 * - Frame-rate independent, pauses when tab is hidden, auto-quality governor,
 *   exact settled positions on still exports, live wind/touch in WebM recording.
 */
(function (root) {
  'use strict';

  const TRAIL_LEN = 36;
  const RIPPLE_LEN = 6;
  const HOLD_LEN = 4;

  const VERT_SRC = `#version 300 es
  precision highp float;

  // Shared unit quad corner [-0.5, 0.5]
  layout(location = 0) in vec2 aCorner;
  // Per-instance attributes
  layout(location = 1) in vec2 aTargetXY;
  layout(location = 2) in vec3 aStartXYZ;
  layout(location = 3) in vec3 aColor;
  layout(location = 4) in float aSize;
  layout(location = 5) in float aGlyphIdx;
  layout(location = 6) in float aDelay;
  layout(location = 7) in float aSeed;
  layout(location = 8) in float aDetail;
  layout(location = 9) in vec3 aStartColor;

  uniform float uTime;
  uniform float uFormTime;       // seconds since formation/morph started
  uniform float uFormMode;       // 0.0 = scatter formation, 1.0 = image morph
  uniform float uStill;          // 1.0 = completely still exact positions
  uniform float uCharScale;      // user character size multiplier
  uniform float uAspect;         // portrait width / height
  uniform vec2 uFullSize;        // full viewport or full export resolution (px)
  uniform vec4 uTileRect;        // (x, y, w, h) in full pixels
  uniform vec2 uFitScale;        // NDC scale mapping portrait space into full frame
  uniform vec2 uAtlasGrid;       // (cols, rows)
  uniform vec2 uAtlasTexSize;    // (texW, texH)
  uniform float uGlyphCount;

  // Motion controls
  uniform float uWindStrength;   // 0..1
  uniform float uWindSpeed;      // 0..1
  uniform vec2 uWindDir;         // unit direction vector
  uniform float uTouchRadius;    // normalized portrait radius
  uniform float uScatterStrength;// 0.2..2.0
  uniform float uReturnSpeed;    // 0.2..2.0
  uniform float uScatterAge;     // >= 0 during dust scatter blast, < 0 inactive
  uniform vec2 uParallax;        // smoothed pointer [-1, 1]

  // Interactive GPU impulse buffers
  uniform vec4 uTrailPts[${TRAIL_LEN}];   // xy = portrait pos, z = strength, w = age (sec)
  uniform vec2 uTrailVel[${TRAIL_LEN}];   // xy = swipe velocity in portrait space
  uniform vec4 uRipples[${RIPPLE_LEN}];   // xy = center, z = age (sec), w = strength
  uniform vec4 uHolds[${HOLD_LEN}];       // xy = center, z = blend (0..1), w = phase/age

  out vec2 vUv;
  out vec3 vColor;
  out float vAlpha;

  float easeOutQuint(float t) {
    float p = 1.0 - t;
    return 1.0 - p * p * p * p * p;
  }

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  // Smooth C1 value noise — zero per-frame random jitter
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 2.0 - 1.0;
  }

  void main() {
    float activeMotion = 1.0 - uStill;
    float weight = mix(0.68, 1.45, aSeed);
    float grainDelay = fract(aSeed * 7.31) * 0.14;
    // Detailed regions (eyes, lashes, lips, outlines) resist wind strongly
    float detailMask = smoothstep(0.08, 0.68, aDetail);
    float windMobility = mix(1.0, 0.15, detailMask);

    // 1. Formation scatter OR smooth morph from previous image
    float formDur = uFormMode > 0.5 ? 1.55 : 1.45;
    float rawT = uStill > 0.5 ? 1.0 : clamp((uFormTime - aDelay * 0.72) / formDur, 0.0, 1.0);
    float ease = easeOutQuint(rawT);

    float arcAmp = uFormMode > 0.5 ? 0.16 : 0.22;
    float arc = sin(rawT * 3.14159265) * (aSeed - 0.5) * arcAmp * activeMotion;
    vec2 startPos = aStartXYZ.xy;
    vec2 pos = mix(startPos, aTargetXY, ease);
    pos.x += arc * 0.48;
    pos.y += arc * 0.30;
    float zDepth = mix(aStartXYZ.z, 0.0, ease);

    // 2. Smooth directional noise wind + traveling light gusts
    float energy = 0.0;
    if (activeMotion > 0.001 && uWindStrength > 0.001) {
      vec2 wDir = uWindDir;
      vec2 wPerp = vec2(-wDir.y, wDir.x);
      float spd = mix(0.18, 1.15, uWindSpeed);
      vec2 uvFlow = pos * 1.45 - wDir * (uTime * spd * 0.55);

      float nMain = vnoise(uvFlow);
      float nCross = vnoise(uvFlow * 1.7 + vec2(3.7, -2.1) + uTime * spd * 0.12);

      // Traveling gust band sweeping smoothly across the portrait
      float gustCoord = dot(pos, wDir) * 0.9 - uTime * spd * 0.68 + nMain * 0.9;
      float gust = smoothstep(0.55, 0.98, sin(gustCoord) * 0.5 + 0.5);

      // Base gentle amplitude kept small so faces stay unmistakably recognizable
      float amp = uWindStrength * 0.026 * windMobility * ease * (1.0 / sqrt(weight));
      float along = (0.35 + nMain * 0.65) * amp + gust * amp * 1.55;
      float across = nCross * amp * 0.48 * (1.0 + gust * 0.5);

      pos += wDir * along + wPerp * across;
      energy += gust * uWindStrength * 0.25 * windMobility;
    }

    // 3. Dust Scatter button blast (coast outward with wind, then smoothly rebuild)
    if (activeMotion > 0.001 && uScatterAge >= 0.0 && uScatterAge < 4.8) {
      float st = max(0.0, uScatterAge - fract(aSeed * 13.7) * 0.28);
      if (st > 0.0) {
        // Blast out smoothly, hang briefly like dust, drift smoothly back home
        float outEnv = 1.0 - exp(-st * (3.6 / weight));
        float backEnv = exp(-max(0.0, st - 0.55) * (0.95 + uReturnSpeed * 0.52));
        float sEnv = st < 0.55 ? outEnv : outEnv * backEnv;
        if (sEnv > 0.0006) {
          float ang = aSeed * 6.2831853 + vnoise(aTargetXY * 2.5) * 1.4;
          vec2 burstDir = normalize(vec2(cos(ang), sin(ang)) * 0.72 + uWindDir * 0.85 + aTargetXY * 0.42);
          float dist = (0.75 + fract(aSeed * 5.13) * 1.55) * uScatterStrength / weight;
          pos += burstDir * dist * sEnv;
          pos += vec2(-burstDir.y, burstDir.x) * sin(st * 1.8 + aSeed * 6.28) * 0.08 * sEnv;
          zDepth += sEnv * (aSeed - 0.35) * 0.9;
          energy += sEnv * 0.45;
        }
      }
    }

    // 4. Sand Touch (overdamped coast + smooth drift back, NO spring bounce, NO snap)
    if (activeMotion > 0.001) {
      float rad = uTouchRadius;
      // Organic per-grain edge radius variation so parting furrow looks feathered like fine sand
      float grainRad = rad * mix(0.80, 1.24, fract(aSeed * 19.31));
      float r2 = grainRad * grainRad;
      vec2 sandSum = vec2(0.0);
      float sandWeight = 0.0;
      float retRate = max(0.28, uReturnSpeed * 1.15);

      float scatterAng = aSeed * 6.2831853 + vnoise(aTargetXY * 3.1) * 1.6;
      vec2 grainSpray = vec2(cos(scatterAng), sin(scatterAng));

      for (int i = 0; i < ${TRAIL_LEN}; i++) {
        vec4 tp = uTrailPts[i];
        if (tp.z <= 0.001 || tp.w > 5.5) continue;
        vec2 diff = pos - tp.xy;
        float d2 = dot(diff, diff);
        if (d2 >= r2) continue;

        float tau = tp.w - grainDelay;
        if (tau <= 0.0) continue;

        float d = sqrt(d2 + 0.0004);
        float u = clamp(1.0 - (d / grainRad), 0.0, 1.0);
        // C1 smoothstep falloff avoids hard geometric swipe edges
        float falloff = u * u * (3.0 - 2.0 * u);

        // Strictly overdamped: launch swiftly, coast, then decay monotonically to 0
        float launch = 1.0 - exp(-tau * 10.5);
        float settle = exp(-tau * retRate * (0.85 + 0.35 / weight));
        float env = launch * settle;
        if (env < 0.0005) continue;

        vec2 vel = uTrailVel[i];
        float speed = length(vel);
        vec2 velDir = speed > 0.02 ? (vel / speed) : vec2(0.0);
        vec2 radDir = diff / d;

        // Balance outward parting with swipe-direction drift + fine grain dispersion
        float speedFactor = clamp(0.45 + speed * 0.5, 0.45, 2.0);
        vec2 pushDir = radDir * (0.165 + 0.032 * speedFactor)
          + velDir * (0.155 * speedFactor)
          + grainSpray * (0.06 * speedFactor);
        float wgt = falloff * tp.z * env;
        sandSum += pushDir * (wgt * uScatterStrength / weight);
        sandWeight += wgt;
        energy += wgt * 0.38;
      }

      // Soft rational normalization + exponential saturation prevents multi-point brick pile-up
      float sLen = length(sandSum);
      if (sLen > 0.0001) {
        float normLen = sLen / (1.0 + sandWeight * 0.34);
        float softCap = max(0.18, rad * 1.52 * clamp(uScatterStrength, 0.35, 2.0));
        float softLen = softCap * (1.0 - exp(-normLen / (softCap * 0.65)));
        pos += sandSum * (softLen / sLen);
      }

      // 5. Soft tap/click outward ripple
      for (int i = 0; i < ${RIPPLE_LEN}; i++) {
        vec4 rp = uRipples[i];
        if (rp.w <= 0.001 || rp.z > 2.2) continue;
        float rAge = max(0.0, rp.z - grainDelay * 0.35);
        vec2 diff = pos - rp.xy;
        float d = length(diff) + 0.0004;
        float waveRadius = rAge * 0.96;
        float ringWidth = 0.11 + rAge * 0.055;
        float ring = exp(-pow((d - waveRadius) / ringWidth, 2.0));
        float fade = exp(-rAge * 1.55) * smoothstep(0.0, 0.07, rAge);
        float push = ring * fade * rp.w * 0.115 * uScatterStrength / weight;
        pos += (diff / d) * push;
        energy += ring * fade * 0.42;
      }

      // 6. Press-and-hold gentle open-eye vortex swirl, settling smoothly back on release
      for (int i = 0; i < ${HOLD_LEN}; i++) {
        vec4 hd = uHolds[i];
        if (hd.z <= 0.002) continue;
        float hRad = uTouchRadius * 1.52 * mix(0.84, 1.18, fract(aSeed * 11.73));
        vec2 diff = pos - hd.xy;
        float d = length(diff);
        if (d > 0.0005 && d < hRad) {
          float hu = clamp(1.0 - (d / hRad), 0.0, 1.0);
          float falloff = hu * hu * (3.0 - 2.0 * hu);
          float angle = hd.z * falloff * (1.28 + sin(hd.w * 1.4 + aSeed * 6.28) * 0.2) / weight;
          float ca = cos(angle);
          float sa = sin(angle);
          vec2 rotated = vec2(diff.x * ca - diff.y * sa, diff.x * sa + diff.y * ca);
          // Subtle center opening keeps vortex airy without leaving a wide hole
          float radialPush = mix(1.0, 1.12, hd.z * falloff * (1.0 - d / hRad) * 0.8);
          pos = hd.xy + rotated * radialPush;
          energy += hd.z * falloff * 0.36;
        }
      }

      // 7. Subtle depth parallax from mouse/finger position
      float depthLayer = mix(0.35, 1.0, 1.0 - detailMask) * (0.8 + aSeed * 0.4);
      pos += uParallax * (0.022 * depthLayer * ease);
    }

    // Map portrait coordinates to full normalized device coordinates (-1..1)
    vec2 baseFullPx = (pos * uFitScale * 0.5 + 0.5) * uFullSize;

    // Pixel glyph size scaled proportionally to fitted portrait height
    float portraitPxH = uFitScale.y * uFullSize.y * 0.5;
    float baseGlyphPx = (portraitPxH / 86.0) * aSize * uCharScale;
    float flightScale = mix(uFormMode > 0.5 ? 1.16 : 1.42, 1.0, ease) + clamp(energy * 0.14, 0.0, 0.28);
    float glyphPx = max(2.2, baseGlyphPx * flightScale * (1.0 + zDepth * 0.07));

    // Quad corner in full pixel space (slightly taller aspect for monospace feel)
    vec2 fullPx = baseFullPx + aCorner * vec2(glyphPx, glyphPx * 1.06);

    // Transform into current tile's NDC (supports seamless tiled 2x/4x offscreen export)
    vec2 tileLocal = (fullPx - uTileRect.xy) / uTileRect.zw;
    vec2 ndc = tileLocal * 2.0 - 1.0;
    gl_Position = vec4(ndc, 0.0, 1.0);

    // Glyph UV cell with inward padding to avoid atlas neighbor bleeding
    float gIdx = clamp(floor(aGlyphIdx + 0.5), 0.0, max(0.0, uGlyphCount - 1.0));
    float col = mod(gIdx, uAtlasGrid.x);
    float row = floor(gIdx / uAtlasGrid.x);
    vec2 cellUvSize = 1.0 / uAtlasGrid;
    vec2 halfTexel = 0.65 / uAtlasTexSize;
    vec2 uvMin = vec2(col, row) * cellUvSize + halfTexel;
    vec2 uvMax = (vec2(col, row) + 1.0) * cellUvSize - halfTexel;
    vec2 cornerUv = vec2(aCorner.x + 0.5, 0.5 - aCorner.y);
    vUv = mix(uvMin, uvMax, cornerUv);

    // Smooth color transition during image morph; subtle lift when energized
    vec3 baseCol = uFormMode > 0.5 ? mix(aStartColor, aColor, smoothstep(0.05, 0.92, rawT)) : aColor;
    vColor = mix(baseCol, min(vec3(1.0), baseCol * 1.10 + vec3(0.03)), (1.0 - ease) * 0.35 + clamp(energy * 0.16, 0.0, 0.18));
    vAlpha = mix(uFormMode > 0.5 ? 0.85 : 0.25, 1.0, smoothstep(0.0, 0.38, rawT));
  }
  `;

  const FRAG_SRC = `#version 300 es
  precision highp float;

  uniform sampler2D uAtlas;
  in vec2 vUv;
  in vec3 vColor;
  in float vAlpha;

  out vec4 fragColor;

  void main() {
    float texA = texture(uAtlas, vUv).a;
    // Slight stroke density boost prevents thin characters from fading under mipmaps
    float lifted = clamp(texA * 1.42, 0.0, 1.0);
    float sharp = smoothstep(0.06, 0.72, lifted);
    float a = mix(lifted, sharp, 0.45) * vAlpha;
    if (a < 0.02) discard;
    fragColor = vec4(vColor * a, a);
  }
  `;

  function compileShader(gl, type, src) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) || 'Unknown shader compile error';
      gl.deleteShader(shader);
      throw new Error(log);
    }
    return shader;
  }

  function createProgram(gl, vsSrc, fsSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) || 'Unknown program link error';
      gl.deleteProgram(prog);
      throw new Error(log);
    }
    return prog;
  }

  function detectSoftwareGl(gl) {
    try {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) {
        const renderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
        return /swiftshader|llvmpipe|software|subzero/i.test(renderer);
      }
    } catch (_) {
      // Ignore restricted extension error
    }
    return false;
  }

  function createRenderer(canvas, callbacks) {
    const cb = callbacks || {};
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });

    if (!gl) {
      return null;
    }

    const isSoftwareGl = detectSoftwareGl(gl);
    const maxRenderSize = Math.min(
      gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 4096,
      gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096,
      (gl.getParameter(gl.MAX_VIEWPORT_DIMS) || [4096, 4096])[0],
      (gl.getParameter(gl.MAX_VIEWPORT_DIMS) || [4096, 4096])[1]
    );

    let program = null;
    let vao = null;
    let quadBuf = null;
    let targetBuf = null;
    let startBuf = null;
    let colorBuf = null;
    let sizeBuf = null;
    let glyphBuf = null;
    let delayBuf = null;
    let seedBuf = null;
    let detailBuf = null;
    let startColorBuf = null;
    let atlasTex = null;
    let uniforms = {};

    let contextLost = false;
    let particleCount = 0;
    let portraitAspect = 0.75;
    let atlasMeta = { cols: 1, rows: 1, texWidth: 64, texHeight: 64, count: 1 };
    let lastParticles = null;
    let lastAtlas = null;

    let bgMode = 'black';
    let bgRgb = [0, 0, 0];
    let charScale = 1.0;
    let stillMode = false;
    let dprCap = isSoftwareGl ? 1.0 : Math.min(window.devicePixelRatio || 1, 2);

    // Motion parameters (Calm defaults)
    const motion = {
      windStrength: 0.18,
      windSpeed: 0.28,
      windDirectionDeg: 20,
      touchRadius: 0.24,
      scatterStrength: 1.0,
      returnSpeed: 0.95,
    };

    // Frame-rate independent simulation clock
    let simTime = 0;
    let formElapsed = 0;
    let formMode = 0.0; // 0 = scatter, 1 = morph
    let scatterAge = -1.0;
    let lastFrameTime = performance.now();
    let tabHidden = Boolean(document.hidden);

    // Parallax state
    let parallaxTargetX = 0;
    let parallaxTargetY = 0;
    let parallaxX = 0;
    let parallaxY = 0;

    // Auto-quality governor state
    let fpsAccum = 0;
    let fpsFrames = 0;
    let lowFpsStreak = 0;
    let qualityCooldown = 4.0;

    let rafId = 0;
    let needsDraw = true;
    let disposed = false;

    // GPU trail ring buffer (continuous multi-touch sand physics)
    const trailPts = new Float32Array(TRAIL_LEN * 4);
    const trailVel = new Float32Array(TRAIL_LEN * 2);
    for (let i = 0; i < TRAIL_LEN; i++) trailPts[i * 4 + 3] = 999;
    let trailCursor = 0;
    let hasActiveTrail = false;

    // Tap/click ripple ring buffer
    const ripples = new Float32Array(RIPPLE_LEN * 4);
    for (let i = 0; i < RIPPLE_LEN; i++) ripples[i * 4 + 2] = 999;
    let rippleCursor = 0;
    let hasActiveRipple = false;

    // Press-and-hold vortex slots (supports up to 4 simultaneous holds)
    const holds = new Float32Array(HOLD_LEN * 4);
    const holdPointerIds = new Array(HOLD_LEN).fill(null);
    const holdActive = new Uint8Array(HOLD_LEN);

    function initGlResources() {
      program = createProgram(gl, VERT_SRC, FRAG_SRC);
      uniforms = {
        uTime: gl.getUniformLocation(program, 'uTime'),
        uFormTime: gl.getUniformLocation(program, 'uFormTime'),
        uFormMode: gl.getUniformLocation(program, 'uFormMode'),
        uStill: gl.getUniformLocation(program, 'uStill'),
        uCharScale: gl.getUniformLocation(program, 'uCharScale'),
        uAspect: gl.getUniformLocation(program, 'uAspect'),
        uFullSize: gl.getUniformLocation(program, 'uFullSize'),
        uTileRect: gl.getUniformLocation(program, 'uTileRect'),
        uFitScale: gl.getUniformLocation(program, 'uFitScale'),
        uAtlasGrid: gl.getUniformLocation(program, 'uAtlasGrid'),
        uAtlasTexSize: gl.getUniformLocation(program, 'uAtlasTexSize'),
        uGlyphCount: gl.getUniformLocation(program, 'uGlyphCount'),
        uAtlas: gl.getUniformLocation(program, 'uAtlas'),
        uWindStrength: gl.getUniformLocation(program, 'uWindStrength'),
        uWindSpeed: gl.getUniformLocation(program, 'uWindSpeed'),
        uWindDir: gl.getUniformLocation(program, 'uWindDir'),
        uTouchRadius: gl.getUniformLocation(program, 'uTouchRadius'),
        uScatterStrength: gl.getUniformLocation(program, 'uScatterStrength'),
        uReturnSpeed: gl.getUniformLocation(program, 'uReturnSpeed'),
        uScatterAge: gl.getUniformLocation(program, 'uScatterAge'),
        uParallax: gl.getUniformLocation(program, 'uParallax'),
        uTrailPts: gl.getUniformLocation(program, 'uTrailPts'),
        uTrailVel: gl.getUniformLocation(program, 'uTrailVel'),
        uRipples: gl.getUniformLocation(program, 'uRipples'),
        uHolds: gl.getUniformLocation(program, 'uHolds'),
      };

      vao = gl.createVertexArray();
      gl.bindVertexArray(vao);

      quadBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]),
        gl.STATIC_DRAW
      );
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

      targetBuf = gl.createBuffer();
      startBuf = gl.createBuffer();
      colorBuf = gl.createBuffer();
      sizeBuf = gl.createBuffer();
      glyphBuf = gl.createBuffer();
      delayBuf = gl.createBuffer();
      seedBuf = gl.createBuffer();
      detailBuf = gl.createBuffer();
      startColorBuf = gl.createBuffer();

      gl.bindBuffer(gl.ARRAY_BUFFER, targetBuf);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(1, 1);

      gl.bindBuffer(gl.ARRAY_BUFFER, startBuf);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(2, 1);

      gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 3, gl.UNSIGNED_BYTE, true, 0, 0);
      gl.vertexAttribDivisor(3, 1);

      gl.bindBuffer(gl.ARRAY_BUFFER, sizeBuf);
      gl.enableVertexAttribArray(4);
      gl.vertexAttribPointer(4, 1, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(4, 1);

      gl.bindBuffer(gl.ARRAY_BUFFER, glyphBuf);
      gl.enableVertexAttribArray(5);
      gl.vertexAttribPointer(5, 1, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(5, 1);

      gl.bindBuffer(gl.ARRAY_BUFFER, delayBuf);
      gl.enableVertexAttribArray(6);
      gl.vertexAttribPointer(6, 1, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(6, 1);

      gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf);
      gl.enableVertexAttribArray(7);
      gl.vertexAttribPointer(7, 1, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(7, 1);

      gl.bindBuffer(gl.ARRAY_BUFFER, detailBuf);
      gl.enableVertexAttribArray(8);
      gl.vertexAttribPointer(8, 1, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(8, 1);

      gl.bindBuffer(gl.ARRAY_BUFFER, startColorBuf);
      gl.enableVertexAttribArray(9);
      gl.vertexAttribPointer(9, 3, gl.UNSIGNED_BYTE, true, 0, 0);
      gl.vertexAttribDivisor(9, 1);

      gl.bindVertexArray(null);

      atlasTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.DEPTH_TEST);
    }

    initGlResources();

    function resize() {
      const rect = canvas.parentElement.getBoundingClientRect();
      const dpr = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, dprCap);
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      needsDraw = true;
      ensureLoop();
    }

    function computeFitScale(viewW, viewH, aspect, marginFactor) {
      const viewAspect = viewW / Math.max(1, viewH);
      const pad = marginFactor || 0.88;
      if (aspect > viewAspect) {
        const sx = pad / Math.max(0.01, aspect);
        const sy = sx * viewAspect;
        return [sx, sy];
      }
      const sy = pad;
      const sx = sy / Math.max(0.01, viewAspect);
      return [sx, sy];
    }

    function uploadAtlas(atlas) {
      lastAtlas = atlas;
      if (contextLost || !atlas) return;
      atlasMeta = {
        cols: atlas.cols,
        rows: atlas.rows,
        texWidth: atlas.texWidth,
        texHeight: atlas.texHeight,
        count: atlas.count,
      };
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas.canvas);
      gl.generateMipmap(gl.TEXTURE_2D);
      needsDraw = true;
      ensureLoop();
    }

    /**
     * Upload particle buffers.
     * mode: 'none' | 'replay' | 'morph'
     */
    function uploadParticles(particles, mode) {
      const prev = lastParticles;
      const doMorph = mode === 'morph' && prev && prev.count > 0 && !stillMode;
      const doReplay = mode === 'replay' || mode === true;
      lastParticles = particles;

      if (contextLost || !particles) return;
      particleCount = particles.count;
      portraitAspect = particles.aspect || 0.75;

      let startData = particles.startXYZ;
      let startColorData = particles.colors;

      if (doMorph) {
        const morph = root.GlyphCore.buildMorphStartArrays(prev, particles.count, 9001);
        if (morph.hasMorph) {
          startData = morph.startXYZ;
          startColorData = morph.startColors;
          formMode = 1.0;
          formElapsed = 0.0;
        } else {
          formMode = 0.0;
          formElapsed = 0.0;
        }
      } else if (doReplay) {
        formMode = 0.0;
        formElapsed = 0.0;
      }

      gl.bindBuffer(gl.ARRAY_BUFFER, targetBuf);
      gl.bufferData(gl.ARRAY_BUFFER, particles.targetXY, gl.DYNAMIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, startBuf);
      gl.bufferData(gl.ARRAY_BUFFER, startData, gl.DYNAMIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf);
      gl.bufferData(gl.ARRAY_BUFFER, particles.colors, gl.DYNAMIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, sizeBuf);
      gl.bufferData(gl.ARRAY_BUFFER, particles.sizes, gl.DYNAMIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, glyphBuf);
      gl.bufferData(gl.ARRAY_BUFFER, particles.glyphIndices, gl.DYNAMIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, delayBuf);
      gl.bufferData(gl.ARRAY_BUFFER, particles.delays, gl.DYNAMIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf);
      gl.bufferData(gl.ARRAY_BUFFER, particles.seeds, gl.DYNAMIC_DRAW);

      const det = particles.details && particles.details.length === particles.count
        ? particles.details
        : new Float32Array(particles.count);
      gl.bindBuffer(gl.ARRAY_BUFFER, detailBuf);
      gl.bufferData(gl.ARRAY_BUFFER, det, gl.DYNAMIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, startColorBuf);
      gl.bufferData(gl.ARRAY_BUFFER, startColorData, gl.DYNAMIC_DRAW);

      needsDraw = true;
      ensureLoop();
    }

    function setBackground(mode, customHex) {
      bgMode = mode || 'black';
      bgRgb = root.GlyphCore.resolveBackgroundRgb(bgMode, customHex);
      needsDraw = true;
      ensureLoop();
    }

    function setCharScale(scale) {
      charScale = scale || 1.0;
      needsDraw = true;
      ensureLoop();
    }

    function setMotionConfig(cfg) {
      if (!cfg) return;
      if (cfg.windStrength != null) motion.windStrength = root.GlyphCore.clamp(cfg.windStrength / 100, 0, 1);
      if (cfg.windSpeed != null) motion.windSpeed = root.GlyphCore.clamp(cfg.windSpeed / 100, 0, 1);
      if (cfg.windDirection != null) motion.windDirectionDeg = cfg.windDirection;
      if (cfg.touchRadius != null) motion.touchRadius = root.GlyphCore.clamp((cfg.touchRadius / 100) * 0.24, 0.08, 0.56);
      if (cfg.scatterStrength != null) motion.scatterStrength = root.GlyphCore.clamp(cfg.scatterStrength / 100, 0.2, 2.2);
      if (cfg.returnSpeed != null) motion.returnSpeed = root.GlyphCore.clamp(cfg.returnSpeed / 100, 0.2, 2.2);
      needsDraw = true;
      ensureLoop();
    }

    function clearTransientEffects() {
      for (let i = 0; i < TRAIL_LEN; i++) trailPts[i * 4 + 3] = 999;
      for (let i = 0; i < RIPPLE_LEN; i++) ripples[i * 4 + 2] = 999;
      for (let i = 0; i < HOLD_LEN; i++) {
        holds[i * 4 + 2] = 0;
        holdActive[i] = 0;
        holdPointerIds[i] = null;
      }
      hasActiveTrail = false;
      hasActiveRipple = false;
      scatterAge = -1.0;
      parallaxTargetX = 0;
      parallaxTargetY = 0;
      parallaxX = 0;
      parallaxY = 0;
    }

    function setStillMode(still) {
      stillMode = Boolean(still);
      if (stillMode) {
        clearTransientEffects();
      }
      needsDraw = true;
      ensureLoop();
    }

    function replay() {
      if (stillMode) stillMode = false;
      // Restore original scatter start coordinates if previous transition was morph
      if (formMode > 0.5 && lastParticles && !contextLost) {
        gl.bindBuffer(gl.ARRAY_BUFFER, startBuf);
        gl.bufferData(gl.ARRAY_BUFFER, lastParticles.startXYZ, gl.DYNAMIC_DRAW);
      }
      formMode = 0.0;
      formElapsed = 0.0;
      scatterAge = -1.0;
      needsDraw = true;
      ensureLoop();
    }

    function triggerScatter() {
      if (stillMode) stillMode = false;
      scatterAge = 0.0;
      needsDraw = true;
      ensureLoop();
    }

    function pointerToPortrait(clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      const nx = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      const ny = -(((clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
      const fit = computeFitScale(canvas.width, canvas.height, portraitAspect, 0.88);
      return [nx / fit[0], ny / fit[1], nx, ny];
    }

    function addTrailImpulse(px, py, vx, vy, strength) {
      const idx4 = trailCursor * 4;
      const idx2 = trailCursor * 2;
      trailPts[idx4] = px;
      trailPts[idx4 + 1] = py;
      trailPts[idx4 + 2] = strength;
      trailPts[idx4 + 3] = 0.0;
      trailVel[idx2] = vx;
      trailVel[idx2 + 1] = vy;
      trailCursor = (trailCursor + 1) % TRAIL_LEN;
      hasActiveTrail = true;
    }

    /**
     * Push a pointer impulse with segment subdivision so fast swipes never leave gaps.
     */
    function pushSwipeSegment(prevClientX, prevClientY, currClientX, currClientY, dtSec, strength) {
      if (stillMode || contextLost) return;
      const curr = pointerToPortrait(currClientX, currClientY);
      parallaxTargetX = root.GlyphCore.clamp(curr[2], -1, 1);
      parallaxTargetY = root.GlyphCore.clamp(curr[3], -1, 1);

      if (prevClientX == null || prevClientY == null) {
        addTrailImpulse(curr[0], curr[1], 0, 0, strength == null ? 0.85 : strength);
        needsDraw = true;
        ensureLoop();
        return;
      }

      const prev = pointerToPortrait(prevClientX, prevClientY);
      const dt = Math.max(0.006, Math.min(0.1, dtSec || 0.016));
      const vx = root.GlyphCore.clamp((curr[0] - prev[0]) / dt, -6, 6);
      const vy = root.GlyphCore.clamp((curr[1] - prev[1]) / dt, -6, 6);
      const stepSpacing = Math.max(0.036, motion.touchRadius * 0.38);
      const pts = root.GlyphCore.interpolateSwipeSegment(prev[0], prev[1], curr[0], curr[1], stepSpacing, 12);
      const baseAmp = strength == null ? 1.0 : strength;
      const amp = baseAmp / Math.sqrt(Math.max(1, pts.length * 0.65));
      for (let i = 0; i < pts.length; i++) {
        addTrailImpulse(pts[i].x, pts[i].y, vx, vy, amp);
      }
      needsDraw = true;
      ensureLoop();
    }

    function setParallaxPointer(clientX, clientY) {
      if (stillMode) return;
      const p = pointerToPortrait(clientX, clientY);
      parallaxTargetX = root.GlyphCore.clamp(p[2], -1, 1);
      parallaxTargetY = root.GlyphCore.clamp(p[3], -1, 1);
    }

    function clearParallax() {
      parallaxTargetX = 0;
      parallaxTargetY = 0;
    }

    function triggerRipple(clientX, clientY, strength) {
      if (stillMode || contextLost) return;
      const p = pointerToPortrait(clientX, clientY);
      const idx = rippleCursor * 4;
      ripples[idx] = p[0];
      ripples[idx + 1] = p[1];
      ripples[idx + 2] = 0.0;
      ripples[idx + 3] = strength == null ? 1.0 : strength;
      rippleCursor = (rippleCursor + 1) % RIPPLE_LEN;
      hasActiveRipple = true;
      needsDraw = true;
      ensureLoop();
    }

    function setHold(pointerId, clientX, clientY) {
      if (stillMode || contextLost) return;
      const p = pointerToPortrait(clientX, clientY);
      let slot = holdPointerIds.indexOf(pointerId);
      if (slot === -1) {
        slot = holdActive.indexOf(0);
        if (slot === -1) slot = 0;
        holdPointerIds[slot] = pointerId;
        holds[slot * 4 + 3] = 0;
      }
      holds[slot * 4] = p[0];
      holds[slot * 4 + 1] = p[1];
      holdActive[slot] = 1;
      needsDraw = true;
      ensureLoop();
    }

    function releaseHold(pointerId) {
      const slot = holdPointerIds.indexOf(pointerId);
      if (slot !== -1) {
        holdActive[slot] = 0;
        holdPointerIds[slot] = null;
      }
    }

    function drawPass(targetW, targetH, fullW, fullH, tileX, tileY, tileW, tileH, forceStill, marginFactor) {
      if (contextLost || !program) return;

      const isTransparent = bgMode === 'transparent';
      if (isTransparent) {
        gl.clearColor(0, 0, 0, 0);
      } else {
        gl.clearColor(bgRgb[0] / 255, bgRgb[1] / 255, bgRgb[2] / 255, 1.0);
      }
      gl.viewport(0, 0, targetW, targetH);
      gl.clear(gl.COLOR_BUFFER_BIT);

      if (particleCount <= 0) return;

      const fit = computeFitScale(fullW, fullH, portraitAspect, marginFactor || 0.88);
      const rad = (motion.windDirectionDeg * Math.PI) / 180;

      gl.useProgram(program);
      gl.bindVertexArray(vao);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
      gl.uniform1i(uniforms.uAtlas, 0);

      gl.uniform1f(uniforms.uTime, simTime);
      gl.uniform1f(uniforms.uFormTime, formElapsed);
      gl.uniform1f(uniforms.uFormMode, formMode);
      gl.uniform1f(uniforms.uStill, forceStill || stillMode ? 1.0 : 0.0);
      gl.uniform1f(uniforms.uCharScale, charScale);
      gl.uniform1f(uniforms.uAspect, portraitAspect);
      gl.uniform2f(uniforms.uFullSize, fullW, fullH);
      gl.uniform4f(uniforms.uTileRect, tileX, tileY, tileW, tileH);
      gl.uniform2f(uniforms.uFitScale, fit[0], fit[1]);
      gl.uniform2f(uniforms.uAtlasGrid, atlasMeta.cols, atlasMeta.rows);
      gl.uniform2f(uniforms.uAtlasTexSize, atlasMeta.texWidth, atlasMeta.texHeight);
      gl.uniform1f(uniforms.uGlyphCount, atlasMeta.count);

      gl.uniform1f(uniforms.uWindStrength, forceStill ? 0.0 : motion.windStrength);
      gl.uniform1f(uniforms.uWindSpeed, motion.windSpeed);
      gl.uniform2f(uniforms.uWindDir, Math.cos(rad), Math.sin(rad));
      gl.uniform1f(uniforms.uTouchRadius, motion.touchRadius);
      gl.uniform1f(uniforms.uScatterStrength, motion.scatterStrength);
      gl.uniform1f(uniforms.uReturnSpeed, motion.returnSpeed);
      gl.uniform1f(uniforms.uScatterAge, forceStill ? -1.0 : scatterAge);
      gl.uniform2f(uniforms.uParallax, forceStill ? 0.0 : parallaxX, forceStill ? 0.0 : parallaxY);

      gl.uniform4fv(uniforms.uTrailPts, trailPts);
      gl.uniform2fv(uniforms.uTrailVel, trailVel);
      gl.uniform4fv(uniforms.uRipples, ripples);
      gl.uniform4fv(uniforms.uHolds, holds);

      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, particleCount);
      gl.bindVertexArray(null);
    }

    function step(now) {
      rafId = 0;
      if (disposed || contextLost || tabHidden) return;

      // Frame-rate independent delta (clamped to avoid huge jumps after stalls)
      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) * 0.001));
      lastFrameTime = now;

      if (!stillMode) {
        simTime += dt;
        formElapsed += dt;
        if (scatterAge >= 0) {
          scatterAge += dt;
          if (scatterAge > 5.0) scatterAge = -1.0;
        }
      }

      // Advance trail impulse ages (O(36))
      let anyTrail = false;
      for (let i = 0; i < TRAIL_LEN; i++) {
        const ageIdx = i * 4 + 3;
        if (trailPts[ageIdx] < 5.6) {
          trailPts[ageIdx] += dt;
          if (trailPts[ageIdx] < 5.6) anyTrail = true;
        }
      }
      hasActiveTrail = anyTrail;

      // Advance tap ripples (O(6))
      let anyRipple = false;
      for (let i = 0; i < RIPPLE_LEN; i++) {
        const ageIdx = i * 4 + 2;
        if (ripples[ageIdx] < 2.3) {
          ripples[ageIdx] += dt;
          if (ripples[ageIdx] < 2.3) anyRipple = true;
        }
      }
      hasActiveRipple = anyRipple;

      // Smooth press-and-hold vortex blend in/out (O(4))
      let anyHold = false;
      for (let i = 0; i < HOLD_LEN; i++) {
        const bIdx = i * 4 + 2;
        const tIdx = i * 4 + 3;
        const target = holdActive[i] ? 1.0 : 0.0;
        const rate = holdActive[i] ? 3.2 : 1.9;
        holds[bIdx] += (target - holds[bIdx]) * (1 - Math.exp(-rate * dt));
        if (holds[bIdx] < 0.002 && !holdActive[i]) {
          holds[bIdx] = 0;
        } else {
          holds[tIdx] += dt;
          anyHold = true;
        }
      }

      // Exponentially smooth depth parallax
      const pLerp = 1 - Math.exp(-5.0 * dt);
      parallaxX += (parallaxTargetX - parallaxX) * pLerp;
      parallaxY += (parallaxTargetY - parallaxY) * pLerp;
      const hasParallax = Math.abs(parallaxX - parallaxTargetX) > 0.002 || Math.abs(parallaxY - parallaxTargetY) > 0.002;

      const isForming = !stillMode && formElapsed < 2.6;
      const isScattering = !stillMode && scatterAge >= 0;
      const hasWind = !stillMode && motion.windStrength > 0.001;
      const shouldKeepAnimating = !stillMode && (isForming || isScattering || hasActiveTrail || hasActiveRipple || anyHold || hasParallax || (hasWind && !isSoftwareGl));

      if (needsDraw || isForming || isScattering || hasActiveTrail || hasActiveRipple || anyHold || hasParallax || (hasWind && !isSoftwareGl)) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        drawPass(canvas.width, canvas.height, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height, false, 0.88);
        needsDraw = false;

        // Track FPS + automatic quality governor on real GPUs
        fpsAccum += dt;
        fpsFrames++;
        if (qualityCooldown > 0) qualityCooldown -= dt;
        if (fpsAccum >= 0.45) {
          const fps = Math.round(fpsFrames / fpsAccum);
          if (cb.onFps) cb.onFps(fps);
          if (!isSoftwareGl && !stillMode && qualityCooldown <= 0) {
            if (fps < 28) {
              lowFpsStreak += fpsAccum;
              if (lowFpsStreak >= 2.2) {
                const action = root.GlyphCore.computeQualityAction(fps, dprCap, particleCount, isSoftwareGl);
                if (action.action === 'lower-dpr') {
                  dprCap = action.nextDpr;
                  resize();
                  if (cb.onQualityChange) cb.onQualityChange('Lowered render scale to keep motion smooth.');
                } else if (action.action === 'lower-particles' && cb.onLowerParticles) {
                  cb.onLowerParticles(action.nextCount);
                }
                lowFpsStreak = 0;
                qualityCooldown = 3.5;
              }
            } else {
              lowFpsStreak = Math.max(0, lowFpsStreak - fpsAccum);
            }
          }
          fpsAccum = 0;
          fpsFrames = 0;
        }
      } else if (stillMode && cb.onFps) {
        cb.onFps(0);
      }

      if (shouldKeepAnimating) {
        rafId = requestAnimationFrame(step);
      }
    }

    function ensureLoop() {
      if (rafId || disposed || contextLost || tabHidden) return;
      lastFrameTime = performance.now();
      rafId = requestAnimationFrame(step);
    }

    function handleVisibilityChange() {
      tabHidden = Boolean(document.hidden);
      if (tabHidden) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        lastFrameTime = performance.now();
        needsDraw = true;
        ensureLoop();
      }
    }

    /**
     * Render crisp high-resolution still PNG via offscreen FBO tiling.
     * ALWAYS forces clean settled exact positions (forceStill = true).
     */
    function renderTiledExport(scaleMultiplier) {
      if (contextLost || particleCount <= 0) {
        throw new Error('Renderer is not ready for export.');
      }

      const scale = scaleMultiplier || 2;
      const baseLongEdge = 1600;
      const outW = portraitAspect >= 1
        ? Math.round(baseLongEdge * scale)
        : Math.round(baseLongEdge * portraitAspect * scale);
      const outH = portraitAspect >= 1
        ? Math.round((baseLongEdge / portraitAspect) * scale)
        : Math.round(baseLongEdge * scale);

      const safeTile = Math.min(2048, maxRenderSize);
      const plan = root.GlyphCore.computeTilePlan(outW, outH, safeTile);

      const finalCanvas = document.createElement('canvas');
      finalCanvas.width = plan.totalWidth;
      finalCanvas.height = plan.totalHeight;
      const outCtx = finalCanvas.getContext('2d');
      outCtx.clearRect(0, 0, plan.totalWidth, plan.totalHeight);

      const fbo = gl.createFramebuffer();
      const rb = gl.createRenderbuffer();
      const pixelCache = new Map();

      try {
        for (let i = 0; i < plan.tiles.length; i++) {
          const tile = plan.tiles[i];

          gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
          gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
          gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, tile.width, tile.height);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);

          if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
            throw new Error('Offscreen export framebuffer is incomplete.');
          }

          // forceStill = true guarantees exact settled positions with zero wind/touch/parallax
          drawPass(
            tile.width,
            tile.height,
            plan.totalWidth,
            plan.totalHeight,
            tile.x,
            tile.y,
            tile.width,
            tile.height,
            true,
            0.94
          );

          const key = tile.width + 'x' + tile.height;
          let pixels = pixelCache.get(key);
          if (!pixels) {
            pixels = new Uint8Array(tile.width * tile.height * 4);
            pixelCache.set(key, pixels);
          }
          gl.readPixels(0, 0, tile.width, tile.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

          const imgData = outCtx.createImageData(tile.width, tile.height);
          const dst = imgData.data;
          const rowBytes = tile.width * 4;
          for (let y = 0; y < tile.height; y++) {
            const srcRow = (tile.height - 1 - y) * rowBytes;
            const dstRow = y * rowBytes;
            for (let x = 0; x < rowBytes; x += 4) {
              const a = pixels[srcRow + x + 3];
              if (a === 0) {
                dst[dstRow + x] = 0;
                dst[dstRow + x + 1] = 0;
                dst[dstRow + x + 2] = 0;
                dst[dstRow + x + 3] = 0;
              } else if (a === 255) {
                dst[dstRow + x] = pixels[srcRow + x];
                dst[dstRow + x + 1] = pixels[srcRow + x + 1];
                dst[dstRow + x + 2] = pixels[srcRow + x + 2];
                dst[dstRow + x + 3] = 255;
              } else {
                const inv = 255 / a;
                dst[dstRow + x] = Math.min(255, Math.round(pixels[srcRow + x] * inv));
                dst[dstRow + x + 1] = Math.min(255, Math.round(pixels[srcRow + x + 1] * inv));
                dst[dstRow + x + 2] = Math.min(255, Math.round(pixels[srcRow + x + 2] * inv));
                dst[dstRow + x + 3] = a;
              }
            }
          }

          const dstY = plan.totalHeight - tile.y - tile.height;
          outCtx.putImageData(imgData, tile.x, dstY);
        }
      } finally {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteRenderbuffer(rb);
        gl.deleteFramebuffer(fbo);
      }

      needsDraw = true;
      ensureLoop();

      return {
        canvas: finalCanvas,
        width: plan.totalWidth,
        height: plan.totalHeight,
        tileCount: plan.tiles.length,
      };
    }

    function handleContextLost(e) {
      e.preventDefault();
      contextLost = true;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (cb.onContextLost) cb.onContextLost();
    }

    function handleContextRestored() {
      contextLost = false;
      try {
        initGlResources();
        if (lastAtlas) uploadAtlas(lastAtlas);
        if (lastParticles) uploadParticles(lastParticles, 'none');
        if (cb.onContextRestored) cb.onContextRestored();
      } catch (err) {
        if (cb.onError) cb.onError(err.message || 'Failed to restore WebGL2 context.');
      }
    }

    canvas.addEventListener('webglcontextlost', handleContextLost, false);
    canvas.addEventListener('webglcontextrestored', handleContextRestored, false);
    document.addEventListener('visibilitychange', handleVisibilityChange, false);

    resize();

    return {
      isSoftwareGl,
      maxRenderSize,
      resize,
      uploadAtlas,
      uploadParticles,
      setBackground,
      setCharScale,
      setMotionConfig,
      setStillMode,
      replay,
      triggerScatter,
      pushSwipeSegment,
      setParallaxPointer,
      clearParallax,
      triggerRipple,
      setHold,
      releaseHold,
      // Back-compat helper
      pushPointer: (x, y, s) => pushSwipeSegment(null, null, x, y, 0.016, s),
      clearPointer: clearParallax,
      renderTiledExport,
      getParticleCount: () => particleCount,
      getActiveState: () => ({
        formElapsed,
        scatterAge,
        hasActiveTrail,
        hasActiveRipple,
        stillMode,
        windStrength: motion.windStrength,
        parallax: [parallaxX, parallaxY],
      }),
      dispose: () => {
        disposed = true;
        if (rafId) cancelAnimationFrame(rafId);
        canvas.removeEventListener('webglcontextlost', handleContextLost);
        canvas.removeEventListener('webglcontextrestored', handleContextRestored);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      },
    };
  }

  root.GlyphRenderer = {
    createRenderer,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
