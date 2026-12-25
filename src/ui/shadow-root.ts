// Single shared closed Shadow DOM root for all injected UI + synchronous inlined CSS + theme resolution.

import { EXTENSION_OWNER, MAX_Z_INDEX, type TocPrefs } from '../utils/constants.js';
import { debug, safe, watchSystemDarkTheme } from '../utils/core-utils.js';

export type TocThemePref = TocPrefs['theme'];

let _shadowHost: HTMLElement | null = null;
let _shadowRoot: ShadowRoot | null = null;
let _cssText = '';
let _currentTheme: TocThemePref = 'system';
let _tornDown = false;
let _disposeThemeWatcher: (() => void) | null = null;

/** Register the Vite-inlined stylesheet text used when mounting the shadow root. */
export function setTocCssText(css: string): void {
  _cssText = css;
}

function parseCssRgb(color: string): [number, number, number, number] | null {
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(
    String(color || '').trim()
  );
  if (!m) return null;
  const r = parseFloat(m[1] ?? '');
  const g = parseFloat(m[2] ?? '');
  const b = parseFloat(m[3] ?? '');
  const a = m[4] === undefined ? 1 : parseFloat(m[4]);
  return [r, g, b, Number.isFinite(a) ? a : 1];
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

function detachSystemThemeListener(): void {
  _disposeThemeWatcher?.();
  _disposeThemeWatcher = null;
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
  const watcher = watchSystemDarkTheme((next) => {
    if (_shadowHost && (_currentTheme === 'system' || _currentTheme === 'auto')) {
      _shadowHost.setAttribute('data-toc-theme', next);
    }
  });
  host.setAttribute('data-toc-theme', watcher.current);
  _disposeThemeWatcher = watcher.dispose;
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
  _tornDown = true;
  detachSystemThemeListener();
  if (_shadowHost?.isConnected) {
    safe(() => _shadowHost?.remove());
  }
  _shadowHost = null;
  _shadowRoot = null;
}

function injectStylesheet(root: ShadowRoot): void {
  if (!_cssText) return;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(_cssText);
    root.adoptedStyleSheets = [sheet];
    return;
  } catch {
    // Fall back to inline <style> when Constructable Stylesheets are unavailable
  }
  try {
    const style = document.createElement('style');
    style.textContent = _cssText;
    root.appendChild(style);
  } catch (e) {
    debug('[toc] shadow <style> fallback failed:', e);
  }
}

export function getTocShadowRoot(): ShadowRoot | null {
  if (_shadowRoot) return _shadowRoot;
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
    injectStylesheet(root);
    applyThemeToHost(host, _currentTheme);
    document.documentElement.appendChild(host);
    _shadowHost = host;
    _shadowRoot = root;
    _tornDown = false;
    return root;
  } catch (e) {
    console.warn('[toc] shadow root init failed:', e);
    return null;
  }
}
