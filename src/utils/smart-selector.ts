

/**
 * Smart CSS selector synthesis for the visual element picker.
 *
 * Designed to support arbitrary AI chat windows and general webpages with
 * 1-click selection + optional conversation/content area scoping:
 *   1. Climbs from a clicked leaf node (<p>/<span>) to semantic turn containers
 *   2. Prefers stable semantic `data-*` attributes and custom element tags
 *   3. Preserves role & Tailwind alignment differentiators (e.g. `justify-end`)
 *   4. Verifies every candidate against the live DOM and deduplicates by
 *      matched element set so the UI can offer clean scope switching
 */

import {
  escapeCssIdentifier,
  getStableClasses,
  buildPickerSelectors,
  cssPathFor
} from './css-selector.js';
import { isValidCssSelector, safe } from './core-utils.js';

export type PickerCandidateKind = 'semantic' | 'class' | 'structural' | 'exact';

export interface PickerCandidate {
  selector: string;
  matchCount: number;
  score: number;
  kind: PickerCandidateKind;
}

export interface SynthesizeOptions {
  maxAncestorDepth?: number;
  maxCandidates?: number;
}

/** Semantic attributes prioritized for stable cross-release selectors. */
const SEMANTIC_ATTRS = [
  'data-message-author-role',
  'data-turn-role',
  'data-author-role',
  'data-chat-role',
  'data-role',
  'data-testid',
  'data-test-id',
  'data-qa',
  'data-cy',
  'data-sender',
  'data-author',
  'data-message-type',
  'data-type',
  'data-is-user',
  'data-from',
];

/** Attributes skipped when values look like unique IDs / hashes / turn indices. */
const UNIQUE_VALUE_RE = /(?:[0-9a-f]{8,}|\d{4,}|^[0-9a-f]{4,}-[0-9a-f]{4,}|-\d+$|_\d+$)/i;

/** Classes that strongly signal chat roles or bubble alignment. */
const ROLE_CLASS_RE = /(?:^|[-_])(?:user|human|prompt|query|question|send|sent|self|mine|assistant|model|bot|reply|answer|receive|received|ai|markdown|prose|message|msg|turn|bubble|chat|conversation)(?:$|[-_])/i;

/** Layout alignment classes commonly used by Tailwind chat UIs to separate user vs AI turns. */
const ALIGN_CLASS_RE = /^(?:justify-end|items-end|self-end|ml-auto|flex-row-reverse|text-right|place-self-end|justify-self-end|justify-start|items-start|self-start|mr-auto)$/;

/** Generic atomic/utility classes that should not be used alone as a selector. */
const GENERIC_UTILITY_RE = /^(?:flex|inline-flex|grid|inline-grid|block|inline-block|inline|contents|hidden|relative|absolute|fixed|sticky|static|container|group|peer|w-|h-|min-w-|max-w-|min-h-|max-h-|size-|p-|px-|py-|pt-|pb-|pl-|pr-|m-|mx-|my-|mt-|mb-|ml-|mr-|gap-|space-|text-|font-|leading-|tracking-|bg-|border|rounded|shadow|overflow-|z-|opacity-|transition|duration-|ease-|cursor-|select-|shrink|grow|basis-|col-|row-|items-center|items-stretch|justify-center|justify-between|justify-around|flex-col|flex-row|flex-wrap|flex-1|flex-auto|flex-none|break-|whitespace-|antialiased|box-|outline|ring|animate-none|scroll-)/;

const LANDMARK_NAV_SEL = 'nav, aside, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"]';

function escapeAttrValue(val: string): string {
  return String(val).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function isStableAttrValue(val: string): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > 64) return false;
  if (UNIQUE_VALUE_RE.test(trimmed)) return false;
  return true;
}

/** Ephemeral framework-generated ID prefixes that change across sessions/renders. */
const EPHEMERAL_ID_RE = /^(?::r[0-9a-z]+:|cdk-|mat-|radix-|headlessui-|ng-|ember\d|react-select-|mui-)/i;

function isStableId(id: string): boolean {
  if (!id || id.length > 48) return false;
  if (EPHEMERAL_ID_RE.test(id)) return false;
  if (UNIQUE_VALUE_RE.test(id)) return false;
  return true;
}

