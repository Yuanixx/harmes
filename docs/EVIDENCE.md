# 证据台账（EVIDENCE）

> 原则：没有可复现来源的陈述不写进报告；下表每条均可按下述命令/来源复核。

## A. 上游 OpenCode v2.7.0

| # | 结论 | 来源 / 复核方式 |
|---|---|---|
| A1 | 最新稳定版为 v2.7.0，发布于 2026-12-29T08:51:22Z | GitHub MCP `get_latest_release(anomalyco/opencode)` |
| A2 | v2.7.0 指向 commit `0bca64a044e2313bc4120aabb9b7eef995dcee1c` | GitHub MCP `get_tag` / `gh api repos/anomalyco/opencode/git/refs/tags/v2.7.0` |
| A3 | 许可证 MIT，Copyright (c) 2025 opencode | `gh api repos/anomalyco/opencode/license`；raw `LICENSE@v2.7.0` |
| A4 | 源码树 20790 个路径、未截断；`packages/` 下 30+ 包（core/src 783、ui/src 1863、tui/src 386、server/src 77…） | `git/trees/0bca64a…?recursive=1`（本地统计脚本） |
| A5 | `.github/workflows` 共 30 个，含 `release*.yml`、`deploy*.yml`、`bot-*.yml` | 同一 git tree 路径过滤 |
| A6 | `Session.prompt` 先写 `session.inbox.enqueued`，投递后 `session.inbox.delivered` 投影为可见消息；`steer` 在 Safe Step Boundary 投递、`queue` 空闲投递；`resume:false` 只记录不唤醒 | `specs/v2/session.md@0bca64a` 第 7–23 行、第 9–23 行 |
| A7 | `SessionExecution` 进程全局、按 Session ID；`SessionRunCoordinator` 四条本地所有权规则；中断不删除 pending input | `specs/v2/session.md@0bca64a` 第 53–68 行 |
| A8 | 本地执行归进程所有，直到引入 placement/fencing；事件回放所有权与执行所有权分离 | `specs/v2/session.md@0bca64a` 第 118 行 |
| A9 | subagent 机制为父子树：`SubagentJob.start/rehydrate`、`SubagentDepth.reached`、`SubagentCompletion.deliver`、`SessionStopTree`、`SessionDoorbell` | `packages/core/src/session/subagent-job.ts`、`subagent-depth.ts`、`subagent-completion.ts`、`stop-tree.ts`、`doorbell.ts` |
| A10 | 工具是 `Tool.make({description,input,output,execute})` 单结构；`Tools.register` 作用域注册；`Tool.Context{sessionID,agent,messageID,callID,progress}`；取消是 Effect interruption | `specs/v2/tools.md@0bca64a` 第 7–47、49–82、156–166 行 |
| A11 | 事件流：Core `EventV2.listen()` 单订阅 → Server `EventFeed` 编码一次 → 每连接 4096 dropping queue；持久会话日志 `sessions.log({sessionID, after, follow})` | `specs/v2/event-stream-architecture.md@0bca64a` 第 7–23、47–64 行；`specs/v2/session.md` 第 106–112 行 |
| A12 | v2.7.0 release notes 列出：subagent 等待后台工作、compaction 检查点保留 subagent/活跃 job、新增 `opencode_api` 权限、`webfetch` 并入 Code Mode | `get_latest_release` 返回的 body |
| A13 | 存在 `packages/core/src/worktree` 与 `handlers/worktree.ts`；release notes 提到 `worktree_create` 受 `edit`、`session.create` 受 `external_directory` 权限约束 | git tree；release body |

## B. 环境事实（决定原型可运行）

| # | 结论 | 复核命令 / 结果 |
|---|---|---|
| B1 | Python 3.13.14；SQLite 3.53.1；FTS5 与 trigram 可用 | `python --version`；`sqlite3.sqlite_version`；`create virtual table ... tokenize='trigram'` 成功 |
| B2 | 实测：`unicode61` 对“知识库”命中 0 条、`trigram` 命中 1 条、英文 `knowledge base` 两者均命中 1 条 | `harmes/environment.py::probe_sqlite_tokenizers`（运行时写入证据字符串） |
| B3 | Node v22.23.4；git 2.55.0.windows.3；gh 2.108.0，登录账号 `Yuanixx` | `node --version` / `git --version` / `gh auth status` |

## C. 本地交付物的可复核结果（v0.2，2026-12-29）

> 复核命令：`python run_demo.py`、`python run_benchmark.py`、`python -m unittest discover -s tests`；
> 数据来源：`out/report.json`、`out/report_plugins.json`、`out/benchmark.json`、`out/events_*.jsonl`。

| # | 结论 | 复核方式 / 观测值 |
|---|---|---|
| C1 | 场景一（知识库，seed 0）：solo PASS 6/6 (15 tick, 2107)；hub FAIL 3/6 (9, 2550)；team PASS 6/6 (13, 3443)；消融 FAIL 3/6 (10, 2974)；记忆轮 C2 PASS 6/6 (10, 2748) | `out/report.json` / `out/report.md` |
| C2 | 知识库 team 真实触发：findings 1、challenges 1、reworks 1、supports 1、handoff 1、request_help 2、share 1、lead.acquire 1、lead.decide 1、lead.release(ttl) 1、verified 4、messages 10 | `out/events_team.jsonl` |
| C3 | 场景二（插件共享文件，seed 0）：solo PASS (17, 2300)；hub PASS (9, 2153, 冲突 3)；team PASS 6/6 (13, 3668, 冲突 1、proposal 1、handoff 2、request_help 1、扩编 1、验证 5)；消融 PASS 同值 | `out/report_plugins.json` / `out/events_plugins_team.jsonl` |
| C4 | 插件 team 产物注册表同时包含 `'auth'` 与 `'export'`，独立验收 P1–P6 全过（子进程 unittest、importlib 探针、CLI、README） | `tests/test_polish.py::PluginScenarioTest`；`out/report_plugins.md` |
| C5 | 回归测试 26 项全部通过（约 33s） | `python -m unittest discover -s tests` → `Ran 26 tests ... OK` |
| C6 | 两个回放页均单文件、无残留占位符、内联脚本语法正确 | `out/replay.html`（约 185 KB）、`out/replay_plugins.html`（约 160 KB）；`node --check` 通过 |
| C7 | 团队奖励在所有参与成员间相同（含下场/替补成员）；无个人指标 | `tests/test_runtime.py::test_team_reward_is_shared_and_identical`；`tests/test_polish.py::DynamicSizeTest` |
| C8 | benchmark（2 场景 × 4 模式 × 种子 0/1/2）：知识库 团队 3/3、hub 0/3、消融 0/3；插件 四模式均 3/3（hub 9t/2153 最省，团队 12t/3553） | `out/benchmark.md` / `out/benchmark.json` |
| C9 | 停摆恢复：幽灵预约（`reserved_for="Z"`）下 t2 触发 `team.stall.detected` → `clear_stale_reservations` → 最终 6/6 通过；正常轨迹 `stalls=0` | `tests/test_polish.py::StallRecoveryTest` |
| C10 | 动态收缩：3 人 2 任务场景下空闲成员 B 在待办被覆盖后下场待命（`team.contract`），剩余 2 人完成验收；benchmark 真实轨迹中收缩 0 次、扩编 1 次（插件 team t9） | `tests/test_polish.py::DynamicSizeTest`；`out/report_plugins.json` |
| C11 | 模拟档位计费：插件 team `tokens_by_model = {sim-strong: 1962, sim-fast: 1306}`，加验收 400 = 总 tokens 3668 | `tests/test_polish.py::MixedModelTest`；`out/report_plugins.json` |
| C12 | 未调用任何模型 API；未创建 Git 仓库、未推送、未 Fork（`E:/hermes` 无 `.git`） | 本轮命令无网络模型调用；`git status` 报非仓库 |

