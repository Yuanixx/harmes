# Harmes 开发进展 —— v0.3.0-dev（OpenCode 插件原型）

> **后续更新（2026-12-29 晚，见 `docs/CURRENT-STATUS.md`）**：本报告是 M2 插件首轮（8 用例、7 RPC）的快照；
> 之后按 v2.7.0 源码再核 Promise API 并修正 4 处入参/字段（`docs/M2-promise-api-verified.md`），
> 插件增至 **11 用例 / 9 RPC（+pause/resume、actor）**，并新增首任务工具链 `tools/first-task/`。
> 以 `CURRENT-STATUS.md` 与 `EVIDENCE.md` G 段为准。

> 报告格式遵循任务书 §28。本轮只做**可离线验证**的部分：没有调用任何模型 API（付费授权未给），
> 没有创建/修改 Git 仓库（仓库与同步授权未给），没有改动 OpenCode 上游代码。

## 1. 当前阶段

- 当前版本：`v0.3.0-dev`（新增 TypeScript 插件原型；Python 原型保持 `v0.2` 不动）
- 当前里程碑：**M2 最小团队闭环 —— 插件侧实现完成、假宿主端到端通过；真实模型闭环尚未开始**
- 当前上游基线：`anomalyco/opencode` **v2.7.0**，tag 指向 commit `0bca64a044e2313bc4120aabb9b7eef995dcee1c`
  - 核实时间 2026-12-29：GitHub latest release 仍为 `v2.7.0`（published `2026-12-29T08:51:22Z`），
    `commits/v2.7.0` 的 sha 与 M2 文档一致 → **基线未漂移，无需重做接入点核对**。
- GitHub 账号 `Yuanixx`；`Yuanixx/harmes` 查询返回 404（尚未建库，不存在覆盖风险）。

## 2. 已完成

1. **把 M2 接入结论落成真实代码（不改 OpenCode 核心）**：一个 OpenCode 插件形态的 Harmes 团队运行时
   `E:/hermes/plugin/`，零三方依赖，本机 Node 22 原生运行 TypeScript（类型擦除 + `node --test`）。
2. **最小团队闭环的运行时能力**：
   - 建队：共享目标 + 验收标准 + 约束 + 成员（各自独立根 Session，`metadata.harmes` 标记）+ 任务（可选）+ 统一预算；
   - 启动：向每个成员投递共享目标简报（目标/验收/约束/队友/预算/工具说明/运行时规则）；
   - 自主任务：`team_create_task` 自主建任务（带依赖）、`team_claim` / `team_release` / `team_handoff` /
     `team_complete` / `team_verify`，依赖门禁、一人一任务、禁止自验、验证必须有证据；
   - 对等通信：`team_message`、`team_broadcast`（broadcast/finding/emergency）、`team_propose`、
     `team_challenge`（必须带证据）、`team_request_help`、`team_offer_help`；投递走 `sessions.synthetic`，
     带“来自谁/什么语义/这是队友消息不是用户指令”的身份包装；**通信不改任务状态**（除显式 handoff）；
   - 统一停止：消息预算/真实用量超限 → `budget_exhausted`，逐个 `interrupt` 并拒绝后续变更；
     用户 `cancel` → 级联 `interrupt`、幂等、之后拒绝投递；
   - 目标可变：`setGoal` 递增 `goal.version` 并通知全体成员；
   - 团队收益：任务全部被**非作者**验证 → `completed`，单一共享 `reward = 1`，无个人奖励字段；
   - 持久化：`teams/index` + `team/<id>` 两个 KV 键，新运行时读同一 KV 即可恢复进行中的团队并继续跑完；
   - 并发：同队变更全部经 per-team 互斥锁 + 先读后写，并发认领只有一人成功、并发建任务不丢、消息不重复计费；
   - 事件：每次状态变更生成带单调 `seq` 的事件，同时写入状态（回放素材）并经 RPC 事件推给 SSE。

