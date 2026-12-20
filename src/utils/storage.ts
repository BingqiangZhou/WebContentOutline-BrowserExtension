
import { STORAGE_KEYS, SELECTOR_EXPR_MAX_LENGTH, MAP_MAX_KEYS, DEFAULT_PREFS, type TocPrefs } from './constants.js';
// 'tocPanelExpandedMap' is a legacy key of the removed Classic UI. It is no
// longer in STORAGE_KEYS and nothing writes it; a value left in storage by an
// older version is simply never read.
import {
  isPlainObject,
  isExtensionContextInvalidated,
  isContextInvalidatedError,
  validateSelectorExpression
} from './core-utils.js';
import { pruneObjectToLimit, normalizeSelectorList, normalizePrefs } from '../shared/primitives.js';

function normalizeSelectorEntry(entry: any) {
    if (!entry || typeof entry !== 'object') return null;
    var type = entry.type === 'css' || entry.type === 'xpath' ? entry.type : null;
    if (!type) return null;
    var expr = String(entry.expr || '').trim();
    if (!expr) return null;
    if (expr.length > SELECTOR_EXPR_MAX_LENGTH) return null;
    try {
      if (!validateSelectorExpression(type, expr)) return null;
    } catch (_) {
      return null;
    }
    return Object.assign({}, entry, { type: type, expr: expr });
  }



function normalizeTocConfigs(value: unknown) {
    var list: any[] = Array.isArray(value) ? value : [];
    var maxSites = 200;
    var maxSelectorsPerSite = 50;

    var normalized: any[] = [];
    var seen = new Set<string>();
    for (var i = 0; i < list.length; i++) {
      var raw = list[i];
      if (!raw || typeof raw !== 'object') continue;
      var urlPattern = String(raw.urlPattern || '').trim();
      if (!urlPattern) continue;
      // Deduplicate by urlPattern
      if (seen.has(urlPattern)) continue;
      seen.add(urlPattern);

      var selectors = normalizeSelectorList(raw.selectors, normalizeSelectorEntry, maxSelectorsPerSite);

      var cfg = Object.assign({}, raw, { urlPattern: urlPattern, selectors: selectors });
      if (typeof raw.scopeSelector === 'string' && raw.scopeSelector.trim()) {
        var scopeExpr = raw.scopeSelector.trim();
        var scopeValid = false;
        try {
          scopeValid = scopeExpr.length <= SELECTOR_EXPR_MAX_LENGTH && validateSelectorExpression('css', scopeExpr);
        } catch (_) {
          scopeValid = false;
        }
        if (scopeValid) cfg.scopeSelector = scopeExpr;
        else delete cfg.scopeSelector;
      } else {
        delete cfg.scopeSelector;
      }
      delete cfg.collapsedDefault; // legacy Classic UI field cleanup
      delete cfg.disableChatbot; // legacy auto-chatbot opt-out cleanup
      delete cfg.assistantSelector; // legacy paired assistant selector cleanup
      delete cfg.includeHeadings; // H1-H6 headings are now always on by default
      // Legacy: the dock's side is the per-host position the dock saves itself
      // (tocBadgePosMap.anchorX), never a site-config field.
      delete cfg.side;
      normalized.push(cfg);
      if (normalized.length >= maxSites) break;
    }

    return normalized;
  }

function validateStorageValue(key: string, value: unknown) {
    if (key === STORAGE_KEYS.TOC_CONFIGS) return Array.isArray(value);
    if (key === STORAGE_KEYS.SITE_ENABLE_MAP) return isPlainObject(value);
    if (key === STORAGE_KEYS.BADGE_POS_MAP) return isPlainObject(value);
    if (key === STORAGE_KEYS.TOC_PREFS) return isPlainObject(value);

    return true;
  }

function normalizeStorageValue(key: string, value: unknown) {
    if (key === STORAGE_KEYS.TOC_CONFIGS) return normalizeTocConfigs(value);
    if (key === STORAGE_KEYS.TOC_PREFS) return normalizePrefs(value);

    if (key === STORAGE_KEYS.SITE_ENABLE_MAP || key === STORAGE_KEYS.BADGE_POS_MAP) {
      var map = isPlainObject(value) ? Object.assign({}, value) : {};
      return pruneObjectToLimit(map as Record<string, unknown>, MAP_MAX_KEYS);
    }
    return value;
  }

  /**
   * Read a value from chrome.storage.local with fallback.
   */
async function getStorage<T>(key: string, fallback: T): Promise<T> {
    if (isExtensionContextInvalidated()) return fallback;
    try {
      var res = await chrome.storage.local.get([key]);
      var value = res[key];
      if (value !== undefined && validateStorageValue(key, value)) {
        return normalizeStorageValue(key, value) as T;
      }
      return fallback;
    } catch (e) {
      return fallback;
    }
  }

  /**
   * Write a value to chrome.storage.local.
   */
async function setStorage(key: string, value: unknown): Promise<boolean> {
    if (isExtensionContextInvalidated()) return false;
    var normalized = normalizeStorageValue(key, value);
    try {
      var obj: Record<string, unknown> = {};
      obj[key] = normalized;
      await chrome.storage.local.set(obj);
      return true;
    } catch (e) {
      if (isContextInvalidatedError(e)) return false;
      console.warn('[toc] storage write failed:', key, e);
      return false;
    }
  }

  // Convenience accessors

export function getConfigs() {
    return getStorage<Array<{ urlPattern?: string; selectors?: Array<{ type: string; expr: string }>; scopeSelector?: string }>>(STORAGE_KEYS.TOC_CONFIGS, []);
  }

export function getEnabledMap() {
    return getStorage<Record<string, boolean>>(STORAGE_KEYS.SITE_ENABLE_MAP, {});
  }

export function getBadgePosMap() {
    return getStorage(STORAGE_KEYS.BADGE_POS_MAP, {});
  }

export function saveBadgePosMap(map: Record<string, unknown>) {
    return setStorage(STORAGE_KEYS.BADGE_POS_MAP, map);
  }

export function getPrefs(): Promise<TocPrefs> {
    return getStorage<TocPrefs>(STORAGE_KEYS.TOC_PREFS, Object.assign({}, DEFAULT_PREFS));
  }

export function savePrefs(prefs: Partial<TocPrefs>): Promise<boolean> {
    return setStorage(STORAGE_KEYS.TOC_PREFS, prefs);
  }

