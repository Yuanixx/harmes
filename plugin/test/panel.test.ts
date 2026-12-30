/**
 * Panel view-model tests (fixture-only). These verify mapping, dedupe/ordering, isolation,
 * budget/acceptance/diagnosis rules and adapters; they do not prove a live host integration.
 */

import test from "node:test"
import assert from "node:assert/strict"
import {
  EventStreamSync,
  RequestGuard,
  ScopedCache,
  TerminalNoticeTracker,
  activityPlainText,
  buildActivity,
  buildAttention,
  buildBudget,
  buildConclusionText,
  buildCopySummary,
  buildIndicatorView,
  buildMembers,
  buildOverview,
  buildPanelView,
  buildResultView,
  buildTasks,
  createFixtureDataSource,
  createRpcDataSource,
  decodeRpcResponse,
  dedupeEvents,
  diagnose,
  formatCompactTokens,
  formatInt,
  formatPercent,
  formatRelativeTime,
  isActiveTask,
  isHomeActivity,
  isMergedTask,
  isRevokedTask,
  isTerminalStatus,
  mergeEvents,
  normalizeEvent,
  normalizeSnapshot,
  redactSummary,
  statusView,
  summarizeSnapshot,
  taskStatusView,
} from "../gui/model.ts"
import type { PanelEvent, PanelFixture, PanelSnapshot, TokenBreakdown } from "../gui/model.ts"
import { DEMO_SCENARIOS, PANEL_FIXTURES, getFixture, getScenario } from "../gui/fixtures.ts"
import { FakeOpenCode } from "./fake-opencode.ts"

function fixtureSnapshot(id: string): PanelSnapshot {
  const fixture = getFixture(id)!
  return normalizeSnapshot(fixture.snapshot, fixture.teamID)
}
function fixtureEvents(id: string): PanelEvent[] {
  const fixture = getFixture(id)!
  return (fixture.events ?? []).map(normalizeEvent).filter((event): event is PanelEvent => event !== null)
}
function split(input: number, output: number, reasoning: number, cacheRead: number, cacheWrite = 0): TokenBreakdown {
  return { input, output, reasoning, cacheRead, cacheWrite }
}

test("panel fixtures: all eleven scenarios exist and every fixture normalises and builds without throwing", () => {
  assert.equal(DEMO_SCENARIOS.length, 11)
  const ids = new Set(PANEL_FIXTURES.map((fixture) => fixture.id))
  for (const scenario of DEMO_SCENARIOS) {
    for (const id of scenario.fixtureIds) assert.ok(ids.has(id), `scenario ${scenario.id} references missing fixture ${id}`)
  }
  for (const fixture of PANEL_FIXTURES) {
    assert.equal(fixture.demo, true)
    if (!fixture.snapshot) continue
    const snapshot = normalizeSnapshot(fixture.snapshot, fixture.teamID)
    const events = (fixture.events ?? []).map(normalizeEvent).filter((event): event is PanelEvent => event !== null)
    const view = buildPanelView(snapshot, events)
    assert.ok(view.overview.objective.length > 0)
    assert.equal(view.tasks.counts.total, snapshot.tasks.filter((task) => task.status !== "cancelled").length)
    assert.equal(view.activity.allCount, view.activity.items.length + view.activity.hiddenUsageSamples)
    assert.ok(!view.activity.items.some((item) => item.type.startsWith("message.")))
    assert.ok(view.result.summaryText.includes(snapshot.teamID))
  }
  // Scenario ids match the order of the demo selector.
  assert.deepEqual(
    DEMO_SCENARIOS.map((scenario) => scenario.id),
    [
      "first-run",
      "normal",
      "auth-failure",
      "freetier",
      "duplicate-terminal",
      "accepted-over-budget",
      "completed-unaccepted",
      "out-of-order",
      "long-list",
      "merged-progress",
      "receipts",
    ],
  )
})

test("status mapping: team, member and task labels/tone are explicit and terminal states are recognised", () => {
  assert.deepEqual(statusView("running"), { label: "运行中", tone: "accent", terminal: false })
  assert.deepEqual(statusView("budget_exhausted"), { label: "预算耗尽", tone: "danger", terminal: true })
  assert.deepEqual(statusView("completed"), { label: "已完成", tone: "success", terminal: true })
  assert.equal(statusView("cancelled").terminal, true)
  assert.equal(statusView("paused").terminal, false)
  assert.equal(statusView("mystery").label, "mystery")

  const overview = buildOverview(fixtureSnapshot("normal"), fixtureEvents("normal"))
  assert.equal(overview.status, "running")
  assert.equal(overview.statusLabel, "运行中")
  assert.equal(overview.terminal, false)
  assert.equal(overview.members.find((m) => m.id === "A")!.statusLabel, "工作中")
  assert.equal(overview.members.find((m) => m.id === "C")!.statusLabel, "空闲可用")
  const freetier = buildOverview(fixtureSnapshot("freetier"), fixtureEvents("freetier"))
  assert.equal(freetier.status, "budget_exhausted")
  assert.equal(freetier.statusTone, "danger")
  assert.equal(freetier.members.find((m) => m.id === "A")!.statusLabel, "离线")
  assert.equal(freetier.terminalKey, "team_demo_freetier:terminal:budget_exhausted")
})

test("freetier scenario: 200,308/200,000 tokens, 80% cache reads, 5 tasks (3 claimed/2 open/0 verified), t1↔t5 overlap, 1 broadcast/0 read receipts", () => {
  const snapshot = fixtureSnapshot("freetier")
  const events = fixtureEvents("freetier")
  assert.equal(snapshot.budget.tokensObserved, 200_308)
  assert.equal(snapshot.budget.tokenBudget, 200_000)
  assert.equal(snapshot.budget.usage!.breakdown!.cacheRead, 160_256)
  assert.equal(formatInt(200_308), "200,308")
  assert.equal(snapshot.members.reduce((sum, m) => sum + (m.usage?.tokensObserved ?? 0), 0), 200_308)
  assert.deepEqual(snapshot.members.map((m) => m.usage?.tokensObserved), [62_593, 70_754, 66_961])

  const tasks = buildTasks(snapshot)
  assert.equal(tasks.counts.total, 5)
  assert.equal(tasks.counts.claimed, 3)
  assert.equal(tasks.counts.open, 2)
  assert.equal(tasks.counts.done, 0)
  assert.equal(tasks.counts.verified, 0)
  assert.equal(snapshot.overlaps.length, 1)
  assert.deepEqual([snapshot.overlaps[0].a, snapshot.overlaps[0].b], ["t1", "t5"])
  assert.equal(snapshot.recentMessages.length, 1)
  assert.equal(snapshot.recentMessages[0].performative, "broadcast")
  assert.deepEqual(snapshot.recentMessages[0].readBy, [])

  const budget = buildBudget(snapshot, events)
  assert.equal(budget.overBy, 308)
  assert.equal(budget.percentLabel, "100.2%")
  assert.equal(budget.barValue, 200_000, "the bar fills at 100%")
  assert.equal(budget.barMax, 200_000)
  assert.equal(budget.tone, "danger")
  assert.equal(budget.warning!.level, "strong")
  assert.match(budget.warning!.text, /200,308 \/ 200,000/)
  assert.equal(budget.breakdown.hasDetail, true)
  assert.equal(budget.breakdown.cacheReadShare, 160_256 / 200_308)
  assert.equal(Math.round(budget.breakdown.cacheReadShare! * 100), 80)
  assert.equal(budget.breakdown.sum, 200_308)
  assert.equal(budget.breakdown.uncovered, 0)
  assert.equal(budget.breakdown.parts.length, 5)
  assert.equal(budget.totals.processed, 200_308)
  assert.equal(budget.totals.generated, 3_821)
  assert.equal(budget.totals.output, 2_312)
  assert.equal(budget.totals.reasoning, 1_509)
  assert.equal(budget.totals.cacheRead, 160_256)
  assert.equal(budget.totals.cost, null, "no cost source: amount is not shown")
  assert.equal(budget.eta, null, "no ETA is estimated")
  assert.deepEqual(budget.exhaustion, { trigger: "tokens", label: "Token 预算耗尽" })

  const overview = buildOverview(snapshot, events)
  assert.equal(overview.attention.length <= 3, true)
  assert.equal(overview.attention[0].id, "budget:exhausted")
  assert.equal(overview.attention[0].severity, "high")
  assert.equal(overview.attention[0].tone, "danger")

  const activity = buildActivity(snapshot, events)
  const message = activity.items.find((item) => item.type === "message")!
  assert.ok(message.message)
  assert.equal(message.message!.delivery.status, "delivered")
  assert.match(message.message!.delivery.label, /已送达 2\/2/)
  assert.equal(message.message!.read.readBy.length, 0)
  assert.equal(message.message!.read.label, "未收到已读回执")
  assert.ok(activity.hiddenUsageSamples >= 1, "usage.sampled events are collapsed by default")
  assert.equal(activity.items.some((item) => item.type === "usage.sampled"), false)
  assert.equal(buildActivity(snapshot, events, { showUsageSamples: true }).items.some((item) => item.type === "usage.sampled"), true)

  const result = buildResultView(snapshot, events)
  assert.equal(result.teamExecution.statusLabel, "预算耗尽")
  assert.equal(result.teamExecution.reward, 0)
  assert.equal(result.teamExecution.verifiedTasks, 0)
  assert.equal(result.teamExecution.totalTasks, 5)
  assert.equal(result.teamExecution.unfinished.length, 5)
  assert.equal(result.teamExecution.delivery.state, "delivered")
  assert.equal(result.teamExecution.delivery.idempotencyKey, "harmes-result-team_demo_freetier")
  assert.equal(result.deliverables.status, "none")
  assert.equal(result.deliverables.label, "尚无独立验收记录")
  assert.equal(result.conclusionsDiffer, false)
  assert.match(result.summaryText, /200,308 \/ 200,000/)
  assert.match(result.summaryText, /缓存读取 160,256（80%）/)
})

