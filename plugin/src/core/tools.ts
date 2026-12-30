/**
 * team_* tool definitions.
 *
 * The runtime never acts on a member's behalf: these tools only expose infrastructure
 * (read state, create/claim/release/complete/verify tasks, send messages, hand off tasks).
 * Choosing what to do with them is left to the model.
 */

import { S, array, object, optional, type Schema } from "./schema.ts"
import { budgetUsed } from "./member-budget.ts"
import {
  formatOutcomeLine,
  MAX_MANAGED_MEMBERS,
  TeamError,
  looksLikeVerificationTask,
  type HarmesRuntime,
  type ManagedLimits,
  type ManagerStatusView,
  type TeamResultView,
  type TeamView,
} from "./runtime.ts"

export interface ToolResult {
  output: Record<string, unknown>
  content: string
}

export interface ToolCallContext {
  agent?: string
}

export interface ToolSpec {
  name: string
  description: string
  input: Schema<any>
  output: Schema<any>
  /** Permission action asserted through `ctx.permission.assert` before the handler runs. */
  permission?: string
  run(input: any, callerSessionID: string, context?: ToolCallContext): Promise<ToolResult>
}

function memberBudgetText(budget: { memberTokenBudget?: number; memberTokensUsed?: number; tokensObserved: number }): string | undefined {
  if (budget.memberTokenBudget === undefined) return undefined
  return `highest individual usage ${budget.memberTokensUsed ?? "?"}/${budget.memberTokenBudget} new tokens per member (excludes cache reads) · team total ${budget.tokensObserved} tokens (includes cache reads)`
}

function memberUsageText(usage: { tokensObserved: number; breakdown?: { cacheRead: number } }, cap?: number): string {
  if (cap === undefined) return `tokens=${usage.tokensObserved}`
  const used = Math.max(0, usage.tokensObserved - (usage.breakdown?.cacheRead ?? 0))
  return `new tokens=${used}/${cap} total=${usage.tokensObserved}`
}

