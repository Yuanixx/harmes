/**
 * Panel shell: four fixed zones (top team switcher + status, goal + anomaly summary, scrollable
 * tab content, bottom budget + connection) and responsive layout at 320–479 / 480–899 / ≥900.
 */

import {
  formatClock,
  formatInt,
  formatPercent,
  statusView,
  type OverviewView,
  type PanelSnapshot,
} from "../model.ts"
import { TAB_ORDER, type TabID } from "../state/controller.ts"
import type { RenderContext } from "./types.ts"
import { badge, bodyText, callout, card, emptyLine, metaText, toneBg, toneColor, truncate } from "./shared.ts"
import { renderOverview } from "./overview.ts"
import { renderTasks } from "./tasks.ts"
import { renderActivity } from "./activity.ts"
import { renderResults } from "./results.ts"

const ROOT_KEYS = ["ArrowLeft", "ArrowRight", "1", "2", "3", "4", "Escape", "r"]

function onRootKey(ctx: RenderContext, ev: UiEvent): void {
  const key = ev.keyName ?? ev.key ?? ""
  if (!key) return
  if (key === "ArrowLeft") {
    ctx.actions.cycleTab(-1)
    return
  }
  if (key === "ArrowRight") {
    ctx.actions.cycleTab(1)
    return
  }
  if (key >= "1" && key <= "4") {
    const tab = TAB_ORDER[Number(key) - 1]
    if (tab) ctx.actions.setTab(tab)
    return
  }
  if (key === "Escape") {
    if (ctx.state.notice) ctx.actions.dismissNotice()
    return
  }
  if (key === "r" || key === "R") ctx.actions.refresh()
}

function demoBadge(ctx: RenderContext): UiNode | null {
  if (!ctx.state.demo) return null
  return badge(ctx.ui, "演示数据 · 离线夹具", "warning")
}

function titleRow(ctx: RenderContext, right?: UiNode | null): UiNode {
  const { ui, view } = ctx
  return ui.row(
    { w: "full", align: "center", gap: 8, wrap: true },
    [
      ui.icon("harmes:team", { size: 16, color: "accent" }),
      ui.text("Harmes 团队", { size: 15, weight: "semibold", color: "text-strong" }),
      badge(ui, "只读", "neutral"),
      demoBadge(ctx),
      ui.spacer({ grow: 1 }),
      right ?? null,
    ].filter((node): node is UiNode => node !== null),
  )
}

function stateScreen(ctx: RenderContext, title: string, tone: "neutral" | "warning" | "danger", children: UiNode[]): UiNode {
  const { ui, view } = ctx
  const narrow = ctx.width < 480
  return ui.frame(
    {
      w: "full",
      h: "full",
      direction: "col",
      fill: "bg-base",
      focusable: true,
      keys: ["r"],
      onKey: view.Handler((ev) => {
        if (ev.keyName === "r" || ev.keyName === "R") ctx.actions.refresh()
      }),
    },
    [
      ui.col({ w: "full", px: narrow ? 12 : 16, pt: 12, gap: 10 }, [
        titleRow(ctx, ui.iconButton({ icon: "refresh", label: "刷新（只读）", size: "small", variant: "ghost", onPress: view.Handler(() => ctx.actions.refresh()) })),
        ui.divider({ w: "full" }),
      ]),
      ui.frame({ w: "full", grow: 1, scrollY: true, direction: "col", px: narrow ? 12 : 16, py: 16, gap: 12 }, [
        card(ui, { pad: 14, gap: 8 }, [
          ui.text(title, { size: 15, weight: "semibold", color: tone === "danger" ? "status-danger" : tone === "warning" ? "status-warning" : "text-strong", wrap: true }),
          ...children,
        ]),
      ]),
    ],
  )
}

