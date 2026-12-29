/**
 * Results: two independent verdicts, never merged into one.
 *   Row 1 — team execution: server terminal status, reason, reward, verified tasks, delivery.
 *   Row 2 — deliverable acceptance: only real external acceptance records; absent means
 *           "尚无独立验收记录", never inferred from completed/reward/member messages.
 */

import { formatInt, type PanelSnapshot, type ResultView } from "../model.ts"
import type { RenderContext } from "./types.ts"
import { badge, bodyText, callout, card, clock, emptyLine, keyValue, metaText, sectionTitle } from "./shared.ts"
import { renderBudgetDetails } from "./budget.ts"

export function renderResults(ctx: RenderContext, result: ResultView, snapshot: PanelSnapshot): UiNode[] {
  const { ui, view, actions } = ctx
  const narrow = ctx.width < 480
  const nodes: UiNode[] = []
  const execution = result.teamExecution
  const deliverables = result.deliverables

  // Row 1: team execution
  const deliveryTone =
    execution.delivery.state === "delivered"
      ? "success"
      : execution.delivery.state === "failed"
        ? "danger"
        : execution.delivery.state === "pending"
          ? "warning"
          : "neutral"
  const executionChildren: UiNode[] = [
    sectionTitle(ui, "团队执行（服务端状态）", badge(ui, execution.statusLabel, execution.statusTone)),
    keyValue(ui, "状态", `${execution.statusLabel}${execution.reason ? ` · 原因：${execution.reason}` : ""}`, { wrap: true }),
    keyValue(ui, "reward", execution.rewardLabel, { mono: true }),
    keyValue(ui, "已验证任务", `${execution.verifiedTasks} / ${execution.totalTasks}`, { wrap: true }),
    metaText(ui, "已验证任务只表示任务计数，不换算为「目标已完成百分之几」；未验证任务不计入已完成。", { wrap: true }),
    ui.col({ w: "full", gap: 4 }, [
      metaText(ui, `未完成项（${execution.unfinished.length}）`),
      ...(execution.unfinished.length === 0
        ? [emptyLine(ui, "无（全部任务已验证）")]
        : execution.unfinished.map((task) =>
            ui.frame(
              {
                w: "full",
                direction: "row",
                align: "center",
                gap: 6,
                wrap: true,
                pad: 6,
                radius: 6,
                fill: "surface-2",
                hover: "surface-hover",
                focusable: true,
                role: "button",
                label: `打开任务 ${task.id}`,
                onPress: view.Handler(() => {
                  actions.selectTask(task.id)
                  actions.setTab("tasks")
                }),
              },
              [
                ui.text(task.id, { size: 12, mono: true, color: "text-weaker" }),
                ui.text(narrow ? `${task.title.slice(0, 44)}${task.title.length > 44 ? "…" : ""}` : task.title, {
                  size: 12,
                  color: "text-base",
                  wrap: true,
                  grow: 1,
                  maxLines: 2,
                }),
                badge(ui, task.statusLabel, task.status === "done" ? "warning" : task.status === "claimed" ? "accent" : "neutral"),
              ],
            ),
          )),
    ]),
    ui.divider({ w: "full" }),
    ui.col({ w: "full", gap: 4 }, [
      ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
        metaText(ui, "结果投递"),
        badge(ui, execution.delivery.label, deliveryTone),
      ]),
      execution.delivery.at !== undefined ? metaText(ui, `送达时间：${clock(execution.delivery.at)}`) : null,
      execution.delivery.error ? ui.text(`投递错误：${execution.delivery.error}`, { size: 12, color: "status-danger", wrap: true }) : null,
      execution.delivery.idempotencyKey
        ? metaText(ui, `宿主幂等键：${execution.delivery.idempotencyKey}`, { mono: true, wrap: true })
        : null,
      execution.delivery.historyCount > 0
        ? metaText(
            ui,
            `历史中 team.result_delivered 事件 ${execution.delivery.historyCount} 条（重复/重放均保留，用于排查；用户提示每个团队终态只弹一次）。`,
            { wrap: true },
          )
        : null,
    ].filter((node): node is UiNode => node !== null)),
  ]
  nodes.push(card(ui, { pad: 12, gap: 6 }, executionChildren))

  // Row 2: deliverable acceptance (independent)
  const deliverableTone =
    deliverables.status === "passed"
      ? "success"
      : deliverables.status === "failed"
        ? "danger"
        : deliverables.status === "mixed" || deliverables.status === "insufficient"
          ? "warning"
          : "neutral"
  const deliverableChildren: UiNode[] = [
    sectionTitle(ui, "交付物验收（独立验收）", badge(ui, deliverables.label, deliverableTone)),
    ...(deliverables.total === 0
      ? [
          ui.text("尚无独立验收记录", { size: 15, weight: "semibold", color: "text-strong" }),
          bodyText(ui, deliverables.note, { wrap: true }),
        ]
      : [
          ...deliverables.records.map((record) =>
            ui.col(
              {
                w: "full",
                gap: 4,
                pad: 8,
                radius: 6,
                fill: "surface-2",
              },
              [
                ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
                  badge(ui, record.statusLabel, record.statusTone),
                  ui.text(record.source, { size: 12, color: "text-base", weight: "medium" }),
                  metaText(ui, clock(record.at)),
                  record.taskID ? metaText(ui, `任务 ${record.taskID}`, { mono: true }) : null,
                ].filter((node): node is UiNode => node !== null)),
                bodyText(ui, record.summary, { wrap: true, selectable: true }),
                record.evidence
                  ? ui.text(record.evidence, { size: 12, color: "text-weak", mono: true, wrap: true, selectable: true })
                  : metaText(ui, "该验收记录未附证据路径"),
              ],
            ),
          ),
          metaText(ui, deliverables.note, { wrap: true }),
        ]),
  ]
  nodes.push(card(ui, { pad: 12, gap: 6 }, deliverableChildren))

  if (result.conclusionsDiffer) {
    nodes.push(
      callout(ui, "warning", [
        ui.text("两行结论不同，分别成立", { size: 13, weight: "semibold", color: "status-warning" }),
        bodyText(
          ui,
          `团队执行：${execution.statusLabel}${execution.reason ? `（${execution.reason}）` : ""} · reward ${execution.rewardLabel} · 已验证任务 ${execution.verifiedTasks}/${execution.totalTasks}。独立交付验收：${deliverables.label}。面板不会用一行覆盖另一行，也不会把「已验证任务 x/y」换算成「目标已完成百分之几」。`,
          { wrap: true },
        ),
      ]),
    )
  }

  // Copyable redacted summary
  nodes.push(
    card(ui, { pad: 12, gap: 6 }, [
      sectionTitle(
        ui,
        "脱敏摘要",
        ui.button({ text: "复制脱敏摘要", icon: "copy", variant: "outline", size: "small", onPress: view.Handler(() => actions.copySummary()) }),
      ),
      metaText(ui, "摘要由面板生成并脱敏：不含 API Key、鉴权头、系统提示词或隐藏推理。"),
      ui.frame({ w: "full", fill: "surface-2", radius: 6, pad: 8 }, [
        ui.text(result.summaryText, { size: 12, color: "text-base", wrap: true, selectable: true, mono: false }),
      ]),
    ]),
  )

  // Resource consumption
  const resource = result.resource
  const budget = ctx.state.view?.overview.budget
  nodes.push(
    card(ui, { pad: 12, gap: 8 }, [
      sectionTitle(ui, "资源消耗", metaText(ui, `事件 ${formatInt(resource.events)} 条`)),
      ...(budget
        ? renderBudgetDetails(ctx, budget)
        : [
            keyValue(ui, "tokens", `${formatInt(resource.tokensObserved)} / ${formatInt(resource.tokenBudget)}`),
            keyValue(ui, "用量拆分", "暂无拆分"),
          ]),
      ui.divider({ w: "full" }),
      ui.col({ w: "full", gap: 4 }, [
        keyValue(ui, "消息", `${formatInt(resource.messagesSpent)} / ${formatInt(resource.maxMessages)}（快照内最近消息 ${resource.messages} 条）`),
        keyValue(ui, "已读回执", `${resource.readReceipts} 次（来自消息 readBy 记录）`),
        keyValue(ui, "协作锁", `${resource.fileLocks} 把`),
        keyValue(ui, "疑似重叠", `${resource.overlaps} 对（启发式提醒，未自动处理）`),
      ]),
    ]),
  )

  return nodes
}
