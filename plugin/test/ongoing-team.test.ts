import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"

import { FakeOpenCode, type FakeInboxItem } from "./fake-opencode.ts"

const goal = { objective: "Publish a guide", acceptance: ["Reviewed examples"], tasks: [{ title: "Outline" }] }
const kind = (item: FakeInboxItem) => (item.metadata?.harmes as { kind?: string } | undefined)?.kind

async function setup(t: TestContext, ongoing = true) {
  const host = new FakeOpenCode()
  const install = (options = {}) => host.install({ finalizationTimeoutMs: 2_000, ...options })
  let handle = await install()
  t.after(() => handle.dispose())
  const manager = host.createUserSession({ agent: "build" }).id
  const tool = async (name: string, caller: string, input = {}, error?: string) => {
    const { output } = await host.callTool(`team_${name}`, caller, input)
    assert.equal(output.ok, !error, `${name}: ${JSON.stringify(output.error)}`)
    if (error) assert.equal(output.error.code, error)
    return output
  }
  const { teamID } = await tool("create", manager, { ...goal, ...(ongoing ? { ongoing } : {}) })
  const state = () => handle.runtime.get(teamID)
  const [a, b] = (await state()).members.map((m) => m.sessionID)
  const manage = (input: object, error?: string, caller = manager) => tool("create", caller, { teamID, ...input }, error)
  const finish = { finish: true }
  const submit = async (task: string, author: string) => {
    await tool("claim", author, { task })
    await tool("complete", author, { task, summary: `Wrote ${task}`, evidence: `guide/${task}.md` })
  }
  const verify = (task: string, peer: string, error?: string) =>
    tool("verify", peer, { task, evidence: `Read guide/${task}.md` }, error)
  const round = async () => {
    await submit("t1", a)
    await verify("t1", b)
  }
  const restart = async (options = {}) => {
    await handle.dispose()
    handle = await install(options)
  }
  const settled = async () => {
    await t.waitFor(async () => assert.ok((await state()).manager?.resultDeliveredAt), { timeout: 4_000 })
    const final = await state()
    assert.equal(final.status, "completed")
    assert.equal(final.reward, 1)
    assert.equal(final.events.filter((event) => event.type === "team.finalizing").length, 1)
    assert.equal(host.inbox(manager).filter((item) => kind(item) === "result").length, 1)
    return final
  }
  return { host, manager, teamID, a, b, state, tool, manage, finish, submit, verify, round, restart, settled, runtime: () => handle.runtime }
}

test("two reviewed rounds reuse the same sessions, wake on new work and settle the cumulative ledger only on finish", async (t) => {
  const { host, manager, teamID, a, b, state, tool, manage, finish, submit, verify, round, restart, settled } = await setup(t)
  const ready = () => host.inbox(manager).filter((item) => kind(item) === "round_ready")
  const wakes = () => [a, b].map((id) => host.requireSession(id).wakes)
  host.requireSession(a).tokens.input = 51_000
  host.requireSession(a).tokens.cache.read = 300_000
  await tool("message", a, { to: "B", text: "private-draft" })
  await round()
  const first = await state()
  assert.equal(first.status, "running")
  assert.ok(first.manager?.ongoing && first.manager.awaitingManagerSince)
  assert.equal(first.reward, undefined)
  assert.equal(first.settlement, undefined)
  assert.equal(first.outcome, undefined)
  assert.equal(first.manager.resultDeliveredAt, undefined)
  assert.equal(ready().length, 1)
  assert.doesNotMatch(ready()[0].text, /private-draft/)
  const idle = wakes()
  await restart()
  const listed = (await tool("list", manager)).teams[0]
  assert.equal(listed.teamID, teamID)
  assert.equal(listed.ongoing, true)
  assert.equal(listed.awaitingManagerSince, first.manager.awaitingManagerSince)
  const status = (await tool("status", manager, { teamID })).team
  assert.equal(status.manager.awaitingManagerSince, first.manager.awaitingManagerSince)
  await tool("create", manager, goal, "team_limit")
  assert.deepEqual(wakes(), idle)
  assert.equal(ready().length, 1)

  const tasks = [{ title: "Examples", deps: ["t1"] }, { title: "Glossary" }]
  const added = await manage({ tasks })
  assert.equal(added.teamID, teamID)
  assert.deepEqual(added.tasks.map((task: { id: string }) => task.id), ["t2", "t3"])
  const next = await state()
  assert.equal(next.manager?.awaitingManagerSince, undefined)
  assert.equal(host.createInputs.length, 2)
  assert.deepEqual(next.members.map((member) => member.sessionID), [a, b])
  assert.deepEqual(next.tasks[0], first.tasks[0])
  assert.deepEqual(next.tasks[1].deps, ["t1"])
  assert.ok(next.tasks.slice(1).every((task) => task.createdBy === "manager" && task.status === "open" && !task.owner))
  assert.equal(next.budget.memberTokenBudget, 200_000)
  assert.equal(next.budget.tokensObserved, 351_000)
  assert.equal(next.budget.messagesSpent, 1)
  assert.ok(wakes().every((count, i) => count > idle[i]))
  for (const id of [a, b]) assert.equal(host.inbox(id).filter((item) => kind(item) === "brief").length, 1)

  await submit("t2", b)
  await submit("t3", a)
  host.requireSession(a).tokens.output = 20_000
  host.requireSession(b).tokens.input = 60_000
  await Promise.all([verify("t2", a), verify("t3", b)])
  assert.equal(ready().length, 2)
  assert.equal((await manage(finish)).status, "finalizing")
  const final = await settled()
  assert.equal(final.outcome?.collaboration.tasksVerified, 3)
  assert.equal(final.outcome?.budget.observed, 71_000)
  assert.equal(final.budget.tokensObserved, 431_000)
  assert.ok(final.tasks.every((task) => task.verifiedBy && task.verifiedBy !== task.owner))
  assert.equal(host.createInputs.length, 2)
})

