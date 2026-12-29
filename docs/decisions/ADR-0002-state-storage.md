# ADR-0002：团队状态数据层 = 单 team 单 KV 键 + 进程内互斥（单写者）

- 状态：Accepted（2026-12-29，由开发 Agent 自行决定）
- 相关：`plugin/src/install.ts`（`createKvStore`）、`plugin/src/core/runtime.ts`（`KeyedMutex` / `tx`）

## 决定

v0.3 每个团队的全部状态（goal / members / tasks / messages / events / budget）存为**一个 KV JSON 值**
（键 `team/<id>`，另有 `teams/index`），所有变更经**进程内 per-team 互斥锁 + 先读后写**串行化；
接受**单写者（单进程）约束**，暂不建 SQL 表、不做跨进程 CAS。

## 理由

- 官方 `opencode.goal` 同构范式（`ctx.storage` + `KeyedMutex`）；v1 团队规模（≤5 人、≤百条消息）下 JSON 足够。
- 跨进程原子性会引入新表/迁移/锁协议，在真实模型闭环跑通前投入收益最低。

## 已知代价与升级触发条件

- 多进程共用同一 SQLite KV 时不保证互斥 → 若 OpenCode 以多实例运行同一数据目录，必须升级。
- 单值读写成本随事件/消息线性增长 → 若单队状态 > 256 KB 或需要按成员/状态查询、分页，升级为独立表或事件表。
- 升级路径：`StateStore` 接口不变，替换 `createKvStore` 为 SQL 实现；`runtime.tx` 改为事务/乐观锁（version 列 CAS）。
