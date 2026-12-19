
'use strict';

import { msg, getBadgePosByHost, setBadgePosByHost, cleanupOwnedElements, normalizeSide } from '../utils/toc-utils.js';
import { createDragController, DragState } from '../utils/drag-helper.js';
import { EXTENSION_OWNER } from '../utils/constants.js';
import { getTocShadowRootSync } from './shadow-root.js';

var CFG = {
  CLOSE_DELAY_MS: 250,
  PROGRAMMATIC_CLOSE_DELAY_MS: 1800,
  SAFE_MARGIN_PX: 12,
  DEFAULT_TOP_MIN: 120,
  DEFAULT_HEIGHT: 75
};

function normalizeMode(mode: string): string {
  return mode === 'peek' || mode === 'pinned' ? mode : 'collapsed';
}

function clampDockTop(top: number, viewportHeight: number, dockHeight: number, safeMargin: number): number {
  var max = Math.max(safeMargin, viewportHeight - dockHeight - safeMargin);
  return Math.max(safeMargin, Math.min(max, top));
}

interface BadgePos {
  x: number;
  y: number;
  anchorX?: string;
  pinned?: boolean;
}

function resolveDockSide(pos: BadgePos | null, viewportWidth: number, fallbackSide: string): string {
  if (pos && (pos.anchorX === 'left' || pos.anchorX === 'right')) return pos.anchorX;
  if (pos && Number.isFinite(pos.x)) return pos.x <= viewportWidth / 2 ? 'left' : 'right';
  return fallbackSide === 'left' ? 'left' : 'right';
}

interface DockItem {
  el?: Element;
  text: string;
  level: number;
  source?: string;
}

/**
 * Compute the preview window [start, end) around the active item. Returning
 * the index range (not sliced items) lets renderPreview stamp dataset.index
 * directly instead of reverse-looking each item up with indexOf.
 */
function previewWindowRange(total: number, activeIndex: number, limit: number): { start: number; end: number } {
  var size = Math.max(1, limit || 12);
  if (!(total > size)) return { start: 0, end: Math.max(0, total) };
  var safeIndex = Number.isFinite(activeIndex) && activeIndex >= 0 ? activeIndex : 0;
  var start = Math.max(0, Math.min(total - size, safeIndex - Math.floor(size / 2)));
  return { start: start, end: start + size };
}

interface DockStateControllerOptions {
  initialMode?: string;
  closeDelayMs?: number;
  onChange?: (next: string, prev: string) => void;
}

function createDockStateController(options: DockStateControllerOptions) {
  options = options || {};
  var mode = normalizeMode(options.initialMode || '');
  var closeDelayMs = Number.isFinite(options.closeDelayMs) ? options.closeDelayMs : CFG.CLOSE_DELAY_MS;
  var onChange = options.onChange;
  var closeTimer: ReturnType<typeof setTimeout> | null = null;
  var destroyed = false;

  function cancelCollapse() {
    if (closeTimer != null) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  }

  function setMode(next: string): string {
    if (destroyed) return mode;
    next = normalizeMode(next);
    if (next !== 'peek') cancelCollapse();
    if (next === mode) return mode;
    var prev = mode;
    mode = next;
    if (onChange) onChange(next, prev);
    return mode;
  }

  function collapse() {
    return setMode('collapsed');
  }

  function peek() {
    if (mode === 'collapsed') return setMode('peek');
    return mode;
  }

  function pin() {
    return setMode('pinned');
  }

  function unpin() {
    if (mode === 'pinned') return setMode('peek');
    return mode;
  }

  function togglePinned() {
    return mode === 'pinned' ? unpin() : pin();
  }

  function activate() {
    return mode === 'collapsed' ? peek() : collapse();
  }

  function scheduleCollapse(delayMs?: number): void {
    cancelCollapse();
    if (destroyed || mode !== 'peek') return;
    var finalDelayMs = Number.isFinite(delayMs) ? delayMs : closeDelayMs;
    closeTimer = setTimeout(function() {
      closeTimer = null;
      if (!destroyed && mode === 'peek') collapse();
    }, finalDelayMs);
  }

  function destroy() {
    destroyed = true;
    cancelCollapse();
  }

  return {
    activate: activate,
    cancelCollapse: cancelCollapse,
    collapse: collapse,
    destroy: destroy,
    getMode: function() { return mode; },
    peek: peek,
    pin: pin,
    unpin: unpin,
    togglePinned: togglePinned,
    scheduleCollapse: scheduleCollapse,
    setMode: setMode
  };
}

