import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import vm from 'node:vm';
import { stripTsSyntax, stripImportsAndExports, loadDedupeMirrorItems } from './test-helpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function visibleHeading(tag, text, rect) {
  rect = rect || { top: 0, right: 120, bottom: 24, left: 0, width: 120, height: 24 };
  return {
    tagName: tag,
    textContent: text,
    isConnected: true,
    offsetParent: {},
    offsetWidth: 120,
    offsetHeight: 24,
    parentElement: null,
    getAttribute: function () { return null; },
    getBoundingClientRect: function () { return rect; }
  };
}

function loadBuildTocItems(setup) {
  setup = setup || {};
  var calls = { collectBySelector: [], chatbotCalled: 0, confidence: 0 };
  var file = path.join(repoRoot, 'src/utils/toc-builder.ts');
  var source = stripImportsAndExports(stripTsSyntax(fs.readFileSync(file, 'utf8')));
  var sandbox = {
    console: console,
    uiConst: function (n, f) { return f; },
    collectBySelector: function (selector, _budget) {
      calls.collectBySelector.push(selector);
      // collectElements may depend on the query root (selector._root).
      return typeof setup.collectElements === 'function' ? setup.collectElements(selector) : (setup.collectElements || []);
    },
    uniqueInDocumentOrder: function (nodes) { return nodes; },
    getBoundedText: function (el) { return el.textContent || ''; },
    detectContentRegion: function () {
      return { root: setup.regionRoot !== undefined ? setup.regionRoot : null, source: setup.regionSource || 'fallback' };
    },
    getChatbotConfidence: function () { calls.confidence = setup.confidence || 0; return setup.confidence || 0; },
    tryBuildChatbotTocItems: function () {
      calls.chatbotCalled++;
      return setup.chatbotResult !== undefined ? setup.chatbotResult : null;
    },
    getChatbotSentinelSelector: function () { return setup.sentinel || null; },
    document: { documentElement: { scrollWidth: setup.scrollWidth != null ? setup.scrollWidth : 1200, scrollHeight: setup.scrollHeight != null ? setup.scrollHeight : 900 } },
    window: {
      getComputedStyle: function () {
        return { display: 'block', position: 'static', visibility: 'visible', opacity: '1' };
      },
      scrollX: setup.scrollX || 0,
      scrollY: setup.scrollY || 0,
      pageXOffset: setup.scrollX || 0,
      pageYOffset: setup.scrollY || 0
    },
    TOC_MAX_CANDIDATES: 1200,
    TOC_TEXT_MAX_LEN: 200,
    TOC_MAX_ITEMS: 400,
    HEADING_LEVEL_WEIGHTS: { H1: 40, H2: 100, H3: 80, H4: 60, H5: 20, H6: 10 },
    dedupeMirrorItems: loadDedupeMirrorItems(),
    __exports: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source + '\n__exports.buildTocItems = buildTocItems;', sandbox, { filename: file });
  return { buildTocItems: sandbox.__exports.buildTocItems, calls: calls };
}

test('custom selectors are scoped to the detected content region', async () => {
  var mainRoot = { id: 'main-root' };
  var env = loadBuildTocItems({
    confidence: 0,
    regionRoot: mainRoot,
    regionSource: 'landmark',
    collectElements: [visibleHeading('H2', 'In content')]
  });

  await env.buildTocItems({ selectors: [{ type: 'css', expr: 'h2' }] });

  assert.equal(env.calls.collectBySelector.length, 1);
  assert.strictEqual(
    env.calls.collectBySelector[0]._root, mainRoot,
    'custom selector should run against the detected content region root'
  );
});

test('custom selectors are not scoped when region detection falls back', async () => {
  var env = loadBuildTocItems({
    confidence: 0,
    regionRoot: null,
    regionSource: 'fallback',
    collectElements: [visibleHeading('H2', 'x')]
  });

  await env.buildTocItems({ selectors: [{ type: 'css', expr: 'h2' }] });

  assert.equal(env.calls.collectBySelector[0]._root, undefined, 'no root injected on fallback');
});

