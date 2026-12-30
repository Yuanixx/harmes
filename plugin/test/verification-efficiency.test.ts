import test from "node:test"
import assert from "node:assert/strict"

import { FakeOpenCode } from "./fake-opencode.ts"
import { budgetReserveGate, type TeamState } from "../src/core/runtime.ts"
import type { HarmesInstallOptions } from "../src/install.ts"

async function waitFor(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 2000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function boot(
  options: { memberIDs?: string[]; tokenBudget?: number; maxMessages?: number; installOptions?: HarmesInstallOptions } = {},
) {
  const memberIDs = options.memberIDs ?? ["A", "B"]
  const host = new FakeOpenCode()
  const handle = await host.install({
    finalizationQuietMs: 20,
    finalizationTimeoutMs: 400,
    ...(options.installOptions ?? {}),
  })
  const created = await host.callRpc("create", {
    objective: "verification efficiency",
    acceptance: ["a"],
    constraints: [],
    members: memberIDs.map((id) => ({ id, name: `Member ${id}` })),
    tokenBudget: options.tokenBudget ?? 50_000,
    maxMessages: options.maxMessages ?? 60,
  })
  const teamID = created.teamID as string
  const sid = (memberID: string): string => {
    const member = created.members.find((m: any) => m.id === memberID)
    assert.ok(member, `member ${memberID} must exist`)
    return member.sessionID
  }
  const tool = async (name: string, memberID: string, input: unknown = {}) =>
    host.callTool(`team_${name}`, sid(memberID), input)
  const state = async () => host.callRpc("get", { teamID })
  return {
    host,
    handle,
    teamID,
    A: sid("A"),
    B: memberIDs.includes("B") ? sid("B") : "",
    C: memberIDs.includes("C") ? sid("C") : "",
    sid,
    tool,
    state,
  }
}

function setTotal(host: FakeOpenCode, sessionID: string, total: number): void {
  host.requireSession(sessionID).tokens = { input: total, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
}

function reminderNotices(host: FakeOpenCode, sessionID: string) {
  return host
    .inbox(sessionID)
    .filter((item) => (item.metadata?.harmes as any)?.kind === "notice" && item.text.includes("waiting for verification"))
}

/** Every synthetic delivery becomes a user-side message in the host and therefore a provider request. */
function newSyntheticDeliveries(host: FakeOpenCode, baseline: Map<string, number>): number {
  let added = 0
  for (const [id, session] of host.sessions) added += session.inbox.length - (baseline.get(id) ?? 0)
  return added
}

function inboxBaseline(host: FakeOpenCode): Map<string, number> {
  return new Map([...host.sessions].map(([id, session]) => [id, session.inbox.length]))
}

test("closing_only: budget events, observe, idle wake and tool admission share one decision", async () => {
  const { host, handle, A, B, tool, state } = await boot({ tokenBudget: 1000 })
  try {
    await tool("create_task", "A", { title: "produce work" })
    await tool("create_task", "A", { title: "open work that must not be advertised" })
    await tool("claim", "A", { task: "t1" })
    setTotal(host, A, 825)
    await tool("complete", "A", { task: "t1", summary: "done", evidence: "out.txt" })
    const current = await state()
    const gate = budgetReserveGate(current)
    assert.equal(gate.closingOnly, true)
    assert.equal(gate.newTasksBlocked, true)
    assert.equal(gate.memberMessagesBlocked, true)
    assert.equal(gate.claimsBlocked, true, "t1 is done and waiting for verification")
    assert.deepEqual(gate.pendingVerificationTasks, ["t1"])

    const warning = current.events.find((e: any) => e.type === "budget.warning")
    assert.equal(warning.data.newTasksBlocked, true)
    assert.equal(warning.data.memberMessagesBlocked, true)
    assert.equal(warning.data.claimsBlocked, true)
    assert.equal(warning.data.closingOnly, true)
    assert.match(warning.data.guidance, /New tasks and member messages are blocked/)
    assert.match(warning.data.guidance, /New claims are blocked/)

    const observed = await tool("observe", "A")
    assert.equal(observed.output.view.budget.closingOnly, true)
    assert.equal(observed.output.view.budget.newTasksBlocked, true)
    assert.equal(observed.output.view.budget.memberMessagesBlocked, true)
    assert.equal(observed.output.view.budget.claimsBlocked, true)
    assert.match(observed.content ?? "", /closing_only/)
    assert.equal((await tool("create_task", "A", { title: "blocked" })).output.error.code, "budget_wrap_up")
    assert.equal((await tool("message", "A", { to: "B", text: "blocked" })).output.error.code, "budget_wrap_up")
    assert.equal((await tool("claim", "B", { task: "t2" })).output.error.code, "budget_wrap_up")

    // B goes idle while t2 is still open: the idle wake must not advertise t2 as ready to claim.
    const wakesBefore = host.requireSession(B).wakes
    const inboxBefore = host.inbox(B).length
    host.pushEvent("session.execution.succeeded", { sessionID: B })
    await waitFor(async () => (await state()).members.find((m: any) => m.id === "B").status === "available", "B idle")
    const afterWake = await state()
    assert.equal(
      afterWake.events.some((e: any) => e.type === "member.idle_wake" && e.memberID === "B"),
      false,
      "no idle wake that encourages claiming an unclaimable task",
    )
    assert.equal(host.inbox(B).length, inboxBefore, "no idle wake notice delivered")
    assert.equal(host.requireSession(B).wakes, wakesBefore)
  } finally {
    await handle.dispose()
  }
})

test("dynamic gate: a sliding usage window that frees the reserve reopens closing_only", () => {
  const make = (deltas: number[], tokensObserved: number): TeamState =>
    ({
      schemaVersion: 1,
      id: "team_window",
      goal: { objective: "gate", acceptance: ["a"], constraints: [], version: 1 },
      status: "running",
      members: [
        { id: "A", name: "A", sessionID: "ses_A", role: "teammate", status: "available", joinedAt: 0 },
        { id: "B", name: "B", sessionID: "ses_B", role: "teammate", status: "available", joinedAt: 0 },
      ],
      tasks: [
        { id: "t1", title: "done", status: "done", owner: "A", createdBy: "A", deps: [], createdAt: 0, updatedAt: 0 },
      ],
      messages: [],
      events: [],
      budget: {
        tokenBudget: 200_000,
        tokensObserved,
        messageUnits: 0,
        maxMessages: 60,
        messagesSpent: 0,
        usage: { version: 1, legacyObserved: 0, adoptedAt: 0, recentDeltas: deltas },
      },
      taskSeq: 1,
      messageSeq: 0,
      eventSeq: 0,
      createdAt: 0,
      updatedAt: 0,
    }) as unknown as TeamState

  const tight = budgetReserveGate(make([20_000, 20_000, 20_000], 165_000))
  assert.equal(tight.closingOnly, true)
  assert.equal(tight.newTasksBlocked, true)
  assert.equal(tight.claimsBlocked, true)

  // The large deltas slide out of the 8-sample window; the estimate falls and the gate reopens.
  const reopened = budgetReserveGate(make([1500, 1500, 1500, 1500, 1500, 1500, 1500, 130], 166_690))
  assert.equal(reopened.estimatedTurnTokens, 1329)
  assert.equal(reopened.closingOnly, false)
  assert.equal(reopened.newTasksBlocked, false)
  assert.equal(reopened.memberMessagesBlocked, false)
  assert.equal(reopened.claimsBlocked, false)
})

test("verification reminder: 3 members complete -> exactly one verifier is woken, the other stays autonomous", async () => {
  const { host, handle, A, B, C, tool, state } = await boot({ memberIDs: ["A", "B", "C"] })
  try {
    await tool("create_task", "A", { title: "work" })
    await tool("claim", "A", { task: "t1" })
    const baseline = inboxBaseline(host)
    const wakesB = host.requireSession(B).wakes
    const wakesC = host.requireSession(C).wakes
    const wakesA = host.requireSession(A).wakes

    const completed = await tool("complete", "A", { task: "t1", summary: "done", evidence: "out.txt" })
    assert.equal(completed.output.ok, true)
    assert.match(completed.content ?? "", /Verification reminder scheduled for B/)
    assert.equal(completed.content.includes("Ask a teammate"), false, "no redundant author instruction after scheduled reminder")
    assert.match(completed.content ?? "", /no need to poll/i)
    assert.match(completed.content ?? "", /no other actionable work.*end this turn.*wait for a notification/i)
    assert.doesNotMatch(completed.content ?? "", /team_verify t1/)

    assert.equal(reminderNotices(host, B).length, 1)
    assert.equal(reminderNotices(host, C).length, 0, "second candidate is not reminded")
    assert.equal(host.requireSession(B).wakes, wakesB + 1)
    assert.equal(host.requireSession(C).wakes, wakesC, "C is not woken")
    assert.equal(host.requireSession(A).wakes, wakesA, "author is not woken")
    assert.equal(newSyntheticDeliveries(host, baseline), 1, "provider requests caused by the reminder: exactly 1")

    const current = await state()
    const reminderEvent = current.events.find((e: any) => e.type === "task.verify_reminder" && e.taskID === "t1")
    assert.deepEqual(reminderEvent.data.members, ["B"])
    assert.deepEqual(current.tasks[0].verifyReminder.memberIDs, ["B"])

    // Others remain free to verify autonomously: C was never reminded and still verifies t1.
    const verified = await tool("verify", "C", { task: "t1", evidence: "independent check" })
    assert.equal(verified.output.ok, true)
    await waitFor(async () => (await state()).status === "completed", "completed by non-reminded verifier")
    const final = await state()
    assert.equal(final.reward, 1)
    assert.equal(final.tasks[0].verifiedBy, "C")
  } finally {
    await handle.dispose()
  }
})

test("verification reminder: prefers an available member over a busy member with task context", async () => {
  const { host, handle, A, B, C, tool, state } = await boot({ memberIDs: ["A", "B", "C"] })
  try {
    // B creates t1 (task context) but is busy working; C is available and gets the reminder.
    await tool("create_task", "B", { title: "work with context" })
    await tool("claim", "A", { task: "t1" })
    host.pushEvent("session.execution.started", { sessionID: B })
    await waitFor(async () => (await state()).members.find((m: any) => m.id === "B").status === "working", "B working")
    const baseline = inboxBaseline(host)
    const wakesB = host.requireSession(B).wakes
    await tool("complete", "A", { task: "t1", summary: "fixed sorting", evidence: "out.txt: 5 passed" })
    assert.equal(reminderNotices(host, B).length, 0, "busy member gets no queued reminder when C is available")
    assert.equal(reminderNotices(host, C).length, 1)
    const { text } = reminderNotices(host, C)[0]
    assert.match(text, /by A\b/, "name the submitter, not the task creator")
    assert.match(text, /Summary: fixed sorting/)
    assert.match(text, /Evidence: out\.txt: 5 passed/)
    assert.match(text, /independently[\s\S]*team_verify t1[\s\S]*concrete evidence/i)
    assert.match(text, /team_observe with taskIDs/)
    assert.equal(host.requireSession(B).wakes, wakesB)
    assert.equal(newSyntheticDeliveries(host, baseline), 1, "only C receives one synthetic delivery")
    const current = await state()
    const event = current.events.find((e: any) => e.type === "task.verify_reminder")
    assert.deepEqual(event.data.members, ["C"])
    assert.match(event.data.reason, /available/)
  } finally {
    await handle.dispose()
  }
})

test("team_complete keeps the manual verification instruction only when no reminder could be scheduled", async () => {
  const { host, handle, A, tool, state } = await boot({ memberIDs: ["A"] })
  try {
    await tool("create_task", "A", { title: "solo work" })
    await tool("claim", "A", { task: "t1" })
    const completed = await tool("complete", "A", { task: "t1", summary: "done", evidence: "out.txt" })
    assert.equal(completed.output.ok, true)
    assert.match(completed.content ?? "", /Ask a teammate to run team_verify/)
    assert.equal(completed.content.includes("Verification reminder scheduled"), false)
    assert.match(completed.content ?? "", /no need to poll/i)
    assert.match(completed.content ?? "", /no other actionable work.*end this turn.*wait for a notification/i)
    const current = await state()
    assert.equal(current.tasks[0].verifyReminder, undefined)
  } finally {
    await handle.dispose()
  }
})

test("team_complete lists only other members' done tasks for direct verification", async () => {
  const { host, handle, tool } = await boot({ memberIDs: ["A", "B", "C"] })
  try {
    const titles = ["own work", "already checked", "open", "in progress", "first result", "second result", "last result"]
    for (const title of titles) await tool("create_task", "A", { title })
    const finish = async (member: string, task: string) => {
      assert.equal((await tool("claim", member, { task })).output.ok, true)
      const result = await tool("complete", member, { task, summary: "done" })
      assert.equal(result.output.ok, true)
      return result.content ?? ""
    }
    await finish("A", "t1")
    await finish("B", "t2")
    assert.equal((await tool("verify", "A", { task: "t2", evidence: "checked output" })).output.ok, true)
    assert.equal((await tool("claim", "C", { task: "t4" })).output.ok, true)
    await finish("B", "t5")
    await finish("B", "t6")
    const baseline = inboxBaseline(host)
    const content = await finish("A", "t7")
    assert.deepEqual(content.match(/team_verify t\d+/g)?.sort(), ["team_verify t5", "team_verify t6"])
    assert.doesNotMatch(content, /\bt[1-4]\b|wait for a notification/i)
    assert.equal(newSyntheticDeliveries(host, baseline), 1, "guidance adds no extra delivery")
  } finally {
    await handle.dispose()
  }
})

test("verification reminder: delivery failure transfers to the next candidate", async () => {
  const { host, handle, A, B, C, tool, state } = await boot({ memberIDs: ["A", "B", "C"] })
  try {
    await tool("create_task", "A", { title: "work" })
    await tool("claim", "A", { task: "t1" })
    const baseline = inboxBaseline(host)
    host.failDeliveries.set(B, 1)
    const wakesC = host.requireSession(C).wakes
    await tool("complete", "A", { task: "t1", summary: "done", evidence: "out.txt" })
    assert.equal(reminderNotices(host, B).length, 0, "failed first delivery leaves no reminder for B")
    assert.equal(reminderNotices(host, C).length, 1, "reminder transferred to C")
    assert.equal(host.requireSession(C).wakes, wakesC + 1)
    assert.equal(newSyntheticDeliveries(host, baseline), 1, "only the successful transfer is delivered")
    const current = await state()
    assert.deepEqual(current.tasks[0].verifyReminder.memberIDs, ["C"])
    assert.ok(current.events.some((e: any) => e.type === "task.verify_reminder_failed" && e.data.memberID === "B"))
    const event = current.events.find((e: any) => e.type === "task.verify_reminder")
    assert.deepEqual(event.data.members, ["C"])
    assert.deepEqual(event.data.transferredFrom, ["B"])
  } finally {
    await handle.dispose()
  }
})

test("verification reminder: several pending tasks for the same member are merged into one reminder message", async () => {
  const { host, handle, A, B, tool, state } = await boot({ memberIDs: ["A", "B"] })
  try {
    await tool("create_task", "A", { title: "first work" })
    await tool("create_task", "A", { title: "second work" })
    await tool("claim", "A", { task: "t1" })
    await tool("complete", "A", { task: "t1", summary: "done", evidence: "e1" })
    await tool("claim", "A", { task: "t2" })
    const wakesB = host.requireSession(B).wakes
    await tool("complete", "A", { task: "t2", summary: "done", evidence: "e2" })
    const reminders = reminderNotices(host, B)
    assert.equal(reminders.length, 2, "one reminder per completion turn, not per task")
    const merged = reminders[reminders.length - 1]
    assert.ok(merged.text.includes("team_verify t1") && merged.text.includes("team_verify t2"), merged.text)
    assert.match(merged.text, /Evidence: e1/)
    assert.match(merged.text, /Evidence: e2/)
    assert.equal(host.requireSession(B).wakes, wakesB + 1, "merged reminder wakes once")
    const current = await state()
    assert.deepEqual(current.tasks.find((t: any) => t.id === "t1").verifyReminder.memberIDs, ["B"])
    assert.deepEqual(current.tasks.find((t: any) => t.id === "t2").verifyReminder.memberIDs, ["B"])
    const event = current.events.find((e: any) => e.type === "task.verify_reminder" && e.taskID === "t2")
    assert.deepEqual(event.data.mergedTaskIDs, ["t1", "t2"])
  } finally {
    await handle.dispose()
  }
})

test("verification reminder: bound merged excerpts, keep all IDs and leave full evidence retrievable", async () => {
  const { host, handle, B, tool } = await boot()
  try {
    const ids = Array.from({ length: 8 }, (_, i) => `t${i + 1}`)
    for (const id of ids) await tool("create_task", "A", { title: `work ${id}` })
    const message = await tool("message", "A", { to: "B", text: "unrelated body", refs: ["t1"] })
    assert.equal(message.output.ok, true)
    const summary = `sort fixed ${"x".repeat(4000)} summary tail`
    const evidence = (id: string) => `${id} results.txt: 5 passed ${"y".repeat(8000)} evidence tail`
    const baseline = inboxBaseline(host)
    for (const task of ids) {
      await tool("claim", "A", { task })
      const result = await tool("complete", "A", { task, summary, evidence: evidence(task) })
      assert.equal(result.output.ok, true)
    }
    const notices = reminderNotices(host, B)
    assert.equal(newSyntheticDeliveries(host, baseline), ids.length)
    assert.equal(notices.length, ids.length)
    for (const [index, { text }] of notices.entries()) {
      assert.ok(text.length < 1600, `reminder grew to ${text.length} characters`)
      assert.match(text, /sort fixed x+…/)
      assert.ok(text.includes(`${ids[index]} results.txt: 5 passed`), "include the just-completed task's evidence")
      assert.match(text, /results\.txt: 5 passed y+…/)
      assert.doesNotMatch(text, /summary tail|evidence tail|unrelated body/)
    }
    const merged = notices[notices.length - 1].text
    for (const id of ids) assert.ok(merged.includes(`team_verify ${id}`), `missing ${id}`)
    assert.match(merged, /team_observe with taskIDs/)
    const original = await tool("observe", "B", { taskIDs: ["t1"] })
    assert.ok(original.content?.includes(summary) && original.content.includes(evidence("t1")))
  } finally {
    await handle.dispose()
  }
})

test("closing budget regression (fake host): 165000/200000 wraps up in 3 requests without budget notices or late usage", async () => {
  const { host, handle, A, B, tool, state } = await boot({ memberIDs: ["A", "B"], tokenBudget: 200_000 })
  try {
    await tool("create_task", "A", { title: "t1 work" })
    await tool("claim", "A", { task: "t1" })
    const baseline = inboxBaseline(host)
    // Request 1: A completes (request itself consumed 10,000 tokens -> 175,000 observed).
    setTotal(host, A, 175_000)
    const completed = await tool("complete", "A", { task: "t1", summary: "5", evidence: "2+3=5" })
    assert.equal(completed.output.ok, true)
    assert.match(completed.content ?? "", /\[Harmes budget\] Budget warning/)
    assert.equal(reminderNotices(host, B).length, 1)
    // Request 2: A's natural continuation after the tool result (10,000 tokens -> 185,000).
    setTotal(host, A, 185_000)
    const continuation = await tool("set_intent", "A", { text: "closing" })
    assert.equal(continuation.output.ok, true)
    assert.match(continuation.content ?? "", /\[Harmes budget\]/)
    // Request 3: B verifies on the reminder (its session consumed 10,000 -> team total 195,000).
    setTotal(host, B, 10_000)
    const verified = await tool("verify", "B", { task: "t1", evidence: "checked 3+2=5" })
    assert.equal(verified.output.ok, true)
    await waitFor(async () => (await state()).status === "completed", "completed at 195000")
    const final = await state()
    assert.equal(final.budget.tokensObserved, 195_000)
    assert.equal(final.reward, 1)
    assert.equal(final.tasks[0].status, "verified")
    assert.equal(final.tasks[0].verifiedBy, "B")
    assert.equal(final.usageIntegrity.integrity.lateUsageDetected, false)
    assert.equal(final.usageIntegrity.integrity.experimentValid, true)
    assert.equal(final.usageIntegrity.lifetimeUsage.lateTokens, 0)
    assert.equal(host.inbox(A).some((item) => item.text.includes("Budget warning")), false)
    assert.equal(host.inbox(B).some((item) => item.text.includes("Budget warning")), false)
    assert.equal(newSyntheticDeliveries(host, baseline), 1, "only the single verification reminder triggers a provider request")
  } finally {
    await handle.dispose()
  }
})
