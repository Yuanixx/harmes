/**
 * Full activity screen: natural-language summaries in a flat timeline; expanding a row reveals
 * the raw event, full message text and per-recipient delivery/read state. High-frequency usage
 * samples are collapsed by default. Viewing or expanding never marks messages as read.
 */

import {
  TERMINAL_NOTICE_NOTE,
  activityPlainText,
  activityTaskIDs,
  formatClock,
  formatRelativeTime,
  type ActivityItem,
  type ActivityView,
  type PanelSnapshot,
} from "../model.ts"
import type { RenderContext } from "./types.ts"
import { divider, emptyLine, metaText, navRow, toneColor } from "./shared.ts"

function plainToneColor(item: ActivityItem): string {
  if (item.tone === "danger") return "status-danger"
  if (item.tone === "success") return "status-success"
  if (item.tone === "warning") return "status-warning"
  return "text-base"
}

function renderExpanded(ctx: RenderContext, snapshot: PanelSnapshot, item: ActivityItem): UiNode {
  const { ui, actions } = ctx
  const nameOf = (id: string): string => snapshot.members.find((member) => member.id === id)?.name ?? id
  const nodes: UiNode[] = []
  if (item.message) {
    const message = item.message
    // A short, unmodified body may already be visible in the row summary.
    if (!activityPlainText(item, snapshot).endsWith(`：${message.text}`)) {
      nodes.push(ui.text(`正文：${message.text}`, { size: 12, color: "text-base", wrap: true, selectable: true }))
    }
    const recipients = message.recipients.map((recipient) => {
      const delivery =
        recipient.delivery === "ok" ? "已送达" : recipient.delivery === "failed" ? "投递失败" : "投递未知"
      const read = recipient.read ? "有已读回执" : "无回执"
      return `${nameOf(recipient.memberID)}（${delivery}，${read}）`
    })
    if (recipients.length > 0) {
      nodes.push(ui.text(`收件人：${recipients.join("、")}`, { size: 12, color: "text-weak", wrap: true }))
    }
    const receipt = message.read.readBy.length ? message.read.label : "无回执"
    nodes.push(ui.text(`消息类型 ${message.performative} · 投递：${message.delivery.label} · ${receipt}`, {
      size: 12,
      color: "text-weaker",
      wrap: true,
    }))
    if (message.refs.length > 0) {
      nodes.push(ui.text(`引用：${message.refs.join("、")}`, { size: 12, color: "text-weaker", wrap: true }))
    }
    if (message.evidence) {
      nodes.push(ui.text(`证据：${message.evidence}`, { size: 12, color: "text-weaker", mono: true, wrap: true, selectable: true }))
    }
  } else {
    nodes.push(ui.text(item.detail, { size: 12, color: "text-weak", wrap: true, selectable: true }))
  }
  nodes.push(ui.text(`#${item.seq} · ${item.raw.type} · ${formatClock(item.at)}`, { size: 12, color: "text-weaker", mono: true, wrap: true }))
  for (const taskID of activityTaskIDs(item, snapshot)) {
    const label = `查看任务 ${taskID}`
    nodes.push(
      navRow(ctx, {
        label,
        onPress: () => actions.openTask(taskID),
        py: 4,
        children: [ui.text(label, { size: 12, color: "text-weak", grow: 1, wrap: true })],
      }),
    )
  }
  return ui.col({ w: "full", gap: 3, pl: 14, pb: 4 }, nodes)
}

function renderActivityRow(ctx: RenderContext, snapshot: PanelSnapshot, item: ActivityItem): UiNode {
  const { ui, view, actions, state } = ctx
  const expanded = state.expandedActivityKey === item.key
  const toggle = expanded ? "收起" : "展开"
  const plain = activityPlainText(item, snapshot)
  const header = ui.frame(
    {
      w: "full",
      direction: "row",
      gap: 8,
      align: "start",
      py: 5,
      px: 4,
      radius: 6,
      hover: "surface-hover",
      focusable: true,
      role: "button",
      label: `${formatRelativeTime(item.at, state.clock)} ${plain}，${toggle}`,
      onPress: view.Handler(() => actions.toggleActivityItem(item.key)),
      ...(expanded ? { selected: true } : {}),
    },
    [
      ui.col({ grow: 1, gap: 1 }, [
        ui.text(plain, { size: 13, color: plainToneColor(item), wrap: true }),
      ]),
      ui.text(formatRelativeTime(item.at, state.clock), {
        size: 12,
        color: "text-weaker",
        noWrap: true,
        minW: 44,
        textAlign: "end",
      }),
      ui.text(toggle, { size: 12, weight: "medium", color: "accent", noWrap: true, shrink: false }),
    ],
  )
  if (!expanded) return header
  return ui.col({ w: "full", gap: 2 }, [header, renderExpanded(ctx, snapshot, item)])
}

