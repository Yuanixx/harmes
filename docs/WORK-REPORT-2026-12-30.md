# Harmes 面板与运行时修复工作报告

日期：2026-12-30 · 仓库：`E:\hermes` · 基线：`1fb5433`

---

## 0. 摘要

| 阶段 | 产出 | 结果 |
|---|---|---|
| 面板评审（两轮） | 终态首页 6 条优化 + 对独立分析文档的源码核对 | 合并为 P0/P1/P2 执行清单 |
| 蜂群一 · GUI 改造（副本 `E:\hermes-work`） | 23 个文件，+1748 / −209 | 单测 200/200；离线原型 20/20 |
| 蜂群二 · 运行时修复（副本 `E:\hermes-work2`） | 12 个文件，+1398 / −108 | 单测 195/195；真实宿主预检 78/78；收尾回归通过 |
| 合并回 `E:\hermes` | 3 个提交（`06a2df3`、`0c28d79`、`9204589`） | 全量单测 **208/208**；bundle `--check` 通过；工作区干净 |

一条已修复的操作事故：最初直接在 `E:\hermes\plugin\gui` 改文件，触发 OpenCode 插件热加载反复弹「是否启用插件」；已回滚并改用**副本改完 → 评审 → 一次性合回**的流程。

---

## 1. 时间线

1. 用户贴出「Harms 团队」面板终态首页截图 → 第一轮评审（6 条）。
2. 用户贴出另一位分析者给出的完整分析 + HTML 设计稿 → 第二轮核对源码，确认其 P0 成立，同时指出设计稿与 `PANEL.md` 约束冲突之处。
3. 用户指令「全部改」→ 写入被热加载拦截 → 改在 `E:\hermes-work` 副本实现（先完成模型层 `model.ts` / `controller.ts` / `types.ts` / `init.ts`）。
4. 用户要求「并发几个 agent」→ Organizer 在 `E:\hermes-work` 内部拆 4 条线并发：首页、任务/验收、夹具/测试、离线原型。
5. 用户贴出《独立验证报告》（对 `37cb64f` + `1fb5433` 的真实 OpenCode 2.7.0 宿主复核）→ 新开 Organizer 在 `E:\hermes-work2` 实现第二轮 P0/P1 修复。
6. 两个蜂群均完成 → 用户确认 → cherry-pick 回 `E:\hermes`，全量回归。

---

## 2. 两轮评审结论

### 2.1 第一轮：终态首页截图评审（6 条）

1. **头部占屏高近 1/3，却没回答「交付了什么」**：目标在标题（3 行截断）和切换器里出现两次；验收摘要只在「查看验收证据」里。→ 短标题 + 点按展开、切换器去复述、补结论句。
2. **「两行结论不同，分别成立」是写给审查看的**：红/绿/黄三色挤在 4 行内。→ 合并成一句自然语言结论（结果在前、过程在后）；一屏只留一个红；值列统一右对齐。
3. **「已验证任务 0/4」是全屏最坏的消息，视觉最弱**：与绿色「独立验收 1/1」并列像自相矛盾；且终态首页的 `issuesSection` 过滤掉了 `tasks:unfinished` 与 `budget:exhausted`，整段「需要注意」消失。→ 恢复 `tasks:unfinished`、补口径副标签、0/4 给 warning 色。
4. **红字没有分母，百分比没有参照**：`Token 消耗 214.1k` 标红但无预算；「缓存读取 83.9%」孤立。→ 写 `214.1k / 200k · 107% · 超出 14.1k`，缓存并入同一行说明；meta 去掉重复的「预算耗尽」。
5. **8 个入口去 4 个页面，导航比指标还亮**：指标 4 个 `›` 与下方 4 条链接目的地重叠；导航是 `text-base` 比指标 `text-weak` 抢眼。→ 指标行去重、删重复链接、导航降权。
6. **缺终态动作**：「复制摘要」藏在「团队信息」里。→ 终态首屏加「复制摘要」按钮；`通过 ✓` 换图标；底部留白 `pb 12 → 20`；术语统一。

