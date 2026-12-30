import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { setImmediate as drain } from "node:timers/promises"

import { installHarmes } from "../src/install.ts"
import { FakeOpenCode } from "./fake-opencode.ts"

type Setup = { active?: boolean; timeoutMs?: number; host?: FakeOpenCode }

async function settle(t: TestContext, { active = true, timeoutMs, host = new FakeOpenCode() }: Setup = {}) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 })
  // Use production defaults: FakeOpenCode.install normally shortens both settlement windows.
  if (timeoutMs !== undefined) host.options.finalizationTimeoutMs = timeoutMs
  let handle = await installHarmes(host.ctx)
  t.after(() => handle.dispose())
  const { runtime } = handle
  const { id } = await runtime.createTeam({
    goal: { objective: "settle slow steps", acceptance: ["peer verified"], constraints: [] },
    members: ["A", "B"].map((id) => ({ id, name: id, sessionID: host.createUserSession({ id }).id })),
    tasks: [{ id: "t1", title: "work" }],
    maxMessages: 200,
  })
  const b = host.requireSession("B")
  const state = () => handle.runtime.get(id)
  const restart = async () => {
    await handle.dispose()
    handle = await installHarmes(host.ctx)
    await drain()
  }
  const event = async (type: string) => {
    host.pushEvent(type, { sessionID: b.id, tokens: b.tokens })
    await drain()
  }
  await runtime.claim(id, "A", "t1")
  await runtime.complete(id, "A", { taskID: "t1", summary: "done" })
  if (active) await event("session.step.started")
  const start = Date.now()
  await runtime.verify(id, "B", { taskID: "t1", evidence: "checked" })
  await drain()
  assert.equal((await state()).status, "finalizing")

  // Let every quiet-window timer run its async transaction before advancing another second.
  const at = async (ms: number) => {
    while (Date.now() < start + ms) {
      t.mock.timers.tick(Math.min(1_000, start + ms - Date.now()))
      await drain()
    }
    return state()
  }
  return { b, host, start, state, at, event, restart }
}

for (const total of [200_000, 200_001]) {
  test(`team 35: settle a 24.496s step only after stable reads (${total} tokens)`, async (t) => {
    const { b, start, state, at, event } = await settle(t)
    await at(5_140)
    await event("session.step.started")
    const pending = await at(10_000)
    assert.equal(pending.status, "finalizing")
    assert.deepEqual(pending.settlement?.executionActiveMembers, ["B"])
    assert.equal(pending.settlement?.deadlineAt, start + 40_000)

    for (const [ms, input] of [[10_657, 100_000], [17_206, 150_000], [24_451, total]]) {
      await at(ms)
      b.tokens.input = input
      await event("session.usage.updated")
      const current = await state()
      assert.equal(current.status, "finalizing")
      assert.equal(current.reward, undefined)
      assert.equal(current.budget.tokensObserved, input)
      assert.equal(b.interrupts, 0, "in-flight tools must reach a durable boundary first")
    }

    await at(24_496)
    await event("session.execution.succeeded")
    assert.equal(b.interrupts, 1)
    const first = await at(25_496)
    assert.equal(first.settlement?.stableReads, 1)
    assert.equal((await at(26_495)).status, "finalizing")
    const result = await at(26_496)
    assert.equal(result.settlement?.stableReads, 2)
    assert.equal(result.outcome?.settlement.usageStable, true)
    assert.equal(result.outcome?.settlement.executionStopped, true)
    assert.equal(result.outcome?.budget.limit, 200_000)
    assert.equal(result.outcome?.budget.observed, total)
    assert.equal(result.usageIntegrity?.lifetimeUsage.lateTokens, 0)
    assert.equal(result.status, total === 200_000 ? "completed" : "budget_exhausted")
    assert.equal(result.reward, total === 200_000 ? 1 : 0)
  })
}

