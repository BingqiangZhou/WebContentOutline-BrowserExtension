---
name: description
description: Use when writing, updating, or generating store listing descriptions for Chrome Web Store or Edge Add-ons. Triggers on any mention of store descriptions, marketplace listings, extension descriptions for stores, or the description files in docs/descriptions/. Also use when the user mentions preparing store submission materials, updating what appears on the Chrome Web Store or Edge Add-ons page, or needs plain-text descriptions formatted for browser extension marketplaces — even if they don't explicitly say "store description." Also use when a store submission was rejected or flagged for metadata, keyword, or spam policy issues.
---

# Store Description

Write or update the browser extension's store listing description for Chrome Web Store and Edge Add-ons.

## Why This Skill Exists

Both stores only support **plain text** — no HTML, no Markdown. Pasting Markdown directly into the store form shows raw symbols like `**`, `###`, and `` ` `` to users, which looks broken and unprofessional. This skill maintains a Markdown source file (easy to edit and diff) and generates clean `.txt` files ready for copy-paste into store forms.

## Arguments

Optional version number (e.g., `1.0`). If omitted, read version from `package.json` and format as `{major}.{minor}.x`.

## File Layout

All files live in `docs/descriptions/`:

| File | Purpose |
|------|---------|
| `description_{version}.md` | Markdown source — the single source of truth to edit |
| `description_{version}_store_cn.txt` | Chinese plain text — paste into store form |
| `description_{version}_store_en.txt` | English plain text — paste into store form |

## Workflow

### Step 1 — Locate the Source

1. Determine version: use the argument, or read `package.json` → `{major}.{minor}.x`.
2. Check if `description_{version}.md` exists in `docs/descriptions/`.
3. If it exists → read it and understand the current structure.
4. If not → read the latest existing `description_*.md` as a starting reference.

### Step 2 — Write or Update Markdown Source

Edit a single file with **both** languages, separated by a `---` horizontal rule:

```
# Web TOC Assistant / 网页目录助手

## 中文商店描述
### 概述 / 新版界面 / 核心功能 / 适用场景 / 隐私与权限 / 开源地址
---

## English Store Description
### Overview / New Interface / Key Features / Great For / Privacy / Open Source
```

Writing guidelines:
- Start with an overview paragraph, then feature sections with `###`.
- Use `##` only for the two language separators — never for feature sections.
- Feature lists use `- **feature name**：description` format.
- Both languages should cover equivalent content but read naturally — adapt wording for each audience rather than translating literally.
- When updating an existing file, check `git log` for recent changes and only modify sections that actually changed.

### Step 3 — Generate Plain-Text Versions

Read `store-description-format-guide.md` in this skill directory for the full conversion rules and examples.

The core idea: strip all Markdown formatting and replace structural markers with plain-text equivalents (`★` for headings, `•` for list items, etc.). The guide explains every rule with before/after examples.

Split the output into two files:
- `_store_cn.txt` ← the Chinese section (between `## 中文商店描述` and `---`)
- `_store_en.txt` ← the English section (between `## English Store Description` and EOF)

### Step 4 — Finalize

1. Write all three files (`.md` source + two `.txt` outputs).
2. Run the policy check below (brand-name scan) before reporting.
3. Report what was written or changed.
4. Remind the user: open the `.txt` files, select all, copy-paste into the store's description field.

## Store Policy Rules (Rejection Causes)

Chrome Web Store rejects listings for metadata spam. These are hard requirements — violating them blocks the release.

- **No lists of third-party site or brand names.** Writing "works on <site A>, <site B>, <site C>…" is keyword stuffing (violation ID `Yellow Argon`). Describe the capability generically instead:
  - ✗ `Works on ChatGPT, Claude, Gemini, DeepSeek, Kimi, Qwen, and any other AI chat…`
  - ✓ `Works on any AI chat window or custom webpage with zero hardcoded site lists…`
  - ✗ `在 ChatGPT、Claude、Gemini、DeepSeek、Kimi、千问、豆包等任意 AI 对话…`
  - ✓ `在任意 AI 对话窗口或结构化网页上…`
