import { getEnabledMap } from './storage.js';
import { isHighRiskBroadCssSelector, debug, safe } from './core-utils.js';
import { TOC_MAX_CANDIDATES, SCROLL_TOP_PADDING, HEADER_CACHE_TTL, EXTENSION_OWNER } from './constants.js';
import { getTocShadowRootSync } from '../ui/shadow-root.js';

/** Simple wildcard matcher: supports `*` as any chars. */
function matchWildcard(pattern: string, text: string): boolean {
  if (typeof pattern !== 'string' || typeof text !== 'string') return false;
  if (pattern === '*') return true;
  const parts = pattern.split('*');
  if (parts.length === 1) return pattern === text;

  let startIndex = 0;
  let endLimit = text.length;

  if (!pattern.startsWith('*')) {
    const first = parts.shift() || '';
    if (!text.startsWith(first)) return false;
    startIndex = first.length;
  }

  if (!pattern.endsWith('*')) {
    const last = parts.pop() || '';
    if (!text.endsWith(last)) return false;
    endLimit = text.length - last.length;
  }

  const hay = text.slice(0, endLimit);
  for (const part of parts) {
    if (!part) continue;
    const idx = hay.indexOf(part, startIndex);
    if (idx < 0) return false;
    startIndex = idx + part.length;
  }
  return true;
}

/** Find the first matching site config for the given URL. */
export function findMatchingConfig<T extends { urlPattern?: string }>(configs: T[], url: string): T | null {
  return configs.find((cfg) => !!(cfg && cfg.urlPattern && matchWildcard(cfg.urlPattern, url))) || null;
}

/** Whether current origin (or provided origin) is enabled (explicit true opt-in). */
export async function getSiteEnabledByOrigin(origin?: string): Promise<boolean> {
  const map = await getEnabledMap();
  const key = origin || (typeof location !== 'undefined' ? location.origin : '');
  return !!key && map[key] === true;
}

const SHADOW_ROOT_MAX_DEPTH = 3;
const SHADOW_ROOT_MAX_ROOTS = 50;

export type QueryableRoot = Element | Document | DocumentFragment | ShadowRoot;

// Discovery of shadow hosts / iframes requires touching every descendant, and one
// rebuild calls it several times for the same root (custom items, merged headings,
// optional unscoped retry). A very short memo, validated against the live element
// count of the starting root, collapses those repeats into a single scan without
// risking stale results across real DOM changes.
const SCAN_MEMO_TTL_MS = 400;
interface ScanMemoEntry { at: number; count: number; roots: QueryableRoot[] }
const _scanMemo = new WeakMap<object, Map<string, ScanMemoEntry>>();

function liveElementCount(root: QueryableRoot): number {
  if ('getElementsByTagName' in root && typeof root.getElementsByTagName === 'function') {
    return safe(() => root.getElementsByTagName('*').length, -1);
  }
  return -1; // unsupported (e.g. ShadowRoot): memo disabled
}

function isMemoReusable(roots: QueryableRoot[], start: QueryableRoot): boolean {
  for (const r of roots) {
    if (r === start) continue;
    // Iframe documents can be replaced on in-frame navigation; never reuse them.
    if (r.nodeType === 9) return false;
    // A shadow root whose host was removed is stale.
    const host = 'host' in r ? r.host : null;
    if (host && host.isConnected === false) return false;
  }
  return true;
}

/** Drop memoized root discovery (tests / explicit invalidation). */
let _memoEpoch = 0;
export function invalidateShadowRootScanMemo(): void {
  // WeakMap has no clear(); bumping the epoch changes every memo key instead.
  _memoEpoch++;
}

/**
 * Bounded BFS over queryable roots: `root` itself plus descendant open shadow
 * roots (and, when `includeIframes` is set, rendered same-origin iframe documents).
 */
