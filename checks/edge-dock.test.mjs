import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import vm from 'node:vm';
import { stripTsSyntax, moduleScript } from './test-helpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function relativeLuminance(hex) {
  const channels = hex.slice(1).match(/.{2}/g).map((channel) => parseInt(channel, 16) / 255);
  const linear = channels.map((channel) => (
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  ));
  return (0.2126 * linear[0]) + (0.7152 * linear[1]) + (0.0722 * linear[2]);
}

function contrastRatio(first, second) {
  const lighter = Math.max(relativeLuminance(first), relativeLuminance(second));
  const darker = Math.min(relativeLuminance(first), relativeLuminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssVariable(css, variable) {
  const match = css.match(new RegExp(`${variable}:\\s*(#[0-9a-f]{6})`, 'i'));
  assert.ok(match, `${variable} should be defined as an opaque hex color`);
  return match[1];
}

function loadDockController() {
  const file = path.join(repoRoot, 'src/ui/edge-dock.ts');
  assert.equal(fs.existsSync(file), true, 'src/ui/edge-dock.ts should exist');
  const source = stripTsSyntax(fs.readFileSync(file, 'utf8')
    .replace(/^import .+;\r?\n/gm, '')
    .replace(/export function /g, 'function '));

  const timers = new Map();
  let nextTimerId = 0;
  const sandbox = {
    console,
    setTimeout(fn, delay) {
      const id = ++nextTimerId;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    __exports: {}
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(
    `${source}\n__exports.createDockStateController = createDockStateController;`,
    sandbox,
    { filename: file }
  );

  return {
    createDockStateController: sandbox.__exports.createDockStateController,
    timers,
    runTimers() {
      for (const [id, timer] of [...timers]) {
        timers.delete(id);
        timer.fn();
      }
    }
  };
}

function loadDockClamp() {
  const file = path.join(repoRoot, 'src/ui/edge-dock.ts');
  const source = stripTsSyntax(fs.readFileSync(file, 'utf8')
    .replace(/^import .+;\r?\n/gm, '')
    .replace(/export function /g, 'function '));
  const sandbox = { console, __exports: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    `${source}\n__exports.clampDockTop = clampDockTop;`,
    sandbox,
    { filename: file }
  );
  return sandbox.__exports.clampDockTop;
}

function loadDockSideResolver() {
  const file = path.join(repoRoot, 'src/ui/edge-dock.ts');
  const source = stripTsSyntax(fs.readFileSync(file, 'utf8')
    .replace(/^import .+;\r?\n/gm, '')
    .replace(/export function /g, 'function '));
  const sandbox = { console, __exports: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    `${source}\n__exports.resolveDockSide = resolveDockSide;`,
    sandbox,
    { filename: file }
  );
  return sandbox.__exports.resolveDockSide;
}

function loadDockPreviewHelpers() {
  const file = path.join(repoRoot, 'src/ui/edge-dock.ts');
  const source = stripTsSyntax(fs.readFileSync(file, 'utf8')
    .replace(/^import .+;\r?\n/gm, '')
    .replace(/export function /g, 'function '));
  const sandbox = { console, __exports: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    `${source}
__exports.previewWindowRange = previewWindowRange;`,
    sandbox,
    { filename: file }
  );
  return sandbox.__exports;
}

test('dock peeks on hover and collapses after the configured delay', () => {
  const env = loadDockController();
  const changes = [];
  const dock = env.createDockStateController({
    closeDelayMs: 250,
    onChange(next, prev) { changes.push([prev, next]); }
  });

  dock.peek();
  assert.equal(dock.getMode(), 'peek');

  dock.scheduleCollapse();
  assert.equal(env.timers.size, 1);
  assert.equal([...env.timers.values()][0].delay, 250);

  env.runTimers();
  assert.equal(dock.getMode(), 'collapsed');
  assert.deepEqual(changes, [['collapsed', 'peek'], ['peek', 'collapsed']]);
});

test('entering the dock again cancels a pending peek collapse', () => {
  const env = loadDockController();
  const dock = env.createDockStateController({ closeDelayMs: 250 });

  dock.peek();
  dock.scheduleCollapse();
  dock.cancelCollapse();
  env.runTimers();

  assert.equal(dock.getMode(), 'peek');
});

test('programmatic peeks can use a longer auto-collapse delay', () => {
  const env = loadDockController();
  const dock = env.createDockStateController({ closeDelayMs: 250 });

  dock.peek();
  dock.scheduleCollapse(1800);

  assert.equal(env.timers.size, 1);
  assert.equal([...env.timers.values()][0].delay, 1800);
  env.runTimers();
  assert.equal(dock.getMode(), 'collapsed');
});

test('pinning keeps the expanded panel open across collapse schedules until unpinned', () => {
  const env = loadDockController();
  const changes = [];
  const dock = env.createDockStateController({
    closeDelayMs: 250,
    onChange(next, prev) { changes.push([prev, next]); }
  });

  dock.peek();
  assert.equal(dock.getMode(), 'peek');

  dock.togglePinned();
  assert.equal(dock.getMode(), 'pinned');

  // Leaving the dock does not schedule collapse while pinned.
  dock.scheduleCollapse();
  assert.equal(env.timers.size, 0);
  env.runTimers();
  assert.equal(dock.getMode(), 'pinned');

  // Unpinning returns to peek so leaving collapses naturally.
  dock.togglePinned();
  assert.equal(dock.getMode(), 'peek');
  dock.scheduleCollapse();
  env.runTimers();
  assert.equal(dock.getMode(), 'collapsed');
  assert.deepEqual(changes, [['collapsed', 'peek'], ['peek', 'pinned'], ['pinned', 'peek'], ['peek', 'collapsed']]);
});

test('touch activation toggles temporary peek without pinned state', () => {
  const env = loadDockController();
  const dock = env.createDockStateController({ closeDelayMs: 250 });

  dock.activate('touch');
  assert.equal(dock.getMode(), 'peek');
  dock.activate('touch');
  assert.equal(dock.getMode(), 'collapsed');
});

test('dock top clamping keeps the whole toolbar inside viewport safety margins', () => {
  const clampDockTop = loadDockClamp();

  assert.equal(clampDockTop(-20, 800, 104, 12), 12);
  assert.equal(clampDockTop(900, 800, 104, 12), 684);
  assert.equal(clampDockTop(240, 800, 104, 12), 240);
});

test('legacy floating positions snap to the nearest edge while anchored positions win', () => {
  const resolveDockSide = loadDockSideResolver();

  assert.equal(resolveDockSide({ x: 90 }, 1000, 'right'), 'left');
  assert.equal(resolveDockSide({ x: 910 }, 1000, 'left'), 'right');
  assert.equal(resolveDockSide({ x: 910, anchorX: 'left' }, 1000, 'right'), 'left');
  assert.equal(resolveDockSide(null, 1000, 'left'), 'left');
});

test('collapsed outline preview windows long toc lists around the active item', () => {
  const { previewWindowRange } = loadDockPreviewHelpers();

  // Compare fields (not deepEqual): the vm returns cross-realm objects whose
  // prototype differs from the host realm's Object.prototype.
  var w1 = previewWindowRange(20, 10, 12);
  assert.equal(w1.start, 4);
  assert.equal(w1.end, 16);
  var w2 = previewWindowRange(20, -1, 12);
  assert.equal(w2.start, 0);
  assert.equal(w2.end, 12);
  // Short lists show everything.
  var w3 = previewWindowRange(5, 2, 12);
  assert.equal(w3.start, 0);
  assert.equal(w3.end, 5);
  // Active index near the end clamps to the last window.
  var w4 = previewWindowRange(20, 19, 12);
  assert.equal(w4.start, 8);
  assert.equal(w4.end, 20);
});

test('edge dock is included in cleanup, mutation filtering, and picker exclusion rules', () => {
  const domWatcher = fs.readFileSync(path.join(repoRoot, 'src/core/dom-watcher.ts'), 'utf8');
  const picker = fs.readFileSync(path.join(repoRoot, 'src/ui/element-picker.ts'), 'utf8');

  // dom-watcher observes the host document (extension UI is shadow-isolated,
  // so it no longer needs the OWNED_SELECTOR self-mutation filter); the picker
  // still recognizes extension-owned elements.
  assert.match(domWatcher, /document\.documentElement/);
  assert.match(picker, /EXTENSION_OWNER/);
});

test('toc app orchestrates the edge dock instead of the collapsed badge', () => {
  const app = fs.readFileSync(path.join(repoRoot, 'src/core/toc-app.ts'), 'utf8');

  assert.match(app, /renderEdgeDock/);
  assert.doesNotMatch(app, /renderCollapsedBadge/);
  assert.match(app, /getPanelHost/);
  assert.match(app, /dockInstance\.getMode\(\) === 'collapsed'/);
  assert.match(app, /onNavigate:\s*function\(item[^)]*\)[\s\S]*?syncActiveIndex\(index\)[\s\S]*?navLock\.lock\(NAV_LOCK_MS\)[\s\S]*?scrollToElement\(item\.el\)/);
});

test('nav-lock unlock only flushes a rebuild when one is parked (no rebuild on every click)', () => {
  const app = fs.readFileSync(path.join(repoRoot, 'src/core/toc-app.ts'), 'utf8');
  // setPendingRebuild(true) is NOT a no-op — it forces attemptRebuild. Without
  // a pending check, every TOC-item click triggers a full rebuild ~1s later
  // even when nothing changed (and it was the trigger that exposed the
  // offscreen-filter data-loss bug). onUnlock must guard it with getPendingRebuild.
  assert.match(
    app,
    /onUnlock:\s*function\s*\(\)\s*\{[^}]*getPendingRebuild[^}]*setPendingRebuild\(true\)/
  );
});

test('floating panel mounts inside the edge dock and no longer owns dragging', () => {
  const panel = fs.readFileSync(path.join(repoRoot, 'src/ui/floating-panel.ts'), 'utf8');

  assert.match(panel, /mountTarget/);
  assert.doesNotMatch(panel, /createDragController/);
  assert.doesNotMatch(panel, /buttonPickElement/);
  assert.doesNotMatch(panel, /buttonSiteConfig/);
  assert.doesNotMatch(panel, /buttonRefresh/);
});

test('expanded outline card is title free and styles items by heading level', () => {
  const panel = fs.readFileSync(path.join(repoRoot, 'src/ui/floating-panel.ts'), 'utf8');
  const css = fs.readFileSync(path.join(repoRoot, 'entrypoints/toc.content/style.css'), 'utf8');

  assert.doesNotMatch(panel, /toc-header-row/);
  assert.doesNotMatch(panel, /data-role', 'collapse/);
  assert.match(panel, /panel\.setAttribute\('aria-label', msg\('tocTitle'\)\)/);
  assert.match(panel, /btn\.dataset\.level = String\(item\.level \|\| 2\)/);
  assert.match(css, /\.toc-floating\.toc-floating-docked\s*\{[^}]*width:\s*320px/s);
  assert.match(css, /\.toc-floating\.toc-floating-docked\s*\{[^}]*border-radius:\s*18px/s);
  assert.match(css, /\.toc-item\[data-level="6"\]/);
});

test('edge dock styles and localized menu labels are present', () => {
  const css = fs.readFileSync(path.join(repoRoot, 'entrypoints/toc.content/style.css'), 'utf8');
  const dock = fs.readFileSync(path.join(repoRoot, 'src/ui/edge-dock.ts'), 'utf8');
  const panel = fs.readFileSync(path.join(repoRoot, 'src/ui/floating-panel.ts'), 'utf8');
  const en = fs.readFileSync(path.join(repoRoot, 'public/_locales/en/messages.json'), 'utf8');
  const zh = fs.readFileSync(path.join(repoRoot, 'public/_locales/zh_CN/messages.json'), 'utf8');

  assert.match(css, /\.toc-edge-dock/);
  assert.match(css, /\.toc-edge-dock-panel-host\s*\{[^}]*display:\s*block/s);
  assert.match(css, /\.toc-edge-dock\s*\{[^}]*--toc-dock-color:\s*#202124[^}]*--toc-dock-hover:\s*#f3f4f6/s);
  assert.doesNotMatch(css, /#ec4899|rgba\(236,\s*72,\s*153|#f472b6|rgba\(244,\s*114,\s*182/);
  // Always-visible circular settings icon is removed; menu trigger lives in the expanded panel top bar.
  assert.doesNotMatch(css, /\.toc-edge-dock-settings/);
  assert.doesNotMatch(dock, /toc-edge-dock-settings/);
  assert.doesNotMatch(dock, /createSettingsIcon/);
  assert.match(css, /@media \(prefers-color-scheme:\s*dark\)[\s\S]*?\.toc-edge-dock\s*\{[^}]*--toc-dock-bg:\s*#242424[^}]*--toc-dock-color:\s*#e5e7eb[^}]*--toc-dock-hover:\s*#303030/s);
  assert.match(css, /\.toc-edge-dock-toolbar\s*\{[^}]*gap:\s*3px/s);
  assert.doesNotMatch(css, /\.toc-edge-dock-toc\s*\{[^}]*min-height:\s*236px/s);
  assert.match(css, /\.toc-edge-dock-toc\s*\{[^}]*min-height:\s*40px/s);
  assert.match(css, /\.toc-edge-dock-toc\s*\{[^}]*padding:\s*6px/s);
  assert.match(css, /\.toc-edge-dock-preview\s*\{[^}]*align-items:\s*center[^}]*gap:\s*8px/s);
  assert.match(css, /\.toc-edge-dock-preview-empty\s*\{/);
  assert.match(css, /\.toc-edge-dock\[data-mode="peek"\] \.toc-edge-dock-toc,\s*\.toc-edge-dock\[data-mode="pinned"\] \.toc-edge-dock-toc\s*\{[^}]*visibility:\s*hidden[^}]*pointer-events:\s*none/s);
  assert.match(css, /\.toc-panel-top\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center[^}]*justify-content:\s*flex-end/s);
  assert.match(css, /\.toc-floating-left \.toc-panel-top\s*\{[^}]*flex-direction:\s*row-reverse/s);
  assert.match(css, /\.toc-pin-btn\s*\{[^}]*width:\s*32px[^}]*height:\s*32px/s);
  assert.match(css, /\.toc-menu-btn svg path\s*\{[^}]*fill:\s*currentColor/s);
  assert.match(css, /\.toc-drag-handle\s*\{[^}]*cursor:\s*grab/s);
  assert.match(css, /\.toc-edge-dock-preview-line/);
  assert.match(css, /\.toc-edge-dock-preview-line\[data-level="6"\]/);
  assert.match(css, /\.toc-edge-dock-panel-host\s*\{[^}]*top:\s*0/s);
  assert.match(css, /\.toc-edge-dock-right \.toc-edge-dock-panel-host\s*\{[^}]*right:\s*0/s);
  assert.match(css, /\.toc-edge-dock-left \.toc-edge-dock-panel-host\s*\{[^}]*left:\s*0/s);
  assert.match(css, /\.toc-edge-dock-right \.toc-edge-dock-menu\s*\{[^}]*top:\s*42px[^}]*right:\s*8px/s);
  assert.match(css, /\.toc-edge-dock-left \.toc-edge-dock-menu\s*\{[^}]*top:\s*42px[^}]*left:\s*8px/s);
  assert.match(css, /\.toc-edge-dock-right \.toc-floating\.toc-floating-docked\s*\{[^}]*border-radius:\s*18px 0 0 18px[^}]*transform-origin:\s*right top/s);
  assert.match(css, /\.toc-edge-dock-left \.toc-floating\.toc-floating-docked\s*\{[^}]*border-radius:\s*0 18px 18px 0[^}]*transform-origin:\s*left top/s);
  assert.match(css, /\.toc-floating-expand\.toc-floating-left,[\s\S]*?\.toc-floating-expand\.toc-floating-right\s*\{[^}]*transform:\s*scaleX\(0\.12\)[^}]*opacity:\s*0/s);
  assert.match(css, /\.toc-floating-expand\.toc-expanded\s*\{[^}]*transform:\s*scaleX\(1\)[^}]*opacity:\s*1/s);
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.toc-floating-expand\s*\{[^}]*transition:\s*none/s);
  assert.match(dock, /toolbar\.setAttribute\('role', 'toolbar'\)/);
  assert.match(dock, /toc-edge-dock-preview/);
  assert.match(dock, /toc-edge-dock-preview-line/);
  assert.match(dock, /toc-edge-dock-preview-empty/);
  assert.match(panel, /toc-menu-btn/);
  assert.match(panel, /toc-drag-handle/);
  assert.match(dock, /setItems:/);
  assert.match(dock, /setActiveIndex:/);
  assert.match(dock, /var tocButton = document\.createElement\('div'\)/);
  assert.match(dock, /var line = document\.createElement\('button'\)/);
  assert.match(dock, /line\.type = 'button'/);
  assert.match(dock, /line\.dataset\.index = String\(idx\)/);
  assert.match(dock, /function navigatePreviewItem[\s\S]*?options\.onNavigate && options\.onNavigate\(item, index\)/);
  assert.match(dock, /function onPreviewClick[\s\S]*?e\.stopPropagation\(\)[\s\S]*?navigatePreviewItem\(parseInt\([\s\S]*?dataset\.index/);
  assert.match(dock, /preview\.addEventListener\('click', onPreviewClick\b/);
  assert.doesNotMatch(dock, /preview\.setAttribute\('aria-hidden', 'true'\)/);
  assert.match(dock, /function onTocPointerEnter[\s\S]*?closeMenu\(\);[\s\S]*?controller\.peek\(\);/);
  assert.match(dock, /function onTocClick\(\)[\s\S]*?lastPointerType !== 'touch'[\s\S]*?controller\.activate\(\);/);
  assert.match(dock, /function onRootPointerLeave\(e[^)]*\)[\s\S]*?lastPointerType !== 'touch'[\s\S]*?controller\.scheduleCollapse\(/);
  assert.match(dock, /function handleOutsidePointerDown[\s\S]*?controller\.getMode\(\) === 'peek'[\s\S]*?controller\.collapse\(\);/);
  assert.match(dock, /togglePinned:\s*function/);
  assert.match(dock, /function handleMenuEnter[\s\S]*?openMenu\(false, true\)/);
  assert.match(dock, /function scheduleMenuClose\(\)[\s\S]*?setTimeout\(closeMenu, CFG\.CLOSE_DELAY_MS\)/);
  assert.match(dock, /PROGRAMMATIC_CLOSE_DELAY_MS:\s*1800/);
  assert.match(dock, /peek:\s*function\(opts[^)]*\)\s*\{[\s\S]*?controller\.peek\(\);[\s\S]*?opts && opts\.autoCollapse[\s\S]*?controller\.scheduleCollapse\(CFG\.PROGRAMMATIC_CLOSE_DELAY_MS\)/);
  assert.match(dock, /function onRootFocusOut[\s\S]*?scheduleMenuClose\(\);/);
  assert.doesNotMatch(dock, /dockSwitchToClassic/);
  assert.doesNotMatch(dock, /onSwitchUiMode/);
  for (const locale of [en, zh]) {
    assert.match(locale, /"dockSettingsTitle"/);
    assert.match(locale, /"dockDragTitle"/);
    assert.match(locale, /"dockMoveToLeft"/);
    assert.match(locale, /"dockMoveToRight"/);
    assert.match(locale, /"pinPanel"/);
    assert.match(locale, /"unpinPanel"/);
  }
});

test('collapsed preview colors stay visible on light and dark host pages', () => {
  const css = fs.readFileSync(path.join(repoRoot, 'entrypoints/toc.content/style.css'), 'utf8');
  const darkTheme = css.slice(css.indexOf('@media (prefers-color-scheme: dark)'));
  const variables = [
    '--toc-preview-line',
    '--toc-preview-line-hover',
    '--toc-preview-line-active'
  ];

  for (const variable of variables) {
    const color = extractCssVariable(css, variable);
    assert.ok(contrastRatio(color, '#ffffff') >= 3, `${variable} should contrast with light pages`);
    assert.ok(contrastRatio(color, '#242424') >= 3, `${variable} should contrast with dark pages`);
  }

  assert.equal(extractCssVariable(css, '--toc-preview-line-hover'), extractCssVariable(css, '--toc-preview-line'));
  assert.equal(extractCssVariable(css, '--toc-preview-line-active'), extractCssVariable(css, '--toc-preview-line'));
  const ringLight = extractCssVariable(css, '--toc-preview-ring-light');
  const ringDark = extractCssVariable(css, '--toc-preview-ring-dark');
  assert.ok(contrastRatio(ringLight, '#242424') >= 6, '--toc-preview-ring-light should stand out on dark pages');
  assert.ok(contrastRatio(ringDark, '#ffffff') >= 6, '--toc-preview-ring-dark should stand out on light pages');
  assert.match(css, /\.toc-edge-dock-preview-line\s*\{[^}]*background:\s*var\(--toc-preview-line\)/s);
  assert.match(css, /\.toc-edge-dock-preview-line-active\s*\{[^}]*background:\s*var\(--toc-preview-line-active\)[^}]*box-shadow:\s*0 0 0 1px var\(--toc-preview-ring-light\),\s*0 0 0 2px var\(--toc-preview-ring-dark\)/s);
  assert.match(css, /\.toc-edge-dock-preview-line:hover,[\s\S]*?\.toc-edge-dock-preview-line:focus-visible\s*\{[^}]*background:\s*var\(--toc-preview-line-hover\)[^}]*box-shadow:\s*0 0 0 1px var\(--toc-preview-ring-light\),\s*0 0 0 3px var\(--toc-preview-ring-dark\)/s);
  assert.doesNotMatch(darkTheme, /\.toc-edge-dock-preview-line(?:-active)?\s*\{/);
});

