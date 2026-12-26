import { msg, msgOr, isTocContentIdentical, normalizeSide, safe } from '../utils/core-utils.js';
import { scrollToElement, cleanupOwnedElements } from '../utils/dom-utils.js';
import { EXTENSION_OWNER, PANEL_WIDTH_MIN, PANEL_WIDTH_MAX } from '../utils/constants.js';
import type { TocItem, TocMeta } from '../utils/toc-builder.js';
import { NAV_LOCK_MS, type NavLock } from '../core/nav-lock.js';
import { getTocShadowRootSync } from './shadow-root.js';

const EXPAND_ANIM_MS = 300;
const SVG_NS = 'http://www.w3.org/2000/svg';

const ICONS = {
  prompts: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  pick: ['M12 2v4', 'M12 18v4', 'M2 12h4', 'M18 12h4', 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z'],
  config: ['M4 6h16', 'M4 12h16', 'M4 18h16', 'M9 4v4', 'M15 10v4', 'M11 16v4'],
  moveRight: ['M20 5v14', 'M10 8l4 4-4 4', 'M14 12H4'],
  moveLeft: ['M4 5v14', 'M14 8l-4 4 4 4', 'M10 12h10'],
  showList: [
    'M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z',
    'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  ],
  hideList: [
    'M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68',
    'M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61',
    'M9.88 9.88a3 3 0 1 0 4.24 4.24',
    'M2 2l20 20',
  ],
  pin: [
    'M12 17v5',
    'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
  ],
} as const;

function clampPanelWidth(width: number): number {
  return Math.max(PANEL_WIDTH_MIN, Math.min(PANEL_WIDTH_MAX, Math.round(width)));
}

function setBtnSvgPaths(btn: HTMLButtonElement, paths: readonly string[]): void {
  safe(() => {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    for (const d of paths) {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    btn.replaceChildren(svg);
  });
}

function createToolbarButton(opts: {
  className: string;
  paths?: readonly string[];
  label?: string;
  onClick: () => void;
  signal: AbortSignal;
}): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = opts.className;
  if (opts.paths) setBtnSvgPaths(btn, opts.paths);
  if (opts.label) {
    btn.title = opts.label;
    btn.setAttribute('aria-label', opts.label);
  }
  btn.addEventListener(
    'click',
    (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      opts.onClick();
    },
    { signal: opts.signal }
  );
  return btn;
}

function attachWidthResizeHandle(
  panel: HTMLElement,
  getSide: () => 'left' | 'right',
  onResizeWidth: (width: number) => void,
  signal: AbortSignal
): HTMLDivElement {
  const handle = document.createElement('div');
  handle.className = 'toc-resize-handle';
  handle.setAttribute('aria-hidden', 'true');
  let dragging = false;
  let startX = 0;
  let startWidth = 320;
  let lastWidth = 320;

  handle.addEventListener(
    'pointerdown',
    (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      startX = e.clientX;
      startWidth = panel.getBoundingClientRect?.().width || 320;
      lastWidth = startWidth;
      panel.classList.add('toc-resizing');
      safe(() => handle.setPointerCapture?.(e.pointerId));
    },
    { signal }
  );

  handle.addEventListener(
    'pointermove',
    (e: PointerEvent) => {
      if (!dragging) return;
      const delta = getSide() === 'right' ? startX - e.clientX : e.clientX - startX;
      lastWidth = clampPanelWidth(startWidth + delta);
      panel.style.width = `${lastWidth}px`;
    },
    { signal }
  );

  const endResize = () => {
    if (!dragging) return;
    dragging = false;
    panel.classList.remove('toc-resizing');
    onResizeWidth(lastWidth);
  };
  handle.addEventListener('pointerup', endResize, { signal });
  handle.addEventListener('pointercancel', endResize, { signal });
  return handle;
}

interface FloatingPanelOpts {
  items?: TocItem[];
  side?: string;
  onCollapse?: () => void;
  mountTarget?: HTMLElement;
  tocMeta?: TocMeta | null;
  skipAnimation?: boolean;
  activeIndex?: number;
  onNavigate?: (item: TocItem, index: number) => void;
  focusOnOpen?: boolean;
  pinned?: boolean;
  onTogglePin?: () => void;
  onPick?: () => void;
  onSiteConfig?: () => void;
  onToggleSide?: () => void;
  listHidden?: boolean;
  onToggleListHidden?: () => void;
  panelWidth?: number;
  onResizeWidth?: (width: number) => void;
  promptsOnly?: boolean;
  onTogglePromptsOnly?: (next: boolean) => void;
  draggable?: boolean;
  navLock?: Pick<NavLock, 'lock' | 'unlock' | 'isLocked'>;
}

export function renderFloatingPanel(opts: FloatingPanelOpts) {
  let items: TocItem[] = opts.items || [];
  const { onCollapse, mountTarget, skipAnimation, onNavigate, navLock } = opts;
  const focusOnOpen = !!opts.focusOnOpen;
  let activeIndex = typeof opts.activeIndex === 'number' && Number.isFinite(opts.activeIndex) ? opts.activeIndex : -1;
  let isPinned = !!opts.pinned;
  let listHidden = !!opts.listHidden;
  let promptsOnly = !!opts.promptsOnly;
  let currentSide = normalizeSide(opts.side);
  let pointerInList = false;
  // Track collapsed parent sections by underlying heading element so state survives streaming rebuilds.
  const collapsedParents = new WeakSet<Element>();

  cleanupOwnedElements(`.toc-floating[data-toc-owner="${EXTENSION_OWNER}"]`);

  const panel = document.createElement('div');
  const listenersController = new AbortController();
  const { signal } = listenersController;

  let expandAnimTimer: ReturnType<typeof setTimeout> | null = null;
  let showRaf: number | null = null;
  let cleanedUp = false;

  panel.style.visibility = 'hidden';
  if (typeof opts.panelWidth === 'number' && Number.isFinite(opts.panelWidth)) {
    panel.style.width = `${clampPanelWidth(opts.panelWidth)}px`;
  }

  panel.className = `toc-floating toc-floating-docked toc-floating-${currentSide}${skipAnimation ? '' : ' toc-floating-expand'}`;
  panel.setAttribute('data-toc-owner', EXTENSION_OWNER);
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'false');
  panel.setAttribute('aria-label', msg('tocTitle'));
  panel.addEventListener(
    'keydown',
    (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCollapse?.();
      }
    },
    { capture: true, signal }
  );

  // --- Top toolbar icon buttons ---
  const syncToggleBtn = (btn: HTMLButtonElement | null, pressed: boolean, label: string, activeCls = 'toc-tool-btn-active') => {
    if (!btn) return;
    btn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    btn.setAttribute('aria-label', label);
    btn.title = label;
    btn.classList.toggle(activeCls, pressed);
  };

  let promptsBtn: HTMLButtonElement | null = null;
  const syncPromptsButton = () => {
    const label = promptsOnly
      ? msgOr('showCustomHeadings', 'Show H1–H6 sub-headings')
      : msgOr('customOnlyMode', 'Selected items only');
    syncToggleBtn(promptsBtn, promptsOnly, label);
  };
  if (typeof opts.onTogglePromptsOnly === 'function') {
    const onTogglePromptsOnly = opts.onTogglePromptsOnly;
    promptsBtn = createToolbarButton({
      className: 'toc-tool-btn toc-prompts-btn',
      paths: ICONS.prompts,
      onClick: () => {
        promptsOnly = !promptsOnly;
        syncPromptsButton();
        applyFilter();
        onTogglePromptsOnly(promptsOnly);
      },
      signal,
    });
    syncPromptsButton();
  }

  const pickBtn =
    typeof opts.onPick === 'function'
      ? createToolbarButton({
          className: 'toc-tool-btn toc-pick-btn',
          paths: ICONS.pick,
          label: msgOr('buttonPickElement', 'Pick Element'),
          onClick: opts.onPick,
          signal,
        })
      : null;

  const configBtn =
    typeof opts.onSiteConfig === 'function'
      ? createToolbarButton({
          className: 'toc-tool-btn toc-config-btn',
          paths: ICONS.config,
          label: msgOr('buttonSiteConfig', 'Site Config'),
          onClick: opts.onSiteConfig,
          signal,
        })
      : null;

  let sideBtn: HTMLButtonElement | null = null;
  const syncSideButton = () => {
    if (!sideBtn) return;
    const moveRight = currentSide === 'left';
    const label = moveRight
      ? msgOr('dockMoveToRight', 'Move to right side')
      : msgOr('dockMoveToLeft', 'Move to left side');
    sideBtn.title = label;
    sideBtn.setAttribute('aria-label', label);
    setBtnSvgPaths(sideBtn, moveRight ? ICONS.moveRight : ICONS.moveLeft);
  };
  if (typeof opts.onToggleSide === 'function') {
    sideBtn = createToolbarButton({
      className: 'toc-tool-btn toc-side-btn',
      onClick: opts.onToggleSide,
      signal,
    });
    syncSideButton();
  }

  let listToggleBtn: HTMLButtonElement | null = null;
  const syncListToggleButton = () => {
    if (!listToggleBtn) return;
    const label = listHidden
      ? msgOr('showList', 'Show outline list')
      : msgOr('hideList', 'Hide outline list');
    syncToggleBtn(listToggleBtn, listHidden, label);
    setBtnSvgPaths(listToggleBtn, listHidden ? ICONS.showList : ICONS.hideList);
  };
  if (typeof opts.onToggleListHidden === 'function') {
    listToggleBtn = createToolbarButton({
      className: 'toc-tool-btn toc-list-toggle-btn',
      onClick: opts.onToggleListHidden,
      signal,
    });
    syncListToggleButton();
  }

  let pinBtn: HTMLButtonElement | null = null;
  const syncPinButton = () => {
    const label = isPinned ? msgOr('unpinPanel', 'Unpin outline') : msgOr('pinPanel', 'Pin outline open');
    syncToggleBtn(pinBtn, isPinned, label, 'toc-pin-btn-active');
  };
  if (typeof opts.onTogglePin === 'function') {
    pinBtn = createToolbarButton({
      className: 'toc-tool-btn toc-pin-btn',
      paths: ICONS.pin,
      onClick: opts.onTogglePin,
      signal,
    });
    syncPinButton();
  }

  const resizeHandle =
    typeof opts.onResizeWidth === 'function'
      ? attachWidthResizeHandle(panel, () => currentSide, opts.onResizeWidth, signal)
      : null;

  const list = document.createElement('div');
  list.className = 'toc-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-orientation', 'vertical');
  list.setAttribute('aria-label', msg('tocTitle'));
  list.addEventListener('pointerenter', () => { pointerInList = true; }, { signal });
  list.addEventListener('pointerleave', () => { pointerInList = false; }, { signal });

  const panelTop = document.createElement('div');
  panelTop.className = 'toc-panel-top';

  const itemHasChildren = (index: number) => {
    const cur = items[index];
    const next = items[index + 1];
    return !!(cur && next && (next.level || 2) > (cur.level || 2));
  };

  function itemHasVisibleChildren(index: number): boolean {
    const cur = items[index];
    if (!cur) return false;
    const curLvl = cur.level || 2;
    for (let j = index + 1; j < items.length; j++) {
      const candidate = items[j];
      if (!candidate || (promptsOnly && candidate.source === 'custom-heading')) continue;
      return (candidate.level || 2) > curLvl;
    }
    return false;
  }

  function isHiddenByCollapse(index: number): boolean {
    const cur = items[index];
    if (!cur) return false;
    let minLvl = cur.level || 2;
    for (let i = index - 1; i >= 0; i--) {
      const ancestor = items[i];
      if (!ancestor) continue;
      const lvl = ancestor.level || 2;
      if (lvl < minLvl) {
        minLvl = lvl;
        if (ancestor.el && collapsedParents.has(ancestor.el)) return true;
        if (lvl <= 1) break;
      }
    }
    return false;
  }

  const isItemShown = (item: TocItem, index?: number) =>
    !(promptsOnly && item.source === 'custom-heading') &&
    !(typeof index === 'number' && isHiddenByCollapse(index));

  function applyFilter(): void {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const node = item?._node;
      if (!item || !node) continue;
      node.hidden = !isItemShown(item, i);
      const hasChild = itemHasVisibleChildren(i);
      const foldEl = node.querySelector?.('.toc-item-fold') as HTMLElement | null;
      if (foldEl) foldEl.hidden = !hasChild;
      node.classList.toggle('toc-item-has-children', hasChild);
      node.classList.toggle('toc-item-collapsed', hasChild && !!item.el && collapsedParents.has(item.el));
    }
    const hasSubToggle = !listHidden && items.some((it) => it.source === 'custom-heading');
    if (promptsBtn) {
      promptsBtn.hidden = !hasSubToggle;
      if (hasSubToggle) syncPromptsButton();
    }
    list.hidden = listHidden;
    panel.classList.toggle('toc-list-hidden', listHidden);
    panelTop.hidden = !(pickBtn || configBtn || sideBtn || listToggleBtn || pinBtn || (promptsBtn && !promptsBtn.hidden));
  }

  function nextVisibleIndex(from: number, dir: number): number {
    for (let i = from + dir; i >= 0 && i < items.length; i += dir) {
      const item = items[i];
      if (item && isItemShown(item, i)) return i;
    }
    return -1;
  }

  let currentTocMeta = opts.tocMeta || null;

  function renderListItems(): void {
    list.replaceChildren();

    if (currentTocMeta?.truncated) {
      const note = document.createElement('div');
      note.className = 'toc-empty';
      note.setAttribute('role', 'note');
      note.setAttribute('aria-live', 'polite');
      const max = currentTocMeta.maxItems || 400;
      const msgWithMax = msgOr('truncatedNoticeWithMax', '', String(max));
      note.textContent = msgWithMax || msgOr('truncatedNotice', '');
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
      if (typeof opts.onPick === 'function') {
        const onPick = opts.onPick;
        const emptyPickBtn = document.createElement('button');
        emptyPickBtn.type = 'button';
        emptyPickBtn.className = 'toc-btn toc-btn-primary toc-empty-pick-btn';
        emptyPickBtn.textContent = msgOr('emptyPickAction', 'Pick elements for TOC');
        emptyPickBtn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          onPick();
        });
        empty.appendChild(emptyPickBtn);
      }
      list.appendChild(empty);
    }
    applyFilter();
  }

  function syncFoldMarkers(): void {
    for (let i = 0; i < items.length; i++) {
      const node = items[i]?._node;
      if (!node) continue;
      const hasChild = itemHasChildren(i);
      const existingFold = node.querySelector?.('.toc-item-fold') ?? null;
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
  }

  function renderItemButtonsFrom(startIndex: number): void {
    const frag = document.createDocumentFragment();
    for (let index = startIndex; index < items.length; index++) {
      const item = items[index];
      if (!item) continue;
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
    }
    list.appendChild(frag);
    syncFoldMarkers();
    applyFilter();
  }

  function applyActiveNode(index: number, makeActive: boolean): void {
    const node = items[index]?._node;
    if (!node) return;
    node.classList.toggle('active', makeActive);
    if (makeActive) node.setAttribute('aria-selected', 'true');
    else node.removeAttribute('aria-selected');
    node.tabIndex = makeActive || (activeIndex < 0 && index === 0) ? 0 : -1;
  }

  const setActiveIndex = (nextIndex: number): void => {
    const normalized = Number.isFinite(nextIndex) ? nextIndex : -1;
    if (normalized === activeIndex) return;
    const prev = activeIndex;
    activeIndex = normalized;
    if (prev >= 0 && prev < items.length) applyActiveNode(prev, false);
    if (prev < 0 && items.length > 0 && activeIndex >= 0) applyActiveNode(0, false);
    if (activeIndex >= 0 && activeIndex < items.length) {
      applyActiveNode(activeIndex, true);
      const activeNode = items[activeIndex]?._node;
      if (activeNode && !activeNode.hidden && !pointerInList && typeof activeNode.scrollIntoView === 'function') {
        safe(() => activeNode.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
      }
    } else {
      applyActiveNode(0, false);
    }
  };

  const focusActive = (): void => {
    if (listHidden) {
      safe(() => listToggleBtn?.focus({ preventScroll: true }));
      return;
    }
    if (!items.length) return;
    const targetIdx = activeIndex >= 0 && activeIndex < items.length ? activeIndex : 0;
    safe(() => items[targetIdx]?._node?.focus({ preventScroll: false }));
  };

  const handleItemClick = (item: TocItem, index: number, e: MouseEvent | KeyboardEvent) => {
    e.preventDefault();
    navLock?.lock(NAV_LOCK_MS);
    setActiveIndex(index);
    onNavigate?.(item, index);
    try {
      scrollToElement(item.el);
    } catch {
      safe(() => item.el.scrollIntoView({ behavior: 'auto', block: 'start' }));
    }
  };

  renderListItems();
  if (items.length > 0) renderItemButtonsFrom(0);

  list.addEventListener(
    'click',
    (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const foldEl = target?.closest?.('.toc-item-fold') as HTMLElement | null;
      const node = target?.closest?.('.toc-item') as HTMLElement | null;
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
      handleItemClick(item, idx, e);
    },
    { signal }
  );

  list.addEventListener(
    'keydown',
    (e: KeyboardEvent) => {
      const { key } = e;
      const node = (e.target as HTMLElement | null)?.closest?.('.toc-item') as HTMLElement | null;
      const currentIndex = node ? parseInt(node.dataset.index || '0', 10) : -1;

      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
        if (!items.length) return;
        e.preventDefault();
        const cur = currentIndex >= 0 ? currentIndex : 0;
        let step: number;
        const first = items[0];
        const last = items[items.length - 1];
        if (key === 'ArrowDown') step = nextVisibleIndex(cur, 1);
        else if (key === 'ArrowUp') step = nextVisibleIndex(cur, -1);
        else if (key === 'Home') step = first && isItemShown(first, 0) ? 0 : nextVisibleIndex(0, 1);
        else step = last && isItemShown(last, items.length - 1) ? items.length - 1 : nextVisibleIndex(items.length - 1, -1);
        if (step < 0) return;
        setActiveIndex(step);
        items[step]?._node?.focus({ preventScroll: false });
        return;
      }

      if ((key !== 'Enter' && key !== ' ') || !node || !list.contains(node)) return;
      const idx = parseInt(node.dataset.index || '0', 10);
      const item = items[idx];
      if (!item) return;
      e.preventDefault();
      handleItemClick(item, idx, e);
    },
    { signal }
  );

  const panelSpacer = document.createElement('span');
  panelSpacer.className = 'toc-panel-spacer';
  panelSpacer.setAttribute('aria-hidden', 'true');
  if (opts.draggable) {
    const dragTitle = msgOr('dockDragTitle', 'Drag to reposition');
    panelTop.title = dragTitle;
    panelSpacer.title = dragTitle;
  }

  for (const el of [sideBtn, promptsBtn, listToggleBtn, panelSpacer, pickBtn, configBtn, pinBtn]) {
    if (el) panelTop.appendChild(el);
  }
  if (resizeHandle) panel.appendChild(resizeHandle);
  panel.append(panelTop, list);
  applyFilter();
  (mountTarget || getTocShadowRootSync() || document.documentElement).appendChild(panel);

  showRaf = requestAnimationFrame(() => {
    showRaf = null;
    if (cleanedUp || !panel.isConnected) return;
    panel.style.removeProperty('visibility');
    if (focusOnOpen) focusActive();
    if (!skipAnimation) {
      panel.classList.add('toc-expanded');
      if (expandAnimTimer) clearTimeout(expandAnimTimer);
      expandAnimTimer = setTimeout(() => {
        expandAnimTimer = null;
        if (cleanedUp || !panel.isConnected) return;
        panel.classList.remove('toc-floating-expand', 'toc-expanded');
      }, EXPAND_ANIM_MS);
    }
  });

  const origRemove = panel.remove.bind(panel);
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    listenersController.abort();
    navLock?.unlock();
    if (expandAnimTimer) { clearTimeout(expandAnimTimer); expandAnimTimer = null; }
    if (showRaf != null) { cancelAnimationFrame(showRaf); showRaf = null; }
  };

  panel.remove = () => {
    cleanup();
    if (panel.isConnected) origRemove();
  };
  panel.__TOC_CLEANUP__ = cleanup;

  function tryAppendUpdate(newItems: TocItem[], newTocMeta: TocMeta | null): boolean {
    if (items.length === 0 || newItems.length <= items.length) return false;
    if (!!currentTocMeta?.truncated !== !!newTocMeta?.truncated) return false;
    for (let i = 0; i < items.length; i++) {
      const prev = items[i];
      const next = newItems[i];
      if (!prev || !next || next.el !== prev.el || next.text !== prev.text || next.level !== prev.level) return false;
    }
    const prevLen = items.length;
    for (let c = 0; c < prevLen; c++) {
      const nextItem = newItems[c];
      if (nextItem) nextItem._node = items[c]?._node;
    }
    items = newItems;
    currentTocMeta = newTocMeta;
    renderItemButtonsFrom(prevLen);
    return true;
  }

  function getFocusedListItem(): { el: Element | null; text: string; index: number } | null {
    return safe(() => {
      const rootNode = panel.getRootNode ? (panel.getRootNode() as ShadowRoot | Document) : document;
      const activeEl =
        (rootNode && 'activeElement' in rootNode ? rootNode.activeElement : null) ||
        document.activeElement;
      if (!activeEl || !list.contains?.(activeEl as Node)) return null;
      const idx = parseInt((activeEl as HTMLElement).dataset?.index || '-1', 10);
      const cur = idx >= 0 && idx < items.length ? items[idx] : null;
      return { el: cur?.el || null, text: cur?.text || '', index: idx };
    }, null);
  }

  const updateItems = (newItems: TocItem[], newTocMeta: TocMeta | null): boolean => {
    if (cleanedUp || !panel.isConnected) return false;
    if (isTocContentIdentical(items, newItems)) return false;
    if (items.length === 0 && newItems.length === 0 && !currentTocMeta?.truncated && !newTocMeta?.truncated) {
      return false;
    }
    if (tryAppendUpdate(newItems, newTocMeta || null)) return true;

    const focusedBefore = getFocusedListItem();
    const prevScrollTop = typeof list.scrollTop === 'number' ? list.scrollTop : 0;

    items = newItems;
    currentTocMeta = newTocMeta || null;
    renderListItems();
    if (items.length > 0) renderItemButtonsFrom(0);
    if (prevScrollTop > 0) safe(() => { list.scrollTop = prevScrollTop; });

    if (focusedBefore && items.length > 0) {
      let restoreIdx = focusedBefore.el ? items.findIndex((it) => it.el === focusedBefore.el) : -1;
      if (restoreIdx < 0 && focusedBefore.text) restoreIdx = items.findIndex((it) => it.text === focusedBefore.text);
      if (restoreIdx < 0 && activeIndex >= 0 && activeIndex < items.length) restoreIdx = activeIndex;
      if (restoreIdx < 0 && focusedBefore.index >= 0) restoreIdx = Math.min(focusedBefore.index, items.length - 1);
      const restoreNode = restoreIdx >= 0 ? items[restoreIdx]?._node : null;
      if (restoreNode && !restoreNode.hidden) safe(() => restoreNode.focus({ preventScroll: true }));
    }
    return true;
  };

  return {
    remove: () => panel.remove(),
    setActiveIndex,
    updateItems,
    focusActive,
    setListHidden(nextHidden: boolean) {
      listHidden = !!nextHidden;
      syncListToggleButton();
      applyFilter();
    },
    setPinned(nextPinned: boolean) {
      isPinned = !!nextPinned;
      syncPinButton();
    },
    setPromptsOnly(nextVal: boolean) {
      promptsOnly = !!nextVal;
      syncPromptsButton();
      applyFilter();
    },
    setPanelWidth(nextWidth: number) {
      if (Number.isFinite(nextWidth)) panel.style.width = `${clampPanelWidth(nextWidth)}px`;
    },
    setSide(nextSide: string) {
      const normalized = normalizeSide(nextSide);
      if (normalized === currentSide) return;
      panel.classList.remove(`toc-floating-${currentSide}`);
      currentSide = normalized;
      panel.classList.add(`toc-floating-${currentSide}`);
      syncSideButton();
    },
  };
}
