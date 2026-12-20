'use strict';

/**
 * Lightweight, site-agnostic chat UI signals and streaming detection.
 *
 * Used for two small UX helpers (never for hardcoded site matching):
 *   1. `hasChatUiSignals()` — keeps the empty edge dock reachable on chat UIs
 *      so "Pick element" is always accessible even before the first turn.
 *   2. `isStreaming()` — increases rebuild debounce during active AI streaming
 *      for sites configured with custom selectors / scopeSelector.
 */

var STOP_BUTTON_SELECTORS = [
  'button[aria-label*="Stop" i]',
  '[data-testid*="stop"]',
  '[class*="stop-generating"]',
  'button[aria-label*="stop" i]',
];

var STREAMING_CHECK_TTL_MS = 400;
var _streamingResult = false;
var _streamingCheckedAt = 0;
var _lastScopeTextLen = 0;

/** Reset cached streaming baseline (called on URL navigation). */
export function resetStreamingState(): void {
  _lastScopeTextLen = 0;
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

function isScopeTextGrowing(scopeSelector: string): boolean {
  if (!scopeSelector) return false;
  try {
    var scopeEl = document.querySelector(scopeSelector);
    if (scopeEl) {
      var currentLen = (scopeEl.textContent || '').length;
      if (_lastScopeTextLen > 0 && currentLen > _lastScopeTextLen + 20) {
        _lastScopeTextLen = currentLen;
        return true;
      }
      _lastScopeTextLen = currentLen;
    }
  } catch (_) {}
  return false;
}

/**
 * Time-gated streaming detector used by rebuild-scheduler to lengthen debounce
 * (400ms -> 1200ms) while an AI reply is streaming on a user-configured site.
 */
export function isStreaming(opts?: { scopeSelector?: string; hasCustomChat?: boolean }): boolean {
  var now = Date.now();
  if (now - _streamingCheckedAt < STREAMING_CHECK_TTL_MS) return _streamingResult;
  var result = false;
  if (opts && opts.scopeSelector) {
    result = hasVisibleStopButton() || isScopeTextGrowing(opts.scopeSelector);
  } else if (opts && opts.hasCustomChat) {
    result = hasVisibleStopButton();
  }
  _streamingResult = result;
  _streamingCheckedAt = now;
  return result;
}
