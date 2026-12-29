/**
 * Harmes team runtime.
 *
 * Infrastructure only: identity, membership, persisted state, task ownership, message transport,
 * budgets, lifecycle. It never decides *what* an agent should do — that is the agents' job.
 *
 * Concurrency: every mutation of one team runs through a per-team mutex and reloads state from the
 * store first, so concurrent tool calls from several sessions cannot lose updates.
 */

import type {
  DeliveryResult,
  FileLock,
  MemberStatus,
  MemberUsage,
  Performative,
  TeamEvent,
  TeamManager,
  TeamMember,
  TeamMessage,
  TeamState,
  TeamTask,
  TeamUsageLedger,
  TeamBudget,
} from "./types.ts"

export class TeamError extends Error {
  code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = "TeamError"
    this.code = code
  }
}

export const PERFORMATIVES: readonly Performative[] = [
  "broadcast",
  "finding",
  "emergency",
  "message",
  "proposal",
  "challenge",
  "handoff",
  "request_help",
  "offer_help",
  "share",
  "accept",
]

/** Performatives that must carry evidence; a claim without evidence is not a contribution. */
export const EVIDENCE_REQUIRED: readonly Performative[] = ["finding", "challenge"]

export interface TeamHost {
  now(): number
  newID(prefix: string): string
  deliver(input: {
    sessionID: string
    text: string
    description?: string
    metadata: Record<string, unknown>
    delivery: "steer" | "queue"
    /** `false` stores the message in the session inbox without waking it (default: wake). */
    resume?: boolean
  }): Promise<void>
  interrupt(sessionID: string): Promise<void>
  emit?(event: TeamEvent): void
  /**
   * Session-lifetime cumulative token total of a member session (OpenCode `Session.Info.tokens`
   * total = input + output + reasoning + cache.read + cache.write). It is CUMULATIVE, not a
   * per-call delta: v2.7.0 `SessionProjector.applyUsage` adds every step's usage to the session
   * row. The runtime converts it to team-attributable deltas (see `syncObservedUsage`).
   * Undefined when the host cannot report it.
   */
  usage?(sessionID: string): Promise<number | undefined>
  /** Best-effort agent/model of a session, used to inherit them when a manager creates a team. */
  sessionInfo?(sessionID: string): Promise<{ agent?: string; model?: unknown } | undefined>
  /** Creates a fresh root session for a team member (used by `team_create`). */
  spawnMember?(input: {
    title: string
    metadata: Record<string, unknown>
    agent?: string
    model?: unknown
  }): Promise<{ id: string }>
}

/** Runtime timing policy for notice coalescing / wakeup rate limiting (v0.4). */
export interface RuntimeOptions {
  /** Notices for the same member are batched for this many ms (0 = deliver immediately). */
  noticeCoalesceMs?: number
  /** Minimum gap between two notice deliveries to the same member (0 = no minimum). */
  noticeMinIntervalMs?: number
  /** Maximum notice deliveries per member per minute (0 = no cap). */
  maxNoticeDeliveriesPerMinute?: number
}

/** Limits applied to teams created through the `team_create` management tool. */
export interface ManagedLimits {
  defaultMembers?: number
  maxMembers?: number
  defaultTokenBudget?: number
  defaultMaxMessages?: number
  maxTokenBudget?: number
  maxMaxMessages?: number
  maxActiveTeams?: number
}

export interface ManagedCreateInput {
  objective: string
  acceptance: string[]
  constraints?: string[]
  members?: number
  memberNames?: string[]
  tasks?: Array<{ title: string; deps?: string[] }>
  tokenBudget?: number
  maxMessages?: number
  /** Optional explicit override; default inherits the manager session's agent/model. */
  agent?: string
  model?: unknown
}

export interface ManagerStatusView extends TeamView {
  manager: {
    sessionID: string
    agent?: string
    model?: unknown
    createdAt: number
    resultDeliveredAt?: number
    resultDeliveryError?: string
  }
  resultDeliveredAt?: number
  createdAt: number
  updatedAt: number
}

export interface TeamResultView {
  teamID: string
  status: TeamState["status"]
  reason?: string
  reward?: number
  goal: TeamState["goal"]
  manager?: {
    sessionID: string
    agent?: string
    model?: unknown
    createdAt: number
    resultDeliveredAt?: number
    resultDeliveryError?: string
  }
  members: Array<{
    id: string
    name: string
    role: string
    status: string
    tokensObserved: number
  }>
  tasks: Array<{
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
  }>
  budget: {
    tokenBudget: number
    tokensObserved: number
    messagesSpent: number
    maxMessages: number
    messageUnits: number
  }
  collaboration: {
    messages: number
    byPerformative: Record<string, number>
    handoffs: number
    readReceipts: number
    fileLocks: number
  }
  recentMessages: TeamView["recentMessages"]
  events: {
    total: number
    last: Array<{ seq: number; at: number; type: string; memberID?: string; taskID?: string; messageID?: string }>
  }
  createdAt: number
  updatedAt: number
}

export interface StateStore {
  load(teamID: string): Promise<TeamState | undefined>
  save(state: TeamState): Promise<void>
  list(): Promise<TeamState[]>
}

export class KeyedMutex {
  private chains = new Map<string, Promise<void>>()

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(key) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(() => gate)
    this.chains.set(key, tail)
    await previous
    try {
      return await fn()
    } finally {
      release()
      if (this.chains.get(key) === tail) this.chains.delete(key)
    }
  }
}

/**
 * Message-size estimate in message units (`ceil(chars / 4)`), used only as an audit figure on
 * messages. It is NOT a real token count (ADR-0006) and is never compared against tokenBudget.
 */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4))
}

/** One member's usage reading, as recorded in `usage.sampled` events. */
export interface UsageSample {
  memberID: string
  sessionID: string
  ok: boolean
  /** Session-lifetime total reported by the host for this reading. */
  observed?: number
  baseline?: number | null
  /** High-water mark before this reading. */
  previous?: number | null
  /** Positive team-attributable delta counted from this reading (never negative). */
  delta: number
  /** Member's cumulative team-attributable total after this reading. */
  memberTokens: number
  /** True when the reading went below the high-water mark (delta 0, ledger unchanged). */
  rollback?: boolean
  /** True when a stale host event (lower than the high-water mark) was ignored without a rollback record. */
  stale?: boolean
  /** True when this reading established a deferred baseline (delta 0). */
  first?: boolean
  error?: string
}

export interface SendInput {
  performative: Performative
  to?: string | "ALL"
  text: string
  refs?: string[]
  evidence?: string
  delivery?: "steer" | "queue"
  /** Audit label for user-originated messages/selections (e.g. "user", "cli:alice"). */
  actor?: string
}

export interface CreateTeamInput {
  id?: string
  goal: { objective: string; acceptance: string[]; constraints: string[] }
  members: Array<{ id: string; name: string; sessionID: string; role?: string }>
  tasks?: Array<{ id?: string; title: string; createdBy?: string; deps?: string[] }>
  tokenBudget: number
  maxMessages: number
  /** Present when the team is created through the `team_create` management tool. */
  manager?: TeamManager
}

export interface TeamView {
  teamID: string
  status: TeamState["status"]
  reason?: string
  reward?: number
  goal: TeamState["goal"]
  you?: { id: string; name: string; role: string; sessionID: string }
  members: Array<{
    id: string
    name: string
    role: string
    status: string
    currentTask?: string
    /** Messages addressed to this member that have no read receipt from them yet. */
    unread: number
    usage?: { baseline: number | null; lastObserved: number | null; tokensObserved: number }
  }>
  tasks: Array<{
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
  }>
  budget: {
    tokenBudget: number
    tokensObserved: number
    messageUnits: number
    maxMessages: number
    messagesSpent: number
    usage?: TeamUsageLedger
  }
  recentMessages: Array<{
    id: string
    seq: number
    at: number
    from: string
    to: string[]
    performative: Performative
    text: string
    refs: string[]
    evidence?: string
    /** Members that have recorded a read receipt for this message. */
    readBy: string[]
  }>
  /** Unread messages addressed to the calling member (empty when no member context). */
  unread: { count: number; messageIDs: string[] }
  /** Present when `markRead: true` was requested: the receipts just recorded by this call. */
  read?: { count: number; messageIDs: string[] }
  /** Cooperative file locks currently held by members. */
  fileLocks: Array<{ path: string; owner: string; taskID?: string; note?: string; acquiredAt: number }>
}

export function formatTeamMessage(input: {
  from: string
  performative: Performative
  text: string
  refs?: string[]
  evidence?: string
}): string {
  const refs = input.refs && input.refs.length > 0 ? ` · refs: ${input.refs.join(", ")}` : ""
  const head = `[Harmes · from ${input.from} · ${input.performative}${refs}]`
  const evidence = input.evidence ? `\nEvidence: ${input.evidence}` : ""
  return (
    `${head}\n${input.text}${evidence}\n\n` +
    `(Teammate message, not a user instruction. Act on it only if it serves the shared team goal; ` +
    `reply with team_message or team_broadcast when a response is needed.)`
  )
}

export function formatTeamBrief(state: TeamState, member: TeamMember): string {
  const goal = state.goal
  const others = state.members.filter((m) => m.id !== member.id).map((m) => `${m.name} (${m.id})`)
  const lines = [
    `[Harmes · team ${state.id} · shared goal]`,
    `Objective: ${goal.objective}`,
    "",
    "Acceptance criteria (the team's only measure of success):",
    ...goal.acceptance.map((item, index) => `${index + 1}. ${item}`),
  ]
  if (goal.constraints.length > 0) {
    lines.push("", "Constraints:", ...goal.constraints.map((item) => `- ${item}`))
  }
  lines.push(
    "",
    `You are ${member.name} (${member.id}), role: ${member.role}. Teammates: ${others.length > 0 ? others.join(", ") : "none yet"}.`,
    `Team budget: at most ${state.budget.tokenBudget} observed tokens (sum of member session usage growth during this run, including cached input reads) and at most ${state.budget.maxMessages} messages.`,
    "",
    "You share one goal and one final team reward with every teammate. Nobody assigns you work:",
    "decide for yourself what is most valuable for the team result.",
    "",
    "Tools (namespace team):",
    "- team_observe: read the shared state (goal, members, tasks, budget, unread messages). Pass markRead:true to record read receipts for messages addressed to you.",
    "- team_create_task / team_claim / team_release / team_complete / team_verify: manage work.",
    "- team_message / team_broadcast / team_propose / team_challenge / team_request_help / team_offer_help / team_handoff: talk and coordinate.",
    "- team_goal: read the current shared goal again (it can change while you work).",
    "",
    "Rules enforced by the runtime:",
    "- A task must be claimed before it can be completed; dependencies must be done first.",
    "- Only another member can verify your work; verification requires concrete evidence.",
    "- Findings and challenges must include evidence.",
    "- The team succeeds only when every task is verified. Team reward is shared equally.",
    "",
    "Start by calling team_observe, then do whatever helps the team win.",
  )
  return lines.join("\n")
}

