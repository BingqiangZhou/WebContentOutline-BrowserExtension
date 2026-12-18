import { defineConfig } from 'wxt';
import { execSync } from 'node:child_process';

// Branch-aware zip suffix: non-main/HEAD branches get a hyphenated suffix
// so dev builds don't overwrite release artifacts at the same version.
let zipBranchSuffix = '';
try {
  const branch = execSync('git rev-parse --abbrev-ref HEAD', { encoding: 'utf8' }).trim();
  if (branch && branch !== 'main' && branch !== 'HEAD') {
    zipBranchSuffix = `-${branch.replace(/[/\\]/g, '-')}`;
  }
} catch {}

// Browser suffix when building a non-Chrome target (e.g. `wxt zip -b firefox`)
// so Firefox zips never overwrite Chrome release archives.
const browserArgIdx = process.argv.findIndex((a) => a === '-b' || a === '--browser');
const targetBrowser = browserArgIdx >= 0 ? (process.argv[browserArgIdx + 1] || '') : '';
const zipBrowserSuffix = targetBrowser && targetBrowser !== 'chrome' ? `-${targetBrowser}` : '';

const disabledIcon = {
  16: 'icons/png/toc-disabled-16.png',
  32: 'icons/png/toc-disabled-32.png',
  48: 'icons/png/toc-disabled-48.png',
  128: 'icons/png/toc-disabled-128.png',
};

export default defineConfig({
  manifestVersion: 3,
  manifest: ({ browser }) => ({
    name: '__MSG_extensionName__',
    description: '__MSG_extensionDescription__',
    default_locale: 'en',
    // MV3 service worker + scripting baseline. Chromium targets declare
    // minimum_chrome_version (102+ covers Chrome & Edge); Firefox uses Gecko's
    // browser_specific_settings (109+ is Firefox's MV3 + action + scripting
    // baseline, plus AMO's zero-telemetry data_collection_permissions).
    ...(browser === 'firefox'
      ? {
          browser_specific_settings: {
            gecko: {
              id: 'web-toc-assistant@webtoc.dev',
              strict_min_version: '109.0',
              data_collection_permissions: {
                required: ['none'],
              },
            },
          },
        }
      : {
          minimum_chrome_version: '102',
        }),
    // No "tabs" permission: host_permissions (http/https) below already make
    // tab.url visible in tabs.query/get and tab events for exactly the http(s)
    // tabs the extension acts on, and tabs.sendMessage / scripting.executeScript
    // need no tabs grant — so "tabs" was redundant and only added store-review
    // friction.
    permissions: ['storage', 'scripting'],
    // Host access is REQUIRED: granted at install time so the TOC can read and
    // inject into any page the user enables it on, with no per-site permission
    // prompt and no per-origin grant to lose. (Previously optional per-origin;
    // reverted for reliability — the per-origin grant was a root cause of the
    // extension silently not appearing on enabled sites.)
    host_permissions: ['http://*/*', 'https://*/*'],
    icons: disabledIcon,
    action: {
      default_title: '__MSG_browserActionTitle__',
      default_icon: disabledIcon,
    },
    // `_execute_action` is the browser's own name for "click the toolbar icon":
    // it toggles the TOC for the current site. `toggle-panel` opens the outline
    // with the filter box focused. Both can be rebound in the browser's
    // extension-shortcuts settings.
    commands: {
      _execute_action: {
        suggested_key: { default: 'Alt+Shift+T' },
        description: '__MSG_commandToggleSite__',
      },
      'toggle-panel': {
        suggested_key: { default: 'Alt+Shift+O' },
        description: '__MSG_commandTogglePanel__',
      },
    },
  }),
  zip: {
    artifactTemplate: `webtoc-assistant-v{{version}}${zipBrowserSuffix}${zipBranchSuffix}.zip`,
  },
  hooks: {
    'build:manifestGenerated': (wxt, manifest) => {
      // The content script uses registration: 'runtime' (injected dynamically
      // via scripting.executeScript), so WXT must not emit a static
      // content_scripts block. It may still emit an empty array, so strip it.
      if (Array.isArray(manifest.content_scripts) && manifest.content_scripts.length === 0) {
        delete manifest.content_scripts;
      }
      // Firefox warns on Chromium's `use_dynamic_url` key in web_accessible_resources.
      if (wxt.config.browser === 'firefox' && Array.isArray(manifest.web_accessible_resources)) {
        for (const entry of manifest.web_accessible_resources) {
          if (entry && typeof entry === 'object' && 'use_dynamic_url' in entry) {
            delete (entry as Record<string, unknown>).use_dynamic_url;
          }
        }
      }
    },
  },
});
