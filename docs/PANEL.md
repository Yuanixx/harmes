# Harmes 团队面板（只读）

面板用于在团队运行中观察局势：**一个简洁的主界面 + 多级详情**（成员、任务、协作记录、验收证据、资源明细、运行分析、团队信息、注意事项），不再使用顶部四页签。会话头部提供常驻团队状态入口（`session.header` 插槽原生 Pill），点击切换面板。只读，不启动模型、不创建团队、不改变团队状态、不替成员标记已读。

- 状态：v0.4.1-dev（工作区界面精简改版，未发版），**实验性 GUI 插件**（宿主 GUI contract 1.23）。原生面板代码在 `plugin/gui/`；离线交互原型在 `tools/panel-demo/`（仅演示数据）。
- 关联：ADR-0012、ADR-0011、ADR-0009、[ORCA-REUSE.md](./ORCA-REUSE.md)。

## 打开方式

- 会话头部入口：Harmes 原生 Pill（`ctx.AddSlot({id:"team-status", at:"session.header", order:20})` + `ui.pill`）。有可见团队的会话在会话头部自动显示团队状态与明确动作文案（常规为 `查看团队面板 · <状态>`，紧凑头部为 `面板 · <简短状态>`），避免看起来像普通状态文本；点击按宿主当前会话 ID `Layout.TogglePanel("team-panel", { sessionId: props.sessionId })` 展开/收起原生侧边面板，无需记住命令；无团队、无权或断连时自动隐藏。
- 命令面板：「Harmes: 打开团队面板」（`ctx.AddCommand({id:"open", slash:{name:"harmes"}})`，支持 `/harmes`）。
- 面板注册为 `ctx.AddPanel({id:"team-panel", width:360, mobile:{kind:"tab"}})`。**宽度只是请求值**：宿主拥有侧边区域最终宽度（可能按其最小值钳制，或恢复用户上次拖拽宽度）；本版把默认请求从 420 收到 360，并让全部视图在 320–1100px 都保持可读。**不调用** `Layout.ResizeSide` 强行改宽，避免覆盖用户拖拽偏好。
- 本机核验（OpenCode Desktop v2.7.0，隔离配置目录，无模型调用）历史命令：

  ```bash
  opencode-desktop.exe --plugin-dir "E:/hermes/plugin/gui" --scene plugin-inspector --snap out.png --at 2 --size 1000x760 --tree tree.json
  ```

  插件列表显示 `Harmes 0.4.1-dev`（描述、路径、Reload、开关）。**本版界面与 `session.header` 入口尚未在真实 Desktop 中重新加载截图**，需按「核验边界」由用户在隔离 Desktop 中验证。

## 会话头部常驻入口（原生 Slot + Pill）

- 注册：`ctx.AddSlot({ id:"team-status", at:"session.header", order:20, render(view, props){...} })`（契约见生成的 contract 1.23 `opencode.d.ts` 的 `SlotSpec` / `SessionHeaderSlotProps` / `UiPillProps`）。`render` 同步调用 `indicator.observe(...)`，首次无数据返回 `null`，数据就绪后经 `Contribution.Refresh()` 重绘。`ui.pill` 使用 `text`、`icon`、`tone`、`label`、`help` 与 `onPress`，外观由宿主主题决定。
- **位置限制**：入口位于宿主 `session.header` 插槽内，相比上一版「输入框上方单独一行」更接近会话头部；但宿主类型没有暴露相对内置上下文占用图标的位置/排序控制，**不能保证紧邻上下文图标**，实际排列需在真实 Desktop 中确认。
- **演示模式 Session ID 修复（用户实测发现）**：演示夹具按 `demoSessionID` 加载数据，但点击入口打开面板必须使用宿主传入的真实 `props.sessionId`：

  ```typescript
  const sessionID = props.sessionId
  Layout.TogglePanel(PANEL_ID, sessionID ? { sessionId: sessionID } : undefined)
  ```

  上一版在 `run` 里写成 `const sessionID = demo ? demoSessionID : props.sessionId`，导致真实 Desktop 演示环境中点击入口无反应。本版已修复，并在 `plugin/test/gui-indicator.test.ts` 增加静态回归断言：`TogglePanel` 附近必须使用 `props.sessionId`，且不得出现 `demoSessionID`。
