---
name: harmes
description: Harmes 团队管理器协议（v0.4 插件版）。用户要求「用 Harmes / 组队 / 多 Agent 一起」、追问进度、要求原队继续或追加工作时使用。先用 team_list、team_status 找到同一工作，优先复用持续团队；用 team_create 建队、追加或结束，独立验收并分开报告交付物与团队闭环。
---

# Harmes 团队管理器协议（发起会话视角）

## Overview

你是**管理器会话**。每个团队成员都有独立的 Agent 会话，收到同一份共享目标后自主认领任务、补充缺口并互相验证。管理器不占成员名额，也不能替成员互验。

**同一工作优先原队。** 每轮先查本会话的 `team_list`，再以 `team_status` 核对目标、约束、任务、成员及余额。仅追问进度时据实答复。需补交付项时只传缺口，保留原 `teamID`。`tasks` 只写交付项及依赖，不指定负责人、不逐个发送指令、不调用 `team_create_task` 等成员工具。

**主会话压缩后**：在创建团队的原会话执行 `team_list {}`，再以返回的真实编号执行 `team_status {"teamID":"T"}`。按目标和约束识别原队，核对成员意图、在手任务、待认领项、近期交付及验证证据；有人仍在处理或用户已从面板追加同一项时，直接接续观察。列表为空先确认是否回到了创建者会话。上下文压缩、暂时没有通知、面板断线均不足以判断团队已结束。

**原生面板**：在管理器会话点成员看工作和收件，展开「全部活动」查看可见原文及逐人回执。正文返回给成员不等于明确已读，管理器无权读取成员间私信。持续队仍在运行且允许追加时，首页或成员页「新增任务」确认后向原队发布一项开放任务，成员自行认领。取消不发布；结果不明先核对原队，勿用工具重复追加。离线演示和导出快照只供查看。

## When to Use

- 用户明确说「使用 Harmes / 组队 / 让多个 Agent 一起」做某件事。
- 任务足够大，需要独立探索、并行实现、交叉验证，并且有可检查的交付物。
- 不适用：一问一答、单文件小改动、没有可验收产物的闲聊。

## 可用工具（命名空间 `team`，管理工具需要 `harmes_team_manage` 权限）

管理（仅创建该团队的会话可调用）：

- `team_create` 三种互斥用法：新建传 `objective`、`acceptance`（字符串数组，至少一条），可选 `ongoing`、`handoverFrom`、`constraints`、`tasks`（每项含 `title`，可带 `deps`）、`members`、`memberNames`、`agent`、`model`、`memberTokenBudget` 或 `tokenBudget`、`maxMessages`。未指定 agent/model 时沿用宿主可提供的发起会话设置。原队追加只传 `{teamID,tasks}`，结束只传 `{teamID,finish:true}`。
- `team_list`：列出本会话创建的团队（状态、任务计数、预算、结果是否已送达）。
- `team_status { teamID }`：目标、成员状态与失败信息、任务（含 cancelled/merged 记录）与证据、预算压力、文件锁、是否等待管理器与结果送达情况。管理器通过任务记录核对进展，状态页不展示成员私信。
- `team_pause { teamID, reason? }` / `team_resume { teamID }`：暂停（中断所有成员、拒绝变更）与恢复。
- `team_cancel { teamID, reason? }`：取消（`reward=0`，成员离线，结果仍会送到本会话）。
- `team_result { teamID }`：结构化最终记录：状态与 reward、`outcome`（分别列出交付物验收 delivery、任务闭环 collaboration、全生命周期预算 budget 与 reward）、`settlement`（结算尝试次数/耗时/quiet|timeout 与宿主能力边界）、每个任务的摘要/证据/验证者/closure、你记录的独立验收结果 `independentAcceptance`、成员 token、预算、协作统计与最近事件；并附 `contextCost` 审计（精确观测/字符估算/宿主不可取得数据分开标注）。加 `handover:true` 可先看精简交接文本。
- `team_record_acceptance { teamID, status, summary, evidence?, task? }`：在**你亲自完成独立验收后**，把你自己的显式验收结论（`passed` / `failed` / `insufficient`）记录到团队状态；只有管理器会话能调用，记录会持久化并出现在 `team_result` 与面板中。不要把自己没验证过的结果写成 `passed`。

