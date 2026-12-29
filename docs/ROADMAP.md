# Harmes 路线图与下一步

> 更新：2026-12-30 凌晨 · 基线 `anomalyco/opencode` v2.7.0 @ `0bca64a`
> 分层与边界见 `docs/ARCHITECTURE.md`；状态口径同 `docs/CURRENT-STATUS.md`（`Implemented` / `Unit Tested` / `Real-host stub-verified` / `Live Verified` / `CI Passed` / `Blocked`）。
> 版本号只是里程碑标签，**不代替验收结果**；不把 dry-run / stub 验证写成 `Live Verified`。

## 一、当前进度（截至 2026-12-30）

| 版本/阶段 | 目标 | 现状 |
|---|---|---|
| v0.2 | Python 协作模拟器 | **已完成（Simulated）**：26 测试；2 场景 × 4 模式 benchmark；回放 |
| v0.3 | OpenCode 真实多会话 + 插件团队运行时 | **已完成（v0.3 基线）**：插件团队运行时 + 9 RPC + KV + SSE；真实宿主加载 `active`；真实 DeepSeek 模式 C 两轮均 `budget_exhausted`（run-2 交付物独立验收 6/6，`reward=0`）；**从未到达 `completed`** |
| v0.4 | 团队运行时可靠性、闭环与团队管理入口 | **已完成（v0.4-dev，本地与真实宿主无模型预检通过，CI run `52554707251` 两 job success）**：预算增量账本（ADR-0006）、熔断冻结/离线事件、任务创建通知、id/姓名寻址、view JSON 安全（ADR-0007）；消息已读/未读与读取回执（ADR-0009）；成员生命周期事件与状态一致性（ADR-0010）；**v0.4 团队管理入口（ADR-0011）**：普通会话调用 `team_create` 建队并继承发起会话 `agent`/`model`（默认 3 名成员 `A/B/C`）、7 个管理工具（`create/list/status/pause/resume/cancel/result`，权限 `harmes_team_manage`，仅 manager 会话可用，成员不能递归建队，每会话 active 团队默认上限 1，预算硬上限 1,000,000 tokens / 1000 消息）、终态自动向发起会话回传结果（`kind:"result"`，仅一次，失败记录 `resultDeliveryError`）、通知合并/去重/限流与空闲成员事件驱动唤醒、协作文件锁（`lock_file`/`unlock_file`，冲突 `file_locked`）、Harmes 两份 Skill（`skills/harmes`、`skills/team-collaboration`）与同步脚本（`tools/skills/sync.mjs`，CI `--check`）；插件 **23 个** `team_*` 工具；本地回归：插件 **41/41**（plugin 26 + budget 15）、first-task 6/6、small-tasks 4/4、Python 26/26；**真实宿主无模型预检**：verify **63/63** + persist **7/7**（含 23/23 工具暴露、Skills 发现路径、managed team 全流程与重启持久化，EVIDENCE J25） |
| v0.4.1 | 真实试跑暴露问题修复与只读团队面板 | **已完成（v0.4.1-dev，本地与真实宿主无模型预检通过；ADR-0012、EVIDENCE K）**：终态结果投递三层幂等（状态标记 + KV claim 槽 + 宿主 `msg_` 确定性 id；真实宿主 `synthetic` id 前缀校验缺陷已修复，verify 63/63 + persist 7/7）；用量分量账本（总处理量 / 生成量 / 缓存读取量 / 金额分开，无来源不估算）；疑似重叠只作启发式提醒；只读面板 RPC（`panelScope`/`panelSnapshot`/`panelEvents`，服务端按 manager/成员会话限定）与 GUI 插件 `plugin/gui`（`id="harmes"`、contract 1.23、仅 `server-rpc`）；12 夹具 + 9 演示场景 + `tools/panel-demo` 离线原型（演示数据；UI 质量经反馈不佳，优化暂停）。插件测试 **95/95**；真实宿主已加载插件清单 `Harmes 0.4.1-dev`；**面板本体尚未在真实宿主中渲染验证**；独立验收记录尚未在运行时持久化 |
| v0.5 | Skills 与策略资源 | **部分**：两份 Skill 已可被真实宿主 `/api/skill` 发现（全局 `<configDir>/skills/` 与项目 `.opencode/skills/`，J25）；**运行时 `skill.loaded` 加载事件与 learned policy 接口仍未实现** |
| v0.6 | 评估器与数据导出 | **部分**：accept.ts（6 项 + 随机 nonce 只写正文 + 临时副本隔离 + 负向控制，ADR-0008）+ record.ts（7 文件证据包）；小型任务证据包已把结果/协作指标分表（`result` / `collaboration`），协作段已含消息读取回执（`readReceipts`/`readsByMember`/`messagesFullyRead`/`unreadMessages`，ADR-0009）；仍无 Skill 加载事件、无脱敏训练轨迹 |
| v0.7 | 可交互产品（CLI/TUI/回放） | Planned |
| v0.8 | 多模型与长期记忆 | Planned |
| v0.9 | 完整评估（A/B/C/D 匹配预算） | **Blocked**：需真实模型预算授权、有效费用数据（aihub `cost` 恒 0）与 Git/CI 授权 |
| v1.0 | 首个正式版本 | Planned |

