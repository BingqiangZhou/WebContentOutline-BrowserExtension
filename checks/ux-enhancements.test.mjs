import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import { stripTsSyntax, stripImportsAndExports, moduleScript } from './test-helpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function read(rel) {
  return fs.readFileSync(path.join(repoRoot, rel), 'utf8');
}

// 1. Active-item tracker: Shadow DOM (isConnected) + upward scroll fallback
test('active-item-tracker tracks open Shadow DOM nodes via isConnected and falls back by position when scrolling up', () => {
  const file = path.join(repoRoot, 'src/core/active-item-tracker.ts');
  const source = stripTsSyntax(read('src/core/active-item-tracker.ts').replace(/export function /g, 'function '));
  const rafQueue = [];
  const observed = [];
  let observerCb = null;
  let scrollHandler = null;

  class FakeIO {
    constructor(cb) { observerCb = cb; }
    observe(el) { observed.push(el); }
    unobserve() {}
    disconnect() {}
  }

  const sandbox = {
    console,
    window: { innerHeight: 800 },
    document: {
      // Simulate Shadow DOM: document.contains returns false while el.isConnected is true
      contains() { return false; },
      addEventListener(type, fn) { if (type === 'scroll') scrollHandler = fn; },
      removeEventListener() {}
    },
    IntersectionObserver: FakeIO,
    requestAnimationFrame(cb) { rafQueue.push(cb); return rafQueue.length; },
    cancelAnimationFrame() {},
    __exports: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(`${source}\n__exports.createActiveItemTracker = createActiveItemTracker;`, sandbox, { filename: file });

  const h1 = { isConnected: true, getBoundingClientRect: () => ({ top: -400 }) };
  const h2 = { isConnected: true, getBoundingClientRect: () => ({ top: 600 }) };
  const changes = [];
  const tracker = sandbox.__exports.createActiveItemTracker({
    items: [{ el: h1, text: 'Sec 1', level: 2 }, { el: h2, text: 'Sec 2', level: 2 }],
    onChange(_item, index) { changes.push(index); }
  });
  while (rafQueue.length) rafQueue.shift()();

  assert.equal(observed.length, 2, 'Shadow DOM elements with isConnected=true must be observed even when document.contains is false');

  // Scroll up so h2 leaves top band (top=600) while h1 is above viewport (top=-400)
  observerCb([{ target: h2, isIntersecting: false, boundingClientRect: { top: 600 } }]);
  while (rafQueue.length) rafQueue.shift()();
  assert.equal(changes[changes.length - 1], 0, 'fallback selects last heading above threshold (h1)');

  // Also verify scroll listener updates when visibleTops is empty
  assert.ok(scrollHandler, 'capture scroll listener is attached');
  h2.getBoundingClientRect = () => ({ top: 100 });
  scrollHandler();
  while (rafQueue.length) rafQueue.shift()();
  assert.equal(changes[changes.length - 1], 1, 'scroll fallback updates to h2 once it enters threshold');

  tracker.destroy();
});

// 2. Floating panel: active scrollIntoView, fold hierarchy, arrow nav, prompts-only, load all turns
test('floating panel supports active auto-scroll, collapsible hierarchy, arrow nav, prompts-only, and load-all-turns', () => {
  const file = path.join(repoRoot, 'src/ui/floating-panel.ts');
  const source = stripImportsAndExports(stripTsSyntax(read('src/ui/floating-panel.ts')));

  function makeEl(tagName) {
    const el = {
      tagName: String(tagName).toUpperCase(),
      textContent: '',
      value: '',
      placeholder: '',
      dataset: {},
      attrs: {},
      children: [],
      _parent: null,
      _classes: new Set(),
      _listeners: {},
      hidden: false,
      isConnected: true,
      focused: false,
      scrolledIntoView: 0,
      style: { setProperty() {}, removeProperty() {} }
    };
    Object.defineProperty(el, 'firstChild', { get: () => el.children[0] || null });
    Object.defineProperty(el, 'className', {
      get: () => [...el._classes].join(' '),
      set: (v) => { el._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
    });
    el.classList = {
      add(n) { el._classes.add(n); },
      remove(n) { el._classes.delete(n); },
      contains(n) { return el._classes.has(n); },
      toggle(n, f) { const next = f !== undefined ? !!f : !el._classes.has(n); if (next) el._classes.add(n); else el._classes.delete(n); return next; }
    };
    el.setAttribute = (k, v) => { el.attrs[k] = String(v); };
    el.getAttribute = (k) => (k in el.attrs ? el.attrs[k] : null);
    el.removeAttribute = (k) => { delete el.attrs[k]; };
    el.appendChild = (c) => {
      if (c.tagName === '#FRAGMENT') { for (const g of [...c.children]) el.appendChild(g); c.children.length = 0; return c; }
      c._parent = el; el.children.push(c); return c;
    };
    el.insertBefore = (c, ref) => { c._parent = el; const idx = el.children.indexOf(ref); if (idx >= 0) el.children.splice(idx, 0, c); else el.children.push(c); return c; };
    el.replaceChildren = () => { el.children.forEach((c) => { c._parent = null; }); el.children.length = 0; };
    el.remove = () => { if (el._parent) { const i = el._parent.children.indexOf(el); if (i >= 0) el._parent.children.splice(i, 1); el._parent = null; } el.isConnected = false; };
    el.contains = (n) => { for (let p = n; p; p = p._parent) if (p === el) return true; return false; };
    el.closest = (sel) => { const w = sel.replace(/^\./, ''); for (let p = el; p; p = p._parent) if (p._classes && p._classes.has(w)) return p; return null; };
    el.querySelector = (sel) => {
      const w = sel.replace(/^\./, '');
      const stack = [...el.children];
      while (stack.length) { const n = stack.shift(); if (n._classes && n._classes.has(w)) return n; stack.push(...(n.children || [])); }
      return null;
    };
    el.addEventListener = (t, fn, o) => { (el._listeners[t] = el._listeners[t] || []).push({ fn, capture: typeof o === 'boolean' ? o : !!(o && o.capture) }); };
    el.removeEventListener = () => {};
    el.dispatch = (t, ev = {}) => {
      let stopped = false;
      ev.target = el;
      ev.preventDefault = () => { ev.defaultPrevented = true; };
      ev.stopPropagation = () => { stopped = true; };
      const chain = [];
      for (let p = el; p; p = p._parent) chain.push(p);
      for (let i = chain.length - 1; i >= 0 && !stopped; i--) for (const e of [...(chain[i]._listeners[t] || [])]) { if (e.capture) e.fn(ev); if (stopped) break; }
      for (let i = 0; i < chain.length && !stopped; i++) for (const e of [...(chain[i]._listeners[t] || [])]) { if (!e.capture) e.fn(ev); if (stopped) break; }
      return ev;
    };
    el.focus = () => { el.focused = true; };
    el.scrollIntoView = () => { el.scrolledIntoView++; };
    return el;
  }

  function findAll(root, pred) {
    const out = [];
    (function walk(n) { if (pred(n)) out.push(n); for (const c of n.children || []) walk(c); })(root);
    return out;
  }

  const mountTarget = makeEl('div');
  const navigated = [];
  let loadAllClicks = 0;
  let promptsToggleCalls = [];

  const sandbox = {
    console,
    document: {
      createElement: makeEl,
      createElementNS: (_ns, t) => makeEl(t),
      createTextNode: (t) => ({ tagName: '#TEXT', textContent: t, children: [] }),
      createDocumentFragment: () => makeEl('#fragment'),
      documentElement: makeEl('html')
    },
    window: { addEventListener() {}, removeEventListener() {} },
    requestAnimationFrame(cb) { cb(); return 1; },
    cancelAnimationFrame() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    AbortController,
    msg: (k) => 'msg:' + k,
    normalizeSide: (s) => s || 'right',
    isTocContentIdentical: () => false,
    cleanupOwnedElements: () => {},
    scrollToElement: () => {},
    getTocShadowRootSync: () => null,
    EXTENSION_OWNER: 'web-toc-assistant',
    PANEL_WIDTH_MIN: 220,
    PANEL_WIDTH_MAX: 520,
    NAV_LOCK_MS: 1000,
    __exports: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source + '\n__exports.renderFloatingPanel = renderFloatingPanel;', sandbox, { filename: file });

  const items = [
    { id: '0', el: makeEl('div'), text: 'User Prompt 1', level: 1, source: 'user' },
    { id: '1', el: makeEl('h2'), text: 'AI Heading A', level: 2, source: 'ai' },
    { id: '2', el: makeEl('h3'), text: 'AI Subheading', level: 3, source: 'ai' },
    { id: '3', el: makeEl('div'), text: 'User Prompt 2', level: 1, source: 'user' },
    { id: '4', el: makeEl('h2'), text: 'AI Heading B', level: 2, source: 'ai' },
    { id: '5', el: makeEl('div'), text: 'User Prompt 3', level: 1, source: 'user' },
    { id: '6', el: makeEl('div'), text: 'User Prompt 4', level: 1, source: 'user' },
    { id: '7', el: makeEl('div'), text: 'User Prompt 5', level: 1, source: 'user' }
  ];

  const panel = sandbox.__exports.renderFloatingPanel({
    items,
    mountTarget,
    skipAnimation: true,
    tocMeta: { truncated: true, maxItems: 50, totalCandidates: 80, reason: 'max-turns' },
    onNavigate: (it, idx) => navigated.push(idx),
    onTogglePromptsOnly: (next) => promptsToggleCalls.push(next),
    onLoadAllTurns: () => { loadAllClicks++; }
  });

  const itemBtns = findAll(mountTarget, (e) => e._classes && e._classes.has('toc-item'));

  // Active item auto-scrolls into view
  panel.setActiveIndex(4);
  assert.equal(itemBtns[4].scrolledIntoView, 1, 'setActiveIndex scrolls the active item into view');

  // Collapsing Prompt 1 hides its AI children (indexes 1 and 2) but keeps Prompt 2 visible
  const fold0 = itemBtns[0].querySelector('.toc-item-fold');
  assert.ok(fold0, 'parent item gets a fold marker');
  fold0.dispatch('click');
  assert.equal(itemBtns[1].hidden, true);
  assert.equal(itemBtns[2].hidden, true);
  assert.equal(itemBtns[3].hidden, false);

  // ArrowDown from collapsed Prompt 1 skips hidden children (indexes 1 and 2) to Prompt 2 (index 3)
  itemBtns[0].dispatch('keydown', { key: 'ArrowDown' });
  assert.equal(itemBtns[3].focused, true, 'ArrowDown skips collapsed child items');

  // Toggle prompts-only mode
  const promptsBtn = findAll(mountTarget, (e) => e._classes && e._classes.has('toc-prompts-btn'))[0];
  assert.ok(promptsBtn && !promptsBtn.hidden);
  promptsBtn.dispatch('click');
  assert.deepEqual(promptsToggleCalls, [true]);
  assert.equal(itemBtns[0].hidden, false);
  assert.equal(itemBtns[1].hidden, true, 'AI heading hidden in prompts-only mode');
  assert.equal(itemBtns[4].hidden, true, 'AI heading hidden in prompts-only mode');

  // Load all turns link works
  const loadAll = findAll(mountTarget, (e) => e._classes && e._classes.has('toc-load-all-link'))[0];
  assert.ok(loadAll, 'max-turns notice renders Show all button');
  loadAll.dispatch('click');
  assert.equal(loadAllClicks, 1);
});

// 3. Picker selector generalization
test('buildPickerSelectors produces clean sibling-matching selector and exact fallback', () => {
  const file = path.join(repoRoot, 'src/utils/css-selector.ts');
  const sandbox = { CSS_PATH_MAX_DEPTH: 20, __exports: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    moduleScript(read('src/utils/css-selector.ts')) + '\n__exports.buildPickerSelectors = buildPickerSelectors;',
    sandbox,
    { filename: file }
  );

  // Filters dynamic/hashed classes while offering exact as alt
  const elWithDynamic = {
    nodeType: 1,
    tagName: 'H2',
    classList: ['article-title', 'hover:text-blue-500', 'css-9a8b7c', 'text-[18px]'],
    parentElement: null
  };
  const res1 = sandbox.__exports.buildPickerSelectors(elWithDynamic);
  assert.equal(res1.primary, 'h2.article-title');
  assert.ok(res1.alt && res1.alt.includes('css-9a8b7c'));

  // Strips trailing :nth-of-type(N) for unclassed elements so sibling headings match
  const parent = { nodeType: 1, tagName: 'SECTION', id: 'main', classList: [], children: [], parentElement: null };
  const sibling1 = { nodeType: 1, tagName: 'DIV', id: '', classList: [], parentElement: parent };
  const sibling2 = { nodeType: 1, tagName: 'DIV', id: '', classList: [], parentElement: parent };
  parent.children = [sibling1, sibling2];
  const res2 = sandbox.__exports.buildPickerSelectors(sibling2);
  assert.equal(res2.primary, 'section#main > div');
  assert.equal(res2.alt, 'section#main > div:nth-of-type(2)');
});

// 4. Chatbot consecutive user turns do not steal the next turn's assistant headings
test('chatbot-toc-builder does not mis-pair a later assistant message onto an earlier unanswered user turn', () => {
  const file = path.join(repoRoot, 'src/utils/chatbot-toc-builder.ts');
  const makeNode = (tag, text, order, children = []) => ({
    tagName: tag.toUpperCase(),
    isConnected: true,
    offsetWidth: 200,
    offsetHeight: 30,
    textContent: text,
    classList: { contains: () => false },
    closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: order * 100, right: 200, bottom: order * 100 + 30 }),
    compareDocumentPosition(other) {
      if (other._order > order) return 4; // FOLLOWING
      if (other._order < order) return 2; // PRECEDING
      return 0;
    },
    querySelectorAll(sel) {
      if (sel.includes('h1')) return children;
      return [];
    },
    _order: order
  });

  const u1 = makeNode('div', 'First unanswered prompt', 1);
  const u2 = makeNode('div', 'Second prompt with reply', 2);
  const h2 = makeNode('h2', 'Answer Heading', 3.5);
  const a2 = makeNode('div', 'Answer body', 3, [h2]);

  const sandbox = {
    console,
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    document: {
      querySelectorAll(sel) {
        if (sel === '.u') return [u1, u2];
        if (sel === '.a') return [a2];
        return [];
      },
      createTreeWalker(el) {
        let done = false;
        return { nextNode() { if (done) return null; done = true; return { nodeValue: el.textContent, parentElement: el }; } };
      }
    },
    dedupeMirrorItems: (arr) => arr,
    __exports: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    moduleScript(read('src/utils/chatbot-toc-builder.ts')) + '\n__exports.buildChatbotTocItems = buildChatbotTocItems;',
    sandbox,
    { filename: file }
  );

  const built = sandbox.__exports.buildChatbotTocItems({
    userSelector: '.u',
    assistantSelector: '.a',
    headingContainer: '.md',
    sentinelSelector: '.u, .a',
    source: 'test',
    _rootEl: null,
    confidence: 1
  });
  assert.deepEqual(Array.from(built.items, (i) => i.text), [
    'First unanswered prompt',
    'Second prompt with reply',
    'Answer Heading'
  ]);
});

