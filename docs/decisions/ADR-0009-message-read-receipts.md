# ADR-0009：消息已读/未读与读取回执

- 状态：`Accepted`（2026-12-29）
- 相关：ADR-0007（闭环修复）、`docs/ARCHITECTURE.md` §3/§4（通信与协作指标）、EVIDENCE J21

## 背景

`docs/ARCHITECTURE.md` 的通信要求：接收方能看见未读消息并选择读取；运行时记录发送、投递、读取和交接，
用于诊断未响应与重复劳动。此前 `TeamMessage` 只有 `deliveries`（是否成功投递到收件人 Session），
`team_observe` 只返回最近消息，无法区分「已投递」与「成员已读」；协作指标也只有消息数/投递失败/交接，
没有读取事实。

## 决定

1. **读取回执是可选的持久字段**：`TeamMessage.reads?: Array<{ memberID, at }>`。旧状态没有该字段，
   视为所有收件人未读（不做猜测性迁移）；同一消息同一成员最多一条回执。
2. **读取是显式选择，不新增工具**：`team_observe` 新增 `markRead?: boolean`（默认 `false`），
   RPC `harmes.team/observe` 同参；工具数保持 14 个。`markRead: true` 只对「`to` 包含调用者且尚无其回执」的消息
   写回执并返回本次记录结果；不扣消息预算、不改任务/预算状态。
3. **冻结终态严格只读**：`cancelled` / `budget_exhausted` 团队调用 `markRead` 不写回执、不追加事件
   （返回 `read: {count: 0, messageIDs: []}`）；`completed` / `paused` / `running` 正常记录。
4. **视图与事件**：
   - `TeamView` 新增 `unread: {count, messageIDs}`（调用者的未读）、`read?: {count, messageIDs}`（仅 `markRead: true` 时返回本次回执）、
     `members[].unread`（诊断谁还没读）、`recentMessages[].readBy`（发送方看到谁已读）。
   - 每条新回执发一条 `message.read` 事件：`{ memberID, messageID, data: { via: "observe", seq, from } }`。
   - `renderView` 输出 `Unread for you: …`、`Marked read: …`、成员行 `unread=N`、消息行 `readBy=[…]`；简报说明 `markRead:true` 的用法。
5. **协作指标记录读取事实**：`tools/small-tasks` 的 `evidence.collaboration` 增加 `readReceipts`、`readsByMember`、
   `messagesFullyRead`、`unreadMessages`，`SUMMARY.md` 增加「消息已读」一行；仍不合成不透明单分。
6. **真实宿主无模型预检**增加未读/已读检查：普通 `team_observe` 报未读但不落回执；`markRead:true` 落一条回执与一条 `message.read` 事件；
   重复读取幂等且不扣消息预算。

## 后果

- 插件测试 30 → **31**（新增用例覆盖：直接消息/广播未读计数、普通 observe 不落回执、`markRead` 记录与重复幂等、
  按成员计数、`readBy`、handoff 消息、RPC `markRead`、旧消息视为未读、cancelled 冻结只读）。
- 真实宿主预检 verify 29 → **35** 项（新增 5 项已读检查 + 完成态 `message.read` 事件检查），persist 仍 5 项。
- 小型任务 dry-run 的脚本成员在收到 finding/线索后调用 `team_observe { markRead: true }`：
  独立探索 3 条 finding 各 2 个收件人 → 6 条回执、3/3 全部已读；私有汇总 B 读取 2 条线索 → 2 条回执、2/2 全部已读。
- **限制**：
  - 回执只证明成员显式调用了 `markRead: true`，**不证明模型理解了消息或据此行动**；「读取是否影响后续行动」需在轨迹里对照
    `message.read` 时间与后续消息/任务事件。
  - 任务创建通知（notice）、简报（brief）不进入 `state.messages`、不计消息预算，因此不追踪已读；只追踪
    `team_message` / `team_broadcast` / `team_propose` / `team_challenge` / `team_request_help` / `team_offer_help` / `team_handoff` 等计入消息预算的消息。
  - 未读是「尚无回执」，不区分已送达但未读与投递失败；投递失败仍看 `deliveries[].ok` 与 `message.delivery_failed` 事件。
  - 真实模型下模型是否主动读取仍未验证（run-3 需预算授权）。
