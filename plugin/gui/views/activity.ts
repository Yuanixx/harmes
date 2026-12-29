/**
 * Activity: merged timeline (task / message / lock / verify / budget / system / member / usage)
 * in stable team-sequence order. High-frequency usage.sampled rows are collapsed by default.
 * Messages show delivery and explicit read receipts separately; viewing never marks as read.
 */

import { TERMINAL_NOTICE_NOTE, formatClock, formatInt, type ActivityItem, type ActivityKind, type ActivityView, type PanelSnapshot } from "../model.ts"
import type { RenderContext } from "./types.ts"
import { badge, callout, card, emptyLine, metaText, sectionTitle, toneColor } from "./shared.ts"
import { renderBudgetDetails } from "./budget.ts"

const KIND_TEXT: Record<ActivityKind, string> = {
  task: "任务",
  verify: "验证",
  message: "消息",
  lock: "协作锁",
  budget: "预算",
  system: "系统",
  usage: "用量采样",
  member: "成员",
}

function renderActivityRow(ctx: RenderContext, item: ActivityItem, narrow: boolean): UiNode {
  const { ui } = ctx
  const children: UiNode[] = [
    ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
      ui.text(`#${item.seq}`, { size: 12, color: "text-weaker", mono: true }),
      ui.text(formatClock(item.at), { size: 12, color: "text-weaker", tabular: true }),
      badge(ui, KIND_TEXT[item.kind] ?? item.kind, item.tone === "neutral" ? "neutral" : item.tone),
      ui.text(item.title, { size: 13, weight: "medium", color: toneColor(item.tone), wrap: true, grow: 1 }),
    ]),
  ]
  if (item.detail) {
    children.push(ui.text(item.detail, { size: 12, color: "text-base", wrap: true, maxLines: narrow ? 5 : 3, selectable: true }))
  }
  if (item.message) {
    const message = item.message
    const deliveryTone = message.delivery.status === "failed" ? "danger" : message.delivery.status === "partial" ? "warning" : "neutral"
    const readTone = message.read.readBy.length > 0 ? "success" : "warning"
    children.push(
      ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
        ui.text(`${message.from} → ${message.to.join(", ")} · ${message.performative}`, { size: 12, color: "text-weak" }),
        badge(ui, `送达：${message.delivery.label}`, deliveryTone),
        badge(ui, message.read.label, readTone),
      ]),
    )
    if (message.read.readBy.length === 0) {
      children.push(metaText(ui, "未收到已读回执：查看面板不会替成员标记已读。", { wrap: true }))
    }
    if (message.refs.length > 0 || message.evidence) {
      children.push(metaText(ui, `关联：${[...message.refs, ...(message.evidence ? [message.evidence] : [])].join(" · ")}`, { wrap: true }))
    }
  }
  if (item.memberID || item.taskID) {
    children.push(metaText(ui, [item.memberID ? `成员 ${item.memberID}` : "", item.taskID ? `任务 ${item.taskID}` : ""].filter(Boolean).join(" · ")))
  }
  return ui.frame(
    {
      w: "full",
      direction: "col",
      gap: 4,
      pad: 8,
      radius: 6,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
    },
    children,
  )
}

