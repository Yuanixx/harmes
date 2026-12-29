# Harmes 路线图与下一步

> 更新：2026-12-29 · 基线 `anomalyco/opencode` v2.7.0 @ `0bca64a`
> 版本号只是里程碑标签，**不代替验收结果**；状态口径同 `docs/CURRENT-STATUS.md`。

## 一、版本位置

| 版本 | 目标 | 核心验收 | 状态 |
|---|---|---|---|
| v0.2 | Python 协作模拟器 | 26 测试全绿；2 场景 × 4 模式 × 3 种子 benchmark；交互回放 | **已完成（Simulated）** |
| v0.3 | OpenCode 真实多会话 + 插件团队运行时 | 3 个独立 Session、共享目标、对等通信、自主任务、统一取消/预算；**真实模型跑通一次自主协作** | **进行中**：插件侧 Implemented + Unit Tested（假宿主 11 用例）；真实模型部分 **Blocked**（离线验收/证据链路已就绪并在 dryrun 跑通） |
| v0.4 | 自主团队运行时 | 动态任务图、成员生命周期、状态机、事件回放 | Planned |
| v0.5 | 动态团队协作 | 支援/交接/证据质疑/返工/动态协调 | Planned（v0.2 仅在模拟器里验证过机制） |
| v0.6 | 可靠并发执行 | 文件租约落到真实写入路径、worktree 隔离、预算预留结算、故障恢复 | Planned |
| v0.7 | 可交互产品 | CLI `opencode harmes`、TUI 团队面板、实时状态与用户干预 | Planned |
| v0.8 | 多模型与长期记忆 | 真实 Provider 混合编队、四层记忆 | Planned |
| v0.9 | 完整评估 | 真实模型 benchmark（A/B/C + 消融） | Blocked（付费授权） |
| v1.0 | 首个正式版本 | 用户可直接使用；上游可持续同步 | Planned |

## 二、阶段状态（M0–M18）

| 阶段 | 内容 | 状态 | 备注 |
|---|---|---|---|
| M0 | 仓库与基线 | 部分 | 基线/许可证/28 workflow 清单已核；**Fork/副本/原版构建基线未做（Blocked）** |
| M1 | 源码级接入研究 | 完成 | `docs/M1-opencode-architecture.md` + `docs/M2-access-points.md` 更正 |
| M2 | 真实 Agent 最小协作闭环 | 插件侧完成，真实模型未做 | `plugin/`（Promise API 入参已按源码再核，11 用例）；真实模型 **Blocked** |
| M3 | 完整团队生命周期 | 部分 | `running ↔ paused` 已实现（pause/resume + 通知 + 拒绝变更）；成员 `working/available/offline` 由会话事件驱动；RESUMING/VERIFYING 等仍 Planned |
| M4 | 完整对等通信 | 部分（最小） | v0.3 已有 11 种 performative + steer/queue；线程/回复/延迟/合并/去重 Planned |
| M5 | 共享世界状态 | Planned | v0.2 有模拟版；v0.3 只有 goal/members/tasks/messages/budget |
| M6 | 自主任务管理 | 部分 | v0.3：建/认领/释放/完成/依赖门禁；拆分合并、阻塞标记、重开 Planned |
| M7 | 动态协调 | Planned | v0.2 模拟过；v0.3 未做 |
| M8 | 文件并发与冲突 | Planned | v0.3 未接写入路径；v0.2 只有模拟租约 |
| M9 | 预算与动态编队 | 部分 | v0.3：消息预算 + 观测用量熔断（按 `TokenUsage.Info` 五字段）；预留-结算、编队 Planned |
| M10 | 多模型混合 | Planned | 会话创建已预留 `model` 字段透传 |
| M11 | 团队记忆 | Planned | v0.2 模拟策略记忆 |
| M12 | 失败恢复 | Planned | v0.3 有 KV 恢复与取消；重试/崩溃/停摆未做 |
| M13 | 验收与统一收益 | 部分 | v0.3：非作者+证据验证、共享 reward；独立验收器（6 项 + 随机 nonce + 负向控制）离线完成（`tools/first-task/`）；接入真实 OpenCode/首跑 Blocked |
| M14 | CLI/TUI/回放 | Planned | `out/replay.html` 是 v0.2 模拟器回放 |
| M15 | 真实模型 benchmark | Blocked | 付费授权 + 真实宿主；RUNBOOK 已写 |
| M16 | 复盘与持续改进 | Planned | v0.2 有模拟器复盘 |
| M17 | 工程质量与测试 | 部分 | v0.3 假宿主 11 用例 + 首任务工具链 5 用例 + v0.2 26 测试；故障注入/真实集成测试 Planned |
| M18 | GitHub 与 CI/CD | Blocked | 等仓库授权；工作流适配清单见 `docs/M2-repo-prep.md` |

