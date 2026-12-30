/**
 * Full activity screen: natural-language summaries in a flat timeline; expanding a row reveals
 * the original message, source and per-recipient delivery/read state. High-frequency usage
 * samples are collapsed by default. Viewing or expanding never marks messages as read.
 */

import {
  TERMINAL_NOTICE_NOTE,
  activityPlainText,
  activityTaskIDs,
  formatClock,
  formatRelativeTime,
  type ActivityItem,
  type ActivityMessageInfo,
  type ActivityView,
  type PanelSnapshot,
} from "../model.ts"
import { isNarrow, type RenderContext } from "./types.ts"
import { divider, emptyLine, metaText, navRow, softBlock } from "./shared.ts"

function plainToneColor(item: ActivityItem): string {
  if (item.tone === "danger") return "status-danger"
  if (item.tone === "success") return "status-success"
  if (item.tone === "warning") return "status-warning"
  return "text-base"
}

/** Delivery, observation and explicit acknowledgement are independent signals. */
function receiptSummary(message: ActivityMessageInfo): string {
  const recipients = message.recipients
  if (recipients.length === 1) return recipients[0].label
  const failed = recipients.filter((r) => r.delivery === "failed").length
  const delivered = recipients.filter((r) => r.delivery === "ok").length
  const read = recipients.filter((r) => r.read).length
  const observed = recipients.filter((r) => r.observed && !r.read).length
  return [
    failed ? `${failed} 人投递失败` : "",
    delivered ? `${delivered} 人已送达` : "",
    read ? `${read} 人确认已读` : "",
    observed ? `${observed} 人已获取正文，未确认阅读` : "",
  ].filter(Boolean).join(" · ") || "暂无投递或阅读记录"
}

function renderExpanded(ctx: RenderContext, snapshot: PanelSnapshot, item: ActivityItem): UiNode {
  const { ui, actions } = ctx
  const nodes: UiNode[] = []
  const plain = activityPlainText(item, snapshot)
  const memberRow = (id: string, prefix: string, suffix = "", failed = false): UiNode => {
    const member = snapshot.members.find((candidate) => candidate.id === id)
    const name = member?.name || (id === "user" ? "用户" : id && id !== "?" ? id : "未记录")
    const text = ui.text(`${prefix}${name}${suffix}`, {
      size: 13, color: failed ? "status-danger" : "text-base", grow: 1, minW: 0, wrap: true,
    })
    if (!member) return text
    return navRow(ctx, {
      label: `查看 ${name} 的工作与收件${suffix}`,
      onPress: () => actions.openMember(id),
      py: 3,
      children: [text],
    })
  }
  const message = item.message
  if (message) {
    // Preserve the original formatting when the summary elided or rewrote any part of it.
    if (!message.missing && !plain.endsWith(`：${message.text}`)) {
      nodes.push(ui.text(`正文：${message.text}`, { size: 13, color: "text-base", wrap: true, selectable: true }))
    }
    nodes.push(metaText(ui, `消息类型：${message.label}`, { wrap: true }))
    nodes.push(memberRow(message.from, "发件人："))
    nodes.push(metaText(ui, message.recipients.length ? "收件人：" : "收件人：未记录", { wrap: true }))
    for (const recipient of message.recipients) {
      nodes.push(memberRow(recipient.memberID, "", `（${recipient.label}）`, recipient.delivery === "failed"))
    }
    if (message.refs.length > 0) {
      nodes.push(ui.text(`引用：${message.refs.join("、")}`, { size: 12, color: "text-weak", wrap: true, selectable: true }))
    }
    if (message.evidence) {
      nodes.push(ui.text(`证据：${message.evidence}`, { size: 12, color: "text-weak", wrap: true, selectable: true }))
    }
  } else {
    if (item.detail && item.detail !== plain) {
      nodes.push(ui.text(item.detail, { size: 13, color: "text-base", wrap: true, selectable: true }))
    }
    const members = item.memberIDs ?? (item.memberID ? [item.memberID] : [])
    for (const id of new Set(members)) nodes.push(memberRow(id, "相关成员："))
  }
  for (const taskID of activityTaskIDs(item, snapshot)) {
    const label = `查看任务 ${taskID}`
    const title = snapshot.tasks.find((task) => task.id === taskID)?.title
    nodes.push(
      navRow(ctx, {
        label: title ? `${label}：${title}` : label,
        onPress: () => actions.openTask(taskID),
        py: 4,
        children: [ui.col({ grow: 1, minW: 0, gap: 2 }, [
          ui.text(label, { size: 12, color: "accent", wrap: true }),
          title ? ui.text(title, { size: 13, color: "text-base", wrap: true }) : null,
        ])],
      }),
    )
  }
  const source = message?.source ?? "团队活动"
  const number = item.seq > 0 ? ` · #${item.seq}` : ""
  nodes.push(metaText(ui, `来源：${source}${number} · ${formatClock(item.at)}`, { wrap: true }))
  return softBlock(ui, nodes, { gap: 4, pad: 8 })
}

