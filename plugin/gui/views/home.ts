/**
 * Home screen: one clean summary for a running team (goal, progress, members, recent
 * activity) or a terminal team (goal, two independent verdicts, key numbers, drilldowns).
 * Technical records stay in the drilldown screens; this surface stays natural-language.
 */

import {
  activityPlainText,
  formatClock,
  formatCompactTokens,
  formatDuration,
  formatInt,
  formatPercent,
  formatRelativeTime,
  isActiveTask,
  statusView,
  taskStatusView,
  type OverviewView,
  type PanelSnapshot,
  type ResultView,
} from "../model.ts"
import type { RenderContext } from "./types.ts"
import { canAddTask, renderAddTask } from "./add-task.ts"
import { memberTaskLine } from "./member.ts"
import {
  chevron,
  divider,
  emptyLine,
  inlinePress,
  issueSubtitle,
  memberUsageLabel,
  metaText,
  navRow,
  sectionLabel,
  teamTotalLabel,
  toneColor,
  truncate,
} from "./shared.ts"

function statusText(status: string, statusLabel: string): string {
  return status === "running" ? "正在运行" : statusLabel
}

function objectiveHeader(ctx: RenderContext, overview: OverviewView, meta: string): UiNode {
  const { ui, view, actions, state } = ctx
  const raw = overview.objective.trim()
  const maxLen = ctx.width < 480 ? 18 : 28
  const long = raw.length > maxLen || raw.includes("\n")
  const clause = raw.split(/[，。；！？\n]|[;,!?]\s/, 1)[0].trim()
  const short = clause.length >= 5 && clause.length <= maxLen ? clause : truncate(raw, maxLen)
  const title = ui.text((long ? short : raw) || "未填写团队目标", {
    size: 17, weight: "semibold", color: "text-strong", grow: 1, wrap: true,
  })
  const expanded = long && state.objectiveExpanded
  const heading = long ? navRow(ctx, {
    label: expanded ? "收起完整目标" : "展开完整目标",
    onPress: () => actions.toggleObjective(),
    py: 1, px: 0, showChevron: false,
    children: [title, metaText(ui, expanded ? "收起" : "展开", { color: "accent", weight: "medium", noWrap: true })],
  }) : title
  // Announce the status line once, without repeating the execution verdict in a banner.
  const notice = state.notice
  const status = metaText(ui, meta, { color: "text-weak", wrap: true, grow: 1 })
  const summary = notice ? ui.frame(
    { w: "full", direction: "row", gap: 4, align: "center", role: "alert", label: notice.label },
    [status, ui.button({ text: "关闭", label: "关闭结束提示", variant: "outline", size: "small", onPress: view.Handler(() => actions.dismissNotice()) })],
  ) : status
  return ui.col({ w: "full", gap: 3, py: 4 }, [
    heading, summary,
    expanded ? ui.text(raw, { size: 13, color: "text-base", wrap: true, selectable: true, pt: 4 }) : null,
  ])
}

function issuesSection(ctx: RenderContext, overview: OverviewView, terminal: boolean): UiNode[] {
  const { ui, actions } = ctx
  const offline = overview.members.filter((member) => member.offline).length
  const items = terminal
    ? overview.attention.filter(
        (item) =>
          item.id.startsWith("diagnostic:") ||
          item.id === "result:not_delivered",
      )
    : overview.attention.filter((item) => item.severity === "high" || item.severity === "medium")
  if (items.length === 0) return []
  const shown = items.slice(0, 2)
  const nodes: UiNode[] = [sectionLabel(ui, "需要注意")]
  for (const item of shown) {
    nodes.push(
      navRow(ctx, {
        label: `${item.title}：${issueSubtitle(item, overview.members.length, offline)}`,
        onPress: () => {
          if (item.target) actions.goToAttention(item.target)
          else actions.openIssues()
        },
        align: "start",
        children: [
          ui.icon(item.tone === "danger" ? "warning" : "info", { size: 14, color: toneColor(item.tone) }),
          ui.col({ grow: 1, gap: 2 }, [
            ui.text(item.title, { size: 13, weight: "medium", color: "text-strong", wrap: true }),
            ui.text(issueSubtitle(item, overview.members.length, offline), { size: 12, color: "text-weak", wrap: true }),
          ]),
        ],
      }),
    )
  }
  if (overview.attention.length > shown.length || overview.diagnostics.length > 0 || terminal) {
    nodes.push(
      navRow(ctx, {
        label: "查看全部问题",
        onPress: () => actions.openIssues(),
        py: 5,
        children: [
          ui.text("查看全部问题", { size: 12, color: "text-weak", grow: 1 }),
          overview.attention.length > 0 ? metaText(ui, `${overview.attention.length} 项`) : null,
        ].filter((node): node is UiNode => node !== null),
      }),
    )
  }
  return nodes
}

