# Harmes 团队面板（只读）

面板用于在团队运行中观察局势：概览、任务、动态、结果四页；只读，不启动模型、不创建团队、不改变团队状态、不替成员标记已读。

- 状态：v0.4.1-dev，**实验性 GUI 插件**（宿主 GUI contract 1.23）。原生面板代码在 `plugin/gui/`；离线交互原型在 `tools/panel-demo/`（仅演示数据）。
- 关联：ADR-0012、ADR-0011、ADR-0009。

## 打开方式

- 命令面板：「Harmes: 打开团队面板」（`ctx.AddCommand({id:"open", slash:{name:"harmes"}})`，支持 `/harmes`）。
- 面板注册为 `ctx.AddPanel({id:"team-panel", width:420, mobile:{kind:"tab"}})`，由宿主布局承载；打开面板本身不会调用模型。
- 本机核验（OpenCode Desktop v2.7.0，隔离配置目录，无模型调用）：

  ```bash
  opencode-desktop.exe --plugin-dir "E:/hermes/plugin/gui" --scene plugin-inspector --snap out.png --at 2 --size 1000x760 --tree tree.json
  ```

  插件列表会显示 `Harmes 0.4.1-dev`（描述、路径、Reload、开关）。**面板本体尚未在真实宿主中打开截图**，原因与边界见下文「核验边界」。

## 身份与 ID

| 项 | 值 |
|---|---|
| GUI 插件 ID | `harmes`（`plugin/gui/plugin.toml`，字符限制 `^[a-z][a-z0-9-]{0,63}$`） |
| 服务端 RPC ID | `harmes.team`（`plugin/src/install.ts`），面板只调用其 3 个只读方法 |
| RPC 方法 | `panelScope`、`panelSnapshot`、`panelEvents`（共 12 个方法，其余为管理与成员方法） |
| 事件前缀 | `rpc.harmes.team.event`（信封 `{teamID, seq, at, type, memberID?, taskID?, messageID?, data?}`） |
| GUI 能力 | 仅 `server-rpc`（`Server.RpcAsync`）；不申请 process / network / workspace-write / terminal / secrets |
| 包导出 | `exports["./gui-experimental"] = "./gui/plugin.toml"`，保留 `.` 与 `./install` |

## 访问范围（服务端强制）

- 只允许团队的管理器会话（`manager.sessionID`）或成员会话（`members[].sessionID`）读取；无 manager 的旧版 / RPC 团队仅成员可见。
- 前端不传任意 sessionID、不使用 `actor` 标签、不按团队 ID 猜测权限；无权时服务端返回 `panel_forbidden`，面板显示「无权查看该团队」。
- 空会话只看到「当前会话没有可见的 Harmes 团队」，不会看到其他会话的团队，也不会创建团队。
- 返回字段只含界面所需内容；不含 API key、鉴权头、系统提示词、隐藏推理或原始模型输出。

## 界面字段 → 真实来源 → 缺失时显示

| 界面字段 | 真实来源 | 缺失 / 不可得时 |
|---|---|---|
| 团队切换与角色 | `panelScope`：`teams[]`（`role`、`memberID`、`unread`、计数） | 仅一个团队时显示 `团队 <id>` |
| 状态 / 原因 / reward | 快照 `status`、`reason`、`reward` | 无 reward 显示 `—` |
| 成员在线 / 当前任务 / 协作锁 / 未读 | 快照 `members[]`（`status`、`currentTask`、`locks`、`unread`） | 无记录显示「暂无记录」 |
| 成员用量与拆分 | 快照 `members[].usage`、`usage.breakdown`（来自宿主 `usageDetail`，按分量观测增量累计） | 无拆分显示「暂无拆分」；不预估耗尽时间 |
| 任务四状态 | 快照 `tasks[].status`：`open` / `claimed` / `done` / `verified` | — |
| 阻塞 / 依赖未满足 / 负责人离线 / 证据缺失 / 疑似重叠 / 协作锁 | 任务字段与 `overlaps[]`、`fileLocks[]` 计算出的附加提示 | 只作提示，不新增任务状态 |
| 重叠任务对 | 快照 `overlaps[]`（`a`、`b`、`score`、`reasons`），启发式 | 无重叠不显示；不自动取消 / 合并 / 重分配 |
| 文件锁 | 快照 `fileLocks[]`（路径、owner、taskID、note、acquiredAt） | 标注「协作提示，不假定会拦截写入」 |
| 消息送达与已读回执 | 事件/消息 `deliveries[]`（成功/失败）与 `readBy[]` | 区分「发送失败」「已送达」「未收到已读回执」；查看面板不代替成员标已读 |
| 预算与超额 | 快照预算 `tokensObserved` / `tokenBudget`、`messagesSpent` / `maxMessages`、事件 `budget.*` | 超额时进度条在 100% 填满，但保留真实分子与超额数字（如 200,308 / 200,000） |
| 用量拆分（总处理 / 生成 / 缓存读取 / 金额） | 账本 `breakdown`；`总处理 = input+output+reasoning+cacheRead+cacheWrite`，`生成 = output+reasoning` | 无明细显示「暂无拆分」；无金额来源显示「未提供金额来源，不显示估算」 |
| 终态结果是否送达 | 快照 `resultDelivery`（`deliveredAt`、`error`、`idempotencyKey`）与 `team.result_delivered` 事件 | 显示「尚未送达」或投递错误 |
| 交付物独立验收 | 快照 `acceptance[]`（`source`、`status`、`summary`、`evidence`、`taskID`） | 无记录显示「尚无独立验收记录」；运行时尚未持久化该字段，真实团队多为此状态 |
| 诊断（如全员鉴权失败） | 结构化错误事件与成员状态推断（`diagnose`） | 只列诊断与恢复建议；服务端状态保持不变 |
| 连接状态 | 宿主 `Server.Connected` / `Server.IsLive()` | 断开时保留上次数据并标「可能已过期」，重连后补一次快照 |

