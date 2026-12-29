# Harmes —— 基于 OpenCode 的自主协作式多 Agent 团队运行时（原型 v0.2 + 插件原型 v0.3.0-dev）

> 给 Agent 一支队伍、一个共同目标、必要的资源和行动权限，让它们自己决定如何取得胜利。
> 用户负责定义胜利，团队负责寻找取得胜利的方法。

本仓库当前状态：
- **`harmes/`（Python，v0.2）**：团队运行时的模拟原型 + 两个真实场景 + benchmark + 交互回放（26 测试全绿）。
- **`plugin/`（TypeScript，v0.3.0-dev）**：按 v2.7.0 已核实的 Promise Plugin API 实现的 **OpenCode 插件形态团队运行时**
  （14 个 `team_*` 工具、9 个 RPC 方法、KV 持久化、SSE 事件、统一预算/取消/暂停恢复、会话事件驱动的成员状态），
  在本地假宿主上 12 个端到端用例全绿；并已在真实 OpenCode v2.7.0 运行时加载为 `active` 插件、真实调过 DeepSeek 跑首任务（见下「真实运行结果」）。真实 API 入参形状已按源码再核对（`docs/M2-promise-api-verified.md`）。
- **`tools/first-task/`（TypeScript，零依赖）**：首任务的独立验收器（6 项检查 + 随机 nonce）、证据记录器、
  假宿主全链路演练 `dryrun.ts`（产物在 `out/first-task/dryrun/`），以及开闸后真实首跑的 `RUNBOOK.md`。
- 仓库：`Yuanixx/harmes`（public，`main`）；未 Fork / 未改上游源码。GitHub Actions `ci`：`repo`（Python 26 + 插件 12 + 首任务 5 + dryrun）与
  `host-compile`（按 commit `0bca64a` 克隆上游 → pristine 上游自带插件/工具测试基线 66 pass / 0 fail → 暂存本插件 → 在真实 `@opencode/plugin` 类型下 `tsc --noEmit`（带负向控制）→ 断言上游 tracked 源码零改动；run `52517322743` 全绿）。
- **真实 OpenCode v2.7.0 运行时已验证**：本地插件以 `harmes.team` `active` 加载、14 个 `team_*` 工具经修复后全部注册、真实 RPC 建队建出 3 个独立根 Session、KV/SSE/暂停/恢复/取消可用；
  **已真实调用 `aihub/deepseek-v4.1-flash`** 跑了两轮模式 C 首任务：两轮均 `budget_exhausted`（`reward=0`，`tokensObserved` 211202 / 1247324），第二轮已产出交付物且独立验收 **6/6 ACCEPTED**；
  同一宿主上的普通单 Agent 会话（真实 DeepSeek）仍正常完成。详见下文与 `docs/EVIDENCE.md` I 段。

## 快速开始（Windows / 任意有 Python 3.10+ 的环境，无三方依赖）

```bash
cd E:/hermes
python run_demo.py                      # 两个场景多模式演示 → out/
python run_benchmark.py                 # 多场景 × 多扰动种子 benchmark → out/benchmark.md / json
python -m unittest discover -s tests    # 26 个回归测试（约 33s，含真实子进程验收）

cd E:/hermes/plugin
node --test test/*.test.ts              # v0.3 插件：12 个端到端用例（Node 22 原生跑 TS，无依赖、无 API 费用）

cd E:/hermes
node --test tools/first-task/*.test.ts  # 首任务工具链：5 个用例（验收器正负向 / 证据包 / 契约）
node tools/first-task/dryrun.ts         # 假宿主全链路演练 → out/first-task/dryrun/
```

产物（`out/`）：

| 文件 | 内容 |
|---|---|
| `replay.html` | **单文件交互式回放（场景一：个人知识库）**：多模式切换、tick 滑杆/播放、小地图、通信记录、复盘 |
| `replay_plugins.html` | **单文件交互式回放（场景二：插件系统）**：可直接看到共享文件冲突 → proposal → handoff → 按需扩编 |
| `report.md` / `report_plugins.md` | 自动生成的运行报告：指标表、验收明细、关键轨迹、复盘、诚实声明 |
| `report.json` / `report_plugins.json` | 同上，结构化数据 |
| `benchmark.md` / `benchmark.json` | 2 场景 × 4 模式 × 3 个扰动种子的聚合 benchmark |
| `events_*.jsonl` | 每种模式的完整事件日志（可回放、可审计） |

