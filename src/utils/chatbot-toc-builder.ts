'use strict';

import { dedupeMirrorItems } from './core-utils.js';
import type { ChatbotProfile, ChatbotTocItem, ChatbotBuildResult } from './chatbot-adapters.js';

/**
 * Conversation-turn TOC builder for detected chatbot pages.
 *
 * Pure DOM -> TOC items projection (no detection cascade, no URL cache, no
 * streaming timers). Given a detected ChatbotProfile, collects visible user
 * prompts (level 1) and the headings inside each following assistant turn
 * (level + 1, capped at 6), deduplicates mirror copies, and computes cheap
 * build signatures so streaming ticks can short-circuit unchanged builds.
 */

/** Maximum number of conversation turns to process */
var MAX_TURNS = 50;

/** Maximum text length for user prompt items */
var PROMPT_MAX_LEN = 120;

/** Maximum total TOC items */
var MAX_ITEMS = 400;

/** Visually-hidden CSS class patterns used by various frameworks. */
var VISUALLY_HIDDEN_SEL = '.cdk-visually-hidden, .sr-only, .visually-hidden, [aria-hidden="true"]';

/**
 * Return the element's text with visually-hidden nodes removed.
 * Handles clip-path / offscreen techniques that innerText cannot filter.
 * Walks text nodes in place (no cloneNode) — the old clone-the-subtree-then-
 * prune approach copied the entire message DOM per heading on every rebuild.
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
 * Extract display text from a user message element.
 */
