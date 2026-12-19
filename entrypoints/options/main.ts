// Options page: global management surface for per-site activation and
// selector configs. Every site-level action stays possible on the page itself
// (toolbar icon / dock menu); this page exists so users can review and undo
// those decisions without revisiting each site.
//
// Two other writers change the storage shown here — the toolbar icon (per-site
// activation) and the in-page config dialog (selector configs) — so the page
// follows storage changes, and its own writes go through the background's
// serialized queues instead of writing storage directly.

import './style.css';
import { TOC_MESSAGE, type TocRequest } from '../../src/shared/messages.js';
import { CHATBOT_ADAPTERS } from '../../src/utils/chatbot-adapters.js';

interface StoredConfig {
  urlPattern?: string;
  selectors?: Array<{ type: string; expr: string }>;
  disableChatbot?: boolean;
  includeHeadings?: boolean;
}

interface StoredPrefs {
  theme?: 'system' | 'light' | 'dark' | 'auto';
  defaultSide?: 'left' | 'right';
  maxHeadingLevel?: number;
  panelWidth?: number;
  promptsOnly?: boolean;
  defaultPinned?: boolean;
}

/** What a background handler answers: at least `{ ok }`. */
type BackgroundResult = { ok?: boolean; reason?: string } | undefined;

function msg(key: string, substitutions?: string | string[]): string {
  try {
    return chrome.i18n.getMessage(key, substitutions) || key;
  } catch {
    return key;
  }
}

function applyLocalizedText(id: string, key: string) {
  const el = document.getElementById(id);
  if (el) el.textContent = msg(key);
}

/** The pending dismissal of each status/error note (3 s after its latest message). */
const dismissTimers = new WeakMap<Element, number>();

applyLocalizedText('app-title', 'optionsTitle');
applyLocalizedText('howto-heading', 'optionsHowToHeading');
applyLocalizedText('quick-heading', 'optionsQuickHeading');
applyLocalizedText('quick-description', 'optionsQuickDescription');
applyLocalizedText('prefs-heading', 'optionsPrefsHeading');
applyLocalizedText('pref-theme-label', 'optionsPrefTheme');
applyLocalizedText('pref-theme-system', 'optionsThemeSystem');
applyLocalizedText('pref-theme-light', 'optionsThemeLight');
applyLocalizedText('pref-theme-dark', 'optionsThemeDark');
applyLocalizedText('pref-theme-auto', 'optionsThemeAuto');
applyLocalizedText('pref-side-label', 'optionsPrefDefaultSide');
applyLocalizedText('pref-side-right', 'optionsSideRight');
applyLocalizedText('pref-side-left', 'optionsSideLeft');
applyLocalizedText('pref-max-level-label', 'optionsPrefMaxLevel');
applyLocalizedText('pref-default-pinned-label', 'optionsPrefDefaultPinned');
applyLocalizedText('pref-prompts-only-label', 'optionsPrefPromptsOnly');
applyLocalizedText('sites-heading', 'optionsSitesHeading');
applyLocalizedText('sites-description', 'optionsSitesDescription');
applyLocalizedText('sites-empty', 'optionsNoSites');
applyLocalizedText('configs-heading', 'optionsConfigsHeading');
applyLocalizedText('configs-empty', 'optionsNoConfigs');
applyLocalizedText('btn-add-config', 'buttonAddSelector');
applyLocalizedText('backup-heading', 'optionsBackupHeading');
applyLocalizedText('backup-description', 'optionsBackupDescription');
applyLocalizedText('btn-export', 'optionsExportBtn');
applyLocalizedText('btn-import', 'optionsImportBtn');

const newPatternInput = document.getElementById('new-config-pattern') as HTMLInputElement | null;
if (newPatternInput) newPatternInput.placeholder = msg('optionsPatternPlaceholder');
const newExprInput = document.getElementById('new-config-expr') as HTMLInputElement | null;
if (newExprInput) newExprInput.placeholder = msg('configSelectorPlaceholder');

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
  if (previous !== undefined) window.clearTimeout(previous);
  dismissTimers.set(note, window.setTimeout(() => {
    dismissTimers.delete(note);
    note.remove();
  }, 3000));
}

async function readStorage<T>(key: string, fallback: T): Promise<T> {
  try {
    const res = await chrome.storage.local.get([key]);
    return (res[key] as T) ?? fallback;
  } catch {
    return fallback;
  }
}

