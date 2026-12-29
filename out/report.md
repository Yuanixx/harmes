# Harmes MVP 运行报告（自动生成）

- 生成时间：2026-12-29T18:46:33
- 目标：构建一个可用的个人知识库 MVP：能写入中英文笔记、能检索、有 CLI 与回归测试
- 认知策略：脚本化（确定性），验收为真实子进程执行

| 模式 | 结果 | 验收 | ticks | token 当量 | 消息 | 发现 | 质疑 | 返工 | 支援 | 请求支援 | 提案 | 交接 | 交叉验证 | 结束原因 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A · 单 Agent | 通过 | 6/6 | 15 | 2107 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | accepted |
| B · 主 Agent 派活 | 未通过 | 3/6 | 9 | 2550 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | acceptance_failed |
| C · Harmes 自主团队 | 通过 | 6/6 | 13 | 3443 | 10 | 1 | 1 | 1 | 1 | 2 | 0 | 1 | 4 | accepted |
| C- · Harmes 去掉质疑机制 | 未通过 | 3/6 | 10 | 2974 | 3 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 4 | acceptance_failed |
| C2 · 团队 + 跨任务记忆 | 通过 | 6/6 | 10 | 2748 | 3 | 0 | 0 | 0 | 1 | 1 | 0 | 1 | 4 | accepted |

## 验收明细（C · Harmes 自主团队）

- PASS **C1** 交付物齐全：kb/store.py、kb/search.py、kb/cli.py、tests/test_kb.py 均存在且无 TODO —— `4 个交付文件齐全且无 TODO`
- PASS **C2** 自带测试全部通过（python -m unittest） —— `OK`
- PASS **C3** 中文检索：向库中写入含“知识库”的文档后，查询“知识库”能命中 —— `UTF8_OK 1 1`
- PASS **C4** 英文检索与持久化：落盘后重新打开数据库，查询 sqlite 仍命中 —— `UTF8_OK 1 1`
- PASS **C5** CLI 端到端：kb.cli add 后 kb.cli search “知识库” 返回 0 且有输出 —— `知识库使用指南	这是关于知识库的说明`
- PASS **C6** SQL 参数化：执行语句使用 ? 占位符，不做字符串拼接 —— `store/search 均使用 ? 参数化`

## 关键轨迹（C · Harmes 自主团队）

- t1 `A` 认领 `store`（params={'tokenizer': 'unicode61'}）
- t1 `B` 主动调查 `cjk_tokenization`（无需指派）
- t2 `A` 主动请求支援：store 还剩 2 个单元，有空闲成员能加入吗？
- t2 `B` 实验确认事实 `cjk_tokenization`：sqlite 3.53.1 实测：tokenize=unicode61 查询'知识库'命中 0 条；tokenize=trigram 命中 1 条（trigram 要求查询≥3 字符）；英文查询 'knowledge base' 两者均命中
- t2 `B` → `A` 提出质疑 `['cjk_tokenization']`（附带证据）
- t2 任务 `store` 因假设被推翻被打回返工
- t2 `B` 取得临时协调权（scope=rework, ttl=4）
- t2 `B` 行使协调权裁决：返工顺序：先 store，其余按依赖依次推进；原负责人优先接手。
- t3 `A` 接受证据：接受证据，按新事实返工。依据：sqlite 3.53.1 实测：tokenize=unicode61 查询'知识库'命中 0 条；token
- t4 `A` 认领 `store`（params={'tokenizer': 'trigram'}）
- t5 `A` 主动请求支援：store 还剩 2 个单元，有空闲成员能加入吗？
- t5 `B` 主动支援 `A`：我这边空闲，加入 store 一起推进（剩余 2 单元）。
- t6 `store` 完成，交付 kb/__init__.py, kb/store.py（参与：A, B）
- t6 `C` 认领 `search`（params={}）
- t7 `B` 认领 `tests`（params={}）
- t8 `search` 完成，交付 kb/search.py（参与：C）
- t9 `A` 认领 `cli`（params={}）
- t9 `tests` 完成，交付 tests/test_kb.py（参与：B）
- t9 `C` 交叉验证 `store`
- t10 `A` 主动释放/让出 `cli`（C 更擅长 cli）
- t10 `A` → `C` 交接：我把 cli 交给你接手：C 更擅长 cli
- t10 `B` 交叉验证 `search`
- t10 `C` 认领 `cli`（params={}）
- t11 `A` 交叉验证 `tests`
- t12 `cli` 完成，交付 kb/cli.py（参与：C）
- t13 `A` 交叉验证 `cli`
- t13 独立验收第 1 次：6/6 全部通过

## 赛后复盘（C · Harmes 自主团队）

**有效行为**
- t2 B 在门禁事实未确认前主动做实验，拿到可复现证据（sqlite 3.53.1 实测：tokenize=unicode61 查询'知识库'命中 0 条；tokenize=trigram 命中 1 条（trigra…）
- t2 B 用证据质疑既有假设（refs=['cjk_tokenization']），而不是等负责人自己发现
- t2 依赖该假设的任务被自动打回返工：store，策略更新为 {'tokenizer': 'trigram'}
- t5 B 主动补位支援 A（offer_help），缩短任务完成时间
- 以 handoff 明确移交任务/文件租约 1 次（例：t10 A → C）
- 非作者交叉验证 4 个任务：C→store、B→search、A→tests、A→cli
- 独立验收 6/6 通过，团队共享同一奖励 R_team=1.0

**失败行为 / 成本**
- 成本观察：13 tick、3443 token 当量（约 264/tick）、10 条消息

**下次改进**
- 高风险技术选型（分词器、编码、兼容性）先做小规模实验，再让依赖它的任务开工
- 讨论消息已偏多：关键结论应合并为一条带证据的广播，减少寒暄
- 保持交叉验证由非作者执行，验收只认可复现的检查结果


## 跨任务团队记忆（第二轮：C2）

- 记忆来源：`out/strategy_memory.json`（第一轮团队运行确认过的事实与策略）
- 第二轮结果：通过，验收 6/6，ticks=10，tokens=2748，findings=0，challenges=0，reworks=0，memory_loaded=True
## 诚实声明

- 认知（提案、判断、措辞）由确定性脚本策略生成，不是真实 LLM；因此本报告只证明**协作机制可运行、可复现、可隔离变量**，不构成“Harmes 优于单 Agent”的普适结论。
- 验收（C1–C6）是真实执行的：在临时目录落盘交付物后，用子进程跑 `unittest`、真实 SQLite FTS5 查询与 CLI 往返；细节见 `acceptance.py`。
- 结论只针对本场景（个人知识库 MVP）与当前参数；真实模型实验属于下一阶段（见 `docs/MVP-report.md`）。
- 多场景 / 多扰动种子的汇总见 `out/benchmark.md`（由 `run_benchmark.py` 生成）。

团队共享收益：`R_team = 1.0`，成员相同：`{'A': 1.0, 'B': 1.0, 'C': 1.0}`
