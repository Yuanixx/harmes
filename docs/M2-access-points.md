# M2 接入点核实 · Harmes × OpenCode v2.7.0

> 基线：`anomalyco/opencode` **v2.7.0**，commit `0bca64a044e2313bc4120aabb9b7eef995dcee1c`
> 方式：只读拉取该 commit 的源码树与文件（共 18,360 个 blob，未截断），逐文件核对签名；**未创建/修改任何 Git 仓库，未调用任何模型 API，未改上游代码**。
> 结论一句话：**四个接入点在 v2.7.0 上都已有可用面，且 OpenCode 自带一个跨会话工具（`opencode.session.*`）和一个同构的官方插件范式（`opencode.goal`）——Harmes 第一版应当是一个内建插件 + 少量 schema，而不是改 runner 或另起 `packages/team` 新服务。**

---

## 1. 四接入点总图（源码路径级）

```text
                        ┌─────────────────────────── User / UI / CLI ───────────────────────────┐
                        │  POST /api/rpc/harmes.team/<method>        GET /api/event (SSE)          │
                        │  packages/protocol/src/groups/rpc.ts:14     rpc.* events incl.            │
                        │                                             (core/src/rpc.ts:191)        │
                        └───────────────▲───────────────────────────────────────▲──────────────────┘
                                        │ ctx.rpc.register(def, handlers)        │ ctx.rpc.events.emit(...)
        ┌───────────────────────────────┴───────────────────────────────────────┴──────────────────┐
        │ 内建插件 "opencode.harmes"（建议落点：packages/core/src/plugin/harmes.ts + harmes/ 目录）   │
        │   注册：packages/core/src/plugin/internal.ts  pre/post 列表（同 goal 插件的接法）           │
        │   持久化：ctx.storage  → core/src/kv.ts（SQLite KV，自动按 plugin id 加命名空间 host.ts:814）│
        │   事件：ctx.event.subscribe({types:[...]})  同 goal.ts:354 的用法                           │
        │   工具：ctx.tool.transform(editor => editor.add({...}))  → 命名空间 team → team_*（runtime.ts:465）│
        │   权限：ctx.permission.assert({action, resources, ...Permission.invocation(toolCtx)})        │
        └───┬───────────────────────┬───────────────────────┬──────────────────────┬────────────────┘
            │                       │                       │                      │
 ① Agent↔Session          ② 消息投递               ③ 状态/事件/回放         ④ 权限
 Session.create(...)      sessions.prompt/synthetic   ctx.storage + ctx.rpc    Permission.assert
 packages/core/src/       packages/core/src/          Goal 同构范式 goal.ts   core/src/permission.ts
 session.ts:148/398       session.ts:244/173/281     event-feed.ts:72         permission/policy.ts
            │                       │                       │                      │
            ▼                       ▼                       ▼                      ▼
 独立根会话（无 parentID）   inbox.admit → 步边界 promote   KV 持久化 + rpc.* SSE   Session.create.permissions
 = 一个团队成员；不带        session/inbox.ts:185/313      (SSE 易失，4096 溢出)   + per-session Ruleset 覆盖
 parentID 就不会被          → 进入模型上下文               Session.log 可持久回放  (defaults→agent→session)
 SubagentDepth 拦住         (steer 中途/queue 空闲)
```

---

## 2. 接入点 ①：Agent 如何映射到 Session

**结论：一个团队成员 = 一个独立根 Session（`location` 建、不带 `parentID`），用 `metadata` 打团队标签，用 `permissions` 继承/收窄规则。**

