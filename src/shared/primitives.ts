
// Shared primitives for storage, config, and UI state mutations.
// WXT bundles this ESM module into the background and content script entrypoints.

import { SELECTOR_EXPR_MAX_LENGTH, DEFAULT_PREFS, PANEL_WIDTH_MIN, PANEL_WIDTH_MAX } from '../utils/constants.js';

// --- Storage primitives ---

var _prev: Record<string, Promise<void>> = {};

function serializedWrite(key: string, asyncFn: () => Promise<unknown>): Promise<unknown> {
  var prev = _prev[key] || Promise.resolve();
  var next = prev.then(asyncFn, asyncFn) as Promise<unknown>;
  _prev[key] = next.catch(function() {}) as Promise<void>;
  return next;
}

function isQuotaExceededError(err: unknown): boolean {
  try {
    if (!err) return false;
    if ((err as { name?: string }).name === 'QuotaExceededError') return true;
    var text = String(err && ((err as { message?: string }).message || (err as { toString?: () => string }).toString && (err as { toString: () => string }).toString() || err) || '');
    return /quota/i.test(text) || /QUOTA_BYTES/i.test(text) || /MAX_WRITE_OPERATIONS/i.test(text);
  } catch (_) {
    return false;
  }
}

function touchObjectKey(map: Record<string, unknown>, key: string, value: unknown): void {
  if (!map || !key) return;
  if (Object.prototype.hasOwnProperty.call(map, key)) {
    delete map[key];
  }
  map[key] = value;
}

function pruneObjectToLimit(map: Record<string, unknown>, maxKeys: number): Record<string, unknown> {
  if (!map || typeof map !== 'object') return map;
  var limit = Number.isFinite(maxKeys) ? Math.max(1, Math.floor(maxKeys)) : 400;
  var keys = Object.keys(map);
  if (keys.length <= limit) return map;
  var removeCount = keys.length - limit;
  for (var i = 0; i < removeCount; i++) {
    delete map[keys[i]];
  }
  return map;
}

// --- Config primitives ---

function isPlainObject(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  var proto = Object.getPrototypeOf(value);
  return proto === null || Object.prototype.toString.call(value) === '[object Object]';
}

function positiveLimit(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? Math.max(1, Math.floor(value)) : fallback;
}

