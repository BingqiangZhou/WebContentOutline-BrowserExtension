import { describe, test, expect } from 'vitest';
import {
  serializedWrite,
  isQuotaExceededError,
  touchObjectKey,
  pruneObjectToLimit,
  isPlainObject,
  isHighRiskBroadCssSelector,
  normalizeConfigs,
  normalizePrefs,
  normalizeBadgePosMap,
  isSupportedBackupVersion,
  isSameOriginPattern,
  applyTocConfigMutation,
  validateUiStateMutationSource,
  applyUiStateMutation,
  originFromUrl,
  normalizeSide,
} from '../src/shared/primitives.js';

describe('storage & helper primitives', () => {
  test('serializedWrite queues concurrent writes on the same key and recovers after rejection', async () => {
    const order: string[] = [];
    const p1 = serializedWrite('k', async () => {
      await new Promise((r) => setTimeout(r, 15));
      order.push('first');
      throw new Error('boom');
    });
    const p2 = serializedWrite('k', async () => {
      order.push('second');
      return 42;
    });
    await expect(p1).rejects.toThrow('boom');
    expect(await p2).toBe(42);
    expect(order).toEqual(['first', 'second']);
  });

  test('isQuotaExceededError detects quota error shapes', () => {
    expect(isQuotaExceededError({ name: 'QuotaExceededError' })).toBe(true);
    expect(isQuotaExceededError(new Error('QUOTA_BYTES exceeded'))).toBe(true);
    expect(isQuotaExceededError(new Error('network down'))).toBe(false);
    expect(isQuotaExceededError(null)).toBe(false);
  });

  test('touchObjectKey moves key to tail and pruneObjectToLimit evicts oldest', () => {
    const map: Record<string, unknown> = { a: 1, b: 2, c: 3 };
    touchObjectKey(map, 'a', 10);
    expect(Object.keys(map)).toEqual(['b', 'c', 'a']);
    pruneObjectToLimit(map, 2);
    expect(Object.keys(map)).toEqual(['c', 'a']);
  });

  test('isPlainObject, originFromUrl, normalizeSide', () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject(null)).toBe(false);
    expect(originFromUrl('https://example.com/a/b?x=1')).toBe('https://example.com');
    expect(originFromUrl('not-a-url')).toBe('');
    expect(normalizeSide('left')).toBe('left');
    expect(normalizeSide('anything')).toBe('right');
  });
});

describe('config normalization & mutation (CSS-only 3-pillar schema)', () => {
  test('isHighRiskBroadCssSelector blocks wildcard-all and bare tag-universal selectors while allowing anchored ones', () => {
    expect(isHighRiskBroadCssSelector('*')).toBe(true);
    expect(isHighRiskBroadCssSelector('html *')).toBe(true);
    expect(isHighRiskBroadCssSelector('body *')).toBe(true);
    expect(isHighRiskBroadCssSelector('h2, :root *')).toBe(true);
    expect(isHighRiskBroadCssSelector('div *')).toBe(true);
    expect(isHighRiskBroadCssSelector('div > *')).toBe(true);
    expect(isHighRiskBroadCssSelector('body > div *')).toBe(true);
    expect(isHighRiskBroadCssSelector('* *')).toBe(true);
    expect(isHighRiskBroadCssSelector('h2, section > *')).toBe(true);

    // Anchored by ID, class, or attribute, or regular non-universal selectors remain allowed
    expect(isHighRiskBroadCssSelector('#chat > *')).toBe(false);
    expect(isHighRiskBroadCssSelector('.message-list *')).toBe(false);
    expect(isHighRiskBroadCssSelector('[data-role="user"] *')).toBe(false);
    expect(isHighRiskBroadCssSelector('div.card *')).toBe(false);
    expect(isHighRiskBroadCssSelector('article h2')).toBe(false);
    expect(isHighRiskBroadCssSelector('[data-role="user"]')).toBe(false);
  });

  test('normalizeConfigs strips legacy fields, ignores non-CSS selectors, and caps to 1 selector per site', () => {
    const out = normalizeConfigs([
      {
        urlPattern: 'https://example.com/*',
        selectors: [
          { type: 'xpath', expr: '//h2' },
          { type: 'css', expr: '.user-prompt' },
          { type: 'css', expr: '.second-selector' },
        ],
        scopeSelector: 'main',
        disableChatbot: true,
        includeHeadings: false,
        assistantSelector: '.ai',
        side: 'left',
        collapsedDefault: true,
        updatedAt: 100,
      },
    ]);
    expect(out).toEqual([
      {
        urlPattern: 'https://example.com/*',
        selectors: [{ type: 'css', expr: '.user-prompt' }],
        scopeSelector: 'main',
        updatedAt: 100,
      },
    ]);
  });

  test('applyTocConfigMutation sets single primary CSS selector, updates scope, and clears cleanly', () => {
    const added = applyTocConfigMutation(
      [],
      {
        operation: 'add-selector',
        urlPattern: 'https://chat.example/*',
        selector: { type: 'css', expr: '.prompt' },
        scopeSelector: '#thread',
      },
      10
    );
    expect(added.ok).toBe(true);
    expect(added.config?.selectors).toEqual([{ type: 'css', expr: '.prompt' }]);
    expect(added.config?.scopeSelector).toBe('#thread');

    // Replacing selector updates in place without accumulating multiple selectors
    const replaced = applyTocConfigMutation(
      added.configs,
      {
        operation: 'add-selector',
        urlPattern: 'https://chat.example/*',
        selector: { type: 'css', expr: '.new-prompt' },
      },
      20
    );
    expect(replaced.ok).toBe(true);
    expect(replaced.config?.selectors).toEqual([{ type: 'css', expr: '.new-prompt' }]);
    expect(replaced.config?.scopeSelector).toBe('#thread');

    // Clearing selectors keeps entry while scopeSelector remains
    const clearedSel = applyTocConfigMutation(
      replaced.configs,
      { operation: 'clear-selectors', urlPattern: 'https://chat.example/*' },
      30
    );
    expect(clearedSel.ok).toBe(true);
    expect(clearedSel.config?.selectors).toEqual([]);
    expect(clearedSel.config?.scopeSelector).toBe('#thread');

    // Clearing scope removes the now-empty site entry completely
    const clearedScope = applyTocConfigMutation(
      clearedSel.configs,
      { operation: 'set-site-options', urlPattern: 'https://chat.example/*', scopeSelector: null },
      40
    );
    expect(clearedScope.ok).toBe(true);
    expect(clearedScope.configs).toEqual([]);
  });

  test('applyTocConfigMutation rejects xpath, broad CSS, and unknown operations', () => {
    expect(
      applyTocConfigMutation([], {
        operation: 'add-selector',
        urlPattern: 'https://a.test/*',
        selector: { type: 'xpath', expr: '//h2' },
      }, 1).ok
    ).toBe(false);

    expect(
      applyTocConfigMutation([], {
        operation: 'add-selector',
        urlPattern: 'https://a.test/*',
        selector: { type: 'css', expr: 'body *' },
      }, 1).ok
    ).toBe(false);

    expect(
      applyTocConfigMutation([], {
        operation: 'remove-selector',
        urlPattern: 'https://a.test/*',
      }, 1).ok
    ).toBe(false);
  });
});

