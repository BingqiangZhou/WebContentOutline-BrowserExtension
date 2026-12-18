// Floating-panel outline search: threshold visibility, live filtering,
// Escape clearing vs collapsing, keyboard navigation skipping hidden items,
// and streaming updates preserving the active query.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import { stripTsSyntax, stripImportsAndExports } from './test-helpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
    _tabIndex: undefined,
    hidden: false,
    isConnected: true,
    focused: false,
    style: { setProperty() {}, removeProperty() {} }
  };
  Object.defineProperty(el, 'className', {
    get() { return [...el._classes].join(' '); },
    set(value) { el._classes = new Set(String(value).split(/\s+/).filter(Boolean)); },
    configurable: true,
    enumerable: true
  });
  el.classList = {
    add(name) { el._classes.add(name); },
    remove(name) { el._classes.delete(name); },
    contains(name) { return el._classes.has(name); },
    toggle(name, force) {
      const next = force !== undefined ? !!force : !el._classes.has(name);
      if (next) el._classes.add(name); else el._classes.delete(name);
      return next;
    }
  };
  Object.defineProperty(el, 'tabIndex', {
    get() { return el._tabIndex; },
    set(v) { el._tabIndex = v; },
    configurable: true,
    enumerable: true
  });
  el.setAttribute = (name, value) => { el.attrs[name] = String(value); };
  el.getAttribute = (name) => (name in el.attrs ? el.attrs[name] : null);
  el.removeAttribute = (name) => { delete el.attrs[name]; };
  el.appendChild = (child) => {
    if (child.tagName === '#FRAGMENT') {
      for (const grand of [...child.children]) el.appendChild(grand);
      child.children.length = 0;
      return child;
    }
    child._parent = el;
    el.children.push(child);
    return child;
  };
  el.replaceChildren = () => { el.children.forEach((c) => { c._parent = null; }); el.children.length = 0; };
  el.remove = () => {
    if (el._parent) {
      const i = el._parent.children.indexOf(el);
      if (i >= 0) el._parent.children.splice(i, 1);
      el._parent = null;
    }
    el.isConnected = false;
  };
  el.contains = (node) => {
    for (let n = node; n; n = n._parent) if (n === el) return true;
    return false;
  };
  el.closest = (selector) => {
    const wanted = selector.replace(/^\./, '');
    for (let n = el; n; n = n._parent) if (n._classes && n._classes.has(wanted)) return n;
    return null;
  };
  el.addEventListener = (type, fn, opts) => {
    const capture = typeof opts === 'boolean' ? opts : !!(opts && opts.capture);
    (el._listeners[type] = el._listeners[type] || []).push({ fn, capture });
  };
  el.removeEventListener = () => {};
  el.dispatch = (type, event = {}) => {
    let stopped = false;
    event.target = el;
    event.preventDefault = event.preventDefault || (() => { event.defaultPrevented = true; });
    event.stopPropagation = () => { stopped = true; };
    const chain = [];
    for (let n = el; n; n = n._parent) chain.push(n);
    // Capture phase: outer → inner
    for (let i = chain.length - 1; i >= 0 && !stopped; i--) {
      for (const entry of [...(chain[i]._listeners[type] || [])]) {
        if (entry.capture) entry.fn(event);
        if (stopped) break;
      }
    }
    // Bubble phase: inner → outer
    for (let i = 0; i < chain.length && !stopped; i++) {
      for (const entry of [...(chain[i]._listeners[type] || [])]) {
        if (!entry.capture) entry.fn(event);
        if (stopped) break;
      }
    }
    return event;
  };
  el.focus = () => { el.focused = true; };
  return el;
}

function findInTree(root, pred) {
  const out = [];
  (function walk(node) {
    if (pred(node)) out.push(node);
    for (const c of node.children || []) walk(c);
  })(root);
  return out;
}

