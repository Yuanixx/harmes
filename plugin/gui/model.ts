/**
 * Harmes panel view model — pure TypeScript, no host or Node imports.
 *
 * Shared by the OpenCode GUI plugin (native, contract 1.23) and the offline prototype:
 * both feed the same `PanelSnapshot` / `PanelEvent` shapes through the same data-source
 * interface, so rendering never depends on where the data came from. The model never calls a
 * model, never mutates a team and never fills gaps with guesses: missing data is reported as
 * missing ("暂无拆分", "尚无独立验收记录", "未收到已读回执").
 */

import { groupActivities } from "./activity-context.ts"

// ------------------------------------------------------------------ shared types

export type Tone = "neutral" | "accent" | "success" | "warning" | "danger" | "info"
export type Severity = "high" | "medium" | "low" | "info"
export type TeamStatus = "running" | "paused" | "finalizing" | "completed" | "cancelled" | "budget_exhausted" | "failed"

export interface TokenBreakdown {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
}

export interface PanelGoal {
  objective: string
  acceptance: string[]
  constraints: string[]
  version?: number
}

export interface PanelUsage {
  baseline: number | null
  lastObserved: number | null
  tokensObserved: number
  breakdown?: TokenBreakdown
}

export interface PanelMember {
  id: string
  name: string
  role: string
  status: string
  currentTask?: string
  currentTaskTitle?: string
  intent?: { text: string; at: number; taskID?: string }
  inbox?: Array<{ kind: "brief" | "notice"; at: number; text: string; ok: boolean; taskIDs: string[] }>
  locks?: string[]
  unread: number
  usage?: PanelUsage
}

export interface PanelTask {
  id: string
  title: string
  status: string
  owner?: string
  createdBy: string
  deps: string[]
  summary?: string
  evidence?: string
  verifiedBy?: string
  verifyEvidence?: string
  /** Set when a task was closed without being verified (merged into another task or revoked). */
  closure?: TaskClosure
}

export interface TaskClosure {
  by: string
  at: number
  reason: string
  evidence: string
  /** Target task id when this task was merged as a duplicate; absent when it was revoked. */
  supersededBy?: string
}

/** Settlement bookkeeping the runtime exposes while a team is `finalizing`. */
export interface PanelSettlement {
  startedAt?: number
  baseReason?: string
  /** true = members observed stopped, false = still executing, null/undefined = not yet known. */
  executionStopped?: boolean | null
  usageConfirmed?: boolean
  assurance?: string
  outcome?: string
  finalizedAt?: number
}

export interface PanelFileLock {
  path: string
  owner: string
  taskID?: string
  note?: string
  acquiredAt: number
}

export interface TaskOverlap {
  a: string
  b: string
  score: number
  reasons: string[]
  titles: { a: string; b: string }
  owners: { a?: string; b?: string }
  statuses: { a: string; b: string }
}

export interface PanelMessage {
  id: string
  seq: number
  at: number
  from: string
  to: string[]
  performative: string
  text: string
  refs: string[]
  evidence?: string
  readBy: string[]
  observedBy?: string[]
  audience?: "team" | "direct"
  deliveries?: Array<{ memberID: string; ok: boolean; error?: string }>
}

export interface PanelAcceptanceRecord {
  id: string
  at: number
  source: string
  status: "passed" | "failed" | "insufficient"
  summary: string
  evidence?: string
  taskID?: string
}

export interface PanelManager {
  sessionID: string
  ongoing?: boolean
  awaitingManagerSince?: number
  agent?: string
  model?: unknown
  createdAt: number
  resultDeliveredAt?: number
  resultDeliveryError?: string
}

interface MemberBudget {
  memberTokenBudget?: number
  /** Highest individual charge, excluding cache reads. Team tokensObserved remains gross. */
  memberTokensUsed?: number
}

export interface PanelBudget extends MemberBudget {
  tokenBudget: number
  tokensObserved: number
  messageUnits?: number
  maxMessages: number
  messagesSpent: number
  usage?: { breakdown?: TokenBreakdown }
}

export interface PanelWorldIntent {
  memberID: string
  name: string
  status: string
  taskID?: string
  taskTitle?: string
  locks: string[]
  unread: number
}

export interface PanelSnapshot {
  teamID: string
  status: TeamStatus | string
  reason?: string
  reward?: number
  goal: PanelGoal
  manager?: PanelManager
  canAddTask?: boolean
  members: PanelMember[]
  tasks: PanelTask[]
  budget: PanelBudget
  fileLocks: PanelFileLock[]
  overlaps: TaskOverlap[]
  world: { intents: PanelWorldIntent[]; overlaps: TaskOverlap[] }
  recentMessages: PanelMessage[]
  independentAcceptance: PanelAcceptanceRecord[]
  resultDelivery?: { deliveredAt?: number; error?: string; idempotencyKey?: string }
  /** Present while the runtime is settling final usage (status `finalizing`). */
  settlement?: PanelSettlement
  /** Optional cost figure; only present when the data source actually has one (never invented). */
  usageCost?: { amount: number; currency: string; source?: string }
  eventSeq: number
  createdAt: number
  updatedAt: number
}

export interface PanelEvent {
  teamID: string
  seq: number
  at: number
  type: string
  memberID?: string
  taskID?: string
  messageID?: string
  data?: unknown
}

export interface PanelTeamSummary {
  teamID: string
  objective: string
  status: TeamStatus | string
  reason?: string
  reward?: number
  role: "manager" | "member"
  memberID?: string
  createdAt: number
  updatedAt: number
  eventSeq: number
  counts: {
    members: number
    online: number
    tasks: { total: number; open: number; claimed: number; done: number; verified: number; cancelled?: number }
    overlaps: number
    unread?: number
  }
  budget: MemberBudget & {
    tokenBudget: number
    tokensObserved: number
    messagesSpent: number
    maxMessages: number
    breakdown?: TokenBreakdown
  }
  result?: { deliveredAt?: number; deliveryError?: string }
}

// ------------------------------------------------------------------ small helpers

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function toNum(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback
}

function newTokens(total: number, split?: TokenBreakdown | null): number {
  return Math.max(0, total - (split?.cacheRead ?? 0))
}

function memberBudget(budget: MemberBudget, members: PanelMember[]): MemberBudget {
  const memberTokenBudget = toNum(budget.memberTokenBudget)
  if (memberTokenBudget <= 0) return {}
  let memberTokensUsed = toNum(budget.memberTokensUsed, -1)
  if (memberTokensUsed < 0) {
    memberTokensUsed = members.reduce((max, { usage }) =>
      usage ? Math.max(max, newTokens(usage.tokensObserved, usage.breakdown)) : max, 0)
  }
  return { memberTokenBudget, memberTokensUsed }
}

function toStr(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback
}

function toStrArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []
}

export function formatInt(value: number): string {
  const safe = Number.isFinite(value) ? Math.round(value) : 0
  return String(safe).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
}

/** `ratio` is 0..1 (may exceed 1); 0.8 → "80%", 1.0015 → "100.2%". */
export function formatPercent(ratio: number): string {
  if (!Number.isFinite(ratio)) return "0%"
  const value = ratio * 100
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`
}

export function formatClock(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return "--:--:--"
  const date = new Date(at)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** Short relative time for compact lists: 刚刚 / N 分前 / N 小时前 / N 天前. */
export function formatRelativeTime(at: number, now: number): string {
  if (!Number.isFinite(at) || at <= 0) return "—"
  if (!Number.isFinite(now) || now <= 0) return formatClock(at)
  const diff = Math.max(0, now - at)
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return "刚刚"
  if (diff < hour) return `${Math.floor(diff / minute)} 分前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  return `${Math.floor(diff / day)} 天前`
}

/** Compact token figures for the home screen and sticky footer: 84,000 → 84k，180,500 → 180.5k. */
export function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value)) return "0"
  const safe = Math.max(0, value)
  if (safe < 1000) return formatInt(safe)
  const units: Array<{ size: number; suffix: string }> = [
    { size: 1_000_000_000, suffix: "b" },
    { size: 1_000_000, suffix: "m" },
    { size: 1_000, suffix: "k" },
  ]
  for (const unit of units) {
    if (safe >= unit.size) {
      const scaled = Math.round((safe / unit.size) * 10) / 10
      const text = Number.isInteger(scaled) ? String(scaled) : scaled.toFixed(1)
      return `${text}${unit.suffix}`
    }
  }
  return formatInt(safe)
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—"
  if (ms < 1000) return `${Math.round(ms)}ms`
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export function formatModel(model: unknown): string {
  if (typeof model === "string") return model
  if (!isRecord(model)) return ""
  const provider = toStr(model.providerID)
  const id = toStr(model.id)
  const variant = toStr(model.variant)
  const base = provider && id ? `${provider}/${id}` : id || provider
  return variant ? `${base} · ${variant}` : base
}

export function normalizeBreakdown(raw: unknown): TokenBreakdown | undefined {
  if (!isRecord(raw)) return undefined
  const keys = ["input", "output", "reasoning", "cacheRead", "cacheWrite"] as const
  if (!keys.some((key) => typeof raw[key] === "number" && Number.isFinite(raw[key]))) return undefined
  return {
    input: Math.max(0, toNum(raw.input)),
    output: Math.max(0, toNum(raw.output)),
    reasoning: Math.max(0, toNum(raw.reasoning)),
    cacheRead: Math.max(0, toNum(raw.cacheRead)),
    cacheWrite: Math.max(0, toNum(raw.cacheWrite)),
  }
}

export function breakdownTotal(b: TokenBreakdown): number {
  return b.input + b.output + b.reasoning + b.cacheRead + b.cacheWrite
}

export function isTerminalStatus(status: string): boolean {
  return status === "completed" || status === "cancelled" || status === "budget_exhausted" || status === "failed"
}

const STATUS_LABELS: Record<string, { label: string; tone: Tone }> = {
  running: { label: "运行中", tone: "accent" },
  paused: { label: "已暂停", tone: "warning" },
  finalizing: { label: "正在结算", tone: "accent" },
  completed: { label: "已完成", tone: "success" },
  cancelled: { label: "已取消", tone: "neutral" },
  budget_exhausted: { label: "预算耗尽", tone: "danger" },
  failed: { label: "执行失败", tone: "danger" },
}

export function statusView(status: string): { label: string; tone: Tone; terminal: boolean } {
  const meta = STATUS_LABELS[status] ?? { label: status || "未知", tone: "neutral" as Tone }
  return { ...meta, terminal: isTerminalStatus(status) }
}

// ------------------------------------------------------------------ session header entry indicator

/** Native pill tones (contract 1.23 `UiPillProps.tone` / `ComposerPillView.tone`). */
export type IndicatorTone = "accent" | "success" | "warning" | "danger"

/** Plain shape the `session.header` slot pill renders; synchronous and render-safe. */
export interface IndicatorPillView {
  label: string
  /** Shorter form for compact headers where the title needs room. */
  shortLabel: string
  icon: string
  tone?: IndicatorTone
  title: string
}

export const INDICATOR_ICON = "harmes:team"
export const INDICATOR_BUDGET_WARN_RATIO = 0.8
export const INDICATOR_BUDGET_DANGER_RATIO = 0.95

/**
 * Builds the compact status pill from `panelScope` teams for one session.
 *
 * - `null` hides the pill (no visible team, forbidden or offline).
 * - `teams` arrives already scoped by `panelAccess(sessionID)` and sorted manager-first /
 *   newest-first by the server, so `teams[0]` matches the panel's default team.
 * - Priority: terminal states (预算耗尽 / 已取消 / 已完成 / 执行失败) > 正在结算 > 已暂停 > 成员异常 > 预算临近
 *   > 待验证 > 疑似重叠 > 运行中. Only `panelScope` fields are read; no snapshot is fetched.
 */
export function buildIndicatorView(
  teams: PanelTeamSummary[] | null | undefined,
  options: { demo?: boolean } = {},
): IndicatorPillView | null {
  if (!Array.isArray(teams) || teams.length === 0) return null
  const team = teams[0]
  if (!team || typeof team !== "object") return null

  const count = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
  const statusCode = typeof team.status === "string" ? team.status : ""
  const status = statusView(statusCode)
  const counts = team.counts && typeof team.counts === "object" ? team.counts : ({} as PanelTeamSummary["counts"])
  const tasks = counts.tasks && typeof counts.tasks === "object" ? counts.tasks : ({} as PanelTeamSummary["counts"]["tasks"])
  const budget = team.budget && typeof team.budget === "object" ? team.budget : ({} as PanelTeamSummary["budget"])

  const totalTasks = count(tasks.total)
  const verified = Math.min(totalTasks, count(tasks.verified))
  const done = count(tasks.done)
  const claimed = count(tasks.claimed)
  const open = count(tasks.open)
  const members = count(counts.members)
  const online = Math.min(members, count(counts.online))
  const overlaps = count(counts.overlaps)
  const perMember = count(budget.memberTokenBudget) > 0
  const tokenBudget = count(perMember ? budget.memberTokenBudget : budget.tokenBudget)
  const used = count(perMember ? budget.memberTokensUsed : budget.tokensObserved)
  const ratio = tokenBudget > 0 ? used / tokenBudget : 0
  const percentLabel = formatPercent(ratio)
  const overBudget = tokenBudget > 0 && used > tokenBudget

  let label: string
  let shortLabel: string
  let tone: IndicatorTone | undefined
  if (statusCode === "budget_exhausted") {
    label = "预算耗尽"
    shortLabel = label
    tone = "danger"
  } else if (statusCode === "cancelled") {
    label = "已取消"
    shortLabel = label
  } else if (statusCode === "completed") {
    label = "已完成"
    shortLabel = label
    tone = "success"
  } else if (statusCode === "failed") {
    label = "执行失败"
    shortLabel = label
    tone = "danger"
  } else if (statusCode === "finalizing") {
    label = "正在结算"
    shortLabel = label
    tone = "accent"
  } else if (statusCode === "paused") {
    label = "已暂停"
    shortLabel = label
    tone = "warning"
  } else if (members > 0 && online < members) {
    label = `${online}/${members}`
    shortLabel = label
    tone = "danger"
  } else if (tokenBudget > 0 && ratio >= INDICATOR_BUDGET_WARN_RATIO) {
    label = `${perMember ? "单人最高" : "预算"} ${percentLabel}`
    shortLabel = percentLabel
    tone = overBudget || ratio >= INDICATOR_BUDGET_DANGER_RATIO ? "danger" : "warning"
  } else if (done > 0) {
    label = `${online}人 · 待验证`
    shortLabel = `待验证 ${done}`
    tone = "warning"
  } else if (overlaps > 0) {
    label = `${online}人 · ${overlaps} 项重叠`
    shortLabel = `重叠 ${overlaps}`
    tone = "warning"
  } else if (statusCode === "running") {
    label = `${online}人 · ${verified}/${totalTasks}`
    shortLabel = `${online}人`
    tone = "accent"
  } else {
    label = status.label
    shortLabel = label
  }

  const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text)
  const objectiveRaw = typeof team.objective === "string" ? team.objective.trim() : ""
  const objective = objectiveRaw.length > 0 ? clip(objectiveRaw, 60) : "未命名目标"
  const details: string[] = [status.label, `在线 ${online}/${members}`, `已验证 ${verified}/${totalTasks}`]
  if (claimed > 0) details.push(`进行中 ${claimed}`)
  if (open > 0) details.push(`待认领 ${open}`)
  if (done > 0) details.push(`待验证 ${done}`)
  if (overlaps > 0) details.push(`疑似重叠 ${overlaps} 项（仅提醒）`)
  if (members > 0 && online < members) details.push(`离线 ${members - online} 人`)
  if (tokenBudget > 0) {
    details.push(`${perMember ? "最高单人新用量 / 每人上限" : "Token 预算"} ${percentLabel}（${formatInt(used)}/${formatInt(tokenBudget)}）${overBudget ? "，已超额" : ""}`)
    if (perMember) details.push(`全队总量 ${formatInt(count(budget.tokensObserved))}（含缓存读取）`)
  }
  if (statusCode === "paused" && typeof team.reason === "string" && team.reason.trim().length > 0) {
    details.push(`原因 ${clip(team.reason.trim(), 40)}`)
  }
  if (teams.length > 1) details.push(`另有 ${teams.length - 1} 个团队可见`)

  const baseTitle = `Harmes 团队 · ${objective} · ${details.join(" · ")} · 点击查看或收起团队面板`
  return {
    label: options.demo ? `演示 · ${label}` : label,
    shortLabel: options.demo ? `演示 · ${shortLabel}` : shortLabel,
    icon: INDICATOR_ICON,
    ...(tone ? { tone } : {}),
    title: options.demo ? `演示数据（离线夹具） · ${baseTitle}` : baseTitle,
  }
}

const MEMBER_STATUS: Record<string, { label: string; tone: Tone }> = {
  working: { label: "工作中", tone: "accent" },
  available: { label: "空闲可用", tone: "success" },
  idle: { label: "空闲", tone: "neutral" },
  unavailable: { label: "暂不可用", tone: "danger" },
  offline: { label: "离线", tone: "danger" },
}

export function memberStatusView(status: string): { label: string; tone: Tone } {
  return MEMBER_STATUS[status] ?? { label: status || "未知", tone: "neutral" }
}

const TASK_STATUS: Record<string, { label: string; tone: Tone }> = {
  open: { label: "待认领", tone: "neutral" },
  claimed: { label: "进行中", tone: "accent" },
  done: { label: "已完成待验证", tone: "warning" },
  verified: { label: "已验证", tone: "success" },
}

/** Only the four working statuses count toward progress; closed tasks are excluded. */
export function isActiveTask(task: { status: string }): boolean {
  return task.status !== "cancelled"
}

/** A cancelled task that was merged into another task (closure.supersededBy). */
export function isMergedTask(task: { status: string; closure?: TaskClosure }): boolean {
  return task.status === "cancelled" && !!task.closure?.supersededBy
}

/** A cancelled task that was withdrawn without a merge target. */
export function isRevokedTask(task: { status: string; closure?: TaskClosure }): boolean {
  return task.status === "cancelled" && !task.closure?.supersededBy
}

export function taskStatusView(status: string, closure?: TaskClosure): { label: string; tone: Tone } {
  if (status === "cancelled") {
    return closure?.supersededBy ? { label: "已合并", tone: "neutral" } : { label: "已撤销", tone: "neutral" }
  }
  return TASK_STATUS[status] ?? { label: status || "未知", tone: "neutral" }
}

export const TERMINAL_NOTICE_NOTE = "查看面板不会替成员标记已读，也不会改变团队状态。"

// ------------------------------------------------------------------ normalisation (old states never crash)

