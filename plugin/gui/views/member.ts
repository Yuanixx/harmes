/** Member detail screen: what this agent is doing, its files, collaboration and usage. */

import {
  breakdownTotal,
  buildActivity,
  formatClock,
  formatInt,
  formatPercent,
  isTerminalStatus,
  type ActivityItem,
  type MemberView,
  type PanelSnapshot,
  type PanelTask,
} from "../model.ts"
import type { RenderContext } from "./types.ts"
import { renderAddTask } from "./add-task.ts"
import {
  divider,
  emptyLine,
  keyValue,
  memberUsageLabel,
  metaText,
  navRow,
  sectionLabel,
  toneColor,
  truncate,
} from "./shared.ts"

function statusText(member: MemberView): string {
  return member.status === "working" ? "正在工作" : member.statusLabel
}

function workOf(member: MemberView, snapshot: PanelSnapshot) {
  const claimed = snapshot.tasks.find((task) => task.owner === member.id && task.status === "claimed")
  const stale = snapshot.tasks.some((task) => task.id === member.currentTask && (task.status !== "claimed" || task.owner !== member.id))
  const title = claimed?.title || (!stale ? member.currentTaskTitle : undefined)
  const intent = member.intent
  // The runtime also writes an automatic English intent at claim time. The task row covers it.
  const text = intent?.text.trim()
  const automatic = intent?.taskID && text?.startsWith(`Working on ${intent.taskID}: `)
  const note = !automatic && text !== title ? text : undefined
  return { claimed, title, note, intent }
}

export function memberTaskLine(member: MemberView, snapshot: PanelSnapshot): string {
  const { title, note } = workOf(member, snapshot)
  if (member.status === "unavailable") return member.statusLabel
  if (member.offline) return title ? `离线 · ${title}` : "离线"
  if (member.status === "working") {
    if (note) return note
    if (!title) return "正在工作"
    return /^(正在|当前|工作中|进行中)/.test(title) ? title : `正在${title}`
  }
  if (title) return `当前任务：${title}`
  return note ? `${member.statusLabel} · ${note}` : "等待任务"
}

function taskLink(ctx: RenderContext, task: PanelTask, label: string, ...details: string[]): UiNode {
  const { ui, actions } = ctx
  return navRow(ctx, {
    label: `${label}：${task.title}`,
    onPress: () => actions.openTask(task.id), py: 4,
    children: [ui.col({ grow: 1, minW: 0, gap: 3 }, [
      ui.text(task.title, { size: 13, weight: "medium", color: "text-strong", wrap: true, maxLines: 3 }),
      ...details.map((line) => metaText(ui, line, { color: "text-base", wrap: true, maxLines: 3 })),
    ])],
  })
}

function recentWork(ctx: RenderContext, snapshot: PanelSnapshot, member: MemberView, items: ActivityItem[]): UiNode[] {
  const { ui } = ctx
  // Snapshot order is creation order, not submission order. Prefer the actual event when available.
  function latest(type: string, tasks: PanelTask[]) {
    const byID = new Map(tasks.map((task) => [task.id, task]))
    const event = items.find((item) => item.type === type && item.taskID && byID.has(item.taskID))
    return { task: event?.taskID ? byID.get(event.taskID) : tasks.at(-1), dated: !!event }
  }
  const delivery = latest("task.completed", snapshot.tasks.filter((task) =>
    task.owner === member.id && (task.status === "done" || task.status === "verified")))
  const review = latest("task.verified", snapshot.tasks.filter((task) =>
    task.status === "verified" && task.verifiedBy === member.id))
  const nodes: UiNode[] = []
  if (delivery.task) {
    const task = delivery.task
    const verifier = snapshot.members.find((m) => m.id === task.verifiedBy)?.name ?? task.verifiedBy
    const status = task.status === "done" ? "等待互验" : verifier ? `${verifier} 已互验` : "已互验 · 未记录验证人"
    nodes.push(sectionLabel(ui, delivery.dated ? "最近交付" : "已交付任务"),
      taskLink(ctx, task, "查看交付", task.summary?.trim() || task.evidence?.trim() || "未记录交付摘要或证据", status))
  } else {
    nodes.push(emptyLine(ui, "暂无交付记录。"))
  }
  if (review.task) {
    nodes.push(sectionLabel(ui, review.dated ? "最近为队友互验" : "为队友互验"),
      taskLink(ctx, review.task, "查看互验", review.task.verifyEvidence?.trim() || "未记录互验证据"))
  }
  return nodes
}

