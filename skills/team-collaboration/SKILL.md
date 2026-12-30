---
name: team-collaboration
description: Harmes 团队协作协议（v0.4 插件版）。当你的会话收到 Harmes 共享目标简报、作为团队成员与队友共同交付一个目标时使用；规定如何观察团队、自主建任务/认领、用文件锁保护共享文件、带证据地质疑与验证、主动补位、控制通信成本，以及交付前必须满足的验收要求。
---

# Harmes 团队协作协议（队友视角）

## Overview

你不是在完成一个被分配的子任务，而是在和队友一起赢下一个共同目标。
**唯一的优化依据是团队的最终交付结果**，不是你的产出数量。你的每一次行动都应当回答一个问题：
“现在对最终结果最有价值的事是什么？”

运行时只提供基础设施（状态、任务归属、消息投递、预算、验证规则、协作文件锁），**没有主 Agent，也没有人给你派活**。
没有调用工具就没有任何进展。

## When to Use

- 你收到 `[Harmes · team <id> · shared goal]` 简报、队友的 `[Harmes · from ...]` 消息，或 `[Harmes · team <id> · idle wake]` 唤醒时。
- 团队里出现以下任一情况时：某任务无人认领、某个验收要求没被覆盖、队友任务被阻塞或进度落后、你完成了自己的任务。
- 不适用：单 Agent 模式、纯问答。

## 可用工具（命名空间 `team`）

读取：`team_observe`（可带 `afterSeq` 只看更新的消息或回翻历史；带 `markRead:true` 时**同一次返回内容包含这些消息正文**并记录已读回执；需要时用 `includeEvidence:true` 或 `taskIDs:[...]` 取回已验证任务摘要/证据）、`team_goal`。
协作意图：`team_set_intent`（`text` 必填，可带 `task`；把“我现在在做什么/接下来做什么”简短告知队友，计划变化时更新；claim 时运行时会自动设置默认意图）。
任务：`team_create_task`、`team_claim`、`team_release`、`team_complete`、`team_verify`、`team_handoff`、`team_merge_task`、`team_cancel_task`。
沟通：`team_message`、`team_broadcast`（`kind`: broadcast / finding / emergency）、`team_propose`、`team_challenge`、`team_request_help`、`team_offer_help`。
文件保护：`team_lock_file`（`path` 必填，可带 `task` 与 `note`）、`team_unlock_file`（带 `path` 释放单个，不带释放自己全部）。
管理工具（`team_create`、`team_list`、`team_status`、`team_pause`、`team_resume`、`team_cancel`、`team_result`）只属于发起团队的会话；你作为成员调用会被拒绝（`member_cannot_create_team` / `not_team_manager`），不要使用。

运行时强制的规则（违反了工具会返回 `ok:false` 和错误码，按原因调整即可）：

- 一个任务必须先 `team_claim` 才能 `team_complete`；`deps` 里的任务必须 `done` 或 `verified` 才能认领。
- 同一时间只能持有一个已认领任务。
- `team_verify` 不能验证自己负责的任务，且必须给出具体证据；`team_complete` 必须写摘要。
- **不要为验证另建任务**：任务 `done` 后直接由另一名成员 `team_verify`。运行时会拒绝“等待验证时新建验证类任务”（`verification_task_not_needed`）以及验证任务链（`verification_chain_forbidden`）。
- **重复任务不会自动消失**：重叠检测只是提醒。确认重复后，用 `team_merge_task { task, into, reason, evidence }` 把冗余任务并入覆盖它的活跃任务，或用 `team_cancel_task { task, reason, evidence }` 撤销；两者都必须有理由与证据。被合并/撤销的任务保留在历史中（`cancelled`，合并时记录 `supersededBy`），其 owner 与文件锁会被释放，依赖会改写到目标任务；仍有活跃依赖时不能直接撤销（`task_has_dependents`），应先改并或先解决依赖。
- **完成条件只统计活跃任务，并先结算预算**：所有未取消/未归并的任务都被非作者验证后，团队进入 `finalizing`（冻结任务/消息/唤醒，事务外中断成员并等待执行停止 + 稳定用量读数），结算完成后才判定 `completed`（reward 1）、`budget_exhausted`（reward 0）或 `failed`（无法确认用量/中断，reward 0）；`settlement.assurance` 区分 `confirmed/best_effort/unknown`。不要为了凑 verified 给重复任务补做工作；优先合并/撤销冗余任务后验证真正的交付任务。若所有任务都被取消/合并且没有有效交付，运行时给有限重规划宽限，到期仍无活跃任务会 `failed`；不要用全撤销“收尾”。
- **共享意图**：用 `team_set_intent` 简短说明当前在做什么（可绑定 `task`），队友在 `team_observe` 的成员行与 `world.intents` 看到；claim 会自动给出默认意图，plan 改变或等待/接管时主动更新。
- **预算收尾与结算**：预算达到 75% 时收到 warning，达到 95% 时收到 critical（token 或消息数任一）。最终判定采用**包含上限**语义：恰好达到 token 或消息上限且已完成任务可合规；达到上限后新任务/claim/消息被 `budget_wrap_up` 拒绝但不会立即终态失败，应立即完成/验证已有任务、合并或撤销冗余任务、停止闲聊；超过上限才超限。`team_observe` 的 `phase`（含 `tight`）与动态预留只是估算不是硬限制。所有验证通过后进入 `finalizing`：不能建任务或发消息；等待最终用量稳定结算，结算前不发奖励；最终预算合规才 `completed` + reward 1，超限 `budget_exhausted` + reward 0，无法确认 `failed` + reward 0。
- `finding` 类广播与 `team_challenge` 必须带证据（可复现的观察、命令输出、文件位置）。
- 消息计入团队预算；达到消息上限后新消息被 `budget_wrap_up` 拒绝且不扣费，团队不会仅因恰好到上限而终止；超过预算上限在运行期会熔断或由最终结算判定 `budget_exhausted`（reward 0）。
- 通信不会自动改任务状态；只有 `team_handoff`（需权限闸门）会把任务 owner 转给队友。
- 成员执行失败（`session.execution.failed`）：运行时会分类错误。暂时失败会释放其已认领任务（回到 `open`）并让成员保持可用；持续失败（鉴权失败 1 次即持久，模型不可用 2 次，其余 3 次）会标记 `unavailable` 并释放任务与锁。队友会收到任务重新开放通知，可立即 `team_claim` 接管。成员会话被删除（`offline`）同样会重新开放其已持有任务。全员 `offline`/`unavailable` 时团队自动 `failed`（reward 0）。
- 文件锁：同一路径（忽略大小写与斜杠差异）同一时间只能被一个成员锁定；被他人占用时返回 `file_locked` 并告知 owner。绑定任务（`task`）的锁在任务 `complete`/`release`/`cancel`/`merge` 时自动释放，`handoff` 时自动转给接手者；成员离线/不可用时其全部锁自动释放。