## v0.3.0-dev：OpenCode 插件形态的团队运行时（本轮新增）

`plugin/` 把 M2 接入结论写成了真实代码：**不改 OpenCode 核心**，只用已核实的插件接口
（`ctx.tool.transform` / `ctx.rpc.register` / `ctx.storage` / `ctx.session.create|synthetic|interrupt|get` / `ctx.permission.assert`）。

- **建队**：`POST /api/rpc/harmes.team/create` → 每个成员一个独立根 Session（`metadata.harmes`，不带 `parentID`）→
  用 `synthetic(delivery:"steer")` 投递共享目标简报 → `rpc.harmes.team.event` 增量进 `/api/event`。
- **14 个工具**：`team_observe / goal / create_task / claim / release / complete / verify / handoff /
  message / broadcast / propose / challenge / request_help / offer_help`。
- **运行时只做基础设施**：任务归属与依赖门禁、非作者+证据验证、消息带身份包装投递、权限闸门（handoff）、
  消息预算熔断并逐成员 `interrupt`、`cancel` 级联停止且幂等、`setGoal` 递增版本并通知全员、
  全部任务被验证 → 单一共享 `reward=1`；通信不自动改任务状态。
- **持久化与并发**：`teams/index` + `team/<id>` 两个 KV 键；同队变更走进程内互斥锁，先读后写；
  新宿主读同一 KV 能恢复进行中的团队并继续跑完。
- **真实宿主形状（本轮修正）**：`session.get({sessionID})` / `interrupt({sessionID})` 对象入参、`location` 只传
  `Location.Ref`、`tokens` 按 `TokenUsage.Info` 五字段求和；`ctx.event.subscribe` 监听会话执行事件同步成员
  `working/available/offline`；RPC 新增 `pause`/`resume` 与 `actor` 审计；`ctx.options` 提供默认预算。
- **首任务工具链（本轮新增）**：`tools/first-task/`——独立验收器（6 项 + 随机 nonce，负向控制拒绝空目录与硬编码假实现）、
  证据记录器（`state.json/events.jsonl/messages.jsonl/acceptance.json/evidence.json/SUMMARY.md`）、
  假宿主全链路演练；真实模型跑时只需把脚本化成员换成真实 Session。
- **验证（本地假宿主）**：`node --test test/*.test.ts` → 12/12 通过（约 0.4s，第 12 例 = 14 个工具都暴露 Standard JSON Schema draft-2020-12）；
  `node --test tools/first-task/*.test.ts` → 5/5；`node tools/first-task/dryrun.ts` → 团队 `completed/reward=1`、验收 6/6 ACCEPTED、负向控制被拒。
  这些仍是假宿主 + 脚本决策者；真实宿主与真实模型结果见下。

### 真实运行结果（2026-12-29，OpenCode v2.7.0 `opencode serve` + 本地插件 + `aihub/deepseek-v4.1-flash`）

