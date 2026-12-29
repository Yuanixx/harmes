# Harmes 当前功能状态表

> 更新：2026-12-30 凌晨（第十三轮：**v0.4.1 用量拆分、终态投递幂等、任务重叠启发式与只读团队面板（ADR-0012）**——针对真实免费模型试跑 `team_xl0ubjf9` 暴露的三个问题：① **终态重复投递**：状态层 `manager.resultDeliveredAt` + 提交后投递 `deliverResultAfterCommit`、持久层 KV `delivery/<teamID>` claim 槽（双次 settle + 租约）、宿主层确定性 synthetic id（真实宿主校验 `msg_` 前缀，初版被 `SchemaError` 拒绝，已改为 `msg_` + 字母数字形式并由真实宿主无模型预检复验）；② **用量拆分**：`TokenBreakdown{input,output,reasoning,cacheRead,cacheWrite}` 账本，总处理量 / 生成量（output+reasoning）/ 缓存读取量（含占比）/ 金额（无来源不显示估算）分开展示，`formatTeamResult` 增 `Usage split` 行；③ **共享世界状态**：快照 `overlaps[]` 疑似重叠只作启发式提醒（不自动取消/合并/重分配），消息送达与已读回执分开显示。**只读团队面板**：RPC `harmes.team` 新增 `panelScope`/`panelSnapshot`/`panelEvents`（服务端严格按 `manager.sessionID`/成员会话限定，无权 `panel_forbidden`，只返回界面字段）；GUI 插件 `plugin/gui/`（`id="harmes"`、`contract="1.23"`、仅 `server-rpc`，`exports["./gui-experimental"]`，命令「Harmes: 打开团队面板」/`/harmes`，面板 `team-panel` 420 宽，打开不启动模型）；视图模型/控制器/12 夹具/9 演示场景与 `tools/panel-demo/` 离线交互原型（演示数据标注；用户反馈 UI 质量差，UI 优化暂停，仅作逻辑与交互验证）。**本地回归**：插件测试 **95/95**（新增 `v041` 6、`panel` 19、`gui-controller` 12、`gui-render` 17）、first-task 6/6、small-tasks 4/4、Python 26/26、dryrun OK、skills `--check` OK、真实宿主无模型预检 **verify 63/63 + persist 7/7**（修复 synthetic id 后复跑）、离线原型 CDP 检查 **19/19**；已推送 `main`（commit `fce32d3`），CI run **`52566146303`** 两 job success（`repo` 含 panel-demo bundle 校验、`host-compile`）。**真实宿主核验**：Desktop v2.7.0 隔离启动 `--plugin-dir plugin/gui --scene plugin-inspector` 插件列表加载 `Harmes 0.4.1-dev`（contract 1.23）；**面板本体尚未在宿主中实际打开截图**（无头场景无入口）；运行时尚未持久化独立验收记录（EVIDENCE K1–K11）。第十二轮：**v0.4 团队管理入口与协作治理（ADR-0011）**——新增 7 个管理工具 `team_create/team_list/team_status/team_pause/team_resume/team_cancel/team_result`（权限动作 `harmes_team_manage`）与 2 个文件锁工具 `team_lock_file/team_unlock_file`，`team_*` 工具 **14 → 23**；`TeamState.manager` 记录发起会话，普通会话可直接 `team_create` 建队（默认 3 成员、继承发起会话 agent/model、默认 200,000 tokens / 200 消息；上限 1,000,000 / 1000 / 每会话 1 个 active 团队），成员不可递归建队、非 manager 不可管理；终态（`completed`/`cancelled`/`budget_exhausted`）自动向 manager 会话投递一次 `kind:"result"` 最终结果，`team_result` 返回任务/证据/预算/协作记录；通知合并（30ms 窗口）、去重、限流（500ms / 20 每分钟）与空闲成员事件驱动唤醒（`member.idle_wake`，签名防循环）；协作文件锁（冲突 `file_locked`、任务完成/释放自动解锁、handoff 转移、离线/终态释放）；`skills/harmes/SKILL.md` 与 `skills/team-collaboration/SKILL.md` + `tools/skills/sync.mjs`（仓库 `.opencode/skills/` 与全局 `~/.config/opencode/skills/` 已同步），真实宿主 `GET /api/skill` 验证全局/项目两种发现路径。**本地回归**：插件测试 **41 pass**（plugin 26 + budget 15）、first-task 6/6、small-tasks 4/4、Python 26/26、两次 dryrun OK；真实宿主无模型预检 verify **63/63** + persist **7/7**（EVIDENCE J25）；已推送 `main`（commit `76e1fad` 功能、`0b04e00` 文档），CI run `52554707251` 两 job success（含 `node tools/skills/sync.mjs --check`）。第十一轮：**成员生命周期事件与状态一致性（ADR-0010）**——`setMemberStatus` 单一状态迁移出口（仅在状态真正变化时发 `member.busy`/`member.idle`/`member.offline`，带 `status`/`reason`）；`claim`/`release`/`handoff`/`complete`/`team.completed` 与宿主 `session.execution.*` 统一走该出口，完成后离线成员保持 `offline`；`pause` 发 `member.interrupted(why=paused)`、`resume` 发 `member.resumed`，暂停期间 `session.deleted` 仍置 `offline`；离线成员不能 `addTask/claim/release/handoff/complete/verify/send` 或接收 `handoff`（`member_offline`）；初始任务补发 `task.created` 与通知（简报后按序、跳过创建者、不计消息预算），修复初始任务重复 id；插件测试 **33 pass**，真实宿主无模型预检 verify **42/42** + persist **5/5**（EVIDENCE J24）；已推送 `main`（commit `cbb87d5`），CI run `52545442567` 两 job success。第十轮：**分支收尾**——PR #1 以 merge commit `090e9d3` 合入 `main`（经用户授权），`fix/budget-closure` 已删除，仓库仅剩 `main`；合并后 `main` CI run `52536149058` 两 job success；**后续直接在 `main` 上工作，不再建分支**（EVIDENCE J23）。第九轮：**消息已读/未读与读取回执（ADR-0009）**——`TeamMessage.reads`、`team_observe { markRead?: boolean }`（默认 false；RPC 同参；仍 14 工具）、`TeamView.unread` / `members[].unread` / `recentMessages[].readBy`、`message.read` 事件；冻结终态（cancelled / budget_exhausted）严格只读不落回执；小型任务协作指标新增 `readReceipts` / `readsByMember` / `messagesFullyRead` / `unreadMessages`；插件测试 **31 pass**，small-tasks 4/4，真实宿主无模型预检 verify **35/35** + persist **5/5**（新增未读/已读检查），证据 `out/first-task/C/preflight-stub-closure/`（EVIDENCE J21）；已推送 PR #1，CI run `52535611847` 两 job success。第八轮：**真实宿主无模型预检全绿**——`tools/preflight-stub/run.mjs` 用真实 `opencode v2.7.0 serve` + 本地 stub（无真实模型/外部 API）验证：插件 `harmes.team` active、14/14 `team_*` 工具暴露给模型、闭环（建任务/任务创建通知/认领/按姓名发消息/完成/非作者验证/`completed`+`reward=1`/完成后拒绝且状态不变）、生命周期（`pause` 拒绝变更、`resume`、`cancel`→`cancelled`+`reward=0`+`team.cancelled`+`member.offline`×2）、以及**同一数据目录重启宿主后状态与 synthetic 投递原样恢复**；`verify` 29/29 + `persist` 5/5，证据 `out/first-task/C/preflight-stub-closure/`（EVIDENCE J19）；已推送 PR #1，CI run `52528040229` 两 job success。第七轮（CI 首次验证预算账本 + 闭环修复——PR #1（`fix/budget-closure`，commit `8c17717` / `94d8a2d`）的 run `52524993274` 与 `52526419987` 中 `repo` 与 `host-compile` 均全绿，真实 `@opencode/plugin` 类型 `tsc --noEmit` 通过；验收器改为临时副本运行 + nonce 只写正文（ADR-0008），修复 `.kb/store.json` 污染与恒真断言；新增 P2 小型协作任务 `tools/small-tasks/`（独立探索 / 私有信息汇总）与无模型 dry-run，结果/协作指标分表；插件 30、first-task 6、small-tasks 4、Python 26；**未调用模型，run-3 暂缓，PR 未合并，main 未改动**。第六轮（文档）：冻结架构边界 `docs/ARCHITECTURE.md`（团队运行时 / 协作工具 / Skills 与策略 / 评估与数据四层），更新 `docs/ROADMAP.md`；明确区分系统协作能力与模型协作能力、结果指标与协作指标、Skill≠RL。第五轮（无模型）：两项预算指标分开——Token 安全上限（含 cache.read、按成员增量）与费用上限（aihub `cost` 恒为 0，不启用、不折算）；真实宿主 + 本地 stub provider 无模型验证 `session.usage.updated` 送达/熔断/冻结/中断并修复 `observe` RPC 的 undefined 编码 500；闭环最小修复（任务创建通知、姓名寻址、`member.offline`、完成提示、view JSON 安全）；插件测试 30 pass。第四轮：Token Usage 语义核实 + 团队预算增量账本 + 12 个预算边界测试 + run-2 轨迹只读复核。第三轮：真实 OpenCode v2.7.0 运行时加载 + 真实 DeepSeek 首任务两轮 + 运行时缺陷修复 + 单 Agent 原版回归；第二轮：建库 `Yuanixx/harmes` + CI 两个任务全绿：真实 `@opencode/plugin` 类型下 tsc 通过 + 负向控制；首轮：API 再核实 + 插件修正 + 暂停/恢复/审计 + 首任务验收/证据/演练）
> 基线 `anomalyco/opencode` v2.7.0 @ `0bca64a`
> 状态定义（按任务书 §25）：`Planned` 已规划 · `Designed` 已完成设计 · `Simulated` 仅模拟验证 ·
> `Implemented` 已有正式代码 · `Unit Tested` 已过（本地）单测 · `Integrated` 已完成系统集成 ·
> `Live Verified` 已通过真实模型与真实任务 · `CI Passed` 已过云端 CI · `Blocked` 明确阻塞。
> **禁止把 `Simulated` 当 `Live Verified`；没有实际执行的格子填“未执行”。**

