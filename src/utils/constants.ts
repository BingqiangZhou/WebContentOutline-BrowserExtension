
/**
 * Storage keys
 */
export var STORAGE_KEYS = {
  TOC_CONFIGS: 'tocConfigs',
  SITE_ENABLE_MAP: 'tocSiteEnabledMap',
  BADGE_POS_MAP: 'tocBadgePosMap',
  TOC_PREFS: 'tocPrefs'
};

export interface TocPrefs {
  theme: 'system' | 'light' | 'dark' | 'auto';
  defaultSide: 'left' | 'right';
  maxHeadingLevel: number;
  panelWidth: number;
  promptsOnly: boolean;
  defaultPinned: boolean;
}

export var DEFAULT_PREFS: TocPrefs = {
  theme: 'system',
  defaultSide: 'right',
  maxHeadingLevel: 6,
  panelWidth: 320,
  promptsOnly: false,
  defaultPinned: false
};

export var PANEL_WIDTH_MIN = 220;
export var PANEL_WIDTH_MAX = 520;

/**
 * Maximum allowed length for a single selector expression (CSS or XPath).
 */
export var SELECTOR_EXPR_MAX_LENGTH = 2000;

/**
 * Extension owner identifier used for DOM element ownership and cleanup.
 */
export var EXTENSION_OWNER = 'web-toc-assistant';

/**
 * TOC building limits.
 */
export var TOC_TEXT_MAX_LEN = 200;
export var TOC_MAX_ITEMS = 400;
export var TOC_MAX_CANDIDATES = 1200;

/**
 * Maximum entries per storage map before pruning.
 */
export var MAP_MAX_KEYS = 400;

/**
 * Maximum depth when generating a CSS path selector.
 */
export var CSS_PATH_MAX_DEPTH = 20;

/**
 * z-index for extension overlays that must paint above all page content and
 * other extensions' overlays (translate/reader extensions, modal libraries).
 * Max signed 32-bit int — the highest value most browsers reliably honor.
 * Single source of truth: used by the shadow host (shadow-root.ts), the
 * element-picker highlight (element-picker.ts), and mirrored as the CSS
 * --toc-z-index var for shadow-internal UI (style.css).
 */
export var MAX_Z_INDEX = 2147483647;

/**
 * Scroll-to-element: gap (px) left between the top/header and the target so its
 * text sits just below the edge. Kept small so the heading lands at the top of
 * the visible area rather than far below it.
 */
export var SCROLL_TOP_PADDING = 8;

/**
 * Fixed-header height cache TTL (ms).
 */
export var HEADER_CACHE_TTL = 5000;