test('user-defined selectors take priority over chatbot detection', async () => {
  var env = loadBuildTocItems({
    confidence: 0.9,
    chatbotResult: { items: [{ id: 'c', text: 'chat item', level: 1, source: 'user' }], meta: {} },
    collectElements: [visibleHeading('H2', 'My heading')]
  });

  var result = await env.buildTocItems({ selectors: [{ type: 'css', expr: 'h2' }] });

  assert.equal(env.calls.chatbotCalled, 0, 'chatbot builder must not run when user selectors exist');
  assert.ok(env.calls.collectBySelector.length >= 1, 'custom extraction path should run');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].text, 'My heading');
});

test('default auto selector includes ARIA role=heading', async () => {
  var env = loadBuildTocItems({ confidence: 0, regionRoot: null, regionSource: 'fallback', collectElements: [] });

  await env.buildTocItems({ selectors: [] });

  assert.equal(env.calls.collectBySelector.length, 1);
  assert.match(env.calls.collectBySelector[0].expr, /\[role="heading"\]/);
});

test('chatbot still runs after the sentinel is injected (later rebuilds)', async () => {
  // Regression: the chatbot branch injects a sentinel into cfg.selectors so the
  // DOM watcher tracks message mutations. cfg persists across rebuilds, so on
  // the 2nd+ rebuild cfg.selectors already holds the sentinel. The sentinel must
  // NOT count as a user-configured selector (otherwise the chatbot path gets
  // permanently disabled and AI replies disappear).
  var env = loadBuildTocItems({
    confidence: 0.9,
    sentinel: '[data-message-author-role]',
    chatbotResult: { items: [{ id: 'c', text: 'AI reply', level: 2, source: 'ai' }], meta: {} }
  });

  var cfg = {
    selectors: [{ type: 'css', expr: '[data-message-author-role]', _tocSentinel: true }]
  };
  var result = await env.buildTocItems(cfg);

  assert.equal(env.calls.chatbotCalled, 1, 'chatbot must run even when the sentinel is present');
  assert.equal(result.items[0].text, 'AI reply');
});

test('injected sentinel is marked and injected only once', async () => {
  var env = loadBuildTocItems({
    confidence: 0.9,
    sentinel: '[data-message-author-role]',
    chatbotResult: { items: [{ id: 'c', text: 'AI reply', level: 2 }], meta: {} }
  });
  var cfg = { selectors: [] };

  await env.buildTocItems(cfg);
  var sentinels = cfg.selectors.filter(function (s) { return s._tocSentinel; });
  assert.equal(sentinels.length, 1, 'sentinel injected once');
  assert.equal(sentinels[0].expr, '[data-message-author-role]');

  env.calls.chatbotCalled = 0;
  await env.buildTocItems(cfg);
  var sentinels2 = cfg.selectors.filter(function (s) { return s._tocSentinel; });
  assert.equal(sentinels2.length, 1, 'sentinel not double-injected');
});

