import assert from "node:assert/strict"
import { test } from "node:test"

import { FakeOpenCode } from "./fake-opencode.ts"

const goal = { objective: "Edit", acceptance: ["Reviewed"] }
const tasks = [{ title: "Format" }]

test("team_create rejects mixed modes and retains the management permission for append and finish", async (t) => {
  const host = new FakeOpenCode()
  const handle = await host.install()
  t.after(() => handle.dispose())
  const manager = host.createUserSession()
  const create = (input: unknown) => host.callTool("team_create", manager.id, input)
  const teamID = "team_existing"
  for (const input of [
    {}, { tasks }, { teamID }, { teamID, tasks, finish: true }, { ...goal, finish: true },
    { ...goal, teamID, tasks }, { teamID, tasks, ongoing: true }, { teamID, tasks, handoverFrom: "old" },
    { teamID, finish: true, maxMessages: 8 }, { teamID, tasks, memberTokenBudget: 500 },
  ]) {
    const { output } = await create(input)
    assert.equal(output.error?.code, "invalid_input", JSON.stringify(input))
  }
  for (const input of [
    { teamID: " ", tasks }, { teamID, finish: false }, { teamID, tasks: [{ title: "x", owner: "A" }] },
    { teamID, tasks, sessionID: "spoofed" }, { ...goal, handoverFrom: " " }, { ...goal, ongoing: "true" },
  ]) {
    await assert.rejects(create(input), /invalid tool input/)
  }
  host.denyActions.add("harmes_team_manage")
  for (const input of [{ teamID, tasks }, { teamID, finish: true }]) {
    const { output } = await create(input)
    assert.equal(output.error.code, "permission_denied")
  }
  assert.equal(host.createInputs.length, 0)
})

test("team_observe empty delta keeps ownership and distinguishes unchanged tasks from an empty board", async (t) => {
  const host = new FakeOpenCode()
  const handle = await host.install()
  t.after(() => handle.dispose())
  const manager = host.createUserSession()
  const created = await host.callTool("team_create", manager.id, { ...goal, tasks })
  const member = created.output.members[0].sessionID
  await host.callTool("team_claim", member, { task: "t1" })
  const first = await host.callTool("team_observe", member)
  const afterEventSeq = first.output.view.cursor.eventSeq
  assert.ok(first.content?.includes(`afterEventSeq=${afterEventSeq}`))
  const delta = await host.callTool("team_observe", member, { afterEventSeq })
  assert.deepEqual(delta.output.view.tasks, [])
  assert.match(delta.content!, /Tasks: no changes/)
  assert.match(delta.content!, /You currently own t1/)
  assert.doesNotMatch(delta.content!, /team_create_task/)
})

test("ongoing team guidance follows the round from creation to peer verification", async (t) => {
  const host = new FakeOpenCode()
  const handle = await host.install()
  t.after(() => handle.dispose())
  const manager = host.createUserSession()
  const created = await host.callTool("team_create", manager.id, { ...goal, tasks, ongoing: true })
  assert.equal(created.output.ongoing, true)
  assert.match(created.content!, /team_create .*finish:true/)
  const { teamID, members: [a, b] } = created.output
  const dm = await host.callTool("team_message", a.sessionID, { to: "B", text: "private note" })
  assert.equal(dm.output.ok, true)
  await host.callTool("team_claim", a.sessionID, { task: "t1" })
  await host.callTool("team_complete", a.sessionID, { task: "t1", summary: "Formatted" })
  const verified = await host.callTool("team_verify", b.sessionID, { task: "t1", evidence: "format check passed" })
  assert.match(verified.content!, /wait for the manager/)
  const list = await host.callTool("team_list", manager.id)
  assert.match(list.content!, /待管理器确认.*finish:true/)
  const status = await host.callTool("team_status", manager.id, { teamID })
  assert.match(status.content!, /Awaiting manager.*team_create .*finish:true/)
  assert.doesNotMatch(JSON.stringify(status), /private note/)
})
