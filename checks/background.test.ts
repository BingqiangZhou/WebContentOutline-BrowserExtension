import { describe, test, expect, beforeEach } from 'vitest';
import { createBackgroundService } from '../src/background.js';
import { TOC_MESSAGE } from '../src/shared/messages.js';
import { installChromeMock } from './test-env.js';

describe('background service worker', () => {
  let mock: ReturnType<typeof installChromeMock>;
  let bg: ReturnType<typeof createBackgroundService>;

  beforeEach(() => {
    mock = installChromeMock();
    bg = createBackgroundService();
    bg.start();
  });

  test('opt-in per-site default: absent entries are disabled, only explicit true enables', async () => {
    expect(await bg.getEnabledByOrigin('https://example.com')).toBe(false);
    await bg.setEnabledByOrigin('https://example.com', true);
    expect(await bg.getEnabledByOrigin('https://example.com')).toBe(true);
    await bg.setEnabledByOrigin('https://example.com', false);
    expect(await bg.getEnabledByOrigin('https://example.com')).toBe(false);
  });

  test('read cache avoids repeated storage reads and invalidates on storage.onChanged', async () => {
    await bg.getEnabledMap();
    const afterFirst = mock.getStorageGetCount();
    await bg.getEnabledMap();
    expect(mock.getStorageGetCount()).toBe(afterFirst);

    mock.emitStorageChange({
      tocSiteEnabledMap: { newValue: { 'https://cached.test': true } },
    });
    expect(await bg.getEnabledByOrigin('https://cached.test')).toBe(true);
  });

  test('handleActionClick toggles site enabled, injects content script, and broadcasts to same-origin tabs', async () => {
    mock.tabs.push(
      { id: 1, url: 'https://docs.test/a' },
      { id: 2, url: 'https://docs.test/b' },
      { id: 3, url: 'https://other.test/c' }
    );

    await bg.handleActionClick({ id: 1, url: 'https://docs.test/a' } as any);
    expect(await bg.getEnabledByOrigin('https://docs.test')).toBe(true);
    expect(mock.execScriptCalls.map((c) => c.target.tabId).sort()).toEqual([1, 2]);
    expect(mock.tabMessages.some((m) => m.tabId === 1 && m.msg.type === TOC_MESSAGE.UPDATE_ENABLED && m.msg.userAction === true)).toBe(true);
    expect(mock.tabMessages.some((m) => m.tabId === 2 && m.msg.type === TOC_MESSAGE.UPDATE_ENABLED && m.msg.enabled === true)).toBe(true);

    // Clicking again disables the site
    await bg.handleActionClick({ id: 1, url: 'https://docs.test/a' } as any);
    expect(await bg.getEnabledByOrigin('https://docs.test')).toBe(false);
    expect(mock.tabMessages.some((m) => m.tabId === 1 && m.msg.enabled === false)).toBe(true);
  });

  test('handleActionClick flashes "!" badge on unsupported non-HTTP tabs', async () => {
    await bg.handleActionClick({ id: 9, url: 'chrome://extensions' } as any);
    expect(mock.badgeCalls.some((b) => b.tabId === 9 && b.text === '!')).toBe(true);
  });

  test('ensureContentScript deduplicates concurrent injections and skips when ping succeeds', async () => {
    const [r1, r2] = await Promise.all([
      bg.ensureContentScript(10, 'https://a.test/page'),
      bg.ensureContentScript(10, 'https://a.test/page'),
    ]);
    expect(r1).toBe(true);
    expect(r2).toBe(true);
    expect(mock.execScriptCalls.length).toBe(1);

    mock.setTabMessageHandler((_tabId, msg) => (msg.type === TOC_MESSAGE.PING ? { ok: true } : undefined));
    expect(await bg.ensureContentScript(10, 'https://a.test/page')).toBe(true);
    expect(mock.execScriptCalls.length).toBe(1);
  });

  test('handleMessage binds content-script writes to own origin while extension pages may target any site', async () => {
    const contentSender = { id: 'ext-test-id', tab: { id: 1, url: 'https://site-a.test/p' } } as any;
    const optionsSender = { id: 'ext-test-id', tab: { id: 2, url: 'chrome-extension://ext-test-id/options.html' }, url: 'chrome-extension://ext-test-id/options.html' } as any;

    const send = (msg: any, sender: any) =>
      new Promise<any>((resolve) => { bg.handleMessage(msg, sender, resolve); });

    // Content script cannot mutate another site's config
    const badCfg = await send(
      { type: TOC_MESSAGE.MUTATE_CONFIG, operation: 'add-selector', urlPattern: 'https://site-b.test/*', selector: { type: 'css', expr: '.p' } },
      contentSender
    );
    expect(badCfg.ok).toBe(false);
    expect(badCfg.reason).toBe('bad-site');

    // Content script can mutate its own site's config
    const goodCfg = await send(
      { type: TOC_MESSAGE.MUTATE_CONFIG, operation: 'add-selector', urlPattern: 'https://site-a.test/*', selector: { type: 'css', expr: '.p' } },
      contentSender
    );
    expect(goodCfg.ok).toBe(true);

    // Options page can remove any site and import backup data
    const rmRes = await send({ type: TOC_MESSAGE.REMOVE_SITE_ENABLED, origin: 'https://site-a.test' }, optionsSender);
    expect(rmRes.ok).toBe(true);

    const impBlocked = await send({ type: TOC_MESSAGE.IMPORT_DATA, data: {} }, contentSender);
    expect(impBlocked.ok).toBe(false);
    expect(impBlocked.reason).toBe('bad-sender');

    const impOk = await send(
      {
        type: TOC_MESSAGE.IMPORT_DATA,
        data: {
          tocSiteEnabledMap: { 'https://imported.test': true },
          tocPrefs: { theme: 'dark', maxHeadingLevel: 3 },
        },
      },
      optionsSender
    );
    expect(impOk.ok).toBe(true);
    expect(await bg.getEnabledByOrigin('https://imported.test')).toBe(true);

    // Unknown message replies explicitly instead of hanging
    const unknown = await send({ type: 'toc:nonexistent' }, contentSender);
    expect(unknown).toEqual({ ok: false, reason: 'unknown-type' });
  });

  test('IMPORT_DATA sanitizes untrusted backup content before it reaches storage', async () => {
    const optionsSender = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/options.html' } as any;
    const res = await new Promise<any>((resolve) => bg.handleMessage({
      type: TOC_MESSAGE.IMPORT_DATA,
      data: {
        tocSiteEnabledMap: { 'https://a.test/some/path': true, 'not a url': true, 'https://b.test': 'yes' },
        tocConfigs: [
          // all selectors unusable: broad wildcard + non-CSS type; broad scope
          { urlPattern: 'https://a.test/*', selectors: [{ type: 'css', expr: '*' }, { type: 'xpath', expr: '//h1' }], scopeSelector: 'body *' },
          // more selectors than allowed per site; valid scope
          { urlPattern: 'https://c.test/*', selectors: [{ type: 'css', expr: '.p' }, { type: 'css', expr: '.q' }], scopeSelector: 'main' },
          // junk entries
          null, 'x', { selectors: [] },
        ],
        tocPrefs: { theme: 'neon', defaultSide: 'up', maxHeadingLevel: 99, panelWidth: 10, promptsOnly: 'yes' },
      },
    } as any, optionsSender, resolve));
    expect(res.ok).toBe(true);

    expect(mock.store.tocSiteEnabledMap).toEqual({ 'https://a.test': true, 'https://b.test': false });

    const configs: any[] = mock.store.tocConfigs;
    expect(configs).toHaveLength(2);
    const a = configs.find((c) => c.urlPattern === 'https://a.test/*');
    expect(a.selectors).toEqual([]);
    expect(a.scopeSelector).toBeUndefined();
    const c = configs.find((cfg) => cfg.urlPattern === 'https://c.test/*');
    expect(c.selectors).toEqual([{ type: 'css', expr: '.p' }]);
    expect(c.scopeSelector).toBe('main');

    expect(mock.store.tocPrefs).toMatchObject({
      theme: 'system',
      defaultSide: 'right',
      maxHeadingLevel: 6,
      panelWidth: 220,
      promptsOnly: false,
    });
  });

  test('IMPORT_DATA validates backup version and sanitizes tocBadgePosMap', async () => {
    const optionsSender = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/options.html' } as any;
    const send = (data: any) =>
      new Promise<any>((resolve) => bg.handleMessage({ type: TOC_MESSAGE.IMPORT_DATA, data } as any, optionsSender, resolve));

    expect(await send({ version: 2, tocPrefs: { theme: 'dark' } })).toEqual({ ok: false, reason: 'unsupported-version' });
    expect(await send({ version: '1', tocPrefs: { theme: 'dark' } })).toEqual({ ok: false, reason: 'unsupported-version' });

    const okRes = await send({
      version: 1,
      tocBadgePosMap: {
        'docs.example.com': { x: 1200, y: 240, anchorX: 'right', pinned: true, listHidden: false },
        'bad host with spaces': { x: 10, y: 20 },
        'nan.example.com': { x: 'bad', y: 10 },
      },
    });
    expect(okRes.ok).toBe(true);
    expect(mock.store.tocBadgePosMap).toEqual({
      'docs.example.com': { x: 1200, y: 240, anchorX: 'right', pinned: true, listHidden: false },
    });
  });

  test('MUTATE_UI_STATE only accepts the sender host as key; MUTATE_PREFS clamps values', async () => {
    const contentSender = { id: 'ext-test-id', tab: { id: 1, url: 'https://site-a.test/p' } } as any;
    const send = (msg: any, sender: any) => new Promise<any>((resolve) => { bg.handleMessage(msg, sender, resolve); });
    const pos = { x: 10, y: 20, anchorX: 'right' };

    const bad = await send({ type: TOC_MESSAGE.MUTATE_UI_STATE, operation: 'set-badge-position', key: 'evil.test', value: pos }, contentSender);
    expect(bad.ok).toBe(false);
    expect(bad.reason).toBe('bad-site');
    const good = await send({ type: TOC_MESSAGE.MUTATE_UI_STATE, operation: 'set-badge-position', key: 'site-a.test', value: pos }, contentSender);
    expect(good.ok).toBe(true);
    expect(mock.store.tocBadgePosMap['site-a.test']).toMatchObject({ x: 10, y: 20, anchorX: 'right' });

    const prefs = await send({ type: TOC_MESSAGE.MUTATE_PREFS, patch: { panelWidth: 99999, maxHeadingLevel: 0 } }, contentSender);
    expect(prefs.ok).toBe(true);
    expect(prefs.prefs.panelWidth).toBe(520);
    expect(prefs.prefs.maxHeadingLevel).toBe(1);
  });
});