### 2.2 第二轮：对分析文档的源码核对

**证实成立（P0，均为真 bug）：**

| 发现 | 源码位置 | 结论 |
|---|---|---|
| `verifiedTasks / totalTasks` 把已合并（`cancelled`）任务算进分母 | `model.ts` 旧 1991–1992 | 成立；同一类 `!== "verified"` 过滤还在 `tasks:unfinished`、`ResultView.unfinished` |
| `TASK_STATUS` 缺 `cancelled`，未知状态被归入 `open` 分组 | `model.ts` 旧 461–466、955 | 成立，已合并任务会直接出现在「待认领」列 |
| 服务端已排除 cancelled，GUI 未对齐 → 头部 pill 与首页数字不一致 | `runtime.ts` `isActiveTask`、`panelScope` | 成立，错只在 GUI 一侧 |
| GUI 缺 `finalizing` / `failed` 状态映射，`isTerminalStatus` 也不含 | `model.ts` 旧 305–315 vs `core/types.ts` 21–28 | 成立，`finalizing` 会被当作非终态走「运行中」首页 |
| `normalizeSnapshot` 丢弃 `closure`，无法区分已合并 / 已撤销 | `model.ts` 旧 511–522 | 成立；服务端 `view.tasks` 实际带了 `closure` |
| 设计稿以卡片/圆角/硬编码深色/432px 宽为骨架 | — | **未采纳**：与 `PANEL.md`「不用卡片、圆角描边、彩色告警框，跟随宿主语义 token」冲突 |
| 设计稿首屏「实验判定 无效 · 奖励 0」 | — | **未采纳**：暴露 `reward`，违反「首页不暴露内部字段」 |
| 运行中示例的 [暂停团队][停止团队] 按钮 | — | **未纳入**：本期为只读边界，暂停/取消未实现 |
| 四级预算色（70/90/100 + 橙） | vs `buildBudget` 80/95 两档 | **未采纳**：沿用 80/95，避免两套阈值 |
| 文案「未验收」 | — | **修正**：保持「尚无独立验收记录」，不把「无记录」说成负面判定 |

### 2.3 合并后的执行清单

- **P0（纯 GUI 数据修复）**：统一「有效任务」口径；透传 `closure`；`TASK_STATUS` 补 cancelled 与合并/撤销文案；未知状态不再归 `open`；补 `finalizing` / `failed` 标签与终态判断。
- **P1（终态首页）**：一句带解释的结论；恢复 `tasks:unfinished` 提示；指标注明口径；Token 给分母/超额；标题去重、可展开。
- **P2**：成员会话入口（宿主无导航 API、快照无成员会话 ID → 搁置）；协作时间线（洞察页已有按类型/成员/任务筛选）；`finalizing` 结算清单（已做）。

---

## 3. 蜂群一：GUI 改造（提交 `06a2df3`）

### 3.1 变更文件（23 个）

- 模型层：`plugin/gui/model.ts`、`plugin/gui/state/controller.ts`、`plugin/gui/views/types.ts`、`plugin/gui/init.ts`
- 视图：`plugin/gui/views/home.ts`、`panel.ts`、`tasks.ts`、`acceptance.ts`
- 夹具：`plugin/gui/fixtures.ts`
- 测试：`plugin/test/{panel,gui-render,gui-controller,gui-indicator,panel-layout}.test.ts`
- 离线原型：`tools/panel-demo/{app.js,verify.mjs,panel-demo.bundle.js}`、`docs/assets/panel/*.png`（6 张截图）

### 3.2 模型层

