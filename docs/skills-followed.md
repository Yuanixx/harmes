# 本轮参照的 GitHub 前三 Skill（按热度 + 相关性选出）

选法：在 GitHub 按 `stars` 排序检索 `topic:agent-skills`、`opencode`、`multi-agent orchestration` 等关键词，
再按“与本次任务（为 OpenCode 构建多 Agent 团队运行时）的相关性”取前三。星数为 2026-12-29 检索时的观测值。

| 排名 | 仓库 | 星数 | 为什么相关 |
|---|---|---|---|
| 1 | [anthropics/skills](https://github.com/anthropics/skills) | 213,319 | Agent Skill 的事实规范：`SKILL.md` + YAML frontmatter（仅 `name`、`description`）+ 渐进披露 |
| 2 | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) | 127,302 | 工程生命周期方法：DEFINE→PLAN→BUILD→VERIFY→REVIEW→SHIP；SKILL.md 含 Verification / Red Flags 等证据要求 |
| 3 | [tt-a1i/archify](https://github.com/tt-a1i/archify) | 115,189 | 代码库架构分析与**自包含交互式 HTML** 交付：类型化 IR → 校验 → 交付；支持 opencode |

（同类但本轮未采用：`oh-my-openagent` 71,668（OpenCode 编排）、`paperclipai/paperclip` 125,119（多 Agent 管理）、`wshobson/agents` 44,233（subagents marketplace）——
它们更多是“产品/框架”，本轮目标是自己实现团队运行时，采用会引入重依赖，故只借鉴思路。）

## 逐条落地证据

### 1) anthropics/skills —— 技能规范

- 产出 `.opencode/skills/team-collaboration/SKILL.md`：独立目录、YAML frontmatter 只有 `name` 与 `description`、
  正文是可直接执行的协作协议；渐进披露（SKILL.md 短，细节指向 `docs/` 与工具列表）。
- 仓库内新增的任何说明均按“自包含文件夹 + 入口文件”组织（`harmes/`、`docs/`、`tests/`）。

### 2) addyosmani/agent-skills —— 工程生命周期与证据要求

- DEFINE：`docs/M0-baseline.md` 固定基线、版本、许可证、风险（Actions）。
- PLAN：把“Harmes 六系统”拆成可验证的小模块（`harmes/*.py` 每个对应一类机制），先跑通 3 成员闭环。
- BUILD：小步实现，每个模块写完立刻跑真实场景（不是事后补测试）。
- VERIFY：`tests/test_runtime.py` 7 个用例全绿；验收 C1–C6 真实子进程执行；README 只写已跑通的命令。
- REVIEW：`docs/M1-opencode-architecture.md` 对每条结论标注来源，未验证处显式列在“尚未验证/风险”。
- 技能结构借鉴：`.opencode/skills/team-collaboration/SKILL.md` 含 Overview / When to Use / Process /
  **Rationalizations（借口与反驳）** / Red Flags / **Verification**。

### 3) tt-a1i/archify —— 架构分析 + 自包含交互 HTML

- 架构分析：M1 报告从真实代码树与 `specs/v2/*.md` 取证，并给出模块→落点映射（相当于它的“诊断”输出）。
- 交付物：`out/replay.html` 是**单文件、离线可打开、无外部依赖**的交互报告（运行切换、逐步回放、通信记录、复盘），
  对应 archify 的 “single self-contained interactive HTML”。
- 证据与校验：
  - 证据台账：`docs/EVIDENCE.md`（每条结论 → 来源）。
  - 机械校验：报告 JSON 可被 `json.load` 解析；HTML 内占位符 `__META__`/`__DATA__` 已全部替换；
    内联脚本通过 `node --check` 语法检查（结果记录在 EVIDENCE.md）。
