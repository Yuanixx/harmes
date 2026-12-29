# tools/small-tasks — 小型协作任务与低成本实验环境（P2）

两个可重复、自动验收的小任务，用来验证 Harmes 的**协作需求**与**证据链路**，不依赖真实模型即可完整演练。
每轮随机生成数据，写死答案无法通过；验收器只读 `answer.json` 并与本轮 ground truth 比较，不信任团队自己的任务摘要。

| 任务 | 协作需求 | 交付物 |
|---|---|---|
| `independent_exploration` 独立探索 | 三份数据文件可并行检查，答案必须合并每份文件的 1 条 `flag=1` 记录 | `answer.json` `{flagged:[{file,code}...]}` |
| `private_aggregation` 私有信息汇总 | 三名成员各持一条私有线索（整数 + 词），任何单条都不足以得到答案，必须通过团队消息汇总 | `answer.json` `{sum, words:[升序]}` |

## 文件

| 文件 | 作用 |
|---|---|
| `contracts.ts` | 两个任务的目标 / 验收 / 约束、3 成员与预算（50k tokens / 40 消息）、随机种子生成与写入 |
| `accept.ts` | 独立验收：读 `answer.json` 对照本轮 ground truth；返回逐项检查、expected、observed |
| `record.ts` | 证据记录器：结果指标与协作指标**分开**写入 `evidence.json` 与 `SUMMARY.md` |
| `run.ts` | 无模型演练：FakeOpenCode + 脚本化成员动作 → 建队/任务/消息/非作者验证/完成 → 验收 → 负向对照 → 证据包 |
| `small-tasks.test.ts` | 契约校验 + 两个验收器的正/负向控制 + 两次 dry-run 全链路断言 |

## 本地命令

```bash
cd E:/hermes
node --test tools/small-tasks/*.test.ts     # 4 tests, pass 4
node tools/small-tasks/run.ts               # 两个任务 → out/small-tasks/<task>/
node tools/small-tasks/run.ts private_aggregation   # 只跑一个
```

每个任务输出在 `out/small-tasks/<task>/`：`state.json`、`events.jsonl`、`messages.jsonl`、`usage-samples.jsonl`、
`acceptance.json`、`evidence.json`、`SUMMARY.md`、`negative-acceptance.json`，以及 `workspace/`（种子文件 + `answer.json`）。

## 证据里的两类指标

- **结果指标 `result`**：团队终态、`reward`、独立验收是否通过、verified 任务数、`tokensObserved/tokenBudget`、消息数。
- **协作指标 `collaboration`**：活跃成员数、任务负责人/验证人、非作者验证数、消息按 performative 与发送者计数、投递失败、交接、求助/支援、**消息已读回执**（`readReceipts` / `readsByMember` / `messagesFullyRead` / `unreadMessages`；回执来自显式 `team_observe { markRead: true }`，ADR-0009）。

两类指标分别记录，不揉成一个不透明总分；预算仍按 ADR-0006 的 Token 安全上限（含 `cache.read`，token 数量不是金额，费用上限未启用）。

## dry-run 证明了什么 / 没证明什么

**证明了**：任务契约能通过 RPC schema；随机种子与验收器工作正常；负向对照（少一条记录 / 只用一个成员的线索）会被拒绝；
在 FakeOpenCode 上，3 名成员的建队、任务认领、消息、非作者验证、`completed/reward=1`、预算账本与证据包全链路可重复跑通。

**没证明**：没有调用任何模型——决策与文件写入都是 `run.ts` 的脚本；`tokensObserved=3660` 是模拟的会话累计值；
因此**不是** `Live Verified`，也不能当作「多 Agent 协作收益」的证据。`private_aggregation` 的私有隔离目前是任务约束
（只读自己的 `private/<id>.txt`），运行时尚未强制按成员隔离文件读取；真实模型实验需要另行检查是否越权读文件。

## 真实模型实验时如何复用

`contracts.ts` 与 `accept.ts` 不变；把脚本成员替换为真实 Session 与模型即可。A/B/C 对照共用同一任务与验收：
A 单 Agent（一个会话做完整任务）、B 多 Agent 无通信（各自独立、最后合并）、C 多 Agent 可通信（Harmes 团队），
在**匹配的计算预算**下比较结果与协作指标；只有超过同预算的单 Agent / best-of-N，才能说明协作本身带来提升。
