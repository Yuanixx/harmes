import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"

import type { TeamState } from "../src/core/types.ts"
import { FakeOpenCode, type FakeInboxItem } from "./fake-opencode.ts"

const goal = { objective: "Ship the editor", acceptance: ["All changes reviewed"] }
const tasks = ["layout", "icons", "search", "undo", "export", "highlights", "preview", "settings", "shortcuts"]
  .map((title) => ({ title }))
const model = { providerID: "stub", id: "offline" }
const kind = (item: FakeInboxItem) => (item.metadata?.harmes as { kind?: string } | undefined)?.kind

async function boot(t: TestContext, options: Record<string, unknown>) {
  const host = new FakeOpenCode()
  const install = () => host.install({ finalizationTimeoutMs: 2_000 })
  let handle = await install()
  t.after(() => handle.dispose())
  const manager = host.createUserSession({ agent: "build", model })
  const tool = async (name: string, sessionID: string, input = {}, error?: string) => {
    const { output } = await host.callTool(`team_${name}`, sessionID, input)
    assert.equal(output.ok, !error, `${name}: ${JSON.stringify(output.error)}`)
    if (error) assert.equal(output.error.code, error)
    return output
  }
  const created = await tool("create", manager.id, { ...goal, ...options })
  const teamID: string = created.teamID
  const state = () => handle.runtime.get(teamID)
  const restart = async () => {
    await handle.dispose()
    handle = await install()
  }
  return { host, manager, teamID, tool, created, state, restart }
}

function checkSessions(host: FakeOpenCode, state: TeamState, expected: number) {
  assert.equal(host.createInputs.length, expected)
  assert.equal(state.members.length, expected)
  assert.equal(new Set(state.members.map((m) => m.sessionID)).size, expected)
  assert.equal(new Set(state.members.map((m) => m.id)).size, expected)
  assert.equal(state.contextAudit?.briefs?.count, expected)
  for (const { sessionID, id, name } of state.members) {
    const session = host.requireSession(sessionID)
    assert.notEqual(sessionID, state.manager?.sessionID)
    assert.equal(session.agent, "build")
    assert.deepEqual(session.model, model)
    assert.deepEqual(session.metadata?.harmes, { teamID: state.id, memberID: id, name, kind: "member" })
    const briefs = session.inbox.filter((item) => kind(item) === "brief")
    assert.equal(briefs.length, 1, `one brief for ${id}`)
    assert.ok(briefs[0].text.includes(goal.objective))
    assert.ok(briefs[0].text.includes(`${name} (${id})`))
    assert.match(briefs[0].text, /200000 new tokens per member/)
    assert.ok(session.wakes > 0)
  }
}

test("nine initial tasks start nine independent sessions with the same model and a brief each", async (t) => {
  const { host, created, state } = await boot(t, { tasks })
  assert.equal(created.members.length, 9)
  const initial = await state()
  checkSessions(host, initial, 9)
  assert.deepEqual(initial.tasks.map((task) => task.title), tasks.map((task) => task.title))
  assert.ok(initial.tasks.every((task) => task.status === "open" && !task.owner))
})

test("one task retains a peer verifier; no tasks still defaults to three members", async (t) => {
  const single = await boot(t, { tasks: tasks.slice(0, 1) })
  checkSessions(single.host, await single.state(), 2)
  const empty = await boot(t, {})
  checkSessions(empty.host, await empty.state(), 3)
})

test("the first task in a one-person team adds a verifier; reaching the budget cap blocks further growth", async (t) => {
  const { host, state, tool } = await boot(t, { members: 1 })
  const initial = await state()
  checkSessions(host, initial, 1)
  const a = initial.members[0].sessionID
  await tool("create_task", a, tasks[0])
  checkSessions(host, await state(), 2)
  await tool("create_task", a, tasks[1])
  host.requireSession(a).tokens.input = 200_000
  await tool("create_task", a, tasks[2], "budget_wrap_up")
  const blocked = await state()
  assert.equal(blocked.tasks.length, 2)
  assert.equal(blocked.status, "running")
  assert.equal(host.createInputs.length, 2)
})