export function gatherOpenShadowRoots(
  root: QueryableRoot | null,
  opts: { maxDepth: number; maxRoots: number; includeIframes: boolean }
): QueryableRoot[] {
  if (!root) return [];
  const memoKey = `${_memoEpoch}:${opts.maxDepth}:${opts.maxRoots}:${opts.includeIframes ? 1 : 0}`;
  const now = Date.now();
  const count = liveElementCount(root);
  if (count >= 0) {
    const hit = _scanMemo.get(root)?.get(memoKey);
    if (hit && hit.count === count && now - hit.at < SCAN_MEMO_TTL_MS && isMemoReusable(hit.roots, root)) {
      return hit.roots.slice();
    }
  }
  const roots = scanOpenShadowRoots(root, opts);
  if (count >= 0 && isMemoReusable(roots, root)) {
    let perRoot = _scanMemo.get(root);
    if (!perRoot) {
      perRoot = new Map();
      _scanMemo.set(root, perRoot);
    }
    perRoot.clear();
    perRoot.set(memoKey, { at: now, count, roots: roots.slice() });
  }
  return roots;
}

function scanOpenShadowRoots(
  root: QueryableRoot,
  opts: { maxDepth: number; maxRoots: number; includeIframes: boolean }
): QueryableRoot[] {
  const roots: QueryableRoot[] = [];
  const queue: Array<{ node: QueryableRoot; depth: number }> = [{ node: root, depth: 0 }];
  for (let head = 0; head < queue.length && roots.length < opts.maxRoots; head++) {
    const item = queue[head];
    if (!item) continue;
    const { node, depth } = item;
    roots.push(node);
    if (depth >= opts.maxDepth) continue;
    let descendants: NodeListOf<Element> | null = null;
    try {
      if (typeof node.querySelectorAll === 'function') descendants = node.querySelectorAll('*');
    } catch { /* host root querySelectorAll may throw on locked/exotic nodes */ }
    if (!descendants) continue;
    for (let i = 0; i < descendants.length && roots.length < opts.maxRoots; i++) {
      const el = descendants[i];
      try {
        if (el.shadowRoot) queue.push({ node: el.shadowRoot, depth: depth + 1 });
      } catch { /* closed or restricted shadow root */ }
      if (opts.includeIframes && el.tagName === 'IFRAME') {
        let iframeRendered = true;
        try {
          const htmlEl = el as HTMLElement;
          if (el.getAttribute?.('aria-hidden') === 'true') iframeRendered = false;
          else if (htmlEl.offsetWidth === 0 || htmlEl.offsetHeight === 0) iframeRendered = false;
        } catch { /* host iframe geometry probe may fail */ }
        if (iframeRendered) {
          try {
            const iframeDoc = (el as HTMLIFrameElement).contentDocument;
            if (iframeDoc) queue.push({ node: iframeDoc, depth: depth + 1 });
          } catch { /* cross-origin iframe throws SecurityError */ }
        }
      }
    }
  }
  return roots;
}

/** Collect nodes matching a CSS selector across light DOM, open shadow roots, and rendered same-origin iframes. */
export function collectBySelector(
  selector: { type?: string; expr: string },
  maxCandidates?: number,
  root?: Element | Document
): Element[] {
  if (!selector || !selector.expr) return [];
  if (selector.type && selector.type !== 'css') return [];
  let limit = TOC_MAX_CANDIDATES;
  if (typeof maxCandidates === 'number' && Number.isFinite(maxCandidates) && maxCandidates > 0) {
    limit = Math.min(limit, Math.floor(maxCandidates));
  }
  const queryRoot: Element | Document = root || document;
  try {
    if (isHighRiskBroadCssSelector(selector.expr)) {
      debug('[toc] selector rejected as too broad:', selector.expr);
      return [];
    }
    const roots = gatherOpenShadowRoots(queryRoot, {
      maxDepth: SHADOW_ROOT_MAX_DEPTH,
      maxRoots: SHADOW_ROOT_MAX_ROOTS,
      includeIframes: true,
    });
    const result: Element[] = [];
    for (let ri = 0; ri < roots.length && result.length < limit; ri++) {
      let nodeList: NodeListOf<Element> | null = null;
      try {
        const curRoot = roots[ri];
        if (typeof curRoot.querySelectorAll === 'function') nodeList = curRoot.querySelectorAll(selector.expr);
      } catch { continue; }
      if (!nodeList) continue;
      for (let j = 0; j < nodeList.length && result.length < limit; j++) {
        result.push(nodeList[j]);
      }
    }
    return result;
  } catch {
    return [];
  }
}

