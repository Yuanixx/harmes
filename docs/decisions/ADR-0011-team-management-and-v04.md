# ADR-0011：v0.4 团队管理入口、权限、结果回传、文件锁与唤醒治理

- 状态：已采纳（2026-12-29）
- 关联：ADR-0006（预算账本）、ADR-0007（闭环修复）、ADR-0009（已读回执）、ADR-0010（成员生命周期）
- 范围：插件运行时（`plugin/src/`）、工具面（14 → 23 个 `team_*` 工具）、Skills（`skills/`）、真实宿主无模型预检

## 背景

1. v0.3 的 14 个 `team_*` 工具全部是**成员工具**；普通会话没有建队入口，只能靠手写 HTTP RPC 脚本或逐个管理 Session，用户说「使用 Harmes，帮我开发一个 X」时无法直接启动。
2. 普通会话建队后需要知道团队属于谁、谁能暂停/取消/看结果；成员或任意会话不能无限建队、扩预算或管理别人的团队。
3. 团队结束（`completed` / `cancelled` / `budget_exhausted`）后，发起会话必须自动拿到最终结果、成本与协作记录，而不是靠外部轮询。
4. 成员收到每条通知都会触发一次 synthetic 投递（真实宿主会唤醒会话）；短时间内的多条通知（批量建任务、连续目标更新、恢复通知）会造成重复唤醒与无效 token 消耗。
5. 多个成员在同一工作目录内改同一文件会互相覆盖，运行时需要最小的协作文件锁。
6. 已有 `team-collaboration` Skill 放在仓库 `.opencode/skills/`，但从未在真实宿主上验证发现路径；普通会话也缺少「何时建队、如何管理」的 Skill。

## 决定

### 1. 七个管理工具 + 两个文件锁工具（共 23 个）

新增管理工具（namespace `team`）：`team_create`、`team_list`、`team_status`、`team_pause`、`team_resume`、`team_cancel`、`team_result`；新增成员文件锁工具：`team_lock_file`、`team_unlock_file`。成员工具仍是原 14 个，语义不变。

### 2. 发起会话即管理者（`TeamState.manager`）

- `team_create` 在 `TeamState.manager` 记录 `{sessionID, agent?, model?, createdAt, resultDeliveredAt?, resultDeliveryError?}`。
- 管理工具只在 `state.manager.sessionID === 调用会话` 时可用，否则 `not_team_manager`；`team_list` 只返回调用会话创建的团队。
- 任何已经是某团队成员会话的 session 调用 `team_create` 返回 `member_cannot_create_team`（防递归建队）。
- 同一 manager 会话同时最多 `maxActiveTeams`（默认 1）个 `running`/`paused` 团队，超出返回 `team_limit`；终态团队不占名额。
- 成员继承发起会话的 `agent`/`model`（经 `ctx.session.get({sessionID})` 读取 `Session.Info.agent`，宿主按 agent 配置解析模型；`model` 字段存在时一并继承）；`team_create` 可用 `agent`/`model` 显式覆盖。
- 默认 3 名成员（`A/B/C`，可传 `members` 1–8 与 `memberNames`），默认预算 200,000 observed tokens / 200 条消息；`maxTokenBudgetPerTeam`（默认 1,000,000）、`maxMaxMessagesPerTeam`（默认 1000）为硬上限，超出返回 `budget_limit`，不能通过入参绕过。
- RPC `create` 保持原有管理面（无 manager、可显式指定成员与模型），用于基准与运维脚本；旧状态无 `manager` 时管理工具拒绝（`not_team_manager`）。

### 3. 独立权限

七个管理工具都声明 `permission: "harmes_team_manage"`，执行前经 `ctx.permission.assert({action, resources:[toolName], save:["*"]})`；拒绝返回 `permission_denied`。成员工具权限（`harmes_team_handoff`）不变。

### 4. 终态结果自动回传

- `maybeComplete` / `cancel` / `exhaust` 在状态与事件落定后调用 `deliverResult`：向 manager 会话投递 `synthetic`（`delivery:"steer"`），`metadata.harmes = {teamID, kind:"result", status, reward?}`，正文为 `formatTeamResult`（状态、目标、任务摘要/证据/验证、成员 token、预算、协作统计）。
- 每个团队只投递一次：成功写 `manager.resultDeliveredAt` 并记 `team.result_delivered`；失败写 `manager.resultDeliveryError` 并记 `team.result_delivery_failed`，不丢团队状态，`team_status`/`team_result` 可查。
- `team_result` 返回结构化记录：目标、manager、成员与 token、全部任务（摘要/证据/验证者）、预算、协作统计（消息数、performative 分布、handoff、已读回执、文件锁数）、最近消息与最近事件。

