# Web TOC Assistant

[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Chrome Extension](https://img.shields.io/badge/Chrome-Extension-green.svg)](https://chromewebstore.google.com/detail/fnicpbioofepnfgpdhggjmhjalogbgcn)
[![Edge Extension](https://img.shields.io/badge/Edge-Extension-blue.svg)](https://microsoftedge.microsoft.com/addons/detail/jejjhfkmfdlccdbifpihkepaabcdlijc)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-green.svg)](https://developer.chrome.com/docs/extensions/mv3/)

**[English](README.md)** | [中文](README_CN.md)

An interactive, local-only floating table of contents for **any long webpage** and **any AI chat window** — built for Chrome & Edge (MV3), zero telemetry, opt-in per site.

<p align="left">
  <img src="branding/assets/store-extension-intro-en.png" alt="Web TOC Assistant" width="800"/>
</p>

## 🎬 Quick Start Video

A 40-second product walkthrough with voice-over (AI-generated narration).

https://github.com/user-attachments/assets/8291009c-fabc-4036-8346-91c9175c0d04

## ✨ Key Features

### 🎯 3-Pillar Outline Generation
- **Automatic Headings (H1–H6 + ARIA)**: On by default with collapsible hierarchy, configurable maximum heading depth, and 4-layer automatic content-region detection to exclude navbars/sidebars/footers.
- **1-Click Visual Element Picking**: Works on any AI chat window or custom page with zero hardcoded site adapters — click one prompt or heading and smart selector synthesis automatically picks up every sibling item and merges H1–H6 sub-headings underneath (with a 1-click "Selected items only" toggle).
- **Optional Area Scoping**: Pick a conversation or content container directly in Site Config (or inside the picker preview) to strictly keep sidebar/header headings out.
- **Visibility & Shadow DOM Awareness**: Filters hidden, zero-size, and overflow-clipped elements; traverses open Shadow DOM and rendered same-origin iframes (content scripts run in the top-level frame only — cross-origin iframes and restricted browser pages such as `chrome://`, `edge://`, and extension web stores are not supported).
- **Real-time Updates**: Debounced MutationObserver (400ms normal, 1200ms while streaming) with pinned 3s max-wait, Chromium Navigation API SPA tracking, and a self-recovering circuit breaker.

### 📍 Flexible Frosted Indigo UI
- **Closed Shadow DOM Isolation**: All in-page UI lives inside a closed Shadow DOM root so host-page CSS and scripts cannot interfere.
- **Edge Dock & Live Preview**: Slim outline preview rail docked to the left or right edge, highlighting your live reading position; click any bar to jump directly.
- **Hover Peek, Pin & Minimize**: Hover to expand, pin open while reading, or hide the outline list down to a single slim line.
- **Resizable & Adaptive Themes**: Drag the inner panel edge to resize width; choose Follow system, Light, Dark, or Match page (auto host luminance).
- **Reliable Scroll Tracking**: Live bounding-rect tracking works across both window-scrolled documents and nested SPA/chat scroll containers, with navigation-lock smoothing on click.

### 🌐 Per-Site Opt-In & Options Page
- **Opt-In Per Site**: Nothing is injected until you click the toolbar icon for that site (synced across all tabs of the same origin; disabling tears down the shadow host completely).
- **Options Page & Local Backup**: Manage global preferences, per-site activation, saved site rules, and local JSON export/import.

## 🚀 Installation & Usage

### Method 1: Install from Web Store (Recommended)
1. **Chrome**: Visit [Chrome Web Store](https://chromewebstore.google.com/detail/fnicpbioofepnfgpdhggjmhjalogbgcn)
2. **Edge**: Visit [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/jejjhfkmfdlccdbifpihkepaabcdlijc)
3. Click "Add to Chrome/Edge", then click the toolbar icon on any webpage to enable the TOC for that site.

### Method 2: Load Unpacked Extension (Developer Mode)
1. Clone or download this repository and run `npm install`
2. Run `npm run build` (runs ESLint, typecheck, Vitest unit tests, and WXT Chromium MV3 build into `.output/chrome-mv3`)
3. Open `chrome://extensions/` or `edge://extensions/`, enable **Developer mode**, click **Load unpacked**, and select `.output/chrome-mv3`

### Basic Operations
1. **Enable/Disable**: Click the toolbar icon on any `http(s)` page to enable/disable for that site.
2. **Navigate**: Hover the edge preview rail to expand the TOC, click any item to smooth-scroll, or click the pin icon to keep it open.
3. **Pick Element (AI Chats & Custom Pages)**: Click the crosshair icon in the panel top bar → click a prompt or custom heading (use `ArrowUp`/`ArrowDown` to adjust hierarchy, `Esc` or right-click to cancel) → preview matches and save.
4. **Site Config**: Click the sliders icon in the panel top bar to re-pick custom items, pick/clear the conversation area scope, or clear site rules.

## 🛠️ Architecture & Development

```
├── wxt.config.ts               # WXT Chromium MV3 configuration (minimum Chrome/Edge 102+)
├── entrypoints/                # Thin WXT entrypoints
│   ├── background.ts           # → src/background.ts
│   ├── options/                # → src/options.ts + index.html + style.css
│   └── toc.content/            # → src/content.ts + style.css (runtime-injected)
├── src/
│   ├── background.ts           # Per-site state, dynamic injection, serialized storage writes
│   ├── content.ts              # Content script bootstrap & lifecycle guards
│   ├── options.ts              # Options page logic
│   ├── shared/                 # messages.ts (TOC_MESSAGE), primitives.ts (storage/config normalization)
│   ├── core/                   # toc-app, config-manager, rebuild-scheduler, dom-watcher, url-monitor, active-item-tracker, nav-lock
│   ├── ui/                     # shadow-root, edge-dock, floating-panel, element-picker, overlay-dialog
│   └── utils/                  # toc-builder, content-region, smart-selector, css-selector, dom-utils, core-utils, storage, chat-signals, drag-helper, toast, constants
├── public/                     # Single source of truth for runtime icons & _locales (en, zh_CN)
├── branding/                   # SVG/PNG icon & store promo generators + assets
├── checks/                     # Native Vitest TypeScript unit suites
└── tests/browser-smoke/        # Real-browser Playwright/CDP MV3 smoke tests
```

### Commands
- `npm run dev` / `npm run dev:edge` — start WXT dev mode
- `npm run lint` — run ESLint (`eslint.config.mjs`) across `src/`, `entrypoints/`, and `checks/`
- `npm run typecheck` — TypeScript check (`tsc --noEmit`)
- `npm run test` — run Vitest unit tests (`checks/*.test.ts`)
- `npm run build` — ESLint + typecheck + Vitest + WXT build (`.output/chrome-mv3`)
- `npm run test:browser` — run real-browser Playwright CDP smoke suite against `.output/chrome-mv3`
- `npm run release:build` — build and package `.output/webtoc-assistant-v<version>.zip`
- `npm run assets:brand` — regenerate icons (`public/icons/`) and store visuals (`branding/assets/`)

For detailed architecture conventions, see [`AGENTS.md`](AGENTS.md).

## 📝 Changelog

See [CHANGELOG.md](CHANGELOG.md) ([中文更新日志](CHANGELOG_CN.md)).

## 🙏 Acknowledgements

- **[Smart TOC](https://github.com/FallenMax/smart-toc)** (FallenMax) — inspired Layer 3 ancestor heading scoring in `src/utils/content-region.ts`, extended here with structural density signals and a 4-layer landmark/heuristic/ancestor cascade.
- **[Boilerpipe](https://github.com/kohlschutter/boilerpipe)** (Kohlschütter et al.) — inspired the text-density signal used during content-region re-scoring.
- **[W3C ARIA](https://www.w3.org/WAI/ARIA/)** — `role="heading"`, `aria-level`, `role="log"`, `aria-hidden`, and `aria-expanded` semantics throughout detection and filtering.

## 📄 License

MIT License — see [LICENSE](LICENSE).
