# ADR-0007：团队闭环的最小修复（任务通知 / 成员寻址 / 离线事件 / view JSON 安全）

- 状态：Accepted / Implemented / Unit Tested / Real-host stub-verified（无真实模型；2026-12-29）
- 相关：`docs/EVIDENCE.md` J9/J12/J13、`plugin/src/core/runtime.ts`、`plugin/src/core/tools.ts`、`plugin/test/plugin.test.ts`

## 背景（来自 run-2 只读复核，J9）

run-2 交付物通过独立验收 6/6，但团队从未 `completed`（`reward=0`）。复核发现闭环问题**独立于预算口径**：

1. **任务创建不通知成员**：`team_create_task` 只写状态与事件，不向其他成员投递任何消息；B/C 在 +4.2/+5.5s 各 `observe` 一次
   （当时任务表为空），之后两人再未 `observe`，`t1/t2/t3` 从未被 claim。
2. **成员寻址只接受 id**：`team_message` 的 `to` 只按 `member.id` 精确匹配；A 三次用姓名（如 "Bo"）发送失败，失败调用不进入 `state.events`。
3. **中断/熔断缺少离线事件**：`interruptAll` 把成员置 `offline` 但不发事件；`exhaust` 先改状态，后续 `session.execution.interrupted`
   被 `noteSessionEvent`（仅 running 处理）忽略，因此 `state.events` 只有 `member.busy`，没有 `member.offline` / `member.idle`。
4. **领取任务后缺少完成提醒**：A claim 了 `t4` 并已跑完验收，但未调用 `team_complete`；工具/视图没有在持有任务时提示完成-验证回路。
5. **view 含显式 `undefined` 属性**：真实宿主 `POST /api/rpc/harmes.team/observe` 报 `500 Expected JSON value at ["output"]`
   （`TeamView` 的 `reason/reward/you/currentTask/owner/summary/...` 为 `undefined` 键）；假宿主不经过真实 JSON 编码，测试未覆盖。

## 决定（最小改动，不改任务/验收/奖励契约）

1. **任务创建通知**：`addTask` 在 `task.created` 后向除创建者外的非 offline 成员投递 `kind:"notice"`（`metadata.harmes.taskID`，
   `delivery:"queue"`），文案包含任务 id/标题/依赖与 `team_claim` 指引。通知**不计入消息预算**（与完成/目标变更通知一致），
   投递失败记 `notice.delivery_failed`。
2. **成员寻址**：新增 `resolveMemberRef`：先按 `id` 精确匹配，再按姓名（trim + 大小写不敏感）匹配；重名返回 `ambiguous_member`
   并列出候选 id；未知返回 `member_not_found` 并列出全部 `id (name)`。用于 `team_message`/`broadcast`/`handoff`/`userTell` 的收件人解析，
   存储与投递仍使用规范成员 id；发给自己的检查在解析后按规范 id 判断。
3. **离线事件**：`interruptAll` 对每个被中断成员发 `member.offline`（`data.reason` = `budget_exhausted` / `cancelled`）。
4. **闭环提示**：`team_claim` 返回文案与 `team_observe` 视图（当调用者持有 claimed 任务时）提示先 `team_complete` 再让其他成员 `team_verify`。
   这只是提示，不改变任何状态或奖励规则。
5. **view JSON 安全**：`view()` 用条件展开省略可选字段，不输出值为 `undefined` 的键；单测断言整个 view 递归无 `undefined` 且 JSON 往返无损。

## 测试与验证

- `plugin/test/plugin.test.ts` 新增：按姓名/大小写不敏感寻址、重名 `ambiguous_member`、未知成员错误列出有效 id；任务创建通知
  （仅其他成员、`messagesSpent` 不变）；持有任务时的视图提示；view 无 `undefined` 属性。
- `plugin/test/budget.test.ts` 新增：重复/乱序 `session.usage.updated` 幂等且不伪造 `usage.rollback`；多成员并发事件账本一致；
  熔断后账本冻结、只中断一次、`member.offline` 三条、迟到事件与 `observe` 不改状态。
- 真实宿主无模型验证（J12）：隔离配置 + 本地 stub provider 下 `observe` RPC 修复后返回 200；熔断后 `member.offline` 两条、迟到事件 2.5s 内零变化。

## 仍未解决（不在这轮最小修复内）

- 验收器 `accept.ts` 的 `no_hardcoded_data` 断言 `names.every(name => name.includes(nonce))` 是恒真（文件名本身就含 nonce），
  无法区分「正文命中」与「文件名命中」；修它属于验收器标准变更，需单独授权/ADR。
- `.kb/store.json` 被验收器默认存储污染并进入 manifest（验收器未设置隔离数据目录）。
- `session.execution.*` 与失败工具调用不进入 `state.events`；仍只能从宿主事件流/SQLite 复核。
- 提示类修复（claim 提醒、任务通知）是否真能改变模型行为，需要一次真实模型运行才能验证；本地与 stub 验证只能证明机制已生效。