| 事实 | 证据（v2.7.0） |
|---|---|
| 创建签名 | `Session.create(input)` — `packages/core/src/session.ts:148`、`:398`；`CreateInput` 在 `:97-108`：`{ id?, title?, agent?, model?, metadata?, permissions?, cwd?, location }` **或** `{ parentID }` |
| `metadata` 是任意 JSON 记录 | `packages/schema/src/session-metadata.ts:8`（`Schema.Record(String, Json)`，核心不解释键）；`Info.metadata` 在 `packages/schema/src/session.ts:59`。→ 可写 `metadata.harmes = { teamID, memberID }` |
| `agent` 是 Agent.ID，可运行中切换 | `Session.switchAgent({sessionID, agent})` — `session.ts:223` |
| 子代理是另一条路，且带深度限制 | `subagent.ts:162-163` 以 `parentID` 建子会话；`subagent-depth.ts` 默认上限 2；`cross-session.ts:79-85` 对超深度会话直接拒绝跨会话工具。→ **团队成员不要建成 subagent**，否则被当子代理对待 |
| 列表没有 metadata 过滤 | `ListFilter`（`packages/schema/src/session.ts:97-135`）只有 `order/search/parentID/archived/...`。→ **团队名册必须自己存**（KV 里 `members`），不能靠 `session.list` 反查 |
| 会话已有 token/费用统计 | `Info.tokens`（`TokenUsage.Info`）、`Info.cost`（`Money.USD`）、`time.busy/idle`、`outcome` — `schema/src/session.ts:36-49`。→ 团队预算可直接读每个成员会话的实际用量，而不是估算 |
| 别把成员的 `/goal` 打开 | `opencode.goal` 是**按会话**的自主续跑循环（`packages/core/src/plugin/goal.ts`，`schema/src/goal.ts:28-32` 明确「A Session's goal is its own: children and forks start without one」）。团队目标在会话之上；v1 建议在团队成员的 agent 配置里禁用 goal，避免两个循环同时驱动同一会话 |

---

## 3. 接入点 ②：团队消息如何投递到成员 Session

**结论：直接复用 `Session.prompt`（user 角色）或 `Session.synthetic`（用户不可见、模型当用户输入读）落到目标会话的 inbox；投递语义由 `delivery: "steer" | "queue"` 与 `resume` 控制。每一步的投递点由 inbox 的 promote 在「步边界」完成。**

### 3.1 已核对的调用签名（这就是 M1 标注「inbox 调用签名未验证」的答案）

| API | 签名（已核对源码） | 文件:行 |
|---|---|---|
| 服务级 prompt | `sessions.prompt({ sessionID, text, files?, agents?, skills?, metadata?, delivery?, id?, resume? }, onAccepted?)` | `packages/core/src/session.ts:244-248`；输入类型 `session/prompt.ts:25-32`；`resume`/`id` 在 `session.ts:42-45` |
| 单会话句柄 prompt | `handle.prompt({ text, files?, skills?, agents?, metadata?, delivery? })` | `session/session.ts:173-214`，`delivery` 默认 `"steer"`（`:185`） |
| synthetic | `sessions.synthetic({ sessionID, id?, text, description?, metadata?, delivery?, resume? })`；默认 `delivery: "steer"`，`resume: false` 只入队不唤醒 | `session/synthetic.ts:16-51` |
| 投递语义枚举 | `Delivery = "steer" \| "queue"`（Schema） | `core/session/inbox.ts:59-66`（Promotable/Reach）、`schema/src/session-inbox.ts` |
| 幂等 | 同 `id` 同 session 同 type 重放返回原项；跨 session/跨 type 复用 → `LifecycleConflict` | `inbox.ts:166-226`；HTTP 文档 `protocol/groups/session.ts:440-444` |
| 步边界提升 | `promote(sessionID, scope: "input"\|"steer")`：steer 在步边界被消费，queue 只在空闲边界取一条；`control` 可越过排队项 | `inbox.ts:54-66, 313` |
| 取消/改派/暂停 | `cancelInbox/steerInbox/queueInbox({sessionID, inboxID})`；`sessions.interrupt(sessionID, {resume?})`；`resume(sessionID)`；`wait(sessionID)` | `session.ts:205-210, 274, 279-280`；`session/session.ts:155-172, 307-322` |
| 持久日志/回放 | `sessions.log({ sessionID, after?, follow? })` 返回 `Stream<DurableEvent \| Synced>` | `session.ts:218-222`；HTTP `session.log` `groups/session.ts:879` |
| HTTP 等价物 | `POST /api/session/:id/prompt` 与 `/synthetic`（`delivery`, `resume` 都是 HTTP body 字段） | `groups/session.ts:437-465, 513-539` |

### 3.2 已有先例（M1 里「源码中未见对等通信通道」的判断需要更正）

`packages/core/src/tool/plugin/cross-session.ts` 已经实现了**两个模型可调用的跨会话工具**：

