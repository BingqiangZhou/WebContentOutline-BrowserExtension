# Web TOC Assistant Brand Assets

Generated with `npm run assets:brand` and `npm run assets:intro`.

## Design System

All promotional assets use a consistent indigo-themed design language:

- **Primary**: Indigo (`#4F46E5` / `#6366F1`) with Violet (`#7C3AED`) and accent colors — Emerald (`#10B981`), Amber (`#F59E0B`), Rose (`#E11D48`)
- **Background**: Light gradient from `#F6F7FF` to `#E9EDFC`; saturated indigo gradient with soft glow shapes for the tiles
- **Typography**: Chinese art uses **Microsoft YaHei** (Regular / Bold, one family for CJK + Latin); English art uses **Segoe UI**. Do not list a Latin-only font first in Chinese art — resvg resolves fonts per family, not per glyph, and falls back to an arbitrary thin CJK font. Only the 400 and 700 weights exist for YaHei.
- **Mock UI**: Every image shows the same realistic documentation page and the real Edge Dock panel (single-row toolbar, collapse chevrons, real heading text) — shared by `branding/scripts/brand-common.mjs`
- **Cards**: White with subtle drop shadows, rounded corners
- **Brand icon**: Document outline mark re-colored in indigo for promotional materials

## Icon System

- Direction: transparent document outline mark that mirrors the Edge Dock collapsed bars.
- Enabled state: white document fill with `#202124` foreground.
- Disabled state: transparent document fill with `#737373` foreground.
- The mark shape stays identical across states; state is communicated by the document fill and foreground tone.

## Files

### Brand Marks

- `web-toc-assistant-mark-enabled.svg` and `web-toc-assistant-mark-disabled.svg`: master brand marks (512×512).

### Chrome Web Store Promotional Tiles

- `chrome-web-store-small-promo-en.png` and `chrome-web-store-small-promo-zh-CN.png`: 440×280 small promotional tiles.
- `chrome-web-store-marquee-en.png` and `chrome-web-store-marquee-zh-CN.png`: 1400×560 marquee tiles.

### Store Screenshots

- `store-screenshot-cover-en.png` and `store-screenshot-cover-zh-CN.png`: 1280×800 bilingual screenshot cover images with browser mockup and Edge Dock panel preview.
- `store-extension-intro-en.png` and `store-extension-intro-zh-CN.png`: 1280×800 bilingual full-extension intro cover images (user-designed).

### Historical Assets

Pre-1.0 (`0.x`) and earlier `1.x` promotional PNGs were removed from the working tree to keep the repository lean and remain available in git history.

## Extension Runtime Icons

The extension runtime icon paths in `wxt.config.ts` remain unchanged. Regenerated icon sources are written under `icons/`, then mirrored into `public/icons/` for WXT packaging.
