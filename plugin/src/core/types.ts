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

export type TeamStatus = "running" | "paused" | "completed" | "cancelled" | "budget_exhausted" | "failed"

export type TaskStatus = "open" | "claimed" | "done" | "verified"

export type MemberStatus = "available" | "working" | "idle" | "offline"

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
 * counts. `cacheRead` is included in `tokensObserved` (ADR-0006); the split is diagnostic only.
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
  /** Optional diagnostic split of the observed tokens (input / output / reasoning / cache read/write). */
  breakdown?: MemberUsageBreakdown
  /** Successful usage readings applied to this ledger. */
  samples?: number
  lastSampledAt?: number
  /** Last read error while the session was unreadable; cleared by the next successful reading. */
  lastError?: string
  /** Set when a reading went below the high-water mark; cleared once usage passes it again. */
  rollbackAt?: number
}

export interface TeamMember {
  id: string
  name: string
  sessionID: string
  role: string
  status: MemberStatus
  joinedAt: number
  /** Present when the host reports session usage (OpenCode does). Absent in legacy states. */
  usage?: MemberUsage
  /** Present after the first event-driven idle wakeup (v0.4). */
  lastIdleWake?: IdleWakeState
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
  createdAt: number
  updatedAt: number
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

export interface TeamMessage {
  id: string
  seq: number
  at: number
  from: string
  to: string[]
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
}

export interface TeamBudget {
  /** Hard cap on real observed token usage (team-attributable deltas, see MemberUsage). */
  tokenBudget: number
  /**
   * Real token usage observed from member sessions and attributed to this team run
   * (sum of per-member positive deltas above baseline). This is the only quantity compared
   * against tokenBudget. It is a token count, NOT a currency amount.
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
  taskSeq: number
  messageSeq: number
  eventSeq: number
  createdAt: number
  updatedAt: number
}