## 交互与同步

- 四页：概览、任务、动态、结果；键盘 `←/→` 切换页签、`1–4` 直达、`Esc` 关闭终态提示、`R` 刷新快照。
- 先订阅事件缓冲，再取快照；按 `teamID + seq` 去重并跳过 `<= snapshot.eventSeq`；缺序 / 未知事件 / 重连合并触发一次快照刷新；不轮询、不自动唤醒、不为渲染调用模型。
- 终态提示每个团队终态只弹一次（`TerminalNoticeTracker` + 宿主 Store `terminal-notices`）；关闭后切页签、重连、刷新、重复收到相同通知均不再弹；历史 `team.result_delivered` 保留用于排查。
- 关闭面板（`onClose`）释放当前团队数据与视图状态；订阅与定时器随窗口 half 结束而释放。

## 只读边界

- 第一版只读：不提供暂停 / 恢复 / 取消、不提供替成员验证按钮、不提供任务改派。验证需其他成员在会话中调用 `team_verify`；建队沿用会话内 `team_create`。
- 暂停 / 恢复 / 取消将在可信管理者身份、权限（`harmes_team_manage`）与预算限制经宿主验证后再评估；届时需二次确认、禁用重复点击、以服务端回执为准，终态不提供恢复 / 取消。

## 演示模式与离线原型

- 原生插件演示模式：窗口选项 `{demo: true, scenario: "freetier"}`（场景 id 见 `DEMO_SCENARIOS`：`first-run`、`normal`、`auth-failure`、`freetier`、`duplicate-terminal`、`accepted-over-budget`、`completed-unaccepted`、`out-of-order`、`long-list`）；演示模式始终显示「演示数据 · 离线夹具」，不调用 `Server.RpcAsync`。
- 离线原型（`tools/panel-demo/index.html`）：直接用浏览器打开即可；复用 `plugin/gui` 的模型、夹具、控制器与视图，仅以 DOM 渲染器替换宿主 `ui` 库；页面顶部固定标注「离线原型 · 演示数据」。左侧纵向流程「发现预算异常 → 展开预算 → 查看离线成员 → 打开重叠任务 → 核查结果与证据」可点击，支持 9 个场景、360/420/720/1100 宽度、深/浅主题与键盘。
- 构建与校验：

  ```bash
  node tools/panel-demo/build.mjs            # 生成 panel-demo.bundle.js
  node tools/panel-demo/build.mjs --check    # 校验生成物是否最新
  node tools/panel-demo/verify.mjs           # CDP 驱动无头 Chrome：19 项交互检查 + 截图（需本机 Chrome/Edge）
  ```

- 关键截图（演示数据）：`docs/assets/panel/running.png`、`budget-exhausted.png`、`results-acceptance.png`、`tasks-overlap.png`、`narrow-light.png`。

## 核验边界

| 类别 | 内容 |
|---|---|
| 已在宿主验证 | GUI 插件清单在 OpenCode Desktop v2.7.0（隔离配置目录）Extensions 列表加载为 `Harmes 0.4.1-dev`，无插件错误；宿主 GUI contract 为 1.23。服务端 RPC 与工具行为经真实宿主无模型预检（`tools/preflight-stub`，63 + 7 项）与真实模型试跑验证。 |
| 仅夹具 / 假宿主验证 | 面板四页全部视图、状态机、事件去重与缺序、跨会话隔离、预算超额、独立验收缺失、权限不足、重连、终态通知去重：`plugin/test/gui-controller.test.ts`、`gui-render.test.ts`（Node 假 `ui` 库）与 `tools/panel-demo/verify.mjs`（无头浏览器 + 离线原型）。 |
| 尚未支持 / 未验证 | ① 面板本体（`PanelSpec.render`）在真实宿主中实际渲染与交互未验证（无头场景无打开侧栏面板入口，`--plugin-index` 本机无输出，`--script` 格式未公开）；② 运行时未持久化独立验收记录，真实团队「结果」页第二行通常为「尚无独立验收记录」；③ 金额无统一来源；④ 暂停 / 恢复 / 取消等写操作未实现；⑤ 离线原型视觉质量未达交付水准，UI 打磨暂停，原型仅保留为逻辑与交互验证载体。 |
