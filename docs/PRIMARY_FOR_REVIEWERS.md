No user account or login is required. The extension is disabled by default after installation — nothing appears on any page until the user enables it for a site via the toolbar icon or the Options page (opened once on fresh install).

## Testing Steps

1. On fresh install, the Options page opens automatically with a 3-step quick-start guide and one-click "Enable" buttons for popular AI chat sites (ChatGPT, Claude, Gemini, DeepSeek, etc.).

2. Open a content-heavy page (e.g. https://en.wikipedia.org/wiki/Google).

3. Click the extension icon in the browser toolbar (or press `Alt+Shift+T`) — this enables the TOC for the current site. The transparent white-document icon turns black (enabled), and an edge-docked outline preview appears on the right edge of the viewport.

4. Hover over the outline bars (or press `Alt+Shift+O`) to expand the Table of Contents panel. For longer outlines (8+ items), type in the built-in filter box to search headings. Click any TOC item to scroll to that section; the active heading highlights as you scroll.

5. Click the toolbar icon again (or press `Alt+Shift+T`) to disable — the icon turns gray and the extension removes its closed Shadow DOM host completely.

6. Per-site toggle: The extension can be enabled/disabled independently on each website. Known AI chat sites that are still disabled show a subtle `+` badge on the toolbar icon to indicate one-click activation. State persists across page reloads.

## Key Features to Verify

- Auto-generated TOC from page headings (h1–h6) and AI chat conversation turns
- In-panel outline search/filter on long outlines (8+ items)
- Keyboard shortcuts (`Alt+Shift+T` toggle site, `Alt+Shift+O` open outline & focus filter)
- Custom CSS/XPath selectors via the element picker or Site Configuration dialog (gear icon)
- Edge Dock as the single UI mode, isolated inside a closed Shadow DOM root
- Collapse/expand panel, vertical dock repositioning by dragging
- Works on SPA sites (URL changes are detected automatically)

## Permissions Justification

- storage: Per-site enabled state and user preferences
- scripting: Inject content script dynamically
- host_permissions (http/https): Read DOM headings and render floating UI. No data is collected, transmitted, or sent externally. Zero outbound network requests.

## Dependencies

None. The extension is fully self-contained with no external services, APIs, or accounts.