- 数据：仅读取 `panelScope` 的当前会话 `teams`（`status`、`counts`、`budget`、`reason`、`reward`）；不调用 `panelSnapshot`、`panelEvents`，不调用模型，不替成员标已读。
- 点击：`onPress` 调用 `Layout.TogglePanel`，关闭时打开、打开时收起；面板关闭只释放 `PanelController`，入口继续显示并随事件更新。
- 隐藏条件：当前会话没有可见团队、首次加载中、`panelScope` 返回 `forbidden`/`error`、或 `Server` 断连时 `render` 返回 `null`。演示模式不调用 RPC，标签带 `演示 · ` 前缀、标题以 `演示数据（离线夹具） · ` 开头。
- 状态映射（`buildIndicatorView`，`plugin/gui/model.ts`；按优先级从高到低；括号内为 `shortLabel`，用于紧凑头部）：

  | 优先级 | 条件 | 标签示意（短标签） | tone |
  |---|---|---|---|
  | 1 | `status = budget_exhausted` | `预算耗尽`（`预算耗尽`） | `danger` |
  | 2 | `status = cancelled` | `已取消`（`已取消`） | 无 |
  | 3 | `status = completed` | `已完成`（`已完成`） | `success` |
  | 4 | `status = paused` | `已暂停`（`已暂停`） | `warning` |
  | 5 | `online < members` | `2/3`（`2/3`） | `danger` |
  | 6 | Token 预算 ≥80% | `预算 92%`（`92%`；≥95% 或超额 `danger`，否则 `warning`） | `warning` / `danger` |
  | 7 | `tasks.done > 0` | `3人 · 待验证`（`待验证 3`） | `warning` |
  | 8 | `overlaps > 0` | `3人 · 1 项重叠`（`重叠 1`） | `warning` |
  | 9 | `status = running` | `3人 · 2/5`（`3人`；在线人数 · 已验证/总数） | `accent` |
  | — | 其他未知状态 | 服务端状态名（同名） | 无 |

- 摘要：`title` / `help` 携带完整可访问摘要（目标、状态、在线/成员、已验证/总数、进行中/待认领/待验证、疑似重叠、离线人数、Token 预算分子/分母、暂停原因、另有 N 个团队）。**不暴露 `reward`** 等内部字段；原始数值与评分留在面板「团队信息」详情。
- 生命周期与隔离：入口由独立 `IndicatorController`（`plugin/gui/state/indicator.ts`）与独立数据源适配器维护，`setSession`/guard 不干扰面板控制器；窗口级仍只有 **1 个** `Server.OnEvent("rpc.harmes.team.event")` 与 **1 个** `Server.Connected`，事件与连接状态同时扇出给面板和入口。首次渲染为会话排一次 `panelScope`；仅当事件属于已知团队且影响状态/计数/预算（`team.*`、`task.*`、`budget.*`、`usage.*`、`lock.*` 及成员在线相关事件），或未知团队的 `team.created`/`team.bootstrapped` 时，通过 `task.defer` 合并刷新；不轮询、不设定时器、不重复订阅。切换会话立即返回 `null` 并丢弃迟到响应；断连隐藏并在重连后重载一次；多团队取 `teams[0]`（与服务端排序、面板默认团队一致），标题注明「另有 N 个团队可见」。

## 身份与 ID

| 项 | 值 |
|---|---|
| GUI 插件 ID | `harmes`（`plugin/gui/plugin.toml`，字符限制 `^[a-z][a-z0-9-]{0,63}$`） |
| 服务端 RPC ID | `harmes.team`（`plugin/src/install.ts`），面板只调用其 3 个只读方法 |
| RPC 方法 | `panelScope`、`panelSnapshot`、`panelEvents`（共 12 个方法，其余为管理与成员方法） |
| 事件前缀 | `rpc.harmes.team.event`（信封 `{teamID, seq, at, type, memberID?, taskID?, messageID?, data?}`） |
| GUI 能力 | 仅 `server-rpc`（`Server.RpcAsync`）；不申请 process / network / workspace-write / terminal / secrets |
| 包导出 | `exports["./gui-experimental"] = "./gui/plugin.toml"`，保留 `.` 与 `./install` |

## 界面字段 → 真实来源 → 缺失时显示

