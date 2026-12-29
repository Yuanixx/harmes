# Harmes 当前功能状态表

> 更新：2026-12-29 晚（第三轮：真实 OpenCode v2.7.0 运行时加载 + 真实 DeepSeek 首任务两轮 + 运行时缺陷修复 + 单 Agent 原版回归；第二轮：建库 `Yuanixx/harmes` + CI 两个任务全绿：真实 `@opencode/plugin` 类型下 tsc 通过 + 负向控制；首轮：API 再核实 + 插件修正 + 暂停/恢复/审计 + 首任务验收/证据/演练）
> 基线 `anomalyco/opencode` v2.7.0 @ `0bca64a`
> 状态定义（按任务书 §25）：`Planned` 已规划 · `Designed` 已完成设计 · `Simulated` 仅模拟验证 ·
> `Implemented` 已有正式代码 · `Unit Tested` 已过（本地）单测 · `Integrated` 已完成系统集成 ·
> `Live Verified` 已通过真实模型与真实任务 · `CI Passed` 已过云端 CI · `Blocked` 明确阻塞。
> **禁止把 `Simulated` 当 `Live Verified`；没有实际执行的格子填“未执行”。**

## 一、一句话结论

v0.2 的 Python 模拟器（26 测试、2 场景 × 4 模式 benchmark）保持不动；v0.3-dev 交付了 **OpenCode 插件形态的
Harmes 团队运行时**（TypeScript，零依赖，14 个 `team_*` 工具 + 9 个 RPC 方法 + KV 持久化 + SSE 事件），
并按 v2.7.0 源码再核实 Promise Plugin API、修正了 4 处会让真实宿主失效的入参与字段假设；
**首任务工具链**（独立验收器 6 项 + 证据记录器 + 假宿主全链路演练 + RUNBOOK）已就绪。
**已在 GitHub Actions 中对 pinned v2.7.0 的真实 `@opencode/plugin` 类型通过 `tsc --noEmit`（含负向控制），
插件单测/首任务单测/dryrun/上游基线测试也在 CI 跑绿；并已在真实 OpenCode v2.7.0 `serve` 中把本地插件加载为 `active`，
真实调 `aihub/deepseek-v4.1-flash` 跑了两轮模式 C 首任务：两轮均 `budget_exhausted`（`reward=0`，`tokensObserved` 211202 / 1247324），
第二轮产出交付物且独立验收 6/6 ACCEPTED；同一宿主上的普通单 Agent 会话仍正常。团队状态**尚未到达 `completed`**，A/B 对照未跑，未 Fork 上游。**

> 本轮关键发现与修复：真实宿主注册工具时要求 `~standard.jsonSchema`，缺失会使 14 个 `team_*` 工具全部被跳过 → 已在 `plugin/src/core/schema.ts` 补齐（EVIDENCE I1–I2）；`accept.ts` 的 Windows `npm test` 引号问题 → 已修（I6）。

## 二、基线、仓库与安全

