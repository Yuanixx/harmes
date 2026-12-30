/**
 * Shared view helpers: semantic tone mapping, flat native list primitives and formatting.
 * Every colour is a semantic token so the panel follows the host's light/dark theme.
 */

import { formatInt, formatPercent } from "../model.ts"
import type { AttentionItem, Severity, Tone } from "../model.ts"
import type { RenderContext } from "./types.ts"

export type UiChild = UiNode | string | number | null | undefined | false

/** Below this width views stack into a single column (detail replaces the list). */
export const DETAIL_STACK_BELOW = 720

export function toneColor(tone: Tone): string {
  switch (tone) {
    case "success":
      return "status-success"
    case "warning":
      return "status-warning"
    case "danger":
      return "status-danger"
    case "info":
      return "status-info"
    case "accent":
      return "accent"
    default:
      return "text-weak"
  }
}

export function toneBadgeVariant(tone: Tone): "neutral" | "accent" | "subtle" | "warning" | "danger" | "success" {
  switch (tone) {
    case "success":
      return "success"
    case "warning":
      return "warning"
    case "danger":
      return "danger"
    case "accent":
      return "accent"
    case "info":
      return "subtle"
    default:
      return "neutral"
  }
}

export function severityLabel(severity: Severity): string {
  switch (severity) {
    case "high":
      return "高"
    case "medium":
      return "中"
    case "low":
      return "低"
    default:
      return "提示"
  }
}

export function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim()
  if (clean.length <= max) return clean
  return clean.slice(0, Math.max(1, max - 1)) + "…"
}

export function badge(
  ui: UiLibrary,
  text: string,
  tone: Tone,
  options: { icon?: IconName; mono?: boolean } = {},
): UiNode {
  return ui.badge({
    text,
    variant: toneBadgeVariant(tone),
    ...(options.icon ? { icon: options.icon } : {}),
    ...(options.mono ? { mono: true } : {}),
  })
}

export function metaText(ui: UiLibrary, text: string, props: UiTextProps = {}): UiNode {
  return ui.text(text, { size: 12, color: "text-weaker", ...props })
}

export function bodyText(ui: UiLibrary, text: string, props: UiTextProps = {}): UiNode {
  return ui.text(text, { size: 13, color: "text-base", ...props })
}

export function sectionLabel(ui: UiLibrary, text: string, right?: UiNode | null): UiNode {
  return ui.row(
    { w: "full", align: "center", justify: "between", gap: 8 },
    [ui.text(text, { size: 12, weight: "medium", color: "text-weak" }), right ?? null],
  )
}

export function divider(ui: UiLibrary, props: UiFrameProps = {}): UiNode {
  return ui.divider({ w: "full", ...props })
}

export function chevron(ui: UiLibrary, size = 16): UiNode {
  const edge = size + 6
  return ui.row(
    { w: edge, h: edge, shrink: false, align: "center", justify: "center", radius: 6, border: "border-strong", borderWidth: 1, fill: "bg-weak" },
    [ui.icon("chevron-right", { size, color: "accent" })],
  )
}

export function statusDot(ui: UiLibrary, tone: Tone, filled = true): UiNode {
  return ui.text(filled ? "●" : "○", { size: 9, color: toneColor(tone), noWrap: true })
}

/** A flat, hoverable row with no card background or border. */
export function navRow(
  ctx: RenderContext,
  options: {
    label: string
    onPress: () => void
    children: UiChild[]
    selected?: boolean
    align?: "start" | "center"
    py?: number
    px?: number
    showChevron?: boolean
  },
): UiNode {
  const { ui, view } = ctx
  return ui.frame(
    {
      w: "full",
      direction: "row",
      gap: 8,
      align: options.align ?? "center",
      px: options.px ?? 4,
      py: options.py ?? 7,
      radius: 6,
      hover: "surface-hover",
      focusable: true,
      role: "button",
      label: options.label,
      onPress: view.Handler(options.onPress),
      ...(options.selected ? { selected: true } : {}),
    },
    [...options.children, ...(options.showChevron === false ? [] : [chevron(ui)])],
  )
}