| 界面字段 | 真实来源 | 默认界面 / 详情中的呈现 |
|---|---|---|
| 团队切换与角色 | `panelScope`：`teams[]`（`role`、`memberID`、`unread`、计数） | 仅一个团队时不显示切换器；多团队在首页目标下方显示下拉；角色、管理器会话与模型收在「团队信息」详情 |
| 状态 / 原因 / 评分 | 快照 `status`、`reason`、`reward` | 首页只显示自然语言状态（如「正在运行」「预算耗尽」）；原因与 `reward` 在「团队信息」详情 |
| 成员在线 / 当前任务 / 工作文件 / 未读 | 快照 `members[]`（`status`、`currentTask`、`locks`、`unread`） | 首页成员行只显示状态点、姓名、自然语言任务（或等待任务/离线）与未读；完整信息在成员详情 |
| 成员用量与拆分 | 快照 `members[].usage`、`usage.breakdown`（宿主 `usageDetail`，按分量观测增量累计） | 成员详情显示总处理量与缓存读取；无拆分显示「暂无拆分」；不预估耗尽时间 |
| 任务四状态 | 快照 `tasks[].status`：`open` / `claimed` / `done` / `verified` | 首页进度条只统计 `verified`（不换算目标百分比）；任务列表用自然语言显示状态/负责人/提示；只保留这四个状态 |
| 阻塞 / 负责人离线 / 证据缺失 / 疑似重叠 / 文件占用 | 任务字段与 `overlaps[]`、`fileLocks[]` 计算出的附加提示 | 列表只显示自然语言提示（如「等待前置任务」「负责人离线」「可能与…重复」）；原始任务编号、依赖 ID 与启发式评分只在任务详情 |
| 重叠任务对 | 快照 `overlaps[]`（`a`、`b`、`score`、`reasons`），启发式 | 首页「需要注意」显示自然语言提醒；任务详情显示双方标题/负责人/状态、相似度（标注「启发式评分，不是概率」）与依据；**不会**自动取消、合并或重分配 |
| 文件锁 | 快照 `fileLocks[]`（路径、owner、taskID、note、acquiredAt） | 成员详情/任务详情显示路径；标注「仅作协作提示，面板不假定会拦截写入」 |
| 消息送达与已读回执 | 事件/消息 `deliveries[]`（成功/失败）与 `readBy[]`；模型层补出逐接收者 `recipients[]` | 默认界面只显示自然语言协作摘要；原始 `message.read`、逐接收者状态与投递信息只在活动详情展开后显示；多人广播按消息 ID 去重；查看面板不代替成员标已读 |
| 预算与超额 | 快照预算 `tokensObserved` / `tokenBudget`、`messagesSpent` / `maxMessages`、事件 `budget.*` | 首页底部一行显示 `84k tokens · 42%`；终态首页显示 `Token 消耗` 与 `缓存读取`；`资源明细`显示真实分子/分母、百分比、超额、拆分与口径说明；超额进度条在 100% 填满但保留真实数字；无金额来源显示「未提供金额来源，不显示估算」 |
| 运行用量与协作事件 | 快照账本/成员用量 + `usage.sampled`（团队与成员增量）+ 真实事件时间点（`team.created`、`task.claimed`、`file.locked`、`task.completed`、`task.verified`、`budget.exhausted`） | `运行分析`：用量分项、成员汇总、五个执行阶段、创建团队→首次代码修改（首次 `file.locked` 为代理）、全队首次提交 → 随后首次验证（可能跨任务）、按任务查看互验等待、预算耗尽前最后 5 步、重复操作记录与协作事件覆盖。阶段和全队区间消耗按采样归属，标「估算」；缺少用量数据时标「不可获得」并说明原因。 |
| 用量拆分（总处理 / 生成 / 缓存读取 / 金额） | 账本 `breakdown`；`总处理 = input+output+reasoning+cacheRead+cacheWrite`，`生成 = output+reasoning` | 无明细显示「暂无拆分」；不预估耗尽时间 |
| 终态结果是否送达 | 快照 `resultDelivery`（`deliveredAt`、`error`、`idempotencyKey`）与 `team.result_delivered` 事件 | 首页结论行「团队执行」；送达状态、错误、幂等键、历史送达事件与脱敏摘要/复制按钮在「团队信息」详情 |
| 交付物独立验收 | 快照 **`independentAcceptance[]`**（`source`、`status`、`summary`、`evidence`、`taskID`）；`model.ts` 读取 `snapshot.independentAcceptance`；管理器可通过 `team_record_acceptance` 显式记录并持久化，未记录时返回 `[]` | 首页终态显示「交付验收 通过 ✓ / 未通过 / 尚无记录」与「独立验收 x / y」；「查看验收证据」详情列出全部记录、来源与证据路径；无记录明确显示「尚无独立验收记录」，不虚构通过/失败 |
| 诊断（如全员鉴权失败） | 结构化错误事件与成员状态推断（`diagnose`） | 首页「需要注意」只给自然语言摘要；「需要注意」详情列出「服务端：运行中；诊断：N 名成员出现鉴权错误」、证据、恢复建议；服务端状态保持不变，不提供假恢复按钮 |
| 连接状态 | 宿主 `Server.Connected` / `Server.IsLive()` | 断连/过期/刷新失败时在内容区顶部显示一行提示；完整连接与只读说明在「团队信息」详情 |

