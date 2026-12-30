import test from "node:test"
import assert from "node:assert/strict"

import { FakeOpenCode } from "./fake-opencode.ts"

async function waitFor(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 2000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function boot(
  options: { tokenBudget?: number; includeManager?: boolean } = {},
) {
  const host = new FakeOpenCode()
  const handle = await host.install({ finalizationQuietMs: 20, finalizationTimeoutMs: 400 })
  let teamID: string
  let A: string
  let B: string
  let managerID: string | undefined
  if (options.includeManager) {
    const manager = host.createUserSession({ agent: "build" })
    managerID = manager.id
    const created = await host.callTool("team_create", manager.id, {
      objective: "Context audit goal",
      acceptance: ["audit exact and estimated data"],
      constraints: ["no real models"],
      members: 2,
      tokenBudget: options.tokenBudget ?? 50_000,
      maxMessages: 60,
    })
    teamID = created.output.teamID
    A = created.output.members.find((m: any) => m.id === "A").sessionID
    B = created.output.members.find((m: any) => m.id === "B").sessionID
  } else {
    const created = await host.callRpc("create", {
      objective: "Context audit goal",
      acceptance: ["audit exact and estimated data"],
      constraints: ["no real models"],
      members: [
        { id: "A", name: "Agent A" },
        { id: "B", name: "Agent B" },
      ],
      tokenBudget: options.tokenBudget ?? 1000,
      maxMessages: 60,
    })
    teamID = created.teamID
    A = created.members.find((m: any) => m.id === "A").sessionID
    B = created.members.find((m: any) => m.id === "B").sessionID
  }
  const tool = async (name: string, sessionID: string, input: unknown = {}) =>
    host.callTool(name.startsWith("team_") ? name : `team_${name}`, sessionID, input)
  const state = async () => host.callRpc("get", { teamID })
  return { host, handle, teamID, A, B, managerID, tool, state }
}

test("P0.2 dynamic reservation is advisory, tight at warning, and critical blocks tasks and member messages", async () => {
  const { host, handle, teamID, A, B, tool, state } = await boot({ tokenBudget: 1000 })
  await tool("create_task", A, { title: "work" })
  await tool("claim", A, { task: "t1" })

  host.requireSession(A).tokens = { input: 500, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  let view = (await tool("observe", A)).output.view
  assert.equal(view.budget.tokensObserved, 500)
  assert.equal(view.budget.pressure, "normal")
  assert.equal(view.budget.phase, "tight", "reserve exhaustion is advisory-tight even before the warning ratio")
  assert.equal(view.budget.remainingTokens, 500)
  assert.equal(view.budget.reservation.estimated, true)
  assert.equal(view.budget.reservation.enforced, false)
  assert.equal(view.budget.reservation.method, "recent-usage-deltas")
  assert.equal(view.budget.reservation.activeMembers, 2)
  assert.equal(view.budget.reservation.inFlightMembers, 1)
  assert.equal(view.budget.reservation.wrapUpMembers, 2)
  assert.equal(view.budget.reservation.estimatedTurnTokens, 500)
  assert.equal(view.budget.reservation.inFlightReserve, 500)
  assert.equal(view.budget.reservation.wrapUpReserve, 1000)
  assert.equal(view.budget.reservation.totalReserve, 1500)
  assert.equal(view.budget.reservation.safeRemainingTokens, 0)
  assert.equal(view.budget.safeRemainingTokens, 0)
  assert.ok(view.budget.usage.recentDeltas.includes(500))
  assert.equal((await state()).events.filter((e: any) => e.type === "budget.warning").length, 0)

  host.requireSession(A).tokens = { input: 800, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  view = (await tool("observe", A)).output.view
  assert.equal(view.budget.pressure, "warning")
  assert.equal(view.budget.phase, "tight")
  assert.equal(view.budget.reservation.estimatedTurnTokens, 400)
  assert.equal(view.budget.reservation.totalReserve, 1200)
  assert.equal(view.budget.safeRemainingTokens, 0)
  let current = await state()
  const warning = current.events.find((e: any) => e.type === "budget.warning")
  assert.equal(warning.data.phase, "tight")
  assert.equal(warning.data.reservation.totalReserve, 1200)
  assert.equal(warning.data.safeRemainingTokens, 0)
  assert.equal(warning.data.reservation.enforced, false)
  assert.equal(warning.data.closingOnly, true, "tight warning is closing-only")
  assert.equal(warning.data.newTasksBlocked, true)
  assert.equal(warning.data.memberMessagesBlocked, true)
  assert.match(warning.data.guidance, /advisory/)
  assert.equal(view.budget.closingOnly, true)
  assert.equal(view.budget.newTasksBlocked, true)
  assert.equal(view.budget.memberMessagesBlocked, true)
  assert.equal(host.inbox(B).some((item) => item.text.includes("Budget warning")), false, "no synthetic budget notice")

  host.requireSession(A).tokens = { input: 960, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  view = (await tool("observe", A)).output.view
  assert.equal(view.budget.pressure, "critical")
  assert.equal(view.budget.phase, "critical")
  assert.equal(view.budget.remainingTokens, 40)
  current = await state()
  const critical = current.events.find((e: any) => e.type === "budget.critical")
  assert.equal(critical.data.memberMessagesBlocked, true)
  assert.equal(critical.data.newTasksBlocked, true)
  assert.match(critical.data.guidance, /New tasks are blocked/)
  assert.match(critical.data.guidance, /Member messages are also blocked/)
  assert.equal(host.inbox(B).some((item) => item.text.includes("Budget critical")), false, "no synthetic budget notice")

  const blockedTask = await tool("create_task", A, { title: "too late" })
  assert.equal(blockedTask.output.error.code, "budget_wrap_up")
  const messagesBefore = current.budget.messagesSpent
  const blockedMessage = await tool("message", A, { to: B, text: "blocked chatter" })
  assert.equal(blockedMessage.output.error.code, "budget_wrap_up")
  current = await state()
  assert.equal(current.budget.messagesSpent, messagesBefore, "blocked message is not charged")
  assert.equal(host.inbox(B).some((item) => item.text.includes("blocked chatter")), false)

  assert.equal((await tool("set_intent", A, { text: "finish and verify directly" })).output.ok, true)
  assert.equal((await tool("complete", A, { task: "t1", summary: "done", evidence: "e" })).output.ok, true)
  assert.equal((await tool("verify", B, { task: "t1", evidence: "checked" })).output.ok, true)
  await waitFor(async () => (await state()).status === "completed", "budget-compliant finalization")
  const final = await state()
  assert.equal(final.reward, 1)
  assert.equal(final.outcome.budget.compliance, "compliant")
  assert.equal(final.outcome.budget.observed, 960)
  await handle.dispose()
})

test("P0.2 context cost audit separates exact observations, char/4 estimates and unavailable host data", async () => {
  const { host, handle, teamID, A, B, managerID, tool, state } = await boot({ includeManager: true, tokenBudget: 50_000 })
  const manager = managerID!
  await tool("create_task", A, { title: "audit work" })
  await tool("claim", A, { task: "t1" })
  await tool("message", A, { to: "B", text: "audit message body" })
  await tool("observe", B, { markRead: true })

  const sessionA = host.requireSession(A)
  sessionA.tokens = { input: 2000, output: 300, reasoning: 100, cache: { read: 8000, write: 0 } }
  sessionA.cost = 0.05
  const status = await tool("team_status", manager, { teamID }) // helper accepts full tool names
  assert.equal(status.output.ok, true)
  await waitFor(async () => (await state()).budget.tokensObserved === 10_400, "usage synced")

  const result = await tool("team_result", manager, { teamID })
  assert.equal(result.output.ok, true)
  const audit = result.output.result.contextCost
  assert.ok(audit)

  // Exact observed token ledger, split, cost and usage samples.
  assert.equal(audit.exact.tokens.observed, 10_400)
  assert.deepEqual(audit.exact.tokens.breakdown, { input: 2000, output: 300, reasoning: 100, cacheRead: 8000, cacheWrite: 0 })
  assert.ok(Math.abs(audit.exact.tokens.costObserved - 0.05) < 1e-9)
  const memberA = audit.exact.members.find((m: any) => m.id === "A")
  assert.ok(memberA)
  assert.equal(memberA.tokensObserved, 10_400)
  assert.ok(Math.abs(memberA.costObserved - 0.05) < 1e-9)
  assert.ok(memberA.samples >= 1)
  assert.equal(audit.exact.usageSampleCount >= 1, true)
  const sample = audit.exact.usageSamples.find((s: any) => s.memberID === "A" && s.delta === 10_400)
  assert.ok(sample, "usage sample timeline contains the A reading")
  assert.deepEqual(sample.breakdownDelta, { input: 2000, output: 300, reasoning: 100, cacheRead: 8000, cacheWrite: 0 })
  assert.equal(sample.memberTokens, 10_400)
  assert.equal(sample.teamTokensObserved, 10_400)
  assert.equal(typeof sample.seq, "number")
  assert.equal(typeof sample.source, "string")

  // Plugin-emitted payload characters are exact; token estimates use documented chars/4.
  const chars = audit.exact.pluginPayloadChars
  assert.equal(chars.briefs.count, 2, "one brief per member")
  assert.ok(chars.briefs.chars > 0)
  assert.ok(chars.notices.count >= 1)
  assert.ok(chars.notices.chars > 0)
  assert.equal(chars.messageDeliveries.count, 1)
  assert.ok(chars.messageDeliveries.chars >= "audit message body".length)
  assert.ok(chars.toolResults.count >= 1)
  assert.ok(chars.toolResults.chars > 0)
  const estimated = audit.estimated.pluginPayload
  const sumChars = (estimated.briefs?.chars ?? 0) + (estimated.notices?.chars ?? 0) + (estimated.messageDeliveries?.chars ?? 0) + (estimated.toolResults?.chars ?? 0)
  assert.equal(estimated.totalChars, sumChars)
  assert.equal(estimated.totalEstimatedTokens, Math.ceil(sumChars / 4))
  assert.equal(audit.estimated.method, "chars_div_4_heuristic")
  assert.match(audit.estimated.note, /not tokenizer counts/)

  // Every requested context source is classified without inventing unavailable values.
  const source = (name: string) => audit.sources.find((s: any) => s.source === name)
  assert.equal(source("system_prompt").status, "unavailable")
  assert.equal(source("global_project_rules_agents_md").status, "unavailable")
  assert.equal(source("host_tool_definitions").status, "unavailable")
  const toolSource = source("harmes_tool_descriptions")
  assert.equal(toolSource.status, "exact")
  assert.ok(toolSource.chars > 0)
  assert.equal(toolSource.estimatedTokens, Math.ceil(toolSource.chars / 4))
  assert.equal(source("skills").status, "unavailable")
  assert.equal(source("team_goal").status, "exact")
  assert.ok(source("team_goal").chars > 0)
  assert.equal(source("team_tasks").status, "estimated")
  assert.equal(source("team_state_observations").status, "exact")
  assert.equal(source("message_history").status, "exact")
  assert.equal(source("team_briefs").status, "exact")
  assert.equal(source("team_notices").status, "exact")
  assert.equal(source("message_deliveries").status, "exact")
  assert.equal(source("tool_results").status, "exact")
  assert.equal(source("generated_output").status, "exact")
  assert.match(source("generated_output").detail, /output 300 \+ reasoning 100/)

  const unavailableNames = audit.unavailable.map((item: any) => item.source)
  for (const expected of [
    "host_system_prompt",
    "global_project_rules_agents_md",
    "loaded_skills",
    "host_serialized_tool_schemas",
    "per_model_call_usage_and_context_tokens",
    "true_tokenizer_counts_for_text_payloads",
  ]) {
    assert.ok(unavailableNames.includes(expected), `unavailable must include ${expected}`)
  }
  assert.equal(unavailableNames.includes("actual_currency_cost"), false, "reported host cost is available")
  assert.equal(audit.exact.tokens.costSource, "host_session_cost")
  assert.match(audit.exact.tokens.costNote, /not independently verified pricing/)
  const costSample = audit.exact.usageSamples.find((s: any) => s.memberID === "A" && s.delta === 10_400)
  assert.ok(Math.abs(costSample.costDelta - 0.05) < 1e-9)
  assert.ok(unavailableNames.includes("actual_wake_or_model_turn_count"))
  assert.equal(audit.exact.modelCalls.status, "unavailable")
  assert.match(audit.exact.modelCalls.reason, /not per-request\/model-call records/)
  assert.ok(audit.exact.wallTimeMs >= 0)
  assert.equal(audit.exact.conversation.messages, 1)
  assert.equal(audit.exact.conversation.readReceipts, 1)

  // Complete the team; the final result keeps the audit without treating estimate as fact.
  await tool("complete", A, { task: "t1", summary: "done", evidence: "e" })
  await tool("verify", B, { task: "t1", evidence: "checked" })
  await waitFor(async () => (await state()).status === "completed", "audit team completion")
  const finalResult = await tool("team_result", manager, { teamID })
  assert.equal(finalResult.output.result.status, "completed")
  assert.equal(finalResult.output.result.outcome.budget.compliance, "compliant")
  assert.equal(finalResult.output.result.contextCost.exact.tokens.observed, 10_400)
  await handle.dispose()
})

test("P0.2 context audit reports missing host cost as unavailable instead of guessing", async () => {
  const { host, handle, teamID, A, B, managerID, tool } = await boot({ includeManager: true, tokenBudget: 50_000 })
  const manager = managerID!
  const result = await tool("team_result", manager, { teamID })
  const audit = result.output.result.contextCost
  assert.equal(audit.exact.tokens.costObserved, undefined)
  assert.ok(audit.unavailable.some((item: any) => item.source === "actual_currency_cost"))
  await handle.dispose()
})

test("P0.2 observe content is compact: verified evidence and already-read messages are not repeated, cursor fetch stays incremental", async () => {
  const { host, handle, teamID, A, B, tool, state } = await boot({ tokenBudget: 20_000 })
  const brief = host.inbox(A).find((item) => (item.metadata?.harmes as any)?.kind === "brief")
  assert.ok(brief?.text.includes("afterSeq"), "brief promotes cursor observation")
  assert.ok(brief?.text.includes("paid only after the final budget settlement"))

  await tool("create_task", A, { title: "original question" }) // t1
  await tool("create_task", A, { title: "follow-up question" }) // t2
  await tool("claim", A, { task: "t1" })
  await tool("complete", A, {
    task: "t1",
    summary: "SECRET_SUMMARY_123",
    evidence: "SECRET_EVIDENCE_456",
  })
  await tool("verify", B, { task: "t1", evidence: "SECRET_VERIFY_789" })

  // t1 is verified but t2 is open so the team is still running.
  const observed = await tool("observe", A, { markRead: true })
  const compact = observed.content ?? ""
  assert.ok(compact.includes("t1 [verified]"))
  assert.ok(compact.includes("t2 [open]"))
  assert.equal(compact.includes("SECRET_SUMMARY_123"), false, "verified summary is not repeated in observe content")
  assert.equal(compact.includes("SECRET_EVIDENCE_456"), false, "verified evidence is not repeated in observe content")
  assert.equal(compact.includes("SECRET_VERIFY_789"), false, "verified verify-evidence is not repeated in observe content")
  const persisted = await state()
  assert.equal(persisted.tasks.find((t: any) => t.id === "t1").summary, "SECRET_SUMMARY_123")
  assert.equal(persisted.tasks.find((t: any) => t.id === "t1").verifyEvidence, "SECRET_VERIFY_789")

  // Unread content appears once; after markRead the content omits already-read message bodies.
  await tool("message", A, { to: "B", text: "MSG_ALPHA_999" })
  const unreadView = await tool("observe", B)
  assert.ok((unreadView.content ?? "").includes("Unread messages:"))
  assert.ok((unreadView.content ?? "").includes("MSG_ALPHA_999"))
  assert.ok(unreadView.output.view.unread.count >= 1)
  await tool("observe", B, { markRead: true })
  const readView = await tool("observe", B)
  assert.ok(readView.output.view.recentMessages.length >= 1, "structured view retains recent history for inspection")
  assert.equal((readView.content ?? "").includes("MSG_ALPHA_999"), false, "content does not repeat read message bodies")
  assert.equal((readView.content ?? "").includes("Unread messages:"), false)

  // Cursor mode returns only newer messages and reports the cursor explicitly.
  await tool("message", A, { to: "B", text: "MSG_BETA_888" })
  const cursorState = await state()
  const lastSeqBeforeBeta = cursorState.messages.find((m: any) => m.text.includes("MSG_ALPHA_999")).seq
  const deltaView = await tool("observe", B, { afterSeq: lastSeqBeforeBeta })
  assert.equal(deltaView.output.view.cursor.afterSeq, lastSeqBeforeBeta)
  const deltaContent = deltaView.content ?? ""
  assert.ok(deltaContent.includes(`Messages after #${lastSeqBeforeBeta}`))
  assert.ok(deltaContent.includes("MSG_BETA_888"))
  assert.equal(deltaContent.includes("MSG_ALPHA_999"), false)
  assert.ok(deltaView.output.view.cursor.messageSeq > lastSeqBeforeBeta)
  assert.ok(deltaView.output.view.cursor.eventSeq > 0)
  await handle.dispose()
})
