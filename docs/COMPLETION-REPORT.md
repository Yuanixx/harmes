# Harmes 功能完成度核对报告（v0.2）

- 核对日期：2026-12-29
- 核对对象：最初需求中的 MVP 清单（Phase 1 / Phase 2 / Phase 3）与六个核心系统
- 核对方式：逐条对照源码实现 + 实跑回归（**26 个单元测试全绿**）+ 事件日志证据 + 2 场景 × 3 种子 benchmark
- 约束：本轮**未调用任何模型 API**（不产生费用）、未做任何 GitHub 操作
- 版本演进：v0.1（2026-12-29，14 测试）→ **v0.2 打磨**（25 测试），本轮细节见 `docs/POLISH-REPORT.md`

## 0. 一句话结论

**Phase 1 全部完成（8/8），Phase 2 全部完成（6/6），Phase 3 完成 5/6（多模型混合编队为模拟档位，其余 5 项完成）。**
v0.2 把 v0.1 只存在于单元测试的机制推进到真实轨迹：新增「插件系统」场景让共享文件冲突/协商/交接/扩编真实发生，
并补上了死锁（停摆）检测与恢复、协调者裁决权、动态规模、异构档位计费与多场景 benchmark。

## 1. 缺口与补齐历史

### v0.1 核对时发现并补齐的 5 个缺口

| # | 清单项 | v0.1 状态 | 现在 |
|---|---|---|---|
| 1 | 自主认领**和释放**任务 | 只有 claim | ✅ `runtime.release()` + 让贤；带 `handoff` 交接 |
| 2 | 动态产生协调者 | 无 | ✅ 含 TTL 到期、抢占、**裁决权 `lead_decide`** |
| 3 | 自主组建临时小组 | 无 | ✅ 组频道 `bus.groups` + `form_group`（`rework:*`、`task:*`） |
| 4 | 主动发现并解决冲突 | 文件租约只记录 | ✅ 真实轨迹：冲突检测 → proposal 协商 → handoff 接手 |
| 5 | 跨任务团队记忆 | 无 | ✅ `memory.py` + `_load_memory`；C2 第二轮生效 |

### v0.2 打磨补齐的 5 项

| # | 缺口（v0.1 诚实边界） | 现在 |
|---|---|---|
| 6 | 文件租约冲突从未在真实轨迹发生 | ✅ 插件场景真实发生（`out/events_plugins_team.jsonl` t1） |
| 7 | 协调者只行使过召集权 | ✅ 返工流程中行使裁决权（`lead.decide`，t2）；抢占/到期有事件 |
| 8 | proposal/handoff/share/request_help/emergency 从未真实调用 | ✅ 全部有真实触发点（emergency 在停摆恢复单测） |
| 9 | 无死锁（全员等待）检测与恢复 | ✅ `stall_window` + `_recover_stall()`（幽灵预约单测：2 tick 内检测恢复） |
| 10 | 固定 3 人、无多模型、单场景 n=1 | ✅ 动态扩编真实轨迹（t9 扩编 B）+ 收缩单测；模拟模型档位计费；2×4×3 benchmark |

## 2. Phase 1 · 团队运行（8/8）

| 清单项 | 状态 | 实现与证据 |
|---|---|---|
| 同时运行多个独立 Agent | ✅ | `runtime.TeamRuntime` 调度多名 `agent.Agent`（可按负载扩编/收缩） |
| 所有 Agent 共享用户目标 | ✅ | `types.TeamGoal`：目标 / 验收标准 / 约束 / 预算，全员可见，Agent 不能改 |
| 每个 Agent 拥有独立上下文 | ✅ | `Agent.inbox`、`Agent.memory` 私有；`agent.note()` 仅自己可见 |
| Agent 之间可以直接通信 | ✅ | `bus.MessageBus` + `runtime.send`；**11 种 performative 全部有真实调用点** |
| Agent 可以观察其他成员状态 | ✅ | `World.minimap()`、`Agent.public_view()`；每 tick 快照含协调者/小组/待命成员 |
| 自主认领**和释放**任务 | ✅ | `runtime.claim/release` + yield/release + 带 `to` 的 handoff（KB t10、插件 t5） |
| 主动请求支援和自主补位 | ✅ | 负责人 `request_help`（KB t2/t5、插件 t7）→ 空闲成员 `offer_help` 补位 |
| 团队统一停止与资源预算 | ✅ | `budget.Budget`（token 当量 / 消息数 / `BudgetExceeded`）；`test_budget_exhaustion_stops_team` |

