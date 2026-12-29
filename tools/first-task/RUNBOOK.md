# 首任务 RUNBOOK（ADR-0003 / ADR-0005）

> 状态：离线演练通过（`dryrun.ts`）；**2026-12-29 已在真实 OpenCode v2.7.0 + `aihub/deepseek-v4.1-flash` 上执行模式 C 两轮**（见 §5，均为旧预算口径）。
> 模式 A（同目标单 Agent 对照）与 B（主 Agent + subagent）**尚未执行**；§5 只记录真的跑过的命令与结果，未执行项仍标 `[未执行]`。
> **预算账本已改为按成员增量（ADR-0006），闭环最小修复见 ADR-0007，消息已读回执见 ADR-0009，成员生命周期事件见 ADR-0010，v0.4 团队管理入口见 ADR-0011**：本地测试 41 + 5 + 4 通过；**真实宿主 + 本地 stub provider 无模型预检已通过（J12）**；**真实宿主无模型预检（闭环/生命周期/工具暴露/重启持久化/未读已读/成员事件与初始任务/管理入口与结果回传/文件锁/唤醒治理/Skills 发现）verify 63/63 + persist 7/7 通过（J19、J21、J24、J25，`node tools/preflight-stub/run.mjs`）**；
> C 组 run-3 复跑步骤与授权闸门见 §6，状态 `[未执行 / 等待预算授权]`（费用上限未启用：aihub `cost` 恒为 0，见 ADR-0006 决定 6）。

## 0. 冻结的契约

- 目标、6 条验收标准、约束、3 名成员、预算：`contract.ts`（`OBJECTIVE` / `ACCEPTANCE` / `CONSTRAINTS` / `BUDGET`）。
- 建队载荷：`create-c.example.json`（由 `buildCreatePayload()` 生成，已被 `first-task.test.ts` 验证能通过 `createTeamSchema`）。
- 交付契约：交付目录根部有 `kb.mjs` / `kb.py` / `kb.ts` / `kb.js` / `kb.cmd` 之一，
  支持 `add <file>`、`list`、`search <query>`、`delete <file>`。

## 1. 前置（开闸后才做）

1. **仓库闸门**：按 ADR-0001，插件以 `packages/core/src/plugin/harmes.ts`（+ `harmes/` 目录）落盘并在
   `packages/core/src/plugin/internal.ts` 注册；在真实 checkout 内跑 `bun typecheck` 与上游测试。
   外部加载备选（**2026-12-29 已实测可用**）：`opencode.json` 的字段是 `plugins`（复数），取值 `"file:///E:/hermes/plugin"`，
   由 `packages/plugin/src/source.ts` 的 `localSource()` 解析；`{ package, options }` 对象形态在本版本未验证。
2. **费用闸门**：用户明确授权真实模型调用及预算上限（本任务按 ADR-0003：`tokenBudget=200000`、`maxMessages=60`；
   实测该预算在 3 成员 DeepSeek 下 ~38s 内被 `tokensObserved` 击穿，见 §5）。
3. OpenCode 服务在本机启动（默认端口以实际为准），三组模式各用**独立空工作区**：
   `out/first-task/A/workspace`、`out/first-task/B/workspace`、`out/first-task/C/workspace`。
   把 `.opencode/skills/team-collaboration/SKILL.md` 复制进每个工作区的 `.opencode/skills/team-collaboration/`
   （或装到 OpenCode 全局 skills 目录 `<configDir>/skills/`），让成员能读到协作协议——**Skills 发现路径已在真实宿主验证**（`GET /api/skill` 返回全局 `<configDir>/skills/` 与项目 `.opencode/skills/`，EVIDENCE J25）；但**成员模型是否实际读入并遵循 Skill 仍未验证**（需真实模型 run）；
   简报（`formatTeamBrief`）本身已写明工具、规则与验收，skill 是补充而非唯一依赖。