| 项 | 结果 |
|---|---|
| 插件加载 | `GET /api/plugin` 中 `harmes.team` 状态 `active`；`POST /api/rpc/harmes.team/list` → 200 |
| 真实缺陷与修复 | 首次加载时 14 个 `team_*` 工具**全被上游跳过**：`Schema vendor "harmes" does not support JSON Schema conversion` → 在 `plugin/src/core/schema.ts` 补齐 `~standard.jsonSchema.input/output({target:"draft-2020-12"})` 后 0 条跳过、14/14 注册 |
| 建队 | 真实建出 3 个独立根 Session（`parentID:null`、`metadata.harmes`），KV 读回 `TeamState`，`/api/session/:id/inbox` 可见简报与消息，`pause/resume/cancel` 生效且带 `actor` |
| 原版单 Agent 回归 | 同一宿主的普通会话（非团队）：7.6s `succeeded`，写出 `baseline.txt`，累计 31294 tokens；`/api/agent` 仍为上游默认 7 个 |
| run-1（模式 C，预算 200000/60） | `budget_exhausted`、`reward=0`、`tokensObserved=211202`、`messagesSpent=1`，无交付物，验收 0/6 → 证据 `out/first-task/C/run-1/evidence/` |
| run-2（模式 C，预算 1000000/200） | `budget_exhausted`、`reward=0`、`tokensObserved=1247324`、`messagesSpent=10`，**但已产出交付物**：自带测试 12/12、独立验收 **ACCEPTED 6/6**（8740 ms）→ 证据 `out/first-task/C/run-2/evidence/`，交付物 `out/first-task/C/workspace/` |
| 验收器修复 | `accept.ts` 的 `runShell` 改为 `spawnSync(cmdline,{shell:true})` 并保留 `PATH/PATHEXT/SystemRoot/WINDIR/COMSPEC`，`npm test` 在 Windows 下可执行（`automated_tests` PASS） |
| 诚实边界 | 团队**从未到达 `completed`**（两轮均 `budget_exhausted`，`reward=0`）：这是「真实模型团队产出 + 独立验收 6/6」，**不是**「真实模型团队任务完成」闭环；A（本任务单 Agent）/B（主 Agent + subagent）对照未跑；成员是否读入 `SKILL.md`、技能发现机制未验证 |

详见 `plugin/README.md`、`tools/first-task/README.md`、`docs/M2-promise-api-verified.md`、`docs/CURRENT-STATUS.md`。

## 两个真实场景（独立验收器均为真实子进程执行）

| 场景 | 考察什么 | 验收 |
|---|---|---|
| 个人知识库（`scenario_kb.py`） | **规划者事先不知道的事**：FTS5 默认分词对中文查询失效，依赖它的任务必须先补门禁事实、被质疑后返工 | C1–C6：真实 SQLite FTS5 中文查询、`unittest`、CLI 往返 |
| 插件系统（`scenario_plugins.py`） | **共享文件写冲突下的协调**：`auth` 与 `export` 两个任务都要写 `app/registry.py`；等的人协商/补位，待办多于人手时按需扩编 | P1–P6：真实 `unittest`、importlib 加载注册表、CLI 列表/运行、README 检查 |

## 这次跑出了什么（场景一：个人知识库）

| 模式 | 结果 | 验收 | ticks | token 当量 | 消息 | 发现 | 质疑 | 返工 | 支援 | 交叉验证 |
|---|---|---|---|---|---|---|---|---|---|---|
| A · 单 Agent | 通过 | 6/6 | 15 | 2107 | 1 | 1 | 0 | 0 | 0 | 0 |
| B · 主 Agent 派活 | **未通过** | 3/6 | 9 | 2550 | 0 | 0 | 0 | 0 | 0 | 0 |
| C · Harmes 自主团队 | 通过 | 6/6 | 13 | 3443 | 10 | 1 | 1 | 1 | 1 | 4 |
| C- · 去掉质疑机制（消融） | **未通过** | 3/6 | 10 | 2974 | 3 | 1 | 0 | 0 | 0 | 4 |
| C2 · 团队 + 跨任务记忆（第二轮） | 通过 | 6/6 | 10 | 2748 | 3 | 0 | 0 | 0 | 1 | 4 |

C 模式的关键闭环：A 认领存储并写下默认假设 → B 空闲时主动做实验拿到证据 → 广播 + 带证据质疑 A →
世界状态把依赖该假设的任务打回返工并切换策略 → B 取得临时协调权、召集并**裁决返工顺序** → A 接受并返工 →
A 广播 `request_help`，B 主动 `offer_help` 一起做完 → 其余成员自主认领、A 把 cli `handoff` 让给更擅长的 C →
非作者交叉验证 → 独立验收 6/6 → 全员同一 `R_team=1.0`。

## 这次跑出了什么（场景二：插件系统）

| 模式 | 结果 | 验收 | ticks | token 当量 | 消息 | 文件冲突 | 提案 | 交接 | 请求支援 | 扩编 | 交叉验证 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 单 Agent | 通过 | 6/6 | 17 | 2300 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 主 Agent 派活（hub） | 通过 | 6/6 | 9 | 2153 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |
| Harmes 自主团队（含动态规模 + 混合档位） | 通过 | 6/6 | 13 | 3668 | 5 | 1 | 1 | 2 | 1 | 1 | 5 |