function elementById<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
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
    state.focusKey = (active as HTMLElement).dataset.focusKey || null;
  }

  const generation = ++state.generation;
  list.replaceChildren();
  const data = await read();
  if (generation !== state.generation) return;
  fill(data);

  const focusKey = state.focusKey;
  state.focusKey = null;
  if (focusKey) {
    const again = list.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(focusKey)}"]`);
    if (again) again.focus({ preventScroll: true });
  }
}

const sitesListState: ListRenderState = { generation: 0, focusKey: null };
const configsListState: ListRenderState = { generation: 0, focusKey: null };

// --- Global Preferences ---

async function renderPrefs(): Promise<void> {
  const themeEl = elementById<HTMLSelectElement>('pref-theme');
  const sideEl = elementById<HTMLSelectElement>('pref-side');
  const maxLvlEl = elementById<HTMLSelectElement>('pref-max-level');
  const pinnedEl = elementById<HTMLInputElement>('pref-default-pinned');
  const promptsEl = elementById<HTMLInputElement>('pref-prompts-only');
  if (!themeEl && !sideEl && !maxLvlEl && !pinnedEl && !promptsEl) return;

  const prefs = await readStorage<StoredPrefs>('tocPrefs', {});
  if (themeEl) themeEl.value = prefs.theme || 'system';
  if (sideEl) sideEl.value = prefs.defaultSide || 'right';
  if (maxLvlEl) maxLvlEl.value = String(prefs.maxHeadingLevel || 6);
  if (pinnedEl) pinnedEl.checked = !!prefs.defaultPinned;
  if (promptsEl) promptsEl.checked = !!prefs.promptsOnly;
}

async function persistPrefPatch(patch: Record<string, unknown>, sectionParent: Element | null): Promise<void> {
  let ok = false;
  try {
    const res = (await chrome.runtime.sendMessage({
      type: TOC_MESSAGE.MUTATE_PREFS,
      patch
    } satisfies TocRequest)) as BackgroundResult;
    ok = !!res && !!res.ok;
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
  const section = card?.closest('section') ?? null;
  const themeEl = elementById<HTMLSelectElement>('pref-theme');
  const sideEl = elementById<HTMLSelectElement>('pref-side');
  const maxLvlEl = elementById<HTMLSelectElement>('pref-max-level');
  const pinnedEl = elementById<HTMLInputElement>('pref-default-pinned');
  const promptsEl = elementById<HTMLInputElement>('pref-prompts-only');

  themeEl?.addEventListener('change', () => { void persistPrefPatch({ theme: themeEl.value }, section); });
  sideEl?.addEventListener('change', () => { void persistPrefPatch({ defaultSide: sideEl.value }, section); });
  maxLvlEl?.addEventListener('change', () => { void persistPrefPatch({ maxHeadingLevel: parseInt(maxLvlEl.value, 10) }, section); });
  pinnedEl?.addEventListener('change', () => { void persistPrefPatch({ defaultPinned: pinnedEl.checked }, section); });
  promptsEl?.addEventListener('change', () => { void persistPrefPatch({ promptsOnly: promptsEl.checked }, section); });
}

// --- Per-site activation ---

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

        // Opt-in: only an explicit true entry counts as enabled.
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

        input.addEventListener('change', () => {
          void persistSiteEnabled(origin, input.checked);
        });

        switchLabel.append(input, track, stateLabel);

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'remove-site';
        removeBtn.textContent = msg('symbolClose');
        removeBtn.title = msg('optionsRemoveSite');
        removeBtn.setAttribute('aria-label', msg('optionsRemoveSite') + ' ' + origin);
        removeBtn.addEventListener('click', () => {
          void removeSiteEntry(origin);
        });

        controls.append(switchLabel, removeBtn);
        li.append(label, controls);
        listEl.appendChild(li);
      }
    }
  );
}

async function removeSiteEntry(origin: string): Promise<void> {
  let ok = false;
  try {
    const res = (await chrome.runtime.sendMessage({
      type: TOC_MESSAGE.REMOVE_SITE_ENABLED,
      origin
    } satisfies TocRequest)) as BackgroundResult;
    ok = !!res && !!res.ok;
  } catch {
    ok = false;
  }
  if (ok) return;
  showMessage(elementById('sites-list')?.closest('section') ?? null, msg('optionsSaveFailed'));
  await Promise.all([renderSites(), renderQuickList()]);
}

async function sendSiteEnabled(origin: string, enabled: boolean): Promise<boolean> {
  try {
    const res = (await chrome.runtime.sendMessage({
      type: TOC_MESSAGE.PERSIST_ACTIVE_STATE,
      enabled,
      origin
    } satisfies TocRequest)) as BackgroundResult;
    return !!res && !!res.ok;
  } catch {
    return false;
  }
}

