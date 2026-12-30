/**
 * Panel shell: a compact brand / back title bar, a scrollable single-column body and (on the
 * running home screen) a sticky footer with task progress and token usage.
 *
 * Navigation is one main screen + drilldown screens; there are no top tabs.
 */

import { type OverviewView, type PanelSnapshot, type ResultView, type RunAnalysisView } from "../model.ts"
import type { ScreenName } from "../state/controller.ts"
import type { RenderContext } from "./types.ts"
import { DETAIL_STACK_BELOW, badge, bodyText, emptyLine, metaText } from "./shared.ts"
import { renderHome, renderHomeFooter } from "./home.ts"
import { renderMember } from "./member.ts"
import { renderTasks } from "./tasks.ts"
import { renderActivity } from "./activity.ts"
import { renderAcceptance } from "./acceptance.ts"
import { renderResources } from "./resources.ts"
import { renderAnalysis } from "./analysis.ts"
import { renderTeamInfo } from "./team-info.ts"
import { renderIssues } from "./issues.ts"

const ROOT_KEYS = ["Escape", "r"]

function goBack(ctx: RenderContext): void {
  if (
    ctx.state.screen === "tasks" &&
    ctx.state.taskDetailOpen &&
    ctx.state.selectedTaskID !== null &&
    ctx.width < DETAIL_STACK_BELOW
  ) {
    ctx.actions.closeTaskDetail()
    return
  }
  ctx.actions.back()
}

function onRootKey(ctx: RenderContext, ev: UiEvent): void {
  const key = ev.keyName ?? ev.key ?? ""
  if (!key) return
  if (key === "Escape") {
    if (ctx.state.screen !== "home") {
      goBack(ctx)
      return
    }
    if (ctx.state.notice) ctx.actions.dismissNotice()
    return
  }
  if (key === "r" || key === "R") ctx.actions.refresh()
}

function demoBadge(ctx: RenderContext): UiNode | null {
  if (!ctx.state.demo) return null
  return badge(ctx.ui, "演示数据 · 离线夹具", "warning")
}

function refreshButton(ctx: RenderContext): UiNode {
  const { ui, view, actions } = ctx
  return ui.iconButton({
    icon: "refresh",
    label: "刷新快照（只读）",
    size: "small",
    variant: "ghost",
    onPress: view.Handler(() => actions.refresh()),
  })
}

function brandRow(ctx: RenderContext): UiNode {
  const { ui } = ctx
  return ui.row(
    { w: "full", align: "center", gap: 6, py: 2 },
    [
      ui.icon("harmes:team", { size: 16, color: "accent" }),
      ui.text("Harmes", { size: 15, weight: "semibold", color: "text-strong" }),
      demoBadge(ctx),
      ui.spacer({ grow: 1 }),
      refreshButton(ctx),
    ].filter((node): node is UiNode => node !== null),
  )
}

function screenTitle(state: RenderContext["state"], snapshot: PanelSnapshot | null): string {
  const screen: ScreenName = state.screen
  switch (screen) {
    case "member": {
      const member = snapshot?.members.find((item) => item.id === state.selectedMemberID)
      return member?.name ?? "成员"
    }
    case "tasks":
      return state.taskDetailOpen && state.selectedTaskID ? "任务详情" : "任务"
    case "activity":
      return "全部活动"
    case "acceptance":
      return "验收证据"
    case "resources":
      return "资源明细"
    case "analysis":
      return "运行分析"
    case "goal":
      return "团队信息"
    case "issues":
      return "需要注意"
    default:
      return "Harmes"
  }
}

function backTitleRow(ctx: RenderContext, title: string): UiNode {
  const { ui, view, actions } = ctx
  return ui.row(
    { w: "full", align: "center", gap: 6, py: 2 },
    [
      ui.frame(
        {
          direction: "row",
          align: "center",
          gap: 4,
          px: 4,
          py: 3,
          radius: 6,
          hover: "surface-hover",
          focusable: true,
          role: "button",
          label: "返回",
          onPress: view.Handler(() => goBack(ctx)),
        },
        [
          ui.icon("arrow-left", { size: 16, color: "text-weak" }),
          ui.text(title, { size: 15, weight: "semibold", color: "text-strong", wrap: true, maxLines: 1 }),
        ],
      ),
      ui.spacer({ grow: 1 }),
      demoBadge(ctx),
      refreshButton(ctx),
    ].filter((node): node is UiNode => node !== null),
  )
}

