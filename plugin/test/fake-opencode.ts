/**
 * Fake OpenCode host for local end-to-end verification.
 *
 * Mirrors only the plugin-surface semantics verified in docs/M2-access-points.md:
 *  - storage: JSON KV keyed by string
 *  - rpc: register(definition, handlers) + registration.events.emit -> SSE `rpc.<id>.<event>`
 *  - tool.transform(editor => editor.add(...)): effective name = namespace dots -> underscores + "_" + name
 *  - session.create/get/synthetic/interrupt with `delivery: steer|queue` and `resume`
 *  - permission.assert
 *
 * No model is called anywhere: scripted "agents" in tests drive the tools by hand.
 */

import { installHarmes } from "../src/install.ts"
import type { HarmesInstallHandle, HarmesInstallOptions, HarmesPluginContext } from "../src/install.ts"

export interface FakeInboxItem {
  id: string
  kind: "synthetic" | "user"
  text: string
  description?: string
  metadata?: Record<string, unknown>
  delivery: "steer" | "queue"
  at: number
}

export interface FakeSession {
  id: string
  title?: string
  agent?: string
  model?: unknown
  metadata?: Record<string, unknown>
  /** Mirrors the v2.7.0 `TokenUsage.Info` shape: { input, output, reasoning, cache: { read, write } }. */
  tokens: { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
  /** Optional numeric `Session.Info.cost` reported by the host. */
  cost?: number
  status: "idle" | "running" | "interrupted"
  inbox: FakeInboxItem[]
  interrupts: number
  wakes: number
  createdAt: number
}

export interface FakeSseEvent {
  type: string
  data: any
}

export interface FakeHostEvent {
  type: string
  data: Record<string, unknown>
}

interface FakeEventListener {
  types?: readonly string[]
  push(event: FakeHostEvent): void
}

export class FakeOpenCode {
  storageData = new Map<string, unknown>()
  sse: FakeSseEvent[] = []
  tools = new Map<string, any>()
  rpcDefinitions = new Map<string, any>()
  rpcHandlers = new Map<string, Record<string, (input: any) => any>>()
  sessions = new Map<string, FakeSession>()
  permissionCalls: Array<Record<string, unknown>> = []
  denyActions = new Set<string>()
  /** Session id -> number of upcoming synthetic deliveries that should fail (transient error). */
  failDeliveries = new Map<string, number>()
  /** Options passed to the plugin as `ctx.options` (config record). */
  options: Record<string, unknown> = {}
  /** Raw inputs received by `ctx.session.create` (to assert what the adapter sends to the host). */
  createInputs: Array<Record<string, unknown>> = []
  /** Registered session hooks (e.g. experimental.step) for testing pre-model-request stops. */
  sessionHooks = new Map<string, Array<(event: any) => Promise<void> | void>>()
  location = { id: "loc_fake", directory: "/tmp/harmes-fake", project: { id: "proj_fake" } }
  private seq = 0
  private eventListeners: FakeEventListener[] = []

  readonly ctx: HarmesPluginContext

