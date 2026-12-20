
// Shared message protocol between the background service worker and the content
// script. Previously these discriminant strings were duplicated as raw literals
// across 4 files / 16 sites with everything typed `any` — a typo'd type or
// payload field failed silently at runtime. Centralizing the constants + a
// discriminated union gives compile-time protection on both ends.
//
// WXT bundles this ESM module into both the background and content entrypoints,
// the same way it bundles `primitives.ts`. Use the `.js` import specifier in
// source per the project's WXT/ESM convention.

export const TOC_MESSAGE = {
  PING: 'toc:ping',
  ENSURE_ICON: 'toc:ensureIcon',
  UPDATE_ENABLED: 'toc:updateEnabled',
  PERSIST_ACTIVE_STATE: 'toc:persistActiveState',
  REMOVE_SITE_ENABLED: 'toc:removeSiteEnabled',
  MUTATE_CONFIG: 'toc:mutateConfig',
  MUTATE_UI_STATE: 'toc:mutateUiState',
  MUTATE_PREFS: 'toc:mutatePrefs',
  IMPORT_DATA: 'toc:importData',
} as const;

export type TocMessageType = (typeof TOC_MESSAGE)[keyof typeof TOC_MESSAGE];

export interface SelectorPayload {
  type: string;
  expr: string;
}

// Request envelope: background ↔ content script. The `type` field discriminates
// the payload shape on both the send and receive sides.
export type TocRequest =
  // Background → content: liveness probe before injecting the content script.
  | { type: typeof TOC_MESSAGE.PING }
  // Content → background: ask the SW to refresh this tab's action icon.
  | { type: typeof TOC_MESSAGE.ENSURE_ICON }
  // Background → content: broadcast the new per-origin enabled state (cross-tab).
  // `userAction` is true only on the tab where the user just clicked the toolbar icon.
  | { type: typeof TOC_MESSAGE.UPDATE_ENABLED; enabled: boolean; userAction?: boolean }
  // The in-page "Close TOC" menu entry (content script) or the options page →
  // background: persist the per-origin enabled state.
  | { type: typeof TOC_MESSAGE.PERSIST_ACTIVE_STATE; enabled: boolean; origin: string }
  // Options page → background: delete a site entry from tocSiteEnabledMap.
  | { type: typeof TOC_MESSAGE.REMOVE_SITE_ENABLED; origin: string }
  // The in-page config dialog (content script) or the options page → background:
  // add/remove a selector, update site options, or clear a site's config.
  | {
      type: typeof TOC_MESSAGE.MUTATE_CONFIG;
      operation: 'add-selector' | 'remove-selector' | 'clear-site' | 'set-site-options';
      urlPattern: string;
      selector?: SelectorPayload;
      replace?: boolean;
      includeHeadings?: boolean;
      assistantSelector?: string | null;
    }
  // Content → background: persist UI state (e.g. badge/dock position & pinned state per host).
  | {
      type: typeof TOC_MESSAGE.MUTATE_UI_STATE;
      operation: 'set-badge-position';
      key: string;
      value: unknown;
    }
  // Options page or content script → background: merge global user preferences.
  | {
      type: typeof TOC_MESSAGE.MUTATE_PREFS;
      patch: Record<string, unknown>;
    }
  // Options page → background: import backup JSON (sites, configs, prefs).
  | {
      type: typeof TOC_MESSAGE.IMPORT_DATA;
      data: Record<string, unknown>;
    };
