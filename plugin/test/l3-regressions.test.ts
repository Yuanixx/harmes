import test from "node:test"
import assert from "node:assert/strict"

import { FakeOpenCode } from "./fake-opencode.ts"
import type { HarmesInstallOptions } from "../src/install.ts"

const GOAL_TEXT = "Finish and verify the deliverable"
const ACCEPTANCE = ["answers verified", "evidence stored"]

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
    tasks?: Array<{ id?: string; title: string; deps?: string[] }>
  } = {},
) {
  const host = new FakeOpenCode()
  const handle = await host.install({
    finalizationQuietMs: 20,
    finalizationTimeoutMs: 800,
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
      ...(options.tasks ? { tasks: options.tasks } : {}),
    })
    assert.equal(created.output.ok, true, JSON.stringify(created.output))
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
      ...(options.tasks ? { tasks: options.tasks } : {}),
    })
    teamID = created.teamID
    A = created.members.find((m: any) => m.id === "A").sessionID
    B = created.members.find((m: any) => m.id === "B").sessionID
  }
  const tool = async (name: string, sessionID: string, input: unknown = {}) =>
    host.callTool(name.startsWith("team_") ? name : `team_${name}`, sessionID, input)
  const byMember = (memberID: string) => (memberID === "A" ? A : B)
  const memberTool = async (name: string, memberID: string, input: unknown = {}) =>
    tool(name, byMember(memberID), input)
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

function terminalSnapshot(state: any) {
  return JSON.stringify({
    status: state.status,
    reason: state.reason,
    reward: state.reward,
    outcome: state.outcome,
    settlement: state.settlement,
    usageIntegrity: state.usageIntegrity,
    budget: state.budget,
    tasks: state.tasks,
    messages: state.messages,
  })
}

test("L3 P0-1: final verifier execution is not interrupted until its host execution has finished", async () => {
  const { host, handle, teamID, B, memberTool, state } = await boot({
    installOptions: { finalizationQuietMs: 20, finalizationTimeoutMs: 600 },
  })
  try {
    await memberTool("create_task", "A", { title: "work" })
    await memberTool("claim", "A", { task: "t1" })
    await memberTool("complete", "A", { task: "t1", summary: "done", evidence: "e" })

    // Real host: the verifier's session is executing while team_verify runs.
    host.pushEvent("session.execution.started", { sessionID: B })
    await waitFor(async () => (await state()).members.find((m: any) => m.id === "B").status === "working", "B execution working")

    const verified = await memberTool("verify", "B", { task: "t1", evidence: "checked" })
    assert.equal(verified.output.ok, true)
    let current = await state()
    assert.equal(current.status, "finalizing")

    // While B's execution is still active, Harmes must not interrupt the verifier (which aborts
    // the host's tool result). Give an interrupting implementation time to demonstrate the bug.
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(host.requireSession(B).interrupts, 0, "must not interrupt an active verifier execution")
    assert.equal((await state()).status, "finalizing")

    // The host reports the verifier turn finished (tool result is persisted). Now the member can
    // be stopped/interrupted safely without aborting the verification tool part.
    host.pushEvent("session.execution.succeeded", { sessionID: B })
    await waitFor(() => host.requireSession(B).interrupts === 1, "interrupt after verifier execution finished")
    await waitFor(async () => (await state()).status === "completed", "settlement completes after verifier execution")
    current = await state()
    assert.equal(current.reward, 1)
    assert.equal(current.tasks.find((t: any) => t.id === "t1").status, "verified")
    const finalizingSeq = current.events.find((event: any) => event.type === "team.finalizing")?.seq
    const interrupted = current.events.find((event: any) => event.type === "member.interrupted" && event.memberID === "B")
    assert.ok(finalizingSeq !== undefined && interrupted?.seq > finalizingSeq)
    assert.equal(
      current.events.filter((event: any) => event.type === "team.completed").length,
      1,
      "completion is recorded once",
    )
  } finally {
    await handle.dispose()
  }
})

