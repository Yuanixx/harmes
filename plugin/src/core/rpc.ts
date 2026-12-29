/**
 * RPC contract for the Harmes team plugin.
 *
 * Exposed by OpenCode as `POST /api/rpc/harmes.team/:method` (body `{ input }`), and its events
 * reach `GET /api/event` as `rpc.harmes.team.event`. Schemas are Standard Schema v1, which the
 * plugin RPC layer accepts directly.
 */

import { S, array, object, optional } from "./schema.ts"

export const RPC_ID = "harmes.team"

const memberSpec = object({
  id: optional(S.nonEmptyString()),
  name: S.nonEmptyString(),
  agent: optional(S.nonEmptyString()),
  model: optional(S.any()),
  role: optional(S.string()),
})

const taskSpec = object({
  id: optional(S.nonEmptyString()),
  title: S.nonEmptyString(),
  deps: optional(array(S.string())),
  createdBy: optional(S.nonEmptyString()),
})

export const createTeamSchema = object({
  objective: S.nonEmptyString(),
  acceptance: array(S.nonEmptyString()),
  constraints: optional(array(S.string())),
  members: array(memberSpec),
  tasks: optional(array(taskSpec)),
  tokenBudget: optional(S.positiveInt()),
  maxMessages: optional(S.positiveInt()),
})

export const getTeamSchema = object({ teamID: S.nonEmptyString() })

export const observeSchema = object({
  teamID: S.nonEmptyString(),
  memberID: S.nonEmptyString(),
  afterSeq: optional(S.number()),
  /** Record read receipts for messages addressed to `memberID` (default false: read-only view). */
  markRead: optional(S.boolean()),
})

export const cancelSchema = object({
  teamID: S.nonEmptyString(),
  reason: optional(S.string()),
  /** Audit label of who asked for the change (defaults to "user"). */
  actor: optional(S.string()),
})

export const setGoalSchema = object({
  teamID: S.nonEmptyString(),
  objective: optional(S.nonEmptyString()),
  acceptance: optional(array(S.nonEmptyString())),
  constraints: optional(array(S.string())),
  actor: optional(S.string()),
})

export const tellSchema = object({
  teamID: S.nonEmptyString(),
  to: S.nonEmptyString(),
  text: S.nonEmptyString(),
  actor: optional(S.string()),
})

export const pauseSchema = object({
  teamID: S.nonEmptyString(),
  reason: optional(S.string()),
  actor: optional(S.string()),
})

export const resumeSchema = object({
  teamID: S.nonEmptyString(),
  actor: optional(S.string()),
})

export const eventEnvelopeSchema = object({
  teamID: S.nonEmptyString(),
  seq: S.number(),
  at: S.number(),
  type: S.nonEmptyString(),
  memberID: optional(S.string()),
  taskID: optional(S.string()),
  messageID: optional(S.string()),
  data: optional(S.any()),
})

export function buildRpcDefinition() {
  return {
    id: RPC_ID,
    methods: {
      create: { input: createTeamSchema, output: S.any() },
      get: { input: getTeamSchema, output: S.any() },
      list: { input: object({}), output: S.any() },
      observe: { input: observeSchema, output: S.any() },
      cancel: { input: cancelSchema, output: S.any() },
      setGoal: { input: setGoalSchema, output: S.any() },
      tell: { input: tellSchema, output: S.any() },
      pause: { input: pauseSchema, output: S.any() },
      resume: { input: resumeSchema, output: S.any() },
    },
    events: {
      event: { schema: eventEnvelopeSchema },
    },
  } as const
}
