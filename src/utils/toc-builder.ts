import { collectBySelector, uniqueInDocumentOrder } from './dom-utils.js';
import { detectContentRegion } from './content-region.js';
import { TOC_TEXT_MAX_LEN, TOC_MAX_ITEMS, TOC_MAX_CANDIDATES } from './constants.js';
import { dedupeMirrorItems, debug, safe } from './core-utils.js';
import type { SiteConfig, SiteSelector } from '../shared/primitives.js';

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

export interface TocBuildOptions {
  maxHeadingLevel?: number;
  signal?: { aborted?: boolean };
}

interface InternalTocItem extends TocItem {
  _pos?: { left: number; top: number; right: number; bottom: number };
}

interface ResolvedScope {
  explicitScopeRoot: Element | null;
  regionRoot: Element | null;
  activeRoot: Element | null;
}

interface GeoEntry {
  el: Element;
  rect: DOMRect;
}

const HIDDEN_TEXT_CLASS_RE = /(?:^|\s)(?:sr-only|visually-hidden|cdk-visually-hidden|hide-visually)(?:\s|$)/i;
const VISUALLY_HIDDEN_HEADING_SEL = '.cdk-visually-hidden, .sr-only, .visually-hidden, [aria-hidden="true"]';
const PHASE_BATCH = 64;
const COLLAPSE_WS_RE = /\s+/g;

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
// requestAnimationFrame, then setTimeout(0). Resolved once at module load.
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

