import { describe, test, expect, beforeEach } from 'vitest';
import { initOptionsPage } from '../src/options.js';
import { TOC_MESSAGE } from '../src/shared/messages.js';
import { installDomEnv, installChromeMock, FakeElement } from './test-env.js';

function buildOptionsDom(env: ReturnType<typeof installDomEnv>) {
  const ids = [
    ['h1', 'app-title'],
    ['h2', 'howto-heading'],
    ['ol', 'howto-steps'],
    ['h2', 'prefs-heading'],
    ['div', 'prefs-card'],
    ['select', 'pref-theme'],
    ['select', 'pref-side'],
    ['select', 'pref-max-level'],
    ['input', 'pref-default-pinned'],
    ['input', 'pref-prompts-only'],
    ['h2', 'sites-heading'],
    ['ul', 'sites-list'],
    ['p', 'sites-empty'],
    ['h2', 'configs-heading'],
    ['ul', 'configs-list'],
    ['p', 'configs-empty'],
    ['button', 'btn-export'],
    ['button', 'btn-import'],
    ['input', 'import-file'],
  ];
  const section = new FakeElement('section', env.doc);
  for (const [tag, id] of ids) {
    const el = new FakeElement(tag, env.doc);
    el.id = id;
    section.appendChild(el);
  }
  env.doc.body.appendChild(section);
}

describe('options page', () => {
  let env: ReturnType<typeof installDomEnv>;
  let chromeMock: ReturnType<typeof installChromeMock>;

  beforeEach(() => {
    env = installDomEnv('chrome-extension://ext-test-id/options.html');
    buildOptionsDom(env);
    chromeMock = installChromeMock({
      tocPrefs: { theme: 'system', defaultSide: 'left', maxHeadingLevel: 4, defaultPinned: true, promptsOnly: false },
      tocSiteEnabledMap: { 'https://alpha.test': true, 'https://beta.test': false },
      tocConfigs: [
        {
          urlPattern: 'https://alpha.test/*',
          selectors: [{ type: 'css', expr: '.prompt' }],
          scopeSelector: '#chat',
          updatedAt: 1,
        },
      ],
    });
  });

  test('renders preferences, sites, configs, and resolves system dark theme onto documentElement', async () => {
    env.setDarkScheme(true);
    const page = initOptionsPage();
    await page.ready;

    expect(env.doc.documentElement.getAttribute('data-theme')).toBe('dark');
    expect((env.doc.getElementById('pref-side') as FakeElement).value).toBe('left');
    expect((env.doc.getElementById('pref-max-level') as FakeElement).value).toBe('4');
    expect((env.doc.getElementById('pref-default-pinned') as FakeElement).checked).toBe(true);

    const siteRows = (env.doc.getElementById('sites-list') as FakeElement).children;
    expect(siteRows.length).toBe(2);

    const configRows = (env.doc.getElementById('configs-list') as FakeElement).children;
    expect(configRows.length).toBe(1);
    expect(configRows[0].querySelectorAll('.config-badge').length).toBe(2);
    expect(configRows[0].querySelectorAll('.config-selector-row').length).toBe(2);

    page.destroy();
  });

  test('overlapping renders under generation guard never duplicate rows', async () => {
    const page = initOptionsPage();
    await page.ready;

    // Fire two concurrent renders — generation guard ensures only the latest populates DOM
    await Promise.all([page.renderSites(), page.renderSites()]);
    expect((env.doc.getElementById('sites-list') as FakeElement).children.length).toBe(2);

    page.destroy();
  });

  test('persists preference changes and site toggles through background messages', async () => {
    const page = initOptionsPage();
    await page.ready;

    const sideEl = env.doc.getElementById('pref-side') as FakeElement;
    sideEl.value = 'right';
    sideEl.dispatchEvent({ type: 'change' });
    await Promise.resolve();

    expect(chromeMock.runtimeMessages).toContainEqual({
      type: TOC_MESSAGE.MUTATE_PREFS,
      patch: { defaultSide: 'right' },
    });

    const firstSwitch = (env.doc.getElementById('sites-list') as FakeElement).querySelector('input') as FakeElement;
    firstSwitch.checked = false;
    firstSwitch.dispatchEvent({ type: 'change' });
    await Promise.resolve();

    expect(chromeMock.runtimeMessages).toContainEqual({
      type: TOC_MESSAGE.PERSIST_ACTIVE_STATE,
      enabled: false,
      origin: 'https://alpha.test',
    });

    page.destroy();
  });
});