4. 三组使用**同一模型**（OpenCode 当前默认 agent 模型，不切换 Provider）。
5. 确认 `.opencode` 里没有把 fixture 或本仓库的答案泄漏进工作区（工作区应是空目录 + 仅 skill）。

## 2. 模式 C：Harmes 团队（主验收）

```bash
# 2.1 建队（[未执行]；RPC 通道：POST /api/rpc/harmes.team/create，body 为 { "input": <载荷> }，响应为 { "output": ... }）
#     协议依据：packages/protocol/src/groups/rpc.ts（路径 :rpcID/:method，payload { input? }，success { output? }，另有 LocationQuery）
#     载荷见 create-c.example.json；members 里的 model 字段不填 = 使用默认模型
curl -sS -X POST "$OPENCODE/api/rpc/harmes.team/create" \
  -H 'content-type: application/json' \
  --data-binary "{\"input\": $(cat tools/first-task/create-c.example.json)}"
# 若宿主要求带 location 查询参数（LocationQuery），按真实服务文档补上；本轮未在真实服务上执行。

# 2.2 等待团队结束（[未执行]）：轮询 get，直到 status ∈ {completed, cancelled, budget_exhausted, failed}
curl -sS -X POST "$OPENCODE/api/rpc/harmes.team/get" \
  -H 'content-type: application/json' --data-binary '{"input":{"teamID":"<team_...>"}}'

# 2.3 人工干预（可选，均有 actor 审计字段）
#   pause  {"input":{"teamID":"...","reason":"...","actor":"cli:me"}}
#   resume {"input":{"teamID":"...","actor":"cli:me"}}
#   tell   {"input":{"teamID":"...","to":"A","text":"...","actor":"cli:me"}}
#   setGoal{"input":{"teamID":"...","objective":"...","actor":"cli:me"}}
#   cancel {"input":{"teamID":"...","reason":"...","actor":"cli:me"}}
```

把 2.2 返回的团队状态存为 `out/first-task/C/state.json`，然后：

```bash
# 2.4 独立验收（成员不可改；每次随机 nonce）
node tools/first-task/accept.ts out/first-task/C/workspace --out out/first-task/C/acceptance.json

# 2.5 证据包（state.json / events.jsonl / messages.jsonl / usage-samples.jsonl / acceptance.json / evidence.json / SUMMARY.md 共 7 文件）
#     usage-samples.jsonl 来自 state.events 里的 usage.sampled 事件（seq / at / totalDelta / teamTokensObserved / tokenBudget / members[]）
#     evidence.json 新增 usage 段（mode: "delta-v1" | "legacy"、baseline/lastObserved/tokensObserved、samples、members[].usage）与 budget.messageUnits
node tools/first-task/record.ts \
  --state out/first-task/C/run-3/state.json \
  --acceptance out/first-task/C/run-3/acceptance.json \
  --deliverable out/first-task/C/run-3/workspace \
  --out out/first-task/C/run-3/evidence \
  --mode C --run-id run-3 --driver "OpenCode + default model + Harmes team plugin" \
  --models '[{"providerID":"aihub","modelID":"deepseek-v4.1-flash"}]'
```

**停止条件 / 超时**：团队长时间无进展时按 ADR-0003 预算与 `maxMessages` 熔断，或人工 `pause`/`cancel`；
无论结果如何都要落盘 `state.json` 与验收报告（失败也是证据）。

## 3. 模式 A / B（对照）

- **A**：单个 OpenCode 会话，把 `contract.ts` 的 `OBJECTIVE` + `ACCEPTANCE` + `CONSTRAINTS` 原文作为提示词，
  在 `out/first-task/A/workspace` 里直接完成；**B**：主 Agent + subagent（OpenCode 原生 `task`/subagent），同提示词。