test("budget thresholds: 80% mild, 95% strong, over-budget while running strong; missing split says 暂无拆分; cost only with a source", () => {
  const base = fixtureSnapshot("normal")
  const at = (tokensObserved: number, extra: Partial<PanelSnapshot> = {}) =>
    normalizeSnapshot({ ...base, budget: { ...base.budget, tokensObserved }, ...extra })
  assert.equal(buildBudget(at(100_000)).warning, null, "50%: no warning")
  const mild = buildBudget(at(160_000))
  assert.equal(mild.warning!.level, "mild")
  assert.equal(mild.tone, "warning")
  assert.match(mild.warning!.text, /80%/)
  const strong = buildBudget(at(190_000))
  assert.equal(strong.warning!.level, "strong")
  assert.equal(strong.tone, "danger")
  const over = buildBudget(at(205_000))
  assert.equal(over.warning!.level, "strong")
  assert.equal(over.overBy, 5_000)
  assert.equal(over.barValue, 200_000)
  assert.equal(over.percentLabel, "102.5%")

  const noSplit = buildBudget(normalizeSnapshot({ ...base, budget: { tokenBudget: 200_000, tokensObserved: 50_000, messagesSpent: 0, maxMessages: 20 } }))
  assert.equal(noSplit.breakdown.hasDetail, false)
  assert.equal(noSplit.breakdown.note, "暂无拆分")
  assert.deepEqual(noSplit.breakdown.parts, [])
  assert.equal(noSplit.totals.generated, 0)
  assert.equal(noSplit.totals.cost, null)

  const withCost = buildBudget(normalizeSnapshot({ ...base, usageCost: { amount: 0.0123, currency: "USD", source: "host-meter" } }))
  assert.deepEqual(withCost.totals.cost, { amount: 0.0123, currency: "USD", source: "host-meter" })

  // Exhaustion triggered by message count, not tokens.
  const messageExhausted = normalizeSnapshot({
    ...base,
    status: "budget_exhausted",
    reason: "message budget exceeded (messages 3/2)",
    reward: 0,
    budget: { ...base.budget, tokensObserved: 10_000, messagesSpent: 3, maxMessages: 2 },
  })
  const exhausted = buildBudget(messageExhausted, [
    { teamID: base.teamID, seq: 1, at: 1, type: "budget.exhausted", data: { trigger: "message_count" } },
  ])
  assert.equal(exhausted.exhaustion!.trigger, "messages")
  assert.equal(exhausted.warning!.level, "strong")
  assert.match(exhausted.warning!.text, /消息条数预算已耗尽：3 \/ 2/)
})

test("independent acceptance is never inferred: completed+reward 1 shows 尚无独立验收记录; passed 6/6 with budget_exhausted shows both verdicts", () => {
  const completedSnapshot = fixtureSnapshot("completed-unaccepted")
  const completedEvents = fixtureEvents("completed-unaccepted")
  assert.equal(completedSnapshot.status, "completed")
  assert.equal(completedSnapshot.reward, 1)
  assert.equal(completedSnapshot.tasks.every((task) => task.status === "verified"), true)
  const completed = buildResultView(completedSnapshot, completedEvents)
  assert.equal(completed.teamExecution.statusLabel, "已完成")
  assert.equal(completed.teamExecution.rewardLabel, "1")
  assert.equal(completed.teamExecution.verifiedTasks, 3)
  assert.equal(completed.deliverables.status, "none")
  assert.equal(completed.deliverables.label, "尚无独立验收记录")
  assert.equal(completed.deliverables.records.length, 0)
  assert.equal(completed.conclusionsDiffer, true, "team completed but nothing was independently accepted")

  const acceptedSnapshot = fixtureSnapshot("accepted-over-budget")
  const acceptedEvents = fixtureEvents("accepted-over-budget")
  const accepted = buildResultView(acceptedSnapshot, acceptedEvents)
  assert.equal(accepted.teamExecution.status, "budget_exhausted")
  assert.equal(accepted.teamExecution.reward, 0)
  assert.equal(accepted.teamExecution.statusTone, "danger")
  assert.equal(accepted.deliverables.status, "passed")
  assert.equal(accepted.deliverables.label, "独立验收通过 6/6")
  assert.equal(accepted.deliverables.passed, 6)
  assert.equal(accepted.deliverables.total, 6)
  assert.equal(accepted.deliverables.records.every((r) => r.status === "passed" && r.statusLabel === "通过"), true)
  assert.equal(accepted.conclusionsDiffer, true, "over-budget team can still pass independent acceptance")
  assert.match(accepted.summaryText, /团队执行：预算耗尽/)
  assert.match(accepted.summaryText, /独立交付验收：独立验收通过 6\/6/)

  // Mixed / failed / insufficient acceptance records map to distinct deliverable states.
  const withRecords = (records: PanelSnapshot["independentAcceptance"]) =>
    buildResultView(normalizeSnapshot({ ...acceptedSnapshot, independentAcceptance: records }), [])
  assert.equal(withRecords([{ id: "a", at: 1, source: "v", status: "failed", summary: "x" }]).deliverables.status, "failed")
  assert.equal(withRecords([{ id: "a", at: 1, source: "v", status: "insufficient", summary: "x" }]).deliverables.status, "mixed")
  assert.equal(
    withRecords([
      { id: "a", at: 1, source: "v", status: "passed", summary: "ok" },
      { id: "b", at: 2, source: "v", status: "failed", summary: "bad" },
    ]).deliverables.label,
    "独立验收部分通过：通过 1 · 未通过 1 · 证据不足 0（共 2）",
  )
  // A member-written "tests passed" message does not count as independent acceptance.
  const messagesOnly = buildResultView(
    normalizeSnapshot({ ...completedSnapshot, independentAcceptance: [], recentMessages: [{ id: "m1", seq: 1, at: 1, from: "A", to: ["B"], performative: "finding", text: "测试全部通过", refs: [], evidence: "自测", readBy: ["B"] }] }),
    [],
  )
  assert.equal(messagesOnly.deliverables.status, "none")
})

test("auth failure: real state stays running; diagnosis appears only with >=3 structured 401 evidence, otherwise only observable facts", () => {
  const snapshot = fixtureSnapshot("auth-failure")
  const events = fixtureEvents("auth-failure")
  assert.equal(snapshot.status, "running")
  assert.equal(snapshot.tasks.length, 0)
  assert.equal(snapshot.budget.tokensObserved, 0)
  const diagnostics = diagnose(snapshot, events)
  const auth = diagnostics.find((d) => d.kind === "auth_failure")!
  assert.ok(auth, "auth diagnosis is present")
  assert.equal(auth.severity, "high")
  assert.deepEqual(auth.memberIDs.sort(), ["A", "B", "C"])
  assert.equal(auth.evidenceSeqs.length, 3)
  assert.equal(auth.structured, true)
  assert.ok(auth.recovery)
  assert.match(auth.detail, /服务端状态仍为「运行中」/)
  const overview = buildOverview(snapshot, events)
  assert.equal(overview.status, "running")
  assert.equal(overview.statusLabel, "运行中", "diagnosis never rewrites the real status")
  assert.equal(overview.diagnostics.some((d) => d.kind === "auth_failure"), true)
  assert.equal(overview.attention[0].id, "diagnostic:auth")

  // Unstructured failures (no reliable error type) must not produce an auth diagnosis.
  const unstructured = events.map((event) =>
    event.type === "usage.sample_failed" ? { ...event, data: { error: "request failed" } } : event,
  )
  assert.equal(diagnose(snapshot, unstructured).some((d) => d.kind === "auth_failure"), false)
  assert.equal(diagnose(snapshot, unstructured).some((d) => d.kind === "usage_sampling"), true)
  // Only two 401s are not enough for the all-member diagnosis.
  const twoFailures = events.filter((event) => event.seq <= 4)
  assert.equal(diagnose(snapshot, twoFailures).some((d) => d.kind === "auth_failure"), false)
  // Once progress exists (tasks or usage), 401s are a sampling issue, not the all-member diagnosis.
  const progressed = normalizeSnapshot({ ...snapshot, budget: { ...snapshot.budget, tokensObserved: 500 } })
  assert.equal(diagnose(progressed, events).some((d) => d.kind === "auth_failure"), false)
})

test("terminal notice dedupe: key is team+terminal status, never a message id; history keeps all three delivery events", () => {
  const snapshot = fixtureSnapshot("duplicate-terminal")
  const events = fixtureEvents("duplicate-terminal")
  assert.equal(events.filter((event) => event.type === "team.result_delivered").length, 3)
  const result = buildResultView(snapshot, events)
  assert.equal(result.teamExecution.delivery.historyCount, 3, "history keeps the repeated deliveries for diagnosis")
  assert.equal(result.teamExecution.terminalKey, "team_demo_duplicate:terminal:completed")

  const tracker = new TerminalNoticeTracker()
  const first = tracker.observe(snapshot)
  assert.ok(first)
  assert.equal(first!.key, "team_demo_duplicate:terminal:completed")
  assert.equal(tracker.observe(snapshot), null, "same snapshot again: no second popup")
  tracker.dismiss(first!.key)
  assert.equal(tracker.observe(snapshot), null, "closing the notice does not re-arm it")
  // Reconnect: a fresh tracker restored from persisted keys stays quiet.
  const restored = new TerminalNoticeTracker(tracker.keys())
  assert.equal(restored.observe(snapshot), null)
  // A different team (or a different terminal status) is a new transition.
  const otherTeam = normalizeSnapshot({ ...snapshot, teamID: "team_demo_other" })
  assert.equal(restored.observe(otherTeam)!.key, "team_demo_other:terminal:completed")
  assert.equal(tracker.observe(normalizeSnapshot({ ...snapshot, status: "cancelled", reward: 0 }))!.key, "team_demo_duplicate:terminal:cancelled")
  // Non-terminal states never produce a terminal notice.
  assert.equal(new TerminalNoticeTracker().observe(fixtureSnapshot("normal")), null)
})

