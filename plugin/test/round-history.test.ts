import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"

import { FakeOpenCode } from "./fake-opencode.ts"

const closure = { reason: "duplicate", evidence: "covered by the same patch" }

async function verifiedRound(t: TestContext) {
  const host = new FakeOpenCode()
  const handle = await host.install()
  t.after(() => handle.dispose())
  const manager = host.createUserSession().id
  const tool = async (session: string, name: string, input: object, error?: string) => {
    const { output } = await host.callTool(`team_${name}`, session, input)
    assert.equal(output.ok, !error, `${name}: ${JSON.stringify(output.error)}`)
    if (error) assert.equal(output.error.code, error, name)
    return output
  }
  const { teamID, members } = await tool(manager, "create", {
    ongoing: true,
    objective: "Update the viewer",
    acceptance: ["Changes checked by a peer"],
    tasks: [{ title: "Menu" }, { title: "Toolbar" }],
  })
  const a = members[0].sessionID
  const b = members[1].sessionID
  const review = async (task: string) => {
    await tool(a, "claim", { task })
    await tool(a, "complete", { task, summary: `Changed ${task}`, evidence: `patch ${task}` })
    await tool(b, "verify", { task, evidence: `Checked ${task}` })
  }
  const state = () => handle.runtime.get(teamID)
  await tool(a, "lock_file", { path: "notes.md" })
  await review("t1")
  await review("t2")
  const first = await state()
  assert.ok(first.manager?.awaitingManagerSince)
  return { a, tool, state, first, review, manage: (input: object) => tool(manager, "create", { teamID, ...input }) }
}

test("waiting preserves the verified round against late writes while allowing evidence reads and lock cleanup", async (t) => {
  const { a, tool, first, state, manage } = await verifiedRound(t)
  await tool(a, "cancel_task", { task: "t1", ...closure }, "awaiting_manager")
  await tool(a, "merge_task", { task: "t1", into: "t2", ...closure }, "awaiting_manager")
  await tool(a, "set_intent", { text: "Reopening this" }, "awaiting_manager")
  await tool(a, "lock_file", { path: "menu.ts" }, "awaiting_manager")
  const { view } = await tool(a, "observe", { taskIDs: ["t1"] })
  assert.equal(view.tasks[0].verifyEvidence, "Checked t1")
  assert.deepEqual((await tool(a, "unlock_file", {})).paths, ["notes.md"])
  assert.deepEqual((await state()).tasks, first.tasks)
  assert.equal((await manage({ finish: true })).status, "finalizing")
})

test("new work may depend on reviewed history but cannot cancel or merge it in either direction", async (t) => {
  const { a, tool, first, review, state, manage } = await verifiedRound(t)
  await manage({ tasks: [{ title: "Save action", deps: ["t1"] }, { title: "Save shortcut" }] })
  const cursor = (await tool(a, "observe", {})).view.cursor.eventSeq
  await tool(a, "cancel_task", { task: "t2", ...closure }, "previous_round")
  await tool(a, "merge_task", { task: "t1", into: "t4", ...closure }, "previous_round")
  await tool(a, "merge_task", { task: "t4", into: "t1", ...closure }, "previous_round")
  assert.deepEqual((await tool(a, "observe", { afterEventSeq: cursor })).view.tasks, [])
  await tool(a, "merge_task", { task: "t4", into: "t3", ...closure })
  await review("t3")
  const second = await state()
  assert.deepEqual(second.tasks.slice(0, 2), first.tasks)
  assert.deepEqual(second.tasks[2].deps, ["t1"])
  assert.equal(second.tasks[3].closure?.supersededBy, "t3")
  assert.ok(second.manager?.awaitingManagerSince)
  assert.equal((await manage({ finish: true })).status, "finalizing")
})
