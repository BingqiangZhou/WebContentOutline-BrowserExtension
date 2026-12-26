// Shared primitives for storage, config, and UI state mutations.

import {
  SELECTOR_EXPR_MAX_LENGTH,
  DEFAULT_PREFS,
  PANEL_WIDTH_MIN,
  PANEL_WIDTH_MAX,
  MAX_CONFIG_SITES,
  BACKUP_SCHEMA_VERSION,
} from '../utils/constants.js';

// --- Storage primitives ---

const _prev: Record<string, Promise<void>> = {};

export function serializedWrite<T = unknown>(key: string, asyncFn: () => Promise<T>): Promise<T> {
  const prev = _prev[key] || Promise.resolve();
  const next = prev.then(asyncFn, asyncFn);
  _prev[key] = next.then(() => {}, () => {});
  return next;
}

export function isQuotaExceededError(err: unknown): boolean {
  try {
    if (!err) return false;
    if ((err as { name?: string }).name === 'QuotaExceededError') return true;
    const text = String(
      (err as { message?: string }).message ||
      ((err as { toString?: () => string }).toString && (err as { toString: () => string }).toString()) ||
      err ||
      ''
    );
    return /quota/i.test(text) || /QUOTA_BYTES/i.test(text) || /MAX_WRITE_OPERATIONS/i.test(text);
  } catch {
    return false;
  }
}

export function touchObjectKey(map: Record<string, unknown>, key: string, value: unknown): void {
  if (!map || !key) return;
  if (Object.prototype.hasOwnProperty.call(map, key)) {
    delete map[key];
  }
  map[key] = value;
}

export function pruneObjectToLimit(map: Record<string, unknown>, maxKeys: number): Record<string, unknown> {
  if (!map || typeof map !== 'object') return map;
  const limit = Number.isFinite(maxKeys) ? Math.max(1, Math.floor(maxKeys)) : 400;
  const keys = Object.keys(map);
  if (keys.length <= limit) return map;
  const removeCount = keys.length - limit;
  for (let i = 0; i < removeCount; i++) {
    const k = keys[i];
    if (k !== undefined) delete map[k];
  }
  return map;
}

// --- Config primitives ---

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.prototype.toString.call(value) === '[object Object]';
}

function positiveLimit(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.max(1, Math.floor(value)) : fallback;
}

// Matches bare `*` or any chain of bare tag names / `:root` / `*` ending in `*`
// (e.g. `html *`, `body *`, `:root *`, `div *`, `div > *`, `body > div *`, `* *`).
// Selectors anchored by an ID, class, or attribute (e.g. `#chat > *`, `.list *`) remain allowed.
const BROAD_TAG_UNIVERSAL_RE = /^(?:(?:[a-z][a-z0-9-]*|:root|\*)(?:\s*>\s*|\s+))+\*$/;

export function isHighRiskBroadCssSelector(expr: string): boolean {
  if (typeof expr !== 'string') return false;
  for (const part of expr.split(',')) {
    const normalized = part.trim().replace(/\s+/g, ' ').toLowerCase();
    if (normalized === '*' || BROAD_TAG_UNIVERSAL_RE.test(normalized)) {
      return true;
    }
  }
  return false;
}

export interface SiteSelector {
  type: string;
  expr: string;
}

export interface SiteConfig {
  urlPattern?: string;
  selectors?: SiteSelector[];
  scopeSelector?: string;
}

export interface NormalizedSelector {
  type: 'css';
  expr: string;
}

function normalizeCssSelector(selector: unknown): NormalizedSelector | null {
  if (!isPlainObject(selector)) return null;
  if (selector.type !== 'css') return null;
  const expr = String(selector.expr || '').trim();
  if (!expr || expr.length > SELECTOR_EXPR_MAX_LENGTH) return null;
  if (isHighRiskBroadCssSelector(expr)) return null;
  return { type: 'css', expr };
}

/** Return the primary custom CSS selector expression for a site config, or '' if none. */
export function getPrimarySelector(cfg: SiteConfig | null | undefined): string {
  if (!cfg || !Array.isArray(cfg.selectors)) return '';
  for (const s of cfg.selectors) {
    const expr = typeof s?.expr === 'string' ? s.expr.trim() : '';
    if (expr) return expr;
  }
  return '';
}