## 三、两道授权闸门

**闸门 A（仓库）**：目标仓库、本地 OpenCode 副本路径、开发分支、本地→云端推送授权，四项仍待用户确认（`docs/M2-repo-prep.md`）。
在此之前**不** Fork、不克隆、不建库、不推送。解除后可立即做：把 `plugin/` 按上游结构落盘 → `bun typecheck` →
真实 OpenCode 进程内跑集成测试 → 原版回归基线 → 首批 PR（PR01 基线/Actions 适配、PR02 团队会话与生命周期）。

**闸门 B（真实模型费用）**：任何付费模型调用需用户明确授权（模型/Provider、总预算上限）。
在此之前不发起任何模型 API 请求，真实模型闭环相关项全部保持 `Blocked`，文档中如实标注。
首跑配置已由开发 Agent 自行定死在 `docs/decisions/ADR-0003-first-real-task.md`，开闸即可执行；工程形态、数据层与 v0.3 口径见 ADR-0001/0002/0004。

## 四、不依赖闸门、现在就能继续做的事

已在本轮完成（2026-12-29 晚）：

- [x] **插件贴近真实 OpenCode 语义**：按 v2.7.0 源码再核 Promise API——修正 `session.get/interrupt` 对象入参、
      `location` 只传 `Location.Ref`、`tokens` 五字段求和；接入 `ctx.options` 默认预算；`ctx.event.subscribe`
      驱动成员 `working/available/offline`；RPC 补 `actor` 审计与 `pause/resume` 状态机。
      （`docs/M2-promise-api-verified.md`、11 个插件用例）
- [x] **为真实模型首跑做准备（不花钱）**：ADR-0005 固定 CLI 契约与 6 项机器检查；独立验收器（随机 nonce、
      临时 HOME 隔离、负向控制）；证据记录器（6 文件 bundle，`harmes.first-task.evidence.v1`）；假宿主全链路演练
      `out/first-task/dryrun/`；`RUNBOOK.md`。
- [x] **v0.2 回归**：Python 26 测试仍全绿；未扩展模拟器场景。

仍待闸门开后（或授权后）才能做：

1. 真实 OpenCode 内 `bun typecheck` + 集成测试 + 原版回归基线（需要仓库副本授权）。
2. 把 `plugin/` 按上游结构落盘并提首批 PR（需要仓库授权；清单 `docs/M2-repo-prep.md`）。
3. 真实模型 A/B/C 首跑（需要费用授权 + 可运行宿主）：C 组按 `tools/first-task/RUNBOOK.md` 执行；
   A/B 组需要补「transcript/token 导出」脚本（真实宿主字段未验证，尚未实现）。
4. M3 之后的完整生命周期（RESUMING/VERIFYING）、线程/回执、共享世界状态、文件租约、动态协调/编队、多模型、长期记忆、CLI/TUI。

## 五、明确不做

- 不再以 Python 模拟器为开发重心；不重写 OpenCode 的模型接入/Session/工具/权限系统；不引入重型多 Agent 框架；
  不建装饰性 UI（真实闭环前）；不在真实模型跑通前写“团队一定更强”的结论。
