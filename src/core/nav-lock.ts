import { debug } from '../utils/core-utils.js';

/**
 * Navigation lock: prevents scroll-tracking interference during user
 * scroll/click navigation. Auto-unlocks after a duration and can notify a
 * listener so a parked rebuild can be retried promptly.
 */

/**
 * Shared lock duration for user-initiated navigation (dock preview click and
 * panel item click must behave identically). The panel additionally unlocks
 * early via its own scroll-stop/unlock timers, so this is the safety cap.
 */
export const NAV_LOCK_MS = 1000;

export interface NavLock {
  lock: (durationMs?: number) => void;
  unlock: () => void;
  isLocked: () => boolean;
  destroy: () => void;
}

export function createNavLock(opts?: { onUnlock?: () => void }): NavLock {
  const onUnlock: (() => void) | null = opts && typeof opts.onUnlock === 'function' ? opts.onUnlock : null;
  let locked = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function notify(): void {
    if (!onUnlock) return;
    try {
      onUnlock();
    } catch (e) {
      debug('[toc] navLock onUnlock failed:', e);
    }
  }

  return {
    lock(durationMs?: number) {
      locked = true;
      if (timer != null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        locked = false;
        notify();
      }, durationMs && durationMs > 0 ? durationMs : 3000);
    },
    unlock() {
      const wasLocked = locked;
      locked = false;
      if (timer != null) {
        clearTimeout(timer);
        timer = null;
      }
      if (wasLocked) notify();
    },
    isLocked() {
      return locked;
    },
    destroy() {
      locked = false;
      if (timer != null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
