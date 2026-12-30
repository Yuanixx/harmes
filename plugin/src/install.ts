/**
 * OpenCode adapter for the Harmes runtime.
 *
 * Only touches plugin-surface APIs verified in docs/M2-access-points.md:
 *   ctx.storage.get/set            (SQLite KV, namespaced per plugin)
 *   ctx.rpc.register(definition, handlers) + registration.events.emit
 *   ctx.tool.transform(editor => editor.add(tool))
 *   ctx.session.create({ title, metadata, agent?, model?, location? })
 *   ctx.session.get({ sessionID })            -> Session.Info { tokens: TokenUsage.Info, ... }
 *   ctx.session.synthetic({ sessionID, text, description, metadata, delivery, resume? })
 *   ctx.session.interrupt({ sessionID, resume? })
 *   ctx.permission.assert({ sessionID, agent, action, resources, save, metadata })
 *   ctx.event.subscribe({ types, signal })    -> AsyncIterable<{ type, data }>
 *   ctx.options                               (PluginOptions record from opencode config)
 *
 * Argument shapes were re-verified against the v2.7.0 sources on 2026-12-29
 * (docs/M2-promise-api-verified.md); the earlier `get(sessionID)` / `interrupt(sessionID)`
 * string-argument calls were wrong for the Promise API and are fixed here.
 *
 * The context is typed structurally so this module runs unchanged against the fake host used in
 * local tests; `entry.ts` binds it to the real `@opencode/plugin` Promise API.
 */

import { HarmesRuntime, TeamError, panelEvent, resolveTokenBudget } from "./core/runtime.ts"
import type { CreateTeamInput, DeliveryClaim, StateStore, TeamHost } from "./core/runtime.ts"
import type { TeamEvent, TeamState, TokenBreakdown } from "./core/types.ts"
import { buildToolSpecs } from "./core/tools.ts"
import { RPC_ID, buildRpcDefinition } from "./core/rpc.ts"
import { issuesToText } from "./core/schema.ts"

export interface HarmesEventSource {
  subscribe(options?: { types?: readonly string[]; signal?: AbortSignal }): AsyncIterable<{
    type: string
    data?: unknown
  }>
}

export interface HarmesPluginContext {
  location?: unknown
  options?: Record<string, unknown>
  /** Session lifecycle events, used to keep member status (busy/available/offline) truthful. */
  event?: HarmesEventSource
  storage: {
    get(key: string): Promise<unknown>
    set(key: string, value: unknown): Promise<void>
    remove?(key: string): Promise<void>
  }
  rpc?: {
    register(
      definition: unknown,
      handlers: Record<string, (input: any) => Promise<unknown> | unknown>,
    ): Promise<{
      events?: { emit(name: string, data: unknown): Promise<void> | void }
      dispose?: () => Promise<void> | void
    }>
  }
  tool: {
    transform(callback: (editor: { add(tool: unknown): void }) => void | Promise<void>): Promise<unknown> | unknown
  }
  session: {
    create(input: Record<string, unknown>): Promise<{ id: string }>
    get(input: { sessionID: string }): Promise<unknown>
    synthetic(input: Record<string, unknown>): Promise<unknown>
    interrupt(input: { sessionID: string; resume?: boolean }): Promise<unknown>
    /**
     * OpenCode 2.7 experimental.step hook runs before each model step / provider request. Optional
     * so hosts without hook support fall back to event-driven finalization interrupts.
     */
    hook?(
      name: string,
      callback: (event: any) => Promise<void> | void,
      options?: { providerID?: string },
    ): Promise<{ dispose?: () => Promise<void> | void }> | { dispose?: () => Promise<void> | void }
  }
  permission?: {
    assert(input: Record<string, unknown>): Promise<void>
  }
}

