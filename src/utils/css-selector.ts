
// src/utils/css-selector.ts - CSS selector generation

import { CSS_PATH_MAX_DEPTH } from './constants.js';

const TOC_CLASS_RE = /^(toc-|data-)/;

function getMeaningfulClasses(el: Element): string[] {
  if (!el || !el.classList || !el.classList.length) return [];
  return (Array.from(el.classList) as string[]).filter(function(cls) {
    return !TOC_CLASS_RE.test(cls);
  });
}

export function escapeCssIdentifier(ident: string): string {
  const s = String(ident == null ? '' : ident);
  // The platform function covers every identifier edge case (a leading digit,
  // "-" + digit, a lone "-", non-ASCII…). The hand-rolled path below is only
  // for sandboxes without it.
  if (typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function') {
    try { return CSS.escape(s); } catch { /* fall through to manual escape */ }
  }
  // Fallback: escape non-identifier characters, then a leading digit as hex +
  // space ("\32 x"): an identifier may not start with a digit, "-"+digit included.
  // Otherwise `.2xl\:flex` (a Tailwind breakpoint class) is a selector
  // querySelector rejects, and the saved selector matches nothing.
  let out = s.replace(/([^\w-])/g, '\\$1');
  if (/^\d/.test(s)) out = '\\3' + s.charAt(0) + ' ' + out.slice(1);
  else if (/^-\d/.test(s)) out = '-\\3' + s.charAt(1) + ' ' + out.slice(2);
  return out;
}

export function buildClassSelector(el: Element): string {
  const meaningful = getMeaningfulClasses(el);
  if (!meaningful.length) return '';
  return '.' + meaningful.map(function(c) { return escapeCssIdentifier(c); }).join('.');
}

const DYNAMIC_CLASS_RE = /^(?:hover:|focus:|focus-visible:|active:|group-hover:|peer-|dark:|motion-|aria-|data-|css-[a-z0-9]{4,}$|sc-[a-zA-Z0-9]{5,}$|_[a-zA-Z0-9]{6,}$)/;

export function getStableClasses(el: Element): string[] {
  const meaningful = getMeaningfulClasses(el);
  const stable = meaningful.filter(function(cls) {
    if (!cls || cls.indexOf('[') >= 0 || cls.indexOf(']') >= 0) return false;
    if (DYNAMIC_CLASS_RE.test(cls)) return false;
    // Skip classes with random-looking hex/alnum hash suffixes like `title_a9f3e2` or `Title__1x9ab`
    if (/[_-][0-9a-f]{6,}$/i.test(cls) || /__[A-Za-z0-9]{5,}$/.test(cls)) return false;
    return true;
  });
  return stable;
}

export function cssPathFor(el: Element): string {
  if (!el || el.nodeType !== 1) return '';
  const path: string[] = [];
  let current: Element | null = el;
    while (current && current.nodeType === 1 && path.length < CSS_PATH_MAX_DEPTH) {
    let selector = current.tagName.toLowerCase();
    if (current.id) {
      selector += '#' + escapeCssIdentifier(current.id);
      path.unshift(selector);
      break;
    }
    const meaningful = getMeaningfulClasses(current);
    if (meaningful.length) {
      selector += '.' + meaningful.map(function(c) { return escapeCssIdentifier(c); }).join('.');
    }
    const parent = current.parentElement;
    if (parent) {
      const siblings = Array.from(parent.children).filter(function(s) {
        return (s as Element).tagName === (current as Element).tagName;
      });
      if (siblings.length > 1) {
        const index = siblings.indexOf(current) + 1;
        selector += ':nth-of-type(' + index + ')';
      }
    }
    path.unshift(selector);
    current = current.parentElement;
  }
  return path.join(' > ');
}

/**
 * Build both a primary (generalized for repeating headings) and an optional
 * alternative selector for the element picker. Avoids overly brittle single-node
 * selectors (like trailing :nth-of-type(N) or Tailwind state/hash classes) when
 * a cleaner sibling-matching selector is available.
 */
export function buildPickerSelectors(el: Element): { primary: string; alt: string | null } {
  if (!el || el.nodeType !== 1) return { primary: '', alt: null };
  const tag = String(el.tagName || '').toLowerCase();
  const stable = getStableClasses(el);
  const fullCls = buildClassSelector(el);
  const exact = (fullCls && tag) ? (tag + fullCls) : cssPathFor(el);

  let generalized = '';
  if (stable.length > 0 && tag) {
    // Prefer up to 2 stable semantic classes to avoid over-constraining on utility chains
    generalized = tag + '.' + stable.slice(0, 2).map(function(c) { return escapeCssIdentifier(c); }).join('.');
  } else {
    // No usable classes: strip trailing :nth-of-type(...) and leaf #id so sibling headings match
    const rawPath = cssPathFor(el);
    if (rawPath) {
      const segs = rawPath.split(' > ');
      if (segs.length > 0) {
        const last = segs[segs.length - 1].replace(/:nth-of-type\(\d+\)$/, '');
        if (last.indexOf('#') >= 0 && el.parentElement) {
          const parentPath = cssPathFor(el.parentElement).replace(/:nth-of-type\(\d+\)$/, '');
          generalized = parentPath ? (parentPath + ' > ' + tag) : tag;
        } else {
          segs[segs.length - 1] = last;
          generalized = segs.join(' > ');
        }
      }
    }
  }

  if (generalized && generalized !== exact) {
    return { primary: generalized, alt: exact };
  }
  return { primary: exact, alt: null };
}
