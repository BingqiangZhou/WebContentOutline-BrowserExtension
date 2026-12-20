No user account or login is required. The extension is disabled by default after installation — nothing appears on any page until the user enables it for a site via the toolbar icon or the Options page (opened once on fresh install).

## Testing Steps

1. On fresh install, the Options page opens automatically with a 3-step quick-start guide, global preferences (theme, default dock side, max heading level, default pinned, prompts-only default), per-site activation toggles, saved site rules, and local JSON backup export/import.

2. Open a content-heavy page (e.g. https://en.wikipedia.org/wiki/Google).

3. Click the extension icon in the browser toolbar — this enables the TOC for the current site. The transparent outline icon turns solid white/dark (enabled), and an edge-docked outline preview rail appears on the right edge of the viewport.

4. Hover over the outline bars to expand the Table of Contents panel. Click any TOC item to smooth-scroll to that section; the active heading highlights as you scroll. Use the panel's single-row top toolbar to switch left/right side, toggle "Show selected items only" (when custom items are configured), hide/show the outline list, drag vertically via the top bar, launch the visual element picker, open Site Configuration, or pin/unpin the panel. Drag the inner edge of the panel to resize its width.

5. Optional 3-pillar visual picking & area scoping: click the crosshair icon ("Pick Element") in the top toolbar, then click any recurring element (such as a user prompt on an AI chat page or a custom section header). Use ArrowUp/ArrowDown to step parent/child hierarchy, preview live matches (merged with H1–H6 sub-headings), and save. Open "Site Config" (sliders icon) to inspect the 3-pillar status, pick or clear a conversation/content area scope (`scopeSelector`), or clear the site's rules.

6. Click the toolbar icon again to disable — the icon turns gray and the extension removes its closed Shadow DOM host completely.

7. Per-site toggle: The extension can be enabled/disabled independently per website origin, syncs across tabs of the same origin, and persists across page reloads. Clicking the toolbar icon on unsupported browser pages (`chrome://`, `edge://`, etc.) briefly flashes a `!` badge without injecting anything.

## Key Features to Verify

- Automatic H1–H6 and ARIA heading detection (on by default) with collapsible hierarchy and 4-layer automatic content-region detection
- 1-click visual element picker that synthesizes smart CSS selectors for any AI chat window or custom page, merging H1–H6 sub-headings underneath (with a "Selected items only" toggle)
- Optional visual conversation/content area scoping (`scopeSelector`) to strictly exclude sidebar or header headings
- Edge Dock UI isolated inside a closed Shadow DOM root: hover-to-expand preview, pin/unpin panel, hide/show list, resizable width, left/right side switching, and vertical repositioning
- Reliable scroll-position tracking across both window-scrolled documents and nested SPA/chat scroll containers
- Global preferences (theme including page-luminance Match page mode, default side, max heading level, default pinned, prompts-only default) and local JSON export/import on the Options page
- Works on SPA sites and streaming AI responses (Chromium Navigation API + debounced MutationObserver)

## Permissions Justification

- storage: Per-site enabled state, picked CSS selector & optional area scope configs, dock UI state, and global preferences
- scripting: Inject the bundled WXT content script dynamically into user-enabled sites only
- host_permissions (http/https): Read DOM headings and render the floating UI on user-enabled sites. No data is collected, transmitted, or sent externally. Zero outbound network requests.

## Dependencies

None. The extension is fully self-contained with no external services, APIs, or accounts.
