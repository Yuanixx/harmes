# Harmes v0.2 打磨报告

- 日期：2026-12-29
- 范围：在 v0.1（MVP 原型，14 测试）基础上继续打磨**机制落地、场景多样性、基准统计、可视化与文档**
- 约束：**未调用任何模型 API**（不产生费用）；未做 GitHub 操作；未修改上游 OpenCode
- 验证：`python -m unittest discover -s tests` → **Ran 26 tests, OK**；两份交互回放均通过占位符检查与 `node --check`

## 0. 一句话

上一版留下的最大问题不是「缺功能」，而是「**有些功能只在单元测试里存在**」。本轮把纸面机制推到真实轨迹里：
新增第二个真实场景（共享文件写冲突），让文件租约冲突、`proposal` 协商、`handoff` 交接、`request_help`、`share`、
协调者裁决、按需扩编全部在**真实运行的轨迹中发生**；补齐了此前完全缺失的死锁/停摆检测与恢复；
从单场景 n=1 升级为 **2 场景 × 4 模式 × 3 个能力轮换种子** 的 benchmark。

## 1. 上一版遗留的边界 → 本轮对应动作

| 上一版的诚实边界（v0.1 COMPLETION-REPORT 第 8 节） | 本轮动作 | 现在的状态 |
|---|---|---|
| 文件租约冲突只在单元测试里触发过（场景 4 个任务写不同文件） | 新增「插件系统」场景：`auth` 与 `export` 都要写 `app/registry.py` | **真实轨迹触发**：t1 发现冲突 → proposal → 协助 → handoff → 接手（`world.file.conflict`×1、`proposal`×1、`handoff`×2） |
| 协调者只行使过「召集（assembly）」一种权力 | 新增 `lead_decide()`（带 scope 的协调裁决），抢占旧协调权记录 `lead.release(preempted)`；返工流程中由新协调者裁决返工顺序 | **真实轨迹触发**：KB team t2 `lead.acquire(scope=rework)` → `lead.decide` → t7 `lead.release(ttl_expired)` |
| `propose / handoff / share / request_help / emergency` 从未被真实调用 | 为每个语义设计真实触发条件（见第 2 节） | **全部有真实调用点**；KB 与插件团队轨迹里都出现了对应事件（`emergency` 由停摆恢复触发，单测验证） |
| 没有「所有人都在等待」的死锁检测与阻塞通知 | 新增 `stall_window` 停摆检测 + `_recover_stall()`：清失效预约 → 必要时召回 → 临时协调 + 紧急广播 + 裁决 | **机制 + 单测验证**（幽灵预约死锁 2 tick 内检测并恢复，最终 6/6 通过）；正常轨迹 0 误报 |
| 团队规模固定 3 人（Phase 3 未做） | `bench` 替补席 + 扩编（待办 > 空闲且预算充足）/ 收缩（空闲 ≥2 tick 且待办已被覆盖，带验收资格守卫，可召回） | **扩编在插件场景真实轨迹发生**（t9：待办 3 > 空闲 2 → B 上场）；**收缩由单测验证**（B 下场待命） |
| 多模型混合编队未做 | `AgentSpec.model` + `cost_factor`，所有动作按成员档位计费；结果输出 `team_composition` 与 `tokens_by_model` | **模拟档位完成**（`sim-strong`/`sim-fast`）；**不是真实多模型 API** |
| 协作策略实验只有单场景 n=1 | `harmes/benchmark.py` + `run_benchmark.py`：2 场景 × 4 模式 × 3 种子，能力倾向在成员间轮换 | **完成**，见 `out/benchmark.md` |

## 2. 本轮机制设计与真实触发证据

### 2.1 共享文件租约冲突：主动协商而不是干等

旧行为：`claimable_tasks` 直接隐藏冲突任务 → 空闲成员只能 `wait`。
新行为（`policy.decide` 步骤 3c）：

1. `runtime.lease_blocked_tasks(agent)` 找出「除写租约外全部就绪」的任务及持有者；
2. 记录 `world.file.conflict`（`detected="proposal"`），向持有者发 `proposal`：
   「我先加入你的当前任务一起做完，释放后我立即接手」；
