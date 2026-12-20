/**
 * Shared design tokens, typography and mock-UI renderers for all brand / store
 * promotional images (intro cover, screenshot cover, marquee, small promo).
 *
 * Typography notes (resvg does per-family font resolution, not per-glyph):
 * - Chinese images use "Microsoft YaHei" (Regular 400 / Bold 700, full Latin glyph set)
 *   so every glyph — CJK and Latin — comes from one consistent family. Listing
 *   "Segoe UI" first makes resvg fall back to an arbitrary thin CJK font.
 * - English images use "Segoe UI" (Regular / Semibold / Bold).
 * - Only weights 400 and 700 exist for YaHei; use 700 for emphasis.
 */

export const C = {
  indigo900: '#312E81', indigo800: '#3730A3', indigo700: '#4338CA', indigo600: '#4F46E5',
  indigo500: '#6366F1', indigo400: '#818CF8', indigo300: '#A5B4FC', indigo200: '#C7D2FE',
  indigo100: '#E0E7FF', indigo50: '#EEF2FF',
  violet600: '#7C3AED', emerald500: '#10B981', emerald600: '#059669', emerald50: '#ECFDF5',
  amber500: '#F59E0B', amber50: '#FFFBEB', rose500: '#F43F5E', rose600: '#E11D48', rose50: '#FFF1F2',
  gray900: '#111827', gray800: '#1F2937', gray700: '#374151', gray600: '#4B5563', gray500: '#6B7280',
  gray400: '#9CA3AF', gray300: '#D1D5DB', gray200: '#E5E7EB', gray100: '#F3F4F6', gray50: '#F9FAFB',
  white: '#FFFFFF', iconInk: '#202124',
};

// ── Fonts ──────────────────────────────────────────────────────────────────
export function fontStack(locale) {
  return locale === 'zh'
    ? "'Microsoft YaHei', 'PingFang SC', 'Noto Sans SC', 'Hiragino Sans GB', sans-serif"
    : "'Segoe UI', 'Inter', 'Helvetica Neue', Arial, sans-serif";
}

export function resvgFontOptions(locale) {
  return {
    loadSystemFonts: true,
    defaultFontFamily: locale === 'zh' ? 'Microsoft YaHei' : 'Segoe UI',
  };
}

