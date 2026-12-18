# MobileWork 项目协同 · 一期原型 AI 协作指南

本仓库仅包含 **MobileWork 项目协同（一期落地方案）** 的纯前端交互原型、功能全景导图与对照文档，供多位产品/研发同事各自使用 AI 助手协作迭代。默认使用中文沟通。

## 一、快速启动与验收命令

```bash
# 启动零依赖本地预览服务（默认 127.0.0.1:4173，端口占用自动递增）
npm run dev
# 或直接执行：node scripts/serve.mjs
```

打开验证：
- 交互原型：`http://127.0.0.1:4173/index.html`
- 功能全景导图：`http://127.0.0.1:4173/mindmap.html`
- 与现网方案对照：`http://127.0.0.1:4173/diff.html`

> 如修改了界面布局且需要同步更新功能全景导图截图（需本机具备 `playwright` 与 `ffmpeg`）：
> ```bash
> npm run capture-screens
> # 如需校准 mindmap-data.js 的红框百分比坐标，可加 WRITE_BOXES=1：
> WRITE_BOXES=1 node scripts/capture-mindmap-screens.mjs
> ```

## 二、文件职责映射（改什么看哪里）

- **`index.html`**：桌面端主壳与左侧主导航（保持原版 4 项：`项目` / `专家工作区` / `定时任务` / `知识中心`，跨项目「待我处理」收口在「项目」顶栏双 Tab 中，有待办时仅在左侧「项目」图标右上角亮小红点）。
- **`data.js`**：全部初始化状态工厂 `window.createPhase1InitialData()`，包含账号角色（陈浩 `u-chen`、林知夏 `u-lin`、苏晚 `u-su`）、项目与模板、运行环境与四态 Agent Harness、专职专家与专家团、会话、任务与依赖、资产、动态、以及改动标注气泡 `annotations`。
- **`app.js`**：纯原生 IIFE 应用（不依赖打包器），负责视图渲染、事件委托、URL 参数解析（`view` / `tab` / `mode` / `expTab` / `user` / `embed` / `annot`）、权限隔离和 `sessionStorage` 临时持久化。
- **`styles.css`**：桌面端浅色主题与组件样式表。
- **`mindmap.html` & `mindmap-data.js` & `mindmap-assets/`**：功能全景导图页面、树形节点数据（`keep` / `merge` / `new` / `defer`）与 25 张 2x WebP 原型截图。
- **`diff.html` & `diff-data.js`**：网页版「与现网方案对照」页面与结构化数据源（五大核心原则、12 条逐项对照表、5 步体验路线），修改对照表时请与 `CONCEPT_AND_DIFF.md` 同步更新。
- **`CONCEPT_AND_DIFF.md`**：Markdown 版设计原则、12 条现网对照表与 5 步体验路线。

## 三、开发与修改红线（务必遵守）

1. **严格保持零构建、零外网 CDN、离线可开**：
   - 不引入 React/Vue/Vite/Tailwind 等需要编译构建的框架，也不在 HTML 中引用外部 CDN 字体、脚本或图片。
   - 必须保证 `index.html` 与 `mindmap.html` 既能通过 `npm run dev` 访问，也能在 Chrome 中以 `file://` 直接双击打开且无报错。
2. **三件套口径同步**：
   - 修改交互原型中的核心入口、规则或功能时，请同步检查并更新 `CONCEPT_AND_DIFF.md` 与 `mindmap-data.js`（及 `data.js` 中的 `annotations`），避免原型、导图、文档三者口径打架。
3. **守住产品核心边界与多视角一致**：
   - 修改权限、可见性或待办逻辑时，务必验证陈浩（所有者）、林知夏、苏晚三个账号视角均表现正确，尤其是「普通成员只读项目配置」「同事专家置灰防越权」「本机离线绝不静默切云端」「个人办公与项目数据隔离」。
   - 保留已有的 URL 查询参数兼容（如 `?view=inbox` 直达「项目 → 待我处理」标签页）。
4. **面向产品评审的表达规范**：
   - 界面文案、标注和文档一律使用直白、建设性的产品语言，不出现内部代码字段名、缩写黑话或对抗性措辞。
5. **不提交大文件与隐私信息**：
   - 严禁将 `.mp4` 视频、密钥、环境变量文件、个人本机绝对路径或外部服务器地址写入本仓库。
6. **最小改动与 Fork + PR 协作**：
   - 本仓库主分支仅仓主可直推；协作者拥有 `read` 只读权限，请先 Fork 到个人账号下、基于上游 `main` 新切分支修改并通过浏览器自测 0 报错后，向 `Mobile-Engine-Team/mobilework-team-collab-prototype` 的 `main` 发起 Pull Request。

> 维护提示：根目录 `CLAUDE.md` 与本文件保持内容一致。