function teamSwitcher(ctx: RenderContext, overview: OverviewView): UiNode | null {
  const { ui, view, actions, state } = ctx
  if (state.scopeTeams.length <= 1) return null
  const narrow = ctx.width < 480
  return ui.select({
    w: "full",
    value: overview.teamID,
    options: state.scopeTeams.map((team) => ({
      value: team.teamID,
      label: `${truncate(team.objective, narrow ? 10 : 18) || "未填写团队目标"} · ${team.teamID.slice(-6)} · ${statusView(team.status).label}`,
    })),
    onChange: view.Handler((ev) => actions.selectTeam(ev.value ?? overview.teamID)),
  })
}

/** Settlement checklist shown while the team is still finalizing (members stopped, usage locked). */
function settlementRows(ctx: RenderContext): UiNode[] {
  const settlement = ctx.state.snapshot?.settlement ?? {}
  const { ui } = ctx
  const nodes: UiNode[] = [sectionLabel(ui, "结算清单")]
  const row = (icon: string, color: string, text: string): UiNode =>
    ui.row({ w: "full", align: "center", gap: 6, py: 2 }, [
      ui.icon(icon, { size: 14, color }),
      ui.text(text, { size: 12, color, grow: 1, wrap: true }),
    ])

  if (settlement.executionStopped === true) {
    nodes.push(row("circle-check", "status-success", "成员已停止执行"))
  } else if (settlement.executionStopped === false) {
    nodes.push(row("warning", "status-warning", "仍有成员在执行，等待停止"))
  } else {
    nodes.push(row("info", "text-weak", "正在确认成员是否停止"))
  }

  if (settlement.usageConfirmed === true) {
    nodes.push(row("circle-check", "status-success", "最终用量已确认"))
  } else {
    nodes.push(row("info", "text-weak", "正在核对最终用量"))
  }

  if (settlement.assurance === "confirmed") {
    nodes.push(row("circle-check", "status-success", "结算确认：宿主已确认"))
  } else if (settlement.assurance === "best_effort") {
    nodes.push(row("warning", "status-warning", "结算确认：尽力确认（无宿主权威信号）"))
  } else {
    nodes.push(row("info", "text-weak", "结算确认：尚不确定"))
  }

  if (settlement.baseReason) {
    const mapped =
      settlement.baseReason === "all tasks verified"
        ? "全部任务已通过验证"
        : settlement.baseReason === "all active tasks verified"
          ? "全部有效任务已通过验证"
          : settlement.baseReason
    nodes.push(row("info", "text-weak", `结束原因：${mapped}`))
  }
  if (typeof settlement.startedAt === "number") {
    nodes.push(row("info", "text-weak", `开始结算：${formatClock(settlement.startedAt)}`))
  }
  return nodes
}

function terminalMeta(ctx: RenderContext, snapshot: PanelSnapshot): string {
  // Late usage and independent acceptance can both change updatedAt after execution ends.
  const terminalEvent = snapshot.status === "budget_exhausted" ? "budget.exhausted" : `team.${snapshot.status}`
  const end = ctx.state.events.find((event) => event.teamID === snapshot.teamID && event.type === terminalEvent)?.at
  if (snapshot.createdAt <= 0 || !end || end < snapshot.createdAt) return "已结束"
  const ms = end - snapshot.createdAt
  const duration = ms >= 1000 && ms < 60_000 ? `${Math.round(ms / 100) / 10} 秒` : formatDuration(ms)
  return `已结束 · 用时 ${duration}`
}

export function renderHome(ctx: RenderContext, snapshot: PanelSnapshot, overview: OverviewView, result: ResultView): UiNode[] {
  const status = overview.terminal ? terminalMeta(ctx, snapshot) : statusText(overview.status, overview.statusLabel)
  const meta = `${overview.members.length} 名成员 · ${status}${canAddTask(ctx, snapshot) ? "" : " · 只读"}`
  const head = [objectiveHeader(ctx, overview, meta)]
  const switcher = teamSwitcher(ctx, overview)
  if (switcher) head.push(switcher)
  if (overview.terminal) {
    return renderTerminalHome(ctx, snapshot, overview, result, head)
  }
  return renderActiveHome(ctx, snapshot, overview, head)
}