test('dock hides on empty TOCs without custom selectors and reshows when items arrive', () => {
  const dock = fs.readFileSync(path.join(repoRoot, 'src/ui/edge-dock.ts'), 'utf8');
  const app = fs.readFileSync(path.join(repoRoot, 'src/core/toc-app.ts'), 'utf8');
  const css = fs.readFileSync(path.join(repoRoot, 'entrypoints/toc.content/style.css'), 'utf8');

  // edge-dock exposes the toggle and re-evaluates it on every setItems so
  // late-loading headings re-show the dock.
  assert.match(dock, /setEmptyHidden: function/);
  assert.match(dock, /root\.classList\.toggle\('toc-dock-empty', emptyHidden && dockItems\.length === 0\)/);
  assert.match(dock, /applyEmptyState\(\);\s*\},\s*\n\s*setEmptyHidden/);
  // toc-app drives it from the custom-selector check (sentinel selectors the
  // chatbot path injects must NOT count as custom).
  assert.match(app, /hasCustomSelectors = function/);
  assert.match(app, /_tocSentinel/);
  assert.match(app, /syncEmptyDockState/);
  // The hiding rule must beat the base .toc-edge-dock display:block.
  assert.match(css, /\.toc-edge-dock\.toc-dock-empty\s*\{\s*display: none !important;\s*\}/);
});

