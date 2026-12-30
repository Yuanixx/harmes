/**
 * Harmes v0.3-dev team state model.
 *
 * Everything here is plain JSON on purpose: it is persisted as one value per team in the
 * OpenCode plugin KV (`ctx.storage`), and it is what the RPC `harmes.team.get` returns.
 */

export type Performative =
  | "broadcast"
  | "finding"
  | "emergency"
  | "message"
  | "proposal"
  | "challenge"
  | "handoff"
  | "request_help"
  | "offer_help"
  | "share"
  | "accept"

export type TeamStatus =
  | "running"
  | "paused"
  | "finalizing"
  | "completed"
  | "cancelled"
  | "budget_exhausted"
  | "failed"

export type TaskStatus = "open" | "claimed" | "done" | "verified" | "cancelled"

export type MemberStatus = "available" | "working" | "idle" | "offline" | "unavailable"

export type MemberFailureKind = "auth" | "model_unavailable" | "rate_limit" | "network" | "execution_error" | "unknown"

export type BudgetPressure = "normal" | "warning" | "critical"

/** Advisory budget phase; `settling` is finalizing/terminal and `tight` means reserve is exhausted. */
export type BudgetPhase = "normal" | "warning" | "tight" | "critical" | "settling"

export type BudgetCompliance = "compliant" | "exceeded" | "unknown"

/** How strongly final settlement was confirmed by host evidence. */
export type SettlementAssurance = "confirmed" | "best_effort" | "unknown"

export type AcceptanceStatus = "passed" | "failed" | "insufficient"

/**
 * Dynamic budget reservation (estimated, not enforced). Computed from recent observed positive
 * usage deltas; the token cap itself remains enforced from cumulative observed usage.
 */
export interface BudgetReservation {
  estimated: true
  enforced: false
  method: "recent-usage-deltas" | "no-history"
  activeMembers: number
  inFlightMembers: number
  wrapUpMembers: number
  estimatedTurnTokens: number
  inFlightReserve: number
  wrapUpReserve: number
  totalReserve: number
  safeRemainingTokens: number
  sampleCount: number
  computedAt: number
}

/** Persisted settlement bookkeeping while a team is finalizing. */
export interface TeamSettlement {
  startedAt: number
  deadlineAt: number
  /** Last time a positive usage delta arrived or was sampled during finalizing. */
  lastActivityAt: number
  baseReason: string
  attempts: number
  quietMs: number
  timeoutMs: number
  /** Optional default cap from startedAt if execution is first observed during settlement. */
  activeTimeoutMs?: number
  lastSyncedAt?: number
  lastObservedTokens?: number
  interruptedMembers?: string[]
  interruptFailures?: Array<{ memberID: string; error: string }>
  /** Async interrupt phase status; persisted so a restart can resume an unfinished phase. */
  interruptState?: "pending" | "done"
  interruptStartedAt?: number
  interruptDoneAt?: number
  /** Members observed executing (from status/events) while finalizing; empty means observed stopped. */
  executionActiveMembers?: string[]
  /**
   * Active members whose current session step already reached its terminal event. OpenCode
   * publishes session.step.ended/failed only after every tool call in that step has a durable
   * success/failure, so it is safe to interrupt them before the next step.
   */
  executionStepBoundaryMembers?: string[]
  executionEventsSeen?: number
  lastExecutionEventAt?: number
  executionStopped?: boolean | null
  usageConfirmed?: boolean
  usageStable?: boolean
  /** Number of consecutive settlement reads that saw unchanged cumulative usage. */
  stableReads?: number
  /** confirmed = host authoritative quiescence; best_effort = observed stops + stable reads; unknown = unconfirmed. */
  assurance?: SettlementAssurance
  outcome?: "quiet" | "timeout" | "cancelled"
  finalizedAt?: number
  /** Explicit boundaries of what the plugin can control/observe in the host (never overclaim). */
  hostLimitations?: string[]
}

/** Immutable settlement snapshot plus independently tracked lifetime usage integrity. */
export interface TeamUsageIntegrity {
  settlementSnapshot: {
    tokens: number
    budget: number
    reward: number
    status: TeamStatus
    settledAt: number
  }
  lifetimeUsage: {
    tokens: number
    lateTokens: number
    lateEventCount: number
    lastObservedAt?: number
    members?: Record<string, { tokensObserved: number; lateTokens: number; lastObserved?: number; breakdown?: MemberUsageBreakdown }>
  }
  integrity: {
    lateUsageDetected: boolean
    budgetViolationDetected: boolean
    experimentValid: boolean
    reason?: string
  }
}

