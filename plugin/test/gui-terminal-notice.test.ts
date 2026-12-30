import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { getFixture } from "../gui/fixtures.ts"
import { createFixtureDataSource, normalizeSnapshot, type PanelFixture } from "../gui/model.ts"
import { PanelController } from "../gui/state/controller.ts"
import { renderPanel } from "../gui/views/panel.ts"
import type { RenderActions } from "../gui/views/types.ts"
import { createFakeUi, createFakeView, findAll, visibleText } from "./fake-ui.ts"

function render(panel: PanelController) {
  const state = panel.state()
  const root = renderPanel({
    ui: createFakeUi(), view: createFakeView(), width: 360, height: 760, placement: "side",
    requestedSessionID: state.sessionID, state, actions: {} as RenderActions,
  })
  return { alerts: findAll(root, node => node.props.role === "alert").length, text: visibleText(root) }
}

function update(team: PanelFixture, status: string) {
  team.snapshot = { ...normalizeSnapshot(team.snapshot), status }
}

test("terminal history: opening, switching, refreshing and reconnecting stay silent, even for unseen teams", async () => {
  const teams = [getFixture("duplicate-terminal")!, getFixture("freetier")!]
  const panel = new PanelController({
    source: createFixtureDataSource(teams),
    notify: () => assert.fail("a history read is not a transition"),
    onNoticeKeys: () => assert.fail("history must not write new notification keys"),
  })
  await panel.openSession(teams[0].viewerSessionID)
  for (const team of teams) {
    await panel.switchTeam(team.teamID!)
    await panel.refresh()
    await panel.resync()
    assert.equal(panel.state().teamID, team.teamID)
    assert.equal(render(panel).alerts, 0)
    assert.match(render(panel).text, /团队执行/)
    assert.ok(panel.copySummaryText())
  }
})

test("live terminal: one inline announcement expires after two seconds; status, copy and dedupe survive", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const team = structuredClone(getFixture("normal")!)
  const source = createFixtureDataSource([team])
  const saved: string[][] = []
  const panel = new PanelController({ source, onNoticeKeys: keys => saved.push(keys) })
  await panel.openSession(team.viewerSessionID)
  update(team, "finalizing")
  await panel.refreshSnapshot()
  assert.equal(render(panel).alerts, 0)
  update(team, "completed")
  await panel.refreshSnapshot()
  assert.equal(render(panel).alerts, 1)
  const summary = panel.copySummaryText()
  t.mock.timers.tick(1500)
  await panel.refreshSnapshot()
  assert.equal(render(panel).alerts, 1)
  const revision = panel.revision_
  t.mock.timers.tick(500)
  assert.ok(panel.revision_ > revision, "expiry invalidates the memoized panel")
  assert.equal(render(panel).alerts, 0, "duplicate snapshot cannot restart the timer")
  assert.match(render(panel).text, /团队执行/)
  assert.ok(summary)
  assert.equal(panel.copySummaryText(), summary)
  assert.deepEqual(saved, [[`${team.teamID}:terminal:completed`]])
  panel.release()

  update(team, "running")
  const reopened = new PanelController({ source, initialNoticeKeys: saved[0] })
  await reopened.openSession(team.viewerSessionID)
  update(team, "completed")
  await reopened.refreshSnapshot()
  assert.equal(render(reopened).alerts, 0, "persisted transition remains deduplicated")
})

test("an expiry callback already queued before switch or release cannot touch a later panel", async t => {
  const teams = [structuredClone(getFixture("normal")!), structuredClone(getFixture("freetier")!)]
  const callbacks: (() => void)[] = []
  const cleared: number[] = []
  t.mock.method(globalThis, "setTimeout", (callback: () => void) => callbacks.push(callback))
  t.mock.method(globalThis, "clearTimeout", (id: number) => cleared.push(id))
  for (const team of teams) update(team, "running")
  const panel = new PanelController({ source: createFixtureDataSource(teams) })
  await panel.openSession(teams[0].viewerSessionID)
  for (const team of teams) {
    await panel.switchTeam(team.teamID!)
    assert.equal(panel.state().notice, null)
    update(team, "failed")
    await panel.refreshSnapshot()
    assert.equal(panel.state().notice?.teamID, team.teamID)
  }
  assert.deepEqual(cleared, [1])
  callbacks[0]()
  assert.equal(panel.state().notice?.teamID, teams[1].teamID)
  panel.release()
  assert.deepEqual(cleared, [1, 2])
  const revision = panel.revision_
  callbacks[1]()
  assert.equal(panel.revision_, revision)
  assert.equal(panel.state().notice, null)
})

test("window wiring: only explicit task publication and copy actions use global feedback", () => {
  const init = readFileSync(new URL("../gui/init.ts", import.meta.url), "utf8")
  const copy = init.indexOf("copySummary: () =>")
  assert.ok(copy > 0)
  const report = init.indexOf("report: (success, title, description) =>")
  const controller = init.indexOf("const controller = new PanelController")
  assert.ok(report >= 0 && report < controller && controller < copy)
  assert.doesNotMatch(init.slice(0, report) + init.slice(controller, copy), /Toast\./)
  assert.deepEqual(init.slice(report, controller).match(/Toast\.\w+/g), ["Toast.Info", "Toast.Error"])
  assert.deepEqual(init.slice(copy).match(/Toast\.\w+/g), ["Toast.Info", "Toast.Error"])
  assert.match(init.slice(copy), /System\.CopyText\(text\)[\s\S]*Toast\.Info\("已复制脱敏摘要"[\s\S]*Toast\.Error\("复制失败"/)
})