## D. M2 接入点核实（v2.7.0，commit 0bca64a，只读）

> 复核方式：`gh api repos/anomalyco/opencode/git/trees/0bca64a…?recursive=1` 取树（18360 blob、truncated=false），按树路径 raw 取文件逐行核对；未运行任何构建、未调用模型 API、未做 Git 写操作。

| # | 结论 | 证据（文件:行 / 观测） |
|---|---|---|
| D1 | 跨会话通信在 v2.7.0 **已存在**：`opencode.session.create` / `opencode.session.prompt` 两个工具，后者用 `sessions.prompt({sessionID, text, delivery: queue?"queue":"steer", metadata:{sessionOrigin}})`，并配 `context/compaction/generate` 三个 hook 给跨会话消息插来源提示 | `packages/core/src/tool/plugin/cross-session.ts:20-191`（尤其 `:59-75, :160-191`）；权限动作 `opencode_session_create/prompt` `:118-119, :171-172` |
| D2 | `Session.prompt` 确切签名：`{sessionID, text, files?, agents?, skills?, metadata?, delivery?, id?, resume?}`；`delivery` 默认 `"steer"`，`resume:false` 只入队不唤醒；同 id 重放幂等，跨 session/类型冲突 | `core/src/session.ts:42-45, 244-248`；`session/session.ts:173-214`（默认 steer `:185`）；`session/prompt.ts:25-59`；`session/inbox.ts:166-226, 281-305` |
| D3 | `Session.synthetic({sessionID, id?, text, description?, metadata?, delivery?, resume?})` 默认 steer；`handoff` 工具即用它向主会话投递 | `core/src/session/synthetic.ts:16-51`；`tool/plugin/handoff.ts:37-65` |
| D4 | 建成员会话：`Session.create({id?,title?,agent?,model?,metadata?,permissions?,cwd?,location})`；`metadata` 是任意 JSON 记录；`list` 无 metadata 过滤；`subagent` 才用 `parentID` 且默认深度 2 限制、超深度会话被跨会话工具拒绝 | `core/src/session.ts:97-108, 148, 398`；`schema/src/session-metadata.ts:8`；`schema/src/session.ts:50-62, 97-135`；`tool/plugin/subagent.ts:162-163`；`session/subagent-depth.ts` |
| D5 | 团队状态可持久化在插件 KV（SQLite KV，键自动加 `plugin:<id hex>:` 前缀）；官方 `opencode.goal` 即 `ctx.storage + ctx.rpc + ctx.event.subscribe + ctx.session.hook("experimental.idle")` 范式；goal 按会话隔离、子会话/分叉不继承 | `core/src/plugin/host.ts:814-845`；`core/src/kv.ts`；`core/src/plugin/goal.ts:33-41, 66-82, 279-290, 354-403, 409-428`；`schema/src/goal.ts:28-32` |
| D6 | 插件 RPC 方法 HTTP 路径 `POST /api/rpc/:rpcID/:method`；插件事件类型固定 `rpc.<rpcID>.<name>`；`/api/event` 原生接纳 `rpc.*`（`isOpenCodeEvent` 判 `startsWith("rpc.")`）；SSE 4096 溢出、断线丢事件（volatile） | `protocol/src/groups/rpc.ts:14-22`；`core/src/rpc.ts:91-99, 191-195`；`protocol/src/groups/event.ts:15-22, 69-78, 93-94`；`server/src/event-feed.ts:43-92` |
| D7 | 权限：`Rule{action,resource,effect}`；`defaults→agent→session` 末条命中优先；`Session.create({permissions})` / `setPermissions`；工具用 `permission.assert({action, resources, ...Permission.invocation(ctx)})`；`explicitActions=["artifact_publish","handoff"]`；插件可 `ctx.permission.hook("evaluate")` | `schema/src/permission.ts:50-67`；`permission/policy.ts:84-126, 161-176`；`core/src/permission.ts:47-66, 179-206`；`cross-session.ts:118-132, 171-182`；`plugin/src/effect/permission.ts:7-19` |
| D8 | 工具注册：`ctx.tool.transform(editor => editor.add({name, description, input, output, options:{namespace, permission, codemode}, execute}))`；`effectiveName` = 命名空间点转下划线 + `_` + name（`namespace:"team"` → `team_observe`）；`Tool.Context` 含 `sessionID/agent/messageID/id/tool.call/cancel` | `plugin/src/README.md:149-164`；`core/src/tool/runtime.ts:463-470`；`schema/src/tool.ts:39-60, 74-90` |
| D9 | 内建插件注册位置：`packages/core/src/plugin/internal.ts` 的 `pre`/`post` 数组（`GoalPlugin.Plugin` 在 pre）；`guarded` 禁止移除的两个 id | `core/src/plugin/internal.ts` |
| D10 | workflow 实为 **28** 个（修正 M0 的 30）；`deploy*.yml` 在 `push: dev\|production` 触发但 job 带 `github.repository=='anomalyco/opencode'` 守卫；`release.yml` 为 `schedule(17 */6 * * *)`；`check*.yml` 仅对 `dev` 分支/PR 触发 | `.github/workflows/*.yml` 原文（本地解析触发器表） |
| D11 | 本轮未做 Git 写操作：`E:/hermes` 无 `.git`；`E:/hermes/opencode`、`C:/Users/faker/Documents/harmes` 不存在 | `git rev-parse --is-inside-work-tree`；目录检查 |

## E. v0.3.0-dev 插件原型（2026-12-29，本地假宿主，零模型调用，零 Git 写操作）

> 复核方式：以下命令均为本地执行；`gh api` 仅只读查询。未安装任何依赖。

