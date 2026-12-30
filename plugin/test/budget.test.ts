/**
 * Team token-usage ledger tests (ADR-0006).
 *
 * OpenCode's `Session.Info.tokens` is a session-lifetime cumulative total; these tests pin the
 * delta accounting on top of it: repeated reads, multi-member growth, rollbacks, partial
 * failures, restart recovery, concurrent observations, the budget boundary, legacy state
 * compatibility and the host `session.usage.updated` event. No model is called anywhere.
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { FakeOpenCode } from "./fake-opencode.ts"

async function waitFor(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 1000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${label}`)
}

interface BootOptions {
  tokenBudget?: number
  maxMessages?: number
}

async function boot(options: BootOptions = {}) {
  const host = new FakeOpenCode()
  const handle = await host.install()
  const created = await host.callRpc("create", {
    objective: "budget ledger test",
    acceptance: ["a"],
    constraints: [],
    members: [
      { id: "A", name: "Ada" },
      { id: "B", name: "Bo" },
      { id: "C", name: "Cy" },
    ],
    tokenBudget: options.tokenBudget ?? 10000,
    maxMessages: options.maxMessages ?? 60,
  })
  const teamID = created.teamID as string
  const sid = (memberID: string): string => {
    const member = created.members.find((m: any) => m.id === memberID)
    assert.ok(member, `member ${memberID} must exist`)
    return member.sessionID
  }
  /** Sets a member session's cumulative total (all in `input`, the other fields stay 0). */
  const setTotal = (memberID: string, total: number): void => {
    host.requireSession(sid(memberID)).tokens = { input: total, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  }
  const observe = async (memberID = "A") => (await host.callTool("team_observe", sid(memberID))).output.view
  const state = async () => host.callRpc("get", { teamID })
  const sampled = async () =>
    (await state()).events.filter((event: any) => event.type === "usage.sampled").map((event: any) => event.data)
  return { host, handle, created, teamID, sid, setTotal, observe, state, sampled }
}

test("usage ledger: repeated reads of one cumulative session total count each delta exactly once", async () => {
  const { host, teamID, sid, setTotal, observe, state, sampled } = await boot()

  setTotal("A", 100)
  let view = await observe("A")
  assert.equal(view.budget.tokensObserved, 100)
  assert.equal(view.budget.messageUnits, 0, "observed tokens are not the message-size estimate")

  // reading the same cumulative total again (from another member) must not add anything
  view = await observe("B")
  assert.equal(view.budget.tokensObserved, 100)
  view = await observe("C")
  assert.equal(view.budget.tokensObserved, 100)

  // the session total grows 100 -> 150: the team total becomes 150, not 100 + 150 = 250 / 350
  setTotal("A", 150)
  view = await observe("A")
  assert.equal(view.budget.tokensObserved, 150)

  const current = await state()
  const memberA = current.members.find((m: any) => m.id === "A")
  assert.equal(memberA.usage.baseline, 0, "fresh session baseline is captured at team creation")
  assert.equal(memberA.usage.lastObserved, 150)
  assert.equal(memberA.usage.tokensObserved, 150)

  const events = await sampled()
  assert.deepEqual(
    events.map((event: any) => event.totalDelta),
    [100, 50],
    "one sample event per real growth, none for unchanged reads",
  )
  assert.deepEqual(
    events.map((event: any) => event.teamTokensObserved),
    [100, 150],
  )
  assert.equal(host.requireSession(sid("A")).tokens.input, 150)
  assert.equal(teamID, current.id)
})

