# tools/preflight-stub — 真实宿主、无模型预检

用**真实** `opencode v2.7.0 serve` + **本地 OpenAI-compatible stub** 验证 Harmes 插件在真实宿主中的行为，
全程不调用任何真实模型或外部 API（stub 固定返回 `"OK"`，usage 固定 130 tokens；收到 `[[call: <tool> {...}]]`
标记时返回 OpenAI `tool_calls`，由真实宿主执行真实注册的 `team_*` 工具）。

## 一键运行

```bash
cd E:/hermes && node tools/preflight-stub/run.mjs
```

可选环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `OPENCODE_BIN` | `C:/Users/faker/AppData/Local/Programs/ai.opencode.desktop/opencode-cli.exe` | 真实宿主 CLI |
| `STUB_PORT` | `4199` | 本地 stub 端口 |
| `HOST_PORT` | `4198` | 真实宿主端口 |
| `HARMES_EVIDENCE_DIR` | `out/first-task/C/preflight-stub-closure` | 证据输出目录 |
| `HARMES_KEEP_TEMP` | 未设置 | `1` 时保留隔离临时目录（config/data/state/cache/work） |

`run.mjs` 在系统临时目录下创建隔离的 `OPENCODE_CONFIG_DIR` / `XDG_*`（不读写用户真实配置），
依次执行：启动 stub → 启动真实宿主 → `verify.mjs` → 停止并**用同一数据目录重启宿主** → `persist.mjs` → 清理。

## 文件

| 文件 | 作用 |
|---|---|
| `run.mjs` | 编排：隔离配置、启动/重启宿主、运行检查、清理 |
| `stub-server.mjs` | 本地 OpenAI-compatible stub（`/v1/models`、`/v1/chat/completions` 流式/非流式）；日志记录请求、`teamTools`、脚本化调用、响应 `toolCallId`、请求末尾 `lastToolCallId/lastToolText` |
| `verify.mjs` | Skills 发现 + 闭环 + 生命周期 + 管理入口 + 文件锁 + 工具暴露检查，写状态/摘要/投递/重启前快照与 `request-accounting.json` |
| `persist.mjs` | 宿主重启后的持久化检查：团队状态（含 managed）与 synthetic 投递（含 manager 的 `kind:"result"`）是否原样恢复 |

## 检查项

**verify.mjs**

- 宿主加载 `harmes.team` 插件且状态 `active`。
- **Skills 发现（ADR-0011）**：`GET /api/skill` 同时列出 `harmes` 与 `team-collaboration`；全局（`<configDir>/skills/harmes/SKILL.md`）与项目（`<workdir>/.opencode/skills/team-collaboration/SKILL.md`）两条发现路径均生效，写 `skills-discovery.json`。
- **闭环团队**（A/B/C，预算 50000 / 30 条消息）：
  - A 通过真实 `team_create_task` 建 t1、t2（t2 依赖 t1）；任务创建通知发给 B、C（synthetic `kind:"notice"`，带 `taskID`），不发给创建者 A，不计消息预算（`messagesSpent=0`）。
  - B 通过真实 `team_claim` 认领 t1；`team_message {to:"Ada"}` 按姓名解析为 A（`to:["A"]`）；A 的会话消息中出现 `kind:"message"` 的 synthetic 投递；工具返回 `Sent m1 to A.`。
  - **已读/未读（ADR-0009）**：A 普通 `team_observe` 显示 `Unread for you: 1 (m1)` 但不落回执；`team_observe {markRead:true}` 返回 `Marked read: 1 (m1)` 并在 `m1.reads` 记录 A、追加一条 `message.read` 事件（`memberID:"A"`、`messageID:"m1"`、`data.via:"observe"`）；重复 `markRead` 幂等（`Marked read: 0`，回执/事件各仍 1 条）且 `messagesSpent` 仍为 1；完成态事件序列含 `message.read`。
  - B `team_complete` t1 → A `team_verify`（非作者）；C 认领 t2（依赖 t1 已完成）→ 完成 → B 验证。
  - 最终 `team_verify` 的真实宿主工具 part 必须为 `completed`（不能是 `aborted`）；验证后等待异步 `finalizing` 进入终态（有界轮询），不得立即读取一次；团队 `completed` / `reward=1`；两任务均 `verified` 且验证者非作者；事件含 `task.created/claimed/completed/verified` 与 `team.completed`。
  - **成员生命周期事件（ADR-0010）**：每个成员均有 `member.busy` 与 `member.idle`；完成者（B/C）有 `member.idle(task_completed, status=available)`；完成后全员 `idle` 且每人有 `member.idle(team_completed, status=idle)`。
  - 完成后再调 `team_create_task` 被拒（`team_not_running`）；团队结构/消息/`messagesSpent` 不变、无新 `task.created`。冻结结算快照（`budget.tokensObserved`、`outcome`、`usageIntegrity.settlementSnapshot`）保持不变；该主动探针若带来额外会话用量，只进入 `usageIntegrity.lifetimeUsage`（late tokens），属于测试探针而非自主收尾开销。
