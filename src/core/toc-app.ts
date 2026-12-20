
'use strict';

import { buildTocItems } from '../utils/toc-builder.js';
import { renderEdgeDock } from '../ui/edge-dock.js';
import { createElementPicker, showPickerResult } from '../ui/element-picker.js';
import { renderFloatingPanel } from '../ui/floating-panel.js';
import { siteConfig, saveSelector, updateConfigFromStorage, setOnConfigChanged } from './config-manager.js';
import { createRebuildScheduler } from './rebuild-scheduler.js';
import { createActiveItemTracker } from './active-item-tracker.js';
import { createNavLock, NAV_LOCK_MS } from './nav-lock.js';
import {
  msg,
  showToast,
  cleanupOwnedElements,
  scrollToElement,
  invalidateScrollCaches
} from '../utils/toc-utils.js';
import { buildClassSelector, cssPathFor, buildPickerSelectors } from '../utils/css-selector.js';
import { synthesizePickerCandidates } from '../utils/smart-selector.js';
import { hasChatUiSignals } from '../utils/chat-signals.js';
import {
  isContextInvalidatedError,
  isExtensionContextInvalidated,
  isTocContentIdentical,
  debug
} from '../utils/core-utils.js';
import { EXTENSION_OWNER, DEFAULT_PREFS, type TocPrefs } from '../utils/constants.js';
import { TOC_MESSAGE, type TocRequest } from '../shared/messages.js';
import { getTocShadowRootSync } from '../ui/shadow-root.js';

  /** Navigation lock: prevents IntersectionObserver interference during user scroll navigation. */
  // (createNavLock + NavLock interface now live in ./nav-lock.js)

  // --- Orchestrator types ---

  /** A TOC heading item. `el` is the source heading; the rest is derived state.
   *  Components (dock/panel/tracker) consume subsets of these fields. */
  interface TocItem {
    id: string;
    el: Element;
    text: string;
    level: number;
    source?: string;
    _userSelected?: boolean;
  }

  interface TocMeta { truncated: boolean; maxItems: number; totalCandidates: number; }

  /** Per-site config handed to the orchestrator. `selectors` is normalized to an
   *  array by the time it arrives, but typed optional to match the upstream
   *  config-manager / findMatchingConfig contracts. */
  interface TocAppConfig {
    urlPattern?: string;
    selectors?: Array<{ type: string; expr: string }>;
    includeHeadings?: boolean;
    assistantSelector?: string;
    maxTurns?: number;
    maxHeadingLevel?: number;
    __markConfigDirty?: () => void;
  }

  interface TocAppOptions {
    prefs?: Partial<TocPrefs>;
    /** True when the user just clicked the toolbar icon to enable this tab. */
    justEnabledByUser?: boolean;
  }

  // Live rebuild callbacks for all active instances. A single module-level
  // fan-out callback is registered once; each initForConfig adds its own
  // config refresh and destroy() removes it. This survives any destroy/reinit
  // interleaving (e.g. a rapid disable → re-enable, or a reinject racing the
  // prior destroy) without one instance clobbering another's hook.
  var liveRebuilds = new Set<() => unknown>();
  setOnConfigChanged(function() { liveRebuilds.forEach(function(fn) { try { fn(); } catch (_) {} }); });

  // Where the dock sits before it has restored its saved position. The side is
  // a per-host preference the dock itself saves (tocBadgePosMap.anchorX) and
  // restores when it is created — it is not part of the site config.
  const DEFAULT_DOCK_SIDE = 'right';

