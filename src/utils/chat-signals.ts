import { safe } from './core-utils.js';

/**
 * Lightweight, site-agnostic chat UI signals and streaming detection.
 *   1. `hasChatUiSignals()` — keeps the empty edge dock reachable on chat UIs.
 *   2. `isStreaming()` — lengthens rebuild debounce during active AI streaming.
 */

const STOP_BUTTON_SELECTORS = [
  'button[aria-label*="stop" i]',
  '[data-testid*="stop"]',
  '[class*="stop-generating"]',
];

const STREAMING_CHECK_TTL_MS = 400;
let _streamingResult = false;
let _streamingCheckedAt = 0;
let _lastScopeTextLen = 0;

/** Reset cached streaming baseline (called on URL navigation). */
export function resetStreamingState(): void {
  _lastScopeTextLen = 0;
  _streamingCheckedAt = 0;
  _streamingResult = false;
}

/** Lightweight check for whether the page visually looks like a chat UI. */
export function hasChatUiSignals(): boolean {
  if (safe(() => !!document.querySelector('[role="log"], [role="feed"]'), false)) return true;

  return safe(() => {
    const hasInput = !!document.querySelector(
      'textarea, [contenteditable="true"], [contenteditable="plaintext-only"]'
    );
    if (!hasInput) return false;
    return !!document.querySelector(
      'button[aria-label*="send" i], [data-testid*="send" i], [class*="send-button"], button[type="submit"]'
    );
  }, false);
}

function hasVisibleStopButton(): boolean {
  for (const sel of STOP_BUTTON_SELECTORS) {
    const visible = safe(() => {
      const stopBtn = document.querySelector(sel);
      return !!(stopBtn && (stopBtn as HTMLElement).offsetParent !== null);
    }, false);
    if (visible) return true;
  }
  return false;
}

function isScopeTextGrowing(scopeSelector: string): boolean {
  if (!scopeSelector) return false;
  return safe(() => {
    const scopeEl = document.querySelector(scopeSelector);
    if (scopeEl) {
      const currentLen = (scopeEl.textContent || '').length;
      if (_lastScopeTextLen > 0 && currentLen > _lastScopeTextLen + 20) {
        _lastScopeTextLen = currentLen;
        return true;
      }
      _lastScopeTextLen = currentLen;
    }
    return false;
  }, false);
}

/** Time-gated streaming detector used by rebuild-scheduler (400ms -> 1200ms). */
export function isStreaming(opts?: { scopeSelector?: string; hasCustomChat?: boolean }): boolean {
  const now = Date.now();
  if (now - _streamingCheckedAt < STREAMING_CHECK_TTL_MS) return _streamingResult;
  let result = false;
  if (opts?.scopeSelector) {
    result = hasVisibleStopButton() || isScopeTextGrowing(opts.scopeSelector);
  } else if (opts?.hasCustomChat) {
    result = hasVisibleStopButton();
  }
  _streamingResult = result;
  _streamingCheckedAt = now;
  return result;
}
