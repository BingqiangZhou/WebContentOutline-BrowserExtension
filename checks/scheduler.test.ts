import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { createNavLock } from '../src/core/nav-lock.js';
import { createDomWatcher } from '../src/core/dom-watcher.js';
import { createUrlMonitor } from '../src/core/url-monitor.js';
import { createRebuildScheduler } from '../src/core/rebuild-scheduler.js';
import { hasChatUiSignals, isStreaming, resetStreamingState } from '../src/utils/chat-signals.js';
import { installDomEnv, FakeElement, FakeTextNode } from './test-env.js';

describe('nav-lock', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('locks, auto-unlocks after duration, and invokes onUnlock once', () => {
    let unlocked = 0;
    const lock = createNavLock({ onUnlock: () => { unlocked++; } });
    expect(lock.isLocked()).toBe(false);
    lock.lock(500);
    expect(lock.isLocked()).toBe(true);
    vi.advanceTimersByTime(500);
    expect(lock.isLocked()).toBe(false);
    expect(unlocked).toBe(1);
    lock.unlock(); // already unlocked -> no extra callback
    expect(unlocked).toBe(1);
    lock.destroy();
  });

  test('unlocks early once capture-phase scroll settles and detaches listener', () => {
    const env = installDomEnv('https://example.com/');
    let unlocked = 0;
    const lock = createNavLock({ onUnlock: () => { unlocked++; } });
    lock.lock(1000);
    env.doc.dispatchEvent({ type: 'scroll' });
    vi.advanceTimersByTime(349);
    expect(lock.isLocked()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(lock.isLocked()).toBe(false);
    expect(unlocked).toBe(1);
    // Further scroll events after unlock do not trigger extra callbacks
    env.doc.dispatchEvent({ type: 'scroll' });
    vi.advanceTimersByTime(500);
    expect(unlocked).toBe(1);
    lock.destroy();
  });
});

