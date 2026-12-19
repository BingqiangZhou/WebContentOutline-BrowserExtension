
'use strict';

import { debug } from './core-utils.js';
import { findChatbotAdapter, detectKnownSignatures } from './chatbot-adapters.js';
import type { SelectorResult, ChatbotProfile, ChatbotBuildResult } from './chatbot-adapters.js';
import { buildChatbotTocItems, computeBuildSignature, cachedResultUsable } from './chatbot-toc-builder.js';

/**
 * Automatic chatbot page detection and conversation-aware TOC building.
 *
 * Uses a three-layer DOM analysis cascade instead of hardcoded URLs:
 *   Layer 1: ARIA semantic signals (role="log"/"feed", aria-label, aria-live)
 *   Layer 2: Data attribute signals (data-message-author-role, data-testid, data-turn-role,
 *            data-role, custom elements like ms-chat-turn)
 *   Layer 3: Structural heuristics (input + send + chat container + message blocks)
 *
 * Selector discovery dynamically extracts user/assistant selectors from detected elements.
 * The per-site adapters in chatbot-adapters.ts (declarative data) are the
 * fallback for known sites when auto-detection fails.
 *
 * URL-aware cache: reuses detection result across DOM rebuilds on the same URL,
 * auto-invalidates on SPA navigation; negative verdicts also expire on a timer.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface DetectionResult {
  container: HTMLElement | null;
  source: string;
  signalSelector?: string;
}

// ---------------------------------------------------------------------------
// Streaming state tracking
// ---------------------------------------------------------------------------

/** Tracks text length of the last assistant element to detect streaming */
var _lastAssistantTextLen = 0;

/**
 * Time-gated cache for isStreaming(). The scheduler calls isStreaming() once
 * per rebuild schedule (i.e. per mutation burst), which during active streaming
 * means many full DOM probes per second. We instead recompute at most every
 * STREAMING_CHECK_TTL_MS. Behavior-preserving: it only bounds probe frequency
 * — the result is recomputed within the TTL, and invalidates on URL change.
 */
var STREAMING_CHECK_TTL_MS = 400;
var _streamingResult = false;
var _streamingCheckedAt = 0;

/** Selectors for stop/streaming buttons across platforms */
var STOP_BUTTON_SELECTORS = [
  'button[aria-label*="Stop" i]',
  '[data-testid*="stop"]',
  '[class*="stop-generating"]',
  'button[aria-label*="stop" i]',
];

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

var _cachedProfile: ChatbotProfile | null = null;
var _cachedUrl = '';

/**
 * A negative verdict ("not a chat page") is reused only this long. The DOM can
 * become a chat without a URL change (a conversation rendered in place), and
 * only re-running the cascade can notice. invalidateChatbotCache() resets it.
 */
var NEGATIVE_CACHE_TTL_MS = 5000;
var _negativeCheckedAt = 0;

// Cheap-change guard for tryBuildChatbotTocItems: caches the last build's
// result keyed by a signature (user/assistant counts + last assistant text
// length). During streaming, the rebuild scheduler fires every ~3s (max-wait
// cap under a continuous mutation stream); without this guard each tick ran a
// full build — hundreds of getComputedStyle calls + subtree clones on a long
// conversation — even when only the last message's text had grown by a few
// characters. When the signature is unchanged the cached items (holding live
// element refs) are returned as-is and toc-app's identical-content check
// short-circuits the rebuild.
var _lastBuildSig = '';
var _lastBuildResult: ChatbotBuildResult | null = null;

/**
 * Invalidate the chatbot detection cache.
 * Called on URL changes to force re-detection on new pages.
 */
export function invalidateChatbotCache() {
  _cachedProfile = null;
  _cachedUrl = '';
  // Drop the last-build signature cache too — items hold element refs from
  // the previous page's DOM.
  _lastBuildSig = '';
  _lastBuildResult = null;
  // Reset the streaming-detection baseline too: a stale _lastAssistantTextLen
  // from the previous route can make isStreaming() mis-report (and pin the
  // 1200ms debounce) for the first few mutations on the new page.
  _lastAssistantTextLen = 0;
  // Drop the cached streaming verdict so the new page recomputes immediately.
  _streamingCheckedAt = 0;
  // A navigation is a fresh page context: the next call re-runs the cascade
  // even if the previous verdict on this URL was negative.
  _negativeCheckedAt = 0;
}

// ---------------------------------------------------------------------------
// Generic heading container selector (no per-site customization needed)
// ---------------------------------------------------------------------------

var GENERIC_HEADING_CONTAINER = '.markdown-body, .prose, [class*="markdown"], [class*="ds-markdown"], .standard-markdown, .progressive-markdown, message-content';

// ---------------------------------------------------------------------------
// Layer 1: ARIA semantic detection
// ---------------------------------------------------------------------------

/**
 * Check for ARIA semantic signals that indicate a chat interface.
 * Returns a chat container element if found, or null.
 */
