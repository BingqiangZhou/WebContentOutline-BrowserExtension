import { createDomWatcher } from './dom-watcher.js';
import { createUrlMonitor } from './url-monitor.js';
import { isContextInvalidatedError } from '../utils/core-utils.js';
import { isStreaming, resetStreamingState } from '../utils/chat-signals.js';

const DEBOUNCE_MS = 400;
const STREAMING_DEBOUNCE_MS = 1200;
const MAX_CONSECUTIVE_FAILURES = 5;
const BREAKER_RECOVERY_MS = 30000;
const MAX_REBUILD_WAIT_MS = 3000;

interface SchedulerConfig {
  selectors?: Array<{ type: string; expr: string }>;
  scopeSelector?: string;
}

function getDebounceMs(cfg?: SchedulerConfig | null): number {
  const hasCustom = !!(cfg && ((Array.isArray(cfg.selectors) && cfg.selectors.length > 0) || cfg.scopeSelector));
  const customOpts = hasCustom ? { scopeSelector: cfg?.scopeSelector || undefined, hasCustomChat: true } : undefined;
  return isStreaming(customOpts) ? STREAMING_DEBOUNCE_MS : DEBOUNCE_MS;
}

/**
 * Coordinates DOM watching, URL monitoring, debouncing (+ pinned max-wait),
 * nav-lock deferral, in-flight queueing, and a self-recovering circuit breaker.
 */
