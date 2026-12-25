import { describe, test, expect, beforeEach } from 'vitest';
import {
  saveSelector,
  saveScopeSelector,
  updateConfigFromStorage,
  siteConfig,
  setOnConfigChanged,
} from '../src/core/config-manager.js';
import type { SiteConfig } from '../src/shared/primitives.js';
import { TOC_MESSAGE } from '../src/shared/messages.js';
import { disposeTocShadowRoot, getTocShadowRoot } from '../src/ui/shadow-root.js';
import { installDomEnv, installChromeMock, FakeElement } from './test-env.js';

describe('config-manager (pure SiteConfig + explicit onDirty callback)', () => {
  let chromeMock: ReturnType<typeof installChromeMock>;

  beforeEach(async () => {
    installDomEnv('https://chat.example.com/c/123');
    chromeMock = installChromeMock();
    (globalThis as any).fetch = async () => ({ text: async () => '' });
    disposeTocShadowRoot();
    setOnConfigChanged(null);
  });

  test('saveSelector and saveScopeSelector update persisted SiteConfig fields only and call onDirty', async () => {
    const cfg: SiteConfig = { urlPattern: 'https://chat.example.com/*', selectors: [] };
    let dirtyCalls = 0;

    chromeMock.setRuntimeMessageHandler((m) => {
      if (m.type === TOC_MESSAGE.MUTATE_CONFIG && m.operation === 'add-selector') {
        return {
          ok: true,
          config: {
            urlPattern: m.urlPattern,
            selectors: [m.selector],
            scopeSelector: m.scopeSelector || undefined,
          },
        };
      }
      if (m.type === TOC_MESSAGE.MUTATE_CONFIG && m.operation === 'set-site-options') {
        return { ok: true };
      }
      return { ok: false };
    });

    const saved = await saveSelector('.user-msg', cfg, {
      scopeSelector: '#thread',
      onDirty: () => { dirtyCalls++; },
    });
    expect(saved).toBe(true);
    expect(dirtyCalls).toBe(1);
    expect(cfg).toEqual({
      urlPattern: 'https://chat.example.com/*',
      selectors: [{ type: 'css', expr: '.user-msg' }],
      scopeSelector: '#thread',
    });
    expect(Object.keys(cfg).sort()).toEqual(['scopeSelector', 'selectors', 'urlPattern']);

    const scopeCleared = await saveScopeSelector(null, cfg, { onDirty: () => { dirtyCalls++; } });
    expect(scopeCleared).toBe(true);
    expect(dirtyCalls).toBe(2);
    expect(cfg.scopeSelector).toBeUndefined();
  });

  test('saveSelector rejects invalid/broad CSS without calling background or onDirty', async () => {
    const cfg: SiteConfig = { urlPattern: 'https://chat.example.com/*', selectors: [] };
    let dirtyCalls = 0;
    const ok = await saveSelector('*', cfg, { onDirty: () => { dirtyCalls++; } });
    expect(ok).toBe(false);
    expect(dirtyCalls).toBe(0);
    expect(chromeMock.runtimeMessages).toHaveLength(0);
  });

  test('updateConfigFromStorage syncs selectors and scopeSelector cleanly', async () => {
    chromeMock.store.tocConfigs = [
      {
        urlPattern: 'https://chat.example.com/*',
        selectors: [{ type: 'css', expr: '.prompt' }],
        scopeSelector: 'main',
        updatedAt: 100,
      },
    ];
    const cfg: SiteConfig = { urlPattern: 'https://chat.example.com/*', selectors: [] };
    await updateConfigFromStorage(cfg);
    expect(cfg.selectors).toEqual([{ type: 'css', expr: '.prompt' }]);
    expect(cfg.scopeSelector).toBe('main');
  });

  test('siteConfig dialog invokes onDirty and onConfigChanged when clearing custom items', async () => {
    const root = (await getTocShadowRoot()) as unknown as FakeElement;
    chromeMock.store.tocConfigs = [
      {
        urlPattern: 'https://chat.example.com/*',
        selectors: [{ type: 'css', expr: '.prompt' }],
        scopeSelector: 'main',
        updatedAt: 100,
      },
    ];
    chromeMock.setRuntimeMessageHandler(() => ({ ok: true }));

    const cfg: SiteConfig = {
      urlPattern: 'https://chat.example.com/*',
      selectors: [{ type: 'css', expr: '.prompt' }],
      scopeSelector: 'main',
    };
    let dirtyCalls = 0;
    let changedCalls = 0;
    setOnConfigChanged(() => { changedCalls++; });

    await siteConfig(cfg, { onDirty: () => { dirtyCalls++; } });
    const clearCustomBtn = root.querySelector('[data-act="clear-custom"]') as FakeElement;
    expect(clearCustomBtn).not.toBeNull();
    clearCustomBtn.click();
    await new Promise((r) => setTimeout(r, 10));

    expect(cfg.selectors).toEqual([]);
    expect(dirtyCalls).toBe(1);
    expect(changedCalls).toBe(1);
    disposeTocShadowRoot();
  });
});