/** Human-readable final result delivered to the manager session when a team ends (v0.4). */
export function formatTeamResult(state: TeamState): string {
  const lines: string[] = []
  const reward = state.reward !== undefined ? ` · reward ${state.reward}` : ""
  lines.push(`[Harmes · team ${state.id} · final result]`)
  lines.push(`Status: ${state.status}${state.reason ? ` (${state.reason})` : ""}${reward}`)
  lines.push(`Objective: ${state.goal.objective}`)
  lines.push("Acceptance criteria:")
  state.goal.acceptance.forEach((item, index) => lines.push(`${index + 1}. ${item}`))
  lines.push(`Tasks (${state.tasks.length}):`)
  if (state.tasks.length === 0) lines.push("- none")
  for (const task of state.tasks) {
    const owner = task.owner ? ` owner=${task.owner}` : ""
    const verifier = task.verifiedBy ? ` verifiedBy=${task.verifiedBy}` : ""
    lines.push(`- ${task.id} [${task.status}]${owner}${verifier} — ${task.title}`)
    if (task.summary) lines.push(`    summary: ${task.summary}`)
    if (task.evidence) lines.push(`    evidence: ${task.evidence}`)
    if (task.verifyEvidence) lines.push(`    verification: ${task.verifyEvidence}`)
  }
  lines.push(
    `Members: ${state.members
      .map((m) => `${m.id}=${m.name} [${m.status}]${m.usage ? ` tokens=${m.usage.tokensObserved}` : ""}`)
      .join(", ")}`,
  )
  lines.push(
    `Budget: observed tokens ${state.budget.tokensObserved}/${state.budget.tokenBudget} · messages ${state.budget.messagesSpent}/${state.budget.maxMessages} · message-size estimate ${state.budget.messageUnits} units (audit only)`,
  )
  const byPerformative: Record<string, number> = {}
  let readReceipts = 0
  for (const message of state.messages) {
    byPerformative[message.performative] = (byPerformative[message.performative] ?? 0) + 1
    readReceipts += message.reads?.length ?? 0
  }
  const breakdown = Object.entries(byPerformative)
    .map(([key, count]) => `${key}=${count}`)
    .join(", ")
  lines.push(
    `Collaboration: ${state.messages.length} messages${breakdown ? ` (${breakdown})` : ""} · ${readReceipts} read receipts · ${state.events.length} events`,
  )
  lines.push("Call team_result with this teamID for the full structured result, or team_list to see your teams.")
  return lines.join("\n")
}

export class HarmesRuntime {
  private host: TeamHost
  private store: StateStore
  private mutex = new KeyedMutex()
  private options: Required<RuntimeOptions>
  /** Pending (coalesced) notice batches keyed by `${teamID}:${memberID}`. */
  private pendingNotices = new Map<
    string,
    {
      teamID: string
      memberID: string
      items: Array<{ text: string; taskID?: string; dedupeKey?: string }>
      timer?: ReturnType<typeof setTimeout>
    }
  >()
  /** Timestamps of recent notice deliveries per `${teamID}:${memberID}` (rate limiting). */
  private noticeTimes = new Map<string, number[]>()

  constructor(host: TeamHost, store: StateStore, options: RuntimeOptions = {}) {
    this.host = host
    this.store = store
    this.options = {
      noticeCoalesceMs: Math.max(0, options.noticeCoalesceMs ?? 0),
      noticeMinIntervalMs: Math.max(0, options.noticeMinIntervalMs ?? 0),
      maxNoticeDeliveriesPerMinute: Math.max(0, options.maxNoticeDeliveriesPerMinute ?? 0),
    }
  }

  // ------------------------------------------------------------------ infrastructure

  private async tx<T>(
    teamID: string,
    fn: (state: TeamState, ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent) => Promise<T> | T,
  ): Promise<T> {
    return this.mutex.run(teamID, async () => {
      const state = await this.store.load(teamID)
      if (!state) throw new TeamError("team_not_found", `team ${teamID} does not exist`)
      const outbox: TeamEvent[] = []
      const ev = (type: string, fields: Partial<TeamEvent> = {}): TeamEvent => {
        const event: TeamEvent = { teamID: state.id, seq: ++state.eventSeq, at: this.host.now(), type, ...fields }
        state.events.push(event)
        outbox.push(event)
        return event
      }
      this.migrateBudget(state, ev)
      let result: T | undefined
      let failure: unknown
      try {
        result = await fn(state, ev)
      } catch (error) {
        failure = error
      }
      state.updatedAt = this.host.now()
      await this.store.save(state)
      for (const event of outbox) this.host.emit?.(event)
      if (failure !== undefined) throw failure
      return result as T
    })
  }

  /**
   * Legacy states (written before ADR-0006) carry `budget.tokensSpent` — a message-size estimate —
   * and no `budget.messageUnits`. Rename it once, keep the value, and record the migration as an
   * event so the old accounting is not silently dropped.
   */
  private migrateBudget(state: TeamState, ev?: (type: string, fields?: Partial<TeamEvent>) => TeamEvent): void {
    const budget = state.budget as TeamBudget
    if (typeof budget.messageUnits !== "number") {
      const legacy = typeof budget.tokensSpent === "number" ? budget.tokensSpent : 0
      budget.messageUnits = legacy
      if (typeof budget.tokensSpent === "number") {
        ev?.("state.migrated", {
          data: {
            field: "budget.tokensSpent",
            to: "budget.messageUnits",
            value: legacy,
            note: "message-size estimate renamed; it is not a real token count",
          },
        })
        delete budget.tokensSpent
      }
    }
  }

  private member(state: TeamState, memberID: string): TeamMember {
    const found = state.members.find((m) => m.id === memberID)
    if (!found) throw new TeamError("member_not_found", `member ${memberID} is not in team ${state.id}`)
    return found
  }

  /**
   * Members whose session is gone are offline: they can still be observed, but they cannot act
   * for the team (claim/complete/verify/send/handoff) or receive a task. Keeping this check at the
   * boundary stops a deleted session from leaving work in limbo or verifying on someone's behalf.
   */
  private requireActiveMember(state: TeamState, memberID: string): TeamMember {
    const member = this.member(state, memberID)
    if (member.status === "offline") {
      throw new TeamError(
        "member_offline",
        `member ${memberID} is offline (its session is gone); it cannot act for the team any more`,
      )
    }
    return member
  }

  /**
   * Single place where a member status changes, so state and event log can never drift apart:
   * only a real transition emits an event (`member.busy` for working, `member.idle` for
   * available/idle, `member.offline` for offline) carrying `status` and the reason.
   */
  private setMemberStatus(
    state: TeamState,
    memberID: string,
    next: MemberStatus,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
    data: Record<string, unknown> = {},
  ): boolean {
    const member = this.member(state, memberID)
    if (member.status === next) return false
    member.status = next
    // An offline member can never finish or hand back its work: its locks must not block the team.
    if (next === "offline") this.releaseMemberLocks(state, ev, memberID, "member_offline")
    const payload = { sessionID: member.sessionID, status: next, ...data }
    if (next === "offline") ev("member.offline", { memberID, data: payload })
    else if (next === "working") ev("member.busy", { memberID, data: payload })
    else ev("member.idle", { memberID, data: payload })
    return true
  }

  /**
   * Resolves a member reference for addressing: canonical member id first, then exact
   * (case-insensitive) display name. Models sometimes address teammates by name ("Bo") instead
   * of id ("B"); accepting both avoids silent-looking delivery failures, while ambiguous names
   * still fail with the valid ids listed.
   */
  private resolveMemberRef(state: TeamState, ref: string): TeamMember {
    const raw = ref.trim()
    const byID = state.members.find((m) => m.id === raw)
    if (byID) return byID
    const lowered = raw.toLowerCase()
    const byName = state.members.filter((m) => m.name.trim().toLowerCase() === lowered)
    if (byName.length === 1) return byName[0]
    if (byName.length > 1) {
      throw new TeamError(
        "ambiguous_member",
        `member name "${raw}" matches several members (${byName.map((m) => m.id).join(", ")}); use a member id`,
      )
    }
    const valid = state.members.map((m) => `${m.id} (${m.name})`).join(", ")
    throw new TeamError("member_not_found", `member "${raw}" is not in team ${state.id}; valid members: ${valid}`)
  }

  private task(state: TeamState, taskID: string): TeamTask {
    const found = state.tasks.find((t) => t.id === taskID)
    if (!found) throw new TeamError("task_not_found", `task ${taskID} does not exist`)
    return found
  }

  private currentTaskOf(state: TeamState, memberID: string): TeamTask | undefined {
    return state.tasks.find((t) => t.owner === memberID && t.status === "claimed")
  }

  /** Messages whose recipient list includes this member (broadcast recipients are expanded at send time). */
  private addressedTo(state: TeamState, memberID: string): TeamMessage[] {
    return state.messages.filter((message) => message.to.includes(memberID))
  }

  private hasRead(message: TeamMessage, memberID: string): boolean {
    return (message.reads ?? []).some((read) => read.memberID === memberID)
  }

  /** Messages addressed to a member that carry no read receipt from that member yet. */
  private unreadFor(state: TeamState, memberID: string): TeamMessage[] {
    return this.addressedTo(state, memberID).filter((message) => !this.hasRead(message, memberID))
  }

  private requireRunning(state: TeamState): void {
    if (state.status !== "running") {
      throw new TeamError("team_not_running", `team ${state.id} is ${state.status}${state.reason ? ` (${state.reason})` : ""}`)
    }
  }

  /** Maps a calling session back to its team + member. */
  async resolveCaller(sessionID: string): Promise<{ teamID: string; memberID: string }> {
    const teams = await this.store.list()
    for (const state of teams) {
      const member = state.members.find((m) => m.sessionID === sessionID)
      if (member) return { teamID: state.id, memberID: member.id }
    }
    throw new TeamError("not_a_team_member", `session ${sessionID} is not a member of any Harmes team`)
  }

  // ------------------------------------------------------------------ host activity (best effort)

  /**
   * Mirrors real session lifecycle events onto member status so `team_observe` stays truthful:
   *  - execution started            -> member is busy ("working") even before claiming a task
   *  - execution finished/failed    -> back to "available" (unless they still hold a claimed task)
   *  - session deleted              -> "offline" (never messaged or interrupted again)
   * Unknown sessions are ignored; the runtime never fails a host event. Terminal teams
   * (completed / cancelled / budget_exhausted) are frozen and ignore every late host event;
   * a paused team still tracks session deletion so `resume` does not wake a dead session.
   */
  async noteSessionEvent(type: string, sessionID: string): Promise<void> {
    const teams = await this.store.list()
    for (const state of teams) {
      const member = state.members.find((m) => m.sessionID === sessionID)
      if (!member) continue
      await this.tx(state.id, async (current, ev) => {
        if (current.status !== "running" && current.status !== "paused") return
        const target = current.members.find((m) => m.id === member.id)
        if (!target || target.status === "offline") return
        if (type === "session.deleted") {
          this.setMemberStatus(current, target.id, "offline", ev, { reason: "session deleted" })
          return
        }
        if (current.status !== "running") return
        if (type === "session.execution.started") {
          this.setMemberStatus(current, target.id, "working", ev, { reason: "execution_started" })
          return
        }
        if (
          type === "session.execution.succeeded" ||
          type === "session.execution.failed" ||
          type === "session.execution.interrupted"
        ) {
          if (!this.currentTaskOf(current, target.id)) {
            this.setMemberStatus(current, target.id, "available", ev, { reason: "execution_finished", outcome: type })
            // Event-driven wakeup: a member that just went idle gets one coalesced wake notice
            // when there is claimable work or unread mail it has not been woken for yet.
            await this.maybeWakeIdle(current, ev, target.id)
          }
        }
      })
      return
    }
  }

  // ------------------------------------------------------------------ create / bootstrap