- `opencode.session.create`（`:93-159`）：`sessions.create({ location, agent, title?, model?, permissions? })`，并带 `permission.assert({action:"opencode_session_create", ...})`
- `opencode.session.prompt`（`:160-191`）：`sessions.prompt({ sessionID, text, delivery: queue ? "queue" : "steer", metadata: { sessionOrigin: { sessionID } } })`，权限动作 `opencode_session_prompt`
- 配套 `context/compaction/generate` 三个 hook（`:59-75`）：发现 `metadata.sessionOrigin` 的用户消息时，在前面插入一条 `[From session X — respond normally here, do not reply back unless asked]` 的提醒，避免模型把跨会话消息当用户指令回执。

另外 `handoff.ts:37-65` 展示了「向另一个会话投递系统消息」的干净写法：`sessions.synthetic({ sessionID: main, text, description, metadata, delivery: "queue" })` + 前置 `permission.assert({ action: "handoff", ... })`。

**对 Harmes 的直接意义：**

1. 团队消息投递不需要新建 inbox 或改 runner——`sessions.synthetic(..., delivery: "steer" | "queue", metadata: { harmes: { teamID, performative, refs, from } })` 就是可用的对等通道；`metadata` 是模型看不到的，不污染上下文，还能用于回放与过滤。
2. 跨会话消息**必须自带身份说明**：OpenCode 的做法是 context hook 插一行「来自会话 X」；Harmes 应把「来自成员 B（当前职责）/这是 team_message 不是用户指令/应否回复」写进 `text` 本体或同款 hook，否则模型可能把队友消息当用户命令执行。
3. 权限上，`opencode_session_prompt` 只拦「模型自己调用的工具」；运行时插件里直接调 `sessions.prompt/synthetic` 不走那条断言。**因此团队内通信的准入应由 Harmes 自己的规则把关**（例如：只允许向本队成员的 sessionID 投递；跨队一律拒绝），而不是指望 OpenCode 的跨会话权限。

### 3.3 流程

```text
成员 B 调 team_broadcast(text, performative, refs)
  → Harmes 工具：校验 B 属于 team T（KV members[sessionID]）→ 写 team 状态（消息、预算、tick）
  → 对 T 内每个目标成员 A：
       sessions.synthetic({
         sessionID: A.sessionID,
         text: "[team T · from B · broadcast] ...",
         description: "team message",             // 时间线短标签
         metadata: { harmes: { teamID, msgID, performative, refs } },
         delivery: "steer"                        // 中途打断点；空闲边界可用 queue
       })
  → A 的 inbox admit() 落盘并 ring 门铃；A 在本轮 step 边界 promote → 进入模型上下文
  → 同时 ctx.rpc.events.emit("message", {...}) → SSE 的 rpc.* 事件供 UI/回放
```

---

## 4. 接入点 ③：团队状态与事件如何持久化、供 UI 消费

**结论：v1 用「`ctx.storage`（SQLite KV，按插件命名空间隔离）+ `ctx.rpc`（方法 + 事件）」这一套官方范式即可，不需要新建 SQL 表也不需要改 `EventFeed`。官方 `opencode.goal` 就是这么做的。**

| 能力 | 已核对事实 | 证据 |
|---|---|---|
| 插件 KV 持久化 | `ctx.storage.get/set/remove/scan`，底层是 `KV.Service`（SQLite `KVTable`），键自动加 `plugin:<id hex>:` 前缀 | `plugin/src/effect/storage.ts:4-9`；`core/src/plugin/host.ts:814-845`；`core/src/kv.ts:9-60` |
| 官方同构范式 | goal 插件：`ctx.storage` 存 `State`；`ctx.rpc.register(Goal.Definition, {get})`；每次写入 `rpc.events.emit("changed", ...)`；启动时 `KV.scanAll` 恢复并处理重启 | `core/src/plugin/goal.ts:66-82, 409-428` |
| 插件 RPC 方法 | `ctx.rpc.register(definition, handlers)`，definition 用 `Rpc.define({ id, methods, events })`，schema 为 Standard Schema | `plugin/src/effect/rpc.ts:24-35`；`schema/src/goal.ts:28-46` |
| 客户端调用路径 | `POST /api/rpc/:rpcID/:method`，body `{ input }` | `protocol/src/groups/rpc.ts:14-22`；`server/src/handlers/rpc.ts` |
| 插件事件进 SSE | 事件类型命名固定为 `rpc.<rpcID>.<eventName>`；`/api/event` 的 schema 明确包含 `rpc.*`，`isOpenCodeEvent` 判定 `type.startsWith("rpc.")` | `core/src/rpc.ts:191-195`；`protocol/src/groups/event.ts:15-22, 93-94` |
| SSE 性质 | 编码一次、每连接队列容量 4096；慢消费者溢出即失败；断线期间事件丢失（"volatile by contract"） | `server/src/event-feed.ts:43-70`；`groups/event.ts:74-78` |
| 持久化回放素材 | 每个成员会话的 `sessions.log()` / `sessions.messages()`；团队层事件若要强一致，自己写进 KV（事件序列号 + 列表） | `session.ts:218-222`；`session/store.ts` |
| 用量 | `Session.Info.tokens/cost` 由运行时持续累计 | `schema/src/session.ts:36-49` |

