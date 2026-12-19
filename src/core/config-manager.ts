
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
    disableChatbot?: boolean;
    includeHeadings?: boolean;
  }

  // Callback set by toc-app.js via setOnConfigChanged()
  var _onConfigChanged: (() => void) | null = null;

  export function setOnConfigChanged(fn: (() => void) | null) {
    _onConfigChanged = typeof fn === 'function' ? fn : null;
  }

  function notifyConfigChanged() {
    if (_onConfigChanged) _onConfigChanged();
  }

  function requestConfigMutation(mutation: Record<string, unknown>): Promise<{ ok: boolean; reason?: string; config?: { selectors?: Array<{ type: string; expr: string }>; disableChatbot?: boolean; includeHeadings?: boolean } }> {
    return new Promise(function(resolve) {
      try {
        if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
          resolve({ ok: false, reason: 'runtime-unavailable' });
          return;
        }
        chrome.runtime.sendMessage(Object.assign({ type: TOC_MESSAGE.MUTATE_CONFIG }, mutation), function(response) {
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

  function selectorsFromMutationResult(result: { ok: boolean; reason?: string; config?: { selectors?: Array<{ type: string; expr: string }> } }) {
    var entry = result && result.config;
    return entry && Array.isArray(entry.selectors) ? entry.selectors.slice() : [];
  }

export async function siteConfig(cfg: { urlPattern?: string; selectors?: Array<{ type: string; expr: string }>; disableChatbot?: boolean; includeHeadings?: boolean; maxHeadingLevel?: number; __markConfigDirty?: () => void }) {
    var dlg: ReturnType<typeof createOverlayDialog> | undefined;
    var clearConfirmTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      var configs = await getConfigs() as StoredConfig[];
      var defaultPattern = buildSitePattern();
      var matched = findMatchingConfig(configs, location.href) as StoredConfig | null;
      var activePattern = (matched && matched.urlPattern) || defaultPattern;
      var entryForPattern = function(pat: string): StoredConfig | null {
        return configs.find(function(c) { return c && c.urlPattern === pat; }) || null;
      };
      var curEntry = entryForPattern(activePattern);
      var list: Array<{ type: string; expr: string }> = (curEntry && Array.isArray(curEntry.selectors) ? curEntry.selectors : null) || [];

      dlg = createOverlayDialog({ owner: EXTENSION_OWNER, title: msg('configDialogTitle') });
      var box = dlg.wrap;
      var body = dlg.body;
      var actions = dlg.actions;
      var origClose = dlg.close;
      var close = function() {
        if (clearConfirmTimer) { clearTimeout(clearConfirmTimer); clearConfirmTimer = null; }
        origClose();
      };

      // URL pattern input (supports same-origin path-scoped patterns like https://site/docs/*)
      var patternRow = document.createElement('div');
      patternRow.className = 'toc-config-pattern-row';
      var patternLabel = document.createElement('label');
      patternLabel.className = 'toc-config-add-title';
      patternLabel.textContent = msg('configUrlPatternLabel') !== 'configUrlPatternLabel' ? msg('configUrlPatternLabel') : 'URL Pattern';
      var patternInput = document.createElement('input');
      patternInput.type = 'text';
      patternInput.className = 'toc-config-add-input';
      patternInput.value = activePattern;
      patternInput.setAttribute('aria-label', patternLabel.textContent);
      patternRow.appendChild(patternLabel);
      patternRow.appendChild(patternInput);
      body.appendChild(patternRow);

      var getTargetPattern = function(): string {
        var val = String(patternInput.value || '').trim();
        return val || defaultPattern;
      };

      var countLabel = document.createElement('div');
      countLabel.className = 'toc-config-count';
      countLabel.textContent = msg('configSavedSelectors') + ' (' + (list ? list.length : 0) + ')';
      body.appendChild(countLabel);

      var listDiv = document.createElement('div');
      listDiv.className = 'toc-overlay-list';

      var refreshList = async function(selectors: Array<{ type: string; expr: string }>) {
        listDiv.replaceChildren();
        if (selectors && selectors.length) {
          selectors.forEach(function(s) {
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
            deleteBtn.title = msg('buttonDeleteSelector') || 'Delete selector';
            deleteBtn.setAttribute('aria-label', msg('buttonDeleteSelector') || 'Delete selector');
            deleteBtn.dataset.selType = String(s.type || '');
            deleteBtn.dataset.selExpr = String(s.expr || '');

            deleteBtn.addEventListener('click', async function(e) {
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
      body.appendChild(listDiv);

      // Reload list when user switches pattern to another saved pattern on the same origin
      patternInput.addEventListener('change', async function() {
        configs = await getConfigs() as StoredConfig[];
        var pat = getTargetPattern();
        var hit = entryForPattern(pat);
        var nextSels = (hit && Array.isArray(hit.selectors)) ? hit.selectors : [];
        await refreshList(nextSels);
        countLabel.textContent = msg('configSavedSelectors') + ' (' + nextSels.length + ')';
        disableChatbotCheckbox.checked = !!(hit && hit.disableChatbot);
        includeHeadingsCheckbox.checked = !!(hit && hit.includeHeadings);
      });

      // Per-site toggle: also include H1–H6 sub-headings with custom selectors
      var includeRow = document.createElement('label');
      includeRow.className = 'toc-config-option-row';
      var includeHeadingsCheckbox = document.createElement('input');
      includeHeadingsCheckbox.type = 'checkbox';
      includeHeadingsCheckbox.checked = !!(curEntry ? curEntry.includeHeadings : cfg.includeHeadings);
      var includeText = document.createElement('span');
      var includeLabel = msg('configIncludeHeadings');
      includeText.textContent = (includeLabel && includeLabel !== 'configIncludeHeadings')
        ? includeLabel
        : 'Also include H1–H6 as sub-headings';
      includeRow.appendChild(includeHeadingsCheckbox);
      includeRow.appendChild(includeText);
      body.appendChild(includeRow);

      includeHeadingsCheckbox.addEventListener('change', async function() {
        var targetPattern = getTargetPattern();
        if (!isSameOriginPattern(targetPattern, location.href)) {
          includeHeadingsCheckbox.checked = !includeHeadingsCheckbox.checked;
          showToast(msg('errorInvalidUrlPattern') !== 'errorInvalidUrlPattern' ? msg('errorInvalidUrlPattern') : 'URL pattern must match this site.', { type: 'error' });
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
        notifyConfigChanged();
      });

      // Per-site chatbot mode opt-out toggle
      var optRow = document.createElement('label');
      optRow.className = 'toc-config-option-row';
      var disableChatbotCheckbox = document.createElement('input');
      disableChatbotCheckbox.type = 'checkbox';
      disableChatbotCheckbox.checked = !!(curEntry ? curEntry.disableChatbot : cfg.disableChatbot);
      var optText = document.createElement('span');
      var optLabel = msg('configDisableChatbot');
      optText.textContent = (optLabel && optLabel !== 'configDisableChatbot') ? optLabel : 'Disable AI chat mode on this site';
      optRow.appendChild(disableChatbotCheckbox);
      optRow.appendChild(optText);
      body.appendChild(optRow);

      disableChatbotCheckbox.addEventListener('change', async function() {
        var targetPattern = getTargetPattern();
        if (!isSameOriginPattern(targetPattern, location.href)) {
          disableChatbotCheckbox.checked = !disableChatbotCheckbox.checked;
          showToast(msg('errorInvalidUrlPattern') !== 'errorInvalidUrlPattern' ? msg('errorInvalidUrlPattern') : 'URL pattern must match this site.', { type: 'error' });
          return;
        }
        var res = await requestConfigMutation({
          operation: 'set-site-options',
          urlPattern: targetPattern,
          disableChatbot: disableChatbotCheckbox.checked
        });
        if (!res || !res.ok) {
          disableChatbotCheckbox.checked = !disableChatbotCheckbox.checked;
          showToast(msg('errorOperationFailed'), { type: 'error' });
          return;
        }
        cfg.disableChatbot = disableChatbotCheckbox.checked;
        if (cfg.__markConfigDirty) cfg.__markConfigDirty();
        notifyConfigChanged();
      });

      // Two-step inline clear confirmation (avoids destructive accidental one-click clear)
      var clearArmed = false;
      var btnClear = document.createElement('button');
      btnClear.type = 'button';
      btnClear.className = 'toc-btn toc-btn-danger';
      btnClear.dataset.act = 'clear';
      btnClear.textContent = msg('buttonClearConfig');

      var disarmClear = function() {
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

      box.addEventListener('click', async function(e) {
        try {
          if (!e.target || (e.target as Node).nodeType !== Node.ELEMENT_NODE) return;
          var btn = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
          if (!btn || btn.nodeType !== Node.ELEMENT_NODE) return;
          var act = btn.dataset.act;
          if (act === 'close') { close(); return; }
          if (act === 'clear') {
            if (!clearArmed) {
              clearArmed = true;
              var confirmLabel = msg('buttonConfirmClear');
              btnClear.textContent = (confirmLabel && confirmLabel !== 'buttonConfirmClear') ? confirmLabel : 'Confirm clear?';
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
            cfg.disableChatbot = false;
            cfg.includeHeadings = false;
            if (cfg.__markConfigDirty) cfg.__markConfigDirty();
            await refreshList([]);
            countLabel.textContent = msg('configSavedSelectors') + ' (0)';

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
  cfg: { selectors?: Array<{ type: string; expr: string }>; includeHeadings?: boolean; __markConfigDirty?: () => void },
  opts?: { includeHeadings?: boolean; replace?: boolean }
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

      var urlPattern = buildSitePattern();
      var entry = { type: 'css', expr: expr };
      var payload: Record<string, unknown> = {
        operation: 'add-selector',
        urlPattern: urlPattern,
        selector: entry
      };
      if (opts && opts.replace === true) {
        payload.replace = true;
      }
      if (opts && typeof opts.includeHeadings === 'boolean') {
        payload.includeHeadings = opts.includeHeadings;
      }

      var result = await requestConfigMutation(payload);
      if (result && result.ok) {
        cfg.selectors = selectorsFromMutationResult(result);
        if (result.config && typeof result.config.includeHeadings === 'boolean') {
          cfg.includeHeadings = result.config.includeHeadings;
        } else if (opts && typeof opts.includeHeadings === 'boolean') {
          cfg.includeHeadings = opts.includeHeadings;
        }
        if (cfg.__markConfigDirty) cfg.__markConfigDirty();
      }
      return !!(result && result.ok);
    } catch (e) {
      console.error(msg('logSaveConfigFailed'), e);
      return false;
    }
  }

export async function updateConfigFromStorage(cfg: { selectors?: Array<{ type: string; expr: string }>; disableChatbot?: boolean; includeHeadings?: boolean; __markConfigDirty?: () => void }) {
    try {
      var configs = await getConfigs() as StoredConfig[];
      var urlPattern = buildSitePattern();
      var latest = findMatchingConfig(configs, location.href) as StoredConfig | null;
      if (!latest) {
        latest = configs.find(function(c) { return c && c.urlPattern === urlPattern; }) || null;
      }

      if (latest) {
        cfg.selectors = Array.isArray(latest.selectors) ? latest.selectors.slice() : [];
        cfg.disableChatbot = !!latest.disableChatbot;
        cfg.includeHeadings = !!latest.includeHeadings;
      } else {
        cfg.selectors = [];
        cfg.disableChatbot = false;
        cfg.includeHeadings = false;
      }
    } catch (e) {
      console.warn(msg('logReadConfigFailed'), e);
    }
  }
