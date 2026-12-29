/**
 * Shared view helpers: semantic tone mapping, small layout primitives and formatting.
 * Every colour is a semantic token so the panel follows the host's light/dark theme.
 */

import { formatClock, formatInt, formatPercent } from "../model.ts"
import type { Severity, Tone } from "../model.ts"
import type { RenderContext } from "./types.ts"

export type UiChild = UiNode | string | number | null | undefined | false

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

export function toneBg(tone: Tone): string {
  switch (tone) {
    case "success":
      return "status-success-bg"
    case "warning":
      return "status-warning-bg"
    case "danger":
      return "status-danger-bg"
    case "accent":
    case "info":
      return "status-info-bg"
    default:
      return "surface-1"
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

export function clock(at: number | undefined): string {
  if (!at || !Number.isFinite(at)) return "—"
  return formatClock(at)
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

export function card(ui: UiLibrary, props: UiFrameProps, children: UiChild[]): UiNode {
  return ui.frame(
    {
      w: "full",
      direction: "col",
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
      radius: 8,
      pad: 12,
      gap: 8,
      ...props,
    },
    children,
  )
}

export function sectionTitle(ui: UiLibrary, title: string, right?: UiNode | null): UiNode {
  return ui.row(
    { w: "full", align: "center", justify: "between", gap: 8 },
    [ui.text(title, { size: 14, weight: "semibold", color: "text-strong" }), right ?? null],
  )
}

export function metaText(ui: UiLibrary, text: string, props: UiTextProps = {}): UiNode {
  return ui.text(text, { size: 12, color: "text-weaker", ...props })
}

export function bodyText(ui: UiLibrary, text: string, props: UiTextProps = {}): UiNode {
  return ui.text(text, { size: 13, color: "text-base", ...props })
}

export function callout(ui: UiLibrary, tone: Tone, children: UiChild[], props: UiFrameProps = {}): UiNode {
  return ui.frame(
    {
      w: "full",
      direction: "col",
      gap: 6,
      pad: 10,
      radius: 8,
      fill: toneBg(tone),
      border: "border-weak",
      borderWidth: 1,
      ...props,
    },
    children,
  )
}

export function keyValue(ui: UiLibrary, label: string, value: string, options: { mono?: boolean; wrap?: boolean; color?: string } = {}): UiNode {
  return ui.row(
    { w: "full", gap: 8, align: "start" },
    [
      ui.text(label, { size: 12, color: "text-weak", minW: 76 }),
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

/** Budget numbers used in the footer and resource summaries. */
export function budgetHeadline(ctx: RenderContext): string {
  const budget = ctx.state.view?.overview.budget
  if (!budget) return "—"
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
