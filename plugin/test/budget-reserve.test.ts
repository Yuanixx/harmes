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

async function boot(options: { tokenBudget?: number; maxMessages?: number; installOptions?: HarmesInstallOptions } = {}) {
  const host = new FakeOpenCode()
  const handle = await host.install({
    finalizationQuietMs: 20,
    finalizationTimeoutMs: 400,
    ...(options.installOptions ?? {}),
  })
  const created = await host.callRpc("create", {
    objective: "budget reserve closing-only",
    acceptance: ["a"],
    constraints: ["no external APIs"],
    members: [
      { id: "A", name: "Agent A" },
      { id: "B", name: "Agent B" },
    ],
    tokenBudget: options.tokenBudget ?? 10_000,
    maxMessages: options.maxMessages ?? 60,
  })
  const teamID = created.teamID as string
  const sid = (memberID: string): string => {
    const member = created.members.find((m: any) => m.id === memberID)
    assert.ok(member, `member ${memberID} must exist`)
    return member.sessionID
  }
  const A = sid("A")
  const B = sid("B")
  const tool = async (name: string, memberID: string, input: unknown = {}) =>
    host.callTool(`team_${name}`, sid(memberID), input)
  const state = async () => host.callRpc("get", { teamID })
  return { host, handle, teamID, A, B, sid, tool, state }
}

function setTotal(host: FakeOpenCode, sessionID: string, total: number): void {
  host.requireSession(sessionID).tokens = {
    input: total,
    output: 0,
    reasoning: 0,
    cache: { read: 0, write: 0 },
  }
}

function makeGateState(input: {
  status?: TeamState["status"]
  tokenBudget?: number
  tokensObserved?: number
  deltas?: number[]
  members?: Array<{ id: string; status?: string }>
  tasks?: Array<{ id: string; status?: string; owner?: string }>
}): TeamState {
  const members = (input.members ?? [{ id: "A" }, { id: "B" }]).map((m) => ({
    id: m.id,
    name: m.id,
    sessionID: `ses_${m.id}`,
    role: "teammate",
    status: m.status ?? "available",
    joinedAt: 0,
  }))
  const tasks = (input.tasks ?? []).map((task) => ({
    id: task.id,
    title: `task ${task.id}`,
    status: task.status ?? "open",
    ...(task.owner ? { owner: task.owner } : {}),
    createdBy: task.owner ?? "A",
    deps: [],
    createdAt: 0,
    updatedAt: 0,
  }))
  const tokenBudget = input.tokenBudget ?? 1000
  const tokensObserved = input.tokensObserved ?? 0
  return {
    schemaVersion: 1,
    id: "team_gate",
    goal: { objective: "gate", acceptance: ["a"], constraints: [], version: 1 },
    status: input.status ?? "running",
    members,
    tasks,
    messages: [],
    events: [],
    budget: {
      tokenBudget,
      tokensObserved,
      messageUnits: 0,
      maxMessages: 60,
      messagesSpent: 0,
      ...(input.deltas !== undefined
        ? { usage: { version: 1, legacyObserved: 0, adoptedAt: 0, recentDeltas: input.deltas } }
        : {}),
    },
    taskSeq: tasks.length,
    messageSeq: 0,
    eventSeq: 0,
    createdAt: 0,
    updatedAt: 0,
  } as unknown as TeamState
}

test("budgetReserveGate: no history never fabricates a reserve; sufficient budget stays open", () => {
  const noHistory = budgetReserveGate(
    makeGateState({ tokensObserved: 500, tasks: [{ id: "t1", status: "done", owner: "A" }] }),
  )
  assert.equal(noHistory.closingOnly, false)
  assert.equal(noHistory.mode, "open")
  assert.equal(noHistory.reason, undefined)
  assert.equal(noHistory.estimatedTurnTokens, 0)
  assert.equal(noHistory.verificationReserve, 0)
  assert.deepEqual(noHistory.pendingVerificationTasks, ["t1"])

  const sufficient = budgetReserveGate(
    makeGateState({
      tokenBudget: 10_000,
      tokensObserved: 1000,
      deltas: [100],
      tasks: [{ id: "t1", status: "done", owner: "A" }],
    }),
  )
  assert.equal(sufficient.closingOnly, false)
  assert.equal(sufficient.reason, undefined)
  assert.equal(sufficient.estimatedTurnTokens, 100)
  assert.equal(sufficient.verificationReserve, 100)
  assert.deepEqual(sufficient.pendingVerificationTasks, ["t1"])
})

