# tools/panel-demo — 面板离线交互原型（演示数据）

用浏览器打开 `index.html` 即可查看 Harmes 团队面板的离线交互原型。它复用 `plugin/gui` 的视图模型、夹具、控制器与视图代码，只把宿主的 `ui` 库换成一个小型 DOM 渲染器（`ui-dom.js`）。页面顶部固定标注「离线原型 · 演示数据」：不连接真实团队、不加载到 OpenCode 宿主、不调用模型。

> 说明：该原型只用于验证面板逻辑与交互（主界面 + 多级详情、返回栈、筛选、键盘、通知去重、乱序回放、权限范围、响应式宽度）。它**不是**原生宿主已渲染的证据；原生面板代码在 `plugin/gui/`，会话头部入口（`session.header`）与面板实际宽度仍以真实 Desktop 验证为准。

## 文件

| 文件 | 作用 |
|---|---|
| `index.html` | 原型页面：工具栏（场景 / 宽度 / 主题 / 刷新 / 重放乱序事件流）+ 左侧纵向流程 + 面板容器 |
| `app.js` | 场景切换、动作绑定、键盘快捷键（Esc / R）、乱序事件流回放、复制与回放操作反馈 |
| `ui-dom.js` | 与宿主契约同名同参的 `ui` 描述库 + DOM 渲染器（语义色 token） |
| `demo.css` | 页面框架与浅/深色语义 token（`--c-*`） |
| `build.mjs` | 用 Node `stripTypeScriptTypes` 打包 `plugin/gui` 的视图、数据与控制器模块 → `panel-demo.bundle.js` |
| `panel-demo.bundle.js` | 生成物（勿手改）；`--check` 可校验是否最新 |
| `cdp.mjs` | 极简 Chrome DevTools Protocol 驱动（Node 内置 `fetch` / `WebSocket`） |
| `verify.mjs` | 用无头 Chrome 或 Edge 做交互检查并按需截图（可用 `CHROME_PATH` 指定浏览器） |

## 命令

```bash
node tools/panel-demo/build.mjs            # 重新生成 panel-demo.bundle.js
node tools/panel-demo/build.mjs --check    # 生成物是否最新
node tools/panel-demo/verify.mjs --no-shots  # 只做交互检查
node tools/panel-demo/verify.mjs --shots-dir <目录>  # 检查后输出截图到指定目录
```

不带参数运行 `verify.mjs` 会更新 `docs/assets/panel/` 下的截图。评审时请指定仓库外的输出目录。

## URL 参数（便于直达某一状态）

`?scenario=merged-progress&screen=home&theme=dark&width=360&shot=1`

终态夹具会预览一次行内提示，约 2 秒后自动收起，保留执行状态与验收结论，不弹出全局通知。原生面板回看已结束的真实团队时直接显示状态，不重放提示。

排程题示例中，点标题可展开完整目标。交付验收通过，团队执行因预算耗尽结束，用时 27.6 秒。2 项有效任务都已提交，互验为 0/2。点 A、B 的任务行可分别查看约束清单和报告编排的证据；点「任务进度」查看任务列表，点「已合并 2 项」可追溯不计入进度的合并记录（t4 → t3 → t1）。

Token 预算显示 214,130 / 200,000，超出 14,130（7.1%）。「用量明细」显示缓存读取占比（168,000 / 214,130，约 78.5%），点击后可查看用量拆分。「验收证据」打开独立验收记录。截图检查会输出 `home-merged-progress-{360,420}x760.png`（深色）和 `home-merged-progress-light-360x760.png`（浅色）。

打开 [广播与收件详情](index.html?scenario=receipts&screen=member&selmember=C&width=320&theme=light)，点「请复核中文文件名」查看 Agent B 发给各成员的原文。Agent C 有明确已读回执；Agent A 的协作查询返回了该消息，尚无已读回执；Agent D 投递失败；Agent E 已送达。点关联任务可查看详情，再逐级返回原文与收件列表。演示仅使用虚构数据，未连接任务发布功能。

- `scenario`：`first-run` / `normal` / `auth-failure` / `freetier` / `duplicate-terminal` / `accepted-over-budget` / `completed-unaccepted` / `out-of-order` / `long-list` / `merged-progress`（有效任务进度和合并记录）/ `receipts`（广播与收件详情）
- `screen`：`home` / `member` / `tasks` / `activity` / `acceptance` / `resources` / `analysis` / `goal` / `issues`（旧 `tab=overview|tasks|activity|results` 仍映射到 `home` / `tasks` / `activity` / `home`）
- `selmember=A` 成员详情目标；`task=t1` 打开任务详情；`amember=B&kind=task&atask=t1` 活动筛选；`usage=1` 显示用量采样；`graph=1` 展开依赖；`hints=1` 仅看有提示；`owner=A&status=open` 任务筛选；`notice=0` 关闭终态提示
- `width`：360 / 420 / 720 / 1100；`theme`：`dark` / `light`；`shot=1` 仅显示面板与演示标注（用于截图）

## 纵向流程

左侧六个步骤依次对应：终态首页（目标、双结论、任务进度和 Token 预算）→ 查看资源明细（超额 308、用量拆分、金额缺失说明）→ 查看运行分析（用量分项、成员、阶段、关键耗时与耗量、预算耗尽前最后几步、重复操作记录、协作事件覆盖）→ 查看成员详情（当前任务、最近交付、收件、工作文件和用量）→ 确认疑似重复（t1 与 t5 相似度 0.86，仅提醒）→ 回到协作记录（展开查看消息全文和各人的状态）。「逐步演示」自动依次执行，「重置场景」重新加载当前场景。

`freetier` 的账本总量为 200,308 tokens，采样合计 197,600 tokens。有协作事件的窗口占 63,100 tokens（占采样 31.9%），另两个窗口共 134,500 tokens，未见协作事件。账本中还有 2,708 tokens 未被采样覆盖，单独列出。仅凭这些记录无法判断窗口内的工作产出。缺少工具调用记录的项目标「不可获得」并给出采集建议。
