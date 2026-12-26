import { debug } from '../utils/core-utils.js';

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
 * MutationObserver-based DOM watcher that reports only mutations which can change
 * the TOC. A mutation is relevant when it adds/removes/changes an element that is,
 * contains, or lives inside a heading, a user-picked custom item, or the scope
 * container. `getSelectors` / `getScopeSelector` are read live, so config updates
 * take effect immediately. If the combined selector cannot be evaluated the watcher
 * fails open (treats the mutation as relevant).
 */
export function createDomWatcher(
  onMutation: () => void,
  cfg?: {
    selectors?: Array<{ type: string; expr: string }>;
    getSelectors?: () => Array<{ type: string; expr: string }>;
    getScopeSelector?: () => string | undefined | null;
  }
) {
  let observerRef: MutationObserver | null = null;
  let isContextValid = true;

  function currentSelectors(): Array<{ type: string; expr: string }> {
    if (cfg && typeof cfg.getSelectors === 'function') {
      try {
        const live = cfg.getSelectors();
        if (Array.isArray(live)) return live;
      } catch (e) {
        debug('[toc] dom-watcher getSelectors failed:', e);
      }
    }
    return cfg && Array.isArray(cfg.selectors) ? cfg.selectors : [];
  }

  function currentScopeSelector(): string {
    try {
      const raw = cfg?.getScopeSelector?.();
      return typeof raw === 'string' ? raw.trim() : '';
    } catch {
      return '';
    }
  }

  /** Union of everything whose change can alter the TOC (computed once per batch). */
  function relevanceSelector(): string {
    const parts: string[] = [];
    for (const s of currentSelectors()) {
      if (s && s.expr) parts.push(s.expr);
    }
    const scope = currentScopeSelector();
    if (scope) parts.push(scope);
    parts.push(DEFAULT_HEADING_SELECTOR, ARIA_HEADING_SELECTOR);
    return parts.join(', ');
  }

  function touchesRelevant(node: Node, scanDescendants: boolean, selector: string): boolean {
    try {
      const element: Element | null = node && node.nodeType === 3 ? (node as Text).parentElement : (node as Element);
      if (!element) return false;
      if (element.closest && element.closest(selector)) return true;
      return !!(scanDescendants && element.querySelector && element.querySelector(selector));
    } catch {
      return true; // fail open: an unevaluable selector must never hide a real change
    }
  }

  function childListTouchesRelevant(mutation: MutationRecord, selector: string): boolean {
    if (touchesRelevant(mutation.target, false, selector)) return true;
    for (const nodes of [mutation.addedNodes, mutation.removedNodes]) {
      if (!nodes) continue;
      for (const node of Array.from(nodes)) {
        if (touchesRelevant(node, true, selector)) return true;
      }
    }
    return false;
  }

  function hasMeaningfulChange(mutations: MutationRecord[]): boolean {
    const scanLimit = Math.min(mutations.length, RECORD_SCAN_CAP);
    const selector = relevanceSelector();
    for (let i = 0; i < scanLimit; i++) {
      const m = mutations[i];
      if (!m) continue;
      if (m.type === 'childList') {
        const hasNodes = (m.addedNodes && m.addedNodes.length) || (m.removedNodes && m.removedNodes.length);
        if (hasNodes && childListTouchesRelevant(m, selector)) return true;
      } else if (m.type === 'attributes') {
        const name = m.attributeName || '';
        if (OBSERVED_ATTR_SET.has(name) && touchesRelevant(m.target, true, selector)) return true;
      } else if (m.type === 'characterData') {
        if (touchesRelevant(m.target, false, selector)) return true;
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
    } catch (e) {
      debug('[toc] dom-watcher takeRecords failed:', e);
    }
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
