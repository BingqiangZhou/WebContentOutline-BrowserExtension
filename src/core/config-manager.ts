import { createOverlayDialog } from '../ui/overlay-dialog.js';
import { showToast } from '../utils/toast.js';
import { getConfigs } from '../utils/storage.js';
import { findMatchingConfig } from '../utils/dom-utils.js';
import { msg, isValidCssSelector, buildSitePattern } from '../utils/core-utils.js';
import { EXTENSION_OWNER } from '../utils/constants.js';
import { TOC_MESSAGE } from '../shared/messages.js';

interface StoredConfig {
  urlPattern?: string;
  selectors?: Array<{ type: 'css'; expr: string }>;
  scopeSelector?: string;
}

interface SiteConfigInput {
  urlPattern?: string;
  selectors?: Array<{ type: string; expr: string }>;
  scopeSelector?: string;
  maxHeadingLevel?: number;
  __markConfigDirty?: () => void;
}

function labelOr(key: string, fallback: string, subs?: string | string[]): string {
  const val = msg(key, subs);
  return val && val !== key ? val : fallback;
}

let _onConfigChanged: (() => void) | null = null;

export function setOnConfigChanged(fn: (() => void) | null) {
  _onConfigChanged = typeof fn === 'function' ? fn : null;
}

function notifyConfigChanged() {
  _onConfigChanged?.();
}

async function requestConfigMutation(
  mutation: Record<string, unknown>
): Promise<{ ok: boolean; reason?: string; config?: StoredConfig | null }> {
  try {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
      return { ok: false, reason: 'runtime-unavailable' };
    }
    const response = await chrome.runtime.sendMessage({ type: TOC_MESSAGE.MUTATE_CONFIG, ...mutation });
    return response && typeof response === 'object' ? response : { ok: false, reason: 'empty-response' };
  } catch (e) {
    return { ok: false, reason: String((e as Error).message || e) };
  }
}

function selectorsFromMutationResult(result: { ok: boolean; config?: StoredConfig | null }) {
  return Array.isArray(result?.config?.selectors) ? result.config!.selectors.slice() : [];
}

/**
 * 3-pillar Site Configuration dialog:
 *   1. H1–H6 headings (always on by default)
 *   2. User conversation / custom items (Pick / Re-pick / Clear)
 *   3. Conversation / content area scope (Pick area / Re-pick area / Clear)
 */