function isGenericUtilityClass(cls: string): boolean {
  if (!cls) return true;
  if (ALIGN_CLASS_RE.test(cls)) return false;
  if (ROLE_CLASS_RE.test(cls)) return false;
  return GENERIC_UTILITY_RE.test(cls);
}

function hasCustomTag(el: Element): boolean {
  const tag = String(el.tagName || '').toLowerCase();
  return tag.indexOf('-') > 0;
}

function getSemanticAttrs(el: Element): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  if (!el || typeof el.getAttribute !== 'function') return out;
  for (let i = 0; i < SEMANTIC_ATTRS.length; i++) {
    const name = SEMANTIC_ATTRS[i];
    try {
      const val = el.getAttribute(name);
      if (val !== null && isStableAttrValue(val)) {
        out.push({ name, value: val.trim() });
      }
    } catch { /* host element getAttribute may fail */ }
  }
  return out;
}

function getInformativeClasses(el: Element): {
  role: string[];
  align: string[];
  component: string[];
  allStable: string[];
} {
  const stable = getStableClasses(el);
  const role: string[] = [];
  const align: string[] = [];
  const component: string[] = [];
  for (let i = 0; i < stable.length; i++) {
    const c = stable[i];
    if (ALIGN_CLASS_RE.test(c)) align.push(c);
    else if (ROLE_CLASS_RE.test(c)) role.push(c);
    else if (!isGenericUtilityClass(c)) component.push(c);
  }
  return { role: role, align: align, component: component, allStable: stable };
}

function clsSel(classes: string[]): string {
  return classes.map(function (c) { return '.' + escapeCssIdentifier(c); }).join('');
}

function isLargeListContainer(el: Element): boolean {
  const tag = String(el.tagName || '').toLowerCase();
  if (tag === 'body' || tag === 'html' || tag === 'main') return true;
  const role = safe(() => (el.getAttribute && el.getAttribute('role')) || '', '');
  if (role === 'log' || role === 'feed') return true;
  const isTallList = safe(() => {
    const vh = (typeof window !== 'undefined' && window.innerHeight) || 900;
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    return !!(r && r.height > vh * 1.8 && el.children && el.children.length >= 4);
  }, false);
  if (isTallList) return true;
  return false;
}

/**
 * Find the nearest stable container anchor above `node`.
 */
function findContainerAnchor(node: Element): { selector: string; el: Element } | null {
  let walk = node.parentElement;
  for (let depth = 0; depth < 8 && walk; depth++) {
    const tag = String(walk.tagName || '').toLowerCase();
    if (tag === 'body' || tag === 'html') break;
    if (walk.id && isStableId(walk.id)) {
      return { selector: '#' + escapeCssIdentifier(walk.id), el: walk };
    }
    const role = safe(() => walk!.getAttribute?.('role') || '', '');
    if (role === 'log' || role === 'feed' || role === 'main') {
      return { selector: '[role="' + escapeAttrValue(role) + '"]', el: walk };
    }
    if (tag === 'main' || tag === 'article') {
      return { selector: tag, el: walk };
    }
    const attrs = getSemanticAttrs(walk);
    if (attrs.length > 0) {
      return {
        selector: '[' + attrs[0].name + '="' + escapeAttrValue(attrs[0].value) + '"]',
        el: walk
      };
    }
    const info = getInformativeClasses(walk);
    if (info.role.length > 0) {
      return { selector: clsSel([info.role[0]]), el: walk };
    }
    walk = walk.parentElement;
  }
  return null;
}

interface RawHypothesis {
  selector: string;
  kind: PickerCandidateKind;
  node: Element;
  depth: number;
  baseBonus: number;
}