function getTreeRoot(el: Element, fallbackRoot: object): object {
  try {
    if (typeof el.getRootNode === 'function') {
      const r = el.getRootNode();
      if (r) return r;
    }
  } catch { /* detached or exotic host node */ }
  return el.ownerDocument || fallbackRoot;
}

/**
 * Sort items in a strict total order across light DOM, open shadow roots, and
 * same-origin iframes: items are grouped by root tree in encounter order, and
 * each group is sorted by `compareDocumentPosition` (with optional `tieBreak`
 * for equal elements and collection-order fallback for disconnected nodes).
 */
export function sortItemsByDocumentOrder<T>(
  list: T[],
  getEl: (item: T) => Element,
  tieBreak?: (a: T, b: T) => number
): T[] {
  if (list.length <= 1) return list.slice();
  const fallbackRoot: object = {};
  const groups = new Map<object, Array<{ item: T; el: Element; idx: number }>>();
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const el = getEl(item);
    const root = el ? getTreeRoot(el, fallbackRoot) : fallbackRoot;
    let bucket = groups.get(root);
    if (!bucket) {
      bucket = [];
      groups.set(root, bucket);
    }
    bucket.push({ item, el, idx: i });
  }

  const ordered: T[] = [];
  for (const bucket of groups.values()) {
    if (bucket.length > 1) {
      bucket.sort((a, b) => {
        if (a.el === b.el) {
          const tb = tieBreak ? tieBreak(a.item, b.item) : 0;
          return tb !== 0 ? tb : a.idx - b.idx;
        }
        try {
          if (a.el && b.el && typeof a.el.compareDocumentPosition === 'function') {
            const pos = a.el.compareDocumentPosition(b.el);
            if (!(pos & 1)) {
              if (pos & 2) return 1;
              if (pos & 4) return -1;
            }
          }
        } catch { /* disconnected or cross-root nodes fall back to collection order */ }
        return a.idx - b.idx;
      });
    }
    for (let i = 0; i < bucket.length; i++) ordered.push(bucket[i].item);
  }
  return ordered;
}

/** Deduplicate elements and sort them in deterministic total order across root trees. */
export function uniqueInDocumentOrder(list: Element[]): Element[] {
  const seen = new Set<Element>();
  const unique: Element[] = [];
  for (const el of list) {
    if (el && !seen.has(el)) {
      seen.add(el);
      unique.push(el);
    }
  }
  return sortItemsByDocumentOrder(unique, (el) => el);
}

let _cachedHeaderHeight = 0;
let _cachedHeaderTime = 0;
let _reduceMotion: boolean | null = null;

/** Invalidate the cached fixed-header height (call after DOM rebuilds). */
export function invalidateScrollCaches(): void {
  _cachedHeaderHeight = 0;
  _cachedHeaderTime = 0;
}

function findScrollableAncestor(el: Element): HTMLElement | null {
  let node: HTMLElement | null = el.parentElement;
  while (node && node !== document.documentElement && node !== document.body) {
    try {
      const style = window.getComputedStyle(node);
      if (style && (style.overflowY === 'auto' || style.overflowY === 'scroll')) {
        if (node.scrollHeight > node.clientHeight + 1) return node;
      }
    } catch { /* host ancestor style/layout probe may fail */ }
    node = node.parentElement;
  }
  return null;
}