describe('dom-watcher', () => {
  let lastCallback: ((records: any[]) => void) | null = null;

  beforeEach(() => {
    installDomEnv('https://example.com/');
    lastCallback = null;
    (globalThis as any).MutationObserver = class {
      constructor(cb: (records: any[]) => void) { lastCallback = cb; }
      observe() {}
      disconnect() {}
      takeRecords() { return []; }
    };
  });

  test('filters non-heading mutations in default mode and switches live via getSelectors()', () => {
    let calls = 0;
    const selectors: Array<{ type: string; expr: string }> = [];
    const watcher = createDomWatcher(() => { calls++; }, { getSelectors: () => selectors });
    expect(watcher.start()).toBe(true);

    const div = new FakeElement('div');
    const h2 = new FakeElement('h2');

    // Non-heading mutation ignored in default heading mode
    lastCallback!([{ type: 'childList', target: div, addedNodes: [div], removedNodes: [] }]);
    expect(calls).toBe(0);

    // Heading mutation triggers
    lastCallback!([{ type: 'childList', target: div, addedNodes: [h2], removedNodes: [] }]);
    expect(calls).toBe(1);

    // Adding a custom selector switches to custom mode live without restart:
    // a mutation that does not touch it is now ignored, one that does triggers.
    selectors.push({ type: 'css', expr: '.prompt' });
    lastCallback!([{ type: 'childList', target: div, addedNodes: [div], removedNodes: [] }]);
    expect(calls).toBe(1);
    const prompt = new FakeElement('div');
    prompt.className = 'prompt';
    lastCallback!([{ type: 'childList', target: div, addedNodes: [prompt], removedNodes: [] }]);
    expect(calls).toBe(2);
    watcher.stop();
  });

  test('custom mode: reacts only to changes touching custom items, headings, or the scope container', () => {
    let calls = 0;
    let scope = '';
    const watcher = createDomWatcher(() => { calls++; }, {
      getSelectors: () => [{ type: 'css', expr: '.prompt' }],
      getScopeSelector: () => scope,
    });
    watcher.start();

    const log = new FakeElement('div'); // wrapper of a conversation
    const prompt = new FakeElement('div'); prompt.className = 'prompt';
    const promptInner = new FakeElement('span');
    prompt.appendChild(promptInner);
    log.appendChild(prompt);
    const answer = new FakeElement('div'); answer.className = 'answer';
    const answerText = new FakeElement('p');
    answer.appendChild(answerText);
    log.appendChild(answer);
    const sidebar = new FakeElement('aside');
    const run = (rec: any) => { lastCallback!([rec]); };

    // Streaming text / attribute churn inside an assistant answer is ignored
    run({ type: 'characterData', target: answerText });
    run({ type: 'attributes', attributeName: 'class', target: answerText });
    run({ type: 'childList', target: answer, addedNodes: [new FakeElement('p')], removedNodes: [] });
    run({ type: 'attributes', attributeName: 'style', target: sidebar });
    expect(calls).toBe(0);

    // A new/removed prompt, a heading appearing inside an answer, or edits inside a prompt count
    const newPrompt = new FakeElement('div'); newPrompt.className = 'prompt';
    run({ type: 'childList', target: log, addedNodes: [newPrompt], removedNodes: [] });
    expect(calls).toBe(1);
    run({ type: 'childList', target: answer, addedNodes: [new FakeElement('h3')], removedNodes: [] });
    expect(calls).toBe(2);
    run({ type: 'attributes', attributeName: 'class', target: promptInner });
    expect(calls).toBe(3);
    run({ type: 'characterData', target: new FakeTextNode('x', promptInner) });
    expect(calls).toBe(4);
    // A wrapper that contains a prompt toggling visibility matters (items may appear/disappear)
    run({ type: 'attributes', attributeName: 'hidden', target: log });
    expect(calls).toBe(5);

    // A scope container appearing is relevant once a scope is configured, and not before
    const scopeEl = new FakeElement('div'); scopeEl.id = 'chat';
    run({ type: 'childList', target: sidebar, addedNodes: [scopeEl], removedNodes: [] });
    expect(calls).toBe(5);
    scope = '#chat';
    run({ type: 'childList', target: sidebar, addedNodes: [scopeEl], removedNodes: [] });
    expect(calls).toBe(6);
    watcher.stop();
  });

  test('fails open when the combined relevance selector cannot be evaluated', () => {
    let calls = 0;
    const watcher = createDomWatcher(() => { calls++; }, { getSelectors: () => [{ type: 'css', expr: '.prompt' }] });
    watcher.start();
    const exploding: any = {
      nodeType: 1,
      closest() { throw new SyntaxError('bad selector'); },
      querySelector() { throw new SyntaxError('bad selector'); },
    };
    lastCallback!([{ type: 'attributes', attributeName: 'class', target: exploding }]);
    expect(calls).toBe(1);
    watcher.stop();
  });

  test('caps per-batch mutation scan at 500 records', () => {
    let calls = 0;
    const watcher = createDomWatcher(() => { calls++; }, { selectors: [] });
    watcher.start();
    const plain = new FakeElement('div');
    const h2 = new FakeElement('h2');
    const batch = Array.from({ length: 505 }, () => ({ type: 'childList', target: plain, addedNodes: [plain], removedNodes: [] }));
    batch[504] = { type: 'childList', target: plain, addedNodes: [h2], removedNodes: [] };
    lastCallback!(batch);
    expect(calls).toBe(0); // 505th record beyond cap
    watcher.stop();
  });
});