| 能力 | 状态 | 证据 / 位置 |
|---|---|---|
| 上游最新版本与 Commit 核对 | 已完成（本轮复核） | `v2.7.0`；`commits/v2.7.0` → `0bca64a…`（`docs/EVIDENCE.md` A1–A2、E1） |
| 上游许可证 | 已完成 | MIT（`docs/M0-baseline.md`） |
| Promise Plugin API 签名再核实 | 完成（只读源码） | `docs/M2-promise-api-verified.md`（P1–P16 + 4 处修正） |
| GitHub Actions 审查 | CI 已运行（自建） | 自建 `.github/workflows/ci.yml` 的 `repo` + `host-compile` 全绿（EVIDENCE H3–H5）；上游 28 个 workflow 的启用/禁用清单见 `docs/M2-repo-prep.md`，**未在 Fork 上执行** |
| 目标仓库 / 默认分支 | 已建库 | `Yuanixx/harmes`（public，`main`），首提交 `ad0f43e`（EVIDENCE H1） |
| 本地 OpenCode 副本 / 构建基线 | **部分（云端）** | 未建本地副本、未装 Bun；真实类型检查由 CI 的 `host-compile` 按 commit `0bca64a` 克隆上游完成；**上游原版基线测试已加入 CI**（暂存插件前在 pristine 上游跑 `packages/core/test/plugin/promise-tool.test.ts`、`plugin.test.ts`、`config/plugin-source.test.ts`、`plugin/module.test.ts`，并断言 `git status --porcelain` 为空）；上游全量 `bun typecheck`/全量测试**仍未跑** |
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
| 统一预算（消息数 + 预算单位）与熔断 | Implemented + Unit Tested（假宿主） | `runtime.ensureBudget/exhaust`；`budget/cancel/goal` 断言第 3 条被拒且不计费、成员被 interrupt |
| 真实 token 用量读取 | Implemented + Unit Tested（假宿主）+ **真实宿主已读到** | `install.sumTokens` = `input+output+reasoning+cache.read+cache.write`；真实 run-1 `tokensObserved=211202`、run-2 `1247324`（EVIDENCE I4–I5）；**口径问题**：累计上下文字段逐轮相加，使预算被首轮大 system prompt 快速击穿（待设计决策） |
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
| 成员状态跟随真实会话事件（busy/idle/offline） | Implemented + Unit Tested（假宿主） | `runtime.noteSessionEvent` + `ctx.event.subscribe`；用例 `host events...`（started→working、succeeded→available、deleted→offline；持有任务时不误变 available） |
| 工程决策记录 | 已决定（ADR-0001..0005） | `docs/decisions/`（0005 = 首任务验收契约） |
| 通信不自动改状态（除显式 handoff） | Implemented | `propose/offer_help/request_help/challenge/broadcast` 只写消息 |
| 团队唯一收益（全部验证 → `reward=1`；取消/超预算 → 0） | Implemented + Unit Tested（假宿主） | `runtime.maybeComplete/exhaust/cancel`；用例 `loop` |
| 状态持久化（KV：`teams/index` + `team/<id>`） | Implemented + Unit Tested（假宿主） | `install.createKvStore`；用例 `persistence`（新宿主恢复并继续跑完） |
| 并发一致性（同队互斥、先读后写） | Implemented + Unit Tested（假宿主，**单进程**） | `runtime.KeyedMutex` + `tx`；用例 `concurrency` |
| 事件流（单调 seq、写状态 + SSE `rpc.harmes.team.event`） | Implemented + Unit Tested（假宿主） | `runtime.tx` + `install` 事件 sink；用例 `loop` |
| `team_*` 工具 14 个（namespace `team`） | Implemented + Unit Tested（假宿主） | `core/tools.ts`、`install.ts`；用例 `create` 断言有效名集合 |
| RPC 9 方法（`create/get/list/observe/cancel/setGoal/tell/pause/resume`） | Implemented + Unit Tested（假宿主） | `core/rpc.ts`、`install.ts`；各用例均经 `callRpc` |
| 入参校验（Standard Schema v1）与领域错误码 | Implemented + Unit Tested（假宿主）+ 真实宿主 | `core/schema.ts`、`tools.ts`、`runtime.TeamError`；用例 `validation`、`handoff` |
| Standard JSON Schema V1（工具注册必需） | Implemented + Unit Tested + **真实宿主验过** | `core/schema.ts` 的 `~standard.jsonSchema.input/output({target:"draft-2020-12"})`；缺它时真实宿主跳过 14 个工具（EVIDENCE I1），补齐后 0 条跳过（I2）；用例 `every team tool exposes Standard JSON Schema...` |
| 上游类型检查（真实 `@opencode/plugin` 类型） | **CI Passed** | `host-compile`：`tsc --noEmit` 通过 + 负向控制 `error TS2322`（EVIDENCE H4–H5） |
| 真实 OpenCode 内运行（加载/建队/工具/RPC/KV/事件） | **已加载并真实运行（Integrated）** | `harmes.team` `active`；真实建出 3 个独立根 Session；RPC `list` 200；`pause/resume/cancel` 生效；`/api/agent` 仍为默认 7 个（EVIDENCE I1–I3） |
| 插件测试 | **12/12 通过**（假宿主，约 0.36s） | `cd plugin && node --test test/*.test.ts` |

