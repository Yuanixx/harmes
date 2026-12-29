# M1 · OpenCode v2.7.0 架构分析与 Harmes 对接设计

> 依据：`anomalyco/opencode` tag `v2.7.0`（commit `0bca64a044e2313bc4120aabb9b7eef995dcee1c`）的
> `specs/v2/session.md`、`specs/v2/tools.md`、`specs/v2/event-stream-architecture.md`，
> 以及 `packages/core/src/session/*.ts`、`packages/core/src/tool/runtime.ts`、`packages/core/src/permission/policy.ts`、全量 git tree。
> 每条结论后附来源；未读过的文件不作断言。证据台账见 `docs/EVIDENCE.md`。
>
> **2026-12-29 M2 核实**：本文第 2、3 节与「尚未验证」中标注为待核的签名、跨会话通道、权限与事件路径已逐行核对源码，结论与更正见 [`docs/M2-access-points.md`](M2-access-points.md)。凡两文冲突处以 M2 为准。

## 0. 十条关键结论

1. 上游是 Bun + TypeScript monorepo，核心在 `packages/core`，公共契约在 `packages/protocol`/`packages/schema`，HTTP 在 `packages/server`，界面是 `packages/cli` + `packages/tui` + `packages/desktop`。
2. v2 的会话是**事件溯源 + 投影**模型：`Session.prompt(...)` 先写入持久化的 `session.inbox.enqueued`，投影插入 `session_inbox` 行，投递后再投影成可见消息（`specs/v2/session.md`）。
3. 收件箱天然支持**异步注入并带两种投递语义**：`steer`（默认，在下一个 Safe Step Boundary 投递）与 `queue`（空闲时才投递）；还支持 `resume: false` 只记录不唤醒（`specs/v2/session.md`）。这正是“队友在工作时异步收到消息”的现成机制。
4. 执行是**进程内、按 Session ID** 的：`SessionExecution` 进程全局、只以 Session ID 为键；`SessionRunCoordinator` 的本地所有权规则是：显式 resume 加入同一会话的活跃执行；重复 wake 合并为一次后续 drain；**不同会话并发执行**；中断只停本地拥有的执行且**不删除待处理输入**（`specs/v2/session.md`）。
5. subagent 是**父子会话**关系，而不是对等 Agent：`SubagentJob`（start/rehydrate）、`subagent-depth`、`subagent-completion`、`stop-tree`、`doorbell` 都围绕父子/树形结构（`packages/core/src/session/subagent-*.ts`、`stop-tree.ts`、`doorbell.ts`）。**Harmes 需要的对等通信、动态指挥、跨会话补位没有内建，必须新建。**
6. 工具是单一结构体 `Tool.make({description,input,output,execute})`，每个调用拿到 `Tool.Context { sessionID, agent, messageID, callID, progress }`；工具按作用域 `Tools.register` 注册，最新注册生效，关闭作用域即撤销（`specs/v2/tools.md`）。
7. 权限由可信工具自己 `PermissionV2.assert(...)`，策略评估与审批由权限服务负责；取消语义是 **Effect interruption**，工具不得把中断/缺陷转成模型可见失败（`specs/v2/tools.md`）。
8. 事件流：Core `EventV2.listen()` 单订阅 → Server `EventFeed` 统一过滤、编码一次 → 每连接一个容量 4096 的 dropping queue，超限只踢该连接；持久会话事件是 **Session 作用域**的 `sessions.log({sessionID, after, follow})`（`specs/v2/event-stream-architecture.md`、`session.md`）。
9. 本地执行归属在进程内，源码明确写道：**“Event replay ownership is separate from Session execution ownership. Local execution remains process-owned until clustering introduces an explicit placement and fencing protocol.”** 因此团队运行时应当**同进程内编排多个会话**，不要跨进程假设所有权。
10. v2.7.0 的 release notes 明确了近期的演进方向：subagent 等待后台工作、compaction 检查点保留 subagent 与活跃 job、新增 `opencode_api` 权限、`webfetch` 并入 Code Mode `fetch`（`GET /releases/latest` body）。做集成时要对齐这些行为。

## 1. 会话与执行（Harmes 最关心的部分）

```text
prompt ──▶ session.inbox.enqueued (durable)
               │ projection
               ▼
          session_inbox 行（未投递前对模型不可见）
               │  runner 在 Safe Step Boundary 投递（steer）/ 空闲投递（queue）
               ▼
          session.inbox.delivered ──▶ 可见 user / synthetic message ──▶ Step
```

- 投递模式：`steer` 默认，在下一个安全步边界按入队顺序投递，遇到 compaction / move 控制项会先停；`queue` 在会话空闲边界取一条（`session.md`）。
- 幂等：复用 Session ID 即接续；同 Session 同类型的 inbox item 重试是幂等的；跨 Session/跨类型复用会失败（`session.md`）。
- 持久化 claim：进程内忙碌期开始时写 write-ahead claim，成功/失败/用户中断会释放，崩溃则保留，重启后恢复并限制重试次数；**不保证 provider 请求或工具副作用的 exactly-once**（`session.md`）。
- 中断：`SessionRunCoordinator` + Effect interruption；中断**不删除 pending input**（`session.md`）。

