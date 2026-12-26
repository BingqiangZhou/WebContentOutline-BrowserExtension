import { msg } from './core-utils.js';
import { EXTENSION_OWNER } from './constants.js';
import { getTocShadowRootSync, isTocShadowRootTornDown } from '../ui/shadow-root.js';

const TOAST_DURATION_MS = 3000;

function ensureToastContainer(): Element | null {
  // The extension was torn down on this tab (site disabled): a toast that is
  // only now arriving belongs to a request that was in flight across the
  // disable. The document fallback below is for "no root could be created",
  // not for this — mounting here would put unstyled UI into the page's DOM.
  if (!getTocShadowRootSync() && isTocShadowRootTornDown()) return null;
  const existing = (getTocShadowRootSync() ?? document).querySelector(
    `.toc-toast-container[data-toc-owner="${EXTENSION_OWNER}"]`
  );
  if (existing) return existing;
  const container = document.createElement('div');
  container.className = 'toc-toast-container';
  container.setAttribute('data-toc-owner', EXTENSION_OWNER);
  container.setAttribute('role', 'region');
  container.setAttribute('aria-label', msg('toastRegionLabel'));
  (getTocShadowRootSync() ?? document.documentElement).appendChild(container);
  return container;
}

/** Show a small non-blocking toast message. */
export function showToast(
  text: string,
  opts?: { type?: 'info' | 'success' | 'warning' | 'error'; durationMs?: number }
): { close: () => void } {
  const options = opts || {};
  try {
    const type = options.type || 'info';
    const durationMs: number = Number.isFinite(options.durationMs) ? options.durationMs! : TOAST_DURATION_MS;
    const container = ensureToastContainer();
    if (!container) return { close() {} }; // torn down: nothing to show
    const toastContainer = container; // narrowed for the closure below
    const toast = document.createElement('div');
    toast.className = `toc-toast toc-toast-${type}`;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    toast.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');

    const message = document.createElement('div');
    message.className = 'toc-toast-message';
    message.textContent = String(text || '');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'toc-toast-close';
    closeBtn.textContent = msg('symbolClose');
    closeBtn.setAttribute('aria-label', msg('buttonClose'));

    let timerId: ReturnType<typeof setTimeout> | null = null;
    let removed = false;
    const removeToast = () => {
      if (removed) return;
      removed = true;
      if (timerId) {
        clearTimeout(timerId);
        timerId = null;
      }
      toast.remove();
      if (toastContainer.childElementCount === 0) toastContainer.remove();
    };

    closeBtn.addEventListener('click', removeToast, { once: true });
    toast.addEventListener('click', (e: MouseEvent) => {
      // Allow clicking toast body to dismiss, but ignore text selection drags.
      if ((e.target as HTMLElement).closest?.('button')) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) {
        const a = sel.anchorNode;
        const f = sel.focusNode;
        if ((a && toast.contains(a)) || (f && toast.contains(f))) return;
      }
      removeToast();
    });

    toast.appendChild(message);
    toast.appendChild(closeBtn);
    container.appendChild(toast);

    if (durationMs > 0) {
      timerId = setTimeout(removeToast, durationMs);
    }

    return { close: removeToast };
  } catch {
    return { close() {} };
  }
}
