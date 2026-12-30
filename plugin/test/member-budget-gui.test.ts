import assert from "node:assert/strict"
import { test } from "node:test"

import {
  buildActivityItems, buildBudget, buildCopySummary, buildIndicatorView, buildMembers,
  buildResultView, buildRunAnalysis, normalizeSnapshot, summarizeSnapshot,
} from "../gui/model.ts"

const raw = {
  teamID: "t", status: "running",
  members: [
    { id: "A", usage: { tokensObserved: 660, breakdown: { cacheRead: 600, cacheWrite: 60 } } },
    { id: "B", usage: { tokensObserved: 90, breakdown: { reasoning: 90 } } },
  ],
  budget: {
    memberTokenBudget: 100, memberTokensUsed: 90, tokensObserved: 750,
    usage: { breakdown: { cacheRead: 600, cacheWrite: 60, reasoning: 90 } },
  },
}

test("panel, indicator, summary and analysis compare the highest charge to the per-member cap", () => {
  const snapshot = normalizeSnapshot(raw)
  const budget = buildBudget(snapshot)
  assert.equal(budget.ratio, 0.9)
  assert.equal(budget.barValue, 90)
  assert.equal(budget.barMax, 100)
  assert.equal(budget.overBy, 0)
  assert.equal(budget.totals.processed, 750)
  assert.equal(budget.breakdown.uncovered, 0)
  assert.deepEqual(buildMembers(snapshot).map((m) => m.newTokens), [60, 90])
  const summary = summarizeSnapshot(snapshot, { role: "manager" })
  const indicator = buildIndicatorView([summary])
  assert.match(indicator?.title ?? "", /最高单人新用量.*90\/100.*全队总量 750/)
  assert.doesNotMatch(indicator?.title ?? "", /已超额/)
  const result = buildResultView(snapshot)
  assert.equal(result.resource.memberTokensUsed, 90)
  assert.match(buildCopySummary(snapshot, result), /最高单人新用量.*90 \/ 100.*全队总量 750/)

  const events = [{ teamID: "t", seq: 1, at: 1, type: "usage.sampled", data: { totalDelta: 750, teamTokensObserved: 750, tokenBudget: 100 } }]
  const analysis = buildRunAnalysis(snapshot, events)
  assert.equal(analysis.totals.budgetRatio, 0.9)
  assert.equal(analysis.totals.tokensObserved, 750)
  assert.equal(analysis.totals.breakdownSum, 750)
  assert.equal(analysis.efficiency.ledgerGap, 0)
  assert.equal(analysis.members[0].share, 660 / 750)
  assert.equal(analysis.members[0].newTokens, 60)
  assert.match(buildActivityItems(snapshot, events)[0].detail, /团队累计 750（含缓存读取）/)
})

test("member projection takes precedence, including zero; missing projection falls back to member splits", () => {
  const budget = { ...raw.budget, memberTokensUsed: undefined }
  const snapshot = normalizeSnapshot({ ...raw, budget })
  assert.equal(snapshot.budget.memberTokensUsed, 90)
  assert.equal(buildBudget(normalizeSnapshot({ ...raw, budget: { ...budget, memberTokensUsed: 0 } })).ratio, 0)
  const over = buildBudget(normalizeSnapshot({ ...raw, budget: { ...budget, memberTokensUsed: 101 } }))
  assert.equal(over.overBy, 1)
  assert.equal(over.barValue, 100)
  const legacy = normalizeSnapshot({ ...raw, budget: { tokenBudget: 100, tokensObserved: 750 } })
  assert.equal(buildBudget(legacy).overBy, 650)
  assert.equal(buildRunAnalysis(legacy).totals.budgetRatio, 7.5)
})