function progressHeading(ctx: RenderContext, { tasks }: OverviewView): UiNode {
  const { ui, actions } = ctx
  const counts = `已提交 ${tasks.submitted}/${tasks.total}　已互验 ${tasks.verified}/${tasks.total}`
  return navRow(ctx, {
    label: `任务进度，${counts}，查看全部任务`, onPress: () => actions.openTasks(), py: 4, px: 0,
    children: [
      ui.text("任务进度", { size: 14, weight: "semibold", color: "text-strong", noWrap: true }),
      ui.text(counts, { grow: 1, textAlign: "end", size: 12, tabular: true, color: "text-weak", wrap: true }),
    ],
  })
}

function renderActiveHome(ctx: RenderContext, snapshot: PanelSnapshot, overview: OverviewView, head: UiNode[]): UiNode[] {
  const { ui, actions, state } = ctx
  const nodes: UiNode[] = [...head, ...renderAddTask(ctx, snapshot)]

  if (overview.status === "finalizing") {
    nodes.push(...settlementRows(ctx))
  }

  const total = overview.tasks.total
  const verified = overview.tasks.verified
  if (total > 0) {
    nodes.push(
      progressHeading(ctx, overview),
      ui.progressBar({
        w: "full", value: verified, max: total, height: 4,
        tone: verified === total ? "success" : "accent", label: `已互验任务 ${verified}/${total}`,
      }),
    )
  }

  nodes.push(...issuesSection(ctx, overview, false))
  const cap = overview.budget.memberTokenBudget
  nodes.push(sectionLabel(ui, "成员"))
  if (cap !== undefined) {
    nodes.push(metaText(ui, "每人新用量 / 上限（不计缓存读取）", { wrap: true }))
    nodes.push(metaText(ui, teamTotalLabel(overview.budget.tokensObserved), { wrap: true }))
  }
  if (overview.members.length === 0) {
    nodes.push(emptyLine(ui, "团队尚未创建成员。"))
  } else {
    for (const member of overview.members) {
      const taskLine = memberTaskLine(member, snapshot)
      nodes.push(
        navRow(ctx, {
          label: `${member.name}，${taskLine}`,
          onPress: () => actions.openMember(member.id),
          align: "start",
          py: 6,
          children: [
            ui.row({ align: "center", minW: 10, pt: 3 }, [
              ui.text("●", { size: 9, color: toneColor(member.statusTone), noWrap: true }),
            ]),
            ui.col({ grow: 1, minW: 0, gap: 1 }, [
              ui.text(member.name, { size: 13, weight: "medium", color: "text-strong", wrap: true }),
              ui.text(taskLine, { size: 12, color: "text-weak", wrap: true, maxLines: 2 }),
              cap !== undefined ? metaText(ui, memberUsageLabel(member.newTokens, cap), { wrap: true }) : null,
            ]),
            member.unread > 0 ? metaText(ui, `未读 ${member.unread}`, { noWrap: true }) : null,
          ].filter((node): node is UiNode => node !== null),
        }),
      )
    }
  }

  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "最近活动"))
  const recent = overview.recent.slice(-3).reverse()
  if (recent.length === 0) {
    nodes.push(emptyLine(ui, "暂无活动。"))
  } else {
    for (const item of recent) {
      const text = activityPlainText(item, snapshot)
      nodes.push(
        navRow(ctx, {
          label: `查看活动：${text}`,
          onPress: () => actions.openActivityItem(item.key),
          py: 4,
          children: [
            ui.text(text, {
              size: 13,
              color: "text-base",
              grow: 1,
              wrap: true,
              minW: 0,
              maxLines: 3,
            }),
            ui.text(formatRelativeTime(item.at, state.clock), {
              size: 12,
              color: "text-weaker",
              noWrap: true,
              minW: 44,
              textAlign: "end",
            }),
          ],
        }),
      )
    }
  }
  nodes.push(
    navRow(ctx, {
      label: "查看全部活动",
      onPress: () => actions.openActivity(),
      py: 5,
      children: [ui.text("查看全部活动", { size: 12, color: "text-weak", grow: 1 })],
    }),
  )
  nodes.push(
    navRow(ctx, {
      label: "运行分析",
      onPress: () => actions.openAnalysis(),
      py: 5,
      children: [ui.text("运行分析", { size: 12, color: "text-weaker", grow: 1 })],
    }),
  )
  nodes.push(
    navRow(ctx, {
      label: "团队信息",
      onPress: () => actions.openGoal(),
      py: 5,
      children: [ui.text("团队信息", { size: 12, color: "text-weaker", grow: 1 })],
    }),
  )
  return nodes
}