- 两组完成后同样用 `accept.ts` 验收（文件写到各自目录的 `acceptance.json`）。
- **未完成项（诚实标注）**：A/B 的 `state.json` 是 Harmes 团队状态，不适用于单 Agent 运行；
  A/B 的会话 transcript / token 用量的自动导出脚本**尚未实现，也未在真实 OpenCode 上验证**（需要真实宿主与
  `experimental.session.log` / `Session.Info` 的实际字段）。在补齐前，A/B 的对照只能先保留 OpenCode 自身日志 +
  `acceptance.json`，汇总对比表待补。

## 4. 已知边界

- 插件的真实宿主路径（`session.create/get/synthetic/interrupt`、`event.subscribe`、`ctx.rpc`、`ctx.storage`）
  已按 v2.7.0 源码核对签名（`docs/M2-promise-api-verified.md`），但**尚未在真实 OpenCode 内编译/运行**。
- `dryrun.ts` 验证的是「建队 → 工具 → 验收 → 证据包」这条链路，**决策者是脚本**，不是模型能力证据。
- 验收器只识别约定的入口与测试运行器；交付物若用其它语言/构建系统需先扩 `accept.ts`（不要临时放宽验收标准）。

## 5. 实际执行记录（2026-12-29，用户授权后）

环境：本机 `opencode` v2.7.0 `serve --hostname 127.0.0.1 --port <p>`；`OPENCODE_CONFIG_DIR` 与 `XDG_*` 指向 `%TEMP%\harmes-live`（隔离目录，含 API Key，不入 Git）；
`opencode.json`：`plugins: ["file:///E:/hermes/plugin"]` + `providers.aihub`（`deepseek-v4.1-flash`，`baseURL https://aihub.dog/v1`）。
cwd = `out/first-task/C/workspace`（先放 `.opencode/skills/team-collaboration/SKILL.md`）。

| 步骤 | 实际做法 | 结果 |
|---|---|---|
| 加载插件 | `GET /api/plugin`；`POST /api/rpc/harmes.team/list` | `harmes.team` = `active`；`list` → `{"teams":[]}` HTTP 200。首次加载曾因缺 Standard JSON Schema 跳过 14 个 `team_*`，补齐 `schema.ts` 后 0 条跳过（EVIDENCE I1–I2） |
| 建队 | `POST /api/rpc/harmes.team/create`，body `{ input: <create-c.example.json 形状但成员 model 填 aihub/deepseek-v4.1-flash> }` | run-1 `team_wnlm9vpu`，run-2 `team_x1uao3ly`；各建 3 个独立根 Session（`parentID:null`、`metadata.harmes`） |
| 轮询 | 请求 `harmes.team/get` 直到 `status ∈ {completed, cancelled, budget_exhausted, failed}` | 两轮均停在 `budget_exhausted`（`reward=0`）：run-1 预算 200000/60 → `tokensObserved=211202`、`messagesSpent=1`、38.2s；run-2 预算 1000000/200 → `tokensObserved=1247324`、`messagesSpent=10`、21 事件（`team.created 1 / team.bootstrapped 1 / member.busy 3 / message 10 / task.created 4 / task.claimed 1 / budget.exhausted 1`） |
| 验收 | `node tools/first-task/accept.ts out/first-task/C/workspace --out out/first-task/C/run-2/acceptance.json` | run-1 0/6 REJECTED（无交付物）；**run-2 ACCEPTED 6/6（8740 ms，`npm test → exit 0`）**；需先修 `accept.ts` 的 Windows `runShell` 引号问题（EVIDENCE I6） |
| 证据 | `node tools/first-task/record.ts --state … --acceptance … --deliverable … --out out/first-task/C/run-N/evidence --mode C --run-id … --driver … --models '[{"providerID":"aihub","modelID":"deepseek-v4.1-flash"}]' --note …` | `out/first-task/C/run-1/evidence/`、`run-2/evidence/` 各 6 文件（state/events/messages/acceptance/evidence/SUMMARY） |
| 原版单 Agent 回归 | 同一服务上 `POST /api/session`（无 `metadata.harmes`、`location=%TEMP%\harmes-baseline\work`、model aihub/deepseek）→ `POST /api/session/:id/prompt` → `POST /api/experimental/session/:id/wait` | 7.6s `succeeded`；2 条 assistant；写出 `baseline.txt`=`OK\n`；累计 31294 tokens；`/api/agent` 仍为默认 7 个（EVIDENCE I7） |
| A / B 对照 | — | **[未执行]**：A（同目标单 Agent）未跑；B（主 Agent + subagent）未跑；A/B transcript/token 导出脚本仍未实现 |

