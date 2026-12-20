'use strict';

import { msg, validateSelectorExpression, buildTocItems } from '../utils/toc-utils.js';
import { EXTENSION_OWNER, MAX_Z_INDEX } from '../utils/constants.js';
import { createOverlayDialog } from './overlay-dialog.js';

var CFG = {
  PICKER_TIMEOUT_MS: 45000,
  PREVIEW_HIGHLIGHT_MAX: 20,
  PREVIEW_SAMPLES_MAX: 4,
};

export interface PickerSaveOptions {
  scopeSelector?: string | null;
}

export interface PickerCandidateOption {
  selector: string;
  matchCount: number;
  kind?: string;
}

export interface PickerSessionSnapshot {
  selector: string;
  scopeSelector: string;
}

export interface ShowPickerResultOptions {
  altSelector?: string | null;
  candidates?: PickerCandidateOption[];
  scopeSelector?: string;
  maxHeadingLevel?: number;
  onPickScope?: (state: PickerSessionSnapshot) => void;
  onRepick?: () => void;
}

export interface ShowScopePickerResultOptions {
  existingSelectors?: Array<{ type: string; expr: string }>;
  maxHeadingLevel?: number;
  onRepick?: () => void;
}

function labelOr(key: string, fallback: string, subs?: string | string[]): string {
  var val = msg(key, subs);
  return (val && val !== key) ? val : fallback;
}