## 一、一句话结论

v0.2 的 Python 模拟器（26 测试、2 场景 × 4 模式 benchmark）保持不动；v0.4-dev 交付了 **OpenCode 插件形态的
Harmes 团队运行时**（TypeScript，零依赖，23 个 `team_*` 工具 + 12 个 RPC 方法（含 3 个只读面板方法）+ KV 持久化 + SSE 事件 + 只读 GUI 面板实验版；普通会话可直接 `team_create` 建队、管理并在终态收到最终结果），
并按 v2.7.0 源码再核实 Promise Plugin API、修正了 4 处会让真实宿主失效的入参与字段假设；
**首任务工具链**（独立验收器 6 项 + 证据记录器 + 假宿主全链路演练 + RUNBOOK）已就绪。
**已在 GitHub Actions 中对 pinned v2.7.0 的真实 `@opencode/plugin` 类型通过 `tsc --noEmit`（含负向控制），
插件单测/首任务单测/dryrun/上游基线测试也在 CI 跑绿；并已在真实 OpenCode v2.7.0 `serve` 中把本地插件加载为 `active`，
真实调 `aihub/deepseek-v4.1-flash` 跑了两轮模式 C 首任务：两轮均 `budget_exhausted`（`reward=0`，`tokensObserved` 211202 / 1247324），
第二轮产出交付物且独立验收 6/6 ACCEPTED；同一宿主上的普通单 Agent 会话仍正常。团队状态**尚未到达 `completed`**，A/B 对照未跑，未 Fork 上游。**

> 第四轮（本轮）关键发现与修复：核实 `Session.Info.tokens` 是**会话生命周期累计值**（v2.7.0 `SessionProjector.applyUsage`
> 逐 `session.step.ended` 累加；五字段互不重叠；revert 不回退；重启持久化）。旧实现 `max(tokensObserved, Σ 累计值)`
> **并未重复计数**——真实根因是预算按含 `cache.read`（run-2 占 90.5%）的累计 token 计量、`tokenBudget` 同时约束
> 消息估算与真实 token、且只在 `team_observe` 时结算。已改为 per-member 增量账本（baseline / lastObserved / tokensObserved，
> 回退、部分失败、旧状态兼容、并发与熔断快照），`tokensSpent` 更名 `messageUnits`（仅审计，不再与 `tokenBudget` 比较），
> 并订阅 `session.usage.updated` 即时结算（ADR-0006、EVIDENCE J1–J10）。插件测试 12 → **24 pass**，首任务 5 pass，Python 26 pass。

> 第五轮（无模型）关键发现与修复：① **费用不可用**：run-1/run-2 全部会话 `session_v2.cost = 0.0`，aihub 无价格表，`usage.record()` 无法区分免费与未计价 → 不启用货币上限，只定义 Token 安全上限（含 cache.read、成员增量之和），证据包写入 `tokenSemantics`/`costControl.enforced=false`（EVIDENCE J11、ADR-0006 决定 6）。② **真实宿主无模型验证**（隔离配置 + 本地 stub provider，无真实模型/外部 API）：`session.usage.updated` 无需 `observe` 即结算（A 130 + B 130 = 260，`source:"host-event"`），熔断触发一次、`member.offline`×2、2.5s 迟到事件零变化；并发现并修复真实宿主 `observe` RPC `500 Expected JSON value at ["output"]`（view 显式 undefined 属性），改为条件展开（EVIDENCE J12、ADR-0007）。③ **闭环最小修复**：任务创建通知其他成员（不计消息预算）、成员寻址支持 id/姓名、中断发 `member.offline`、持有任务提示 `team_complete→team_verify`（ADR-0007、EVIDENCE J13）。插件测试 24 → **30 pass**（plugin 15 + budget 15），首任务 5 pass，Python 26 pass，dryrun OK；**仍未调用真实模型、未提交推送/未过 CI**。

> 第三轮关键发现与修复：真实宿主注册工具时要求 `~standard.jsonSchema`，缺失会使 14 个 `team_*` 工具全部被跳过 → 已在 `plugin/src/core/schema.ts` 补齐（EVIDENCE I1–I2）；`accept.ts` 的 Windows `npm test` 引号问题 → 已修（I6）。