团队轨迹（`out/events_plugins_team.jsonl`）：t1 C 发现 `export` 被 `auth` 的写租约挡住 → 向 A 发 `proposal`
（“我先帮你做完，释放后我接手”）并加入 `auth` → t3 完成 `auth` 发 `handoff` 给 C → C 让贤给更擅长的 A →
A `request_help`，C `offer_help` 一起完成 `export` → t9 待办 3 > 空闲 2，**按需扩编 B 上场** → 各自认领 → 交叉验证 5 项 → 6/6。

> 诚实对照：在插件场景里 hub 也通过且更省（它靠租约串行化 + 每 tick 重试）；团队在协商与扩编上多花了消息成本。
> 团队优势只在「存在隐藏假设」的知识库场景中体现为正确率。见 `out/benchmark.md`。

## Benchmark（2 场景 × 4 模式 × 3 个能力轮换种子）

| 场景 | 模式 | 成功率 | ticks | tokens |
|---|---|---|---|---|
| 个人知识库 | 单 Agent / hub / 团队 / 消融 | 3/3 · 0/3 · 3/3 · 0/3 | 15.0 / 9.0 / 12.7 / 10.0 | 2107 / 2550 / 3382 / 3002 |
| 插件系统 | 单 Agent / hub / 团队 / 消融 | 3/3 · 3/3 · 3/3 · 3/3 | 17.0 / 9.0 / 12.0 / 12.0 | 2300 / 2153 / 3553 / 3553 |

种子 = 在成员之间轮换“谁擅长什么”，检验结论是否依赖固定分工。完整表与逐种子明细见 `out/benchmark.md`。

## 目录

