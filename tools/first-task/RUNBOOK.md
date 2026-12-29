# 首任务 RUNBOOK（ADR-0003 / ADR-0005）

> 状态：**离线准备已演练通过**（`dryrun.ts`，假宿主 + 脚本化成员 + 夹具交付物），
> 需要真实 OpenCode 服务与付费模型的部分**尚未执行**——分别需要「仓库闸门」和「费用闸门」被授权。
> 未执行的命令在下面都标了 `[未执行]`；不要把演练结果当作 Live Verified。

## 0. 冻结的契约

- 目标、6 条验收标准、约束、3 名成员、预算：`contract.ts`（`OBJECTIVE` / `ACCEPTANCE` / `CONSTRAINTS` / `BUDGET`）。
- 建队载荷：`create-c.example.json`（由 `buildCreatePayload()` 生成，已被 `first-task.test.ts` 验证能通过 `createTeamSchema`）。
- 交付契约：交付目录根部有 `kb.mjs` / `kb.py` / `kb.ts` / `kb.js` / `kb.cmd` 之一，
  支持 `add <file>`、`list`、`search <query>`、`delete <file>`。

## 1. 前置（开闸后才做）

1. **仓库闸门**：按 ADR-0001，插件以 `packages/core/src/plugin/harmes.ts`（+ `harmes/` 目录）落盘并在
   `packages/core/src/plugin/internal.ts` 注册；在真实 checkout 内跑 `bun typecheck` 与上游测试。
   外部加载备选：`opencode.json` 的 `plugin` 数组接受 `{ package, options }`（`packages/schema/src/config/plugin.ts`），
   本地路径经 `packages/plugin/src/source.ts` 的 `localSource()` 解析（`./`、`../`、`file://`、绝对路径）——**[未执行] 需核对**。
2. **费用闸门**：用户明确授权真实模型调用及预算上限（本任务按 ADR-0003：`tokenBudget=200000`、`maxMessages=60`）。
3. OpenCode 服务在本机启动（默认端口以实际为准），三组模式各用**独立空工作区**：
   `out/first-task/A/workspace`、`out/first-task/B/workspace`、`out/first-task/C/workspace`。
   把 `.opencode/skills/team-collaboration/SKILL.md` 复制进每个工作区的 `.opencode/skills/team-collaboration/`
   （或装到 OpenCode 全局 skills 目录），让成员能读到协作协议——**skill 是否被真实 OpenCode 自动提供给成员模型，未在真实宿主验证**；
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

# 2.5 证据包（state.json / events.jsonl / messages.jsonl / acceptance.json / evidence.json / SUMMARY.md）
node tools/first-task/record.ts \
  --state out/first-task/C/state.json \
  --acceptance out/first-task/C/acceptance.json \
  --deliverable out/first-task/C/workspace \
  --out out/first-task/C/evidence \
  --mode C --driver "OpenCode + default model + Harmes team plugin" \
  --models '[{"providerID":"<...>","modelID":"<...>"}]'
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
