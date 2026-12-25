import { debug, safe } from '../utils/core-utils.js';

interface NavigationEventTarget {
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

function getNavigationApi(): NavigationEventTarget | undefined {
  return (globalThis as { navigation?: NavigationEventTarget }).navigation;
}

/**
 * URL change monitor for Chromium 102+ (Navigation API `navigatesuccess` +
 * visibility-aware 3s polling fallback that also runs `checkAndReconnect`).
 */
export function createUrlMonitor(opts?: { checkAndReconnect?: () => void }) {
  const checkAndReconnect = opts?.checkAndReconnect || null;
  const POLL_INTERVAL_MS = 3000;

  let lastKnownUrl = '';
  let urlChangeTimer: ReturnType<typeof setTimeout> | null = null;
  let navApiListener: (() => void) | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let visibilityHandler: (() => void) | null = null;
  let isContextValid = true;
  let onChangeCallback: ((immediate: boolean) => void) | null = null;

  function onUrlChange() {
    if (!isContextValid) return;
    const currentUrl = location.href;
    if (currentUrl === lastKnownUrl) return;
    lastKnownUrl = currentUrl;
    if (urlChangeTimer) clearTimeout(urlChangeTimer);
    urlChangeTimer = setTimeout(() => {
      urlChangeTimer = null;
      if (!isContextValid) return;
      if (location.href !== lastKnownUrl) {
        lastKnownUrl = location.href;
      }
      // Debounced (non-immediate): lets the SPA swap its DOM before rebuilding.
      onChangeCallback?.(false);
    }, 500);
  }

  function stopPolling() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function startPolling() {
    stopPolling();
    function poll() {
      if (!isContextValid) return;
      if (location.href !== lastKnownUrl) onUrlChange();
      checkAndReconnect?.();
      pollTimer = setTimeout(poll, POLL_INTERVAL_MS);
    }
    pollTimer = setTimeout(poll, POLL_INTERVAL_MS);

    if (!visibilityHandler) {
      visibilityHandler = () => {
        if (document.hidden) stopPolling();
        else startPolling();
      };
    }
    document.addEventListener('visibilitychange', visibilityHandler);
  }

  function teardownUrlHooks() {
    if (navApiListener) {
      safe(() => getNavigationApi()?.removeEventListener?.('navigatesuccess', navApiListener!));
      navApiListener = null;
    }
    if (urlChangeTimer) {
      clearTimeout(urlChangeTimer);
      urlChangeTimer = null;
    }
  }

  function setupUrlHooks() {
    teardownUrlHooks();
    try {
      lastKnownUrl = location.href;
      const navApi = getNavigationApi();
      if (navApi && typeof navApi.addEventListener === 'function') {
        navApiListener = () => {
          try { onUrlChange(); } catch (e) { debug('[toc] onUrlChange failed:', e); }
        };
        navApi.addEventListener('navigatesuccess', navApiListener);
      }
    } catch (e) {
      console.warn('[toc] failed to set up URL change monitoring:', e);
    }
  }

  function start(onChange: (immediate: boolean) => void) {
    stop();
    isContextValid = true;
    onChangeCallback = onChange || null;
    setupUrlHooks();
    startPolling();
  }

  function stop() {
    teardownUrlHooks();
    stopPolling();
    if (visibilityHandler) {
      document.removeEventListener('visibilitychange', visibilityHandler);
      visibilityHandler = null;
    }
    onChangeCallback = null;
  }

  function invalidate() {
    isContextValid = false;
    stop();
  }

  return { start, stop, invalidate };
}
