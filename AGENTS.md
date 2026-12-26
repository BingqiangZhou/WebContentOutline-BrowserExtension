# AGENTS.md

This file provides guidance to AI coding agents when working with code in this repository.

## Project Overview

Web TOC Assistant (网页目录助手) is a Chromium Manifest V3 browser extension (Chrome & Edge, 102+) that generates an interactive floating table of contents for any webpage or AI chat window using a clean 3-pillar model:
1. Automatic H1–H6 + ARIA heading detection (on by default, scoped to the detected content region)
2. 1-click visual picking for custom items (e.g., AI chat user prompts), merged cleanly with H1–H6 sub-headings
3. Optional visual area scoping (`scopeSelector`) to isolate conversation/content regions from sidebars

**Key characteristics:**
- WXT-managed Chromium Manifest V3 architecture with runtime-registered content scripts
- Pure TypeScript and CSS built by WXT/Vite (native `chrome.*` Promise APIs across all contexts)
- Closed Shadow DOM UI with Frosted Indigo design tokens (`:host { all: initial; }` + zero-specificity `:where(...)` UA reset)
- Per-site opt-in enable/disable state stored in `chrome.storage.local`

## Installation and Development

**Do not develop directly on `main`.** Use the `dev` branch for ongoing development, or create feature branches from `dev`. The `main` branch is reserved for releases only.

**Build & packaging**:
- `npm run lint` — runs ESLint (`eslint.config.mjs`) across `src/`, `entrypoints/`, and `checks/`.
- `npm run build` — runs `npm run lint`, `tsc --noEmit`, Vitest unit tests, and WXT Chromium MV3 build (`.output/chrome-mv3`).
- `npm run release:build` — runs `npm run build` and zips `.output/webtoc-assistant-v<version>[-branch].zip`.
- Load `.output/chrome-mv3` in Developer Mode (`chrome://extensions/` or `edge://extensions/`).

### Testing
- **Unit tests**: `npm run test` runs native Vitest TypeScript suites in `checks/*.test.ts` (direct ESM imports with lightweight DOM/Chrome mocks in `checks/test-env.ts`).
- **Real-browser smoke tests**: `npm run test:browser` (`tests/browser-smoke/run.mjs`) loads the built `.output/chrome-mv3` extension into Playwright Chromium, inspects the closed Shadow DOM over CDP, and verifies onboarding, article content-region filtering, 3-pillar visual picking across 5 AI chat DOM snapshots (+ streaming append & area scoping), the single-row direct toolbar, and full teardown.
- **CI**: `.github/workflows/ci.yml` runs `npm run build` on every push to `dev`/`main` and on pull requests.

## Architecture

### Entrypoints & Dependency Graph

All three WXT entrypoints are thin wrappers delegating to directly testable ESM modules in `src/`:

```
entrypoints/background.ts          → src/background.ts
                                      └── src/shared/primitives.ts, src/shared/messages.ts, src/utils/constants.ts

entrypoints/options/main.ts        → src/options.ts
                                      └── src/shared/messages.ts

entrypoints/toc.content/index.ts   → src/content.ts
                                      └── src/core/toc-app.ts
                                            ├── src/utils/toc-builder.ts → dom-utils.ts, content-region.ts
                                            ├── src/utils/smart-selector.ts → css-selector.ts, core-utils.ts
                                            ├── src/utils/chat-signals.ts, storage.ts, toast.ts
                                            ├── src/ui/shadow-root.ts (closed Shadow DOM + CSS + theme resolution)
                                            ├── src/ui/edge-dock.ts, floating-panel.ts, element-picker.ts, overlay-dialog.ts
                                            ├── src/core/config-manager.ts → overlay-dialog.ts
                                            ├── src/core/rebuild-scheduler.ts → dom-watcher.ts, url-monitor.ts, chat-signals.ts
                                            ├── src/core/active-item-tracker.ts (scroll/resize rAF geometry tracker)
                                            └── src/core/nav-lock.ts
```

### Window Globals

| Global | Purpose |
|--------|---------|
| `window.__TOC_ASSISTANT_LOADED__` | Reinjection guard (prevents double-initialization) |
| `window.__TOC_ASSISTANT_CLEANUP__` | Disposal hook for dev reload/reinjection |

### Core Subsystems