function loadingScreen(ctx: RenderContext, text: string): UiNode {
  const { ui } = ctx
  const narrow = ctx.width < 480
  return ui.frame(
    { w: "full", h: "full", direction: "col", fill: "bg-base" },
    [
      ui.col({ w: "full", px: narrow ? 12 : 16, pt: 12, gap: 10 }, [titleRow(ctx), ui.divider({ w: "full" })]),
      ui.col({ w: "full", grow: 1, px: narrow ? 12 : 16, py: 16, gap: 10, justify: "center", align: "center" }, [
        ui.text(text, { size: 13, color: "text-weak" }),
        ui.progressBar({ w: "full", indeterminate: true, height: 2, tone: "accent", label: "加载中" }),
      ]),
    ],
  )
}

function renderHeader(ctx: RenderContext, overview: OverviewView): UiNode {
  const { ui, view, actions, state } = ctx
  const narrow = ctx.width < 480
  const currentSummary = state.scopeTeams.find((team) => team.teamID === overview.teamID)
  const roleText =
    currentSummary?.role === "member"
      ? `成员视角${currentSummary.memberID ? `（${currentSummary.memberID}）` : ""}`
      : "管理者会话"
  const switcher: UiNode | null =
    state.scopeTeams.length > 1
      ? state.scopeTeams.length <= 4 && !narrow
        ? ui.segmented({
            items: state.scopeTeams.map((team) => ({ id: team.teamID, label: truncate(team.objective || team.teamID, 10) })),
            value: overview.teamID,
            onChange: view.Handler((ev) => actions.selectTeam(ev.value ?? overview.teamID)),
          })
        : ui.select({
            w: "full",
            value: overview.teamID,
            options: state.scopeTeams.map((team) => ({
              value: team.teamID,
              label: `${truncate(team.objective || team.teamID, narrow ? 18 : 30)} · ${statusView(team.status).label}`,
            })),
            onChange: view.Handler((ev) => actions.selectTeam(ev.value ?? overview.teamID)),
          })
      : metaText(ui, `团队 ${overview.teamID}`, { mono: true })

  const metaBits: UiNode[] = [
    ui.text(roleText, { size: 12, color: "text-weak" }),
    ui.text(`事件 #${overview.eventSeq}`, { size: 12, color: "text-weaker", mono: true }),
    ui.text(`更新 ${formatClock(overview.updatedAt)}`, { size: 12, color: "text-weaker", tabular: true }),
  ]
  if (overview.managerModel && !narrow) {
    metaBits.push(ui.text(`模型 ${overview.managerModel}`, { size: 12, color: "text-weaker", wrap: true }))
  }

  return ui.col({ w: "full", px: narrow ? 12 : 16, pt: 10, pb: 8, gap: 6, fill: "bg-base" }, [
    titleRow(
      ctx,
      ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
        badge(ui, overview.statusLabel, overview.statusTone),
        ui.iconButton({
          icon: "refresh",
          label: "刷新快照（只读）",
          size: "small",
          variant: "ghost",
          onPress: view.Handler(() => actions.refresh()),
        }),
      ]),
    ),
    switcher ? ui.row({ w: "full", align: "center", gap: 8, wrap: true }, [switcher]) : null,
    ui.row({ w: "full", align: "center", gap: 8, wrap: true }, metaBits),
  ].filter((node): node is UiNode => node !== null))
}

function renderSummary(ctx: RenderContext, overview: OverviewView): UiNode {
  const { ui, view, actions, state } = ctx
  const narrow = ctx.width < 480
  const children: UiNode[] = [
    ui.text(overview.objective || "（未填写团队目标）", {
      size: narrow ? 14 : 15,
      weight: "semibold",
      color: "text-strong",
      wrap: true,
      maxLines: narrow ? 2 : 3,
      selectable: true,
    }),
  ]
  if (overview.terminal) {
    children.push(
      ui.text(
        `终态：${overview.statusLabel}${overview.reason ? ` · ${overview.reason}` : ""} · reward ${overview.reward ?? "—"}`,
        { size: 12, color: toneColor(overview.statusTone), wrap: true },
      ),
    )
  }
  if (overview.attention.length === 0) {
    children.push(metaText(ui, "暂无需要关注的事项"))
  } else {
    for (const item of overview.attention) {
      children.push(
        ui.frame(
          {
            w: "full",
            direction: "row",
            gap: 8,
            align: "start",
            pad: 6,
            radius: 6,
            fill: "surface-1",
            hover: "surface-hover",
            border: "border-weak",
            borderWidth: 1,
            focusable: true,
            role: "button",
            label: `${item.title}：${item.detail}`,
            onPress: view.Handler(() => {
              if (item.target) actions.goToAttention(item.target)
            }),
          },
          [
            badge(ui, `关注 ${severityText(item.severity)}`, item.tone),
            ui.col({ w: "full", grow: 1, gap: 2 }, [
              ui.text(item.title, { size: 13, weight: "medium", color: toneColor(item.tone), wrap: true }),
              ui.text(item.detail, { size: 12, color: "text-weak", wrap: true, maxLines: narrow ? 2 : 2 }),
            ]),
          ],
        ),
      )
    }
  }
  return ui.col({ w: "full", px: narrow ? 12 : 16, py: 8, gap: 6, fill: "bg-weak" }, children)
}

