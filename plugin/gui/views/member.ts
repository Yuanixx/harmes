/** Member detail screen: what this agent is doing, its files, collaboration and usage. */

import {
  breakdownTotal,
  formatInt,
  formatPercent,
  type MemberView,
  type PanelSnapshot,
} from "../model.ts"
import type { RenderContext } from "./types.ts"
import {
  divider,
  emptyLine,
  keyValue,
  metaText,
  navRow,
  sectionLabel,
  toneColor,
} from "./shared.ts"

function statusText(member: MemberView): string {
  return member.status === "working" ? "正在工作" : member.statusLabel
}

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim()
  if (clean.length <= max) return clean
  return clean.slice(0, Math.max(1, max - 1)) + "…"
}

export function renderMember(ctx: RenderContext, snapshot: PanelSnapshot, member: MemberView): UiNode[] {
  const { ui, actions, state } = ctx
  const nodes: UiNode[] = []
  const nameOf = (id: string): string => snapshot.members.find((item) => item.id === id)?.name ?? id

  nodes.push(
    ui.row(
      { w: "full", align: "center", gap: 6, py: 2 },
      [
        ui.text("●", { size: 9, color: toneColor(member.statusTone), noWrap: true }),
        ui.text(statusText(member), { size: 13, weight: "medium", color: toneColor(member.statusTone) }),
        member.unread > 0 ? metaText(ui, `· ${member.unread} 条未读`) : null,
      ].filter((node): node is UiNode => node !== null),
    ),
  )

  nodes.push(sectionLabel(ui, "当前任务"))
  if (member.currentTask) {
    const title = member.currentTaskTitle || member.currentTask
    nodes.push(
      navRow(ctx, {
        label: `当前任务：${title}`,
        onPress: () => actions.openTask(member.currentTask!),
        py: 5,
        children: [
          ui.col({ grow: 1, gap: 1 }, [
            ui.text(title, { size: 13, weight: "medium", color: "text-strong", wrap: true }),
            metaText(ui, member.status === "working" ? "进行中" : statusText(member)),
          ]),
        ],
      }),
    )
  } else {
    nodes.push(emptyLine(ui, member.offline ? "已离线，没有进行中的任务。" : "等待任务，暂无进行中的任务。"))
  }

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
  nodes.push(sectionLabel(ui, "协作记录"))
  const messages = snapshot.recentMessages
    .filter((message) => message.from === member.id || message.to.includes(member.id))
    .sort((a, b) => b.at - a.at)
    .slice(0, 4)
  if (messages.length === 0) {
    nodes.push(emptyLine(ui, "暂无协作记录。"))
  } else {
    for (const message of messages) {
      const outgoing = message.from === member.id
      const peerNames = outgoing
        ? message.to.map((id) => nameOf(id)).join("、") || "团队"
        : nameOf(message.from)
      nodes.push(
        ui.row(
          { w: "full", align: "start", gap: 8, py: 4 },
          [
            ui.text(outgoing ? "→" : "←", { size: 13, color: "text-weaker", noWrap: true, minW: 12 }),
            ui.col({ grow: 1, gap: 1 }, [
              ui.text(peerNames, { size: 12, weight: "medium", color: "text-base", wrap: true }),
              ui.text(clip(message.text, 64), { size: 12, color: "text-weak", wrap: true, maxLines: 2 }),
            ]),
          ],
        ),
      )
    }
  }
  nodes.push(
    navRow(ctx, {
      label: "查看全部协作记录",
      onPress: () => actions.openMemberActivity(member.id),
      py: 5,
      children: [ui.text("查看全部协作记录", { size: 12, color: "text-weak", grow: 1 })],
    }),
  )

  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "资源消耗"))
  if (member.tokensObserved <= 0 && !member.breakdown) {
    nodes.push(emptyLine(ui, "暂无用量记录。"))
  } else {
    const processed = member.breakdown ? breakdownTotal(member.breakdown) : member.tokensObserved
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
