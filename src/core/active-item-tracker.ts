
'use strict';

interface TrackableTocItem {
  el: Element;
  text: string;
  level: number;
}

/**
 * Find the visible item closest to the viewport top using a linear scan.
 * O(n) instead of sort + pick — avoids O(n log n) and intermediate allocations.
 */
function selectActiveItem(visibleTops: Map<TrackableTocItem, number>): TrackableTocItem | null {
  var bestItem: TrackableTocItem | null = null;
  var bestTop = Infinity;
  visibleTops.forEach(function(top, item) {
    if (top < bestTop) {
      bestTop = top;
      bestItem = item;
    }
  });
  return bestItem;
}

function isElementConnected(el: Element | null | undefined): boolean {
  if (!el) return false;
  if (typeof el.isConnected === 'boolean') return el.isConnected;
  try { return typeof document !== 'undefined' && typeof document.contains === 'function' ? document.contains(el) : true; } catch (_) { return false; }
}

/**
 * Compute the current reading-position item directly from live bounding rects.
 * Picks the last connected, non-zero-size item whose top sits at or above the
 * reading threshold (top 35% of viewport). If every measurable item sits below
 * the threshold (e.g. scrolled to the very top above a hero banner), falls back
 * to the first measurable item so the highlight never disappears.
 */
function selectActiveByPosition(items: TrackableTocItem[]): TrackableTocItem | null {
  if (!items || !items.length) return null;
  var vh = (typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 0) ? window.innerHeight : 800;
  var threshold = Math.max(120, Math.round(vh * 0.35));
  var best: TrackableTocItem | null = null;
  var firstMeasurable: TrackableTocItem | null = null;
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    if (!it || !it.el || !isElementConnected(it.el)) continue;
    if (typeof it.el.getBoundingClientRect !== 'function') continue;
    try {
      var rect = it.el.getBoundingClientRect();
      if (!rect || !Number.isFinite(rect.top)) continue;
      // Skip collapsed / hidden zero-box elements when dimensions are reported.
      if (Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width === 0 && rect.height === 0) {
        continue;
      }
      if (!firstMeasurable) firstMeasurable = it;
      if (rect.top <= threshold) {
        best = it;
      }
    } catch (_) {}
  }
  return best || firstMeasurable;
}

