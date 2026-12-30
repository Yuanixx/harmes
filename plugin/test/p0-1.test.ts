import test from "node:test"
import assert from "node:assert/strict"

import { FakeOpenCode } from "./fake-opencode.ts"
import type { HarmesInstallOptions } from "../src/install.ts"

async function waitFor(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 2500): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${label}`)
}

const GOAL_TEXT = "Finish and verify the deliverable"
const ACCEPTANCE = ["answers verified", "evidence stored"]

async function boot(
  options: { tokenBudget?: number; maxMessages?: number; installOptions?: HarmesInstallOptions } = {},
) {
  const host = new FakeOpenCode()
  const handle = await host.install({
    finalizationQuietMs: 20,
    finalizationTimeoutMs: 400,
    ...(options.installOptions ?? {}),
  })
  const created = await host.callRpc("create", {
    objective: GOAL_TEXT,
    acceptance: ACCEPTANCE,
    constraints: ["no external APIs"],
    members: [
      { id: "A", name: "Agent A" },
      { id: "B", name: "Agent B" },
    ],
    tokenBudget: options.tokenBudget ?? 20_000,
    maxMessages: options.maxMessages ?? 60,
  })
  const teamID = created.teamID as string
  const sid = (memberID: string): string => {
    const member = created.members.find((m: any) => m.id === memberID)
    assert.ok(member)
    return member.sessionID
  }
  const tool = async (name: string, memberID: string, input: unknown = {}) =>
    host.callTool(`team_${name}`, sid(memberID), input)
  const state = async () => host.callRpc("get", { teamID })
  return { host, handle, teamID, sid, tool, state }
}

function setTotal(host: FakeOpenCode, sessionID: string, total: number): void {
  host.requireSession(sessionID).tokens = {
    input: total,
    output: 0,
    reasoning: 0,
    cache: { read: 0, write: 0 },
  }
}

test("P0.1 finalizing: verifies enter settling without reward, interrupt members, cancel pending wakes and complete once", async () => {
  const { host, handle, teamID, sid, tool, state } = await boot({ installOptions: { noticeCoalesceMs: 100 } })
  await tool("create_task", "A", { title: "produce result" }) // queued notice timer for B when coalescing
  await tool("claim", "A", { task: "t1" })
  await tool("complete", "A", { task: "t1", summary: "result ready", evidence: "out/answer.txt" })
  const verified = await tool("verify", "B", { task: "t1", evidence: "independent check passed" })
  assert.equal(verified.output.ok, true)

  let current = await state()
  assert.equal(current.status, "finalizing", "reward is not granted at task verification time")
  assert.equal(current.reward, undefined)
  assert.equal(current.outcome, undefined)
  assert.ok(current.settlement?.startedAt > 0)
  assert.equal(current.settlement?.finalizedAt, undefined)
  assert.ok(current.settlement?.hostLimitations?.some((line: string) => line.includes("cannot delete")))
  assert.ok(current.settlement?.hostLimitations?.some((line: string) => line.includes("cumulative Session.Info")))
  assert.equal(host.requireSession(sid("A")).interrupts, 1, "member A interrupted when finalizing starts")
  assert.equal(host.requireSession(sid("B")).interrupts, 1, "member B interrupted when finalizing starts")
  assert.equal(typeof current.reason, "string")
  assert.match(current.reason, /settling final budget/i)

  const inboxA = host.inbox(sid("A")).length
  const inboxB = host.inbox(sid("B")).length
  const wakesA = host.requireSession(sid("A")).wakes
  const wakesB = host.requireSession(sid("B")).wakes
  await waitFor(async () => (await state()).status === "completed", "finalization completes")
  current = await state()
  assert.equal(current.status, "completed")
  assert.equal(current.reward, 1)
  assert.equal(current.outcome.reward, 1)
  assert.equal(current.outcome.collaboration.completed, true)
  assert.equal(current.outcome.collaboration.tasksVerified, 1)
  assert.equal(current.outcome.collaboration.tasksTotal, 1)
  assert.equal(current.outcome.budget.compliance, "compliant")
  assert.equal(current.outcome.budget.compliant, true)
  assert.equal(current.outcome.budget.overrun, 0)
  assert.equal(current.outcome.delivery.status, "unrecorded")
  assert.equal(current.outcome.delivery.accepted, null)
  assert.equal(current.outcome.settlement.reason, "quiet")
  assert.equal(current.settlement.outcome, "quiet")
  assert.ok(current.settlement.finalizedAt !== undefined)
  assert.ok(current.settlement.attempts >= 1)

  // No member completion notice / wake was emitted; pending task notice was cleared.
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.equal(host.inbox(sid("A")).length, inboxA, "no new A inbox items after finalizing")
  assert.equal(host.inbox(sid("B")).length, inboxB, "no new B inbox items after finalizing")
  assert.equal(host.requireSession(sid("A")).wakes, wakesA, "no A wake after finalizing")
  assert.equal(host.requireSession(sid("B")).wakes, wakesB, "no B wake after finalizing")
  const completionNotice = (item: { text: string; metadata?: any }) =>
    item.metadata?.harmes?.kind === "notice" && (item.text.includes("All tasks are verified") || item.text.includes("Team reward: 1.0"))
  assert.ok(!host.inbox(sid("A")).some(completionNotice))
  assert.ok(!host.inbox(sid("B")).some(completionNotice))
  assert.ok(!host.inbox(sid("B")).some((item) => item.text.includes("new task t1")), "coalesced pending notice was cancelled")
  assert.equal(host.requireSession(sid("A")).interrupts, 1, "no extra interrupt after completion")

  const events = current.events
  const finalizing = events.filter((e: any) => e.type === "team.finalizing")
  const completed = events.filter((e: any) => e.type === "team.completed")
  assert.equal(finalizing.length, 1)
  assert.equal(completed.length, 1)
  assert.ok(finalizing[0].seq < completed[0].seq)
  const completedIndex = events.findIndex((e: any) => e.type === "team.completed")
  assert.ok(events.findIndex((e: any) => e.type === "member.idle" && e.memberID === "A" && e.data?.reason === "team_completed") > completedIndex)

  // Frozen business state after finalizing/terminal.
  assert.equal((await tool("create_task", "A", { title: "late" })).output.error.code, "team_not_running")
  assert.equal((await tool("message", "A", { to: "B", text: "late" })).output.error.code, "team_not_running")
  await assert.rejects(host.callRpc("tell", { teamID, to: "ALL", text: "late" }), /completed/)
  await handle.dispose()
})

test("P0.1 concurrent last verifications settle exactly once", async () => {
  const { host, handle, teamID, tool, state } = await boot()
  await tool("create_task", "A", { title: "work one" }) // t1
  await tool("create_task", "B", { title: "work two" }) // t2
  await tool("claim", "A", { task: "t1" })
  await tool("complete", "A", { task: "t1", summary: "one", evidence: "e1" })
  await tool("claim", "B", { task: "t2" })
  await tool("complete", "B", { task: "t2", summary: "two", evidence: "e2" })

  const [v1, v2] = await Promise.all([
    tool("verify", "B", { task: "t1", evidence: "checked one" }),
    tool("verify", "A", { task: "t2", evidence: "checked two" }),
  ])
  assert.equal(v1.output.ok, true)
  assert.equal(v2.output.ok, true)
  await waitFor(async () => (await state()).status === "completed", "concurrent verifies complete settlement")
  const current = await state()
  assert.equal(current.reward, 1)
  assert.equal(current.events.filter((e: any) => e.type === "team.finalizing").length, 1)
  assert.equal(current.events.filter((e: any) => e.type === "team.completed").length, 1)
  assert.equal(current.outcome.collaboration.tasksVerified, 2)
  assert.equal(current.outcome.budget.compliance, "compliant")
  assert.equal(host.inbox(current.members[0].sessionID).filter((i) => i.text.includes("All tasks are verified")).length, 0)
  await handle.dispose()
})

test("P0.1 regression team_i6v3or2j sequence: late in-flight usage settles over budget and denies reward", async () => {
  const { host, handle, teamID, sid, tool, state } = await boot({
    tokenBudget: 200_000,
    installOptions: { finalizationQuietMs: 120, finalizationTimeoutMs: 800 },
  })
  const A = sid("A")
  const B = sid("B")
  await tool("create_task", "A", { title: "solve and prove" })
  await tool("claim", "A", { task: "t1" })
  await tool("complete", "A", { task: "t1", summary: "answer", evidence: "proof" })

  // seq 34: cumulative observed usage 174,950 before the final verification.
  setTotal(host, A, 100_000)
  setTotal(host, B, 74_950)
  await tool("observe", "A")
  let current = await state()
  assert.equal(current.budget.tokensObserved, 174_950)

  // seq 35: final verification enters finalizing (NOT completed; no reward yet).
  const verified = await tool("verify", "B", { task: "t1", evidence: "independent proof check" })
  assert.equal(verified.output.ok, true)
  current = await state()
  assert.equal(current.status, "finalizing")
  assert.equal(current.reward, undefined)
  assert.ok(current.events.some((e: any) => e.type === "team.finalizing"))
  assert.equal(current.events.some((e: any) => e.type === "team.completed"), false)

  // Late in-flight usage samples after the legacy completion point: 190,319 -> 206,341 -> 221,933 -> 238,074.
  const targets = [190_319, 206_341, 221_933, 238_074]
  for (const target of targets) {
    setTotal(host, A, target - 74_950)
    host.pushEvent("session.usage.updated", {
      sessionID: A,
      tokens: { input: target - 74_950, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })
    await waitFor(async () => (await state()).budget.tokensObserved === target, `late usage ${target}`)
    assert.equal((await state()).status, "finalizing", "usage must not finalize early or grant reward")
    if (target === 190_319) {
      // Duplicate and stale out-of-order events while finalizing must not roll back or double count.
      host.pushEvent("session.usage.updated", {
        sessionID: A,
        tokens: { input: target - 74_950, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      host.pushEvent("session.usage.updated", {
        sessionID: A,
        tokens: { input: 90_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      await new Promise((resolve) => setTimeout(resolve, 10))
      const afterStale = await state()
      assert.equal(afterStale.budget.tokensObserved, target, "duplicate/stale usage never rewrites the ledger")
      assert.equal(afterStale.status, "finalizing")
    }
  }

  await waitFor(async () => (await state()).status === "budget_exhausted", "final settlement budget exhaustion")
  current = await state()
  assert.equal(current.status, "budget_exhausted")
  assert.equal(current.reward, 0)
  assert.equal(current.outcome.reward, 0)
  assert.equal(current.outcome.collaboration.completed, true, "collaboration succeeded independently of budget")
  assert.equal(current.outcome.collaboration.tasksVerified, 1)
  assert.equal(current.outcome.budget.compliance, "exceeded")
  assert.equal(current.outcome.budget.compliant, false)
  assert.equal(current.outcome.budget.observed, 238_074)
  assert.equal(current.outcome.budget.limit, 200_000)
  assert.equal(current.outcome.budget.overrun, 38_074)
  assert.equal(current.outcome.settlement.reason, "quiet")
  assert.match(current.reason, /final budget settlement exceeded/)
  assert.equal(current.events.some((e: any) => e.type === "team.completed"), false)
  const exhausted = current.events.filter((e: any) => e.type === "budget.exhausted")
  assert.equal(exhausted.length, 1)
  assert.equal(exhausted[0].data.trigger, "final_settlement")
  assert.equal(exhausted[0].data.observed, 238_074)
  assert.equal(exhausted[0].data.overrun, 38_074)
  for (const member of current.members) {
    assert.equal(member.status, "offline")
    assert.ok(host.requireSession(member.sessionID).interrupts >= 1)
  }
  await handle.dispose()
})

test("P0.1 settlement timeout: unconfirmed usage or non-quiet usage never becomes a compliant success", async () => {
  // Unreadable/deleted member session => usage cannot be confirmed.
  const first = await boot({ installOptions: { finalizationQuietMs: 80, finalizationTimeoutMs: 25 } })
  await first.tool("create_task", "A", { title: "done work" })
  await first.tool("claim", "A", { task: "t1" })
  await first.tool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
  assert.equal((await first.tool("verify", "B", { task: "t1", evidence: "checked" })).output.ok, true)
  // Remove B's session before settlement reads it: its final usage can no longer be confirmed.
  first.host.sessions.delete(first.sid("B"))
  await waitFor(async () => (await first.state()).status === "failed", "settlement timeout failed outcome")
  const timedOut = await first.state()
  assert.equal(timedOut.status, "failed")
  assert.equal(timedOut.reward, 0)
  assert.equal(timedOut.outcome.collaboration.completed, true)
  assert.equal(timedOut.outcome.budget.compliance, "unknown")
  assert.equal(timedOut.outcome.budget.compliant, null)
  assert.equal(timedOut.outcome.settlement.reason, "timeout")
  assert.equal(timedOut.events.some((e: any) => e.type === "team.completed"), false)
  const failed = timedOut.events.find((e: any) => e.type === "team.failed")
  assert.equal(failed.data.reason, "settlement_unconfirmed")
  await first.handle.dispose()

  // Usage remains readable and under budget, but keeps changing past the quiet window until timeout.
  const second = await boot({ tokenBudget: 200_000, installOptions: { finalizationQuietMs: 80, finalizationTimeoutMs: 35 } })
  await second.tool("create_task", "A", { title: "done work" })
  await second.tool("claim", "A", { task: "t1" })
  await second.tool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
  assert.equal((await second.tool("verify", "B", { task: "t1", evidence: "checked" })).output.ok, true)
  setTotal(second.host, second.sid("A"), 500)
  second.host.pushEvent("session.usage.updated", {
    sessionID: second.sid("A"),
    tokens: { input: 500, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  })
  await waitFor(async () => (await second.state()).status === "failed", "non-quiet timeout failed outcome")
  const changing = await second.state()
  assert.equal(changing.status, "failed")
  assert.equal(changing.reward, 0)
  assert.equal(changing.outcome.budget.compliance, "unknown")
  assert.equal(changing.outcome.budget.observed, 500)
  assert.equal(changing.outcome.settlement.reason, "timeout")
  await second.handle.dispose()
})

test("P0.1 restart during finalizing resumes settlement and delivers one final result; completed restarts never duplicate", async () => {
  const host = new FakeOpenCode()
  const handle = await host.install({ finalizationQuietMs: 80, finalizationTimeoutMs: 500 })
  const user = host.createUserSession({ agent: "build" })
  const created = await host.callTool("team_create", user.id, {
    objective: "restart settlement",
    acceptance: ["one result"],
    tokenBudget: 20_000,
    maxMessages: 20,
  })
  const teamID = created.output.teamID
  const A = created.output.members[0].sessionID
  const B = created.output.members[1].sessionID
  await host.callTool("team_create_task", A, { title: "prepare" })
  await host.callTool("team_claim", A, { task: "t1" })
  await host.callTool("team_complete", A, { task: "t1", summary: "prepared", evidence: "e" })
  host.requireSession(A).tokens = { input: 300, output: 20, reasoning: 10, cache: { read: 500, write: 0 } }
  assert.equal((await host.callTool("team_verify", B, { task: "t1", evidence: "checked" })).output.ok, true)
  assert.equal((await host.callRpc("get", { teamID })).status, "finalizing")
  assert.equal(host.inbox(user.id).filter((i) => (i.metadata?.harmes as any)?.kind === "result").length, 0, "no early success notice")

  // Restart while still finalizing (copy persisted state + sessions, dispose the old timers).
  await handle.dispose()
  const host2 = new FakeOpenCode()
  host.copyStorageInto(host2)
  host.copySessionsInto(host2)
  const handle2 = await host2.install({ finalizationQuietMs: 20, finalizationTimeoutMs: 300 })
  await waitFor(async () => (await host2.callRpc("get", { teamID })).status === "completed", "restarted finalization completes")
  const settled = await host2.callRpc("get", { teamID })
  assert.equal(settled.reward, 1)
  assert.equal(settled.outcome.budget.compliance, "compliant")
  assert.equal(settled.outcome.budget.observed, 830)
  assert.equal(host2.inbox(user.id).filter((i) => (i.metadata?.harmes as any)?.kind === "result").length, 1)

  // Restart again after terminal: no duplicate result notice, no duplicate terminal event, reward unchanged.
  const eventsBefore = settled.events.length
  await handle2.dispose()
  const host3 = new FakeOpenCode()
  host2.copyStorageInto(host3)
  host2.copySessionsInto(host3)
  const handle3 = await host3.install({ finalizationQuietMs: 20, finalizationTimeoutMs: 300 })
  await new Promise((resolve) => setTimeout(resolve, 60))
  const after = await host3.callRpc("get", { teamID })
  assert.equal(after.status, "completed")
  assert.equal(after.reward, 1)
  assert.equal(after.events.length, eventsBefore)
  assert.equal(after.events.filter((e: any) => e.type === "team.completed").length, 1)
  assert.equal(host3.inbox(user.id).filter((i) => (i.metadata?.harmes as any)?.kind === "result").length, 1)
  assert.equal(after.events.filter((e: any) => e.type === "team.result_delivered").length, 1)
  await handle3.dispose()
})

test("P0.1 last active task cancelled or merged still triggers finalizing settlement", async () => {
  // Cancel path: t1 verified, t2 open -> cancel t2 triggers final settlement.
  const cancelRun = await boot()
  await cancelRun.tool("create_task", "A", { title: "main work" })
  await cancelRun.tool("create_task", "B", { title: "redundant work" })
  await cancelRun.tool("claim", "A", { task: "t1" })
  await cancelRun.tool("complete", "A", { task: "t1", summary: "done", evidence: "e1" })
  await cancelRun.tool("verify", "B", { task: "t1", evidence: "checked" })
  assert.equal((await cancelRun.state()).status, "running")
  assert.equal(
    (await cancelRun.tool("cancel_task", "B", { task: "t2", reason: "duplicate", evidence: "t1 covers it" })).output.ok,
    true,
  )
  assert.equal((await cancelRun.state()).status, "finalizing")
  await waitFor(async () => (await cancelRun.state()).status === "completed", "cancelled last open task completes")
  const cancelled = await cancelRun.state()
  assert.equal(cancelled.reward, 1)
  assert.equal(cancelled.tasks.find((t: any) => t.id === "t2").closure.reason, "duplicate")
  assert.equal(cancelled.outcome.collaboration.cancelledTasks, 1)
  await cancelRun.handle.dispose()

  // Merge path: t1 verified, t2 open -> merge t2 into t1 triggers final settlement.
  const mergeRun = await boot()
  await mergeRun.tool("create_task", "A", { title: "main work" })
  await mergeRun.tool("create_task", "B", { title: "redundant work" })
  await mergeRun.tool("claim", "A", { task: "t1" })
  await mergeRun.tool("complete", "A", { task: "t1", summary: "done", evidence: "e1" })
  await mergeRun.tool("verify", "B", { task: "t1", evidence: "checked" })
  assert.equal(
    (await mergeRun.tool("merge_task", "B", { task: "t2", into: "t1", reason: "duplicate", evidence: "same scope" })).output.ok,
    true,
  )
  assert.equal((await mergeRun.state()).status, "finalizing")
  await waitFor(async () => (await mergeRun.state()).status === "completed", "merged last open task completes")
  const merged = await mergeRun.state()
  assert.equal(merged.reward, 1)
  assert.equal(merged.tasks.find((t: any) => t.id === "t2").closure.supersededBy, "t1")
  await mergeRun.handle.dispose()
})

test("P0.1 finalizing ignores failure/interrupt/deleted session events (no reopen, recovery or stall failure)", async () => {
  const { host, handle, teamID, sid, tool, state } = await boot({
    installOptions: { finalizationQuietMs: 60, finalizationTimeoutMs: 500 },
  })
  await tool("create_task", "A", { title: "work" })
  await tool("claim", "A", { task: "t1" })
  await tool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
  assert.equal((await tool("verify", "B", { task: "t1", evidence: "checked" })).output.ok, true)
  assert.equal((await state()).status, "finalizing")

  host.pushEvent("session.execution.failed", { sessionID: sid("A"), error: { message: "401 Unauthorized" } })
  host.pushEvent("session.execution.failed", { sessionID: sid("B"), error: { message: "connection reset" } })
  host.pushEvent("session.execution.interrupted", { sessionID: sid("A") })
  host.pushEvent("session.deleted", { sessionID: sid("B") })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal((await state()).status, "finalizing", "terminal host events must not fail/reopen finalizing team")

  await waitFor(async () => (await state()).status === "completed", "finalizing completes after ignored failure events")
  const current = await state()
  assert.equal(current.reward, 1)
  assert.equal(current.tasks[0].status, "verified", "verified task stays verified")
  assert.equal(current.tasks[0].owner, "A", "task stays owned")
  assert.equal(current.events.some((e: any) => e.type === "task.reopened" || e.type === "member.unavailable" || e.type === "team.failed"), false)
  assert.equal(current.events.filter((e: any) => e.type === "team.completed").length, 1)
  await handle.dispose()
})

test("P0.1 outcome separates delivery/collaboration/budget; late acceptance updates delivery without changing reward", async () => {
  const host = new FakeOpenCode()
  const handle = await host.install({ finalizationQuietMs: 20, finalizationTimeoutMs: 400 })
  const manager = host.createUserSession({ agent: "build" })
  const created = await host.callTool("team_create", manager.id, {
    objective: "separate outcome",
    acceptance: ["verified"],
    tokenBudget: 1000,
    maxMessages: 20,
  })
  const teamID = created.output.teamID
  const A = created.output.members[0].sessionID
  const B = created.output.members[1].sessionID
  await host.callTool("team_create_task", A, { title: "solo work" })
  await host.callTool("team_claim", A, { task: "t1" })
  await host.callTool("team_complete", A, { task: "t1", summary: "done", evidence: "e" })
  host.requireSession(A).tokens = { input: 400, output: 50, reasoning: 50, cache: { read: 300, write: 0 } }
  assert.equal((await host.callTool("team_verify", B, { task: "t1", evidence: "checked" })).output.ok, true)
  assert.equal((await host.callRpc("get", { teamID })).status, "finalizing")
  host.requireSession(A).tokens = { input: 400, output: 50, reasoning: 50, cache: { read: 800, write: 0 } }
  host.pushEvent("session.usage.updated", {
    sessionID: A,
    tokens: { input: 400, output: 50, reasoning: 50, cache: { read: 800, write: 0 } },
  })
  await waitFor(
    async () => (await host.callRpc("get", { teamID })).status === "budget_exhausted",
    "final settlement over budget",
  )
  const settled = await host.callRpc("get", { teamID })
  assert.equal(settled.outcome.budget.observed, 1300) // over token budget by 300 during finalization
  assert.equal(settled.status, "budget_exhausted")
  assert.equal(settled.reward, 0)
  assert.equal(settled.outcome.collaboration.completed, true)
  assert.equal(settled.outcome.budget.compliance, "exceeded")
  assert.equal(settled.outcome.budget.overrun, 300)
  assert.equal(settled.outcome.delivery.status, "unrecorded")

  const recorded = await host.callTool("team_record_acceptance", manager.id, {
    teamID,
    status: "passed",
    summary: "independent enumeration passed",
    evidence: "enumeration output matches",
  })
  assert.equal(recorded.output.ok, true)
  const afterAcceptance = await host.callRpc("get", { teamID })
  assert.equal(afterAcceptance.status, "budget_exhausted")
  assert.equal(afterAcceptance.reward, 0, "independent acceptance never changes reward")
  assert.equal(afterAcceptance.outcome.reward, 0)
  assert.equal(afterAcceptance.outcome.delivery.status, "passed")
  assert.equal(afterAcceptance.outcome.delivery.accepted, true)
  assert.equal(afterAcceptance.outcome.budget.overrun, 300)
  assert.equal(afterAcceptance.events.filter((e: any) => e.type === "budget.exhausted").length, 1)
  assert.equal(host.inbox(manager.id).filter((i) => (i.metadata?.harmes as any)?.kind === "result").length, 1)
  await handle.dispose()
})