## 布局与信息架构

- **顶部栏**（滚动区外）：首页为 `◉ Harmes` + 演示标注 + 刷新；详情页为 `← 标题` + 演示标注 + 刷新。只保留品牌、返回/标题与刷新，不展示长团队 ID、会话 ID、内部事件序号；演示数据始终带「演示数据 · 离线夹具」小徽标。
- **无顶部页签**：移除「概览 / 任务 / 动态 / 结果」四页签；改为单主面板 + 多级详情。`Esc` 返回上一级（窄屏任务详情先回列表），`r` 刷新。
- **首页（运行中）**：目标 → `N 个成员 · 正在运行 · 只读` → 扁平进度条 `已验证 / 总数` → 「需要注意」（只显示 high/medium，最多 2 条 + 查看全部问题）→ 「成员」扁平列表（状态点、姓名、自然语言当前任务/等待任务、未读、`›`）→ 分隔线 → 「最近活动」（最多 3 条自然语言摘要 + 相对时间）→ 「查看全部活动」/「运行分析」/「团队信息」→ 底部固定一行 `任务 x/y` 与 `Nk tokens · P%`（分别进入任务与资源明细）。
- **首页（终态）**：目标 → 两行结论「团队执行」「交付验收」；结论不同时明确写「两行结论不同，分别成立。」→ 紧凑指标行（已验证任务、独立验收、Token 消耗、缓存读取，均可点入对应详情）→ 「查看验收证据 / 查看协作记录 / 运行分析 / 团队信息」。首次终态提示是一条可关闭的细行（`role="alert"` 只有一个），不遮挡结论；关闭后同原因仍由状态行可查。
- **成员详情**：状态行（`● 正在工作` 等 + 未读）→ 当前任务（点击进入任务详情）→ 工作文件路径 → 协作记录（`→` 发送 / `←` 收到，自然语言，最多 4 条 + 查看全部协作记录）→ 资源消耗（总处理量、缓存读取、占团队用量）→ 「查看相关任务」（带成员筛选进入任务列表）。**不显示**「打开 Agent 会话」：宿主跳转能力尚未验证，列为后续功能。
- **任务**：顶部汇总（`全部 N` 或 `显示 x / 全部 y` + 清除筛选）、状态下拉（含四个状态计数）、成员下拉、有提示开关；列表每行（标题 + 状态 + 负责人/未认领 + 自然语言提示，不显示任务编号）；详情（标题、状态、负责人、任务编号、筛选排除提示与恢复、重叠诊断、前置依赖、工作文件及协作提示、完成与验证、相关动态、只读说明）。宽屏 ≥720px 列表 + 详情并排；<720px 详情替换列表，返回先回列表。依赖折叠区与工作文件占用摘要只在有内容时出现在列表底部。
- **全部活动**：筛选（成员/类型/任务、显示用量采样）与清除筛选；行默认自然语言摘要 + 相对时间；展开后显示原始事件 `#seq · 原始类型 · 时间`、完整消息正文、逐接收者送达/已读、refs/证据与「查看任务」。历史窗口截断时说明起始序号；同一消息 ID 广播只显示一次；按成员筛选覆盖发出或收到的消息。
- **验收证据**：独立验收结论、结论不同的说明、记录数量/通过/未通过/证据不足/来源、全部验收记录（状态、来源、时间、任务、摘要、证据路径）与说明；无记录时显示「尚无独立验收记录」「暂无验收记录」，不推断通过。
- **资源明细**：预算头部（真实分子/分母、百分比、超额）、超额进度条说明、预算警告、耗尽触发、消息条数；用量拆分（五分量 + 占比条）；总量与金额（总处理、生成、缓存读取、未缓存输入、缓存写入、金额/来源缺失说明、口径说明）；协作与事件计数；成员用量列表（点击进入成员详情）。
- **运行分析**（运行中和终态均可从首页进入）：总量（总消耗、缓存读取、模型输出、五项分项及占比）→ 按成员汇总（快照优先，回退到事件采样时标「估算」）→ 执行阶段（理解目标与环境检查 / 文件阅读与代码探索 / 代码实现 / 测试与修复 / 交叉验证）→ 关键耗时与耗量 → 按任务查看互验等待（有记录时）→ 预算耗尽前最后几步 → 重复操作记录 → 协作事件覆盖 → 口径与不可获得清单。
  - **全队首次提交 → 随后首次验证（可能跨任务）**：按事件序号，从全队首个 `task.completed` 到其后首个 `task.verified`，显示用时、事件数和采样估算的消耗。例如，先提交 t2、再提交 t1，随后依次验证 t1、t2，全队区间从 t2 提交算到 t1 验证。
  - **按任务查看互验等待**：按同一 `taskID` 配对，显示「提交者 → 验证者」和本次提交到验证的用时。各任务等待可能重叠，不累加，也不按任务分摊用量。按记录首次出现的顺序显示最近 5 条，超过 5 条时提示总数，可到「全部活动」按任务查看历史。
    - 提交后未见验证时显示「未见验证」。等待期间重开、取消或合并会结束本次等待，分别显示「已重开」「已取消」「已合并」。重开后重新提交另记一条。
    - 缺少任务编号、验证找不到对应提交、提交者与验证者为同一人，或等待期间事件序号有缺口，标「记录不全」。已配对但时间戳缺失或验证时间早于提交时间时，显示「用时不可获得」。
  - **重复操作记录**：只统计路径明确的同一文件重复锁定次数。重复读取文件、重复获取团队状态、重复执行测试缺少工具调用记录，标「不可获得」并给出采集建议。
  - **协作事件覆盖**：按用量采样窗口内是否记录到任务、消息、文件锁或目标更新等协作事件汇总 token。占比以实际采样增量合计为分母，单列账本未被采样覆盖的用量或采样超出账本的差额。缺少正增量采样时占比不可获得。窗口内未见协作事件时，仍可能发生阅读、推理或测试，无法据此判断产出。