test("event sync: snapshot 40 + 40,42,41,42 yields 41 and 42 once; gaps and unknown events request one refresh; reconnect re-bases", () => {
  const snapshot = fixtureSnapshot("out-of-order")
  assert.equal(snapshot.eventSeq, 40)
  const stream = (getFixture("out-of-order")!.stream ?? []) as PanelEvent[]
  const sync = EventStreamSync.fromSnapshot(snapshot)
  const results = stream.map((event) => sync.receive(event))
  assert.deepEqual(sync.applied.map((event) => event.seq), [41, 42])
  assert.equal(sync.duplicates, 2, "seq 40 (<= snapshot) and the second 42 are duplicates")
  assert.equal(sync.outOfOrder, 1, "42 arrived before 41")
  assert.equal(sync.needsRefresh, false, "the gap filled, so no snapshot refresh is needed")
  assert.equal(results[0].duplicate, true)
  assert.equal(results[1].outOfOrder, true)
  assert.deepEqual(results[2].accepted.map((event) => event.seq), [41, 42])
  assert.equal(results[3].duplicate, true)

  // mergeEvents convenience returns the same deduped ordered list.
  const merged = mergeEvents(snapshot, stream)
  assert.deepEqual(merged.events.map((event) => event.seq), [41, 42])
  assert.equal(merged.duplicates, 2)
  assert.equal(merged.missing.length, 0)

  // Persistent gap: 42 without 41 → buffered, needsRefresh, missing [41], refresh requested once.
  const gap = EventStreamSync.fromSnapshot(snapshot)
  const first = gap.receive(stream[1])
  assert.equal(first.needsRefresh, true)
  assert.deepEqual(gap.applied, [])
  assert.deepEqual(gap.missingSeqs(), [41])
  assert.equal(gap.requestRefresh(), true)
  assert.equal(gap.requestRefresh(), false, "a persistent gap refreshes the snapshot only once")
  // The snapshot catches up to 42: buffered 42 is dropped (<= base), no duplicate is applied.
  const refreshed = normalizeSnapshot({ ...snapshot, eventSeq: 42, tasks: snapshot.tasks })
  gap.applySnapshot(refreshed)
  assert.equal(gap.needsRefresh, false)
  assert.equal(gap.baseSeq, 42)
  assert.equal(gap.lastSeq, 42)
  assert.deepEqual(gap.applied, [])

  // Unknown event type: kept in the timeline but triggers a single snapshot refresh.
  const unknownSync = EventStreamSync.fromSnapshot(snapshot)
  const unknown = unknownSync.receive({ teamID: snapshot.teamID, seq: 41, at: 1, type: "future.event_type", data: {} })
  assert.equal(unknown.needsRefresh, true)
  assert.equal(unknownSync.applied.length, 1)
  assert.equal(unknownSync.requestRefresh(), true)
  unknownSync.receive({ teamID: snapshot.teamID, seq: 42, at: 2, type: "task.created", data: {} })
  unknownSync.applySnapshot(normalizeSnapshot({ ...snapshot, eventSeq: 42 }))
  assert.equal(unknownSync.needsRefresh, false)

  // Events for another team are ignored completely.
  const otherTeamEvent = { teamID: "team_other", seq: 41, at: 1, type: "task.created" }
  const ignored = EventStreamSync.fromSnapshot(snapshot).receive(otherTeamEvent)
  assert.deepEqual(ignored.accepted, [])
  assert.equal(ignored.duplicate, false)

  // dedupeEvents helper: filters <= snapshotSeq, sorts, reports missing sequences.
  const deduped = dedupeEvents(snapshot.teamID, 40, [stream[0], stream[1], stream[2], stream[3], { teamID: snapshot.teamID, seq: 45, at: 1, type: "task.created" }])
  assert.deepEqual(deduped.events.map((event) => event.seq), [41, 42, 45])
  assert.equal(deduped.duplicates, 2)
  assert.deepEqual(deduped.missing, [43, 44])
})

test("reconnect: stale indicator, snapshot re-base keeps buffered newer events, and old team events never leak into the new team", () => {
  const snapshot = fixtureSnapshot("out-of-order")
  const sync = EventStreamSync.fromSnapshot(snapshot)
  sync.receive({ teamID: snapshot.teamID, seq: 41, at: 1, type: "task.created", data: {} })
  sync.markStale(true)
  assert.equal(sync.stale, true, "disconnected: UI shows data may be stale")
  // While disconnected, event 43 arrives before 42: buffered, gap flagged.
  const buffered = sync.receive({ teamID: snapshot.teamID, seq: 43, at: 2, type: "task.created", data: {} })
  assert.equal(buffered.outOfOrder, true)
  assert.equal(buffered.needsRefresh, true)
  // Reconnect: fresh snapshot at seq 42, then buffered 43 drains exactly once.
  const fresh = normalizeSnapshot({ ...snapshot, eventSeq: 42 })
  const drained = sync.applySnapshot(fresh)
  assert.deepEqual(drained.map((event) => event.seq), [43])
  assert.deepEqual(sync.applied.map((event) => event.seq), [41, 43])
  assert.equal(sync.lastSeq, 43)
  sync.markStale(false)
  assert.equal(sync.stale, false)
  // Replaying 41/42/43 after reconnect is ignored (<= lastSeq).
  assert.equal(sync.receive({ teamID: snapshot.teamID, seq: 43, at: 2, type: "task.created" }).duplicate, true)
  assert.equal(sync.receive({ teamID: snapshot.teamID, seq: 41, at: 1, type: "task.created" }).duplicate, true)

  // Switching team: a new sync is created; the old sync ignores the new team's events and vice versa.
  const otherSnapshot = fixtureSnapshot("normal")
  const otherSync = EventStreamSync.fromSnapshot(otherSnapshot)
  assert.equal(sync.receive({ teamID: otherSnapshot.teamID, seq: 1, at: 1, type: "team.created" }).accepted.length, 0)
  assert.equal(otherSync.receive({ teamID: snapshot.teamID, seq: 44, at: 1, type: "task.created" }).accepted.length, 0)
  sync.reset(otherSnapshot.teamID)
  assert.equal(sync.applied.length, 0)
  assert.equal(sync.lastSeq, 0)
})

test("cross-session isolation: scope and snapshot are per session; empty list differs from forbidden; stale responses are dropped", async () => {
  const source = createFixtureDataSource(PANEL_FIXTURES)
  // Manager sees only its own teams, never the foreign team owned by another manager session.
  source.setSession("ses_demo_manager")
  const managerScope = await source.scope()
  assert.equal(managerScope.status, "ok")
  if (managerScope.status !== "ok") return
  const managerTeams = managerScope.data.teams.map((team) => team.teamID)
  assert.equal(managerTeams.includes("team_demo_foreign"), false, "another session's team is invisible")
  assert.equal(managerTeams.includes("team_demo_private"), false, "a team the session is not part of is invisible")
  assert.ok(managerTeams.includes("team_demo_normal"))
  const normal = managerScope.data.teams.find((team) => team.teamID === "team_demo_normal")!
  assert.equal(normal.role, "manager")
  assert.equal(normal.counts.tasks.total, 5)
  assert.equal(normal.counts.online, 3)

  // The other manager sees only its own foreign team.
  source.setSession("ses_demo_other_manager")
  const otherScope = await source.scope()
  assert.equal(otherScope.status, "ok")
  if (otherScope.status === "ok") assert.deepEqual(otherScope.data.teams.map((team) => team.teamID), ["team_demo_foreign"])

  // Outsider: scope is an empty list (not an error); direct snapshot/events are forbidden.
  source.setSession("ses_demo_outsider")
  const outsiderScope = await source.scope()
  assert.equal(outsiderScope.status, "ok")
  if (outsiderScope.status === "ok") assert.deepEqual(outsiderScope.data.teams, [])
  const forbidden = await source.snapshot("team_demo_private")
  assert.equal(forbidden.status, "forbidden")
  if (forbidden.status === "forbidden") assert.equal(forbidden.code, "panel_forbidden")
  assert.equal((await source.events("team_demo_private", 0)).status, "forbidden")
  // A session that belongs to no team cannot read the normal team either.
  assert.equal((await source.snapshot("team_demo_normal")).status, "forbidden")

  // Member viewer: role is member and the unread count is computed for that member.
  const memberSource = createFixtureDataSource([
    { ...getFixture("freetier")!, viewerSessionID: "ses_demo_free_a", viewerMemberID: "A", allowedSessions: ["ses_demo_free_a"] },
  ])
  memberSource.setSession("ses_demo_free_a")
  const memberScope = await memberSource.scope()
  assert.equal(memberScope.status, "ok")
  if (memberScope.status === "ok") {
    assert.equal(memberScope.data.teams[0].role, "member")
    assert.equal(memberScope.data.teams[0].memberID, "A")
    assert.equal(memberScope.data.teams[0].counts.unread, 0)
  }

  // Stale response: a slow snapshot for session A resolves after switching to B → dropped.
  const slow = createFixtureDataSource(PANEL_FIXTURES)
  slow.setSession("ses_demo_manager")
  slow.setLatency(25)
  const pending = slow.snapshot("team_demo_normal")
  slow.setSession("ses_demo_other_manager")
  const stale = await pending
  assert.equal(stale.status, "stale")
  // A response from the old session must not be cached under the new session's key.
  assert.equal(slow.cache.keys().some((key) => key.includes("ses_demo_manager")), false)
  slow.setLatency(0)
  const fresh = await slow.snapshot("team_demo_foreign")
  assert.equal(fresh.status, "ok")

  // Transport failure is an error state, distinct from forbidden and from an empty list.
  const flaky = createFixtureDataSource(PANEL_FIXTURES)
  flaky.setSession("ses_demo_manager")
  flaky.failNextCalls(1)
  const failed = await flaky.scope()
  assert.equal(failed.status, "error")
})