for (const timeoutMs of [undefined, 10_000]) {
  test(`repeated starts cannot renew the ${timeoutMs ? "explicit 10s" : "default 40s"} deadline`, async (t) => {
    const { b, start, state, at, event } = await settle(t, { timeoutMs })
    const limit = timeoutMs ?? 40_000
    for (const ms of [5_140, limit - 1]) {
      await at(ms)
      await event("session.step.started")
      assert.equal((await state()).status, "finalizing")
    }
    const failed = await at(limit)
    assert.equal(failed.outcome?.decidedAt, start + limit)
    assert.equal(failed.status, "failed")
    assert.equal(failed.outcome?.budget.compliance, "unknown")
    assert.equal(failed.reward, 0)
    assert.equal(b.interrupts, 0)

    b.tokens.input = 500
    await event("session.usage.updated")
    const late = await state()
    assert.deepEqual(late.outcome, failed.outcome)
    assert.equal(late.usageIntegrity?.lifetimeUsage.lateTokens, 500)
  })
}

test("an idle team retains its short deadline and finishes after two quiet reads", async (t) => {
  const { at } = await settle(t, { active: false })
  assert.equal((await at(0)).settlement?.timeoutMs, 10_000)
  assert.equal((await at(1_000)).status, "finalizing")
  assert.equal((await at(2_000)).status, "completed")
})

test("a start first observed during settlement gets only the remaining time from entry", async (t) => {
  const { b, start, at, event } = await settle(t, { active: false })
  await at(500)
  assert.equal(b.interrupts, 1, "the session appeared idle on entry")
  await event("session.execution.started")
  await event("session.step.started")
  const waiting = await at(24_496)
  assert.equal(waiting.status, "finalizing")
  assert.equal(waiting.settlement?.deadlineAt, start + 40_000)
  assert.equal(waiting.events.filter((e) => e.type === "settlement.deadline_extended").length, 1)
  assert.equal(b.interrupts, 1, "no interrupt during the new step")
  await event("session.step.ended")
  assert.equal(b.interrupts, 2, "stop the new step at its durable boundary")
  assert.equal((await at(26_496)).status, "completed")
})

test("an outstanding interrupt from the idle snapshot cannot clear a later start", async (t) => {
  const host = new FakeOpenCode()
  const interrupt = host.ctx.session.interrupt
  host.ctx.session.interrupt = async (input) => {
    const result = await interrupt(input)
    // B stops promptly, but the runtime is still awaiting A's acknowledgement.
    if (input.sessionID === "A") await new Promise((resolve) => setTimeout(resolve, 500))
    return result
  }
  const { b, at, event } = await settle(t, { host, active: false })
  // The new step and the old interrupt can share a wall-clock timestamp.
  await event("session.step.started")
  await at(500)
  assert.equal((await at(10_000)).status, "finalizing")
  assert.equal(b.interrupts, 1)
  await event("session.step.ended")
  assert.equal(b.interrupts, 2)
  assert.equal((await at(12_000)).status, "completed")
})

test("restart cannot turn an explicit 10s limit into the default active allowance", async (t) => {
  const { host, at, restart, event } = await settle(t, { active: false, timeoutMs: 10_000 })
  await at(500)
  host.options = {}
  await restart()
  await event("session.step.started")
  const failed = await at(10_000)
  assert.equal(failed.status, "failed")
  assert.equal(failed.reward, 0)
})

test("a late timer cannot count a second stable read outside the explicit deadline", async (t) => {
  const { at, state } = await settle(t, { active: false, timeoutMs: 1_500 })
  assert.equal((await at(1_000)).settlement?.stableReads, 1)
  // Simulate a blocked event loop: the 1500ms callback runs at 2100ms.
  t.mock.timers.tick(1_100)
  await drain()
  const failed = await state()
  assert.equal(failed.status, "failed")
  assert.equal(failed.reward, 0)
})

for (const failure of ["missing session", "hung read"]) {
  test(`unreadable usage after a durable step boundary fails by the deadline: ${failure}`, async (t) => {
    const { b, host, at, event } = await settle(t)
    await at(24_496)
    assert.equal(b.interrupts, 0)
    await event("session.step.ended")
    assert.equal(b.interrupts, 1)
    if (failure === "missing session") {
      host.sessions.delete(b.id)
    } else {
      const get = host.ctx.session.get
      host.ctx.session.get = (input) => input.sessionID === b.id ? new Promise(() => {}) : get(input)
    }
    const failed = await at(40_000)
    assert.equal(failed.status, "failed")
    assert.equal(failed.outcome?.budget.compliance, "unknown")
    assert.equal(failed.reward, 0)
  })
}