test("budgetReserveGate: pending verifications plus insufficient remaining enter closing_only", () => {
  // 3 done tasks * 100 estimated turn = 300 reserve > 250 remaining; pressure is only warning and
  // the generic reservation is NOT tight, so this exercises the dedicated verification reserve.
  const gate = budgetReserveGate(
    makeGateState({
      tokenBudget: 1000,
      tokensObserved: 750,
      deltas: [100],
      tasks: [
        { id: "t1", status: "done", owner: "A" },
        { id: "t2", status: "done", owner: "A" },
        { id: "t3", status: "done", owner: "A" },
      ],
    }),
  )
  assert.equal(gate.closingOnly, true)
  assert.equal(gate.mode, "closing_only")
  assert.equal(gate.reason, "verification_reserve")
  assert.deepEqual(gate.pendingVerificationTasks, ["t1", "t2", "t3"])
  assert.equal(gate.verificationReserve, 300)
  assert.equal(gate.remainingTokens, 250)
})

test("budgetReserveGate: single member or no available non-author verifier does not reserve done tasks", () => {
  const solo = budgetReserveGate(
    makeGateState({
      tokenBudget: 1000,
      tokensObserved: 750,
      deltas: [100],
      members: [{ id: "A" }],
      tasks: [{ id: "t1", status: "done", owner: "A" }],
    }),
  )
  assert.equal(solo.closingOnly, false)
  assert.deepEqual(solo.pendingVerificationTasks, [])
  assert.equal(solo.verificationReserve, 0)

  const noVerifier = budgetReserveGate(
    makeGateState({
      tokenBudget: 1000,
      tokensObserved: 750,
      deltas: [100],
      members: [{ id: "A", status: "available" }, { id: "B", status: "offline" }],
      tasks: [{ id: "t1", status: "done", owner: "A" }],
    }),
  )
  assert.equal(noVerifier.closingOnly, false)
  assert.deepEqual(noVerifier.pendingVerificationTasks, [])
  assert.equal(noVerifier.verificationReserve, 0)
})

test("budgetReserveGate: tight phase and critical pressure enter closing_only", () => {
  const tight = budgetReserveGate(
    makeGateState({
      tokenBudget: 1000,
      tokensObserved: 900,
      deltas: [500],
      tasks: [{ id: "t1", status: "claimed", owner: "A" }],
    }),
  )
  assert.equal(tight.closingOnly, true)
  assert.equal(tight.reason, "budget_tight")

  const critical = budgetReserveGate(
    makeGateState({ tokenBudget: 1000, tokensObserved: 960, deltas: [100] }),
  )
  assert.equal(critical.closingOnly, true)
  assert.equal(critical.reason, "budget_critical")
})