export async function siteConfig(
  cfg: SiteConfigInput,
  opts?: { onPick?: () => void; onPickScope?: () => void }
) {
  let dlg: ReturnType<typeof createOverlayDialog> | undefined;
  let clearConfirmTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    const configs = (await getConfigs()) as StoredConfig[];
    const defaultPattern = buildSitePattern();
    const matched = findMatchingConfig(configs, location.href);
    const activePattern = matched?.urlPattern || defaultPattern;
    const curEntry = matched || configs.find((c) => c?.urlPattern === activePattern) || null;
    let list: Array<{ type: string; expr: string }> = Array.isArray(curEntry?.selectors) ? curEntry!.selectors : [];
    let currentScope = typeof curEntry?.scopeSelector === 'string' ? curEntry.scopeSelector : cfg.scopeSelector || '';

    dlg = createOverlayDialog({ owner: EXTENSION_OWNER, title: msg('configDialogTitle') });
    const { wrap: box, body, actions, close: origClose } = dlg;
    const close = () => {
      if (clearConfirmTimer) { clearTimeout(clearConfirmTimer); clearConfirmTimer = null; }
      origClose();
    };

    const pillars = document.createElement('div');
    pillars.className = 'toc-config-pillars';

    // Pillar 1: Default H1–H6 headings
    const headingCard = document.createElement('div');
    headingCard.className = 'toc-config-pillar';
    const headingInfo = document.createElement('div');
    headingInfo.className = 'toc-config-pillar-info';
    const headingTitle = document.createElement('div');
    headingTitle.className = 'toc-config-pillar-title';
    headingTitle.textContent = labelOr('configHeadingsTitle', 'Page headings (H1–H6)');
    const headingDesc = document.createElement('div');
    headingDesc.className = 'toc-config-pillar-desc';
    headingDesc.textContent = labelOr('configHeadingsHint', 'Always on by default; toggle "Selected only" in the top bar anytime');
    headingInfo.append(headingTitle, headingDesc);
    const headingBadge = document.createElement('span');
    headingBadge.className = 'toc-picker-badge toc-status-pill';
    headingBadge.textContent = labelOr('configHeadingsDefaultOn', 'On by default');
    headingCard.append(headingInfo, headingBadge);
    pillars.appendChild(headingCard);

    // Pillar 2: Picked user prompts / custom items
    const customCard = document.createElement('div');
    customCard.className = 'toc-config-pillar';
    const customInfo = document.createElement('div');
    customInfo.className = 'toc-config-pillar-info';
    const customTitle = document.createElement('div');
    customTitle.className = 'toc-config-pillar-title';
    customTitle.textContent = labelOr('configCustomItemsTitle', 'User prompts / custom items');
    const customDesc = document.createElement('div');
    customDesc.className = 'toc-config-pillar-desc';
    customInfo.append(customTitle, customDesc);
    const customBtns = document.createElement('div');
    customBtns.className = 'toc-config-pillar-actions';
    let btnPickCustom: HTMLButtonElement | null = null;
    if (opts?.onPick) {
      btnPickCustom = document.createElement('button');
      btnPickCustom.type = 'button';
      btnPickCustom.className = 'toc-btn toc-btn-primary';
      btnPickCustom.dataset.act = 'quick-pick';
      customBtns.appendChild(btnPickCustom);
    }
    const btnClearCustom = document.createElement('button');
    btnClearCustom.type = 'button';
    btnClearCustom.className = 'toc-btn toc-btn-clear';
    btnClearCustom.dataset.act = 'clear-custom';
    btnClearCustom.textContent = labelOr('pickerClearScope', 'Clear');
    customBtns.appendChild(btnClearCustom);
    customCard.append(customInfo, customBtns);
    pillars.appendChild(customCard);

    // Pillar 3: Conversation / content area scope
    const scopeCard = document.createElement('div');
    scopeCard.className = 'toc-config-pillar';
    const scopeInfo = document.createElement('div');
    scopeInfo.className = 'toc-config-pillar-info';
    const scopeTitle = document.createElement('div');
    scopeTitle.className = 'toc-config-pillar-title';
    scopeTitle.textContent = labelOr('configScopeTitle', 'Conversation / content area');
    const scopeDesc = document.createElement('div');
    scopeDesc.className = 'toc-config-pillar-desc';
    scopeInfo.append(scopeTitle, scopeDesc);
    const scopeBtns = document.createElement('div');
    scopeBtns.className = 'toc-config-pillar-actions';
    let btnPickScope: HTMLButtonElement | null = null;
    if (opts?.onPickScope) {
      btnPickScope = document.createElement('button');
      btnPickScope.type = 'button';
      btnPickScope.className = 'toc-btn toc-btn-primary';
      btnPickScope.dataset.act = 'quick-pick-scope';
      scopeBtns.appendChild(btnPickScope);
    }
    const btnClearScope = document.createElement('button');
    btnClearScope.type = 'button';
    btnClearScope.className = 'toc-btn toc-btn-clear';
    btnClearScope.dataset.act = 'clear-scope';
    btnClearScope.textContent = labelOr('pickerClearScope', 'Clear');
    scopeBtns.appendChild(btnClearScope);
    scopeCard.append(scopeInfo, scopeBtns);
    pillars.appendChild(scopeCard);

    body.appendChild(pillars);

    let clearArmed = false;
    const btnClear = document.createElement('button');
    btnClear.type = 'button';
    btnClear.className = 'toc-btn toc-btn-danger';
    btnClear.dataset.act = 'clear';
    btnClear.textContent = msg('buttonClearConfig');

    const disarmClear = () => {
      clearArmed = false;
      if (clearConfirmTimer) { clearTimeout(clearConfirmTimer); clearConfirmTimer = null; }
      btnClear.textContent = msg('buttonClearConfig');
    };

    const btnClose = document.createElement('button');
    btnClose.type = 'button';
    btnClose.className = 'toc-btn';
    btnClose.dataset.act = 'close';
    btnClose.textContent = msg('buttonClose');

    actions.append(btnClear, btnClose);

    const syncView = () => {
      const hasCustom = list.length > 0;
      if (hasCustom) {
        customDesc.textContent = labelOr('configCustomItemsSet', 'Configured for this site');
        if (btnPickCustom) btnPickCustom.textContent = labelOr('pickerRepick', 'Re-pick');
        btnClearCustom.hidden = false;
      } else {
        customDesc.textContent = labelOr('configCustomItemsUnset', 'Not set — pick a prompt in AI chat to add as top-level items');
        if (btnPickCustom) btnPickCustom.textContent = labelOr('configPickToSetup', 'Pick element');
        btnClearCustom.hidden = true;
      }

      if (currentScope) {
        scopeDesc.textContent = labelOr('configScopeSet', 'Scoped to picked area (excludes sidebar/header headings)');
        if (btnPickScope) btnPickScope.textContent = labelOr('pickerRepickScope', 'Re-pick area');
        btnClearScope.hidden = false;
      } else {
        scopeDesc.textContent = labelOr('configScopeAuto', 'Auto-detected — pick area if unrelated headings appear');
        if (btnPickScope) btnPickScope.textContent = labelOr('pickerPickScope', 'Pick area');
        btnClearScope.hidden = true;
      }

      btnClear.hidden = !hasCustom && !currentScope;
    };

    syncView();

    box.addEventListener('click', async (e) => {
      try {
        if (!e.target || (e.target as Node).nodeType !== Node.ELEMENT_NODE) return;
        const btn = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
        if (!btn) return;
        const act = btn.dataset.act;
        if (act === 'close') { close(); return; }
        if (act === 'quick-pick') { close(); opts?.onPick?.(); return; }
        if (act === 'quick-pick-scope') { close(); opts?.onPickScope?.(); return; }
        if (act === 'clear-custom') {
          const res = await requestConfigMutation({ operation: 'clear-selectors', urlPattern: activePattern });
          if (!res.ok) { showToast(msg('errorOperationFailed'), { type: 'error' }); return; }
          list = [];
          cfg.selectors = [];
          cfg.__markConfigDirty?.();
          syncView();
          notifyConfigChanged();
          return;
        }
        if (act === 'clear-scope') {
          const res = await requestConfigMutation({
            operation: 'set-site-options',
            urlPattern: activePattern,
            scopeSelector: null,
          });
          if (!res.ok) { showToast(msg('errorOperationFailed'), { type: 'error' }); return; }
          currentScope = '';
          cfg.scopeSelector = undefined;
          cfg.__markConfigDirty?.();
          syncView();
          notifyConfigChanged();
          return;
        }
        if (act === 'clear') {
          if (!clearArmed) {
            clearArmed = true;
            btnClear.textContent = labelOr('buttonConfirmClear', 'Confirm clear?');
            clearConfirmTimer = setTimeout(disarmClear, 4000);
            return;
          }
          disarmClear();
          const res = await requestConfigMutation({ operation: 'clear-site', urlPattern: activePattern });
          if (!res.ok) { showToast(msg('errorOperationFailed'), { type: 'error' }); return; }
          list = [];
          currentScope = '';
          cfg.selectors = [];
          cfg.scopeSelector = undefined;
          cfg.__markConfigDirty?.();
          syncView();
          notifyConfigChanged();
          close();
        }
      } catch (e2) {
        console.error(msg('logClearConfigFailed'), e2);
        showToast(msg('errorOperationFailed'), { type: 'error' });
      }
    });

    dlg.mount(btnClose);
  } catch (e) {
    if (clearConfirmTimer) { clearTimeout(clearConfirmTimer); clearConfirmTimer = null; }
    if (dlg?.wrap.isConnected) dlg.wrap.remove();
    console.error(msg('logClearConfigFailed'), e);
    showToast(msg('errorOperationFailed'), { type: 'error' });
  }
}