## 3. Phase 2 · 自主协作（6/6）

| 清单项 | 状态 | 实现与证据 |
|---|---|---|
| 动态分工 | ✅ | 能力打分认领 + `yield` 礼让 + `release(to=)` 让贤 + 扩编/收缩 |
| 动态产生协调者 | ✅ | `grant_lead(agent, scope, ttl)`：TTL 到期 / 抢占；`lead.decide` 裁决；事件 `lead.acquire`（KB t2 B, scope=rework）、`lead.decide`（t2 返工顺序）、`lead.release`（t7 ttl_expired） |
| 自主组建临时小组 | ✅ | `bus.groups` 组频道 + `form_group()`：KB `rework:cjk_tokenization`、`task:store`；插件 `task:auth` |
| 主动发现并解决冲突 | ✅ | 断言冲突：finding→challenge→返工。**共享文件冲突**：插件 t1 `world.file.conflict` → `proposal` → 协助 → t3 `handoff` → 接手（e2e 测试 `test_team_solves_shared_file_conflict_by_negotiation`） |
| 根据环境变化重新制定方案 | ✅ | `World.apply_strategy`（unicode61→trigram）并触发依赖任务返工；停摆时清预约/重新协调 |
| 独立判断与集体纠错 | ✅ | 消融仅在知识库场景失败（0/3 种子），插件场景消融同样通过（3/3）——结论是场景特定的，报告已如实标注 |

## 4. Phase 3 · 团队进化（5/6 完成，1 项模拟）

| 清单项 | 状态 | 说明 |
|---|---|---|
| 完整协作过程回放 | ✅ | `replay.py`：`out/replay.html`（知识库）+ `out/replay_plugins.html`（插件/冲突/扩编） |
| 自动赛后复盘 | ✅ | `retrospective.py`：覆盖质疑、协商、交接、扩编/收缩、停摆恢复 |
| 跨任务团队记忆 | ✅ | `memory.py` + `_load_memory`；C2：findings 1→0、ticks 13→10、tokens 3443→2748 |
| 协作策略实验 | ✅ | `benchmark.py` / `run_benchmark.py`：2 场景 × 4 模式 × 3 个能力轮换种子；`out/benchmark.md` |
| 多模型混合编队 | ⚠️ **模拟档位** | `AgentSpec.model` + `cost_factor` 按成员计费，输出 `team_composition` / `tokens_by_model`（插件 team：sim-strong 1962 + sim-fast 1306 + 验收 400 = 3668）。**不是真实多模型 API** |
| 根据任务动态调整团队规模 | ✅ | 扩编在插件 team 真实轨迹发生（t9：待办 3 > 空闲 2 → B 上场）；收缩由单测验证（B 下场待命，2/2 通过） |

## 5. 六个核心系统

| 系统 | 状态 | 对应实现 |
|---|---|---|
| 共享目标 Shared Goal | ✅ | `types.TeamGoal` |
| 团队通信 Communication | ✅ | `bus.MessageBus`：11 种 performative + 临时小组频道；send 按成员档位计费 |
| 共享世界状态 Shared World State | ✅ | `world.World`：claims（hypothesis/confirmed/refuted + evidence）、tasks、intents、strategy、coordinator、groups、file leases、minimap |
| 自主行动 Autonomous Action | ✅ | `policy.decide` + `runtime`：claim / work / explore / offer_help / propose_lease_help / verify / accept / yield / release / wait |
| 团队收益 Team Reward | ✅ | `result.team_reward` 与 `reward_by_agent`（含下场/替补成员）全员同值；无个人指标 |
| 团队记忆 Team Memory | ⚠️ 部分 | 局内 Working/Team 记忆 ✅；跨任务 Strategy 记忆 ✅；Project 级独立知识库未单列 |

## 6. 实跑结果

### 场景一：个人知识库（`python run_demo.py`，seed 0）