test("L3 P0-1: durable session step boundary permits stopping the verifier before the next model step", async () => {
  const { host, handle, B, memberTool, state } = await boot({
    installOptions: { finalizationQuietMs: 20, finalizationTimeoutMs: 600 },
  })
  try {
    await memberTool("create_task", "A", { title: "work" })
    await memberTool("claim", "A", { task: "t1" })
    await memberTool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
    host.pushEvent("session.execution.started", { sessionID: B })
    await waitFor(async () => (await state()).members.find((m: any) => m.id === "B").status === "working", "B execution working")

    const verified = await memberTool("verify", "B", { task: "t1", evidence: "checked" })
    assert.equal(verified.output.ok, true)
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal(host.requireSession(B).interrupts, 0, "still inside the verify step")

    // session.step.ended is published only after every tool call in the step reached durable
    // success/failure, so interrupting here stops the next model step without aborting team_verify.
    host.pushEvent("session.step.ended", { sessionID: B })
    await waitFor(() => host.requireSession(B).interrupts === 1, "interrupt at durable step boundary")
    await waitFor(async () => (await state()).status === "completed", "team completes after step-boundary interrupt")
    const current = await state()
    assert.equal(current.reward, 1)
    assert.equal(current.settlement.interruptFailures.length, 0)
    assert.equal(current.events.filter((event: any) => event.type === "team.completed").length, 1)
  } finally {
    await handle.dispose()
  }
})

test("L3 P0-1: concurrent final verifiers are each interrupted only after their own execution finishes", async () => {
  const { host, handle, A, B, memberTool, state } = await boot({
    installOptions: { finalizationQuietMs: 20, finalizationTimeoutMs: 800 },
  })
  try {
    await memberTool("create_task", "A", { title: "task one" })
    await memberTool("create_task", "A", { title: "task two" })
    await memberTool("claim", "A", { task: "t1" })
    await memberTool("complete", "A", { task: "t1", summary: "one done", evidence: "e1" })
    await memberTool("claim", "B", { task: "t2" })
    await memberTool("complete", "B", { task: "t2", summary: "two done", evidence: "e2" })

    host.pushEvent("session.execution.started", { sessionID: A })
    host.pushEvent("session.execution.started", { sessionID: B })
    await waitFor(async () => {
      const members = (await state()).members
      return members.every((m: any) => m.status === "working")
    }, "both verifiers executing")

    const [verifyBYA, verifyAYB] = await Promise.all([
      memberTool("verify", "A", { task: "t2", evidence: "A checked t2" }),
      memberTool("verify", "B", { task: "t1", evidence: "B checked t1" }),
    ])
    assert.equal(verifyBYA.output.ok, true)
    assert.equal(verifyAYB.output.ok, true)
    assert.equal((await state()).status, "finalizing")

    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(host.requireSession(A).interrupts, 0, "A is still executing its verify tool")
    assert.equal(host.requireSession(B).interrupts, 0, "B is still executing its verify tool")
    assert.equal((await state()).status, "finalizing")

    host.pushEvent("session.execution.succeeded", { sessionID: A })
    await waitFor(() => host.requireSession(A).interrupts === 1, "A interrupted after its execution finished")
    assert.equal(host.requireSession(B).interrupts, 0, "B stays uninterrupted while its execution runs")

    host.pushEvent("session.execution.succeeded", { sessionID: B })
    await waitFor(() => host.requireSession(B).interrupts === 1, "B interrupted after its execution finished")
    await waitFor(async () => (await state()).status === "completed", "concurrent verification completes")
    const current = await state()
    assert.equal(current.reward, 1)
    assert.equal(current.events.filter((event: any) => event.type === "team.completed").length, 1)
  } finally {
    await handle.dispose()
  }
})

