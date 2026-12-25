import { collectBySelector, uniqueInDocumentOrder } from './dom-utils.js';
import { detectContentRegion } from './content-region.js';
import { TOC_TEXT_MAX_LEN, TOC_MAX_ITEMS, TOC_MAX_CANDIDATES } from './constants.js';
import { dedupeMirrorItems, debug, safe } from './core-utils.js';

export interface TocItem {
  id: string;
  el: Element;
  text: string;
  level: number;
  source?: string;
  _userSelected?: boolean;
  _node?: HTMLElement;
}

export interface TocMeta {
  truncated: boolean;
  maxItems: number;
  totalCandidates: number;
  customCount?: number;
  headingCount?: number;
}

export type TocBuildResult =
  | { aborted: true }
  | { items: TocItem[]; meta: TocMeta };

interface InternalTocItem extends TocItem {
  _pos?: { left: number; top: number; right: number; bottom: number };
}

const HIDDEN_TEXT_CLASS_RE = /(?:^|\s)(?:sr-only|visually-hidden|cdk-visually-hidden|hide-visually)(?:\s|$)/i;

function isHiddenTextNode(node: Node): boolean {
  if (!node || (node as Element).nodeType !== 1) return false;
  const el = node as Element;
  if (safe(() => el.getAttribute?.('aria-hidden') === 'true', false)) return true;
  const cls = el.className;
  return typeof cls === 'string' && HIDDEN_TEXT_CLASS_RE.test(cls);
}

/** Extract bounded visible text from a DOM subtree, skipping visually-hidden nodes. */
export function getBoundedText(
  root: Node,
  opts?: { maxChars?: number; maxNodes?: number; maxDepth?: number }
): string {
  const positiveInt = (v: unknown, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.max(1, Math.floor(n)) : fb;
  };
  const maxChars = positiveInt(opts?.maxChars, 200);
  const maxNodes = positiveInt(opts?.maxNodes, 200);
  const maxDepth = positiveInt(opts?.maxDepth, 8);
  let text = '';
  let visited = 0;
  const stack: Array<{ node: Node; depth: number }> = [{ node: root, depth: 0 }];

  while (stack.length && text.length < maxChars && visited < maxNodes) {
    const item = stack.pop();
    if (!item?.node) continue;
    const { node, depth } = item;
    visited++;
    if (node.nodeType === 3 || node.nodeType === 4) {
      const value = String(node.nodeValue || '');
      if (value) text += value.slice(0, maxChars - text.length);
      continue;
    }
    if (isHiddenTextNode(node) || depth >= maxDepth) continue;
    const children = node.childNodes;
    if (!children?.length) continue;
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push({ node: children[i], depth: depth + 1 });
    }
  }
  return text;
}