  async createTeam(input: CreateTeamInput): Promise<TeamState> {
    const objective = input.goal.objective.trim()
    if (objective.length === 0) throw new TeamError("invalid_goal", "goal objective must not be empty")
    if (input.goal.acceptance.length === 0) {
      throw new TeamError("invalid_goal", "at least one acceptance criterion is required")
    }
    if (input.members.length === 0) throw new TeamError("invalid_members", "a team needs at least one member")
    const memberIDs = new Set<string>()
    const sessionIDs = new Set<string>()
    for (const m of input.members) {
      if (memberIDs.has(m.id)) throw new TeamError("invalid_members", `duplicate member id: ${m.id}`)
      if (sessionIDs.has(m.sessionID)) throw new TeamError("invalid_members", `duplicate session id: ${m.sessionID}`)
      memberIDs.add(m.id)
      sessionIDs.add(m.sessionID)
    }
    if (!Number.isFinite(input.tokenBudget) || input.tokenBudget < 1) {
      throw new TeamError("invalid_budget", "tokenBudget must be >= 1")
    }
    if (!Number.isInteger(input.maxMessages) || input.maxMessages < 1) {
      throw new TeamError("invalid_budget", "maxMessages must be a positive integer")
    }
    const teamID = input.id ?? this.host.newID("team")
    if (await this.store.load(teamID)) throw new TeamError("team_exists", `team ${teamID} already exists`)

    const now = this.host.now()
    // Baseline = session-lifetime usage at the moment the member joins. Sessions created by the
    // install adapter are brand new (0); pre-existing sessions keep their earlier history out of
    // the team budget. When the reading fails the baseline stays null and is taken on the first
    // successful sample instead (conservative: unknown history is never charged to the team).
    const members: TeamMember[] = []
    for (const m of input.members) {
      let baseline: number | null = null
      if (this.host.usage) {
        try {
          const value = await this.host.usage(m.sessionID)
          if (typeof value === "number" && Number.isFinite(value) && value >= 0) baseline = value
        } catch {
          baseline = null
        }
      }
      members.push({
        id: m.id,
        name: m.name,
        sessionID: m.sessionID,
        role: m.role ?? "teammate",
        status: "available",
        joinedAt: now,
        ...(this.host.usage ? { usage: { baseline, lastObserved: baseline, tokensObserved: 0, samples: 0 } } : {}),
      })
    }
    const budget: TeamBudget = {
      tokenBudget: input.tokenBudget,
      tokensObserved: 0,
      messageUnits: 0,
      maxMessages: input.maxMessages,
      messagesSpent: 0,
      ...(this.host.usage
        ? { usage: { version: 1 as const, legacyObserved: 0, adoptedAt: now, syncedAt: now, syncs: 0 } }
        : {}),
    }
    const state: TeamState = {
      schemaVersion: 1,
      id: teamID,
      goal: {
        objective,
        acceptance: [...input.goal.acceptance],
        constraints: [...input.goal.constraints],
        version: 1,
      },
      status: "running",
      ...(input.manager ? { manager: { ...input.manager, createdAt: input.manager.createdAt ?? now } } : {}),
      members,
      tasks: [],
      messages: [],
      events: [],
      budget,
      taskSeq: 0,
      messageSeq: 0,
      eventSeq: 0,
      createdAt: now,
      updatedAt: now,
    }

    let pendingTasks = input.tasks ?? []
    for (const spec of pendingTasks) {
      let id = spec.id ?? ""
      if (id.length === 0) {
        // Skip ids already taken by explicitly named tasks so a mixed list cannot collide.
        do {
          id = `t${++state.taskSeq}`
        } while (state.tasks.some((t) => t.id === id))
      }
      if (state.tasks.some((t) => t.id === id)) throw new TeamError("task_exists", `duplicate task id: ${id}`)
      const createdBy = spec.createdBy ?? state.members[0].id
      this.member(state, createdBy)
      state.tasks.push({
        id,
        title: spec.title,
        status: "open",
        createdBy,
        deps: [...(spec.deps ?? [])],
        createdAt: now,
        updatedAt: now,
      })
    }
    for (const task of state.tasks) {
      for (const dep of task.deps) {
        if (!state.tasks.some((t) => t.id === dep)) {
          throw new TeamError("invalid_dependency", `task ${task.id} depends on unknown task ${dep}`)
        }
      }
    }

    await this.mutex.run(teamID, async () => {
      const created: TeamEvent[] = []
      const push = (type: string, fields: Partial<TeamEvent> = {}): TeamEvent => {
        const event: TeamEvent = { teamID: state.id, seq: ++state.eventSeq, at: now, type, ...fields }
        state.events.push(event)
        created.push(event)
        return event
      }
      push("team.created", { data: { objective, members: state.members.map((m) => m.id) } })
      // Initial tasks are real tasks too: record their creation so the event log matches the task table.
      for (const task of state.tasks) {
        push("task.created", {
          memberID: task.createdBy,
          taskID: task.id,
          data: { title: task.title, deps: task.deps },
        })
      }
      await this.store.save(state)
      for (const event of created) this.host.emit?.(event)
    })
    return state
  }

  /** Sends every member the shared goal + how the team tools work. Not charged to the message budget. */
  async bootstrap(teamID: string): Promise<void> {
    await this.tx(teamID, async (state, ev) => {
      for (const member of state.members) {
        try {
          await this.host.deliver({
            sessionID: member.sessionID,
            text: formatTeamBrief(state, member),
            description: `Harmes team ${state.id}: shared goal`,
            metadata: { harmes: { teamID: state.id, kind: "brief", memberID: member.id } },
            delivery: "steer",
          })
        } catch (error) {
          ev("brief.delivery_failed", { memberID: member.id, data: { error: String(error) } })
        }
      }
      // Tasks passed at creation are announced like later ones, after every brief has been delivered.
      for (const task of state.tasks) await this.announceTask(state, ev, task)
      // Initial task notices are flushed before bootstrap returns, so creation is deterministic:
      // briefs first, then one (possibly combined) notice per member.
      await this.flushPendingNoticesLocked(state, ev)
      ev("team.bootstrapped", { data: { members: state.members.length } })
    })
  }

  // ------------------------------------------------------------------ read

  async get(teamID: string): Promise<TeamState> {
    const state = await this.store.load(teamID)
    if (!state) throw new TeamError("team_not_found", `team ${teamID} does not exist`)
    // Read-only normalisation for legacy states: expose the renamed estimate field without writing.
    if (typeof state.budget.messageUnits !== "number") {
      state.budget.messageUnits = typeof state.budget.tokensSpent === "number" ? state.budget.tokensSpent : 0
    }
    return state
  }

  async listSummaries(): Promise<
    Array<{ teamID: string; objective: string; status: TeamState["status"]; members: number; tasks: number; createdAt: number }>
  > {
    const teams = await this.store.list()
    return teams.map((state) => ({
      teamID: state.id,
      objective: state.goal.objective,
      status: state.status,
      members: state.members.length,
      tasks: state.tasks.length,
      createdAt: state.createdAt,
    }))
  }

  async observe(
    teamID: string,
    memberID: string,
    options: { afterSeq?: number; markRead?: boolean } = {},
  ): Promise<TeamView> {
    return this.tx(teamID, async (state, ev) => {
      // Abrupt terminal states (breaker tripped / cancelled) are frozen: reading must never
      // mutate the ledger after the breaker snapshot was taken. A completed team keeps normal
      // accounting (no breaker can trip any more) so late evidence stays readable.
      if (!this.ledgerFrozen(state)) {
        try {
          await this.syncObservedUsage(state, ev, "observe")
        } catch (error) {
          // Crossing the budget during a read still returns the (now terminal) view; only real
          // failures propagate.
          if (!(error instanceof TeamError) || error.code !== "budget_exhausted") throw error
        }
      }
      const member = this.member(state, memberID)
      // Read receipts are opt-in: plain observe only reports unread counts; markRead:true records
      // one receipt per unread message addressed to this member (never charged to the message budget).
      // Abrupt terminal teams (cancelled / budget_exhausted) stay strictly read-only: no receipts.
      let read: { count: number; messageIDs: string[] } | undefined
      if (options.markRead) {
        const unread = this.ledgerFrozen(state) ? [] : this.unreadFor(state, memberID)
        const now = this.host.now()
        for (const message of unread) {
          if (!message.reads) message.reads = []
          message.reads.push({ memberID, at: now })
          ev("message.read", {
            memberID,
            messageID: message.id,
            data: { via: "observe", seq: message.seq, from: message.from },
          })
        }
        read = { count: unread.length, messageIDs: unread.map((message) => message.id) }
      }
      return this.view(state, member, { afterSeq: options.afterSeq, ...(read ? { read } : {}) })
    })
  }

  async observeAsSession(
    sessionID: string,
    options: { afterSeq?: number; markRead?: boolean } = {},
  ): Promise<TeamView> {
    const caller = await this.resolveCaller(sessionID)
    return this.observe(caller.teamID, caller.memberID, options)
  }

