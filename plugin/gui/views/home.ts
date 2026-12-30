/**
 * Home screen: one clean summary for a running team (goal, progress, members, recent
 * activity) or a terminal team (goal, two independent verdicts, key numbers, drilldowns).
 * Technical records stay in the drilldown screens; this surface stays natural-language.
 */

import {
  activityPlainText,
  formatClock,
  formatCompactTokens,
  formatInt,
  formatRelativeTime,
  statusView,
  type MemberView,
  type OverviewView,
  type PanelSnapshot,
  type ResultView,
} from "../model.ts"
import type { RenderContext } from "./types.ts"
import {
  chevron,
  divider,
  emptyLine,
  inlinePress,
  issueSubtitle,
  keyValue,
  metaText,
  navRow,
  sectionLabel,
  toneColor,
  truncate,
} from "./shared.ts"

function statusText(status: string, statusLabel: string): string {
  return status === "running" ? "正在运行" : statusLabel
}

function memberTaskLine(member: MemberView): string {
  const task = member.currentTaskTitle || member.currentTask
  if (member.status === "working") return task ? `正在${task}` : "正在工作"
  if (member.offline) return task ? `离线 · ${task}` : "离线"
  if (task) return `当前任务：${task}`
  return "等待任务"
}

function objectiveHeader(ctx: RenderContext, overview: OverviewView): UiNode[] {
  const { ui, view, actions, state } = ctx
  const raw = overview.objective.trim()
  const size = ctx.width < 480 ? 16 : 17
  if (!raw) {
    return [
      ui.text("（未填写团队目标）", { size, weight: "semibold", color: "text-strong", wrap: true, selectable: true }),
    ]
  }
  const narrow = ctx.width < 480
  const maxLen = narrow ? 18 : 28
  const needsToggle = raw.length > maxLen || raw.includes("\n")
  if (!needsToggle) {
    return [ui.text(raw, { size, weight: "semibold", color: "text-strong", wrap: true, selectable: true })]
  }
  const expanded = state.objectiveExpanded
  const label = expanded ? "收起完整目标" : "展开完整目标"
  const press = view.Handler(() => actions.toggleObjective())
  const title = expanded
    ? ui.text(raw, { size, weight: "semibold", color: "text-strong", wrap: true, selectable: true })
    : ui.text(truncate(raw, maxLen), { size, weight: "semibold", color: "text-strong", wrap: true, selectable: true })
  const target = ui.frame(
    { w: "full", direction: "col", gap: 2, role: "button", label, onPress: press },
    [title],
  )
  const toggle = ui.button({ text: label, variant: "ghost", size: "small", onPress: press })
  return [target, toggle]
}

function noticeRow(ctx: RenderContext, statusLabel: string): UiNode | null {
  const { ui, view, actions, state } = ctx
  const notice = state.notice
  if (!notice) return null
  const tone = notice.tone === "success" ? "success" : notice.tone === "danger" ? "danger" : "info"
  const title = notice.label.includes(" · ") ? notice.label.split(" · ").pop() ?? notice.label : notice.label
  return ui.frame(
    {
      w: "full",
      direction: "row",
      gap: 6,
      align: "start",
      py: 4,
      role: "alert",
      label: `团队已结束：${title}`,
    },
    [
      ui.icon(notice.tone === "success" ? "circle-check" : notice.tone === "danger" ? "warning" : "info", {
        size: 14,
        color: toneColor(tone),
      }),
      ui.col({ w: "full", grow: 1, gap: 1 }, [
        ui.text(`团队已结束 · ${title}`, { size: 12, weight: "medium", color: toneColor(tone), wrap: true }),
        ui.text("首次终态提示 · 关闭后不再弹出", { size: 12, color: "text-weak", wrap: true }),
      ]),
      ui.button({ text: "关闭", variant: "ghost", size: "small", onPress: view.Handler(() => actions.dismissNotice()) }),
    ],
  )
}

