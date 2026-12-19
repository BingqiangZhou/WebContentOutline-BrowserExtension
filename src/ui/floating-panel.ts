
'use strict';

import {
  msg,
  scrollToElement,
  cleanupOwnedElements,
  isTocContentIdentical,
  normalizeSide
} from '../utils/toc-utils.js';
import { EXTENSION_OWNER, PANEL_WIDTH_MIN, PANEL_WIDTH_MAX } from '../utils/constants.js';
import { NAV_LOCK_MS } from '../core/nav-lock.js';
import { getTocShadowRootSync } from './shadow-root.js';

  /** Clear all children of an element using native replaceChildren(). */
  function clearChildren(el: HTMLElement): void {
    if (!el) return;
    el.replaceChildren();
  }

  var CFG = {
    UNLOCK_AFTER_MS: 800,
    SCROLL_STOP_MS: 500,
    EXPAND_ANIM_MS: 300,
    PENDING_REBUILD_RECHECK_MS: 100,
    /** The filter box shows once the outline is long enough to need it. */
    SEARCH_MIN_ITEMS: 8,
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
  /** 'max-turns' — chatbot conversation truncated to recent turns (uses a
   *  dedicated notice); absent — generic item-cap notice. */
  reason?: string;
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
  /** Open with the keyboard in the filter box (falls back to the active item). */
  focusSearchOnOpen?: boolean;
  /** Whether the expanded panel is currently pinned open. */
  pinned?: boolean;
  /** Invoked when the user clicks the top-corner pin button. */
  onTogglePin?: () => void;
  /** Initial panel width in px (persisted preference). */
  panelWidth?: number;
  /** Invoked when the user finishes resizing the panel width. */
  onResizeWidth?: (width: number) => void;
  /** Chatbot mode: show only user prompts (hide AI response headings). */
  promptsOnly?: boolean;
  /** Invoked when the user toggles prompts-only mode. */
  onTogglePromptsOnly?: (next: boolean) => void;
  /** Invoked when the user clicks "Load all turns" on a truncated chat outline. */
  onLoadAllTurns?: () => void;
  /** Whether the dock's quick menu is currently open. */
  menuOpen?: boolean;
  /** Pointer/click/keyboard hooks for the quick-menu trigger button. */
  onMenuEnter?: (e: PointerEvent) => void;
  onMenuLeave?: (e: PointerEvent) => void;
  onMenuClick?: (e: MouseEvent) => void;
  onMenuKeydown?: (e: KeyboardEvent) => void;
  isMenuOpen?: () => boolean;
  onCloseMenu?: () => void;
  /** Render the vertical-drag grip in the panel top bar (dragging is owned by edge-dock). */
  draggable?: boolean;
  navLock?: { lock: (durationMs?: number) => void; unlock: () => void; isLocked: () => boolean };
  [key: string]: any;
}