/** A compact inline press target (used in the sticky footer and filter chips). */
export function inlinePress(
  ctx: RenderContext,
  options: { label: string; onPress: () => void; children: UiChild[] },
): UiNode {
  const { ui, view } = ctx
  return ui.frame(
    {
      direction: "row",
      align: "center",
      gap: 3,
      px: 4,
      py: 3,
      radius: 5,
      hover: "surface-hover",
      focusable: true,
      role: "button",
      label: options.label,
      onPress: view.Handler(options.onPress),
    },
    options.children,
  )
}

/** A subtle filled block for raw text (summary, logs) inside detail screens. */
export function softBlock(ui: UiLibrary, children: UiChild[], props: UiFrameProps = {}): UiNode {
  return ui.frame(
    { w: "full", direction: "col", gap: 6, pad: 10, radius: 6, fill: "surface-1", ...props },
    children,
  )
}

export function keyValue(
  ui: UiLibrary,
  label: string,
  value: string,
  options: { mono?: boolean; wrap?: boolean; color?: string; labelW?: number } = {},
): UiNode {
  return ui.row(
    { w: "full", gap: 8, align: "start" },
    [
      ui.text(label, { size: 12, color: "text-weak", minW: options.labelW ?? 76 }),
      ui.text(value, {
        size: 13,
        color: options.color ?? "text-base",
        grow: 1,
        ...(options.mono ? { mono: true } : {}),
        ...(options.wrap === false ? { noWrap: true, truncate: true } : { wrap: true }),
      }),
    ],
  )
}

export function emptyLine(ui: UiLibrary, text: string): UiNode {
  return ui.text(text, { size: 12, color: "text-weaker", wrap: true })
}

/** Short natural-language subtitle for an attention item (no raw IDs or internal terms). */
export function issueSubtitle(item: AttentionItem, memberCount: number, offlineCount: number): string {
  switch (item.id) {
    case "diagnostic:auth":
      return `${memberCount} 名成员的用量读取出现鉴权错误，服务端状态未变`
    case "diagnostic:terminal_delivery":
      return "终态结果未能送达管理者会话"
    case "budget:exhausted":
      return "团队预算已耗尽"
    case "budget:warning":
      return "团队预算即将耗尽"
    case "members:offline":
    case "members:all_offline":
      return `${offlineCount} 名成员离线`
    case "overlap:active":
      return "有两项任务内容相似，建议确认分工"
    case "tasks:owner_offline":
      return "有进行中的任务负责人离线"
    case "tasks:unfinished":
      return "有任务尚未通过其他成员验证"
    case "result:not_delivered":
      return "终态结果尚未送达管理者会话"
    case "acceptance:missing":
      return "尚无独立验收记录"
    case "tasks:awaiting_verify":
      return "有任务等待其他成员验证"
    case "manager:absent":
      return "没有关联的管理器会话"
    default:
      return item.title
  }
}

export function memberUsageLabel(used: number | undefined, cap: number): string {
  return `新用量 ${used === undefined ? "暂无记录" : formatInt(used)} / ${formatInt(cap)}`
}

export function teamTotalLabel(tokens: number): string {
  return `全队总量（含缓存读取）${formatInt(tokens)} tokens`
}

/** Budget numbers used in the footer and resource summaries. */
export function budgetHeadline(ctx: RenderContext): string {
  const budget = ctx.state.view?.overview.budget
  if (!budget) return "—"
  if (budget.memberTokenBudget !== undefined) {
    return `单人最高${memberUsageLabel(budget.memberTokensUsed, budget.memberTokenBudget)} · ${budget.percentLabel}`
  }
  return `${formatInt(budget.tokensObserved)} / ${formatInt(budget.tokenBudget)} tokens · ${budget.percentLabel}`
}

export function splitHeadline(totals: {
  processed: number
  generated: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  input: number
  cost: { amount: number; currency: string; source?: string } | null
}): string {
  return `总处理 ${formatInt(totals.processed)} · 生成 ${formatInt(totals.generated)}（输出 ${formatInt(totals.output)} · 推理 ${formatInt(totals.reasoning)}）· 缓存读取 ${formatInt(totals.cacheRead)} · 输入 ${formatInt(totals.input)} · 缓存写入 ${formatInt(totals.cacheWrite)}`
}

export function percentText(share: number | null | undefined): string {
  if (share === null || share === undefined) return "—"
  return formatPercent(share)
}