// Yield control back to the browser so a long TOC build does not block
// input/animation on the main thread. Prefer scheduler.yield() (Chrome 129+,
// yields within the task rather than waiting a full frame), then fall back to
// requestAnimationFrame, then setTimeout(0). If none are available (a
// locked-down host or a test sandbox), resolve immediately — the build still
// completes, just without yielding. Resolved once at module load.
let _yieldFn: (() => Promise<void>) | null = null;
(function resolveYield() {
  const sched = safe(() => (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler);
  if (sched && typeof sched.yield === 'function') {
    const yieldMethod = sched.yield.bind(sched);
    _yieldFn = () => yieldMethod();
    return;
  }
  const raf = safe(() => globalThis.requestAnimationFrame);
  if (typeof raf === 'function') {
    _yieldFn = () => new Promise<void>((resolve) => { raf(() => resolve()); });
    return;
  }
  const st = safe(() => globalThis.setTimeout);
  if (typeof st === 'function') {
    _yieldFn = () => new Promise<void>((resolve) => { st(resolve, 0); });
    return;
  }
  _yieldFn = () => Promise.resolve();
})();

function yieldToMain(): Promise<void> {
  return _yieldFn ? _yieldFn() : Promise.resolve();
}

// Elements processed per chunk before yielding to the main thread.
const PHASE_BATCH = 64;
const COLLAPSE_WS_RE = /\s+/g;

function getTrimmedText(el: Element): string {
  let rawText = getBoundedText(el, { maxChars: TOC_TEXT_MAX_LEN * 4, maxNodes: 160, maxDepth: 8 });
  rawText = rawText.trim();
  rawText = rawText.replace(COLLAPSE_WS_RE, ' ');
  return rawText.length > TOC_TEXT_MAX_LEN ? rawText.substring(0, TOC_TEXT_MAX_LEN) + '...' : rawText;
}

function getTocItemLevel(el: Element): number {
  if (el) {
    // Honor explicit ARIA heading levels (role="heading" aria-level="N")
    // before falling back to the tag name.
    const ariaLevel = safe(() => el.getAttribute?.('aria-level'));
    const ariaParsed = ariaLevel ? parseInt(ariaLevel, 10) : NaN;
    if (ariaParsed >= 1 && ariaParsed <= 6) return ariaParsed;
    const match = /^H([1-6])$/.exec(el.tagName || '');
    if (match) return parseInt(match[1], 10);
  }
  return 2;
}

async function buildTocItemsFromSelectors(
  selectors: Array<{ type: string; expr: string; _root?: Element | Document }>,
  cfg: { keepEmptyText?: boolean },
  signal?: { aborted?: boolean }
): Promise<TocBuildResult> {
  if (signal && signal.aborted) return { aborted: true };
  const elements: Element[] = [];
  const list = Array.isArray(selectors) ? selectors : [];
  const perSelectorLimit = Math.max(1, Math.floor(TOC_MAX_CANDIDATES / Math.max(1, list.length)));

  for (let i = 0; i < list.length && elements.length < TOC_MAX_CANDIDATES; i++) {
    const sel = list[i];
    try {
      const selectorBudget = Math.min(perSelectorLimit, TOC_MAX_CANDIDATES - elements.length);
      const nodes = collectBySelector(sel, selectorBudget);
      const limit = Math.min(nodes.length, selectorBudget);
      for (let k = 0; k < limit; k++) {
        elements.push(nodes[k]);
      }
    } catch (e) {
      debug('[toc] collectBySelector failed:', e);
    }
  }

  const keepEmpty = !!(cfg && cfg.keepEmptyText);
  const allUniq = uniqueInDocumentOrder(elements);
  let truncated = false;

  // Note: a previous "keep top-3 heading levels" proportionality filter
  // lived here. It was removed because it amputated legitimate deep levels
  // (h4/h5/h6) on documents that use all six levels. Nav/footer noise is
  // now handled upstream by content-region scoping (buildTocItems) plus the
  // visibility/geometry filter below.
  let candidates = allUniq;
  if (candidates.length > TOC_MAX_CANDIDATES) {
    candidates = candidates.slice(0, TOC_MAX_CANDIDATES);
    truncated = true;
  }

  // Phase 1: Batch-read all geometry in a tight loop (avoids forced reflows)
  // Order: cheap property reads first, expensive getComputedStyle last
  const geoData: Array<{ el: Element; rect: DOMRect } | null> = [];
  const docEl = document.documentElement;
  const docScrollW = (docEl && docEl.scrollWidth) || 0;
  const docScrollH = (docEl && docEl.scrollHeight) || 0;
  for (let m = 0; m < candidates.length; m++) {
    // Check cancellation every element (not only at batch boundaries) so a
    // superseded build bails within ~1 element instead of running up to
    // PHASE_BATCH reads of getComputedStyle/getBoundingClientRect.
    if (signal && signal.aborted) return { aborted: true };
    if (m > 0 && m % PHASE_BATCH === 0) {
      await yieldToMain();
      // Re-check after resuming — the build may have been cancelled while parked.
      if (signal && signal.aborted) return { aborted: true };
    }
    const el = candidates[m] as HTMLElement;
    if (!el || !el.isConnected) { geoData.push(null); continue; }
    // aria-hidden="true" — element is semantically hidden
    try {
      if (el.getAttribute('aria-hidden') === 'true') { geoData.push(null); continue; }
    } catch { /* host element attribute access may fail on exotic/SVG nodes */ }
    // Cheap dimension check — eliminates most hidden elements without getComputedStyle
    let ow: number, oh: number;
    try { ow = el.offsetWidth; oh = el.offsetHeight; } catch { geoData.push(null); continue; }
    if (ow === 0 || oh === 0) { geoData.push(null); continue; }
    // Cheap offsetParent check — catches display:none ancestors in most cases
    let offsetParent: Element | null;
    try { offsetParent = el.offsetParent; } catch { geoData.push(null); continue; }
    // Now do the expensive style recalculation only for survivors
    let style: CSSStyleDeclaration;
    try { style = window.getComputedStyle(el); } catch { geoData.push(null); continue; }
    if (!style || style.display === 'none') { geoData.push(null); continue; }
    if (offsetParent === null && style.position !== 'fixed') { geoData.push(null); continue; }
    if (style.visibility === 'hidden' || style.visibility === 'collapse') { geoData.push(null); continue; }
    const opacity = parseFloat(style.opacity);
    if (Number.isFinite(opacity) && opacity <= 0) { geoData.push(null); continue; }
    // clip-path hiding (clip-path: inset(100%), polygon(0…), etc.)
    const clipPath = style.clipPath;
    if (clipPath && clipPath !== 'none') { geoData.push(null); continue; }
    let rect: DOMRect;
    try { rect = el.getBoundingClientRect(); } catch { geoData.push(null); continue; }
    if (!rect || rect.width === 0 || rect.height === 0) { geoData.push(null); continue; }
    // Too small to be a visible heading — catches .sr-only (1×1 px) tricks
    if (rect.width < 2 || rect.height < 2) { geoData.push(null); continue; }
    // Far off-screen in DOCUMENT coordinates (rect + current scroll), NOT
    // viewport coordinates. A heading legitimately scrolled out of view has
    // a normal document position; only headings hidden via position:absolute;
    // top/left:-9999px (or transform: translate(-9999px)) sit far outside the
    // document. Using viewport rects here would wrongly drop the upper
    // headings after scrolling down a long page — the TOC would lose items
    // above the viewport (e.g. after clicking a lower TOC entry and the
    // post-navigation rebuild running while scrolled). Scroll is read per
    // element so it matches this element's viewport rect even if the page
    // scrolls during a chunked build.
    const sx = (typeof window.scrollX === 'number' ? window.scrollX : (window.pageXOffset || 0)) || 0;
    const sy = (typeof window.scrollY === 'number' ? window.scrollY : (window.pageYOffset || 0)) || 0;
    const docLeft = rect.left + sx;
    const docTop = rect.top + sy;
    const maxAllowedW = docScrollW + 1000;
    const maxAllowedH = docScrollH + 1000;
    let farOffscreen = docLeft < -1000 || docTop < -1000
      || docLeft > maxAllowedW || docTop > maxAllowedH;
    // On SPAs where html/body is viewport-locked (height: 100vh; overflow: hidden)
    // and content scrolls inside an inner overflow:auto container, docScrollH is
    // only the viewport height while legitimate items inside that scroll container
    // can sit far above (scrollTop > 1000) or below (rect.top > docScrollH + 1000).
    // Expand the effective scroll coordinates using scrollable ancestors before
    // treating the element as offscreen-hidden.
    if (farOffscreen) {
      let effLeft = docLeft;
      let effTop = docTop;
      let effMaxW = maxAllowedW;
      let effMaxH = maxAllowedH;
      let sAnc = el.parentElement;
      for (let sd = 0; sd < 10 && sAnc; sd++) {
        try {
          if (sAnc.scrollHeight > sAnc.clientHeight + 2) {
            effTop += sAnc.scrollTop || 0;
            const ancRectY = sAnc.getBoundingClientRect ? sAnc.getBoundingClientRect().top : 0;
            const ancExtentH = ancRectY + sy + sAnc.scrollHeight + 1000;
            if (ancExtentH > effMaxH) effMaxH = ancExtentH;
          }
          if (sAnc.scrollWidth > sAnc.clientWidth + 2) {
            effLeft += sAnc.scrollLeft || 0;
            const ancRectX = sAnc.getBoundingClientRect ? sAnc.getBoundingClientRect().left : 0;
            const ancExtentW = ancRectX + sx + sAnc.scrollWidth + 1000;
            if (ancExtentW > effMaxW) effMaxW = ancExtentW;
          }
        } catch { /* host ancestor layout probe may fail on detached nodes */ }
        sAnc = sAnc.parentElement;
      }
      farOffscreen = effLeft < -1000 || effTop < -1000
        || effLeft > effMaxW || effTop > effMaxH;
    }
    if (farOffscreen) { geoData.push(null); continue; }
    geoData.push({ el, rect });
  }

  if (signal && signal.aborted) return { aborted: true };
  await yieldToMain();

  // Phase 2: Filter using cached geometry — parent clipping + text extraction only for survivors
  // Per-build caches: ancestors are shared across many headings (a page's
  // <article>/<main>/<section> typically wrap dozens of h2/h3), so caching
  // their computed styles + rects collapses O(items × ancestors) style reads
  // into O(unique ancestors). Scoped to this single build only — the DOM may
  // mutate between rebuilds, so the caches must never persist across calls.
  const ancStyleCache = new Map<Element, CSSStyleDeclaration>();
  const ancRectCache = new Map<Element, DOMRect>();
  let items: InternalTocItem[] = [];
  for (let g = 0; g < geoData.length; g++) {
    if (signal && signal.aborted) return { aborted: true };
    if (g > 0 && g % PHASE_BATCH === 0) {
      await yieldToMain();
      if (signal && signal.aborted) return { aborted: true };
    }
    const entry = geoData[g];
    if (!entry) continue;
    const el2 = entry.el;
    const rect2 = entry.rect;

    // Parent clipping check (only for survivors that passed cheap checks)
    // Excludes headings truly hidden by collapsed/zero-size containers,
    // but preserves headings that are simply below the fold in a scrollable page.
    // Single-pass ancestor scan: build chain once, then scan linearly
    // instead of nested while-loops with O(depth²) getComputedStyle calls.
    let clipped = false;
    const ancestors: Element[] = [];
    let ancNode = el2.parentElement;
    for (let ai = 0; ai < 6 && ancNode; ai++) {
      ancestors.push(ancNode);
      ancNode = ancNode.parentElement;
    }
    // Track if any ancestor between el and a clipping parent is scrollable
    let scrollableBelow = false;
    for (let ai2 = 0; ai2 < ancestors.length; ai2++) {
      const ancestor = ancestors[ai2] as HTMLElement;
      let ancStyle: CSSStyleDeclaration | undefined = ancStyleCache.get(ancestor);
      if (!ancStyle) {
        try { ancStyle = window.getComputedStyle(ancestor); } catch { break; }
        if (ancStyle) ancStyleCache.set(ancestor, ancStyle);
      }
      if (!ancStyle) continue;
      // Check if this ancestor is scrollable (with actual overflow)
      const ancOv = ancStyle.overflow || ancStyle.overflowY;
      if (ancOv === 'auto' || ancOv === 'scroll') {
        try {
          if (ancestor.scrollHeight > ancestor.clientHeight + 2) {
            scrollableBelow = true;
          }
        } catch { /* host ancestor scroll probe may fail */ }
      }
      // Check if this ancestor clips
      const clips = ancStyle.overflow === 'hidden' || ancStyle.overflow === 'clip'
        || ancStyle.overflowX === 'hidden' || ancStyle.overflowX === 'clip'
        || ancStyle.overflowY === 'hidden' || ancStyle.overflowY === 'clip';
      if (clips) {
        // Only clip if no scrollable ancestor sits between el and this clipping parent
        if (!scrollableBelow) {
          let parentRect: DOMRect | undefined = ancRectCache.get(ancestor);
          if (!parentRect) {
            try { parentRect = ancestor.getBoundingClientRect(); } catch { break; }
            if (parentRect) ancRectCache.set(ancestor, parentRect);
          }
          // Only clip if heading is completely outside AND the clipping parent
          // has negligible height (collapsed/tab) — not a full-height layout container
          const isCollapsed = ancestor.clientHeight < 10 || ancestor.offsetWidth < 10;
          if (isCollapsed && (rect2.right <= parentRect.left || rect2.left >= parentRect.right
            || rect2.bottom <= parentRect.top || rect2.top >= parentRect.bottom)) {
            clipped = true;
            break;
          }
        }
        // If scrollable ancestor exists, the heading can be scrolled into view — skip clip
        scrollableBelow = false; // reset for next potential clipping ancestor
      }
    }
    if (clipped) continue;

    const text = getTrimmedText(el2);
    if (!keepEmpty && (!text || text.length === 0)) continue;
    // Drop icon/glyph-only headings (e.g. a lone "#" anchor or "¶ copy link")
    // that contain no letters or digits — a common source of nav noise.
    if (!keepEmpty && !/[\p{L}\p{N}]/u.test(text)) continue;

    items.push({
      id: 'toc-item-' + items.length,
      el: el2,
      text,
      level: getTocItemLevel(el2),
      source: undefined,
      _pos: { left: rect2.left, top: rect2.top, right: rect2.right, bottom: rect2.bottom },
    });
    if (items.length >= TOC_MAX_ITEMS) {
      truncated = true;
      break;
    }
  }

  // Deduplicate mirror copies: identical-text headings that sit at the same
  // visual position (e.g. a sticky duplicate). Repeated section titles at
  // different positions are intentionally preserved.
  items = dedupeMirrorItems(items);

  return {
    items,
    meta: {
      truncated,
      maxItems: TOC_MAX_ITEMS,
      totalCandidates: allUniq.length,
    },
  };
}

function buildDefaultHeadingExpr(maxLvl: number): string {
  const tags: string[] = [];
  for (let hl = 1; hl <= maxLvl; hl++) tags.push('h' + hl);
  tags.push('[role="heading"]');
  return tags.join(', ');
}

/**
 * When multiple custom selectors (or a broad selector) match BOTH an outer
 * container and an inner descendant element (e.g. `.message-row` + `.message-text`),
 * drop the outer container and keep the more specific inner element so the same
 * block never appears twice in the TOC.
 */
function dedupeNestedItems<T extends { id: string; el: Element }>(items: T[]): T[] {
  if (!items || items.length <= 1) return items;
  const filtered: T[] = [];
  for (let i = 0; i < items.length; i++) {
    const elA = items[i] && items[i].el;
    let wrapsAnother = false;
    if (elA && typeof elA.contains === 'function') {
      for (let j = 0; j < items.length; j++) {
        if (i === j) continue;
        const elB = items[j] && items[j].el;
        if (elB && elB !== elA && elA.contains(elB)) {
          wrapsAnother = true;
          break;
        }
      }
    }
    if (!wrapsAnother) filtered.push(items[i]);
  }
  if (filtered.length !== items.length) {
    for (let k = 0; k < filtered.length; k++) {
      filtered[k].id = 'toc-item-' + k;
    }
  }
  return filtered;
}

const VISUALLY_HIDDEN_HEADING_SEL = '.cdk-visually-hidden, .sr-only, .visually-hidden, [aria-hidden="true"]';

/**
 * Find the tightest container that holds all user-picked items so hybrid
 * `includeHeadings` mode searches only inside the conversation/content flow
 * instead of pulling in sidebar/header/nav headings.
 */
function resolveConversationHeadingRoot(
  customItems: Array<{ el: Element }>,
  regionRoot: Element | null
): Element | Document | undefined {
  if (!customItems || customItems.length === 0) return regionRoot || undefined;

  if (customItems.length >= 2) {
    const lca = safe(() => {
      const first = customItems[0].el;
      const last = customItems[customItems.length - 1].el;
      if (!first || !last) return null;
      const ancestors = new Set<Element>();
      let walk: Element | null = first.parentElement;
      while (walk && walk !== document.body && walk !== document.documentElement) {
        ancestors.add(walk);
        walk = walk.parentElement;
      }
      let walk2: Element | null = last.parentElement;
      while (walk2 && walk2 !== document.body && walk2 !== document.documentElement) {
        if (ancestors.has(walk2)) return walk2;
        walk2 = walk2.parentElement;
      }
      return null;
    }, null);
    if (lca) return lca;
  } else {
    // Single picked item: prefer an enclosing main/log/feed or scrollable container
    const enclosing = safe(() => {
      let cur = customItems[0].el ? customItems[0].el.parentElement : null;
      for (let d = 0; d < 8 && cur && cur !== document.body && cur !== document.documentElement; d++) {
        const tag = String(cur.tagName || '').toLowerCase();
        const role = (cur.getAttribute && cur.getAttribute('role')) || '';
        if (tag === 'main' || tag === 'article' || role === 'log' || role === 'feed') {
          return cur;
        }
        if (cur.scrollHeight > cur.clientHeight + 20) {
          return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    }, null);
    if (enclosing) return enclosing;
  }

  if (regionRoot && typeof regionRoot.contains === 'function') {
    for (let hc = 0; hc < customItems.length; hc++) {
      if (customItems[hc].el && !regionRoot.contains(customItems[hc].el)) {
        return undefined;
      }
    }
    return regionRoot;
  }
  return undefined;
}

export async function buildTocItems(
  cfg: {
    selectors?: Array<{ type: string; expr: string; _root?: Element | Document }>;
    keepEmptyText?: boolean;
    includeHeadings?: boolean;
    scopeSelector?: string;
    maxHeadingLevel?: number;
  },
  signal?: { aborted?: boolean }
): Promise<TocBuildResult> {
  if (signal && signal.aborted) return { aborted: true };
  const base = Array.isArray(cfg.selectors) ? cfg.selectors : [];
  let isCustom = false;
  for (let bi = 0; bi < base.length; bi++) {
    if (base[bi] && base[bi].expr) { isCustom = true; break; }
  }
  // Copy the array so region-scoping replacements below never mutate cfg.selectors.
  let combined: Array<{ type: string; expr: string; _root?: Element | Document }> = base.slice();

  // User-picked explicit conversation/content scope takes top priority over
  // automatic content-region detection and strictly keeps sidebar/header noise out.
  let explicitScopeRoot: Element | null = null;
  const scopeSel = typeof cfg.scopeSelector === 'string' ? cfg.scopeSelector.trim() : '';
  if (scopeSel && typeof document !== 'undefined' && typeof document.querySelector === 'function') {
    const foundScope = safe(() => document.querySelector(scopeSel), null);
    if (foundScope && foundScope !== document.body && foundScope !== document.documentElement) {
      explicitScopeRoot = foundScope;
    }
  }

  // Detect the content region once as fallback when no explicit scope is active.
  let region: { root?: Element | null; source?: string } | null = null;
  if (!explicitScopeRoot) {
    region = safe(() => detectContentRegion(), null);
  }
  const regionRoot = (region && region.root && region.source !== 'fallback') ? region.root : null;
  const activeRoot = explicitScopeRoot || regionRoot;

  const maxLvl = Number.isFinite(cfg.maxHeadingLevel) ? Math.max(1, Math.min(6, Math.floor(cfg.maxHeadingLevel as number))) : 6;

  let scopedToAutoRegion = false;
  if (combined.length === 0) {
    // Default path: H1–H6 + ARIA headings inside the explicit scope or auto content region.
    combined = [{ type: 'css', expr: buildDefaultHeadingExpr(maxLvl), _root: activeRoot || undefined }];
  } else if (explicitScopeRoot) {
    // Explicit user-picked scope: strictly bind custom selectors inside it.
    for (let eci = 0; eci < combined.length; eci++) {
      if (!combined[eci]._root) {
        combined[eci] = { type: combined[eci].type, expr: combined[eci].expr, _root: explicitScopeRoot };
      }
    }
  } else if (regionRoot) {
    scopedToAutoRegion = true;
    // Auto content region: scope each selector (copy so stored config objects are never mutated).
    for (let ci = 0; ci < combined.length; ci++) {
      if (!combined[ci]._root) {
        combined[ci] = { type: combined[ci].type, expr: combined[ci].expr, _root: regionRoot };
      }
    }
  }

  let result = await buildTocItemsFromSelectors(combined, cfg, signal);
  if ('aborted' in result) return { aborted: true };

  // True when every custom selector is just a generic heading tag list
  // (e.g. `h2`, `h1, h2, h3`) where region scoping is needed to keep
  // sidebar/footer headings out. More specific user-picked selectors
  // (classes, attributes, combinators) can expand beyond a narrow
  // auto-detected content region when the whole page has more matches.
  const isGenericHeadingOnly = (sels: Array<{ type: string; expr: string }>): boolean => {
    for (let gi = 0; gi < sels.length; gi++) {
      const s = sels[gi];
      if (!s) continue;
      const parts = String(s.expr || '').split(',');
      for (let pi = 0; pi < parts.length; pi++) {
        const p = parts[pi].trim().toLowerCase();
        if (!p) continue;
        if (!/^(?:h[1-6]|\[role=["']heading["']\])$/.test(p)) return false;
      }
    }
    return true;
  };

  // Only retry unscoped against an AUTO-detected region (never escape an
  // explicit user-picked scopeSelector!).
  const currentCount = result.items.length;
  const shouldRetryUnscoped = !explicitScopeRoot && scopedToAutoRegion && isCustom && (
    currentCount === 0 || !isGenericHeadingOnly(combined)
  );
  if (shouldRetryUnscoped) {
    const unscoped = combined.map((s) => ({ type: s.type, expr: s.expr }));
    const retry = await buildTocItemsFromSelectors(unscoped, cfg, signal);
    if ('aborted' in retry) return { aborted: true };
    if (retry.items.length > currentCount) result = retry;
  }
  // Filter ARIA headings beyond maxHeadingLevel on the auto path.
  if (!isCustom && maxLvl < 6 && result.items.length > 0) {
    result.items = result.items.filter((item) => (item.level || 2) <= maxLvl);
  }
  // Mark items from user-configured selectors and merge H1–H6 sub-headings by default.
  if (isCustom) {
    // Drop outer containers that wrap another matched custom item (common
    // when two saved selectors hit a wrapper and its inner text node).
    result.items = dedupeNestedItems(result.items);
    for (let si = 0; si < result.items.length; si++) {
      result.items[si].source = 'custom';
    }
    // Always merge H1–H6 sub-headings beneath picked custom items (3-pillar model).
    const customItems = result.items;
    if (customItems.length > 0) {
      for (let ci2 = 0; ci2 < customItems.length; ci2++) {
        customItems[ci2].level = 1;
      }
    }
    const headingRoot = explicitScopeRoot || resolveConversationHeadingRoot(customItems, regionRoot);
    const headingRes = await buildTocItemsFromSelectors(
      [{ type: 'css', expr: buildDefaultHeadingExpr(maxLvl), _root: headingRoot }],
      cfg,
      signal
    );
    if ('aborted' in headingRes) return { aborted: true };
    const rawHeadings = headingRes.items;
    const customElSet = new Set<Element>();
    for (let ce = 0; ce < customItems.length; ce++) {
      if (customItems[ce].el) customElSet.add(customItems[ce].el);
    }
    const headingItems: TocItem[] = [];
    for (let hi = 0; hi < rawHeadings.length; hi++) {
      const hItem = rawHeadings[hi];
      if (!hItem || !hItem.el) continue;
      if (maxLvl < 6 && (hItem.level || 2) > maxLvl) continue;
      if (customElSet.has(hItem.el)) continue;
      if (safe(() => !!hItem.el.closest?.(VISUALLY_HIDDEN_HEADING_SEL), false)) continue;
      // Avoid duplicating a heading wrapped inside a picked element with identical text,
      // or a heading that wraps a picked inner element (e.g. <h2><span>Title</span></h2>).
      let dupWithCustom = false;
      for (let ck = 0; ck < customItems.length; ck++) {
        const cEl = customItems[ck].el;
        if (!cEl) continue;
        if (typeof cEl.contains === 'function' && cEl.contains(hItem.el) && customItems[ck].text === hItem.text) {
          dupWithCustom = true;
          break;
        }
        if (typeof hItem.el.contains === 'function' && hItem.el.contains(cEl)) {
          dupWithCustom = true;
          break;
        }
      }
      if (dupWithCustom) continue;
      if (customItems.length > 0) {
        hItem.level = Math.min(6, (hItem.level || 2) + 1);
      }
      hItem.source = 'custom-heading';
      headingItems.push(hItem);
    }
    let merged = customItems.concat(headingItems);
    merged.sort((a, b) => {
      if (a.el === b.el) return a.source === 'custom' ? -1 : 1;
      try {
        if (a.el && typeof a.el.compareDocumentPosition === 'function') {
          const pos = a.el.compareDocumentPosition(b.el);
          if (pos & 4) return -1;
          if (pos & 2) return 1;
        }
      } catch { /* nodes may come from disconnected/cross-shadow trees */ }
      return 0;
    });
    let mergedTruncated = !!(result.meta.truncated || headingRes.meta.truncated);
    if (merged.length > TOC_MAX_ITEMS) {
      merged = merged.slice(0, TOC_MAX_ITEMS);
      mergedTruncated = true;
    }
    for (let mi = 0; mi < merged.length; mi++) {
      merged[mi].id = 'toc-item-' + mi;
    }
    result = {
      items: merged,
      meta: {
        truncated: mergedTruncated,
        maxItems: TOC_MAX_ITEMS,
        totalCandidates:
          (result.meta.totalCandidates || customItems.length) +
          (headingRes.meta.totalCandidates || headingItems.length),
        customCount: customItems.length,
        headingCount: headingItems.length,
      },
    };
  }
  return result;
}