function severityText(severity: string): string {
  switch (severity) {
    case "high":
      return "高"
    case "medium":
      return "中"
    case "low":
      return "低"
    default:
      return "提示"
  }
}

function renderNotice(ctx: RenderContext): UiNode | null {
  const { ui, view, actions, state } = ctx
  const notice = state.notice
  if (!notice) return null
  const narrow = ctx.width < 480
  const icon = notice.tone === "success" ? "circle-check" : notice.tone === "danger" ? "warning" : "info"
  return ui.frame(
    {
      w: "full",
      direction: narrow ? "col" : "row",
      gap: 8,
      align: narrow ? "start" : "center",
      px: narrow ? 12 : 16,
      py: 8,
      fill: toneBg(notice.tone),
      role: "status",
    },
    [
      ui.icon(icon, { size: 16, color: toneColor(notice.tone) }),
      ui.col({ w: "full", grow: 1, gap: 2 }, [
        ui.text(`${notice.label}${notice.reward !== undefined ? ` · reward ${notice.reward}` : ""}`, {
          size: 13,
          weight: "semibold",
          color: toneColor(notice.tone),
          wrap: true,
        }),
        metaText(ui, "该提示每个团队终态只出现一次：切换页签、重连或重复收到相同通知都不会再次弹出；历史投递记录保留在「结果」与「动态」中。", {
          wrap: true,
          color: "text-weak",
        }),
      ]),
      ui.button({ text: "关闭", variant: "ghost", size: "small", onPress: view.Handler(() => actions.dismissNotice()) }),
    ],
  )
}

function renderTabs(ctx: RenderContext, overview: OverviewView): UiNode {
  const { ui, view, actions, state } = ctx
  const narrow = ctx.width < 480
  const current = state.scopeTeams.find((team) => team.teamID === overview.teamID)
  const unread = current?.counts.unread ?? 0
  const items: Array<{ id: string; label: string; badge?: string }> = [
    { id: "overview", label: "概览" },
    { id: "tasks", label: "任务", ...(overview.tasks.total > 0 ? { badge: `${overview.tasks.verified}/${overview.tasks.total}` } : {}) },
    { id: "activity", label: "动态", ...(unread > 0 ? { badge: `${unread} 未读` } : {}) },
    { id: "results", label: "结果", ...(overview.terminal ? { badge: "终态" } : {}) },
  ]
  return ui.frame({ w: "full", px: narrow ? 8 : 12, py: 4, fill: "bg-base" }, [
    ui.tabs({
      w: "full",
      items,
      value: state.tab,
      variant: narrow ? "pill" : "underline",
      size: narrow ? "small" : "normal",
      onChange: view.Handler((ev) => actions.setTab((ev.value ?? "overview") as TabID)),
    }),
  ])
}