export interface HarmesInstallOptions {
  defaultTokenBudget?: number
  defaultMaxMessages?: number
  /** Initial member count for `team_create` without tasks (default 3). */
  defaultTeamMembers?: number
  /** Hard caps for teams created through `team_create` (defaults: 1,000,000 tokens, 1000 messages, 1 active team per session). */
  maxTokenBudgetPerTeam?: number
  maxMaxMessagesPerTeam?: number
  maxActiveTeamsPerSession?: number
  /** Notice coalescing / wakeup throttling (defaults: 30ms, 500ms, 20 per minute). */
  noticeCoalesceMs?: number
  noticeMinIntervalMs?: number
  maxNoticeDeliveriesPerMinute?: number
  /** Stall handling (defaults: remind after 120s, fail after 600s; 0 disables). */
  stallNoticeMs?: number
  stallAbortMs?: number
  /** Grace window after claiming a result delivery before re-reading the claim (default 20ms). */
  resultDeliverySettleMs?: number
  /** Usage quiet window before a finalizing team may settle (ms, default 1000). */
  finalizationQuietMs?: number
  /** Extra stable-read hold when host cannot authoritatively confirm quiescence (default 2*quiet). */
  finalizationUnconfirmedHoldMs?: number
  /** Per-member interrupt timeout inside the shared settlement deadline (ms, default 2000). */
  finalizationInterruptTimeoutMs?: number
  /** Minimum settlement assurance accepted for reward=1 (`confirmed` needs host support). */
  requiredSettlementAssurance?: "confirmed" | "best_effort"
  /** Fixed settlement limit in ms. If omitted: 10 s idle or 40 s with active execution, measured from finalizing. */
  finalizationTimeoutMs?: number
  /** Replanning grace after all tasks were cancelled before failing explicitly (ms, default 30000). */
  emptyTasksGraceMs?: number
}

export interface HarmesInstallHandle {
  runtime: HarmesRuntime
  toolNames: string[]
  dispose(): Promise<void>
}

/**
 * Total tokens from `Session.Info.tokens`.
 *
 * v2.7.0 shape (packages/schema/src/token-usage.ts): `{ input, output, reasoning, cache: { read, write } }`,
 * with total = input + output + reasoning + cache.read + cache.write. Older/simple hosts that only report
 * `total` or flat numbers are still accepted.
 */
export function sumTokens(tokens: unknown): number | undefined {
  if (typeof tokens === "number") return Number.isFinite(tokens) ? tokens : undefined
  if (typeof tokens !== "object" || tokens === null) return undefined
  const record = tokens as Record<string, unknown>
  const num = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? value : undefined
  const cache =
    typeof record.cache === "object" && record.cache !== null ? (record.cache as Record<string, unknown>) : undefined
  const parts = [
    num(record.input),
    num(record.output),
    num(record.reasoning),
    cache ? num(cache.read) : undefined,
    cache ? num(cache.write) : undefined,
  ]
  if (parts.some((part) => part !== undefined)) {
    return parts.reduce<number>((sum, part) => sum + (part ?? 0), 0)
  }
  const total = num(record.total)
  if (total !== undefined) return total
  let sum = 0
  let found = false
  for (const value of Object.values(record)) {
    const n = num(value)
    if (n !== undefined) {
      sum += n
      found = true
    }
  }
  return found ? sum : undefined
}

/** Splits `Session.Info.tokens` into the five components counted by `sumTokens`; undefined for flat totals. */
export function tokenBreakdown(tokens: unknown): TokenBreakdown | undefined {
  if (typeof tokens !== "object" || tokens === null) return undefined
  const record = tokens as Record<string, unknown>
  const num = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
  const cache =
    typeof record.cache === "object" && record.cache !== null ? (record.cache as Record<string, unknown>) : undefined
  const input = num(record.input)
  const output = num(record.output)
  const reasoning = num(record.reasoning)
  const cacheRead = cache ? num(cache.read) : undefined
  const cacheWrite = cache ? num(cache.write) : undefined
  if (input === undefined && output === undefined && reasoning === undefined && cacheRead === undefined && cacheWrite === undefined) {
    return undefined
  }
  return {
    input: input ?? 0,
    output: output ?? 0,
    reasoning: reasoning ?? 0,
    cacheRead: cacheRead ?? 0,
    cacheWrite: cacheWrite ?? 0,
  }
}