test("closing_only blocks new work with no side effects while closing actions stay allowed", async () => {
  const { host, handle, A, B, tool, state } = await boot({ tokenBudget: 1000 })
  try {
    assert.equal((await tool("create_task", "A", { title: "main work" })).output.ok, true)
    assert.equal((await tool("create_task", "A", { title: "second work" })).output.ok, true)
    assert.equal((await tool("create_task", "A", { title: "duplicate work" })).output.ok, true)
    assert.equal((await tool("claim", "A", { task: "t1" })).output.ok, true)
    assert.equal((await tool("complete", "A", { task: "t1", summary: "done", evidence: "out.txt" })).output.ok, true)

    setTotal(host, A, 900)
    const observed = await tool("observe", "A")
    assert.equal(observed.output.ok, true)
    const view = observed.output.view
    assert.equal(view.status, "running")
    assert.equal(view.budget.tokensObserved, 900)
    assert.equal(view.budget.closingOnly, true)
    assert.ok((observed.content ?? "").includes("closing_only"))
    assert.equal(budgetReserveGate(await state()).closingOnly, true)

    const before = await state()
    const created = await tool("create_task", "B", { title: "blocked work" })
    assert.equal(created.output.error.code, "budget_wrap_up")

    const inboxBBefore = host.inbox(B).length
    const message = await tool("message", "A", { to: "B", text: "blocked chatter" })
    assert.equal(message.output.error.code, "budget_wrap_up")

    const claim = await tool("claim", "B", { task: "t2" })
    assert.equal(claim.output.error.code, "budget_wrap_up")

    const afterBlocked = await state()
    assert.equal(afterBlocked.tasks.length, before.tasks.length, "blocked create_task adds no task")
    assert.equal(afterBlocked.tasks.find((t: any) => t.id === "t2").status, "open", "blocked claim changes no task")
    assert.equal(afterBlocked.messages.length, before.messages.length, "blocked message stores no message")
    assert.equal(afterBlocked.budget.messagesSpent, before.budget.messagesSpent, "blocked message is not charged")
    assert.equal(host.inbox(B).length, inboxBBefore, "blocked message leaves no inbox item")

    // complete/verify/release/merge/cancel are closing actions and are never blocked by the reserve.
    assert.equal((await tool("verify", "B", { task: "t1", evidence: "checked out.txt" })).output.ok, true)
    // No done task waits for verification any more: claim is allowed even while closing_only stays true.
    assert.equal(budgetReserveGate(await state()).closingOnly, true, "tight/critical gate remains closing_only")
    assert.equal((await tool("claim", "B", { task: "t2" })).output.ok, true)
    assert.equal((await tool("release", "B", { task: "t2", reason: "hand back" })).output.ok, true)
    assert.equal(
      (await tool("merge_task", "A", { task: "t3", into: "t2", reason: "duplicate", evidence: "t2 covers t3" })).output.ok,
      true,
    )
    assert.equal(
      (await tool("cancel_task", "A", { task: "t2", reason: "no longer needed", evidence: "merged work retired" })).output.ok,
      true,
    )
  } finally {
    await handle.dispose()
  }
})

test("critical pressure still allows claim when no done task awaits verification", async () => {
  const { host, handle, A, B, tool, state } = await boot({ tokenBudget: 1000 })
  try {
    await tool("create_task", "A", { title: "work" })
    setTotal(host, A, 960)
    const observed = await tool("observe", "A")
    assert.equal(observed.output.view.budget.pressure, "critical")
    assert.equal(observed.output.view.budget.closingOnly, true)
    assert.equal((await tool("claim", "B", { task: "t1" })).output.ok, true)
    assert.equal((await tool("complete", "B", { task: "t1", summary: "done", evidence: "e" })).output.ok, true)
    assert.equal((await tool("verify", "A", { task: "t1", evidence: "checked" })).output.ok, true)
    await waitFor(async () => (await state()).status === "completed", "completed at critical pressure")
    const current = await state()
    assert.equal(current.reward, 1)
  } finally {
    await handle.dispose()
  }
})

test("verification reminder: one compact notice to the idle non-author, no duplicate, author not woken", async () => {
  const { host, handle, teamID, A, B, tool, state } = await boot({ tokenBudget: 10_000 })
  try {
    await tool("create_task", "A", { title: "produce work" })
    await tool("claim", "A", { task: "t1" })
    const wakesA = host.requireSession(A).wakes
    const wakesB = host.requireSession(B).wakes
    await tool("complete", "A", { task: "t1", summary: "done", evidence: "out.txt" })

    const remindersB = () =>
      host
        .inbox(B)
        .filter((item) => (item.metadata?.harmes as any)?.kind === "notice" && item.text.includes("team_verify t1"))
    assert.equal(remindersB().length, 1)
    const reminder = remindersB()[0]
    assert.equal((reminder.metadata?.harmes as any).taskID, "t1")
    assert.ok(reminder.text.includes("waiting for verification"))
    assert.ok(reminder.text.includes("do not start new tasks"))
    assert.equal(host.requireSession(B).wakes, wakesB + 1, "idle non-author member is woken once")
    assert.equal(host.requireSession(A).wakes, wakesA, "author is not woken by the reminder")
    assert.equal(host.inbox(A).some((item) => item.text.includes("team_verify t1")), false, "author gets no reminder")
    assert.ok((await state()).events.some((event: any) => event.type === "task.verify_reminder" && event.taskID === "t1"))

    // Re-observing and repeating complete does not send another reminder.
    await tool("observe", "A")
    await tool("observe", "B")
    const duplicate = await tool("complete", "A", { task: "t1", summary: "again", evidence: "e" })
    assert.equal(duplicate.output.error.code, "not_owner")
    assert.equal(remindersB().length, 1)

    const persisted = await state()
    const task = persisted.tasks.find((t: any) => t.id === "t1")
    assert.equal(task.verifyReminder.signature, `verify:t1:${task.updatedAt}`)
    assert.deepEqual(task.verifyReminder.memberIDs, ["B"])

    // Restarting on the same storage/sessions does not replay the reminder.
    const host2 = new FakeOpenCode()
    host.copyStorageInto(host2)
    host.copySessionsInto(host2)
    const handle2 = await host2.install({ finalizationQuietMs: 20, finalizationTimeoutMs: 400 })
    try {
      await new Promise((resolve) => setTimeout(resolve, 30))
      const remindersAfterRestart = host2
        .inbox(B)
        .filter((item) => (item.metadata?.harmes as any)?.kind === "notice" && item.text.includes("team_verify t1"))
      assert.equal(remindersAfterRestart.length, 1)
      assert.equal(host2.requireSession(B).wakes, host.requireSession(B).wakes, "restart does not wake again")
      assert.equal(host2.requireSession(A).wakes, host.requireSession(A).wakes)
      assert.equal((await host2.callRpc("get", { teamID })).status, "running")
    } finally {
      await handle2.dispose()
    }
  } finally {
    await handle.dispose()
  }
})