function topBar(ctx: RenderContext, snapshot: PanelSnapshot | null): UiNode {
  if (ctx.state.screen === "home") return brandRow(ctx)
  return backTitleRow(ctx, screenTitle(ctx.state, snapshot))
}

function warningRows(ctx: RenderContext): UiNode[] {
  const { ui, view, actions, state } = ctx
  const rows: UiNode[] = []
  if (state.connection === "offline" || state.stale) {
    rows.push(
      ui.row(
        { w: "full", align: "start", gap: 6, py: 2 },
        [
          ui.icon("warning", { size: 14, color: "status-warning" }),
          ui.text(
            state.connection === "offline"
              ? "连接已断开 · 显示上次数据（可能已过期）"
              : "数据可能已过期 · 可使用刷新重试",
            { size: 12, color: "status-warning", wrap: true, grow: 1 },
          ),
        ],
      ),
    )
  }
  if (state.refreshError) {
    rows.push(
      ui.row(
        { w: "full", align: "center", gap: 6, wrap: true },
        [
          ui.icon("warning", { size: 14, color: "status-warning" }),
          ui.text(`更新失败：${state.refreshError}`, { size: 12, color: "status-warning", wrap: true, grow: 1 }),
          ui.button({ text: "重试", variant: "ghost", size: "small", onPress: view.Handler(() => actions.refresh()) }),
        ],
      ),
    )
  }
  return rows
}

function renderBody(
  ctx: RenderContext,
  snapshot: PanelSnapshot,
  overview: OverviewView,
  result: ResultView,
  analysis: RunAnalysisView,
): UiNode[] {
  const { state } = ctx
  switch (state.screen) {
    case "member": {
      const member = overview.members.find((item) => item.id === state.selectedMemberID) ?? null
      if (!member) return [emptyLine(ctx.ui, "没有找到这个成员。")]
      return renderMember(ctx, snapshot, member)
    }
    case "tasks":
      return [renderTasks(ctx, snapshot)]
    case "activity":
      return renderActivity(ctx, snapshot)
    case "acceptance":
      return renderAcceptance(ctx, result)
    case "resources":
      return renderResources(ctx, overview, result)
    case "analysis":
      return renderAnalysis(ctx, analysis)
    case "goal":
      return renderTeamInfo(ctx, overview, result)
    case "issues":
      return renderIssues(ctx, overview)
    case "home":
    default:
      return renderHome(ctx, snapshot, overview, result)
  }
}

function readyScreen(
  ctx: RenderContext,
  snapshot: PanelSnapshot,
  overview: OverviewView,
  result: ResultView,
  analysis: RunAnalysisView,
): UiNode {
  const { ui, view, state } = ctx
  const pad = ctx.width < 480 ? 12 : 16
  const footer = state.screen === "home" && !overview.terminal ? renderHomeFooter(ctx, overview) : null
  return ui.frame(
    {
      w: "full",
      h: "full",
      direction: "col",
      fill: "bg-base",
      focusable: true,
      keys: ROOT_KEYS,
      onKey: view.Handler((ev) => onRootKey(ctx, ev)),
    },
    [
      ui.col({ w: "full", px: pad, pt: 8, pb: 2, gap: 4 }, [topBar(ctx, snapshot)]),
      ui.frame(
        { w: "full", grow: 1, scrollY: true, direction: "col", px: pad, pt: 4, pb: 20, gap: 8 },
        [...warningRows(ctx), ...renderBody(ctx, snapshot, overview, result, analysis)],
      ),
      footer,
    ].filter((node): node is UiNode => node !== null),
  )
}

function stateHeader(ctx: RenderContext): UiNode {
  return brandRow(ctx)
}

function stateScreen(
  ctx: RenderContext,
  title: string,
  tone: "neutral" | "warning" | "danger",
  children: UiNode[],
): UiNode {
  const { ui, view } = ctx
  const pad = ctx.width < 480 ? 12 : 16
  return ui.frame(
    {
      w: "full",
      h: "full",
      direction: "col",
      fill: "bg-base",
      focusable: true,
      keys: ROOT_KEYS,
      onKey: view.Handler((ev) => {
        if (ev.keyName === "Escape" && ctx.state.screen !== "home") goBack(ctx)
        if (ev.keyName === "r" || ev.keyName === "R") ctx.actions.refresh()
      }),
    },
    [
      ui.col({ w: "full", px: pad, pt: 8, pb: 2 }, [stateHeader(ctx)]),
      ui.frame(
        { w: "full", grow: 1, scrollY: true, direction: "col", px: pad, py: 16, gap: 10 },
        [
          ui.text(title, {
            size: 16,
            weight: "semibold",
            wrap: true,
            color: tone === "danger" ? "status-danger" : tone === "warning" ? "status-warning" : "text-strong",
          }),
          ...children,
        ],
      ),
    ],
  )
}