function detectByAria(): DetectionResult | null {
  // role="log" is the W3C ARIA23 standard for chat interfaces
  try {
    var logEl = document.querySelector('[role="log"]');
    if (logEl) return { container: logEl as HTMLElement, source: 'aria' };
  } catch (_) {}

  // role="feed" — used by some chatbot platforms for message feeds
  try {
    var feedEl = document.querySelector('[role="feed"]');
    if (feedEl && feedEl.children.length >= 2) {
      return { container: feedEl as HTMLElement, source: 'aria' };
    }
  } catch (_) {}

  // aria-label containing chat/conversation keywords
  try {
    var candidates = document.querySelectorAll('[aria-label]');
    for (var i = 0; i < candidates.length; i++) {
      var label = (candidates[i].getAttribute('aria-label') || '').toLowerCase();
      if ((label.indexOf('chat') >= 0 || label.indexOf('conversation') >= 0 || label.indexOf('message') >= 0)
        && candidates[i].children.length >= 2) {
        return { container: candidates[i] as HTMLElement, source: 'aria' };
      }
    }
  } catch (_) {}

  return null;
}

// ---------------------------------------------------------------------------
// Layer 2: Data attribute detection
// ---------------------------------------------------------------------------

/** Data-attribute selectors that signal chat messages (need >= 1 matching element) */
var DATA_ATTR_SIGNALS = [
  '[data-message-author-role]',
  '[data-testid^="conversation-turn"]',
  '[data-testid^="conversation"]',
  '[data-turn-role]',
  'ms-chat-turn',
  '[data-test-id="user-query"]',
  '[data-test-id="model-response"]',
  'user-query',
  'model-response',
  '[data-testid*="chat-turn"]',
  '[data-testid*="message-turn"]',
  '[data-role="user"]',
  '[data-role="assistant"]',
  '[data-author-role]',
  '[data-chat-role]',
];

/**
 * Check for data attribute signals that indicate chat messages.
 * Returns a result object if found, or null.
 */
function detectByDataAttrs(): DetectionResult | null {
  for (var i = 0; i < DATA_ATTR_SIGNALS.length; i++) {
    var sel = DATA_ATTR_SIGNALS[i];
    try {
      var elements = document.querySelectorAll(sel);
      if (elements.length >= 2) {
        var container = findCommonAncestor(elements[0], elements[Math.min(elements.length - 1, 2)]);
        return { container: container, source: 'data-attr', signalSelector: sel };
      }
    } catch (_) {}
  }
  return null;
}

// ---------------------------------------------------------------------------
// Layer 3: Structural heuristics
// ---------------------------------------------------------------------------

/**
 * Structural heuristic scoring for chat page detection.
 * Checks for: message container, repeated message blocks, input area, send button.
 *
 * Two tiers:
 *   - score >= 3: high confidence (full message content exists)
 *   - score >= 2 with input+send: "chat landing page" (no messages yet, but clearly a chat UI)
 */
function detectByStructure(): DetectionResult | null {
  var hasMessageContainer = false;
  var hasRepeatedBlocks = false;
  var hasInputArea = false;
  var hasSendButton = false;

  // 1. Message container: role="log"/"feed" or class/id containing chat/message/conversation
  try {
    var containerSelectors = [
      '[role="log"]', '[role="feed"]',
      '[class*="chat"]', '[class*="message-list"]', '[class*="conversation"]',
      '[class*="virtual-list"]',
      '[id*="chat"]', '[id*="message"]', '[id*="conversation"]',
    ];
    for (var i = 0; i < containerSelectors.length; i++) {
      var el = document.querySelector(containerSelectors[i]);
      if (el && el.children.length >= 2) {
        hasMessageContainer = true;
        break;
      }
    }
  } catch (_) {}

  // 2. Repeated message-like blocks (>= 3 similar siblings)
  try {
    var blockSelectors = [
      '[data-message-author-role]',
      '[data-turn-role]',
      '[role="article"]',
      '[class*="message-content"]',
      '[class*="chat-message"]',
      '[class*="ds-markdown"]',
      '.ds-markdown',
      'article',
    ];
    for (var j = 0; j < blockSelectors.length; j++) {
      var blocks = document.querySelectorAll(blockSelectors[j]);
      if (blocks.length >= 3) {
        hasRepeatedBlocks = true;
        break;
      }
    }
  } catch (_) {}

  // 3. Input area: textarea, contenteditable, or text input with chat signals
  try {
    var textareas = document.querySelectorAll('textarea');
    var contentEditables = document.querySelectorAll('[contenteditable="true"], [contenteditable="plaintext-only"]');
    var chatInputs = document.querySelectorAll('input[type="text"]') as NodeListOf<HTMLInputElement>;
    hasInputArea = textareas.length > 0 || contentEditables.length > 0
      || (chatInputs.length > 0 && hasChatSignalsNearby(chatInputs));
  } catch (_) {}

  // 4. Send button: aria-label, data-testid, or class containing "send"
  try {
    var sendButtons = document.querySelectorAll(
      'button[aria-label*="Send" i], button[aria-label*="send" i], ' +
      '[data-testid*="send" i], [class*="send-button"], ' +
      'button[type="submit"]'
    );
    // Any match counts — including every `button[type="submit"]`, so an
    // ordinary comment form qualifies. The score alone never makes a page a
    // chat: the selector discovery that follows has to find attributes that
    // separate the two sides of a conversation.
    if (sendButtons.length > 0) {
      hasSendButton = true;
    }
  } catch (_) {}

  var score = (hasMessageContainer ? 1 : 0)
    + (hasRepeatedBlocks ? 1 : 0)
    + (hasInputArea ? 1 : 0)
    + (hasSendButton ? 1 : 0);

  // High confidence: full message content exists
  if (score >= 3) {
    return { container: null, source: 'structural' };
  }

  // Chat landing page: has input + send but no messages yet
  if (score >= 2 && hasInputArea && hasSendButton) {
    return { container: null, source: 'structural-landing' };
  }

  return null;
}