test("L3 P0-1: merge_task triggering finalization also defers the active actor's interrupt", async () => {
  const { host, handle, B, memberTool, state } = await boot({
    installOptions: { finalizationQuietMs: 20, finalizationTimeoutMs: 600 },
  })
  try {
    await memberTool("create_task", "A", { title: "t1 work" })
    await memberTool("create_task", "A", { title: "t2 duplicate" })
    await memberTool("claim", "A", { task: "t1" })
    await memberTool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
    await memberTool("verify", "B", { task: "t1", evidence: "independent check" })
    assert.equal((await state()).status, "running")

    host.pushEvent("session.execution.started", { sessionID: B })
    await waitFor(async () => (await state()).members.find((m: any) => m.id === "B").status === "working", "B working before merge")

    const merged = await memberTool("merge_task", "B", {
      task: "t2",
      into: "t1",
      reason: "duplicate",
      evidence: "same deliverable",
    })
    assert.equal(merged.output.ok, true)
    let current = await state()
    assert.equal(current.status, "finalizing")
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(host.requireSession(B).interrupts, 0, "merge tool result must not be aborted by interrupting its caller")
    assert.equal((await state()).status, "finalizing")

    host.pushEvent("session.execution.succeeded", { sessionID: B })
    await waitFor(() => host.requireSession(B).interrupts === 1, "interrupt after merge execution finished")
    await waitFor(async () => (await state()).status === "completed", "merge-triggered settlement completes")
    current = await state()
    assert.equal(current.reward, 1)
  } finally {
    await handle.dispose()
  }
})

type RedundantTaskOp = "cancel_task" | "merge_task"
type RedundantTaskOwnership = "caller-held" | "unclaimed" | "teammate-held"

async function runRedundantTaskEdge(op: RedundantTaskOp, ownership: RedundantTaskOwnership): Promise<void> {
  const { host, handle, A, B, memberTool, state } = await boot({
    installOptions: { finalizationQuietMs: 20, finalizationTimeoutMs: 800 },
  })
  try {
    await memberTool("create_task", "A", { title: "t1 work" })
    await memberTool("create_task", "A", { title: "t2 duplicate" })
    await memberTool("claim", "A", { task: "t1" })
    await memberTool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
    await memberTool("verify", "B", { task: "t1", evidence: "independent check" })
    assert.equal((await state()).status, "running")

    // Real host executions: the caller is always executing the final task tool; a teammate
    // holder can also be executing while owning the redundant task.
    const executing = ownership === "teammate-held" ? ["A", "B"] : ["B"]
    for (const memberID of executing) {
      host.pushEvent("session.execution.started", { sessionID: memberID === "A" ? A : B })
    }
    await waitFor(async () => {
      const members = (await state()).members
      return executing.every((id) => members.find((m: any) => m.id === id).status === "working")
    }, "active callers/owners working")
    if (ownership === "caller-held") {
      assert.equal((await memberTool("claim", "B", { task: "t2" })).output.ok, true)
    } else if (ownership === "teammate-held") {
      assert.equal((await memberTool("claim", "A", { task: "t2" })).output.ok, true)
    }
    if (ownership !== "unclaimed") {
      const owner = ownership === "caller-held" ? "B" : "A"
      const locked = await memberTool("lock_file", owner, { path: "src/redundant.ts", task: "t2" })
      assert.equal(locked.output.ok, true, JSON.stringify(locked.output))
    }

    const change = { task: "t2", reason: "redundant", evidence: "same title and acceptance" }
    const result = await memberTool(
      op,
      "B",
      op === "merge_task" ? { ...change, into: "t1" } : change,
    )
    assert.equal(result.output.ok, true, JSON.stringify(result.output))
    assert.ok((result.content ?? "").length > 0, "final task tool must return non-empty readable content")

    let current = await state()
    assert.equal(current.status, "finalizing")
    // Give an immediate-interrupt implementation time to demonstrate the defect.
    await new Promise((resolve) => setTimeout(resolve, 80))
    for (const memberID of executing) {
      const sid = memberID === "A" ? A : B
      assert.equal(host.requireSession(sid).interrupts, 0, `${memberID} is still executing ${op}`)
    }
    assert.equal((await state()).status, "finalizing")
    assert.equal(current.fileLocks?.length ?? 0, 0, "released task locks must be cleared")

    // Each active member is stopped only after its own durable step boundary.
    for (const memberID of executing) {
      const sid = memberID === "A" ? A : B
      host.pushEvent("session.step.ended", { sessionID: sid })
      await waitFor(() => host.requireSession(sid).interrupts === 1, `${memberID} interrupted at its step boundary`)
    }
    await waitFor(async () => (await state()).status === "completed", "redundant-task settlement completes")
    current = await state()
    assert.equal(current.reward, 1)
    assert.equal(current.tasks.find((t: any) => t.id === "t1").status, "verified")
    const redundant = current.tasks.find((t: any) => t.id === "t2")
    assert.equal(redundant.status, "cancelled")
    assert.equal(redundant.owner, undefined)
    if (op === "merge_task") assert.equal(redundant.closure?.supersededBy, "t1")
    assert.equal((current.fileLocks ?? []).length, 0)
    assert.equal(current.events.filter((event: any) => event.type === "team.completed").length, 1)
    if (op === "merge_task") {
      assert.equal(current.events.filter((event: any) => event.type === "task.merged").length, 1)
    } else {
      assert.equal(current.events.filter((event: any) => event.type === "task.cancelled").length, 1)
    }
    assert.equal(current.settlement.interruptFailures.length, 0)
  } finally {
    await handle.dispose()
  }
}