- **团队信息**：目标、验收标准、约束条件、团队状态（执行/原因/评分/视角/管理器会话与模型/事件序号/最后更新）、交付与摘要（投递状态/时间/错误/幂等键/历史送达事件/脱敏摘要与复制）、连接与只读说明、注意事项入口。
- **注意事项**：全部 attention 项（标题、严重度、完整说明，点击按目标跳转）与独立诊断详情（服务端状态、诊断、恢复建议、证据事件、涉及成员、查看相关动态）；诊断不重复展示。
- **视觉**：遵循宿主语义 token（浅/深主题）；正文 13，次要 12，标题 15–16；数字等宽，ID/路径等宽。**默认界面不使用卡片背景、圆角描边或彩色告警框**：使用扁平列表、留白与细分隔线；保留的少量填充仅用于底部固定栏与详情中的代码/摘要块。原始技术术语（`handoff`、`broadcast`、`reward`、任务 ID、已读回执、协作锁、启发式评分、幂等键等）默认不出现，只在对应详情或展开行中出现。
- **响应式**：单列为主，320–1100px 均无横向溢出；宽屏任务列表 + 详情并排；首页在 360×760 内可读完三名成员与最近活动。**共享选择上下文 / 返回栈**：成员、任务、活动筛选与展开行等状态由控制器统一维护；返回按栈退回来源；切换会话/团队或失去权限时清空选择、筛选、展开与提示。

## 交互与同步

- 首页 + 详情导航；键盘 `Esc` 返回/先关窄屏任务详情/在首页关闭终态提示，`r` 刷新快照。
- `Esc` 优先级：窄屏任务详情 → 关闭详情；其他详情 → 返回上一级；首页 → 关闭终态提示。一次按键只触发一个动作。
- 先订阅事件缓冲，再取快照；按 `teamID + seq` 去重并跳过 `<= snapshot.eventSeq`；缺序 / 未知事件 / 重连合并触发一次快照刷新；不轮询、不自动唤醒、不为渲染调用模型。增量事件到达时保持当前滚动/阅读位置，折叠行不因重渲染自动展开。
- 终态提示每个团队终态只弹一次（`TerminalNoticeTracker` + 宿主 Store `terminal-notices`）；关闭后切详情、重连、刷新、重复收到相同通知均不再弹；关闭后同一状态仍由首页结论行可查；历史 `team.result_delivered` 保留用于排查（示例场景可见 3 条）。
- 关闭面板（`onClose`）只释放当前面板的团队数据与视图状态；会话头部入口由独立的 `IndicatorController` 继续更新（同一事件订阅扇出），直至窗口 half 结束。所有订阅随窗口 half 结束释放；入口不使用轮询或定时器。