/**
 * Check if any of the text input elements has chat-related signals nearby.
 */
function hasChatSignalsNearby(inputs: NodeListOf<HTMLInputElement>) {
  for (var i = 0; i < inputs.length; i++) {
    var el = inputs[i];
    try {
      var placeholder = (el.getAttribute('placeholder') || '').toLowerCase();
      if (placeholder.indexOf('message') >= 0 || placeholder.indexOf('ask') >= 0
        || placeholder.indexOf('chat') >= 0 || placeholder.indexOf('type') >= 0
        || placeholder.indexOf('prompt') >= 0) {
        return true;
      }
    } catch (_) {}
    try {
      var ariaLabel = (el.getAttribute('aria-label') || '').toLowerCase();
      if (ariaLabel.indexOf('message') >= 0 || ariaLabel.indexOf('chat') >= 0
        || ariaLabel.indexOf('prompt') >= 0) {
        return true;
      }
    } catch (_) {}
    try {
      var parent = el.parentElement;
      for (var depth = 0; depth < 3 && parent; depth++) {
        var parentClass = (parent.getAttribute('class') || '').toLowerCase();
        if (parentClass.indexOf('chat') >= 0 || parentClass.indexOf('input') >= 0
          || parentClass.indexOf('prompt') >= 0) {
          return true;
        }
        parent = parent.parentElement;
      }
    } catch (_) {}
  }
  return false;
}

// ---------------------------------------------------------------------------
// Selector discovery
// ---------------------------------------------------------------------------

/**
 * Strategy A: Explicit role attributes.
 * Checks multiple attribute patterns for user/assistant role identification.
 */
function discoverByExplicitRole(): SelectorResult | null {
  // data-message-author-role="user" / "assistant" (ChatGPT, and others)
  try {
    var userEls = document.querySelectorAll('[data-message-author-role="user"]');
    var assistantEls = document.querySelectorAll('[data-message-author-role="assistant"]');
    if (userEls.length >= 1 && assistantEls.length >= 1) {
      return {
        userSelector: '[data-message-author-role="user"]',
        assistantSelector: '[data-message-author-role="assistant"]',
        sentinelSelector: '[data-message-author-role]',
        source: 'explicit-role',
      };
    }
  } catch (_) {}

  // data-turn-role="user" / "model" (Gemini)
  try {
    var turnUser = document.querySelectorAll('[data-turn-role="user"]');
    var turnModel = document.querySelectorAll('[data-turn-role="model"]');
    if (turnUser.length >= 1 && turnModel.length >= 1) {
      return {
        userSelector: '[data-turn-role="user"]',
        assistantSelector: '[data-turn-role="model"]',
        sentinelSelector: '[data-turn-role]',
        source: 'explicit-role',
      };
    }
  } catch (_) {}

  // data-role="user" / "assistant" (some frameworks)
  try {
    var roleUser = document.querySelectorAll('[data-role="user"]');
    var roleAssistant = document.querySelectorAll('[data-role="assistant"]');
    if (roleUser.length >= 1 && roleAssistant.length >= 1) {
      return {
        userSelector: '[data-role="user"]',
        assistantSelector: '[data-role="assistant"]',
        sentinelSelector: '[data-role]',
        source: 'explicit-role',
      };
    }
  } catch (_) {}

  // data-author-role (alternative attribute name)
  try {
    var authorUser = document.querySelectorAll('[data-author-role="user"]');
    var authorAssistant = document.querySelectorAll('[data-author-role="assistant"]');
    if (authorUser.length >= 1 && authorAssistant.length >= 1) {
      return {
        userSelector: '[data-author-role="user"]',
        assistantSelector: '[data-author-role="assistant"]',
        sentinelSelector: '[data-author-role]',
        source: 'explicit-role',
      };
    }
  } catch (_) {}

  return null;
}

/**
 * Strategy B: testid pattern matching.
 * Look for data-testid containing "user"/"human" and "assistant"/"model".
 */