test("seven concurrent additions grow the original pair to nine; every member can work and peer-verify", async (t) => {
  const { host, teamID, manager, state, tool } = await boot(t, { members: 2, tasks: tasks.slice(0, 2) })
  const pair = (await state()).members
  assert.equal(pair.length, 2)
  const [a, b] = pair.map((m) => m.sessionID)
  await tool("claim", a, { task: "t1" })
  await tool("claim", b, { task: "t2" })
  await tool("lock_file", a, { task: "t1", path: "src/layout.ts" })
  await tool("create_task", b, { title: "invalid", deps: ["missing"] }, "invalid_dependency")
  assert.equal(host.createInputs.length, 2)
  const before = await state()

  // A brief may wake a worker immediately. Capture what the host could see at that instant,
  // before inbox deduplication can hide repeated delivery attempts.
  const delivered: string[] = []
  const synthetic = host.ctx.session.synthetic
  host.ctx.session.synthetic = async (input) => {
    const metadata = input.metadata as { harmes?: { kind: string; memberID: string } }
    if (metadata?.harmes?.kind === "brief") {
      const saved = await state()
      const member = saved.members.find((m) => m.sessionID === input.sessionID)
      delivered.push(member?.id === metadata.harmes.memberID ? member.id : "missing")
    }
    return synthetic(input)
  }
  const added = await Promise.all(tasks.slice(2).map((task, i) => tool("create_task", i % 2 ? a : b, task)))
  const grown = await state()
  checkSessions(host, grown, 9)
  assert.deepEqual(grown.manager, before.manager)
  assert.deepEqual(grown.tasks.slice(0, 2), before.tasks)
  assert.deepEqual(grown.fileLocks, before.fileLocks)
  assert.deepEqual(grown.members.slice(0, 2).map((m) => m.sessionID), [a, b])
  assert.equal(grown.tasks.length, 9)
  assert.deepEqual(added.map((item) => item.taskID).sort(), grown.tasks.slice(2).map((task) => task.id).sort())
  assert.deepEqual(grown.tasks.map((task) => task.title).sort(), tasks.map((task) => task.title).sort())
  const newcomers = grown.members.slice(2).map((m) => m.id).sort()
  assert.deepEqual(delivered.sort(), newcomers)
  const joined = grown.events.filter((event) => event.type === "member.joined")
  assert.deepEqual(joined.map((event) => event.memberID).sort(), newcomers)
  assert.deepEqual(host.events().filter((event) => event.type === "member.joined"), joined)
  const c = grown.members[2].sessionID
  const context = await host.fireSessionHook("context", { sessionID: c, tools: { team_status: {}, team_claim: {} } })
  assert.deepEqual(context.tools, { team_claim: {} })
  await tool("lock_file", c, { path: "src/layout.ts" }, "file_locked")
  await tool("create", c, goal, "member_cannot_create_team")
  await tool("status", c, { teamID }, "not_team_manager")
  assert.equal((await tool("observe", c)).view.members.length, 9)
  assert.equal((await tool("status", manager.id, { teamID })).team.members.length, 9)
  const sessions = grown.members.map((m) => m.sessionID)
  const ids = grown.tasks.map((task) => task.id)
  await Promise.all(ids.slice(2).map((task, i) => tool("claim", sessions[i + 2], { task })))
  assert.deepEqual((await state()).tasks.map((task) => task.owner), grown.members.map((m) => m.id))
  await Promise.all(ids.map((task, i) => tool("complete", sessions[i], { task, summary: `implemented ${task}` })))
  await tool("verify", c, { task: ids[2], evidence: "own work" }, "self_verify_forbidden")
  host.requireSession(a).tokens.input = 125_000
  host.requireSession(c).tokens = { input: 100_000, output: 20_000, reasoning: 10_000, cache: { read: 300_000, write: 5_000 } }
  await Promise.all(ids.map((task, i) => tool("verify", sessions[(i + 1) % 9], { task, evidence: `reviewed ${task}` })))
  await t.waitFor(async () => assert.ok((await state()).manager?.resultDeliveredAt), { timeout: 4_000 })
  const settled = await state()
  assert.equal(settled.status, "completed")
  assert.equal(settled.reward, 1)
  assert.equal(settled.outcome?.collaboration.tasksVerified, 9)
  assert.ok(settled.tasks.every((task) => task.verifiedBy && task.verifiedBy !== task.owner))
  assert.equal(settled.budget.memberTokenBudget, 200_000)
  assert.equal(settled.outcome?.budget.observed, 135_000)
  assert.equal(settled.budget.tokensObserved, 560_000)
  assert.equal(host.inbox(manager.id).filter((item) => kind(item) === "result").length, 1)
})

