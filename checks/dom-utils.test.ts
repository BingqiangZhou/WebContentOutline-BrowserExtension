import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { gatherOpenShadowRoots, invalidateShadowRootScanMemo } from '../src/utils/dom-utils.js';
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