## 二、分层与当前状态（详见 `docs/ARCHITECTURE.md`）

| 层 | 职责 | 状态 |
|---|---|---|
| L0 OpenCode 宿主 | Provider/Model/Session/Tools/Storage/Events | 只读核实源码；真实 `serve` 加载 `harmes.team` = active |
| L1 团队运行时 | 目标/验收、Session 生命周期、收件箱与唤醒、任务图、预算、取消/暂停/恢复、事件证据、团队管理入口与结果回传、通知治理、文件锁、用量分量账本、只读面板 RPC | Implemented / Unit Tested（95 例，含 panel/gui）/ Real-host stub-verified（闭环、生命周期、重启持久化、消息读取回执、成员生命周期事件、管理入口与结果回传、文件锁、唤醒治理、Skills 发现，J19/J21/J24/J25；终态投递 `msg_` id 修复后 63/63 + 7/7，K10）；真实模型闭环未验证 |
| L2 协作工具 | 23 个 `team_*` 工具（成员 14 + 管理 7 + 文件锁 2）+ 12 个 `harmes.team` RPC 方法（含 3 个只读面板方法） | Implemented / Unit Tested；真实宿主 23/23 暴露给模型（stub 请求 `tools` 列表取证，J25）；面板 RPC 仅在假宿主与夹具上验证 |
| L3 Skills/策略 | 可发现/加载/版本化的 Skill 资源；未来 learned policy 接口 | **部分**：`skills/harmes` 与 `skills/team-collaboration` 可被真实宿主 `/api/skill` 发现（全局/项目路径，J25）；运行时 `skill.loaded` 事件与 learned policy 接口未实现 |
| L4 评估/数据 | 独立验收、结果/协作指标、轨迹导出、脱敏 | **部分**：accept.ts（沙箱副本 + 正文 nonce）+ record.ts；小型任务 `evidence.json` 已分 `result` / `collaboration`，协作段含消息读取回执（ADR-0009）；仍无 Skill 加载事件、工具/文件事件只在 SQLite |

## 三、下一阶段（与 `docs/ARCHITECTURE.md` §7 对齐）

1. **P0 冻结架构边界**：`docs/ARCHITECTURE.md` 已写；明确运行时 / Skills / 评估数据三层职责，OpenCode 核心只做必要适配。
2. **P1 闭环与状态同步**：
   - 已完成：任务创建通知（不计消息预算）、id/姓名寻址与重名/未知错误、`member.offline`、持有任务提示、view 无 undefined（真实宿主 observe RPC 500 修复）、预算账本/熔断时序（ADR-0006/0007）；验收器临时副本隔离 + 正文 nonce（ADR-0008、J16）；真实宿主无模型预检（工具暴露/闭环/生命周期/重启持久化，J19）；消息已读/未读与读取回执（`reads`、`team_observe {markRead:true}`、`message.read`、`unread`/`readBy`，ADR-0009、J21）；成员生命周期事件与状态一致性（`setMemberStatus`、`member.busy/idle/offline/interrupted/resumed`、离线成员约束、初始任务可见性，ADR-0010、J24）；v0.4 团队管理入口、权限与防递归、结果回传、通知治理与空闲唤醒、协作文件锁、Harmes Skills 与发现（ADR-0011、J25）。
   - 未做（待排优先级）：`session.execution.*` 与失败工具调用进入可复核轨迹；运行时 `skill.loaded` 加载/版本记录。