| # | 结论 | 证据（命令 / 观测） |
|---|---|---|
| E1 | 上游基线未漂移：latest release 仍为 `v2.7.0`（published `2026-12-29T08:51:22Z`）；`commits/v2.7.0` 的 sha 为 `0bca64a044e2313bc4120aabb9b7eef995dcee1c` | `gh api repos/anomalyco/opencode/releases/latest --jq '.tag_name+" "+.published_at'`；`gh api repos/anomalyco/opencode/commits/v2.7.0 --jq '.sha'` |
| E2 | GitHub 账号 `Yuanixx`；`Yuanixx/harmes` 不存在（404），本轮未建库/Fork/推送 | `gh api user --jq .login`；`gh api repos/Yuanixx/harmes` → 404 |
| E3 | 本机 Node `v22.23.4` 可原生运行 TypeScript（类型擦除）与 `node --test`；**无 Bun、无 tsc**（未安装） | `node --version`；`bun --version` → not found；`tsc --version` → not found；`.tmp_ts` 冒烟 `node --test` 1/1 通过后删除 |
| E4 | 插件 7 个端到端用例全部通过（假宿主，约 0.27s） | `cd plugin && node --test test/*.test.ts` → `tests 7 · pass 7 · fail 0` |
| E5 | 插件注册 14 个 `team_*` 工具、7 个 RPC 方法（`create/get/list/observe/cancel/setGoal/tell`）、1 个事件 `rpc.harmes.team.event`；每队 2 个 KV 键（`teams/index`、`team/<id>`） | `plugin/test/plugin.test.ts` 用例 `create` 断言工具名集合；`plugin/src/core/rpc.ts`、`plugin/src/install.ts` |
| E6 | 建队 → 3 个独立根 Session（无 `parentID`、`metadata.harmes`）→ 每人 1 条 `steer` 简报（目标/4 条验收/约束/预算/工具）；`rpc.get` 可读 | 用例 `create` |
| E7 | 自主建任务/依赖门禁/认领/完成；自验被拒（`self_verify_forbidden`）；无证据 finding → `evidence_required`；无证据 challenge 在入参校验被拒；非作者带证据验证；全部验证 → `completed`、单一 `reward=1`、全员收到 `Team reward: 1.0` notice；SSE 事件 `seq` 严格递增且唯一并含 `team.completed` | 用例 `loop` |
| E8 | 交接 `team_handoff` 走 `permission.assert("harmes_team_handoff")`：拒绝时 owner 不变；放行后 owner 迁移且接手人收到 handoff 消息；`release` 使任务回到 `open`；非成员 Session → `not_a_team_member` | 用例 `handoff` |
| E9 | 预算熔断：`maxMessages:2` 时第 3 条被拒且**不计费**（`messagesSpent` 仍 2）、`status=budget_exhausted`、`reward=0`、全员被 `interrupt`、后续变更 `team_not_running`、`team_observe` 仍可读；`cancel` 级联且幂等；`setGoal` 版本 1→2 并通知全员 | 用例 `budget/cancel/goal` |
| E10 | 持久化恢复：把 KV 与 Session 复制到全新宿主后重新装配插件，`get` 读回 `running` 状态（任务归属、消息投递记录完整），并在新宿主上继续完成→验证→`completed`、`reward=1` | 用例 `persistence` |
| E11 | 并发一致性：3 成员并发建任务得 t1/t2/t3 不丢；2 人并发认领同一任务恰 1 人成功、另一人 `task_not_open`、owner 唯一；并发 2 消息 `messagesSpent=2`、`seq=[1,2]` | 用例 `concurrency`（`runtime.KeyedMutex` + `tx` 先读后写） |
| E12 | 通信不自动改任务状态：`propose/offer_help/request_help/challenge/broadcast/message` 只写消息；仅显式 `handoff` 改 owner | `plugin/src/core/runtime.ts` `sendLocked` 无任务写操作；对照任务书 §4.7 |
| E13 | 回归：Python v0.2 原型未改动，26 测试仍全部通过（约 33.9s）；`node --check plugin/src/entry.ts` 语法通过；6 个 core 模块可导入 | `python -m unittest discover -s tests` → `Ran 26 tests ... OK`；`node --check`；`node -e "import(...)"` |
| E14 | **未执行**：真实 OpenCode 内编译/运行、真实模型调用、GitHub Actions、原版回归。原因：无 Bun/tsc、无上游副本、付费模型未授权、仓库未授权 | 本轮命令记录；`git rev-parse` 仍非仓库 |
| E15 | 插件不读取任何环境变量/凭据；未写入 `.env`/密钥；未执行 `git init` | `plugin/src/**` 无 `process.env`/`Bun.env`；本轮命令仅只读 `gh` 与本地文件 |

## F. 自主决策与增量（2026-12-29 晚，仍零模型调用、零 Git 写操作）

| # | 结论 | 证据（命令 / 观测） |
|---|---|---|
| F1 | 4 个原本要问用户的工程决策已由开发 Agent 决定并落盘 | `docs/decisions/ADR-0001-distribution-form.md`、`ADR-0002-state-storage.md`、`ADR-0003-first-real-task.md`、`ADR-0004-v03-acceptance.md` |
| F2 | `team_observe` 支持 `afterSeq` 游标（只返回更新的消息，≤50 条）；RPC `observe` 同参 | 用例 `communication cost and reliability`：全量 `[1,2,3]`、`afterSeq:1` → `[2,3]`、`afterSeq:3` → `[]`；`callRpc("observe",{afterSeq:2})` → `[3]` |
| F3 | `team_message` / `team_broadcast` 的 `queue:true` 映射为 `delivery:"queue"` | 同用例断言收件箱 `delivery === "queue"` |
| F4 | 投递瞬时失败重试一次；两次失败记 `message.delivery_failed` 且消息仍保留 | 同用例：`failDeliveries=1` → `deliveries[0].ok===true` 且消息落入收件箱；`failDeliveries=2` → `ok===false`、error 含 `simulated delivery failure`、事件流含 `message.delivery_failed` |
| F5 | 插件用例增至 8 个且全绿；Python 回归未受影响（本轮未改 Python） | `cd plugin && node --test test/*.test.ts` → `tests 8 · pass 8 · fail 0`（约 0.3s） |
| F6 | 付费模型调用仍未发生（唯一保留给用户的闸门）；未建库/未 Fork/未推送 | 本轮无任何模型 SDK/HTTP 调用；`git rev-parse` 仍报非仓库 |

## G. 真实 Promise API 再核实 + 首任务工具链（2026-12-29 晚，零模型调用、零 Git 写操作）

