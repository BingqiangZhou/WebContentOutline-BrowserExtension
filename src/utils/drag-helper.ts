import { safe } from './core-utils.js';

export interface DragState {
  active: boolean;
  destroyed: boolean;
  moved: boolean;
  cancelled: boolean;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  pointerId: number | null;
}

interface DragControllerOptions {
  element: HTMLElement;
  shouldStart?: (e: PointerEvent) => boolean;
  getRect?: () => DOMRect | null;
  onStart?: (state: DragState, e: PointerEvent) => void;
  onMove?: (state: DragState, e: PointerEvent) => void;
  onEnd?: (state: DragState, e: PointerEvent) => void;
  thresholdPx?: number;
}

export function createDragController(options: DragControllerOptions) {
  const element = options && options.element;
  const shouldStart = options && options.shouldStart;
  const getRect = options && options.getRect;
  const onStart = options && options.onStart;
  const onMove = options && options.onMove;
  const onEnd = options && options.onEnd;
  const thresholdPx = options && options.thresholdPx;

  const threshold: number = Number.isFinite(thresholdPx) ? thresholdPx! : 3;

  if (!element) {
    return { destroy() {}, isActive() { return false; } };
  }

  const state: DragState = {
    active: false,
    destroyed: false,
    moved: false,
    cancelled: false,
    startX: 0,
    startY: 0,
    offsetX: 0,
    offsetY: 0,
    pointerId: null,
  };

  function resolveRect(): DOMRect | null {
    try {
      if (typeof getRect === 'function') {
        const r = getRect();
        if (r) return r;
      }
      return element.getBoundingClientRect();
    } catch {
      return null;
    }
  }

  function canStart(e: PointerEvent): boolean {
    if (state.active) return false;
    if (typeof shouldStart === 'function') {
      try {
        return !!shouldStart(e);
      } catch {
        return false;
      }
    }
    return true;
  }

  function removePointerListeners(): void {
    element.removeEventListener('pointermove', handlePointerMove, true);
    element.removeEventListener('pointerup', handlePointerUp, true);
    element.removeEventListener('pointercancel', handlePointerCancel, true);
    element.removeEventListener('lostpointercapture', handlePointerCancel, true);
    if (state.pointerId != null) {
      const pid = state.pointerId;
      safe(() => element.releasePointerCapture(pid));
    }
    state.pointerId = null;
  }

  function endDrag(e: PointerEvent, opts?: { preventDefault?: boolean; stopPropagation?: boolean }): void {
    const prevent = !!opts?.preventDefault;
    const stop = !!opts?.stopPropagation;
    if (!state.active || state.destroyed) return;
    try {
      removePointerListeners();
    } finally {
      state.active = false;
    }
    onEnd?.(state, e);
    if (prevent) e.preventDefault();
    if (stop) e.stopPropagation();
  }

  function handlePointerMove(e: PointerEvent): void {
    if (!state.active || state.destroyed) return;
    if (!element || !element.isConnected) {
      endDrag(e, { preventDefault: false, stopPropagation: false });
      return;
    }
    const dx = e.clientX - state.startX;
    const dy = e.clientY - state.startY;
    if (!state.moved && (Math.abs(dx) > threshold || Math.abs(dy) > threshold)) {
      state.moved = true;
    }
    onMove?.(state, e);
    e.preventDefault();
  }

  function handlePointerUp(e: PointerEvent): void {
    endDrag(e, { preventDefault: true, stopPropagation: true });
  }

  function handlePointerCancel(e: PointerEvent): void {
    state.cancelled = true;
    endDrag(e, { preventDefault: false, stopPropagation: false });
  }

  function handlePointerDown(e: PointerEvent): void {
    if (state.destroyed) return;
    if (e.button !== 0) return;
    if (!canStart(e)) return;
    const rect = resolveRect();
    if (!rect) return;

    state.active = true;
    state.moved = false;
    state.startX = e.clientX;
    state.startY = e.clientY;
    state.offsetX = e.clientX - rect.left;
    state.offsetY = e.clientY - rect.top;
    state.pointerId = e.pointerId;

    safe(() => element.setPointerCapture(e.pointerId));
    element.addEventListener('pointermove', handlePointerMove, true);
    element.addEventListener('pointerup', handlePointerUp, true);
    element.addEventListener('pointercancel', handlePointerCancel, true);
    element.addEventListener('lostpointercapture', handlePointerCancel, true);

    onStart?.(state, e);

    e.preventDefault();
    e.stopPropagation();
  }

  element.addEventListener('pointerdown', handlePointerDown, true);

  return {
    destroy() {
      if (state.destroyed) return;
      state.destroyed = true;
      element.removeEventListener('pointerdown', handlePointerDown, true);
      state.active = false;
      removePointerListeners();
      state.moved = false;
      state.startX = 0;
      state.startY = 0;
      state.offsetX = 0;
      state.offsetY = 0;
    },
    isActive() {
      return state.active;
    },
  };
}
