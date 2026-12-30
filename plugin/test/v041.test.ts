/**
 * v0.4.1 regression tests: token split accounting, idempotent result delivery, advisory task
 * overlap detection and the read-only panel RPC surface. No model is called anywhere.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { FakeOpenCode } from "./fake-opencode.ts"
import { compareTaskTitles, formatTeamResult } from "../src/core/runtime.ts"

const RESULT_KIND = (item: { metadata?: Record<string, unknown> }) =>
  (item.metadata?.harmes as { kind?: string } | undefined)?.kind === "result"

test("v0.41 usage split: component deltas follow the authoritative total and survive budget exhaustion", async () => {
  const host = new FakeOpenCode()
  const handle = await host.install()
  const user = host.createUserSession({ agent: "build" })
  const created = await host.callTool("team_create", user.id, {
    objective: "split accounting",
    acceptance: ["numbers add up"],
    tokenBudget: 200_000,
    maxMessages: 50,
  })
  const teamID = created.output.teamID
  const state = await host.callRpc("get", { teamID })
  const [A, B, C] = state.members.map((m: any) => m.sessionID)

  // Same shape as the free DeepSeek run: 200,308 observed tokens, 80% cache reads.
  host.requireSession(A).tokens = { input: 11993, output: 600, reasoning: 0, cache: { read: 50000, write: 0 } }
  host.requireSession(B).tokens = { input: 12000, output: 700, reasoning: 300, cache: { read: 57754, write: 0 } }
  host.requireSession(C).tokens = { input: 12238, output: 1012, reasoning: 1209, cache: { read: 52502, write: 0 } }

  const status = await host.callTool("team_status", user.id, { teamID })
  assert.equal(status.output.ok, true, JSON.stringify(status.output))
  const team = status.output.team
  assert.equal(team.status, "budget_exhausted")
  assert.equal(team.reward, 0)
  assert.equal(team.budget.tokensObserved, 200_308)
  assert.deepEqual(team.budget.usage.breakdown, {
    input: 36_231,
    output: 2_312,
    reasoning: 1_509,
    cacheRead: 160_256,
    cacheWrite: 0,
  })
  const split = team.budget.usage.breakdown
  assert.equal(split.input + split.output + split.reasoning + split.cacheRead + split.cacheWrite, 200_308)
  assert.equal(Math.round((split.cacheRead / 200_308) * 100), 80)

  const byID = Object.fromEntries(team.members.map((m: any) => [m.id, m]))
  assert.equal(byID.A.usage.tokensObserved, 62_593)
  assert.equal(byID.B.usage.tokensObserved, 70_754)
  assert.equal(byID.C.usage.tokensObserved, 66_961)
  assert.equal(byID.A.usage.breakdown.cacheRead, 50_000)
  assert.equal(byID.B.usage.breakdown.cacheRead, 57_754)
  assert.equal(byID.C.usage.breakdown.reasoning, 1_209)
  for (const member of team.members) {
    const b = member.usage.breakdown
    assert.equal(b.input + b.output + b.reasoning + b.cacheRead + b.cacheWrite, member.usage.tokensObserved)
  }

  const result = await host.callTool("team_result", user.id, { teamID })
  assert.equal(result.output.ok, true)
  assert.deepEqual(result.output.result.budget.breakdown, split)
  assert.equal(result.output.result.members.find((m: any) => m.id === "A").breakdown.cacheRead, 50_000)

  const notice = host.inbox(user.id).find(RESULT_KIND)
  assert.ok(notice, "final result notice delivered")
  assert.match(notice!.text, /Usage split \(observed growth\)/)
  assert.match(notice!.text, /cache read 160256 \(80%\)/)
  assert.match(formatTeamResult(await handle.runtime.get(teamID)), /input 36231 \(18%\)/)
})

test("v0.41 usage split: a second reading only counts growth, and flat-total hosts stay without a split", async () => {
  const host = new FakeOpenCode()
  const handle = await host.install()
  const A = "ses_split_a"
  const B = "ses_split_b"
  const created = await host.callRpc("create", {
    objective: "incremental split",
    acceptance: ["x"],
    members: [
      { id: "A", name: "A", sessionID: A },
      { id: "B", name: "B", sessionID: B },
    ],
    tokenBudget: 1_000_000,
    maxMessages: 100,
  })
  const teamID = created.teamID
  const createdState = await host.callRpc("get", { teamID })
  const memberA = createdState.members[0].sessionID
  const memberB = createdState.members[1].sessionID
  host.requireSession(memberA).tokens = { input: 100, output: 10, reasoning: 5, cache: { read: 1000, write: 2 } }
  host.requireSession(memberB).tokens = { input: 50, output: 5, reasoning: 0, cache: { read: 500, write: 0 } }
  const first = await handle.runtime.observe(teamID, "A")
  assert.equal(first.budget.tokensObserved, 1672)
  assert.deepEqual(first.budget.usage!.breakdown, { input: 150, output: 15, reasoning: 5, cacheRead: 1500, cacheWrite: 2 })

  host.requireSession(memberA).tokens = { input: 150, output: 12, reasoning: 5, cache: { read: 3000, write: 2 } }
  const second = await handle.runtime.observe(teamID, "A")
  assert.equal(second.budget.tokensObserved, 1672 + 2052)
  assert.deepEqual(second.budget.usage!.breakdown, { input: 200, output: 17, reasoning: 5, cacheRead: 3500, cacheWrite: 2 })
  assert.equal(second.members.find((m) => m.id === "A")!.usage!.breakdown!.cacheRead, 3000)

  // A host that only reports flat totals produces no split at all (never invented).
  const flat = new FakeOpenCode()
  const flatHandle = await flat.install()
  const X = "ses_flat_x"
  flat.createUserSession({ id: X })
  flat.ctx.session.get = async (input: { sessionID: string }) => ({ id: input.sessionID, tokens: 42 })
  const flatTeam = await flatHandle.runtime.createTeam({
    objective: "flat",
    goal: { objective: "flat", acceptance: ["x"], constraints: [] },
    members: [{ id: "A", name: "A", sessionID: X }],
    tokenBudget: 1000,
    maxMessages: 10,
  })
  const observed = await flatHandle.runtime.observe(flatTeam.id, "A")
  assert.equal(observed.budget.tokensObserved, 0, "first reading of a legacy flat host only sets the baseline")
  assert.equal(observed.budget.usage?.breakdown, undefined)
  await handle.dispose()
  await flatHandle.dispose()
})

test("v0.41 result delivery: two runtimes sharing only storage deliver one final result, with a stable host id", async () => {
  const first = new FakeOpenCode()
  const second = new FakeOpenCode()
  // Separate plugin instances (own mutex, own rpc) sharing the same KV store and sessions,
  // like two plugin loads in one host.
  second.storageData = first.storageData
  second.sessions = first.sessions
  const h1 = await first.install({ resultDeliverySettleMs: 30 })
  const h2 = await second.install({ resultDeliverySettleMs: 30 })
  const user = first.createUserSession({ agent: "build" })
  const created = await first.callTool("team_create", user.id, {
    objective: "duplicate delivery",
    acceptance: ["one result only"],
    tokenBudget: 5000,
    maxMessages: 20,
  })
  const teamID = created.output.teamID
  const state = await first.callRpc("get", { teamID })
  const A = state.members[0].sessionID
  const B = state.members[1].sessionID
  await first.callTool("team_create_task", A, { title: "produce deliverable" })
  await first.callTool("team_claim", A, { task: "t1" })
  await first.callTool("team_complete", A, { task: "t1", summary: "done", evidence: "out.txt" })
  assert.equal(first.inbox(user.id).filter(RESULT_KIND).length, 0)

  const [v1, v2] = await Promise.all([
    first.callTool("team_verify", B, { task: "t1", evidence: "checked the output" }),
    second.callTool("team_verify", B, { task: "t1", evidence: "checked the output" }),
  ])
  assert.ok(v1.output.ok || v2.output.ok, "at least one verify succeeds")
  const waitUntil = async (predicate: () => boolean | Promise<boolean>, label: string) => {
    const started = Date.now()
    while (Date.now() - started < 1500) {
      if (await predicate()) return
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    throw new Error(`timed out waiting for ${label}`)
  }
  await waitUntil(() => first.inbox(user.id).filter(RESULT_KIND).length === 1, "final result delivery")

  const results = first.inbox(user.id).filter(RESULT_KIND)
  assert.equal(results.length, 1, "exactly one final result message reaches the manager")
  assert.equal(results[0].id, `msg_${("harmes-result-" + teamID).replace(/[^A-Za-z0-9]/g, "")}`, "deterministic host idempotency id (msg_ prefixed)")
  assert.equal((results[0].metadata?.harmes as any).deliveryKey, `${teamID}:result:completed`)

  const final = await h1.runtime.get(teamID)
  assert.equal(final.status, "completed")
  assert.equal(final.reward, 1)
  assert.ok(final.manager?.resultDeliveredAt !== undefined, "delivery recorded on the team state")
  assert.equal(final.events.filter((event) => event.type === "team.result_delivered").length, 1)
  assert.equal(final.manager?.resultDeliveryClaim, undefined)
  assert.equal(await first.storageData.get(`delivery/${teamID}`), undefined, "claim slot released")
  await h1.dispose()
  await h2.dispose()
})

test("v0.41 result delivery: a host replay of the same synthetic call stays a single inbox item; a failed delivery can be retried", async () => {
  const host = new FakeOpenCode()
  const original = host.ctx.session.synthetic
  let replays = 0
  host.ctx.session.synthetic = async (input: Record<string, any>) => {
    const first = await original(input)
    if (typeof input.id === "string" && input.id.startsWith("msg_harmesresult")) {
      replays += 1
      await original(input)
    }
    return first
  }
  const handle = await host.install()
  const user = host.createUserSession({ agent: "build" })
  const created = await host.callTool("team_create", user.id, {
    objective: "host replay",
    acceptance: ["single message"],
    tokenBudget: 5000,
    maxMessages: 20,
  })
  const teamID = created.output.teamID
  const state = await host.callRpc("get", { teamID })
  const A = state.members[0].sessionID
  await host.callTool("team_create_task", A, { title: "work" })
  await host.callTool("team_claim", A, { task: "t1" })

  // First terminal delivery fails at the host; the failure is recorded and the team is cancelled.
  host.failDeliveries.set(user.id, 1)
  const cancelled = await host.callTool("team_cancel", user.id, { teamID, reason: "test retry" })
  assert.equal(cancelled.output.status, "cancelled")
  assert.equal(host.inbox(user.id).filter(RESULT_KIND).length, 0)
  let recorded = await handle.runtime.get(teamID)
  assert.ok(recorded.manager?.resultDeliveryError, "delivery failure recorded")
  assert.equal(recorded.events.filter((event) => event.type === "team.result_delivery_failed").length, 1)

  // Retrying cancel re-attempts delivery; the host then replays the same id once.
  const retried = await host.callTool("team_cancel", user.id, { teamID, reason: "test retry" })
  assert.equal(retried.output.ok, true)
  const results = host.inbox(user.id).filter(RESULT_KIND)
  assert.equal(results.length, 1, "replay with the same id does not duplicate the message")
  assert.ok(replays >= 1, "the replay path was exercised")
  recorded = await handle.runtime.get(teamID)
  assert.ok(recorded.manager?.resultDeliveredAt !== undefined)
  assert.equal(recorded.manager?.resultDeliveryError, undefined)
  assert.equal(recorded.events.filter((event) => event.type === "team.result_delivered").length, 1)
})

test("v0.41 overlap: similar active tasks raise one advisory notice and event, never merging or cancelling anything", async () => {
  const host = new FakeOpenCode()
  const handle = await host.install()
  const user = host.createUserSession({ agent: "build" })
  const created = await host.callTool("team_create", user.id, {
    objective: "build a todo tool",
    acceptance: ["works"],
    tokenBudget: 10000,
    maxMessages: 50,
  })
  const teamID = created.output.teamID
  const state = await host.callRpc("get", { teamID })
  const A = state.members[0].sessionID
  const B = state.members[1].sessionID
  const C = state.members[2].sessionID

  assert.ok(compareTaskTitles("实现 harmes-todo/todo.py 与 README.md", "实现 harmes-todo/todo.py 命令行").score >= 0.55)
  assert.ok(compareTaskTitles("写测试", "部署文档").score < 0.55)

  await host.callTool("team_create_task", A, { title: "实现 harmes-todo/todo.py 与 README.md" })
  const before = host.inbox(B).length
  await host.callTool("team_create_task", C, { title: "实现 harmes-todo/todo.py 命令行" })

  const notice = host.inbox(B).slice(before).find((item) => item.text.includes("possible overlap"))
  assert.ok(notice, "teammates receive an advisory overlap notice")
  assert.match(notice!.text, /advisory heuristic/)
  assert.match(notice!.text, /nothing was merged, cancelled or reassigned/)
  assert.ok(host.inbox(C).some((item) => item.text.includes("possible overlap")), "the task creator is not excluded from its own overlap notice")

  const view = await host.callRpc("observe", { teamID, memberID: "B" })
  assert.equal(view.overlaps.length, 1)
  assert.equal(view.overlaps[0].a, "t1")
  assert.equal(view.overlaps[0].b, "t2")
  assert.ok(view.overlaps[0].reasons.some((reason: string) => reason.includes("todo.py")))
  assert.deepEqual(view.world.overlaps, view.overlaps)
  const tasks = view.tasks
  assert.equal(tasks.find((t: any) => t.id === "t1").status, "open")
  assert.equal(tasks.find((t: any) => t.id === "t2").status, "open")
  assert.equal(tasks.find((t: any) => t.id === "t1").owner, undefined)
  assert.equal(tasks.find((t: any) => t.id === "t2").owner, undefined)
  const overlapEvents = (await handle.runtime.get(teamID)).events.filter((event) => event.type === "task.overlap_suspected")
  assert.equal(overlapEvents.length, 1)
  assert.equal(overlapEvents[0].data.advisory, true)

  // The same pair is warned about only once; a third similar task warns about the new pairs.
  await host.callTool("team_create_task", B, { title: "实现 harmes-todo/todo.py 命令行工具" })
  const events = (await handle.runtime.get(teamID)).events.filter((event) => event.type === "task.overlap_suspected")
  assert.equal(events.length, 2)
  const pairs = events.flatMap((event) => (event.data.overlaps as Array<{ a: string; b: string }>).map((o) => `${o.a}|${o.b}`))
  assert.equal(pairs.filter((pair) => pair === "t1|t2").length, 1, "an already-warned pair is not repeated")

  // Shared world snapshot: claim + file lock are visible as the member's current intent.
  await host.callTool("team_claim", A, { task: "t1" })
  await host.callTool("team_lock_file", A, { path: "harmes-todo/todo.py", task: "t1", note: "first draft" })
  await host.callTool("team_broadcast", B, { text: "I will take the CLI tests", performative: "broadcast" })
  const world = await host.callRpc("observe", { teamID, memberID: "B" })
  const intent = world.world.intents.find((entry: any) => entry.memberID === "A")
  assert.equal(intent.taskID, "t1")
  assert.equal(intent.taskTitle, "实现 harmes-todo/todo.py 与 README.md")
  assert.deepEqual(intent.locks, ["harmes-todo/todo.py"])
  assert.equal(intent.unread, 1)
  const memberA = world.members.find((m: any) => m.id === "A")
  assert.equal(memberA.currentTaskTitle, "实现 harmes-todo/todo.py 与 README.md")
  assert.deepEqual(memberA.locks, ["harmes-todo/todo.py"])
})

test("v0.41 panel RPC: strictly scoped to manager/member sessions, read-only, paginated and free of secrets", async () => {
  const host = new FakeOpenCode()
  const handle = await host.install()
  const manager = host.createUserSession({ agent: "build", model: { providerID: "opencode", id: "deepseek-v4.1-flash-free", variant: "low" } })
  const outsider = host.createUserSession({ agent: "build" })
  const created = await host.callTool("team_create", manager.id, {
    objective: "panel scope",
    acceptance: ["scoped reads"],
    tokenBudget: 5000,
    maxMessages: 50,
  })
  const teamID = created.output.teamID
  const state = await host.callRpc("get", { teamID })
  const A = state.members[0].sessionID
  const B = state.members[1].sessionID
  await host.callTool("team_create_task", A, { title: "visible task" })
  await host.callTool("team_claim", A, { task: "t1" })

  // A legacy/RPC-created team has no manager: only its member sessions may see it.
  const legacy = await host.callRpc("create", {
    objective: "legacy team",
    acceptance: ["x"],
    members: [
      { id: "A", name: "A", sessionID: "ses_legacy_a" },
      { id: "B", name: "B", sessionID: "ses_legacy_b" },
    ],
    tokenBudget: 1000,
    maxMessages: 10,
  })
  host.createUserSession({ id: "ses_legacy_b" })
  const legacyState = await host.callRpc("get", { teamID: legacy.teamID })
  const legacyA = legacyState.members[0].sessionID
  const legacyB = legacyState.members[1].sessionID

  // Scope: manager and member see their team; an outsider sees nothing (empty list, not an error).
  const managerScope = await host.callRpc("panelScope", { sessionID: manager.id })
  assert.equal(managerScope.ok, true)
  assert.equal(managerScope.teams.length, 1)
  assert.equal(managerScope.teams[0].teamID, teamID)
  assert.equal(managerScope.teams[0].role, "manager")
  assert.equal(managerScope.teams[0].counts.tasks.total, 1)
  assert.equal(managerScope.teams[0].counts.tasks.claimed, 1)
  assert.equal(managerScope.teams[0].counts.online, 3)

  const memberScope = await host.callRpc("panelScope", { sessionID: A })
  assert.deepEqual(memberScope.teams.map((t: any) => [t.teamID, t.role, t.memberID]), [[teamID, "member", "A"]])
  assert.equal(typeof memberScope.teams[0].counts.unread, "number")

  const outsiderScope = await host.callRpc("panelScope", { sessionID: outsider.id })
  assert.equal(outsiderScope.ok, true)
  assert.deepEqual(outsiderScope.teams, [], "no team is visible to an unrelated session")

  // Forbidden: passing a team id that does not belong to the session is rejected server-side.
  const forbidden = await host.callRpc("panelSnapshot", { sessionID: outsider.id, teamID })
  assert.equal(forbidden.ok, false)
  assert.equal(forbidden.error.code, "panel_forbidden")
  const forbiddenEvents = await host.callRpc("panelEvents", { sessionID: outsider.id, teamID })
  assert.equal(forbiddenEvents.ok, false)
  assert.equal(forbiddenEvents.error.code, "panel_forbidden")

  // Legacy team: a member sees it, the unrelated manager does not.
  const legacyMember = await host.callRpc("panelScope", { sessionID: legacyA })
  assert.deepEqual(legacyMember.teams.map((t: any) => [t.teamID, t.role]), [[legacy.teamID, "member"]])
  const legacyManagerView = await host.callRpc("panelSnapshot", { sessionID: legacyB, teamID: legacy.teamID })
  assert.equal(legacyManagerView.ok, true, "a member session may read its legacy team")
  const managerOnLegacy = await host.callRpc("panelSnapshot", { sessionID: manager.id, teamID: legacy.teamID })
  assert.equal(managerOnLegacy.ok, false)
  assert.equal(managerOnLegacy.error.code, "panel_forbidden")

  // Read-only: snapshot/events/scope never sample sessions, never wake anyone and never write.
  let sessionReads = 0
  const originalGet = host.ctx.session.get
  host.ctx.session.get = async (input: { sessionID: string }) => {
    sessionReads += 1
    return originalGet(input)
  }
  const storageBefore = JSON.stringify([...host.storageData.entries()])
  const wakesBefore = state.members.map((m: any) => host.requireSession(m.sessionID).wakes)
  const snapshot = await host.callRpc("panelSnapshot", { sessionID: manager.id, teamID })
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.eventSeq, snapshot.snapshot.eventSeq)
  assert.equal(snapshot.snapshot.teamID, teamID)
  assert.equal(snapshot.snapshot.manager.sessionID, manager.id)
  assert.equal(snapshot.snapshot.members.length, 3)
  assert.equal(snapshot.snapshot.tasks[0].title, "visible task")
  assert.deepEqual(snapshot.snapshot.independentAcceptance, [], "no acceptance record is invented")
  assert.deepEqual(snapshot.snapshot.overlaps, [])
  assert.equal(snapshot.snapshot.world.intents.length, 3)
  assert.ok(snapshot.snapshot.recentMessages.length >= 0)
  assert.equal(snapshot.snapshot.resultDelivery.idempotencyKey, `harmes-result-${teamID}`)

  const events = await host.callRpc("panelEvents", { sessionID: manager.id, teamID, afterSeq: 0 })
  assert.equal(events.ok, true)
  assert.ok(events.events.length > 0)
  assert.ok(events.events.every((event: any) => event.teamID === teamID))
  const seqs = events.events.map((event: any) => event.seq)
  assert.deepEqual(seqs, [...seqs].sort((a: number, b: number) => a - b))
  const after = await host.callRpc("panelEvents", { sessionID: manager.id, teamID, afterSeq: seqs[0] })
  assert.ok(after.events.every((event: any) => event.seq > seqs[0]))
  const limited = await host.callRpc("panelEvents", { sessionID: manager.id, teamID, afterSeq: 0, limit: 2 })
  assert.equal(limited.events.length, 2)
  assert.equal(limited.truncated, true)

  assert.equal(sessionReads, 0, "panel reads never sample sessions")
  assert.equal(JSON.stringify([...host.storageData.entries()]), storageBefore, "panel reads never write storage")
  assert.deepEqual(state.members.map((m: any) => host.requireSession(m.sessionID).wakes), wakesBefore, "panel reads never wake members")

  // No secrets or hidden model output in the projection: only the documented fields.
  const text = JSON.stringify(snapshot) + JSON.stringify(events)
  for (const needle of ["apiKey", "api_key", "authorization", "Authorization", "reasoning_content", "systemPrompt", "hiddenReasoning"]) {
    assert.equal(text.includes(needle), false, `panel payload must not include ${needle}`)
  }
})
