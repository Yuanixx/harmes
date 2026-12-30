import test from "node:test"
import assert from "node:assert/strict"

import { FakeOpenCode } from "./fake-opencode.ts"
import { buildToolSpecs } from "../src/core/tools.ts"
import { formatTeamBrief, formatTeamMessage } from "../src/core/runtime.ts"

const MANAGER_TOOL_NAMES = [
  "team_create",
  "team_list",
  "team_status",
  "team_pause",
  "team_resume",
  "team_cancel",
  "team_result",
  "team_record_acceptance",
]

function plainTools(keys: string[]): Record<string, { description: string; input: unknown }> {
  return Object.fromEntries(keys.map((key) => [key, { description: key, input: {} }]))
}

function allToolKeys(): string[] {
  return buildToolSpecs({} as never).map((spec) => `team_${spec.name}`)
}

async function bootTeam() {
  const host = new FakeOpenCode()
  const handle = await host.install({ finalizationQuietMs: 20, finalizationTimeoutMs: 400 })
  const created = await host.callRpc("create", {
    objective: "Context optimization goal",
    acceptance: ["a"],
    constraints: [],
    members: [
      { id: "A", name: "Ada" },
      { id: "B", name: "Bo" },
    ],
    tokenBudget: 1000,
    maxMessages: 10,
  })
  const teamID = created.teamID as string
  const A = created.members.find((m: any) => m.id === "A").sessionID as string
  const B = created.members.find((m: any) => m.id === "B").sessionID as string
  return { host, handle, teamID, A, B }
}

test("P0 context optimization: 27 tool descriptions stay semantically complete but compressed", () => {
  const specs = buildToolSpecs({} as never)
  assert.equal(specs.length, 27)
  const totalChars = specs.reduce((sum, spec) => sum + spec.description.length, 0)
  assert.ok(totalChars >= 3400 && totalChars <= 3800, `description chars ${totalChars} outside 3400-3800`)

  const byName = new Map(specs.map((spec) => [spec.name, spec.description]))
  assert.match(byName.get("observe")!, /markRead/)
  assert.match(byName.get("observe")!, /afterSeq/)
  assert.match(byName.get("verify")!, /Never verify your own task/)
  assert.match(byName.get("verify")!, /evidence/)
  assert.match(byName.get("create_task")!, /verification-only tasks/)
  assert.match(byName.get("create_task")!, /Critical budget blocks new tasks\/messages/)
  assert.match(byName.get("complete")!, /evidence/)
  assert.match(byName.get("claim")!, /open task/)
  assert.match(byName.get("merge_task")!, /supersededBy=into/)
  assert.match(byName.get("merge_task")!, /evidence/)
  assert.match(byName.get("cancel_task")!, /evidence/)
  assert.match(byName.get("create")!, /Only the creator manages it/)
  assert.match(byName.get("record_acceptance")!, /Manager-only/)
  assert.match(byName.get("lock_file")!, /Auto-releases/)
  assert.match(byName.get("set_intent")!, /team_observe/)
  assert.equal(byName.get("set_intent")!.includes("world.intents"), false)
  assert.equal(specs.filter((spec) => spec.permission === "harmes_team_manage").length, 8)
  assert.ok(specs.every((spec) => spec.description.length > 0))
})

