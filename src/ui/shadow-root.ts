// Single shared closed Shadow DOM root for all injected UI + runtime CSS loading + theme resolution.

import { EXTENSION_OWNER, MAX_Z_INDEX } from '../utils/constants.js';
import { debug, safe } from '../utils/core-utils.js';

const TOC_CSS_PATH = 'content-scripts/toc.css';

export type TocThemePref = 'system' | 'light' | 'dark' | 'auto';

let _shadowHost: HTMLElement | null = null;
let _shadowRoot: ShadowRoot | null = null;
let _initPromise: Promise<ShadowRoot | null> | null = null;
let _currentTheme: TocThemePref = 'system';
let _lifecycleGeneration = 0;
let _tornDown = false;
let _systemThemeMql: MediaQueryList | null = null;
let _systemThemeListener: (() => void) | null = null;

function parseCssRgb(color: string): [number, number, number, number] | null {
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(
    String(color || '').trim()
  );
  if (!m) return null;
  const a = m[4] === undefined ? 1 : parseFloat(m[4]);
  return [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]), Number.isFinite(a) ? a : 1];
}

function detectHostPageTheme(): 'light' | 'dark' | null {
  return safe(() => {
    for (const el of [document.body, document.documentElement]) {
      if (!el) continue;
      const rgba = parseCssRgb(window.getComputedStyle(el).backgroundColor);
      if (!rgba || rgba[3] < 0.1) continue;
      const lum = (0.2126 * rgba[0] + 0.7152 * rgba[1] + 0.0722 * rgba[2]) / 255;
      return lum < 0.45 ? 'dark' : 'light';
    }
    return null;
  }, null);
}

function resolveSystemTheme(): 'light' | 'dark' {
  try {
    return window?.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function detachSystemThemeListener(): void {
  if (_systemThemeMql && _systemThemeListener) {
    safe(() => _systemThemeMql!.removeEventListener('change', _systemThemeListener!));
  }
  _systemThemeMql = null;
  _systemThemeListener = null;
}

function applyThemeToHost(host: HTMLElement | null, theme: TocThemePref): void {
  if (!host) return;
  detachSystemThemeListener();
  if (theme === 'light' || theme === 'dark') {
    host.setAttribute('data-toc-theme', theme);
    return;
  }
  if (theme === 'auto') {
    const detected = detectHostPageTheme();
    if (detected) {
      host.setAttribute('data-toc-theme', detected);
      return;
    }
  }
  // 'system' (or 'auto' fallback): resolve via matchMedia and watch for OS theme changes.
  host.setAttribute('data-toc-theme', resolveSystemTheme());
  try {
    const mql = window?.matchMedia?.('(prefers-color-scheme: dark)');
    if (mql && typeof mql.addEventListener === 'function') {
      _systemThemeMql = mql;
      _systemThemeListener = () => {
        if (_shadowHost && (_currentTheme === 'system' || _currentTheme === 'auto')) {
          _shadowHost.setAttribute('data-toc-theme', mql.matches ? 'dark' : 'light');
        }
      };
      mql.addEventListener('change', _systemThemeListener);
    }
  } catch (e) {
    debug('[toc] matchMedia theme listener failed:', e);
  }
}

/** Apply theme preference to the shadow host (safe before or after getTocShadowRoot). */
export function setTocTheme(theme: TocThemePref): void {
  _currentTheme = theme === 'light' || theme === 'dark' || theme === 'auto' ? theme : 'system';
  applyThemeToHost(_shadowHost, _currentTheme);
}

export function getTocShadowRootSync(): ShadowRoot | null {
  return _shadowRoot;
}

export function isTocShadowRootTornDown(): boolean {
  return _tornDown && !_shadowRoot;
}

export function getDeepActiveElement(): Element | null {
  let el: Element | null = null;
  safe(() => {
    el = document.activeElement;
    for (let guard = 0; el && guard < 10; guard++) {
      const root: ShadowRoot | null = el === _shadowHost && _shadowRoot ? _shadowRoot : el.shadowRoot;
      if (!root?.activeElement) break;
      el = root.activeElement;
    }
  });
  return el;
}

export function disposeTocShadowRoot(): void {
  _lifecycleGeneration++;
  _tornDown = true;
  detachSystemThemeListener();
  if (_shadowHost?.isConnected) {
    safe(() => _shadowHost?.remove());
  }
  _shadowHost = null;
  _shadowRoot = null;
  _initPromise = null;
}

export function getTocShadowRoot(): Promise<ShadowRoot | null> {
  if (_shadowRoot) return Promise.resolve(_shadowRoot);
  if (_initPromise) return _initPromise;
  const generation = _lifecycleGeneration;
  _initPromise = (async (): Promise<ShadowRoot | null> => {
    try {
      const host = document.createElement('div');
      host.className = 'toc-shadow-host';
      host.setAttribute('data-toc-owner', EXTENSION_OWNER);
      host.style.position = 'fixed';
      host.style.top = '0';
      host.style.left = '0';
      host.style.width = '0';
      host.style.height = '0';
      host.style.setProperty('z-index', String(MAX_Z_INDEX), 'important');

      const root = host.attachShadow({ mode: 'closed' });
      await injectStylesheet(root);
      if (generation !== _lifecycleGeneration) return null;
      applyThemeToHost(host, _currentTheme);
      document.documentElement.appendChild(host);
      _shadowHost = host;
      _shadowRoot = root;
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
  let cssText = '';
  try {
    const url =
      typeof chrome !== 'undefined' && chrome.runtime?.getURL
        ? chrome.runtime.getURL(TOC_CSS_PATH)
        : TOC_CSS_PATH;
    const res = await fetch(url);
    cssText = await res.text();
  } catch (e) {
    console.warn('[toc] shadow CSS fetch failed:', e);
  }
  if (!cssText) return;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(cssText);
    root.adoptedStyleSheets = [sheet];
    return;
  } catch {
    // Fall back to inline <style> when Constructable Stylesheets are unavailable
  }
  try {
    const style = document.createElement('style');
    style.textContent = cssText;
    root.appendChild(style);
  } catch (e) {
    debug('[toc] shadow <style> fallback failed:', e);
  }
}