export function normalizeSnapshot(raw: unknown, fallbackTeamID = ""): PanelSnapshot {
  const record = isRecord(raw) ? raw : {}
  const goalRaw = isRecord(record.goal) ? record.goal : {}
  const goal: PanelGoal = {
    objective: toStr(goalRaw.objective),
    acceptance: toStrArray(goalRaw.acceptance),
    constraints: toStrArray(goalRaw.constraints),
    version: typeof goalRaw.version === "number" ? goalRaw.version : undefined,
  }
  const membersRaw = Array.isArray(record.members) ? record.members : []
  const members: PanelMember[] = membersRaw.filter(isRecord).map((m) => {
    const usageRaw = isRecord(m.usage) ? m.usage : undefined
    const breakdown = usageRaw ? normalizeBreakdown(usageRaw.breakdown?.observed ?? usageRaw.breakdown) : undefined
    return {
      id: toStr(m.id),
      name: toStr(m.name, toStr(m.id, "?")),
      role: toStr(m.role, "teammate"),
      status: toStr(m.status, "available"),
      ...(typeof m.currentTask === "string" ? { currentTask: m.currentTask } : {}),
      ...(typeof m.currentTaskTitle === "string" ? { currentTaskTitle: m.currentTaskTitle } : {}),
      ...(isRecord(m.intent) && typeof m.intent.text === "string" ? {
        intent: { text: m.intent.text, at: toNum(m.intent.at), ...(typeof m.intent.taskID === "string" ? { taskID: m.intent.taskID } : {}) },
      } : {}),
      ...(Array.isArray(m.inbox) ? {
        inbox: m.inbox.filter(isRecord)
          .filter((entry) => (entry.kind === "brief" || entry.kind === "notice") && typeof entry.ok === "boolean" && typeof entry.text === "string")
          .map((entry) => ({ kind: entry.kind, at: toNum(entry.at), text: entry.text, ok: entry.ok, taskIDs: toStrArray(entry.taskIDs) })),
      } : {}),
      ...(Array.isArray(m.locks) ? { locks: toStrArray(m.locks) } : {}),
      unread: Math.max(0, toNum(m.unread)),
      ...(usageRaw
        ? {
            usage: {
              baseline: typeof usageRaw.baseline === "number" ? usageRaw.baseline : null,
              lastObserved: typeof usageRaw.lastObserved === "number" ? usageRaw.lastObserved : null,
              tokensObserved: Math.max(0, toNum(usageRaw.tokensObserved)),
              ...(breakdown ? { breakdown } : {}),
            },
          }
        : {}),
    }
  })
  const tasksRaw = Array.isArray(record.tasks) ? record.tasks : []
  const tasks: PanelTask[] = tasksRaw.filter(isRecord).map((t) => {
    const closureRaw = isRecord(t.closure) ? t.closure : undefined
    const closure: TaskClosure | undefined = closureRaw
      ? {
          by: toStr(closureRaw.by),
          at: toNum(closureRaw.at),
          reason: toStr(closureRaw.reason),
          evidence: toStr(closureRaw.evidence),
          ...(typeof closureRaw.supersededBy === "string" && closureRaw.supersededBy.length > 0
            ? { supersededBy: closureRaw.supersededBy }
            : {}),
        }
      : undefined
    return {
      id: toStr(t.id),
      title: toStr(t.title, "(无标题)"),
      status: toStr(t.status, "open"),
      ...(typeof t.owner === "string" ? { owner: t.owner } : {}),
      createdBy: toStr(t.createdBy),
      deps: toStrArray(t.deps),
      ...(typeof t.summary === "string" ? { summary: t.summary } : {}),
      ...(typeof t.evidence === "string" ? { evidence: t.evidence } : {}),
      ...(typeof t.verifiedBy === "string" ? { verifiedBy: t.verifiedBy } : {}),
      ...(typeof t.verifyEvidence === "string" ? { verifyEvidence: t.verifyEvidence } : {}),
      ...(closure ? { closure } : {}),
    }
  })
  const budgetRaw = isRecord(record.budget) ? record.budget : {}
  const ledger = isRecord(budgetRaw.usage) ? budgetRaw.usage : undefined
  const budgetBreakdown = normalizeBreakdown(ledger?.breakdown) ?? normalizeBreakdown(budgetRaw.breakdown)
  const cap = memberBudget(budgetRaw, members)
  const budget: PanelBudget = {
    ...cap,
    tokenBudget: cap.memberTokenBudget ?? Math.max(0, toNum(budgetRaw.tokenBudget)),
    tokensObserved: Math.max(0, toNum(budgetRaw.tokensObserved)),
    messageUnits: Math.max(0, toNum(budgetRaw.messageUnits)),
    maxMessages: Math.max(0, toNum(budgetRaw.maxMessages)),
    messagesSpent: Math.max(0, toNum(budgetRaw.messagesSpent)),
    ...(budgetBreakdown ? { usage: { breakdown: budgetBreakdown } } : {}),
  }
  const fileLocks: PanelFileLock[] = (Array.isArray(record.fileLocks) ? record.fileLocks : [])
    .filter(isRecord)
    .map((lock) => ({
      path: toStr(lock.path),
      owner: toStr(lock.owner),
      ...(typeof lock.taskID === "string" ? { taskID: lock.taskID } : {}),
      ...(typeof lock.note === "string" ? { note: lock.note } : {}),
      acquiredAt: toNum(lock.acquiredAt),
    }))
  const overlaps: TaskOverlap[] = (Array.isArray(record.overlaps) ? record.overlaps : [])
    .filter(isRecord)
    .map((o) => ({
      a: toStr(o.a),
      b: toStr(o.b),
      score: toNum(o.score),
      reasons: toStrArray(o.reasons),
      titles: { a: toStr(isRecord(o.titles) ? o.titles.a : ""), b: toStr(isRecord(o.titles) ? o.titles.b : "") },
      owners: {
        ...(isRecord(o.owners) && typeof o.owners.a === "string" ? { a: o.owners.a } : {}),
        ...(isRecord(o.owners) && typeof o.owners.b === "string" ? { b: o.owners.b } : {}),
      },
      statuses: {
        a: toStr(isRecord(o.statuses) ? o.statuses.a : "open", "open"),
        b: toStr(isRecord(o.statuses) ? o.statuses.b : "open", "open"),
      },
    }))
  const messages: PanelMessage[] = (Array.isArray(record.recentMessages) ? record.recentMessages : [])
    .filter(isRecord)
    .map((m) => ({
      id: toStr(m.id),
      seq: toNum(m.seq),
      at: toNum(m.at),
      from: toStr(m.from),
      to: toStrArray(m.to),
      performative: toStr(m.performative, "message"),
      text: toStr(m.text),
      refs: toStrArray(m.refs),
      ...(typeof m.evidence === "string" ? { evidence: m.evidence } : {}),
      readBy: toStrArray(m.readBy),
      ...(Array.isArray(m.observedBy) ? { observedBy: toStrArray(m.observedBy) } : {}),
      ...(m.audience === "team" || m.audience === "direct" ? { audience: m.audience } : {}),
      ...(Array.isArray(m.deliveries)
        ? {
            deliveries: m.deliveries.filter(isRecord).filter((d) => typeof d.ok === "boolean").map((d) => ({
              memberID: toStr(d.memberID),
              ok: d.ok,
              ...(typeof d.error === "string" ? { error: d.error } : {}),
            })),
          }
        : {}),
    }))
  const acceptanceRaw = Array.isArray(record.independentAcceptance) ? record.independentAcceptance : []
  const independentAcceptance: PanelAcceptanceRecord[] = acceptanceRaw
    .filter(isRecord)
    .filter((a) => a.status === "passed" || a.status === "failed" || a.status === "insufficient")
    .map((a) => ({
      id: toStr(a.id),
      at: toNum(a.at),
      source: toStr(a.source, "independent"),
      status: a.status as PanelAcceptanceRecord["status"],
      summary: toStr(a.summary),
      ...(typeof a.evidence === "string" ? { evidence: a.evidence } : {}),
      ...(typeof a.taskID === "string" ? { taskID: a.taskID } : {}),
    }))
  const managerRaw = isRecord(record.manager) ? record.manager : undefined
  const manager: PanelManager | undefined = managerRaw
    ? {
        sessionID: toStr(managerRaw.sessionID),
        ...(typeof managerRaw.ongoing === "boolean" ? { ongoing: managerRaw.ongoing } : {}),
        ...(typeof managerRaw.awaitingManagerSince === "number" ? { awaitingManagerSince: managerRaw.awaitingManagerSince } : {}),
        ...(typeof managerRaw.agent === "string" ? { agent: managerRaw.agent } : {}),
        ...(managerRaw.model !== undefined ? { model: managerRaw.model } : {}),
        createdAt: toNum(managerRaw.createdAt),
        ...(typeof managerRaw.resultDeliveredAt === "number" ? { resultDeliveredAt: managerRaw.resultDeliveredAt } : {}),
        ...(typeof managerRaw.resultDeliveryError === "string" ? { resultDeliveryError: managerRaw.resultDeliveryError } : {}),
      }
    : undefined
  const deliveryRaw = isRecord(record.resultDelivery) ? record.resultDelivery : undefined
  const deliveredAt =
    typeof deliveryRaw?.deliveredAt === "number"
      ? deliveryRaw.deliveredAt
      : typeof manager?.resultDeliveredAt === "number"
        ? manager.resultDeliveredAt
        : undefined
  const deliveryError =
    typeof deliveryRaw?.error === "string" ? deliveryRaw.error : manager?.resultDeliveryError
  const teamID = toStr(record.teamID, fallbackTeamID)
  const worldRaw = isRecord(record.world) ? record.world : undefined
  const intents: PanelWorldIntent[] = Array.isArray(worldRaw?.intents)
    ? (worldRaw!.intents as unknown[]).filter(isRecord).map((intent) => ({
        memberID: toStr(intent.memberID),
        name: toStr(intent.name),
        status: toStr(intent.status),
        ...(typeof intent.taskID === "string" ? { taskID: intent.taskID } : {}),
        ...(typeof intent.taskTitle === "string" ? { taskTitle: intent.taskTitle } : {}),
        locks: toStrArray(intent.locks),
        unread: Math.max(0, toNum(intent.unread)),
      }))
    : members.map((m) => ({
        memberID: m.id,
        name: m.name,
        status: m.status,
        ...(m.currentTask ? { taskID: m.currentTask } : {}),
        ...(m.currentTaskTitle ? { taskTitle: m.currentTaskTitle } : {}),
        locks: m.locks ?? [],
        unread: m.unread,
      }))
  const costRaw = isRecord(record.usageCost) ? record.usageCost : undefined
  const usageCost =
    costRaw && typeof costRaw.amount === "number" && Number.isFinite(costRaw.amount)
      ? {
          amount: costRaw.amount,
          currency: toStr(costRaw.currency, "USD"),
          ...(typeof costRaw.source === "string" ? { source: costRaw.source } : {}),
        }
      : undefined
  const settlementRaw = isRecord(record.settlement) ? record.settlement : undefined
  const settlement: PanelSettlement | undefined = settlementRaw
    ? {
        ...(typeof settlementRaw.startedAt === "number" ? { startedAt: settlementRaw.startedAt } : {}),
        ...(typeof settlementRaw.baseReason === "string" ? { baseReason: settlementRaw.baseReason } : {}),
        ...(settlementRaw.executionStopped === true || settlementRaw.executionStopped === false || settlementRaw.executionStopped === null
          ? { executionStopped: settlementRaw.executionStopped as boolean | null }
          : {}),
        ...(typeof settlementRaw.usageConfirmed === "boolean" ? { usageConfirmed: settlementRaw.usageConfirmed } : {}),
        ...(typeof settlementRaw.assurance === "string" ? { assurance: settlementRaw.assurance } : {}),
        ...(typeof settlementRaw.outcome === "string" ? { outcome: settlementRaw.outcome } : {}),
        ...(typeof settlementRaw.finalizedAt === "number" ? { finalizedAt: settlementRaw.finalizedAt } : {}),
      }
    : undefined
  return {
    teamID,
    status: toStr(record.status, "running"),
    ...(typeof record.reason === "string" ? { reason: record.reason } : {}),
    ...(typeof record.reward === "number" ? { reward: record.reward } : {}),
    goal,
    ...(manager ? { manager } : {}),
    ...(typeof record.canAddTask === "boolean" ? { canAddTask: record.canAddTask } : {}),
    members,
    tasks,
    budget,
    fileLocks,
    overlaps,
    world: { intents, overlaps },
    recentMessages: messages,
    independentAcceptance,
    ...(deliveryRaw || deliveredAt !== undefined || deliveryError !== undefined
      ? {
          resultDelivery: {
            ...(deliveredAt !== undefined ? { deliveredAt } : {}),
            ...(deliveryError !== undefined ? { error: deliveryError } : {}),
            idempotencyKey: toStr(deliveryRaw?.idempotencyKey, `harmes-result-${teamID}`),
          },
        }
      : {}),
    ...(usageCost ? { usageCost } : {}),
    ...(settlement ? { settlement } : {}),
    eventSeq: Math.max(0, toNum(record.eventSeq)),
    createdAt: toNum(record.createdAt),
    updatedAt: toNum(record.updatedAt),
  }
}

export function normalizeEvent(raw: unknown): PanelEvent | null {
  if (!isRecord(raw)) return null
  const seq = toNum(raw.seq, NaN)
  const type = toStr(raw.type)
  const teamID = toStr(raw.teamID)
  if (!Number.isFinite(seq) || seq <= 0 || type.length === 0 || teamID.length === 0) return null
  return {
    teamID,
    seq,
    at: toNum(raw.at),
    type,
    ...(typeof raw.memberID === "string" ? { memberID: raw.memberID } : {}),
    ...(typeof raw.taskID === "string" ? { taskID: raw.taskID } : {}),
    ...(typeof raw.messageID === "string" ? { messageID: raw.messageID } : {}),
    ...(raw.data !== undefined ? { data: raw.data } : {}),
  }
}

// ------------------------------------------------------------------ budget & usage

export interface BreakdownPart {
  key: keyof TokenBreakdown
  label: string
  value: number
  share: number
}

export interface BudgetView extends MemberBudget {
  tokenBudget: number
  tokensObserved: number
  ratio: number
  percent: number
  percentLabel: string
  overBy: number
  tone: "accent" | "warning" | "danger" | "neutral"
  barValue: number
  barMax: number
  messagesSpent: number
  maxMessages: number
  messagesOver: boolean
  warning: { level: "mild" | "strong"; text: string } | null
  breakdown: {
    hasDetail: boolean
    parts: BreakdownPart[]
    sum: number
    uncovered: number
    cacheReadShare: number | null
    note: string
  }
  totals: {
    processed: number
    generated: number
    output: number
    reasoning: number
    cacheRead: number
    cacheWrite: number
    input: number
    cost: { amount: number; currency: string; source?: string } | null
  }
  exhaustion: { trigger: "tokens" | "messages" | "unknown"; label: string } | null
  eta: null
}

const BREAKDOWN_LABELS: Array<{ key: keyof TokenBreakdown; label: string }> = [
  { key: "input", label: "输入（未缓存）" },
  { key: "output", label: "输出" },
  { key: "reasoning", label: "推理" },
  { key: "cacheRead", label: "缓存读取" },
  { key: "cacheWrite", label: "缓存写入" },
]

export function buildBudget(snapshot: PanelSnapshot, events: PanelEvent[] = []): BudgetView {
  const tokensObserved = snapshot.budget.tokensObserved
  const cap = memberBudget(snapshot.budget, snapshot.members)
  const tokenBudget = cap.memberTokenBudget ?? snapshot.budget.tokenBudget
  const used = cap.memberTokensUsed ?? tokensObserved
  const budgetLabel = cap.memberTokenBudget ? "每人新用量预算（单人最高）" : "Token 预算"
  const ratio = tokenBudget > 0 ? used / tokenBudget : 0
  const percent = ratio * 100
  const overBy = Math.max(0, used - tokenBudget)
  const exhausted = snapshot.status === "budget_exhausted"
  const lastExhaust = [...events].reverse().find((event) => event.type === "budget.exhausted")
  const triggerRaw = isRecord(lastExhaust?.data) ? toStr(lastExhaust!.data.trigger) : ""
  let exhaustion: BudgetView["exhaustion"] = null
  if (exhausted) {
    const trigger = triggerRaw === "observed_tokens" ? "tokens" : triggerRaw === "message_count" ? "messages" : "unknown"
    const label =
      trigger === "tokens"
        ? `${budgetLabel}耗尽`
        : trigger === "messages"
          ? "消息条数预算耗尽"
          : /message/i.test(snapshot.reason ?? "")
            ? "消息条数预算耗尽"
            : "预算耗尽"
    exhaustion = { trigger, label }
  }
  const tone: BudgetView["tone"] = exhausted || overBy > 0 || ratio >= 0.95 ? "danger" : ratio >= 0.8 ? "warning" : "accent"
  let warning: BudgetView["warning"] = null
  if (exhausted) {
    warning = {
      level: "strong",
      text:
        triggerRaw === "message_count" || /message/i.test(snapshot.reason ?? "")
          ? `消息条数预算已耗尽：${formatInt(snapshot.budget.messagesSpent)} / ${formatInt(snapshot.budget.maxMessages)}`
          : `${budgetLabel}已耗尽：${formatInt(used)} / ${formatInt(tokenBudget)}${overBy > 0 ? `（超额 ${formatInt(overBy)}）` : ""}`,
    }
  } else if (overBy > 0 || ratio >= 0.95) {
    warning = {
      level: "strong",
      text: `${budgetLabel}即将耗尽：已用 ${formatInt(used)} / ${formatInt(tokenBudget)}（${formatPercent(ratio)}）`,
    }
  } else if (ratio >= 0.8) {
    warning = {
      level: "mild",
      text: `${budgetLabel}提醒：已用 ${formatInt(used)} / ${formatInt(tokenBudget)}（${formatPercent(ratio)}）`,
    }
  }
  const split = snapshot.budget.usage?.breakdown
  const splitSum = split ? breakdownTotal(split) : 0
  const hasDetail = !!split && splitSum > 0
  const parts: BreakdownPart[] = hasDetail
    ? BREAKDOWN_LABELS.map(({ key, label }) => ({
        key,
        label,
        value: split![key],
        share: splitSum > 0 ? split![key] / splitSum : 0,
      }))
    : []
  const uncovered = hasDetail ? Math.max(0, tokensObserved - splitSum) : tokensObserved
  const breakdown: BudgetView["breakdown"] = {
    hasDetail,
    parts,
    sum: splitSum,
    uncovered,
    cacheReadShare: hasDetail && splitSum > 0 ? split!.cacheRead / splitSum : null,
    note: hasDetail
      ? uncovered > 0
        ? `明细覆盖 ${formatInt(splitSum)} / ${formatInt(tokensObserved)} tokens（其余 ${formatInt(uncovered)} 无分项）`
        : ""
      : "暂无拆分",
  }
  const totals: BudgetView["totals"] = {
    processed: tokensObserved,
    generated: hasDetail ? split!.output + split!.reasoning : 0,
    output: hasDetail ? split!.output : 0,
    reasoning: hasDetail ? split!.reasoning : 0,
    cacheRead: hasDetail ? split!.cacheRead : 0,
    cacheWrite: hasDetail ? split!.cacheWrite : 0,
    input: hasDetail ? split!.input : 0,
    cost: snapshot.usageCost ?? null,
  }
  return {
    ...cap,
    tokenBudget,
    tokensObserved,
    ratio,
    percent,
    percentLabel: formatPercent(ratio),
    overBy,
    tone,
    // The bar fills at 100% when over budget; the real numerator and overage stay in the label.
    barValue: tokenBudget > 0 ? Math.min(used, tokenBudget) : used,
    barMax: tokenBudget > 0 ? tokenBudget : Math.max(used, 1),
    messagesSpent: snapshot.budget.messagesSpent,
    maxMessages: snapshot.budget.maxMessages,
    messagesOver: snapshot.budget.maxMessages > 0 && snapshot.budget.messagesSpent > snapshot.budget.maxMessages,
    warning,
    breakdown,
    totals,
    exhaustion,
    // Never estimate time-to-exhaustion: sample count/spacing is not reliable enough to promise an ETA.
    eta: null,
  }
}

// ------------------------------------------------------------------ members, tasks, locks

export interface MemberView {
  id: string
  name: string
  role: string
  status: string
  statusLabel: string
  statusTone: Tone
  currentTask?: string
  currentTaskTitle?: string
  intent?: PanelMember["intent"]
  inbox?: PanelMember["inbox"]
  locks: string[]
  unread: number
  tokensObserved: number
  newTokens?: number
  breakdown?: TokenBreakdown
  offline: boolean
  usageShare: number | null
}

export function buildMembers(snapshot: PanelSnapshot): MemberView[] {
  const total = snapshot.members.reduce((sum, m) => sum + (m.usage?.tokensObserved ?? 0), 0)
  return snapshot.members.map((m) => {
    const status = memberStatusView(m.status)
    const tokens = m.usage?.tokensObserved ?? 0
    return {
      id: m.id,
      name: m.name,
      role: m.role,
      status: m.status,
      statusLabel: status.label,
      statusTone: status.tone,
      ...(m.currentTask ? { currentTask: m.currentTask } : {}),
      ...(m.currentTaskTitle ? { currentTaskTitle: m.currentTaskTitle } : {}),
      ...(m.intent ? { intent: m.intent } : {}),
      ...(m.inbox ? { inbox: m.inbox } : {}),
      locks: m.locks ?? snapshot.fileLocks.filter((lock) => lock.owner === m.id).map((lock) => lock.path),
      unread: m.unread,
      tokensObserved: tokens,
      ...(snapshot.budget.memberTokenBudget && m.usage ? { newTokens: newTokens(tokens, m.usage.breakdown) } : {}),
      ...(m.usage?.breakdown ? { breakdown: m.usage.breakdown } : {}),
      offline: m.status === "offline",
      usageShare: total > 0 ? tokens / total : null,
    }
  })
}

export interface TaskCard extends PanelTask {
  ownerName?: string
  ownerOffline: boolean
  depsPending: string[]
  blocked: boolean
  hints: string[]
  evidenceMissing: { summary: boolean; evidence: boolean; verification: boolean }
  overlapWith: string[]
  locks: string[]
}