test('headings scrolled above the viewport are kept (long-page scroll regression)', async () => {
  // Reproduces the reported bug: scroll a long page down and click a lower TOC
  // item; the rebuild runs while upper headings are >1000px above the viewport.
  // The offscreen filter must NOT drop them — they are legitimate, just scrolled
  // out of view. Only headings hidden via top/left:-9999px (extreme DOCUMENT
  // position) should be dropped.
  var upperHeading = visibleHeading('H2', 'Upper section', {
    // Viewport-relative rect is far above the viewport (scrolled past), but its
    // DOCUMENT position (rect + scroll) is a normal ~476px from the doc top.
    top: -1524, bottom: -1500, left: 0, right: 120, width: 120, height: 24
  });
  var lowerHeading = visibleHeading('H2', 'Lower section', {
    top: 300, bottom: 324, left: 0, right: 120, width: 120, height: 24
  });
  // A heading genuinely hidden via position:absolute; top:-9999px — must drop.
  var hiddenHeading = visibleHeading('H2', 'Hidden junk', {
    top: -9999, bottom: -9975, left: 0, right: 120, width: 120, height: 24
  });
  var env = loadBuildTocItems({
    confidence: 0,
    regionRoot: null,
    regionSource: 'fallback',
    collectElements: [upperHeading, lowerHeading, hiddenHeading],
    scrollY: 2000,       // page scrolled down 2000px
    scrollHeight: 5000   // long page
  });

  var result = await env.buildTocItems({ selectors: [{ type: 'css', expr: 'h2' }] });

  var texts = result.items.map(function (i) { return i.text; });
  assert.ok(texts.indexOf('Upper section') >= 0, 'upper heading scrolled above the viewport must remain in the TOC');
  assert.ok(texts.indexOf('Lower section') >= 0, 'lower heading must remain');
  assert.ok(texts.indexOf('Hidden junk') < 0, 'a heading hidden at document top:-9999px must still be dropped');
  assert.equal(result.items.length, 2);
});

test('buildTocItems no longer carries the dead extraSelectors parameter', () => {
  const builderSource = fs.readFileSync(path.join(repoRoot, 'src/utils/toc-builder.ts'), 'utf8');
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/core/toc-app.ts'), 'utf8');
  assert.doesNotMatch(builderSource, /extraSelectors/, 'toc-builder must not reference extraSelectors');
  assert.match(appSource, /buildTocItems\(cfg, ac\.signal\)/, 'toc-app passes (cfg, signal)');
});

test('region scoping never mutates the caller’s stored selector config', async () => {
  // Regression: combined aliased cfg.selectors, so the scoping loop replaced
  // the caller’s entries (the persisted config objects) with _root-scoped
  // copies — a stale detached _root then blocked re-scoping after the SPA
  // replaced the region without a URL change, leaving the TOC empty.
  var regionV1 = { id: 'region-v1' };
  var env = loadBuildTocItems({
    confidence: 0,
    regionRoot: regionV1,
    regionSource: 'landmark',
    collectElements: [visibleHeading('H2', 'In content')]
  });
  var cfg = { selectors: [{ type: 'css', expr: 'h2' }] };
  await env.buildTocItems(cfg);
  assert.equal(cfg.selectors.length, 1);
  assert.equal(cfg.selectors[0].expr, 'h2');
  assert.equal(cfg.selectors[0]._root, undefined, 'caller entries must not gain _root');
  // The DOM layer still receives the scoped copy: scoping keeps working.
  assert.equal(env.calls.collectBySelector.length, 1);
  assert.equal(env.calls.collectBySelector[0]._root, regionV1);
});

test('region scoping preserves the injected chatbot sentinel entry', async () => {
  // Regression: the aliased combined array let the scoping loop replace the
  // sentinel entry, stripping _tocSentinel — which permanently flipped the
  // page to "custom selectors" and disabled chatbot detection.
  var env = loadBuildTocItems({
    confidence: 0,
    regionRoot: { id: 'region' },
    regionSource: 'landmark',
    collectElements: [visibleHeading('H2', 'In content')]
  });
  var cfg = { selectors: [{ type: 'css', expr: 'h2' }] };
  cfg.selectors.push({ type: 'css', expr: '.msg-row', _tocSentinel: true });
  await env.buildTocItems(cfg);
  var sentinels = cfg.selectors.filter(function (s) { return s._tocSentinel === true; });
  assert.equal(sentinels.length, 1, 'sentinel entry must survive non-chatbot rebuilds');
});

// ---------------------------------------------------------------------------
// Region scoping vs. the user's intent
// ---------------------------------------------------------------------------