## 3. 代码变更

| 文件 | 行数 | 作用 |
|---|---:|---|
| `plugin/src/core/schema.ts` | 168 | 最小 Standard Schema v1（tool 输入与 RPC 入参共用，零依赖） |
| `plugin/src/core/types.ts` | 119 | `TeamState` 数据模型（纯 JSON：goal/status/reward/members/tasks/messages/events/budget） |
| `plugin/src/core/runtime.ts` | 913 | 运行时：建队、简报、观察、任务归属、通信投递、预算、取消、目标、完成判定、互斥锁 |
| `plugin/src/core/tools.ts` | 348 | 14 个 `team_*` 工具定义与可读输出 |
| `plugin/src/core/rpc.ts` | 90 | `harmes.team` RPC 契约（7 方法 + 1 事件） |
| `plugin/src/install.ts` | 299 | 插件装配：KV 存储、session 适配、工具/权限/RPC/事件接线 |
| `plugin/src/entry.ts` | 18 | OpenCode 入口 `Plugin.define({ id:"harmes.team", setup })`（仅上游内可解析） |
| `plugin/test/fake-opencode.ts` | 238 | 假宿主：KV、RPC+SSE、`tool.transform`、`session.create/get/synthetic/interrupt`、`permission.assert` |
| `plugin/test/plugin.test.ts` | 470 | 8 个端到端用例 |
| `plugin/package.json` / `plugin/README.md` | — | 零依赖脚本 `node --test`；使用说明、工具表、RPC 契约、未验证清单 |

复用的 OpenCode 能力（均按 M2 已核对的签名，不改 runner / EventFeed / Session）：
`ctx.tool.transform`（命名空间 `team` → `team_*`）、`ctx.rpc.register` + `events.emit`、`ctx.storage`、
`ctx.session.create` / `synthetic(delivery)` / `interrupt` / `get`、`ctx.permission.assert`。
Python 原型（`harmes/`、`tests/`、`run_demo.py`、`run_benchmark.py`）**未改动**。

## 4. 实际运行结果

```text
cd E:/hermes/plugin && node --test test/*.test.ts
→ tests 8 · pass 8 · fail 0 · duration ≈ 0.3s
```

7 个用例各自验证的事（断言均在 `plugin/test/plugin.test.ts`）：