export interface TasksView {
  columns: Array<{ status: "open" | "claimed" | "done" | "verified"; label: string; tone: Tone; tasks: TaskCard[] }>
  /** `total` counts active tasks only (cancelled tasks never enter the denominator). */
  counts: {
    total: number
    open: number
    claimed: number
    done: number
    verified: number
    /** done + verified: submitted for verification or already verified. */
    submitted: number
    cancelled: number
    merged: number
    revoked: number
  }
  /** Cancelled tasks (merged as duplicates or revoked). Kept for review, excluded from progress. */
  closed: TaskCard[]
  edges: Array<{ from: string; to: string; pending: boolean }>
  locks: Array<PanelFileLock & { ownerName: string; taskTitle?: string }>
  overlaps: TaskOverlap[]
}

export function buildTasks(snapshot: PanelSnapshot): TasksView {
  const byID = new Map(snapshot.tasks.map((task) => [task.id, task]))
  const memberName = new Map(snapshot.members.map((member) => [member.id, member.name]))
  const memberStatus = new Map(snapshot.members.map((member) => [member.id, member.status]))
  const overlapMap = new Map<string, string[]>()
  for (const overlap of snapshot.overlaps) {
    overlapMap.set(overlap.a, [...(overlapMap.get(overlap.a) ?? []), overlap.b])
    overlapMap.set(overlap.b, [...(overlapMap.get(overlap.b) ?? []), overlap.a])
  }
  // Follow merge chains (a merged task points at its replacement) so dependencies never resolve
  // to a closed task.
  const resolveTask = (id: string): PanelTask | undefined => {
    let current = byID.get(id)
    for (let hop = 0; current && current.status === "cancelled" && current.closure?.supersededBy && hop < 8; hop++) {
      const next = byID.get(current.closure.supersededBy)
      if (!next || next === current) break
      current = next
    }
    return current
  }
  const isDepPending = (dep: string): boolean => {
    const target = resolveTask(dep)
    return !target || (target.status !== "done" && target.status !== "verified")
  }
  const cards: TaskCard[] = snapshot.tasks.map((task) => {
    const depsPending = task.deps.filter((dep) => isDepPending(dep))
    const ownerOffline = !!task.owner && memberStatus.get(task.owner) === "offline"
    const hints: string[] = []
    if (task.status === "open" && depsPending.length > 0) hints.push(`依赖未满足：${depsPending.join(", ")}`)
    if (task.status === "claimed" && ownerOffline) hints.push("负责人离线")
    const evidenceMissing = {
      summary: task.status === "done" || task.status === "verified" ? !task.summary || task.summary.trim().length === 0 : false,
      evidence: task.status === "done" || task.status === "verified" ? !task.evidence || task.evidence.trim().length === 0 : false,
      verification:
        task.status === "verified" ? !task.verifiedBy || !task.verifyEvidence || task.verifyEvidence.trim().length === 0 : false,
    }
    if (task.status === "done" && (evidenceMissing.summary || evidenceMissing.evidence)) hints.push("完成证据缺失")
    if (task.status === "verified" && evidenceMissing.verification) hints.push("验证证据缺失")
    return {
      ...task,
      ...(task.owner ? { ownerName: memberName.get(task.owner) ?? task.owner } : {}),
      ownerOffline,
      depsPending,
      blocked: task.status === "open" && depsPending.length > 0,
      hints,
      evidenceMissing,
      overlapWith: overlapMap.get(task.id) ?? [],
      locks: snapshot.fileLocks.filter((lock) => lock.taskID === task.id).map((lock) => lock.path),
    }
  })
  const active = cards.filter(isActiveTask)
  const closed = cards.filter((task) => task.status === "cancelled")
  const statusOrder: Array<"open" | "claimed" | "done" | "verified"> = ["open", "claimed", "done", "verified"]
  const columns = statusOrder.map((status) => {
    const meta = taskStatusView(status)
    return {
      status,
      label: meta.label,
      tone: meta.tone,
      // Unknown statuses are NOT folded into "open": only the literal status matches a column.
      tasks: active.filter((task) => task.status === status),
    }
  })
  const done = active.filter((t) => t.status === "done").length
  const verified = active.filter((t) => t.status === "verified").length
  const counts = {
    total: active.length,
    open: active.filter((t) => t.status === "open").length,
    claimed: active.filter((t) => t.status === "claimed").length,
    done,
    verified,
    submitted: done + verified,
    cancelled: closed.length,
    merged: closed.filter(isMergedTask).length,
    revoked: closed.filter(isRevokedTask).length,
  }
  const edges: TasksView["edges"] = []
  for (const task of snapshot.tasks) {
    if (!isActiveTask(task)) continue
    for (const dep of task.deps) {
      edges.push({ from: dep, to: task.id, pending: isDepPending(dep) })
    }
  }
  const locks = snapshot.fileLocks.map((lock) => ({
    ...lock,
    ownerName: memberName.get(lock.owner) ?? lock.owner,
    ...(lock.taskID && byID.get(lock.taskID) ? { taskTitle: byID.get(lock.taskID)!.title } : {}),
  }))
  return { columns, counts, closed, edges, locks, overlaps: snapshot.overlaps }
}

// ------------------------------------------------------------------ diagnostics (separate from real state)

const AUTH_ERROR_PATTERN = /(^|\D)401(\D|$)|unauthori[sz]ed|authentication|invalid[_\s-]*api[_\s-]*key|api[_\s-]*key[_\s-]*invalid|incorrect api key|invalid x-api-key/i

export function isAuthErrorMessage(message: string): boolean {
  return AUTH_ERROR_PATTERN.test(message)
}

export interface Diagnostic {
  kind: "auth_failure" | "usage_sampling" | "delivery_failure" | "terminal_delivery"
  severity: Severity
  title: string
  detail: string
  memberIDs: string[]
  evidenceSeqs: number[]
  recovery?: string
  structured: boolean
}

function eventError(event: PanelEvent): string {
  return isRecord(event.data) ? toStr(event.data.error) : ""
}

export function diagnose(snapshot: PanelSnapshot, events: PanelEvent[]): Diagnostic[] {
  const out: Diagnostic[] = []
  const failed = events.filter((event) => event.type === "usage.sample_failed" && eventError(event).length > 0)
  if (failed.length > 0) {
    const auth = failed.filter((event) => isAuthErrorMessage(eventError(event)))
    const authMembers = new Set(auth.map((event) => event.memberID ?? "?"))
    const allMembersFailed = snapshot.members.length > 0 && snapshot.members.every((member) => authMembers.has(member.id))
    const zeroProgress =
      snapshot.tasks.length === 0 &&
      snapshot.budget.tokensObserved === 0 &&
      snapshot.members.every((member) => (member.usage?.tokensObserved ?? 0) === 0)
    if (allMembersFailed && auth.length >= 3 && zeroProgress && (snapshot.status === "running" || snapshot.status === "paused")) {
      out.push({
        kind: "auth_failure",
        severity: "high",
        title: "疑似全员鉴权失败",
        detail: `服务端状态仍为「${statusView(snapshot.status).label}」；已有 ${auth.length} 次用量采样返回结构化鉴权错误，任务 0 项、用量 0。成员：${[...authMembers].join(", ")}`,
        memberIDs: [...authMembers],
        evidenceSeqs: auth.map((event) => event.seq),
        recovery: "检查成员会话所用模型的 API Key / 额度 / 权限后重新运行；本页诊断不会自动重试或唤醒成员。",
        structured: true,
      })
    } else if (auth.length > 0) {
      out.push({
        kind: "usage_sampling",
        severity: "medium",
        title: "用量采样出现鉴权错误",
        detail: `${auth.length} 次采样报鉴权错误；用量账本对这些读取保持不变，未把未知用量当作 0。`,
        memberIDs: [...authMembers],
        evidenceSeqs: auth.map((event) => event.seq),
        recovery: "检查对应成员会话的模型凭据。",
        structured: true,
      })
    } else {
      out.push({
        kind: "usage_sampling",
        severity: "low",
        title: "用量采样失败",
        detail: `${failed.length} 次用量读取失败；账本保持上一次高水位，未把失败当作 0。`,
        memberIDs: [...new Set(failed.map((event) => event.memberID ?? "?"))],
        evidenceSeqs: failed.map((event) => event.seq),
        structured: true,
      })
    }
  }
  const deliveryFailures = events.filter(
    (event) => event.type === "message.delivery_failed" || event.type === "notice.delivery_failed",
  )
  if (deliveryFailures.length > 0) {
    out.push({
      kind: "delivery_failure",
      severity: "medium",
      title: "消息投递失败",
      detail: `消息或团队通知共 ${deliveryFailures.length} 次投递失败。`,
      memberIDs: [...new Set(deliveryFailures.map((event) => event.memberID ?? "?"))],
      evidenceSeqs: deliveryFailures.map((event) => event.seq),
      structured: true,
    })
  }
  const terminalFailures = events.filter((event) => event.type === "team.result_delivery_failed")
  if (terminalFailures.length > 0) {
    const last = terminalFailures[terminalFailures.length - 1]
    out.push({
      kind: "terminal_delivery",
      severity: "high",
      title: "终态结果投递失败",
      detail: `向管理器会话投递最终结果失败：${eventError(last) || "未知错误"}`,
      memberIDs: [],
      evidenceSeqs: terminalFailures.map((event) => event.seq),
      recovery: "结果仍保存在团队状态中，可在管理器会话查看 team_result；重试投递需由服务端发起。",
      structured: true,
    })
  }
  return out
}

// ------------------------------------------------------------------ attention (top 3)

export type AttentionScreen = "home" | "member" | "tasks" | "activity" | "acceptance" | "resources" | "goal" | "issues"

export interface AttentionItem {
  id: string
  severity: Severity
  tone: Tone
  title: string
  detail: string
  target?: { screen: AttentionScreen; id?: string }
}

const SEVERITY_RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2, info: 3 }

export function buildAttention(snapshot: PanelSnapshot, events: PanelEvent[] = []): AttentionItem[] {
  const items: AttentionItem[] = []
  const budget = buildBudget(snapshot, events)
  const tasks = buildTasks(snapshot)
  const diagnostics = diagnose(snapshot, events)
  const status = statusView(snapshot.status)

  for (const diagnostic of diagnostics) {
    if (diagnostic.kind === "auth_failure") {
      items.push({
        id: "diagnostic:auth",
        severity: "high",
        tone: "danger",
        title: "疑似全员鉴权失败",
        detail: diagnostic.detail,
        target: { screen: "issues" },
      })
    }
    if (diagnostic.kind === "terminal_delivery") {
      items.push({
        id: "diagnostic:terminal_delivery",
        severity: "high",
        tone: "danger",
        title: "终态结果投递失败",
        detail: diagnostic.detail,
        target: { screen: "goal" },
      })
    }
  }

  if (snapshot.status === "budget_exhausted") {
    const label = budget.exhaustion?.label ?? "预算耗尽"
    items.push({
      id: "budget:exhausted",
      severity: "high",
      tone: "danger",
      title: label,
      detail:
        budget.exhaustion?.trigger === "messages"
          ? `消息 ${formatInt(budget.messagesSpent)} / ${formatInt(budget.maxMessages)}，已超过上限。`
          : `${budget.memberTokenBudget ? "最高单人新用量" : "已用"} ${formatInt(budget.memberTokensUsed ?? budget.tokensObserved)} / ${formatInt(budget.tokenBudget)} tokens（${budget.percentLabel}）${budget.overBy > 0 ? `，超额 ${formatInt(budget.overBy)}` : ""}。`,
      target: { screen: "resources" },
    })
  } else if (budget.warning) {
    items.push({
      id: "budget:warning",
      severity: budget.warning.level === "strong" ? "high" : "medium",
      tone: budget.warning.level === "strong" ? "danger" : "warning",
      title: budget.warning.level === "strong" ? "预算即将耗尽" : "预算已用超过 80%",
      detail: budget.warning.text,
      target: { screen: "resources" },
    })
  }

  if (!status.terminal && snapshot.members.length > 0) {
    const offline = snapshot.members.filter((member) => member.status === "offline")
    if (offline.length > 0) {
      const allOffline = offline.length === snapshot.members.length
      items.push({
        id: "members:offline",
        severity: allOffline ? "high" : "medium",
        tone: allOffline ? "danger" : "warning",
        title: allOffline ? "全部成员离线" : `${offline.length} 名成员离线`,
        detail: `离线成员：${offline.map((member) => member.name).join("、")}。离线成员无法行动或接收任务，负责人离线时其任务仍保持原状态。`,
        target: { screen: "member", id: offline[0].id },
      })
    }
  }

  if (snapshot.overlaps.length > 0 && !status.terminal) {
    const pairText = snapshot.overlaps
      .map((overlap) => {
        const titleA = overlap.titles.a || snapshot.tasks.find((task) => task.id === overlap.a)?.title || overlap.a
        const titleB = overlap.titles.b || snapshot.tasks.find((task) => task.id === overlap.b)?.title || overlap.b
        return `「${titleA}」与「${titleB}」`
      })
      .join("、")
    items.push({
      id: "overlap:active",
      severity: "medium",
      tone: "warning",
      title: "疑似重复工作",
      detail: `任务 ${pairText} 标题/路径高度相似（仅作提醒，不会自动取消、合并或重分配）。`,
      target: { screen: "tasks", id: snapshot.overlaps[0].a },
    })
  }

  const offlineOwnerTasks = status.terminal
    ? []
    : snapshot.tasks.filter((task) => task.status === "claimed" && task.owner && snapshot.members.find((m) => m.id === task.owner)?.status === "offline")
  if (offlineOwnerTasks.length > 0) {
    const ownerName = (owner?: string): string => snapshot.members.find((member) => member.id === owner)?.name ?? owner ?? "?"
    items.push({
      id: "tasks:owner_offline",
      severity: "medium",
      tone: "warning",
      title: "任务负责人离线",
      detail: offlineOwnerTasks.map((task) => `「${task.title}」（${ownerName(task.owner)}）`).join("、") + " 仍处于进行中；需要管理器决定后续处理。",
      target: { screen: "tasks", id: offlineOwnerTasks[0].id },
    })
  }

  if (status.terminal) {
    const unfinished = snapshot.tasks.filter((task) => isActiveTask(task) && task.status !== "verified")
    if (unfinished.length > 0) {
      items.push({
        id: "tasks:unfinished",
        severity: "medium",
        tone: "warning",
        title: `${unfinished.length} 项任务未通过验证`,
        detail: `未验证任务：${unfinished.map((task) => `「${task.title}」（${taskStatusView(task.status, task.closure).label}）`).join("、")}。`,
        target: { screen: "tasks" },
      })
    }
    if (snapshot.manager && snapshot.resultDelivery?.deliveredAt === undefined && !snapshot.resultDelivery?.error) {
      items.push({
        id: "result:not_delivered",
        severity: "medium",
        tone: "warning",
        title: "终态结果尚未送达管理器",
        detail: "团队已到终态，但尚无送达记录；结果仍保存在团队状态中。",
        target: { screen: "goal" },
      })
    }
    if (snapshot.independentAcceptance.length === 0) {
      items.push({
        id: "acceptance:missing",
        severity: "low",
        tone: "neutral",
        title: "尚无独立验收记录",
        detail: "团队终态与成员互验不能替代独立交付验收；当前没有外部验收记录。",
        target: { screen: "acceptance" },
      })
    }
  } else {
    const awaiting = snapshot.tasks.filter((task) => task.status === "done").length
    if (awaiting > 0) {
      items.push({
        id: "tasks:awaiting_verify",
        severity: "low",
        tone: "neutral",
        title: `${awaiting} 项任务等待其他成员验证`,
        detail: "只有其他成员才能验证；未验证任务不计入已完成。",
        target: { screen: "tasks" },
      })
    }
  }

  if (!snapshot.manager) {
    items.push({
      id: "manager:absent",
      severity: "info",
      tone: "neutral",
      title: "没有关联的管理器会话",
      detail: "该团队不是通过 team_create 创建，没有管理器会话；终态结果不会回传给某个管理器会话。",
      target: { screen: "goal" },
    })
  }

  return items
    .map((item, index) => ({ item, index }))
    .sort((x, y) => SEVERITY_RANK[x.item.severity] - SEVERITY_RANK[y.item.severity] || x.index - y.index)
    .slice(0, 3)
    .map(({ item }) => item)
}

// ------------------------------------------------------------------ activity timeline

export type ActivityKind = "task" | "message" | "lock" | "verify" | "budget" | "system" | "usage" | "member"

export interface ActivityMessageRecipient {
  memberID: string
  delivery: "ok" | "failed" | "unknown"
  read: boolean
  observed: boolean
  label: string
}

export interface ActivityMessageInfo {
  label: string
  source: string
  missing: boolean
  from: string
  to: string[]
  performative: string
  text: string
  refs: string[]
  evidence?: string
  delivery: { status: "delivered" | "failed" | "partial" | "unknown"; label: string; failed: string[] }
  read: { readBy: string[]; label: string }
  recipients: ActivityMessageRecipient[]
}

export interface ActivityItem {
  key: string
  seq: number
  at: number
  kind: ActivityKind
  type: string
  title: string
  detail: string
  tone: Tone
  important: boolean
  memberID?: string
  memberIDs?: string[]
  taskIDs?: string[]
  plainText?: string
  taskID?: string
  messageID?: string
  message?: ActivityMessageInfo
  raw: PanelEvent
}

export const KNOWN_EVENT_TYPES: ReadonlySet<string> = new Set([
  "team.created",
  "team.bootstrapped",
  "team.paused",
  "team.resumed",
  "team.completed",
  "team.cancelled",
  "team.result_delivered",
  "team.result_delivery_failed",
  "team.result_delivery_deferred",
  "goal.updated",
  "task.created",
  "task.claimed",
  "task.released",
  "task.completed",
  "task.verified",
  "task.overlap_suspected",
  "message",
  "message.delivery_failed",
  "message.read",
  "message.observed",
  "message.private",
  "member.intent",
  "member.execution_failed",
  "task.handoff",
  "task.cancelled",
  "task.merged",
  "task.verify_reminder",
  "task.verify_reminder_failed",
  "task.reopened",
  "team.round_ready",
  "team.round_notice_failed",
  "team.no_active_tasks",
  "team.finalizing",
  "team.failed",
  "team.stalled",
  "acceptance.recorded",
  "usage.late_detected",
  "settlement.deadline_extended",
  "settlement.execution_event",
  "file.locked",
  "file.unlocked",
  "file.lock_transferred",
  "file.locks_cleared",
  "budget.exhausted",
  "usage.sampled",
  "usage.baseline_established",
  "usage.rollback",
  "usage.sample_failed",
  "usage.sample_recovered",
  "usage.ledger_adopted",
  "member.joined",
  "member.intent",
  "member.spawn_failed",
  "member.limit_reached",
  "member.unavailable",
  "member.recovered",
  "member.busy",
  "member.idle",
  "member.offline",
  "member.interrupted",
  "member.interrupt_failed",
  "member.resumed",
  "member.idle_wake",
  "notice.rate_limited",
  "notice.coalesced",
  "notice.deduplicated",
  "notice.delivery_failed",
  "brief.delivery_failed",
  "state.migrated",
])

export function eventKind(type: string): ActivityKind {
  if (type === "usage.sampled" || type.startsWith("usage.")) return "usage"
  if (type.startsWith("message")) return "message"
  if (type === "task.verified") return "verify"
  if (type.startsWith("task.")) return "task"
  if (type.startsWith("file.")) return "lock"
  if (type.startsWith("budget.")) return "budget"
  if (type.startsWith("member.")) return "member"
  return "system"
}

function eventTone(type: string): Tone {
  if (
    type === "budget.exhausted" ||
    type === "team.result_delivery_failed" ||
    type === "message.delivery_failed" ||
    type === "notice.delivery_failed" ||
    type === "brief.delivery_failed" ||
    type === "member.spawn_failed" ||
    type === "member.unavailable" ||
    type === "member.offline" ||
    type === "member.interrupt_failed" ||
    type === "usage.sample_failed" ||
    type === "team.cancelled"
  ) {
    return "danger"
  }
  if (
    type === "task.overlap_suspected" ||
    type === "member.limit_reached" ||
    type === "notice.rate_limited" ||
    type === "usage.rollback" ||
    type === "team.paused" ||
    type === "member.interrupted"
  ) {
    return "warning"
  }
  if (
    type === "member.joined" || type === "member.recovered" || type === "team.completed" ||
    type === "task.verified" || type === "team.result_delivered" || type === "usage.sample_recovered"
  ) {
    return "success"
  }
  if (type === "task.claimed" || type === "message" || type === "message.read" || type === "team.created" || type === "member.busy") {
    return "accent"
  }
  return "neutral"
}