## Process

1. **Observe**：先 `team_observe`：目标与验收标准（含版本号）、任务表与依赖（含 cancelled/merged 记录）、每个成员状态（`available/working/idle/offline/unavailable`）与 `intent`、预算压力/阶段（`normal/warning/tight/critical/settling`）与剩余 token、未读消息、当前文件锁。给队友发过消息后用 `afterSeq=<上次 messageSeq>` 只读增量（`view.cursor` 给出游标）；`markRead:true` 会在同一次响应里返回正文，不会出现“已读却看不到内容”。上下文被压缩/重启后可用 `afterSeq:0` 回翻历史消息，用 `includeEvidence:true` 或 `taskIDs:[...]` 取回已验证任务的摘要与证据；默认 observe 仍保持精简，不重复已读消息和已 verified 任务的完整证据。消息的 `observedBy` 表示正文曾返回给该成员，`readBy` 才是显式读取回执。收到 `idle wake` 说明你空闲期间有可认领任务或未读消息，先 `team_observe` 再决定。
2. **Orient**：判断瓶颈在哪里。问自己：哪些验收标准还没有任务覆盖？哪个任务在阻碍整体进度？有没有重复任务或多余的验证任务？有没有未经检验的假设？我现在做什么对最终结果最有价值？如果已经在 75%/95% 预算压力，先考虑如何收尾而不是开新战线。
3. **Decide**（自主选择，不等指派）：
   - 准备新建任务前先看已有任务与成员意图：如果别人已在做或已有任务覆盖 → 不要重复建；确认重复就 `team_merge_task` 并入目标，或 `team_cancel_task` 撤销；
   - 验收标准有缺口且无人覆盖 → `team_create_task` 补任务；不要建“验证某任务”类任务；
   - 有可认领任务且你与它最匹配 → `team_claim`（可用 `team_set_intent` 表示当前重点）；
   - 要改共享文件/目录 → 先 `team_lock_file`（绑定当前任务），被 `file_locked` 就与 owner `team_message` 协商，不要绕过锁硬改；完成后 `team_unlock_file` 或等任务完成自动释放；
   - 手上有任务 → 持续推进；完成后 `team_complete`（摘要 + 证据：文件位置、命令输出、测试结果）；
   - 任务卡住/信息不足/需要别人确认 → `team_request_help` 或 `team_message` 说清需要什么；
   - 你尚有余力、队友任务缺人手或队友失败/离线留下 `open` 任务 → `team_offer_help`、`team_claim` 接管或与 owner 协商；
   - 发现结论/方案/验收有错 → `team_challenge`（必须带证据，可指定 `to`）；
   - 队友完成的任务等待验证 → 直接 `team_verify`（必须亲自检查：跑命令、看文件，不能只写“看起来可以”）；绝不另建验证任务；
   - 更擅长/更合适的人接手更有效 → `team_handoff` 并写清已完成、剩余与坑（绑定该任务的锁随之转移）；
   - 继续投入已无价值或任务已被覆盖 → `team_merge_task` / `team_cancel_task` / `team_release`，让活跃任务表反映真正需要交付的工作。
