
'use strict';

/**
 * Find the visible item closest to the viewport top using a linear scan.
 * O(n) instead of sort + pick — avoids O(n log n) and intermediate allocations.
 */
function selectActiveItem(visibleTops: Map<{ el: Element; text: string; level: number }, number>): { el: Element; text: string; level: number } | null {
  var bestItem: { el: Element; text: string; level: number } | null = null;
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
 * Fallback reading-position selector when IntersectionObserver has no item in
 * the top viewport band (e.g. scrolling UP into a long section whose heading is
 * above the viewport, or opening a page mid-scroll). Picks the last connected
 * item whose top sits at or above the reading threshold.
 */
function selectActiveByPosition(items: Array<{ el: Element; text: string; level: number }>): { el: Element; text: string; level: number } | null {
  if (!items || !items.length) return null;
  var vh = (typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 0) ? window.innerHeight : 800;
  var threshold = Math.max(120, Math.round(vh * 0.35));
  var best: { el: Element; text: string; level: number } | null = null;
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    if (!it || !it.el || !isElementConnected(it.el)) continue;
    if (typeof it.el.getBoundingClientRect !== 'function') continue;
    try {
      var rect = it.el.getBoundingClientRect();
      if (rect && Number.isFinite(rect.top) && rect.top <= threshold) {
        best = it;
      } else if (rect && Number.isFinite(rect.top) && rect.top > threshold && best) {
        break;
      }
    } catch (_) {}
  }
  return best;
}

export function createActiveItemTracker(options: { items?: Array<{ el: Element; text: string; level: number }>; onChange?: (item: { el: Element; text: string; level: number } | null, index: number) => void }) {
  options = options || {};
  var items: Array<{ el: Element; text: string; level: number }> = [];
  var onChange: ((item: { el: Element; text: string; level: number } | null, index: number) => void) | null = options.onChange || null;
  var observer: IntersectionObserver | null = null;
  var observeRaf: number | null = null;
  var processRaf: number | null = null;
  var scrollRaf: number | null = null;
  var scrollListenerAttached = false;
  var pendingEntries: IntersectionObserverEntry[] = [];
  var visibleTops = new Map<{ el: Element; text: string; level: number }, number>();
  var itemByElement = new Map<Element, { el: Element; text: string; level: number }>();
  var activeItem: { el: Element; text: string; level: number } | null = null;
  var destroyed = false;

  function cancelRaf(id: number | null) {
    if (id == null) return;
    cancelAnimationFrame(id);
  }

  function notify(nextItem: { el: Element; text: string; level: number } | null) {
    if (nextItem === activeItem) return;
    activeItem = nextItem;
    if (onChange) onChange(nextItem, nextItem ? items.indexOf(nextItem) : -1);
  }

  function onAnyScroll() {
    if (destroyed || scrollRaf != null || !items.length) return;
    scrollRaf = requestAnimationFrame(function() {
      scrollRaf = null;
      if (destroyed || !items.length) return;
      // When IO has no item intersecting the top band (e.g. scrolling up into
      // a long section or scrolling inside an internal container), recompute
      // from live element rects so the highlight tracks accurately in both directions.
      if (visibleTops.size === 0) {
        var fallback = selectActiveByPosition(items);
        if (fallback) notify(fallback);
      }
    });
  }

  function attachScrollListener() {
    if (scrollListenerAttached || destroyed) return;
    try {
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('scroll', onAnyScroll, { capture: true, passive: true });
        scrollListenerAttached = true;
      }
    } catch (_) {}
  }

  function detachScrollListener() {
    if (!scrollListenerAttached) return;
    scrollListenerAttached = false;
    try {
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('scroll', onAnyScroll, { capture: true });
      }
    } catch (_) {}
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
    // Linear scan for minimum-top item — no array allocation, no sort
    var nextItem = selectActiveItem(visibleTops) || selectActiveByPosition(items);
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
      }, { root: null, rootMargin: '0px 0px -65% 0px', threshold: 0.1 });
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

  function setItems(nextItems: Array<{ el: Element; text: string; level: number }>) {
    var previousActiveEl = activeItem && activeItem.el;
    cancelRaf(observeRaf);
    observeRaf = null;
    // Don't clear processRaf — let in-flight processing finish

    var newItems = Array.isArray(nextItems) ? nextItems : [];

    // Diff-based update: unobserve removed elements, observe added ones
    if (observer) {
      var capturedObserver = observer;
      var oldElementsByItem = itemByElement;
      var newElementsByItem = new Map<Element, { el: Element; text: string; level: number }>();
      for (var i = 0; i < newItems.length; i++) {
        if (newItems[i] && newItems[i].el) newElementsByItem.set(newItems[i].el, newItems[i]);
      }

      // Unobserve elements that are no longer in the new set
      oldElementsByItem.forEach(function(_item, el) {
        if (!newElementsByItem.has(el)) {
          capturedObserver.unobserve(el);
        }
      });

      // Clear stale visible entries for removed items
      visibleTops.forEach(function(_top, item) {
        if (item && item.el && !newElementsByItem.has(item.el)) {
          visibleTops.delete(item);
        }
      });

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
    activeItem = null;
    if (onChange) onChange(null, -1);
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
    setItems: setItems
  };
}
