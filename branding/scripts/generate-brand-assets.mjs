#!/usr/bin/env node

import { Resvg } from '@resvg/resvg-js';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  C, esc, fontStack, resvgFontOptions, measureText, commonDefs,
  brandMark, dockPanel, mockPage, browserChrome, MOCK,
} from './brand-common.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ICON_SVG_DIR = path.join(ROOT, 'icons', 'svg');
const ICON_PNG_DIR = path.join(ROOT, 'icons', 'png');
const PUBLIC_ICON_DIR = path.join(ROOT, 'public/icons');
const BRAND_DIR = path.join(ROOT, 'branding', 'assets');
const ICON_SIZES = [16, 32, 48, 128];

// Runtime icon colors (kept separate from the promotional palette)
const ICON = { enabledMark: '#202124', outlineGray: '#737373', white: '#ffffff', fold: '#f3f4f6' };

const COPY = {
  en: {
    name: 'Web TOC Assistant',
    tagline: 'Live outlines for webpages & AI chats',
    bullets: [
      '16+ AI chat platforms & any long webpage',
      'Hover preview, pin open, collapsible tree',
      'Opt-in per site, adaptive themes, JSON backup',
      '100% local — zero tracking or uploads',
    ],
    screenshotTitle: 'Turn long pages & AI chats into a live outline',
    screenshotSubtitle: 'Edge Dock tracks your reading position — hover to preview, pin it open, or click to jump.',
    strip: 'Web TOC Assistant — live outlines for webpages & AI chats',
  },
  zh: {
    name: '网页目录助手',
    tagline: '长网页与 AI 对话的实时浮动目录',
    bullets: [
      '支持 16+ AI 对话平台与任意长网页',
      '悬停预览、一键固定、层级折叠',
      '按站点开启、自适应主题、JSON 备份',
      '纯本地运行，零追踪零上传',
    ],
    screenshotTitle: '把长网页与 AI 对话变成实时目录',
    screenshotSubtitle: 'Edge Dock 实时追踪阅读位置，支持悬停预览、一键固定与点击跳转。',
    strip: '网页目录助手 — 长网页与 AI 对话的实时浮动目录',
  },
};

// ── Helpers ───────────────────────────────────────────────────────────────
async function ensureDirs() {
  for (const d of [ICON_SVG_DIR, ICON_PNG_DIR, path.join(PUBLIC_ICON_DIR, 'svg'), path.join(PUBLIC_ICON_DIR, 'png'), BRAND_DIR])
    await mkdir(d, { recursive: true });
}

// Windows file watchers / antivirus can briefly lock a freshly touched file.
async function writeWithRetry(file, data, encoding) {
  for (let attempt = 1; ; attempt++) {
    try {
      await writeFile(file, data, encoding);
      return;
    } catch (err) {
      if (attempt >= 6) throw err;
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
}

async function writeText(rel, content) {
  const t = path.join(ROOT, rel);
  await mkdir(path.dirname(t), { recursive: true });
  await writeWithRetry(t, content.trimStart() + '\n', 'utf8');
}

async function renderPng(svg, rel, width, locale = 'en') {
  const t = path.join(ROOT, rel);
  await mkdir(path.dirname(t), { recursive: true });
  const renderer = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: resvgFontOptions(locale),
  });
  await writeWithRetry(t, renderer.render().asPng());
}

async function syncRuntimeIconsToPublic() {
  await cp(ICON_SVG_DIR, path.join(PUBLIC_ICON_DIR, 'svg'), { recursive: true, force: true });
  await cp(ICON_PNG_DIR, path.join(PUBLIC_ICON_DIR, 'png'), { recursive: true, force: true });
}

