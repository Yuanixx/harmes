# Harmes 架构边界与分层（2026-12-29 冻结）

> 本文冻结 Harmes 的产品边界与分层，避免把「运行时规则有效」「Skill 提示有效」「模型通过训练学会协作」混为同一结论。
> 状态口径同 `docs/CURRENT-STATUS.md`（`Implemented` / `Unit Tested` / `Integrated` / `Real-host stub-verified` / `Live Verified` / `CI Passed` / `Blocked`）。

## 1. 定位与两条主线

Harmes 同时承载两件不同但可组合的事，必须分开评估：

| 主线 | 含义 | 改变的是什么 | 当前阶段 |
|---|---|---|---|
| **系统协作能力** | 提供协作环境与可执行能力：共享目标、任务图、通信、预算、生命周期、验证、证据 | 运行时/工具/协议（不改变模型参数） | 先做可靠（本轮重点） |
| **模型协作能力** | 模型学会何时分工、分享、读取消息、求助、交接与调整计划 | 模型策略（需要训练数据、团队奖励与训练闭环） | 后续；需要 SFT/RL 基础设施 |

**核心原则：Harmes 提供协作环境和可执行能力，Agent 决定怎么用这些能力。**
规则放进运行时能改善行为边界与可靠性，但本身不会让模型参数获得新的协作能力；Skill 是策略材料，不是 RL。

## 2. 分层（插件优先，OpenCode 核心改动最小）

```text
OpenCode（宿主，尽量不改）
├── Provider / Model / Session / Tools / Storage / Events
│
└── Harmes 插件
    ├── L1 团队运行时
    │   ├── 共享目标、约束与验收标准（版本化）
    │   ├── Agent Session 生命周期（独立根 Session、状态同步）
    │   ├── 消息收件箱与异步唤醒（steer / queue、重试、失败记录）
    │   ├── 任务图、认领、释放、交接、完成、验证
    │   ├── 预算、取消、暂停、恢复（token / 消息数 / 金额分开）
    │   └── 事件与证据记录（单调 seq、KV 持久化、SSE 增量）
    │
    ├── L2 Agent 可调用的协作工具（namespace team，23 个）
    │   ├── observe / goal
    │   ├── message / broadcast / propose / challenge / request_help / offer_help
    │   ├── create_task / claim / release / handoff / complete / verify
    │   ├── 团队管理（仅 manager 会话，权限 harmes_team_manage）：
    │   │   create / list / status / pause / resume / cancel / result
    │   └── 协作文件锁：lock_file / unlock_file
    │
    ├── L3 Skills 与策略（可发现、可加载、可记录版本；skill.loaded 未实现）
    │   ├── Skill 资源：skills/harmes（管理器协议）、skills/team-collaboration（队友协议）
    │   ├── 同步副本：.opencode/skills/（仓库）、<configDir>/skills/（全局，tools/skills/sync.mjs）
    │   ├── 协作建议/可选工作方法（不是隐藏的硬编码分工）
    │   └── 未来可替换的 learned policy 接口（未实现）
    │
    └── L4 评估器与数据导出
        ├── 独立验收（accept.ts：6 项固定检查、随机 nonce、负向控制）
        ├── 结果指标与协作指标分开记录
        ├── 证据包（state/events/messages/usage-samples/acceptance/evidence/SUMMARY）
        └── 脱敏训练轨迹导出（未实现；需事件补全）
```

### 各层职责与非目标

| 层 | 负责 | 不负责 / 非目标 | 当前状态（证据） |
|---|---|---|---|
| L0 OpenCode | Provider/Model/Session/Tools/Storage/Events/权限 | 不把 Harmes 逻辑塞进核心；只有插件接口确实不够时才考虑薄适配内建 | 只读核实 v2.7.0 @ `0bca64a`；真实 `serve` 加载 `harmes.team` = active |
| L1 团队运行时 | 身份、成员、持久化、任务归属、消息投递与读取回执、预算、生命周期、完成判定、团队管理入口与结果回传、通知治理、协作文件锁 | 不替 Agent 决定方案；没有中心调度器分派工作；不预设主 Agent/程序员/测试员角色 | Implemented / Unit Tested（41 例）/ Real-host stub-verified（EVIDENCE J12；闭环、生命周期、重启持久化 J19；消息读取回执 ADR-0009/J21；成员生命周期事件与初始任务 ADR-0010/J24；管理入口、结果回传、文件锁、通知治理与空闲唤醒 ADR-0011/J25）；真实模型闭环未验证（run-3 未执行） |
| L2 协作工具 | 暴露 observe/通信/任务/目标/管理/文件锁工具；领域错误可读 | 不自动把消息变成状态修改（除显式 `team_handoff`）；不隐藏任务规则 | Implemented / Unit Tested；真实宿主工具注册 23/23（EVIDENCE J25） |
| L3 Skills/策略 | 发现/加载/版本固定 Skill；记录加载行为；未来 learned policy 接口 | 不把 Skill 内容写死在插件里；不把 Skill 当 RL；不把提示有效当成模型学会 | **部分**：`skills/harmes` 与 `skills/team-collaboration` 已由真实宿主 `/api/skill` 发现（全局 `<configDir>/skills/` 与项目 `.opencode/skills/`，ADR-0011/J25）；运行时 `skill.loaded` 版本/加载记录**未实现**；learned policy 接口未实现 |
| L4 评估/数据 | 独立验收、预算与效率指标、轨迹/事件导出、脱敏 | 不把结果与协作揉成不透明单分；不事后改 reward 定义；不把 dry-run 当 Live Verified | **部分**：accept.ts（临时副本隔离 + 正文 nonce）+ record.ts（7 文件）；小型任务证据包已分 `result` / `collaboration`（ADR-0008），协作段含消息读取回执（ADR-0009）；仍无 Skill 加载事件、工具/文件事件只在 SQLite；`cost` 在 aihub 恒 0 |

