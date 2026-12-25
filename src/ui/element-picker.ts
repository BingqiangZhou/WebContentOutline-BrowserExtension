import { msg, isValidCssSelector, safe } from '../utils/core-utils.js';
import { buildTocItems, type TocBuildResult } from '../utils/toc-builder.js';
import { EXTENSION_OWNER, MAX_Z_INDEX } from '../utils/constants.js';
import { createOverlayDialog } from './overlay-dialog.js';

const CFG = {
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
  const val = msg(key, subs);
  return val && val !== key ? val : fallback;
}

function drawOverlayBoxes(
  previewOverlays: HTMLDivElement[],
  elements: Element[],
  maxCount: number,
  borderColor: string,
  bgColor: string
) {
  const count = Math.min(elements.length, maxCount);
  for (let h = 0; h < count; h++) {
    try {
      const el = elements[h];
      const r = el?.getBoundingClientRect?.();
      if (!r || r.width < 2 || r.height < 2) continue;
      if (r.bottom < 0 || r.top > window.innerHeight) continue;
      const boxEl = document.createElement('div');
      boxEl.setAttribute('data-toc-owner', EXTENSION_OWNER);
      boxEl.style.cssText =
        `position:fixed;border:2px dashed ${borderColor};border-radius:6px;background:${bgColor};` +
        `box-shadow:0 0 0 1px rgba(255,255,255,0.35) inset;pointer-events:none;z-index:${MAX_Z_INDEX - 1};` +
        `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;box-sizing:border-box;`;
      document.documentElement.appendChild(boxEl);
      previewOverlays.push(boxEl);
    } catch {
      // Skip host elements whose geometry cannot be measured
    }
  }
}

function renderSampleRows(container: HTMLElement, items: Array<{ text: string }>): void {
  container.replaceChildren();
  let shown = 0;
  for (let s = 0; s < items.length && shown < CFG.PREVIEW_SAMPLES_MAX; s++) {
    const txt = String(items[s].text || '').trim();
    if (!txt) continue;
    const row = document.createElement('div');
    row.className = 'toc-picker-sample';
    row.textContent = txt.length > 60 ? `${txt.slice(0, 60)}…` : txt;
    container.appendChild(row);
    shown++;
  }
}

/** Shared preview dialog scaffolding used by both element-pick and scope-pick confirmation dialogs. */
function createPickerPreviewDialog(title: string, saveLabel: string) {
  const dlg = createOverlayDialog({ owner: EXTENSION_OWNER, title });
  const { wrap, body, actions, close: origClose } = dlg;

  let previewAbort: AbortController | null = null;
  let previewOverlays: HTMLDivElement[] = [];

  function clearPreviewHighlights() {
    if (previewAbort) {
      const prev = previewAbort;
      safe(() => prev.abort());
      previewAbort = null;
    }
    for (const overlay of previewOverlays) {
      safe(() => overlay.remove());
    }
    previewOverlays = [];
  }

  const close = () => {
    clearPreviewHighlights();
    origClose();
  };

  const origRemove = wrap.remove.bind(wrap);
  wrap.remove = () => {
    clearPreviewHighlights();
    origRemove();
  };

  const previewBox = document.createElement('div');
  previewBox.className = 'toc-picker-preview';
  const matchHeader = document.createElement('div');
  matchHeader.className = 'toc-picker-match-header';
  const matchCountEl = document.createElement('div');
  matchCountEl.className = 'toc-picker-match-count';
  matchCountEl.setAttribute('role', 'status');
  matchHeader.appendChild(matchCountEl);
  const samplesEl = document.createElement('div');
  samplesEl.className = 'toc-picker-samples';
  previewBox.append(matchHeader, samplesEl);
  body.appendChild(previewBox);

  const refineRow = document.createElement('div');
  refineRow.className = 'toc-picker-refine-row';

  const btnSave = document.createElement('button');
  btnSave.type = 'button';
  btnSave.className = 'toc-btn toc-btn-primary';
  btnSave.dataset.act = 'save';
  btnSave.textContent = saveLabel;
  btnSave.setAttribute('aria-label', saveLabel);

  const btnClose = document.createElement('button');
  btnClose.type = 'button';
  btnClose.className = 'toc-btn';
  btnClose.dataset.act = 'close';
  btnClose.textContent = labelOr('buttonClose', 'Close');
  btnClose.setAttribute('aria-label', btnClose.textContent);

  actions.append(btnSave, btnClose);

  function startPreviewRun(): AbortController {
    clearPreviewHighlights();
    samplesEl.replaceChildren();
    const ac = new AbortController();
    previewAbort = ac;
    return ac;
  }

  function showInvalid() {
    matchCountEl.textContent = labelOr('errorInvalidSelector', 'Invalid selector.');
    matchCountEl.classList.add('toc-picker-match-invalid');
  }

  function clearInvalid() {
    matchCountEl.classList.remove('toc-picker-match-invalid');
  }

  function highlight(elements: Element[], maxCount: number, borderColor: string, bgColor: string) {
    drawOverlayBoxes(previewOverlays, elements, maxCount, borderColor, bgColor);
  }

  function isCurrentRun(ac: AbortController): boolean {
    if (ac.signal.aborted || !wrap.isConnected) return false;
    if (previewAbort === ac) previewAbort = null;
    return true;
  }

  return {
    wrap,
    body,
    refineRow,
    matchCountEl,
    samplesEl,
    btnSave,
    close,
    mount: () => dlg.mount(btnSave),
    startPreviewRun,
    isCurrentRun,
    showInvalid,
    clearInvalid,
    highlight,
  };
}