test("usage ledger: multi-member growth accumulates independently and unchanged reads add nothing", async () => {
  const { setTotal, observe, state, sampled } = await boot()

  setTotal("A", 100)
  assert.equal((await observe()).budget.tokensObserved, 100)

  setTotal("B", 70)
  assert.equal((await observe()).budget.tokensObserved, 170)

  setTotal("A", 125) // +25
  assert.equal((await observe()).budget.tokensObserved, 195)

  // repeated reads with no new usage
  assert.equal((await observe("B")).budget.tokensObserved, 195)
  assert.equal((await observe("C")).budget.tokensObserved, 195)

  const current = await state()
  const byId = Object.fromEntries(current.members.map((m: any) => [m.id, m.usage]))
  assert.equal(byId.A.tokensObserved, 125)
  assert.equal(byId.B.tokensObserved, 70)
  assert.equal(byId.C.tokensObserved, 0)
  assert.equal(byId.C.baseline, 0)
  assert.equal(byId.C.lastObserved, 0)
  assert.equal(current.budget.tokensObserved, 195)
  assert.deepEqual(
    (await sampled()).map((event: any) => event.totalDelta),
    [100, 70, 25],
  )
})

test("usage ledger: a rollback never goes negative, never claws back, and growth resumes only past the high-water mark", async () => {
  const { setTotal, observe, state } = await boot()

  setTotal("A", 100)
  assert.equal((await observe()).budget.tokensObserved, 100)

  // session usage goes backwards (reset / stale reading): no negative delta, no clawback
  setTotal("A", 30)
  let view = await observe()
  assert.equal(view.budget.tokensObserved, 100)
  assert.equal(view.members.find((m: any) => m.id === "A").usage.lastObserved, 100)

  let current = await state()
  const rollbacks = () => current.events.filter((event: any) => event.type === "usage.rollback")
  assert.equal(rollbacks().length, 1, "the rollback is recorded once, not on every read")
  assert.equal(rollbacks()[0].data.observed, 30)
  assert.equal(rollbacks()[0].data.lastObserved, 100)

  // growth below the previous high-water mark is not counted again
  setTotal("A", 80)
  view = await observe()
  assert.equal(view.budget.tokensObserved, 100)
  current = await state()
  assert.equal(rollbacks().length, 1, "still the same rollback episode")
  assert.equal(current.members.find((m: any) => m.id === "A").usage.lastObserved, 100)

  // once usage passes the high-water mark, only the new excess counts
  setTotal("A", 130)
  view = await observe()
  assert.equal(view.budget.tokensObserved, 130)
  current = await state()
  const usageA = current.members.find((m: any) => m.id === "A").usage
  assert.equal(usageA.lastObserved, 130)
  assert.equal(usageA.tokensObserved, 130)
  assert.equal(usageA.rollbackAt, undefined, "rollback episode closed after passing the mark")

  // a second rollback is a new episode and is recorded again
  setTotal("A", 90)
  view = await observe()
  assert.equal(view.budget.tokensObserved, 130)
  current = await state()
  assert.equal(rollbacks().length, 2)
})

