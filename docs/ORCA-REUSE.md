# Orca 源码复用评估（面板改版）

本轮面板改版按 `Harmes-Orca-Workspace-Prompt.md` 的要求，对 Orca（`stablyai/orca`）的候选模块做了逐项核验。核验方式：用 GitHub API 读取固定 tag/commit 下的原始文件与 `LICENSE`，只读取，不修改上游。

## 结论摘要

| 候选模块 | 固定 ref | 类别 | 本项目落地 |
|---|---|---|---|
| `src/renderer/src/components/activity/thread-list/activity-scope-filter.ts` | `v1.4.281` = `6d1c1d05c733b7ba27685e586c5b0e9927803654` | 抽取适配 | **已落地**：`plugin/gui/scope.ts`（`filterKeepingSelected`），被 `plugin/gui/views/tasks.ts` 使用 |
| `src/renderer/src/components/activity/sidebar/SidebarAgentsList.tsx` | `v1.4.281` | 参考交互 | 未移植；参考了紧凑成员行、状态与计数 |
| `src/renderer/src/components/sidebar/worktree-card-compact-agent-row.tsx` | `212c0e42a6518bc558ba75a61f8b76af64b894d2` | 参考交互 | 未移植；参考了紧凑 Agent 行的信息取舍 |
| `src/renderer/src/components/activity/ActivityPrototypePage.tsx` | `212c0e42a6518bc558ba75a61f8b76af64b894d2` | 参考交互 | 未移植；参考了筛选控件与选中状态保持的思路 |
| `src/renderer/src/components/sidebar/WorktreeList.tsx` | `7e6ef72811c4f442cea2f82d1c0622d549adf695` | 暂缓 | 未移植；项目当前没有 worktree 功能 |
| `docs/site/content/docs/activity.mdx` | `v1.4.281` | 参考交互 | 未移植代码；参考了状态分组、未读与跳转语义 |
| `docs/ARCHITECTURE.md` | `main` = `8f129a149a4b6e9956650a02ba6f8c9e7ee31e69` | 参考交互 | 未移植；仅用于理解 Orca 的 runtime/client 分层，决定不照搬 |
| `src/renderer/src/components/activity/thread-list/activity-thread-grouping.ts` | `v1.4.281` | 暂缓 | 已读源码，未移植；Harmes 动态页保持团队序号顺序，不需要分组排序 |
| `activity-event-cap.ts`、`activity-thread-list-pane.tsx` 等 | — | 未核验 | 仅索引中看到文件名，未获取源码，不做结论 |

## 分类定义

| 类别 | 含义 |
|---|---|
| 直接复用 | 不改或几乎不改就能用原实现 |
| 抽取适配 | 提取核心逻辑，改写接口后接入 Harmes |
| 参考交互 | 只参考布局、信息取舍或交互规则，不复制代码 |
| 暂缓 | 当前开发成本或依赖过高，或 Harmes 尚无对应场景 |
| 未核验 | 尚无足够源码证据 |

## 1. 已落地的源码复用试点：`activity-scope-filter.ts`

- **来源**：`src/renderer/src/components/activity/thread-list/activity-scope-filter.ts`，tag `v1.4.281`（commit `6d1c1d05c733b7ba27685e586c5b0e9927803654`）。
- **上游符号**：`filterThreadsByActivityScope`、`threadMatchesActivityScope`、`ActivityScopeFilter`。
- **相关因由**：上游用 `exemptPaneKey` 让“当前选中行在筛选变化时仍保持可见”，同时另给 `matchingThreads`（严格匹配集合）与 `hiddenCount`；注释明确说这样切换筛选不会让正在看的行凭空消失。Harmes 任务页的需求是“若筛选排除了跳转目标，要明确提示并提供恢复原筛选的路径”，语义吻合。
- **依赖审查**：
  - 直接依赖：`shared/execution-host`、`shared/repository/repo-types`、`shared/worktree/visibility/workspace-kinds`、`shared/workspace-view/workspace-creator-visibility`、`../threads/activity-thread-types`。全部是类型或上游纯函数，不涉及 DOM、Electron 或网络。
  - 间接依赖：均位于 Orca 的 shared 层，没有 React / React DOM / Zustand。
  - 因此核心循环是可以在 OpenCode GUI 插件里运行的纯函数；但业务谓词（host/repo/workspace 可见性）与 Harmes 无关，未复制。
- **改造内容（`plugin/gui/scope.ts`）**：
  - 泛化为“带 id 的条目 + 布尔谓词”，不再依赖 Orca 的 `AgentPaneThread` / `ActivityScopeFilter` 类型。
  - 保留上游行为：未隐藏任何条目时返回输入数组本身（引用相等，便于上层 memo）。
  - 保留 `matching`（严格匹配）与“选中项豁免后仍在 visible 中”。
  - 新增 `keptHidden`，供界面显示「筛选外」提示与恢复入口。
  - `hiddenCount` 口径改为“被严格筛选排除的条数”（`items.length - matching.length`，包含被豁免的选中行）；上游是“从可见列表隐藏的条数”（`threads.length - visibleThreads.length`）。差异已在源码注释中写明，避免误当成原样复用。