export interface TeamOutcome {
  decidedAt: number
  delivery: {
    status: AcceptanceStatus | "unrecorded"
    accepted: boolean | null
    evidence?: string
    summary?: string
    recordID?: string
    recordedAt?: number
  }
  collaboration: {
    completed: boolean
    tasksVerified: number
    tasksTotal: number
    cancelledTasks?: number
  }
  budget: {
    limit: number
    /** When present, observed is the highest individual charge; breakdown is still team-wide. */
    memberTokenBudget?: number
    observed: number
    compliant: boolean | null
    compliance: BudgetCompliance
    overrun: number
    messagesLimit: number
    messagesObserved: number
    messagesCompliant: boolean | null
    breakdown?: TokenBreakdown
    costObserved?: number
    confirmedAt?: number
    reason?: string
  }
  reward: number
  wallTimeMs: number
  settlement: {
    attempts: number
    durationMs: number
    reason: "quiet" | "timeout" | "not_applicable"
    assurance: SettlementAssurance
    executionStopped: boolean | null
    usageConfirmed: boolean
    usageStable: boolean
    lateUsageDetected: boolean
  }
}

/** Exact character counters for payloads emitted by Harmes itself (token counts are estimates). */
export interface TeamContextAudit {
  briefs?: { count: number; chars: number }
  notices?: { count: number; chars: number }
  messageDeliveries?: { count: number; chars: number }
  toolResults?: { count: number; chars: number }
  updatedAt?: number
}

export interface TeamGoal {
  objective: string
  acceptance: string[]
  constraints: string[]
  /** Bumped every time the user changes the goal, so members can detect stale plans. */
  version: number
}

/**
 * Per-member token usage ledger (delta accounting, ADR-0006).
 *
 * OpenCode's `Session.Info.tokens` is a session-lifetime cumulative total (verified against
 * v2.7.0 `packages/core/src/session/projector.ts::applyUsage`: every `session.step.ended` /
 * `session.usage.recorded` ADDS the step usage to the session row). The team budget must only
 * count usage that happened during this team run, so each member keeps:
 *   - baseline      session total at the moment the member joined (excluded from the team budget)
 *   - lastObserved  high-water mark of the session total seen so far
 *   - tokensObserved sum of positive deltas above the baseline
 */
/**
 * Token usage split reported by the host (`Session.Info.tokens`), as session-lifetime cumulative
 * counts. `cacheRead` is included in `tokensObserved` (ADR-0006) but excluded from per-member charges.
 */
export interface TokenBreakdown {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
}

/** Per-member cumulative split deltas, maintained with the same high-water-mark rule as totals. */
export interface MemberUsageBreakdown {
  baseline?: TokenBreakdown
  lastObserved?: TokenBreakdown
  /** Team-attributable split counted for this member (sum of positive component deltas). */
  observed: TokenBreakdown
}

export interface MemberUsage {
  /** Session-lifetime cumulative tokens when the baseline was taken; null until first readable. */
  baseline: number | null
  /** Highest session-lifetime total observed so far (never lowered, so a rollback cannot double count). */
  lastObserved: number | null
  /** Team-attributable tokens counted for this member: sum of positive deltas since baseline. */
  tokensObserved: number
  /** Optional split of the observed tokens (input / output / reasoning / cache read/write). */
  breakdown?: MemberUsageBreakdown
  /** Successful usage readings applied to this ledger. */
  samples?: number
  lastSampledAt?: number
  /** Last read error while the session was unreadable; cleared by the next successful reading. */
  lastError?: string
  /** Set when a reading went below the high-water mark; cleared once usage passes it again. */
  rollbackAt?: number
  /** Session-lifetime cost when the host reports it; team-attributable cost is delta-accounted. */
  costBaseline?: number
  costLastObserved?: number
  costObserved?: number
}

/**
 * Host-observed execution state, kept independent from task ownership (`TeamTask.owner`) and
 * collaboration availability (`TeamMember.status`). Releasing/merging a task must not erase the
 * fact that the same session is still executing the tool call that released it.
 */
export interface MemberHostExecution {
  active: boolean
  lastEvent: string
  updatedAt: number
  /** True after the current step reached session.step.ended/failed (tool outcomes durable). */
  stepBoundary?: boolean
}

