'use strict';

import { msg, validateSelectorExpression, buildTocItems, buildSitePattern } from '../utils/toc-utils.js';
import { EXTENSION_OWNER, MAX_Z_INDEX } from '../utils/constants.js';
import { createOverlayDialog } from './overlay-dialog.js';

var CFG = {
  PICKER_TIMEOUT_MS: 45000,
  PREVIEW_HIGHLIGHT_MAX: 20,
  ASSISTANT_HIGHLIGHT_MAX: 10,
  PREVIEW_SAMPLES_MAX: 4,
};

export interface PickerSaveOptions {
  includeHeadings: boolean;
  replace?: boolean;
  assistantSelector?: string | null;
  urlPattern?: string;
}

export interface PickerCandidateOption {
  selector: string;
  matchCount: number;
  kind?: string;
}

export interface PickerSessionSnapshot {
  selector: string;
  includeHeadings: boolean;
  assistantSelector: string;
  urlPattern: string;
}

export interface ShowPickerResultOptions {
  altSelector?: string | null;
  candidates?: PickerCandidateOption[];
  includeHeadings?: boolean;
  assistantSelector?: string;
  urlPattern?: string;
  maxHeadingLevel?: number;
  existingSelectorCount?: number;
  negativeCount?: number;
  onExcludeNegative?: (state: PickerSessionSnapshot) => void;
  onClearNegatives?: (state: PickerSessionSnapshot) => void;
  onPickAssistant?: (state: PickerSessionSnapshot) => void;
  onRepick?: () => void;
}

function labelOr(key: string, fallback: string, subs?: string | string[]): string {
  var val = msg(key, subs);
  return (val && val !== key) ? val : fallback;
}