test("verification reminder: a working verifier gets inbox notice with resume:false and no extra wake", async () => {
  const { host, handle, A, B, tool, state } = await boot({ tokenBudget: 10_000 })
  try {
    await tool("create_task", "A", { title: "work" })
    await tool("claim", "A", { task: "t1" })
    host.pushEvent("session.execution.started", { sessionID: B })
    await waitFor(
      async () => (await state()).members.find((m: any) => m.id === "B").status === "working",
      "B working",
    )
    const wakesB = host.requireSession(B).wakes
    await tool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
    const reminder = host
      .inbox(B)
      .find((item) => (item.metadata?.harmes as any)?.kind === "notice" && item.text.includes("team_verify t1"))
    assert.ok(reminder, "working member still receives the reminder in its inbox")
    assert.equal(host.requireSession(B).wakes, wakesB, "working member is not woken by the reminder")
  } finally {
    await handle.dispose()
  }
})

test("verification reminder: single-member and no-available-verifier teams send nothing", async () => {
  const soloHost = new FakeOpenCode()
  const soloHandle = await soloHost.install({ finalizationQuietMs: 20, finalizationTimeoutMs: 400 })
  try {
    soloHost.createUserSession({ id: "ses_solo" })
    const created = await soloHandle.runtime.createTeam({
      goal: { objective: "solo", acceptance: ["a"], constraints: [] },
      members: [{ id: "A", name: "Ada", sessionID: "ses_solo" }],
      tokenBudget: 10_000,
      maxMessages: 20,
    })
    await soloHandle.runtime.addTask(created.id, "A", { title: "solo work" })
    await soloHandle.runtime.claim(created.id, "A", "t1")
    const wakes = soloHost.requireSession("ses_solo").wakes
    const inboxBefore = soloHost.inbox("ses_solo").length
    await soloHandle.runtime.complete(created.id, "A", { taskID: "t1", summary: "done", evidence: "e" })
    assert.equal(soloHost.inbox("ses_solo").length, inboxBefore, "single member gets no reminder")
    assert.equal(soloHost.inbox("ses_solo").some((item) => item.text.includes("team_verify t1")), false)
    assert.equal(soloHost.requireSession("ses_solo").wakes, wakes)
    assert.equal((await soloHandle.runtime.get(created.id)).tasks[0].verifyReminder, undefined)
  } finally {
    await soloHandle.dispose()
  }

  const { host, handle, A, B, tool, state } = await boot({ tokenBudget: 10_000 })
  try {
    await tool("create_task", "A", { title: "work" })
    await tool("claim", "A", { task: "t1" })
    host.pushEvent("session.deleted", { sessionID: B })
    await waitFor(
      async () => (await state()).members.find((m: any) => m.id === "B").status === "offline",
      "B offline",
    )
    const inboxB = host.inbox(B).length
    const wakesA = host.requireSession(A).wakes
    await tool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
    assert.equal(host.inbox(B).length, inboxB, "offline verifier gets no reminder")
    assert.equal(host.requireSession(A).wakes, wakesA, "author is not woken")
    assert.equal((await state()).tasks[0].verifyReminder, undefined)
  } finally {
    await handle.dispose()
  }
})