export function showPickerResult(
  selector: string,
  saveCb: ((selector: string, close: () => void, options?: PickerSaveOptions) => void) | undefined,
  opts?: ShowPickerResultOptions
) {
  const ui = createPickerPreviewDialog(
    labelOr('pickerConfirmTitle', 'Confirm TOC Elements'),
    labelOr('buttonSaveAsConfig', 'Save config')
  );

  // Deduplicated candidate list for visual scope switching
  const candidateList: PickerCandidateOption[] = [];
  const seenCand = new Set<string>();
  const pushCandidate = (sel: string, matchCount: number, kind?: string) => {
    const trimmed = String(sel || '').trim();
    if (!trimmed || seenCand.has(trimmed)) return;
    seenCand.add(trimmed);
    candidateList.push({ selector: trimmed, matchCount, kind });
  };
  for (const c of opts?.candidates || []) pushCandidate(c.selector, c.matchCount, c.kind);
  pushCandidate(selector, 0, 'primary');
  if (opts?.altSelector) pushCandidate(opts.altSelector, 0, 'exact');

  let candidateIndex = Math.max(
    0,
    candidateList.findIndex((c) => c.selector === String(selector || '').trim())
  );
  let currentSelector = candidateList[candidateIndex]?.selector || String(selector || '').trim();
  let currentScopeSelector = typeof opts?.scopeSelector === 'string' ? opts.scopeSelector.trim() : '';

  let btnCycleScope: HTMLButtonElement | null = null;
  if (candidateList.length > 1) {
    btnCycleScope = document.createElement('button');
    btnCycleScope.type = 'button';
    btnCycleScope.className = 'toc-btn toc-btn-subtle';
    btnCycleScope.dataset.act = 'cycle-candidate';
    ui.refineRow.appendChild(btnCycleScope);
  }
  if (opts?.onRepick) {
    const btnRepick = document.createElement('button');
    btnRepick.type = 'button';
    btnRepick.className = 'toc-btn toc-btn-subtle';
    btnRepick.dataset.act = 'repick';
    btnRepick.textContent = labelOr('pickerRepick', 'Re-pick');
    ui.refineRow.appendChild(btnRepick);
  }
  if (ui.refineRow.children.length > 0) ui.body.appendChild(ui.refineRow);

  // Optional conversation / content area row
  const scopeRow = document.createElement('div');
  scopeRow.className = 'toc-picker-scope-row';
  const scopeStatusEl = document.createElement('span');
  scopeStatusEl.className = 'toc-picker-scope-status';
  const scopeBtns = document.createElement('span');
  scopeBtns.className = 'toc-picker-scope-actions';
  let btnPickScope: HTMLButtonElement | null = null;
  let btnClearScope: HTMLButtonElement | null = null;

  if (opts?.onPickScope) {
    btnPickScope = document.createElement('button');
    btnPickScope.type = 'button';
    btnPickScope.className = 'toc-btn toc-btn-subtle';
    btnPickScope.dataset.act = 'pick-scope';
    btnClearScope = document.createElement('button');
    btnClearScope.type = 'button';
    btnClearScope.className = 'toc-btn toc-btn-clear';
    btnClearScope.dataset.act = 'clear-scope';
    btnClearScope.textContent = labelOr('pickerClearScope', 'Clear');
    scopeBtns.append(btnPickScope, btnClearScope);
    scopeRow.append(scopeStatusEl, scopeBtns);
    ui.body.appendChild(scopeRow);
  }

  function syncControls() {
    if (btnCycleScope) {
      const cur = candidateIndex + 1;
      const total = candidateList.length;
      btnCycleScope.textContent = labelOr('pickerSwitchScope', `Adjust scope (${cur}/${total})`, [String(cur), String(total)]);
    }
    if (scopeRow.parentNode) {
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
  }

  function updatePreview() {
    const ac = ui.startPreviewRun();
    syncControls();

    const expr = currentSelector;
    const scopeExpr = currentScopeSelector;
    if (!expr || !isValidCssSelector(expr) || (scopeExpr && !isValidCssSelector(scopeExpr))) {
      ui.showInvalid();
      return;
    }
    ui.clearInvalid();

    let scopeEl: Element | null = null;
    if (scopeExpr) {
      try { scopeEl = document.querySelector(scopeExpr); } catch { scopeEl = null; }
    }

    Promise.resolve(
      buildTocItems(
        {
          selectors: [{ type: 'css', expr }],
          scopeSelector: scopeExpr || undefined,
        },
        {
          maxHeadingLevel: opts?.maxHeadingLevel,
          signal: ac.signal,
        }
      )
    )
      .then((res: TocBuildResult) => {
        if (!ui.isCurrentRun(ac) || !res || 'aborted' in res) return;
        const matchedItems = res.items;
        const pickedItems = matchedItems.filter((it) => it && it.source !== 'custom-heading');

        if (typeof res.meta.customCount === 'number') {
          const cCount = String(res.meta.customCount);
          const hCount = String(res.meta.headingCount || 0);
          ui.matchCountEl.textContent = labelOr(
            'pickerMatchCountWithHeadings',
            `Matched ${cCount} selected + ${hCount} headings`,
            [cCount, hCount]
          );
        } else {
          ui.matchCountEl.textContent = labelOr(
            'pickerMatchCount',
            `Matched ${matchedItems.length} elements`,
            String(matchedItems.length)
          );
        }

        renderSampleRows(ui.samplesEl, pickedItems.length > 0 ? pickedItems : matchedItems);
        if (scopeEl) ui.highlight([scopeEl], 1, '#0d9488', 'rgba(13,148,136,0.07)');
        ui.highlight(pickedItems.map((it) => it.el), CFG.PREVIEW_HIGHLIGHT_MAX, '#4f46e5', 'rgba(79,70,229,0.10)');
      })
      .catch(() => {});
  }

  ui.wrap.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest?.('[data-act]') as HTMLElement | null;
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'close') { ui.close(); return; }
    if (act === 'cycle-candidate' && candidateList.length > 1) {
      candidateIndex = (candidateIndex + 1) % candidateList.length;
      currentSelector = candidateList[candidateIndex].selector;
      updatePreview();
      return;
    }
    if (act === 'pick-scope' && opts?.onPickScope) {
      const snap = { selector: currentSelector, scopeSelector: currentScopeSelector };
      ui.close();
      opts.onPickScope(snap);
      return;
    }
    if (act === 'clear-scope') {
      currentScopeSelector = '';
      updatePreview();
      return;
    }
    if (act === 'repick' && opts?.onRepick) {
      ui.close();
      opts.onRepick();
      return;
    }
    if (act === 'save') {
      try {
        saveCb?.(currentSelector, ui.close, { scopeSelector: currentScopeSelector || null });
      } catch (err) {
        console.warn('[toc] saveCb error:', err);
      }
    }
  });

  updatePreview();
  ui.mount();
  return { close: ui.close };
}