**必须知道的边界：**

- KV 是单键 JSON 读写，没有跨键事务；goal 用 `KeyedMutex`（`goal.ts:33-41`）给同一会话串行化。Harmes 的团队状态应「一个 team 一个 key + 进程内 KeyedMutex」，避免读改写丢失。
- SSE 不适合作为**唯一**的状态来源：UI 断线后就缺事件。正确做法是「HTTP/RPC 拉全量快照（`team.get`）+ SSE 追增量（`rpc.harmes.*`）」，回放则读 KV 里的事件序列（或各成员 session 的 durable log）。
- `ctx.storage` 存在 SQLite 的通用 KV 表里，不是专用表；v1 够用；若团队状态增长到需要查询/索引（按任务/成员/状态过滤），再考虑在 core 里加 schema 与迁移（M2 之后）。

---

## 5. 接入点 ④：团队权限如何沿用 OpenCode 的权限系统

**结论：会话级权限直接沿用（建会话时传 `permissions` 或运行时 `setPermissions`）；工具级动作沿用 `Permission.assert`；但「团队级权力」（谁能改目标、谁能取消全队、谁能扩编）在 OpenCode 里没有对应物，需要 Harmes 自己在团队状态里定义并校验。**

| 事实 | 证据 |
|---|---|
| 规则模型：`Rule {action, resource, effect: allow\|deny\|ask}`，`Ruleset = Rule[]` | `schema/src/permission.ts:50-67` |
| 三层叠加：defaults → agent → session，**last-match-wins**；另有 `fallback` 用于已保存的批准，不覆盖 deny/allow | `permission/policy.ts:91-126, 128-163` |
| `evaluateAll` 合并多资源取最严（deny > ask > allow） | `policy.ts:166-176` |
| 会话自带规则 | `Session.create({permissions})`（`session.ts:103`）；`Session.setPermissions({sessionID, permissions})`（`:232-235`）；`Info.permissions` 注释「Evaluated after the agent's rules」`schema/src/session.ts:60-61` |
| 工具内断言 | `permission.assert({ action, resources, save?, metadata?, sessionID, agent?, messageID?, id? })`；工具用 `...Permission.invocation(context)` 把 `sessionID/agent/messageID/id` 一次带上 | `core/src/permission.ts:47-66, 179-206`；`cross-session.ts:118-132, 171-182` |
| 特殊动作需显式 allow | `explicitActions = ["artifact_publish", "handoff"]`：只有明确写出该 action 的 allow 规则才放行，泛化 `"permission": "allow"` 不放行 | `policy.ts:80-89` |
| 插件可拦权限决策 | `ctx.permission.hook("evaluate", ...)`，可改 `effect`/`message` | `plugin/src/effect/permission.ts:7-19` |
| 工具可声明自己的权限动作 | `Tool.Options.permission?: string` | `schema/src/tool.ts:74-90` |
| 建会话的跨目录限制在**工具层**而非 core | `cross-session.ts:106-117` 对 `target.externalDirectory` 才 `access.authorizeExternal`；core `Session.create` 只检查目录存在（`session.ts:404-408`） | 同左 |

**对 Harmes 的具体做法：**

