import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import vm from 'node:vm';
import { stripTsSyntax } from './test-helpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadSelector() {
  const file = path.join(repoRoot, 'src/core/active-item-tracker.ts');
  assert.equal(fs.existsSync(file), true, 'src/core/active-item-tracker.ts should exist');
  const source = stripTsSyntax(fs.readFileSync(file, 'utf8').replace(/export function /g, 'function '));
  const sandbox = { console, __exports: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    `${source}\n__exports.selectActiveItem = selectActiveItem;`,
    sandbox,
    { filename: file }
  );
  return sandbox.__exports.selectActiveItem;
}

function loadTrackerEnvironment() {
  const file = path.join(repoRoot, 'src/core/active-item-tracker.ts');
  const source = stripTsSyntax(fs.readFileSync(file, 'utf8').replace(/export function /g, 'function '));
  const rafQueue = [];
  const observerInstances = [];
  const docListeners = {};
  const winListeners = {};
  class FakeIntersectionObserver {
    constructor(callback) {
      this.callback = callback;
      observerInstances.push(this);
    }
    disconnect() {}
    observe() {}
    unobserve() {}
  }
  const sandbox = {
    console,
    window: {
      innerHeight: 800,
      addEventListener(type, fn) { (winListeners[type] = winListeners[type] || []).push(fn); },
      removeEventListener(type, fn) { winListeners[type] = (winListeners[type] || []).filter((f) => f !== fn); }
    },
    document: {
      contains() { return true; },
      addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
      removeEventListener(type, fn) { docListeners[type] = (docListeners[type] || []).filter((f) => f !== fn); }
    },
    IntersectionObserver: FakeIntersectionObserver,
    requestAnimationFrame(callback) {
      rafQueue.push(callback);
      return rafQueue.length;
    },
    cancelAnimationFrame() {},
    __exports: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    `${source}\n__exports.createActiveItemTracker = createActiveItemTracker;`,
    sandbox,
    { filename: file }
  );
  return {
    createActiveItemTracker: sandbox.__exports.createActiveItemTracker,
    flushRaf() {
      while (rafQueue.length) rafQueue.shift()();
    },
    fireScroll() {
      for (const fn of [...(docListeners.scroll || [])]) fn();
    },
    observerInstances
  };
}

test('active item selector chooses the topmost visible outline item', () => {
  const selectActiveItem = loadSelector();
  const first = { id: 'first' };
  const second = { id: 'second' };

  const map = new Map();
  map.set(first, 240);
  map.set(second, 90);

  assert.equal(selectActiveItem(map), second);
});

test('active item selector returns null when nothing is visible', () => {
  const selectActiveItem = loadSelector();

  assert.equal(selectActiveItem(new Map()), null);
});

test('active tracker retains the previous item while scrolling between headings', () => {
  const env = loadTrackerEnvironment();
  const element = {};
  const changes = [];
  env.createActiveItemTracker({
    items: [{ id: 'first', el: element }],
    onChange(_item, index) { changes.push(index); }
  });
  env.flushRaf();

  env.observerInstances[0].callback([
    { target: element, isIntersecting: true, boundingClientRect: { top: 80 } }
  ]);
  env.flushRaf();
  env.observerInstances[0].callback([
    { target: element, isIntersecting: false, boundingClientRect: { top: -20 } }
  ]);
  env.flushRaf();

  assert.deepEqual(changes, [-1, 0]);
});

test('toc app owns active tracking and synchronizes the collapsed preview', () => {
  const app = fs.readFileSync(path.join(repoRoot, 'src/core/toc-app.ts'), 'utf8');

  assert.match(app, /createActiveItemTracker/);
  assert.match(app, /items:\s*items/);
  assert.match(app, /dockInstance\.setItems\(items\)/);
  assert.match(app, /dockInstance\.setActiveIndex\(activeIndex\)/);
  assert.match(app, /activeTracker\.setItems\(items\)/);
  assert.match(app, /activeTracker\.destroy\(\)/);
});

test('floating panel consumes shared active state instead of creating its own observer', () => {
  const panel = fs.readFileSync(path.join(repoRoot, 'src/ui/floating-panel.ts'), 'utf8');

  assert.match(panel, /var activeIndex[^=]*= typeof opts\.activeIndex/);
  assert.match(panel, /var onNavigate[\s\S]*?= opts\.onNavigate/);
  assert.match(panel, /setActiveIndex/);
  assert.doesNotMatch(panel, /new IntersectionObserver/);
});

test('setItems migrates visibleTops to fresh item wrappers instead of emitting -1 on subsequent scroll', () => {
  const env = loadTrackerEnvironment();
  const el1 = { isConnected: true };
  const el2 = { isConnected: true };
  const changes = [];
  const tracker = env.createActiveItemTracker({
    items: [{ id: '1', el: el1, text: 'A', level: 2 }, { id: '2', el: el2, text: 'B', level: 2 }],
    onChange(_item, index) { changes.push(index); }
  });
  env.flushRaf();

  // First item enters visibleTops
  env.observerInstances[0].callback([
    { target: el1, isIntersecting: true, boundingClientRect: { top: 40 } }
  ]);
  env.flushRaf();
  assert.equal(changes[changes.length - 1], 0);

  // Rebuild replaces TocItem wrapper objects while keeping the same DOM elements
  tracker.setItems([
    { id: '1', el: el1, text: 'A', level: 2 },
    { id: '2', el: el2, text: 'B', level: 2 }
  ]);

  // el2 enters while el1 leaves — stale el1 wrapper must NOT linger and emit index -1
  env.observerInstances[0].callback([
    { target: el1, isIntersecting: false, boundingClientRect: { top: -100 } },
    { target: el2, isIntersecting: true, boundingClientRect: { top: 60 } }
  ]);
  env.flushRaf();
  assert.equal(changes[changes.length - 1], 1);
  assert.equal(changes.slice(1).includes(-1), false, 'never emits -1 after migrating visibleTops');
  tracker.destroy();
});

