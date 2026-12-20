import { buildTocItems } from '../utils/toc-builder.js';
import { renderEdgeDock } from '../ui/edge-dock.js';
import { createElementPicker, showPickerResult, showScopePickerResult } from '../ui/element-picker.js';
import { renderFloatingPanel } from '../ui/floating-panel.js';
import { siteConfig, saveSelector, saveScopeSelector, updateConfigFromStorage, setOnConfigChanged } from './config-manager.js';
import { createRebuildScheduler } from './rebuild-scheduler.js';
import { createActiveItemTracker } from './active-item-tracker.js';
import { createNavLock, NAV_LOCK_MS } from './nav-lock.js';
import { showToast } from '../utils/toast.js';
import { cleanupOwnedElements, scrollToElement, invalidateScrollCaches } from '../utils/dom-utils.js';
import { cssPathFor, buildPickerSelectors } from '../utils/css-selector.js';
import { synthesizePickerCandidates, synthesizeScopeCandidates } from '../utils/smart-selector.js';
import { hasChatUiSignals } from '../utils/chat-signals.js';
import {
  msg,
  isContextInvalidatedError,
  isExtensionContextInvalidated,
  isTocContentIdentical,
  debug,
} from '../utils/core-utils.js';
import { EXTENSION_OWNER, DEFAULT_PREFS, type TocPrefs } from '../utils/constants.js';
import { TOC_MESSAGE, type TocRequest } from '../shared/messages.js';
import { getTocShadowRootSync } from '../ui/shadow-root.js';

interface TocItem {
  id: string;
  el: Element;
  text: string;
  level: number;
  source?: string;
  _userSelected?: boolean;
}

interface TocMeta {
  truncated: boolean;
  maxItems: number;
  totalCandidates: number;
}

export interface TocAppConfig {
  urlPattern?: string;
  selectors?: Array<{ type: string; expr: string }>;
  scopeSelector?: string;
  maxHeadingLevel?: number;
  __markConfigDirty?: () => void;
}

export interface TocAppOptions {
  prefs?: Partial<TocPrefs>;
  justEnabledByUser?: boolean;
}

const liveRebuilds = new Set<() => unknown>();
setOnConfigChanged(() => {
  liveRebuilds.forEach((fn) => {
    try { fn(); } catch {}
  });
});

const DEFAULT_DOCK_SIDE = 'right';

