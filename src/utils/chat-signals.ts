'use strict';

/**
 * Lightweight, site-agnostic chat UI signals and streaming detection.
 *
 * Used for two small UX helpers (never for hardcoded site matching):
 *   1. `hasChatUiSignals()` — keeps the empty edge dock reachable and pre-checks
 *      "include H1–H6 sub-headings" when the user opens the picker on a chat page.
 *   2. `isStreaming()` — increases rebuild debounce during active AI streaming
 *      for sites configured with custom selectors / assistantSelector.
 */

export var GENERIC_HEADING_CONTAINER = '.markdown-body, .prose, [class*="markdown"], [class*="ds-markdown"], .standard-markdown, .progressive-markdown, message-content';

var STOP_BUTTON_SELECTORS = [
  'button[aria-label*="Stop" i]',
  '[data-testid*="stop"]',
  '[class*="stop-generating"]',
  'button[aria-label*="stop" i]',
];

var STREAMING_CHECK_TTL_MS = 400;
var _streamingResult = false;
var _streamingCheckedAt = 0;
var _lastAssistantTextLen = 0;

/** Reset cached streaming baseline (called on URL navigation). */
export function resetStreamingState(): void {
  _lastAssistantTextLen = 0;
  _streamingCheckedAt = 0;
  _streamingResult = false;
}

/**
 * Lightweight check for whether the page visually looks like a chat UI
 * (ARIA log/feed, or a composer input + submit/send button).
 */
export function hasChatUiSignals(): boolean {
  try {
    if (document.querySelector('[role="log"], [role="feed"]')) return true;
  } catch (_) {}

  try {
    var hasInput = !!(
      document.querySelector('textarea, [contenteditable="true"], [contenteditable="plaintext-only"]')
    );
    if (!hasInput) return false;
    var hasSend = !!(
      document.querySelector(
        'button[aria-label*="Send" i], button[aria-label*="send" i], ' +
        '[data-testid*="send" i], [class*="send-button"], button[type="submit"]'
      )
    );
    return hasSend;
  } catch (_) {}

  return false;
}

function hasVisibleStopButton(): boolean {
  for (var i = 0; i < STOP_BUTTON_SELECTORS.length; i++) {
    try {
      var stopBtn = document.querySelector(STOP_BUTTON_SELECTORS[i]);
      if (stopBtn && (stopBtn as HTMLElement).offsetParent !== null) return true;
    } catch (_) {}
  }
  return false;
}

function isAssistantTextGrowing(assistantSelector: string): boolean {
  if (!assistantSelector) return false;
  try {
    var assistants = document.querySelectorAll(assistantSelector);
    if (assistants.length > 0) {
      var lastAssistant = assistants[assistants.length - 1];
      var currentLen = (lastAssistant.textContent || '').length;
      if (_lastAssistantTextLen > 0 && currentLen > _lastAssistantTextLen + 20) {
        _lastAssistantTextLen = currentLen;
        return true;
      }
      _lastAssistantTextLen = currentLen;
    }
  } catch (_) {}
  return false;
}

/**
 * Time-gated streaming detector used by rebuild-scheduler to lengthen debounce
 * (400ms -> 1200ms) while an AI reply is streaming on a user-configured site.
 */
export function isStreaming(opts?: { assistantSelector?: string; hasCustomChat?: boolean }): boolean {
  var now = Date.now();
  if (now - _streamingCheckedAt < STREAMING_CHECK_TTL_MS) return _streamingResult;
  var result = false;
  if (opts && opts.assistantSelector) {
    result = hasVisibleStopButton() || isAssistantTextGrowing(opts.assistantSelector);
  } else if (opts && opts.hasCustomChat) {
    result = hasVisibleStopButton();
  }
  _streamingResult = result;
  _streamingCheckedAt = now;
  return result;
}
