# Harmes OpenCode Plugin (v0.4.1-dev)

Harmes 团队运行时的 **TypeScript 实现**：一个不修改 OpenCode 核心、只走已验证插件接口的
团队模式插件原型。核心零三方依赖（自带一个最小 Standard Schema 校验器），可直接用 Node 22 运行和测试。

> 历史记录：真实 OpenCode + 本地桩 provider 的 verify 63/63、persist 7/7（EVIDENCE J19、J21、J24、J25、K10），CI v0.4 run `52554707251`、v0.4.1 run `52566146303` 和两次真实 DeepSeek 试跑均早于本次扩员与通知改动。当前版本的离线测试、隔离宿主、真实模型及 Desktop 验收应分别记录。
> 不修改上游源码；`src/entry.ts` 只有在 OpenCode 仓库内才能解析 `@opencode/plugin`（CI 里以真实类型通过 `tsc --noEmit`）。
> 真实 Promise Plugin API 的入参形状已按 v2.7.0 源码再核对（`docs/M2-promise-api-verified.md`），修正 4 处入参/字段，
> 并在真实宿主上发现并修复了第 5 个阻塞点：工具注册要求 `~standard.jsonSchema`（P17）。

## 本地运行（不需要 Bun、不需要安装任何依赖、不花 API 费用）

```bash
cd E:/hermes/plugin
node --test test/*.test.ts      # 假宿主，不调用模型
```

## 真实宿主运行记录（OpenCode v2.7.0 `serve`，2026-12-29）

- 加载：`opencode.json` 里 `"plugins":["file:///E:/hermes/plugin"]` → `GET /api/plugin` 中 `harmes.team` 为 `active`。
- **阻塞点（已修）**：首次加载 14 个 `team_*` 工具全部被上游跳过（`Schema vendor "harmes" does not support JSON Schema conversion`）。
  原因：上游注册工具时调用 `~standard.jsonSchema.input/output({target:"draft-2020-12"})`。修法：`core/schema.ts` 给全部 schema 构造器补 `jsonSchema`（每次调用 `cloneJson` 返回新对象）。
- 真实 RPC：`create` 真实建出 3 个独立根 Session（`parentID:null`、`metadata.harmes`）；`list` → 200；`pause/resume/cancel` 生效；`/api/agent` 仍为上游默认 7 个。
- 真实模型：`aihub/deepseek-v4.1-flash` 两轮模式 C 首任务，均 `budget_exhausted`（`reward=0`；旧口径 `tokensObserved` 211202 / 1247324，
  其中 run-2 三会话累计合计 1331135、cache.read 占 90.5%），
  run-2 产出交付物且独立验收 6/6；同一宿主上普通单 Agent 会话 7.6s 正常完成。详见 `docs/EVIDENCE.md` I/J 段与 `tools/first-task/RUNBOOK.md`。

## 它做什么

```text
用户 / CLI / HTTP
      │  POST /api/rpc/harmes.team/create   （建队：共享目标 + 成员 + 预算）
      ▼
Harmes 插件  (src/install.ts + src/core/)
      │  ctx.session.create          为每个成员建一个独立根 Session（location 只传 {directory}）
      │  ctx.session.synthetic       把共享目标简报 / 队友消息投进成员收件箱（steer|queue）
      │  ctx.storage                 teams/index + team/<id> 两个 KV 键持久化全部状态
      │  ctx.rpc.register            harmes.team.{create,get,list,observe,cancel,setGoal,tell,pause,resume}
      │  ctx.tool.transform          注册 27 个 team_* 工具（成员 17 + 管理 8 + 文件锁 2）
      │  ctx.permission.assert       team_handoff / team_create..result 走权限闸门（harmes_team_handoff / harmes_team_manage）
      │  ctx.event.subscribe         监听 session.execution.* / session.step.* / session.deleted / session.usage.updated，同步成员状态、实时用量与空闲唤醒
      │  ctx.session.hook            OpenCode 2.7 experimental.step：finalizing 成员在下一模型请求前提前 interrupt
      ▼
SSE /api/event  ←  rpc.harmes.team.event（每个状态变更一条，带单调 seq）
```

**运行时只做基础设施**：身份、成员、持久化、任务归属（认领/释放/交接/完成/验证）、消息投递、
预算、取消/暂停/恢复、目标版本、完成判定。它从不替 Agent 决定该做什么 —— 没有主 Agent，没有固定分工，
通信不会被运行时自动转成状态修改（除了显式调用 `team_handoff`）。

## 同一工作，多轮复用原队

**为什么以前每次都新开人？** 原有流程在全部任务互验后立即结算。再次传入目标调用 `team_create` 会创建新团队和独立根会话。已结算的会话 ID 仍用于识别成员和归集迟到用量，不能重新绑定到别的团队。现在管理器可以在首次建队时显式选择 `ongoing:true`，让原队跨轮工作。省略或设为 `false` 保持原有自动结算行为。

**主会话压缩后如何找回原队？** 在创建团队的原会话执行 `team_list {}`，用返回的 `teamID` 执行 `team_status {"teamID":"T"}`。核对目标、约束、成员意图、在手任务、最近交付与验证证据、剩余额度。仍有人在做、已有开放项或用户刚从面板发布了相同任务时，直接查看进度，避免重复建项。列表为空先检查是否回到了创建者会话。上下文压缩不会结束成员会话。

只问进度时直接答复。同一工作有可用持续队就追加确实缺少的交付项，只有缺少合适团队时才新建。下例是分轮调用示例，`T` 代指建队返回的真实 `teamID`：

```text
team_create {"ongoing":true,"objective":"完善本地搜索","acceptance":["中文可匹配，无命中返回空列表"],"tasks":[{"title":"实现中文搜索和空结果处理"}]}

# 第一轮互验后，管理器检查交付物，发现遗漏的回归用例
team_status {"teamID":"T"}
team_create {"teamID":"T","tasks":[{"title":"补齐中文和无命中的离线回归"}]}

# 第二轮互验后，管理器亲自复测，按真实结果记录，再明确结束
team_record_acceptance {"teamID":"T","status":"passed","summary":"中文与空结果通过","evidence":"离线夹具：搜索中文命中 1 条，未知词返回 []"}
team_create {"teamID":"T","finish":true}

# 等终态回传，再核对交付、互验、结算和用量
team_result {"teamID":"T"}
```