test("waiting survives overdue stall timers and execution events without more notices, even with unread mail", async (t) => {
  const { host, manager, a, b, state, tool, round, restart, runtime } = await setup(t)
  await tool("message", a, { to: "B", text: "notes for next time" })
  await round()
  const wakes = () => [manager, a, b].map((id) => host.requireSession(id).wakes)
  const before = wakes()
  await restart({ stallNoticeMs: 5, stallAbortMs: 15 })
  await runtime().noteSessionEvent("session.execution.succeeded", b)
  await runtime().noteSessionEvent("session.execution.succeeded", b)
  await tool("create_task", a, { title: "Unrequested work" }, "awaiting_manager")
  await tool("message", b, { to: "A", text: "still here" }, "awaiting_manager")
  await delay(50)
  await runtime().flushNotices()
  const waiting = await state()
  assert.equal(waiting.status, "running")
  assert.equal(waiting.tasks.length, 1)
  assert.equal(waiting.budget.messagesSpent, 1)
  assert.deepEqual(wakes(), before)
  assert.ok(!waiting.events.some((e) => e.type === "member.idle_wake" || e.type === "team.stalled"))
})

test("only the creator manages rounds; neither manager nor author can replace independent verification", async (t) => {
  const { host, manager, teamID, a, b, state, tool, manage, finish, submit, verify } = await setup(t)
  const outsider = host.createUserSession().id
  const add = { tasks: [{ title: "Screenshots" }] }
  await manage(finish, "tasks_not_verified")
  await submit("t1", a)
  await verify("t1", a, "self_verify_forbidden")
  await verify("t1", manager, "not_a_team_member")
  await manage(finish, "tasks_not_verified")
  assert.equal((await state()).tasks[0].status, "done")
  await verify("t1", b)
  for (const input of [add, finish]) {
    for (const caller of [a, outsider]) await manage(input, "not_team_manager", caller)
    host.denyActions.add("harmes_team_manage")
    await manage(input, "permission_denied")
    host.denyActions.clear()
  }
  await tool("pause", manager, { teamID })
  await manage(add, "team_not_running")
  await manage(finish, "team_not_running")
  await tool("resume", manager, { teamID })
  await manage({ tasks: [...add.tasks, { title: "Bad dependency", deps: ["missing"] }] }, "invalid_dependency")
  assert.equal((await state()).tasks.length, 1)
  assert.ok((await state()).manager?.awaitingManagerSince)
  await manage({ tasks: [...add.tasks, { title: "Captions", deps: ["t2"] }] })
  await tool("claim", a, { task: "t3" }, "deps_pending")
  await tool("claim", manager, { task: "t2" }, "not_a_team_member")
  await tool("claim", b, { task: "t2" })
  assert.equal(host.createInputs.length, 2)
})