```text
harmes/                  Harmes 团队运行时（原型，纯标准库）
  types.py               Message / Claim / Task / TeamGoal / Finding
  world.py               共享世界状态：假设/事实/策略/任务/意图/协调者/临时小组/文件租约/小地图
  bus.py                 对等通信总线（11 种 performative + 组频道）
  budget.py              统一资源预算（token 当量 / 消息数）
  agent.py               自主成员：能力倾向 + 模型档位/成本系数 + 私有上下文
  policy.py              决策：观察→判断→自主行动（认领/礼让/探索/补位/租约协商/验证/质疑应答）
  runtime.py             团队生命周期、动态协调（协调权/裁决/TTL）、返工、文件租约、停摆恢复、
                         动态规模（扩编/收缩）、异构档位计费、验收、团队收益
  memory.py              跨任务团队记忆（已确认事实 + 策略 + 复盘教训）
  environment.py         环境：真实实验探针 + 交付物模板（知识库场景）
  acceptance.py          独立验收器（知识库 C1–C6，真实子进程执行）
  acceptance_plugins.py  独立验收器（插件系统 P1–P6，真实子进程执行）
  retrospective.py       赛后复盘生成（覆盖质疑/协商/交接/扩编/停摆等事件）
  replay.py              单文件交互式 HTML 生成
  scenario_kb.py         场景一：个人知识库 MVP
  scenario_plugins.py    场景二：插件系统（共享注册表写冲突）
  scenarios.py           场景注册表 + 模式配置 + 种子扰动
  benchmark.py           多场景多扰动基准与 Markdown 渲染
run_demo.py              演示入口（两个场景 + 记忆第二轮 + 两份回放）
run_benchmark.py         benchmark 入口
tests/test_runtime.py    原 14 个回归测试
tests/test_polish.py     本轮新增 12 个测试（租约协商/停摆恢复/动态收缩/异构计费/benchmark/语义覆盖）
plugin/                  ★ v0.3.0-dev OpenCode 插件原型（TypeScript，零依赖，Node 22 可直接跑）
  src/core/              schema（Standard Schema v1 + Standard JSON Schema V1）/ types / runtime / tools / rpc
  src/install.ts         插件装配：KV 存储、session 适配、工具/权限/RPC/事件接线
  src/entry.ts           Plugin.define 入口（已由 CI 在上游仓库内通过真实类型检查与真实 serve 加载）
  test/                  假 OpenCode 宿主 + 12 个端到端用例
tools/first-task/        ★ 首任务工具链：契约/独立验收器/证据记录器/演练夹具/dryrun/RUNBOOK
  contract.ts            冻结的目标、6 条验收标准、约束与建队载荷
  accept.ts              独立验收器（6 项检查 + 随机 nonce + 临时 HOME 隔离）
  record.ts              证据记录器（6 个文件，schema harmes.first-task.evidence.v1）
  dryrun.ts              假宿主全链路演练（产物 out/first-task/dryrun/）
  fixture/               演练用小型知识库（仅供验收器/记录器自测，不是交付物）
  RUNBOOK.md             开闸后真实首跑步骤与已知边界
.opencode/skills/team-collaboration/SKILL.md   给团队成员的协作协议（Agent Skill）
docs/
  M0-baseline.md         上游基线：v2.7.0 / commit / MIT / 包结构 / 需禁用的 Actions
  M1-opencode-architecture.md   源码级架构分析与 Harmes 对接设计（已按 M2 核实修订）
  M2-access-points.md     ★ M2 接入点核实：四接入点源码路径图 + API 清单 + 对 M1 的更正
  M2-promise-api-verified.md ★ Promise Plugin API 签名再核实（v2.7.0）+ 已修正的 4 处入参/字段错误
  M2-upstream-patch-draft.md ★ 仓库闸门开后落盘上游的路径/文件映射/风险点草案（未编译、未执行）
  M2-repo-prep.md         ★ M2 工作仓库准备工单（未执行，待四项授权）
  M2-plugin-report.md     ★ v0.3.0-dev 进展报告（8 节格式）：插件原型做了什么/验证了什么/没做什么
  CURRENT-STATUS.md       ★ 功能状态表（Planned/Designed/Simulated/Implemented/Unit Tested/…/Blocked）
  ROADMAP.md              ★ 路线图、M0–M18 状态、两道授权闸门与下一步
  decisions/ADR-0001..0005   ★ 已自行定下的 5 个决策（形态/数据层/首个真实任务/v0.3 口径/首任务验收契约）
  MVP-report.md          结果解读、诚实结论、下一阶段真实模型实验协议
  skills-followed.md     参照的 GitHub 前三 Skill 与落地证据
  EVIDENCE.md            证据台账（每条结论 → 来源/复核方式）
  COMPLETION-REPORT.md   功能完成度核对报告（Phase 1/2/3 逐条对照）
  POLISH-REPORT.md       本轮打磨报告（v0.2：机制落地证据 + benchmark + 诚实边界）
out/                     运行产物
```

## 六个核心系统在原型中的对应

| 设计中的系统 | 原型实现 |
|---|---|
| 共享目标 Shared Goal | `types.TeamGoal`（目标、验收标准、约束、预算）；全员可见；目标不可被 Agent 修改 |
| 对等通信 Communication | `bus.MessageBus` + `runtime.send`（预算计费）：broadcast / finding / challenge / proposal / request_help / offer_help / handoff / share / accept / assembly / emergency 全部有真实调用点 |
| 共享世界状态 Shared World State | `world.World`：claims（hypothesis/confirmed/refuted + evidence）、tasks、intents、strategy、coordinator、groups、file leases、minimap |
| 自主行动 Autonomous Action | `policy.decide` 每 tick 自主选择：claim / work / explore / offer_help / propose_lease_help / verify / accept / yield / release / wait |
| 团队收益 Team Reward | 仅 `R_team = U(最终验收结果)`，`reward_by_agent` 参与成员同值；无个人指标 |
| 团队记忆 Team Memory | 局内：`events_*.jsonl` + `retrospective`；跨任务：`memory.py` → `out/strategy_memory.json` → 第二轮（C2） |

## 与 OpenCode 的关系