成员工具（只由团队成员调用，你通常不需要）：`team_observe`、`team_create_task`、`team_claim`、`team_release`、`team_complete`、`team_verify`、`team_merge_task`、`team_cancel_task`、`team_set_intent`、`team_message`、`team_broadcast`、`team_propose`、`team_challenge`、`team_request_help`、`team_offer_help`、`team_handoff`、`team_goal`、`team_lock_file`、`team_unlock_file`。

## 同一工作跨轮继续

1. **先找原队**。仅本管理器创建、目标与授权一致、`ongoing:true` 且 `running` 的团队可追加或结束。`awaitingManagerSince` 表示本轮已互验、等待管理器决定，仍可续用。用户要求继续已暂停工作时先 `team_resume`。`finalizing` 只等结果；普通队按原流程自动结算。状态不符或调用结果不明时重查原队，勿盲目重试或新开人。
2. **确需新建才建队**。可能有追问、返工或分批交付时优先显式传 `ongoing:true`。一次性交付可省略，全部互验后自动结算。旧队已终态时，先查 `team_result {teamID, handover:true}`、核对当前工作区，再决定是否开新队。仅确需同一工作的历史线索时，在新建参数中显式加 `handoverFrom:"旧队ID"`，引用本管理器已结束队的短摘要。不得自动带入无关历史、转发私信或重绑旧会话；新队有独立账本。
3. **原队接续**。以下按轮演示，`T` 替换为创建返回的 `teamID`。收到 `kind:"round_ready"` 后查状态并亲自验收，再决定下一步，勿连发：

   ```text
   team_create {"ongoing":true,"objective":"完善本地搜索","acceptance":["中文可匹配，无命中返回空列表"],"tasks":[{"title":"实现中文搜索和空结果处理"}]}
   # 第一轮互验后，检查交付物，追加缺口
   team_status {"teamID":"T"}
   team_create {"teamID":"T","tasks":[{"title":"补齐中文和无命中的离线回归"}]}
   # 第二轮互验后，仅在亲自复测得到下列结果且确认结束时
   team_record_acceptance {"teamID":"T","status":"passed","summary":"中文与空结果通过","evidence":"离线夹具：搜索中文命中 1 条，未知词返回 []"}
   team_create {"teamID":"T","finish":true}
   ```

   第一轮 2 人。互验后追加 1 项直接复用两名可用成员；原会话、用量、消息数和任务证据延续。新项由成员自主认领，`deps` 只能引用已有任务或本批更早的任务。仍需下一轮时报告进展并保留原队；等待期间不触发工作停滞超时，仍占活跃队名额。全部活跃任务已互验且确认收尾时及时 `finish:true`，再等最终结果。`team_cancel` 会取消，`team_record_acceptance` 只记验收，两者都不能代替正常结束。

## 按任务数建队

- **已知任务**：`team_create` 的 `tasks` 非空时，初始人数按任务数确定，至少 2 人，安全上限 16 人。1 项开 2 人，一人交付、另一人查证后 `team_verify`；9 项开 9 人。超过 16 项仍保留全部任务，成员分批认领。依赖仍须满足，一人同时只持一项。
- **尚未拆分**：没有初始任务时默认 3 人，可用 `members` 指定初始人数。`members` 必须为 1–16 的整数，有任务时任务数优先；`memberNames` 的长度须等于实际初始人数。小队也要留出非作者验证者，禁止自验。
- **运行中**：每次成功新增任务，运行时根据 `open`、`claimed` 的合计数补足在线成员，至少 2 人，最多 16 个成员记录（含离线者），只增不减。例如 `members:2` 加两项初始任务，均未完成时再新增 7 项，原队可增至 9 人。每位新成员都有独立会话、共享目标简报和原队的预算规则。建会话失败或触顶时任务仍保留，查 `team_status` 和活动记录，切勿重复建任务。历史固定成员团队与显式名单的 RPC 团队不自动扩员。
- **结束提醒**：原生面板只在看到当前团队进入终态时短暂显示行内提示，随后自动收起；打开历史团队只看常驻结论。无需关闭底部弹窗。管理器仍收取 `kind:"result"`，独立验收以交付物和证据为准。