test("a late joiner's usage starts at its own baseline and survives reinstall without respawn or rebroadcast", async (t) => {
  const { host, tool, state, restart } = await boot(t, { members: 2, tasks: tasks.slice(0, 2) })
  const create = host.ctx.session.create
  host.ctx.session.create = async (input) => {
    const session = await create(input)
    host.requireSession(session.id).tokens.input = 51_000
    host.requireSession(session.id).cost = 10
    return session
  }
  const a = (await state()).members[0].sessionID
  await tool("create_task", a, tasks[2])
  const grown = await state()
  checkSessions(host, grown, 3)
  const c = grown.members[2]
  assert.equal(c.usage?.baseline, 51_000)
  assert.equal(c.usage?.tokensObserved, 0)
  host.requireSession(c.sessionID).tokens.output = 25_000
  host.requireSession(c.sessionID).cost = 11
  await tool("observe", a)
  await restart()
  const restored = await state()
  checkSessions(host, restored, 3)
  assert.equal(restored.members[2].sessionID, c.sessionID)
  assert.equal(restored.members[2].usage?.tokensObserved, 25_000)
  assert.equal(restored.members[2].usage?.costObserved, 1)
  await tool("create_task", c.sessionID, tasks[3])
  checkSessions(host, await state(), 4)
  host.requireSession(c.sessionID).tokens.output = 200_001
  await tool("observe", a)
  const terminal = await state()
  assert.equal(terminal.status, "budget_exhausted")
  assert.equal(terminal.outcome?.budget.overrun, 1)
  assert.equal(terminal.reward, 0)
})

test("restart across a brief acknowledgement gap reuses the persisted session and the same inbox item", async (t) => {
  const { host, teamID, state, tool, restart } = await boot(t, { members: 2, tasks: tasks.slice(0, 2) })
  const a = (await state()).members[0].sessionID
  let snapshot: TeamState | undefined
  const synthetic = host.ctx.session.synthetic
  host.ctx.session.synthetic = async (input) => {
    const result = await synthetic(input)
    const metadata = input.metadata as { harmes?: { kind: string } }
    if (metadata?.harmes?.kind === "brief") snapshot = await state()
    return result
  }
  await tool("create_task", a, tasks[2])
  host.ctx.session.synthetic = synthetic
  assert.ok(snapshot?.members[2].pendingBrief)
  const c = snapshot.members[2].sessionID
  const wakes = host.requireSession(c).wakes
  // Restore the precise KV image from between host delivery and the final acknowledgement write.
  host.storageData.set(`team/${teamID}`, snapshot)
  await restart()
  await t.waitFor(async () => assert.equal((await state()).members[2].pendingBrief, undefined))
  const restored = await state()
  checkSessions(host, restored, 3)
  assert.equal(restored.members[2].sessionID, c)
  assert.equal(host.requireSession(c).wakes, wakes)
  assert.equal(restored.events.filter((e) => e.type === "member.joined").length, 1)
})

test("paused and cancelled teams cannot grow; the first valid addition after resume can", async (t) => {
  const { host, state, tool, teamID, manager } = await boot(t, { members: 2, tasks: tasks.slice(0, 2) })
  const a = (await state()).members[0].sessionID
  await tool("pause", manager.id, { teamID })
  await tool("create_task", a, tasks[2], "team_not_running")
  assert.equal(host.createInputs.length, 2)
  await tool("resume", manager.id, { teamID })
  await tool("create_task", a, tasks[2])
  checkSessions(host, await state(), 3)
  await tool("cancel", manager.id, { teamID, reason: "end of run" })
  await tool("create_task", a, tasks[3], "team_not_running")
  assert.equal((await state()).tasks.length, 3)
  assert.equal(host.createInputs.length, 3)
})

test("only open and claimed tasks drive growth; offline sessions stay in the history", async (t) => {
  const { host, state, tool } = await boot(t, { tasks: tasks.slice(0, 2) })
  const [a, b] = (await state()).members.map((m) => m.sessionID)
  await tool("claim", a, { task: "t1" })
  await tool("complete", a, { task: "t1", summary: "layout done" })
  await tool("create_task", b, tasks[2])
  assert.equal(host.createInputs.length, 2, "waiting for review is not a vacant work slot")
  await tool("verify", b, { task: "t1", evidence: "layout works" })
  await tool("cancel_task", a, { task: "t3", reason: "scope change", evidence: "search deferred" })
  await tool("create_task", b, tasks[3])
  assert.equal(host.createInputs.length, 2, "retired tasks do not trigger growth")
  host.pushEvent("session.deleted", { sessionID: b })
  await t.waitFor(async () => assert.equal((await state()).members[1].status, "offline"))
  await tool("create_task", a, tasks[4])
  const grown = await state()
  checkSessions(host, grown, 4)
  assert.equal(grown.members[1].status, "offline")
  assert.equal(grown.members[1].sessionID, b)
})