test('site-config dialog controls drop the UA button and input styling', () => {
  const css = fs.readFileSync(path.join(repoRoot, 'entrypoints/toc.content/style.css'), 'utf8');

  // The dialog's delete button is a <button> outside the dock and panel
  // subtrees — the only ones the shared `all: unset` reset covers — so without
  // its own reset it kept the UA's 2px outset border and default font.
  const reset = css.match(/\.toc-selector-delete\s*\{[^}]*all:\s*unset !important[^}]*font-family:\s*inherit[^}]*\}/);
  assert.ok(reset, '.toc-selector-delete needs its own all: unset reset');
  // Same specificity, later wins: placed after the positioning rule, the reset
  // would also wipe that rule's position/padding/transition.
  assert.ok(
    css.indexOf(reset[0]) < css.search(/\.toc-selector-delete\s*\{\s*position:\s*absolute/),
    'the reset must precede the rule that positions the button'
  );

  // <select>/<input> keep their native border and arrow; only the font is inherited.
  assert.match(css, /\.toc-config-add-type,\s*\.toc-config-add-input\s*\{[^}]*font-family:\s*inherit/);

  // Leftovers of the removed Classic badge.
  assert.doesNotMatch(css, /--toc-bg-badge|--toc-shadow-badge/);
});

test('the reduced-motion rule comes after every transition it has to override', () => {
  const css = fs.readFileSync(path.join(repoRoot, 'entrypoints/toc.content/style.css'), 'utf8');
  const block = css.match(/@media \(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\n\}/);
  assert.ok(block, 'the reduced-motion block exists');

  // Same specificity, later wins: any `transition` declared AFTER the block
  // silences it for that selector. Five of the selectors the block covers
  // declare their transitions further down the file, so "reduce motion" never
  // reached them.
  const after = css.slice(css.indexOf(block[0]) + block[0].length);
  assert.equal(
    (after.match(/transition:\s*(?!none)/g) || []).length, 0,
    'no transition may be declared after the reduced-motion block — keep the block at the end of the file'
  );
});