function discoverByTestId(): SelectorResult | null {
  var userPatterns = [
    '[data-testid*="user-message"]',
    '[data-testid*="human-message"]',
    '[data-testid*="conversation-turn-user"]',
    '[data-test-id="user-query"]',
  ];
  var assistantPatterns = [
    '[data-testid*="assistant-message"]',
    '[data-testid*="model-message"]',
    '[data-testid*="conversation-turn-assistant"]',
    '[data-test-id="model-response"]',
  ];

  var userSel: string | null = null;
  var assistantSel: string | null = null;

  for (var i = 0; i < userPatterns.length && !userSel; i++) {
    try {
      if (document.querySelector(userPatterns[i])) {
        userSel = userPatterns[i];
      }
    } catch (_) {}
  }

  for (var j = 0; j < assistantPatterns.length && !assistantSel; j++) {
    try {
      if (document.querySelector(assistantPatterns[j])) {
        assistantSel = assistantPatterns[j];
      }
    } catch (_) {}
  }

  if (userSel && assistantSel) {
    return {
      userSelector: userSel,
      assistantSelector: assistantSel,
      sentinelSelector: userSel + ', ' + assistantSel,
      source: 'testid',
    };
  }

  return null;
}

/**
 * Strategy C: Class name pattern matching.
 * Look for classes containing user/assistant role patterns.
 */
function discoverByClassPattern(): SelectorResult | null {
  var userPatterns = [
    '[class*="user-message"]',
    '[class*="human-message"]',
    '[class*="message-user"]',
    '[class*="chat-user"]',
    '[class*="msg-user"]',
    '.message-user',
  ];
  var assistantPatterns = [
    '[class*="assistant-message"]',
    '[class*="model-message"]',
    '[class*="message-assistant"]',
    '[class*="chat-assistant"]',
    '[class*="chat-bot"]',
    '[class*="msg-assistant"]',
    '.message-assistant',
  ];

  var userSel: string | null = null;
  var assistantSel: string | null = null;

  for (var i = 0; i < userPatterns.length && !userSel; i++) {
    try {
      if (document.querySelector(userPatterns[i])) {
        userSel = userPatterns[i];
      }
    } catch (_) {}
  }

  for (var j = 0; j < assistantPatterns.length && !assistantSel; j++) {
    try {
      if (document.querySelector(assistantPatterns[j])) {
        assistantSel = assistantPatterns[j];
      }
    } catch (_) {}
  }

  if (userSel && assistantSel) {
    return {
      userSelector: userSel,
      assistantSelector: assistantSel,
      sentinelSelector: userSel + ', ' + assistantSel,
      source: 'class-pattern',
    };
  }

  return null;
}

/**
 * Strategy F: ARIA log child analysis.
 * For [role="log"] containers, analyze direct children for role indicators.
 */
function discoverByAriaLogAnalysis(): SelectorResult | null {
  var logEl: Element | null = null;
  try { logEl = document.querySelector('[role="log"]'); } catch (_) {}
  if (!logEl || !logEl.children || logEl.children.length < 2) return null;

  var children: Element[] = Array.prototype.slice.call(logEl.children);

  // Try to classify children by data attributes
  var userGroup: Element[] = [];
  var assistantGroup: Element[] = [];

  for (var i = 0; i < children.length; i++) {
    var child = children[i];
    var classified = false;

    // Check data-message-author-role
    try {
      var role = child.getAttribute('data-message-author-role');
      if (role === 'user' || role === 'human') { userGroup.push(child); classified = true; }
      else if (role === 'assistant' || role === 'model' || role === 'bot') { assistantGroup.push(child); classified = true; }
    } catch (_) {}

    if (classified) continue;

    // Check data-testid
    try {
      var testId = (child.getAttribute('data-testid') || '').toLowerCase();
      if (testId.indexOf('user') >= 0 || testId.indexOf('human') >= 0) {
        userGroup.push(child); classified = true;
      } else if (testId.indexOf('assistant') >= 0 || testId.indexOf('model') >= 0 || testId.indexOf('bot') >= 0) {
        assistantGroup.push(child); classified = true;
      }
    } catch (_) {}

    if (classified) continue;

    // Check data-role
    try {
      var dataRole = (child.getAttribute('data-role') || '').toLowerCase();
      if (dataRole === 'user' || dataRole === 'human') { userGroup.push(child); classified = true; }
      else if (dataRole === 'assistant' || dataRole === 'model' || dataRole === 'bot') { assistantGroup.push(child); classified = true; }
    } catch (_) {}

    if (classified) continue;

    // Check class names
    try {
      var cls = (child.getAttribute('class') || '').toLowerCase();
      if (cls.indexOf('user') >= 0 || cls.indexOf('human') >= 0) {
        userGroup.push(child); classified = true;
      } else if (cls.indexOf('assistant') >= 0 || cls.indexOf('model') >= 0 || cls.indexOf('bot') >= 0) {
        assistantGroup.push(child); classified = true;
      }
    } catch (_) {}
  }

  if (userGroup.length >= 1 && assistantGroup.length >= 1) {
    var userSel = deriveSelectorFromElements(userGroup, 'user');
    var assistantSel = deriveSelectorFromElements(assistantGroup, 'assistant');

    if (userSel && assistantSel) {
      return {
        userSelector: userSel,
        assistantSelector: assistantSel,
        sentinelSelector: userSel + ', ' + assistantSel,
        source: 'aria-log',
      };
    }
  }

  return null;
}

