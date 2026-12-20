#!/usr/bin/env node

import { Resvg } from '@resvg/resvg-js';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  C, esc, fontStack, resvgFontOptions, measureText, wrappedText, commonDefs,
  brandMark, dockPanel, mockPage, browserChrome, MOCK,
} from './brand-common.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BRAND_DIR = path.join(ROOT, 'branding', 'assets');

// ---------------------------------------------------------------------------
// Locale copy (v2.x) — kept short so large type never wraps past two/three lines
// ---------------------------------------------------------------------------
const COPY = {
  en: {
    title: 'Web TOC Assistant',
    version: '2.0',
    subtitle: 'A live, floating outline for long webpages and any AI chat',
    badges: [
      { text: 'Live Preview', color: C.indigo600 },
      { text: 'Pin & Collapse', color: C.violet600 },
      { text: 'Any AI Chat', color: C.indigo500 },
      { text: '100% Local', color: C.emerald600 },
    ],
    features: [
      { title: 'Auto H1–H6 Outline', desc: 'Collapsible heading tree with smart main-content detection.', color: C.indigo600, icon: 'doc' },
      { title: 'Works on Any AI Chat', desc: 'Pick one prompt in ChatGPT, Claude, Gemini or any chat.', color: C.violet600, icon: 'chat' },
      { title: 'Edge Dock & Toolbar', desc: 'Hover to preview, pin open, hide the list, resize width.', color: C.indigo500, icon: 'layers' },
      { title: 'Opt-In Per Site', desc: 'Off by default. One click turns it on for the current site.', color: C.emerald600, icon: 'check' },
    ],
    rightFeatures: [
      { title: '1-Click Visual Picker', desc: 'Click any prompt or heading, step hierarchy with ↑↓, preview live, and merge H1–H6 sub-headings.', color: C.rose600, icon: 'pick' },
      { title: 'Area Scoping & Themes', desc: 'Scope out sidebars with 1-click area picking; pick System, Light, Dark, or Match page theme.', color: C.amber500, icon: 'theme' },
      { title: 'Options & JSON Backup', desc: 'Manage enabled sites, saved rules, default side & pin state, plus local JSON export / import.', color: C.emerald600, icon: 'config' },
    ],
    useCases: {
      title: 'Great For',
      items: [
        { label: 'AI Conversations', desc: 'ChatGPT, Claude, any chat' },
        { label: 'Technical Docs', desc: 'API references, guides' },
        { label: 'Long-form Reading', desc: 'Articles, blogs, news' },
        { label: 'Study & Research', desc: 'Papers, wikis, tutorials' },
      ],
    },
    howItWorks: {
      title: 'How It Works',
      steps: [
        'Open any webpage or AI chat',
        'Click the toolbar icon to enable it',
        'Hover the edge rail — or pick prompts',
        'Click to jump, or pin it open',
      ],
    },
    privacy: {
      title: 'Private by Design',
      items: [
        '100% local — nothing leaves your browser',
        'No tracking, telemetry or uploads',
        'Closed Shadow DOM, zero style clashes',
        'Chrome & Edge (MV3)',
      ],
    },
    footer: {
      title: 'Lightweight · Private · Local-first',
      desc: 'No accounts. No tracking. Just clean navigation for the way you read.',
    },
  },
  zh: {
    title: '网页目录助手',
    version: '2.0',
    subtitle: '为长网页与任意 AI 对话生成实时浮动目录',
    badges: [
      { text: '实时预览', color: C.indigo600 },
      { text: '固定与折叠', color: C.violet600 },
      { text: '任意 AI 对话', color: C.indigo500 },
      { text: '完全本地', color: C.emerald600 },
    ],
    features: [
      { title: '自动 H1–H6 目录', desc: '默认识别正文标题，过滤侧栏噪音，层级可折叠。', color: C.indigo600, icon: 'doc' },
      { title: '适配任意 AI 对话', desc: '点选一条提问即可自动匹配同类，支持仅看自选。', color: C.violet600, icon: 'chat' },
      { title: '贴边预览与快捷栏', desc: '悬停预览、一键固定、隐藏列表、自由调宽。', color: C.indigo500, icon: 'layers' },
      { title: '按站点手动开启', desc: '默认不打扰任何页面，点击图标即可按站开启。', color: C.emerald600, icon: 'check' },
    ],
    rightFeatures: [
      { title: '一键可视化拾取', desc: '无需站点适配表，点击元素合成 CSS 规则，↑↓ 微调层级并自动融合 H1–H6 子标题。', color: C.rose600, icon: 'pick' },
      { title: '区域框选与自适应主题', desc: '可选框选对话/正文容器彻底隔离侧边栏；支持跟随系统、浅色、深色与自适应网页明暗。', color: C.amber500, icon: 'theme' },
      { title: '全局选项与本地备份', desc: '集中管理启用站点、规则与默认偏好，支持本地 JSON 导出与导入恢复。', color: C.emerald600, icon: 'config' },
    ],
    useCases: {
      title: '适用场景',
      items: [
        { label: 'AI 长对话', desc: '任意对话窗口一键拾取' },
        { label: '技术文档', desc: 'API 文档、开发指南' },
        { label: '长文阅读', desc: '文章、博客、专题' },
        { label: '学习研究', desc: '论文、百科、教程' },
      ],
    },
    howItWorks: {
      title: '使用步骤',
      steps: [
        '打开任意网页或 AI 对话',
        '点击工具栏图标为该站点开启',
        '悬停边栏预览，或一键拾取提问',
        '点击跳转章节，或固定常驻展开',
      ],
    },
    privacy: {
      title: '隐私与安全',
      items: [
        '所有处理均在浏览器本地完成',
        '不收集、不上传、不追踪',
        'closed Shadow DOM 隔离，不污染页面',
        '支持 Chrome 与 Edge (MV3)',
      ],
    },
    footer: {
      title: '轻量 · 隐私 · 纯本地',
      desc: '无需账号，无数据追踪，只为更顺手的阅读导航。',
    },
  },
};