export function createRebuildScheduler(
  onRebuild: () => Promise<'ok' | 'fail' | 'halt' | boolean | void>,
  opts?: {
    onConfigDirty?: () => void;
    navLock?: { isLocked: () => boolean };
    isRebuildInFlight?: () => boolean;
  }
) {
  const onConfigDirty = opts?.onConfigDirty || null;
  const navLock = opts?.navLock;
  const isRebuildInFlight = opts?.isRebuildInFlight || null;

  let isExtensionContextValid = true;
  let hasPendingRebuild = false;
  let rebuildInFlight: Promise<boolean | void> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  let consecutiveFailures = 0;
  let lastTripAt = 0;
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  let visibilityHandler: (() => void) | null = null;
  let queuedDuringFlight = false;
  let domWatcher: ReturnType<typeof createDomWatcher> | null = null;
  let urlMonitor: ReturnType<typeof createUrlMonitor> | null = null;
  let activeCfg: SchedulerConfig | null = null;

  function isBreakerTripped(): boolean {
    if (consecutiveFailures < MAX_CONSECUTIVE_FAILURES) return false;
    return Date.now() - lastTripAt < BREAKER_RECOVERY_MS;
  }

  function clearRecoveryTimer(): void {
    if (recoveryTimer) { clearTimeout(recoveryTimer); recoveryTimer = null; }
  }

  function armRecoveryProbeIfTripped(): void {
    if (consecutiveFailures < MAX_CONSECUTIVE_FAILURES || recoveryTimer) return;
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      if (consecutiveFailures < MAX_CONSECUTIVE_FAILURES) return;
      hasPendingRebuild = true;
      void attemptRebuild();
    }, BREAKER_RECOVERY_MS);
  }

  function noteFailure(): void {
    consecutiveFailures++;
    lastTripAt = Date.now();
    armRecoveryProbeIfTripped();
  }

  function clearScheduledTimers(): void {
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    if (maxWaitTimer) { clearTimeout(maxWaitTimer); maxWaitTimer = null; }
  }

  async function safeRebuild(): Promise<boolean> {
    if (!isExtensionContextValid || isBreakerTripped()) return false;
    let result: unknown;
    try {
      result = await onRebuild();
    } catch (e) {
      if (isContextInvalidatedError(e)) {
        isExtensionContextValid = false;
        hasPendingRebuild = false;
        consecutiveFailures = 0;
        lastTripAt = 0;
        clearRecoveryTimer();
        clearScheduledTimers();
        domWatcher?.invalidate();
        urlMonitor?.invalidate();
        return false;
      }
      console.warn('[toc] rebuild failed:', e);
      noteFailure();
      return false;
    }
    if (result === 'fail') {
      noteFailure();
      return false;
    }
    consecutiveFailures = 0;
    clearRecoveryTimer();
    return true;
  }

  function flushQueuedRebuild(lastOk: boolean): void {
    if (!queuedDuringFlight) return;
    queuedDuringFlight = false;
    if (!lastOk || !isExtensionContextValid) return;
    if (document.hidden) return;
    if (navLock?.isLocked()) return;
    if (!hasPendingRebuild) return;
    void attemptRebuild();
  }

  async function attemptRebuild(): Promise<boolean | void> {
    if (!isExtensionContextValid) return false;
    if (rebuildInFlight) {
      hasPendingRebuild = true;
      queuedDuringFlight = true;
      return rebuildInFlight;
    }
    if (navLock?.isLocked()) {
      hasPendingRebuild = true;
      return false;
    }
    if (!hasPendingRebuild) return true;
    if (isRebuildInFlight?.()) {
      hasPendingRebuild = true;
      queuedDuringFlight = true;
      return false;
    }

    hasPendingRebuild = false;
    rebuildInFlight = (async (): Promise<boolean> => {
      try {
        const ok = await safeRebuild();
        rebuildInFlight = null;
        if (!ok && isExtensionContextValid) hasPendingRebuild = true;
        flushQueuedRebuild(ok);
        return ok;
      } catch {
        rebuildInFlight = null;
        queuedDuringFlight = false;
        return false;
      }
    })();

    return rebuildInFlight;
  }

  function runScheduledRebuild(): void {
    clearScheduledTimers();
    hasPendingRebuild = true;
    void attemptRebuild();
  }

  function scheduleRebuild(immediate?: boolean): void {
    if (!isExtensionContextValid || isBreakerTripped()) return;
    if (document.hidden) { hasPendingRebuild = true; return; }
    if (immediate) {
      runScheduledRebuild();
      return;
    }
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      runScheduledRebuild();
    }, getDebounceMs(activeCfg));

    if (!maxWaitTimer) {
      maxWaitTimer = setTimeout(() => {
        maxWaitTimer = null;
        runScheduledRebuild();
      }, MAX_REBUILD_WAIT_MS);
    }
  }

  function onUrlChange(immediate: boolean): void {
    onConfigDirty?.();
    resetStreamingState();
    consecutiveFailures = 0;
    lastTripAt = 0;
    clearRecoveryTimer();
    scheduleRebuild(immediate);
  }

  function start(cfg: SchedulerConfig) {
    handle.disconnect();
    activeCfg = cfg;
    hasPendingRebuild = false;
    isExtensionContextValid = true;
    consecutiveFailures = 0;
    lastTripAt = 0;
    clearRecoveryTimer();

    domWatcher = createDomWatcher(() => scheduleRebuild(false), {
      getSelectors: () => (Array.isArray(cfg.selectors) ? cfg.selectors : []),
      getScopeSelector: () => cfg.scopeSelector,
    });
    domWatcher.start();

    const capturedDomWatcher = domWatcher;
    urlMonitor = createUrlMonitor({
      checkAndReconnect: () => capturedDomWatcher.checkAndReconnect(),
    });
    urlMonitor.start(onUrlChange);

    if (!visibilityHandler) {
      visibilityHandler = () => {
        if (!document.hidden && hasPendingRebuild) void attemptRebuild();
      };
    }
    document.addEventListener('visibilitychange', visibilityHandler);
    return handle;
  }

  const handle = {
    start,
    disconnect() {
      if (visibilityHandler) document.removeEventListener('visibilitychange', visibilityHandler);
      domWatcher?.stop();
      domWatcher = null;
      urlMonitor?.stop();
      urlMonitor = null;
      activeCfg = null;
      clearScheduledTimers();
      clearRecoveryTimer();
      hasPendingRebuild = false;
      rebuildInFlight = null;
      queuedDuringFlight = false;
      isExtensionContextValid = false;
      consecutiveFailures = 0;
      lastTripAt = 0;
    },
    getPendingRebuild: () => hasPendingRebuild,
    notifySettled: (ok: boolean) => flushQueuedRebuild(!!ok),
    setPendingRebuild: (val: boolean) => {
      hasPendingRebuild = !!val;
      if (hasPendingRebuild) void attemptRebuild();
    },
  };

  return handle;
}
