# ADR-0006：团队 Token 用量账本（增量结算）与预算语义

- 状态：Accepted / Implemented / Unit Tested / Real-host stub-verified（无真实模型；2026-12-29；真实 C 组复跑尚未执行，需用户重新确认预算授权）
- 相关：`docs/decisions/ADR-0003-first-real-task.md`、`docs/EVIDENCE.md`（I/J 段）、`plugin/src/core/runtime.ts`、`plugin/src/core/types.ts`

## 背景

run-1（`tokenBudget=200000`，38s）与 run-2（`tokenBudget=1000000`，172s、10 条消息）都在远未完成任务时进入
`budget_exhausted`，`tokensObserved` 分别为 211202 与 1247324。当时的猜测是「团队预算把 Session 累计 Token
重复计算了」。本 ADR 先用 v2.7.0 源码与真实 run-2 的 SQLite 数据核实语义，再决定口径。

## 源码证据（anomalyco/opencode v2.7.0 @ `0bca64a044e2313bc4120aabb9b7eef995dcee1c`）

| # | 结论 | 依据 |
|---|---|---|
| S1 | `Session.Info.tokens` 是**会话生命周期累计值**，不是单次调用增量，也不是某种投影 | `packages/core/src/session/info.ts`（`fromRow` 直接读 `row.tokens_*`）；`packages/core/src/session/projector.ts:97-108` `applyUsage` 用 `tokens_input = tokens_input + value.tokens.input` 逐次累加 |
| S2 | 累加发生在 `session.step.ended`（单步 usage）、`session.step.failed`（带 cost/tokens 时）、`session.usage.recorded`（辅助调用：title / compaction / generate） | `projector.ts:1140-1141, 1213-1229`；`packages/core/src/session/title.ts:83`、`compaction.ts:962`、`generate.ts:122-123` |
| S3 | 单步的 `tokens.input` 是该步**完整上下文**的非缓存输入（system prompt + 工具 + 历史），cache 读写单列；`tokens()` 用 `nonCachedInputTokens` 映射 `input`，五字段互不重叠，求和不会重复 | `packages/core/src/session/usage.ts:11-21`（`nonCachedInputTokens` / `cacheReadInputTokens` / `cacheWriteInputTokens`）；`packages/schema/src/token-usage.ts` `total()` 五者相加 |
| S4 | 重启后累计值仍在（SQLite `session_v2.tokens_*` 列），不随进程重启丢失 | `packages/core/src/session/sql.ts`（`tokens_input/output/reasoning/cache_read/cache_write` 列）；`info.ts` 从行读回 |
| S5 | 回退（revert）**不会**减少累计值；删除会话会删除行（之后读不到）；累计值在正常生命周期内单调不减 | `projector.ts:1242-1272`（revert 只删消息/收件箱/状态，不碰 tokens/cost）；`projector.ts:1087-1092`（deleted 删 `SessionTable` 行） |
| S6 | 同一会话的步骤在会话执行协调器内串行；`session.get` 读到的是行快照（步与步之间的值，不会是半步的撕裂值） | `specs/v2/session.md`（SessionExecution/SessionRunCoordinator）；`projector.ts` 单事件循环投影 |
| S7 | 每次 `Step.Ended`/`Step.Failed`/`UsageRecorded` 之后，bus 会发布 `session.usage.updated`（ephemeral，公开事件），携带该会话**累计** `{cost, tokens}` | `projector.ts:113-137` `publishSessionUsage`；`packages/schema/src/session-event.ts:172-180`（在 `Definitions` 公开清单内） |
| S8 | `tokens` 是数量，不是金额；金额在 `Session.Info.cost`（`Money.USD`），由 provider/目录价计算，与 token 数量分开 | `packages/schema/src/session.ts`（`cost: Money.USD, tokens: TokenUsage.Info`）；`usage.ts:34-48` `calculateCost` |
| S9 | `cost` 在 aihub 上**不可用**：run-1/run-2 全部 6 个成员会话与单 Agent 回归会话的 `session_v2.cost` 都是 `0.0`；`usage.record()` 优先用 provider 上报（上报 0 视为权威），否则按模型目录价 `calculateCost`；aihub 自定义 provider 未配置价格 → 0。**无法区分「免费」与「未计价」** | `%TEMP%/harmes-live/data/opencode/opencode.db` `session_v2.cost` 只读查询；`usage.ts:51-62`；本机配置 `providers.aihub` 无 `cost` 表 |
| S10 | `session.usage.updated` 的发布值来自**发布时刻**的 `session_v2` 行（`publishSessionUsage` 重新 SELECT 累计列），由 `Step.Ended`/`Step.Failed`/`UsageRecorded` 触发、经 bus 顺序发布；事件可能重复携带同一累计值，且消费者异步处理时可能出现**旧值晚到**（out-of-order） | `projector.ts:113-137, 1000-1016`；`session-event.ts:172-180` |