test("verification reminder: critical budget still wakes the idle verifier for the closing verification", async () => {
  const { host, handle, A, B, tool, state } = await boot({ tokenBudget: 1000 })
  try {
    await tool("create_task", "A", { title: "work" })
    await tool("claim", "A", { task: "t1" })
    setTotal(host, A, 960)
    const observed = await tool("observe", "A")
    assert.equal(observed.output.view.budget.pressure, "critical")
    const wakesB = host.requireSession(B).wakes
    assert.equal((await tool("complete", "A", { task: "t1", summary: "done", evidence: "e" })).output.ok, true)
    const reminder = host
      .inbox(B)
      .find((item) => (item.metadata?.harmes as any)?.kind === "notice" && item.text.includes("team_verify t1"))
    assert.ok(reminder, "critical budget still delivers the verification reminder")
    assert.equal(host.requireSession(B).wakes, wakesB + 1, "idle verifier is woken once for verification")
    assert.equal((await tool("verify", "B", { task: "t1", evidence: "checked" })).output.ok, true)
    await waitFor(async () => (await state()).status === "completed", "completed after critical verification")
    const current = await state()
    assert.equal(current.reward, 1)
  } finally {
    await handle.dispose()
  }
})

test("budget pressure keeps events and tool/observe visibility without synthetic notices or wakes", async () => {
  const { host, handle, A, B, tool, state } = await boot({ tokenBudget: 1000 })
  try {
    const wakesA = host.requireSession(A).wakes
    const wakesB = host.requireSession(B).wakes
    const inboxA = host.inbox(A).length
    const inboxB = host.inbox(B).length
    setTotal(host, A, 760)
    let observed = await tool("observe", "A")
    assert.equal(observed.output.view.budget.pressure, "warning")
    assert.equal(observed.output.view.budget.newTasksBlocked, false)
    assert.equal(observed.output.view.budget.memberMessagesBlocked, false)
    assert.match(observed.content ?? "", /Budget warning: prioritize closing/)
    assert.equal(host.inbox(A).length, inboxA, "no synthetic budget notice for A")
    assert.equal(host.inbox(B).length, inboxB, "no synthetic budget notice for B")
    assert.equal(host.requireSession(A).wakes, wakesA, "warning does not wake A")
    assert.equal(host.requireSession(B).wakes, wakesB, "warning does not wake B")
    let current = await state()
    const warningEvents = current.events.filter((e: any) => e.type === "budget.warning")
    assert.equal(warningEvents.length, 1)
    assert.equal(warningEvents[0].data.newTasksBlocked, false)
    assert.equal(warningEvents[0].data.memberMessagesBlocked, false)
    assert.match(warningEvents[0].data.guidance, /Prioritize closing/)
    assert.equal(current.events.filter((e: any) => e.type === "budget.critical").length, 0)

    // The same guidance rides along with an ordinary tool result (next natural model request).
    const intent = await tool("set_intent", "A", { text: "closing work" })
    assert.equal(intent.output.ok, true)
    assert.match(intent.content ?? "", /\[Harmes budget\] Budget warning/)
    assert.equal(host.inbox(A).length, inboxA, "tool-result guidance adds no inbox item")

    setTotal(host, A, 960)
    observed = await tool("observe", "A")
    assert.equal(observed.output.view.budget.pressure, "critical")
    assert.equal(observed.output.view.budget.newTasksBlocked, true)
    assert.equal(observed.output.view.budget.memberMessagesBlocked, true)
    assert.match(observed.content ?? "", /Budget critical: new tasks and member messages are blocked/)
    assert.equal(host.inbox(A).length, inboxA, "critical adds no synthetic budget notice for A")
    assert.equal(host.inbox(B).length, inboxB, "critical adds no synthetic budget notice for B")
    assert.equal(host.requireSession(A).wakes, wakesA, "critical does not wake A")
    assert.equal(host.requireSession(B).wakes, wakesB, "critical does not wake B")
    current = await state()
    const criticalEvents = current.events.filter((e: any) => e.type === "budget.critical")
    assert.equal(criticalEvents.length, 1)
    assert.equal(criticalEvents[0].data.newTasksBlocked, true)
    assert.equal(criticalEvents[0].data.memberMessagesBlocked, true)
    assert.match(criticalEvents[0].data.guidance, /New tasks are blocked/)
    assert.equal(current.events.filter((e: any) => e.type === "budget.warning").length, 1)
  } finally {
    await handle.dispose()
  }
})

