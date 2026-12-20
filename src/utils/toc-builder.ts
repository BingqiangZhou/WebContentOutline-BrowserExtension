
'use strict';

import { collectBySelector, uniqueInDocumentOrder } from './dom-utils.js';
import { getBoundedText } from './bounded-text.js';
import { detectContentRegion } from './content-region.js';
import { GENERIC_HEADING_CONTAINER } from './chat-signals.js';
import { buildChatbotTocItems } from './chatbot-toc-builder.js';
import { TOC_TEXT_MAX_LEN, TOC_MAX_ITEMS, TOC_MAX_CANDIDATES } from './constants.js';
import { dedupeMirrorItems } from './core-utils.js';

    // Yield control back to the browser so a long TOC build does not block
    // input/animation on the main thread. Prefer scheduler.yield() (Chrome 129+,
    // yields within the task rather than waiting a full frame), then fall back to
    // requestAnimationFrame, then setTimeout(0). If none are available (a
    // locked-down host or a test sandbox), resolve immediately — the build still
    // completes, just without yielding. Resolved once at module load.
    var _yieldFn: (() => Promise<void>) | null = null;
    (function resolveYield() {
      try {
        var sched = (globalThis as any).scheduler;
        if (sched && typeof sched.yield === 'function') {
          _yieldFn = function () { return sched.yield(); };
          return;
        }
      } catch (_) {}
      try {
        var raf = (globalThis as any).requestAnimationFrame;
        if (typeof raf === 'function') {
          _yieldFn = function () { return new Promise<void>(function (resolve) { raf(function () { resolve(); }); }); };
          return;
        }
      } catch (_) {}
      try {
        var st = (globalThis as any).setTimeout;
        if (typeof st === 'function') {
          _yieldFn = function () { return new Promise<void>(function (resolve) { st(resolve, 0); }); };
          return;
        }
      } catch (_) {}
      _yieldFn = function () { return Promise.resolve(); };
    })();
    function yieldToMain(): Promise<void> {
      return _yieldFn ? _yieldFn() : Promise.resolve();
    }
    // Elements processed per chunk before yielding to the main thread.
    var PHASE_BATCH = 64;

    var COLLAPSE_WS_RE = /\s+/g;

    function getTrimmedText(el: Element) {
      var rawText = getBoundedText(el, { maxChars: TOC_TEXT_MAX_LEN * 4, maxNodes: 160, maxDepth: 8 });
      rawText = rawText.trim();
      rawText = rawText.replace(COLLAPSE_WS_RE, ' ');
      return rawText.length > TOC_TEXT_MAX_LEN ? rawText.substring(0, TOC_TEXT_MAX_LEN) + '...' : rawText;
    }

function getTocItemLevel(el: Element) {
      if (el) {
        // Honor explicit ARIA heading levels (role="heading" aria-level="N")
        // before falling back to the tag name.
        try {
          var ariaLevel = el.getAttribute && el.getAttribute('aria-level');
          var ariaParsed = ariaLevel ? parseInt(ariaLevel, 10) : NaN;
          if (ariaParsed >= 1 && ariaParsed <= 6) return ariaParsed;
        } catch (_) {}
        var match = /^H([1-6])$/.exec(el.tagName || '');
        if (match) return parseInt(match[1], 10);
      }
      return 2;
    }

