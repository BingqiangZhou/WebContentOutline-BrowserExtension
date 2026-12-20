# 网页目录助手 / Web TOC Assistant

[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Chrome Extension](https://img.shields.io/badge/Chrome-Extension-green.svg)](https://chromewebstore.google.com/detail/fnicpbioofepnfgpdhggjmhjalogbgcn)
[![Edge Extension](https://img.shields.io/badge/Edge-Extension-blue.svg)](https://microsoftedge.microsoft.com/addons/detail/jejjhfkmfdlccdbifpihkepaabcdlijc)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-green.svg)](https://developer.chrome.com/docs/extensions/mv3/)

**[English](README.md)** | [中文](README_CN.md)

为 **AI 长对话**（ChatGPT、Claude、Gemini、DeepSeek、Kimi、Perplexity、Grok、Mistral、NotebookLM、千问 Qwen、豆包、腾讯元宝、智谱清言 ChatGLM / Z.ai、Poe、Google AI Studio、Agnes 等）和**任意长网页**自动生成交互式浮动目录——纯本地运行、零数据上传、按站点手动开启。

<p align="left">
  <img src="branding/assets/store-extension-intro-zh-CN.png" alt="网页目录助手" width="800"/>
</p>

## ✨ 核心功能

### 🎯 目录生成
- **默认标题识别**：没有配置选择器时，自动使用页面标题结构（h1-h6 标签），支持层级折叠与自定义最大标题层级
- **自动内容区域检测**：智能识别页面主要内容区域，过滤导航栏、侧边栏和页脚，提高标题目录的准确性
- **Chatbot 页面检测**：自动识别 ChatGPT、Claude、Gemini、DeepSeek、Kimi、Perplexity、Grok、Mistral、NotebookLM、千问（Qwen）、豆包、腾讯元宝、智谱清言（ChatGLM / Z.ai）、Poe、Google AI Studio、Agnes 等 AI 对话页面，生成基于对话轮次的目录结构，并支持一键切换“仅看我的提问”
- **增强可见性检测**：增强的元素过滤，使用计算样式、边界矩形和父元素裁剪检测，确保只包含真正可见的元素
- **自动过滤**：自动过滤隐藏元素（display:none、visibility:hidden、opacity:0）、零尺寸元素和溢出裁剪内容
- **自定义选择器与子标题合并**：支持 CSS 和 XPath 选择器，适配各种网站结构，并可选同时合并页面 H1–H6 作为子标题
- **实时更新**：页面内容变化时自动重新生成目录（防抖 400ms，流式内容期间 1200ms）

### 🎪 可视化元素拾取
- **鼠标悬停高亮与层级微调**：移动鼠标实时高亮目标元素，支持按 `ArrowUp`/`ArrowDown` 向上或向下微调父/子元素
- **智能选择器生成与实时预览**：点击元素自动生成 CSS 选择器并实时预览匹配数量，支持一键切换“精确匹配 / 匹配同类元素”
- **灵活保存规则**：保存为站点专属配置（已有规则时可选“替换现有规则”或“追加规则”），并可勾选同时包含页面 H1–H6 子标题
- **手动添加选择器**：可在扩展选项页中手动输入 CSS 或 XPath 选择器规则
- **自动排除**：自动排除扩展自身的 UI 元素

### 📍 灵活的界面交互
- **吸附式工具条**：紧凑的 TOC 缩略图显示在页面左侧或右侧，所有快捷操作集成在展开面板顶部的单行工具栏中
- **实时目录缩略图**：收起态横线体现标题层级（并同步“仅看我的提问”筛选状态）、高亮当前阅读位置，支持点击横线直接跳转
- **悬停预览、固定与最小化**：桌面端悬停横线后向页面内侧展开目录，移开鼠标后自动恢复；点击顶部“固定”按钮可常驻展开，或点击“隐藏目录列表”最小化为单条边线；触屏设备点击临时切换
- **面板调宽与多主题**：支持拖拽面板内侧边缘调整宽度；支持跟随系统、浅色、深色以及自适应宿主网页明暗的主题与配套滚动条
- **上下拖动**：支持鼠标、触摸屏和触控笔上下拖动停靠条或展开面板顶部的拖拽抓手
- **位置与状态记忆**：按域名记住吸附侧边、竖直位置、固定状态与最小化状态，窗口尺寸变化后自动约束到可见区域
- **平滑滚动**：点击目录项平滑滚动到对应位置，面板内当前高亮项自动滚入可视区域
- **空页面感知**：无目录内容且未配置自定义选择器的页面上工具条自动隐藏，出现标题后自动恢复

### 🔄 导航体验
- **当前位置高亮**：自动高亮当前阅读位置对应的目录项（IntersectionObserver）
- **导航锁定**：用户点击导航时锁定高亮，防止滚动时跳动
- **导航锁故障保护**：锁定卡死时 1 秒后自动解锁
- **状态恢复**：页面变化后自动恢复高亮状态
- **防跳动机制**：防止定时刷新和重建时页面跳动

### ⚙️ 站点配置管理
- **通配符匹配**：使用 URL 模式匹配，支持通配符（如 `https://example.com/*`）
- **本地存储**：配置、全局偏好、停靠状态与站点启用状态保存到 `chrome.storage.local`
- **页内配置与选项页管理**：页内“站点配置”支持修改 URL 规则、查看/删除已保存选择器、开关站点选项（关闭 AI 对话模式、自定义选择器合并 H1–H6 子标题）与清空配置；选项页支持手动添加 CSS/XPath 规则
- **多选择器支持**：同一站点可配置多个 CSS/XPath 选择器

### 🌐 多站点控制
- **按站点手动开启与首次引导**：目录默认不在任何站点运行；首次安装自动打开选项页，提供 3 步快速上手和常见 AI 对话站点一键开启
- **AI 对话站点提示**：访问尚未开启目录的已知 AI 对话站点时，工具栏图标显示 `+` 角标提示一键开启
- **选项页与备份恢复**：集中管理各站点启用状态、一键开启 AI 对话站点、设置全局偏好（主题、默认停靠侧、最大标题层级、默认固定、AI 仅看提问）、管理选择器规则，并支持本地 JSON 备份导出与导入（扩展详情 → 扩展选项）
- **图标状态指示**：透明背景的白色文档图标在启用时变为黑色，禁用时变为灰色
- **跨标签同步**：同一站点的多个标签页自动同步状态

## 🚀 安装使用

### 安装步骤

#### 方法一：从应用商店安装（推荐）

1. **Chrome 浏览器**：访问 [Chrome 网上应用店](https://chromewebstore.google.com/detail/fnicpbioofepnfgpdhggjmhjalogbgcn)
2. **Edge 浏览器**：访问 [Microsoft Edge 加载项](https://microsoftedge.microsoft.com/addons/detail/jejjhfkmfdlccdbifpihkepaabcdlijc)
3. 点击"添加至 Chrome/Edge"按钮安装
4. 安装完成后访问任意网页即可使用

#### 方法二：加载已解压的扩展程序（开发者模式）

1. 下载项目文件到本地
2. 在项目根目录运行 `npm run build`（Chrome/Edge，输出 `.output/chrome-mv3`）或 `npm run build:firefox`（Firefox，输出 `.output/firefox-mv3`）
3. Chrome/Edge：访问 `chrome://extensions/` 或 `edge://extensions/`，开启“开发人员模式”，点击“加载已解压的扩展程序”并选择 `.output/chrome-mv3`
4. Firefox：访问 `about:debugging#/runtime/this-firefox`，点击“临时载入附加组件”并选择 `.output/firefox-mv3/manifest.json`
5. 安装完成后访问任意网页，点击工具栏图标（或在选项页一键开启常见 AI 对话站点）即可使用

### 基本操作

#### 1. 启用/禁用扩展

目录采用**按站点手动开启**：仅在点击图标启用过的站点上运行，未启用的页面不受任何打扰。点击浏览器工具栏中的"网页目录助手"图标可为当前站点开启目录，再次点击则关闭。

**效果**：
- 禁用状态（默认）：透明背景的白色文档图标为灰色，页面不注入任何内容
- 启用状态：点击图标后变为黑色，页面边缘出现吸附式目录工具条（按站点记忆偏好）
- 同步效果：同一站点的其他标签页会自动同步状态

#### 2. 展开目录面板

**操作方式**：
- 桌面端：鼠标悬停横线区域后展开目录，离开横线和目录列表后自动收起；点击面板顶部工具栏的“固定”按钮可常驻展开
- 最小化：点击顶部工具栏的“隐藏目录列表”按钮，可收起为单条边缘细线，再次点击恢复
- 触屏设备：点击 TOC 区域临时切换展开与收起，点击外部区域收起
- 收起态最多显示当前阅读位置附近的 12 个标题，层级越深横线越短并向内缩进
- 收起态可点击具体横线直接跳转，不会锁定展开目录卡片
- 展开态支持层级折叠与拖拽面板边缘调整宽度

**默认行为**：
- 自动识别页面中的 h1-h6 标题
- 在左侧或右侧显示浮动面板
- 显示当前页面内容结构

#### 3. 快速导航

**操作方式**：点击目录中的任意项

**效果**：
- 平滑滚动到对应内容位置
- 自动高亮当前阅读位置
- 支持键盘方向键上下选择

#### 4. 拾取元素（自定义选择器）

**适用场景**：页面默认识别的标题不准确，或需要识别其他元素

**操作步骤**：
1. 展开目录面板
2. 点击面板顶部工具栏中的“拾取元素”按钮
3. 鼠标在页面上移动，会高亮显示目标元素（可按 `ArrowUp`/`ArrowDown` 微调父/子元素）
4. 点击想要识别的元素
5. 自动生成 CSS 选择器并实时预览匹配数量；可切换“精确匹配 / 匹配同类元素”，或勾选“同时包含页面 H1–H6 作为子标题”
6. 点击“保存为站点配置”（站点已有规则时可选“替换现有规则”或“追加规则”）

**注意事项**：
- 拾取模式下按 ESC 键可取消
- 右键点击也可取消拾取
- 拾取模式 20 秒无操作自动取消
- 不会选中扩展自身的 UI 元素

#### 5. 管理站点配置

**操作方式**：展开目录面板，点击顶部工具栏中的“站点配置”按钮

**功能**：
- 查看并修改当前站点的 URL 匹配规则（支持同源通配符）
- 查看、逐条删除已保存的选择器，或清空当前站点配置（带二次确认）
- 按站点开关“关闭 AI 对话模式”和“自定义选择器同时包含 H1–H6 子标题”
- 如需手动输入 CSS / XPath 规则，可在扩展选项页的“选择器配置”中添加

#### 6. 调整工具条位置

**操作方式**：
- 上下拖拽收起态停靠条，或拖拽展开面板顶部工具栏中的拖拽抓手
- 点击面板顶部工具栏的“移动到左侧”/“移动到右侧”按钮切换吸附边缘

**效果**：
- 工具条会记住当前高度、吸附侧边、固定状态和隐藏列表状态（按域名保存）
- 刷新页面或下次访问时自动恢复
- 始终贴合选定侧边，并保留上下安全边距
- 窗口尺寸变化时自动约束到可见区域
- 如果保存的位置超出屏幕，自动使用默认位置

#### 7. 刷新目录

**操作方式**：展开目录面板，点击顶部工具栏中的“刷新”按钮

**适用场景**：
- 页面内容动态变化后需要重新扫描
- 怀疑目录不准确时

### 高级使用

#### URL 匹配规则

配置支持通配符匹配：
- 精确匹配：`https://example.com/page`
- 域名匹配：`https://example.com/*`
- 路径匹配：`https://example.com/docs/*`

#### 多选择器配置

可以为同一站点配置多个选择器：
```json
{
  "urlPattern": "https://example.com/*",
  "selectors": [
    { "type": "css", "expr": "h1, h2, h3" },
    { "type": "css", "expr": ".article-title" },
    { "type": "xpath", "expr": "//article//h2" }
  ]
}
```

#### XPath 选择器

对于复杂的页面结构，可以使用XPath：
- `//article//h2` - article 下的所有 h2
- `//*[@id='main']//h2` - `id="main"` 的元素内的所有 h2
- `//*[@class='title']` - 任何 class 为 title 的元素
- `//div[@id='content']//h3` - 特定容器内的标题

（不带条件、会选中页面所有元素的裸通配符写法因范围过大会被拒绝；像上面这样带条件的写法则可以使用。）

## 🛠️ 技术实现

### 项目结构

```
├── wxt.config.ts              # WXT 与生成 Manifest V3 的配置
├── tsconfig.json              # TypeScript 配置
├── vitest.config.ts           # Vitest 配置
├── entrypoints/               # WXT 扩展入口
│   ├── background.ts          # 后台 service worker 入口
│   ├── options/               # 选项页（快速上手、AI 一键开启、全局偏好、站点状态、选择器配置、JSON 备份）
│   └── toc.content/           # 运行时注册的内容脚本
│       ├── index.ts           # 内容脚本入口
│       └── style.css          # 内容脚本样式
├── icons/                     # 扩展图标
│   ├── png/                   # PNG 图标（16/32/48/128）
│   │   ├── toc-enabled-*.png  # 启用状态图标
│   │   └── toc-disabled-*.png # 禁用状态图标
│   └── svg/                   # SVG 源文件
├── branding/                  # 品牌资产生成脚本与应用商店视觉素材
│   ├── scripts/               # SVG/PNG 图标与宣传图生成脚本
│   └── assets/                # 品牌标志、商店宣传图与截图
├── public/                    # WXT 打包用静态资源（icons + _locales 单一来源）
│   └── _locales/              # 国际化消息文件（en、zh_CN）
├── tests/browser-smoke/       # Playwright/CDP 真实浏览器冒烟测试与 HTML 快照
├── package.json               # Node.js 元数据
├── src/
│   ├── content.ts             # 内容脚本启动逻辑
│   ├── utils/                 # 工具模块
│   │   ├── chatbot-adapters.ts # 声明式 AI 对话站点适配器表与站点特征探测
│   │   ├── chatbot-detector.ts # 三层 AI 对话检测级联与流式状态探测
│   │   ├── chatbot-toc-builder.ts # 对话轮次目录构建与签名缓存
│   │   ├── constants.ts       # 存储键名、UI 常量
│   │   ├── core-utils.ts      # 类型检查、国际化、验证
│   │   ├── storage.ts         # 存储 I/O 和标准化
│   │   └── toc-builder.ts     # TOC 构建逻辑
│   ├── shared/                # 跨上下文共享模块
│   │   └── primitives.ts      # 共享存储、配置和 UI 状态工具
│   ├── ui/                    # UI 组件
│   │   ├── edge-dock.ts       # 吸附式目录预览、悬停展开、固定与最小化状态
│   │   ├── element-picker.ts  # 可视化元素拾取器（层级微调与实时预览）
│   │   └── floating-panel.ts  # 目录列表卡片、顶部单行工具栏、层级折叠与宽距拖拽
│   └── core/                  # 核心逻辑
│       ├── config-manager.ts  # 配置管理
│       ├── dom-watcher.ts     # MutationObserver 封装
│       ├── url-monitor.ts     # URL/hash 变更监控
│       ├── rebuild-scheduler.ts # 重建调度与协调
│       ├── nav-lock.ts        # 导航锁（点击跳转期间保持高亮）
│       ├── active-item-tracker.ts # 阅读位置观察器
│       └── toc-app.ts         # 主应用协调器
├── docs/                      # 文档资源
│   ├── PRIVACY_POLICY.md      # 隐私政策
│   └── descriptions/          # 截图与应用商店描述
├── LICENSE                    # MIT
├── AGENTS.md                  # AI 编码代理开发指南
└── README.md                  # 英文版
```

### 品牌资产

运行 `npm run assets:brand` 可重新生成 1.0 透明背景白色文档图标和中英双语 Chrome 网上应用店视觉素材。运行时图标源文件写入 `icons/`，并同步到 WXT 打包使用的 `public/icons/`。生成内容还包括 SVG 主标志、440×280 小宣传图、1400×560 marquee 图，以及 `branding/assets/` 下的 1280×800 截图封面。

### 核心技术

- **运行环境**：Chrome、Edge 与 Firefox（Manifest V3）
- **扩展标准**：Manifest V3
- **开发语言**：原生 TypeScript + CSS3（使用 WXT/Vite 构建）
- **存储方案**：`browser.storage.local` / Chromium 扩展存储
- **权限需求**：`storage`、`scripting`
- **站点权限**：`http://*/*`、`https://*/*`（必需——安装时即授予，可读取你启用的任意页面；无需按站点单独授权）

### 架构设计

**WXT + TypeScript**：WXT 生成 Manifest V3 扩展包，打包运行时注册的内容脚本，并将已解压扩展输出到 `.output/chrome-mv3`。

**内容脚本依赖图**：
```
entrypoints/toc.content/index.ts（运行时内容脚本）
  ├── src/content.ts（启动逻辑）
  ├── src/utils/toc-utils.ts（工具模块聚合重导出）
  └── src/core/toc-app.ts（编排器）
        ├── ui/ 组件（吸附工具条、元素拾取器、浮动面板）
        ├── core/config-manager.ts → ui/overlay-dialog.ts → focus-trap.ts
        └── core/rebuild-scheduler.ts → dom-watcher.ts, url-monitor.ts
```

**后台脚本**：`entrypoints/background.ts` 使用 WXT 的 `browser` API 包装，并只对已启用站点动态注入 `content-scripts/toc.js`。`content-scripts/toc.css` 由内容脚本自行加载到它自己的 closed Shadow root 中。

**共享原语**：`src/shared/primitives.ts` 由 WXT entrypoint 和内容脚本模块直接 ESM 引入。

### 关键算法

- **元素去重**：基于 Set 的 O(n) 去重，保持首次出现顺序
- **分层可见性过滤**：三阶段检查 — 先做轻量 DOM 检查，再读样式/几何信息，最后检查父元素裁剪 — 达到条目上限时提前终止
- **隐藏元素过滤**：检测 `display:none`、`visibility:hidden`、`opacity:0`、零尺寸等
- **防抖重建**：MutationObserver + 固定防抖（常规 400ms，流式内容 1200ms）避免频繁更新
- **选择器生成**：优先使用 class 选择器，回退到路径选择器
- **导航锁定**：用户点击时锁定 IntersectionObserver，防止跳动
- **导航锁故障保护**：卡死时 1 秒后自动解锁（`NAV_LOCK_MS`；滚动停止后面板可能更早解锁）
- **动画帧管理**：调度和清理 requestAnimationFrame 回调
- **存储配额处理**：配额超出时自动修剪旧数据
- **串行化配置写入**：在后台 service worker 中校验并串行写入选择器变更

## 📖 配置格式

站点配置保存在 `chrome.storage.local` 中：

```json
{
  "tocConfigs": [
    {
      "urlPattern": "https://example.com/*",
      "selectors": [
        { "type": "css", "expr": "h1, h2, h3, h4, h5, h6" },
        { "type": "css", "expr": ".article-title, .section-header" },
        { "type": "xpath", "expr": "//article//h2[@class='title']" }
      ],
      "disableChatbot": false,
      "includeHeadings": false
    }
  ],
  "tocSiteEnabledMap": {
    "https://example.com": true,
    "https://another.com": false
  },
  "tocBadgePosMap": {
    "example.com": { "x": 100, "y": 200, "anchorX": "right", "pinned": false, "listHidden": false }
  },
  "tocPrefs": {
    "theme": "system",
    "defaultSide": "right",
    "maxHeadingLevel": 6,
    "panelWidth": 320,
    "promptsOnly": false,
    "defaultPinned": false
  }
}
```

**字段说明**：
- `urlPattern`：URL 匹配模式，支持 `*` 通配符
- `selectors`：选择器数组，支持 CSS 和 XPath 混用
- `disableChatbot` / `includeHeadings`：可选的站点级开关，用于关闭 AI 对话检测或在自定义选择器下同时合并页面 H1–H6 子标题
- `tocSiteEnabledMap`：按站点手动开启记录——仅显式 `true` 表示启用，无记录即禁用
- `tocBadgePosMap`：工具条吸附位置与界面状态，按域名保存——`x`、`y`、`anchorX`（`left` 或 `right`）、`pinned`（是否固定）与 `listHidden`（是否隐藏列表）。工具条停靠在哪一侧记录在这里，不在 `tocConfigs` 里
- `tocPrefs`：全局偏好设置（`theme`：`system`/`light`/`dark`/`auto`，`defaultSide`，`maxHeadingLevel`，`panelWidth`，`promptsOnly`，`defaultPinned`）

## 🎯 适用场景

| 场景 | 描述 | 效果 |
|------|------|------|
| 📚 **技术文档** | 长篇 API 文档、教程 | 快速定位章节，提升查阅效率 |
| 📝 **博客文章** | 长文章、深度分析 | 一目了然的文章结构，便于跳读 |
| 🌐 **论坛帖子** | 长帖、讨论串 | 快速找到感兴趣的讨论点 |
| 📖 **在线教程** | 分步教程、课程内容 | 按步骤快速导航学习进度 |
| 🔍 **研究资料** | 学术论文、报告 | 提高信息检索和阅读效率 |

## 🔧 常见问题

### Q: 看不到"目录"按钮？
**A:** 检查以下几点：
1. 确认扩展已正确安装并启用
2. 点击工具栏图标，确认当前站点已启用
3. 确认页面协议为 http 或 https（不支持 file:// 等其他协议）
4. 刷新页面重试

### Q: 目录为空或不准确？
**A:** 扩展会默认识别 h1-h6 标题标签。如果页面结构特殊：
1. 使用"拾取元素"功能为当前站点配置合适的选择器
2. 点击"刷新"重新扫描页面
3. 尝试使用 XPath 选择器进行更精确的匹配

### Q: 目录高亮跳动或不同步？
**A:** 这是正常的防抖机制：
1. 滚动停止后会自动恢复正确的高亮状态
2. 点击目录项时会锁定导航，防止跳动
3. 页面内容变化后会重新扫描

### Q: 工具条位置不对或丢失？
**A:**
1. 可以上下拖拽吸附工具条到合适位置，位置会自动保存
2. 如果保存的位置超出屏幕，会自动使用默认位置
3. 清空浏览器缓存可能会重置位置

### Q: 配置不生效？
**A:**
1. 检查 URL 匹配规则是否正确
2. 确认选择器语法无误
3. 尝试刷新页面或重新加载扩展

### Q: 扩展在某个网站不工作？
**A:**
1. 某些网站可能有 CSP（内容安全策略）限制
2. 页面使用了 Shadow DOM 可能导致选择器失效
3. 尝试使用 XPath 选择器

## 🔧 开发指南

### 构建与打包
源码使用 WXT 构建：
- 直接编辑 TypeScript/CSS 文件；WXT/Vite 在构建时解析 ESM 导入
- 运行 `npm run typecheck` 进行 TypeScript 校验
- 运行 `npm run test` 执行 Vitest 检查
- 运行 `npm run build` 构建扩展。如需发布打包，使用 `npm run release:build`，会在 `.output/` 下生成 zip 文件。
- 开发者模式请加载 `.output/chrome-mv3`。项目根目录包含源码文件，不是可直接运行的已解压扩展目录。

### 调试方法
1. **后台页面调试**：在 `edge://extensions/` 页面点击"Service Worker"查看后台日志
2. **内容脚本调试**：在目标网页按 F12 打开开发者工具，查看 Console 日志
3. **存储查看**：在开发者工具的 Application > Storage 中查看 `chrome.storage.local`

### 添加新功能
1. 在对应模块目录创建新文件（`utils/`、`ui/`、`core/`、`shared/`）
2. 使用 `export` 导出模块的公共 API
3. 在需要使用的模块中通过 `import` 引入（WXT/Vite 在构建时自动解析）
4. 如果是工具函数，考虑添加到 `utils/toc-utils.ts` 的 barrel 重导出

详细的技术文档请查看 [`AGENTS.md`](AGENTS.md)。

## 🤝 贡献指南

欢迎提交 Issue 和 Pull Request！

1. Fork 本项目
2. 创建功能分支：`git checkout -b feature/new-feature`
3. 提交更改：`git commit -m 'Add new feature'`
4. 推送分支：`git push origin feature/new-feature`
5. 创建 Pull Request

## 🗺️ 后续计划

### ✅ v2.0 — 纯本地确定性架构

2026 年 12 月，我们正式归档了早期“以端侧 LLM 取代手动配置”的 2.0 草案，确立了**纯本地、确定性**产品路线：

- **零联网、零硬件门槛**：无需云端 API、无需 API Key、无需下载庞大的本地模型，毫秒级即时生成目录。
- **AI 对话与长网页全覆盖**：16+ AI 对话平台声明式适配器 + 三层通用检测级联，支持可折叠 `H1–H6` 层级、增强可视化元素拾取器与 CSS/XPath 自定义选择器。
- **清爽可控的交互闭环**：按站点手动开启、首次安装引导、展开面板单行快捷工具栏（固定/显隐列表/仅看提问/左右切换/宽度拖拽）、多种自适应主题、本地 JSON 备份恢复，以及 Chrome / Edge / Firefox MV3 多浏览器支持。

### 🔭 后续演进方向

- 持续扩充 AI 对话平台适配并增强页面改版时的检测韧性
- 持续打磨跨浏览器体验与真实浏览器回归测试覆盖率
- 未来若再评估 AI 辅助能力，必须先通过离线评测验证相对纯启发式的显著净收益，并严格守住纯本地、零数据上传的隐私底线

📄 历史草案与 2026-12 方向决议：[v2 升级规划（已归档）](docs/v2-roadmap.md)

## 📝 更新日志

查看 [更新日志](CHANGELOG_CN.md) 了解版本历史和更新内容。 [English Changelog](CHANGELOG.md)

## 🙏 致谢与参考

本项目的自动内容检测站在已有工作的肩膀上。下面列出我们参考了什么、哪个功能借鉴了它、以及在本项目中做了哪些改进与扩展。

- **[Smart TOC](https://github.com/FallenMax/smart-toc)**（FallenMax）—— *主内容检测的第 3 层「按标题祖先打分」（`src/utils/content-region.ts`）。* 我们借鉴了 Smart TOC 的核心思路：对每个标题的祖先元素按「标签权重 × 距离衰减」累加打分来定位正文容器。**我们的扩展：** Smart TOC 仅用 `scrollHeight² / 链接数` 对 top-5 候选重排；我们对 top-5 增加了更多结构信号——视口宽度占比、标题密度、链接密度惩罚、文本密度、高度占比、水平居中度，并对 `body`/`html` 给 −500 罚分。同时把它包进 4 层级联（landmark → class 启发 → 祖先打分 → 整页 fallback）而非单一策略，采样 ≤100 个标题、祖先深度 ≤6，并按 URL 缓存、节点断开时失效。

- **[Boilerpipe](https://github.com/kohlschutter/boilerpipe)**（Kohlschütter 等）—— *内容与导航打分（同一第 3 层重排）。* 我们采用了 Boilerpipe 的文本密度结论——文本密度低于 ~10.5 通常意味着样板内容（导航/广告/侧栏）。**我们的做法：** 并未运行完整 Boilerpipe 流水线，而是只把这个阈值作为候选重排中的一个特征，容器需在多个信号上同时「像正文」才胜出。

- **[W3C ARIA](https://www.w3.org/WAI/ARIA/)** —— *全代码库的检测与过滤。* 我们依赖标准 ARIA 语义而非仅靠 HTML 标签：`role="log"` / `aria-live`（ARIA23）驱动 `src/utils/chatbot-detector.ts` 的实时聊天检测；`role="heading"` 与 `aria-level` 决定 TOC 层级（`src/utils/toc-builder.ts` 中 `aria-level` 优先于标签名）；`aria-hidden`、`aria-expanded` 用于可见性过滤与 DOM 变更监听。这是对标准的合规使用（非改动算法）——ARIA 让扩展能读到标题标签无法表达的页面结构。

## 📄 开源协议

本项目采用 MIT 开源协议 - 详见 [LICENSE](LICENSE) 文件。

---

**如果这个项目对你有帮助，请给个 ⭐ Star 支持一下！**

*If this project helps you, please give it a ⭐ Star!*