function isHighRiskBroadCssSelector(expr: string): boolean {
  if (typeof expr !== 'string') return false;
  var parts = expr.split(',');
  for (var i = 0; i < parts.length; i++) {
    var normalized = String(parts[i] || '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (normalized === '*' || normalized === 'html *' || normalized === 'body *' || normalized === ':root *') return true;
  }
  return false;
}

function isHighRiskBroadXPathExpression(expr: string): boolean {
  var normalized = String(expr || '').trim().replace(/\s+/g, '').toLowerCase();
  if (!normalized) return false;
  // Same rule as the content-side isSafeXPathExpression: a bare descendant
  // star is too broad, a star with a predicate (`//*[@id='main']`) is not.
  if (/^(\.\/\/|\/\/)\*(?!\[)/.test(normalized)) return true;
  if (/^\/\/(html|body)\/(descendant-or-self::)?\*/.test(normalized)) return true;
  if (/^descendant(-or-self)?::\*/.test(normalized)) return true;
  return false;
}

interface NormalizedSelector {
  type: string;
  expr: string;
}

function normalizeSelector(selector: unknown): NormalizedSelector | null {
  if (!isPlainObject(selector)) return null;
  var sel = selector as Record<string, unknown>;
  var type = sel.type === 'css' || sel.type === 'xpath' ? sel.type as string : null;
  var expr = String(sel.expr || '').trim();
  if (!type || !expr || expr.length > SELECTOR_EXPR_MAX_LENGTH) return null;
  if (type === 'css' && isHighRiskBroadCssSelector(expr)) return null;
  if (type === 'xpath' && isHighRiskBroadXPathExpression(expr)) return null;
  return Object.assign({}, sel, { type: type, expr: expr }) as NormalizedSelector;
}

/** Iterate a raw selector list, normalize each entry via `normalizeOne`,
 *  dedupe by `type:expr`, and cap at `max`. Shared by the SW config path
 *  (pure-string validation) and the content-script storage path (DOM-based
 *  validation) — only the per-entry validator differs. */
function normalizeSelectorList<T extends { type: string; expr: string }>(rawList: unknown, normalizeOne: (entry: unknown) => T | null, max: number): T[] {
  var list = Array.isArray(rawList) ? rawList : [];
  var seen = new Set<string>();
  var out: T[] = [];
  for (var i = 0; i < list.length; i++) {
    var sel = normalizeOne(list[i]);
    if (!sel) continue;
    var key = sel.type + ':' + sel.expr;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(sel);
    if (out.length >= max) break;
  }
  return out;
}

function normalizeSelectors(selectors: unknown, maxSelectors: number): NormalizedSelector[] {
  return normalizeSelectorList<NormalizedSelector>(selectors, normalizeSelector, maxSelectors);
}

function normalizeScopeSelector(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  var expr = raw.trim();
  if (!expr || expr.length > SELECTOR_EXPR_MAX_LENGTH) return null;
  if (isHighRiskBroadCssSelector(expr)) return null;
  return expr;
}

interface ConfigLimits {
  maxSites?: number;
  maxSelectorsPerSite?: number;
}

interface NormalizedConfig {
  urlPattern: string;
  selectors: NormalizedSelector[];
  scopeSelector?: string;
  updatedAt: number;
  [key: string]: unknown;
}

function normalizeConfigs(configs: unknown, limits: ConfigLimits | null): NormalizedConfig[] {
  var maxSites = positiveLimit(limits ? limits.maxSites as number : 0, 200);
  var maxSels = positiveLimit(limits ? limits.maxSelectorsPerSite as number : 0, 50);
  var list = Array.isArray(configs) ? configs : [];
  var byPattern = new Map<string, { cfg: NormalizedConfig; index: number }>();
  for (var i = 0; i < list.length; i++) {
    var raw = list[i] as Record<string, unknown>;
    if (!isPlainObject(raw)) continue;
    var urlPattern = String(raw.urlPattern || '').trim();
    if (!urlPattern) continue;
    var cfg = Object.assign({}, raw, {
      urlPattern: urlPattern,
      selectors: normalizeSelectors(raw.selectors, maxSels),
      updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0
    }) as NormalizedConfig;
    var normScope = normalizeScopeSelector(raw.scopeSelector);
    if (normScope) cfg.scopeSelector = normScope;
    else delete cfg.scopeSelector;
    // Legacy fields stripped on normalize (older backups remain importable).
    delete cfg.includeHeadings;
    delete cfg.assistantSelector;
    delete cfg.disableChatbot;
    delete cfg.side;
    delete cfg.collapsedDefault;
    var previous = byPattern.get(urlPattern);
    if (!previous || cfg.updatedAt >= previous.cfg.updatedAt) {
      byPattern.set(urlPattern, { cfg: cfg, index: i });
    }
  }
  return Array.from(byPattern.values())
    .sort(function(a, b) {
      if (a.cfg.updatedAt !== b.cfg.updatedAt) return b.cfg.updatedAt - a.cfg.updatedAt;
      return b.index - a.index;
    })
    .slice(0, maxSites)
    .map(function(item) { return item.cfg; });
}

interface ConfigMutationResult {
  ok: boolean;
  reason: string | null;
  configs: NormalizedConfig[];
  config: NormalizedConfig | null;
  changed: boolean;
}

function applyTocConfigMutation(configs: unknown, mutation: unknown, now: number, limits: ConfigLimits | null): ConfigMutationResult {
  var original = Array.isArray(configs) ? configs as NormalizedConfig[] : [];
  var normalized = normalizeConfigs(configs, limits);
  var unchanged = function(reason: string): ConfigMutationResult {
    return { ok: false, reason: reason, configs: original, config: null, changed: false };
  };
  if (!isPlainObject(mutation)) return unchanged('invalid-mutation');

  var mut = mutation as Record<string, unknown>;
  var operation = mut.operation as string;
  var urlPattern = String(mut.urlPattern || '').trim();
  if (!urlPattern) return unchanged('invalid-url-pattern');
  if (operation !== 'add-selector' && operation !== 'remove-selector' && operation !== 'clear-selectors' && operation !== 'clear-site' && operation !== 'set-site-options') {
    return unchanged('invalid-operation');
  }

  var timestamp = Number.isFinite(now) ? now : Date.now();
  if (operation === 'clear-site') {
    var cleared = normalized.filter(function(cfg) { return cfg.urlPattern !== urlPattern; });
    return { ok: true, reason: null, configs: cleared, config: null, changed: cleared.length !== normalized.length };
  }

  if (operation === 'clear-selectors') {
    var csIdx = normalized.findIndex(function(cfg) { return cfg.urlPattern === urlPattern; });
    if (csIdx < 0) return { ok: true, reason: null, configs: normalized, config: null, changed: false };
    var csExisting = normalized[csIdx];
    if (!csExisting.selectors || csExisting.selectors.length === 0) {
      return { ok: true, reason: null, configs: normalized, config: csExisting, changed: false };
    }
    var afterClearSel = normalized.slice();
    if (!csExisting.scopeSelector) {
      afterClearSel.splice(csIdx, 1);
      return { ok: true, reason: null, configs: normalizeConfigs(afterClearSel, limits), config: null, changed: true };
    }
    var updatedCs = Object.assign({}, csExisting, { selectors: [], updatedAt: timestamp }) as NormalizedConfig;
    afterClearSel[csIdx] = updatedCs;
    var finalCsConfigs = normalizeConfigs(afterClearSel, limits);
    return {
      ok: true,
      reason: null,
      configs: finalCsConfigs,
      config: finalCsConfigs.find(function(c) { return c.urlPattern === urlPattern; }) || null,
      changed: true
    };
  }

  if (operation === 'set-site-options') {
    var hasScope = mut.scopeSelector !== undefined;
    var parsedScope: string = '';
    if (hasScope) {
      if (mut.scopeSelector === null || (typeof mut.scopeSelector === 'string' && !mut.scopeSelector.trim())) {
        parsedScope = '';
      } else {
        var validScope = normalizeScopeSelector(mut.scopeSelector);
        if (!validScope) return unchanged('invalid-selector');
        parsedScope = validScope;
      }
    }
    var optIdx = normalized.findIndex(function(cfg) { return cfg.urlPattern === urlPattern; });
    if (optIdx < 0) {
      var initScope = hasScope ? parsedScope : '';
      if (!initScope) {
        return { ok: true, reason: null, configs: normalized, config: null, changed: false };
      }
      var createdOpt: NormalizedConfig = {
        urlPattern: urlPattern,
        selectors: [],
        scopeSelector: initScope,
        updatedAt: timestamp
      };
      var withOpt = normalized.concat([createdOpt]);
      var finalWithOpt = normalizeConfigs(withOpt, limits);
      return {
        ok: true,
        reason: null,
        configs: finalWithOpt,
        config: finalWithOpt.find(function(c) { return c.urlPattern === urlPattern; }) || null,
        changed: true
      };
    }
    var curOpt = normalized[optIdx];
    var prevScope = typeof curOpt.scopeSelector === 'string' ? curOpt.scopeSelector : '';
    var nextScope = hasScope ? parsedScope : prevScope;
    if (prevScope === nextScope) {
      return { ok: true, reason: null, configs: normalized, config: curOpt, changed: false };
    }
    var afterOpt = normalized.slice();
    if (!nextScope && (!curOpt.selectors || curOpt.selectors.length === 0)) {
      afterOpt.splice(optIdx, 1);
      return { ok: true, reason: null, configs: normalizeConfigs(afterOpt, limits), config: null, changed: true };
    }
    var updatedOpt = Object.assign({}, curOpt, { updatedAt: timestamp }) as NormalizedConfig;
    if (nextScope) updatedOpt.scopeSelector = nextScope;
    else delete updatedOpt.scopeSelector;
    afterOpt[optIdx] = updatedOpt;
    var finalOptConfigs = normalizeConfigs(afterOpt, limits);
    return {
      ok: true,
      reason: null,
      configs: finalOptConfigs,
      config: finalOptConfigs.find(function(c) { return c.urlPattern === urlPattern; }) || null,
      changed: true
    };
  }

  var selector = normalizeSelector(mut.selector);
  if (!selector) return unchanged('invalid-selector');
  var index = normalized.findIndex(function(cfg) { return cfg.urlPattern === urlPattern; });

  if (operation === 'remove-selector') {
    if (index < 0) return { ok: true, reason: null, configs: normalized, config: null, changed: false };
    var existing = normalized[index];
    var sels = existing.selectors.filter(function(item: NormalizedSelector) {
      return !(item.type === selector!.type && item.expr === selector!.expr);
    });
    var removed = sels.length !== existing.selectors.length;
    var updated = removed
      ? Object.assign({}, existing, { selectors: sels, updatedAt: timestamp }) as NormalizedConfig
      : existing;
    var afterRemove = normalized.slice();
    afterRemove[index] = updated;
    return { ok: true, reason: null, configs: normalizeConfigs(afterRemove, limits), config: updated, changed: removed };
  }

  var maxSels = positiveLimit(limits ? limits.maxSelectorsPerSite as number : 0, 50);
  var current: NormalizedConfig = index >= 0 ? normalized[index] : {
    urlPattern: urlPattern,
    selectors: [],
    updatedAt: 0
  };
  var nextSels: NormalizedSelector[];
  if (mut.replace === true) {
    nextSels = [selector];
  } else {
    nextSels = current.selectors.filter(function(item: NormalizedSelector) {
      return !(item.type === selector!.type && item.expr === selector!.expr);
    });
    nextSels.unshift(selector);
    nextSels = nextSels.slice(0, maxSels);
  }
  var nextConfig = Object.assign({}, current, {
    urlPattern: urlPattern,
    selectors: nextSels,
    updatedAt: timestamp
  }) as NormalizedConfig;
  if (mut.scopeSelector !== undefined) {
    if (mut.scopeSelector === null || (typeof mut.scopeSelector === 'string' && !mut.scopeSelector.trim())) {
      delete nextConfig.scopeSelector;
    } else {
      var addScope = normalizeScopeSelector(mut.scopeSelector);
      if (!addScope) return unchanged('invalid-selector');
      nextConfig.scopeSelector = addScope;
    }
  }
  var afterAdd = normalized.slice();
  if (index >= 0) afterAdd[index] = nextConfig;
  else afterAdd.push(nextConfig);
  var finalConfigs = normalizeConfigs(afterAdd, limits);
  var finalConfig = finalConfigs.find(function(cfg) { return cfg.urlPattern === urlPattern; }) || null;
  return { ok: true, reason: null, configs: finalConfigs, config: finalConfig, changed: true };
}

// --- UI state primitives ---

interface NormalizedPosition {
  x: number;
  y: number;
  updatedAt?: number;
  anchorX?: string;
  pinned?: boolean;
  listHidden?: boolean;
}

function normalizePosition(value: unknown): NormalizedPosition | null {
  if (!isPlainObject(value)) return null;
  var val = value as Record<string, unknown>;
  var x = Number(val.x);
  var y = Number(val.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  var result: NormalizedPosition = { x: x, y: y };
  var updatedAt = Number(val.updatedAt);
  if (Number.isFinite(updatedAt)) result.updatedAt = updatedAt;
  if (val.anchorX === 'left' || val.anchorX === 'right') result.anchorX = val.anchorX as string;
  if (typeof val.pinned === 'boolean') result.pinned = val.pinned;
  if (typeof val.listHidden === 'boolean') result.listHidden = val.listHidden;
  return result;
}

function normalizePrefs(value: unknown) {
  var base = Object.assign({}, DEFAULT_PREFS);
  if (!isPlainObject(value)) return base;
  var v = value as Record<string, unknown>;
  if (v.theme === 'system' || v.theme === 'light' || v.theme === 'dark' || v.theme === 'auto') {
    base.theme = v.theme;
  }
  if (v.defaultSide === 'left' || v.defaultSide === 'right') {
    base.defaultSide = v.defaultSide;
  }
  var lvl = Number(v.maxHeadingLevel);
  if (Number.isFinite(lvl)) {
    base.maxHeadingLevel = Math.max(1, Math.min(6, Math.floor(lvl)));
  }
  var width = Number(v.panelWidth);
  if (Number.isFinite(width)) {
    base.panelWidth = Math.max(PANEL_WIDTH_MIN, Math.min(PANEL_WIDTH_MAX, Math.round(width)));
  }
  if (typeof v.promptsOnly === 'boolean') base.promptsOnly = v.promptsOnly;
  if (typeof v.defaultPinned === 'boolean') base.defaultPinned = v.defaultPinned;
  return base;
}

/**
 * True when `urlPattern` is scoped to the same HTTP(S) origin as `senderUrl`.
 * Accepts `${origin}/*` as well as narrower path-scoped wildcard patterns
 * like `${origin}/docs/*`.
 */
function isSameOriginPattern(urlPattern: string, senderUrl: string): boolean {
  try {
    var trimmed = String(urlPattern || '').trim();
    if (!trimmed || trimmed.length > 512 || /\s/.test(trimmed)) return false;
    var parsed = new URL(senderUrl);
    if (!/^https?:$/.test(parsed.protocol)) return false;
    var prefix = parsed.origin + '/';
    return trimmed.startsWith(prefix);
  } catch (_) {
    return false;
  }
}

interface UiStateValidationResult {
  ok: boolean;
  reason: string | null;
}

function validateUiStateMutationSource(mutation: unknown, senderUrl: string): UiStateValidationResult {
  if (!isPlainObject(mutation)) return { ok: false, reason: 'bad-site' };
  var mut = mutation as Record<string, unknown>;
  try {
    var parsed = new URL(senderUrl);
    if (!/^https?:$/.test(parsed.protocol)) return { ok: false, reason: 'bad-site' };
    var expectedKey = mut.operation === 'set-badge-position' ? parsed.host : '';
    return expectedKey && String(mut.key || '').trim() === expectedKey
      ? { ok: true, reason: null }
      : { ok: false, reason: 'bad-site' };
  } catch (_) {
    return { ok: false, reason: 'bad-site' };
  }
}

interface UiStateMutationResult {
  ok: boolean;
  reason: string | null;
  map: Record<string, unknown>;
  value?: unknown;
}

function applyUiStateMutation(currentMap: unknown, mutation: unknown, maxKeys: number): UiStateMutationResult {
  var map = isPlainObject(currentMap) ? Object.assign({}, currentMap) as Record<string, unknown> : {} as Record<string, unknown>;
  if (!isPlainObject(mutation)) return { ok: false, reason: 'invalid-mutation', map: map };
  var mut = mutation as Record<string, unknown>;
  var operation = mut.operation as string;
  var key = String(mut.key || '').trim();
  if (!key || key.length > 2048) return { ok: false, reason: 'invalid-key', map: map };

  var value: unknown;
  if (operation === 'set-badge-position') {
    value = normalizePosition(mut.value);
    if (!value) return { ok: false, reason: 'invalid-position', map: map };
  } else {
    return { ok: false, reason: 'invalid-operation', map: map };
  }

  if (Object.prototype.hasOwnProperty.call(map, key)) delete map[key];
  map[key] = value;
  pruneObjectToLimit(map, maxKeys);
  return { ok: true, reason: null, map: map, value: map[key] };
}

// --- Shared helpers ---

function originFromUrl(url: string): string {
  try {
    return new URL(url).origin;
  } catch (_) {
    return '';
  }
}

function normalizeSide(side: unknown): 'left' | 'right' {
  return side === 'left' ? 'left' : 'right';
}

// --- Exports ---

export {
  serializedWrite, isQuotaExceededError, touchObjectKey, pruneObjectToLimit,
  isPlainObject, isHighRiskBroadCssSelector,
  normalizeSide, originFromUrl, normalizeSelectorList, normalizeConfigs, normalizePrefs,
  isSameOriginPattern,
  applyTocConfigMutation,
  validateUiStateMutationSource, applyUiStateMutation
};