1. **Background Service Worker (`src/background.ts`)**
   - Manages per-site opt-in enable state in `chrome.storage.local` → `tocSiteEnabledMap` (explicit `true` enables a site; absent/`false` = disabled) with a generation-guarded read cache.
   - Injects `content-scripts/toc.js` dynamically via `chrome.scripting.executeScript` (stylesheet `entrypoints/toc.content/style.css` is Vite-inlined via `?inline` and injected synchronously into the closed shadow root — zero `web_accessible_resources`).
   - Opens `options.html` on fresh install (`reason === 'install'`).
   - Serializes all storage writes via `TOC_MESSAGE` (`src/shared/messages.ts`) and `serializedWrite` (`src/shared/primitives.ts`).
   - Enforces sender binding: content scripts may only mutate their own site's state/config; extension pages (`isFromExtensionPage`) may target any site.

2. **Site Configuration (`src/core/config-manager.ts`, `src/shared/primitives.ts`)**
   - CSS-only 3-pillar schema per site: up to 1 picked CSS selector (`selectors: [{ type: 'css', expr }]`) + optional `scopeSelector` (legacy fields & non-CSS selectors in older backups are cleanly ignored on normalize).
   - Broad CSS wildcards (`*`, `html *`, `body *`, `div *`, `:root *`) are rejected consistently by `isHighRiskBroadCssSelector()` (`primitives.ts`) and `isValidCssSelector()` (`core-utils.ts`).

3. **TOC Building (`src/utils/toc-builder.ts`, `src/utils/content-region.ts`, `src/utils/dom-utils.ts`)**
   - Chunked async build with `AbortSignal` cancellation, visibility/clipping filtering, bounded text extraction, nested/mirror deduplication, and bounded open Shadow DOM + rendered same-origin iframe traversal.
   - Explicit `scopeSelector` strictly scopes collection; otherwise falls back to 4-layer `detectContentRegion()`.

4. **Dynamic Updates & Reading Position**
   - `dom-watcher.ts` — MutationObserver with 500-record scan cap; reacts only to mutations touching headings, live custom selectors (`getSelectors()`), or the scope container (`getScopeSelector()`), failing open on invalid selectors.
   - `url-monitor.ts` — Chromium 102+ Navigation API (`navigatesuccess`) + visibility-aware 3s poll fallback.
   - `rebuild-scheduler.ts` — 400ms debounce (1200ms while streaming), 3s pinned max-wait, nav-lock deferral, in-flight queueing, and a 5-failure circuit breaker with 30s half-open recovery probe.
   - `active-item-tracker.ts` — Single scroll/resize rAF geometry tracker (`selectActiveByPosition`, top 35% viewport threshold) supporting both window scroll and nested SPA scroll containers.

5. **Closed Shadow DOM & Theming (`src/ui/shadow-root.ts`, `entrypoints/toc.content/style.css`)**
   - All in-page UI mounts inside a single closed Shadow DOM root (`getTocShadowRootSync()`).
   - Disabling a site tears down the shadow host completely; late toasts/dialogs arriving after teardown (`isTocShadowRootTornDown()`) are dropped.
   - `shadow-root.ts` and `src/options.ts` resolve `'system' | 'light' | 'dark' | 'auto'` onto explicit `data-toc-theme` / `data-theme` attributes (`light` / `dark`), keeping a single authoritative dark-theme token block in CSS.
   - `@media (prefers-reduced-motion: reduce)` MUST stay the last block in `entrypoints/toc.content/style.css`.

### Storage Schema

```json
{
  "tocConfigs": [
    {
      "urlPattern": "https://example.com/*",
      "selectors": [{ "type": "css", "expr": "[data-message-author-role=\"user\"]" }],
      "scopeSelector": "main",
      "updatedAt": 1700000000000
    }
  ],
  "tocSiteEnabledMap": { "https://example.com": true },
  "tocBadgePosMap": {
    "example.com": { "x": 1920, "y": 300, "anchorX": "right", "pinned": false, "listHidden": false }
  },
  "tocPrefs": {
    "theme": "system",
    "defaultSide": "right",
    "maxHeadingLevel": 6,
    "panelWidth": 320,
    "promptsOnly": false,
    "defaultPinned": false
  }
}
```

## Manifest V3 & Locales

- `permissions`: `["storage", "scripting"]` (no `tabs` permission).
- `host_permissions`: `["http://*/*", "https://*/*"]`.
- `minimum_chrome_version`: `"102"`.
- `default_locale`: `"en"` — user-facing strings must be maintained in parity across `public/_locales/en/messages.json` and `public/_locales/zh_CN/messages.json` (enforced by `checks/repo-assets.test.ts`).

## Branding & Store Assets

`public/icons/` is the single source of truth for extension icons. Run `npm run assets:brand` to regenerate icons (written directly to `public/icons/`) and Chrome/Edge store promotional assets in `branding/assets/`.

## Working Documents & Project Skills

- Local-only working docs live in `docs/superpowers/` (gitignored — do NOT commit).
- Project skills in `.claude/skills/`: `release` and `description`.