/**
 * Derive a CSS selector from a group of elements.
 * Tries to find a common attribute pattern.
 */
function deriveSelectorFromElements(elements: Element[], roleHint: string): string | null {
  if (!elements || elements.length === 0) return null;

  var first = elements[0];

  // Try data-message-author-role
  try {
    var role = first.getAttribute('data-message-author-role');
    if (role) return '[data-message-author-role="' + role + '"]';
  } catch (_) {}

  // Try data-testid
  try {
    var testId = first.getAttribute('data-testid');
    if (testId) {
      var allMatch = true;
      for (var t = 1; t < elements.length; t++) {
        if (elements[t].getAttribute('data-testid') !== testId) { allMatch = false; break; }
      }
      if (allMatch) return '[data-testid="' + testId + '"]';
      // Partial match: use substring selector
      if (testId.length > 3) return '[data-testid*="' + testId + '"]';
    }
  } catch (_) {}

  // Try data-turn-role
  try {
    var turnRole = first.getAttribute('data-turn-role');
    if (turnRole) return '[data-turn-role="' + turnRole + '"]';
  } catch (_) {}

  // Try data-role
  try {
    var dataRole = first.getAttribute('data-role');
    if (dataRole) return '[data-role="' + dataRole + '"]';
  } catch (_) {}

  // Fallback: class-based pattern with role hint
  try {
    var cls = first.getAttribute('class') || '';
    var clsParts = cls.split(/\s+/);
    for (var i = 0; i < clsParts.length; i++) {
      if (clsParts[i] && clsParts[i].indexOf(roleHint) >= 0) {
        return '[class*="' + clsParts[i] + '"]';
      }
    }
  } catch (_) {}

  return null;
}

/**
 * True when `selector` really SELECTS one side of a conversation: at least two
 * members of its own `group` (a conversation has several turns per side) and
 * none of the `other` group.
 *
 * Comparing selector strings is not enough. `deriveSelectorFromElements` falls
 * back to a substring testid selector, so a list whose entries carry unique
 * test ids produced the distinct strings `[data-testid*="card-1"]` and
 * `[data-testid*="card-2"]` — each selecting a single entry — and was taken
 * for a chat.
 */
function selectsItsSide(selector: string, group: Element[], other: Element[]): boolean {
  var matched: NodeListOf<Element> | null = null;
  try { matched = document.querySelectorAll(selector); } catch (_) { return false; }
  if (!matched || matched.length < 2) return false;
  var own = 0;
  for (var i = 0; i < matched.length; i++) {
    if (other.indexOf(matched[i]) >= 0) return false;
    if (group.indexOf(matched[i]) >= 0) own++;
  }
  return own >= 2;
}

/**
 * Strategy G: Alternating pattern detection.
 * Zero-shot detection for unknown chat platforms that use no distinguishing
 * data attributes or ARIA roles. Detects the universal chat pattern of
 * alternating short (user) and long (assistant) messages, then derives the two
 * selectors from the groups' attributes. Attributes only — never position.
 */