## 二、基线、仓库与安全

| 能力 | 状态 | 证据 / 位置 |
|---|---|---|
| 上游最新版本与 Commit 核对 | 已完成（本轮复核） | `v2.7.0`；`commits/v2.7.0` → `0bca64a…`（`docs/EVIDENCE.md` A1–A2、E1） |
| 上游许可证 | 已完成 | MIT（`docs/M0-baseline.md`） |
| Promise Plugin API 签名再核实 | 完成（只读源码） | `docs/M2-promise-api-verified.md`（P1–P16 + 4 处修正） |
| GitHub Actions 审查 | CI 已运行（自建） | 自建 `.github/workflows/ci.yml` 的 `repo` + `host-compile` 全绿（EVIDENCE H3–H5）；上游 28 个 workflow 的启用/禁用清单见 `docs/M2-repo-prep.md`，**未在 Fork 上执行** |
| 目标仓库 / 默认分支 | 已建库 | `Yuanixx/harmes`（public，`main`），首提交 `ad0f43e`（EVIDENCE H1） |
| 本地 OpenCode 副本 / 构建基线 | **部分（云端）** | 未建本地副本、未装 Bun；真实类型检查由 CI 的 `host-compile` 按 commit `0bca64a` 克隆上游完成；**上游原版基线测试已加入 CI 并跑绿**（暂存插件前在 pristine 上游跑 4 个插件/工具测试文件：`66 pass · 0 fail`，且断言暂存后上游 tracked 源码零改动；run `52517322743`）；**第七轮改动已由 run `52524993274` 复验**（PR #1：`tsc --noEmit` 通过 + 负向控制）；上游全量 `bun typecheck`/全量测试**仍未跑** |
| 真实 OpenCode 运行时 | **已加载（Integrated 级）** | 本机 `opencode` v2.7.0 `serve` + 隔离配置 `plugins:["file:///E:/hermes/plugin"]`；`GET /api/plugin` 中 `harmes.team` 为 `active`（EVIDENCE I1–I3） |
| 真实模型调用 | **已发生（用户授权 DeepSeek）** | `aihub/deepseek-v4.1-flash`；两轮模式 C 首任务均 `budget_exhausted`、`reward=0`，run-2 交付物独立验收 6/6；普通单 Agent 会话成功（EVIDENCE I4–I7） |
| 不把凭据写入仓库 | 保持 | 提交前凭据 Grep 扫描无命中；`.gitignore` 排除 `.env*`、`*.pem`、`*.key`、`credentials.json` 等；插件不读取任何环境变量/密钥（EVIDENCE H2） |

## 三、v0.3-dev 插件运行时（`plugin/`）

