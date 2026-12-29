<div align="center">

# Glyph Portrait

**Turn any picture into a living portrait made of thousands of letters and numbers.**

[![License: PolyForm Noncommercial](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-e8d2a6)](LICENSE)
![WebGL2](https://img.shields.io/badge/WebGL2-GPU%20rendered-blue)
![Dependencies](https://img.shields.io/badge/dependencies-none-brightgreen)

![Glyph Portrait on desktop](docs/desktop.png)

</div>

## Features

- **Adaptive particles:** 5,000 to 200,000 characters, denser where the picture has detail
- **Character sets:** mixed, letters, numbers, binary or your own text
- **Color modes:** original, grayscale, green matrix or a single color
- **Backgrounds:** black, white, custom or transparent, plus plain background removal
- **Motion:** gentle wind, sand-like swipes, tap ripple, press-and-hold swirl and scatter
- **Presets:** Calm, Breeze, Sandstorm and Still
- **Export:** PNG (2× and 4×), SVG and WebM video
- **Private:** your pictures are processed in your browser and never uploaded
- **[✨ Try the live demo](https://zykrave.github.io/glyph-portrait/)**
## Quick start

No install and no build step.

1. Download this repository (**Code → Download ZIP**) and unzip it.
2. Open `index.html` in a modern browser.
3. Drag in a picture, browse for one, or paste it with `Ctrl/Cmd + V`.

## Controls

| Action | Effect |
| --- | --- |
| Swipe (mouse or finger) | Part the particles like sand |
| Click or tap | Send a ripple |
| Press and hold | Swirl the particles |
| `R` | Replay the formation |
| `S` | Toggle still mode |
| `C` | Show or hide the controls |

## Tips for the best result

- Use a sharp, well-lit picture with a simple background.
- Start at 40,000 particles. Very high counts need a strong GPU.
- On a slow phone, lower the particle count or choose **Still**.

## Requirements

A browser with **WebGL2**. WebM recording depends on browser support.

## Project structure

```
index.html          Page and controls
styles.css          Styling
js/core.js          Image analysis and particle math
js/atlas.js         Character texture atlas
js/renderer.js      WebGL2 rendering and motion
js/export.js        PNG and video export
js/app.js           App logic
js/sample-portrait.js  Built-in sample artwork
tests/              Unit tests
```

## Tests

Requires Node.js 18 or newer.

```bash
npm test
```

## License

Copyright © 2026 [Zykrave](https://github.com/Zykrave).

This project is **source-available** under the [PolyForm Noncommercial License 1.0.0](LICENSE).

- **Allowed:** personal, hobby, study and other noncommercial use, including changes and sharing under the license terms.
- **Not allowed without permission:** commercial use.
- **Commercial licensing:** contact [notgonnause42@gmail.com](mailto:notgonnause42@gmail.com).

The license file is the binding text; this summary is only a guide.