真实 run-2（`team_x1uao3ly`）的 SQLite 行（`%TEMP%/harmes-live/data/opencode/opencode.db` 的 `session_v2`，只读查询）：

| 成员 | input | output | reasoning | cache.read | 合计 |
|---|---|---|---|---|---|
| A (Ada) | 37769 | 5300 | 9720 | 505344 | 558133 |
| B (Bo) | 18573 | 5652 | 2636 | 238080 | 264941 |
| C (Cy) | 33372 | 6958 | 6907 | 461824 | 508061 |
| 合计 | 89714 | 17910 | 19263 | 1205248 | **1331135** |

熔断瞬间 `tokensObserved=1247324` 与最终 1331135 的差（84811）是熔断后两个被中断步骤的 usage；`cache.read`
占最终总量 90.5%。**旧实现 `tokensObserved = max(tokensObserved, Σ sessions.tokens)` 并没有把同一增量累计两次**：
每次读都是「三会话累计值之和」取历史最大值，单调且等价于「相对创建时基线 0 的团队总量」。

## 根因（不是重复计算）

1. **口径错配**：预算按「真实累计 token」计量，而累计 token 的大头是每一步重发的上下文缓存读取（run-2 占 90%+）。
   200k / 1M 的预算对 3 个多步 Session 而言只够 ~40s / ~170s；`tokensSpent`（消息字符估算 714）与它完全不是一个量纲，
   却显示在同一行 `tokens max(tokensSpent, tokensObserved)/tokenBudget`。
2. **两个量纲共用一个上限**：`ensureBudget` 用估算 `tokensSpent + cost <= tokenBudget`，`syncObservedUsage` 用真实
   `tokensObserved >= tokenBudget`，同一个 `tokenBudget` 同时约束两种单位。
3. **只在 `observe` 时同步**：成员不调 `team_observe` 就不会结算/熔断（run-2 中 B/C 全程只 observe 一次，
   A 第二次 observe 已在 +38s 用掉 26%，直到 +171.9s 才再次 observe 触发熔断）。
4. **旧状态没有 per-member 账本**：无法处理加入团队前的历史、部分失败、回退、重启后的可审计增量，也无法在熔断时
   保存各 Session 的观测值/增量/累计值。

## 决定

1. **per-member 账本**（`TeamMember.usage`：`baseline` / `lastObserved` / `tokensObserved`），团队 `budget.tokensObserved`
   只累加正增量：
   `delta = max(0, current - lastObserved); lastObserved = max(lastObserved, current); team += delta`。
2. **基线**在 `createTeam` 时读取：新建 Session 为 0；已存在 Session 取当时累计值（历史用量不计入团队）；读不到则
   `baseline=null`，在首次可读样本时建立基线并记 `usage.baseline_established`（保守：未知历史不向团队计费）。
3. **回退/重置**：显式采样（observe/变更/resume 走 `session.get`）读数低于高水位时 delta=0、团队总量不减、高水位保持；
   记录一次 `usage.rollback`（同一回退周期不重复），之后只有超过旧高水位才重新计增量（与任务书公式 `lastObserved = max(...)` 一致）。
   **推送事件（`session.usage.updated`）的读数低于高水位视为 stale（乱序/旧值），静默忽略：不记 `usage.rollback`、不设 `rollbackAt`、
   不产生 `usage.sampled`**；真正回退由下一次显式采样确认（见决定 10）。
4. **部分失败**：读不到/会话缺失只记该成员 `lastError` 与一次 `usage.sample_failed`，其账本不动；恢复后
   `usage.sample_recovered` 并从原高水位继续结算。未知用量不被描述为 0。
5. **旧状态兼容**：没有账本的旧状态在首次写入路径（observe/变更）采用「保留旧总量 + 现值为基线」：
   `budget.usage.legacyObserved = 旧 tokensObserved`，成员基线=首次读到的累计值，记 `usage.ledger_adopted`；
   不重算、不清零旧证据。`budget.tokensSpent`（旧估算字段）迁移为 `budget.messageUnits`，记 `state.migrated` 事件保留旧值。
6. **两项预算指标分开定义（不是同一量纲）**：
   - **Token 安全上限**（唯一强制上限）：`tokenBudget` 约束 `tokensObserved`，单位是 **token 数量（不是货币）**；
     统计口径 = 每成员 Session 生命周期累计 `tokens`（`input+output+reasoning+cache.read+cache.write`，**包含缓存读取**）
     相对建队时基线的正增量之和；`messageUnits`（`ceil(len/4)`）只是消息审计字段，永不与 `tokenBudget` 比较。
   - **费用上限（当前未启用）**：OpenCode 的 `Session.Info.cost` 在 aihub 上恒为 `0.0`（S9），无法作为计费依据；
     因此本版本**不实现也不声称**货币上限，不把 token 数折算成金额。若未来 provider 能提供可靠 `cost`，应新增独立的
     `costBudget`（USD）与 cost 账本，与 token 上限分开计量、分别熔断；现有 `tokenBudget` 语义不变。
