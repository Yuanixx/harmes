/**
 * Interaction tests for the simplified panel:
 *  - selection-preserving filter helper (adapted from Orca)
 *  - back-stack navigation and narrow detail Esc priority (detail before back/notice)
 *  - filter-excluded targets stay visible with a restore path
 *  - activity member filter covering sent/received messages, per-recipient state, broadcast dedupe
 *  - terminal notice dedupe, team-switch cleanup, goal/delivery details in the team info screen
 */

import test from "node:test"
import assert from "node:assert/strict"
import { buildActivity, buildActivityItems, createFixtureDataSource } from "../gui/model.ts"
import type { PanelFixture } from "../gui/model.ts"
import { getFixture } from "../gui/fixtures.ts"
import { filterKeepingSelected } from "../gui/scope.ts"
import { PanelController } from "../gui/state/controller.ts"
import type { RenderActions, RenderContext } from "../gui/views/types.ts"
import { renderPanel } from "../gui/views/panel.ts"
import { createFakeUi, createFakeView, findAll, visibleText } from "./fake-ui.ts"

interface Harness {
  controller: PanelController
  calls: string[]
  render: (width: number) => { node: any; text: string }
}

async function open(
  fixtures: PanelFixture | PanelFixture[],
  options: { session?: string; initialNoticeKeys?: string[] } = {},
): Promise<Harness> {
  const list = Array.isArray(fixtures) ? fixtures : [fixtures]
  const source = createFixtureDataSource(list)
  const calls: string[] = []
  const actions = new Proxy({} as RenderActions, {
    get: (_target, key) => (...args: unknown[]) => {
      calls.push(`${String(key)}${args.length > 0 ? `:${args.map((arg) => (typeof arg === "object" && arg ? JSON.stringify(arg) : String(arg))).join(",")}` : ""}`)
    },
  })
  const controller = new PanelController({
    source,
    demo: true,
    now: () => 1_800_000_000_000,
    ...(options.initialNoticeKeys ? { initialNoticeKeys: options.initialNoticeKeys } : {}),
  })
  await controller.openSession(options.session ?? list[0].viewerSessionID ?? "")
  return {
    controller,
    calls,
    render: (width: number) => {
      const ctx: RenderContext = {
        ui: createFakeUi(),
        view: createFakeView(),
        width,
        height: 760,
        placement: width < 480 ? "mobile" : "side",
        requestedSessionID: controller.state().sessionID,
        state: controller.state(),
        actions,
      }
      const node = renderPanel(ctx)
      return { node, text: visibleText(node) }
    },
  }
}

test("scope: filterKeepingSelected keeps the selected item visible under an excluding filter", () => {
  const items = [
    { id: "a", ok: true },
    { id: "b", ok: false },
    { id: "c", ok: true },
  ]
  const all = filterKeepingSelected(items, () => true, (item) => item.id, "b")
  assert.equal(all.visible, items, "input identity is preserved when nothing is hidden")
  assert.equal(all.matching, items)
  assert.equal(all.hiddenCount, 0)
  assert.equal(all.keptHidden, false)

  const exempt = filterKeepingSelected(items, (item) => item.ok, (item) => item.id, "b")
  assert.deepEqual(exempt.visible.map((item) => item.id), ["a", "b", "c"])
  assert.deepEqual(exempt.matching.map((item) => item.id), ["a", "c"])
  assert.equal(exempt.hiddenCount, 1)
  assert.equal(exempt.keptHidden, true)

  const strict = filterKeepingSelected(items, (item) => item.ok, (item) => item.id, "missing")
  assert.deepEqual(strict.visible.map((item) => item.id), ["a", "c"])
  assert.equal(strict.keptHidden, false)
})

test("keyboard: Esc closes a narrow task detail before going back or dismissing the notice", async () => {
  const view = await open(getFixture("freetier")!)
  view.controller.openTasks()
  view.controller.openTask("t1")
  const key1 = view.render(420).node.props.onKey as (ev: { keyName: string }) => void
  key1({ keyName: "Escape" })
  assert.deepEqual(view.calls, ["closeTaskDetail"], "narrow detail closes first")

  // Wide layout keeps list + detail side by side, so Esc goes back directly.
  view.calls.length = 0
  const keyWide = view.render(1000).node.props.onKey as (ev: { keyName: string }) => void
  keyWide({ keyName: "Escape" })
  assert.deepEqual(view.calls, ["back"])

  // On a non-home screen Esc goes back; on home it dismisses the terminal notice.
  view.controller.closeTaskDetail()
  view.controller.back()
  assert.equal(view.controller.state().screen, "home")
  view.controller.openResources()
  view.calls.length = 0
  const key2 = view.render(420).node.props.onKey as (ev: { keyName: string }) => void
  key2({ keyName: "Escape" })
  assert.deepEqual(view.calls, ["back"], "drilldown screen goes back")

  view.controller.goHome()
  view.calls.length = 0
  const key3 = view.render(420).node.props.onKey as (ev: { keyName: string }) => void
  key3({ keyName: "Escape" })
  assert.deepEqual(view.calls, ["dismissNotice"], "home dismisses the terminal notice")
  key3({ keyName: "r" })
  assert.ok(view.calls.includes("refresh"))
})