export async function saveSelector(
  selector: string,
  cfg: SiteConfigInput,
  opts?: { scopeSelector?: string | null }
): Promise<boolean> {
  try {
    if (!cfg) {
      showToast(msg('errorOperationFailed') || 'No config found', { type: 'error' });
      return false;
    }
    const expr = String(selector || '').trim();
    if (!expr || !isValidCssSelector(expr)) {
      showToast(msg('errorInvalidSelector'), { type: 'error' });
      return false;
    }

    let scopeExpr: string | null | undefined;
    if (opts && opts.scopeSelector !== undefined) {
      if (opts.scopeSelector === null || !String(opts.scopeSelector).trim()) {
        scopeExpr = null;
      } else {
        const trimmedScope = String(opts.scopeSelector).trim();
        if (!isValidCssSelector(trimmedScope)) {
          showToast(msg('errorInvalidSelector'), { type: 'error' });
          return false;
        }
        scopeExpr = trimmedScope;
      }
    }

    const payload: Record<string, unknown> = {
      operation: 'add-selector',
      urlPattern: buildSitePattern(),
      selector: { type: 'css', expr },
    };
    if (scopeExpr !== undefined) payload.scopeSelector = scopeExpr;

    const result = await requestConfigMutation(payload);
    if (result.ok) {
      cfg.selectors = selectorsFromMutationResult(result);
      if (typeof result.config?.scopeSelector === 'string') {
        cfg.scopeSelector = result.config.scopeSelector;
      } else if (scopeExpr === null) {
        cfg.scopeSelector = undefined;
      } else if (typeof scopeExpr === 'string') {
        cfg.scopeSelector = scopeExpr;
      }
      cfg.__markConfigDirty?.();
    }
    return !!result.ok;
  } catch (e) {
    console.error(msg('logSaveConfigFailed'), e);
    return false;
  }
}