test('custom selectors that match nothing inside the content region fall back to the whole page', async () => {
  // The user picked an element OUTSIDE <main> — a sidebar link, say. Scoped to
  // the region the selector finds nothing, and the TOC came up empty with no
  // hint why. An empty region-scoped pass is cheap, so try the whole page.
  var regionRoot = { id: 'main-root' };
  var sidebarChapter = visibleHeading('H2', 'Sidebar chapter');
  var env = loadBuildTocItems({
    confidence: 0,
    regionRoot: regionRoot,
    regionSource: 'landmark',
    collectElements: function (selector) { return selector._root ? [] : [sidebarChapter]; }
  });

  var result = await env.buildTocItems({ selectors: [{ type: 'css', expr: 'a.nav-item' }] });

  assert.equal(env.calls.collectBySelector.length, 2, 'a second, unscoped pass runs');
  assert.strictEqual(env.calls.collectBySelector[0]._root, regionRoot, 'the region is tried first');
  assert.equal(env.calls.collectBySelector[1]._root, undefined, 'the retry covers the whole page');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].text, 'Sidebar chapter');
  assert.equal(result.items[0].source, 'custom');
});

test('custom selectors with matches inside the content region stay scoped', async () => {
  // Region scoping is what keeps nav/sidebar noise out of a generic selector.
  var regionRoot = { id: 'main-root' };
  var env = loadBuildTocItems({
    confidence: 0,
    regionRoot: regionRoot,
    regionSource: 'landmark',
    collectElements: function (selector) {
      return selector._root ? [visibleHeading('H2', 'In article')] : [visibleHeading('H2', 'In sidebar')];
    }
  });

  var result = await env.buildTocItems({ selectors: [{ type: 'css', expr: 'h2' }] });

  assert.equal(env.calls.collectBySelector.length, 1, 'no unscoped pass when the region has matches');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].text, 'In article');
});

test('a sentinel-only selector list is not retried outside the content region', async () => {
  // After chat detection stops matching on a page, cfg.selectors can be left
  // holding nothing but the chatbot sentinel. That is not a user selector: the
  // whole-page retry exists for elements the user picked, and must not promote
  // raw message elements into the TOC.
  var regionRoot = { id: 'main-root' };
  var rawMessage = visibleHeading('DIV', 'Raw message text');
  var env = loadBuildTocItems({
    confidence: 0,
    regionRoot: regionRoot,
    regionSource: 'landmark',
    collectElements: function (selector) { return selector._root ? [] : [rawMessage]; }
  });

  var result = await env.buildTocItems({
    selectors: [{ type: 'css', expr: '[data-message-author-role]', _tocSentinel: true }]
  });

  assert.equal(env.calls.collectBySelector.length, 1, 'no whole-page retry for a selector the user did not choose');
  assert.equal(result.items.length, 0);
});

test('specific user-picked selector expands beyond a narrow content region when whole page has more matches', async () => {
  var regionRoot = { id: 'card-1' };
  var item1 = visibleHeading('DIV', 'Card 1', { top: 100, bottom: 130, left: 0, right: 200, width: 200, height: 30 });
  var item2 = visibleHeading('DIV', 'Card 2', { top: 300, bottom: 330, left: 0, right: 200, width: 200, height: 30 });
  var item3 = visibleHeading('DIV', 'Card 3', { top: 500, bottom: 530, left: 0, right: 200, width: 200, height: 30 });
  var env = loadBuildTocItems({
    confidence: 0,
    regionRoot: regionRoot,
    regionSource: 'landmark',
    collectElements: function (selector) { return selector._root ? [item1] : [item1, item2, item3]; }
  });

  var result = await env.buildTocItems({ selectors: [{ type: 'css', expr: 'div.card-title' }] });

  assert.equal(env.calls.collectBySelector.length, 2, 'specific selector retries unscoped to avoid truncating sibling cards');
  assert.deepEqual(Array.from(result.items, function (i) { return i.text; }), ['Card 1', 'Card 2', 'Card 3']);
});

