import { getFocusableWithin, safe } from '../utils/core-utils.js';
import { getTocShadowRootSync, getDeepActiveElement, isTocShadowRootTornDown } from './shadow-root.js';

function attachFocusTrap(container: HTMLElement, onClose: () => void): () => void {
  const handleKeydown = (e: KeyboardEvent) => {
    if (e.key === 'Tab') {
      const focusables = getFocusableWithin(container);
      if (!focusables.length) {
        e.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }
      const first = focusables[0] as HTMLElement;
      const last = focusables[focusables.length - 1] as HTMLElement;
      const activeRoot = safe(() => container.getRootNode() as Document | ShadowRoot, null);
      const active =
        (activeRoot && 'activeElement' in activeRoot ? activeRoot.activeElement : null) ||
        document.activeElement;
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
        return;
      }
      if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
        return;
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };
  container.addEventListener('keydown', handleKeydown);
  return () => container.removeEventListener('keydown', handleKeydown);
}

/**
 * Shared `.toc-overlay` modal dialog skeleton with focus-trap and focus restoration.
 */
export function createOverlayDialog(opts: { owner: string; title: string }): {
  wrap: HTMLDivElement;
  body: HTMLDivElement;
  actions: HTMLDivElement;
  close: () => void;
  mount: (focusTarget: HTMLElement) => void;
} {
  const prevFocus = getDeepActiveElement();
  const existing = (getTocShadowRootSync() ?? document).querySelector(
    `.toc-overlay[data-toc-owner="${opts.owner}"]`
  );
  if (existing) existing.remove();

  const wrap = document.createElement('div');
  wrap.className = 'toc-overlay';
  wrap.setAttribute('data-toc-owner', opts.owner);
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.tabIndex = -1;

  const header = document.createElement('div');
  header.className = 'toc-overlay-header';
  header.textContent = opts.title;
  header.id = 'toc-overlay-title-' + Math.random().toString(36).slice(2);
  wrap.setAttribute('aria-labelledby', header.id);
  wrap.appendChild(header);

  const body = document.createElement('div');
  body.className = 'toc-overlay-body';
  wrap.appendChild(body);

  const actions = document.createElement('div');
  actions.className = 'toc-overlay-actions';

  let focusRaf: number | null = null;
  let removeFocusTrap: () => void = () => {};

  const close = () => {
    removeFocusTrap();
    removeFocusTrap = () => {};
    if (focusRaf != null) {
      cancelAnimationFrame(focusRaf);
      focusRaf = null;
    }
    wrap.remove();
    if (prevFocus && (prevFocus as HTMLElement).focus && prevFocus.isConnected) {
      (prevFocus as HTMLElement).focus({ preventScroll: true });
    }
  };

  removeFocusTrap = attachFocusTrap(wrap, close);

  const mount = (focusTarget: HTMLElement) => {
    if (!getTocShadowRootSync() && isTocShadowRootTornDown()) {
      close();
      return;
    }
    wrap.appendChild(actions);
    (getTocShadowRootSync() ?? document.documentElement).appendChild(wrap);
    safe(() => focusTarget.focus({ preventScroll: true }));
    focusRaf = requestAnimationFrame(() => {
      focusRaf = null;
      if (!wrap.isConnected) return;
      focusTarget.focus({ preventScroll: true });
    });
  };

  return { wrap, body, actions, close, mount };
}
