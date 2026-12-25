import { describe, test, expect, beforeEach, vi } from 'vitest';
import { initOptionsPage } from '../src/options.js';
import { TOC_MESSAGE } from '../src/shared/messages.js';
import { BACKUP_SCHEMA_VERSION, BACKUP_MAX_BYTES } from '../src/utils/constants.js';
import { installDomEnv, installChromeMock, FakeElement } from './test-env.js';

function buildOptionsDom(env: ReturnType<typeof installDomEnv>) {
  const ids: Array<[string, string]> = [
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
      tocBadgePosMap: {
        'alpha.test': { x: 1280, y: 260, anchorX: 'right', pinned: true, listHidden: false },
      },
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
    expect(configRows[0]?.querySelectorAll('.config-badge').length).toBe(2);
    expect(configRows[0]?.querySelectorAll('.config-selector-row').length).toBe(2);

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

  test('backup export includes tocBadgePosMap and version; import validates size, schema version, and structure', async () => {
    const page = initOptionsPage();
    await page.ready;

    // 1. Export captures full backup including tocBadgePosMap
    let exportedBlob: Blob | null = null;
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((b: Blob | MediaSource) => {
      exportedBlob = b as Blob;
      return 'blob:test-export';
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    try {
      (env.doc.getElementById('btn-export') as FakeElement).click();
      await new Promise((r) => setTimeout(r, 15));
      expect(exportedBlob).not.toBeNull();
      const parsed = JSON.parse(await exportedBlob!.text());
      expect(parsed.version).toBe(BACKUP_SCHEMA_VERSION);
      expect(parsed.tocBadgePosMap).toEqual({
        'alpha.test': { x: 1280, y: 260, anchorX: 'right', pinned: true, listHidden: false },
      });
      expect(parsed.tocSiteEnabledMap).toEqual({ 'https://alpha.test': true, 'https://beta.test': false });
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }

    const fileInput = env.doc.getElementById('import-file') as any;
    const importCount = () => chromeMock.runtimeMessages.filter((m) => m.type === TOC_MESSAGE.IMPORT_DATA).length;

    // 2. Oversized file (> 1 MB) is rejected before reading text
    const readTextSpy = vi.fn(async () => '{}');
    fileInput.files = [{ size: BACKUP_MAX_BYTES + 1, text: readTextSpy }];
    fileInput.dispatchEvent({ type: 'change' });
    await new Promise((r) => setTimeout(r, 10));
    expect(readTextSpy).not.toHaveBeenCalled();
    expect(importCount()).toBe(0);

    // 3. Unsupported version, JSON array, and unrecognized object are rejected
    for (const badJson of [
      JSON.stringify({ version: 99, tocPrefs: {} }),
      JSON.stringify([]),
      JSON.stringify({ version: 1, unrelated: true }),
    ]) {
      fileInput.files = [{ size: badJson.length, text: async () => badJson }];
      fileInput.dispatchEvent({ type: 'change' });
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(importCount()).toBe(0);

    // 4. Valid backup JSON sends IMPORT_DATA with tocBadgePosMap
    const validJson = JSON.stringify({
      version: BACKUP_SCHEMA_VERSION,
      tocBadgePosMap: { 'alpha.test': { x: 0, y: 120, anchorX: 'left' } },
    });
    fileInput.files = [{ size: validJson.length, text: async () => validJson }];
    fileInput.dispatchEvent({ type: 'change' });
    await new Promise((r) => setTimeout(r, 15));
    expect(importCount()).toBe(1);
    expect(chromeMock.runtimeMessages.at(-1)).toEqual({
      type: TOC_MESSAGE.IMPORT_DATA,
      data: {
        version: BACKUP_SCHEMA_VERSION,
        tocBadgePosMap: { 'alpha.test': { x: 0, y: 120, anchorX: 'left' } },
      },
    });

    page.destroy();
  });
});