interface EdgeDockOptions {
  side?: string;
  items?: DockItem[];
  initialMode?: string;
  defaultPinned?: boolean;
  closeDelayMs?: number;
  onNavigate?: (item: DockItem, index: number) => void;
  onRefresh?: () => void;
  onPick?: () => void;
  onSiteConfig?: () => void;
  onSideChange?: (side: string) => void;
  onModeChange?: (next: string, prev: string, info?: { keyboard?: boolean }) => void;
  onMenuOpenChange?: (open: boolean) => void;
  onDeactivate?: () => void;
}

export function renderEdgeDock(options: EdgeDockOptions) {
  options = options || {};
  cleanupOwnedElements('.toc-edge-dock[data-toc-owner="' + EXTENSION_OWNER + '"]');

  var side: string = normalizeSide(options.side);
  var destroyed = false;
  var lastPointerType: string = 'mouse';
  var pointerInsideRoot = false;
  var suppressClick = false;
  var persistTimer: ReturnType<typeof setTimeout> | null = null;
  var resizeRaf: number | null = null;
  var menuCloseTimer: ReturnType<typeof setTimeout> | null = null;
  var openedByHover = false;
  var dockItems: DockItem[] = Array.isArray(options.items) ? options.items : [];
  var activeIndex = -1;
  // When true, the dock hides itself entirely while it has zero items (a page
  // with no TOC content and no user-configured selectors). The observer-driven
  // setItems() re-shows it as soon as headings appear, so late-loading pages
  // still work. Pages with custom selectors never hide — the picker/settings
  // entry points must stay reachable there.
  var emptyHidden = false;

  function applyEmptyState(): void {
    root.classList.toggle('toc-dock-empty', emptyHidden && dockItems.length === 0);
  }
  // Tracks whether the most recent input was keyboard (vs pointer), so a
  // keyboard-driven expansion can move focus into the panel (a11y) without
  // stealing focus on hover.
  var lastInputWasKeyboard = false;

  var root = document.createElement('aside');
  var ac = new AbortController();
  root.className = 'toc-edge-dock toc-edge-dock-' + side;
  root.setAttribute('data-toc-owner', EXTENSION_OWNER);
  root.setAttribute('aria-label', msg('dockLabel') || 'TOC tools');
  root.style.setProperty('visibility', 'hidden', 'important');

  var panelHost = document.createElement('div');
  panelHost.className = 'toc-edge-dock-panel-host';
  panelHost.id = 'toc-edge-dock-panel-' + Math.random().toString(36).slice(2);
  panelHost.hidden = true;

  var quickMenu = document.createElement('div');
  quickMenu.className = 'toc-edge-dock-menu';
  quickMenu.hidden = true;

  var toolbar = document.createElement('div');
  toolbar.className = 'toc-edge-dock-toolbar';
  toolbar.setAttribute('role', 'toolbar');

  var tocButton = document.createElement('div');
  tocButton.className = 'toc-edge-dock-button toc-edge-dock-toc';
  tocButton.tabIndex = 0;
  // This element toggles the TOC panel on Enter/Space and carries
  // aria-expanded/aria-controls, so role="button" is the correct semantics
  // (role="group" announced it as a passive container to AT).
  tocButton.setAttribute('role', 'button');
  tocButton.setAttribute('aria-label', msg('dockLabel') || 'TOC tools');
  var preview = document.createElement('span');
  preview.className = 'toc-edge-dock-preview';
  // The preview lines inside are the interactive bits; the wrapper is decorative.
  preview.setAttribute('role', 'presentation');
  tocButton.replaceChildren(preview);
  tocButton.setAttribute('aria-controls', panelHost.id);
  tocButton.setAttribute('aria-expanded', 'false');

  // Track the current preview window to enable incremental active-class updates
  var previewWindowStart = -1;
  var previewWindowSize = 0;

  function renderPreview() {
    var prevFocusedIndex = -1;
    try {
      var activeEl = (root.getRootNode() as ShadowRoot | Document).activeElement as HTMLElement | null;
      if (activeEl && preview.contains(activeEl)) {
        prevFocusedIndex = parseInt(activeEl.dataset && activeEl.dataset.index || '-1', 10);
      }
    } catch (_) {}
    preview.replaceChildren();
    var range = previewWindowRange(dockItems.length, activeIndex, 12);
    previewWindowStart = range.start;
    previewWindowSize = range.end - range.start;
    if (dockItems.length === 0 && !emptyHidden) {
      var placeholder = document.createElement('span');
      placeholder.className = 'toc-edge-dock-preview-empty';
      placeholder.setAttribute('aria-hidden', 'true');
      preview.appendChild(placeholder);
    }
    var restoredFocusBtn: HTMLButtonElement | null = null;
    for (var idx = range.start; idx < range.end; idx++) {
      var item = dockItems[idx];
      if (!item) continue;
      var line = document.createElement('button');
      line.type = 'button';
      line.className = 'toc-edge-dock-preview-line';
      line.dataset.index = String(idx);
      line.setAttribute('aria-label', item && item.text ? item.text : 'TOC item');
      if (idx === activeIndex) {
        line.classList.add('toc-edge-dock-preview-line-active');
        line.setAttribute('aria-current', 'location');
      }
      line.dataset.level = String(Math.max(1, Math.min(6, Number(item && item.level) || 2)));
      if (item && item.source) line.dataset.source = item.source;
      preview.appendChild(line);
      if (prevFocusedIndex >= 0 && (idx === prevFocusedIndex || (!restoredFocusBtn && idx === activeIndex))) {
        restoredFocusBtn = line;
      }
    }
    if (prevFocusedIndex >= 0) {
      var fallbackLine = restoredFocusBtn || (preview.firstChild as HTMLElement | null);
      if (fallbackLine && typeof fallbackLine.focus === 'function') {
        try { fallbackLine.focus({ preventScroll: true }); } catch (_) {}
      }
    }
  }

  /**
   * Update the active highlight without re-rendering the entire preview.
   * Falls back to full render if the window needs to slide.
   */
  function updatePreviewActive(nextIndex: number): void {
    if (previewWindowStart < 0 || !preview.children.length) {
      renderPreview();
      return;
    }
    // Check if the new active index is within the current window
    var inWindow = nextIndex >= previewWindowStart && nextIndex < previewWindowStart + previewWindowSize;
    if (!inWindow) {
      renderPreview();
      return;
    }
    // Toggle active class on old and new items — no DOM rebuild
    var children = preview.children;
    for (var i = 0; i < children.length; i++) {
      var child = children[i] as HTMLElement;
      var idx = parseInt(child.dataset.index || '-1', 10);
      if (idx === nextIndex) {
        child.classList.add('toc-edge-dock-preview-line-active');
        child.setAttribute('aria-current', 'location');
      } else {
        child.classList.remove('toc-edge-dock-preview-line-active');
        child.removeAttribute('aria-current');
      }
    }
  }
  renderPreview();

  function navigatePreviewItem(index: number): void {
    var item = dockItems[index];
    if (!item) return;
    options.onNavigate && options.onNavigate(item, index);
  }

  function onPreviewClick(e: MouseEvent): void {
    var line = e && e.target && (e.target as HTMLElement).closest ? (e.target as HTMLElement).closest('.toc-edge-dock-preview-line') : null;
    if (!line || !preview.contains(line)) return;
    e.preventDefault();
    e.stopPropagation();
    navigatePreviewItem(parseInt((line as HTMLElement).dataset.index || '0', 10));
  }

  toolbar.appendChild(tocButton);
  root.appendChild(panelHost);
  root.appendChild(quickMenu);
  root.appendChild(toolbar);
  (getTocShadowRootSync() ?? document.documentElement).appendChild(root);

  function setMenuVisible(visible: boolean): void {
    var wasHidden = quickMenu.hidden;
    quickMenu.hidden = !visible;
    if (wasHidden !== quickMenu.hidden) {
      options.onMenuOpenChange && options.onMenuOpenChange(visible);
    }
  }

  function closeMenu() {
    cancelMenuClose();
    openedByHover = false;
    setMenuVisible(false);
  }

  function cancelMenuClose() {
    if (menuCloseTimer != null) {
      clearTimeout(menuCloseTimer);
      menuCloseTimer = null;
    }
  }

  function scheduleMenuClose() {
    cancelMenuClose();
    if (quickMenu.hidden) return;
    menuCloseTimer = setTimeout(closeMenu, CFG.CLOSE_DELAY_MS);
  }

  function openMenu(focusFirst?: boolean, byHover?: boolean) {
    cancelMenuClose();
    openedByHover = !!byHover;
    setMenuVisible(true);
    if (focusFirst) {
      // Move focus to the first menu item when opened via keyboard or click
      // (the role="menu" contract) — NOT on hover, which would steal focus.
      try {
        var first = quickMenu.querySelector('[role="menuitem"]') as HTMLElement | null;
        if (first) first.focus();
      } catch (_) {}
    }
  }

  function runMenuAction(callback: (() => void) | undefined): void {
    closeMenu();
    if (callback) callback();
  }

  function createMenuButton(labelKey: string, fallbackText: string, callback: (() => void) | undefined): HTMLButtonElement {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'toc-edge-dock-menu-item';
    button.setAttribute('role', 'menuitem');
    var label = msg(labelKey);
    button.textContent = (label && label !== labelKey) ? label : fallbackText;
    button.addEventListener('click', function() { runMenuAction(callback); });
    quickMenu.appendChild(button);
    return button;
  }

  quickMenu.setAttribute('role', 'menu');
  createMenuButton('buttonRefresh', 'Refresh', options.onRefresh);
  createMenuButton('buttonPickElement', 'Pick element', function() {
    if (controller.getMode() === 'peek') controller.collapse();
    options.onPick && options.onPick();
  });
  createMenuButton('buttonSiteConfig', 'Site settings', options.onSiteConfig);
  var sideButton = createMenuButton('dockMoveToLeft', 'Move to left', function() {
    updateSide(side === 'left' ? 'right' : 'left', true);
  });
  createMenuButton('dockDeactivate', 'Close TOC', function() {
    options.onDeactivate && options.onDeactivate();
  });

  var controller = createDockStateController({
    initialMode: options.initialMode,
    closeDelayMs: options.closeDelayMs,
    onChange: function(next: string, prev: string): void {
      if (next === 'collapsed') closeMenu();
      root.setAttribute('data-mode', next);
      tocButton.setAttribute('aria-expanded', next === 'collapsed' ? 'false' : 'true');
      panelHost.hidden = next === 'collapsed';
      // Signal whether this expansion was keyboard-driven so the app can move
      // focus into the panel. Only meaningful when expanding (peek).
      var info = next !== 'collapsed' ? { keyboard: lastInputWasKeyboard } : undefined;
      options.onModeChange && options.onModeChange(next, prev, info);
    }
  });
  root.setAttribute('data-mode', controller.getMode());
  tocButton.setAttribute('aria-expanded', controller.getMode() === 'collapsed' ? 'false' : 'true');
  panelHost.hidden = controller.getMode() === 'collapsed';

  function updateSide(nextSide: string, persist: boolean): void {
    side = nextSide === 'left' ? 'left' : 'right';
    root.classList.toggle('toc-edge-dock-left', side === 'left');
    root.classList.toggle('toc-edge-dock-right', side === 'right');
    var key = side === 'left' ? 'dockMoveToRight' : 'dockMoveToLeft';
    var fallback = side === 'left' ? 'Move to right' : 'Move to left';
    var text = msg(key);
    sideButton.textContent = (text && text !== key) ? text : fallback;
    if (persist) {
      if (controller.getMode() === 'peek') {
        controller.collapse();
      }
      persistPosition();
      options.onSideChange && options.onSideChange(side);
    }
  }

  function dockHeight() {
    return toolbar.offsetHeight || CFG.DEFAULT_HEIGHT;
  }

  function clampTop(top: number): number {
    return clampDockTop(top, window.innerHeight, dockHeight(), CFG.SAFE_MARGIN_PX);
  }

  function setTop(top: number): void {
    root.style.setProperty('top', clampTop(top) + 'px', 'important');
  }

  function centerY() {
    var rect = toolbar.getBoundingClientRect();
    return rect.top + rect.height / 2;
  }

  function persistPosition() {
    var y = centerY();
    var x = side === 'left' ? 0 : window.innerWidth;
    setBadgePosByHost(location.host, { x: x, y: y, anchorX: side, pinned: controller.getMode() === 'pinned' });
  }

  async function restorePosition() {
    var fallbackTop = Math.max(CFG.DEFAULT_TOP_MIN, window.innerHeight / 4);
    setTop(fallbackTop);
    try {
      var pos = await getBadgePosByHost(location.host);
      if (destroyed || !root.isConnected) return;
      updateSide(resolveDockSide(pos, window.innerWidth, side), false);
      if (pos && Number.isFinite(pos.y)) setTop(pos.y - dockHeight() / 2);
      root.style.removeProperty('visibility');
      var shouldPin = pos && typeof pos.pinned === 'boolean' ? pos.pinned : !!options.defaultPinned;
      if (shouldPin && controller.getMode() === 'collapsed') {
        controller.pin();
      }
    } catch (_) {
      if (!destroyed && root.isConnected) root.style.removeProperty('visibility');
    }
  }

  updateSide(side, false);
  restorePosition();

  var dragController = createDragController({
    element: root,
    shouldStart: function(e: PointerEvent): boolean {
      var t = e && (e.target as HTMLElement);
      if (!t || !t.closest) return false;
      if (
        t.closest('button, input, a, select, textarea, .toc-resize-handle, .toc-edge-dock-preview-line, .toc-edge-dock-menu')
      ) {
        return false;
      }
      return !!(
        t.closest('.toc-drag-handle') ||
        t.closest('.toc-panel-top') ||
        t.closest('.toc-edge-dock-toc')
      );
    },
    getRect: function() { return root.getBoundingClientRect(); },
    onStart: function() {
      closeMenu();
      root.classList.add('toc-edge-dock-dragging');
    },
    onMove: function(drag: DragState, e: PointerEvent): void {
      setTop(e.clientY - drag.offsetY);
    },
    onEnd: function(drag: DragState): void {
      root.classList.remove('toc-edge-dock-dragging');
      if (!drag.moved || drag.cancelled) return;
      suppressClick = true;
      setTimeout(function() { suppressClick = false; }, 0);
      persistPosition();
    }
  });

  function isPointerInsideRoot(): boolean {
    if (pointerInsideRoot) return true;
    try {
      return !!(root.matches && root.matches(':hover'));
    } catch (_) {
      return false;
    }
  }

  function onRootPointerEnter() {
    pointerInsideRoot = true;
    controller.cancelCollapse();
    cancelMenuClose();
  }

  function searchHasFocus(): boolean {
    try {
      var active = (root.getRootNode() as ShadowRoot | Document).activeElement;
      return !!(active && active.classList && active.classList.contains('toc-search'));
    } catch (_) {
      return false;
    }
  }

  function onRootPointerLeave(e: PointerEvent): void {
    if (e && e.relatedTarget && root.contains(e.relatedTarget as Node)) return;
    pointerInsideRoot = false;
    // Typing in the outline's filter box: leaving with the pointer must not
    // close the panel under the user's hands.
    if (searchHasFocus()) return;
    if (lastPointerType !== 'touch') controller.scheduleCollapse();
    scheduleMenuClose();
  }

  function onTocPointerEnter(e: PointerEvent): void {
    lastPointerType = (e && e.pointerType) || 'mouse';
    lastInputWasKeyboard = false;
    if (lastPointerType !== 'touch') {
      closeMenu();
      controller.peek();
    }
  }

  function onTocPointerDown(e: PointerEvent): void {
    lastPointerType = (e && e.pointerType) || 'mouse';
  }

  function handleMenuEnter(e: PointerEvent): void {
    lastPointerType = (e && e.pointerType) || 'mouse';
    lastInputWasKeyboard = false;
    if (lastPointerType !== 'touch') {
      if (quickMenu.hidden) openMenu(false, true);
      else cancelMenuClose();
    }
  }

  function handleMenuLeave(e: PointerEvent): void {
    var rel = e && (e.relatedTarget as Node | null);
    if (rel && quickMenu.contains(rel)) return;
    if (lastPointerType !== 'touch') scheduleMenuClose();
  }

  function handleMenuClick(e?: MouseEvent): void {
    if (suppressClick) return;
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    if (quickMenu.hidden) {
      openMenu(true, false);
    } else if (openedByHover) {
      openedByHover = false;
    } else {
      closeMenu();
    }
  }

  function handleMenuKeydown(e: KeyboardEvent): void {
    if (!e) return;
    lastInputWasKeyboard = true;
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      openMenu(true, false);
    }
  }

  function onQuickMenuPointerEnter(): void {
    cancelMenuClose();
    controller.cancelCollapse();
  }

  function onQuickMenuPointerLeave(e: PointerEvent): void {
    var rel = e && (e.relatedTarget as HTMLElement | null);
    if (rel && rel.closest && rel.closest('.toc-menu-btn')) return;
    if (lastPointerType !== 'touch') scheduleMenuClose();
  }

  function onTocClick() {
    if (suppressClick || lastPointerType !== 'touch') return;
    closeMenu();
    controller.activate();
  }

  function onRootFocusIn(e: FocusEvent): void {
    controller.cancelCollapse();
    cancelMenuClose();
    var t = e && (e.target as HTMLElement | null);
    if (
      t &&
      (
        t === tocButton ||
        (t.closest && t.closest('.toc-edge-dock-preview-line'))
      )
    ) {
      closeMenu();
      controller.peek();
    }
  }

  function onRootFocusOut(e: FocusEvent): void {
    if (e && e.relatedTarget && root.contains(e.relatedTarget as Node)) return;
    // A TOC refresh rebuilds the list DOM and detaches whichever item button
    // the user just clicked, firing focusout with relatedTarget === null.
    // Never collapse while the pointer is still hovering inside the dock/panel
    // (or in touch mode, where peeks close only via outside tap / toggle).
    if (isPointerInsideRoot() || lastPointerType === 'touch') return;
    controller.scheduleCollapse();
    scheduleMenuClose();
  }

  function onRootKeydown(e: KeyboardEvent): void {
    lastInputWasKeyboard = true;
    if (e && (e.key === 'Enter' || e.key === ' ') && e.target === tocButton) {
      e.preventDefault();
      // Activate directly for keyboard users (onTocClick is touch-only).
      closeMenu();
      controller.activate();
      return;
    }
    // role="menu" arrow-key navigation between items (the menu contract).
    if (e && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      var kt = e.target as HTMLElement | null;
      var menuItem = kt && kt.closest ? kt.closest('[role="menuitem"]') as HTMLElement | null : null;
      if (menuItem && quickMenu.contains(menuItem)) {
        e.preventDefault();
        var menuItems = Array.prototype.slice.call(quickMenu.querySelectorAll('[role="menuitem"]')) as HTMLElement[];
        if (menuItems.length) {
          var cur = menuItems.indexOf(menuItem);
          var nextIdx = e.key === 'ArrowDown' ? (cur + 1) % menuItems.length : (cur - 1 + menuItems.length) % menuItems.length;
          menuItems[nextIdx].focus();
        }
        return;
      }
    }
    if (!e || e.key !== 'Escape') return;
    if (!quickMenu.hidden) {
      e.preventDefault();
      closeMenu();
      var menuTrigger = root.querySelector('.toc-menu-btn') as HTMLElement | null;
      if (menuTrigger && typeof menuTrigger.focus === 'function') {
        try { menuTrigger.focus(); } catch (_) {}
      } else {
        tocButton.focus();
      }
      return;
    }
    controller.collapse();
    tocButton.focus();
  }

  function pointerPathInfo(e: PointerEvent): { insideRoot: boolean; insideMenu: boolean; insideMenuTrigger: boolean } {
    var path: EventTarget[] = [];
    try { path = (e && e.composedPath && e.composedPath()) || []; } catch (_) {}
    var insideRoot = path.indexOf(root) >= 0;
    var insideMenu = path.indexOf(quickMenu) >= 0;
    var insideMenuTrigger = false;
    for (var i = 0; i < path.length; i++) {
      var n = path[i] as HTMLElement | null;
      if (n && n.classList && n.classList.contains('toc-menu-btn')) {
        insideMenuTrigger = true;
        break;
      }
    }
    return { insideRoot: insideRoot, insideMenu: insideMenu, insideMenuTrigger: insideMenuTrigger };
  }

  function onDocumentPointerDown(e: PointerEvent): void {
    // When mounted inside a CLOSED shadow root, `e.composedPath()` on a
    // `document` listener stops at the shadow host and never includes `root`.
    // Closing here would hide `quickMenu` on pointerdown before a menu item's
    // `click` event can fire! Defer events aimed at our shadow host to the
    // shadow-root listener below, which runs inside the closed boundary where
    // `composedPath()` sees `root`.
    var sr = getTocShadowRootSync();
    if (sr && sr.host) {
      var hitsHost = e && e.target === sr.host;
      if (!hitsHost) {
        try { hitsHost = !!(e && e.composedPath && e.composedPath().indexOf(sr.host) >= 0); } catch (_) {}
      }
      if (hitsHost) return;
    }
    handleOutsidePointerDown(pointerPathInfo(e));
  }

  function onShadowPointerDown(e: PointerEvent): void {
    handleOutsidePointerDown(pointerPathInfo(e));
  }

  function handleOutsidePointerDown(info: { insideRoot: boolean; insideMenu: boolean; insideMenuTrigger: boolean }): void {
    lastInputWasKeyboard = false;
    if (!quickMenu.hidden && !info.insideMenu && !info.insideMenuTrigger) closeMenu();
    if (
      lastPointerType === 'touch' &&
      controller.getMode() === 'peek' &&
      !info.insideRoot
    ) {
      controller.collapse();
    }
  }

  function onResize() {
    if (resizeRaf != null) return;
    resizeRaf = requestAnimationFrame(function() {
      resizeRaf = null;
      if (destroyed || !root.isConnected) return;
      setTop(parseFloat(root.style.top) || CFG.DEFAULT_TOP_MIN);
      if (persistTimer) clearTimeout(persistTimer);
      persistTimer = setTimeout(function() {
        persistTimer = null;
        persistPosition();
      }, 160);
    });
  }

  root.addEventListener('pointerenter', onRootPointerEnter, { signal: ac.signal });
  root.addEventListener('pointerleave', onRootPointerLeave, { signal: ac.signal });
  root.addEventListener('focusin', onRootFocusIn, { signal: ac.signal });
  root.addEventListener('focusout', onRootFocusOut, { signal: ac.signal });
  root.addEventListener('keydown', onRootKeydown, { signal: ac.signal });
  tocButton.addEventListener('pointerenter', onTocPointerEnter, { signal: ac.signal });
  tocButton.addEventListener('pointerdown', onTocPointerDown, { signal: ac.signal });
  tocButton.addEventListener('click', onTocClick, { signal: ac.signal });
  preview.addEventListener('click', onPreviewClick, { signal: ac.signal });
  quickMenu.addEventListener('pointerenter', onQuickMenuPointerEnter, { signal: ac.signal });
  quickMenu.addEventListener('pointerleave', onQuickMenuPointerLeave, { signal: ac.signal });
  document.addEventListener('pointerdown', onDocumentPointerDown, { capture: true, signal: ac.signal });
  var shadowRoot = getTocShadowRootSync();
  if (shadowRoot && shadowRoot.addEventListener) {
    shadowRoot.addEventListener('pointerdown', onShadowPointerDown as EventListener, { capture: true, signal: ac.signal });
  }
  window.addEventListener('resize', onResize, { passive: true, signal: ac.signal });

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    controller.destroy();
    dragController.destroy();
    if (persistTimer) clearTimeout(persistTimer);
    cancelMenuClose();
    if (resizeRaf != null) cancelAnimationFrame(resizeRaf);
    ac.abort();
    root.remove();
  }

  root.__TOC_CLEANUP__ = destroy;

  return {
    closeMenu: closeMenu,
    collapse: function(opts?: { focus?: boolean }) {
      closeMenu();
      controller.collapse();
      if (opts && opts.focus) {
        tocButton.focus();
      }
    },
    destroy: destroy,
    getMode: controller.getMode,
    getPanelHost: function() { return panelHost; },
    getSide: function() { return side; },
    handleMenuClick: handleMenuClick,
    handleMenuEnter: handleMenuEnter,
    handleMenuKeydown: handleMenuKeydown,
    handleMenuLeave: handleMenuLeave,
    isMenuOpen: function() { return !quickMenu.hidden; },
    isPinned: function() { return controller.getMode() === 'pinned'; },
    pin: function() {
      closeMenu();
      var m = controller.pin();
      persistPosition();
      return m;
    },
    togglePinned: function() {
      closeMenu();
      var m = controller.togglePinned();
      persistPosition();
      return m;
    },
    peek: function(opts?: { autoCollapse?: boolean }) {
      closeMenu();
      controller.peek();
      if (opts && opts.autoCollapse) controller.scheduleCollapse(CFG.PROGRAMMATIC_CLOSE_DELAY_MS);
    },
    setActiveIndex: function(nextIndex: number) {
      activeIndex = Number.isFinite(nextIndex) ? nextIndex : -1;
      updatePreviewActive(activeIndex);
    },
    setItems: function(nextItems: DockItem[]) {
      dockItems = Array.isArray(nextItems) ? nextItems : [];
      if (activeIndex >= dockItems.length) activeIndex = -1;
      renderPreview();
      applyEmptyState();
    },
    setEmptyHidden: function(hidden: boolean) {
      var next = !!hidden;
      var changed = next !== emptyHidden;
      emptyHidden = next;
      if (changed && dockItems.length === 0) renderPreview();
      applyEmptyState();
    },
    setSide: function(nextSide: string) { updateSide(nextSide, true); }
  };
}