- **The policy covers every piece of metadata**, not only the description: title, developer name, icon, screenshots, and promotional images. Store image copy lives in `branding/scripts/generate-intro-images.mjs` and `branding/scripts/generate-brand-assets.mjs` — keep brand lists out of that copy too, then regenerate (`npm run assets:intro`, `npm run assets:brand`).
- **Other spam patterns to avoid**: geographic location lists, the same keyword repeated unnaturally more than five times, and unattributed or anonymous user praise.
- **Real case**: the v2.0 submission (2026-12-21) was rejected for exactly this — the brand list inside the "1-click visual picking" bullet, in both the English and the zh_CN description.

## Listing Accuracy Rules

Metadata means the title, icon, description, screenshots, and everything else set in the developer dashboard. Reviewers compare it against what the extension actually does, and every rule below is a rejection cause.

- **Say only what ships** (`Red Nickel` / `Red Potassium` / `Red Silicon`, deceptive behavior). Every feature named in the description must exist and work in the submitted build. Never advertise unreleased or removed features; when a feature is dropped, remove it from the description in the same release.
- **Describe the whole behaviour.** Actions the listing never mentions are deceptive too — injected UI, page reads, and local storage all belong in the description.
- **No affiliation claims.** Never imply the extension is official, authorized, endorsed, or produced by another company or product, and never imitate another extension's name or icon.
- **Features must come from the extension itself** (`Yellow Potassium`, minimum functionality). A feature that is only a link to an external service does not count, and metadata must not be clickbait.
- **One clear purpose** (`Red Magnesium` / `Red Copper` / `Red Lithium`, single purpose). The listing must describe one specific, understandable purpose; unrelated features belong in separate extensions.
- **Complete, meaningful metadata** (`Yellow Zinc`). The description explains what the extension does and lists its major features; the title and screenshots must be meaningful too.
- **Privacy policy goes in the dashboard field** (`Purple Lithium`), not in the description — a policy link pasted into the description does not satisfy the requirement. Privacy statements inside the description must stay true: "no network requests" is only allowed while the build makes none.
- **Disclose data collection and monetization** (`Purple Nickel`, `Grey Titanium`). Data collection unrelated to the listed features needs prominent disclosure in the listing plus user consent; affiliate links, codes, or cookies must be disclosed in the listing and in the UI before install.
- **No install manipulation** (`Red Zinc`, `Yellow Nickel`). No misleading calls to action, no hidden metadata, no bundled products, no incentivized reviews, ratings, or installs.

## Field Limits & Image Rules

- Manifest `name` is limited to 75 characters and `description` to 132 characters, both plain text. They come from `public/_locales/*/messages.json` and count as store metadata, so the brand-name scan covers them too.
- Edge Add-ons requires a description of 250–10,000 characters per language.
- Screenshots: 1–5 images, 1280×800 (or 640×400), square corners, full-bleed, showing the real current UI.
- Promo tiles: 440×280 is required and the 1400×560 marquee is optional; tiles are not localized, so avoid text or target the largest locale. If an image uses Google marks, follow the branding guidelines.
- Promo images are reviewed separately, and a rejected tile silently does not appear in the store. Check the review status on the listing's edit page after uploading.

## Policy Check Before Reporting

1. Scan `docs/descriptions/`, `public/_locales/*/messages.json`, and the branding script copy for third-party brand names (for example `ChatGPT|Claude|Gemini|DeepSeek|Kimi|Qwen|千问|豆包`); there must be zero matches.
2. Confirm every feature named in the description exists in the build being submitted, and that no behaviour is missing from it — check `git log` / `CHANGELOG.md` for what changed since the last submission.
3. If image copy changed, regenerate the images and look at them — the reviewer sees the assets uploaded in the dashboard, so replaced images must be re-uploaded there.

## Common Mistakes

- **Pasting Markdown into store fields** — raw `**`, `###`, `` ` `` display literally to users. Always use the generated `.txt` files.
- **Including developer content** — installation instructions, build commands, and architecture details don't belong in store descriptions. These are for end users.
- **Outdated features** — before updating, check `git log` to see what actually changed. Don't carry forward descriptions of removed features.
- **Literal translation** — Chinese and English readers have different expectations for tone and structure. Adapt naturally for each audience.