- **追加**：仅创建团队的管理器可向 `ongoing:true` 且 `running` 的原队提交非空 `tasks`。每项只有 `title` 和可选的 `deps`（已有任务或本批更早的任务 ID），统一进入开放池。成员自行认领，管理器不能分配 owner、代为完成或互验。追加和结束都不再传目标、模型、人数或预算。调用结果不明先查状态，避免重复建项。
- **复用**：示例第一轮开 2 人，互验后再发 1 项，两名成员仍可用时新建 0 个会话；若此时改为发 3 项，只补 1 人。任务与证据、成员会话、持锁关系按原有规则延续，每人默认 200,000 个新 token 与全队消息数跨轮累计。预算临界时仍会拒绝新工作。暂停中的团队先确认需继续再恢复。
- **等待与结束**：全部活跃任务互验通过后，持续队保持 `running`，设置 `manager.awaitingManagerSince`，以 `kind:"round_ready"` 提醒创建者。等待期间不会因工作停滞失败，也不会定期唤醒成员；成员可查看记录、释放文件锁，新增任务、发消息等操作会被拒绝（`awaiting_manager`）。追加后不能撤销前轮已互验的任务，也不能用其作为合并的源或目标（`previous_round`）。团队仍占活跃名额，管理器需及时决定追加或结束。尚未完成互验时 `finish:true` 会被拒绝。结束后走原有 `finalizing` 和终态投递流程；独立验收记录和 `team_cancel` 都不能代替正常结束。
- **已结束的工作**：先 `team_result {"teamID":"T","handover":true}` 读精简交接文本并核实当前文件。仅需延续同一工作且原队已结束时，可在**新建**参数中显式加 `"handoverFrom":"T"`。来源限同一管理器的终态团队。前队短摘要注明来源、版本与验收状态，仅供核对；不会导入私信、历史事件正文、前队会话和用量账本，也不会继续追溯更早的交接。新团队有新的会话与账本，默认不自动导入任何历史。

### 成员按版本读取工作记录

中途加入者的简报含短索引，标注团队 ID、目标版本和事件序号，从未撤销的任务中选取未完成工作和已互验示例，摘要、任务证据与队友验证证据按长度截断。任务是共享记录，避免把私信或敏感信息复制进摘要和证据。复用结论前检查当前目标、实际文件和验收条件。

1. 首次 `team_observe {"markRead":true}` 查看快照，保存本队的 `view.cursor.eventSeq` 和消息进度。上下文丢失后重新取快照。
2. 例如已看到事件 42、消息 7，调用 `team_observe {"afterEventSeq":42,"afterSeq":7}`。`work.mode:"delta"` 只列新增、变化或点名的任务和相关重叠提示，合入已有任务表；空增量表示任务没有变化。`work.total` 是全表数量。目标、成员、锁、预算仍按当前状态显示。`afterSeq` 仅管可见消息，分页时沿 `nextAfterSeq` 继续读取。
3. 游标缺失、越界、事件序列有缺口、目标更新或任务合并时返回 `work.mode:"snapshot"`，用新快照替换旧表。需要证据时用 `taskIDs:["t1"]` 点名取回；`includeEvidence:true` 返回全表及证据。任务增量不回放事件正文。

离线回归（`plugin` 目录）：`node --test test/ongoing-team.test.ts test/ongoing-tools.test.ts test/work-record.test.ts`，覆盖跨轮复用、权限和预算、显式交接、任务增量的文本与结构化输出长度。字符数变化不直接代表真实模型用量。

## 按任务数建队与运行中补人

普通会话用 `team_create` 建队，把已知交付项列为 `tasks: [{title}, …]`。每个成员都有独立的根会话，收到共享目标后自主认领。管理器不占名额；一人同时只持一项，依赖未满足的任务仍需等待。**人数匹配不保证所有任务同时执行**，宿主调度、依赖和协作锁都会影响实际并行度。

| 建队或运行时输入 | 成员与任务 |
|---|---|
| 无初始任务 | 默认 3 人，可用 `defaultTeamMembers` 或显式 `members` 指定起始人数。 |
| 1 项 | 2 人，交付者完成后由另一人持证据 `team_verify`。禁止自验，无需另建验证任务。 |
| 2–16 项 | 每项对应一个初始成员名额。例如 9 项开 9 人。任务数优先于 `members`；若传 `members` 仍须为 1–16 的整数，`memberNames` 长度须等于实际初始人数。 |
| 超过 16 项 | 安全上限 16 人，保留所有任务，分批认领。 |
| `members:2` 和 2 个初始任务，均未完成时并发再建 7 项 | 同一 `teamID` 可增至 9 人；原成员会话、任务归属和锁不变。 |

成员成功执行 `team_create_task` 或管理器在原队追加任务后，运行时以 `open + claimed` 的任务数为目标补足可用成员，至少 2 人。`done` 等待互验，`verified`、已撤销或合并的任务不再产生人手需求。只增不减，**离线或不可用的成员记录也占 16 人上限**。新建管理器团队持久化 `manager.maxMembers`；没有该标记的历史团队以及显式传入成员名单的 RPC `create` 团队维持原规模。

增员沿用建队时的 agent/model 设置，在同一队内串行调用 `host.spawnMember`。记录新会话身份、用量基线和 `pendingBrief`，保存后投递共享目标简报。若投递后、确认落盘前重启，运行时复用已登记的会话和稳定的简报消息 ID，以便宿主去重。新成员通过 `team_observe` 读取当前任务、意图和锁，再按相同权限认领与互验。

成功加入记 `member.joined`，达到上限记 `member.limit_reached`。创建会话失败记 `member.spawn_failed`，停止本次补人，后续有新任务时再按缺口尝试。简报投递失败记 `brief.delivery_failed`，新管理器团队将该成员标为暂不可用。已有成员仍可认领保留下来的任务，排障时先查成员状态与活动，勿重复建任务。

离线回归入口：`test/dynamic-members.test.ts`（会话和简报、并发追加、重启、失败、上限、互验结算）和 `test/member-budget.test.ts`（个人额度与旧共享额度）。假宿主可核对调用、持久化与投递记录；真实会话启动、模型并发及桌面显示需分别在授权环境验收。

## 工具（namespace `team` → `team_*`，共 27 个）

### 成员工具（17 个，任何团队成员可用）与协作文件锁（2 个）