test("RPC transport: accepts host { output } envelope and surfaces HTTP failures clearly", async () => {
  const handler = { ok: true, sessionID: "ses_a", teams: [] }
  assert.deepEqual(decodeRpcResponse({ ok: true, status: 200, text: "", json: { output: handler } }), handler)
  assert.deepEqual(decodeRpcResponse({ ok: true, status: 200, text: "", json: handler }), handler)
  assert.deepEqual(
    decodeRpcResponse({ ok: true, status: 200, text: "", json: { output: { ok: false, error: { code: "panel_forbidden", message: "no" } } } }),
    { ok: false, error: { code: "panel_forbidden", message: "no" } },
  )
  assert.deepEqual(decodeRpcResponse({ ok: false, status: 404, text: "Not Found", json: { output: null } }), {
    ok: false,
    error: { code: "rpc_http_404", message: "HTTP 404：Not Found" },
  })
  assert.deepEqual(decodeRpcResponse({ ok: true, status: 200, text: "html", json: undefined }), {
    ok: false,
    error: { code: "rpc_bad_response", message: "RPC 返回了无法识别的响应：html" },
  })

  const wrapped = createRpcDataSource(async () =>
    decodeRpcResponse({ ok: true, status: 200, text: "", json: { output: { ok: true, sessionID: "ses_a", teams: [] } } }),
  )
  wrapped.setSession("ses_a")
  const scope = await wrapped.scope()
  assert.equal(scope.status, "ok")
  if (scope.status === "ok") assert.equal(scope.data.sessionID, "ses_a")

  const denied = createRpcDataSource(async () =>
    decodeRpcResponse({
      ok: true,
      status: 200,
      text: "",
      json: { output: { ok: false, error: { code: "panel_forbidden", message: "not allowed" } } },
    }),
  )
  denied.setSession("ses_denied")
  assert.equal((await denied.scope()).status, "forbidden")

  const down = createRpcDataSource(async () =>
    decodeRpcResponse({ ok: false, status: 503, text: "service unavailable", json: undefined }),
  )
  down.setSession("ses_a")
  const failed = await down.scope()
  assert.equal(failed.status, "error")
  if (failed.status === "error") assert.match(failed.message, /HTTP 503.*service unavailable/)
})

test("RPC data source: structured errors map to forbidden/error, cache keys isolate server/workspace/session/team, stale guard works", async () => {
  const calls: Array<{ method: string; input: any }> = []
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const transport = async (method: string, input: any): Promise<unknown> => {
    calls.push({ method, input })
    if (method === "panelScope") {
      if (input.sessionID === "ses_empty") return { ok: true, sessionID: input.sessionID, teams: [] }
      if (input.sessionID === "ses_denied") return { ok: false, error: { code: "panel_forbidden", message: "not allowed" } }
      if (input.sessionID === "ses_boom") throw new Error("transport down")
      return { ok: true, sessionID: input.sessionID, teams: [{ teamID: "team_x", role: "manager" }] }
    }
    if (method === "panelSnapshot") {
      if (input.sessionID === "ses_denied") return { ok: false, error: { code: "panel_forbidden", message: "not allowed" } }
      if (input.sessionID === "ses_slow") {
        await gate
      }
      return {
        ok: true,
        sessionID: input.sessionID,
        teamID: input.teamID,
        serverTime: 1000,
        eventSeq: 7,
        snapshot: {
          teamID: input.teamID,
          status: "running",
          goal: { objective: "rpc team", acceptance: ["a"], constraints: [] },
          members: [],
          tasks: [],
          budget: { tokenBudget: 100, tokensObserved: 10, messagesSpent: 0, maxMessages: 5 },
          eventSeq: 7,
          createdAt: 1,
          updatedAt: 2,
        },
      }
    }
    return {
      ok: true,
      teamID: input.teamID,
      eventSeq: 10,
      events: [
        { teamID: input.teamID, seq: 10, at: 5, type: "task.created", data: {} },
        { teamID: "team_other", seq: 9, at: 4, type: "task.created" },
        { teamID: input.teamID, seq: 8, at: 3 },
        null,
        { teamID: input.teamID, seq: 6, at: 1, type: "task.created", data: {} },
        { teamID: input.teamID, seq: 7, at: 2, type: "task.created", data: {} },
      ],
      truncated: false,
    }
  }
  const source = createRpcDataSource(transport, { server: "srv1", workspace: "ws1" })
  source.setSession("ses_a")
  const scope = await source.scope()
  assert.equal(scope.status, "ok")
  assert.equal(calls[0].method, "panelScope")
  assert.deepEqual(calls[0].input, { sessionID: "ses_a" })

  // Empty list is ok; forbidden is its own status; transport failure is error.
  source.setSession("ses_empty")
  const emptyScope = await source.scope()
  assert.equal(emptyScope.status, "ok")
  if (emptyScope.status === "ok") assert.deepEqual(emptyScope.data.teams, [])
  source.setSession("ses_denied")
  assert.equal((await source.scope()).status, "forbidden")
  assert.equal((await source.snapshot("team_x")).status, "forbidden")
  source.setSession("ses_boom")
  const boom = await source.scope()
  assert.equal(boom.status, "error")
  assert.match(boom.status === "error" ? boom.message : "", /transport down/)

  // Snapshot normalises old/partial payloads and caches per server+workspace+session+team.
  source.setSession("ses_a")
  const snap = await source.snapshot("team_x")
  assert.equal(snap.status, "ok")
  if (snap.status === "ok") {
    assert.equal(snap.data.snapshot.teamID, "team_x")
    assert.deepEqual(snap.data.snapshot.tasks, [])
    assert.deepEqual(snap.data.snapshot.fileLocks, [])
    assert.equal(snap.data.snapshot.overlaps.length, 0)
  }
  const keyA = ScopedCache.key({ server: "srv1", workspace: "ws1", sessionID: "ses_a", teamID: "team_x" })
  assert.ok(source.cache.get(keyA), "snapshot cached under its scoped key")
  source.setSession("ses_b")
  const keyB = ScopedCache.key({ server: "srv1", workspace: "ws1", sessionID: "ses_b", teamID: "team_x" })
  assert.equal(source.cache.get(keyB), undefined, "another session cannot read session A's cache entry")
  assert.notEqual(keyA, keyB)
  assert.notEqual(keyA, ScopedCache.key({ server: "srv2", workspace: "ws1", sessionID: "ses_a", teamID: "team_x" }))
  assert.notEqual(keyA, ScopedCache.key({ server: "srv1", workspace: "ws2", sessionID: "ses_a", teamID: "team_x" }))
  assert.notEqual(keyA, ScopedCache.key({ server: "srv1", workspace: "ws1", sessionID: "ses_a", teamID: "team_y" }))
  source.cache.clearScope("srv1|ws1|ses_a|")
  assert.equal(source.cache.get(keyA), undefined)

  // Discard malformed, cross-team and already seen events, then sort by sequence.
  source.setSession("ses_a")
  const events = await source.events("team_x", 6)
  assert.equal(events.status, "ok")
  if (events.status === "ok") {
    assert.deepEqual(events.data.events.map((event) => event.seq), [7, 10])
    assert.equal(events.data.truncated, false)
  }

  // Stale response after a session switch.
  source.setSession("ses_slow")
  const slowCall = source.snapshot("team_x")
  source.setSession("ses_a")
  release?.()
  const stale = await slowCall
  assert.equal(stale.status, "stale")
  // Invalidate also makes an in-flight response stale.
  source.setSession("ses_slow2")
  const slowCall2 = source.snapshot("team_x")
  source.invalidate()
  release?.()
  assert.equal((await slowCall2).status, "stale")
})

test("tasks view: blocked hints are additional to the four statuses; offline owner stays claimed; missing evidence is labelled", () => {
  const normal = buildTasks(fixtureSnapshot("normal"))
  assert.deepEqual(normal.counts, { total: 5, open: 1, claimed: 2, done: 1, verified: 1, submitted: 2, cancelled: 0, merged: 0, revoked: 0 })
  assert.deepEqual(normal.columns.map((column) => [column.status, column.tasks.length]), [["open", 1], ["claimed", 2], ["done", 1], ["verified", 1]])
  assert.deepEqual(normal.closed, [], "normal fixture has no cancelled tasks")
  const t3 = normal.columns[0].tasks[0]
  assert.equal(t3.id, "t3")
  assert.deepEqual(t3.depsPending, ["t1", "t2"])
  assert.equal(t3.blocked, true)
  assert.ok(t3.hints.some((hint) => hint.includes("依赖未满足")))
  assert.equal(t3.status, "open", "a blocked task keeps its real status")
  const t4 = normal.columns[2].tasks[0]
  assert.equal(t4.evidenceMissing.summary, false)
  assert.equal(t4.evidenceMissing.evidence, false)
  assert.deepEqual(normal.edges.map((edge) => [edge.from, edge.to, edge.pending]), [["t0", "t1", false], ["t0", "t2", false], ["t1", "t3", true], ["t2", "t3", true], ["t1", "t4", true]])
  assert.equal(normal.locks.length, 2)
  assert.equal(normal.locks[0].ownerName, "Agent A")

  // Offline owner: status stays "claimed" (no invented status), hint says owner offline.
  const freetier = buildTasks(fixtureSnapshot("freetier"))
  const t1 = freetier.columns[1].tasks.find((task) => task.id === "t1")!
  assert.equal(t1.status, "claimed")
  assert.equal(t1.ownerOffline, true)
  assert.ok(t1.hints.includes("负责人离线"))
  assert.deepEqual(t1.overlapWith, ["t5"])
  assert.equal(t1.locks.length, 1, "lock path stays attached to its task")

  // Missing evidence on a done / verified task is labelled rather than hidden.
  const snapshot = normalizeSnapshot({
    ...fixtureSnapshot("normal"),
    tasks: [
      { id: "t1", title: "done without evidence", status: "done", owner: "A", createdBy: "A", deps: [] },
      { id: "t2", title: "verified without verifier", status: "verified", owner: "A", createdBy: "A", deps: [], evidence: "x" },
    ],
  })
  const view = buildTasks(snapshot)
  const done = view.columns[2].tasks[0]
  assert.equal(done.evidenceMissing.summary, true)
  assert.equal(done.evidenceMissing.evidence, true)
  assert.ok(done.hints.includes("完成证据缺失"))
  const verified = view.columns[3].tasks[0]
  assert.equal(verified.evidenceMissing.verification, true)
  assert.ok(verified.hints.includes("验证证据缺失"))
})