3. 登记 `note_lease_waiter` 并成为该任务的 helper，组建 `task:<id>` 临时小组；
4. 持有者完成任务 → `_notify_lease_waiters` 自动向等待者发 `handoff` 并预约该任务；
5. 等待者接手继续（若出现更擅长者，仍按 `yield`/`release + handoff` 让贤交接）。

**真实轨迹证据**（`out/events_plugins_team.jsonl`）：

| tick | 事件 |
|---|---|
| t1 | `world.file.conflict`（C 发现 export 被 `[('app/registry.py','auth')]` 占用）→ `proposal` C→A → `decide action=propose_lease_help` |
| t3 | `auth` 完成 → `handoff` A→C（"已释放共享文件，export 现在由你接手"） |
| t5 | C 释放 export（"A 更擅长 plugin"）→ `handoff` C→A → t6 A 接手 |
| t7 | A `request_help` → C `offer_help` 加入 export → t8 完成 |
| t9 | `team.expand`：B 上场（原因 `可认领待办 3 > 空闲 2`，source=reserve） |
| t12–t13 | 非作者交叉验证 5 项 → 独立验收 6/6 |

### 2.2 通信语义：11 种 performative 全部真实使用

`bus.PERFORMATIVES`：broadcast / finding / challenge / proposal / request_help / offer_help / handoff / share / accept / assembly / emergency。

| performative | 触发条件（现在） | 真实触发场景 |
|---|---|---|
| share | 开始调查某主题时广播意图，避免重复劳动（仅团队规模 >1 时发送） | KB team t1、C- t1 |
| request_help | 任务负责人推进 1 步后仍剩 ≥2 单元、无人帮手、任务 ≥3 单元（每轮一次） | KB team t2/t5；插件 team t7 |
| offer_help | 空闲成员看到进行中任务进度 ≥1、剩余 ≥2、无帮手且自己亲和 ≥0.35 | KB team t5；插件 team t7 |
| proposal | 共享文件租约冲突协商（见 2.1） | 插件 team t1 |
| handoff | ①任务完成释放共享文件移交给等待者；②`release(...)` 让贤/交接指定接手人 | KB team t10；插件 team t3、t5 |
| assembly | 取得协调权后召集团队（返工流程） | KB team t2 |
| broadcast | 协调者行使裁决权（`[协调裁决/scope]`） | KB team t2 |
| challenge / accept | 证据与既有假设冲突 → 质疑 → 接受返工 | KB team t2/t3 |
| finding | 探索得到可复现证据 | KB 各模式 t2 |
| emergency | 停摆恢复时协调者向全队发紧急通知 | 停摆恢复单测（幽灵预约场景） |

### 2.3 动态协调权：从「能召集」到「能裁决」

- `grant_lead(agent, scope, ttl)`：若已有他人协调权，记录 `lead.release(reason="preempted")` 后再授予；
- `lead_decide(agent, text, refs)`：带协调 scope 的 `broadcast` 裁决 + `lead.decide` 事件；未持权调用记为 `ad_hoc`；
- 返工流程中：质疑成功者取得 `rework` 协调权（ttl=4）→ 召集 → **裁决返工顺序**（`lead.decide`）→ ttl 到期 `lead.release(ttl_expired)`。

### 2.4 停摆（全员等待）检测与恢复

- `ModeConfig.stall_window`（团队配置为 3；solo/hub 为 0）：连续 N tick 没有任何 `claim/work/verify/explore` 进展即判定停摆；
- `_recover_stall()`：
  1. 清除指向不存在/待命成员的 `reserved_for` 预约与陈旧探索意图、重置 `defer`；
  2. 若存在「已完成未验证但没有合格非作者验收人」，从待命池/替补席召回；
  3. 由对剩余任务最合适的空闲成员临时接管 `stall` 协调权（ttl=4），发 `emergency` 广播与 `lead.decide` 裁决；
  4. 记录 `team.stall.detected` / `team.stall.recovered`（含 actions 与 cleared）。
- 验证：`tests/test_polish.py::StallRecoveryTest`：把首任务预约给不存在的成员 `Z` → 全员空等 → t2 检测并清除预约 → 最终 6/6 通过；正常 KB/插件轨迹 `stalls=0`（无误报）。

### 2.5 动态团队规模（按任务负载）