function generateNodeHypotheses(
  node: Element,
  depth: number,
  addHyp: (selector: string, kind: PickerCandidateKind, node: Element, depth: number, baseBonus: number) => void
): void {
  const tag = String(node.tagName || '').toLowerCase();
  const attrs = getSemanticAttrs(node);
  const info = getInformativeClasses(node);

  // 1. Custom element tag (e.g. user-query, model-response, ms-chat-turn)
  if (hasCustomTag(node)) {
    addHyp(tag, 'semantic', node, depth, 42);
    for (let ca = 0; ca < attrs.length; ca++) {
      addHyp(tag + '[' + attrs[ca].name + '="' + escapeAttrValue(attrs[ca].value) + '"]', 'semantic', node, depth, 46);
    }
  }

  // 2. Semantic data-* attributes (ChatGPT, Claude, Gemini 2026, Doubao, etc.)
  for (let a = 0; a < attrs.length; a++) {
    const attrSel = '[' + attrs[a].name + '="' + escapeAttrValue(attrs[a].value) + '"]';
    addHyp(attrSel, 'semantic', node, depth, 44);
    if (tag && tag !== 'div' && tag !== 'span') {
      addHyp(tag + attrSel, 'semantic', node, depth, 40);
    }
  }

  // 3. Semantic role classes & component + alignment classes (e.g. Agnes Tailwind `.animate-message-in.justify-end`)
  for (let r = 0; r < info.role.length && r < 3; r++) {
    const rc = clsSel([info.role[r]]);
    addHyp(rc, 'class', node, depth, 32);
    if (tag) addHyp(tag + rc, 'class', node, depth, 30);
    if (info.align.length > 0) {
      addHyp(rc + clsSel([info.align[0]]), 'class', node, depth, 34);
    }
  }

  if (info.component.length > 0) {
    const c1 = clsSel([info.component[0]]);
    addHyp(c1, 'class', node, depth, 22);
    if (tag) addHyp(tag + c1, 'class', node, depth, 20);
    if (info.component.length >= 2) {
      const c12 = clsSel(info.component.slice(0, 2));
      addHyp(c12, 'class', node, depth, 24);
      if (tag) addHyp(tag + c12, 'class', node, depth, 22);
    }
    if (info.align.length > 0) {
      // Component class + Tailwind alignment differentiator (e.g. .animate-message-in.justify-end)
      addHyp(c1 + clsSel([info.align[0]]), 'class', node, depth, 35);
      if (info.allStable.length >= 3) {
        const combo = info.component.slice(0, 2).concat(info.align.slice(0, 1));
        addHyp(clsSel(combo), 'class', node, depth, 33);
      }
    }
  } else if (info.align.length > 0 && info.allStable.length >= 2) {
    // Pure Tailwind turn where alignment is paired with other stable classes (e.g. .group.justify-end)
    const nonAlign = info.allStable.filter(function (c) { return !ALIGN_CLASS_RE.test(c); });
    if (nonAlign.length > 0) {
      addHyp(clsSel([nonAlign[0], info.align[0]]), 'class', node, depth, 24);
      if (tag) addHyp(tag + clsSel([nonAlign[0], info.align[0]]), 'class', node, depth, 22);
    }
  }

  // 4. Container-anchored selectors (helps isolate main conversation from sidebars)
  const anchor = findContainerAnchor(node);
  if (anchor) {
    const nodeSigs: string[] = [];
    if (attrs.length > 0) nodeSigs.push('[' + attrs[0].name + '="' + escapeAttrValue(attrs[0].value) + '"]');
    if (info.role.length > 0) nodeSigs.push(clsSel([info.role[0]]));
    if (info.component.length > 0 && info.align.length > 0) nodeSigs.push(clsSel([info.component[0], info.align[0]]));
    else if (info.component.length > 0) nodeSigs.push(clsSel([info.component[0]]));
    else if (info.align.length > 0) nodeSigs.push(tag + clsSel([info.align[0]]));
    else if (tag && /^h[1-6]$/.test(tag)) nodeSigs.push(tag);

    const isDirectChild = node.parentElement === anchor.el;
    for (let s = 0; s < nodeSigs.length; s++) {
      const comb = isDirectChild ? ' > ' : ' ';
      addHyp(anchor.selector + comb + nodeSigs[s], 'structural', node, depth, 28);
    }
  }

  // 5. Fallback generalized & exact selectors from css-selector.ts
  const fallback = buildPickerSelectors(node);
  if (fallback.primary) addHyp(fallback.primary, 'structural', node, depth, 12);
  if (fallback.alt) addHyp(fallback.alt, 'exact', node, depth, 6);
}

function isInsideNavLandmark(el: Element): boolean {
  try {
    return !!(el && el.closest && el.closest(LANDMARK_NAV_SEL));
  } catch (_) {
    return false;
  }
}