### 5. 通知合并、去重、限流与空闲唤醒

- 运行时新增 `RuntimeOptions`：`noticeCoalesceMs`（默认 30ms）、`noticeMinIntervalMs`（默认 500ms）、`maxNoticeDeliveriesPerMinute`（默认 20）。假宿主测试默认关闭计时策略（0/0/0）以保持确定性；真实宿主使用默认值，可由插件配置覆盖。
- 通知按 `teamID:memberID` 排队：同一窗口内的多条通知合并为一条 synthetic（`metadata.harmes.count` / `taskIDs`，单任务保留 `taskID`），相同 `dedupeKey` 替换待发项，相同正文去重（`notice.deduplicated`）；触发间隔/分钟上限时记录 `notice.rate_limited`；合并投递记录 `notice.coalesced`。
- 成员处于 `working` 时通知以 `resume:false` 入队，不打断当前执行。
- 事件驱动唤醒：`session.execution.succeeded/failed/interrupted` 且无在手任务时成员回到 `available`，若存在可认领的开放任务或未读消息，发送一次 `member.idle_wake` 通知（带 `signature` 存入 `member.lastIdleWake`）；相同待办集合不会重复唤醒，防止唤醒循环。

### 6. 协作文件锁

- `TeamState.fileLocks?: FileLock[]`，路径规范化为 `/` 分隔、去 `./`、合并 `//`、忽略大小写比较。
- `team_lock_file`：同路径已被其他活跃成员持有时 `file_locked`（含 owner/task）；自己已持有则刷新 `task`/`note`；事件 `file.locked`。
- `team_unlock_file`：带 `path` 释放单个（非 owner `not_lock_owner`），不带释放自己的全部锁；事件 `file.unlocked`。
- 自动释放/转移：任务 `complete`/`release` 释放绑定该任务的锁；`handoff` 把绑定该任务的锁转给接手者（`file.lock_transferred`）；成员 `offline` 释放其全部锁；团队终态清理剩余锁（`file.locks_cleared`）。
- 锁是**协作式**的：运行时不拦截文件写入，只在工具层拒绝冲突锁定并在 `team_observe` / `team_status` 展示锁列表；真正的写入隔离（worktree）仍属后续阶段。

### 7. Skills 的发现与加载

- 真实 OpenCode v2.7.0 的 `GET /api/skill` 返回 `{location, data:[{id,name,description,path,content}]}`。实测发现路径：
  - 全局：`<configDir>/skills/<name>/SKILL.md`（默认 `~/.config/opencode/skills/`）；
  - 项目：`<workdir>/.opencode/skills/<name>/SKILL.md` 与 `<workdir>/.claude/skills/<name>/SKILL.md`；
  - `<configDir>/.opencode/skills/` 不被扫描。
- 规范源文件放仓库 `skills/harmes/SKILL.md` 与 `skills/team-collaboration/SKILL.md`；`tools/skills/sync.mjs` 同步到仓库 `.opencode/skills/`（CI 用 `--check` 校验一致）与全局 `~/.config/opencode/skills/`（`--global`）。
- `harmes` Skill 面向管理器会话：写可验收目标、`team_create`、少轮询、独立验收交付物、分开报告交付物验收与团队闭环；`team-collaboration` 更新到 v0.4（新增文件锁、idle wake、管理工具边界）。
- 真实宿主预检在隔离配置里分别放入全局与项目 Skill，验证两者都出现在 `/api/skill`；本机用户配置目录也已同步安装（非仓库文件）。
- 仍未实现：`skill.loaded` 行为事件（OpenCode 不向插件暴露「模型加载了哪个 Skill」）。

## 后果

- 插件测试 **41/41**（`plugin.test.ts` 26 + `budget.test.ts` 15；新增管理流程、权限拒绝、结果回传/失败/预算耗尽、文件锁、通知合并/限流/去重、空闲唤醒 8 例）；`team_*` 工具 14 → 23。
- 真实宿主无模型预检 `verify` **63/63** + `persist` **7/7**：新增 Skill 发现（2 项）、普通会话 `team_create` 全链路（manager 记录/模型继承/3 成员/简报/list/status/team_limit/budget_limit/成员不可建队与不可管理/pause/resume/文件锁冲突/任务闭环/结果回传/team_result/第二团队取消回传）、23 工具暴露、重启后 manager 与结果投递持久化。
- 未变：预算账本（ADR-0006）与熔断语义、消息已读回执（ADR-0009）、成员生命周期事件（ADR-0010）、RPC 9 方法。
- 限制：文件锁不拦截真实写入；管理工具仍注册给所有会话，由运行时按 manager 身份拒绝；通知限流状态在内存中，宿主重启后重置；真实模型自主建队与完成闭环仍待用户授权后的 run-3 验证。