3. **P2 可重复低成本实验环境**：用小型任务验证「独立探索」与「必须汇总私有信息」两种协作需求，自动验收并保存完整事件轨迹；先用 fake/stub 宿主跑通（不花模型费用），再决定真实模型实验。
   - **已完成（fake 宿主 dryrun）**：`tools/small-tasks/` 两任务契约 + 独立验收 + 结果/协作分表证据 + 脚本全链路（EVIDENCE J17，测试 4/4）；限制：脚本成员、无模型调用、私有文件隔离只是任务约束。
   - **下一步（Blocked）**：真实模型 A/B/C 复用同一 contracts/accept，需预算授权与费用口径。
4. **P3 GitHub Skills 作为候选任务与示范来源**：逐个确认许可证、测试可执行性、任务难度与数据隔离。
5. **P4 匹配预算的基线实验**：A 单 Agent / B 多 Agent 无通信 / C 多 Agent 可通信未训练 / D 共享团队奖励训练；先 A/B/C，再决定是否投入 SFT/RL。需真实模型预算授权与可靠费用数据。

## 四、闸门与当前阻塞

- **闸门 A（Git/CI）**：**已解除**——PR #1（`fix/budget-closure`）四批改动均已通过 CI：run `52524993274`（`8c17717`）、run `52526419987`（`94d8a2d`）、run `52528040229`（`0ee2170`，真实宿主无模型预检与证据）与 run `52535611847`（`78ee039`，消息已读回执）的 `repo` 与 `host-compile` 均 **pass**；2026-12-29 经用户授权以 merge commit `090e9d3` 合入 `main`，分支已删除，合并后 `main` CI run `52536149058` 两 job success（EVIDENCE J23）；第十一轮成员生命周期事件（commit `cbb87d5`）由 `main` run `52545442567` 验证两 job success（EVIDENCE J24）；第十二轮 v0.4 团队管理入口（ADR-0011，commit `76e1fad` / `0b04e00`）由 `main` run `52554707251` 验证两 job success（EVIDENCE J25）；第十三轮 v0.4.1（ADR-0012，commit `fce32d3`）由 `main` run `52566146303` 验证两 job success（EVIDENCE K10）。**后续直接在 `main` 上工作，不再建分支**。
- **闸门 B（真实模型费用）**：run-3 暂缓；需用户给出修正语义下的 `tokenBudget`（含 cache.read 的成员增量上限）与 `maxMessages`，并确认 Provider/模型仍为 `aihub/deepseek-v4.1-flash`。
- **费用数据缺口**：run-1/run-2 全部会话 `session_v2.cost = 0.0`，无法区分免费与未计价 → 金额上限未启用；如要按金额控制，需先提供可靠价格/计费数据。

## 五、不依赖闸门、现在就能继续做的事

- Skill 加载记录（L3 最小实现：运行时 `skill.loaded` 事件 + 版本固定 + 对照「用/不用 Skill」；Skill 本身已可被真实宿主发现，见 ADR-0011）。
- 评估数据层：把 `session.execution.*` / 工具调用纳入可复核轨迹（或明确从宿主 SQLite 导出）；脱敏训练轨迹导出。
- 小型合成协作任务的真实模型 A/B/C 实验脚本（P2 契约与验收已就绪；私有文件隔离需先明确是任务约束还是运行时强制）。
- 验收器后续：把小型任务验收接入统一报告格式、结果分级（`PARTIAL_SUCCESS` 等）。

## 六、明确不做

- 不以 Python 模拟器为开发重心；不重写 OpenCode 的模型接入/Session/工具/权限系统；不引入重型多 Agent 框架；不建装饰性 UI。
- 不在真实模型跑通前写「团队一定更强」；不把运行时规则有效或 Skill 提示有效写成「模型学会协作」；不为了 `reward=1` 放宽预算/验收标准/reward 定义。