// ---------------------------------------------------------------------------
// Small feature icons
// ---------------------------------------------------------------------------
function icon(name, x, y, s, color) {
  const g = (inner) => `<g transform="translate(${x} ${y}) scale(${s})">${inner}</g>`;
  const map = {
    doc: () => g(`<rect x="2" y="1" width="12" height="15" rx="2.2" fill="${color}" opacity="0.16"/><rect x="2" y="1" width="12" height="15" rx="2.2" stroke="${color}" stroke-width="1.4" fill="none"/><line x1="5" y1="5.5" x2="11" y2="5.5" stroke="${color}" stroke-width="1.4" stroke-linecap="round"/><line x1="5" y1="8.8" x2="9.5" y2="8.8" stroke="${color}" stroke-width="1.4" stroke-linecap="round"/><line x1="5" y1="12" x2="10.5" y2="12" stroke="${color}" stroke-width="1.4" stroke-linecap="round"/>`),
    chat: () => g(`<rect x="1" y="2" width="14" height="10.5" rx="3.2" fill="${color}" opacity="0.16" stroke="${color}" stroke-width="1.4"/><line x1="4.4" y1="6" x2="11.6" y2="6" stroke="${color}" stroke-width="1.4" stroke-linecap="round"/><line x1="4.4" y1="9" x2="9" y2="9" stroke="${color}" stroke-width="1.4" stroke-linecap="round"/><path d="M5 12.4 L3.4 15.6 L8.2 12.4" fill="${color}" opacity="0.4"/>`),
    layers: () => g(`<path d="M8 1.8 L14.8 5.6 L8 9.4 L1.2 5.6 Z" fill="${color}" opacity="0.2" stroke="${color}" stroke-width="1.3" stroke-linejoin="round"/><path d="M1.2 9 L8 12.8 L14.8 9" stroke="${color}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`),
    check: () => g(`<circle cx="8" cy="8" r="6.8" fill="${color}" opacity="0.16" stroke="${color}" stroke-width="1.4"/><path d="M4.8 8.3 L7.1 10.6 L11.4 5.9" stroke="${color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`),
    pick: () => g(`<circle cx="8" cy="8" r="6.4" fill="${color}" opacity="0.12" stroke="${color}" stroke-width="1.4"/><circle cx="8" cy="8" r="2.4" fill="${color}"/><line x1="8" y1="0.6" x2="8" y2="3.6" stroke="${color}" stroke-width="1.4" stroke-linecap="round"/><line x1="8" y1="12.4" x2="8" y2="15.4" stroke="${color}" stroke-width="1.4" stroke-linecap="round"/><line x1="0.6" y1="8" x2="3.6" y2="8" stroke="${color}" stroke-width="1.4" stroke-linecap="round"/><line x1="12.4" y1="8" x2="15.4" y2="8" stroke="${color}" stroke-width="1.4" stroke-linecap="round"/>`),
    theme: () => g(`<circle cx="8" cy="8" r="6.4" fill="none" stroke="${color}" stroke-width="1.5"/><path d="M8 1.6 A6.4 6.4 0 0 1 8 14.4 Z" fill="${color}"/>`),
    config: () => g(`<line x1="1.5" y1="4.5" x2="14.5" y2="4.5" stroke="${color}" stroke-width="1.5" stroke-linecap="round" opacity="0.5"/><circle cx="5.5" cy="4.5" r="2.4" fill="${C.white}" stroke="${color}" stroke-width="1.5"/><line x1="1.5" y1="11.5" x2="14.5" y2="11.5" stroke="${color}" stroke-width="1.5" stroke-linecap="round" opacity="0.5"/><circle cx="10.5" cy="11.5" r="2.4" fill="${C.white}" stroke="${color}" stroke-width="1.5"/>`),
  };
  return (map[name] || map.doc)();
}