1. 建成员会话时传 `permissions`，由协调者/团队的规则集**收窄**（如禁止 `external_directory`、禁止 `artifact_publish`），保证不能借团队名义越权；成员权限不得高于建队用户。
2. `team_*` 工具声明 `namespace: "team"`（effectiveName 规则：命名空间点变下划线再加 `_name` → `team_observe`、`team_broadcast`，见 `tool/runtime.ts:463-470`），并在 `execute` 里对**高影响动作**（改目标、取消全队、扩编/收缩、验收提交）单独 `permission.assert({ action: "team_goal_update" | "team_cancel" | "team_scale" | "team_accept", resources: [teamID], ...invocation(context) })`。
3. **团队级身份与权力自己判**：`Permission` 只认 session/agent，不认 team。Harmes 在 KV 里存 `team.ownerSessionID`、`lead {sessionID, scope, expiresAt}`，每次团队级写操作前校验「调用者 sessionID ∈ team.members 且（是 lead 或 owner 或规则允许）」。把这条写进工具错误信息，模型才知道被拒的原因。
4. 与 `opencode.goal` 的冲突处理：团队里的 `/goal` 若被启用会获得同样的工具与权限；v1 在成员 agent 配置里禁用该命令，或由 Harmes 在 `ctx.permission.hook("evaluate")` 里对 `team_*` 动作要求「只在团队上下文内」。

---

## 6. API 清单（可直接照抄的签名）

| # | API | 签名摘要 | 定义位置 | Harmes 用途 | 状态 |
|---|---|---|---|---|---|
| A1 | `Session.create` | `({id?,title?,agent?,model?,metadata?,permissions?,cwd?,location} \| {parentID}) → Info` | `core/src/session.ts:97-108,148` | 建成员独立会话、打 `metadata.harmes` | ✅ 已核 |
| A2 | `Session.switchAgent / switchModel` | `({sessionID, agent}) / ({sessionID, model})` | `session.ts:223-224` | 动态职责/换模型档位 | ✅ |
| A3 | `Session.list` | `ListFilter` 仅 order/search/parentID/archived 等 | `schema/src/session.ts:97-135` | **不能**按 metadata 查团队；名册自存 | ✅ |
| A4 | `Session.get` | `(sessionID) → Info`（含 tokens/cost/outcome/time） | `session.ts:152` | 读成员状态与实际用量 | ✅ |
| B1 | `Session.prompt` | `({sessionID, text, files?, agents?, skills?, metadata?, delivery?, id?, resume?}, onAccepted?)` | `session.ts:244-248`；`prompt.ts:25-32` | 向成员投递「用户角色」消息（如目标变更） | ✅ |
| B2 | `Session.synthetic` | `({sessionID, id?, text, description?, metadata?, delivery?, resume?})` | `session/synthetic.ts:16-51` | 团队消息首选通道（不显示为真人输入） | ✅ |
| B3 | `Inbox.admit / promote / cancel / steer / queue` | 见 §3.1 | `session/inbox.ts:185,313,271-305` | 理解步边界；必要时取消未消费消息 | ✅ |
| B4 | `Session.interrupt / resume / wait` | `(sessionID,{resume?}) / (sessionID) / (sessionID)` | `session.ts:274,277-280` | 暂停/取消单个成员；等空闲 | ✅ |
| B5 | `Session.inbox / log / messages / context` | `inbox(id) → Info[]`；`log({sessionID,after?,follow?})`；`messages({sessionID,order?,limit?,cursor?})` | `session.ts:171-222` | UI 快照、回放素材、判定成员是否真正读到 | ✅ |
| C1 | `ctx.storage` | `get/set/remove/scan`（JSON，插件命名空间） | `plugin/src/effect/storage.ts`；`host.ts:814` | 团队状态、名册、预算、事件序列 | ✅ |
| C2 | `ctx.rpc.register` | `Rpc.define({id, methods, events})` + handlers | `plugin/src/effect/rpc.ts:24-35`；`schema/src/goal.ts:28-46` | 对外 `team.get/observe/send/cancel/...` | ✅ |
| C3 | `rpc.events.emit` | 事件类型固定 `rpc.<id>.<name>` | `core/src/rpc.ts:191-195` | 团队增量事件进 `/api/event` | ✅ |
| C4 | `POST /api/rpc/:rpcID/:method` | body `{ input? }`，`LocationQuery` | `protocol/groups/rpc.ts:14-22` | CLI/Web/TUI 调用团队方法 | ✅ |
| C5 | `GET /api/event` SSE | `types=` 支持 `rpc.*`；4096 溢出；断线丢事件 | `event-feed.ts:43-70`；`groups/event.ts:15-94` | UI 追增量；需配快照拉取 | ✅ |
| D1 | `Permission.assert` | `({action, resources, save?, metadata?, sessionID, agent?, messageID?, id?})` | `core/src/permission.ts:47-66,179-206` | `team_*` 高影响动作准入 | ✅ |
| D2 | `Permission.invocation` | `(toolCtx) → {sessionID, agent, messageID, id}` | `permission.ts:62-66` | 工具里一行展开 | ✅ |
| D3 | `Session.setPermissions` | `({sessionID, permissions})` | `session.ts:232-235` | 运行时收窄/恢复成员权限 | ✅ |
| D4 | `ctx.permission.hook("evaluate")` | 可改 `effect` | `plugin/src/effect/permission.ts` | 跨切面强制团队策略 | ✅ |
| E1 | `ctx.tool.transform(editor.add(...))` | `{name, description, input, output, options:{namespace, permission, codemode}, execute(input, ctx)}` | `plugin/src/README.md:149-164`；`cross-session.ts:89-191` | 注册 `team_*` 工具 | ✅ |
| E2 | `Tool.Context` | `sessionID, agent, messageID, id, progress, cancel?, codemode?, tool.call` | `schema/src/tool.ts:39-60` | 工具内知道「谁在调」 | ✅ |
| F1 | `ctx.event.subscribe({types})` | 同 goal 监听 `session.execution.*` / `session.step.*` / `session.deleted` 等 | `goal.ts:354-403` | 团队运行时感知成员忙碌/空闲/被删 | ✅ |