test("boundary: verify still succeeds at observed == tokenBudget; above it exhausts with reward 0", async () => {
  const exact = await boot({ tokenBudget: 1000 })
  try {
    await exact.tool("create_task", "A", { title: "work" })
    await exact.tool("claim", "A", { task: "t1" })
    await exact.tool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
    setTotal(exact.host, exact.A, 1000)
    const observed = await exact.tool("observe", "A")
    assert.equal(observed.output.view.status, "running")
    assert.equal(observed.output.view.budget.tokensObserved, 1000)
    assert.equal((await exact.tool("verify", "B", { task: "t1", evidence: "checked" })).output.ok, true)
    await waitFor(async () => (await exact.state()).status === "completed", "exact-budget completion")
    const current = await exact.state()
    assert.equal(current.reward, 1)
    assert.equal(current.outcome.budget.observed, 1000)
    assert.equal(current.outcome.budget.compliance, "compliant")
    assert.equal(current.outcome.budget.overrun, 0)
  } finally {
    await exact.handle.dispose()
  }

  const over = await boot({ tokenBudget: 1000 })
  try {
    await over.tool("create_task", "A", { title: "work" })
    setTotal(over.host, over.A, 1001)
    const observed = await over.tool("observe", "A")
    assert.equal(observed.output.view.status, "budget_exhausted")
    const current = await over.state()
    assert.equal(current.status, "budget_exhausted")
    assert.equal(current.reward, 0)
    assert.equal(current.budget.tokensObserved, 1001)
    assert.equal(current.events.filter((e: any) => e.type === "budget.exhausted").length, 1)
  } finally {
    await over.handle.dispose()
  }
})

test("terminal late usage only records lifetime and never mutates snapshot, reward or reserve gate", async () => {
  const { host, handle, A, B, tool, state } = await boot({ tokenBudget: 1000 })
  try {
    await tool("create_task", "A", { title: "work" })
    await tool("claim", "A", { task: "t1" })
    await tool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
    setTotal(host, A, 800)
    await tool("observe", "A")
    assert.equal((await tool("verify", "B", { task: "t1", evidence: "checked" })).output.ok, true)
    await waitFor(async () => (await state()).status === "completed", "completed settlement")
    const settled = await state()
    assert.equal(settled.reward, 1)
    const snapshot = (current: any) =>
      JSON.stringify({
        status: current.status,
        reward: current.reward,
        outcome: current.outcome,
        budget: {
          tokenBudget: current.budget.tokenBudget,
          tokensObserved: current.budget.tokensObserved,
          messageUnits: current.budget.messageUnits,
          maxMessages: current.budget.maxMessages,
          messagesSpent: current.budget.messagesSpent,
          wrapUpWarned: current.budget.wrapUpWarned,
          recentDeltas: current.budget.usage?.recentDeltas,
        },
        taskReminder: current.tasks[0].verifyReminder,
        gate: budgetReserveGate(current),
      })
    const before = snapshot(settled)

    host.requireSession(A).tokens = { input: 1300, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    host.pushEvent("session.usage.updated", {
      sessionID: A,
      tokens: { input: 1300, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })
    await waitFor(
      async () => (await state()).usageIntegrity?.lifetimeUsage?.tokens === 1300,
      "late usage recorded",
    )
    const late = await state()
    assert.equal(snapshot(late), before, "terminal snapshot, reward, reservation and reminder stay unchanged")
    assert.equal(late.budget.tokensObserved, 800)
    assert.equal(late.usageIntegrity.settlementSnapshot.tokens, 800)
    assert.equal(late.usageIntegrity.lifetimeUsage.tokens, 1300)
    assert.equal(late.usageIntegrity.lifetimeUsage.lateTokens, 500)
    assert.equal(late.usageIntegrity.lifetimeUsage.lateEventCount, 1)
    assert.ok(late.events.some((event: any) => event.type === "usage.late_detected"))
  } finally {
    await handle.dispose()
  }
})