## 只读边界

- 只读：不提供暂停 / 恢复 / 取消、不提供替成员验证按钮、不提供任务改派。验证需其他成员在会话中调用 `team_verify`；建队沿用会话内 `team_create`。
- 暂停 / 恢复 / 取消将在可信管理者身份、权限（`harmes_team_manage`）与预算限制经宿主验证后再评估；届时需二次确认、禁用重复点击、以服务端回执为准，终态不提供恢复 / 取消。
- 独立验收仍不自动提交，也不从团队状态或消息推断；管理器在亲自验收后可用 `team_record_acceptance` 显式记录（`passed / failed / insufficient` + 摘要与证据，可绑定 `task`），记录随团队状态持久化并在 `team_result` 与面板快照中返回。

## 演示模式与离线原型

- 原生插件演示模式：窗口选项 `{demo: true, scenario: "freetier"}`（场景 id 见 `DEMO_SCENARIOS`：`first-run`、`normal`、`auth-failure`、`freetier`、`duplicate-terminal`、`accepted-over-budget`、`completed-unaccepted`、`out-of-order`、`long-list`）；面板始终显示「演示数据 · 离线夹具」，会话头部入口显示 `演示 · ` 标签前缀、标题以 `演示数据（离线夹具） · ` 开头，不调用 `Server.RpcAsync`。
- 离线原型（`tools/panel-demo/index.html`）：直接用浏览器打开即可；复用 `plugin/gui` 的模型、范围过滤（Orca 复用试点 `scope.ts`）、夹具、控制器与视图，仅以 DOM 渲染器替换宿主 `ui` 库；页面顶部固定标注「离线原型 · 演示数据」。支持 9 个场景、360/420/720/1100 宽度、深/浅主题与纵向流程「终态首页 → 查看资源明细 → 查看运行分析 → 查看成员详情 → 确认疑似重复 → 回到协作记录」。
- URL 参数：`?scenario=normal&screen=home|member|tasks|activity|acceptance|resources|analysis|goal|issues&theme=dark|light&width=360&shot=1`；成员详情用 `screen=member&selmember=A`；任务详情用 `screen=tasks&task=t1`；活动筛选用 `amember=B&kind=task&atask=t1`；`usage=1` 显示用量采样；`graph=1` 展开依赖；`hints=1` 仅看有提示；`notice=0` 预先关闭终态提示。旧的 `tab=` 链接仍映射到 `home`/`tasks`/`activity`。
- 构建与校验：

  ```bash
  node tools/panel-demo/build.mjs              # 生成 panel-demo.bundle.js
  node tools/panel-demo/build.mjs --check      # 校验生成物是否最新
  node tools/panel-demo/verify.mjs             # CDP 无头 Chrome：23 项交互/布局检查（含截图 1 项）
  node tools/panel-demo/verify.mjs --no-shots  # 跳过截图，仅 22 项检查
  ```

- 关键截图（演示数据，本轮重建，360×760 为主）：
  - `home-running-360x760.png`：运行中首页（深色）
  - `home-running-light-360x760.png`：运行中首页（浅色）
  - `home-terminal-360x760.png`：终态首页（预算耗尽，含可关闭提示）
  - `home-terminal-accepted-360x760.png`：终态首页（交付通过但超预算）
  - `member-360x760.png`：成员详情
  - `tasks-overlap-360x760.png` / `tasks-overlap-1100x760.png`：任务重叠详情（窄/宽）
  - `activity-360x760.png`：全部活动
  - `acceptance-360x760.png`：独立验收记录
  - `resources-360x760.png`：资源明细
  - `analysis-360x760.png`：运行分析（总量、成员、阶段、协作事件覆盖与不可获得标注）
  - `goal-360x760.png`：团队信息
  - `issues-auth-360x760.png`：鉴权失败注意事项
  - 上一轮旧版截图（`overview-420x760.png`、`free-alert-420x760.png`、`member-detail-420x760.png`、`results-accepted-420x760.png`、`tasks-overlap-420x760.png`、`running.png`、`budget-exhausted.png`、`results-acceptance.png`、`tasks-overlap.png`、`narrow-light.png`）保留在同一目录作历史对照；最早的「改造前」副本在 `docs/assets/panel/before/`。