## 2. 对 Harmes 四个关键问题的回答

### Q1 通信是什么技术形态？

**结论：混合——存储与扇出用 Harmes 自建 TeamBus，投递复用 OpenCode 的 per-session 收件箱（steer 语义）。**

理由（**M2 已核实并更正**）：OpenCode v2.7.0 的 inbox 绑定 Session ID，但仓库里**已存在跨会话通道**：`packages/core/src/tool/plugin/cross-session.ts` 的 `opencode.session.create` / `opencode.session.prompt` 两个工具，后者就是 `sessions.prompt({ sessionID, text, delivery: "steer"|"queue", metadata: { sessionOrigin } })`，并在 `context/compaction/generate` 三个 hook 里给跨会话用户消息插入来源提示。Harmes 不重复造投递通道，而是：

```text
Agent B 的 team.challenge
      │  1. 写入 team_message 表（发送者、performative、refs、evidence、tick）
      │  2. 写一条团队事件（进 EventFeed → UI/回放）
      │  3. 对每个目标 Agent：
      ▼
  Session.prompt / synthetic（resume: true, delivery: steer）
      → 目标会话的下一个 Safe Step Boundary 看到该消息
```

- 好处：不打断正在执行的步骤、不丢消息、可回放、天然有背压（queue 满/溢出语义可借 Server 侧）。
- 成本：每条跨会话消息都会真实进入目标会话上下文，必须计费与限额（对应原型里的 `token_budget` / `max_messages`）。
- **M2 已核实**：应走 `sessions.synthetic({sessionID, text, description, metadata, delivery})`（模型当用户输入读、不呈现为真人输入；`session/synthetic.ts:16-51`），或 `sessions.prompt({sessionID, text, delivery, metadata})`（`core/src/session.ts:244-248`、`session/prompt.ts:25-32`）。`delivery: "steer" | "queue"`、`resume?: boolean`（`inbox.ts:185-226`；`resume:false` 只入队不唤醒）。发到成员会话时须在正文或 hook 里写明来源与「这不是用户指令」（参考 `cross-session.ts:59-75`）。同 Location 建会话不需要 `external_directory` 权限；只有 `opencode.session.create` 工具在跨目录时才 `authorizeExternal`（`cross-session.ts:106-117`）。

### Q2 推理阶段“团队收益”靠什么生效？

OpenCode 里没有奖励函数，只有：验收标准（可执行检查）+ 预算 + 权限。落地方式：

- 验收：团队结束后，由**不参与执行的验收器**（独立进程/脚本，或 `bash` 工具在隔离目录里跑测试）检查目标标准；原型 `harmes/acceptance.py` 就是这个角色，它真实起子进程跑 unittest、FTS5 查询与 CLI。
- 收益：`R_team` 仅作为结果记账与复盘输入（所有成员同一数值），**不进入任何单 Agent 打分**。
- “群体共识不代表正确”的工程约束：共享世界状态里的 `claim` 分 `hypothesis / confirmed / refuted`，只有带可复现证据（`evidence` 字段）的 `confirmed` 才能作为门禁；`challenge` 必须携带证据才触发返工。

### Q3 谁有权“停”，粒度是什么？

- OpenCode 已有粒度：**按会话的执行中断**（Effect interruption），且不删待处理输入；`stop-tree.ts` 可做父子会话的级联停止。
- Harmes 应新增会话之上的**团队级状态机**：`paused`（不再投递新任务消息，但保留 inbox 与控制项）/ `budget_exhausted`（不再唤醒新步骤）/ `cancelled`（对受影响会话逐个 interrupt）。
- 目标变更：不要改写既有历史；做法是 interrupt 受影响的执行 + 追加控制项（新目标/约束）+ 唤醒受影响的会话。`session.md` 已把 `compaction`、`move` 作为 control item 走同一 inbox，团队级控制项可以沿用同一模式。

### Q4 重复劳动与文件冲突：隔离还是互斥？

- 源码事实：`packages/core/src/worktree` 与 `handlers/worktree.ts` 存在；release notes 提到 `worktree_create` 受 `edit` 权限约束，`session.create` 受 `external_directory` 约束。说明**按 Agent 开 git worktree 做隔离在能力上可行**。
- 建议：第一版在同一工作区用**任务认领 + 文件租约**（简单、便于观察冲突与补位）；第二阶段给每个 Agent 配 worktree，结束时在团队层做合并与冲突裁决（合并本身也是一个可认领的团队任务）。

## 3. Harmes 模块 → OpenCode 落点映射

