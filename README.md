# Web TOC Assistant

[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Chrome Extension](https://img.shields.io/badge/Chrome-Extension-green.svg)](https://chromewebstore.google.com/detail/fnicpbioofepnfgpdhggjmhjalogbgcn)
[![Edge Extension](https://img.shields.io/badge/Edge-Extension-blue.svg)](https://microsoftedge.microsoft.com/addons/detail/jejjhfkmfdlccdbifpihkepaabcdlijc)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-green.svg)](https://developer.chrome.com/docs/extensions/mv3/)

**[English](README.md)** | [中文](README_CN.md)

An interactive, local-only floating table of contents for **AI chat conversations** (ChatGPT, Claude, Gemini, DeepSeek, Kimi, Perplexity, Grok, Mistral, NotebookLM, Qwen, Doubao, Yuanbao, ChatGLM / Z.ai, Poe, Google AI Studio, Agnes) and **any long webpage** — zero telemetry, opt-in per site.

<p align="left">
  <img src="branding/assets/store-extension-intro-en.png" alt="Web TOC Assistant" width="800"/>
</p>

## ✨ Key Features

### 🎯 TOC Generation
- **Default Header Recognition**: Automatically uses page header structure (h1-h6 tags) with collapsible hierarchy and configurable maximum heading depth
- **Automatic Content Region Detection**: Intelligently identifies the main content area of a page, filtering out navigation bars, sidebars, and footers for more accurate TOC headings
- **Chatbot Page Detection**: Automatically recognizes ChatGPT, Claude, Gemini, DeepSeek, Kimi, Perplexity, Grok, Mistral, NotebookLM, Qwen, Doubao, Yuanbao, ChatGLM / Z.ai, Poe, Google AI Studio, Agnes and other AI chatbot pages, generating conversation-turn-based outlines with a one-click prompts-only filter
- **Enhanced Visibility Detection**: Advanced element filtering using computed styles, bounding rects, and parent clipping detection to ensure only truly visible elements are included
- **Automatic Filtering**: Automatically filters hidden elements (display:none, visibility:hidden, opacity:0), zero-size elements, and overflow-clipped content
- **Custom Selectors & Heading Merge**: Supports CSS and XPath selectors, with an option to also merge page H1–H6 headings as sub-headings beneath picked custom elements
- **Real-time Updates**: Automatically regenerates TOC when page content changes (400ms debounce; 1200ms while a chatbot response is streaming)

### 🎪 Visual Element Picker
- **Hover Highlighting & Hierarchy Adjustment**: Real-time highlighting as you move your mouse, plus `ArrowUp`/`ArrowDown` to step to parent or child elements
- **Smart Selector Generation**: Automatically generates CSS selectors with live match preview and one-click toggle between exact and similar-sibling matching
- **Flexible Config Saving**: Save as site configuration (choose Replace or Append when rules already exist), with an option to include page H1–H6 sub-headings
- **Manual Selector Entry**: Add CSS or XPath selectors by hand on the Options page
- **Automatic Exclusion**: Automatically excludes extension's own UI elements

### 📍 Flexible UI Interaction
- **Edge Dock**: Compact TOC outline preview attached to the left or right viewport edge, with all quick actions integrated into the expanded panel's single-row top toolbar
- **Live Outline Preview**: Collapsed TOC bars reflect heading levels (and respect the prompts-only filter), highlight the current reading position, and navigate directly when clicked
- **Hover Preview, Pin & Minimize**: Hover over the outline bars to expand the TOC inward and move away to collapse; click Pin to keep the panel open while reading, or click Hide List to minimize down to a single edge line
- **Resizable Panel & Themes**: Drag the panel edge to resize its width; choose Follow system, Light, Dark, or Match page (auto page-luminance) theme with matching themed scrollbars
- **Vertical Dragging**: Drag the dock (or the expanded panel's top drag grip) up and down with mouse, touch, or stylus
- **Position & State Memory**: Remembers dock side, vertical position, pinned state, and minimized-list state per domain and constrains the dock after window resize
- **Smooth Scrolling**: Smooth scroll to content when clicking TOC items, with active item auto-scroll inside the panel
- **Empty-page Awareness**: The dock hides itself on pages with no outline content and no custom selectors, and returns as soon as headings appear

### 🔄 Navigation Experience
- **Current Position Highlighting**: Automatically highlights the TOC item corresponding to current reading position (IntersectionObserver)
- **Navigation Locking**: Locks highlighting during user clicks to prevent jumping
- **Navigation Lock Failsafe**: Auto-unlocks after 1s if stuck
- **State Recovery**: Automatically restores highlight state after page changes
- **Anti-Jump Mechanism**: Prevents page jumping during auto-refresh and rebuilds

### ⚙️ Site Configuration Management
- **Wildcard Matching**: URL pattern matching with wildcard support (e.g., `https://example.com/*`)
- **Local Storage**: Configuration, preferences, dock state, and site enable state saved in `chrome.storage.local`
- **In-page Site Config & Options Page**: Review/remove saved selectors, edit URL patterns, toggle per-site options (disable AI chat mode, merge H1–H6 sub-headings), and clear configs in-page; add manual CSS/XPath rules on the Options page
- **Multi-selector Support**: Configure multiple CSS/XPath selectors per site

### 🌐 Multi-site Control
- **Per-site Opt-in & First-Run Guide**: The TOC is off by default; a fresh install opens the Options page with a 3-step quick-start guide and one-click enablement for popular AI chat sites
- **AI Chat Hint Badge**: Known AI chat sites that are not yet enabled display a subtle `+` badge on the toolbar icon so you know one click enables conversation outlines
- **Options Page & Backup**: Review and toggle per-site activation, one-click enable AI chat sites, customize global preferences (theme, default side, max heading level, default pinned, prompts-only), manage selector configs, and export/import local JSON backups (extension details → Extension options)
- **Icon Status Indicator**: The transparent white-document toolbar icon turns black when enabled and gray when disabled
- **Cross-tab Sync**: Automatic state synchronization across tabs of the same site

## 🚀 Installation & Usage

### Installation

#### Method 1: Install from Web Store (Recommended)

1. **Chrome**: Visit [Chrome Web Store](https://chromewebstore.google.com/detail/fnicpbioofepnfgpdhggjmhjalogbgcn)
2. **Edge**: Visit [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/jejjhfkmfdlccdbifpihkepaabcdlijc)
3. Click "Add to Chrome/Edge" to install
4. Visit any webpage and click the toolbar icon to enable the TOC for that site

#### Method 2: Load Unpacked Extension (Developer Mode)

1. Download project files to your local machine
2. Run `npm run build` for Chrome/Edge (`.output/chrome-mv3`) or `npm run build:firefox` for Firefox (`.output/firefox-mv3`)
3. Chrome/Edge: open `chrome://extensions/` or `edge://extensions/`, enable Developer Mode, click "Load unpacked", and select `.output/chrome-mv3`
4. Firefox: open `about:debugging#/runtime/this-firefox`, click "Load Temporary Add-on…", and select `.output/firefox-mv3/manifest.json`
5. Visit any webpage and click the toolbar icon (or use the Options page's one-click AI chat toggles) to enable the TOC for that site

### Basic Operations

#### 1. Enable/Disable Extension

The TOC is **opt-in per site**: it only runs on sites where you have enabled it, so pages are never disturbed until you ask. Click the "Web TOC Assistant" icon in the browser toolbar to enable the TOC for the current site; click again to disable it.

**Effect**:
- Disabled state (default): The transparent white-document icon is gray, and nothing is injected into the page
- Enabled state: Clicking the icon turns it black and shows the edge-docked TOC toolbar on pages with headings (the preference is remembered per site)
- Sync effect: Other tabs of the same site automatically sync state

#### 2. Expand TOC Panel

**How**:
- Desktop: Hover over the outline bars to expand the TOC; move away from both the bars and list to collapse it, or click the Pin button in the panel top toolbar to keep it open
- Minimize: Click the Hide List button in the panel top toolbar to collapse the preview down to a single slim edge line; click again to restore
- Touch devices: Tap the TOC area to toggle a temporary panel, then tap outside to collapse it
- Collapsed state: Click a horizontal outline bar to navigate directly without pinning the panel open

**Default Behavior**:
- Automatically recognizes h1-h6 headers on the page (with collapsible child headings)
- Displays floating panel on left or right side (width adjustable by dragging the inner edge)
- Shows current page content structure

#### 3. Quick Navigation

**How**: Click any item in the TOC

**Effect**:
- Smooth scroll to corresponding content
- Auto-highlight current reading position
- Support keyboard arrow keys for navigation

#### 4. Pick Element (Custom Selector)

**When to use**: Default header recognition is inaccurate, or need to identify other elements

**Steps**:
1. Expand the TOC panel
2. Click the "Pick Element" button in the panel top toolbar
3. Move mouse over the page - target elements will be highlighted (press `ArrowUp`/`ArrowDown` to adjust to parent/child elements)
4. Click the element you want to identify
5. CSS selector is auto-generated with a live match preview; optionally switch between exact/similar match or check "Also include page H1–H6 as sub-headings"
6. Click "Save as Site Config" (or "Replace existing" / "Append" if selectors already exist for this site)

**Notes**:
- Press ESC to cancel pick mode
- Right-click also cancels pick mode
- Auto-cancels after 20 seconds of inactivity
- Won't select extension's own UI elements

#### 5. Manage Site Configuration

**How**: Expand the TOC panel and click the "Site Config" button in the top toolbar

**Functions**:
- View and edit the URL matching pattern (same-origin wildcards supported)
- View, delete individual selectors, or clear current site configuration (with confirmation)
- Toggle per-site options: disable AI chat mode, or merge page H1–H6 sub-headings with custom selectors
- To enter CSS or XPath selectors manually, open the extension Options page

#### 6. Adjust Dock Position

**How**:
- Drag the collapsed edge dock vertically, or drag the grip handle in the expanded panel's top toolbar
- Click the "Move to left side" / "Move to right side" button in the panel top toolbar to switch edges

**Effect**:
- Dock position, side, pinned state, and minimized state are remembered per domain
- Automatically restores on page refresh or next visit
- Keeps the dock attached to the selected edge with safe top and bottom margins
- On window resize, the vertical position is constrained to the visible viewport
- Uses default position if saved position is out of viewport

#### 7. Refresh TOC

**How**: Expand the TOC panel and click the "Refresh" button in the top toolbar

**When to use**:
- After dynamic page content changes
- When suspecting TOC is inaccurate

#### 8. Side Switching

**How**:
- Expand the TOC panel and click the "Move to left side" / "Move to right side" button in the top toolbar

**Effect**:
- The dock moves to the selected side of the viewport
- The side preference is remembered per domain

### Advanced Usage

#### URL Matching Rules

Configuration supports wildcard matching:
- Exact match: `https://example.com/page`
- Domain match: `https://example.com/*`
- Path match: `https://example.com/docs/*`

#### Multi-selector Configuration

You can configure multiple selectors for the same site:
```json
{
  "urlPattern": "https://example.com/*",
  "selectors": [
    { "type": "css", "expr": "h1, h2, h3" },
    { "type": "css", "expr": ".article-title" },
    { "type": "xpath", "expr": "//article//h2" }
  ]
}
```

#### XPath Selectors

For complex page structures, you can use XPath:
- `//article//h2` - All h2 under article
- `//*[@id='main']//h2` - All h2 inside the element with `id="main"`
- `//*[@class='title']` - Any element with class "title"
- `//div[@id='content']//h3` - Headers within specific container

(A bare descendant star — every element of the page — is refused as too broad; a star with a condition, as above, is fine.)

### Advanced Features

#### Edge Dock

**Effect**:
- Hover previews the TOC without changing saved pinned state
- The collapsed outline preview shows up to 12 nearby headings (synced with the prompts-only filter); deeper headings use shorter indented bars
- Clicking a collapsed outline bar navigates directly without pinning the card open
- Moving away from the bars and list restores the collapsed outline automatically (unless pinned)
- Touch devices can temporarily toggle the card and dismiss it by tapping outside
- The expanded panel's single-row top toolbar provides direct actions: pin/unpin, hide/show outline list, prompts/custom-only filter (when applicable), side switching, vertical drag grip, element picker, site configuration, and refresh

## 🛠️ Technical Implementation

### Project Structure

```
├── wxt.config.ts              # WXT and generated Manifest V3 configuration
├── tsconfig.json              # TypeScript configuration
├── vitest.config.ts           # Vitest configuration
├── package.json               # Node.js metadata
├── entrypoints/               # WXT extension entrypoints
│   ├── background.ts          # Background service worker entry
│   ├── options/               # Options page (quick-start, AI chat enable, preferences, sites, selectors, backup)
│   └── toc.content/           # Runtime-registered content script
│       ├── index.ts           # Content script entry
│       └── style.css          # Content script styles
├── icons/                     # Extension icons
│   ├── png/                   # PNG icons (16/32/48/128)
│   │   ├── toc-enabled-*.png  # Enabled state icons
│   │   └── toc-disabled-*.png # Disabled state icons
│   └── svg/                   # SVG source files
├── branding/                  # Brand asset generators and store visual assets
│   ├── scripts/               # SVG/PNG icon & promo generators
│   └── assets/                # Brand marks, store promos, and screenshots
├── public/                    # WXT-packaged static assets (icons + _locales — single source)
│   └── _locales/              # Internationalization messages (en, zh_CN)
├── tests/browser-smoke/       # Real-browser Playwright/CDP smoke suite & HTML snapshots
├── src/
│   ├── content.ts             # Content script bootstrap
│   ├── utils/                 # Utility modules
│   │   ├── chatbot-adapters.ts # Declarative per-site AI chat adapter registry & site signatures
│   │   ├── chatbot-detector.ts # Three-layer AI chat detection cascade & streaming probe
│   │   ├── chatbot-toc-builder.ts # Conversation-turn TOC projection & build-signature cache
│   │   ├── constants.ts       # Storage keys, UI constants
│   │   ├── core-utils.ts      # Type checks, i18n, validation
│   │   ├── storage.ts         # Storage I/O and normalization
│   │   └── toc-builder.ts     # TOC building logic
│   ├── shared/                # Shared between contexts
│   │   └── primitives.ts      # Shared storage, config, and UI state utilities
│   ├── ui/                    # UI components
│   │   ├── edge-dock.ts       # Edge-docked outline preview, hover-to-expand, pinned & minimized states
│   │   ├── element-picker.ts  # Visual element picker with hierarchy adjustment & live preview
│   │   └── floating-panel.ts  # TOC list card, single-row top action toolbar, collapsible hierarchy & resize handle
│   └── core/                  # Core logic
│       ├── config-manager.ts  # Configuration management
│       ├── dom-watcher.ts     # MutationObserver wrapper
│       ├── url-monitor.ts     # URL/hash change monitor
│       ├── rebuild-scheduler.ts # Rebuild scheduling & coordination
│       ├── nav-lock.ts        # Navigation lock (holds the highlight during click-to-scroll)
│       ├── active-item-tracker.ts # Reading-position observer
│       └── toc-app.ts         # Main application orchestrator
├── docs/                      # Documentation assets
│   ├── PRIVACY_POLICY.md      # Privacy policy
│   └── descriptions/          # Screenshots & store descriptions
├── LICENSE                    # MIT
├── AGENTS.md                  # AI coding agent development guide
└── README_CN.md               # Chinese version (中文版)
```

### Brand Assets

Run `npm run assets:brand` to regenerate the 1.0 transparent white-document icon set and bilingual Chrome Web Store visual assets. Runtime icon sources are written under `icons/` and mirrored into `public/icons/` for WXT packaging. The generated package also includes master SVG marks, 440×280 small promotional tiles, 1400×560 marquee tiles, and 1280×800 screenshot cover images under `branding/assets/`.

### Core Technologies

- **Runtime**: Chrome, Edge, and Firefox (Manifest V3)
- **Extension Standard**: Manifest V3
- **Language**: Vanilla TypeScript + CSS3 (built by WXT/Vite)
- **Storage**: `browser.storage.local` / Chromium extension storage
- **Permissions**: `storage`, `scripting`
- **Host Permissions**: `http://*/*`, `https://*/*` (required — granted at install so the TOC can read any page you enable it on; no per-site permission prompt)

### Architecture

**WXT + TypeScript**: WXT generates the Manifest V3 package, bundles the runtime-registered content script, and outputs the unpacked extension under `.output/chrome-mv3`.

**Content Script Dependency Graph**:
```
entrypoints/toc.content/index.ts (runtime content script)
  ├── src/content.ts (bootstrap)
  ├── src/utils/toc-utils.ts (barrel re-export of all utils)
  └── src/core/toc-app.ts (orchestrator)
        ├── ui/ components (edge-dock, element-picker, floating-panel)
        ├── core/config-manager.ts → ui/overlay-dialog.ts → focus-trap.ts
        └── core/rebuild-scheduler.ts → dom-watcher.ts, url-monitor.ts
```

**Background Script**: `entrypoints/background.ts` uses WXT's `browser` API wrapper and dynamically injects `content-scripts/toc.js` only for enabled origins. The content script loads `content-scripts/toc.css` itself, into its own closed shadow root.

**Shared Primitives**: `src/shared/primitives.ts` is imported directly by both WXT entrypoints and content modules.

### Key Algorithms

- **Element Deduplication**: Set-based O(n) dedup preserving first-occurrence order
- **Tiered Visibility Filtering**: Three-phase check — cheap DOM checks first, then style/geometry, then parent clipping — with short-circuit at item limit
- **Hidden Element Filtering**: Checks `display:none`, `visibility:hidden`, `opacity:0`, zero dimensions
- **Debounced Rebuild**: MutationObserver + fixed debounce (400ms normal, 1200ms during streaming) to avoid frequent updates
- **Selector Generation**: Prioritizes class selector, falls back to path selector
- **Navigation Lock**: Locks IntersectionObserver during user clicks to prevent jumping
- **Navigation Lock Failsafe**: Auto-unlocks after 1s if stuck (`NAV_LOCK_MS`; the panel may unlock earlier once scrolling stops)
- **Animation Frame Management**: Schedules and cleans up requestAnimationFrame callbacks
- **Storage Quota Handling**: Auto-prunes old data when quota exceeded
- **Serialized Config Writes**: Applies selector changes in the background service worker with validation and serialized storage writes

## 📖 Configuration Format

Site configuration is stored in `chrome.storage.local`:

```json
{
  "tocConfigs": [
    {
      "urlPattern": "https://example.com/*",
      "selectors": [
        { "type": "css", "expr": "h1, h2, h3, h4, h5, h6" },
        { "type": "css", "expr": ".article-title, .section-header" },
        { "type": "xpath", "expr": "//article//h2[@class='title']" }
      ],
      "disableChatbot": false,
      "includeHeadings": false
    }
  ],
  "tocSiteEnabledMap": {
    "https://example.com": true,
    "https://another.com": false
  },
  "tocBadgePosMap": {
    "example.com": { "x": 100, "y": 200, "anchorX": "right", "pinned": false, "listHidden": false }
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

**Field Description**:
- `urlPattern`: URL matching pattern with `*` wildcard support
- `selectors`: Selector array, supports mixing CSS and XPath
- `disableChatbot` / `includeHeadings`: Optional per-site flags to opt out of AI chat detection or merge page H1–H6 headings beneath custom selector items
- `tocSiteEnabledMap`: Per-site opt-in map — only an explicit `true` enables a site; an absent entry means disabled
- `tocBadgePosMap`: Dock anchor position and UI state per domain — `x`, `y`, `anchorX` (`left` or `right`), `pinned`, and `listHidden`. The dock's side lives here, not in `tocConfigs`
- `tocPrefs`: Global preferences (`theme`: `system`/`light`/`dark`/`auto`, `defaultSide`, `maxHeadingLevel`, `panelWidth`, `promptsOnly`, `defaultPinned`)

## 🎯 Use Cases

| Scenario | Description | Benefit |
|----------|-------------|---------|
| 📚 **Technical Docs** | Long API docs, tutorials | Quick chapter navigation, improved lookup efficiency |
| 📝 **Blog Posts** | Long articles, in-depth analysis | Clear article structure, easy skimming |
| 🌐 **Forum Threads** | Long posts, discussions | Quickly find points of interest |
| 📖 **Online Tutorials** | Step-by-step tutorials, courses | Navigate learning progress step by step |
| 🔍 **Research Materials** | Academic papers, reports | Improved information retrieval and reading efficiency |

## 🔧 FAQ

### Q: Can't see the "TOC" button?
**A:** Check the following:
1. Confirm extension is properly installed and enabled
2. Click toolbar icon to confirm current site is enabled
3. Confirm page protocol is http or https (file:// not supported)
4. Try refreshing the page

### Q: TOC is empty or inaccurate?
**A:** Extension defaults to recognizing h1-h6 tags. If page structure is special:
1. Use "Pick Element" feature to configure appropriate selectors for the site
2. Click "Refresh" to re-scan the page
3. Try using XPath selectors for more precise matching

### Q: TOC highlight jumps or out of sync?
**A:** This is normal debouncing behavior:
1. Highlight auto-corrects after scrolling stops
2. Clicking TOC items locks navigation to prevent jumping
3. Page content changes trigger re-scanning

### Q: Dock position wrong or missing?
**A:**
1. Drag the edge dock vertically to a suitable position; it auto-saves
2. Uses default position if saved position is out of viewport
3. Clearing browser cache may reset position

### Q: Configuration not taking effect?
**A:**
1. Check if URL matching rules are correct
2. Confirm selector syntax is correct
3. Try refreshing page or reloading extension

### Q: Extension not working on a specific website?
**A:**
1. Some websites may have CSP (Content Security Policy) restrictions
2. Shadow DOM usage may cause selector failures
3. Try using XPath selectors

## 🔧 Development Guide

### Build & Packaging
Source code is built by WXT:
- Edit TypeScript/CSS files directly; WXT/Vite resolves ESM imports at build time
- Run `npm run typecheck` for TypeScript validation
- Run `npm run test` for Vitest checks
- Run `npm run build` to build the extension. For release packaging, use `npm run release:build` which also creates a zip in `.output/`.
- Load `.output/chrome-mv3` in Developer Mode. The project root is source code, not a runnable unpacked extension directory.

### Debugging
1. **Background Page**: Click "Service Worker" at `edge://extensions/` to view background logs
2. **Content Script**: Press F12 on target webpage to view Console logs
3. **Storage View**: View `chrome.storage.local` in DevTools > Application > Storage

### Adding New Features
1. Create new file in appropriate module directory (`utils/`, `ui/`, `core/`, `shared/`)
2. Use `export` for the module's public API
3. `import` from the module wherever needed (WXT/Vite resolves at build time)
4. If it's a utility, consider adding to `utils/toc-utils.ts` barrel re-export

For detailed technical documentation, see [`AGENTS.md`](AGENTS.md).

## 🤝 Contributing

Issues and Pull Requests are welcome!

1. Fork this project
2. Create feature branch: `git checkout -b feature/new-feature`
3. Commit changes: `git commit -m 'Add new feature'`
4. Push branch: `git push origin feature/new-feature`
5. Create Pull Request

## 🗺️ Roadmap

### ✅ v2.0 — Pure Local, Deterministic Architecture

In December 2026, we formally archived the earlier on-device LLM/Prompt API v2.0 draft and committed to a **pure local, deterministic** architecture:

- **Zero Network & Zero Hardware Gate**: Instant outline generation with no cloud APIs, no API keys, and no heavy on-device model downloads.
- **Full AI Chat & Webpage Coverage**: Declarative adapters for 16+ AI chat platforms + 3-layer automatic detection cascade, collapsible `H1–H6` hierarchy, enhanced visual element picker, and CSS/XPath selectors.
- **Clean, Opt-In UX**: Per-site opt-in activation, first-run onboarding, single-row panel top toolbar (pin, hide list, prompts-only filter, side switch, resize), adaptive themes, local JSON backup, and Chrome / Edge / Firefox MV3 support.

### 🔭 Future Exploration

- Expanding declarative AI chat platform adapters and DOM-change resilience
- Further polish for multi-browser compatibility and real-browser regression coverage
- Any future AI-assisted enhancement would only be considered after proving clear net benefit over deterministic heuristics in offline evaluation, while keeping local-only privacy guarantees intact

📄 Archived 2026-06 AI-only draft & product direction decision: [v2 Roadmap (Archived)](docs/v2-roadmap.md)

## 📝 Changelog

See [CHANGELOG.md](CHANGELOG.md) for version history and updates. [中文更新日志](CHANGELOG_CN.md)

## 🙏 Acknowledgements

This project's automatic content detection stands on the shoulders of prior work. Below is what we referenced, which feature borrows it, and how we extended it.

- **[Smart TOC](https://github.com/FallenMax/smart-toc)** (FallenMax) — *Main-content detection, Layer 3 ancestor scoring (`src/utils/content-region.ts`).* We adapted Smart TOC's core idea: score each heading's ancestor elements (tag weight × distance decay, accumulated) to locate the article container. **Our extensions:** Smart TOC re-scores its top-5 candidates by `scrollHeight² / linkCount` alone; we re-score the top-5 with additional structural signals — viewport-width ratio, heading density, link-density penalty, text density, height ratio, and horizontal centering, plus a −500 penalty for `body`/`html`. We also wrap it in a 4-layer cascade (landmarks → class heuristics → ancestor scoring → whole-document fallback) rather than a single strategy, sample up to 100 headings with ancestor depth ≤ 6, and cache the result per URL with disconnect-invalidation.

- **[Boilerpipe](https://github.com/kohlschutter/boilerpipe)** (Kohlschütter et al.) — *Content-vs-navigation scoring (same Layer 3 re-scoring).* We adopted Boilerpipe's text-density finding — a text density below ~10.5 typically indicates boilerplate (nav / ads / sidebar). **Our approach:** rather than running the full Boilerpipe pipeline, we lift only this threshold as one feature among several in the candidate re-scoring, so a container must look like content across multiple signals at once.

- **[W3C ARIA](https://www.w3.org/WAI/ARIA/)** — *Detection and filtering across the codebase.* We rely on standard ARIA semantics rather than HTML tags alone: `role="log"` / `aria-live` (ARIA23) drive live-chat detection in `src/utils/chatbot-detector.ts`; `role="heading"` and `aria-level` determine TOC levels (with `aria-level` taking precedence over the tag name in `src/utils/toc-builder.ts`); `aria-hidden` and `aria-expanded` feed visibility filtering and DOM-change watching. This is standards-compliant usage (not a modified algorithm) — ARIA lets the extension read structure that heading tags can't express.

## 📄 License

This project is licensed under the MIT License - see [LICENSE](LICENSE) file for details.

---

**If this project helps you, please give it a ⭐ Star!**