| # | 结论 | 证据（命令 / 观测） |
|---|---|---|
| G1 | Promise Plugin API 入参按 v2.7.0 源码再核：`session.get({sessionID})`、`interrupt({sessionID, resume?})` 是对象入参；`create` 的 `location` 是 `Location.Ref={directory, workspaceID?}`；`Session.Info.tokens = TokenUsage.Info{input,output,reasoning,cache:{read,write}}`；`ctx.permission.assert` 存在；`ctx.event.subscribe({types,signal})` 返回 `AsyncIterable<{id,created,type,data}>` | 只读 GitHub MCP 读 `packages/plugin/src/promise/{plugin,session,event,rpc,tool,permission,storage}.ts`、`packages/schema/src/{token-usage,location,tool,rpc,session-inbox}.ts`、`packages/client/test/promise.test.ts`、`packages/core/src/plugin/goal.ts`；汇总 `docs/M2-promise-api-verified.md` P1–P16 |
| G2 | 修正 4 处会让真实宿主失效的假设：`session.get/interrupt` 对象入参；`location` 只传 Ref；`tokens` 五字段求和（含 `cache.read/write`）；假宿主同步为真实形状 | 用例 `host adapter...`：`createInputs[0].location` 深等于 `{directory:"/tmp/harmes-fake"}`；`tokensObserved===205`（100+50+10+40+5）；`sumTokens` 6 个形状断言 |
| G3 | 成员状态跟随会话事件：`session.execution.started`→working（`member.busy`）；`succeeded/failed/interrupted` 且无在手任务→available（`member.idle`）；`session.deleted`→offline 且 cancel 不再 interrupt 它；无关事件被过滤 | 用例 `host events...`（等待/轮询断言） |
| G4 | 暂停/恢复 + 审计：`pause` 使 status=paused、interrupt 全体、拒绝变更类工具、允许 setGoal；`resume` 通知全体并恢复；`cancel/setGoal/tell` 事件带 `actor` | 用例 `pause/resume and audit...`（含 `team.paused/team.resumed` data.actor、`tell` 的 message 事件 data.actor） |
| G5 | 插件用例 8→11 全绿；Python 26 仍全绿 | `cd plugin && node --test test/*.test.ts` → `tests 11 · pass 11 · fail 0`（约 0.4s）；`python -m unittest discover -s tests` → `Ran 26 tests ... OK` |
| G6 | 独立验收器（6 项 + 随机 nonce）对夹具 6/6 ACCEPTED；空目录 6 项全 FAIL；「自测过 + README 齐全但 CLI 硬编码」REJECTED（仅 automated_tests/readme 通过） | `node --test tools/first-task/*.test.ts` → `tests 5 · pass 5 · fail 0`；`out/first-task/dryrun/negative-acceptance.json` |
| G7 | 证据记录器输出 6 文件 bundle（state/events/messages/acceptance/evidence/SUMMARY），`schema=harmes.first-task.evidence.v1` | `out/first-task/dryrun/` 下 6 文件；用例 `record: the evidence bundle...` |
| G8 | 假宿主全链路演练：3 成员 → 3 任务（B 做 A 验、C 做 B 验、A 做 C 验）→ `completed/reward=1`；4 条消息（broadcast/finding/challenge/message）与 19 个事件；`tokensObserved=3930`（A1450+B1370+C1110）；验收 6/6；决策者为脚本、交付物为夹具拷贝（标注 dryrun，非 Live Verified） | `node tools/first-task/dryrun.ts` 输出；`out/first-task/dryrun/SUMMARY.md`、`evidence.json` |
| G9 | 首任务契约冻结为 ADR-0005：CLI 契约（kb.mjs/kb.py/kb.ts/kb.js/kb.cmd，add/list/search/delete）+ 6 项机器检查；`create-c.example.json` 通过 `createTeamSchema` 校验（6 验收、3 成员、200000、60） | `docs/decisions/ADR-0005-first-task-acceptance-contract.md`；`tools/first-task/contract.ts`；用例 `contract: the create payload...` |
| G10 | RUNBOOK 已写：模式 C 全步骤（create/get/accept/record）、A/B 对照边界、已知未执行项；**未执行**任何真实 RPC/模型调用 | `tools/first-task/RUNBOOK.md`（每个未执行命令均标 `[未执行]`） |
| G11 | 插件源码仍不读取任何环境变量/凭据；本轮无模型调用、无 Git 写操作 | `grep -rn "process.env\|Bun.env" plugin/src` → 无匹配；`git rev-parse` 仍非仓库 |

## H. 建库与真实宿主类型检查（2026-12-29 晚，经用户选择：新建 `Yuanixx/harmes`、public、`main`、验证载体选 GitHub Actions）

| # | 结论 | 证据 |
|---|---|---|
| H1 | 仓库已创建：`Yuanixx/harmes`（public，默认分支 `main`），`E:/hermes` 初始化 git 并推送；提交 `ad0f43e`（导入）、`379d0f7`（CI）与后续 CI 负向控制提交 | `gh repo create Yuanixx/harmes --public --source=. --remote=origin --push`；`git log --oneline`；`git remote -v` |
| H2 | 提交前凭据扫描：工作区与暂存文件无 GitHub token / OpenAI key / 私钥 / AWS key / Slack token / `api_key|secret|password` 命中；`.gitignore` 排除 `__pycache__/`、`node_modules/`、`.env*`、`*.pem`、`*.key`、`credentials.json`、`*.log` | Grep 扫描结果 `No matches found`；`.gitignore` 已提交 |
| H3 | 自建 CI `ci.yml` 两个任务：`repo`（Python 26 单测 + 插件 11 假宿主用例 + 首任务 5 用例 + dryrun + 证据包 artifact）；`host-compile`（按 commit `0bca64a` 克隆上游 → bun 1.4.4 → `bun install` → 把 `plugin/` 作为上游 workspace 包 `packages/harmes-plugin` → `tsc --noEmit`） | `.github/workflows/ci.yml`；run `52513338493` 两个 job 均 `✓`（repo 19s / host-compile 37s） |
| H4 | **本轮首次跨过「真实类型」门槛**：`tsc --noEmit` 在真实 `@opencode/plugin` 类型下通过（非假宿主类型）；类型检查范围可复核：`packages/harmes-plugin/src` 7 个文件 + 上游 `packages/plugin/src` 32 个文件，入口解析到 `packages/plugin/src/promise/index.ts` | run `52513607446` 日志：`tsc input files under packages/harmes-plugin/src: 7`；`under upstream packages/plugin/src: 32` |
| H5 | 负向控制：在插件源码临时注入 `export const neg: number = "not a number"`，同一 `tsc --noEmit` 报 `error TS2322: Type 'string' is not assignable to type 'number'` → 说明类型检查不是空跑 | 同 run 日志：`negative control rejected as expected: ... error TS2322`；临时文件已删除 |
| H6 | 仍未做：真实 OpenCode **运行时加载**（起真实服务/CLI 加载本地插件、创建 Session、tool/RPC 注册、KV/SSE 行为）、上游原版 build/test/typecheck 回归、真实模型调用 | 无对应执行记录；CI 只做了编译期类型检查 |
| H7 | 工具链小改：`plugin/tsconfig.json`（strict、Bundler、allowImportingTsExtensions、types bun）；`plugin/package.json` 增加 `peerDependencies.@opencode/plugin >= 2.7.0` | 两文件均在 `379d0f7` 提交 |

## I. 真实宿主加载、真实模型首跑与运行时缺陷修复（2026-12-29 晚，经用户授权：解除真实运行 + 付费区使用 DeepSeek）