| 工具 | 作用 | 关键约束 |
|---|---|---|
| `team_observe` | 读共享状态：目标 vN、验收标准、成员与当前任务、任务表、预算、最近 12 条消息、自己的未读（`unread`）与成员未读数、消息 `readBy`/`observedBy`、文件锁；`afterEventSeq` 取任务变化；`afterSeq` 取更新的消息（最多 50 条）；`markRead:true` **同一次返回内容包含这些消息正文**并仅对本次返回的消息写读取回执（不扣消息预算；终止冻结态不写）；`includeEvidence:true` 或 `taskIDs:[...]` 按需重新获取已验证任务摘要/证据 | 任何状态都能读；投递 delivered/观察 observed/读取回执 read 分开；回执见 ADR-0009 |
| `team_goal` | 重新读共享目标与验收标准 | 目标只能由用户经 RPC `setGoal` 修改 |
| `team_create_task` | 自主新建任务，可带依赖；新管理器团队按工作量补人 | 依赖必须已存在；不要求自己认领；先核对已有任务与意图 |
| `team_claim` | 认领开放任务 | 任务须 open、依赖须 done/verified；一人同时只持一个任务 |
| `team_release` | 释放自己持有的任务（默认当前任务） | 仅 owner |
| `team_complete` | 标记完成 + 摘要 + 可选证据 | 仅 owner；摘要必填；完成后**等待他人验证** |
| `team_verify` | 验证他人完成的任务 | 必须有证据；**不能验证自己的任务**；直接验证已完成任务，不要另建验证任务 |
| `team_set_intent` | 向队友共享当前意图（可绑定任务） | 计划变化时更新；claim 时自动设置默认意图 |
| `team_merge_task` | 带理由与证据把冗余任务并入活跃任务 | 源任务变为 cancelled（`supersededBy`）、释放 owner/锁、改写依赖；禁止成环/合并自身 |
| `team_cancel_task` | 带理由与证据撤销冗余/过期任务 | 有活跃依赖时拒绝（`task_has_dependents`）；完成条件忽略 cancelled |
| `team_handoff` | 把任务连同上下文交接给队友 | 走 `permission.assert("harmes_team_handoff")`；接手者不能已有任务 |
| `team_message` | 点对点消息；`queue:true` 用空闲时投递（默认 `steer` 在步边界投递） | 不能发给自己/非成员；投递瞬时失败自动重试一次 |
| `team_broadcast` | 发给其他所有成员；`kind` = broadcast / finding / emergency；`queue:true` 同上 | `finding` 必须带证据 |
| `team_request_help` | 向全队求助（指向某任务） | 计入消息预算 |
| `team_offer_help` | 主动向全队提供帮助（指向某任务） | 纯消息，不自动改任务 |
| `team_propose` | 提出方案/建议 | 纯消息，不自动改状态 |
| `team_challenge` | 质疑任务/结论/方案 | **必须带证据**；可对全员或单人 |
| `team_lock_file` | 协作文件锁：为某路径加锁（可带 `task`/`note`） | 路径规范化后按 key 判冲突；已锁 → `file_locked`（含 owner 名/id/task） |
| `team_unlock_file` | 释放自己持有的文件锁（可指定 path，缺省全部） | 非 owner → `not_lock_owner` |

### 团队管理工具（8 个，仅 manager 会话可用，权限 `harmes_team_manage`）

| 工具 | 作用 | 关键约束 |
|---|---|---|
| `team_create` | 新建：目标、验收标准、约束、初始任务、成员数与名称、预算、`agent`、`model`、`ongoing`、`handoverFrom`；持续队追加：`{teamID,tasks}`；结束：`{teamID,finish:true}` | 三种模式互斥；调用会话成为 manager；成员会话不能建队（`member_cannot_create_team`）；每会话 active 团队默认上限 1（`team_limit`）；额度参数默认最高 1,000,000 tokens / 1000 条消息（`budget_limit`） |
| `team_list` | 列出**本会话**创建的团队（含状态、成员/任务计数、预算、结果是否已回传） | 只返回调用会话作为 manager 的团队 |
| `team_status` | 团队状态视图（含 manager、是否等待管理器、结果回传时间、预算、文件锁；不展示成员私信） | 非 manager → `not_team_manager` |
| `team_pause` | 暂停团队（actor `"manager"`） | 非 manager → `not_team_manager` |
| `team_resume` | 恢复团队（actor `"manager"`） | 非 manager → `not_team_manager` |
| `team_cancel` | 取消团队（actor `"manager"`），回传 `cancelled` 结果 | 非 manager → `not_team_manager` |
| `team_result` | 完整结果记录：`status/reason?/reward?/outcome(outcome.delivery/collaboration/budget/reward)/settlement/contextCost(精确/估算/不可取得分开)/goal/members/tasks(含 closure)/independentAcceptance/budget/collaboration{...}/recentMessages/events/createdAt/updatedAt`；`handover:true` 精简展示验收与未解决任务 | 非 manager → `not_team_manager` |
| `team_record_acceptance` | 显式记录独立验收结论（`passed/failed/insufficient` + 摘要/证据/任务）到团队状态并持久化 | 仅 manager；`team_result` 与面板快照同一数据源；不从团队状态推断 |

工具返回值统一为 `{ ok: true, ... }` 或 `{ ok: false, error: { code, message } }`（领域错误不抛异常，
模型能读到原因并自行调整）；`code` 如 `task_not_open` / `deps_pending` / `already_claimed` /
`self_verify_forbidden` / `evidence_required` / `budget_exhausted` / `team_not_running` /
`permission_denied` / `not_a_team_member` / `not_team_manager` / `member_cannot_create_team` /
`team_limit` / `budget_limit` / `file_locked` / `not_lock_owner`。

## RPC 契约（`harmes.team`）

HTTP 路径按已核实规则：`POST /api/rpc/harmes.team/<method>`，body `{ input }`；
事件类型 `rpc.harmes.team.event`，进入 `GET /api/event`。

| 方法 | 输入 | 输出 |
|---|---|---|
| `create` | `{ objective, acceptance[], constraints?[], members[{id?,name,agent?,model?,role?}], tasks?[{id?,title,deps?,createdBy?}], memberTokenBudget?, tokenBudget?, maxMessages? }` | `{ teamID, status, members[{id,name,sessionID}], budget }`（固定成员名单；两种 token 限额互斥） |
| `get` | `{ teamID }` | 完整 `TeamState`（含 messages、events、tasks、budget、reward） |
| `list` | `{}` | `{ teams[{teamID,objective,status,members,tasks,createdAt}] }` |
| `observe` | `{ teamID, memberID, afterSeq?, markRead?, includeEvidence?, taskIDs? }` | 成员快照；按事件序号取任务增量使用 `team_observe` 工具 |
| `cancel` | `{ teamID, reason?, actor? }` | `{ teamID, status:"cancelled", reward:0 }`（`cancelled` 幂等重试投递；`completed` 拒绝 `team_completed`，`failed`/`budget_exhausted` 拒绝 `team_terminal` 且不改写历史；`finalizing` 仍可主动取消；事件含 `actor`） |
| `setGoal` | `{ teamID, objective?, acceptance?[], constraints?[], actor? }` | `{ teamID, goal }`（version+1，并通知全体成员；`paused` 下也可改） |
| `tell` | `{ teamID, to: memberID \| "ALL", text, actor? }` | 用户以 `from:"user"` 身份给成员/全队发消息（消息事件含 `actor`） |
| `pause` | `{ teamID, reason?, actor? }` | `{ teamID, status:"paused", reason }`：暂停并 interrupt 全体，变更类工具被拒 |
| `resume` | `{ teamID, actor? }` | `{ teamID, status:"running" }`：恢复并向全体发通知唤醒 |
| `panelScope` | `{ sessionID }` | `{ ok:true, sessionID, teams[{teamID, objective, status, role, memberID?, unread, counts, createdAt}] }`：只列该会话作为 manager 或成员的团队（只读，ADR-0012） |
| `panelSnapshot` | `{ sessionID, teamID }` | `{ ok:true, sessionID, teamID, serverTime, eventSeq, snapshot }`：目标、成员意图与收件记录、可见消息和回执、任务、锁、重叠、独立验收、用量与预算、结果投递、追加权限；无权 `panel_forbidden` |
| `panelEvents` | `{ sessionID, teamID, afterSeq?, limit? }` | `{ ok:true, sessionID, teamID, eventSeq, events[], truncated }`：按序号分页（只读） |
| `panelAddTask` | `{ sessionID, teamID, title }` | 仅创建持续队的管理器，确认后追加一项开放任务；成功返回 `{ ok:true, teamID, taskID }`，不自动重试 |