test("activity: message delivery states (failed / partial / delivered) and read receipts are distinct; filters restore the full list", () => {
  const snapshot = fixtureSnapshot("normal")
  const events = fixtureEvents("normal")
  const activity = buildActivity(snapshot, events)
  assert.deepEqual(activity.items.map((item) => item.seq), [...activity.items.map((item) => item.seq)].sort((a, b) => a - b))
  assert.equal(activity.hiddenUsageSamples, 2)
  const m1 = activity.items.find((item) => item.messageID === "m1" && item.type === "message")!
  assert.equal(m1.message!.delivery.status, "delivered")
  assert.match(m1.message!.delivery.label, /已送达 2\/2/)
  assert.deepEqual(m1.message!.read.readBy, ["B"])
  assert.match(m1.message!.read.label, /已读回执：B/)
  const m2 = activity.items.find((item) => item.messageID === "m2" && item.type === "message")!
  assert.equal(m2.message!.delivery.status, "delivered")
  assert.equal(m2.message!.read.label, "未收到已读回执")

  // Failed delivery event turns the message status into 发送失败.
  const failedEvents: PanelEvent[] = [
    ...events,
    { teamID: snapshot.teamID, seq: 100, at: 1, type: "message.delivery_failed", memberID: "B", messageID: "m1", data: { error: "simulated" } },
    { teamID: snapshot.teamID, seq: 101, at: 2, type: "message.delivery_failed", memberID: "C", messageID: "m1", data: { error: "simulated" } },
  ]
  const failedActivity = buildActivity(snapshot, failedEvents)
  const failedM1 = failedActivity.items.find((item) => item.messageID === "m1" && item.type === "message")!
  assert.equal(failedM1.message!.delivery.status, "failed")
  assert.match(failedM1.message!.delivery.label, /发送失败/)

  // Partial delivery comes from the snapshot's per-recipient deliveries.
  const partialSnapshot = normalizeSnapshot({
    ...snapshot,
    recentMessages: snapshot.recentMessages.map((message) =>
      message.id === "m1" ? { ...message, deliveries: [{ memberID: "B", ok: true }, { memberID: "C", ok: false, error: "boom" }] } : message,
    ),
  })
  const partial = buildActivity(partialSnapshot, events).items.find((item) => item.messageID === "m1" && item.type === "message")!
  assert.equal(partial.message!.delivery.status, "partial")
  assert.deepEqual(partial.message!.delivery.failed, ["C"])
  assert.match(partial.message!.delivery.label, /部分送达 1\/2/)

  // Filters: by member, by kind, by task; removing the filter restores every item.
  const allCount = activity.items.length
  const byMember = buildActivity(snapshot, events, { memberID: "A" })
  assert.ok(byMember.items.length > 0)
  assert.equal(byMember.items.every((item) => item.memberID === "A"), true)
  const byKind = buildActivity(snapshot, events, { kind: "lock" })
  assert.deepEqual(byKind.items.map((item) => item.type), ["file.locked", "file.locked"])
  const byTask = buildActivity(snapshot, events, { taskID: "t1" })
  assert.equal(byTask.items.every((item) => item.taskID === "t1"), true)
  assert.equal(buildActivity(snapshot, events, {}).items.length, allCount)

  // Duplicate events in the input are shown once.
  const duplicated = buildActivity(snapshot, [...events, events[0], events[0]])
  assert.equal(duplicated.items.length, allCount)
  // Usage samples hidden count on the long fixture.
  const longSnapshot = fixtureSnapshot("long-list")
  const longEvents = fixtureEvents("long-list")
  assert.ok(longEvents.length >= 1000)
  const longActivity = buildActivity(longSnapshot, longEvents)
  assert.equal(longActivity.hiddenUsageSamples, 1000)
  assert.equal(longActivity.allCount, longEvents.length - 1, "one redundant busy event is grouped")
  assert.equal(buildActivity(longSnapshot, longEvents, { showUsageSamples: true }).items.length, longActivity.allCount)
  assert.equal(buildActivity(longSnapshot, longEvents, { kind: "usage" }).items.length, 0)
  assert.equal(buildActivity(longSnapshot, longEvents, { kind: "usage", showUsageSamples: true }).items.length, 1000)
})

test("activity: reconcile a truncated, out-of-order history without inferring reads or exposing private placeholders", () => {
  const base = fixtureSnapshot("normal")
  const recentMessages = Array.from({ length: 53 }, (_, i) => ({
    ...base.recentMessages[0], id: `m${i + 1}`, text: `(记录) 原文 ${i + 1}`, seq: i + 1, readBy: [],
  }))
  const snapshot = { ...base, recentMessages }
  const receipt = { teamID: snapshot.teamID, at: 10, memberID: "C", type: "message.observed", messageID: "m1" }
  const events = [
    { ...receipt, seq: 55 }, { ...receipt, seq: 51, type: "message.read", memberID: "B" },
    { ...receipt, seq: 53, messageID: "archived" }, { ...receipt, seq: 52, messageID: "archived" },
    { ...receipt, seq: 54, type: "message.private", messageID: "hidden" },
    { ...receipt, seq: 56, type: "message.read", teamID: "different" },
  ]
  const activity = buildActivity(snapshot, events, { kind: "message", memberID: "C" })
  assert.equal(activity.items.length, 53)
  assert.equal(activity.missingMessages, 1)
  const first = activity.items[0]
  assert.match(activityPlainText(first, snapshot), /\(记录\) 原文 1$/)
  assert.deepEqual(first.message!.read.readBy, ["B"])
  assert.match(first.message!.recipients[1].label, /未确认阅读/)
  const withSend = buildActivity(snapshot, [...events, { ...receipt, seq: 10, type: "message", memberID: "A" }])
  assert.equal(withSend.items.filter((item) => item.key === first.key).length, 1)
})

test("activity: recipient lists and read receipts never substitute for delivery evidence", () => {
  const snapshot = fixtureSnapshot("normal")
  const message = snapshot.recentMessages.find((m) => m.id === "m1")!
  const events = fixtureEvents("normal")
  const info = (recentMessages: typeof snapshot.recentMessages, extra: PanelEvent[] = []) =>
    buildActivity({ ...snapshot, recentMessages }, [...events, ...extra]).items
      .find((item) => item.type === "message" && item.messageID === message.id)!.message!
  for (const messages of [[], [{ ...message, deliveries: undefined }], [{ ...message, deliveries: [] }]]) {
    const result = info(messages)
    assert.equal(result.delivery.status, "unknown")
    assert.deepEqual(result.recipients.map((r) => r.delivery), ["unknown", "unknown"])
  }
  const partial = info([{ ...message, deliveries: [{ memberID: "B", ok: true }, { memberID: "B", ok: true }] }])
  assert.equal(partial.delivery.status, "partial")
  assert.match(partial.delivery.label, /部分送达 1\/2.*未知/)
  assert.deepEqual(partial.recipients.map((r) => r.delivery), ["ok", "unknown"])
  const failed = info([], [{ teamID: snapshot.teamID, seq: 100, at: 1, type: "message.delivery_failed", memberID: "B", messageID: "m1" }])
  assert.equal(failed.delivery.status, "failed")
  assert.deepEqual(failed.recipients.map((r) => r.delivery), ["failed", "unknown"])
})

test("activity: only exact task refs link messages, including events outside the recent snapshot", () => {
  const snapshot = fixtureSnapshot("normal")
  const handoff = fixtureEvents("normal").find((event) => event.seq === 19)!
  const archived: PanelEvent = {
    ...handoff, seq: 100, messageID: "archived",
    data: { refs: ["t1", "t2", "t1", "src/t3", "t30", "T3", " t3 ", "t999"] },
  }
  const direct = { ...archived, seq: 101, messageID: "direct", taskID: "t1", data: { refs: ["t2"] } }
  const events = [handoff, archived, direct]
  const original = structuredClone(events)
  const byTask = (taskID: string) => buildActivity(snapshot, events, { kind: "message", taskID }).items.map((item) => item.seq)
  assert.deepEqual(byTask("t4"), [19])
  assert.deepEqual(byTask("t3"), [], "body text, paths and partial matches are not task refs")
  assert.deepEqual(byTask("t1"), [100, 101])
  assert.deepEqual(byTask("t2"), [100, 101])
  assert.deepEqual(byTask("t999"), [], "unknown task refs stay plain text")
  assert.deepEqual(events, original)
})