function card(x, y, w, h, { rx = 14, fill = C.white, stroke = C.gray200 } = {}) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="1" filter="url(#shadow)"/>`;
}

function iconTile(x, y, size, color, name, iconScale) {
  const s = iconScale ?? size / 24;
  const off = (size - 16 * s) / 2;
  return `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${Math.round(size * 0.28)}" fill="${color}" opacity="0.12"/>${icon(name, x + off, y + off, s, color)}`;
}

// ---------------------------------------------------------------------------
// Layout (1280×800)
// ---------------------------------------------------------------------------
const M = 24;
const W = 1280, H = 800;
const UW = W - 2 * M;

const MID_Y = 116, MID_H = 394;                       // 116 … 510
const LEFT_W = 304, CENTER_W = 552, RIGHT_W = UW - LEFT_W - CENTER_W - 24;
const CENTER_X = M + LEFT_W + 12;
const RIGHT_X = CENTER_X + CENTER_W + 12;
const LEFT_GAP = 10, LEFT_H = (MID_H - 3 * LEFT_GAP) / 4;
const RIGHT_GAP = 12, RIGHT_H = (MID_H - 2 * RIGHT_GAP) / 3;
const BOT_Y = 524, BOT_H = 198;                       // 524 … 722
const FOOT_Y = 734, FOOT_H = 44;                      // 734 … 778
const BOT_GAP = 12, BOT_W = Math.floor((UW - 2 * BOT_GAP) / 3);