function detectFixedHeaderHeight(): number {
  const now = Date.now();
  if (now - _cachedHeaderTime < HEADER_CACHE_TTL) return _cachedHeaderHeight;
  let maxHeight = 0;
  try {
    const els = document.querySelectorAll('header, [role="banner"], nav, [role="navigation"]');
    for (const el of els) {
      const style = window.getComputedStyle(el);
      if (!style || (style.position !== 'fixed' && style.position !== 'sticky')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.top > 10) continue;
      if (rect.bottom > maxHeight) maxHeight = rect.bottom;
    }
  } catch (e) {
    debug('[toc] detectFixedHeaderHeight failed:', e);
  }
  _cachedHeaderHeight = maxHeight;
  _cachedHeaderTime = now;
  return maxHeight;
}

function computeOverlayOffset(scrollContainer: HTMLElement | null): number {
  try {
    const rect = scrollContainer
      ? scrollContainer.getBoundingClientRect()
      : { top: 0, left: 0, width: window.innerWidth };
    const width = Number.isFinite(rect.width) ? rect.width : window.innerWidth;
    const x = rect.left + width / 2;
    const y = rect.top + 1;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) return 0;
    const stack = document.elementsFromPoint(x, y);
    if (!stack?.length) return 0;
    let maxBottom = 0;
    for (const painted of stack) {
      if (painted === scrollContainer) break;
      if (painted.closest?.(`[data-toc-owner="${EXTENSION_OWNER}"]`)) continue;
      const st = window.getComputedStyle(painted);
      if (st && (st.position === 'fixed' || st.position === 'sticky')) {
        const b = painted.getBoundingClientRect().bottom;
        if (Number.isFinite(b) && b > maxBottom) maxBottom = b;
      }
    }
    return Math.max(0, maxBottom - rect.top);
  } catch {
    return 0;
  }
}

/** Smooth scroll to element below any fixed/sticky header (supports nested scroll containers). */
export function scrollToElement(el: Element): void {
  try {
    if (_reduceMotion == null) {
      try {
        _reduceMotion = !!window?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      } catch {
        _reduceMotion = false;
      }
    }
    const behavior: ScrollBehavior = _reduceMotion ? 'auto' : 'smooth';
    const scrollContainer = findScrollableAncestor(el);
    const overlay = computeOverlayOffset(scrollContainer);
    const headerH = overlay > 0 ? overlay : detectFixedHeaderHeight();
    const offset = headerH + SCROLL_TOP_PADDING;

    if (scrollContainer) {
      const containerRect = scrollContainer.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const targetTop = Math.max(0, scrollContainer.scrollTop + (elRect.top - containerRect.top) - offset);
      scrollContainer.scrollTo({ top: targetTop, behavior });
    } else {
      const rect = el.getBoundingClientRect();
      const scrollY = Number.isFinite(window.scrollY) ? window.scrollY : (window.pageYOffset || 0);
      const targetY = Math.max(0, scrollY + rect.top - offset);
      window.scrollTo({ top: targetY, behavior });
    }
  } catch {
    safe(() => el.scrollIntoView(true));
  }
}

export function cleanupOwnedElements(selectorFallback?: string): void {
  const selector =
    selectorFallback ||
    `.toc-edge-dock[data-toc-owner="${EXTENSION_OWNER}"], .toc-floating[data-toc-owner="${EXTENSION_OWNER}"], .toc-overlay[data-toc-owner="${EXTENSION_OWNER}"], .toc-toast-container[data-toc-owner="${EXTENSION_OWNER}"]`;
  try {
    const shadow = getTocShadowRootSync();
    const scopes: Array<ShadowRoot | Document> = shadow ? [shadow, document] : [document];
    for (const scope of scopes) {
      if (!scope?.querySelectorAll) continue;
      const matches = scope.querySelectorAll(selector);
      for (const el of matches) {
        const cleanup = (el as HTMLElement).__TOC_CLEANUP__;
        if (typeof cleanup === 'function') safe(() => cleanup());
        safe(() => el.remove());
      }
    }
  } catch (e) {
    debug('[toc] cleanupOwnedElements failed:', e);
  }
}