describe('prefs & UI state validation', () => {
  test('normalizePrefs clamps bounds and falls back to defaults', () => {
    const prefs = normalizePrefs({
      theme: 'dark',
      defaultSide: 'left',
      maxHeadingLevel: 99,
      panelWidth: 100,
      promptsOnly: true,
      defaultPinned: true,
    });
    expect(prefs).toEqual({
      theme: 'dark',
      defaultSide: 'left',
      maxHeadingLevel: 6,
      panelWidth: 220,
      promptsOnly: true,
      defaultPinned: true,
    });
  });

  test('isSameOriginPattern and validateUiStateMutationSource enforce sender origin binding', () => {
    expect(isSameOriginPattern('https://docs.example.com/guide/*', 'https://docs.example.com/guide/intro')).toBe(true);
    expect(isSameOriginPattern('https://evil.com/*', 'https://docs.example.com/guide/intro')).toBe(false);

    expect(
      validateUiStateMutationSource({ operation: 'set-badge-position', key: 'docs.example.com' }, 'https://docs.example.com/p')
    ).toEqual({ ok: true, reason: null });
    expect(
      validateUiStateMutationSource({ operation: 'set-badge-position', key: 'other.com' }, 'https://docs.example.com/p').ok
    ).toBe(false);
  });

  test('applyUiStateMutation normalizes badge position and enforces key limit', () => {
    const res = applyUiStateMutation(
      { 'a.com': { x: 0, y: 10 }, 'b.com': { x: 0, y: 20 } },
      { operation: 'set-badge-position', key: 'c.com', value: { x: 1200, y: 200, anchorX: 'left', pinned: true, listHidden: true } },
      2
    );
    expect(res.ok).toBe(true);
    expect(Object.keys(res.map)).toEqual(['b.com', 'c.com']);
    expect(res.value).toEqual({ x: 1200, y: 200, anchorX: 'left', pinned: true, listHidden: true });
  });

  test('normalizeBadgePosMap & isSupportedBackupVersion validate backup data', () => {
    expect(isSupportedBackupVersion(undefined)).toBe(true);
    expect(isSupportedBackupVersion(1)).toBe(true);
    expect(isSupportedBackupVersion(2)).toBe(false);
    expect(isSupportedBackupVersion('1')).toBe(false);
    expect(isSupportedBackupVersion(null)).toBe(false);

    const map = normalizeBadgePosMap(
      {
        'a.com': { x: 10, y: 20, anchorX: 'left' },
        'b.com': { x: 30, y: 40, anchorX: 'right', pinned: true },
        'c.com': { x: 50, y: 60 },
        'has space': { x: 1, y: 2 },
        'bad.com': { x: NaN, y: 2 },
      },
      2
    );
    expect(map).toEqual({
      'b.com': { x: 30, y: 40, anchorX: 'right', pinned: true },
      'c.com': { x: 50, y: 60 },
    });
  });
});