| 模式 | 结果 | 验收 | ticks | token 当量 | 消息 | 发现 | 质疑 | 返工 | 支援 | 交接 | 交叉验证 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A · 单 Agent | 通过 | 6/6 | 15 | 2107 | 1 | 1 | 0 | 0 | 0 | 0 | 0 |
| B · 主 Agent 派活 | 未通过 | 3/6 | 9 | 2550 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| C · Harmes 自主团队 | 通过 | 6/6 | 13 | 3443 | 10 | 1 | 1 | 1 | 1 | 1 | 4 |
| C- · 去掉质疑机制（消融） | 未通过 | 3/6 | 10 | 2974 | 3 | 1 | 0 | 0 | 0 | 0 | 4 |
| C2 · 团队 + 跨任务记忆 | 通过 | 6/6 | 10 | 2748 | 3 | 0 | 0 | 0 | 1 | 1 | 4 |

### 场景二：插件系统（`python run_demo.py`，seed 0）

| 模式 | 结果 | 验收 | ticks | token 当量 | 消息 | 文件冲突 | 提案 | 交接 | 请求支援 | 扩编 | 交叉验证 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 单 Agent | 通过 | 6/6 | 17 | 2300 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 主 Agent 派活 | 通过 | 6/6 | 9 | 2153 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |
| Harmes 自主团队 | 通过 | 6/6 | 13 | 3668 | 5 | 1 | 1 | 2 | 1 | 1 | 5 |
| 消融（去掉质疑） | 通过 | 6/6 | 13 | 3668 | 5 | 1 | 1 | 2 | 1 | 1 | 5 |

### Benchmark（`python run_benchmark.py`，种子 0/1/2 聚合）

| 场景 | 模式 | 成功率 | ticks | tokens |
|---|---|---|---|---|
| 个人知识库 | 单 Agent / hub / 团队 / 消融 | 3/3 · 0/3 · 3/3 · 0/3 | 15.0 / 9.0 / 12.7 / 10.0 | 2107 / 2550 / 3382 / 3002 |
| 插件系统 | 单 Agent / hub / 团队 / 消融 | 3/3 · 3/3 · 3/3 · 3/3 | 17.0 / 9.0 / 12.0 / 12.0 | 2300 / 2153 / 3553 / 3553 |

- 测试：`python -m unittest discover -s tests` → **Ran 26 tests in ~33s, OK**
- 回放：`out/replay.html`、`out/replay_plugins.html` 均无残留占位符、内联脚本通过 `node --check`

## 7. 诚实边界（未做 / 只在受控条件下验证）

- **认知仍是确定性脚本策略，不是 LLM。** 任何结论都不构成「Harmes 优于单 Agent」的普适证据。
- **团队不是所有场景都更优**：插件场景 hub 更快更省（9t/2153 vs 13t/3668）；团队的成本花在协商、交接与扩编上。
- **收缩（下场待命）只在单元测试构造的场景里触发过**；扩编在插件团队真实轨迹发生（t9）。
- **停摆恢复只在构造的幽灵预约死锁里验证过**；两个真实场景均 `stalls=0`（无误报）。
- **多模型是模拟档位**（成本系数 + 能力画像），未接任何真实模型 API。
- **`team_*` 工具集尚未暴露为 OpenCode 工具原语**（原型里是内部动作：claim/work/explore/offer_help/propose/verify/release/yield/assemble/lead_decide）。
- **未做 OpenCode 原生集成**（`packages/team`、`team_*` tools、server handler、CLI/TUI）、未 Fork、未推送、未开 PR。
- 样本量：2 场景 × 4 模式 × 3 种子（共 24 次运行）；种子是能力倾向轮换，不是模型随机采样。

## 8. 复现方式

```bash
cd E:/hermes
python -m unittest discover -s tests   # 26 tests OK
python run_demo.py                     # out/report.md, out/report_plugins.md, out/replay*.html, out/events_*.jsonl
python run_benchmark.py                # out/benchmark.md, out/benchmark.json
```

→ `out/benchmark.md` · `out/replay.html` · `out/replay_plugins.html` · `docs/POLISH-REPORT.md` · `docs/MVP-report.md`
