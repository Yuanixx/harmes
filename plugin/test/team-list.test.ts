import { test } from "node:test"
import assert from "node:assert/strict"

import { buildToolSpecs } from "../src/core/tools.ts"

test("team_list shows active teams before end-state snapshots without changing the managed teams", async () => {
  const teams = ["budget_exhausted", "paused", "cancelled", "running", "finalizing"].map((status, i) => ({
    teamID: `team_1234567${i}`,
    status,
    objective: "First\n  second " + "x".repeat(300),
    tasks: { total: 10, open: 1, claimed: 2, done: 3, verified: 4 },
    budget: { tokensObserved: 42, tokenBudget: 100, messagesSpent: 5, maxMessages: 20 },
  }))
  const original = structuredClone(teams)
  const list = buildToolSpecs({ listManaged: async () => teams } as never).find((s) => s.name === "list")!
  const { content, output } = await list.run({}, "mgr")

  assert.deepEqual(teams, original)
  assert.deepEqual(output, { teams: original })
  assert.deepEqual(content.match(/team_\d+/g), [1, 3, 4, 0, 2].map((i) => teams[i].teamID))
  assert.match(content, /First second/)
  assert.ok(!content.includes("x".repeat(300)))
  assert.match(content, /4\/10/)
  assert.match(content, /42\/100/)
  assert.match(content, /5\/20/)
  const [active, history] = content.split("已结束团队")
  assert.match(active, /活跃团队/)
  assert.match(active, /未领 1.*未提交 2.*待验 3/)
  assert.doesNotMatch(active, /结束时快照/)
  for (const status of ["budget_exhausted", "cancelled"]) {
    assert.match(history, new RegExp(`${status}.*结束时快照.*未领 1.*未提交 2.*待验 3`))
  }
})