test('panel menu trigger opens quick menu without collapsing peek, avoids hover-click flicker, handles Escape, and shows empty placeholder', () => {
  const dockFile = path.join(repoRoot, 'src/ui/edge-dock.ts');
  const panelFile = path.join(repoRoot, 'src/ui/floating-panel.ts');
  const dockSrc = fs.readFileSync(dockFile, 'utf8');
  const panelSrc = fs.readFileSync(panelFile, 'utf8');

  let focusedNode = null;
  function makeEl(tagName) {
    const el = {
      tagName: String(tagName).toUpperCase(),
      textContent: '',
      value: '',
      placeholder: '',
      title: '',
      dataset: {},
      attrs: {},
      children: [],
      _parent: null,
      _classes: new Set(),
      _listeners: {},
      hidden: false,
      isConnected: true,
      offsetHeight: 75,
      style: { setProperty() {}, removeProperty() {} }
    };
    Object.defineProperty(el, 'firstChild', { get: () => el.children[0] || null });
    Object.defineProperty(el, 'className', {
      get: () => [...el._classes].join(' '),
      set: (v) => { el._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
    });
    el.classList = {
      add(n) { el._classes.add(n); },
      remove(n) { el._classes.delete(n); },
      contains(n) { return el._classes.has(n); },
      toggle(n, f) { const next = f !== undefined ? !!f : !el._classes.has(n); if (next) el._classes.add(n); else el._classes.delete(n); return next; }
    };
    el.setAttribute = (k, v) => { el.attrs[k] = String(v); };
    el.getAttribute = (k) => (k in el.attrs ? el.attrs[k] : null);
    el.removeAttribute = (k) => { delete el.attrs[k]; };
    el.appendChild = (c) => {
      if (c.tagName === '#FRAGMENT') { for (const g of [...c.children]) el.appendChild(g); c.children.length = 0; return c; }
      c._parent = el; el.children.push(c); return c;
    };
    el.insertBefore = (c, ref) => { c._parent = el; const idx = el.children.indexOf(ref); if (idx >= 0) el.children.splice(idx, 0, c); else el.children.push(c); return c; };
    el.replaceChildren = (...nodes) => {
      el.children.forEach((c) => { c._parent = null; });
      el.children.length = 0;
      nodes.forEach((n) => el.appendChild(n));
    };
    el.remove = () => {
      if (el._parent) {
        const i = el._parent.children.indexOf(el);
        if (i >= 0) el._parent.children.splice(i, 1);
        el._parent = null;
      }
      el.isConnected = false;
    };
    el.contains = (n) => { for (let p = n; p; p = p._parent) if (p === el) return true; return false; };
    el.closest = (sel) => {
      const parts = sel.split(',').map((s) => s.trim());
      for (let p = el; p; p = p._parent) {
        for (const s of parts) {
          if (s.startsWith('.') && p._classes && p._classes.has(s.slice(1))) return p;
          if (s.startsWith('[role="') && p.attrs && p.attrs.role === s.slice(7, -2)) return p;
          if (/^[a-z]+$/i.test(s) && p.tagName === s.toUpperCase()) return p;
        }
      }
      return null;
    };
    el.querySelector = (sel) => {
      const stack = [...el.children];
      while (stack.length) {
        const n = stack.shift();
        if (sel.startsWith('.') && n._classes && n._classes.has(sel.slice(1))) return n;
        if (sel === '[role="menuitem"]' && n.attrs && n.attrs.role === 'menuitem') return n;
        stack.push(...(n.children || []));
      }
      return null;
    };
    el.querySelectorAll = (sel) => {
      const out = [];
      (function walk(n) {
        for (const c of n.children || []) {
          if (sel === '[role="menuitem"]' && c.attrs && c.attrs.role === 'menuitem') out.push(c);
          if (sel.startsWith('.') && c._classes && c._classes.has(sel.slice(1))) out.push(c);
          walk(c);
        }
      })(el);
      return out;
    };
    el.getBoundingClientRect = () => ({ top: 100, left: 0, right: 40, bottom: 175, width: 40, height: 75 });
    el.getRootNode = () => shadowRoot;
    el.focus = () => { focusedNode = el; shadowRoot.activeElement = el; };
    el.addEventListener = (t, fn, o) => {
      (el._listeners[t] = el._listeners[t] || []).push({ fn, capture: typeof o === 'boolean' ? o : !!(o && o.capture) });
    };
    el.removeEventListener = () => {};
    el.dispatch = (t, ev = {}) => {
      let stopped = false;
      ev.target = ev.target || el;
      ev.preventDefault = () => { ev.defaultPrevented = true; };
      ev.stopPropagation = () => { stopped = true; };
      const chain = [];
      for (let p = el; p; p = p._parent) chain.push(p);
      ev.composedPath = () => chain;
      for (let i = chain.length - 1; i >= 0 && !stopped; i--) {
        for (const e of [...(chain[i]._listeners[t] || [])]) { if (e.capture) e.fn(ev); if (stopped) break; }
      }
      for (let i = 0; i < chain.length && !stopped; i++) {
        for (const e of [...(chain[i]._listeners[t] || [])]) { if (!e.capture) e.fn(ev); if (stopped) break; }
      }
      return ev;
    };
    return el;
  }

  const shadowRoot = makeEl('#shadow');
  shadowRoot.activeElement = null;
  const timers = new Map();
  let nextTimerId = 1;
  const sandbox = {
    console,
    document: {
      createElement: makeEl,
      createElementNS: (_ns, t) => makeEl(t),
      createTextNode: (t) => ({ tagName: '#TEXT', textContent: t, children: [] }),
      createDocumentFragment: () => makeEl('#fragment'),
      documentElement: makeEl('html'),
      addEventListener() {},
      removeEventListener() {}
    },
    window: { innerWidth: 1200, innerHeight: 800, addEventListener() {}, removeEventListener() {} },
    location: { host: 'example.com' },
    AbortController,
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame() {},
    setTimeout(fn, delay) { const id = nextTimerId++; timers.set(id, { fn, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    EXTENSION_OWNER: 'toc-assistant',
    PANEL_WIDTH_MIN: 220,
    PANEL_WIDTH_MAX: 520,
    NAV_LOCK_MS: 1000,
    msg: (k) => k,
    getBadgePosByHost: async () => null,
    setBadgePosByHost() {},
    cleanupOwnedElements() {},
    scrollToElement() {},
    isTocContentIdentical: () => false,
    normalizeSide: (s) => (s === 'left' ? 'left' : 'right'),
    createDragController: () => ({ destroy() {} }),
    getTocShadowRootSync: () => shadowRoot,
    __exports: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    moduleScript(dockSrc) + '\n__exports.renderEdgeDock = renderEdgeDock;\n' +
    moduleScript(panelSrc) + '\n__exports.renderFloatingPanel = renderFloatingPanel;',
    sandbox,
    { filename: dockFile }
  );

  const menuStates = [];
  let panel = null;
  const dock = sandbox.__exports.renderEdgeDock({
    closeDelayMs: 250,
    onMenuOpenChange(open) {
      menuStates.push(open);
      if (panel) panel.setMenuOpen(open);
    }
  });
  const root = shadowRoot.children[0];

  // No persistent circular settings button exists in the dock.
  assert.equal(root.querySelector('.toc-edge-dock-settings'), null, 'no always-visible settings icon in dock');

  // Empty TOC with custom selectors (emptyHidden=false) shows the subtle placeholder bar.
  assert.ok(root.querySelector('.toc-edge-dock-preview-empty'), 'placeholder bar renders when empty and not hidden');
  dock.setEmptyHidden(true);
  assert.equal(root.querySelector('.toc-edge-dock-preview-empty'), null, 'placeholder removed when emptyHidden is true');
  dock.setEmptyHidden(false);
  assert.ok(root.querySelector('.toc-edge-dock-preview-empty'), 'placeholder restored when emptyHidden becomes false');

  // Mount panel in peek mode with menu hooks wired like toc-app.
  const items = [{ id: '0', el: makeEl('h2'), text: 'Intro', level: 2 }];
  dock.setItems(items);
  assert.equal(root.querySelector('.toc-edge-dock-preview-empty'), null, 'placeholder gone once items exist');
  dock.peek();
  assert.equal(dock.getMode(), 'peek');

  panel = sandbox.__exports.renderFloatingPanel({
    items,
    mountTarget: dock.getPanelHost(),
    skipAnimation: true,
    draggable: true,
    onCollapse: () => dock.collapse(),
    onTogglePin: () => dock.togglePinned(),
    menuOpen: dock.isMenuOpen(),
    onMenuEnter: (e) => dock.handleMenuEnter(e),
    onMenuLeave: (e) => dock.handleMenuLeave(e),
    onMenuClick: (e) => dock.handleMenuClick(e),
    onMenuKeydown: (e) => dock.handleMenuKeydown(e),
    isMenuOpen: () => dock.isMenuOpen(),
    onCloseMenu: () => dock.closeMenu()
  });

  const menuBtn = root.querySelector('.toc-menu-btn');
  const dragHandle = root.querySelector('.toc-drag-handle');
  assert.ok(menuBtn, 'expanded panel top bar renders menu button');
  assert.ok(dragHandle, 'expanded panel top bar renders drag grip');

  // Hovering '⋯' opens menu WITHOUT collapsing peek panel.
  menuBtn.dispatch('pointerenter', { pointerType: 'mouse' });
  assert.equal(dock.isMenuOpen(), true, 'hovering menu button opens quick menu');
  assert.equal(dock.getMode(), 'peek', 'opening menu does not collapse peek panel');
  assert.equal(menuBtn.getAttribute('aria-expanded'), 'true');

  // Clicking right after hover keeps menu open (no flicker); second click closes it.
  menuBtn.dispatch('click');
  assert.equal(dock.isMenuOpen(), true, 'click immediately after hover keeps menu open');
  menuBtn.dispatch('click');
  assert.equal(dock.isMenuOpen(), false, 'second click toggles menu closed');
  assert.equal(menuBtn.getAttribute('aria-expanded'), 'false');

  // Escape while menu is open closes menu, restores focus to menuBtn, and keeps panel open.
  menuBtn.dispatch('click');
  assert.equal(dock.isMenuOpen(), true);
  menuBtn.dispatch('keydown', { key: 'Escape' });
  assert.equal(dock.isMenuOpen(), false, 'Escape closes quick menu');
  assert.equal(dock.getMode(), 'peek', 'Escape while menu open does not collapse panel');
  assert.equal(focusedNode, menuBtn, 'Escape returns focus to menu button');

  // Switching side while in peek collapses cleanly; while pinned keeps panel open on new side.
  menuBtn.dispatch('click');
  const moveSideBtn = root.querySelectorAll('[role="menuitem"]')[3];
  moveSideBtn.dispatch('click');
  assert.equal(dock.getSide(), 'left');
  assert.equal(dock.getMode(), 'collapsed', 'changing side while in peek collapses cleanly');

  dock.pin();
  const moveBackBtn = root.querySelectorAll('[role="menuitem"]')[3];
  moveBackBtn.dispatch('click');
  assert.equal(dock.getSide(), 'right');
  assert.equal(dock.getMode(), 'pinned', 'changing side while pinned stays pinned');

  assert.ok(menuStates.includes(true) && menuStates.includes(false), 'onMenuOpenChange tracks open/close');
  panel.remove();
  dock.destroy();
});
