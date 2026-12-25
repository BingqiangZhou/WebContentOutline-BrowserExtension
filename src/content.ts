import { msg, debug, safe, isContextInvalidatedError, buildSitePattern } from './utils/core-utils.js';
import { getConfigs, getPrefs } from './utils/storage.js';
import { findMatchingConfig, getSiteEnabledByOrigin, cleanupOwnedElements } from './utils/dom-utils.js';
import { STORAGE_KEYS, type TocPrefs } from './utils/constants.js';
import { initForConfig } from './core/toc-app.js';
import { TOC_MESSAGE, type TocRequest } from './shared/messages.js';
import { getTocShadowRoot, disposeTocShadowRoot, setTocTheme } from './ui/shadow-root.js';

interface TocAppInstance {
  destroy?: () => void;
  collapse?: () => void;
  applyPrefs?: (prefs: Partial<TocPrefs>) => void;
  refreshConfig?: () => Promise<'ok' | 'fail' | 'halt'>;
}

export function startTocContent(ctx?: unknown) {
  void ctx;

  if (window.__TOC_ASSISTANT_LOADED__) {
    if (typeof window.__TOC_ASSISTANT_CLEANUP__ === 'function') {
      safe(() => window.__TOC_ASSISTANT_CLEANUP__?.({ reason: 'reinjected' }));
      if (window.__TOC_ASSISTANT_LOADED__) return;
    } else {
      window.__TOC_ASSISTANT_LOADED__ = false;
    }
  }
  window.__TOC_ASSISTANT_LOADED__ = true;

  let appInstance: TocAppInstance | null = null;
  let currentEnabled = false;
  let disposed = false;
  let listenersAttached = false;
  let enabledGeneration = 0;
  let stateNotices = 0;

  let messageListener:
    | ((
        msgObj: TocRequest,
        sender: chrome.runtime.MessageSender,
        sendResponse: (response?: unknown) => void
      ) => boolean | void)
    | null = null;
  let storageListener:
    | ((changes: { [key: string]: chrome.storage.StorageChange }, areaName: string) => void)
    | null = null;

  function detachListeners() {
    if (!listenersAttached) return;
    listenersAttached = false;
    safe(() => {
      if (messageListener) chrome.runtime?.onMessage?.removeListener(messageListener);
    });
    safe(() => {
      if (storageListener) chrome.storage?.onChanged?.removeListener(storageListener);
    });
    messageListener = null;
    storageListener = null;
  }

  function stopApp() {
    appInstance?.destroy?.();
    appInstance = null;
    cleanupOwnedElements();
    disposeTocShadowRoot();
  }

  function dispose(opts?: { reason?: string }) {
    if (disposed) return;
    disposed = true;
    currentEnabled = false;
    enabledGeneration++;
    detachListeners();
    stopApp();
    window.__TOC_ASSISTANT_LOADED__ = false;
    window.__TOC_ASSISTANT_CLEANUP__ = undefined;
    if (opts?.reason) debug(`${msg('logPrefix')} disposed:`, opts.reason);
  }

  window.__TOC_ASSISTANT_CLEANUP__ = dispose;

  async function startApp(startOpts?: { justEnabledByUser?: boolean }) {
    try {
      if (disposed) return;
      const gen = enabledGeneration;
      const configs = await getConfigs();
      if (disposed || !currentEnabled || gen !== enabledGeneration) return;

      const cfg = findMatchingConfig(configs, location.href) || {
        urlPattern: buildSitePattern(),
        selectors: [],
      };
      debug(`${msg('logPrefix')} ${cfg.selectors.length ? msg('logConfigMatched') : msg('logNoConfigFound')}`, cfg.urlPattern);

      let prefs: Partial<TocPrefs> = {};
      try { prefs = await getPrefs(); } catch (e) { debug('[toc] getPrefs failed:', e); }
      if (disposed || !currentEnabled || gen !== enabledGeneration) return;

      if (prefs.theme) {
        safe(() => setTocTheme(prefs.theme!));
      }
      await getTocShadowRoot();
      if (disposed || !currentEnabled || gen !== enabledGeneration) return;

      appInstance = initForConfig(cfg, {
        prefs,
        justEnabledByUser: !!startOpts?.justEnabledByUser,
      }) as TocAppInstance | null;
    } catch (err) {
      if (isContextInvalidatedError(err)) {
        dispose({ reason: 'context-invalidated' });
        return;
      }
      console.error(`${msg('logPrefix')} ${msg('logInitFailed')}`, err);
    }
  }

  async function applyEnabledState(want: boolean, opts?: { userAction?: boolean }) {
    if (want === currentEnabled) return;
    currentEnabled = want;
    enabledGeneration++;
    if (!want) {
      stopApp();
      return;
    }
    await startApp({ justEnabledByUser: !!opts?.userAction });
  }

  async function main() {
    if (disposed) return;
    const noticesAtStart = stateNotices;
    debug(`${msg('logPrefix')} ${msg('logContentScriptStarted')}`, location.href);
    try {
      try {
        await chrome.runtime.sendMessage({ type: TOC_MESSAGE.ENSURE_ICON } satisfies TocRequest);
      } catch (e) {
        debug('[toc] ENSURE_ICON failed:', e);
      }
      const enabled = await getSiteEnabledByOrigin();
      if (disposed || noticesAtStart !== stateNotices) return;
      if (enabled) {
        await applyEnabledState(true);
      } else {
        debug(`${msg('logPrefix')} ${msg('logSiteDisabled')}`);
      }
    } catch (e) {
      if (isContextInvalidatedError(e)) {
        dispose({ reason: 'context-invalidated' });
        return;
      }
      console.warn(`${msg('logPrefix')} ${msg('logReadEnabledFailed')}`, e);
    }
  }

  function attachListeners() {
    if (listenersAttached || disposed) return;
    listenersAttached = true;

    try {
      messageListener = (msgObj, sender, sendResponse) => {
        let responded = false;
        const respondOnce = (payload: Record<string, unknown>) => {
          if (responded) return;
          responded = true;
          safe(() => sendResponse(payload));
        };
        try {
          if (!msgObj?.type) return;
          if (sender?.id && chrome.runtime?.id && sender.id !== chrome.runtime.id) {
            respondOnce({ ok: false, reason: 'bad-sender' });
            return;
          }
          if (msgObj.type === TOC_MESSAGE.PING) {
            respondOnce({ ok: !disposed });
            return;
          }
          if (disposed) {
            respondOnce({ ok: false, disposed: true });
            return;
          }
          if (msgObj.type === TOC_MESSAGE.UPDATE_ENABLED) {
            const enabled = !!msgObj.enabled;
            stateNotices++;
            if (enabled === currentEnabled) {
              respondOnce({ ok: true, unchanged: true });
              return;
            }
            void (async () => {
              try {
                await applyEnabledState(enabled, { userAction: !!msgObj.userAction });
                respondOnce({ ok: true });
              } catch (err) {
                respondOnce({ ok: false, error: String(err) });
              }
            })();
            return true;
          }
        } catch (err) {
          respondOnce({ ok: false, error: String(err) });
          if (isContextInvalidatedError(err)) dispose({ reason: 'context-invalidated' });
        }
      };
      chrome.runtime?.onMessage?.addListener(messageListener);
    } catch (e) {
      debug('[toc] attach onMessage listener failed:', e);
    }

    try {
      storageListener = (changes, areaName) => {
        if (disposed || areaName !== 'local') return;
        if (changes?.[STORAGE_KEYS.TOC_CONFIGS] && currentEnabled && appInstance?.refreshConfig) {
          Promise.resolve(appInstance.refreshConfig()).catch(() => {});
        }
        const prefsChange = changes?.[STORAGE_KEYS.TOC_PREFS];
        if (prefsChange && currentEnabled) {
          const nextPrefs =
            prefsChange.newValue && typeof prefsChange.newValue === 'object'
              ? (prefsChange.newValue as Partial<TocPrefs>)
              : null;
          if (nextPrefs) {
            if (nextPrefs.theme) {
              safe(() => setTocTheme(nextPrefs.theme!));
            }
            appInstance?.applyPrefs?.(nextPrefs);
          }
        }
      };
      chrome.storage?.onChanged?.addListener(storageListener);
    } catch (e) {
      debug('[toc] attach storage listener failed:', e);
    }
  }

  try {
    attachListeners();
  } catch (e) {
    safe(() => {
      if (isContextInvalidatedError(e)) { dispose({ reason: 'context-invalidated' }); return; }
      console.warn(`${msg('logPrefix')} ${msg('logInitFailed')}`, e);
    });
  }

  async function initWhenStable() {
    if (document.readyState === 'loading') {
      await new Promise<void>((r) => document.addEventListener('DOMContentLoaded', () => r(), { once: true }));
    }
    await new Promise<void>((r) => {
      if (document.hidden || typeof globalThis.requestAnimationFrame !== 'function') {
        setTimeout(r, 0);
        return;
      }
      requestAnimationFrame(() => requestAnimationFrame(() => r()));
    });
    await main();
  }

  initWhenStable().catch((e) => {
    safe(() => {
      if (isContextInvalidatedError(e)) { dispose({ reason: 'context-invalidated' }); return; }
      console.warn(`${msg('logPrefix')} ${msg('logInitFailed')}`, e);
    });
  });
}