export function showPickerResult(
  selector: string,
  saveCb: ((selector: string, close: () => void, options?: PickerSaveOptions) => void) | undefined,
  opts?: ShowPickerResultOptions
) {
  var dlg = createOverlayDialog({
    owner: EXTENSION_OWNER,
    title: labelOr('pickerConfirmTitle', 'Confirm TOC Elements')
  });
  var wrap = dlg.wrap;
  var body = dlg.body;
  var actions = dlg.actions;
  var origClose = dlg.close;

  var previewAbort: AbortController | null = null;
  var previewOverlays: HTMLDivElement[] = [];
  function clearPreviewHighlights() {
    if (previewAbort) {
      try { previewAbort.abort(); } catch (_) {}
      previewAbort = null;
    }
    for (var i = 0; i < previewOverlays.length; i++) {
      try { previewOverlays[i].remove(); } catch (_) {}
    }
    previewOverlays = [];
  }

  var close = function () {
    clearPreviewHighlights();
    origClose();
  };

  // Also clear highlights if overlay-dialog closes via Escape / backdrop
  var origRemove = wrap.remove.bind(wrap);
  wrap.remove = function () {
    clearPreviewHighlights();
    origRemove();
  };

  // Build candidate list (for scope switching without reading CSS)
  var candidateList: PickerCandidateOption[] = [];
  var seenCand = new Set<string>();
  var pushCandidate = function (sel: string, matchCount: number, kind?: string) {
    var trimmed = String(sel || '').trim();
    if (!trimmed || seenCand.has(trimmed)) return;
    seenCand.add(trimmed);
    candidateList.push({ selector: trimmed, matchCount: matchCount, kind: kind });
  };
  if (opts && Array.isArray(opts.candidates) && opts.candidates.length > 0) {
    for (var ci = 0; ci < opts.candidates.length; ci++) {
      pushCandidate(opts.candidates[ci].selector, opts.candidates[ci].matchCount, opts.candidates[ci].kind);
    }
  }
  pushCandidate(selector, 0, 'primary');
  var altSelector = opts && opts.altSelector ? String(opts.altSelector).trim() : '';
  if (altSelector) pushCandidate(altSelector, 0, 'exact');

  var candidateIndex = 0;
  for (var idx = 0; idx < candidateList.length; idx++) {
    if (candidateList[idx].selector === String(selector || '').trim()) {
      candidateIndex = idx;
      break;
    }
  }

  var currentAssistantSelector = (opts && typeof opts.assistantSelector === 'string') ? opts.assistantSelector.trim() : '';
  var defaultUrlPattern = (opts && typeof opts.urlPattern === 'string' && opts.urlPattern.trim())
    ? opts.urlPattern.trim()
    : buildSitePattern();
  var negativeCount = (opts && Number.isFinite(opts.negativeCount) && (opts.negativeCount as number) > 0)
    ? Math.floor(opts.negativeCount as number)
    : 0;

  // =========================================================================
  // 1. Default Simple View (Zero CSS exposed)
  // =========================================================================

  var previewBox = document.createElement('div');
  previewBox.className = 'toc-picker-preview';
  var matchHeader = document.createElement('div');
  matchHeader.className = 'toc-picker-match-header';
  var matchCountEl = document.createElement('div');
  matchCountEl.className = 'toc-picker-match-count';
  matchCountEl.setAttribute('role', 'status');
  matchHeader.appendChild(matchCountEl);

  if (negativeCount > 0) {
    var excludedBadge = document.createElement('span');
    excludedBadge.className = 'toc-picker-badge';
    excludedBadge.textContent = labelOr('pickerExcludedBadge', 'Excluded ' + negativeCount, String(negativeCount));
    matchHeader.appendChild(excludedBadge);
  }

  var samplesEl = document.createElement('div');
  samplesEl.className = 'toc-picker-samples';
  previewBox.appendChild(matchHeader);
  previewBox.appendChild(samplesEl);
  body.appendChild(previewBox);

  // Quick visual refinement buttons (no CSS knowledge required)
  var refineRow = document.createElement('div');
  refineRow.className = 'toc-picker-refine-row';
  var hasRefineButtons = false;

  if (opts && typeof opts.onExcludeNegative === 'function') {
    var btnExclude = document.createElement('button');
    btnExclude.type = 'button';
    btnExclude.className = 'toc-btn toc-btn-subtle';
    btnExclude.dataset.act = 'exclude-negative';
    btnExclude.textContent = labelOr('pickerExcludeUnwanted', 'Exclude unwanted');
    btnExclude.title = labelOr('pickerExcludeUnwantedTip', 'Click an element that should not be included (e.g. AI reply or sidebar)');
    refineRow.appendChild(btnExclude);
    hasRefineButtons = true;
  }

  if (negativeCount > 0 && opts && typeof opts.onClearNegatives === 'function') {
    var btnClearNeg = document.createElement('button');
    btnClearNeg.type = 'button';
    btnClearNeg.className = 'toc-btn toc-btn-subtle';
    btnClearNeg.dataset.act = 'clear-negatives';
    btnClearNeg.textContent = labelOr('pickerUndoExclude', 'Undo exclude');
    refineRow.appendChild(btnClearNeg);
    hasRefineButtons = true;
  }

  var btnCycleScope: HTMLButtonElement | null = null;
  if (candidateList.length > 1) {
    btnCycleScope = document.createElement('button');
    btnCycleScope.type = 'button';
    btnCycleScope.className = 'toc-btn toc-btn-subtle';
    btnCycleScope.dataset.act = 'cycle-candidate';
    refineRow.appendChild(btnCycleScope);
    hasRefineButtons = true;
  }

  if (opts && typeof opts.onRepick === 'function') {
    var btnRepick = document.createElement('button');
    btnRepick.type = 'button';
    btnRepick.className = 'toc-btn toc-btn-subtle';
    btnRepick.dataset.act = 'repick';
    btnRepick.textContent = labelOr('pickerRepick', 'Re-pick');
    refineRow.appendChild(btnRepick);
    hasRefineButtons = true;
  }

  if (hasRefineButtons) {
    body.appendChild(refineRow);
  }

  // Toggle: include H1–H6 sub-headings inside conversation/content
  var includeRow = document.createElement('label');
  includeRow.className = 'toc-config-option-row';
  var includeHeadingsCheckbox = document.createElement('input');
  includeHeadingsCheckbox.type = 'checkbox';
  includeHeadingsCheckbox.checked = !!(opts && opts.includeHeadings);
  var includeText = document.createElement('span');
  includeText.textContent = labelOr('pickerIncludeHeadings', 'Also include page H1–H6 as sub-headings');
  includeRow.appendChild(includeHeadingsCheckbox);
  includeRow.appendChild(includeText);
  body.appendChild(includeRow);

  // Optional AI reply area sub-row (visible when includeHeadings is checked)
  var assistantRow = document.createElement('div');
  assistantRow.className = 'toc-picker-assistant-row';
  var assistantStatusEl = document.createElement('span');
  assistantStatusEl.className = 'toc-picker-assistant-status';
  var assistantBtns = document.createElement('span');
  assistantBtns.className = 'toc-picker-assistant-actions';
  var btnPickAssistant: HTMLButtonElement | null = null;
  var btnClearAssistant: HTMLButtonElement | null = null;

  if (opts && typeof opts.onPickAssistant === 'function') {
    btnPickAssistant = document.createElement('button');
    btnPickAssistant.type = 'button';
    btnPickAssistant.className = 'toc-btn toc-btn-subtle';
    btnPickAssistant.dataset.act = 'pick-assistant';
    assistantBtns.appendChild(btnPickAssistant);

    btnClearAssistant = document.createElement('button');
    btnClearAssistant.type = 'button';
    btnClearAssistant.className = 'toc-btn toc-btn-subtle';
    btnClearAssistant.dataset.act = 'clear-assistant';
    btnClearAssistant.textContent = labelOr('pickerClearAssistant', 'Clear');
    assistantBtns.appendChild(btnClearAssistant);

    assistantRow.appendChild(assistantStatusEl);
    assistantRow.appendChild(assistantBtns);
    body.appendChild(assistantRow);
  }

  // =========================================================================
  // 2. Collapsible Inline Advanced Options (Collapsed by default)
  // =========================================================================

  var advDetails = document.createElement('details');
  advDetails.className = 'toc-advanced-details';
  var advSummary = document.createElement('summary');
  advSummary.className = 'toc-advanced-summary';
  advSummary.textContent = labelOr('pickerAdvancedOptions', 'Advanced options');
  advDetails.appendChild(advSummary);

  var advBody = document.createElement('div');
  advBody.className = 'toc-advanced-body';

  // Primary CSS selector textarea
  var selLabel = document.createElement('label');
  selLabel.className = 'toc-config-add-title';
  selLabel.textContent = labelOr('pickerPrimarySelectorLabel', 'Primary CSS selector');
  var textarea = document.createElement('textarea');
  textarea.className = 'toc-overlay-textarea';
  textarea.setAttribute('aria-label', selLabel.textContent);
  textarea.value = selector;
  textarea.textContent = selector;
  advBody.appendChild(selLabel);
  advBody.appendChild(textarea);

  // Assistant CSS selector input
  var asstLabel = document.createElement('label');
  asstLabel.className = 'toc-config-add-title';
  asstLabel.textContent = labelOr('pickerAssistantSelectorLabel', 'AI reply container selector (optional)');
  var assistantInput = document.createElement('input');
  assistantInput.type = 'text';
  assistantInput.className = 'toc-config-add-input';
  assistantInput.value = currentAssistantSelector;
  assistantInput.placeholder = labelOr('pickerAssistantSelectorPlaceholder', 'Leave empty to auto-scope headings');
  assistantInput.setAttribute('aria-label', asstLabel.textContent);
  advBody.appendChild(asstLabel);
  advBody.appendChild(assistantInput);

  // URL pattern input
  var urlLabel = document.createElement('label');
  urlLabel.className = 'toc-config-add-title';
  urlLabel.textContent = labelOr('configUrlPatternLabel', 'URL Pattern');
  var urlPatternInput = document.createElement('input');
  urlPatternInput.type = 'text';
  urlPatternInput.className = 'toc-config-add-input';
  urlPatternInput.value = defaultUrlPattern;
  urlPatternInput.setAttribute('aria-label', urlLabel.textContent);
  advBody.appendChild(urlLabel);
  advBody.appendChild(urlPatternInput);

  // Existing selectors: replace by default, optional append checkbox inside Advanced
  var existingCount = opts && typeof opts.existingSelectorCount === 'number' ? opts.existingSelectorCount : 0;
  var appendCheckbox: HTMLInputElement | null = null;
  if (existingCount > 0) {
    var appendRow = document.createElement('label');
    appendRow.className = 'toc-config-option-row';
    appendCheckbox = document.createElement('input');
    appendCheckbox.type = 'checkbox';
    appendCheckbox.checked = false;
    var appendSpan = document.createElement('span');
    appendSpan.textContent = labelOr('pickerAppendInsteadOfReplace', 'Append to existing rules instead of replacing');
    appendRow.appendChild(appendCheckbox);
    appendRow.appendChild(appendSpan);
    advBody.appendChild(appendRow);
  }

  advDetails.appendChild(advBody);
  body.appendChild(advDetails);

  // =========================================================================
  // 3. Preview, Highlights & State Sync
  // =========================================================================

  function syncScopeButton() {
    if (!btnCycleScope) return;
    var total = candidateList.length;
    var cur = candidateIndex + 1;
    btnCycleScope.textContent = labelOr('pickerSwitchScope', 'Adjust scope (' + cur + '/' + total + ')', [String(cur), String(total)]);
  }

  function syncAssistantRow(matchedAssistantCount?: number) {
    if (!assistantRow.parentNode) return;
    var show = !!includeHeadingsCheckbox.checked;
    assistantRow.hidden = !show;
    if (!show) return;
    var expr = String(assistantInput.value || '').trim();
    if (expr) {
      var countStr = typeof matchedAssistantCount === 'number' ? String(matchedAssistantCount) : '…';
      assistantStatusEl.textContent = labelOr('pickerAssistantBound', 'AI reply area set (' + countStr + ')', countStr);
      if (btnPickAssistant) btnPickAssistant.textContent = labelOr('pickerRepickAssistant', 'Re-pick');
      if (btnClearAssistant) btnClearAssistant.hidden = false;
    } else {
      assistantStatusEl.textContent = labelOr('pickerAssistantAutoHint', 'Headings auto-scoped to conversation area');
      if (btnPickAssistant) btnPickAssistant.textContent = labelOr('pickerPickAssistant', 'Pick AI reply area');
      if (btnClearAssistant) btnClearAssistant.hidden = true;
    }
  }

  function getSnapshot(): PickerSessionSnapshot {
    return {
      selector: String(textarea.value || '').trim(),
      includeHeadings: !!includeHeadingsCheckbox.checked,
      assistantSelector: String(assistantInput.value || '').trim(),
      urlPattern: String(urlPatternInput.value || '').trim() || defaultUrlPattern
    };
  }

  function drawOverlayBoxes(elements: Element[], maxCount: number, borderColor: string, bgColor: string) {
    var count = Math.min(elements.length, maxCount);
    for (var h = 0; h < count; h++) {
      try {
        var el = elements[h];
        var r = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (!r || r.width < 2 || r.height < 2) continue;
        if (r.bottom < 0 || r.top > window.innerHeight) continue;
        var boxEl = document.createElement('div');
        boxEl.setAttribute('data-toc-owner', EXTENSION_OWNER);
        boxEl.style.cssText = 'position:fixed;border:2px dashed ' + borderColor + ';background:' + bgColor + ';pointer-events:none;z-index:' + (MAX_Z_INDEX - 1) + ';left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px;box-sizing:border-box;';
        document.documentElement.appendChild(boxEl);
        previewOverlays.push(boxEl);
      } catch (_) {}
    }
  }

  function updatePreview() {
    clearPreviewHighlights();
    samplesEl.replaceChildren();
    syncScopeButton();

    var expr = String(textarea.value || '').trim();
    var asstExpr = String(assistantInput.value || '').trim();
    if (!expr || !validateSelectorExpression('css', expr)) {
      matchCountEl.textContent = labelOr('errorInvalidSelector', 'Invalid selector.');
      matchCountEl.classList.add('toc-picker-match-invalid');
      syncAssistantRow(0);
      return;
    }
    if (asstExpr && !validateSelectorExpression('css', asstExpr)) {
      matchCountEl.textContent = labelOr('errorInvalidSelector', 'Invalid selector.');
      matchCountEl.classList.add('toc-picker-match-invalid');
      syncAssistantRow(0);
      return;
    }
    matchCountEl.classList.remove('toc-picker-match-invalid');

    var assistantEls: Element[] = [];
    if (asstExpr) {
      try { assistantEls = Array.from(document.querySelectorAll(asstExpr)); } catch (_) { assistantEls = []; }
    }
    syncAssistantRow(assistantEls.length);

    var ac = new AbortController();
    previewAbort = ac;
    var includeHeadings = !!includeHeadingsCheckbox.checked;

    // Preview through the exact same buildTocItems() pipeline used after saving
    Promise.resolve(buildTocItems({
      selectors: [{ type: 'css', expr: expr }],
      includeHeadings: includeHeadings,
      assistantSelector: includeHeadings && asstExpr ? asstExpr : undefined,
      maxHeadingLevel: opts && opts.maxHeadingLevel
    }, ac.signal)).then(function (res: any) {
      if (ac.signal.aborted || !wrap.isConnected) return;
      if (previewAbort === ac) previewAbort = null;
      if (!res || res.aborted) return;

      var matchedItems: Array<{ el: Element; text: string; source?: string }> = Array.isArray(res.items) ? res.items : [];
      var pickedItems = includeHeadings
        ? matchedItems.filter(function (it) { return it && it.source !== 'custom-heading' && it.source !== 'ai'; })
        : matchedItems;

      if (includeHeadings && res.meta && typeof res.meta.customCount === 'number') {
        var cCount = String(res.meta.customCount);
        var hCount = String(res.meta.headingCount || 0);
        matchCountEl.textContent = labelOr(
          'pickerMatchCountWithHeadings',
          'Matched ' + cCount + ' selected + ' + hCount + ' headings',
          [cCount, hCount]
        );
      } else {
        matchCountEl.textContent = labelOr(
          'pickerMatchCount',
          'Matched ' + matchedItems.length + ' elements',
          String(matchedItems.length)
        );
      }

      samplesEl.replaceChildren();
      var sampleSource = pickedItems.length > 0 ? pickedItems : matchedItems;
      var shown = 0;
      for (var s = 0; s < sampleSource.length && shown < CFG.PREVIEW_SAMPLES_MAX; s++) {
        var txt = String(sampleSource[s].text || '').trim();
        if (!txt) continue;
        var row = document.createElement('div');
        row.className = 'toc-picker-sample';
        row.textContent = txt.length > 60 ? txt.slice(0, 60) + '…' : txt;
        samplesEl.appendChild(row);
        shown++;
      }

      drawOverlayBoxes(
        pickedItems.map(function (it) { return it.el; }),
        CFG.PREVIEW_HIGHLIGHT_MAX,
        '#2f6feb',
        'rgba(47,111,235,0.10)'
      );
      if (includeHeadings && assistantEls.length > 0) {
        drawOverlayBoxes(assistantEls, CFG.ASSISTANT_HIGHLIGHT_MAX, '#0d9488', 'rgba(13,148,136,0.08)');
      }
    }).catch(function () {});
  }

  textarea.addEventListener('input', updatePreview);
  assistantInput.addEventListener('input', updatePreview);
  includeHeadingsCheckbox.addEventListener('change', updatePreview);

  // Footer Actions
  var btnSave = document.createElement('button');
  btnSave.type = 'button';
  btnSave.className = 'toc-btn toc-btn-primary';
  btnSave.dataset.act = 'save';
  var saveText = labelOr('buttonSaveAsConfig', 'Save config');
  btnSave.textContent = saveText;
  btnSave.setAttribute('aria-label', saveText);

  var btnClose = document.createElement('button');
  btnClose.type = 'button';
  btnClose.className = 'toc-btn';
  btnClose.dataset.act = 'close';
  btnClose.textContent = labelOr('buttonClose', 'Close');
  btnClose.setAttribute('aria-label', btnClose.textContent);

  actions.appendChild(btnSave);
  actions.appendChild(btnClose);

  wrap.addEventListener('click', function (e) {
    var target = e && e.target;
    var btn = target && (target as HTMLElement).closest ? (target as HTMLElement).closest('[data-act]') : null;
    if (!btn) return;
    var act = (btn as HTMLElement).dataset.act;
    if (act === 'close') {
      close();
      return;
    }
    if (act === 'cycle-candidate' && candidateList.length > 1) {
      candidateIndex = (candidateIndex + 1) % candidateList.length;
      textarea.value = candidateList[candidateIndex].selector;
      updatePreview();
      return;
    }
    if (act === 'exclude-negative' && opts && typeof opts.onExcludeNegative === 'function') {
      var snap1 = getSnapshot();
      close();
      opts.onExcludeNegative(snap1);
      return;
    }
    if (act === 'clear-negatives' && opts && typeof opts.onClearNegatives === 'function') {
      var snap2 = getSnapshot();
      close();
      opts.onClearNegatives(snap2);
      return;
    }
    if (act === 'pick-assistant' && opts && typeof opts.onPickAssistant === 'function') {
      var snap3 = getSnapshot();
      close();
      opts.onPickAssistant(snap3);
      return;
    }
    if (act === 'clear-assistant') {
      assistantInput.value = '';
      currentAssistantSelector = '';
      updatePreview();
      return;
    }
    if (act === 'repick' && opts && typeof opts.onRepick === 'function') {
      close();
      opts.onRepick();
      return;
    }
    if (act === 'save') {
      var snap = getSnapshot();
      var shouldReplace = existingCount > 0 ? !(appendCheckbox && appendCheckbox.checked) : false;
      var asstToSave: string | null = (snap.includeHeadings && snap.assistantSelector) ? snap.assistantSelector : null;
      try {
        saveCb && saveCb(snap.selector, close, {
          includeHeadings: snap.includeHeadings,
          replace: shouldReplace,
          assistantSelector: asstToSave,
          urlPattern: snap.urlPattern
        });
      } catch (err) {
        console.warn('[toc] saveCb error:', err);
      }
    }
  });

  updatePreview();
  dlg.mount(btnSave);
  return { close: close };
}