for (const op of ["cancel_task", "merge_task"] as const) {
  for (const ownership of ["caller-held", "unclaimed", "teammate-held"] as const) {
    test(`L3 P0: ${op} finalizes without interrupting its active caller (${ownership})`, async () => {
      await runRedundantTaskEdge(op, ownership)
    })
  }
}

test("L3 P1: experimental.step hook stops a finalizing member before the next model request", async () => {
  const { host, handle, A, B, memberTool, state } = await boot({
    installOptions: { finalizationQuietMs: 20, finalizationTimeoutMs: 600 },
  })
  try {
    await memberTool("create_task", "A", { title: "work" })
    await memberTool("claim", "A", { task: "t1" })
    await memberTool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
    host.pushEvent("session.execution.started", { sessionID: B })
    await waitFor(async () => (await state()).members.find((m: any) => m.id === "B").status === "working", "verifier working")

    // Running teams must never be interrupted by the pre-step hook.
    await host.fireSessionHook("experimental.step", { sessionID: B, first: false, messages: [] })
    assert.equal(host.requireSession(B).interrupts, 0)

    const verified = await memberTool("verify", "B", { task: "t1", evidence: "checked" })
    assert.equal(verified.output.ok, true)
    assert.equal((await state()).status, "finalizing")
    assert.equal(host.requireSession(B).interrupts, 0, "verify step itself is still executing")

    // The runner calls experimental.step before issuing the next provider request. Even before
    // the asynchronous session.step.ended event reaches the plugin, the hook must stop the
    // finalizing member so no extra model request is sent.
    await host.fireSessionHook("experimental.step", { sessionID: B, first: false, messages: [] })
    await waitFor(() => host.requireSession(B).interrupts === 1, "hook stops B before next request")
    host.pushEvent("session.execution.interrupted", { sessionID: B })
    await waitFor(async () => (await state()).status === "completed", "settlement completes after hook interrupt")
    const current = await state()
    assert.equal(current.reward, 1)
    assert.equal(host.requireSession(B).interrupts, 1, "hook interrupt is not duplicated")
    assert.equal(
      current.events.filter((event: any) => event.type === "member.interrupted" && event.memberID === "B").length,
      1,
    )
    assert.equal(current.settlement.interruptFailures.length, 0)
  } finally {
    await handle.dispose()
  }
})