/** Normalises `Session.Info.cost` (number or `{ amount }`/`{ value }` money shape) to a finite non-negative number. */
export function numericCost(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) return raw
  if (typeof raw === "object" && raw !== null) {
    const record = raw as Record<string, unknown>
    for (const key of ["amount", "value"]) {
      const value = record[key]
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value
    }
  }
  return undefined
}

/** `Session.create` takes a `Location.Ref` (`{ directory, workspaceID? }`), not a full `Location.Info`. */
function toLocationRef(location: unknown): Record<string, unknown> | undefined {
  if (typeof location !== "object" || location === null) return undefined
  const record = location as Record<string, unknown>
  if (typeof record.directory !== "string" || record.directory.length === 0) return undefined
  return typeof record.workspaceID === "string" && record.workspaceID.length > 0
    ? { directory: record.directory, workspaceID: record.workspaceID }
    : { directory: record.directory }
}

/** Plugin options come from the OpenCode config (`ctx.options`); explicit arguments win. */
export function resolveOptions(
  ctxOptions: Record<string, unknown> | undefined,
  explicit: HarmesInstallOptions = {},
): HarmesInstallOptions {
  const out: HarmesInstallOptions = {}
  const raw = ctxOptions ?? {}
  const positive = (key: keyof HarmesInstallOptions, integer = false) => {
    const value = raw[key as string]
    if (typeof value === "number" && Number.isFinite(value) && value >= 1 && (!integer || Number.isInteger(value))) {
      ;(out as Record<string, unknown>)[key] = value
    }
  }
  const nonNegative = (key: keyof HarmesInstallOptions) => {
    const value = raw[key as string]
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      ;(out as Record<string, unknown>)[key] = value
    }
  }
  positive("defaultTokenBudget")
  positive("defaultMaxMessages", true)
  positive("defaultTeamMembers", true)
  positive("maxTokenBudgetPerTeam")
  positive("maxMaxMessagesPerTeam", true)
  positive("maxActiveTeamsPerSession", true)
  nonNegative("noticeCoalesceMs")
  nonNegative("noticeMinIntervalMs")
  nonNegative("maxNoticeDeliveriesPerMinute")
  nonNegative("resultDeliverySettleMs")
  nonNegative("stallNoticeMs")
  nonNegative("stallAbortMs")
  nonNegative("finalizationQuietMs")
  nonNegative("finalizationUnconfirmedHoldMs")
  positive("finalizationInterruptTimeoutMs")
  nonNegative("emptyTasksGraceMs")
  positive("finalizationTimeoutMs")
  if (raw.requiredSettlementAssurance === "confirmed" || raw.requiredSettlementAssurance === "best_effort") {
    out.requiredSettlementAssurance = raw.requiredSettlementAssurance
  }
  return { ...out, ...explicit }
}

/** Extracts a short failure/reason string from a host session event without assuming one shape. */
function failureInfo(data: Record<string, unknown> | undefined): { error?: string; message?: string; reason?: string } {
  if (!data) return {}
  const pick = (value: unknown, depth: number, out: string[]): void => {
    if (typeof value === "string") {
      if (value.trim()) out.push(value.trim())
      return
    }
    if (!value || typeof value !== "object" || depth <= 0) return
    const record = value as Record<string, unknown>
    for (const key of ["message", "data", "cause", "error", "reason", "code", "name"]) {
      if (record[key] !== undefined) pick(record[key], depth - 1, out)
    }
  }
  const out: { error?: string; message?: string; reason?: string } = {}
  if (data.error !== undefined) {
    const parts: string[] = []
    pick(data.error, 3, parts)
    const text = [...new Set(parts)].join(" ").slice(0, 500)
    if (text) out.error = text
  }
  if (typeof data.message === "string" && data.message.trim()) out.message = data.message.slice(0, 500)
  if (typeof data.reason === "string" && data.reason.trim()) out.reason = data.reason.slice(0, 500)
  if (!out.error && out.message) out.error = out.message
  return out
}

const MEMBER_EVENTS = [
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.step.started",
  "session.step.ended",
  "session.step.failed",
  "session.deleted",
  // v2.7.0 publishes the session's cumulative tokens after every step / auxiliary usage record.
  "session.usage.updated",
] as const