- **状态**：`TeamStatus` 增加 `finalizing`（正在结算，accent，非终态）、`failed`（执行失败，danger，终态）；`buildIndicatorView` 同步支持。
- **任务口径**：新增 `isActiveTask` / `isMergedTask` / `isRevokedTask`；`taskStatusView(status, closure?)` —— cancelled 且有 `closure.supersededBy` 显示「已合并」，否则「已撤销」。
- **closure 透传**：`PanelTask.closure`、`normalizeSnapshot` 保留 `closure`；新增 `PanelSettlement` 并透传 `snapshot.settlement`。
- **buildTasks**：四列仅含有效任务且按字面状态匹配；`counts` 新增 `submitted`（done+verified）、`cancelled`、`merged`、`revoked`，`total` 只算有效任务；新增 `closed` 列表；依赖解析沿 `supersededBy` 合并链回溯。
- **ResultView**：`verifiedTasks/totalTasks` 改为有效任务口径；新增 `submittedTasks`、`cancelledTasks`、`mergedTasks`、`conclusion`；新增 `buildConclusionText(snapshot, deliverables)`，只从真实状态生成一句话（交付结论在前、团队结局在后）。
- **其它**：`tasks:unfinished` 仅统计有效任务；复制摘要追加「结论」「已合并/已撤销」；`buildTeamSummary` 与服务端 `panelScope` 口径对齐并带 `cancelled` 计数；`PanelUiState.objectiveExpanded` + `controller.toggleObjective()`（切团队复位）。

### 3.3 首页（`home.ts` / `panel.ts`）

- **头部**：`shortTitle(objective)` 短标题（首句首分句，≤20 字）；标题与「展开完整目标 / 收起完整目标」可点按展开全文；终态 meta 为「N 个成员 · 已结束 · 用时 27.6 秒 · 只读」（由 `createdAt/updatedAt` 推导）；多团队切换器改为「切换团队」+ `团队ID短串 · 状态`，不再复述目标。
- **终态首页顺序**：交付验收（在前）→ 团队执行（`budget_exhausted` 在终态首页降为 warning 色）→ `result.conclusion` 一句 → 需要注意（终态纳入 `tasks:unfinished`，保留「查看全部问题」入口）→ 三行指标 → 复制摘要 / 查看协作记录 / 团队信息。
- **三行指标**：`已验证任务 0 / 2`（副标题 `任务级 · 成员互验 · 已提交 2 / 2 · 已合并/已撤销 2 项不计入`，未全验给 warning 色）；`独立验收 1 / 1`（`交付物级 · 外部独立验收`）；`Token 消耗 214.1k / 200k`（副标题 `预算 200,000 tokens · 107.1% · 超额 14,130 · 缓存读取 …`）。删除独立「缓存读取」行与重复的「查看验收证据 / 查看资源明细」入口。
- **终态动作**：新增「复制摘要」ghost 按钮（调用已有 `actions.copySummary()`，脱敏逻辑不变）。
- **运行中首页**：`status === "finalizing"` 时显示「正在结算」清单 —— 任务互验、成员停止状态、用量确认、确认程度、结束原因、开始时刻；`settlement` 缺省时显示未知态。
- `panel.ts` 滚动区底部内边距 `pb: 12 → 20`。

### 3.4 任务页 / 验收页

- 所有 `taskStatusView` 调用传入 `closure`（列表、详情、前置依赖、重叠任务、依赖图）。
- 列表头追加「· 已提交 X / Y · 已验证 A / Y」；四列仅含有效任务。
- 列表底部新增只读小节「已合并/已撤销 N」：不计入进度；合并任务显示 `→ 目标标题`、操作者与原因。
- cancelled 任务详情展示「合并/撤销记录」（操作者、原因、证据、合并目标可点跳、时间）。
- `acceptance.ts` 终态优先展示 `result.conclusion`，为空时回退旧文案。

### 3.5 夹具与测试

