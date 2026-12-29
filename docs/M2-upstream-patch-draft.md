# M2 上游落盘草案（仓库闸门开后照此执行；**未编译、未执行**）

> 依据：ADR-0001（先外部插件、真机通过后再内建化）与 `docs/M2-access-points.md` §9。
> 本文件只是落点与改动清单草案；**没有在真实 checkout 里验证过 import 路径、tsconfig 与类型**。

## 0. 两条落地路径（按风险从低到高）

| 路径 | 做法 | 上游 diff | 前提 |
|---|---|---|---|
| A. 外部插件（先做） | 把 `plugin/` 作为本地包，配置 `plugin: [{ package: "<path-or-package>", options: { defaultTokenBudget, defaultMaxMessages } }]`（`Config.Plugin.Entry`，`packages/schema/src/config/plugin.ts`；本地路径由 `packages/plugin/src/source.ts::localSource` 解析） | 零（只在用户 config 里加一行） | **未验证**真实服务如何解析本地 `package`；`@opencode/plugin` 只在 OpenCode 进程内可解析 |
| B. 内建化（真机通过后） | 把 `plugin/src/**` 落到 `packages/core/src/plugin/harmes/`，入口 `packages/core/src/plugin/harmes.ts`，在 `packages/core/src/plugin/internal.ts` 的 `pre` 列表注册（同 GoalPlugin.Plugin） | 新增目录 + 1 行注册 | 需按上游 tsconfig 处理 import 扩展名；需 `bun typecheck`；RPC id 按上游惯例改 `opencode.harmes`（外部版是 `harmes.team`） |

## 1. 文件映射（路径 B）

| 本仓库 | 上游落点 | 备注 |
|---|---|---|
| `plugin/src/core/schema.ts` | `packages/core/src/plugin/harmes/schema.ts` | 自带的 Standard Schema 校验器（零依赖）；`Tool.ValueSchema` / `PortableMethod` 均接受 `StandardSchemaV1`，原则可行，待 typecheck |
| `plugin/src/core/types.ts` | `.../harmes/types.ts` | 纯类型 |
| `plugin/src/core/runtime.ts` | `.../harmes/runtime.ts` | 运行时；宿主接口 `TeamHost` / `StateStore` 不变 |
| `plugin/src/core/tools.ts` | `.../harmes/tools.ts` | 14 个 `team_*` 工具 |
| `plugin/src/core/rpc.ts` | `.../harmes/rpc.ts` | 9 个方法 + `event`；等价于 `packages/schema/src/harmes.ts` 里的 `Rpc.define`（上游是 Effect Schema，可保留 Standard Schema 版本，也可改写为 Effect Schema 后删掉 `schema.ts`） |
| `plugin/src/install.ts` | `.../harmes/install.ts` | 适配层，改为接收上游 `@opencode/plugin`（Promise）或 `@opencode/plugin/effect`（Effect）的 ctx；**优先用 Promise ctx（与外部版同构），少改代码** |
| `plugin/src/entry.ts` | — | 内建化后不需要；注册改在 `internal.ts` |
| `plugin/test/*` | `packages/core/test/plugin/harmes*.test.ts` | 假宿主用例可平移，建议把假宿主改为 `@opencode/plugin` 的测试宿主（若上游有现成 mock 则用上游的） |

## 2. 内建入口草图（待 typecheck）

```ts
// packages/core/src/plugin/harmes.ts  —— 草案，未编译
import { define } from "@opencode/plugin/effect/plugin"
import { Effect } from "effect"
import { installHarmes } from "./harmes/install.ts"   // 需按上游 tsconfig 调整扩展名

export const Plugin = define({
  id: "opencode.harmes",             // 上游惯例：opencode.<name>（对比 opencode.goal）
  effect: Effect.fn(function* (ctx) {
    const handle = yield* Effect.tryPromise({
      try: () => installHarmes(ctx as any, {}),
      catch: (error) => (error instanceof Error ? error : new Error(String(error))),
    })
    yield* Effect.addFinalizer(() => Effect.promise(() => handle.dispose()))
  }),
})
```

`packages/core/src/plugin/internal.ts`：在 `pre` 数组加 `HarmesPlugin.Plugin`（与 `GoalPlugin.Plugin` 同位置）。

## 3. 进上游前必须用 `bun typecheck` 过一遍的风险点

1. 相对 import 的 `.ts` 扩展名（本仓库 Node 22 直跑；上游 bundler/tsconfig 可能要求 `.js` 或无扩展名）。
2. `installHarmes(ctx)` 的 ctx 适配：外部版用 Promise API `Context`（对象形状见 `docs/M2-promise-api-verified.md` P2）；
   内建 Effect 版 `ctx` 形状不同（`ctx.session.get({sessionID})` 在 Effect 里返回 Effect 而非 Promise）——
   先走「包一层把 Effect ctx 的每个调用 `Effect.runPromise`」或直接保留外部版为 Through config 路径 A。
3. `ctx.rpc.register` 的 `PortableDefinition` 泛型与 `events.emit` 的类型（`Rpc.EventInput<D>`）；多方法 schema 的泛型推断未编译过。
4. `ctx.tool.transform` 回调用 `editor.add(...)` 的具体 `Info` 类型；`namespace: "team"` 是否被内建工具允许（`Tool.Options.namespace` 存在，未验证内建路径）。
5. `ctx.storage.get/set` 的值是 `Schema.Json`：`TeamState` 里字段全是 JSON 可编码类型（`undefined` 字段不会出现在 JSON 快照里）。
6. `Effect` 生命周期：`Effect.addFinalizer` / scope 与 `handle.dispose()`（中止事件订阅、dispose RPC 注册）是否匹配上游插件卸载语义。
7. 内建插件 id 变更后：RPC 事件类型变成 `rpc.opencode.harmes.event`，RPC 路径变成 `/api/rpc/opencode.harmes/<method>`——
   所有文档/脚本（`tools/first-task/RUNBOOK.md`、`create-c.example.json` 用法）需同步改。

## 4. 首个 PR 拆分建议（沿用 M2-repo-prep）

- PR01：baseline/Actions 适配（不改上游代码）。
- PR02：`packages/core/src/plugin/harmes/**` + `internal.ts` 一行注册 + 测试（本目录）。
- 之后单独 PR：把 `rpc.ts` 提升到 `packages/schema/src/harmes.ts`（若决定按上游惯例用 Effect Schema 定义）。