test("concurrent manager additions retain existing claims and locks, grow only by the shortfall, and allow one winner per claim", async (t) => {
  const { host, manager, a, b, state, tool, manage, round } = await setup(t)
  await tool("message", a, { to: "B", text: "private-draft" })
  await round()
  const add = (title: string) => manage({ tasks: [{ title }] })
  await add("Examples")
  await tool("claim", b, { task: "t2" })
  await tool("lock_file", b, { task: "t2", path: "examples.md" })
  const before = await state()
  const results = await Promise.all([add("Screenshots"), add("Glossary"), add("Index")])
  const grown = await state()
  assert.deepEqual(results.map((result) => result.tasks[0].id).sort(), ["t3", "t4", "t5"])
  assert.equal(grown.tasks.length, 5)
  assert.deepEqual(grown.tasks.slice(0, 2), before.tasks)
  assert.deepEqual(grown.fileLocks, before.fileLocks)
  assert.equal(grown.manager?.sessionID, manager)
  assert.equal(host.createInputs.length, 4, "four open or claimed tasks, two original members")
  const sessions = grown.members.map((member) => member.sessionID)
  assert.deepEqual(sessions.slice(0, 2), [a, b])
  assert.equal(new Set(sessions).size, 4)
  for (const id of sessions.slice(2)) {
    assert.equal(host.inbox(id).filter((item) => kind(item) === "brief").length, 1)
    assert.doesNotMatch(JSON.stringify(host.inbox(id)), /private-draft/)
    assert.doesNotMatch(JSON.stringify(await tool("observe", id)), /private-draft/)
  }
  const claims = await Promise.all([a, sessions[2]].map((id) => host.callTool("team_claim", id, { task: "t3" })))
  assert.equal(claims.filter(({ output }) => output.ok).length, 1)
  assert.equal(claims.find(({ output }) => !output.ok)?.output.error.code, "task_not_open")
})

test("manager additions cannot reset or bypass a member's cumulative cap", async (t) => {
  const { host, a, state, manage, round, restart } = await setup(t)
  host.requireSession(a).tokens.input = 110_000
  await round()
  await restart()
  const add = { tasks: [{ title: "Examples" }, { title: "Index" }, { title: "Glossary" }] }
  host.requireSession(a).tokens.output = 90_000
  await manage(add, "budget_wrap_up")
  assert.equal((await state()).budget.tokensObserved, 200_000)
  host.requireSession(a).tokens.reasoning = 1
  await manage(add, "budget_exhausted")
  const final = await state()
  assert.equal(final.status, "budget_exhausted")
  assert.equal(final.reward, 0)
  assert.equal(final.outcome?.budget.overrun, 1)
  assert.equal(final.tasks.length, 1)
  assert.equal(host.createInputs.length, 2)
})

test("an offline reviewer stays in history; the next round adds exactly one live peer", async (t) => {
  const { host, a, b, state, manage, finish, submit, verify, round, settled, runtime } = await setup(t)
  await round()
  await runtime().noteSessionEvent("session.deleted", b)
  await manage({ tasks: [{ title: "Index" }] })
  const grown = await state()
  assert.equal(host.createInputs.length, 3)
  assert.equal(grown.members[0].sessionID, a)
  assert.equal(grown.members[1].sessionID, b)
  assert.equal(grown.members[1].status, "offline")
  assert.equal(grown.tasks[0].verifiedBy, grown.members[1].id)
  const c = grown.members[2].sessionID
  assert.ok(![a, b].includes(c))
  await submit("t2", a)
  await verify("t2", c)
  await manage(finish)
  assert.equal((await settled()).tasks[1].verifiedBy, grown.members[2].id)
})

test("late usage after explicit finish still participates in final settlement", async (t) => {
  const { host, a, state, manage, finish, round, restart, runtime } = await setup(t)
  await round()
  await restart({ finalizationQuietMs: 100 })
  await manage(finish)
  const closing = await state()
  assert.equal(closing.status, "finalizing")
  assert.equal(closing.reward, undefined)
  host.requireSession(a).tokens.input = 200_001
  await runtime().noteUsage(a, 200_001)
  await t.waitFor(async () => assert.ok((await state()).manager?.resultDeliveredAt), { timeout: 4_000 })
  const final = await state()
  assert.equal(final.status, "budget_exhausted")
  assert.equal(final.reward, 0)
  assert.equal(final.outcome?.budget.overrun, 1)
})