export function initForConfig(cfg: TocAppConfig, options: TocAppOptions) {
    options = options || {};
    var basePrefs: TocPrefs = typeof DEFAULT_PREFS !== 'undefined'
      ? Object.assign({}, DEFAULT_PREFS)
      : { theme: 'system', defaultSide: 'right', maxHeadingLevel: 6, panelWidth: 320, promptsOnly: false, defaultPinned: false };
    var currentPrefs: TocPrefs = Object.assign({}, basePrefs, options.prefs || {});
    cfg.maxHeadingLevel = currentPrefs.maxHeadingLevel;

    var persistPrefPatch = function(patch: Partial<TocPrefs>) {
      currentPrefs = Object.assign({}, currentPrefs, patch);
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage && typeof TOC_MESSAGE !== 'undefined') {
          chrome.runtime.sendMessage(
            { type: TOC_MESSAGE.MUTATE_PREFS, patch: patch as Record<string, unknown> } satisfies TocRequest,
            function() { void chrome.runtime.lastError; }
          );
        }
      } catch (_) {}
    };

    // Clean up any existing TOC elements from previous instances (e.g., after extension restart)
    cleanupOwnedElements('.toc-edge-dock[data-toc-owner="' + EXTENSION_OWNER + '"], .toc-floating[data-toc-owner="' + EXTENSION_OWNER + '"]');

    var destroyed = false;

    /** Rebuild outcome, consumed by the rebuild scheduler's circuit breaker:
     *  'ok' — completed (including no-op/aborted/skipped-identical builds)
     *  'fail' — a build error was caught and logged (breaker counts these)
     *  'halt' — instance torn down or extension context invalidated (never
     *  counted as a failure; the scheduler is disconnected by these paths) */
    type RebuildStatus = 'ok' | 'fail' | 'halt';

    // AbortController for the in-flight build: a newer build or dispose aborts
    // the previous chunked build so stale results are never rendered (e.g. a
    // build started on page A doesn't finish and render after navigating to B).
    var buildAbort: AbortController | null = null;
    var buildNow = async function (): Promise<{ items: TocItem[]; meta: TocMeta | null } | { aborted: true }> {
      if (buildAbort) { try { buildAbort.abort(); } catch (_) {} }
      var ac = new AbortController();
      buildAbort = ac;
      try {
        var res = await buildTocItems(cfg, ac.signal);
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

    // Seed empty: the first (async, chunked) build is triggered below once the
    // dock and observers are wired. A collapsed empty dock briefly shows before
    // items land — the same state as a page with no headings.
    var items: TocItem[] = [];
    var tocMeta: TocMeta | null = null;
    var dockInstance: ReturnType<typeof renderEdgeDock> | null = null;
    var panelInstance: ReturnType<typeof renderFloatingPanel> | null = null;
    var activeTracker: ReturnType<typeof createActiveItemTracker> | null = null;
    var activeIndex = -1;
    var rebuildScheduler: ReturnType<typeof createRebuildScheduler> | null = null;
    var pickerInstance: ReturnType<typeof createElementPicker> | null = null;
    var rebuildInFlight: Promise<RebuildStatus> | null = null;
    var navLock = createNavLock({
      onUnlock: function() {
        // When the nav lock releases, retry a rebuild that was parked while the
        // user was navigating — so the TOC doesn't wait for the next external
        // mutation/event to refresh. Only flush when a rebuild is actually
        // pending (parked by attemptRebuild while the lock was held).
        // setPendingRebuild(true) is NOT a no-op — it forces attemptRebuild —
        // so without this guard every TOC-item click would trigger a full
        // rebuild ~1s later even when nothing changed.
        if (rebuildScheduler && rebuildScheduler.getPendingRebuild && rebuildScheduler.getPendingRebuild()) {
          rebuildScheduler.setPendingRebuild(true);
        }
      }
    });
    var configDirty = true; // true on init so first rebuild reads from storage
    cfg.__markConfigDirty = function() { configDirty = true; };

    var justEnabledByUser = !!(options && options.justEnabledByUser);
    var autoPeekedOnEmpty = false;

    // True when the user has explicitly configured selectors for this site.
    // Sites without custom selectors hide the dock while empty — UNLESS the
    // user just clicked the toolbar icon to enable this tab OR the page shows
    // chat UI signals (input + send button), so unrecognized AI chat sites
    // always keep the dock & "Pick element" CTA reachable.
    var hasCustomSelectors = function() {
      var list = Array.isArray(cfg.selectors) ? cfg.selectors : [];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].expr) return true;
      }
      return false;
    };

    var syncEmptyDockState = function() {
      if (dockInstance && dockInstance.setEmptyHidden) {
        var chatSignals = typeof hasChatUiSignals === 'function' ? !!hasChatUiSignals() : false;
        var keepReachable = hasCustomSelectors() || justEnabledByUser || chatSignals;
        dockInstance.setEmptyHidden(!keepReachable);
      }
    };

    var findMatchingActiveIndex = function(nextItems: TocItem[], previousItem: TocItem | null, fallbackIndex: number) {
      if (!nextItems || !nextItems.length || !previousItem) return -1;
      var byElement = nextItems.findIndex(function(item) { return item.el === previousItem.el; });
      if (byElement >= 0) return byElement;
      var byText = nextItems.findIndex(function(item) { return item.text === previousItem.text; });
      if (byText >= 0) return byText;
      return fallbackIndex >= 0 && fallbackIndex < nextItems.length ? fallbackIndex : -1;
    };

    var syncActiveIndex = function(nextIndex: number) {
      activeIndex = Number.isFinite(nextIndex) && nextIndex >= 0 && nextIndex < items.length ? nextIndex : -1;
      if (dockInstance && dockInstance.setActiveIndex) dockInstance.setActiveIndex(activeIndex);
      if (panelInstance && panelInstance.setActiveIndex) panelInstance.setActiveIndex(activeIndex);
    };

    var syncItemViews = function(previousItem: TocItem | null, previousIndex: number) {
      var nextActiveIndex = findMatchingActiveIndex(items, previousItem, previousIndex);
      if (dockInstance && dockInstance.setItems) dockInstance.setItems(items);
      if (activeTracker && activeTracker.setItems) activeTracker.setItems(items);
      syncActiveIndex(nextActiveIndex);
    };

    var rebuildOnce = async function(): Promise<RebuildStatus> {
      if (destroyed) return 'halt';

      // Early exit: if extension context is invalidated, stop all rebuilds
      if (isExtensionContextInvalidated()) {
        if (rebuildScheduler && rebuildScheduler.disconnect) {
          rebuildScheduler.disconnect();
        }
        // Show notice on existing panel
        if (panelInstance && !(getTocShadowRootSync() ?? document).querySelector('[data-toc-owner="' + EXTENSION_OWNER + '"] .toc-ctx-invalidated-notice')) {
          try {
            var noticeEl = document.createElement('div');
            noticeEl.className = 'toc-ctx-invalidated-notice';
            noticeEl.setAttribute('role', 'alert');
            var noticeSpan = document.createElement('span');
            noticeSpan.textContent = msg('ctxInvalidatedNotice') || 'Extension updated. Please refresh the page.';

            var refreshLink = document.createElement('a');
            refreshLink.className = 'toc-ctx-refresh-link';
            refreshLink.href = '#';
            refreshLink.textContent = msg('ctxInvalidatedRefresh') || 'Refresh';
            refreshLink.addEventListener('click', function(ev) {
              ev.preventDefault();
              location.reload();
            }, { once: true });

            noticeEl.appendChild(noticeSpan);
            noticeEl.appendChild(document.createTextNode(' '));
            noticeEl.appendChild(refreshLink);
            var panelEl = (getTocShadowRootSync() ?? document).querySelector('.toc-floating[data-toc-owner="' + EXTENSION_OWNER + '"]');
            var listEl = panelEl && panelEl.querySelector('.toc-list');
            if (listEl && listEl.parentNode) listEl.parentNode.insertBefore(noticeEl, listEl);
          } catch (_) {}
        }
        return 'halt';
      }

      try {
        if (configDirty) {
          await updateConfigFromStorage(cfg);
          configDirty = false;
          // Selector set may have changed — recompute whether an empty TOC
          // should hide the dock.
          syncEmptyDockState();
        }
        if (destroyed) return 'ok';

        var prevItems = items;
        var previousActiveIndex = activeIndex;
        var previousActiveItem = items[activeIndex] || null;
        var buildResult = await buildNow();
        if (!buildResult || 'aborted' in buildResult) {
          // A newer build superseded this one — leave items untouched.
          return 'ok';
        }
        var newItems = buildResult.items;
        var newMeta = buildResult.meta;

        // Skip rebuild if content is identical
        if (isTocContentIdentical(prevItems, newItems)) return 'ok';

        items = newItems;
        tocMeta = newMeta;

        // Invalidate scroll caches since the DOM may have changed layout
        invalidateScrollCaches();

        // No panel yet: update in-memory items so next expand is fresh, but skip full UI rebuild.
        if (!panelInstance) {
          syncItemViews(previousActiveItem, previousActiveIndex);
          return 'ok';
        }

        var incrementalDone = false;

        if (panelInstance && panelInstance.updateItems) {
          try {
            incrementalDone = panelInstance.updateItems(items, tocMeta);
          } catch (_) {
            incrementalDone = false;
          }
        }

        if (!incrementalDone) {
          var hadFocusInPanel = false;
          try {
            var host = dockInstance && dockInstance.getPanelHost ? dockInstance.getPanelHost() : null;
            var rootNode = host && host.getRootNode ? (host.getRootNode() as ShadowRoot | Document) : null;
            var activeEl = (rootNode && (rootNode as any).activeElement) || document.activeElement;
            hadFocusInPanel = !!(host && activeEl && host.contains && host.contains(activeEl as Node));
          } catch (_) {}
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
          items.forEach(function(it) { it._userSelected = false; });
          if (rebuildScheduler && rebuildScheduler.disconnect) {
            rebuildScheduler.disconnect();
          }
          return 'halt';
        }
        console.warn('[toc] rebuild failed:', e);
        return 'fail';
      }
    };

    // Set when a config refresh lands while a rebuild is in flight: that rebuild
    // may have read the selectors before the change, so exactly one follow-up runs.
    var configRefreshQueued = false;

    var rebuild = function(): Promise<RebuildStatus> {
      if (rebuildInFlight) return rebuildInFlight;
      // Never reject: casual await sites abound. Failures resolve as 'fail'
      // so the rebuild scheduler's circuit breaker can count them — a
      // rejected promise here is what silently killed the breaker before.
      rebuildInFlight = rebuildOnce().catch(function(e): RebuildStatus {
        console.warn('[toc] rebuildOnce threw:', e);
        return 'fail';
      }).then(function(status): RebuildStatus {
        rebuildInFlight = null;
        // Tell the scheduler this rebuild is over: a request that arrived while
        // it ran (a panel flush after a navigation) could only be parked, since
        // this is not a rebuild the scheduler started itself.
        if (rebuildScheduler && rebuildScheduler.notifySettled) rebuildScheduler.notifySettled(status !== 'fail');
        if (!configRefreshQueued) return status;
        configRefreshQueued = false;
        if (destroyed) return status;
        // The rebuild that just finished cleared configDirty AFTER the refresh
        // set it, and may have built on the stale selectors it read before the
        // change — the follow-up has to read the config again.
        configDirty = true;
        // Deferred, so the follow-up never starts inside this continuation.
        Promise.resolve().then(function() { rebuild(); });
        return status;
      });
      return rebuildInFlight;
    };

    var refreshConfig = function() {
      if (destroyed) return Promise.resolve('halt' as RebuildStatus);
      configDirty = true;
      // Joining the in-flight rebuild alone would lose the change: it may already
      // be past its config read. Queue one follow-up for when it finishes.
      if (rebuildInFlight) configRefreshQueued = true;
      return rebuild();
    };

    // Register this instance's config refresh with the module-level config-change
    // fan-out. refreshConfig, not rebuild: the fan-out IS a config change, and it
    // must not be lost by joining a rebuild that is already in flight.
    liveRebuilds.add(refreshConfig);

    function startPick() {
      try {
        if (pickerInstance && pickerInstance.cleanup) {
          pickerInstance.cleanup();
        }

        var existingCustomCount = (Array.isArray(cfg.selectors) ? cfg.selectors : []).filter(function(s) {
          return !!(s && s.expr);
        }).length;

        var synthesizeForEl = function(targetEl: HTMLElement, negatives: HTMLElement[]) {
          if (typeof synthesizePickerCandidates === 'function') {
            var cands = synthesizePickerCandidates(targetEl, { negatives: negatives });
            if (cands && cands.length > 0) return cands;
          }
          var fallbackSel = '';
          var fallbackAlt: string | null = null;
          if (typeof buildPickerSelectors === 'function') {
            var picked = buildPickerSelectors(targetEl);
            fallbackSel = picked.primary;
            fallbackAlt = picked.alt;
          } else {
            var cls = buildClassSelector(targetEl);
            if (cls && targetEl && targetEl.tagName) fallbackSel = String(targetEl.tagName).toLowerCase() + cls;
            if (!fallbackSel) fallbackSel = cssPathFor(targetEl);
          }
          var list = fallbackSel ? [{ selector: fallbackSel, matchCount: 1, kind: 'structural' }] : [];
          if (fallbackAlt && fallbackAlt !== fallbackSel) {
            list.push({ selector: fallbackAlt, matchCount: 1, kind: 'exact' });
          }
          return list;
        };

        var openReviewDialog = function(session: {
          targetEl: HTMLElement;
          negatives: HTMLElement[];
          candidates: Array<{ selector: string; matchCount: number; kind?: string }>;
          selector: string;
          includeHeadings: boolean;
          assistantSelector: string;
          urlPattern: string;
        }) {
          showPickerResult(session.selector, async function(selector: string, onDone?: () => void, pickOpts?: { includeHeadings: boolean; replace?: boolean; assistantSelector?: string | null; urlPattern?: string }) {
            try {
              var success = await saveSelector(selector, cfg, pickOpts);
              if (success) {
                justEnabledByUser = false;
                onDone && onDone();
                await rebuild();
              } else {
                showToast(msg('errorOperationFailed'), { type: 'error' });
              }
            } catch (e) {
              if (!isContextInvalidatedError(e)) {
                debug('[toc] save selector failed', e);
              }
            }
          }, {
            candidates: session.candidates,
            altSelector: session.candidates.length > 1 ? session.candidates[1].selector : null,
            includeHeadings: session.includeHeadings,
            assistantSelector: session.assistantSelector,
            urlPattern: session.urlPattern,
            maxHeadingLevel: currentPrefs.maxHeadingLevel,
            existingSelectorCount: existingCustomCount,
            negativeCount: session.negatives.length,
            onExcludeNegative: function(snap) {
              if (pickerInstance && pickerInstance.cleanup) pickerInstance.cleanup();
              pickerInstance = createElementPicker(function(negEl) {
                pickerInstance = null;
                var nextNegs = session.negatives.concat([negEl]);
                var nextCands = typeof synthesizePickerCandidates === 'function'
                  ? synthesizePickerCandidates(session.targetEl, { negatives: nextNegs })
                  : [];
                if (!nextCands || nextCands.length === 0) {
                  var noDiff = msg('pickerNoDifferentiator');
                  showToast((noDiff && noDiff !== 'pickerNoDifferentiator') ? noDiff : 'Could not separate that element automatically. Try Advanced options.', { type: 'error' });
                  openReviewDialog(Object.assign({}, session, {
                    selector: snap.selector || session.selector,
                    includeHeadings: snap.includeHeadings,
                    assistantSelector: snap.assistantSelector,
                    urlPattern: snap.urlPattern
                  }));
                  return;
                }
                openReviewDialog({
                  targetEl: session.targetEl,
                  negatives: nextNegs,
                  candidates: nextCands,
                  selector: nextCands[0].selector,
                  includeHeadings: snap.includeHeadings,
                  assistantSelector: snap.assistantSelector,
                  urlPattern: snap.urlPattern
                });
              }, function() {
                pickerInstance = null;
                openReviewDialog(Object.assign({}, session, {
                  selector: snap.selector || session.selector,
                  includeHeadings: snap.includeHeadings,
                  assistantSelector: snap.assistantSelector,
                  urlPattern: snap.urlPattern
                }));
              }, { mode: 'exclude' });
            },
            onClearNegatives: function(snap) {
              var resetCands = synthesizeForEl(session.targetEl, []);
              openReviewDialog({
                targetEl: session.targetEl,
                negatives: [],
                candidates: resetCands,
                selector: (resetCands[0] && resetCands[0].selector) || session.selector,
                includeHeadings: snap.includeHeadings,
                assistantSelector: snap.assistantSelector,
                urlPattern: snap.urlPattern
              });
            },
            onPickAssistant: function(snap) {
              if (pickerInstance && pickerInstance.cleanup) pickerInstance.cleanup();
              pickerInstance = createElementPicker(function(aiEl) {
                pickerInstance = null;
                // Contrast against the picked user prompt so the AI reply selector never hits user bubbles
                var aiCands = typeof synthesizePickerCandidates === 'function'
                  ? synthesizePickerCandidates(aiEl, { negatives: [session.targetEl] })
                  : synthesizeForEl(aiEl, []);
                var aiSel = (aiCands && aiCands[0] && aiCands[0].selector) || '';
                if (!aiSel) {
                  var fb = buildPickerSelectors(aiEl);
                  aiSel = fb.primary || cssPathFor(aiEl);
                }
                openReviewDialog(Object.assign({}, session, {
                  selector: snap.selector || session.selector,
                  includeHeadings: true,
                  assistantSelector: aiSel,
                  urlPattern: snap.urlPattern
                }));
              }, function() {
                pickerInstance = null;
                openReviewDialog(Object.assign({}, session, {
                  selector: snap.selector || session.selector,
                  includeHeadings: snap.includeHeadings,
                  assistantSelector: snap.assistantSelector,
                  urlPattern: snap.urlPattern
                }));
              }, { mode: 'assistant' });
            },
            onRepick: function() {
              startPick();
            }
          });
        };

        pickerInstance = createElementPicker(function(el) {
          pickerInstance = null;
          var candidates = synthesizeForEl(el, []);
          var primarySel = (candidates[0] && candidates[0].selector) || '';
          var chatSignalsNow = typeof hasChatUiSignals === 'function' ? !!hasChatUiSignals() : false;
          var defaultIncludeHeadings = existingCustomCount > 0
            ? !!cfg.includeHeadings
            : (!!cfg.includeHeadings || chatSignalsNow);
          openReviewDialog({
            targetEl: el,
            negatives: [],
            candidates: candidates,
            selector: primarySel,
            includeHeadings: defaultIncludeHeadings,
            assistantSelector: cfg.assistantSelector || '',
            urlPattern: cfg.urlPattern || ''
          });
        }, function() {
          // canceled
          pickerInstance = null;
        }, { mode: 'primary' });
      } catch (e) {
        debug('[toc] start element picker failed:', e);
      }
    }

    function removePanelCard() {
      if (!panelInstance) return;
      panelInstance.remove();
      panelInstance = null;
    }

    function renderPanelCard(panelOpts?: { focusOnOpen?: boolean; skipAnimation?: boolean }) {
      if (destroyed || panelInstance) return panelInstance;
      if (!dockInstance) return panelInstance;
      panelInstance = renderFloatingPanel({
        navLock: navLock,
        // The panel opens from wherever the dock is now.
        side: dockInstance.getSide(),
        items: items,
        onCollapse: function() { collapse({ focus: true }); },
        getPendingRebuild: rebuildScheduler ? rebuildScheduler.getPendingRebuild : function() { return false; },
        setPendingRebuild: rebuildScheduler ? rebuildScheduler.setPendingRebuild : function() {},
        mountTarget: dockInstance.getPanelHost(),
        tocMeta: tocMeta,
        skipAnimation: !!(panelOpts && panelOpts.skipAnimation),
        activeIndex: activeIndex,
        onNavigate: function(_item, index) { syncActiveIndex(index); },
        focusOnOpen: !!(panelOpts && panelOpts.focusOnOpen),
        pinned: dockInstance.isPinned(),
        onTogglePin: function() {
          if (dockInstance) dockInstance.togglePinned();
        },
        onRefresh: rebuild,
        onPick: function() {
          if (dockInstance && dockInstance.getMode() === 'peek') dockInstance.collapse();
          startPick();
        },
        onSiteConfig: function() {
          return siteConfig(cfg, {
            onPick: function() {
              if (dockInstance && dockInstance.getMode() === 'peek') dockInstance.collapse();
              startPick();
            }
          });
        },
        onToggleSide: function() {
          if (dockInstance && dockInstance.toggleSide) dockInstance.toggleSide();
        },
        listHidden: !!(dockInstance.isListHidden && dockInstance.isListHidden()),
        onToggleListHidden: function() {
          if (dockInstance && dockInstance.toggleListHidden) dockInstance.toggleListHidden();
        },
        panelWidth: currentPrefs.panelWidth,
        onResizeWidth: function(width) {
          persistPrefPatch({ panelWidth: width });
        },
        promptsOnly: currentPrefs.promptsOnly,
        onTogglePromptsOnly: function(next) {
          if (dockInstance && dockInstance.setPromptsOnly) dockInstance.setPromptsOnly(next);
          persistPrefPatch({ promptsOnly: next });
        },
        onLoadAllTurns: function() {
          cfg.maxTurns = 1000;
          void rebuild();
        },
        draggable: true
      });
      return panelInstance;
    }

    async function onDockModeChange(next: string, prev: string, info?: { keyboard?: boolean }) {
      try {
        if (next === 'collapsed') {
          pendingFocusPanel = false;
          removePanelCard();
          return;
        }

        // Toggling between hover peek and pinned keeps the existing panel card
        // mounted (preserving scroll position) and syncs the pin state.
        if (dockInstance && dockInstance.setPromptsOnly && typeof currentPrefs.promptsOnly === 'boolean') {
          dockInstance.setPromptsOnly(currentPrefs.promptsOnly);
        }
        if (panelInstance) {
          panelInstance.setPinned(next === 'pinned');
          return;
        }

        // When expanded via keyboard or programmatic focus, move focus into the
        // panel (a11y). Hover expansion never steals focus.
        var focusOnOpen = !!(info && info.keyboard) || pendingFocusPanel;
        pendingFocusPanel = false;
        await rebuild();
        if (!dockInstance || dockInstance.getMode() === 'collapsed') return;
        if (!panelInstance) renderPanelCard({ focusOnOpen: focusOnOpen });
      } catch (e) {
        if (!isContextInvalidatedError(e)) {
          debug('[toc] dock mode update failed:', e);
        }
      }
    }

    function collapse(opts?: { focus?: boolean }) {
      try {
        if (dockInstance) dockInstance.collapse(opts || {});
        else removePanelCard();
      } catch (e) {
        debug('[toc] collapse failed:', e);
      }
    }

    // Set by expand({ focus }) for the next panel the dock opens (see
    // onDockModeChange); cleared when the dock collapses.
    var pendingFocusPanel = false;

    async function expand(opts?: { autoCollapse?: boolean; focus?: boolean }) {
      try {
        if (opts && opts.focus) {
          // Already open: focus now. Otherwise the panel that is about to render takes it.
          if (panelInstance) panelInstance.focusActive();
          else pendingFocusPanel = true;
        }
        if (dockInstance) dockInstance.peek(opts || {});
      } catch (e) {
        if (!isContextInvalidatedError(e)) {
          debug('[toc] expand failed:', e);
        }
      }
    }

    var destroy = function() {
      destroyed = true;
      if (buildAbort) { try { buildAbort.abort(); } catch (_) {} buildAbort = null; }
      items = [];
      rebuildInFlight = null;
      configRefreshQueued = false;
      navLock.destroy();
      removePanelCard();
      if (activeTracker && activeTracker.destroy) activeTracker.destroy();
      activeTracker = null;
      if (dockInstance) dockInstance.destroy();
      dockInstance = null;
      if (rebuildScheduler && rebuildScheduler.disconnect) rebuildScheduler.disconnect();
      rebuildScheduler = null;
      if (pickerInstance && pickerInstance.cleanup) {
        pickerInstance.cleanup();
      }
      pickerInstance = null;
      // Remove this instance's rebuild from the config-change fan-out. Other
      // live instances (if any) keep receiving notifications; reinit re-adds.
      liveRebuilds.delete(refreshConfig);
    };

    try {
      rebuildScheduler = createRebuildScheduler(rebuild, {
        onConfigDirty: function() { configDirty = true; },
        navLock: navLock,
        // Lets the scheduler park a request that lands during a rebuild this
        // instance started directly (hover-expand, Refresh, a config change).
        isRebuildInFlight: function() { return !!rebuildInFlight; }
      });
      rebuildScheduler.start(cfg);
      dockInstance = renderEdgeDock({
        side: currentPrefs.defaultSide || DEFAULT_DOCK_SIDE,
        initialMode: 'collapsed',
        defaultPinned: !!currentPrefs.defaultPinned,
        promptsOnly: !!currentPrefs.promptsOnly,
        items: items,
        onModeChange: onDockModeChange,
        onListHiddenChange: function(hidden) {
          if (panelInstance && panelInstance.setListHidden) {
            panelInstance.setListHidden(hidden);
          }
        },
        onNavigate: function(item, index) {
          if (!item || !item.el) return;
          syncActiveIndex(index);
          navLock.lock(NAV_LOCK_MS);
          scrollToElement(item.el);
        },
        onSideChange: function(nextSide) {
          if (panelInstance && dockInstance && dockInstance.isPinned()) {
            panelInstance.setSide(nextSide);
          } else {
            removePanelCard();
          }
        }
      });
      activeTracker = createActiveItemTracker({
        items: items,
        onChange: function(_item, index) {
          if (!rebuildInFlight && !navLock.isLocked()) syncActiveIndex(index);
        }
      });
      syncActiveIndex(activeIndex);
      syncEmptyDockState();

      var applyPrefs = function(nextPrefs: Partial<TocPrefs>) {
        if (destroyed || !nextPrefs) return;
        var prevMaxLevel = currentPrefs.maxHeadingLevel;
        currentPrefs = Object.assign({}, currentPrefs, nextPrefs);
        cfg.maxHeadingLevel = currentPrefs.maxHeadingLevel;
        if (dockInstance && dockInstance.setPromptsOnly && typeof currentPrefs.promptsOnly === 'boolean') {
          dockInstance.setPromptsOnly(currentPrefs.promptsOnly);
        }
        if (panelInstance) {
          if (panelInstance.setPanelWidth && typeof currentPrefs.panelWidth === 'number') {
            panelInstance.setPanelWidth(currentPrefs.panelWidth);
          }
          if (panelInstance.setPromptsOnly && typeof currentPrefs.promptsOnly === 'boolean') {
            panelInstance.setPromptsOnly(currentPrefs.promptsOnly);
          }
        }
        if (prevMaxLevel !== currentPrefs.maxHeadingLevel) {
          void rebuild();
        }
      };

      // Kick off the first (async, chunked) build now that the dock, scheduler
      // and active-item tracker are wired. rebuild() dedupes via rebuildInFlight.
      rebuild().then(function() {
        if (destroyed) return;
        syncEmptyDockState();
        // If the user explicitly clicked the toolbar icon on a page with 0 items
        // (e.g. an unrecognized AI chat window), peek the panel once so they see
        // the empty-state "Pick elements" button immediately instead of silence.
        if (justEnabledByUser && !autoPeekedOnEmpty && items.length === 0 && dockInstance) {
          autoPeekedOnEmpty = true;
          dockInstance.peek({ autoCollapse: false });
        }
      });

      return {
        rebuild: rebuild,
        refreshConfig: refreshConfig,
        applyPrefs: applyPrefs,
        collapse: collapse,
        expand: expand,
        destroy: destroy
      };
    } catch (e) {
      destroy();
      throw e;
    }
  }
