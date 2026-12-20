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
import { isSameOriginPattern } from '../shared/primitives.js';

interface StoredConfig {
  urlPattern?: string;
  selectors?: Array<{ type: string; expr: string }>;
  includeHeadings?: boolean;
  assistantSelector?: string;
}

interface SiteConfigInput {
  urlPattern?: string;
  selectors?: Array<{ type: string; expr: string }>;
  includeHeadings?: boolean;
  assistantSelector?: string;
  maxHeadingLevel?: number;
  __markConfigDirty?: () => void;
}

function labelOr(key: string, fallback: string, subs?: string | string[]): string {
  var val = msg(key, subs);
  return (val && val !== key) ? val : fallback;
}

// Callback set by toc-app.js via setOnConfigChanged()
var _onConfigChanged: (() => void) | null = null;

export function setOnConfigChanged(fn: (() => void) | null) {
  _onConfigChanged = typeof fn === 'function' ? fn : null;
}

function notifyConfigChanged() {
  if (_onConfigChanged) _onConfigChanged();
}

function requestConfigMutation(mutation: Record<string, unknown>): Promise<{ ok: boolean; reason?: string; config?: StoredConfig }> {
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

function selectorsFromMutationResult(result: { ok: boolean; reason?: string; config?: StoredConfig }) {
  var entry = result && result.config;
  return entry && Array.isArray(entry.selectors) ? entry.selectors.slice() : [];
}

export async function siteConfig(cfg: SiteConfigInput, opts?: { onPick?: () => void }) {
  var dlg: ReturnType<typeof createOverlayDialog> | undefined;
  var clearConfirmTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    var configs = await getConfigs() as StoredConfig[];
    var defaultPattern = buildSitePattern();
    var matched = findMatchingConfig(configs, location.href) as StoredConfig | null;
    var activePattern = (matched && matched.urlPattern) || defaultPattern;
    var entryForPattern = function (pat: string): StoredConfig | null {
      return configs.find(function (c) { return c && c.urlPattern === pat; }) || null;
    };
    var curEntry = entryForPattern(activePattern);
    var list: Array<{ type: string; expr: string }> = (curEntry && Array.isArray(curEntry.selectors) ? curEntry.selectors : null) || [];
    var currentAssistant = (curEntry && typeof curEntry.assistantSelector === 'string')
      ? curEntry.assistantSelector
      : (cfg.assistantSelector || '');

    dlg = createOverlayDialog({ owner: EXTENSION_OWNER, title: msg('configDialogTitle') });
    var box = dlg.wrap;
    var body = dlg.body;
    var actions = dlg.actions;
    var origClose = dlg.close;
    var close = function () {
      if (clearConfirmTimer) { clearTimeout(clearConfirmTimer); clearConfirmTimer = null; }
      origClose();
    };

    // =========================================================================
    // 1. Default Simple View (Human-readable summary + quick toggles + re-pick)
    // =========================================================================

    var summaryBox = document.createElement('div');
    summaryBox.className = 'toc-config-summary';
    body.appendChild(summaryBox);

    var updateSummary = function (selectors: Array<{ type: string; expr: string }>, includeH: boolean, asstSel: string) {
      var parts: string[] = [];
      if (selectors && selectors.length > 0) {
        parts.push(labelOr('configSummaryCustom', 'Custom rules (' + selectors.length + ')', String(selectors.length)));
        if (includeH) parts.push(labelOr('optionsIncludeHeadingsBadge', 'with H1–H6'));
        if (asstSel) parts.push(labelOr('optionsAssistantBadge', 'AI reply area set'));
      } else {
        parts.push(labelOr('configSummaryAuto', 'Automatic heading detection'));
      }
      summaryBox.textContent = parts.join(' · ');
    };

    if (opts && typeof opts.onPick === 'function') {
      var pickQuickRow = document.createElement('div');
      pickQuickRow.className = 'toc-config-quick-row';
      var btnQuickPick = document.createElement('button');
      btnQuickPick.type = 'button';
      btnQuickPick.className = 'toc-btn toc-btn-primary';
      btnQuickPick.dataset.act = 'quick-pick';
      btnQuickPick.textContent = labelOr('configPickToSetup', 'Pick elements on page');
      pickQuickRow.appendChild(btnQuickPick);
      body.appendChild(pickQuickRow);
    }

    // Per-site toggle: also include H1–H6 sub-headings with custom selectors
    var includeRow = document.createElement('label');
    includeRow.className = 'toc-config-option-row';
    var includeHeadingsCheckbox = document.createElement('input');
    includeHeadingsCheckbox.type = 'checkbox';
    includeHeadingsCheckbox.checked = !!(curEntry ? curEntry.includeHeadings : cfg.includeHeadings);
    var includeText = document.createElement('span');
    includeText.textContent = labelOr('configIncludeHeadings', 'Also include H1–H6 as sub-headings');
    includeRow.appendChild(includeHeadingsCheckbox);
    includeRow.appendChild(includeText);
    body.appendChild(includeRow);

    // =========================================================================
    // 2. Collapsible Inline Advanced Options (URL Pattern + Raw Selectors)
    // =========================================================================

    var advDetails = document.createElement('details');
    advDetails.className = 'toc-advanced-details';
    var advSummary = document.createElement('summary');
    advSummary.className = 'toc-advanced-summary';
    advSummary.textContent = labelOr('pickerAdvancedOptions', 'Advanced options');
    advDetails.appendChild(advSummary);

    var advBody = document.createElement('div');
    advBody.className = 'toc-advanced-body';

    var patternRow = document.createElement('div');
    patternRow.className = 'toc-config-pattern-row';
    var patternLabel = document.createElement('label');
    patternLabel.className = 'toc-config-add-title';
    patternLabel.textContent = labelOr('configUrlPatternLabel', 'URL Pattern');
    var patternInput = document.createElement('input');
    patternInput.type = 'text';
    patternInput.className = 'toc-config-add-input';
    patternInput.value = activePattern;
    patternInput.setAttribute('aria-label', patternLabel.textContent);
    patternRow.appendChild(patternLabel);
    patternRow.appendChild(patternInput);
    advBody.appendChild(patternRow);

    var getTargetPattern = function (): string {
      var val = String(patternInput.value || '').trim();
      return val || defaultPattern;
    };

    var countLabel = document.createElement('div');
    countLabel.className = 'toc-config-count';
    countLabel.textContent = msg('configSavedSelectors') + ' (' + (list ? list.length : 0) + ')';
    advBody.appendChild(countLabel);

    var listDiv = document.createElement('div');
    listDiv.className = 'toc-overlay-list';
    advBody.appendChild(listDiv);

    var assistantChipWrap = document.createElement('div');
    assistantChipWrap.className = 'toc-config-assistant-wrap';
    advBody.appendChild(assistantChipWrap);

    advDetails.appendChild(advBody);
    body.appendChild(advDetails);

    var refreshAssistantChip = function (asstSel: string) {
      assistantChipWrap.replaceChildren();
      if (!asstSel) {
        assistantChipWrap.hidden = true;
        return;
      }
      assistantChipWrap.hidden = false;
      var asstTitle = document.createElement('div');
      asstTitle.className = 'toc-config-add-title';
      asstTitle.textContent = labelOr('pickerAssistantSelectorLabel', 'AI reply container selector');
      var item = document.createElement('div');
      item.className = 'toc-selector-item';
      var textSpan = document.createElement('span');
      textSpan.className = 'toc-selector-text';
      textSpan.textContent = 'css:' + asstSel;
      var delAsstBtn = document.createElement('button');
      delAsstBtn.type = 'button';
      delAsstBtn.className = 'toc-selector-delete';
      delAsstBtn.textContent = msg('symbolClose');
      delAsstBtn.title = labelOr('pickerClearAssistant', 'Clear');
      delAsstBtn.setAttribute('aria-label', delAsstBtn.title);
      delAsstBtn.addEventListener('click', async function (ev) {
        ev.stopPropagation();
        var targetPattern = getTargetPattern();
        if (!isSameOriginPattern(targetPattern, location.href)) {
          showToast(labelOr('errorInvalidUrlPattern', 'URL pattern must match this site.'), { type: 'error' });
          return;
        }
        var res = await requestConfigMutation({
          operation: 'set-site-options',
          urlPattern: targetPattern,
          assistantSelector: null
        });
        if (!res || !res.ok) {
          showToast(msg('errorOperationFailed'), { type: 'error' });
          return;
        }
        currentAssistant = '';
        cfg.assistantSelector = undefined;
        if (cfg.__markConfigDirty) cfg.__markConfigDirty();
        refreshAssistantChip('');
        updateSummary(list, includeHeadingsCheckbox.checked, currentAssistant);
        notifyConfigChanged();
      });
      item.appendChild(textSpan);
      item.appendChild(delAsstBtn);
      assistantChipWrap.appendChild(asstTitle);
      assistantChipWrap.appendChild(item);
    };

    var refreshList = async function (selectors: Array<{ type: string; expr: string }>) {
      list = Array.isArray(selectors) ? selectors.slice() : [];
      listDiv.replaceChildren();
      if (list.length) {
        list.forEach(function (s) {
          var item = document.createElement('div');
          item.className = 'toc-selector-item';

          var textSpan = document.createElement('span');
          textSpan.className = 'toc-selector-text';
          textSpan.textContent = s.type + ':' + s.expr;
          item.appendChild(textSpan);

          var deleteBtn = document.createElement('button');
          deleteBtn.type = 'button';
          deleteBtn.className = 'toc-selector-delete';
          deleteBtn.textContent = msg('symbolClose');
          deleteBtn.title = labelOr('buttonDeleteSelector', 'Delete selector');
          deleteBtn.setAttribute('aria-label', deleteBtn.title);
          deleteBtn.dataset.selType = String(s.type || '');
          deleteBtn.dataset.selExpr = String(s.expr || '');

          deleteBtn.addEventListener('click', async function (e) {
            try {
              e.stopPropagation();
              var selType = String(deleteBtn.dataset.selType || '').trim();
              var selExpr = String(deleteBtn.dataset.selExpr || '').trim();
              if (!selType || !selExpr) return;

              var targetPattern = getTargetPattern();
              var result = await requestConfigMutation({
                operation: 'remove-selector',
                urlPattern: targetPattern,
                selector: { type: selType, expr: selExpr }
              });

              if (!result || !result.ok) {
                showToast(msg('errorOperationFailed'), { type: 'error' });
                return;
              }

              var updatedSelectors = selectorsFromMutationResult(result);
              cfg.selectors = updatedSelectors;
              if (cfg.__markConfigDirty) cfg.__markConfigDirty();
              await refreshList(updatedSelectors);
              countLabel.textContent = msg('configSavedSelectors') + ' (' + updatedSelectors.length + ')';
              updateSummary(updatedSelectors, includeHeadingsCheckbox.checked, currentAssistant);

              notifyConfigChanged();
            } catch (e2) {
              console.warn(msg('logClearConfigFailed'), e2);
              showToast(msg('errorOperationFailed'), { type: 'error' });
            }
          });

          item.appendChild(deleteBtn);
          listDiv.appendChild(item);
        });
      } else {
        listDiv.textContent = msg('configNoSelectors');
      }
    };

    await refreshList(list);
    refreshAssistantChip(currentAssistant);
    updateSummary(list, includeHeadingsCheckbox.checked, currentAssistant);

    patternInput.addEventListener('change', async function () {
      configs = await getConfigs() as StoredConfig[];
      var pat = getTargetPattern();
      var hit = entryForPattern(pat);
      var nextSels = (hit && Array.isArray(hit.selectors)) ? hit.selectors : [];
      currentAssistant = (hit && typeof hit.assistantSelector === 'string') ? hit.assistantSelector : '';
      await refreshList(nextSels);
      refreshAssistantChip(currentAssistant);
      countLabel.textContent = msg('configSavedSelectors') + ' (' + nextSels.length + ')';
      includeHeadingsCheckbox.checked = !!(hit && hit.includeHeadings);
      updateSummary(nextSels, includeHeadingsCheckbox.checked, currentAssistant);
    });

    includeHeadingsCheckbox.addEventListener('change', async function () {
      var targetPattern = getTargetPattern();
      if (!isSameOriginPattern(targetPattern, location.href)) {
        includeHeadingsCheckbox.checked = !includeHeadingsCheckbox.checked;
        showToast(labelOr('errorInvalidUrlPattern', 'URL pattern must match this site.'), { type: 'error' });
        return;
      }
      var res = await requestConfigMutation({
        operation: 'set-site-options',
        urlPattern: targetPattern,
        includeHeadings: includeHeadingsCheckbox.checked
      });
      if (!res || !res.ok) {
        includeHeadingsCheckbox.checked = !includeHeadingsCheckbox.checked;
        showToast(msg('errorOperationFailed'), { type: 'error' });
        return;
      }
      cfg.includeHeadings = includeHeadingsCheckbox.checked;
      if (cfg.__markConfigDirty) cfg.__markConfigDirty();
      updateSummary(list, includeHeadingsCheckbox.checked, currentAssistant);
      notifyConfigChanged();
    });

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
        if (act === 'clear') {
          if (!clearArmed) {
            clearArmed = true;
            btnClear.textContent = labelOr('buttonConfirmClear', 'Confirm clear?');
            clearConfirmTimer = setTimeout(disarmClear, 4000);
            return;
          }
          disarmClear();
          var targetPattern = getTargetPattern();
          var result = await requestConfigMutation({
            operation: 'clear-site',
            urlPattern: targetPattern
          });
          if (!result || !result.ok) {
            showToast(msg('errorOperationFailed'), { type: 'error' });
            return;
          }
          cfg.selectors = [];
          cfg.includeHeadings = false;
          cfg.assistantSelector = undefined;
          currentAssistant = '';
          if (cfg.__markConfigDirty) cfg.__markConfigDirty();
          await refreshList([]);
          refreshAssistantChip('');
          countLabel.textContent = msg('configSavedSelectors') + ' (0)';
          updateSummary([], false, '');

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
  opts?: { includeHeadings?: boolean; replace?: boolean; assistantSelector?: string | null; urlPattern?: string }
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

    var targetPattern = (opts && typeof opts.urlPattern === 'string' && opts.urlPattern.trim())
      ? opts.urlPattern.trim()
      : buildSitePattern();
    if (!isSameOriginPattern(targetPattern, location.href)) {
      showToast(labelOr('errorInvalidUrlPattern', 'URL pattern must match this site.'), { type: 'error' });
      return false;
    }

    var asstExpr: string | null | undefined = undefined;
    if (opts && opts.assistantSelector !== undefined) {
      if (opts.assistantSelector === null || !String(opts.assistantSelector).trim()) {
        asstExpr = null;
      } else {
        var trimmedAsst = String(opts.assistantSelector).trim();
        if (!validateSelectorExpression('css', trimmedAsst)) {
          showToast(msg('errorInvalidSelector'), { type: 'error' });
          return false;
        }
        asstExpr = trimmedAsst;
      }
    }

    var entry = { type: 'css', expr: expr };
    var payload: Record<string, unknown> = {
      operation: 'add-selector',
      urlPattern: targetPattern,
      selector: entry
    };
    if (opts && opts.replace === true) {
      payload.replace = true;
    }
    if (opts && typeof opts.includeHeadings === 'boolean') {
      payload.includeHeadings = opts.includeHeadings;
    }
    if (asstExpr !== undefined) {
      payload.assistantSelector = asstExpr;
    }

    var result = await requestConfigMutation(payload);
    if (result && result.ok) {
      cfg.selectors = selectorsFromMutationResult(result);
      if (result.config && typeof result.config.includeHeadings === 'boolean') {
        cfg.includeHeadings = result.config.includeHeadings;
      } else if (opts && typeof opts.includeHeadings === 'boolean') {
        cfg.includeHeadings = opts.includeHeadings;
      }
      if (result.config && typeof result.config.assistantSelector === 'string') {
        cfg.assistantSelector = result.config.assistantSelector;
      } else if (asstExpr === null) {
        cfg.assistantSelector = undefined;
      } else if (typeof asstExpr === 'string') {
        cfg.assistantSelector = asstExpr;
      }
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
      cfg.includeHeadings = !!latest.includeHeadings;
      cfg.assistantSelector = typeof latest.assistantSelector === 'string' && latest.assistantSelector.trim()
        ? latest.assistantSelector.trim()
        : undefined;
    } else {
      cfg.selectors = [];
      cfg.includeHeadings = false;
      cfg.assistantSelector = undefined;
    }
  } catch (e) {
    console.warn(msg('logReadConfigFailed'), e);
  }
}