export function initForConfig(cfg: TocAppConfig, options: TocAppOptions = {}) {
  let currentPrefs: TocPrefs = { ...DEFAULT_PREFS, ...(options.prefs || {}) };
  cfg.maxHeadingLevel = currentPrefs.maxHeadingLevel;

  const persistPrefPatch = (patch: Partial<TocPrefs>) => {
    currentPrefs = { ...currentPrefs, ...patch };
    try {
      chrome?.runtime?.sendMessage?.({
        type: TOC_MESSAGE.MUTATE_PREFS,
        patch: patch as Record<string, unknown>,
      } satisfies TocRequest)?.catch?.(() => {});
    } catch {}
  };

  cleanupOwnedElements(`.toc-edge-dock[data-toc-owner="${EXTENSION_OWNER}"], .toc-floating[data-toc-owner="${EXTENSION_OWNER}"]`);

  let destroyed = false;
  type RebuildStatus = 'ok' | 'fail' | 'halt';

  let buildAbort: AbortController | null = null;
  const buildNow = async (): Promise<{ items: TocItem[]; meta: TocMeta | null } | { aborted: true }> => {
    if (buildAbort) {
      try { buildAbort.abort(); } catch {}
    }
    const ac = new AbortController();
    buildAbort = ac;
    try {
      const res = await buildTocItems(cfg, ac.signal);
      if (res && (res as any).aborted) return { aborted: true };
      if (res && Array.isArray((res as any).items)) return res as { items: TocItem[]; meta: TocMeta | null };
      if (Array.isArray(res)) return { items: res as TocItem[], meta: null };
    } catch (e) {
      console.warn('[toc] buildTocItems error:', e);
    } finally {
      if (buildAbort === ac) buildAbort = null;
    }
    return { items: [], meta: null };
  };

  let items: TocItem[] = [];
  let tocMeta: TocMeta | null = null;
  let dockInstance: ReturnType<typeof renderEdgeDock> | null = null;
  let panelInstance: ReturnType<typeof renderFloatingPanel> | null = null;
  let activeTracker: ReturnType<typeof createActiveItemTracker> | null = null;
  let activeIndex = -1;
  let rebuildScheduler: ReturnType<typeof createRebuildScheduler> | null = null;
  let pickerInstance: ReturnType<typeof createElementPicker> | null = null;
  let rebuildInFlight: Promise<RebuildStatus> | null = null;

  const navLock = createNavLock({
    onUnlock() {
      if (rebuildScheduler?.getPendingRebuild()) {
        rebuildScheduler.setPendingRebuild(true);
      }
      if (!destroyed && !rebuildInFlight) {
        activeTracker?.recompute(true);
      }
    },
  });

  let configDirty = true;
  cfg.__markConfigDirty = () => { configDirty = true; };

  let justEnabledByUser = !!options.justEnabledByUser;
  let autoPeekedOnEmpty = false;

  const hasCustomSelectors = () => {
    const list = Array.isArray(cfg.selectors) ? cfg.selectors : [];
    return list.some((s) => !!(s && s.expr)) || !!(cfg.scopeSelector && cfg.scopeSelector.trim());
  };

  const syncEmptyDockState = () => {
    if (!dockInstance) return;
    const keepReachable = hasCustomSelectors() || justEnabledByUser || hasChatUiSignals();
    dockInstance.setEmptyHidden(!keepReachable);
  };

  const findMatchingActiveIndex = (nextItems: TocItem[], previousItem: TocItem | null, fallbackIndex: number) => {
    if (!nextItems.length || !previousItem) return -1;
    const byElement = nextItems.findIndex((item) => item.el === previousItem.el);
    if (byElement >= 0) return byElement;
    const byText = nextItems.findIndex((item) => item.text === previousItem.text);
    if (byText >= 0) return byText;
    return fallbackIndex >= 0 && fallbackIndex < nextItems.length ? fallbackIndex : -1;
  };

  const syncActiveIndex = (nextIndex: number) => {
    activeIndex = Number.isFinite(nextIndex) && nextIndex >= 0 && nextIndex < items.length ? nextIndex : -1;
    dockInstance?.setActiveIndex(activeIndex);
    panelInstance?.setActiveIndex(activeIndex);
  };

  const syncItemViews = (previousItem: TocItem | null, previousIndex: number) => {
    const nextActiveIndex = findMatchingActiveIndex(items, previousItem, previousIndex);
    dockInstance?.setItems(items);
    activeTracker?.setItems(items);
    syncActiveIndex(nextActiveIndex);
  };

  const rebuildOnce = async (): Promise<RebuildStatus> => {
    if (destroyed) return 'halt';

    if (isExtensionContextInvalidated()) {
      rebuildScheduler?.disconnect();
      const rootScope = getTocShadowRootSync() ?? document;
      if (panelInstance && !rootScope.querySelector(`[data-toc-owner="${EXTENSION_OWNER}"] .toc-ctx-invalidated-notice`)) {
        try {
          const noticeEl = document.createElement('div');
          noticeEl.className = 'toc-ctx-invalidated-notice';
          noticeEl.setAttribute('role', 'alert');
          const noticeSpan = document.createElement('span');
          noticeSpan.textContent = msg('ctxInvalidatedNotice') || 'Extension updated. Please refresh the page.';
          const refreshLink = document.createElement('a');
          refreshLink.className = 'toc-ctx-refresh-link';
          refreshLink.href = '#';
          refreshLink.textContent = msg('ctxInvalidatedRefresh') || 'Refresh';
          refreshLink.addEventListener('click', (ev) => { ev.preventDefault(); location.reload(); }, { once: true });
          noticeEl.append(noticeSpan, document.createTextNode(' '), refreshLink);
          const panelEl = rootScope.querySelector(`.toc-floating[data-toc-owner="${EXTENSION_OWNER}"]`);
          const listEl = panelEl?.querySelector('.toc-list');
          if (listEl?.parentNode) listEl.parentNode.insertBefore(noticeEl, listEl);
        } catch {}
      }
      return 'halt';
    }

    try {
      if (configDirty) {
        await updateConfigFromStorage(cfg);
        configDirty = false;
        syncEmptyDockState();
      }
      if (destroyed) return 'ok';

      const prevItems = items;
      const previousActiveIndex = activeIndex;
      const previousActiveItem = items[activeIndex] || null;
      const buildResult = await buildNow();
      if (!buildResult || 'aborted' in buildResult) return 'ok';

      const newItems = buildResult.items;
      const newMeta = buildResult.meta;
      if (isTocContentIdentical(prevItems, newItems)) return 'ok';

      items = newItems;
      tocMeta = newMeta;
      invalidateScrollCaches();

      if (!panelInstance) {
        syncItemViews(previousActiveItem, previousActiveIndex);
        return 'ok';
      }

      let incrementalDone = false;
      try {
        incrementalDone = panelInstance.updateItems(items, tocMeta);
      } catch {
        incrementalDone = false;
      }

      if (!incrementalDone) {
        let hadFocusInPanel = false;
        try {
          const host = dockInstance?.getPanelHost() || null;
          const rootNode = host?.getRootNode?.() as ShadowRoot | Document | null;
          const activeEl = (rootNode as any)?.activeElement || document.activeElement;
          hadFocusInPanel = !!(host && activeEl && host.contains(activeEl as Node));
        } catch {}
        panelInstance.remove();
        panelInstance = null;
        renderPanelCard({ skipAnimation: true, focusOnOpen: hadFocusInPanel });
      }

      syncItemViews(previousActiveItem, previousActiveIndex);
      return 'ok';
    } catch (e) {
      if (isContextInvalidatedError(e)) {
        debug('[toc] Extension context invalidated, stop TOC operations');
        navLock.unlock();
        items.forEach((it) => { it._userSelected = false; });
        rebuildScheduler?.disconnect();
        return 'halt';
      }
      console.warn('[toc] rebuild failed:', e);
      return 'fail';
    }
  };

  let configRefreshQueued = false;

  const rebuild = (): Promise<RebuildStatus> => {
    if (rebuildInFlight) return rebuildInFlight;
    rebuildInFlight = rebuildOnce()
      .catch((e): RebuildStatus => {
        console.warn('[toc] rebuildOnce threw:', e);
        return 'fail';
      })
      .then((status): RebuildStatus => {
        rebuildInFlight = null;
        rebuildScheduler?.notifySettled(status !== 'fail');
        if (!destroyed && !navLock.isLocked() && items.length > 0) {
          activeTracker?.recompute(activeIndex < 0);
        }
        if (!configRefreshQueued) return status;
        configRefreshQueued = false;
        if (destroyed) return status;
        configDirty = true;
        Promise.resolve().then(() => { void rebuild(); });
        return status;
      });
    return rebuildInFlight;
  };

  const refreshConfig = () => {
    if (destroyed) return Promise.resolve('halt' as RebuildStatus);
    configDirty = true;
    if (rebuildInFlight) configRefreshQueued = true;
    return rebuild();
  };

  liveRebuilds.add(refreshConfig);

  function collectElementsForCss(expr: string): Element[] {
    if (!expr) return [];
    try { return Array.from(document.querySelectorAll(expr)); } catch { return []; }
  }

  function startScopePick() {
    try {
      pickerInstance?.cleanup();
      const existingSelectors = Array.isArray(cfg.selectors) ? cfg.selectors.slice() : [];
      const primaryEls: Element[] = [];
      for (const s of existingSelectors) {
        if (s?.expr) primaryEls.push(...collectElementsForCss(s.expr));
      }

      pickerInstance = createElementPicker(
        (el, meta) => {
          pickerInstance = null;
          let scopeCands = synthesizeScopeCandidates(el, {
            primaryElements: primaryEls,
            userAdjusted: !!meta?.userAdjusted,
          });
          if (!scopeCands.length) {
            const fbPath = cssPathFor(el);
            if (fbPath) scopeCands = [{ selector: fbPath, matchCount: 1, score: 1, kind: 'exact' }];
          }
          if (!scopeCands.length) {
            showToast(msg('errorInvalidSelector'), { type: 'error' });
            return;
          }
          showScopePickerResult(
            scopeCands,
            async (scopeSel, onDone) => {
              try {
                const ok = await saveScopeSelector(scopeSel, cfg);
                if (ok) {
                  justEnabledByUser = false;
                  onDone?.();
                  await rebuild();
                } else {
                  showToast(msg('errorOperationFailed'), { type: 'error' });
                }
              } catch (e) {
                if (!isContextInvalidatedError(e)) debug('[toc] save scope selector failed', e);
              }
            },
            {
              existingSelectors,
              maxHeadingLevel: currentPrefs.maxHeadingLevel,
              onRepick: () => startScopePick(),
            }
          );
        },
        () => { pickerInstance = null; },
        { mode: 'scope' }
      );
    } catch (e) {
      debug('[toc] start scope picker failed:', e);
    }
  }

  function startPick() {
    try {
      pickerInstance?.cleanup();

      const synthesizeForEl = (targetEl: HTMLElement) => {
        const cands = synthesizePickerCandidates(targetEl);
        if (cands.length > 0) return cands;
        const picked = buildPickerSelectors(targetEl);
        const list = picked.primary ? [{ selector: picked.primary, matchCount: 1, kind: 'structural' }] : [];
        if (picked.alt && picked.alt !== picked.primary) {
          list.push({ selector: picked.alt, matchCount: 1, kind: 'exact' });
        }
        return list;
      };

      const openReviewDialog = (session: {
        targetEl: HTMLElement;
        candidates: Array<{ selector: string; matchCount: number; kind?: string }>;
        selector: string;
        scopeSelector: string;
      }) => {
        showPickerResult(
          session.selector,
          async (selector, onDone, pickOpts) => {
            try {
              const success = await saveSelector(selector, cfg, pickOpts);
              if (success) {
                justEnabledByUser = false;
                onDone?.();
                await rebuild();
              } else {
                showToast(msg('errorOperationFailed'), { type: 'error' });
              }
            } catch (e) {
              if (!isContextInvalidatedError(e)) debug('[toc] save selector failed', e);
            }
          },
          {
            candidates: session.candidates,
            altSelector: session.candidates.length > 1 ? session.candidates[1].selector : null,
            scopeSelector: session.scopeSelector,
            maxHeadingLevel: currentPrefs.maxHeadingLevel,
            onPickScope(snap) {
              pickerInstance?.cleanup();
              pickerInstance = createElementPicker(
                (scopeEl, meta) => {
                  pickerInstance = null;
                  const primaryEls = collectElementsForCss(snap.selector || session.selector);
                  const scopeCands = synthesizeScopeCandidates(scopeEl, {
                    primaryElements: primaryEls,
                    userAdjusted: !!meta?.userAdjusted,
                  });
                  const scopeSel = scopeCands[0]?.selector || cssPathFor(scopeEl) || '';
                  openReviewDialog({ ...session, selector: snap.selector || session.selector, scopeSelector: scopeSel });
                },
                () => {
                  pickerInstance = null;
                  openReviewDialog({
                    ...session,
                    selector: snap.selector || session.selector,
                    scopeSelector: snap.scopeSelector,
                  });
                },
                { mode: 'scope' }
              );
            },
            onRepick: () => startPick(),
          }
        );
      };

      pickerInstance = createElementPicker(
        (el) => {
          pickerInstance = null;
          const candidates = synthesizeForEl(el);
          openReviewDialog({
            targetEl: el,
            candidates,
            selector: candidates[0]?.selector || '',
            scopeSelector: cfg.scopeSelector || '',
          });
        },
        () => { pickerInstance = null; },
        { mode: 'primary' }
      );
    } catch (e) {
      debug('[toc] start element picker failed:', e);
    }
  }

  function removePanelCard() {
    if (!panelInstance) return;
    panelInstance.remove();
    panelInstance = null;
  }

  function collapse(opts?: { focus?: boolean }) {
    try {
      if (dockInstance) dockInstance.collapse(opts || {});
      else removePanelCard();
    } catch (e) {
      debug('[toc] collapse failed:', e);
    }
  }

  function renderPanelCard(panelOpts?: { focusOnOpen?: boolean; skipAnimation?: boolean }) {
    if (destroyed || panelInstance || !dockInstance) return panelInstance;
    panelInstance = renderFloatingPanel({
      navLock,
      side: dockInstance.getSide(),
      items,
      onCollapse: () => collapse({ focus: true }),
      getPendingRebuild: () => rebuildScheduler?.getPendingRebuild() ?? false,
      setPendingRebuild: (v) => rebuildScheduler?.setPendingRebuild(v),
      mountTarget: dockInstance.getPanelHost(),
      tocMeta,
      skipAnimation: !!panelOpts?.skipAnimation,
      activeIndex,
      onNavigate: (_item, index) => syncActiveIndex(index),
      focusOnOpen: !!panelOpts?.focusOnOpen,
      pinned: dockInstance.isPinned(),
      onTogglePin: () => dockInstance?.togglePinned(),
      onPick() {
        if (dockInstance?.getMode() === 'peek') dockInstance.collapse();
        startPick();
      },
      onSiteConfig() {
        return siteConfig(cfg, {
          onPick() {
            if (dockInstance?.getMode() === 'peek') dockInstance.collapse();
            startPick();
          },
          onPickScope() {
            if (dockInstance?.getMode() === 'peek') dockInstance.collapse();
            startScopePick();
          },
        });
      },
      onToggleSide: () => dockInstance?.toggleSide(),
      listHidden: dockInstance.isListHidden(),
      onToggleListHidden() {
        if (!dockInstance) return;
        const wasHidden = dockInstance.isListHidden();
        dockInstance.toggleListHidden();
        if (wasHidden) void rebuild();
      },
      panelWidth: currentPrefs.panelWidth,
      onResizeWidth: (width) => persistPrefPatch({ panelWidth: width }),
      promptsOnly: currentPrefs.promptsOnly,
      onTogglePromptsOnly(next) {
        dockInstance?.setPromptsOnly(next);
        persistPrefPatch({ promptsOnly: next });
      },
      draggable: true,
    });
    return panelInstance;
  }

  async function onDockModeChange(next: string, _prev: string, info?: { keyboard?: boolean }) {
    try {
      if (next === 'collapsed') {
        removePanelCard();
        return;
      }
      dockInstance?.setPromptsOnly(currentPrefs.promptsOnly);
      if (panelInstance) {
        panelInstance.setPinned(next === 'pinned');
        return;
      }
      const focusOnOpen = !!info?.keyboard;
      await rebuild();
      if (!dockInstance || dockInstance.getMode() === 'collapsed') return;
      if (!panelInstance) renderPanelCard({ focusOnOpen });
    } catch (e) {
      if (!isContextInvalidatedError(e)) debug('[toc] dock mode update failed:', e);
    }
  }

  const destroy = () => {
    destroyed = true;
    if (buildAbort) {
      try { buildAbort.abort(); } catch {}
      buildAbort = null;
    }
    items = [];
    rebuildInFlight = null;
    configRefreshQueued = false;
    navLock.destroy();
    removePanelCard();
    activeTracker?.destroy();
    activeTracker = null;
    dockInstance?.destroy();
    dockInstance = null;
    rebuildScheduler?.disconnect();
    rebuildScheduler = null;
    pickerInstance?.cleanup();
    pickerInstance = null;
    liveRebuilds.delete(refreshConfig);
  };

  try {
    rebuildScheduler = createRebuildScheduler(rebuild, {
      onConfigDirty: () => { configDirty = true; },
      navLock,
      isRebuildInFlight: () => !!rebuildInFlight,
    });
    rebuildScheduler.start(cfg);

    dockInstance = renderEdgeDock({
      side: currentPrefs.defaultSide || DEFAULT_DOCK_SIDE,
      initialMode: 'collapsed',
      defaultPinned: !!currentPrefs.defaultPinned,
      promptsOnly: !!currentPrefs.promptsOnly,
      items,
      onModeChange: onDockModeChange,
      onListHiddenChange: (hidden) => panelInstance?.setListHidden(hidden),
      onNavigate(item, index) {
        if (!item?.el) return;
        syncActiveIndex(index);
        navLock.lock(NAV_LOCK_MS);
        scrollToElement(item.el);
      },
      onSideChange(nextSide) {
        if (panelInstance && dockInstance?.isPinned()) {
          panelInstance.setSide(nextSide);
        } else {
          removePanelCard();
        }
      },
    });

    activeTracker = createActiveItemTracker({
      items,
      isPaused: () => !!rebuildInFlight || navLock.isLocked(),
      onChange(_item, index) {
        if (!rebuildInFlight && !navLock.isLocked() && index !== activeIndex) syncActiveIndex(index);
      },
    });

    syncActiveIndex(activeIndex);
    syncEmptyDockState();

    const applyPrefs = (nextPrefs: Partial<TocPrefs>) => {
      if (destroyed || !nextPrefs) return;
      const prevMaxLevel = currentPrefs.maxHeadingLevel;
      currentPrefs = { ...currentPrefs, ...nextPrefs };
      cfg.maxHeadingLevel = currentPrefs.maxHeadingLevel;
      dockInstance?.setPromptsOnly(currentPrefs.promptsOnly);
      if (panelInstance) {
        if (typeof currentPrefs.panelWidth === 'number') panelInstance.setPanelWidth(currentPrefs.panelWidth);
        panelInstance.setPromptsOnly(currentPrefs.promptsOnly);
      }
      if (prevMaxLevel !== currentPrefs.maxHeadingLevel) void rebuild();
    };

    rebuild().then(() => {
      if (destroyed) return;
      syncEmptyDockState();
      if (justEnabledByUser && !autoPeekedOnEmpty && items.length === 0 && dockInstance) {
        autoPeekedOnEmpty = true;
        dockInstance.peek({ autoCollapse: false });
      }
    });

    return { rebuild, refreshConfig, applyPrefs, collapse, destroy };
  } catch (e) {
    destroy();
    throw e;
  }
}