async function persistSiteEnabled(origin: string, enabled: boolean): Promise<void> {
  if (await sendSiteEnabled(origin, enabled)) return;
  showMessage(elementById('sites-list')?.closest('section') ?? null, msg('optionsSaveFailed'));
  await Promise.all([renderSites(), renderQuickList()]);
}

// --- Getting started ---

function renderHowTo(): void {
  const listEl = elementById<HTMLOListElement>('howto-steps');
  if (!listEl) return;
  for (const key of ['optionsHowToStep1', 'optionsHowToStep2', 'optionsHowToStep3']) {
    const li = document.createElement('li');
    li.textContent = msg(key);
    listEl.appendChild(li);
  }
}

// --- One-click AI chat sites ---

const quickListState: ListRenderState = { generation: 0, focusKey: null };

function renderQuickList(): Promise<void> {
  const listEl = elementById<HTMLUListElement>('quick-list');
  if (!listEl) return Promise.resolve();

  return renderList(
    quickListState,
    listEl,
    () => readStorage<Record<string, boolean>>('tocSiteEnabledMap', {}),
    (map) => {
      for (const adapter of CHATBOT_ADAPTERS) {
        const origins = adapter.origins || [];
        if (!origins.length) continue;
        const pending = origins.filter((origin) => (map || {})[origin] !== true);

        const li = document.createElement('li');
        const label = document.createElement('span');
        label.className = 'quick-name';
        label.textContent = adapter.name;
        li.appendChild(label);

        if (pending.length === 0) {
          const done = document.createElement('span');
          done.className = 'state-label';
          done.textContent = msg('optionsEnabled');
          li.appendChild(done);
        } else {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'enable';
          button.textContent = msg('optionsQuickEnable');
          button.setAttribute('aria-label', msg('optionsQuickEnable') + ' ' + adapter.name);
          button.dataset.focusKey = adapter.id;
          button.addEventListener('click', () => {
            void enableOrigins(pending);
          });
          li.appendChild(button);
        }
        listEl.appendChild(li);
      }
    }
  );
}

async function enableOrigins(origins: string[]): Promise<void> {
  for (const origin of origins) {
    if (!(await sendSiteEnabled(origin, true))) {
      showMessage(elementById('quick-list')?.closest('section') ?? null, msg('optionsSaveFailed'));
      await Promise.all([renderSites(), renderQuickList()]);
      return;
    }
  }
}

// --- Selector configurations ---

async function mutateConfigFromOptions(payload: Extract<TocRequest, { type: typeof TOC_MESSAGE.MUTATE_CONFIG }>): Promise<boolean> {
  try {
    const res = (await chrome.runtime.sendMessage(payload)) as BackgroundResult;
    return !!res && !!res.ok;
  } catch {
    return false;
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
        const selectors = Array.isArray(cfg.selectors) ? cfg.selectors : [];
        const selectorCount = selectors.length;
        const metaParts: string[] = [];
        metaParts.push(selectorCount ? msg('optionsSelectorsCount', String(selectorCount)) : '—');
        if (cfg.includeHeadings) metaParts.push(msg('optionsIncludeHeadingsBadge'));
        if (cfg.disableChatbot) metaParts.push(msg('optionsChatbotDisabledBadge'));
        meta.textContent = metaParts.join(' · ');
        mainCol.append(pattern, meta);

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'delete';
        del.textContent = msg('buttonClearConfig');
        del.setAttribute('aria-label', msg('optionsDeleteConfig'));
        del.dataset.focusKey = urlPattern;
        del.addEventListener('click', () => {
          void deleteSiteConfig(urlPattern);
        });

        topRow.append(mainCol, del);
        li.appendChild(topRow);

        // Individual selectors list (inspect & remove directly from options page)
        if (selectors.length > 0) {
          const selList = document.createElement('div');
          selList.className = 'config-selector-list';
          for (const sel of selectors) {
            const chip = document.createElement('div');
            chip.className = 'config-selector-row';

            const code = document.createElement('code');
            code.className = 'config-selector-code';
            code.textContent = sel.type + ':' + sel.expr;

            const rmBtn = document.createElement('button');
            rmBtn.type = 'button';
            rmBtn.className = 'remove-site';
            rmBtn.textContent = msg('symbolClose');
            rmBtn.title = msg('buttonDeleteSelector');
            rmBtn.setAttribute('aria-label', msg('buttonDeleteSelector'));
            rmBtn.addEventListener('click', async () => {
              const ok = await mutateConfigFromOptions({
                type: TOC_MESSAGE.MUTATE_CONFIG,
                operation: 'remove-selector',
                urlPattern,
                selector: { type: sel.type, expr: sel.expr }
              });
              if (!ok) {
                showMessage(elementById('configs-list')?.closest('section') ?? null, msg('optionsSaveFailed'));
                await renderConfigs();
              }
            });

            chip.append(code, rmBtn);
            selList.appendChild(chip);
          }
          li.appendChild(selList);
        }

        listEl.appendChild(li);
      }
    }
  );
}

