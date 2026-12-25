import { TOC_MESSAGE, type TocRequest } from './shared/messages.js';
import { isPlainObject, isSupportedBackupVersion } from './shared/primitives.js';
import { BACKUP_SCHEMA_VERSION, BACKUP_MAX_BYTES } from './utils/constants.js';

interface StoredConfig {
  urlPattern?: string;
  selectors?: Array<{ type: string; expr: string }>;
  scopeSelector?: string;
}

interface StoredPrefs {
  theme?: 'system' | 'light' | 'dark' | 'auto';
  defaultSide?: 'left' | 'right';
  maxHeadingLevel?: number;
  panelWidth?: number;
  promptsOnly?: boolean;
  defaultPinned?: boolean;
}

type BackgroundResult = { ok?: boolean; reason?: string } | undefined;

function msg(key: string, substitutions?: string | string[]): string {
  try {
    return chrome.i18n.getMessage(key, substitutions) || key;
  } catch {
    return key;
  }
}

export function initOptionsPage() {
  const dismissTimers = new WeakMap<Element, number>();
  let systemThemeMql: MediaQueryList | null = null;
  let systemThemeListener: (() => void) | null = null;
  let activeThemePref: StoredPrefs['theme'] = 'system';

  const elementById = <T extends HTMLElement>(id: string): T | null =>
    document.getElementById(id) as T | null;

  const applyLocalizedText = (id: string, key: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = msg(key);
  };

  const labels: Array<[string, string]> = [
    ['app-title', 'optionsTitle'],
    ['howto-heading', 'optionsHowToHeading'],
    ['prefs-heading', 'optionsPrefsHeading'],
    ['pref-theme-label', 'optionsPrefTheme'],
    ['pref-theme-system', 'optionsThemeSystem'],
    ['pref-theme-light', 'optionsThemeLight'],
    ['pref-theme-dark', 'optionsThemeDark'],
    ['pref-theme-auto', 'optionsThemeAuto'],
    ['pref-side-label', 'optionsPrefDefaultSide'],
    ['pref-side-right', 'optionsSideRight'],
    ['pref-side-left', 'optionsSideLeft'],
    ['pref-max-level-label', 'optionsPrefMaxLevel'],
    ['pref-default-pinned-label', 'optionsPrefDefaultPinned'],
    ['pref-prompts-only-label', 'optionsPrefPromptsOnly'],
    ['sites-heading', 'optionsSitesHeading'],
    ['sites-description', 'optionsSitesDescription'],
    ['sites-empty', 'optionsNoSites'],
    ['configs-heading', 'optionsConfigsHeading'],
    ['configs-empty', 'optionsNoConfigs'],
    ['backup-heading', 'optionsBackupHeading'],
    ['backup-description', 'optionsBackupDescription'],
    ['btn-export', 'optionsExportBtn'],
    ['btn-import', 'optionsImportBtn'],
  ];
  for (const [id, key] of labels) applyLocalizedText(id, key);

  function showMessage(parent: Element | null, text: string, kind: 'error' | 'info' = 'error'): void {
    if (!parent) return;
    const cls = kind === 'info' ? 'save-info' : 'save-error';
    let note = parent.querySelector<HTMLParagraphElement>('.' + cls);
    if (!note) {
      note = document.createElement('p');
      note.className = cls;
      parent.appendChild(note);
    }
    note.textContent = text;
    const previous = dismissTimers.get(note);
    if (previous !== undefined) clearTimeout(previous);
    dismissTimers.set(
      note,
      setTimeout(() => {
        dismissTimers.delete(note!);
        note!.remove();
      }, 3000) as unknown as number
    );
  }

  async function readStorage<T>(key: string, fallback: T): Promise<T> {
    try {
      const res = await chrome.storage.local.get([key]);
      return (res[key] as T) ?? fallback;
    } catch {
      return fallback;
    }
  }

  interface ListRenderState {
    generation: number;
    focusKey: string | null;
  }

  async function renderList<T>(
    state: ListRenderState,
    list: HTMLElement,
    read: () => Promise<T>,
    fill: (data: T) => void
  ): Promise<void> {
    const active = document.activeElement;
    if (active && active !== list && list.contains(active)) {
      state.focusKey = (active as HTMLElement).dataset?.focusKey || null;
    }

    const generation = ++state.generation;
    list.replaceChildren();
    const data = await read();
    if (generation !== state.generation) return;
    fill(data);

    const focusKey = state.focusKey;
    state.focusKey = null;
    if (focusKey) {
      const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(focusKey) : focusKey;
      const again = list.querySelector<HTMLElement>(`[data-focus-key="${escaped}"]`);
      again?.focus({ preventScroll: true });
    }
  }

  const sitesListState: ListRenderState = { generation: 0, focusKey: null };
  const configsListState: ListRenderState = { generation: 0, focusKey: null };

  function applyOptionsTheme(theme?: StoredPrefs['theme']): void {
    activeThemePref = theme || 'system';
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    if (!root || typeof root.setAttribute !== 'function') return;
    if (systemThemeMql && systemThemeListener) {
      try { systemThemeMql.removeEventListener('change', systemThemeListener); } catch { /* already detached */ }
      systemThemeMql = null;
      systemThemeListener = null;
    }
    if (activeThemePref === 'light' || activeThemePref === 'dark') {
      root.setAttribute('data-theme', activeThemePref);
      return;
    }
    const mql =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    root.setAttribute('data-theme', mql?.matches ? 'dark' : 'light');
    if (mql && typeof mql.addEventListener === 'function') {
      systemThemeMql = mql;
      systemThemeListener = () => {
        if (activeThemePref === 'system' || activeThemePref === 'auto') {
          root.setAttribute('data-theme', mql.matches ? 'dark' : 'light');
        }
      };
      mql.addEventListener('change', systemThemeListener);
    }
  }

  async function renderPrefs(): Promise<void> {
    const themeEl = elementById<HTMLSelectElement>('pref-theme');
    const sideEl = elementById<HTMLSelectElement>('pref-side');
    const maxLvlEl = elementById<HTMLSelectElement>('pref-max-level');
    const pinnedEl = elementById<HTMLInputElement>('pref-default-pinned');
    const promptsEl = elementById<HTMLInputElement>('pref-prompts-only');

    const prefs = await readStorage<StoredPrefs>('tocPrefs', {});
    applyOptionsTheme(prefs.theme);
    if (!themeEl && !sideEl && !maxLvlEl && !pinnedEl && !promptsEl) return;

    if (themeEl) themeEl.value = prefs.theme || 'system';
    if (sideEl) sideEl.value = prefs.defaultSide || 'right';
    if (maxLvlEl) maxLvlEl.value = String(prefs.maxHeadingLevel || 6);
    if (pinnedEl) pinnedEl.checked = !!prefs.defaultPinned;
    if (promptsEl) promptsEl.checked = !!prefs.promptsOnly;
  }

  async function persistPrefPatch(patch: Record<string, unknown>, sectionParent: Element | null): Promise<void> {
    let ok: boolean;
    try {
      const res = (await chrome.runtime.sendMessage({
        type: TOC_MESSAGE.MUTATE_PREFS,
        patch,
      } satisfies TocRequest)) as BackgroundResult;
      ok = !!(res && res.ok);
    } catch {
      ok = false;
    }
    if (!ok) {
      showMessage(sectionParent, msg('optionsSaveFailed'));
      await renderPrefs();
    }
  }

  function wirePrefs(): void {
    const card = elementById('prefs-card');
    const section = card?.closest?.('section') ?? null;
    const themeEl = elementById<HTMLSelectElement>('pref-theme');
    const sideEl = elementById<HTMLSelectElement>('pref-side');
    const maxLvlEl = elementById<HTMLSelectElement>('pref-max-level');
    const pinnedEl = elementById<HTMLInputElement>('pref-default-pinned');
    const promptsEl = elementById<HTMLInputElement>('pref-prompts-only');

    themeEl?.addEventListener('change', () => {
      const nextTheme = themeEl.value as StoredPrefs['theme'];
      applyOptionsTheme(nextTheme);
      void persistPrefPatch({ theme: nextTheme }, section);
    });
    sideEl?.addEventListener('change', () => { void persistPrefPatch({ defaultSide: sideEl.value }, section); });
    maxLvlEl?.addEventListener('change', () => {
      void persistPrefPatch({ maxHeadingLevel: parseInt(maxLvlEl.value, 10) }, section);
    });
    pinnedEl?.addEventListener('change', () => { void persistPrefPatch({ defaultPinned: pinnedEl.checked }, section); });
    promptsEl?.addEventListener('change', () => { void persistPrefPatch({ promptsOnly: promptsEl.checked }, section); });
  }

  async function sendRequest(payload: TocRequest): Promise<boolean> {
    try {
      const res = (await chrome.runtime.sendMessage(payload)) as BackgroundResult;
      return !!(res && res.ok);
    } catch {
      return false;
    }
  }

  function renderSites(): Promise<void> {
    const listEl = elementById<HTMLUListElement>('sites-list');
    const emptyEl = elementById<HTMLElement>('sites-empty');
    if (!listEl || !emptyEl) return Promise.resolve();

    return renderList(
      sitesListState,
      listEl,
      () => readStorage<Record<string, boolean>>('tocSiteEnabledMap', {}),
      (map) => {
        const origins = Object.keys(map || {}).sort();
        emptyEl.hidden = origins.length > 0;

        for (const origin of origins) {
          const li = document.createElement('li');
          const label = document.createElement('span');
          label.className = 'site-origin';
          label.textContent = origin;

          const controls = document.createElement('div');
          controls.className = 'site-controls';

          const enabled = map[origin] === true;
          const switchLabel = document.createElement('label');
          switchLabel.className = 'switch';

          const input = document.createElement('input');
          input.type = 'checkbox';
          input.checked = enabled;
          input.setAttribute('aria-label', origin);
          input.dataset.focusKey = origin;

          const track = document.createElement('span');
          track.className = 'track';
          track.setAttribute('aria-hidden', 'true');

          const stateLabel = document.createElement('span');
          stateLabel.className = 'state-label';
          stateLabel.textContent = enabled ? msg('optionsEnabled') : msg('optionsDisabled');

          input.addEventListener('change', async () => {
            const ok = await sendRequest({ type: TOC_MESSAGE.PERSIST_ACTIVE_STATE, enabled: input.checked, origin });
            if (!ok) {
              showMessage(listEl.closest?.('section') ?? null, msg('optionsSaveFailed'));
              await renderSites();
            }
          });

          switchLabel.append(input, track, stateLabel);

          const removeBtn = document.createElement('button');
          removeBtn.type = 'button';
          removeBtn.className = 'remove-site';
          removeBtn.textContent = msg('symbolClose');
          removeBtn.title = msg('optionsRemoveSite');
          removeBtn.setAttribute('aria-label', `${msg('optionsRemoveSite')} ${origin}`);
          removeBtn.addEventListener('click', async () => {
            const ok = await sendRequest({ type: TOC_MESSAGE.REMOVE_SITE_ENABLED, origin });
            if (!ok) {
              showMessage(listEl.closest?.('section') ?? null, msg('optionsSaveFailed'));
              await renderSites();
            }
          });

          controls.append(switchLabel, removeBtn);
          li.append(label, controls);
          listEl.appendChild(li);
        }
      }
    );
  }

  function renderHowTo(): void {
    const listEl = elementById<HTMLOListElement>('howto-steps');
    if (!listEl) return;
    listEl.replaceChildren();
    for (const key of ['optionsHowToStep1', 'optionsHowToStep2', 'optionsHowToStep3']) {
      const li = document.createElement('li');
      li.textContent = msg(key);
      listEl.appendChild(li);
    }
  }

  function renderConfigs(): Promise<void> {
    const listEl = elementById<HTMLUListElement>('configs-list');
    const emptyEl = elementById<HTMLElement>('configs-empty');
    if (!listEl || !emptyEl) return Promise.resolve();

    return renderList(
      configsListState,
      listEl,
      () => readStorage<StoredConfig[]>('tocConfigs', []),
      (configs) => {
        const entries = Array.isArray(configs) ? configs.filter((c) => c && c.urlPattern) : [];
        emptyEl.hidden = entries.length > 0;

        for (const cfg of entries) {
          const urlPattern = String(cfg.urlPattern);
          const li = document.createElement('li');
          li.className = 'config-card';

          const topRow = document.createElement('div');
          topRow.className = 'config-card-head';

          const mainCol = document.createElement('div');
          const pattern = document.createElement('span');
          pattern.className = 'config-pattern';
          pattern.textContent = urlPattern;
          const meta = document.createElement('div');
          meta.className = 'config-meta';
          const hasCustom = Array.isArray(cfg.selectors) && cfg.selectors.length > 0;
          const hasScope = !!(cfg.scopeSelector && String(cfg.scopeSelector).trim());
          if (hasCustom) {
            const badge = document.createElement('span');
            badge.className = 'config-badge config-badge-custom';
            badge.textContent = msg('optionsCustomItemsBadge');
            meta.appendChild(badge);
          }
          if (hasScope) {
            const badge = document.createElement('span');
            badge.className = 'config-badge config-badge-scope';
            badge.textContent = msg('optionsScopeBadge');
            meta.appendChild(badge);
          }
          if (!hasCustom && !hasScope) meta.textContent = '—';
          mainCol.append(pattern, meta);

          const del = document.createElement('button');
          del.type = 'button';
          del.className = 'delete';
          del.textContent = msg('buttonClearConfig');
          del.setAttribute('aria-label', msg('optionsDeleteConfig'));
          del.dataset.focusKey = urlPattern;
          del.addEventListener('click', async () => {
            const ok = await sendRequest({ type: TOC_MESSAGE.MUTATE_CONFIG, operation: 'clear-site', urlPattern });
            if (!ok) {
              showMessage(listEl.closest?.('section') ?? null, msg('optionsSaveFailed'));
              await renderConfigs();
            }
          });

          topRow.append(mainCol, del);
          li.appendChild(topRow);

          if (hasCustom && hasScope) {
            const itemList = document.createElement('div');
            itemList.className = 'config-selector-list';

            const makeRow = (labelKey: string, payload: TocRequest) => {
              const row = document.createElement('div');
              row.className = 'config-selector-row';
              const itemLabel = document.createElement('span');
              itemLabel.className = 'config-item-label';
              itemLabel.textContent = msg(labelKey);
              const rmBtn = document.createElement('button');
              rmBtn.type = 'button';
              rmBtn.className = 'remove-site';
              rmBtn.textContent = msg('symbolClose');
              rmBtn.title = msg('pickerClearScope');
              rmBtn.setAttribute('aria-label', msg('pickerClearScope'));
              rmBtn.addEventListener('click', async () => {
                if (!(await sendRequest(payload))) {
                  showMessage(listEl.closest?.('section') ?? null, msg('optionsSaveFailed'));
                  await renderConfigs();
                }
              });
              row.append(itemLabel, rmBtn);
              return row;
            };

            itemList.append(
              makeRow('configCustomItemsTitle', { type: TOC_MESSAGE.MUTATE_CONFIG, operation: 'clear-selectors', urlPattern }),
              makeRow('configScopeTitle', {
                type: TOC_MESSAGE.MUTATE_CONFIG,
                operation: 'set-site-options',
                urlPattern,
                scopeSelector: null,
              })
            );
            li.appendChild(itemList);
          }

          listEl.appendChild(li);
        }
      }
    );
  }

  function wireBackupRestore(): void {
    const exportBtn = elementById<HTMLButtonElement>('btn-export');
    const importBtn = elementById<HTMLButtonElement>('btn-import');
    const fileInput = elementById<HTMLInputElement>('import-file');
    if (!exportBtn || !importBtn || !fileInput) return;

    exportBtn.addEventListener('click', async () => {
      try {
        const [tocSiteEnabledMap, tocConfigs, tocPrefs, tocBadgePosMap] = await Promise.all([
          readStorage<Record<string, boolean>>('tocSiteEnabledMap', {}),
          readStorage<StoredConfig[]>('tocConfigs', []),
          readStorage<StoredPrefs>('tocPrefs', {}),
          readStorage<Record<string, unknown>>('tocBadgePosMap', {}),
        ]);
        const payload = {
          version: BACKUP_SCHEMA_VERSION,
          exportedAt: new Date().toISOString(),
          tocSiteEnabledMap,
          tocConfigs,
          tocPrefs,
          tocBadgePosMap,
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'web-toc-assistant-backup.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch {
        showMessage(exportBtn.closest?.('section') ?? null, msg('optionsSaveFailed'));
      }
    });

    importBtn.addEventListener('click', () => {
      fileInput.value = '';
      fileInput.click();
    });

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      const section = importBtn.closest?.('section') ?? null;
      if (typeof file.size === 'number' && file.size > BACKUP_MAX_BYTES) {
        showMessage(section, msg('optionsImportInvalid'));
        return;
      }
      try {
        const parsed: unknown = JSON.parse(await file.text());
        if (!isPlainObject(parsed) || !isSupportedBackupVersion(parsed.version)) {
          showMessage(section, msg('optionsImportInvalid'));
          return;
        }
        const hasKnownSection =
          'tocSiteEnabledMap' in parsed ||
          'tocConfigs' in parsed ||
          'tocPrefs' in parsed ||
          'tocBadgePosMap' in parsed;
        if (!hasKnownSection) {
          showMessage(section, msg('optionsImportInvalid'));
          return;
        }
        const ok = await sendRequest({
          type: TOC_MESSAGE.IMPORT_DATA,
          data: parsed,
        });
        if (!ok) {
          showMessage(section, msg('optionsSaveFailed'));
          return;
        }
        showMessage(section, msg('optionsImportSuccess'), 'info');
        await Promise.all([renderSites(), renderConfigs(), renderPrefs()]);
      } catch {
        showMessage(section, msg('optionsImportInvalid'));
      }
    });
  }

  const storageListener = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
    if (areaName !== 'local') return;
    if (changes.tocSiteEnabledMap) void renderSites();
    if (changes.tocConfigs) void renderConfigs();
    if (changes.tocPrefs) void renderPrefs();
  };
  chrome.storage.onChanged.addListener(storageListener);

  renderHowTo();
  wirePrefs();
  wireBackupRestore();
  const ready = Promise.all([renderSites(), renderConfigs(), renderPrefs()]);

  return {
    ready,
    renderSites,
    renderConfigs,
    renderPrefs,
    destroy() {
      try { chrome.storage.onChanged.removeListener(storageListener); } catch { /* listener may already be detached */ }
      if (systemThemeMql && systemThemeListener) {
        try { systemThemeMql.removeEventListener('change', systemThemeListener); } catch { /* listener may already be detached */ }
      }
    },
  };
}