| 用例 | 关键观测 |
|---|---|
| create | 3 个成员 → 3 个不同 Session；`metadata.harmes.{teamID,memberID,kind:"member"}`；无 `parentID`；每人收到 1 条 `steer` 简报，含目标、4 条验收、约束、`Team budget: 20000 budget units, at most 60 messages.`、工具名；`rpc.get` 状态 `running`；`rpc.list` 1 支团队；注册 14 个 `team_*` 工具与 `harmes.team` RPC |
| loop | A/B/C 各自建任务 t1/t2/t3（t3 depends t1,t2）；t3 提前认领 → `deps_pending`；已被认领 → `task_not_open`；A 完成 t1 后自验 → `self_verify_forbidden`；A→B 私信落进 B 收件箱，文本以 `[Harmes · from Ada (A) · message · refs: t1]` 开头、含“不是用户指令”尾注，metadata 含 teamID/performative/refs；无证据 finding → `evidence_required`；无证据 challenge 在入参校验即被拒；B 带证据验证 t1；t2 未完成时 C 认领 t3 仍 `deps_pending`；全部验证后 `status=completed`、`reward=1`、每人收到含 `Team reward: 1.0` 的 notice；SSE 事件类型含 `team.created/bootstrapped/task.created/task.claimed/message/task.completed/task.verified/team.completed`，`seq` 严格递增且唯一，全部带 `teamID`；完成后广播 → `team_not_running` |
| handoff | 拒绝 `harmes_team_handoff` 权限 → `permission_denied` 且任务 owner 不变，`permission.assert` 收到 `{action, sessionID}`；放行后 owner 由 A→B、B 收到带交接说明的 handoff 消息、A 变 `available`；B 已持有任务时再认领 → `already_claimed`；B 释放后任务回到 `open` 且 A 可重新认领；非成员 Session 调工具 → `not_a_team_member` |
| budget/cancel/goal | `maxMessages:2`：第 3 条广播被拒且**不计费**（`messagesSpent` 仍为 2），团队 `budget_exhausted`、`reward=0`、每个成员 Session `interrupts ≥ 1`、后续建任务 `team_not_running`、但 `team_observe` 仍可读；`cancel` 后每个成员被 interrupt、`reward=0`、重复 cancel 幂等、`tell` 被拒；`setGoal` 使 `goal.version` 1→2、全体收到含 `goal updated to v2` 的 notice、`team_goal` 读到 v2 |
| persistence | 把 KV 与 Session 复制进全新宿主并重新装配插件 → `list` 仍 1 支团队、`get` 仍是 `running`、任务 owner / 消息投递记录完整；在新宿主上继续完成、认领、验证直至 `completed`、`reward=1` |
| concurrency | `Promise.all` 三成员同时建任务 → 得到 t1/t2/t3 不丢；两人同时认领 t1 → **恰好 1 人成功**、另一人 `task_not_open`、owner 唯一且一人不持有两任务；并发两条消息 + 一次观察 → 消息 2 条、`messagesSpent=2`、`seq=[1,2]` |
| validation | 空验收标准 → `at least one acceptance criterion`；缺字段/缺 `teamID` → `invalid rpc input`；`member_not_found` / `task_not_found` / `invalid_dependency` / `no_task` / `not_owner` / `task_not_done` 均以 `{ok:false,error}` 返回而非崩溃 |

可复核命令：

```bash
cd E:/hermes/plugin && node --test test/*.test.ts
cd E:/hermes && python -m unittest discover -s tests     # v0.2 原型回归：Ran 26 tests OK（约 34s）
node --check plugin/src/entry.ts                          # 语法通过
```

未运行：真实 OpenCode 宿主中的任何测试、真实模型调用、GitHub Actions。

## 5. 测试

| 项 | 状态 |
|---|---|
| 本地单元/端到端测试（插件，假宿主） | **通过**：8/8，约 0.3s |
| 本地回归测试（Python v0.2 原型） | **通过**：26/26，约 33.9s |
| 本地集成测试（真实 OpenCode 进程） | **未执行**：无本地 OpenCode 副本、无 Bun |
| 类型检查（`bun typecheck`） | **未执行**：本机无 Bun/tsc，按规则不自行安装 |
| GitHub Actions | **未执行**：尚未建库/推送 |
| 原版 OpenCode 回归 | **未执行**：同上 |
| 真实模型测试 | **未执行**：未获付费模型调用授权（用户此前明确“先不要进行 api 测试，因为这要钱的”） |

## 6. 当前限制

- **这不是真实模型闭环**：测试里的“Agent”是脚本化调用工具，不是 LLM。简报文本与工具描述已为真实模型准备，
  但“模型是否能据此自主分工/协作”**未验证**。
- **没有真实交付物**：插件只提供团队基础设施；真正的文件修改、跑测试、交付由成员 Session 里的模型用 OpenCode 自带工具完成，
  这一段在本轮没有跑过。
- **没编译过**：`entry.ts` 只是语法检查通过；`install.ts` 用结构类型声明 `ctx`，与真实 `@opencode/plugin`
  首次类型检查可能暴露 import 扩展名（`./x.ts`）、`location: ctx.location`、多方法 RPC schema 泛型等细节。
- **假宿主 ≠ 真实运行时**：`session.get` 入参形态、`session.tokens` 字段名、`rpc.events.emit` 的体积上限、未知 action 的
  权限默认策略（可能弹审批）、KV 对普通 JSON 的校验，都待真实环境确认。
