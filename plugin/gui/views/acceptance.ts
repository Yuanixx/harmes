/** Acceptance screen: independent delivery verdict and every external acceptance record. */

import { formatClock, type ResultView } from "../model.ts"
import type { RenderContext } from "./types.ts"
import { badge, divider, emptyLine, keyValue, metaText, navRow, sectionLabel, toneColor } from "./shared.ts"

export function renderAcceptance(ctx: RenderContext, result: ResultView): UiNode[] {
  const { ui } = ctx
  const deliverables = result.deliverables
  const nodes: UiNode[] = []
  const tone =
    deliverables.status === "passed"
      ? "success"
      : deliverables.status === "failed"
        ? "danger"
        : deliverables.status === "mixed" || deliverables.status === "insufficient"
          ? "warning"
          : "neutral"

  nodes.push(
    ui.row(
      { w: "full", align: "center", gap: 8, wrap: true },
      [
        ui.text("交付验收", { size: 15, weight: "semibold", color: "text-strong", grow: 1 }),
        badge(ui, deliverables.status === "none" ? "尚无记录" : deliverables.status === "passed" ? "通过" : deliverables.status === "failed" ? "未通过" : deliverables.status === "mixed" ? "部分通过" : "证据不足", tone),
      ],
    ),
  )

  if (result.conclusion) {
    nodes.push(
      ui.text(result.conclusion, {
        size: 13,
        color: result.conclusionsDiffer ? "status-warning" : "text-base",
        wrap: true,
      }),
    )
  } else if (result.conclusionsDiffer) {
    nodes.push(
      ui.text(`两行结论不同，分别成立：团队执行为「${result.teamExecution.statusLabel}」，交付验收为「${deliverables.status === "passed" ? "通过" : deliverables.status === "failed" ? "未通过" : deliverables.label}」。`, {
        size: 12,
        color: "status-warning",
        wrap: true,
      }),
    )
  } else if (deliverables.status === "none") {
    nodes.push(ui.text("尚无独立验收记录。", { size: 13, color: "text-weak", wrap: true }))
  } else {
    nodes.push(ui.text(deliverables.label, { size: 13, color: toneColor(tone), wrap: true }))
  }

  nodes.push(divider(ui, { my: 4 }))
  nodes.push(keyValue(ui, "记录数量", `${deliverables.total} 条`))
  if (deliverables.total > 0) {
    nodes.push(keyValue(ui, "通过", String(deliverables.passed), { color: "status-success" }))
    nodes.push(keyValue(ui, "未通过", String(deliverables.failed), { color: deliverables.failed > 0 ? "status-danger" : "text-weak" }))
    nodes.push(keyValue(ui, "证据不足", String(deliverables.insufficient), { color: deliverables.insufficient > 0 ? "status-warning" : "text-weak" }))
    const sources = [...new Set(deliverables.records.map((record) => record.source).filter(Boolean))]
    nodes.push(keyValue(ui, "来源", sources.length > 0 ? sources.join("、") : "—"))
  }

  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "验收记录"))
  if (deliverables.records.length === 0) {
    nodes.push(emptyLine(ui, "暂无验收记录。"))
  } else {
    deliverables.records.forEach((record, index) => {
      if (index > 0) nodes.push(divider(ui))
      nodes.push(
        ui.col(
          { w: "full", gap: 3, py: 6 },
          [
            ui.row(
              { w: "full", align: "center", gap: 6, wrap: true },
              [
                ui.text(record.statusLabel, { size: 12, weight: "medium", color: toneColor(record.statusTone) }),
                ui.text(`· ${record.source || "未记录来源"}`, { size: 12, color: "text-weak" }),
                ui.text(`· ${formatClock(record.at)}`, { size: 12, color: "text-weaker", tabular: true }),
                record.taskID
                  ? ui.text(`· 任务 ${record.taskID}`, { size: 12, color: "text-weaker", mono: true })
                  : null,
              ].filter((node): node is UiNode => node !== null),
            ),
            ui.text(record.summary || "（无验收摘要）", { size: 13, color: "text-base", wrap: true, selectable: true }),
            ui.text(record.evidence ? `证据：${record.evidence}` : "未附证据路径", {
              size: 12,
              color: record.evidence ? "text-weak" : "text-weaker",
              mono: !!record.evidence,
              wrap: true,
              selectable: true,
            }),
          ],
        ),
      )
      const task = record.taskID && ctx.state.snapshot?.tasks.find((item) => item.id === record.taskID)
      if (task) {
        const label = `查看任务：${task.title || task.id}`
        nodes.push(
          navRow(ctx, {
            label,
            onPress: () => ctx.actions.openTask(task.id),
            children: [ui.text(label, { size: 12, color: "text-base", grow: 1, wrap: true })],
          }),
        )
      }
    })
  }
  nodes.push(metaText(ui, deliverables.note, { wrap: true }))
  return nodes
}
