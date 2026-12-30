import assert from "node:assert/strict"
import test from "node:test"
import { getFixture } from "../gui/fixtures.ts"
import { createFixtureDataSource } from "../gui/model.ts"
import { PanelController } from "../gui/state/controller.ts"
import { renderPanel } from "../gui/views/panel.ts"
import type { RenderActions } from "../gui/views/types.ts"
import { createFakeUi, createFakeView, findAll, visibleText, type FakeNode } from "./fake-ui.ts"

async function narrowPanel(dark: boolean) {
  const fixture = getFixture("receipts")!
  const controller = new PanelController({ source: createFixtureDataSource([fixture]), demo: true })
  await controller.openSession(fixture.viewerSessionID)
  const actions = {
    openActivityItem: (key) => controller.openActivityItem(key),
    openTask: (id) => controller.openTask(id),
    selectTask: (id) => controller.selectTask(id),
    closeTaskDetail: () => controller.closeTaskDetail(),
    back: () => controller.back(),
  } as RenderActions
  const render = () => renderPanel({
    ui: createFakeUi(), view: createFakeView({ dark }), width: 320, height: 760, placement: "mobile",
    requestedSessionID: fixture.viewerSessionID, state: controller.state(), actions,
  }) as unknown as FakeNode
  function press(label: RegExp) {
    const matches = findAll(render(), node => node.props.onPress && label.test(node.props.label ?? ""))
    assert.equal(matches.length, 1, `expected one button matching ${label}`)
    matches[0].props.onPress()
  }
  return { controller, press, render }
}

for (const dark of [false, true]) {
  test(`320px ${dark ? "dark" : "light"}: back and Escape restore the linked broadcast, then C's inbox`, async () => {
    const { controller, press, render } = await narrowPanel(dark)
    controller.openMember("C")
    for (const back of [() => press(/^返回$/), () => render().props.onKey({ keyName: "Escape" })]) {
      press(/^查看消息全文：.*请复核中文文件名/)
      const key = controller.state().expandedActivityKey
      assert.ok(key)
      assert.match(visibleText(render()), /最后附上导入结果截图。/)
      press(/^查看任务 t3：/)
      assert.match(visibleText(render()), /任务编号 t3/)
      back()
      assert.equal(controller.state().screen, "activity")
      assert.equal(controller.state().expandedActivityKey, key)
      assert.match(visibleText(render()), /最后附上导入结果截图。/)
      back()
      assert.equal(controller.state().screen, "member")
      assert.equal(controller.state().selectedMemberID, "C")
      assert.match(visibleText(render()), /正在核对中文文件名/)
    }
  })
}

test("320px: back from a task selected in the list restores the list before home", async () => {
  const { controller, press, render } = await narrowPanel(false)
  controller.openTasks()
  press(/^任务：复核中文文件名，/)
  assert.match(visibleText(render()), /任务编号 t3/)
  press(/^返回$/)
  assert.equal(controller.state().screen, "tasks")
  assert.equal(controller.state().taskDetailOpen, false)
  assert.equal(controller.state().selectedTaskID, "t3")
  assert.doesNotMatch(visibleText(render()), /任务编号 t3/)
  press(/^返回$/)
  assert.equal(controller.state().screen, "home")
})
