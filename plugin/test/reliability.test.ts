import test from "node:test"
import assert from "node:assert/strict"

import { FakeOpenCode } from "./fake-opencode.ts"
import type { HarmesInstallOptions } from "../src/install.ts"

const GOAL_TEXT = "Finish and verify the deliverable"
const ACCEPTANCE = ["answers verified", "evidence stored"]

async function drain(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

async function waitFor(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 2500): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function boot(
  options: {
    tokenBudget?: number
    maxMessages?: number
    installOptions?: HarmesInstallOptions
    manager?: boolean
  } = {},
) {
  const host = new FakeOpenCode()
  const handle = await host.install({
    finalizationQuietMs: 20,
    finalizationTimeoutMs: 400,
    ...(options.installOptions ?? {}),
  })
  let teamID: string
  let A: string
  let B: string
  let managerID: string | undefined
  if (options.manager) {
    const manager = host.createUserSession({ agent: "build" })
    managerID = manager.id
    const created = await host.callTool("team_create", manager.id, {
      objective: GOAL_TEXT,
      acceptance: ACCEPTANCE,
      constraints: ["no external APIs"],
      members: 2,
      tokenBudget: options.tokenBudget ?? 20_000,
      maxMessages: options.maxMessages ?? 60,
    })
    assert.equal(created.output.ok, true)
    teamID = created.output.teamID
    A = created.output.members.find((m: any) => m.id === "A").sessionID
    B = created.output.members.find((m: any) => m.id === "B").sessionID
  } else {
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
    teamID = created.teamID
    A = created.members.find((m: any) => m.id === "A").sessionID
    B = created.members.find((m: any) => m.id === "B").sessionID
  }
  const tool = async (name: string, sessionID: string, input: unknown = {}) =>
    host.callTool(name.startsWith("team_") ? name : `team_${name}`, sessionID, input)
  const byMember = (memberID: string) => (memberID === "A" ? A : B)
  const memberTool = async (name: string, memberID: string, input: unknown = {}) => tool(name, byMember(memberID), input)
  const state = async () => host.callRpc("get", { teamID })
  return { host, handle, teamID, A, B, managerID, tool, memberTool, state }
}

function setTotal(host: FakeOpenCode, sessionID: string, total: number): void {
  host.requireSession(sessionID).tokens = {
    input: total,
    output: 0,
    reasoning: 0,
    cache: { read: 0, write: 0 },
  }
}

test("Reliability L2: production 1000ms quiet + real 30/1580/2242/3107ms gaps never settles early and detects overrun", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 })
  const start = Date.now()
  const { host, handle, teamID, A, B, memberTool, state } = await boot({
    tokenBudget: 200_000,
    installOptions: { finalizationQuietMs: 1000, finalizationTimeoutMs: 10_000 },
  })
  const advanceTo = async (target: number) => {
    const delta = target - Date.now()
    if (delta > 0) t.mock.timers.tick(delta)
    await drain()
  }
  try {
    await memberTool("create_task", "A", { title: "solve and prove" })
    await memberTool("claim", "A", { task: "t1" })
    await memberTool("complete", "A", { task: "t1", summary: "answer", evidence: "proof" })

    setTotal(host, A, 100_000)
    setTotal(host, B, 74_950)
    await memberTool("observe", "A")
    assert.equal((await state()).budget.tokensObserved, 174_950)

    const verified = await memberTool("verify", "B", { task: "t1", evidence: "independent proof check" })
    assert.equal(verified.output.ok, true)
    await drain()
    let current = await state()
    assert.equal(current.status, "finalizing")
    assert.equal(current.reward, undefined)

    const pushTarget = async (absoluteMs: number, target: number) => {
      await advanceTo(start + absoluteMs)
      setTotal(host, A, target - 74_950)
      host.pushEvent("session.usage.updated", {
        sessionID: A,
        tokens: { input: target - 74_950, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      await drain()
      return state()
    }

    current = await pushTarget(30, 190_319)
    assert.equal(current.status, "finalizing")
    assert.equal(current.budget.tokensObserved, 190_319)

    // The old implementation finalized here (~1030ms) because the quiet window elapsed before the
    // next real usage event at 1580ms. It must still be finalizing now.
    await advanceTo(start + 1030)
    current = await state()
    assert.equal(current.status, "finalizing", "must not settle or grant reward at 1030ms")
    assert.equal(current.reward, undefined)
    assert.equal(current.outcome, undefined)

    current = await pushTarget(1580, 206_341)
    assert.equal(current.status, "finalizing", "1580ms usage arrives before settlement")
    assert.equal(current.budget.tokensObserved, 206_341)

    current = await pushTarget(2242, 221_933)
    assert.equal(current.status, "finalizing")
    assert.equal(current.budget.tokensObserved, 221_933)

    current = await pushTarget(3107, 238_074)
    assert.equal(current.status, "finalizing")
    assert.equal(current.budget.tokensObserved, 238_074)

    // Advance in small deterministic steps so cascaded timers can run to completion under virtual time.
    for (let step = 0; step < 60 && (await state()).status === "finalizing"; step++) {
      await advanceTo(Date.now() + 100)
    }
    current = await state()
    assert.equal(current.status, "budget_exhausted")
    assert.equal(current.reward, 0)
    assert.equal(current.outcome.reward, 0)
    assert.equal(current.outcome.collaboration.completed, true)
    assert.equal(current.outcome.budget.compliance, "exceeded")
    assert.equal(current.outcome.budget.observed, 238_074)
    assert.equal(current.outcome.budget.overrun, 38_074)
    assert.equal(current.outcome.settlement.assurance, "best_effort")
    assert.equal(current.outcome.settlement.executionStopped, true)
    assert.equal(current.outcome.settlement.usageConfirmed, true)
    assert.equal(current.outcome.settlement.usageStable, true)
    assert.equal(current.events.filter((e: any) => e.type === "team.completed").length, 0)
    assert.ok(current.settlement.attempts >= 2, "settlement must re-check usage instead of trusting one quiet read")
  } finally {
    await handle.dispose()
  }
})

test("Reliability: late usage after a terminal state keeps the settlement snapshot immutable and records lifetime integrity", async () => {
  const { host, handle, teamID, A, B, memberTool, state } = await boot({ tokenBudget: 1000 })
  await memberTool("create_task", "A", { title: "work" })
  await memberTool("claim", "A", { task: "t1" })
  await memberTool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
  setTotal(host, A, 800)
  await memberTool("observe", "A")
  await memberTool("verify", "B", { task: "t1", evidence: "checked" })
  await waitFor(async () => (await state()).status === "completed", "completed settlement")
  const settled = await state()
  assert.equal(settled.reward, 1)
  assert.equal(settled.outcome.budget.observed, 800)
  assert.equal(settled.outcome.budget.compliance, "compliant")

  // A late in-flight usage event arrives after the terminal snapshot.
  host.requireSession(A).tokens = { input: 1300, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  host.pushEvent("session.usage.updated", {
    sessionID: A,
    tokens: { input: 1300, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  })
  await waitFor(async () => (await state()).usageIntegrity?.lifetimeUsage?.tokens === 1300, "late usage recorded")
  const late = await state()
  assert.equal(late.status, "completed")
  assert.equal(late.reward, 1)
  assert.equal(late.outcome.budget.observed, 800, "settlement snapshot is immutable")
  assert.equal(late.budget.tokensObserved, 800, "frozen ledger snapshot is preserved")
  assert.deepEqual(late.usageIntegrity.settlementSnapshot, {
    tokens: 800,
    budget: 1000,
    reward: 1,
    status: "completed",
    settledAt: late.outcome.decidedAt,
  })
  assert.equal(late.usageIntegrity.lifetimeUsage.tokens, 1300)
  assert.equal(late.usageIntegrity.lifetimeUsage.lateTokens, 500)
  assert.equal(late.usageIntegrity.lifetimeUsage.lateEventCount, 1)
  assert.equal(late.usageIntegrity.integrity.lateUsageDetected, true)
  assert.equal(late.usageIntegrity.integrity.budgetViolationDetected, true)
  assert.equal(late.usageIntegrity.integrity.experimentValid, false)
  assert.ok(late.events.some((e: any) => e.type === "usage.late_detected"))
  await handle.dispose()
})

test("Reliability: markRead returns message bodies in content and tracks observed separately from read receipts", async () => {
  const { host, handle, teamID, A, B, memberTool, state } = await boot()
  await memberTool("message", "A", { to: "B", text: "SECRET_BODY_111" })
  const read = await memberTool("observe", "B", { markRead: true })
  assert.equal(read.output.ok, true)
  assert.equal(read.output.view.read.count, 1)
  assert.ok((read.content ?? "").includes("SECRET_BODY_111"), "message body must be in the same markRead response content")
  const current = await state()
  const message = current.messages.find((m: any) => m.text.includes("SECRET_BODY_111"))
  assert.ok(message)
  assert.equal(message.reads?.[0]?.memberID, "B")
  assert.equal(message.observations?.[0]?.memberID, "B")
  const viewMessage = read.output.view.recentMessages.find((m: any) => m.text.includes("SECRET_BODY_111"))
  assert.ok(viewMessage?.observedBy?.includes("B"))
  assert.ok(viewMessage?.readBy?.includes("B"))

  // Re-reading history is explicit and recovers the body without marking anything new as read.
  const history = await memberTool("observe", "B", { afterSeq: 0 })
  assert.ok((history.content ?? "").includes("SECRET_BODY_111"))
  assert.equal((await state()).messages.find((m: any) => m.id === message.id).reads.length, 1)
  await handle.dispose()
})

test("Reliability: verified evidence and read history can be recovered after restart on demand", async () => {
  const { host, handle, teamID, A, B, memberTool } = await boot()
  await memberTool("create_task", "A", { title: "evidence task" })
  await memberTool("create_task", "A", { title: "follow-up open task" })
  await memberTool("claim", "A", { task: "t1" })
  await memberTool("complete", "A", {
    task: "t1",
    summary: "SECRET_SUMMARY_123",
    evidence: "SECRET_EVIDENCE_456",
  })
  await memberTool("verify", "B", { task: "t1", evidence: "SECRET_VERIFY_789" })
  await memberTool("message", "A", { to: "B", text: "HIST_MSG_777" })
  await memberTool("observe", "B", { markRead: true })

  const compact = await memberTool("observe", "B")
  assert.equal((compact.content ?? "").includes("SECRET_VERIFY_789"), false, "default observe stays compact")
  assert.equal((compact.content ?? "").includes("HIST_MSG_777"), false, "read messages are not repeated by default")

  // Simulate a plugin/host restart: new runtime over the same persisted state and sessions.
  const host2 = new FakeOpenCode()
  host.copyStorageInto(host2)
  host.copySessionsInto(host2)
  const handle2 = await host2.install({ finalizationQuietMs: 20, finalizationTimeoutMs: 400 })
  try {
    const recovered = await host2.callTool("team_observe", B, { afterSeq: 0, taskIDs: ["t1"] })
    assert.equal(recovered.output.ok, true)
    const content = recovered.content ?? ""
    assert.ok(content.includes("HIST_MSG_777"), "afterSeq restores the read message body")
    assert.ok(content.includes("SECRET_SUMMARY_123"), "taskIDs restores verified summary")
    assert.ok(content.includes("SECRET_EVIDENCE_456"), "taskIDs restores verified evidence")
    assert.ok(content.includes("SECRET_VERIFY_789"), "taskIDs restores verification evidence")

    const allEvidence = await host2.callTool("team_observe", B, { includeEvidence: true })
    assert.ok((allEvidence.content ?? "").includes("SECRET_VERIFY_789"))
  } finally {
    await handle2.dispose()
    await handle.dispose()
  }
})

test("Reliability: finalizing is persisted before host interrupts and slow interrupts do not block verification", async () => {
  const { host, handle, teamID, A, B, memberTool, state } = await boot({
    installOptions: { finalizationQuietMs: 20, finalizationTimeoutMs: 900 },
  })
  await memberTool("create_task", "A", { title: "work" })
  await memberTool("claim", "A", { task: "t1" })
  await memberTool("complete", "A", { task: "t1", summary: "done", evidence: "e" })

  const statusSeenAtInterrupt: string[] = []
  const originalInterrupt = host.ctx.session.interrupt.bind(host.ctx.session)
  host.ctx.session.interrupt = async (input: { sessionID: string; resume?: boolean }) => {
    const persisted = host.storageData.get(`team/${teamID}`) as { status?: string } | undefined
    statusSeenAtInterrupt.push(persisted?.status ?? "missing")
    await new Promise((resolve) => setTimeout(resolve, 200))
    return originalInterrupt(input)
  }

  const started = Date.now()
  const verified = await memberTool("verify", "B", { task: "t1", evidence: "checked" })
  const verifyElapsed = Date.now() - started
  assert.equal(verified.output.ok, true)
  assert.ok(verifyElapsed < 150, `verify must not await slow interrupts (took ${verifyElapsed}ms)`)
  assert.deepEqual(statusSeenAtInterrupt, ["finalizing", "finalizing"], "state is persisted as finalizing before interrupts")

  const current = await state()
  assert.equal(current.status, "finalizing")
  const finalizingSeq = current.events.find((e: any) => e.type === "team.finalizing")?.seq
  assert.ok(finalizingSeq !== undefined)

  await waitFor(async () => (await state()).status === "completed", "settlement after slow interrupts", 2500)
  const settled = await state()
  assert.equal(settled.reward, 1)
  assert.ok(settled.outcome.settlement.durationMs < 900, "interrupts stay within the unified settlement deadline")
  assert.ok(settled.outcome.settlement.durationMs >= 180, "settlement waited for the slow interrupt to finish")
  assert.equal(host.requireSession(A).interrupts, 1)
  assert.equal(host.requireSession(B).interrupts, 1)
  const interruptedEvents = settled.events.filter((e: any) => e.type === "member.interrupted")
  assert.equal(interruptedEvents.length, 2)
  assert.ok(interruptedEvents.every((e: any) => e.seq > finalizingSeq))
  await handle.dispose()
})

test("Reliability: budget boundary is inclusive for tokens and messages at final settlement", async () => {
  // Token exactly at the limit: no more spending, but finishing existing work is compliant.
  const first = await boot({ tokenBudget: 1000 })
  await first.memberTool("create_task", "A", { title: "work" })
  await first.memberTool("claim", "A", { task: "t1" })
  await first.memberTool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
  setTotal(first.host, first.A, 1000)
  await first.memberTool("observe", "A")
  let current = await first.state()
  assert.equal(current.status, "running", "reaching the token limit must not trip the breaker")
  assert.equal(current.reward, undefined)
  const blockedTask = await first.memberTool("create_task", "A", { title: "extra work" })
  assert.equal(blockedTask.output.error.code, "budget_wrap_up")
  const blockedMessage = await first.memberTool("message", "A", { to: "B", text: "extra chatter" })
  assert.equal(blockedMessage.output.error.code, "budget_wrap_up")
  await first.memberTool("verify", "B", { task: "t1", evidence: "checked" })
  await waitFor(async () => (await first.state()).status === "completed", "exact token limit completion")
  current = await first.state()
  assert.equal(current.reward, 1)
  assert.equal(current.outcome.budget.observed, 1000)
  assert.equal(current.outcome.budget.overrun, 0)
  assert.equal(current.outcome.budget.compliance, "compliant")
  assert.equal(current.outcome.budget.compliant, true)
  await first.handle.dispose()

  // Message exactly at the limit: another message is blocked with wrap-up, not a terminal failure.
  const second = await boot({ tokenBudget: 1000, maxMessages: 1 })
  await second.memberTool("create_task", "A", { title: "work" })
  await second.memberTool("claim", "A", { task: "t1" })
  await second.memberTool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
  assert.equal((await second.memberTool("message", "A", { to: "B", text: "one" })).output.ok, true)
  const over = await second.memberTool("message", "A", { to: "B", text: "two" })
  assert.equal(over.output.error.code, "budget_wrap_up")
  current = await second.state()
  assert.equal(current.status, "running")
  assert.equal(current.budget.messagesSpent, 1)
  await second.memberTool("verify", "B", { task: "t1", evidence: "checked" })
  await waitFor(async () => (await second.state()).status === "completed", "exact message limit completion")
  current = await second.state()
  assert.equal(current.reward, 1)
  assert.equal(current.outcome.budget.messagesObserved, 1)
  assert.equal(current.outcome.budget.messagesCompliant, true)
  assert.equal(current.outcome.budget.compliance, "compliant")
  await second.handle.dispose()
})

test("Reliability: cancellation captures final observed usage before freezing and preserves the stop reason", async () => {
  const { host, handle, teamID, A, memberTool, state } = await boot({ tokenBudget: 1000 })
  await memberTool("create_task", "A", { title: "work" })
  setTotal(host, A, 900)
  await host.callRpc("cancel", { teamID, reason: "user stopped the run", actor: "reviewer" })
  const current = await state()
  assert.equal(current.status, "cancelled")
  assert.equal(current.reason, "user stopped the run")
  assert.equal(current.reward, 0)
  assert.equal(current.outcome.budget.observed, 900)
  assert.equal(current.outcome.budget.compliance, "compliant")
  assert.equal(current.outcome.budget.compliant, true)
  assert.equal(current.outcome.reward, 0)
  assert.match(current.outcome.budget.reason ?? "", /cancelled/i)
  await handle.dispose()
})

test("Reliability: cancelling all tasks ends in explicit failure after a bounded replanning grace", async () => {
  const { host, handle, teamID, memberTool, state } = await boot({
    installOptions: { emptyTasksGraceMs: 80 },
  })
  await memberTool("create_task", "A", { title: "only task" })
  const cancelled = await memberTool("cancel_task", "A", {
    task: "t1",
    reason: "duplicate",
    evidence: "checked by hand",
  })
  assert.equal(cancelled.output.ok, true)
  let current = await state()
  assert.equal(current.status, "running", "members get a bounded replanning window")
  assert.equal(current.reward, undefined)
  assert.ok(typeof current.emptyTasksDeadlineAt === "number")
  assert.ok(current.events.some((e: any) => e.type === "team.no_active_tasks"))

  // Replanning inside the grace window cancels the deadline and keeps the team running.
  const replanned = await memberTool("create_task", "A", { title: "replanned task" })
  assert.equal(replanned.output.ok, true)
  current = await state()
  assert.equal(current.emptyTasksDeadlineAt, undefined)
  await new Promise((resolve) => setTimeout(resolve, 120))
  current = await state()
  assert.equal(current.status, "running", "a new active task cancels the empty-task deadline")
  assert.equal(current.reward, undefined)

  // Cancelling the replacement task starts a fresh grace; expiry yields an explicit failure.
  const cancelledAgain = await memberTool("cancel_task", "A", {
    task: "t2",
    reason: "abandoned",
    evidence: "no viable deliverable",
  })
  assert.equal(cancelledAgain.output.ok, true)
  await waitFor(async () => (await state()).status === "failed", "empty active task set fails", 1200)
  current = await state()
  assert.equal(current.status, "failed")
  assert.equal(current.reward, 0)
  assert.equal(current.outcome.collaboration.completed, false)
  assert.equal(current.outcome.collaboration.tasksVerified, 0)
  assert.match(current.reason ?? "", /no active|all .*cancelled/i)
  assert.equal(current.events.some((e: any) => e.type === "team.completed"), false)
  await handle.dispose()
})

test("Reliability: context audit marks source categories non-additive and emitted plugin payload additive", async () => {
  const { host, handle, teamID, A, B, managerID, memberTool, tool } = await boot({
    manager: true,
    tokenBudget: 50_000,
  })
  await memberTool("create_task", "A", { title: "audit work" })
  await memberTool("claim", "A", { task: "t1" })
  await memberTool("message", "A", { to: "B", text: "audit message body" })
  await memberTool("observe", "B", { markRead: true })
  const result = await tool("team_result", managerID!, { teamID })
  assert.equal(result.output.ok, true)
  const audit = result.output.result.contextCost
  assert.equal(audit.sourcesAdditive, false)
  assert.match(audit.sourcesNote, /do not sum|not additive|double count/i)
  assert.ok(audit.sources.every((source: any) => source.additive === false))
  assert.equal(audit.estimated.pluginPayload.additive, true)
  assert.equal(audit.estimated.pluginPayload.scope, "plugin_emitted_payload")
  await handle.dispose()
})

test("Reliability: strict settlement policy refuses success when the host cannot confirm final quiescence", async () => {
  const { handle, memberTool, state } = await boot({
    tokenBudget: 1000,
    installOptions: {
      finalizationQuietMs: 20,
      finalizationTimeoutMs: 140,
      requiredSettlementAssurance: "confirmed",
    },
  })
  await memberTool("create_task", "A", { title: "work" })
  await memberTool("claim", "A", { task: "t1" })
  await memberTool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
  await memberTool("verify", "B", { task: "t1", evidence: "checked" })
  await waitFor(async () => ["failed", "completed"].includes((await state()).status), "strict settlement result", 1500)
  const current = await state()
  assert.equal(current.status, "failed")
  assert.equal(current.reward, 0)
  assert.equal(current.outcome.budget.compliance, "unknown")
  assert.equal(current.outcome.settlement.assurance, "unknown")
  assert.equal(current.events.some((e: any) => e.type === "team.completed"), false)
  await handle.dispose()
})

test("Reliability: a failed host interrupt prevents unconfirmed reward=1", async () => {
  const { host, handle, memberTool, state } = await boot({
    tokenBudget: 1000,
    installOptions: { finalizationQuietMs: 20, finalizationTimeoutMs: 160 },
  })
  await memberTool("create_task", "A", { title: "work" })
  await memberTool("claim", "A", { task: "t1" })
  await memberTool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
  host.ctx.session.interrupt = async () => {
    throw new Error("host interrupt unavailable")
  }
  await memberTool("verify", "B", { task: "t1", evidence: "checked" })
  await waitFor(async () => ["failed", "completed"].includes((await state()).status), "interrupt failure settlement", 1500)
  const current = await state()
  assert.equal(current.status, "failed")
  assert.equal(current.reward, 0)
  assert.equal(current.outcome.budget.compliance, "unknown")
  assert.equal(current.outcome.settlement.assurance, "unknown")
  assert.ok(current.settlement.interruptFailures?.length === 2)
  assert.equal(current.events.some((e: any) => e.type === "team.completed"), false)
  await handle.dispose()
})
