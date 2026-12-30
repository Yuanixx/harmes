/** Team info detail screen: goal/criteria/constraints, team metadata, delivery and read-only scope. */

import { formatClock, formatInt, type OverviewView, type ResultView } from "../model.ts"
import type { RenderContext } from "./types.ts"
import { divider, emptyLine, keyValue, metaText, navRow, sectionLabel, softBlock, toneColor } from "./shared.ts"

function connectionText(connection: string, stale: boolean): string {
  if (connection === "demo") return "未连接真实团队（离线夹具）"
  if (connection === "connected") return stale ? "已连接 · 显示的数据可能已过期" : "已连接"
  if (connection === "offline") return stale ? "连接已断开 · 显示上次数据" : "连接已断开"
  return "连接状态未知"
}

export function renderTeamInfo(ctx: RenderContext, overview: OverviewView, result: ResultView): UiNode[] {
  const { ui, view, actions, state } = ctx
  const nodes: UiNode[] = []
  const execution = result.teamExecution
  const delivery = execution.delivery
  const role = state.scopeTeams.find((team) => team.teamID === overview.teamID)?.role

  nodes.push(sectionLabel(ui, "团队目标"))
  nodes.push(ui.text(overview.objective || "（未填写团队目标）", { size: 14, weight: "medium", color: "text-strong", wrap: true, selectable: true }))

  nodes.push(sectionLabel(ui, "验收标准"))
  if (overview.acceptance.length === 0) {
    nodes.push(emptyLine(ui, "未填写验收标准。"))
  } else {
    overview.acceptance.forEach((item, index) => {
      nodes.push(ui.text(`${index + 1}. ${item}`, { size: 13, color: "text-base", wrap: true, selectable: true }))
    })
  }

  nodes.push(sectionLabel(ui, "约束条件"))
  if (overview.constraints.length === 0) {
    nodes.push(emptyLine(ui, "未填写约束条件。"))
  } else {
    overview.constraints.forEach((item, index) => {
      nodes.push(ui.text(`${index + 1}. ${item}`, { size: 13, color: "text-base", wrap: true, selectable: true }))
    })
  }

  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "团队状态"))
  nodes.push(keyValue(ui, "团队执行", execution.statusLabel, { color: toneColor(execution.statusTone) }))
  if (execution.reason) nodes.push(keyValue(ui, "终态原因", execution.reason))
  nodes.push(keyValue(ui, "结果评分", execution.reward === undefined ? "—" : `reward ${execution.rewardLabel}`))
  nodes.push(keyValue(ui, "当前视角", role === "manager" ? "管理者会话" : role === "member" ? "成员视角" : "—"))
  nodes.push(keyValue(ui, "管理器会话", overview.managerSession || "没有关联的管理器会话", { mono: !!overview.managerSession }))
  nodes.push(keyValue(ui, "管理器模型", overview.managerModel || "—"))
  nodes.push(keyValue(ui, "事件序号", formatInt(overview.eventSeq), { mono: true }))
  nodes.push(keyValue(ui, "最后更新", overview.updatedAt ? `${formatClock(overview.updatedAt)}` : "—"))

  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "交付与摘要"))
  nodes.push(keyValue(ui, "结果投递", delivery.label, { color: delivery.state === "failed" ? "status-danger" : "text-base" }))
  if (delivery.at !== undefined) nodes.push(keyValue(ui, "送达时间", formatClock(delivery.at)))
  if (delivery.error) nodes.push(keyValue(ui, "投递错误", delivery.error, { color: "status-danger" }))
  if (delivery.idempotencyKey) nodes.push(keyValue(ui, "幂等键", delivery.idempotencyKey, { mono: true }))
  nodes.push(keyValue(ui, "历史送达事件", `${delivery.historyCount} 条`))
  nodes.push(
    ui.row(
      { w: "full", align: "center", gap: 6, wrap: true },
      [
        ui.text("脱敏摘要", { size: 12, color: "text-weak", grow: 1 }),
        ui.button({ text: "复制脱敏摘要", variant: "ghost", size: "small", onPress: view.Handler(() => actions.copySummary()) }),
      ],
    ),
  )
  nodes.push(
    softBlock(ui, [
      ui.text(result.summaryText || "（暂无摘要）", { size: 12, color: "text-base", mono: true, wrap: true, selectable: true }),
    ]),
  )
  nodes.push(metaText(ui, "摘要会先对疑似凭据做脱敏；复制不会修改团队状态。", { wrap: true }))

  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "连接与权限"))
  nodes.push(keyValue(ui, "连接", connectionText(state.connection, state.stale || state.refreshError !== undefined)))
  nodes.push(metaText(ui, "查看与展开不会改变团队状态，也不会替成员标记已读。仅持续团队的管理器可确认新增任务，发布后可能唤醒成员或补充人手。", { wrap: true }))

  const issueCount = overview.attention.length
  if (issueCount > 0 || overview.diagnostics.length > 0) {
    nodes.push(divider(ui, { my: 4 }))
    nodes.push(
      navRow(ctx, {
        label: `查看注意事项，共 ${issueCount} 项`,
        onPress: () => actions.openIssues(),
        py: 5,
        children: [
          ui.text("查看注意事项", { size: 13, color: "text-base", grow: 1 }),
          metaText(ui, `${issueCount} 项`),
        ],
      }),
    )
  }
  return nodes
}