export function renderActivity(ctx: RenderContext, snapshot: PanelSnapshot): UiNode[] {
  const { ui, view, actions, state } = ctx
  const activity: ActivityView = ctx.state.view!.activity
  const nodes: UiNode[] = []
  const filtersActive = state.activityMember !== "all" || state.activityKind !== "all" || state.activityTaskID !== null

  nodes.push(
    ui.row(
      { w: "full", align: "center", gap: 6, wrap: true },
      [
        ui.select({
          w: 130,
          value: state.activityMember,
          options: [{ value: "all", label: "全部成员" }, ...activity.members.map((member) => ({ value: member.id, label: member.name }))],
          onChange: view.Handler((ev) => actions.setActivityMember(ev.value ?? "all")),
        }),
        ui.select({
          w: 120,
          value: state.activityKind,
          options: activity.kinds.map((kind) => ({ value: kind.kind, label: kind.label })),
          onChange: view.Handler((ev) => actions.setActivityKind((ev.value ?? "all") as typeof state.activityKind)),
        }),
        activity.hiddenUsageSamples > 0
          ? ui.button({
              text: `显示用量采样 (${activity.hiddenUsageSamples})`,
              variant: "ghost",
              size: "small",
              onPress: view.Handler(() => actions.toggleUsageSamples()),
            })
          : state.showUsageSamples
            ? ui.button({
                text: "隐藏用量采样",
                variant: "ghost",
                size: "small",
                pressed: true,
                onPress: view.Handler(() => actions.toggleUsageSamples()),
              })
            : null,
      ].filter((node): node is UiNode => node !== null),
    ),
  )

  const visibleTotal = Math.max(0, activity.allCount - activity.hiddenUsageSamples)
  const countText = filtersActive
    ? `显示 ${activity.items.length} / 全部 ${visibleTotal} 条`
    : `共 ${activity.items.length} 条活动`
  nodes.push(
    ui.row(
      { w: "full", align: "center", gap: 6, wrap: true },
      [
        ui.text(countText, { size: 12, color: "text-weak", grow: 1 }),
        state.activityTaskID
          ? ui.text(`按任务 ${state.activityTaskID} 筛选`, { size: 12, color: "text-weaker" })
          : null,
        filtersActive
          ? ui.button({ text: "清除筛选", variant: "ghost", size: "small", onPress: view.Handler(() => actions.clearActivityFilters()) })
          : null,
      ].filter((node): node is UiNode => node !== null),
    ),
  )
  if (state.eventsTruncated) {
    nodes.push(metaText(ui, `事件历史已截断，仅保留最近窗口（从 #${state.historyFloor} 起）。`, { wrap: true }))
  }
  nodes.push(metaText(ui, TERMINAL_NOTICE_NOTE, { wrap: true }))

  if (activity.items.length === 0) {
    nodes.push(emptyLine(ui, filtersActive ? "当前筛选下没有活动。" : "暂无活动。"))
    return nodes
  }

  if (activity.items.length > 60) {
    nodes.push(
      ui.virtualList({
        w: "full",
        count: activity.items.length,
        estimatedRowHeight: 44,
        version: `${state.revision}:${state.expandedActivityKey ?? ""}:${ctx.width}`,
        rowKey: (index) => activity.items[index].key,
        renderRow: (index) => renderActivityRow(ctx, snapshot, activity.items[index]),
      }),
    )
    return nodes
  }

  activity.items.forEach((item, index) => {
    if (index > 0) nodes.push(divider(ui))
    nodes.push(renderActivityRow(ctx, snapshot, item))
  })
  return nodes
}