- **扩编**：每 tick 开始时若「可认领待办数 > 空闲成员数」、预算剩余 >30%、活跃数 < `goal.max_agents`，从待命池（优先召回）或替补席激活一名成员（`team.expand`，含 source=recalled/reserve 与原因）；
- **收缩**：成员连续 ≥2 tick 空闲、没有未认领待办、且移除后所有未验证任务仍有合格非作者验收人（守卫），则下场待命（`team.contract`），之后可被召回；
- 验证：插件 team 轨迹 t9 扩编 B 上场；收缩由 `DynamicSizeTest::test_contraction_benches_idle_agent_when_work_is_covered` 验证（B 在 t3 下场待命，团队仍 2/2 通过且全员同奖励）。

### 2.6 异构模型档位（模拟）

- `AgentSpec(model="sim-strong", cost_factor=1.6)` / `sim-fast(0.7)` / `sim-standard(1.0)`；
- 所有按成员计费的动作（claim/work/verify/explore/message）都乘以该成员的 `cost_factor`；验收费用为团队公共成本不乘系数；
- 结果新增 `team_composition`（成员→模型档位）与 `tokens_by_model`（按模型归集行动消耗）；
- 插件团队 `tokens=3668`，其中 `sim-strong=1962`、`sim-fast=1306`（+验收 400 = 3668，测试断言了该等式）；
- **诚实标注**：这是「异构档位成本/能力画像」的模拟，不是真实多模型 API 调用。

## 3. 结果

### 3.1 场景一：个人知识库（演示入口，seed 0）

| 模式 | 结果 | 验收 | ticks | token 当量 | 消息 | 发现 | 质疑 | 返工 | 支援 | 提案 | 交接 | 请求支援 | 交叉验证 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A · 单 Agent | 通过 | 6/6 | 15 | 2107 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| B · 主 Agent 派活 | **未通过** | 3/6 | 9 | 2550 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| C · Harmes 自主团队 | 通过 | 6/6 | 13 | 3443 | 10 | 1 | 1 | 1 | 1 | 0 | 1 | 2 | 4 |
| C- · 去掉质疑机制（消融） | **未通过** | 3/6 | 10 | 2974 | 3 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 4 |
| C2 · 团队 + 跨任务记忆 | 通过 | 6/6 | 10 | 2748 | 3 | 0 | 0 | 0 | 1 | 0 | 1 | 1 | 4 |

与 v0.1 相比：C 的 ticks 仍为 13，token 由 3276 → 3443、消息 5 → 10，增量来自新增的真实通信语义（share、两次 request_help、协调裁决 broadcast、handoff）。
C2 记忆生效仍然成立：findings 1→0、ticks 13→10、tokens 3443→2748。

### 3.2 场景二：插件系统（共享文件写冲突，seed 0）

| 模式 | 结果 | 验收 | ticks | token 当量 | 消息 | 文件冲突 | 提案 | 交接 | 请求支援 | 扩编 | 交叉验证 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 单 Agent | 通过 | 6/6 | 17 | 2300 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 主 Agent 派活（hub） | 通过 | 6/6 | 9 | 2153 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |
| Harmes 自主团队 | 通过 | 6/6 | 13 | 3668 | 5 | 1 | 1 | 2 | 1 | 1 | 5 |
| 消融：去掉质疑机制 | 通过 | 6/6 | 13 | 3668 | 5 | 1 | 1 | 2 | 1 | 1 | 5 |

### 3.3 Benchmark（2 场景 × 4 模式 × 3 个能力轮换种子）

| 场景 | 模式 | 成功率 | 平均验收 | ticks | tokens |
|---|---|---|---|---|---|
| 个人知识库 | 单 Agent | 3/3 | 6.0/6 | 15.0 | 2107 |
| 个人知识库 | 主 Agent 派活 | **0/3** | 3.0/6 | 9.0 | 2550 |
| 个人知识库 | Harmes 自主团队 | 3/3 | 6.0/6 | 12.7 | 3382 |
| 个人知识库 | 消融：去掉质疑机制 | **0/3** | 3.0/6 | 10.0 | 3002 |
| 插件系统 | 单 Agent | 3/3 | 6.0/6 | 17.0 | 2300 |
| 插件系统 | 主 Agent 派活 | 3/3 | 6.0/6 | 9.0 | 2153 |
| 插件系统 | Harmes 自主团队 | 3/3 | 6.0/6 | 12.0 | 3553 |
| 插件系统 | 消融：去掉质疑机制 | 3/3 | 6.0/6 | 12.0 | 3553 |