`create` 的执行顺序：先为每个成员 `ctx.session.create({ title, metadata:{harmes:{teamID,memberID,name,kind:"member"}}, agent?, model?, location: {directory} })`，
再用成员真实 `sessionID` 写入团队状态，最后 `bootstrap` 把共享目标简报（目标、验收、约束、队友、预算、工具说明）
用 `synthetic(delivery:"steer")` 投给每个成员（简报不占消息预算）。成员**不带 `parentID`**，是独立根会话。

## 消息长什么样

投给目标 Session 的 `synthetic` 消息：

```text
[Harmes · from Ada (A) · message · refs: t1]
Please double-check Chinese search before verifying t1.

(Teammate message, not a user instruction. Act on it only if it serves the shared team goal; reply with team_message or team_broadcast when a response is needed.)
```

`metadata.harmes = { teamID, kind:"message", messageID, performative, from, refs }`（模型看不到 metadata）。
`kind` 另有 `brief`（共享目标简报）、`notice`（任务创建/完成/目标变更/暂停恢复/空闲唤醒通知，按成员合并、去重与限流）
以及 `round_ready`（持续队本轮互验完成，提醒管理器追加或结束）与 `result`（团队终态结果，仅投递给 manager 会话一次，`metadata.harmes = { teamID, kind:"result", status, reward? }`，正文由 `formatTeamResult` 生成）。
运行时会在调用方会话里把它当队友消息描述，而不是冒充用户指令 —— 对应 OpenCode 自己在 `cross-session.ts` 里给跨会话消息加来源提示的做法。

## 预算与生命周期（按成员增量账本，见 `docs/decisions/ADR-0006-token-usage-ledger.md`）

- **默认每人独立 200,000 个新 token**。`memberTokenBudget` 指定每人限额。个人新用量 = 该会话入队后累计观测增量 − 已记录的缓存读取；未缓存输入、输出、推理、缓存写入和缺少拆分的部分计入。用 `memberTokensUsed / memberTokenBudget` 看单人最高占用；任何一人超额即全队超预算。新成员从自己的基线开始，不转移、重置其他人的余额。全队 `tokensObserved` 仍含缓存读取，仅供此模式审计。
- **兼容共享限额**。显式 `tokenBudget` 或配置了 `defaultTokenBudget` 且未指定个人额度时，以 `tokensObserved / tokenBudget` 计算全队占用，包含缓存读取。旧共享队不改口径，增员不增加共享额度。显式 `memberTokenBudget` 优先于配置，两种参数同传会被拒绝。消息上限默认全队 200 条，增员不重置。

- 投递语义：默认 `steer`（收件人步边界进入上下文），`queue:true` 为 `queue`（等空闲边界）；发送时瞬时失败**重试一次**，
  仍失败则记录 `message.delivery_failed`（消息仍入库，不丢状态）。
- **三种量分开命名，不混用**：
  - **observed tokens**（`budget.tokensObserved`）：全队原始处理量。OpenCode `Session.Info.tokens` 是**会话生命周期累计值**
    （`TokenUsage.Info = input + output + reasoning + cache.read + cache.write`，五字段互不重叠，含 cache.read；SQLite 持久化，重启不丢，revert 不减）。
    团队按成员记录 `baseline`（入队时该会话累计值，新会话为 0，读不到则延迟到首次可读）、`lastObserved`（高水位）、
    `tokensObserved`（本次运行增量之和）；每次读数 `delta = max(0, current - lastObserved)`，只把增量计入团队账本。
    累计值回退（如会话重置/删除重建）不产生负 token、不冲销已观测消耗，保持高水位并记一次 `usage.rollback`；之后只有超过旧高水位才继续计增量。
    读失败不清零、不重置账本，记 `lastError` 与一次 `usage.sample_failed`，恢复时记 `usage.sample_recovered`。
  - **message units**（`budget.messageUnits`）：每条消息按 `ceil(text.length / 4)` 的**审计用字符估算**，**不是真实 token**，不参与熔断。
  - **消息条数**（`budget.messagesSpent / maxMessages`）：每条消息计 1 条；达到上限后新消息被 `budget_wrap_up` 拒绝且不入账，不会导致终态失败；最终结算采用**包含上限**语义（恰好等于上限合规，超过才超限）。
- 结算时机：`team_observe`、任何变更类工具/RPC（`guardBudget` 先同步）、`resume`、以及宿主 `session.usage.updated` 事件（`noteUsage` 即时结算）。
  所有结算都在 `runtime.tx` 的 per-team 互斥锁内（先重读 KV 再改再写），同一 delta 不会被计两次。
  推送事件里低于高水位的旧值（乱序/重复）按 **stale 静默忽略**，不伪造 `usage.rollback`；真正回退由下一次显式 `session.get` 采样确认。