环境：本机 `opencode` v2.7.0（`$USERPROFILE/.local/bin/opencode.cmd`），隔离的 `OPENCODE_CONFIG_DIR`/`XDG_*` 放在 `%TEMP%\harmes-live`（不在仓库内，含 API Key，不入 Git）；`opencode.json` 为 `plugins:["file:///E:/hermes/plugin"]` + 从用户本机配置复制的 providers；模型 `aihub/deepseek-v4.1-flash`（DeepSeek-V4.1-Flash-1214，用户称免费；仓库与证据中不含任何密钥）。

| # | 结论 | 证据 |
|---|---|---|
| I1 | **真实宿主加载成功，并暴露一个真缺陷**：首次 `opencode serve` 加载本地插件时，14 个 `team_*` 工具**全部被跳过**——`Skipping invalid tool registration ... error="Invalid tool definition team_observe: Schema vendor \"harmes\" does not support JSON Schema conversion"`（上游 `packages/core/src/tool/runtime.ts` `standardJsonSchema` 要求 `~standard.jsonSchema.input/output({target:"draft-2020-12"})`）；RPC 不受影响（上游 RPC 只用 `~standard.validate`） | 真实服务 `--print-logs` 日志（2026-12-29T11:4xZ） |
| I2 | **修复**：`plugin/src/core/schema.ts` 为 `S` 的全部 11 个构造器补齐 `~standard.jsonSchema.input/output`（`cloneJson` 每次返回新对象），并按 `docs/M2-promise-api-verified.md` P17 记录；修复后重启服务：日志 0 条 `Skipping invalid tool registration`，14/14 工具 `~standard` 键含 `jsonSchema`，`observe` 的 input 为 `{"type":"object","properties":{"afterSeq":{"type":"number"}},"required":[]}` | `plugin/src/core/schema.ts`；`plugin/test/plugin.test.ts` 第 12 个用例 |
| I3 | 真实服务 `GET /api/plugin` 中 `harmes.team` 状态 `active`；`POST /api/rpc/harmes.team/list` → 200 `{"teams":[]}`；`GET /api/agent` 仍为上游默认 7 个（Build/General/Explore/Compaction/Title/Summary/Plan），**插件不新增 agent、不改内置行为**；`harmes.team/create` 在真实宿主建出 3 个独立根 Session（`parentID:null`，`metadata.harmes={teamID,memberID,name,kind:"member"}`），KV 读回完整 `TeamState`，`GET /api/session/:id/inbox` 可见简报/消息，`pause`/`resume`/`cancel` 生效且 `actor` 入事件 | live 服务（127.0.0.1:4098）响应；`out/first-task/C/run-2/state.json` 的 `members[].sessionID` |
| I4 | **run-1（模式 C，真实 DeepSeek，预算 200000 tokens / 60 条消息）**：`team_wnlm9vpu`，38.2s 后 `budget_exhausted`（`reward=0`），`tokensObserved=211202`、`tokensSpent=65`、`messagesSpent=1`，任务 t1/t2 仍 open、无交付物；独立验收 0/6 REJECTED。原因：3 个成员会话都载入完整 system prompt + 工具定义，每轮对话的累计用量都计入 `tokensObserved`，预算被首条消息后的会话用量击穿 | `out/first-task/C/run-1/{state.json,acceptance.json,evidence/*}`（6 文件证据包） |
| I5 | **run-2（模式 C，真实 DeepSeek，预算 1000000 tokens / 200 条消息）**：`team_x1uao3ly`，`budget_exhausted`（`reward=0`），`tokensObserved=1247324`、`tokensSpent=714`、`messagesSpent=10`、事件 21（`team.created 1, team.bootstrapped 1, member.busy 3, message 10, task.created 4, task.claimed 1, budget.exhausted 1`）；任务 t1/t2/t3 open、t4 `claimed@A`。**但工作区已产出交付物**（`kb.mjs`、`package.json`、`README.md` 2041 字符、`tests/kb.test.mjs`、`tests/extra.test.mjs`、`verify/accept.mjs`、`.kb/store.json`），自带测试 `node --test tests/*.test.mjs` → `tests 12 · pass 12`，独立验收器 `accept.ts` → **ACCEPTED · 6/6**（8740 ms：storage / chinese_search / cli_roundtrip / automated_tests(`npm test`→exit 0) / no_hardcoded_data / readme），证据包在 `out/first-task/C/run-2/evidence/` | `out/first-task/C/run-2/{state.json,acceptance.json,evidence/*}`、`out/first-task/C/workspace/` |
| I6 | **验收器 Windows 缺陷修复**：`tools/first-task/accept.ts` 的 `runShell` 原来用 `cmd /d /s /c "\"npm test\""`，cmd 把带引号的整串当命令名 → `'"npm test"' 不是内部或外部命令`；改为 `spawnSync(commandLine,{shell:true,...})`，并在 `sandboxEnv` 保留 `PATH/PATHEXT/SystemRoot/WINDIR/COMSPEC`。修复后 `automated_tests` PASS，验收 6/6 稳定 | `tools/first-task/accept.ts`；run-2 acceptance 的 `checks[3].detail = "npm test → exit 0"` |
| I7 | **单 Agent 原版回归（真实 DeepSeek）**：在同一个已加载 Harmes 插件的 live 服务上，用普通 `POST /api/session`（无 `metadata.harmes`、`location=%TEMP%\harmes-baseline\work`）建一个普通会话并 `POST /api/session/:id/prompt` + `wait`：7.6s 结束（`outcome:"succeeded"`），2 条 assistant 消息，写出 `baseline.txt` = `OK\n`；累计用量 input 6788 + output 81 + reasoning 105 + cache.read 24320 = 31294 tokens。说明**加载插件后默认单 Agent 路径仍正常**（该 run 不是「无插件」对照，仅证明插件在场时单 Agent 未被破坏） | 会话 `ses_d3e4f1352ffeetq7Fmnt863WHv`；`%TEMP%\harmes-live\baseline-run.mjs` 输出 |
| I8 | 本轮测试：插件 `node --test test/*.test.ts` → **tests 12 · pass 12**（新增第 12 例：14 个工具都暴露 draft-2020-12 Standard JSON Schema）；首任务 `node --test tools/first-task/*.test.ts` → 5/5 | 本地运行结果 2026-12-29 |
| I9 | CI 增补并已跑绿（run `52517322743`，两 job success）：`host-compile` 在暂存 Harmes 插件**之前**先对 pristine pinned v2.7.0 跑上游自带插件/工具/RPC 测试（`packages/core/test/plugin/promise-tool.test.ts`、`plugin.test.ts`、`config/plugin-source.test.ts`、`plugin/module.test.ts`）→ `Ran 66 tests across 4 files. [3.34s]`（`66 pass · 0 fail`），且 `git status --porcelain` 为空；暂存并链接后断言上游 tracked 源码除 `bun.lock` 外零改动 → `no upstream tracked file modified; only packages/harmes-plugin was added`；`repo` job：Python 26 + 插件 12 + 首任务 5 + dryrun 全绿 | `.github/workflows/ci.yml`；run `52517322743` 日志 |
| I10 | **仍未做/未验证**：团队两轮均止于 `budget_exhausted`，**从未到达 `completed`、`reward=0`**（因此不是「真实模型团队任务完成」的闭环证据，只能算「真实模型团队产出 + 独立验收 6/6」）；A（单 Agent 本任务对照）/B（主 Agent + subagent）首任务未跑；`.opencode/skills/team-collaboration/SKILL.md` 是否被真实成员发现并读入未验证；成员 `member.idle` 事件在真实 run 中未出现；`tokensObserved` 是否把「每轮累计上下文」重复计费导致预算口径失真待设计决策 | 对应执行记录缺失 |

