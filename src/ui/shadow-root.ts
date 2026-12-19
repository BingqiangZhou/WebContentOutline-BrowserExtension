
'use strict';

// src/ui/shadow-root.ts — single shared Shadow DOM root for all injected UI.
//
// All of the extension's UI (edge dock, floating panel, toast, dialogs) mounts
// inside ONE shadow root so host-page CSS cannot reach it (true isolation,
// replacing the old `data-toc-owner` + `all: unset !important` light-DOM
// defense). The shadow HOST element itself stays in the host document and
// carries `data-toc-owner` so that:
//   - the element picker classifies it as own-UI (closest('[data-toc-owner="..."]')),
//   - computeOverlayOffset can skip it in the elementsFromPoint stack.
//
// The root is CLOSED: page scripts cannot reach it through `host.shadowRoot`, so
// they can neither read the extension's UI nor click its buttons. Extension code
// cannot either — every reader goes through getTocShadowRootSync().
//
// Imported DIRECTLY (not via the toc-utils barrel) so the vm-eval test surface
// does not grow.

import { EXTENSION_OWNER, MAX_Z_INDEX } from '../utils/constants.js';

var TOC_CSS_PATH = 'content-scripts/toc.css';

var _shadowHost: HTMLElement | null = null;
var _shadowRoot: ShadowRoot | null = null;
var _initPromise: Promise<ShadowRoot | null> | null = null;
var _currentTheme: 'system' | 'light' | 'dark' | 'auto' = 'system';
// Bumped by every teardown. An initialization that is still loading its
// stylesheet when a teardown happens must not attach its host afterwards —
// that left an empty shell on the page that nobody owned.
var _lifecycleGeneration = 0;
// True between a teardown and the next successful initialization: the extension
// is gone from this tab on purpose (the site was disabled), so UI that arrives
// late must not be mounted at all — see isTocShadowRootTornDown().
var _tornDown = false;

function parseCssRgb(color: string): [number, number, number, number] | null {
  var m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(String(color || '').trim());
  if (!m) return null;
  var a = m[4] === undefined ? 1 : parseFloat(m[4]);
  return [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]), Number.isFinite(a) ? a : 1];
}

function detectHostPageTheme(): 'light' | 'dark' | null {
  try {
    var nodes = [document.body, document.documentElement];
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (!el) continue;
      var bg = window.getComputedStyle(el).backgroundColor;
      var rgba = parseCssRgb(bg);
      if (!rgba || rgba[3] < 0.1) continue;
      var lum = (0.2126 * rgba[0] + 0.7152 * rgba[1] + 0.0722 * rgba[2]) / 255;
      return lum < 0.45 ? 'dark' : 'light';
    }
  } catch (_) {}
  return null;
}

function applyThemeToHost(host: HTMLElement | null, theme: 'system' | 'light' | 'dark' | 'auto'): void {
  if (!host) return;
  if (theme === 'light' || theme === 'dark') {
    host.setAttribute('data-toc-theme', theme);
    return;
  }
  if (theme === 'auto') {
    var detected = detectHostPageTheme();
    if (detected) {
      host.setAttribute('data-toc-theme', detected);
      return;
    }
  }
  if (typeof host.removeAttribute === 'function') {
    host.removeAttribute('data-toc-theme');
  }
}

/**
 * Apply the user's theme preference ('system' | 'light' | 'dark' | 'auto')
 * to the shadow host element. Safe to call before or after getTocShadowRoot().
 */
export function setTocTheme(theme: 'system' | 'light' | 'dark' | 'auto'): void {
  _currentTheme = theme === 'light' || theme === 'dark' || theme === 'auto' ? theme : 'system';
  applyThemeToHost(_shadowHost, _currentTheme);
}

/**
 * The shared shadow root (null until getTocShadowRoot() resolves). The only way
 * to reach the extension's UI tree: the root is closed, so `host.shadowRoot`
 * returns null even for the code that attached it.
 */
export function getTocShadowRootSync(): ShadowRoot | null {
  return _shadowRoot;
}

/**
 * True while there is no root because it was TORN DOWN, as opposed to never
 * having been created. The UI mount points fall back to the host document when
 * `getTocShadowRootSync()` is null; that fallback is right for "no root could be
 * created" and wrong here: a toast or dialog that was already in flight (a config
 * mutation answering after the disable) would land in the page's own DOM —
 * unstyled, and reachable by the page's scripts. Such late UI is dropped.
 */
export function isTocShadowRootTornDown(): boolean {
  return _tornDown && !_shadowRoot;
}

/**
 * The truly-focused element, descending into shadow roots. `document.
 * activeElement` returns the shadow HOST when focus is inside a shadow tree;
 * this walks down to the real focused element so focus can be restored to it.
 */
