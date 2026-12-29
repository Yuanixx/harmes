# ADR-0012：v0.4.1 用量拆分、终态投递幂等、任务重叠启发式与只读团队面板

- 状态：已采纳（2026-12-30）
- 关联：ADR-0006（预算账本）、ADR-0009（已读回执）、ADR-0010（成员生命周期）、ADR-0011（v0.4 管理入口与结果回传）
- 范围：插件运行时（`plugin/src/`）、RPC（`harmes.team`，新增 3 个只读方法）、GUI 插件（`plugin/gui/`，实验性 contract 1.23）、离线交互原型（`tools/panel-demo/`）、文档与 CI

## 背景

一次真实免费模型试跑（`opencode/deepseek-v4.1-flash-free`，Team `team_xl0ubjf9`，3 成员，目标「开发 Python 待办事项管理工具」，预算 200,000 tokens / 200 消息）暴露了三类问题：

1. **重复劳动**：成员 A 在消息中广播了分工提议，但结束时所有消息的已读回执均为 0；t1、t2、t5 的标题与文件范围相邻重叠。成员各自只看到「自己的任务 + 收件箱」，没有共享的任务/锁/消息状态视图，重复劳动只能靠模型自觉避免。
2. **用量不透明**：总消耗 200,308 tokens 中，非缓存输入 36,231、缓存读取 160,256（约 80%）、输出 2,312、推理 1,509；`team_result` 只给出总量与预算，用户无法区分「总处理量 / 生成量 / 缓存读取量」，也无法判断执行预算是否合适。
3. **终态结果重复投递**：manager 会话中出现三条相同的 `synthetic` 终态消息。原因在于终态可能在并发的收尾路径（最后一次工具调用后的完成检查与显式管理调用）中各触发一次投递，且投递发生在状态提交前后不一致的窗口内，宿主 synthetic 投递本身不幂等。

同时，用户要求按完整提示词开发一个只读可视化面板（概览 / 任务 / 动态 / 结果四页），用于在任务进行中观察团队局势，并在只读面板经核验后再开放暂停、恢复、取消。

## 决定

### 1. 终态结果投递的三层幂等（修复重复投递）

- **状态层**：`TeamState.manager.resultDeliveredAt` 在投递成功时写入；任何后续收尾路径读到该字段即不再投递。投递从状态提交的临界区内移出，改为提交后由 `deliverResultAfterCommit(teamID)` 执行（`runtime.ts`），并在共享互斥锁内二次检查。
- **持久层**：KV 中增加 `delivery/<teamID>` claim 槽；投递前以双次 settle + 租约占用槽位，崩溃重启后租约过期可被接管，避免进程内互斥在重启后失效导致重复。
- **宿主层**：投递给宿主 inbox 的 synthetic 消息带确定性幂等 id（`msg_` + `harmes-result-<teamID>` 的字母数字形式，如 `msg_harmesresultteamxl0ubjf9`；`idempotencyKey` 仍以 `harmes-result-<teamID>` 记录在 metadata 与事件中），即使前两层被绕过，宿主按 id 去重。真实宿主对 synthetic id 有 `msg_` 前缀校验，第一版直接用 `harmes-result-<teamID>` 被宿主以 `SchemaError(Expected a string starting with "msg_")` 拒绝，导致终态投递失败（`team.result_delivery_failed`）；该缺陷由真实宿主无模型预检发现并修复，修复后 verify 63/63 + persist 7/7 恢复全绿。
- 失败语义不变：投递失败写 `manager.resultDeliveryError` 并记 `team.result_delivery_failed`，团队状态不丢，`team_status` / `team_result` 仍可查询；历史中的每次 `team.result_delivered` 事件保留，用于排查重复/重放。
- 进程级共享互斥通过 `Symbol.for("harmes.runtime.sharedMutex.v1")` 挂在全局，避免同一宿主内多份运行时实例各持一把锁。

### 2. 用量分量账本（总处理量 / 生成量 / 缓存读取量 / 金额分开展示）