function extractUserText(el: HTMLElement): string {
  var text = '';
  try {
    // DeepSeek: .ds-message wraps both user and AI messages.
    // If this element contains .ds-markdown, it's an AI message — skip it.
    if (el.classList && el.classList.contains('ds-message')) {
      if (el.querySelector('.ds-markdown')) return '';
      // User message: use innerText to respect CSS visibility and exclude hidden noise
      text = (el.innerText || '').trim();
      text = text.replace(/\s+/g, ' ');
      if (text.length > PROMPT_MAX_LEN) {
        text = text.substring(0, PROMPT_MAX_LEN) + '...';
      }
      return text;
    }
    // Prefer dedicated prompt-text wrappers first (e.g. Gemini's .query-text /
    // .query-text-line or ChatGPT's .whitespace-pre-wrap). If the first matched
    // node is empty or visually hidden (e.g. an attachment chip, icon button, or
    // blank <p>), keep scanning candidates and finally fall back to `el` itself
    // instead of returning "" and silently dropping the user turn.
    var preferred = el.querySelectorAll
      ? el.querySelectorAll('.query-text, [class*="query-text"], .whitespace-pre-wrap, [data-test-id="user-query"]')
      : [];
    for (var pi = 0; pi < preferred.length; pi++) {
      var pText = getVisibleText(preferred[pi]);
      if (pText) { text = pText; break; }
    }
    if (!text && el.querySelectorAll) {
      var generic = el.querySelectorAll('p, [class*="text"]');
      var limit = Math.min(generic.length, 12);
      for (var gi = 0; gi < limit; gi++) {
        var gText = getVisibleText(generic[gi]);
        if (gText) { text = gText; break; }
      }
    }
    if (!text) {
      text = getVisibleText(el);
    }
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
 * descendant when it is an inline / display:contents custom-element host (such
 * as Angular's <user-query>) whose own offsetWidth/offsetHeight is 0 while its
 * block children are painted on screen. Returns null when hidden.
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

/**
 * Check if an element is visible (lightweight check).
 */
function isVisible(el: HTMLElement): boolean {
  return resolveVisibleElement(el) !== null;
}

/**
 * Get heading level from an element's tag name (1-6), default 2.
 */
function getHeadingLevel(el: Element): number {
  var match = el && /^H([1-6])$/.exec(el.tagName || '');
  return match ? parseInt(match[1], 10) : 2;
}

/**
 * Extract trimmed text from a heading element.
 */
function getHeadingText(el: Element): string {
  var text = '';
  try {
    // Use getVisibleText to exclude visually hidden content (e.g. screen-reader labels
    // like "gemini said" wrapped in .cdk-visually-hidden via clip-path technique).
    text = getVisibleText(el);
  } catch (_) { return ''; }
  text = text.replace(/\s+/g, ' ');
  if (text.length > 200) text = text.substring(0, 200) + '...';
  return text;
}

/**
 * Read a heading's viewport rect (guarded) for mirror-dedup. Returns undefined
 * when geometry is unavailable (e.g. mocked elements in tests).
 */
function readHeadingPos(el: HTMLElement): { left: number; top: number; right: number; bottom: number } | undefined {
  try {
    var r = el && el.getBoundingClientRect();
    return r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : undefined;
  } catch (_) {
    return undefined;
  }
}

/**
 * Cheap fingerprint of the conversation state: two querySelectorAll counts +
 * the last assistant's text length. Far cheaper than a full build (which runs
 * getComputedStyle + text extraction per heading).
 */
export function computeBuildSignature(profile: ChatbotProfile): string {
  var userCount = 0;
  var assistantCount = 0;
  var lastLen = 0;
  try { userCount = document.querySelectorAll(profile.userSelector).length; } catch (_) {}
  try {
    var assistants = document.querySelectorAll(profile.assistantSelector);
    assistantCount = assistants.length;
    if (assistantCount > 0) {
      lastLen = (assistants[assistantCount - 1].textContent || '').length;
    }
  } catch (_) {}
  return userCount + '|' + assistantCount + '|' + lastLen;
}

/**
 * A cached result is only usable while its element refs are still mounted. A
 * wholesale DOM replacement with an identical signature (same counts + text
 * length — rare) would otherwise leave the TOC pointing at detached nodes.
 * Sampling the first and last items is an O(1) sanity check.
 */
export function cachedResultUsable(cached: { items: ChatbotTocItem[] }): boolean {
  if (!cached) return false;
  if (cached.items.length === 0) return true;
  var first = cached.items[0].el;
  var last = cached.items[cached.items.length - 1].el;
  try {
    return !!(first && first.isConnected && last && last.isConnected);
  } catch (_) {
    return false;
  }
}

/**
 * Build TOC items for a detected chatbot page.
 * User prompts become level-1 items, assistant headings get level + 1.
 */
export function buildChatbotTocItems(profile: ChatbotProfile, opts?: { maxTurns?: number }): ChatbotBuildResult | null {
  var maxTurns = opts && Number.isFinite(opts.maxTurns) && (opts.maxTurns as number) > 0
    ? Math.floor(opts.maxTurns as number)
    : MAX_TURNS;
  var userMessages: HTMLElement[] = [];
  try { userMessages = Array.from(document.querySelectorAll(profile.userSelector)) as HTMLElement[]; } catch (_) { return null; }

  if (userMessages.length === 0) return null;

  // DeepSeek: .ds-message wraps both user and AI messages.
  // AI messages contain .ds-markdown children; filter them out early.
  if (userMessages[0].classList && userMessages[0].classList.contains('ds-message')) {
    var nonAi: HTMLElement[] = [];
    for (var nf = 0; nf < userMessages.length; nf++) {
      if (!userMessages[nf].querySelector('.ds-markdown')) {
        nonAi.push(userMessages[nf]);
      }
    }
    userMessages = nonAi;
  }

  if (userMessages.length === 0) return null;

  // Deduplicate user messages by element reference (a single DOM element may match
  // multiple selector paths, e.g. when hint selectors overlap with auto-detected ones)
  var seenUserEls = new Set<HTMLElement>();
  var uniqueUserMessages: HTMLElement[] = [];
  for (var d = 0; d < userMessages.length; d++) {
    if (!seenUserEls.has(userMessages[d])) {
      seenUserEls.add(userMessages[d]);
      uniqueUserMessages.push(userMessages[d]);
    }
  }
  userMessages = uniqueUserMessages;

  // Limit to most recent turns. Record the pre-slice count so the build can
  // flag truncation — a >50-turn conversation must not silently lose its
  // early turns in the TOC without the panel's truncated notice.
  var totalUserTurns = userMessages.length;
  if (totalUserTurns > maxTurns) {
    userMessages = userMessages.slice(userMessages.length - maxTurns);
  }

  var items: ChatbotTocItem[] = [];
  var itemId = 0;
  var seenEls = new Set<HTMLElement>();

  // Query assistant messages ONCE, then use a forward cursor to match
  // each user message to the next assistant message in document order.
  var allAssistants: HTMLElement[] = [];
  try { allAssistants = Array.from(document.querySelectorAll(profile.assistantSelector)) as HTMLElement[]; } catch (_) {}
  var assistantIdx = 0; // forward cursor into allAssistants

  for (var i = 0; i < userMessages.length && items.length < MAX_ITEMS; i++) {
    var userEl = userMessages[i];
    var visibleUserEl = resolveVisibleElement(userEl);
    if (!visibleUserEl) continue;
    if (seenEls.has(userEl) || seenEls.has(visibleUserEl)) continue;

    var promptText = extractUserText(userEl);
    if (!promptText) continue;

    // Add user prompt as level-1 item. Point `el` at the resolved painted box
    // (visibleUserEl) so click-to-scroll and IntersectionObserver work even
    // when the matched custom element (<user-query>) is display:inline/contents.
    // _pos enables position-aware mirror dedup: a wrapper + inner element
    // matched by the same selector collapse (overlapping rects), while two
    // turns with identical prompt text at different positions are both kept.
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

    // Find nearest following assistant message using forward cursor — O(N+M) total.
    // Guard against consecutive user messages (e.g. an aborted/empty turn):
    // if the next assistant candidate appears AFTER userMessages[i + 1], it
    // belongs to a later turn, not this one.
    var nextUserEl = i + 1 < userMessages.length ? userMessages[i + 1] : null;
    var assistantEl: HTMLElement | null = null;
    while (assistantIdx < allAssistants.length) {
      var cand = allAssistants[assistantIdx];
      // If this assistant is before or at the user message, advance past it
      try {
        var pos = userEl.compareDocumentPosition(cand);
        if (pos & 2) { // DOCUMENT_POSITION_PRECEDING — assistant is before user, skip
          assistantIdx++;
          continue;
        }
        if (pos & 4) { // DOCUMENT_POSITION_FOLLOWING — candidate follows this user turn
          if (nextUserEl) {
            var nextPos = nextUserEl.compareDocumentPosition(cand);
            if (nextPos & 4) {
              // Candidate is AFTER the next user message — leave cursor here for the next turn.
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

    // DeepSeek: .ds-markdown may match the think-content block (no headings).
    // Walk up to the parent .ds-message so the heading search covers the full
    // AI response (think content + main response).
    if (assistantEl.classList && assistantEl.classList.contains('ds-markdown')) {
      try {
        var walk = assistantEl.parentElement;
        while (walk) {
          if (walk.classList && walk.classList.contains('ds-message')) {
            assistantEl = walk as HTMLElement;
            break;
          }
          walk = walk.parentElement;
        }
      } catch (_) {}
    }

    // Find headings within the assistant response
    var headings: Element[] = [];
    try {
      // First try to find headings within markdown containers
      var containers = assistantEl.querySelectorAll(profile.headingContainer);
      if (containers.length > 0) {
        for (var c = 0; c < containers.length; c++) {
          var hList = containers[c].querySelectorAll('h1, h2, h3, h4, h5, h6');
          for (var h = 0; h < hList.length; h++) headings.push(hList[h]);
        }
      }
      // Fallback: search the whole assistant element
      if (headings.length === 0) {
        headings = Array.from(assistantEl.querySelectorAll('h1, h2, h3, h4, h5, h6'));
      }
    } catch (_) {}

    for (var j = 0; j < headings.length && items.length < MAX_ITEMS; j++) {
      var hEl = headings[j] as HTMLElement;
      if (!isVisible(hEl)) continue;
      if (seenEls.has(hEl)) continue;
      // Skip headings that are themselves visually-hidden (e.g. Gemini's
      // <h2 class="cdk-visually-hidden screen-reader-model-response-label">Gemini said</h2>).
      // isVisible() cannot detect clip-path based hiding, so check via closest().
      if (hEl.closest(VISUALLY_HIDDEN_SEL)) continue;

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

  // Deduplicate mirror-copy items (identical text at the same visual position),
  // preserving legitimately repeated headings across turns. Shared with the
  // standard extraction path.
  items = dedupeMirrorItems(items);

  // Truncation semantics differ by cause: item cap (generic 400-item notice)
  // vs turn cap (only the most recent turns are listed — different message).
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