- 新增终态夹具 `merged-progress`：2 成员；4 任务 = 2 done + 2 cancelled（含合并链 `t4 → t3 → t1`）；214,130 / 200,000 tokens；1 条独立验收 passed；objective 为「双人协作解一道封闭排程题…」；`createdAt/updatedAt` 相差 27.6 s；`budget_exhausted`。
- 新增/更新断言：新夹具首页「已验证任务 0 / 2」「已提交 2 / 2」「已合并/已撤销 2 项不计入」、结论句、合并任务不进四列、`result.verifiedTasks/totalTasks = 0/2`；`finalizing` 结算清单、`failed` 终态与 indicator、`objectiveExpanded`/`toggleObjective` 及切团队复位、`normalizeSnapshot` 透传 `closure/settlement`、acceptance 结论句等。

### 3.6 离线原型与结果

- `tools/panel-demo/app.js` 补 `toggleObjective`、滚动记忆纳入 `objectiveExpanded`，更新演示提示。
- 重建 `panel-demo.bundle.js`；`verify.mjs` 更新旧断言并新增短标题展开-收起断言。
- 结果：`node --test test/*.test.ts` **200 / 200 通过**；`verify.mjs` **20/20**（含截图刷新）、`--no-shots` 19/19。

---

## 4. 蜂群二：运行时修复（提交 `0c28d79`）

依据《独立验证报告》（`C:\Users\faker\AppData\Local\Temp\opencode\harmes-l3-1fb5433\HANDOFF.md`）中的「可直接转发给开发协作者」清单实现；不改 OpenCode 核心、不调用真实模型。

### 4.1 修复内容

**P0 · 预算通知挤占互验预算**

- 移除独立 synthetic（`resume:false`）预算通知；`budget.warning/critical` 事件保留，并携带 `newTasksBlocked / memberMessagesBlocked / claimsBlocked / closingOnly / guidance`。
- 预算提示改为写入已有工具返回内容（下一次自然模型请求即可看到）；`team_observe` 仍完整展示。
- `budgetReserveGate` 统一计算任务、消息、认领准入，并同步到事件字段、`observe`、idle wake 与工具校验；`closing_only` 下 idle wake 过滤掉不可认领任务。
- `team_complete` 已自动安排验证提醒时，工具返回不再指示作者重复发验证消息；未安排时保留指引。

**P0 · 真实宿主预检 `tools/preflight-stub/verify.mjs`**

- 适配 context hook 隐藏管理工具后的宿主拒绝行为：成员调用 `team_create / team_status` 返回 `Tool is not available for this request: …`。
- 按请求角色审计工具集合：成员 19 个 Harmes 工具，管理者及普通会话 27 个；11 个非 Harmes 工具一致。
- 校验团队列表与管理者归属不变；保留无 hook 回退与插件运行时权限测试，以及原有结算、重启、最终验证、分页、额外请求审计。

**P1 · 互验提醒降开销**

- 每个待验任务只先提醒**一名**非作者成员：优先当前可用，其次有任务上下文的成员；投递失败自动转交下一候选。
- 同一成员多个待验任务合并为一条提醒；其他成员仍可自主验证，不设固定角色。
- 测试统计实际 provider 请求次数，不再只数假宿主 `wakes`。

### 4.2 验证结果

- 离线测试：**195 / 195 通过**（新增 `plugin/test/verification-efficiency.test.ts` 等）。
- 真实宿主预检：`REAL_HOST_CLOSURE_VERIFY_OK 78/78`、`REAL_HOST_PERSISTENCE_OK 8/8`、`REAL_HOST_PREFLIGHT_OK`。
- **真实宿主收尾预算回归**（`tools/preflight-stub/run-closing.mjs` → `REAL_HOST_CLOSING_REGRESSION_OK`）：

| 项目 | 修复前（复现两次） | 修复后 |
|---|---|---|
| 收尾 provider 请求 | 5 次（含 A、B 各一次 budget warning） | **3 次** |
| 累计用量 | 215,000 | **195,000** |
| 结算快照 | 205,000（迟到 10,000） | 无迟到用量 |
| 验证 | B 未验证成功（0/1） | B 完成验证并持久化 |
| 终态 | budget_exhausted，reward 0，experimentValid=false | **completed，reward=1，experimentValid=true** |
| 重启 | — | 状态与验证结果一致 |