export async function saveScopeSelector(scopeSelector: string | null, cfg: SiteConfigInput): Promise<boolean> {
  try {
    if (!cfg) {
      showToast(msg('errorOperationFailed') || 'No config found', { type: 'error' });
      return false;
    }
    const trimmed = scopeSelector === null ? '' : String(scopeSelector || '').trim();
    if (trimmed && !isValidCssSelector(trimmed)) {
      showToast(msg('errorInvalidSelector'), { type: 'error' });
      return false;
    }

    const result = await requestConfigMutation({
      operation: 'set-site-options',
      urlPattern: buildSitePattern(),
      scopeSelector: trimmed || null,
    });
    if (result.ok) {
      cfg.scopeSelector = trimmed || undefined;
      cfg.__markConfigDirty?.();
    }
    return !!result.ok;
  } catch (e) {
    console.error(msg('logSaveConfigFailed'), e);
    return false;
  }
}

export async function updateConfigFromStorage(cfg: SiteConfigInput): Promise<void> {
  try {
    const configs = (await getConfigs()) as StoredConfig[];
    const urlPattern = buildSitePattern();
    const latest = findMatchingConfig(configs, location.href) || configs.find((c) => c?.urlPattern === urlPattern) || null;
    if (latest) {
      cfg.selectors = Array.isArray(latest.selectors) ? latest.selectors.slice() : [];
      cfg.scopeSelector =
        typeof latest.scopeSelector === 'string' && latest.scopeSelector.trim()
          ? latest.scopeSelector.trim()
          : undefined;
    } else {
      cfg.selectors = [];
      cfg.scopeSelector = undefined;
    }
  } catch (e) {
    console.warn(msg('logReadConfigFailed'), e);
  }
}
