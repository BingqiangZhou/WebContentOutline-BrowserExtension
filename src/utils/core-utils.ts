
import { SELECTOR_EXPR_MAX_LENGTH } from './constants.js';
import { isPlainObject, isHighRiskBroadCssSelector, normalizeSide } from '../shared/primitives.js';

export { isPlainObject, isHighRiskBroadCssSelector, normalizeSide };

  /**
   * Check if the extension context is invalidated (e.g., after extension reload).
   * @returns {boolean}
   */
export function isExtensionContextInvalidated(): boolean {
    try {
      if (typeof chrome === 'undefined') return false;
      return !chrome.runtime || !chrome.runtime.id;
    } catch (_) {
      return true;
    }
  }

  /**
   * Get i18n message safely.
   * @param {string} key
   * @param {string|string[]} [substitutions]
   * @returns {string}
   */
export function msg(key: string, substitutions?: string | string[]): string {
    try {
      return chrome.i18n.getMessage(key, substitutions) || key;
    } catch (_) {
      return key;
    }
  }

  /**
   * Verbose diagnostics, gated so production content scripts stay quiet.
   * console.warn/console.error are intentionally NOT gated — those are
   * legitimate error signals that should always surface.
   *
   * Enabling it: set `__TOC_DEBUG = true` on the globalThis of the context you
   * want logs from. A content script runs in an isolated world, so the page's
   * own console context does NOT reach it — in DevTools, pick the extension's
   * content-script context in the console's context dropdown first. For the
   * background service worker, set it in that worker's own console.
   */
  export function debug(...args: unknown[]): void {
    try {
      if ((globalThis as { __TOC_DEBUG?: boolean }).__TOC_DEBUG) console.debug(...args);
    } catch (_) {
      // Some host pages lock down globalThis access; treat as "debug off".
    }
  }

export function isContextInvalidatedError(e: unknown): boolean {
    try {
      var text = String(e && ((e as { message?: string }).message || ((e as { toString?: () => string }).toString && (e as { toString: () => string }).toString()) || e) || '');
      var lowered = text.toLowerCase();
      return lowered.indexOf('extension context invalidated') !== -1 || lowered.indexOf('context invalidated') !== -1;
    } catch (_) {
      return false;
    }
  }

export function getFocusableWithin(rootEl: Element | null): Element[] {
    if (!rootEl) return [];
    var selector = [
      'button:not([disabled])',
      'textarea:not([disabled])',
      'input:not([disabled])',
      'select:not([disabled])',
      'a[href]',
      '[tabindex]:not([tabindex="-1"])'
    ].join(',');
    try {
      return Array.from(rootEl.querySelectorAll(selector)).filter(function(el) {
        if (!el || !(el as HTMLElement).focus) return false;
        var style = window.getComputedStyle(el as Element);
        return style && style.visibility !== 'hidden' && style.display !== 'none';
      });
    } catch (_) {
      return [];
    }
  }