function renderTerminalHome(
  ctx: RenderContext,
  snapshot: PanelSnapshot,
  overview: OverviewView,
  result: ResultView,
  head: UiNode[],
): UiNode[] {
  const { ui, actions } = ctx
  const nodes: UiNode[] = [...head]
  const deliverables = result.deliverables
  const budget = overview.budget

  const verdict =
    deliverables.status === "passed"
      ? { text: "通过", color: "status-success" }
      : deliverables.status === "failed"
        ? { text: "未通过", color: "status-danger" }
        : deliverables.status === "mixed"
          ? { text: "部分通过", color: "status-warning" }
          : deliverables.status === "insufficient"
            ? { text: "证据不足", color: "status-warning" }
            : { text: "尚无记录", color: "text-weak" }

  const verdictRow = (label: string, value: string, color: string) =>
    ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
      ui.text(label, { size: 14, color: "text-base", grow: 1 }),
      ui.icon(color === "status-success" ? "circle-check" : color === "text-weak" ? "info" : "warning", { size: 16, color }),
      ui.text(value, { size: 14, color, weight: "semibold", wrap: true }),
    ])
  const { total, verified, merged, revoked } = overview.tasks
  const pending = total - verified
  const explanation = pending > 0
    ? `${snapshot.status === "budget_exhausted" ? "预算耗尽" : "团队结束"}时，仍有 ${pending} 项任务未完成互验。`
    : deliverables.status === "none" ? "团队互验不能替代独立验收。"
    : total > 0 && snapshot.status === "budget_exhausted" ? "全部任务已互验，团队因预算耗尽结束。"
    : total > 0 ? "全部任务已互验，交付结论以独立验收为准。" : "交付结论以独立验收为准。"
  nodes.push(ui.col({ w: "full", fill: "bg-weak", radius: 10, pad: 13, gap: 9 }, [
    verdictRow("交付验收", verdict.text, verdict.color),
    verdictRow("团队执行", result.teamExecution.statusLabel, toneColor(statusView(snapshot.status).tone)),
    ui.text(explanation, { size: 13, wrap: true, color: "text-weak" }),
  ]))
  nodes.push(...issuesSection(ctx, overview, true))
  const link = (label: string, onPress: () => void, note = "", muted = false): UiNode => navRow(ctx, {
    label, onPress, py: 6, px: 0,
    children: [
      ui.text(label, { size: 13, color: muted ? "text-weak" : "text-base", grow: 1, wrap: true }),
      note ? metaText(ui, note, { color: "text-weak", wrap: true }) : null,
    ],
  })
  const rows = [progressHeading(ctx, overview)]
  for (const task of snapshot.tasks.filter(isActiveTask).slice(0, 3)) {
    const status = task.status === "verified" ? "已互验" : task.status === "done" ? "未互验"
      : task.status === "claimed" ? "未提交" : task.status === "open" ? "未认领" : taskStatusView(task.status).label
    const owner = task.owner || "—"
    rows.push(navRow(ctx, {
      label: `${owner}，${task.title}，${status}`, onPress: () => actions.openTask(task.id), px: 0, py: 6,
      children: [
        ui.text(truncate(owner, 3), { size: 12, weight: "semibold", minW: 24, textAlign: "center", py: 3, px: 3, radius: 7, fill: "bg-weak", color: "accent" }),
        ui.text(task.title, { size: 13, color: "text-base", grow: 1, minW: 0, truncate: true }),
        ui.text(status, { size: 12, noWrap: true, color: task.status === "verified" ? "status-success" : "status-warning" }),
      ],
    }))
  }
  if (total > 3) rows.push(link(`查看全部 ${total} 项任务`, () => actions.openTasks()))
  const closed = [merged ? `已合并 ${merged} 项` : "", revoked ? `已撤销 ${revoked} 项` : ""].filter(Boolean).join(" · ")
  if (closed) rows.push(link(closed, () => actions.openTasks(), "不计入进度", true))
  nodes.push(ui.col({ w: "full", gap: 3, pt: 5 }, rows), divider(ui))

  const hasBudget = budget.tokenBudget > 0
  const over = hasBudget && budget.overBy > 0
  const perMember = budget.memberTokenBudget !== undefined
  const budgetLabel = perMember ? "单人最高新用量 / 每人上限" : "Token 预算"
  const used = formatInt(budget.memberTokensUsed ?? budget.tokensObserved)
  const limit = formatInt(budget.tokenBudget)
  const percent = over ? `超出 ${formatPercent(budget.overBy / budget.tokenBudget)}` : budget.percentLabel
  const cacheShare = budget.breakdown.cacheReadShare
  nodes.push(ui.col({ w: "full", gap: 6, pt: 5 }, [
    ui.row({ w: "full", align: "center", justify: "between", wrap: true }, [
      ui.text(budgetLabel, { size: 14, weight: "semibold", color: "text-strong" }),
      perMember ? metaText(ui, "不计缓存读取") : cacheShare !== null ? metaText(ui, "含缓存读取") : null,
    ]),
    ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
      ui.text(used, { size: 22, tabular: true, weight: "semibold", color: "text-strong" }),
      ui.text(hasBudget ? `/ ${limit}` : "未提供预算上限", { size: 13, tabular: true, color: "text-weak" }),
      hasBudget ? ui.text(percent, { size: 13, grow: 1, textAlign: "end", color: over ? "status-danger" : "text-weak", tabular: true }) : null,
    ]),
    hasBudget ? ui.progressBar({ w: "full", value: budget.barValue, max: budget.barMax, height: 6, tone: budget.tone, label: `${budgetLabel} ${used} / ${limit}` }) : null,
    perMember ? metaText(ui, teamTotalLabel(budget.tokensObserved), { wrap: true }) : null,
    over ? ui.row({ w: "full", justify: "between", wrap: true }, [
      metaText(ui, `预算内 ${limit}`),
      ui.text(`超出 ${formatInt(budget.overBy)}`, { size: 12, color: "status-danger", tabular: true }),
    ]) : null,
    link("用量明细", () => actions.openResources(), cacheShare === null ? "" : `${budget.breakdown.uncovered ? "明细中" : ""}缓存读取占 ${formatPercent(cacheShare)}`),
  ]), divider(ui))
  nodes.push(link("验收证据", () => actions.openAcceptance(), `${deliverables.total} 条记录`))
  nodes.push(link("协作记录", () => actions.openActivity(), `${budget.messagesSpent}${budget.maxMessages > 0 ? ` / ${budget.maxMessages}` : ""} 条消息`))
  if (overview.members.length) {
    nodes.push(sectionLabel(ui, "成员交付与收件记录"))
    for (const member of overview.members) nodes.push(link(member.name, () => actions.openMember(member.id)))
  }
  nodes.push(link("运行分析", () => actions.openAnalysis(), "成本与效率"))
  nodes.push(link("团队信息", () => actions.openGoal()))

  nodes.push(
    ui.button({
      text: "复制摘要",
      variant: "outline",
      size: "small",
      onPress: ctx.view.Handler(() => actions.copySummary()),
    }),
  )
  return nodes
}

