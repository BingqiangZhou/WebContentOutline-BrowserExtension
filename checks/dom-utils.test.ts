import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  gatherOpenShadowRoots,
  invalidateShadowRootScanMemo,
  uniqueInDocumentOrder,
  sortItemsByDocumentOrder,
} from '../src/utils/dom-utils.js';
import { installDomEnv, FakeElement, FakeDocument } from './test-env.js';

describe('gatherOpenShadowRoots scan memo', () => {
  let env: ReturnType<typeof installDomEnv>;
  const opts = { maxDepth: 3, maxRoots: 50, includeIframes: true };
  const docEl = () => env.doc.documentElement as any;

  beforeEach(() => {
    vi.useFakeTimers();
    env = installDomEnv('https://example.com/');
    invalidateShadowRootScanMemo();
  });
  afterEach(() => vi.useRealTimers());

  function scanSpy() {
    return vi.spyOn(env.doc.documentElement, 'querySelectorAll');
  }

  test('repeated discovery for the same unchanged root scans the tree once', () => {
    const spy = scanSpy();
    const a = gatherOpenShadowRoots(docEl(), opts);
    const b = gatherOpenShadowRoots(docEl(), opts);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(b).toEqual(a);
    expect(b).not.toBe(a); // callers get their own array
  });

  test('a DOM change (element count) or invalidation forces a fresh scan and finds new shadow hosts', () => {
    const spy = scanSpy();
    expect(gatherOpenShadowRoots(docEl(), opts)).toHaveLength(1);

    const host = new FakeElement('app-shell', env.doc);
    host.shadowRoot = new FakeElement('#shadow-root', env.doc);
    env.doc.body.appendChild(host);
    const roots = gatherOpenShadowRoots(docEl(), opts);
    expect(roots).toHaveLength(2);
    expect(spy).toHaveBeenCalledTimes(2);

    gatherOpenShadowRoots(docEl(), opts);
    expect(spy).toHaveBeenCalledTimes(2);
    invalidateShadowRootScanMemo();
    gatherOpenShadowRoots(docEl(), opts);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  test('memo expires after its short TTL even if the element count is unchanged', () => {
    const spy = scanSpy();
    gatherOpenShadowRoots(docEl(), opts);
    vi.advanceTimersByTime(500);
    gatherOpenShadowRoots(docEl(), opts);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  test('results containing iframe documents are never reused (in-frame navigation swaps the document)', () => {
    const iframe = new FakeElement('iframe', env.doc);
    iframe.contentDocument = new FakeDocument();
    env.doc.body.appendChild(iframe);
    const spy = scanSpy();
    const first = gatherOpenShadowRoots(docEl(), opts);
    expect(first.length).toBe(2); // document element + iframe document
    gatherOpenShadowRoots(docEl(), opts);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  test('a shadow root whose host was removed is not served from the memo', () => {
    const host = new FakeElement('x-host', env.doc);
    const sr = host.attachShadow({ mode: 'open' });
    host.shadowRoot = sr;
    env.doc.body.appendChild(host);
    const spy = scanSpy();
    expect(gatherOpenShadowRoots(docEl(), opts)).toHaveLength(2);
    host.remove();
    expect(gatherOpenShadowRoots(docEl(), opts)).toHaveLength(1);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  test('respects maxRoots / maxDepth bounds', () => {
    const hosts: FakeElement[] = [];
    for (let i = 0; i < 5; i++) {
      const h = new FakeElement('x-host', env.doc);
      h.shadowRoot = new FakeElement('#shadow-root', env.doc);
      env.doc.body.appendChild(h);
      hosts.push(h);
    }
    expect(gatherOpenShadowRoots(docEl(), { ...opts, maxRoots: 3 })).toHaveLength(3);
    expect(gatherOpenShadowRoots(docEl(), { ...opts, maxDepth: 0 })).toHaveLength(1);
  });
});

describe('cross-root total ordering (uniqueInDocumentOrder & sortItemsByDocumentOrder)', () => {
  test('groups light DOM, multiple open shadow roots, and iframes in encounter order and sorts within each tree', () => {
    const env = installDomEnv('https://example.com/');

    const light1 = new FakeElement('h2', env.doc);
    const light2 = new FakeElement('h2', env.doc);
    const hostA = new FakeElement('card-a', env.doc);
    const srA = hostA.attachShadow({ mode: 'open' });
    const shA1 = new FakeElement('h2', env.doc);
    const shA2 = new FakeElement('h2', env.doc);
    srA.append(shA1, shA2);

    const hostB = new FakeElement('card-b', env.doc);
    const srB = hostB.attachShadow({ mode: 'open' });
    const shB1 = new FakeElement('h2', env.doc);
    const shB2 = new FakeElement('h2', env.doc);
    srB.append(shB1, shB2);

    const frameDoc = new FakeDocument();
    const f1 = new FakeElement('h2', frameDoc);
    const f2 = new FakeElement('h2', frameDoc);
    frameDoc.body.append(f1, f2);

    env.doc.body.append(light1, hostA, hostB, light2);

    // Interleaved cross-tree input in reversed within-tree order (plus duplicate shA1)
    const interleaved = [shA2, light2, shB2, f2, shA1, light1, shA1, shB1, f1] as unknown as Element[];
    // Encounter order of roots: srA -> doc -> srB -> frameDoc; each sorted internally in document order
    expect(uniqueInDocumentOrder(interleaved)).toEqual([
      shA1,
      shA2,
      light1,
      light2,
      shB1,
      shB2,
      f1,
      f2,
    ]);
  });

  test('sortItemsByDocumentOrder applies tieBreak for identical elements within the same tree', () => {
    const env = installDomEnv('https://example.com/');
    const h1 = new FakeElement('h2', env.doc);
    const h2 = new FakeElement('h2', env.doc);
    env.doc.body.append(h1, h2);

    const items = [
      { el: h2 as unknown as Element, source: 'custom-heading' },
      { el: h1 as unknown as Element, source: 'custom-heading' },
      { el: h1 as unknown as Element, source: 'custom' },
    ];
    const sorted = sortItemsByDocumentOrder(
      items,
      (it) => it.el,
      (a, b) => (a.source === 'custom' ? -1 : b.source === 'custom' ? 1 : 0)
    );
    expect(sorted).toEqual([
      { el: h1, source: 'custom' },
      { el: h1, source: 'custom-heading' },
      { el: h2, source: 'custom-heading' },
    ]);
  });
});