7. **结算时机**：`observe`、所有成员变更（create_task/claim/release/complete/verify/handoff/send/userTell）、`resume`
   之前都先结算；并订阅 `session.usage.updated`（ephemeral）在每步结束后即时结算（`runtime.noteUsage`）。
   ephemeral 事件可能丢，因此 observe/变更结算仍是权威来源。
8. **熔断**：`tokensObserved >= tokenBudget` 或消息数超过 `maxMessages` 时转 `budget_exhausted`、`reward=0`、中断全员、
   `budget.exhausted` 事件携带 `trigger`、`observed`、`budget` 与每成员 `{baseline,lastObserved,tokensObserved}` 快照；
   只在 `running` 时熔断一次；中断时为每个成员记 `member.offline`（`data.reason = "budget_exhausted"`）。
   **熔断后账本冻结**：`budget_exhausted` / `cancelled` 状态下 `observe` 与迟到的 `session.usage.updated` 都不再修改账本、不再发事件；
   熔断后被中断的 in-flight 步骤仍可能完成并计入宿主 Session 的累计值（run-2 差 84811；stub 实测 B 130），这部分**不计入冻结账本**，
   属于「熔断快照 vs 宿主最终累计」的已知差异，复核时以 `budget.exhausted.data` 快照为准并另查宿主会话。`completed` 团队仍可正常结算（不会再熔断）。
9. **消息估算不再与 `tokenBudget` 比较**：`ensureBudget` 只检查消息条数；`messageUnits` 只入账审计。
   这是对旧语义（估算与真实 token 共用 `tokenBudget`）的有意修正，原因见「根因 2」。
10. **宿主事件时序健壮性**：`noteUsage` 只在非冻结状态处理事件；`current == lastObserved` 的重复事件 delta=0 且不产生事件；
    `current < lastObserved` 的旧值事件按 stale 忽略（不伪造回退）；多成员事件经 per-team 互斥锁串行写入，
    `usage.sampled` 带 `source: "host-event"`，团队总量始终等于各成员正增量之和。

## 保留的旧语义与原因

- 旧 `tokensObserved = max(prev, Σ session 累计值)`：对「新建 Session」数值上等于新账本（基线 0），但无法排除已有历史、
  无法审计每成员贡献、无法处理部分失败/回退。新账本保留其单调性（高水位），数值口径不变（仍为五字段之和）。
- 旧 `tokensSpent` 字段：重命名为 `messageUnits`，旧状态读取时兼容迁移；run-1/run-2 证据文件不改写。

## 后果与限制（诚实记录）

- 预算仍是「累计 token 计数」，包含每步重发的 cache.read；它不是新内容 token，也不是金额。想要「新内容 token」口径需另立 ADR。
- **子会话不计入**：OpenCode 的 usage 按 `sessionID` 归属，成员派生 subagent 的用量不在成员 Session 的 `tokens` 里，
  团队预算看不到它。真实复跑必须确认没有隐藏子会话（或另做归集）。
- `session.usage.updated` 是易失事件（SSE 4096 dropping queue、断线丢）；丢失时由下一次 observe/变更结算补齐。
- 多实例/跨进程仍不互斥（原有边界）。
- 真实宿主验证（无真实模型）：用隔离配置 + 本地 HTTP stub provider（`stub/stub-model`，固定 usage 130）启动真实 `opencode v2.7.0 serve`，
  验证了 `session.usage.updated` 的真实送达与即时结算、重复/乱序由单测覆盖、熔断/中断/冻结/`member.offline` 行为，见 `docs/EVIDENCE.md` J12。
  真实 DeepSeek 上的事件时序与频率仍需 run-3 验证。
- **熔断后冻结的代价**：熔断后被中断的 in-flight 步骤仍可能完成并增加宿主 Session 累计（stub 实测 team2：账本冻结 130，宿主最终 A+B=260），
  这段用量不在 `tokensObserved` 里；它是「快照 vs 最终」的已知差异，不是漏算已观测增量。

## 状态

`Implemented` + `Unit Tested`（`plugin/test/budget.test.ts` 15 例 + `plugin.test.ts` 15 例 = 30 + `tools/first-task` 5 例 +
dryrun 通过）+ `Real-host stub-verified`（真实宿主 + 本地桩 provider，无真实模型、无外部 API；`observe` RPC 的 undefined 属性编码 bug 在该验证中发现并修复）；
**尚未 Live Verified**（C 组 run-3 未执行，需用户确认预算授权）。
