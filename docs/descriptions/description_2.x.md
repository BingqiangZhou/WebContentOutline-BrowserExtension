# Web TOC Assistant / 网页目录助手

## 中文商店描述

### 网页目录助手 - 为长网页与任意 AI 对话自动生成可交互目录

快速浏览长文章、技术文档、AI 长对话和复杂网页。在需要的网站上点击一次工具栏图标即可开启：网页目录助手自动识别页面标题结构，并支持一键可视化拾取任意 AI 对话提问或自定义元素，生成跟随阅读位置的可交互目录。目录只出现在你开启过的网站上，纯本地运行，绝不打扰其他页面。

### Edge Dock 贴边导航

页面边缘的 Frosted Indigo 轻量工具条，实时导航不断线：

- **目录缩略预览**：收起时显示当前阅读位置附近的层级横线，标题层级越深，横线越短并向内缩进。
- **可靠滚动高亮追踪**：滚动页面时，缩略横线和展开目录同步高亮当前阅读章节，原生兼容整页滚动与 SPA / AI 对话内部滚动容器。
- **悬停展开、固定与最小化**：桌面端将鼠标移到缩略横线区域即可展开轻量目录卡片，移开自动收起；点击图钉按钮可常驻展开，或一键隐藏列表仅留单条边线。
- **单行快捷工具栏与自由调宽**：展开面板顶部集成左右侧切换、仅看自选筛选、显隐列表、上下拖拽、拾取元素、站点配置与固定，并支持拖拽内侧边缘自由调整面板宽度。
- **直接点击跳转与触屏支持**：不展开目录也可点击缩略横线直接跳转章节；触屏设备点击目录区域可切换展开与收起。
- **位置与状态记忆**：工具条可吸附在页面左侧或右侧，按网站记住停靠侧边、高度、固定及显隐状态。

### 核心功能

- **自动识别 H1–H6 与 ARIA 标题**：默认开箱即用，支持层级展开与折叠、最大标题深度设置，以及四层正文区域自动检测，智能过滤导航栏、侧边栏和页脚噪音。
- **一键可视化元素拾取（适配任意 AI 对话）**：无需硬编码站点列表，在 ChatGPT、Claude、Gemini、DeepSeek、Kimi、千问、豆包等任意 AI 对话或结构化网页上点击一条提问或标题，即可智能合成 CSS 选择器并自动匹配同类条目（支持键盘 `↑`/`↓` 微调父子层级、候选范围切换与实时预览）。
- **自定义条目与 H1–H6 子标题融合**：拾取的提问或自定义条目作为顶层目录展示并带有醒目标识，自动将下方页面 `H1–H6` 合并为子标题，并支持在顶部一键切换「仅看自选元素」。
- **可选对话 / 内容区域框选**：如页面存在侧边栏或页眉标题干扰，可在「站点配置」或拾取预览中框选目标容器，严格限定目录采集范围。
- **按网站手动开启**：默认不在任何网站运行，点击工具栏图标即可为当前网站开启或关闭，同源多标签自动同步，关闭后彻底移除页内 UI。
- **全局选项页与本地备份**：集中管理全局偏好（外观主题、默认停靠侧、最大标题层级、默认固定、默认仅看提问）、已启用站点与站点规则，支持本地 JSON 配置导出与导入。
- **动态内容更新与样式隔离**：自动适应单页应用、流式 AI 回复与持续加载页面，支持开放 Shadow DOM 与可见同源 iframe；所有界面挂载在 closed Shadow DOM 内，与宿主网页及其他扩展稳定共存。
- **多种外观主题**：支持跟随系统、浅色、深色，以及根据宿主网页背景明暗自动匹配的自适应主题。

### 适用场景

- 浏览和回顾任意平台的长篇 AI 对话记录
- 阅读 API 文档和开发指南
- 浏览长篇文章、博客和新闻专题
- 学习在线课程和分步教程
- 快速浏览研究论文与复杂网页
- 为标题结构不标准的网站建立专属目录规则