function renderActivityRow(ctx: RenderContext, snapshot: PanelSnapshot, item: ActivityItem): UiNode {
  const { ui, view, actions, state } = ctx
  const expanded = state.expandedActivityKey === item.key
  const toggle = expanded ? "收起" : "展开"
  const plain = activityPlainText(item, snapshot)
  const summary = item.message && !expanded ? receiptSummary(item.message) : ""
  const time = formatRelativeTime(item.at, state.clock)
  const stacked = isNarrow(ctx) || !!item.message
  const controls = ui.row({ align: "center", gap: 8, ...(stacked ? { w: "full" } : { shrink: false }) }, [
    ui.text(time, { size: 12, color: "text-weak", noWrap: true, shrink: false }),
    stacked ? ui.text(summary, {
      size: 12, grow: 1, minW: 0, wrap: true,
      color: item.message?.delivery.failed.length ? "status-danger" : "text-weak",
    }) : null,
    ui.row({ px: 7, py: 3, radius: 5, border: "border-strong", borderWidth: 1, fill: "bg-weak", shrink: false }, [
      ui.text(toggle, { size: 12, weight: "medium", color: "accent", noWrap: true }),
    ]),
  ])
  const header = ui.frame(
    {
      w: "full",
      direction: stacked ? "col" : "row",
      gap: stacked ? 3 : 8,
      align: stacked ? "start" : "center",
      py: 5,
      px: 4,
      radius: 6,
      hover: "surface-hover",
      focusable: true,
      role: "button",
      label: [time, plain, summary, toggle].filter(Boolean).join("，"),
      onPress: view.Handler(() => actions.toggleActivityItem(item.key)),
      ...(expanded ? { selected: true } : {}),
    },
    [
      ui.text(plain, {
        size: 13, color: plainToneColor(item), wrap: true,
        ...(stacked ? { w: "full" } : { minW: 0, grow: 1 }),
      }),
      controls,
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
  const focused = state.focusedActivityKey
    ? activity.items.find((item) => item.key === state.focusedActivityKey)
    : undefined
  // A virtualized list may not materialize the target. Render it once, before the other rows.
  const items = focused ? activity.items.filter((item) => item !== focused) : activity.items
  if (focused) {
    nodes.push(metaText(ui, "已定位到这条活动", { color: "accent", wrap: true }))
    nodes.push(renderActivityRow(ctx, snapshot, focused), divider(ui))
  } else if (state.focusedActivityKey) {
    nodes.push(emptyLine(ui, "当前活动记录中找不到这条内容，可返回查看来源。"))
  }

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
          ? ui.text(`按任务 ${state.activityTaskID} 筛选`, { size: 12, color: "text-weak", wrap: true })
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
  if (activity.missingMessages > 0 && (state.activityKind === "all" || state.activityKind === "message")) {
    nodes.push(metaText(ui, `当前历史中有 ${activity.missingMessages} 条消息缺少原文，单独的回执已隐藏。`, { wrap: true }))
  }
  nodes.push(metaText(ui, TERMINAL_NOTICE_NOTE, { wrap: true }))

  if (activity.items.length === 0) {
    nodes.push(emptyLine(ui, filtersActive ? "当前筛选下没有活动。" : "暂无活动。"))
    return nodes
  }

  if (items.length > 60) {
    nodes.push(
      ui.virtualList({
        w: "full",
        count: items.length,
        estimatedRowHeight: isNarrow(ctx) ? 62 : 44,
        version: `${state.revision}:${state.expandedActivityKey ?? ""}:${ctx.width}`,
        rowKey: (index) => items[index].key,
        renderRow: (index) => renderActivityRow(ctx, snapshot, items[index]),
      }),
    )
    return nodes
  }

  items.forEach((item, index) => {
    if (index > 0) nodes.push(divider(ui))
    nodes.push(renderActivityRow(ctx, snapshot, item))
  })
  return nodes
}
