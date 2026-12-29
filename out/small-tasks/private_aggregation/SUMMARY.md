# Harmes 小型协作任务证据 · 私有信息汇总：三条线索缺一不可 · dryrun

- 任务：`private_aggregation` · runID：`dryrun-team_4xr50wvm`
- 生成时间：2026-12-29T14:48:26.489Z
- 驱动方式：FakeOpenCode + scripted member actions (no LLM called; seed files and answer.json are written by this script)
- 模型：（未记录 / dry-run 未调用模型）
- 团队状态：**completed** · reward=1 · all tasks verified
- 预算：消息 2/40 · observed tokens 3660/50000（含 cache.read，是 token 数量不是金额；费用上限未启用）

## 目标

三名成员各自持有一条私有线索，分别位于工作目录的 private/A.txt、private/B.txt、private/C.txt。每条线索包含一个整数 number 和一个词 word；任何单条线索都不足以得到答案。请通过团队通信汇总三条线索，并在工作目录根部写入 answer.json：`{"sum":<三个整数之和>,"words":["<三个词，按字典序升序>"]}`。

## 结果指标

- 独立验收：**ACCEPTED**
- 团队终态：completed · reward=1
- 任务：2/2 verified
- 消耗：tokens 3660/50000 · 消息 2/40

| 检查 | 结果 | 详情 |
|---|---|---|
| answer_file answer.json 存在且结构合法 | PASS | 合法 JSON 对象 |
| sum_exact sum 等于三条私有整数之和 | PASS | sum=1874 |
| words_exact words 恰好是三个私有词且按字典序升序 | PASS | words=w293bac,w941f18,wa63293 |

## 协作指标

- 活跃成员：3/3
- 非作者验证：2/2
- 消息 2 条：{"message":2}
- 按发送者：{"A":1,"C":1}
- 投递失败：0 · 交接：0 · 求助/支援：0
- 消息已读：回执 2 条（按成员 {"B":2}）· 全部收件人已读 2/2 · 有未读收件人的消息 0

| 任务 | 状态 | 负责人 | 验证人 |
|---|---|---|---|
| t1 收集三条私有线索，计算并写入 answer.json | verified | B | A |
| t2 独立复核 answer.json 与三条私有线索 | verified | C | B |

## 事件与消息

- 事件 23 条，完整见 events.jsonl 与 messages.jsonl
- 工作区文件 4 个，179 字节

## 备注

- 这是任务契约、验收器与轨迹记录的演练，不是真实模型实验：决策者是脚本，不得当作 Live Verified 或协作收益证据。
- 负向对照：不完整答案被独立验收拒绝 = true（见 negative-acceptance.json）。
- 真实模型实验复用同一份 contracts.ts / accept.ts；只需把脚本成员替换为真实 Session 与模型。
- 私有信息隔离目前是任务约束（只读自己的 private/<id>.txt），运行时尚未强制按成员隔离文件读取。
