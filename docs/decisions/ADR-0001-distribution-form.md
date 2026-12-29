# ADR-0001：首个落地形态 = 外部插件优先，内建第二

- 状态：Accepted（2026-12-29，由开发 Agent 自行决定）
- 相关：`plugin/README.md`、`docs/M2-access-points.md` §9

## 决定

v0.3 先以**独立外部插件包**（`plugin/`，id `harmes.team`）接入 OpenCode，**不修改上游任何文件**；
在真实 OpenCode 副本里跑通类型检查、集成测试与一次真实模型任务后，再提内建化 PR
（`packages/core/src/plugin/harmes.ts` + 注册一行 + `packages/schema` 版 RPC 定义）。

## 理由

- M2 已核实：插件接口足够完成建队、独立 Session、投递、KV、RPC、SSE 事件、权限与 `team_*` 工具，
  无需触碰 runner / EventFeed / Session。
- 外部形态对上游零侵入，能持续 rebase；团队状态与接口不稳时改核心的返工成本最高。
- 若插件接口在真实仓库里不够用（编译/运行才发现），再升级为内建，损失仅一个薄包装层。

## 触发重新评估的条件

1. 外部插件无法拿到 `ctx.tool.transform` / `ctx.rpc.register` / `ctx.session.*` 中任意一项；
2. 上游评审明确要求内建；
3. 需要 `ctx.event.subscribe`、自定义 schema 表或跨插件共享状态而后两者插件边界不提供。
