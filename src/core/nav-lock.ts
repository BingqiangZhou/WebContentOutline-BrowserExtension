import { debug, safe } from '../utils/core-utils.js';

/**
 * Navigation lock: prevents scroll-tracking interference during user
 * scroll/click navigation. Auto-unlocks after `durationMs` (safety cap) or
 * shortly after scrolling settles, then notifies `onUnlock` once so any parked
 * rebuild or active-item recompute runs promptly.
 */

export const NAV_LOCK_MS = 1000;
const SCROLL_STOP_UNLOCK_MS = 350;

export interface NavLock {
  lock: (durationMs?: number) => void;
  unlock: () => void;
  isLocked: () => boolean;
  destroy: () => void;
}

export function createNavLock(opts?: { onUnlock?: () => void }): NavLock {
  const onUnlock = typeof opts?.onUnlock === 'function' ? opts.onUnlock : null;
  let locked = false;
  let capTimer: ReturnType<typeof setTimeout> | null = null;
  let scrollStopTimer: ReturnType<typeof setTimeout> | null = null;
  let listeningScroll = false;

  function clearTimers(): void {
    if (capTimer != null) { clearTimeout(capTimer); capTimer = null; }
    if (scrollStopTimer != null) { clearTimeout(scrollStopTimer); scrollStopTimer = null; }
  }

  function onScroll(): void {
    if (!locked) return;
    if (scrollStopTimer != null) clearTimeout(scrollStopTimer);
    scrollStopTimer = setTimeout(() => {
      scrollStopTimer = null;
      release(true);
    }, SCROLL_STOP_UNLOCK_MS);
  }

  function detachScroll(): void {
    if (!listeningScroll) return;
    listeningScroll = false;
    if (typeof document !== 'undefined') {
      safe(() => document.removeEventListener('scroll', onScroll, { capture: true }));
    }
  }

  function attachScroll(): void {
    if (listeningScroll || typeof document === 'undefined') return;
    listeningScroll = true;
    safe(() => document.addEventListener('scroll', onScroll, { capture: true, passive: true }));
  }

  function release(notifyListener: boolean): void {
    const wasLocked = locked;
    locked = false;
    clearTimers();
    detachScroll();
    if (wasLocked && notifyListener && onUnlock) {
      try {
        onUnlock();
      } catch (e) {
        debug('[toc] navLock onUnlock failed:', e);
      }
    }
  }

  return {
    lock(durationMs?: number) {
      locked = true;
      clearTimers();
      attachScroll();
      capTimer = setTimeout(() => {
        capTimer = null;
        release(true);
      }, durationMs && durationMs > 0 ? durationMs : 3000);
    },
    unlock() {
      release(true);
    },
    isLocked() {
      return locked;
    },
    destroy() {
      release(false);
    },
  };
}