function renderFooter(ctx: RenderContext, overview: OverviewView): UiNode {
  const { ui, view, actions, state } = ctx
  const narrow = ctx.width < 480
  const budget = overview.budget
  const budgetColor = toneColor(budget.tone === "neutral" ? "neutral" : budget.tone)
  const totals = budget.totals
  const splitLine = budget.breakdown.hasDetail
    ? [
        `总处理 ${formatInt(totals.processed)}`,
        `生成 ${formatInt(totals.generated)}（输出 ${formatInt(totals.output)} · 推理 ${formatInt(totals.reasoning)}）`,
        `缓存读取 ${formatInt(totals.cacheRead)}（${formatPercent(budget.breakdown.cacheReadShare ?? 0)}）`,
        `输入 ${formatInt(totals.input)}`,
        `缓存写入 ${formatInt(totals.cacheWrite)}`,
        totals.cost ? `金额 ${totals.cost.amount} ${totals.cost.currency}${totals.cost.source ? `（${totals.cost.source}）` : ""}` : "金额：未提供来源",
      ].join(" · ")
    : "暂无拆分（宿主未提供分量明细）"

  const connectionLabel =
    state.connection === "demo"
      ? "演示数据（离线夹具）· 未连接真实团队"
      : state.connection === "offline"
        ? state.stale
          ? "连接已断开 · 显示上次数据（可能已过期）"
          : "连接已断开"
        : state.connection === "connected"
          ? state.stale
            ? "已重连 · 正在补齐快照"
            : "已连接 · 只读"
          : "连接状态未知"
  const connectionColor =
    state.connection === "demo"
      ? "status-warning"
      : state.connection === "offline"
        ? "status-danger"
        : state.connection === "connected"
          ? "status-success"
          : "text-weaker"

  const budgetRow = ui.row(
    { w: "full", align: "center", gap: 8, wrap: true },
    [
      ui.text("预算", { size: 12, color: "text-weak" }),
      ui.text(`${formatInt(budget.tokensObserved)} / ${formatInt(budget.tokenBudget)} tokens · ${budget.percentLabel}`, {
        size: 13,
        weight: "semibold",
        color: budgetColor,
        tabular: true,
      }),
      budget.overBy > 0 ? badge(ui, `超额 ${formatInt(budget.overBy)}`, "danger") : null,
      metaText(ui, `消息 ${formatInt(budget.messagesSpent)} / ${formatInt(budget.maxMessages)}`),
      ui.spacer({ grow: 1 }),
      ui.button({
        text: state.budgetOpen ? "收起预算明细" : "展开预算明细",
        icon: "window-analytics",
        variant: "ghost",
        size: "small",
        onPress: view.Handler(() => {
          if (state.tab !== "activity") {
            actions.setTab("activity")
            actions.setBudgetOpen(true)
          } else {
            actions.toggleBudget()
          }
        }),
      }),
    ].filter((node): node is UiNode => node !== null),
  )

  const footerChildren: UiNode[] = [
    budgetRow,
    ui.progressBar({
      w: "full",
      value: budget.barValue,
      max: budget.barMax,
      tone: budget.tone,
      height: 6,
      label: `Token 预算 ${formatInt(budget.tokensObserved)} / ${formatInt(budget.tokenBudget)}（${budget.percentLabel}）`,
    }),
    budget.warning
      ? ui.text(budget.warning.text, {
          size: 12,
          color: budget.warning.level === "strong" ? "status-danger" : "status-warning",
          weight: "medium",
          wrap: true,
        })
      : null,
    narrow ? null : metaText(ui, splitLine, { wrap: true, tabular: true }),
    ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
      ui.text("●", { size: 10, color: connectionColor }),
      ui.text(connectionLabel, { size: 12, color: connectionColor, wrap: true }),
      state.connection === "offline" && state.stale ? metaText(ui, "重连后自动补一次快照；不会高频轮询。", { wrap: true }) : null,
      metaText(ui, state.lastRefreshAt ? `上次读取 ${formatClock(state.lastRefreshAt)}` : ""),
      ui.spacer({ grow: 1 }),
      metaText(ui, "只读 · 不启动模型 · 不改变团队状态"),
    ].filter((node): node is UiNode => node !== null)),
  ]

  return ui.frame(
    { w: "full", direction: "col", gap: 6, px: narrow ? 12 : 16, py: 8, fill: "bg-weak" },
    footerChildren.filter((node): node is UiNode => node !== null),
  )
}

