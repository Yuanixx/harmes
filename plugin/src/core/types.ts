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

export interface TeamMember {
  id: string
  name: string
  sessionID: string
  role: string
  status: MemberStatus
  joinedAt: number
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
  /** Budget units charged for this message (placeholder estimate until real token usage is wired). */
  cost: number
  deliveries: DeliveryResult[]
}

export interface TeamBudget {
  tokenBudget: number
  /** Charged by Harmes itself (message estimate). Placeholder until real usage is the hard limit. */
  tokensSpent: number
  /** Sum of real per-session token usage observed via the host, when the host reports it. */
  tokensObserved: number
  maxMessages: number
  messagesSpent: number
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
  members: TeamMember[]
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