function issuesSection(ctx: RenderContext, overview: OverviewView, terminal: boolean): UiNode[] {
  const { ui, actions } = ctx
  const offline = overview.members.filter((member) => member.offline).length
  const items = terminal
    ? overview.attention.filter(
        (item) =>
          item.id.startsWith("diagnostic:") ||
          item.id === "result:not_delivered" ||
          item.id === "tasks:unfinished",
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
      label: `${truncate(team.teamID, narrow ? 14 : 22)} · ${statusView(team.status).label}`,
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

export function renderHome(ctx: RenderContext, snapshot: PanelSnapshot, overview: OverviewView, result: ResultView): UiNode[] {
  const { ui, state } = ctx
  const status = statusText(overview.status, overview.statusLabel)
  const meta = `${overview.members.length} 个成员 · ${status} · 只读`
  const objectiveNodes = objectiveHeader(ctx, overview)
  const metaLine: UiNode = metaText(ui, meta, { wrap: true })
  const switcher = teamSwitcher(ctx, overview)
  const notice = noticeRow(ctx, overview.statusLabel)

  const titleHead: UiNode[] = [...objectiveNodes, metaLine, switcher].filter(
    (node): node is UiNode => node !== null,
  )

  if (overview.terminal) {
    const head: UiNode[] = [notice, ...titleHead].filter((node): node is UiNode => node !== null)
    return renderTerminalHome(ctx, snapshot, overview, result, head)
  }
  const head: UiNode[] = [...objectiveNodes, metaLine, notice, switcher].filter(
    (node): node is UiNode => node !== null,
  )
  return renderActiveHome(ctx, snapshot, overview, head)
}

function renderActiveHome(ctx: RenderContext, snapshot: PanelSnapshot, overview: OverviewView, head: UiNode[]): UiNode[] {
  const { ui, actions, state } = ctx
  const nodes: UiNode[] = [...head]

  if (overview.status === "finalizing") {
    nodes.push(...settlementRows(ctx))
  }

  const total = overview.tasks.total
  const verified = overview.tasks.verified
  if (total > 0) {
    nodes.push(
      ui.row(
        { w: "full", align: "center", gap: 10, py: 4 },
        [
          ui.progressBar({
            grow: 1,
            value: verified,
            max: total,
            height: 4,
            tone: verified === total && total > 0 ? "success" : "accent",
            label: `已验证任务 ${verified}/${total}`,
          }),
          ui.text(`${verified} / ${total}`, { size: 12, color: "text-weak", tabular: true, noWrap: true, minW: 40, textAlign: "end" }),
        ],
      ),
    )
  }

  nodes.push(...issuesSection(ctx, overview, false))
  nodes.push(sectionLabel(ui, "成员"))
  if (overview.members.length === 0) {
    nodes.push(emptyLine(ui, "团队尚未创建成员。"))
  } else {
    for (const member of overview.members) {
      const taskLine = memberTaskLine(member)
      nodes.push(
        navRow(ctx, {
          label: `${member.name}，${member.statusLabel}，${taskLine}`,
          onPress: () => actions.openMember(member.id),
          align: "start",
          py: 6,
          children: [
            ui.row({ align: "center", minW: 10, pt: 3 }, [
              ui.text("●", { size: 9, color: toneColor(member.statusTone), noWrap: true }),
            ]),
            ui.col({ grow: 1, gap: 1 }, [
              ui.text(member.name, { size: 13, weight: "medium", color: "text-strong", wrap: true }),
              ui.text(taskLine, { size: 12, color: "text-weak", wrap: true, maxLines: 1 }),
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
      nodes.push(
        ui.row(
          { w: "full", align: "start", gap: 8, py: 4 },
          [
            ui.text(activityPlainText(item, snapshot), {
              size: 13,
              color: "text-base",
              grow: 1,
              wrap: true,
              maxLines: 2,
            }),
            ui.text(formatRelativeTime(item.at, state.clock), {
              size: 12,
              color: "text-weaker",
              noWrap: true,
              minW: 44,
              textAlign: "end",
            }),
          ],
        ),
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
  const execution = result.teamExecution
  const deliverables = result.deliverables
  const budget = overview.budget

  const verdict =
    deliverables.status === "passed"
      ? { text: "通过 ✓", color: "status-success" }
      : deliverables.status === "failed"
        ? { text: "未通过", color: "status-danger" }
        : deliverables.status === "mixed"
          ? { text: "部分通过", color: "status-warning" }
          : deliverables.status === "insufficient"
            ? { text: "证据不足", color: "status-warning" }
            : { text: "尚无记录", color: "text-weak" }

  nodes.push(keyValue(ui, "交付验收", verdict.text, { color: verdict.color, labelW: 88 }))

  const conclusionText =
    result.conclusion ?? (result.conclusionsDiffer ? "两行结论不同，分别成立。" : null)
  if (conclusionText) {
    nodes.push(
      ui.text(conclusionText, {
        size: 13,
        wrap: true,
        color: result.conclusionsDiffer ? "status-warning" : "text-base",
      }),
    )
  }

  nodes.push(keyValue(ui, "团队执行", execution.statusLabel, { color: "status-warning", labelW: 88 }))

  nodes.push(...issuesSection(ctx, overview, true))
  nodes.push(divider(ui, { my: 4 }))

  const acceptanceTotal = deliverables.total
  const acceptanceValue = acceptanceTotal > 0 ? `${deliverables.passed} / ${acceptanceTotal}` : "—"
  const acceptanceColor =
    deliverables.status === "passed"
      ? "status-success"
      : deliverables.status === "failed"
        ? "status-danger"
        : deliverables.status === "mixed" || deliverables.status === "insufficient"
          ? "status-warning"
          : "text-weak"
  const tokenColor =
    budget.tone === "danger"
      ? "status-danger"
      : budget.tone === "warning"
        ? "status-warning"
        : "text-base"

  const metricRow = (label: string, value: string, color: string, subtitle: string, onPress: () => void): UiNode =>
    navRow(ctx, {
      label: `${label} ${value}`,
      onPress,
      py: 6,
      children: [
        ui.col({ grow: 1, gap: 1 }, [
          ui.row({ w: "full", align: "center", gap: 8 }, [
            ui.text(label, { size: 13, color: "text-weak" }),
            ui.text(value, { size: 13, weight: "medium", color, tabular: true, noWrap: true }),
          ]),
          ui.text(subtitle, { size: 12, color: "text-weaker", wrap: true }),
        ]),
      ],
    })

  const submittedSubtitle =
    `已提交 ${execution.submittedTasks} / ${execution.totalTasks}` +
    (execution.cancelledTasks > 0 ? ` · 已合并/已撤销 ${execution.cancelledTasks} 项不计入` : "")
  nodes.push(
    metricRow(
      "已验证任务",
      `${execution.verifiedTasks} / ${execution.totalTasks}`,
      "text-base",
      submittedSubtitle,
      () => actions.openTasks(),
    ),
  )

  const acceptanceSubtitle =
    deliverables.total > 0
      ? `来自 ${deliverables.total} 条独立验收记录，与团队互验分开统计`
      : `尚无独立验收记录`
  nodes.push(
    metricRow("独立验收", acceptanceValue, acceptanceColor, acceptanceSubtitle, () => actions.openAcceptance()),
  )

  const tokenSubtitle =
    `预算 ${formatInt(budget.tokenBudget)} tokens · ${budget.percentLabel}` +
    (budget.overBy > 0 ? ` · 超额 ${formatInt(budget.overBy)}` : "")
  nodes.push(
    metricRow(
      "Token 消耗",
      formatCompactTokens(budget.tokensObserved),
      tokenColor,
      tokenSubtitle,
      () => actions.openResources(),
    ),
  )

  nodes.push(divider(ui, { my: 4 }))

  const drill = (label: string, onPress: () => void, muted = false): UiNode =>
    navRow(ctx, {
      label,
      onPress,
      py: 6,
      children: [ui.text(label, { size: 13, color: muted ? "text-weaker" : "text-base", grow: 1 })],
    })
  nodes.push(drill("查看协作记录", () => actions.openActivity()))
  nodes.push(drill("团队信息", () => actions.openGoal(), true))

  nodes.push(
    ui.button({
      text: "复制摘要",
      variant: "outline",
      size: "small",
      onPress: ctx.view.Handler(() => actions.copySummary()),
    }),
  )
  nodes.push(metaText(ui, "摘要已脱敏，不含凭据"))
  return nodes
}

/** Sticky footer on the active home screen: task progress + token usage, each opens its detail. */
export function renderHomeFooter(ctx: RenderContext, overview: OverviewView): UiNode {
  const { ui, actions } = ctx
  const budget = overview.budget
  const cacheShare = budget.breakdown.cacheReadShare
  const summary = cacheShare !== null ? `${formatCompactTokens(budget.tokensObserved)} tokens · ${budget.percentLabel}` : `${formatCompactTokens(budget.tokensObserved)} tokens`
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