function getTrimmedText(el: Element): string {
  let rawText = getBoundedText(el, { maxChars: TOC_TEXT_MAX_LEN * 4, maxNodes: 160, maxDepth: 8 });
  rawText = rawText.trim().replace(COLLAPSE_WS_RE, ' ');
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

function buildDefaultHeadingExpr(maxLvl: number): string {
  const tags: string[] = [];
  for (let hl = 1; hl <= maxLvl; hl++) tags.push('h' + hl);
  tags.push('[role="heading"]');
  return tags.join(', ');
}

function normalizeMaxHeadingLevel(raw: number | undefined): number {
  return Number.isFinite(raw) ? Math.max(1, Math.min(6, Math.floor(raw as number))) : 6;
}

function emptyBuildResult(): { items: TocItem[]; meta: TocMeta } {
  return {
    items: [],
    meta: { truncated: false, maxItems: TOC_MAX_ITEMS, totalCandidates: 0 },
  };
}

// ---------------------------------------------------------------------------
// Candidate collection, geometry filtering, and clipping checks
// ---------------------------------------------------------------------------

function collectUniqueCandidates(
  selectors: SiteSelector[],
  root: Element | Document | undefined
): { candidates: Element[]; totalCandidates: number; truncated: boolean } {
  const elements: Element[] = [];
  const list = Array.isArray(selectors) ? selectors : [];
  const perSelectorLimit = Math.max(1, Math.floor(TOC_MAX_CANDIDATES / Math.max(1, list.length)));

  for (let i = 0; i < list.length && elements.length < TOC_MAX_CANDIDATES; i++) {
    const sel = list[i];
    try {
      const selectorBudget = Math.min(perSelectorLimit, TOC_MAX_CANDIDATES - elements.length);
      const nodes = collectBySelector(sel, selectorBudget, root);
      const limit = Math.min(nodes.length, selectorBudget);
      for (let k = 0; k < limit; k++) elements.push(nodes[k]);
    } catch (e) {
      debug('[toc] collectBySelector failed:', e);
    }
  }

  const allUniq = uniqueInDocumentOrder(elements);
  const truncated = allUniq.length > TOC_MAX_CANDIDATES;
  const candidates = truncated ? allUniq.slice(0, TOC_MAX_CANDIDATES) : allUniq;
  return { candidates, totalCandidates: allUniq.length, truncated };
}

/**
 * Check whether an element sits far outside the document (off-screen hiding
 * like `left: -9999px`) while accounting for SPA inner scroll containers.
 */
function isFarOffscreen(el: HTMLElement, rect: DOMRect, docScrollW: number, docScrollH: number): boolean {
  const sx = (typeof window.scrollX === 'number' ? window.scrollX : (window.pageXOffset || 0)) || 0;
  const sy = (typeof window.scrollY === 'number' ? window.scrollY : (window.pageYOffset || 0)) || 0;
  const docLeft = rect.left + sx;
  const docTop = rect.top + sy;
  const maxAllowedW = docScrollW + 1000;
  const maxAllowedH = docScrollH + 1000;
  const outsideDoc = docLeft < -1000 || docTop < -1000 || docLeft > maxAllowedW || docTop > maxAllowedH;
  if (!outsideDoc) return false;

  // On SPAs where html/body is viewport-locked and content scrolls inside an
  // inner overflow:auto container, expand effective coordinates via scrollable ancestors.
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
  return effLeft < -1000 || effTop < -1000 || effLeft > effMaxW || effTop > effMaxH;
}

/** Phase 1: Batch-read geometry & visibility in chunks (cheap checks first). */
async function collectVisibleGeometry(
  candidates: Element[],
  signal?: { aborted?: boolean }
): Promise<{ aborted: true } | { geoData: Array<GeoEntry | null> }> {
  const geoData: Array<GeoEntry | null> = [];
  const docEl = document.documentElement;
  const docScrollW = (docEl && docEl.scrollWidth) || 0;
  const docScrollH = (docEl && docEl.scrollHeight) || 0;

  for (let m = 0; m < candidates.length; m++) {
    if (signal?.aborted) return { aborted: true };
    if (m > 0 && m % PHASE_BATCH === 0) {
      await yieldToMain();
      if (signal?.aborted) return { aborted: true };
    }
    const el = candidates[m] as HTMLElement;
    if (!el || !el.isConnected) { geoData.push(null); continue; }
    try {
      if (el.getAttribute('aria-hidden') === 'true') { geoData.push(null); continue; }
    } catch { /* host element attribute access may fail on exotic/SVG nodes */ }

    let ow: number, oh: number;
    try { ow = el.offsetWidth; oh = el.offsetHeight; } catch { geoData.push(null); continue; }
    if (ow === 0 || oh === 0) { geoData.push(null); continue; }

    let offsetParent: Element | null;
    try { offsetParent = el.offsetParent; } catch { geoData.push(null); continue; }

    let style: CSSStyleDeclaration;
    try { style = window.getComputedStyle(el); } catch { geoData.push(null); continue; }
    if (!style || style.display === 'none') { geoData.push(null); continue; }
    if (offsetParent === null && style.position !== 'fixed') { geoData.push(null); continue; }
    if (style.visibility === 'hidden' || style.visibility === 'collapse') { geoData.push(null); continue; }
    const opacity = parseFloat(style.opacity);
    if (Number.isFinite(opacity) && opacity <= 0) { geoData.push(null); continue; }
    const clipPath = style.clipPath;
    if (clipPath && clipPath !== 'none') { geoData.push(null); continue; }

    let rect: DOMRect;
    try { rect = el.getBoundingClientRect(); } catch { geoData.push(null); continue; }
    // Drop zero-size and 1x1 .sr-only rects
    if (!rect || rect.width < 2 || rect.height < 2) { geoData.push(null); continue; }

    if (isFarOffscreen(el, rect, docScrollW, docScrollH)) { geoData.push(null); continue; }
    geoData.push({ el, rect });
  }

  return { geoData };
}

/** Single-pass ancestor scan checking whether a collapsed clipping parent hides `el`. */
function isClippedByCollapsedAncestor(
  el: Element,
  rect: DOMRect,
  ancStyleCache: Map<Element, CSSStyleDeclaration>,
  ancRectCache: Map<Element, DOMRect>
): boolean {
  const ancestors: Element[] = [];
  let ancNode = el.parentElement;
  for (let ai = 0; ai < 6 && ancNode; ai++) {
    ancestors.push(ancNode);
    ancNode = ancNode.parentElement;
  }

  let scrollableBelow = false;
  for (let ai2 = 0; ai2 < ancestors.length; ai2++) {
    const ancestor = ancestors[ai2] as HTMLElement;
    let ancStyle = ancStyleCache.get(ancestor);
    if (!ancStyle) {
      try { ancStyle = window.getComputedStyle(ancestor); } catch { break; }
      if (ancStyle) ancStyleCache.set(ancestor, ancStyle);
    }
    if (!ancStyle) continue;

    const ancOv = ancStyle.overflow || ancStyle.overflowY;
    if (ancOv === 'auto' || ancOv === 'scroll') {
      try {
        if (ancestor.scrollHeight > ancestor.clientHeight + 2) scrollableBelow = true;
      } catch { /* host ancestor scroll probe may fail */ }
    }

    const clips = ancStyle.overflow === 'hidden' || ancStyle.overflow === 'clip'
      || ancStyle.overflowX === 'hidden' || ancStyle.overflowX === 'clip'
      || ancStyle.overflowY === 'hidden' || ancStyle.overflowY === 'clip';
    if (!clips) continue;

    if (!scrollableBelow) {
      let parentRect = ancRectCache.get(ancestor);
      if (!parentRect) {
        try { parentRect = ancestor.getBoundingClientRect(); } catch { break; }
        if (parentRect) ancRectCache.set(ancestor, parentRect);
      }
      const isCollapsed = ancestor.clientHeight < 10 || ancestor.offsetWidth < 10;
      if (isCollapsed && (
        rect.right <= parentRect.left || rect.left >= parentRect.right
        || rect.bottom <= parentRect.top || rect.top >= parentRect.bottom
      )) {
        return true;
      }
    }
    scrollableBelow = false;
  }
  return false;
}

/** Phase 2: Filter survivors for ancestor clipping, extract text, and dedupe sticky mirrors. */
async function extractVisibleItems(
  geoData: Array<GeoEntry | null>,
  signal?: { aborted?: boolean }
): Promise<{ aborted: true } | { items: TocItem[]; truncated: boolean }> {
  const ancStyleCache = new Map<Element, CSSStyleDeclaration>();
  const ancRectCache = new Map<Element, DOMRect>();
  let items: InternalTocItem[] = [];
  let truncated = false;

  for (let g = 0; g < geoData.length; g++) {
    if (signal?.aborted) return { aborted: true };
    if (g > 0 && g % PHASE_BATCH === 0) {
      await yieldToMain();
      if (signal?.aborted) return { aborted: true };
    }
    const entry = geoData[g];
    if (!entry) continue;
    if (isClippedByCollapsedAncestor(entry.el, entry.rect, ancStyleCache, ancRectCache)) continue;

    const text = getTrimmedText(entry.el);
    // Drop empty or icon/glyph-only headings (e.g. a lone "#" or "¶")
    if (!text || !/[\p{L}\p{N}]/u.test(text)) continue;

    items.push({
      id: 'toc-item-' + items.length,
      el: entry.el,
      text,
      level: getTocItemLevel(entry.el),
      source: undefined,
      _pos: {
        left: entry.rect.left,
        top: entry.rect.top,
        right: entry.rect.right,
        bottom: entry.rect.bottom,
      },
    });
    if (items.length >= TOC_MAX_ITEMS) {
      truncated = true;
      break;
    }
  }

  items = dedupeMirrorItems(items);
  return { items, truncated };
}

async function buildTocItemsFromSelectors(
  selectors: SiteSelector[],
  root: Element | Document | undefined,
  signal?: { aborted?: boolean }
): Promise<TocBuildResult> {
  if (signal?.aborted) return { aborted: true };

  const { candidates, totalCandidates, truncated: candidatesTruncated } = collectUniqueCandidates(selectors, root);
  const geoRes = await collectVisibleGeometry(candidates, signal);
  if ('aborted' in geoRes) return { aborted: true };

  if (signal?.aborted) return { aborted: true };
  await yieldToMain();

  const itemRes = await extractVisibleItems(geoRes.geoData, signal);
  if ('aborted' in itemRes) return { aborted: true };

  return {
    items: itemRes.items,
    meta: {
      truncated: candidatesTruncated || itemRes.truncated,
      maxItems: TOC_MAX_ITEMS,
      totalCandidates,
    },
  };
}

// ---------------------------------------------------------------------------
// Scope resolution, custom-item collection, and sub-heading merging
// ---------------------------------------------------------------------------

/**
 * Resolve the effective query root: an explicit user-picked `scopeSelector`
 * always wins; otherwise fall back to 4-layer `detectContentRegion()`.
 */
function resolveScope(scopeSelector?: string): ResolvedScope {
  let explicitScopeRoot: Element | null = null;
  const scopeSel = typeof scopeSelector === 'string' ? scopeSelector.trim() : '';
  if (scopeSel && typeof document !== 'undefined' && typeof document.querySelector === 'function') {
    const foundScope = safe(() => document.querySelector(scopeSel), null);
    if (foundScope && foundScope !== document.body && foundScope !== document.documentElement) {
      explicitScopeRoot = foundScope;
    }
  }

  let region: { root?: Element | null; source?: string } | null = null;
  if (!explicitScopeRoot) {
    region = safe(() => detectContentRegion(), null);
  }
  const regionRoot = region && region.root && region.source !== 'fallback' ? region.root : null;
  return {
    explicitScopeRoot,
    regionRoot,
    activeRoot: explicitScopeRoot || regionRoot,
  };
}

/**
 * True when every custom selector is just a generic heading tag list
 * (e.g. `h2`, `h1, h2, h3`) where auto-region scoping is needed to keep
 * sidebar/footer headings out.
 */
function isGenericHeadingOnly(selectors: SiteSelector[]): boolean {
  for (let gi = 0; gi < selectors.length; gi++) {
    const s = selectors[gi];
    if (!s) continue;
    const parts = String(s.expr || '').split(',');
    for (let pi = 0; pi < parts.length; pi++) {
      const p = parts[pi].trim().toLowerCase();
      if (!p) continue;
      if (!/^(?:h[1-6]|\[role=["']heading["']\])$/.test(p)) return false;
    }
  }
  return true;
}

/**
 * Drop outer containers that wrap another matched custom item (e.g. `.message-row`
 * + `.message-text`) so the same block never appears twice in the TOC.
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

/**
 * Find the tightest container that holds all user-picked items so merged
 * H1–H6 sub-headings are searched only inside the conversation/content flow.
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
    const enclosing = safe(() => {
      let cur = customItems[0].el ? customItems[0].el.parentElement : null;
      for (let d = 0; d < 8 && cur && cur !== document.body && cur !== document.documentElement; d++) {
        const tag = String(cur.tagName || '').toLowerCase();
        const role = (cur.getAttribute && cur.getAttribute('role')) || '';
        if (tag === 'main' || tag === 'article' || role === 'log' || role === 'feed') return cur;
        if (cur.scrollHeight > cur.clientHeight + 20) return cur;
        cur = cur.parentElement;
      }
      return null;
    }, null);
    if (enclosing) return enclosing;
  }

  if (regionRoot && typeof regionRoot.contains === 'function') {
    for (let hc = 0; hc < customItems.length; hc++) {
      if (customItems[hc].el && !regionRoot.contains(customItems[hc].el)) return undefined;
    }
    return regionRoot;
  }
  return undefined;
}

async function collectDefaultHeadings(
  scope: ResolvedScope,
  maxLvl: number,
  signal?: { aborted?: boolean }
): Promise<TocBuildResult> {
  const result = await buildTocItemsFromSelectors(
    [{ type: 'css', expr: buildDefaultHeadingExpr(maxLvl) }],
    scope.activeRoot || undefined,
    signal
  );
  if ('aborted' in result) return { aborted: true };
  if (maxLvl < 6 && result.items.length > 0) {
    result.items = result.items.filter((item) => (item.level || 2) <= maxLvl);
  }
  return result;
}

async function collectCustomItems(
  selectors: SiteSelector[],
  scope: ResolvedScope,
  signal?: { aborted?: boolean }
): Promise<TocBuildResult> {
  const scopedRoot = scope.explicitScopeRoot || scope.regionRoot || undefined;
  let result = await buildTocItemsFromSelectors(selectors, scopedRoot, signal);
  if ('aborted' in result) return { aborted: true };

  // Only retry unscoped against an AUTO-detected region (never escape an
  // explicit user-picked scopeSelector).
  const scopedToAutoRegion = !scope.explicitScopeRoot && !!scope.regionRoot;
  const currentCount = result.items.length;
  if (scopedToAutoRegion && (currentCount === 0 || !isGenericHeadingOnly(selectors))) {
    const retry = await buildTocItemsFromSelectors(selectors, undefined, signal);
    if ('aborted' in retry) return { aborted: true };
    if (retry.items.length > currentCount) result = retry;
  }

  const deduped = dedupeNestedItems(result.items);
  for (let i = 0; i < deduped.length; i++) {
    deduped[i].source = 'custom';
    deduped[i].level = 1;
  }
  return { items: deduped, meta: result.meta };
}

function isDuplicateHeadingForCustom(hItem: TocItem, customItems: TocItem[]): boolean {
  for (let ck = 0; ck < customItems.length; ck++) {
    const cEl = customItems[ck].el;
    if (!cEl) continue;
    if (typeof cEl.contains === 'function' && cEl.contains(hItem.el) && customItems[ck].text === hItem.text) {
      return true;
    }
    if (typeof hItem.el.contains === 'function' && hItem.el.contains(cEl)) {
      return true;
    }
  }
  return false;
}

function computeMergedMeta(
  customMeta: TocMeta,
  headingMeta: TocMeta,
  customCount: number,
  headingCount: number,
  truncated: boolean
): TocMeta {
  return {
    truncated,
    maxItems: TOC_MAX_ITEMS,
    totalCandidates:
      (customMeta.totalCandidates || customCount) +
      (headingMeta.totalCandidates || headingCount),
    customCount,
    headingCount,
  };
}

async function mergeSubHeadings(
  customItems: TocItem[],
  customMeta: TocMeta,
  scope: ResolvedScope,
  maxLvl: number,
  signal?: { aborted?: boolean }
): Promise<TocBuildResult> {
  const headingRoot = scope.explicitScopeRoot || resolveConversationHeadingRoot(customItems, scope.regionRoot);
  const headingRes = await buildTocItemsFromSelectors(
    [{ type: 'css', expr: buildDefaultHeadingExpr(maxLvl) }],
    headingRoot,
    signal
  );
  if ('aborted' in headingRes) return { aborted: true };

  const customElSet = new Set<Element>();
  for (let ce = 0; ce < customItems.length; ce++) {
    if (customItems[ce].el) customElSet.add(customItems[ce].el);
  }

  const headingItems: TocItem[] = [];
  for (let hi = 0; hi < headingRes.items.length; hi++) {
    const hItem = headingRes.items[hi];
    if (!hItem || !hItem.el) continue;
    if (maxLvl < 6 && (hItem.level || 2) > maxLvl) continue;
    if (customElSet.has(hItem.el)) continue;
    if (safe(() => !!hItem.el.closest?.(VISUALLY_HIDDEN_HEADING_SEL), false)) continue;
    if (isDuplicateHeadingForCustom(hItem, customItems)) continue;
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

  let mergedTruncated = !!(customMeta.truncated || headingRes.meta.truncated);
  if (merged.length > TOC_MAX_ITEMS) {
    merged = merged.slice(0, TOC_MAX_ITEMS);
    mergedTruncated = true;
  }
  for (let mi = 0; mi < merged.length; mi++) {
    merged[mi].id = 'toc-item-' + mi;
  }

  return {
    items: merged,
    meta: computeMergedMeta(customMeta, headingRes.meta, customItems.length, headingItems.length, mergedTruncated),
  };
}

/** Build the ordered, visible TOC outline for the given site configuration and runtime build options. */
export async function buildTocItems(
  cfg: SiteConfig,
  options?: TocBuildOptions
): Promise<TocBuildResult> {
  const signal = options?.signal;
  if (signal?.aborted) return { aborted: true };

  const base = Array.isArray(cfg.selectors) ? cfg.selectors : [];
  const hasCustom = base.some((s) => !!(s && s.expr));
  const scope = resolveScope(cfg.scopeSelector);
  const maxLvl = normalizeMaxHeadingLevel(options?.maxHeadingLevel);

  if (base.length === 0) {
    return collectDefaultHeadings(scope, maxLvl, signal);
  }
  if (!hasCustom) {
    return emptyBuildResult();
  }

  const customRes = await collectCustomItems(base, scope, signal);
  if ('aborted' in customRes) return { aborted: true };
  return mergeSubHeadings(customRes.items, customRes.meta, scope, maxLvl, signal);
}