function normalizeSelectorList<T extends { type: string; expr: string }>(
  rawList: unknown,
  normalizeOne: (entry: unknown) => T | null,
  max: number
): T[] {
  const list = Array.isArray(rawList) ? rawList : [];
  const seen = new Set<string>();
  const out: T[] = [];
  for (const entry of list) {
    const sel = normalizeOne(entry);
    if (!sel) continue;
    const key = `${sel.type}:${sel.expr}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(sel);
    if (out.length >= max) break;
  }
  return out;
}

function normalizeScopeSelector(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const expr = raw.trim();
  if (!expr || expr.length > SELECTOR_EXPR_MAX_LENGTH) return null;
  if (isHighRiskBroadCssSelector(expr)) return null;
  return expr;
}

export interface ConfigLimits {
  maxSites?: number;
  maxSelectorsPerSite?: number;
}

export interface NormalizedConfig {
  urlPattern: string;
  selectors: NormalizedSelector[];
  scopeSelector?: string;
  updatedAt: number;
}

export function normalizeConfigs(configs: unknown, limits: ConfigLimits | null = null): NormalizedConfig[] {
  const maxSites = positiveLimit(limits?.maxSites, MAX_CONFIG_SITES);
  const maxSels = positiveLimit(limits?.maxSelectorsPerSite, 1);
  const list = Array.isArray(configs) ? configs : [];
  const byPattern = new Map<string, { cfg: NormalizedConfig; index: number }>();

  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    if (!isPlainObject(raw)) continue;
    const urlPattern = String(raw.urlPattern || '').trim();
    if (!urlPattern) continue;

    const selectors = normalizeSelectorList(raw.selectors, normalizeCssSelector, maxSels);
    const scopeSelector = normalizeScopeSelector(raw.scopeSelector);
    const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0;

    const cfg: NormalizedConfig = { urlPattern, selectors, updatedAt };
    if (scopeSelector) cfg.scopeSelector = scopeSelector;

    const previous = byPattern.get(urlPattern);
    if (!previous || cfg.updatedAt >= previous.cfg.updatedAt) {
      byPattern.set(urlPattern, { cfg, index: i });
    }
  }

  return Array.from(byPattern.values())
    .sort((a, b) => (a.cfg.updatedAt !== b.cfg.updatedAt ? b.cfg.updatedAt - a.cfg.updatedAt : b.index - a.index))
    .slice(0, maxSites)
    .map((item) => item.cfg);
}

export interface ConfigMutationResult {
  ok: boolean;
  reason: string | null;
  configs: NormalizedConfig[];
  config: NormalizedConfig | null;
  changed: boolean;
}

export function applyTocConfigMutation(
  configs: unknown,
  mutation: unknown,
  now: number,
  limits: ConfigLimits | null = null
): ConfigMutationResult {
  const original = Array.isArray(configs) ? (configs as NormalizedConfig[]) : [];
  const normalized = normalizeConfigs(configs, limits);
  const unchanged = (reason: string): ConfigMutationResult => ({
    ok: false,
    reason,
    configs: original,
    config: null,
    changed: false,
  });

  if (!isPlainObject(mutation)) return unchanged('invalid-mutation');
  const operation = mutation.operation;
  const urlPattern = String(mutation.urlPattern || '').trim();
  if (!urlPattern) return unchanged('invalid-url-pattern');
  if (
    operation !== 'add-selector' &&
    operation !== 'clear-selectors' &&
    operation !== 'clear-site' &&
    operation !== 'set-site-options'
  ) {
    return unchanged('invalid-operation');
  }

  const timestamp = Number.isFinite(now) ? now : Date.now();
  const finalize = (nextList: NormalizedConfig[]): ConfigMutationResult => {
    const finalConfigs = normalizeConfigs(nextList, limits);
    const finalConfig = finalConfigs.find((c) => c.urlPattern === urlPattern) || null;
    return { ok: true, reason: null, configs: finalConfigs, config: finalConfig, changed: true };
  };

  if (operation === 'clear-site') {
    const cleared = normalized.filter((cfg) => cfg.urlPattern !== urlPattern);
    return { ok: true, reason: null, configs: cleared, config: null, changed: cleared.length !== normalized.length };
  }

  const idx = normalized.findIndex((cfg) => cfg.urlPattern === urlPattern);
  const existingEntry = idx >= 0 ? normalized[idx] : undefined;

  if (operation === 'clear-selectors') {
    if (!existingEntry) return { ok: true, reason: null, configs: normalized, config: null, changed: false };
    if (existingEntry.selectors.length === 0) {
      return { ok: true, reason: null, configs: normalized, config: existingEntry, changed: false };
    }
    const next = normalized.slice();
    if (!existingEntry.scopeSelector) {
      next.splice(idx, 1);
    } else {
      next[idx] = { ...existingEntry, selectors: [], updatedAt: timestamp };
    }
    return finalize(next);
  }

  if (operation === 'set-site-options') {
    const hasScope = mutation.scopeSelector !== undefined;
    let parsedScope = '';
    if (hasScope) {
      if (mutation.scopeSelector === null || (typeof mutation.scopeSelector === 'string' && !mutation.scopeSelector.trim())) {
        parsedScope = '';
      } else {
        const validScope = normalizeScopeSelector(mutation.scopeSelector);
        if (!validScope) return unchanged('invalid-selector');
        parsedScope = validScope;
      }
    }
    if (!existingEntry) {
      const initScope = hasScope ? parsedScope : '';
      if (!initScope) return { ok: true, reason: null, configs: normalized, config: null, changed: false };
      return finalize(normalized.concat([{ urlPattern, selectors: [], scopeSelector: initScope, updatedAt: timestamp }]));
    }
    const prevScope = existingEntry.scopeSelector || '';
    const nextScope = hasScope ? parsedScope : prevScope;
    if (prevScope === nextScope) {
      return { ok: true, reason: null, configs: normalized, config: existingEntry, changed: false };
    }
    const next = normalized.slice();
    if (!nextScope && existingEntry.selectors.length === 0) {
      next.splice(idx, 1);
    } else {
      const updated: NormalizedConfig = { ...existingEntry, updatedAt: timestamp };
      if (nextScope) updated.scopeSelector = nextScope;
      else delete updated.scopeSelector;
      next[idx] = updated;
    }
    return finalize(next);
  }

  // operation === 'add-selector': sets the single primary CSS selector for this site
  const selector = normalizeCssSelector(mutation.selector);
  if (!selector) return unchanged('invalid-selector');

  const current: NormalizedConfig = existingEntry ?? { urlPattern, selectors: [], updatedAt: 0 };
  const nextConfig: NormalizedConfig = {
    ...current,
    urlPattern,
    selectors: [selector],
    updatedAt: timestamp,
  };
  if (mutation.scopeSelector !== undefined) {
    if (mutation.scopeSelector === null || (typeof mutation.scopeSelector === 'string' && !mutation.scopeSelector.trim())) {
      delete nextConfig.scopeSelector;
    } else {
      const addScope = normalizeScopeSelector(mutation.scopeSelector);
      if (!addScope) return unchanged('invalid-selector');
      nextConfig.scopeSelector = addScope;
    }
  }
  const next = normalized.slice();
  if (idx >= 0) next[idx] = nextConfig;
  else next.push(nextConfig);
  return finalize(next);
}

// --- UI state primitives ---

export interface NormalizedPosition {
  x: number;
  y: number;
  updatedAt?: number;
  anchorX?: 'left' | 'right';
  pinned?: boolean;
  listHidden?: boolean;
}

function normalizePosition(value: unknown): NormalizedPosition | null {
  if (!isPlainObject(value)) return null;
  const x = Number(value.x);
  const y = Number(value.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const result: NormalizedPosition = { x, y };
  const updatedAt = Number(value.updatedAt);
  if (Number.isFinite(updatedAt)) result.updatedAt = updatedAt;
  if (value.anchorX === 'left' || value.anchorX === 'right') result.anchorX = value.anchorX;
  if (typeof value.pinned === 'boolean') result.pinned = value.pinned;
  if (typeof value.listHidden === 'boolean') result.listHidden = value.listHidden;
  return result;
}

export function normalizeBadgePosMap(
  raw: unknown,
  maxKeys: number
): Record<string, NormalizedPosition> {
  const out: Record<string, NormalizedPosition> = {};
  if (!isPlainObject(raw)) return out;
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    const key = String(rawKey || '').trim();
    if (!key || key.length > 2048 || /\s/.test(key)) continue;
    const pos = normalizePosition(rawVal);
    if (!pos) continue;
    out[key] = pos;
  }
  pruneObjectToLimit(out, maxKeys);
  return out;
}

export function isSupportedBackupVersion(version: unknown): boolean {
  return version === undefined || version === BACKUP_SCHEMA_VERSION;
}

export function normalizePrefs(value: unknown) {
  const base = { ...DEFAULT_PREFS };
  if (!isPlainObject(value)) return base;
  if (value.theme === 'system' || value.theme === 'light' || value.theme === 'dark' || value.theme === 'auto') {
    base.theme = value.theme;
  }
  if (value.defaultSide === 'left' || value.defaultSide === 'right') {
    base.defaultSide = value.defaultSide;
  }
  const lvl = Number(value.maxHeadingLevel);
  if (Number.isFinite(lvl)) {
    base.maxHeadingLevel = Math.max(1, Math.min(6, Math.floor(lvl)));
  }
  const width = Number(value.panelWidth);
  if (Number.isFinite(width)) {
    base.panelWidth = Math.max(PANEL_WIDTH_MIN, Math.min(PANEL_WIDTH_MAX, Math.round(width)));
  }
  if (typeof value.promptsOnly === 'boolean') base.promptsOnly = value.promptsOnly;
  if (typeof value.defaultPinned === 'boolean') base.defaultPinned = value.defaultPinned;
  return base;
}

export function isSameOriginPattern(urlPattern: string, senderUrl: string): boolean {
  try {
    const trimmed = String(urlPattern || '').trim();
    if (!trimmed || trimmed.length > 512 || /\s/.test(trimmed)) return false;
    const parsed = new URL(senderUrl);
    if (!/^https?:$/.test(parsed.protocol)) return false;
    return trimmed.startsWith(`${parsed.origin}/`);
  } catch {
    return false;
  }
}

export interface UiStateValidationResult {
  ok: boolean;
  reason: string | null;
}

export function validateUiStateMutationSource(mutation: unknown, senderUrl: string): UiStateValidationResult {
  if (!isPlainObject(mutation)) return { ok: false, reason: 'bad-site' };
  try {
    const parsed = new URL(senderUrl);
    if (!/^https?:$/.test(parsed.protocol)) return { ok: false, reason: 'bad-site' };
    const expectedKey = mutation.operation === 'set-badge-position' ? parsed.host : '';
    return expectedKey && String(mutation.key || '').trim() === expectedKey
      ? { ok: true, reason: null }
      : { ok: false, reason: 'bad-site' };
  } catch {
    return { ok: false, reason: 'bad-site' };
  }
}

export interface UiStateMutationResult {
  ok: boolean;
  reason: string | null;
  map: Record<string, unknown>;
  value?: unknown;
}

export function applyUiStateMutation(currentMap: unknown, mutation: unknown, maxKeys: number): UiStateMutationResult {
  const map: Record<string, unknown> = isPlainObject(currentMap) ? { ...currentMap } : {};
  if (!isPlainObject(mutation)) return { ok: false, reason: 'invalid-mutation', map };
  const operation = mutation.operation;
  const key = String(mutation.key || '').trim();
  if (!key || key.length > 2048) return { ok: false, reason: 'invalid-key', map };

  if (operation !== 'set-badge-position') {
    return { ok: false, reason: 'invalid-operation', map };
  }
  const value = normalizePosition(mutation.value);
  if (!value) return { ok: false, reason: 'invalid-position', map };

  touchObjectKey(map, key, value);
  pruneObjectToLimit(map, maxKeys);
  return { ok: true, reason: null, map, value: map[key] };
}

// --- Shared helpers ---

export function originFromUrl(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

export function normalizeSide(side: unknown): 'left' | 'right' {
  return side === 'left' ? 'left' : 'right';
}