function discoverByAlternation(): SelectorResult | null {
  // Find a likely chat container: [role="log"], [role="feed"], or main
  var container: Element | null = null;
  try { container = document.querySelector('[role="log"]'); } catch (_) {}
  if (!container) {
    try { container = document.querySelector('[role="feed"]'); } catch (_) {}
  }
  if (!container) {
    try { container = document.querySelector('main'); } catch (_) {}
  }
  if (!container) return null;

  // Get direct children that are visible and have text
  var children: Element[] = [];
  try {
    var allChildren = container.children;
    for (var i = 0; i < allChildren.length; i++) {
      var child = allChildren[i];
      if (!child.isConnected) continue;
      // Must have text content
      var text = (child.textContent || '').trim();
      if (text.length < 5) continue;
      // Quick visibility check
      var childEl = child as HTMLElement;
      if (childEl.offsetWidth === 0 || childEl.offsetHeight === 0) continue;
      children.push(child);
    }
  } catch (_) { return null; }

  if (children.length < 4) return null; // Need at least 2 pairs

  // Compute text lengths and find median
  var textLengths: number[] = [];
  for (var j = 0; j < children.length; j++) {
    textLengths.push((children[j].textContent || '').trim().length);
  }
  var sorted = textLengths.slice().sort(function(a, b) { return a - b; });
  var median = sorted[Math.floor(sorted.length / 2)];

  if (median < 10) return null; // All text too short — not a chat page

  // Classify: below median → user-like, above → assistant-like
  var userGroup: Element[] = [];
  var assistantGroup: Element[] = [];

  for (var k = 0; k < children.length; k++) {
    if (textLengths[k] <= median) {
      userGroup.push(children[k]);
    } else {
      assistantGroup.push(children[k]);
    }
  }

  if (userGroup.length < 2 || assistantGroup.length < 2) return null;

  // Verify alternating pattern: at least 2 alternations between user/assistant
  var alternations = 0;
  var lastWasUser: boolean | null = null;
  for (var m = 0; m < children.length; m++) {
    var isUser = textLengths[m] <= median;
    if (lastWasUser !== null && lastWasUser !== isUser) {
      alternations++;
    }
    lastWasUser = isUser;
  }

  if (alternations < 2) return null; // Not enough alternation — probably not a chat

  // The alternating lengths only locate the two groups; the selectors still
  // have to come from their attributes, and each has to really SELECT its own
  // side (see selectsItsSide). One selector for both groups — or a "selector"
  // that picks a single entry — is not two sides of a conversation.
  var userSel = deriveSelectorFromElements(userGroup, 'user');
  var assistantSel = deriveSelectorFromElements(assistantGroup, 'assistant');

  if (userSel && assistantSel
      && selectsItsSide(userSel, userGroup, assistantGroup)
      && selectsItsSide(assistantSel, assistantGroup, userGroup)) {
    return {
      userSelector: userSel,
      assistantSelector: assistantSel,
      sentinelSelector: userSel + ', ' + assistantSel,
      source: 'alternation',
    };
  }

  // Deliberately NO positional fallback. ":nth-child(odd) is the user,
  // :nth-child(even) is the assistant" fits every list whose entries alternate
  // in length — a blog index with a comment form reached exactly the 0.7
  // confidence threshold and lost its real TOC. Position is not evidence.
  return null;
}

/**
 * Run selector discovery cascade.
 * Returns { userSelector, assistantSelector, sentinelSelector } or null.
 */
function discoverSelectors(): SelectorResult | null {
  var result: SelectorResult | null;

  result = discoverByExplicitRole();
  if (result) return result;

  result = discoverByTestId();
  if (result) return result;

  // Distinctive per-site DOM signatures live alongside the adapter table.
  result = detectKnownSignatures();
  if (result) return result;

  result = discoverByClassPattern();
  if (result) return result;

  result = discoverByAriaLogAnalysis();
  if (result) return result;

  // Strategy G: Alternating pattern detection (zero-shot for unknown platforms)
  result = discoverByAlternation();
  if (result) return result;

  return null;
}

// ---------------------------------------------------------------------------
// Per-site adapter fallback (data lives in chatbot-adapters.ts)
// ---------------------------------------------------------------------------

/**
 * Match the current hostname against the adapter table and validate the
 * selectors on the live page. Only used when auto-detection fails or returns
 * incomplete selectors.
 */
function tryHintFallback(needsUserSelectorOnly: boolean): SelectorResult | null {
  var hostname = '';
  try { hostname = location.hostname; } catch (_) { return null; }

  try {
    var hint = findChatbotAdapter(hostname);
    if (!hint) return null;

    // Custom detect() first, when the adapter has one (several DOM generations)
    if (typeof hint.detect === 'function') {
      var adapterResult = hint.detect();
      if (adapterResult) {
        return {
          userSelector: adapterResult.userSelector,
          assistantSelector: adapterResult.assistantSelector,
          sentinelSelector: adapterResult.sentinelSelector,
          source: adapterResult.source || 'hint-adapter',
        };
      }
    }

    // Validate: at least one user message must exist on the page
    if (!document.querySelector(hint.userSelector)) return null;

    // Diagnostic (full validation only): the sentinel must also match
    if (!needsUserSelectorOnly) {
      try {
        if (document.querySelectorAll(hint.sentinelSelector).length === 0) {
          // A real warning, not gated debug: a hostname match with a dead
          // sentinel means the site's DOM changed and the TOC may be silently
          // broken — exactly the signal needed when a user reports a regression.
          console.warn('[toc] chatbot hint matched but sentinel found 0 elements — selectors may be stale:', hint.sentinelSelector);
        }
      } catch (_) {}
    }
    return {
      userSelector: hint.userSelector,
      assistantSelector: hint.assistantSelector,
      sentinelSelector: hint.sentinelSelector,
      source: 'hint',
    };
  } catch (_) {}

  return null;
}

// ---------------------------------------------------------------------------
// Utility: find common ancestor of two elements
// ---------------------------------------------------------------------------

function findCommonAncestor(a: Element, b: Element): HTMLElement | null {
  if (!a || !b) return null;
  try {
    var ancestors = new Set<Element>();
    var walk: Element | null = a;
    while (walk) {
      ancestors.add(walk);
      walk = walk.parentElement;
    }
    walk = b;
    while (walk) {
      if (ancestors.has(walk)) return walk as HTMLElement;
      walk = walk.parentElement;
    }
  } catch (_) {}
  return document.body;
}