test('items inside an internal scroll container are not dropped by the document-height offscreen check', async () => {
  // SPA with viewport-locked html/body (scrollHeight = 900, window.scrollY = 0)
  // scrolling inside an inner overflow:auto container (scrollTop = 2500, scrollHeight = 6000).
  var scrollBox = {
    scrollTop: 2500,
    scrollLeft: 0,
    scrollHeight: 6000,
    clientHeight: 900,
    scrollWidth: 1000,
    clientWidth: 1000,
    offsetWidth: 1000,
    parentElement: null,
    getBoundingClientRect: function () { return { top: 0, left: 0, right: 1000, bottom: 900, width: 1000, height: 900 }; }
  };
  var mk = function (text, top) {
    var el = visibleHeading('DIV', text, { top: top, bottom: top + 24, left: 0, right: 200, width: 200, height: 24 });
    el.parentElement = scrollBox;
    return el;
  };
  var above = mk('Turn 1 (scrolled above)', -2200);
  var middle = mk('Turn 2 (in view)', 200);
  var below = mk('Turn 3 (below fold)', 2400);

  var env = loadBuildTocItems({
    confidence: 0,
    regionRoot: null,
    regionSource: 'fallback',
    scrollY: 0,
    scrollHeight: 900,
    collectElements: [above, middle, below]
  });

  var result = await env.buildTocItems({ selectors: [{ type: 'css', expr: 'div.turn-title' }] });
  assert.deepEqual(Array.from(result.items, function (i) { return i.text; }), [
    'Turn 1 (scrolled above)',
    'Turn 2 (in view)',
    'Turn 3 (below fold)'
  ]);
});

test('custom selectors with includeHeadings merge H1-H6 as shifted sub-headings in document order', async () => {
  var ordered = [];
  var mkNode = function (tag, text, top) {
    var el = visibleHeading(tag, text, { top: top, bottom: top + 24, left: 0, right: 200, width: 200, height: 24 });
    el._order = ordered.length;
    el.compareDocumentPosition = function (other) {
      if (!other || typeof other._order !== 'number') return 0;
      return this._order < other._order ? 4 : (this._order > other._order ? 2 : 0);
    };
    ordered.push(el);
    return el;
  };
  var p1 = mkNode('DIV', 'User prompt 1', 100);
  var h1 = mkNode('H1', 'Reply Title', 160);
  var h2 = mkNode('H2', 'Reply Section', 220);
  var h4 = mkNode('H4', 'Too Deep Heading', 260);
  var p2 = mkNode('DIV', 'User prompt 2', 320);
  var h3 = mkNode('H3', 'Second Reply Heading', 380);

  var env = loadBuildTocItems({
    confidence: 0,
    regionRoot: null,
    regionSource: 'fallback',
    collectElements: function (selector) {
      if (selector.expr === 'div.user-msg') return [p1, p2];
      return [h1, h2, h4, h3];
    }
  });

  // Default (includeHeadings off): strictly returns only custom items
  var onlyCustom = await env.buildTocItems({
    selectors: [{ type: 'css', expr: 'div.user-msg' }]
  });
  assert.deepEqual(Array.from(onlyCustom.items, function (i) { return i.text; }), ['User prompt 1', 'User prompt 2']);

  // Hybrid (includeHeadings on, maxHeadingLevel = 3): custom items at level 1, H1-H3 shifted +1, H4 filtered
  var hybrid = await env.buildTocItems({
    selectors: [{ type: 'css', expr: 'div.user-msg' }],
    includeHeadings: true,
    maxHeadingLevel: 3
  });
  assert.deepEqual(Array.from(hybrid.items, function (i) {
    return { text: i.text, level: i.level, source: i.source };
  }), [
    { text: 'User prompt 1', level: 1, source: 'custom' },
    { text: 'Reply Title', level: 2, source: 'custom-heading' },
    { text: 'Reply Section', level: 3, source: 'custom-heading' },
    { text: 'User prompt 2', level: 1, source: 'custom' },
    { text: 'Second Reply Heading', level: 4, source: 'custom-heading' }
  ]);
  assert.equal(hybrid.meta.customCount, 2);
  assert.equal(hybrid.meta.headingCount, 3);
});