// ── Runtime / master icon SVGs ────────────────────────────────────────────
function documentOutlineSvg(state = 'enabled') {
  const enabled = state === 'enabled';
  const color = enabled ? ICON.enabledMark : ICON.outlineGray;
  const pageFill = enabled ? ICON.white : 'transparent';
  const foldFill = enabled ? ICON.fold : 'transparent';
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg width="128" height="128" viewBox="0 0 128 128" fill="none" xmlns="http://www.w3.org/2000/svg">
  <title>Web TOC Assistant ${enabled ? 'enabled' : 'disabled'} icon</title>
  <g id="document-outline-icon">
    <path d="M33 14H78L105 41V108C105 113.523 100.523 118 95 118H33C27.477 118 23 113.523 23 108V24C23 18.477 27.477 14 33 14Z" fill="${pageFill}"/>
    <path d="M78 14V36C78 41.523 82.477 46 88 46H105L78 14Z" fill="${foldFill}"/>
    <path d="M33 14H78L105 41V108C105 113.523 100.523 118 95 118H33C27.477 118 23 113.523 23 108V24C23 18.477 27.477 14 33 14Z" stroke="${color}" stroke-width="4" stroke-linejoin="round"/>
    <path d="M78 14V36C78 41.523 82.477 46 88 46H105" stroke="${color}" stroke-width="4" stroke-linejoin="round"/>
    <rect x="38" y="44" width="9" height="9" rx="2" fill="${color}"/>
    <rect x="38" y="65" width="9" height="9" rx="2" fill="${color}"/>
    <rect x="38" y="86" width="9" height="9" rx="2" fill="${color}"/>
    <path d="M58 48.5H88" stroke="${color}" stroke-width="7" stroke-linecap="round"/>
    <path d="M58 69.5H82" stroke="${color}" stroke-width="7" stroke-linecap="round"/>
    <path d="M58 90.5H88" stroke="${color}" stroke-width="7" stroke-linecap="round"/>
  </g>
</svg>`;
}

function standaloneMarkSvg(state) {
  return documentOutlineSvg(state).replace('<svg width="128" height="128"', '<svg width="512" height="512"');
}

/** Indigo-inked mark for use on white tiles in promo art. */
function indigoMark(x, y, size) {
  return brandMark(x, y, size, C.indigo600);
}

/** Decorative faint outline bars used on saturated backgrounds. */
function whiteTocLines(x, y, s) {
  const ln = (dy, w, indent, active) =>
    `<rect x="${x + indent * s}" y="${y + dy * s}" width="${w * s}" height="${(active ? 5 : 4) * s}" rx="${2.5 * s}" fill="white" opacity="${active ? 0.9 : 0.2}"/>`;
  return [ln(0, 36, 0, false), ln(10, 28, 7, false), ln(20, 40, 0, true), ln(30, 22, 11, false), ln(40, 32, 4, false), ln(50, 24, 9, false), ln(60, 30, 0, false), ln(70, 20, 7, false)].join('\n    ');
}

/** Soft glow shapes to give the saturated background depth. */
function glow(W, H) {
  return `<circle cx="${W * 0.88}" cy="${-H * 0.05}" r="${H * 0.62}" fill="${C.indigo400}" opacity="0.28"/>
  <circle cx="${-W * 0.04}" cy="${H * 1.02}" r="${H * 0.55}" fill="${C.violet600}" opacity="0.25"/>`;
}

// ── Small promo (440×280) ─────────────────────────────────────────────────
function smallPromoSvg(locale) {
  const copy = COPY[locale];
  const ff = fontStack(locale);
  const W = 440, H = 280;
  const tile = 96, tx = (W - tile) / 2, ty = 34;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none" xmlns="http://www.w3.org/2000/svg">
  ${commonDefs()}
  <rect width="${W}" height="${H}" fill="url(#bg-saturated)"/>
  ${glow(W, H)}
  <g opacity="0.08">
    ${whiteTocLines(18, 14, 0.8)}
    ${whiteTocLines(318, 26, 0.65)}
    ${whiteTocLines(40, 190, 0.55)}
    ${whiteTocLines(336, 206, 0.7)}
  </g>
  <rect x="${tx}" y="${ty}" width="${tile}" height="${tile}" rx="26" fill="${C.white}" filter="url(#icon-shadow)"/>
  ${indigoMark(tx + 14, ty + 14, 68)}
  <text x="${W / 2}" y="${ty + tile + 42}" text-anchor="middle" font-family="${ff}" font-size="29" font-weight="700" fill="${C.white}">${esc(copy.name)}</text>
  <text x="${W / 2}" y="${ty + tile + 70}" text-anchor="middle" font-family="${ff}" font-size="14.5" font-weight="400" fill="${C.white}" opacity="0.86">${esc(copy.tagline)}</text>
</svg>`;
}