**遗留**：① 团队从未 `completed`，直接原因是旧预算口径按三会话累计 token（含 cache.read，占 90.5%）之和计量且只在 observe 时结算，run-2 在 10 条消息内击穿 1M 预算；账本已按 ADR-0006 改为按成员增量并在 `session.usage.updated` / 变更前同步，**run-3 尚未验证**；
② 成员是否读入 `SKILL.md` 未验证；
③ `session.get` 的 `tokens` 是否含 title/compaction 等辅助调用未拆分（源码显示 title/generate/compaction 的 usage 也累加进同一 `Session.Info.tokens`，因此账本会把它们计入，无法单独排除）；
④ 未观测到 `member.idle` 真实事件；`session.execution.*` 不进入 state.events（只在宿主事件流中可见）；
⑤ run-2 协作复核（`docs/EVIDENCE.md` J9）：`t1/t2/t3` 从未被 claim、`t4` 被 A claim 后验收已通过却未 `team_complete`，全队 0 次 `team_complete`/`team_verify`；预算修复不解决协作闭环问题。

## 6. C 组 run-3 复跑准备（[未执行 / 等待预算授权]）

> 状态：`Blocked` —— 预算账本改动已 `Implemented / Unit Tested`，但**授权状态不明确**（任务书要求此时停止所有新模型调用）。
> 未获明确授权前**不得**启动任何新模型会话；下列步骤仅在用户明确「授权 + 上限 + 模型未变」后执行。

### 6.1 启动前闸门（缺一不启动）

1. **预算修复全绿**：`cd plugin && node --test test/*.test.ts` 41 pass（plugin 26 + budget 15）；`node --test tools/first-task/*.test.ts` 6 pass；`node --test tools/small-tasks/*.test.ts` 4 pass；`python -m unittest discover -s tests` 26 pass；`node tools/first-task/dryrun.ts` OK；`node tools/small-tasks/run.ts` 两任务 OK；`node tools/skills/sync.mjs --check` OK；`node --check plugin/src/entry.ts` OK。
   **无模型预检**（真实宿主 + 本地 stub provider，无真实模型/外部 API）：`session.usage.updated` 无需 observe 即结算、熔断一次、`member.offline`、2.5s 迟到事件冻结、`observe` RPC 200（EVIDENCE J12，证据 `out/first-task/C/preflight-stub/`）；一键编排 `node tools/preflight-stub/run.mjs` 覆盖插件 active、23/23 `team_*` 工具暴露、闭环（通知/认领/姓名寻址/投递/完成/非作者验证/`completed`+`reward=1`/完成后拒绝且状态不变）、消息未读/已读回执（`markRead:true` → `reads` + `message.read`，ADR-0009）、成员生命周期事件（`member.busy`/`member.idle(task_completed/team_completed)`/`member.interrupted`/`member.resumed`，ADR-0010）、初始任务 `task.created` 与通知、生命周期（pause/resume/cancel）、v0.4 管理入口（普通会话 `team_create`/权限/防递归/上限/文件锁/结果回传/`team_result`/取消回传，ADR-0011）、Skills 发现路径与重启持久化：verify 63/63 + persist 7/7（EVIDENCE J19、J21、J24、J25，证据 `out/first-task/C/preflight-stub-closure/`）。
   **验收器隔离**：`accept.ts` 在临时副本内运行（不写原交付目录），nonce 只写正文（ADR-0008、EVIDENCE J16）；run-2 交付物复跑仍 6/6。
   **CI 闸门**：PR #1（`fix/budget-closure`）四批改动均已验证——run `52524993274`（`8c17717`）、run `52526419987`（`94d8a2d`）、run `52528040229`（`0ee2170`，真实宿主无模型预检）与 run `52535611847`（`78ee039`，消息已读回执）的 `repo` 与 `host-compile`（真实 `@opencode/plugin` 类型 `tsc --noEmit` + 负向控制）均 pass（EVIDENCE J15、J19、J21）；PR #1 已合入 `main`（merge commit `090e9d3`），合并后 `main` CI run `52536149058` 两 job success（EVIDENCE J23）；第十一轮成员生命周期事件（commit `cbb87d5`）由 `main` run `52545442567` 验证两 job success（EVIDENCE J24）；第十二轮 v0.4（ADR-0011，commit `76e1fad` / `0b04e00`）由 `main` run `52554707251` 验证两 job success（EVIDENCE J25）。