test("task count takes precedence over members, preserving all tasks at the 16-session safety cap", async (t) => {
  const initial = Array.from({ length: 17 }, (_, i) => ({ title: `page ${i}` }))
  const { host, state, tool } = await boot(t, { members: 2, tasks: initial })
  const capped = await state()
  checkSessions(host, capped, 16)
  assert.equal(capped.tasks.length, 17)
  assert.ok(capped.events.some((e) => e.type === "member.limit_reached" && e.data?.requested === 17 && e.data.maxMembers === 16))
  const { taskID } = await tool("create_task", capped.members[0].sessionID, { title: "index" })
  const after = await state()
  assert.equal(after.tasks.length, 18)
  assert.equal(host.createInputs.length, 16)
  assert.ok(after.events.some((e) => e.type === "member.limit_reached" && e.taskID === taskID && e.data?.requested === 18))
  await tool("create", host.createUserSession().id, { ...goal, members: 17 }, "invalid_members")
  assert.equal(host.createInputs.length, 16)
})

test("spawn failure leaves the task open, records a safe reason and permits later catch-up", async (t) => {
  const { host, state, tool } = await boot(t, { members: 2, tasks: tasks.slice(0, 2) })
  const a = (await state()).members[0].sessionID
  const create = host.ctx.session.create
  host.ctx.session.create = async () => { throw new Error("429: private host detail") }
  const { taskID } = await tool("create_task", a, tasks[2])
  const failed = await state()
  assert.equal(failed.tasks.find((task) => task.id === taskID)?.status, "open")
  checkSessions(host, failed, 2)
  const failure = failed.events.find((e) => e.type === "member.spawn_failed" && e.taskID === taskID)
  assert.equal(failure?.data?.reason, "rate_limit")
  assert.doesNotMatch(JSON.stringify(failed), /private host detail/)
  host.ctx.session.create = create
  await tool("create_task", a, tasks[3])
  checkSessions(host, await state(), 4)
})

test("failed dynamic brief is recorded separately from spawn and retains the original work", async (t) => {
  const { host, state, tool } = await boot(t, { members: 2, tasks: tasks.slice(0, 2) })
  const a = (await state()).members[0].sessionID
  const create = host.ctx.session.create
  host.ctx.session.create = async (input) => {
    const session = await create(input)
    host.failDeliveries.set(session.id, 1)
    return session
  }
  await tool("create_task", a, tasks[2])
  const after = await state()
  assert.equal(after.tasks[2].status, "open")
  assert.equal(after.members.length, 3)
  assert.equal(after.members[2].status, "unavailable")
  assert.equal(after.contextAudit?.briefs?.count, 2)
  const failure = after.events.find((e) => e.type === "brief.delivery_failed" && e.memberID === after.members[2].id)
  assert.equal(failure?.data?.error, "execution_error")
  assert.equal(after.events.some((e) => e.type === "member.spawn_failed"), false)
})

test("a duplicate session returned by the host cannot acquire a second member identity", async (t) => {
  const { host, state, tool } = await boot(t, { members: 2, tasks: tasks.slice(0, 2) })
  const a = (await state()).members[0].sessionID
  host.ctx.session.create = async () => ({ id: a })
  await tool("create_task", a, tasks[2])
  const after = await state()
  checkSessions(host, after, 2)
  assert.equal(after.tasks.length, 3)
  assert.ok(after.events.some((e) => e.type === "member.spawn_failed" && e.data?.reason === "invalid_session"))
})

test("reloading a legacy managed team does not opt it into automatic session creation", async (t) => {
  const { host, teamID, state, tool, restart } = await boot(t, { members: 2, tasks: tasks.slice(0, 2) })
  const legacy = await state()
  assert.ok(legacy.manager)
  delete legacy.manager.maxMembers
  host.storageData.set(`team/${teamID}`, legacy)
  await restart()
  await tool("create_task", legacy.members[0].sessionID, tasks[2])
  const after = await state()
  checkSessions(host, after, 2)
  assert.equal(after.tasks.length, 3)
  assert.equal(after.manager?.maxMembers, undefined)
})
