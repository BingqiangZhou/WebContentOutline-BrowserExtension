'use strict';

import { dedupeMirrorItems } from './core-utils.js';

/**
 * Paired-container TOC builder (user-picked prompt selector + optional AI reply
 * container selector).
 *
 * Pure, site-agnostic DOM -> TOC items projection: collects visible primary
 * items (level 1, source: 'user') and the headings inside each following paired
 * reply container before the next primary item (level + 1, capped at 6,
 * source: 'ai'), filtering visually-hidden screen-reader labels and mirror copies.
 */

export interface ChatbotProfile {
  userSelector: string;
  assistantSelector: string;
  headingContainer: string;
  sentinelSelector?: string;
  source?: string;
}

export interface ChatbotTocItem {
  id: string;
  el: HTMLElement;
  text: string;
  level: number;
  source?: string;
  _pos?: { left: number; top: number; right: number; bottom: number };
}

export interface ChatbotBuildResult {
  items: ChatbotTocItem[];
  meta: {
    truncated: boolean;
    maxItems: number;
    totalCandidates: number;
    reason?: string;
  };
}

/** Maximum number of paired turns to process */
var MAX_TURNS = 50;

/** Maximum text length for primary turn items */
var PROMPT_MAX_LEN = 120;

/** Maximum total TOC items */
var MAX_ITEMS = 400;

/** Visually-hidden CSS class patterns used by accessibility utilities. */
var VISUALLY_HIDDEN_SEL = '.cdk-visually-hidden, .sr-only, .visually-hidden, [aria-hidden="true"]';

/**
 * Return the element's text with visually-hidden nodes removed.
 * Walks text nodes in place without cloning the DOM subtree.
 */
