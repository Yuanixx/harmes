# ADR-0010：成员生命周期事件与状态一致性

- 状态：`Accepted`（2026-12-29）
- 相关：ADR-0007（闭环修复）、`docs/ARCHITECTURE.md` §3（团队运行时）、EVIDENCE J24

## 背景

用户提出的近期目标是「让团队状态和真实工作保持一致」，其中第 3 项是「完善成员空闲、离线、中断和恢复事件」。
核查 `plugin/src/core/runtime.ts` 后发现成员状态（`TeamMember.status`）与事件日志并不一致：

1. `claim` / `release` / `handoff` / `complete` 直接改 `status`，不发 `member.busy` / `member.idle` 事件；
   只有宿主 `session.execution.*` 事件才会发 `member.busy` / `member.idle`。于是成员可以在 `team_observe` 里显示
   `working` 却没有任何 `member.busy` 事件，或 `available` 却没有任何 `member.idle` 事件。
2. `pause` 中断了每个成员的会话却不发成员级事件（只有 `team.paused`）；`resume` 唤醒全队却没有成员恢复事件。
3. 暂停期间宿主 `session.deleted` 被 `noteSessionEvent`（仅处理 `running`）忽略：成员仍显示 `available`，
   `resume` 还会向已删除的会话投递恢复通知。
4. `maybeComplete` 把**所有**成员（包括已 `offline` 的成员）设为 `idle`，给已删除的会话伪造了状态。
5. 离线成员仍可通过 RPC 认领/完成任务或接收 `handoff`，让任务落在无法行动的成员手里。
6. `createTeam` 接受初始 `tasks`，但既不记录 `task.created` 事件，也不像 `addTask` 那样通知其他成员；
   初始任务混合显式 id 与自动 id 时还会生成重复 id（`t1` 冲突）。

## 决定

1. **单一状态迁移出口**：新增 `setMemberStatus(state, memberID, next, ev, data)`，只在状态真正变化时发事件，
   事件 `data` 统一带 `sessionID`、`status` 与 `reason`：
   - `working` → `member.busy`
   - `available` / `idle` → `member.idle`
   - `offline` → `member.offline`
2. **任务操作与宿主事件走同一出口**：
   - `claim` → `working`（`reason: task_claimed`）
   - `release` → `available`（`reason: task_released`）
   - `handoff` → 交出者 `available`（`handoff_out`）、接收者 `working`（`handoff_in`）
   - `complete` → `available`（`reason: task_completed`）
   - `team.completed` 时非离线成员 → `idle`（`reason: team_completed`），**离线成员保持 `offline`**
   - 宿主 `session.execution.started` → `working`（`execution_started`）；`succeeded/failed/interrupted` 且无在手任务 → `available`（`execution_finished`，保留 `outcome` 字段）
3. **暂停/恢复的成员事件**：`pause` 对每个非离线成员调用宿主 `interrupt`，成功则发 `member.interrupted`
   （`data.why: "paused"`），失败仍发 `member.interrupt_failed`；**暂停不改成员状态**（持有的任务仍可见）。
   `resume` 在 `team.resumed` 之后对每个非离线成员发 `member.resumed`（`data.sessionID`）。
4. **暂停期间仍跟踪会话删除**：`noteSessionEvent` 对 `running` 与 `paused` 团队处理 `session.deleted` → `member.offline`；
   终态（`completed` / `cancelled` / `budget_exhausted`）仍完全冻结，不追加任何事件。暂停期间其他宿主事件仍忽略。
5. **离线成员不能行动或接活**：新增 `requireActiveMember`（`member_offline` 错误），用于
   `addTask` / `claim` / `release` / `handoff` / `complete` / `verify` / `send`；`handoff` 接收者为离线成员同样拒绝；
   读取（`observe` / `get`）仍允许。
6. **初始任务的可见性与事件**：`createTeam` 为初始任务补发 `task.created`（在 `team.created` 之后）；
   `bootstrap` 在全部简报投递后，按创建顺序为初始任务发送与 `addTask` 相同的通知（跳过创建者、不计消息预算）；
   自动 id 跳过已占用的 `t<N>`。

## 后果

- 插件测试 31 → **33**：新增「成员生命周期」用例（claim/release/handoff/complete 的 `member.busy`/`member.idle` 原因与状态对齐；
  离线成员不能 claim/send/接收 handoff；完成时离线成员保持 offline、活跃成员 `idle` 且 `member.idle(team_completed)` 在 `team.completed` 之后）
  与「初始任务」用例（`task.created` 事件、简报→t1→t2 通知顺序、不通知创建者、不计消息预算）；`pause/resume` 用例补充
  `member.interrupted`/`member.resumed` 与暂停期间 `session.deleted` 的断言。
- 真实宿主无模型预检 verify 35 → **42** 项：闭环新增「每个成员都有 `member.busy`/`member.idle`」「完成者 `member.idle(task_completed)`」
  「完成后活跃成员 `idle` 且发 `member.idle(team_completed)`」；生命周期团队以初始任务创建，新增「初始任务 `task.created`」
  「初始任务通知只发给其他成员」「pause 发 `member.interrupted(why=paused)` 且成员不置 offline」「resume 发 `member.resumed`」；
  persist 仍 5 项。
- 事件日志变大（每次状态迁移多一条事件），但只在真实变化时发，不产生重复事件；既有「耗尽后/取消后事件数不变」断言不受影响。
- **限制**：
  - `member.interrupted` 只表示运行时成功调用了宿主 `interrupt`，不证明宿主会话已停止执行；暂停期间不更新成员状态，
    因此 `team_observe` 看到的成员状态需结合团队 `status: paused` 解读。
  - `member.resumed` 对每个非离线成员发出（即使某次 `interrupt` 曾失败），语义是「团队恢复且该成员重新收到通知」。
  - 真实模型是否在暂停/恢复/完成时按这些事件调整行为仍未验证（run-3 需预算授权）。
