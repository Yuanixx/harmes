/**
 * Run analysis screen: team cost breakdown, per-member usage, execution phases, key timing /
 * consumption metrics, repeated operations and collaboration event coverage.
 *
 * Every number comes from the existing snapshot + events. Anything the data cannot provide is
 * labelled "不可获得" (never estimated into a fake number) and, where useful, paired with a
 * collection suggestion. The layout stays flat (no card fills or borders) and readable at 360px.
 */

import {
  formatClock,
  formatDuration,
  formatInt,
  formatPercent,
  type RunAnalysisPhase,
  type RunAnalysisStatus,
  type RunAnalysisView,
} from "../model.ts"
import type { RenderContext } from "./types.ts"
import { badge, divider, emptyLine, memberUsageLabel, metaText, sectionLabel, teamTotalLabel, truncate } from "./shared.ts"

function statusBadge(ui: UiLibrary, status: RunAnalysisStatus): UiNode | null {
  if (status === "unavailable") return badge(ui, "不可获得", "warning")
  if (status === "estimated") return badge(ui, "估算", "info")
  if (status === "not_applicable") return badge(ui, "不适用", "neutral")
  return null
}

function valueRow(
  ui: UiLibrary,
  label: string,
  value: string,
  options: { status?: RunAnalysisStatus; color?: string; labelW?: number } = {},
): UiNode {
  const status = options.status ?? "measured"
  const valueNode = ui.text(value, {
    size: 13,
    color: status === "unavailable" ? "status-warning" : options.color ?? "text-base",
    grow: 1,
    wrap: true,
  })
  return ui.row(
    { w: "full", align: "start", gap: 6, py: 2 },
    [
      ui.text(label, { size: 12, color: "text-weak", minW: options.labelW ?? 76, wrap: true }),
      valueNode,
      value === "不可获得" ? null : statusBadge(ui, status),
    ].filter((node): node is UiNode => node !== null),
  )
}

function phaseRow(ctx: RenderContext, phase: RunAnalysisPhase, totalLabel: string): UiNode {
  const { ui } = ctx
  const timing =
    phase.startAt !== null && phase.endAt !== null
      ? `开始 ${formatClock(phase.startAt)} → 结束 ${formatClock(phase.endAt)} · 用时 ${formatDuration(phase.durationMs ?? 0)} · ${formatInt(phase.eventCount)} 条事件`
      : "阶段未观测"
  const tokensText =
    phase.tokens !== null
      ? `消耗 ${formatInt(phase.tokens)} tokens${phase.share !== null ? ` · 占${totalLabel} ${formatPercent(phase.share)}` : ""}`
      : "阶段消耗不可获得"
  return ui.col(
    { w: "full", gap: 2, py: 4 },
    [
      ui.row(
        { w: "full", align: "center", gap: 6, wrap: true },
        [
          ui.text(phase.label, { size: 13, weight: "medium", color: "text-strong", grow: 1, wrap: true }),
          statusBadge(ui, phase.status),
        ].filter((node): node is UiNode => node !== null),
      ),
      metaText(ui, timing, { wrap: true }),
      ui.text(tokensText, {
        size: 12,
        color: phase.tokens === null ? "status-warning" : "text-base",
        tabular: true,
        wrap: true,
      }),
      phase.note ? emptyLine(ui, phase.note) : null,
    ].filter((node): node is UiNode => node !== null),
  )
}

function taskVerificationRows(ui: UiLibrary, analysis: RunAnalysisView): UiNode[] {
  const records = analysis.taskVerifications
  if (!records.length) return []

  const limit = 5
  const names = new Map(analysis.members.map(({ id, name }) => [id, name]))
  const member = (id: string | null) => id ? names.get(id) || id : "未知"
  const states = { unverified: "未见验证", reopened: "已重开", cancelled: "已取消", merged: "已合并", incomplete: "记录不全" }
  const nodes = [
    divider(ui, { my: 4 }),
    sectionLabel(ui, "按任务查看互验等待"),
    metaText(ui, "提交者 → 验证者 · 同一任务从提交到验证的用时。等待可能重叠，不累加，也不按任务分摊用量。", { wrap: true }),
  ]
  for (const record of records.slice(-limit)) {
    const { taskID, title, completedBy, verifiedBy, status, durationMs } = record
    const task = taskID ?? "缺少任务编号"
    let detail: string
    if (status === "verified") {
      const timing = durationMs === null ? "用时不可获得" : durationMs < 1000 ? `${durationMs}ms` : `${durationMs / 1000}s`
      detail = `${member(completedBy)} → ${member(verifiedBy)} · ${timing}`
    } else {
      detail = [completedBy && `${member(completedBy)} 提交`, verifiedBy && `${member(verifiedBy)} 验证`, states[status]]
        .filter(Boolean).join(" · ")
    }
    nodes.push(ui.col({ w: "full", gap: 2, py: 3 }, [
      ui.text(title ? `${task} · ${truncate(title, 24)}` : task, { size: 13, weight: "medium", color: "text-strong", wrap: true }),
      ui.text(detail, { size: 13, tabular: true, color: "text-base", wrap: true }),
    ]))
  }
  if (records.length > limit) {
    nodes.push(metaText(ui, `共 ${formatInt(records.length)} 条，仅显示最近 ${limit} 条。可在「全部活动」按任务查看历史。`, { wrap: true }))
  }
  return nodes
}