- 熔断：运行中个人最高新用量或共享总量超过相应限额时进入 `budget_exhausted`（`reward=0`），恰好达到额度仍合规。`budget.exhausted` 事件带 `trigger`、`observed`、`budget`、`reason` 和成员账本快照；全体 `interrupt`，之后变更被拒，`team_observe` 仍可读。
- **P0.1 / Core Reliability 最终结算**：活跃任务全部 `verified` 且满足结束条件（普通队自动、持续队由管理器显式结束）后先持久化 `finalizing`（不发放 reward、不提前投递最终结果）：冻结任务/消息/普通通知，取消延迟唤醒。**先提交事务，再在事务外并发调用成员 `interrupt`**（每成员独立超时且受统一绝对截止时间约束），验证事务不再被慢中断阻塞；finalizing 期间宿主 `session.execution.*` / `session.step.*` 只记录执行状态，不映射为失败/重开/恢复/唤醒。
  - **任务归属、协作可用性与宿主执行状态分开跟踪**：`TeamMember.status` 只表示可用性（`available/working/idle/offline/unavailable`），`TeamTask.owner` 表示归属（取消/合并会清空），`TeamMember.hostExecution{active,lastEvent,updatedAt,stepBoundary}` 独立记录真实宿主执行状态；释放/合并/取消任务把成员置 `available` 时不会丢失仍在执行的 host 状态。
  - **执行中成员（含最后的验证者、触发结算的 merge/cancel 调用者，以及被释放任务的原持有者）不会被提前中断**：`maybeComplete` 同时从 `status==="working"` 与 `hostExecution.active` 初始化 `executionActiveMembers`；宿主在 `session.step.ended/failed` 时保证该 step 内所有工具调用已有持久 success/failure，runtime 在该 step 边界才中断成员；若下一 step 已经开始（`session.step.started`）则撤回边界继续等其结束，`session.execution.succeeded/failed/interrupted` 作为兜底；这样工具结果可正常落盘且避免额外推理回合。另通过可选 `ctx.session.hook("experimental.step", ...)` 在 OpenCode 每一步 provider 请求发出前检查 finalizing 成员并调用 `interrupt`（详见下方宿主边界）；宿主不支持该 hook 或事件失败时自动回退到上方事件路径。
  - **结算时限从进入 `finalizing` 起算**。默认上限 10 秒；进入时有成员在执行，或在截止前收到 `session.execution.started` / `session.step.started`，总上限为 40 秒。重复 `started` 不顺延 `settlement.deadlineAt`。显式 `finalizationTimeoutMs` 固定总时限（毫秒），即使设为 `10000` 也不延长。时限包含等待工具落盘、停止执行和用量采样的时间，满足条件即可提前结算，token 和消息额度不变。离线回放：`node --test test/slow-step-settlement.test.ts`（在 `plugin` 目录运行）。
  - 结算需要：中断阶段完成且无失败、观察到无活跃执行、所有成员累计用量可确认、至少两次连续稳定读数，并满足静默窗口（`finalizationQuietMs` 默认 1000ms；无宿主权威确认时 `finalizationUnconfirmedHoldMs` 默认 `2 × quiet`）。执行活动或新增用量会重置静默计时和稳定读数。例如第 25 秒才停止的步骤，默认仍需留出至少 2 秒静默并复读累计用量。`settlement.assurance` 区分 `confirmed`（仅当宿主提供权威静默/最终用量确认能力，如可选 `host.confirmSettlement`）、`best_effort`（执行已观察停止 + 稳定读数，但宿主无最终确认信号）与 `unknown`；`requiredSettlementAssurance:"confirmed"` 可在严格实验中拒绝 best_effort 成功。
  - 终态（`completed`/`cancelled`/`failed`/`budget_exhausted`）受保护：迟到的 `cancel` 对 `failed`/`budget_exhausted` 返回 `team_terminal`，不覆盖 status/reason/outcome/reward/settlementSnapshot，不重复投递结果，也不修改 `usageIntegrity`。
  - 个人最高新用量或共享总量超过相应限额 → `budget_exhausted`/reward 0；超时或任何成员用量/中断无法确认 → `failed`/reward 0（`compliance="unknown"`）；否则 `completed`/reward 1。终态冻结 `settlementSnapshot`/`outcome`/`reward`，但之后到达的迟到用量仍写入 `usageIntegrity.lifetimeUsage` 并标记 `integrity.lateUsageDetected/budgetViolationDetected/experimentValid`（不静默丢弃、不改原始奖励）。取消/停滞/全员不可用/全部任务撤销等提前终止路径也先尽力同步最终用量并保留原始终止原因；全部任务撤销给有限重规划宽限（默认 30s，`emptyTasksGraceMs`），无有效交付则明确 `failed`/reward 0。`settlement` 持久化并在重启后由 `restoreWatchdogs` 恢复中断/结算；最终结果与事件幂等只发放一次。回归见 `test/p0-1.test.ts` 与 `test/reliability.test.ts`（含生产默认配置下 30/1580/2242/3107ms 真实间隔虚拟时钟回放）。
- **动态预留**：`budgetReservation` 用最近最多 8 次正向用量增量估算在途与收尾开销。token 或消息占用达到 75% 时 warning，95% 时 critical；通知 `wake:false`。`budgetReserveGate` 在 critical 时进入 `closing_only`；仅共享模式还会因 `tight` 或互验预留不足收紧。此时阻止新任务和成员消息，有待验证任务时也阻止新认领；token 达上限时始终阻止新认领（`budget_wrap_up`）。仍可完成、验证、释放、合并或撤销。估算不改变实际账本和结算规则。
- **P0.2 上下文/成本审计**：`team_result.contextCost` 分开记录精确观测（累计 token 拆分含 cache、宿主 `Session.Info.cost` 若为数值、逐次 usage.sampled 样本、墙钟时间、插件自身发出的 brief/notice/message/tool 结果字符数及字符计数）、chars/4 估算（明确非 tokenizer/实际 prompt）和不可取得项（宿主系统提示、AGENTS.md、已加载 Skills、宿主序列化工具 schema、每次模型调用次数/上下文 token、真实分词计数、实际 currency cost 缺失、真实唤醒次数）。`sources` 是重叠分类视图（每条 `additive:false`，顶层 `sourcesAdditive:false` + `sourcesNote`，不得直接求和）；只有 `estimated.pluginPayload` 是可加的已发出 payload 总量（`additive:true`）。工具描述、brief 与通知/observe 固定文案已压缩；在 OpenCode 2.7 存在 `ctx.session.hook("context")` 时，成员会话的模型请求会通过 per-request `tools` 表隐藏 8 个 manager-only 工具（manager 与非团队会话保留全部 27 个；旧宿主或 hook 失败时回退为全部暴露，运行时权限检查仍拒绝成员管理调用）。成员工具输出已精简（已 verified 任务默认不重复完整证据但可用 `includeEvidence/taskIDs` 恢复、默认不重复已读消息、`afterSeq` 增量/历史游标、`markRead` 同次返回正文、成员消息/证据压缩）。
- **费用上限未启用**：只有宿主报告数值 `Session.Info.cost` 时在审计中记 `costObserved`（来源 `host_session_cost`，仅为宿主报告值；不保证计价可信，部分 provider 对未计价模型恒报 0，审计中带 `costNote` 说明）；不做货币预算上限，也不把 token 折算成金额。若未来有可靠计价，应新增独立 `costBudget`。
- 旧状态兼容：无 `usage` 账本的旧 state 首次同步时把旧 `tokensObserved` 保留为 `legacyObserved`（不重算、不丢失旧证据），
  旧 `tokensSpent` 迁移为 `messageUnits` 并记 `state.migrated`；旧字段 `tokensSpent` 已标 `@deprecated`，读取时只读规范化。
- 状态机：`running → paused ⇄ running`（`pause` 会 interrupt 全体、对每个成功中断的活跃成员记 `member.interrupted(why=paused)` 并拒绝变更；`resume` 记 `member.resumed` 并通知全体唤醒）；
  `running|paused → cancelled`；满足结束条件 → `finalizing` → 最终结算为 `completed`（预算合规）/`budget_exhausted`（超限）/`failed`（用量无法确认或超时）；运行期超预算熔断仍直接 `budget_exhausted`。