test("usage ledger: a failed member read keeps the other ledgers and resumes syncing when the session is readable again", async () => {
  const { host, sid, setTotal, observe, state } = await boot()

  setTotal("A", 100)
  const sessionB = host.requireSession(sid("B"))
  host.sessions.delete(sid("B")) // session temporarily unreadable / missing

  const view = await observe()
  assert.equal(view.budget.tokensObserved, 100, "A's delta is still counted")
  let current = await state()
  const a = current.members.find((m: any) => m.id === "A")
  const b = current.members.find((m: any) => m.id === "B")
  assert.equal(a.usage.tokensObserved, 100, "A's ledger is not cleared by B's failure")
  assert.equal(b.usage.tokensObserved, 0)
  assert.match(b.usage.lastError, /session not found/, "the failure is recorded as an error, not as zero usage")
  const failed = current.events.filter((event: any) => event.type === "usage.sample_failed")
  assert.equal(failed.length, 1, "failure event is emitted once per transition, not on every read")

  // another read while still broken: no new failure event
  await observe()
  current = await state()
  assert.equal(current.events.filter((event: any) => event.type === "usage.sample_failed").length, 1)
  assert.equal(current.budget.tokensObserved, 100)

  // B becomes readable again with 40 tokens accumulated in the meantime
  host.sessions.set(sid("B"), sessionB)
  host.requireSession(sid("B")).tokens = { input: 40, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  const recovered = await observe()
  assert.equal(recovered.budget.tokensObserved, 140, "B's baseline was 0 at creation, so its growth counts")
  current = await state()
  const bAfter = current.members.find((m: any) => m.id === "B")
  assert.equal(bAfter.usage.lastError, undefined, "error cleared after a successful read")
  assert.equal(bAfter.usage.tokensObserved, 40)
  assert.equal(current.events.filter((event: any) => event.type === "usage.sample_recovered").length, 1)
})

test("usage ledger: a baseline that could not be read at creation is taken on the first readable sample (conservative)", async () => {
  const host = new FakeOpenCode()
  const originalGet = host.ctx.session.get.bind(host.ctx.session)
  let broken = true
  host.ctx.session.get = async (input: { sessionID: string }) => {
    if (broken) throw new Error("host usage endpoint unavailable")
    return originalGet(input)
  }
  const handle = await host.install()
  const created = await handle.runtime.createTeam({
    goal: { objective: "deferred baseline", acceptance: ["a"], constraints: [] },
    members: [{ id: "A", name: "Ada", sessionID: "ses_legacy_a" }],
    tokenBudget: 1000,
    maxMessages: 10,
  })
  // make the session readable with pre-existing history
  broken = false
  host.sessions.set("ses_legacy_a", {
    id: "ses_legacy_a",
    tokens: { input: 500, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    status: "idle",
    inbox: [],
    interrupts: 0,
    wakes: 0,
    createdAt: Date.now(),
  })

  // first readable sample becomes the baseline: unknown history is never charged to the team
  let view = await handle.runtime.observe(created.id, "A")
  assert.equal(view.budget.tokensObserved, 0)
  assert.equal(view.members[0].usage.baseline, 500)
  assert.equal(view.status, "running")

  let current = await handle.runtime.get(created.id)
  const established = current.events.filter((event: any) => event.type === "usage.baseline_established")
  assert.equal(established.length, 1)
  assert.equal(established[0].data.deferred, true)

  // only growth above the baseline is counted
  host.requireSession("ses_legacy_a").tokens = { input: 560, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  view = await handle.runtime.observe(created.id, "A")
  assert.equal(view.budget.tokensObserved, 60)
})

test("usage ledger: pre-existing session history is excluded by the creation-time baseline", async () => {
  const host = new FakeOpenCode()
  const handle = await host.install()
  const pre = await host.ctx.session.create({ title: "existing session" })
  host.requireSession(pre.id).tokens = { input: 5000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }

  const state = await handle.runtime.createTeam({
    goal: { objective: "pre-existing session", acceptance: ["a"], constraints: [] },
    members: [{ id: "A", name: "Ada", sessionID: pre.id }],
    tokenBudget: 1000,
    maxMessages: 10,
  })
  assert.equal(state.members[0].usage?.baseline, 5000)

  let view = await handle.runtime.observe(state.id, "A")
  assert.equal(view.budget.tokensObserved, 0, "history before the team existed is not team usage")
  assert.equal(view.status, "running", "and it does not trip the budget")

  host.requireSession(pre.id).tokens = { input: 5200, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  view = await handle.runtime.observe(state.id, "A")
  assert.equal(view.budget.tokensObserved, 200)
})

test("usage ledger: restart recovery keeps the ledger and does not recount usage already observed", async () => {
  const first = await boot()
  first.setTotal("A", 100)
  first.setTotal("B", 50)
  assert.equal((await first.observe()).budget.tokensObserved, 150)

  // rebuild the runtime on the same KV + same sessions (simulates a host restart)
  const second = new FakeOpenCode()
  first.host.copyStorageInto(second)
  first.host.copySessionsInto(second)
  await second.install()

  const observeOnSecond = async (memberID: string) =>
    (await second.callTool("team_observe", first.sid(memberID))).output.view

  // same cumulative totals -> nothing is counted twice and no new usage sample is produced
  const samplesBefore = (await second.callRpc("get", { teamID: first.teamID })).events.filter(
    (event: any) => event.type === "usage.sampled",
  ).length
  let view = await observeOnSecond("A")
  assert.equal(view.budget.tokensObserved, 150)
  const eventsAfterRestart = (await second.callRpc("get", { teamID: first.teamID })).events
  assert.equal(
    eventsAfterRestart.filter((event: any) => event.type === "usage.sampled").length,
    samplesBefore,
    "an unchanged read after restart produces no new usage sample",
  )

  // new growth is counted from the persisted high-water mark
  second.requireSession(first.sid("A")).tokens = { input: 180, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  view = await observeOnSecond("B")
  assert.equal(view.budget.tokensObserved, 230)
  const state = await second.callRpc("get", { teamID: first.teamID })
  assert.equal(state.members.find((m: any) => m.id === "A").usage.tokensObserved, 180)
})

test("usage ledger: concurrent observations count each delta once, keep event seq unique and trip the breaker once", async () => {
  const { host, teamID, sid, setTotal, observe, state } = await boot({ tokenBudget: 1000 })
  // Inclusive boundary: exactly 1000 blocks new spending but does not trip the breaker; >1000 does.

  setTotal("A", 300)
  setTotal("B", 300)
  setTotal("C", 300)
  const concurrent = await Promise.all([
    observe("A"),
    observe("B"),
    observe("C"),
    host.callRpc("observe", { teamID, memberID: "A" }),
    host.callTool("team_create_task", sid("A"), { title: "work under budget" }),
  ])
  for (const result of concurrent.slice(0, 4)) {
    assert.equal((result as any).budget.tokensObserved, 900)
  }
  let current = await state()
  assert.equal(current.budget.tokensObserved, 900, "each member delta counted once under concurrency")
  assert.equal(current.status, "running", "900 < 1000 stays running")
  assert.equal(current.tasks.length, 1)

  // push exactly to the budget boundary and observe concurrently
  setTotal("A", 400) // 900 + 100 = 1000 == tokenBudget
  const atBoundary = await Promise.all([
    observe("A"),
    observe("B"),
    observe("C"),
    host.callRpc("observe", { teamID, memberID: "B" }),
    host.callTool("team_create_task", sid("B"), { title: "must be rejected" }),
  ])
  for (const result of atBoundary.slice(0, 4)) {
    assert.equal((result as any).status, "running")
    assert.equal((result as any).budget.tokensObserved, 1000)
  }
  const rejected = atBoundary[4] as any
  assert.equal(rejected.output.ok, false)
  assert.equal(rejected.output.error.code, "budget_wrap_up")

  current = await state()
  assert.equal(current.status, "running", "exactly at the limit must not trip the breaker")
  assert.equal(current.reward, undefined)
  assert.equal(current.budget.tokensObserved, 1000)
  assert.equal(current.events.filter((event: any) => event.type === "budget.exhausted").length, 0)

  // Exceeding the boundary trips the breaker exactly once.
  setTotal("A", 401)
  const over = await observe("A")
  assert.equal(over.status, "budget_exhausted")
  current = await state()
  assert.equal(current.status, "budget_exhausted")
  assert.equal(current.reward, 0)
  assert.equal(current.budget.tokensObserved, 1001)
  const exhausted = current.events.filter((event: any) => event.type === "budget.exhausted")
  assert.equal(exhausted.length, 1, "exactly one terminal transition")
  assert.equal(exhausted[0].data.trigger, "observed_tokens")
  assert.equal(exhausted[0].data.observed, 1001)
  assert.equal(exhausted[0].data.budget, 1000)
  assert.deepEqual(
    exhausted[0].data.members.map((m: any) => m.id),
    ["A", "B", "C"],
  )
  assert.equal(exhausted[0].data.members.find((m: any) => m.id === "A").lastObserved, 401)

  const seqs = current.events.map((event: any) => event.seq)
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), "event sequence stays monotonic")
  assert.equal(new Set(seqs).size, seqs.length, "event sequence stays unique")

  for (const member of current.members) {
    assert.equal(host.requireSession(member.sessionID).interrupts, 1, "each member interrupted once")
  }

  // repeated reads after the breaker tripped: no extra interrupts, frozen ledger unchanged
  const eventsBefore = current.events.length
  const view = await observe("A")
  assert.equal(view.status, "budget_exhausted")
  assert.equal(view.budget.tokensObserved, 1001)
  current = await state()
  assert.equal(current.events.length, eventsBefore, "no event spam after exhaustion")
  for (const member of current.members) {
    assert.equal(host.requireSession(member.sessionID).interrupts, 1)
  }
})

test("usage ledger: crossing the budget through a mutation blocks the mutation and still snapshots the ledger", async () => {
  const { host, sid, setTotal, state } = await boot({ tokenBudget: 500 })
  setTotal("A", 600)

  // no observe: the mutation's own guard syncs usage first and trips the breaker
  const sent = await host.callTool("team_message", sid("A"), { to: "B", text: "should not be delivered" })
  assert.equal(sent.output.ok, false)
  assert.equal(sent.output.error.code, "budget_exhausted")
  const current = await state()
  assert.equal(current.status, "budget_exhausted")
  assert.equal(current.messages.length, 0, "the rejected message is not stored")
  assert.equal(current.budget.messagesSpent, 0)
  const exhausted = current.events.find((event: any) => event.type === "budget.exhausted")
  assert.equal(exhausted.data.observed, 600)
  assert.equal(exhausted.data.members[0].tokensObserved, 600)
})

test("usage ledger: the message-size estimate is audit-only and never compared against tokenBudget", async () => {
  const { host, sid, setTotal, observe, state } = await boot({ tokenBudget: 100, maxMessages: 60 })

  // estimate = 4000 / 4 = 1000 units > tokenBudget 100, but real observed usage is still 0
  const sent = await host.callTool("team_message", sid("A"), { to: "B", text: "x".repeat(4000) })
  assert.equal(sent.output.ok, true, "a large message estimate alone must not exhaust the token budget")
  let current = await state()
  assert.equal(current.status, "running")
  assert.equal(current.budget.messagesSpent, 1)
  assert.equal(current.budget.messageUnits, 1000)
  assert.equal(current.budget.tokensObserved, 0)

  // the real token budget still trips once observed usage exceeds (not merely reaches) the limit
  setTotal("A", 100)
  let view = await observe()
  assert.equal(view.status, "running", "exactly at the budget is still running/wrap-up")
  setTotal("A", 101)
  view = await observe()
  assert.equal(view.status, "budget_exhausted")
  current = await state()
  assert.equal(current.events.filter((event: any) => event.type === "budget.exhausted").length, 1)
  assert.equal(current.reason, "observed token usage exceeded the team budget")
})

test("legacy state: a state without ledger fields loads, migrates the estimate field and adopts baselines without losing old evidence", async () => {
  const host = new FakeOpenCode()
  await host.install()
  const sessionA = await host.ctx.session.create({ title: "legacy A" })
  const sessionB = await host.ctx.session.create({ title: "legacy B" })
  host.requireSession(sessionA.id).tokens = { input: 700, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  host.requireSession(sessionB.id).tokens = { input: 300, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  const now = Date.now()
  const legacy = {
    schemaVersion: 1,
    id: "team_legacy",
    goal: { objective: "legacy run", acceptance: ["a"], constraints: [], version: 1 },
    status: "running",
    members: [
      { id: "A", name: "Ada", sessionID: sessionA.id, role: "teammate", status: "available", joinedAt: now },
      { id: "B", name: "Bo", sessionID: sessionB.id, role: "teammate", status: "available", joinedAt: now },
    ],
    tasks: [],
    messages: [],
    events: [{ teamID: "team_legacy", seq: 1, at: now, type: "team.created", data: {} }],
    // legacy shape: no member.usage, no budget.usage, no messageUnits, only tokensSpent
    budget: { tokenBudget: 10000, tokensSpent: 65, tokensObserved: 500, maxMessages: 60, messagesSpent: 2 },
    taskSeq: 0,
    messageSeq: 0,
    eventSeq: 1,
    createdAt: now,
    updatedAt: now,
  }
  host.storageData.set("team/team_legacy", legacy)
  host.storageData.set("teams/index", ["team_legacy"])

  // plain read works and normalises the renamed field without writing
  const got = await host.callRpc("get", { teamID: "team_legacy" })
  assert.equal(got.budget.tokensObserved, 500)
  assert.equal(got.budget.messageUnits, 65)
  assert.equal(got.members[0].usage, undefined)

  // observe adopts the ledger: old total kept, baselines = current session totals (no double count)
  const view = await host.callRpc("observe", { teamID: "team_legacy", memberID: "A" })
  assert.equal(view.budget.tokensObserved, 500, "legacy total is preserved, not recomputed")
  assert.equal(view.budget.messageUnits, 65)
  assert.equal(view.budget.usage.version, 1)
  assert.equal(view.budget.usage.legacyObserved, 500)
  assert.equal(view.members[0].usage.baseline, 700)
  assert.equal(view.members[1].usage.baseline, 300)
  assert.equal(view.status, "running")

  let state = await host.callRpc("get", { teamID: "team_legacy" })
  const types = state.events.map((event: any) => event.type)
  assert.ok(types.includes("state.migrated"), "estimate field rename is recorded")
  assert.ok(types.includes("usage.ledger_adopted"), "ledger adoption is recorded")
  assert.equal(types.filter((type: string) => type === "usage.baseline_established").length, 2)
  assert.equal(state.budget.tokensSpent, undefined, "legacy estimate field migrated to messageUnits")
  const migrated = state.events.find((event: any) => event.type === "state.migrated")
  assert.equal(migrated.data.value, 65, "old estimate value is preserved in the migration event")

  // growth after adoption counts only the delta above the baseline
  host.requireSession(sessionA.id).tokens = { input: 760, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  const view2 = await host.callRpc("observe", { teamID: "team_legacy", memberID: "B" })
  assert.equal(view2.budget.tokensObserved, 560, "500 legacy + 60 new delta")
  state = await host.callRpc("get", { teamID: "team_legacy" })
  assert.equal(state.members.find((m: any) => m.id === "A").usage.tokensObserved, 60)

  // a legacy terminal state (budget_exhausted) still reads and stays terminal
  const legacyExhausted = {
    ...legacy,
    id: "team_legacy_done",
    status: "budget_exhausted",
    reward: 0,
    reason: "observed token usage reached the team budget",
    budget: { tokenBudget: 400, tokensSpent: 65, tokensObserved: 500, maxMessages: 60, messagesSpent: 2 },
    events: [{ teamID: "team_legacy_done", seq: 1, at: now, type: "budget.exhausted", data: {} }],
    eventSeq: 1,
  }
  host.storageData.set("team/team_legacy_done", legacyExhausted)
  host.storageData.set("teams/index", ["team_legacy", "team_legacy_done"])
  const terminalView = await host.callRpc("observe", { teamID: "team_legacy_done", memberID: "A" })
  assert.equal(terminalView.status, "budget_exhausted")
  assert.equal(terminalView.reward, 0)
  assert.equal(terminalView.budget.tokensObserved, 500)
  const terminalState = await host.callRpc("get", { teamID: "team_legacy_done" })
  assert.equal(
    terminalState.events.filter((event: any) => event.type === "budget.exhausted").length,
    1,
    "reading a legacy terminal state does not re-trip the breaker",
  )
})

test("host events: session.usage.updated syncs usage without an observe and trips the breaker once", async () => {
  const { host, sid, state } = await boot({ tokenBudget: 1000 })

  host.pushEvent("session.usage.updated", {
    sessionID: sid("A"),
    tokens: { input: 400, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  })
  await waitFor(async () => (await state()).budget.tokensObserved === 400, "usage synced from host event")

  // a second step pushes B over the budget: the breaker trips without any observe call
  host.pushEvent("session.usage.updated", {
    sessionID: sid("B"),
    tokens: { input: 700, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  })
  await waitFor(async () => (await state()).status === "budget_exhausted", "breaker tripped from host event")

  const current = await state()
  assert.equal(current.budget.tokensObserved, 1100)
  assert.equal(current.events.filter((event: any) => event.type === "budget.exhausted").length, 1)
  assert.ok(
    current.events.some((event: any) => event.type === "usage.sampled" && event.data.source === "host-event"),
    "host-event samples are recorded",
  )
  for (const member of current.members) {
    assert.equal(host.requireSession(member.sessionID).interrupts, 1)
  }

  // a late duplicate event for the same total changes nothing
  host.pushEvent("session.usage.updated", {
    sessionID: sid("B"),
    tokens: { input: 700, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  })
  await new Promise((resolve) => setTimeout(resolve, 30))
  const after = await state()
  assert.equal(after.budget.tokensObserved, 1100)
  assert.equal(after.events.length, current.events.length, "duplicate host event adds no events")
})

test("host events: duplicate and stale (out-of-order) session.usage.updated are idempotent and never fabricate a rollback", async () => {
  const { host, sid, state, sampled } = await boot({ tokenBudget: 10000 })
  const push = (memberID: string, total: number) =>
    host.pushEvent("session.usage.updated", {
      sessionID: sid(memberID),
      tokens: { input: total, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })

  push("A", 400)
  await waitFor(async () => (await state()).budget.tokensObserved === 400, "first event")
  push("B", 250)
  await waitFor(async () => (await state()).budget.tokensObserved === 650, "second member event")

  // duplicate A(400), stale A(300) and stale B(200) arrive after newer readings
  push("A", 400)
  push("A", 300)
  push("B", 200)
  await new Promise((resolve) => setTimeout(resolve, 60))

  let current = await state()
  assert.equal(current.budget.tokensObserved, 650, "duplicates and stale events add nothing")
  assert.equal(
    current.events.filter((event: any) => event.type === "usage.rollback").length,
    0,
    "a stale host event is not a session rollback",
  )
  assert.equal(current.members.find((m: any) => m.id === "A").usage.rollbackAt, undefined)
  assert.equal((await sampled()).length, 2, "duplicates and stale events add no sample events")

  // growth past the high-water mark counts only the excess over the newer reading
  push("A", 500)
  await waitFor(async () => (await state()).budget.tokensObserved === 750, "A growth after stale event")
  push("B", 320)
  await waitFor(async () => (await state()).budget.tokensObserved === 820, "B growth after stale event")

  current = await state()
  assert.deepEqual(
    (await sampled()).map((event: any) => [event.members[0].memberID, event.totalDelta]),
    [
      ["A", 400],
      ["B", 250],
      ["A", 100],
      ["B", 70],
    ],
  )
  const seqs = current.events.map((event: any) => event.seq)
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b))
  assert.equal(new Set(seqs).size, seqs.length)
})

test("host events: concurrent updates from several members keep per-member ledgers and the team sum consistent", async () => {
  const { host, sid, state, sampled } = await boot({ tokenBudget: 10000 })
  const push = (memberID: string, total: number) =>
    host.pushEvent("session.usage.updated", {
      sessionID: sid(memberID),
      tokens: { input: total, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })

  // A: 300 -> 350 (+50); B: 200 -> duplicate 200; C: 100 -> 150 (+50); last A(100) is stale
  push("A", 300)
  push("B", 200)
  push("C", 100)
  push("A", 350)
  push("B", 200)
  push("C", 150)
  push("A", 100)
  await waitFor(async () => (await state()).budget.tokensObserved === 700, "all concurrent events processed")
  await new Promise((resolve) => setTimeout(resolve, 30))

  const current = await state()
  const byId = Object.fromEntries(current.members.map((m: any) => [m.id, m.usage]))
  assert.equal(byId.A.tokensObserved, 350)
  assert.equal(byId.B.tokensObserved, 200)
  assert.equal(byId.C.tokensObserved, 150)
  assert.equal(
    byId.A.tokensObserved + byId.B.tokensObserved + byId.C.tokensObserved,
    current.budget.tokensObserved,
    "team total equals the sum of member deltas",
  )
  const samples = await sampled()
  assert.equal(
    samples.reduce((sum: number, event: any) => sum + event.totalDelta, 0),
    700,
    "no delta counted twice",
  )
  assert.ok(samples.every((event: any) => event.source === "host-event"))
  assert.equal(current.events.filter((event: any) => event.type === "usage.rollback").length, 0)
  const seqs = current.events.map((event: any) => event.seq)
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b))
  assert.equal(new Set(seqs).size, seqs.length)
})

test("budget breaker: exhaustion freezes the ledger, interrupts once and records member.offline", async () => {
  const { host, sid, setTotal, observe, state } = await boot({ tokenBudget: 1000 })
  const push = (memberID: string, total: number) =>
    host.pushEvent("session.usage.updated", {
      sessionID: sid(memberID),
      tokens: { input: total, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })

  push("A", 600)
  push("B", 500)
  await waitFor(async () => (await state()).status === "budget_exhausted", "breaker tripped")

  let current = await state()
  assert.equal(current.budget.tokensObserved, 1100)
  assert.equal(current.reward, 0)
  const exhausted = current.events.filter((event: any) => event.type === "budget.exhausted")
  assert.equal(exhausted.length, 1)
  assert.equal(exhausted[0].data.trigger, "observed_tokens")
  assert.deepEqual(
    exhausted[0].data.members.map((m: any) => [m.id, m.lastObserved, m.tokensObserved]),
    [
      ["A", 600, 600],
      ["B", 500, 500],
      ["C", 0, 0],
    ],
    "the breaker event carries the full per-member snapshot",
  )
  const offline = current.events.filter((event: any) => event.type === "member.offline")
  assert.equal(offline.length, 3, "every member gets an offline event on exhaustion")
  assert.ok(offline.every((event: any) => event.data.reason === "budget_exhausted"))
  assert.ok(current.members.every((m: any) => m.status === "offline"))
  for (const member of current.members) {
    assert.equal(host.requireSession(member.sessionID).interrupts, 1)
  }

  const eventsBefore = current.events.length
  // late host events with higher totals, plus host-side totals that keep growing
  push("A", 900)
  push("B", 800)
  push("C", 300)
  setTotal("A", 1200)
  setTotal("B", 900)
  await new Promise((resolve) => setTimeout(resolve, 60))

  const view = await observe("A")
  assert.equal(view.status, "budget_exhausted")
  assert.equal(view.reward, 0)
  assert.equal(view.budget.tokensObserved, 1100, "terminal ledger is frozen at the breaker snapshot")
  assert.ok(view.members.every((m: any) => m.status === "offline"))

  current = await state()
  assert.equal(current.budget.tokensObserved, 1100, "breaker snapshot stays frozen")
  assert.equal(current.status, "budget_exhausted")
  assert.equal(current.reward, 0)
  assert.equal(current.outcome.budget.observed, 1100, "settlement outcome stays at the frozen snapshot")
  assert.equal(current.events.filter((event: any) => event.type === "budget.exhausted").length, 1)
  assert.ok(current.events.length > eventsBefore, "late usage is recorded in the audit trail")
  assert.ok(
    current.events.slice(eventsBefore).every((event: any) => event.type === "usage.late_detected"),
    "terminal usage changes only emit late-usage audit events",
  )
  assert.equal(current.usageIntegrity.settlementSnapshot.tokens, 1100)
  assert.ok(current.usageIntegrity.lifetimeUsage.tokens > 1100)
  assert.equal(current.usageIntegrity.integrity.lateUsageDetected, true)
  assert.equal(current.usageIntegrity.integrity.budgetViolationDetected, true)
  assert.equal(current.usageIntegrity.integrity.experimentValid, false)
  for (const member of current.members) {
    assert.equal(host.requireSession(member.sessionID).interrupts, 1, "never interrupted twice")
  }
})
