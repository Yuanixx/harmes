import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"

import { FakeOpenCode } from "./fake-opencode.ts"

const goal = { objective: "check independent budgets", acceptance: ["peer verified"], members: 2 }

async function boot(t: TestContext, budget: { memberTokenBudget?: number; tokenBudget?: number } = {}, defaultTokenBudget?: number) {
  const host = new FakeOpenCode()
  const handle = await host.install({ finalizationQuietMs: 20, finalizationTimeoutMs: 500, defaultTokenBudget })
  t.after(() => handle.dispose())
  const manager = host.createUserSession()
  const { output } = await host.callTool("team_create", manager.id, { ...goal, ...budget })
  assert.equal(output.ok, true)
  const [a, b] = output.members.map(({ sessionID }: { sessionID: string }) => host.requireSession(sessionID))
  const state = () => handle.runtime.get(output.teamID)
  const tool = async (name: string, sessionID: string, input = {}) =>
    (await host.callTool(`team_${name}`, sessionID, input)).output
  return { a, b, state, tool, runtime: handle.runtime }
}

test("default 200k per member: reads are free, writes and reasoning count, raw totals stay independent", async (t) => {
  const { a, b, state, tool } = await boot(t)
  assert.equal((await state()).budget.memberTokenBudget, 200_000)
  a.tokens.cache.read = 900_000
  assert.equal((await tool("observe", b.id)).view.budget.remainingTokens, 200_000)
  a.tokens = { input: 120_000, output: 30_000, reasoning: 20_000, cache: { read: 950_000, write: 30_000 } }
  b.tokens.input = 160_000
  const { view } = await tool("observe", b.id)
  assert.equal(view.budget.remainingTokens, 0)
  assert.equal(view.budget.tokensObserved, 1_310_000)
  const equal = await state()
  assert.equal(equal.status, "running")
  assert.deepEqual(equal.budget.usage?.recentDeltas, [200_000, 160_000])
  a.tokens.output++
  await tool("observe", b.id)
  const over = await state()
  assert.equal(over.status, "budget_exhausted")
  assert.equal(over.outcome?.budget.observed, 200_001)
  assert.equal(over.outcome?.budget.overrun, 1)
  assert.equal(over.reward, 0)
})

test("per-member reserve permits low-pressure work; verification settles by the largest charge", async (t) => {
  const { a, b, state, tool, runtime } = await boot(t, { memberTokenBudget: 10_000 })
  a.tokens.input = 4_000
  a.tokens.cache.read = 30_000
  b.tokens.input = 4_000
  assert.equal((await tool("create_task", b.id, { title: "work" })).ok, true)
  assert.equal((await tool("claim", b.id, { task: "t1" })).ok, true)
  assert.equal((await tool("complete", b.id, { task: "t1", summary: "done", evidence: "work" })).ok, true)
  b.tokens.output = 6_000
  assert.equal((await tool("verify", a.id, { task: "t1", evidence: "checked" })).ok, true)
  await t.waitFor(async () => assert.equal((await state()).status, "completed"), { timeout: 2_000 })
  const settled = await state()
  assert.equal(settled.reward, 1)
  assert.equal(settled.outcome?.budget.observed, 10_000)
  assert.equal(settled.outcome?.budget.compliance, "compliant")
  assert.equal(settled.budget.tokensObserved, 44_000)

  const split = { input: 4_000, output: 0, reasoning: 0, cacheRead: 40_000, cacheWrite: 0 }
  await runtime.noteUsage(a.id, 44_000, split)
  assert.equal((await state()).usageIntegrity?.integrity.budgetViolationDetected, false)
  await runtime.noteUsage(a.id, 50_001, { ...split, output: 6_001 })
  await runtime.noteUsage(b.id, 10_001, { ...split, output: 6_000, cacheRead: 1 })
  const late = await state()
  assert.equal(late.usageIntegrity?.integrity.budgetViolationDetected, true)
  assert.equal(late.usageIntegrity?.lifetimeUsage.tokens, 60_002)
  assert.deepEqual(late.outcome, settled.outcome)
})

for (const source of ["explicit", "configured"] as const) {
  test(`${source} legacy tokenBudget still shares the gross ledger, including reads`, async (t) => {
    const { a, b, state, tool } = source === "explicit" ? await boot(t, { tokenBudget: 1_000 }) : await boot(t, {}, 1_000)
    assert.equal((await state()).budget.memberTokenBudget, undefined)
    a.tokens.cache.read = 700
    b.tokens.input = 301
    await tool("observe", a.id)
    const current = await state()
    assert.equal(current.status, "budget_exhausted")
    assert.equal(current.outcome?.budget.observed, 1_001)
  })
}

test("conflicting caps are rejected before member sessions are created", async (t) => {
  const host = new FakeOpenCode()
  const handle = await host.install()
  t.after(() => handle.dispose())
  const manager = host.createUserSession()
  const { output } = await host.callTool("team_create", manager.id, { ...goal, tokenBudget: 500, memberTokenBudget: 500 })
  assert.equal(output.ok, false)
  assert.equal(host.createInputs.length, 0)
})

test("managed tools separate the largest individual charge from gross team usage", async (t) => {
  const host = new FakeOpenCode()
  const handle = await host.install()
  t.after(() => handle.dispose())
  const manager = host.createUserSession()
  const created = await host.callTool("team_create", manager.id, goal)
  assert.equal(created.output.budget.memberTokenBudget, 200_000)
  assert.match(created.content ?? "", /0\/200000 new tokens per member/)
  const { teamID, members } = created.output
  const a = host.requireSession(members[0].sessionID)
  a.tokens.input = 100
  a.tokens.cache.read = 500_000
  host.requireSession(members[1].sessionID).tokens.reasoning = 200
  const observed = await host.callTool("team_observe", a.id)
  assert.match(observed.content ?? "", /new tokens=100\/200000 total=500100/)
  for (const response of [
    observed,
    await host.callTool("team_status", manager.id, { teamID }),
    await host.callTool("team_result", manager.id, { teamID }),
    await host.callTool("team_list", manager.id),
  ]) {
    assert.match(response.content ?? "", /200\/200000 new tokens per member \(excludes cache reads\)/)
    assert.match(response.content ?? "", /team total 500300 tokens \(includes cache reads\)/)
  }
})