function getVisibleText(el: Element): string {
  try {
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node: Text): number {
        var parent = node.parentElement;
        if (parent && parent.closest && parent.closest(VISUALLY_HIDDEN_SEL)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var out = '';
    var n: Node | null;
    while ((n = walker.nextNode())) out += n.nodeValue || '';
    return out.trim();
  } catch (_) {
    return (el.textContent || '').trim();
  }
}

/**
 * Extract trimmed visible text from a primary/prompt element.
 */
function extractUserText(el: HTMLElement): string {
  var text = '';
  try {
    text = getVisibleText(el);
  } catch (_) {
    try { text = (el.textContent || '').trim(); } catch (_2) { text = ''; }
  }
  text = text.replace(/\s+/g, ' ');
  if (text.length > PROMPT_MAX_LEN) {
    text = text.substring(0, PROMPT_MAX_LEN) + '...';
  }
  return text;
}

/**
 * Return the element itself when it has a real layout box, or its first visible
 * descendant when it is an inline / display:contents custom-element host.
 * Returns null when hidden.
 */
function resolveVisibleElement(el: HTMLElement): HTMLElement | null {
  if (!el || !el.isConnected) return null;
  try {
    var style = window.getComputedStyle(el);
    if (!style || style.display === 'none') return null;
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return null;
    var opacity = parseFloat(style.opacity);
    if (Number.isFinite(opacity) && opacity <= 0) return null;

    if (el.offsetWidth > 0 && el.offsetHeight > 0) return el;

    if (style.display === 'inline' || style.display === 'contents') {
      var children = el.querySelectorAll ? el.querySelectorAll('*') : [];
      var limit = Math.min(children.length, 24);
      for (var i = 0; i < limit; i++) {
        var child = children[i] as HTMLElement;
        if (child && child.offsetWidth > 0 && child.offsetHeight > 0) {
          var cs = window.getComputedStyle(child);
          if (cs && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.visibility !== 'collapse') {
            var cop = parseFloat(cs.opacity);
            if (!Number.isFinite(cop) || cop > 0) return child;
          }
        }
      }
    }
  } catch (_) { return null; }
  return null;
}

function isVisible(el: HTMLElement): boolean {
  return resolveVisibleElement(el) !== null;
}

function getHeadingLevel(el: Element): number {
  var match = el && /^H([1-6])$/.exec(el.tagName || '');
  return match ? parseInt(match[1], 10) : 2;
}

function getHeadingText(el: Element): string {
  var text = '';
  try {
    text = getVisibleText(el);
  } catch (_) { return ''; }
  text = text.replace(/\s+/g, ' ');
  if (text.length > 200) text = text.substring(0, 200) + '...';
  return text;
}

function readHeadingPos(el: HTMLElement): { left: number; top: number; right: number; bottom: number } | undefined {
  try {
    var r = el && el.getBoundingClientRect();
    return r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : undefined;
  } catch (_) {
    return undefined;
  }
}

/**
 * Build paired TOC items for a user-picked (userSelector, assistantSelector) pair.
 * Primary items become level-1 items; headings inside each following paired
 * assistant container become level + 1 (capped at 6).
 */
export function buildChatbotTocItems(profile: ChatbotProfile, opts?: { maxTurns?: number }): ChatbotBuildResult | null {
  var maxTurns = opts && Number.isFinite(opts.maxTurns) && (opts.maxTurns as number) > 0
    ? Math.floor(opts.maxTurns as number)
    : MAX_TURNS;
  var userMessages: HTMLElement[] = [];
  try { userMessages = Array.from(document.querySelectorAll(profile.userSelector)) as HTMLElement[]; } catch (_) { return null; }

  if (userMessages.length === 0) return null;

  var seenUserEls = new Set<HTMLElement>();
  var uniqueUserMessages: HTMLElement[] = [];
  for (var d = 0; d < userMessages.length; d++) {
    if (!seenUserEls.has(userMessages[d])) {
      seenUserEls.add(userMessages[d]);
      uniqueUserMessages.push(userMessages[d]);
    }
  }
  userMessages = uniqueUserMessages;

  var totalUserTurns = userMessages.length;
  if (totalUserTurns > maxTurns) {
    userMessages = userMessages.slice(userMessages.length - maxTurns);
  }

  var items: ChatbotTocItem[] = [];
  var itemId = 0;
  var seenEls = new Set<HTMLElement>();

  var allAssistants: HTMLElement[] = [];
  try { allAssistants = Array.from(document.querySelectorAll(profile.assistantSelector)) as HTMLElement[]; } catch (_) {}
  var assistantIdx = 0;

  for (var i = 0; i < userMessages.length && items.length < MAX_ITEMS; i++) {
    var userEl = userMessages[i];
    var visibleUserEl = resolveVisibleElement(userEl);
    if (!visibleUserEl) continue;
    if (seenEls.has(userEl) || seenEls.has(visibleUserEl)) continue;

    var promptText = extractUserText(userEl);
    if (!promptText) continue;

    seenEls.add(userEl);
    seenEls.add(visibleUserEl);
    items.push({
      id: 'toc-item-' + (itemId++),
      el: visibleUserEl,
      text: promptText,
      level: 1,
      source: 'user',
      _pos: readHeadingPos(visibleUserEl),
    });

    // Pair with the nearest following assistant container before the next user item
    var nextUserEl = i + 1 < userMessages.length ? userMessages[i + 1] : null;
    var assistantEl: HTMLElement | null = null;
    while (assistantIdx < allAssistants.length) {
      var cand = allAssistants[assistantIdx];
      try {
        var pos = userEl.compareDocumentPosition(cand);
        if (pos & 2) {
          assistantIdx++;
          continue;
        }
        if (pos & 4) {
          if (nextUserEl) {
            var nextPos = nextUserEl.compareDocumentPosition(cand);
            if (nextPos & 4) {
              break;
            }
          }
          assistantEl = cand;
          assistantIdx++;
          break;
        }
      } catch (_) { assistantIdx++; continue; }
      assistantIdx++;
    }

    if (!assistantEl) continue;

    var headings: Element[] = [];
    try {
      if (profile.headingContainer) {
        var containers = assistantEl.querySelectorAll(profile.headingContainer);
        if (containers.length > 0) {
          for (var c = 0; c < containers.length; c++) {
            var hList = containers[c].querySelectorAll('h1, h2, h3, h4, h5, h6');
            for (var h = 0; h < hList.length; h++) headings.push(hList[h]);
          }
        }
      }
      if (headings.length === 0) {
        headings = Array.from(assistantEl.querySelectorAll('h1, h2, h3, h4, h5, h6'));
      }
    } catch (_) {}

    for (var j = 0; j < headings.length && items.length < MAX_ITEMS; j++) {
      var hEl = headings[j] as HTMLElement;
      if (!isVisible(hEl)) continue;
      if (seenEls.has(hEl)) continue;
      if (hEl.closest && hEl.closest(VISUALLY_HIDDEN_SEL)) continue;

      var hText = getHeadingText(hEl);
      if (!hText) continue;

      var hLevel = getHeadingLevel(hEl);
      var itemLevel = Math.min(hLevel + 1, 6);

      seenEls.add(hEl);
      items.push({
        id: 'toc-item-' + (itemId++),
        el: hEl,
        text: hText,
        level: itemLevel,
        source: 'ai',
        _pos: readHeadingPos(hEl),
      });
    }
  }

  if (items.length === 0) return null;

  items = dedupeMirrorItems(items);

  var turnTruncated = totalUserTurns > maxTurns;
  var itemCapped = items.length >= MAX_ITEMS;

  return {
    items: items,
    meta: {
      truncated: turnTruncated || itemCapped,
      maxItems: turnTruncated && !itemCapped ? maxTurns : MAX_ITEMS,
      reason: turnTruncated ? 'max-turns' : undefined,
      totalCandidates: totalUserTurns,
    },
  };
}