- **OpenCode 宿主兼容性**：纯 TypeScript、无副作用，不依赖 DOM/React；在 `plugin/gui`（GUI contract 1.23 的 `ui.*` 原语）与离线原型/Node 测试中行为一致。
- **移植成本**：约 40 行（含类型与注释），另有 3 组单元测试；无新增依赖。
- **许可与署名**：Orca 为 MIT（Copyright (c) 2026 Lovecast Inc.）；`plugin/gui/scope.ts` 文件头保留来源路径、ref、上游符号与版权声明，本文件附 MIT 全文。
- **使用与验证**：
  - 使用处：`plugin/gui/views/tasks.ts` 对状态/成员/提示三组筛选使用该函数；当跳转目标被筛选排除时，列表保留该行并标「筛选外」，详情与列表顶部显示「当前筛选未包含 t5」和「恢复原筛选」按钮。
  - 测试：`plugin/test/panel-layout.test.ts` 的 `scope: filterKeepingSelected ...` 与 `selection context ...`；离线原型 CDP 检查 `tasks: filter-excluded jump target shows a hint and a one-click filter restore` 本次通过。

## 2. 仅参考交互的候选（未复制代码）

### `SidebarAgentsList.tsx`（v1.4.281）
- **依赖**：`react`、`react-dom`（`createPortal`）、`react-i18next`、`@/store`（Zustand 应用 store）、`@/components/ui/input`，以及活动线程列表/侧栏 badge 等 Orca 内部模块。
- **兼容性**：深度绑定 Electron renderer 的 React 组件树、store 与 i18n；OpenCode GUI 插件使用契约 1.23 的 `ui.*` 原语，没有 React/DOM，**不可直接复用，也不做抽取适配**。
- **采用的交互**：成员列表一行显示“状态点 + 名字 + 状态 + 当前任务”，其余用量、锁、记录收进详情；顶部显示在线人数与总数。这些由 Harmes 自己的 `views/overview.ts` 用 `ui.*` 重写。

### `worktree-card-compact-agent-row.tsx`（212c0e42…）
- **依赖**：`react`、`lucide-react`、`AgentStateDot`、`@/hooks`、i18n 与 Orca 的 worktree/agent 展示模型。
- **兼容性**：同上，不可移植。
- **采用的交互**：紧凑行只保留识别与状态所需的最小信息，详细量放详情；Harmes 概览成员行、任务行按此原则重写。

### `ActivityPrototypePage.tsx`（212c0e42…）
- **依赖**：React、Orca store、活动线程组件与虚拟列表等。
- **兼容性**：不可移植。
- **采用的交互**：筛选条件始终可见、生效条件有明确清除入口；行只在需要时展开；Harmes 在 `views/activity.ts` 中用控制器状态与 `ui.*` 实现。

### `WorktreeList.tsx`（7e6ef728…）
- **状态**：只确认该 ref 下文件存在，未逐行审计依赖。
- **结论**：Harmes 当前没有 worktree/工作区概念，本轮不动；列入暂缓（未来做 worktree 隔离时再评估交互与数据模型）。

### `activity.mdx`（v1.4.281）
- **内容**：描述 Orca 侧边栏的 Agents feed——按状态分组、运行中的 agent 置顶、未读徽标、点击跳转到对应 worktree/pane。
- **采用的交互**：关注项摘要与“未读/需要关注”分离；Harmes 的动态页是团队事件时间线，不是线程 feed，因此不照搬分组模型。

### `docs/ARCHITECTURE.md`（main，`8f129a14…`）
- **内容要点**：runtime（`OrcaRuntimeService`）独占一台机器上的项目、工作区、终端与 agent，对外只有一个 RPC 协议；桌面端与 headless `orcad` 都托管 runtime；Renderer（React）、preload、CLI、移动端（React Native）都是它的客户端。
- **结论**：这是 Orca 自己的宿主架构，与 Harmes 的定位（OpenCode 插件 + 服务端 RPC + GUI contract 1.23）不同，不照搬其进程与 RPC 体系；仅在信息架构上分为“服务端只读快照/事件”与“前端选择上下文”两层。

### `activity-thread-grouping.ts`（v1.4.281）
- **审查**：读取了源码；按状态优先级与首次出现顺序分组。
- **结论**：暂缓。Harmes 动态页以团队序号稳定排列、按类型折叠高频采样，已满足需求；引入分组排序会增加与团队序号语义的冲突。

## 许可全文（Orca，`LICENSE` @ v1.4.281）

```text
MIT License

Copyright (c) 2026 Lovecast Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