export function renderView(view: TeamView, teamID: string): string {
  const lines: string[] = []
  lines.push(`Team ${view.teamID} [${view.status}]${view.reason ? ` (${view.reason})` : ""}${view.reward !== undefined ? ` · reward ${view.reward}` : ""}`)
  lines.push(`Goal v${view.goal.version}: ${view.goal.objective}`)
  lines.push(`Acceptance: ${view.goal.acceptance.map((item, i) => `${i + 1}) ${item}`).join("  ")}`)
  if (view.goal.constraints.length > 0) lines.push(`Constraints: ${view.goal.constraints.join("; ")}`)
  if (view.you) lines.push(`You: ${view.you.name} (${view.you.id}), role ${view.you.role}`)
  lines.push(
    `Members: ${view.members
      .map(
        (m) =>
          `${m.id}=${m.name} [${m.status}${m.currentTask ? `:${m.currentTask}` : ""}]${
            m.intent ? ` intent="${m.intent.text.replace(/\s+/g, " ").slice(0, 120)}"` : ""
          }${m.failure ? ` failure=${m.failure.kind}x${m.failure.count}` : ""}${
            m.usage ? ` ${memberUsageText(m.usage, view.budget.memberTokenBudget)}` : ""
          }${m.unread > 0 ? ` unread=${m.unread}` : ""}`,
      )
      .join(", ")}`,
  )
  const delta = view.work?.mode === "delta" ? view.work : undefined
  if (view.you) lines.push(`Work cursor: afterEventSeq=${view.cursor.eventSeq}`)
  if (view.tasks.length === 0) {
    lines.push(delta
      ? `Tasks: no changes since event #${delta.afterEventSeq} (${delta.total} total).`
      : view.you ? "Tasks: none yet — create one with team_create_task" : "Tasks: none yet")
  } else {
    lines.push(delta ? `Tasks changed or requested since event #${delta.afterEventSeq} (${delta.total} total):` : "Tasks:")
    for (const t of view.tasks) {
      const owner = t.owner ? ` owner=${t.owner}` : ""
      const deps = t.deps.length > 0 ? ` deps=[${t.deps.join(",")}]` : ""
      const verified = t.verifiedBy ? ` verifiedBy=${t.verifiedBy}` : ""
      lines.push(`- ${t.id} [${t.status}]${owner}${deps}${verified} ${t.title}`)
      if (t.closure) {
        const merged = t.closure.supersededBy ? ` merged into ${t.closure.supersededBy}` : " cancelled"
        lines.push(`    closure:${merged} by ${t.closure.by} (${t.closure.reason}); evidence: ${t.closure.evidence}`)
      }
      // Verified evidence stays in persisted state/result and can be re-fetched on demand via
      // observe includeEvidence/taskIDs; default observe stays compact.
      const revealEvidence =
        t.status !== "verified" ||
        view.evidenceMode?.include === true ||
        (view.evidenceMode?.taskIDs?.includes(t.id) ?? false)
      if (revealEvidence) {
        if (t.summary) lines.push(`    summary: ${t.summary}`)
        if (t.evidence) lines.push(`    evidence: ${t.evidence}`)
        if (t.verifyEvidence) lines.push(`    verification: ${t.verifyEvidence}`)
      }
    }
  }
  const observedNote = view.budget.usage ? "session growth incl. cache reads" : "host reports no usage"
  const tokenNote = memberBudgetText(view.budget) ?? `observed tokens ${view.budget.tokensObserved}/${view.budget.tokenBudget} (${observedNote}; not money)`
  const reserve = view.budget.reservation
  const reserveNote =
    reserve.method === "recent-usage-deltas"
      ? ` · phase ${view.budget.phase} · safe-remaining ~${view.budget.safeRemainingTokens} (reserve ${reserve.totalReserve}; advisory)`
      : ` · phase ${view.budget.phase}`
  const gateNote = view.budget.closingOnly
    ? ` · closing_only${view.budget.closingOnlyReason ? ` (${view.budget.closingOnlyReason})` : ""}`
    : ""
  lines.push(
    `Budget: messages ${view.budget.messagesSpent}/${view.budget.maxMessages} · ${tokenNote} · remaining ${view.budget.remainingTokens}${reserveNote} · pressure ${view.budget.pressure}${gateNote}${view.budget.claimsBlocked ? " · new claims blocked" : ""} · message-size ${view.budget.messageUnits} (audit only)`,
  )
  if (view.budget.pressure === "critical") {
    lines.push(
      "Budget critical: new tasks and member messages are blocked. Close the loop: complete/verify existing tasks, merge or cancel redundant ones with evidence.",
    )
  } else if (view.budget.pressure === "warning") {
    lines.push(
      `Budget warning: prioritize closing — verify completed tasks, merge/cancel duplicates, avoid new work or broadcasts.${view.budget.closingOnly ? " closing_only: new tasks and member messages are blocked." : ""}`,
    )
  } else if (view.budget.closingOnly) {
    lines.push(
      `Budget closing_only: new tasks and member messages are blocked${view.budget.claimsBlocked ? " (new claims too while a done task awaits verification)" : ""}. Verify completed tasks directly, merge or cancel duplicate tasks, and avoid new work.`,
    )
  }
  if (view.outcome) lines.push(formatOutcomeLine(view.outcome))
  const held = view.you ? view.members.find((m) => m.id === view.you!.id)?.currentTask : undefined
  if (held) {
    lines.push(
      `You currently own ${held} [claimed]. When done, call team_complete with summary and evidence; another member must call team_verify.`,
    )
  }
  if (view.read) {
    lines.push(
      `Marked read: ${view.read.count}${view.read.count > 0 ? ` (${view.read.messageIDs.join(", ")})` : ""}`,
    )
  }
  if (view.unread.count > 0) {
    lines.push(
      `Unread for you: ${view.unread.count} (${view.unread.messageIDs.join(", ")}) — call team_observe markRead:true to read and acknowledge.`,
    )
  }
  const unreadIDs = new Set(view.unread.messageIDs)
  const returnedIDs = view.returnedMessageIDs ? new Set(view.returnedMessageIDs) : undefined
  const shownMessages =
    view.cursor?.afterSeq !== undefined
      ? returnedIDs
        ? view.recentMessages.filter((m) => returnedIDs.has(m.id))
        : view.recentMessages
      : returnedIDs
        ? view.recentMessages.filter((m) => returnedIDs.has(m.id))
        : view.recentMessages.filter((m) => unreadIDs.has(m.id))
  if (shownMessages.length > 0) {
    lines.push(
      view.cursor?.afterSeq !== undefined
        ? `Messages after #${view.cursor.afterSeq}:`
        : view.read
          ? "Read messages:"
          : "Unread messages:",
    )
    const full = view.read !== undefined || view.cursor?.afterSeq !== undefined
    for (const m of shownMessages) {
      const refs = m.refs.length > 0 ? ` refs=[${m.refs.join(",")}]` : ""
      const readBy = m.readBy.length > 0 ? ` readBy=[${m.readBy.join(",")}]` : ""
      const body = full ? m.text : m.text.replace(/\s+/g, " ").slice(0, 160)
      const hint = !full && (body !== m.text || m.evidence !== undefined)
        ? ` [full: team_observe markRead:true or afterSeq=${m.seq - 1}]`
        : ""
      lines.push(`- #${m.seq} ${m.from} -> ${m.to.join(",")} (${m.performative})${refs}${readBy}: ${body}${hint}`)
      if (full && m.evidence !== undefined) lines.push(`    evidence: ${m.evidence}`)
    }
    if (view.cursor?.hasMore) lines.push(`More messages: team_observe afterSeq=${view.cursor.nextAfterSeq}`)
  }
  if (view.fileLocks && view.fileLocks.length > 0) {
    lines.push(
      `File locks: ${view.fileLocks
        .map((lock) => `${lock.path} owned by ${lock.owner}${lock.taskID ? ` (task ${lock.taskID})` : ""}`)
        .join("; ")} — call team_lock_file before editing a locked path, or coordinate with the owner`,
    )
  }
  return lines.join("\n")
}

function ongoingHint(teamID: string): string {
  return `Use team_create {teamID:"${teamID}",tasks:[{title:"…"}]} to add work here; after peer verification, team_create {teamID:"${teamID}",finish:true} starts final settlement.`
}

