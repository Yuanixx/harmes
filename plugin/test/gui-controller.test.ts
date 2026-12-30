/**
 * Controller tests (fixture adapter, no host). The controller is the host-agnostic state
 * machine behind the native panel: session scope, snapshot + incremental sync, gap/reconnect
 * refresh, terminal-notice dedupe, filters and release. Rendering itself is covered by
 * gui-render.test.ts with a fake `ui` library.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { createFixtureDataSource } from "../gui/model.ts"
import { PANEL_FIXTURES, getFixture, getScenario } from "../gui/fixtures.ts"
import { PanelController } from "../gui/state/controller.ts"
import type { PanelEvent, PanelFixture } from "../gui/model.ts"

const NOW = 1_800_000_000_000
const flush = async (times = 4): Promise<void> => {
  for (let index = 0; index < times; index++) await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

interface OpenOptions {
  session?: string
  fixtures?: PanelFixture[]
  demo?: boolean
  initialNoticeKeys?: string[]
  probeTeamID?: string
  notify?: (notice: { key: string }) => void
  onNoticeKeys?: (keys: string[]) => void
}

async function open(fixture: PanelFixture | null, options: OpenOptions = {}) {
  const fixtures = options.fixtures ?? (fixture ? [fixture] : [])
  const source = createFixtureDataSource(fixtures)
  const controller = new PanelController({
    source,
    demo: options.demo ?? true,
    now: () => NOW,
    ...(options.initialNoticeKeys ? { initialNoticeKeys: options.initialNoticeKeys } : {}),
    ...(options.probeTeamID ? { probeTeamID: options.probeTeamID } : {}),
    ...(options.notify ? { notify: options.notify } : {}),
    ...(options.onNoticeKeys ? { onNoticeKeys: options.onNoticeKeys } : {}),
  })
  const session = options.session ?? fixture?.viewerSessionID ?? "ses_demo_manager"
  await controller.openSession(session)
  return { controller, source }
}

test("controller: an open empty panel follows a newly created team in scope", async () => {
  const f = getFixture("normal")!
  const fixtures: PanelFixture[] = []
  const { controller } = await open(null, { fixtures, session: f.viewerSessionID, demo: false })
  fixtures.push(f)
  controller.receiveEvent({ teamID: f.teamID, type: "team.created", seq: 1, at: NOW })
  await flush()
  assert.equal(controller.state().teamID, f.teamID)
})

test("controller: a failed initial scope recovers only for an authorized new team", async () => {
  const f = getFixture("normal")!
  const source = createFixtureDataSource([f])
  const controller = new PanelController({ source })
  source.failNextCalls(1)
  await controller.openSession(f.viewerSessionID)
  assert.equal(controller.state().phase, "error")
  controller.receiveEvent({ teamID: "team_foreign", type: "team.created", seq: 1, at: NOW })
  await flush()
  assert.equal(controller.state().phase, "error")
  assert.equal(controller.state().teamID, null)
  controller.receiveEvent({ teamID: f.teamID, type: "team.bootstrapped", seq: 2, at: NOW })
  await flush()
  assert.equal(controller.state().phase, "ready")
  assert.equal(controller.state().teamID, f.teamID)
  assert.equal(controller.state().errorMessage, undefined)
})

test("controller: reconnect discovers a team missed while the scope was empty or unavailable", async () => {
  const f = getFixture("normal")!
  for (const phase of ["error", "empty"]) {
    const fixtures: PanelFixture[] = []
    const source = createFixtureDataSource(fixtures)
    const controller = new PanelController({ source })
    if (phase === "error") source.failNextCalls(1)
    await controller.openSession(f.viewerSessionID)
    assert.equal(controller.state().phase, phase)
    controller.setConnected(false)
    fixtures.push(f)
    controller.setConnected(true)
    await flush()
    assert.equal(controller.state().phase, "ready")
    assert.equal(controller.state().teamID, f.teamID)
    assert.equal(controller.state().errorMessage, undefined)
  }
})

test("controller: opens a real fixture team, exposes scope, snapshot, view and events", async () => {
  const fixture = getFixture("normal")!
  const { controller } = await open(fixture)
  const state = controller.state()
  assert.equal(state.phase, "ready")
  assert.equal(state.teamID, fixture.teamID)
  assert.equal(state.connection, "demo")
  assert.equal(state.scopeTeams.length, 1)
  assert.equal(state.scopeTeams[0].role, "manager")
  assert.equal(state.view!.overview.statusLabel, "运行中")
  assert.equal(state.snapshot!.members.length, 3)
  assert.ok(state.events.length > 0)
  assert.equal(controller.isOpenFor(fixture.viewerSessionID), true)
  assert.equal(controller.isOpenFor("ses_other"), false)
})

test("controller: empty scope is a first-class state (no teams visible to this session)", async () => {
  const scenario = getScenario("first-run")!
  const fixtures = PANEL_FIXTURES.filter((fixture) => scenario.fixtureIds.includes(fixture.id))
  const { controller } = await open(null, {
    fixtures,
    session: scenario.viewerSessionID,
    probeTeamID: scenario.forbiddenTeamID,
  })
  await flush()
  const state = controller.state()
  assert.equal(state.phase, "empty")
  assert.equal(state.scopeTeams.length, 0)
  assert.equal(state.teamID, null)
  assert.match(state.probeForbidden ?? "", /neither the manager nor a member/)
})

test("controller: forbidden team keeps a forbidden phase with the server message", async () => {
  const fixture = getFixture("forbidden")!
  const source = createFixtureDataSource([fixture])
  const controller = new PanelController({ source, demo: true, now: () => NOW })
  await controller.openSession(fixture.viewerSessionID ?? "ses_demo_outsider")
  // The outsider's scope is empty; asking for the private team directly must be refused.
  assert.equal(controller.state().phase, "empty")
  await controller.loadTeam("team_demo_private")
  const state = controller.state()
  assert.equal(state.phase, "forbidden")
  assert.match(state.forbiddenMessage ?? "", /neither the manager nor a member/)
  assert.equal(state.snapshot, null)
})

test("controller: switching sessions drops the old team and late responses", async () => {
  const manager = getFixture("normal")!
  const foreign = getFixture("foreign")!
  const { controller, source } = await open(null, { fixtures: [manager, foreign], session: manager.viewerSessionID })
  assert.equal(controller.state().teamID, manager.teamID)

  // Start a slow switch back to the manager's session, then immediately switch to the other manager.
  source.setLatency(30)
  const late = controller.openSession(manager.viewerSessionID)
  source.setLatency(0)
  await controller.openSession(foreign.viewerSessionID)
  await late
  await flush()
  const state = controller.state()
  assert.equal(state.sessionID, foreign.viewerSessionID)
  assert.equal(state.teamID, foreign.teamID)
  assert.equal(state.scopeTeams.length, 1)
  assert.equal(state.scopeTeams[0].teamID, foreign.teamID)
  assert.notEqual(state.teamID, manager.teamID)
  assert.ok(!state.view!.overview.objective.includes("正常运行"))
})

test("controller: live events dedupe by seq, buffer out-of-order gaps and refresh once", async () => {
  const fixture = getFixture("out-of-order")!
  const stream = (fixture.stream ?? []) as PanelEvent[]
  // Start from the snapshot only (eventSeq 40) with no preloaded history.
  const bare: PanelFixture = { ...fixture, events: [] }
  const { controller } = await open(bare)
  assert.equal(controller.state().snapshot!.eventSeq, 40)
  assert.equal(controller.state().events.length, 0)

  // seq 40 equals the snapshot eventSeq: duplicate.
  controller.receiveEvent(stream[0])
  assert.equal(controller.state().events.length, 0)

  // seq 42 arrives before 41: buffered, gap detected, one snapshot refresh is scheduled.
  controller.receiveEvent(stream[1])
  assert.equal(controller.state().events.length, 0)
  await flush()

  // seq 41 arrives: both 41 and 42 drain in order.
  controller.receiveEvent(stream[2])
  const seqs = controller.state().events.map((event) => event.seq)
  assert.deepEqual(seqs, [41, 42])

  // duplicate of 42 is ignored.
  controller.receiveEvent(stream[3])
  assert.deepEqual(controller.state().events.map((event) => event.seq), [41, 42])

  // Events for another team are ignored entirely.
  controller.receiveEvent({ teamID: "team_other", seq: 43, at: NOW, type: "task.created" })
  assert.deepEqual(controller.state().events.map((event) => event.seq), [41, 42])

  // Activity view shows each seq once, in ascending order.
  const items = controller.state().view!.activity.items
  assert.deepEqual(items.map((item) => item.seq), [41, 42])
})

test("controller: reconnect marks data stale, then refreshes once and catches up", async () => {
  const fixture = getFixture("normal")!
  const { controller } = await open(fixture)
  const before = controller.state().events.length
  assert.equal(controller.state().connection, "demo")
  // Demo mode keeps connection "demo" and never goes offline.
  controller.setConnected(false)
  assert.equal(controller.state().connection, "demo")
  assert.equal(controller.state().stale, false)
  assert.equal(controller.state().events.length, before)

  // Real mode (no fixture demo flag): offline marks stale, reconnect resyncs.
  const source = createFixtureDataSource([fixture])
  const real = new PanelController({ source, now: () => NOW })
  await real.openSession(fixture.viewerSessionID)
  assert.equal(real.state().phase, "ready")
  real.setConnected(false)
  assert.equal(real.state().connection, "offline")
  assert.equal(real.state().stale, true)
  assert.ok(real.state().snapshot, "last snapshot is kept while offline")
  const seqBefore = real.state().snapshot!.eventSeq
  real.setConnected(true)
  await flush(8)
  assert.equal(real.state().connection, "connected")
  assert.equal(real.state().stale, false)
  assert.equal(real.state().snapshot!.eventSeq, seqBefore)
  const seqs = real.state().events.map((event) => event.seq)
  assert.equal(new Set(seqs).size, seqs.length, "resync never duplicates events")
})

test("controller: manual refresh invalidates in-flight reads and keeps the current team", async () => {
  const fixture = getFixture("normal")!
  const { controller, source } = await open(fixture)
  source.setLatency(10)
  const pending = controller.refresh()
  source.setLatency(0)
  await controller.refresh()
  await pending
  await flush()
  const state = controller.state()
  assert.equal(state.phase, "ready")
  assert.equal(state.teamID, fixture.teamID)
  assert.equal(state.loading, false)
  assert.equal(state.refreshError, undefined)
})

test("controller: terminal notice pops once per team+status and survives dismiss/reopen", async () => {
  const fixture = getFixture("duplicate-terminal")!
  const notified: string[] = []
  let stored: string[] = []
  const { controller } = await open(fixture, {
    notify: (notice) => notified.push(notice.key),
    onNoticeKeys: (keys) => {
      stored = keys
    },
  })
  const key = `${fixture.teamID}:terminal:completed`
  assert.equal(controller.state().notice?.key, key)
  assert.deepEqual(notified, [key])
  assert.deepEqual(stored, [key])

  // Refreshing the same terminal state never pops again.
  await controller.refresh()
  await controller.refreshSnapshot()
  assert.deepEqual(notified, [key])

  // Dismissing hides the banner and persists the key.
  controller.dismissNotice()
  assert.equal(controller.state().notice, null)
  assert.deepEqual(stored, [key])

  // A new controller (panel reopened / window reloaded) with the stored keys stays silent.
  const reopened = await open(fixture, { initialNoticeKeys: stored, notify: (notice) => notified.push(notice.key) })
  assert.equal(reopened.controller.state().notice, null)
  assert.deepEqual(notified, [key])
})

test("controller: team switcher only lists this session's teams; switching loads the chosen team", async () => {
  const manager = getFixture("normal")!
  const free = getFixture("freetier")!
  const foreign = getFixture("foreign")!
  const { controller } = await open(null, {
    fixtures: [manager, free, foreign],
    session: manager.viewerSessionID,
  })
  // Both manager-owned teams are in scope; the foreign session's team never is.
  assert.deepEqual(
    controller.state().scopeTeams.map((team) => team.teamID).sort(),
    [manager.teamID!, free.teamID!].sort(),
  )
  await controller.switchTeam(foreign.teamID!)
  assert.equal(controller.state().teamID, manager.teamID)

  await controller.switchTeam(free.teamID!)
  assert.equal(controller.state().teamID, free.teamID)
  assert.match(controller.state().view!.overview.objective, /待办/)
  assert.equal(controller.state().screen, "home")
  assert.deepEqual(controller.state().stack, [])

  await controller.switchTeam(manager.teamID!)
  assert.equal(controller.state().teamID, manager.teamID)

  // Filters: owner filter, hints-only, activity filters and task selection.
  controller.openTasks()
  assert.equal(controller.state().screen, "tasks")
  controller.selectTask("t1")
  assert.equal(controller.state().selectedTaskID, "t1")
  controller.selectTask("does-not-exist")
  assert.equal(controller.state().selectedTaskID, "t1")
  controller.setTaskOwnerFilter("A")
  controller.toggleTaskHintsOnly()
  assert.equal(controller.state().taskOwnerFilter, "A")
  assert.equal(controller.state().taskHintsOnly, true)
  controller.toggleTaskHintsOnly()

  controller.openActivity()
  assert.equal(controller.state().screen, "activity")
  controller.setActivityMember("A")
  controller.setActivityKind("task")
  assert.ok(controller.state().view!.activity.items.every((item) => item.kind === "task"))
  controller.setActivityKind("all")
  controller.setActivityMember("all")
  const allCount = controller.state().view!.activity.allCount
  assert.ok(allCount > 0)
  controller.toggleUsageSamples()
  assert.equal(controller.state().showUsageSamples, true)
  controller.toggleUsageSamples()

  controller.showTaskActivity("t1")
  assert.equal(controller.state().screen, "activity")
  assert.equal(controller.state().activityTaskID, "t1")
  controller.clearActivityFilters()
  assert.equal(controller.state().activityTaskID, null)

  // goToAttention navigates to the matching drilldown screen and selects the target task.
  controller.goToAttention({ screen: "tasks", id: "t4" })
  assert.equal(controller.state().screen, "tasks")
  assert.equal(controller.state().selectedTaskID, "t4")
  controller.goToAttention({ screen: "resources" })
  assert.equal(controller.state().screen, "resources")
  controller.goToAttention({ screen: "acceptance" })
  assert.equal(controller.state().screen, "acceptance")
  controller.openAnalysis()
  assert.equal(controller.state().screen, "analysis")
  assert.ok(controller.state().view!.analysis.totals.tokensObserved > 0)
  controller.back()
  assert.equal(controller.state().screen, "acceptance")
})

test("controller: toggleObjective flips the expanded flag; switching team resets it", async () => {
  const manager = getFixture("normal")!
  const free = getFixture("freetier")!
  const { controller } = await open(null, { fixtures: [manager, free], session: manager.viewerSessionID })
  assert.equal(controller.state().objectiveExpanded, false)
  controller.toggleObjective()
  assert.equal(controller.state().objectiveExpanded, true)
  controller.toggleObjective()
  assert.equal(controller.state().objectiveExpanded, false)

  controller.toggleObjective()
  assert.equal(controller.state().objectiveExpanded, true)
  await controller.switchTeam(free.teamID!)
  assert.equal(controller.state().objectiveExpanded, false)
})

test("controller: release() frees data and a later open reloads from scratch", async () => {
  const fixture = getFixture("normal")!
  const { controller } = await open(fixture)
  assert.equal(controller.state().phase, "ready")
  controller.release()
  const released = controller.state()
  assert.equal(released.phase, "idle")
  assert.equal(released.snapshot, null)
  assert.equal(released.view, null)
  assert.equal(released.events.length, 0)
  assert.equal(controller.isOpenFor(fixture.viewerSessionID), false)
  await controller.openSession(fixture.viewerSessionID)
  assert.equal(controller.state().phase, "ready")
  assert.equal(controller.state().teamID, fixture.teamID)
})

test("controller: copy summary is non-empty and redacted", async () => {
  const fixture = getFixture("freetier")!
  const { controller } = await open(fixture)
  const text = controller.copySummaryText()
  assert.match(text, /Harmes 团队摘要/)
  assert.match(text, /200,308 \/ 200,000/)
  assert.match(text, /缓存读取 160,256/)
  assert.doesNotMatch(text, /sk-[A-Za-z0-9]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}/)
})

test("controller: error responses surface an error phase and retry reloads", async () => {
  const fixture = getFixture("normal")!
  const source = createFixtureDataSource([fixture])
  const controller = new PanelController({ source, now: () => NOW })
  source.failNextCalls(1)
  await controller.openSession(fixture.viewerSessionID)
  assert.equal(controller.state().phase, "error")
  assert.match(controller.state().errorMessage ?? "", /模拟网络错误/)
  await controller.refresh()
  assert.equal(controller.state().phase, "ready")
})