> 说明：表里所有签名均逐行读过定义文件；`packages/client` 的 Effect API 包装层没有逐个展开（Goal 插件只示范了 `get/list` 级别用法），用到时以 `plugin/src/effect/session.ts:242-263` 的 `SessionDomain` 白名单为准——它已包含 `create/get/prompt/synthetic/interrupt/wait/update/context/list/remove`。

---

## 7. 对 M1 文档的更正（被源码证伪/补齐的假设）

| M1 原文 | 核实结果 | 依据 |
|---|---|---|
| 「源码中未见『向另一个 Session 发消息』的对等通道」 | **错**。存在 `opencode.session.create` / `opencode.session.prompt` 两个跨会话工具，以及 `metadata.sessionOrigin` + context hook 的跨会话消息提示机制 | `tool/plugin/cross-session.ts:20-191` |
| 「Session.prompt 的确切字段名待 M2 核对」 | **已核**：`delivery?: "steer"\|"queue"`（下文 `Inbox.Delivery`）、`resume?: boolean`、`id?`、`metadata?`；默认 `steer`；`resume:false` 只入队不唤醒 | §3.1 |
| 「`session.create` 需要 `external_directory` 权限」 | **只对工具层且跨目录时成立**。core `Session.create` 不检查该权限；`opencode.session.create` 工具仅在 `location.directory` 不同且不在项目 worktree 内时调 `access.authorizeExternal` | `cross-session.ts:106-117` |
| 「`Tools.register`」「`PermissionV2.assert`」 | 名称不对：工具经 `ctx.tool.transform(editor => editor.add(...))` 注册；权限断言是 `Permission.assert`（core `permission.ts`） | §5、§6 |
| 「Team UI 新增事件需进 schema / EventFeed」 | 不必：插件 RPC 事件 `rpc.<id>.<name>` 已被 `/api/event` 原生接纳（schema 是 `TemplateLiteral(["rpc.", String])`） | `protocol/groups/event.ts:15-22,93-94` |
| M1 未提 | 官方已有 `opencode.goal` 插件：按会话的自主续跑循环，用 `ctx.storage + ctx.rpc + session.hooks("experimental.idle")` 实现——**这是 Harmes 团队运行时最贴近的官方骨架**，但它的目标按会话隔离，不能当团队目标 | `core/src/plugin/goal.ts`；`schema/src/goal.ts:28-32` |
| M0：「v2.7.0 共 30 个 workflow」 | **实际 28 个**（`.github/workflows/*.yml`）。其中 `deploy.yml / deploy-files / deploy-site / deploy-update` 在 `push: dev|production` 触发但 job 有 `if: github.repository == 'anomalyco/opencode'` 守卫；`release.yml` 是 `schedule(17 */6 * * *) + dispatch`；`bot-*` 与 `triage-*` 是 `schedule + dispatch`。Fork 勾选启用 Actions 后**定时类会自己跑**，必须先禁用再开 CI | `.github/workflows/*` 原始文件 |