| Harmes 模块 | 处理 | 落点（v2.7.0） |
|---|---|---|
| Team Runtime（生命周期/调度） | 新建 | **M2 修订**：v1 做成内建插件 `packages/core/src/plugin/harmes.ts`（注册进 `internal.ts` 的 `pre` 列表，同 `GoalPlugin.Plugin`），用 `ctx.storage`（SQLite KV，插件命名空间）+ `ctx.rpc`（`POST /api/rpc/:rpcID/:method`，事件 `rpc.<id>.<name>` 进 `/api/event`）+ `ctx.event.subscribe`。不新建 `packages/team`、不改 runner |
| Shared Goal | 新建（存储复用） | 插件 KV 存 `team` 状态（一个 team 一个 key + 进程内 KeyedMutex）；**不要**复用 `opencode.goal` 的按会话目标（`schema/src/goal.ts:28-32` 明确它按 Session 隔离） |
| Shared World State（claims/tasks/leases） | 新建 | 同上；事件经插件 RPC 事件进 SSE；需要索引/查询时再考虑 SQL 表 |
| Peer Communication | 新建 + 复用 inbox | Team 消息表（KV）+ `sessions.synthetic` / `sessions.prompt` 投递（`delivery:"steer"|"queue"`）；元数据带 `harmes:{teamID,msgID,performative,refs}`；复用 `cross-session.ts` 的来源提示做法 |
| Autonomous Planning | 新建（提示词 + 工具） | 每个 Agent 一个**独立根 Session**（`Session.create({location, agent, model, metadata, permissions})`，不带 `parentID`，避免被 `SubagentDepth` 当子代理限制），`metadata.harmes` 打标签 |
| Dynamic Coordination | 新建 | 运行时层协调权租约（带 TTL），存在团队 KV 状态里，不依赖 subagent 父子关系 |
| Conflict Resolution | 新建 | 文件租约 / worktree（`packages/core/src/worktree`）；v1 先用状态里的租约表 |
| Team Evaluation | 新建（外部验收器） | 复用 `bash` 工具在隔离目录执行，或独立进程 |
| Team Memory | 新建 | 插件 KV 项目级记忆 + 复盘写 `packages/core/src/skill` |
| Team Tools `team_*` | 扩展 | `ctx.tool.transform(editor => editor.add({..., options:{namespace:"team", permission:"team_..."}}))`；`Tool.Context` 已带 `sessionID/agent/messageID/id` + `tool.call`（`schema/src/tool.ts:39-60`）；effectiveName = `team_<name>`（`tool/runtime.ts:463-470`） |
| Team UI | 后续 | 读快照 `rpc.harmes.*` 方法 + 订阅 `/api/event` 的 `rpc.*` 增量；`/api/event` 已原生接纳 `rpc.` 前缀（`protocol/groups/event.ts:15-94`），无需改 `EventFeed` |
| 权限边界 | 复用 + 扩展 | `Permission.assert({action, resources, ...Permission.invocation(ctx)})`；`Session.create({permissions})` / `Session.setPermissions` 收窄成员规则；团队级权力（改目标/取消全队）OpenCode 无对应物，须由 Harmes 在团队状态里校验 |
| 构建与发布 | 复用后裁剪 | `turbo.json` / `bun.lock` 不动；Fork 后先禁用 28 个 workflow 中的发布/部署/机器人/巡检类（见 M2-repo-prep） |

## 4. M2 最小改造清单（按侵入度从小到大）

1. `packages/schema`/`packages/protocol`：新增 `TeamEvent`、`TeamMessage`、`TeamTask`、`TeamClaim` 的 schema 与公开事件类型。
2. `packages/core` 新增 `packages/team` 服务：World/Chat/Budget/Acceptance 的持久化与投影；只读消费 `Session` 事件，不改 runner。
3. 新增 `team_*` 工具（`team_observe/broadcast/message/challenge/propose/claim/release/handoff/request_help/offer_help/verify/assemble`），注册进 Location registry。
4. `packages/server/src/handlers/team.ts`：`POST /api/team`（建队）、`GET /api/team/:id`、团队事件并入 `EventFeed`。
5. `packages/cli`：`opencode harmes "<goal>"` 开关，保留原单 Agent 模式。
6. `packages/tui`：团队面板（小地图/通信/任务/验收）。

## 5. 尚未验证 / 风险

- **未运行上游构建或测试**（本地不装 Bun、不拉依赖）；所有 API 名称以 v2.7.0 源码与 spec 为准，集成时以 typecheck 为准。
- ~~`Session.prompt` 的 steer/queue 参数在源码里的确切字段名需要 M2 首日核对~~ → **M2 已核实**：`delivery: "steer" | "queue"`、`resume?: boolean`、`id?`、`metadata?`，默认 `steer`。完整签名与证据见 `docs/M2-access-points.md`。
- 团队事件若进入公共 `OpenCodeEvent`，按 `event-stream-architecture.md` 的编码一次/每连接队列设计，需要评估事件体积与 4096 容量。**M2 补充**：走插件 RPC 事件 `rpc.*` 可免改 schema，但 SSE 仍易失，UI 必须「快照拉取 + SSE 追增量」。
- 多进程/多实例：源码明确本地执行为进程所有，直到引入 placement/fencing；Harmes 第一版应限定单进程内多会话。
- 上游迭代快（v2.7.0 刚发布）：`opencode_api` 权限、subagent 后台任务语义都在近期变动，集成前需再对一次 release notes。
