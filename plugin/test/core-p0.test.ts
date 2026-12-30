import test from "node:test"
import assert from "node:assert/strict"

import { FakeOpenCode } from "./fake-opencode.ts"
import type { HarmesInstallOptions } from "../src/install.ts"
import { classifyMemberFailure, isPersistentFailure, looksLikeVerificationTask } from "../src/core/runtime.ts"

async function waitFor(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 1500): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${label}`)
}

const GOAL_TEXT = "Solve the scheduling logic puzzle with proof and cross-verification"
const ACCEPTANCE = ["both answers match exhaustive enumeration", "proof is complete", "independent cross-verification passes"]

async function boot(
  options: {
    tokenBudget?: number
    maxMessages?: number
    installOptions?: HarmesInstallOptions
    members?: string[]
  } = {},
) {
  const host = new FakeOpenCode()
  const handle = await host.install(options.installOptions ?? {})
  const memberIDs = options.members ?? ["A", "B"]
  const created = await host.callRpc("create", {
    objective: GOAL_TEXT,
    acceptance: ACCEPTANCE,
    constraints: ["token budget is a hard cap"],
    members: memberIDs.map((id) => ({ id, name: `Agent ${id}` })),
    tokenBudget: options.tokenBudget ?? 20_000,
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
  return { host, handle, created, teamID, sid, tool, state }
}

function setTotal(host: FakeOpenCode, sessionID: string, total: number): void {
  host.requireSession(sessionID).tokens = {
    input: total,
    output: 0,
    reasoning: 0,
    cache: { read: 0, write: 0 },
  }
}

const codeOf = (result: { output: any }): string | undefined => result.output?.ok === false ? result.output.error?.code : undefined

test("P0 helpers: failure classification and verification-only task heuristic", () => {
  assert.equal(classifyMemberFailure("401 Unauthorized: invalid api key"), "auth")
  assert.equal(classifyMemberFailure("OpenAI error: invalid_api_key"), "auth")
  assert.equal(classifyMemberFailure("429 rate limit exceeded"), "rate_limit")
  assert.equal(classifyMemberFailure("model not found: deepseek-v4"), "model_unavailable")
  assert.equal(classifyMemberFailure("503 service temporarily unavailable"), "network")
  assert.equal(classifyMemberFailure("tool blew up"), "execution_error")
  assert.equal(isPersistentFailure("auth", 1), true)
  assert.equal(isPersistentFailure("model_unavailable", 1), false)
  assert.equal(isPersistentFailure("model_unavailable", 2), true)
  assert.equal(isPersistentFailure("network", 2), false)
  assert.equal(isPersistentFailure("network", 3), true)
  for (const title of [
    "独立复核 t3",
    "验证 t3",
    "复核 t3",
    "对 t3 进行独立验证",
    "Verify t3",
    "Review t4",
    "Independent end-to-end verification",
  ]) {
    assert.equal(looksLikeVerificationTask(title), true, title)
  }
  for (const title of [
    "求解原题",
    "实现原题和变更题",
    "实现并验证解析器",
    "Write automated tests and CLI smoke test",
    "检查 data/part-a.txt 并报告 flag=1 的记录",
    "合并三条发现，写入 answer.json 并验证",
  ]) {
    assert.equal(looksLikeVerificationTask(title), false, title)
  }
})

test("P0 duplicates: verification-task guard, evidence-backed merge/cancel, active-task completion", async () => {
  const { host, handle, teamID, sid, tool, state } = await boot()
  const A = sid("A")
  const B = sid("B")

  const t1 = await tool("create_task", "A", { title: "求解原题" })
  const t2 = await tool("create_task", "B", { title: "求解变更题" })
  const t3 = await tool("create_task", "A", { title: "完整解答原题和变更题" })
  const t4 = await tool("create_task", "B", { title: "独立复核 t3", deps: [t3.output.taskID] })
  assert.equal(t1.output.ok, true)
  assert.equal(t2.output.ok, true)
  assert.equal(t3.output.ok, true)
  assert.equal(t4.output.ok, true, "a verification task planned before anything is done is allowed")

  // Complete + verify t1, claim t2, complete t3.
  assert.equal((await tool("claim", "A", { task: "t1" })).output.ok, true)
  assert.equal((await tool("complete", "A", { task: "t1", summary: "原题唯一解 A E C D B", evidence: "enumeration log" })).output.ok, true)
  assert.equal((await tool("verify", "B", { task: "t1", evidence: "checked all 120 permutations" })).output.ok, true)
  assert.equal((await tool("claim", "B", { task: "t2" })).output.ok, true)
  assert.equal((await tool("claim", "A", { task: "t3" })).output.ok, true)
  assert.equal(
    (await tool("complete", "A", { task: "t3", summary: "两道题答案与完整性证明", evidence: "answers.txt / proof.md" })).output.ok,
    true,
  )

  // Once a task is done and waiting for verification, creating a verification-only task is rejected.
  const verificationAttempt = await tool("create_task", "B", { title: "验证 t3" })
  assert.equal(codeOf(verificationAttempt), "verification_task_not_needed")
  assert.match(verificationAttempt.output.error.message, /team_verify t3/)

  // Merge the redundant claimed t2 into t3: evidence required, owner freed, locks released.
  assert.equal((await tool("lock_file", "B", { path: "dup.py", task: "t2" })).output.ok, true)
  const mergeSelf = await tool("merge_task", "B", { task: "t3", into: "t3", reason: "self", evidence: "x" })
  assert.equal(codeOf(mergeSelf), "task_merge_self")
  const merged = await tool("merge_task", "B", {
    task: "t2",
    into: "t3",
    reason: "t3 已覆盖变更题的全部工作",
    evidence: "t3 summary includes both answers; t2 is a duplicate",
  })
  assert.equal(merged.output.ok, true)
  assert.equal(merged.output.status, "cancelled")
  assert.equal(merged.output.supersededBy, "t3")

  // Cancel the extra verification task t4 with evidence.
  const cancelled = await tool("cancel_task", "B", {
    task: "t4",
    reason: "team_verify 可直接验证 t3，无需单独验证任务",
    evidence: "t3 is complete and waiting for team_verify t3",
  })
  assert.equal(cancelled.output.ok, true)
  assert.equal(cancelled.output.status, "cancelled")

  let current = await state()
  assert.equal(current.tasks.find((t: any) => t.id === "t2").status, "cancelled")
  assert.equal(current.tasks.find((t: any) => t.id === "t2").closure.supersededBy, "t3")
  assert.equal(current.tasks.find((t: any) => t.id === "t2").closure.by, "B")
  assert.equal(current.tasks.find((t: any) => t.id === "t4").status, "cancelled")
  assert.equal(current.tasks.find((t: any) => t.id === "t4").closure.supersededBy, undefined)
  assert.equal(current.members.find((m: any) => m.id === "B").status, "available")
  assert.equal((current.fileLocks ?? []).length, 0)
  assert.ok(current.events.some((e: any) => e.type === "task.merged" && e.data.into === "t3"))
  assert.ok(current.events.some((e: any) => e.type === "task.cancelled" && e.taskID === "t4"))
  assert.ok(host.inbox(A).some((item) => item.text.includes("task merged") && item.text.includes("t2")))
  assert.ok(host.inbox(A).some((item) => item.text.includes("task cancelled") && item.text.includes("t4")))

  // The cancelled tasks no longer block completion: verifying the remaining active task completes the team.
  const verified = await tool("verify", "B", { task: "t3", evidence: "independently checked both answers and proof" })
  assert.equal(verified.output.ok, true)
  await waitFor(async () => (await state()).status === "completed", "team completed after finalization")
  current = await state()
  assert.equal(current.status, "completed")
  assert.equal(current.reward, 1)
  assert.equal(current.reason, "all active tasks verified")
  const completed = current.events.find((e: any) => e.type === "team.completed")
  assert.equal(completed.data.reward, 1)
  assert.equal(completed.data.tasks, 2)
  assert.equal(completed.data.cancelled, 2)
  assert.equal((current.tasks.find((t: any) => t.id === "t3")).verifiedBy, "B")

  // Panel snapshot exposes the same closures and is still scoped/read-only.
  const snapshot = await host.callRpc("panelSnapshot", { sessionID: A, teamID })
  assert.equal(snapshot.snapshot.status, "completed")
  assert.equal(snapshot.snapshot.tasks.find((t: any) => t.id === "t2").closure.supersededBy, "t3")
  assert.deepEqual(snapshot.snapshot.independentAcceptance, [])
  await handle.dispose()
})

test("P0 duplicate governance: dependency rewrite, cycles, evidence and cancelled targets", async () => {
  const { handle, tool, state } = await boot({ members: ["A", "B", "C"] })

  // t1 <- t2 <- t3: merging t1 into t3 would make t3 depend on t2 depend on t3 (cycle).
  await tool("create_task", "A", { title: "base work" }) // t1
  await tool("create_task", "A", { title: "helper depends on t1", deps: ["t1"] }) // t2
  await tool("create_task", "A", { title: "dependent on helper", deps: ["t2"] }) // t3
  const cycle = await tool("merge_task", "A", { task: "t1", into: "t3", reason: "combine", evidence: "same goal" })
  assert.equal(codeOf(cycle), "dependency_cycle")

  // An active dependent blocks cancelling its prerequisite.
  const blockedCancel = await tool("cancel_task", "A", { task: "t1", reason: "drop", evidence: "no longer needed" })
  assert.equal(codeOf(blockedCancel), "task_has_dependents")

  // Normal merge rewrites dependents to the target.
  await tool("create_task", "A", { title: "duplicate A" }) // t4
  await tool("create_task", "B", { title: "duplicate B" }) // t5
  await tool("create_task", "C", { title: "consumer task", deps: ["t4"] }) // t6
  const merged = await tool("merge_task", "A", {
    task: "t4",
    into: "t5",
    reason: "same deliverable",
    evidence: "t5 covers every item in t4",
  })
  assert.equal(merged.output.ok, true)
  let current = await state()
  assert.deepEqual(current.tasks.find((t: any) => t.id === "t6").deps, ["t5"])
  assert.equal(current.tasks.find((t: any) => t.id === "t4").closure.supersededBy, "t5")

  // Mutations on an already-cancelled task or into it are rejected.
  const mergeAgain = await tool("merge_task", "A", { task: "t4", into: "t5", reason: "again", evidence: "x" })
  assert.equal(codeOf(mergeAgain), "task_already_cancelled")
  const mergeIntoCancelled = await tool("merge_task", "A", { task: "t5", into: "t4", reason: "x", evidence: "y" })
  assert.equal(codeOf(mergeIntoCancelled), "task_target_cancelled")
  const cancelWithDependent = await tool("cancel_task", "B", { task: "t5", reason: "drop", evidence: "x" })
  assert.equal(codeOf(cancelWithDependent), "task_has_dependents")

  // Dependencies on cancelled tasks cannot be created; verification chains are rejected.
  const depOnCancelled = await tool("create_task", "A", { title: "uses cancelled dep", deps: ["t4"] })
  assert.equal(codeOf(depOnCancelled), "invalid_dependency")

  // Claim/completion work normally on the rewritten chain.
  await tool("claim", "A", { task: "t5" })
  await tool("complete", "A", { task: "t5", summary: "produced duplicate B", evidence: "done" })
  await tool("claim", "B", { task: "t6" })
  await tool("complete", "B", { task: "t6", summary: "consumed t5", evidence: "done" })
  current = await state()
  assert.equal(current.tasks.find((t: any) => t.id === "t6").status, "done")
  await handle.dispose()
})

test("P0 shared intent: explicit intent is visible to teammates and cleared with its task", async () => {
  const { handle, host, teamID, tool } = await boot()

  await tool("create_task", "A", { title: "实现解析器" })
  await tool("claim", "A", { task: "t1" })
  let observed = await tool("observe", "B")
  let view = observed.output.view
  assert.match(view.members.find((m: any) => m.id === "A").intent.text, /Working on t1: 实现解析器/)
  assert.match(view.world.intents.find((m: any) => m.memberID === "A").intent, /Working on t1/)
  assert.ok(observed.content.includes('intent="Working on t1: 实现解析器"'))

  const shared = await tool("set_intent", "A", { text: "solving t1 parser; next I will verify t2", task: "t1" })
  assert.equal(shared.output.ok, true)
  observed = await tool("observe", "B")
  view = observed.output.view
  assert.equal(view.members.find((m: any) => m.id === "A").intent.text, "solving t1 parser; next I will verify t2")
  assert.equal(view.world.intents.find((m: any) => m.memberID === "A").intentTaskID, "t1")
  assert.ok(observed.content.includes("solving t1 parser; next I will verify t2"))
  const events = host.events()
  assert.ok(events.some((event) => event.type === "member.intent" && event.memberID === "A" && event.data.text.includes("solving t1")))

  // Releasing the task clears the task-linked intent.
  await tool("release", "A", { task: "t1", reason: "hand back" })
  observed = await tool("observe", "B")
  assert.equal(observed.output.view.members.find((m: any) => m.id === "A").intent, undefined)

  // A cancelled task cannot be attached to a new intent.
  await tool("create_task", "A", { title: "duplicate to cancel" })
  await tool("cancel_task", "A", { task: "t2", reason: "duplicate", evidence: "covered by t1" })
  const bad = await tool("set_intent", "A", { text: "still working on it", task: "t2" })
  assert.equal(codeOf(bad), "invalid_intent")

  // The raw RPC state is unscoped but panel/state views keep the intent persisted.
  const snapshot = await host.callRpc("panelSnapshot", { sessionID: host.requireSession((await host.callRpc("get", { teamID })).members[0].sessionID).id, teamID })
  assert.ok(snapshot.snapshot.members.find((m: any) => m.id === "A"))
  await handle.dispose()
})

test("P0 budget pressure: warning/critical announcements once, critical blocks new tasks but still allows wrap-up", async () => {
  const { host, handle, sid, tool, state } = await boot({ tokenBudget: 1000, maxMessages: 60 })
  const A = sid("A")

  setTotal(host, A, 760)
  let view = (await tool("observe", "A")).output.view
  assert.equal(view.budget.pressure, "warning")
  assert.equal(view.budget.wrapUp, true)
  assert.equal(view.budget.remainingTokens, 240)
  assert.equal(view.budget.percentUsed, 76)
  let current = await state()
  assert.equal(current.events.filter((e: any) => e.type === "budget.warning").length, 1)
  assert.equal(current.events.filter((e: any) => e.type === "budget.critical").length, 0)
  assert.match(current.events.find((e: any) => e.type === "budget.warning").data.guidance, /Prioritize closing/)
  assert.equal(host.inbox(sid("B")).some((item) => item.text.includes("Budget warning")), false, "warning is attached to tool/observe output, not a synthetic notice")
  assert.equal((await tool("create_task", "A", { title: "work within warning" })).output.ok, true, "warning does not block new tasks")

  // Repeated observes do not repeat the warning.
  await tool("observe", "B")
  current = await state()
  assert.equal(current.events.filter((e: any) => e.type === "budget.warning").length, 1)

  setTotal(host, A, 960)
  view = (await tool("observe", "A")).output.view
  assert.equal(view.budget.pressure, "critical")
  assert.equal(view.budget.remainingTokens, 40)
  current = await state()
  assert.equal(current.events.filter((e: any) => e.type === "budget.critical").length, 1)
  assert.equal(current.budget.wrapUpWarned, "critical")
  assert.match(current.events.find((e: any) => e.type === "budget.critical").data.guidance, /New tasks are blocked/)
  assert.equal(host.inbox(sid("B")).some((item) => item.text.includes("Budget critical")), false, "critical is attached to tool/observe output, not a synthetic notice")
  const blocked = await tool("create_task", "B", { title: "new work near exhaustion" })
  assert.equal(codeOf(blocked), "budget_wrap_up")
  assert.match(blocked.output.error.message, /merge\/cancel redundant/)

  // Existing work can still be completed, verified and close the team.
  assert.equal((await tool("claim", "A", { task: "t1" })).output.ok, true)
  assert.equal((await tool("complete", "A", { task: "t1", summary: "finished with remaining budget", evidence: "result.txt" })).output.ok, true)
  assert.equal((await tool("verify", "B", { task: "t1", evidence: "checked result.txt" })).output.ok, true)
  await waitFor(async () => (await state()).status === "completed", "team completed after finalization")
  current = await state()
  assert.equal(current.status, "completed")
  assert.equal(current.reward, 1)
  await handle.dispose()
})

test("P0 message budget pressure: warns at 75%, blocks new tasks at 100%, next message is blocked without terminal failure", async () => {
  const { handle, teamID, tool, state } = await boot({ tokenBudget: 20_000, maxMessages: 4 })
  const send = async (member: string, text: string) =>
    tool("message", member, { to: member === "A" ? "B" : "A", text })

  assert.equal((await send("A", "one")).output.ok, true)
  assert.equal((await send("B", "two")).output.ok, true)
  assert.equal((await send("A", "three")).output.ok, true)
  let current = await state()
  assert.equal(current.budget.messagesSpent, 3)
  assert.ok(current.events.some((e: any) => e.type === "budget.warning"))
  assert.equal(current.budget.wrapUpWarned, "warning")

  assert.equal((await send("B", "four")).output.ok, true)
  current = await state()
  assert.equal(current.budget.messagesSpent, 4)
  assert.equal(current.budget.wrapUpWarned, "critical")
  assert.ok(current.events.some((e: any) => e.type === "budget.critical" && e.data.newTasksBlocked === true))
  const blocked = await tool("create_task", "A", { title: "message-budget-blocked task" })
  assert.equal(codeOf(blocked), "budget_wrap_up")

  const fifth = await send("A", "five")
  assert.equal(codeOf(fifth), "budget_wrap_up")
  current = await state()
  assert.equal(current.status, "running", "exactly reaching the message limit does not fail the team")
  assert.equal(current.reward, undefined)
  assert.equal(current.budget.messagesSpent, 4, "blocked message is not charged")
  await handle.dispose()
})

test("P0 failure recovery: task reopen + locks, transient/persistent classification, recovery and all-unavailable failure", async () => {
  const { host, handle, sid, tool, state } = await boot()
  const A = sid("A")
  const B = sid("B")

  await tool("create_task", "A", { title: "solve once" })
  await tool("claim", "A", { task: "t1" })
  await tool("lock_file", "A", { path: "parser.py", task: "t1" })

  host.pushEvent("session.execution.failed", { sessionID: A, error: { message: "401 Unauthorized: invalid api key" } })
  await waitFor(async () => (await state()).members.find((m: any) => m.id === "A").status === "unavailable", "A unavailable")
  let current = await state()
  let memberA = current.members.find((m: any) => m.id === "A")
  assert.equal(memberA.failure.kind, "auth")
  assert.equal(memberA.failure.count, 1)
  assert.equal(memberA.failure.persistent, true)
  assert.equal(current.tasks.find((t: any) => t.id === "t1").status, "open")
  assert.equal(current.tasks.find((t: any) => t.id === "t1").owner, undefined)
  assert.equal((current.fileLocks ?? []).length, 0)
  assert.equal(current.status, "running", "one member remains available")
  assert.ok(current.events.some((e: any) => e.type === "member.execution_failed" && e.data.kind === "auth" && e.data.taskReopened === true))
  assert.ok(current.events.some((e: any) => e.type === "task.reopened" && e.taskID === "t1"))
  assert.ok(current.events.some((e: any) => e.type === "member.unavailable" && e.memberID === "A"))
  assert.ok(host.inbox(B).some((item) => item.text.includes("task reopened") && item.text.includes("t1")))
  const blockedClaim = await tool("claim", "A", { task: "t1" })
  assert.equal(codeOf(blockedClaim), "member_unavailable")

  // A teammate takes over the reopened task immediately.
  assert.equal((await tool("claim", "B", { task: "t1" })).output.ok, true)
  assert.equal((await tool("release", "B", { task: "t1", reason: "A recovered" })).output.ok, true)

  // An execution start/success recovers the unavailable member and clears its failure.
  host.pushEvent("session.execution.started", { sessionID: A })
  await waitFor(async () => (await state()).members.find((m: any) => m.id === "A").status === "working", "A recovered to working")
  current = await state()
  assert.equal(current.members.find((m: any) => m.id === "A").failure, undefined)
  assert.ok(current.events.some((e: any) => e.type === "member.recovered" && e.memberID === "A"))
  host.pushEvent("session.execution.succeeded", { sessionID: A })
  await waitFor(async () => (await state()).members.find((m: any) => m.id === "A").status === "available", "A available")

  // A single transient 503 reopens work but leaves the member available.
  assert.equal((await tool("claim", "A", { task: "t1" })).output.ok, true)
  host.pushEvent("session.execution.failed", { sessionID: A, error: { message: "503 service temporarily unavailable" } })
  await waitFor(async () => (await state()).members.find((m: any) => m.id === "A").failure?.count === 1, "transient failure recorded")
  current = await state()
  memberA = current.members.find((m: any) => m.id === "A")
  assert.equal(memberA.status, "available")
  assert.equal(memberA.failure.kind, "network")
  assert.equal(memberA.failure.persistent, undefined)
  assert.equal(current.tasks.find((t: any) => t.id === "t1").status, "open")

  // A successful execution resets the consecutive failure count before testing the model threshold.
  host.pushEvent("session.execution.succeeded", { sessionID: A })
  await waitFor(async () => (await state()).members.find((m: any) => m.id === "A").failure === undefined, "transient failure cleared")
  assert.equal((await state()).members.find((m: any) => m.id === "A").status, "available")

  // Model-unavailable becomes persistent on the second consecutive failure.
  assert.equal((await tool("claim", "A", { task: "t1" })).output.ok, true)
  host.pushEvent("session.execution.failed", { sessionID: A, error: { message: "model not found: deepseek-v4-free" } })
  await waitFor(async () => (await state()).members.find((m: any) => m.id === "A").failure?.kind === "model_unavailable" && (await state()).members.find((m: any) => m.id === "A").status === "available", "first model failure transient")
  assert.equal((await tool("claim", "A", { task: "t1" })).output.ok, true)
  host.pushEvent("session.execution.failed", { sessionID: A, error: { message: "model not found: deepseek-v4-free" } })
  await waitFor(async () => (await state()).members.find((m: any) => m.id === "A").status === "unavailable", "second model failure persistent")
  current = await state()
  memberA = current.members.find((m: any) => m.id === "A")
  assert.equal(memberA.failure.count, 2)
  assert.equal(memberA.failure.persistent, true)
  assert.equal(current.tasks.find((t: any) => t.id === "t1").status, "open")

  // Recover A, then prove session.deleted while holding a task also reopens it.
  host.pushEvent("session.execution.succeeded", { sessionID: A })
  await waitFor(async () => (await state()).members.find((m: any) => m.id === "A").status === "available", "A available again")
  assert.equal((await tool("claim", "A", { task: "t1" })).output.ok, true)
  host.pushEvent("session.deleted", { sessionID: A })
  await waitFor(async () => (await state()).members.find((m: any) => m.id === "A").status === "offline", "A offline")
  current = await state()
  assert.equal(current.tasks.find((t: any) => t.id === "t1").status, "open")
  assert.equal(current.status, "running")

  // When every member is unavailable, the team fails automatically with reward 0.
  host.pushEvent("session.execution.failed", { sessionID: B, error: { message: "401 Unauthorized" } })
  await waitFor(async () => (await state()).status === "failed", "all members unavailable -> failed")
  current = await state()
  assert.equal(current.reward, 0)
  assert.match(current.reason, /all members unavailable/)
  assert.ok(current.events.some((e: any) => e.type === "team.failed" && e.data.reason === "all_members_unavailable"))
  assert.equal(current.tasks.find((t: any) => t.id === "t1").status, "open")

  // Ledger is frozen after failure and snapshot/panel reads do not mutate state.
  const failedView = await host.callRpc("panelSnapshot", { sessionID: B, teamID: current.id })
  assert.equal(failedView.snapshot.status, "failed")
  await handle.dispose()
})

test("P0 stall watchdog: reminds once, then fails a team with no progress", async () => {
  const { host, handle, state } = await boot({
    installOptions: { stallNoticeMs: 25, stallAbortMs: 120, noticeCoalesceMs: 0 },
  })
  await waitFor(async () => (await state()).events.some((e: any) => e.type === "team.stalled"), "stall notice", 1000)
  let current = await state()
  assert.equal(current.status, "running")
  assert.ok(current.events.some((e: any) => e.type === "team.stalled" && e.data.quietForMs >= 25))
  assert.ok(host.inbox((await state()).members.find((m: any) => m.id === "B").sessionID).some((item) => item.text.includes("stalled")))

  await waitFor(async () => (await state()).status === "failed", "stalled team failed", 1500)
  current = await state()
  assert.equal(current.reward, 0)
  assert.match(current.reason, /^no progress for \d+s/)
  const failedEvent = current.events.find((e: any) => e.type === "team.failed")
  assert.equal(failedEvent.data.reason, "stalled")
  assert.ok(current.events.some((e: any) => e.type === "team.stalled"))
  for (const member of current.members) assert.equal(member.status, "offline")
  await handle.dispose()
})

test("P0 independent acceptance: manager-only explicit records persist across restart and surface in result/panel", async () => {
  const host = new FakeOpenCode()
  const handle = await host.install()
  const manager = host.createUserSession({ id: "manager", title: "manager" })
  const created = await host.callTool("team_create", manager.id, {
    objective: GOAL_TEXT,
    acceptance: ACCEPTANCE,
    members: 2,
    memberNames: ["Ada", "Bo"],
    tasks: [{ title: "solve and prove" }],
    tokenBudget: 20_000,
    maxMessages: 60,
  })
  assert.equal(created.output.ok, true)
  const teamID = created.output.teamID as string
  const A = created.output.members.find((m: any) => m.id === "A").sessionID
  const B = created.output.members.find((m: any) => m.id === "B").sessionID
  const stateBefore = await host.callRpc("get", { teamID })
  const taskID = stateBefore.tasks[0].id

  await host.callTool("team_claim", A, { task: taskID })
  await host.callTool("team_complete", A, { task: taskID, summary: "answers + proof", evidence: "answer.txt" })
  await host.callTool("team_verify", B, { task: taskID, evidence: "checked answers against enumeration" })

  const recorded = await host.callTool("team_record_acceptance", manager.id, {
    teamID,
    status: "passed",
    summary: "枚举全部 120 种排列，原题唯一解与变更题三解全部正确",
    evidence: "enumeration.py output + proof check",
    task: taskID,
  })
  assert.equal(recorded.output.ok, true)
  assert.equal(recorded.output.record.status, "passed")
  assert.equal(recorded.output.record.source, "manager")
  assert.equal(recorded.output.record.recordedBy, manager.id)
  assert.equal(recorded.output.record.taskID, taskID)

  const second = await host.callTool("team_record_acceptance", manager.id, {
    teamID,
    status: "insufficient",
    summary: "need an additional independent run for edge cases",
  })
  assert.equal(second.output.ok, true)

  // Members cannot record independent acceptance.
  const rejected = await host.callTool("team_record_acceptance", A, {
    teamID,
    status: "passed",
    summary: "self approval",
  })
  assert.equal(codeOf(rejected), "not_team_manager")

  await waitFor(async () => (await host.callRpc("get", { teamID })).status === "completed", "team completed after finalization")
  const result = await host.callTool("team_result", manager.id, { teamID })
  assert.equal(result.output.ok, true)
  assert.equal(result.output.result.independentAcceptance.length, 2)
  assert.equal(result.output.result.status, "completed")
  assert.equal(result.output.result.reward, 1)
  assert.ok(result.content.includes("Independent acceptance (2):"))
  assert.ok(result.content.includes("枚举全部 120 种排列"))

  const panel = await host.callRpc("panelSnapshot", { sessionID: manager.id, teamID })
  assert.equal(panel.snapshot.independentAcceptance.length, 2)
  assert.equal(panel.snapshot.independentAcceptance[0].status, "passed")

  // Restart into a fresh host with only copied storage/sessions: records and status survive.
  const host2 = new FakeOpenCode()
  host.copyStorageInto(host2)
  host.copySessionsInto(host2)
  const handle2 = await host2.install()
  const restarted = await host2.callTool("team_result", manager.id, { teamID })
  assert.equal(restarted.output.ok, true)
  assert.equal(restarted.output.result.status, "completed")
  assert.equal(restarted.output.result.reward, 1)
  assert.equal(restarted.output.result.independentAcceptance.length, 2)
  assert.equal(restarted.output.result.independentAcceptance[0].summary, "枚举全部 120 种排列，原题唯一解与变更题三解全部正确")
  const panel2 = await host2.callRpc("panelSnapshot", { sessionID: manager.id, teamID })
  assert.equal(panel2.snapshot.independentAcceptance.at(-1).status, "insufficient")

  await handle.dispose()
  await handle2.dispose()
})

test("P0 persistence and legacy state: intents, closures and failure fields survive restart; old state loads safely", async () => {
  const { host, handle, teamID, sid, tool, state } = await boot()
  await tool("create_task", "A", { title: "solve original" }) // t1
  await tool("create_task", "B", { title: "duplicate solve" }) // t2
  await tool("claim", "A", { task: "t1" })
  await tool("set_intent", "A", { text: "solving t1 and then helping verify", task: "t1" })
  await tool("merge_task", "B", { task: "t2", into: "t1", reason: "same work", evidence: "t1 covers duplicate solve" })
  await tool("release", "A", { task: "t1", reason: "pause" })
  await tool("set_intent", "B", { text: "standing by for verification" })

  host.pushEvent("session.execution.failed", { sessionID: sid("B"), error: { message: "tool execution crashed" } })
  await waitFor(async () => (await state()).members.find((m: any) => m.id === "B").failure?.count === 1, "failure persisted")

  const host2 = new FakeOpenCode()
  host.copyStorageInto(host2)
  host.copySessionsInto(host2)
  const handle2 = await host2.install()
  const restored = await host2.callRpc("get", { teamID })
  assert.equal(restored.tasks.find((t: any) => t.id === "t2").status, "cancelled")
  assert.equal(restored.tasks.find((t: any) => t.id === "t2").closure.supersededBy, "t1")
  assert.equal(restored.members.find((m: any) => m.id === "B").intent.text, "standing by for verification")
  assert.equal(restored.members.find((m: any) => m.id === "B").failure.kind, "execution_error")
  assert.equal(restored.budget.wrapUpWarned, undefined)
  assert.deepEqual(restored.independentAcceptance, [])
  assert.ok(typeof restored.lastProgressAt === "number")

  // Simulate a legacy v0.4.1 state missing all new fields; reads and snapshots stay safe.
  const key = `team/${teamID}`
  const raw = structuredClone(host2.storageData.get(key)) as any
  delete raw.independentAcceptance
  delete raw.lastProgressAt
  delete raw.stallNoticeAt
  delete raw.budget.wrapUpWarned
  for (const member of raw.members) {
    delete member.intent
    delete member.failure
  }
  for (const task of raw.tasks) delete task.closure
  host2.storageData.set(key, raw)
  const legacy = await host2.callRpc("get", { teamID })
  assert.equal(legacy.independentAcceptance, undefined)
  const panel = await host2.callRpc("panelSnapshot", { sessionID: sid("A"), teamID })
  assert.deepEqual(panel.snapshot.independentAcceptance, [])
  assert.equal(panel.snapshot.budget.pressure, "normal")
  const observed = await host2.callTool("team_observe", sid("A"), {})
  assert.equal(observed.output.ok, true)
  await handle.dispose()
  await handle2.dispose()
})