test("selection context: detail close keeps selection, filter-excluded targets stay visible with a restore path", async () => {
  const view = await open(getFixture("freetier")!)
  view.controller.openTasks()
  view.controller.selectTask("t1")
  assert.equal(view.controller.state().selectedTaskID, "t1")
  assert.equal(view.controller.state().taskDetailOpen, true)
  view.controller.closeTaskDetail()
  assert.equal(view.controller.state().selectedTaskID, "t1", "back keeps the selection for the list highlight")
  assert.equal(view.controller.state().taskDetailOpen, false)

  // Filters that exclude t5 (owner B is not A, status is not open) + jumping to t5 via overlap.
  view.controller.setTaskOwnerFilter("A")
  view.controller.setTaskStatusFilter("open")
  view.controller.selectTask("t5")
  const text = view.render(1000).text
  assert.match(text, /当前筛选未显示该任务/)
  assert.match(text, /清除筛选/)
  assert.match(text, /任务编号 t5/)
  assert.match(text, /实现 harmes-todo CLI/)

  view.controller.clearTaskFilters()
  const state = view.controller.state()
  assert.equal(state.taskOwnerFilter, "all")
  assert.equal(state.taskStatusFilter, "all")
  assert.equal(state.taskHintsOnly, false)
  assert.doesNotMatch(view.render(1000).text, /当前筛选未显示该任务/)

  // Cross-screen jumps share the selection context and keep a back stack.
  view.controller.openTask("t2")
  assert.equal(view.controller.state().screen, "tasks")
  assert.equal(view.controller.state().selectedTaskID, "t2")
  assert.equal(view.controller.state().taskDetailOpen, true)
  view.controller.openMemberActivity("B")
  assert.equal(view.controller.state().screen, "activity")
  assert.equal(view.controller.state().activityMember, "B")
  const activityText = view.render(620).text
  assert.match(activityText, /显示 \d+ \/ 全部 \d+ 条/)
  assert.match(activityText, /清除筛选/)
  view.controller.clearActivityFilters()
  assert.equal(view.controller.state().activityMember, "all")
  assert.equal(view.controller.state().activityTaskID, null)
  view.controller.back()
  assert.equal(view.controller.state().screen, "tasks")
})

test("activity: member filter covers sent and received messages, per-recipient state and broadcast dedupe", () => {
  const normal = getFixture("normal")!
  const all = buildActivity(normal.snapshot!, normal.events!)
  const m1 = all.items.find((item) => item.messageID === "m1")!
  assert.deepEqual(m1.message!.recipients.map(({memberID, delivery, read}) => ({memberID, delivery, read})), [
    { memberID: "B", delivery: "ok", read: true },
    { memberID: "C", delivery: "ok", read: false },
  ])
  const forC = buildActivity(normal.snapshot!, normal.events!, { memberID: "C" })
  assert.ok(forC.items.some((item) => item.messageID === "m1"), "C received the broadcast")
  assert.ok(forC.items.some((item) => item.messageID === "m2"), "C received the handoff")
  const forA = buildActivity(normal.snapshot!, normal.events!, { memberID: "A" })
  assert.ok(forA.items.some((item) => item.messageID === "m1"), "A sent the broadcast")
  assert.ok(!forA.items.some((item) => item.messageID === "m2"), "A did not participate in m2")

  // A broadcast referenced by two events with the same message id renders once.
  const dupEvents = [
    ...normal.events,
    {
      teamID: "team_demo_normal",
      seq: 999,
      at: normal.snapshot!.createdAt + 99_999,
      type: "message",
      memberID: "A",
      messageID: "m1",
      data: { from: "A", to: ["B", "C"], performative: "broadcast", refs: [] },
    },
  ]
  const deduped = buildActivityItems(normal.snapshot!, dupEvents)
  assert.equal(deduped.filter((item) => item.type === "message" && item.messageID === "m1").length, 1)
  assert.ok(!deduped.some((item) => item.type === "message.read"))
  assert.deepEqual(deduped.find((item) => item.messageID === "m1")!.message!.read.readBy, ["B"])
})

test("terminal notice: one slim alert while fresh, none after dismiss, status and numbers stay visible", async () => {
  const view = await open(getFixture("freetier")!)
  const first = view.render(420).node
  assert.equal(findAll(first, (candidate) => candidate.props.role === "alert").length, 1)
  const firstText = visibleText(first)
  assert.match(firstText, /3 名成员 · 已结束 · 用时 19\.9 秒 · 只读\n关闭/)
  assert.match(firstText, /交付验收\n尚无记录\n团队执行\n预算耗尽/)
  assert.doesNotMatch(firstText, /reward\s*0/)

  view.controller.dismissNotice()
  const second = view.render(420).node
  assert.equal(findAll(second, (candidate) => candidate.props.role === "alert").length, 0)
  const secondText = visibleText(second)
  assert.doesNotMatch(secondText, /关闭/)
  assert.match(secondText, /3 名成员 · 已结束 · 用时 19\.9 秒 · 只读/)
  assert.match(secondText, /团队执行\n预算耗尽/)
  assert.match(secondText, /Token 预算\n含缓存读取\n200,308\n\/ 200,000\n超出 0\.2%/)
  assert.equal(view.controller.state().notice, null)

  // A previously dismissed terminal key suppresses the alert on a fresh load.
  const restored = await open(getFixture("freetier")!, { initialNoticeKeys: ["team_demo_freetier:terminal:budget_exhausted"] })
  assert.equal(findAll(restored.render(420).node, (candidate) => candidate.props.role === "alert").length, 0)
  assert.match(restored.render(420).text, /团队执行\n预算耗尽/)
})