function drawOverlayBoxes(
  previewOverlays: HTMLDivElement[],
  elements: Element[],
  maxCount: number,
  borderColor: string,
  bgColor: string
) {
  var count = Math.min(elements.length, maxCount);
  for (var h = 0; h < count; h++) {
    try {
      var el = elements[h];
      var r = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (!r || r.width < 2 || r.height < 2) continue;
      if (r.bottom < 0 || r.top > window.innerHeight) continue;
      var boxEl = document.createElement('div');
      boxEl.setAttribute('data-toc-owner', EXTENSION_OWNER);
      boxEl.style.cssText = 'position:fixed;border:2px dashed ' + borderColor + ';border-radius:6px;background:' + bgColor + ';box-shadow:0 0 0 1px rgba(255,255,255,0.35) inset;pointer-events:none;z-index:' + (MAX_Z_INDEX - 1) + ';left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px;box-sizing:border-box;';
      document.documentElement.appendChild(boxEl);
      previewOverlays.push(boxEl);
    } catch (_) {}
  }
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

  // Build deduplicated candidate list for visual scope switching (zero CSS exposed)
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

  var currentSelector = (candidateList[candidateIndex] && candidateList[candidateIndex].selector) || String(selector || '').trim();
  var currentScopeSelector = (opts && typeof opts.scopeSelector === 'string') ? opts.scopeSelector.trim() : '';

  // =========================================================================
  // 1. Live Match Preview (Zero CSS exposed)
  // =========================================================================

  var previewBox = document.createElement('div');
  previewBox.className = 'toc-picker-preview';
  var matchHeader = document.createElement('div');
  matchHeader.className = 'toc-picker-match-header';
  var matchCountEl = document.createElement('div');
  matchCountEl.className = 'toc-picker-match-count';
  matchCountEl.setAttribute('role', 'status');
  matchHeader.appendChild(matchCountEl);

  var samplesEl = document.createElement('div');
  samplesEl.className = 'toc-picker-samples';
  previewBox.appendChild(matchHeader);
  previewBox.appendChild(samplesEl);
  body.appendChild(previewBox);

  // =========================================================================
  // 2. Quick Visual Refinement Buttons
  // =========================================================================

  var refineRow = document.createElement('div');
  refineRow.className = 'toc-picker-refine-row';
  var hasRefineButtons = false;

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

  // =========================================================================
  // 3. Optional Conversation / Content Area Row (Scope Selector)
  // =========================================================================

  var scopeRow = document.createElement('div');
  scopeRow.className = 'toc-picker-scope-row';
  var scopeStatusEl = document.createElement('span');
  scopeStatusEl.className = 'toc-picker-scope-status';
  var scopeBtns = document.createElement('span');
  scopeBtns.className = 'toc-picker-scope-actions';
  var btnPickScope: HTMLButtonElement | null = null;
  var btnClearScope: HTMLButtonElement | null = null;

  if (opts && typeof opts.onPickScope === 'function') {
    btnPickScope = document.createElement('button');
    btnPickScope.type = 'button';
    btnPickScope.className = 'toc-btn toc-btn-subtle';
    btnPickScope.dataset.act = 'pick-scope';
    scopeBtns.appendChild(btnPickScope);

    btnClearScope = document.createElement('button');
    btnClearScope.type = 'button';
    btnClearScope.className = 'toc-btn toc-btn-clear';
    btnClearScope.dataset.act = 'clear-scope';
    btnClearScope.textContent = labelOr('pickerClearScope', 'Clear');
    scopeBtns.appendChild(btnClearScope);

    scopeRow.appendChild(scopeStatusEl);
    scopeRow.appendChild(scopeBtns);
    body.appendChild(scopeRow);
  }

  // =========================================================================
  // 4. Preview, Highlights & State Sync
  // =========================================================================

  function syncScopeButton() {
    if (!btnCycleScope) return;
    var total = candidateList.length;
    var cur = candidateIndex + 1;
    btnCycleScope.textContent = labelOr('pickerSwitchScope', 'Adjust scope (' + cur + '/' + total + ')', [String(cur), String(total)]);
  }

  function syncScopeAreaRow() {
    if (!scopeRow.parentNode) return;
    if (currentScopeSelector) {
      scopeStatusEl.textContent = labelOr('pickerScopeBound', 'Conversation area set');
      if (btnPickScope) btnPickScope.textContent = labelOr('pickerRepickScope', 'Re-pick area');
      if (btnClearScope) btnClearScope.hidden = false;
    } else {
      scopeStatusEl.textContent = labelOr('pickerScopeAutoHint', 'Headings auto-scoped; pick area if extra headings appear');
      if (btnPickScope) btnPickScope.textContent = labelOr('pickerPickScope', 'Pick area');
      if (btnClearScope) btnClearScope.hidden = true;
    }
  }

  function getSnapshot(): PickerSessionSnapshot {
    return {
      selector: currentSelector,
      scopeSelector: currentScopeSelector
    };
  }

  function updatePreview() {
    clearPreviewHighlights();
    samplesEl.replaceChildren();
    syncScopeButton();
    syncScopeAreaRow();

    var expr = currentSelector;
    var scopeExpr = currentScopeSelector;
    if (!expr || !validateSelectorExpression('css', expr)) {
      matchCountEl.textContent = labelOr('errorInvalidSelector', 'Invalid selector.');
      matchCountEl.classList.add('toc-picker-match-invalid');
      return;
    }
    if (scopeExpr && !validateSelectorExpression('css', scopeExpr)) {
      matchCountEl.textContent = labelOr('errorInvalidSelector', 'Invalid selector.');
      matchCountEl.classList.add('toc-picker-match-invalid');
      return;
    }
    matchCountEl.classList.remove('toc-picker-match-invalid');

    var scopeEl: Element | null = null;
    if (scopeExpr) {
      try { scopeEl = document.querySelector(scopeExpr); } catch (_) { scopeEl = null; }
    }

    var ac = new AbortController();
    previewAbort = ac;

    // Preview through the exact same buildTocItems() pipeline used after saving
    // (H1-H6 sub-headings are always included by default).
    Promise.resolve(buildTocItems({
      selectors: [{ type: 'css', expr: expr }],
      scopeSelector: scopeExpr || undefined,
      maxHeadingLevel: opts && opts.maxHeadingLevel
    }, ac.signal)).then(function (res: any) {
      if (ac.signal.aborted || !wrap.isConnected) return;
      if (previewAbort === ac) previewAbort = null;
      if (!res || res.aborted) return;

      var matchedItems: Array<{ el: Element; text: string; source?: string }> = Array.isArray(res.items) ? res.items : [];
      var pickedItems = matchedItems.filter(function (it) { return it && it.source !== 'custom-heading'; });

      if (res.meta && typeof res.meta.customCount === 'number') {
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

      if (scopeEl) {
        drawOverlayBoxes(previewOverlays, [scopeEl], 1, '#0d9488', 'rgba(13,148,136,0.07)');
      }
      drawOverlayBoxes(
        previewOverlays,
        pickedItems.map(function (it) { return it.el; }),
        CFG.PREVIEW_HIGHLIGHT_MAX,
        '#4f46e5',
        'rgba(79,70,229,0.10)'
      );
    }).catch(function () {});
  }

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
      currentSelector = candidateList[candidateIndex].selector;
      updatePreview();
      return;
    }
    if (act === 'pick-scope' && opts && typeof opts.onPickScope === 'function') {
      var snap3 = getSnapshot();
      close();
      opts.onPickScope(snap3);
      return;
    }
    if (act === 'clear-scope') {
      currentScopeSelector = '';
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
      try {
        saveCb && saveCb(snap.selector, close, {
          scopeSelector: snap.scopeSelector || null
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

/**
 * Confirmation dialog for standalone "Pick conversation / content area" (`scopeSelector`).
 * Shows a teal dashed box around the selected area on the page, matched heading/item
 * counts and samples inside that area, and a one-click "Switch area" cycler.
 */
export function showScopePickerResult(
  candidates: PickerCandidateOption[],
  saveCb: ((scopeSelector: string, close: () => void) => void) | undefined,
  opts?: ShowScopePickerResultOptions
) {
  var dlg = createOverlayDialog({
    owner: EXTENSION_OWNER,
    title: labelOr('pickerConfirmScopeTitle', 'Confirm Conversation Area')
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

  var origRemove = wrap.remove.bind(wrap);
  wrap.remove = function () {
    clearPreviewHighlights();
    origRemove();
  };

  var candidateList: PickerCandidateOption[] = Array.isArray(candidates)
    ? candidates.filter(function (c) { return !!(c && c.selector && String(c.selector).trim()); })
    : [];
  var candidateIndex = 0;

  var previewBox = document.createElement('div');
  previewBox.className = 'toc-picker-preview';
  var matchHeader = document.createElement('div');
  matchHeader.className = 'toc-picker-match-header';
  var matchCountEl = document.createElement('div');
  matchCountEl.className = 'toc-picker-match-count';
  matchCountEl.setAttribute('role', 'status');
  matchHeader.appendChild(matchCountEl);

  var samplesEl = document.createElement('div');
  samplesEl.className = 'toc-picker-samples';
  previewBox.appendChild(matchHeader);
  previewBox.appendChild(samplesEl);
  body.appendChild(previewBox);

  var refineRow = document.createElement('div');
  refineRow.className = 'toc-picker-refine-row';
  var btnCycleArea: HTMLButtonElement | null = null;
  if (candidateList.length > 1) {
    btnCycleArea = document.createElement('button');
    btnCycleArea.type = 'button';
    btnCycleArea.className = 'toc-btn toc-btn-subtle';
    btnCycleArea.dataset.act = 'cycle-area';
    refineRow.appendChild(btnCycleArea);
  }
  if (opts && typeof opts.onRepick === 'function') {
    var btnRepick = document.createElement('button');
    btnRepick.type = 'button';
    btnRepick.className = 'toc-btn toc-btn-subtle';
    btnRepick.dataset.act = 'repick';
    btnRepick.textContent = labelOr('pickerRepickScope', 'Re-pick area');
    refineRow.appendChild(btnRepick);
  }
  if (refineRow.children.length > 0) {
    body.appendChild(refineRow);
  }

  function currentScope(): string {
    return (candidateList[candidateIndex] && candidateList[candidateIndex].selector) || '';
  }

  function syncCycleBtn() {
    if (!btnCycleArea) return;
    var cur = candidateIndex + 1;
    var total = candidateList.length;
    btnCycleArea.textContent = labelOr('pickerSwitchArea', 'Switch area (' + cur + '/' + total + ')', [String(cur), String(total)]);
  }

  function updatePreview() {
    clearPreviewHighlights();
    samplesEl.replaceChildren();
    syncCycleBtn();

    var scopeExpr = currentScope();
    if (!scopeExpr || !validateSelectorExpression('css', scopeExpr)) {
      matchCountEl.textContent = labelOr('errorInvalidSelector', 'Invalid selector.');
      matchCountEl.classList.add('toc-picker-match-invalid');
      return;
    }
    matchCountEl.classList.remove('toc-picker-match-invalid');

    var scopeEl: Element | null = null;
    try { scopeEl = document.querySelector(scopeExpr); } catch (_) { scopeEl = null; }
    if (scopeEl) {
      drawOverlayBoxes(previewOverlays, [scopeEl], 1, '#0d9488', 'rgba(13,148,136,0.09)');
    }

    var ac = new AbortController();
    previewAbort = ac;

    var existingSelectors = (opts && Array.isArray(opts.existingSelectors)) ? opts.existingSelectors : [];
    Promise.resolve(buildTocItems({
      selectors: existingSelectors,
      scopeSelector: scopeExpr,
      maxHeadingLevel: opts && opts.maxHeadingLevel
    }, ac.signal)).then(function (res: any) {
      if (ac.signal.aborted || !wrap.isConnected) return;
      if (previewAbort === ac) previewAbort = null;
      if (!res || res.aborted) return;

      var matchedItems: Array<{ el: Element; text: string; source?: string }> = Array.isArray(res.items) ? res.items : [];
      if (res.meta && typeof res.meta.customCount === 'number') {
        matchCountEl.textContent = labelOr(
          'pickerMatchCountWithHeadings',
          'Matched ' + res.meta.customCount + ' selected + ' + (res.meta.headingCount || 0) + ' headings',
          [String(res.meta.customCount), String(res.meta.headingCount || 0)]
        );
      } else {
        matchCountEl.textContent = labelOr(
          'pickerScopeMatchCount',
          'Found ' + matchedItems.length + ' headings in this area',
          String(matchedItems.length)
        );
      }

      samplesEl.replaceChildren();
      var shown = 0;
      for (var s = 0; s < matchedItems.length && shown < CFG.PREVIEW_SAMPLES_MAX; s++) {
        var txt = String(matchedItems[s].text || '').trim();
        if (!txt) continue;
        var row = document.createElement('div');
        row.className = 'toc-picker-sample';
        row.textContent = txt.length > 60 ? txt.slice(0, 60) + '…' : txt;
        samplesEl.appendChild(row);
        shown++;
      }
    }).catch(function () {});
  }

  var btnSave = document.createElement('button');
  btnSave.type = 'button';
  btnSave.className = 'toc-btn toc-btn-primary';
  btnSave.dataset.act = 'save';
  btnSave.textContent = labelOr('buttonSaveArea', 'Save area');
  btnSave.setAttribute('aria-label', btnSave.textContent);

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
    if (act === 'close') { close(); return; }
    if (act === 'cycle-area' && candidateList.length > 1) {
      candidateIndex = (candidateIndex + 1) % candidateList.length;
      updatePreview();
      return;
    }
    if (act === 'repick' && opts && typeof opts.onRepick === 'function') {
      close();
      opts.onRepick();
      return;
    }
    if (act === 'save') {
      var scopeExpr = currentScope();
      try {
        saveCb && saveCb(scopeExpr, close);
      } catch (err) {
        console.warn('[toc] scope saveCb error:', err);
      }
    }
  });

  updatePreview();
  dlg.mount(btnSave);
  return { close: close };
}

export interface ElementPickerOptions {
  mode?: 'primary' | 'scope';
  hintText?: string;
}

export interface ElementPickMeta {
  userAdjusted: boolean;
}

export function createElementPicker(
  onPicked: ((el: HTMLElement, meta?: ElementPickMeta) => void) | undefined,
  onCancel: (() => void) | undefined,
  opts?: ElementPickerOptions
) {
  if (!document.body) {
    console.warn('[toc] DOM not ready, cannot start element picker');
    onCancel && onCancel();
    return { cleanup: function () {} };
  }

  var mode = (opts && opts.mode) || 'primary';
  var accentColor = mode === 'scope' ? '#0d9488' : '#4f46e5';
  var accentFill = mode === 'scope' ? 'rgba(13,148,136,0.10)' : 'rgba(79,70,229,0.10)';
  var accentGlow = mode === 'scope' ? 'rgba(13,148,136,0.28)' : 'rgba(79,70,229,0.28)';

  var highlight: HTMLDivElement | null = document.createElement('div');
  highlight.setAttribute('data-toc-owner', EXTENSION_OWNER);
  highlight.style.cssText = 'position:fixed;border:2px solid ' + accentColor + ';border-radius:6px;background:' + accentFill + ';box-shadow:0 0 0 1px rgba(255,255,255,0.45) inset,0 4px 16px ' + accentGlow + ';pointer-events:none;z-index:' + MAX_Z_INDEX + ';left:0;top:0;width:0;height:0;box-sizing:border-box;';
  var labelBadge = document.createElement('div');
  labelBadge.style.cssText = 'position:absolute;left:-2px;top:-25px;background:' + accentColor + ';color:#fff;font:500 11px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;padding:2px 8px;border-radius:6px;box-shadow:0 3px 10px rgba(15,23,42,0.22);white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis;pointer-events:none;';
  highlight.appendChild(labelBadge);
  document.documentElement.appendChild(highlight);

  // Slim top floating frosted-glass guidance bar so users always know what to click
  var banner: HTMLDivElement | null = document.createElement('div');
  banner.setAttribute('data-toc-owner', EXTENSION_OWNER);
  banner.style.cssText = 'position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:' + MAX_Z_INDEX + ';display:flex;align-items:center;gap:10px;padding:8px 14px;border-radius:999px;background:rgba(17,24,39,0.86);-webkit-backdrop-filter:blur(16px) saturate(180%);backdrop-filter:blur(16px) saturate(180%);border:1px solid rgba(255,255,255,0.14);color:#f9fafb;font:500 13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;box-shadow:0 12px 32px rgba(0,0,0,0.32),inset 0 1px 0 rgba(255,255,255,0.10);max-width:calc(100vw - 32px);pointer-events:none;';
  var dot = document.createElement('span');
  dot.style.cssText = 'width:8px;height:8px;border-radius:999px;background:' + accentColor + ';box-shadow:0 0 0 3px ' + accentGlow + ';flex:0 0 auto;';
  var hintSpan = document.createElement('span');
  var defaultHint = mode === 'scope'
    ? labelOr('pickerHintScope', 'Click the conversation or content area · ↑ expand / ↓ shrink · Esc cancel')
    : labelOr('pickerHintPrimary', 'Click a prompt or heading to build TOC · ↑↓ adjust level · Esc cancel');
  hintSpan.textContent = (opts && opts.hintText) || defaultHint;
  hintSpan.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
  var cancelBannerBtn = document.createElement('button');
  cancelBannerBtn.type = 'button';
  cancelBannerBtn.dataset.tocPickerCancel = '1';
  cancelBannerBtn.textContent = labelOr('buttonCancel', 'Cancel');
  cancelBannerBtn.style.cssText = 'pointer-events:auto;cursor:pointer;border:1px solid rgba(255,255,255,0.24);background:rgba(255,255,255,0.12);color:#fff;border-radius:999px;padding:3px 11px;font:500 12px/1.35 inherit;flex:0 0 auto;';
  banner.appendChild(dot);
  banner.appendChild(hintSpan);
  banner.appendChild(cancelBannerBtn);
  document.documentElement.appendChild(banner);

  var prevCursor = document.body.style.cursor;
  document.body.style.cursor = 'crosshair';
  var currentEl: HTMLElement | null = null;
  var childStack: HTMLElement[] = [];
  var userAdjusted = false;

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
    labelBadge.style.top = r.top < 28 ? '4px' : '-25px';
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
        userAdjusted = false;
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
    var adjusted = userAdjusted;
    finished = true;
    cleanup();
    if (el && el !== highlight && el !== banner && onPicked) onPicked(el, { userAdjusted: adjusted });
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
        userAdjusted = true;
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
        userAdjusted = true;
        box(currentEl);
      }
      return;
    }
    if (e.key === 'Enter' && currentEl) {
      e.preventDefault();
      e.stopPropagation();
      var picked = currentEl;
      var adjusted = userAdjusted;
      finished = true;
      cleanup();
      if (picked && picked !== highlight && picked !== banner && onPicked) onPicked(picked, { userAdjusted: adjusted });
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