test('includeHeadings deduplicates headings that are identical to or matched by custom selectors', async () => {
  var h2 = visibleHeading('H2', 'Picked Heading', { top: 100, bottom: 124, left: 0, right: 200, width: 200, height: 24 });
  var h3 = visibleHeading('H3', 'Sub Heading', { top: 160, bottom: 184, left: 0, right: 200, width: 200, height: 24 });
  h2.compareDocumentPosition = function () { return 4; };
  h3.compareDocumentPosition = function () { return 2; };

  var env = loadBuildTocItems({
    confidence: 0,
    regionRoot: null,
    regionSource: 'fallback',
    collectElements: function (selector) {
      if (selector.expr === 'h2.picked') return [h2];
      return [h2, h3];
    }
  });

  var res = await env.buildTocItems({
    selectors: [{ type: 'css', expr: 'h2.picked' }],
    includeHeadings: true
  });
  assert.deepEqual(Array.from(res.items, function (i) {
    return { text: i.text, level: i.level, source: i.source };
  }), [
    { text: 'Picked Heading', level: 1, source: 'custom' },
    { text: 'Sub Heading', level: 4, source: 'custom-heading' }
  ]);
  assert.equal(res.meta.customCount, 1);
  assert.equal(res.meta.headingCount, 1);
});

test('nested custom selector matches (outer wrapper + inner text) collapse to the inner element even when text differs', async () => {
  var inner = visibleHeading('P', 'Hello world', { top: 120, bottom: 144, left: 20, right: 200, width: 180, height: 24 });
  var outer = visibleHeading('DIV', 'You 10:23 Hello world Copy', { top: 100, bottom: 160, left: 0, right: 240, width: 240, height: 60 });
  outer.contains = function (n) { return n === outer || n === inner; };
  inner.contains = function (n) { return n === inner; };

  var env = loadBuildTocItems({
    confidence: 0,
    regionRoot: null,
    regionSource: 'fallback',
    collectElements: function (selector) {
      if (selector.expr === 'div.turn-wrap') return [outer];
      if (selector.expr === 'p.turn-text') return [inner];
      return [];
    }
  });

  var res = await env.buildTocItems({
    selectors: [
      { type: 'css', expr: 'div.turn-wrap' },
      { type: 'css', expr: 'p.turn-text' }
    ]
  });
  assert.deepEqual(Array.from(res.items, function (i) { return i.text; }), ['Hello world']);
});

test('includeHeadings skips an enclosing heading that wraps a picked inner span', async () => {
  var span = visibleHeading('SPAN', 'Chapter 1', { top: 100, bottom: 124, left: 0, right: 120, width: 120, height: 24 });
  var h2 = visibleHeading('H2', 'Chapter 1', { top: 100, bottom: 124, left: 0, right: 140, width: 140, height: 24 });
  var h3 = visibleHeading('H3', 'Detail', { top: 160, bottom: 184, left: 0, right: 120, width: 120, height: 24 });
  h2.contains = function (n) { return n === h2 || n === span; };
  span.contains = function (n) { return n === span; };
  h3.contains = function (n) { return n === h3; };
  span.compareDocumentPosition = function (o) { return o === h3 ? 4 : 0; };
  h3.compareDocumentPosition = function (o) { return o === span ? 2 : 0; };

  var env = loadBuildTocItems({
    confidence: 0,
    regionRoot: null,
    regionSource: 'fallback',
    collectElements: function (selector) {
      if (selector.expr === 'span.ch-title') return [span];
      return [h2, h3];
    }
  });

  var res = await env.buildTocItems({
    selectors: [{ type: 'css', expr: 'span.ch-title' }],
    includeHeadings: true
  });
  assert.deepEqual(Array.from(res.items, function (i) { return { text: i.text, source: i.source }; }), [
    { text: 'Chapter 1', source: 'custom' },
    { text: 'Detail', source: 'custom-heading' }
  ]);
});
