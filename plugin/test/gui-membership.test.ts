import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as flush } from "node:timers/promises"
import {
  activityPlainText, buildActivityItems, createFixtureDataSource, EventStreamSync, normalizeSnapshot,
  type PanelEvent, type PanelFixture,
} from "../gui/model.ts"
import { PanelController } from "../gui/state/controller.ts"
import { IndicatorController } from "../gui/state/indicator.ts"
import { renderPanel } from "../gui/views/panel.ts"
import type { RenderActions } from "../gui/views/types.ts"
import { createFakeUi, createFakeView, findAll, visibleText } from "./fake-ui.ts"

const teamID = "team_growing"
const session = "manager"

function roster(size: number) {
  const members = Array.from("ABCDEFGHI".slice(0, size), (id) => ({
    id, name: `Agent ${id}`, status: "available", usage: { tokensObserved: 0 },
  }))
  return {
    teamID, status: "running", goal: { objective: "补充测试" }, members,
    tasks: members.map(({ id }, i) => ({ id: `t${i + 1}`, title: `检查模块 ${id}`, status: "open" })),
    budget: { memberTokenBudget: 200_000 }, eventSeq: size - 2,
  }
}

function fixture(): PanelFixture {
  return {
    id: "growing", name: "扩员", description: "", demo: true, teamID, viewerSessionID: session,
    snapshot: roster(2), events: [],
  }
}

const joins: PanelEvent[] = roster(9).members.slice(2).map(({ id, name }, i) => ({
  teamID, seq: i + 1, at: i + 1, type: "member.joined", memberID: id, taskID: `t${i + 3}`,
  data: { name, members: i + 3, maxMembers: 16 },
}))

test("join bursts refresh the session header once from scope, without trusting foreign or stale events", async () => {
  const team = fixture()
  const queue: (() => void)[] = []
  const pill = new IndicatorController({ source: createFixtureDataSource([team]), schedule: (run) => queue.push(run) })
  pill.observe(session)
  queue.shift()!()
  await flush()
  assert.equal(pill.observe(session)?.label, "2人 · 0/2")
  pill.receiveEvent({ ...joins[0], teamID: "foreign" })
  assert.equal(queue.length, 0)

  team.snapshot = roster(9)
  joins.forEach((join) => pill.receiveEvent(join))
  assert.equal(queue.length, 1)
  queue.shift()!()
  await flush()
  assert.equal(pill.observe(session)?.label, "9人 · 0/9")
  assert.equal(pill.observe(session)?.shortLabel, "9人")
  assert.match(pill.observe(session)!.title, /在线 9\/9/)

  pill.receiveEvent(joins[0])
  assert.equal(pill.observe("unrelated"), null)
  queue.splice(0).forEach((run) => run())
  await flush()
  pill.receiveEvent(joins[0])
  assert.equal(queue.length, 0)
  assert.equal(pill.observe("unrelated"), null)
})

function render(controller: PanelController) {
  return renderPanel({
    ui: createFakeUi(), view: createFakeView(), width: 360, height: 760, placement: "side",
    requestedSessionID: session, state: controller.state(),
    actions: { openMember: (id) => controller.openMember(id) } as RenderActions,
  })
}

test("native home refreshes all nine member rows; new members open and filter their own join activity", async () => {
  const team = fixture()
  const panel = new PanelController({ source: createFixtureDataSource([team]) })
  await panel.openSession(session)
  assert.match(visibleText(render(panel)), /2 名成员/)
  team.snapshot = roster(9)
  team.events = joins
  joins.forEach((join) => panel.receiveEvent(join))
  await flush()
  const home = render(panel)
  const rows = findAll(home, ({ props }) => /^Agent [A-I]，/.test(props.label))
  assert.equal(rows.length, 9)
  assert.match(visibleText(home), /9 名成员/)
  assert.match(visibleText(home), /Agent I 加入了团队/)
  assert.doesNotMatch(visibleText(home), /member\.joined|\bt9\b/)
  rows[8].props.onPress()
  assert.equal(panel.state().selectedMemberID, "I")
  panel.openMemberActivity("I")
  const items = panel.state().view!.activity.items
  assert.deepEqual(items.map((item) => item.seq), [7])
  panel.toggleActivityItem(items[0].key)
  assert.match(visibleText(render(panel)), /加入后共有 9 名成员/)
  assert.match(visibleText(render(panel)), /查看任务 t9/)
})

test("a failed brief leaves the member on the roster but outside the online count until recovery", async () => {
  const team = fixture()
  const snapshot = roster(3)
  team.snapshot = snapshot
  const pill = new IndicatorController({ source: createFixtureDataSource([team]) })
  pill.observe(session)
  await flush()
  assert.equal(pill.observe(session)?.label, "3人 · 0/3")
  snapshot.members[2].status = "unavailable"
  snapshot.eventSeq = 3
  const failure = { teamID, at: 2, seq: 2, type: "brief.delivery_failed", memberID: "C", data: { error: "network" } }
  const unavailable = { teamID, at: 3, seq: 3, type: "member.unavailable", memberID: "C", data: { kind: "network" } }
  team.events = [joins[0], failure, unavailable]
  pill.receiveEvent(unavailable)
  const panel = new PanelController({ source: createFixtureDataSource([team]) })
  await panel.openSession(session)
  assert.equal(pill.observe(session)?.label, "2/3")
  assert.match(visibleText(render(panel)), /Agent C\n暂不可用/)
  assert.match(visibleText(render(panel)), /向 Agent C 发送团队简报失败：网络连接失败/)
  panel.openMember("C")
  assert.doesNotMatch(visibleText(render(panel)), /等待任务/)
  snapshot.members[2].status = "available"
  pill.receiveEvent({ teamID, at: 4, seq: 4, type: "member.recovered", memberID: "C" })
  await flush()
  assert.equal(pill.observe(session)?.label, "3人 · 0/3")
})

test("membership history preserves join counts, scopes duplicate sequences and describes failures safely", () => {
  const snapshot = normalizeSnapshot(roster(2))
  const events: PanelEvent[] = [
    joins[0],
    { teamID, at: 2, seq: 2, type: "member.spawn_failed", taskID: "t4", memberID: "D", data: { reason: "rate_limit" } },
    { teamID, at: 3, seq: 3, type: "member.limit_reached", data: { requested: 17, maxMembers: 16 } },
    { teamID, at: 4, seq: 4, type: "brief.delivery_failed", memberID: "A", data: { error: "network" } },
    { teamID, at: 5, seq: 5, type: "brief.delivery_failed", data: { error: "private host details" } },
  ]
  const sync = EventStreamSync.fromSnapshot(snapshot)
  for (const event of events) assert.equal(sync.receive(event).needsRefresh, false)
  const foreign = { ...joins[0], teamID: "foreign", data: { name: "other team" } }
  const items = buildActivityItems(snapshot, [foreign, ...events, joins[0]])
  assert.deepEqual(items.map((item) => item.tone), ["success", "danger", "warning", "danger", "danger"])
  const text = items.map((item) => activityPlainText(item, snapshot))
  assert.equal(text[0], "Agent C 加入了团队")
  assert.match(items[0].detail, /3 名成员/)
  assert.match(text[1], /扩员失败.*限流/)
  assert.match(text[2], /上限.*16 人/)
  assert.match(items[2].detail, /17 个名额.*任务已保留/)
  assert.match(text[3], /Agent A.*简报失败.*网络/)
  assert.doesNotMatch([...text, ...items.map((item) => item.detail)].join(" "), /private host|other team|undefined|NaN/)
})
