/**
 * Overview: members, diagnostics (kept separate from the real team status), heuristic overlaps,
 * goal details and recent important activity. Missing data is labelled as missing.
 */

import {
  TERMINAL_NOTICE_NOTE,
  formatClock,
  formatInt,
  formatPercent,
  type MemberView,
  type OverviewView,
  type PanelSnapshot,
} from "../model.ts"
import type { RenderContext } from "./types.ts"
import { badge, bodyText, callout, card, clock, emptyLine, keyValue, metaText, sectionTitle, toneColor, truncate } from "./shared.ts"

function renderMemberRow(ctx: RenderContext, member: MemberView, narrow: boolean): UiNode {
  const { ui, view, actions } = ctx
  const usageLine =
    member.tokensObserved > 0
      ? [
          `tokens ${formatInt(member.tokensObserved)}`,
          member.usageShare !== null ? `占团队 ${formatPercent(member.usageShare)}` : "",
          member.breakdown
            ? `输入 ${formatInt(member.breakdown.input)} · 输出 ${formatInt(member.breakdown.output)} · 推理 ${formatInt(member.breakdown.reasoning)} · 缓存读取 ${formatInt(member.breakdown.cacheRead)}`
            : "暂无拆分",
        ]
          .filter(Boolean)
          .join(" · ")
      : "tokens 暂无记录"
  const lines: UiNode[] = [
    ui.row(
      { w: "full", align: "center", gap: 6, wrap: true },
      [
        ui.text(member.name, { size: 13, weight: "semibold", color: "text-strong" }),
        ui.text(member.id, { size: 12, color: "text-weaker", mono: true }),
        ui.text(member.role, { size: 12, color: "text-weak" }),
        badge(ui, member.statusLabel, member.statusTone),
        member.unread > 0 ? badge(ui, `未读 ${member.unread}`, "info") : null,
      ].filter((node): node is UiNode => node !== null),
    ),
  ]
  if (member.currentTask) {
    lines.push(
      ui.text(
        `当前任务 ${member.currentTask}${member.currentTaskTitle ? ` · ${member.currentTaskTitle}` : ""}`,
        {
          size: 12,
          color: "text-base",
          wrap: true,
          maxLines: narrow ? 3 : 2,
          selectable: true,
        },
      ),
    )
  }
  if (member.locks.length > 0) {
    lines.push(
      ui.text(`协作锁：${member.locks.join("、")}（协作提示，不假定拦截写入）`, {
        size: 12,
        color: "text-weak",
        wrap: true,
        maxLines: 3,
      }),
    )
  }
  lines.push(ui.text(usageLine, { size: 12, color: "text-weaker", wrap: true, tabular: true }))
  if (member.currentTask) {
    lines.push(
      ui.button({
        text: `打开任务 ${member.currentTask}`,
        variant: "ghost",
        size: "small",
        onPress: view.Handler(() => {
          actions.selectTask(member.currentTask ?? null)
          actions.setTab("tasks")
        }),
      }),
    )
  }
  return ui.frame(
    {
      w: "full",
      direction: "col",
      gap: 4,
      py: 8,
      border: "border-weak",
      borderSides: [1, 0, 0, 0],
    },
    lines,
  )
}