describe('url-monitor (Chromium Navigation API + poll fallback)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('detects SPA navigation via navigation.navigatesuccess and debounces 500ms', () => {
    const env = installDomEnv('https://example.com/a');
    const listeners = new Set<() => void>();
    (globalThis as any).navigation = {
      addEventListener: (_t: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_t: string, fn: () => void) => listeners.delete(fn),
    };

    const changes: boolean[] = [];
    const monitor = createUrlMonitor();
    monitor.start((imm) => changes.push(imm));
    expect(listeners.size).toBe(1);

    env.loc.href = 'https://example.com/b';
    listeners.forEach((fn) => fn());
    vi.advanceTimersByTime(499);
    expect(changes).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(changes).toEqual([false]);

    monitor.stop();
    expect(listeners.size).toBe(0);
    delete (globalThis as any).navigation;
  });

  test('polling fallback detects URL change without Navigation API', () => {
    const env = installDomEnv('https://example.com/x');
    delete (globalThis as any).navigation;
    const changes: boolean[] = [];
    const monitor = createUrlMonitor();
    monitor.start((imm) => changes.push(imm));

    env.loc.href = 'https://example.com/y';
    vi.advanceTimersByTime(3000);
    vi.advanceTimersByTime(500);
    expect(changes).toEqual([false]);
    monitor.stop();
  });
});

describe('rebuild-scheduler & chat-signals', () => {
  let fireMutation: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    const env = installDomEnv('https://chat.test/c/1');
    resetStreamingState();
    (globalThis as any).MutationObserver = class {
      constructor(cb: (records: any[]) => void) {
        const div = new FakeElement('div', env.doc);
        const h2 = new FakeElement('h2', env.doc);
        fireMutation = () => cb([{ type: 'childList', target: div, addedNodes: [h2], removedNodes: [] }]);
      }
      observe() {}
      disconnect() {}
      takeRecords() { return []; }
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as any).navigation;
  });

  test('fires within MAX_REBUILD_WAIT_MS (3s) under continuous mutation storms', async () => {
    let rebuilds = 0;
    const scheduler = createRebuildScheduler(async () => { rebuilds++; return 'ok'; });
    scheduler.start({ selectors: [] });

    for (let i = 0; i < 15; i++) {
      fireMutation();
      vi.advanceTimersByTime(250);
    }
    await Promise.resolve();
    expect(rebuilds).toBeGreaterThanOrEqual(1);
    scheduler.disconnect();
  });

  test('parks request during external rebuild and dispatches after notifySettled(true)', async () => {
    let externalBusy = true;
    let rebuilds = 0;
    const scheduler = createRebuildScheduler(
      async () => { rebuilds++; return 'ok'; },
      { isRebuildInFlight: () => externalBusy }
    );
    scheduler.start({ selectors: [] });

    scheduler.setPendingRebuild(true);
    expect(rebuilds).toBe(0);

    externalBusy = false;
    scheduler.notifySettled(true);
    await Promise.resolve();
    expect(rebuilds).toBe(1);
    scheduler.disconnect();
  });

  test('circuit breaker trips after 5 consecutive failures and recovers via 30s probe', async () => {
    let attempts = 0;
    let fail = true;
    const scheduler = createRebuildScheduler(async () => {
      attempts++;
      return fail ? 'fail' : 'ok';
    });
    scheduler.start({ selectors: [] });

    for (let i = 0; i < 5; i++) {
      fireMutation();
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(attempts).toBe(5);

    // Tripped: mutations during 30s window are suppressed
    fireMutation();
    await vi.advanceTimersByTimeAsync(1000);
    expect(attempts).toBe(5);

    // 30s probe runs and resets breaker on success
    fail = false;
    await vi.advanceTimersByTimeAsync(30000);
    expect(attempts).toBe(6);
    scheduler.disconnect();
  });

  test('chat-signals detects composer+send UI and active streaming stop button', () => {
    const env = installDomEnv('https://chat.test/');
    expect(hasChatUiSignals()).toBe(false);

    const ta = new FakeElement('textarea', env.doc);
    const send = new FakeElement('button', env.doc);
    send.setAttribute('aria-label', 'Send message');
    env.doc.body.append(ta, send);
    expect(hasChatUiSignals()).toBe(true);

    const stop = new FakeElement('button', env.doc);
    stop.setAttribute('aria-label', 'Stop generating');
    env.doc.body.appendChild(stop);
    resetStreamingState();
    expect(isStreaming({ hasCustomChat: true })).toBe(true);
  });
});
