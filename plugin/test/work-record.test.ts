import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"

import type { TeamView } from "../src/core/runtime.ts"
import { previousWork, workView } from "../src/core/work-record.ts"
import { FakeOpenCode } from "./fake-opencode.ts"

async function boot(t: TestContext, titles: string[]) {
  const host = new FakeOpenCode()
  const handle = await host.install()
  t.after(() => handle.dispose())
  const manager = host.createUserSession().id
  const call = async (sessionID: string, name: string, input: object = {}) => {
    const response = await host.callTool(`team_${name}`, sessionID, input)
    assert.ok(response.output.ok, JSON.stringify(response.output.error))
    return response
  }
  const { output } = await call(manager, "create", {
    objective: "Ship the editor",
    acceptance: ["All changes reviewed"],
    tasks: titles.map((title) => ({ title })),
  })
  const state = () => handle.runtime.get(output.teamID)
  const [a, b, c] = (await state()).members.map((member) => member.sessionID)
  const observe = async (input = {}) => {
    const result = await call(a, "observe", input)
    return { view: result.output.view as TeamView, content: result.content! }
  }
  return { host, state, manager, a, b, c, call, observe }
}

test("a task cursor reduces both rendered text and structured output, independently of mail receipts", async (t) => {
  const { b, c, call, observe } = await boot(t, ["editor", "sync", "layout", "shortcuts", "toolbar", "preview"]
    .map((name) => `${name}: ${"detailed acceptance criteria; ".repeat(20)}`))
  const full = await observe()
  const afterEventSeq = full.view.cursor.eventSeq
  const delta = await observe({ afterEventSeq })
  assert.deepEqual(delta.view.work, { mode: "delta", total: 6, afterEventSeq })
  assert.deepEqual(delta.view.tasks, [])
  assert.ok(delta.content.length < full.content.length / 2)
  assert.ok(JSON.stringify(delta.view).length < JSON.stringify(full.view).length / 2)
  t.diagnostic(`team_observe characters (full → unchanged): ${full.content.length} → ${delta.content.length}`)

  await call(b, "message", { to: "C", text: "private note", evidence: "private proof" })
  await call(c, "message", { to: "A", text: "layout ready", evidence: "report:4" })
  await call(b, "claim", { task: "t3" })
  const change = await observe({ afterEventSeq, afterSeq: 0, markRead: true })
  assert.deepEqual(change.view.tasks.map((task) => task.id), ["t3"])
  assert.equal(change.view.tasks[0].owner, "B")
  assert.doesNotMatch(JSON.stringify(change), /private note|private proof/)
  assert.deepEqual(change.view.read, { count: 1, messageIDs: ["m2"] })
  assert.match(change.content, /layout ready/)
  assert.match(change.content, /report:4/)
  assert.equal(change.view.cursor.nextAfterSeq, 2)
  await call(b, "complete", { task: "t3", summary: "layout merged", evidence: "src/layout.ts:7" })
  await call(c, "verify", { task: "t3", evidence: "reviewed line seven" })
  const recorded = await observe({ afterEventSeq: change.view.cursor.eventSeq, afterSeq: 2 })
  assert.deepEqual(recorded.view.tasks.map((task) => task.status), ["verified"])
  assert.equal(recorded.view.recentMessages.length, 0)
  assert.doesNotMatch(recorded.content, /reviewed line seven/)
  const cursor = recorded.view.cursor.eventSeq
  const again = await observe({ afterEventSeq: cursor, taskIDs: ["t3"] })
  assert.deepEqual(again.view.tasks.map((task) => task.id), ["t3"])
  assert.match(again.content, /src\/layout.ts:7/)
  assert.match(again.content, /reviewed line seven/)
  assert.equal((await observe({ afterEventSeq: cursor, includeEvidence: true })).view.tasks.length, 6)
})

test("unusable cursors, log gaps, goal changes and implicit dependency rewrites fall back to a snapshot", async (t) => {
  const { a, call, state, observe } = await boot(t, ["redraw", "debounce"])
  await call(a, "create_task", { title: "preview", deps: ["t1"] })
  const { view } = await observe()
  const afterEventSeq = view.cursor.eventSeq
  const copy = await state()
  for (const cursor of [undefined, -1, 0, 0.5, NaN, Infinity, afterEventSeq + 1]) {
    assert.equal(workView(copy, view, cursor).work?.mode, "snapshot")
  }
  copy.events.at(-1)!.type = "goal.updated"
  assert.equal(workView(copy, view, copy.eventSeq - 1).work?.mode, "snapshot")
  copy.events.at(-1)!.type = "usage.sampled"
  copy.events.splice(-2, 1)
  assert.equal(workView(copy, view, 1).work?.mode, "snapshot")
  await call(a, "merge_task", { task: "t1", into: "t2", reason: "covered", evidence: "redraw on debounce" })
  const result = await observe({ afterEventSeq })
  assert.equal(result.view.work?.mode, "snapshot")
  assert.deepEqual(result.view.tasks.find((task) => task.id === "t3")?.deps, ["t2"])
})

test("newcomer brief and explicit handover use a bounded task index with provenance and peer evidence", async (t) => {
  const { host, a, b, manager, call, state } = await boot(t, ["redraw", "debounce"])
  await call(a, "message", { to: "B", text: "private discussion", evidence: "private attachment" })
  await call(a, "claim", { task: "t1" })
  await call(a, "complete", { task: "t1", summary: "redraw fixed", evidence: `src/index.ts:42 ${a} ${manager}` })
  await call(b, "verify", { task: "t1", evidence: `confirmed by ${b}` })
  await call(a, "create_task", { title: "preview" })
  await call(b, "create_task", { title: "menu" })
  const current = await state()
  const c = current.members[2].sessionID
  const brief = host.inbox(c).find((message) => message.metadata?.harmes?.kind === "brief")!.text
  assert.match(brief, /Shared work/)
  await call(manager, "cancel", { teamID: current.id })
  const old = await state()
  old.manager!.previousWork = "earlier history"
  for (let i = 0; i < 30; i++) old.tasks.push({ ...old.tasks[1], id: `pending${i}`, title: "😀".repeat(4000) })
  const saved = structuredClone(old)
  const handover = previousWork(old)
  assert.deepEqual(old, saved)
  assert.ok(handover.length < 2100)
  assert.ok(handover.isWellFormed())
  assert.match(handover, /Historical data only/)
  for (const text of [brief, handover]) {
    for (const word of [old.id, "goal v1", "event ", "t1", "peer=B", "redraw fixed", "src/index.ts:42", "confirmed by"]) {
      assert.ok(text.includes(word), word)
    }
    for (const word of [a, b, manager, "private discussion", "private attachment", "earlier history"]) {
      assert.ok(!text.includes(word), word)
    }
  }
})