// ── Marquee (1400×560) ────────────────────────────────────────────────────
function marqueeSvg(locale) {
  const copy = COPY[locale];
  const ff = fontStack(locale);
  const W = 1400, H = 560;
  const cardX = 560, cardY = 38, cardW = 800, cardH = 484;
  const chromeH = 44;
  const dockW = 236;
  const dockX = cardX + cardW - dockW - 20, dockY = cardY + chromeH + 16;
  const dockH = cardH - chromeH - 34;
  const pageX = cardX + 36;
  const pageW = dockX - pageX - 34;

  const bullets = copy.bullets.map((b, i) => {
    const by = 346 + i * 40;
    return `<circle cx="66" cy="${by - 5}" r="11" fill="${C.white}" opacity="0.16"/>
  <path d="M61 ${by - 5.2} L64.8 ${by - 1.4} L71.4 ${by - 8.6}" fill="none" stroke="${C.white}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="90" y="${by}" font-family="${ff}" font-size="16.5" font-weight="400" fill="${C.white}" opacity="0.94">${esc(b)}</text>`;
  }).join('\n  ');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none" xmlns="http://www.w3.org/2000/svg">
  ${commonDefs()}
  <rect width="${W}" height="${H}" fill="url(#bg-saturated)"/>
  ${glow(W, H)}

  <rect x="54" y="96" width="100" height="100" rx="28" fill="${C.white}" filter="url(#icon-shadow)"/>
  ${indigoMark(68, 110, 72)}
  <text x="54" y="262" font-family="${ff}" font-size="${locale === 'zh' ? 46 : 42}" font-weight="700" fill="${C.white}">${esc(copy.name)}</text>
  <text x="54" y="302" font-family="${ff}" font-size="19" font-weight="400" fill="${C.white}" opacity="0.82">${esc(copy.tagline)}</text>
  ${bullets}

  <rect x="${cardX}" y="${cardY}" width="${cardW}" height="${cardH}" rx="16" fill="${C.white}" filter="url(#shadow-lg)"/>
  ${browserChrome(cardX, cardY, cardW, chromeH, { url: MOCK[locale].url, locale, urlFs: 12, radius: 16 })}
  ${mockPage(pageX, cardY + chromeH + 34, pageW, cardH - chromeH - 60, locale, { titleFs: 26, headFs: 16.5, subFs: 13, barH: 8, sectionGap: 30, withSub: true, maxSections: 4 })}
  ${dockPanel(dockX, dockY, dockW, dockH, locale, { toolbarH: 42, rowH: 36, fs: 13.5 })}
</svg>`;
}

// ── Screenshot cover (1280×800) ───────────────────────────────────────────
function screenshotCoverSvg(locale) {
  const copy = COPY[locale];
  const ff = fontStack(locale);
  const W = 1280, H = 800, P = 22;
  const chromeH = 46;
  const dockW = 276;
  const dockX = W - P - dockW - 26, dockY = P + chromeH + 20;
  const dockH = H - dockY - P - 54;
  const pageX = P + 52;
  const pageW = dockX - pageX - 52;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none" xmlns="http://www.w3.org/2000/svg">
  ${commonDefs()}
  <rect width="${W}" height="${H}" fill="url(#bg-light)"/>
  <rect x="${P}" y="${P}" width="${W - P * 2}" height="${H - P * 2}" rx="18" fill="${C.white}" filter="url(#shadow-lg)"/>
  ${browserChrome(P, P, W - P * 2, chromeH, { url: MOCK[locale].url, locale, tint: C.indigo50, radius: 18, urlFs: 12 })}
  ${mockPage(pageX, P + chromeH + 40, pageW, H - P * 2 - chromeH - 120, locale, { titleText: copy.screenshotTitle, titleFs: 36, subtitle: copy.screenshotSubtitle, subtitleFs: 16, headFs: 20, subFs: 15, barH: 9, sectionGap: 38, withSub: true, maxSections: 4 })}
  ${dockPanel(dockX, dockY, dockW, dockH, locale, { toolbarH: 48, rowH: 50, fs: 16 })}

  <rect x="${P + 26}" y="${H - P - 52}" width="34" height="34" rx="9" fill="${C.indigo50}"/>
  ${indigoMark(P + 31, H - P - 47, 24)}
  <text x="${P + 72}" y="${H - P - 29}" font-family="${ff}" font-size="14" font-weight="400" fill="${C.gray500}">${esc(copy.strip)}</text>
</svg>`;
}

// ── Main ──────────────────────────────────────────────────────────────────
async function generate() {
  await ensureDirs();

  const enabledSvg = documentOutlineSvg('enabled');
  const disabledSvg = documentOutlineSvg('disabled');
  await writeText('icons/svg/toc-enabled.svg', enabledSvg);
  await writeText('icons/svg/toc-disabled.svg', disabledSvg);
  for (const size of ICON_SIZES) {
    await renderPng(enabledSvg, `icons/png/toc-enabled-${size}.png`, size);
    await renderPng(disabledSvg, `icons/png/toc-disabled-${size}.png`, size);
  }
  await syncRuntimeIconsToPublic();

  await writeText('branding/assets/web-toc-assistant-mark-enabled.svg', standaloneMarkSvg('enabled'));
  await writeText('branding/assets/web-toc-assistant-mark-disabled.svg', standaloneMarkSvg('disabled'));

  console.log('Generating small promo tiles (440×280)...');
  await renderPng(smallPromoSvg('en'), 'branding/assets/chrome-web-store-small-promo-en.png', 440, 'en');
  await renderPng(smallPromoSvg('zh'), 'branding/assets/chrome-web-store-small-promo-zh-CN.png', 440, 'zh');

  console.log('Generating marquee tiles (1400×560)...');
  await renderPng(marqueeSvg('en'), 'branding/assets/chrome-web-store-marquee-en.png', 1400, 'en');
  await renderPng(marqueeSvg('zh'), 'branding/assets/chrome-web-store-marquee-zh-CN.png', 1400, 'zh');

  console.log('Generating screenshot covers (1280×800)...');
  await renderPng(screenshotCoverSvg('en'), 'branding/assets/store-screenshot-cover-en.png', 1280, 'en');
  await renderPng(screenshotCoverSvg('zh'), 'branding/assets/store-screenshot-cover-zh-CN.png', 1280, 'zh');

  console.log('All brand assets generated.');
}

generate().catch((err) => { console.error(err); process.exit(1); });
