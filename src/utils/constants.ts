/** Storage keys in chrome.storage.local. */
export const STORAGE_KEYS = {
  TOC_CONFIGS: 'tocConfigs',
  SITE_ENABLE_MAP: 'tocSiteEnabledMap',
  BADGE_POS_MAP: 'tocBadgePosMap',
  TOC_PREFS: 'tocPrefs',
} as const;

export interface TocPrefs {
  theme: 'system' | 'light' | 'dark' | 'auto';
  defaultSide: 'left' | 'right';
  maxHeadingLevel: number;
  panelWidth: number;
  promptsOnly: boolean;
  defaultPinned: boolean;
}

export const DEFAULT_PREFS: TocPrefs = {
  theme: 'system',
  defaultSide: 'right',
  maxHeadingLevel: 6,
  panelWidth: 320,
  promptsOnly: false,
  defaultPinned: false,
};

export const PANEL_WIDTH_MIN = 220;
export const PANEL_WIDTH_MAX = 520;

/** Maximum allowed length for a single CSS selector expression. */
export const SELECTOR_EXPR_MAX_LENGTH = 2000;

/** Extension owner identifier used for DOM element ownership and cleanup. */
export const EXTENSION_OWNER = 'web-toc-assistant';

/** TOC building limits. */
export const TOC_TEXT_MAX_LEN = 200;
export const TOC_MAX_ITEMS = 400;
export const TOC_MAX_CANDIDATES = 1200;

/** Maximum entries per storage map / site config list before pruning. */
export const MAP_MAX_KEYS = 400;
export const MAX_CONFIG_SITES = 200;

/** Bounded open Shadow DOM traversal limits (shared by dom-utils and content-region). */
export const SHADOW_ROOT_MAX_DEPTH = 3;
export const SHADOW_ROOT_MAX_ROOTS = 50;

/** Backup export/import schema version and file size cap (1 MB). */
export const BACKUP_SCHEMA_VERSION = 1;
export const BACKUP_MAX_BYTES = 1024 * 1024;

/** Maximum depth when generating a CSS path selector. */
export const CSS_PATH_MAX_DEPTH = 20;

/** z-index for extension overlays above all host page content. */
export const MAX_Z_INDEX = 2147483647;

/** Scroll-to-element gap (px) below fixed headers. */
export const SCROLL_TOP_PADDING = 8;

/** Fixed-header height cache TTL (ms). */
export const HEADER_CACHE_TTL = 5000;
