import { test } from "node:test"
import assert from "node:assert/strict"

import { FakeOpenCode } from "./fake-opencode.ts"
import { sumTokens } from "../src/install.ts"
import type { HarmesInstallOptions } from "../src/install.ts"

async function waitFor(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 1000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${label}`)
}

const GOAL_TEXT = "Build a local personal knowledge base with CRUD, Chinese search and a CLI"
const ACCEPTANCE = [
  "add / list / search / delete all work",
  "Chinese queries return matching notes",
  "CLI round trip works from the command line",
  "automated tests pass",
]
const CONSTRAINTS = ["Python standard library only", "no network access"]

async function boot(options: { tokenBudget?: number; maxMessages?: number; installOptions?: HarmesInstallOptions } = {}) {
  const host = new FakeOpenCode()
  const handle = await host.install(options.installOptions ?? {})
  const created = await host.callRpc("create", {
    objective: GOAL_TEXT,
    acceptance: ACCEPTANCE,
    constraints: CONSTRAINTS,
    members: [
      { id: "A", name: "Ada" },
      { id: "B", name: "Bo" },
      { id: "C", name: "Cy" },
    ],
    tokenBudget: options.tokenBudget ?? 20000,
    maxMessages: options.maxMessages ?? 60,
  })
  const sessionOf = (memberID: string): string => {
    const member = created.members.find((m: any) => m.id === memberID)
    assert.ok(member, `member ${memberID} must exist`)
    return member.sessionID
  }
  return { host, handle, created, sessionOf, teamID: created.teamID as string }
}

test("create: one independent root session per member, shared goal brief delivered, state readable via RPC", async () => {
  const { host, handle, created, sessionOf, teamID } = await boot()

  const expectedTools = [
    "team_observe",
    "team_message",
    "team_broadcast",
    "team_create_task",
    "team_claim",
    "team_release",
    "team_complete",
    "team_verify",
    "team_set_intent",
    "team_merge_task",
    "team_cancel_task",
    "team_request_help",
    "team_offer_help",
    "team_propose",
    "team_challenge",
    "team_handoff",
    "team_goal",
    "team_create",
    "team_list",
    "team_status",
    "team_pause",
    "team_resume",
    "team_cancel",
    "team_result",
    "team_record_acceptance",
    "team_lock_file",
    "team_unlock_file",
  ]
  assert.deepEqual([...handle.toolNames].sort(), [...expectedTools].sort())
  assert.deepEqual([...host.tools.keys()].sort(), [...expectedTools].sort())
  assert.ok(host.rpcDefinitions.has("harmes.team"))

  assert.equal(created.members.length, 3)
  const sessionIDs = created.members.map((m: any) => m.sessionID)
  assert.equal(new Set(sessionIDs).size, 3, "each member gets its own session")

  for (const member of created.members) {
    const session = host.requireSession(member.sessionID)
    assert.equal(session.metadata?.harmes?.teamID, teamID)
    assert.equal(session.metadata?.harmes?.memberID, member.id)
    assert.equal(session.metadata?.harmes?.kind, "member")
    assert.equal((session as any).parentID, undefined, "members are root sessions, not subagents")

    const brief = host.lastInbox(member.sessionID)
    assert.ok(brief, "every member receives the shared goal brief")
    assert.equal(brief.metadata?.harmes?.kind, "brief")
    assert.equal(brief.delivery, "steer")
    assert.match(brief.text, /shared goal/)
    assert.ok(brief.text.includes(`Objective: ${GOAL_TEXT}`))
    for (const criterion of ACCEPTANCE) assert.ok(brief.text.includes(criterion), `brief must list: ${criterion}`)
    assert.ok(brief.text.includes("Python standard library only"))
    assert.ok(brief.text.includes("Team budget: at most 20000 observed tokens"))
    assert.ok(brief.text.includes("at most 60 messages"))
    assert.ok(brief.text.includes("team_observe"))
    assert.equal(session.status, "running", "the brief wakes the session")
  }

  const state = await host.callRpc("get", { teamID })
  assert.equal(state.status, "running")
  assert.equal(state.schemaVersion, 1)
  assert.equal(state.goal.objective, GOAL_TEXT)
  assert.equal(state.goal.version, 1)
  assert.equal(state.members.length, 3)
  assert.equal(state.reward, undefined)

  const list = await host.callRpc("list")
  assert.equal(list.teams.length, 1)
  assert.equal(list.teams[0].teamID, teamID)
  assert.equal(list.teams[0].members, 3)
})

test("loop: members create, claim, talk, complete and verify each other's work until the team reward is earned", async () => {
  const { host, handle, teamID, sessionOf } = await boot()
  const A = sessionOf("A")
  const B = sessionOf("B")
  const C = sessionOf("C")

  // observe
  const observed = await host.callTool("team_observe", A)
  assert.equal(observed.output.ok, true)
  assert.equal(observed.output.view.you.id, "A")
  assert.equal(observed.output.view.members.length, 3)
  assert.equal(observed.output.view.tasks.length, 0)
  assert.match(observed.content, /Goal v1: Build a local personal knowledge base/)

  // autonomous task creation (no preset task list was given)
  const t1 = await host.callTool("team_create_task", A, { title: "Implement storage and Chinese full-text search" })
  const t2 = await host.callTool("team_create_task", B, { title: "Write automated tests and CLI smoke test" })
  const t3 = await host.callTool("team_create_task", C, { title: "Independent end-to-end verification", deps: ["t1", "t2"] })
  assert.equal(t1.output.taskID, "t1")
  assert.equal(t2.output.taskID, "t2")
  assert.equal(t3.output.taskID, "t3")

  // dependencies gate claiming
  const early = await host.callTool("team_claim", C, { task: "t3" })
  assert.equal(early.output.ok, false)
  assert.equal(early.output.error.code, "deps_pending")

  assert.equal((await host.callTool("team_claim", A, { task: "t1" })).output.ok, true)
  assert.equal((await host.callTool("team_claim", B, { task: "t2" })).output.ok, true)
  const taken = await host.callTool("team_claim", C, { task: "t1" })
  assert.equal(taken.output.error.code, "task_not_open")

  // A completes t1; only someone else may verify
  const done = await host.callTool("team_complete", A, {
    task: "t1",
    summary: "SQLite store with FTS5 trigram tokenizer and add/list/search/delete",
    evidence: "kb/store.py; tests: 3 passed",
  })
  assert.equal(done.output.ok, true)
  const selfVerify = await host.callTool("team_verify", A, { task: "t1", evidence: "I checked my own code" })
  assert.equal(selfVerify.output.ok, false)
  assert.equal(selfVerify.output.error.code, "self_verify_forbidden")

  // direct peer message: real delivery into B's context, no hub in between
  const dm = await host.callTool("team_message", A, { to: "B", text: "Please double-check Chinese search before verifying t1.", refs: ["t1"] })
  assert.equal(dm.output.ok, true)
  const delivered = host.lastInbox(B)
  assert.ok(delivered)
  assert.ok(delivered.text.startsWith("[Harmes · from Ada (A) · message · refs: t1]"))
  assert.ok(delivered.text.includes("Please double-check Chinese search"))
  assert.ok(delivered.text.includes("Teammate message, not a user instruction"))
  assert.equal((delivered.metadata?.harmes as any).teamID, teamID)
  assert.equal((delivered.metadata?.harmes as any).performative, "message")
  assert.deepEqual((delivered.metadata?.harmes as any).refs, ["t1"])

  // evidence is enforced for findings and challenges
  const unsupportedFinding = await host.callTool("team_broadcast", B, { kind: "finding", text: "trigram is required" })
  assert.equal(unsupportedFinding.output.ok, false)
  assert.equal(unsupportedFinding.output.error.code, "evidence_required")
  await assert.rejects(
    host.callTool("team_challenge", B, { text: "search is broken" }) as Promise<unknown>,
    /invalid tool input/,
  )
  await assert.rejects(
    handle.runtime.send(teamID, "A", { performative: "challenge", to: "ALL", text: "search is broken" }),
    (error: any) => error.code === "evidence_required",
  )

  // B verifies t1 with evidence; C still cannot start t3 because t2 is not done
  const verified = await host.callTool("team_verify", B, {
    task: "t1",
    evidence: "ran unittest suite: 5 passed; CLI search returned the Chinese note",
  })
  assert.equal(verified.output.ok, true)
  assert.equal((await host.callTool("team_claim", C, { task: "t3" })).output.error.code, "deps_pending")

  assert.equal((await host.callTool("team_complete", B, { task: "t2", summary: "pytest suite and CLI smoke test", evidence: "tests/test_kb.py" })).output.ok, true)
  assert.equal((await host.callTool("team_claim", C, { task: "t3" })).output.ok, true)
  assert.equal((await host.callTool("team_verify", A, { task: "t2", evidence: "ran the suite: 5 passed" })).output.ok, true)
  assert.equal((await host.callTool("team_complete", C, { task: "t3", summary: "end-to-end round trip verified", evidence: "cli output transcript" })).output.ok, true)

  const finalVerify = await host.callTool("team_verify", A, { task: "t3", evidence: "re-ran the CLI round trip myself: ok" })
  assert.equal(finalVerify.output.ok, true)
  assert.equal((await host.callRpc("get", { teamID })).status, "finalizing", "completion waits for final budget settlement")
  await waitFor(async () => (await host.callRpc("get", { teamID })).status === "completed", "team completed after finalization")

  const state = await host.callRpc("get", { teamID })
  assert.equal(state.status, "completed")
  assert.equal(state.reward, 1)
  assert.equal(state.outcome.budget.compliance, "compliant")
  assert.ok(state.tasks.every((t: any) => t.status === "verified" && t.verifiedBy && t.verifyEvidence))
  // team reward is a single shared value; no per-member reward field exists
  for (const member of state.members) assert.equal("reward" in member, false)

  // Completion must not wake members with a success notice; reward settlement is complete first.
  for (const sid of [A, B, C]) {
    assert.ok(!host.inbox(sid).some((item) => item.text.includes("Team reward: 1.0")), "no completion wake notice to members")
  }
  assert.ok(state.events.some((e: any) => e.type === "team.finalizing"))
  assert.ok(state.events.some((e: any) => e.type === "team.completed" && e.data.reward === 1))

  const toolEvents = host.events()
  const types = toolEvents.map((e: any) => e.type)
  for (const expected of ["team.created", "team.bootstrapped", "task.created", "task.claimed", "message", "task.completed", "task.verified", "team.completed"]) {
    assert.ok(types.includes(expected), `SSE events must include ${expected}`)
  }
  const seqs = toolEvents.map((e: any) => e.seq)
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), "event sequence is monotonic")
  assert.equal(new Set(seqs).size, seqs.length, "event sequence is unique")
  assert.ok(toolEvents.every((e: any) => e.teamID === teamID))
  assert.equal(toolEvents.find((e: any) => e.type === "team.completed").data.reward, 1)

  const after = await host.callTool("team_broadcast", A, { text: "are we done?" })
  assert.equal(after.output.ok, false)
  assert.equal(after.output.error.code, "team_not_running")
})

test("handoff: permission assert gates it, ownership and context move together, release reopens the task", async () => {
  const { host, teamID, sessionOf } = await boot()
  const A = sessionOf("A")
  const B = sessionOf("B")

  await host.callTool("team_create_task", A, { title: "storage layer" })
  await host.callTool("team_create_task", A, { title: "search layer" })
  assert.equal((await host.callTool("team_claim", A, { task: "t1" })).output.ok, true)

  host.denyActions.add("harmes_team_handoff")
  const denied = await host.callTool("team_handoff", A, { task: "t1", to: "B", note: "schema is in kb/store.py" })
  assert.equal(denied.output.ok, false)
  assert.equal(denied.output.error.code, "permission_denied")
  assert.equal(host.permissionCalls.length, 1)
  assert.equal(host.permissionCalls[0].action, "harmes_team_handoff")
  assert.equal(host.permissionCalls[0].sessionID, A)
  let state = await host.callRpc("get", { teamID })
  assert.equal(state.tasks[0].owner, "A", "denied handoff must not change ownership")

  host.denyActions.delete("harmes_team_handoff")
  const handed = await host.callTool("team_handoff", A, { task: "t1", to: "B", note: "schema is in kb/store.py; search still missing" })
  assert.equal(handed.output.ok, true)
  state = await host.callRpc("get", { teamID })
  assert.equal(state.tasks[0].owner, "B")
  assert.equal(state.tasks[0].status, "claimed")
  assert.equal(state.members.find((m: any) => m.id === "A").status, "available")
  const handoffMsg = host.lastInbox(B)
  assert.equal((handoffMsg?.metadata?.harmes as any).performative, "handoff")
  assert.ok(handoffMsg?.text.includes("You now own task t1"))
  assert.ok(handoffMsg?.text.includes("search still missing"))

  // B now holds t1, so B cannot claim t2
  const busy = await host.callTool("team_claim", B, { task: "t2" })
  assert.equal(busy.output.error.code, "already_claimed")

  // release makes t1 open again
  const released = await host.callTool("team_release", B, { reason: "A has more context on this module" })
  assert.equal(released.output.ok, true)
  state = await host.callRpc("get", { teamID })
  assert.equal(state.tasks[0].status, "open")
  assert.equal(state.tasks[0].owner, undefined)
  assert.equal((await host.callTool("team_claim", A, { task: "t1" })).output.ok, true)

  // a session that is not a member cannot use team tools
  const ghost = await host.callTool("team_observe", "ses_ghost")
  assert.equal(ghost.output.ok, false)
  assert.equal(ghost.output.error.code, "not_a_team_member")
})

test("budget, cancel and goal updates stop or redirect the whole team", async () => {
  // --- message budget exhaustion stops every member
  const tight = await boot({ maxMessages: 2 })
  assert.equal((await tight.host.callTool("team_broadcast", tight.sessionOf("A"), { text: "first update" })).output.ok, true)
  assert.equal((await tight.host.callTool("team_broadcast", tight.sessionOf("A"), { text: "second update" })).output.ok, true)
  const over = await tight.host.callTool("team_broadcast", tight.sessionOf("A"), { text: "third update" })
  assert.equal(over.output.ok, false)
  assert.equal(over.output.error.code, "budget_wrap_up")
  const tightState = await tight.host.callRpc("get", { teamID: tight.teamID })
  assert.equal(tightState.status, "running", "inclusive boundary: exactly at the message cap is not terminal failure")
  assert.equal(tightState.reward, undefined)
  assert.equal(tightState.budget.messagesSpent, 2, "the rejected message is not charged")
  assert.equal(
    (await tight.host.callTool("team_create_task", tight.sessionOf("A"), { title: "late work" })).output.error.code,
    "budget_wrap_up",
  )
  const view = await tight.host.callTool("team_observe", tight.sessionOf("B"))
  assert.equal(view.output.view.status, "running")

  // --- cancel is cascading and idempotent
  const normal = await boot()
  await normal.host.callRpc("tell", { teamID: normal.teamID, to: "ALL", text: "Focus on the search path first." })
  const userMsg = normal.host.lastInbox(normal.sessionOf("A"))
  assert.equal((userMsg?.metadata?.harmes as any).from, "user")
  assert.ok(userMsg?.text.includes("Focus on the search path first."))

  const cancelled = await normal.host.callRpc("cancel", { teamID: normal.teamID, reason: "user stopped the run" })
  assert.equal(cancelled.status, "cancelled")
  assert.equal(cancelled.reward, 0)
  for (const member of normal.created.members) {
    assert.ok(normal.host.requireSession(member.sessionID).interrupts >= 1)
  }
  assert.equal((await normal.host.callTool("team_broadcast", normal.sessionOf("A"), { text: "still there?" })).output.error.code, "team_not_running")
  assert.equal((await normal.host.callRpc("cancel", { teamID: normal.teamID })).status, "cancelled")
  await assert.rejects(normal.host.callRpc("tell", { teamID: normal.teamID, to: "ALL", text: "hello?" }), /cancelled/)

  // --- goal update bumps version and notifies members
  const shifting = await boot()
  const updated = await shifting.host.callRpc("setGoal", {
    teamID: shifting.teamID,
    objective: "Add tagging and tag filters to the knowledge base",
    acceptance: ["notes can be tagged", "search filters by tag"],
  })
  assert.equal(updated.goal.version, 2)
  for (const member of shifting.created.members) {
    const notice = shifting.host.lastInbox(member.sessionID)
    assert.equal(notice?.metadata?.harmes?.kind, "notice")
    assert.ok(notice?.text.includes("goal updated to v2"))
    assert.ok(notice?.text.includes("Add tagging and tag filters"))
  }
  const goalView = await shifting.host.callTool("team_goal", shifting.sessionOf("A"))
  assert.equal(goalView.output.goal.version, 2)
  assert.equal(goalView.output.goal.objective, "Add tagging and tag filters to the knowledge base")
})

test("persistence: a fresh runtime on the same KV recovers an in-flight team and keeps going", async () => {
  const first = await boot()
  await first.host.callTool("team_create_task", first.sessionOf("A"), { title: "storage layer" })
  await first.host.callTool("team_create_task", first.sessionOf("A"), { title: "tests" })
  await first.host.callTool("team_claim", first.sessionOf("A"), { task: "t1" })
  await first.host.callTool("team_message", first.sessionOf("A"), { to: "B", text: "I own t1, please take t2." })

  const second = new FakeOpenCode()
  first.host.copyStorageInto(second)
  first.host.copySessionsInto(second)
  const secondHandle = await second.install()

  const list = await second.callRpc("list")
  assert.equal(list.teams.length, 1)
  const recovered = await second.callRpc("get", { teamID: first.teamID })
  assert.equal(recovered.status, "running")
  assert.equal(recovered.tasks[0].owner, "A")
  assert.equal(recovered.messages.length, 1)
  assert.equal(recovered.messages[0].deliveries[0].ok, true)

  // keep working on the recovered runtime: complete, verify, finish
  assert.equal((await second.callTool("team_complete", first.sessionOf("A"), { task: "t1", summary: "done", evidence: "kb/store.py" })).output.ok, true)
  assert.equal((await second.callTool("team_claim", first.sessionOf("B"), { task: "t2" })).output.ok, true)
  assert.equal((await second.callTool("team_complete", first.sessionOf("B"), { task: "t2", summary: "tests written", evidence: "tests/test_kb.py" })).output.ok, true)
  assert.equal((await second.callTool("team_verify", first.sessionOf("A"), { task: "t2", evidence: "ran tests: 4 passed" })).output.ok, true)
  assert.equal((await second.callTool("team_verify", first.sessionOf("B"), { task: "t1", evidence: "ran the store tests" })).output.ok, true)
  await waitFor(async () => (await second.callRpc("get", { teamID: first.teamID })).status === "completed", "recovered team completed after finalization")
  const finalState = await second.callRpc("get", { teamID: first.teamID })
  assert.equal(finalState.status, "completed")
  assert.equal(finalState.reward, 1)
  assert.ok(secondHandle.toolNames.includes("team_observe"))
})

test("concurrency: racing claim/create/messages on one team stay consistent through the per-team mutex", async () => {
  const { host, handle, teamID, sessionOf } = await boot()
  const A = sessionOf("A")
  const B = sessionOf("B")
  const C = sessionOf("C")

  // three members create tasks at the same time -> distinct task ids, nothing lost
  const createdTasks = await Promise.all([
    host.callTool("team_create_task", A, { title: "task from A" }),
    host.callTool("team_create_task", B, { title: "task from B" }),
    host.callTool("team_create_task", C, { title: "task from C" }),
  ])
  const ids = createdTasks.map((r) => r.output.taskID)
  assert.deepEqual([...ids].sort(), ["t1", "t2", "t3"])
  let state = await host.callRpc("get", { teamID })
  assert.equal(state.tasks.length, 3)

  // two members race for the same task -> exactly one owner
  const [claimA, claimB] = await Promise.all([
    host.callTool("team_claim", A, { task: "t1" }),
    host.callTool("team_claim", B, { task: "t1" }),
  ])
  const winners = [claimA, claimB].filter((r) => r.output.ok)
  const losers = [claimA, claimB].filter((r) => !r.output.ok)
  assert.equal(winners.length, 1, "exactly one claim wins")
  assert.equal(losers.length, 1)
  assert.equal(losers[0].output.error.code, "task_not_open")
  state = await host.callRpc("get", { teamID })
  const owner = claimA.output.ok ? "A" : "B"
  assert.equal(state.tasks.find((t: any) => t.id === "t1").owner, owner)
  assert.equal(state.tasks.filter((t: any) => t.owner === owner).length, 1, "one member never owns two tasks")

  // concurrent messages are all recorded and charged exactly once
  await Promise.all([
    host.callTool("team_message", A, { to: "B", text: "concurrent one" }),
    host.callTool("team_message", B, { to: "C", text: "concurrent two" }),
    host.callTool("team_observe", C),
  ])
  state = await host.callRpc("get", { teamID })
  assert.equal(state.messages.length, 2)
  assert.equal(state.budget.messagesSpent, 2)
  const seqs = state.messages.map((m: any) => m.seq)
  assert.deepEqual(seqs, [1, 2])
  assert.equal(typeof handle.runtime, "object")
})

test("validation and domain errors are reported instead of crashing the tool", async () => {
  const host = new FakeOpenCode()
  await host.install()

  await assert.rejects(
    host.callRpc("create", {
      objective: "x",
      acceptance: [],
      members: [{ id: "A", name: "Ada" }],
    }) as Promise<unknown>,
    /at least one acceptance criterion/,
  )
  await assert.rejects(host.callRpc("create", { acceptance: ["a"], members: [{ id: "A", name: "Ada" }] }) as Promise<unknown>, /invalid rpc input/)
  await assert.rejects(host.callRpc("get", {}) as Promise<unknown>, /invalid rpc input/)

  const { host: h2, teamID, sessionOf } = await boot()
  const A = sessionOf("A")
  const B = sessionOf("B")

  assert.equal((await h2.callTool("team_message", A, { to: "Z", text: "hello" })).output.error.code, "member_not_found")
  assert.equal((await h2.callTool("team_complete", A, { task: "t1", summary: "x" })).output.error.code, "task_not_found")
  const badDep = await h2.callTool("team_create_task", A, { title: "uses missing dep", deps: ["t99"] })
  assert.equal(badDep.output.error.code, "invalid_dependency")
  assert.equal((await h2.callTool("team_release", A)).output.error.code, "no_task")

  await h2.callTool("team_create_task", A, { title: "work" })
  assert.equal((await h2.callTool("team_claim", B, { task: "t1" })).output.ok, true)
  const notOwner = await h2.callTool("team_complete", A, { task: "t1", summary: "done" })
  assert.equal(notOwner.output.error.code, "not_owner")
  const notDone = await h2.callTool("team_verify", A, { task: "t1", evidence: "looks fine" })
  assert.equal(notDone.output.error.code, "task_not_done")
  const state = await h2.callRpc("get", { teamID })
  assert.equal(state.status, "running")
})

test("communication cost and reliability: cursor observe, queue delivery, one retry on transient failure", async () => {
  const { host, sessionOf, teamID } = await boot()
  const A = sessionOf("A")
  const B = sessionOf("B")

  // queue delivery waits for the recipient's idle boundary instead of steering mid-step
  const queued = await host.callTool("team_message", A, { to: "B", text: "no rush, read when you are at a step boundary", queue: true })
  assert.equal(queued.output.ok, true)
  assert.equal(host.lastInbox(B)?.delivery, "queue")

  // three messages, then observe with a cursor: only newer messages come back
  await host.callTool("team_message", A, { to: "B", text: "second" })
  await host.callTool("team_message", A, { to: "B", text: "third" })
  const full = await host.callTool("team_observe", B)
  assert.deepEqual(full.output.view.recentMessages.map((m: any) => m.seq), [1, 2, 3])
  const delta = await host.callTool("team_observe", B, { afterSeq: 1 })
  assert.deepEqual(delta.output.view.recentMessages.map((m: any) => m.seq), [2, 3])
  const nothing = await host.callTool("team_observe", B, { afterSeq: 3 })
  assert.deepEqual(nothing.output.view.recentMessages, [])
  const viaRpc = await host.callRpc("observe", { teamID, memberID: "B", afterSeq: 2 })
  assert.deepEqual(viaRpc.recentMessages.map((m: any) => m.seq), [3])

  // transient delivery failure: retried once, message still lands
  host.failDeliveries.set(B, 1)
  const retried = await host.callTool("team_message", A, { to: "B", text: "should survive one failure" })
  assert.equal(retried.output.ok, true)
  let state = await host.callRpc("get", { teamID })
  let last = state.messages[state.messages.length - 1]
  assert.equal(last.deliveries[0].ok, true)
  assert.ok(host.lastInbox(B)?.text.includes("should survive one failure"))

  // two failures in a row: recorded as delivery_failed, message still stored, no crash
  host.failDeliveries.set(B, 2)
  const failed = await host.callTool("team_message", A, { to: "B", text: "will be recorded as failed" })
  assert.equal(failed.output.ok, true)
  state = await host.callRpc("get", { teamID })
  last = state.messages[state.messages.length - 1]
  assert.equal(last.deliveries[0].ok, false)
  assert.match(last.deliveries[0].error, /simulated delivery failure/)
  assert.ok(host.events().some((e: any) => e.type === "message.delivery_failed"))
})

test("host adapter: object-shaped session calls, TokenUsage.Info totals, Location.Ref and ctx.options defaults", async () => {
  const host = new FakeOpenCode()
  host.options = { defaultTokenBudget: 1234, defaultMaxMessages: 7, ignored: "x" }
  const handle = await host.install()
  const created = await host.callRpc("create", {
    objective: GOAL_TEXT,
    acceptance: ACCEPTANCE,
    members: [
      { id: "A", name: "Ada" },
      { id: "B", name: "Bo" },
    ],
  })
  const teamID = created.teamID
  const state = await host.callRpc("get", { teamID })
  assert.equal(state.budget.tokenBudget, 1234)
  assert.equal(state.budget.maxMessages, 7)

  // Session.create receives a Location.Ref ({ directory }), not the whole Location.Info (which carries project/id)
  assert.deepEqual(host.createInputs[0].location, { directory: "/tmp/harmes-fake" })

  // usage: v2.7.0 TokenUsage.Info total = input + output + reasoning + cache.read + cache.write = 205
  const A = created.members.find((m: any) => m.id === "A").sessionID
  host.requireSession(A).tokens = { input: 100, output: 50, reasoning: 10, cache: { read: 40, write: 5 } }
  const view = await host.callRpc("observe", { teamID, memberID: "A", afterSeq: 0 })
  assert.equal(view.budget.tokensObserved, 205)

  // sumTokens accepts the canonical shape and legacy shapes
  assert.equal(sumTokens({ input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } }), 15)
  assert.equal(sumTokens({ input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 0 } }), 3)
  assert.equal(sumTokens({ total: 42, input: 1, output: 2 }), 3, "canonical usage fields win over a stale total")
  assert.equal(sumTokens({ total: 42 }), 42)
  assert.equal(sumTokens(7), 7)
  assert.equal(sumTokens(undefined), undefined)

  // observed usage crossing the budget still exhausts the team, with the reward set to 0
  host.requireSession(A).tokens = { input: 1000, output: 200, reasoning: 0, cache: { read: 40, write: 0 } }
  await host.callRpc("observe", { teamID, memberID: "A", afterSeq: 0 })
  const after = await host.callRpc("get", { teamID })
  assert.equal(after.status, "budget_exhausted")
  assert.equal(after.reward, 0)
  await handle.dispose()
})

test("host events: member status follows the session execution lifecycle; deleted sessions go offline", async () => {
  const { host, sessionOf, teamID } = await boot()
  const A = sessionOf("A")
  const B = sessionOf("B")
  const memberOf = async (id: string) => (await host.callRpc("get", { teamID })).members.find((m: any) => m.id === id)

  host.pushEvent("session.execution.started", { sessionID: A })
  await waitFor(async () => (await memberOf("A")).status === "working", "A busy")
  assert.ok(host.events().some((e: any) => e.type === "member.busy" && e.memberID === "A"))

  host.pushEvent("session.execution.succeeded", { sessionID: A })
  await waitFor(async () => (await memberOf("A")).status === "available", "A idle")
  assert.ok(host.events().some((e: any) => e.type === "member.idle" && e.memberID === "A"))

  // a member holding a claimed task stays "working" when its execution finishes
  await host.callTool("team_create_task", A, { title: "held work" })
  await host.callTool("team_claim", A, { task: "t1" })
  host.pushEvent("session.execution.started", { sessionID: A })
  host.pushEvent("session.execution.succeeded", { sessionID: A })
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal((await memberOf("A")).status, "working")

  // unrelated event types are filtered out by the subscription and change nothing
  host.pushEvent("session.updated", { sessionID: A })

  // a deleted session goes offline and is never interrupted again
  host.pushEvent("session.deleted", { sessionID: B })
  await waitFor(async () => (await memberOf("B")).status === "offline", "B offline")
  const before = host.requireSession(B).interrupts
  await host.callRpc("cancel", { teamID, reason: "test" })
  assert.equal(host.requireSession(B).interrupts, before)
})

test("pause/resume and audit: pause interrupts and blocks mutations, resume wakes the team, user actions carry an actor", async () => {
  const { host, sessionOf, teamID } = await boot()
  const A = sessionOf("A")
  const C = sessionOf("C")
  await host.callTool("team_create_task", A, { title: "work" })
  await host.callTool("team_claim", A, { task: "t1" })

  const paused = await host.callRpc("pause", { teamID, reason: "waiting for user input", actor: "cli:alice" })
  assert.equal(paused.status, "paused")
  for (const member of ["A", "B", "C"]) assert.equal(host.requireSession(sessionOf(member)).interrupts, 1)
  let state = await host.callRpc("get", { teamID })
  const pauseEvent = state.events.find((e: any) => e.type === "team.paused")
  assert.equal(pauseEvent.data.actor, "cli:alice")
  assert.equal(pauseEvent.data.reason, "waiting for user input")
  // Every interrupted member is recorded; pause does not fabricate offline/idle status.
  const interrupted = state.events.filter((e: any) => e.type === "member.interrupted")
  assert.deepEqual(interrupted.map((e: any) => e.memberID), ["A", "B", "C"])
  assert.ok(interrupted.every((e: any) => e.data?.why === "paused"))
  assert.equal(state.members.find((m: any) => m.id === "A").status, "working", "the claimed task stays visible while paused")
  assert.equal(state.members.find((m: any) => m.id === "B").status, "available")

  // mutations are rejected while paused
  const blocked = await host.callTool("team_create_task", A, { title: "nope" })
  assert.equal(blocked.output.ok, false)
  assert.equal(blocked.output.error.code, "team_not_running")
  const tellBlocked = await host.callRpc("tell", { teamID, to: "A", text: "hi" }).then(
    () => "ok",
    (error: any) => error.code,
  )
  assert.equal(tellBlocked, "team_not_running")

  // the user can still change the goal while paused, and the change is audited
  const goal = await host.callRpc("setGoal", { teamID, objective: "Refined goal", actor: "cli:alice" })
  assert.equal(goal.goal.version, 2)
  state = await host.callRpc("get", { teamID })
  assert.equal(state.events.find((e: any) => e.type === "goal.updated").data.actor, "cli:alice")

  // resume notifies the team and reopens mutations
  const resumed = await host.callRpc("resume", { teamID, actor: "cli:alice" })
  assert.equal(resumed.status, "running")
  state = await host.callRpc("get", { teamID })
  assert.equal(state.events.find((e: any) => e.type === "team.resumed").data.actor, "cli:alice")
  assert.deepEqual(
    state.events.filter((e: any) => e.type === "member.resumed").map((e: any) => e.memberID),
    ["A", "B", "C"],
  )
  assert.match(host.lastInbox(A)?.text ?? "", /resumed/)
  const again = await host.callTool("team_create_task", A, { title: "after resume" })
  assert.equal(again.output.ok, true)

  // A session deleted while paused still goes offline; resume does not wake or notify it.
  await host.callRpc("pause", { teamID, reason: "break", actor: "cli:alice" })
  host.pushEvent("session.deleted", { sessionID: C })
  await waitFor(
    async () => (await host.callRpc("get", { teamID })).members.find((m: any) => m.id === "C").status === "offline",
    "C offline while paused",
  )
  const resumedAgain = await host.callRpc("resume", { teamID, actor: "cli:alice" })
  assert.equal(resumedAgain.status, "running")
  state = await host.callRpc("get", { teamID })
  const resumedEvents = state.events.filter((e: any) => e.type === "member.resumed")
  assert.equal(resumedEvents.length, 5, "3 from the first resume + 2 from the second (C is offline)")
  assert.equal(resumedEvents.filter((e: any) => e.memberID === "C").length, 1)
  const resumedNoticesC = host.inbox(C).filter((item: any) => /resumed/.test(item.text))
  assert.equal(resumedNoticesC.length, 1, "the offline member is not woken again")

  // resuming a running team is a no-op; pause from running then cancel is audited
  assert.equal((await host.callRpc("resume", { teamID })).status, "running")
  await host.callRpc("pause", { teamID, reason: "break", actor: "cli:alice" })
  const cancelled = await host.callRpc("cancel", { teamID, reason: "done for today", actor: "cli:alice" })
  assert.equal(cancelled.status, "cancelled")
  state = await host.callRpc("get", { teamID })
  assert.equal(state.events.find((e: any) => e.type === "team.cancelled").data.actor, "cli:alice")
  const cannotResume = await host.callRpc("resume", { teamID }).then(
    () => "ok",
    (error: any) => error.code,
  )
  assert.equal(cannotResume, "team_not_paused")

  // tell records the actor on its message event
  const second = await boot()
  await second.host.callRpc("tell", { teamID: second.teamID, to: "A", text: "hello team", actor: "cli:bob" })
  const told = await second.host.callRpc("get", { teamID: second.teamID })
  assert.equal(told.events.find((e: any) => e.type === "message" && e.messageID === "m1").data.actor, "cli:bob")
})

// The real host converts a tool's Standard Schema to JSON Schema when registering it
// (packages/core/src/tool/runtime.ts: standardJsonSchema). Without ~standard.jsonSchema
// every team_* tool is skipped with "Schema vendor ... does not support JSON Schema conversion".
test("every team tool exposes Standard JSON Schema (draft 2020-12) for real host registration", async () => {
  const { buildToolSpecs } = await import("../src/core/tools.ts")
  const specs = buildToolSpecs({} as never)
  assert.equal(specs.length, 27)
  for (const spec of specs) {
    const input = spec.input["~standard"].jsonSchema.input({ target: "draft-2020-12" }) as Record<string, unknown>
    assert.equal(input.type, "object", `${spec.name} input type`)
    assert.equal(typeof input.properties, "object", `${spec.name} input properties`)
    assert.ok(Array.isArray(input.required), `${spec.name} input required`)
    const output = spec.output["~standard"].jsonSchema.output({ target: "draft-2020-12" }) as Record<string, unknown>
    assert.equal(typeof output, "object", `${spec.name} output schema`)
  }
  const observe = specs.find((spec) => spec.name === "observe")!
  const observeJson = observe.input["~standard"].jsonSchema.input({ target: "draft-2020-12" }) as Record<string, any>
  assert.deepEqual(observeJson.required, [])
  assert.equal(observeJson.properties.afterSeq.type, "number")
  const message = specs.find((spec) => spec.name === "message")!
  const messageJson = message.input["~standard"].jsonSchema.input({ target: "draft-2020-12" }) as Record<string, any>
  assert.deepEqual([...messageJson.required].sort(), ["text", "to"])
  assert.equal(messageJson.properties.refs.type, "array")
  assert.equal(messageJson.properties.refs.items.type, "string")
})

test("addressing: member messages accept a canonical id or an exact display name; ambiguous names require ids", async () => {
  const { host, sessionOf } = await boot()
  const A = sessionOf("A")
  const B = sessionOf("B")

  const byName = await host.callTool("team_message", A, { to: "Bo", text: "hello by name" })
  assert.equal(byName.output.ok, true)
  assert.deepEqual(byName.output.to, ["B"], "the canonical member id is stored and delivered")
  assert.ok(host.lastInbox(B)?.text.includes("hello by name"))

  const byLower = await host.callTool("team_message", A, { to: "bo", text: "case-insensitive" })
  assert.equal(byLower.output.ok, true)
  assert.deepEqual(byLower.output.to, ["B"])

  const self = await host.callTool("team_message", A, { to: "Ada", text: "to myself" })
  assert.equal(self.output.error.code, "cannot_message_self")

  const unknown = await host.callTool("team_message", A, { to: "Zed", text: "?" })
  assert.equal(unknown.output.error.code, "member_not_found")
  assert.match(unknown.output.error.message, /valid members: A \(Ada\), B \(Bo\), C \(Cy\)/)

  // duplicate display names are ambiguous: the error lists the ids to use instead
  const host2 = new FakeOpenCode()
  await host2.install()
  const created = await host2.callRpc("create", {
    objective: "ambiguous names",
    acceptance: ["a"],
    constraints: [],
    members: [
      { id: "A", name: "Ada" },
      { id: "B", name: "Ada" },
    ],
    tokenBudget: 1000,
    maxMessages: 10,
  })
  const sidA = created.members[0].sessionID
  const ambiguous = await host2.callTool("team_message", sidA, { to: "Ada", text: "which one" })
  assert.equal(ambiguous.output.error.code, "ambiguous_member")
  assert.match(ambiguous.output.error.message, /A, B/)
})

test("tasks: creating a task notifies the other members as a runtime notice, not as a budgeted message", async () => {
  const { host, teamID, sessionOf } = await boot()
  const A = sessionOf("A")
  const B = sessionOf("B")
  const C = sessionOf("C")
  const inboxBefore = host.inbox(A).length

  const created = await host.callTool("team_create_task", A, { title: "Write the CLI entry point" })
  assert.equal(created.output.ok, true)
  assert.equal(created.output.taskID, "t1")

  const noticeB = host.lastInbox(B)
  assert.ok(noticeB, "other members receive a notice")
  assert.equal((noticeB!.metadata?.harmes as any).kind, "notice")
  assert.equal((noticeB!.metadata?.harmes as any).taskID, "t1")
  assert.ok(noticeB!.text.includes("new task t1"))
  assert.ok(noticeB!.text.includes("Write the CLI entry point"))
  assert.ok(host.lastInbox(C)?.text.includes("new task t1"))
  assert.equal(host.inbox(A).length, inboxBefore, "the creator is not notified")

  const state = await host.callRpc("get", { teamID })
  assert.equal(state.budget.messagesSpent, 0, "notices are not charged to the message budget")
  assert.equal(state.messages.length, 0)
  assert.ok(state.events.some((event: any) => event.type === "task.created"))

  // observing while holding a claimed task reminds the owner how the task can ever close
  await host.callTool("team_claim", B, { task: "t1" })
  const view = await host.callTool("team_observe", B)
  assert.match(view.content, /You currently own t1 \[claimed\]/)
  assert.match(view.content, /team_complete/)
  assert.match(view.content, /team_verify/)
})

test("observe replay: compact preview, verbatim body and evidence for recipient and sender only", async (t) => {
  const { host, handle, sessionOf } = await boot()
  t.after(() => handle.dispose())
  const A = sessionOf("A")
  const B = sessionOf("B")
  const C = sessionOf("C")
  const text = `private note ${"正文".repeat(100)}\n  final line`
  const evidence = `proof\n  ${"x".repeat(180)}\nproof end`
  await host.callTool("team_message", A, { to: "B", text, evidence, refs: ["src/example.ts:17"] })

  const preview = (await host.callTool("team_observe", B)).content ?? ""
  assert.doesNotMatch(preview, /final line|proof end/)
  assert.match(preview, /private note[\s\S]*(?:markRead\s*[:=]\s*true|afterSeq\s*[:=]\s*0)/)
  for (const input of [{}, { afterSeq: 0, markRead: true }]) {
    const hidden = await host.callTool("team_observe", C, input)
    assert.doesNotMatch(hidden.content ?? "", /private note|proof|example\.ts/)
    assert.deepEqual(hidden.output.view.recentMessages, [])
  }

  const sent = await host.callTool("team_observe", A, { afterSeq: 0, markRead: true })
  assert.equal(sent.output.view.read.count, 0)
  const read = await host.callTool("team_observe", B, { markRead: true })
  assert.deepEqual(read.output.view.read.messageIDs, ["m1"])
  const replay = await host.callTool("team_observe", B, { afterSeq: 0 })
  for (const { content } of [sent, read, replay]) {
    assert.ok(content?.includes(text))
    assert.ok(content.includes(evidence))
    assert.match(content, /#1 A -> B .*refs=\[src\/example\.ts:17\]/)
  }
  assert.doesNotMatch((await host.callTool("team_observe", B)).content ?? "", /private note|proof/)
})

test("observe replay: page 52 messages by visible sequence and acknowledge each returned recipient once", async (t) => {
  const { host, handle, sessionOf, teamID } = await boot()
  t.after(() => handle.dispose())
  const A = sessionOf("A")
  const B = sessionOf("B")
  const C = sessionOf("C")
  for (let seq = 1; seq <= 52; seq++) {
    await host.callTool("team_message", A, { to: "B", text: `body-${seq}` })
  }
  const page = (afterSeq: number) => host.callTool("team_observe", B, { afterSeq, markRead: true })
  const first = await page(0)
  const view = first.output.view
  assert.equal(view.cursor.messageSeq, 52)
  assert.equal(view.cursor.nextAfterSeq, 50)
  assert.equal(view.cursor.hasMore, true)
  assert.match(first.content ?? "", /afterSeq\s*[:=]\s*50\b/)
  assert.doesNotMatch(first.content ?? "", /body-5[12]/)
  assert.deepEqual(view.read.messageIDs, Array.from({ length: 50 }, (_, i) => `m${i + 1}`))
  assert.deepEqual(view.unread.messageIDs, ["m51", "m52"])
  assert.equal((await page(0)).output.view.read.count, 0)

  const last = await page(view.cursor.nextAfterSeq)
  assert.deepEqual(last.output.view.read.messageIDs, ["m51", "m52"])
  assert.match(last.content ?? "", /body-51[\s\S]*body-52/)
  assert.equal(last.output.view.cursor.nextAfterSeq, 52)
  assert.equal(last.output.view.cursor.hasMore, false)
  const state = await host.callRpc("get", { teamID })
  assert.equal(state.events.filter((e: any) => e.type === "message.read").length, 52)
  assert.equal(state.budget.messagesSpent, 52)

  // C's first visible message comes after more than a full page of private traffic.
  await host.callTool("team_message", A, { to: "C", text: "for C" })
  const onlyC = await host.callTool("team_observe", C, { afterSeq: 0, markRead: true })
  assert.deepEqual(onlyC.output.view.returnedMessageIDs, ["m53"])
  assert.equal(onlyC.output.view.cursor.hasMore, false)
  assert.equal((await page(2)).output.view.cursor.hasMore, false, "exactly 50 visible messages remain")
  const empty = (await page(52)).output.view
  assert.deepEqual(empty.returnedMessageIDs, [])
  assert.equal(empty.cursor.messageSeq, 53)
  assert.equal(empty.cursor.nextAfterSeq, 52)
  assert.equal(empty.cursor.hasMore, false)
})

test("read receipts: unread counts, explicit markRead, dedupe, broadcast, handoff and message.read events", async () => {
  const { host, sessionOf, teamID } = await boot()
  const A = sessionOf("A")
  const B = sessionOf("B")
  const C = sessionOf("C")

  // A sends a direct message to B and a broadcast to everyone else.
  await host.callTool("team_message", A, { to: "B", text: "direct to B" })
  await host.callTool("team_broadcast", A, { text: "broadcast to all", kind: "broadcast" })

  // A authored both, so A has no unread; B has 2 unread (direct + broadcast), C has 1 (broadcast).
  const viewA = (await host.callTool("team_observe", A)).output.view
  assert.equal(viewA.unread.count, 0)
  assert.deepEqual(viewA.unread.messageIDs, [])
  const memberUnread = Object.fromEntries(viewA.members.map((m: any) => [m.id, m.unread]))
  assert.deepEqual(memberUnread, { A: 0, B: 2, C: 1 })
  // Plain observe does not create read receipts.
  assert.deepEqual(viewA.recentMessages.map((m: any) => m.readBy), [[], []])

  // Plain observe shows unread counts without marking anything read.
  const beforeReadB = await host.callTool("team_observe", B)
  assert.equal(beforeReadB.output.view.unread.count, 2)
  assert.deepEqual(beforeReadB.output.view.unread.messageIDs, ["m1", "m2"])
  assert.match(beforeReadB.content, /Unread for you: 2 \(m1, m2\)/)
  assert.equal(beforeReadB.output.view.read, undefined)

  // markRead records receipts for exactly B's unread messages and reports what it marked.
  const readB = await host.callTool("team_observe", B, { markRead: true })
  assert.equal(readB.output.ok, true)
  assert.deepEqual(readB.output.view.read, { count: 2, messageIDs: ["m1", "m2"] })
  assert.equal(readB.output.view.unread.count, 0)
  assert.match(readB.content, /Marked read: 2 \(m1, m2\)/)

  // Re-reading is idempotent: no duplicate receipts, no new message.read events.
  const state1 = await host.callRpc("get", { teamID })
  assert.equal(state1.events.filter((e: any) => e.type === "message.read").length, 2)
  assert.deepEqual(state1.messages[0].reads.map((r: any) => r.memberID), ["B"])
  assert.deepEqual(state1.messages[1].reads.map((r: any) => r.memberID), ["B"])
  const readAgain = await host.callTool("team_observe", B, { markRead: true })
  assert.deepEqual(readAgain.output.view.read, { count: 0, messageIDs: [] })
  const state2 = await host.callRpc("get", { teamID })
  assert.equal(state2.events.filter((e: any) => e.type === "message.read").length, 2)
  assert.equal(state2.messages[0].reads.length, 1)

  // C still has only the broadcast unread; reading it marks m2 only.
  const readC = await host.callTool("team_observe", C, { markRead: true })
  assert.deepEqual(readC.output.view.read, { count: 1, messageIDs: ["m2"] })
  // The sender sees who has read each message.
  const viewA2 = (await host.callTool("team_observe", A)).output.view
  assert.deepEqual(viewA2.recentMessages.map((m: any) => m.readBy), [["B"], ["B", "C"]])
  // Read receipts do not consume message budget.
  const state3 = await host.callRpc("get", { teamID })
  assert.equal(state3.budget.messagesSpent, 2)

  // Handoff message is addressed to the recipient and tracked like any other message.
  await host.callTool("team_create_task", A, { title: "hand off me" })
  await host.callTool("team_claim", B, { task: "t1" })
  const handed = await host.callTool("team_handoff", B, { task: "t1", to: "C", note: "context for C" })
  assert.equal(handed.output.ok, true)
  const unreadC = (await host.callTool("team_observe", C)).output.view
  assert.deepEqual(unreadC.unread.messageIDs, ["m3"])
  const readC2 = await host.callTool("team_observe", C, { markRead: true })
  assert.deepEqual(readC2.output.view.read, { count: 1, messageIDs: ["m3"] })
  const state4 = await host.callRpc("get", { teamID })
  const handoffMessage = state4.messages.find((m: any) => m.id === "m3")
  assert.equal(handoffMessage.performative, "handoff")
  assert.deepEqual(handoffMessage.reads.map((r: any) => r.memberID), ["C"])
  assert.ok(
    state4.events.some(
      (e: any) => e.type === "message.read" && e.messageID === "m3" && e.memberID === "C" && e.data?.via === "observe",
    ),
  )

  // RPC observe accepts markRead too.
  await host.callTool("team_message", A, { to: "B", text: "rpc read check" })
  const viaRpc = await host.callRpc("observe", { teamID, memberID: "B", markRead: true })
  assert.deepEqual(viaRpc.read, { count: 1, messageIDs: ["m4"] })
  assert.equal(viaRpc.unread.count, 0)

  // Legacy messages (no reads field) count as unread for every recipient.
  const legacy = await host.callRpc("get", { teamID })
  delete legacy.messages[0].reads
  host.storageData.set(`team/${teamID}`, legacy)
  const legacyView = await host.callTool("team_observe", B)
  assert.ok(legacyView.output.view.unread.messageIDs.includes("m1"))

  // Frozen teams (cancelled) stay read-only: markRead records nothing and appends no events.
  await host.callRpc("cancel", { teamID, reason: "test cancel" })
  const eventsBeforeFrozenRead = (await host.callRpc("get", { teamID })).events.length
  const frozenRead = await host.callTool("team_observe", B, { markRead: true })
  assert.deepEqual(frozenRead.output.view.read, { count: 0, messageIDs: [] })
  const afterFrozenRead = await host.callRpc("get", { teamID })
  assert.equal(afterFrozenRead.events.length, eventsBeforeFrozenRead)
  assert.equal(afterFrozenRead.messages[0].reads, undefined)
})

test("view: observe output contains no undefined property values (real-host RPC JSON encoding rejects undefined)", async () => {
  const { host, sessionOf } = await boot()
  const view = (await host.callTool("team_observe", sessionOf("A"))).output.view
  const walk = (value: unknown, path: string): void => {
    if (value === null || typeof value !== "object") {
      assert.notEqual(value, undefined, `${path} must not be undefined`)
      return
    }
    if (Array.isArray(value)) {
      value.forEach((entry, index) => walk(entry, `${path}[${index}]`))
      return
    }
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) walk(entry, `${path}.${key}`)
  }
  walk(view, "view")
  // JSON round-trip is lossless: the real host encodes the RPC response as JSON
  assert.deepEqual(JSON.parse(JSON.stringify(view)), view)
  assert.equal(view.status, "running")
  assert.equal(view.tasks.length, 0)
  assert.equal(view.you.id, "A")
})

test("member lifecycle: task transitions emit busy/idle events, offline members cannot act or receive handoffs, completion leaves them offline", async () => {
  const { host, sessionOf, teamID } = await boot()
  const A = sessionOf("A")
  const B = sessionOf("B")
  const C = sessionOf("C")
  const stateOf = async () => host.callRpc("get", { teamID })
  const memberOf = async (id: string) => (await stateOf()).members.find((m: any) => m.id === id)

  // claim: available -> working emits member.busy with reason task_claimed
  await host.callTool("team_create_task", A, { title: "t1" })
  await host.callTool("team_create_task", A, { title: "t2" })
  await host.callTool("team_claim", A, { task: "t1" })
  let state = await stateOf()
  const claimed = state.events.filter((e: any) => e.type === "member.busy" && e.data?.reason === "task_claimed")
  assert.equal(claimed.length, 1)
  assert.equal(claimed[0].memberID, "A")
  assert.equal(claimed[0].data.taskID, "t1")
  assert.equal(claimed[0].data.status, "working")
  assert.equal((await memberOf("A")).status, "working")

  // release: working -> available emits member.idle with reason task_released
  await host.callTool("team_release", A, { task: "t1", reason: "pausing" })
  state = await stateOf()
  assert.ok(
    state.events.some(
      (e: any) => e.type === "member.idle" && e.memberID === "A" && e.data?.reason === "task_released" && e.data?.taskID === "t1",
    ),
  )
  assert.equal((await memberOf("A")).status, "available")

  // handoff: A working -> available (handoff_out), B available -> working (handoff_in)
  await host.callTool("team_claim", A, { task: "t1" })
  const handed = await host.callTool("team_handoff", A, { task: "t1", to: "B", note: "take t1" })
  assert.equal(handed.output.ok, true)
  state = await stateOf()
  assert.ok(state.events.some((e: any) => e.type === "member.idle" && e.memberID === "A" && e.data?.reason === "handoff_out"))
  assert.ok(
    state.events.some(
      (e: any) => e.type === "member.busy" && e.memberID === "B" && e.data?.reason === "handoff_in" && e.data?.taskID === "t1",
    ),
  )
  assert.equal((await memberOf("A")).status, "available")
  assert.equal((await memberOf("B")).status, "working")

  // complete: working -> available emits member.idle with reason task_completed
  await host.callTool("team_complete", B, { task: "t1", summary: "t1 done" })
  state = await stateOf()
  assert.ok(
    state.events.some(
      (e: any) => e.type === "member.idle" && e.memberID === "B" && e.data?.reason === "task_completed" && e.data?.taskID === "t1",
    ),
  )
  assert.equal((await memberOf("B")).status, "available")

  // C's session is deleted: the member goes offline with a reason
  host.pushEvent("session.deleted", { sessionID: C })
  await waitFor(async () => (await memberOf("C")).status === "offline", "C offline")
  state = await stateOf()
  assert.ok(state.events.some((e: any) => e.type === "member.offline" && e.memberID === "C" && e.data?.reason === "session deleted"))

  // an offline member cannot act, and nobody can hand it a task
  const claimByC = await host.callTool("team_claim", C, { task: "t2" })
  assert.equal(claimByC.output.ok, false)
  assert.equal(claimByC.output.error.code, "member_offline")
  const sendByC = await host.callTool("team_message", C, { to: "A", text: "still here?" })
  assert.equal(sendByC.output.error.code, "member_offline")
  await host.callTool("team_claim", A, { task: "t2" })
  const handoffToC = await host.callTool("team_handoff", A, { task: "t2", to: "C", note: "nope" })
  assert.equal(handoffToC.output.ok, false)
  assert.equal(handoffToC.output.error.code, "member_offline")

  // A verifies B's t1 (cross-verification) -> team still running because t2 is open
  const verifiedT1 = await host.callTool("team_verify", A, { task: "t1", evidence: "checked t1" })
  assert.equal(verifiedT1.output.ok, true)
  assert.equal((await stateOf()).status, "running")

  // complete + verify t2 -> team completes; active members become idle, offline C stays offline
  await host.callTool("team_complete", A, { task: "t2", summary: "t2 done" })
  await host.callTool("team_verify", B, { task: "t2", evidence: "checked t2" })
  await waitFor(async () => (await stateOf()).status === "completed", "team completed after finalization")
  state = await stateOf()
  assert.equal(state.status, "completed")
  assert.equal(state.reward, 1)
  assert.equal((await memberOf("A")).status, "idle")
  assert.equal((await memberOf("B")).status, "idle")
  assert.equal((await memberOf("C")).status, "offline")
  const completedIdle = state.events.filter((e: any) => e.type === "member.idle" && e.data?.reason === "team_completed")
  assert.deepEqual(completedIdle.map((e: any) => e.memberID).sort(), ["A", "B"])
  const completedIndex = state.events.findIndex((e: any) => e.type === "team.completed")
  assert.ok(state.events.indexOf(completedIdle[0]) > completedIndex, "member.idle(team_completed) follows team.completed")
})

test("create: initial tasks are recorded as task.created and announced to the other members after the brief", async () => {
  const host = new FakeOpenCode()
  await host.install()
  const created = await host.callRpc("create", {
    objective: "initial tasks",
    acceptance: ["a"],
    constraints: [],
    members: [
      { id: "A", name: "Ada" },
      { id: "B", name: "Bo" },
    ],
    tasks: [{ id: "t1", title: "first initial task" }, { title: "second initial task", deps: ["t1"] }],
    tokenBudget: 1000,
    maxMessages: 10,
  })
  const sessionOf = (id: string): string => created.members.find((m: any) => m.id === id).sessionID
  const state = await host.callRpc("get", { teamID: created.teamID })
  const createdEvents = state.events.filter((e: any) => e.type === "task.created")
  assert.deepEqual(createdEvents.map((e: any) => [e.taskID, e.memberID]), [
    ["t1", "A"],
    ["t2", "A"],
  ])
  const teamCreatedIndex = state.events.findIndex((e: any) => e.type === "team.created")
  assert.ok(state.events.findIndex((e: any) => e.type === "task.created") > teamCreatedIndex)

  const inboxB = host.inbox(sessionOf("B"))
  const briefIndex = inboxB.findIndex((item) => (item.metadata?.harmes as any)?.kind === "brief")
  const noticeIndex = (taskID: string) =>
    inboxB.findIndex((item) => (item.metadata?.harmes as any)?.kind === "notice" && (item.metadata?.harmes as any)?.taskID === taskID)
  assert.ok(briefIndex >= 0, "the brief is delivered first")
  assert.ok(noticeIndex("t1") > briefIndex, "task notice follows the brief")
  assert.ok(noticeIndex("t2") > noticeIndex("t1"), "notices keep task creation order")
  assert.ok(inboxB[noticeIndex("t1")].text.includes("new task t1"))
  assert.ok(inboxB[noticeIndex("t2")].text.includes("deps: t1"))
  assert.ok(!host.inbox(sessionOf("A")).some((item) => (item.metadata?.harmes as any)?.kind === "notice"), "creator is not notified")
  assert.equal(state.budget.messagesSpent, 0, "task notices are not charged to the message budget")
  assert.equal(state.messages.length, 0)
})

test("v0.4 manager: an ordinary session calls team_create, inherits its model/agent, manages and lists only its own teams", async () => {
  const host = new FakeOpenCode()
  const handle = await host.install()
  const user = host.createUserSession({ agent: "build", model: { providerID: "stub", id: "stub-model" } })
  const other = host.createUserSession({ agent: "build" })

  // Permission assert carries the management action before the handler runs.
  const created = await host.callTool("team_create", user.id, {
    objective: "Build a personal knowledge base",
    acceptance: ["add/list/search work", "tests pass"],
  })
  assert.equal(created.output.ok, true, JSON.stringify(created.output))
  const teamID = created.output.teamID
  assert.equal(created.output.members.length, 3, "default member count is 3")
  assert.deepEqual(created.output.members.map((m: any) => m.id), ["A", "B", "C"])
  assert.equal(created.output.budget.tokenBudget, 200000)
  assert.equal(created.output.budget.maxMessages, 200)
  assert.ok(
    host.permissionCalls.some(
      (call) => call.action === "harmes_team_manage" && call.sessionID === user.id && Array.isArray(call.resources) && call.resources.includes("create"),
    ),
    "team_create asserts the independent harmes_team_manage permission",
  )

  // Members inherit the manager's agent/model and are real root sessions with a shared brief.
  const state = await host.callRpc("get", { teamID })
  assert.equal(state.manager.sessionID, user.id)
  assert.equal(state.manager.agent, "build")
  assert.deepEqual(state.manager.model, { providerID: "stub", id: "stub-model" })
  for (const member of state.members) {
    const session = host.requireSession(member.sessionID)
    assert.equal(session.agent, "build")
    assert.deepEqual(session.model, { providerID: "stub", id: "stub-model" })
    assert.equal(session.metadata?.harmes?.teamID, teamID)
    assert.equal(session.metadata?.harmes?.kind, "member")
    assert.equal(host.inbox(member.sessionID).filter((item) => (item.metadata?.harmes as any)?.kind === "brief").length, 1)
  }

  // list / status are scoped to the manager session; other sessions see nothing and cannot manage it.
  const listed = await host.callTool("team_list", user.id)
  assert.equal(listed.output.teams.length, 1)
  assert.equal(listed.output.teams[0].teamID, teamID)
  assert.equal(listed.output.teams[0].status, "running")
  assert.deepEqual((await host.callTool("team_list", other.id)).output.teams, [])
  const status = await host.callTool("team_status", user.id, { teamID })
  assert.equal(status.output.team.teamID, teamID)
  assert.equal(status.output.team.manager.sessionID, user.id)
  assert.equal(status.output.team.members.length, 3)
  assert.match(status.content, /Manager session:/)
  const memberSession = state.members[0].sessionID
  const notManager = await host.callTool("team_status", memberSession, { teamID })
  assert.equal(notManager.output.ok, false)
  assert.equal(notManager.output.error.code, "not_team_manager")
  for (const tool of ["team_pause", "team_resume", "team_cancel", "team_result"]) {
    const denied = await host.callTool(tool, memberSession, { teamID })
    assert.equal(denied.output.error?.code, "not_team_manager", `${tool} must reject non-managers`)
  }

  // A member session cannot create a nested team; the manager cannot exceed its active-team limit.
  const memberCreate = await host.callTool("team_create", memberSession, { objective: "nested", acceptance: ["x"] })
  assert.equal(memberCreate.output.ok, false)
  assert.equal(memberCreate.output.error.code, "member_cannot_create_team")
  const second = await host.callTool("team_create", user.id, { objective: "second", acceptance: ["x"] })
  assert.equal(second.output.error.code, "team_limit")

  // Budget caps cannot be bypassed by passing huge values.
  const tooRich = await host.callTool("team_create", other.id, { objective: "rich", acceptance: ["x"], tokenBudget: 2_000_000 })
  assert.equal(tooRich.output.error.code, "budget_limit")
  const tooChatty = await host.callTool("team_create", other.id, { objective: "chatty", acceptance: ["x"], maxMessages: 5000 })
  assert.equal(tooChatty.output.error.code, "budget_limit")

  // Pause / resume / cancel through the management tools; cancel delivers the final result.
  const paused = await host.callTool("team_pause", user.id, { teamID, reason: "manager pause" })
  assert.equal(paused.output.status, "paused")
  assert.equal((await host.callTool("team_resume", user.id, { teamID })).output.status, "running")
  const cancelled = await host.callTool("team_cancel", user.id, { teamID, reason: "manager cancel" })
  assert.equal(cancelled.output.status, "cancelled")
  assert.equal(cancelled.output.reward, 0)
  const resultNotice = host.inbox(user.id).find((item) => (item.metadata?.harmes as any)?.kind === "result")
  assert.ok(resultNotice, "cancelled team delivers a final result notice to the manager session")
  assert.equal((resultNotice!.metadata?.harmes as any).status, "cancelled")
  assert.ok(resultNotice!.text.includes("final result"))

  // Once the team is terminal the same manager can create another one.
  const third = await host.callTool("team_create", user.id, { objective: "third", acceptance: ["x"], members: 2, memberNames: ["Ada", "Bo"] })
  assert.equal(third.output.ok, true, JSON.stringify(third.output))
  assert.deepEqual(third.output.members.map((m: any) => [m.id, m.name]), [["A", "Ada"], ["B", "Bo"]])
  await handle.dispose()
})

test("v0.4 manager: permission denial is surfaced and member names/count are validated", async () => {
  const host = new FakeOpenCode()
  await host.install()
  const user = host.createUserSession({ agent: "build" })
  host.denyActions.add("harmes_team_manage")
  const denied = await host.callTool("team_create", user.id, { objective: "x", acceptance: ["y"] })
  assert.equal(denied.output.ok, false)
  assert.equal(denied.output.error.code, "permission_denied")
  host.denyActions.clear()
  const badNames = await host.callTool("team_create", user.id, { objective: "x", acceptance: ["y"], members: 2, memberNames: ["only-one"] })
  assert.equal(badNames.output.error.code, "invalid_members")
  const badCount = await host.callTool("team_create", user.id, { objective: "x", acceptance: ["y"], members: 99 })
  assert.equal(badCount.output.error.code, "invalid_members")
})

test("v0.4 result: completion delivers a final result notice to the manager and team_result returns the full record", async () => {
  const host = new FakeOpenCode()
  await host.install()
  const user = host.createUserSession({ agent: "build" })
  const created = await host.callTool("team_create", user.id, {
    objective: "team result delivery",
    acceptance: ["task done and verified"],
    tokenBudget: 5000,
    maxMessages: 20,
  })
  const teamID = created.output.teamID
  const state = await host.callRpc("get", { teamID })
  const A = state.members[0].sessionID
  const B = state.members[1].sessionID
  const C = state.members[2].sessionID

  await host.callTool("team_create_task", A, { title: "produce deliverable" })
  await host.callTool("team_claim", B, { task: "t1" })
  await host.callTool("team_complete", B, { task: "t1", summary: "wrote deliverable", evidence: "out/answer.txt" })
  const verified = await host.callTool("team_verify", A, { task: "t1", evidence: "checked out/answer.txt" })
  assert.equal(verified.output.ok, true)
  await waitFor(async () => (await host.callRpc("get", { teamID })).status === "completed", "team completed after finalization")

  const resultNotices = host.inbox(user.id).filter((item) => (item.metadata?.harmes as any)?.kind === "result")
  assert.equal(resultNotices.length, 1, "the final result is delivered exactly once")
  const notice = resultNotices[0]
  assert.equal((notice.metadata?.harmes as any).teamID, teamID)
  assert.equal((notice.metadata?.harmes as any).status, "completed")
  assert.equal((notice.metadata?.harmes as any).reward, 1)
  assert.ok(notice.text.includes("final result"))
  assert.ok(notice.text.includes("wrote deliverable"))
  assert.ok(notice.text.includes("checked out/answer.txt"))
  assert.ok(notice.text.includes("observed tokens"))

  const result = await host.callTool("team_result", user.id, { teamID })
  assert.equal(result.output.ok, true)
  const record = result.output.result
  assert.equal(record.status, "completed")
  assert.equal(record.reward, 1)
  assert.equal(record.tasks.length, 1)
  assert.equal(record.tasks[0].verifiedBy, "A")
  assert.equal(record.tasks[0].evidence, "out/answer.txt")
  assert.equal(record.collaboration.messages, 0)
  assert.ok(record.budget.tokenBudget === 5000)
  assert.ok(record.events.total > 0)
  assert.ok(record.manager.resultDeliveredAt > 0)
  assert.match(result.content, /final result: completed/)

  const status = await host.callTool("team_status", user.id, { teamID })
  assert.ok(status.output.team.resultDeliveredAt > 0)
  assert.match(status.content, /result delivered at/)

  // C's session was never used; completion must not wake members with a notice.
  assert.ok(!host.inbox(C).some((item) => (item.metadata?.harmes as any)?.kind === "notice" && item.text.includes("All tasks are verified")))
  // A second team_result read does not deliver the result again.
  await host.callTool("team_result", user.id, { teamID })
  assert.equal(host.inbox(user.id).filter((item) => (item.metadata?.harmes as any)?.kind === "result").length, 1)
})

test("v0.4 result: a failed result delivery is recorded, does not lose the state, and can be inspected", async () => {
  const host = new FakeOpenCode()
  await host.install()
  const user = host.createUserSession({ agent: "build" })
  const created = await host.callTool("team_create", user.id, { objective: "delivery failure", acceptance: ["x"], tokenBudget: 1000 })
  const teamID = created.output.teamID
  host.failDeliveries.set(user.id, 1)
  const cancelled = await host.callTool("team_cancel", user.id, { teamID, reason: "cancel with failing delivery" })
  assert.equal(cancelled.output.ok, true)
  const state = await host.callRpc("get", { teamID })
  assert.equal(state.status, "cancelled")
  assert.equal(state.manager.resultDeliveredAt, undefined)
  assert.match(String(state.manager.resultDeliveryError), /simulated delivery failure/)
  const failedEvents = state.events.filter((e: any) => e.type === "team.result_delivery_failed")
  assert.equal(failedEvents.length, 1)
  const status = await host.callTool("team_status", user.id, { teamID })
  assert.match(status.content, /result delivery failed/)
  const result = await host.callTool("team_result", user.id, { teamID })
  assert.equal(result.output.result.status, "cancelled")
  assert.match(String(result.output.result.manager.resultDeliveryError), /simulated delivery failure/)
})

test("v0.4 result: budget exhaustion also delivers the final result to the manager", async () => {
  const host = new FakeOpenCode()
  await host.install()
  const user = host.createUserSession({ agent: "build" })
  const created = await host.callTool("team_create", user.id, { objective: "tiny budget", acceptance: ["x"], tokenBudget: 100, maxMessages: 5 })
  const teamID = created.output.teamID
  const state = await host.callRpc("get", { teamID })
  const A = state.members[0].sessionID
  const session = host.requireSession(A)
  session.tokens.input = 500 // observed growth trips the breaker on the next sync
  const blocked = await host.callTool("team_create_task", A, { title: "over budget" })
  assert.equal(blocked.output.error?.code, "budget_exhausted")
  const finalState = await host.callRpc("get", { teamID })
  assert.equal(finalState.status, "budget_exhausted")
  const resultNotice = host.inbox(user.id).find((item) => (item.metadata?.harmes as any)?.kind === "result")
  assert.ok(resultNotice, "budget exhaustion delivers a result notice")
  assert.equal((resultNotice!.metadata?.harmes as any).status, "budget_exhausted")
  assert.equal((resultNotice!.metadata?.harmes as any).reward, 0)
})

test("v0.4 file locks: conflicting locks are rejected, paths are normalized, and locks release on complete/handoff/offline", async () => {
  const { host, sessionOf, teamID } = await boot()
  const A = sessionOf("A")
  const B = sessionOf("B")
  const C = sessionOf("C")
  const stateOf = async () => host.callRpc("get", { teamID })

  await host.callTool("team_create_task", A, { title: "edit shared module" })
  assert.equal((await host.callTool("team_claim", A, { task: "t1" })).output.ok, true)

  const locked = await host.callTool("team_lock_file", A, { path: "./src\\app.ts", task: "t1", note: "editing" })
  assert.equal(locked.output.ok, true)
  assert.equal(locked.output.path, "src/app.ts")
  assert.equal(locked.output.created, true)

  // Same path spelled differently conflicts for another member.
  const conflict = await host.callTool("team_lock_file", B, { path: "SRC//app.ts" })
  assert.equal(conflict.output.ok, false)
  assert.equal(conflict.output.error.code, "file_locked")
  assert.match(conflict.output.error.message, /locked by Ada \(A\)/)
  assert.equal((await stateOf()).events.filter((e: any) => e.type === "file.locked").length, 1)

  // The owner can re-lock (refresh note/task) and the view exposes the lock to everyone.
  const again = await host.callTool("team_lock_file", A, { path: "src/app.ts", task: "t1", note: "still editing" })
  assert.equal(again.output.created, false)
  const viewB = await host.callTool("team_observe", B)
  assert.deepEqual(viewB.output.view.fileLocks.map((lock: any) => [lock.path, lock.owner, lock.taskID]), [["src/app.ts", "A", "t1"]])

  // Completing the bound task releases its locks automatically.
  await host.callTool("team_complete", A, { task: "t1", summary: "edited app.ts", evidence: "src/app.ts" })
  assert.equal((await stateOf()).fileLocks.length, 0)
  assert.ok((await stateOf()).events.some((e: any) => e.type === "file.unlocked" && e.data?.reason === "task_completed"))

  // Handoff transfers task-bound locks to the recipient.
  await host.callTool("team_create_task", A, { title: "second edit" })
  await host.callTool("team_claim", A, { task: "t2" })
  await host.callTool("team_lock_file", A, { path: "docs/readme.md", task: "t2" })
  const handoff = await host.callTool("team_handoff", A, { task: "t2", to: "Bo", note: "continue editing" })
  assert.equal(handoff.output.ok, true)
  const afterHandoff = await stateOf()
  assert.deepEqual(afterHandoff.fileLocks.map((lock: any) => [lock.path, lock.owner, lock.taskID]), [["docs/readme.md", "B", "t2"]])
  assert.ok(afterHandoff.events.some((e: any) => e.type === "file.lock_transferred" && e.memberID === "B"))
  // B can now unlock what it received; C cannot.
  const notOwner = await host.callTool("team_unlock_file", C, { path: "docs/readme.md" })
  assert.equal(notOwner.output.error.code, "not_lock_owner")
  const unlocked = await host.callTool("team_unlock_file", B, { path: "docs/readme.md" })
  assert.deepEqual(unlocked.output.paths, ["docs/readme.md"])

  // Going offline releases all locks held by that member.
  await host.callTool("team_lock_file", C, { path: "data/notes.txt" })
  host.pushEvent("session.deleted", { sessionID: C })
  await waitFor(async () => (await stateOf()).fileLocks.length === 0, "locks released on offline")
  assert.ok((await stateOf()).events.some((e: any) => e.type === "file.unlocked" && e.data?.reason === "member_offline"))
})

test("v0.4 wakeups: notices are coalesced per member, rate limited, deduplicated and flushed as one synthetic", async () => {
  const host = new FakeOpenCode()
  const handle = await host.install({ noticeCoalesceMs: 15, noticeMinIntervalMs: 200, maxNoticeDeliveriesPerMinute: 20 })
  const user = host.createUserSession({ agent: "build" })
  const created = await host.callTool("team_create", user.id, { objective: "coalescing", acceptance: ["x"], tokenBudget: 5000, maxMessages: 50 })
  const teamID = created.output.teamID
  const state = await host.callRpc("get", { teamID })
  const A = state.members[0].sessionID
  const B = state.members[1].sessionID
  const C = state.members[2].sessionID
  const notices = (sessionID: string) =>
    host.inbox(sessionID).filter((item) => (item.metadata?.harmes as any)?.kind === "notice")

  // Three task creations in one burst -> one combined notice per recipient, not three wakeups.
  await host.callTool("team_create_task", A, { title: "task one" })
  await host.callTool("team_create_task", A, { title: "task two" })
  await host.callTool("team_create_task", A, { title: "task three" })
  await new Promise((resolve) => setTimeout(resolve, 60))
  await handle.runtime.flushNotices()
  const bNotices = notices(B)
  assert.equal(bNotices.length, 1, "burst notices are coalesced into a single delivery")
  const meta = bNotices[0].metadata?.harmes as any
  assert.equal(meta.count, 3)
  assert.deepEqual(meta.taskIDs, ["t1", "t2", "t3"])
  assert.ok(bNotices[0].text.includes("new task t1") && bNotices[0].text.includes("new task t3"))
  const coalescedEvents = (await host.callRpc("get", { teamID })).events.filter((e: any) => e.type === "notice.coalesced" && e.memberID === "B")
  assert.ok(coalescedEvents.length >= 1)

  // A burst right after a delivery is rate limited and deferred, then flushed as one batch.
  const before = notices(C).length
  await host.callTool("team_create_task", A, { title: "task four" })
  await host.callTool("team_create_task", A, { title: "task five" })
  await handle.runtime.flushNotices()
  assert.equal(notices(C).length, before + 1, "rate-limited burst becomes one delivery")
  const afterEvents = (await host.callRpc("get", { teamID })).events
  assert.ok(afterEvents.some((e: any) => e.type === "notice.rate_limited"), "rate limiting is recorded")

  // Identical pending notices are deduplicated: two quick pause/resume cycles enqueue the same
  // resume text before the batch flushes, so only one copy is delivered.
  await host.callTool("team_pause", user.id, { teamID })
  await host.callTool("team_resume", user.id, { teamID })
  await host.callTool("team_pause", user.id, { teamID })
  await host.callTool("team_resume", user.id, { teamID })
  await handle.runtime.flushNotices()
  const dedupedEvents = (await host.callRpc("get", { teamID })).events
  assert.ok(
    dedupedEvents.some((e: any) => e.type === "notice.deduplicated" && e.data?.reason === "identical_text"),
    "identical pending notices are deduplicated",
  )
  await handle.dispose()
})

test("v0.4 wakeups: an idle member is woken once per pending work set after its execution finishes", async () => {
  const { host, sessionOf, teamID } = await boot()
  const A = sessionOf("A")
  const B = sessionOf("B")
  await host.callTool("team_create_task", A, { title: "waiting work" })
  const inboxBefore = host.inbox(B).length
  host.pushEvent("session.execution.started", { sessionID: B })
  host.pushEvent("session.execution.succeeded", { sessionID: B })
  await waitFor(
    async () => (await host.callRpc("get", { teamID })).events.some((e: any) => e.type === "member.idle_wake" && e.memberID === "B"),
    "idle wake event",
  )
  const state = await host.callRpc("get", { teamID })
  const wakes = state.events.filter((e: any) => e.type === "member.idle_wake" && e.memberID === "B")
  assert.equal(wakes.length, 1)
  assert.deepEqual(wakes[0].data.openTasks, ["t1"])
  const wakeNotice = host.inbox(B).slice(inboxBefore).find((item) => (item.metadata?.harmes as any)?.kind === "notice" && item.text.includes("idle wake"))
  assert.ok(wakeNotice, "the idle member receives a wake notice")
  assert.ok(wakeNotice!.text.includes("t1"))

  // Same pending work + another finished execution -> no second wake (loop guard).
  host.pushEvent("session.execution.started", { sessionID: B })
  host.pushEvent("session.execution.succeeded", { sessionID: B })
  await waitFor(
    async () => (await host.callRpc("get", { teamID })).members.find((m: any) => m.id === "B")?.status === "available",
    "B back to available",
  )
  const again = await host.callRpc("get", { teamID })
  assert.equal(again.events.filter((e: any) => e.type === "member.idle_wake" && e.memberID === "B").length, 1, "unchanged pending work must not wake the member again")
})