// 5. ARIA [role="heading"] detection in dom-watcher
test('dom-watcher detects ARIA role="heading" mutations in default heading mode', () => {
  const file = path.join(repoRoot, 'src/core/dom-watcher.ts');
  let obs = null;
  class FakeMO { constructor(cb) { this.cb = cb; obs = this; } observe() {} disconnect() {} takeRecords() { return []; } }
  const sandbox = {
    console,
    document: { documentElement: { nodeType: 1 }, querySelector: () => null },
    MutationObserver: FakeMO,
    __exports: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(moduleScript(read('src/core/dom-watcher.ts')) + '\n__exports.createDomWatcher = createDomWatcher;', sandbox, { filename: file });

  let calls = 0;
  const watcher = sandbox.__exports.createDomWatcher(() => { calls++; }, { selectors: [] });
  watcher.start();
  obs.cb([{
    type: 'childList',
    target: { nodeType: 1, closest: () => null },
    addedNodes: [{ nodeType: 1, closest: (sel) => sel === '[role="heading"]' ? {} : null }],
    removedNodes: []
  }]);
  assert.equal(calls, 1, 'ARIA role="heading" node triggers rebuild in default mode');
  watcher.stop();
});

// 6. Site-agnostic selection architecture (Scheme B) & progressive picker disclosure
test('hardcoded site adapters are removed and picker uses progressive disclosure with smart selection', () => {
  assert.equal(fs.existsSync(path.join(repoRoot, 'src/utils/chatbot-adapters.ts')), false, 'no hardcoded adapter table');
  assert.equal(fs.existsSync(path.join(repoRoot, 'src/utils/chatbot-detector.ts')), false, 'no heuristic auto-chatbot detector');
  assert.equal(fs.existsSync(path.join(repoRoot, 'src/utils/chat-signals.ts')), true, 'lightweight chat-signals helper exists');
  const pickerSrc = read('src/ui/element-picker.ts');
  assert.ok(pickerSrc.includes('toc-advanced-details'), 'picker wraps CSS/URL controls in collapsible Advanced options');
  assert.ok(pickerSrc.includes('exclude-negative'), 'picker supports one-click negative-sample exclusion');
  assert.ok(pickerSrc.includes('pick-assistant'), 'picker supports optional AI reply area picking');
});

// 7. Edge dock keyboard Enter/Space works on desktop (not blocked by touch-only check)
test('edge-dock keyboard Enter/Space activates directly without requiring touch pointerType', () => {
  const dockSrc = read('src/ui/edge-dock.ts');
  assert.match(dockSrc, /e\.key === 'Enter' \|\| e\.key === ' '[\s\S]*?controller\.activate\(\)/);
});

// 8. Primitives: normalizePrefs, isSameOriginPattern, set-site-options (includeHeadings + assistantSelector)
test('primitives normalize prefs, validate same-origin URL patterns, strip legacy disableChatbot, and persist includeHeadings/assistantSelector', () => {
  const file = path.join(repoRoot, 'src/shared/primitives.ts');
  const sandbox = {
    SELECTOR_EXPR_MAX_LENGTH: 2000,
    DEFAULT_PREFS: { theme: 'system', defaultSide: 'right', maxHeadingLevel: 6, panelWidth: 320, promptsOnly: false, defaultPinned: false },
    PANEL_WIDTH_MIN: 220,
    PANEL_WIDTH_MAX: 520,
    URL,
    __exports: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    moduleScript(read('src/shared/primitives.ts')) +
    '\n__exports.normalizePrefs = normalizePrefs;\n__exports.normalizeConfigs = normalizeConfigs;\n__exports.isSameOriginPattern = isSameOriginPattern;\n__exports.applyTocConfigMutation = applyTocConfigMutation;',
    sandbox,
    { filename: file }
  );

  const prefs = sandbox.__exports.normalizePrefs({ theme: 'auto', panelWidth: 999, maxHeadingLevel: 0, promptsOnly: true });
  assert.equal(prefs.theme, 'auto');
  assert.equal(prefs.panelWidth, 520);
  assert.equal(prefs.maxHeadingLevel, 1);
  assert.equal(prefs.promptsOnly, true);

  assert.equal(sandbox.__exports.isSameOriginPattern('https://docs.example/v2/*', 'https://docs.example/v2/intro'), true);
  assert.equal(sandbox.__exports.isSameOriginPattern('https://other.example/*', 'https://docs.example/v2/intro'), false);

  // Legacy backups containing disableChatbot normalize cleanly without keeping the dead field
  const legacyNorm = sandbox.__exports.normalizeConfigs([
    { urlPattern: 'https://legacy.example/*', selectors: [{ type: 'css', expr: '.q' }], disableChatbot: true, includeHeadings: true }
  ], null);
  assert.equal(legacyNorm.length, 1);
  assert.equal(legacyNorm[0].disableChatbot, undefined);
  assert.equal(legacyNorm[0].includeHeadings, true);

  // set-site-options persists includeHeadings and assistantSelector
  const res2 = sandbox.__exports.applyTocConfigMutation([], {
    operation: 'set-site-options',
    urlPattern: 'https://a.example/*',
    includeHeadings: true,
    assistantSelector: '.reply-body'
  }, 2000, null);
  assert.equal(res2.ok, true);
  assert.equal(res2.config.includeHeadings, true);
  assert.equal(res2.config.assistantSelector, '.reply-body');

  // add-selector can set includeHeadings atomically and later calls without it preserve the flag
  const res3 = sandbox.__exports.applyTocConfigMutation([], {
    operation: 'add-selector',
    urlPattern: 'https://b.example/*',
    selector: { type: 'css', expr: '.user-msg' },
    includeHeadings: true
  }, 3000, null);
  assert.equal(res3.ok, true);
  assert.equal(res3.config.includeHeadings, true);
  const res4 = sandbox.__exports.applyTocConfigMutation(res3.configs, {
    operation: 'add-selector',
    urlPattern: 'https://b.example/*',
    selector: { type: 'css', expr: '.other-msg' }
  }, 4000, null);
  assert.equal(res4.ok, true);
  assert.equal(res4.config.includeHeadings, true, 'subsequent add-selector without includeHeadings preserves flag');
  assert.equal(res4.config.selectors.length, 2, 'default add-selector appends');

  // add-selector with replace: true replaces existing selectors while preserving site options
  const res5 = sandbox.__exports.applyTocConfigMutation(res4.configs, {
    operation: 'add-selector',
    urlPattern: 'https://b.example/*',
    selector: { type: 'css', expr: '.final-msg' },
    replace: true,
    assistantSelector: '.ai-reply'
  }, 5000, null);
  assert.equal(res5.ok, true);
  assert.deepEqual(Array.from(res5.config.selectors, (s) => s.expr), ['.final-msg']);
  assert.equal(res5.config.includeHeadings, true, 'replace preserves existing includeHeadings when omitted');
  assert.equal(res5.config.assistantSelector, '.ai-reply', 'persists optional assistantSelector');

  // Broad assistantSelector is refused
  const resBadAsst = sandbox.__exports.applyTocConfigMutation(res5.configs, {
    operation: 'set-site-options',
    urlPattern: 'https://b.example/*',
    assistantSelector: 'body *'
  }, 6000, null);
  assert.equal(resBadAsst.ok, false);
  assert.equal(resBadAsst.reason, 'invalid-selector');

  // Clearing assistantSelector with null removes the field cleanly
  const resClearAsst = sandbox.__exports.applyTocConfigMutation(res5.configs, {
    operation: 'set-site-options',
    urlPattern: 'https://b.example/*',
    assistantSelector: null
  }, 7000, null);
  assert.equal(resClearAsst.ok, true);
  assert.equal(resClearAsst.config.assistantSelector, undefined);
});

// 9. Floating panel supports custom + merged H1-H6 toggle (hide/show custom-heading)
test('floating panel shows toggle button and filters custom-heading sub-items when promptsOnly is toggled', () => {
  const file = path.join(repoRoot, 'src/ui/floating-panel.ts');
  function makeEl(tagName) {
    const el = {
      tagName: String(tagName).toUpperCase(),
      textContent: '',
      value: '',
      placeholder: '',
      dataset: {},
      attrs: {},
      children: [],
      _parent: null,
      _classes: new Set(),
      _listeners: {},
      hidden: false,
      isConnected: true,
      style: { setProperty() {}, removeProperty() {} }
    };
    Object.defineProperty(el, 'firstChild', { get: () => el.children[0] || null });
    Object.defineProperty(el, 'className', {
      get: () => [...el._classes].join(' '),
      set: (v) => { el._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
    });
    el.classList = {
      add(n) { el._classes.add(n); },
      remove(n) { el._classes.delete(n); },
      contains(n) { return el._classes.has(n); },
      toggle(n, f) { const next = f !== undefined ? !!f : !el._classes.has(n); if (next) el._classes.add(n); else el._classes.delete(n); return next; }
    };
    el.setAttribute = (k, v) => { el.attrs[k] = String(v); };
    el.getAttribute = (k) => (k in el.attrs ? el.attrs[k] : null);
    el.removeAttribute = (k) => { delete el.attrs[k]; };
    el.appendChild = (c) => {
      if (c.tagName === '#FRAGMENT') { for (const g of [...c.children]) el.appendChild(g); c.children.length = 0; return c; }
      c._parent = el; el.children.push(c); return c;
    };
    el.insertBefore = (c, ref) => { c._parent = el; const idx = el.children.indexOf(ref); if (idx >= 0) el.children.splice(idx, 0, c); else el.children.push(c); return c; };
    el.replaceChildren = () => { el.children.forEach((c) => { c._parent = null; }); el.children.length = 0; };
    el.remove = () => { if (el._parent) { const i = el._parent.children.indexOf(el); if (i >= 0) el._parent.children.splice(i, 1); el._parent = null; } el.isConnected = false; };
    el.querySelector = (sel) => {
      const w = sel.replace(/^\./, '');
      const stack = [...el.children];
      while (stack.length) { const n = stack.shift(); if (n._classes && n._classes.has(w)) return n; stack.push(...(n.children || [])); }
      return null;
    };
    el.addEventListener = (t, fn) => { (el._listeners[t] = el._listeners[t] || []).push(fn); };
    el.removeEventListener = () => {};
    el.dispatch = (t, ev = {}) => {
      ev.target = el;
      ev.preventDefault = () => {};
      ev.stopPropagation = () => {};
      for (const fn of [...(el._listeners[t] || [])]) fn(ev);
    };
    return el;
  }

  const mountTarget = makeEl('div');
  const sandbox = {
    console,
    document: {
      createElement: makeEl,
      createElementNS: (_ns, t) => makeEl(t),
      createTextNode: (t) => ({ tagName: '#TEXT', textContent: t, children: [] }),
      createDocumentFragment: () => makeEl('#fragment'),
      documentElement: makeEl('html')
    },
    window: { addEventListener() {}, removeEventListener() {}, innerWidth: 1200 },
    AbortController,
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    EXTENSION_OWNER: 'toc-assistant',
    PANEL_WIDTH_MIN: 220,
    PANEL_WIDTH_MAX: 520,
    NAV_LOCK_MS: 1000,
    msg: (k) => k,
    scrollToElement() {},
    cleanupOwnedElements() {},
    isTocContentIdentical: () => false,
    normalizeSide: (s) => (s === 'left' ? 'left' : 'right'),
    getTocShadowRootSync: () => mountTarget,
    __exports: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(moduleScript(read('src/ui/floating-panel.ts')) + '\n__exports.renderFloatingPanel = renderFloatingPanel;', sandbox, { filename: file });

  const el1 = makeEl('div');
  const el2 = makeEl('h2');
  const items = [
    { id: '0', el: el1, text: 'Picked Prompt', level: 1, source: 'custom' },
    { id: '1', el: el2, text: 'Reply Heading', level: 3, source: 'custom-heading' }
  ];

  let toggled = null;
  const panel = sandbox.__exports.renderFloatingPanel({
    items,
    mountTarget,
    skipAnimation: true,
    promptsOnly: false,
    onTogglePromptsOnly: (next) => { toggled = next; }
  });

  const promptsBtn = mountTarget.querySelector('.toc-prompts-btn');
  assert.ok(promptsBtn, 'toggle button should render for custom + custom-heading outline');
  assert.equal(promptsBtn.hidden, false, 'toggle button should be visible');
  assert.equal(items[0]._node.hidden, false);
  assert.equal(items[1]._node.hidden, false);
  const foldToggle = items[0]._node.querySelector('.toc-item-fold');
  assert.ok(foldToggle, 'picked level-1 item gets fold toggle when sub-headings follow');
  assert.equal(foldToggle.hidden, false, 'fold toggle visible while sub-headings are shown');

  promptsBtn.dispatch('click');
  assert.equal(toggled, true);
  assert.equal(items[0]._node.hidden, false, 'picked custom item remains visible');
  assert.equal(items[1]._node.hidden, true, 'custom-heading sub-item is hidden in custom-only mode');
  assert.equal(foldToggle.hidden, true, 'fold toggle hides when all child sub-headings are filtered out');

  promptsBtn.dispatch('click');
  assert.equal(toggled, false);
  assert.equal(foldToggle.hidden, false, 'fold toggle reappears when sub-headings are shown again');

  panel.remove();
});

// 10. Clicking a list item then refreshing must NOT collapse an expanded hovered peek panel
test('edge-dock keeps peek panel open when focusout fires while pointer is still inside (e.g. TOC rebuild after click)', () => {
  const file = path.join(repoRoot, 'src/ui/edge-dock.ts');
  function makeEl(tagName) {
    const el = {
      tagName: String(tagName).toUpperCase(),
      textContent: '',
      dataset: {},
      attrs: {},
      children: [],
      _parent: null,
      _classes: new Set(),
      _listeners: {},
      hidden: false,
      isConnected: true,
      offsetHeight: 75,
      style: { setProperty() {}, removeProperty() {} }
    };
    Object.defineProperty(el, 'firstChild', { get: () => el.children[0] || null });
    Object.defineProperty(el, 'className', {
      get: () => [...el._classes].join(' '),
      set: (v) => { el._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
    });
    el.classList = {
      add(n) { el._classes.add(n); },
      remove(n) { el._classes.delete(n); },
      contains(n) { return el._classes.has(n); },
      toggle(n, f) { const next = f !== undefined ? !!f : !el._classes.has(n); if (next) el._classes.add(n); else el._classes.delete(n); return next; }
    };
    el.setAttribute = (k, v) => { el.attrs[k] = String(v); };
    el.getAttribute = (k) => (k in el.attrs ? el.attrs[k] : null);
    el.removeAttribute = (k) => { delete el.attrs[k]; };
    el.appendChild = (c) => { c._parent = el; el.children.push(c); return c; };
    el.replaceChildren = (...nodes) => {
      el.children.forEach((c) => { c._parent = null; });
      el.children.length = 0;
      nodes.forEach((n) => el.appendChild(n));
    };
    el.remove = () => { el.isConnected = false; };
    el.contains = (n) => { for (let p = n; p; p = p._parent) if (p === el) return true; return false; };
    el.closest = () => null;
    el.querySelector = () => null;
    el.querySelectorAll = () => [];
    el.getBoundingClientRect = () => ({ top: 100, left: 0, right: 40, bottom: 175, width: 40, height: 75 });
    el.getRootNode = () => shadowRoot;
    el.addEventListener = (t, fn) => { (el._listeners[t] = el._listeners[t] || []).push(fn); };
    el.removeEventListener = () => {};
    el.focus = () => {};
    el.dispatch = (t, ev = {}) => {
      ev.target = ev.target || el;
      ev.preventDefault = () => {};
      ev.stopPropagation = () => {};
      for (const fn of [...(el._listeners[t] || [])]) fn(ev);
    };
    return el;
  }

  const shadowRoot = makeEl('#shadow');
  shadowRoot.activeElement = null;
  const timers = new Map();
  let nextTimerId = 1;

  const sandbox = {
    console,
    document: {
      createElement: makeEl,
      createElementNS: (_ns, t) => makeEl(t),
      documentElement: makeEl('html'),
      addEventListener() {},
      removeEventListener() {}
    },
    window: { innerWidth: 1200, innerHeight: 800, addEventListener() {}, removeEventListener() {} },
    location: { host: 'example.com' },
    AbortController,
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame() {},
    setTimeout(fn, delay) { const id = nextTimerId++; timers.set(id, { fn, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    EXTENSION_OWNER: 'toc-assistant',
    msg: (k) => k,
    getBadgePosByHost: async () => null,
    setBadgePosByHost() {},
    cleanupOwnedElements() {},
    normalizeSide: (s) => (s === 'left' ? 'left' : 'right'),
    createDragController: () => ({ destroy() {} }),
    getTocShadowRootSync: () => shadowRoot,
    __exports: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(moduleScript(read('src/ui/edge-dock.ts')) + '\n__exports.renderEdgeDock = renderEdgeDock;', sandbox, { filename: file });

  const dock = sandbox.__exports.renderEdgeDock({ closeDelayMs: 250 });
  const root = shadowRoot.children[0];
  assert.ok(root);

  // User hovers dock -> enters root + peeks panel
  root.dispatch('pointerenter', { pointerType: 'mouse' });
  dock.peek();
  assert.equal(dock.getMode(), 'peek');

  // TOC refresh detaches the focused item button -> focusout fires with relatedTarget: null
  root.dispatch('focusout', { relatedTarget: null });
  assert.equal(timers.size, 0, 'focusout while pointer is inside root must not schedule collapse');
  assert.equal(dock.getMode(), 'peek');

  // Once pointer genuinely leaves root, collapse schedules and runs normally
  root.dispatch('pointerleave', { relatedTarget: null });
  assert.equal(timers.size, 1, 'leaving root with pointer schedules collapse');
  for (const [id, t] of [...timers]) { timers.delete(id); t.fn(); }
  assert.equal(dock.getMode(), 'collapsed');

  dock.destroy();
});

// 11. Floating panel updateItems() restores focus and scrollTop on full list rebuild
test('floating panel updateItems restores focus and list scrollTop when rebuilding list DOM', () => {
  const file = path.join(repoRoot, 'src/ui/floating-panel.ts');
  let activeElement = null;
  function makeEl(tagName) {
    const el = {
      tagName: String(tagName).toUpperCase(),
      textContent: '',
      value: '',
      placeholder: '',
      dataset: {},
      attrs: {},
      children: [],
      _parent: null,
      _classes: new Set(),
      _listeners: {},
      hidden: false,
      isConnected: true,
      scrollTop: 0,
      style: { setProperty() {}, removeProperty() {} }
    };
    Object.defineProperty(el, 'firstChild', { get: () => el.children[0] || null });
    Object.defineProperty(el, 'className', {
      get: () => [...el._classes].join(' '),
      set: (v) => { el._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
    });
    el.classList = {
      add(n) { el._classes.add(n); },
      remove(n) { el._classes.delete(n); },
      contains(n) { return el._classes.has(n); },
      toggle(n, f) { const next = f !== undefined ? !!f : !el._classes.has(n); if (next) el._classes.add(n); else el._classes.delete(n); return next; }
    };
    el.setAttribute = (k, v) => { el.attrs[k] = String(v); };
    el.getAttribute = (k) => (k in el.attrs ? el.attrs[k] : null);
    el.removeAttribute = (k) => { delete el.attrs[k]; };
    el.appendChild = (c) => {
      if (c.tagName === '#FRAGMENT') { for (const g of [...c.children]) el.appendChild(g); c.children.length = 0; return c; }
      c._parent = el; el.children.push(c); return c;
    };
    el.insertBefore = (c, ref) => { c._parent = el; const idx = el.children.indexOf(ref); if (idx >= 0) el.children.splice(idx, 0, c); else el.children.push(c); return c; };
    el.replaceChildren = () => {
      el.children.forEach((c) => {
        if (c === activeElement) activeElement = null;
        c._parent = null;
      });
      el.children.length = 0;
      el.scrollTop = 0;
    };
    el.remove = () => { el.isConnected = false; };
    el.contains = (n) => { for (let p = n; p; p = p._parent) if (p === el) return true; return false; };
    el.querySelector = (sel) => {
      const w = sel.replace(/^\./, '');
      const stack = [...el.children];
      while (stack.length) { const n = stack.shift(); if (n._classes && n._classes.has(w)) return n; stack.push(...(n.children || [])); }
      return null;
    };
    el.getRootNode = () => rootDoc;
    el.focus = () => { activeElement = el; };
    el.addEventListener = () => {};
    el.removeEventListener = () => {};
    return el;
  }

  const mountTarget = makeEl('div');
  const rootDoc = {
    get activeElement() { return activeElement; },
    createElement: makeEl,
    createElementNS: (_ns, t) => makeEl(t),
    createTextNode: (t) => ({ tagName: '#TEXT', textContent: t, children: [] }),
    createDocumentFragment: () => makeEl('#fragment'),
    documentElement: makeEl('html')
  };
  const sandbox = {
    console,
    document: rootDoc,
    window: { addEventListener() {}, removeEventListener() {}, innerWidth: 1200 },
    AbortController,
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    EXTENSION_OWNER: 'toc-assistant',
    PANEL_WIDTH_MIN: 220,
    PANEL_WIDTH_MAX: 520,
    NAV_LOCK_MS: 1000,
    msg: (k) => k,
    scrollToElement() {},
    cleanupOwnedElements() {},
    isTocContentIdentical: () => false,
    normalizeSide: (s) => (s === 'left' ? 'left' : 'right'),
    getTocShadowRootSync: () => mountTarget,
    __exports: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(moduleScript(read('src/ui/floating-panel.ts')) + '\n__exports.renderFloatingPanel = renderFloatingPanel;', sandbox, { filename: file });

  const h1 = makeEl('h2');
  const h2 = makeEl('h2');
  const h3 = makeEl('h2');
  const initialItems = [
    { id: '0', el: h1, text: 'Alpha', level: 2 },
    { id: '1', el: h2, text: 'Beta', level: 2 }
  ];
  const panel = sandbox.__exports.renderFloatingPanel({
    items: initialItems,
    mountTarget,
    skipAnimation: true
  });
  const listEl = mountTarget.querySelector('.toc-list');
  listEl.scrollTop = 180;
  initialItems[1]._node.focus();
  assert.strictEqual(activeElement, initialItems[1]._node);

  // Non-append rebuild (inserts an item before Beta, forcing clearChildren + re-render)
  const nextItems = [
    { id: '0', el: h3, text: 'Zero', level: 2 },
    { id: '1', el: h1, text: 'Alpha', level: 2 },
    { id: '2', el: h2, text: 'Beta', level: 2 }
  ];
  const updated = panel.updateItems(nextItems, null);
  assert.equal(updated, true);
  assert.equal(listEl.scrollTop, 180, 'scrollTop is preserved across full list rebuild');
  assert.strictEqual(activeElement, nextItems[2]._node, 'focus is restored to the same heading item after rebuild');

  panel.remove();
});
