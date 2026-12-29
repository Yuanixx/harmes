# M2 补充：Promise Plugin API 签名再核实（v2.7.0）

> 基线：`anomalyco/opencode` **v2.7.0**，commit `0bca64a044e2313bc4120aabb9b7eef995dcee1c`
> 方式：只读源码（GitHub MCP 读取该 tag 的文件，未创建/修改任何 Git 仓库，未调用任何模型 API）。
> 目的：插件从「假宿主」走向真实 OpenCode 前，把 Promise Plugin API（`@opencode/plugin`）的入参形状逐条核对。
> 结果：**发现 3 处会让真实宿主上失效的假设错误并已修正代码**；其余与 `docs/M2-access-points.md` 一致。

## 1. 已核对的真实签名

| # | API | 真实签名（v2.7.0） | 源码依据 | 对 `plugin/` 的结论 |
|---|---|---|---|---|
| P1 | `Plugin.define` | `define({ id, setup: async (ctx) => cleanup? })` | `packages/plugin/src/promise/plugin.ts`；`packages/plugin/src/README.md` | 与 `entry.ts` 一致；`setup` 返回清理函数或 `void` |
| P2 | `ctx`（Promise） | `{ app, location, options, agent, aisdk, command, credential, event, experimental, integration, mcp, model, permission, plugin, provider, reference, rpc, session, shell, skill, storage, tool, vcs, websearch, worktree }` | `packages/plugin/src/promise/plugin.ts` | 我们用到的 `session/rpc/tool/storage/permission/event/options/location` 全在；**没有** `ctx.logger` 之类可省 |
| P3 | `ctx.options` | `PluginOptions = Readonly<Record<string, any>>` | `packages/plugin/src/options.ts` | 可直接读 `defaultTokenBudget/defaultMaxMessages`（已接入） |
| P4 | `ctx.session.get` | `get({ sessionID })` → `Session.Info` | `packages/client/test/promise.test.ts`（`client.session.get({ sessionID: "ses_test" })`）；`packages/plugin/src/promise/session.ts`（`SessionDomain = Pick<SessionApi, ...>`） | **原来写的是 `get(sessionID)`，错**；已改为对象入参 |
| P5 | `ctx.session.interrupt` | `interrupt({ sessionID, resume? })` → `{ interrupted: true }` | 同 `promise.test.ts`；`promise/session.ts` | **原来是 `interrupt(sessionID)`，错**；已改 |
| P6 | `ctx.session.synthetic` | `synthetic({ sessionID, text, description?, metadata?, delivery?, resume?, id? })` | `promise/session.ts`；`promise.test.ts`（body 保留 `text/delivery/resume`）；`schema/src/session-inbox.ts` 的 `SyntheticPayload{text, description?, metadata?}` 与 `Delivery = "steer" \| "queue"` | 与现有传参一致（`description`/`metadata` 在 payload 里） |
| P7 | `ctx.session.create` 的 `location` | `Location.Ref = { directory, workspaceID? }` | `packages/schema/src/location.ts`（`Ref`）；`promise.test.ts`（`create({ location: { directory } })`） | **原来传整个 `Location.Info`（多 `project`/`id`），已改为只传 `{ directory, workspaceID? }`** |
| P8 | `Session.Info.tokens` | `TokenUsage.Info = { input, output, reasoning, cache: { read, write } }`；`total() = 五者之和` | `packages/schema/src/token-usage.ts` | **原来按平铺数值求和会漏掉 `cache.read/write`（且 `cache` 是对象）**；已按真实结构重写 `sumTokens`（兼容旧 `total`/平铺形状） |
| P9 | `ctx.permission.assert` | 存在：`PermissionDomain = Pick<PermissionApi,"list"\|"get"\|"reply"> & { hook, assert(input: AssertInput.Encoded): Promise<void> }`；`AssertInput = { sessionID, agent?, action, resources, save, metadata, source }` | `packages/plugin/src/promise/permission.ts`；`packages/plugin/src/permission.ts` | 现有调用字段齐全（`resources` 为字符串数组；`save: ["*"]`） |
| P10 | `ctx.event.subscribe` | `subscribe({ types?, signal? })` → `AsyncIterable<SelectedEvent>`；事件形如 `{ id, created, type, data }` | `packages/plugin/src/promise/event.ts`；`promise.test.ts`（`subscribe({ types: ["rpc.example.tick"] })`） | 已用 `types: ["session.execution.started/succeeded/failed/interrupted","session.deleted"]` 订阅；`data.sessionID` 校验收到的都是字符串 |
| P11 | 会话生命周期事件名与字段 | `session.execution.started`、`session.execution.succeeded`、`session.execution.failed`（`data.error.message`）、`session.execution.interrupted`（`data.reason`）、`session.step.started/ended`、`session.deleted`、`session.inbox.cancelled`、`session.revert.committed` | `packages/core/src/plugin/goal.ts`（`ctx.event.subscribe({types:[...]})` 段） | 采用了前五个；未用的 `step.*` 等留给后续 |
| P12 | `ctx.rpc.register` | `register(definition: PortableDefinition, handlers: Record<name,(input, ctx:{signal,error}) => Promise<output>>)`；返回 `{ dispose, events: { emit(name, data) } }` | `packages/plugin/src/promise/rpc.ts`；`promise/registration.ts`；`packages/schema/src/rpc.ts` | `handlers` 第二参数未用，可忽略；`definition` 需 `{id, methods:{name:{input,output}}, events:{name:{schema}}}`，schema 为 `StandardSchemaV1 \| JsonSchema`——我们的 `buildRpcDefinition()` 符合 |
| P13 | `ctx.storage` | `get(key)→Json\|undefined`、`set(key, Json)`、`remove(key)`、`scan({prefix?,...})` | `packages/plugin/src/promise/storage.ts` | 我们用 `get/set`，快照为纯 JSON（`JSON.parse(JSON.stringify)`），符合 |
| P14 | `ctx.tool.transform` | `transform(cb: (editor) => void): Promise<Registration>`（回调**同步**）；`editor.add(Info)`；`Info = { name, description?, input, output?, execute, options?: { namespace?, permission?, codemode? } }` | `packages/plugin/src/promise/tool.ts`；`packages/plugin/src/promise/registration.ts`；`packages/schema/src/tool.ts`（`Options.namespace`）；`README` 的 `tools.add({...})` 示例 | 现有 `namespace:"team"` + `codemode:false` + `permission` 的写法有类型依据；`execute` 返回 `{output, content}` 对应 `Tool.Result`（`content` 可为 string） |
| P15 | 插件配置 | `Config.Plugin = string \| { package: string, options?: Record<string, unknown> }`（config `plugin` 数组）；本地路径经 `localSource` 解析（`./`、`../`、`file://`、绝对路径） | `packages/schema/src/config/plugin.ts`；`packages/plugin/src/source.ts` | RUNBOOK 的「外部加载」写法依据；**未在真实服务上验证** |
| P16 | RPC 的 HTTP 信封 | `POST /api/rpc/:rpcID/:method`，payload `{ input?: unknown }`，success `{ output?: unknown }`，query `LocationQuery` | `packages/protocol/src/groups/rpc.ts`（`RpcInput` / `RpcOutput`） | RUNBOOK 的 curl 写成 `{ "input": <载荷> }`、响应读 `output`；`LocationQuery` 是否需要本轮未验证 |
| P17 | 工具 schema 的 JSON Schema 转换（**真实宿主发现**） | 注册工具时上游调 `standardJsonSchema()`：若 `~standard.jsonSchema` 不存在 → 抛 `Schema vendor "<vendor>" does not support JSON Schema conversion`，该工具被 `Skipping invalid tool registration` 跳过；需要 `~standard.jsonSchema.input/output({ target: "draft-2020-12" }) → JsonObject` | `packages/core/src/tool/runtime.ts::standardJsonSchema`；`packages/core/src/tool.ts`（`schemaMakeError` / `register`） | `core/schema.ts` 已补 11 个构造器的 `jsonSchema`（每次 `cloneJson`）；真实加载 14/14 工具注册；`plugin.test.ts` 第 12 例断言 draft-2020-12 结构 |

