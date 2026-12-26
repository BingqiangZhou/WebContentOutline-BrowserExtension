# 网页目录助手 / Web TOC Assistant

[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Chrome Extension](https://img.shields.io/badge/Chrome-Extension-green.svg)](https://chromewebstore.google.com/detail/fnicpbioofepnfgpdhggjmhjalogbgcn)
[![Edge Extension](https://img.shields.io/badge/Edge-Extension-blue.svg)](https://microsoftedge.microsoft.com/addons/detail/jejjhfkmfdlccdbifpihkepaabcdlijc)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-green.svg)](https://developer.chrome.com/docs/extensions/mv3/)

[English](README.md) | **[中文](README_CN.md)**

为**任意长网页**和**任意 AI 对话窗口**自动生成交互式浮动目录——面向 Chrome & Edge（MV3），纯本地运行、零数据上传、按站点手动开启。

<p align="left">
  <img src="branding/assets/store-extension-intro-zh-CN.png" alt="网页目录助手" width="800"/>
</p>

## 🎬 快速上手视频

40 秒产品演示，带讲解配音（AI 合成旁白）。

https://github.com/user-attachments/assets/26658c09-fe69-4454-9b9e-f00490ebbfcb

## ✨ 核心功能

### 🎯 三支柱智能目录生成
- **默认自动识别 H1–H6 与 ARIA 标题**：开箱即用，支持层级折叠、最大标题深度设置以及四层正文区域自动检测，过滤导航栏、侧边栏和页脚噪音。
- **一键可视化元素拾取**：无需硬编码站点适配表，任意 AI 对话或结构化网页点击一条提问/标题即可智能合成 CSS 选择器，自动匹配同类条目并将页面 H1–H6 作为子标题合并展示（支持顶部一键切换「仅显示已选项目」）。
- **可选区域范围限定**：在「站点配置」或拾取确认弹窗中直接框选对话/正文容器，彻底排除侧边栏或页眉中的无关标题。
- **可见性与 Shadow DOM 感知**：自动过滤隐藏、零尺寸及溢出裁剪元素；支持遍历开放 Shadow DOM 与可见同源 iframe（内容脚本仅注入顶层页面，不支持跨域 iframe 及 `chrome://`、`edge://`、应用商店等浏览器内置受限页面）。
- **实时动态更新**：MutationObserver 防抖重建（常规 400ms，流式生成 1200ms）+ 3 秒最大等待上限、Chromium Navigation API SPA 路由监听以及自恢复熔断机制。

### 📍 清爽的 Frosted Indigo 界面
- **Closed Shadow DOM 隔离**：所有页内 UI 挂载在封闭 Shadow DOM 中，与宿主页面样式和脚本完全隔离。
- **贴边缩略图与实时预览**：停靠在页面左/右边缘的极简目录横线，实时高亮当前阅读位置，点击横线可直接跳转。
- **悬停展开、固定与最小化**：悬停展开目录面板、一键固定常驻阅读，或最小化隐藏列表为单条边线。
- **自由调宽与自适应主题**：拖拽内侧边缘调整面板宽度；支持跟随系统、浅色、深色以及自动匹配网页亮度主题。
- **可靠滚动高亮追踪**：基于实时几何位置的追踪引擎，原生兼容整页滚动与 SPA/AI 聊天内部滚动容器，点击跳转时自动导航锁定防抖动。

### 🌐 按站点手动开启与选项页
- **按站点手动开启**：默认不打扰任何网页，点击工具栏图标即可为当前站点开启（同源多标签自动同步；关闭后彻底移除 Shadow Host）。
- **全局选项与本地备份**：在扩展选项页集中管理全局偏好、已启用站点、站点规则，以及本地 JSON 导出/导入备份。

## 🚀 安装使用

### 方法一：从应用商店安装（推荐）
1. **Chrome 浏览器**：访问 [Chrome 网上应用店](https://chromewebstore.google.com/detail/fnicpbioofepnfgpdhggjmhjalogbgcn)
2. **Edge 浏览器**：访问 [Microsoft Edge 加载项](https://microsoftedge.microsoft.com/addons/detail/jejjhfkmfdlccdbifpihkepaabcdlijc)
3. 点击「添加至 Chrome/Edge」，访问任意网页后点击工具栏图标即可为该站点开启。

### 方法二：加载已解压的扩展程序（开发者模式）
1. 克隆或下载仓库并运行 `npm install`
2. 运行 `npm run build`（自动执行 ESLint、TypeScript 校验、Vitest 单元测试与 WXT Chromium MV3 构建，产物输出至 `.output/chrome-mv3`）
3. 打开 `chrome://extensions/` 或 `edge://extensions/`，开启**开发人员模式**，点击**加载已解压的扩展程序**并选择 `.output/chrome-mv3`

### 基本操作
1. **启用/禁用**：在任意 `http(s)` 网页点击工具栏图标即可为当前站点切换开关。
2. **快速导航**：悬停贴边横线展开目录，点击目录项平滑跳转，或点击图钉图标固定常驻展开。
3. **拾取元素（AI 对话与自定义页面）**：点击面板顶部准星图标 → 点击一条提问或自定义标题（支持 `ArrowUp`/`ArrowDown` 微调层级，`Esc` 或右键取消）→ 实时预览匹配结果并保存。
4. **站点配置**：点击面板顶部配置图标，可重新拾取自定义项、框选/清除对话区域范围，或一键清空站点规则。

## 🛠️ 架构与开发

```
├── wxt.config.ts               # WXT Chromium MV3 配置（最低 Chrome/Edge 102+）
├── entrypoints/                # 轻量 WXT 入口封装
│   ├── background.ts           # → src/background.ts
│   ├── options/                # → src/options.ts + index.html + style.css
│   └── toc.content/            # → src/content.ts + style.css（运行时动态注入）
├── src/
│   ├── background.ts           # 站点状态管理、动态注入、串行化存储写入
│   ├── content.ts              # 内容脚本启动与生命周期保护
│   ├── options.ts              # 选项页逻辑
│   ├── shared/                 # messages.ts（TOC_MESSAGE）、primitives.ts（存储/配置标准化）
│   ├── core/                   # toc-app、config-manager、rebuild-scheduler、dom-watcher、url-monitor、active-item-tracker、nav-lock
│   ├── ui/                     # shadow-root、edge-dock、floating-panel、element-picker、overlay-dialog
│   └── utils/                  # toc-builder、content-region、smart-selector、css-selector、dom-utils、core-utils、storage、chat-signals、drag-helper、toast、constants
├── public/                     # 运行时图标与 _locales（en / zh_CN）单一来源
├── branding/                   # 图标与商店宣传图生成脚本及素材
├── checks/                     # 原生 Vitest TypeScript 单元测试套件
└── tests/browser-smoke/        # Playwright/CDP 真实浏览器 MV3 冒烟测试
```

### 常用命令
- `npm run dev` / `npm run dev:edge` — 启动 WXT 开发模式
- `npm run lint` — 运行 ESLint 静态检查（`eslint.config.mjs`）
- `npm run typecheck` — TypeScript 类型校验（`tsc --noEmit`）
- `npm run test` — 运行 Vitest 单元测试（`checks/*.test.ts`）
- `npm run build` — ESLint + 类型检查 + 单元测试 + WXT 构建（`.output/chrome-mv3`）
- `npm run test:browser` — 针对 `.output/chrome-mv3` 运行 Playwright 真实浏览器冒烟测试
- `npm run release:build` — 构建并打包 `.output/webtoc-assistant-v<version>.zip`
- `npm run assets:brand` — 重新生成图标（`public/icons/`）和商店视觉图（`branding/assets/`）

详细开发规范请查看 [`AGENTS.md`](AGENTS.md)。

## 📝 更新日志

查看 [CHANGELOG_CN.md](CHANGELOG_CN.md)（[English Changelog](CHANGELOG.md)）。

## 🙏 致谢与参考

- **[Smart TOC](https://github.com/FallenMax/smart-toc)**（FallenMax）—— 启发了 `src/utils/content-region.ts` 第 3 层标题祖先打分算法，并在此基础上扩展了结构密度特征与四层级联检测。
- **[Boilerpipe](https://github.com/kohlschutter/boilerpipe)**（Kohlschütter 等）—— 启发了正文区域重排中的文本密度特征。
- **[W3C ARIA](https://www.w3.org/WAI/ARIA/)** —— 贯穿检测与过滤的 `role="heading"`、`aria-level`、`role="log"`、`aria-hidden`、`aria-expanded` 标准语义。

## 📄 开源协议

MIT 协议 — 详见 [LICENSE](LICENSE)。