test("long list and legacy state: 100 tasks / 1,000+ events render; missing reads/manager/fileLocks/usage normalise safely", () => {
  const longSnapshot = fixtureSnapshot("long-list")
  const longEvents = fixtureEvents("long-list")
  assert.equal(longSnapshot.tasks.length, 100)
  assert.ok(longSnapshot.tasks[0].title.length > 80, "long Chinese title is preserved intact")
  assert.ok(longSnapshot.tasks[49].title.includes("panel-view-model-renderer.tsx"))
  const view = buildPanelView(longSnapshot, longEvents)
  assert.equal(view.tasks.counts.total, 100)
  assert.equal(view.tasks.counts.verified, 20)
  assert.equal(view.tasks.counts.done, 15)
  assert.equal(view.tasks.counts.claimed, 35)
  assert.equal(view.tasks.counts.open, 30)
  assert.equal(view.activity.items.length, longEvents.length - 1000 - 1)
  assert.ok(view.overview.attention.length <= 3)
  assert.equal(view.result.teamExecution.delivery.state, "pending")
  // Filtering by a task and clearing it restores the full list.
  const filtered = buildActivity(longSnapshot, longEvents, { taskID: "t50" })
  assert.ok(filtered.items.length > 0)
  assert.equal(buildActivity(longSnapshot, longEvents, {}).items.length, view.activity.items.length)

  const legacyFixture = getFixture("legacy-minimal")!
  const legacy = normalizeSnapshot(legacyFixture.snapshot, legacyFixture.teamID)
  assert.deepEqual(legacy.fileLocks, [])
  assert.deepEqual(legacy.overlaps, [])
  assert.deepEqual(legacy.recentMessages, [])
  assert.deepEqual(legacy.independentAcceptance, [])
  assert.equal(legacy.manager, undefined)
  assert.equal(legacy.budget.usage, undefined)
  assert.equal(legacy.members[0].usage, undefined)
  const legacyView = buildPanelView(legacy, (legacyFixture.events ?? []).map(normalizeEvent).filter((e): e is PanelEvent => e !== null))
  assert.equal(legacyView.overview.objective.length > 0, true)
  assert.equal(legacyView.tasks.counts.claimed, 1)
  assert.equal(legacyView.result.teamExecution.delivery.state, "not_applicable")
  assert.match(legacyView.result.teamExecution.delivery.label, /无管理器会话/)
  assert.equal(legacyView.overview.budget.breakdown.hasDetail, false)
  assert.equal(legacyView.overview.budget.breakdown.note, "暂无拆分")
  assert.equal(legacyView.result.deliverables.status, "none")
  assert.ok(legacyView.overview.attention.some((item) => item.id === "manager:absent"))
  assert.equal(legacyView.result.summaryText.includes("无管理器会话"), true)
  // Normalising garbage never throws.
  const junk = normalizeSnapshot({ members: "nope", tasks: [null, 1, { id: 5 }], budget: null, goal: 7 }, "team_fallback")
  assert.equal(junk.teamID, "team_fallback")
  assert.equal(junk.members.length, 0)
  assert.equal(junk.tasks.length, 1)
  assert.equal(junk.budget.tokenBudget, 0)
  assert.equal(normalizeEvent({ seq: "x" }), null)
})

test("copy summary is redacted and never contains credential-shaped strings; fixtures contain no real secrets", () => {
  assert.equal(redactSummary("key sk-abcdef1234567890 and Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature"), "key [已脱敏] and Bearer [已脱敏]")
  assert.equal(redactSummary("api_key=supersecret token: abc123"), "api_key=[已脱敏] token=[已脱敏]")
  assert.match(redactSummary("Authorization: Bearer abcdefghijklmnop"), /\[已脱敏\]/)
  const summary = buildCopySummary(fixtureSnapshot("freetier"), buildResultView(fixtureSnapshot("freetier"), fixtureEvents("freetier")))
  assert.match(summary, /Harmes 团队摘要 · team_demo_freetier/)
  assert.match(summary, /团队执行：预算耗尽/)
  assert.match(summary, /独立交付验收：尚无独立验收记录/)
  assert.match(summary, /用量拆分：总处理 200,308 · 生成 3,821（输出 2,312 · 推理 1,509）· 缓存读取 160,256（80%）/)
  assert.match(summary, /结果投递：结果已送达管理器会话/)
  assert.equal(/sk-[A-Za-z0-9]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}/.test(summary), false)
  // Fixtures are sanitised: no credential-shaped content anywhere.
  const allFixtures = JSON.stringify(PANEL_FIXTURES)
  assert.equal(/sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\./.test(allFixtures), false)
  assert.equal(allFixtures.includes("ses_demo_"), true)
})

test("overview attention: at most three items, sorted by severity, with advisory overlap wording", () => {
  const freetier = buildOverview(fixtureSnapshot("freetier"), fixtureEvents("freetier"))
  assert.equal(freetier.attention.length, 3)
  const ranks: Record<string, number> = { high: 0, medium: 1, low: 2, info: 3 }
  for (let i = 1; i < freetier.attention.length; i++) {
    assert.ok(ranks[freetier.attention[i - 1].severity] <= ranks[freetier.attention[i].severity])
  }
  assert.equal(freetier.attention[0].id, "budget:exhausted")
  // Terminal teams do not report "member offline" as an active problem; unfinished tasks and missing acceptance do.
  assert.equal(freetier.attention.some((item) => item.id === "members:offline"), false)
  assert.equal(freetier.attention.some((item) => item.id === "tasks:unfinished"), true)
  assert.equal(freetier.attention.some((item) => item.id === "acceptance:missing"), true)

  const normal = buildOverview(fixtureSnapshot("normal"), fixtureEvents("normal"))
  assert.equal(normal.attention.length <= 3, true)
  assert.equal(normal.attention.some((item) => item.id === "overlap:active"), false)

  // Active overlap is an advisory reminder, never an automatic cancel/merge/reassign.
  const withOverlap = normalizeSnapshot({
    ...fixtureSnapshot("normal"),
    overlaps: [{ a: "t1", b: "t2", score: 0.8, reasons: ["shared keywords: parser"], titles: { a: "x", b: "y" }, owners: { a: "A", b: "B" }, statuses: { a: "claimed", b: "claimed" } }],
  })
  const overview = buildOverview(withOverlap, [])
  const overlap = overview.attention.find((item) => item.id === "overlap:active")!
  assert.equal(overlap.severity, "medium")
  assert.match(overlap.detail, /不会自动取消、合并或重分配/)
  assert.equal(withOverlap.tasks.find((task) => task.id === "t1")!.status, "claimed")
  assert.equal(withOverlap.tasks.find((task) => task.id === "t2")!.status, "claimed")
})

test("member usage breakdown and share are exposed for the overview drawer", () => {
  const members = buildMembers(fixtureSnapshot("freetier"))
  const a = members.find((member) => member.id === "A")!
  assert.equal(a.tokensObserved, 62_593)
  assert.equal(a.breakdown!.cacheRead, 50_000)
  assert.ok(Math.abs(a.usageShare! - 62_593 / 200_308) < 1e-9)
  assert.equal(a.statusLabel, "离线")
  assert.equal(a.offline, true)
  assert.equal(a.currentTaskTitle!.includes("harmes-todo CLI"), true)
  assert.deepEqual(a.locks, ["harmes-todo"])
  const summary = summarizeSnapshot(fixtureSnapshot("freetier"), { role: "member", memberID: "B" })
  assert.equal(summary.counts.unread, 1)
  assert.equal(summary.role, "member")
  assert.equal(summary.budget.breakdown!.cacheRead, 160_256)
})

test("format helpers: thousands separators and percentage rounding", () => {
  assert.equal(formatInt(0), "0")
  assert.equal(formatInt(200_308), "200,308")
  assert.equal(formatInt(1_234_567), "1,234,567")
  assert.equal(formatPercent(0.8), "80%")
  assert.equal(formatPercent(200_308 / 200_000), "100.2%")
  assert.equal(formatPercent(0), "0%")
})