export function renderManagerStatus(view: ManagerStatusView): string {
  const lines = [renderView(view, view.teamID)]
  if (view.manager.ongoing && view.status === "running") {
    const stage = view.manager.awaitingManagerSince !== undefined ? "Awaiting manager" : "Ongoing"
    lines.push(`${stage}. ${ongoingHint(view.teamID)}`)
  }
  lines.push(
    `Manager session: ${view.manager.sessionID}${view.manager.agent ? ` (agent ${view.manager.agent})` : ""}${
      view.manager.resultDeliveredAt ? ` · result delivered at ${new Date(view.manager.resultDeliveredAt).toISOString()}` : ""
    }${view.manager.resultDeliveryError ? ` · result delivery failed: ${view.manager.resultDeliveryError}` : ""}`,
  )
  lines.push(`Created ${new Date(view.createdAt).toISOString()} · updated ${new Date(view.updatedAt).toISOString()}`)
  return lines.join("\n")
}

function renderHandover(result: TeamResultView): string {
  const brief = (text: string, limit: number) => {
    const chars = Array.from(text.replace(/\s+/g, " ").trim())
    return chars.length > limit ? `${chars.slice(0, limit - 1).join("")}…` : chars.join("")
  }
  const acceptance = result.independentAcceptance ?? []
  const pending = result.tasks.filter((task) => ["open", "claimed", "done"].includes(task.status))
  const lines = [
    `Team ${result.teamID} handover: ${result.status}`,
    `Objective: ${brief(result.goal.objective, 200)}`,
    `Independent acceptance: ${acceptance.length ? `${acceptance.length} recorded` : "none recorded"}`,
  ]
  const recent = acceptance.slice(-3)
  if (recent.length < acceptance.length) lines.push(`  … ${acceptance.length - recent.length} earlier records omitted`)
  for (const record of recent) {
    const task = record.taskID ? ` ${record.taskID}` : ""
    const evidence = record.evidence ? ` · evidence: ${brief(record.evidence, 100)}` : ""
    lines.push(`- [${record.status}]${task} ${brief(record.summary, 120)}${evidence}`)
  }
  lines.push(`Unresolved tasks (${pending.length}):${pending.length ? "" : " none"}`)
  const shown = pending.slice(0, 8)
  for (const task of shown) {
    const summary = task.summary ? ` · summary: ${brief(task.summary, 80)}` : ""
    const evidence = task.evidence ? ` · evidence: ${brief(task.evidence, 120)}` : ""
    lines.push(`- ${task.id} [${task.status}] owner=${task.owner ?? "unassigned"} ${brief(task.title, 80)}${summary}${evidence}`)
  }
  if (shown.length < pending.length) lines.push(`  … ${pending.length - shown.length} more tasks; see full team_result`)
  lines.push("Check the workspace first before starting another team. Unrecorded work may already exist.")
  return lines.join("\n")
}

