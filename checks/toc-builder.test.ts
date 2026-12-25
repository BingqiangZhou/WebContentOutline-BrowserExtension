import { describe, test, expect, beforeEach, vi } from 'vitest';
import { buildTocItems, getBoundedText } from '../src/utils/toc-builder.js';
import { invalidateContentRegionCache } from '../src/utils/content-region.js';
import {
  collectBySelector,
  uniqueInDocumentOrder,
  findMatchingConfig,
  gatherOpenShadowRoots,
  scrollToElement,
  invalidateScrollCaches,
} from '../src/utils/dom-utils.js';
import { isValidCssSelector, isTocContentIdentical, dedupeMirrorItems, safe } from '../src/utils/core-utils.js';
import { installDomEnv, FakeElement, FakeDocument } from './test-env.js';

describe('toc-builder & dom-utils', () => {
  let env: ReturnType<typeof installDomEnv>;

  beforeEach(() => {
    env = installDomEnv('https://example.com/guide');
    invalidateContentRegionCache();
    invalidateScrollCaches();
    // Make documentElement scrollHeight large enough so elements aren't offscreen
    env.doc.documentElement.scrollWidth = 1280;
    env.doc.documentElement.scrollHeight = 5000;
  });

  function addHeading(parent: FakeElement, tag: string, text: string, top: number) {
    const h = new FakeElement(tag, env.doc);
    h.textContent = text;
    h.setRect({ left: 40, top, width: 300, height: 32 });
    parent.appendChild(h);
    return h;
  }

  test('builds H1–H6 outline respecting maxHeadingLevel and ARIA role="heading"', async () => {
    const main = new FakeElement('main', env.doc);
    main.setRect({ left: 0, top: 0, width: 900, height: 1200 });
    env.doc.body.appendChild(main);

    addHeading(main, 'h1', 'Title', 10);
    addHeading(main, 'h2', 'Section A', 100);
    addHeading(main, 'h3', 'Sub A1', 200);
    const ariaH4 = addHeading(main, 'div', 'Deep ARIA', 300);
    ariaH4.setAttribute('role', 'heading');
    ariaH4.setAttribute('aria-level', '4');

    const res: any = await buildTocItems({ selectors: [] }, { maxHeadingLevel: 2 });
    expect(res.items.map((i: any) => [i.text, i.level])).toEqual([
      ['Title', 1],
      ['Section A', 2],
    ]);
  });

  test('merges custom picked items with H1–H6 sub-headings and strictly respects explicit scopeSelector', async () => {
    const sidebar = new FakeElement('aside', env.doc);
    addHeading(sidebar, 'h2', 'Sidebar Noise', 10);
    const chat = new FakeElement('div', env.doc);
    chat.id = 'chat-root';
    chat.setRect({ left: 240, top: 0, width: 800, height: 1200 });

    const p1 = addHeading(chat, 'div', 'First user question', 50);
    p1.className = 'user-prompt';
    addHeading(chat, 'h2', 'Answer Heading', 140);
    env.doc.body.append(sidebar, chat);

    const res: any = await buildTocItems({
      selectors: [{ type: 'css', expr: '.user-prompt' }],
      scopeSelector: '#chat-root',
    });
    expect(res.items.map((i: any) => [i.text, i.source, i.level])).toEqual([
      ['First user question', 'custom', 1],
      ['Answer Heading', 'custom-heading', 3],
    ]);
  });

  test('supports AbortSignal mid-build cancellation', async () => {
    const ac = new AbortController();
    ac.abort();
    const res: any = await buildTocItems({ selectors: [] }, { signal: ac.signal });
    expect(res).toEqual({ aborted: true });
  });

  test('getBoundedText skips .sr-only and aria-hidden nodes and enforces maxChars', () => {
    const h = new FakeElement('h2', env.doc);
    const visible = new FakeElement('span', env.doc);
    visible.textContent = 'Real Heading';
    const sr = new FakeElement('span', env.doc);
    sr.className = 'sr-only';
    sr.textContent = 'Hidden Link Text';
    const icon = new FakeElement('span', env.doc);
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '#';
    h.append(visible, sr, icon);

    expect(getBoundedText(h as unknown as Node)).toBe('Real Heading');
    expect(getBoundedText(h as unknown as Node, { maxChars: 4 })).toBe('Real');
  });

  test('gatherOpenShadowRoots traverses open shadow roots and rendered same-origin iframes only', () => {
    const host = new FakeElement('my-card', env.doc);
    const openShadow = new FakeElement('#shadow-root', env.doc);
    host.shadowRoot = openShadow;

    const visibleIframe = new FakeElement('iframe', env.doc);
    visibleIframe.setRect({ width: 400, height: 300 });
    const iframeDoc = new FakeDocument();
    visibleIframe.contentDocument = iframeDoc;

    const hiddenIframe = new FakeElement('iframe', env.doc);
    hiddenIframe.setRect({ width: 0, height: 0 });
    hiddenIframe.contentDocument = new FakeDocument();

    env.doc.body.append(host, visibleIframe, hiddenIframe);
    const roots = gatherOpenShadowRoots(env.doc as unknown as Document, {
      maxDepth: 3,
      maxRoots: 50,
      includeIframes: true,
    });
    expect(roots).toContain(openShadow);
    expect(roots).toContain(iframeDoc);
    expect(roots).not.toContain(hiddenIframe.contentDocument);
  });

  test('collectBySelector rejects broad CSS and non-CSS types; uniqueInDocumentOrder handles disconnected nodes', () => {
    expect(collectBySelector({ type: 'xpath', expr: '//h2' })).toEqual([]);
    expect(collectBySelector({ type: 'css', expr: 'body *' })).toEqual([]);
    expect(isValidCssSelector('article h2')).toBe(true);
    expect(isValidCssSelector('*')).toBe(false);
    expect(isValidCssSelector('')).toBe(false);

    const a = new FakeElement('h2', env.doc);
    const b = new FakeElement('h2', env.doc);
    env.doc.body.append(a, b);
    expect(uniqueInDocumentOrder([b as any, a as any, b as any])).toEqual([a, b]);
  });

  test('findMatchingConfig wildcard matching, isTocContentIdentical, and dedupeMirrorItems', () => {
    const cfg = findMatchingConfig(
      [{ urlPattern: 'https://example.com/docs/*' }],
      'https://example.com/docs/getting-started'
    );
    expect(cfg?.urlPattern).toBe('https://example.com/docs/*');

    const el = new FakeElement('h2', env.doc) as unknown as Element;
    expect(isTocContentIdentical([{ text: 'A', el, level: 2 }], [{ text: 'A', el, level: 2 }])).toBe(true);
    expect(isTocContentIdentical([{ text: 'A', el, level: 2 }], [{ text: 'B', el, level: 2 }])).toBe(false);

    const deduped = dedupeMirrorItems([
      { text: 'Sticky', _pos: { left: 10, top: 10, right: 200, bottom: 40 } },
      { text: 'Sticky', _pos: { left: 12, top: 14, right: 202, bottom: 44 } },
      { text: 'Sticky', _pos: { left: 10, top: 600, right: 200, bottom: 630 } },
    ]);
    expect(deduped.length).toBe(2);
    expect('_pos' in deduped[0]!).toBe(false);
  });

  test('scrollToElement offsets below fixed header and supports nested scroll containers', () => {
    const scroller = new FakeElement('div', env.doc);
    scroller._computedStyle = { ...scroller._computedStyle, overflowY: 'auto' };
    scroller.scrollHeight = 1500;
    scroller.clientHeight = 400;
    scroller.scrollTop = 100;
    scroller.setRect({ left: 0, top: 50, width: 600, height: 400 });

    const target = new FakeElement('h2', env.doc);
    target.setRect({ left: 0, top: 350, width: 200, height: 24 });
    scroller.appendChild(target);
    env.doc.body.appendChild(scroller);

    scrollToElement(target as unknown as Element);
    // targetTop = 100 + (350 - 50) - 8 (SCROLL_TOP_PADDING) = 392
    expect(scroller.scrollTop).toBe(392);
  });

  test('safe() returns value on success, fallback on error, and logs only when __TOC_DEBUG is set', () => {
    expect(safe(() => 42, 0)).toBe(42);
    expect(safe(() => { throw new Error('boom'); }, 'fallback')).toBe('fallback');
    expect(safe(() => { throw new Error('boom'); })).toBeUndefined();

    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      (globalThis as { __TOC_DEBUG?: boolean }).__TOC_DEBUG = false;
      safe(() => { throw new Error('quiet'); });
      expect(debugSpy).not.toHaveBeenCalled();

      (globalThis as { __TOC_DEBUG?: boolean }).__TOC_DEBUG = true;
      safe(() => { throw new Error('loud'); });
      expect(debugSpy).toHaveBeenCalledTimes(1);
    } finally {
      delete (globalThis as { __TOC_DEBUG?: boolean }).__TOC_DEBUG;
      debugSpy.mockRestore();
    }
  });

  test('custom selector retries unscoped beyond auto region, while generic heading selector and explicit scope stay bound', async () => {
    const main = new FakeElement('main', env.doc);
    main.setRect({ left: 0, top: 0, width: 800, height: 800 });
    const innerPrompt = addHeading(main, 'div', 'Prompt in main', 40);
    innerPrompt.className = 'user-prompt';
    addHeading(main, 'h2', 'Main Heading', 100);

    const extra = new FakeElement('div', env.doc);
    extra.id = 'extra-area';
    extra.setRect({ left: 0, top: 900, width: 800, height: 400 });
    const outerPrompt = addHeading(extra, 'div', 'Prompt outside main', 940);
    outerPrompt.className = 'user-prompt';
    addHeading(extra, 'h2', 'Outside Heading', 1000);
    env.doc.body.append(main, extra);

    // Non-generic custom selector expands beyond auto-detected <main> when page has more matches
    const expanded: any = await buildTocItems({ selectors: [{ type: 'css', expr: '.user-prompt' }] });
    const expandedCustom = expanded.items.filter((i: any) => i.source === 'custom').map((i: any) => i.text);
    expect(expandedCustom).toEqual(['Prompt in main', 'Prompt outside main']);

    // Generic heading selector stays bound inside auto-detected <main>
    invalidateContentRegionCache();
    const generic: any = await buildTocItems({ selectors: [{ type: 'css', expr: 'h2' }] });
    expect(generic.items.filter((i: any) => i.source === 'custom').map((i: any) => i.text)).toEqual(['Main Heading']);

    // Explicit scopeSelector is NEVER escaped even for a non-generic custom selector
    const explicit: any = await buildTocItems({
      selectors: [{ type: 'css', expr: '.user-prompt' }],
      scopeSelector: 'main',
    });
    expect(explicit.items.map((i: any) => [i.text, i.source, i.level])).toEqual([
      ['Prompt in main', 'custom', 1],
      ['Main Heading', 'custom-heading', 3],
    ]);
    expect(explicit.meta.customCount).toBe(1);
    expect(explicit.meta.headingCount).toBe(1);
  });

  test('custom merge deduplicates nested items, skips duplicate/wrapping/hidden headings, and interleaves in document order', async () => {
    const chat = new FakeElement('div', env.doc);
    chat.id = 'chat';
    chat.setRect({ left: 0, top: 0, width: 800, height: 2000 });

    // Outer + inner both match `.turn, .turn-inner` -> outer dropped, inner kept
    const turn1 = new FakeElement('div', env.doc);
    turn1.className = 'turn';
    turn1.setRect({ left: 0, top: 20, width: 600, height: 60 });
    const turn1Inner = new FakeElement('div', env.doc);
    turn1Inner.className = 'turn-inner';
    turn1Inner.setRect({ left: 40, top: 24, width: 300, height: 32 });
    // Identical-text heading inside the picked element must NOT duplicate
    addHeading(turn1Inner, 'h2', 'Question 1', 26);
    turn1.appendChild(turn1Inner);

    const ans1 = new FakeElement('div', env.doc);
    addHeading(ans1, 'h1', 'Answer 1 Top', 120);
    addHeading(ans1, 'h6', 'Answer 1 Deep', 180);
    // Visually hidden heading container should be skipped
    const srWrap = new FakeElement('div', env.doc);
    srWrap.className = 'sr-only';
    addHeading(srWrap, 'h2', 'Hidden Heading', 200);
    ans1.appendChild(srWrap);

    // Heading wrapping a picked inner span should NOT duplicate
    const wrapH2 = new FakeElement('h2', env.doc);
    wrapH2.setRect({ left: 40, top: 260, width: 300, height: 32 });
    const pickedInsideH2 = addHeading(wrapH2, 'span', 'Question 2', 260);
    pickedInsideH2.className = 'turn-inner';

    const ans2 = new FakeElement('div', env.doc);
    addHeading(ans2, 'h3', 'Answer 2 Detail', 340);

    chat.append(turn1, ans1, wrapH2, ans2);
    env.doc.body.appendChild(chat);

    const res: any = await buildTocItems({
      selectors: [{ type: 'css', expr: '.turn, .turn-inner' }],
      scopeSelector: '#chat',
    });
    expect(res.items.map((i: any) => [i.id, i.text, i.source, i.level])).toEqual([
      ['toc-item-0', 'Question 1', 'custom', 1],
      ['toc-item-1', 'Answer 1 Top', 'custom-heading', 2],
      ['toc-item-2', 'Answer 1 Deep', 'custom-heading', 6],
      ['toc-item-3', 'Question 2', 'custom', 1],
      ['toc-item-4', 'Answer 2 Detail', 'custom-heading', 4],
    ]);
    expect(res.meta.customCount).toBe(2);
    expect(res.meta.headingCount).toBe(3);
  });

  test('custom selector with zero matches still returns unshifted headings with customCount 0', async () => {
    const main = new FakeElement('main', env.doc);
    main.setRect({ left: 0, top: 0, width: 800, height: 800 });
    addHeading(main, 'h2', 'Fallback Heading', 50);
    env.doc.body.appendChild(main);

    const res: any = await buildTocItems({
      selectors: [{ type: 'css', expr: '.does-not-exist' }],
      scopeSelector: 'main',
    });
    expect(res.items.map((i: any) => [i.text, i.source, i.level])).toEqual([
      ['Fallback Heading', 'custom-heading', 2],
    ]);
    expect(res.meta.customCount).toBe(0);
    expect(res.meta.headingCount).toBe(1);
  });

  test('filters hidden, clipped, offscreen, tiny, and glyph-only headings while keeping scrolled inner-container items', async () => {
    const main = new FakeElement('main', env.doc);
    main.setRect({ left: 0, top: 0, width: 800, height: 1000 });

    addHeading(main, 'h2', 'Visible Heading', 40);

    const hiddenDisplay = addHeading(main, 'h2', 'Display None', 80);
    hiddenDisplay._computedStyle = { ...hiddenDisplay._computedStyle, display: 'none' };

    const hiddenOpacity = addHeading(main, 'h2', 'Opacity Zero', 120);
    hiddenOpacity._computedStyle = { ...hiddenOpacity._computedStyle, opacity: '0' };

    const hiddenClip = addHeading(main, 'h2', 'Clip Path', 160);
    hiddenClip._computedStyle = { ...hiddenClip._computedStyle, clipPath: 'inset(100%)' };

    const ariaHidden = addHeading(main, 'h2', 'Aria Hidden', 200);
    ariaHidden.setAttribute('aria-hidden', 'true');

    const tinySr = addHeading(main, 'h2', 'Tiny SR', 240);
    tinySr.setRect({ left: 0, top: 240, width: 1, height: 1 });

    const offscreen = addHeading(main, 'h2', 'Offscreen', -5000);
    offscreen.setRect({ left: -9999, top: 280, width: 200, height: 24 });

    addHeading(main, 'h2', '# ¶', 320);

    // Collapsed overflow:hidden parent clipping its child
    const collapsedParent = new FakeElement('div', env.doc);
    collapsedParent._computedStyle = { ...collapsedParent._computedStyle, overflow: 'hidden' };
    collapsedParent.clientHeight = 0;
    collapsedParent.offsetWidth = 0;
    collapsedParent.setRect({ left: 0, top: 360, width: 0, height: 0 });
    addHeading(collapsedParent, 'h2', 'Clipped Child', 400);
    main.appendChild(collapsedParent);

    // Inner scrollable SPA container where an item is scrolled far above viewport
    env.doc.documentElement.scrollHeight = 800;
    const scroller = new FakeElement('div', env.doc);
    scroller._computedStyle = { ...scroller._computedStyle, overflowY: 'auto' };
    scroller.scrollHeight = 4000;
    scroller.clientHeight = 600;
    scroller.scrollTop = 2000;
    scroller.setRect({ left: 0, top: 0, width: 800, height: 600 });
    const scrolledItem = addHeading(scroller, 'h2', 'Scrolled In Container', -1500);
    scrolledItem.setRect({ left: 40, top: -1500, width: 300, height: 28 });
    main.appendChild(scroller);

    env.doc.body.appendChild(main);

    const res: any = await buildTocItems({ selectors: [], scopeSelector: 'main' });
    expect(res.items.map((i: any) => i.text)).toEqual(['Visible Heading', 'Scrolled In Container']);
  });
});
