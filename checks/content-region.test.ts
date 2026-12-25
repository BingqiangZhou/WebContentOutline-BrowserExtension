import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { detectContentRegion, invalidateContentRegionCache } from '../src/utils/content-region.js';
import { installDomEnv, FakeElement } from './test-env.js';

describe('content-region detection', () => {
  let env: ReturnType<typeof installDomEnv>;

  beforeEach(() => {
    env = installDomEnv('https://blog.example.com/post-1');
    invalidateContentRegionCache();
  });

  function addH(parent: FakeElement, tag: string, text: string) {
    const h = new FakeElement(tag, env.doc);
    h.textContent = text;
    parent.appendChild(h);
    return h;
  }

  test('Layer 1: drills into dominant content child inside <main> and excludes sidebar/nav', () => {
    const main = new FakeElement('main', env.doc);
    const sidebar = new FakeElement('aside', env.doc);
    addH(sidebar, 'h2', 'Related');
    const article = new FakeElement('div', env.doc);
    article.className = 'post-body';
    addH(article, 'h2', 'Part 1');
    addH(article, 'h2', 'Part 2');
    addH(article, 'h3', 'Detail');
    main.append(sidebar, article);
    env.doc.body.appendChild(main);

    const res = detectContentRegion();
    expect(res.source).toBe('landmark');
    expect(res.root).toBe(article);
  });

  test('Layer 1: does not falsely reject containers whose class contains "ad" inside a larger word (thread/shadow/read)', () => {
    const main = new FakeElement('main', env.doc);
    const thread = new FakeElement('div', env.doc);
    thread.className = 'chat-thread shadow-sm read-more';
    addH(thread, 'h2', 'Heading 1');
    addH(thread, 'h2', 'Heading 2');
    main.appendChild(thread);
    env.doc.body.appendChild(main);

    const res = detectContentRegion();
    expect(res.root).toBe(thread);
  });

  test('Layer 2: selects positive content class container over sidebar when no landmark exists', () => {
    const sidebar = new FakeElement('div', env.doc);
    sidebar.className = 'sidebar';
    addH(sidebar, 'h2', 'Nav');

    const content = new FakeElement('div', env.doc);
    content.className = 'markdown-body';
    addH(content, 'h2', 'Intro');
    addH(content, 'h2', 'Usage');

    env.doc.body.append(sidebar, content);
    const res = detectContentRegion();
    expect(res.source).toBe('heuristic-class');
    expect(res.root).toBe(content);
  });

  test('Layer 3 & 4: ancestor scoring finds heading container and falls back cleanly on headingless pages', () => {
    expect(detectContentRegion()).toEqual({ root: null, source: 'fallback' });

    env.loc.href = 'https://blog.example.com/post-2';
    const wrapper = new FakeElement('section', env.doc);
    wrapper.setRect({ left: 200, top: 0, width: 800, height: 900 });
    addH(wrapper, 'h2', 'Section 1');
    addH(wrapper, 'h2', 'Section 2');
    const p = new FakeElement('p', env.doc);
    p.textContent = 'Long body paragraph content '.repeat(15);
    wrapper.appendChild(p);
    env.doc.body.appendChild(wrapper);

    const res = detectContentRegion();
    expect(res.source).toBe('ancestor-score');
    expect(res.root).toBe(wrapper);
  });

  test('detects landmarks inside open shadow roots', () => {
    const host = new FakeElement('app-shell', env.doc);
    const shadow = new FakeElement('#shadow-root', env.doc);
    const article = new FakeElement('article', env.doc);
    addH(article, 'h2', 'Shadow Section');
    shadow.appendChild(article);
    host.shadowRoot = shadow;
    env.doc.body.appendChild(host);

    const res = detectContentRegion();
    expect(res.source).toBe('landmark');
    expect(res.root).toBe(article);
  });

  test('does not lock a provisional full-page fallback: re-detects after TTL when content renders later on the same URL', () => {
    vi.useFakeTimers();
    try {
      // SPA shell first: no headings yet -> fallback
      expect(detectContentRegion()).toEqual({ root: null, source: 'fallback' });

      // Real content renders on the SAME URL
      const main = new FakeElement('main', env.doc);
      addH(main, 'h2', 'Late Section');
      env.doc.body.appendChild(main);

      // Within the short TTL the provisional fallback is reused (no re-scan per rebuild)
      vi.advanceTimersByTime(1000);
      expect(detectContentRegion().source).toBe('fallback');

      // After the TTL the region is picked up without any URL change
      vi.advanceTimersByTime(1100);
      const res = detectContentRegion();
      expect(res.source).toBe('landmark');
      expect(res.root).toBe(main);

      // A real region stays cached (no TTL) while it is connected
      vi.advanceTimersByTime(60_000);
      expect(detectContentRegion().root).toBe(main);
    } finally {
      vi.useRealTimers();
    }
  });

  test('re-detects when the cached region root is detached from the document', () => {
    const first = new FakeElement('main', env.doc);
    addH(first, 'h2', 'One');
    env.doc.body.appendChild(first);
    expect(detectContentRegion().root).toBe(first);

    first.remove();
    const second = new FakeElement('main', env.doc);
    addH(second, 'h2', 'Two');
    env.doc.body.appendChild(second);
    expect(detectContentRegion().root).toBe(second);
  });
});