test("L3 P1: an in-flight member tool completes and its usage accounts during finalizing before interrupt", async () => {
  const { host, handle, A, B, memberTool, state } = await boot({
    tokenBudget: 5000,
    installOptions: { finalizationQuietMs: 20, finalizationTimeoutMs: 800 },
  })
  try {
    await memberTool("create_task", "A", { title: "work" })
    await memberTool("claim", "A", { task: "t1" })
    await memberTool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
    host.pushEvent("session.execution.started", { sessionID: A })
    host.pushEvent("session.execution.started", { sessionID: B })
    await waitFor(async () => (await state()).members.every((m: any) => m.status === "working"), "members working")

    const verified = await memberTool("verify", "B", { task: "t1", evidence: "checked" })
    assert.equal(verified.output.ok, true)
    assert.equal((await state()).status, "finalizing")
    assert.equal(host.requireSession(A).interrupts, 0, "A's in-flight step is protected")

    // A's delayed model response returns during finalizing and runs an observation tool.
    const observed = await memberTool("observe", "A")
    assert.equal(observed.output.ok, true)
    assert.equal(host.requireSession(A).interrupts, 0, "tool result persists before any interrupt")
    setTotal(host, A, 430)
    host.pushEvent("session.usage.updated", {
      sessionID: A,
      tokens: { input: 430, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })
    await waitFor(async () => (await state()).budget.tokensObserved === 430, "in-flight usage accounted")
    assert.equal((await state()).status, "finalizing", "usage during finalizing does not settle early")

    host.pushEvent("session.step.ended", { sessionID: A })
    await waitFor(() => host.requireSession(A).interrupts === 1, "A interrupted only after its step boundary")
    assert.equal(host.requireSession(B).interrupts, 0)
    host.pushEvent("session.step.ended", { sessionID: B })
    await waitFor(() => host.requireSession(B).interrupts === 1, "B interrupted at its step boundary")
    await waitFor(async () => (await state()).status === "completed", "team completes")
    const current = await state()
    assert.equal(current.reward, 1)
    assert.equal(current.budget.tokensObserved, 430)
    assert.equal(current.settlement.interruptFailures.length, 0)
  } finally {
    await handle.dispose()
  }
})

test("L3 P0-2: late RPC cancel cannot rewrite budget_exhausted or failed terminal history", async () => {
  // budget_exhausted -> late cancel rejected, snapshot unchanged
  const exhausted = await boot({ tokenBudget: 1000 })
  try {
    await exhausted.memberTool("create_task", "A", { title: "work" })
    setTotal(exhausted.host, exhausted.A, 1200)
    const hit = await exhausted.memberTool("observe", "A")
    assert.equal(hit.output.view.status, "budget_exhausted")
    const before = await exhausted.state()
    assert.equal(before.status, "budget_exhausted")
    assert.equal(before.reason, "observed token usage exceeded the team budget")
    await assert.rejects(
      exhausted.host.callRpc("cancel", { teamID: exhausted.teamID, reason: "late cancel" }),
      /terminal|cannot|cancel/i,
    )
    const after = await exhausted.state()
    assert.equal(after.status, "budget_exhausted")
    assert.equal(after.reason, before.reason)
    assert.equal(after.reward, before.reward)
    assert.equal(terminalSnapshot(after), terminalSnapshot(before))
    assert.equal(after.events.filter((event: any) => event.type === "team.cancelled").length, 0)
    assert.equal(after.events.length, before.events.length)
  } finally {
    await exhausted.handle.dispose()
  }

  // failed -> late cancel rejected, snapshot unchanged
  const failed = await boot({ tokenBudget: 1000 })
  try {
    failed.host.pushEvent("session.deleted", { sessionID: failed.A })
    failed.host.pushEvent("session.deleted", { sessionID: failed.B })
    await waitFor(async () => (await failed.state()).status === "failed", "all sessions deleted -> failed")
    const before = await failed.state()
    assert.equal(before.status, "failed")
    assert.match(before.reason ?? "", /unavailable/i)
    await assert.rejects(
      failed.host.callRpc("cancel", { teamID: failed.teamID, reason: "late cancel" }),
      /terminal|cannot|cancel/i,
    )
    const after = await failed.state()
    assert.equal(after.status, "failed")
    assert.equal(after.reason, before.reason)
    assert.equal(after.reward, before.reward)
    assert.equal(terminalSnapshot(after), terminalSnapshot(before))
    assert.equal(after.events.filter((event: any) => event.type === "team.cancelled").length, 0)
  } finally {
    await failed.handle.dispose()
  }
})

test("L3 P0-2: manager team_cancel cannot rewrite terminal failed/budget_exhausted and finalizing cancel still works", async () => {
  const managed = await boot({ manager: true, tokenBudget: 1000 })
  try {
    await managed.memberTool("create_task", "A", { title: "work" })
    setTotal(managed.host, managed.A, 1200)
    await managed.memberTool("observe", "A")
    const before = await managed.state()
    assert.equal(before.status, "budget_exhausted")
    const noticesBefore = managed.host.inbox(managed.managerID!).filter(
      (item) => (item.metadata?.harmes as any)?.kind === "result",
    ).length
    const rejected = await managed.tool("cancel", managed.managerID!, { teamID: managed.teamID, reason: "late manager cancel" })
    assert.equal(rejected.output.ok, false)
    assert.match(rejected.output.error.code, /team_terminal|team_completed/)
    const after = await managed.state()
    assert.equal(after.status, "budget_exhausted")
    assert.equal(after.reason, before.reason)
    assert.equal(terminalSnapshot(after), terminalSnapshot(before))
    const noticesAfter = managed.host.inbox(managed.managerID!).filter(
      (item) => (item.metadata?.harmes as any)?.kind === "result",
    ).length
    assert.equal(noticesAfter, noticesBefore, "late cancel must not re-deliver result")
  } finally {
    await managed.handle.dispose()
  }

  // A team still in finalizing can be cancelled deliberately.
  const settling = await boot({ installOptions: { finalizationQuietMs: 20, finalizationTimeoutMs: 600 } })
  try {
    await settling.memberTool("create_task", "A", { title: "work" })
    await settling.memberTool("claim", "A", { task: "t1" })
    await settling.memberTool("complete", "A", { task: "t1", summary: "done", evidence: "e" })
    await settling.memberTool("verify", "B", { task: "t1", evidence: "checked" })
    assert.equal((await settling.state()).status, "finalizing")
    const cancelled = await settling.host.callRpc("cancel", { teamID: settling.teamID, reason: "stop during finalizing" })
    assert.equal(cancelled.status, "cancelled")
    const after = await settling.state()
    assert.equal(after.status, "cancelled")
    assert.equal(after.reason, "stop during finalizing")
    assert.equal(after.reward, 0)
    assert.equal(after.settlement.outcome, "cancelled")
  } finally {
    await settling.handle.dispose()
  }
})

test("L3 P1-1: explicit initial task ids never collide with automatic task allocation", async () => {
  // Explicit initial t1; the first auto-created task must skip it.
  const explicit = await boot({ tasks: [{ id: "t1", title: "initial explicit" }] })
  try {
    const created = await explicit.memberTool("create_task", "A", { title: "separate work" })
    assert.equal(created.output.ok, true, JSON.stringify(created.output))
    const createdID = created.output.task?.id ?? created.output.taskID
    assert.notEqual(createdID, "t1")
    let current = await explicit.state()
    assert.equal(current.tasks.length, 2)
    assert.equal(new Set(current.tasks.map((t: any) => t.id)).size, 2)

    // Concurrent auto creations still get unique free ids.
    const [first, second] = await Promise.all([
      explicit.memberTool("create_task", "A", { title: "concurrent one" }),
      explicit.memberTool("create_task", "B", { title: "concurrent two" }),
    ])
    assert.equal(first.output.ok, true)
    assert.equal(second.output.ok, true)
    const firstID = first.output.task?.id ?? first.output.taskID
    const secondID = second.output.task?.id ?? second.output.taskID
    assert.notEqual(firstID, secondID)
    current = await explicit.state()
    const ids = current.tasks.map((t: any) => t.id)
    assert.equal(new Set(ids).size, ids.length)
    assert.ok(![firstID, secondID].includes("t1"))

    // Restart keeps allocation collision-free.
    const host2 = new FakeOpenCode()
    explicit.host.copyStorageInto(host2)
    explicit.host.copySessionsInto(host2)
    const handle2 = await host2.install({ finalizationQuietMs: 20, finalizationTimeoutMs: 400 })
    try {
      const restarted = await host2.callTool("team_create_task", explicit.B, { title: "after restart" })
      assert.equal(restarted.output.ok, true, JSON.stringify(restarted.output))
      const restartedState = await host2.callRpc("get", { teamID: explicit.teamID })
      const restartedIds = restartedState.tasks.map((t: any) => t.id)
      assert.equal(new Set(restartedIds).size, restartedIds.length)
    } finally {
      await handle2.dispose()
    }
  } finally {
    await explicit.handle.dispose()
  }
})

test("L3 P1-1: mixed/non-contiguous initial tasks and cancelled/merged history never trigger id conflicts", async () => {
  // Mixed list in one create: auto entry appears before the explicit t1 entry.
  const mixed = await boot({
    installOptions: { emptyTasksGraceMs: 80 },
    tasks: [{ title: "auto first" }, { id: "t1", title: "explicit t1" }],
  })
  try {
    let current = await mixed.state()
    assert.equal(current.tasks.length, 2)
    const ids = current.tasks.map((t: any) => t.id)
    assert.equal(new Set(ids).size, 2)
    assert.ok(ids.includes("t1"))
    assert.equal(current.tasks.find((t: any) => t.title === "auto first").status, "open")

    // Cancel and merge history stays occupied; auto allocation skips it and clears the empty-task grace.
    const t1 = current.tasks.find((t: any) => t.id === "t1")
    const autoID = current.tasks.find((t: any) => t.title === "auto first").id
    const created = await mixed.memberTool("create_task", "A", { title: "third" })
    assert.equal(created.output.ok, true, JSON.stringify(created.output))
    const thirdID = created.output.task?.id ?? created.output.taskID
    assert.ok(![t1.id, autoID].includes(thirdID))
    const merged = await mixed.memberTool("merge_task", "B", {
      task: thirdID,
      into: t1.id,
      reason: "fold into explicit",
      evidence: "same work",
    })
    assert.equal(merged.output.ok, true)
    const fourth = await mixed.memberTool("create_task", "B", { title: "after merge" })
    assert.equal(fourth.output.ok, true, JSON.stringify(fourth.output))
    const fourthID = fourth.output.task?.id ?? fourth.output.taskID
    current = await mixed.state()
    const allIDs = current.tasks.map((t: any) => t.id)
    assert.equal(new Set(allIDs).size, allIDs.length)
    assert.ok(![t1.id, autoID, thirdID].includes(fourthID))
  } finally {
    await mixed.handle.dispose()
  }

  // Non-contiguous explicit ids: subsequent auto allocation remains free.
  const gap = await boot({ tasks: [{ id: "t5", title: "five" }, { title: "auto after gap" }] })
  try {
    const next = await gap.memberTool("create_task", "A", { title: "after non-contiguous" })
    assert.equal(next.output.ok, true, JSON.stringify(next.output))
    const state = await gap.state()
    const ids = state.tasks.map((t: any) => t.id)
    assert.equal(new Set(ids).size, ids.length)
    assert.ok(ids.includes("t5"))
  } finally {
    await gap.handle.dispose()
  }

  // All tasks cancelled then replanned: auto id skips historical cancelled ids and clears the deadline.
  const replan = await boot({
    installOptions: { emptyTasksGraceMs: 80 },
    tasks: [{ id: "t1", title: "one" }, { id: "t2", title: "two" }],
  })
  try {
    await replan.memberTool("cancel_task", "A", { task: "t1", reason: "obsolete", evidence: "checked" })
    await replan.memberTool("cancel_task", "A", { task: "t2", reason: "obsolete", evidence: "checked" })
    let current = await replan.state()
    assert.equal(current.status, "running")
    assert.ok(typeof current.emptyTasksDeadlineAt === "number")
    const created = await replan.memberTool("create_task", "A", { title: "fresh plan" })
    assert.equal(created.output.ok, true, JSON.stringify(created.output))
    const newID = created.output.task?.id ?? created.output.taskID
    assert.ok(!["t1", "t2"].includes(newID))
    current = await replan.state()
    assert.equal(current.emptyTasksDeadlineAt, undefined, "replanning clears the grace deadline")
    assert.equal(current.tasks.filter((t: any) => t.status !== "cancelled").length, 1)
  } finally {
    await replan.handle.dispose()
  }
})
