// Unit tests for smart CSS selector synthesis (src/utils/smart-selector.ts).
// Verifies semantic ancestor climbing, Tailwind alignment preservation,
// scope area synthesis, and deduplication by matched element set.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { test } from 'vitest';
import { moduleScript } from './test-helpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

/**
 * Minimal CSS-selector-capable mock DOM for testing smart-selector in node:vm
 * without external dependencies. Supports tag, #id, .class, [attr="val"],
 * compound selectors, descendant/child combinators, :not(...), and :has(...).
 */
function createMockDom() {
  const allElements = [];

  function makeEl(tag, opts = {}) {
    const attrs = new Map();
    if (opts.id) attrs.set('id', opts.id);
    if (opts.className) attrs.set('class', opts.className);
    if (opts.attrs) {
      for (const [k, v] of Object.entries(opts.attrs)) attrs.set(k, String(v));
    }
    const classes = opts.className ? opts.className.split(/\s+/).filter(Boolean) : [];
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: opts.id || '',
      classList: Object.assign([...classes], {
        contains: (c) => classes.includes(c),
      }),
      children: [],
      parentElement: null,
      _ownText: opts.text || '',
      get textContent() {
        let out = this._ownText;
        for (const ch of this.children) out += ch.textContent;
        return out;
      },
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null;
      },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (matchesSelector(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const res = [];
        const walk = (node) => {
          for (const ch of node.children) {
            if (matchesSelector(ch, sel)) res.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return res;
      },
      append(...kids) {
        for (const k of kids) {
          k.parentElement = this;
          this.children.push(k);
        }
        return this;
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 400, height: 60 };
      }
    };
    allElements.push(el);
    return el;
  }

  function splitTopLevel(str, delim) {
    const parts = [];
    let cur = '';
    let depthParen = 0;
    let depthBracket = 0;
    let inQuote = false;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === '"' && str[i - 1] !== '\\') inQuote = !inQuote;
      if (!inQuote) {
        if (ch === '(') depthParen++;
        else if (ch === ')') depthParen--;
        else if (ch === '[') depthBracket++;
        else if (ch === ']') depthBracket--;
        if (depthParen === 0 && depthBracket === 0 && ch === delim) {
          parts.push(cur);
          cur = '';
          continue;
        }
      }
      cur += ch;
    }
    if (cur) parts.push(cur);
    return parts;
  }

  function matchesCompound(el, compound) {
    let s = compound.trim();
    if (!s || s === '*') return true;

    // Extract :not(...) and :has(...) pseudo-classes
    while (true) {
      const notIdx = s.indexOf(':not(');
      const hasIdx = s.indexOf(':has(');
      const idx = notIdx >= 0 && (hasIdx < 0 || notIdx < hasIdx) ? notIdx : hasIdx;
      if (idx < 0) break;
      const isNot = idx === notIdx;
      const start = idx + 5;
      let depth = 1;
      let end = start;
      while (end < s.length && depth > 0) {
        if (s[end] === '(') depth++;
        else if (s[end] === ')') depth--;
        end++;
      }
      const inner = s.slice(start, end - 1).trim();
      s = (s.slice(0, idx) + s.slice(end)).trim();
      if (isNot) {
        if (inner.startsWith(':has(') && inner.endsWith(')')) {
          const hasInner = inner.slice(5, -1).trim();
          if (el.querySelector(hasInner)) return false;
        } else {
          if (matchesCompound(el, inner)) return false;
        }
      } else {
        if (!el.querySelector(inner)) return false;
      }
    }

    // Remove :nth-of-type(N) and verify index
    const nthMatch = s.match(/:nth-of-type\((\d+)\)/);
    if (nthMatch) {
      const wanted = parseInt(nthMatch[1], 10);
      const siblings = el.parentElement
        ? el.parentElement.children.filter((c) => c.tagName === el.tagName)
        : [el];
      if (siblings.indexOf(el) + 1 !== wanted) return false;
      s = s.replace(/:nth-of-type\(\d+\)/g, '');
    }

    // Extract [attr="val"] or [attr]
    const attrRe = /\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
    let m;
    while ((m = attrRe.exec(s))) {
      const actual = el.getAttribute(m[1]);
      if (m[2] !== undefined) {
        if (actual !== m[2]) return false;
      } else if (actual === null) {
        return false;
      }
    }
    s = s.replace(/\[[^\]]+\]/g, '');

    // Extract #id
    const idMatch = s.match(/#([a-zA-Z0-9_\\-]+)/);
    if (idMatch) {
      const wantedId = idMatch[1].replace(/\\/g, '');
      if (el.id !== wantedId) return false;
      s = s.replace(/#[a-zA-Z0-9_\\-]+/, '');
    }

    // Extract .classes
    const clsMatches = s.match(/\.[a-zA-Z0-9_\\:-]+/g) || [];
    for (const rawCls of clsMatches) {
      const cls = rawCls.slice(1).replace(/\\/g, '');
      if (!el.classList.contains(cls)) return false;
    }
    s = s.replace(/\.[a-zA-Z0-9_\\:-]+/g, '');

    // Remaining token is tag
    const tag = s.trim().toLowerCase();
    if (tag && el.tagName.toLowerCase() !== tag) return false;
    return true;
  }

  function tokenizeChain(sel) {
    // Split on top-level whitespace / '>' combinators
    const tokens = [];
    let cur = '';
    let depthParen = 0;
    let depthBracket = 0;
    let inQuote = false;
    for (let i = 0; i < sel.length; i++) {
      const ch = sel[i];
      if (ch === '"' && sel[i - 1] !== '\\') inQuote = !inQuote;
      if (!inQuote) {
        if (ch === '(') depthParen++;
        else if (ch === ')') depthParen--;
        else if (ch === '[') depthBracket++;
        else if (ch === ']') depthBracket--;
        if (depthParen === 0 && depthBracket === 0) {
          if (ch === '>') {
            if (cur.trim()) tokens.push(cur.trim());
            tokens.push('>');
            cur = '';
            continue;
          }
          if (/\s/.test(ch)) {
            if (cur.trim()) {
              tokens.push(cur.trim());
              cur = '';
            }
            continue;
          }
        }
      }
      cur += ch;
    }
    if (cur.trim()) tokens.push(cur.trim());
    return tokens;
  }

  function matchesChain(el, tokens, idx) {
    if (!matchesCompound(el, tokens[idx])) return false;
    if (idx === 0) return true;
    const prevTok = tokens[idx - 1];
    if (prevTok === '>') {
      return !!(el.parentElement && matchesChain(el.parentElement, tokens, idx - 2));
    }
    let anc = el.parentElement;
    while (anc) {
      if (matchesChain(anc, tokens, idx - 1)) return true;
      anc = anc.parentElement;
    }
    return false;
  }

  function matchesSelector(el, sel) {
    const groups = splitTopLevel(sel, ',');
    for (const g of groups) {
      const tokens = tokenizeChain(g.trim());
      if (tokens.length > 0 && matchesChain(el, tokens, tokens.length - 1)) return true;
    }
    return false;
  }

  const body = makeEl('body');
  const doc = {
    body,
    documentElement: body,
    querySelectorAll(sel) {
      return allElements.filter((el) => el !== body && matchesSelector(el, sel));
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    createDocumentFragment() {
      return { querySelector: () => null };
    },
    createElement() {
      return { matches: () => true };
    }
  };

  return { makeEl, body, document: doc };
}

function loadSmartSelector(doc) {
  const sandbox = {
    CSS_PATH_MAX_DEPTH: 20,
    SELECTOR_EXPR_MAX_LENGTH: 2000,
    isHighRiskBroadCssSelector: (expr) => /^\s*(?:\*|html \*|body \*|:root \*)\s*$/i.test(String(expr || '')),
    document: doc,
    window: { innerHeight: 900, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    CSS: { escape: (s) => String(s).replace(/([^\w-])/g, '\\$1') },
    __exports: {}
  };
  sandbox.globalThis = sandbox;
  const code =
    moduleScript(read('src/utils/core-utils.ts')) + '\n' +
    moduleScript(read('src/utils/css-selector.ts')) + '\n' +
    moduleScript(read('src/utils/smart-selector.ts')) + '\n' +
    '__exports.synthesizePickerCandidates = synthesizePickerCandidates;\n' +
    '__exports.synthesizeScopeCandidates = synthesizeScopeCandidates;';
  vm.runInNewContext(code, sandbox, { filename: path.join(repoRoot, 'src/utils/smart-selector.ts') });
  return sandbox.__exports;
}

test('climbs from inner <p> to semantic data-* user turn container', () => {
  const { makeEl, body, document } = createMockDom();
  const main = makeEl('main');
  const u1 = makeEl('div', { className: 'flex flex-col p-4', attrs: { 'data-message-author-role': 'user' } });
  const p1 = makeEl('p', { text: 'First question about CSS' });
  u1.append(p1);
  const a1 = makeEl('div', { className: 'flex flex-col p-4', attrs: { 'data-message-author-role': 'assistant' } });
  a1.append(makeEl('p', { text: 'Detailed assistant answer' }));
  const u2 = makeEl('div', { className: 'flex flex-col p-4', attrs: { 'data-message-author-role': 'user' } });
  u2.append(makeEl('p', { text: 'Second question about DOM' }));
  main.append(u1, a1, u2);
  body.append(main);

  const { synthesizePickerCandidates } = loadSmartSelector(document);
  const cands = synthesizePickerCandidates(p1);
  assert.ok(cands.length > 0);
  assert.equal(cands[0].selector, '[data-message-author-role="user"]');
  assert.equal(cands[0].matchCount, 2);
});

test('preserves Tailwind alignment differentiator (justify-end) on Agnes-style chat DOM', () => {
  const { makeEl, body, document } = createMockDom();
  const list = makeEl('div', { className: 'flex flex-col' });
  const u1 = makeEl('div', { className: 'animate-message-in group mb-5 flex justify-end gap-2.5', text: 'First prompt' });
  const a1 = makeEl('div', { className: 'animate-message-in group mb-5 flex gap-2.5', text: 'AI reply 1' });
  const u2 = makeEl('div', { className: 'animate-message-in group mb-5 flex justify-end gap-2.5', text: 'Second prompt' });
  const a2 = makeEl('div', { className: 'animate-message-in group mb-5 flex gap-2.5', text: 'AI reply 2' });
  list.append(u1, a1, u2, a2);
  body.append(list);

  const { synthesizePickerCandidates } = loadSmartSelector(document);
  // On 1 click, component + justify-end ranks above ambiguous .animate-message-in
  const cands = synthesizePickerCandidates(u1);
  assert.ok(cands.length > 0);
  assert.equal(cands[0].selector, '.animate-message-in.justify-end');
  assert.equal(cands[0].matchCount, 2);
});

test('climbs from inner text span to custom element tag (<user-query>)', () => {
  const { makeEl, body, document } = createMockDom();
  const main = makeEl('main');
  const q1 = makeEl('user-query');
  const span1 = makeEl('span', { className: 'text-sm', text: 'Explain shadow DOM' });
  q1.append(span1);
  const q2 = makeEl('user-query');
  q2.append(makeEl('span', { className: 'text-sm', text: 'How about events?' }));
  main.append(q1, q2);
  body.append(main);

  const { synthesizePickerCandidates } = loadSmartSelector(document);
  const cands = synthesizePickerCandidates(span1);
  assert.ok(cands.length > 0);
  assert.equal(cands[0].selector, 'user-query');
  assert.equal(cands[0].matchCount, 2);
});

test('synthesizeScopeCandidates auto-climbs from inner bubble to conversation container while avoiding sidebar shell', () => {
  const { makeEl, body, document } = createMockDom();
  const shell = makeEl('div', { className: 'app-shell' });
  const aside = makeEl('aside', { className: 'sidebar' });
  aside.append(makeEl('h2', { text: 'Chat History' }));

  const chatPane = makeEl('div', { className: 'conversation-pane' });
  const u1 = makeEl('div', { className: 'user-msg' });
  const p1 = makeEl('p', { text: 'Question 1' });
  u1.append(p1);
  const h2a = makeEl('h2', { text: 'Answer Section 1' });
  const u2 = makeEl('div', { className: 'user-msg', text: 'Question 2' });
  const h2b = makeEl('h2', { text: 'Answer Section 2' });
  chatPane.append(u1, h2a, u2, h2b);

  shell.append(aside, chatPane);
  body.append(shell);

  const { synthesizeScopeCandidates } = loadSmartSelector(document);
  const cands = synthesizeScopeCandidates(p1, { primaryElements: [u1, u2], userAdjusted: false });
  assert.ok(cands.length > 0);
  assert.equal(document.querySelector(cands[0].selector), chatPane, 'resolves to the conversation container excluding sidebar');
  assert.equal(cands[0].selector, '.conversation-pane');
});

test('synthesizeScopeCandidates respects userAdjusted ArrowUp selection and skips ephemeral framework IDs', () => {
  const { makeEl, body, document } = createMockDom();
  const main = makeEl('main');
  const thread = makeEl('div', { id: ':r1:', className: 'thread-body' });
  thread.append(makeEl('h2', { text: 'Section A' }), makeEl('h2', { text: 'Section B' }));
  main.append(thread);
  body.append(main);

  const { synthesizeScopeCandidates } = loadSmartSelector(document);
  const cands = synthesizeScopeCandidates(thread, { userAdjusted: true });
  assert.ok(cands.length > 0);
  assert.equal(document.querySelector(cands[0].selector), thread, 'keeps user-adjusted element as top candidate');
  assert.ok(!cands[0].selector.includes(':r1:'), 'must skip React ephemeral :r1: ID');
  assert.equal(cands[0].selector, '.thread-body');
});