- 设计依据：`anomalyco/opencode` **v2.7.0**（commit `0bca64a…`，MIT）。见 `docs/M0-baseline.md`。
- 架构结论（节选，**M2 已逐行核对并更正**）：
  - 投递：`sessions.prompt({sessionID, text, delivery:"steer"|"queue", metadata, resume?})` / `sessions.synthetic(...)` 可直接用作团队消息通道；
    v2.7.0 已自带 `opencode.session.create/prompt` 两个跨会话工具与 `metadata.sessionOrigin` 来源提示机制，**对等通信不必从零造**；
  - 成员：一个成员 = 一个独立根 Session（不带 `parentID`，否则被 `SubagentDepth` 当子代理限制），用 `metadata.harmes` 打标签；
  - 状态与 UI：插件 KV（`ctx.storage`）+ 插件 RPC（`POST /api/rpc/:rpcID/:method`，事件 `rpc.*` 原生进 `/api/event`），
    官方 `opencode.goal` 就是这套范式的完整范例；`/api/event` 易失，UI 需「快照 + 增量」；
  - 权限：`Session.create({permissions})` 收窄 + `Permission.assert({...invocation(ctx)})`；团队级权力（改目标/取消全队）OpenCode 无对应物，须自建校验。
  详见 `docs/M1-opencode-architecture.md` 与 `docs/M2-access-points.md`。
- 仓库与上游关系：`Yuanixx/harmes` 为本项目自有仓库（未 Fork、未改上游源码；CI 里断言上游 tracked 文件零改动）。
  插件按 v2.7.0 的本地插件加载机制（`opencode.json` 的 `plugins:["file:///…/plugin"]`）加载；**未向 `anomalyco/opencode` 提 PR**，也尚未在 Fork 上运行上游 28 个 workflow（清单见 `docs/M2-repo-prep.md`）。

## 状态

- 已完成：
  - v0.2（Python，Simulated）：M0 基线、M1 架构分析、M2 接入点核实（`docs/M2-access-points.md`）、
    两个真实场景 + 四模式对照 + 消融 + benchmark + 回放 + 26 测试。
  - v0.3.0-dev（TypeScript 插件，Implemented + Unit Tested + CI Passed + 真实宿主加载 + 真实模型试跑）：建队/独立 Session/共享目标简报、
    14 个 `team_*` 工具、9 个 RPC 方法 + SSE 事件、KV 持久化、预算熔断、级联取消、暂停/恢复、目标版本化、
    交接权限闸门、非作者+证据验证、共享团队收益、并发互斥、会话事件驱动的成员状态、actor 审计；
    12 个端到端用例全绿；真实 Promise API 入参已按源码再核对（`docs/M2-promise-api-verified.md`，含 P17 Standard JSON Schema）。
  - 首任务离线准备（`tools/first-task/`）：6 项独立验收 + 随机 nonce、证据记录器、假宿主全链路演练
    （`out/first-task/dryrun/` 含 `SUMMARY.md` 等 6 个文件）、负向控制、RUNBOOK；5 个工具链测试全绿。
  - 真实运行（2026-12-29）：本地插件在真实 OpenCode v2.7.0 `serve` 中 `active`；修掉「缺 Standard JSON Schema 导致 14 个工具被跳过」；
    真实 RPC 建队/独立 Session/KV/SSE/暂停恢复取消跑通；真实 DeepSeek 跑了两轮模式 C 首任务（均 `budget_exhausted`、
    `reward=0`；run-2 产出交付物且独立验收 6/6）；同一宿主的普通单 Agent 会话正常；`accept.ts` 的 Windows `npm test` 修复。
- 仍未完成（如实列出）：
  - **团队状态从未 `completed`**：两轮真实跑都因 `tokensObserved` 超预算而 `budget_exhausted`（口径可能把「每轮累计上下文」重复计入，
    属待设计决策）；因此「真实模型团队任务完成 + reward=1」闭环尚未取得。
  - 首任务 A（单 Agent）/ B（主 Agent + subagent）对照未跑；`SKILL.md` 是否被成员发现/读入未验证；
    上游原版全量 `typecheck/test` 未在 CI 跑（只跑了 4 个上游自带插件/工具测试文件作基线）。
  - 真实模型 benchmark、动态指挥、世界状态（事实/假设）、文件租约/worktree、动态编队、多模型、长期记忆、CLI/TUI/回放。
  - 逐条状态见 `docs/CURRENT-STATUS.md`，证据台账见 `docs/EVIDENCE.md`（A–I）。
