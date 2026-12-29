/**
 * Budget detail block: total processed / generated / cache read / amount are shown separately,
 * never collapsed into a single number. Over-budget bars fill at 100% while the real numerator
 * and overage stay visible. Without a breakdown the panel says "暂无拆分" instead of guessing.
 */

import { formatInt, formatPercent } from "../model.ts"
import type { BudgetView } from "../model.ts"
import type { RenderContext } from "./types.ts"
import { badge, bodyText, callout, emptyLine, keyValue, metaText, sectionTitle, toneColor } from "./shared.ts"

export function renderBudgetDetails(ctx: RenderContext, budget: BudgetView, options: { compact?: boolean } = {}): UiNode[] {
  const { ui } = ctx
  const narrow = ctx.width < 480
  const nodes: UiNode[] = []

  // Headline numbers + bar. When over budget the bar fills, but the label keeps 200,308 / 200,000.
  nodes.push(
    ui.row(
      { w: "full", align: "center", gap: 8, wrap: true },
      [
        ui.text(`${formatInt(budget.tokensObserved)} / ${formatInt(budget.tokenBudget)} tokens`, {
          size: 14,
          weight: "semibold",
          color: toneColor(budget.tone === "accent" ? "accent" : budget.tone === "neutral" ? "neutral" : budget.tone),
          tabular: true,
        }),
        ui.text(budget.percentLabel, { size: 13, color: toneColor(budget.tone === "accent" ? "accent" : budget.tone === "neutral" ? "neutral" : budget.tone), tabular: true }),
        budget.overBy > 0 ? badge(ui, `超额 ${formatInt(budget.overBy)}`, "danger") : null,
      ].filter((node): node is UiNode => node !== null),
    ),
  )
  nodes.push(
    ui.progressBar({
      w: "full",
      value: budget.barValue,
      max: budget.barMax,
      tone: budget.tone,
      height: 8,
      label: `Token 预算 ${formatInt(budget.tokensObserved)} / ${formatInt(budget.tokenBudget)}`,
    }),
  )
  if (budget.overBy > 0) {
    nodes.push(
      emptyLine(
        ui,
        `进度条在 100% 处填满，真实用量为 ${formatInt(budget.tokensObserved)} / ${formatInt(budget.tokenBudget)}（${budget.percentLabel}），超额 ${formatInt(budget.overBy)}。`,
      ),
    )
  }
  if (budget.warning) {
    nodes.push(
      callout(ui, budget.warning.level === "strong" ? "danger" : "warning", [
        ui.text(budget.warning.text, {
          size: 13,
          color: budget.warning.level === "strong" ? "status-danger" : "status-warning",
          weight: "medium",
          wrap: true,
        }),
      ]),
    )
  }
  if (budget.exhaustion) {
    nodes.push(
      keyValue(ui, "耗尽触发", budget.exhaustion.label),
      keyValue(ui, "消息条数", `${formatInt(budget.messagesSpent)} / ${formatInt(budget.maxMessages)}${budget.messagesOver ? "（已超过上限）" : ""}`),
    )
  } else {
    nodes.push(keyValue(ui, "消息条数", `${formatInt(budget.messagesSpent)} / ${formatInt(budget.maxMessages)}${budget.messagesOver ? "（已超过上限）" : ""}`))
  }

  // Breakdown distribution
  nodes.push(ui.divider({ w: "full" }))
  nodes.push(sectionTitle(ui, "用量拆分（观测增长）"))
  if (!budget.breakdown.hasDetail) {
    nodes.push(ui.text("暂无拆分", { size: 13, color: "text-weak" }))
    nodes.push(emptyLine(ui, "宿主未提供 token 分量明细（usageDetail）；面板不会从总量倒推各分量。"))
  } else {
    for (const part of budget.breakdown.parts) {
      nodes.push(
        ui.col(
          { w: "full", gap: 4 },
          [
            ui.row(
              { w: "full", align: "center", justify: "between", gap: 8 },
              [
                ui.text(part.label, { size: 12, color: "text-weak" }),
                ui.text(`${formatInt(part.value)} · ${formatPercent(part.share)}`, { size: 12, color: "text-base", tabular: true }),
              ],
            ),
            ui.progressBar({
              w: "full",
              value: Math.max(0, Math.min(1, part.share)),
              max: 1,
              tone: part.key === "cacheRead" ? "accent" : part.key === "output" || part.key === "reasoning" ? "success" : "neutral",
              height: 4,
              label: `${part.label} ${formatPercent(part.share)}`,
            }),
          ],
        ),
      )
    }
    if (budget.breakdown.note) nodes.push(emptyLine(ui, budget.breakdown.note))
  }

  // Totals: processed / generated / cache read / amount shown separately.
  nodes.push(ui.divider({ w: "full" }))
  nodes.push(sectionTitle(ui, "总量与金额"))
  const totals = budget.totals
  const rows: UiNode[] = [
    keyValue(ui, "总处理量", `${formatInt(totals.processed)} tokens`),
    keyValue(
      ui,
      "生成量",
      budget.breakdown.hasDetail
        ? `${formatInt(totals.generated)}（输出 ${formatInt(totals.output)} · 推理 ${formatInt(totals.reasoning)}）`
        : "暂无拆分",
    ),
    keyValue(
      ui,
      "缓存读取量",
      budget.breakdown.hasDetail
        ? `${formatInt(totals.cacheRead)}（占拆分 ${formatPercent(budget.breakdown.cacheReadShare ?? 0)}）`
        : "暂无拆分",
    ),
  ]
  if (budget.breakdown.hasDetail) {
    rows.push(
      keyValue(ui, "未缓存输入", `${formatInt(totals.input)} tokens`),
      keyValue(ui, "缓存写入", `${formatInt(totals.cacheWrite)} tokens`),
    )
  }
  rows.push(
    keyValue(
      ui,
      "金额",
      totals.cost
        ? `${totals.cost.amount} ${totals.cost.currency}${totals.cost.source ? `（来源：${totals.cost.source}）` : ""}`
        : "未提供金额来源，不显示估算",
      totals.cost ? { color: "text-strong" } : { color: "text-weaker" },
    ),
  )
  nodes.push(ui.col({ w: "full", gap: narrow ? 6 : 4 }, rows))
  nodes.push(
    metaText(ui, "用量口径：各成员会话观测增量的高水位累计；缓存读取计入总处理量。样本不足，不预估耗尽时间。", { wrap: true }),
  )
  return nodes
}