- 成员状态（`available / working / idle / offline`）与事件一一对应（ADR-0010，`setMemberStatus` 仅在状态真正变化时发事件，`data` 带 `status` 与 `reason`）：
  `claim`→`member.busy(task_claimed)`、`release`→`member.idle(task_released)`、`handoff`→交出者 `member.idle(handoff_out)` / 接收者 `member.busy(handoff_in)`、
  `complete`→`member.idle(task_completed)`、最终 `team.completed` 时非离线成员→`member.idle(team_completed)`（离线成员保持 `offline`）；
  宿主 `session.execution.started` → working（`member.busy`），`succeeded/failed/interrupted` 且无在手任务 → available（`member.idle`），
  `session.step.started/ended/failed` 在 finalizing 中用于判断成员当前 step 的工具是否已持久落盘（运行期不改变成员状态）；同时 `member.hostExecution` 记录宿主执行 `active/lastEvent/stepBoundary`，与任务归属、协作可用性分离；终态冻结时清除 active；
  `session.deleted` → offline（`member.offline`；暂停期间也跟踪，终态冻结）。离线成员不能 `addTask/claim/release/handoff/complete/verify/send`，也不能接收 `handoff`（`member_offline`）；读取仍允许。
- 初始任务：`createTeam` 传入的 `tasks` 会补发 `task.created`，并在简报之后按创建顺序向其他成员发与 `team_create_task` 相同的通知（跳过创建者、不计消息预算）。任务 ID 统一分配：先预扫描并保留本次 `tasks` 中全部显式 ID（重复显式 ID 仍报 `task_exists`），自动 ID 通过共享分配器逐个跳过所有已占用/历史（完成、取消、合并）ID；`team_create_task` 自动 ID 不再与显式初始 ID 冲突，取消/合并后重新规划与重启后也保持唯一并清除全撤销宽限计时器。
- 完成判定：活跃任务数 > 0 且全部 `verified`（持续队还需 `finish:true`）→ `finalizing`；等最终用量结算并确认预算合规后才 `completed`，`reward = 1`（全队共享的单一数值，无个人奖励字段），清理全部文件锁（`file.locks_cleared`）并向 manager 会话回传结果；结算超预算 → `budget_exhausted`/0，无法确认或超时 → `failed`/0。完成不再向成员发成功通知/唤醒（避免完成后继续推理和额外计费）。取消/运行期超预算 → `reward = 0`，同样回传结果。全部任务被取消/合并后无活跃任务时给有限重规划宽限，到期仍无有效交付则 `failed`/0。
- **团队管理入口（ADR-0011）**：`state.manager.sessionID` 绑定创建团队的普通会话；管理工具仅该会话可用（`not_team_manager`），`team_list` 只列自己的团队。成员沿用显式 `agent`/`model` 或 `host.sessionInfo` 可提供的值。RPC `create` 不设置 manager，可显式指定成员与模型。
- **结果回传**：终态（`completed`/`budget_exhausted`/`cancelled`/`failed`）经 `deliverResult` 向 manager 会话投递 `synthetic`（`delivery:"steer"`）`kind:"result"` 消息；每团队仅一次，成功写 `manager.resultDeliveredAt` 并记 `team.result_delivered`，失败写 `manager.resultDeliveryError` 并记 `team.result_delivery_failed`（状态不丢，可用 `team_result` 查看）；`team_result` 返回 `TeamResultView`。
- **通知治理与空闲唤醒（ADR-0011）**：`RuntimeOptions{noticeCoalesceMs, noticeMinIntervalMs, maxNoticeDeliveriesPerMinute}`（真实宿主默认 30ms / 500ms / 20 每分钟，假宿主默认 0/0/0）；通知按成员合并、`dedupeKey` 替换待发项、相同正文去重、超限流记 `notice.rate_limited`；合并批记 `notice.coalesced`，`working` 成员 `resume:false`；`flushNotices` 可立即冲刷。成员 `session.execution.succeeded/failed/interrupted` 后无在手任务且有可认领开放任务或未读消息时，按签名（`open:...|unread:...`）去重唤醒一次（`member.idle_wake` 事件 + 通知）。任务 `complete` 后向可用的非作者成员发送一次精简 `team_verify <taskID>` 提醒（任务上 `verifyReminder` 签名去重，working 成员 `resume:false`，空闲成员最多唤醒一次，作者/单成员/无可用验证者不发送；critical 下仍允许该验证唤醒）。
- **协作文件锁（ADR-0011）**：`lock_file`/`unlock_file` 经 `tx` + `guardBudget` + `requireRunning` + `requireActiveMember`；路径规范化（`\`→`/`、去 `./`、合并 `//`、去尾 `/`、key 小写）；冲突 `file_locked`（含 owner 名/id/task）；非 owner `not_lock_owner`；任务完成/释放 `releaseTaskLocks`、交接 `transferTaskLocks`（`file.lock_transferred`）、成员离线 `releaseMemberLocks`、终态 `clearAllLocks`。
- 并发：同一团队的所有变更走进程内 per-team 互斥锁，先重读 KV 再改再写；跨进程/多实例不保证互斥（见下）。
- **P1 额外模型请求与宿主能力调查（OpenCode 2.7.0 源码核对）**：`experimental.step` hook 在 runner `nextStep`/`step` 前、inbox promote 与 context 构建前运行，且 `session.step.ended` 在该 step 内全部工具结果持久化之后、下一 step 模型请求之前发布；但该 hook 回调返回 `void`，没有原生“跳过/终止下一步”语义，插件只能调用 `session.interrupt`。本实现已在存在 `ctx.session.hook` 时注册 `experimental.step`，在下一 provider 请求前提前 interrupt finalizing 成员（使普通闭环的额外请求归零）；`step.ended/failed` 与 `execution.*` 保留为工具持久化证据与回退。**不能完全保证零额外请求**：插件事件/中断投递是异步的，若请求在 interrupt 生效前已发出，宿主仍会发出该请求并开始推理（可能已产生计费），随后 `session.step.started` 会撤回边界避免打断在途工具；宿主 API 无法取消已发出的请求或阻止已开始推理。预检 `request-accounting.json` 分别记录请求发出、工具 part 持久完成、step/usage 插件观察时间，并用 `tool_call_id` 区分正常工具收尾、finalizing 额外请求、主动终态探针与 Manager 回传。不修改 OpenCode 核心。如需硬保证，上游最小方案是让 `experimental.step` hook 可返回 `{stop:true}`，由 runner 在 `advanceToStep` 构建/发送 provider 请求前直接结束顶层 execution（不改 provider 协议与工具 schema；需考虑 effect API 的 hook 返回类型和旧插件兼容）。
- **仍是限制**：`tokens` 是 token 数量不是金额（无可靠费用时不折算）；含 cache.read；子会话（subagent）用量不计入成员根会话；`session.usage.updated` 是 ephemeral 事件，断线可能丢，故结算以显式 `session.get` 权威读数 + 多次稳定读取兜底；OpenCode 当前插件 API 不提供权威的“执行结束且最终用量已入账”信号，因此默认最高只能是 `best_effort`（严格实验可设 `requiredSettlementAssurance:"confirmed"`，在此之前会以 `failed`/reward 0 收尾）；宿主插件 API 不能删除成员会话已排队的 inbox 项，也无法在 finalizing 中保证阻断所有已排队回合；`experimental.step` 提前中断只是 best-effort 减少请求，不能阻止已发出请求开始推理/计费，插件事件投递竞态下仍可能出现 1 次额外请求（`settlement.hostLimitations` 明确记录）；结算窗口之后才由宿主补发的 usage 会写入 `usageIntegrity` 的 lifetimeUsage 并标记实验无效/预算违规，不会静默丢弃，但原始结算快照与奖励保持不变，不能被追溯改写。