export function createKvStore(storage: HarmesPluginContext["storage"]): StateStore {
  const teamKey = (id: string) => `team/${id}`
  const INDEX_KEY = "teams/index"
  let indexChain: Promise<unknown> = Promise.resolve()

  const readIndex = async (): Promise<string[]> => {
    const raw = await storage.get(INDEX_KEY)
    return Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === "string") : []
  }
  const withIndex = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = indexChain.then(fn, fn)
    indexChain = run.catch(() => undefined)
    return run
  }

  return {
    async load(teamID) {
      const raw = await storage.get(teamKey(teamID))
      return raw ? (raw as TeamState) : undefined
    },
    async save(state) {
      // Plain JSON snapshot: the KV stores JSON and callers must not keep a live reference.
      const snapshot = JSON.parse(JSON.stringify(state)) as TeamState
      await storage.set(teamKey(state.id), snapshot)
      await withIndex(async () => {
        const ids = await readIndex()
        if (!ids.includes(state.id)) await storage.set(INDEX_KEY, [...ids, state.id])
      })
    },
    async list() {
      const ids = await readIndex()
      const out: TeamState[] = []
      for (const id of ids) {
        const raw = await storage.get(teamKey(id))
        if (raw) out.push(raw as TeamState)
      }
      return out
    },
    async loadDeliveryClaim(teamID) {
      const raw = await storage.get(`delivery/${teamID}`)
      if (typeof raw !== "object" || raw === null) return undefined
      const record = raw as Partial<DeliveryClaim>
      if (typeof record.owner !== "string" || typeof record.at !== "number" || typeof record.key !== "string") return undefined
      return { owner: record.owner, at: record.at, key: record.key }
    },
    async saveDeliveryClaim(teamID, claim) {
      await storage.set(`delivery/${teamID}`, claim)
    },
    async clearDeliveryClaim(teamID, key) {
      const raw = await storage.get(`delivery/${teamID}`)
      if (typeof raw !== "object" || raw === null || (raw as Partial<DeliveryClaim>).key !== key) return
      if (typeof storage.remove === "function") await storage.remove(`delivery/${teamID}`)
      else await storage.set(`delivery/${teamID}`, null)
    },
  }
}

function toolFailure(code: string, message: string) {
  return {
    output: { ok: false, error: { code, message } },
    content: `ERROR [${code}]: ${message}`,
  }
}

/** Structured panel errors. Do not forward arbitrary host exceptions to the UI. */
function panelError(error: unknown) {
  if (error instanceof TeamError) {
    return { ok: false as const, error: { code: error.code, message: error.message } }
  }
  return {
    ok: false as const,
    error: { code: "internal", message: "团队服务未能完成操作，请刷新后核对团队状态。" },
  }
}