export interface TeamMember {
  id: string
  name: string
  sessionID: string
  role: string
  status: MemberStatus
  joinedAt: number
  /** A dynamically spawned session must be durably registered before its first wake. */
  pendingBrief?: true
  /** Actual runtime delivery attempts, never raw synthetic prompts or message bodies. */
  inbox?: MemberInboxEntry[]
  /** Host session execution state; absent in legacy/fake states without lifecycle events. */
  hostExecution?: MemberHostExecution
  /** Present when the host reports session usage (OpenCode does). Absent in legacy states. */
  usage?: MemberUsage
  /** Present after the first event-driven idle wakeup (v0.4). */
  lastIdleWake?: IdleWakeState
  /** Self-reported current work (shared with teammates through observe / world). */
  intent?: MemberIntent
  /** Last execution failure classification; cleared after a successful execution. */
  failure?: MemberFailure
}

export interface MemberInboxEntry {
  kind: "brief" | "notice"
  at: number
  ok: boolean
  text: string
  taskIDs: string[]
}

export interface MemberIntent {
  text: string
  at: number
  /** Optional task this intent refers to. Cleared automatically when that task is retired. */
  taskID?: string
}

export interface MemberFailure {
  kind: MemberFailureKind
  message?: string
  /** Consecutive failed executions since the last success. */
  count: number
  at: number
  /** True once the runtime considers the member unavailable. */
  persistent?: boolean
}

export interface TeamTask {
  id: string
  title: string
  status: TaskStatus
  owner?: string
  createdBy: string
  deps: string[]
  summary?: string
  evidence?: string
  verifiedBy?: string
  verifyEvidence?: string
  /** Present when a task is cancelled or merged into another task (status = "cancelled"). */
  closure?: TaskClosure
  /** Last verifier reminder delivered for this completion, so it is never sent twice. */
  verifyReminder?: { signature: string; at: number; memberIDs: string[] }
  createdAt: number
  updatedAt: number
}

export interface TaskClosure {
  by: string
  at: number
  reason: string
  evidence: string
  /** Target task id when this task was merged into another task. */
  supersededBy?: string
}

/** Explicit independent acceptance record; never inferred from team status or chat messages. */
export interface AcceptanceRecord {
  id: string
  at: number
  source: string
  status: AcceptanceStatus
  summary: string
  evidence?: string
  taskID?: string
  recordedBy?: string
}

export interface DeliveryResult {
  memberID: string
  ok: boolean
  error?: string
}

/** Read receipt: an addressed member acknowledged the message (via `team_observe { markRead: true }`). */
export interface MessageRead {
  memberID: string
  at: number
}

/** Observation receipt: the message body was included in a member's tool response content. */
export interface MessageObservation {
  memberID: string
  at: number
}

export interface TeamMessage {
  id: string
  seq: number
  at: number
  from: string
  to: string[]
  /** Preserve the sender's audience: with two members, a broadcast and a DM have the same recipients. */
  audience?: "team" | "direct"
  performative: Performative
  text: string
  refs: string[]
  evidence?: string
  /** Message-size estimate in message units (ceil(text.length / 4)). NOT a real token count. */
  cost: number
  deliveries: DeliveryResult[]
  /**
   * Read receipts, one per addressed member that has explicitly read the message.
   * Absent on legacy messages (written before ADR-0009): those count as unread for every recipient.
   */
  reads?: MessageRead[]
  /** Observation receipts (body returned to the member); distinct from explicit read receipts. */
  observations?: MessageObservation[]
}

export interface TeamUsageLedger {
  version: 1
  /** tokensObserved already present in a legacy state before the delta ledger was adopted (0 for new teams). */
  legacyObserved: number
  adoptedAt: number
  /** Last time usage was synced from the host (ms). */
  syncedAt?: number
  /** Number of sync passes (observe / mutation / host event). */
  syncs?: number
  /** Team-wide observed split (sum of member breakdowns), present when the host reports a split. */
  breakdown?: TokenBreakdown
  /** Recent positive charged deltas (most recent last, capped), used for advisory reserve estimates. */
  recentDeltas?: number[]
  /** Team-attributable cost reported by the host, when the host exposes a numeric cost. */
  costObserved?: number
}