## Process

1. **Define**：写清 `objective`（交付物与位置）、`acceptance`（可执行的检查项和边界）和 `constraints`（授权范围、环境、禁止项）。按用户指定的口径传每人限额 `memberTokenBudget` 或全队共享限额 `tokenBudget`；两者互斥。消息上限 `maxMessages` 全队共享。用户未指定额度时省略相应参数，核对返回的实际口径。
2. **Continue or create**：按上面的流程复用或新建，记下 `teamID` 与成员。运行中成员也可用 `team_create_task` 补充缺口。不要把验收标准拆成验证任务。
3. **Monitor sparingly**：只在用户询问或需要决策时调用 `team_status`，不轮询。持续队本轮互验后及时决定追加、保留或结束。终态才投递 `kind:"result"`，用 `team_result` 核对最终记录。确认方向错误或用户要求停止时 `team_cancel`。
4. **Accept independently**：按验收标准亲自检查交付物：读文件、跑获授权的测试/命令、复现关键边界。本仓库的首任务可用独立验收器：
   `node tools/first-task/accept.ts <交付目录> --out <报告.json>`（在临时副本上运行，6 项固定检查 + 随机 nonce，不污染交付目录）。
   其他任务按验收标准逐条执行对应检查，并把命令与输出写进给用户的报告。检查完成后调用 `team_record_acceptance` 记录你的显式结论与证据（passed/failed/insufficient），使「团队闭环」与「独立验收」持久分开可查。
5. **Report**：向用户分开报告：
   - **交付物验收**：验收标准逐条结果、独立验收证据（命令/输出/文件）、未通过项；
   - **团队闭环**：团队最终 `status` 与 `reward`，并分开报告 `outcome.delivery` / `outcome.collaboration` / `outcome.budget`（预算 compliance 为 compliant/exceeded/unknown；结算超时或无法确认用量时不得当作合规）与 `outcome.settlement.assurance`（`confirmed/best_effort/unknown`，`executionStopped/usageConfirmed/usageStable`）；若结果含 `usageIntegrity`，需报告终态后是否检测到迟到用量（`lifetimeUsage.lateTokens`、`integrity.budgetViolationDetected/experimentValid`），且不得改写原始结算快照/奖励；活跃任务完成与交叉验证情况（冗余任务是否被带证据合并/撤销）、成员是否因执行失败不可用或团队因全员不可用/停滞/全任务撤销而 `failed`；
   - **成本与协作**：报告实际人数、扩员异常、消息数和协作统计。`team_result.budget` 有 `memberTokenBudget` 时报告单人最高新用量 `memberTokensUsed / memberTokenBudget`，另列含缓存读取的全队总量 `tokensObserved`；仅共享模式用 `tokensObserved / tokenBudget` 计算比例。`contextCost` 中精确计数、chars/4 估算与宿主未暴露项应分开表述；`sources` 重叠，不可求和。费用只引用宿主报告的 `cost`，注明未独立核价，部分模型可能返回 0。
   若团队未 `completed` 但交付物通过验收，要明确说「交付物通过，团队闭环未完成（原因）」；反过来也一样。

## 规则与边界

