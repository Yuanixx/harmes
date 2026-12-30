/**
 * Offline unit tests for buildRunAnalysis(snapshot, events) — team run cost & efficiency view.
 * Numbers are computed only from the existing snapshot + events; anything the event stream does
 * not contain must be labelled unavailable instead of invented.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { buildRunAnalysis, normalizeSnapshot } from "../gui/model.ts"
import type { PanelEvent, PanelSnapshot, TokenBreakdown } from "../gui/model.ts"
import { getFixture } from "../gui/fixtures.ts"

const T = 1_800_000_000_000

function bd(input: number, output: number, reasoning: number, cacheRead: number, cacheWrite: number): TokenBreakdown {
  return { input, output, reasoning, cacheRead, cacheWrite }
}

function event(seq: number, at: number, type: string, extra: Partial<PanelEvent> = {}): PanelEvent {
  return { teamID: "team_analysis", seq, at, type, ...extra }
}

function synthetic(): { snapshot: PanelSnapshot; events: PanelEvent[] } {
  const events: PanelEvent[] = [
    event(1, T, "team.created", { data: { objective: "分析测试", members: ["A", "B"] } }),
    event(2, T + 100, "task.created", { memberID: "A", taskID: "t1", data: { title: "实现解析器" } }),
    event(3, T + 900, "usage.sampled", {
      data: {
        totalDelta: 10,
        teamTokensObserved: 10,
        tokenBudget: 120,
        members: [{ memberID: "A", delta: 10, breakdownDelta: bd(10, 0, 0, 0, 0) }],
      },
    }),
    event(4, T + 1_000, "task.claimed", { memberID: "A", taskID: "t1" }),
    event(5, T + 2_000, "usage.sampled", {
      data: {
        totalDelta: 20,
        teamTokensObserved: 30,
        tokenBudget: 120,
        members: [{ memberID: "A", delta: 20, breakdownDelta: bd(20, 0, 0, 0, 0) }],
      },
    }),
    event(6, T + 2_500, "file.locked", { memberID: "A", taskID: "t1", data: { path: "src/a.ts" } }),
    event(7, T + 3_000, "usage.sampled", {
      data: {
        totalDelta: 30,
        teamTokensObserved: 60,
        tokenBudget: 120,
        members: [{ memberID: "B", delta: 30, breakdownDelta: bd(30, 0, 0, 0, 0) }],
      },
    }),
    event(8, T + 4_000, "task.completed", { memberID: "A", taskID: "t1", data: { summary: "完成" } }),
    event(9, T + 4_500, "usage.sampled", {
      data: {
        totalDelta: 15,
        teamTokensObserved: 75,
        tokenBudget: 120,
        members: [{ memberID: "B", delta: 15, breakdownDelta: bd(15, 0, 0, 0, 0) }],
      },
    }),
    event(10, T + 6_000, "task.verified", { memberID: "B", taskID: "t1", data: { evidence: "通过" } }),
    event(11, T + 7_000, "usage.sampled", {
      data: {
        totalDelta: 25,
        teamTokensObserved: 100,
        tokenBudget: 120,
        members: [{ memberID: "A", delta: 25, breakdownDelta: bd(25, 0, 0, 0, 0) }],
      },
    }),
    event(12, T + 7_200, "file.locked", { memberID: "B", taskID: "t1", data: { path: "src/a.ts" } }),
    event(13, T + 7_400, "usage.sampled", {
      data: {
        totalDelta: 5,
        teamTokensObserved: 105,
        tokenBudget: 120,
        members: [{ memberID: "B", delta: 5, breakdownDelta: bd(5, 0, 0, 0, 0) }],
      },
    }),
    // No task/message/file/goal event between #13 and #14: a no-output proxy window.
    event(14, T + 7_500, "usage.sampled", { data: { totalDelta: 6, teamTokensObserved: 111, tokenBudget: 120, members: [] } }),
    event(15, T + 8_000, "budget.exhausted", { data: { trigger: "observed_tokens", reason: "budget exceeded" } }),
    // Another team's event must be ignored.
    { teamID: "team_other", seq: 99, at: T + 7_600, type: "usage.sampled", data: { totalDelta: 99_999 } },
  ]
  const snapshot: PanelSnapshot = {
    teamID: "team_analysis",
    status: "budget_exhausted",
    goal: { objective: "分析测试", acceptance: [], constraints: [] },
    members: [
      {
        id: "A",
        name: "Agent A",
        role: "teammate",
        status: "offline",
        unread: 0,
        usage: { baseline: 0, lastObserved: 55, tokensObserved: 55, breakdown: bd(30, 5, 0, 20, 0) },
      },
      { id: "B", name: "Agent B", role: "teammate", status: "offline", unread: 0, usage: { baseline: 0, lastObserved: 56, tokensObserved: 56 } },
    ],
    tasks: [{ id: "t1", title: "实现解析器", status: "verified", owner: "A", createdBy: "A", deps: [] }],
    budget: {
      tokenBudget: 120,
      tokensObserved: 111,
      maxMessages: 10,
      messagesSpent: 2,
      usage: { breakdown: bd(60, 21, 5, 20, 5) },
    },
    fileLocks: [{ path: "src/a.ts", owner: "B", taskID: "t1", acquiredAt: T + 7_200 }],
    overlaps: [],
    world: { intents: [], overlaps: [] },
    recentMessages: [],
    independentAcceptance: [],
    eventSeq: 15,
    createdAt: T,
    updatedAt: T + 8_000,
  }
  return { snapshot, events }
}

test("run analysis: totals, per-member summary and five-part breakdown come from snapshot evidence", () => {
  const { snapshot, events } = synthetic()
  const view = buildRunAnalysis(snapshot, events)
  assert.equal(view.totals.tokensObserved, 111)
  assert.equal(view.totals.tokenBudget, 120)
  assert.equal(view.totals.hasBreakdown, true)
  assert.equal(view.totals.generated, 26, "output 21 + reasoning 5")
  assert.equal(view.totals.cacheRead, 20)
  assert.equal(view.totals.cacheReadShare, 20 / 111)
  assert.equal(view.totals.parts.length, 5)
  assert.deepEqual(view.totals.parts.map((part) => part.key), ["input", "output", "reasoning", "cacheRead", "cacheWrite"])
  assert.equal(view.totals.uncovered, 0)

  assert.deepEqual(view.members.map((member) => member.id), ["B", "A"], "sorted by tokens desc")
  const a = view.members.find((member) => member.id === "A")!
  assert.equal(a.tokensObserved, 55)
  assert.equal(a.share, 55 / 111)
  assert.equal(a.status, "measured")
  assert.equal(a.breakdownSource, "snapshot")
  assert.equal(a.breakdown!.cacheRead, 20)
  const b = view.members.find((member) => member.id === "B")!
  assert.equal(b.tokensObserved, 56)
  assert.equal(b.breakdownSource, "usage_events", "snapshot has no split; sums per-sample breakdownDelta")
  assert.equal(b.breakdown!.input, 50, "event samples only; the 6-token sample carried no member breakdown")
  assert.equal(b.status, "measured")
})

test("run analysis: phases are partitioned by real event anchors and attribute usage samples", () => {
  const { snapshot, events } = synthetic()
  const view = buildRunAnalysis(snapshot, events)
  assert.deepEqual(
    view.phases.map((phase) => phase.label),
    ["理解目标与环境检查", "文件阅读与代码探索", "代码实现", "测试与修复", "交叉验证"],
  )
  assert.deepEqual(view.phases.map((phase) => phase.status), ["estimated", "estimated", "estimated", "estimated", "estimated"])
  assert.deepEqual(view.phases.map((phase) => phase.tokens), [10, 20, 30, 15, 36])
  assert.deepEqual(view.phases.map((phase) => phase.durationMs), [1_000, 1_500, 1_500, 2_000, 2_000])
  assert.deepEqual(view.phases.map((phase) => phase.eventCount), [4, 2, 2, 2, 5])
  assert.equal(view.phases.reduce((sum, phase) => sum + (phase.tokens ?? 0), 0), 111)
  assert.equal(view.phases[0].startAt, T)
  assert.equal(view.phases[0].endAt, T + 1_000)
  assert.equal(view.phases[4].endAt, T + 8_000)
})

test("run analysis: key metrics, pre-exhaustion steps, waste proxies and effective ratio", () => {
  const { snapshot, events } = synthetic()
  const view = buildRunAnalysis(snapshot, events)
  const first = view.metrics.firstCodeModification
  assert.equal(first.status, "estimated")
  assert.equal(first.tokens, 30, "10 + 20 before the first file.locked")
  assert.equal(first.durationMs, 2_500)
  assert.equal(first.steps, 5)
  assert.match(first.note, /代理边界/)

  const verify = view.metrics.completionToVerification
  assert.equal(verify.status, "estimated")
  assert.equal(verify.tokens, 15)
  assert.equal(verify.durationMs, 2_000)
  assert.equal(verify.steps, 2)

  assert.equal(view.beforeExhaustion.status, "measured")
  assert.equal(view.beforeExhaustion.at, T + 8_000)
  assert.equal(view.beforeExhaustion.steps.length, 5)
  assert.deepEqual(view.beforeExhaustion.steps.map((step) => step.type), [
    "task.claimed",
    "file.locked",
    "task.completed",
    "task.verified",
    "file.locked",
  ])
  assert.deepEqual(view.beforeExhaustion.steps.map((step) => step.tokens), [20, 30, 15, 25, 11])
  assert.equal(view.beforeExhaustion.tokens, 101)
  assert.match(view.beforeExhaustion.steps[0].text, /认领/)

  const waste = new Map(view.waste.map((item) => [item.key, item]))
  assert.equal(waste.get("repeat_read")!.status, "unavailable")
  assert.equal(waste.get("repeat_read")!.count, null)
  assert.match(waste.get("repeat_read")!.suggestion!, /建议/)
  assert.equal(waste.get("repeat_observe")!.status, "unavailable")
  assert.equal(waste.get("repeat_test")!.status, "unavailable")
  assert.equal(waste.get("repeated_file_locks")!.status, "measured")
  assert.equal(waste.get("repeated_file_locks")!.count, 1)
  assert.match(waste.get("repeated_file_locks")!.detail, /src\/a\.ts×2/)
  assert.equal(waste.get("no_output_rounds")!.status, "estimated")
  assert.equal(waste.get("no_output_rounds")!.count, 1)
  assert.equal(waste.get("no_output_rounds")!.tokens, 6)

  assert.equal(view.efficiency.status, "estimated")
  assert.equal(view.efficiency.wasteTokens, 6)
  assert.equal(view.efficiency.effectiveTokens, 105)
  assert.ok(Math.abs(view.efficiency.effectiveShare! - 105 / 111) < 1e-9)
  assert.match(view.efficiency.basis, /上限估计/)

  assert.equal(view.coverage.eventCount, 15, "other-team event ignored")
  assert.equal(view.coverage.usageSampleEvents, 7, "other-team usage sample ignored")
  assert.equal(view.coverage.partialHistory, false)
  assert.ok(view.unavailable.some((item) => item.key === "waste.repeat_read"))
  assert.ok(view.unavailable.some((item) => item.key === "waste.repeat_observe"))
  assert.ok(view.unavailable.some((item) => item.key === "waste.repeat_test"))
  assert.ok(!view.unavailable.some((item) => item.key.startsWith("phase.")), "all phases are measured here")
})

test("run analysis: empty / legacy / missing data is marked unavailable, never fabricated", () => {
  const snapshot = normalizeSnapshot({
    teamID: "team_legacy",
    status: "running",
    goal: { objective: "旧版状态" },
    members: [{ id: "A", name: "Agent A", status: "available" }, { id: "B", name: "Agent B", status: "working" }],
    tasks: [],
    budget: { tokenBudget: 1000, tokensObserved: 0, maxMessages: 10, messagesSpent: 0 },
    eventSeq: 0,
    createdAt: T,
    updatedAt: T,
  })
  const view = buildRunAnalysis(snapshot, [])
  assert.equal(view.totals.hasBreakdown, false)
  assert.equal(view.totals.status, "unavailable")
  assert.equal(view.totals.generated, null)
  assert.equal(view.totals.parts.length, 0)
  assert.match(view.totals.note, /不可获得/)

  for (const phase of view.phases) {
    assert.equal(phase.status, "unavailable")
    assert.equal(phase.tokens, null)
    assert.equal(phase.startAt, null)
    assert.match(phase.note, /无法划分/)
  }
  assert.equal(view.metrics.firstCodeModification.status, "unavailable")
  assert.equal(view.metrics.completionToVerification.status, "unavailable")
  assert.equal(view.beforeExhaustion.status, "not_applicable")
  assert.equal(view.beforeExhaustion.steps.length, 0)
  assert.equal(view.efficiency.status, "unavailable")
  assert.equal(view.efficiency.effectiveShare, null)
  for (const member of view.members) {
    assert.equal(member.status, "unavailable")
    assert.equal(member.tokensObserved, null)
    assert.equal(member.breakdown, null)
  }
  const waste = new Map(view.waste.map((item) => [item.key, item]))
  assert.equal(waste.get("repeat_read")!.status, "unavailable")
  assert.equal(waste.get("no_output_rounds")!.status, "unavailable")
  assert.equal(waste.get("repeated_file_locks")!.count, 0)

  const keys = view.unavailable.map((item) => item.key)
  for (const expected of ["totals.breakdown", "phase.understanding", "metric.first_code_modification", "waste.repeat_read", "efficiency"]) {
    assert.ok(keys.includes(expected), `expected unavailable key ${expected}`)
  }
  assert.doesNotMatch(JSON.stringify(view), /NaN/, "no NaN in the analysis payload")
})

test("run analysis: fixture scenarios degrade cleanly (freetier extends missing phases; normal is running)", () => {
  const freetier = getFixture("freetier")!
  const ft = buildRunAnalysis(freetier.snapshot!, freetier.events!)
  assert.equal(ft.totals.tokensObserved, 200_308)
  assert.equal(ft.totals.hasBreakdown, true)
  assert.equal(ft.totals.cacheRead, 160_256)
  // No task.completed / task.verified in this fixture: implementation runs to the end, later phases unavailable.
  const impl = ft.phases.find((phase) => phase.key === "implementation")!
  assert.equal(impl.status, "estimated")
  assert.match(impl.note, /未观察到/)
  assert.equal(ft.phases.find((phase) => phase.key === "testing")!.status, "unavailable")
  assert.equal(ft.phases.find((phase) => phase.key === "verification")!.status, "unavailable")
  assert.equal(ft.beforeExhaustion.status, "measured")
  assert.ok(ft.beforeExhaustion.steps.length > 0)
  assert.ok(ft.metrics.firstCodeModification.tokens !== null)

  const normal = getFixture("normal")!
  const nm = buildRunAnalysis(normal.snapshot!, normal.events!)
  assert.equal(nm.totals.tokensObserved, 84_000)
  assert.equal(nm.members.length, 3)
  assert.equal(nm.status, "running")
  assert.equal(nm.beforeExhaustion.status, "not_applicable")

  const legacy = getFixture("legacy-minimal")!
  const lg = buildRunAnalysis(legacy.snapshot!, legacy.events!)
  assert.equal(lg.totals.hasBreakdown, false)
  assert.equal(lg.totals.status, "unavailable")
  assert.equal(lg.efficiency.status, "unavailable")
  assert.ok(lg.phases.every((phase) => phase.status === "unavailable"))

  // Partial history (events start after seq 1) is flagged rather than silently treated as complete.
  const partial = buildRunAnalysis(normal.snapshot!, normal.events!.filter((item) => item.seq >= 10))
  assert.equal(partial.coverage.partialHistory, true)
  assert.match(partial.coverage.note, /可能不完整/)

  // No events at all still returns a complete, renderable shape.
  const none = buildRunAnalysis(normal.snapshot!, [])
  assert.equal(none.coverage.eventCount, 0)
  assert.equal(none.coverage.partialHistory, true)
})
