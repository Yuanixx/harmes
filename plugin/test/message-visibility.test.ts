import assert from "node:assert/strict"
import { test } from "node:test"

import { FakeOpenCode } from "./fake-opencode.ts"

test("results, snapshots and event history keep direct messages private without hiding broadcasts", async (t) => {
  const host = new FakeOpenCode()
  const handle = await host.install()
  t.after(() => handle.dispose())
  const { runtime } = handle
  const manager = host.createUserSession().id
  const call = async (caller: string, name: string, input: object) => {
    const response = await host.callTool(`team_${name}`, caller, input)
    assert.equal(response.output.ok, true, response.content)
    return response
  }
  const { teamID, members } = (await call(manager, "create", {
    objective: "Review drafts", acceptance: ["Reviewed"], members: 3, ongoing: true,
  })).output
  const [a, b, c] = members.map((member: { sessionID: string }) => member.sessionID)
  const direct = { text: "private-draft", refs: ["private-reference"], evidence: "private-attachment" }
  const { messageID } = (await call(a, "message", { to: "B", ...direct })).output
  await call(a, "broadcast", { text: "public-update", refs: ["public-reference"] })
  const hidden = (view: unknown) => assert.doesNotMatch(JSON.stringify(view), /private-(draft|reference|attachment)/)
  const publicOnly = (view: unknown) => {
    hidden(view)
    assert.match(JSON.stringify(view), /public-update/)
  }

  // Check the structured output too: the rendered tool text may omit all message bodies.
  for (const handover of [false, true]) publicOnly(await call(manager, "result", { teamID, handover }))
  hidden(await call(manager, "status", { teamID }))
  publicOnly(await call(c, "observe", { markRead: true }))
  const source = (await runtime.get(teamID)).events.find((e) => e.type === "message" && e.messageID === messageID)!
  assert.deepEqual(source.data?.refs, direct.refs)
  for (const session of [manager, c]) {
    publicOnly(await runtime.panelSnapshot(session, teamID))
    const log = await runtime.panelEvents(session, teamID)
    hidden(log)
    assert.deepEqual(log.events.find((e) => e.seq === source.seq), {
      teamID, seq: source.seq, at: source.at, type: "message.private",
    })
    assert.match(JSON.stringify(log), /public-reference/)
  }
  // Redaction must not alter the underlying message or block the intended recipient's read.
  const inbox = await call(b, "observe", { markRead: true })
  for (const value of [direct.text, ...direct.refs, direct.evidence]) assert.ok(JSON.stringify(inbox).includes(value))
  await call(manager, "cancel", { teamID })
  publicOnly(await call(manager, "result", { teamID }))
  hidden(host.inbox(manager))
})