function isLikelyVisibleNonEmpty(el: Element): boolean {
  if (!el) return false;
  const text = safe(() => (el.textContent || '').trim(), '');
  if (!text) return false;
  return safe(() => {
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const st = window.getComputedStyle(el);
      if (st && (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse')) return false;
      const op = parseFloat(st ? st.opacity : '1');
      if (Number.isFinite(op) && op <= 0) return false;
    }
    return true;
  }, true);
}

function hasSameElementSet(a: Element[], b: Element[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Generate, verify, score, and deduplicate ranked CSS selector candidates
 * for a clicked element.
 */
export function synthesizePickerCandidates(target: Element, opts?: SynthesizeOptions): PickerCandidate[] {
  if (!target || target.nodeType !== 1) return [];
  const maxDepth = (opts && Number.isFinite(opts.maxAncestorDepth)) ? Math.max(0, Math.floor(opts.maxAncestorDepth as number)) : 5;
  const maxCandidates = (opts && Number.isFinite(opts.maxCandidates)) ? Math.max(1, Math.floor(opts.maxCandidates as number)) : 5;

  // Build ancestor walk starting at `target`
  const ancestors: Element[] = [];
  let walk: Element | null = target;
  for (let d = 0; d <= maxDepth && walk; d++) {
    const tag = String(walk.tagName || '').toLowerCase();
    if (tag === 'body' || tag === 'html') break;
    if (d > 0 && isLargeListContainer(walk)) break;
    ancestors.push(walk);
    walk = walk.parentElement;
  }
  if (ancestors.length === 0) ancestors.push(target);

  const hyps: RawHypothesis[] = [];
  const seenExprs = new Set<string>();
  const addHyp = function (selector: string, kind: PickerCandidateKind, node: Element, depth: number, baseBonus: number) {
    const trimmed = String(selector || '').trim();
    if (!trimmed || seenExprs.has(trimmed)) return;
    seenExprs.add(trimmed);
    hyps.push({ selector: trimmed, kind: kind, node: node, depth: depth, baseBonus: baseBonus });
  };

  for (let i = 0; i < ancestors.length; i++) {
    generateNodeHypotheses(ancestors[i], i, addHyp);
  }

  // Always include a direct path fallback for `target`
  const exactPath = cssPathFor(target);
  if (exactPath) addHyp(exactPath, 'exact', target, 0, 4);

  // If no live `document.querySelectorAll` (e.g. minimal mock), return syntactic ranking
  const canQuery = typeof document !== 'undefined' && typeof document.querySelectorAll === 'function';
  if (!canQuery) {
    return hyps.slice(0, maxCandidates).map(function (h) {
      return { selector: h.selector, matchCount: 1, score: h.baseBonus - h.depth * 2, kind: h.kind };
    });
  }

  const targetInNav = isInsideNavLandmark(target);
  const evaluated: Array<PickerCandidate & { elements: Element[] }> = [];

  for (let h = 0; h < hyps.length; h++) {
    const hyp = hyps[h];
    if (!isValidCssSelector(hyp.selector)) continue;

    let matched: Element[];
    try {
      matched = Array.from(document.querySelectorAll(hyp.selector));
    } catch (_) {
      continue;
    }
    if (matched.length === 0) continue;

    // Must cover `target` (match `target` or an ancestor of `target`)
    let coversTarget = false;
    for (let m = 0; m < matched.length; m++) {
      if (matched[m] === target || matched[m] === hyp.node || (matched[m].contains && matched[m].contains(target))) {
        coversTarget = true;
        break;
      }
    }
    if (!coversTarget) continue;

    // Filter to visible non-empty elements for meaningful count & scoring
    const visible: Element[] = [];
    for (let v = 0; v < matched.length; v++) {
      if (isLikelyVisibleNonEmpty(matched[v])) visible.push(matched[v]);
    }
    if (visible.length === 0) continue;

    let score = hyp.baseBonus - hyp.depth * 2;

    // Repeating-item bonus (typical chat conversations / headings have >= 2 turns)
    if (visible.length >= 2 && visible.length <= 100) score += 16;
    else if (visible.length === 1) score += 2;
    else if (visible.length > 150) score -= 25;

    // Penalize leaking into nav/sidebar when the clicked target is not in nav
    if (!targetInNav) {
      let navLeaks = 0;
      for (let nv = 0; nv < visible.length; nv++) {
        if (isInsideNavLandmark(visible[nv])) navLeaks++;
      }
      if (navLeaks > 0) score -= 24;
    }

    // Penalize nested self-wrapping matches (outer + inner both matched)
    if (visible.length > 1 && visible.length <= 80) {
      let hasNesting = false;
      for (let a1 = 0; a1 < visible.length && !hasNesting; a1++) {
        for (let a2 = 0; a2 < visible.length; a2++) {
          if (a1 !== a2 && visible[a1].contains && visible[a1].contains(visible[a2])) {
            hasNesting = true;
            break;
          }
        }
      }
      if (hasNesting) score -= 12;
    }

    // Penalize brittle positional selectors & deep chains
    if (/:nth-of-type\(/.test(hyp.selector)) score -= 20;
    const depthCount = (hyp.selector.match(/ > /g) || []).length;
    if (depthCount >= 3) score -= depthCount * 4;

    // Slight preference for concise, readable selectors
    if (hyp.selector.length <= 48) score += 4;
    else if (hyp.selector.length > 140) score -= 8;

    evaluated.push({
      selector: hyp.selector,
      matchCount: visible.length,
      score: score,
      kind: hyp.kind,
      elements: visible
    });
  }

  // Sort by score descending, then shorter selector length
  evaluated.sort(function (a, b) {
    if (b.score !== a.score) return b.score - a.score;
    return a.selector.length - b.selector.length;
  });

  // Deduplicate by identical matched element set (keep best selector per distinct scope)
  const uniqueBySet: Array<PickerCandidate & { elements: Element[] }> = [];
  for (let e = 0; e < evaluated.length; e++) {
    const cand = evaluated[e];
    let duplicate = false;
    for (let u = 0; u < uniqueBySet.length; u++) {
      if (hasSameElementSet(uniqueBySet[u].elements, cand.elements)) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) {
      uniqueBySet.push(cand);
      if (uniqueBySet.length >= maxCandidates) break;
    }
  }

  return uniqueBySet.map(function (item) {
    return {
      selector: item.selector,
      matchCount: item.matchCount,
      score: item.score,
      kind: item.kind
    };
  });
}

export interface SynthesizeScopeOptions {
  primaryElements?: Element[];
  userAdjusted?: boolean;
  maxCandidates?: number;
}

function isLandmarkContainer(el: Element): boolean {
  const tag = String(el.tagName || '').toLowerCase();
  if (tag === 'main' || tag === 'article' || tag === 'section') return true;
  const role = safe(() => (el.getAttribute && el.getAttribute('role')) || '', '');
  return role === 'main' || role === 'log' || role === 'feed' || role === 'region';
}

function containsNavChrome(el: Element): boolean {
  try {
    return !!(el && el.querySelector && el.querySelector('aside, nav, [role="navigation"]'));
  } catch (_) {
    return false;
  }
}

function countMatchedPrimary(el: Element, primaryElements: Element[]): number {
  if (!el || typeof el.contains !== 'function' || !primaryElements.length) return 0;
  let count = 0;
  for (let i = 0; i < primaryElements.length; i++) {
    const p = primaryElements[i];
    if (p && (el === p || el.contains(p))) count++;
  }
  return count;
}

function generateScopeNodeHypotheses(
  node: Element,
  nodePriority: number,
  addHyp: (selector: string, kind: PickerCandidateKind, node: Element, priority: number, baseBonus: number) => void
): void {
  const tag = String(node.tagName || '').toLowerCase();
  const attrs = getSemanticAttrs(node);
  const info = getInformativeClasses(node);

  // 1. Stable #id
  if (node.id && isStableId(node.id)) {
    addHyp('#' + escapeCssIdentifier(node.id), 'semantic', node, nodePriority, 48);
  }

  // 2. Custom element tag (e.g. chat-window, infinite-scroller)
  if (hasCustomTag(node)) {
    addHyp(tag, 'semantic', node, nodePriority, 42);
  }

  // 3. Semantic role or data-* attributes
  const role = safe(() => node.getAttribute?.('role') || '', '');
  if (role === 'main' || role === 'log' || role === 'feed') {
    addHyp('[role="' + escapeAttrValue(role) + '"]', 'semantic', node, nodePriority, 44);
  }
  for (let a = 0; a < attrs.length && a < 2; a++) {
    addHyp('[' + attrs[a].name + '="' + escapeAttrValue(attrs[a].value) + '"]', 'semantic', node, nodePriority, 42);
  }

  // 4. Semantic landmark tags
  if (tag === 'main' || tag === 'article') {
    addHyp(tag, 'semantic', node, nodePriority, 40);
  }

  // 5. Role / component classes (1 or 2 classes)
  for (let r = 0; r < info.role.length && r < 2; r++) {
    const rc = clsSel([info.role[r]]);
    addHyp(rc, 'class', node, nodePriority, 32);
    if (tag) addHyp(tag + rc, 'class', node, nodePriority, 30);
  }
  if (info.component.length > 0) {
    const c1 = clsSel([info.component[0]]);
    addHyp(c1, 'class', node, nodePriority, 26);
    if (tag) addHyp(tag + c1, 'class', node, nodePriority, 24);
    if (info.component.length >= 2) {
      addHyp(clsSel(info.component.slice(0, 2)), 'class', node, nodePriority, 28);
    }
  }

  // 6. Ancestor-anchored container selector
  const anchor = findContainerAnchor(node);
  if (anchor) {
    const comb = node.parentElement === anchor.el ? ' > ' : ' ';
    if (info.role.length > 0) {
      addHyp(anchor.selector + comb + clsSel([info.role[0]]), 'structural', node, nodePriority, 26);
    } else if (info.component.length > 0) {
      addHyp(anchor.selector + comb + clsSel([info.component[0]]), 'structural', node, nodePriority, 24);
    } else if (tag === 'main' || tag === 'article' || tag === 'section') {
      addHyp(anchor.selector + comb + tag, 'structural', node, nodePriority, 24);
    }
  }

  // 7. Exact structural fallback (guaranteed unique)
  const exact = cssPathFor(node);
  if (exact) addHyp(exact, 'exact', node, nodePriority, 10);
}

/**
 * Synthesize ranked unique CSS selector candidates for a user-picked
 * conversation / content scope container (`scopeSelector`).
 *
 * When the user clicked directly without stepping with ArrowUp/ArrowDown
 * (`!opts.userAdjusted`), automatically climbs from a clicked leaf to the
 * tightest enclosing container that wraps all picked prompts (or the nearest
 * landmark / scrollable / multi-heading content container) while avoiding
 * wrappers that pull in sidebars/nav chrome.
 */
export function synthesizeScopeCandidates(target: Element, opts?: SynthesizeScopeOptions): PickerCandidate[] {
  if (!target || target.nodeType !== 1) return [];
  const primaryElements = Array.isArray(opts && opts.primaryElements)
    ? (opts!.primaryElements as Element[]).filter(function (p) { return !!(p && p.nodeType === 1); })
    : [];
  const userAdjusted = !!(opts && opts.userAdjusted);
  const maxCandidates = (opts && Number.isFinite(opts.maxCandidates)) ? Math.max(1, Math.floor(opts.maxCandidates as number)) : 5;

  const targetInNav = isInsideNavLandmark(target);
  const chain: Array<{ el: Element; priority: number }> = [];
  let walk: Element | null = target;
  let foundTightPrimaryWrap = false;

  for (let d = 0; d <= 10 && walk; d++) {
    const tag = String(walk.tagName || '').toLowerCase();
    if (tag === 'body' || tag === 'html') break;

    let priority = 0;
    if (userAdjusted) {
      priority = d === 0 ? 64 : Math.max(4, 20 - d * 3);
      if (d > 0 && isLandmarkContainer(walk)) priority += 6;
    } else {
      const wrappedPrimary = countMatchedPrimary(walk, primaryElements);
      if (primaryElements.length >= 2 && wrappedPrimary === primaryElements.length && !foundTightPrimaryWrap) {
        foundTightPrimaryWrap = true;
        priority += 36;
      } else if (primaryElements.length >= 2 && wrappedPrimary >= 2) {
        priority += 16;
      }

      if (isLandmarkContainer(walk)) priority += 24;
      const isScrollable = safe(() => {
        const sh = (walk as HTMLElement).scrollHeight || 0;
        const ch = (walk as HTMLElement).clientHeight || 0;
        return sh > ch + 20 && ch >= 160;
      }, false);
      if (isScrollable) priority += 18;

      const headingCount = safe(
        () => (typeof walk!.querySelectorAll === 'function' ? walk!.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]').length : 0),
        0
      );
      if (headingCount >= 2) priority += 14;
      else if (headingCount === 1) priority += 4;

      // Penalize tiny leaf clicks so clicking inside a paragraph auto-climbs to the container
      if (d === 0 && !isLandmarkContainer(walk) && headingCount < 2 && wrappedPrimary < 2) {
        priority -= 18;
      }
      // Slight preference for tighter containers over outer shell wrappers
      priority -= d * 2;
    }

    // Penalize outer page shells that pull in <aside>/<nav> when target isn't in nav
    if (!targetInNav && containsNavChrome(walk)) {
      priority -= 22;
    }

    chain.push({ el: walk, priority: priority });
    walk = walk.parentElement;
  }

  if (chain.length === 0) return [];

  const hyps: Array<{ selector: string; kind: PickerCandidateKind; node: Element; priority: number; baseBonus: number }> = [];
  const seenExprs = new Set<string>();
  const addHyp = function (selector: string, kind: PickerCandidateKind, node: Element, priority: number, baseBonus: number) {
    const trimmed = String(selector || '').trim();
    if (!trimmed || seenExprs.has(trimmed)) return;
    seenExprs.add(trimmed);
    hyps.push({ selector: trimmed, kind: kind, node: node, priority: priority, baseBonus: baseBonus });
  };

  for (let i = 0; i < chain.length; i++) {
    generateScopeNodeHypotheses(chain[i].el, chain[i].priority, addHyp);
  }

  const canQuery = typeof document !== 'undefined' && typeof document.querySelectorAll === 'function';
  if (!canQuery) {
    return hyps.slice(0, maxCandidates).map(function (h) {
      return { selector: h.selector, matchCount: 1, score: h.priority + h.baseBonus, kind: h.kind };
    });
  }

  const evaluated: Array<PickerCandidate & { node: Element }> = [];
  for (let h = 0; h < hyps.length; h++) {
    const hyp = hyps[h];
    if (!isValidCssSelector(hyp.selector)) continue;
    let matched: Element[];
    try {
      matched = Array.from(document.querySelectorAll(hyp.selector));
    } catch (_) {
      continue;
    }
    if (matched.length === 0 || matched.length > 3) continue;
    // Must resolve directly to `hyp.node` as the first (or unique) match so
    // `document.querySelector(scopeSelector)` lands on this exact container.
    if (matched[0] !== hyp.node) continue;

    let score = hyp.priority + hyp.baseBonus;
    if (matched.length === 1) score += 40;
    else score += 4;
    if (/:nth-of-type\(/.test(hyp.selector)) score -= 14;
    const depthCount = (hyp.selector.match(/ > /g) || []).length;
    if (depthCount >= 3) score -= depthCount * 3;
    if (hyp.selector.length <= 48) score += 4;
    else if (hyp.selector.length > 140) score -= 8;

    evaluated.push({
      selector: hyp.selector,
      matchCount: matched.length,
      score: score,
      kind: hyp.kind,
      node: hyp.node
    });
  }

  evaluated.sort(function (a, b) {
    if (b.score !== a.score) return b.score - a.score;
    return a.selector.length - b.selector.length;
  });

  // Keep the single best selector per distinct container element so "Switch area"
  // steps cleanly between different DOM containers.
  const uniqueByNode: Array<PickerCandidate & { node: Element }> = [];
  const seenNodes = new Set<Element>();
  for (let e = 0; e < evaluated.length; e++) {
    if (seenNodes.has(evaluated[e].node)) continue;
    seenNodes.add(evaluated[e].node);
    uniqueByNode.push(evaluated[e]);
    if (uniqueByNode.length >= maxCandidates) break;
  }

  return uniqueByNode.map(function (item) {
    return {
      selector: item.selector,
      matchCount: item.matchCount,
      score: item.score,
      kind: item.kind
    };
  });
}
