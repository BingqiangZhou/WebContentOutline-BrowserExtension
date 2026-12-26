import { STORAGE_KEYS, MAP_MAX_KEYS, MAX_CONFIG_SITES, DEFAULT_PREFS, type TocPrefs } from './constants.js';
import { isPlainObject, isExtensionContextInvalidated, isValidCssSelector, debug } from './core-utils.js';
import {
  pruneObjectToLimit,
  normalizeConfigs,
  normalizePrefs,
  type NormalizedConfig,
  type NormalizedPosition,
} from '../shared/primitives.js';
import { TOC_MESSAGE, type TocRequest } from '../shared/messages.js';

export type BadgePos = NormalizedPosition;

function normalizeStoredConfigs(value: unknown): NormalizedConfig[] {
  const configs = normalizeConfigs(value, { maxSites: MAX_CONFIG_SITES, maxSelectorsPerSite: 1 });
  return configs.map((cfg) => {
    const selectors = cfg.selectors.filter((sel) => isValidCssSelector(sel.expr));
    const scopeSelector = cfg.scopeSelector && isValidCssSelector(cfg.scopeSelector) ? cfg.scopeSelector : undefined;
    const next: NormalizedConfig = { urlPattern: cfg.urlPattern, selectors, updatedAt: cfg.updatedAt };
    if (scopeSelector) next.scopeSelector = scopeSelector;
    return next;
  });
}

function validateStorageValue(key: string, value: unknown): boolean {
  if (key === STORAGE_KEYS.TOC_CONFIGS) return Array.isArray(value);
  if (key === STORAGE_KEYS.SITE_ENABLE_MAP || key === STORAGE_KEYS.BADGE_POS_MAP || key === STORAGE_KEYS.TOC_PREFS) {
    return isPlainObject(value);
  }
  return true;
}

function normalizeStorageValue(key: string, value: unknown): unknown {
  if (key === STORAGE_KEYS.TOC_CONFIGS) return normalizeStoredConfigs(value);
  if (key === STORAGE_KEYS.TOC_PREFS) return normalizePrefs(value);
  if (key === STORAGE_KEYS.SITE_ENABLE_MAP || key === STORAGE_KEYS.BADGE_POS_MAP) {
    const map = isPlainObject(value) ? { ...value } : {};
    return pruneObjectToLimit(map, MAP_MAX_KEYS);
  }
  return value;
}

async function getStorage<T>(key: string, fallback: T): Promise<T> {
  if (isExtensionContextInvalidated()) return fallback;
  try {
    const res = await chrome.storage.local.get([key]);
    const value = res[key];
    if (value !== undefined && validateStorageValue(key, value)) {
      return normalizeStorageValue(key, value) as T;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function getConfigs(): Promise<NormalizedConfig[]> {
  return getStorage<NormalizedConfig[]>(STORAGE_KEYS.TOC_CONFIGS, []);
}

export function getEnabledMap(): Promise<Record<string, boolean>> {
  return getStorage<Record<string, boolean>>(STORAGE_KEYS.SITE_ENABLE_MAP, {});
}

export function getBadgePosMap(): Promise<Record<string, BadgePos>> {
  return getStorage<Record<string, BadgePos>>(STORAGE_KEYS.BADGE_POS_MAP, {});
}

export function getPrefs(): Promise<TocPrefs> {
  return getStorage<TocPrefs>(STORAGE_KEYS.TOC_PREFS, { ...DEFAULT_PREFS });
}

export async function getBadgePosByHost(host: string): Promise<BadgePos | null> {
  const map = await getBadgePosMap();
  return (map && map[host]) || null;
}

export async function setBadgePosByHost(
  host: string,
  pos: { x: number; y: number; anchorX?: string; pinned?: boolean; listHidden?: boolean; updatedAt?: number }
): Promise<BadgePos | null> {
  if (!host || !pos) return null;

  const enriched: BadgePos = {
    x: Number(pos.x),
    y: Number(pos.y),
    updatedAt: typeof pos.updatedAt === 'number' ? pos.updatedAt : Date.now(),
  };
  if (pos.anchorX === 'left' || pos.anchorX === 'right') enriched.anchorX = pos.anchorX;
  if (typeof pos.pinned === 'boolean') enriched.pinned = pos.pinned;
  if (typeof pos.listHidden === 'boolean') enriched.listHidden = pos.listHidden;

  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      const response = (await chrome.runtime.sendMessage({
        type: TOC_MESSAGE.MUTATE_UI_STATE,
        operation: 'set-badge-position',
        key: host,
        value: enriched,
      } satisfies TocRequest)) as { ok?: boolean; value?: BadgePos } | undefined;
      return response?.ok ? (response.value ?? null) : null;
    }
  } catch (e) {
    debug('[toc] setBadgePosByHost failed:', e);
  }
  return null;
}