2. **预算授权明确**：用户明确本轮允许真实模型调用，并给出**修正后语义下的有限上限**（`tokenBudget` = 增量 observed tokens 上限，**包含 cache.read**；`maxMessages` = 消息条数上限）。
   不因 run-1/run-2 失败自动扩大；不无限追加；预算耗尽即停，不自动开第二轮。**费用上限未启用**（aihub `cost` 恒 0，不能作为计费依据）；若用户要求按金额控制，需先提供可靠价格/计费数据，另立 `costBudget`（USD）方案。
3. **Provider / 模型未变**：仍为 `aihub/deepseek-v4.1-flash`（`opencode.json` 的 `providers.aihub`，隔离配置目录 `%TEMP%\harmes-live`）；不得调用新 Provider 或切换模型。
4. **契约未变**：`contract.ts` 的 `OBJECTIVE / ACCEPTANCE / CONSTRAINTS / MEMBER_SPECS` 保持 ADR-0003 / ADR-0005 原值；`accept.ts` 标准不放宽。
5. **新目录干净**：`out/first-task/C/run-3/workspace` 为新建空目录（仅放 `.opencode/skills/team-collaboration/SKILL.md`），若 `run-3` 已存在取下一个可用编号；不覆盖 run-1 / run-2 任何文件；不读取 dry-run fixture 或旧交付物。
6. **无隐藏会话**：3 名成员各自一个独立根 Session（`parentID:null`），不额外开模型会话；独立验收器不调用模型。
7. **可安全中止**：RPC `pause` / `cancel` 可用，`OPENCODE` 服务为刚启动的新进程，确认 `/api/plugin` 中 `harmes.team` 为 `active` 且加载的是**本轮修改后的插件代码**。

### 6.2 执行与记录

```bash
# 6.2.1 新目录 + skill
mkdir -p out/first-task/C/run-3/workspace/.opencode/skills/team-collaboration
cp .opencode/skills/team-collaboration/SKILL.md out/first-task/C/run-3/workspace/.opencode/skills/team-collaboration/

# 6.2.2 启动（或复用已运行）隔离的 OpenCode 服务，cwd = out/first-task/C/run-3/workspace
# 6.2.3 create：members 显式 model=aihub/deepseek-v4.1-flash，tokenBudget / maxMessages 取用户本轮授权值
#       记录：teamID、3 个 sessionID、模型 ID、起止时间
# 6.2.4 轮询 get，直到 status ∈ {completed, cancelled, budget_exhausted, failed}
#       每次 poll 同时落一份 usage 采样（state.budget.usage / members[].usage）
# 6.2.5 无论结果：保存 state.json → accept.ts 独立验收 → record.ts 生成 7 文件证据包
node tools/first-task/accept.ts out/first-task/C/run-3/workspace --out out/first-task/C/run-3/acceptance.json
node tools/first-task/record.ts --state out/first-task/C/run-3/state.json \
  --acceptance out/first-task/C/run-3/acceptance.json --deliverable out/first-task/C/run-3/workspace \
  --out out/first-task/C/run-3/evidence --mode C --run-id run-3 \
  --driver "OpenCode + aihub/deepseek-v4.1-flash + Harmes team plugin" \
  --models '[{"providerID":"aihub","modelID":"deepseek-v4.1-flash"}]'
```

