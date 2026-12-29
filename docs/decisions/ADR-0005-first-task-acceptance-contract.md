# ADR-0005：首任务验收契约（机器可验的 6 项 + CLI 契约）

- 状态：Accepted（2026-12-29，开发 Agent 自行决定；不改 ADR-0003 的任务、成员、预算、对照设计）
- 相关：`docs/decisions/ADR-0003-first-real-task.md`、`docs/decisions/ADR-0004-v03-acceptance.md`、`tools/first-task/`

## 背景

ADR-0003 定了「个人知识库 + 6 项验收」，但「CLI 可用」「中文全文搜索可用」若不定义**可被独立脚本观察的接口**，
独立验收器就无法在模型任意实现（Python / Node / 任意存储格式）上自动执行，容易退化成人工目测。

## 决定

1. **CLI 契约（固定，写入团队目标约束）**：交付目录根部提供 `kb.mjs` / `kb.py` / `kb.ts` / `kb.js` / `kb.cmd` 之一，支持：
   - `add <file>`：把 UTF-8 文本文件加入知识库；同一路径重复 add 视为更新、不产生重复项；
   - `list`：每行一个已存文档，行内包含原始文件名（basename）；
   - `search <query>`：子串匹配（中文必须可用），每行一个命中文档并含 basename；**无命中输出为空且退出码 0**；
   - `delete <file>`：用 add 时的同一路径删除；删除后 `list` 与 `search` 都不再出现。
   - 数据只存本地文件；每次调用独立进程（不得依赖常驻进程/内存态）。
2. **6 项机器检查**（`tools/first-task/accept.ts`，每次运行生成随机 12 位 hex nonce）：
   `storage`（add×3 → 新进程 list 仍在 → 重复 add 不重复）、`chinese_search`（3 个互斥中文词各自只命中对应文档 + nonce 命中 3 篇 + 无命中为空且退出码 0）、
   `cli_roundtrip`（delete B → list/search 不再命中 B；delete C → list 只剩 A）、
   `automated_tests`（`package.json` scripts.test / `node --test` / `pytest` 或 `unittest` / cargo / go 自动识别，全部退出码 0）、
   `no_hardcoded_data`（nonce 仅存在于本次临时文档，写死答案必失败）、`readme`（README.md ≥200 字符且含 add/list/search/delete）。
3. **验收器与被测物隔离**：验收器不读被测实现源码、不信任其自测结论（自测必须过，但仅自测不够）；
   CLI 调用在临时 HOME（`HOME/USERPROFILE/XDG_DATA_HOME/APPDATA/LOCALAPPDATA`）下执行，避免污染真实用户目录。
4. **负向控制**：空交付目录与「自测通过 + README 齐全但 CLI 硬编码」的假实现必须被拒绝（`first-task.test.ts` 固化）。
5. **证据包格式**：`tools/first-task/record.ts` 输出 `state.json` / `events.jsonl` / `messages.jsonl` / `acceptance.json` /
   `evidence.json` / `SUMMARY.md`，`schema = "harmes.first-task.evidence.v1"`；dry-run 的 `mode = "dryrun"` 并在 notes 明确非 Live Verified。

## 理由

- 只固定「可观察的命令行契约」，不规定语言、库、存储、目录结构，符合「不预设实现路径、只固定验收」。
- 随机 nonce 让「硬编码假数据」在原理上不可通过；无需检查源码即可成立。
- 验收器与证据器均零第三方依赖（Node 22 原生 TS），在真实模型跑通前可以反复回归。

## 后果与边界

- 交付物若不按该 CLI 契约（例如只有 GUI 或命令名不同）会直接判 FAIL——这是有意为之：契约对 A/B/C 三组一致公开。
- 验收器不评估代码质量、性能、UX；「团队更强」的结论只看 A/B/C 在同一验收器下的结果与成本，不看主观印象。
- A/B 模式的记录器未实现（没有 Harmes 团队 state）；真实运行前仍需在真实 OpenCode 宿主上验证（见 `tools/first-task/RUNBOOK.md` §3）。
- 本 ADR 不授权任何付费调用；是否付费仍由用户开闸。