## 3. 必须保持的规则（运行时边界）

- **分工**：不预设角色；任务归属、依赖关系明确；成员可自行创建/认领/让出/交接；运行时只维护任务图与规则。
- **证据**：完成需要摘要/证据；`finding`/`challenge` 必须带证据；**验证者不能验证自己的任务**；独立验收由团队之外的工具执行。
- **三项记录分开**：团队终态（`completed`/`budget_exhausted`/`cancelled`）、交付物独立验收结果、模型用量（tokens / 消息数 / 金额）分别记录、分别报告。
- **预算语义**（ADR-0006）：`tokenBudget` 是 token 安全上限（含 `cache.read`，按成员 Session 累计增量之和，token 数量不是金额）；`messageUnits` 仅审计；**金额上限当前未启用**（aihub `cost` 恒 0，无法区分免费与未计价）；不把 token 折算成金额。
- **熔断/生命周期**：达上限转终态、中断全员、账本冻结（`budget_exhausted`/`cancelled`）、保留只读与证据；暂停/取消/恢复传播到全部成员并留事件（成员状态迁移与 `member.busy/idle/offline/interrupted/resumed` 一一对应，离线成员不能行动或接 `handoff`，ADR-0010）。
- **通信**：异步、对等；`steer` 在步边界投递、`queue` 空闲投递；发送瞬时失败重试一次并记录失败；**不要求统一轮次或全员同步等待**。
- **不建中心调度器**：不让编排器替 Agent 规划；否则无法区分性能提升来自协作还是编排器。
- **管理入口（ADR-0011）**：发起会话即 manager（`state.manager.sessionID`），管理工具仅 manager 会话可用（`not_team_manager`）；成员不能建队（`member_cannot_create_team`）；每会话 active 团队默认上限 1（`team_limit`）；预算硬上限默认 1,000,000 tokens / 1000 消息（`budget_limit`）；成员继承发起会话 `agent`/`model`；团队终态向 manager 会话投递一次 `synthetic` 结果（失败记录 `resultDeliveryError`，状态不丢）。
- **通知与唤醒（ADR-0011）**：通知按成员合并、去重（`dedupeKey`）与限流（`notice.rate_limited`），成员 `working` 时不打断；成员执行结束且无在手任务时，若有可认领任务或未读消息，按签名去重唤醒一次（`member.idle_wake`）。
- **文件锁（ADR-0011）**：路径规范化后按 key 加锁，冲突 `file_locked`；仅 owner 可解锁；任务完成/释放、交接、成员离线、团队终态分别自动释放/转移/清理。

## 4. 评估与反馈：结果与协作分开

### 结果指标（Result）

- 独立验收是否通过（accept.ts 6/6）。
- 团队状态是否真实到达 `completed`（全部任务 `verified`，`reward=1`）。
- 是否触及预算/时间限制（`budget_exhausted`、消息上限）。
- Token（含 cache.read）、**费用（仅在数据可靠时）**、墙钟时间、重试次数。

### 协作指标（Collaboration）

- 有多少成员对交付产生了可验证贡献（文件/测试/验证）。
- 是否存在重复实现、竞争写入、冲突交接。
- 消息是否被读取并影响后续行动（已有读取回执 `reads` / `message.read` / `unread` / `readBy`，ADR-0009；「是否影响后续行动」需在轨迹里对照读取时间与后续消息/任务事件）。
- 是否发生有效交接或支援（`task.handoff` / `request_help` / `offer_help`）。
- 是否有非作者验证（`verifiedBy != owner`）。
- 任务状态是否与文件、测试、验收结果一致（run-2 的 t1/t2/t3 open 与文件已存在即反例）。

### 研究用团队奖励（如使用）

