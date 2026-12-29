# ADR-0008：验收器沙箱隔离、正文 nonce 与小型协作任务契约

- 状态：`Accepted`（2026-12-29）
- 相关：ADR-0005（首任务验收契约）、ADR-0006（预算语义）、`docs/ARCHITECTURE.md` §4/§7、EVIDENCE J16/J17

## 背景

1. `tools/first-task/accept.ts` 直接在交付目录内运行 CLI 与自带测试：`kb.mjs` 按 `cwd` 写 `.kb/notes.json`，
   导致验收一次就改动一次交付目录（dryrun 的 `deliverable/.kb/notes.json` 被反复改写并进入 Git）。
2. `no_hardcoded_data` 的随机 nonce 同时写进文件名与正文，`names.every(name => name.includes(nonce))` 恒真；
   `search(nonce)` 只命中文件名也能通过，无法证明索引了正文。
3. 下一阶段（P2）需要一个可重复、低成本、无模型的实验环境，先验证「独立探索」与「必须汇总私有信息」两种协作需求，
   并把结果指标与协作指标分开记录（`docs/ARCHITECTURE.md` §4）。

## 决定

1. **验收在临时副本中运行**：`runAcceptance` 把交付目录复制到 `mkdtemp` 下的 `deliverable/`（跳过 `.git`、`.kb`、
   `__pycache__`、`.pytest_cache`、`.mypy_cache`），所有自带测试与 CLI 检查都在副本内执行；`report.dir` 仍指向原始交付目录，
   新增 `isolated: true` 字段说明检查跑在副本上。验收不修改被验收的目录。
2. **nonce 只写正文**：`report.nonce` 只出现在三篇临时文档的正文；文件名使用独立的随机 `fileTag`。
   `no_hardcoded_data` 同时断言「文件名不含 nonce」与「`search(nonce)` 命中全部 3 篇」，只按文件名匹配或写死数据的实现必然失败。
3. **两个小型合成任务**（`tools/small-tasks/`）：`independent_exploration`（三份文件各找 1 条 `flag=1` 记录并合并）与
   `private_aggregation`（三条私有线索求和 + 词排序，任何单条线索都不足）。每轮随机生成 code / 整数 / 词；
   `accept.ts` 只读 `answer.json` 对照 ground truth；`run.ts` 在 FakeOpenCode 上以脚本成员跑通全链路并输出证据包。
4. **结果指标与协作指标分表**：`evidence.json` 的 `result` 与 `collaboration` 两段分别记录，`SUMMARY.md` 分节展示；
   不合成不透明总分。预算沿用 ADR-0006 语义（含 `cache.read` 的成员增量，token 数量不是金额，费用上限未启用）。

## 后果

- 验收器不再污染交付目录；dryrun 交付目录恢复为干净的 fixture 副本（`.kb/notes.json` 删除）。
- run-2 真实交付物用新验收器复跑仍 6/6 ACCEPTED（8633 ms），且验收前后工作区无变化。
- `tools/first-task` 测试 5 → 6（新增「只按文件名搜索的实现被拒」负向用例）；`tools/small-tasks` 4 例；
  CI 增加 small-tasks 测试与 dry-run 步骤。
- 限制：`private_aggregation` 的私有文件隔离目前只是任务约束，运行时未按成员限制文件读取；
  小型任务的 dry-run 不调用模型，`tokensObserved` 为模拟值，不构成 `Live Verified` 或协作收益证据。
