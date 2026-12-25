import { safe } from '../utils/core-utils.js';

export interface TrackableTocItem {
  el: Element;
  text: string;
  level: number;
}

function isElementConnected(el: Element | null | undefined): boolean {
  if (!el) return false;
  if (typeof el.isConnected === 'boolean') return el.isConnected;
  try {
    return typeof document !== 'undefined' && typeof document.contains === 'function' ? document.contains(el) : true;
  } catch {
    return false;
  }
}

/**
 * Compute the current reading-position item directly from live bounding rects.
 * Picks the last connected, non-zero-size item whose top sits at or above the
 * reading threshold (top 35% of viewport, min 120px). Falls back to the first
 * measurable item when every item sits below the threshold.
 */
export function selectActiveByPosition(items: TrackableTocItem[]): TrackableTocItem | null {
  if (!items || !items.length) return null;
  const vh =
    typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 0
      ? window.innerHeight
      : 800;
  const threshold = Math.max(120, Math.round(vh * 0.35));
  let best: TrackableTocItem | null = null;
  let firstMeasurable: TrackableTocItem | null = null;

  for (const it of items) {
    if (!it?.el || !isElementConnected(it.el) || typeof it.el.getBoundingClientRect !== 'function') continue;
    try {
      const rect = it.el.getBoundingClientRect();
      if (!rect || !Number.isFinite(rect.top)) continue;
      if (Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width === 0 && rect.height === 0) {
        continue;
      }
      if (!firstMeasurable) firstMeasurable = it;
      if (rect.top <= threshold) best = it;
    } catch {
      // Host node may throw on layout measurement (e.g. detached/exotic element)
    }
  }
  return best || firstMeasurable;
}

/**
 * Tracks the currently-read TOC item across both window scroll and nested SPA
 * scroll containers using capture-phase scroll + resize listeners throttled by rAF.
 */
export function createActiveItemTracker(options?: {
  items?: TrackableTocItem[];
  onChange?: (item: TrackableTocItem | null, index: number) => void;
  isPaused?: () => boolean;
}) {
  const onChange = options?.onChange || null;
  const isPaused = typeof options?.isPaused === 'function' ? options.isPaused : null;

  let items: TrackableTocItem[] = [];
  let itemByElement = new Map<Element, TrackableTocItem>();
  let activeItem: TrackableTocItem | null = null;
  let scrollRaf: number | null = null;
  let listenersAttached = false;
  let destroyed = false;

  const paused = (): boolean => {
    try { return !!(isPaused && isPaused()); } catch { return false; }
  };

  function notify(nextItem: TrackableTocItem | null, force = false): void {
    if (destroyed || paused()) return;
    if (nextItem === null) {
      if (!force && activeItem === null) return;
      activeItem = null;
      onChange?.(null, -1);
      return;
    }
    const idx = items.indexOf(nextItem);
    if (idx < 0) return;
    if (!force && nextItem === activeItem) return;
    activeItem = nextItem;
    onChange?.(nextItem, idx);
  }

  function recompute(force = false): void {
    if (destroyed || paused() || !items.length) return;
    const live = selectActiveByPosition(items);
    if (live) notify(live, force);
  }

  function onAnyScroll(): void {
    if (destroyed || scrollRaf != null || !items.length) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = null;
      if (destroyed || !items.length || paused()) return;
      const live = selectActiveByPosition(items);
      if (live) notify(live);
    });
  }

  function attachListeners(): void {
    if (destroyed || listenersAttached) return;
    listenersAttached = true;
    safe(() => document?.addEventListener?.('scroll', onAnyScroll, { capture: true, passive: true }));
    safe(() => {
      window?.addEventListener?.('scroll', onAnyScroll, { passive: true });
      window?.addEventListener?.('resize', onAnyScroll, { passive: true });
    });
  }

  function detachListeners(): void {
    if (!listenersAttached) return;
    listenersAttached = false;
    safe(() => document?.removeEventListener?.('scroll', onAnyScroll, { capture: true }));
    safe(() => {
      window?.removeEventListener?.('scroll', onAnyScroll);
      window?.removeEventListener?.('resize', onAnyScroll);
    });
  }

  function setItems(nextItems: TrackableTocItem[]): void {
    const previousActiveEl = activeItem?.el;
    items = Array.isArray(nextItems) ? nextItems : [];
    itemByElement = new Map();
    for (const it of items) {
      if (it?.el) itemByElement.set(it.el, it);
    }

    if (items.length > 0) attachListeners();

    if (previousActiveEl) {
      const preserved = itemByElement.get(previousActiveEl);
      if (preserved) {
        activeItem = preserved;
        return;
      }
    }

    const byPos = selectActiveByPosition(items);
    if (byPos) {
      activeItem = byPos;
      if (!paused() && onChange) {
        const idx = items.indexOf(byPos);
        if (idx >= 0) onChange(byPos, idx);
      }
    } else {
      activeItem = null;
      onChange?.(null, -1);
    }
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    detachListeners();
    if (scrollRaf != null) {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = null;
    }
    items = [];
    itemByElement.clear();
    activeItem = null;
  }

  setItems(options?.items || []);

  return { destroy, setItems, recompute };
}
