'use strict';

import { createOverlayDialog } from '../ui/overlay-dialog.js';
import {
  showToast,
  getConfigs,
  findMatchingConfig,
  msg,
  validateSelectorExpression,
  buildSitePattern
} from '../utils/toc-utils.js';
import { EXTENSION_OWNER } from '../utils/constants.js';
import { TOC_MESSAGE } from '../shared/messages.js';

interface StoredConfig {
  urlPattern?: string;
  selectors?: Array<{ type: string; expr: string }>;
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
  var val = msg(key, subs);
  return (val && val !== key) ? val : fallback;
}

// Callback set by toc-app.ts via setOnConfigChanged()
var _onConfigChanged: (() => void) | null = null;

export function setOnConfigChanged(fn: (() => void) | null) {
  _onConfigChanged = typeof fn === 'function' ? fn : null;
}

function notifyConfigChanged() {
  if (_onConfigChanged) _onConfigChanged();
}

function requestConfigMutation(mutation: Record<string, unknown>): Promise<{ ok: boolean; reason?: string; config?: StoredConfig | null }> {
  return new Promise(function (resolve) {
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
        resolve({ ok: false, reason: 'runtime-unavailable' });
        return;
      }
      chrome.runtime.sendMessage(Object.assign({ type: TOC_MESSAGE.MUTATE_CONFIG }, mutation), function (response) {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, reason: chrome.runtime.lastError.message || 'runtime-error' });
          return;
        }
        resolve(response && typeof response === 'object' ? response : { ok: false, reason: 'empty-response' });
      });
    } catch (e) {
      resolve({ ok: false, reason: String((e as Error).message || e) });
    }
  });
}

function selectorsFromMutationResult(result: { ok: boolean; reason?: string; config?: StoredConfig | null }) {
  var entry = result && result.config;
  return entry && Array.isArray(entry.selectors) ? entry.selectors.slice() : [];
}

/**
 * Clean 3-pillar Site Configuration dialog (zero raw CSS / no Advanced drawer):
 *   1. H1–H6 headings (always on by default)
 *   2. User conversation / custom items (Pick / Re-pick / Clear)
 *   3. Conversation / content area scope (Pick area / Re-pick area / Clear)
 */