/** Keep explicit links in order; refs can also be paths or other free-form text. */
export function activityTaskIDs(item: ActivityItem, snapshot: PanelSnapshot): string[] {
  const ids = new Set<string>()
  if (item.taskID) ids.add(item.taskID)
  for (const id of item.taskIDs ?? []) ids.add(id)
  for (const ref of item.message?.refs ?? []) ids.add(ref)
  return [...ids].filter((id) => snapshot.tasks.some((task) => task.id === id))
}

const MESSAGE_LABELS = new Map(Object.entries({
  message: "消息", broadcast: "广播", finding: "发现", emergency: "紧急通知", proposal: "建议",
  challenge: "质疑", handoff: "交接", request_help: "求助", offer_help: "提供帮助", share: "分享", accept: "确认",
}))

function messageInfoFor(event: PanelEvent, snapshotMessage: PanelMessage | undefined, receipts: PanelEvent[]): ActivityMessageInfo {
  const data = isRecord(event.data) ? event.data : {}
  const from = snapshotMessage?.from || toStr(data.from) || event.memberID || "发件人未记录"
  const to = [...new Set((snapshotMessage?.to ?? toStrArray(data.to)).filter(Boolean))]
  const reads = new Set(snapshotMessage?.readBy)
  const observations = new Set(snapshotMessage?.observedBy)
  const failures = new Set(snapshotMessage?.deliveries?.filter((d) => d.ok === false).map((d) => d.memberID))
  const deliveryOk = new Set(snapshotMessage?.deliveries?.filter((d) => d.ok === true).map((d) => d.memberID))
  for (const receipt of receipts) {
    const id = receipt.memberID || (isRecord(receipt.data) ? toStr(receipt.data.memberID) : "")
    if (!id) continue
    if (receipt.type === "message.read") reads.add(id)
    if (receipt.type === "message.observed") observations.add(id)
    if (receipt.type === "message.delivery_failed") failures.add(id)
  }
  // Never widen the audience based on a receipt. A failed push and a later inbox read can coexist.
  const failed = to.filter((id) => failures.has(id))
  const delivered = to.filter((id) => deliveryOk.has(id) && !failures.has(id))
  const total = to.length
  const unknown = total - delivered.length - failed.length
  const unknownLabel = unknown ? ` · ${unknown} 投递结果未知` : ""
  let delivery: ActivityMessageInfo["delivery"]
  if (failed.length > 0 && delivered.length === 0) {
    delivery = { status: "failed", label: `发送失败（${failed.join(", ")}）${unknownLabel}`, failed }
  } else if (delivered.length > 0 && delivered.length < total) {
    const failedLabel = failed.length ? ` · ${failed.length} 发送失败（${failed.join(", ")}）` : ""
    delivery = {
      status: "partial",
      label: `部分送达 ${delivered.length}/${total}${failedLabel}${unknownLabel}`,
      failed,
    }
  } else if (delivered.length > 0) {
    delivery = { status: "delivered", label: `已送达 ${total}/${total}`, failed: [] }
  } else {
    delivery = { status: "unknown", label: "投递结果未知", failed: [] }
  }
  const readBy = to.filter((id) => reads.has(id))
  const read: ActivityMessageInfo["read"] = {
    readBy,
    label: readBy.length === 0 ? "未收到已读回执" : `已读回执：${readBy.join(", ")}`,
  }
  // Per-recipient send/delivery/read state for broadcast and multi-recipient messages.
  const recipients: ActivityMessageRecipient[] = to.map((memberID) => {
    const delivery = failures.has(memberID) ? "failed" : deliveryOk.has(memberID) ? "ok" : "unknown"
    const read = reads.has(memberID)
    const observed = observations.has(memberID)
    const sent = delivery === "failed" ? "投递失败" : delivery === "ok" ? "已送达" : "投递结果未知"
    const viewed = read ? "已读" : observed ? "已返回给成员，未确认阅读" : "未收到已读回执"
    return { memberID, delivery, read, observed, label: `${sent} · ${viewed}` }
  })
  const missing = !snapshotMessage?.text.trim()
  const performative = snapshotMessage?.performative || toStr(data.performative, "message")
  const label = MESSAGE_LABELS.get(performative) ?? "消息"
  const audience = snapshotMessage?.audience
  return {
    from,
    to,
    performative,
    label: audience === "direct" ? (label === "消息" ? "私信" : `私信 · ${label}`) : audience === "team" ? `公开${label}` : label,
    source: missing ? "发送记录（当前历史中没有原文）" : "团队消息记录",
    missing,
    text: missing ? "当前历史中没有消息原文" : snapshotMessage!.text,
    refs: snapshotMessage?.refs ?? toStrArray(data.refs),
    ...(snapshotMessage?.evidence ? { evidence: snapshotMessage.evidence } : {}),
    delivery,
    read,
    recipients,
  }
}

// Older brief failures can carry raw host errors. Only render the known reason codes.
function memberFailureReason(code: unknown): string {
  switch (code) {
    case "host_unsupported": return "当前宿主不支持创建成员会话"
    case "invalid_session": return "成员会话无效"
    case "auth": return "身份验证失败"
    case "rate_limit": return "请求受到限流"
    case "model_unavailable": return "模型不可用"
    case "network": return "网络连接失败"
    case "execution_error": return "宿主执行出错"
    default: return "原因未知"
  }
}

function describeEvent(event: PanelEvent, snapshot: PanelSnapshot, receipts: PanelEvent[] = [], original?: PanelMessage): ActivityItem {
  const data = isRecord(event.data) ? event.data : {}
  const base = {
    key: `${event.teamID}:${event.seq}`,
    seq: event.seq,
    at: event.at,
    kind: eventKind(event.type),
    type: event.type,
    tone: eventTone(event.type),
    important: true,
    ...(event.memberID ? { memberID: event.memberID } : {}),
    ...(event.taskID ? { taskID: event.taskID } : {}),
    ...(event.messageID ? { messageID: event.messageID } : {}),
    raw: event,
  }
  switch (event.type) {
    case "team.created":
      return { ...base, title: "团队创建", detail: `目标：${toStr(data.objective, snapshot.goal.objective)}；成员：${toStrArray(data.members).join(", ") || snapshot.members.map((m) => m.id).join(", ")}` }
    case "team.bootstrapped":
      return { ...base, title: "共享目标已发送", detail: `${toNum(data.members, snapshot.members.length)} 名成员收到团队简报` }
    case "task.created":
      return { ...base, title: `创建任务 ${event.taskID ?? ""}`, detail: toStr(data.title, snapshot.tasks.find((t) => t.id === event.taskID)?.title ?? "") }
    case "task.claimed":
      return { ...base, title: `认领 ${event.taskID ?? ""}`, detail: `${event.memberID ?? "?"} 认领了任务` }
    case "task.completed":
      return {
        ...base,
        title: `完成 ${event.taskID ?? ""}`,
        detail: [toStr(data.summary), toStr(data.evidence) ? `证据：${toStr(data.evidence)}` : ""].filter(Boolean).join(" · ") || "已提交完成",
      }
    case "task.verified":
      return {
        ...base,
        title: `验证 ${event.taskID ?? ""}`,
        detail: `${event.memberID ?? "?"} 验证通过${toStr(data.evidence) ? ` · 证据：${toStr(data.evidence)}` : ""}`,
      }
    case "task.released":
      return { ...base, title: `释放 ${event.taskID ?? ""}`, detail: `${event.memberID ?? "?"} 放回了任务` }
    case "task.overlap_suspected": {
      const overlaps = Array.isArray(data.overlaps) ? data.overlaps : []
      const pairs = overlaps
        .filter(isRecord)
        .map((o) => `${toStr(o.a)} ↔ ${toStr(o.b)}`)
        .join("、")
      return { ...base, title: "疑似重复任务（启发式）", detail: `${pairs || "任务标题相似"}；仅作提醒，未合并、未取消、未重分配` }
    }
    case "message": {
      const message = messageInfoFor(event, original, receipts)
      return {
        ...base,
        memberID: message.from,
        title: `${message.from} → ${message.to.join("、")} · ${message.label}`,
        detail: message.text,
        message,
      }
    }
    case "file.locked":
      return { ...base, title: `协作锁 · 锁定 ${toStr(data.path)}`, detail: `${event.memberID ?? "?"} 锁定${toStr(data.note) ? `（${toStr(data.note)}）` : ""}` }
    case "file.unlocked":
      return { ...base, title: `协作锁 · 释放 ${toStr(data.path)}`, detail: `${event.memberID ?? "?"} 释放${toStr(data.reason) ? `（${toStr(data.reason)}）` : ""}` }
    case "file.lock_transferred":
      return { ...base, title: `协作锁 · 转移 ${toStr(data.path)}`, detail: `${toStr(data.from)} → ${toStr(data.to)}` }
    case "file.locks_cleared":
      return { ...base, title: "协作锁 · 全部清理", detail: `${toStrArray(data.paths).join(", ")}（${toStr(data.reason)}）` }
    case "budget.exhausted": {
      const cap = memberBudget(snapshot.budget, snapshot.members)
      const usage = cap.memberTokenBudget
        ? `最高单人新用量 ${formatInt(toNum(data.memberTokensUsed, cap.memberTokensUsed ?? 0))} / ${formatInt(cap.memberTokenBudget)}`
        : `tokens ${formatInt(toNum(data.tokensObserved, snapshot.budget.tokensObserved))} / ${formatInt(toNum(data.tokenBudget, snapshot.budget.tokenBudget))}`
      return {
        ...base,
        title: "预算耗尽",
        detail: `${toStr(data.reason, snapshot.reason ?? "")} · ${usage} · 触发 ${toStr(data.trigger, "unknown")}`,
      }
    }
    case "usage.sampled": {
      const members = Array.isArray(data.members) ? data.members : []
      const teamTotal = formatInt(toNum(data.teamTokensObserved)) +
        (snapshot.budget.memberTokenBudget ? "（含缓存读取）" : ` / ${formatInt(toNum(data.tokenBudget))}`)
      const deltas = members
        .filter(isRecord)
        .map((m) => `${toStr(m.memberID)} +${formatInt(toNum(m.delta))}`)
        .join("，")
      return {
        ...base,
        kind: "usage",
        important: false,
        title: "用量采样",
        detail: `来源 ${toStr(data.source, "?")} · 本次增量 ${formatInt(toNum(data.totalDelta))} · 团队累计 ${teamTotal}${deltas ? ` · ${deltas}` : ""}`,
      }
    }
    case "usage.baseline_established":
      return { ...base, kind: "usage", important: false, title: "建立用量基线", detail: `${event.memberID ?? "?"} baseline=${formatInt(toNum(data.baseline))}` }
    case "usage.rollback":
      return { ...base, title: "用量回退（未扣减）", detail: `${event.memberID ?? "?"} 观测值下降：${formatInt(toNum(data.observed))} < ${formatInt(toNum(data.lastObserved))}，账本保持高水位` }
    case "usage.sample_failed":
      return { ...base, title: "用量采样失败", detail: `${event.memberID ?? "?"}：${toStr(data.error, "未知错误")}（账本保持不变）` }
    case "usage.sample_recovered":
      return { ...base, title: "用量采样恢复", detail: `${event.memberID ?? "?"} 恢复读取` }
    case "usage.ledger_adopted":
      return { ...base, kind: "usage", important: false, title: "账本迁移", detail: `旧累计 ${formatInt(toNum(data.legacyObserved))} 保留为 legacyObserved` }
    case "member.joined": {
      // A live join can precede the refreshed roster. Use the event's count for historical rows.
      const name = toStr(data.name).trim() || snapshot.members.find((m) => m.id === event.memberID)?.name || event.memberID || "新成员"
      const count = toNum(data.members)
      return { ...base, title: `${name} 加入了团队`, detail: count > 0 ? `加入后共有 ${count} 名成员` : "团队已增加一名成员" }
    }
    case "member.spawn_failed":
      return { ...base, title: `扩员失败：${memberFailureReason(data.reason)}`, detail: "任务已保留，现有成员仍可认领。" }
    case "member.limit_reached": {
      const limit = toNum(data.maxMembers)
      const requested = toNum(data.requested)
      return {
        ...base,
        title: `所需人数超过团队上限${limit > 0 ? `（${limit} 人）` : ""}`,
        detail: `${requested > 0 ? `本次需要 ${requested} 个名额。` : ""}离线和暂不可用的成员也占用名额，任务已保留。`,
      }
    }
    case "brief.delivery_failed":
      return { ...base, title: "团队简报发送失败", detail: memberFailureReason(data.error) }
    case "member.unavailable":
      return { ...base, title: "成员暂不可用", detail: memberFailureReason(data.kind) }
    case "member.recovered":
      return { ...base, title: "成员已恢复", detail: "成员会话已恢复运行。" }
    case "member.busy":
      return { ...base, title: `${event.memberID ?? "?"} 开始工作`, detail: toStr(data.reason) }
    case "member.idle":
      return { ...base, title: `${event.memberID ?? "?"} 空闲`, detail: toStr(data.reason) }
    case "member.offline":
      return { ...base, title: `${event.memberID ?? "?"} 离线`, detail: toStr(data.reason) }
    case "member.interrupted":
      return { ...base, title: `${event.memberID ?? "?"} 被中断`, detail: toStr(data.why) }
    case "member.resumed":
      return { ...base, title: `${event.memberID ?? "?"} 恢复`, detail: "" }
    case "member.idle_wake":
      return { ...base, title: `${event.memberID ?? "?"} 空闲唤醒`, detail: `待认领：${toStrArray(data.openTasks).join(", ") || "无"}；未读：${toStrArray(data.unread).join(", ") || "无"}` }
    case "team.completed":
      return { ...base, title: "团队完成", detail: `全部 ${toNum(data.tasks, snapshot.tasks.length)} 项任务已验证 · reward ${toNum(data.reward, snapshot.reward ?? 0)}` }
    case "team.cancelled":
      return { ...base, title: "团队取消", detail: `${toStr(data.reason)} · actor ${toStr(data.actor, "user")}` }
    case "team.paused":
      return { ...base, title: "团队暂停", detail: toStr(data.reason) }
    case "team.resumed":
      return { ...base, title: "团队恢复", detail: `actor ${toStr(data.actor, "user")}` }
    case "goal.updated":
      return { ...base, title: "目标更新", detail: `v${toNum(data.version)} · actor ${toStr(data.actor, "user")}` }
    case "team.result_delivered":
      return {
        ...base,
        title: "终态结果已送达",
        detail: `状态 ${toStr(data.status, snapshot.status)} · reward ${data.reward === null || data.reward === undefined ? "—" : String(data.reward)}${toStr(data.idempotencyKey) ? ` · 幂等键 ${toStr(data.idempotencyKey)}` : ""}`,
      }
    case "team.result_delivery_failed":
      return { ...base, title: "终态结果投递失败", detail: toStr(data.error, "未知错误") }
    case "team.result_delivery_deferred":
      return { ...base, title: "终态结果投递延后", detail: `原因 ${toStr(data.reason, "?")} · 持有者 ${toStr(data.holder, "—")}` }
    case "notice.rate_limited":
      return { ...base, title: "通知限流", detail: `${event.memberID ?? "?"} · ${toStr(data.reason)}` }
    case "notice.coalesced":
      return { ...base, title: "通知合并", detail: `${event.memberID ?? "?"} 合并 ${toNum(data.count)} 条通知` }
    case "notice.deduplicated":
      return { ...base, title: "通知去重", detail: `${event.memberID ?? "?"} · ${toStr(data.reason)}` }
    case "notice.delivery_failed":
      return { ...base, title: "通知投递失败", detail: `${event.memberID ?? "?"}：${toStr(data.error, "未知错误")}` }
    default:
      return { ...base, title: "团队活动记录", detail: "" }
  }
}

function activityHistory(snapshot: PanelSnapshot, events: PanelEvent[]) {
  const sorted = orderedTeamEvents(snapshot, events)
  const originals = new Map((snapshot.recentMessages ?? []).filter((m) => m.id).map((m) => [m.id, m]))
  const sends = new Map<string, PanelEvent>()
  const receipts = new Map<string, PanelEvent[]>()
  const items: ActivityItem[] = []
  for (const event of sorted) {
    if (event.type === "message.private") continue
    const id = event.messageID || (isRecord(event.data) ? toStr(event.data.messageID) : "")
    if (event.type === "message.read" || event.type === "message.observed" || event.type === "message.delivery_failed") {
      if (!id) continue
      const group = receipts.get(id) ?? []
      group.push(event)
      receipts.set(id, group)
    } else if (event.type === "message" && id) {
      if (!sends.has(id)) sends.set(id, { ...event, messageID: id })
    } else {
      items.push(describeEvent(event, snapshot))
    }
  }
  // A bounded event window can omit the send. Use only the session-scoped snapshot to
  // restore bodies. Message sequence numbers and event sequence numbers are unrelated.
  for (const [messageID, message] of originals) {
    if (!sends.has(messageID)) sends.set(messageID, {
      teamID: snapshot.teamID, seq: 0, at: message.at, type: "message", messageID, memberID: message.from,
    })
  }
  for (const [id, event] of sends) {
    const item = describeEvent(event, snapshot, receipts.get(id), originals.get(id))
    item.key = `${snapshot.teamID}:message:${id}`
    items.push(item)
  }
  items.sort((a, b) => a.seq - b.seq || a.at - b.at)
  const missingMessages = items.filter((item) => item.message?.missing).length + [...receipts.keys()].filter((id) => !sends.has(id)).length
  return { items: groupActivities(items, snapshot), missingMessages }
}

export function buildActivityItems(snapshot: PanelSnapshot, events: PanelEvent[]): ActivityItem[] {
  return activityHistory(snapshot, events).items
}

/** Events worth surfacing in the home screen's short "最近活动" list (progress and collaboration). */
const HOME_ACTIVITY_TYPES: ReadonlySet<string> = new Set([
  "team.created",
  "team.bootstrapped",
  "team.completed",
  "team.cancelled",
  "team.paused",
  "team.resumed",
  "team.result_delivered",
  "team.result_delivery_failed",
  "member.joined",
  "member.spawn_failed",
  "member.limit_reached",
  "brief.delivery_failed",
  "goal.updated",
  "task.created",
  "task.claimed",
  "task.released",
  "task.completed",
  "task.verified",
  "message",
  "budget.exhausted",
])

export function isHomeActivity(item: ActivityItem): boolean {
  return HOME_ACTIVITY_TYPES.has(item.type)
}

const MESSAGE_VERBS: Record<string, string> = {
  handoff: "交接给",
  broadcast: "通知",
  finding: "反馈给",
  question: "询问",
  answer: "回复",
  request: "请求",
  message: "发给",
}

/**
 * Natural-language one-line summary for default surfaces. Raw technical titles/details stay on
 * `ActivityItem` and are shown only when a row is expanded or in the full activity screen.
 */