function header(copy, ff) {
  let s = '';
  s += `<rect x="${M}" y="20" width="72" height="72" rx="18" fill="${C.white}" stroke="${C.gray200}" stroke-width="1" filter="url(#shadow)"/>`;
  s += brandMark(M + 10, 30, 52);
  const tx = M + 92;
  s += `<text x="${tx}" y="58" font-family="${ff}" font-size="34" font-weight="700" fill="${C.gray900}">${esc(copy.title)}</text>`;
  const tw = measureText(copy.title, 34, true);
  const px = tx + tw + 14;
  s += `<rect x="${px}" y="35" width="46" height="26" rx="13" fill="${C.indigo50}" stroke="${C.indigo200}" stroke-width="1"/>`;
  s += `<text x="${px + 23}" y="52.5" text-anchor="middle" font-family="${ff}" font-size="13" font-weight="700" fill="${C.indigo600}">${esc(copy.version)}</text>`;
  s += `<text x="${tx}" y="84" font-family="${ff}" font-size="16" font-weight="400" fill="${C.gray600}">${esc(copy.subtitle)}</text>`;

  // badges, right aligned
  const bh = 30, gap = 10;
  const widths = copy.badges.map((b) => Math.round(measureText(b.text, 13.5, true) + 30));
  let bx = W - M - widths.reduce((a, b) => a + b, 0) - gap * (widths.length - 1);
  copy.badges.forEach((b, i) => {
    s += `<rect x="${bx}" y="44" width="${widths[i]}" height="${bh}" rx="15" fill="${b.color}"/>`;
    s += `<text x="${bx + widths[i] / 2}" y="${44 + bh / 2 + 4.8}" text-anchor="middle" font-family="${ff}" font-size="13.5" font-weight="700" fill="${C.white}">${esc(b.text)}</text>`;
    bx += widths[i] + gap;
  });
  return s;
}

function leftCards(copy, ff) {
  let s = '';
  copy.features.forEach((f, i) => {
    const y = MID_Y + i * (LEFT_H + LEFT_GAP);
    s += card(M, y, LEFT_W, LEFT_H);
    s += `<rect x="${M}" y="${y + 14}" width="4" height="${LEFT_H - 28}" rx="2" fill="${f.color}"/>`;
    s += iconTile(M + 18, y + 18, 42, f.color, f.icon, 1.5);
    s += `<text x="${M + 74}" y="${y + 33}" font-family="${ff}" font-size="16" font-weight="700" fill="${C.gray900}">${esc(f.title)}</text>`;
    s += wrappedText({ x: M + 74, y: y + 54, text: f.desc, maxWidth: LEFT_W - 74 - 16, fs: 12.5, fill: C.gray500, family: ff, lh: 18, maxLines: 2 });
  });
  return s;
}

function center(copy, locale, ff) {
  const bx = CENTER_X, by = MID_Y, bw = CENTER_W, bh = MID_H;
  let s = `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="14" fill="${C.white}" stroke="${C.gray200}" stroke-width="1" filter="url(#shadow)"/>`;
  s += browserChrome(bx, by, bw, 40, { url: MOCK[locale].url, locale, urlFs: 11 });
  const dockW = 196, dockH = bh - 40 - 28;
  const dockX = bx + bw - dockW - 18, dockY = by + 40 + 14;
  s += mockPage(bx + 30, by + 40 + 26, dockX - bx - 30 - 26, bh - 40 - 40, locale, { titleFs: 21, headFs: 14.5, barH: 7, sectionGap: 26, maxSections: 4 });
  s += dockPanel(dockX, dockY, dockW, dockH, locale, { toolbarH: 38, rowH: 30, fs: 12.5 });
  return s;
}

function rightCards(copy, ff) {
  let s = '';
  copy.rightFeatures.forEach((f, i) => {
    const y = MID_Y + i * (RIGHT_H + RIGHT_GAP);
    s += card(RIGHT_X, y, RIGHT_W, RIGHT_H);
    s += `<rect x="${RIGHT_X + 16}" y="${y}" width="${RIGHT_W - 32}" height="3.5" rx="1.75" fill="${f.color}"/>`;
    s += iconTile(RIGHT_X + 18, y + 20, 42, f.color, f.icon, 1.5);
    s += `<text x="${RIGHT_X + 74}" y="${y + 38}" font-family="${ff}" font-size="16" font-weight="700" fill="${C.gray900}">${esc(f.title)}</text>`;
    s += wrappedText({ x: RIGHT_X + 74, y: y + 59, text: f.desc, maxWidth: RIGHT_W - 74 - 16, fs: 12.5, fill: C.gray500, family: ff, lh: 18, maxLines: 3 });
  });
  return s;
}

