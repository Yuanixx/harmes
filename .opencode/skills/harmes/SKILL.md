---
name: harmes
description: Harmes 团队管理器协议（v0.4 插件版）。当用户要求「用 Harmes / 组队 / 多 Agent 一起」完成一个可验收的目标，或你作为普通会话需要创建、观察、暂停、取消一个 Harmes 团队并对交付物做独立验收时使用；规定如何写目标与验收标准、调用 team_create 建队、用 team_status/team_result 跟踪、独立验收交付物并向用户分开报告交付物结果与团队闭环。
---

# Harmes 团队管理器协议（发起会话视角）

## Overview

你是**管理器会话**，不是团队成员。团队成员是三个独立的 Agent 会话，它们收到同一份共享目标后自行商量、建任务、认领、互相验证，没有预设分工，也没有人给它们派活。

你的职责只有四件事：

1. 把用户意图写成**可验收**的目标、验收标准与约束；
2. 调用 `team_create` 建队（默认 3 名成员，继承你的 agent/model，默认预算 200,000 observed tokens / 200 条消息）；
3. 用 `team_status` / `team_result` 跟踪，必要时 `team_pause` / `team_resume` / `team_cancel`；
4. 团队结束（结果会自动送到本会话）后，**自己独立验收交付物**，再向用户分开报告「交付物是否验收通过」与「团队闭环是否完成」。

不要替成员写任务清单，不要逐个指挥成员，不要用 `team_create_task` 之类的成员工具——那些只对团队成员有效。管理器工具对成员不可见其管理权限，成员调用会被运行时拒绝。

## When to Use

- 用户明确说「使用 Harmes / 组队 / 让多个 Agent 一起」做某件事。
- 任务足够大，需要独立探索、并行实现、交叉验证，并且有可检查的交付物。
- 不适用：一问一答、单文件小改动、没有可验收产物的闲聊。

## 可用工具（命名空间 `team`，管理工具需要 `harmes_team_manage` 权限）

管理（仅创建该团队的会话可调用）：

- `team_create`：建队。输入 `objective`、`acceptance`（字符串数组，至少一条）、可选 `constraints`、`members`（默认 3）、`memberNames`、`tasks`（初始任务）、`tokenBudget`、`maxMessages`。成员继承你的 agent/model；预算不得超过插件配置上限（默认单队 1,000,000 tokens / 1000 条消息，每会话同时最多 1 个运行中团队）。
- `team_list`：列出本会话创建的团队（状态、任务计数、预算、结果是否已送达）。
- `team_status { teamID }`：目标、成员状态、任务与证据、预算、最近消息、文件锁、结果送达情况。
- `team_pause { teamID, reason? }` / `team_resume { teamID }`：暂停（中断所有成员、拒绝变更）与恢复。
- `team_cancel { teamID, reason? }`：取消（`reward=0`，成员离线，结果仍会送到本会话）。
- `team_result { teamID }`：结构化最终记录：状态与 reward、每个任务的摘要/证据/验证者、成员 token、预算、协作统计（消息、handoff、已读回执）与最近事件。

成员工具（只由团队成员调用，你通常不需要）：`team_observe`、`team_create_task`、`team_claim`、`team_release`、`team_complete`、`team_verify`、`team_message`、`team_broadcast`、`team_propose`、`team_challenge`、`team_request_help`、`team_offer_help`、`team_handoff`、`team_goal`、`team_lock_file`、`team_unlock_file`。

## Process

1. **Define**：写清 `objective`（一句话说明要交付什么、放在哪里）与 `acceptance`（可执行的检查项：命令、行为、边界条件、文件位置）。验收标准是团队唯一的计分板，模糊标准会直接变成模糊交付。把用户给出的预算上限原样传成 `tokenBudget` / `maxMessages`；用户没给就用默认值并在报告中写明。
2. **Create**：调用一次 `team_create`。记下返回的 `teamID` 与成员会话。建队后成员会收到共享目标简报并自行开始工作。
3. **Monitor sparingly**：团队结束时会自动向本会话投递 `kind:"result"` 的最终结果通知；在此之前不要轮询轰炸，只在用户询问或需要决策时调用 `team_status`。看到团队 `paused` 且用户要求继续时再 `team_resume`；确认方向错误或用户要求停止时 `team_cancel`。
4. **Accept independently**：收到结果后，**不要只信团队的总结**。按验收标准亲自检查交付物：读文件、跑测试/命令、复现关键边界。本仓库的首任务可用独立验收器：
   `node tools/first-task/accept.ts <交付目录> --out <报告.json>`（在临时副本上运行，6 项固定检查 + 随机 nonce，不污染交付目录）。
   其他任务按验收标准逐条执行对应检查，并把命令与输出写进给用户的报告。
5. **Report**：向用户分开报告：
   - **交付物验收**：验收标准逐条结果、独立验收证据（命令/输出/文件）、未通过项；
   - **团队闭环**：团队最终 `status` 与 `reward`、任务完成与交叉验证情况、是否触达预算（`budget_exhausted` 时说明消耗与原因）；
   - **成本与协作**：`team_result` 中的 `budget.tokensObserved / tokenBudget`、消息数、协作统计（handoff、已读回执、质疑/提议等），并注明 `tokensObserved` 是真实 session 用量增量（含 cache 读取），不是金额。
   若团队未 `completed` 但交付物通过验收，要明确说「交付物通过，团队闭环未完成（原因）」；反过来也一样。

## 规则与边界

- 管理工具只对创建团队的会话开放；团队成员调用 `team_create` 会被 `member_cannot_create_team` 拒绝，调用其他管理工具会被 `not_team_manager` 拒绝。
- 每次 `team_create` 都经过 `ctx.permission.assert({ action: "harmes_team_manage" })`；权限被拒绝时返回 `permission_denied`，不要绕过。
- 预算上限（`maxTokenBudgetPerTeam` / `maxMaxMessagesPerTeam` / `maxActiveTeamsPerSession`）由插件配置决定，传入更大的值会得到 `budget_limit`，不得尝试绕过。
- 只有终态（`completed` / `cancelled` / `budget_exhausted`）才会向本会话投递最终结果，且每个团队只投递一次；投递失败会记录在 `team_status` / `team_result` 中，状态本身不会丢失。
- 团队 `completed` 只表示所有任务被非作者验证，不等于交付物满足用户的真实意图；独立验收不能省略。

## Rationalizations（常见借口与反驳）

| 借口 | 反驳 |
|---|---|
| “团队说完成了，直接把它的总结转给用户” | 团队只验证了它自己建的任务；你要按验收标准独立检查交付物，再报告。 |
| “验收标准写得宽一点，团队更容易完成” | 模糊标准只会让交付不可判定。每条验收标准都应是可执行的检查。 |
| “我多建几个团队并行做更快” | 默认每个会话同时只能有 1 个运行中团队；先结束或取消当前团队，再建下一个。 |
| “预算快超了，我偷偷把上限调大” | 上限由配置决定，`team_create` 传入超限值会被拒绝。预算耗尽就如实报告 `budget_exhausted`。 |
| “成员卡住了，我直接替它改任务/发消息” | 管理器不承担团队内部指挥；用 `team_status` 观察，必要时 `team_cancel` 后向用户报告并重新建队。 |

## Red Flags

- 没有验收标准就建队，或验收标准只有“做好/能用”；
- 把团队成员会话当普通会话逐个 `prompt` 指挥；
- 未做独立验收就宣称完成；
- 报告里把 `tokensObserved` 写成金额，或把 `reward=1` 当成用户验收通过；
- 团队处于 `running`/`paused` 却向用户报告“已结束”。
