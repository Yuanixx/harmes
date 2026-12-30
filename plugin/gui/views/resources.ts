/** Resource detail screen: budget breakdown, totals, accounting counts and per-member usage. */

import { formatInt, formatPercent, type OverviewView, type ResultView } from "../model.ts"
import type { RenderContext } from "./types.ts"
import { renderBudgetDetails } from "./budget.ts"
import { divider, emptyLine, keyValue, metaText, navRow, sectionLabel } from "./shared.ts"

export function renderResources(ctx: RenderContext, overview: OverviewView, result: ResultView): UiNode[] {
  const { ui, actions } = ctx
  const nodes: UiNode[] = []
  const resource = result.resource

  nodes.push(...renderBudgetDetails(ctx, overview.budget))

  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "协作与事件计数"))
  nodes.push(keyValue(ui, "消息记录", `${formatInt(resource.messages)} 条`))
  nodes.push(keyValue(ui, "已读记录", `${formatInt(resource.readReceipts)} 次`))
  nodes.push(keyValue(ui, "工作文件占用", `${formatInt(resource.fileLocks)} 个`))
  nodes.push(keyValue(ui, "疑似重复任务", `${formatInt(resource.overlaps)} 对（仅提醒）`))
  nodes.push(keyValue(ui, "事件总数", `${formatInt(resource.events)} 条`))

  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "成员用量"))
  if (overview.members.length === 0) {
    nodes.push(emptyLine(ui, "团队尚未创建成员。"))
  } else {
    const members = [...overview.members].sort((a, b) => b.tokensObserved - a.tokensObserved)
    for (const member of members) {
      nodes.push(
        navRow(ctx, {
          label: `查看 ${member.name} 的用量详情`,
          onPress: () => actions.openMember(member.id),
          py: 5,
          children: [
            ui.text(member.name, { size: 13, color: "text-base", grow: 1, wrap: true }),
            ui.text(formatInt(member.tokensObserved), { size: 12, color: "text-base", tabular: true, noWrap: true }),
            ui.text(member.usageShare !== null ? ` · ${formatPercent(member.usageShare)}` : "", {
              size: 12,
              color: "text-weaker",
              tabular: true,
              noWrap: true,
            }),
          ],
        }),
      )
    }
  }
  nodes.push(metaText(ui, "用量数据仅来自成员会话的观测记录；未提供的金额不估算，不预估耗尽时间。", { wrap: true }))
  return nodes
}