function messageRows(ctx: RenderContext, snapshot: PanelSnapshot, member: MemberView, items: ActivityItem[]): UiNode[] {
  const { ui, actions } = ctx
  const name = (id: string) => snapshot.members.find((m) => m.id === id)?.name ?? id
  const nodes: UiNode[] = []
  for (const incoming of [true, false]) {
    const list = items.filter(({ message }) => message && !message.missing &&
      (incoming ? message.to.includes(member.id) : message.from === member.id))
    if (!incoming && !list.length) continue
    const label = incoming ? "收到的消息" : "发出的消息"
    nodes.push(sectionLabel(ui, label, metaText(ui, `可见 ${list.length} 条`)))
    if (!list.length) nodes.push(emptyLine(ui, "当前会话没有可显示的收件记录。"))
    const key = `member:${member.id}:${incoming ? "received" : "sent"}`
    const expanded = ctx.state.expandedActivityKey === key
    const limit = incoming ? 4 : 2
    for (const item of expanded ? list : list.slice(0, limit)) {
      const message = item.message!
      const recipient = message.recipients.find((entry) => entry.memberID === member.id)
      const peer = incoming ? `来自 ${name(message.from)}` : `→ ${message.to.map(name).join("、") || "团队"}`
      const status = incoming ? recipient?.label || "没有回执记录" : `${message.delivery.label} · ${message.read.label}`
      const text = truncate(message.text, 160)
      nodes.push(navRow(ctx, {
        label: `查看消息全文：${peer}，${text}`,
        onPress: () => actions.openActivityItem(item.key), py: 4,
        children: [ui.col({ grow: 1, minW: 0, gap: 3 }, [
          metaText(ui, `${peer} · ${message.label}`, { color: "accent", weight: "medium", wrap: true }),
          ui.text(text, { size: 13, color: "text-strong", wrap: true, maxLines: 3 }),
          metaText(ui, `${status}${item.at ? ` · ${formatClock(item.at)}` : ""}`, {
            color: incoming && recipient?.delivery === "failed" ? "status-warning" : "text-weak", wrap: true,
          }),
        ])],
      }))
    }
    if (list.length > limit) nodes.push(ui.button({
      text: expanded ? `收起${label}` : `查看全部${label}（${list.length}）`,
      variant: "outline", size: "small", onPress: ctx.view.Handler(() => actions.toggleActivityItem(key)),
    }))
  }
  return nodes
}

function notices(ctx: RenderContext, snapshot: PanelSnapshot, member: MemberView, items: ActivityItem[]): UiNode[] {
  const { ui, actions } = ctx
  const inbox = member.inbox ?? []
  const nodes = [sectionLabel(ui, "团队简报与通知")]
  if (!inbox.length) {
    // Older teams can have notification events but no inbox projection. Keep the original evidence level.
    const history = items.filter((item) => /^(brief|notice)\./.test(item.type) &&
      (item.memberID === member.id || item.memberIDs?.includes(member.id)))
    if (!history.length) nodes.push(emptyLine(ui, "暂无可见的简报或通知记录。"))
    for (const item of history.slice(0, 3)) {
      const text = item.plainText || item.detail || item.title
      nodes.push(navRow(ctx, {
        label: `查看通知详情：${text}`, onPress: () => actions.openActivityItem(item.key),
        children: [ui.text(text, { grow: 1, minW: 0, wrap: true, maxLines: 3, color: "text-base", size: 13 })],
      }))
    }
    return nodes
  }
  const entries = [...inbox].sort((a, b) => b.at - a.at)
  const key = `member:${member.id}:inbox`
  const expanded = ctx.state.expandedActivityKey === key
  const brief = entries.find((entry) => entry.kind === "brief")
  const notice = entries.find((entry) => entry.kind === "notice")
  const visible = expanded ? entries : entries.filter((entry) => entry === brief || entry === notice)
  for (const entry of visible) {
    const title = entry.kind === "brief" ? "团队简报" : "团队通知"
    const status = entry.ok ? "已送达" : "投递失败"
    nodes.push(metaText(ui, `${title}摘要 · ${status}${entry.at ? ` · ${formatClock(entry.at)}` : ""}`, {
      wrap: true, color: entry.ok ? "text-weak" : "status-warning",
    }), ui.text(entry.text, { size: 13, color: "text-base", wrap: true, selectable: true }))
    for (const id of entry.taskIDs) {
      const task = snapshot.tasks.find((candidate) => candidate.id === id)
      if (task) nodes.push(taskLink(ctx, task, "查看通知关联任务"))
    }
  }
  if (expanded || entries.length > visible.length) nodes.push(ui.button({
    text: expanded ? "收起简报与通知" : `查看全部简报与通知（${entries.length}）`,
    variant: "outline", size: "small", onPress: ctx.view.Handler(() => actions.toggleActivityItem(key)),
  }))
  return nodes
}