- 管理工具只对创建团队的会话开放；团队成员调用 `team_create` 会被 `member_cannot_create_team` 拒绝，调用其他管理工具会被 `not_team_manager` 拒绝。
- 每次 `team_create` 都经过 `ctx.permission.assert({ action: "harmes_team_manage" })`；权限被拒绝时返回 `permission_denied`，不要绕过。
- 默认每人独立 **200,000 个新 token**，新成员从自己的基线计量。未缓存输入、输出、推理、缓存写入计入，扣除有记录的缓存读取；没有拆分时按观测量计。任何一人超额都会使团队超预算，余额不能转让。显式 `tokenBudget`、沿用旧配置 `defaultTokenBudget` 或旧共享队按全队含缓存读取的总量扣减；显式 `memberTokenBudget` 优先于配置。消息默认全队 200 条，增员不重置。
- 默认限额参数最高 1,000,000 tokens、1,000 条消息（`maxTokenBudgetPerTeam` / `maxMaxMessagesPerTeam`，超限 `budget_limit`）；每会话同时默认最多 1 个运行或暂停中的团队（`maxActiveTeamsPerSession`，超限 `team_limit`）。
- 普通队全部互验后、持续队结束时进入持久化 `finalizing`，冻结任务/消息/成员唤醒。事务提交后在安全步骤边界中断成员，等待执行停止、累计用量连续稳定及静默窗口（默认 quiet 1000ms、unconfirmed hold 为 2×quiet）。从进入 `finalizing` 起默认上限 10 秒；进入时有执行在途或截止前观察到执行或步骤开始时，总上限为 40 秒。重复开始事件不续期，显式 `finalizationTimeoutMs` 优先，预算不变。
- 只有终态（`completed` / `cancelled` / `budget_exhausted` / `failed`）才会向本会话投递最终结果，每个团队只投递一次。结算前不发放 reward；无法确认时是 `failed`/reward 0，`outcome.settlement.assurance` 明确为 `confirmed/best_effort/unknown`，严格实验可配置 `requiredSettlementAssurance:"confirmed"`。终态后迟到用量写入 `usageIntegrity` 且不改原始奖励；投递失败记录在 `team_status` / `team_result`，状态不丢，重启不重复发放。
- token 或消息用量达 75% 时 warning，95% 时 critical。临界时禁止新任务与成员消息，认领也可能受限（`budget_wrap_up`）。恰好达到额度仍合规，超过上限才 `budget_exhausted`。全部任务被取消/合并后给有限重规划宽限（默认 30s），无有效交付则 `failed`；工作期间无协作进展超过配置时限（默认 120s 提醒、600s 自动失败）时提醒或 `failed`。
- 成员执行失败会按错误分类：鉴权失败立即不可用，模型不可用连续 2 次、其他错误连续 3 次后不可用；失败/离线成员持有的任务会重新开放给队友接管，全员不可用时团队自动 `failed`（reward 0）。
- 团队 `completed` 只表示所有**活跃**（非 cancelled/merged）任务被非作者验证且最终结算预算合规，不等于交付物满足用户的真实意图；若任务闭环完成但结算超预算，状态是 `budget_exhausted`、reward 0，此时 `outcome.collaboration.completed` 仍可为 true。独立验收不能省略，且应通过 `team_record_acceptance` 记录；它不会改变 reward/预算判定。

## Rationalizations（常见借口与反驳）

| 借口 | 反驳 |
|---|---|
| “团队说完成了，直接把它的总结转给用户” | 团队只验证了它自己建的任务；你要按验收标准独立检查交付物，再报告。 |
| “验收标准写得宽一点，团队更容易完成” | 模糊标准只会让交付不可判定。每条验收标准都应是可执行的检查。 |
| “我多建几个团队并行做更快” | 默认每个会话同时只能有 1 个运行中团队；先结束或取消当前团队，再建下一个。 |
| “预算快超了，我偷偷把上限调大” | 上限由配置决定，`team_create` 传入超限值会被拒绝。预算耗尽就如实报告 `budget_exhausted`。 |
| “成员卡住了，我直接替它改任务/发消息” | 用 `team_status` 核对阻塞，持续队可补充缺失交付项，保留原成员自主认领和互验。 |

## Red Flags

- 没有验收标准就建队，或验收标准只有“做好/能用”；
- 把团队成员会话当普通会话逐个 `prompt` 指挥；
- 未做独立验收就宣称完成；
- 报告里把 `tokensObserved` 写成金额，或把 `reward=1` 当成用户验收通过；
- 团队处于 `running`/`paused`/`finalizing` 却向用户报告“已结束”或提前宣布 reward=1。