- **生命周期团队**（A/B，预算 50000 / 20 条消息，**创建时带初始任务 t1**）：
  - 初始任务：`task.created` 事件（`taskID:"t1"`、`memberID:"A"`）存在；初始任务通知只到其他成员（B 的 synthetic `kind:"notice"` 带 `taskID:"t1"`，创建者 A 无）。
  - `pause` → `paused` + `team.paused`，并为每个活跃成员发 `member.interrupted(why=paused)`（2 条，成员不置 offline）；暂停期间 `tell` 被拒且不落消息。
  - `resume` → `running` + `team.resumed`，并为每个活跃成员发 `member.resumed`（2 条）。
  - `cancel` → `cancelled` / `reward=0` + `team.cancelled`×1 + `member.offline`×2，成员全部 offline，后续 `tell` 被拒。
- **管理入口团队（v0.4，ADR-0011；`POST /api/session {title, agent:"build"}` 创建的普通会话作为 manager）**：
  - 普通会话调用 `team_create` 建出团队与 3 名独立成员；状态记录 `manager.sessionID`，成员继承 manager 的 `agent`；3 名成员均收到共享目标简报。
  - `team_list` 只列该 manager 的团队；`team_status` 返回含 manager 元数据的视图。
  - 防递归与上限：同一 manager 同时第二个 active 团队被拒（`team_limit`）；超配置上限的预算被拒（`budget_limit`）；成员会话建队被拒（`member_cannot_create_team`）；成员调用管理工具被拒（`not_team_manager`）。
  - `team_pause` / `team_resume` 生效（actor `"manager"`）。
  - **文件锁**：A 锁 `src/app.ts` 成功；B 锁规范化后相同的 `SRC//app.ts` 被拒（`file_locked`）；A `team_unlock_file` 释放成功。
  - 成员建任务→认领→完成→交叉验证 → 团队 `completed` / `reward=1`，`manager` 记录保留。
  - **结果回传**：manager 会话收到 `kind:"result"` 的 synthetic（`status=completed`、`reward=1`、正文含证据）；`team_result` 返回完整结构化记录且结果只投递一次。
  - 终态团队释放 manager 名额：再建第二团队并 `team_cancel` → `cancelled` 且回传 `cancelled` 结果；写 `managed-state.json`、`managed-summary.json`。
- 27 个 `team_*` 工具全部暴露给模型（从 stub 收到的请求 `tools` 列表取证，`missing=- extra=-`）。
- **请求计数与分层时间（P1）**：写 `request-accounting.json`；用响应 `tool_call_id`/末尾 `lastToolCallId` 区分 `normalToolCall`/`normalToolContinuation`、`finalVerifyRequest`、`finalizationExtraRequest`、`activeTerminalProbe`（完成后主动 `team_create_task` 被拒探针）与 `managerResultDelivery`（synthetic `final result` 消息触发的请求）。分别记录 `finalVerifyRequestSentAt`（stub 收到 HTTP 请求）、`finalVerifyToolPart.*`（宿主 tool part 持久化时间）、`stepEndedObservedAt`/`executionInterruptedObservedAt`/`memberInterruptedObservedAt`/`usageSampledObservedAt`（Harmes 事件接收时间，非宿主操作时间）及 `finalizationExtraRequests` 明细；请求已发出不等价于推理完成、计费或工具执行。
- **归因**：RPC 与 managed 共用同一逻辑，按最终验证任务的 `verifiedBy` 得到 `verifierID`，只匹配本次 finalization window（`team.finalizing` → `team.completed`）内该成员的 `step.ended` / `execution.interrupted` / `member.interrupted`；`memberInterrupted` 记录 `{at,memberID,why}`，无匹配为 `null`，不会把空闲队友的 `finalizing` 中断算到验证者。`usageSampledObservedAt` 保留团队总用量与原始 `data.members[]`，另在 `verifierUsage` 给出验证成员归因。
- **Manager 回传与长会话**：`managerResultDelivery` 分开记录全局回传请求/通知数与单队（`managedTeam*` / `resultNotices.byTeam`）；`teamResultToolCallId` 绑定正式 manager `team_result` 调用窗口内的实际 `tool_call_id`（不取全局第一次 `team_result`）。消息读取使用 `type=synthetic&limit=...&order=asc` + `cursor.next` 完整分页；**OpenCode 2.7.0 禁止 cursor 与 order 同时传入（HTTP 400 InvalidCursorError）**，因此仅首页带 `order=asc`，cursor 页只带 `type/limit/cursor`（由 `message-query.mjs` 统一构造，回归测试 `node --test tools/preflight-stub/message-query.test.mjs`）；预检用 `limit=1` 强制多页验证 manager 通知，persist 重启后同样分页验证。
- **可选严格预检**：默认只记录统计并分别报告工具完整性与请求次数；设置 `HARMES_PREFLIGHT_STRICT=1` 时额外要求 closure/managed 的 `finalizationExtraRequests` 均为 0，且两个最终 `team_verify` part 均为 `completed`。工具完整性断言始终保留，不依赖严格开关。