test("runtime panel RPC output feeds the same model as fixtures (fake host, no model called)", async () => {
  const host = new FakeOpenCode()
  await host.install()
  const manager = host.createUserSession({ agent: "build", model: { providerID: "demo", id: "demo-model" } })
  const created = await host.callTool("team_create", manager.id, {
    objective: "runtime panel integration",
    acceptance: ["panel shows real state"],
    tokenBudget: 50_000,
    maxMessages: 50,
  })
  const teamID = created.output.teamID
  const state = await host.callRpc("get", { teamID })
  const A = state.members[0].sessionID
  const B = state.members[1].sessionID
  await host.callTool("team_create_task", A, { title: "实现面板读取" })
  await host.callTool("team_claim", A, { task: "t1" })
  await host.callTool("team_lock_file", A, { path: "gui/model.ts", task: "t1", note: "view model" })
  await host.callTool("team_broadcast", A, { text: "面板读取已完成一半", performative: "broadcast" })
  host.requireSession(A).tokens = { input: 1000, output: 100, reasoning: 50, cache: { read: 4000, write: 0 } }

  const transport = async (method: string, input: unknown) => host.callRpc(method, input)
  const source = createRpcDataSource(transport, { server: "fake", workspace: "/tmp/demo" })
  source.setSession(manager.id)
  const scope = await source.scope()
  assert.equal(scope.status, "ok")
  if (scope.status !== "ok") return
  assert.deepEqual(scope.data.teams.map((team) => [team.teamID, team.role]), [[teamID, "manager"]])

  const loaded = await source.snapshot(teamID)
  assert.equal(loaded.status, "ok")
  if (loaded.status !== "ok") return
  const snapshot = loaded.data.snapshot
  assert.equal(snapshot.teamID, teamID)
  assert.equal(snapshot.members.length, 3)
  assert.equal(snapshot.tasks.length, 1)
  assert.equal(snapshot.fileLocks.length, 1)
  assert.equal(snapshot.overlaps.length, 0)
  assert.equal(snapshot.recentMessages[0].text, "面板读取已完成一半")
  assert.equal(snapshot.recentMessages[0].deliveries!.length, 2)
  assert.equal(snapshot.independentAcceptance.length, 0)

  const events = await source.events(teamID, 0)
  assert.equal(events.status, "ok")
  if (events.status !== "ok") return
  const view = buildPanelView(snapshot, events.data.events)
  assert.equal(view.overview.objective, "runtime panel integration")
  assert.equal(view.overview.statusLabel, "运行中")
  assert.equal(view.overview.tasks.claimed, 1)
  assert.equal(view.overview.members.find((m) => m.id === "A")!.currentTaskTitle, "实现面板读取")
  assert.deepEqual(view.tasks.locks.map((lock) => lock.path), ["gui/model.ts"])
  const messageItem = view.activity.items.find((item) => item.type === "message")!
  assert.equal(messageItem.message!.delivery.status, "delivered")
  assert.match(messageItem.message!.delivery.label, /已送达 2\/2/)
  assert.equal(messageItem.message!.read.label, "未收到已读回执")

  // The panel never sampled sessions by itself: usage only appears after a tool sync.
  assert.equal(snapshot.budget.tokensObserved, 0)
  await host.callTool("team_status", manager.id, { teamID })
  const afterSync = await source.snapshot(teamID)
  assert.equal(afterSync.status, "ok")
  if (afterSync.status !== "ok") return
  assert.equal(afterSync.data.snapshot.budget.tokensObserved, 5150)
  assert.equal(afterSync.data.snapshot.budget.usage!.breakdown!.cacheRead, 4000)

  // Finish the team: one terminal notice, then none on a repeated snapshot / reconnect.
  await host.callTool("team_complete", A, { task: "t1", summary: "done", evidence: "gui/model.ts" })
  await host.callTool("team_verify", B, { task: "t1", evidence: "reviewed" })
  const waitStarted = Date.now()
  let finalSnap = await source.snapshot(teamID)
  while (Date.now() - waitStarted < 1500 && finalSnap.status === "ok" && finalSnap.data.snapshot.status !== "completed") {
    await new Promise((resolve) => setTimeout(resolve, 5))
    finalSnap = await source.snapshot(teamID)
  }
  assert.equal(finalSnap.status, "ok")
  if (finalSnap.status !== "ok") return
  const finalView = buildPanelView(finalSnap.data.snapshot, (await source.events(teamID, 0) as any).data.events)
  assert.equal(finalView.result.teamExecution.status, "completed")
  assert.equal(finalView.result.teamExecution.reward, 1)
  assert.equal(finalView.result.teamExecution.delivery.state, "delivered")
  assert.equal(finalView.result.deliverables.status, "none")
  assert.equal(finalView.result.conclusionsDiffer, true)
  const tracker = new TerminalNoticeTracker()
  assert.equal(tracker.observe(finalSnap.data.snapshot)!.key, `${teamID}:terminal:completed`)
  assert.equal(tracker.observe(finalSnap.data.snapshot), null)
  const restored = new TerminalNoticeTracker(tracker.keys())
  assert.equal(restored.observe(finalSnap.data.snapshot), null)
  const resultMessages = host.inbox(manager.id).filter((item) => (item.metadata?.harmes as any)?.kind === "result")
  assert.equal(resultMessages.length, 1)
})

test("natural-language helpers: relative time, compact tokens and plain activity summaries hide internal ids", () => {
  const now = 1_800_000_000_000
  assert.equal(formatRelativeTime(now - 20_000, now), "刚刚")
  assert.equal(formatRelativeTime(now - 60_000, now), "1 分前")
  assert.equal(formatRelativeTime(now - 2 * 60_000, now), "2 分前")
  assert.equal(formatRelativeTime(now - 3 * 3_600_000, now), "3 小时前")
  assert.equal(formatRelativeTime(now - 2 * 86_400_000, now), "2 天前")
  assert.equal(formatRelativeTime(0, now), "—")

  assert.equal(formatCompactTokens(0), "0")
  assert.equal(formatCompactTokens(999), "999")
  assert.equal(formatCompactTokens(1_000), "1k")
  assert.equal(formatCompactTokens(84_000), "84k")
  assert.equal(formatCompactTokens(180_500), "180.5k")
  assert.equal(formatCompactTokens(200_308), "200.3k")
  assert.equal(formatCompactTokens(1_500_000), "1.5m")

  const normal = fixtureSnapshot("normal")
  const normalEvents = fixtureEvents("normal")
  const all = buildActivity(normal, normalEvents)
  const handoff = all.items.find((item) => item.type === "message" && item.message?.performative === "handoff")!
  const handoffPlain = activityPlainText(handoff, normal)
  assert.equal(handoffPlain, "Agent B 交接给 Agent C：README 已补完，测试写好后请 C 一起复核对应任务。")
  assert.equal(/\bt\d+\b/.test(handoffPlain), false, "default summary replaces raw task ids")
  const broadcast = all.items.find((item) => item.type === "message" && item.message?.performative === "broadcast")!
  assert.match(activityPlainText(broadcast, normal), /^Agent A 通知 Agent B、Agent C：/)
  const completed = all.items.find((item) => item.type === "task.completed")!
  assert.match(activityPlainText(completed, normal), /^Agent [A-Z] 完成了「.+」$/)
  const homeItems = all.items.filter(isHomeActivity)
  assert.ok(homeItems.length > 0 && homeItems.length < all.items.length)
  assert.equal(homeItems.some((item) => item.type === "message.read"), false)
  assert.equal(homeItems.some((item) => item.type === "usage.sampled"), false)
  assert.equal(homeItems.some((item) => item.type === "file.locked"), false)
  assert.equal(all.items.some((item) => item.type === "message.read"), false, "the original broadcast owns its receipts")
  assert.deepEqual(broadcast.message?.read.readBy, ["B"])

  // Attention targets now point at drilldown screens instead of the old tabs.
  const freetier = fixtureSnapshot("freetier")
  const freetierEvents = fixtureEvents("freetier")
  const attention = buildAttention(freetier, freetierEvents)
  const overlap = attention.find((item) => item.id === "overlap:active") ?? null
  if (overlap) {
    assert.equal(overlap.target?.screen, "tasks")
    assert.equal(overlap.target?.id, freetier.overlaps[0].a)
  }
  const authAttention = buildAttention(fixtureSnapshot("auth-failure"), fixtureEvents("auth-failure"))
  assert.deepEqual(authAttention.find((item) => item.id === "diagnostic:auth")!.target, { screen: "issues" })

  // Default surfaces avoid the old jargon words in model-generated attention details.
  const budgetAttention = buildAttention(fixtureSnapshot("freetier"), freetierEvents)
  const budgetItem = budgetAttention.find((item) => item.id === "budget:exhausted")!
  assert.equal(/reward/.test(budgetItem.detail), false)
  assert.equal(budgetItem.target?.screen, "resources")
})

// ------------------------------------------------------------------ merged-progress fixture

test("merged-progress: active-task scope, merged chain, closed section and conclusion", () => {
  const snapshot = fixtureSnapshot("merged-progress")
  const events = fixtureEvents("merged-progress")
  assert.equal(snapshot.status, "budget_exhausted")
  assert.equal(snapshot.budget.tokensObserved, 214_130)
  assert.equal(snapshot.budget.tokenBudget, 200_000)
  assert.equal(snapshot.updatedAt - snapshot.createdAt, 27_600)
  assert.equal(snapshot.independentAcceptance.length, 1)
  assert.equal(snapshot.independentAcceptance[0].status, "passed")

  const tasks = buildTasks(snapshot)
  assert.deepEqual(tasks.counts, { total: 2, open: 0, claimed: 0, done: 2, verified: 0, submitted: 2, cancelled: 2, merged: 2, revoked: 0 })
  // Four working columns contain only active tasks; cancelled tasks live in `closed`.
  for (const column of tasks.columns) {
    assert.equal(column.tasks.every((task) => task.status !== "cancelled"), true, `${column.label} column must exclude cancelled tasks`)
  }
  assert.equal(tasks.closed.length, 2)
  assert.deepEqual(tasks.closed.map((task) => task.id).sort(), ["t3", "t4"])
  // Merge chain: t4 → t3 → t1; every supersededBy resolves to an existing task.
  const byID = new Map(snapshot.tasks.map((task) => [task.id, task]))
  for (const closed of tasks.closed) {
    const target = closed.closure?.supersededBy
    assert.ok(target && byID.has(target), `${closed.id} supersededBy points at an existing task`)
  }
  assert.equal(byID.get("t3")!.closure!.supersededBy, "t1")
  assert.equal(byID.get("t4")!.closure!.supersededBy, "t3")
  // The dependency edge t3 → t2 follows the chain to t1 (done), so it is not pending.
  const edge = tasks.edges.find((item) => item.from === "t3" && item.to === "t2")!
  assert.equal(edge.pending, false)

  const result = buildResultView(snapshot, events)
  const exec = result.teamExecution
  assert.equal(exec.verifiedTasks, 0)
  assert.equal(exec.totalTasks, 2)
  assert.equal(exec.submittedTasks, 2)
  assert.equal(exec.cancelledTasks, 2)
  assert.ok(exec.mergedTasks >= 1)
  // Unfinished list never includes cancelled (merged/revoked) tasks.
  assert.deepEqual(exec.unfinished.map((task) => task.id).sort(), ["t1", "t2"])
  assert.equal(exec.unfinished.every((task) => task.status !== "cancelled"), true)

  // Attention's unfinished entry counts only active, unverified tasks.
  const attention = buildAttention(snapshot, events)
  const unfinished = attention.find((item) => item.id === "tasks:unfinished")!
  assert.ok(unfinished, "terminal unfinished attention item exists")
  assert.match(unfinished.detail, /确定排程约束与交付物清单/)
  assert.match(unfinished.detail, /编排五场报告的顺序与相互依赖/)
  assert.doesNotMatch(unfinished.detail, /重复：/)
  assert.equal(result.deliverables.status, "passed")
  assert.equal(result.conclusion, "交付物已通过独立验收；预算耗尽时，团队还有 2 项任务未完成互验。")
  assert.match(result.summaryText, /结论：交付物已通过独立验收；/)
  assert.match(result.summaryText, /已合并\/已撤销：2 项（不计入进度）/)
})

