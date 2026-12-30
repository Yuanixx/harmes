/**
 * Home screen: one clean summary for a running team (goal, progress, members, recent
 * activity) or a terminal team (goal, two independent verdicts, key numbers, drilldowns).
 * Technical records stay in the drilldown screens; this surface stays natural-language.
 */

import {
  activityPlainText,
  formatCompactTokens,
  formatPercent,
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
    ? overview.attention.filter((item) => item.id.startsWith("diagnostic:") || item.id === "result:not_delivered")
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
      label: `${truncate(team.objective || team.teamID, narrow ? 18 : 34)} · ${statusView(team.status).label}`,
    })),
    onChange: view.Handler((ev) => actions.selectTeam(ev.value ?? overview.teamID)),
  })
}

export function renderHome(ctx: RenderContext, snapshot: PanelSnapshot, overview: OverviewView, result: ResultView): UiNode[] {
  const { ui, state } = ctx
  const status = statusText(overview.status, overview.statusLabel)
  const meta = `${overview.members.length} 个成员 · ${status} · 只读`

  const objective: UiNode = ui.text(overview.objective || "（未填写团队目标）", {
    size: ctx.width < 480 ? 16 : 17,
    weight: "semibold",
    color: "text-strong",
    wrap: true,
    maxLines: 3,
    selectable: true,
  })
  const metaLine: UiNode = metaText(ui, meta, { wrap: true })
  const switcher = teamSwitcher(ctx, overview)
  const notice = noticeRow(ctx, overview.statusLabel)

  if (overview.terminal) {
    return renderTerminalHome(ctx, snapshot, overview, result, [objective, metaLine, notice, switcher].filter((node): node is UiNode => node !== null))
  }
  return renderActiveHome(ctx, snapshot, overview, [objective, metaLine, notice, switcher].filter((node): node is UiNode => node !== null))
}

function renderActiveHome(ctx: RenderContext, snapshot: PanelSnapshot, overview: OverviewView, head: UiNode[]): UiNode[] {
  const { ui, actions, state } = ctx
  const nodes: UiNode[] = [...head]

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

  nodes.push(
    keyValue(ui, "团队执行", execution.statusLabel, { color: toneColor(execution.statusTone), labelW: 88 }),
  )
  nodes.push(keyValue(ui, "交付验收", verdict.text, { color: verdict.color, labelW: 88 }))
  if (result.conclusionsDiffer) {
    nodes.push(ui.text("两行结论不同，分别成立。", { size: 12, color: "status-warning", wrap: true }))
  }

  nodes.push(...issuesSection(ctx, overview, true))
  nodes.push(divider(ui, { my: 4 }))

  const verified = execution.verifiedTasks
  const totalTasks = execution.totalTasks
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
  const cacheShare = overview.budget.breakdown.cacheReadShare
  const tokenColor =
    overview.budget.tone === "danger"
      ? "status-danger"
      : overview.budget.tone === "warning"
        ? "status-warning"
        : "text-base"

  const metric = (label: string, value: string, color: string, onPress: () => void): UiNode =>
    navRow(ctx, {
      label: `${label} ${value}`,
      onPress,
      py: 6,
      children: [
        ui.text(label, { size: 13, color: "text-weak", grow: 1 }),
        ui.text(value, { size: 13, weight: "medium", color, tabular: true, noWrap: true }),
      ],
    })

  nodes.push(metric("已验证任务", `${verified} / ${totalTasks}`, "text-base", () => actions.openTasks()))
  nodes.push(metric("独立验收", acceptanceValue, acceptanceColor, () => actions.openAcceptance()))
  nodes.push(metric("Token 消耗", formatCompactTokens(overview.budget.tokensObserved), tokenColor, () => actions.openResources()))
  nodes.push(metric("缓存读取", cacheShare !== null ? formatPercent(cacheShare) : "—", "text-base", () => actions.openResources()))

  nodes.push(divider(ui, { my: 4 }))
  const drill = (label: string, onPress: () => void, muted = false): UiNode =>
    navRow(ctx, {
      label,
      onPress,
      py: 6,
      children: [ui.text(label, { size: 13, color: muted ? "text-weaker" : "text-base", grow: 1 })],
    })
  nodes.push(drill("查看验收证据", () => actions.openAcceptance()))
  nodes.push(drill("查看协作记录", () => actions.openActivity()))
  nodes.push(drill("查看资源明细", () => actions.openResources()))
  nodes.push(drill("团队信息", () => actions.openGoal(), true))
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
