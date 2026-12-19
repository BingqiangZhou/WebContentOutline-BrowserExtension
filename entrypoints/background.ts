// Background service worker for MV3 - per-site enable/disable, icon state, and dynamic injection

import { browser } from 'wxt/browser';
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
  isSameOriginPattern,
} from '../src/shared/primitives.js';
import { MAP_MAX_KEYS } from '../src/utils/constants.js';
import { TOC_MESSAGE, type TocRequest } from '../src/shared/messages.js';
import { findChatbotAdapter } from '../src/utils/chatbot-adapters.js';

// Storage keys needed by background.js
const BG_STORAGE_KEYS = {
  SITE_ENABLE_MAP: 'tocSiteEnabledMap',
  TOC_CONFIGS: 'tocConfigs',
  BADGE_POS_MAP: 'tocBadgePosMap',
  TOC_PREFS: 'tocPrefs'
};

const CONTENT_SCRIPTS = ['content-scripts/toc.js'];

function isHttpUrl(url: string | undefined): boolean {
  return !!(url && /^https?:\/\//i.test(url));
}

const BG_MAX_MAP_KEYS = MAP_MAX_KEYS;
const BG_MAX_CONFIG_SITES = 200;
const BG_MAX_SELECTORS_PER_SITE = 50;

// Surface lifecycle/injection failures (updateIconForTab, maybeAutoInject,
// setGlobalDefaultIcon) that were previously swallowed by `.catch(() => {})`.
// Gated behind __TOC_DEBUG so production stays quiet; set it in the service
// worker console to see why a tab's icon or injection didn't apply.
function bgWarn(e: unknown): void {
  if ((globalThis as any).__TOC_DEBUG) console.warn('[toc/bg] lifecycle op failed:', e);
}

// Read cache for tocSiteEnabledMap. Tab events (onUpdated/onActivated) hit this
// map on every page load, so the cache collapses those storage reads to one per
// SW lifetime per change. Derived read cache only — never a source of truth:
// storage.onChanged replaces it on writes from this SW, the options page, or any
// other context. A shallow COPY is returned because callers may mutate the
// result (setEnabledByOrigin does, via touchObjectKey/prune); a failed write
// must not corrupt the cached state.
let enabledMapCache: Record<string, boolean> | null = null;
// Bumped on every onChanged replacement of the cache. A storage read/write
// issued BEFORE a newer cross-context write must not publish its (now stale)
// result when it resolves — guard every cache publish against the generation
// captured before the await (TOCTOU stale-guard).
let enabledMapGeneration = 0;

async function getEnabledMap(): Promise<Record<string, boolean>> {
  if (enabledMapCache) return { ...enabledMapCache };
  const KEY = BG_STORAGE_KEYS.SITE_ENABLE_MAP;
  const genAtRead = enabledMapGeneration;
  try {
    if (browser?.storage?.local) {
      const res = await browser.storage.local.get([KEY]);
      const map = (res[KEY] as Record<string, boolean>) || {};
      // Publish only if no onChanged landed while the read was in flight —
      // the onChanged value is strictly newer.
      if (genAtRead === enabledMapGeneration) enabledMapCache = map;
      return { ...map };
    }
  } catch (e) {
    console.warn('[toc] getEnabledMap failed:', e);
  }
  return {};
}

async function saveEnabledMap(map: Record<string, boolean>): Promise<{ ok: boolean; pruned?: boolean; error?: Error }> {
  const KEY = BG_STORAGE_KEYS.SITE_ENABLE_MAP;
  try {
    if (!browser?.storage?.local) return { ok: false, error: new Error('browser.storage.local unavailable') };
    const genAtSet = enabledMapGeneration;
    await browser.storage.local.set({ [KEY]: map });
    // Publish only if no NEWER foreign write landed while our set was in
    // flight — otherwise its onChanged already installed the newer value.
    if (genAtSet === enabledMapGeneration) enabledMapCache = map;
    return { ok: true, pruned: false };
  } catch (e) {
    if (isQuotaExceededError(e)) {
      try {
        const pruned = { ...map };
        pruneObjectToLimit(pruned, BG_MAX_MAP_KEYS);
        const genAtRetry = enabledMapGeneration;
        await browser.storage.local.set({ [KEY]: pruned });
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

// Opt-in per site: a site is enabled only by an explicit true entry in
// tocSiteEnabledMap; absent entries (and explicit false) are disabled.
async function getEnabledByOrigin(origin: string): Promise<boolean> {
  const map = await getEnabledMap();
  return !!origin && map[origin] === true;
}

async function setEnabledByOrigin(origin: string, enabled: boolean): Promise<{ ok: boolean; enabled: boolean; error: Error | null }> {
  if (!origin) return { ok: false, enabled: false, error: null };
  return serializedWrite('tocSiteEnabledMap', async () => {
    const map = await getEnabledMap();
    // Opt-in semantics: an absent entry means DISABLED, same as
    // getEnabledByOrigin. `!!map[origin]` reported false for absent keys.
    const prev = map[origin] === true;
    touchObjectKey(map, origin, !!enabled);
    pruneObjectToLimit(map, BG_MAX_MAP_KEYS);
    const res = await saveEnabledMap(map);
    if (!res || !res.ok) {
      return { ok: false, enabled: prev, error: res && res.error ? res.error : null };
    }
    return { ok: true, enabled: !!map[origin], error: null };
  }) as Promise<{ ok: boolean; enabled: boolean; error: Error | null }>;
}

async function removeEnabledByOrigin(origin: string): Promise<{ ok: boolean; removed: boolean; error: Error | null }> {
  if (!origin) return { ok: false, removed: false, error: null };
  return serializedWrite('tocSiteEnabledMap', async () => {
    const map = await getEnabledMap();
    if (!Object.prototype.hasOwnProperty.call(map, origin)) {
      return { ok: true, removed: false, error: null };
    }
    delete map[origin];
    const res = await saveEnabledMap(map);
    if (!res || !res.ok) {
      return { ok: false, removed: false, error: res && res.error ? res.error : null };
    }
    return { ok: true, removed: true, error: null };
  }) as Promise<{ ok: boolean; removed: boolean; error: Error | null }>;
}

async function mutateTocConfigs(mutation: { operation: string; urlPattern: string; selector?: any; replace?: boolean; disableChatbot?: boolean; includeHeadings?: boolean }): Promise<any> {
  const KEY = BG_STORAGE_KEYS.TOC_CONFIGS;
  return serializedWrite('tocConfigs', async () => {
    try {
      if (!browser?.storage?.local) return { ok: false, reason: 'storage-unavailable' };
      const stored = await browser.storage.local.get([KEY]);
      const result = applyTocConfigMutation(stored[KEY] || [], mutation, Date.now(), {
        maxSites: BG_MAX_CONFIG_SITES,
        maxSelectorsPerSite: BG_MAX_SELECTORS_PER_SITE
      });
      if (!result || !result.ok || !result.changed) {
        return result || { ok: false, reason: 'invalid-result' };
      }
      await browser.storage.local.set({ [KEY]: result.configs });
      return result;
    } catch (e) {
      console.warn('[toc] mutateTocConfigs failed:', e);
      return { ok: false, reason: isQuotaExceededError(e) ? 'quota-exceeded' : 'storage-write-failed' };
    }
  });
}

async function mutateUiState(mutation: { operation: string; key: string; value: any }): Promise<any> {
  const storageKey = mutation.operation === 'set-badge-position'
    ? BG_STORAGE_KEYS.BADGE_POS_MAP
    : '';
  if (!storageKey) return { ok: false, reason: 'invalid-operation' };
  return serializedWrite(storageKey, async () => {
    try {
      if (!browser?.storage?.local) return { ok: false, reason: 'storage-unavailable' };
      const stored = await browser.storage.local.get([storageKey]);
      const result = applyUiStateMutation(stored[storageKey] || {}, mutation, BG_MAX_MAP_KEYS);
      if (!result || !result.ok) return result || { ok: false, reason: 'invalid-result' };
      await browser.storage.local.set({ [storageKey]: result.map });
      return result;
    } catch (e) {
      console.warn('[toc] mutateUiState failed:', e, { storageKey });
      return { ok: false, reason: isQuotaExceededError(e) ? 'quota-exceeded' : 'storage-write-failed' };
    }
  });
}

async function mutatePrefs(patch: Record<string, unknown>): Promise<{ ok: boolean; prefs?: any; reason?: string }> {
  const KEY = BG_STORAGE_KEYS.TOC_PREFS;
  if (!isPlainObject(patch)) return { ok: false, reason: 'invalid-patch' };
  return serializedWrite(KEY, async () => {
    try {
      if (!browser?.storage?.local) return { ok: false, reason: 'storage-unavailable' };
      const stored = await browser.storage.local.get([KEY]);
      const current = normalizePrefs(stored[KEY]);
      const next = normalizePrefs(Object.assign({}, current, patch));
      await browser.storage.local.set({ [KEY]: next });
      return { ok: true, prefs: next };
    } catch (e) {
      console.warn('[toc] mutatePrefs failed:', e);
      return { ok: false, reason: isQuotaExceededError(e) ? 'quota-exceeded' : 'storage-write-failed' };
    }
  }) as Promise<{ ok: boolean; prefs?: any; reason?: string }>;
}

async function importBackupData(data: Record<string, unknown>): Promise<{ ok: boolean; reason?: string }> {
  if (!isPlainObject(data)) return { ok: false, reason: 'invalid-data' };
  try {
    if (!browser?.storage?.local) return { ok: false, reason: 'storage-unavailable' };
    if (isPlainObject(data.tocSiteEnabledMap)) {
      const rawMap = data.tocSiteEnabledMap as Record<string, unknown>;
      const cleanMap: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(rawMap)) {
        const origin = originFromUrl(k);
        if (!origin || origin === 'null') continue;
        cleanMap[origin] = v === true;
      }
      pruneObjectToLimit(cleanMap, BG_MAX_MAP_KEYS);
      await serializedWrite('tocSiteEnabledMap', async () => {
        const res = await saveEnabledMap(cleanMap);
        if (!res || !res.ok) throw res?.error || new Error('saveEnabledMap failed');
      });
    }
    if (Array.isArray(data.tocConfigs)) {
      const cleanConfigs = normalizeConfigs(data.tocConfigs, {
        maxSites: BG_MAX_CONFIG_SITES,
        maxSelectorsPerSite: BG_MAX_SELECTORS_PER_SITE
      });
      await serializedWrite('tocConfigs', async () => {
        await browser.storage.local.set({ [BG_STORAGE_KEYS.TOC_CONFIGS]: cleanConfigs });
      });
    }
    if (isPlainObject(data.tocPrefs)) {
      const cleanPrefs = normalizePrefs(data.tocPrefs);
      await serializedWrite(BG_STORAGE_KEYS.TOC_PREFS, async () => {
        await browser.storage.local.set({ [BG_STORAGE_KEYS.TOC_PREFS]: cleanPrefs });
      });
    }
    return { ok: true };
  } catch (e) {
    console.warn('[toc] importBackupData failed:', e);
    return { ok: false, reason: isQuotaExceededError(e) ? 'quota-exceeded' : 'storage-write-failed' };
  }
}

function sitePatternFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return '';
    return `${parsed.origin}/*`;
  } catch {
    return '';
  }
}

function getIconPathMap(enabled: boolean): Record<string, string> {
  const base = enabled ? 'icons/png/toc-enabled' : 'icons/png/toc-disabled';
  return {
    "16": `/${base}-16.png`,
    "32": `/${base}-32.png`,
    "48": `/${base}-48.png`,
    "128": `/${base}-128.png`
  };
}

async function setTabIcon(tabId: number, enabled: boolean, url?: string): Promise<void> {
  try {
    await browser.action.setIcon({ tabId, path: getIconPathMap(enabled) });
  } catch {
    try {
      const pathMap = getIconPathMap(enabled);
      const absolute: Record<string, string> = {};
      for (const [size, p] of Object.entries(pathMap)) {
        absolute[size] = browser.runtime.getURL(p.replace(/^\/+/, '') as any);
      }
      await browser.action.setIcon({ tabId, path: absolute });
    } catch (_) {}
  }
  try {
    const title = enabled
      ? (browser.i18n.getMessage('titleEnabled') || 'Web TOC: Enabled (click to disable)')
      : (browser.i18n.getMessage('titleDisabled') || 'Web TOC: Disabled (click to enable)');
    await browser.action.setTitle({ tabId, title });
  } catch (_) {}
  // The "enable me" hint follows the state: shown on a known AI chat site that
  // is still off, cleared once it is on. Without a url (non-http pages, whose
  // badge belongs to the unsupported-page flash) a disabled icon leaves the
  // badge alone.
  if (enabled || url !== undefined) {
    await setSuggestBadge(tabId, !enabled && shouldSuggestEnable(url || ''));
  }
}

// A known AI chat site where the TOC is still off: a "+" on the toolbar icon
// and a title that says what a click does. Long conversations are where a
// first-time user gains the most, and the opt-in model otherwise shows nothing.
function shouldSuggestEnable(url: string): boolean {
  try {
    const adapter = findChatbotAdapter(new URL(url).hostname);
    return !!(adapter && adapter.origins && adapter.origins.length);
  } catch (_) {
    return false;
  }
}

async function setSuggestBadge(tabId: number, suggest: boolean): Promise<void> {
  try {
    if (suggest) {
      await browser.action.setBadgeBackgroundColor({ tabId, color: '#2f6feb' });
      await browser.action.setBadgeText({ tabId, text: '+' });
      await browser.action.setTitle({ tabId, title: browser.i18n.getMessage('titleSuggest') || 'Web TOC: this looks like an AI chat site \u2014 click to enable' });
    } else {
      await browser.action.setBadgeText({ tabId, text: '' });
    }
  } catch (_) {}
}

/**
 * Set the icon for a tab based on its per-site enabled state.
 * Non-HTTP pages show disabled icon (no per-site state).
 */
async function updateIconForTab(tabId: number, url: string = ''): Promise<void> {
  if (!tabId) return;
  let finalUrl = url;
  if (!finalUrl || !isHttpUrl(finalUrl)) {
    try {
      const t = await browser.tabs.get(tabId);
      finalUrl = t?.url || '';
    } catch (_) {}
  }

  if (!finalUrl || !isHttpUrl(finalUrl)) {
    // Non-HTTP pages: show disabled icon
    try { await setTabIcon(tabId, false); } catch (_) {}
    return;
  }

  try {
    const origin = originFromUrl(finalUrl);
    const enabled = await getEnabledByOrigin(origin);
    await setTabIcon(tabId, enabled, finalUrl);
  } catch (e) { console.warn('[toc] updateIconForTab failed:', e); }
}

async function sendTabMessage(tabId: number, msg: TocRequest): Promise<any> {
  try {
    // 2-arg Promise form works on both Chrome MV3 and Firefox MV3 (Firefox's
    // native `browser.tabs.sendMessage` rejects a 3rd callback argument).
    return await browser.tabs.sendMessage(tabId, msg);
  } catch (_) {
    return undefined;
  }
}

async function pingContentScript(tabId: number): Promise<boolean> {
  const res = await sendTabMessage(tabId, { type: TOC_MESSAGE.PING } satisfies TocRequest);
  return !!(res && res.ok);
}

async function injectIntoTab(tabId: number): Promise<{ ok: boolean; step?: string; error?: any }> {
  // Inject content script only. CSS is self-served by the content script: it
  // fetches content-scripts/toc.css (exposed via web_accessible_resources by
  // cssInjectionMode:'ui') and loads it into its shadow root, so the background
  // no longer injects the stylesheet into the host document.
  try {
    await browser.scripting.executeScript({ target: { tabId }, files: CONTENT_SCRIPTS as any });
  } catch (e) {
    console.warn('[toc] injectIntoTab failed (js):', e, { tabId });
    return { ok: false, step: 'js', error: e };
  }

  return { ok: true };
}

// Per-tab injection lock to prevent concurrent ensureContentScript calls
// from double-injecting when tabs.onActivated and tabs.onUpdated fire near-simultaneously.
const injectionLocks = new Map<number, Promise<boolean>>();

async function ensureContentScript(tabId: number, url: string): Promise<boolean> {
  if (!tabId || !isHttpUrl(url)) return false;

  // If injection is already in-flight for this tab, await the existing promise
  const existing = injectionLocks.get(tabId);
  if (existing) return existing;

  const promise = (async (): Promise<boolean> => {
    try {
      const pingOk = await pingContentScript(tabId);
      if (pingOk) return true;

      const result = await injectIntoTab(tabId);
      return !!result.ok;
    } finally {
      injectionLocks.delete(tabId);
    }
  })();

  injectionLocks.set(tabId, promise);
  return promise;
}

async function maybeAutoInject(tabId: number, url: string): Promise<void> {
  if (!isHttpUrl(url)) return;
  const origin = originFromUrl(url);
  const enabled = await getEnabledByOrigin(origin);
  if (!enabled) return;
  // Host access is required (granted at install time), so no per-origin
  // permission check is needed — executeScript can inject into any http(s)
  // page the user has enabled.
  await ensureContentScript(tabId, url);
}

async function broadcastEnabledToOrigin(origin: string, enabled: boolean, exceptTabId: number | undefined): Promise<void> {
  try {
    const tabs = await getTabsByOrigin(origin);
    // Fan out per-tab work in parallel: each tab's ping→inject + message +
    // icon sequence is independent, so one slow tab cannot serialize the rest.
    await Promise.allSettled(tabs.map(async (t: any) => {
      if (!t.id || t.id === exceptTabId) return;
      try {
        // When (re-)enabling, a tab that never received the content script
        // (e.g. opened in the background while the site was disabled, or
        // enabled from the options page) would silently drop the state update
        // — ensure injection first. Idempotent: ping-then-inject.
        if (enabled && t.url) await ensureContentScript(t.id, t.url);
        await sendTabMessage(t.id, { type: TOC_MESSAGE.UPDATE_ENABLED, enabled } satisfies TocRequest);
        // Update icon for each tab
        await setTabIcon(t.id, enabled, t.url);
      } catch (_) {}
    }));
  } catch (e) {
    console.warn('[toc] broadcastEnabledToOrigin failed:', e, { origin, enabled });
  }
}

// Brief visual feedback when the toolbar icon is clicked on a page the TOC
// cannot run on (chrome://, file://, extension pages, or any page whose URL is
// not readable): flash '!' on that tab's badge for ~1.6s. The clear is
// exception-safe so a closed tab or a rejected API never leaves an unhandled
// rejection (the badge simply stays until the tab is discarded).
async function flashUnsupportedTabBadge(tabId: number): Promise<void> {
  // Color BEFORE text: the badge's first painted frame must already use the
  // muted gray, not the API default (red).
  try {
    await browser.action.setBadgeBackgroundColor({ tabId, color: '#5f6368' });
  } catch (_) {}
  try {
    await browser.action.setBadgeText({ tabId, text: '!' });
  } catch (_) {
    return;
  }
  setTimeout(() => {
    browser.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  }, 1600);
}

async function handleActionClick(tab: any): Promise<void> {
  if (!tab || !tab.id) return;
  // Clear any badge left by a previous unsupported-page flash (its 1.6s clear
  // timer is lost if the SW was evicted first, and badge state survives
  // same-tab navigation) — every click is a self-heal point.
  try { browser.action.setBadgeText({ tabId: tab.id, text: '' }).catch(() => {}); } catch (_) {}
  if (!isHttpUrl(tab.url)) {
    // Unsupported page (or a URL the extension cannot read): say something
    // instead of silently ignoring the click.
    await flashUnsupportedTabBadge(tab.id);
    return;
  }
  const origin = originFromUrl(tab.url);
  const currentlyEnabled = await getEnabledByOrigin(origin);

  if (currentlyEnabled) {
    // Disable: clear the per-site enabled state and tell the content script to
    // clean up. Host access is required (granted at install), so there is no
    // per-origin permission to revoke.
    await setEnabledByOrigin(origin, false);
    await setTabIcon(tab.id, false, tab.url);
    await sendTabMessage(tab.id, { type: TOC_MESSAGE.UPDATE_ENABLED, enabled: false } satisfies TocRequest);
    await broadcastEnabledToOrigin(origin, false, tab.id);
    return;
  }

  // Enable: host access is required (granted at install), so enabling a site
  // needs no permission prompt — just persist state, inject, and broadcast.
  const saved = await setEnabledByOrigin(origin, true);
  if (!saved || !saved.ok) return;
  await setTabIcon(tab.id, true);
  // Inject content script if needed, then tell it to start
  await ensureContentScript(tab.id, tab.url);
  await sendTabMessage(tab.id, { type: TOC_MESSAGE.UPDATE_ENABLED, enabled: true } satisfies TocRequest);
  // Broadcast to other tabs of same origin
  await broadcastEnabledToOrigin(origin, true, tab.id);
}

// Is the sender one of this extension's own pages (the options page) rather
// than a content script? `sender.tab` cannot tell the two apart — an options
// page opened in a tab has a tab too — so look at the sender document's URL:
// only our own pages live under the extension's origin.
function isFromExtensionPage(sender: any): boolean {
  return typeof sender?.url === 'string' && sender.url.startsWith(browser.runtime.getURL(''));
}

let backgroundStarted = false;

function startBackground() {
  // Idempotency guard: defineBackground calls this once per service-worker
  // lifetime, but guard against any future re-entry (a WXT lifecycle hook, a
  // refactor) double-registering every listener — which would make every event
  // fire twice (double injection, double icon updates, duplicate responses).
  if (backgroundStarted) return;
  backgroundStarted = true;

browser.action.onClicked.addListener(handleActionClick);

// Keep the enabled-map read cache in sync with writes from ANY context (this
// SW, the options page, another extension context). onChanged fires after the
// write commits, so the cache always converges to persisted state.
try {
  browser.storage.onChanged.addListener((changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== 'local') return;
    const change = changes && changes[BG_STORAGE_KEYS.SITE_ENABLE_MAP];
    if (!change) return;
    const nv = change.newValue;
    enabledMapGeneration++;
    enabledMapCache = (nv && typeof nv === 'object') ? nv as Record<string, boolean> : {};
  });
} catch (e) {
  console.warn('[toc] storage.onChanged listener failed:', e);
}

browser.tabs.onActivated.addListener(async (activeInfo: { tabId: number; windowId: number }) => {
  try {
    await updateIconForTab(activeInfo.tabId, '');
    // Only auto-inject for enabled sites
    try {
      const tab = await browser.tabs.get(activeInfo.tabId);
      if (tab?.id && tab.url && isHttpUrl(tab.url)) {
        await maybeAutoInject(tab.id, tab.url);
      }
    } catch (_) {}
  } catch (_) {}
});

browser.tabs.onUpdated.addListener((tabId: number, changeInfo: any, tab: any) => {
  if (changeInfo.status === 'complete') {
    updateIconForTab(tabId, tab?.url || changeInfo.url).catch(bgWarn);
    if (tab?.url) maybeAutoInject(tabId, tab.url).catch(bgWarn);
  }
});

browser.tabs.onCreated.addListener((tab: any) => {
  if (tab?.id) updateIconForTab(tab.id, tab.url).catch(bgWarn);
});

// Drop any in-flight injection lock for a closed tab so the entry doesn't
// linger until the SW restarts. (The lock is also cleared in the promise's
// finally when the injection settles, but a tab closed mid-injection keeps the
// map tidy without waiting for that — important for long-lived sessions where
// the SW stays alive.)
browser.tabs.onRemoved.addListener((tabId: number) => {
  injectionLocks.delete(tabId);
});

async function processAllTabs() {
  try {
    const tabs = await browser.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    for (const t of tabs) {
      if (t.id) updateIconForTab(t.id, t.url).catch(bgWarn);
      // Only inject for enabled sites
      if (t.id && t.url && isHttpUrl(t.url)) {
        maybeAutoInject(t.id, t.url).catch(bgWarn);
      }
    }
  } catch (e) {
    console.warn('[toc] processAllTabs failed:', e);
  }
}

async function setGlobalDefaultIcon() {
  try {
    // Opt-in: most tabs/sites are disabled until the user enables them, so the
    // global fallback icon/title reflect disabled. Per-tab icons are set by
    // updateIconForTab.
    await browser.action.setIcon({ path: getIconPathMap(false) });
    await browser.action.setTitle({ title: browser.i18n.getMessage('titleDisabled') || 'Web TOC: Disabled (click to enable)' });
  } catch (e) { console.warn('[toc] setGlobalDefaultIcon failed:', e); }
}

browser.runtime.onInstalled.addListener(async (details: { reason?: string }) => {
  await setGlobalDefaultIcon();
  await processAllTabs();
  // First install: the opt-in model leaves a new user with nothing on screen,
  // so open the page that says how to start (and offers one-click enabling
  // for AI chat sites). Not on updates — those users know the extension.
  if (details && details.reason === 'install') {
    try { await browser.tabs.create({ url: browser.runtime.getURL('/options.html' as any) }); } catch (e) { bgWarn(e); }
  }
});

browser.runtime.onStartup.addListener(async () => {
  await setGlobalDefaultIcon();
  await processAllTabs();
});

setGlobalDefaultIcon().catch(bgWarn);

browser.runtime.onMessage.addListener((msg: TocRequest, sender: any, sendResponse: any) => {
  try {
    if (!msg || !msg.type) { sendResponse?.({ ok: false, reason: 'unknown-type' }); return; }
    // Reject messages from other extensions
    if (sender?.id && sender.id !== browser.runtime.id) {
      sendResponse?.({ ok: false, reason: 'bad-sender' });
      return;
    }
    // All internal messages require same-extension sender
    const requireInternal = (): boolean => {
      if (!sender || sender.id !== browser.runtime.id) {
        sendResponse?.({ ok: false, reason: 'bad-sender' });
        return false;
      }
      return true;
    };
    const senderUrl = (): string => sender?.tab?.url || sender?.url || '';

    if (msg.type === TOC_MESSAGE.ENSURE_ICON) {
      const tabId = sender?.tab?.id;
      const url = senderUrl();
      if (!tabId || !isHttpUrl(url)) { sendResponse?.({ ok: false, reason: 'no-tab' }); return; }
      (async () => {
        try { await updateIconForTab(tabId, url); sendResponse?.({ ok: true }); }
        catch (_) { sendResponse?.({ ok: false }); }
      })();
      return true;
    }
    if (msg.type === TOC_MESSAGE.MUTATE_CONFIG) {
      if (!requireInternal()) return;
      // A content script may only touch the config of its own site. One of the
      // extension's own pages (the options page) has no site and names the
      // pattern — it goes through this same serialized queue instead of writing
      // config storage itself, where it could overwrite a selector another tab
      // is adding at the same moment.
      if (!isFromExtensionPage(sender)) {
        if (!isSameOriginPattern(msg.urlPattern, senderUrl())) { sendResponse?.({ ok: false, reason: 'bad-site' }); return; }
      }
      (async () => {
        try {
          const result = await mutateTocConfigs({
            operation: msg.operation,
            urlPattern: msg.urlPattern,
            selector: msg.selector,
            replace: msg.replace,
            disableChatbot: msg.disableChatbot,
            includeHeadings: msg.includeHeadings
          });
          sendResponse?.(result);
        } catch (_) { sendResponse?.({ ok: false, reason: 'storage-write-failed' }); }
      })();
      return true;
    }
    if (msg.type === TOC_MESSAGE.REMOVE_SITE_ENABLED) {
      if (!requireInternal()) return;
      if (!isFromExtensionPage(sender)) { sendResponse?.({ ok: false, reason: 'bad-sender' }); return; }
      const origin = originFromUrl(String(msg.origin || ''));
      if (!origin || origin === 'null') { sendResponse?.({ ok: false, reason: 'bad-origin' }); return; }
      (async () => {
        try {
          const res = await removeEnabledByOrigin(origin);
          if (!res || !res.ok) { sendResponse?.({ ok: false }); return; }
          await broadcastEnabledToOrigin(origin, false, undefined);
          sendResponse?.({ ok: true });
        } catch (_) { sendResponse?.({ ok: false }); }
      })();
      return true;
    }
    if (msg.type === TOC_MESSAGE.MUTATE_PREFS) {
      if (!requireInternal()) return;
      (async () => {
        try {
          const result = await mutatePrefs(msg.patch);
          sendResponse?.(result);
        } catch (_) { sendResponse?.({ ok: false, reason: 'storage-write-failed' }); }
      })();
      return true;
    }
    if (msg.type === TOC_MESSAGE.IMPORT_DATA) {
      if (!requireInternal()) return;
      if (!isFromExtensionPage(sender)) { sendResponse?.({ ok: false, reason: 'bad-sender' }); return; }
      (async () => {
        try {
          const result = await importBackupData(msg.data);
          if (result.ok) {
            processAllTabs().catch(bgWarn);
          }
          sendResponse?.(result);
        } catch (_) { sendResponse?.({ ok: false, reason: 'storage-write-failed' }); }
      })();
      return true;
    }
    if (msg.type === TOC_MESSAGE.MUTATE_UI_STATE) {
      if (!requireInternal()) return;
      const sourceValidation = validateUiStateMutationSource(msg, senderUrl());
      if (!sourceValidation.ok) { sendResponse?.(sourceValidation); return; }
      (async () => {
        try {
          const result = await mutateUiState({
            operation: msg.operation,
            key: msg.key,
            value: msg.value
          });
          sendResponse?.(result);
        } catch (_) { sendResponse?.({ ok: false, reason: 'storage-write-failed' }); }
      })();
      return true;
    }
    // Content script requests to persist enabled state to storage (e.g. page-side "Close TOC")
    if (msg.type === TOC_MESSAGE.PERSIST_ACTIVE_STATE) {
      if (!requireInternal()) return;
      const tabId = sender?.tab?.id;
      const enabled = !!msg.enabled;
      // WHO asks decides WHICH origin may change:
      //  - a content script: only its own page's origin — the same binding
      //    MUTATE_CONFIG and MUTATE_UI_STATE enforce;
      //  - one of this extension's own pages (the options page): any origin it
      //    can name, because it has no site of its own. An origin that cannot
      //    be resolved is refused ("null" is an opaque origin).
      const fromExtensionPage = isFromExtensionPage(sender);
      let origin: string;
      if (fromExtensionPage) {
        origin = originFromUrl(String(msg.origin || ''));
        if (!origin || origin === 'null') { sendResponse?.({ ok: false, reason: 'bad-origin' }); return; }
      } else {
        const pageOrigin = originFromUrl(senderUrl());
        origin = msg.origin || pageOrigin;
        if (!pageOrigin || origin !== pageOrigin) { sendResponse?.({ ok: false, reason: 'bad-origin' }); return; }
      }
      (async () => {
        try {
          const saved = await setEnabledByOrigin(origin, enabled);
          if (!saved || !saved.ok) {
            sendResponse?.({ ok: false });
            return;
          }
          // Update icon for the source tab
          if (tabId) {
            await setTabIcon(tabId, enabled, senderUrl());
          }
          // Broadcast to other tabs of same origin
          await broadcastEnabledToOrigin(origin, enabled, tabId);
          sendResponse?.({ ok: true });
        } catch (_) {
          sendResponse?.({ ok: false });
        }
      })();
      return true;
    }
    // Unrecognized message type (e.g. content/background version skew) — respond
    // explicitly so the sender's promise resolves with a failure instead of
    // hanging until the message port times out.
    sendResponse?.({ ok: false, reason: 'unknown-type' });
    return;
  } catch (e) {
    console.warn('[toc] onMessage handler failed:', e);
  }
});
}

async function getTabsByOrigin(origin: string): Promise<any[]> {
  const tabs = await browser.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  return tabs.filter((t: any) => t?.url && isHttpUrl(t.url) && originFromUrl(t.url) === origin);
}

export default defineBackground(() => {
  startBackground();
});