## 四、首任务工具链（`tools/first-task/`，离线准备）

| 能力 | 状态 | 证据 / 位置 |
|---|---|---|
| 冻结契约（目标 / 6 条验收 / 约束 / 3 成员 / 预算） | 完成（ADR-0005） | `contract.ts`、`docs/decisions/ADR-0005-first-task-acceptance-contract.md` |
| 建队载荷通过 RPC schema | 完成（测试） | `create-c.example.json`；用例 `contract: the create payload...` |
| 独立验收器 6 项（storage / chinese_search / cli_roundtrip / automated_tests / no_hardcoded_data / readme） | Implemented + Unit Tested + **真实交付物上通过** | `accept.ts`；对 `fixture/` 6/6 ACCEPTED；对真实 run-2 交付物 **6/6 ACCEPTED**（8740 ms，含 `npm test → exit 0`）；每次随机 12 位 hex nonce；Windows 下 `runShell` 已改 `spawnSync(cmdline,{shell:true})`（EVIDENCE I6） |
| 验收器负向控制 | 完成（测试） | 空目录 → 6 项全 FAIL；「自测过 + README 齐全但 CLI 硬编码」→ 仅 automated_tests/readme PASS，整体 REJECTED（`first-task.test.ts`） |
| 证据记录器（state/events/messages/acceptance/evidence/SUMMARY） | Implemented + Unit Tested | `record.ts`；`evidence.json` 的 `schema=harmes.first-task.evidence.v1`；支持 CLI 参数 `--state --acceptance --deliverable --out --mode --driver --models --run-id --note` |
| 假宿主全链路演练 | 完成（**dryrun，决策者是脚本**） | `node tools/first-task/dryrun.ts`：3 成员 → 3 任务（非作者验证）→ `completed/reward=1` → 4 消息/19 事件 → `tokensObserved=3930` → 验收 6/6 → 证据包在 `out/first-task/dryrun/` |
| 工具链测试 | **5/5 通过**（约 8s） | `node --test tools/first-task/*.test.ts` |
| 真实首跑 RUNBOOK | 已执行（模式 C 两轮；A/B 未执行） | `tools/first-task/RUNBOOK.md` 已记录实际命令、结果与遗留问题 |
| 真实模型首跑（A/B/C） | **C 已跑两轮（均 `budget_exhausted`）；A 仅普通单 Agent 回归；B 未跑** | C run-1：`tokensObserved=211202`、无交付物、验收 0/6；C run-2：`tokensObserved=1247324`、交付物验收 6/6、`reward=0`；单 Agent 普通会话 7.6s 成功（EVIDENCE I4–I7）；**没有任何一轮到达 `completed`**；A（同目标单 Agent）/B（主 Agent + subagent）对照与 transcript 导出未做 |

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
| M3 | 完整团队生命周期（PAUSED/RESUMING/VERIFYING 等状态机）、成员生命周期 | 部分：`paused ↔ running` 已实现（pause/resume RPC + 事件 + 测试）；成员 `busy/idle/offline` 由会话事件驱动；RESUMING/VERIFYING 等仍 Planned |
| M4 | 线程/回复/提及/延迟投递/消息合并去重过期 | Planned（v0.3 仅 11 种 performative + steer/queue + 游标） |
| M5 | 共享世界状态（事实/假设/争议/版本/幂等） | Planned（v0.2 仅模拟） |
| M6–M7 | 动态任务图、动态支援/交接（v0.3 仅显式 handoff）、动态协调者 | Planned（v0.2 模拟） |
| M8 | 文件租约落到真实写入路径、worktree 隔离、合并冲突 | Planned（v0.2 模拟租约） |
| M9 | 并发预算预留-结算、动态编队 | Planned（v0.2 模拟扩编/收缩） |
| M10 | 多模型混合编队（真实 Provider/模型系统） | Planned（会话创建已预留 `model` 透传） |
| M11 | 四层记忆、压缩后恢复、长期记忆失效条件 | Planned（v0.2 仅模拟策略记忆） |
| M12 | 故障注入、重试、崩溃恢复、停摆检测（真实异步版） | Planned |
| M13 | 独立验收器接入 OpenCode 侧、`PARTIAL_SUCCESS` 等结果分级 | 部分：独立验收器 6 项 + nonce + 负向控制已完成，且在真实 run-2 交付物上 6/6；尚未接进 OpenCode 侧、无结果分级 |
| M14 | CLI / TUI / 团队面板 / 事件回放 | Planned（真实运行只能经 HTTP RPC/KV 与证据包观察） |
| M15 | 真实模型 benchmark（A/B/C 及消融） | **部分**：仅 C 模式 2 轮真实 run（均 `budget_exhausted`）；A/B 对照、消融、多模型均未跑 |
| M16 | 自动复盘 + 改进行为验证 | Planned |
| M17 | 测试分层（并发/故障注入/回归） | 部分：插件 12 用例 + 工具链 5 用例 + v0.2 26 测试 + CI 上游基线（pristine 4 个上游测试文件）+ 真实单 Agent 回归 1 次；故障注入/持续真实集成测试 Planned |
| M18 | GitHub Actions 适配与 PR 拆分 | 部分：自建 CI 两任务已跑（含上游基线、构件补齐）；未 Fork、未对上游提 PR |