export interface ElementPickerOptions {
  mode?: 'primary' | 'exclude' | 'assistant';
  hintText?: string;
}

export function createElementPicker(
  onPicked: ((el: HTMLElement) => void) | undefined,
  onCancel: (() => void) | undefined,
  opts?: ElementPickerOptions
) {
  if (!document.body) {
    console.warn('[toc] DOM not ready, cannot start element picker');
    onCancel && onCancel();
    return { cleanup: function () {} };
  }

  var mode = (opts && opts.mode) || 'primary';
  var accentColor = mode === 'exclude' ? '#d92d20' : (mode === 'assistant' ? '#0d9488' : '#2f6feb');
  var accentFill = mode === 'exclude'
    ? 'rgba(217,45,32,0.10)'
    : (mode === 'assistant' ? 'rgba(13,148,136,0.10)' : 'rgba(47,111,235,0.08)');

  var highlight: HTMLDivElement | null = document.createElement('div');
  highlight.setAttribute('data-toc-owner', EXTENSION_OWNER);
  highlight.style.cssText = 'position:fixed;border:2px solid ' + accentColor + ';background:' + accentFill + ';pointer-events:none;z-index:' + MAX_Z_INDEX + ';left:0;top:0;width:0;height:0;box-sizing:border-box;';
  var labelBadge = document.createElement('div');
  labelBadge.style.cssText = 'position:absolute;left:-2px;top:-22px;background:' + accentColor + ';color:#fff;font:11px/1.3 -apple-system,BlinkMacSystemFont,sans-serif;padding:2px 6px;border-radius:4px;white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis;pointer-events:none;';
  highlight.appendChild(labelBadge);
  document.documentElement.appendChild(highlight);

  // Slim top floating guidance bar so users always know what to click
  var banner: HTMLDivElement | null = document.createElement('div');
  banner.setAttribute('data-toc-owner', EXTENSION_OWNER);
  banner.style.cssText = 'position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:' + MAX_Z_INDEX + ';display:flex;align-items:center;gap:10px;padding:8px 14px;border-radius:999px;background:rgba(17,24,39,0.92);color:#fff;font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,0.28);max-width:calc(100vw - 32px);pointer-events:none;';
  var dot = document.createElement('span');
  dot.style.cssText = 'width:8px;height:8px;border-radius:999px;background:' + accentColor + ';flex:0 0 auto;';
  var hintSpan = document.createElement('span');
  var defaultHint = mode === 'exclude'
    ? labelOr('pickerHintExclude', 'Click an unwanted element to exclude it · Esc to go back')
    : (mode === 'assistant'
      ? labelOr('pickerHintAssistant', 'Click an AI reply block to scope sub-headings · Esc to go back')
      : labelOr('pickerHintPrimary', 'Click a prompt or heading to build TOC · ↑↓ adjust level · Esc cancel'));
  hintSpan.textContent = (opts && opts.hintText) || defaultHint;
  hintSpan.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
  var cancelBannerBtn = document.createElement('button');
  cancelBannerBtn.type = 'button';
  cancelBannerBtn.dataset.tocPickerCancel = '1';
  cancelBannerBtn.textContent = labelOr('buttonCancel', 'Cancel');
  cancelBannerBtn.style.cssText = 'pointer-events:auto;cursor:pointer;border:1px solid rgba(255,255,255,0.28);background:rgba(255,255,255,0.12);color:#fff;border-radius:999px;padding:2px 10px;font:12px/1.4 inherit;flex:0 0 auto;';
  banner.appendChild(dot);
  banner.appendChild(hintSpan);
  banner.appendChild(cancelBannerBtn);
  document.documentElement.appendChild(banner);

  var prevCursor = document.body.style.cursor;
  document.body.style.cursor = 'crosshair';
  var currentEl: HTMLElement | null = null;
  var childStack: HTMLElement[] = [];

  function getElementNode(node: Node | null): HTMLElement | null {
    if (!node) return null;
    if (node.nodeType === Node.TEXT_NODE) {
      return node.parentElement as HTMLElement | null;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      return node as HTMLElement;
    }
    return null;
  }

  function isUiElement(el: HTMLElement | null): boolean {
    if (!el) return false;
    return !!(el.closest && el.closest('[data-toc-owner="' + EXTENSION_OWNER + '"]'));
  }

  function resolveNonUiElement(el: HTMLElement | null, x: number, y: number): HTMLElement | null {
    if (!isUiElement(el)) return el;
    try {
      var stackFn = (document as any).elementsFromPoint;
      var stack: Element[] = typeof stackFn === 'function'
        ? stackFn.call(document, x, y)
        : [document.elementFromPoint(x, y)];
      for (var i = 0; i < stack.length; i++) {
        var node = getElementNode(stack[i] as Node);
        if (node && !isUiElement(node) && node !== highlight && node !== banner) return node;
      }
    } catch (_) {}
    return null;
  }

  function describeEl(el: HTMLElement): string {
    var tag = String(el.tagName || '').toLowerCase();
    var cls = el.classList && el.classList.length ? '.' + el.classList[0] : '';
    return tag + cls;
  }

  function box(el: HTMLElement): void {
    if (finished) return;
    if (!highlight) return;
    if (!el || typeof el.getBoundingClientRect !== 'function') return;
    var r = el.getBoundingClientRect();
    highlight.style.left = r.left + 'px';
    highlight.style.top = r.top + 'px';
    highlight.style.width = Math.max(0, r.width) + 'px';
    highlight.style.height = Math.max(0, r.height) + 'px';
    labelBadge.textContent = describeEl(el);
    labelBadge.style.top = r.top < 26 ? '2px' : '-22px';
  }

  var moveRaf: number | null = null;
  var pendingMove: MouseEvent | null = null;
  var finished = false;
  var cancelPick = function () {
    if (finished) return;
    finished = true;
    try {
      cleanup();
    } catch (e) {
      console.warn('[toc] cleanup failed:', e);
    }
    try {
      onCancel && onCancel();
    } catch (e) {
      console.warn('[toc] onCancel failed:', e);
    }
  };

  function processMove(e: MouseEvent): void {
    if (finished) return;
    var el = resolveNonUiElement(getElementNode(e.target as Node), e.clientX, e.clientY);
    if (el && el !== highlight && el !== banner) {
      if (el !== currentEl) {
        currentEl = el;
        childStack = [];
      }
      box(el);
    }
  }

  function move(e: MouseEvent): void {
    if (finished) return;
    pendingMove = e;
    if (moveRaf) return;
    moveRaf = requestAnimationFrame(function () {
      var evt = pendingMove;
      pendingMove = null;
      moveRaf = null;
      if (!finished && evt) processMove(evt);
    });
  }

  function click(e: MouseEvent): void {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (finished) return;
    var rawTarget = getElementNode(e.target as Node);
    if (rawTarget && rawTarget.closest && rawTarget.closest('[data-toc-picker-cancel]')) {
      cancelPick();
      return;
    }
    var el = currentEl || resolveNonUiElement(rawTarget, e.clientX, e.clientY);
    finished = true;
    cleanup();
    if (el && el !== highlight && el !== banner && onPicked) onPicked(el);
  }

  function key(e: KeyboardEvent): void {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      cancelPick();
      return;
    }
    if (e.key === 'ArrowUp' && currentEl) {
      var parent = currentEl.parentElement;
      if (parent && parent !== document.body && parent !== document.documentElement && !isUiElement(parent)) {
        e.preventDefault();
        e.stopPropagation();
        childStack.push(currentEl);
        currentEl = parent;
        box(currentEl);
      }
      return;
    }
    if (e.key === 'ArrowDown' && childStack.length > 0) {
      var prev = childStack.pop() || null;
      if (prev && prev.isConnected) {
        e.preventDefault();
        e.stopPropagation();
        currentEl = prev;
        box(currentEl);
      }
      return;
    }
    if (e.key === 'Enter' && currentEl) {
      e.preventDefault();
      e.stopPropagation();
      var picked = currentEl;
      finished = true;
      cleanup();
      if (picked && picked !== highlight && picked !== banner && onPicked) onPicked(picked);
    }
  }

  document.addEventListener('mousemove', move, true);
  document.addEventListener('click', click, true);
  var onCtx = function (e: MouseEvent): void {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    cancelPick();
  };
  document.addEventListener('contextmenu', onCtx, true);
  document.addEventListener('keydown', key, true);

  var onPageHide = function () { cancelPick(); };
  window.addEventListener('pagehide', onPageHide, true);

  var timeoutId: ReturnType<typeof setTimeout> | null = setTimeout(function () { cancelPick(); }, CFG.PICKER_TIMEOUT_MS);

  function cleanup() {
    finished = true;
    document.body.style.cursor = prevCursor || '';
    document.removeEventListener('mousemove', move, true);
    document.removeEventListener('click', click, true);
    document.removeEventListener('keydown', key, true);
    document.removeEventListener('contextmenu', onCtx, true);
    window.removeEventListener('pagehide', onPageHide, true);
    if (moveRaf) {
      cancelAnimationFrame(moveRaf);
      moveRaf = null;
    }
    pendingMove = null;
    if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
    var h = highlight;
    highlight = null;
    if (h && h.parentNode && document.contains(h)) {
      h.parentNode.removeChild(h);
    }
    var b = banner;
    banner = null;
    if (b && b.parentNode && document.contains(b)) {
      b.parentNode.removeChild(b);
    }
  }

  return { cleanup: cleanup };
}