export function getDeepActiveElement(): Element | null {
  var el: Element | null = null;
  try {
    el = document.activeElement;
    for (var guard = 0; el && guard < 10; guard++) {
      // Our own root is closed (`host.shadowRoot` is null), so it is reachable
      // only through the module reference; the page's open roots expose theirs.
      var root: any = (el === _shadowHost && _shadowRoot) ? _shadowRoot : (el as any).shadowRoot;
      if (!root || !root.activeElement) break;
      el = root.activeElement;
    }
  } catch (_) {}
  return el;
}

/**
 * Tear down the shared shadow host entirely (full disable / reinjection).
 * Removes the host (and thus its whole shadow tree) and resets module state so
 * the next getTocShadowRoot() recreates it. Inner elements' __TOC_CLEANUP__
 * hooks should be run first via cleanupOwnedElements() for listener/timer
 * teardown — this is the host-level disposal.
 */
export function disposeTocShadowRoot() {
  _lifecycleGeneration++;
  _tornDown = true;
  if (_shadowHost && _shadowHost.isConnected) {
    try { _shadowHost.remove(); } catch (_) {}
  }
  _shadowHost = null;
  _shadowRoot = null;
  _initPromise = null;
}

/**
 * Lazily create and memoize the single shared shadow root. Loads the CSS once
 * (fetched from the WAR-exposed toc.css) into the shadow BEFORE the host is
 * attached to the document, so there is no unstyled flash. Returns null on
 * failure (callers fall back gracefully).
 */
export function getTocShadowRoot(): Promise<ShadowRoot | null> {
  if (_shadowRoot) return Promise.resolve(_shadowRoot);
  if (_initPromise) return _initPromise;
  const generation = _lifecycleGeneration;
  _initPromise = (async function (): Promise<ShadowRoot | null> {
    try {
      var host = document.createElement('div');
      host.className = 'toc-shadow-host';
      host.setAttribute('data-toc-owner', EXTENSION_OWNER);
      // Keep the host itself inert and out of the host page's layout flow: it
      // holds no light-DOM children (all UI is in the shadow), and the shadow
      // content is position:fixed so it is positioned relative to the viewport
      // regardless of this host's box.
      host.style.position = 'fixed';
      host.style.top = '0';
      host.style.left = '0';
      host.style.width = '0';
      host.style.height = '0';
      // Top-level z-index on the HOST itself (not just the shadow-internal UI).
      // The dock/panel set z-index: var(--toc-z-index), but that only orders them
      // WITHIN this host's stacking context. The host is position:fixed with no
      // z-index otherwise, so it stacks at z-index:auto in the page root — meaning
      // a high-z-index page overlay (translate/reader extensions at ~2.1e9, modal
      // libraries) paints OVER the whole extension UI and swallows pointer events,
      // making the dock appear frozen (hover does nothing). Inline !important beats
      // page CSS that might target .toc-shadow-host.
      host.style.setProperty('z-index', String(MAX_Z_INDEX), 'important');

      // Closed (see the file header): the page must not be able to reach the UI.
      var root = host.attachShadow({ mode: 'closed' });
      await injectStylesheet(root);
      // Torn down while the stylesheet was loading (the site was disabled, or
      // the script was reinjected): attaching now would leave a host nobody owns.
      if (generation !== _lifecycleGeneration) return null;
      applyThemeToHost(host, _currentTheme);
      document.documentElement.appendChild(host);
      _shadowHost = host;
      _shadowRoot = root;
      // The extension is (again) present on this tab.
      _tornDown = false;
      return root;
    } catch (e) {
      console.warn('[toc] shadow root init failed:', e);
      _initPromise = null;
      return null;
    }
  })();
  return _initPromise;
}

async function injectStylesheet(root: ShadowRoot): Promise<void> {
  var cssText = '';
  try {
    cssText = await fetchCss();
  } catch (e) {
    console.warn('[toc] shadow CSS fetch failed:', e);
  }
  if (!cssText) return;
  // Preferred: constructable stylesheet (Chrome 101+; minimum_chrome_version is 102).
  try {
    var sheet = new CSSStyleSheet();
    sheet.replaceSync(cssText);
    (root as any).adoptedStyleSheets = [sheet];
    return;
  } catch (e) {
    // Fall through to <style> fallback.
  }
  try {
    var style = document.createElement('style');
    style.textContent = cssText;
    root.appendChild(style);
  } catch (e) {}
}

async function fetchCss(): Promise<string> {
  var url = TOC_CSS_PATH;
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL) {
      url = chrome.runtime.getURL(TOC_CSS_PATH);
    }
  } catch (_) {}
  var res = await fetch(url);
  return await res.text();
}