- 新增 `TokenBreakdown { input, output, reasoning, cacheRead, cacheWrite }`；`MemberUsage.breakdown` 与 `TeamUsageLedger.breakdown` 记录各分量，跨采样按分量分别取增量后累加（`growBreakdown`），不从总量倒推。
- 宿主能力探测：`host.usageDetail(sessionID)` 存在时读取分量明细；缺失时账本只记总量，`breakdown` 不伪造。
- 口径：`总处理量 = input + output + reasoning + cacheRead + cacheWrite`；`生成量 = output + reasoning`；`缓存读取占比 = cacheRead / 总处理量`。缓存读取计入总处理量（与预算耗尽判定同一口径）。
- 金额仅在宿主提供 `cost` 且带 `source` 时展示；没有来源时显示「未提供金额来源，不显示估算」，不做单价推算。
- `formatTeamResult` 增加 `Usage split (observed growth): ...` 一行；`team_status` / `team_result` 的结构化记录包含 `breakdown`。

### 3. 共享世界状态：任务重叠只作启发式提醒

- 快照新增 `overlaps: TaskOverlap[]`（`a`、`b`、`score`、`reasons`：共享文件 / 共享关键词 / 标题相似度），由 `findOverlappingTasks` 在快照生成时计算。
- 重叠只用于提醒与展示：不自动取消、不合并、不重新分配任务，也不改变任务状态；事件流在创建/认领时发出提醒，但不写回任务。
- 消息的「已送达」与「已读回执」继续分开记录（ADR-0009）；面板展示 `readBy` 时明确区分「发送失败 / 已送达 / 未收到已读回执」，查看面板不会替成员标记已读。这直接回应试跑中「广播了分工但回执为 0」的可见性问题：回执为 0 是事实，需要成员自己 `team_observe {markRead:true}`，面板只负责如实显示。

### 4. 只读面板：服务端严格限定访问范围

- 在现有 RPC `harmes.team` 上新增 3 个只读方法：`panelScope`、`panelSnapshot({teamID})`、`panelEvents({teamID, afterSeq?, limit?})`；不新增写方法，不改变任何团队状态。
- **授权在服务端完成**：调用者身份由宿主提供的会话决定，服务端仅允许 `manager.sessionID` 或 `members[].sessionID` 读取；无 manager 的旧版 / RPC 团队仅成员可见；不读取前端传入的任意 sessionID、actor 标签或团队 ID 做授权。无权返回 `{ok:false, error:{code:"panel_forbidden", ...}}`，前端只做展示，不做过滤式授权。
- `panelScope` 只返回调用会话可见团队的摘要（teamID、目标、状态、角色、未读数、任务/成员计数、创建时间）；`panelSnapshot` 只返回界面所需字段（目标、验收标准、约束、manager 会话与模型、成员状态与用量拆分、任务、文件锁、重叠、最近消息、独立验收记录、预算、事件序号）；`panelEvents` 分页返回事件并给出 `truncated`。不返回 API key、鉴权头、系统提示词、隐藏推理或原始模型输出。
- 增量同步模型：先订阅 `rpc.harmes.team.event` 再取快照；事件信封 `{teamID, seq, at, type, memberID?, taskID?, messageID?, data?}`；按 `teamID + seq` 去重，跳过 `seq <= 快照.eventSeq`；缺序、未知事件类型、重连时合并触发一次快照刷新，不做高频轮询。
- 快照缓存按 `sessionID + teamID` 分桶（`ScopedCache`），切换会话或团队时丢弃旧请求的迟到响应（`RequestGuard` / 加载令牌）。
- 终态提示：`TerminalNoticeTracker` 以「团队 + 终态转换」为键去重；关闭后切换页签、重连或重复收到相同通知不再弹出；键持久化在宿主 `Store`（`terminal-notices`）。历史投递事件保留在「结果」与「动态」中。

### 5. GUI 插件：独立 ID、最小能力、只读

