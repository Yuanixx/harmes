# tools/first-task — 首任务验收与证据链路

面向 ADR-0003「首个真实模型自主协作任务」的离线准备：把**验收**和**证据**从模型手里拿开，固定成独立脚本。
当前只在假宿主 + 夹具上演练过，**没有任何模型调用**。

| 文件 | 作用 |
|---|---|
| `contract.ts` | 冻结的目标、6 条验收标准、约束、3 名成员与预算（ADR-0003/0005） |
| `accept.ts` | 独立验收器：6 项检查，每次运行随机 nonce（只写正文），在临时副本内运行不写原交付目录 |
| `record.ts` | 证据记录器：把团队状态 + 验收报告 + 交付目录打成证据包 |
| `dryrun.ts` | 全链路演练：FakeOpenCode + 脚本化成员 + `fixture/` 交付物 → 证据包 |
| `fixture/` | 演练用小型知识库（`kb.mjs` + 测试 + README），仅用于验证验收器与记录器 |
| `create-c.example.json` | 模式 C 建队载荷（已被 RPC schema 用例校验） |
| `RUNBOOK.md` | 开闸后真实首跑的操作步骤与已知边界 |
| `first-task.test.ts` | 契约校验 + 验收器正/负向控制 + 证据包结构 |

## 本地命令

```bash
cd E:/hermes
node --test tools/first-task/*.test.ts     # 6 tests, pass 6
node tools/first-task/dryrun.ts            # 全链路演练，产物在 out/first-task/dryrun/
node tools/first-task/accept.ts <dir> --out acceptance.json   # 单独验收任意交付目录
node tools/first-task/record.ts --state state.json --acceptance acceptance.json \
  --deliverable <dir> --out out/first-task/C/evidence --mode C --driver "..."
```

## 验收的 6 项（固定）

1. `storage` 存储与持久化：add 后新进程 list 仍在；重复 add 不产生重复项
2. `chinese_search` 中文搜索：独有中文词只命中对应文档；无命中输出为空且退出码 0
3. `cli_roundtrip` CLI 往返：add → list → search → delete → list
4. `automated_tests` 自带测试通过（npm test / node --test / pytest / unittest / cargo / go 自动识别）
5. `no_hardcoded_data` 无硬编码假数据：随机 nonce 只写正文（文件名用独立随机标签），`search(nonce)` 必须命中三篇；写死数据或只按文件名匹配必失败
6. `readme` README.md ≥200 字符且说明四个子命令

**局限**：验收器按约定 CLI 契约工作（见 `contract.ts` 的 `CONSTRAINTS`）；它检查的是可观察行为，不检查实现质量、
性能或用户体验；Harmes 团队交付的语言/存储方式不受限制，但必须满足该契约。