// ------------------------------------------------------------------ finalizing / failed status

test("finalizing is a non-terminal settlement state: status mapping, indicator and null conclusion", () => {
  const status = statusView("finalizing")
  assert.equal(status.label, "正在结算")
  assert.equal(status.tone, "accent")
  assert.equal(status.terminal, false)
  assert.equal(isTerminalStatus("finalizing"), false)

  const base = fixtureSnapshot("normal")
  const finalizing = normalizeSnapshot({
    ...base,
    status: "finalizing",
    settlement: {
      startedAt: 1_798_559_480_000,
      baseReason: "all active tasks verified",
      executionStopped: false,
      usageConfirmed: false,
      assurance: "best_effort",
    },
  })
  assert.equal(finalizing.status, "finalizing")
  assert.equal(finalizing.settlement?.executionStopped, false)
  assert.equal(buildConclusionText(finalizing, { status: "none" }), null)
  const result = buildResultView(finalizing, [])
  assert.equal(result.conclusion, null)

  const indicator = buildIndicatorView([
    {
      teamID: "team_demo_finalizing",
      objective: "结算中的团队",
      status: "finalizing",
      role: "manager",
      createdAt: 1,
      updatedAt: 2,
      eventSeq: 1,
      counts: { members: 2, online: 2, tasks: { total: 2, open: 0, claimed: 0, done: 1, verified: 1 }, overlaps: 0 },
      budget: { tokenBudget: 200_000, tokensObserved: 84_000, messagesSpent: 3, maxMessages: 100 },
    },
  ])!
  assert.equal(indicator.label, "正在结算")
  assert.equal(indicator.tone, "accent")
})

test("failed is a terminal danger state: indicator precedence and failure conclusion", () => {
  assert.equal(isTerminalStatus("failed"), true)
  const status = statusView("failed")
  assert.equal(status.label, "执行失败")
  assert.equal(status.tone, "danger")
  assert.equal(status.terminal, true)

  const base = fixtureSnapshot("normal")
  const failed = normalizeSnapshot({ ...base, status: "failed", reason: "runtime interrupted" })
  assert.equal(buildConclusionText(failed, { status: "none" }), "尚无独立验收记录；团队执行失败（runtime interrupted）。")
  const noReason = normalizeSnapshot({ ...base, status: "failed" })
  assert.equal(buildConclusionText(noReason, { status: "none" }), "尚无独立验收记录；团队执行失败。")
  const result = buildResultView(failed, [])
  assert.equal(result.conclusion, "尚无独立验收记录；团队执行失败（runtime interrupted）。")

  const indicator = buildIndicatorView([
    {
      teamID: "team_demo_failed",
      objective: "失败的团队",
      status: "failed",
      role: "manager",
      createdAt: 1,
      updatedAt: 2,
      eventSeq: 1,
      counts: { members: 2, online: 2, tasks: { total: 2, open: 0, claimed: 0, done: 1, verified: 1 }, overlaps: 0 },
      budget: { tokenBudget: 200_000, tokensObserved: 84_000, messagesSpent: 3, maxMessages: 100 },
    },
  ])!
  assert.equal(indicator.label, "执行失败")
  assert.equal(indicator.tone, "danger")
})

// ------------------------------------------------------------------ closure / settlement passthrough

test("normalizeSnapshot passes closure (merged/revoked) and settlement fields through", () => {
  const base = fixtureSnapshot("normal")
  const raw = {
    ...base,
    tasks: [
      {
        id: "t1",
        title: "活跃任务",
        status: "done",
        owner: "A",
        createdBy: "A",
        deps: [],
      },
      {
        id: "t3",
        title: "合并任务",
        status: "cancelled",
        createdBy: "A",
        deps: [],
        closure: { by: "A", at: 1000, reason: "重复", evidence: "dup of t1", supersededBy: "t1" },
      },
      {
        id: "t4",
        title: "撤销任务",
        status: "cancelled",
        createdBy: "B",
        deps: [],
        closure: { by: "B", at: 1001, reason: "不再需要", evidence: "withdrawn" },
      },
    ],
    settlement: {
      startedAt: 1_798_559_480_000,
      baseReason: "all active tasks verified",
      executionStopped: null,
      usageConfirmed: false,
      assurance: "best_effort",
      outcome: "all_active_verified",
      finalizedAt: 1_798_559_500_000,
    },
  }
  const snapshot = normalizeSnapshot(raw, "team_demo_passthrough")
  const merged = snapshot.tasks.find((task) => task.id === "t3")!
  const revoked = snapshot.tasks.find((task) => task.id === "t4")!
  assert.deepEqual(merged.closure, { by: "A", at: 1000, reason: "重复", evidence: "dup of t1", supersededBy: "t1" })
  assert.deepEqual(revoked.closure, { by: "B", at: 1001, reason: "不再需要", evidence: "withdrawn" })
  assert.equal("supersededBy" in revoked.closure!, false, "revoked closure must not carry supersededBy")
  assert.equal(isMergedTask(merged), true)
  assert.equal(isRevokedTask(revoked), true)
  assert.equal(isActiveTask(merged), false)

  const settlement = snapshot.settlement!
  assert.equal(settlement.startedAt, 1_798_559_480_000)
  assert.equal(settlement.baseReason, "all active tasks verified")
  assert.equal(settlement.executionStopped, null)
  assert.equal(settlement.usageConfirmed, false)
  assert.equal(settlement.assurance, "best_effort")
  assert.equal(settlement.outcome, "all_active_verified")
  assert.equal(settlement.finalizedAt, 1_798_559_500_000)
})

test("task closure labels: merged shows 已合并, revoked shows 已撤销", () => {
  const merged = { status: "cancelled" as const, closure: { by: "A", at: 1, reason: "r", evidence: "e", supersededBy: "t1" } }
  const revoked = { status: "cancelled" as const, closure: { by: "B", at: 2, reason: "r", evidence: "e" } }
  assert.equal(taskStatusView("cancelled", merged.closure).label, "已合并")
  assert.equal(taskStatusView("cancelled", revoked.closure).label, "已撤销")
  assert.equal(taskStatusView("cancelled").label, "已撤销")
  assert.equal(taskStatusView("done").label, "已完成待验证")
})

test("conclusion text: terminal verdicts per deliverable state, null while active", () => {
  const accepted = fixtureSnapshot("accepted-over-budget")
  assert.equal(buildConclusionText(accepted, { status: "passed" }), "交付物已通过独立验收；团队因预算耗尽结束。")
  const freetier = fixtureSnapshot("freetier")
  assert.equal(buildConclusionText(freetier, { status: "none" }), "尚无独立验收记录；预算耗尽时，团队还有 5 项任务未完成互验。")
  const completed = fixtureSnapshot("completed-unaccepted")
  assert.equal(buildConclusionText(completed, { status: "none" }), "尚无独立验收记录；团队已完成全部互验。")
  const running = fixtureSnapshot("normal")
  assert.equal(buildConclusionText(running, { status: "none" }), null)
})

test("run analysis is part of every PanelView and keeps measured vs unavailable fields distinct", () => {
  for (const fixture of PANEL_FIXTURES) {
    const snapshot = normalizeSnapshot(fixture.snapshot, fixture.teamID)
    const events = (fixture.events ?? []).map(normalizeEvent).filter((event): event is PanelEvent => event !== null)
    const view = buildPanelView(snapshot, events)
    assert.ok(view.analysis, `${fixture.id}: analysis view is built`)
    assert.equal(view.analysis.totals.tokensObserved, snapshot.budget.tokensObserved)
    assert.equal(view.analysis.phases.length, 5)
    assert.ok(view.analysis.phases.every((phase) => phase.tokens === null || Number.isFinite(phase.tokens)))
    if (!view.analysis.totals.hasBreakdown) {
      assert.equal(view.analysis.totals.cacheRead, null)
      assert.equal(view.analysis.totals.generated, null)
      assert.ok(view.analysis.unavailable.some((item) => item.key === "totals.breakdown"))
    } else {
      const partSum = view.analysis.totals.parts.reduce((sum, part) => sum + part.value, 0)
      assert.equal(partSum, view.analysis.totals.breakdownSum)
    }
    assert.ok(view.analysis.operations.some((item) => item.key === "repeat_read" && item.status === "unavailable" && !!item.suggestion))
  }

  // Fixture-backed numbers agree with the snapshot ledger (no invented split or ratio).
  const freetier = buildPanelView(fixtureSnapshot("freetier"), fixtureEvents("freetier")).analysis
  assert.equal(freetier.totals.tokensObserved, 200_308)
  assert.equal(freetier.totals.cacheRead, 160_256)
  assert.equal(freetier.efficiency.status, "measured")
  assert.equal(freetier.efficiency.sampledTokens, 197_600)
  assert.equal(freetier.efficiency.activityShare, 63_100 / 197_600)
  assert.equal(freetier.efficiency.ledgerGap, 2_708)

  const legacy = buildPanelView(fixtureSnapshot("legacy-minimal"), fixtureEvents("legacy-minimal")).analysis
  assert.equal(legacy.totals.hasBreakdown, false)
  assert.equal(legacy.efficiency.status, "unavailable")
  assert.equal(legacy.metrics.firstCodeModification.tokens, null)
})