| 能力 | 状态 | 证据（用例 / 位置） |
|---|---|---|
| 共享目标（目标 + 验收 + 约束 + 版本号） | Implemented + Unit Tested（假宿主） | `runtime.createTeam` / `setGoal`；用例 `create`、`budget/cancel/goal` |
| 一个成员 = 一个独立根 Session + `metadata.harmes` | Implemented + Unit Tested（假宿主） | `install.createTeam`；`create` 断言 3 个不同 sessionID、无 `parentID`、metadata 正确 |
| 共享目标简报投递（`synthetic`、`steer`） | Implemented + Unit Tested（假宿主） | `runtime.bootstrap` / `formatTeamBrief`；`create` 断言简报内容与唤醒 |
| 建会话传 `Location.Ref`（`{directory, workspaceID?}`） | Implemented + Unit Tested（假宿主） | `toLocationRef()`；用例 `host adapter...` 断言 `createInputs[0].location` 深等于 `{directory}` |
| 统一预算（消息数 + 预算单位）与熔断 | Implemented + Unit Tested（假宿主） | `runtime.ensureBudget/exhaust`；消息条数上限 + `budget.exhausted` 事件（带 `trigger/observed/budget` 与每成员账本快照）；用例 `budget/cancel/goal`、`budget.test.ts` |
| 真实 token 用量读取 | Implemented + Unit Tested（假宿主）+ **真实宿主已读到** | `install.sumTokens` = `input+output+reasoning+cache.read+cache.write`；真实 run-1 `tokensObserved=211202`、run-2 `1247324`（EVIDENCE I4–I5）；**语义已核实**：`Session.Info.tokens` 是会话生命周期累计值（EVIDENCE J1–J4、ADR-0006） |
| 团队 Token 增量账本（baseline / lastObserved / tokensObserved） | Implemented + Unit Tested（假宿主）+ **Real-host stub verified** | `runtime.applyUsageReading/syncObservedUsage/noteUsage/usageLedger`；`delta=max(0,current-lastObserved)`、高水位、显式回退不计负/不冲销（`usage.rollback`）、推送事件旧值按 stale 忽略、部分失败保留账本（`usage.sample_failed/recovered`）、延迟基线（`usage.baseline_established`）、旧状态兼容（`usage.ledger_adopted`）；用例 `plugin/test/budget.test.ts` 15 例；真实宿主 stub 验证见 EVIDENCE J12 |
| 预算语义分离（messages / messageUnits / tokensObserved） | Implemented + Unit Tested（假宿主）+ **Real-host stub verified** | `tokenBudget` 只约束 `tokensObserved`（含 cache.read、token 数量不是金额）；消息估算更名 `budget.messageUnits`（旧 `tokensSpent` 迁移记 `state.migrated`，仅审计）；费用上限**未启用**（aihub `cost` 恒 0，EVIDENCE J11）；`team_observe` 输出分开显示；用例 `budget.test.ts`（estimate-only 不熔断） |
| 实时 usage 结算（`session.usage.updated`） | Implemented + Unit Tested（假宿主）+ **Real-host stub verified（无真实模型）** | `install.ts` 订阅 `session.usage.updated` → `runtime.noteUsage`；用例 `budget.test.ts`（无需 observe 即结算/熔断一次、重复/乱序幂等、多成员并发一致）；真实宿主 + 本地 stub 验证见 EVIDENCE J12（真实 DeepSeek 上仍待 run-3） |
| `ctx.options` 默认预算 | Implemented + Unit Tested（假宿主） | `resolveOptions(ctx.options, options)`；`host adapter...` 断言 budget 1234/7 |
| 统一取消（级联 interrupt、幂等、取消后拒变更） | Implemented + Unit Tested（假宿主） | `runtime.cancel`；`budget/cancel/goal` |
| 暂停/恢复（`paused` 状态机 + 通知 + 拒绝变更） | Implemented + Unit Tested（假宿主） | `runtime.pause/resume` + RPC `pause/resume`；用例 `pause/resume and audit...` |
| 目标中途变更（version+1 + 全员通知） | Implemented + Unit Tested（假宿主） | `runtime.setGoal`；`budget/cancel/goal`；paused 下可改良 |
| 用户级 RPC 审计字段（`actor`） | Implemented + Unit Tested（假宿主） | `cancel/setGoal/tell` 事件 `data.actor`；用例 `pause/resume and audit...` |
| 自主建任务 / 依赖门禁 / 认领 / 释放 / 完成 | Implemented + Unit Tested（假宿主） | `runtime.addTask/claim/release/complete`；用例 `loop`、`handoff` |
| 任务交接（连同说明，走权限闸门） | Implemented + Unit Tested（假宿主） | `runtime.handoff` + `permission.assert("harmes_team_handoff")`；用例 `handoff` |
| 非作者验证 + 证据必填 | Implemented + Unit Tested（假宿主） | `runtime.verify`；用例 `loop`（`self_verify_forbidden`、无证据拒） |
| 对等通信（点对点 / 广播 / 提议 / 质疑 / 求助 / 供助） | Implemented + Unit Tested（假宿主） | `runtime.send` + 6 个工具；用例 `loop` |
| 通信成本控制：游标观察 / queue 投递 / 投递重试 | Implemented + Unit Tested（假宿主） | `observe({afterSeq})`、`queue:true`、`sendLocked` 重试一次；用例 `communication cost and reliability` |
| 消息已读/未读与读取回执（ADR-0009） | Implemented + Unit Tested（假宿主）+ **Real-host stub verified** | `TeamMessage.reads`、`team_observe {markRead:true}` / RPC `observe` 同参、`TeamView.unread` / `members[].unread` / `recentMessages[].readBy`、`message.read` 事件；用例 `read receipts...`；真实宿主预检 5 项（EVIDENCE J21） |
| 成员生命周期事件（busy/idle/offline/interrupted/resumed，ADR-0010） | Implemented + Unit Tested（假宿主）+ **Real-host stub verified** | `runtime.setMemberStatus` 单一迁移出口（仅真实变化时发事件，带 `status`/`reason`）；`claim`/`release`/`handoff`/`complete`/`team.completed` 与宿主 `session.execution.*` 对齐；`pause`→`member.interrupted(why=paused)`（不改状态）、`resume`→`member.resumed`；暂停期间 `session.deleted` 仍置 `offline`；离线成员 `member_offline`（不能行动或接 `handoff`）；用例 `member lifecycle...`、`host events...`、`pause/resume...`；真实宿主预检 7 项（EVIDENCE J24） |
| 初始任务可见性（`createTeam` 传入 `tasks`） | Implemented + Unit Tested（假宿主）+ **Real-host stub verified** | 初始任务补发 `task.created`（在 `team.created` 之后）；`bootstrap` 在简报后按创建顺序发与 `addTask` 相同的通知（跳过创建者、不计消息预算）；修复混合显式/自动 id 的重复 `t1`；用例 `create: initial tasks...`；真实宿主预检 2 项（EVIDENCE J24） |
| 工程决策记录 | 已决定（ADR-0001..0005） | `docs/decisions/`（0005 = 首任务验收契约） |
| 通信不自动改状态（除显式 handoff） | Implemented | `propose/offer_help/request_help/challenge/broadcast` 只写消息 |
| 团队唯一收益（全部验证 → `reward=1`；取消/超预算 → 0） | Implemented + Unit Tested（假宿主） | `runtime.maybeComplete/exhaust/cancel`；用例 `loop` |
| 状态持久化（KV：`teams/index` + `team/<id>`） | Implemented + Unit Tested（假宿主） | `install.createKvStore`；用例 `persistence`（新宿主恢复并继续跑完） |
| 并发一致性（同队互斥、先读后写） | Implemented + Unit Tested（假宿主，**单进程**） | `runtime.KeyedMutex` + `tx`；用例 `concurrency` |
| 事件流（单调 seq、写状态 + SSE `rpc.harmes.team.event`） | Implemented + Unit Tested（假宿主） | `runtime.tx` + `install` 事件 sink；用例 `loop` |
| `team_*` 工具 23 个（namespace `team`：成员 14 + 管理 7 + 文件锁 2） | Implemented + Unit Tested（假宿主）+ **Real-host stub verified** | `core/tools.ts`、`install.ts`；用例 `create` 断言有效名集合；真实宿主预检 23/23 暴露（EVIDENCE J25） |
| 团队管理工具与 manager 身份（ADR-0011） | Implemented + Unit Tested（假宿主）+ **Real-host stub verified** | `team_create/list/status/pause/resume/cancel/result`（权限 `harmes_team_manage`）；`TeamState.manager`；非 manager `not_team_manager`、成员建队 `member_cannot_create_team`、每会话 active 上限 `team_limit`、预算硬上限 `budget_limit`；默认 3 成员/200k tokens/200 消息并继承发起会话 agent/model；用例 `v0.4 manager...`（2 例）+ 真实宿主预检 12 项 |
| 终态结果自动回传（ADR-0011） | Implemented + Unit Tested（假宿主）+ **Real-host stub verified** | `runtime.deliverResult`（`completed`/`cancelled`/`budget_exhausted` 向 manager 投递一次 `kind:"result"`，记 `team.result_delivered` / `team.result_delivery_failed`）；`team_result` 返回结构化记录；用例 `v0.4 result...`（3 例）+ 真实宿主预检 5 项 + 重启持久化 2 项 |
| 通知合并/去重/限流与空闲唤醒（ADR-0011） | Implemented + Unit Tested（假宿主）+ **Real-host stub verified** | `RuntimeOptions{noticeCoalesceMs=30,noticeMinIntervalMs=500,maxNoticeDeliveriesPerMinute=20}`；`notice.coalesced`/`notice.deduplicated`/`notice.rate_limited`/`member.idle_wake`；`working` 成员 `resume:false`；`lastIdleWake.signature` 防循环；用例 `v0.4 wakeups...`（2 例） |
| 协作文件锁（ADR-0011） | Implemented + Unit Tested（假宿主）+ **Real-host stub verified** | `TeamState.fileLocks`；`team_lock_file`/`team_unlock_file`；冲突 `file_locked`、非 owner `not_lock_owner`；任务完成/释放自动解锁、handoff 转移、离线/终态释放；用例 `v0.4 file locks...` + 真实宿主预检 2 项 |
| Harmes Skills 与发现路径（ADR-0011） | Implemented + **Real-host verified（stub，无模型）** | `skills/harmes/SKILL.md`、`skills/team-collaboration/SKILL.md`、`tools/skills/sync.mjs`；真实宿主 `GET /api/skill` 发现全局 `<configDir>/skills/harmes` 与项目 `<workdir>/.opencode/skills/team-collaboration`；本机全局 `~/.config/opencode/skills/` 已安装；仍未记录 `skill.loaded` 行为事件 |
| RPC 9 方法（`create/get/list/observe/cancel/setGoal/tell/pause/resume`） | Implemented + Unit Tested（假宿主） | `core/rpc.ts`、`install.ts`；各用例均经 `callRpc` |
| 入参校验（Standard Schema v1）与领域错误码 | Implemented + Unit Tested（假宿主）+ 真实宿主 | `core/schema.ts`、`tools.ts`、`runtime.TeamError`；用例 `validation`、`handoff` |
| Standard JSON Schema V1（工具注册必需） | Implemented + Unit Tested + **真实宿主验过** | `core/schema.ts` 的 `~standard.jsonSchema.input/output({target:"draft-2020-12"})`；缺它时真实宿主跳过 14 个工具（EVIDENCE I1），补齐后 0 条跳过（I2）；用例 `every team tool exposes Standard JSON Schema...` |
| 上游类型检查（真实 `@opencode/plugin` 类型） | **CI Passed** | `host-compile`：`tsc --noEmit` 通过 + 负向控制 `error TS2322`（EVIDENCE H4–H5） |
| 真实 OpenCode 内运行（加载/建队/工具/RPC/KV/事件） | **已加载并真实运行（Integrated）** | `harmes.team` `active`；真实建出 3 个独立根 Session；RPC `list` 200；`pause/resume/cancel` 生效；`/api/agent` 仍为默认 7 个（EVIDENCE I1–I3） |
| 插件测试 | **41/41 通过**（假宿主，约 1s） | `cd plugin && node --test test/*.test.ts`（`plugin.test.ts` 26 + `budget.test.ts` 15） |