export async function siteConfig(
  cfg: SiteConfigInput,
  opts?: { onPick?: () => void; onPickScope?: () => void }
) {
  var dlg: ReturnType<typeof createOverlayDialog> | undefined;
  var clearConfirmTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    var configs = await getConfigs() as StoredConfig[];
    var defaultPattern = buildSitePattern();
    var matched = findMatchingConfig(configs, location.href) as StoredConfig | null;
    var activePattern = (matched && matched.urlPattern) || defaultPattern;
    var curEntry = matched || configs.find(function (c) { return c && c.urlPattern === activePattern; }) || null;
    var list: Array<{ type: string; expr: string }> = (curEntry && Array.isArray(curEntry.selectors) ? curEntry.selectors : null) || [];
    var currentScope = (curEntry && typeof curEntry.scopeSelector === 'string')
      ? curEntry.scopeSelector
      : (cfg.scopeSelector || '');

    dlg = createOverlayDialog({ owner: EXTENSION_OWNER, title: msg('configDialogTitle') });
    var box = dlg.wrap;
    var body = dlg.body;
    var actions = dlg.actions;
    var origClose = dlg.close;
    var close = function () {
      if (clearConfirmTimer) { clearTimeout(clearConfirmTimer); clearConfirmTimer = null; }
      origClose();
    };

    var pillars = document.createElement('div');
    pillars.className = 'toc-config-pillars';

    // Pillar 1: Default H1–H6 headings
    var headingCard = document.createElement('div');
    headingCard.className = 'toc-config-pillar';
    var headingInfo = document.createElement('div');
    headingInfo.className = 'toc-config-pillar-info';
    var headingTitle = document.createElement('div');
    headingTitle.className = 'toc-config-pillar-title';
    headingTitle.textContent = labelOr('configHeadingsTitle', 'Page headings (H1–H6)');
    var headingDesc = document.createElement('div');
    headingDesc.className = 'toc-config-pillar-desc';
    headingDesc.textContent = labelOr('configHeadingsHint', 'Always on by default; toggle "Selected only" in the top bar anytime');
    headingInfo.appendChild(headingTitle);
    headingInfo.appendChild(headingDesc);
    var headingBadge = document.createElement('span');
    headingBadge.className = 'toc-picker-badge toc-status-pill';
    headingBadge.textContent = labelOr('configHeadingsDefaultOn', 'On by default');
    headingCard.appendChild(headingInfo);
    headingCard.appendChild(headingBadge);
    pillars.appendChild(headingCard);

    // Pillar 2: Picked user prompts / custom items
    var customCard = document.createElement('div');
    customCard.className = 'toc-config-pillar';
    var customInfo = document.createElement('div');
    customInfo.className = 'toc-config-pillar-info';
    var customTitle = document.createElement('div');
    customTitle.className = 'toc-config-pillar-title';
    customTitle.textContent = labelOr('configCustomItemsTitle', 'User prompts / custom items');
    var customDesc = document.createElement('div');
    customDesc.className = 'toc-config-pillar-desc';
    customInfo.appendChild(customTitle);
    customInfo.appendChild(customDesc);
    var customBtns = document.createElement('div');
    customBtns.className = 'toc-config-pillar-actions';
    var btnPickCustom: HTMLButtonElement | null = null;
    if (opts && typeof opts.onPick === 'function') {
      btnPickCustom = document.createElement('button');
      btnPickCustom.type = 'button';
      btnPickCustom.className = 'toc-btn toc-btn-primary';
      btnPickCustom.dataset.act = 'quick-pick';
      customBtns.appendChild(btnPickCustom);
    }
    var btnClearCustom = document.createElement('button');
    btnClearCustom.type = 'button';
    btnClearCustom.className = 'toc-btn toc-btn-clear';
    btnClearCustom.dataset.act = 'clear-custom';
    btnClearCustom.textContent = labelOr('pickerClearScope', 'Clear');
    customBtns.appendChild(btnClearCustom);
    customCard.appendChild(customInfo);
    customCard.appendChild(customBtns);
    pillars.appendChild(customCard);

    // Pillar 3: Conversation / content area scope
    var scopeCard = document.createElement('div');
    scopeCard.className = 'toc-config-pillar';
    var scopeInfo = document.createElement('div');
    scopeInfo.className = 'toc-config-pillar-info';
    var scopeTitle = document.createElement('div');
    scopeTitle.className = 'toc-config-pillar-title';
    scopeTitle.textContent = labelOr('configScopeTitle', 'Conversation / content area');
    var scopeDesc = document.createElement('div');
    scopeDesc.className = 'toc-config-pillar-desc';
    scopeInfo.appendChild(scopeTitle);
    scopeInfo.appendChild(scopeDesc);
    var scopeBtns = document.createElement('div');
    scopeBtns.className = 'toc-config-pillar-actions';
    var btnPickScope: HTMLButtonElement | null = null;
    if (opts && typeof opts.onPickScope === 'function') {
      btnPickScope = document.createElement('button');
      btnPickScope.type = 'button';
      btnPickScope.className = 'toc-btn toc-btn-primary';
      btnPickScope.dataset.act = 'quick-pick-scope';
      scopeBtns.appendChild(btnPickScope);
    }
    var btnClearScope = document.createElement('button');
    btnClearScope.type = 'button';
    btnClearScope.className = 'toc-btn toc-btn-clear';
    btnClearScope.dataset.act = 'clear-scope';
    btnClearScope.textContent = labelOr('pickerClearScope', 'Clear');
    scopeBtns.appendChild(btnClearScope);
    scopeCard.appendChild(scopeInfo);
    scopeCard.appendChild(scopeBtns);
    pillars.appendChild(scopeCard);

    body.appendChild(pillars);

    // Two-step inline clear confirmation
    var clearArmed = false;
    var btnClear = document.createElement('button');
    btnClear.type = 'button';
    btnClear.className = 'toc-btn toc-btn-danger';
    btnClear.dataset.act = 'clear';
    btnClear.textContent = msg('buttonClearConfig');

    var disarmClear = function () {
      clearArmed = false;
      if (clearConfirmTimer) { clearTimeout(clearConfirmTimer); clearConfirmTimer = null; }
      btnClear.textContent = msg('buttonClearConfig');
    };

    var btnClose = document.createElement('button');
    btnClose.type = 'button';
    btnClose.className = 'toc-btn';
    btnClose.dataset.act = 'close';
    btnClose.textContent = msg('buttonClose');

    actions.appendChild(btnClear);
    actions.appendChild(btnClose);

    var syncView = function () {
      var hasCustom = list.length > 0;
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

    box.addEventListener('click', async function (e) {
      try {
        if (!e.target || (e.target as Node).nodeType !== Node.ELEMENT_NODE) return;
        var btn = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
        if (!btn || btn.nodeType !== Node.ELEMENT_NODE) return;
        var act = btn.dataset.act;
        if (act === 'close') { close(); return; }
        if (act === 'quick-pick') {
          close();
          opts && opts.onPick && opts.onPick();
          return;
        }
        if (act === 'quick-pick-scope') {
          close();
          opts && opts.onPickScope && opts.onPickScope();
          return;
        }
        if (act === 'clear-custom') {
          var clearSelRes = await requestConfigMutation({
            operation: 'clear-selectors',
            urlPattern: activePattern
          });
          if (!clearSelRes || !clearSelRes.ok) {
            showToast(msg('errorOperationFailed'), { type: 'error' });
            return;
          }
          list = [];
          cfg.selectors = [];
          if (cfg.__markConfigDirty) cfg.__markConfigDirty();
          syncView();
          notifyConfigChanged();
          return;
        }
        if (act === 'clear-scope') {
          var clearScopeRes = await requestConfigMutation({
            operation: 'set-site-options',
            urlPattern: activePattern,
            scopeSelector: null
          });
          if (!clearScopeRes || !clearScopeRes.ok) {
            showToast(msg('errorOperationFailed'), { type: 'error' });
            return;
          }
          currentScope = '';
          cfg.scopeSelector = undefined;
          if (cfg.__markConfigDirty) cfg.__markConfigDirty();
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
          var result = await requestConfigMutation({
            operation: 'clear-site',
            urlPattern: activePattern
          });
          if (!result || !result.ok) {
            showToast(msg('errorOperationFailed'), { type: 'error' });
            return;
          }
          list = [];
          currentScope = '';
          cfg.selectors = [];
          cfg.scopeSelector = undefined;
          if (cfg.__markConfigDirty) cfg.__markConfigDirty();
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
    if (dlg && dlg.wrap.isConnected) dlg.wrap.remove();
    console.error(msg('logClearConfigFailed'), e);
    showToast(msg('errorOperationFailed'), { type: 'error' });
  }
}

export async function saveSelector(
  selector: string,
  cfg: SiteConfigInput,
  opts?: { scopeSelector?: string | null }
) {
  try {
    if (!cfg) {
      showToast(msg('errorOperationFailed') || 'No config found', { type: 'error' });
      return false;
    }
    var expr = String(selector || '').trim();
    if (!expr || !validateSelectorExpression('css', expr)) {
      showToast(msg('errorInvalidSelector'), { type: 'error' });
      return false;
    }

    var targetPattern = buildSitePattern();
    var scopeExpr: string | null | undefined = undefined;
    if (opts && opts.scopeSelector !== undefined) {
      if (opts.scopeSelector === null || !String(opts.scopeSelector).trim()) {
        scopeExpr = null;
      } else {
        var trimmedScope = String(opts.scopeSelector).trim();
        if (!validateSelectorExpression('css', trimmedScope)) {
          showToast(msg('errorInvalidSelector'), { type: 'error' });
          return false;
        }
        scopeExpr = trimmedScope;
      }
    }

    var payload: Record<string, unknown> = {
      operation: 'add-selector',
      urlPattern: targetPattern,
      selector: { type: 'css', expr: expr },
      replace: true
    };
    if (scopeExpr !== undefined) {
      payload.scopeSelector = scopeExpr;
    }

    var result = await requestConfigMutation(payload);
    if (result && result.ok) {
      cfg.selectors = selectorsFromMutationResult(result);
      if (result.config && typeof result.config.scopeSelector === 'string') {
        cfg.scopeSelector = result.config.scopeSelector;
      } else if (scopeExpr === null) {
        cfg.scopeSelector = undefined;
      } else if (typeof scopeExpr === 'string') {
        cfg.scopeSelector = scopeExpr;
      }
      if (cfg.__markConfigDirty) cfg.__markConfigDirty();
    }
    return !!(result && result.ok);
  } catch (e) {
    console.error(msg('logSaveConfigFailed'), e);
    return false;
  }
}

export async function saveScopeSelector(
  scopeSelector: string | null,
  cfg: SiteConfigInput
) {
  try {
    if (!cfg) {
      showToast(msg('errorOperationFailed') || 'No config found', { type: 'error' });
      return false;
    }
    var trimmed = scopeSelector === null ? '' : String(scopeSelector || '').trim();
    if (trimmed && !validateSelectorExpression('css', trimmed)) {
      showToast(msg('errorInvalidSelector'), { type: 'error' });
      return false;
    }

    var targetPattern = buildSitePattern();
    var result = await requestConfigMutation({
      operation: 'set-site-options',
      urlPattern: targetPattern,
      scopeSelector: trimmed || null
    });
    if (result && result.ok) {
      cfg.scopeSelector = trimmed || undefined;
      if (cfg.__markConfigDirty) cfg.__markConfigDirty();
    }
    return !!(result && result.ok);
  } catch (e) {
    console.error(msg('logSaveConfigFailed'), e);
    return false;
  }
}

export async function updateConfigFromStorage(cfg: SiteConfigInput) {
  try {
    var configs = await getConfigs() as StoredConfig[];
    var urlPattern = buildSitePattern();
    var latest = findMatchingConfig(configs, location.href) as StoredConfig | null;
    if (!latest) {
      latest = configs.find(function (c) { return c && c.urlPattern === urlPattern; }) || null;
    }

    if (latest) {
      cfg.selectors = Array.isArray(latest.selectors) ? latest.selectors.slice() : [];
      cfg.scopeSelector = typeof latest.scopeSelector === 'string' && latest.scopeSelector.trim()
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
