


import { msg, isTocContentIdentical, normalizeSide, safe } from '../utils/core-utils.js';
import { scrollToElement, cleanupOwnedElements } from '../utils/dom-utils.js';
import { EXTENSION_OWNER, PANEL_WIDTH_MIN, PANEL_WIDTH_MAX } from '../utils/constants.js';
import { NAV_LOCK_MS } from '../core/nav-lock.js';
import { getTocShadowRootSync } from './shadow-root.js';

  /** Clear all children of an element using native replaceChildren(). */
  function clearChildren(el: HTMLElement): void {
    if (!el) return;
    el.replaceChildren();
  }

  const CFG = {
    UNLOCK_AFTER_MS: 800,
    SCROLL_STOP_MS: 500,
    EXPAND_ANIM_MS: 300,
    PENDING_REBUILD_RECHECK_MS: 100
  };

interface TocItem {
  id: string;
  el: Element;
  text: string;
  level: number;
  source?: string;
  _node?: HTMLElement;
}

interface TocMeta {
  truncated: boolean;
  maxItems: number;
  totalCandidates: number;
}

interface FloatingPanelOpts {
  items?: TocItem[];
  side?: string;
  onCollapse?: () => void;
  mountTarget?: HTMLElement;
  getPendingRebuild?: () => boolean;
  setPendingRebuild?: (v: boolean) => void;
  tocMeta?: TocMeta | null;
  skipAnimation?: boolean;
  activeIndex?: number;
  onNavigate?: (item: TocItem, index: number) => void;
  focusOnOpen?: boolean;
  /** Whether the expanded panel is currently pinned open. */
  pinned?: boolean;
  /** Invoked when the user clicks the top-corner pin button. */
  onTogglePin?: () => void;
  /** Invoked when the user clicks Pick Element in the top toolbar. */
  onPick?: () => void;
  /** Invoked when the user clicks Site Config in the top toolbar. */
  onSiteConfig?: () => void;
  /** Invoked when the user clicks Move to left/right in the top toolbar. */
  onToggleSide?: () => void;
  /** Whether the outline list body is currently hidden (compact toolbar-only mode). */
  listHidden?: boolean;
  /** Invoked when the user toggles showing/hiding the outline list. */
  onToggleListHidden?: () => void;
  /** Initial panel width in px (persisted preference). */
  panelWidth?: number;
  /** Invoked when the user finishes resizing the panel width. */
  onResizeWidth?: (width: number) => void;
  /** Custom+headings mode: show only picked items (hide merged H1–H6 sub-headings). */
  promptsOnly?: boolean;
  /** Invoked when the user toggles selected-only mode. */
  onTogglePromptsOnly?: (next: boolean) => void;
  /** Mark the blank top-bar area as a vertical-drag zone (dragging is owned by edge-dock). */
  draggable?: boolean;
  navLock?: { lock: (durationMs?: number) => void; unlock: () => void; isLocked: () => boolean };
}