### 6.3 复跑后必须回答

- 账本：各成员 `baseline / lastObserved / tokensObserved`、每次 `usage.sampled` 的 `totalDelta`、团队累计是否等于各成员增量之和、有无 `usage.rollback / sample_failed`、`budget.exhausted` 的 `trigger` 与快照。
- 分离：`budget.tokensObserved`（真实增量）与 `budget.messageUnits`（估算审计）不得混写；不得把 token 数量写成金额。
- 协作：是否有 ≥2 名成员实质贡献交付物、是否存在重复实现/竞争、消息是否改变计划、是否有非作者验证、任务状态与文件是否一致、`t1/t2/t3` 是否被 claim、是否出现 `team_complete` / `team_verify`。
- 结论口径：仅当团队真实达到 `completed`（任务非空且全部 `verified`）且独立验收通过，才写「闭环成功 / `reward=1`」；交付物 6/6 但团队未完成，只能写「交付物通过验收 / 团队协作闭环未通过」，且 `budget_exhausted` 不得改写成 `completed`。
- 熔断即停：不自动提高预算、不立即新开第二次模型运行；保存证据、分析消耗轨迹、独立验收已有交付物，验收结果与团队状态分别报告。

### 6.4 已知限制（复跑前须知）

- 预算计量的是**会话累计 usage 的增量**，含 `cache.read`（run-2 实测约 90.5%）与 title/compaction 等辅助调用，不等于「新内容 token」；不是金额。
- **费用上限未启用**：aihub 的 `session_v2.cost` 恒为 0.0（run-1/run-2/stub 均如此），不能区分免费与未计价；报告不得把 token 折算成货币。
- 子会话（subagent）用量不计入成员根会话；若模型自行开 subagent，实际消耗会高于账本。
- `session.usage.updated` 是 ephemeral 事件，断线可能丢；仍有 observe / 变更前同步 / resume 兜底；重复/乱序事件按幂等/stale 处理。
- **熔断后冻结**：`budget_exhausted` 后账本不再变化（`observe`/迟到事件均忽略），但被中断的 in-flight 步骤仍可能增加宿主 Session 累计（run-2 差 84811；stub 实测 130 vs 260）；复核以 `budget.exhausted` 快照为准并另查宿主会话。
- 证据包记录 `state.events`，而 `session.execution.*` 与工具调用明细不在其中；工具调用需从 OpenCode 的 SQLite（`%TEMP%/harmes-live/data/opencode/opencode.db` 的 `session_message` / `session_part`）只读复核。
- 互斥锁是进程内的；单服务进程下有效，多进程共用同一 KV 不保证。
- 闭环最小修复（ADR-0007：任务创建通知、id/姓名寻址、`member.offline`、持有任务提示）只在假宿主与 stub 宿主验证机制生效，是否改变真实模型行为需 run-3 验证。
- 验收器已修（ADR-0008、J16）：检查在临时副本内运行，不写原交付目录；nonce 只写正文，只按文件名匹配的实现会被拒。run-2 交付物复跑 6/6（8633 ms）。
- 文档与代码状态标注：预算账本、闭环修复、管理入口与结果回传为 `Implemented / Unit Tested / Real-host stub-verified`；两批改动均已 `CI Passed`（run `52524993274` 与 `52526419987`，PR #1），v0.4 的 CI 由 run `52554707251` 验证两 job success；`Live Verified` 需 run-3 之后才能写。