export function esc(v) {
  return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── Text measurement ───────────────────────────────────────────────────────
const CJK_RE = /[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef\u2000-\u206f]/;

export function measureText(str, fs, bold = false) {
  let w = 0;
  for (const ch of String(str)) {
    if (CJK_RE.test(ch)) w += fs * 1.0;
    else if (ch === ' ') w += fs * 0.3;
    else if (/[A-Z0-9]/.test(ch)) w += fs * 0.64;
    else if (/[ilIjt.,:;'|!]/.test(ch)) w += fs * 0.3;
    else if (/[mwMW]/.test(ch)) w += fs * 0.84;
    else w += fs * 0.55;
  }
  return bold ? w * 1.06 : w;
}

export function wrapToLines(str, maxWidth, fs, bold = false) {
  const lines = [];
  let line = '';
  for (const ch of String(str)) {
    const test = line + ch;
    if (measureText(test, fs, bold) > maxWidth && line.length > 0) {
      // Latin word overflowing: wrap at the last space or after a CJK comma so
      // words such as "Gemini" are never split mid-word.
      let brk = -1;
      if (!CJK_RE.test(ch)) {
        const sp = line.lastIndexOf(' ');
        const cm = Math.max(line.lastIndexOf('、'), line.lastIndexOf('，'));
        brk = Math.max(sp, cm);
      }
      if (brk > 0) {
        const keep = line[brk] === ' ' ? brk : brk + 1;
        lines.push(line.slice(0, keep));
        line = line.slice(brk + 1) + ch;
      } else {
        lines.push(line);
        line = ch;
      }
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Truncate with an ellipsis so the text never overflows its box. */
export function fitText(str, maxWidth, fs, bold = false) {
  if (measureText(str, fs, bold) <= maxWidth) return str;
  let out = '';
  for (const ch of String(str)) {
    if (measureText(out + ch + '…', fs, bold) > maxWidth) break;
    out += ch;
  }
  return out + '…';
}

export function wrappedText({ x, y, text, maxWidth, fs, fill, weight = 400, lh, family, maxLines = 99 }) {
  const lines = wrapToLines(text, maxWidth, fs, weight >= 600).slice(0, maxLines);
  const step = lh ?? Math.round(fs * 1.45);
  return lines.map((l, i) =>
    `<text x="${x}" y="${y + i * step}" font-family="${family}" font-size="${fs}" font-weight="${weight}" fill="${fill}">${esc(l)}</text>`
  ).join('\n  ');
}

// ── Shared <defs> ──────────────────────────────────────────────────────────
export function commonDefs() {
  return `<defs>
    <linearGradient id="bg-saturated" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${C.indigo800}"/>
      <stop offset="0.55" stop-color="${C.indigo600}"/>
      <stop offset="1" stop-color="${C.indigo500}"/>
    </linearGradient>
    <linearGradient id="bg-light" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#F6F7FF"/>
      <stop offset="1" stop-color="#E9EDFC"/>
    </linearGradient>
    <linearGradient id="tile-grad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${C.indigo500}"/>
      <stop offset="1" stop-color="${C.violet600}"/>
    </linearGradient>
    <filter id="shadow" x="-6%" y="-6%" width="112%" height="120%">
      <feDropShadow dx="0" dy="3" stdDeviation="5" flood-color="#1E1B4B" flood-opacity="0.10"/>
    </filter>
    <filter id="shadow-lg" x="-8%" y="-8%" width="116%" height="124%">
      <feDropShadow dx="0" dy="10" stdDeviation="18" flood-color="#0F0B3A" flood-opacity="0.28"/>
    </filter>
    <filter id="icon-shadow" x="-50%" y="-50%" width="200%" height="200%">
      <feDropShadow dx="0" dy="4" stdDeviation="9" flood-color="#0F0B3A" flood-opacity="0.32"/>
    </filter>
  </defs>`;
}

// ── Brand mark ─────────────────────────────────────────────────────────────
export function brandMark(x, y, h, ink = C.iconInk, fillPage = C.white) {
  const s = h / 128;
  return `<g transform="translate(${x} ${y}) scale(${s})">
    <path d="M33 14H78L105 41V108C105 113.523 100.523 118 95 118H33C27.477 118 23 113.523 23 108V24C23 18.477 27.477 14 33 14Z" fill="${fillPage}"/>
    <path d="M78 14V36C78 41.523 82.477 46 88 46H105L78 14Z" fill="${C.gray100}"/>
    <path d="M33 14H78L105 41V108C105 113.523 100.523 118 95 118H33C27.477 118 23 113.523 23 108V24C23 18.477 27.477 14 33 14Z" stroke="${ink}" stroke-width="5" stroke-linejoin="round" fill="none"/>
    <path d="M78 14V36C78 41.523 82.477 46 88 46H105" stroke="${ink}" stroke-width="5" stroke-linejoin="round" fill="none"/>
    <rect x="38" y="44" width="9" height="9" rx="2" fill="${ink}"/>
    <rect x="38" y="65" width="9" height="9" rx="2" fill="${ink}"/>
    <rect x="38" y="86" width="9" height="9" rx="2" fill="${ink}"/>
    <path d="M58 48.5H88" stroke="${ink}" stroke-width="7.5" stroke-linecap="round"/>
    <path d="M58 69.5H82" stroke="${ink}" stroke-width="7.5" stroke-linecap="round"/>
    <path d="M58 90.5H88" stroke="${ink}" stroke-width="7.5" stroke-linecap="round"/>
  </g>`;
}

// ── Mock content (a realistic doc page, shown in every image) ─────────────
export const MOCK = {
  en: {
    url: 'example.com/docs/frontend-performance-guide',
    pageTitle: 'Frontend Performance Guide',
    outline: [
      { t: 'Metrics & Measurement', lv: 0, parent: true },
      { t: 'Core Web Vitals', lv: 1 },
      { t: 'Performance Budget', lv: 1 },
      { t: 'Loading Optimization', lv: 0, parent: true, active: true },
      { t: 'Resource Priority', lv: 1, parent: true },
      { t: 'Preload & Preconnect', lv: 2 },
      { t: 'Rendering & Interaction', lv: 0, parent: true },
      { t: 'Reduce Long Tasks', lv: 1 },
      { t: 'Monitoring & Regression', lv: 0 },
    ],
  },
  zh: {
    url: 'example.com/docs/frontend-performance-guide',
    pageTitle: '前端性能优化指南',
    outline: [
      { t: '性能指标与测量', lv: 0, parent: true },
      { t: '核心体验指标', lv: 1 },
      { t: '建立性能预算', lv: 1 },
      { t: '加载链路优化', lv: 0, parent: true, active: true },
      { t: '资源优先级', lv: 1, parent: true },
      { t: '预加载与预连接', lv: 2 },
      { t: '渲染与交互响应', lv: 0, parent: true },
      { t: '减少主线程阻塞', lv: 1 },
      { t: '持续监控与回归', lv: 0 },
    ],
  },
};

// ── Dock toolbar (single row: pin · hide list · filter · side · pick · site config) ──
export function dockToolbar(x, y, w, h, { radius = 12 } = {}) {
  const bs = 20;
  const pad = 12;
  const gap = (w - pad * 2 - bs * 6) / 5;
  const cy = y + h / 2;
  const bx = (i) => x + pad + i * (bs + gap);
  const g = C.gray500;
  const out = [];
  out.push(`<path d="M${x} ${y + h}V${y + radius}A${radius} ${radius} 0 0 1 ${x + radius} ${y}H${x + w - radius}A${radius} ${radius} 0 0 1 ${x + w} ${y + radius}V${y + h}Z" fill="${C.gray50}"/>`);
  out.push(`<line x1="${x}" y1="${y + h}" x2="${x + w}" y2="${y + h}" stroke="${C.gray200}" stroke-width="1"/>`);
  // pin (active)
  let b = bx(0);
  out.push(`<rect x="${b}" y="${cy - bs / 2}" width="${bs}" height="${bs}" rx="6" fill="${C.indigo100}"/>`);
  out.push(`<circle cx="${b + 10}" cy="${cy - 2.5}" r="3.2" fill="none" stroke="${C.indigo600}" stroke-width="1.5"/>`);
  out.push(`<line x1="${b + 10}" y1="${cy + 0.8}" x2="${b + 10}" y2="${cy + 6}" stroke="${C.indigo600}" stroke-width="1.5" stroke-linecap="round"/>`);
  // hide list
  b = bx(1);
  out.push(`<rect x="${b + 4.5}" y="${cy - 5.5}" width="11" height="11" rx="2.2" fill="none" stroke="${g}" stroke-width="1.4"/>`);
  out.push(`<line x1="${b + 11}" y1="${cy - 5.5}" x2="${b + 11}" y2="${cy + 5.5}" stroke="${g}" stroke-width="1.4"/>`);
  // filter (selected items only)
  b = bx(2);
  out.push(`<path d="M${b + 4.5} ${cy - 5}H${b + 15.5}L${b + 11.5} ${cy + 0.2}V${cy + 5.2}L${b + 8.5} ${cy + 3.8}V${cy + 0.2}Z" fill="none" stroke="${g}" stroke-width="1.4" stroke-linejoin="round"/>`);
  // switch side
  b = bx(3);
  out.push(`<path d="M${b + 4.5} ${cy - 2.8}H${b + 15.5}M${b + 12.7} ${cy - 5.6}L${b + 15.5} ${cy - 2.8}L${b + 12.7} ${cy}" fill="none" stroke="${g}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`);
  out.push(`<path d="M${b + 15.5} ${cy + 2.8}H${b + 4.5}M${b + 7.3} ${cy}L${b + 4.5} ${cy + 2.8}L${b + 7.3} ${cy + 5.6}" fill="none" stroke="${g}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`);
  // pick
  b = bx(4);
  out.push(`<circle cx="${b + 10}" cy="${cy}" r="4.6" fill="none" stroke="${g}" stroke-width="1.4"/>`);
  out.push(`<circle cx="${b + 10}" cy="${cy}" r="1.5" fill="${g}"/>`);
  // site config (sliders)
  b = bx(5);
  out.push(`<line x1="${b + 4.2}" y1="${cy - 3.6}" x2="${b + 15.8}" y2="${cy - 3.6}" stroke="${g}" stroke-width="1.35" stroke-linecap="round"/>`);
  out.push(`<circle cx="${b + 8.2}" cy="${cy - 3.6}" r="1.7" fill="${C.gray50}" stroke="${g}" stroke-width="1.35"/>`);
  out.push(`<line x1="${b + 4.2}" y1="${cy + 0.2}" x2="${b + 15.8}" y2="${cy + 0.2}" stroke="${g}" stroke-width="1.35" stroke-linecap="round"/>`);
  out.push(`<circle cx="${b + 12.6}" cy="${cy + 0.2}" r="1.7" fill="${C.gray50}" stroke="${g}" stroke-width="1.35"/>`);
  out.push(`<line x1="${b + 4.2}" y1="${cy + 4.0}" x2="${b + 15.8}" y2="${cy + 4.0}" stroke="${g}" stroke-width="1.35" stroke-linecap="round"/>`);
  out.push(`<circle cx="${b + 9.4}" cy="${cy + 4.0}" r="1.7" fill="${C.gray50}" stroke="${g}" stroke-width="1.35"/>`);
  return out.join('\n  ');
}

// ── Outline list with real text, collapse chevrons and active highlight ──
export function outlineList(items, x, y, w, { rowH = 30, fs = 12, indent = Math.round(fs * 1.15), locale = 'en', limit = items.length } = {}) {
  const ff = fontStack(locale);
  const out = [];
  items.slice(0, limit).forEach((it, i) => {
    const ry = y + i * rowH;
    const cy = ry + rowH / 2;
    const textX = x + 26 + it.lv * indent;
    const maxW = x + w - 12 - textX;
    if (it.active) {
      out.push(`<rect x="${x + 6}" y="${ry + 2}" width="${w - 12}" height="${rowH - 4}" rx="7" fill="${C.indigo50}"/>`);
      out.push(`<rect x="${x + 6}" y="${ry + 7}" width="3" height="${rowH - 14}" rx="1.5" fill="${C.indigo600}"/>`);
    }
    if (it.parent) {
      const cx = x + 17 + it.lv * indent;
      out.push(`<path d="M${cx - 3.5} ${cy - 1.6}L${cx} ${cy + 2}L${cx + 3.5} ${cy - 1.6}" fill="none" stroke="${it.active ? C.indigo600 : C.gray400}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`);
    }
    const fill = it.active ? C.indigo700 : (it.lv === 0 ? C.gray800 : C.gray500);
    const weight = it.active ? 700 : 400;
    out.push(`<text x="${textX}" y="${cy + fs * 0.36}" font-family="${ff}" font-size="${fs}" font-weight="${weight}" fill="${fill}">${esc(fitText(it.t, maxW, fs, weight >= 600))}</text>`);
  });
  return out.join('\n  ');
}

/** Expanded Edge Dock panel: card + resize handle + toolbar + real-text outline. */
export function dockPanel(x, y, w, h, locale, { toolbarH = 38, rowH = 30, fs = 12, limit } = {}) {
  const items = MOCK[locale].outline;
  return `<g>
  <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${C.white}" stroke="${C.gray200}" stroke-width="1" filter="url(#shadow)"/>
  <rect x="${x - 2}" y="${y + h / 2 - 22}" width="4" height="44" rx="2" fill="${C.indigo400}" opacity="0.55"/>
  ${dockToolbar(x, y, w, toolbarH, { radius: 14 })}
  ${outlineList(items, x, y + toolbarH + 8, w, { rowH, fs, locale, limit })}
  </g>`;
}

/** A realistic documentation page: headline, then sections with real heading text + body lines. */
export function mockPage(x, y, w, h, locale, {
  titleFs = 18, titleText, subtitle, subtitleFs = 12.5, headFs = 14, subFs = 12, barH = 6, sectionGap = 22,
  titleFill = C.gray900, withSub = false, maxSections = 4,
} = {}) {
  const ff = fontStack(locale);
  const items = MOCK[locale].outline;
  const out = [];
  let cy = y + titleFs;
  out.push(`<text x="${x}" y="${cy}" font-family="${ff}" font-size="${titleFs}" font-weight="700" fill="${titleFill}">${esc(titleText ?? MOCK[locale].pageTitle)}</text>`);
  if (subtitle) {
    cy += Math.round(titleFs * 0.28) + subtitleFs + 10;
    out.push(`<text x="${x}" y="${cy}" font-family="${ff}" font-size="${subtitleFs}" font-weight="400" fill="${C.gray500}">${esc(subtitle)}</text>`);
  }
  cy += 18;
  out.push(`<rect x="${x}" y="${cy}" width="${w}" height="1" fill="${C.gray200}"/>`);
  cy += Math.round(headFs * 1.8);

  const barRows = [[0.94, 0.88, 0.62], [0.9, 0.7], [0.86, 0.92, 0.5], [0.8, 0.66]];
  let n = 0;
  for (let i = 0; i < items.length && n < maxSections; i++) {
    const it = items[i];
    if (it.lv !== 0) continue;
    const bars = barRows[n % barRows.length];
    const hasSub = withSub && items[i + 1] && items[i + 1].lv === 1;
    const secH = headFs + 12 + bars.length * (barH + 9) + (hasSub ? subFs + 24 + (barH + 9) : 0);
    if (cy + secH > y + h) break;
    if (it.active) {
      out.push(`<rect x="${x - 10}" y="${cy - headFs - 4}" width="${w + 20}" height="${headFs + 12}" rx="7" fill="${C.indigo50}"/>`);
      out.push(`<rect x="${x - 10}" y="${cy - headFs - 1}" width="3" height="${headFs + 6}" rx="1.5" fill="${C.indigo600}"/>`);
    }
    out.push(`<text x="${x}" y="${cy}" font-family="${ff}" font-size="${headFs}" font-weight="700" fill="${it.active ? C.indigo700 : C.gray800}">${esc(it.t)}</text>`);
    cy += 16;
    for (const r of bars) {
      out.push(`<rect x="${x}" y="${cy}" width="${Math.round(w * r)}" height="${barH}" rx="${barH / 2}" fill="${C.gray200}" opacity="0.85"/>`);
      cy += barH + 9;
    }
    if (withSub) {
      const sub = items[i + 1];
      if (sub && sub.lv === 1) {
        cy += 4;
        out.push(`<text x="${x + 14}" y="${cy + subFs}" font-family="${ff}" font-size="${subFs}" font-weight="700" fill="${C.gray600}">${esc(sub.t)}</text>`);
        cy += subFs + 12;
        out.push(`<rect x="${x + 14}" y="${cy}" width="${Math.round((w - 14) * 0.78)}" height="${barH}" rx="${barH / 2}" fill="${C.gray200}" opacity="0.7"/>`);
        cy += barH + 9;
      }
    }
    cy += sectionGap - 9;
    n++;
  }
  return out.join('\n  ');
}

/** Light / dark top-of-window chrome with traffic lights, URL pill, extension icon. */
export function browserChrome(x, y, w, h, { url, locale, tint = C.gray100, radius = 14, urlFs = 11 } = {}) {
  const ff = fontStack(locale);
  const cy = y + h / 2;
  return `<path d="M${x} ${y + h}V${y + radius}A${radius} ${radius} 0 0 1 ${x + radius} ${y}H${x + w - radius}A${radius} ${radius} 0 0 1 ${x + w} ${y + radius}V${y + h}Z" fill="${tint}"/>
  <circle cx="${x + 20}" cy="${cy}" r="5.5" fill="#FF5F57"/>
  <circle cx="${x + 38}" cy="${cy}" r="5.5" fill="#FEBC2E"/>
  <circle cx="${x + 56}" cy="${cy}" r="5.5" fill="#28C840"/>
  <rect x="${x + 80}" y="${cy - 11}" width="${w - 80 - 64}" height="22" rx="11" fill="${C.white}" stroke="${C.gray200}" stroke-width="0.8"/>
  ${url ? `<text x="${x + 96}" y="${cy + urlFs * 0.36}" font-family="${ff}" font-size="${urlFs}" font-weight="400" fill="${C.gray500}">${esc(url)}</text>` : ''}
  <rect x="${x + w - 46}" y="${cy - 12}" width="24" height="24" rx="7" fill="${C.white}" stroke="${C.gray200}" stroke-width="0.8"/>
  ${brandMark(x + w - 43, cy - 9, 18, C.iconInk)}`;
}
