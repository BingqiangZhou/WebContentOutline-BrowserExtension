## Page Instructions

To facilitate the compliance of your extension with the Chrome Web Store Developer Program Policies, you are required to provide the information listed below. The information provided in this form will be shared with the Chrome Web Store team. Please ensure that the information provided is accurate, as it will improve the review time of your extension and decrease the risk of this version being rejected.

## Single purpose

### Left panel instructions

An extension must have a single purpose that is narrow and easy-to-understand. Learn more

### Single purpose description *

```text
Automatically generates an interactive table of contents (TOC) for web pages by scanning DOM heading elements, allowing users to quickly navigate long-form content through an edge-docked outline with click-to-scroll, active heading tracking, and per-site opt-in activation.
```

## Permission justification

### Left panel instructions

A permission is either one of a list of known strings, such as "activeTab", or a match pattern giving access to one or more hosts. Remove any permission that is not needed to fulfill the single purpose of your extension. Requesting an unnecessary permission will result in this version being rejected.

### Warning

```text
Due to the Host Permission, your extension may require an in-depth review which will delay publishing.
```

## storage justification *

```text
The "storage" permission persists user preferences locally in chrome.storage.local across four keys, all remaining on the user's device and never transmitted externally:

1. tocSiteEnabledMap — per-site (origin) enable/disable state, so the extension remembers which websites have the TOC enabled.
2. tocConfigs — per-site CSS/XPath selector configurations and site options (disabling AI chat mode or merging H1–H6 sub-headings), saved via the element picker, Site Configuration dialog, or Options page.
3. tocBadgePosMap — per-host edge dock position, side (`anchorX`), pinned state, and minimized list state.
4. tocPrefs — global preferences (theme, default dock side, max heading level, panel width, default pinned state, prompts-only default), also exportable/importable as local JSON on the Options page.

All data stays locally on the user's device. No data is sent to any external server or third party.
```

## tabs justification *

REMOVED — the extension no longer requests the "tabs" permission. Tab URLs remain readable for exactly the http(s) tabs the extension acts on because the required host_permissions (http://*/*, https://*/*) already grant that visibility; messaging and script injection need no tabs grant. Leave the store form's tabs justification field blank unless the permission is ever re-added.

## scripting justification *

```text
The "scripting" permission is required to dynamically inject the extension's WXT-built content script (`content-scripts/toc.js`) into web pages via the Chromium scripting API. The injected content script scans the page DOM for heading elements, builds an interactive table of contents, renders the navigation UI (an edge dock with an expandable outline panel), and implements scroll-tracking and click-to-scroll navigation. The UI's stylesheet is bundled inside the extension package and loaded by the content script into an isolated shadow root, so no stylesheet is injected into the host page. The TOC is opt-in per site: it is disabled by default everywhere, and the content script is injected only into http(s) tabs of sites the user has enabled via the toolbar icon; when the user disables a site, the content script removes its UI. No code is fetched from or sent to any remote server; all injected code is bundled within the extension package.
```

## Host permission justification *

```text
The extension declares required broad host access (http://*/*, https://*/*) granted at install. Its single purpose — building a table of contents from page headings — needs DOM access on any page the user enables it on; users cannot know in advance which sites they will use, so access must cover all pages rather than a fixed list. It is opt-in per site: the extension reads and injects only on sites the user explicitly enables via the toolbar toggle (stored locally); on all other sites nothing is read or injected.

Why not "activeTab": it is transient, single-tab access that expires on navigation, so the TOC could not reappear on later visits to enabled sites — the extension's core value.

Why not optional per-origin grants: versions 1.8.0–1.9.0 used them, but grants could be lost or revoked, silently breaking enabled sites.

No page content, personal data, or browsing history is collected, transmitted, or stored remotely; all DOM processing is local.
```

### Right panel hint

```text
A host permission is any match pattern specified in the "permissions" and "content_scripts" fields of the extension manifest
```

## Are you using remote code?

### Options

- [x] No, I am not using remote code
- [ ] Yes, I am using remote code

### Right panel hint

```text
Remote code is any JS or Wasm that is not included in the extension's package. This includes references to external files in <script> tags, modules pointing to external files, and strings evaluated through eval()
```

---

## Privacy & Data Use Disclosure

### Does your extension collect or transmit user data?

No. The extension does not collect, transmit, or share any user data with external servers or third parties.

### What data does your extension store locally?

The extension stores only user preference data in chrome.storage.local on the user's device:

| Storage Key | Data Description | Purpose |
|---|---|---|
| `tocSiteEnabledMap` | Map of website origins to boolean (enabled/disabled) | Remember which sites the user has enabled the TOC for |
| `tocConfigs` | Per-site CSS/XPath selector configurations and site options | Persist custom element selectors and per-site behavior toggles chosen via the element picker, Site Configuration dialog, or Options page |
| `tocBadgePosMap` | Map of hosts to `{x, y, anchorX, pinned, listHidden}` state | Remember the dragged vertical position, left/right side, pinned state, and minimized list state of the edge dock per site |
| `tocPrefs` | Global preferences object (`theme`, `defaultSide`, `maxHeadingLevel`, `panelWidth`, `promptsOnly`, `defaultPinned`) | Remember global appearance and behavior defaults configured on the Options page or resized in-page |

### Does your extension use analytics or tracking?

No. The extension contains no analytics, telemetry, or tracking code of any kind.

### Does your extension make any network requests?

No. The extension makes zero outbound network requests. It does not use fetch(), XMLHttpRequest, sendBeacon(), or any other network API.

### What permissions does your extension use and why?

| Permission | Justification |
|---|---|
| `storage` | Persist user preferences locally (enable/disable state, selector configs, UI state) |
| `scripting` | Inject the bundled content script into pages where the user has enabled the extension |
| `http://*/*`, `https://*/*` (host_permissions) | Broad host access granted at install, so the extension can read the DOM and inject its content script on any http(s) page the user enables via the toolbar toggle. Applied only on user-enabled sites; nothing is collected or transmitted |

---

## Store Visual Assets

Generated with `npm run assets:brand`.

| Asset | Path |
|---|---|
| Extension icons | `icons/png/toc-{enabled,disabled}-{16,32,48,128}.png` |
| Brand mark SVGs | `branding/assets/web-toc-assistant-mark-{enabled,disabled}.svg` |
| Small promotional tiles | `branding/assets/chrome-web-store-small-promo-{en,zh-CN}.png` |
| Marquee promotional tiles | `branding/assets/chrome-web-store-marquee-{en,zh-CN}.png` |
| Screenshot cover images | `branding/assets/store-screenshot-cover-{en,zh-CN}.png` |

---

## Firefox Add-ons (AMO) Notes

- Built with `npm run build:firefox` (`wxt build -b firefox`) and packaged with `npm run zip:firefox` into `.output/webtoc-assistant-v<version>-firefox.zip`.
- Declares `browser_specific_settings.gecko` (`strict_min_version: "109.0"`) and `data_collection_permissions: { required: ["none"] }` to reflect zero data collection.
- Strips Chromium-only `minimum_chrome_version` and `web_accessible_resources[].use_dynamic_url` automatically in `wxt.config.ts`.
