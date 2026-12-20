'use strict';

/**
 * Smart CSS selector synthesis for the visual element picker.
 *
 * Designed to support arbitrary AI chat windows and general webpages with
 * 1-click selection + optional negative-sample exclusion ("exclude unwanted"):
 *   1. Climbs from a clicked leaf node (<p>/<span>) to semantic turn containers
 *   2. Prefers stable semantic `data-*` attributes and custom element tags
 *   3. Preserves role & Tailwind alignment differentiators (e.g. `justify-end`)
 *   4. Synthesizes contrastive rules against negative examples (positive-only
 *      attr/class, `:not(...)`, `:not(:has(...))`, and container scoping)
 *   5. Verifies every candidate against the live DOM and deduplicates by
 *      matched element set so the UI can offer clean scope switching
 */

import {
  escapeCssIdentifier,
  getStableClasses,
  buildPickerSelectors,
  cssPathFor
} from './css-selector.js';
import { validateSelectorExpression } from './core-utils.js';

export type PickerCandidateKind = 'semantic' | 'class' | 'contrast' | 'structural' | 'exact';

export interface PickerCandidate {
  selector: string;
  matchCount: number;
  score: number;
  kind: PickerCandidateKind;
}

export interface SynthesizeOptions {
  negatives?: Element[];
  maxAncestorDepth?: number;
  maxCandidates?: number;
}