export function showScopePickerResult(
  candidates: PickerCandidateOption[],
  saveCb: ((scopeSelector: string, close: () => void) => void) | undefined,
  opts?: ShowScopePickerResultOptions
) {
  const ui = createPickerPreviewDialog(
    labelOr('pickerConfirmScopeTitle', 'Confirm Conversation Area'),
    labelOr('buttonSaveArea', 'Save area')
  );

  const candidateList = Array.isArray(candidates) ? candidates.filter((c) => !!(c?.selector && c.selector.trim())) : [];
  let candidateIndex = 0;

  let btnCycleArea: HTMLButtonElement | null = null;
  if (candidateList.length > 1) {
    btnCycleArea = document.createElement('button');
    btnCycleArea.type = 'button';
    btnCycleArea.className = 'toc-btn toc-btn-subtle';
    btnCycleArea.dataset.act = 'cycle-area';
    ui.refineRow.appendChild(btnCycleArea);
  }
  if (opts?.onRepick) {
    const btnRepick = document.createElement('button');
    btnRepick.type = 'button';
    btnRepick.className = 'toc-btn toc-btn-subtle';
    btnRepick.dataset.act = 'repick';
    btnRepick.textContent = labelOr('pickerRepickScope', 'Re-pick area');
    ui.refineRow.appendChild(btnRepick);
  }
  if (ui.refineRow.children.length > 0) ui.body.appendChild(ui.refineRow);

  const currentScope = () => candidateList[candidateIndex]?.selector || '';

  function updatePreview() {
    const ac = ui.startPreviewRun();
    if (btnCycleArea) {
      const cur = candidateIndex + 1;
      const total = candidateList.length;
      btnCycleArea.textContent = labelOr('pickerSwitchArea', `Switch area (${cur}/${total})`, [String(cur), String(total)]);
    }

    const scopeExpr = currentScope();
    if (!scopeExpr || !isValidCssSelector(scopeExpr)) {
      ui.showInvalid();
      return;
    }
    ui.clearInvalid();

    let scopeEl: Element | null;
    try { scopeEl = document.querySelector(scopeExpr); } catch { scopeEl = null; }
    if (scopeEl) ui.highlight([scopeEl], 1, '#0d9488', 'rgba(13,148,136,0.09)');

    Promise.resolve(
      buildTocItems(
        {
          selectors: Array.isArray(opts?.existingSelectors) ? opts!.existingSelectors : [],
          scopeSelector: scopeExpr,
        },
        {
          maxHeadingLevel: opts?.maxHeadingLevel,
          signal: ac.signal,
        }
      )
    )
      .then((res: TocBuildResult) => {
        if (!ui.isCurrentRun(ac) || !res || 'aborted' in res) return;
        const matchedItems = res.items;
        if (typeof res.meta.customCount === 'number') {
          ui.matchCountEl.textContent = labelOr(
            'pickerMatchCountWithHeadings',
            `Matched ${res.meta.customCount} selected + ${res.meta.headingCount || 0} headings`,
            [String(res.meta.customCount), String(res.meta.headingCount || 0)]
          );
        } else {
          ui.matchCountEl.textContent = labelOr(
            'pickerScopeMatchCount',
            `Found ${matchedItems.length} headings in this area`,
            String(matchedItems.length)
          );
        }
        renderSampleRows(ui.samplesEl, matchedItems);
      })
      .catch(() => {});
  }

  ui.wrap.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest?.('[data-act]') as HTMLElement | null;
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'close') { ui.close(); return; }
    if (act === 'cycle-area' && candidateList.length > 1) {
      candidateIndex = (candidateIndex + 1) % candidateList.length;
      updatePreview();
      return;
    }
    if (act === 'repick' && opts?.onRepick) {
      ui.close();
      opts.onRepick();
      return;
    }
    if (act === 'save') {
      try {
        saveCb?.(currentScope(), ui.close);
      } catch (err) {
        console.warn('[toc] scope saveCb error:', err);
      }
    }
  });

  updatePreview();
  ui.mount();
  return { close: ui.close };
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
    onCancel?.();
    return { cleanup() {} };
  }

  const mode = opts?.mode || 'primary';
  const accentColor = mode === 'scope' ? '#0d9488' : '#4f46e5';
  const accentFill = mode === 'scope' ? 'rgba(13,148,136,0.10)' : 'rgba(79,70,229,0.10)';
  const accentGlow = mode === 'scope' ? 'rgba(13,148,136,0.28)' : 'rgba(79,70,229,0.28)';

  let highlight: HTMLDivElement | null = document.createElement('div');
  highlight.setAttribute('data-toc-owner', EXTENSION_OWNER);
  highlight.style.cssText =
    `position:fixed;border:2px solid ${accentColor};border-radius:6px;background:${accentFill};` +
    `box-shadow:0 0 0 1px rgba(255,255,255,0.45) inset,0 4px 16px ${accentGlow};pointer-events:none;` +
    `z-index:${MAX_Z_INDEX};left:0;top:0;width:0;height:0;box-sizing:border-box;`;
  const labelBadge = document.createElement('div');
  labelBadge.style.cssText =
    `position:absolute;left:-2px;top:-25px;background:${accentColor};color:#fff;` +
    'font:500 11px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;' +
    'padding:2px 8px;border-radius:6px;box-shadow:0 3px 10px rgba(15,23,42,0.22);white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis;pointer-events:none;';
  highlight.appendChild(labelBadge);
  document.documentElement.appendChild(highlight);

  let banner: HTMLDivElement | null = document.createElement('div');
  banner.setAttribute('data-toc-owner', EXTENSION_OWNER);
  banner.style.cssText =
    `position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:${MAX_Z_INDEX};display:flex;align-items:center;gap:10px;` +
    'padding:8px 14px;border-radius:999px;background:rgba(17,24,39,0.86);backdrop-filter:blur(16px) saturate(180%);' +
    'border:1px solid rgba(255,255,255,0.14);color:#f9fafb;font:500 13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;' +
    'box-shadow:0 12px 32px rgba(0,0,0,0.32),inset 0 1px 0 rgba(255,255,255,0.10);max-width:calc(100vw - 32px);pointer-events:none;';
  const dot = document.createElement('span');
  dot.style.cssText = `width:8px;height:8px;border-radius:999px;background:${accentColor};box-shadow:0 0 0 3px ${accentGlow};flex:0 0 auto;`;
  const hintSpan = document.createElement('span');
  const defaultHint =
    mode === 'scope'
      ? labelOr('pickerHintScope', 'Click the conversation or content area · ↑ expand / ↓ shrink · Esc cancel')
      : labelOr('pickerHintPrimary', 'Click a prompt or heading to build TOC · ↑↓ adjust level · Esc cancel');
  hintSpan.textContent = opts?.hintText || defaultHint;
  hintSpan.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
  const cancelBannerBtn = document.createElement('button');
  cancelBannerBtn.type = 'button';
  cancelBannerBtn.dataset.tocPickerCancel = '1';
  cancelBannerBtn.textContent = labelOr('buttonCancel', 'Cancel');
  cancelBannerBtn.style.cssText =
    'pointer-events:auto;cursor:pointer;border:1px solid rgba(255,255,255,0.24);background:rgba(255,255,255,0.12);color:#fff;border-radius:999px;padding:3px 11px;font:500 12px/1.35 inherit;flex:0 0 auto;';
  banner.append(dot, hintSpan, cancelBannerBtn);
  document.documentElement.appendChild(banner);

  const prevCursor = document.body.style.cursor;
  document.body.style.cursor = 'crosshair';
  let currentEl: HTMLElement | null = null;
  let childStack: HTMLElement[] = [];
  let userAdjusted = false;
  let moveRaf: number | null = null;
  let pendingMove: MouseEvent | null = null;
  let finished = false;

  const getElementNode = (node: Node | null): HTMLElement | null => {
    if (!node) return null;
    if (node.nodeType === Node.TEXT_NODE) return node.parentElement as HTMLElement | null;
    return node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : null;
  };

  const isUiElement = (el: HTMLElement | null): boolean =>
    !!(el?.closest?.(`[data-toc-owner="${EXTENSION_OWNER}"]`));

  function resolveNonUiElement(el: HTMLElement | null, x: number, y: number): HTMLElement | null {
    if (!isUiElement(el)) return el;
    return safe(() => {
      const stack = typeof document.elementsFromPoint === 'function'
        ? document.elementsFromPoint(x, y)
        : [document.elementFromPoint(x, y)];
      for (const raw of stack) {
        const node = getElementNode(raw as Node);
        if (node && !isUiElement(node) && node !== highlight && node !== banner) return node;
      }
      return null;
    }, null);
  }

  function box(el: HTMLElement): void {
    if (finished || !highlight || typeof el?.getBoundingClientRect !== 'function') return;
    const r = el.getBoundingClientRect();
    highlight.style.left = `${r.left}px`;
    highlight.style.top = `${r.top}px`;
    highlight.style.width = `${Math.max(0, r.width)}px`;
    highlight.style.height = `${Math.max(0, r.height)}px`;
    const tag = String(el.tagName || '').toLowerCase();
    const cls = el.classList?.length ? `.${el.classList[0]}` : '';
    labelBadge.textContent = tag + cls;
    labelBadge.style.top = r.top < 28 ? '4px' : '-25px';
  }

  function cancelPick() {
    if (finished) return;
    finished = true;
    try { cleanup(); } catch (e) { console.warn('[toc] cleanup failed:', e); }
    try { onCancel?.(); } catch (e) { console.warn('[toc] onCancel failed:', e); }
  }

  function processMove(e: MouseEvent): void {
    if (finished) return;
    const el = resolveNonUiElement(getElementNode(e.target as Node), e.clientX, e.clientY);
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
    if (moveRaf != null) return;
    moveRaf = requestAnimationFrame(() => {
      const evt = pendingMove;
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
    const rawTarget = getElementNode(e.target as Node);
    if (rawTarget?.closest?.('[data-toc-picker-cancel]')) {
      cancelPick();
      return;
    }
    const el = currentEl || resolveNonUiElement(rawTarget, e.clientX, e.clientY);
    const adjusted = userAdjusted;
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
      const parent = currentEl.parentElement;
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
      const prev = childStack.pop() || null;
      if (prev?.isConnected) {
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
      const picked = currentEl;
      const adjusted = userAdjusted;
      finished = true;
      cleanup();
      if (picked && picked !== highlight && picked !== banner && onPicked) onPicked(picked, { userAdjusted: adjusted });
    }
  }

  const onCtx = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    cancelPick();
  };
  const onPageHide = () => cancelPick();

  const ac = new AbortController();
  document.addEventListener('mousemove', move, { capture: true, signal: ac.signal });
  document.addEventListener('click', click, { capture: true, signal: ac.signal });
  document.addEventListener('contextmenu', onCtx, { capture: true, signal: ac.signal });
  document.addEventListener('keydown', key, { capture: true, signal: ac.signal });
  window.addEventListener('pagehide', onPageHide, { capture: true, signal: ac.signal });

  let timeoutId: ReturnType<typeof setTimeout> | null = setTimeout(cancelPick, CFG.PICKER_TIMEOUT_MS);

  function cleanup() {
    finished = true;
    document.body.style.cursor = prevCursor || '';
    ac.abort();
    if (moveRaf != null) { cancelAnimationFrame(moveRaf); moveRaf = null; }
    pendingMove = null;
    if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
    if (highlight) { highlight.remove(); highlight = null; }
    if (banner) { banner.remove(); banner = null; }
  }

  return { cleanup };
}