export function renderResult(result: TeamResultView): string {
  const lines: string[] = []
  const reward = result.reward !== undefined ? ` · reward ${result.reward}` : ""
  lines.push(`Team ${result.teamID} final result: ${result.status}${result.reason ? ` (${result.reason})` : ""}${reward}`)
  lines.push(`Objective: ${result.goal.objective}`)
  lines.push("Acceptance criteria:")
  result.goal.acceptance.forEach((item, index) => lines.push(`  ${index + 1}. ${item}`))
  lines.push(`Tasks (${result.tasks.length}):`)
  if (result.tasks.length === 0) lines.push("  none")
  for (const task of result.tasks) {
    lines.push(`- ${task.id} [${task.status}]${task.owner ? ` owner=${task.owner}` : ""}${task.verifiedBy ? ` verifiedBy=${task.verifiedBy}` : ""} ${task.title}`)
    if (task.closure) {
      const merged = task.closure.supersededBy ? ` merged into ${task.closure.supersededBy}` : " cancelled"
      lines.push(`    closure:${merged} by ${task.closure.by} (${task.closure.reason}); evidence: ${task.closure.evidence}`)
    }
    if (task.summary) lines.push(`    summary: ${task.summary}`)
    if (task.evidence) lines.push(`    evidence: ${task.evidence}`)
    if (task.verifyEvidence) lines.push(`    verification: ${task.verifyEvidence}`)
  }
  const acceptance = result.independentAcceptance ?? []
  lines.push(`Independent acceptance (${acceptance.length}):`)
  if (acceptance.length === 0) lines.push("  none recorded")
  for (const record of acceptance) {
    lines.push(
      `- [${record.status}] ${record.source} @ ${new Date(record.at).toISOString()}: ${record.summary}${record.evidence ? ` (evidence: ${record.evidence})` : ""}`,
    )
  }
  lines.push(
    `Members: ${result.members.map((m) => `${m.id}=${m.name} [${m.status}] ${memberUsageText(m, result.budget.memberTokenBudget)}`).join(", ")}`,
  )
  const tokenNote = memberBudgetText(result.budget) ?? `observed tokens ${result.budget.tokensObserved}/${result.budget.tokenBudget} (not money)`
  lines.push(
    `Cost: ${tokenNote} · messages ${result.budget.messagesSpent}/${result.budget.maxMessages} · message-size estimate ${result.budget.messageUnits} units (audit only)`,
  )
  if (result.outcome) lines.push(formatOutcomeLine(result.outcome))
  if (result.settlement) {
    lines.push(
      `Settlement: reason=${result.settlement.outcome ?? "pending"} · attempts=${result.settlement.attempts} · quiet=${result.settlement.quietMs}ms · timeout=${result.settlement.timeoutMs}ms · assurance=${result.settlement.assurance ?? "unknown"}${result.settlement.executionStopped !== undefined ? ` · executionStopped=${String(result.settlement.executionStopped)}` : ""}${result.settlement.finalizedAt ? ` · finalized ${new Date(result.settlement.finalizedAt).toISOString()}` : ""}`,
    )
  }
  if (result.usageIntegrity) {
    const lifetime = result.usageIntegrity.lifetimeUsage
    const integrity = result.usageIntegrity.integrity
    lines.push(
      `Usage integrity: lifetime tokens=${lifetime.tokens} (settled snapshot ${result.usageIntegrity.settlementSnapshot.tokens}, late +${lifetime.lateTokens}, events ${lifetime.lateEventCount}) · lateUsageDetected=${integrity.lateUsageDetected} · budgetViolation=${integrity.budgetViolationDetected} · experimentValid=${integrity.experimentValid}`,
    )
  }
  const perf = Object.entries(result.collaboration.byPerformative)
    .map(([key, count]) => `${key}=${count}`)
    .join(", ")
  lines.push(
    `Collaboration: ${result.collaboration.messages} messages${perf ? ` (${perf})` : ""} · ${result.collaboration.handoffs} handoffs · ${result.collaboration.readReceipts} read receipts · ${result.events.total} events`,
  )
  const audit = result.contextCost
  if (audit) {
    lines.push(
      `Context cost audit: exact observed=${audit.exact.tokens.observed} tokens${audit.exact.usageSampleCount ? ` (${audit.exact.usageSampleCount} usage sample(s))` : ""} · plugin payload chars=${audit.estimated.pluginPayload.totalChars} (est ~${audit.estimated.pluginPayload.totalEstimatedTokens} tokens, chars/4) · exact model-call count unavailable · host prompt/rules/skills unavailable`,
    )
  }
  lines.push(`Recent events: ${result.events.last.map((event) => event.type).join(" -> ")}`)
  return lines.join("\n")
}

