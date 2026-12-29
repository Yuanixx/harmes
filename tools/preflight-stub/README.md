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
| `stub-server.mjs` | 本地 OpenAI-compatible stub（`/v1/models`、`/v1/chat/completions` 流式/非流式）；日志记录请求数、`teamTools` 列表、脚本化调用 |
| `verify.mjs` | 闭环 + 生命周期 + 工具暴露检查，写状态/摘要/投递/重启前快照 |
| `persist.mjs` | 宿主重启后的持久化检查：团队状态与 synthetic 投递是否原样恢复 |

## 检查项（42 + 5）

**verify.mjs（42 项）**

- 宿主加载 `harmes.team` 插件且状态 `active`。
- 14 个 `team_*` 工具全部暴露给模型（从 stub 收到的请求 `tools` 列表取证，`missing=- extra=-`）。
- **闭环团队**（A/B/C，预算 50000 / 30 条消息）：
  - A 通过真实 `team_create_task` 建 t1、t2（t2 依赖 t1）；任务创建通知发给 B、C（synthetic `kind:"notice"`，带 `taskID`），不发给创建者 A，不计消息预算（`messagesSpent=0`）。
  - B 通过真实 `team_claim` 认领 t1；`team_message {to:"Ada"}` 按姓名解析为 A（`to:["A"]`）；A 的会话消息中出现 `kind:"message"` 的 synthetic 投递；工具返回 `Sent m1 to A.`。
  - **已读/未读（ADR-0009）**：A 普通 `team_observe` 显示 `Unread for you: 1 (m1)` 但不落回执；`team_observe {markRead:true}` 返回 `Marked read: 1 (m1)` 并在 `m1.reads` 记录 A、追加一条 `message.read` 事件（`memberID:"A"`、`messageID:"m1"`、`data.via:"observe"`）；重复 `markRead` 幂等（`Marked read: 0`，回执/事件各仍 1 条）且 `messagesSpent` 仍为 1；完成态事件序列含 `message.read`。
  - B `team_complete` t1 → A `team_verify`（非作者）；C 认领 t2（依赖 t1 已完成）→ 完成 → B 验证。
  - 团队 `completed` / `reward=1`；两任务均 `verified` 且验证者非作者；事件含 `task.created/claimed/completed/verified` 与 `team.completed`。
  - **成员生命周期事件（ADR-0010）**：每个成员均有 `member.busy` 与 `member.idle`；完成者（B/C）有 `member.idle(task_completed, status=available)`；完成后全员 `idle` 且每人有 `member.idle(team_completed, status=idle)`。
  - 完成后再调 `team_create_task` 被拒（`team_not_running`）；团队结构/消息/`messagesSpent` 不变、无新 `task.created`、`tokensObserved` 只增不减（被拒调用本身仍是一次真实会话轮次，产生 260 tokens 记账）。
- **生命周期团队**（A/B，预算 50000 / 20 条消息，**创建时带初始任务 t1**）：
  - 初始任务：`task.created` 事件（`taskID:"t1"`、`memberID:"A"`）存在；初始任务通知只到其他成员（B 的 synthetic `kind:"notice"` 带 `taskID:"t1"`，创建者 A 无）。
  - `pause` → `paused` + `team.paused`，并为每个活跃成员发 `member.interrupted(why=paused)`（2 条，成员不置 offline）；暂停期间 `tell` 被拒且不落消息。
  - `resume` → `running` + `team.resumed`，并为每个活跃成员发 `member.resumed`（2 条）。
  - `cancel` → `cancelled` / `reward=0` + `team.cancelled`×1 + `member.offline`×2，成员全部 offline，后续 `tell` 被拒。

**persist.mjs（5 项，宿主在同一数据目录重启后）**

- 闭环团队状态与重启前逐字节一致（status/reward/tasks/messages/budget/events）。
- 生命周期团队状态与重启前逐字节一致。
- 恢复后的闭环团队为 `completed` / `reward=1` / 2 个非作者验证任务。
- 恢复后的生命周期团队为 `cancelled` / `reward=0` / 全员 offline。
- 三个成员会话的 synthetic 投递（brief / notice / message）在重启后仍在会话消息日志中。

## 证据（`out/first-task/C/preflight-stub-closure/`）

`verify-summary.json`、`closure-state.json`、`closure-summary.json`、`closure-deliveries.json`、
`lifecycle-state.json`、`lifecycle-summary.json`、`pre-restart-state.json`、`persistence-summary.json`、
`stub-requests.log`、`host-server.log`。

## 观察与限制

- 真实宿主的 `GET /api/session/:id/inbox` 不返回 synthetic 投递（恒为空数组）；投递证据取自
  `GET /api/session/:id/message` 中 `type:"synthetic"` 且带 `metadata.harmes` 的消息。
- `GET /api/plugin` 只列出插件条目（`harmes.team`），不列工具；14 个 `team_*` 工具是否暴露给模型，
  由 stub 记录的 OpenAI 请求 `tools` 名称取证。
- 脚本化工具调用由 stub 返回 `tool_calls` 驱动，**不是真实模型决策**；它证明真实宿主的工具注册/执行、
  消息投递、事件记录、取消与重启持久化，不证明模型会自主协作（那需要 run-3）。
- 旧证据 `out/first-task/C/preflight-stub/`（J12：`session.usage.updated` 结算/熔断/冻结）保留不动。