export function activityPlainText(item: ActivityItem, snapshot: PanelSnapshot): string {
  if (item.plainText) return item.plainText
  const nameOf = (id: string | undefined, fallback = "系统"): string => {
    if (!id) return fallback
    if (id === "user") return "用户"
    return snapshot.members.find((member) => member.id === id)?.name ?? id
  }
  const taskOf = (id: string | undefined): string => {
    if (!id) return ""
    return snapshot.tasks.find((task) => task.id === id)?.title ?? `任务 ${id}`
  }
  const clip = (text: string, max: number): string => {
    const clean = text.replace(/\s+/g, " ").trim()
    if (!clean) return ""
    return clean.length > max ? `${clean.slice(0, Math.max(1, max - 1))}…` : clean
  }
  // Default surfaces use natural language: raw task ids like "t3" stay in expanded details.
  const plainBody = (text: string): string =>
    text.replace(/[ \t]*(?<![A-Za-z0-9])t\d+(?![A-Za-z0-9])[ \t]*/gi, "对应任务")
  const data = isRecord(item.raw.data) ? item.raw.data : {}
  const actor = nameOf(item.memberID)
  switch (item.type) {
    case "team.created":
      return "团队已创建"
    case "team.bootstrapped":
      return "团队目标已同步给成员"
    case "team.completed":
      return "团队完成了全部任务"
    case "team.cancelled":
      return "团队已取消"
    case "team.paused":
      return "团队已暂停"
    case "team.resumed":
      return "团队已恢复"
    case "team.result_delivered":
      return "结果已送达管理者会话"
    case "team.result_delivery_failed":
      return "结果投递失败"
    case "team.result_delivery_deferred":
      return "结果投递稍后进行"
    case "goal.updated":
      return "团队目标已更新"
    case "task.created":
      return `${actor} 创建任务「${clip(toStr(data.title, taskOf(item.taskID)), 26)}」`
    case "task.claimed":
      return `${actor} 认领了「${clip(taskOf(item.taskID), 26)}」`
    case "task.completed":
      return `${actor} 完成了「${clip(taskOf(item.taskID), 26)}」`
    case "task.verified":
      return `${actor} 验证了「${clip(taskOf(item.taskID), 26)}」`
    case "task.released":
      return `${actor} 放回了「${clip(taskOf(item.taskID), 26)}」`
    case "task.overlap_suspected": {
      const overlaps = Array.isArray(data.overlaps) ? data.overlaps.filter(isRecord) : []
      const first = overlaps[0]
      if (first) {
        const titles = isRecord(first.titles) ? first.titles : {}
        const titleA = toStr(titles.a, taskOf(toStr(first.a)))
        const titleB = toStr(titles.b, taskOf(toStr(first.b)))
        return `「${clip(titleA, 18)}」与「${clip(titleB, 18)}」可能重复（仅提醒）`
      }
      return "发现可能重复的任务（仅提醒）"
    }
    case "message": {
      const message = item.message
      if (!message) return "发送了一条消息"
      const verb = Object.hasOwn(MESSAGE_VERBS, message.performative) ? MESSAGE_VERBS[message.performative] : "发给"
      const toNames = message.to.map((id) => nameOf(id)).join("、") || "未记录的收件人"
      const body = clip(plainBody(message.text), 64)
      return `${nameOf(message.from)} ${verb} ${toNames}${body ? `：${body}` : ""}`
    }
    case "file.locked":
      return `${actor} 开始处理 ${toStr(data.path, "工作文件")}`
    case "file.unlocked":
      return `${actor} 释放了 ${toStr(data.path, "工作文件")}`
    case "file.lock_transferred":
      return `${nameOf(toStr(data.from))} 把 ${toStr(data.path, "工作文件")} 交给了 ${nameOf(toStr(data.to))}`
    case "file.locks_cleared":
      return "工作文件占用已清理"
    case "budget.exhausted":
      return "团队预算已耗尽"
    case "usage.sampled":
      return "记录了一次用量变化"
    case "usage.baseline_established":
      return "开始记录用量"
    case "usage.rollback":
      return "用量读数回退，累计保持不变"
    case "usage.sample_failed":
      return "用量读取失败"
    case "usage.sample_recovered":
      return "用量读取恢复"
    case "usage.ledger_adopted":
      return "用量记录已迁移"
    case "member.busy":
      return `${actor} 开始工作`
    case "member.idle":
      return `${actor} 空闲下来`
    case "member.offline":
      return `${actor} 离线`
    case "member.unavailable":
      return `${actor} 暂不可用`
    case "member.recovered":
      return `${actor} 已恢复运行`
    case "member.interrupted":
      return `${actor} 被中断`
    case "member.resumed":
      return `${actor} 恢复工作`
    case "member.idle_wake":
      return `${actor} 被唤醒查看待办`
    case "notice.rate_limited":
      return "通知发送稍作等待"
    case "notice.coalesced":
      return "多条通知合并发送"
    case "notice.deduplicated":
      return "重复通知已合并"
    case "notice.delivery_failed":
      return "通知发送失败"
    case "brief.delivery_failed":
      return item.memberID ? `向 ${actor} 发送团队简报失败：${item.detail}` : `${item.title}：${item.detail}`
    case "state.migrated":
      return "团队状态已迁移"
    default:
      return item.title || item.type
  }
}

export interface ActivityFilter {
  memberID?: string
  taskID?: string
  kind?: ActivityKind | "all"
  type?: string
  showUsageSamples?: boolean
}

export interface ActivityView {
  items: ActivityItem[]
  missingMessages: number
  allCount: number
  hiddenUsageSamples: number
  members: Array<{ id: string; name: string }>
  kinds: Array<{ kind: ActivityKind | "all"; label: string }>
}

const KIND_LABELS: Array<{ kind: ActivityKind | "all"; label: string }> = [
  { kind: "all", label: "全部" },
  { kind: "task", label: "任务" },
  { kind: "verify", label: "验证" },
  { kind: "message", label: "消息" },
  { kind: "lock", label: "文件占用" },
  { kind: "budget", label: "预算" },
  { kind: "member", label: "成员" },
  { kind: "system", label: "系统" },
  { kind: "usage", label: "用量采样" },
]

export function buildActivity(snapshot: PanelSnapshot, events: PanelEvent[], filter: ActivityFilter = {}): ActivityView {
  const { items: all, missingMessages } = activityHistory(snapshot, events)
  const usageSamples = all.filter((item) => item.type === "usage.sampled")
  const visible = all.filter((item) => {
    if (item.type === "usage.sampled" && !filter.showUsageSamples) return false
    if (filter.kind && filter.kind !== "all" && item.kind !== filter.kind) return false
    if (filter.type && item.type !== filter.type) return false
    if (filter.memberID && item.memberID !== filter.memberID && !item.memberIDs?.includes(filter.memberID)) {
      // A member's activity includes messages they sent or received, not just events they authored.
      const participated = item.message
        ? item.message.from === filter.memberID || item.message.to.includes(filter.memberID)
        : false
      if (!participated) return false
    }
    if (filter.taskID && item.taskID !== filter.taskID) {
      if (!activityTaskIDs(item, snapshot).includes(filter.taskID)) return false
    }
    return true
  })
  return {
    items: visible,
    missingMessages,
    allCount: all.length,
    hiddenUsageSamples: filter.showUsageSamples ? 0 : usageSamples.length,
    members: snapshot.members.map((m) => ({ id: m.id, name: m.name })),
    kinds: KIND_LABELS,
  }
}

// ------------------------------------------------------------------ results

export interface ResultView {
  teamExecution: {
    status: string
    statusLabel: string
    statusTone: Tone
    terminal: boolean
    reason?: string
    reward?: number
    rewardLabel: string
    verifiedTasks: number
    /** done + verified among active tasks (merged/revoked tasks never count). */
    submittedTasks: number
    totalTasks: number
    cancelledTasks: number
    mergedTasks: number
    unfinished: Array<{ id: string; title: string; status: string; statusLabel: string; owner?: string }>
    delivery: {
      state: "delivered" | "failed" | "pending" | "not_applicable"
      label: string
      at?: number
      error?: string
      idempotencyKey?: string
      historyCount: number
    }
    terminalKey: string
  }
  deliverables: {
    status: "none" | "passed" | "failed" | "insufficient" | "mixed"
    label: string
    records: Array<PanelAcceptanceRecord & { statusLabel: string; statusTone: Tone }>
    passed: number
    failed: number
    insufficient: number
    total: number
    note: string
  }
  resource: MemberBudget & {
    tokensObserved: number
    tokenBudget: number
    messagesSpent: number
    maxMessages: number
    messages: number
    readReceipts: number
    fileLocks: number
    events: number
    overlaps: number
    totals: BudgetView["totals"]
    breakdown: BudgetView["breakdown"]
  }
  /** True when the team-execution verdict and the independent-delivery verdict disagree. */
  conclusionsDiffer: boolean
  /** Plain-language terminal summary (deliverable verdict first, then how the team ended); null while active. */
  conclusion: string | null
  summaryText: string
}

/** Builds the one-sentence terminal conclusion from real state only (never from templates alone). */
export function buildConclusionText(
  snapshot: PanelSnapshot,
  deliverables: Pick<ResultView["deliverables"], "status">,
): string | null {
  if (!isTerminalStatus(snapshot.status)) return null
  const active = snapshot.tasks.filter(isActiveTask)
  const verified = active.filter((task) => task.status === "verified").length
  const pending = active.length - verified
  const delivery =
    deliverables.status === "passed"
      ? "交付物已通过独立验收"
      : deliverables.status === "failed"
        ? "交付物未通过独立验收"
        : deliverables.status === "mixed"
          ? "交付物只有部分通过独立验收"
          : deliverables.status === "insufficient"
            ? "交付物验收证据不足"
            : "尚无独立验收记录"
  let execution: string
  if (snapshot.status === "completed") {
    execution = pending > 0 ? `团队已结束，仍有 ${pending} 项任务未完成互验` : "团队已完成全部互验"
  } else if (snapshot.status === "budget_exhausted") {
    execution = pending > 0 ? `预算耗尽时，团队还有 ${pending} 项任务未完成互验` : "团队因预算耗尽结束"
  } else if (snapshot.status === "cancelled") {
    execution = "团队已取消"
  } else if (snapshot.status === "failed") {
    execution = snapshot.reason ? `团队执行失败（${snapshot.reason}）` : "团队执行失败"
  } else {
    execution = `团队${statusView(snapshot.status).label}`
  }
  return `${delivery}；${execution}。`
}

export function buildResultView(snapshot: PanelSnapshot, events: PanelEvent[] = []): ResultView {
  const status = statusView(snapshot.status)
  const budget = buildBudget(snapshot, events)
  const activeTasks = snapshot.tasks.filter(isActiveTask)
  const unfinished = activeTasks
    .filter((task) => task.status !== "verified")
    .map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      statusLabel: taskStatusView(task.status, task.closure).label,
      ...(task.owner ? { owner: task.owner } : {}),
    }))
  const deliveredHistory = events.filter((event) => event.type === "team.result_delivered")
  const deliveryRaw = snapshot.resultDelivery
  let delivery: ResultView["teamExecution"]["delivery"]
  if (!snapshot.manager) {
    delivery = {
      state: "not_applicable",
      label: "无管理器会话（旧版 / RPC 团队），不回传终态结果",
      historyCount: deliveredHistory.length,
    }
  } else if (deliveryRaw?.error || snapshot.manager.resultDeliveryError) {
    delivery = {
      state: "failed",
      label: "结果投递失败",
      error: deliveryRaw?.error ?? snapshot.manager.resultDeliveryError,
      ...(deliveryRaw?.idempotencyKey ? { idempotencyKey: deliveryRaw.idempotencyKey } : {}),
      historyCount: deliveredHistory.length,
    }
  } else if (deliveryRaw?.deliveredAt !== undefined || snapshot.manager.resultDeliveredAt !== undefined) {
    const at = deliveryRaw?.deliveredAt ?? snapshot.manager.resultDeliveredAt
    delivery = {
      state: "delivered",
      label: `结果已送达管理器会话（${formatClock(at ?? 0)}）`,
      ...(at !== undefined ? { at } : {}),
      ...(deliveryRaw?.idempotencyKey ? { idempotencyKey: deliveryRaw.idempotencyKey } : {}),
      historyCount: Math.max(deliveredHistory.length, 1),
    }
  } else if (status.terminal) {
    delivery = {
      state: "pending",
      label: "团队已到终态，但结果尚未送达管理器",
      ...(deliveryRaw?.idempotencyKey ? { idempotencyKey: deliveryRaw.idempotencyKey } : {}),
      historyCount: deliveredHistory.length,
    }
  } else {
    delivery = { state: "pending", label: "尚未到终态，不会回传结果", historyCount: deliveredHistory.length }
  }

  const records = snapshot.independentAcceptance.map((record) => {
    const meta =
      record.status === "passed"
        ? { statusLabel: "通过", statusTone: "success" as Tone }
        : record.status === "failed"
          ? { statusLabel: "未通过", statusTone: "danger" as Tone }
          : { statusLabel: "证据不足", statusTone: "warning" as Tone }
    return { ...record, ...meta }
  })
  const passed = records.filter((r) => r.status === "passed").length
  const failed = records.filter((r) => r.status === "failed").length
  const insufficient = records.filter((r) => r.status === "insufficient").length
  const total = records.length
  let deliverableStatus: ResultView["deliverables"]["status"]
  let deliverableLabel: string
  if (total === 0) {
    deliverableStatus = "none"
    deliverableLabel = "尚无独立验收记录"
  } else if (failed > 0 && passed === 0 && insufficient === 0) {
    deliverableStatus = "failed"
    deliverableLabel = `独立验收未通过（${failed}/${total} 未通过）`
  } else if (failed > 0 || insufficient > 0) {
    deliverableStatus = "mixed"
    deliverableLabel = `独立验收部分通过：通过 ${passed} · 未通过 ${failed} · 证据不足 ${insufficient}（共 ${total}）`
  } else {
    deliverableStatus = "passed"
    deliverableLabel = `独立验收通过 ${passed}/${total}`
  }
  const teamSucceeded = snapshot.status === "completed" && snapshot.reward === 1
  const deliverablePassed = deliverableStatus === "passed"
  const conclusionsDiffer = status.terminal && teamSucceeded !== deliverablePassed

  const readReceipts = snapshot.recentMessages.reduce((sum, message) => sum + message.readBy.length, 0)
  const resource: ResultView["resource"] = {
    ...memberBudget(snapshot.budget, snapshot.members),
    tokensObserved: snapshot.budget.tokensObserved,
    tokenBudget: budget.tokenBudget,
    messagesSpent: snapshot.budget.messagesSpent,
    maxMessages: snapshot.budget.maxMessages,
    messages: snapshot.recentMessages.length,
    readReceipts,
    fileLocks: snapshot.fileLocks.length,
    events: Math.max(snapshot.eventSeq, events.length),
    overlaps: snapshot.overlaps.length,
    totals: budget.totals,
    breakdown: budget.breakdown,
  }
  const result: ResultView = {
    teamExecution: {
      status: snapshot.status,
      statusLabel: status.label,
      statusTone: status.tone,
      terminal: status.terminal,
      ...(snapshot.reason ? { reason: snapshot.reason } : {}),
      ...(snapshot.reward !== undefined ? { reward: snapshot.reward } : {}),
      rewardLabel: snapshot.reward === undefined ? "—" : String(snapshot.reward),
      verifiedTasks: activeTasks.filter((task) => task.status === "verified").length,
      submittedTasks: activeTasks.filter((task) => task.status === "done" || task.status === "verified").length,
      totalTasks: activeTasks.length,
      cancelledTasks: snapshot.tasks.length - activeTasks.length,
      mergedTasks: snapshot.tasks.filter(isMergedTask).length,
      unfinished,
      delivery,
      terminalKey: status.terminal ? `${snapshot.teamID}:terminal:${snapshot.status}` : "",
    },
    deliverables: {
      status: deliverableStatus,
      label: deliverableLabel,
      records,
      passed,
      failed,
      insufficient,
      total,
      note:
        total === 0
          ? "Harmes 未记录独立验收；团队状态与成员互验都不能替代独立交付验收。"
          : "独立验收记录来自外部验收器；与团队执行结论分开展示，二者可以不同。",
    },
    resource,
    conclusionsDiffer,
    conclusion: buildConclusionText(snapshot, { status: deliverableStatus }),
    summaryText: "",
  }
  result.summaryText = buildCopySummary(snapshot, result)
  return result
}