function loadingScreen(ctx: RenderContext): UiNode {
  const { ui } = ctx
  const pad = ctx.width < 480 ? 12 : 16
  return ui.frame(
    { w: "full", h: "full", direction: "col", fill: "bg-base" },
    [
      ui.col({ w: "full", px: pad, pt: 8, pb: 2 }, [stateHeader(ctx)]),
      ui.col(
        { w: "full", grow: 1, px: pad, py: 16, gap: 10, justify: "center", align: "center" },
        [
          ui.text("正在读取团队数据…", { size: 13, color: "text-weak" }),
          ui.progressBar({ w: "full", indeterminate: true, height: 2, tone: "accent", label: "加载中" }),
        ],
      ),
    ],
  )
}

function emptyState(ctx: RenderContext): UiNode {
  const { ui } = ctx
  const children: UiNode[] = [
    bodyText(ui, "创建团队后，这里会显示目标、成员、任务与协作动态。", { wrap: true }),
  ]
  if (ctx.state.probeForbidden) {
    children.push(
      metaText(ui, `受控演示探针：查询另一个团队被拒绝（${ctx.state.probeForbidden}）。错误信息已脱敏，不包含其他团队数据。`, { wrap: true }),
    )
  }
  if (ctx.state.demo) {
    children.push(metaText(ui, "演示数据 · 未连接真实团队，不会读取或修改任何真实团队。", { wrap: true }))
  }
  children.push(
    ui.button({ text: "刷新", variant: "outline", size: "small", onPress: ctx.view.Handler(() => ctx.actions.refresh()) }),
  )
  return stateScreen(ctx, "还没有可见的团队", "neutral", children)
}

function forbiddenScreen(ctx: RenderContext): UiNode {
  const { ui, view, actions, state } = ctx
  const children: UiNode[] = [
    bodyText(ui, state.forbiddenMessage || "服务端拒绝了这次读取。", { wrap: true }),
    metaText(ui, "面板不会绕过权限，也不会展示无权访问的团队数据。", { wrap: true }),
  ]
  if (state.probeForbidden) {
    children.push(metaText(ui, `受控演示探针：查询另一个团队被拒绝（${state.probeForbidden}）。错误信息已脱敏，不包含其他团队数据。`, { wrap: true }))
  }
  children.push(ui.button({ text: "重试", variant: "outline", size: "small", onPress: view.Handler(() => actions.refresh()) }))
  return stateScreen(ctx, "无权查看这个团队", "warning", children)
}

function errorScreen(ctx: RenderContext): UiNode {
  const { ui, view, actions, state } = ctx
  const children: UiNode[] = [
    bodyText(ui, state.errorMessage || "读取团队失败。", { wrap: true }),
    metaText(ui, "没有显示任何猜测数据；可以重试或稍后刷新。", { wrap: true }),
  ]
  if (state.demo) children.push(metaText(ui, "演示数据 · 未连接真实团队。", { wrap: true }))
  children.push(ui.button({ text: "重试", variant: "outline", size: "small", onPress: view.Handler(() => actions.refresh()) }))
  return stateScreen(ctx, "加载团队失败", "danger", children)
}

/** Main panel entry: renders state screens until a snapshot is ready, then the routed screen. */
export function renderPanel(ctx: RenderContext): UiNode {
  const { state } = ctx
  if (state.phase === "loading" || state.phase === "idle") return loadingScreen(ctx)
  if (state.phase === "empty") return emptyState(ctx)
  if (state.phase === "forbidden") return forbiddenScreen(ctx)
  if (state.phase === "error") return errorScreen(ctx)
  if (!state.snapshot || !state.view) return loadingScreen(ctx)
  return readyScreen(ctx, state.snapshot, state.view.overview, state.view.result, state.view.analysis)
}

export { ROOT_KEYS }