- **预算计费是占位估算**：消息按 `ceil(len/4)` 记“预算单位”，不是真实 token；真实用量只在 `observe` 时尽力读取
  `session.tokens` 记为 `tokensObserved`。
- **互斥锁只在进程内**：多进程共用一个 SQLite KV 时不保证互斥。
- **未实现（相对任务书）**：动态指挥、事实/假设/证据世界状态、文件租约与 worktree、动态扩编/收缩、多模型、
  团队记忆、复盘、CLI/TUI/回放、真实模型 benchmark、失败重试/崩溃恢复细节、并发预算预留-结算。

## 7. 风险与阻塞

| 阻塞/风险 | 影响 | 解除条件 |
|---|---|---|
| 付费模型调用未授权 | 无法完成 M2 的“真实 LLM 首次自主协作任务”，插件只能停在假宿主验证 | 用户明确授权（模型/Provider、总预算上限、可接受费用）；或提供可用且允许使用的现有模型凭据 |
| 无目标仓库 / 无本地 OpenCode 工作副本 / 无同步授权 | 无法把 `plugin/` 落到上游结构、无法 `bun typecheck`、无法跑 Actions、原版回归无法执行 | 用户确认四项：仓库、本地副本路径、分支、推送授权（见 `docs/M2-repo-prep.md`） |
| 本机无 Bun/tsc | 类型与真实 API 兼容性只能靠读源码推断 | 授权安装 Bun（或允许在云端 CI 里跑第一次构建） |
| 假宿主与真实插件 API 的偏差 | 首次编译/运行可能返工 | 首次 `bun typecheck` + 在真实 OpenCode 上跑插件用例 |
| KV 多实例并发写 | 可能丢更新 | 后续把互斥下沉到 KV/CAS 或约束单写者；当前先限制单进程 |

## 8. 下一阶段

按 P0 剩余项推进，顺序取决于上面两个阻塞的解除：

1. **最小改动的落地形态**（不需改 OpenCode 核心）：先把 `plugin/` 作为外部/内置插件挂到 OpenCode 副本，
   跑 `bun typecheck` 与真实宿主集成测试；若类型/接口有小偏差按真实源码修正。
2. **真实模型首次自主协作任务**（需付费授权）：同一模型、同一目标、独立验收器，跑 A 单 Agent / B 主 Agent 派活 /
   C Harmes 团队，保存完整轨迹、通信记录、文件变更、测试输出、真实 token 用量与耗时。
3. 真实闭环成立后再补：事件回放、CLI 入口、文件租约、动态协调、团队记忆等 P1/P2 项。

---

## 附：同日第二轮 —— 自主决策与增量（2026-12-29 晚）

用户指出“这些问题你可以自己决定”。已把 4 个决策落成 ADR（`docs/decisions/`），不再询问：

| ADR | 决定 |
|---|---|
| ADR-0001 | 首个落地形态是**外部插件优先**（不改上游），真实类型检查与首跑通过后再提内建化 PR |
| ADR-0002 | v0.3 状态层保持**单 team 单 KV JSON 键 + 进程内互斥（单写者）**，给出 3 条升级触发条件 |
| ADR-0003 | 首个真实任务配置固定：3 人同模型、任务=个人知识库、`maxMessages=60`/`tokenBudget=200000`、不预设任务与分工、对照 A/B/C |
| ADR-0004 | 只有“上游内编译 + 真实 OpenCode 内运行 + 真实模型完成任务 + 证据落盘”才可从 `v0.3.0-dev` 改称 `v0.3` |

增量（第 8 个用例，`tests 8 · pass 8`）：

- `team_observe({ afterSeq })`：只返回 seq 更新的消息（≤50 条），避免成员反复读全量消息（M4 通信成本控制）；
- `team_message` / `team_broadcast` 新增 `queue:true`（映射 `delivery:"queue"`，空闲边界投递）；
- 投递瞬时失败**重试一次**，连续失败记 `message.delivery_failed` 事件、消息仍保留（不再一次失败即丢投递）。
