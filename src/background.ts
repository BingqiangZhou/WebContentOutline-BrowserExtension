// Background service worker core (Chromium MV3):
// per-site enable/disable, icon state, dynamic injection, and serialized storage writes.

import {
  serializedWrite,
  isQuotaExceededError,
  touchObjectKey,
  pruneObjectToLimit,
  applyTocConfigMutation,
  applyUiStateMutation,
  validateUiStateMutationSource,
  originFromUrl,
  isPlainObject,
  normalizeConfigs,
  normalizePrefs,
  normalizeBadgePosMap,
  isSupportedBackupVersion,
  isSameOriginPattern,
} from './shared/primitives.js';
import { STORAGE_KEYS, MAP_MAX_KEYS } from './utils/constants.js';
import { TOC_MESSAGE, type TocRequest } from './shared/messages.js';

const CONTENT_SCRIPTS = ['content-scripts/toc.js'];
const BG_MAX_CONFIG_SITES = 200;

function isHttpUrl(url: string | undefined): boolean {
  return !!(url && /^https?:\/\//i.test(url));
}

function bgWarn(e: unknown): void {
  if ((globalThis as { __TOC_DEBUG?: boolean }).__TOC_DEBUG) {
    console.warn('[toc/bg] lifecycle op failed:', e);
  }
}

function getIconPathMap(enabled: boolean): Record<string, string> {
  const base = enabled ? 'icons/png/toc-enabled' : 'icons/png/toc-disabled';
  return {
    '16': `/${base}-16.png`,
    '32': `/${base}-32.png`,
    '48': `/${base}-48.png`,
    '128': `/${base}-128.png`,
  };
}

export function createBackgroundService() {
  // Derived read cache for tocSiteEnabledMap with generation guard against TOCTOU races.
  let enabledMapCache: Record<string, boolean> | null = null;
  let enabledMapGeneration = 0;
  const injectionLocks = new Map<number, Promise<boolean>>();
  let started = false;

  async function getEnabledMap(): Promise<Record<string, boolean>> {
    if (enabledMapCache) return { ...enabledMapCache };
    const key = STORAGE_KEYS.SITE_ENABLE_MAP;
    const genAtRead = enabledMapGeneration;
    try {
      if (chrome?.storage?.local) {
        const res = await chrome.storage.local.get([key]);
        const map = (res[key] as Record<string, boolean>) || {};
        if (genAtRead === enabledMapGeneration) enabledMapCache = map;
        return { ...map };
      }
    } catch (e) {
      console.warn('[toc] getEnabledMap failed:', e);
    }
    return {};
  }

  async function saveEnabledMap(map: Record<string, boolean>): Promise<{ ok: boolean; pruned?: boolean; error?: Error }> {
    const key = STORAGE_KEYS.SITE_ENABLE_MAP;
    try {
      if (!chrome?.storage?.local) return { ok: false, error: new Error('chrome.storage.local unavailable') };
      const genAtSet = enabledMapGeneration;
      await chrome.storage.local.set({ [key]: map });
      if (genAtSet === enabledMapGeneration) enabledMapCache = map;
      return { ok: true, pruned: false };
    } catch (e) {
      if (isQuotaExceededError(e)) {
        try {
          const pruned = { ...map };
          pruneObjectToLimit(pruned, MAP_MAX_KEYS);
          const genAtRetry = enabledMapGeneration;
          await chrome.storage.local.set({ [key]: pruned });
          if (genAtRetry === enabledMapGeneration) enabledMapCache = pruned;
          return { ok: true, pruned: true };
        } catch (e2) {
          return { ok: false, error: e2 as Error };
        }
      }
      console.warn('[toc] saveEnabledMap failed:', e);
      return { ok: false, error: e as Error };
    }
  }

  async function getEnabledByOrigin(origin: string): Promise<boolean> {
    const map = await getEnabledMap();
    return !!origin && map[origin] === true;
  }

  async function setEnabledByOrigin(
    origin: string,
    enabled: boolean
  ): Promise<{ ok: boolean; enabled: boolean; error: Error | null }> {
    if (!origin) return { ok: false, enabled: false, error: null };
    return serializedWrite('tocSiteEnabledMap', async () => {
      const map = await getEnabledMap();
      const prev = map[origin] === true;
      touchObjectKey(map, origin, !!enabled);
      pruneObjectToLimit(map, MAP_MAX_KEYS);
      const res = await saveEnabledMap(map);
      if (!res.ok) return { ok: false, enabled: prev, error: res.error || null };
      return { ok: true, enabled: !!map[origin], error: null };
    });
  }

  async function removeEnabledByOrigin(
    origin: string
  ): Promise<{ ok: boolean; removed: boolean; error: Error | null }> {
    if (!origin) return { ok: false, removed: false, error: null };
    return serializedWrite('tocSiteEnabledMap', async () => {
      const map = await getEnabledMap();
      if (!Object.prototype.hasOwnProperty.call(map, origin)) {
        return { ok: true, removed: false, error: null };
      }
      delete map[origin];
      const res = await saveEnabledMap(map);
      if (!res.ok) return { ok: false, removed: false, error: res.error || null };
      return { ok: true, removed: true, error: null };
    });
  }

  async function mutateTocConfigs(mutation: {
    operation: string;
    urlPattern: string;
    selector?: unknown;
    scopeSelector?: string | null;
  }) {
    const key = STORAGE_KEYS.TOC_CONFIGS;
    return serializedWrite('tocConfigs', async () => {
      try {
        if (!chrome?.storage?.local) return { ok: false, reason: 'storage-unavailable' };
        const stored = await chrome.storage.local.get([key]);
        const result = applyTocConfigMutation(stored[key] || [], mutation, Date.now(), {
          maxSites: BG_MAX_CONFIG_SITES,
          maxSelectorsPerSite: 1,
        });
        if (!result.ok || !result.changed) return result;
        await chrome.storage.local.set({ [key]: result.configs });
        return result;
      } catch (e) {
        console.warn('[toc] mutateTocConfigs failed:', e);
        return { ok: false, reason: isQuotaExceededError(e) ? 'quota-exceeded' : 'storage-write-failed' };
      }
    });
  }

  async function mutateUiState(mutation: { operation: string; key: string; value: unknown }) {
    const storageKey = mutation.operation === 'set-badge-position' ? STORAGE_KEYS.BADGE_POS_MAP : '';
    if (!storageKey) return { ok: false, reason: 'invalid-operation' };
    return serializedWrite(storageKey, async () => {
      try {
        if (!chrome?.storage?.local) return { ok: false, reason: 'storage-unavailable' };
        const stored = await chrome.storage.local.get([storageKey]);
        const result = applyUiStateMutation(stored[storageKey] || {}, mutation, MAP_MAX_KEYS);
        if (!result.ok) return result;
        await chrome.storage.local.set({ [storageKey]: result.map });
        return result;
      } catch (e) {
        console.warn('[toc] mutateUiState failed:', e, { storageKey });
        return { ok: false, reason: isQuotaExceededError(e) ? 'quota-exceeded' : 'storage-write-failed' };
      }
    });
  }

  async function mutatePrefs(patch: Record<string, unknown>) {
    const key = STORAGE_KEYS.TOC_PREFS;
    if (!isPlainObject(patch)) return { ok: false, reason: 'invalid-patch' };
    return serializedWrite(key, async () => {
      try {
        if (!chrome?.storage?.local) return { ok: false, reason: 'storage-unavailable' };
        const stored = await chrome.storage.local.get([key]);
        const next = normalizePrefs({ ...normalizePrefs(stored[key]), ...patch });
        await chrome.storage.local.set({ [key]: next });
        return { ok: true, prefs: next };
      } catch (e) {
        console.warn('[toc] mutatePrefs failed:', e);
        return { ok: false, reason: isQuotaExceededError(e) ? 'quota-exceeded' : 'storage-write-failed' };
      }
    });
  }

  async function importBackupData(data: Record<string, unknown>): Promise<{ ok: boolean; reason?: string }> {
    if (!isPlainObject(data)) return { ok: false, reason: 'invalid-data' };
    if (!isSupportedBackupVersion(data.version)) return { ok: false, reason: 'unsupported-version' };
    try {
      if (!chrome?.storage?.local) return { ok: false, reason: 'storage-unavailable' };
      if (isPlainObject(data.tocSiteEnabledMap)) {
        const cleanMap: Record<string, boolean> = {};
        for (const [k, v] of Object.entries(data.tocSiteEnabledMap)) {
          const origin = originFromUrl(k);
          if (!origin || origin === 'null') continue;
          cleanMap[origin] = v === true;
        }
        pruneObjectToLimit(cleanMap, MAP_MAX_KEYS);
        await serializedWrite('tocSiteEnabledMap', async () => {
          const res = await saveEnabledMap(cleanMap);
          if (!res.ok) throw res.error || new Error('saveEnabledMap failed');
        });
      }
      if (Array.isArray(data.tocConfigs)) {
        const cleanConfigs = normalizeConfigs(data.tocConfigs, {
          maxSites: BG_MAX_CONFIG_SITES,
          maxSelectorsPerSite: 1,
        });
        await serializedWrite('tocConfigs', async () => {
          await chrome.storage.local.set({ [STORAGE_KEYS.TOC_CONFIGS]: cleanConfigs });
        });
      }
      if (isPlainObject(data.tocPrefs)) {
        const cleanPrefs = normalizePrefs(data.tocPrefs);
        await serializedWrite(STORAGE_KEYS.TOC_PREFS, async () => {
          await chrome.storage.local.set({ [STORAGE_KEYS.TOC_PREFS]: cleanPrefs });
        });
      }
      if (isPlainObject(data.tocBadgePosMap)) {
        const cleanBadgeMap = normalizeBadgePosMap(data.tocBadgePosMap, MAP_MAX_KEYS);
        await serializedWrite(STORAGE_KEYS.BADGE_POS_MAP, async () => {
          await chrome.storage.local.set({ [STORAGE_KEYS.BADGE_POS_MAP]: cleanBadgeMap });
        });
      }
      return { ok: true };
    } catch (e) {
      console.warn('[toc] importBackupData failed:', e);
      return { ok: false, reason: isQuotaExceededError(e) ? 'quota-exceeded' : 'storage-write-failed' };
    }
  }

  async function setTabIcon(tabId: number, enabled: boolean, url?: string): Promise<void> {
    try {
      await chrome.action.setIcon({ tabId, path: getIconPathMap(enabled) });
    } catch (e) {
      bgWarn(e);
    }
    try {
      const title = enabled
        ? (chrome.i18n.getMessage('titleEnabled') || 'Web TOC: Enabled (click to disable)')
        : (chrome.i18n.getMessage('titleDisabled') || 'Web TOC: Disabled (click to enable)');
      await chrome.action.setTitle({ tabId, title });
    } catch (e) {
      bgWarn(e);
    }
    if (enabled || url !== undefined) {
      try {
        await chrome.action.setBadgeText({ tabId, text: '' });
      } catch (e) {
        bgWarn(e);
      }
    }
  }

  async function updateIconForTab(tabId: number, url = ''): Promise<void> {
    if (!tabId) return;
    let finalUrl = url;
    if (!finalUrl || !isHttpUrl(finalUrl)) {
      try {
        const t = await chrome.tabs.get(tabId);
        finalUrl = t?.url || '';
      } catch (e) {
        bgWarn(e);
      }
    }
    if (!finalUrl || !isHttpUrl(finalUrl)) {
      try { await setTabIcon(tabId, false); } catch (e) { bgWarn(e); }
      return;
    }
    try {
      const enabled = await getEnabledByOrigin(originFromUrl(finalUrl));
      await setTabIcon(tabId, enabled, finalUrl);
    } catch (e) {
      console.warn('[toc] updateIconForTab failed:', e);
    }
  }

  async function sendTabMessage(tabId: number, msg: TocRequest): Promise<unknown> {
    try {
      return await chrome.tabs.sendMessage(tabId, msg);
    } catch {
      return undefined;
    }
  }

  async function pingContentScript(tabId: number): Promise<boolean> {
    const res = await sendTabMessage(tabId, { type: TOC_MESSAGE.PING });
    return !!(res && typeof res === 'object' && 'ok' in res && (res as { ok?: unknown }).ok);
  }

  async function injectIntoTab(tabId: number): Promise<boolean> {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_SCRIPTS });
      return true;
    } catch (e) {
      console.warn('[toc] injectIntoTab failed:', e, { tabId });
      return false;
    }
  }

  async function ensureContentScript(tabId: number, url: string): Promise<boolean> {
    if (!tabId || !isHttpUrl(url)) return false;
    const existing = injectionLocks.get(tabId);
    if (existing) return existing;

    const promise = (async (): Promise<boolean> => {
      try {
        if (await pingContentScript(tabId)) return true;
        return await injectIntoTab(tabId);
      } finally {
        injectionLocks.delete(tabId);
      }
    })();

    injectionLocks.set(tabId, promise);
    return promise;
  }

  async function maybeAutoInject(tabId: number, url: string): Promise<void> {
    if (!isHttpUrl(url)) return;
    if (!(await getEnabledByOrigin(originFromUrl(url)))) return;
    await ensureContentScript(tabId, url);
  }

  async function getTabsByOrigin(origin: string): Promise<chrome.tabs.Tab[]> {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    return tabs.filter((t) => t?.url && isHttpUrl(t.url) && originFromUrl(t.url) === origin);
  }

  async function broadcastEnabledToOrigin(
    origin: string,
    enabled: boolean,
    exceptTabId: number | undefined
  ): Promise<void> {
    try {
      const tabs = await getTabsByOrigin(origin);
      await Promise.allSettled(
        tabs.map(async (t) => {
          if (!t.id || t.id === exceptTabId) return;
          try {
            if (enabled && t.url) await ensureContentScript(t.id, t.url);
            await sendTabMessage(t.id, { type: TOC_MESSAGE.UPDATE_ENABLED, enabled });
            await setTabIcon(t.id, enabled, t.url);
          } catch (e) {
            bgWarn(e);
          }
        })
      );
    } catch (e) {
      console.warn('[toc] broadcastEnabledToOrigin failed:', e, { origin, enabled });
    }
  }

  async function flashUnsupportedTabBadge(tabId: number): Promise<void> {
    try { await chrome.action.setBadgeBackgroundColor({ tabId, color: '#5f6368' }); } catch (e) { bgWarn(e); }
    try { await chrome.action.setBadgeText({ tabId, text: '!' }); } catch { return; }
    setTimeout(() => {
      chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    }, 1600);
  }

  async function handleActionClick(tab: chrome.tabs.Tab): Promise<void> {
    if (!tab?.id) return;
    try { chrome.action.setBadgeText({ tabId: tab.id, text: '' }).catch(() => {}); } catch (e) { bgWarn(e); }
    if (!isHttpUrl(tab.url)) {
      await flashUnsupportedTabBadge(tab.id);
      return;
    }
    const origin = originFromUrl(tab.url!);
    const currentlyEnabled = await getEnabledByOrigin(origin);

    if (currentlyEnabled) {
      await setEnabledByOrigin(origin, false);
      await setTabIcon(tab.id, false, tab.url);
      await sendTabMessage(tab.id, { type: TOC_MESSAGE.UPDATE_ENABLED, enabled: false });
      await broadcastEnabledToOrigin(origin, false, tab.id);
      return;
    }

    const saved = await setEnabledByOrigin(origin, true);
    if (!saved.ok) return;
    await setTabIcon(tab.id, true);
    await ensureContentScript(tab.id, tab.url!);
    await sendTabMessage(tab.id, { type: TOC_MESSAGE.UPDATE_ENABLED, enabled: true, userAction: true });
    await broadcastEnabledToOrigin(origin, true, tab.id);
  }

  function isFromExtensionPage(sender: chrome.runtime.MessageSender): boolean {
    return typeof sender?.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));
  }

  async function processAllTabs(): Promise<void> {
    try {
      const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
      for (const t of tabs) {
        if (t.id) updateIconForTab(t.id, t.url).catch(bgWarn);
        if (t.id && t.url && isHttpUrl(t.url)) {
          maybeAutoInject(t.id, t.url).catch(bgWarn);
        }
      }
    } catch (e) {
      console.warn('[toc] processAllTabs failed:', e);
    }
  }

  async function setGlobalDefaultIcon(): Promise<void> {
    try {
      await chrome.action.setIcon({ path: getIconPathMap(false) });
      await chrome.action.setTitle({
        title: chrome.i18n.getMessage('titleDisabled') || 'Web TOC: Disabled (click to enable)',
      });
    } catch (e) {
      console.warn('[toc] setGlobalDefaultIcon failed:', e);
    }
  }

  function handleMessage(
    msg: TocRequest,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void
  ): boolean | void {
    try {
      if (!msg?.type) {
        sendResponse?.({ ok: false, reason: 'unknown-type' });
        return;
      }
      if (sender?.id && sender.id !== chrome.runtime.id) {
        sendResponse?.({ ok: false, reason: 'bad-sender' });
        return;
      }
      const requireInternal = (): boolean => {
        if (!sender || sender.id !== chrome.runtime.id) {
          sendResponse?.({ ok: false, reason: 'bad-sender' });
          return false;
        }
        return true;
      };
      const senderUrl = (): string => sender?.tab?.url || sender?.url || '';

      if (msg.type === TOC_MESSAGE.ENSURE_ICON) {
        const tabId = sender?.tab?.id;
        const url = senderUrl();
        if (!tabId || !isHttpUrl(url)) {
          sendResponse?.({ ok: false, reason: 'no-tab' });
          return;
        }
        void (async () => {
          try { await updateIconForTab(tabId, url); sendResponse?.({ ok: true }); }
          catch { sendResponse?.({ ok: false }); }
        })();
        return true;
      }

      if (msg.type === TOC_MESSAGE.MUTATE_CONFIG) {
        if (!requireInternal()) return;
        if (!isFromExtensionPage(sender) && !isSameOriginPattern(msg.urlPattern, senderUrl())) {
          sendResponse?.({ ok: false, reason: 'bad-site' });
          return;
        }
        void (async () => {
          try {
            const result = await mutateTocConfigs({
              operation: msg.operation,
              urlPattern: msg.urlPattern,
              selector: msg.selector,
              scopeSelector: msg.scopeSelector,
            });
            sendResponse?.(result);
          } catch {
            sendResponse?.({ ok: false, reason: 'storage-write-failed' });
          }
        })();
        return true;
      }

      if (msg.type === TOC_MESSAGE.REMOVE_SITE_ENABLED) {
        if (!requireInternal()) return;
        if (!isFromExtensionPage(sender)) {
          sendResponse?.({ ok: false, reason: 'bad-sender' });
          return;
        }
        const origin = originFromUrl(String(msg.origin || ''));
        if (!origin || origin === 'null') {
          sendResponse?.({ ok: false, reason: 'bad-origin' });
          return;
        }
        void (async () => {
          try {
            const res = await removeEnabledByOrigin(origin);
            if (!res.ok) { sendResponse?.({ ok: false }); return; }
            await broadcastEnabledToOrigin(origin, false, undefined);
            sendResponse?.({ ok: true });
          } catch {
            sendResponse?.({ ok: false });
          }
        })();
        return true;
      }

      if (msg.type === TOC_MESSAGE.MUTATE_PREFS) {
        if (!requireInternal()) return;
        void (async () => {
          try { sendResponse?.(await mutatePrefs(msg.patch)); }
          catch { sendResponse?.({ ok: false, reason: 'storage-write-failed' }); }
        })();
        return true;
      }

      if (msg.type === TOC_MESSAGE.IMPORT_DATA) {
        if (!requireInternal()) return;
        if (!isFromExtensionPage(sender)) {
          sendResponse?.({ ok: false, reason: 'bad-sender' });
          return;
        }
        void (async () => {
          try {
            const result = await importBackupData(msg.data);
            if (result.ok) processAllTabs().catch(bgWarn);
            sendResponse?.(result);
          } catch {
            sendResponse?.({ ok: false, reason: 'storage-write-failed' });
          }
        })();
        return true;
      }

      if (msg.type === TOC_MESSAGE.MUTATE_UI_STATE) {
        if (!requireInternal()) return;
        const sourceValidation = validateUiStateMutationSource(msg, senderUrl());
        if (!sourceValidation.ok) {
          sendResponse?.(sourceValidation);
          return;
        }
        void (async () => {
          try {
            sendResponse?.(await mutateUiState({
              operation: msg.operation,
              key: msg.key,
              value: msg.value,
            }));
          } catch {
            sendResponse?.({ ok: false, reason: 'storage-write-failed' });
          }
        })();
        return true;
      }

      if (msg.type === TOC_MESSAGE.PERSIST_ACTIVE_STATE) {
        if (!requireInternal()) return;
        const tabId = sender?.tab?.id;
        const enabled = !!msg.enabled;
        const fromExtensionPage = isFromExtensionPage(sender);
        let origin: string;
        if (fromExtensionPage) {
          origin = originFromUrl(String(msg.origin || ''));
          if (!origin || origin === 'null') {
            sendResponse?.({ ok: false, reason: 'bad-origin' });
            return;
          }
        } else {
          const pageOrigin = originFromUrl(senderUrl());
          origin = msg.origin || pageOrigin;
          if (!pageOrigin || origin !== pageOrigin) {
            sendResponse?.({ ok: false, reason: 'bad-origin' });
            return;
          }
        }
        void (async () => {
          try {
            const saved = await setEnabledByOrigin(origin, enabled);
            if (!saved.ok) { sendResponse?.({ ok: false }); return; }
            if (tabId) await setTabIcon(tabId, enabled, senderUrl());
            await broadcastEnabledToOrigin(origin, enabled, tabId);
            sendResponse?.({ ok: true });
          } catch {
            sendResponse?.({ ok: false });
          }
        })();
        return true;
      }

      sendResponse?.({ ok: false, reason: 'unknown-type' });
    } catch (e) {
      console.warn('[toc] onMessage handler failed:', e);
    }
  }

  function start(): void {
    if (started) return;
    started = true;

    chrome.action.onClicked.addListener(handleActionClick);

    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        const change = changes?.[STORAGE_KEYS.SITE_ENABLE_MAP];
        if (!change) return;
        const nv = change.newValue;
        enabledMapGeneration++;
        enabledMapCache = nv && typeof nv === 'object' ? (nv as Record<string, boolean>) : {};
      });
    } catch (e) {
      console.warn('[toc] storage.onChanged listener failed:', e);
    }

    chrome.tabs.onActivated.addListener(async (activeInfo) => {
      try {
        await updateIconForTab(activeInfo.tabId, '');
        const tab = await chrome.tabs.get(activeInfo.tabId);
        if (tab?.id && tab.url && isHttpUrl(tab.url)) {
          await maybeAutoInject(tab.id, tab.url);
        }
      } catch (e) {
        bgWarn(e);
      }
    });

    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      if (changeInfo.status === 'complete') {
        updateIconForTab(tabId, tab?.url || changeInfo.url).catch(bgWarn);
        if (tab?.url) maybeAutoInject(tabId, tab.url).catch(bgWarn);
      }
    });

    chrome.tabs.onCreated.addListener((tab) => {
      if (tab?.id) updateIconForTab(tab.id, tab.url).catch(bgWarn);
    });

    chrome.tabs.onRemoved.addListener((tabId) => {
      injectionLocks.delete(tabId);
    });

    chrome.runtime.onInstalled.addListener(async (details) => {
      await setGlobalDefaultIcon();
      await processAllTabs();
      if (details?.reason === 'install') {
        try {
          await chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
        } catch (e) {
          bgWarn(e);
        }
      }
    });

    chrome.runtime.onStartup.addListener(async () => {
      await setGlobalDefaultIcon();
      await processAllTabs();
    });

    setGlobalDefaultIcon().catch(bgWarn);
    chrome.runtime.onMessage.addListener(handleMessage);
  }

  return {
    start,
    getEnabledMap,
    getEnabledByOrigin,
    setEnabledByOrigin,
    removeEnabledByOrigin,
    handleActionClick,
    handleMessage,
    ensureContentScript,
  };
}

const defaultService = createBackgroundService();

export function startBackground(): void {
  defaultService.start();
}