async function buildTocItemsFromSelectors(selectors: Array<{ type: string; expr: string; _root?: Element | Document }>, cfg: { keepEmptyText?: boolean }, signal?: { aborted?: boolean }) {
      if (signal && signal.aborted) return { aborted: true };
      var elements: Element[] = [];
      var list = Array.isArray(selectors) ? selectors : [];
      var perSelectorLimit = Math.max(1, Math.floor(TOC_MAX_CANDIDATES / Math.max(1, list.length)));

      for (var i = 0; i < list.length && elements.length < TOC_MAX_CANDIDATES; i++) {
        var sel = list[i];
        try {
          var selectorBudget = Math.min(perSelectorLimit, TOC_MAX_CANDIDATES - elements.length);
          var nodes = collectBySelector(sel, selectorBudget);
          var limit = Math.min(nodes.length, selectorBudget);
          for (var k = 0; k < limit; k++) {
            elements.push(nodes[k]);
          }
        } catch (_) {}
      }

      var keepEmpty = !!(cfg && cfg.keepEmptyText);
      var allUniq = uniqueInDocumentOrder(elements);
      var truncated = false;

      // Note: a previous "keep top-3 heading levels" proportionality filter
      // lived here. It was removed because it amputated legitimate deep levels
      // (h4/h5/h6) on documents that use all six levels. Nav/footer noise is
      // now handled upstream by content-region scoping (buildTocItems) plus the
      // visibility/geometry filter below.
      var candidates = allUniq;
      if (candidates.length > TOC_MAX_CANDIDATES) {
        candidates = candidates.slice(0, TOC_MAX_CANDIDATES);
        truncated = true;
      }

      // Phase 1: Batch-read all geometry in a tight loop (avoids forced reflows)
      // Order: cheap property reads first, expensive getComputedStyle last
      var geoData: Array<{ el: Element; rect: DOMRect } | null> = [];
      var docEl = document.documentElement;
      var docScrollW = (docEl && docEl.scrollWidth) || 0;
      var docScrollH = (docEl && docEl.scrollHeight) || 0;
      for (var m = 0; m < candidates.length; m++) {
        // Check cancellation every element (not only at batch boundaries) so a
        // superseded build bails within ~1 element instead of running up to
        // PHASE_BATCH reads of getComputedStyle/getBoundingClientRect.
        if (signal && signal.aborted) return { aborted: true };
        if (m > 0 && m % PHASE_BATCH === 0) {
          await yieldToMain();
          // Re-check after resuming — the build may have been cancelled while parked.
          if (signal && signal.aborted) return { aborted: true };
        }
        var el = candidates[m] as HTMLElement;
        if (!el || !el.isConnected) { geoData.push(null); continue; }
        // aria-hidden="true" — element is semantically hidden
        try { if (el.getAttribute('aria-hidden') === 'true') { geoData.push(null); continue; } } catch (_) {}
        // Cheap dimension check — eliminates most hidden elements without getComputedStyle
        var ow: number, oh: number;
        try { ow = el.offsetWidth; oh = el.offsetHeight; } catch (_) { geoData.push(null); continue; }
        if (ow === 0 || oh === 0) { geoData.push(null); continue; }
        // Cheap offsetParent check — catches display:none ancestors in most cases
        var offsetParent: Element | null;
        try { offsetParent = el.offsetParent; } catch (_) { geoData.push(null); continue; }
        // Now do the expensive style recalculation only for survivors
        var style: CSSStyleDeclaration;
        try { style = window.getComputedStyle(el); } catch (_) { geoData.push(null); continue; }
        if (!style || style.display === 'none') { geoData.push(null); continue; }
        if (offsetParent === null && style.position !== 'fixed') { geoData.push(null); continue; }
        if (style.visibility === 'hidden' || style.visibility === 'collapse') { geoData.push(null); continue; }
        var opacity = parseFloat(style.opacity);
        if (Number.isFinite(opacity) && opacity <= 0) { geoData.push(null); continue; }
        // clip-path hiding (clip-path: inset(100%), polygon(0…), etc.)
        var clipPath = style.clipPath;
        if (clipPath && clipPath !== 'none') { geoData.push(null); continue; }
        var rect: DOMRect;
        try { rect = el.getBoundingClientRect(); } catch (_) { geoData.push(null); continue; }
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
        var sx = (typeof window.scrollX === 'number' ? window.scrollX : (window.pageXOffset || 0)) || 0;
        var sy = (typeof window.scrollY === 'number' ? window.scrollY : (window.pageYOffset || 0)) || 0;
        var docLeft = rect.left + sx;
        var docTop = rect.top + sy;
        var maxAllowedW = docScrollW + 1000;
        var maxAllowedH = docScrollH + 1000;
        var farOffscreen = docLeft < -1000 || docTop < -1000
                        || docLeft > maxAllowedW || docTop > maxAllowedH;
        // On SPAs where html/body is viewport-locked (height: 100vh; overflow: hidden)
        // and content scrolls inside an inner overflow:auto container, docScrollH is
        // only the viewport height while legitimate items inside that scroll container
        // can sit far above (scrollTop > 1000) or below (rect.top > docScrollH + 1000).
        // Expand the effective scroll coordinates using scrollable ancestors before
        // treating the element as offscreen-hidden.
        if (farOffscreen) {
          var effLeft = docLeft;
          var effTop = docTop;
          var effMaxW = maxAllowedW;
          var effMaxH = maxAllowedH;
          var sAnc = el.parentElement;
          for (var sd = 0; sd < 10 && sAnc; sd++) {
            try {
              if (sAnc.scrollHeight > sAnc.clientHeight + 2) {
                effTop += sAnc.scrollTop || 0;
                var ancRectY = sAnc.getBoundingClientRect ? sAnc.getBoundingClientRect().top : 0;
                var ancExtentH = ancRectY + sy + sAnc.scrollHeight + 1000;
                if (ancExtentH > effMaxH) effMaxH = ancExtentH;
              }
              if (sAnc.scrollWidth > sAnc.clientWidth + 2) {
                effLeft += sAnc.scrollLeft || 0;
                var ancRectX = sAnc.getBoundingClientRect ? sAnc.getBoundingClientRect().left : 0;
                var ancExtentW = ancRectX + sx + sAnc.scrollWidth + 1000;
                if (ancExtentW > effMaxW) effMaxW = ancExtentW;
              }
            } catch (_) {}
            sAnc = sAnc.parentElement;
          }
          farOffscreen = effLeft < -1000 || effTop < -1000
                      || effLeft > effMaxW || effTop > effMaxH;
        }
        if (farOffscreen) { geoData.push(null); continue; }
        geoData.push({ el: el, rect: rect });
      }

      if (signal && signal.aborted) return { aborted: true };
      await yieldToMain();

      // Phase 2: Filter using cached geometry — parent clipping + text extraction only for survivors
      // Per-build caches: ancestors are shared across many headings (a page's
      // <article>/<main>/<section> typically wrap dozens of h2/h3), so caching
      // their computed styles + rects collapses O(items × ancestors) style reads
      // into O(unique ancestors). Scoped to this single build only — the DOM may
      // mutate between rebuilds, so the caches must never persist across calls.
      var ancStyleCache = new Map<Element, CSSStyleDeclaration>();
      var ancRectCache = new Map<Element, DOMRect>();
      var items: Array<{ id: string; el: Element; text: string; level: number; source?: string; _pos?: { left: number; top: number; right: number; bottom: number } }> = [];
      for (var g = 0; g < geoData.length; g++) {
        if (signal && signal.aborted) return { aborted: true };
        if (g > 0 && g % PHASE_BATCH === 0) {
          await yieldToMain();
          if (signal && signal.aborted) return { aborted: true };
        }
        var entry = geoData[g];
        if (!entry) continue;
        var el2 = entry.el;
        var rect2 = entry.rect;

        // Parent clipping check (only for survivors that passed cheap checks)
        // Excludes headings truly hidden by collapsed/zero-size containers,
        // but preserves headings that are simply below the fold in a scrollable page.
        // Single-pass ancestor scan: build chain once, then scan linearly
        // instead of nested while-loops with O(depth²) getComputedStyle calls.
        var clipped = false;
        var ancestors: Element[] = [];
        var ancNode = el2.parentElement;
        for (var ai = 0; ai < 6 && ancNode; ai++) {
          ancestors.push(ancNode);
          ancNode = ancNode.parentElement;
        }
        // Track if any ancestor between el and a clipping parent is scrollable
        var scrollableBelow = false;
        for (var ai2 = 0; ai2 < ancestors.length; ai2++) {
          var ancestor = ancestors[ai2] as HTMLElement;
          var ancStyle: CSSStyleDeclaration | undefined = ancStyleCache.get(ancestor);
          if (!ancStyle) {
            try { ancStyle = window.getComputedStyle(ancestor); } catch (_) { break; }
            if (ancStyle) ancStyleCache.set(ancestor, ancStyle);
          }
          if (!ancStyle) continue;
          // Check if this ancestor is scrollable (with actual overflow)
          var ancOv = ancStyle.overflow || ancStyle.overflowY;
          if (ancOv === 'auto' || ancOv === 'scroll') {
            try {
              if (ancestor.scrollHeight > ancestor.clientHeight + 2) {
                scrollableBelow = true;
              }
            } catch (_) {}
          }
          // Check if this ancestor clips
          var clips = ancStyle.overflow === 'hidden' || ancStyle.overflow === 'clip'
            || ancStyle.overflowX === 'hidden' || ancStyle.overflowX === 'clip'
            || ancStyle.overflowY === 'hidden' || ancStyle.overflowY === 'clip';
          if (clips) {
            // Only clip if no scrollable ancestor sits between el and this clipping parent
            if (!scrollableBelow) {
              var parentRect: DOMRect | undefined = ancRectCache.get(ancestor);
              if (!parentRect) {
                try { parentRect = ancestor.getBoundingClientRect(); } catch (_) { break; }
                if (parentRect) ancRectCache.set(ancestor, parentRect);
              }
              // Only clip if heading is completely outside AND the clipping parent
              // has negligible height (collapsed/tab) — not a full-height layout container
              var isCollapsed = ancestor.clientHeight < 10 || ancestor.offsetWidth < 10;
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

        var text = getTrimmedText(el2);
        if (!keepEmpty && (!text || text.length === 0)) continue;
        // Drop icon/glyph-only headings (e.g. a lone "#" anchor or "¶ copy link")
        // that contain no letters or digits — a common source of nav noise.
        if (!keepEmpty && !/[\p{L}\p{N}]/u.test(text)) continue;

        items.push({ id: 'toc-item-' + items.length, el: el2, text: text, level: getTocItemLevel(el2), source: undefined as string | undefined, _pos: { left: rect2.left, top: rect2.top, right: rect2.right, bottom: rect2.bottom } });
        if (items.length >= TOC_MAX_ITEMS) {
          truncated = true;
          break;
        }
      }

      // Deduplicate mirror copies: identical-text headings that sit at the same
      // visual position (e.g. a sticky duplicate). Repeated section titles at
      // different positions are intentionally preserved.
      items = dedupeMirrorItems(items) as Array<{ id: string; el: Element; text: string; level: number; source?: string }>;

      return {
        items: items,
        meta: {
          truncated: truncated,
          maxItems: TOC_MAX_ITEMS,
          totalCandidates: allUniq.length
        }
      };
    }

function buildDefaultHeadingExpr(maxLvl: number): string {
      var tags: string[] = [];
      for (var hl = 1; hl <= maxLvl; hl++) tags.push('h' + hl);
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
      var filtered: T[] = [];
      for (var i = 0; i < items.length; i++) {
        var elA = items[i] && items[i].el;
        var wrapsAnother = false;
        if (elA && typeof elA.contains === 'function') {
          for (var j = 0; j < items.length; j++) {
            if (i === j) continue;
            var elB = items[j] && items[j].el;
            if (elB && elB !== elA && elA.contains(elB)) {
              wrapsAnother = true;
              break;
            }
          }
        }
        if (!wrapsAnother) filtered.push(items[i]);
      }
      if (filtered.length !== items.length) {
        for (var k = 0; k < filtered.length; k++) {
          filtered[k].id = 'toc-item-' + k;
        }
      }
      return filtered;
    }

var VISUALLY_HIDDEN_HEADING_SEL = '.cdk-visually-hidden, .sr-only, .visually-hidden, [aria-hidden="true"]';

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
    try {
      var first = customItems[0].el;
      var last = customItems[customItems.length - 1].el;
      if (first && last) {
        var ancestors = new Set<Element>();
        var walk: Element | null = first.parentElement;
        while (walk && walk !== document.body && walk !== document.documentElement) {
          ancestors.add(walk);
          walk = walk.parentElement;
        }
        var lca: Element | null = null;
        var walk2: Element | null = last.parentElement;
        while (walk2 && walk2 !== document.body && walk2 !== document.documentElement) {
          if (ancestors.has(walk2)) {
            lca = walk2;
            break;
          }
          walk2 = walk2.parentElement;
        }
        if (lca) return lca;
      }
    } catch (_) {}
  } else {
    // Single picked item: prefer an enclosing main/log/feed or scrollable container
    try {
      var cur = customItems[0].el ? customItems[0].el.parentElement : null;
      for (var d = 0; d < 8 && cur && cur !== document.body && cur !== document.documentElement; d++) {
        var tag = String(cur.tagName || '').toLowerCase();
        var role = (cur.getAttribute && cur.getAttribute('role')) || '';
        if (tag === 'main' || tag === 'article' || role === 'log' || role === 'feed') {
          return cur;
        }
        if (cur.scrollHeight > cur.clientHeight + 20) {
          return cur;
        }
        cur = cur.parentElement;
      }
    } catch (_) {}
  }

  if (regionRoot && typeof regionRoot.contains === 'function') {
    for (var hc = 0; hc < customItems.length; hc++) {
      if (customItems[hc].el && !regionRoot.contains(customItems[hc].el)) {
        return undefined;
      }
    }
    return regionRoot;
  }
  return undefined;
}

export async function buildTocItems(cfg: { selectors?: Array<{ type: string; expr: string; _root?: Element | Document }>; keepEmptyText?: boolean; includeHeadings?: boolean; assistantSelector?: string; maxTurns?: number; maxHeadingLevel?: number }, signal?: { aborted?: boolean }) {
      if (signal && signal.aborted) return { aborted: true };
      var base = Array.isArray(cfg.selectors) ? cfg.selectors : [];
      var isCustom = false;
      for (var bi = 0; bi < base.length; bi++) {
        if (base[bi] && base[bi].expr) { isCustom = true; break; }
      }
      // Copy the array so region-scoping replacements below never mutate cfg.selectors.
      var combined: Array<{ type: string; expr: string; _root?: Element | Document }> = base.slice();

      // Detect the content region once. A non-fallback root scopes selectors so
      // nav/footer headings do not leak into the TOC.
      var region: { root?: Element | null; source?: string } | null = null;
      try { region = detectContentRegion(); } catch (_) {}
      var regionRoot = (region && region.root && region.source !== 'fallback') ? region.root : null;

      var maxLvl = Number.isFinite(cfg.maxHeadingLevel) ? Math.max(1, Math.min(6, Math.floor(cfg.maxHeadingLevel as number))) : 6;

      // Explicit user-picked AI chat pairing: when the user configured CSS prompt
      // selectors AND picked an AI reply container (`assistantSelector`) with
      // sub-headings enabled, reuse the paired turn builder so headings are
      // strictly extracted from each following AI reply and never leak from sidebars.
      var assistantSel = typeof cfg.assistantSelector === 'string' ? cfg.assistantSelector.trim() : '';
      if (isCustom && assistantSel && cfg.includeHeadings !== false) {
        var userCssExprs: string[] = [];
        var allCss = true;
        for (var ui = 0; ui < base.length; ui++) {
          var sEntry = base[ui];
          if (!sEntry || !sEntry.expr) continue;
          if (sEntry.type === 'css') userCssExprs.push(sEntry.expr);
          else { allCss = false; break; }
        }
        if (allCss && userCssExprs.length > 0 && typeof buildChatbotTocItems === 'function') {
          try {
            var userCombinedSel = userCssExprs.join(', ');
            var customChatResult = buildChatbotTocItems({
              userSelector: userCombinedSel,
              assistantSelector: assistantSel,
              headingContainer: GENERIC_HEADING_CONTAINER,
              source: 'custom-chat'
            }, cfg.maxTurns ? { maxTurns: cfg.maxTurns } : undefined);
            if (customChatResult && Array.isArray(customChatResult.items) && customChatResult.items.length > 0) {
              var filteredChatItems = maxLvl < 6
                ? customChatResult.items.filter(function (it) { return it.source === 'user' || (it.level || 2) <= maxLvl + 1; })
                : customChatResult.items;
              var uCount = 0;
              var aCount = 0;
              for (var fi = 0; fi < filteredChatItems.length; fi++) {
                if (filteredChatItems[fi].source === 'user') uCount++;
                else aCount++;
              }
              return {
                items: filteredChatItems,
                meta: Object.assign({}, customChatResult.meta, {
                  customCount: uCount,
                  headingCount: aCount
                }) as any
              };
            }
          } catch (_) {}
        }
      }

      var scopedToRegion = false;
      if (combined.length === 0) {
        // Auto path: default heading selector up to maxHeadingLevel, including ARIA headings.
        combined = [{ type: 'css', expr: buildDefaultHeadingExpr(maxLvl), _root: regionRoot || undefined }];
      } else if (regionRoot) {
        scopedToRegion = true;
        // Custom path: scope each selector to the content region (copy so the
        // user's stored config objects are not mutated).
        for (var ci = 0; ci < combined.length; ci++) {
          if (!combined[ci]._root) {
            combined[ci] = { type: combined[ci].type, expr: combined[ci].expr, _root: regionRoot };
          }
        }
      }

      var result = await buildTocItemsFromSelectors(combined, cfg, signal);
      if (result && (result as any).aborted) return { aborted: true };

      // True when every custom selector is just a generic heading tag list
      // (e.g. `h2`, `h1, h2, h3`) where region scoping is needed to keep
      // sidebar/footer headings out. More specific user-picked selectors
      // (classes, attributes, combinators, XPath) are allowed to expand beyond
      // a narrow auto-detected content region when the whole page has more matches.
      var isGenericHeadingOnly = function(sels: Array<{ type: string; expr: string }>): boolean {
        for (var gi = 0; gi < sels.length; gi++) {
          var s = sels[gi];
          if (!s) continue;
          if (s.type !== 'css') return false;
          var parts = String(s.expr || '').split(',');
          for (var pi = 0; pi < parts.length; pi++) {
            var p = parts[pi].trim().toLowerCase();
            if (!p) continue;
            if (!/^(?:h[1-6]|\[role=["']heading["']\])$/.test(p)) return false;
          }
        }
        return true;
      };

      // The user may have picked an element OUTSIDE the detected content region
      // (sidebar nav, header), OR picked a specific repeating selector (cards,
      // posts, chat turns) where the auto-detected region only covers one card
      // instead of all matching elements on the page.
      //  - Generic heading selectors (`h2`, `h1, h2`): retry unscoped only when
      //    the region has 0 matches (keeps sidebar/nav headings out).
      //  - Specific custom selectors (picked classes/paths/XPath): retry unscoped
      //    and prefer it whenever the whole page yields strictly more matches.
      //  - The automatic heading path and sentinel-only lists are never retried.
      var currentCount = result.items ? result.items.length : 0;
      var shouldRetryUnscoped = scopedToRegion && isCustom && result.items && (
        currentCount === 0 || !isGenericHeadingOnly(combined)
      );
      if (shouldRetryUnscoped) {
        var unscoped = combined.map(function(s) { return { type: s.type, expr: s.expr }; });
        var retry = await buildTocItemsFromSelectors(unscoped, cfg, signal);
        if (retry && (retry as any).aborted) return { aborted: true };
        if (retry.items && retry.items.length > currentCount) result = retry;
      }
      // Filter ARIA headings beyond maxHeadingLevel on the auto path.
      if (!isCustom && maxLvl < 6 && result.items && result.items.length > 0) {
        result.items = result.items.filter(function(item) {
          return (item.level || 2) <= maxLvl;
        });
      }
      // Mark items from user-configured selectors
      if (isCustom && result.items) {
        // Drop outer containers that wrap another matched custom item (common
        // when two saved selectors hit a wrapper and its inner text node).
        result.items = dedupeNestedItems(result.items);
        for (var si = 0; si < result.items.length; si++) {
          result.items[si].source = 'custom';
        }
        // Optional hybrid mode: merge page H1–H6 headings as indented sub-items
        // under the user-picked elements (level 1), in true document order.
        if (cfg.includeHeadings) {
          var customItems = result.items;
          if (customItems.length > 0) {
            for (var ci2 = 0; ci2 < customItems.length; ci2++) {
              customItems[ci2].level = 1;
            }
          }
          var headingRoot = resolveConversationHeadingRoot(customItems, regionRoot);
          var headingRes = await buildTocItemsFromSelectors(
            [{ type: 'css', expr: buildDefaultHeadingExpr(maxLvl), _root: headingRoot }],
            cfg,
            signal
          );
          if (headingRes && (headingRes as any).aborted) return { aborted: true };
          var rawHeadings = (headingRes && Array.isArray(headingRes.items)) ? headingRes.items : [];
          var customElSet = new Set<Element>();
          for (var ce = 0; ce < customItems.length; ce++) {
            if (customItems[ce].el) customElSet.add(customItems[ce].el);
          }
          var headingItems: typeof customItems = [];
          for (var hi = 0; hi < rawHeadings.length; hi++) {
            var hItem = rawHeadings[hi];
            if (!hItem || !hItem.el) continue;
            if (maxLvl < 6 && (hItem.level || 2) > maxLvl) continue;
            if (customElSet.has(hItem.el)) continue;
            try {
              if (hItem.el.closest && hItem.el.closest(VISUALLY_HIDDEN_HEADING_SEL)) continue;
            } catch (_) {}
            // Avoid duplicating a heading wrapped inside a picked element with identical text,
            // or a heading that wraps a picked inner element (e.g. <h2><span>Title</span></h2>).
            var dupWithCustom = false;
            for (var ck = 0; ck < customItems.length; ck++) {
              var cEl = customItems[ck].el;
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
          var merged = customItems.concat(headingItems);
          merged.sort(function(a, b) {
            if (a.el === b.el) return a.source === 'custom' ? -1 : 1;
            try {
              if (a.el && typeof a.el.compareDocumentPosition === 'function') {
                var pos = a.el.compareDocumentPosition(b.el);
                if (pos & 4) return -1;
                if (pos & 2) return 1;
              }
            } catch (_) {}
            return 0;
          });
          var mergedTruncated = !!(
            (result.meta && result.meta.truncated) ||
            (headingRes && headingRes.meta && headingRes.meta.truncated)
          );
          if (merged.length > TOC_MAX_ITEMS) {
            merged = merged.slice(0, TOC_MAX_ITEMS);
            mergedTruncated = true;
          }
          for (var mi = 0; mi < merged.length; mi++) {
            merged[mi].id = 'toc-item-' + mi;
          }
          result = {
            items: merged,
            meta: {
              truncated: mergedTruncated,
              maxItems: TOC_MAX_ITEMS,
              totalCandidates: ((result.meta && result.meta.totalCandidates) || customItems.length) +
                ((headingRes && headingRes.meta && headingRes.meta.totalCandidates) || headingItems.length),
              customCount: customItems.length,
              headingCount: headingItems.length
            } as any
          };
        }
      }
      return result;
    }
