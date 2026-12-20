// Real-browser smoke suite for Web TOC Assistant.
// Loads the built `.output/chrome-mv3` extension into headless Chromium via
// Playwright, inspects the real CLOSED Shadow DOM over CDP (`DOM.getDocument`
// with `pierce: true`), and verifies:
//   1. First-run onboarding opens options.html with quick-start guide
//   2. Opt-in default (no DOM trace before the user enables a site)
//   3. Article content-region & hidden filtering, closed-shadow isolation, scroll
//   4. 3-pillar visual picking across 5 real AI chat DOM snapshots (+ streaming append & scope picking)
//   5. Single-row direct toolbar (no search box), hide-list toggle, and Escape close
//   6. Disable / full shadow-host teardown
//
// Run: `npm run test:browser` (after `npm run build`).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const fixturesDir = path.join(__dirname, 'fixtures');
const extensionPath = path.join(repoRoot, '.output', 'chrome-mv3');

const HOST_SELECTOR = '.toc-shadow-host[data-toc-owner="web-toc-assistant"]';

// ---------------------------------------------------------------------------
// Locate a Chromium binary that supports `--load-extension`
// ---------------------------------------------------------------------------

function resolveChromiumExecutable() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  try {
    const def = chromium.executablePath();
    if (def && fs.existsSync(def)) return def;
  } catch (_) {}

  // Fallback: any Playwright-managed Chromium revision already cached locally.
  const cacheRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'ms-playwright'),
    process.env.HOME && path.join(process.env.HOME, '.cache', 'ms-playwright'),
    process.env.HOME && path.join(process.env.HOME, 'Library', 'Caches', 'ms-playwright'),
  ].filter(Boolean);

  for (const root of cacheRoots) {
    if (!fs.existsSync(root)) continue;
    const dirs = fs.readdirSync(root)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const d of dirs) {
      const candidates = [
        path.join(root, d, 'chrome-win64', 'chrome.exe'),
        path.join(root, d, 'chrome-win', 'chrome.exe'),
        path.join(root, d, 'chrome-linux', 'chrome'),
        path.join(root, d, 'chrome-linux64', 'chrome'),
        path.join(root, d, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
      ];
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Local static server for fixture pages
// ---------------------------------------------------------------------------

function startFixtureServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const name = (req.url || '/').split('?')[0].replace(/^\/+/, '');
      const file = path.join(fixturesDir, name);
      if (!name || !file.startsWith(fixturesDir) || !fs.existsSync(file)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(file));
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

// ---------------------------------------------------------------------------
// CDP helpers to inspect the real CLOSED Shadow DOM
// ---------------------------------------------------------------------------

function getAttr(node, name) {
  const attrs = node.attributes || [];
  for (let i = 0; i < attrs.length; i += 2) {
    if (attrs[i] === name) return attrs[i + 1];
  }
  return null;
}

function hasClass(node, cls) {
  const value = getAttr(node, 'class') || '';
  return value.split(/\s+/).includes(cls);
}

function isHiddenNode(node) {
  return getAttr(node, 'hidden') !== null;
}

function textOf(node) {
  if (node.nodeType === 3) return node.nodeValue || '';
  let out = '';
  for (const c of node.children || []) out += textOf(c);
  return out;
}

function findNodes(root, predicate, out = []) {
  if (!root) return out;
  if (predicate(root)) out.push(root);
  for (const c of root.children || []) findNodes(c, predicate, out);
  for (const sr of root.shadowRoots || []) findNodes(sr, predicate, out);
  return out;
}

async function getExtensionShadowRoot(cdp) {
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
  const hosts = findNodes(
    root,
    (n) => n.nodeType === 1 && hasClass(n, 'toc-shadow-host') && getAttr(n, 'data-toc-owner') === 'web-toc-assistant'
  );
  if (!hosts.length) return null;
  const shadow = (hosts[0].shadowRoots || [])[0] || null;
  return { host: hosts[0], shadow };
}

async function waitFor(fn, { timeout = 6000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`);
}

async function nodeCenter(cdp, nodeId) {
  const { model } = await cdp.send('DOM.getBoxModel', { nodeId });
  const q = model.border;
  const x = (q[0] + q[2] + q[4] + q[6]) / 4;
  const y = (q[1] + q[3] + q[5] + q[7]) / 4;
  return { x, y };
}

async function expandDockAndReadItems(page, cdp) {
  // Wait for the dock and at least one preview line to exist inside the closed shadow root.
  const tocBtn = await waitFor(async () => {
    const res = await getExtensionShadowRoot(cdp);
    if (!res || !res.shadow) return null;
    const dock = findNodes(res.shadow, (n) => hasClass(n, 'toc-edge-dock'))[0];
    if (!dock || hasClass(dock, 'toc-dock-empty')) return null;
    const btn = findNodes(res.shadow, (n) => hasClass(n, 'toc-edge-dock-toc'))[0];
    const lines = findNodes(res.shadow, (n) => hasClass(n, 'toc-edge-dock-preview-line'));
    return btn && lines.length > 0 ? btn : null;
  }, { label: 'edge dock preview lines' });

  const center = await nodeCenter(cdp, tocBtn.nodeId);
  await page.mouse.move(center.x, center.y);

  // Wait for floating panel items to mount inside the closed shadow root.
  return await waitFor(async () => {
    const res = await getExtensionShadowRoot(cdp);
    if (!res || !res.shadow) return null;
    const panel = findNodes(res.shadow, (n) => hasClass(n, 'toc-floating'))[0];
    if (!panel || hasClass(panel, 'toc-floating-expand')) return null;
    const items = findNodes(panel, (n) => hasClass(n, 'toc-item'));
    if (!items.length) return null;
    return {
      panel,
      items: items.map((n) => ({
        nodeId: n.nodeId,
        text: textOf(n).trim(),
        level: Number(getAttr(n, 'data-level') || 2),
        source: getAttr(n, 'data-source') || '',
        hidden: isHiddenNode(n),
      })),
    };
  }, { label: 'expanded TOC items' });
}

// ---------------------------------------------------------------------------
// Test runner
// ---------------------------------------------------------------------------

async function run() {
  if (!fs.existsSync(path.join(extensionPath, 'manifest.json'))) {
    throw new Error(`Extension build not found at ${extensionPath}. Run "npm run build" first.`);
  }
  const executablePath = resolveChromiumExecutable();
  if (!executablePath) {
    throw new Error('No Playwright Chromium binary found. Install one with: npx playwright-core install chromium');
  }

  const { server, baseUrl } = await startFixtureServer();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webtoc-smoke-'));
  let context;
  let passed = 0;
  const failures = [];

  async function scenario(name, fn) {
    try {
      await fn();
      passed++;
      console.log(`  PASS  ${name}`);
    } catch (err) {
      failures.push({ name, err });
      console.error(`  FAIL  ${name}\n        ${err.stack || err.message}`);
    }
  }

  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      executablePath,
      headless: true,
      viewport: { width: 1280, height: 800 },
      args: [
        '--headless=new',
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
      ],
    });

    // Wait for the MV3 service worker to start.
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 10000 });
    const extensionId = new URL(sw.url()).host;
    const optionsUrl = `chrome-extension://${extensionId}/options.html`;

    // Helper: enable/disable an origin through the REAL options page → background protocol.
    let optionsPage;
    async function setSiteEnabled(origin, enabled) {
      const res = await optionsPage.evaluate(async ({ origin, enabled }) => {
        return await chrome.runtime.sendMessage({
          type: 'toc:persistActiveState',
          enabled,
          origin,
        });
      }, { origin, enabled });
      assert.equal(res && res.ok, true, `background accepted state change for ${origin}`);
    }

    // Intercept virtual chatbot hosts so fixtures run under real hostnames offline.
    const hostFixtures = {
      'https://chatgpt.com/c/smoke': 'chatgpt.html',
      'https://claude.ai/chat/smoke': 'claude.html',
      'https://gemini.google.com/app/smoke': 'gemini.html',
      'https://gemini.google.com/app/smoke-2026': 'gemini-2026.html',
      'https://chat.deepseek.com/a/chat/smoke': 'deepseek.html',
      'https://app.agnes-ai.com/chat': 'agnes.html',
    };
    for (const [url, file] of Object.entries(hostFixtures)) {
      const html = fs.readFileSync(path.join(fixturesDir, file), 'utf8');
      await context.route(url, (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
    }

    // 1. First-run onboarding: onInstalled opens options.html automatically.
    await scenario('first-run install opens options page with 3-step getting-started guide', async () => {
      optionsPage = await waitFor(
        () => context.pages().find((p) => p.url().startsWith(optionsUrl)),
        { timeout: 6000, label: 'first-run options tab' }
      );
      await optionsPage.waitForSelector('#howto-steps li');
      const stepCount = await optionsPage.locator('#howto-steps li').count();
      assert.equal(stepCount, 3, 'three getting-started steps rendered');
      assert.equal(await optionsPage.locator('#quick-list').count(), 0, 'no hardcoded AI site list');
    });

    // 2. Opt-in by default + article content-region filtering + closed shadow root + click-to-scroll.
    await scenario('article page stays untouched until enabled, filters chrome/hidden headings, isolates closed Shadow DOM, and scrolls on click', async () => {
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await page.goto(`${baseUrl}/article.html`, { waitUntil: 'load' });
      await page.waitForTimeout(300);

      // Opt-in default: nothing injected before enabling.
      const before = await page.evaluate((sel) => !!document.querySelector(sel), HOST_SELECTOR);
      assert.equal(before, false, 'disabled site must have no extension DOM');

      // Enable localhost origin through background.
      await setSiteEnabled(baseUrl, true);

      // Host exists AND its shadowRoot is null to page scripts (closed Shadow DOM).
      await waitFor(() => page.evaluate((sel) => !!document.querySelector(sel), HOST_SELECTOR), { label: 'shadow host mounted' });
      const exposedShadow = await page.evaluate((sel) => document.querySelector(sel).shadowRoot, HOST_SELECTOR);
      assert.equal(exposedShadow, null, 'shadow root must stay closed to page scripts');

      const { items } = await expandDockAndReadItems(page, cdp);
      const texts = items.map((i) => i.text);
      assert.deepEqual(texts, [
        'Web Architecture Guide',
        'Content Region Detection',
        'Shadow DOM Isolation',
        'Performance Budgets',
      ], 'only visible <main><article> headings included; nav/aside/footer/hidden excluded');

      // Clicking the last TOC item scrolls the page down.
      const beforeY = await page.evaluate(() => window.scrollY);
      const lastCenter = await nodeCenter(cdp, items[items.length - 1].nodeId);
      await page.mouse.click(lastCenter.x, lastCenter.y);
      await waitFor(() => page.evaluate((y0) => window.scrollY > y0, beforeY), { label: 'page scroll after TOC click' });

      // No always-visible circular settings icon, dropdown menu, or search box should exist.
      const shadowBeforeActions = await getExtensionShadowRoot(cdp);
      assert.equal(
        findNodes(shadowBeforeActions.shadow, (n) => hasClass(n, 'toc-edge-dock-settings')).length,
        0,
        'no persistent circular settings icon exists in the edge dock'
      );
      assert.equal(
        findNodes(shadowBeforeActions.shadow, (n) => hasClass(n, 'toc-edge-dock-menu')).length,
        0,
        'no dropdown quick menu exists in the edge dock'
      );
      assert.equal(
        findNodes(shadowBeforeActions.shadow, (n) => hasClass(n, 'toc-search')).length,
        0,
        'no search input exists in the panel'
      );

      // Direct toolbar icon buttons inside the expanded panel must have painted
      // SVG geometry and work on direct click inside the closed Shadow DOM.
      const configBtn = await waitFor(async () => {
        const res = await getExtensionShadowRoot(cdp);
        return res && res.shadow && findNodes(res.shadow, (n) => hasClass(n, 'toc-config-btn'))[0];
      }, { label: 'panel Site Config button' });
      const configPath = findNodes(configBtn, (n) => n.nodeName.toLowerCase() === 'path')[0];
      assert.ok(configPath, 'config button SVG path renders inside button');
      const configPathBox = await cdp.send('DOM.getBoxModel', { nodeId: configPath.nodeId });
      assert.ok(configPathBox.model.width > 0 && configPathBox.model.height > 0, `config button SVG must have painted geometry: ${configPathBox.model.width}x${configPathBox.model.height}`);
      const cfgPos = await nodeCenter(cdp, configBtn.nodeId);
      await page.mouse.click(cfgPos.x, cfgPos.y);

      await waitFor(async () => {
        const res = await getExtensionShadowRoot(cdp);
        return res && res.shadow && findNodes(res.shadow, (n) => hasClass(n, 'toc-overlay'))[0];
      }, { label: 'Site Config overlay dialog opened' });
      await page.keyboard.press('Escape');
      await waitFor(async () => {
        const res = await getExtensionShadowRoot(cdp);
        return res && res.shadow && !findNodes(res.shadow, (n) => hasClass(n, 'toc-overlay'))[0];
      }, { label: 'Site Config overlay dialog closed' });

      // Direct Pick Element button starts the crosshair picker on the page.
      await expandDockAndReadItems(page, cdp);
      const pickBtn = await waitFor(async () => {
        const res = await getExtensionShadowRoot(cdp);
        return res && res.shadow && findNodes(res.shadow, (n) => hasClass(n, 'toc-pick-btn'))[0];
      }, { label: 'panel Pick Element button' });
      const pickPos = await nodeCenter(cdp, pickBtn.nodeId);
      await page.mouse.click(pickPos.x, pickPos.y);

      await waitFor(() => page.evaluate(() => document.body.style.cursor === 'crosshair'), { label: 'element picker crosshair active' });
      await page.keyboard.press('Escape');
      await waitFor(() => page.evaluate(() => document.body.style.cursor !== 'crosshair'), { label: 'element picker canceled on Escape' });

      // Pin button: top-right on right side, keeps panel open when moving away /
      // clicking host page, shifts to top-left when dock moves to left side, and
      // unpinning restores hover-collapse.
      const expanded = await expandDockAndReadItems(page, cdp);
      const panelBox = await cdp.send('DOM.getBoxModel', { nodeId: expanded.panel.nodeId });
      const pLeft = panelBox.model.border[0];
      const pRight = panelBox.model.border[2];
      const pMidX = (pLeft + pRight) / 2;

      const pinNodeRight = findNodes(expanded.panel, (n) => hasClass(n, 'toc-pin-btn'))[0];
      assert.ok(pinNodeRight, 'pin button renders in expanded panel');
      const pinPath = findNodes(pinNodeRight, (n) => n.nodeName.toLowerCase() === 'path')[1];
      assert.ok(pinPath, 'pin SVG path renders inside button');
      const pinPathBox = await cdp.send('DOM.getBoxModel', { nodeId: pinPath.nodeId });
      assert.ok(pinPathBox.model.width > 0 && pinPathBox.model.height > 0, `pin SVG path must have painted geometry (not wiped by all:unset): ${pinPathBox.model.width}x${pinPathBox.model.height}`);
      const pinPosRight = await nodeCenter(cdp, pinNodeRight.nodeId);
      assert.ok(pinPosRight.x > pMidX, `right-docked pin button sits on top-right (${pinPosRight.x} > ${pMidX})`);

      // Click pin → move mouse to page center & click → panel stays open!
      await page.mouse.click(pinPosRight.x, pinPosRight.y);
      await page.mouse.move(400, 400);
      await page.mouse.click(400, 400);
      await page.waitForTimeout(450);
      const stillPinned = await getExtensionShadowRoot(cdp);
      assert.ok(
        stillPinned && stillPinned.shadow && findNodes(stillPinned.shadow, (n) => hasClass(n, 'toc-floating'))[0],
        'pinned panel stays open after pointer leaves and page is clicked'
      );

      // Direct Move to left button while pinned → pin button moves to top-left corner!
      const moveLeftBtn = findNodes(stillPinned.shadow, (n) => hasClass(n, 'toc-side-btn'))[0];
      assert.ok(moveLeftBtn, 'direct side-toggle button renders in pinned panel');
      const moveLeftPos = await nodeCenter(cdp, moveLeftBtn.nodeId);
      await page.mouse.click(moveLeftPos.x, moveLeftPos.y);

      const leftInfo = await waitFor(async () => {
        const res = await getExtensionShadowRoot(cdp);
        const panel = res && res.shadow && findNodes(res.shadow, (n) => hasClass(n, 'toc-floating-left'))[0];
        if (!panel) return null;
        const pin = findNodes(panel, (n) => hasClass(n, 'toc-pin-btn'))[0];
        return pin ? { panel, pin } : null;
      }, { label: 'pinned panel moved to left side' });
      const leftPanelBox = await cdp.send('DOM.getBoxModel', { nodeId: leftInfo.panel.nodeId });
      const lpMidX = (leftPanelBox.model.border[0] + leftPanelBox.model.border[2]) / 2;
      const pinPosLeft = await nodeCenter(cdp, leftInfo.pin.nodeId);
      assert.ok(pinPosLeft.x < lpMidX, `left-docked pin button sits on top-left (${pinPosLeft.x} < ${lpMidX})`);

      // Click pin again to unpin → move away → panel collapses!
      await page.mouse.click(pinPosLeft.x, pinPosLeft.y);
      await page.mouse.move(600, 400);
      await waitFor(async () => {
        const res = await getExtensionShadowRoot(cdp);
        return res && res.shadow && !findNodes(res.shadow, (n) => hasClass(n, 'toc-floating'))[0];
      }, { label: 'unpinned panel collapses when pointer leaves' });

      await page.close();
    });

    // Helper: run the real visual element picker on an AI chat page (with optional
    // conversation area scoping) and return the saved TOC panel & items.
    async function pickChatPromptAndSave(page, cdp, promptSelector, opts = {}) {
      const { panel } = await expandDockAndReadItems(page, cdp);
      const pickBtn = findNodes(panel, (n) => hasClass(n, 'toc-pick-btn'))[0];
      assert.ok(pickBtn, 'Pick Element button is reachable');
      const pickPos = await nodeCenter(cdp, pickBtn.nodeId);
      await page.mouse.click(pickPos.x, pickPos.y);

      await waitFor(() => page.evaluate(() => document.body.style.cursor === 'crosshair'), { label: 'picker active' });
      const promptBox = await page.locator(promptSelector).first().boundingBox();
      assert.ok(promptBox, `prompt element visible: ${promptSelector}`);
      await page.mouse.move(promptBox.x + promptBox.width / 2, promptBox.y + promptBox.height / 2);
      await page.mouse.click(promptBox.x + promptBox.width / 2, promptBox.y + promptBox.height / 2);

      let overlay = await waitFor(async () => {
        const res = await getExtensionShadowRoot(cdp);
        const dlg = res && res.shadow && findNodes(res.shadow, (n) => hasClass(n, 'toc-overlay'))[0];
        if (!dlg) return null;
        const samples = findNodes(dlg, (n) => hasClass(n, 'toc-picker-sample'));
        return samples.length >= 1 ? dlg : null;
      }, { label: 'smart picker confirmation dialog' });

      // Zero Advanced options drawer and no Exclude unwanted button: purely visual confirmation dialog.
      assert.equal(findNodes(overlay, (n) => hasClass(n, 'toc-advanced-details')).length, 0, 'no Advanced options drawer exists');
      assert.equal(findNodes(overlay, (n) => hasClass(n, 'toc-overlay-textarea')).length, 0, 'no raw CSS textarea exposed');
      assert.equal(findNodes(overlay, (n) => getAttr(n, 'data-act') === 'exclude-negative').length, 0, 'no Exclude unwanted button exists');

      // Optional conversation area scope picking step inside review dialog.
      if (opts.scopeSelector) {
        const scopeBtn = findNodes(overlay, (n) => getAttr(n, 'data-act') === 'pick-scope')[0];
        assert.ok(scopeBtn, 'Pick area button exists');
        const scPos = await nodeCenter(cdp, scopeBtn.nodeId);
        await page.mouse.click(scPos.x, scPos.y);

        await waitFor(() => page.evaluate(() => document.body.style.cursor === 'crosshair'), { label: 'scope picker active' });
        const scBox = await page.locator(opts.scopeSelector).first().boundingBox();
        assert.ok(scBox, `scope element visible: ${opts.scopeSelector}`);
        await page.mouse.move(scBox.x + scBox.width / 2, scBox.y + scBox.height / 2);
        await page.mouse.click(scBox.x + scBox.width / 2, scBox.y + scBox.height / 2);

        overlay = await waitFor(async () => {
          const res = await getExtensionShadowRoot(cdp);
          const dlg = res && res.shadow && findNodes(res.shadow, (n) => hasClass(n, 'toc-overlay'))[0];
          if (!dlg) return null;
          const clearScopeBtn = findNodes(dlg, (n) => getAttr(n, 'data-act') === 'clear-scope' && !isHiddenNode(n))[0];
          return clearScopeBtn ? dlg : null;
        }, { label: 'picker dialog reopened with scope area bound' });
      }

      const saveBtn = findNodes(overlay, (n) => hasClass(n, 'toc-btn-primary'))[0];
      assert.ok(saveBtn, 'Save config button exists');
      const savePos = await nodeCenter(cdp, saveBtn.nodeId);
      await page.mouse.click(savePos.x, savePos.y);

      await waitFor(async () => {
        const res = await getExtensionShadowRoot(cdp);
        return res && res.shadow && !findNodes(res.shadow, (n) => hasClass(n, 'toc-overlay'))[0];
      }, { label: 'picker dialog closed after save' });

      return await waitFor(async () => {
        const res = await getExtensionShadowRoot(cdp);
        const dock = res && res.shadow && findNodes(res.shadow, (n) => hasClass(n, 'toc-edge-dock'))[0];
        if (!dock) return null;
        let openPanel = findNodes(res.shadow, (n) => hasClass(n, 'toc-floating'))[0];
        if (!openPanel) {
          const btn = findNodes(dock, (n) => hasClass(n, 'toc-edge-dock-button'))[0];
          if (btn) {
            const p = await nodeCenter(cdp, btn.nodeId);
            await page.mouse.move(p.x, p.y);
          }
          return null;
        }
        const itemNodes = findNodes(openPanel, (n) => hasClass(n, 'toc-item'));
        const items = itemNodes.map((n) => ({
          nodeId: n.nodeId,
          text: textOf(n).trim(),
          level: Number(getAttr(n, 'data-level') || 0),
          source: getAttr(n, 'data-source') || '',
        }));
        if (!opts.waitForText || items.some((i) => i.text.includes(opts.waitForText))) {
          return { panel: openPanel, items };
        }
        return null;
      }, { timeout: 6000, label: 'saved picked TOC items' });
    }

    // 3. Universal smart picking across 5 real AI chat DOM architectures (zero hardcoded adapters!).
    await scenario('ChatGPT snapshot builds picked conversation outline and live-updates on streaming append', async () => {
      await setSiteEnabled('https://chatgpt.com', true);
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await page.goto('https://chatgpt.com/c/smoke', { waitUntil: 'load' });

      const { items } = await pickChatPromptAndSave(page, cdp, '[data-message-author-role="user"]', {
        waitForText: 'Shadow DOM isolation'
      });
      const texts = items.map((i) => i.text);
      assert.ok(texts.some((t) => t.includes('Shadow DOM isolation')), `user turn 1 present: ${JSON.stringify(texts)}`);
      assert.ok(texts.includes('Closed Shadow Root'), `assistant h2 present: ${JSON.stringify(texts)}`);
      assert.ok(texts.includes('Append-Only Fast Path'), `assistant turn 2 heading present: ${JSON.stringify(texts)}`);

      // Simulate a new streaming conversation turn and verify the live outline updates.
      await page.evaluate(() => window.appendTurn('Explain browser smoke tests', 'Playwright CDP Verification'));
      const updated = await waitFor(async () => {
        const res = await getExtensionShadowRoot(cdp);
        const panel = res && res.shadow && findNodes(res.shadow, (n) => hasClass(n, 'toc-floating'))[0];
        if (!panel) return null;
        const list = findNodes(panel, (n) => hasClass(n, 'toc-item')).map((n) => textOf(n).trim());
        return list.includes('Playwright CDP Verification') ? list : null;
      }, { timeout: 6000, label: 'streamed turn in TOC' });
      assert.ok(updated.some((t) => t.includes('Explain browser smoke tests')));
      await page.close();
    });

    const chatCases = [
      {
        name: 'Claude snapshot builds picked outline and supports custom-only toggle',
        url: 'https://claude.ai/chat/smoke',
        promptSelector: '[data-testid="user-message"]',
        waitForText: 'Compare Manifest V3',
        expected: ['Compare Manifest V3 on Chrome and Firefox', 'Background Lifecycle', 'Dynamic URLs'],
      },
      {
        name: 'Gemini 2026 data-test-id snapshot builds picked outline and scopes headings to conversation',
        url: 'https://gemini.google.com/app/smoke-2026',
        promptSelector: '[data-test-id="user-query"]',
        waitForText: '显示该帐号无法使用gemini',
        expected: ['显示该帐号无法使用gemini', '常见原因', '排查与解决步骤', '如果是 Workspace 账号怎么处理', '管理员控制台开启方式'],
      },
      {
        name: 'DeepSeek snapshot builds picked outline with H1-H6 headings',
        url: 'https://chat.deepseek.com/a/chat/smoke',
        promptSelector: '.ds-message',
        waitForText: 'Explain XPath validation safety rules',
        expected: ['Explain XPath validation safety rules', 'Rejected Wildcards', 'Why keep validator parity?', 'Client and Background Parity'],
      },
      {
        name: 'Agnes Tailwind snapshot picks prompts + conversation area scope to exclude sidebar headings',
        url: 'https://app.agnes-ai.com/chat',
        promptSelector: '.animate-message-in.justify-end',
        scopeSelector: '.animate-message-in.justify-end',
        waitForText: 'First Agnes prompt',
        expected: ['First Agnes prompt about quarterly report', 'Revenue Highlights', 'Second Agnes prompt about risk factors', 'Supply Chain Risks'],
        forbidden: ['Chat History'],
      },
    ];

    for (const tc of chatCases) {
      await scenario(tc.name, async () => {
        const origin = new URL(tc.url).origin;
        await setSiteEnabled(origin, true);
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        await page.goto(tc.url, { waitUntil: 'load' });
        const { panel: chatPanel, items } = await pickChatPromptAndSave(page, cdp, tc.promptSelector, {
          scopeSelector: tc.scopeSelector,
          waitForText: tc.waitForText,
        });
        const texts = items.map((i) => i.text);
        for (const want of tc.expected) {
          assert.ok(texts.some((t) => t.includes(want)), `expected "${want}" in ${JSON.stringify(texts)}`);
        }
        for (const bad of (tc.forbidden || [])) {
          assert.ok(!texts.some((t) => t.includes(bad)), `forbidden "${bad}" leaked into ${JSON.stringify(texts)}`);
        }
        // On Claude (mix of picked prompts + H1-H6 sub-headings), verify prompts/custom-only filter works.
        if (tc.url.includes('claude.ai')) {
          const customCount = items.filter((i) => i.source === 'custom').length;
          assert.ok(customCount > 0 && customCount < items.length, 'Claude picked outline has both custom prompts and H1-H6 sub-headings');
          const promptsBtn = findNodes(chatPanel, (n) => hasClass(n, 'toc-prompts-btn'))[0];
          assert.ok(promptsBtn, 'custom-only toggle button renders on hybrid outline');
          const pPos = await nodeCenter(cdp, promptsBtn.nodeId);
          await page.mouse.click(pPos.x, pPos.y);
          await waitFor(async () => {
            const res = await getExtensionShadowRoot(cdp);
            const lines = res && res.shadow && findNodes(res.shadow, (n) => hasClass(n, 'toc-edge-dock-preview-line'));
            const visibleFolds = res && res.shadow && findNodes(res.shadow, (n) => hasClass(n, 'toc-item-fold') && !isHiddenNode(n));
            return lines && lines.length === customCount && visibleFolds && visibleFolds.length === 0;
          }, { label: 'collapsed edge preview and fold toggles hide sub-headings when custom-only is enabled' });
          await page.mouse.click(pPos.x, pPos.y);
          await waitFor(async () => {
            const res = await getExtensionShadowRoot(cdp);
            const lines = res && res.shadow && findNodes(res.shadow, (n) => hasClass(n, 'toc-edge-dock-preview-line'));
            const visibleFolds = res && res.shadow && findNodes(res.shadow, (n) => hasClass(n, 'toc-item-fold') && !isHiddenNode(n));
            return lines && lines.length === items.length && visibleFolds && visibleFolds.length > 0;
          }, { label: 'collapsed edge preview and fold toggles restore when custom-only is disabled' });
        }
        await page.close();
      });
    }

    // 4. Long 12-heading outline: aligned single-row direct toolbar, no search box, Escape closes directly.
    await scenario('long outline renders single-row direct toolbar without search box and closes on Escape', async () => {
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await page.goto(`${baseUrl}/long-outline.html`, { waitUntil: 'load' });

      const { panel: longPanel, items } = await expandDockAndReadItems(page, cdp);
      assert.equal(items.length, 12);
      assert.equal(findNodes(longPanel, (n) => hasClass(n, 'toc-search')).length, 0, 'no search box on long outlines');

      const sideBtn = findNodes(longPanel, (n) => hasClass(n, 'toc-side-btn'))[0];
      const pickBtn = findNodes(longPanel, (n) => hasClass(n, 'toc-pick-btn'))[0];
      const configBtn = findNodes(longPanel, (n) => hasClass(n, 'toc-config-btn'))[0];
      const listToggleBtn = findNodes(longPanel, (n) => hasClass(n, 'toc-list-toggle-btn'))[0];
      const longPin = findNodes(longPanel, (n) => hasClass(n, 'toc-pin-btn'))[0];
      assert.equal(findNodes(longPanel, (n) => hasClass(n, 'toc-refresh-btn')).length, 0, 'no refresh button in top toolbar');
      assert.equal(findNodes(longPanel, (n) => hasClass(n, 'toc-drag-handle')).length, 0, 'no separate drag grip icon');
      assert.ok(sideBtn && pickBtn && configBtn && listToggleBtn && longPin, 'all 5 direct top-bar buttons render');

      const centers = await Promise.all([sideBtn, listToggleBtn, pickBtn, configBtn, longPin].map((n) => nodeCenter(cdp, n.nodeId)));
      for (const c of centers) {
        assert.ok(
          Math.abs(c.y - centers[0].y) <= 2,
          `toolbar buttons stay aligned on one horizontal row (${c.y} vs ${centers[0].y})`
        );
      }
      assert.ok(
        Math.abs(centers[2].x - centers[1].x) > 40,
        `inner group (side + list toggle) separated from outer controls (${centers[1].x} vs ${centers[2].x})`
      );

      // Click hide-list toggle → list hides, moving away collapses to a single edge line,
      // hovering that single line re-expands toolbar-only panel, and clicking toggle restores list.
      await page.mouse.click(centers[1].x, centers[1].y);
      await waitFor(async () => {
        const res = await getExtensionShadowRoot(cdp);
        const listEl = res && res.shadow && findNodes(res.shadow, (n) => hasClass(n, 'toc-list'))[0];
        return listEl && isHiddenNode(listEl);
      }, { label: 'outline list hidden after clicking toggle' });

      await page.mouse.move(400, 400);
      const singleLineNode = await waitFor(async () => {
        const res = await getExtensionShadowRoot(cdp);
        if (!res || !res.shadow) return null;
        if (findNodes(res.shadow, (n) => hasClass(n, 'toc-floating'))[0]) return null;
        const previewLines = findNodes(res.shadow, (n) => hasClass(n, 'toc-edge-dock-preview-line'));
        if (previewLines.length !== 0) return null;
        return findNodes(res.shadow, (n) => hasClass(n, 'toc-edge-dock-preview-hidden'))[0] || null;
      }, { label: 'collapsed dock leaves single indicator line when list is hidden' });

      const singleLineCenter = await nodeCenter(cdp, singleLineNode.nodeId);
      await page.mouse.move(singleLineCenter.x, singleLineCenter.y);
      const restoreBtn = await waitFor(async () => {
        const res = await getExtensionShadowRoot(cdp);
        const panel = res && res.shadow && findNodes(res.shadow, (n) => hasClass(n, 'toc-floating'))[0];
        if (!panel || hasClass(panel, 'toc-floating-expand')) return null;
        const listEl = findNodes(panel, (n) => hasClass(n, 'toc-list'))[0];
        if (!listEl || !isHiddenNode(listEl)) return null;
        return findNodes(panel, (n) => hasClass(n, 'toc-list-toggle-btn'))[0] || null;
      }, { label: 'hovering single line re-expands compact toolbar panel' });

      const restoreCenter = await nodeCenter(cdp, restoreBtn.nodeId);
      await page.mouse.click(restoreCenter.x, restoreCenter.y);
      await waitFor(async () => {
        const res = await getExtensionShadowRoot(cdp);
        const listEl = res && res.shadow && findNodes(res.shadow, (n) => hasClass(n, 'toc-list'))[0];
        return listEl && !isHiddenNode(listEl);
      }, { label: 'clicking toggle again restores outline list' });

      // Escape closes panel directly.
      await page.keyboard.press('Escape');
      await waitFor(async () => {
        const res = await getExtensionShadowRoot(cdp);
        const panel = findNodes(res.shadow, (n) => hasClass(n, 'toc-floating'))[0];
        return !panel;
      }, { label: 'Escape closes panel directly' });

      await page.close();
    });

    // 5. Disabling a site tears down the shadow host completely.
    await scenario('disabling a site tears down the shadow host completely', async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/article.html`, { waitUntil: 'load' });
      await waitFor(() => page.evaluate((sel) => !!document.querySelector(sel), HOST_SELECTOR), { label: 'shadow host before disable' });

      await setSiteEnabled(baseUrl, false);
      await waitFor(() => page.evaluate((sel) => !document.querySelector(sel), HOST_SELECTOR), { label: 'shadow host removed on disable' });
      await page.close();
    });
  } finally {
    if (context) await context.close().catch(() => {});
    server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }

  console.log(`\nBrowser smoke summary: ${passed} passed, ${failures.length} failed.`);
  if (failures.length) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