export function buildToolSpecs(runtime: HarmesRuntime, managedLimits: ManagedLimits = {}): ToolSpec[] {
  const caller = async (sessionID: string) => runtime.resolveCaller(sessionID)

  return [
    {
      name: "observe",
      description:
        "Call first for goal, members, tasks, budget, messages. afterEventSeq: task changes; afterSeq: newer messages; markRead:true returns+acks bodies; includeEvidence/taskIDs re-fetch evidence.",
      input: object({
        afterSeq: optional(S.number()),
        afterEventSeq: optional(S.number()),
        markRead: optional(S.boolean()),
        includeEvidence: optional(S.boolean()),
        taskIDs: optional(array(S.string())),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const view = await runtime.observe(teamID, memberID, {
          afterSeq: input.afterSeq,
          afterEventSeq: input.afterEventSeq,
          markRead: input.markRead,
          includeEvidence: input.includeEvidence,
          taskIDs: input.taskIDs,
        })
        return { output: { view }, content: renderView(view, teamID) }
      },
    },
    {
      name: "message",
      description:
        "Direct message to one teammate: ask/answer, share context, agree. Recipient only.",
      input: object({
        to: S.nonEmptyString(),
        text: S.nonEmptyString(),
        refs: optional(array(S.string())),
        evidence: optional(S.string()),
        queue: optional(S.boolean()),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { message } = await runtime.send(teamID, memberID, {
          performative: "message",
          to: input.to,
          text: input.text,
          refs: input.refs,
          evidence: input.evidence,
          delivery: input.queue ? "queue" : "steer",
        })
        return {
          output: { messageID: message.id, to: message.to },
          content: `Sent ${message.id} to ${message.to.join(", ")}. Budget used: see team_observe.`,
        }
      },
    },
    {
      name: "broadcast",
      description:
        "Send to all other teammates: kind=broadcast (default) updates, finding (verified fact; evidence required), emergency (interrupt all; budget permitting). No trivia.",
      input: object({
        text: S.nonEmptyString(),
        kind: optional(S.literal("broadcast", "finding", "emergency")),
        refs: optional(array(S.string())),
        evidence: optional(S.string()),
        queue: optional(S.boolean()),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { message } = await runtime.send(teamID, memberID, {
          performative: input.kind ?? "broadcast",
          to: "ALL",
          text: input.text,
          refs: input.refs,
          evidence: input.evidence,
          delivery: input.queue ? "queue" : "steer",
        })
        return {
          output: { messageID: message.id, to: message.to },
          content: `Broadcast ${message.id} (${message.performative}) to ${message.to.join(", ")}.`,
        }
      },
    },
    {
      name: "create_task",
      description:
        "Add a task (observe first to avoid duplicates); deps done before claiming. Never create verification-only tasks: team_verify completed tasks directly. Critical budget blocks new tasks/messages.",
      input: object({
        title: S.nonEmptyString(),
        deps: optional(array(S.string())),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { task } = await runtime.addTask(teamID, memberID, { title: input.title, deps: input.deps })
        const warning = looksLikeVerificationTask(task.title)
          ? `\nNote: "${task.title}" looks like a verification-only task. Prefer team_verify directly on the completed task; a separate verification task adds its own complete + verify cycle and is rejected once a done task is waiting.`
          : ""
        return {
          output: { taskID: task.id },
          content: `Created task ${task.id}: ${task.title}${warning}`,
        }
      },
    },
    {
      name: "claim",
      description:
        "Claim an open task as owner; hold one at a time (release/complete first). Fails if taken or deps unfinished.",
      input: object({ task: S.nonEmptyString() }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { task } = await runtime.claim(teamID, memberID, input.task)
        return {
          output: { taskID: task.id, status: task.status },
          content: `You own ${task.id}: ${task.title}. Do the work, then call team_complete with a summary and evidence; another member must call team_verify before the team can finish.`,
        }
      },
    },
    {
      name: "release",
      description:
        "Give up a task you own (default: current) so another can take it, if it no longer matters or they are better placed.",
      input: object({
        task: optional(S.nonEmptyString()),
        reason: optional(S.string()),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { taskID } = await runtime.release(teamID, memberID, { taskID: input.task, reason: input.reason })
        return { output: { taskID, status: "open" }, content: `Released ${taskID}; it is open again.` }
      },
    },
    {
      name: "complete",
      description:
        "Mark a task you own done: summary + optional evidence (paths, commands, test output). Another member must verify it.",
      input: object({
        task: S.nonEmptyString(),
        summary: S.nonEmptyString(),
        evidence: optional(S.string()),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { state, task } = await runtime.complete(teamID, memberID, {
          taskID: input.task,
          summary: input.summary,
          evidence: input.evidence,
        })
        const reminder = task.verifyReminder
        const confirmation = reminder
          ? `${task.id} done. Verification reminder scheduled for ${reminder.memberIDs.join(", ")}.`
          : `${task.id} marked done and waiting for another member to verify it. Ask a teammate to run team_verify with concrete evidence.`
        const checks = state.tasks
          .filter((t) => t.status === "done" && t.owner !== memberID)
          .map((t) => `team_verify ${t.id}`)
        const next = checks.length
          ? `Ready for your independent review: ${checks.join(", ")}. Verify each with concrete evidence after checking the work.`
          : `No other member's work is ready for you to verify. No need to poll. If you have no other actionable work, you can end this turn and wait for a notification.`
        return {
          output: { taskID: task.id, status: task.status },
          content: `${confirmation}\n${next}`,
        }
      },
    },
    {
      name: "verify",
      description:
        "Verify another member's completed task with concrete evidence (output, test, file). Never verify your own task; call directly — no separate verification task.",
      input: object({
        task: S.nonEmptyString(),
        evidence: S.nonEmptyString(),
        note: optional(S.string()),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { state, task } = await runtime.verify(teamID, memberID, {
          taskID: input.task,
          evidence: input.evidence,
          note: input.note,
        })
        const wait = state.manager?.awaitingManagerSince !== undefined
          ? " Round verified. End this turn and wait for the manager; no need to poll."
          : ""
        return { output: { taskID: task.id, status: task.status }, content: `${task.id} verified.${wait}` }
      },
    },
    {
      name: "set_intent",
      description:
        "Share current work briefly so teammates see it on your team_observe member entry and avoid duplicates; update when plans change.",
      input: object({
        text: S.nonEmptyString(),
        task: optional(S.nonEmptyString()),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { member } = await runtime.setIntent(teamID, memberID, { text: input.text, taskID: input.task })
        return {
          output: { intent: member.intent ?? null },
          content: `Shared intent: ${member.intent?.text ?? input.text}${input.task ? ` (task ${input.task})` : ""}.`,
        }
      },
    },
    {
      name: "merge_task",
      description:
        "Merge a redundant same-work task into an active task (reason + evidence required): frees owner/locks, cancels source (supersededBy=into), rewrites dependents to target. Never merge unrelated tasks; target needs complete/verify.",
      input: object({
        task: S.nonEmptyString(),
        into: S.nonEmptyString(),
        reason: S.nonEmptyString(),
        evidence: S.nonEmptyString(),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { task, into } = await runtime.mergeTask(teamID, memberID, {
          taskID: input.task,
          into: input.into,
          reason: input.reason,
          evidence: input.evidence,
        })
        return {
          output: { taskID: task.id, status: task.status, supersededBy: into.id },
          content: `Merged ${task.id} into ${into.id}; ${task.id} is cancelled and ${into.id} remains active. Verify ${into.id} when it is done.`,
        }
      },
    },
    {
      name: "cancel_task",
      description:
        "Cancel a redundant/obsolete task with reason + evidence; fails if active tasks depend on it; cancelled tasks are ignored by completion.",
      input: object({
        task: S.nonEmptyString(),
        reason: S.nonEmptyString(),
        evidence: S.nonEmptyString(),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { task } = await runtime.cancelTask(teamID, memberID, {
          taskID: input.task,
          reason: input.reason,
          evidence: input.evidence,
        })
        return {
          output: { taskID: task.id, status: task.status },
          content: `Cancelled ${task.id}; completion now only requires active tasks to be verified.`,
        }
      },
    },
    {
      name: "request_help",
      description:
        "Ask other members for help on a task; say concretely what you need.",
      input: object({
        task: S.nonEmptyString(),
        text: S.nonEmptyString(),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { message } = await runtime.send(teamID, memberID, {
          performative: "request_help",
          to: "ALL",
          text: input.text,
          refs: [input.task],
        })
        return { output: { messageID: message.id }, content: `Requested help for ${input.task} from ${message.to.join(", ")}.` }
      },
    },
    {
      name: "offer_help",
      description:
        "Offer help on another member's task; everyone receives it, owner decides.",
      input: object({
        task: S.nonEmptyString(),
        text: optional(S.string()),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { message } = await runtime.send(teamID, memberID, {
          performative: "offer_help",
          to: "ALL",
          text: input.text?.trim() || `I have capacity and can help with ${input.task}.`,
          refs: [input.task],
        })
        return { output: { messageID: message.id }, content: `Offered help on ${input.task}.` }
      },
    },
    {
      name: "propose",
      description:
        "Propose a plan, approach or decision; others decide whether to follow, and it changes no task by itself.",
      input: object({
        text: S.nonEmptyString(),
        refs: optional(array(S.string())),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { message } = await runtime.send(teamID, memberID, {
          performative: "proposal",
          to: "ALL",
          text: input.text,
          refs: input.refs,
        })
        return { output: { messageID: message.id }, content: `Proposal ${message.id} sent to ${message.to.join(", ")}.` }
      },
    },
    {
      name: "challenge",
      description:
        "Challenge a claim, task or plan you believe is wrong; evidence required (observable fact, test result or file ref). Send to all or one.",
      input: object({
        text: S.nonEmptyString(),
        evidence: S.nonEmptyString(),
        refs: optional(array(S.string())),
        to: optional(S.nonEmptyString()),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { message } = await runtime.send(teamID, memberID, {
          performative: "challenge",
          to: input.to ?? "ALL",
          text: input.text,
          refs: input.refs,
          evidence: input.evidence,
        })
        return { output: { messageID: message.id, to: message.to }, content: `Challenge ${message.id} sent to ${message.to.join(", ")}.` }
      },
    },
    {
      name: "handoff",
      description:
        "Hand a task you own to another member with context (done, remaining, pitfalls); they become owner immediately.",
      input: object({
        task: S.nonEmptyString(),
        to: S.nonEmptyString(),
        note: S.nonEmptyString(),
      }),
      output: S.any(),
      permission: "harmes_team_handoff",
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { task, message } = await runtime.handoff(teamID, memberID, {
          taskID: input.task,
          to: input.to,
          note: input.note,
        })
        return {
          output: { taskID: task.id, owner: task.owner, messageID: message.id },
          content: `Handed ${task.id} to ${task.owner}; handoff note sent as ${message.id}.`,
        }
      },
    },
    {
      name: "goal",
      description:
        "Re-read the shared goal and acceptance criteria (the user can change them; version shows changes).",
      input: object({}),
      output: S.any(),
      async run(_input, sessionID) {
        const { teamID } = await caller(sessionID)
        const state = await runtime.get(teamID)
        return {
          output: { goal: state.goal, status: state.status },
          content: `Goal v${state.goal.version}: ${state.goal.objective}\nAcceptance:\n${state.goal.acceptance
            .map((item, i) => `${i + 1}. ${item}`)
            .join("\n")}`,
        }
      },
    },
    {
      name: "create",
      description:
        `New: objective+acceptance, ongoing:true for reuse; handoverFrom: ended team ID. Only the creator manages it. Reuse ongoing: teamID+tasks to add, teamID+finish:true to settle. Tasks size team (2–${MAX_MANAGED_MEMBERS}); else 3. 200000 each excluding cache reads or shared tokenBudget.`,
      input: object({
        teamID: optional(S.nonEmptyString()),
        finish: optional(S.literal(true)),
        ongoing: optional(S.boolean()),
        handoverFrom: optional(S.nonEmptyString()),
        objective: optional(S.nonEmptyString()),
        acceptance: optional(array(S.nonEmptyString())),
        constraints: optional(array(S.string())),
        members: optional(S.positiveInt()),
        memberNames: optional(array(S.nonEmptyString())),
        tasks: optional(
          array(
            object({
              title: S.nonEmptyString(),
              deps: optional(array(S.string())),
            }, { strict: true }),
          ),
        ),
        tokenBudget: optional(S.positiveInt()),
        memberTokenBudget: optional(S.positiveInt()),
        maxMessages: optional(S.positiveInt()),
        agent: optional(S.nonEmptyString()),
        model: optional(S.any()),
      }, { strict: true }),
      output: S.any(),
      permission: "harmes_team_manage",
      async run(input, sessionID) {
        // Keep one object schema for tool providers, but never fall through from an
        // ambiguous continuation to spawning a team, or silently change its limits.
        if (input.teamID !== undefined) {
          const action = input.finish === true ? "finish" : "tasks"
          if (input[action] === undefined || Object.keys(input).some((key) => key !== "teamID" && key !== action)) {
            throw new TeamError("invalid_input", "Use teamID with either tasks or finish:true, without new-team settings")
          }
          if (input.finish === true) {
            const state = await runtime.managerFinish(input.teamID, sessionID)
            return {
              output: { teamID: state.id, status: state.status },
              content: `Team ${state.id} is ${state.status}. Wait for the settled team_result before reporting the outcome.`,
            }
          }
          const { state, tasks } = await runtime.managerAddTasks(input.teamID, sessionID, input.tasks)
          return {
            output: {
              teamID: state.id,
              status: state.status,
              tasks: tasks.map(({ id, title, status, deps }) => ({ id, title, status, deps })),
              members: state.members.map(({ id, name, sessionID }) => ({ id, name, sessionID })),
            },
            content: `Posted ${tasks.map((t) => t.id).join(", ")} for members to claim on ${state.id} (${state.members.length} members). Existing sessions and usage retained. ${ongoingHint(state.id)}`,
          }
        }
        if (input.finish !== undefined || input.objective === undefined || input.acceptance === undefined) {
          throw new TeamError("invalid_input", "New teams require objective and acceptance. To append tasks or finish, provide the existing teamID.")
        }
        const state = await runtime.createManagedTeam(sessionID, input, managedLimits)
        const perMember = state.budget.memberTokenBudget === undefined ? undefined : {
          memberTokenBudget: state.budget.memberTokenBudget,
          memberTokensUsed: budgetUsed(state),
          tokensObserved: state.budget.tokensObserved,
        }
        const budget = {
          tokenBudget: state.budget.tokenBudget,
          maxMessages: state.budget.maxMessages,
          ...perMember,
        }
        return {
          output: {
            teamID: state.id,
            status: state.status,
            members: state.members.map((member) => ({ id: member.id, name: member.name, sessionID: member.sessionID })),
            maxMembers: state.manager?.maxMembers,
            ...(state.manager?.ongoing ? { ongoing: true } : {}),
            ...(input.handoverFrom ? { handoverFrom: input.handoverFrom } : {}),
            budget,
          },
          content:
            `Created Harmes team ${state.id} with ${state.members.length} independent members: ${state.members
              .map((member) => `${member.id}=${member.name} (${member.sessionID})`)
              .join(", ")}.\n` +
            `New tasks can grow this team to ${state.manager?.maxMembers} members.\n` +
            (state.manager?.ongoing ? `Ongoing: waits after peer verification. ${ongoingHint(state.id)}\n` : "") +
            (input.handoverFrom ? `Included a work summary from ${input.handoverFrom}.\n` : "") +
            (perMember ? `Budget: ${memberBudgetText(perMember)} · up to ${budget.maxMessages} messages.\n`
              : `Budget: at most ${budget.tokenBudget} observed tokens and ${budget.maxMessages} messages.\n`) +
            `The team received the shared goal and will work autonomously. Use team_status ${state.id} to follow progress, ` +
            `team_pause/team_resume/team_cancel to control it, and team_result ${state.id} for the final deliverable, cost and collaboration record. ` +
            `The final result is also delivered to this session automatically when the team ends.`,
        }
      },
    },
    {
      name: "list",
      description:
        "Manager-only: list teams created by this session (status, task counts, budget usage, result delivery).",
      input: object({}),
      output: S.any(),
      permission: "harmes_team_manage",
      async run(_input, sessionID) {
        const teams = await runtime.listManaged(sessionID)
        const active: string[] = []
        const ended: string[] = []
        for (const { teamID, status, reward, tasks, budget, objective, ongoing, awaitingManagerSince } of teams) {
          const isActive = status === "running" || status === "paused" || status === "finalizing"
          const goal = Array.from(objective.trim().replace(/\s+/g, " "))
          const summary = goal.length > 80 ? `${goal.slice(0, 79).join("")}…` : goal.join("")
          const counts = `未领 ${tasks.open} · 未提交 ${tasks.claimed} · 待验 ${tasks.done}`
          const handover = !isActive && tasks.open + tasks.claimed + tasks.done > 0
            ? " · 重开前先查 team_result handover:true"
            : ""
          const rows = isActive ? active : ended
          const reuse = ongoing && status === "running"
            ? ` · 持续团队${awaitingManagerSince !== undefined ? "待管理器确认" : ""}：team_create 使用 teamID + tasks 追加，互验后可用 teamID + finish:true 结算`
            : ""
          rows.push(
            `- ${teamID} [${status}${reward !== undefined ? ` · reward ${reward}` : ""}] ${summary}` +
              ` · 互验 ${tasks.verified}/${tasks.total} · ${isActive ? "" : "结束时快照："}${counts}` +
              ` · ${memberBudgetText(budget) ?? `tokens ${budget.tokensObserved}/${budget.tokenBudget}`} · messages ${budget.messagesSpent}/${budget.maxMessages}${handover}${reuse}`,
          )
        }
        const content =
          teams.length === 0
            ? "You manage no Harmes teams yet. Call team_create to start one."
            : [`活跃团队（${active.length}）`, ...active, `已结束团队（${ended.length}）`, ...ended].join("\n")
        return { output: { teams }, content }
      },
    },
    {
      name: "status",
      description:
        "Manager-only: show one team's goal, members, tasks/owners/evidence/verifiers, budget, locks, reuse options and result delivery.",
      input: object({ teamID: S.nonEmptyString() }),
      output: S.any(),
      permission: "harmes_team_manage",
      async run(input, sessionID) {
        const view = await runtime.managerStatus(input.teamID, sessionID)
        return { output: { team: view }, content: renderManagerStatus(view) }
      },
    },
    {
      name: "pause",
      description:
        "Manager-only: pause one of your teams: active members interrupted, mutations rejected, state kept for team_resume.",
      input: object({ teamID: S.nonEmptyString(), reason: optional(S.string()) }),
      output: S.any(),
      permission: "harmes_team_manage",
      async run(input, sessionID) {
        const state = await runtime.managerPause(input.teamID, sessionID, input.reason)
        return {
          output: { teamID: state.id, status: state.status, reason: state.reason ?? null },
          content: `Team ${state.id} is ${state.status}${state.reason ? ` (${state.reason})` : ""}. Use team_resume ${state.id} to continue.`,
        }
      },
    },
    {
      name: "resume",
      description: "Manager-only: resume a paused team; members wake to re-read shared state and continue.",
      input: object({ teamID: S.nonEmptyString() }),
      output: S.any(),
      permission: "harmes_team_manage",
      async run(input, sessionID) {
        const state = await runtime.managerResume(input.teamID, sessionID)
        return { output: { teamID: state.id, status: state.status }, content: `Team ${state.id} is ${state.status} again.` }
      },
    },
    {
      name: "cancel",
      description:
        "Manager-only: cancel one of your teams: reward 0, member sessions interrupted/offline, final result delivered here.",
      input: object({ teamID: S.nonEmptyString(), reason: optional(S.string()) }),
      output: S.any(),
      permission: "harmes_team_manage",
      async run(input, sessionID) {
        const state = await runtime.managerCancel(input.teamID, sessionID, input.reason)
        return {
          output: { teamID: state.id, status: state.status, reward: state.reward ?? 0 },
          content: `Team ${state.id} is ${state.status} (reward ${state.reward ?? 0}). Use team_result ${state.id} for the final record.`,
        }
      },
    },
    {
      name: "result",
      description:
        "Manager-only: get the full structured team result, including task evidence, usage, costs and events. Use handover:true for a read-only summary of acceptance and unresolved tasks.",
      input: object({ teamID: S.nonEmptyString(), handover: optional(S.boolean()) }),
      output: S.any(),
      permission: "harmes_team_manage",
      async run(input, sessionID) {
        const result = await runtime.managerResult(input.teamID, sessionID)
        return { output: { result }, content: input.handover === true ? renderHandover(result) : renderResult(result) }
      },
    },
    {
      name: "record_acceptance",
      description:
        "Manager-only: record independent acceptance (passed/failed/insufficient) with concrete evidence; persisted for team_result/panel, never changes reward, never record unverified results.",
      input: object({
        teamID: S.nonEmptyString(),
        status: S.literal("passed", "failed", "insufficient"),
        summary: S.nonEmptyString(),
        evidence: optional(S.string()),
        task: optional(S.nonEmptyString()),
      }),
      output: S.any(),
      permission: "harmes_team_manage",
      async run(input, sessionID) {
        const { record } = await runtime.recordAcceptance(input.teamID, sessionID, {
          status: input.status,
          summary: input.summary,
          evidence: input.evidence,
          taskID: input.task,
        })
        return {
          output: { record },
          content: `Recorded independent acceptance [${record.status}] for team ${input.teamID}: ${record.summary}`,
        }
      },
    },
    {
      name: "lock_file",
      description:
        "Reserve a path before editing; another active member's lock rejects (file_locked); re-lock refreshes note/task. Auto-releases on task complete/release/handoff or offline; bind task=<owned task>.",
      input: object({
        path: S.nonEmptyString(),
        task: optional(S.nonEmptyString()),
        note: optional(S.string()),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { lock, created } = await runtime.lockFile(teamID, memberID, { path: input.path, task: input.task, note: input.note })
        return {
          output: { path: lock.path, owner: lock.owner, taskID: lock.taskID ?? null, created },
          content: `${created ? "Locked" : "Already holding lock on"} ${lock.path}${lock.taskID ? ` (task ${lock.taskID})` : ""}. Release it with team_unlock_file when you are done editing.`,
        }
      },
    },
    {
      name: "unlock_file",
      description:
        "Release one lock you hold (give path) or all your locks (omit path). Owner only; also auto-released on bound task complete/release or offline.",
      input: object({ path: optional(S.nonEmptyString()) }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { paths } = await runtime.unlockFile(teamID, memberID, { path: input.path })
        return {
          output: { paths },
          content: paths.length === 0 ? "You hold no file locks." : `Released: ${paths.join(", ")}.`,
        }
      },
    },
  ]
}
