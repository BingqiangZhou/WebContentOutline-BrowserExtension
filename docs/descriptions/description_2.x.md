# Web TOC Assistant / 网页目录助手

## 中文商店描述

### 网页目录助手 - 为长网页与 AI 对话自动生成可交互目录

快速浏览长文章、技术文档、AI 长对话和复杂网页。在需要的网站上点击一次工具栏图标即可开启：网页目录助手自动分析页面标题与对话结构，生成跟随阅读位置的可交互目录，让你随时跳转到目标章节。目录只出现在你开启过的网站上，不会打扰其他页面。

### Edge Dock 贴边导航

页面边缘的轻量工具条，实时导航不断线：

- **目录缩略预览**：收起时显示当前阅读位置附近的层级横线，标题层级越深，横线越短并向内缩进。
- **当前章节高亮**：滚动页面时，缩略横线和展开目录同步高亮正在阅读的章节，并自动滚入视野。
- **悬停展开与固定**：桌面端将鼠标移到缩略横线区域即可展开轻量目录卡片，移开自动收起；点击顶部工具栏固定按钮可保持常驻展开，或一键隐藏列表仅留单条边线。
- **面板快捷工具栏与调宽**：展开面板顶部集成固定、显隐列表、筛选、左右侧切换、拖拽移动、拾取元素、站点配置与刷新，并支持拖拽边缘自由调整面板宽度。
- **直接点击跳转**：不展开目录也可以点击缩略横线，直接跳转到对应章节。
- **触屏设备支持**：在触屏设备上点击目录区域，可临时切换展开和收起状态。
- **位置与状态记忆**：工具条可吸附在页面左侧或右侧，按网站记住停靠侧边、高度及固定状态。

### 核心功能

- **自动生成可折叠目录**：默认识别网页中的 `h1-h6` 标题，支持按层级展开与折叠子目录，并可设置最大显示层级。
- **自动内容区域检测**：智能识别页面主要内容区域，过滤导航栏、侧边栏和页脚干扰。
- **主流 AI 对话目录**：自动识别 ChatGPT、Claude、Gemini、DeepSeek、Kimi、Perplexity、Grok、Mistral、NotebookLM、千问（Qwen）、豆包、腾讯元宝、智谱清言（ChatGLM / Z.ai）、Poe、Google AI Studio、Agnes 等 AI 对话页面，按对话轮次生成目录，并支持一键切换“仅看我的提问”。
- **目录来源标识**：用户提问与自定义选择器的目录项带有醒目标识，层次一目了然。
- **增强可视化元素拾取**：直接在网页上点击目标元素创建规则，支持键盘上下键微调层级、一键匹配同类元素、实时预览匹配结果，并可选择同时合并页面 `h1-h6` 子标题。
- **CSS 与 XPath 选择器**：支持可视化拾取或在选项页手动添加 CSS / XPath 规则，适配结构不标准的网页。
- **按网站手动开启**：默认不在任何网站运行，点击工具栏图标即可为当前网站开启或关闭；访问未开启的已知 AI 对话站点时图标显示 `+` 提示。
- **全局选项页与备份恢复**：集中管理站点启用状态、一键开启常用 AI 对话站、自定义全局偏好（主题、默认侧边、最大标题层级、默认固定等），并支持本地 JSON 配置导出与导入。
- **动态内容更新**：网页内容变化后自动更新目录，适合单页应用、流式回复和持续加载页面；基于 closed Shadow DOM 隔离样式，与翻译、阅读等扩展稳定共存。
- **多种主题模式**：支持跟随系统、浅色、深色，以及根据宿主网页背景明暗自动匹配的自适应主题。

### 适用场景

- 浏览和回顾长篇 AI 对话记录
- 阅读 API 文档和开发指南
- 浏览长篇文章、博客和新闻专题
- 学习在线课程和分步教程
- 快速浏览研究文章与复杂网页
- 为标题结构不标准的网站建立专属目录规则

### 隐私优先

所有分析均在浏览器本地完成。扩展不会将网页内容、浏览记录或个人信息发送到任何服务器。

### 开源地址

https://github.com/BingqiangZhou/WebContentOutline-BrowserExtension

---

## English Store Description

### Web TOC Assistant - Generate an Interactive Outline for Long Webpages & AI Chats

Quickly navigate long articles, documentation, AI chat conversations, and complex webpages. Click the toolbar icon once on a site you care about, and Web TOC Assistant analyzes its heading or conversation structure to build an interactive outline that tracks your reading position, letting you jump to any section instantly. The outline only appears on sites you enable — other pages are never touched.

### Edge Dock Navigation

A slim toolbar at the page edge provides live navigation as you read:

- **Live outline preview**: Collapsed bars show nearby headings; deeper levels use shorter, indented bars.
- **Active section tracking**: Both the preview and expanded TOC highlight your current reading position as you scroll and keep the active item in view.
- **Hover-to-expand, pin, or minimize**: On desktop, hover over the outline bars to open the TOC card and move away to collapse; click Pin in the top toolbar to keep it open while reading, or hide the list down to a single slim edge line.
- **Direct top toolbar & resizable width**: The expanded panel puts pin, hide/show list, filter, side switch, vertical drag, element picker, site config, and refresh in one compact bar, and lets you drag the panel edge to resize its width.
- **Direct collapsed navigation**: Click any outline bar to jump directly to that section.
- **Touch support**: On touch devices, tap the dock area to toggle the expanded card.
- **Per-site position memory**: Dock snaps to either page edge and remembers your side, vertical position, and pinned state per site.

### Key Features

- **Automatic collapsible TOC**: Detects standard `h1-h6` headings with collapsible hierarchy and configurable maximum heading depth.
- **Content region detection**: Intelligently identifies the main content area, filtering out navigation, sidebar, and footer noise.
- **AI chatbot conversation TOC**: Automatically detects ChatGPT, Claude, Gemini, DeepSeek, Kimi, Perplexity, Grok, Mistral, NotebookLM, Qwen, Doubao, Yuanbao, ChatGLM / Z.ai, Poe, Google AI Studio, Agnes, and more, generating turn-based outlines with a one-click prompts-only filter.
- **Source indicators**: Distinct markers separate user prompts and custom selector items at a glance.
- **Enhanced visual element picker**: Click any page element to create custom rules, adjust parent/child target with ArrowUp/ArrowDown, toggle exact vs. similar matching, preview matches live, and optionally merge page `h1-h6` sub-headings.
- **CSS and XPath selectors**: Pick elements visually on the page or add CSS/XPath rules manually on the Options page for non-standard layouts.
- **Opt-in per site**: Off by default; one click on the toolbar icon turns it on for the current site, and known AI chat sites show a subtle `+` badge when not yet enabled.
- **Options page & JSON backup**: Manage per-site activation, one-click enable AI chat sites, customize global preferences (theme, default side, max heading level, default pinned, prompts-only), and export/import local JSON backups.
- **Dynamic content updates**: Refreshes automatically on SPAs, streaming AI replies, and dynamically loaded pages; isolated in a closed Shadow DOM so it coexists cleanly with translation and reader extensions.
- **Flexible themes**: Choose Follow system, Light, Dark, or Match page (automatically adapts to the host page's background luminance).

### Great For

- Navigating long AI chatbot conversations
- API references and developer guides
- Long-form articles, blogs, and news features
- Online courses and step-by-step tutorials
- Research articles and complex webpages
- Websites that need custom outline rules

### Privacy First

All analysis happens locally in your browser. The extension never sends webpage content, browsing history, or personal information to any server.

### Open Source

https://github.com/BingqiangZhou/WebContentOutline-BrowserExtension
