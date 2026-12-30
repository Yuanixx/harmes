import assert from "node:assert/strict"
import { test } from "node:test"
import { FakeOpenCode } from "./fake-opencode.ts"

test("panel history keeps old sends and differentiates real delivery, tool return and acknowledgement", async (t) => {
  const host = new FakeOpenCode()
  const handle = await host.install({ noticeCoalesceMs: 1000 })
  t.after(() => handle.dispose())
  const manager = host.createUserSession().id
  const { runtime } = handle
  const { teamID, members } = (await host.callTool("team_create", manager, {
    objective: "核对共享简报", acceptance: ["逐人核对"], ongoing: true, members: 3, maxMessages: 200,
    tasks: [{ title: "更新文档" }, { title: "调整页面" }, { title: "核对消息" }],
  })).output
  const [a, b, c] = members.map((m: { sessionID: string }) => m.sessionID)
  const snapshot = async (sessionID: string) => (await runtime.panelSnapshot(sessionID, teamID)).snapshot
  const start = await snapshot(manager)
  assert.equal(start.canAddTask, true)
  assert.deepEqual(start.tasks.map((task) => task.createdBy), ["manager", "manager", "manager"])
  for (const member of start.members) {
    assert.deepEqual(member.inbox?.map((entry) => [entry.kind, entry.ok]), [["brief", true], ["notice", true]])
    assert.match(member.inbox![0].text, /核对共享简报/)
    assert.match(member.inbox![1].text, /更新文档[\s\S]*调整页面/)
    assert.deepEqual(member.inbox![1].taskIDs, ["t1", "t2", "t3"])
    assert.doesNotMatch(JSON.stringify(member.inbox), /team_claim|team_observe|Harmes ·/)
  }
  assert.equal((await snapshot(a)).canAddTask, false)
  await host.callTool("team_message", a, { to: "B", text: "私下说明", refs: ["私下引用"] })
  await host.callTool("team_broadcast", a, { text: "早期公开消息" })
  await host.callTool("team_observe", b, {})
  await host.callTool("team_observe", c, { markRead: true })
  for (let i = 0; i < 52; i++) {
    await host.callTool("team_broadcast", a, { text: `消息 ${i}` })
  }
  const before = await runtime.get(teamID)
  const publicMail = (await snapshot(manager)).recentMessages
  assert.equal(publicMail.length, 53)
  assert.equal(publicMail[0].text, "早期公开消息")
  assert.deepEqual(publicMail[0].readBy, ["C"])
  assert.ok(publicMail[0].observedBy.includes("B"))
  for (const session of [a, b]) assert.equal((await snapshot(session)).recentMessages[0].text, "私下说明")
  for (const session of [manager, c]) {
    assert.doesNotMatch(JSON.stringify(await snapshot(session)), /私下/)
    assert.doesNotMatch(JSON.stringify(await runtime.panelEvents(session, teamID)), /私下/)
  }
  assert.doesNotMatch(JSON.stringify(host.events()), /私下/)
  assert.deepEqual(await runtime.get(teamID), before)
  await runtime.managerAddTasks(teamID, manager, [{ title: "后续更新" }])
  assert.doesNotMatch(JSON.stringify((await snapshot(manager)).members[1].inbox), /后续更新/)
  host.failDeliveries.set(b, 1)
  await runtime.flushNotices(teamID)
  const delivery = (await snapshot(manager)).members[1].inbox!.at(-1)!
  assert.equal(delivery.ok, false)
  assert.match(delivery.text, /后续更新/)
})