  constructor() {
    const self = this
    this.ctx = {
      location: this.location,
      get options() {
        return self.options
      },
      event: {
        subscribe(options?: { types?: readonly string[]; signal?: AbortSignal }) {
          const types = options?.types
          const signal = options?.signal
          const queue: FakeHostEvent[] = []
          let waker: (() => void) | undefined
          let closed = false
          const wake = () => {
            const resolve = waker
            waker = undefined
            resolve?.()
          }
          self.eventListeners.push({
            types,
            push(event) {
              if (types && !types.includes(event.type)) return
              queue.push(event)
              wake()
            },
          })
          signal?.addEventListener("abort", () => {
            closed = true
            wake()
          }, { once: true })
          return {
            [Symbol.asyncIterator]() {
              return {
                async next(): Promise<IteratorResult<FakeHostEvent>> {
                  while (true) {
                    if (signal?.aborted) return { value: undefined, done: true }
                    if (queue.length > 0) return { value: queue.shift()!, done: false }
                    if (closed) return { value: undefined, done: true }
                    await new Promise<void>((resolve) => {
                      waker = resolve
                    })
                  }
                },
              }
            },
          }
        },
      },
      storage: {
        async get(key) {
          return self.storageData.has(key) ? structuredClone(self.storageData.get(key)) : undefined
        },
        async set(key, value) {
          self.storageData.set(key, structuredClone(value))
        },
        async remove(key) {
          self.storageData.delete(key)
        },
      },
      rpc: {
        async register(definition: any, handlers) {
          self.rpcDefinitions.set(definition.id, definition)
          self.rpcHandlers.set(definition.id, handlers)
          return {
            events: {
              async emit(name: string, data: unknown) {
                self.sse.push({ type: `rpc.${definition.id}.${name}`, data: structuredClone(data) })
              },
            },
            async dispose() {
              self.rpcHandlers.delete(definition.id)
            },
          }
        },
      },
      tool: {
        async transform(callback: (editor: any) => void | Promise<void>) {
          const editor = {
            list: () => [...self.tools.values()],
            get: (id: string) => self.tools.get(id),
            namespace: () => undefined,
            add(tool: any) {
              const namespace = tool.options?.namespace as string | undefined
              const effectiveName = `${namespace ? `${namespace.replaceAll(".", "_")}_` : ""}${tool.name}`
              self.tools.set(effectiveName, { ...tool, effectiveName })
            },
            update: () => undefined,
            remove: (id: string) => {
              self.tools.delete(id)
            },
          }
          await callback(editor)
        },
      },
      session: {
        async hook(name: string, callback: (event: any) => Promise<void> | void) {
          const list = self.sessionHooks.get(name) ?? []
          list.push(callback)
          self.sessionHooks.set(name, list)
          return {
            async dispose() {
              const current = self.sessionHooks.get(name) ?? []
              self.sessionHooks.set(name, current.filter((item) => item !== callback))
            },
          }
        },
        async create(input: Record<string, unknown>) {
          self.createInputs.push(structuredClone(input))
          const id = self.nextID("ses")
          const session: FakeSession = {
            id,
            title: input.title as string | undefined,
            agent: input.agent as string | undefined,
            model: input.model,
            metadata: input.metadata as Record<string, unknown> | undefined,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            cost: 0,
            status: "idle",
            inbox: [],
            interrupts: 0,
            wakes: 0,
            createdAt: Date.now(),
          }
          self.sessions.set(id, session)
          return { id }
        },
        async get(input: { sessionID: string }) {
          // Promise API: ctx.session.get({ sessionID }), not a bare id string.
          return structuredClone(self.requireSession(input.sessionID))
        },
        async synthetic(input: Record<string, any>) {
          const session = self.requireSession(input.sessionID)
          const remaining = self.failDeliveries.get(input.sessionID) ?? 0
          if (remaining > 0) {
            self.failDeliveries.set(input.sessionID, remaining - 1)
            throw new Error("simulated delivery failure")
          }
          // Host inbox idempotency (verified in docs/M2-access-points.md §3.1): the same id on the
          // same session resolves to the original item instead of appending a duplicate.
          if (typeof input.id === "string" && input.id.length > 0) {
            const existing = session.inbox.find((entry) => entry.id === input.id)
            if (existing) return { id: existing.id, sessionID: session.id, deduplicated: true }
          }
          const item: FakeInboxItem = {
            id: input.id ?? self.nextID("inbox"),
            kind: "synthetic",
            text: input.text,
            description: input.description,
            metadata: input.metadata,
            delivery: input.delivery ?? "steer",
            at: Date.now(),
          }
          session.inbox.push(item)
          if (input.resume !== false) {
            session.status = "running"
            session.wakes += 1
          }
          return { id: item.id, sessionID: session.id }
        },
        async interrupt(input: { sessionID: string; resume?: boolean }) {
          // Promise API: ctx.session.interrupt({ sessionID, resume? }), not a bare id string.
          const session = self.requireSession(input.sessionID)
          session.interrupts += 1
          session.status = "interrupted"
          return { interrupted: true }
        },
      },
      permission: {
        async assert(input: Record<string, unknown>) {
          self.permissionCalls.push(structuredClone(input))
          if (self.denyActions.has(String(input.action))) {
            throw new Error(`permission denied: ${String(input.action)}`)
          }
        },
      },
    } as HarmesPluginContext
  }

  private nextID(prefix: string): string {
    this.seq += 1
    return `${prefix}_${this.seq}`
  }