（种子 0/1/2 轮换能力倾向归属；逐种子明细见 `out/benchmark.md`。）

## 4. 诚实解读（请先看这一节）

1. **团队不是在所有场景都更优。** 插件场景里 hub 更快更省（9 tick / 2153 vs 团队 13 tick / 3668）——因为任务固定、
   hub 的静态派活表恰好匹配，写冲突又由运行时租约自动串行化；团队多花的成本是协商消息、让贤交接与扩编。
   这与知识库场景形成对照：只有在「规划者事先不知道的事」上，团队的质疑/返工才转化为正确率（hub 0/3、消融 0/3）。
2. **插件场景的消融与完整团队完全一样（均通过）**：该场景没有隐藏假设，质疑机制无用武之地。这反过来证明
   上一版的消融结论是场景特定的，而不是「去掉质疑一定失败」。
3. **认知仍是确定性脚本策略**，不是 LLM；3 个种子是能力倾向轮换而非模型采样。任何「团队优于单 Agent」的普适结论
   必须等真实模型、多任务、重复采样实验（协议见 `docs/MVP-report.md` 第 5 节）。
4. **收缩（下场待命）只由单元测试验证**：两个 benchmark 场景的真实轨迹里都没有出现「待办已被覆盖且成员连续空闲 2 tick」的时机；
   扩编在插件团队轨迹里真实发生。不要把它读成「收缩已在真实任务中验证」。
5. **停摆恢复只在构造的死锁场景（幽灵预约）里验证过**：真实两个场景 `stalls=0`，说明机制不误报，但也不代表真实任务会遇到停摆。
6. **多模型是模拟档位**：只用成本系数与能力画像表示异构编队，没有接任何模型 API。
7. 仍未做：OpenCode 原生集成（`packages/team`、`team_*` 工具、server handler、CLI/TUI）、Fork/建仓库/推送/PR。

## 5. 改动与新增文件

| 文件 | 说明 |
|---|---|
| `harmes/scenario_plugins.py` | 新增：插件系统场景（任务/模板/共享注册表生成/成员与替补席/混合档位） |
| `harmes/acceptance_plugins.py` | 新增：P1–P6 独立验收（真实子进程 `unittest`、importlib 注册表探针、CLI） |
| `harmes/scenarios.py` | 新增：场景注册表、模式配置、种子扰动（能力轮换）、`build_runtime` |
| `harmes/benchmark.py`、`run_benchmark.py` | 新增：多场景 × 多模式 × 多种子 benchmark 与 Markdown 渲染 |
| `harmes/runtime.py` | 重构扩展：按档位计费与归集、`lease_blocked_tasks`/等待者/handoff、`release(to=)`、`lead_decide`、停摆检测与恢复、动态规模（扩编/收缩/召回）、新结果指标 |
| `harmes/policy.py` | 租约冲突协商分支（proposal + 协助 + 待接手）；让贤释放带 `to` 交接 |
| `harmes/agent.py`、`harmes/types.py`、`harmes/bus.py` | 模型档位/成本系数、`idle_streak`/`lease_proposed`、`help_requested`、新增 `share`/`emergency` 语义 |
| `harmes/retrospective.py` | 复盘覆盖共享文件冲突、协商、交接、扩编/收缩、停摆恢复 |
| `harmes/replay.py` | 总览新增提案/交接/请求支援/文件冲突/扩编/停摆卡片；新语义消息样式；待命成员显示 |
| `run_demo.py` | 同时跑两个场景，生成 `replay_plugins.html`、`report_plugins.md/json` 与两套事件日志 |
| `harmes/environment.py` | `Environment.accept()` 可插拔独立验收 |
| `tests/test_polish.py` | 新增 12 个测试（总计 26 个） |
| `docs/COMPLETION-REPORT.md`、`docs/MVP-report.md`、`README.md` | 同步到 v0.2 状态与数据 |

## 6. 复现

```bash
cd E:/hermes
python -m unittest discover -s tests      # 26 tests OK
python run_demo.py                        # out/report.md, out/replay.html, out/replay_plugins.html, ...
python run_benchmark.py                   # out/benchmark.md, out/benchmark.json
```