export function renderFloatingPanel(opts: FloatingPanelOpts) {
    let items: TocItem[] = opts.items || [];
    const side: string | undefined = opts.side;
    const onCollapse: (() => void) | undefined = opts.onCollapse;
    const mountTarget: HTMLElement | undefined = opts.mountTarget;
    const getPendingRebuild: (() => boolean) | undefined = opts.getPendingRebuild;
    const setPendingRebuild: ((v: boolean) => void) | undefined = opts.setPendingRebuild;
    const tocMeta: TocMeta | null | undefined = opts.tocMeta;
    const skipAnimation: boolean | undefined = opts.skipAnimation;
    let activeIndex: number = typeof opts.activeIndex === 'number' && Number.isFinite(opts.activeIndex) ? opts.activeIndex : -1;
    const onNavigate: ((item: TocItem, index: number) => void) | undefined = opts.onNavigate;
    const focusOnOpen = !!opts.focusOnOpen;
    const navLock = opts.navLock;
    let isPinned = !!opts.pinned;
    const onTogglePin: (() => void) | undefined = typeof opts.onTogglePin === 'function' ? opts.onTogglePin : undefined;
    const onPick: (() => void) | undefined = typeof opts.onPick === 'function' ? opts.onPick : undefined;
    const onSiteConfig: (() => void) | undefined = typeof opts.onSiteConfig === 'function' ? opts.onSiteConfig : undefined;
    const onToggleSide: (() => void) | undefined = typeof opts.onToggleSide === 'function' ? opts.onToggleSide : undefined;
    let listHidden = !!opts.listHidden;
    const onToggleListHidden: (() => void) | undefined = typeof opts.onToggleListHidden === 'function' ? opts.onToggleListHidden : undefined;
    const onResizeWidth: ((width: number) => void) | undefined = typeof opts.onResizeWidth === 'function' ? opts.onResizeWidth : undefined;
    let promptsOnly = !!opts.promptsOnly;
    const onTogglePromptsOnly: ((next: boolean) => void) | undefined = typeof opts.onTogglePromptsOnly === 'function' ? opts.onTogglePromptsOnly : undefined;
    let currentSide = normalizeSide(side);
    let pointerInList = false;
    // Track collapsed parent sections by underlying heading element so state survives streaming rebuilds.
    const collapsedParents = new WeakSet<Element>();

    // Remove any existing panel to prevent duplicates
    cleanupOwnedElements('.toc-floating[data-toc-owner="' + EXTENSION_OWNER + '"]');

    const panel = document.createElement('div');
    const listenersController = new AbortController();

    // Simple timer IDs for cleanup
    let unlockTimer: ReturnType<typeof setTimeout> | null = null;
    let scrollStopTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingRebuildTimer: ReturnType<typeof setTimeout> | null = null;
    let expandAnimTimer: ReturnType<typeof setTimeout> | null = null;

    let showRaf: number | null = null;
    let cleanedUp = false;

    panel.style.setProperty('visibility', 'hidden', 'important');
    if (typeof opts.panelWidth === 'number' && Number.isFinite(opts.panelWidth)) {
      const minW = typeof PANEL_WIDTH_MIN === 'number' ? PANEL_WIDTH_MIN : 220;
      const maxW = typeof PANEL_WIDTH_MAX === 'number' ? PANEL_WIDTH_MAX : 520;
      const clampedW = Math.max(minW, Math.min(maxW, Math.round(opts.panelWidth)));
      panel.style.setProperty('width', clampedW + 'px', 'important');
    }
    const SCROLL_LISTENER_OPTS: { passive: boolean; capture?: boolean } = { passive: true };

    const unlockLater = function() {
      if (unlockTimer) clearTimeout(unlockTimer);
      unlockTimer = setTimeout(function() {
        unlockTimer = null;
        navLock?.unlock();

        if (getPendingRebuild && getPendingRebuild()) {
          if (pendingRebuildTimer) clearTimeout(pendingRebuildTimer);
          pendingRebuildTimer = setTimeout(function() {
            pendingRebuildTimer = null;
            if (getPendingRebuild && getPendingRebuild()) {
              setPendingRebuild?.(true);
            }
          }, CFG.PENDING_REBUILD_RECHECK_MS);
        }
      }, CFG.UNLOCK_AFTER_MS);
    };

    const onScroll = function() {
      if (!navLock || !navLock.isLocked()) return;
      if (scrollStopTimer) clearTimeout(scrollStopTimer);
      scrollStopTimer = setTimeout(function() {
        scrollStopTimer = null;
        navLock?.unlock();
      }, CFG.SCROLL_STOP_MS);
    };

    // Set up scroll listener (capture on document catches internal scroll containers too)
    window.addEventListener('scroll', onScroll, { ...SCROLL_LISTENER_OPTS, signal: listenersController.signal });

    const cleanupLock = function() {
      if (navLock) navLock.unlock();
      if (unlockTimer) { clearTimeout(unlockTimer); unlockTimer = null; }
      if (scrollStopTimer) { clearTimeout(scrollStopTimer); scrollStopTimer = null; }
      if (pendingRebuildTimer) { clearTimeout(pendingRebuildTimer); pendingRebuildTimer = null; }
    };

    panel.className = 'toc-floating toc-floating-docked toc-floating-' + currentSide + (skipAnimation ? '' : ' toc-floating-expand');
    panel.setAttribute('data-toc-owner', EXTENSION_OWNER);
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'false');
    panel.setAttribute('aria-label', msg('tocTitle'));
    const onPanelKeydown = function(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCollapse?.();
      }
    };
    panel.addEventListener('keydown', onPanelKeydown, { capture: true, signal: listenersController.signal });

    function setBtnSvgPaths(btn: HTMLButtonElement, paths: string[]): void {
      safe(() => {
        const svgNs = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNs, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        for (let i = 0; i < paths.length; i++) {
          const p = document.createElementNS(svgNs, 'path');
          p.setAttribute('d', paths[i]);
          svg.appendChild(p);
        }
        btn.replaceChildren(svg);
      });
    }

    function makeToolbarIconBtn(className: string, paths: string[]): HTMLButtonElement {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = className;
      setBtnSvgPaths(btn, paths);
      return btn;
    }

    function labelWithFallback(key: string, fallback: string): string {
      const text = msg(key);
      return (text && text !== key) ? text : fallback;
    }

    // --- Selected-only toggle button (shown when custom items have merged H1–H6 sub-headings) ---
    let promptsBtn: HTMLButtonElement | null = null;
    function syncPromptsButton(): void {
      if (!promptsBtn) return;
      const labelKey = promptsOnly ? 'showCustomHeadings' : 'customOnlyMode';
      const fallback = promptsOnly ? 'Show H1–H6 sub-headings' : 'Selected items only';
      const text = msg(labelKey);
      const label = (text && text !== labelKey) ? text : fallback;
      promptsBtn.setAttribute('aria-pressed', promptsOnly ? 'true' : 'false');
      promptsBtn.setAttribute('aria-label', label);
      promptsBtn.title = label;
      promptsBtn.classList.toggle('toc-tool-btn-active', promptsOnly);
    }
    if (onTogglePromptsOnly) {
      promptsBtn = makeToolbarIconBtn('toc-tool-btn toc-prompts-btn', [
        'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'
      ]);
      syncPromptsButton();
      promptsBtn.addEventListener('click', function(e: MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        promptsOnly = !promptsOnly;
        syncPromptsButton();
        applyFilter();
        onTogglePromptsOnly?.(promptsOnly);
      }, { signal: listenersController.signal });
    }

    // --- Direct action icon buttons in the panel top bar ---
    let pickBtn: HTMLButtonElement | null = null;
    if (onPick) {
      pickBtn = makeToolbarIconBtn('toc-tool-btn toc-pick-btn', [
        'M12 2v4',
        'M12 18v4',
        'M2 12h4',
        'M18 12h4',
        'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z'
      ]);
      const pickLabel = labelWithFallback('buttonPickElement', 'Pick Element');
      pickBtn.title = pickLabel;
      pickBtn.setAttribute('aria-label', pickLabel);
      pickBtn.addEventListener('click', function(e: MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        onPick?.();
      }, { signal: listenersController.signal });
    }

    let configBtn: HTMLButtonElement | null = null;
    if (onSiteConfig) {
      configBtn = makeToolbarIconBtn('toc-tool-btn toc-config-btn', [
        'M4 6h16',
        'M4 12h16',
        'M4 18h16',
        'M9 4v4',
        'M15 10v4',
        'M11 16v4'
      ]);
      const configLabel = labelWithFallback('buttonSiteConfig', 'Site Config');
      configBtn.title = configLabel;
      configBtn.setAttribute('aria-label', configLabel);
      configBtn.addEventListener('click', function(e: MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        onSiteConfig?.();
      }, { signal: listenersController.signal });
    }

    let sideBtn: HTMLButtonElement | null = null;
    function syncSideButton(): void {
      if (!sideBtn) return;
      const moveRight = currentSide === 'left';
      const sideLabel = moveRight
        ? labelWithFallback('dockMoveToRight', 'Move to right side')
        : labelWithFallback('dockMoveToLeft', 'Move to left side');
      sideBtn.title = sideLabel;
      sideBtn.setAttribute('aria-label', sideLabel);
      setBtnSvgPaths(sideBtn, moveRight
        ? ['M20 5v14', 'M10 8l4 4-4 4', 'M14 12H4']
        : ['M4 5v14', 'M14 8l-4 4 4 4', 'M10 12h10']
      );
    }
    if (onToggleSide) {
      sideBtn = makeToolbarIconBtn('toc-tool-btn toc-side-btn', []);
      syncSideButton();
      sideBtn.addEventListener('click', function(e: MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        onToggleSide?.();
      }, { signal: listenersController.signal });
    }

    let listToggleBtn: HTMLButtonElement | null = null;
    function syncListToggleButton(): void {
      if (!listToggleBtn) return;
      const label = listHidden
        ? labelWithFallback('showList', 'Show outline list')
        : labelWithFallback('hideList', 'Hide outline list');
      listToggleBtn.setAttribute('aria-pressed', listHidden ? 'true' : 'false');
      listToggleBtn.setAttribute('aria-label', label);
      listToggleBtn.title = label;
      listToggleBtn.classList.toggle('toc-tool-btn-active', listHidden);
      setBtnSvgPaths(listToggleBtn, listHidden
        ? [
            'M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z',
            'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z'
          ]
        : [
            'M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68',
            'M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61',
            'M9.88 9.88a3 3 0 1 0 4.24 4.24',
            'M2 2l20 20'
          ]
      );
    }
    if (onToggleListHidden) {
      listToggleBtn = makeToolbarIconBtn('toc-tool-btn toc-list-toggle-btn', []);
      syncListToggleButton();
      listToggleBtn.addEventListener('click', function(e: MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        onToggleListHidden?.();
      }, { signal: listenersController.signal });
    }

    // --- Pin toggle button (top-right when right-docked, top-left when left-docked) ---
    let pinBtn: HTMLButtonElement | null = null;
    function syncPinButton(): void {
      if (!pinBtn) return;
      const labelKey = isPinned ? 'unpinPanel' : 'pinPanel';
      const fallback = isPinned ? 'Unpin outline' : 'Pin outline open';
      const text = msg(labelKey);
      const label = (text && text !== labelKey) ? text : fallback;
      pinBtn.setAttribute('aria-pressed', isPinned ? 'true' : 'false');
      pinBtn.setAttribute('aria-label', label);
      pinBtn.title = label;
      pinBtn.classList.toggle('toc-pin-btn-active', isPinned);
    }
    if (onTogglePin) {
      pinBtn = makeToolbarIconBtn('toc-pin-btn', [
        'M12 17v5',
        'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z'
      ]);
      syncPinButton();
      pinBtn.addEventListener('click', function(e: MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        onTogglePin?.();
      }, { signal: listenersController.signal });
    }

    const setPinned = function(nextPinned: boolean): void {
      isPinned = !!nextPinned;
      syncPinButton();
    };

    const setListHidden = function(nextHidden: boolean): void {
      listHidden = !!nextHidden;
      syncListToggleButton();
      applyFilter();
    };

    const setPromptsOnly = function(nextVal: boolean): void {
      promptsOnly = !!nextVal;
      syncPromptsButton();
      applyFilter();
    };

    const setPanelWidth = function(nextWidth: number): void {
      if (!Number.isFinite(nextWidth)) return;
      const minW = typeof PANEL_WIDTH_MIN === 'number' ? PANEL_WIDTH_MIN : 220;
      const maxW = typeof PANEL_WIDTH_MAX === 'number' ? PANEL_WIDTH_MAX : 520;
      const clamped = Math.max(minW, Math.min(maxW, Math.round(nextWidth)));
      panel.style.setProperty('width', clamped + 'px', 'important');
    };

    const setSide = function(nextSide: string): void {
      const normalized = normalizeSide(nextSide);
      if (normalized === currentSide) return;
      panel.classList.remove('toc-floating-' + currentSide);
      currentSide = normalized;
      panel.classList.add('toc-floating-' + currentSide);
      syncSideButton();
    };

    // --- Inner-edge width resize handle ---
    let resizeHandle: HTMLDivElement | null = null;
    if (onResizeWidth) {
      resizeHandle = document.createElement('div');
      resizeHandle.className = 'toc-resize-handle';
      resizeHandle.setAttribute('aria-hidden', 'true');
      let draggingWidth = false;
      let startX = 0;
      let startWidth = 320;
      let lastWidth = 320;
      resizeHandle.addEventListener('pointerdown', function(e: PointerEvent) {
        e.preventDefault();
        e.stopPropagation();
        draggingWidth = true;
        startX = e.clientX;
        const rect = panel.getBoundingClientRect ? panel.getBoundingClientRect() : null;
        startWidth = (rect && rect.width) || 320;
        lastWidth = startWidth;
        panel.classList.add('toc-resizing');
        safe(() => resizeHandle?.setPointerCapture?.(e.pointerId));
      }, { signal: listenersController.signal });
      resizeHandle.addEventListener('pointermove', function(e: PointerEvent) {
        if (!draggingWidth) return;
        const delta = currentSide === 'right' ? (startX - e.clientX) : (e.clientX - startX);
        const minW = typeof PANEL_WIDTH_MIN === 'number' ? PANEL_WIDTH_MIN : 220;
        const maxW = typeof PANEL_WIDTH_MAX === 'number' ? PANEL_WIDTH_MAX : 520;
        lastWidth = Math.max(minW, Math.min(maxW, Math.round(startWidth + delta)));
        panel.style.setProperty('width', lastWidth + 'px', 'important');
      }, { signal: listenersController.signal });
      const endResize = function() {
        if (!draggingWidth) return;
        draggingWidth = false;
        panel.classList.remove('toc-resizing');
        onResizeWidth?.(lastWidth);
      };
      resizeHandle.addEventListener('pointerup', endResize, { signal: listenersController.signal });
      resizeHandle.addEventListener('pointercancel', endResize, { signal: listenersController.signal });
    }

    const list = document.createElement('div');
    list.className = 'toc-list';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-orientation', 'vertical');
    list.setAttribute('aria-label', msg('tocTitle'));
    list.addEventListener('pointerenter', function() { pointerInList = true; }, { signal: listenersController.signal });
    list.addEventListener('pointerleave', function() { pointerInList = false; }, { signal: listenersController.signal });

    const panelTop = document.createElement('div');
    panelTop.className = 'toc-panel-top';

    function itemHasChildren(index: number): boolean {
      if (index < 0 || index + 1 >= items.length) return false;
      const curLvl = items[index].level || 2;
      const nextLvl = items[index + 1].level || 2;
      return nextLvl > curLvl;
    }

    function itemHasVisibleChildren(index: number): boolean {
      if (index < 0 || index >= items.length) return false;
      const curLvl = items[index].level || 2;
      for (let j = index + 1; j < items.length; j++) {
        if (promptsOnly && items[j].source === 'custom-heading') continue;
        return (items[j].level || 2) > curLvl;
      }
      return false;
    }

    function isHiddenByCollapse(index: number): boolean {
      const curLvl = items[index].level || 2;
      let minLvl = curLvl;
      for (let i = index - 1; i >= 0; i--) {
        const lvl = items[i].level || 2;
        if (lvl < minLvl) {
          minLvl = lvl;
          if (items[i].el && collapsedParents.has(items[i].el)) return true;
          if (lvl <= 1) break;
        }
      }
      return false;
    }

    function hasCustomSubHeadings(): boolean {
      for (let i = 0; i < items.length; i++) {
        if (items[i].source === 'custom-heading') return true;
      }
      return false;
    }

    function isItemShown(item: TocItem, index?: number): boolean {
      if (promptsOnly && item.source === 'custom-heading') return false;
      if (typeof index === 'number' && isHiddenByCollapse(index)) return false;
      return true;
    }

    function applyFilter(): void {
      for (let i = 0; i < items.length; i++) {
        const node = items[i]._node;
        const hit = isItemShown(items[i], i);
        if (node) {
          node.hidden = !hit;
          const hasChild = itemHasVisibleChildren(i);
          const foldEl = node.querySelector ? node.querySelector('.toc-item-fold') as HTMLElement | null : null;
          if (foldEl) foldEl.hidden = !hasChild;
          node.classList.toggle('toc-item-has-children', hasChild);
          node.classList.toggle('toc-item-collapsed', hasChild && !!items[i].el && collapsedParents.has(items[i].el));
        }
      }
      const hasSubToggle = !listHidden && hasCustomSubHeadings();
      if (promptsBtn) {
        promptsBtn.hidden = !hasSubToggle;
        if (hasSubToggle) syncPromptsButton();
      }
      list.hidden = listHidden;
      panel.classList.toggle('toc-list-hidden', listHidden);
      const hasVisibleTools = !!(
        pickBtn ||
        configBtn ||
        sideBtn ||
        listToggleBtn ||
        pinBtn ||
        (promptsBtn && !promptsBtn.hidden)
      );
      panelTop.hidden = !hasVisibleTools;
    }

    // Next visible index from `from` in direction `dir` (-1/+1); -1 when none.
    function nextVisibleIndex(from: number, dir: number): number {
      for (let i = from + dir; i >= 0 && i < items.length; i += dir) {
        if (isItemShown(items[i], i)) return i;
      }
      return -1;
    }

    // --- Incremental update helpers ---
    let currentTocMeta = tocMeta || null;

    const renderListItems = function(): void {
      clearChildren(list);

      if (currentTocMeta && currentTocMeta.truncated) {
        const note = document.createElement('div');
        note.className = 'toc-empty';
        note.setAttribute('role', 'note');
        note.setAttribute('aria-live', 'polite');
        const max = currentTocMeta.maxItems || 400;
        const msgWithMax = msg('truncatedNoticeWithMax', String(max));
        if (msgWithMax && msgWithMax !== 'truncatedNoticeWithMax') {
          note.textContent = msgWithMax;
        } else {
          const msgText = msg('truncatedNotice');
          note.textContent = (msgText && msgText !== 'truncatedNotice') ? msgText : '';
        }
        if (note.textContent) list.appendChild(note);
      }

      if (!items.length) {
        const empty = document.createElement('div');
        empty.className = 'toc-empty';
        empty.setAttribute('role', 'status');
        const emptyText = document.createElement('div');
        emptyText.className = 'toc-empty-text';
        emptyText.textContent = msg('emptyTocMessage');
        empty.appendChild(emptyText);
        if (onPick) {
          const emptyPickBtn = document.createElement('button');
          emptyPickBtn.type = 'button';
          emptyPickBtn.className = 'toc-btn toc-btn-primary toc-empty-pick-btn';
          emptyPickBtn.textContent = labelWithFallback('emptyPickAction', 'Pick elements for TOC');
          emptyPickBtn.addEventListener('click', function(ev) {
            ev.preventDefault();
            ev.stopPropagation();
            onPick?.();
          });
          empty.appendChild(emptyPickBtn);
        }
        list.appendChild(empty);
      }
      applyFilter();
    };

    const syncFoldMarkers = function(): void {
      for (let i = 0; i < items.length; i++) {
        const node = items[i]._node;
        if (!node) continue;
        const hasChild = itemHasChildren(i);
        const existingFold = node.querySelector ? node.querySelector('.toc-item-fold') : null;
        if (hasChild && !existingFold) {
          const fold = document.createElement('span');
          fold.className = 'toc-item-fold';
          fold.setAttribute('aria-hidden', 'true');
          if (node.insertBefore) node.insertBefore(fold, node.firstChild);
          else node.appendChild(fold);
          node.classList.add('toc-item-has-children');
        } else if (!hasChild && existingFold) {
          existingFold.remove();
          node.classList.remove('toc-item-has-children');
        }
      }
    };

    const renderItemButtonsFrom = function(startIndex: number): void {
      const frag = document.createDocumentFragment();
      items.forEach(function(item: TocItem, index: number) {
        if (index < startIndex) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'toc-item';
        btn.setAttribute('role', 'option');
        btn.tabIndex = index === activeIndex || (activeIndex < 0 && index === 0) ? 0 : -1;
        btn.textContent = item.text;
        btn.dataset.index = String(index);
        btn.dataset.level = String(item.level || 2);
        if (item.source) btn.dataset.source = item.source;
        if (index === activeIndex) {
          btn.classList.add('active');
          btn.setAttribute('aria-selected', 'true');
        }
        item._node = btn;
        frag.appendChild(btn);
      });
      list.appendChild(frag);
      syncFoldMarkers();
      applyFilter();
    };

    const renderItemButtons = function(): void {
      renderItemButtonsFrom(0);
    };

    function applyActiveNode(index: number, makeActive: boolean): void {
      const item = items[index];
      if (!item || !item._node) return;
      const node = item._node;
      node.classList.toggle('active', makeActive);
      if (makeActive) node.setAttribute('aria-selected', 'true');
      else node.removeAttribute('aria-selected');
      node.tabIndex = makeActive || (activeIndex < 0 && index === 0) ? 0 : -1;
    }

    const setActiveIndex = function(nextIndex: number): void {
      const normalized = Number.isFinite(nextIndex) ? nextIndex : -1;
      if (normalized === activeIndex) return;
      const prev = activeIndex;
      activeIndex = normalized;
      if (prev >= 0 && prev < items.length) applyActiveNode(prev, false);
      if (prev < 0 && items.length > 0 && activeIndex >= 0) applyActiveNode(0, false);
      if (activeIndex >= 0 && activeIndex < items.length) {
        applyActiveNode(activeIndex, true);
        // Keep the active item visible inside the scrollable outline list when
        // pinned open (skip while pointer is hovering the list to avoid fighting user scroll).
        const activeNode = items[activeIndex] && items[activeIndex]._node;
        if (activeNode && !activeNode.hidden && !pointerInList && typeof activeNode.scrollIntoView === 'function') {
          safe(() => activeNode.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
        }
      } else {
        applyActiveNode(0, false);
      }
    };

    const focusActive = function(): void {
      if (listHidden) {
        if (listToggleBtn && typeof listToggleBtn.focus === 'function') {
          safe(() => listToggleBtn!.focus({ preventScroll: true }));
        }
        return;
      }
      if (!items.length) return;
      const targetIdx = activeIndex >= 0 && activeIndex < items.length ? activeIndex : 0;
      const target = items[targetIdx];
      if (target && target._node) {
        safe(() => (target._node as HTMLElement).focus({ preventScroll: false }));
      }
    };

    const handleItemClick = function(item: TocItem, node: HTMLElement, index: number, e: MouseEvent | KeyboardEvent) {
      e.preventDefault();
      navLock?.lock(NAV_LOCK_MS);
      setActiveIndex(index);
      onNavigate?.(item, index);

      try {
        scrollToElement(item.el);
      } catch {
        safe(() => item.el.scrollIntoView({ behavior: 'auto', block: 'start' }));
      }
      unlockLater();
    };

    renderListItems();
    if (items.length > 0) {
      renderItemButtons();
    }

    const onListClick = function(e: MouseEvent) {
      const target = e && e.target as HTMLElement | null;
      // Clicking the fold chevron toggles collapsing children without navigating
      const foldEl = target && target.closest ? target.closest('.toc-item-fold') as HTMLElement | null : null;
      const node: HTMLElement | null = target && target.closest ? target.closest('.toc-item') as HTMLElement | null : null;
      if (!node || !list.contains(node)) return;
      const idx = parseInt(node.dataset.index || '0', 10);
      const item = items[idx];
      if (!item) return;
      if (foldEl && item.el && itemHasVisibleChildren(idx)) {
        e.preventDefault();
        e.stopPropagation();
        if (collapsedParents.has(item.el)) collapsedParents.delete(item.el);
        else collapsedParents.add(item.el);
        applyFilter();
        return;
      }
      handleItemClick(item, node, idx, e);
    };
    list.addEventListener('click', onListClick, { signal: listenersController.signal });

    const onListKeydown = function(e: KeyboardEvent) {
      const key = e.key;
      const node = e.target && (e.target as HTMLElement).closest ? (e.target as HTMLElement).closest('.toc-item') as HTMLElement | null : null;
      const currentIndex = node ? parseInt(node.dataset.index || '0', 10) : -1;

      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
        if (!items.length) return;
        e.preventDefault();
        let nextIndex = currentIndex >= 0 ? currentIndex : 0;
        let step: number;
        if (key === 'ArrowDown') step = nextVisibleIndex(nextIndex, 1);
        else if (key === 'ArrowUp') step = nextVisibleIndex(nextIndex, -1);
        else if (key === 'Home') step = isItemShown(items[0], 0) ? 0 : nextVisibleIndex(0, 1);
        else step = isItemShown(items[items.length - 1], items.length - 1) ? items.length - 1 : nextVisibleIndex(items.length - 1, -1);
        if (step < 0) return;
        nextIndex = step;
        setActiveIndex(nextIndex);
        const nextItem = items[nextIndex];
        if (nextItem && nextItem._node) {
          (nextItem._node as HTMLElement).focus({ preventScroll: false });
        }
        return;
      }

      if (key !== 'Enter' && key !== ' ') return;
      if (!node || !list.contains(node)) return;
      const idx = parseInt(node.dataset.index || '0', 10);
      const item = items[idx];
      if (!item) return;
      e.preventDefault();
      handleItemClick(item, node, idx, e);
    };
    list.addEventListener('keydown', onListKeydown, { signal: listenersController.signal });

    const panelSpacer = document.createElement('span');
    panelSpacer.className = 'toc-panel-spacer';
    panelSpacer.setAttribute('aria-hidden', 'true');
    if (opts.draggable) {
      const dragTitle = labelWithFallback('dockDragTitle', 'Drag to reposition');
      panelTop.title = dragTitle;
      panelSpacer.title = dragTitle;
    }

    if (sideBtn) panelTop.appendChild(sideBtn);
    if (promptsBtn) panelTop.appendChild(promptsBtn);
    if (listToggleBtn) panelTop.appendChild(listToggleBtn);
    panelTop.appendChild(panelSpacer);
    if (pickBtn) panelTop.appendChild(pickBtn);
    if (configBtn) panelTop.appendChild(configBtn);
    if (pinBtn) panelTop.appendChild(pinBtn);
    if (resizeHandle) panel.appendChild(resizeHandle);
    panel.appendChild(panelTop);
    panel.appendChild(list);
    applyFilter();
    (mountTarget || getTocShadowRootSync() || document.documentElement).appendChild(panel);

    // Show panel — optionally skip expand animation
    showRaf = requestAnimationFrame(function() {
      showRaf = null;
      if (cleanedUp) return;
      if (!panel || !panel.isConnected) return;
      panel.style.removeProperty('visibility');
      if (focusOnOpen) focusActive();
      if (skipAnimation) {
        // no animation needed
      } else {
        panel.classList.add('toc-expanded');
        if (expandAnimTimer) clearTimeout(expandAnimTimer);
        expandAnimTimer = setTimeout(function() {
          expandAnimTimer = null;
          if (cleanedUp) return;
          if (!panel || !panel.isConnected) return;
          panel.classList.remove('toc-floating-expand', 'toc-expanded');
        }, CFG.EXPAND_ANIM_MS);
      }
    });

    const origRemove = panel.remove.bind(panel);

    const cleanup = function() {
      if (cleanedUp) return;
      cleanedUp = true;
      listenersController.abort();
      cleanupLock();
      if (expandAnimTimer) { clearTimeout(expandAnimTimer); expandAnimTimer = null; }
      if (showRaf != null) cancelAnimationFrame(showRaf);
      showRaf = null;
    };

    panel.remove = function() {
      cleanup();
      if (panel && panel.isConnected) origRemove();
    };

    // Used by cleanupOwnedElements() for teardown
    panel.__TOC_CLEANUP__ = function() { cleanup(); };

    function sameNoticeState(m1: TocMeta | null, m2: TocMeta | null): boolean {
      return !!(m1 && m1.truncated) === !!(m2 && m2.truncated);
    }

    function tryAppendUpdate(newItems: TocItem[], newTocMeta: TocMeta | null): boolean {
      if (items.length === 0 || newItems.length <= items.length) return false;
      if (!sameNoticeState(currentTocMeta, newTocMeta)) return false;
      for (let i = 0; i < items.length; i++) {
        const prev = items[i];
        const next = newItems[i];
        if (!next || next.el !== prev.el || next.text !== prev.text || next.level !== prev.level) return false;
      }
      const prevLen = items.length;
      for (let c = 0; c < prevLen; c++) {
        (newItems[c] as TocItem)._node = items[c]._node;
      }
      items = newItems;
      currentTocMeta = newTocMeta || null;
      renderItemButtonsFrom(prevLen);
      return true;
    }

    function getFocusedListItem(): { el: Element | null; text: string; index: number } | null {
      try {
        const rootNode = panel.getRootNode ? (panel.getRootNode() as ShadowRoot | Document) : document;
        const activeEl =
          (rootNode && 'activeElement' in rootNode ? rootNode.activeElement : null) ||
          document.activeElement;
        if (!activeEl || !list.contains || !list.contains(activeEl as Node)) return null;
        const idx = parseInt(((activeEl as HTMLElement).dataset && (activeEl as HTMLElement).dataset.index) || '-1', 10);
        const cur = idx >= 0 && idx < items.length ? items[idx] : null;
        return { el: (cur && cur.el) || null, text: (cur && cur.text) || '', index: idx };
      } catch (_) {
        return null;
      }
    }

    const updateItems = function(newItems: TocItem[], newTocMeta: TocMeta | null): boolean {
      if (cleanedUp) return false;
      if (!panel || !panel.isConnected) return false;

      if (isTocContentIdentical(items, newItems)) return false;

      if (items.length === 0 && newItems.length === 0) {
        if ((!currentTocMeta || !currentTocMeta.truncated) && (!newTocMeta || !newTocMeta.truncated)) {
          return false;
        }
      }

      if (tryAppendUpdate(newItems, newTocMeta || null)) return true;

      const focusedBefore = getFocusedListItem();
      const prevScrollTop = typeof list.scrollTop === 'number' ? list.scrollTop : 0;

      items = newItems;
      currentTocMeta = newTocMeta || null;

      renderListItems();
      if (items.length > 0) {
        renderItemButtons();
      }
      if (prevScrollTop > 0) {
        safe(() => { list.scrollTop = prevScrollTop; });
      }
      if (focusedBefore && items.length > 0) {
        let restoreIdx = -1;
        if (focusedBefore.el) {
          restoreIdx = items.findIndex(function(it) { return it.el === focusedBefore!.el; });
        }
        if (restoreIdx < 0 && focusedBefore.text) {
          restoreIdx = items.findIndex(function(it) { return it.text === focusedBefore!.text; });
        }
        if (restoreIdx < 0 && activeIndex >= 0 && activeIndex < items.length) {
          restoreIdx = activeIndex;
        }
        if (restoreIdx < 0 && focusedBefore.index >= 0) {
          restoreIdx = Math.min(focusedBefore.index, items.length - 1);
        }
        const restoreNode = restoreIdx >= 0 ? items[restoreIdx] && items[restoreIdx]._node : null;
        if (restoreNode && !restoreNode.hidden && typeof restoreNode.focus === 'function') {
          safe(() => restoreNode.focus({ preventScroll: true }));
        }
      }

      return true;
    };

    return {
      remove() { panel.remove(); },
      setActiveIndex,
      updateItems,
      focusActive,
      setListHidden,
      setPinned,
      setPromptsOnly,
      setPanelWidth,
      setSide
    };
  }
