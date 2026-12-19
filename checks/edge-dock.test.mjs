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

test('floating panel mounts inside the edge dock, exposes direct toolbar actions, and leaves dragging to edge-dock', () => {
  const panel = fs.readFileSync(path.join(repoRoot, 'src/ui/floating-panel.ts'), 'utf8');

  assert.match(panel, /mountTarget/);
  assert.doesNotMatch(panel, /createDragController/);
  assert.doesNotMatch(panel, /toc-search/);
  assert.doesNotMatch(panel, /toc-menu-btn/);
  assert.doesNotMatch(panel, /dockDeactivate/);
  assert.match(panel, /buttonRefresh/);
  assert.match(panel, /buttonPickElement/);
  assert.match(panel, /buttonSiteConfig/);
  assert.match(panel, /dockMoveToLeft/);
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

test('edge dock styles and localized toolbar labels are present', () => {
  const css = fs.readFileSync(path.join(repoRoot, 'entrypoints/toc.content/style.css'), 'utf8');
  const dock = fs.readFileSync(path.join(repoRoot, 'src/ui/edge-dock.ts'), 'utf8');
  const panel = fs.readFileSync(path.join(repoRoot, 'src/ui/floating-panel.ts'), 'utf8');
  const en = fs.readFileSync(path.join(repoRoot, 'public/_locales/en/messages.json'), 'utf8');
  const zh = fs.readFileSync(path.join(repoRoot, 'public/_locales/zh_CN/messages.json'), 'utf8');

  assert.match(css, /\.toc-edge-dock/);
  assert.match(css, /\.toc-edge-dock-panel-host\s*\{[^}]*display:\s*block/s);
  assert.match(css, /\.toc-edge-dock\s*\{[^}]*--toc-dock-color:\s*#202124[^}]*--toc-dock-hover:\s*#f3f4f6/s);
  assert.doesNotMatch(css, /#ec4899|rgba\(236,\s*72,\s*153|#f472b6|rgba\(244,\s*114,\s*182/);
  // Always-visible circular settings icon, dropdown menu, Close TOC, and search box are removed.
  assert.doesNotMatch(css, /\.toc-edge-dock-settings/);
  assert.doesNotMatch(css, /\.toc-edge-dock-menu/);
  assert.doesNotMatch(css, /\.toc-search/);
  assert.doesNotMatch(dock, /toc-edge-dock-settings/);
  assert.doesNotMatch(dock, /toc-edge-dock-menu/);
  assert.doesNotMatch(dock, /dockDeactivate/);
  assert.match(css, /@media \(prefers-color-scheme:\s*dark\)[\s\S]*?\.toc-edge-dock\s*\{[^}]*--toc-dock-bg:\s*#242424[^}]*--toc-dock-color:\s*#e5e7eb[^}]*--toc-dock-hover:\s*#303030/s);
  assert.match(css, /\.toc-edge-dock-toolbar\s*\{[^}]*gap:\s*3px/s);
  assert.doesNotMatch(css, /\.toc-edge-dock-toc\s*\{[^}]*min-height:\s*236px/s);
  assert.match(css, /\.toc-edge-dock-toc\s*\{[^}]*min-height:\s*40px/s);
  assert.match(css, /\.toc-edge-dock-toc\s*\{[^}]*padding:\s*6px/s);
  assert.match(css, /\.toc-edge-dock-preview\s*\{[^}]*align-items:\s*center[^}]*gap:\s*8px/s);
  assert.match(css, /\.toc-edge-dock-preview-empty\s*\{/);
  assert.match(css, /\.toc-edge-dock-preview-hidden\s*\{/);
  assert.match(css, /\.toc-list\[hidden\],[\s\S]*?\.toc-item-fold\[hidden\]\s*\{[^}]*display:\s*none/s);
  assert.match(css, /\.toc-edge-dock\[data-mode="peek"\] \.toc-edge-dock-toc,\s*\.toc-edge-dock\[data-mode="pinned"\] \.toc-edge-dock-toc\s*\{[^}]*visibility:\s*hidden[^}]*pointer-events:\s*none/s);
  assert.match(css, /\.toc-panel-top\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center[^}]*justify-content:\s*flex-end/s);
  assert.match(css, /\.toc-floating-left \.toc-panel-top\s*\{[^}]*flex-direction:\s*row-reverse/s);
  assert.match(css, /\.toc-pin-btn\s*\{[^}]*width:\s*26px[^}]*height:\s*26px/s);
  assert.doesNotMatch(css, /\.toc-drag-handle/);
  assert.match(css, /\.toc-panel-spacer\s*\{[^}]*cursor:\s*grab/s);
  assert.match(css, /\.toc-edge-dock-preview-line/);
  assert.match(css, /\.toc-edge-dock-preview-line\[data-level="6"\]/);
  assert.match(css, /\.toc-edge-dock-panel-host\s*\{[^}]*top:\s*0/s);
  assert.match(css, /\.toc-edge-dock-right \.toc-edge-dock-panel-host\s*\{[^}]*right:\s*0/s);
  assert.match(css, /\.toc-edge-dock-left \.toc-edge-dock-panel-host\s*\{[^}]*left:\s*0/s);
  assert.match(css, /\.toc-edge-dock-right \.toc-floating\.toc-floating-docked\s*\{[^}]*border-radius:\s*18px 0 0 18px[^}]*transform-origin:\s*right top/s);
  assert.match(css, /\.toc-edge-dock-left \.toc-floating\.toc-floating-docked\s*\{[^}]*border-radius:\s*0 18px 18px 0[^}]*transform-origin:\s*left top/s);
  assert.match(css, /\.toc-floating-expand\.toc-floating-left,[\s\S]*?\.toc-floating-expand\.toc-floating-right\s*\{[^}]*transform:\s*scaleX\(0\.12\)[^}]*opacity:\s*0/s);
  assert.match(css, /\.toc-floating-expand\.toc-expanded\s*\{[^}]*transform:\s*scaleX\(1\)[^}]*opacity:\s*1/s);
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.toc-floating-expand\s*\{[^}]*transition:\s*none/s);
  assert.match(dock, /toolbar\.setAttribute\('role', 'toolbar'\)/);
  assert.match(dock, /toc-edge-dock-preview/);
  assert.match(dock, /toc-edge-dock-preview-line/);
  assert.match(dock, /toc-edge-dock-preview-empty/);
  assert.match(panel, /toc-refresh-btn/);
  assert.match(panel, /toc-pick-btn/);
  assert.match(panel, /toc-config-btn/);
  assert.match(panel, /toc-side-btn/);
  assert.match(panel, /toc-list-toggle-btn/);
  assert.doesNotMatch(panel, /toc-drag-handle/);
  assert.match(panel, /toc-panel-spacer/);
  assert.match(dock, /setItems:/);
  assert.match(dock, /setActiveIndex:/);
  assert.match(dock, /toggleSide:/);
  assert.match(dock, /var tocButton = document\.createElement\('div'\)/);
  assert.match(dock, /var line = document\.createElement\('button'\)/);
  assert.match(dock, /line\.type = 'button'/);
  assert.match(dock, /line\.dataset\.index = String\(idx\)/);
  assert.match(dock, /function navigatePreviewItem[\s\S]*?options\.onNavigate && options\.onNavigate\(item, index\)/);
  assert.match(dock, /function onPreviewClick[\s\S]*?e\.stopPropagation\(\)[\s\S]*?navigatePreviewItem\(parseInt\([\s\S]*?dataset\.index/);
  assert.match(dock, /preview\.addEventListener\('click', onPreviewClick\b/);
  assert.doesNotMatch(dock, /preview\.setAttribute\('aria-hidden', 'true'\)/);
  assert.match(dock, /function onTocPointerEnter[\s\S]*?controller\.peek\(\);/);
  assert.match(dock, /function onTocClick\(\)[\s\S]*?lastPointerType !== 'touch'[\s\S]*?controller\.activate\(\);/);
  assert.match(dock, /function onRootPointerLeave\(e[^)]*\)[\s\S]*?lastPointerType !== 'touch'[\s\S]*?controller\.scheduleCollapse\(/);
  assert.match(dock, /function handleOutsidePointerDown[\s\S]*?controller\.getMode\(\) === 'peek'[\s\S]*?controller\.collapse\(\);/);
  assert.match(dock, /togglePinned:\s*function/);
  assert.match(dock, /PROGRAMMATIC_CLOSE_DELAY_MS:\s*1800/);
  assert.match(dock, /peek:\s*function\(opts[^)]*\)\s*\{[\s\S]*?controller\.peek\(\);[\s\S]*?opts && opts\.autoCollapse[\s\S]*?controller\.scheduleCollapse\(CFG\.PROGRAMMATIC_CLOSE_DELAY_MS\)/);
  assert.doesNotMatch(dock, /dockSwitchToClassic/);
  assert.doesNotMatch(dock, /onSwitchUiMode/);
  for (const locale of [en, zh]) {
    assert.match(locale, /"dockDragTitle"/);
    assert.match(locale, /"dockMoveToLeft"/);
    assert.match(locale, /"dockMoveToRight"/);
    assert.match(locale, /"pinPanel"/);
    assert.match(locale, /"unpinPanel"/);
    assert.match(locale, /"hideList"/);
    assert.match(locale, /"showList"/);
    assert.doesNotMatch(locale, /"dockDeactivate"/);
    assert.doesNotMatch(locale, /"searchPlaceholder"/);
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

test('panel top bar exposes direct action buttons without dropdown menu, search box, or Close TOC, and shows empty placeholder', () => {
  const dockFile = path.join(repoRoot, 'src/ui/edge-dock.ts');
  const panelFile = path.join(repoRoot, 'src/ui/floating-panel.ts');
  const dockSrc = fs.readFileSync(dockFile, 'utf8');
  const panelSrc = fs.readFileSync(panelFile, 'utf8');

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
        stack.push(...(n.children || []));
      }
      return null;
    };
    el.getBoundingClientRect = () => ({ top: 100, left: 0, right: 40, bottom: 175, width: 40, height: 75 });
    el.getRootNode = () => shadowRoot;
    el.focus = () => { shadowRoot.activeElement = el; };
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
    setTimeout() { return 1; },
    clearTimeout() {},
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

  let panel = null;
  const calls = { refresh: 0, pick: 0, config: 0 };
  const dock = sandbox.__exports.renderEdgeDock({
    closeDelayMs: 250,
    onSideChange(nextSide) {
      if (panel && dock.isPinned()) panel.setSide(nextSide);
    },
    onListHiddenChange(hidden) {
      if (panel) panel.setListHidden(hidden);
    }
  });
  const root = shadowRoot.children[0];

  assert.equal(root.querySelector('.toc-edge-dock-settings'), null, 'no always-visible settings icon in dock');
  assert.equal(root.querySelector('.toc-edge-dock-menu'), null, 'no dropdown quick menu in dock');

  // Empty TOC with custom selectors (emptyHidden=false) shows the subtle placeholder bar.
  assert.ok(root.querySelector('.toc-edge-dock-preview-empty'), 'placeholder bar renders when empty and not hidden');
  dock.setEmptyHidden(true);
  assert.equal(root.querySelector('.toc-edge-dock-preview-empty'), null, 'placeholder removed when emptyHidden is true');
  dock.setEmptyHidden(false);
  assert.ok(root.querySelector('.toc-edge-dock-preview-empty'), 'placeholder restored when emptyHidden becomes false');

  const items = [{ id: '0', el: makeEl('h2'), text: 'Intro', level: 2 }];
  dock.setItems(items);
  assert.equal(root.querySelector('.toc-edge-dock-preview-empty'), null, 'placeholder gone once items exist');
  dock.peek();

  panel = sandbox.__exports.renderFloatingPanel({
    items,
    side: dock.getSide(),
    mountTarget: dock.getPanelHost(),
    skipAnimation: true,
    draggable: true,
    onCollapse: () => dock.collapse(),
    onTogglePin: () => dock.togglePinned(),
    onRefresh: () => { calls.refresh++; },
    onPick: () => { if (dock.getMode() === 'peek') dock.collapse(); calls.pick++; },
    onSiteConfig: () => { calls.config++; },
    onToggleSide: () => dock.toggleSide(),
    listHidden: dock.isListHidden(),
    onToggleListHidden: () => dock.toggleListHidden()
  });

  assert.equal(root.querySelector('.toc-search'), null, 'no search box in panel');
  assert.equal(root.querySelector('.toc-menu-btn'), null, 'no overflow menu button in panel');

  const refreshBtn = root.querySelector('.toc-refresh-btn');
  const pickBtn = root.querySelector('.toc-pick-btn');
  const configBtn = root.querySelector('.toc-config-btn');
  const sideBtn = root.querySelector('.toc-side-btn');
  const listToggleBtn = root.querySelector('.toc-list-toggle-btn');
  const pinBtn = root.querySelector('.toc-pin-btn');
  const listEl = root.querySelector('.toc-list');
  const panelTop = root.querySelector('.toc-panel-top');
  const spacer = root.querySelector('.toc-panel-spacer');
  assert.equal(root.querySelector('.toc-drag-handle'), null, 'no separate drag grip icon');
  assert.ok(refreshBtn && pickBtn && configBtn && sideBtn && listToggleBtn && pinBtn && spacer, 'all direct toolbar controls and draggable spacer render');
  assert.equal(spacer.title, 'Drag to reposition', 'draggable blank spacer carries reposition tooltip');
  assert.equal(panelTop.title, 'Drag to reposition', 'panel top blank area carries reposition tooltip');
  assert.ok(
    panelTop.children.indexOf(sideBtn) < panelTop.children.indexOf(refreshBtn) &&
    panelTop.children.indexOf(refreshBtn) < panelTop.children.indexOf(listToggleBtn) &&
    panelTop.children.indexOf(listToggleBtn) < panelTop.children.indexOf(spacer) &&
    panelTop.children.indexOf(spacer) < panelTop.children.indexOf(pickBtn),
    'side toggle, refresh, and list toggle sit in the inner group before the draggable spacer'
  );

  // Toggling hide/show list collapses edge preview to a single line and hides .toc-list, then restores both.
  assert.equal(dock.isListHidden(), false);
  assert.equal(listEl.hidden, false);
  assert.ok(root.querySelector('.toc-edge-dock-preview-line'), 'preview lines exist before hiding list');
  listToggleBtn.dispatch('click');
  assert.equal(dock.isListHidden(), true, 'clicking toggle hides list');
  assert.equal(listEl.hidden, true, 'panel list body is hidden');
  assert.equal(root.querySelector('.toc-edge-dock-preview-line'), null, 'multi-line preview replaced by single line');
  assert.ok(root.querySelector('.toc-edge-dock-preview-hidden'), 'single edge line remains visible when list is hidden');
  listToggleBtn.dispatch('click');
  assert.equal(dock.isListHidden(), false, 'clicking toggle again shows list');
  assert.equal(listEl.hidden, false, 'panel list body restored');
  assert.ok(root.querySelector('.toc-edge-dock-preview-line'), 'multi-line preview restored');

  refreshBtn.dispatch('click');
  configBtn.dispatch('click');
  assert.equal(calls.refresh, 1);
  assert.equal(calls.config, 1);

  // Pick collapses peek mode before launching picker.
  pickBtn.dispatch('click');
  assert.equal(calls.pick, 1);
  assert.equal(dock.getMode(), 'collapsed', 'picking in peek mode collapses the panel');

  // Switching side while in peek collapses cleanly; while pinned stays pinned and flips side button label.
  dock.peek();
  assert.equal(sideBtn.getAttribute('aria-label'), 'Move to left side');
  sideBtn.dispatch('click');
  assert.equal(dock.getSide(), 'left');
  assert.equal(dock.getMode(), 'collapsed', 'changing side while in peek collapses cleanly');

  dock.pin();
  panel.setSide('left');
  assert.equal(sideBtn.getAttribute('aria-label'), 'Move to right side');
  sideBtn.dispatch('click');
  assert.equal(dock.getSide(), 'right');
  assert.equal(dock.getMode(), 'pinned', 'changing side while pinned stays pinned');
  assert.equal(sideBtn.getAttribute('aria-label'), 'Move to left side');

  panel.remove();
  dock.destroy();
});

test('promptsOnly hides ai and custom-heading lines in collapsed edge preview and highlights owning parent', () => {
  const dockFile = path.join(repoRoot, 'src/ui/edge-dock.ts');
  const dockSrc = fs.readFileSync(dockFile, 'utf8');

  function makeEl(tagName) {
    const el = {
      tagName: String(tagName).toUpperCase(),
      textContent: '',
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
    el.appendChild = (c) => { c._parent = el; el.children.push(c); return c; };
    el.replaceChildren = (...nodes) => {
      el.children.forEach((c) => { c._parent = null; });
      el.children.length = 0;
      nodes.forEach((n) => el.appendChild(n));
    };
    el.remove = () => { el.isConnected = false; };
    el.contains = (n) => { for (let p = n; p; p = p._parent) if (p === el) return true; return false; };
    el.closest = (sel) => {
      const w = sel.replace(/^\./, '');
      for (let p = el; p; p = p._parent) if (p._classes && p._classes.has(w)) return p;
      return null;
    };
    el.querySelectorAll = (sel) => {
      const w = sel.replace(/^\./, '');
      const out = [];
      (function walk(n) {
        for (const c of n.children || []) {
          if (c._classes && c._classes.has(w)) out.push(c);
          walk(c);
        }
      })(el);
      return out;
    };
    el.getBoundingClientRect = () => ({ top: 100, left: 0, right: 40, bottom: 175, width: 40, height: 75 });
    el.getRootNode = () => shadowRoot;
    el.addEventListener = (t, fn) => { (el._listeners[t] = el._listeners[t] || []).push(fn); };
    el.removeEventListener = () => {};
    el.dispatch = (t, ev = {}) => {
      ev.target = ev.target || el;
      ev.preventDefault = () => {};
      ev.stopPropagation = () => {};
      for (let p = el; p; p = p._parent) {
        for (const fn of [...(p._listeners[t] || [])]) fn(ev);
      }
    };
    return el;
  }

  const shadowRoot = makeEl('#shadow');
  shadowRoot.activeElement = null;
  const navigated = [];
  const sandbox = {
    console,
    document: {
      createElement: makeEl,
      documentElement: makeEl('html'),
      addEventListener() {},
      removeEventListener() {}
    },
    window: { innerWidth: 1200, innerHeight: 800, addEventListener() {}, removeEventListener() {} },
    location: { host: 'example.com' },
    AbortController,
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    EXTENSION_OWNER: 'toc-assistant',
    msg: (k) => k,
    getBadgePosByHost: async () => null,
    setBadgePosByHost() {},
    cleanupOwnedElements() {},
    normalizeSide: (s) => (s === 'left' ? 'left' : 'right'),
    createDragController: () => ({ destroy() {} }),
    getTocShadowRootSync: () => shadowRoot,
    __exports: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(moduleScript(dockSrc) + '\n__exports.renderEdgeDock = renderEdgeDock;', sandbox, { filename: dockFile });

  const items = [
    { text: 'Selected 1', level: 1, source: 'custom' },
    { text: 'Sub H2', level: 2, source: 'custom-heading' },
    { text: 'Sub H3', level: 3, source: 'custom-heading' },
    { text: 'Selected 2', level: 1, source: 'custom' },
    { text: 'AI Reply Heading', level: 2, source: 'ai' }
  ];
  const dock = sandbox.__exports.renderEdgeDock({
    items,
    onNavigate: (_item, idx) => navigated.push(idx)
  });
  const root = shadowRoot.children[0];

  assert.equal(root.querySelectorAll('.toc-edge-dock-preview-line').length, 5, 'all 5 preview lines shown initially');

  // Enable promptsOnly / selected-only: only custom items (indices 0 and 3) remain in collapsed preview.
  dock.setPromptsOnly(true);
  const filteredLines = root.querySelectorAll('.toc-edge-dock-preview-line');
  assert.deepEqual(
    filteredLines.map((l) => l.dataset.index),
    ['0', '3'],
    'hidden custom-heading and ai items are omitted from collapsed edge preview'
  );

  // Active reading position inside a hidden sub-heading (index 2) highlights owning parent (index 0).
  dock.setActiveIndex(2);
  assert.equal(filteredLines[0].classList.contains('toc-edge-dock-preview-line-active'), true);
  assert.equal(filteredLines[1].classList.contains('toc-edge-dock-preview-line-active'), false);

  // Clicking the second visible preview line still navigates to original index 3.
  filteredLines[1].dispatch('click');
  assert.deepEqual(navigated, [3]);

  // Turning promptsOnly back off restores all 5 preview lines and highlights exact index 2.
  dock.setPromptsOnly(false);
  const restoredLines = root.querySelectorAll('.toc-edge-dock-preview-line');
  assert.equal(restoredLines.length, 5);
  assert.equal(restoredLines[2].classList.contains('toc-edge-dock-preview-line-active'), true);

  dock.destroy();
});