export function createActiveItemTracker(options: {
  items?: TrackableTocItem[];
  onChange?: (item: TrackableTocItem | null, index: number) => void;
  isPaused?: () => boolean;
}) {
  options = options || {};
  var items: TrackableTocItem[] = [];
  var onChange: ((item: TrackableTocItem | null, index: number) => void) | null = options.onChange || null;
  var isPaused: (() => boolean) | null = typeof options.isPaused === 'function' ? options.isPaused : null;
  var observer: IntersectionObserver | null = null;
  var observeRaf: number | null = null;
  var processRaf: number | null = null;
  var scrollRaf: number | null = null;
  var scrollListenerAttached = false;
  var windowListenersAttached = false;
  var pendingEntries: IntersectionObserverEntry[] = [];
  var visibleTops = new Map<TrackableTocItem, number>();
  var itemByElement = new Map<Element, TrackableTocItem>();
  var activeItem: TrackableTocItem | null = null;
  var destroyed = false;

  function cancelRaf(id: number | null) {
    if (id == null) return;
    cancelAnimationFrame(id);
  }

  function paused(): boolean {
    try { return !!(isPaused && isPaused()); } catch (_) { return false; }
  }

  /**
   * Resolve an item to its canonical entry in the current `items` array so
   * stale wrapper references from prior rebuilds can never produce index -1.
   */
  function resolveCanonical(item: TrackableTocItem | null): { item: TrackableTocItem; index: number } | null {
    if (!item) return null;
    var idx = items.indexOf(item);
    if (idx >= 0) return { item: item, index: idx };
    if (item.el) {
      var mapped = itemByElement.get(item.el);
      if (mapped) {
        var mappedIdx = items.indexOf(mapped);
        if (mappedIdx >= 0) return { item: mapped, index: mappedIdx };
      }
    }
    return null;
  }

  function notify(nextItem: TrackableTocItem | null, force?: boolean) {
    if (destroyed || paused()) return;
    if (nextItem === null) {
      if (!force && activeItem === null) return;
      activeItem = null;
      if (onChange) onChange(null, -1);
      return;
    }
    var resolved = resolveCanonical(nextItem);
    if (!resolved) return;
    if (!force && resolved.item === activeItem) return;
    activeItem = resolved.item;
    if (onChange) onChange(resolved.item, resolved.index);
  }

  function recompute(force?: boolean) {
    if (destroyed || paused() || !items.length) return;
    var nextItem = selectActiveByPosition(items) || selectActiveItem(visibleTops);
    if (nextItem) notify(nextItem, !!force);
  }

  function onAnyScroll() {
    if (destroyed || scrollRaf != null || !items.length) return;
    scrollRaf = requestAnimationFrame(function() {
      scrollRaf = null;
      if (destroyed || !items.length || paused()) return;
      // Always evaluate live element positions on scroll (capture phase on
      // document catches nested chat/SPA scroll containers as well as window
      // scroll) so stale IO caches or tall elements never lose the highlight.
      var live = selectActiveByPosition(items);
      if (live) notify(live);
    });
  }

  function attachScrollListener() {
    if (destroyed) return;
    if (!scrollListenerAttached) {
      try {
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('scroll', onAnyScroll, { capture: true, passive: true });
          scrollListenerAttached = true;
        }
      } catch (_) {}
    }
    if (!windowListenersAttached) {
      try {
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('scroll', onAnyScroll, { passive: true });
          window.addEventListener('resize', onAnyScroll, { passive: true });
          windowListenersAttached = true;
        }
      } catch (_) {}
    }
  }

  function detachScrollListener() {
    if (scrollListenerAttached) {
      scrollListenerAttached = false;
      try {
        if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
          document.removeEventListener('scroll', onAnyScroll, { capture: true });
        }
      } catch (_) {}
    }
    if (windowListenersAttached) {
      windowListenersAttached = false;
      try {
        if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
          window.removeEventListener('scroll', onAnyScroll);
          window.removeEventListener('resize', onAnyScroll);
        }
      } catch (_) {}
    }
  }

  function disconnectObserver() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    detachScrollListener();
    cancelRaf(observeRaf);
    cancelRaf(processRaf);
    cancelRaf(scrollRaf);
    observeRaf = null;
    processRaf = null;
    scrollRaf = null;
    pendingEntries = [];
    visibleTops.clear();
    itemByElement.clear();
  }

  function processEntries(entries: IntersectionObserverEntry[]) {
    if (destroyed) return;
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      var item = entry && itemByElement.get(entry.target);
      if (!item) continue;
      var connected = isElementConnected(entry.target);
      if (entry.isIntersecting && connected) {
        var top = entry.boundingClientRect && entry.boundingClientRect.top;
        visibleTops.set(item, Number.isFinite(top) ? top : 0);
      } else {
        visibleTops.delete(item);
      }
    }
    if (paused()) return;
    // Prefer live viewport geometry when available (accurate across nested
    // scroll containers and tall chat bubbles); fall back to IO visibleTops
    // when getBoundingClientRect is unavailable (e.g. headless unit mocks).
    var nextItem = selectActiveByPosition(items) || selectActiveItem(visibleTops);
    if (nextItem) notify(nextItem);
  }

  function observeItems(newEls?: (Element | null | false | undefined)[]) {
    if (destroyed) return;
    attachScrollListener();
    if (!observer) {
      observer = new IntersectionObserver(function(entries) {
        if (destroyed) return;
        // Use for-loop instead of push.apply to avoid argument length limits
        for (var i = 0; i < entries.length; i++) {
          pendingEntries.push(entries[i]);
        }
        if (processRaf != null) return;
        processRaf = requestAnimationFrame(function() {
          processRaf = null;
          var batch = pendingEntries;
          pendingEntries = [];
          processEntries(batch);
        });
      }, { root: null, rootMargin: '0px 0px -65% 0px', threshold: 0 });
    }

    // If caller provided specific new elements, only observe those (incremental update)
    if (newEls) {
      for (var j = 0; j < newEls.length; j++) {
        var el = newEls[j];
        if (el && isElementConnected(el)) observer.observe(el);
      }
      return;
    }

    // Full observe — batch into rAF
    observeRaf = requestAnimationFrame(function() {
      observeRaf = null;
      if (destroyed || !observer) return;
      for (var k = 0; k < items.length; k++) {
        var item = items[k];
        if (!item || !item.el) continue;
        if (isElementConnected(item.el)) observer.observe(item.el);
      }
    });
  }

  function setItems(nextItems: TrackableTocItem[]) {
    var previousActiveEl = activeItem && activeItem.el;
    cancelRaf(observeRaf);
    observeRaf = null;
    // Don't clear processRaf — let in-flight processing finish

    var newItems = Array.isArray(nextItems) ? nextItems : [];

    // Diff-based update: unobserve removed elements, migrate visibleTops to
    // the new item objects (preventing stale-object keys that yield index -1),
    // and observe newly added elements.
    if (observer) {
      var capturedObserver = observer;
      var oldElementsByItem = itemByElement;
      var newElementsByItem = new Map<Element, TrackableTocItem>();
      for (var i = 0; i < newItems.length; i++) {
        if (newItems[i] && newItems[i].el) newElementsByItem.set(newItems[i].el, newItems[i]);
      }

      // Unobserve elements that are no longer in the new set
      oldElementsByItem.forEach(function(_item, el) {
        if (!newElementsByItem.has(el)) {
          capturedObserver.unobserve(el);
        }
      });

      // Re-key surviving visibleTops entries to the fresh TocItem objects
      var migratedTops = new Map<TrackableTocItem, number>();
      visibleTops.forEach(function(top, oldItem) {
        if (!oldItem || !oldItem.el) return;
        var fresh = newElementsByItem.get(oldItem.el);
        if (fresh) migratedTops.set(fresh, top);
      });
      visibleTops = migratedTops;

      itemByElement = newElementsByItem;
      items = newItems;

      // Observe newly added elements incrementally
      var addedEls: Element[] = [];
      newElementsByItem.forEach(function(_item, el) {
        if (!oldElementsByItem.has(el)) addedEls.push(el);
      });
      if (addedEls.length > 0) {
        observeItems(addedEls);
      }
    } else {
      // No observer yet — full setup
      items = newItems;
      itemByElement.clear();
      visibleTops.clear();
      pendingEntries = [];
      for (var j = 0; j < items.length; j++) {
        if (items[j] && items[j].el) itemByElement.set(items[j].el, items[j]);
      }
    }

    // Try to preserve the active item across rebuilds to avoid highlight flicker
    if (previousActiveEl) {
      var preserved = itemByElement.get(previousActiveEl);
      if (preserved) {
        activeItem = preserved;
        if (!observer) observeItems(items.map(function(it) { return it && it.el; }).filter(Boolean));
        return;
      }
    }

    // If the previous DOM element was replaced (e.g. virtual scroll or SPA
    // re-mount), immediately resolve the current reading position instead of
    // clearing the highlight to -1.
    var byPos = selectActiveByPosition(items);
    if (byPos) {
      activeItem = byPos;
      if (!paused() && onChange) {
        var byPosIdx = items.indexOf(byPos);
        if (byPosIdx >= 0) onChange(byPos, byPosIdx);
      }
    } else {
      activeItem = null;
      if (onChange) onChange(null, -1);
    }
    if (!observer) observeItems(items.map(function(it) { return it && it.el; }).filter(Boolean));
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    disconnectObserver();
    items = [];
    activeItem = null;
  }

  setItems(options.items || []);

  return {
    destroy: destroy,
    setItems: setItems,
    recompute: recompute
  };
}