## 四、首任务工具链（`tools/first-task/`，离线准备）

| 能力 | 状态 | 证据 / 位置 |
|---|---|---|
| 冻结契约（目标 / 6 条验收 / 约束 / 3 成员 / 预算） | 完成（ADR-0005） | `contract.ts`、`docs/decisions/ADR-0005-first-task-acceptance-contract.md` |
| 建队载荷通过 RPC schema | 完成（测试） | `create-c.example.json`；用例 `contract: the create payload...` |
| 独立验收器 6 项（storage / chinese_search / cli_roundtrip / automated_tests / no_hardcoded_data / readme） | Implemented + Unit Tested + **真实交付物上通过** | `accept.ts`；对 `fixture/` 6/6 ACCEPTED；对真实 run-2 交付物 **6/6 ACCEPTED**（新验收器复跑 8633 ms，含 `npm test → exit 0`）；**检查在临时副本内运行**（`isolated:true`，不写原交付目录，`.kb` 不随副本复制）；随机 12 位 hex nonce **只写正文**，文件名用独立 `fileTag`（ADR-0008、EVIDENCE J16）；Windows 下 `runShell` 已改 `spawnSync(cmdline,{shell:true})`（EVIDENCE I6） |
| 验收器负向控制 | 完成（测试） | 空目录 → 6 项全 FAIL；「自测过 + README 齐全但 CLI 硬编码」→ 仅 automated_tests/readme PASS，整体 REJECTED；**「只按文件名搜索」→ `chinese_search` 与 `no_hardcoded_data` FAIL、`storage` 仍 PASS，且原交付目录无 `.kb`**（`first-task.test.ts`） |
| 证据记录器（state/events/messages/usage-samples/acceptance/evidence/SUMMARY） | Implemented + Unit Tested | `record.ts`；7 文件证据包，`usage-samples.jsonl` 逐条记录 `usage.sampled`；`evidence.json` 含 `usage` 段；支持 CLI 参数 `--state --acceptance --deliverable --out --mode --driver --models --run-id --note` |
| 假宿主全链路演练 | 完成（**dryrun，决策者是脚本**） | `node tools/first-task/dryrun.ts`：3 成员 → 3 任务（非作者验证）→ `completed/reward=1` → 4 消息/29 事件 → `tokensObserved=3930`（A1450+B1370+C1110，账本增量）→ 验收 6/6 → 证据包在 `out/first-task/dryrun/`；交付目录仅 3 个 fixture 文件（无 `.kb` 污染） |
| 工具链测试 | **6/6 通过**（约 9s） | `node --test tools/first-task/*.test.ts` |
| 真实首跑 RUNBOOK | 已执行（模式 C 两轮；A/B 未执行） | `tools/first-task/RUNBOOK.md` 已记录实际命令、结果与遗留问题 |
| 真实模型首跑（A/B/C） | **C 已跑两轮（均 `budget_exhausted`）；A 仅普通单 Agent 回归；B 未跑** | C run-1：`tokensObserved=211202`、无交付物、验收 0/6；C run-2：`tokensObserved=1247324`、交付物验收 6/6、`reward=0`；单 Agent 普通会话 7.6s 成功（EVIDENCE I4–I7）；**没有任何一轮到达 `completed`**；A（同目标单 Agent）/B（主 Agent + subagent）对照与 transcript 导出未做 |

## 四之二、小型协作任务实验环境（`tools/small-tasks/`，P2）

| 能力 | 状态 | 证据 / 位置 |
|---|---|---|
| 两个冻结任务契约（独立探索 / 私有信息汇总） | Implemented + Unit Tested | `contracts.ts`；`independent_exploration`（3 文件各 1 条 `flag=1` 随机 code）与 `private_aggregation`（3 条私有随机整数 + 词，单条/两条均不足）；3 成员 / 50k tokens / 40 消息；两 payload 通过 `createTeamSchema`（ADR-0008） |
| 独立验收器 | Implemented + Unit Tested | `accept.ts`：只读 `answer.json` 对照本轮 ground truth；独立探索 2 项、私有汇总 3 项；负向控制（缺项/多余/错码/单成员/两条线索/未排序）全部 REJECTED |
| 证据记录器（结果与协作分表） | Implemented + Unit Tested | `record.ts`：`state/events/messages/usage-samples/acceptance/evidence/SUMMARY` 7 文件 + `negative-acceptance.json` + `workspace/`；`evidence.json` 的 `result` 与 `collaboration` 分段记录（协作段含消息已读回执 `readReceipts` / `readsByMember` / `messagesFullyRead` / `unreadMessages`，ADR-0009）；预算语义沿用 ADR-0006（费用上限未启用） |
| 无模型全链路 dry-run（FakeOpenCode） | 完成（**dryrun，脚本成员**） | `run.ts`：独立探索 4/4 verified、3 条 finding、ACCEPTED 2/2、负向拒绝、6 条读取回执（3/3 全部已读）；私有汇总 2/2 verified、2 条线索消息、ACCEPTED 3/3、负向拒绝、B 读取 2 条线索（2/2 全部已读）；均 `completed/reward=1`、`tokensObserved=3660/50000`（模拟）、活跃成员 3/3、非作者验证全数；输出 `out/small-tasks/<task>/`（EVIDENCE J17、J21） |
| 测试 | **4/4 通过**（约 0.4s） | `node --test tools/small-tasks/*.test.ts` |

## 四之三、真实宿主无模型预检（`tools/preflight-stub/`，第八轮）