export function renderActivity(ctx: RenderContext, activityView: ActivityView, snapshot: PanelSnapshot): UiNode[] {
  const { ui, view, actions, state } = ctx
  const narrow = ctx.width < 480
  const wide = ctx.width >= 900
  const nodes: UiNode[] = []
  const overview = ctx.state.view?.overview
  const budget = overview?.budget

  if (budget) {
    nodes.push(
      ui.collapsible(
        {
          w: "full",
          title: "预算用量与明细分布",
          open: state.budgetOpen,
          icon: "window-analytics",
          badge: `${formatInt(budget.tokensObserved)} / ${formatInt(budget.tokenBudget)} · ${budget.percentLabel}`,
          onToggle: view.Handler(() => actions.toggleBudget()),
        },
        [ui.col({ w: "full", gap: 8, pt: 8 }, renderBudgetDetails(ctx, budget))],
      ),
    )
  }

  if (state.refreshError) {
    nodes.push(
      callout(ui, "warning", [
        ui.text(`增量刷新失败：${state.refreshError}`, { size: 12, color: "status-warning", wrap: true }),
        metaText(ui, "当前显示的是上次成功读取的数据；可按「刷新」重试，面板不会自动轮询。"),
      ]),
    )
  }

  const filterControls: UiNode[] = []
  if (narrow) {
    filterControls.push(
      ui.select({
        value: state.activityMember,
        options: [{ value: "all", label: "全部成员" }, ...activityView.members.map((member) => ({ value: member.id, label: member.name }))],
        onChange: view.Handler((ev) => actions.setActivityMember(ev.value ?? "all")),
      }),
      ui.select({
        value: state.activityKind,
        options: activityView.kinds.map((kind) => ({ value: kind.kind, label: kind.label })),
        onChange: view.Handler((ev) => actions.setActivityKind((ev.value ?? "all") as ActivityKind | "all")),
      }),
    )
  } else if (wide) {
    filterControls.push(
      ui.segmented({
        items: [{ id: "all", label: "全部成员" }, ...activityView.members.map((member) => ({ id: member.id, label: member.name }))],
        value: state.activityMember,
        onChange: view.Handler((ev) => actions.setActivityMember(ev.value ?? "all")),
      }),
      ui.segmented({
        items: activityView.kinds.map((kind) => ({ id: kind.kind, label: kind.label })),
        value: state.activityKind,
        onChange: view.Handler((ev) => actions.setActivityKind((ev.value ?? "all") as ActivityKind | "all")),
      }),
    )
  } else {
    filterControls.push(
      ui.segmented({
        items: [{ id: "all", label: "全部成员" }, ...activityView.members.map((member) => ({ id: member.id, label: member.name }))],
        value: state.activityMember,
        onChange: view.Handler((ev) => actions.setActivityMember(ev.value ?? "all")),
      }),
      ui.select({
        value: state.activityKind,
        options: activityView.kinds.map((kind) => ({ value: kind.kind, label: kind.label })),
        onChange: view.Handler((ev) => actions.setActivityKind((ev.value ?? "all") as ActivityKind | "all")),
      }),
    )
  }

  nodes.push(
    card(ui, { pad: 10, gap: 6 }, [
      ui.row({ w: "full", align: "center", gap: 8, wrap: true }, [
        ui.text(`动态 ${activityView.items.length} / ${activityView.allCount}`, { size: 13, weight: "semibold", color: "text-strong" }),
        metaText(ui, "按团队序号升序稳定排列；同一序号只显示一次"),
        ui.button({
          text: state.showUsageSamples ? "隐藏用量采样" : `显示用量采样 (${activityView.hiddenUsageSamples})`,
          variant: state.showUsageSamples ? "primary" : "ghost",
          size: "small",
          onPress: view.Handler(() => actions.toggleUsageSamples()),
        }),
      ]),
      ui.row({ w: "full", align: "center", gap: 8, wrap: true }, filterControls),
      state.activityTaskID
        ? ui.row({ w: "full", align: "center", gap: 8, wrap: true }, [
            badge(ui, `任务筛选：${state.activityTaskID}`, "accent"),
            ui.button({ text: "清除任务筛选", variant: "ghost", size: "small", onPress: view.Handler(() => actions.clearActivityTask()) }),
          ])
        : null,
      activityView.hiddenUsageSamples > 0 && !state.showUsageSamples
        ? metaText(ui, `已折叠 ${activityView.hiddenUsageSamples} 条高频 usage.sampled 采样（默认折叠，可按需展开）。`, { wrap: true })
        : null,
      state.eventsTruncated
        ? metaText(ui, `仅加载最近的事件窗口（起始序号 > ${state.historyFloor}）；更早的历史未在面板中显示。`, { wrap: true })
        : null,
    ].filter((node): node is UiNode => node !== null)),
  )

  if (activityView.items.length === 0) {
    nodes.push(
      card(ui, { pad: 12, gap: 6 }, [
        emptyLine(ui, activityView.allCount === 0 ? "该团队还没有事件记录。" : "当前筛选条件下没有事件。"),
        activityView.allCount > 0
          ? ui.button({
              text: "清除筛选",
              variant: "ghost",
              size: "small",
              onPress: view.Handler(() => {
                actions.setActivityMember("all")
                actions.setActivityKind("all")
                actions.clearActivityTask()
              }),
            })
          : null,
      ].filter((node): node is UiNode => node !== null)),
    )
  } else if (activityView.items.length > 60) {
    const items = activityView.items
    nodes.push(
      ui.virtualList({
        w: "full",
        count: items.length,
        estimatedRowHeight: narrow ? 104 : 88,
        version: `${state.revision}:${items.length}:${state.activityMember}:${state.activityKind}:${state.activityTaskID ?? ""}:${state.showUsageSamples}`,
        rowKey: (index: number) => items[index].key,
        gap: 4,
        renderRow: (index: number) => renderActivityRow(ctx, items[index], narrow),
      }),
    )
  } else {
    nodes.push(ui.col({ w: "full", gap: 6 }, activityView.items.map((item) => renderActivityRow(ctx, item, narrow))))
  }

  nodes.push(metaText(ui, TERMINAL_NOTICE_NOTE + " 消息的「已送达」与「已读回执」分开显示；发送失败、部分送达与未收到回执各有文案。", { wrap: true }))
  return nodes
}