function sectionTitle(sx, sy, color, text, ff) {
  return `<rect x="${sx + 20}" y="${sy + 18}" width="4" height="18" rx="2" fill="${color}"/>
  <text x="${sx + 34}" y="${sy + 33}" font-family="${ff}" font-size="16" font-weight="700" fill="${C.gray900}">${esc(text)}</text>`;
}

function useCases(copy, ff) {
  const sx = M, sy = BOT_Y;
  let s = card(sx, sy, BOT_W, BOT_H) + sectionTitle(sx, sy, C.indigo600, copy.useCases.title, ff);
  const colors = [C.violet600, C.amber500, C.indigo600, C.emerald600];
  const icons = ['chat', 'config', 'doc', 'layers'];
  const colW = Math.floor((BOT_W - 40) / 2);
  copy.useCases.items.forEach((it, i) => {
    const col = i % 2, row = Math.floor(i / 2);
    const ix = sx + 20 + col * colW, iy = sy + 62 + row * 62;
    s += iconTile(ix, iy, 36, colors[i], icons[i], 1.25);
    s += `<text x="${ix + 48}" y="${iy + 15}" font-family="${ff}" font-size="13.5" font-weight="700" fill="${C.gray900}">${esc(it.label)}</text>`;
    s += wrappedText({ x: ix + 48, y: iy + 33, text: it.desc, maxWidth: colW - 56, fs: 11.5, fill: C.gray500, family: ff, lh: 16, maxLines: 2 });
  });
  return s;
}

function howItWorks(copy, ff) {
  const sx = M + BOT_W + BOT_GAP, sy = BOT_Y;
  let s = card(sx, sy, BOT_W, BOT_H) + sectionTitle(sx, sy, C.violet600, copy.howItWorks.title, ff);
  const colors = [C.indigo600, C.violet600, C.indigo500, C.emerald600];
  copy.howItWorks.steps.forEach((t, i) => {
    const cy = sy + 64 + i * 36;
    if (i < 3) s += `<line x1="${sx + 33}" y1="${cy + 13}" x2="${sx + 33}" y2="${cy + 23}" stroke="${C.gray300}" stroke-width="1.6" stroke-dasharray="3 3"/>`;
    s += `<circle cx="${sx + 33}" cy="${cy}" r="12" fill="${colors[i]}"/>`;
    s += `<text x="${sx + 33}" y="${cy + 5}" text-anchor="middle" font-family="${ff}" font-size="13" font-weight="700" fill="${C.white}">${i + 1}</text>`;
    s += `<text x="${sx + 56}" y="${cy + 5}" font-family="${ff}" font-size="13.5" font-weight="400" fill="${C.gray800}">${esc(t)}</text>`;
  });
  return s;
}