## J. Token Usage 语义核实、预算账本修复与 run-2 轨迹复核（2026-12-29 晚，零模型调用、零 Git 写操作）

> 复核基线：`anomalyco/opencode` v2.7.0 @ `0bca64a044e2313bc4120aabb9b7eef995dcee1c`；真实 run-2 的 SQLite 只读查询。
> 结论与决策见 `docs/decisions/ADR-0006-token-usage-ledger.md`。

| # | 结论 | 来源 / 复核方式 |
|---|---|---|
| J1 | `Session.Info.tokens` 是**会话生命周期累计值**：`SessionProjector.applyUsage` 对每次 `session.step.ended` / `step.failed`（带 usage）/ `session.usage.recorded`（title/compaction/generate）做 `tokens_x = tokens_x + value.tokens.x`；`info.ts::fromRow` 直接读回行 | 上游源码 `packages/core/src/session/projector.ts:97-108,1140-1141,1213-1229`；`session/info.ts`；`session/title.ts:83`、`compaction.ts:962`、`generate.ts:122-123` |
| J2 | 五字段互不重叠（`input` = `nonCachedInputTokens`，cache 读写单列），`TokenUsage.total()` 五者相加不重复；单步 `input` 是该步完整上下文，cache.read 占大头 | `packages/core/src/session/usage.ts:11-21`；`packages/schema/src/token-usage.ts`；真实 run-2 数据见 J4 |
| J3 | 累计值持久化在 SQLite `session_v2.tokens_*`（重启不丢）；revert 不减少 tokens/cost；删除会话删行；`session.usage.updated`（ephemeral、公开）在每步后发布累计 `{cost,tokens}`；`tokens` 是数量、`cost` 是 `Money.USD` | `projector.ts:113-137,1087-1092,1242-1272`；`packages/schema/src/session-event.ts:172-180,692`；`packages/schema/src/session.ts` |
| J4 | run-2（`team_x1uao3ly`）真实累计：A=558133（input 37769/output 5300/reasoning 9720/cache.read 505344）、B=264941、C=508061，合计 **1331135**；熔断瞬间 `tokensObserved=1247324`（差 84811 = 熔断后两个被中断步骤）；`cache.read` 占 90.5%。**旧算法 `max(tokensObserved, Σ 累计值)` 没有重复计数**：它等价于「相对基线 0 的团队累计总量」 | `%TEMP%/harmes-live/data/opencode/opencode.db` 的 `session_v2`（只读，Python sqlite3 URI `mode=ro`）；`out/first-task/C/run-2/state.json` |
| J5 | 真实根因：① 预算按含 cache.read 的累计 token 计量，200k/1M 对 3 个多步 Session 只够 ~38s/~172s；② `tokenBudget` 同时约束消息估算 `tokensSpent` 与真实 `tokensObserved`（量纲混用、展示为 `max(...)`）；③ 只在 `team_observe` 时同步（B/C 全程只 observe 1 次，A 第 2 次在 +38s 用掉 26%，直到 +171.9s 才再次 observe 熔断） | `out/first-task/C/run-2/state.json`（observe 时刻与 budget）；`plugin/src/core/runtime.ts`（旧 `syncObservedUsage/ensureBudget`，见 commit `02df93a`） |
| J6 | **实现**：`TeamMember.usage{baseline,lastObserved,tokensObserved}` + `TeamBudget.usage` 账本；`delta=max(0,current-lastObserved)`、`lastObserved=max(...)`；基线在建队时取（新会话=0，已有会话=当时累计值，读不到=首次可读时建立）；回退不产生负值/不冲销/记 `usage.rollback`；部分失败保留其他账本/记 `usage.sample_failed` 与 `lastError`，恢复记 `usage.sample_recovered`；旧状态保留旧总量为 `legacyObserved`、基线取首次读数、记 `usage.ledger_adopted`；`tokensSpent→messageUnits` 迁移记 `state.migrated`；`tokenBudget` 只约束 `tokensObserved`；`observe`/成员变更/`resume` 前结算 + 订阅 `session.usage.updated` 即时结算；`budget.exhausted` 事件带 `trigger/observed/budget` 与每成员账本快照 | `plugin/src/core/runtime.ts`、`types.ts`、`install.ts`、`tools.ts`；`docs/decisions/ADR-0006-token-usage-ledger.md` |
| J7 | **测试**：插件 `node --test test/*.test.ts` → **24 pass**（原 12 + `budget.test.ts` 12：单成员累计/多成员/回退/部分失败/延迟基线/已有会话基线/重启恢复/并发观察与熔断一次/变更触发熔断/估算与 tokenBudget 分离/旧状态兼容/`session.usage.updated` 事件）；首任务 5 pass；Python 26 pass；dryrun OK（`tokensObserved=3930`、7 文件证据包含 `usage-samples.jsonl`） | 本地 2026-12-29 运行结果 |
| J8 | **证据工具**：`record.ts` 新增 `usage-samples.jsonl`（逐条 `usage.sampled` 事件：`source/totalDelta/teamTokensObserved/members[observed,baseline,previous,delta,memberTokens]`）；`evidence.json` 增 `usage` 段；`SUMMARY.md` 预算行区分 observed tokens 与 messageUnits 并列出每成员账本 | `tools/first-task/record.ts`；`out/first-task/dryrun/usage-samples.jsonl` |
| J9 | **run-2 轨迹复核（只读）**：文件作者 = B（`kb.mjs`/`package.json`/`README.md`/`tests/kb.test.mjs`）与 C（`verify/accept.mjs`/`tests/extra.test.mjs`），A 只写临时目录并做独立验收（30/30）；`t1/t2/t3` 从未被 claim（全队 0 次 `team_complete`/`team_verify`，`team_claim` 仅 A 1 次 t4）；B/C 只在 +4.2/+5.5s observe 一次（当时任务表为空），任务创建不通知成员，之后两人再未 observe；t4 由 A claim 后 A 已完成验收却未 `team_complete`；消息投递延迟 0.6–16.6s 导致 m7 与 m6 交叉；`state.events` 只有 `member.busy`×3，无 `member.idle/member.offline`（`exhaust` 先把状态改成 `budget_exhausted`，`noteSessionEvent` 对非 running 团队直接 return；`interruptAll` 置 offline 但不发事件）；`.kb/store.json` 被验收器默认存储污染并进入 manifest；`accept.ts` 的 nonce 同时出现在文件名与正文，无法区分「正文命中」与「文件名命中」 | `out/first-task/C/run-2/state.json`、`out/first-task/C/workspace/*` mtime、`%TEMP%/harmes-live/data/opencode/opencode.db` 的 `session_message`/`session_part` |
| J10 | **本轮未执行**：任何真实模型调用；C 组 run-3 需要用户确认预算授权（见 `tools/first-task/RUNBOOK.md` §6）；CI 未推送（本地无 Git 写操作） | 本轮命令记录；`git status` 仅工作区修改 |
| J11 | **两项预算指标分开（ADR-0006 决定 6）**：① Token 安全上限 = `tokenBudget` 约束 `tokensObserved`（token 数量，不是货币；**包含 cache.read**；统计为每成员 Session 累计 tokens 相对建队基线的正增量之和）；② 费用上限**未启用**：run-1/run-2 全部 6 个成员会话、单 Agent 回归会话的 `session_v2.cost` 均为 `0.0`，`usage.record()` 优先 provider 上报（0 为权威）否则按目录价，aihub 自定义 provider 无价格表 → 0，无法区分「免费」与「未计价」。`evidence.json` 增 `usage.tokenSemantics{includesCacheRead:true, unit:"tokens (count, not currency)"}` 与 `usage.costControl{enforced:false, reason}`；brief/工具视图注明包含 cache reads、不是金额 | `%TEMP%/harmes-live/data/opencode/opencode.db` 只读查询；`usage.ts:34-62`；`tools/first-task/record.ts`；`plugin/src/core/runtime.ts`（`formatTeamBrief`）；`plugin/src/core/tools.ts`（`renderView`） |
| J12 | **真实宿主无模型验证（本地 stub provider，无真实模型/无外部 API）**：隔离配置 `%TEMP%/harmes-stub`（`plugins:["file:///E:/hermes/plugin"]`，provider `stub` baseURL `http://127.0.0.1:4199/v1`，`agents.build/title.model = stub/stub-model`），真实 `opencode v2.7.0 serve` 监听 4198，`/api/plugin` 中 `harmes.team` = active，stub 收到 8 次请求且全部为 `stub-model`（无其他 provider）。**team1**（`team_cxu3qnn4`，预算 50000，2 成员）：全程未调用 `observe`，仅靠宿主 `session.usage.updated` 即产生 `usage.sampled`×2（`source:"host-event"`，A 130、B 130，团队 260），事件序列 `team.created, team.bootstrapped, member.busy×2, usage.sampled×2, member.idle×2`；宿主 SQLite 两会话 tokens 均为 130，与账本一致。**team2**（`team_tni6gmal`，预算 100，2 成员）：A 首个事件 130 即熔断（`budget.exhausted`×1，`trigger:"observed_tokens"`，快照 A=130/B=0，`member.offline`×2，`reward=0`，成员 offline）；随后 2.5s 内迟到事件不改状态（events 8→8、tokens 130→130）；熔断后 `tell` 被拒且不落消息；`observe` RPC 返回 200 且账本冻结在 130。**发现并修复一个真实宿主 bug**：`observe` RPC 原报 `500 Expected JSON value at ["output"]`（view 显式输出 `undefined` 属性，真实 JSON 编码拒绝；假宿主不暴露），改为条件展开省略 undefined 后恢复 200。**熔断后漂移**：team2 的 B 在被中断后 in-flight 步骤仍完成，宿主 SQLite 最终 A+B=260，而冻结账本=130（与 run-2 的 84811 差同类），已写入 ADR-0006 限制。证据存于 `out/first-task/C/preflight-stub/`（team1/team2 state、team2 observe、stub 请求日志） | 本地真实 `opencode serve` 4198 + 本地 stub（`%TEMP%/harmes-stub`，不调用真实模型）；`out/first-task/C/preflight-stub/team1-state.json`、`team2-state.json`、`stub-requests.log`；宿主 SQLite `session_v2` 只读查询 |
| J13 | **闭环最小修复（ADR-0007）与回归**：任务创建向其他成员发 notice（不计消息预算、`metadata.harmes.taskID`）；成员寻址支持 id 或姓名（大小写不敏感；重名 `ambiguous_member`、未知 `member_not_found` 列出有效 id）；`interruptAll` 为每个成员发 `member.offline`；`team_claim`/`team_observe` 在持有 claimed 任务时提示 `team_complete → team_verify`；view 省略 undefined 属性（修复真实宿主 observe 500）。新增测试：重复/乱序 `session.usage.updated` 幂等且不伪造 `usage.rollback`、多成员并发事件账本一致、熔断后冻结/只中断一次/`member.offline`、姓名寻址与重名、任务创建通知、持有任务提示、view 无 undefined。**当前本地**：插件 `node --test test/*.test.ts` → **30 pass**（plugin 15 + budget 15）；首任务 5 pass；Python 26 pass；dryrun OK（`completed/reward=1`、`tokensObserved=3930/200000`、7 文件）；`node --check entry.ts` OK | `plugin/test/plugin.test.ts`、`plugin/test/budget.test.ts`、`docs/decisions/ADR-0007-closure-fixes.md`；本地 2026-12-29 运行结果 |
| J14 | **仍未执行**：真实模型调用（C 组 run-3 暂缓，等待预算授权与上限）；Git commit/push（因此本轮改动仍为本地测试通过，未过 CI）；A/B 对照；`accept.ts` nonce 断言与 `.kb/store.json` 污染问题仍留待单独决定 | `git status` 仅工作区改动；本轮无模型调用记录 |
| J15 | **CI 首次验证本轮预算账本 + 闭环修复（真实 `@opencode/plugin` 类型）**：分支 `fix/budget-closure`（commit `8c17717`，PR #1），CI run **`52524993274`** 两个 job 均 success：`repo`（Python 26、插件 30、first-task 5、dryrun、上传 dryrun 证据）；`host-compile`（pristine pinned v2.7.0 上游基线 66 pass；暂存插件后上游 tracked 源码零改动；`tsc --noEmit` 通过；负向控制 `error TS2322` 被拒；`tsc --noEmit --listFiles` 含 `packages/harmes-plugin/src/` ≥7 与上游 `packages/plugin/src/` ≥1）。`main` 未改动（仍 `02df93a`），PR 未合并。**第二批改动（commit `94d8a2d`）由 run `52526419987` 再次验证**：`repo`（Python 26、插件 30、first-task 6、small-tasks 4、两次 dryrun、上传两份证据）与 `host-compile`（tsc + 负向控制）均 success。证据：PR https://github.com/Yuanixx/harmes/pull/1 、`gh run view 52524993274` / `52526419987` | GitHub Actions runs `52524993274`、`52526419987`（2026-12-29T12:54–13:04Z） |
| J16 | **验收器沙箱隔离 + 正文 nonce（ADR-0008）**：`accept.ts` 将交付目录复制到临时 `deliverable/`（跳过 `.git/.kb/__pycache__/.pytest_cache/.mypy_cache`）后运行全部自带测试与 CLI 检查，`report.dir` 仍指原目录并新增 `isolated:true`；`nonce` 只写正文，文件名用独立随机 `fileTag`；`no_hardcoded_data` 断言「文件名不含 nonce」且「`search(nonce)` 命中 3 篇」。新增负向用例：把 fixture 搜索改为只匹配文件名 → `chinese_search` 与 `no_hardcoded_data` FAIL、`storage` 仍 PASS，且原交付目录不出现 `.kb`。本地：`first-task` 测试 **6/6**；dryrun 重跑 `completed/reward=1`、`tokensObserved=3930`、6/6 ACCEPTED、负向拒绝，交付目录仅 3 文件（`.kb/notes.json` 已删除）；run-2 真实交付物用新验收器复跑 **6/6 ACCEPTED（8633 ms）**，验收前后 `out/first-task/C/` 无变化 | `tools/first-task/accept.ts`、`first-task.test.ts`、`out/first-task/dryrun/acceptance.json`（`isolated:true`）；本地 2026-12-29 运行结果 |
| J17 | **P2 小型协作任务与无模型实验环境（ADR-0008）**：`tools/small-tasks/` 定义两个随机种子任务并由独立验收器判定：`independent_exploration`（三份数据文件各 1 条 `flag=1` 随机 code，合并写入 `answer.json`）与 `private_aggregation`（三条私有线索随机整数求和 + 词升序，任何单条/两条都不足）。FakeOpenCode 脚本成员 dry-run：**独立探索** 4 任务（t1–t3 每文件一人、t4 合并依赖前三）、3 条 `finding` 广播、`completed/reward=1`、验收 2/2 PASS、负向对照（只交 2 条）REJECTED；**私有汇总** A/C 各发 1 条消息给 B（共 2 条）、B 写答案、A 验证 t1、C 负责 t2、B 验证 t2、`completed/reward=1`、验收 3/3 PASS、负向对照（只用 A 的线索）REJECTED；两任务均 `tokensObserved=3660/50000`（模拟会话累计，A1160+B1470+C1030）、活跃成员 3/3、非作者验证 4/4 与 2/2；证据包 7 文件 + `negative-acceptance.json` + `workspace/` 在 `out/small-tasks/<task>/`（`evidence.json` 的 `result` 与 `collaboration` 分表）。`small-tasks` 测试 **4/4**。限制：脚本决策与写文件，无模型调用，**不是 Live Verified**；私有文件隔离目前只是任务约束，运行时未强制；`tokensObserved` 为模拟值 | `tools/small-tasks/{contracts,accept,record,run}.ts`、`small-tasks.test.ts`、`out/small-tasks/`；本地 2026-12-29 运行结果 |
| J18 | **仍未执行 / 未验证**：真实模型调用（C 组 run-3 暂缓，等待预算授权与上限）；A/B/C/D 匹配预算基线实验；消息已读/未读记录；Skill 发现/加载/版本记录（`skill.loaded`）；`session.execution.*` 与失败工具调用进入可复核轨迹；费用上限（aihub `cost` 恒 0）；PR #1 未合并，`main` 未改动。两批改动均已由 PR #1 的 CI 验证（run `52524993274` 与 `52526419987` 均 success） | 本轮无模型调用；`git status` 与 PR #1 |
| J19 | **真实宿主无模型预检（闭环 + 生命周期 + 工具暴露 + 重启持久化）**：`tools/preflight-stub/{run,stub-server,verify,persist}.mjs` 一键编排——隔离 `OPENCODE_CONFIG_DIR`/`XDG_*`、本地 OpenAI-compatible stub（固定 `"OK"` + usage 130；`[[call: tool {...}]]` 标记 → `tool_calls`）、真实 `opencode v2.7.0 serve`；**不调用真实模型/外部 API**。`verify.mjs` **29/29 PASS**：① `/api/plugin` 中 `harmes.team` active；② stub 收到的 OpenAI 请求 `tools` 含 **14/14** `team_*`（`missing=- extra=-`）；③ 闭环团队（A/B/C，50000/30）：真实 `team_create_task` 建 t1、t2（t2 依赖 t1），任务创建通知以 synthetic `kind:"notice"` 落 B/C 会话（带 `taskID`、不计消息预算 `messagesSpent=0`、不通知创建者 A）；B 真实 `team_claim` t1、`team_message {to:"Ada"}` 按姓名解析为 A（`to:["A"]`，返回 `Sent m1 to A.`），A 会话收到 `kind:"message"` synthetic 投递；B `team_complete` t1 → A `team_verify`（非作者）；C 认领 t2 → 完成 → B 验证；`completed/reward=1`、2 任务均非作者验证、事件含 `task.created/claimed/completed/verified` 与 `team.completed`；完成后 `team_create_task` 被拒 `team_not_running`，团队结构/消息/`messagesSpent` 不变、无新 `task.created`、`tokensObserved` 3770→4030（被拒调用本身仍是一次真实会话轮次，产生 260 tokens 记账）；④ 生命周期团队（A/B，50000/20）：`pause` 拒绝 `tell` 且不落消息、`resume` 恢复、`cancel` → `cancelled/reward=0` + `team.cancelled`×1 + `member.offline`×2 + 全员 offline + 后续 `tell` 被拒。**宿主在同一数据目录重启后** `persist.mjs` **5/5 PASS**：闭环与生命周期团队状态与重启前逐字节一致，恢复后仍为 `completed/reward=1` 与 `cancelled/reward=0/全员 offline`，三成员会话 synthetic 投递仍在（A3/B4/C4）。**观察**：真实宿主 `GET /api/session/:id/inbox` 不返回 synthetic 投递（恒为空数组），投递证据取自 `GET /api/session/:id/message` 中 `type:"synthetic"` 且带 `metadata.harmes` 的消息。证据：`out/first-task/C/preflight-stub-closure/`（`verify-summary.json`、`persistence-summary.json`、`closure-*`、`lifecycle-*`、`pre-restart-state.json`、`stub-requests.log`、`host-server.log`）；说明 `tools/preflight-stub/README.md`。限制：工具调用由 stub 脚本标记驱动，**不是真实模型决策**；不证明模型会自主协作（需 run-3）。**CI**：提交 `0ee2170`（PR #1）由 run **`52528040229`** 验证，`repo` 与 `host-compile` 均 success | `node tools/preflight-stub/run.mjs` 本地运行输出（2026-12-29）；`out/first-task/C/preflight-stub-closure/`；GitHub Actions run `52528040229` |
| J20 | **仍未执行 / 未验证**：真实模型调用（C 组 run-3 暂缓，等待预算授权与上限）；A/B/C/D 匹配预算基线实验；消息已读/未读记录；Skill 发现/加载/版本记录（`skill.loaded`）；`session.execution.*` 与失败工具调用进入可复核轨迹；费用上限（aihub `cost` 恒 0）；PR #1 未合并，`main` 未改动 | 本轮无模型调用；`git status` 与 PR #1 |