## 2. 已修正到代码的 4 处

| 问题 | 旧代码 | 新代码 | 回归用例 |
|---|---|---|---|
| `session.get` 入参 | `ctx.session.get(sessionID)` | `ctx.session.get({ sessionID })` | `plugin.test.ts` → `host adapter...`（假宿主按真实形状实现） |
| `session.interrupt` 入参 | `ctx.session.interrupt(sessionID)` | `ctx.session.interrupt({ sessionID })` | `budget/cancel/goal`（所有 interrupt 调用走新形状） |
| `session.create` 的 `location` | 传整个 `ctx.location` | `toLocationRef()` 只传 `{ directory, workspaceID? }` | `host adapter...` 断言 `createInputs[0].location` 深等于 `{ directory: "/tmp/harmes-fake" }` |
| tokens 求和 | 平铺数值相加（漏 `cache.read/write`） | 按 `TokenUsage.Info` 五字段求和，兼容 `total`/旧形状 | `host adapter...`：`input 100 + output 50 + reasoning 10 + cache.read 40 + cache.write 5 = 205` → `tokensObserved === 205` |

## 3. 由此补上的运行时语义

- **成员忙碌状态**：`ctx.event.subscribe` → `runtime.noteSessionEvent(type, sessionID)`：
  `session.execution.started` → 成员 `working`（事件 `member.busy`）；`succeeded/failed/interrupted` → 无在手任务则 `available`（`member.idle`）；`session.deleted` → `offline`（之后不再被 interrupt / 投递）。未知 session、非 running 团队、offline 成员一律忽略，事件循环不影响状态机。