/** Semantic attributes prioritized for stable cross-release selectors. */
var SEMANTIC_ATTRS = [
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
var UNIQUE_VALUE_RE = /(?:[0-9a-f]{8,}|\d{4,}|^[0-9a-f]{4,}-[0-9a-f]{4,}|-\d+$|_\d+$)/i;

/** Classes that strongly signal chat roles or bubble alignment. */
var ROLE_CLASS_RE = /(?:^|[-_])(?:user|human|prompt|query|question|send|sent|self|mine|assistant|model|bot|reply|answer|receive|received|ai|markdown|prose|message|msg|turn|bubble|chat|conversation)(?:$|[-_])/i;

/** Layout alignment classes commonly used by Tailwind chat UIs to separate user vs AI turns. */
var ALIGN_CLASS_RE = /^(?:justify-end|items-end|self-end|ml-auto|flex-row-reverse|text-right|place-self-end|justify-self-end|justify-start|items-start|self-start|mr-auto)$/;

/** Generic atomic/utility classes that should not be used alone as a selector. */
var GENERIC_UTILITY_RE = /^(?:flex|inline-flex|grid|inline-grid|block|inline-block|inline|contents|hidden|relative|absolute|fixed|sticky|static|container|group|peer|w-|h-|min-w-|max-w-|min-h-|max-h-|size-|p-|px-|py-|pt-|pb-|pl-|pr-|m-|mx-|my-|mt-|mb-|ml-|mr-|gap-|space-|text-|font-|leading-|tracking-|bg-|border|rounded|shadow|overflow-|z-|opacity-|transition|duration-|ease-|cursor-|select-|shrink|grow|basis-|col-|row-|items-center|items-stretch|justify-center|justify-between|justify-around|flex-col|flex-row|flex-wrap|flex-1|flex-auto|flex-none|break-|whitespace-|antialiased|box-|outline|ring|animate-none|scroll-)/;

var LANDMARK_NAV_SEL = 'nav, aside, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"]';

function escapeAttrValue(val: string): string {
  return String(val).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function isStableAttrValue(val: string): boolean {
  if (!val) return false;
  var trimmed = val.trim();
  if (!trimmed || trimmed.length > 64) return false;
  if (UNIQUE_VALUE_RE.test(trimmed)) return false;
  return true;
}

function isStableId(id: string): boolean {
  if (!id || id.length > 48) return false;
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
  var tag = String(el.tagName || '').toLowerCase();
  return tag.indexOf('-') > 0;
}

function getSemanticAttrs(el: Element): Array<{ name: string; value: string }> {
  var out: Array<{ name: string; value: string }> = [];
  if (!el || typeof el.getAttribute !== 'function') return out;
  for (var i = 0; i < SEMANTIC_ATTRS.length; i++) {
    var name = SEMANTIC_ATTRS[i];
    try {
      var val = el.getAttribute(name);
      if (val !== null && isStableAttrValue(val)) {
        out.push({ name: name, value: val.trim() });
      }
    } catch (_) {}
  }
  return out;
}

function getInformativeClasses(el: Element): {
  role: string[];
  align: string[];
  component: string[];
  allStable: string[];
} {
  var stable = getStableClasses(el);
  var role: string[] = [];
  var align: string[] = [];
  var component: string[] = [];
  for (var i = 0; i < stable.length; i++) {
    var c = stable[i];
    if (ALIGN_CLASS_RE.test(c)) align.push(c);
    else if (ROLE_CLASS_RE.test(c)) role.push(c);
    else if (!isGenericUtilityClass(c)) component.push(c);
  }
  return { role: role, align: align, component: component, allStable: stable };
}

function clsSel(classes: string[]): string {
  return classes.map(function (c) { return '.' + escapeCssIdentifier(c); }).join('');
}

function containsAny(ancestor: Element, nodes: Element[]): boolean {
  if (!ancestor || typeof ancestor.contains !== 'function') return false;
  for (var i = 0; i < nodes.length; i++) {
    if (nodes[i] && (ancestor === nodes[i] || ancestor.contains(nodes[i]))) return true;
  }
  return false;
}

function isLargeListContainer(el: Element): boolean {
  var tag = String(el.tagName || '').toLowerCase();
  if (tag === 'body' || tag === 'html' || tag === 'main') return true;
  try {
    var role = (el.getAttribute && el.getAttribute('role')) || '';
    if (role === 'log' || role === 'feed') return true;
  } catch (_) {}
  try {
    var vh = (typeof window !== 'undefined' && window.innerHeight) || 900;
    var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (r && r.height > vh * 1.8 && el.children && el.children.length >= 4) return true;
  } catch (_) {}
  return false;
}

/**
 * Find the nearest stable container anchor above `node` (optionally ensuring
 * the container does not also wrap any excluded negative element).
 */
function findContainerAnchor(node: Element, excluded?: Element[]): { selector: string; el: Element } | null {
  var walk = node.parentElement;
  for (var depth = 0; depth < 8 && walk; depth++) {
    var tag = String(walk.tagName || '').toLowerCase();
    if (tag === 'body' || tag === 'html') break;
    if (excluded && excluded.length > 0 && containsAny(walk, excluded)) {
      // Any higher ancestor will also contain excluded nodes — stop searching.
      break;
    }
    if (walk.id && isStableId(walk.id)) {
      return { selector: '#' + escapeCssIdentifier(walk.id), el: walk };
    }
    try {
      var role = walk.getAttribute && walk.getAttribute('role');
      if (role === 'log' || role === 'feed' || role === 'main') {
        return { selector: '[role="' + escapeAttrValue(role) + '"]', el: walk };
      }
    } catch (_) {}
    if (tag === 'main' || tag === 'article') {
      return { selector: tag, el: walk };
    }
    var attrs = getSemanticAttrs(walk);
    if (attrs.length > 0) {
      return {
        selector: '[' + attrs[0].name + '="' + escapeAttrValue(attrs[0].value) + '"]',
        el: walk
      };
    }
    var info = getInformativeClasses(walk);
    if (info.role.length > 0) {
      return { selector: clsSel([info.role[0]]), el: walk };
    }
    walk = walk.parentElement;
  }
  return null;
}

/**
 * Find a peer node for `neg` that corresponds to `posNode` (same tag + shared
 * class or same parent) so contrastive diffs compare apples to apples.
 */
function findContrastPeer(posNode: Element, neg: Element): Element {
  var posTag = String(posNode.tagName || '').toLowerCase();
  var posClasses = new Set(getStableClasses(posNode));
  var posParent = posNode.parentElement;

  var walk: Element | null = neg;
  var bestFallback: Element | null = null;
  for (var depth = 0; depth < 6 && walk; depth++) {
    var wTag = String(walk.tagName || '').toLowerCase();
    if (wTag === 'body' || wTag === 'html') break;
    if (posNode.contains && posNode.contains(walk)) break;
    if (walk.contains && walk.contains(posNode)) break;

    if (posParent && walk.parentElement === posParent) {
      return walk;
    }
    if (wTag === posTag && posClasses.size > 0) {
      var wClasses = getStableClasses(walk);
      for (var i = 0; i < wClasses.length; i++) {
        if (posClasses.has(wClasses[i])) return walk;
      }
    }
    if (!bestFallback && wTag === posTag) {
      bestFallback = walk;
    }
    walk = walk.parentElement;
  }
  return bestFallback || neg;
}

/**
 * Collect compact distinctive descendant signatures inside `root` (for :has() / :not(:has())).
 */
function collectDescendantSignatures(root: Element): string[] {
  var sigs: string[] = [];
  var seen = new Set<string>();
  var add = function (s: string) {
    if (!s || seen.has(s)) return;
    seen.add(s);
    sigs.push(s);
  };
  if (!root || typeof root.querySelectorAll !== 'function') return sigs;
  var nodes: Element[] = [];
  try {
    nodes = Array.from(root.querySelectorAll('*'));
  } catch (_) {
    return sigs;
  }
  var limit = Math.min(nodes.length, 60);
  for (var i = 0; i < limit; i++) {
    var el = nodes[i];
    if (!el) continue;
    if (hasCustomTag(el)) {
      add(String(el.tagName || '').toLowerCase());
    }
    var attrs = getSemanticAttrs(el);
    for (var a = 0; a < attrs.length && a < 2; a++) {
      add('[' + attrs[a].name + '="' + escapeAttrValue(attrs[a].value) + '"]');
    }
    var info = getInformativeClasses(el);
    for (var r = 0; r < info.role.length && r < 2; r++) {
      add(clsSel([info.role[r]]));
    }
    for (var c = 0; c < info.component.length && c < 2; c++) {
      add(clsSel([info.component[c]]));
    }
  }
  return sigs;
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
  negatives: Element[],
  addHyp: (selector: string, kind: PickerCandidateKind, node: Element, depth: number, baseBonus: number) => void
): void {
  var tag = String(node.tagName || '').toLowerCase();
  var attrs = getSemanticAttrs(node);
  var info = getInformativeClasses(node);

  // 1. Custom element tag (e.g. user-query, model-response, ms-chat-turn)
  if (hasCustomTag(node)) {
    addHyp(tag, 'semantic', node, depth, 42);
    for (var ca = 0; ca < attrs.length; ca++) {
      addHyp(tag + '[' + attrs[ca].name + '="' + escapeAttrValue(attrs[ca].value) + '"]', 'semantic', node, depth, 46);
    }
  }

  // 2. Semantic data-* attributes (ChatGPT, Claude, Gemini 2026, Doubao, etc.)
  for (var a = 0; a < attrs.length; a++) {
    var attrSel = '[' + attrs[a].name + '="' + escapeAttrValue(attrs[a].value) + '"]';
    addHyp(attrSel, 'semantic', node, depth, 44);
    if (tag && tag !== 'div' && tag !== 'span') {
      addHyp(tag + attrSel, 'semantic', node, depth, 40);
    }
  }

  // 3. Semantic role classes & component + alignment classes (e.g. Agnes Tailwind `.animate-message-in.justify-end`)
  for (var r = 0; r < info.role.length && r < 3; r++) {
    var rc = clsSel([info.role[r]]);
    addHyp(rc, 'class', node, depth, 32);
    if (tag) addHyp(tag + rc, 'class', node, depth, 30);
    if (info.align.length > 0) {
      addHyp(rc + clsSel([info.align[0]]), 'class', node, depth, 34);
    }
  }

  if (info.component.length > 0) {
    var c1 = clsSel([info.component[0]]);
    addHyp(c1, 'class', node, depth, 22);
    if (tag) addHyp(tag + c1, 'class', node, depth, 20);
    if (info.component.length >= 2) {
      var c12 = clsSel(info.component.slice(0, 2));
      addHyp(c12, 'class', node, depth, 24);
      if (tag) addHyp(tag + c12, 'class', node, depth, 22);
    }
    if (info.align.length > 0) {
      // Component class + Tailwind alignment differentiator (e.g. .animate-message-in.justify-end)
      addHyp(c1 + clsSel([info.align[0]]), 'class', node, depth, 35);
      if (info.allStable.length >= 3) {
        var combo = info.component.slice(0, 2).concat(info.align.slice(0, 1));
        addHyp(clsSel(combo), 'class', node, depth, 33);
      }
    }
  } else if (info.align.length > 0 && info.allStable.length >= 2) {
    // Pure Tailwind turn where alignment is paired with other stable classes (e.g. .group.justify-end)
    var nonAlign = info.allStable.filter(function (c) { return !ALIGN_CLASS_RE.test(c); });
    if (nonAlign.length > 0) {
      addHyp(clsSel([nonAlign[0], info.align[0]]), 'class', node, depth, 24);
      if (tag) addHyp(tag + clsSel([nonAlign[0], info.align[0]]), 'class', node, depth, 22);
    }
  }

  // 4. Container-anchored selectors (helps isolate main conversation from sidebars)
  var anchor = findContainerAnchor(node, negatives);
  if (anchor) {
    var nodeSigs: string[] = [];
    if (attrs.length > 0) nodeSigs.push('[' + attrs[0].name + '="' + escapeAttrValue(attrs[0].value) + '"]');
    if (info.role.length > 0) nodeSigs.push(clsSel([info.role[0]]));
    if (info.component.length > 0 && info.align.length > 0) nodeSigs.push(clsSel([info.component[0], info.align[0]]));
    else if (info.component.length > 0) nodeSigs.push(clsSel([info.component[0]]));
    else if (info.align.length > 0) nodeSigs.push(tag + clsSel([info.align[0]]));
    else if (tag && /^h[1-6]$/.test(tag)) nodeSigs.push(tag);

    var isDirectChild = node.parentElement === anchor.el;
    for (var s = 0; s < nodeSigs.length; s++) {
      var comb = isDirectChild ? ' > ' : ' ';
      addHyp(anchor.selector + comb + nodeSigs[s], 'structural', node, depth, 28);
    }
  }

  // 5. Contrastive synthesis against user-excluded negative examples
  if (negatives.length > 0) {
    var baseSels: string[] = [];
    if (hasCustomTag(node)) baseSels.push(tag);
    if (info.role.length > 0) baseSels.push(clsSel([info.role[0]]));
    if (info.component.length > 0) baseSels.push(clsSel([info.component[0]]));
    if (attrs.length > 0) baseSels.push('[' + attrs[0].name + ']');
    if (baseSels.length === 0 && info.allStable.length > 0) {
      baseSels.push(tag + clsSel(info.allStable.slice(0, 2)));
    }
    if (baseSels.length === 0 && tag) baseSels.push(tag);

    var peers = negatives.map(function (neg) { return findContrastPeer(node, neg); });
    var posStable = info.allStable;

    // 5a. Positive-only stable class absent from ALL negative peers
    for (var pc = 0; pc < posStable.length; pc++) {
      var posCls = posStable[pc];
      var inAnyPeer = peers.some(function (p) {
        return p && p.classList && p.classList.contains(posCls);
      });
      if (!inAnyPeer) {
        var posClsSel = clsSel([posCls]);
        if (!isGenericUtilityClass(posCls)) {
          addHyp(posClsSel, 'contrast', node, depth, 34);
        }
        for (var b1 = 0; b1 < baseSels.length && b1 < 2; b1++) {
          if (baseSels[b1].indexOf(posClsSel) < 0) {
            addHyp(baseSels[b1] + posClsSel, 'contrast', node, depth, 38);
          }
        }
      }
    }

    // 5b. Negative-only class exclusion: `<base>:not(.negCls)`
    var negClasses = new Set<string>();
    for (var np = 0; np < peers.length; np++) {
      var pCls = getStableClasses(peers[np]);
      for (var k = 0; k < pCls.length; k++) {
        if (posStable.indexOf(pCls[k]) < 0) negClasses.add(pCls[k]);
      }
    }
    negClasses.forEach(function (nc) {
      for (var b2 = 0; b2 < baseSels.length && b2 < 2; b2++) {
        addHyp(baseSels[b2] + ':not(' + clsSel([nc]) + ')', 'contrast', node, depth, 36);
      }
    });

    // 5c. Negative-only semantic attr exclusion: `<base>:not([attr="val"])`
    for (var np2 = 0; np2 < peers.length; np2++) {
      var negAttrs = getSemanticAttrs(peers[np2]);
      for (var na = 0; na < negAttrs.length; na++) {
        var posVal = node.getAttribute ? node.getAttribute(negAttrs[na].name) : null;
        if (posVal !== negAttrs[na].value) {
          var negAttrSel = '[' + negAttrs[na].name + '="' + escapeAttrValue(negAttrs[na].value) + '"]';
          for (var b3 = 0; b3 < baseSels.length && b3 < 2; b3++) {
            addHyp(baseSels[b3] + ':not(' + negAttrSel + ')', 'contrast', node, depth, 37);
          }
        }
      }
    }

    // 5d. Child-signature `:not(:has(...))` & `:has(...)` (handles DeepSeek `.ds-message:not(:has(.ds-markdown))`)
    var posChildSigs = new Set(collectDescendantSignatures(node));
    var negChildSigs = new Set<string>();
    for (var np3 = 0; np3 < peers.length; np3++) {
      var pSigs = collectDescendantSignatures(peers[np3]);
      for (var ps = 0; ps < pSigs.length; ps++) {
        if (!posChildSigs.has(pSigs[ps])) negChildSigs.add(pSigs[ps]);
      }
    }
    var negChildCount = 0;
    negChildSigs.forEach(function (childSig) {
      if (negChildCount >= 6) return;
      negChildCount++;
      for (var b4 = 0; b4 < baseSels.length && b4 < 2; b4++) {
        addHyp(baseSels[b4] + ':not(:has(' + childSig + '))', 'contrast', node, depth, 35);
      }
    });

    var posOnlyChildCount = 0;
    posChildSigs.forEach(function (childSig) {
      if (posOnlyChildCount >= 4) return;
      var inAnyPeerDesc = peers.some(function (p) {
        try { return !!(p && p.querySelector && p.querySelector(childSig)); } catch (_) { return false; }
      });
      if (!inAnyPeerDesc) {
        posOnlyChildCount++;
        for (var b5 = 0; b5 < baseSels.length && b5 < 2; b5++) {
          addHyp(baseSels[b5] + ':has(' + childSig + ')', 'contrast', node, depth, 33);
        }
      }
    });
  }

  // 6. Fallback generalized & exact selectors from css-selector.ts
  var fallback = buildPickerSelectors(node);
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
  var text = '';
  try { text = (el.textContent || '').trim(); } catch (_) {}
  if (!text) return false;
  try {
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      var st = window.getComputedStyle(el);
      if (st && (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse')) return false;
      var op = parseFloat(st ? st.opacity : '1');
      if (Number.isFinite(op) && op <= 0) return false;
    }
  } catch (_) {}
  return true;
}

function hasSameElementSet(a: Element[], b: Element[]): boolean {
  if (a.length !== b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Generate, verify, score, and deduplicate ranked CSS selector candidates
 * for a clicked element (and optional user-excluded negative elements).
 */
export function synthesizePickerCandidates(target: Element, opts?: SynthesizeOptions): PickerCandidate[] {
  if (!target || target.nodeType !== 1) return [];
  var negatives = Array.isArray(opts && opts.negatives)
    ? (opts!.negatives as Element[]).filter(function (n) { return !!(n && n.nodeType === 1); })
    : [];
  var maxDepth = (opts && Number.isFinite(opts.maxAncestorDepth)) ? Math.max(0, Math.floor(opts.maxAncestorDepth as number)) : 5;
  var maxCandidates = (opts && Number.isFinite(opts.maxCandidates)) ? Math.max(1, Math.floor(opts.maxCandidates as number)) : 5;

  // Build ancestor walk starting at `target`
  var ancestors: Element[] = [];
  var walk: Element | null = target;
  for (var d = 0; d <= maxDepth && walk; d++) {
    var tag = String(walk.tagName || '').toLowerCase();
    if (tag === 'body' || tag === 'html') break;
    if (d > 0 && isLargeListContainer(walk)) break;
    if (d > 0 && negatives.length > 0 && containsAny(walk, negatives)) break;
    ancestors.push(walk);
    walk = walk.parentElement;
  }
  if (ancestors.length === 0) ancestors.push(target);

  var hyps: RawHypothesis[] = [];
  var seenExprs = new Set<string>();
  var addHyp = function (selector: string, kind: PickerCandidateKind, node: Element, depth: number, baseBonus: number) {
    var trimmed = String(selector || '').trim();
    if (!trimmed || seenExprs.has(trimmed)) return;
    seenExprs.add(trimmed);
    hyps.push({ selector: trimmed, kind: kind, node: node, depth: depth, baseBonus: baseBonus });
  };

  for (var i = 0; i < ancestors.length; i++) {
    generateNodeHypotheses(ancestors[i], i, negatives, addHyp);
  }

  // Always include a direct path fallback for `target`
  var exactPath = cssPathFor(target);
  if (exactPath) addHyp(exactPath, 'exact', target, 0, 4);

  // If no live `document.querySelectorAll` (e.g. minimal mock), return syntactic ranking
  var canQuery = typeof document !== 'undefined' && typeof document.querySelectorAll === 'function';
  if (!canQuery) {
    return hyps.slice(0, maxCandidates).map(function (h) {
      return { selector: h.selector, matchCount: 1, score: h.baseBonus - h.depth * 2, kind: h.kind };
    });
  }

  var targetInNav = isInsideNavLandmark(target);
  var evaluated: Array<PickerCandidate & { elements: Element[] }> = [];

  for (var h = 0; h < hyps.length; h++) {
    var hyp = hyps[h];
    if (!validateSelectorExpression('css', hyp.selector)) continue;

    var matched: Element[];
    try {
      matched = Array.from(document.querySelectorAll(hyp.selector));
    } catch (_) {
      continue;
    }
    if (matched.length === 0) continue;

    // Must cover `target` (match `target` or an ancestor of `target`)
    var coversTarget = false;
    for (var m = 0; m < matched.length; m++) {
      if (matched[m] === target || matched[m] === hyp.node || (matched[m].contains && matched[m].contains(target))) {
        coversTarget = true;
        break;
      }
    }
    if (!coversTarget) continue;

    // Hard requirement: must not hit, wrap, or sit inside any excluded negative element
    if (negatives.length > 0) {
      var hitsNegative = false;
      for (var m2 = 0; m2 < matched.length && !hitsNegative; m2++) {
        var el = matched[m2];
        for (var n = 0; n < negatives.length; n++) {
          var neg = negatives[n];
          if (el === neg || (el.contains && el.contains(neg)) || (neg.contains && neg.contains(el))) {
            hitsNegative = true;
            break;
          }
        }
      }
      if (hitsNegative) continue;
    }

    // Filter to visible non-empty elements for meaningful count & scoring
    var visible: Element[] = [];
    for (var v = 0; v < matched.length; v++) {
      if (isLikelyVisibleNonEmpty(matched[v])) visible.push(matched[v]);
    }
    if (visible.length === 0) continue;

    var score = hyp.baseBonus - hyp.depth * 2;

    // Repeating-item bonus (typical chat conversations / headings have >= 2 turns)
    if (visible.length >= 2 && visible.length <= 100) score += 16;
    else if (visible.length === 1) score += 2;
    else if (visible.length > 150) score -= 25;

    // Penalize leaking into nav/sidebar when the clicked target is not in nav
    if (!targetInNav) {
      var navLeaks = 0;
      for (var nv = 0; nv < visible.length; nv++) {
        if (isInsideNavLandmark(visible[nv])) navLeaks++;
      }
      if (navLeaks > 0) score -= 24;
    }

    // Penalize nested self-wrapping matches (outer + inner both matched)
    if (visible.length > 1 && visible.length <= 80) {
      var hasNesting = false;
      for (var a1 = 0; a1 < visible.length && !hasNesting; a1++) {
        for (var a2 = 0; a2 < visible.length; a2++) {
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
    var depthCount = (hyp.selector.match(/ > /g) || []).length;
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
  var uniqueBySet: Array<PickerCandidate & { elements: Element[] }> = [];
  for (var e = 0; e < evaluated.length; e++) {
    var cand = evaluated[e];
    var duplicate = false;
    for (var u = 0; u < uniqueBySet.length; u++) {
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
