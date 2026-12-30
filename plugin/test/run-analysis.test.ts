/**
 * Offline unit tests for buildRunAnalysis(snapshot, events) — usage and collaboration view.
 * Numbers are computed only from the existing snapshot + events; anything the event stream does
 * not contain must be labelled unavailable instead of invented.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { buildRunAnalysis, normalizeEvent, normalizeSnapshot } from "../gui/model.ts"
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
    // No visible collaboration between #13 and #14.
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

test("run analysis: latest cumulative member split replaces earlier values and includes the current delta", () => {
  const { snapshot } = synthetic()
  snapshot.members[0].usage = undefined
  const samples = [10, 20].map((delta, i) => {
    const breakdown = bd(i ? 30 : 10, 0, 0, 0, 0)
    return event(i + 1, T + i, "usage.sampled", { data: { members: [
      { memberID: "A", delta, breakdown },
      { memberID: "C", delta, breakdown, breakdownDelta: bd(delta, 0, 0, 0, 0) },
    ] } })
  })
  const view = buildRunAnalysis(snapshot, samples)
  for (const id of ["A", "C"]) {
    const member = view.members.find((item) => item.id === id)!
    assert.equal(member.tokensObserved, 30)
    assert.equal(member.breakdownSource, "usage_events")
    assert.deepEqual(member.breakdown, bd(30, 0, 0, 0, 0))
  }
  const next = event(3, T + 2, "usage.sampled", { data: { members: [
    { memberID: "A", delta: 5, breakdownDelta: bd(0, 5, 0, 0, 0) },
  ] } })
  const mixed = buildRunAnalysis(snapshot, [...samples, next])
  assert.deepEqual(mixed.members.find((item) => item.id === "A")!.breakdown, bd(30, 5, 0, 0, 0))
})

test("run analysis: missing paths cannot establish a repeated lock", () => {
  const { snapshot, events } = synthetic()
  const noPaths = events.map((item) => item.type === "file.locked"
    ? { ...item, data: item.seq === 6 ? {} : { path: "  " } } : item)
  const locks = buildRunAnalysis(snapshot, noPaths).operations.find((item) => item.key === "repeated_file_locks")!
  assert.equal(locks.count, 0)
  assert.match(locks.detail, /2 条锁定记录缺少路径/)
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

test("run analysis: missing file lock stops the phase chain even if completion and verification exist", () => {
  const { snapshot } = synthetic()
  snapshot.status = "completed"
  snapshot.budget.tokensObserved = 30
  snapshot.budget.usage = undefined
  snapshot.eventSeq = 8
  const events = [
    event(1, T, "team.created"),
    event(2, T + 100, "task.claimed"),
    event(3, T + 200, "usage.sampled", { data: { totalDelta: 10 } }),
    event(4, T + 300, "task.completed"),
    event(5, T + 400, "usage.sampled", { data: { totalDelta: 10 } }),
    event(6, T + 500, "task.verified"),
    event(7, T + 600, "usage.sampled", { data: { totalDelta: 10 } }),
    event(8, T + 700, "team.completed"),
  ]
  const view = buildRunAnalysis(snapshot, events)
  assert.equal(view.phases.reduce((sum, phase) => sum + (phase.tokens ?? 0), 0), 30)
  assert.deepEqual(view.phases.map((phase) => phase.tokens), [0, 30, null, null, null])
  assert.equal(view.phases[1].endAt, T + 700)
  assert.ok(view.phases.slice(2).every((phase) => phase.status === "unavailable" && phase.startAt === null))
  assert.equal(view.metrics.completionToVerification.tokens, 10, "independent metric still has both events")
})

function analyzeTaskEvents(events: PanelEvent[]) {
  const { snapshot } = synthetic()
  return buildRunAnalysis({
    ...snapshot,
    status: "running",
    eventSeq: Math.max(...events.map((item) => item.seq)),
    updatedAt: Math.max(...events.map((item) => item.at)),
  }, events)
}

function verificationRows(view: ReturnType<typeof buildRunAnalysis>) {
  return view.taskVerifications.map(({ taskID, status, completedBy, verifiedBy, durationMs }) =>
    [taskID, status, completedBy, verifiedBy, durationMs])
}

test("run analysis: interleaved task waits pair by ID while the team interval can cross tasks", () => {
  const events = [
    event(1, T + 61_408, "task.completed", { taskID: "t2", memberID: "B" }),
    event(2, T + 64_777, "task.completed", { taskID: "t1", memberID: "A" }),
    event(3, T + 70_000, "usage.sampled", { data: { totalDelta: 15 } }),
    event(4, T + 77_497, "task.verified", { taskID: "t1", memberID: "B" }),
    event(5, T + 77_700, "usage.sampled", { data: { totalDelta: 25 } }),
    event(6, T + 77_917, "task.verified", { taskID: "t2", memberID: "A" }),
  ]
  const view = analyzeTaskEvents(events.reverse())
  const team = view.metrics.completionToVerification
  assert.equal(team.durationMs, 16_089)
  assert.equal(team.tokens, 15)
  assert.equal(team.steps, 3)
  assert.deepEqual(view.taskVerifications, [
    { taskID: "t2", title: null, completedBy: "B", verifiedBy: "A", status: "verified", durationMs: 16_509 },
    { taskID: "t1", title: "实现解析器", completedBy: "A", verifiedBy: "B", status: "verified", durationMs: 12_720 },
  ])
})

test("run analysis: cancellation, merge and reopening close only the affected submission", () => {
  const view = analyzeTaskEvents([
    event(1, T, "task.completed", { taskID: "t1", memberID: "A" }),
    event(2, T + 100, "task.completed", { taskID: "t2", memberID: "B" }),
    event(3, T + 200, "task.completed", { taskID: "t3", memberID: "B" }),
    event(4, T + 300, "task.cancelled", { taskID: "t2" }),
    event(5, T + 400, "task.merged", { taskID: "t3" }),
    event(6, T + 500, "task.reopened", { taskID: "t1" }),
    event(7, T + 600, "task.completed", { taskID: "t1", memberID: "B" }),
    event(8, T + 700, "task.completed", { taskID: "t1", memberID: "A" }),
    event(9, T + 800, "task.verified", { taskID: "t1", memberID: "A" }),
    event(10, T + 900, "task.verified", { taskID: "t1", memberID: "B" }),
    event(11, T + 1_000, "task.verified", { taskID: "t2", memberID: "A" }),
    event(12, T + 1_100, "task.completed", { taskID: "t3", memberID: "A" }),
  ])
  assert.deepEqual(verificationRows(view), [
    ["t1", "reopened", "A", null, null],
    ["t2", "cancelled", "B", null, null],
    ["t3", "merged", "B", null, null],
    ["t1", "verified", "B", "A", 200],
  ])
})

test("run analysis: sequence gaps break pending pairs but contiguous later submissions still pair", () => {
  const view = analyzeTaskEvents([
    event(1, T, "task.completed", { taskID: "t1", memberID: "A" }),
    event(2, T + 100, "task.completed", { taskID: "t2", memberID: "B" }),
    event(4, T + 300, "task.verified", { taskID: "t1", memberID: "B" }),
    event(5, T + 400, "task.completed", { taskID: "t2", memberID: "A" }),
    event(5, T + 400, "task.completed", { taskID: "t3", memberID: "B" }),
    event(6, T + 500, "task.verified", { taskID: "t2", memberID: "B" }),
  ])
  assert.equal(view.coverage.partialHistory, true)
  assert.deepEqual(verificationRows(view), [
    ["t1", "incomplete", "A", null, null],
    ["t2", "incomplete", "B", null, null],
    ["t1", "incomplete", null, "B", null],
    ["t2", "verified", "A", "B", 100],
  ])
})

test("run analysis: missing task IDs and self-verification cannot establish a wait", () => {
  const view = analyzeTaskEvents([
    event(1, T, "task.completed", { memberID: "A" }),
    event(2, T + 100, "task.verified", { taskID: "  ", memberID: "B" }),
    event(3, T + 200, "task.completed", { taskID: "t1", memberID: "A" }),
    event(4, T + 300, "task.verified", { taskID: "t1", memberID: "A" }),
  ])
  assert.deepEqual(verificationRows(view), [
    [null, "incomplete", "A", null, null],
    [null, "incomplete", null, "B", null],
    ["t1", "incomplete", "A", "A", null],
  ])
})

test("run analysis: missing or reversed timestamps differ from a measured zero wait", () => {
  const { snapshot } = synthetic()
  for (const [start, end, expected] of [[undefined, T, null], [T, undefined, null], [T + 1, T, null], [T, T, 0]] as const) {
    const view = analyzeTaskEvents([
      normalizeEvent({ teamID: snapshot.teamID, seq: 1, at: start, type: "task.completed", taskID: "t1", memberID: "A" })!,
      normalizeEvent({ teamID: snapshot.teamID, seq: 2, at: end, type: "task.verified", taskID: "t1", memberID: "B" })!,
    ])
    assert.equal(view.metrics.completionToVerification.durationMs, expected)
    assert.equal(view.taskVerifications[0].status, "verified")
    assert.equal(view.taskVerifications[0].durationMs, expected)
  }
})

test("run analysis: post-terminal events cannot finish a pending wait or start a new one", () => {
  const { snapshot } = synthetic()
  const view = buildRunAnalysis({ ...snapshot, eventSeq: 4 }, [
    event(1, T, "task.completed", { taskID: "t1", memberID: "B" }),
    event(2, T + 100, "budget.exhausted"),
    event(3, T + 200, "task.verified", { taskID: "t1", memberID: "A" }),
    event(4, T + 300, "task.completed", { taskID: "t2", memberID: "A" }),
  ])
  assert.equal(view.coverage.eventCount, 4)
  assert.equal(view.metrics.completionToVerification.status, "unavailable")
  assert.deepEqual(view.taskVerifications, [
    { taskID: "t1", title: "实现解析器", completedBy: "B", verifiedBy: null, status: "unverified", durationMs: null },
  ])
})

test("run analysis: internal gaps and missing exhaustion evidence are visible", () => {
  const { snapshot, events } = synthetic()
  const gap = buildRunAnalysis(snapshot, events.filter((item) => item.seq !== 7))
  assert.equal(gap.coverage.partialHistory, true)
  assert.match(gap.coverage.note, /可能不完整/)
  const missing = buildRunAnalysis(snapshot, events.filter((item) => item.type !== "budget.exhausted"))
  assert.equal(missing.beforeExhaustion.status, "unavailable")
  assert.equal(missing.beforeExhaustion.at, null)
  assert.match(missing.beforeExhaustion.note, /缺少.*budget\.exhausted/)
  assert.ok(missing.unavailable.some((item) => item.key === "exhaustion"))
})

test("run analysis: breakdown and phase samples above the ledger show the excess", () => {
  const { snapshot, events } = synthetic()
  snapshot.budget.tokensObserved = 100
  const view = buildRunAnalysis(snapshot, events)
  assert.equal(view.totals.uncovered, -11)
  assert.equal(view.efficiency.ledgerGap, -11)
  assert.equal(view.efficiency.withActivityTokens, 105)
  assert.equal(view.efficiency.activityShare, 105 / 111)
  assert.match(view.totals.note, /高于.*11/)
  assert.ok(view.notes.some((note) => /阶段归属合计.*高于.*11/.test(note)))
})

test("run analysis: phases stop at the matching terminal event, coverage includes subsequent acceptance", () => {
  const { snapshot, events } = synthetic()
  for (const [status, type] of [
    ["completed", "team.completed"], ["failed", "team.failed"],
    ["cancelled", "team.cancelled"], ["budget_exhausted", "budget.exhausted"],
  ]) {
    const view = buildRunAnalysis({ ...snapshot, status, eventSeq: 16, updatedAt: T + 99_000 }, [
      ...events.slice(0, 14), event(15, T + 8_000, type), event(16, T + 90_000, "acceptance.recorded"),
    ])
    assert.equal(view.phases[4].endAt, T + 8_000, status)
    assert.equal(view.phases[4].durationMs, 2_000)
    assert.equal(view.phases[4].eventCount, 5)
    assert.equal(view.coverage.eventCount, 16)
    assert.equal(view.coverage.partialHistory, false)
  }
})

test("run analysis: latest cumulative late usage is separate from the frozen ledger and samples", () => {
  const { snapshot, events } = synthetic()
  snapshot.budget.tokensObserved = 800_061
  const original = buildRunAnalysis(snapshot, events)
  assert.equal(original.totals.lateTokens, null)
  assert.equal(original.totals.lifetimeTokens, null)
  const view = buildRunAnalysis({ ...snapshot, eventSeq: 17 }, [
    ...events,
    event(17, T + 10_000, "usage.late_detected", { data: { lateTokens: 49_319, lifetimeTokens: 849_380 } }),
    event(16, T + 9_000, "usage.late_detected", { data: { lateTokens: 100, lifetimeTokens: 800_161 } }),
    event(18, T + 11_000, "usage.late_detected", { teamID: "other", data: { lateTokens: 999_999 } }),
  ])
  assert.equal(view.totals.tokensObserved, 800_061)
  assert.equal(view.totals.lateTokens, 49_319)
  assert.equal(view.totals.lifetimeTokens, 849_380)
  assert.deepEqual(view.phases, original.phases)
  assert.equal(view.coverage.usageSampleEvents, 7)
  assert.equal(view.coverage.partialHistory, false)
})

test("run analysis: key metrics, pre-exhaustion steps, repeated operations and event coverage", () => {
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

  const operations = new Map(view.operations.map((item) => [item.key, item]))
  assert.equal(operations.get("repeat_read")!.status, "unavailable")
  assert.equal(operations.get("repeat_read")!.count, null)
  assert.match(operations.get("repeat_read")!.suggestion!, /建议/)
  assert.equal(operations.get("repeat_observe")!.status, "unavailable")
  assert.equal(operations.get("repeat_test")!.status, "unavailable")
  assert.equal(operations.get("repeated_file_locks")!.status, "measured")
  assert.equal(operations.get("repeated_file_locks")!.count, 1)
  assert.match(operations.get("repeated_file_locks")!.detail, /src\/a\.ts×2/)

  assert.equal(view.efficiency.status, "measured")
  assert.equal(view.efficiency.sampledTokens, 111)
  assert.equal(view.efficiency.withoutActivityWindows, 1)
  assert.equal(view.efficiency.withoutActivityTokens, 6)
  assert.equal(view.efficiency.withActivityTokens, 105)
  assert.equal(view.efficiency.activityShare, 105 / 111)
  assert.equal(view.efficiency.ledgerGap, 0)
  assert.doesNotMatch(JSON.stringify(view), /有效工作|无效重复|浪费|无有效产出|上限估计/)

  assert.equal(view.coverage.eventCount, 15, "other-team event ignored")
  assert.equal(view.coverage.usageSampleEvents, 7, "other-team usage sample ignored")
  assert.equal(view.coverage.partialHistory, false)
  assert.ok(view.unavailable.some((item) => item.key === "operations.repeat_read"))
  assert.ok(view.unavailable.some((item) => item.key === "operations.repeat_observe"))
  assert.ok(view.unavailable.some((item) => item.key === "operations.repeat_test"))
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
  assert.equal(view.efficiency.activityShare, null)
  assert.equal(view.efficiency.withoutActivityWindows, null)
  for (const member of view.members) {
    assert.equal(member.status, "unavailable")
    assert.equal(member.tokensObserved, null)
    assert.equal(member.breakdown, null)
  }
  const operations = new Map(view.operations.map((item) => [item.key, item]))
  assert.equal(operations.get("repeat_read")!.status, "unavailable")
  assert.equal(operations.get("repeated_file_locks")!.count, 0)

  const keys = view.unavailable.map((item) => item.key)
  for (const expected of ["totals.breakdown", "phase.understanding", "metric.first_code_modification", "operations.repeat_read", "efficiency"]) {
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
  assert.equal(ft.efficiency.sampledTokens, 197_600)
  assert.equal(ft.efficiency.withActivityTokens, 63_100)
  assert.equal(ft.efficiency.activityShare, 63_100 / 197_600)
  assert.equal(ft.efficiency.withoutActivityWindows, 2)
  assert.equal(ft.efficiency.withoutActivityTokens, 134_500)
  assert.equal(ft.efficiency.ledgerGap, 2_708)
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
  assert.equal(none.efficiency.status, "unavailable")
  assert.equal(none.efficiency.sampledTokens, 0)
  assert.equal(none.efficiency.withActivityTokens, null)
  assert.equal(none.efficiency.withoutActivityTokens, null)
  assert.equal(none.efficiency.activityShare, null)
  assert.equal(none.efficiency.ledgerGap, 84_000)
})