**persist.mjs（宿主在同一数据目录重启后）**

- 闭环团队状态与重启前逐字节一致（status/reward/tasks/messages/budget/events）。
- 生命周期团队状态与重启前逐字节一致。
- 恢复后的闭环团队为 `completed` / `reward=1` / 2 个非作者验证任务。
- 恢复后的生命周期团队为 `cancelled` / `reward=0` / 全员 offline。
- managed 团队状态与重启前一致（`status=completed`，`manager.resultDeliveredAt > 0`）。
- manager 会话中的 `kind:"result"` 投递重启后仍为 1 条。
- 三个闭环成员会话的 synthetic 投递（brief / notice / message）在重启后仍在会话消息日志中。

## 证据（`out/first-task/C/preflight-stub-closure/`）

`verify-summary.json`、`skills-discovery.json`、`closure-state.json`、`closure-summary.json`、`closure-deliveries.json`、
`lifecycle-state.json`、`lifecycle-summary.json`、`managed-state.json`、`managed-summary.json`、
`request-accounting.json`、`pre-restart-state.json`、`persistence-summary.json`、`stub-requests.log`、`host-server.log`。

## 观察与限制

- 真实宿主的 `GET /api/session/:id/inbox` 不返回 synthetic 投递（恒为空数组）；投递证据取自
  `GET /api/session/:id/message` 中 `type:"synthetic"` 且带 `metadata.harmes` 的消息。
- `GET /api/plugin` 只列出插件条目（`harmes.team`），不列工具；27 个 `team_*` 工具是否暴露给模型，
  由 stub 记录的 OpenAI 请求 `tools` 名称取证。
- 最终验证会产生异步 `finalizing`（中断等待执行结束 + 稳定用量 hold），预检必须等待终态；不能把工具 part 已返回当作团队已 `completed`。
- **额外模型请求与时间分层**：OpenCode 2.7 在 `session.step.ended` 之后才异步把事件投递给插件，而 runner 可能已开始下一步 provider 请求；插件用 `experimental.step` hook 尽量在下一请求前 interrupt，但 hook/中断仍可能竞态，不能保证请求零额外发出，也不能从 stub 记录推断真实模型计费。`request-accounting.json` 只陈述 stub 实际收到的请求、宿主 tool part 完成时间与 Harmes 事件接收时间，三者不混同。`managerResultDelivery` 通过 synthetic 正文中的 `[Harmes … final result]` 标记归类；`team_result` 工具调用另有 `tool_call_id`。
- Skills 发现证据取自真实宿主 `GET /api/skill`（返回 `location/data[{id,name,description,path,content}]`）；
  它证明 Skill 文件可被发现，不证明成员模型实际读入并遵循。
- 通知合并/限流默认开启（30ms / 500ms / 20 每分钟），个别通知检查前会等待目标成员收到对应 `notice`。
- 脚本化工具调用由 stub 返回 `tool_calls` 驱动，**不是真实模型决策**；它证明真实宿主的工具注册/执行、
  消息投递、事件记录、取消与重启持久化，不证明模型会自主协作（那需要 run-3）。
- 旧证据 `out/first-task/C/preflight-stub/`（J12：`session.usage.updated` 结算/熔断/冻结）保留不动。
