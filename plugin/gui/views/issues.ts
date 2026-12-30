/** Issues screen: every attention item with full explanation, plus separate diagnostic findings. */

import type { OverviewView } from "../model.ts"
import type { RenderContext } from "./types.ts"
import { divider, emptyLine, metaText, navRow, sectionLabel, severityLabel, toneColor } from "./shared.ts"

export function renderIssues(ctx: RenderContext, overview: OverviewView): UiNode[] {
  const { ui, view, actions } = ctx
  const nodes: UiNode[] = []
  const offlineCount = overview.members.filter((member) => member.offline).length

  // Diagnostic attention items are rendered once in the full diagnostics section below.
  const attention = overview.attention.filter((item) => !item.id.startsWith("diagnostic:"))
  if (attention.length === 0 && overview.diagnostics.length === 0) {
    nodes.push(emptyLine(ui, "当前没有需要注意的事项。"))
    return nodes
  }

  if (attention.length > 0) {
    nodes.push(sectionLabel(ui, "需要注意"))
    attention.forEach((item, index) => {
      if (index > 0) nodes.push(divider(ui))
      const body = ui.col(
        { grow: 1, gap: 3 },
        [
          ui.row(
            { w: "full", align: "center", gap: 6, wrap: true },
            [
              ui.text(item.title, { size: 13, weight: "semibold", color: toneColor(item.tone), wrap: true }),
              metaText(ui, `· ${severityLabel(item.severity)}`),
            ],
          ),
          ui.text(item.detail, { size: 12, color: "text-base", wrap: true, selectable: true }),
        ],
      )
      if (item.target) {
        nodes.push(
          navRow(ctx, {
            label: `${item.title}：${item.detail}`,
            onPress: () => actions.goToAttention(item.target!),
            align: "start",
            py: 6,
            children: [
              ui.icon(item.tone === "danger" ? "warning" : "info", { size: 14, color: toneColor(item.tone) }),
              body,
            ],
          }),
        )
      } else {
        nodes.push(
          ui.row(
            { w: "full", align: "start", gap: 8, py: 6 },
            [ui.icon(item.tone === "danger" ? "warning" : "info", { size: 14, color: toneColor(item.tone) }), body],
          ),
        )
      }
    })
  }

  if (overview.diagnostics.length > 0) {
    nodes.push(divider(ui, { my: 4 }))
    nodes.push(sectionLabel(ui, "诊断详情"))
    overview.diagnostics.forEach((diagnostic, index) => {
      if (index > 0) nodes.push(divider(ui))
      nodes.push(
        ui.col(
          { w: "full", gap: 4, py: 6 },
          [
            ui.row(
              { w: "full", align: "center", gap: 6, wrap: true },
              [
                ui.icon(diagnostic.severity === "high" ? "warning" : "info", { size: 14, color: "status-warning" }),
                ui.text(`服务端：${overview.statusLabel}；诊断：${diagnostic.title}`, {
                  size: 13,
                  weight: "medium",
                  color: "text-strong",
                  wrap: true,
                }),
              ],
            ),
            ui.text(diagnostic.detail, { size: 12, color: "text-base", wrap: true, selectable: true }),
            ui.text(`服务端团队状态保持为「${overview.statusLabel}」；诊断不修改团队状态，也不自动重试。`, {
              size: 12,
              color: "text-weak",
              wrap: true,
            }),
            diagnostic.recovery
              ? ui.text(`恢复建议：${diagnostic.recovery}`, { size: 12, color: "text-weak", wrap: true, selectable: true })
              : null,
            diagnostic.evidenceSeqs.length > 0
              ? metaText(ui, `证据事件：#${diagnostic.evidenceSeqs.join("、#")}`, { mono: true, wrap: true })
              : null,
            diagnostic.memberIDs.length > 0
              ? metaText(ui, `涉及成员：${diagnostic.memberIDs.map((id) => overview.members.find((m) => m.id === id)?.name ?? id).join("、")}`, { wrap: true })
              : null,
            ui.row(
              { w: "full", align: "center", gap: 4, wrap: true },
              [
                ui.button({ text: "查看相关动态", variant: "ghost", size: "small", onPress: view.Handler(() => actions.openActivity()) }),
              ],
            ),
          ].filter((node): node is UiNode => node !== null),
        ),
      )
    })
  }

  if (offlineCount > 0) {
    nodes.push(metaText(ui, `当前离线成员 ${offlineCount} 名；离线成员的任务保持原状态。`, { wrap: true }))
  }
  return nodes
}