export function renderFloatingPanel(opts: FloatingPanelOpts) {
    var items: TocItem[] = opts.items || [];
    var side: string | undefined = opts.side;
    var onCollapse: (() => void) | undefined = opts.onCollapse;
    var mountTarget: HTMLElement | undefined = opts.mountTarget;
    var getPendingRebuild: (() => boolean) | undefined = opts.getPendingRebuild;
    var setPendingRebuild: ((v: boolean) => void) | undefined = opts.setPendingRebuild;
    var tocMeta: TocMeta | null | undefined = opts.tocMeta;
    var skipAnimation: boolean | undefined = opts.skipAnimation;
    var activeIndex: number = typeof opts.activeIndex === 'number' && Number.isFinite(opts.activeIndex) ? opts.activeIndex : -1;
    var onNavigate: ((item: TocItem, index: number) => void) | undefined = opts.onNavigate;
    var focusOnOpen = !!opts.focusOnOpen;
    var navLock = opts.navLock;
    var focusSearchOnOpen = !!opts.focusSearchOnOpen;
    var isPinned = !!opts.pinned;
    var onTogglePin: (() => void) | undefined = typeof opts.onTogglePin === 'function' ? opts.onTogglePin : undefined;
    var onResizeWidth: ((width: number) => void) | undefined = typeof opts.onResizeWidth === 'function' ? opts.onResizeWidth : undefined;
    var promptsOnly = !!opts.promptsOnly;
    var onTogglePromptsOnly: ((next: boolean) => void) | undefined = typeof opts.onTogglePromptsOnly === 'function' ? opts.onTogglePromptsOnly : undefined;
    var onLoadAllTurns: (() => void) | undefined = typeof opts.onLoadAllTurns === 'function' ? opts.onLoadAllTurns : undefined;
    var onMenuEnter: ((e: PointerEvent) => void) | undefined = typeof opts.onMenuEnter === 'function' ? opts.onMenuEnter : undefined;
    var onMenuLeave: ((e: PointerEvent) => void) | undefined = typeof opts.onMenuLeave === 'function' ? opts.onMenuLeave : undefined;
    var onMenuClick: ((e: MouseEvent) => void) | undefined = typeof opts.onMenuClick === 'function' ? opts.onMenuClick : undefined;
    var onMenuKeydown: ((e: KeyboardEvent) => void) | undefined = typeof opts.onMenuKeydown === 'function' ? opts.onMenuKeydown : undefined;
    var isMenuOpen: (() => boolean) | undefined = typeof opts.isMenuOpen === 'function' ? opts.isMenuOpen : undefined;
    var onCloseMenu: (() => void) | undefined = typeof opts.onCloseMenu === 'function' ? opts.onCloseMenu : undefined;
    var currentSide = normalizeSide(side);
    var pointerInList = false;
    // Track collapsed parent sections by underlying heading element so state survives streaming rebuilds.
    var collapsedParents = new WeakSet<Element>();

    // Remove any existing panel to prevent duplicates
    cleanupOwnedElements('.toc-floating[data-toc-owner="' + EXTENSION_OWNER + '"]');

    var panel = document.createElement('div');
    var listenersController = new AbortController();

    // Simple timer IDs for cleanup
    var unlockTimer: ReturnType<typeof setTimeout> | null = null;
    var scrollStopTimer: ReturnType<typeof setTimeout> | null = null;
    var pendingRebuildTimer: ReturnType<typeof setTimeout> | null = null;
    var expandAnimTimer: ReturnType<typeof setTimeout> | null = null;

    var showRaf: number | null = null;
    var cleanedUp = false;
    var onPanelKeydown: ((e: KeyboardEvent) => void) | null = null;
    var onListClick: ((e: MouseEvent) => void) | null = null;
    var onListKeydown: ((e: KeyboardEvent) => void) | null = null;

    panel.style.setProperty('visibility', 'hidden', 'important');
    if (typeof opts.panelWidth === 'number' && Number.isFinite(opts.panelWidth)) {
      var minW = typeof PANEL_WIDTH_MIN === 'number' ? PANEL_WIDTH_MIN : 220;
      var maxW = typeof PANEL_WIDTH_MAX === 'number' ? PANEL_WIDTH_MAX : 520;
      var clampedW = Math.max(minW, Math.min(maxW, Math.round(opts.panelWidth)));
      panel.style.setProperty('width', clampedW + 'px', 'important');
    }
    var SCROLL_LISTENER_OPTS: { passive: boolean; capture?: boolean } = { passive: true };

    var unlockLater = function() {
      if (unlockTimer) clearTimeout(unlockTimer);
      unlockTimer = setTimeout(function() {
        unlockTimer = null;
        navLock && navLock.unlock();

        if (getPendingRebuild && getPendingRebuild()) {
          if (pendingRebuildTimer) clearTimeout(pendingRebuildTimer);
          pendingRebuildTimer = setTimeout(function() {
            pendingRebuildTimer = null;
            if (getPendingRebuild && getPendingRebuild()) {
              setPendingRebuild && setPendingRebuild(true);
            }
          }, CFG.PENDING_REBUILD_RECHECK_MS);
        }
      }, CFG.UNLOCK_AFTER_MS);
    };

    var onScroll = function() {
      if (!navLock || !navLock.isLocked()) return;
      if (scrollStopTimer) clearTimeout(scrollStopTimer);
      scrollStopTimer = setTimeout(function() {
        scrollStopTimer = null;
        navLock && navLock.unlock();
      }, CFG.SCROLL_STOP_MS);
    };

    // Set up scroll listener (capture on document catches internal scroll containers too)
    window.addEventListener('scroll', onScroll, { ...SCROLL_LISTENER_OPTS, signal: listenersController.signal });

    var cleanupLock = function() {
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
    onPanelKeydown = function(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (isMenuOpen && isMenuOpen()) {
          e.stopPropagation();
          onCloseMenu && onCloseMenu();
          focusMenuButton();
          return;
        }
        if (e.target === searchInput && searchInput.value) {
          e.stopPropagation();
          searchInput.value = '';
          applyFilter();
          return;
        }
        onCollapse && onCollapse();
      }
    };
    panel.addEventListener('keydown', onPanelKeydown, { capture: true, signal: listenersController.signal });

    function makeToolbarIconBtn(className: string, paths: string[]): HTMLButtonElement {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = className;
      try {
        var svgNs = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(svgNs, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        for (var i = 0; i < paths.length; i++) {
          var p = document.createElementNS(svgNs, 'path');
          p.setAttribute('d', paths[i]);
          svg.appendChild(p);
        }
        btn.appendChild(svg);
      } catch (_) {}
      return btn;
    }

    // --- Prompts-only / custom-only toggle button (shown on chatbot or custom+headings outlines) ---
    var promptsBtn: HTMLButtonElement | null = null;
    function syncPromptsButton(): void {
      if (!promptsBtn) return;
      var isCustomHybrid = !hasChatbotItems() && hasCustomSubHeadings();
      var labelKey = isCustomHybrid
        ? (promptsOnly ? 'showCustomHeadings' : 'customOnlyMode')
        : (promptsOnly ? 'showAllChatItems' : 'promptsOnlyMode');
      var fallback = isCustomHybrid
        ? (promptsOnly ? 'Show H1–H6 sub-headings' : 'Selected items only')
        : (promptsOnly ? 'Show AI headings' : 'Prompts only');
      var text = msg(labelKey);
      var label = (text && text !== labelKey) ? text : fallback;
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
        onTogglePromptsOnly && onTogglePromptsOnly(promptsOnly);
      }, { signal: listenersController.signal });
    }

    // --- Subtle vertical-drag grip (dragging itself is owned by edge-dock) ---
    var dragHandle: HTMLSpanElement | null = null;
    if (opts.draggable) {
      dragHandle = document.createElement('span');
      dragHandle.className = 'toc-drag-handle';
      dragHandle.setAttribute('aria-hidden', 'true');
      var dragTitleRaw = msg('dockDragTitle');
      dragHandle.title = (dragTitleRaw && dragTitleRaw !== 'dockDragTitle') ? dragTitleRaw : 'Drag to reposition';
      try {
        var gripSvgNs = 'http://www.w3.org/2000/svg';
        var gripSvg = document.createElementNS(gripSvgNs, 'svg');
        gripSvg.setAttribute('viewBox', '0 0 12 18');
        gripSvg.setAttribute('aria-hidden', 'true');
        gripSvg.setAttribute('focusable', 'false');
        var gripPaths = [
          'M4.5 4a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0Z',
          'M9.9 4a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0Z',
          'M4.5 9a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0Z',
          'M9.9 9a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0Z',
          'M4.5 14a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0Z',
          'M9.9 14a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0Z'
        ];
        for (var g = 0; g < gripPaths.length; g++) {
          var gp = document.createElementNS(gripSvgNs, 'path');
          gp.setAttribute('d', gripPaths[g]);
          gripSvg.appendChild(gp);
        }
        dragHandle.appendChild(gripSvg);
      } catch (_) {}
    }

    // --- Quick-menu trigger button ('⋯', opens edge-dock's 5-action menu) ---
    var menuBtn: HTMLButtonElement | null = null;
    var menuOpen = !!opts.menuOpen;
    function syncMenuButton(): void {
      if (!menuBtn) return;
      menuBtn.setAttribute('aria-expanded', menuOpen ? 'true' : 'false');
      menuBtn.classList.toggle('toc-tool-btn-active', menuOpen);
    }
    var setMenuOpen = function(nextOpen: boolean): void {
      menuOpen = !!nextOpen;
      syncMenuButton();
    };
    var focusMenuButton = function(): void {
      if (menuBtn && typeof menuBtn.focus === 'function') {
        try { menuBtn.focus({ preventScroll: true }); } catch (_) {}
      }
    };
    if (onMenuEnter || onMenuClick) {
      menuBtn = makeToolbarIconBtn('toc-tool-btn toc-menu-btn', [
        'M6.2 12a1.4 1.4 0 1 1-2.8 0 1.4 1.4 0 0 1 2.8 0Z',
        'M13.4 12a1.4 1.4 0 1 1-2.8 0 1.4 1.4 0 0 1 2.8 0Z',
        'M20.6 12a1.4 1.4 0 1 1-2.8 0 1.4 1.4 0 0 1 2.8 0Z'
      ]);
      var menuTitleRaw = msg('dockSettingsTitle');
      var menuTitle = (menuTitleRaw && menuTitleRaw !== 'dockSettingsTitle') ? menuTitleRaw : 'TOC quick settings';
      menuBtn.title = menuTitle;
      menuBtn.setAttribute('aria-label', menuTitle);
      menuBtn.setAttribute('aria-haspopup', 'menu');
      syncMenuButton();
      if (onMenuEnter) {
        menuBtn.addEventListener('pointerenter', function(e: PointerEvent) {
          onMenuEnter && onMenuEnter(e);
        }, { signal: listenersController.signal });
      }
      if (onMenuLeave) {
        menuBtn.addEventListener('pointerleave', function(e: PointerEvent) {
          onMenuLeave && onMenuLeave(e);
        }, { signal: listenersController.signal });
      }
      if (onMenuClick) {
        menuBtn.addEventListener('click', function(e: MouseEvent) {
          e.preventDefault();
          e.stopPropagation();
          onMenuClick && onMenuClick(e);
        }, { signal: listenersController.signal });
      }
      if (onMenuKeydown) {
        menuBtn.addEventListener('keydown', function(e: KeyboardEvent) {
          onMenuKeydown && onMenuKeydown(e);
        }, { signal: listenersController.signal });
      }
    }

    // --- Pin toggle button (top-right when right-docked, top-left when left-docked) ---
    var pinBtn: HTMLButtonElement | null = null;
    function syncPinButton(): void {
      if (!pinBtn) return;
      var labelKey = isPinned ? 'unpinPanel' : 'pinPanel';
      var fallback = isPinned ? 'Unpin outline' : 'Pin outline open';
      var text = msg(labelKey);
      var label = (text && text !== labelKey) ? text : fallback;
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
        onTogglePin && onTogglePin();
      }, { signal: listenersController.signal });
    }

    var setPinned = function(nextPinned: boolean): void {
      isPinned = !!nextPinned;
      syncPinButton();
    };

    var setPromptsOnly = function(nextVal: boolean): void {
      promptsOnly = !!nextVal;
      syncPromptsButton();
      applyFilter();
    };

    var setPanelWidth = function(nextWidth: number): void {
      if (!Number.isFinite(nextWidth)) return;
      var minW = typeof PANEL_WIDTH_MIN === 'number' ? PANEL_WIDTH_MIN : 220;
      var maxW = typeof PANEL_WIDTH_MAX === 'number' ? PANEL_WIDTH_MAX : 520;
      var clamped = Math.max(minW, Math.min(maxW, Math.round(nextWidth)));
      panel.style.setProperty('width', clamped + 'px', 'important');
    };

    var setSide = function(nextSide: string): void {
      var normalized = normalizeSide(nextSide);
      if (normalized === currentSide) return;
      panel.classList.remove('toc-floating-' + currentSide);
      currentSide = normalized;
      panel.classList.add('toc-floating-' + currentSide);
    };

    // --- Inner-edge width resize handle ---
    var resizeHandle: HTMLDivElement | null = null;
    if (onResizeWidth) {
      resizeHandle = document.createElement('div');
      resizeHandle.className = 'toc-resize-handle';
      resizeHandle.setAttribute('aria-hidden', 'true');
      var draggingWidth = false;
      var startX = 0;
      var startWidth = 320;
      var lastWidth = 320;
      resizeHandle.addEventListener('pointerdown', function(e: PointerEvent) {
        e.preventDefault();
        e.stopPropagation();
        draggingWidth = true;
        startX = e.clientX;
        var rect = panel.getBoundingClientRect ? panel.getBoundingClientRect() : null;
        startWidth = (rect && rect.width) || 320;
        lastWidth = startWidth;
        panel.classList.add('toc-resizing');
        try { resizeHandle && resizeHandle.setPointerCapture && resizeHandle.setPointerCapture(e.pointerId); } catch (_) {}
      }, { signal: listenersController.signal });
      resizeHandle.addEventListener('pointermove', function(e: PointerEvent) {
        if (!draggingWidth) return;
        var delta = currentSide === 'right' ? (startX - e.clientX) : (e.clientX - startX);
        var minW = typeof PANEL_WIDTH_MIN === 'number' ? PANEL_WIDTH_MIN : 220;
        var maxW = typeof PANEL_WIDTH_MAX === 'number' ? PANEL_WIDTH_MAX : 520;
        lastWidth = Math.max(minW, Math.min(maxW, Math.round(startWidth + delta)));
        panel.style.setProperty('width', lastWidth + 'px', 'important');
      }, { signal: listenersController.signal });
      var endResize = function() {
        if (!draggingWidth) return;
        draggingWidth = false;
        panel.classList.remove('toc-resizing');
        onResizeWidth && onResizeWidth(lastWidth);
      };
      resizeHandle.addEventListener('pointerup', endResize, { signal: listenersController.signal });
      resizeHandle.addEventListener('pointercancel', endResize, { signal: listenersController.signal });
    }

    var list = document.createElement('div');
    list.className = 'toc-list';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-orientation', 'vertical');
    list.setAttribute('aria-label', msg('tocTitle'));
    list.addEventListener('pointerenter', function() { pointerInList = true; }, { signal: listenersController.signal });
    list.addEventListener('pointerleave', function() { pointerInList = false; }, { signal: listenersController.signal });

    var panelTop = document.createElement('div');
    panelTop.className = 'toc-panel-top';

    // --- Filter box ---
    var searchWrap = document.createElement('div');
    searchWrap.className = 'toc-search-wrap';
    var searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.value = '';
    searchInput.className = 'toc-search';
    searchInput.setAttribute('autocomplete', 'off');
    searchInput.spellcheck = false;
    var searchLabel = msg('searchPlaceholder');
    searchInput.placeholder = searchLabel;
    searchInput.setAttribute('aria-label', searchLabel);
    searchWrap.appendChild(searchInput);
    var noMatch = document.createElement('div');
    noMatch.className = 'toc-empty';
    noMatch.setAttribute('role', 'status');
    noMatch.textContent = msg('searchNoMatch');
    noMatch.hidden = true;

    function itemHasChildren(index: number): boolean {
      if (index < 0 || index + 1 >= items.length) return false;
      var curLvl = items[index].level || 2;
      var nextLvl = items[index + 1].level || 2;
      return nextLvl > curLvl;
    }

    function isHiddenByCollapse(index: number): boolean {
      var curLvl = items[index].level || 2;
      var minLvl = curLvl;
      for (var i = index - 1; i >= 0; i--) {
        var lvl = items[i].level || 2;
        if (lvl < minLvl) {
          minLvl = lvl;
          if (items[i].el && collapsedParents.has(items[i].el)) return true;
          if (lvl <= 1) break;
        }
      }
      return false;
    }

    function hasChatbotItems(): boolean {
      for (var i = 0; i < items.length; i++) {
        if (items[i].source === 'user' || items[i].source === 'ai') return true;
      }
      return false;
    }

    function hasCustomSubHeadings(): boolean {
      for (var i = 0; i < items.length; i++) {
        if (items[i].source === 'custom-heading') return true;
      }
      return false;
    }

    function isItemShown(item: TocItem, index?: number): boolean {
      if (promptsOnly && (item.source === 'ai' || item.source === 'custom-heading')) return false;
      var q = String(searchInput.value || '').trim().toLowerCase();
      if (q) {
        return String(item.text || '').toLowerCase().indexOf(q) >= 0;
      }
      if (typeof index === 'number' && isHiddenByCollapse(index)) return false;
      return true;
    }

    function applyFilter(): void {
      var q = String(searchInput.value || '').trim();
      var shown = 0;
      for (var i = 0; i < items.length; i++) {
        var node = items[i]._node;
        var hit = isItemShown(items[i], i);
        if (hit) shown++;
        if (node) {
          node.hidden = !hit;
          var hasChild = itemHasChildren(i) && !(promptsOnly && (items[i].source === 'user' || items[i].source === 'custom'));
          node.classList.toggle('toc-item-collapsed', hasChild && !!items[i].el && collapsedParents.has(items[i].el));
        }
      }
      var hasSubToggle = hasChatbotItems() || hasCustomSubHeadings();
      if (promptsBtn) {
        promptsBtn.hidden = !hasSubToggle;
        if (hasSubToggle) syncPromptsButton();
      }
      // Stay visible while a query is typed even if updates shrink the list.
      searchWrap.hidden = items.length < CFG.SEARCH_MIN_ITEMS && !q;
      var hasVisibleTools = !searchWrap.hidden || !!dragHandle || !!menuBtn || !!pinBtn || (!!promptsBtn && !promptsBtn.hidden);
      panelTop.hidden = !hasVisibleTools;
      noMatch.hidden = !(q && items.length > 0 && shown === 0);
    }

    searchInput.addEventListener('input', applyFilter, { signal: listenersController.signal });
    // Keystrokes in the box are typing, not page hotkeys: keep them away from
    // the host page's own shortcut handlers (Escape still reaches the panel's
    // capture handler above). Enter jumps to the first visible match; ArrowDown
    // / ArrowUp moves focus straight into the visible list.
    searchInput.addEventListener('keydown', function(e: KeyboardEvent) {
      e.stopPropagation();
      if (e.key === 'Enter') {
        var firstIdx = items.length > 0 && isItemShown(items[0], 0) ? 0 : nextVisibleIndex(0, 1);
        if (firstIdx >= 0 && items[firstIdx] && items[firstIdx]._node) {
          e.preventDefault();
          handleItemClick(items[firstIdx], items[firstIdx]._node as HTMLElement, firstIdx, e);
        }
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!items.length) return;
        var targetIdx = e.key === 'ArrowDown'
          ? (isItemShown(items[0], 0) ? 0 : nextVisibleIndex(0, 1))
          : (isItemShown(items[items.length - 1], items.length - 1) ? items.length - 1 : nextVisibleIndex(items.length - 1, -1));
        if (targetIdx >= 0 && items[targetIdx] && items[targetIdx]._node) {
          e.preventDefault();
          setActiveIndex(targetIdx);
          try { (items[targetIdx]._node as HTMLElement).focus({ preventScroll: false }); } catch (_) {}
        }
      }
    }, { signal: listenersController.signal });
    ['keyup', 'keypress'].forEach(function(type) {
      searchInput.addEventListener(type, function(e: Event) { e.stopPropagation(); }, { signal: listenersController.signal });
    });

    // Next visible index from `from` in direction `dir` (-1/+1); -1 when none.
    function nextVisibleIndex(from: number, dir: number): number {
      for (var i = from + dir; i >= 0 && i < items.length; i += dir) {
        if (isItemShown(items[i], i)) return i;
      }
      return -1;
    }

    // --- Incremental update helpers ---
    var currentTocMeta = tocMeta || null;

    var renderListItems = function(): void {
      clearChildren(list);

      if (currentTocMeta && currentTocMeta.truncated) {
        var note = document.createElement('div');
        note.className = 'toc-empty';
        note.setAttribute('role', 'note');
        note.setAttribute('aria-live', 'polite');
        var max = currentTocMeta.maxItems || 400;
        if (currentTocMeta.reason === 'max-turns') {
          var turnsMsg = msg('truncatedRecentTurns', String(max));
          note.textContent = (turnsMsg && turnsMsg !== 'truncatedRecentTurns') ? turnsMsg : '';
          if (onLoadAllTurns && note.textContent) {
            var loadAllLink = document.createElement('span');
            loadAllLink.className = 'toc-load-all-link';
            loadAllLink.setAttribute('role', 'button');
            loadAllLink.tabIndex = 0;
            var loadLabel = msg('loadAllTurns');
            loadAllLink.textContent = (loadLabel && loadLabel !== 'loadAllTurns') ? loadLabel : 'Show all';
            loadAllLink.addEventListener('click', function(ev) {
              ev.preventDefault();
              ev.stopPropagation();
              onLoadAllTurns && onLoadAllTurns();
            });
            loadAllLink.addEventListener('keydown', function(ev) {
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                ev.stopPropagation();
                onLoadAllTurns && onLoadAllTurns();
              }
            });
            note.appendChild(document.createTextNode(' '));
            note.appendChild(loadAllLink);
          }
        } else {
          var msgWithMax = msg('truncatedNoticeWithMax', String(max));
          if (msgWithMax && msgWithMax !== 'truncatedNoticeWithMax') {
            note.textContent = msgWithMax;
          } else {
            var msgText = msg('truncatedNotice');
            note.textContent = (msgText && msgText !== 'truncatedNotice') ? msgText : '';
          }
        }
        if (note.textContent) list.appendChild(note);
      }

      if (!items.length) {
        var empty = document.createElement('div');
        empty.className = 'toc-empty';
        empty.setAttribute('role', 'status');
        empty.textContent = msg('emptyTocMessage');
        list.appendChild(empty);
      }
      applyFilter();
    };

    var syncFoldMarkers = function(): void {
      for (var i = 0; i < items.length; i++) {
        var node = items[i]._node;
        if (!node) continue;
        var hasChild = itemHasChildren(i);
        var existingFold = node.querySelector ? node.querySelector('.toc-item-fold') : null;
        if (hasChild && !existingFold) {
          var fold = document.createElement('span');
          fold.className = 'toc-item-fold';
          fold.setAttribute('aria-hidden', 'true');
          node.insertBefore ? node.insertBefore(fold, node.firstChild) : node.appendChild(fold);
          node.classList.add('toc-item-has-children');
        } else if (!hasChild && existingFold) {
          existingFold.remove();
          node.classList.remove('toc-item-has-children');
        }
      }
    };

    var renderItemButtonsFrom = function(startIndex: number): void {
      var frag = document.createDocumentFragment();
      items.forEach(function(item: TocItem, index: number) {
        if (index < startIndex) return;
        var btn = document.createElement('button');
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

    var renderItemButtons = function(): void {
      renderItemButtonsFrom(0);
    };

    function applyActiveNode(index: number, makeActive: boolean): void {
      var item = items[index];
      if (!item || !item._node) return;
      var node = item._node;
      node.classList.toggle('active', makeActive);
      if (makeActive) node.setAttribute('aria-selected', 'true');
      else node.removeAttribute('aria-selected');
      node.tabIndex = makeActive || (activeIndex < 0 && index === 0) ? 0 : -1;
    }

    var setActiveIndex = function(nextIndex: number): void {
      var normalized = Number.isFinite(nextIndex) ? nextIndex : -1;
      if (normalized === activeIndex) return;
      var prev = activeIndex;
      activeIndex = normalized;
      if (prev >= 0 && prev < items.length) applyActiveNode(prev, false);
      if (prev < 0 && items.length > 0 && activeIndex >= 0) applyActiveNode(0, false);
      if (activeIndex >= 0 && activeIndex < items.length) {
        applyActiveNode(activeIndex, true);
        // Keep the active item visible inside the scrollable outline list when
        // pinned open (skip while pointer is hovering the list to avoid fighting user scroll).
        var activeNode = items[activeIndex] && items[activeIndex]._node;
        if (activeNode && !activeNode.hidden && !pointerInList && typeof activeNode.scrollIntoView === 'function') {
          try { activeNode.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (_) {}
        }
      } else {
        applyActiveNode(0, false);
      }
    };

    var focusActive = function(): void {
      if (!items.length) return;
      var targetIdx = activeIndex >= 0 && activeIndex < items.length ? activeIndex : 0;
      var target = items[targetIdx];
      if (target && target._node) {
        try { (target._node as HTMLElement).focus({ preventScroll: false }); } catch (_) {}
      }
    };

    var focusSearch = function(): void {
      if (!searchWrap.hidden) {
        try { searchInput.focus({ preventScroll: true }); } catch (_) {}
        return;
      }
      focusActive();
    };

    var handleItemClick = function(item: TocItem, node: HTMLElement, index: number, e: MouseEvent | KeyboardEvent) {
      e.preventDefault();
      navLock && navLock.lock(NAV_LOCK_MS);
      setActiveIndex(index);
      onNavigate && onNavigate(item, index);

      try {
        scrollToElement(item.el);
      } catch (_) {
        try { item.el.scrollIntoView({ behavior: 'auto', block: 'start' }); } catch (_2) {}
      }
      unlockLater();
    };

    renderListItems();
    if (items.length > 0) {
      renderItemButtons();
    }

    onListClick = function(e: MouseEvent) {
      var target = e && e.target as HTMLElement | null;
      // Clicking the fold chevron toggles collapsing children without navigating
      var foldEl = target && target.closest ? target.closest('.toc-item-fold') as HTMLElement | null : null;
      var node: HTMLElement | null = target && target.closest ? target.closest('.toc-item') as HTMLElement | null : null;
      if (!node || !list.contains(node)) return;
      var idx = parseInt(node.dataset.index || '0', 10);
      var item = items[idx];
      if (!item) return;
      if (foldEl && item.el && itemHasChildren(idx)) {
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

    onListKeydown = function(e: KeyboardEvent) {
      var key = e.key;
      var node = e.target && (e.target as HTMLElement).closest ? (e.target as HTMLElement).closest('.toc-item') as HTMLElement | null : null;
      var currentIndex = node ? parseInt(node.dataset.index || '0', 10) : -1;

      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
        if (!items.length) return;
        e.preventDefault();
        var nextIndex = currentIndex >= 0 ? currentIndex : 0;
        var step = -1;
        if (key === 'ArrowDown') step = nextVisibleIndex(nextIndex, 1);
        else if (key === 'ArrowUp') step = nextVisibleIndex(nextIndex, -1);
        else if (key === 'Home') step = isItemShown(items[0], 0) ? 0 : nextVisibleIndex(0, 1);
        else step = isItemShown(items[items.length - 1], items.length - 1) ? items.length - 1 : nextVisibleIndex(items.length - 1, -1);
        if (step < 0) return;
        nextIndex = step;
        setActiveIndex(nextIndex);
        var nextItem = items[nextIndex];
        if (nextItem && nextItem._node) {
          (nextItem._node as HTMLElement).focus({ preventScroll: false });
        }
        return;
      }

      if (key !== 'Enter' && key !== ' ') return;
      if (!node || !list.contains(node)) return;
      var idx = parseInt(node.dataset.index || '0', 10);
      var item = items[idx];
      if (!item) return;
      e.preventDefault();
      handleItemClick(item, node, idx, e);
    };
    list.addEventListener('keydown', onListKeydown, { signal: listenersController.signal });

    if (dragHandle) panelTop.appendChild(dragHandle);
    panelTop.appendChild(searchWrap);
    if (promptsBtn) panelTop.appendChild(promptsBtn);
    if (menuBtn) panelTop.appendChild(menuBtn);
    if (pinBtn) panelTop.appendChild(pinBtn);
    if (resizeHandle) panel.appendChild(resizeHandle);
    panel.appendChild(panelTop);
    panel.appendChild(noMatch);
    panel.appendChild(list);
    applyFilter();
    (mountTarget || getTocShadowRootSync() || document.documentElement).appendChild(panel);

    // Show panel — optionally skip expand animation
    showRaf = requestAnimationFrame(function() {
      showRaf = null;
      if (cleanedUp) return;
      if (!panel || !panel.isConnected) return;
      panel.style.removeProperty('visibility');
      if (focusSearchOnOpen) focusSearch();
      else if (focusOnOpen) focusActive();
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

    var origRemove = panel.remove.bind(panel);

    var cleanup = function() {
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
      var t1 = !!(m1 && m1.truncated);
      var t2 = !!(m2 && m2.truncated);
      if (t1 !== t2) return false;
      if (!t1) return true;
      return String((m1 && m1.reason) || '') === String((m2 && m2.reason) || '');
    }

    function tryAppendUpdate(newItems: TocItem[], newTocMeta: TocMeta | null): boolean {
      if (items.length === 0 || newItems.length <= items.length) return false;
      if (!sameNoticeState(currentTocMeta, newTocMeta)) return false;
      for (var i = 0; i < items.length; i++) {
        var prev = items[i];
        var next = newItems[i];
        if (!next || next.el !== prev.el || next.text !== prev.text || next.level !== prev.level) return false;
      }
      var prevLen = items.length;
      for (var c = 0; c < prevLen; c++) {
        (newItems[c] as TocItem)._node = items[c]._node;
      }
      items = newItems;
      currentTocMeta = newTocMeta || null;
      renderItemButtonsFrom(prevLen);
      return true;
    }

    function getFocusedListItem(): { el: Element | null; text: string; index: number } | null {
      try {
        var rootNode = panel.getRootNode ? (panel.getRootNode() as ShadowRoot | Document) : document;
        var activeEl = (rootNode && (rootNode as any).activeElement) || document.activeElement;
        if (!activeEl || !list.contains || !list.contains(activeEl as Node)) return null;
        var idx = parseInt(((activeEl as HTMLElement).dataset && (activeEl as HTMLElement).dataset.index) || '-1', 10);
        var cur = idx >= 0 && idx < items.length ? items[idx] : null;
        return { el: (cur && cur.el) || null, text: (cur && cur.text) || '', index: idx };
      } catch (_) {
        return null;
      }
    }

    var updateItems = function(newItems: TocItem[], newTocMeta: TocMeta | null): boolean {
      if (cleanedUp) return false;
      if (!panel || !panel.isConnected) return false;

      if (isTocContentIdentical(items, newItems)) return false;

      if (items.length === 0 && newItems.length === 0) {
        if ((!currentTocMeta || !currentTocMeta.truncated) && (!newTocMeta || !newTocMeta.truncated)) {
          return false;
        }
      }

      if (tryAppendUpdate(newItems, newTocMeta || null)) return true;

      var focusedBefore = getFocusedListItem();
      var prevScrollTop = typeof list.scrollTop === 'number' ? list.scrollTop : 0;

      items = newItems;
      currentTocMeta = newTocMeta || null;

      renderListItems();
      if (items.length > 0) {
        renderItemButtons();
      }
      if (prevScrollTop > 0) {
        try { list.scrollTop = prevScrollTop; } catch (_) {}
      }
      if (focusedBefore && items.length > 0) {
        var restoreIdx = -1;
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
        var restoreNode = restoreIdx >= 0 ? items[restoreIdx] && items[restoreIdx]._node : null;
        if (restoreNode && !restoreNode.hidden && typeof restoreNode.focus === 'function') {
          try { restoreNode.focus({ preventScroll: true }); } catch (_) {}
        }
      }

      return true;
    };

    return {
      remove() { panel.remove(); },
      setActiveIndex,
      updateItems,
      focusActive,
      focusSearch,
      focusMenuButton,
      setMenuOpen,
      setPinned,
      setPromptsOnly,
      setPanelWidth,
      setSide
    };
  }