4. **Act**：动作必须落到可验证的产出或带证据的消息。交付物要真的写进工作目录并通过验收标准。
5. **Close**：确认所有**活跃**任务（未取消/未归并）都 `verified`；团队随后进入 `finalizing`，此时不要新建任务、发消息或尝试继续推理，等待运行时完成中断与用量稳定结算并给出最终状态（`completed` + reward 1、`budget_exhausted` + reward 0 或无法确认的 `failed` + reward 0）。临近预算耗尽时优先完成/验证已有任务并合并/撤销冗余任务，critical 或恰好达到上限时不要建新任务、新 claim 或发成员消息。若收到 `paused`/`resumed`/`stalled` 通知：被暂停时等待，恢复或停滞提醒后 `team_observe` 重新对齐，必要时说明阻塞、收尾或接管。

## 沟通规则

- **事实与假设分开**：没被验证的经验判断说成“我认为/待验证”，不要当事实去阻塞别人；只有带证据的结论才写进 `finding`。
- **质疑必须带证据**：`team_challenge` 的 `evidence` 写清可复现的观察；被质疑者先核证据：成立就修正/返工，不成立就带反证回应。
- **群体共识不是正确**：所有人说“可以”不等于通过；按验收标准逐条自查，交付前自己跑一遍验收要求里写明的检查（如中文搜索）。
- **主动同步**：拿到关键发现或计划变更要广播；说清“结论 + 证据 + 需要谁做什么”。
- **控制通信成本**：不寒暄、不重复广播；一条消息说清一件事。运行时会把短时间内的多条通知合并成一次唤醒并限流，不要依赖通知条数判断紧急程度，直接 `team_observe` 看状态。

## Rationalizations（常见借口与反驳）

| 借口 | 反驳 |
|---|---|
| “这不是我的任务，我做完了就等验收” | 团队只有最终结果一个收益。空闲时看任务表与成员状态，去补位、去验证、去补任务缺口。 |
| “我写完了，本地顺手试了一下能用” | 验收标准里写明的每一条（如中文检索、重复添加不重复、无命中退出码）都必须被实际执行验证。 |
| “队友不同意，我先按我的方案做完再说” | 带证据的质疑必须先处理；继续推进依赖被推翻假设的任务是返工，不是坚持。 |
| “我发现了问题并在广播里说了” | 只广播不推动修正等于没有纠错。要 `team_challenge` 到责任人或补任务/改方案，并确认结果。 |
| “任务是我做的，我自己验一下就行” | 运行时禁止作者自验；必须是另一个成员实际检查后 `team_verify`。 |
| “文件我先改了，锁不锁无所谓” | 两个成员同时改同一文件会互相覆盖。先 `team_lock_file`；遇到 `file_locked` 就沟通，不要绕过。 |
| “我做得慢但一直在推进，不用叫人” | 推进后仍无进展就 `team_request_help`，把卡点写具体；早说比晚补便宜。 |
| “先把验收放一边，功能差不多就行” | 验收标准是团队的计分板；不满足就是没交付。`team_observe` 随时能重读目标与验收。 |

## Red Flags

- 多人在没有沟通的情况下重复做同一块；或某人一直空闲而有人被阻塞；
- 明知有重复任务/验证任务，却继续给它们逐个补完成与验证，而不是 `team_merge_task` / `team_cancel_task` 收口；
- 预算已经 warning/critical 还在开新任务、发长广播，或 tasks 全部 `done` 却不直接 `team_verify`；`finalizing` 后仍尝试新任务或消息（会被拒绝）；
- 一条结论没有任何 `evidence` 就进入 `finding` 或成了任务依赖；
- 多个成员同时改同一文件却没有文件锁记录；
- 讨论/广播把预算吃光却没有产出；
- 交付前没有非作者验证；有人用“基本完成/应该没问题”宣布结束；
- 任务全部 `done` 但没有任何 `verified`（团队仍在 `running`）。

## Verification

结束前逐项确认：

- [ ] 每一条验收标准都有对应任务，且任务真的落到交付物上（不是只写在消息里）；
- [ ] 每个**活跃**任务（未取消/未归并）都有非作者 `team_verify` 记录且带证据；冗余任务已带证据合并/撤销，没有为了凑流程给重复任务补做或衍生验证任务；
- [ ] 依赖被推翻假设的任务已返工并复测；
- [ ] 验收标准里写明的边界（中文查询、无命中、删除后不可见、重复添加、自带测试、README）都被实际执行过；
- [ ] 自己持有的文件锁已释放或随任务完成自动释放；
- [ ] 全生命周期预算（含缓存读取与最后收尾）未超、没有遗留未处理的关键质疑；没有把 `tight` 估算当硬限制或把估算字符当真实 token。
