// Shared message protocol between the background service worker, content script, and options page.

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
  type: 'css';
  expr: string;
}

export type TocRequest =
  | { type: typeof TOC_MESSAGE.PING }
  | { type: typeof TOC_MESSAGE.ENSURE_ICON }
  | { type: typeof TOC_MESSAGE.UPDATE_ENABLED; enabled: boolean; userAction?: boolean }
  | { type: typeof TOC_MESSAGE.PERSIST_ACTIVE_STATE; enabled: boolean; origin: string }
  | { type: typeof TOC_MESSAGE.REMOVE_SITE_ENABLED; origin: string }
  | {
      type: typeof TOC_MESSAGE.MUTATE_CONFIG;
      operation: 'add-selector' | 'clear-selectors' | 'clear-site' | 'set-site-options';
      urlPattern: string;
      selector?: SelectorPayload;
      scopeSelector?: string | null;
    }
  | {
      type: typeof TOC_MESSAGE.MUTATE_UI_STATE;
      operation: 'set-badge-position';
      key: string;
      value: unknown;
    }
  | {
      type: typeof TOC_MESSAGE.MUTATE_PREFS;
      patch: Record<string, unknown>;
    }
  | {
      type: typeof TOC_MESSAGE.IMPORT_DATA;
      data: Record<string, unknown>;
    };