| 能力 | 状态 | 证据 / 位置 |
|---|---|---|
| 插件加载 + 工具注册 | Real-host verified（stub，无模型） | `/api/plugin` 中 `harmes.team` = active；stub 收到的 OpenAI 请求 `tools` 含 23/23 `team_*`（`missing=- extra=-`）；`GET /api/skill` 发现全局 `harmes` 与项目 `team-collaboration` |
| v0.4 管理入口与结果回传（ADR-0011） | Real-host verified（stub，无模型） | 普通会话 `POST /api/session` → 真实 `team_create`：`manager.sessionID` 记录、3 成员 `A/B/C` 继承 agent `build`、简报齐发；`team_list`/`team_status` 正常；`team_limit`、`budget_limit`、成员 `member_cannot_create_team` / `not_team_manager` 均被拒；`team_pause`/`team_resume`；`team_lock_file` 冲突 `file_locked`（`SRC//app.ts` vs `src/app.ts`）与 `team_unlock_file`；成员完成任务闭环 `completed/reward=1`；manager 会话收到 `kind:"result"`（status=completed, reward=1，含任务证据）且仅一次；`team_result` 返回完整记录；终态后第二团队可建、`team_cancel` 回传 `cancelled` |
| 重启持久化 | Real-host verified（stub，无模型） | 同一数据目录重启宿主后，闭环、生命周期与 managed 团队状态与重启前逐字节一致（含 `reads`、`manager.resultDeliveredAt`）；成员会话 synthetic 投递仍在（A3/B4/C4）；manager 会话的 `kind:"result"` 投递仍在（1 条） |
| 编排与证据 | Implemented + 已跑通 | `node tools/preflight-stub/run.mjs` → verify **63/63** + persist **7/7**；证据 `out/first-task/C/preflight-stub-closure/`（EVIDENCE J19、J21、J24、J25；新增 `skills-discovery.json`、`managed-state.json`、`managed-summary.json`）；说明 `tools/preflight-stub/README.md` |
| 闭环：建任务 / 通知 / 认领 / 姓名寻址 / 消息投递 / 完成 / 非作者验证 | Real-host verified（stub，无模型） | 真实 `team_create_task`、`team_claim`、`team_message`、`team_complete`、`team_verify` 执行；任务创建通知以 synthetic `kind:"notice"` 落 B/C 会话（带 `taskID`、不计消息预算、不通知创建者）；`to:"Ada"` 解析为 A；A 会话收到 `kind:"message"` 投递；`completed/reward=1`、2 任务非作者验证；事件含 task 生命周期；完成后 `team_create_task` 被拒 `team_not_running` 且团队结构/消息预算不变（仅 token 记账单调增） |
| 生命周期 | Real-host verified（stub，无模型） | `pause` 拒绝变更且不落消息，并为每个活跃成员发 `member.interrupted(why=paused)`（成员不置 offline）；`resume` 恢复 `running` 并逐成员发 `member.resumed`；`cancel` → `cancelled/reward=0` + `team.cancelled`×1 + `member.offline`×2，全员 offline，后续 `tell` 被拒 |
| 成员生命周期与初始任务（ADR-0010） | Real-host verified（stub，无模型） | 闭环：每成员均有 `member.busy`/`member.idle`；完成者 `member.idle(task_completed)`；完成后全员 `idle` 且 `member.idle(team_completed)` 在 `team.completed` 之后；生命周期团队以初始任务创建：`task.created` 事件、通知只到其他成员（B=1/A=0） |
| 消息已读/未读与回执（ADR-0009） | Real-host verified（stub，无模型） | 普通 `team_observe` 报 `Unread for you: 1 (m1)` 但不落回执（`reads=[]`）；`team_observe {markRead:true}` 返回 `Marked read: 1 (m1)`，`m1.reads=[{memberID:"A"}]`，追加一条 `message.read` 事件（`memberID:"A"`、`messageID:"m1"`、`data.via:"observe"`）；重复 `markRead` 幂等（`Marked read: 0`，回执/事件各仍 1 条）且不扣消息预算；完成态事件含 `message.read` |
| 重启持久化 | Real-host verified（stub，无模型） | 同一数据目录重启宿主后，闭环与生命周期团队状态与重启前逐字节一致（含 `reads`）；三成员会话 synthetic 投递仍在（A3/B4/C4） |
| 限制 | — | 工具调用由 stub 脚本标记驱动，**不是真实模型决策**；不证明模型会自主协作（需 run-3） |

## 五、任务书 P0 清单对照

| P0 项 | 状态 | 说明 |
|---|---|---|
| 检查已完成工作，避免重复开发 | 完成 | 本表 + `docs/CURRENT-STATUS.md` |
| 核对最新 OpenCode 上游版本 | 完成 | 仍为 v2.7.0 @ `0bca64a` |
| 确认正式源码基线 | 已确认（云端 pinned commit） | `0bca64a` 由 CI 克隆；仓库已建 `Yuanixx/harmes`；本地无副本 |
| 完成接入点验证 | 完成 | `docs/M2-access-points.md` + `docs/M2-promise-api-verified.md`（Promise API 入参再核；P17 = 工具注册需 Standard JSON Schema） |
| 确定最小侵入式集成方案 | 完成（设计 + 代码 + 真实加载） | 插件形态，不改核心；`plugin/src/install.ts`、`entry.ts` |
| 创建多个独立真实 Session | **真实宿主已验证** | 真实 `harmes.team/create` 建出 3 个独立根 Session（`parentID:null`，`metadata.harmes`），见 EVIDENCE I3 |
| 实现跨成员直接通信 | **真实宿主已验证（投递与 inbox 可见）** | run-2 真实发生 10 条 `message` 事件、3 次 `member.busy`；成员是否按内容行动只由结果（交付物）侧面佐证 |
| 实现共享目标 | Implemented + Unit Tested | 简报 + `team_goal` + `setGoal` |
| 实现自主创建与认领任务 | Implemented + Unit Tested | 用例 `loop`、`concurrency` |
| 实现真实工具执行 | **真实模型已执行**（团队工具 + 文件工具） | run-2 状态机事件含 `task.created 4`、`task.claimed 1`、`message 10` → 真实模型调用了 `team_*`；交付物由真实模型写出（EVIDENCE I5） |
| 实现统一取消与最低限度预算保护 | Implemented + Unit Tested（假宿主）+ 真实触发 | `budget_exhausted` 两轮真实触发并中断全员；`pause/resume/cancel` 真实 RPC 生效 |
| 完成第一个真实模型自主协作任务 | **已跑两轮，未 `completed`** | 两轮均 `budget_exhausted`、`reward=0`；run-2 交付物 6/6 ACCEPTED（EVIDENCE I4–I5、I10） |
| 保存完整验收证据 | **真实证据包已有** | `out/first-task/C/run-1/evidence/` 与 `run-2/evidence/`（各 6 文件：state/events/messages/acceptance/evidence/SUMMARY）；run-2 交付物 `out/first-task/C/workspace/` |

## 六、Python v0.2 原型（全部为 `Simulated`，保留为机制参考）

| 能力 | 状态 | 位置 |
|---|---|---|
| 共享世界状态（假设/事实/证据/策略/协调者/临时小组/文件租约/小地图） | Simulated | `harmes/world.py` |
| 11 种通信语义 + 预算计费 | Simulated（本局内真实触发，但 Agent 为规则策略） | `harmes/bus.py`、`harmes/runtime.py` |
| 质疑 → 返工、主动补位、礼让、文件租约协商、停摆恢复、扩编/收缩 | Simulated | `harmes/policy.py`、`harmes/runtime.py` |
| 独立验收器（真实子进程跑测试/CLI/FTS5） | Simulated 场景中的**真实验收** | `harmes/acceptance.py`、`harmes/acceptance_plugins.py` |
| 复盘、跨任务记忆、动态协调裁决 | Simulated | `harmes/retrospective.py`、`harmes/memory.py` |
| 多场景 benchmark（2 场景 × 4 模式 × 3 种子） | Simulated | `run_benchmark.py`、`out/benchmark.md` |
| 模拟模型档位计费（`sim-fast`/`sim-strong`） | Simulated（**不是真实 token 成本**） | `harmes/scenario_*.py` |