export function renderMember(ctx: RenderContext, snapshot: PanelSnapshot, member: MemberView): UiNode[] {
  const { ui, actions, state } = ctx
  const nodes: UiNode[] = []
  // The activity pane's filters may still describe a different member or a single task.
  const items = buildActivity(snapshot, state.events).items.reverse()
  const { claimed, title, note, intent } = workOf(member, snapshot)
  const ended = isTerminalStatus(snapshot.status)

  nodes.push(
    ui.row(
      { w: "full", align: "center", gap: 6, py: 2 },
      [
        ui.text("●", { size: 9, color: toneColor(member.statusTone), noWrap: true }),
        ui.text(ended ? "团队已结束" : statusText(member), { size: 13, weight: "medium", color: toneColor(member.statusTone) }),
        member.unread > 0 ? metaText(ui, `· ${member.unread} 条未读`) : null,
      ].filter((node): node is UiNode => node !== null),
    ),
  )

  if (note) {
    const label = !ended && member.status === "working" ? "当前意图" : "最近意图"
    nodes.push(sectionLabel(ui, label, intent?.at ? metaText(ui, formatClock(intent.at)) : null),
      ui.text(note, { size: 13, color: "text-base", wrap: true, selectable: true }))
    const linked = snapshot.tasks.find((task) => task.id === intent?.taskID && task.id !== claimed?.id)
    if (linked) nodes.push(taskLink(ctx, linked, "意图关联任务"))
  }
  const taskLabel = ended ? "结束时的任务" : "当前任务"
  nodes.push(sectionLabel(ui, taskLabel))
  if (claimed) {
    nodes.push(taskLink(ctx, claimed, taskLabel))
  } else if (title) {
    nodes.push(ui.text(title, { size: 13, color: "text-base", wrap: true, selectable: true }))
  } else if (ended) {
    nodes.push(emptyLine(ui, "没有待提交的任务。"))
  } else if (member.status === "unavailable") {
    nodes.push(emptyLine(ui, "成员暂时无法认领任务。"))
  } else {
    nodes.push(emptyLine(ui, "暂无已认领的任务。"))
  }
  nodes.push(...renderAddTask(ctx, snapshot), ...recentWork(ctx, snapshot, member, items))
  nodes.push(divider(ui, { my: 4 }), ...messageRows(ctx, snapshot, member, items), ...notices(ctx, snapshot, member, items))
  nodes.push(navRow(ctx, {
    label: "查看全部协作记录", onPress: () => actions.openMemberActivity(member.id), py: 5,
    children: [ui.text("查看全部协作记录", { size: 13, color: "text-base", grow: 1 })],
  }))

  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "工作文件"))
  if (member.locks.length === 0) {
    nodes.push(emptyLine(ui, "暂无工作文件。"))
  } else {
    for (const path of member.locks) {
      nodes.push(ui.text(path, { size: 12, color: "text-base", mono: true, wrap: true, selectable: true }))
    }
  }

  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "资源消耗"))
  const cap = snapshot.budget.memberTokenBudget
  if (cap !== undefined) nodes.push(metaText(ui, `${memberUsageLabel(member.newTokens, cap)}（不计缓存读取）`, { wrap: true }))
  if (member.tokensObserved <= 0 && !member.breakdown) {
    nodes.push(emptyLine(ui, "暂无用量记录。"))
  } else {
    const processed = cap === undefined && member.breakdown ? breakdownTotal(member.breakdown) : member.tokensObserved
    const cacheRead = member.breakdown?.cacheRead
    nodes.push(keyValue(ui, "总处理量", formatInt(processed)))
    nodes.push(keyValue(ui, "缓存读取", cacheRead !== undefined ? formatInt(cacheRead) : "暂无拆分"))
    if (member.usageShare !== null) {
      nodes.push(metaText(ui, `占团队用量 ${formatPercent(member.usageShare)}`))
    }
  }

  nodes.push(divider(ui, { my: 4 }))
  nodes.push(
    navRow(ctx, {
      label: "查看相关任务",
      onPress: () => actions.openMemberTasks(member.id),
      py: 6,
      children: [ui.text("查看相关任务", { size: 13, color: "text-base", grow: 1 })],
    }),
  )
  if (state.demo) {
    nodes.push(metaText(ui, "演示数据 · 未连接真实团队", { wrap: true }))
  }
  return nodes
}