export function isSafeXPathExpression(expr: string): boolean {
    if (typeof expr !== 'string') return false;
    var trimmed = expr.trim();
    if (!trimmed || trimmed.length > SELECTOR_EXPR_MAX_LENGTH) return false;
    // Block extremely broad document scans. This rule has a second copy in the
    // background (isHighRiskBroadXPathExpression in shared/primitives.ts) that
    // runs when a config is normalized; both must refuse and allow exactly the
    // same expressions, or the dialog accepts what the background then rejects
    // with a bare "Operation failed". checks/stability-performance.test.mjs pins
    // the parity.
    //  - a bare descendant star (`//*`, `.//*`, `//*/*`). A star WITH a
    //    predicate (`//*[@id='main']`) narrows the scan as much as a tag name
    //    does — and is the most common way to write XPath — so it is allowed;
    //  - everything under <html>/<body>, and the explicit descendant axis.
    var normalized = trimmed.replace(/\s+/g, '').toLowerCase();
    if (/^(\.\/\/|\/\/)\*(?!\[)/.test(normalized)) return false;
    if (/^\/\/(html|body)\/(descendant-or-self::)?\*/.test(normalized)) return false;
    if (/^descendant(-or-self)?::\*/.test(normalized)) return false;
    // Reject external document/function patterns
    if (/(?:^|[^A-Za-z0-9_-])(?:document|collection|unparsed-text)\s*\(/i.test(trimmed)) return false;
    return true;
  }

function isValidCssSelector(expr: string): boolean {
    if (typeof expr !== 'string') return false;
    var trimmed = expr.trim();
    if (!trimmed || trimmed.length > SELECTOR_EXPR_MAX_LENGTH) return false;
    if (isHighRiskBroadCssSelector(expr)) return false;
    try {
      document.createDocumentFragment().querySelector(trimmed);
      return true;
    } catch (_) {
      return false;
    }
  }

export function validateSelectorExpression(type: string, expr: string): boolean {
    try {
      if (type === 'xpath') return isSafeXPathExpression(expr);
      if (type === 'css') return isValidCssSelector(expr);
      return false;
    } catch (_) {
      return false;
    }
  }

export function buildSitePattern(): string {
    return location.protocol + '//' + location.host + '/*';
  }

export function isTocContentIdentical(prevItems: Array<{ text: string; el: Element; level?: number }>, nextItems: Array<{ text: string; el: Element; level?: number }>): boolean {
    if (!prevItems || !nextItems || prevItems.length !== nextItems.length) return false;
    for (var i = 0; i < prevItems.length; i++) {
      if (prevItems[i].text !== nextItems[i].text
        || prevItems[i].el !== nextItems[i].el
        || prevItems[i].level !== nextItems[i].level) return false;
    }
    return true;
  }

  function mirrorRectsOverlap(a: { left: number; top: number; right?: number; bottom?: number }, b: { left: number; top: number; right?: number; bottom?: number }): boolean {
    if (Math.abs(a.left - b.left) < 24 && Math.abs(a.top - b.top) < 24) return true;
    // Nested duplicates: a chatbot userSelector can match BOTH a turn wrapper
    // and its inner text element. Their top-left corners may differ by more
    // than the threshold (padding), but one rect fully containing the other
    // is still a mirror copy. Same-text headings never nest, so this cannot
    // collapse legitimate repeats in the standard path.
    var ar = a.right, ab = a.bottom, br = b.right, bb = b.bottom;
    if (typeof ar !== 'number' || typeof ab !== 'number' || typeof br !== 'number' || typeof bb !== 'number') return false;
    // Allow 2px subpixel/border tolerance when checking nested rect containment.
    var aContainsB = a.left <= b.left + 2 && a.top <= b.top + 2 && ar >= br - 2 && ab >= bb - 2;
    var bContainsA = b.left <= a.left + 2 && b.top <= a.top + 2 && br >= ar - 2 && bb >= ab - 2;
    return aContainsB || bContainsA;
  }

  /**
   * Deduplicate mirror-copy TOC items: identical-text items that sit at the same
   * visual position (e.g. a sticky duplicate). Repeated section titles at
   * different positions are intentionally preserved. Items without a `_pos`
   * marker are never collapsed. Strips `_pos` from the returned items.
   */
export function dedupeMirrorItems<T extends { text: string; _pos?: { left: number; top: number; right?: number; bottom?: number } }>(items: T[]): T[] {
    if (!items || items.length <= 1) {
      if (items) { for (var i0 = 0; i0 < items.length; i0++) delete (items[i0] as any)._pos; }
      return items || [];
    }
    var byText: Map<string, T[]> = new Map();
    var deduped: T[] = [];
    for (var d = 0; d < items.length; d++) {
      var cur = items[d];
      if (!cur) continue;
      var same = byText.get(cur.text);
      if (same) {
        var isDup = false;
        for (var sm = 0; sm < same.length; sm++) {
          var aPos = same[sm]._pos;
          var bPos = cur._pos;
          if (aPos && bPos) {
            // Both positioned: collapse only if they overlap (a mirror copy).
            // Same text at different positions is kept (legitimate repeat).
            if (mirrorRectsOverlap(aPos, bPos)) { isDup = true; break; }
          } else {
            // Unpositioned items (e.g. chatbot user prompts, whose selector may
            // match a wrapper + inner content): text-dedupe so duplicates
            // collapse regardless of position.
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
    for (var sp = 0; sp < deduped.length; sp++) delete (deduped[sp] as any)._pos;
    return deduped;
  }