/** Redacts anything that looks like a credential before a summary can be copied or shared. */
export function redactSummary(text: string): string {
  return text
    .replace(/\b(?:sk|pk|rk|ghp|gho|github_pat|xoxb|xoxp)[-_A-Za-z0-9]{8,}\b/g, "[已脱敏]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [已脱敏]")
    .replace(/\b(api[_-]?key|token|secret|password|authorization)\s*[:=]\s*\S+/gi, "$1=[已脱敏]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, "[已脱敏]")
}

export function buildCopySummary(snapshot: PanelSnapshot, result: ResultView): string {
  const budget = buildBudget(snapshot)
  const lines: string[] = []
  lines.push(`Harmes 团队摘要 · ${snapshot.teamID}`)
  lines.push(`目标：${snapshot.goal.objective || "（未填写）"}`)
  lines.push(
    `团队执行：${result.teamExecution.statusLabel}${snapshot.reason ? `（${snapshot.reason}）` : ""} · reward ${result.teamExecution.rewardLabel} · 已验证任务 ${result.teamExecution.verifiedTasks}/${result.teamExecution.totalTasks}`,
  )
  if (result.teamExecution.unfinished.length > 0) {
    lines.push(`未完成：${result.teamExecution.unfinished.map((task) => `${task.id}（${task.statusLabel}）`).join("、")}`)
  }
  lines.push(`独立交付验收：${result.deliverables.label}`)
  if (result.conclusion) lines.push(`结论：${result.conclusion}`)
  if (result.teamExecution.cancelledTasks > 0) {
    lines.push(`已合并/已撤销：${result.teamExecution.cancelledTasks} 项（不计入进度）`)
  }
  const tokenSummary = budget.memberTokenBudget
    ? `最高单人新用量 / 每人上限 ${formatInt(budget.memberTokensUsed ?? 0)} / ${formatInt(budget.memberTokenBudget)}（${budget.percentLabel}，不扣缓存读取）· 全队总量 ${formatInt(budget.tokensObserved)}（含缓存读取）`
    : `tokens ${formatInt(budget.tokensObserved)} / ${formatInt(budget.tokenBudget)}（${budget.percentLabel}）`
  lines.push(`资源：${tokenSummary}· 消息 ${formatInt(snapshot.budget.messagesSpent)} / ${formatInt(snapshot.budget.maxMessages)}`)
  if (budget.breakdown.hasDetail) {
    lines.push(
      `用量拆分：总处理 ${formatInt(budget.totals.processed)} · 生成 ${formatInt(budget.totals.generated)}（输出 ${formatInt(budget.totals.output)} · 推理 ${formatInt(budget.totals.reasoning)}）· 缓存读取 ${formatInt(budget.totals.cacheRead)}（${formatPercent(budget.breakdown.cacheReadShare ?? 0)}）· 输入 ${formatInt(budget.totals.input)} · 缓存写入 ${formatInt(budget.totals.cacheWrite)}`,
    )
  } else {
    lines.push("用量拆分：暂无拆分")
  }
  if (budget.totals.cost) {
    lines.push(`金额：${budget.totals.cost.amount} ${budget.totals.cost.currency}${budget.totals.cost.source ? `（来源：${budget.totals.cost.source}）` : ""}`)
  }
  lines.push(`结果投递：${result.teamExecution.delivery.label}`)
  if (snapshot.overlaps.length > 0) {
    lines.push(`疑似重复任务（启发式提醒）：${snapshot.overlaps.map((o) => `${o.a} ↔ ${o.b}`).join("、")}`)
  }
  lines.push("（本摘要由面板生成，不含 API Key、鉴权头、系统提示词或隐藏推理。）")
  return redactSummary(lines.join("\n"))
}

// ------------------------------------------------------------------ overview + aggregate view

export interface OverviewView {
  teamID: string
  objective: string
  acceptance: string[]
  constraints: string[]
  status: string
  statusLabel: string
  statusTone: Tone
  terminal: boolean
  reason?: string
  reward?: number
  managerSession?: string
  managerModel?: string
  eventSeq: number
  updatedAt: number
  attention: AttentionItem[]
  members: MemberView[]
  tasks: TasksView["counts"]
  budget: BudgetView
  overlaps: TaskOverlap[]
  diagnostics: Diagnostic[]
  recent: ActivityItem[]
  terminalKey: string
}

export function buildOverview(snapshot: PanelSnapshot, events: PanelEvent[] = []): OverviewView {
  const status = statusView(snapshot.status)
  const activity = buildActivity(snapshot, events, { showUsageSamples: false })
  return {
    teamID: snapshot.teamID,
    objective: snapshot.goal.objective,
    acceptance: snapshot.goal.acceptance,
    constraints: snapshot.goal.constraints,
    status: snapshot.status,
    statusLabel: status.label,
    statusTone: status.tone,
    terminal: status.terminal,
    ...(snapshot.reason ? { reason: snapshot.reason } : {}),
    ...(snapshot.reward !== undefined ? { reward: snapshot.reward } : {}),
    ...(snapshot.manager ? { managerSession: snapshot.manager.sessionID } : {}),
    ...(snapshot.manager?.model !== undefined ? { managerModel: formatModel(snapshot.manager.model) } : {}),
    eventSeq: snapshot.eventSeq,
    updatedAt: snapshot.updatedAt,
    attention: buildAttention(snapshot, events),
    members: buildMembers(snapshot),
    tasks: buildTasks(snapshot).counts,
    budget: buildBudget(snapshot, events),
    overlaps: snapshot.overlaps,
    diagnostics: diagnose(snapshot, events),
    recent: activity.items.filter(isHomeActivity).slice(-6),
    terminalKey: status.terminal ? `${snapshot.teamID}:terminal:${snapshot.status}` : "",
  }
}

export interface PanelView {
  overview: OverviewView
  tasks: TasksView
  activity: ActivityView
  result: ResultView
  analysis: RunAnalysisView
}

export function buildPanelView(
  snapshot: PanelSnapshot,
  events: PanelEvent[] = [],
  activityFilter: ActivityFilter = {},
): PanelView {
  return {
    overview: buildOverview(snapshot, events),
    tasks: buildTasks(snapshot),
    activity: buildActivity(snapshot, events, activityFilter),
    result: buildResultView(snapshot, events),
    analysis: buildRunAnalysis(snapshot, events),
  }
}

// ------------------------------------------------------------------ run analysis (usage & collaboration)

/**
 * Team run-cost analysis built only from the existing snapshot + events.
 * Exact numbers come from the snapshot ledger and usage samples; anything the event stream does
 * not contain (per-request model calls, file reads, team_observe calls, test commands) is marked
 * unavailable with a collection suggestion instead of being fabricated.
 */

export type RunAnalysisStatus = "measured" | "estimated" | "unavailable" | "not_applicable"

export interface RunAnalysisPart {
  key: keyof TokenBreakdown
  label: string
  value: number
  share: number
}

export interface RunAnalysisTotals extends MemberBudget {
  status: "measured" | "unavailable"
  tokensObserved: number
  lateTokens: number | null
  lifetimeTokens: number | null
  tokenBudget: number
  budgetRatio: number | null
  input: number | null
  output: number | null
  reasoning: number | null
  cacheRead: number | null
  cacheWrite: number | null
  /** output + reasoning (undefined when no breakdown). */
  generated: number | null
  breakdownSum: number | null
  /** Ledger minus the breakdown; negative when the parts exceed the ledger. */
  uncovered: number | null
  cacheReadShare: number | null
  hasBreakdown: boolean
  parts: RunAnalysisPart[]
  note: string
}

export interface RunAnalysisMember {
  id: string
  name: string
  role: string
  status: RunAnalysisStatus
  tokensObserved: number | null
  newTokens?: number
  share: number | null
  breakdown: TokenBreakdown | null
  breakdownSource: "snapshot" | "usage_events" | null
  note: string
}

export type RunAnalysisPhaseKey = "understanding" | "exploration" | "implementation" | "testing" | "verification"

export interface RunAnalysisPhase {
  key: RunAnalysisPhaseKey
  label: string
  status: RunAnalysisStatus
  startAt: number | null
  endAt: number | null
  durationMs: number | null
  startAnchor: string
  endAnchor: string
  tokens: number | null
  share: number | null
  eventCount: number
  note: string
}

export interface RunAnalysisMetric {
  key: string
  label: string
  status: RunAnalysisStatus
  tokens: number | null
  durationMs: number | null
  steps: number | null
  value: string
  note: string
}

export interface RunAnalysisStep {
  seq: number
  at: number
  type: string
  text: string
  tokens: number | null
}

export interface RunAnalysisExhaustion {
  status: RunAnalysisStatus
  at: number | null
  steps: RunAnalysisStep[]
  tokens: number | null
  note: string
}

export interface RunAnalysisOperation {
  key: string
  label: string
  status: RunAnalysisStatus
  count: number | null
  tokens: number | null
  detail: string
  suggestion: string | null
}

export interface RunAnalysisEfficiency {
  status: RunAnalysisStatus
  sampledTokens: number
  withActivityTokens: number | null
  withoutActivityTokens: number | null
  withoutActivityWindows: number | null
  activityShare: number | null
  /** Ledger minus sampled usage. Negative when samples exceed the ledger. */
  ledgerGap: number
  basis: string
}

export interface RunAnalysisCoverage {
  eventCount: number
  usageSampleEvents: number
  usagePoints: number
  firstSeq: number | null
  lastSeq: number | null
  snapshotEventSeq: number
  partialHistory: boolean
  note: string
}

export interface RunAnalysisUnavailable {
  key: string
  label: string
  reason: string
}

export interface RunTaskVerification {
  taskID: string | null
  title: string | null
  completedBy: string | null
  verifiedBy: string | null
  status: "verified" | "unverified" | "reopened" | "cancelled" | "merged" | "incomplete"
  durationMs: number | null
}

export interface RunAnalysisView {
  teamID: string
  status: string
  terminal: boolean
  totals: RunAnalysisTotals
  members: RunAnalysisMember[]
  phases: RunAnalysisPhase[]
  metrics: {
    firstCodeModification: RunAnalysisMetric
    completionToVerification: RunAnalysisMetric
  }
  taskVerifications: RunTaskVerification[]
  beforeExhaustion: RunAnalysisExhaustion
  operations: RunAnalysisOperation[]
  efficiency: RunAnalysisEfficiency
  coverage: RunAnalysisCoverage
  unavailable: RunAnalysisUnavailable[]
  notes: string[]
}

const RUN_PART_LABELS: Array<{ key: keyof TokenBreakdown; label: string }> = [
  { key: "input", label: "输入（未缓存）" },
  { key: "output", label: "输出" },
  { key: "reasoning", label: "推理" },
  { key: "cacheRead", label: "缓存读取" },
  { key: "cacheWrite", label: "缓存写入" },
]

function addBreakdown(base: TokenBreakdown | null, extra: TokenBreakdown): TokenBreakdown {
  if (!base) return { ...extra }
  return {
    input: base.input + extra.input,
    output: base.output + extra.output,
    reasoning: base.reasoning + extra.reasoning,
    cacheRead: base.cacheRead + extra.cacheRead,
    cacheWrite: base.cacheWrite + extra.cacheWrite,
  }
}

function orderedTeamEvents(snapshot: PanelSnapshot, events: PanelEvent[]): PanelEvent[] {
  const seen = new Set<number>()
  const list: PanelEvent[] = []
  for (const raw of Array.isArray(events) ? events : []) {
    if (!raw || typeof raw !== "object") continue
    const seq = toNum(raw.seq, NaN)
    if (!Number.isFinite(seq) || seq <= 0) continue
    if (snapshot.teamID && raw.teamID && raw.teamID !== snapshot.teamID) continue
    if (seen.has(seq)) continue
    seen.add(seq)
    list.push(raw)
  }
  list.sort((a, b) => a.seq - b.seq || toNum(a.at) - toNum(b.at))
  return list
}

function verificationDuration(start: number, end: number): number | null {
  // normalizeEvent represents missing timestamps as 0.
  return Number.isFinite(start) && Number.isFinite(end) && start > 0 && end >= start ? end - start : null
}

function collectTaskVerifications(snapshot: PanelSnapshot, ordered: PanelEvent[]): RunTaskVerification[] {
  // Only titles come from the snapshot. Ownership and verification may have changed since a submission.
  const titles = new Map(snapshot.tasks.map((task) => [task.id, task.title]))
  const rows: RunTaskVerification[] = []
  const pending = new Map<string, { row: RunTaskVerification; at: number }>()
  const closed = new Set<string>()
  let previousSeq = 0
  for (const event of ordered) {
    if (event.seq !== previousSeq + 1) {
      // Missing events may include a reopen and a different submission of the same task.
      for (const { row } of pending.values()) row.status = "incomplete"
      pending.clear()
    }
    previousSeq = event.seq
    const taskID = toStr(event.taskID).trim() || null
    const { type } = event
    if (type === "task.reopened" || type === "task.cancelled" || type === "task.merged") {
      if (!taskID) continue
      const submission = pending.get(taskID)
      if (submission) {
        submission.row.status = type === "task.reopened" ? "reopened" : type === "task.merged" ? "merged" : "cancelled"
        pending.delete(taskID)
      }
      if (type === "task.reopened") closed.delete(taskID)
      else closed.add(taskID)
      continue
    }
    if (type !== "task.completed" && type !== "task.verified") continue
    if (taskID && closed.has(taskID)) continue
    const memberID = toStr(event.memberID).trim() || null
    const submission = taskID && pending.get(taskID)
    if (type === "task.verified" && taskID) {
      closed.add(taskID)
      if (submission) {
        const { row, at } = submission
        pending.delete(taskID)
        row.verifiedBy = memberID
        if (memberID && memberID === row.completedBy) {
          row.status = "incomplete"
        } else {
          row.status = "verified"
          row.durationMs = verificationDuration(at, event.at)
        }
        continue
      }
    }
    if (submission) continue // Repeated completion without a reopen is not a new attempt.
    const completed = type === "task.completed"
    const row: RunTaskVerification = {
      taskID,
      title: taskID ? titles.get(taskID) || null : null,
      completedBy: completed ? memberID : null,
      verifiedBy: completed ? null : memberID,
      status: completed && taskID ? "unverified" : "incomplete",
      durationMs: null,
    }
    rows.push(row)
    if (completed && taskID) pending.set(taskID, { row, at: event.at })
  }
  return rows
}

interface RunUsagePoint {
  seq: number
  at: number
  delta: number
  hasActivity: boolean
}

interface RunMemberEvidence {
  tokens: number
  breakdown: TokenBreakdown | null
}

interface RunUsageEvidence {
  points: RunUsagePoint[]
  sampleEvents: number
  memberEvidence: Map<string, RunMemberEvidence>
}

function collectUsageEvidence(ordered: PanelEvent[]): RunUsageEvidence {
  const points: RunUsagePoint[] = []
  const memberEvidence = new Map<string, RunMemberEvidence>()
  let sampleEvents = 0
  let hasActivity = false
  for (const event of ordered) {
    if (event.type !== "usage.sampled") {
      if (RUN_ACTIVITY_TYPES.has(event.type)) hasActivity = true
      continue
    }
    sampleEvents += 1
    const data = isRecord(event.data) ? event.data : {}
    const members = Array.isArray(data.members) ? data.members.filter(isRecord) : []
    let memberDeltaSum = 0
    for (const sample of members) {
      const memberID = toStr(sample.memberID)
      const delta = Math.max(0, toNum(sample.delta))
      const cumulative = normalizeBreakdown(sample.breakdown)
      if (!memberID || (delta <= 0 && !cumulative)) continue
      memberDeltaSum += delta
      const current = memberEvidence.get(memberID) ?? { tokens: 0, breakdown: null }
      current.tokens += delta
      if (current.tokens === 0) current.tokens = Math.max(0, toNum(sample.memberTokens))
      // A cumulative split already includes this reading's delta.
      if (cumulative) current.breakdown = cumulative
      else {
        const deltaSplit = normalizeBreakdown(sample.breakdownDelta)
        if (deltaSplit) current.breakdown = addBreakdown(current.breakdown, deltaSplit)
      }
      memberEvidence.set(memberID, current)
    }
    const declared = Math.max(0, toNum(data.totalDelta))
    const delta = declared > 0 ? declared : memberDeltaSum
    if (delta > 0) points.push({ seq: event.seq, at: toNum(event.at), delta, hasActivity })
    hasActivity = false
  }
  return { points, sampleEvents, memberEvidence }
}

function sumPoints(points: RunUsagePoint[], afterSeq: number, throughSeq: number): number {
  let total = 0
  for (const point of points) {
    if (point.seq > afterSeq && point.seq <= throughSeq) total += point.delta
  }
  return total
}

function previewList(items: string[], max = 3): string {
  if (items.length <= max) return items.join("、")
  return `${items.slice(0, max).join("、")} 等 ${items.length} 项`
}

const RUN_ACTIVITY_TYPES: ReadonlySet<string> = new Set([
  "task.created",
  "task.claimed",
  "task.released",
  "task.completed",
  "task.verified",
  "message",
  "file.locked",
  "file.unlocked",
  "file.lock_transferred",
  "goal.updated",
])

export function buildRunAnalysis(snapshot: PanelSnapshot, events: PanelEvent[] = []): RunAnalysisView {
  const allEvents = orderedTeamEvents(snapshot, events)
  // Acceptance and late usage can arrive after settlement. Keep them in history, outside the run.
  const terminalType = snapshot.status === "budget_exhausted" ? "budget.exhausted" : `team.${snapshot.status}`
  const terminalIndex = isTerminalStatus(snapshot.status) ? allEvents.findIndex((event) => event.type === terminalType) : -1
  const ordered = terminalIndex < 0 ? allEvents : allEvents.slice(0, terminalIndex + 1)
  const latestLate = [...allEvents].reverse().find((event) => event.type === "usage.late_detected")?.data
  const lateTokens = isRecord(latestLate) ? toNum(latestLate.lateTokens, -1) : -1
  const lifetimeTokens = isRecord(latestLate) ? toNum(latestLate.lifetimeTokens, -1) : -1
  const evidence = collectUsageEvidence(ordered)
  const tokensObserved = Math.max(0, toNum(snapshot.budget.tokensObserved))
  const cap = memberBudget(snapshot.budget, snapshot.members)
  const tokenBudget = cap.memberTokenBudget ?? Math.max(0, toNum(snapshot.budget.tokenBudget))
  const breakdownRaw = normalizeBreakdown(snapshot.budget.usage?.breakdown)
  const breakdownSum = breakdownRaw ? breakdownTotal(breakdownRaw) : 0
  const hasBreakdown = !!breakdownRaw && breakdownSum > 0
  const uncovered = hasBreakdown ? tokensObserved - breakdownSum : null
  const parts: RunAnalysisPart[] = hasBreakdown && breakdownRaw
    ? RUN_PART_LABELS.map(({ key, label }) => ({
        key,
        label,
        value: breakdownRaw[key],
        share: breakdownSum > 0 ? breakdownRaw[key] / breakdownSum : 0,
      }))
    : []
  const totals: RunAnalysisTotals = {
    ...cap,
    status: hasBreakdown ? "measured" : "unavailable",
    tokensObserved,
    lateTokens: lateTokens >= 0 ? lateTokens : null,
    lifetimeTokens: lifetimeTokens >= 0 ? lifetimeTokens : null,
    tokenBudget,
    budgetRatio: tokenBudget > 0 ? (cap.memberTokensUsed ?? tokensObserved) / tokenBudget : null,
    input: breakdownRaw ? breakdownRaw.input : null,
    output: breakdownRaw ? breakdownRaw.output : null,
    reasoning: breakdownRaw ? breakdownRaw.reasoning : null,
    cacheRead: breakdownRaw ? breakdownRaw.cacheRead : null,
    cacheWrite: breakdownRaw ? breakdownRaw.cacheWrite : null,
    generated: breakdownRaw ? breakdownRaw.output + breakdownRaw.reasoning : null,
    breakdownSum: hasBreakdown ? breakdownSum : null,
    uncovered,
    cacheReadShare: hasBreakdown && breakdownRaw && breakdownSum > 0 ? breakdownRaw.cacheRead / breakdownSum : null,
    hasBreakdown,
    parts,
    note: uncovered === null
      ? "不可获得：快照没有团队用量五项拆分，模型输出与各分项无法展示；不会从总量倒推。"
      : uncovered < 0
        ? `五项分项合计 ${formatInt(breakdownSum)}，高于账本总消耗 ${formatInt(-uncovered)} tokens。`
        : uncovered > 0
          ? `五项分项合计 ${formatInt(breakdownSum)}，与总消耗相差 ${formatInt(uncovered)}（无分项，可能来自账本迁移或旧数据）。`
          : "五项分项来自快照的团队用量账本；缓存读取计入总消耗。",
  }

  // ---- per-member summary (snapshot first, event samples as fallback)
  const members: RunAnalysisMember[] = []
  const seenMembers = new Set<string>()
  for (const member of snapshot.members) {
    seenMembers.add(member.id)
    const sampled = evidence.memberEvidence.get(member.id)
    const usage = member.usage
    let tokens: number | null = usage ? Math.max(0, usage.tokensObserved) : null
    let status: RunAnalysisStatus = usage ? "measured" : "unavailable"
    const notes: string[] = []
    if (tokens === null && sampled) {
      tokens = sampled.tokens
      status = "estimated"
      notes.push("快照没有该成员用量，按事件中的用量采样累计估算。")
    }
    const breakdown = usage?.breakdown ?? sampled?.breakdown ?? null
    const breakdownSource = usage?.breakdown ? "snapshot" : sampled?.breakdown ? "usage_events" : null
    if (breakdownSource === "usage_events") notes.push("五项分项来自事件采样累计，属于估算。")
    if (tokens === null) notes.push("快照与事件中都没有该成员用量数据。")
    if (tokens !== null && !breakdown) notes.push("该成员没有五项分项（宿主未提供拆分）。")
    members.push({
      id: member.id,
      name: member.name,
      role: member.role,
      status,
      tokensObserved: tokens,
      ...(cap.memberTokenBudget && tokens !== null ? { newTokens: newTokens(tokens, breakdown) } : {}),
      share: tokens !== null && tokensObserved > 0 ? tokens / tokensObserved : null,
      breakdown,
      breakdownSource,
      note: notes.join(" "),
    })
  }
  for (const [id, sampled] of evidence.memberEvidence) {
    if (seenMembers.has(id)) continue
    members.push({
      id,
      name: id,
      role: "未知成员",
      status: "estimated",
      tokensObserved: sampled.tokens,
      ...(cap.memberTokenBudget ? { newTokens: newTokens(sampled.tokens, sampled.breakdown) } : {}),
      share: tokensObserved > 0 ? sampled.tokens / tokensObserved : null,
      breakdown: sampled.breakdown,
      breakdownSource: sampled.breakdown ? "usage_events" : null,
      note: "快照中没有该成员；用量来自事件采样。",
    })
  }
  members.sort((a, b) => (b.tokensObserved ?? -1) - (a.tokensObserved ?? -1) || a.id.localeCompare(b.id))

  // ---- execution phases (boundaries are real event timestamps, in stream order)
  const created = ordered.find((event) => event.type === "team.created")
  const startEvent = created ?? ordered[0]
  const startIndex = startEvent ? ordered.indexOf(startEvent) : -1
  const createdFallback = !created && !!startEvent
  const startAt = created
    ? toNum(created.at)
    : snapshot.createdAt > 0
      ? snapshot.createdAt
      : startEvent
        ? toNum(startEvent.at)
        : 0
  const lastEventAt = ordered.length > 0 ? toNum(ordered[ordered.length - 1].at) : 0
  const analysisEnd = terminalIndex >= 0 ? lastEventAt : Math.max(startAt, lastEventAt, toNum(snapshot.updatedAt))

  const anchorTypes = ["task.claimed", "file.locked", "task.completed", "task.verified"]
  const anchors: Array<{ index: number; event: PanelEvent } | null> = []
  let cursor = startIndex
  for (const type of anchorTypes) {
    let found: { index: number; event: PanelEvent } | null = null
    if (cursor >= 0) {
      for (let i = cursor + 1; i < ordered.length; i++) {
        if (ordered[i].type === type) {
          found = { index: i, event: ordered[i] }
          break
        }
      }
    }
    anchors.push(found)
    // A missing boundary extends the current phase to the end, consuming all remaining samples.
    cursor = found?.index ?? -1
  }
  const phaseSpecs: Array<{
    key: RunAnalysisPhaseKey
    label: string
    startAnchor: string
    endAnchor: string
    endType: string
  }> = [
    { key: "understanding", label: "理解目标与环境检查", startAnchor: "团队创建", endAnchor: "首次认领任务", endType: "task.claimed" },
    { key: "exploration", label: "文件阅读与代码探索", startAnchor: "首次认领任务", endAnchor: "首次锁定工作文件", endType: "file.locked" },
    { key: "implementation", label: "代码实现", startAnchor: "首次锁定工作文件", endAnchor: "首个任务完成提交", endType: "task.completed" },
    { key: "testing", label: "测试与修复", startAnchor: "首个任务完成提交", endAnchor: "首次任务验证通过", endType: "task.verified" },
    { key: "verification", label: "交叉验证", startAnchor: "首次任务验证通过", endAnchor: "分析结束", endType: "" },
  ]
  const phases: RunAnalysisPhase[] = phaseSpecs.map((spec, index) => {
    const prevBoundary = index === 0 ? null : anchors[index - 1]
    const endBoundary = index < 4 ? anchors[index] : null
    const hasStart = index === 0 ? startIndex >= 0 : !!prevBoundary
    if (!hasStart) {
      return {
        key: spec.key,
        label: spec.label,
        status: "unavailable",
        startAt: null,
        endAt: null,
        durationMs: null,
        startAnchor: spec.startAnchor,
        endAnchor: spec.endAnchor,
        tokens: null,
        share: null,
        eventCount: 0,
        note: `缺少「${spec.startAnchor}」或更早的阶段锚点，无法划分该阶段。`,
      }
    }
    const rangeStartIndex = index === 0 ? startIndex : prevBoundary!.index + 1
    const rangeEndIndex = endBoundary ? endBoundary.index : ordered.length - 1
    const phaseStartAt = index === 0 ? startAt : toNum(prevBoundary!.event.at)
    const phaseEndAt = endBoundary ? toNum(endBoundary.event.at) : analysisEnd
    const lowerSeq = index === 0 ? ordered[startIndex].seq - 1 : prevBoundary!.event.seq
    const upperSeq = endBoundary ? endBoundary.event.seq : Number.POSITIVE_INFINITY
    const tokens = evidence.points.length > 0 ? sumPoints(evidence.points, lowerSeq, upperSeq) : null
    const notes: string[] = []
    if (createdFallback && index === 0) notes.push("未观察到团队创建事件，以最早事件作为阶段起点。")
    if (index < 4 && !endBoundary) notes.push(`未观察到「${spec.endAnchor}」事件（${spec.endType}），本阶段延续至分析结束。`)
    if (tokens === null) notes.push("事件中没有正增量的用量采样，阶段消耗不可获得；时间边界仍来自真实事件。")
    else if (tokens === 0) notes.push("阶段内没有观测到正增量的用量采样；0 仅为采样口径下的结果，不代表实际零消耗。")
    return {
      key: spec.key,
      label: spec.label,
      status: tokens === null ? "unavailable" : "estimated",
      startAt: phaseStartAt,
      endAt: phaseEndAt,
      durationMs: Math.max(0, phaseEndAt - phaseStartAt),
      startAnchor: spec.startAnchor,
      endAnchor: spec.endAnchor,
      tokens,
      share: tokens !== null && tokensObserved > 0 ? tokens / tokensObserved : null,
      eventCount: Math.max(0, rangeEndIndex - rangeStartIndex + 1),
      note: notes.join(" "),
    }
  })
  const attributedTokens = phases.reduce((sum, phase) => sum + (phase.tokens ?? 0), 0)

  // ---- key metrics
  const firstLock = created ? ordered.find((event) => event.seq > created.seq && event.type === "file.locked") : ordered.find((event) => event.type === "file.locked")
  let firstCodeModification: RunAnalysisMetric
  if (!firstLock || !startEvent) {
    firstCodeModification = {
      key: "first_code_modification",
      label: "创建团队 → 首次代码修改",
      status: "unavailable",
      tokens: null,
      durationMs: null,
      steps: null,
      value: "不可获得",
      note: firstLock
        ? "缺少团队创建时间，无法计算区间。"
        : "事件中没有文件锁定（file.locked）记录；现有数据不含真实文件写入/工具调用明细，无法确定首次代码修改。",
    }
  } else {
    const lowerSeq = created ? created.seq : ordered[0].seq - 1
    const tokens = evidence.points.length > 0 ? sumPoints(evidence.points, lowerSeq, firstLock.seq) : null
    const durationMs = Math.max(0, toNum(firstLock.at) - startAt)
    const steps = ordered.filter((event) => event.seq > lowerSeq && event.seq <= firstLock.seq).length
    firstCodeModification = {
      key: "first_code_modification",
      label: "创建团队 → 首次代码修改",
      status: "estimated",
      tokens,
      durationMs,
      steps,
      value:
        (tokens !== null ? `消耗 ${formatInt(tokens)} tokens` : "消耗不可获得") +
        ` · 用时 ${formatDuration(durationMs)} · ${formatInt(steps)} 个事件`,
      note:
        "现有事件没有逐次工具调用/文件写入明细；以首次文件锁定（file.locked）作为「首次代码修改」的代理边界，区间消耗按用量采样归属，属于估算。" +
        (tokens === 0 ? "区间内没有观测到正增量的用量采样，0 不代表实际零消耗。" : ""),
    }
  }

  const firstCompletion = ordered.find((event) => event.type === "task.completed")
  const firstVerificationAfter =
    firstCompletion !== undefined
      ? ordered.find((event) => event.type === "task.verified" && event.seq > firstCompletion.seq)
      : undefined
  const verificationLabel = "全队首次提交 → 随后首次验证（可能跨任务）"
  let completionToVerification: RunAnalysisMetric
  if (!firstCompletion) {
    completionToVerification = {
      key: "completion_to_verification",
      label: verificationLabel,
      status: "unavailable",
      tokens: null,
      durationMs: null,
      steps: null,
      value: "不可获得",
      note: "事件中没有任务完成提交（task.completed）记录，无法计算完成到验证的区间。",
    }
  } else if (!firstVerificationAfter) {
    completionToVerification = {
      key: "completion_to_verification",
      label: verificationLabel,
      status: "unavailable",
      tokens: null,
      durationMs: null,
      steps: null,
      value: "尚未观察到交叉验证",
      note: "观察到任务完成提交，但之后没有任务验证通过（task.verified）事件，无法计算完成→交叉验证的消耗。",
    }
  } else {
    const tokens = evidence.points.length > 0 ? sumPoints(evidence.points, firstCompletion.seq, firstVerificationAfter.seq) : null
    const durationMs = verificationDuration(firstCompletion.at, firstVerificationAfter.at)
    const steps = ordered.filter((event) => event.seq > firstCompletion.seq && event.seq <= firstVerificationAfter.seq).length
    completionToVerification = {
      key: "completion_to_verification",
      label: verificationLabel,
      status: "estimated",
      tokens,
      durationMs,
      steps,
      value:
        (tokens !== null ? `消耗 ${formatInt(tokens)} tokens` : "消耗不可获得") +
        ` · 用时 ${durationMs === null ? "不可获得" : formatDuration(durationMs)} · ${formatInt(steps)} 个事件`,
      note:
        "统计全队首次提交（task.completed）后至首次验证通过（task.verified）的用量采样。两次事件可能属于不同任务，区间消耗不分摊到各任务。" +
        (tokens === 0 ? "区间内没有观测到正增量的用量采样，0 不代表实际零消耗。" : ""),
    }
  }

  // ---- steps before budget exhaustion
  const exhausted = [...ordered].reverse().find((event) => event.type === "budget.exhausted")
  let beforeExhaustion: RunAnalysisExhaustion
  if (!exhausted) {
    const missingEvent = snapshot.status === "budget_exhausted"
    beforeExhaustion = {
      status: missingEvent ? "unavailable" : "not_applicable",
      at: null,
      steps: [],
      tokens: null,
      note: missingEvent
        ? "快照显示预算已耗尽，但缺少 budget.exhausted 事件，耗尽时间和此前步骤不可获得。"
        : isTerminalStatus(snapshot.status) ? "该团队未触发预算耗尽，不适用。" : "团队尚未触发预算耗尽，不适用。",
    }
  } else {
    const executable = ordered.filter((event) => event.seq < exhausted.seq && !event.type.startsWith("usage.") && !event.type.startsWith("message."))
    const recent = executable.slice(-5)
    const usageAvailable = evidence.points.length > 0
    const steps: RunAnalysisStep[] = recent.map((event, index) => {
      const next = index + 1 < recent.length ? recent[index + 1].seq : exhausted.seq
      const item = describeEvent(event, snapshot, [], snapshot.recentMessages.find((message) => message.id === event.messageID))
      return {
        seq: event.seq,
        at: toNum(event.at),
        type: event.type,
        text: activityPlainText(item, snapshot),
        tokens: usageAvailable ? sumPoints(evidence.points, event.seq, next) : null,
      }
    })
    const windowStartSeq = recent.length > 0 ? recent[0].seq : exhausted.seq
    const tokens = usageAvailable ? sumPoints(evidence.points, windowStartSeq, exhausted.seq) : null
    beforeExhaustion = {
      status: usageAvailable ? "measured" : "unavailable",
      at: toNum(exhausted.at),
      steps,
      tokens,
      note: usageAvailable
        ? `取预算耗尽前最后 ${steps.length} 个非用量事件；每步之后的消耗按用量采样归属（估算）。`
        : "预算耗尽前的事件可列出，但事件中没有正增量的用量采样，步骤消耗不可获得。",
    }
  }

  // ---- repeated operations with known paths
  const lockCounts = new Map<string, number>()
  let missingPaths = 0
  for (const event of ordered) {
    if (event.type !== "file.locked") continue
    const data = isRecord(event.data) ? event.data : {}
    const path = toStr(data.path).replace(/\\/g, "/").trim()
    if (!path) {
      missingPaths += 1
      continue
    }
    lockCounts.set(path, (lockCounts.get(path) ?? 0) + 1)
  }
  const repeatedLocks = [...lockCounts.entries()].filter(([, count]) => count > 1)
  const repeatedLockExtra = repeatedLocks.reduce((sum, [, count]) => sum + (count - 1), 0)
  const lockDetail = repeatedLocks.length > 0
    ? `重复锁定的路径：${previewList(repeatedLocks.map(([path, count]) => `${path}×${count}`))}。锁定次数不能说明读取次数。`
    : lockCounts.size > 0 ? "已记录的路径中未见重复锁定。" : "没有可供比对的文件锁定路径。"
  const operations: RunAnalysisOperation[] = [
    {
      key: "repeat_read",
      label: "重复读取同一文件",
      status: "unavailable",
      count: null,
      tokens: null,
      detail: "现有事件没有逐次文件读取或工具调用明细，无法统计同一文件被重复读取的次数。",
      suggestion: "建议在工具层记录每次文件读取（成员、路径、时间、内容哈希/长度），再按路径与内容哈希去重统计。",
    },
    {
      key: "repeated_file_locks",
      label: "重复锁定同一工作文件",
      status: "measured",
      count: repeatedLockExtra,
      tokens: null,
      detail: missingPaths ? `${lockDetail}另有 ${missingPaths} 条锁定记录缺少路径，未计入。` : lockDetail,
      suggestion: null,
    },
    {
      key: "repeat_observe",
      label: "重复获取团队状态",
      status: "unavailable",
      count: null,
      tokens: null,
      detail: "现有事件没有 team_observe 工具调用记录，无法统计重复获取团队状态的次数。",
      suggestion: "建议记录每次团队状态观察（成员、时间、是否带上次游标、返回内容是否变化），按无变化的连续观察计数。",
    },
    {
      key: "repeat_test",
      label: "重复执行相同测试",
      status: "unavailable",
      count: null,
      tokens: null,
      detail: "现有事件没有命令或测试执行记录，无法统计相同测试被重复执行的次数。",
      suggestion: "建议记录每次 shell/测试执行的命令、工作目录与退出码，归一化命令后统计重复执行。",
    },
  ]

  // ---- collaboration events visible within positive usage windows
  let withActivityTokens = 0
  let withoutActivityTokens = 0
  let withoutActivityWindows = 0
  for (const point of evidence.points) {
    if (point.hasActivity) withActivityTokens += point.delta
    else {
      withoutActivityTokens += point.delta
      withoutActivityWindows += 1
    }
  }
  const sampledTokens = withActivityTokens + withoutActivityTokens
  const hasUsageEvidence = sampledTokens > 0
  const efficiency: RunAnalysisEfficiency = {
    status: hasUsageEvidence ? "measured" : "unavailable",
    sampledTokens,
    withActivityTokens: hasUsageEvidence ? withActivityTokens : null,
    withoutActivityTokens: hasUsageEvidence ? withoutActivityTokens : null,
    withoutActivityWindows: hasUsageEvidence ? withoutActivityWindows : null,
    activityShare: hasUsageEvidence ? withActivityTokens / sampledTokens : null,
    ledgerGap: tokensObserved - sampledTokens,
    basis: hasUsageEvidence
      ? "按采样窗口内是否可见任务变更、消息、文件锁或目标更新分类。窗口内的阅读、推理和测试可能没有协作记录。"
      : "缺少正增量的用量采样，协作事件覆盖占比不可获得。",
  }

  const firstSeq = allEvents[0]?.seq ?? null
  const lastSeq = allEvents.at(-1)?.seq ?? null
  const partialHistory = allEvents.some((event, index) => event.seq !== index + 1) || (lastSeq ?? 0) < snapshot.eventSeq
  const coverage: RunAnalysisCoverage = {
    eventCount: allEvents.length,
    usageSampleEvents: evidence.sampleEvents,
    usagePoints: evidence.points.length,
    firstSeq,
    lastSeq,
    snapshotEventSeq: snapshot.eventSeq,
    partialHistory,
    note:
      allEvents.length === 0
        ? "没有可用事件：阶段划分、区间消耗与协作事件覆盖均不可获得。"
        : partialHistory
          ? `事件历史可能不完整（起始序号 #${firstSeq ?? "?"}，快照序号 #${snapshot.eventSeq}）；阶段边界与消耗归属可能缺失。`
          : `数据覆盖事件 #${firstSeq}–#${lastSeq}（共 ${allEvents.length} 条，其中运行期用量采样 ${evidence.sampleEvents} 次）。`,
  }

  const unavailable: RunAnalysisUnavailable[] = []
  if (!hasBreakdown) unavailable.push({ key: "totals.breakdown", label: "总量 · 五项分项与模型输出", reason: totals.note })
  for (const member of members) {
    if (member.status === "unavailable") {
      unavailable.push({ key: `member.${member.id}`, label: `成员 · ${member.name}`, reason: member.note || "缺少成员用量数据。" })
    }
  }
  for (const phase of phases) {
    if (phase.status === "unavailable") {
      unavailable.push({ key: `phase.${phase.key}`, label: `执行阶段 · ${phase.label}`, reason: phase.note || "阶段数据不可获得。" })
    }
  }
  for (const metric of [firstCodeModification, completionToVerification]) {
    if (metric.status === "unavailable") unavailable.push({ key: `metric.${metric.key}`, label: metric.label, reason: metric.note })
  }
  if (beforeExhaustion.status === "unavailable") {
    unavailable.push({ key: "exhaustion", label: "预算耗尽前最后几步", reason: beforeExhaustion.note })
  }
  for (const item of operations) {
    if (item.status === "unavailable") unavailable.push({ key: `operations.${item.key}`, label: `重复操作记录 · ${item.label}`, reason: item.detail })
  }
  if (efficiency.status === "unavailable") unavailable.push({ key: "efficiency", label: "协作事件覆盖", reason: efficiency.basis })

  const notes = [
    "总量、按成员用量与五项分项来自快照账本；事件中的用量采样（usage.sampled）用于按时间归属与补充估算。",
    "执行阶段边界依次取真实事件：团队创建 → 首次认领任务（task.claimed）→ 首次锁定工作文件（file.locked）→ 首个任务完成提交（task.completed）→ 首次任务验证通过（task.verified）→ 分析结束。",
    "阶段消耗按用量采样事件（usage.sampled）的团队增量归入其所在阶段；采样是批量的而不是逐次模型调用，因此阶段消耗与区间消耗均为估算。",
    "首次代码修改以首次 file.locked 作为代理边界：现有事件不含逐次工具调用或文件写入明细。",
    "按成员逐轮模型调用的 Token 消耗不可获得：现有事件只有批量用量采样，没有逐次模型请求记录。",
  ]
  if (attributedTokens !== tokensObserved && hasUsageEvidence) {
    const direction = attributedTokens > tokensObserved ? "高于" : "低于"
    notes.push(`阶段归属合计 ${formatInt(attributedTokens)} tokens，${direction}账本总消耗 ${formatInt(tokensObserved)} tokens，差额 ${formatInt(Math.abs(tokensObserved - attributedTokens))} tokens。`)
  }
  notes.push("不预估金额与预算耗尽时间；金额仅在快照提供来源时另行展示。")

  return {
    teamID: snapshot.teamID,
    status: snapshot.status,
    terminal: isTerminalStatus(snapshot.status),
    totals,
    members,
    phases,
    metrics: { firstCodeModification, completionToVerification },
    taskVerifications: collectTaskVerifications(snapshot, ordered),
    beforeExhaustion,
    operations,
    efficiency,
    coverage,
    unavailable,
    notes,
  }
}

// ------------------------------------------------------------------ event sync: dedupe, gaps, reconnect

export interface ReceiveResult {
  accepted: PanelEvent[]
  duplicate: boolean
  outOfOrder: boolean
  needsRefresh: boolean
}

/**
 * Snapshot + incremental event reducer.
 *  - subscribe first, buffer events, then apply the snapshot;
 *  - dedupe by `teamID + seq`, skip `seq <= snapshot.eventSeq`;
 *  - events arriving out of order are buffered until the gap fills; a persistent gap, an unknown
 *    event type, or a reconnect marks `needsRefresh` so the adapter refreshes the snapshot once.
 */
export class EventStreamSync {
  readonly teamID: string
  baseSeq = 0
  lastSeq = 0
  applied: PanelEvent[] = []
  private buffer = new Map<number, PanelEvent>()
  needsRefresh = false
  refreshRequested = false
  stale = false
  unknownEvent = false
  duplicates = 0
  outOfOrder = 0

  constructor(teamID: string, knownTypes: ReadonlySet<string> = KNOWN_EVENT_TYPES) {
    this.teamID = teamID
    this.knownTypes = knownTypes
  }

  private knownTypes: ReadonlySet<string>

  static fromSnapshot(snapshot: PanelSnapshot, knownTypes: ReadonlySet<string> = KNOWN_EVENT_TYPES): EventStreamSync {
    const sync = new EventStreamSync(snapshot.teamID, knownTypes)
    sync.applySnapshot(snapshot)
    return sync
  }

  private recompute(): void {
    this.needsRefresh = this.buffer.size > 0 || this.unknownEvent
  }

  private drain(): PanelEvent[] {
    const drained: PanelEvent[] = []
    while (this.buffer.has(this.lastSeq + 1)) {
      const next = this.buffer.get(this.lastSeq + 1)!
      this.buffer.delete(this.lastSeq + 1)
      this.lastSeq += 1
      this.applied.push(next)
      drained.push(next)
    }
    return drained
  }

  /** Applies a (new or refreshed) snapshot. Buffered events newer than it are kept and drained. */
  applySnapshot(snapshot: PanelSnapshot): PanelEvent[] {
    if (snapshot.teamID !== this.teamID) return []
    this.baseSeq = Math.max(this.baseSeq, snapshot.eventSeq)
    this.lastSeq = Math.max(this.lastSeq, snapshot.eventSeq)
    for (const seq of [...this.buffer.keys()]) {
      if (seq <= this.lastSeq) this.buffer.delete(seq)
    }
    this.refreshRequested = false
    this.unknownEvent = false
    const drained = this.drain()
    this.recompute()
    return drained
  }

  receive(raw: unknown): ReceiveResult {
    const event = normalizeEvent(raw)
    if (!event || event.teamID !== this.teamID) {
      return { accepted: [], duplicate: false, outOfOrder: false, needsRefresh: this.needsRefresh }
    }
    if (event.seq <= this.lastSeq || this.buffer.has(event.seq)) {
      this.duplicates += 1
      return { accepted: [], duplicate: true, outOfOrder: false, needsRefresh: this.needsRefresh }
    }
    if (!this.knownTypes.has(event.type)) this.unknownEvent = true
    this.buffer.set(event.seq, event)
    let outOfOrder = false
    if (event.seq > this.lastSeq + 1) {
      outOfOrder = true
      this.outOfOrder += 1
    }
    const accepted = this.drain()
    this.recompute()
    return { accepted, duplicate: false, outOfOrder, needsRefresh: this.needsRefresh }
  }

  /** Marks a snapshot refresh as scheduled; returns true only the first time until the next snapshot. */
  requestRefresh(): boolean {
    if (this.refreshRequested) return false
    this.refreshRequested = true
    return true
  }

  markStale(stale: boolean): void {
    this.stale = stale
  }

  /** Missing sequence numbers between the snapshot base and the highest buffered event. */
  missingSeqs(): number[] {
    const maxBuffered = Math.max(0, ...this.buffer.keys())
    if (maxBuffered <= this.lastSeq + 1) return []
    const missing: number[] = []
    for (let seq = this.lastSeq + 1; seq < maxBuffered; seq++) {
      if (!this.buffer.has(seq)) missing.push(seq)
    }
    return missing
  }

  reset(teamID?: string): void {
    if (teamID !== undefined) (this as { teamID: string }).teamID = teamID
    this.baseSeq = 0
    this.lastSeq = 0
    this.applied = []
    this.buffer.clear()
    this.needsRefresh = false
    this.refreshRequested = false
    this.stale = false
    this.unknownEvent = false
    this.duplicates = 0
    this.outOfOrder = 0
  }
}

/** Convenience: merge a raw event list onto a snapshot, returning the deduped ordered result. */
export function mergeEvents(
  snapshot: PanelSnapshot,
  rawEvents: unknown[],
  knownTypes: ReadonlySet<string> = KNOWN_EVENT_TYPES,
): { events: PanelEvent[]; duplicates: number; outOfOrder: number; missing: number[]; needsRefresh: boolean } {
  const sync = EventStreamSync.fromSnapshot(snapshot, knownTypes)
  for (const raw of rawEvents) sync.receive(raw)
  return {
    events: [...sync.applied],
    duplicates: sync.duplicates,
    outOfOrder: sync.outOfOrder,
    missing: sync.missingSeqs(),
    needsRefresh: sync.needsRefresh,
  }
}

/** Dedupe an arbitrary event list for one team: skips `seq <= snapshotSeq`, keeps ascending order. */
export function dedupeEvents(
  teamID: string,
  snapshotSeq: number,
  rawEvents: unknown[],
): { events: PanelEvent[]; duplicates: number; missing: number[] } {
  const bySeq = new Map<number, PanelEvent>()
  let duplicates = 0
  for (const raw of rawEvents) {
    const event = normalizeEvent(raw)
    if (!event || event.teamID !== teamID) continue
    if (event.seq <= snapshotSeq || bySeq.has(event.seq)) {
      duplicates += 1
      continue
    }
    bySeq.set(event.seq, event)
  }
  const events = [...bySeq.values()].sort((a, b) => a.seq - b.seq)
  const missing: number[] = []
  if (events.length > 0) {
    for (let seq = snapshotSeq + 1; seq < events[0].seq; seq++) missing.push(seq)
    for (let index = 1; index < events.length; index++) {
      for (let seq = events[index - 1].seq + 1; seq < events[index].seq; seq++) missing.push(seq)
    }
  }
  return { events, duplicates, missing }
}

// ------------------------------------------------------------------ terminal notice dedupe

export interface TerminalNotice {
  key: string
  teamID: string
  status: string
  label: string
  tone: Tone
  reward?: number
}

/**
 * One user-visible notice per team per terminal transition. The key is `teamID + terminal
 * status` (never a message id), so a repeated event, a reconnect, a tab switch or a second
 * snapshot of the same terminal state never pops again. History stays in the event log.
 */
export class TerminalNoticeTracker {
  private seen = new Set<string>()

  constructor(initial: Iterable<string> = []) {
    for (const key of initial) if (typeof key === "string" && key.length > 0) this.seen.add(key)
  }

  static key(teamID: string, status: string): string {
    return `${teamID}:terminal:${status}`
  }

  observe(snapshot: PanelSnapshot): TerminalNotice | null {
    if (!isTerminalStatus(snapshot.status)) return null
    const key = TerminalNoticeTracker.key(snapshot.teamID, snapshot.status)
    if (this.seen.has(key)) return null
    this.seen.add(key)
    const meta = statusView(snapshot.status)
    return {
      key,
      teamID: snapshot.teamID,
      status: snapshot.status,
      label: `团队 ${snapshot.teamID} · ${meta.label}`,
      tone: meta.tone,
      ...(snapshot.reward !== undefined ? { reward: snapshot.reward } : {}),
    }
  }

  markShown(key: string): void {
    this.seen.add(key)
  }

  has(key: string): boolean {
    return this.seen.has(key)
  }

  keys(): string[] {
    return [...this.seen]
  }

  /** Dismissing a notice never re-arms it: the same terminal transition stays deduplicated. */
  dismiss(key: string): void {
    this.seen.add(key)
  }
}

// ------------------------------------------------------------------ scoped cache & request guard

/** Cache keyed by server + workspace + manager session + team, so sessions never share data. */
export class ScopedCache<T> {
  private entries = new Map<string, { value: T; storedAt: number }>()

  static key(parts: { server?: string; workspace?: string; sessionID?: string; teamID?: string }): string {
    return [parts.server ?? "-", parts.workspace ?? "-", parts.sessionID ?? "-", parts.teamID ?? "-"].join("|")
  }

  get(key: string): T | undefined {
    return this.entries.get(key)?.value
  }

  set(key: string, value: T, now = Date.now()): void {
    this.entries.set(key, { value, storedAt: now })
  }

  delete(key: string): void {
    this.entries.delete(key)
  }

  clearScope(prefix: string): void {
    for (const key of [...this.entries.keys()]) if (key.startsWith(prefix)) this.entries.delete(key)
  }

  clear(): void {
    this.entries.clear()
  }

  size(): number {
    return this.entries.size
  }

  keys(): string[] {
    return [...this.entries.keys()]
  }
}

/** Monotonic guard: responses that arrive after a session/team switch or invalidate are stale. */
export class RequestGuard {
  private generation = 0

  current(): number {
    return this.generation
  }

  next(): number {
    this.generation += 1
    return this.generation
  }

  isCurrent(token: number): boolean {
    return token === this.generation
  }

  invalidate(): void {
    this.generation += 1
  }
}

// ------------------------------------------------------------------ data source (replaceable adapter)

export type RpcTransport = (method: string, input: unknown) => Promise<unknown>

export type LoadState<T> =
  | { status: "ok"; data: T }
  | { status: "forbidden"; code: string; message: string }
  | { status: "error"; message: string; code?: string }
  | { status: "stale" }

export interface PanelScopePayload {
  sessionID: string
  teams: PanelTeamSummary[]
}

export interface PanelSnapshotPayload {
  sessionID: string
  teamID: string
  serverTime: number
  eventSeq: number
  snapshot: PanelSnapshot
}

export interface PanelEventsPayload {
  teamID: string
  eventSeq: number
  events: PanelEvent[]
  truncated: boolean
}

export interface PanelDataSource {
  setSession(sessionID: string): void
  sessionID(): string
  invalidate(): void
  scope(): Promise<LoadState<PanelScopePayload>>
  snapshot(teamID: string): Promise<LoadState<PanelSnapshotPayload>>
  events(teamID: string, afterSeq: number, limit?: number): Promise<LoadState<PanelEventsPayload>>
}

function parseErrorPayload(raw: unknown): { code: string; message: string } | null {
  if (!isRecord(raw) || raw.ok !== false) return null
  const error = isRecord(raw.error) ? raw.error : {}
  return { code: toStr(error.code, "error"), message: toStr(error.message, "请求失败") }
}

function toLoadError(error: { code: string; message: string }): LoadState<never> {
  if (error.code === "panel_forbidden" || error.code === "not_team_manager" || error.code === "not_a_team_member") {
    return { status: "forbidden", code: error.code, message: error.message }
  }
  return { status: "error", code: error.code, message: error.message }
}

export interface RpcHostResponse {
  ok?: boolean
  status?: number
  json?: unknown
  text?: string
  error?: string
}

/**
 * Normalizes a host `Server.RpcAsync` response into the plugin RPC handler result.
 *
 * The HTTP endpoint wraps handler output as `{ output: <result> }`; depending on the host
 * build `ServerResponse.json` may expose that envelope unchanged or already unwrapped. Both
 * shapes are accepted so the panel does not fail with "无法识别的响应" on a valid `{ output }`.
 */
export function decodeRpcResponse(res: RpcHostResponse | null | undefined): unknown {
  if (!res || typeof res !== "object") {
    return { ok: false, error: { code: "rpc_bad_response", message: "RPC 返回了无法识别的响应" } }
  }
  if (res.ok === false) {
    const detail = toStr(res.error || res.text || "RPC 调用失败").trim().slice(0, 200) || "RPC 调用失败"
    return {
      ok: false,
      error: {
        code: `rpc_http_${res.status || "error"}`,
        message: res.status ? `HTTP ${res.status}：${detail}` : detail,
      },
    }
  }
  const body = res.json
  if (isRecord(body)) {
    if (isRecord(body.output)) return body.output
    return body
  }
  return {
    ok: false,
    error: {
      code: "rpc_bad_response",
      message: res.text ? `RPC 返回了无法识别的响应：${toStr(res.text).slice(0, 200)}` : "RPC 返回了无法识别的响应",
    },
  }
}

/**
 * RPC-backed adapter for the real read-only panel methods (`panelScope`, `panelSnapshot`,
 * `panelEvents`). The transport is injected: the GUI passes `Server.RpcAsync("harmes.team", ...)`,
 * tests pass a fake. Responses from a previous session/team are discarded as `stale`.
 */
export function createRpcDataSource(
  transport: RpcTransport,
  scope: { server?: string; workspace?: string } = {},
): PanelDataSource & { cache: ScopedCache<PanelSnapshotPayload>; guard: RequestGuard } {
  let currentSession = ""
  const guard = new RequestGuard()
  const cache = new ScopedCache<PanelSnapshotPayload>()
  const cacheKey = (teamID: string) => ScopedCache.key({ ...scope, sessionID: currentSession, teamID })

  const call = async (method: string, input: unknown, token: number): Promise<LoadState<any>> => {
    let raw: unknown
    try {
      raw = await transport(method, input)
    } catch (error) {
      if (!guard.isCurrent(token)) return { status: "stale" }
      return { status: "error", message: error instanceof Error ? error.message : String(error) }
    }
    if (!guard.isCurrent(token)) return { status: "stale" }
    const failure = parseErrorPayload(raw)
    if (failure) return toLoadError(failure)
    if (!isRecord(raw) || raw.ok !== true) {
      return { status: "error", message: "RPC 返回了无法识别的响应" }
    }
    return { status: "ok", data: raw }
  }

  return {
    cache,
    guard,
    setSession(sessionID: string) {
      if (sessionID === currentSession) return
      currentSession = sessionID
      guard.next()
    },
    sessionID() {
      return currentSession
    },
    invalidate() {
      guard.next()
    },
    async scope() {
      const token = guard.current()
      const result = await call("panelScope", { sessionID: currentSession }, token)
      if (result.status !== "ok") return result as LoadState<PanelScopePayload>
      const raw = result.data
      const teams = Array.isArray(raw.teams) ? raw.teams : []
      return { status: "ok", data: { sessionID: toStr(raw.sessionID, currentSession), teams } }
    },
    async snapshot(teamID: string) {
      const token = guard.current()
      const result = await call("panelSnapshot", { sessionID: currentSession, teamID }, token)
      if (result.status !== "ok") return result as LoadState<PanelSnapshotPayload>
      const raw = result.data
      const snapshot = normalizeSnapshot(raw.snapshot, teamID)
      const payload: PanelSnapshotPayload = {
        sessionID: toStr(raw.sessionID, currentSession),
        teamID: toStr(raw.teamID, teamID),
        serverTime: toNum(raw.serverTime),
        eventSeq: toNum(raw.eventSeq, snapshot.eventSeq),
        snapshot,
      }
      cache.set(cacheKey(teamID), payload, payload.serverTime || Date.now())
      return { status: "ok", data: payload }
    },
    async events(teamID: string, afterSeq: number, limit?: number) {
      const token = guard.current()
      const result = await call(
        "panelEvents",
        { sessionID: currentSession, teamID, afterSeq: Math.max(0, Math.floor(afterSeq)), ...(limit !== undefined ? { limit } : {}) },
        token,
      )
      if (result.status !== "ok") return result as LoadState<PanelEventsPayload>
      const raw = result.data
      const minSeq = Math.max(0, Math.floor(afterSeq))
      const rawEvents: unknown[] = Array.isArray(raw.events) ? raw.events : []
      const events = rawEvents
        .map(normalizeEvent)
        .filter((event): event is PanelEvent => event !== null && event.teamID === teamID && event.seq > minSeq)
        .sort((a, b) => a.seq - b.seq)
      return {
        status: "ok",
        data: {
          teamID: toStr(raw.teamID, teamID),
          eventSeq: toNum(raw.eventSeq),
          events,
          truncated: raw.truncated === true,
        },
      }
    },
  }
}

/** Summarises a snapshot the same way `runtime.panelScope` does (used by the fixture adapter). */
export function summarizeSnapshot(
  snapshot: PanelSnapshot,
  access: { role: "manager" | "member"; memberID?: string },
): PanelTeamSummary {
  const split = snapshot.budget.usage?.breakdown
  const member = access.memberID ? snapshot.members.find((m) => m.id === access.memberID) : undefined
  const unread = member
    ? snapshot.recentMessages.filter((message) => message.to.includes(member.id) && !message.readBy.includes(member.id)).length
    : undefined
  return {
    teamID: snapshot.teamID,
    objective: snapshot.goal.objective,
    status: snapshot.status,
    ...(snapshot.reason ? { reason: snapshot.reason } : {}),
    ...(snapshot.reward !== undefined ? { reward: snapshot.reward } : {}),
    role: access.role,
    ...(access.memberID ? { memberID: access.memberID } : {}),
    createdAt: snapshot.createdAt,
    updatedAt: snapshot.updatedAt,
    eventSeq: snapshot.eventSeq,
    counts: {
      members: snapshot.members.length,
      online: snapshot.members.filter((m) => m.status !== "offline" && m.status !== "unavailable").length,
      tasks: {
        // Same active-task scope as the server's panelScope (cancelled tasks never count).
        total: snapshot.tasks.filter(isActiveTask).length,
        open: snapshot.tasks.filter((t) => t.status === "open").length,
        claimed: snapshot.tasks.filter((t) => t.status === "claimed").length,
        done: snapshot.tasks.filter((t) => t.status === "done").length,
        verified: snapshot.tasks.filter((t) => t.status === "verified").length,
        cancelled: snapshot.tasks.filter((t) => t.status === "cancelled").length,
      },
      overlaps: snapshot.overlaps.length,
      ...(unread !== undefined ? { unread } : {}),
    },
    budget: {
      ...memberBudget(snapshot.budget, snapshot.members),
      tokenBudget: snapshot.budget.memberTokenBudget ?? snapshot.budget.tokenBudget,
      tokensObserved: snapshot.budget.tokensObserved,
      messagesSpent: snapshot.budget.messagesSpent,
      maxMessages: snapshot.budget.maxMessages,
      ...(split && breakdownTotal(split) > 0 ? { breakdown: split } : {}),
    },
    ...(snapshot.manager
      ? {
          result: {
            ...(snapshot.manager.resultDeliveredAt !== undefined ? { deliveredAt: snapshot.manager.resultDeliveredAt } : {}),
            ...(snapshot.manager.resultDeliveryError !== undefined ? { deliveryError: snapshot.manager.resultDeliveryError } : {}),
          },
        }
      : {}),
  }
}

/** Structural fixture consumed by the offline prototype and the fixture-backed data source. */
export interface PanelFixture {
  id: string
  name: string
  description: string
  /** Marks fixture-backed data so a UI never presents it as a live team. */
  demo: true
  viewerSessionID: string
  teamID?: string
  snapshot?: unknown
  events?: unknown[]
  /** Sessions allowed to read this team; defaults to [viewerSessionID]. */
  allowedSessions?: string[]
  /** When the viewer is a team member rather than the manager, its member id (for unread counts). */
  viewerMemberID?: string
  /** Optional raw event stream to replay in order (out-of-order / reconnect scenarios). */
  stream?: unknown[]
  /** Teams owned by other sessions: they must never show up in this viewer's scope. */
  otherSessionTeams?: Array<{ teamID: string; objective: string; managerSession: string }>
}

/**
 * Fixture-backed data source implementing the same interface as the RPC adapter, including
 * scope isolation, forbidden errors and stale-response simulation. Used by the offline prototype
 * and by tests; the UI cannot tell it apart from the real adapter except for the "演示数据" flag.
 */
export function createFixtureDataSource(fixtures: PanelFixture[]) {
  let currentSession = ""
  const guard = new RequestGuard()
  const cache = new ScopedCache<PanelSnapshotPayload>()
  let latencyMs = 0
  let failNext = 0

  const fixtureByTeam = (teamID: string) => fixtures.find((fixture) => fixture.teamID === teamID)
  const normalized = (fixture: PanelFixture): PanelSnapshot => normalizeSnapshot(fixture.snapshot, fixture.teamID ?? "")
  const allowed = (fixture: PanelFixture, sessionID: string): boolean => {
    if (fixture.allowedSessions) return fixture.allowedSessions.includes(sessionID)
    const snapshot = normalized(fixture)
    if (snapshot.manager?.sessionID === sessionID) return true
    return fixture.viewerSessionID === sessionID
  }
  const wait = () => (latencyMs > 0 ? new Promise<void>((resolve) => setTimeout(resolve, latencyMs)) : Promise.resolve())

  const api = {
    cache,
    guard,
    setSession(sessionID: string) {
      if (sessionID === currentSession) return
      currentSession = sessionID
      guard.next()
    },
    sessionID() {
      return currentSession
    },
    invalidate() {
      guard.next()
    },
    /** Test/demo hook: artificial latency for stale-response checks. */
    setLatency(ms: number) {
      latencyMs = Math.max(0, ms)
    },
    /** Test/demo hook: fail the next N calls with a transport error. */
    failNextCalls(count: number) {
      failNext = Math.max(0, count)
    },
    async scope(): Promise<LoadState<PanelScopePayload>> {
      const token = guard.current()
      await wait()
      if (failNext > 0) {
        failNext -= 1
        return { status: "error", message: "模拟网络错误" }
      }
      if (!guard.isCurrent(token)) return { status: "stale" }
      const teams: PanelTeamSummary[] = []
      for (const fixture of fixtures) {
        if (!fixture.teamID || !fixture.snapshot) continue
        if (!allowed(fixture, currentSession)) continue
        const snapshot = normalized(fixture)
        const isManager = snapshot.manager?.sessionID === currentSession
        teams.push(
          summarizeSnapshot(
            snapshot,
            isManager ? { role: "manager" } : { role: "member", ...(fixture.viewerMemberID ? { memberID: fixture.viewerMemberID } : {}) },
          ),
        )
      }
      teams.sort((a, b) => {
        if (a.role !== b.role) return a.role === "manager" ? -1 : 1
        return b.createdAt - a.createdAt
      })
      return { status: "ok", data: { sessionID: currentSession, teams } }
    },
    async snapshot(teamID: string): Promise<LoadState<PanelSnapshotPayload>> {
      const token = guard.current()
      await wait()
      if (failNext > 0) {
        failNext -= 1
        return { status: "error", message: "模拟网络错误" }
      }
      if (!guard.isCurrent(token)) return { status: "stale" }
      const fixture = fixtureByTeam(teamID)
      if (!fixture || !fixture.snapshot) {
        return { status: "error", code: "team_not_found", message: `team ${teamID} does not exist` }
      }
      const snapshot = normalized(fixture)
      if (!allowed(fixture, currentSession)) {
        return {
          status: "forbidden",
          code: "panel_forbidden",
          message: `session ${currentSession} is neither the manager nor a member of team ${teamID}; the panel can only show teams that session owns or belongs to`,
        }
      }
      const payload: PanelSnapshotPayload = {
        sessionID: currentSession,
        teamID,
        serverTime: Date.now(),
        eventSeq: snapshot.eventSeq,
        snapshot,
      }
      cache.set(ScopedCache.key({ sessionID: currentSession, teamID }), payload)
      return { status: "ok", data: payload }
    },
    async events(teamID: string, afterSeq: number, limit?: number): Promise<LoadState<PanelEventsPayload>> {
      const token = guard.current()
      await wait()
      if (failNext > 0) {
        failNext -= 1
        return { status: "error", message: "模拟网络错误" }
      }
      if (!guard.isCurrent(token)) return { status: "stale" }
      const fixture = fixtureByTeam(teamID)
      if (!fixture) return { status: "error", code: "team_not_found", message: `team ${teamID} does not exist` }
      const snapshot = normalized(fixture)
      if (!allowed(fixture, currentSession)) {
        return {
          status: "forbidden",
          code: "panel_forbidden",
          message: `session ${currentSession} is neither the manager nor a member of team ${teamID}`,
        }
      }
      const all = (fixture.events ?? []).map(normalizeEvent).filter((event): event is PanelEvent => event !== null)
      const after = Math.max(0, Math.floor(afterSeq))
      const matching = all.filter((event) => event.seq > after).sort((a, b) => a.seq - b.seq)
      const cap = Math.min(5000, Math.max(1, Math.floor(limit ?? 2000)))
      return {
        status: "ok",
        data: { teamID, eventSeq: snapshot.eventSeq, events: matching.slice(0, cap), truncated: matching.length > cap },
      }
    },
  }
  return api
}