  requireSession(sessionID: string): FakeSession {
    const session = this.sessions.get(sessionID)
    if (!session) throw new Error(`session not found: ${sessionID}`)
    return session
  }

  /** Runs queued/deferred runtime work (e.g. coalesced notices) to completion. */
  async flushNotices(handle: HarmesInstallHandle): Promise<void> {
    await handle.runtime.flushNotices()
  }

  /** Creates an ordinary (non-member) session, e.g. the manager session that calls team_create. */
  createUserSession(input: { id?: string; agent?: string; model?: unknown; title?: string } = {}): FakeSession {
    const id = input.id ?? this.nextID("ses_user")
    const session: FakeSession = {
      id,
      title: input.title ?? "user session",
      agent: input.agent,
      model: input.model,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0,
      status: "idle",
      inbox: [],
      interrupts: 0,
      wakes: 0,
      createdAt: Date.now(),
    }
    this.sessions.set(id, session)
    return session
  }

  async install(options: HarmesInstallOptions = {}): Promise<HarmesInstallHandle> {
    // The fake host is a synchronous test double: timing-based notice coalescing is off unless a
    // test opts in explicitly (real hosts get the install defaults: 30ms / 500ms / 20 per minute).
    return installHarmes(this.ctx, {
      noticeCoalesceMs: 0,
      noticeMinIntervalMs: 0,
      maxNoticeDeliveriesPerMinute: 0,
      resultDeliverySettleMs: 0,
      finalizationQuietMs: 25,
      finalizationTimeoutMs: 400,
      ...options,
    })
  }

  async callRpc(method: string, input: unknown = {}): Promise<any> {
    const handlers = this.rpcHandlers.get("harmes.team")
    const definition = this.rpcDefinitions.get("harmes.team")
    if (!handlers || !definition) throw new Error("harmes.team rpc is not registered")
    const methodDefinition = definition.methods[method]
    if (!methodDefinition) throw new Error(`unknown rpc method: ${method}`)
    const checked = methodDefinition.input["~standard"].validate(input)
    if ("issues" in checked) {
      throw new Error(`invalid rpc input: ${checked.issues.map((issue: any) => issue.message).join("; ")}`)
    }
    return handlers[method](checked.value)
  }

  async callTool(name: string, sessionID: string, input: unknown = {}): Promise<{ output: any; content?: string }> {
    const tool = this.tools.get(name)
    if (!tool) throw new Error(`unknown tool: ${name}`)
    const checked = tool.input["~standard"].validate(input)
    if ("issues" in checked) {
      throw new Error(`invalid tool input: ${checked.issues.map((issue: any) => issue.message).join("; ")}`)
    }
    return tool.execute(checked.value, {
      sessionID,
      agent: "build",
      messageID: this.nextID("msg"),
      id: this.nextID("call"),
      signal: new AbortController().signal,
      progress: async () => undefined,
      tool: {
        call: async () => {
          throw new Error("tool.call is not implemented in the fake host")
        },
      },
    })
  }

  /** Invokes registered host hooks (e.g. experimental.step) the way the real runner does. */
  async fireSessionHook(name: string, event: Record<string, unknown>): Promise<Record<string, unknown>> {
    const current = structuredClone(event)
    for (const callback of this.sessionHooks.get(name) ?? []) await callback(current)
    return current
  }

  inbox(sessionID: string): FakeInboxItem[] {
    return this.requireSession(sessionID).inbox
  }

  lastInbox(sessionID: string): FakeInboxItem | undefined {
    const inbox = this.inbox(sessionID)
    return inbox[inbox.length - 1]
  }

  /** Push a host event (session.execution.* / session.deleted) to current subscribers. */
  pushEvent(type: string, data: Record<string, unknown> = {}): void {
    for (const listener of this.eventListeners) listener.push({ type, data })
  }

  events(): any[] {
    return this.sse.filter((event) => event.type === "rpc.harmes.team.event").map((event) => event.data)
  }

  copyStorageInto(other: FakeOpenCode): void {
    other.storageData = structuredClone(this.storageData)
  }

  copySessionsInto(other: FakeOpenCode): void {
    for (const [id, session] of this.sessions) other.sessions.set(id, structuredClone(session))
  }
}
