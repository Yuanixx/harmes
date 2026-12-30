# tools/panel-demo — 面板离线交互原型（演示数据）

用浏览器打开 `index.html` 即可查看 Harmes 团队面板的离线交互原型。它复用 `plugin/gui` 的视图模型、夹具、控制器与视图代码，只把宿主的 `ui` 库换成一个小型 DOM 渲染器（`ui-dom.js`）。页面顶部固定标注「离线原型 · 演示数据」：不连接真实团队、不加载到 OpenCode 宿主、不调用模型。

> 说明：该原型只用于验证面板逻辑与交互（主界面 + 多级详情、返回栈、筛选、键盘、通知去重、乱序回放、权限范围、响应式宽度）。它**不是**原生宿主已渲染的证据；原生面板代码在 `plugin/gui/`，会话头部入口（`session.header`）与面板实际宽度仍以真实 Desktop 验证为准。

## 文件

| 文件 | 作用 |
|---|---|
| `index.html` | 原型页面：工具栏（场景 / 宽度 / 主题 / 刷新 / 重放乱序事件流）+ 左侧纵向流程 + 面板容器 |
| `app.js` | 场景切换、动作绑定、键盘快捷键（Esc / R）、乱序事件流回放、toast |
| `ui-dom.js` | 与宿主契约同名同参的 `ui` 描述库 + DOM 渲染器（语义色 token） |
| `demo.css` | 页面框架与浅/深色语义 token（`--c-*`） |
| `build.mjs` | 用 Node `stripTypeScriptTypes` 打包 `plugin/gui` 的 16 个模块 → `panel-demo.bundle.js` |
| `panel-demo.bundle.js` | 生成物（勿手改）；`--check` 可校验是否最新 |
| `cdp.mjs` | 极简 Chrome DevTools Protocol 驱动（Node 内置 `fetch` / `WebSocket`） |
| `verify.mjs` | 无头 Chrome 交互检查（19 项）+ 截图步骤（共 20 项，输出到 `docs/assets/panel/`） |

## 命令

```bash
node tools/panel-demo/build.mjs            # 重新生成 panel-demo.bundle.js
node tools/panel-demo/build.mjs --check    # 生成物是否最新
node tools/panel-demo/verify.mjs           # 19 项交互检查 + 12 张截图（需本机 Chrome 或 Edge；CHROME_PATH 可覆盖）
node tools/panel-demo/verify.mjs --no-shots
```

## URL 参数（便于直达某一状态）

`?scenario=freetier&screen=home&theme=dark&width=360&shot=1`

- `scenario`：`first-run` / `normal` / `auth-failure` / `freetier` / `duplicate-terminal` / `accepted-over-budget` / `completed-unaccepted` / `out-of-order` / `long-list`
- `screen`：`home` / `member` / `tasks` / `activity` / `acceptance` / `resources` / `goal` / `issues`（旧 `tab=overview|tasks|activity|results` 仍映射到 `home` / `tasks` / `activity` / `home`）
- `selmember=A` 成员详情目标；`task=t1` 打开任务详情；`amember=B&kind=task&atask=t1` 活动筛选；`usage=1` 显示用量采样；`graph=1` 展开依赖；`hints=1` 仅看有提示；`owner=A&status=open` 任务筛选；`notice=0` 关闭终态提示
- `width`：360 / 420 / 720 / 1100；`theme`：`dark` / `light`；`shot=1` 仅显示面板与演示标注（用于截图）

## 纵向流程

左侧五个步骤依次对应：终态首页（目标 + 两行结论 + 关键数字）→ 查看资源明细（超额 308、用量拆分、金额缺失说明）→ 查看成员详情（当前任务、工作文件、协作记录、总处理量/缓存读取）→ 确认疑似重复（t1 与 t5 相似度 0.86，仅提醒）→ 回到协作记录（自然语言摘要，展开才看原始事件）。「逐步演示」自动依次执行，「重置场景」重新加载当前场景。
