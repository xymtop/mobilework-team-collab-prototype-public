# MobileWork 项目协同 · 一期高保真交互原型

本仓库维护 **MobileWork 项目协同（一期落地方案）** 的高保真交互原型、功能全景导图与现网对照文档，供产品与研发团队共同评审、迭代修改。

整个项目为**纯前端静态工程（零构建、零后端、零外部 CDN 依赖）**，拿到代码后 5 秒即可在本地运行，也可以直接交给你的 AI 编程助手（Cursor / Claude Code / Codex / Antigravity 等）按产品评审意见直接修改。

---

## 一、快速启动本地预览

### 方式 1：一行命令启动本地服务（推荐）

需要本机有 Node.js（18+）或 Python 3，任选其一：

```bash
# Node.js（零依赖，自动避开端口占用）
npm run dev
# 或直接运行：node scripts/serve.mjs
```

```bash
# 如果没有 Node.js，也可以用 Python 3
python3 -m http.server 4173
```

启动后在 Chrome 打开：
- **一期交互原型**：`http://127.0.0.1:4173/index.html`
- **功能全景导图**：`http://127.0.0.1:4173/mindmap.html`
- **与现网方案对照**：`http://127.0.0.1:4173/diff.html`

### 方式 2：直接双击离线打开

在 Finder / 资源管理器中直接双击 `index.html` 或 `mindmap.html`，用 Chrome 打开即可体验全部交互，无需任何网络或构建步骤。

---

## 二、仓库目录说明

| 文件 / 目录 | 作用 | 常见改动场景 |
| :--- | :--- | :--- |
| `index.html` | 原型主框架与左侧桌面端导航结构 | 调整左侧主导航栏、弹窗容器 |
| `data.js` | 全部初始演示数据、多账号角色、任务/会话/资产/专家与运行环境配置 | 改文案、增删演示项目/任务/专家/模板/改动标注 |
| `app.js` | 全部页面渲染与交互逻辑（支持多账号视角切换与 `sessionStorage` 临时状态） | 改交互流程、权限判断、页面布局逻辑 |
| `styles.css` | 桌面端视觉样式系统 | 调颜色、间距、卡片与顶栏样式 |
| `assets/` | 品牌图标、项目模板图标与静态图片 | 替换或新增界面图标 |
| `mindmap.html` | 交互式「功能全景导图」页面（支持搜索、按分类筛选、右侧高清界面对照与缩放） | 改导图交互或导出能力 |
| `mindmap-data.js` | 全景导图全部节点数据（沿用 / 融合 / 新增 / 二期）、文案与红框坐标 | 同步新增/改动功能到导图节点 |
| `mindmap-assets/` | 全景导图使用的 25 张 2x 高清原型截图（`.webp`） | 原型界面大改后重新抓取更新 |
| `diff.html` & `diff-data.js` | 网页版「与现网方案对照」页面及结构化唯一数据源（五大原则 + 12 条对照 + 5 步路线） | 同步更新与现网差异对照卡片 |
| `CONCEPT_AND_DIFF.md` | Markdown 版一期核心设计原则、12 条对照表与 5 步体验路线 | 同步文字版产品方案文档 |
| `scripts/serve.mjs` | 零依赖本地预览静态服务器 | `npm run dev` |
| `scripts/capture-mindmap-screens.mjs` | 基于 Playwright 的导图 2x 截图自动重抓脚本 | `npm run capture-screens` |
| `AGENTS.md` / `CLAUDE.md` | 面向 AI 编程助手的协作规范与修改指南 | 让 AI 更快、更稳地按规范改原型 |

---

## 三、如何用自己的 AI 助手协作修改

克隆仓库后，直接用你的 AI 编程工具打开本目录，AI 会自动读取根目录的 `AGENTS.md` / `CLAUDE.md` 了解完整结构与边界约束。你可以直接提需求，例如：

- “先帮我把本地预览服务起起来，让我看一下当前原型。”
- “把项目任务看板里『待验收』卡片的按钮文案调整一下，并同步更新 `CONCEPT_AND_DIFF.md`。”
- “在专家工作区的运行环境页里新增一个本地引擎状态示例，并帮我验证控制台无报错。”

> 如果界面改动较大、需要同步更新功能全景导图中的截图，在安装了 `playwright` 和 `ffmpeg` 的环境下运行 `npm run capture-screens` 即可一键全量重抓 25 张高清 WebP 截图。

---

## 四、团队 Git 协作流程（Fork + PR，保护主分支）

为保护上游 `main` 分支不被直接覆盖，本仓库默认向协作者开放 **`read`（只读）权限**，请通过标准的 **Fork → 修改 → 提 PR** 流程提交改动：

1. **首次协作：Fork 一份到你的个人账号下**
   - 在仓库主页右上角点击 **Fork**（或使用 `gh repo fork Mobile-Engine-Team/mobilework-team-collab-prototype --clone`），将你的 Fork 仓库克隆到本地；
   - 建议绑定上游仓库便于同步最新改动：
     ```bash
     git remote add upstream https://github.com/Mobile-Engine-Team/mobilework-team-collab-prototype.git
     ```
2. **基于最新上游 `main` 切出修改分支**：
   ```bash
   git fetch upstream
   git checkout -b feat/你的改动简称 upstream/main
   ```
3. **本地修改并自测**：在 Chrome 打开 `http://127.0.0.1:4173/index.html`、`mindmap.html`、`diff.html` 确认 0 报错。
4. **推送到你的 Fork 并在 GitHub 发起 Pull Request**（目标选择 `Mobile-Engine-Team/mobilework-team-collab-prototype` 的 `main`）：
   ```bash
   git add .
   git commit -m "feat: 简述本次原型调整"
   git push -u origin feat/你的改动简称
   ```
5. 仓主评审确认合理后统一合并入 `main`。

---

## 五、常用 URL 快捷参数（调试与评审直达）

原型支持通过 URL 参数直接打开指定视图和登录视角，方便评审截图或定位问题：

- `index.html?view=projects` — 项目总览首页
- `index.html?view=inbox` — 项目 → 待我处理
- `index.html?view=experts` — 专家工作区（`&expTab=runtimes` 直达运行环境与引擎）
- `index.html?view=project&tab=chat` — 项目会话（群聊 + 私密项目助手）
- `index.html?view=project&tab=tasks&mode=kanban` — 统一任务 4 列看板（`mode=blueprint` 切任务流程）
- `index.html?view=project&tab=assets` — 项目资产
- `index.html?view=project&tab=activity` — 项目动态
- `&user=u-chen` / `&user=u-lin` / `&user=u-su` — 切换陈浩（所有者）/ 林知夏（成员/管理员）/ 苏晚（成员）视角
