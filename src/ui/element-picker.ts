
'use strict';

import { msg, validateSelectorExpression, buildTocItems } from '../utils/toc-utils.js';
import { EXTENSION_OWNER, MAX_Z_INDEX } from '../utils/constants.js';
import { createOverlayDialog } from './overlay-dialog.js';

  var CFG = {
    PICKER_TIMEOUT_MS: 20000,
    PREVIEW_HIGHLIGHT_MAX: 20,
    PREVIEW_SAMPLES_MAX: 3,
  };

export function showPickerResult(
  selector: string,
  saveCb: ((selector: string, close: () => void, options?: { includeHeadings: boolean; replace?: boolean }) => void) | undefined,
  opts?: { altSelector?: string | null; includeHeadings?: boolean; maxHeadingLevel?: number; existingSelectorCount?: number }
) {
    var dlg = createOverlayDialog({ owner: EXTENSION_OWNER, title: msg('pickerResultTitle') });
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

    var close = function() {
      clearPreviewHighlights();
      origClose();
    };

    // Also clear highlights if overlay-dialog closes via Escape / backdrop
    var origRemove = wrap.remove.bind(wrap);
    wrap.remove = function() {
      clearPreviewHighlights();
      origRemove();
    };

    var textarea = document.createElement('textarea');
    textarea.className = 'toc-overlay-textarea';
    textarea.setAttribute('aria-label', msg('pickerResultTitle') || 'CSS selector');
    textarea.value = selector;
    textarea.textContent = selector;
    body.appendChild(textarea);

    // Live match count + sample texts preview
    var previewBox = document.createElement('div');
    previewBox.className = 'toc-picker-preview';
    var matchCountEl = document.createElement('div');
    matchCountEl.className = 'toc-picker-match-count';
    matchCountEl.setAttribute('role', 'status');
    var samplesEl = document.createElement('div');
    samplesEl.className = 'toc-picker-samples';
    previewBox.appendChild(matchCountEl);
    previewBox.appendChild(samplesEl);
    body.appendChild(previewBox);

    // Optional toggle: also merge page H1–H6 as indented sub-headings beneath picked items
    var includeRow = document.createElement('label');
    includeRow.className = 'toc-config-option-row';
    var includeHeadingsCheckbox = document.createElement('input');
    includeHeadingsCheckbox.type = 'checkbox';
    includeHeadingsCheckbox.checked = !!(opts && opts.includeHeadings);
    var includeText = document.createElement('span');
    var includeLabel = msg('pickerIncludeHeadings');
    includeText.textContent = (includeLabel && includeLabel !== 'pickerIncludeHeadings')
      ? includeLabel
      : 'Also include page H1–H6 as sub-headings';
    includeRow.appendChild(includeHeadingsCheckbox);
    includeRow.appendChild(includeText);
    body.appendChild(includeRow);

    function updatePreview() {
      clearPreviewHighlights();
      samplesEl.replaceChildren();
      var expr = String(textarea.value || '').trim();
      if (!expr || !validateSelectorExpression('css', expr)) {
        matchCountEl.textContent = msg('errorInvalidSelector') || 'Invalid selector.';
        matchCountEl.classList.add('toc-picker-match-invalid');
        return;
      }
      matchCountEl.classList.remove('toc-picker-match-invalid');
      var ac = new AbortController();
      previewAbort = ac;
      var includeHeadings = !!includeHeadingsCheckbox.checked;
      // Preview through the exact same buildTocItems() pipeline used after saving,
      // so the displayed count, snippets, and highlights always match the final TOC.
      Promise.resolve(buildTocItems({
        selectors: [{ type: 'css', expr: expr }],
        includeHeadings: includeHeadings,
        maxHeadingLevel: opts && opts.maxHeadingLevel
      }, ac.signal)).then(function(res: any) {
        if (ac.signal.aborted || !wrap.isConnected) return;
        if (previewAbort === ac) previewAbort = null;
        if (!res || res.aborted) return;
        var matchedItems: Array<{ el: Element; text: string; source?: string }> = Array.isArray(res.items) ? res.items : [];
        var pickedItems = includeHeadings
          ? matchedItems.filter(function(it) { return it && it.source !== 'custom-heading'; })
          : matchedItems;
        if (includeHeadings && res.meta && typeof res.meta.customCount === 'number') {
          var cCount = String(res.meta.customCount);
          var hCount = String(res.meta.headingCount || 0);
          var splitMsg = msg('pickerMatchCountWithHeadings', [cCount, hCount]);
          matchCountEl.textContent = (splitMsg && splitMsg !== 'pickerMatchCountWithHeadings')
            ? splitMsg
            : ('Matched ' + cCount + ' selected + ' + hCount + ' headings');
        } else {
          var countMsg = msg('pickerMatchCount', String(matchedItems.length));
          matchCountEl.textContent = (countMsg && countMsg !== 'pickerMatchCount')
            ? countMsg
            : ('Matched ' + matchedItems.length + ' elements');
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

        // Draw temporary non-interactive highlights over visible picked elements
        var hlCount = Math.min(pickedItems.length, CFG.PREVIEW_HIGHLIGHT_MAX);
        for (var h = 0; h < hlCount; h++) {
          try {
            var el = pickedItems[h].el;
            var r = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
            if (!r || r.width < 2 || r.height < 2) continue;
            if (r.bottom < 0 || r.top > window.innerHeight) continue;
            var boxEl = document.createElement('div');
            boxEl.setAttribute('data-toc-owner', EXTENSION_OWNER);
            boxEl.style.cssText = 'position:fixed;border:2px dashed #2f6feb;background:rgba(47,111,235,0.10);pointer-events:none;z-index:' + (MAX_Z_INDEX - 1) + ';left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px;box-sizing:border-box;';
            document.documentElement.appendChild(boxEl);
            previewOverlays.push(boxEl);
          } catch (_) {}
        }
      }).catch(function() {});
    }

    textarea.addEventListener('input', updatePreview);
    includeHeadingsCheckbox.addEventListener('change', updatePreview);

    // Optional toggle between generalized sibling selector and exact selector
    var altSelector = opts && opts.altSelector ? String(opts.altSelector).trim() : '';
    var usingAlt = false;
    var btnToggleAlt: HTMLButtonElement | null = null;
    if (altSelector && altSelector !== selector) {
      btnToggleAlt = document.createElement('button');
      btnToggleAlt.type = 'button';
      btnToggleAlt.className = 'toc-btn';
      btnToggleAlt.dataset.act = 'toggle-alt';
      var syncToggleLabel = function() {
        if (!btnToggleAlt) return;
        var key = usingAlt ? 'pickerUseSimilar' : 'pickerUseExact';
        var fallback = usingAlt ? 'Match similar' : 'Exact match';
        var label = msg(key);
        btnToggleAlt.textContent = (label && label !== key) ? label : fallback;
      };
      syncToggleLabel();
      actions.appendChild(btnToggleAlt);
    }

    var existingCount = opts && typeof opts.existingSelectorCount === 'number' ? opts.existingSelectorCount : 0;

    var btnSave = document.createElement('button');
    btnSave.type = 'button';
    btnSave.className = 'toc-btn toc-btn-primary';
    if (existingCount > 0) {
      btnSave.dataset.act = 'save-replace';
      var replaceLabel = msg('buttonReplaceConfig');
      var replaceText = (replaceLabel && replaceLabel !== 'buttonReplaceConfig') ? replaceLabel : 'Replace config';
      btnSave.textContent = replaceText;
      btnSave.setAttribute('aria-label', replaceText);

      var btnAppend = document.createElement('button');
      btnAppend.type = 'button';
      btnAppend.className = 'toc-btn';
      btnAppend.dataset.act = 'save-append';
      var appendLabel = msg('buttonAppendSelector');
      var appendText = (appendLabel && appendLabel !== 'buttonAppendSelector') ? appendLabel : 'Append';
      btnAppend.textContent = appendText;
      btnAppend.setAttribute('aria-label', appendText);
      actions.appendChild(btnAppend);
    } else {
      btnSave.dataset.act = 'save';
      btnSave.textContent = msg('buttonSaveAsConfig');
      btnSave.setAttribute('aria-label', msg('buttonSaveAsConfig'));
    }

    var btnClose = document.createElement('button');
    btnClose.type = 'button';
    btnClose.className = 'toc-btn';
    btnClose.dataset.act = 'close';
    btnClose.textContent = msg('buttonClose');
    btnClose.setAttribute('aria-label', msg('buttonClose'));

    actions.appendChild(btnSave);
    actions.appendChild(btnClose);

    wrap.addEventListener('click', function(e) {
      var target = e && e.target;
      var btn = target && (target as HTMLElement).closest ? (target as HTMLElement).closest('[data-act]') : null;
      if (!btn) return;
      var act = (btn as HTMLElement).dataset.act;
      if (act === 'close') close();
      if (act === 'toggle-alt' && altSelector) {
        usingAlt = !usingAlt;
        textarea.value = usingAlt ? altSelector : selector;
        if (btnToggleAlt) {
          var key = usingAlt ? 'pickerUseSimilar' : 'pickerUseExact';
          var fallback = usingAlt ? 'Match similar' : 'Exact match';
          var label = msg(key);
          btnToggleAlt.textContent = (label && label !== key) ? label : fallback;
        }
        updatePreview();
      }
      if (act === 'save' || act === 'save-replace' || act === 'save-append') {
        var currentVal = String(textarea.value || '').trim();
        var shouldReplace = act === 'save-replace';
        try {
          saveCb && saveCb(currentVal, close, {
            includeHeadings: !!includeHeadingsCheckbox.checked,
            replace: shouldReplace
          });
        } catch (e) { console.warn('[toc] saveCb error:', e); }
      }
    });
    updatePreview();
    dlg.mount(btnSave);
    return { close: close };
  }

export function createElementPicker(onPicked: ((el: HTMLElement) => void) | undefined, onCancel: (() => void) | undefined) {
    if (!document.body) {
      console.warn('[toc] DOM not ready, cannot start element picker');
      onCancel && onCancel();
      return { cleanup: function() {} };
    }

    var highlight: HTMLDivElement | null = document.createElement('div');
    highlight.setAttribute('data-toc-owner', EXTENSION_OWNER);
    highlight.style.cssText = 'position:fixed;border:2px solid #2f6feb;background:rgba(47,111,235,0.08);pointer-events:none;z-index:' + MAX_Z_INDEX + ';left:0;top:0;width:0;height:0;box-sizing:border-box;';
    var labelBadge = document.createElement('div');
    labelBadge.style.cssText = 'position:absolute;left:-2px;top:-22px;background:#2f6feb;color:#fff;font:11px/1.3 -apple-system,BlinkMacSystemFont,sans-serif;padding:2px 6px;border-radius:4px;white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis;pointer-events:none;';
    highlight.appendChild(labelBadge);
    document.documentElement.appendChild(highlight);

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
      // The pointer landed on (or was retargeted to) the extension's own UI.
      // elementFromPoint returns only the topmost element — our shadow host — so
      // walk the full paint stack via elementsFromPoint to find the first real
      // page element beneath it. This lets users pick elements visually occluded
      // by the dock/panel instead of being blocked by them.
      try {
        var stackFn = (document as any).elementsFromPoint;
        var stack: Element[] = typeof stackFn === 'function'
          ? stackFn.call(document, x, y)
          : [document.elementFromPoint(x, y)];
        for (var i = 0; i < stack.length; i++) {
          var node = getElementNode(stack[i] as Node);
          if (node && !isUiElement(node) && node !== highlight) return node;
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
      var left = r.left;
      var top = r.top;
      highlight.style.left = left + 'px';
      highlight.style.top = top + 'px';
      highlight.style.width = Math.max(0, r.width) + 'px';
      highlight.style.height = Math.max(0, r.height) + 'px';
      labelBadge.textContent = describeEl(el);
      labelBadge.style.top = top < 26 ? '2px' : '-22px';
    }

    var moveRaf: number | null = null;
    var pendingMove: MouseEvent | null = null;
    var finished = false;
    var cancelPick = function() {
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
      if (el && el !== highlight) {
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
      moveRaf = requestAnimationFrame(function() {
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
      var el = currentEl || resolveNonUiElement(getElementNode(e.target as Node), e.clientX, e.clientY);
      finished = true;
      cleanup();
      if (el && el !== highlight && onPicked) onPicked(el);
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
        if (picked && picked !== highlight && onPicked) onPicked(picked);
      }
    }

    document.addEventListener('mousemove', move, true);
    document.addEventListener('click', click, true);
    var onCtx = function(e: MouseEvent): void {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      cancelPick();
    };
    document.addEventListener('contextmenu', onCtx, true);
    document.addEventListener('keydown', key, true);

    var onPageHide = function() { cancelPick(); };
    window.addEventListener('pagehide', onPageHide, true);

    var timeoutId: ReturnType<typeof setTimeout> | null = setTimeout(function() { cancelPick(); }, CFG.PICKER_TIMEOUT_MS);

    function cleanup() {
      finished = true;
      // Restore cursor first, before removing listeners that might reference it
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
    }

    return { cleanup: cleanup };
  }