test("team info: goal, criteria, manager and delivery details live in the drilldown screen", async () => {
  const view = await open(getFixture("normal")!)
  view.controller.openGoal()
  const text = view.render(420).text
  assert.match(text, /构建可复用的 Markdown 解析库/)
  assert.match(text, /解析常见行内语法/)
  assert.match(text, /错误输入有清晰提示/)
  assert.match(text, /零第三方依赖/)
  assert.match(text, /管理者会话/)
  assert.match(text, /管理器模型\ndemo\/demo-model/)
  assert.match(text, /查看与展开不会改变团队状态，也不会替成员标记已读/)
  assert.match(text, /仅持续团队的管理器可确认新增任务/)
  assert.match(text, /未连接真实团队（离线夹具）/)

  const duplicate = await open(getFixture("duplicate-terminal")!)
  assert.equal(findAll(duplicate.render(420).node, (candidate) => candidate.props.role === "alert").length, 1)
  duplicate.controller.openGoal()
  const deliveryText = duplicate.render(420).text
  assert.match(deliveryText, /历史送达事件\n3 条/)
  assert.match(deliveryText, /幂等键\ndemo:result-delivery:team_demo_duplicate|harmes-result-/)
})

test("team switch clears route stack, selection, filters and expanded state for the new team", async () => {
  const normal = getFixture("normal")!
  const legacy = getFixture("legacy-minimal")!
  const view = await open([normal, legacy])
  assert.equal(view.controller.state().teamID, "team_demo_normal")
  view.controller.openMember("A")
  view.controller.openTasks()
  view.controller.openTask("t1")
  view.controller.setTaskOwnerFilter("A")
  view.controller.setTaskStatusFilter("claimed")
  view.controller.setActivityMember("A")
  view.controller.toggleDependencyGraph()
  view.controller.toggleUsageSamples()
  view.controller.toggleActivityItem("task:1")
  view.controller.toggleObjective()
  assert.equal(view.controller.state().objectiveExpanded, true)
  view.controller.openResources()
  view.controller.openAnalysis()
  assert.equal(view.controller.state().screen, "analysis")

  await view.controller.switchTeam("team_demo_legacy")
  const state = view.controller.state()
  assert.equal(state.teamID, "team_demo_legacy")
  assert.equal(state.screen, "home")
  assert.deepEqual(state.stack, [])
  assert.equal(state.selectedTaskID, null)
  assert.equal(state.taskDetailOpen, false)
  assert.equal(state.selectedMemberID, null)
  assert.equal(state.expandedActivityKey, null)
  assert.equal(state.objectiveExpanded, false)
  assert.equal(state.taskOwnerFilter, "all")
  assert.equal(state.taskStatusFilter, "all")
  assert.equal(state.taskHintsOnly, false)
  assert.equal(state.showDependencyGraph, false)
  assert.equal(state.activityMember, "all")
  assert.equal(state.activityKind, "all")
  assert.equal(state.activityTaskID, null)
  assert.equal(state.showUsageSamples, false)
  assert.equal(state.notice, null)
})

test("analysis screen: reachable from home in terminal and running states, keeps the back stack", async () => {
  const terminal = await open(getFixture("freetier")!)
  const home = terminal.render(420).node
  const analysisLink = findAll(home, (node: any) => node.props?.label === "运行分析" && typeof node.props?.onPress === "function")
  assert.equal(analysisLink.length, 1)
  analysisLink[0].props.onPress()
  assert.ok(terminal.calls.includes("openAnalysis"))
  terminal.controller.openAnalysis()
  assert.equal(terminal.controller.state().screen, "analysis")
  assert.equal(terminal.controller.state().stack.at(-1), "home")
  const text = terminal.render(360).text
  assert.match(text, /运行分析/)
  assert.match(text, /总量/)
  assert.match(text, /执行阶段/)
  assert.match(text, /不可获得/)
  terminal.controller.back()
  assert.equal(terminal.controller.state().screen, "home")

  const running = await open(getFixture("normal")!)
  running.controller.openAnalysis()
  assert.equal(running.controller.state().screen, "analysis")
  const runningText = running.render(360).text
  assert.match(runningText, /运行中/)
  assert.match(runningText, /总量/)
  assert.match(runningText, /按成员汇总/)
})