export function renderAnalysis(ctx: RenderContext, analysis: RunAnalysisView): UiNode[] {
  const { ui } = ctx
  const nodes: UiNode[] = []
  const totals = analysis.totals
  const coverage = analysis.coverage

  // ---- coverage + unavailable headline
  nodes.push(
    ui.row(
      { w: "full", align: "center", gap: 6, wrap: true },
      [
        metaText(
          ui,
          `事件 ${formatInt(coverage.eventCount)} 条 · 用量采样 ${formatInt(coverage.usageSampleEvents)} 次 · ${analysis.terminal ? "已结束" : "运行中"}`,
          { wrap: true, grow: 1 },
        ),
        coverage.partialHistory ? badge(ui, "事件可能不完整", "warning") : null,
      ].filter((node): node is UiNode => node !== null),
    ),
  )
  nodes.push(metaText(ui, coverage.note, { wrap: true, color: coverage.partialHistory ? "status-warning" : "text-weaker" }))
  if (analysis.unavailable.length > 0) {
    nodes.push(
      ui.text(`有 ${analysis.unavailable.length} 项数据不可获得，原因见各项说明。`, {
        size: 12,
        color: "status-warning",
        wrap: true,
      }),
    )
  }

  // ---- totals
  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "总量"))
  const cap = totals.memberTokenBudget
  const budgetText =
    totals.tokenBudget > 0
      ? `${formatInt(totals.memberTokensUsed ?? totals.tokensObserved)} / ${formatInt(totals.tokenBudget)} tokens${totals.budgetRatio !== null ? ` · ${formatPercent(totals.budgetRatio)}` : ""}`
      : `${formatInt(totals.tokensObserved)} tokens`
  const hasLateUsage = totals.lateTokens != null || totals.lifetimeTokens != null
  const totalLabel = hasLateUsage ? "结算消耗" : "总消耗"
  if (cap !== undefined) {
    nodes.push(valueRow(ui, "单人最高新用量 / 每人上限", budgetText, { color: "text-strong" }))
    nodes.push(metaText(ui, "每人新用量不计缓存读取。分项、占比和阶段消耗均按全队总量统计。", { wrap: true }))
    nodes.push(metaText(ui, teamTotalLabel(totals.tokensObserved), { wrap: true }))
  } else {
    nodes.push(valueRow(ui, totalLabel, budgetText, { color: "text-strong" }))
  }
  if (hasLateUsage) {
    nodes.push(valueRow(ui, "迟到消耗", totals.lateTokens == null ? "不可获得" : `${formatInt(totals.lateTokens)} tokens`))
    nodes.push(valueRow(ui, "累计消耗", totals.lifetimeTokens == null ? "不可获得" : `${formatInt(totals.lifetimeTokens)} tokens`))
    nodes.push(metaText(ui, "累计消耗包含结算后记录的迟到用量。分项、成员和阶段统计按结算口径展示。", { wrap: true }))
  }
  nodes.push(
    valueRow(
      ui,
      "缓存读取",
      totals.hasBreakdown && totals.cacheRead !== null
        ? `${formatInt(totals.cacheRead)}（占分项 ${formatPercent(totals.cacheReadShare ?? 0)}）`
        : "不可获得",
      { status: totals.hasBreakdown ? "measured" : "unavailable" },
    ),
  )
  nodes.push(
    valueRow(
      ui,
      "模型输出",
      totals.hasBreakdown && totals.generated !== null && totals.output !== null && totals.reasoning !== null
        ? `${formatInt(totals.generated)}（输出 ${formatInt(totals.output)} · 推理 ${formatInt(totals.reasoning)}）`
        : "不可获得",
      { status: totals.hasBreakdown ? "measured" : "unavailable" },
    ),
  )
  if (totals.hasBreakdown) {
    for (const part of totals.parts) {
      nodes.push(
        ui.row(
          { w: "full", align: "center", justify: "between", gap: 8, py: 2 },
          [
            ui.text(part.label, { size: 12, color: "text-weak" }),
            ui.text(`${formatInt(part.value)} · ${formatPercent(part.share)}`, { size: 12, color: "text-base", tabular: true, noWrap: true }),
          ],
        ),
      )
    }
  }
  nodes.push(metaText(ui, totals.note, { wrap: true }))

  // ---- per-member summary
  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "按成员汇总"))
  if (analysis.members.length === 0) {
    nodes.push(emptyLine(ui, "团队没有成员数据。"))
  } else {
    for (const member of analysis.members) {
      nodes.push(
        ui.col(
          { w: "full", gap: 2, py: 4 },
          [
            ui.row(
              { w: "full", align: "center", gap: 6, wrap: true },
              [
                ui.text(member.name, { size: 13, weight: "medium", color: "text-strong", grow: 1, wrap: true }),
                member.tokensObserved !== null
                  ? ui.text(
                      `${cap !== undefined ? "含缓存读取 " : ""}${formatInt(member.tokensObserved)}${member.share !== null ? ` · ${formatPercent(member.share)}` : ""}`,
                      { size: 12, color: "text-base", tabular: true, noWrap: true },
                    )
                  : null,
                statusBadge(ui, member.status),
              ].filter((node): node is UiNode => node !== null),
            ),
            cap !== undefined ? metaText(ui, memberUsageLabel(member.newTokens, cap), { wrap: true }) : null,
            member.breakdown
              ? ui.col(
                  { w: "full", gap: 1 },
                  [
                    metaText(ui, `输入 ${formatInt(member.breakdown.input)} · 输出 ${formatInt(member.breakdown.output)} · 推理 ${formatInt(member.breakdown.reasoning)}`, { wrap: true }),
                    metaText(ui, `缓存读取 ${formatInt(member.breakdown.cacheRead)} · 缓存写入 ${formatInt(member.breakdown.cacheWrite)}`, { wrap: true }),
                  ],
                )
              : emptyLine(ui, "五项分项不可获得。"),
            member.note ? emptyLine(ui, member.note) : null,
          ].filter((node): node is UiNode => node !== null),
        ),
      )
    }
  }
  nodes.push(metaText(ui, "成员用量优先取快照；快照缺失时用事件中的用量采样累计估算，并标注「估算」。成员模型不可获得：快照未记录各成员使用的模型。", { wrap: true }))

  // ---- phases
  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "执行阶段"))
  nodes.push(
    metaText(ui, "边界取真实事件时间点；阶段消耗按用量采样事件所属阶段归属，采样是批量的，因此为估算。", { wrap: true }),
  )
  for (const phase of analysis.phases) nodes.push(phaseRow(ctx, phase, totalLabel))

  // ---- key metrics
  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "关键耗时与耗量"))
  for (const metric of [analysis.metrics.firstCodeModification, analysis.metrics.completionToVerification]) {
    nodes.push(
      ui.col(
        { w: "full", gap: 2, py: 4 },
        [
          ui.row(
            { w: "full", align: "center", gap: 6, wrap: true },
            [
              ui.text(metric.label, { size: 13, weight: "medium", color: "text-strong", grow: 1, wrap: true }),
              metric.value === "不可获得" ? null : statusBadge(ui, metric.status),
            ].filter((node): node is UiNode => node !== null),
          ),
          ui.text(metric.value, {
            size: 13,
            color: metric.status === "unavailable" ? "status-warning" : "text-base",
            tabular: true,
            wrap: true,
          }),
          emptyLine(ui, metric.note),
        ],
      ),
    )
  }

  nodes.push(...taskVerificationRows(ui, analysis))

  // ---- before budget exhaustion
  const exhaustion = analysis.beforeExhaustion
  nodes.push(divider(ui, { my: 4 }))
  nodes.push(
    sectionLabel(
      ui,
      "预算耗尽前最后几步",
      statusBadge(ui, exhaustion.status),
    ),
  )
  if (exhaustion.steps.length === 0) {
    nodes.push(emptyLine(ui, exhaustion.note))
  } else {
    if (exhaustion.at !== null) {
      nodes.push(metaText(ui, `预算耗尽于 ${formatClock(exhaustion.at)}；以下为耗尽前最后的 ${exhaustion.steps.length} 个步骤。`, { wrap: true }))
    }
    for (const step of exhaustion.steps) {
      nodes.push(
        ui.col(
          { w: "full", gap: 1, py: 3 },
          [
            ui.row(
              { w: "full", align: "center", justify: "between", gap: 8 },
              [
                metaText(ui, `#${step.seq} · ${formatClock(step.at)}`, { noWrap: true }),
                ui.text(step.tokens !== null ? `+${formatInt(step.tokens)} tokens` : "消耗不可获得", {
                  size: 12,
                  color: step.tokens === null ? "status-warning" : "text-weak",
                  tabular: true,
                  noWrap: true,
                }),
              ],
            ),
            ui.text(step.text, { size: 13, color: "text-base", wrap: true }),
          ],
        ),
      )
    }
    nodes.push(
      ui.text(
        exhaustion.tokens !== null
          ? `这 ${exhaustion.steps.length} 步共消耗 ${formatInt(exhaustion.tokens)} tokens（按采样归属，估算）。`
          : "这些步骤的总消耗不可获得（无用量采样）。",
        { size: 12, color: exhaustion.tokens === null ? "status-warning" : "text-base", tabular: true, wrap: true },
      ),
    )
    if (exhaustion.note) nodes.push(emptyLine(ui, exhaustion.note))
  }

  // ---- repeated operations
  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "重复操作记录"))
  for (const item of analysis.operations) {
    const extra: string[] = []
    if (item.count !== null) extra.push(`次数 ${formatInt(item.count)}`)
    if (item.tokens !== null) extra.push(`涉及 ${formatInt(item.tokens)} tokens`)
    nodes.push(
      ui.col(
        { w: "full", gap: 2, py: 4 },
        [
          ui.row(
            { w: "full", align: "center", gap: 6, wrap: true },
            [
              ui.text(item.label, { size: 13, weight: "medium", color: "text-strong", grow: 1, wrap: true }),
              statusBadge(ui, item.status),
            ].filter((node): node is UiNode => node !== null),
          ),
          extra.length > 0 ? ui.text(extra.join(" · "), { size: 12, color: "text-base", tabular: true, wrap: true }) : null,
          ui.text(item.detail, {
            size: 13,
            color: item.status === "unavailable" ? "status-warning" : "text-base",
            wrap: true,
          }),
          item.suggestion ? metaText(ui, `采集建议：${item.suggestion}`, { wrap: true }) : null,
        ].filter((node): node is UiNode => node !== null),
      ),
    )
  }

  // ---- collaboration events in sampled usage windows
  const {
    status, sampledTokens, withActivityTokens, withoutActivityTokens, withoutActivityWindows, activityShare, ledgerGap, basis,
  } = analysis.efficiency
  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "协作事件覆盖", statusBadge(ui, status)))
  if (activityShare !== null && withActivityTokens !== null && withoutActivityTokens !== null && withoutActivityWindows !== null) {
    nodes.push(valueRow(ui, "采样合计", `${formatInt(sampledTokens)} tokens`))
    nodes.push(valueRow(ui, "有协作事件", `${formatInt(withActivityTokens)} tokens（占采样 ${formatPercent(activityShare)}）`))
    nodes.push(valueRow(ui, "未见协作事件", `${formatInt(withoutActivityTokens)} tokens（${formatInt(withoutActivityWindows)} 个窗口）`))
  }
  if (ledgerGap !== 0) {
    nodes.push(
      valueRow(ui, ledgerGap > 0 ? "账本未覆盖" : "采样超出账本", `${formatInt(Math.abs(ledgerGap))} tokens`, {
        color: "status-warning",
      }),
    )
  }
  nodes.push(emptyLine(ui, basis))

  // ---- basis + unavailable list
  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "口径与不可获得清单"))
  if (analysis.unavailable.length > 0) {
    nodes.push(ui.text(`不可获得 ${analysis.unavailable.length} 项`, { size: 12, weight: "medium", color: "status-warning" }))
    nodes.push(emptyLine(ui, analysis.unavailable.map((item) => item.label).join("；")))
  }
  for (const note of analysis.notes) {
    nodes.push(emptyLine(ui, `· ${note}`))
  }
  nodes.push(metaText(ui, "本页只读：不调用模型、不修改团队状态，也不会替成员标记已读。", { wrap: true }))
  return nodes
}