export interface TeamBudget {
  /** Hard cap applied to budgetUsed(state). */
  tokenBudget: number
  /** When present, each member has this cap, excluding known cache reads. */
  memberTokenBudget?: number
  /**
   * Real token usage observed from member sessions and attributed to this team run
   * (sum of per-member positive deltas above baseline). Shared budgets charge this total.
   */
  tokensObserved: number
  /**
   * Message-size estimate in "message units" (ceil(text.length / 4) per message), audit only.
   * It is NOT a real token count and is NOT compared against tokenBudget.
   */
  messageUnits: number
  /** @deprecated Legacy name of `messageUnits` (states written before ADR-0006). Migrated on first write. */
  tokensSpent?: number
  maxMessages: number
  messagesSpent: number
  /** Highest wrap-up pressure level already announced for this budget. */
  wrapUpWarned?: "warning" | "critical"
  /** Delta ledger metadata; present once usage accounting is active (host reports usage). */
  usage?: TeamUsageLedger
}

/**
 * The session that created a team through `team_create` (v0.4).
 * Management tools (`team_status`, `team_pause`, `team_resume`, `team_cancel`, `team_result`,
 * `team_list`) only work for this session, and terminal teams deliver their final result to it.
 * Absent on legacy states and on teams created through the admin RPC.
 */
export interface TeamManager {
  sessionID: string
  /** Opt-in only: a verified round stays in this team until its creator adds work or finishes. */
  ongoing?: boolean
  awaitingManagerSince?: number
  /** Tasks are append-only. This prefix (including cancellations) belongs to reviewed rounds. */
  reviewedTaskCount?: number
  /** Bounded, read-only handover explicitly selected at creation. Never a session binding. */
  previousWork?: string
  /** Present only for managed teams created with task-driven growth. Includes offline seats. */
  maxMembers?: number
  /** Agent/model inherited by the member sessions at creation time (best effort). */
  agent?: string
  model?: unknown
  createdAt: number
  /** Set once the terminal result notice has been delivered to the manager session. */
  resultDeliveredAt?: number
  resultDeliveryError?: string
  /**
   * Short-lived claim written to the KV before the synthetic result is delivered, so a second
   * plugin instance (hot reload, another server process) does not send a duplicate notice.
   */
  resultDeliveryClaim?: { owner: string; at: number; key: string }
}

/** A cooperative file lock: protects a path from concurrent edits by two members. */
export interface FileLock {
  /** Normalized path as the member wrote it (separators normalized). */
  path: string
  /** Comparison key (case-insensitive on purpose: Windows/macOS workspaces are). */
  key: string
  owner: string
  taskID?: string
  note?: string
  acquiredAt: number
}

/** Last idle wakeup sent to a member, so the same pending work never wakes it twice. */
export interface IdleWakeState {
  at: number
  signature: string
}

export interface TeamEvent {
  teamID?: string
  seq: number
  at: number
  type: string
  memberID?: string
  taskID?: string
  messageID?: string
  data?: Record<string, unknown>
}

export interface TeamState {
  schemaVersion: 1
  id: string
  goal: TeamGoal
  status: TeamStatus
  reason?: string
  /** Single team reward. There is deliberately no per-member reward field. */
  reward?: number
  /** Session that created the team via the `team_create` tool (v0.4). Absent on legacy/RPC teams. */
  manager?: TeamManager
  members: TeamMember[]
  /** Cooperative file locks held by members (v0.4). */
  fileLocks?: FileLock[]
  /** Overlap pairs already announced (`minID|maxID`), so each pair warns once (v0.4.1). */
  overlapWarned?: string[]
  tasks: TeamTask[]
  messages: TeamMessage[]
  events: TeamEvent[]
  budget: TeamBudget
  /** Explicit independent acceptance records (manager-recorded, persisted with team state). */
  independentAcceptance?: AcceptanceRecord[]
  /** Present while the team is finalizing: settlement attempt state and deadline. */
  settlement?: TeamSettlement
  /** Final separated outcome (delivery / collaboration / budget / reward), decided after settlement. */
  outcome?: TeamOutcome
  /** Exact character counters for plugin-emitted payloads (P0.2 context audit). */
  contextAudit?: TeamContextAudit
  /** Settlement snapshot vs independently tracked lifetime usage (late usage is never lost). */
  usageIntegrity?: TeamUsageIntegrity
  /** When all tasks existed but are now cancelled: bounded replanning deadline. */
  emptyTasksSince?: number
  emptyTasksDeadlineAt?: number
  /** Last meaningful collaboration progress (task/message/goal/intent); used for stall detection. */
  lastProgressAt?: number
  /** When the current quiet period was flagged as stalled (cleared by the next progress event). */
  stallNoticeAt?: number
  taskSeq: number
  messageSeq: number
  eventSeq: number
  createdAt: number
  updatedAt: number
}