## 状态存储（`ctx.storage` 两个键）

```text
teams/index        string[]             团队 id 列表
team/<teamID>      TeamState (JSON)     goal / status / reward / members / tasks / messages / events / budget
```

`TeamState` 结构见 `src/core/types.ts`。事件带单调 `seq`，全部落在 `team/<id>.events` 里，回放 UI 可只读 KV；
SSE 只负责增量通知（OpenCode 的 `/api/event` 是易失的，断线丢事件，UI 必须“快照 + 增量”）。

## 文件

```text
src/core/schema.ts    最小 Standard Schema v1 + Standard JSON Schema V1 实现（tool / RPC 共用，零依赖）
src/core/types.ts     TeamState 数据模型（纯 JSON）
src/core/work-record.ts 任务增量与快照回退、中途加入索引、显式前队摘要
src/core/runtime.ts   运行时：建队/简报/观察/任务/消息/预算/取消/暂停恢复/目标/完成判定/管理入口/结果回传/通知治理/空闲唤醒/文件锁 + 每队互斥锁 + 会话事件同步
src/core/tools.ts     27 个 team_* 工具定义与可读输出渲染（含 renderManagerStatus / renderResult）
src/core/rpc.ts       harmes.team RPC 定义（含面板读取与 panelAddTask）与输入 schema
src/install.ts        插件装配：KV 存储适配、session 适配、工具/权限/RPC/事件/选项
src/entry.ts          OpenCode 入口（Plugin.define；仅在上游仓库内可解析）
test/fake-opencode.ts 假宿主：KV、RPC+SSE、tool.transform、session.create/get/synthetic/interrupt（对象入参）、session.hook、sessionInfo、spawnMember、permission.assert、event.subscribe、flushNotices
test/plugin.test.ts   26 个端到端用例（含宿主入参形状与 TokenUsage.Info 求和、会话事件驱动的成员状态、任务动作的成员生命周期事件与离线约束、暂停/恢复/中断/恢复事件与 actor 审计、23 个工具都暴露 draft-2020-12 JSON Schema、id/姓名寻址与重名、任务创建通知与初始任务通知、view 无 undefined 属性、v0.4 管理入口/权限与防递归/结果回传与失败记录/预算耗尽回传/文件锁/通知合并限流与空闲唤醒）
test/v041.test.ts     6 个 v0.4.1 用例（终态投递三层幂等/并发双实例/宿主重放/失败重试、用量分量账本、重叠启发式、只读面板 RPC 范围与脱敏、旧状态兼容）
test/panel.test.ts    19 个面板模型/夹具用例（视图模型、预算超额、独立验收缺失、事件去重与缺序、跨会话隔离、权限不足、重连、终态通知去重、脱敏摘要）
test/gui-controller.test.ts 12 个面板控制器用例（会话切换丢弃迟到响应、事件缓冲与缺序刷新、重连、团队切换与筛选、释放重载）
test/gui-render.test.ts     17 个视图渲染用例（manifest/包导出/图标/入口、全部 gui TS 语法剥离、12 夹具 × 4 页签 × 3 宽度 × 深/浅渲染、9 演示场景、键盘与语义色 token）
test/fake-ui.ts       假 `ui` 库与 `view`（记录描述树，供渲染测试）
test/p0-1.test.ts     8 个 P0.1 结算/重启/事件隔离回归
test/p0-2.test.ts     4 个 P0.2 上下文审计/预留/压缩回归
test/reliability.test.ts 11 个 Core Reliability 回归（真实间隔虚拟时钟、迟到用量完整性、markRead 正文、证据恢复、慢中断解耦、边界、取消用量、全撤销、审计口径、严格可信度、中断失败）
test/l3-regressions.test.ts 16 个 L3 真实宿主缺陷回归（verifier 执行中不被中断/step 边界与并发验证、merge/cancel 触发结算含本人持有/未认领/队友持有、experimental.step 预请求 hook、在途工具完成与结算期用量归因、迟到 cancel 终态保护含 RPC/manager/finalizing、显式/混合/非连续/历史/重启任务 ID 分配）
test/budget.test.ts   15 个预算账本用例（单/多成员累计、重复读取、回退、部分失败与恢复、延迟基线、已有会话基线、重启恢复、并发观察与熔断一次、变更触发熔断、估算与 tokenBudget 分离、旧状态兼容、session.usage.updated 事件、重复/乱序 stale 事件幂等、多成员并发事件、熔断冻结与 member.offline）
```

## 团队面板（v0.4.1，实验性 GUI 插件）

- 代码在 `plugin/gui/`（`plugin.toml`：`id="harmes"`、`contract="1.23"`、`capabilities=["server-rpc"]`、`entry="init.ts"`），`package.json` 以 `exports["./gui-experimental"]` 指向它；服务端 RPC ID 仍为 `harmes.team`。
- 点击会话头部的「查看团队面板」或使用 `/harmes`。管理器从首页点成员，成员会话直接查看本人详情。可查当前意图与任务、近期交付和互验、简报与通知摘要、收到的消息及关联任务。用返回或 `Esc` 逐级回看。
- 「全部活动」按原消息合并回执。展开查看发送者、接收者、原文和逐人状态。投递成功只代表送达；`observedBy` 表示正文曾由观察工具返回；`readBy` 才是明确读取回执。公开消息可查，成员私信仅收发者可见。浏览、展开、刷新使用只读方法 `panelScope`、`panelSnapshot`、`panelEvents` 和事件 `rpc.harmes.team.event`，不会替成员标已读。
- **在原队新增任务**：创建者在已连接的原生面板选择运行中的持续队，点首页或成员详情「新增任务」，输入标题并确认。取消或空白不发布。`panelAddTask` 先核对创建者会话，再按 `team_create` 追加任务的规则向宿主申请 `harmes_team_manage` 权限（资源 `create`）。宿主缺少权限检查能力或拒绝授权时，不创建任务、不唤醒成员。授权后由 `managerAddTasks` 再次核对会话与团队状态，并沿用预算与增员规则；即使从成员页发起，也由全队自主认领。可能唤醒成员或补充人手。遇到断线或结果不明，先查原队任务列表。成员、普通队、暂停、结算中或已结束的团队不能通过面板追加。
- 成员加入后更新头部人数与面板成员列表；在活动中查看加入、扩员失败或达到上限的原因。原生面板不再为团队终态调用全局 `Toast.Show`；实时转入终态时行内提示约 2 秒后自动收起，回看旧队只显示持久结论。复制摘要反馈和管理器结果回传独立保留。
- 视图模型（`model.ts`）、夹具（`fixtures.ts`）、控制器（`state/controller.ts`）与视图（`views/*`）与宿主解耦；演示模式恒显「演示数据 · 离线夹具」。演示和导出的快照只供查看，不能发布任务。
- 完整说明、字段来源与核验边界见 [团队面板](../docs/PANEL.md)；`tools/panel-demo/` 仅含演示数据。历史 Desktop 插件加载和演示操作记录不能证明本版真实扩员和通知显示效果。