function privacy(copy, ff) {
  const sx = M + 2 * (BOT_W + BOT_GAP), sy = BOT_Y, sw = UW - 2 * (BOT_W + BOT_GAP);
  let s = card(sx, sy, sw, BOT_H) + sectionTitle(sx, sy, C.emerald600, copy.privacy.title, ff);
  const shx = sx + sw - 44, shy = sy + 16;
  s += `<path d="M${shx + 11} ${shy} L${shx + 22} ${shy + 5} L${shx + 22} ${shy + 15} Q${shx + 22} ${shy + 23} ${shx + 11} ${shy + 27} Q${shx} ${shy + 23} ${shx} ${shy + 15} L${shx} ${shy + 5} Z" fill="${C.emerald50}" stroke="${C.emerald500}" stroke-width="1.4"/>`;
  s += `<path d="M${shx + 6.5} ${shy + 13.5} L${shx + 10} ${shy + 17} L${shx + 16} ${shy + 10}" fill="none" stroke="${C.emerald600}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`;
  copy.privacy.items.forEach((t, i) => {
    const cy = sy + 64 + i * 36;
    s += `<circle cx="${sx + 32}" cy="${cy}" r="10" fill="${C.emerald500}"/>`;
    s += `<path d="M${sx + 27.5} ${cy + 0.2} L${sx + 30.8} ${cy + 3.4} L${sx + 36.4} ${cy - 3}" fill="none" stroke="${C.white}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
    s += `<text x="${sx + 54}" y="${cy + 5}" font-family="${ff}" font-size="13.5" font-weight="400" fill="${C.gray800}">${esc(t)}</text>`;
  });
  return s;
}

function footer(copy, ff) {
  const cy = FOOT_Y + FOOT_H / 2;
  let s = `<rect x="${M}" y="${FOOT_Y}" width="${UW}" height="${FOOT_H}" rx="14" fill="url(#tile-grad)"/>`;
  s += `<circle cx="${M + 30}" cy="${cy}" r="15" fill="${C.white}" opacity="0.18"/>`;
  s += `<path d="M${M + 30} ${cy - 8} L${M + 37} ${cy - 4.6} L${M + 37} ${cy + 1.6} Q${M + 37} ${cy + 6.8} ${M + 30} ${cy + 9} Q${M + 23} ${cy + 6.8} ${M + 23} ${cy + 1.6} L${M + 23} ${cy - 4.6} Z" fill="none" stroke="${C.white}" stroke-width="1.7" stroke-linejoin="round"/>`;
  s += `<text x="${M + 58}" y="${cy + 5.2}" font-family="${ff}" font-size="15" font-weight="700" fill="${C.white}">${esc(copy.footer.title)}</text>`;
  const tw = measureText(copy.footer.title, 15, true);
  s += `<text x="${M + 58 + tw + 24}" y="${cy + 4.6}" font-family="${ff}" font-size="13" font-weight="400" fill="${C.white}" opacity="0.88">${esc(copy.footer.desc)}</text>`;
  return s;
}

function introSvg(locale) {
  const copy = COPY[locale];
  const ff = fontStack(locale);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none" xmlns="http://www.w3.org/2000/svg">
  ${commonDefs()}
  <rect width="${W}" height="${H}" fill="url(#bg-light)"/>
  ${header(copy, ff)}
  ${leftCards(copy, ff)}
  ${center(copy, locale, ff)}
  ${rightCards(copy, ff)}
  ${useCases(copy, ff)}
  ${howItWorks(copy, ff)}
  ${privacy(copy, ff)}
  ${footer(copy, ff)}
</svg>`;
}

// ---------------------------------------------------------------------------
// Render at exact 1280×800 (Chrome Web Store + brand-assets test requirement)
// ---------------------------------------------------------------------------
async function renderPng(svg, relativePath, locale) {
  const target = path.join(ROOT, relativePath);
  await mkdir(path.dirname(target), { recursive: true });
  const renderer = new Resvg(svg, {
    fitTo: { mode: 'width', value: W },
    font: resvgFontOptions(locale),
  });
  const png = renderer.render().asPng();
  for (let attempt = 1; ; attempt++) {
    try {
      await writeFile(target, png);
      return;
    } catch (err) {
      if (attempt >= 6) throw err;
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
}

async function generate() {
  await mkdir(BRAND_DIR, { recursive: true });
  console.log('Generating store-extension-intro-en.png (1280×800) ...');
  await renderPng(introSvg('en'), 'branding/assets/store-extension-intro-en.png', 'en');
  console.log('Generating store-extension-intro-zh-CN.png (1280×800) ...');
  await renderPng(introSvg('zh'), 'branding/assets/store-extension-intro-zh-CN.png', 'zh');
  console.log('Done.');
}

generate().catch((err) => { console.error(err); process.exit(1); });