export async function installHarmes(
  ctx: HarmesPluginContext,
  options: HarmesInstallOptions = {},
): Promise<HarmesInstallHandle> {
  const effective = resolveOptions(ctx.options, options)
  const sinks: Array<(event: TeamEvent) => void> = []
  const locationRef = toLocationRef(ctx.location)
  const host: TeamHost = {
    now: () => Date.now(),
    newID: (prefix) => `${prefix}_${Math.random().toString(36).slice(2, 10)}`,
    async deliver(input) {
      await ctx.session.synthetic({
        // Deterministic id for a brief or final result, already `msg_*`-shaped: the host rejects any
        // synthetic id that does not start with `msg_` (SchemaError). A same-id replay resolves
        // to the same inbox item, so concurrent or replayed deliveries stay single.
        ...(input.id ? { id: input.id } : {}),
        sessionID: input.sessionID,
        text: input.text,
        description: input.description,
        metadata: input.metadata,
        delivery: input.delivery,
        ...(input.resume === false ? { resume: false } : {}),
      })
    },
    async interrupt(sessionID) {
      await ctx.session.interrupt({ sessionID })
    },
    emit(event) {
      for (const sink of sinks) {
        try {
          sink(event)
        } catch {
          // an event listener must never break a state transition
        }
      }
    },
    async usage(sessionID) {
      // Promise API: ctx.session.get({ sessionID }) resolves to Session.Info (tokens/cost/time/outcome).
      // Errors are rethrown so the runtime can record WHY a member could not be read (the runtime
      // treats a failed reading as unknown, never as zero usage).
      const info = (await ctx.session.get({ sessionID })) as { tokens?: unknown } | undefined
      return sumTokens(info?.tokens)
    },
    async usageDetail(sessionID) {
      const info = (await ctx.session.get({ sessionID })) as { tokens?: unknown; cost?: unknown } | undefined
      const total = sumTokens(info?.tokens)
      if (total === undefined) return undefined
      const breakdown = tokenBreakdown(info?.tokens)
      const cost = numericCost(info?.cost)
      return { total, ...(breakdown ? { breakdown } : {}), ...(cost !== undefined ? { cost } : {}) }
    },
    async sessionInfo(sessionID) {
      // Best effort: Session.Info carries `agent` (the model follows the agent config); some hosts
      // also report `model` directly. Unknown sessions simply yield no inherited settings.
      const info = (await ctx.session.get({ sessionID })) as { agent?: unknown; model?: unknown } | undefined
      if (!info) return undefined
      return {
        ...(typeof info.agent === "string" && info.agent.length > 0 ? { agent: info.agent } : {}),
        ...(info.model !== undefined && info.model !== null ? { model: info.model } : {}),
      }
    },
    async spawnMember(input) {
      const created = await ctx.session.create({
        title: input.title,
        metadata: input.metadata,
        ...(input.agent ? { agent: input.agent } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(locationRef ? { location: locationRef } : {}),
      })
      return { id: created.id }
    },
  }

  const store = createKvStore(ctx.storage)
  const runtime = new HarmesRuntime(host, store, {
    noticeCoalesceMs: effective.noticeCoalesceMs ?? 30,
    noticeMinIntervalMs: effective.noticeMinIntervalMs ?? 500,
    maxNoticeDeliveriesPerMinute: effective.maxNoticeDeliveriesPerMinute ?? 20,
    ...(effective.resultDeliverySettleMs !== undefined ? { resultDeliverySettleMs: effective.resultDeliverySettleMs } : {}),
    ...(effective.stallNoticeMs !== undefined ? { stallNoticeMs: effective.stallNoticeMs } : {}),
    ...(effective.stallAbortMs !== undefined ? { stallAbortMs: effective.stallAbortMs } : {}),
    ...(effective.finalizationQuietMs !== undefined ? { finalizationQuietMs: effective.finalizationQuietMs } : {}),
    ...(effective.finalizationTimeoutMs !== undefined ? { finalizationTimeoutMs: effective.finalizationTimeoutMs } : {}),
    ...(effective.finalizationUnconfirmedHoldMs !== undefined
      ? { finalizationUnconfirmedHoldMs: effective.finalizationUnconfirmedHoldMs }
      : {}),
    ...(effective.finalizationInterruptTimeoutMs !== undefined
      ? { finalizationInterruptTimeoutMs: effective.finalizationInterruptTimeoutMs }
      : {}),
    ...(effective.requiredSettlementAssurance !== undefined
      ? { requiredSettlementAssurance: effective.requiredSettlementAssurance }
      : {}),
    ...(effective.emptyTasksGraceMs !== undefined ? { emptyTasksGraceMs: effective.emptyTasksGraceMs } : {}),
  })
  // Stop finalizing members before the runner starts their next model request. OpenCode exposes
  // experimental.step before each provider request; if missing, event-driven settlement remains.
  let stepHookRegistration: { dispose?: () => Promise<void> | void } | undefined
  let contextHookRegistration: { dispose?: () => Promise<void> | void } | undefined
  if (ctx.session && typeof ctx.session.hook === "function") {
    try {
      stepHookRegistration = await ctx.session.hook("experimental.step", async (event: any) => {
        const sessionID = event?.sessionID
        if (typeof sessionID !== "string") return
        try {
          await runtime.interruptMemberBeforeStep(sessionID)
        } catch {
          // best effort: fall back to session.step.ended/execution.* settlement handling
        }
      })
    } catch {
      stepHookRegistration = undefined
    }
  }

  // Keep member status truthful from real session lifecycle events (best effort: the host may not
  // expose an event stream, in which case status stays driven by task actions alone).
  const monitorAbort = new AbortController()
  if (ctx.event && typeof ctx.event.subscribe === "function") {
    void (async () => {
      try {
        for await (const event of ctx.event!.subscribe({ types: MEMBER_EVENTS, signal: monitorAbort.signal })) {
          const data = (event?.data as { sessionID?: unknown; tokens?: unknown; [key: string]: unknown } | undefined) ?? undefined
          const sessionID = data?.sessionID
          if (typeof sessionID !== "string" || typeof event?.type !== "string") continue
          try {
            if (event.type === "session.usage.updated") {
              const total = sumTokens(data?.tokens)
              if (total !== undefined) await runtime.noteUsage(sessionID, total, tokenBreakdown(data?.tokens))
              continue
            }
            await runtime.noteSessionEvent(event.type, sessionID, failureInfo(data))
          } catch {
            // activity/usage tracking must never break the event loop
          }
        }
      } catch {
        // stream closed / aborted
      }
    })()
  }
  const createTeam = async (input: any) => {
    const cap = resolveTokenBudget(input, effective.defaultTokenBudget)
    const teamID = host.newID("team") as string
    const members: CreateTeamInput["members"] = []
    for (let index = 0; index < input.members.length; index++) {
      const spec = input.members[index]
      const memberID: string = spec.id ?? `m${index + 1}`
      const created = await ctx.session.create({
        title: `Harmes ${teamID} · ${spec.name}`,
        metadata: { harmes: { teamID, memberID, name: spec.name, kind: "member" } },
        ...(spec.agent ? { agent: spec.agent } : {}),
        ...(spec.model !== undefined ? { model: spec.model } : {}),
        ...(locationRef ? { location: locationRef } : {}),
      })
      members.push({ id: memberID, name: spec.name, sessionID: created.id, role: spec.role ?? "teammate" })
    }
    const state = await runtime.createTeam({
      id: teamID,
      goal: {
        objective: input.objective,
        acceptance: input.acceptance,
        constraints: input.constraints ?? [],
      },
      members,
      tasks: input.tasks,
      ...cap,
      maxMessages: input.maxMessages ?? effective.defaultMaxMessages ?? 400,
    })
    await runtime.bootstrap(teamID)
    return {
      teamID: state.id,
      status: state.status,
      members: state.members.map((m) => ({ id: m.id, name: m.name, sessionID: m.sessionID })),
      budget: state.budget,
    }
  }

  const rpcHandlers: Record<string, (input: any) => Promise<unknown> | unknown> = {
    create: createTeam,
    get: (input) => runtime.get(input.teamID),
    list: async () => ({ teams: await runtime.listSummaries() }),
    observe: (input) =>
      runtime.observe(input.teamID, input.memberID, {
        afterSeq: input.afterSeq,
        markRead: input.markRead,
        includeEvidence: input.includeEvidence,
        taskIDs: input.taskIDs,
      }),
    cancel: async (input) => {
      const state = await runtime.cancel(input.teamID, input.reason, input.actor)
      return { teamID: state.id, status: state.status, reward: state.reward ?? null }
    },
    setGoal: async (input) => {
      const state = await runtime.setGoal(
        input.teamID,
        {
          objective: input.objective,
          acceptance: input.acceptance,
          constraints: input.constraints,
        },
        input.actor,
      )
      return { teamID: state.id, goal: state.goal }
    },
    tell: async (input) => {
      const { message } = await runtime.userTell(input.teamID, { to: input.to, text: input.text, actor: input.actor })
      return { messageID: message.id, to: message.to }
    },
    pause: async (input) => {
      const state = await runtime.pause(input.teamID, { reason: input.reason, actor: input.actor })
      return { teamID: state.id, status: state.status, reason: state.reason }
    },
    resume: async (input) => {
      const state = await runtime.resume(input.teamID, input.actor)
      return { teamID: state.id, status: state.status }
    },
    // Scoped panel surface. Errors are returned as structured `{ ok: false, error }` values so
    // the panel can tell "permission denied" apart from "empty list" and from transport failures.
    panelScope: async (input) => {
      try {
        return { ok: true as const, ...(await runtime.panelScope(input.sessionID)) }
      } catch (error) {
        return panelError(error)
      }
    },
    panelSnapshot: async (input) => {
      try {
        return { ok: true as const, ...(await runtime.panelSnapshot(input.sessionID, input.teamID)) }
      } catch (error) {
        return panelError(error)
      }
    },
    panelEvents: async (input) => {
      try {
        return {
          ok: true as const,
          ...(await runtime.panelEvents(input.sessionID, input.teamID, {
            afterSeq: input.afterSeq,
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
          })),
        }
      } catch (error) {
        return panelError(error)
      }
    },
    panelAddTask: async ({ teamID, sessionID, title }) => {
      try {
        await runtime.checkTaskPublisher(teamID, sessionID)
        // Match team_create({ teamID, tasks }) without holding the team lock across a host prompt.
        const denied = () => panelError(new TeamError("panel_forbidden", "未获得新增任务所需的团队管理权限。"))
        if (typeof ctx.permission?.assert !== "function") return denied()
        try {
          const info = await host.sessionInfo?.(sessionID)
          await ctx.permission.assert({
            sessionID, agent: info?.agent, action: "harmes_team_manage", resources: ["create"], save: ["*"],
            metadata: { input: { teamID, tasks: [{ title }] } },
          })
        } catch {
          return denied()
        }
        const { tasks } = await runtime.managerAddTasks(teamID, sessionID, [{ title }])
        return { ok: true as const, teamID, taskID: tasks[0].id }
      } catch (error) {
        return panelError(error)
      }
    },
  }

  let registration: Awaited<ReturnType<NonNullable<HarmesPluginContext["rpc"]>["register"]>> | undefined
  if (ctx.rpc) {
    const definition = buildRpcDefinition()
    if (definition.id !== RPC_ID) throw new Error("unreachable: rpc id mismatch")
    registration = await ctx.rpc.register(definition, rpcHandlers)
    sinks.push((event) => {
      const pending = registration?.events?.emit("event", panelEvent(event))
      if (pending && typeof (pending as Promise<void>).catch === "function") {
        ;(pending as Promise<void>).catch(() => undefined)
      }
    })
  }

  const specs = buildToolSpecs(runtime, {
    defaultMembers: effective.defaultTeamMembers ?? 3,
    ...(effective.defaultTokenBudget !== undefined ? { defaultTokenBudget: effective.defaultTokenBudget } : {}),
    ...(effective.defaultMaxMessages !== undefined ? { defaultMaxMessages: effective.defaultMaxMessages } : {}),
    maxTokenBudget: effective.maxTokenBudgetPerTeam ?? 1_000_000,
    maxMaxMessages: effective.maxMaxMessagesPerTeam ?? 1000,
    maxActiveTeams: effective.maxActiveTeamsPerSession ?? 1,
  })
  runtime.configureContextAudit({
    toolCount: specs.length,
    descriptionChars: specs.reduce((sum, spec) => sum + spec.description.length, 0),
  })
  // OpenCode 2.7 context hook runs before each model request with the mutable per-request tool
  // table. Members never need manager-only tools, so hide them there (runtime permission checks
  // still reject member calls); manager and non-team sessions keep the full table.
  const managerToolNames = specs
    .filter((spec) => spec.permission === "harmes_team_manage")
    .map((spec) => spec.name)
  if (ctx.session && typeof ctx.session.hook === "function") {
    try {
      contextHookRegistration = await ctx.session.hook("context", async (event: any) => {
        let tools: Record<string, unknown> | undefined
        const removed: Array<[string, unknown]> = []
        try {
          const sessionID = event?.sessionID
          tools = event?.tools
          if (typeof sessionID !== "string" || !tools || typeof tools !== "object") return
          const role = await runtime.sessionRole(sessionID)
          if (role !== "member") return
          for (const name of managerToolNames) {
            for (const key of [`team_${name}`, name]) {
              if (Object.prototype.hasOwnProperty.call(tools, key)) {
                removed.push([key, tools[key]])
                delete tools[key]
              }
            }
          }
        } catch {
          // Never break a model request: restore any partially removed entries.
          for (const [key, value] of removed) {
            try {
              if (tools) tools[key] = value
            } catch {
              // ignore read-only/frozen tool tables
            }
          }
        }
      })
    } catch {
      contextHookRegistration = undefined
    }
  }
  const toolNames: string[] = []
  await ctx.tool.transform((editor) => {
    for (const spec of specs) {
      const effectiveName = `team_${spec.name}`
      toolNames.push(effectiveName)
      editor.add({
        name: spec.name,
        description: spec.description,
        input: spec.input,
        output: spec.output,
        options: {
          namespace: "team",
          codemode: false,
          ...(spec.permission ? { permission: spec.permission } : {}),
        },
        execute: async (input: unknown, context: any) => {
          const checked = spec.input["~standard"].validate(input)
          if ("issues" in checked) return toolFailure("invalid_input", issuesToText(checked.issues))
          const value = checked.value as any
          if (spec.permission && ctx.permission) {
            try {
              await ctx.permission.assert({
                sessionID: context.sessionID,
                agent: context.agent,
                action: spec.permission,
                resources: [spec.name],
                save: ["*"],
                metadata: { input: value },
              })
            } catch (error) {
              return toolFailure("permission_denied", error instanceof Error ? error.message : String(error))
            }
          }
          const hintTeamID = (() => {
            const v = value && typeof value === "object" ? (value as Record<string, unknown>) : undefined
            if (typeof v?.teamID === "string") return v.teamID
            return undefined
          })()
          try {
            const result = await spec.run(value, context.sessionID, { agent: context.agent })
            let content = result.content
            // Budget pressure is piggybacked on an existing tool result (the member's next natural
            // model request) instead of a separately queued synthetic notice; observe renders the
            // same guidance itself.
            if (spec.name !== "observe") {
              const hint = await runtime.budgetHintForSession(context.sessionID)
              if (hint && !content.includes(hint)) content = content.length > 0 ? `${content}\n${hint}` : hint
            }
            const out = result.output as Record<string, unknown> | undefined
            const nested = out?.result && typeof out.result === "object" ? (out.result as Record<string, unknown>) : undefined
            const nestedState = out?.state && typeof out.state === "object" ? (out.state as Record<string, unknown>) : undefined
            const resultTeamID =
              (typeof out?.teamID === "string" ? out.teamID : undefined) ??
              (typeof nested?.teamID === "string" ? nested.teamID : undefined) ??
              (typeof nestedState?.id === "string" ? nestedState.id : undefined)
            await runtime.noteToolOutput(context.sessionID, content.length, hintTeamID ?? resultTeamID)
            return { output: { ok: true, ...result.output }, content }
          } catch (error) {
            const failure =
              error instanceof TeamError
                ? toolFailure(error.code, error.message)
                : toolFailure("internal", error instanceof Error ? error.message : String(error))
            let failureContent = failure.content
            if (spec.name !== "observe") {
              const hint = await runtime.budgetHintForSession(context.sessionID)
              if (hint && !failureContent.includes(hint)) failureContent = `${failureContent}\n${hint}`
            }
            // A failed create/continuation has no confirmed owning team. In particular,
            // don't attribute it to a previous (possibly already settled) team.
            if (spec.name !== "create") await runtime.noteToolOutput(context.sessionID, failureContent.length, hintTeamID)
            return { ...failure, content: failureContent }
          }
        },
      })
    }
  })

  // Recovery may wake a member whose brief was pending at shutdown. Register the tools,
  // permissions and session event listener before that member can start working.
  try {
    await runtime.restoreWatchdogs()
  } catch {
    // watchdog restoration must never prevent the plugin from loading
  }

  return {
    runtime,
    toolNames,
    async dispose() {
      monitorAbort.abort()
      for (const hookRegistration of [stepHookRegistration, contextHookRegistration]) {
        try {
          await hookRegistration?.dispose?.()
        } catch {
          // hook registration may already be disposed by host unload
        }
      }
      runtime.dispose()
      sinks.length = 0
      await registration?.dispose?.()
    },
  }
}
