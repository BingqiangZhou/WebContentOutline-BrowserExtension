import { createOverlayDialog } from '../ui/overlay-dialog.js';
import { showToast } from '../utils/toast.js';
import { getConfigs } from '../utils/storage.js';
import { findMatchingConfig } from '../utils/dom-utils.js';
import { msg, msgOr, isValidCssSelector, buildSitePattern } from '../utils/core-utils.js';
import { EXTENSION_OWNER } from '../utils/constants.js';
import { TOC_MESSAGE } from '../shared/messages.js';
import type { SiteConfig, NormalizedConfig } from '../shared/primitives.js';

let _onConfigChanged: (() => void) | null = null;

export function setOnConfigChanged(fn: (() => void) | null) {
  _onConfigChanged = typeof fn === 'function' ? fn : null;
}

function notifyConfigChanged() {
  _onConfigChanged?.();
}

async function requestConfigMutation(
  mutation: Record<string, unknown>
): Promise<{ ok: boolean; reason?: string; config?: NormalizedConfig | null }> {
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

function createPillarCard(opts: {
  title: string;
  desc?: string;
  badgeText?: string;
  pickAction?: string;
  clearAction?: string;
  showPick?: boolean;
}) {
  const card = document.createElement('div');
  card.className = 'toc-config-pillar';

  const info = document.createElement('div');
  info.className = 'toc-config-pillar-info';
  const titleEl = document.createElement('div');
  titleEl.className = 'toc-config-pillar-title';
  titleEl.textContent = opts.title;
  const descEl = document.createElement('div');
  descEl.className = 'toc-config-pillar-desc';
  if (opts.desc) descEl.textContent = opts.desc;
  info.append(titleEl, descEl);

  if (opts.badgeText) {
    const badge = document.createElement('span');
    badge.className = 'toc-picker-badge toc-status-pill';
    badge.textContent = opts.badgeText;
    card.append(info, badge);
    return { card, descEl, btnPick: null, btnClear: null };
  }

  const btns = document.createElement('div');
  btns.className = 'toc-config-pillar-actions';
  let btnPick: HTMLButtonElement | null = null;
  if (opts.showPick && opts.pickAction) {
    btnPick = document.createElement('button');
    btnPick.type = 'button';
    btnPick.className = 'toc-btn toc-btn-primary';
    btnPick.dataset.act = opts.pickAction;
    btns.appendChild(btnPick);
  }
  const btnClear = document.createElement('button');
  btnClear.type = 'button';
  btnClear.className = 'toc-btn toc-btn-clear';
  btnClear.dataset.act = opts.clearAction || '';
  btnClear.textContent = msgOr('pickerClearScope', 'Clear');
  btns.appendChild(btnClear);

  card.append(info, btns);
  return { card, descEl, btnPick, btnClear };
}

/**
 * 3-pillar Site Configuration dialog:
 *   1. H1–H6 headings (always on by default)
 *   2. User conversation / custom items (Pick / Re-pick / Clear)
 *   3. Conversation / content area scope (Pick area / Re-pick area / Clear)
 */
export async function siteConfig(
  cfg: SiteConfig,
  opts?: { onPick?: () => void; onPickScope?: () => void; onDirty?: () => void }
) {
  let dlg: ReturnType<typeof createOverlayDialog> | undefined;
  let clearConfirmTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    const configs = await getConfigs();
    const defaultPattern = buildSitePattern();
    const matched = findMatchingConfig(configs, location.href);
    const activePattern = matched?.urlPattern || defaultPattern;
    const curEntry = matched || configs.find((c) => c?.urlPattern === activePattern) || null;
    let list: Array<{ type: string; expr: string }> = Array.isArray(curEntry?.selectors) ? curEntry.selectors : [];
    let currentScope = typeof curEntry?.scopeSelector === 'string' ? curEntry.scopeSelector : cfg.scopeSelector || '';

    dlg = createOverlayDialog({ owner: EXTENSION_OWNER, title: msg('configDialogTitle') });
    const { wrap: box, body, actions, close: origClose } = dlg;
    const close = () => {
      if (clearConfirmTimer) { clearTimeout(clearConfirmTimer); clearConfirmTimer = null; }
      origClose();
    };

    const pillars = document.createElement('div');
    pillars.className = 'toc-config-pillars';

    const headingPillar = createPillarCard({
      title: msgOr('configHeadingsTitle', 'Page headings (H1–H6)'),
      desc: msgOr('configHeadingsHint', 'Always on by default; toggle "Selected only" in the top bar anytime'),
      badgeText: msgOr('configHeadingsDefaultOn', 'On by default'),
    });
    const customPillar = createPillarCard({
      title: msgOr('configCustomItemsTitle', 'User prompts / custom items'),
      pickAction: 'quick-pick',
      clearAction: 'clear-custom',
      showPick: !!opts?.onPick,
    });
    const scopePillar = createPillarCard({
      title: msgOr('configScopeTitle', 'Conversation / content area'),
      pickAction: 'quick-pick-scope',
      clearAction: 'clear-scope',
      showPick: !!opts?.onPickScope,
    });
    pillars.append(headingPillar.card, customPillar.card, scopePillar.card);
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
      customPillar.descEl.textContent = hasCustom
        ? msgOr('configCustomItemsSet', 'Configured for this site')
        : msgOr('configCustomItemsUnset', 'Not set — pick a prompt in AI chat to add as top-level items');
      if (customPillar.btnPick) {
        customPillar.btnPick.textContent = hasCustom
          ? msgOr('pickerRepick', 'Re-pick')
          : msgOr('configPickToSetup', 'Pick element');
      }
      if (customPillar.btnClear) customPillar.btnClear.hidden = !hasCustom;

      scopePillar.descEl.textContent = currentScope
        ? msgOr('configScopeSet', 'Scoped to picked area (excludes sidebar/header headings)')
        : msgOr('configScopeAuto', 'Auto-detected — pick area if unrelated headings appear');
      if (scopePillar.btnPick) {
        scopePillar.btnPick.textContent = currentScope
          ? msgOr('pickerRepickScope', 'Re-pick area')
          : msgOr('pickerPickScope', 'Pick area');
      }
      if (scopePillar.btnClear) scopePillar.btnClear.hidden = !currentScope;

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
          opts?.onDirty?.();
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
          opts?.onDirty?.();
          syncView();
          notifyConfigChanged();
          return;
        }
        if (act === 'clear') {
          if (!clearArmed) {
            clearArmed = true;
            btnClear.textContent = msgOr('buttonConfirmClear', 'Confirm clear?');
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
          opts?.onDirty?.();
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
  cfg: SiteConfig,
  opts?: { scopeSelector?: string | null; onDirty?: () => void }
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
      cfg.selectors = Array.isArray(result.config?.selectors) ? result.config.selectors.slice() : [];
      if (typeof result.config?.scopeSelector === 'string') {
        cfg.scopeSelector = result.config.scopeSelector;
      } else if (scopeExpr === null) {
        cfg.scopeSelector = undefined;
      } else if (typeof scopeExpr === 'string') {
        cfg.scopeSelector = scopeExpr;
      }
      opts?.onDirty?.();
    }
    return !!result.ok;
  } catch (e) {
    console.error(msg('logSaveConfigFailed'), e);
    return false;
  }
}

export async function saveScopeSelector(
  scopeSelector: string | null,
  cfg: SiteConfig,
  opts?: { onDirty?: () => void }
): Promise<boolean> {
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
      opts?.onDirty?.();
    }
    return !!result.ok;
  } catch (e) {
    console.error(msg('logSaveConfigFailed'), e);
    return false;
  }
}

export async function updateConfigFromStorage(cfg: SiteConfig): Promise<void> {
  try {
    const configs = await getConfigs();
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