## 七、尚未开始（相对任务书）

| 阶段 | 内容 | 状态 |
|---|---|---|
| M3 | 完整团队生命周期（PAUSED/RESUMING/VERIFYING 等状态机）、成员生命周期 | 部分：`paused ↔ running` 已实现（pause/resume RPC + 事件 + 测试）；成员 `busy/idle/offline/interrupted/resumed` 事件与状态迁移统一（ADR-0010）；RESUMING/VERIFYING 等仍 Planned |
| M4 | 线程/回复/提及/延迟投递/消息合并去重过期 | Planned（v0.3 仅 11 种 performative + steer/queue + 游标） |
| M5 | 共享世界状态（事实/假设/争议/版本/幂等） | Planned（v0.2 仅模拟） |
| M6–M7 | 动态任务图、动态支援/交接（v0.3 仅显式 handoff）、动态协调者 | Planned（v0.2 模拟） |
| M8 | 文件租约落到真实写入路径、worktree 隔离、合并冲突 | 部分：协作式文件锁已实现（`team_lock_file`/`team_unlock_file`，冲突 `file_locked`、自动释放/转移，ADR-0011），但**不拦截真实写入**；worktree 隔离与合并冲突 Planned |
| M9 | 并发预算预留-结算、动态编队 | Planned（v0.2 模拟扩编/收缩） |
| M10 | 多模型混合编队（真实 Provider/模型系统） | Planned（会话创建已预留 `model` 透传） |
| M11 | 四层记忆、压缩后恢复、长期记忆失效条件 | Planned（v0.2 仅模拟策略记忆） |
| M12 | 故障注入、重试、崩溃恢复、停摆检测（真实异步版） | Planned |
| M13 | 独立验收器接入 OpenCode 侧、`PARTIAL_SUCCESS` 等结果分级 | 部分：独立验收器 6 项 + 沙箱副本 + 正文 nonce + 负向控制已完成，run-2 交付物 6/6；小型任务独立验收器另见 `tools/small-tasks/`；尚未接进 OpenCode 侧、无结果分级 |
| M14 | CLI / TUI / 团队面板 / 事件回放 | Planned（真实运行只能经 HTTP RPC/KV 与证据包观察） |
| M15 | 真实模型 benchmark（A/B/C 及消融） | **部分**：仅 C 模式 2 轮真实 run（均 `budget_exhausted`）；A/B 对照、消融、多模型均未跑 |
| M16 | 自动复盘 + 改进行为验证 | Planned |
| M17 | 测试分层（并发/故障注入/回归） | 部分：插件 41 用例（含预算边界/乱序/并发/熔断冻结/消息已读回执/成员生命周期事件/初始任务/管理入口/结果回传/文件锁/通知合并与唤醒）+ 工具链 6 用例 + 小型任务 4 用例 + v0.2 26 测试 + CI 上游基线（pristine 4 个上游测试文件）+ 真实单 Agent 回归 1 次 + 真实宿主 stub 无模型验证（EVIDENCE J12、J19、J21、J24、J25）；真实模型持续集成测试 Planned |
| M18 | GitHub Actions 适配与 PR 拆分 | 部分：自建 CI 两任务已跑（含上游基线、构件补齐）；未 Fork、未对上游提 PR |

## 八、可复核命令

```bash
cd E:/hermes/plugin && node --test test/*.test.ts            # tests 95, pass 95（plugin 26 + budget 15 + v041 6 + panel 19 + gui-controller 12 + gui-render 17）
cd E:/hermes && node tools/panel-demo/build.mjs --check      # 离线原型 bundle 最新（11 模块）
cd E:/hermes && node tools/panel-demo/verify.mjs             # 离线原型（演示数据）CDP 交互检查 19/19 + 截图 docs/assets/panel/
cd E:/hermes && node tools/skills/sync.mjs --check --global  # skills 源与仓库/全局副本一致
cd E:/hermes && node --test tools/first-task/*.test.ts       # tests 6, pass 6
cd E:/hermes && node tools/first-task/dryrun.ts              # dryrun OK · completed · reward=1 · tokensObserved=3930 · ACCEPTED(6/6) · negative rejected · 7 文件证据包
cd E:/hermes && node --test tools/small-tasks/*.test.ts      # tests 4, pass 4
cd E:/hermes && node tools/small-tasks/run.ts                # 两任务 dryrun · completed/reward=1 · ACCEPTED · 证据在 out/small-tasks/
cd E:/hermes && node tools/preflight-stub/run.mjs            # 真实宿主 + 本地 stub（无模型）：verify 63/63 + persist 7/7 · 证据在 out/first-task/C/preflight-stub-closure/
cd E:/hermes && python -m unittest discover -s tests         # Ran 26 tests, OK
cd E:/hermes && node --check plugin/src/entry.ts             # syntax OK
cd E:/hermes && node tools/first-task/accept.ts out/first-task/C/workspace --out acceptance.json   # 真实交付物：ACCEPTED 6/6（副本内运行，不写原目录）
```

CI：PR #1（`fix/budget-closure`）三批改动均已通过：run `52524993274`（`8c17717`）与 run `52526419987`（`94d8a2d`）的 `repo` 与 `host-compile` 均 pass；第二批 `repo` 含 Python 26 + 插件 30 + first-task 6 + small-tasks 4 + 两次 dryrun + 两份证据 artifact；第三批（真实宿主无模型预检与证据，`0ee2170`）由 run `52528040229` 验证，两 job success。

真实运行如何复现（本机）：`opencode serve --hostname 127.0.0.1 --port <p>` 前设置 `OPENCODE_CONFIG_DIR`（内含 `opencode.json` 的 `plugins:["file:///E:/hermes/plugin"]` 与 providers）与 `XDG_*` 隔离目录；再 `POST /api/rpc/harmes.team/create`、`POST /api/session/:id/prompt`、`GET /api/session/:id/message`。会话状态与产物见 `out/first-task/C/`；证据台账见 `docs/EVIDENCE.md` I 段。
无模型预检（第八轮跑通，第九轮加入已读回执、第十一轮加入成员生命周期事件后复跑）：`node tools/preflight-stub/run.mjs` 自动创建隔离配置与 `XDG_*`，启动本地 stub（127.0.0.1:4199）与真实 `opencode v2.7.0 serve`（127.0.0.1:4198），跑 `verify.mjs`（闭环 + 生命周期 + 工具暴露 + 未读/已读 + 成员事件/初始任务，42 项）→ 用同一数据目录重启宿主 → `persist.mjs`（持久化，5 项）；证据存于 `out/first-task/C/preflight-stub-closure/`（EVIDENCE J19、J21、J24）；旧的 J12 证据保留在 `out/first-task/C/preflight-stub/`。

## 九、遗留问题（真实运行暴露）