/** Sticky footer on the active home screen: task progress + token usage, each opens its detail. */
export function renderHomeFooter(ctx: RenderContext, overview: OverviewView): UiNode {
  const { ui, actions } = ctx
  const budget = overview.budget
  const summary = budget.memberTokensUsed !== undefined
    ? `单人最高 ${formatCompactTokens(budget.memberTokensUsed)} · ${budget.percentLabel}`
    : `${formatCompactTokens(budget.tokensObserved)} tokens` + (budget.tokenBudget > 0 ? ` · ${budget.percentLabel}` : "")
  const tokenColor =
    budget.tone === "danger" ? "status-danger" : budget.tone === "warning" ? "status-warning" : "text-weak"
  const pad = ctx.width < 480 ? 12 : 16
  return ui.frame(
    { w: "full", direction: "row", align: "center", justify: "between", gap: 8, px: pad, py: 6, fill: "bg-weak" },
    [
      inlinePress(ctx, {
        label: `查看全部任务，已验证 ${overview.tasks.verified}/${overview.tasks.total}`,
        onPress: () => actions.openTasks(),
        children: [
          ui.text(`任务 ${overview.tasks.verified}/${overview.tasks.total}`, { size: 12, weight: "medium", color: "text-weak", tabular: true }),
          chevron(ui, 12),
        ],
      }),
      inlinePress(ctx, {
        label: `查看资源明细，${summary}`,
        onPress: () => actions.openResources(),
        children: [
          ui.text(summary, { size: 12, weight: "medium", color: tokenColor, tabular: true }),
          chevron(ui, 12),
        ],
      }),
    ],
  )
}
