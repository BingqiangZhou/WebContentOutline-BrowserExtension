const OBSERVED_ATTRIBUTES = [
  'hidden',
  'style',
  'class',
  'id',
  'role',
  'aria-hidden',
  'aria-expanded',
  'open',
];
const OBSERVED_ATTR_SET = new Set(OBSERVED_ATTRIBUTES);
const RECORD_SCAN_CAP = 500;
const DEFAULT_HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6';
const ARIA_HEADING_SELECTOR = '[role="heading"]';

/**
 * MutationObserver-based DOM watcher that detects meaningful changes in the host
 * document. With no custom selectors, only heading-touching mutations count;
 * `getSelectors` is read live so config updates take effect immediately.
 */
export function createDomWatcher(
  onMutation: () => void,
  cfg?: {
    selectors?: Array<{ type: string; expr: string }>;
    getSelectors?: () => Array<{ type: string; expr: string }>;
  }
) {
  let observerRef: MutationObserver | null = null;
  let isContextValid = true;

  function currentSelectors(): Array<{ type: string; expr: string }> {
    if (cfg && typeof cfg.getSelectors === 'function') {
      try {
        const live = cfg.getSelectors();
        if (Array.isArray(live)) return live;
      } catch {}
    }
    return cfg && Array.isArray(cfg.selectors) ? cfg.selectors : [];
  }

  function touchesDefaultHeading(node: Node, scanDescendants: boolean): boolean {
    try {
      const element: Element | null = node && node.nodeType === 3 ? (node as Text).parentElement : (node as Element);
      if (!element) return false;
      if (element.closest && (element.closest(DEFAULT_HEADING_SELECTOR) || element.closest(ARIA_HEADING_SELECTOR))) {
        return true;
      }
      return !!(
        scanDescendants &&
        element.querySelector &&
        (element.querySelector(DEFAULT_HEADING_SELECTOR) || element.querySelector(ARIA_HEADING_SELECTOR))
      );
    } catch {
      return false;
    }
  }

  function childListTouchesDefaultHeading(mutation: MutationRecord): boolean {
    if (touchesDefaultHeading(mutation.target, false)) return true;
    for (const nodes of [mutation.addedNodes, mutation.removedNodes]) {
      if (!nodes) continue;
      for (let i = 0; i < nodes.length; i++) {
        if (touchesDefaultHeading(nodes[i], true)) return true;
      }
    }
    return false;
  }

  function hasMeaningfulChange(mutations: MutationRecord[]): boolean {
    const scanLimit = Math.min(mutations.length, RECORD_SCAN_CAP);
    const defaultHeadingMode = currentSelectors().length === 0;
    for (let i = 0; i < scanLimit; i++) {
      const m = mutations[i];
      if (m.type === 'childList') {
        const hasNodes = (m.addedNodes && m.addedNodes.length) || (m.removedNodes && m.removedNodes.length);
        if (hasNodes && (!defaultHeadingMode || childListTouchesDefaultHeading(m))) return true;
      } else if (m.type === 'attributes') {
        const name = m.attributeName || '';
        if (OBSERVED_ATTR_SET.has(name) && (!defaultHeadingMode || touchesDefaultHeading(m.target, true))) {
          return true;
        }
      } else if (m.type === 'characterData') {
        if (!defaultHeadingMode || touchesDefaultHeading(m.target, false)) return true;
      }
    }
    return false;
  }

  function disconnect(): void {
    const obs = observerRef;
    observerRef = null;
    if (obs) obs.disconnect();
  }

  function checkAndReconnect(): void {
    if (!observerRef) return;
    try {
      const records = observerRef.takeRecords();
      if (records?.length && hasMeaningfulChange(records)) {
        onMutation();
      }
    } catch {}
  }

  function start(): boolean {
    disconnect();
    isContextValid = true;
    const root = document.documentElement;
    if (!root) return false;

    const observer = new MutationObserver((mutations) => {
      if (!isContextValid) {
        observer.disconnect();
        return;
      }
      if (!hasMeaningfulChange(mutations)) return;
      onMutation?.();
    });
    observerRef = observer;

    try {
      observer.observe(root, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: OBSERVED_ATTRIBUTES,
      });
      return true;
    } catch {
      observerRef = null;
      observer.disconnect();
      return false;
    }
  }

  function invalidate(): void {
    isContextValid = false;
    disconnect();
  }

  return { start, stop: disconnect, checkAndReconnect, invalidate };
}