### 隐私优先

所有分析均在浏览器本地完成，零外部网络请求。扩展不会收集、存储或上传任何网页内容、浏览记录或个人信息。

### 开源地址

https://github.com/BingqiangZhou/WebContentOutline-BrowserExtension

---

## English Store Description

### Web TOC Assistant - Generate an Interactive Outline for Long Webpages & Any AI Chat

Quickly navigate long articles, technical documentation, AI chat conversations, and complex webpages. Click the toolbar icon once on a site you care about: Web TOC Assistant automatically builds a collapsible outline from page headings and lets you pick user prompts or custom items on any AI chat window in one click. The outline runs 100% locally and only appears on sites you enable — other pages are never touched.

### Edge Dock Navigation

A slim Frosted Indigo outline rail at the page edge keeps navigation one glance away:

- **Live outline preview**: Collapsed bars reflect nearby headings; deeper levels use shorter, indented bars.
- **Reliable active-section tracking**: Both the preview rail and expanded card highlight your current reading position as you scroll, across both window-scrolled documents and nested SPA or AI chat scroll containers.
- **Hover peek, pin, or minimize**: On desktop, hover the outline bars to expand the TOC card and move away to collapse; click Pin to keep it open while reading, or hide the list down to a single slim edge line.
- **Single-row toolbar & resizable width**: The panel header puts side switch, selected-only filter, hide/show list, vertical drag, Pick Element, Site Config, and Pin in one compact row, and lets you drag the inner edge to resize width.
- **Direct click & touch support**: Click any collapsed bar to jump straight to that section; on touch devices, tap the dock area to toggle the card.
- **Per-site position memory**: Docks to either page edge and remembers your side, vertical position, pinned state, and minimized state per site.

### Key Features

- **Automatic H1–H6 & ARIA headings**: On by default with collapsible hierarchy, configurable max heading depth, and 4-layer content-region detection that filters out navbars, sidebars, and footers.
- **1-click visual picking for any AI chat**: Works on ChatGPT, Claude, Gemini, DeepSeek, Kimi, Qwen, and any other AI chat or custom webpage with zero hardcoded site lists — click one prompt or heading to synthesize a smart CSS selector automatically (with `ArrowUp`/`ArrowDown` hierarchy stepping, candidate switching, and live preview).
- **Merged custom items & H1–H6 sub-headings**: Picked prompts or custom elements appear as top-level items with clear source markers, with page `H1–H6` headings nested cleanly underneath and a 1-click "Selected items only" toggle in the top bar.
- **Optional conversation / content area scoping**: Pick a conversation or article container in Site Config (or inside the picker preview) to strictly exclude unrelated sidebar or header headings.
- **Opt-in per site**: Off by default everywhere; one click on the toolbar icon toggles the current site, syncing across same-origin tabs and cleanly removing all UI when disabled.
- **Options page & local JSON backup**: Manage global preferences (theme, default dock side, max heading level, default pinned, prompts-only default), per-site activation, saved site rules, and local JSON export/import.
- **Live updates & isolated UI**: Refreshes automatically on SPAs, streaming AI replies, and dynamically loaded pages, with open Shadow DOM and same-origin iframe awareness; rendered inside a closed Shadow DOM so host-page CSS and other extensions never clash.
- **Flexible themes**: Choose Follow system, Light, Dark, or Match page (automatically adapts to the host page's background luminance).

### Great For

- Navigating long AI chat conversations on any platform
- Reading API references and developer guides
- Browsing long-form articles, blogs, and deep dives
- Following online courses and step-by-step tutorials
- Reviewing research papers and complex webpages
- Building custom outlines for non-standard site layouts

### Privacy First

All DOM analysis runs locally in your browser with zero outbound network requests. The extension never collects, transmits, or shares webpage content, browsing history, or personal data.

### Open Source

https://github.com/BingqiangZhou/WebContentOutline-BrowserExtension