1. **预算口径（已修 + 真实宿主无模型验证，待真实模型验证）**：旧实现 `tokensObserved = max(prev, Σ 会话累计值)` 并未重复计数，真实根因是
   累计值含每步重发的 `cache.read`（run-2 占 90.5%）、`tokenBudget` 混用估算与真实 token、且只在 `observe` 时结算。
   已改为 per-member 增量账本（ADR-0006，本地 33 用例通过）；真实宿主 + 本地 stub 验证了 `session.usage.updated` 即时结算、
   熔断一次、`member.offline`、冻结（EVIDENCE J12）。**费用上限未启用**：aihub 的 `session_v2.cost` 恒为 0，不能当计费依据（J11）。
   **C 组 run-3 暂缓**：需用户明确预算授权与上限，并确认模型/Provider 未变（`aihub/deepseek-v4.1-flash`）。
   注意：预算仍是「含 cache.read 的累计 token 计数」，不是新内容 token，也不是金额；成员派生 subagent 的用量不在成员 Session 的 `tokens` 内；
   熔断后 in-flight 步骤仍可能增加宿主累计（stub 实测 130 vs 260；run-2 差 84811），冻结账本以 `budget.exhausted` 快照为准。
2. **团队从未 `completed`（已做最小修复，待真实模型验证）**：run-2 复核（J9）显示 `t1/t2/t3` 从未被 claim（B/C 只在开局 observe 一次，
   任务创建不通知成员，之后两人再未 observe），全队 0 次 `team_complete`/`team_verify`，A 的 `t4` claim 后做完验收却未 `team_complete`。
   已做最小修复（ADR-0007、J13）：任务创建向其他成员发 notice（不计消息预算）、成员寻址支持 id/姓名（重名/未知报错列出有效 id）、
   中断发 `member.offline`、持有任务时提示 `team_complete → team_verify`。这些只证明机制生效，是否改变真实模型行为需 run-3 验证。
3. **证据与事件可见性缺口**：`state.events` 仍不记录 `session.execution.*` 与失败工具调用；真实工具调用细节仍只在 SQLite `session_part` 里可查。
   已补（第九轮）：消息读取回执 `message.read`（含 `memberID`/`messageID`/`via`）与 `TeamMessage.reads`（ADR-0009、J21）。
   已补（第十一轮）：成员生命周期事件 `member.busy`/`member.idle`/`member.offline`/`member.interrupted`/`member.resumed` 与状态迁移一一对应（ADR-0010、J24）。
   已修（第七轮）：`accept.ts` 改为临时副本内运行（不再污染交付目录/`.kb`）、nonce 只写正文并新增「只按文件名搜索」负向用例（ADR-0008、J16）；
   真实宿主 `observe` RPC 因 view 含 `undefined` 属性报 500（J12）。
4. **A/B 对照未跑**；Skills 发现路径已在真实宿主验证（`GET /api/skill`：全局 `<configDir>/skills/` 与项目 `.opencode/skills/`），`skill.loaded` 行为记录仍未实现（OpenCode 不向插件暴露模型加载了哪个 Skill）。
5. **CI 状态**：第一批改动（预算账本 + 闭环修复 + 架构文档，commit `8c17717`）由 PR #1 run `52524993274` 验证（`repo` + `host-compile` 均 pass）；第二批改动（验收器修复 + 小型任务 + CI 新步骤，commit `94d8a2d`）由 run `52526419987` 再次验证通过（`repo` 含 Python 26 + 插件 30 + first-task 6 + small-tasks 4 + 两次 dryrun；`host-compile` 真实 `@opencode/plugin` 类型 `tsc --noEmit` + 负向控制；EVIDENCE J15）；第三批（真实宿主无模型预检 `tools/preflight-stub/` + 证据 + 文档，commit `0ee2170`）由 run `52528040229` 验证，两 job 均 success（EVIDENCE J19）；第四批（消息已读/未读与读取回执，commit `78ee039`）由 run `52535611847` 验证，两 job 均 success（EVIDENCE J21）。**PR #1 已于 2026-12-29 合入 `main`（merge commit `090e9d3`），分支 `fix/budget-closure` 已删除，`main` CI run `52536149058` 两 job success（EVIDENCE J23）**；第五批（成员生命周期事件与状态一致性 + 初始任务可见性，ADR-0010，commit `cbb87d5`，直接在 `main`）由 run `52545442567` 验证，两 job 均 success（EVIDENCE J24）；`bun typecheck`/全量上游测试仍未跑，也未 Fork 上游跑 28 个 workflow。
6. **架构分层后的已知缺口（`docs/ARCHITECTURE.md`）**：L3 Skills 层的发现路径与两份 Skill 已在真实宿主验证（ADR-0011），仍**没有** `skill.loaded` 加载/版本行为事件与 learned policy 接口；
   L1/L4 已有消息读取回执（`reads` / `message.read` / `unread` / `readBy`，ADR-0009）与协作文件锁（ADR-0011，协作式，不拦截真实写入），但仍无消息已读后的行为关联分析；
   `session.execution.*` 与失败工具调用不进入可复核轨迹；
   小型任务证据包已把结果指标与协作指标分表（`result` / `collaboration`），但尚无脱敏训练轨迹；A/B/C/D 匹配预算基线实验未开始（Blocked 于授权与费用数据）。
   P2 小型协作任务（独立探索 / 私有信息汇总）契约、独立验收与无模型 dry-run 已完成（EVIDENCE J17），但 `private_aggregation` 的私有文件隔离目前只是任务约束、运行时未强制按成员隔离读取；真实模型实验未跑。
   真实宿主无模型预检（J19）已覆盖插件加载、14/14 工具暴露、闭环、生命周期与重启持久化，但工具调用是 stub 脚本标记驱动，不是模型自主决策。

7. **v0.4.1 面板与用量拆分（ADR-0012，EVIDENCE K）**：
   - **已修并验证**：终态结果重复投递（三层幂等；真实宿主 `synthetic` id 必须 `msg_` 前缀的缺陷已由无模型预检发现并修复，verify 63/63 + persist 7/7）；用量分量账本（总处理 / 生成 / 缓存读取 / 金额分开；无金额来源不估算）；疑似重叠只提醒不自动处理；面板 RPC 服务端按 manager/成员会话限定；GUI 插件清单在真实 Desktop v2.7.0（隔离配置）加载显示 `Harmes 0.4.1-dev`。
   - **仅夹具 / 假宿主 / 离线原型验证**：面板四页全部视图、状态机、事件去重与缺序、跨会话隔离、预算超额、独立验收缺失、权限不足、重连、终态通知去重；离线原型 19 项浏览器交互检查（演示数据）。
   - **尚未支持 / 未验证**：① 面板本体（`PanelSpec.render`）在真实宿主中实际渲染与交互未验证（无头场景无打开侧栏面板入口，`--plugin-index` 本机无输出，`--script` 格式未公开）；② 运行时未持久化独立验收记录，真实团队「结果」页第二行通常显示「尚无独立验收记录」；③ 金额无统一来源；④ 暂停 / 恢复 / 取消等写操作未实现（待只读面板在宿主验证后再评估）；⑤ 离线原型 UI 质量经用户反馈不佳，UI 优化暂停；⑥ 本轮未调用任何真实模型，真实模型行为（含免费 DeepSeek 团队在修复后的复跑）未复测；⑦ 插件测试 95 项全部在假宿主与 Node 假 `ui` 库上运行，`plugin/gui` 尚未经过 `tsc` 严格类型检查（本机无全局 `tsc`，仅以 `stripTypeScriptTypes` 语法剥离与渲染测试替代）。