---

## 8. 还没验证的（必须承认的边界）

1. **没有 checkout、没有 Bun、没有 typecheck**：以上是「读源码」级核实，签名逐行对过，但没有编译验证；第一次在副本里跑 `bun typecheck`/`bun test` 时仍可能发现 import 路径（如 `@opencode/plugin/effect/*`、`@opencode/core/*` 的 package exports）与泛型约束的细节问题。
2. `Rpc.define` 的 methods 输入/输出 schema 写法只从 `Goal.Definition`（单方法 `get` + 单事件）看到范例；`team.*` 多方法/复杂对象需要实际写一次并过类型。
3. `ctx.tool.transform` 在 **Effect 风格插件**（`define({effect})`）里 `editor.add` 的确切类型（`cross-session.ts` 是 Effect 风格，已用 `Effect.fn` + `yield* ctx.tool.transform`），与 Promise API 示例略有不同；照 `cross-session.ts` 抄即可，仍需编译确认。
4. `ctx.storage` 的并发：goal 自己加 `KeyedMutex`（跨 Location 用 `makeGlobalNode` 注册 `Locks`），说明 KV 本身不提供读改写原子性；Harmes 必须照做，否则多工具并发写同一 team key 会丢更新。
5. `Session.Info.tokens` 是**累计值**且含 compaction/title/generate 的辅助调用（`session.ts:249` 注释明确 generate 的 usage 计入会话总数），团队预算口径是否扣除辅助调用，要在实现时决定并写进文档。
6. `rpc.*` 事件是否在 `/api/event?types=...` 过滤时能精确指定（schema 允许 `rpc.<id>.<name>` 模板），未实跑验证。
7. 跨会话消息「进入上下文」的时机是步边界（steer）或空闲（queue），**不是即时打断当前模型调用**；若要让正在写文件的成员立刻停，需要 `interrupt` 再投递。这是语义事实，不是缺陷，但会影响「紧急通知」的设计。

---

## 9. 对首个 PR 范围的建议（基于以上核实）

**形态：内建插件，不改 runner。**

```text
packages/schema/src/harmes.ts              TeamState / TeamMessage / TeamGoal / TeamTask / TeamMember（纯 schema，含 Rpc.Definition）
packages/core/src/plugin/harmes.ts         插件主体：幂等/锁/名册/预算/投递/事件（define({ id: "opencode.harmes", effect })）
packages/core/src/plugin/harmes/           拆分：state.ts（KV+锁）、deliver.ts（prompt/synthetic 投递与身份包装）、tools.ts（team_*）、rpc.ts
packages/core/src/plugin/internal.ts       仅加一行：HarmesPlugin.Plugin 到 pre 列表（同 GoalPlugin.Plugin:241）
packages/core/test/plugin/harmes*.test.ts  单测：建队/投递幂等/预算熔断/取消/权限拒绝
```

工具清单（v1，namespace `team` → `team_*`）：
`team_observe`（读共享世界快照）、`team_broadcast`、`team_message`、`team_claim`、`team_release`、`team_request_help`、`team_offer_help`、`team_propose`、`team_challenge`、`team_handoff`、`team_verify`、`team_goal`（读/受限改目标）。

不做：TUI 面板、CLI 命令、策略记忆、多模型路由、worktree 隔离、数据库新表、修改 `EventFeed`/`Session`/runner。

**验收这条 PR 的最小闭环**：一个用户目标 → `harms` RPC 建队并创建 2–3 个独立会话（打 `metadata.harmes`）→ 通过工具完成「认领 → 广播 → 质疑/接受 → 交付」→ `team.get` 能读到状态、`/api/event` 能收到 `rpc.harmes.*` → `team.cancel` 能逐个 `interrupt` 并停止再投递。全程用假模型或 mock 工具跑单测，不花 API 费用。
