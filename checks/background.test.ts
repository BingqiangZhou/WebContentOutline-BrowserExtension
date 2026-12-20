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
});