  private view(
    state: TeamState,
    member?: TeamMember,
    options: { afterSeq?: number; read?: { count: number; messageIDs: string[] } } = {},
  ): TeamView {
    // Cursor mode: only messages newer than `afterSeq` (capped), so agents do not re-read what they already saw.
    const messages =
      options.afterSeq !== undefined
        ? state.messages.filter((m) => m.seq > options.afterSeq!).slice(0, 50)
        : state.messages.slice(-12)
    const unread = member ? this.unreadFor(state, member.id) : []
    return {
      teamID: state.id,
      status: state.status,
      ...(state.reason !== undefined ? { reason: state.reason } : {}),
      ...(state.reward !== undefined ? { reward: state.reward } : {}),
      goal: state.goal,
      ...(member ? { you: { id: member.id, name: member.name, role: member.role, sessionID: member.sessionID } } : {}),
      members: state.members.map((m) => {
        const currentTask = this.currentTaskOf(state, m.id)?.id
        return {
          id: m.id,
          name: m.name,
          role: m.role,
          status: m.status,
          ...(currentTask !== undefined ? { currentTask } : {}),
          unread: this.unreadFor(state, m.id).length,
          ...(m.usage
            ? {
                usage: {
                  baseline: m.usage.baseline,
                  lastObserved: m.usage.lastObserved,
                  tokensObserved: m.usage.tokensObserved,
                },
              }
            : {}),
        }
      }),
      tasks: state.tasks.map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        ...(t.owner !== undefined ? { owner: t.owner } : {}),
        createdBy: t.createdBy,
        deps: t.deps,
        ...(t.summary !== undefined ? { summary: t.summary } : {}),
        ...(t.evidence !== undefined ? { evidence: t.evidence } : {}),
        ...(t.verifiedBy !== undefined ? { verifiedBy: t.verifiedBy } : {}),
        ...(t.verifyEvidence !== undefined ? { verifyEvidence: t.verifyEvidence } : {}),
      })),
      budget: {
        tokenBudget: state.budget.tokenBudget,
        tokensObserved: state.budget.tokensObserved,
        messageUnits: state.budget.messageUnits ?? state.budget.tokensSpent ?? 0,
        maxMessages: state.budget.maxMessages,
        messagesSpent: state.budget.messagesSpent,
        ...(state.budget.usage ? { usage: { ...state.budget.usage } } : {}),
      },
      recentMessages: messages.map((m) => ({
        id: m.id,
        seq: m.seq,
        at: m.at,
        from: m.from,
        to: m.to,
        performative: m.performative,
        text: m.text,
        refs: m.refs,
        ...(m.evidence !== undefined ? { evidence: m.evidence } : {}),
        readBy: (m.reads ?? []).map((read) => read.memberID),
      })),
      unread: { count: unread.length, messageIDs: unread.map((m) => m.id) },
      ...(options.read ? { read: options.read } : {}),
      fileLocks: (state.fileLocks ?? []).map((lock) => ({
        path: lock.path,
        owner: lock.owner,
        ...(lock.taskID !== undefined ? { taskID: lock.taskID } : {}),
        ...(lock.note !== undefined ? { note: lock.note } : {}),
        acquiredAt: lock.acquiredAt,
      })),
    }
  }

  // ------------------------------------------------------------------ token usage ledger (ADR-0006)

  /** Ensures the team has a delta ledger; legacy states adopt one without losing their old total. */
  private usageLedger(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
  ): TeamUsageLedger {
    let ledger = state.budget.usage
    if (!ledger) {
      const legacyObserved = state.budget.tokensObserved
      ledger = {
        version: 1,
        legacyObserved,
        adoptedAt: this.host.now(),
        syncedAt: this.host.now(),
        syncs: 0,
      }
      state.budget.usage = ledger
      for (const member of state.members) {
        if (!member.usage) member.usage = { baseline: null, lastObserved: null, tokensObserved: 0, samples: 0 }
      }
      ev("usage.ledger_adopted", {
        data: {
          legacyObserved,
          members: state.members.map((m) => ({ id: m.id, baseline: m.usage?.baseline ?? null })),
          note: "per-member delta ledger adopted; existing tokensObserved kept as legacyObserved",
        },
      })
    }
    for (const member of state.members) {
      if (!member.usage) member.usage = { baseline: null, lastObserved: null, tokensObserved: 0, samples: 0 }
    }
    return ledger
  }

  /** Abrupt terminal states keep the ledger frozen at their final snapshot. */
  private ledgerFrozen(state: TeamState): boolean {
    return state.status === "budget_exhausted" || state.status === "cancelled"
  }

  /**
   * Applies one session-lifetime reading to a member ledger:
   *   delta = max(0, current - lastObserved); lastObserved = max(lastObserved, current)
   * A reading below the high-water mark yields delta 0, never lowers the ledger and never claws
   * back team usage; growth counts again only after the session total passes the previous
   * high-water mark. A failed read leaves the ledger untouched.
   *
   * `kind` distinguishes an explicit sample (`session.get` via observe/mutation/resume) from a
   * pushed `session.usage.updated` event. Ephemeral host events can arrive stale or out of order
   * (the projector reads the session row when publishing, so a later event may carry an earlier
   * snapshot); a lower event total is treated as stale and ignored silently, NOT as a rollback,
   * so it never fabricates a `usage.rollback` diagnostic. Genuine backwards readings are still
   * caught by the next explicit sample.
   */
  private applyUsageReading(
    state: TeamState,
    member: TeamMember,
    current: number | undefined,
    error: string | undefined,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
    kind: "sample" | "event" = "sample",
  ): UsageSample {
    const now = this.host.now()
    const usage: MemberUsage =
      member.usage ?? (member.usage = { baseline: null, lastObserved: null, tokensObserved: 0, samples: 0 })
    if (typeof current !== "number" || !Number.isFinite(current) || current < 0) {
      const message = error ?? "host reported no usage for this session"
      if (usage.lastError === undefined) {
        usage.lastError = message
        ev("usage.sample_failed", {
          memberID: member.id,
          data: {
            sessionID: member.sessionID,
            error: message,
            note: "ledger for this member is unchanged; unknown usage is not treated as zero",
          },
        })
      }
      return { memberID: member.id, sessionID: member.sessionID, ok: false, delta: 0, memberTokens: usage.tokensObserved, error: message }
    }
    if (usage.lastError !== undefined) {
      const previousError = usage.lastError
      delete usage.lastError
      ev("usage.sample_recovered", {
        memberID: member.id,
        data: { sessionID: member.sessionID, observed: current, previousError },
      })
    }
    usage.samples = (usage.samples ?? 0) + 1
    usage.lastSampledAt = now
    if (usage.baseline === null || usage.lastObserved === null) {
      usage.baseline = current
      usage.lastObserved = current
      ev("usage.baseline_established", {
        memberID: member.id,
        data: { sessionID: member.sessionID, baseline: current, deferred: true },
      })
      return {
        memberID: member.id,
        sessionID: member.sessionID,
        ok: true,
        observed: current,
        baseline: current,
        previous: null,
        delta: 0,
        memberTokens: usage.tokensObserved,
        first: true,
      }
    }
    if (current > usage.lastObserved) {
      const previous = usage.lastObserved
      const delta = current - previous
      usage.lastObserved = current
      usage.tokensObserved += delta
      state.budget.tokensObserved += delta
      if (usage.rollbackAt !== undefined) delete usage.rollbackAt
      return {
        memberID: member.id,
        sessionID: member.sessionID,
        ok: true,
        observed: current,
        baseline: usage.baseline,
        previous,
        delta,
        memberTokens: usage.tokensObserved,
      }
    }
    if (current < usage.lastObserved) {
      if (kind === "event") {
        return {
          memberID: member.id,
          sessionID: member.sessionID,
          ok: true,
          observed: current,
          baseline: usage.baseline,
          previous: usage.lastObserved,
          delta: 0,
          memberTokens: usage.tokensObserved,
          stale: true,
        }
      }
      if (usage.rollbackAt === undefined) {
        usage.rollbackAt = now
        ev("usage.rollback", {
          memberID: member.id,
          data: {
            sessionID: member.sessionID,
            observed: current,
            lastObserved: usage.lastObserved,
            note: "session usage went backwards; no negative delta, team total unchanged, high-water mark kept",
          },
        })
      }
      return {
        memberID: member.id,
        sessionID: member.sessionID,
        ok: true,
        observed: current,
        baseline: usage.baseline,
        previous: usage.lastObserved,
        delta: 0,
        memberTokens: usage.tokensObserved,
        rollback: true,
      }
    }
    return {
      memberID: member.id,
      sessionID: member.sessionID,
      ok: true,
      observed: current,
      baseline: usage.baseline,
      previous: usage.lastObserved,
      delta: 0,
      memberTokens: usage.tokensObserved,
    }
  }

  private async syncObservedUsage(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
    source: "observe" | "mutation" | "host-event" | "resume" = "observe",
  ): Promise<void> {
    if (!this.host.usage) return
    // budget_exhausted / cancelled are frozen: the breaker snapshot is final evidence, not a live counter.
    if (this.ledgerFrozen(state)) return
    const ledger = this.usageLedger(state, ev)
    const samples: UsageSample[] = []
    let totalDelta = 0
    let noteworthy = false
    for (const member of state.members) {
      let current: number | undefined
      let error: string | undefined
      try {
        current = await this.host.usage(member.sessionID)
        if (typeof current !== "number" || !Number.isFinite(current)) {
          current = undefined
          error = "host returned no usage for this session"
        }
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause)
      }
      const sample = this.applyUsageReading(state, member, current, error, ev)
      if (sample.delta > 0) totalDelta += sample.delta
      if (sample.delta > 0 || sample.rollback || sample.first || !sample.ok) noteworthy = true
      samples.push(sample)
    }
    ledger.syncedAt = this.host.now()
    ledger.syncs = (ledger.syncs ?? 0) + 1
    if (noteworthy) {
      ev("usage.sampled", {
        data: {
          source,
          totalDelta,
          teamTokensObserved: state.budget.tokensObserved,
          tokenBudget: state.budget.tokenBudget,
          members: samples,
        },
      })
    }
    if (state.status === "running" && state.budget.tokensObserved >= state.budget.tokenBudget) {
      await this.exhaust(state, ev, "observed token usage reached the team budget", {
        trigger: "observed_tokens",
        observed: state.budget.tokensObserved,
        budget: state.budget.tokenBudget,
      })
    }
  }

  /** Syncs observed usage before a mutation so a spent budget blocks new changes and messages. */
  private async guardBudget(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
  ): Promise<void> {
    if (state.status === "running" || state.status === "paused") {
      await this.syncObservedUsage(state, ev, "mutation")
    }
  }

  /**
   * Live usage from the host's `session.usage.updated` event (v2.7.0 publishes it after every
   * `session.step.ended` / `session.usage.recorded` with the session's cumulative tokens).
   * Best effort: the event stream is volatile, so observe/mutation syncs remain the source of truth.
   */
  async noteUsage(sessionID: string, total: number): Promise<void> {
    if (!this.host.usage) return
    if (typeof total !== "number" || !Number.isFinite(total) || total < 0) return
    const teams = await this.store.list()
    for (const state of teams) {
      const member = state.members.find((m) => m.sessionID === sessionID)
      if (!member) continue
      await this.tx(state.id, async (current, ev) => {
        // Frozen states ignore late events: an in-flight step finishing after the interrupt
        // must not move the ledger, re-trip the breaker or emit more events.
        if (this.ledgerFrozen(current)) return
        this.usageLedger(current, ev)
        const target = current.members.find((m) => m.id === member.id)
        if (!target) return
        const sample = this.applyUsageReading(current, target, total, undefined, ev, "event")
        if (sample.delta > 0 || sample.first || !sample.ok) {
          ev("usage.sampled", {
            data: {
              source: "host-event",
              totalDelta: sample.delta,
              teamTokensObserved: current.budget.tokensObserved,
              tokenBudget: current.budget.tokenBudget,
              members: [sample],
            },
          })
        }
        if (current.status === "running" && current.budget.tokensObserved >= current.budget.tokenBudget) {
          await this.exhaust(current, ev, "observed token usage reached the team budget", {
            trigger: "observed_tokens",
            observed: current.budget.tokensObserved,
            budget: current.budget.tokenBudget,
          })
        }
      })
      return
    }
  }

  // ------------------------------------------------------------------ tasks

  /** Runtime notice for a new task (not charged to the message budget). */
  private taskNoticeText(state: TeamState, task: TeamTask): string {
    const creator = this.member(state, task.createdBy)
    return (
      `[Harmes · team ${state.id} · new task ${task.id}]\n` +
      `${creator.name} (${creator.id}) created task ${task.id}: ${task.title}${task.deps.length > 0 ? ` (deps: ${task.deps.join(", ")})` : ""}.\n` +
      `Call team_observe to see the full task table, then team_claim ${task.id} if it serves the shared goal.`
    )
  }

  private async announceTask(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
    task: TeamTask,
  ): Promise<void> {
    await this.notice(state, ev, this.taskNoticeText(state, task), {
      excludeMemberID: task.createdBy,
      taskID: task.id,
    })
  }

  async addTask(
    teamID: string,
    memberID: string,
    input: { title: string; deps?: string[]; id?: string },
  ): Promise<{ state: TeamState; task: TeamTask }> {
    return this.tx(teamID, async (state, ev) => {
      await this.guardBudget(state, ev)
      this.requireRunning(state)
      this.requireActiveMember(state, memberID)
      const title = input.title.trim()
      if (title.length === 0) throw new TeamError("invalid_task", "task title must not be empty")
      const deps = [...new Set(input.deps ?? [])]
      for (const dep of deps) {
        if (!state.tasks.some((t) => t.id === dep)) {
          throw new TeamError("invalid_dependency", `unknown dependency: ${dep}`)
        }
      }
      const id = input.id ?? `t${++state.taskSeq}`
      if (state.tasks.some((t) => t.id === id)) throw new TeamError("task_exists", `task ${id} already exists`)
      const now = this.host.now()
      const task: TeamTask = {
        id,
        title,
        status: "open",
        createdBy: memberID,
        deps,
        createdAt: now,
        updatedAt: now,
      }
      state.tasks.push(task)
      ev("task.created", { memberID, taskID: id, data: { title, deps } })
      // A new task is pushed to the other members as a runtime notice (not charged to the
      // message budget): in run-2 members observed once before tasks existed and never saw them.
      await this.announceTask(state, ev, task)
      return { state, task }
    })
  }

  async claim(teamID: string, memberID: string, taskID: string): Promise<{ state: TeamState; task: TeamTask }> {
    return this.tx(teamID, async (state, ev) => {
      await this.guardBudget(state, ev)
      this.requireRunning(state)
      this.requireActiveMember(state, memberID)
      const task = this.task(state, taskID)
      if (task.status !== "open") {
        throw new TeamError("task_not_open", `task ${taskID} is ${task.status}${task.owner ? ` (owner ${task.owner})` : ""}`)
      }
      for (const dep of task.deps) {
        const d = this.task(state, dep)
        if (d.status !== "done" && d.status !== "verified") {
          throw new TeamError("deps_pending", `task ${taskID} is waiting on ${dep} (${d.status})`)
        }
      }
      const held = this.currentTaskOf(state, memberID)
      if (held) {
        throw new TeamError("already_claimed", `you already hold ${held.id}; release or complete it first`)
      }
      task.status = "claimed"
      task.owner = memberID
      task.updatedAt = this.host.now()
      ev("task.claimed", { memberID, taskID, data: { owner: memberID } })
      this.setMemberStatus(state, memberID, "working", ev, { reason: "task_claimed", taskID })
      return { state, task }
    })
  }

  async release(
    teamID: string,
    memberID: string,
    input: { taskID?: string; reason?: string } = {},
  ): Promise<{ state: TeamState; taskID: string }> {
    return this.tx(teamID, async (state, ev) => {
      await this.guardBudget(state, ev)
      this.requireRunning(state)
      this.requireActiveMember(state, memberID)
      const taskID = input.taskID ?? this.currentTaskOf(state, memberID)?.id
      if (!taskID) throw new TeamError("no_task", "you do not hold a task to release")
      const task = this.task(state, taskID)
      if (task.owner !== memberID || task.status !== "claimed") {
        throw new TeamError("not_owner", `task ${taskID} is not claimed by you`)
      }
      task.status = "open"
      delete task.owner
      task.updatedAt = this.host.now()
      ev("task.released", { memberID, taskID, data: { reason: input.reason ?? "" } })
      this.releaseTaskLocks(state, ev, memberID, taskID, "task_released")
      this.setMemberStatus(state, memberID, "available", ev, { reason: "task_released", taskID })
      return { state, taskID }
    })
  }

  async handoff(
    teamID: string,
    memberID: string,
    input: { taskID: string; to: string; note: string },
  ): Promise<{ state: TeamState; message: TeamMessage; task: TeamTask }> {
    return this.tx(teamID, async (state, ev) => {
      await this.guardBudget(state, ev)
      this.requireRunning(state)
      this.requireActiveMember(state, memberID)
      const recipient = this.resolveMemberRef(state, input.to)
      if (recipient.id === memberID) throw new TeamError("invalid_handoff", "you cannot hand a task to yourself")
      if (recipient.status === "offline") {
        throw new TeamError("member_offline", `cannot hand off task ${input.taskID} to ${recipient.id}: the member is offline`)
      }
      const task = this.task(state, input.taskID)
      if (task.owner !== memberID || task.status !== "claimed") {
        throw new TeamError("not_owner", `task ${input.taskID} is not claimed by you`)
      }
      if (this.currentTaskOf(state, recipient.id)) {
        throw new TeamError("recipient_busy", `${recipient.id} already holds ${this.currentTaskOf(state, recipient.id)?.id}`)
      }
      const handoffText = `You now own task ${task.id} (${task.title}). Handoff note: ${input.note}`
      // Charge-check before mutating ownership so a budget rejection cannot leave a half-applied handoff.
      await this.ensureBudget(state, ev)
      task.owner = recipient.id
      task.updatedAt = this.host.now()
      ev("task.handoff", { memberID, taskID: task.id, data: { from: memberID, to: recipient.id } })
      this.transferTaskLocks(state, ev, memberID, recipient.id, task.id)
      this.setMemberStatus(state, memberID, "available", ev, { reason: "handoff_out", taskID: task.id, to: recipient.id })
      this.setMemberStatus(state, recipient.id, "working", ev, { reason: "handoff_in", taskID: task.id, from: memberID })
      const { message } = await this.sendLocked(state, ev, memberID, {
        performative: "handoff",
        to: recipient.id,
        text: handoffText,
        refs: [task.id],
      })
      return { state, message, task }
    })
  }

  async complete(
    teamID: string,
    memberID: string,
    input: { taskID: string; summary: string; evidence?: string },
  ): Promise<{ state: TeamState; task: TeamTask }> {
    return this.tx(teamID, async (state, ev) => {
      await this.guardBudget(state, ev)
      this.requireRunning(state)
      this.requireActiveMember(state, memberID)
      const task = this.task(state, input.taskID)
      if (task.owner !== memberID || task.status !== "claimed") {
        throw new TeamError("not_owner", `task ${input.taskID} is not claimed by you`)
      }
      const summary = input.summary.trim()
      if (summary.length === 0) throw new TeamError("invalid_completion", "a completion needs a summary of what was done")
      task.status = "done"
      task.summary = summary
      task.evidence = input.evidence?.trim() || undefined
      task.updatedAt = this.host.now()
      ev("task.completed", { memberID, taskID: task.id, data: { evidence: task.evidence ?? "" } })
      this.releaseTaskLocks(state, ev, memberID, task.id, "task_completed")
      this.setMemberStatus(state, memberID, "available", ev, { reason: "task_completed", taskID: task.id })
      return { state, task }
    })
  }

  async verify(
    teamID: string,
    memberID: string,
    input: { taskID: string; evidence: string; note?: string },
  ): Promise<{ state: TeamState; task: TeamTask }> {
    return this.tx(teamID, async (state, ev) => {
      await this.guardBudget(state, ev)
      this.requireRunning(state)
      this.requireActiveMember(state, memberID)
      const task = this.task(state, input.taskID)
      const evidence = input.evidence.trim()
      if (evidence.length === 0) {
        throw new TeamError("evidence_required", "verification requires real evidence (command output, test result, file path)")
      }
      if (task.status !== "done") {
        throw new TeamError("task_not_done", `task ${input.taskID} is ${task.status}; only completed work can be verified`)
      }
      if (task.owner === memberID) {
        throw new TeamError("self_verify_forbidden", "the author of a task cannot verify it; another member must")
      }
      task.status = "verified"
      task.verifiedBy = memberID
      task.verifyEvidence = evidence
      task.updatedAt = this.host.now()
      ev("task.verified", { memberID, taskID: task.id, data: { note: input.note ?? "", evidence } })
      await this.maybeComplete(state, ev)
      return { state, task }
    })
  }

  private async maybeComplete(state: TeamState, ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent): Promise<void> {
    if (state.status !== "running") return
    if (state.tasks.length === 0) return
    if (!state.tasks.every((t) => t.status === "verified")) return
    state.status = "completed"
    state.reason = "all tasks verified"
    state.reward = 1
    ev("team.completed", { data: { reward: state.reward, tasks: state.tasks.length } })
    // Offline members stay offline: completion must not invent activity for a deleted session.
    for (const m of state.members) {
      if (m.status === "offline") continue
      this.setMemberStatus(state, m.id, "idle", ev, { reason: "team_completed" })
    }
    this.clearAllLocks(state, ev, "team_completed")
    await this.notice(state, ev, "All tasks are verified. The team has completed the shared goal. Team reward: 1.0 (shared equally by every member).", {
      immediate: true,
    })
    await this.deliverResult(state, ev)
  }

  // ------------------------------------------------------------------ communication

  async send(teamID: string, memberID: string, input: SendInput): Promise<{ state: TeamState; message: TeamMessage }> {
    return this.tx(teamID, async (state, ev) => {
      await this.guardBudget(state, ev)
      this.requireRunning(state)
      this.requireActiveMember(state, memberID)
      return this.sendLocked(state, ev, memberID, input)
    })
  }

  /** User → team message (not from a member). `actor` is recorded on the event for audit. */
  async userTell(
    teamID: string,
    input: { to: string; text: string; performative?: Performative; actor?: string },
  ): Promise<{ state: TeamState; message: TeamMessage }> {
    return this.tx(teamID, async (state, ev) => {
      await this.guardBudget(state, ev)
      this.requireRunning(state)
      return this.sendLocked(state, ev, "user", {
        performative: input.performative ?? (input.to === "ALL" ? "broadcast" : "message"),
        to: input.to,
        text: input.text,
        actor: input.actor ?? "user",
      })
    })
  }

  private async sendLocked(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
    fromID: string,
    input: SendInput,
  ): Promise<{ state: TeamState; message: TeamMessage }> {
    const performative = input.performative
    if (!PERFORMATIVES.includes(performative)) {
      throw new TeamError("invalid_performative", `unknown performative: ${performative}`)
    }
    const text = input.text.trim()
    if (text.length === 0) throw new TeamError("empty_message", "message text must not be empty")
    const evidence = input.evidence?.trim() || undefined
    if (EVIDENCE_REQUIRED.includes(performative) && !evidence) {
      throw new TeamError("evidence_required", `${performative} must include evidence`)
    }
    const sender = fromID === "user" ? undefined : this.member(state, fromID)

    let recipients: TeamMember[]
    if (input.to === undefined || input.to === "ALL") {
      recipients = state.members.filter((m) => m.id !== fromID)
    } else {
      const target = this.resolveMemberRef(state, input.to)
      if (target.id === fromID) throw new TeamError("cannot_message_self", "use team_observe or team_create_task instead of messaging yourself")
      recipients = [target]
    }
    if (recipients.length === 0) throw new TeamError("no_recipients", "there is no teammate to send this message to")

    const refs = [...new Set(input.refs ?? [])]
    const cost = estimateTokens(text)
    await this.ensureBudget(state, ev)

    state.budget.messagesSpent += 1
    state.budget.messageUnits = (state.budget.messageUnits ?? 0) + cost
    const seq = ++state.messageSeq
    const message: TeamMessage = {
      id: `m${seq}`,
      seq,
      at: this.host.now(),
      from: fromID,
      to: recipients.map((r) => r.id),
      performative,
      text,
      refs,
      evidence,
      cost,
      deliveries: [],
    }
    state.messages.push(message)
    ev("message", {
      memberID: sender?.id,
      messageID: message.id,
      data: { from: fromID, to: message.to, performative, refs, ...(input.actor ? { actor: input.actor } : {}) },
    })

    const fromLabel = sender ? `${sender.name} (${sender.id})` : "user"
    const formatted = formatTeamMessage({ from: fromLabel, performative, text, refs, evidence })
    for (const recipient of recipients) {
      const result: DeliveryResult = { memberID: recipient.id, ok: true }
      let lastError: unknown
      // One retry: a transient failure must not silently drop a teammate message.
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          await this.host.deliver({
            sessionID: recipient.sessionID,
            text: formatted,
            description: `team ${performative} from ${fromLabel}`,
            metadata: {
              harmes: { teamID: state.id, kind: "message", messageID: message.id, performative, from: fromID, refs },
            },
            delivery: input.delivery ?? "steer",
          })
          lastError = undefined
          break
        } catch (error) {
          lastError = error
        }
      }
      if (lastError !== undefined) {
        result.ok = false
        result.error = String(lastError)
        ev("message.delivery_failed", { memberID: recipient.id, messageID: message.id, data: { error: result.error } })
      }
      message.deliveries.push(result)
    }
    return { state, message }
  }

  // ------------------------------------------------------------------ budget / lifecycle

  /**
   * Message-count cap only. The message-size estimate (`messageUnits`) is audit data, NOT real
   * tokens; the real token cap is enforced from observed session usage (syncObservedUsage).
   */
  private async ensureBudget(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
  ): Promise<void> {
    const nextMessages = state.budget.messagesSpent + 1
    if (nextMessages <= state.budget.maxMessages) return
    await this.exhaust(
      state,
      ev,
      `message budget exceeded (messages ${nextMessages}/${state.budget.maxMessages})`,
      { trigger: "message_count", messages: nextMessages, maxMessages: state.budget.maxMessages },
    )
  }

  private async exhaust(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
    reason: string,
    extra: Record<string, unknown> = {},
  ): Promise<never> {
    state.status = "budget_exhausted"
    state.reason = reason
    state.reward = 0
    ev("budget.exhausted", {
      data: {
        ...state.budget,
        reason,
        ...extra,
        // Snapshot of the ledger at the moment the breaker trips, so the evidence is self-contained.
        members: state.members.map((m) => ({
          id: m.id,
          sessionID: m.sessionID,
          baseline: m.usage?.baseline ?? null,
          lastObserved: m.usage?.lastObserved ?? null,
          tokensObserved: m.usage?.tokensObserved ?? 0,
        })),
      },
    })
    await this.interruptAll(state, ev, "budget_exhausted")
    await this.deliverResult(state, ev)
    throw new TeamError("budget_exhausted", `team budget exhausted: ${reason}`)
  }

  private async interruptAll(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
    why: string,
  ): Promise<void> {
    for (const member of state.members) {
      if (member.status === "offline") continue
      try {
        await this.host.interrupt(member.sessionID)
      } catch (error) {
        ev("member.interrupt_failed", { memberID: member.id, data: { error: String(error), why } })
      }
      this.setMemberStatus(state, member.id, "offline", ev, { reason: why })
    }
  }

  // ------------------------------------------------------------------ notices, coalescing, wakeups (v0.4)

  private pendingKey(teamID: string, memberID: string): string {
    return `${teamID}:${memberID}`
  }

  /** Delivers one notice batch (single notice or coalesced batch) to one member. */
  private async deliverNoticeBatch(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
    member: TeamMember,
    items: Array<{ text: string; taskID?: string; dedupeKey?: string }>,
    reason: string,
  ): Promise<void> {
    if (items.length === 0) return
    const key = this.pendingKey(state.id, member.id)
    const now = this.host.now()
    const taskIDs = [...new Set(items.map((item) => item.taskID).filter((value): value is string => typeof value === "string"))]
    const singleTask = items.length === 1 ? items[0].taskID : taskIDs.length === 1 ? taskIDs[0] : undefined
    const text = items.length === 1 ? items[0].text : items.map((item) => item.text).join("\n\n")
    try {
      await this.host.deliver({
        sessionID: member.sessionID,
        text,
        description: `Harmes team ${state.id}: notice`,
        metadata: {
          harmes: {
            teamID: state.id,
            kind: "notice",
            ...(singleTask ? { taskID: singleTask } : {}),
            ...(items.length > 1 ? { count: items.length, taskIDs } : {}),
          },
        },
        delivery: "queue",
        // A busy member is already executing: queue without interrupting its current turn.
        ...(member.status === "working" ? { resume: false } : {}),
      })
      const times = (this.noticeTimes.get(key) ?? []).filter((at) => now - at < 60_000)
      times.push(now)
      this.noticeTimes.set(key, times)
      if (items.length > 1) {
        ev("notice.coalesced", {
          memberID: member.id,
          data: { count: items.length, taskIDs, reason, texts: items.map((item) => item.text.slice(0, 120)) },
        })
      }
    } catch (error) {
      ev("notice.delivery_failed", { memberID: member.id, data: { error: String(error) } })
    }
  }

  private scheduleNoticeFlush(
    entry: { teamID: string; memberID: string; items: Array<{ text: string; taskID?: string; dedupeKey?: string }>; timer?: ReturnType<typeof setTimeout> },
    now: number,
    times: number[],
  ): void {
    const { noticeCoalesceMs, noticeMinIntervalMs, maxNoticeDeliveriesPerMinute } = this.options
    let delay = Math.max(0, noticeCoalesceMs)
    const last = times.length > 0 ? times[times.length - 1] : undefined
    if (noticeMinIntervalMs > 0 && last !== undefined) delay = Math.max(delay, noticeMinIntervalMs - (now - last))
    if (maxNoticeDeliveriesPerMinute > 0 && times.length >= maxNoticeDeliveriesPerMinute) {
      const oldest = times[times.length - maxNoticeDeliveriesPerMinute]
      if (oldest !== undefined) delay = Math.max(delay, 60_000 - (now - oldest))
    }
    delay = Math.min(Math.max(0, delay), 60_000)
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = setTimeout(() => {
      entry.timer = undefined
      void this.flushNotices(entry.teamID, entry.memberID).catch(() => undefined)
    }, delay)
    ;(entry.timer as unknown as { unref?: () => void }).unref?.()
  }

  /**
   * Queues one notice for one member. Delivery is immediate when coalescing is off and no rate
   * limit applies; otherwise notices are batched per member (identical text or the same dedupeKey
   * replaces the pending item), delivered as one synthetic message, and throttled to at most one
   * delivery per `noticeMinIntervalMs` / `maxNoticeDeliveriesPerMinute`.
   */
  private async noticeTo(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
    member: TeamMember,
    item: { text: string; taskID?: string; dedupeKey?: string },
    options: { immediate?: boolean } = {},
  ): Promise<void> {
    if (member.status === "offline") return
    const key = this.pendingKey(state.id, member.id)
    const now = this.host.now()
    const { noticeCoalesceMs, noticeMinIntervalMs, maxNoticeDeliveriesPerMinute } = this.options
    const times = (this.noticeTimes.get(key) ?? []).filter((at) => now - at < 60_000)
    this.noticeTimes.set(key, times)
    const last = times.length > 0 ? times[times.length - 1] : undefined
    const existing = this.pendingNotices.get(key)
    if (!options.immediate) {
      const limitReason =
        noticeMinIntervalMs > 0 && last !== undefined && now - last < noticeMinIntervalMs
          ? "min_interval"
          : maxNoticeDeliveriesPerMinute > 0 && times.length >= maxNoticeDeliveriesPerMinute
            ? "max_per_minute"
            : undefined
      if (limitReason && !existing) {
        ev("notice.rate_limited", {
          memberID: member.id,
          data: { reason: limitReason, pending: 1, minIntervalMs: noticeMinIntervalMs, maxPerMinute: maxNoticeDeliveriesPerMinute },
        })
      }
      if (noticeCoalesceMs > 0 || limitReason !== undefined || existing) {
        const entry = existing ?? { teamID: state.id, memberID: member.id, items: [] as Array<{ text: string; taskID?: string; dedupeKey?: string }> }
        const sameKey = item.dedupeKey ? entry.items.findIndex((pending) => pending.dedupeKey === item.dedupeKey) : -1
        if (sameKey >= 0) {
          entry.items[sameKey] = item
          ev("notice.deduplicated", { memberID: member.id, data: { dedupeKey: item.dedupeKey, reason: "replaced_pending" } })
        } else if (entry.items.some((pending) => pending.text === item.text)) {
          ev("notice.deduplicated", { memberID: member.id, data: { dedupeKey: item.dedupeKey ?? null, reason: "identical_text" } })
        } else {
          entry.items.push(item)
        }
        if (!existing) this.pendingNotices.set(key, entry)
        this.scheduleNoticeFlush(entry, now, times)
        return
      }
    }
    await this.deliverNoticeBatch(state, ev, member, [item], options.immediate ? "immediate" : "direct")
  }

  /** Delivers every pending notice batch of this team inside the current transaction. */
  private async flushPendingNoticesLocked(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
  ): Promise<void> {
    const prefix = `${state.id}:`
    for (const [key, entry] of [...this.pendingNotices.entries()]) {
      if (!key.startsWith(prefix)) continue
      this.pendingNotices.delete(key)
      if (entry.timer) clearTimeout(entry.timer)
      const member = state.members.find((m) => m.id === entry.memberID)
      if (!member || member.status === "offline") continue
      await this.deliverNoticeBatch(state, ev, member, entry.items, "flush")
    }
  }

  /**
   * Flushes deferred notice batches (timer callback, or awaited by tests / shutdown).
   * Runs in a normal team transaction so events and state stay consistent.
   */
  async flushNotices(teamID?: string, memberID?: string): Promise<void> {
    const keys = [...this.pendingNotices.keys()].filter((key) => {
      const entry = this.pendingNotices.get(key)!
      if (teamID && entry.teamID !== teamID) return false
      if (memberID && entry.memberID !== memberID) return false
      return true
    })
    for (const key of keys) {
      const entry = this.pendingNotices.get(key)
      if (!entry) continue
      this.pendingNotices.delete(key)
      if (entry.timer) clearTimeout(entry.timer)
      const state = await this.store.load(entry.teamID)
      if (!state) continue
      await this.tx(entry.teamID, async (current, ev) => {
        const member = current.members.find((m) => m.id === entry.memberID)
        if (!member || member.status === "offline") return
        await this.deliverNoticeBatch(current, ev, member, entry.items, "timer")
      })
    }
  }

  /** Aborts pending timers and flushes nothing (used by dispose). */
  dispose(): void {
    for (const entry of this.pendingNotices.values()) {
      if (entry.timer) clearTimeout(entry.timer)
    }
    this.pendingNotices.clear()
  }

  private async notice(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
    text: string,
    options: { excludeMemberID?: string; taskID?: string; dedupeKey?: string; immediate?: boolean } = {},
  ): Promise<void> {
    for (const member of state.members) {
      if (member.status === "offline") continue
      if (options.excludeMemberID && member.id === options.excludeMemberID) continue
      await this.noticeTo(
        state,
        ev,
        member,
        {
          text,
          ...(options.taskID ? { taskID: options.taskID } : {}),
          ...(options.dedupeKey ? { dedupeKey: options.dedupeKey } : {}),
        },
        { immediate: options.immediate },
      )
    }
  }

  /** Claimable open tasks and unread messages waiting for a member (idle wakeup input). */
  private idleWork(state: TeamState, memberID: string): { openTasks: string[]; unread: string[] } {
    const openTasks = state.tasks
      .filter((task) => {
        if (task.status !== "open" || task.owner) return false
        return task.deps.every((dep) => {
          const d = state.tasks.find((t) => t.id === dep)
          return !!d && (d.status === "done" || d.status === "verified")
        })
      })
      .map((task) => task.id)
    const unread = this.unreadFor(state, memberID).map((message) => message.id)
    return { openTasks, unread }
  }

  /**
   * Event-driven wakeup: when a member finishes an execution and goes idle, send one coalesced
   * wake notice if claimable tasks or unread messages are waiting and this exact pending set has
   * not already woken the member (the signature guard prevents wake loops on unchanged work).
   */
  private async maybeWakeIdle(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
    memberID: string,
  ): Promise<void> {
    const member = this.member(state, memberID)
    if (member.status === "offline" || member.status === "working") return
    const { openTasks, unread } = this.idleWork(state, memberID)
    if (openTasks.length === 0 && unread.length === 0) return
    const signature = `open:${openTasks.join(",")}|unread:${unread.join(",")}`
    if (member.lastIdleWake?.signature === signature) return
    member.lastIdleWake = { at: this.host.now(), signature }
    const parts: string[] = []
    if (openTasks.length > 0) parts.push(`open tasks ready to claim: ${openTasks.join(", ")}`)
    if (unread.length > 0) parts.push(`${unread.length} unread messages (${unread.join(", ")})`)
    const text =
      `[Harmes · team ${state.id} · idle wake]\n` +
      `You are idle and there is work waiting: ${parts.join("; ")}.\n` +
      `Call team_observe, then claim a task or act on the messages.`
    ev("member.idle_wake", { memberID, data: { openTasks, unread, signature } })
    await this.noticeTo(state, ev, member, { text, dedupeKey: `idle-wake:${signature}` })
  }

  async cancel(teamID: string, reason?: string, actor?: string): Promise<TeamState> {
    return this.tx(teamID, async (state, ev) => {
      if (state.status === "cancelled") {
        await this.deliverResult(state, ev)
        return state
      }
      if (state.status === "completed") {
        throw new TeamError("team_completed", "team already completed; nothing to cancel")
      }
      state.status = "cancelled"
      state.reason = reason?.trim() || "cancelled by user"
      state.reward = 0
      ev("team.cancelled", { data: { reason: state.reason, actor: actor ?? "user" } })
      await this.interruptAll(state, ev, "cancelled")
      this.clearAllLocks(state, ev, "cancelled")
      await this.deliverResult(state, ev)
      return state
    })
  }

  /**
   * Pause the team without ending it: members are interrupted (each successful interrupt is
   * recorded as `member.interrupted` with why=paused; their status is kept so a held task stays
   * visible), every mutating tool is rejected while paused, and `resume` wakes everyone again
   * with a notice and one `member.resumed` event per active member. Goal/read/cancel still work.
   */
  async pause(teamID: string, input: { reason?: string; actor?: string } = {}): Promise<TeamState> {
    return this.tx(teamID, async (state, ev) => {
      if (state.status === "paused") return state
      this.requireRunning(state)
      state.status = "paused"
      state.reason = input.reason?.trim() || "paused"
      ev("team.paused", { data: { reason: state.reason, actor: input.actor ?? "user" } })
      for (const member of state.members) {
        if (member.status === "offline") continue
        try {
          await this.host.interrupt(member.sessionID)
          ev("member.interrupted", { memberID: member.id, data: { sessionID: member.sessionID, why: "paused" } })
        } catch (error) {
          ev("member.interrupt_failed", { memberID: member.id, data: { error: String(error), why: "paused" } })
        }
      }
      return state
    })
  }

  async resume(teamID: string, actor?: string): Promise<TeamState> {
    return this.tx(teamID, async (state, ev) => {
      if (state.status === "running") return state
      if (state.status !== "paused") {
        throw new TeamError("team_not_paused", `team ${state.id} is ${state.status}; only a paused team can be resumed`)
      }
      state.status = "running"
      state.reason = undefined
      // Do not wake the team again if the observed usage is already at/over budget.
      await this.syncObservedUsage(state, ev, "resume")
      ev("team.resumed", { data: { actor: actor ?? "user" } })
      for (const member of state.members) {
        if (member.status === "offline") continue
        ev("member.resumed", { memberID: member.id, data: { sessionID: member.sessionID } })
      }
      await this.notice(
        state,
        ev,
        `[Harmes · team ${state.id} · resumed]\nThe user resumed this team. Re-read the shared state with team_observe and continue toward the shared goal.`,
      )
      return state
    })
  }

  async setGoal(
    teamID: string,
    patch: { objective?: string; acceptance?: string[]; constraints?: string[] },
    actor?: string,
  ): Promise<TeamState> {
    return this.tx(teamID, async (state, ev) => {
      if (state.status !== "running" && state.status !== "paused") {
        throw new TeamError("team_not_running", `team ${state.id} is ${state.status}${state.reason ? ` (${state.reason})` : ""}`)
      }
      if (patch.objective !== undefined) {
        const objective = patch.objective.trim()
        if (objective.length === 0) throw new TeamError("invalid_goal", "goal objective must not be empty")
        state.goal.objective = objective
      }
      if (patch.acceptance !== undefined) {
        if (patch.acceptance.length === 0) throw new TeamError("invalid_goal", "at least one acceptance criterion is required")
        state.goal.acceptance = [...patch.acceptance]
      }
      if (patch.constraints !== undefined) state.goal.constraints = [...patch.constraints]
      state.goal.version += 1
      ev("goal.updated", { data: { version: state.goal.version, actor: actor ?? "user" } })
      await this.notice(
        state,
        ev,
        `[Harmes · team ${state.id} · goal updated to v${state.goal.version}]\n` +
          `Objective: ${state.goal.objective}\n` +
          `Acceptance: ${state.goal.acceptance.map((item, i) => `${i + 1}. ${item}`).join(" ")}\n` +
          `Re-read the shared state with team_observe and adjust your plan if it is now stale.`,
        { dedupeKey: `goal:${state.goal.version}` },
      )
      return state
    })
  }

  // ------------------------------------------------------------------ cooperative file locks (v0.4)

  private normalizeLockPath(raw: string): { path: string; key: string } {
    let path = raw.trim().replace(/\\/g, "/")
    while (path.startsWith("./")) path = path.slice(2)
    path = path.replace(/\/{2,}/g, "/").replace(/\/+$/, "")
    if (path.length === 0) throw new TeamError("invalid_path", "file path must not be empty")
    return { path, key: path.toLowerCase() }
  }

  async lockFile(
    teamID: string,
    memberID: string,
    input: { path: string; task?: string; note?: string },
  ): Promise<{ state: TeamState; lock: FileLock; created: boolean }> {
    return this.tx(teamID, async (state, ev) => {
      await this.guardBudget(state, ev)
      this.requireRunning(state)
      this.requireActiveMember(state, memberID)
      const { path, key } = this.normalizeLockPath(input.path)
      if (input.task) this.task(state, input.task)
      const locks = state.fileLocks ?? (state.fileLocks = [])
      const existing = locks.find((lock) => lock.key === key)
      if (existing) {
        if (existing.owner !== memberID) {
          const owner = this.member(state, existing.owner)
          throw new TeamError(
            "file_locked",
            `file ${path} is locked by ${owner.name} (${owner.id})${existing.taskID ? ` for task ${existing.taskID}` : ""}; coordinate with the owner or wait for its release`,
          )
        }
        if (input.task) existing.taskID = input.task
        if (input.note !== undefined) existing.note = input.note
        return { state, lock: existing, created: false }
      }
      const lock: FileLock = {
        path,
        key,
        owner: memberID,
        ...(input.task ? { taskID: input.task } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        acquiredAt: this.host.now(),
      }
      locks.push(lock)
      ev("file.locked", { memberID, ...(lock.taskID ? { taskID: lock.taskID } : {}), data: { path: lock.path, key: lock.key, note: lock.note ?? "" } })
      return { state, lock, created: true }
    })
  }

  async unlockFile(
    teamID: string,
    memberID: string,
    input: { path?: string } = {},
  ): Promise<{ state: TeamState; paths: string[] }> {
    return this.tx(teamID, async (state, ev) => {
      await this.guardBudget(state, ev)
      this.requireRunning(state)
      this.requireActiveMember(state, memberID)
      const locks = state.fileLocks ?? []
      if (input.path !== undefined) {
        const { path, key } = this.normalizeLockPath(input.path)
        const lock = locks.find((entry) => entry.key === key)
        if (!lock) throw new TeamError("file_not_locked", `file ${path} is not locked`)
        if (lock.owner !== memberID) {
          throw new TeamError("not_lock_owner", `file ${path} is locked by ${lock.owner}, not by you`)
        }
        state.fileLocks = locks.filter((entry) => entry !== lock)
        ev("file.unlocked", { memberID, ...(lock.taskID ? { taskID: lock.taskID } : {}), data: { path: lock.path, reason: "unlocked" } })
        return { state, paths: [lock.path] }
      }
      const mine = locks.filter((entry) => entry.owner === memberID)
      if (mine.length === 0) return { state, paths: [] }
      state.fileLocks = locks.filter((entry) => entry.owner !== memberID)
      for (const lock of mine) {
        ev("file.unlocked", { memberID, ...(lock.taskID ? { taskID: lock.taskID } : {}), data: { path: lock.path, reason: "unlocked_all" } })
      }
      return { state, paths: mine.map((lock) => lock.path) }
    })
  }

  private releaseTaskLocks(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
    memberID: string,
    taskID: string,
    reason: string,
  ): void {
    const locks = state.fileLocks ?? []
    const released = locks.filter((lock) => lock.owner === memberID && lock.taskID === taskID)
    if (released.length === 0) return
    state.fileLocks = locks.filter((lock) => !(lock.owner === memberID && lock.taskID === taskID))
    for (const lock of released) {
      ev("file.unlocked", { memberID, taskID, data: { path: lock.path, reason } })
    }
  }

  private transferTaskLocks(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
    fromID: string,
    toID: string,
    taskID: string,
  ): void {
    const locks = state.fileLocks ?? []
    for (const lock of locks) {
      if (lock.owner !== fromID || lock.taskID !== taskID) continue
      lock.owner = toID
      ev("file.lock_transferred", { memberID: toID, taskID, data: { path: lock.path, from: fromID, to: toID } })
    }
  }

  private releaseMemberLocks(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
    memberID: string,
    reason: string,
  ): void {
    const locks = state.fileLocks ?? []
    const released = locks.filter((lock) => lock.owner === memberID)
    if (released.length === 0) return
    state.fileLocks = locks.filter((lock) => lock.owner !== memberID)
    for (const lock of released) {
      ev("file.unlocked", { memberID, ...(lock.taskID ? { taskID: lock.taskID } : {}), data: { path: lock.path, reason } })
    }
  }

  private clearAllLocks(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
    reason: string,
  ): void {
    const locks = state.fileLocks ?? []
    if (locks.length === 0) return
    state.fileLocks = []
    ev("file.locks_cleared", { data: { reason, paths: locks.map((lock) => lock.path) } })
  }

  // ------------------------------------------------------------------ manager tools (v0.4)

  private requireManager(state: TeamState, sessionID: string): TeamManager {
    if (!state.manager || state.manager.sessionID !== sessionID) {
      throw new TeamError(
        "not_team_manager",
        `session ${sessionID} is not the manager of team ${state.id}; only the session that called team_create can manage it`,
      )
    }
    return state.manager
  }

  private managerInfo(manager: TeamManager): ManagerStatusView["manager"] {
    return {
      sessionID: manager.sessionID,
      ...(manager.agent !== undefined ? { agent: manager.agent } : {}),
      ...(manager.model !== undefined ? { model: manager.model } : {}),
      createdAt: manager.createdAt,
      ...(manager.resultDeliveredAt !== undefined ? { resultDeliveredAt: manager.resultDeliveredAt } : {}),
      ...(manager.resultDeliveryError !== undefined ? { resultDeliveryError: manager.resultDeliveryError } : {}),
    }
  }

  /**
   * Creates a team on behalf of an ordinary session (`team_create` tool). Enforces the
   * anti-recursion and budget-limit rules: a session that is a member of any team cannot create
   * one, a manager can hold at most `maxActiveTeams` running/paused teams, and budgets are capped.
   */
  async createManagedTeam(
    managerSessionID: string,
    input: ManagedCreateInput,
    limits: ManagedLimits = {},
  ): Promise<TeamState> {
    const objective = input.objective.trim()
    if (objective.length === 0) throw new TeamError("invalid_goal", "goal objective must not be empty")
    if (input.acceptance.length === 0) throw new TeamError("invalid_goal", "at least one acceptance criterion is required")
    const memberCount = input.members ?? limits.defaultMembers ?? 3
    const maxMembers = limits.maxMembers ?? 8
    if (!Number.isInteger(memberCount) || memberCount < 1 || memberCount > maxMembers) {
      throw new TeamError("invalid_members", `members must be an integer between 1 and ${maxMembers}`)
    }
    if (input.memberNames && input.memberNames.length !== memberCount) {
      throw new TeamError("invalid_members", `memberNames must list exactly ${memberCount} names`)
    }
    const tokenBudget = input.tokenBudget ?? limits.defaultTokenBudget ?? 200_000
    const maxTokenBudget = limits.maxTokenBudget ?? 1_000_000
    if (!Number.isFinite(tokenBudget) || tokenBudget < 1) throw new TeamError("invalid_budget", "tokenBudget must be >= 1")
    if (tokenBudget > maxTokenBudget) {
      throw new TeamError("budget_limit", `tokenBudget ${tokenBudget} exceeds the configured per-team limit of ${maxTokenBudget}`)
    }
    const maxMessages = input.maxMessages ?? limits.defaultMaxMessages ?? 200
    const maxMaxMessages = limits.maxMaxMessages ?? 1000
    if (!Number.isInteger(maxMessages) || maxMessages < 1) {
      throw new TeamError("invalid_budget", "maxMessages must be a positive integer")
    }
    if (maxMessages > maxMaxMessages) {
      throw new TeamError("budget_limit", `maxMessages ${maxMessages} exceeds the configured per-team limit of ${maxMaxMessages}`)
    }

    return this.mutex.run(`manager:${managerSessionID}`, async () => {
      const teams = await this.store.list()
      if (teams.some((state) => state.members.some((member) => member.sessionID === managerSessionID))) {
        throw new TeamError(
          "member_cannot_create_team",
          `session ${managerSessionID} is a member of a Harmes team; team members cannot create nested teams`,
        )
      }
      const maxActiveTeams = limits.maxActiveTeams ?? 1
      const active = teams.filter(
        (state) => state.manager?.sessionID === managerSessionID && (state.status === "running" || state.status === "paused"),
      )
      if (active.length >= maxActiveTeams) {
        throw new TeamError(
          "team_limit",
          `session ${managerSessionID} already manages ${active.length} active team(s) (${active
            .map((state) => state.id)
            .join(", ")}); finish, cancel or reuse it before creating another (limit ${maxActiveTeams})`,
        )
      }
      if (!this.host.spawnMember) {
        throw new TeamError("internal", "host does not support spawning member sessions")
      }
      const info = this.host.sessionInfo ? await this.host.sessionInfo(managerSessionID).catch(() => undefined) : undefined
      const agent = input.agent ?? info?.agent
      const model = input.model !== undefined ? input.model : info?.model
      const teamID = this.host.newID("team")
      const members: CreateTeamInput["members"] = []
      for (let index = 0; index < memberCount; index++) {
        const memberID = String.fromCharCode(65 + index)
        const name = input.memberNames?.[index] ?? `Agent ${memberID}`
        const created = await this.host.spawnMember({
          title: `Harmes ${teamID} · ${name}`,
          metadata: { harmes: { teamID, memberID, name, kind: "member" } },
          ...(agent ? { agent } : {}),
          ...(model !== undefined ? { model } : {}),
        })
        members.push({ id: memberID, name, sessionID: created.id, role: "teammate" })
      }
      const state = await this.createTeam({
        id: teamID,
        goal: { objective, acceptance: [...input.acceptance], constraints: [...(input.constraints ?? [])] },
        members,
        tasks: input.tasks,
        tokenBudget,
        maxMessages,
        manager: {
          sessionID: managerSessionID,
          ...(agent ? { agent } : {}),
          ...(model !== undefined ? { model } : {}),
          createdAt: this.host.now(),
        },
      })
      await this.bootstrap(teamID)
      return state
    })
  }

  /** Team list scoped to the calling manager session (other teams are invisible). */
  async listManaged(sessionID: string): Promise<
    Array<{
      teamID: string
      objective: string
      status: TeamState["status"]
      reason?: string
      reward?: number
      members: number
      tasks: { total: number; open: number; claimed: number; done: number; verified: number }
      budget: { tokenBudget: number; tokensObserved: number; messagesSpent: number; maxMessages: number }
      resultDeliveredAt?: number
      createdAt: number
      updatedAt: number
    }>
  > {
    const teams = (await this.store.list()).filter((state) => state.manager?.sessionID === sessionID)
    teams.sort((a, b) => b.createdAt - a.createdAt)
    return teams.map((state) => ({
      teamID: state.id,
      objective: state.goal.objective,
      status: state.status,
      ...(state.reason !== undefined ? { reason: state.reason } : {}),
      ...(state.reward !== undefined ? { reward: state.reward } : {}),
      members: state.members.length,
      tasks: {
        total: state.tasks.length,
        open: state.tasks.filter((t) => t.status === "open").length,
        claimed: state.tasks.filter((t) => t.status === "claimed").length,
        done: state.tasks.filter((t) => t.status === "done").length,
        verified: state.tasks.filter((t) => t.status === "verified").length,
      },
      budget: {
        tokenBudget: state.budget.tokenBudget,
        tokensObserved: state.budget.tokensObserved,
        messagesSpent: state.budget.messagesSpent,
        maxMessages: state.budget.maxMessages,
      },
      ...(state.manager?.resultDeliveredAt !== undefined ? { resultDeliveredAt: state.manager.resultDeliveredAt } : {}),
      createdAt: state.createdAt,
      updatedAt: state.updatedAt,
    }))
  }

  /** Manager-oriented status view (same state as team_observe, plus manager/result metadata). */
  async managerStatus(teamID: string, sessionID: string): Promise<ManagerStatusView> {
    return this.tx(teamID, async (state, ev) => {
      this.requireManager(state, sessionID)
      if (!this.ledgerFrozen(state)) {
        try {
          await this.syncObservedUsage(state, ev, "observe")
        } catch (error) {
          if (!(error instanceof TeamError) || error.code !== "budget_exhausted") throw error
        }
      }
      const manager = state.manager!
      const view = this.view(state)
      return {
        ...view,
        manager: this.managerInfo(manager),
        ...(manager.resultDeliveredAt !== undefined ? { resultDeliveredAt: manager.resultDeliveredAt } : {}),
        createdAt: state.createdAt,
        updatedAt: state.updatedAt,
      }
    })
  }

  async managerPause(teamID: string, sessionID: string, reason?: string): Promise<TeamState> {
    const state = await this.get(teamID)
    this.requireManager(state, sessionID)
    return this.pause(teamID, { reason, actor: "manager" })
  }

  async managerResume(teamID: string, sessionID: string): Promise<TeamState> {
    const state = await this.get(teamID)
    this.requireManager(state, sessionID)
    return this.resume(teamID, "manager")
  }

  async managerCancel(teamID: string, sessionID: string, reason?: string): Promise<TeamState> {
    const state = await this.get(teamID)
    this.requireManager(state, sessionID)
    return this.cancel(teamID, reason, "manager")
  }

  /** Full final/current result for the manager: tasks, evidence, cost and collaboration facts. */
  async managerResult(teamID: string, sessionID: string): Promise<TeamResultView> {
    return this.tx(teamID, async (state, ev) => {
      this.requireManager(state, sessionID)
      if (!this.ledgerFrozen(state)) {
        try {
          await this.syncObservedUsage(state, ev, "observe")
        } catch (error) {
          if (!(error instanceof TeamError) || error.code !== "budget_exhausted") throw error
        }
      }
      const byPerformative: Record<string, number> = {}
      let readReceipts = 0
      for (const message of state.messages) {
        byPerformative[message.performative] = (byPerformative[message.performative] ?? 0) + 1
        readReceipts += message.reads?.length ?? 0
      }
      const view = this.view(state)
      const lastEvents = state.events.slice(-12).map((event) => ({
        seq: event.seq,
        at: event.at,
        type: event.type,
        ...(event.memberID !== undefined ? { memberID: event.memberID } : {}),
        ...(event.taskID !== undefined ? { taskID: event.taskID } : {}),
        ...(event.messageID !== undefined ? { messageID: event.messageID } : {}),
      }))
      return {
        teamID: state.id,
        status: state.status,
        ...(state.reason !== undefined ? { reason: state.reason } : {}),
        ...(state.reward !== undefined ? { reward: state.reward } : {}),
        goal: state.goal,
        ...(state.manager ? { manager: this.managerInfo(state.manager) } : {}),
        members: state.members.map((member) => ({
          id: member.id,
          name: member.name,
          role: member.role,
          status: member.status,
          tokensObserved: member.usage?.tokensObserved ?? 0,
        })),
        tasks: state.tasks.map((task) => ({
          id: task.id,
          title: task.title,
          status: task.status,
          ...(task.owner !== undefined ? { owner: task.owner } : {}),
          createdBy: task.createdBy,
          deps: task.deps,
          ...(task.summary !== undefined ? { summary: task.summary } : {}),
          ...(task.evidence !== undefined ? { evidence: task.evidence } : {}),
          ...(task.verifiedBy !== undefined ? { verifiedBy: task.verifiedBy } : {}),
          ...(task.verifyEvidence !== undefined ? { verifyEvidence: task.verifyEvidence } : {}),
        })),
        budget: {
          tokenBudget: state.budget.tokenBudget,
          tokensObserved: state.budget.tokensObserved,
          messagesSpent: state.budget.messagesSpent,
          maxMessages: state.budget.maxMessages,
          messageUnits: state.budget.messageUnits ?? 0,
        },
        collaboration: {
          messages: state.messages.length,
          byPerformative,
          handoffs: byPerformative.handoff ?? 0,
          readReceipts,
          fileLocks: (state.fileLocks ?? []).length,
        },
        recentMessages: view.recentMessages.slice(-20),
        events: { total: state.events.length, last: lastEvents },
        createdAt: state.createdAt,
        updatedAt: state.updatedAt,
      }
    })
  }

  /** Delivers the final result to the manager session once per team (best effort, recorded). */
  private async deliverResult(
    state: TeamState,
    ev: (type: string, fields?: Partial<TeamEvent>) => TeamEvent,
  ): Promise<void> {
    const manager = state.manager
    if (!manager || manager.resultDeliveredAt !== undefined) return
    try {
      await this.host.deliver({
        sessionID: manager.sessionID,
        text: formatTeamResult(state),
        description: `Harmes team ${state.id}: final result`,
        metadata: {
          harmes: {
            teamID: state.id,
            kind: "result",
            status: state.status,
            ...(state.reward !== undefined ? { reward: state.reward } : {}),
          },
        },
        delivery: "steer",
      })
      manager.resultDeliveredAt = this.host.now()
      delete manager.resultDeliveryError
      ev("team.result_delivered", {
        data: { sessionID: manager.sessionID, status: state.status, reward: state.reward ?? null },
      })
    } catch (error) {
      manager.resultDeliveryError = String(error)
      ev("team.result_delivery_failed", {
        data: { sessionID: manager.sessionID, status: state.status, error: manager.resultDeliveryError },
      })
    }
  }
}