function renderTabContent(ctx: RenderContext, snapshot: PanelSnapshot, overview: OverviewView): UiNode[] {
  const view = ctx.state.view
  if (!view) return [emptyLine(ctx.ui, "暂无视图数据")]
  switch (ctx.state.tab) {
    case "tasks":
      return renderTasks(ctx, view.tasks, snapshot)
    case "activity":
      return renderActivity(ctx, view.activity, snapshot)
    case "results":
      return renderResults(ctx, view.result, snapshot)
    default:
      return renderOverview(ctx, overview, snapshot)
  }
}

/** Top-level panel render. Synchronous and side-effect free; the host memoizes by version. */
export function renderPanel(ctx: RenderContext): UiNode {
  const { ui, view, state } = ctx
  const narrow = ctx.width < 480
  const requested = ctx.requestedSessionID

  if (requested && state.sessionID && requested !== state.sessionID) {
    return loadingScreen(ctx, "正在切换会话，读取该会话可见的团队…")
  }
  if (state.phase === "idle" || state.phase === "loading") {
    return loadingScreen(ctx, state.phase === "idle" ? "打开面板不会启动模型；正在准备只读数据…" : "正在读取团队列表与快照（只读）…")
  }
  if (state.phase === "empty") {
    return stateScreen(ctx, "当前会话没有可见的 Harmes 团队", "neutral", [
      bodyText(
        ui,
        "面板只显示由该会话通过 team_create 创建（作为管理器）的团队，或该会话作为成员所属的团队。前端不会凭团队 ID、actor 标签或任意 sessionID 越权读取其他会话的团队。",
        { wrap: true },
      ),
      emptyLine(ui, "在会话中让模型调用 team_create 创建团队后，重新打开面板即可看到；面板本身不会创建团队，也不会启动模型。"),
      state.probeForbidden
        ? callout(ui, "warning", [
            ui.text("权限不足示例（另一个会话的团队）", { size: 13, weight: "semibold", color: "status-warning" }),
            ui.text(state.probeForbidden, { size: 12, color: "text-base", wrap: true }),
            metaText(ui, "服务端拒绝（panel_forbidden），面板不会通过前端过滤或伪造身份绕过。", { wrap: true }),
          ])
        : null,
      ui.button({ text: "刷新", icon: "refresh", variant: "outline", size: "small", onPress: view.Handler(() => ctx.actions.refresh()) }),
    ].filter((node): node is UiNode => node !== null))
  }
  if (state.phase === "forbidden") {
    return stateScreen(ctx, "无权查看该团队", "danger", [
      bodyText(ui, state.forbiddenMessage ?? "服务端拒绝了读取请求。", { wrap: true }),
      bodyText(
        ui,
        "面板只允许团队的管理器会话或成员会话读取；不会凭团队 ID、actor 标签或前端过滤授权。请切回发起该团队的管理器会话，或由团队成员会话查看。",
        { wrap: true },
      ),
      ui.button({ text: "重新检查", icon: "refresh", variant: "outline", size: "small", onPress: view.Handler(() => ctx.actions.refresh()) }),
    ])
  }
  if (state.phase === "error") {
    return stateScreen(ctx, "读取团队数据失败", "danger", [
      bodyText(ui, state.errorMessage ?? "未知错误", { wrap: true }),
      emptyLine(ui, "面板为只读，不会自动重试或轮询；请检查服务器连接后手动重试。"),
      ui.button({ text: "重试", icon: "refresh", variant: "outline", size: "small", onPress: view.Handler(() => ctx.actions.retry()) }),
    ])
  }

  const overview = state.view?.overview
  const snapshot = state.snapshot
  if (!overview || !snapshot) {
    return loadingScreen(ctx, "正在读取团队快照…")
  }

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
      renderHeader(ctx, overview),
      ui.divider({ w: "full" }),
      renderSummary(ctx, overview),
      renderNotice(ctx),
      renderTabs(ctx, overview),
      ui.divider({ w: "full" }),
      ui.frame(
        { w: "full", grow: 1, direction: "col", scrollY: true, px: narrow ? 12 : 16, py: 12, gap: 12 },
        renderTabContent(ctx, snapshot, overview),
      ),
      ui.divider({ w: "full" }),
      renderFooter(ctx, overview),
    ].filter((node): node is UiNode => node !== null),
  )
}
