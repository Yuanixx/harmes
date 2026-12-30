# Harmes

> 给 Agent 一个共同目标，让它们拥有协作的自由，也让每一次协作都留下可以检查的结果。

中文 | [English](README.en.md)

## 功能

Harmes 是建立在 OpenCode 之上的多 Agent 团队运行时：每个成员运行在独立的 OpenCode 根 Session 中，围绕同一目标自主认领任务、相互沟通、交叉验证并交付，团队状态、消息、预算和事件全程可查。

仓库包含四部分：`plugin/`（OpenCode 插件，主要实现）、`harmes/`（Python 机制原型）、`tools/`（实验与验收工具）、`docs/` 与 `out/`（文档与证据）。

### OpenCode 插件（`plugin/`）

**团队与目标**

- 共享目标、验收标准与约束；目标变更会递增版本并通知全体成员
- 每位成员拥有独立的 OpenCode 根 Session 和消息收件箱；团队最多 16 名成员
- 按任务数确定初始人数（1 项 → 2 人，2–16 项按任务数），运行中随新任务自动补人，只增不减
- 持续团队（`ongoing: true`）：同一批成员跨轮复用，可追加任务或结束；终态团队可用 `handoverFrom` 交接给新团队

**任务与验证**

- 任务创建、认领、释放、完成、交接、带证据的合并/撤销、依赖门禁
- 非作者验证：不能验证自己的任务，且必须附证据
- 任务工作记录增量读取（`afterEventSeq`），上下文丢失后快速对齐
- 成员实时共享当前意图（`team_set_intent`）；空闲成员按需唤醒
- 团队管理：`team_create / team_list / team_status / team_pause / team_resume / team_cancel / team_result / team_record_acceptance`
- 独立验收结果显式记录并持久化，不改变团队 `reward`

**沟通**

- 点对点消息、广播、求助、供助、提案、质疑（`finding` 与质疑必须带证据）
- 消息异步投递（`steer` / `queue`）；已读/未读与读取回执（`team_observe markRead:true`）
- 通知合并、去重、限流，不挤占协作预算

**预算与生命周期**

- 按成员维护 token 增量账本：每人默认 200,000 个新 token（缓存读取不计入个人扣费）；也兼容全队共享 `tokenBudget`
- 75% / 95% 分级提醒，critical 禁止新建任务，超限触发 `budget_exhausted` 熔断并中断所有成员
- 暂停 / 恢复 / 取消；成员 `busy / idle / offline / interrupted / resumed` 事件与真实会话状态对齐
- 团队状态通过 KV 持久化，事件以单调序号推送 SSE（`rpc.harmes.team.event`）

**协作文件锁**

- `team_lock_file / team_unlock_file`：路径规范化、冲突返回持有者、任务完成自动释放、交接转移

**只读团队面板（实验性）**

- `plugin/gui/`：OpenCode GUI 插件（contract 1.23），提供成员 / 任务 / 活动 / 验收 / 资源 / 团队信息多级详情，支持管理器向持续队追加任务
- `tools/panel-demo/`：离线交互原型（演示数据，不连接真实团队）

**工具与 RPC**

- 27 个 `team_*` 工具：成员 17、文件锁 2、管理 8
- 13 个 `harmes.team` RPC 方法：`create`、`get`、`list`、`observe`、`cancel`、`setGoal`、`tell`、`pause`、`resume`、`panelScope`、`panelSnapshot`、`panelEvents`、`panelAddTask`

### Python 原型（`harmes/`）

- 纯标准库实现的团队机制模拟器：共享世界状态、对等通信、任务与文件租约、动态规模、团队记忆、质疑返工、独立验收、赛后复盘、事件回放
- 两个可重复场景与 benchmark（`run_demo.py`、`run_benchmark.py`）

### 工具链（`tools/`）

- `first-task/`：首任务契约、6 项独立验收器（`accept.ts`）、证据记录器（`record.ts`）、假宿主演练（`dryrun.ts`）与运行手册（`RUNBOOK.md`）
- `small-tasks/`：两个小型协作任务（独立探索 / 私有信息汇总）的契约、验收、证据与演练
- `preflight-stub/`：真实 OpenCode 宿主 + 本地 stub provider 的无模型预检
- `panel-demo/`：面板离线交互原型与 CDP 检查
- `skills/`：把仓库内 Skills 同步到 OpenCode 发现目录

## 使用

### 环境要求

- Python 3.10+
- Node 22+
- OpenCode v2.7.0（仅在真实宿主中加载插件时需要）

本地测试无需安装第三方依赖，也不会调用模型 API。

### 本地运行

```bash
# Python 原型
python run_demo.py                          # 两个模拟场景
python run_benchmark.py                     # 2 场景 × 4 模式 benchmark
python -m unittest discover -s tests        # 26 项回归

# OpenCode 插件（假宿主，无模型调用）
cd plugin && node --test test/*.test.ts && cd ..

# 首任务工具链
node --test tools/first-task/*.test.ts
node tools/first-task/dryrun.ts
node tools/first-task/accept.ts <交付目录> --out acceptance.json

# 小型协作任务
node --test tools/small-tasks/*.test.ts
node tools/small-tasks/run.ts

# 真实宿主无模型预检（需要本机有 opencode v2.7.0）
node tools/preflight-stub/run.mjs

# 面板原型与 Skills 同步
node tools/panel-demo/build.mjs --check
node tools/panel-demo/verify.mjs --no-shots
node tools/skills/sync.mjs --check          # 加 --global 同时同步到 ~/.config/opencode/skills
```

### 在 OpenCode 中加载插件

在 OpenCode 配置目录的 `opencode.json` 中加入插件路径：

```json
{ "plugins": ["file:///E:/hermes/plugin"] }
```

启动 `opencode serve --hostname 127.0.0.1 --port 4096` 后，请求 `GET /api/plugin`，看到 `harmes.team` 状态为 `active` 即加载成功。

GUI 面板为实验性插件（`plugin/gui/plugin.toml`），说明见 `docs/PANEL.md`。

### 用团队协作完成任务

在任意 OpenCode 会话（该会话将成为团队 manager）中调用 `team_create` 建队：

```json
team_create {
  "objective": "实现一个……",
  "acceptance": ["验收标准一", "验收标准二"],
  "tasks": [{"title": "交付项 1"}, {"title": "交付项 2"}]
}
```

1. 成员收到共享目标简报后，自行 `team_create_task` / `team_claim` / `team_complete`，并由另一名成员 `team_verify`；
2. manager 用 `team_list` / `team_status` / `team_result` 查看进度、证据与用量；
3. 独立验收后调用 `team_record_acceptance` 记录结果与证据；
4. 持续团队可用 `team_create {"teamID":"T","tasks":[{"title":"…"}]}` 追加任务，用 `team_create {"teamID":"T","finish":true}` 结束本轮。

### 通过 RPC 调用

```bash
curl -sS -X POST http://127.0.0.1:4096/api/rpc/harmes.team/create \
  -H 'content-type: application/json' \
  -d '{"input":{"objective":"……","acceptance":["……"],"members":[{"name":"A"},{"name":"B"}]}}'
```

请求体为 `{"input": ...}`，响应为 `{"output": ...}`；若服务启用了密码，请加 `-u opencode:<password>`。团队事件通过 `GET /api/event` 以 `rpc.harmes.team.event` 推送。完整字段与错误码见 `plugin/README.md`。
