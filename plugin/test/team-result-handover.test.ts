import { test } from "node:test"
import assert from "node:assert/strict"

import { buildToolSpecs, renderResult } from "../src/core/tools.ts"

const teamID = "team_12345678"

function resultTool(result: unknown) {
  return buildToolSpecs({
    async managerResult(id: string, sessionID: string) {
      assert.equal(id, teamID)
      assert.equal(sessionID, "mgr")
      return result
    },
  } as never).find((s) => s.name === "result")!
}

test("team_result handover shows independent acceptance and unfinished work without changing the result", async () => {
  const result = {
    teamID,
    status: "budget_exhausted",
    goal: { objective: "Review prior changes", acceptance: [] },
    independentAcceptance: [{ status: "failed", summary: "Missing migration", source: "manager", at: 1 }],
    tasks: [
      { id: "t1", status: "open", title: "Check schema" },
      { id: "t2", status: "claimed", title: "Fix index", owner: "Alice" },
      { id: "t3", status: "done", title: "Run tests", owner: "Bob", evidence: "report.log:42" },
      { id: "t4", status: "verified", title: "Closed review" },
      { id: "t5", status: "cancelled", title: "Dropped change" },
    ],
    members: [],
    budget: { tokensObserved: 15, tokenBudget: 15, messagesSpent: 1, maxMessages: 10, messageUnits: 1 },
    collaboration: { messages: 1, byPerformative: {}, handoffs: 0, readReceipts: 0 },
    events: { total: 0, last: [] },
  }
  const original = structuredClone(result)
  const tool = resultTool(result)
  assert.equal(tool.permission, "harmes_team_manage")
  const { content, output } = await tool.run({ teamID, handover: true }, "mgr")
  for (const text of [teamID, result.status, result.goal.objective, "failed", "Missing migration", "report.log:42"]) {
    assert.ok(content.includes(text), `Missing ${text} in ${content}`)
  }
  for (const task of result.tasks.slice(0, 3)) {
    for (const text of [task.id, task.status, task.title, task.owner ?? ""]) assert.ok(content.includes(text), text)
  }
  assert.doesNotMatch(content, /Closed review|Dropped change|Recent events:/)
  assert.deepEqual(output, { result: original })
  assert.deepEqual(result, original)

  for (const input of [{ teamID }, { teamID, handover: false }]) {
    const full = await tool.run(input, "mgr")
    assert.equal(full.content, renderResult(original as never))
    assert.deepEqual(full.output, { result: original })
  }
})

test("team_result handover bounds large inputs and preserves the workspace reminder when acceptance is absent", async () => {
  const long = "x".repeat(10_000)
  const tool = resultTool({
    teamID,
    status: "paused",
    goal: { objective: long },
    independentAcceptance: [],
    tasks: Array.from({ length: 100 }, (_, i) => ({ id: `t${i}`, status: "done", title: long, evidence: long })),
  })
  const { content } = await tool.run({ teamID, handover: true }, "mgr")
  assert.ok(content.length < 5000)
  assert.match(content, /independent acceptance.*none/i)
  assert.match(content, /workspace/i)
})