// ---------------------------------------------------------------------------
// Core detection pipeline
// ---------------------------------------------------------------------------

/**
 * Detect chat page and discover selectors.
 * Returns a profile object or null.
 * Uses URL-based cache.
 */
function detectChatPage(): ChatbotProfile | null {
  // Check cache
  var currentUrl = '';
  try { currentUrl = location.href; } catch (_) {}

  if (_cachedUrl === currentUrl) {
    if (_cachedProfile) {
      // Positive cache: validate the root element is still in the DOM.
      if (!_cachedProfile._rootEl || _cachedProfile._rootEl.isConnected) {
        return _cachedProfile;
      }
      // Stale positive (root detached) — clear and re-detect below.
      _cachedProfile = null;
    } else if (Date.now() - _negativeCheckedAt < NEGATIVE_CACHE_TTL_MS) {
      // Negative cache: a prior call already determined this URL is NOT a
      // chatbot page. Skip the ARIA/data/structure DOM cascade on every
      // subsequent rebuild — the first build already ran it. Without this,
      // non-chatbot pages re-ran the full detection cascade on every rebuild.
      // invalidateChatbotCache() clears this on navigation — and it expires on
      // its own after NEGATIVE_CACHE_TTL_MS, because the DOM may have become a
      // chat since without any URL change.
      return null;
    }
  }

  // --- Page detection cascade ---

  var detectionResult: DetectionResult | null = null;
  var confidence = 0;

  // Layer 1: ARIA semantic signals (highest confidence)
  try { detectionResult = detectByAria(); } catch (_) {}
  if (detectionResult) confidence = 0.9;

  // Layer 2: Data attribute signals
  if (!detectionResult) {
    try { detectionResult = detectByDataAttrs(); } catch (_) {}
    if (detectionResult) confidence = 0.8;
  }

  // Layer 3: Structural heuristics (lowest confidence — many false positives)
  if (!detectionResult) {
    try { detectionResult = detectByStructure(); } catch (_) {}
    if (detectionResult) confidence = 0.6;
  }

  // --- Selector discovery ---

  var selectors: SelectorResult | null = null;

  if (detectionResult) {
    // Auto-detection confirmed chat page; discover selectors
    selectors = discoverSelectors();

    // If discovery returned incomplete selectors (e.g., DeepSeek heuristic found
    // assistant via .ds-markdown but couldn't find user), try hint for the missing part
    if (selectors && selectors._needsUserSelectorHint) {
      var hintResult: SelectorResult | null = null;
      try { hintResult = tryHintFallback(true); } catch (_) {}
      if (hintResult && hintResult.userSelector) {
        selectors.userSelector = hintResult.userSelector;
        selectors.sentinelSelector = selectors.sentinelSelector + ', ' + hintResult.sentinelSelector;
        selectors._needsUserSelectorHint = false;
      } else {
        // Hint also failed — can't build TOC without user selector
        selectors = null;
      }
    }
  }

  // --- Hint fallback (when auto-detection found selectors or failed entirely) ---
  if (!selectors) {
    try { selectors = tryHintFallback(false); } catch (_) {}
    if (selectors) confidence = 0.7; // Hint table confidence
  }

  if (!selectors) {
    // Cache the negative result so rebuilds on this URL skip the cascade
    // (for NEGATIVE_CACHE_TTL_MS — see the cache block above).
    _cachedProfile = null;
    _cachedUrl = currentUrl;
    _negativeCheckedAt = Date.now();
    return null;
  }

  // Apply confidence bonuses
  if (selectors.source && selectors.source !== 'hint') confidence += 0.10; // Discovery succeeded

  // Message count bonus: ≥4 messages is a strong signal
  try {
    var userCount = document.querySelectorAll(selectors.userSelector).length;
    if (userCount >= 4) confidence += 0.05;
  } catch (_) {}

  // Cap confidence at 1.0
  confidence = Math.min(confidence, 1.0);

  // Build and cache profile
  var profile: ChatbotProfile = {
    userSelector: selectors.userSelector,
    assistantSelector: selectors.assistantSelector,
    headingContainer: GENERIC_HEADING_CONTAINER,
    sentinelSelector: selectors.sentinelSelector,
    source: selectors.source || (detectionResult ? detectionResult.source : 'hint'),
    _rootEl: (detectionResult && detectionResult.container) || null,
    confidence: confidence,
  };

  _cachedProfile = profile;
  _cachedUrl = currentUrl;

  return profile;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * If the current page is detected as a chatbot page (via DOM analysis),
 * build conversation-aware TOC items.
 * Returns null for non-chatbot pages (fall through to standard heading detection).
 */
export function tryBuildChatbotTocItems(opts?: { maxTurns?: number }) {
  var profile = detectChatPage();
  if (!profile) return null;
  // Same conversation state as the last build → reuse its items. toc-app's
  // isTocContentIdentical check then skips the whole rebuild pipeline.
  var maxTurnsKey = opts && Number.isFinite(opts.maxTurns) ? String(opts.maxTurns) : '';
  var sig = computeBuildSignature(profile) + '|' + maxTurnsKey;
  if (_lastBuildResult && sig === _lastBuildSig && cachedResultUsable(_lastBuildResult)) {
    return _lastBuildResult;
  }
  var built = buildChatbotTocItems(profile, opts);
  if (!built) return null;
  _lastBuildSig = sig;
  _lastBuildResult = built;
  return built;
}

/**
 * Check if the current page is detected as a chatbot page.
 * Test-only convenience wrapper — used by VM-based tests via __exports.
 */
export function isChatbotPage() {
  return detectChatPage() !== null;
}

/**
 * Get the sentinel selector for the detected chatbot page.
 * Returns a CSS selector that matches chat message elements, used to
 * ensure the DOM watcher triggers rebuilds for non-heading mutations.
 */
export function getChatbotSentinelSelector() {
  var profile = detectChatPage();
  return profile ? profile.sentinelSelector : null;
}

/**
 * Get the confidence score for chatbot detection.
 * Returns 0 for non-chatbot pages, 0.6–1.0 for detected chatbot pages.
 * Scores below 0.7 may indicate embedded chat widgets rather than full chat pages.
 */
export function getChatbotConfidence() {
  var profile = detectChatPage();
  return profile ? profile.confidence : 0;
}

/**
 * Detect whether a chatbot response is currently being streamed/generated.
 * Used by the rebuild scheduler to increase debounce during streaming.
 */
function computeStreaming(profile: ChatbotProfile): boolean {
  // Check 1: Look for a stop-generating button (universal signal)
  for (var i = 0; i < STOP_BUTTON_SELECTORS.length; i++) {
    try {
      var stopBtn = document.querySelector(STOP_BUTTON_SELECTORS[i]);
      if (stopBtn && (stopBtn as HTMLElement).offsetParent !== null) return true;
    } catch (_) {}
  }

  // Check 2: Track if the last assistant element's text is growing
  try {
    var assistants = document.querySelectorAll(profile.assistantSelector);
    if (assistants.length > 0) {
      var lastAssistant = assistants[assistants.length - 1];
      var currentLen = (lastAssistant.textContent || '').length;
      if (_lastAssistantTextLen > 0 && currentLen > _lastAssistantTextLen + 20) {
        // Text grew significantly since last check — streaming in progress
        _lastAssistantTextLen = currentLen;
        return true;
      }
      _lastAssistantTextLen = currentLen;
    }
  } catch (_) {}

  return false;
}

/**
 * Detect whether a chatbot response is currently being streamed/generated.
 * Used by the rebuild scheduler to increase debounce during streaming.
 * Time-gated: the underlying DOM probe runs at most every STREAMING_CHECK_TTL_MS.
 */
export function isStreaming(): boolean {
  var now = Date.now();
  if (now - _streamingCheckedAt < STREAMING_CHECK_TTL_MS) return _streamingResult;
  var profile = detectChatPage();
  var result = profile ? computeStreaming(profile) : false;
  _streamingResult = result;
  _streamingCheckedAt = now;
  return result;
}

/**
 * Get a CSS selector for the detected chatbot container.
 * Returns null if not a chatbot page or no container found.
 * Used to scope MutationObserver to only watch chat-related DOM changes.
 */
export function getChatbotContainerSelector(): string | null {
  var profile = detectChatPage();
  if (!profile) return null;

  // If we have a root element, try to derive a selector for it
  if (profile._rootEl) {
    var el = profile._rootEl;

    // Try ID
    try {
      if (el.id) return '#' + CSS.escape(el.id);
    } catch (_) {}

    // Try role attribute
    try {
      var role = el.getAttribute('role');
      if (role === 'log' || role === 'feed') return '[role="' + role + '"]';
    } catch (_) {}

    // Try tag name if it's specific enough (main, article)
    var tag = (el.tagName || '').toLowerCase();
    if (tag === 'main') return 'main';

    // Try finding the container via sentinel: get common ancestor of sentinel elements
    try {
      var sentinelEls = document.querySelectorAll(profile.sentinelSelector);
      if (sentinelEls.length >= 2) {
        // The sentinel elements' common ancestor is the container
        // Walk up from the first sentinel to find an ancestor that contains all sentinels
        var container = findCommonAncestor(sentinelEls[0], sentinelEls[sentinelEls.length - 1]);
        if (container) {
          if (container.id) return '#' + CSS.escape(container.id);
          var cRole = container.getAttribute('role');
          if (cRole) return '[role="' + cRole + '"]';
        }
      }
    } catch (_) {}
  }

  // Fallback: use the sentinel selector's parent scope
  // This is less precise but still helps scope mutations
  return null;
}