export function renderOverview(ctx: RenderContext, overview: OverviewView, snapshot: PanelSnapshot): UiNode[] {
  const { ui, view, actions } = ctx
  const narrow = ctx.width < 480
  const nodes: UiNode[] = []

  // Diagnostics first: real state stays what the server says; diagnostics are listed separately.
  if (overview.diagnostics.length > 0) {
    for (const diagnostic of overview.diagnostics) {
      const tone = diagnostic.severity === "high" ? "danger" : diagnostic.severity === "medium" ? "warning" : "info"
      nodes.push(
        callout(ui, tone, [
          ui.row({ w: "full", align: "center", gap: 8, wrap: true }, [
            ui.icon("warning", { size: 14, color: toneColor(tone) }),
            ui.text(diagnostic.title, { size: 13, weight: "semibold", color: toneColor(tone) }),
            diagnostic.evidenceSeqs.length > 0 ? metaText(ui, `证据事件 #${diagnostic.evidenceSeqs.join("、#")}`) : null,
          ].filter((node): node is UiNode => node !== null)),
          bodyText(ui, diagnostic.detail, { wrap: true }),
          ui.text(`服务端团队状态保持为「${overview.statusLabel}」；诊断不修改团队状态，也不自动重试。`, {
            size: 12,
            color: "text-weak",
            wrap: true,
          }),
          diagnostic.recovery ? ui.text(`恢复建议：${diagnostic.recovery}`, { size: 12, color: "text-base", wrap: true }) : null,
          ui.button({
            text: "查看相关动态",
            variant: "ghost",
            size: "small",
            onPress: view.Handler(() => actions.setTab("activity")),
          }),
        ].filter((node): node is UiNode => node !== null)),
      )
    }
  }

  // Members
  const online = overview.members.filter((member) => !member.offline).length
  nodes.push(
    card(ui, { pad: 12, gap: 4 }, [
      sectionTitle(
        ui,
        "成员",
        metaText(ui, `${online}/${overview.members.length} 在线 · 状态来自服务端最近观测`),
      ),
      ...(overview.members.length === 0
        ? [emptyLine(ui, "该团队尚未创建成员会话。")]
        : overview.members.map((member) => renderMemberRow(ctx, member, narrow))),
    ]),
  )

  // Heuristic overlaps
  if (overview.overlaps.length > 0) {
    const overlapNodes: UiNode[] = [
      sectionTitle(ui, "疑似重复任务（启发式提醒）", badge(ui, `${overview.overlaps.length} 对`, "warning")),
      ...overview.overlaps.map((overlap) =>
        ui.frame(
          {
            w: "full",
            direction: "col",
            gap: 4,
            pad: 8,
            radius: 6,
            fill: "surface-2",
            hover: "surface-hover",
            focusable: true,
            role: "button",
            label: `打开重叠任务 ${overlap.a} 与 ${overlap.b}`,
            onPress: view.Handler(() => {
              actions.selectTask(overlap.a)
              actions.setTab("tasks")
            }),
          },
          [
            ui.row({ w: "full", align: "center", gap: 8, wrap: true }, [
              ui.text(`${overlap.a} ↔ ${overlap.b}`, { size: 13, weight: "semibold", color: "text-strong", mono: true }),
              badge(ui, `相似度 ${overlap.score.toFixed(2)}`, "warning"),
            ]),
            ui.text(`${overlap.a}：${truncate(overlap.titles.a, narrow ? 42 : 90)}`, { size: 12, color: "text-base", wrap: true, maxLines: 2 }),
            ui.text(`${overlap.b}：${truncate(overlap.titles.b, narrow ? 42 : 90)}`, { size: 12, color: "text-base", wrap: true, maxLines: 2 }),
            metaText(ui, `依据：${overlap.reasons.join("；") || "标题相似"} · 状态 ${overlap.a}=${overlap.statuses.a} / ${overlap.b}=${overlap.statuses.b}`, { wrap: true }),
          ],
        ),
      ),
      emptyLine(ui, "仅作启发式提醒：面板不会自动取消、合并或重分配任务；请查看文件锁并协调成员。"),
    ]
    nodes.push(callout(ui, "warning", overlapNodes, { fill: "surface-1", pad: 12, gap: 8 }))
  }

  // Goal
  nodes.push(
    card(ui, { pad: 12, gap: 6 }, [
      sectionTitle(ui, "目标与验收", metaText(ui, overview.teamID)),
      keyValue(ui, "目标", overview.objective || "（未填写）", { wrap: true }),
      ui.col({ w: "full", gap: 4 }, [
        metaText(ui, "验收标准"),
        ...(overview.acceptance.length === 0
          ? [emptyLine(ui, "（未填写验收标准）")]
          : overview.acceptance.map((item) => ui.text(`• ${item}`, { size: 12, color: "text-base", wrap: true }))),
      ]),
      ...(overview.constraints.length > 0
        ? [
            ui.col({ w: "full", gap: 4 }, [
              metaText(ui, "约束"),
              ...overview.constraints.map((item) => ui.text(`• ${item}`, { size: 12, color: "text-base", wrap: true })),
            ]),
          ]
        : []),
      keyValue(ui, "管理器会话", overview.managerSession ?? "无管理器会话（旧版 / RPC 团队）", { mono: !!overview.managerSession, wrap: true }),
      ...(overview.managerModel ? [keyValue(ui, "管理器模型", overview.managerModel)] : []),
      keyValue(ui, "事件序号", `#${overview.eventSeq} · 更新于 ${clock(overview.updatedAt)}`),
      metaText(ui, TERMINAL_NOTICE_NOTE, { wrap: true }),
    ]),
  )

  // Recent important activity
  nodes.push(
    card(ui, { pad: 12, gap: 6 }, [
      sectionTitle(
        ui,
        "最近重要动态",
        ui.button({ text: "全部动态", variant: "ghost", size: "small", onPress: view.Handler(() => actions.setTab("activity")) }),
      ),
      ...(overview.recent.length === 0
        ? [emptyLine(ui, "暂无重要动态（高频用量采样默认折叠在「动态」页）。")]
        : overview.recent.map((item) =>
            ui.frame(
              {
                w: "full",
                direction: "col",
                gap: 2,
                py: 4,
                focusable: true,
                role: "button",
                hover: "surface-hover",
                label: `查看动态 #${item.seq}`,
                onPress: view.Handler(() => actions.setTab("activity")),
              },
              [
                ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
                  ui.text(`#${item.seq}`, { size: 12, color: "text-weaker", mono: true }),
                  ui.text(formatClock(item.at), { size: 12, color: "text-weaker", tabular: true }),
                  ui.text(item.title, { size: 12, weight: "medium", color: toneColor(item.tone), wrap: true }),
                ]),
                item.detail ? ui.text(item.detail, { size: 12, color: "text-weak", wrap: true, maxLines: 2 }) : null,
              ].filter((node): node is UiNode => node !== null),
            ),
          )),
    ]),
  )

  return nodes
}
