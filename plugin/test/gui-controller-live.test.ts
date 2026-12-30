import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as flush } from "node:timers/promises"
import { getFixture } from "../gui/fixtures.ts"
import { createFixtureDataSource, normalizeSnapshot } from "../gui/model.ts"
import type { PanelEvent, PanelFixture } from "../gui/model.ts"
import { PanelController } from "../gui/state/controller.ts"

// Exercise the live controller with fixture reads only. Hold an already computed response so
// session changes cannot make the adapter mask controller bugs by returning `stale` instead.
function holdFirst<Args extends unknown[], T>(read: (...args: Args) => Promise<T>) {
  const gate = Promise.withResolvers<void>()
  let calls = 0
  return {
    calls: () => calls,
    release: gate.resolve,
    read: async (...args: Args) => {
      const first = ++calls === 1
      const result = await read(...args)
      if (first) await gate.promise
      return result
    },
  }
}

async function open(fixtures: PanelFixture[]) {
  const source = createFixtureDataSource(fixtures)
  const panel = new PanelController({ source })
  await panel.openSession(fixtures[0].viewerSessionID)
  return { source, panel }
}

function append(fixture: PanelFixture, type: string, extra: Partial<PanelEvent> = {}) {
  const snapshot = normalizeSnapshot(fixture.snapshot)
  const event = { teamID: snapshot.teamID, seq: ++snapshot.eventSeq, at: ++snapshot.updatedAt, type, ...extra }
  fixture.snapshot = snapshot
  fixture.events!.push(event)
  return event
}

test("live panel: ordered events during a slow snapshot trigger one follow-up and update all projections", async () => {
  const team = structuredClone(getFixture("normal")!)
  const { source, panel } = await open([team])
  const before = panel.state().view!.overview
  const snapshots = holdFirst(source.snapshot)
  source.snapshot = snapshots.read
  panel.receiveEvent(append(team, "task.created", { taskID: "t5", memberID: "A" }))
  await flush()
  assert.equal(snapshots.calls(), 1)
  assert.equal(panel.state().refreshing, true)

  panel.receiveEvent(append(team, "member.joined", { memberID: "D", taskID: "t5", data: { name: "Agent D", members: 4 } }))
  panel.receiveEvent(append(team, "task.claimed", { memberID: "D", taskID: "t5" }))
  const usage = append(team, "usage.sampled", { data: { totalDelta: 150_000, teamTokensObserved: 234_000 } })
  panel.receiveEvent(usage)
  const snapshot = normalizeSnapshot(team.snapshot)
  team.snapshot = {
    ...snapshot,
    members: [...snapshot.members, { id: "D", name: "Agent D", currentTask: "t5", usage: {
      tokensObserved: 150_000, breakdown: { cacheRead: 50_000, output: 100_000 },
    } }],
    tasks: [...snapshot.tasks, { id: "t5", title: "Review", status: "claimed", owner: "D" }],
    budget: { memberTokenBudget: 200_000, memberTokensUsed: 100_000, tokensObserved: 234_000 },
  }
  assert.equal(snapshots.calls(), 1, "no concurrent reads")
  snapshots.release()
  await flush()
  panel.receiveEvent(usage)
  panel.receiveEvent({ ...usage, teamID: "other", seq: usage.seq + 1 })
  await flush()
  assert.equal(snapshots.calls(), 2, "history replay, duplicate and foreign events must not trigger extra reads")
  const { view, events, refreshing } = panel.state()
  assert.equal(refreshing, false)
  assert.deepEqual(events.map((e) => e.seq), Array.from({ length: usage.seq }, (_, i) => i + 1))
  const overview = view!.overview
  assert.equal(overview.eventSeq, usage.seq)
  assert.equal(overview.tasks.claimed, before.tasks.claimed + 1)
  assert.equal(overview.members.length, before.members.length + 1)
  assert.equal(overview.members.find((m) => m.id === "D")?.newTokens, 100_000)
  assert.equal(overview.budget.ratio, 0.5)
  assert.equal(view!.analysis.totals.tokensObserved, 234_000)
  panel.openMember("D")
  assert.equal(panel.state().selectedMemberID, "D")
})

test("live panel: a failed snapshot preserves the view; the next event retries without manual refresh", async () => {
  const team = structuredClone(getFixture("normal")!)
  const { panel, source } = await open([team])
  const lastGood = panel.state().snapshot
  source.failNextCalls(1)
  panel.receiveEvent(append(team, "member.busy", { memberID: "C" }))
  await flush()
  assert.equal(panel.state().snapshot, lastGood)
  assert.equal(panel.state().phase, "ready")
  assert.match(panel.state().refreshError ?? "", /模拟网络错误/)
  assert.equal(panel.state().refreshing, false)
  const retry = append(team, "member.idle", { memberID: "C" })
  panel.receiveEvent(retry)
  await flush()
  assert.equal(panel.state().refreshError, undefined)
  assert.equal(panel.state().view!.overview.eventSeq, retry.seq)
})