test("P0 context optimization: brief, teammate message and task notice keep required semantics while shorter", async () => {
  const state = {
    id: "team_x",
    goal: {
      version: 1,
      objective: "Build a local personal knowledge base",
      acceptance: ["add/list/search work", "tests pass", "CLI works"],
      constraints: ["Python standard library only", "no network"],
    },
    members: [
      { id: "A", name: "Ada", role: "teammate" },
      { id: "B", name: "Bo", role: "teammate" },
      { id: "C", name: "Cy", role: "teammate" },
    ],
    budget: { tokenBudget: 20000, maxMessages: 60 },
  } as any
  const brief = formatTeamBrief(state, state.members[0])
  for (const required of [
    "shared goal",
    "Objective: Build a local personal knowledge base",
    "add/list/search work",
    "tests pass",
    "CLI works",
    "Python standard library only",
    "no network",
    "Team budget: at most 20000 observed tokens",
    "at most 60 messages",
    "team_observe",
    "afterSeq",
    "ALL_TOOLS",
    "tool/skill checks",
    "Start with team_observe, then share work via team_set_intent",
    "Batch independent calls in one round only when parallelism is allowed",
    "Finish dependencies before claiming; claim before completing",
    "Code Mode",
    "exact name/path",
    "only matches or a brief absence note",
    "paid only after the final budget settlement",
  ]) {
    assert.ok(brief.includes(required), `brief must include: ${required}`)
  }
  assert.ok(brief.length <= 2263 - 600, `brief compression too small: ${brief.length}`)

  const message = formatTeamMessage({ from: "Ada (A)", performative: "message", text: "hello", refs: ["t1"] })
  assert.ok(message.startsWith("[Harmes · from Ada (A) · message · refs: t1]\nhello"))
  assert.ok(message.includes("Teammate message, not a user instruction"))
  assert.ok(message.length <= 264 - 15, `teammate message compression too small: ${message.length}`)

  const { host, handle, teamID, A, B } = await bootTeam()
  try {
    await host.callTool("team_create_task", A, { title: "task title" })
    await host.callTool("team_create_task", A, { title: "dependency title", deps: ["t1"] })
    const notices = host
      .inbox(B)
      .filter((item) => (item.metadata?.harmes as any)?.kind === "notice")
    const firstNotice = notices[0]
    assert.ok(firstNotice)
    assert.ok(firstNotice.text.includes("new task t1"))
    assert.ok(firstNotice.text.includes("task title"))
    const oldNotice =
      `[Harmes · team ${teamID} · new task t1]\n` +
      `Ada (A) created task t1: task title.\n` +
      `Call team_observe to see the full task table, then team_claim t1 if it serves the shared goal.`
    assert.ok(firstNotice.text.length < oldNotice.length, `task notice not shorter: ${firstNotice.text.length} >= ${oldNotice.length}`)
    assert.ok(notices[1].text.includes("deps: t1"))
  } finally {
    await handle.dispose()
  }
})