- `plugin/gui/plugin.toml`：`id = "harmes"`（满足 `^[a-z][a-z0-9-]{0,63}$`），`contract = "1.23"`，`capabilities = ["server-rpc"]`；GUI ID 与服务端 RPC ID `harmes.team` 分离，不把 RPC ID 当 GUI ID。
- `package.json` 新增导出 `"./gui-experimental": "./gui/plugin.toml"`，保留 `.` 与 `./install`；`files` 增加 `gui`。
- `plugin/gui/init.ts`：`plugin.defineWindow` 中 `ctx.AddCommand`（「Harmes: 打开团队面板」，支持 `/harmes`）与 `ctx.AddPanel`（`id: "team-panel"`，宽 420，移动端 `kind: "tab"`，图标 `icons/team.svg` 以 `harmes:team` 引用）；`render` 同步且只读缓存值，经 `view.Memo` 按版本缓存；打开面板、切换页签、刷新都不调用模型、不创建团队、不改变团队状态；关闭面板释放订阅与定时器。
- 界面与数据分离：`gui/model.ts`（纯函数视图模型：`buildPanelView`、`buildBudget`、`buildOverview`、`buildTasks`、`buildActivity`、`buildResultView`、`buildCopySummary`、`EventStreamSync`、`TerminalNoticeTracker`、`createRpcDataSource`、`createFixtureDataSource`）；`gui/state/controller.ts`（host 无关状态机 `PanelController`）；`gui/views/*`（纯函数渲染，仅依赖传入的 `ui` 库与语义色 token）；`gui/fixtures.ts`（12 个脱敏夹具、9 个演示场景）。
- 数据源可替换：真实适配器 `createRpcDataSource` 与离线夹具 `createFixtureDataSource` 实现同一 `PanelDataSource` 接口，视图无法区分，只有 `state.demo` 标记与「演示数据 · 离线夹具」徽标不同。
- 结果页固定两行且允许结论不同：第一行「团队执行（服务端状态）」展示服务端状态、原因、reward、已验证任务数与未完成项；第二行「交付物验收（独立验收）」逐条关联验收记录，无记录时显示「尚无独立验收记录」。`completed`、`reward=1`、全员离线或某条“测试通过”消息都不能替代独立验收；已验证任务数不换算为「目标完成百分比」。

### 6. 离线交互原型与宿主核验的边界

- `tools/panel-demo/` 用 Node 内置 `stripTypeScriptTypes` 把 `plugin/gui` 的纯逻辑模块打包为浏览器脚本，仅以 DOM 渲染器替换宿主的 `ui` 库；页面始终标注「离线原型 · 演示数据」，不连接真实团队、不加载到宿主、不调用模型。`verify.mjs` 通过 CDP 驱动无头 Chrome 检查纵向流程、键盘、通知去重、乱序回放、权限范围、响应式与主题，并输出截图到 `docs/assets/panel/`。
- 真实宿主核验：本机 OpenCode Desktop v2.7.0 以隔离配置目录 + `--plugin-dir plugin/gui` 启动无头 `--scene plugin-inspector`，Extensions 插件列表加载并显示 `Harmes 0.4.1-dev`、描述、路径、Reload 按钮与开关，无插件错误；内置调试面板显示宿主 GUI contract 为 `1.23`。**面板本体（`PanelSpec.render`）尚未在真实宿主中实际打开并截图**：可用的无头场景不提供打开侧栏面板的入口，`--plugin-index` 在本机无输出，`--script` 输入格式未公开。此项列为未验证缺口，不以离线原型或静态截图代替。
- 独立验收记录目前只存在于夹具与外部验收脚本的证据中，运行时 `TeamState` 尚未持久化 `acceptance` 字段；真实团队的「结果」页第二行在没有验收来源时会如实显示「尚无独立验收记录」，这是已知的服务端字段缺口。

## 影响

- 正面：终态重复投递在状态、持久层与宿主三层收敛；预算与用量可按分量核对；重叠与未读在面板中可见但不越权改变团队；面板访问范围由服务端强制；离线原型与单元测试共用同一套视图模型与控制器，避免「演示一套、真实一套」。
- 代价：快照与事件数据结构扩展，旧版快照缺失字段时须按缺省文案渲染（`legacy-minimal` 夹具覆盖）；`plugin/gui` 依赖宿主实验性 GUI 契约 1.23，升级宿主后需以 `--write-plugin-types` 重新生成类型并对比 `host.d.ts`；`tools/panel-demo/panel-demo.bundle.js` 为生成物，需在 `plugin/gui` 变更后重新构建（`build.mjs --check` 可校验）。
- 未决：面板本体在真实宿主中的渲染与交互未验证；运行时未持久化独立验收记录；金额缺少统一来源；暂停/恢复/取消等写操作按计划留待只读面板在宿主中验证之后；离线原型的视觉质量经用户反馈不佳，UI 打磨暂停，原型仅作为逻辑与交互验证载体保留。