test("live panel: back restores each drilldown and its filters while keeping refreshed data", async () => {
  const team = structuredClone(getFixture("normal")!)
  const { panel } = await open([team])
  panel.openMember("A")
  panel.openMemberTasks("A")
  panel.setTaskStatusFilter("claimed")
  panel.toggleDependencyGraph()
  panel.selectTask("t1")
  panel.showTaskActivity("t1")
  panel.setActivityKind("task")
  panel.setActivityMember("A")
  const key = panel.state().view!.activity.items[0].key
  panel.toggleActivityItem(key)
  panel.openMember("B")
  panel.openMemberTasks("B")
  panel.selectTask("t2")
  panel.showTaskActivity("t2")
  const update = append(team, "task.completed", { memberID: "A", taskID: "t1" })
  panel.receiveEvent(update)
  await flush()
  assert.deepEqual(panel.state().stack, ["home", "member", "tasks", "activity", "member", "tasks"])
  panel.back()
  assert.equal(panel.state().selectedTaskID, "t2")
  panel.back()
  assert.equal(panel.state().selectedMemberID, "B")
  panel.back()
  const feed = panel.state()
  assert.equal(feed.screen, "activity")
  assert.equal(feed.expandedActivityKey, key)
  assert.equal(feed.activityTaskID, "t1")
  assert.equal(feed.activityMember, "A")
  assert.equal(feed.activityKind, "task")
  assert.equal(feed.view!.activity.items.at(-1)?.seq, update.seq)
  assert.ok(feed.view!.activity.items.every((item) => item.taskID === "t1"))
  panel.back()
  const tasks = panel.state()
  assert.equal(tasks.taskDetailOpen, true)
  assert.equal(tasks.selectedTaskID, "t1")
  assert.equal(tasks.taskOwnerFilter, "A")
  assert.equal(tasks.taskStatusFilter, "claimed")
  assert.equal(tasks.showDependencyGraph, true)
  panel.back()
  assert.equal(panel.state().selectedMemberID, "A")
  panel.back()
  assert.equal(panel.state().screen, "home")
  assert.equal(panel.state().view!.overview.eventSeq, update.seq)
})

test("live panel: follows a new team from a terminal home, respects manual selection and scope", async () => {
  const previous = getFixture("freetier")!
  const current = getFixture("normal")!
  const fixtures = [previous]
  const { panel } = await open(fixtures)
  const created = { type: "team.created", seq: 1, at: 1 }
  panel.receiveEvent({ ...created, teamID: "private" })
  await flush()
  assert.equal(panel.state().teamID, previous.teamID)
  fixtures.push(current)
  panel.receiveEvent({ ...created, teamID: current.teamID })
  await flush()
  assert.equal(panel.state().teamID, current.teamID)
  assert.equal(panel.state().notice, null)
  await panel.switchTeam(previous.teamID!)
  const next = getFixture("auth-failure")!
  fixtures.push(next)
  panel.receiveEvent({ ...created, teamID: next.teamID })
  await flush()
  assert.ok(panel.state().scopeTeams.some((t) => t.teamID === next.teamID))
  assert.equal(panel.state().teamID, previous.teamID)
})

test("live panel: pending history in another session cannot defer rendering or wake the new session", async () => {
  const team = structuredClone(getFixture("normal")!)
  const foreign = getFixture("foreign")!
  const { panel, source } = await open([team, foreign])
  const history = holdFirst(source.events)
  source.events = history.read
  panel.receiveEvent(append(team, "member.busy", { memberID: "A" }))
  await flush()
  assert.equal(history.calls(), 1)
  const before = panel.revision_
  await panel.openSession(foreign.viewerSessionID)
  assert.ok(panel.revision_ > before, "new session renders before old history returns")
  const revision = panel.revision_
  history.release()
  await flush()
  assert.equal(panel.revision_, revision)
  assert.equal(panel.state().teamID, foreign.teamID)
  assert.ok(panel.state().events.every((e) => e.teamID === foreign.teamID))
})

test("live panel: late manual refresh and scope cannot overwrite a reopened session", async () => {
  const current = getFixture("normal")!
  const fixtures = [current]
  const { panel, source } = await open(fixtures)
  const scope = holdFirst(source.scope)
  const snapshot = holdFirst(source.snapshot)
  source.scope = scope.read
  source.snapshot = snapshot.read
  const oldRefresh = panel.refresh()
  await flush()
  panel.release()
  assert.deepEqual(panel.state().scopeTeams, [], "closed panels must release session-scoped summaries")
  assert.equal(panel.state().sessionID, "")
  const next = getFixture("freetier")!
  fixtures.splice(0, 1, next)
  await panel.openSession(next.viewerSessionID)
  const revision = panel.revision_
  scope.release()
  snapshot.release()
  await oldRefresh
  await flush()
  assert.deepEqual(panel.state().scopeTeams.map((t) => t.teamID), [next.teamID])
  assert.equal(panel.state().teamID, next.teamID)
  assert.equal(panel.revision_, revision)
})

test("live panel: a pending new-team lookup cannot reopen a closed panel", async () => {
  const previous = getFixture("freetier")!
  const next = getFixture("normal")!
  const fixtures = [previous]
  const { panel, source } = await open(fixtures)
  const scope = holdFirst(source.scope)
  source.scope = scope.read
  fixtures.push(next)
  panel.receiveEvent({ type: "team.created", teamID: next.teamID, seq: 1, at: 1 })
  await flush()
  assert.equal(scope.calls(), 1)
  panel.release()
  scope.release()
  await flush()
  assert.equal(panel.state().phase, "idle")
  assert.equal(panel.state().snapshot, null)
  assert.equal(panel.state().notice, null)
  assert.deepEqual(panel.state().scopeTeams, [])
})