- 必须**在实验前固定公式**；例如：成功（独立验收 + 团队 `completed`）是必要条件，成功后再按预算消耗给较小效率奖励。
- 不得在结果出来后调整预算或 reward 定义让某次运行变成成功；`budget_exhausted` 不因交付物 6/6 改写为 `completed`。

### 对照矩阵（匹配预算与任务难度；测试任务与训练任务隔离）

| 组别 | 用途 |
|---|---|
| A 单 Agent | 任务基线 |
| B 多 Agent、无通信 | 测量并行采样收益 |
| C 多 Agent、可通信、未训练策略 | 当前模型 + 运行时能力（Harmes 现状） |
| D 多 Agent、共享团队奖励训练 | 协作策略训练增益（未来） |

团队要优于**相同计算预算**下的单体或 best-of-N，才能说明协作本身带来提升。

## 5. Skills 放进 Harmes 的方式

- **资源化**：Skill 是可发现、可加载、可记录版本的策略资源，不写死在插件代码里。
- **内容**：适用条件与能力说明、工具调用示例、可复用流程、成功/失败示例、对应测试/验收命令。
- **记录**：运行时记录每个 Agent 加载了哪个 Skill、版本、来源、在哪个任务阶段加载（建议事件 `skill.loaded {skillID, version, source, taskID?}`，**尚未实现**），以便对照「用 Skill」与「不用 Skill」。Skill 本身已可被真实宿主发现（`/api/skill`，ADR-0011/J25），但「发现」不等于「加载行为已记录」。
- **用途**：提示/知识增强 → SFT 示范轨迹 → 偏好数据 → RL 环境中的工具/任务/奖励设计。
- **边界**：Skill 本身不是 RL；训练策略还需要可执行环境、重复采样的团队尝试、独立奖励、训练栈与更新模型的概率/梯度接口；OpenCode 的黑盒模型 API 适合运行实验与收集轨迹，未必能直接承担 s³ 式策略优化。

## 6. 与 s³ 的关系（借鉴与不宣称）

- 借鉴：不预设角色、团队作为奖励单位、异步通信由 Agent 自主决定、对照关闭通信/个体奖励/轨迹模仿、匹配预算并检查是否超过 best-of-N、从轨迹观察组织方式。
- 不宣称：当前没有训练闭环、没有 learned policy、没有「团队一定更强」的结论；run-2 只证明「真实模型团队能产出通过独立验收的交付物，但未完成团队闭环」。

## 7. 结合当前进度的下一阶段

| 步骤 | 内容 | 状态 / 阻塞 |
|---|---|---|
| P0 冻结架构边界 | 本文档 + `docs/ROADMAP.md` 更新；代码层边界与现有 ADR 对齐 | 本轮完成（文档） |
| P1 修闭环与状态同步 | 已完成：任务创建通知、id/姓名寻址、`member.offline`、持有任务提示、view JSON 安全、预算/熔断时序（ADR-0007、EVIDENCE J12/J13）；真实宿主无模型预检（工具暴露/闭环/生命周期/重启持久化，J19）；消息已读/未读与读取回执（ADR-0009、J21）；成员生命周期事件与状态一致性、离线成员约束、初始任务可见性（ADR-0010、J24）；v0.4 团队管理入口、权限、结果回传、通知治理、空闲唤醒、文件锁与 Harmes Skills（ADR-0011、J25） | 机制已实现并本地/stub 验证；**真实模型行为待 run-3** |
| P1 剩余缺口 | `session.execution.*`/失败工具调用进入可复核轨迹；运行时 `skill.loaded` 加载/版本记录（Skill 发现已验证：ADR-0011） | 未实现；需决定优先级 |
| P2 可重复低成本实验环境 | 小型任务验证「独立探索」与「必须汇总私有信息」两种协作需求；自动验收 + 完整事件轨迹；无真实模型可用 stub/fake 先跑通 | **fake 宿主 dryrun 已完成**：`tools/small-tasks/` 两任务契约 + 独立验收 + 结果/协作分表证据（EVIDENCE J17，测试 4/4）；限制：脚本成员、无模型、私有文件隔离只是任务约束；真实模型 A/B/C 未跑 |
| P3 GitHub Skills 作为候选任务/示范来源 | 逐个确认许可证、测试可执行性、任务难度、数据隔离 | 未开始 |
| P4 匹配预算基线实验 | 先 A/B/C，再决定是否投入 SFT/RL | **Blocked**：需真实模型预算授权 + 有效费用数据；两批改动已过 CI（PR #1 runs `52524993274`、`52526419987`） |

## 8. 明确不做

- 不把 Python 模拟器当开发重心；不重写 OpenCode 的模型接入/Session/工具/权限系统；不引入重型多 Agent 框架。
- 不在真实模型跑通前写「团队一定更强」；不把 dry-run / stub 验证写成 `Live Verified`；不把 Skill 提示有效写成模型学会协作。
- 不建装饰性 UI；不为了 `reward=1` 放宽预算、验收标准或 reward 定义。