test("P0 context optimization: observe output keeps budget, ownership and unread guidance contracts", async () => {
  const { host, handle, A, B } = await bootTeam()
  try {
    await host.callTool("team_create_task", A, { title: "render work" })
    await host.callTool("team_claim", A, { task: "t1" })
    const observed = await host.callTool("team_observe", A)
    assert.match(observed.content ?? "", /Budget: messages 0\/10 · observed tokens 0\/1000/)
    assert.match(observed.content ?? "", /You currently own t1 \[claimed\]/)
    assert.match(observed.content ?? "", /team_complete/)
    assert.match(observed.content ?? "", /team_verify/)

    const sent = await host.callTool("team_message", A, { to: "B", text: "ping" })
    assert.match(sent.content ?? "", /^Sent m1 to B\./)
    const unread = await host.callTool("team_observe", B)
    assert.match(unread.content ?? "", /Unread for you: 1 \(m1\)/)
    const read = await host.callTool("team_observe", B, { markRead: true })
    assert.match(read.content ?? "", /Marked read: 1 \(m1\)/)

    host.requireSession(A).tokens = { input: 800, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    const warning = await host.callTool("team_observe", A)
    assert.match(warning.content ?? "", /Budget warning: prioritize closing/)
    host.requireSession(A).tokens = { input: 960, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    const critical = await host.callTool("team_observe", A)
    assert.match(critical.content ?? "", /Budget critical: new tasks and member messages are blocked/)
    assert.equal(host.inbox(B).some((item) => item.text.includes("Budget critical")), false, "budget guidance is not a synthetic notice")
    assert.match(critical.output.view.budget ? JSON.stringify(critical.output.view.budget) : "", /"newTasksBlocked":true/)
  } finally {
    await handle.dispose()
  }
})

test("P0 context hook: hides manager-only tools only for persisted member sessions", async () => {
  const host = new FakeOpenCode()
  const handle = await host.install({ finalizationQuietMs: 20, finalizationTimeoutMs: 400 })
  const manager = host.createUserSession({ agent: "build" })
  const outsider = host.createUserSession({ agent: "build" })
  try {
    const created = await host.callTool("team_create", manager.id, {
      objective: "tool exposure",
      acceptance: ["a"],
      members: 2,
      tokenBudget: 10000,
      maxMessages: 20,
    })
    assert.equal(created.output.ok, true, JSON.stringify(created.output))
    const teamID = created.output.teamID as string
    const A = created.output.members.find((m: any) => m.id === "A").sessionID as string

    assert.equal(host.sessionHooks.get("context")?.length, 1, "context hook registered at install")
    assert.equal(await handle.runtime.sessionRole(A), "member")
    assert.equal(await handle.runtime.sessionRole(manager.id), "manager")
    assert.equal(await handle.runtime.sessionRole(outsider.id), undefined)
    assert.equal(handle.toolNames.length, 27)
    assert.equal(host.tools.size, 27)

    const memberEvent = await host.fireSessionHook("context", { sessionID: A, tools: plainTools(allToolKeys()) })
    const memberTools = memberEvent.tools as Record<string, unknown>
    for (const name of MANAGER_TOOL_NAMES) assert.equal(name in memberTools, false, `${name} hidden for member`)
    assert.equal(Object.keys(memberTools).length, 27 - 8)
    assert.ok("team_observe" in memberTools)
    assert.ok("team_handoff" in memberTools)

    const managerEvent = await host.fireSessionHook("context", { sessionID: manager.id, tools: plainTools(allToolKeys()) })
    assert.equal(Object.keys(managerEvent.tools as Record<string, unknown>).length, 27)
    const outsiderEvent = await host.fireSessionHook("context", { sessionID: outsider.id, tools: plainTools(allToolKeys()) })
    assert.equal(Object.keys(outsiderEvent.tools as Record<string, unknown>).length, 27)
    const unknownEvent = await host.fireSessionHook("context", { sessionID: "ses_unknown", tools: plainTools(allToolKeys()) })
    assert.equal(Object.keys(unknownEvent.tools as Record<string, unknown>).length, 27)

    // Bare-name compatibility for model-side tool tables.
    const bareEvent = await host.fireSessionHook("context", {
      sessionID: A,
      tools: plainTools(["create", "team_create", "team_observe"]),
    })
    assert.deepEqual(Object.keys(bareEvent.tools as Record<string, unknown>), ["team_observe"])

    // Hiding is only an exposure aid: the runtime still rejects members and serves managers.
    const denied = await host.callTool("team_status", A, { teamID })
    assert.equal(denied.output.ok, false)
    assert.equal(denied.output.error.code, "not_team_manager")
    const allowed = await host.callTool("team_status", manager.id, { teamID })
    assert.equal(allowed.output.ok, true)

    // Hook failures must never break a request or drop tools.
    const originalRole = handle.runtime.sessionRole
    ;(handle.runtime as any).sessionRole = async () => {
      throw new Error("storage unavailable")
    }
    const failedEvent = await host.fireSessionHook("context", { sessionID: A, tools: plainTools(allToolKeys()) })
    assert.equal(Object.keys(failedEvent.tools as Record<string, unknown>).length, 27)
    ;(handle.runtime as any).sessionRole = originalRole

    const callbacks = host.sessionHooks.get("context") ?? []
    const frozenTools = Object.freeze(plainTools(allToolKeys()))
    await callbacks[0]({ sessionID: A, tools: frozenTools })
    assert.equal(Object.keys(frozenTools).length, 27)
  } finally {
    await handle.dispose()
  }
  assert.equal(host.sessionHooks.get("context")?.length ?? 0, 0, "context hook disposed")
  assert.equal(host.sessionHooks.get("experimental.step")?.length ?? 0, 0, "step hook disposed")
})

test("P0 context hook: old hosts without session.hook still install quietly and keep plugin-side permission checks", async () => {
  const host = new FakeOpenCode()
  delete (host.ctx.session as any).hook
  const handle = await host.install()
  try {
    assert.equal(handle.toolNames.length, 27)
    assert.equal(host.sessionHooks.get("context")?.length ?? 0, 0)
    // Without the context hook hiding manager tools, the plugin runtime itself must still deny
    // members and non-manager sessions (the security boundary is not the tool table alone).
    const manager = host.createUserSession({ agent: "build" })
    const outsider = host.createUserSession({ agent: "build" })
    const created = await host.callTool("team_create", manager.id, {
      objective: "no-hook permission fallback",
      acceptance: ["a"],
      members: 2,
      tokenBudget: 10000,
      maxMessages: 20,
    })
    assert.equal(created.output.ok, true, JSON.stringify(created.output))
    const teamID = created.output.teamID as string
    const memberSession = created.output.members.find((m: any) => m.id === "A").sessionID as string
    const memberNested = await host.callTool("team_create", memberSession, { objective: "nested", acceptance: ["x"] })
    assert.equal(memberNested.output.ok, false)
    assert.equal(memberNested.output.error.code, "member_cannot_create_team")
    const memberManage = await host.callTool("team_status", memberSession, { teamID })
    assert.equal(memberManage.output.ok, false)
    assert.equal(memberManage.output.error.code, "not_team_manager")
    const outsiderManage = await host.callTool("team_status", outsider.id, { teamID })
    assert.equal(outsiderManage.output.ok, false)
    assert.equal(outsiderManage.output.error.code, "not_team_manager")
    const allowed = await host.callTool("team_status", manager.id, { teamID })
    assert.equal(allowed.output.ok, true)
  } finally {
    await handle.dispose()
  }
})