## 八、可复核命令

```bash
cd E:/hermes/plugin && node --test test/*.test.ts            # tests 12, pass 12
cd E:/hermes && node --test tools/first-task/*.test.ts       # tests 5, pass 5
cd E:/hermes && node tools/first-task/dryrun.ts              # dryrun OK · completed · reward=1 · ACCEPTED(6/6) · negative rejected
cd E:/hermes && python -m unittest discover -s tests         # Ran 26 tests, OK
cd E:/hermes && node --check plugin/src/entry.ts             # syntax OK
cd E:/hermes && node tools/first-task/accept.ts out/first-task/C/workspace --out acceptance.json   # 真实交付物：ACCEPTED 6/6
```

真实运行如何复现（本机）：`opencode serve --hostname 127.0.0.1 --port <p>` 前设置 `OPENCODE_CONFIG_DIR`（内含 `opencode.json` 的 `plugins:["file:///E:/hermes/plugin"]` 与 providers）与 `XDG_*` 隔离目录；再 `POST /api/rpc/harmes.team/create`、`POST /api/session/:id/prompt`、`GET /api/session/:id/message`。会话状态与产物见 `out/first-task/C/`；证据台账见 `docs/EVIDENCE.md` I 段。

## 九、遗留问题（真实运行暴露）

1. **预算口径**：`tokensObserved` 把每个成员会话每轮的累计用量（含 system prompt + 历史）都计入，3 个成员 + 多轮后迅速超 `tokenBudget`（200k 在 ~38s 内击穿，1M 在 10 条消息后击穿）。需决定：按 `tokensSpent` 增量计、或按上限截断、或把预算只约束消息数。
2. **团队从未 `completed`**：需要一次预算足够或口径修正后的真实 run 拿到 `reward=1` 闭环。
3. **A/B 对照未跑**、`SKILL.md` 发现未验证、成员状态 `member.idle` 真实事件未观测到。
4. **`bun typecheck`/全量上游测试**未在 CI 跑（只跑了 4 个上游插件/工具测试文件作为基线），也未 Fork 上游跑 28 个 workflow。