async function deleteSiteConfig(urlPattern: string): Promise<void> {
  const cleared = await mutateConfigFromOptions({
    type: TOC_MESSAGE.MUTATE_CONFIG,
    operation: 'clear-site',
    urlPattern
  });
  if (cleared) return;
  showMessage(elementById('configs-list')?.closest('section') ?? null, msg('optionsSaveFailed'));
  await renderConfigs();
}

function wireAddConfigForm(): void {
  const addBtn = elementById<HTMLButtonElement>('btn-add-config');
  const patternEl = elementById<HTMLInputElement>('new-config-pattern');
  const typeEl = elementById<HTMLSelectElement>('new-config-type');
  const exprEl = elementById<HTMLInputElement>('new-config-expr');
  if (!addBtn || !patternEl || !typeEl || !exprEl) return;

  const submit = async () => {
    const urlPattern = String(patternEl.value || '').trim();
    const selType = typeEl.value === 'xpath' ? 'xpath' : 'css';
    const selExpr = String(exprEl.value || '').trim();
    const section = addBtn.closest('section');
    if (!urlPattern || !/^https?:\/\//i.test(urlPattern) || !selExpr) {
      showMessage(section, msg('errorInvalidSelector'));
      return;
    }
    const ok = await mutateConfigFromOptions({
      type: TOC_MESSAGE.MUTATE_CONFIG,
      operation: 'add-selector',
      urlPattern,
      selector: { type: selType, expr: selExpr }
    });
    if (!ok) {
      showMessage(section, msg('optionsSaveFailed'));
      return;
    }
    exprEl.value = '';
  };

  addBtn.addEventListener('click', () => { void submit(); });
  exprEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); void submit(); }
  });
}

// --- Backup & Restore (JSON) ---

function wireBackupRestore(): void {
  const exportBtn = elementById<HTMLButtonElement>('btn-export');
  const importBtn = elementById<HTMLButtonElement>('btn-import');
  const fileInput = elementById<HTMLInputElement>('import-file');
  if (!exportBtn || !importBtn || !fileInput) return;

  exportBtn.addEventListener('click', async () => {
    try {
      const [tocSiteEnabledMap, tocConfigs, tocPrefs] = await Promise.all([
        readStorage<Record<string, boolean>>('tocSiteEnabledMap', {}),
        readStorage<StoredConfig[]>('tocConfigs', []),
        readStorage<StoredPrefs>('tocPrefs', {})
      ]);
      const payload = {
        version: 1,
        exportedAt: new Date().toISOString(),
        tocSiteEnabledMap,
        tocConfigs,
        tocPrefs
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
      showMessage(exportBtn.closest('section'), msg('optionsSaveFailed'));
    }
  });

  importBtn.addEventListener('click', () => {
    fileInput.value = '';
    fileInput.click();
  });

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    const section = importBtn.closest('section');
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object') {
        showMessage(section, msg('optionsImportInvalid'));
        return;
      }
      const res = (await chrome.runtime.sendMessage({
        type: TOC_MESSAGE.IMPORT_DATA,
        data: parsed as Record<string, unknown>
      } satisfies TocRequest)) as BackgroundResult;
      if (!res || !res.ok) {
        showMessage(section, msg('optionsSaveFailed'));
        return;
      }
      showMessage(section, msg('optionsImportSuccess'), 'info');
      await Promise.all([renderSites(), renderConfigs(), renderQuickList(), renderPrefs()]);
    } catch {
      showMessage(section, msg('optionsImportInvalid'));
    }
  });
}

// --- Wiring ---

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (changes.tocSiteEnabledMap) { void renderSites(); void renderQuickList(); }
  if (changes.tocConfigs) void renderConfigs();
  if (changes.tocPrefs) void renderPrefs();
});

renderHowTo();
wirePrefs();
wireAddConfigForm();
wireBackupRestore();
void Promise.all([renderSites(), renderConfigs(), renderQuickList(), renderPrefs()]);