- **插件默认预算**：`ctx.options.defaultTokenBudget / defaultMaxMessages` 参与建队默认值（显式参数优先）。
- **RPC 审计与暂停/恢复**：`cancel/setGoal/tell` 新增可选 `actor` 并写入对应事件 `data`；新增 `pause` / `resume`（`status: "paused"`，暂停时 interrupt 全体并拒绝变更类工具，恢复时通知全体；`setGoal` 在 paused 下允许）。

## 4. 尚未验证（必须承认）

> 2026-12-29 晚更新：第 1 条已部分过掉——插件已在真实 OpenCode v2.7.0 `serve` 中加载为 `active`，真实 RPC 建队/独立 Session/KV/暂停恢复取消/工具注册均已跑通（`docs/EVIDENCE.md` I 段）。剩余未验证如下。

1. **真实宿主已加载、但只做过无模型冒烟 + 两轮真实模型 run**：`ctx.event.subscribe` 在插件内的实际可用性（权限、类型过滤实现、断线重连行为）只从 run-2 的 `member.busy` 事件侧面看到；`rpc.events.emit` 的 SSE 字节形态与体积上限未单独断言；`permission.assert` 未知 action 的默认策略（run 中未出现 `permission_denied` 证据）。
2. `Session.Info.tokens` 是否把辅助调用（title/generate/compaction）计入总数：`goal.ts` / `session.ts` 注释显示这类 usage 计入会话总量；`tokensObserved` 直接采用 `Session.Info.tokens` 全量（即真实花费口径），未做扣除。真实 run 中这导致预算被逐轮累计的上下文用量快速击穿（EVIDENCE I4–I5、I10）。
3. `Tool.execute` 抛错与 `Tool.Error` 的宿主处理、RPC handler 抛错时宿主的错误 envelope 形态，均未实跑；当前实现遵循源码类型但未验证。
4. `opencode.json` 字段名是 `plugins`（复数）且接受 `"file:///E:/hermes/plugin"`——真实服务上已确认可用；P15 里写的 `plugin` 单数数组名与 `{ package, options }` 形态在本版本真实服务上**未验证**。
