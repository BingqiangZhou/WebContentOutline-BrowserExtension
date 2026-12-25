import { SELECTOR_EXPR_MAX_LENGTH } from './constants.js';
import { isPlainObject, isHighRiskBroadCssSelector, normalizeSide } from '../shared/primitives.js';

export { isPlainObject, isHighRiskBroadCssSelector, normalizeSide };

/** Check if the extension context is invalidated (e.g., after extension reload). */
export function isExtensionContextInvalidated(): boolean {
  try {
    if (typeof chrome === 'undefined') return false;
    return !chrome.runtime || !chrome.runtime.id;
  } catch {
    return true;
  }
}

/** Get i18n message safely. */
export function msg(key: string, substitutions?: string | string[]): string {
  try {
    return chrome.i18n.getMessage(key, substitutions) || key;
  } catch {
    return key;
  }
}

/** Get i18n message with an explicit fallback when the key is missing. */
export function msgOr(key: string, fallback: string, substitutions?: string | string[]): string {
  const val = msg(key, substitutions);
  return val && val !== key ? val : fallback;
}

/**
 * Resolve the current OS color scheme and subscribe to live `prefers-color-scheme: dark`
 * updates. Shared by the in-page shadow host and the options page.
 */
export function watchSystemDarkTheme(
  onChange: (theme: 'light' | 'dark') => void
): { current: 'light' | 'dark'; dispose: () => void } {
  const mql = safe(
    () =>
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null,
    null
  );
  const current: 'light' | 'dark' = mql?.matches ? 'dark' : 'light';
  let listener: (() => void) | null = null;
  if (mql && typeof mql.addEventListener === 'function') {
    listener = () => onChange(mql.matches ? 'dark' : 'light');
    safe(() => mql.addEventListener('change', listener!));
  }
  return {
    current,
    dispose() {
      if (mql && listener) {
        safe(() => mql.removeEventListener('change', listener!));
      }
      listener = null;
    },
  };
}

/** Verbose diagnostics, gated behind globalThis.__TOC_DEBUG = true. */
export function debug(...args: unknown[]): void {
  try {
    if ((globalThis as { __TOC_DEBUG?: boolean }).__TOC_DEBUG) console.debug(...args);
  } catch {
    // console/globalThis may be unavailable in restricted sandboxes
  }
}

/**
 * Run a fallible host-DOM or browser-API operation, returning `fallback` if it throws.
 * Logs the error via `debug()` when `globalThis.__TOC_DEBUG` is enabled.
 */
export function safe<T>(fn: () => T, fallback: T): T;
export function safe<T>(fn: () => T): T | undefined;
export function safe<T>(fn: () => T, fallback?: T): T | undefined {
  try {
    return fn();
  } catch (err) {
    debug('[toc] safe call failed:', err);
    return fallback;
  }
}

export function isContextInvalidatedError(e: unknown): boolean {
  try {
    const text = String(
      e && ((e as { message?: string }).message || ((e as { toString?: () => string }).toString && (e as { toString: () => string }).toString()) || e) || ''
    );
    const lowered = text.toLowerCase();
    return lowered.includes('extension context invalidated') || lowered.includes('context invalidated');
  } catch {
    return false;
  }
}

export function getFocusableWithin(rootEl: Element | null): Element[] {
  if (!rootEl) return [];
  const selector = [
    'button:not([disabled])',
    'textarea:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'a[href]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');
  try {
    return Array.from(rootEl.querySelectorAll(selector)).filter((el) => {
      if (!el || !(el as HTMLElement).focus) return false;
      const style = window.getComputedStyle(el);
      return style && style.visibility !== 'hidden' && style.display !== 'none';
    });
  } catch {
    return [];
  }
}

/** Validate a CSS selector expression (non-empty, length-capped, not overly broad, valid syntax). */
export function isValidCssSelector(expr: string): boolean {
  if (typeof expr !== 'string') return false;
  const trimmed = expr.trim();
  if (!trimmed || trimmed.length > SELECTOR_EXPR_MAX_LENGTH) return false;
  if (isHighRiskBroadCssSelector(trimmed)) return false;
  try {
    if (typeof document !== 'undefined' && typeof document.createDocumentFragment === 'function') {
      document.createDocumentFragment().querySelector(trimmed);
    }
    return true;
  } catch {
    return false;
  }
}

export function buildSitePattern(): string {
  return `${location.protocol}//${location.host}/*`;
}

export function isTocContentIdentical(
  prevItems: Array<{ text: string; el: Element; level?: number }>,
  nextItems: Array<{ text: string; el: Element; level?: number }>
): boolean {
  if (!prevItems || !nextItems || prevItems.length !== nextItems.length) return false;
  for (let i = 0; i < prevItems.length; i++) {
    if (
      prevItems[i].text !== nextItems[i].text ||
      prevItems[i].el !== nextItems[i].el ||
      prevItems[i].level !== nextItems[i].level
    ) {
      return false;
    }
  }
  return true;
}

function mirrorRectsOverlap(
  a: { left: number; top: number; right?: number; bottom?: number },
  b: { left: number; top: number; right?: number; bottom?: number }
): boolean {
  if (Math.abs(a.left - b.left) < 24 && Math.abs(a.top - b.top) < 24) return true;
  const { right: ar, bottom: ab } = a;
  const { right: br, bottom: bb } = b;
  if (typeof ar !== 'number' || typeof ab !== 'number' || typeof br !== 'number' || typeof bb !== 'number') {
    return false;
  }
  const aContainsB = a.left <= b.left + 2 && a.top <= b.top + 2 && ar >= br - 2 && ab >= bb - 2;
  const bContainsA = b.left <= a.left + 2 && b.top <= a.top + 2 && br >= ar - 2 && bb >= ab - 2;
  return aContainsB || bContainsA;
}

/**
 * Deduplicate mirror-copy TOC items: identical-text items sitting at the same
 * visual position (e.g. a sticky duplicate). Strips `_pos` from returned items.
 */
export function dedupeMirrorItems<
  T extends { text: string; _pos?: { left: number; top: number; right?: number; bottom?: number } }
>(items: T[]): T[] {
  if (!items || items.length <= 1) {
    if (items) {
      for (const it of items) delete (it as Record<string, unknown>)._pos;
    }
    return items || [];
  }
  const byText = new Map<string, T[]>();
  const deduped: T[] = [];
  for (const cur of items) {
    if (!cur) continue;
    const same = byText.get(cur.text);
    if (same) {
      let isDup = false;
      for (const prev of same) {
        const aPos = prev._pos;
        const bPos = cur._pos;
        if (aPos && bPos) {
          if (mirrorRectsOverlap(aPos, bPos)) { isDup = true; break; }
        } else {
          isDup = true; break;
        }
      }
      if (isDup) continue;
      same.push(cur);
    } else {
      byText.set(cur.text, [cur]);
    }
    deduped.push(cur);
  }
  for (const it of deduped) delete (it as Record<string, unknown>)._pos;
  return deduped;
}
