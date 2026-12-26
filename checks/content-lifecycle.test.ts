import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
  getTocShadowRoot,
  getTocShadowRootSync,
  disposeTocShadowRoot,
  setTocTheme,
  setTocCssText,
  isTocShadowRootTornDown,
} from '../src/ui/shadow-root.js';
import { createOverlayDialog } from '../src/ui/overlay-dialog.js';
import { showToast } from '../src/utils/toast.js';
import { startTocContent } from '../src/content.js';
import { TOC_MESSAGE } from '../src/shared/messages.js';
import { EXTENSION_OWNER } from '../src/utils/constants.js';
import { installDomEnv, installChromeMock, FakeElement } from './test-env.js';

describe('shadow-root, theme resolution, teardown safety & overlay focus trap', () => {
  let env: ReturnType<typeof installDomEnv>;

  beforeEach(() => {
    env = installDomEnv('https://example.com/page');
    installChromeMock();
    setTocCssText(':host { display: block; }');
    disposeTocShadowRoot();
  });

  afterEach(() => {
    disposeTocShadowRoot();
    delete (globalThis as any).window?.__TOC_ASSISTANT_LOADED__;
    delete (globalThis as any).window?.__TOC_ASSISTANT_CLEANUP__;
  });

  test('creates closed shadow host with max z-index and resolves system/explicit/auto themes', async () => {
    env.setDarkScheme(true);
    setTocTheme('system');
    const root = getTocShadowRoot();
    expect(root).not.toBeNull();
    expect(getTocShadowRootSync()).toBe(root);
    expect(isTocShadowRootTornDown()).toBe(false);
    expect(((root as unknown as FakeElement).adoptedStyleSheets.length > 0) || !!(root as unknown as FakeElement).querySelector('style')).toBe(true);

    const host = env.doc.querySelector('.toc-shadow-host') as FakeElement;
    expect(host.style.getPropertyValue('z-index')).toBe('2147483647');
    expect(host.getAttribute('data-toc-theme')).toBe('dark');

    // Live OS theme change updates data-toc-theme automatically
    env.setDarkScheme(false);
    expect(host.getAttribute('data-toc-theme')).toBe('light');

    // Explicit override
    setTocTheme('dark');
    expect(host.getAttribute('data-toc-theme')).toBe('dark');

    // Auto host-page luminance detection
    env.doc.body._computedStyle.backgroundColor = 'rgb(250, 250, 250)';
    setTocTheme('auto');
    expect(host.getAttribute('data-toc-theme')).toBe('light');
  });

  test('late toast and dialog after disposeTocShadowRoot are dropped instead of leaking to page DOM', async () => {
    await getTocShadowRoot();
    disposeTocShadowRoot();
    expect(isTocShadowRootTornDown()).toBe(true);

    showToast('Late error', { type: 'error' });
    expect(env.doc.querySelector('.toc-toast-container')).toBeNull();

    const dlg = createOverlayDialog({ owner: EXTENSION_OWNER, title: 'Late' });
    const btn = env.doc.createElement('button') as unknown as HTMLElement;
    dlg.mount(btn);
    expect(env.doc.querySelector('.toc-overlay')).toBeNull();
  });

  test('createOverlayDialog traps Tab focus inside modal and restores focus on Escape', async () => {
    const root = (await getTocShadowRoot()) as unknown as FakeElement;
    const opener = env.doc.createElement('button');
    root.appendChild(opener);
    opener.focus();

    const dlg = createOverlayDialog({ owner: EXTENSION_OWNER, title: 'Config' });
    const b1 = env.doc.createElement('button');
    const b2 = env.doc.createElement('button');
    dlg.actions.append(b1 as any, b2 as any);
    dlg.mount(b1 as unknown as HTMLElement);
    env.flushRaf();

    expect(root.activeElement).toBe(b1);

    // Shift+Tab from first wraps to last
    (dlg.wrap as unknown as FakeElement).dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true });
    expect(root.activeElement).toBe(b2);

    // Escape closes dialog and restores focus to opener
    (dlg.wrap as unknown as FakeElement).dispatchEvent({ type: 'keydown', key: 'Escape' });
    expect(root.querySelector('.toc-overlay')).toBeNull();
    expect(root.activeElement).toBe(opener);
  });

  test('content script lifecycle: UPDATE_ENABLED(false) during bootstrap prevents zombie mount', async () => {
    const chromeMock = installChromeMock({
      tocSiteEnabledMap: { 'https://example.com': true },
    });
    // Hold ENSURE_ICON in flight so UPDATE_ENABLED(false) arrives mid-bootstrap
    let releaseEnsureIcon!: () => void;
    chromeMock.setRuntimeMessageHandler((m) => {
      if (m.type === TOC_MESSAGE.ENSURE_ICON) {
        return new Promise((resolve) => { releaseEnsureIcon = () => resolve({ ok: true }); });
      }
      return { ok: true };
    });

    startTocContent();
    env.flushRaf(); // enters main() and suspends on ENSURE_ICON
    await Promise.resolve();

    const res = await chromeMock.dispatchRuntimeMessage({ type: TOC_MESSAGE.UPDATE_ENABLED, enabled: false });
    expect(res.ok).toBe(true);

    releaseEnsureIcon();
    await new Promise((r) => setTimeout(r, 20));
    expect(env.doc.querySelector('.toc-shadow-host')).toBeNull();

    (globalThis as any).window.__TOC_ASSISTANT_CLEANUP__?.({ reason: 'test-end' });
  });
});