function mountPanel(texts, extraOpts = {}) {
  const file = path.join(repoRoot, 'src/ui/floating-panel.ts');
  const source = stripImportsAndExports(stripTsSyntax(fs.readFileSync(file, 'utf8')));
  const mountTarget = makeEl('div');
  let collapsed = 0;

  const sandbox = {
    console,
    document: {
      createElement: makeEl,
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
    normalizeSide: (s) => s,
    isTocContentIdentical: (a, b) => a.length === b.length && a.every((x, i) => x.text === b[i].text && x.el === b[i].el && x.level === b[i].level),
    cleanupOwnedElements: () => {},
    scrollToElement: () => {},
    getTocShadowRootSync: () => null,
    EXTENSION_OWNER: 'web-toc-assistant',
    NAV_LOCK_MS: 1000,
    __exports: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source + '\n__exports.renderFloatingPanel = renderFloatingPanel;', sandbox, { filename: file });

  const items = texts.map((text, i) => ({ id: 'id-' + i, el: makeEl('h2'), text, level: 2 }));
  const panel = sandbox.__exports.renderFloatingPanel({
    items,
    mountTarget,
    skipAnimation: true,
    onCollapse: () => { collapsed++; },
    ...extraOpts
  });

  const searchWrap = findInTree(mountTarget, (el) => el._classes.has('toc-search-wrap'))[0];
  const searchInput = findInTree(mountTarget, (el) => el._classes.has('toc-search'))[0];
  const noMatch = findInTree(mountTarget, (el) => el._classes.has('toc-empty') && el.attrs.role === 'status')[0];
  const buttons = () => findInTree(mountTarget, (el) => el._classes.has('toc-item'));

  return {
    panel,
    items,
    searchWrap,
    searchInput,
    noMatch,
    buttons,
    visibleTexts: () => buttons().filter((b) => !b.hidden).map((b) => b.textContent),
    collapsedCount: () => collapsed,
    typeQuery: (q) => {
      searchInput.value = q;
      searchInput.dispatch('input');
    }
  };
}

test('filter box hides on short outlines (< 8 items) and shows on longer ones', () => {
  const short = mountPanel(['One', 'Two', 'Three']);
  assert.equal(short.searchWrap.hidden, true);

  const long = mountPanel(['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight']);
  assert.equal(long.searchWrap.hidden, false);
});

test('typing filters items case-insensitively and shows no-match note when empty', () => {
  const env = mountPanel([
    'Intro', 'Auth Setup', 'Database Schema', 'API Design',
    'Caching', 'Auth Tokens', 'Deployment', 'Monitoring'
  ]);
  env.typeQuery('AUTH');
  assert.deepEqual(env.visibleTexts(), ['Auth Setup', 'Auth Tokens']);
  assert.equal(env.noMatch.hidden, true);

  env.typeQuery('nonexistent');
  assert.deepEqual(env.visibleTexts(), []);
  assert.equal(env.noMatch.hidden, false);

  env.typeQuery('');
  assert.equal(env.visibleTexts().length, 8);
  assert.equal(env.noMatch.hidden, true);
});

test('Escape clears a non-empty filter first; a second Escape closes the panel', () => {
  const env = mountPanel(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'B8']);
  env.typeQuery('B8');
  assert.deepEqual(env.visibleTexts(), ['B8']);

  env.searchInput.dispatch('keydown', { key: 'Escape' });
  assert.equal(env.searchInput.value, '');
  assert.equal(env.visibleTexts().length, 8);
  assert.equal(env.collapsedCount(), 0, 'first Escape clears query without closing');

  env.searchInput.dispatch('keydown', { key: 'Escape' });
  assert.equal(env.collapsedCount(), 1, 'second Escape closes the panel');
});

test('arrow navigation skips items hidden by the filter', () => {
  const env = mountPanel([
    'Alpha', 'Beta', 'Alpha Two', 'Gamma',
    'Delta', 'Epsilon', 'Zeta', 'Alpha Three'
  ]);
  env.typeQuery('alpha');
  const btns = env.buttons();
  assert.deepEqual(env.visibleTexts(), ['Alpha', 'Alpha Two', 'Alpha Three']);

  // From index 0 ("Alpha"), ArrowDown jumps directly to index 2 ("Alpha Two"), skipping hidden index 1.
  btns[0].dispatch('keydown', { key: 'ArrowDown' });
  assert.equal(btns[2].focused, true);
  assert.equal(btns[1].focused, false);

  // End jumps to the last visible match (index 7, "Alpha Three").
  btns[2].dispatch('keydown', { key: 'End' });
  assert.equal(btns[7].focused, true);
});

test('streaming append preserves the active filter on newly appended items', () => {
  const env = mountPanel(['Q1: setup', 'Q2: css', 'Q3: tests', 'Q4: build', 'Q5: ci', 'Q6: docs', 'Q7: perf', 'Q8: css bug']);
  env.typeQuery('css');
  assert.deepEqual(env.visibleTexts(), ['Q2: css', 'Q8: css bug']);

  const next = [
    ...env.items,
    { id: 'id-8', el: makeEl('h2'), text: 'Q9: unrelated', level: 2 },
    { id: 'id-9', el: makeEl('h2'), text: 'Q10: css shadow', level: 2 }
  ];
  env.panel.updateItems(next, null);
  assert.deepEqual(env.visibleTexts(), ['Q2: css', 'Q8: css bug', 'Q10: css shadow']);
});

test('focusSearchOnOpen focuses the filter input when visible, or active item when hidden', () => {
  const long = mountPanel(['1', '2', '3', '4', '5', '6', '7', '8'], { focusSearchOnOpen: true });
  assert.equal(long.searchInput.focused, true);

  const short = mountPanel(['1', '2'], { focusSearchOnOpen: true });
  assert.equal(short.searchInput.focused, false);
  assert.equal(short.buttons()[0].focused, true);
});