test('scroll continuously tracks position up and down and keeps index 0 above first heading', () => {
  const env = loadTrackerEnvironment();
  let top1 = 420;
  let top2 = 900;
  let top3 = 1500;
  const el1 = { isConnected: true, getBoundingClientRect: () => ({ top: top1, width: 200, height: 30 }) };
  const el2 = { isConnected: true, getBoundingClientRect: () => ({ top: top2, width: 200, height: 30 }) };
  const el3 = { isConnected: true, getBoundingClientRect: () => ({ top: top3, width: 200, height: 30 }) };
  const changes = [];
  const tracker = env.createActiveItemTracker({
    items: [
      { id: '1', el: el1, text: 'Intro', level: 1 },
      { id: '2', el: el2, text: 'Middle', level: 2 },
      { id: '3', el: el3, text: 'End', level: 2 }
    ],
    onChange(_item, index) { changes.push(index); }
  });
  env.flushRaf();
  // Even when first heading is below the 35% threshold (top 420 > 280), fallback selects index 0
  assert.equal(changes[changes.length - 1], 0);

  // Scroll down past el2 even while el1 is still in visibleTops
  env.observerInstances[0].callback([
    { target: el1, isIntersecting: true, boundingClientRect: { top: 20 } }
  ]);
  env.flushRaf();
  top1 = -300;
  top2 = 120;
  top3 = 700;
  env.fireScroll();
  env.flushRaf();
  assert.equal(changes[changes.length - 1], 1, 'tracks down to heading 2 despite stale IO map');

  // Scroll down to el3
  top1 = -900;
  top2 = -400;
  top3 = 100;
  env.fireScroll();
  env.flushRaf();
  assert.equal(changes[changes.length - 1], 2);

  // Scroll all the way back above el1 (below threshold) — must stay at index 0, never lost
  top1 = 460;
  top2 = 950;
  top3 = 1550;
  env.fireScroll();
  env.flushRaf();
  assert.equal(changes[changes.length - 1], 0);
  tracker.destroy();
});

test('isPaused defers updates during navLock/rebuild and recompute syncs immediately after unlock', () => {
  const env = loadTrackerEnvironment();
  let top1 = 50;
  let top2 = 500;
  const el1 = { isConnected: true, getBoundingClientRect: () => ({ top: top1, width: 200, height: 30 }) };
  const el2 = { isConnected: true, getBoundingClientRect: () => ({ top: top2, width: 200, height: 30 }) };
  let paused = false;
  const changes = [];
  const tracker = env.createActiveItemTracker({
    items: [
      { id: '1', el: el1, text: 'One', level: 2 },
      { id: '2', el: el2, text: 'Two', level: 2 }
    ],
    isPaused: () => paused,
    onChange(_item, index) { changes.push(index); }
  });
  env.flushRaf();
  assert.equal(changes[changes.length - 1], 0);

  // Lock during navigation: scroll moves to el2, tracker must NOT swallow or emit yet
  paused = true;
  top1 = -400;
  top2 = 80;
  env.fireScroll();
  env.flushRaf();
  assert.equal(changes[changes.length - 1], 0, 'paused tracker does not emit');

  // Unlock and recompute: immediately reports index 1
  paused = false;
  tracker.recompute(true);
  assert.equal(changes[changes.length - 1], 1, 'recompute emits index 1 right after unlock');
  tracker.destroy();
});

test('setItems preserves reading position via live rects when virtual scroll replaces DOM nodes', () => {
  const env = loadTrackerEnvironment();
  const oldEl1 = { isConnected: true, getBoundingClientRect: () => ({ top: -200, width: 200, height: 30 }) };
  const oldEl2 = { isConnected: true, getBoundingClientRect: () => ({ top: 100, width: 200, height: 30 }) };
  const changes = [];
  const tracker = env.createActiveItemTracker({
    items: [
      { id: '1', el: oldEl1, text: 'Turn 1', level: 1 },
      { id: '2', el: oldEl2, text: 'Turn 2', level: 1 }
    ],
    onChange(_item, index) { changes.push(index); }
  });
  env.flushRaf();
  assert.equal(changes[changes.length - 1], 1);

  // Virtualized DOM remounts brand new Element nodes
  const newEl1 = { isConnected: true, getBoundingClientRect: () => ({ top: -200, width: 200, height: 30 }) };
  const newEl2 = { isConnected: true, getBoundingClientRect: () => ({ top: 100, width: 200, height: 30 }) };
  tracker.setItems([
    { id: '1', el: newEl1, text: 'Turn 1', level: 1 },
    { id: '2', el: newEl2, text: 'Turn 2', level: 1 }
  ]);
  assert.equal(changes[changes.length - 1], 1, 'resolves live reading position instead of clearing to -1');
  assert.equal(changes.includes(-1), false);
  tracker.destroy();
});