## 核验边界

| 类别 | 内容 |
|---|---|
| 历史宿主验证（本轮未重跑） | GUI 插件清单在 OpenCode Desktop v2.7.0（隔离配置目录）Extensions 列表加载为 `Harmes 0.4.1-dev`，无插件错误；宿主 GUI contract 为 1.23；服务端 RPC 与工具行为经真实宿主无模型预检（`tools/preflight-stub`，63 + 7 项）与真实模型试跑验证。 |
| 用户上一轮真实 Desktop 实测（历史，本版未重测） | 用户在隔离 OpenCode Desktop + 离线演示数据中实际打开过 Harmes 面板：原生团队状态入口显示、点击提醒进入任务页、再次点击收起、离线原型成员详情与重叠任务跳转可用；同时实测发现两个问题：① 演示模式入口用 `demoSessionID` 调 `TogglePanel` 导致点击不展开（本版已修，见上）；② 1200px 窗口中声明 420px 的侧边面板被宿主分配约 728px，挤压左侧会话（本版将请求宽度降到 360 并做全宽度响应式，但宿主最终宽度仍由宿主决定，需重新验证）。用户当时保存的 5 张截图不在本仓库内。 |
| 本轮通过（离线 / 假宿主） | 插件测试 **130/130 pass**（`cd plugin && node --test test/*.test.ts`，Node 26.13.1；含 `core-p0.test.ts` 的重复任务治理/共享意图/预算收尾/失败恢复/停滞看门狗/独立验收持久化测试，以及 model/预算/独立验收/诊断/事件同步/控制器/渲染/交互/会话头部入口测试）；`node tools/panel-demo/build.mjs --check` 通过（`panel-demo.bundle.js` **252,082 bytes、16 modules**，已重建）；`node tools/panel-demo/verify.mjs` **20/20 checks passed**（含截图 12 张，截图尺寸/正文比例、360/420/720/1100 × 8 屏无横向溢出、自然语言首页无内部术语、成员/任务/活动/验收/资源/团队信息/注意事项、返回栈、Esc 优先级、乱序去重、1,000 条用量采样折叠、鉴权诊断不改状态、重复终态一次提示、空会话探针、主题切换）；`git diff --check` 通过。 |
| 仅夹具 / 假宿主验证 | 全部视图、状态机、事件去重与缺序、跨会话隔离、预算超额、独立验收缺失、权限不足、重连、终态通知去重：`plugin/test/gui-controller.test.ts`、`gui-render.test.ts`、`panel-layout.test.ts`、`panel.test.ts`（Node 假 `ui` 库）；会话头部入口 `gui-indicator.test.ts`（状态优先级/标签/tone/短标签/演示前缀、生命周期、事件合并、会话隔离、离线隐藏、重连重载、面板 `release()` 后入口存活、`init.ts` 静态接线含演示 Session ID 回归断言）；`tools/panel-demo/verify.mjs`（无头 Chrome + 离线原型）。 |
| 尚未支持 / 未验证 | ① **本版 `session.header` 入口在真实 Desktop 会话头部中的实际显示、位置（能否紧邻上下文图标）、主题、点击展开/收起**均未验证，需用户在隔离 Desktop 中复测；② **本版布局在真实 Desktop 中的最终面板宽度**未验证：宿主可能仍按其最小宽度/记忆宽度分配，插件只能声明 `width: 360` 并保持响应式，不能保证实际 320–380px；③ 上一版实测的演示 Session ID Bug 已在源码修复并有静态回归断言，但尚未在真实 Desktop 演示环境复测点击；④ 「打开 Agent 会话」跳转未实现（宿主跳转能力未验证，界面不显示死入口）；⑤ 独立验收记录只有在管理器显式调用 `team_record_acceptance` 后才有；未记录时仍显示「尚无独立验收记录」；本轮 P0 核心机制仅在假宿主/单测验证，未重新进行真实模型试跑；⑥ 金额无统一来源；⑦ 暂停/恢复/取消等写操作未实现；⑧ 320px 极窄宽度只按无溢出检查，未做逐页截图人工审美验收。 |