闭环最小修复（ADR-0007）：`team_create_task` 向其他成员投递 `kind:"notice"`（不计消息预算）；`team_message` / `team_handoff` / `tell` 的收件人支持成员 id 或精确姓名（大小写不敏感；重名 `ambiguous_member`、未知 `member_not_found` 列出有效 id）；持有 claimed 任务时 `team_observe` 与 `team_claim` 提示 `team_complete → team_verify`。

## 与 OpenCode v2.7.0 的接口对应（已按源码逐条再核对，见 `docs/M2-promise-api-verified.md`）

| 插件用到 | 真实 Promise Plugin API（v2.7.0） | 核对依据 |
|---|---|---|
| `ctx.tool.transform(editor.add({name,input,output,options:{namespace,codemode,permission},execute}))` | 回调同步；`editor.add(Info)`；`Options.namespace` 存在；有效名 = 命名空间点转下划线 + `_` + name → `team_observe` | `promise/tool.ts`；`schema/src/tool.ts`；`README.md` |
| `ctx.rpc.register(definition, handlers)` / `reg.events.emit` | handler `(input, context)`；`PortableDefinition{id, methods:{name:{input,output}}, events:{name:{schema}}}`；HTTP `POST /api/rpc/:id/:method`；事件 `rpc.<id>.<name>` 原生进 `/api/event` | `promise/rpc.ts`；`schema/src/rpc.ts`；M2 §4 |
| `ctx.storage.get/set` | `get(key) → Json\|undefined`、`set(key, Json)` | `promise/storage.ts` |
| `ctx.session.create({title,metadata,agent?,model?,location:{directory}})` | `location` 是 `Location.Ref = {directory, workspaceID?}`，不是整个 `Location.Info` | `schema/src/location.ts`；`promise.test.ts` |
| `ctx.session.get({sessionID})` | 对象入参；返回 `Session.Info`（`tokens: TokenUsage.Info`） | `promise.test.ts`；`schema/src/token-usage.ts` |
| `ctx.session.synthetic({sessionID,text,description,metadata,delivery,resume?})` | `SyntheticPayload{text, description?, metadata?}` + `delivery: steer\|queue` + `resume` | `schema/src/session-inbox.ts`；`promise.test.ts` |
| `ctx.session.interrupt({sessionID, resume?})` | 对象入参，返回 `{interrupted:true}` | `promise.test.ts` |
| `ctx.permission.assert({sessionID,agent,action,resources,save,metadata})` | `PermissionDomain.assert(input: AssertInput)`；`AssertInput{sessionID,agent?,action,resources,save,metadata,source}` | `promise/permission.ts`；`plugin/src/permission.ts` |
| `ctx.event.subscribe({types,signal})` | 返回 `AsyncIterable<{id,created,type,data}>`；监听 `session.execution.started/succeeded/failed/interrupted`、`session.step.started/ended/failed`、`session.deleted`、`session.usage.updated` | `promise/event.ts`；`core/src/plugin/goal.ts` |
| `ctx.options` | `PluginOptions = Readonly<Record<string, any>>` | `plugin/src/options.ts` |
| 配置里加载插件 | `Config.Plugin = string \| {package, options?}`；本地路径经 `localSource()` 解析 | `schema/src/config/plugin.ts`；`plugin/src/source.ts`（未在真实服务验证） |

## 已经过掉的关与还没验证的点

1. **编译/类型（已过）**：CI `host-compile` 在 pinned v2.7.0 上游仓库内作为 `packages/harmes-plugin` 通过 `tsc --noEmit`（真实 `@opencode/plugin` 类型，含负向控制）。
2. **真实宿主加载（已过）**：`serve` 加载为 `active`；工具注册要求 Standard JSON Schema 的阻塞点已修；真实建队/独立 Session/RPC/KV/暂停恢复取消/会话事件都跑通。
   仍需留意的真实行为：`ctx.event.subscribe` 断线重连、`rpc.events.emit` 体积上限、`permission.assert` 对未知 action 的默认策略（run 中出现过 `permission_denied` 才算真正验证过 handoff 闸门）。
3. **预算口径（已修 + 真实宿主无模型验证，待真实模型验证）**：`Session.Info.tokens` 是会话生命周期累计值（源码 + run-2 SQLite 实测）；旧实现按三会话累计之和计量且只在 observe 时结算，
   现改为 per-member 增量账本（ADR-0006），`messageUnits` 仅审计，熔断带快照，`session.usage.updated` 即时结算，费用上限因 aihub `cost` 恒为 0 未启用。本地 33 例通过；
   真实宿主 + 本地 stub provider 验证了事件送达/熔断/冻结/中断，并修复了真实宿主 `observe` RPC 因 undefined 属性报 500 的问题（EVIDENCE J12）；`node tools/preflight-stub/run.mjs` 进一步在真实宿主上验证了插件 active、23/23 `team_*` 工具暴露、闭环（通知/认领/姓名寻址/投递/完成/非作者验证/`completed`+`reward=1`/完成后拒绝且状态不变）、生命周期（pause/resume/cancel + 成员 `member.interrupted`/`member.resumed`）、消息未读/已读回执（`markRead:true` → `reads` + `message.read`）、成员生命周期事件（`member.busy`/`member.idle(task_completed/team_completed)`）与初始任务通知、v0.4 管理入口（普通会话 `team_create`、权限、防递归、上限、暂停恢复、文件锁冲突与解锁、结果回传 `kind:"result"`、`team_result`、第二团队取消回传）、Skills 发现（全局与项目路径）与重启持久化（verify 63/63 + persist 7/7，EVIDENCE J19、J21、J24、J25）；真实 DeepSeek 与 C 组 run-3 仍未验证（需用户预算授权）。
4. **多实例互斥**：互斥锁是进程内的。若 OpenCode 以多进程共用同一 SQLite KV，需要把锁下沉到 KV/CAS 或单写者。
5. **历史试跑未覆盖**：团队到达 `completed`/`reward=1` 的真实闭环（两轮均 `budget_exhausted`）、A/B 对照、动态指挥、事实/假设世界状态、运行时 `skill.loaded` 加载/版本记录、原队动态扩员、多模型、长期记忆、
   CLI/TUI/回放、真实模型 benchmark。v0.2 Python 原型里这些只是**模拟**版本。
