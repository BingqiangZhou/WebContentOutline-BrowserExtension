No user account or login is required. The extension is disabled by default after installation — nothing appears on any page until the user enables it for a site via the toolbar icon or the Options page (opened once on fresh install).

## Testing Steps

1. On fresh install, the Options page opens automatically with a 3-step quick-start guide, one-click "Enable" buttons for popular AI chat sites (ChatGPT, Claude, Gemini, DeepSeek, etc.), global preferences, per-site activation/selector management, and local JSON backup export/import.

2. Open a content-heavy page (e.g. https://en.wikipedia.org/wiki/Google).

3. Click the extension icon in the browser toolbar — this enables the TOC for the current site. The transparent white-document icon turns black (enabled), and an edge-docked outline preview appears on the right edge of the viewport.

4. Hover over the outline bars to expand the Table of Contents panel. Click any TOC item to scroll to that section; the active heading highlights as you scroll. Use the panel's single-row top toolbar to pin the panel open, minimize/restore the outline list, switch left/right side, drag vertically, launch the element picker, open Site Configuration, or refresh.

5. Click the toolbar icon again to disable — the icon turns gray and the extension removes its closed Shadow DOM host completely.

6. Per-site toggle: The extension can be enabled/disabled independently on each website. Known AI chat sites that are still disabled show a subtle `+` badge on the toolbar icon to indicate one-click activation. State persists across page reloads.

## Key Features to Verify

- Auto-generated TOC from page headings (h1–h6) with collapsible hierarchy and AI chat conversation turns (plus prompts-only toggle)
- Edge Dock as the single UI mode, isolated inside a closed Shadow DOM root
- Hover-to-expand preview, pin/unpin panel, hide/show list, resizable width, left/right side switching, and vertical repositioning
- Custom CSS/XPath selectors via the visual element picker (in-page top toolbar) or Options page, plus per-site Site Configuration dialog
- Global preferences (theme including page-luminance auto mode, default side, max heading level, default pinned, prompts-only) and local JSON export/import on the Options page
- Works on SPA sites and streaming AI responses (URL and DOM changes are detected automatically)

## Permissions Justification

- storage: Per-site enabled state, selector configs, dock UI state, and global preferences
- scripting: Inject content script dynamically
- host_permissions (http/https): Read DOM headings and render floating UI. No data is collected, transmitted, or sent externally. Zero outbound network requests.

## Dependencies

None. The extension is fully self-contained with no external services, APIs, or accounts.