- 同宿主追加 3 成员场景：仅 1 人被提醒，收尾 3 次请求，最终由该验证者完成。

### 4.3 遗留风险（蜂群二自述）

- `install.ts` 仍同时清理成员请求中带 `team_` 前缀与无前缀的同名工具键（既有契约），若未来其他插件注册同名无前缀工具可能被一并隐藏。
- 合并提醒会把同一成员所有待验任务并入最新一条提醒；已发出的旧提醒无法撤回，提醒条数仍按完成轮次计算。
- 预算提示只随工具返回或 `observe` 出现；成员压力触发后不再调工具时，只能从事件与面板看到。
- `verify.mjs` 的成员拒绝断言依赖新宿主隐藏工具行为；旧宿主/无 hook 场景由离线回退权限测试覆盖。
- 未运行真实模型或外部 API。

---

## 5. 合并与集成验证（`E:\hermes`）

| 提交 | 内容 |
|---|---|
| `06a2df3` | feat(gui): terminal home redesign, active-task scope, closure pass-through, finalizing/failed status（23 文件，+1748/−209） |
| `0c28d79` | P0/P1: attach budget guidance to tool results, unify closing gate and single-verifier reminders（12 文件，+1398/−108） |
| `9204589` | chore: refresh panel-demo bundle line endings（仅 EOL，内容一致） |

- 合并方式：两个副本各自提交后 `git fetch <副本> main` + `cherry-pick`，无冲突；`git status` 干净。
- 全量回归（`E:\hermes\plugin`）：`node --test test/*.test.ts` → **tests 208 / pass 208 / fail 0**。
- `node tools/panel-demo/build.mjs --check` → up to date。
- 说明：`9204589` 是因为 Windows `core.autocrlf` 检出后 bundle 变为 CRLF 导致 `--check` 误报 stale；重建后仅为行尾差异。
- 写入 `E:\hermes` 时 OpenCode 会因插件目录变化弹一次「启用插件」，点一次即可。

---

## 6. 遗留事项与建议

1. **未做 `tsc` 类型检查**：环境无 TypeScript 编译器，仅用 Node 22 `stripTypeScriptTypes` 解析校验 + 全量单测覆盖；建议在 CI/有 tsc 的环境补一次 `tsc --noEmit`。
2. **`merged-progress` 只进了 `PANEL_FIXTURES`**，离线原型仍为原 9 个演示场景，未新增场景入口。
3. **运行时 L4 实验**：独立验证方建议先完成第二轮修复再消耗免费模型额度；本轮修复已通过真实宿主 scripted stub 回归，**尚未跑真实模型 L4**，可据此安排。
4. **真实宿主预检依赖新宿主隐藏工具行为**（19 / 27 工具数）；旧宿主或无 hook 由离线测试覆盖。
5. **暂存副本**：`E:\hermes-work` 与 `E:\hermes-work2` 仍保留在 E 盘，确认无误后可删除（不影响 `E:\hermes`）。
6. **常驻约束**：OpenCode 以 `file:///E:/hermes/plugin` 热加载插件，后续改插件代码建议仍在副本里改完再一次性合回，避免反复弹窗。

---

## 附录：关键命令

```powershell
# 全量单测（E:\hermes\plugin）
node --test test/*.test.ts

# 离线原型 bundle 检查 / 重建
node tools/panel-demo/build.mjs --check
node tools/panel-demo/build.mjs

# 离线原型端到端校验
node tools/panel-demo/verify.mjs

# 真实宿主预检（本地 scripted stub，不调真实模型）
node tools/preflight-stub/run.mjs
node tools/preflight-stub/run-closing.mjs

# 合并记录
git log --oneline -4   # 9204589 / 0c28d79 / 06a2df3 / 1fb5433
```