test("the default team still settles on its last verification; late manager requests leave its ledger unchanged", async (t) => {
  const { state, manage, finish, round, settled } = await setup(t, false)
  const add = { tasks: [{ title: "Examples" }] }
  await manage(add, "team_not_ongoing")
  await manage(finish, "team_not_ongoing")
  await round()
  const final = await settled()
  await manage(add, "team_not_running")
  await manage(finish, "team_not_running")
  assert.deepEqual((await state()).budget, final.budget)
  assert.deepEqual((await state()).tasks, final.tasks)
})

test("closing and appending race under the same team lock; accepted work is never lost", async (t) => {
  const { host, manager, teamID, a, b, state, manage, finish, submit, verify, round, settled } = await setup(t)
  await round()
  const add = { tasks: [{ title: "Index" }] }
  const request = (input: object) => host.callTool("team_create", manager, { teamID, ...input })
  const [closing, appending] = await Promise.all([request(finish), request(add)])
  assert.notEqual(closing.output.ok, appending.output.ok)
  if (closing.output.ok) {
    assert.equal(appending.output.error.code, "team_not_running")
  } else {
    assert.equal(closing.output.error.code, "tasks_not_verified")
    await submit("t2", b)
    await verify("t2", a)
    await manage(finish)
  }
  const final = await settled()
  assert.equal(final.tasks.length, appending.output.ok ? 2 : 1)
  await manage(add, "team_not_running")
  await manage(finish, "team_not_running")
  const after = await state()
  assert.deepEqual(after.tasks, final.tasks)
  assert.deepEqual(after.members, final.members)
  assert.deepEqual(after.budget, final.budget)
  assert.deepEqual(after.outcome, final.outcome)
  assert.deepEqual(after.events, final.events)
  assert.equal(host.createInputs.length, 2)
})

test("only an explicit handover from the creator's terminal team carries prior work; usage and identities stay separate", async (t) => {
  const { host, manager, teamID, a, b, state, tool, manage, finish, round, settled, runtime } = await setup(t)
  const next = { objective: "Prepare a follow-up", acceptance: ["Reviewed"], members: 2 }
  const handover = { ...next, handoverFrom: teamID }
  await tool("message", a, { to: "B", text: "private-draft" })
  await round()
  await tool("create", manager, handover, "handover_not_terminal")
  await manage(finish)
  const original = await settled()
  await tool("create", host.createUserSession().id, handover, "not_team_manager")
  const create = host.ctx.session.create
  host.ctx.session.create = async () => ({ id: a })
  await tool("create", manager, handover, "invalid_session")
  host.ctx.session.create = create
  assert.equal(host.createInputs.length, 2)

  const unrelated = await tool("create", manager, next)
  for (const { sessionID } of unrelated.members) {
    const brief = host.inbox(sessionID).find((item) => kind(item) === "brief")!.text
    assert.ok(!brief.includes(teamID))
    assert.doesNotMatch(brief, /private-draft|Wrote t1/)
  }
  await tool("cancel", manager, { teamID: unrelated.teamID })
  const followup = await tool("create", manager, handover)
  for (const { sessionID } of followup.members) {
    assert.ok(![a, b].includes(sessionID))
    const brief = host.inbox(sessionID).find((item) => kind(item) === "brief")!.text
    assert.ok(brief.includes(teamID) && brief.includes("Wrote t1"))
    assert.ok(!brief.includes(a) && !brief.includes(b))
    assert.doesNotMatch(brief, /private-draft/)
  }
  const fresh = followup.members[0].sessionID
  assert.equal((await runtime().resolveCaller(a)).teamID, teamID)
  assert.equal((await runtime().resolveCaller(fresh)).teamID, followup.teamID)
  await runtime().noteUsage(fresh, 12_345)
  assert.equal((await runtime().get(followup.teamID)).budget.tokensObserved, 12_345)
  assert.deepEqual(await state(), original)
})
