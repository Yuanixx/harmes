/**
 * team_* tool definitions.
 *
 * The runtime never acts on a member's behalf: these tools only expose infrastructure
 * (read state, create/claim/release/complete/verify tasks, send messages, hand off tasks).
 * Choosing what to do with them is left to the model.
 */

import { S, array, object, optional, type Schema } from "./schema.ts"
import {
  formatOutcomeLine,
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
            m.usage ? ` tokens=${m.usage.tokensObserved}` : ""
          }${m.unread > 0 ? ` unread=${m.unread}` : ""}`,
      )
      .join(", ")}`,
  )
  if (view.tasks.length === 0) {
    lines.push("Tasks: none yet — create one with team_create_task")
  } else {
    lines.push("Tasks:")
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
  const observedNote = view.budget.usage ? "real session growth, incl. cache reads" : "host reports no usage"
  const reserve = view.budget.reservation
  const reserveNote =
    reserve.method === "recent-usage-deltas"
      ? ` · phase ${view.budget.phase} · safe-remaining estimate ${view.budget.safeRemainingTokens} (estimated reserve ${reserve.totalReserve}; advisory)`
      : ` · phase ${view.budget.phase}`
  lines.push(
    `Budget: messages ${view.budget.messagesSpent}/${view.budget.maxMessages} · observed tokens ${view.budget.tokensObserved}/${view.budget.tokenBudget} (${observedNote}; not money) · remaining ${view.budget.remainingTokens}${reserveNote} · pressure ${view.budget.pressure} · message-size estimate ${view.budget.messageUnits} (audit only)`,
  )
  if (view.budget.pressure === "critical") {
    lines.push(
      "Budget critical: new tasks are blocked; member messages are also blocked. Close the loop now: complete/verify existing tasks and merge or cancel redundant tasks with evidence.",
    )
  } else if (view.budget.pressure === "warning") {
    lines.push("Budget warning: prioritize closing — verify completed tasks, merge/cancel duplicates, avoid new work or long broadcasts.")
  }
  if (view.outcome) lines.push(formatOutcomeLine(view.outcome))
  const held = view.you ? view.tasks.find((t) => t.owner === view.you!.id && t.status === "claimed") : undefined
  if (held) {
    lines.push(
      `You currently own ${held.id} [${held.status}]. When the work is done, call team_complete with a summary and evidence; another member must then call team_verify.`,
    )
  }
  if (view.read) {
    lines.push(
      `Marked read: ${view.read.count}${view.read.count > 0 ? ` (${view.read.messageIDs.join(", ")})` : ""}`,
    )
  }
  if (view.unread.count > 0) {
    lines.push(
      `Unread for you: ${view.unread.count} (${view.unread.messageIDs.join(", ")}) — call team_observe with markRead:true to read and acknowledge them.`,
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
    for (const m of shownMessages) {
      const refs = m.refs.length > 0 ? ` refs=[${m.refs.join(",")}]` : ""
      const readBy = m.readBy.length > 0 ? ` readBy=[${m.readBy.join(",")}]` : ""
      lines.push(
        `- #${m.seq} ${m.from} -> ${m.to.join(",")} (${m.performative})${refs}${readBy}: ${m.text.replace(/\s+/g, " ").slice(0, 160)}`,
      )
    }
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

export function renderManagerStatus(view: ManagerStatusView): string {
  const lines = [renderView(view, view.teamID)]
  lines.push(
    `Manager session: ${view.manager.sessionID}${view.manager.agent ? ` (agent ${view.manager.agent})` : ""}${
      view.manager.resultDeliveredAt ? ` · result delivered at ${new Date(view.manager.resultDeliveredAt).toISOString()}` : ""
    }${view.manager.resultDeliveryError ? ` · result delivery failed: ${view.manager.resultDeliveryError}` : ""}`,
  )
  lines.push(`Created ${new Date(view.createdAt).toISOString()} · updated ${new Date(view.updatedAt).toISOString()}`)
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
    `Members: ${result.members.map((m) => `${m.id}=${m.name} [${m.status}] tokens=${m.tokensObserved}`).join(", ")}`,
  )
  lines.push(
    `Cost: observed tokens ${result.budget.tokensObserved}/${result.budget.tokenBudget} (not money) · messages ${result.budget.messagesSpent}/${result.budget.maxMessages} · message-size estimate ${result.budget.messageUnits} units (audit only)`,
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
        "Read shared state: goal, members/intents, tasks/closures, budget pressure/remaining, unread count and messages. Call first and to re-orient. markRead:true returns and acknowledges unread bodies in this same response (not message budget); afterSeq=<last message seq> fetches newer/history messages; includeEvidence:true or taskIDs:[...] re-fetches verified task evidence on demand.",
      input: object({
        afterSeq: optional(S.number()),
        markRead: optional(S.boolean()),
        includeEvidence: optional(S.boolean()),
        taskIDs: optional(array(S.string())),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const view = await runtime.observe(teamID, memberID, {
          afterSeq: input.afterSeq,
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
        "Send a direct message to one teammate. Use it to ask a question, answer one, share context or agree on something. Only the recipient receives it.",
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
        "Send one message to every other teammate. kind=broadcast (default) for updates, kind=finding for a verified fact (evidence required), kind=emergency to interrupt everyone (budget permitting). Do not broadcast trivia.",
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
        "Add a shared task (check team_observe first to avoid duplicates). deps = task ids that must be done before claiming. Never create verification-only tasks: call team_verify directly on a completed task. At critical budget pressure new tasks and member messages are blocked.",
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
        "Claim an open task so you are its owner. You can hold one task at a time; release or complete it before claiming another. Fails if the task is taken or its dependencies are unfinished.",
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
        "Give up a task you own (defaults to your current task) so someone else can take it. Use it when the work no longer matters or another teammate is better placed to finish it.",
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
        "Mark a task you own as done, with a summary of what was done and optional evidence (paths, commands, test output). Another member must still verify it.",
      input: object({
        task: S.nonEmptyString(),
        summary: S.nonEmptyString(),
        evidence: optional(S.string()),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { task } = await runtime.complete(teamID, memberID, {
          taskID: input.task,
          summary: input.summary,
          evidence: input.evidence,
        })
        return {
          output: { taskID: task.id, status: task.status },
          content: `${task.id} marked done and waiting for another member to verify it. Ask a teammate to run team_verify with concrete evidence.`,
        }
      },
    },
    {
      name: "verify",
      description:
        "Verify a task completed by another member. You must give concrete evidence of how you checked it (command output, test result, inspected file). You cannot verify your own task. Call this directly on a completed task; never create a separate verification task.",
      input: object({
        task: S.nonEmptyString(),
        evidence: S.nonEmptyString(),
        note: optional(S.string()),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { task } = await runtime.verify(teamID, memberID, {
          taskID: input.task,
          evidence: input.evidence,
          note: input.note,
        })
        return { output: { taskID: task.id, status: task.status }, content: `${task.id} verified.` }
      },
    },
    {
      name: "set_intent",
      description:
        "Share what you are doing right now with the team (short, concrete, e.g. 'solving task t2; will verify t3 next'). Teammates see it in team_observe (world.intents) and can avoid duplicate work. Update it whenever your plan changes.",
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
        "Merge a redundant task into an active task covering the same work (reason + concrete evidence required). Frees owner/locks, marks the source cancelled (supersededBy=into), and rewrites dependents to the target. Never merge unrelated tasks; the target still needs completion/verification.",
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
        "Cancel a redundant/obsolete task with a reason and concrete evidence. Fails while active tasks depend on it; cancelled tasks stay in history and are ignored by team completion.",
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
        "Ask the other members for help with a task (usually yours). Everyone receives it. Say concretely what you need.",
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
        "Offer to help another member with a task. Everyone receives it; the owner decides whether to accept.",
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
        "Propose a plan, approach or decision to the team. Others decide for themselves whether to follow it; a proposal does not change any task by itself.",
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
        "Challenge a claim, task or plan you believe is wrong. You MUST include evidence (a reproducible observation, test result or file reference). Send to everyone or to one member.",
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
        "Hand a task you own to another member, with the context they need (what is done, what remains, pitfalls). The recipient becomes the owner immediately.",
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
        "Read the shared goal and acceptance criteria again (it can be changed by the user while you work; the version number tells you whether it changed).",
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
        "Create a Harmes team of independent member sessions sharing one goal (no preset division of labour). Only the creating session manages it; members cannot nest teams. Members inherit your agent/model unless overridden. Returns teamID/members; the final result is delivered to this session once settlement finishes.",
      input: object({
        objective: S.nonEmptyString(),
        acceptance: array(S.nonEmptyString()),
        constraints: optional(array(S.string())),
        members: optional(S.positiveInt()),
        memberNames: optional(array(S.nonEmptyString())),
        tasks: optional(
          array(
            object({
              title: S.nonEmptyString(),
              deps: optional(array(S.string())),
            }),
          ),
        ),
        tokenBudget: optional(S.positiveInt()),
        maxMessages: optional(S.positiveInt()),
        agent: optional(S.nonEmptyString()),
        model: optional(S.any()),
      }),
      output: S.any(),
      permission: "harmes_team_manage",
      async run(input, sessionID) {
        const state = await runtime.createManagedTeam(sessionID, input, managedLimits)
        return {
          output: {
            teamID: state.id,
            status: state.status,
            members: state.members.map((member) => ({ id: member.id, name: member.name, sessionID: member.sessionID })),
            budget: {
              tokenBudget: state.budget.tokenBudget,
              maxMessages: state.budget.maxMessages,
            },
          },
          content:
            `Created Harmes team ${state.id} with ${state.members.length} independent members: ${state.members
              .map((member) => `${member.id}=${member.name} (${member.sessionID})`)
              .join(", ")}.\n` +
            `Budget: at most ${state.budget.tokenBudget} observed tokens and ${state.budget.maxMessages} messages.\n` +
            `The team received the shared goal and will work autonomously. Use team_status ${state.id} to follow progress, ` +
            `team_pause/team_resume/team_cancel to control it, and team_result ${state.id} for the final deliverable, cost and collaboration record. ` +
            `The final result is also delivered to this session automatically when the team ends.`,
        }
      },
    },
    {
      name: "list",
      description:
        "List the Harmes teams created by this session, with status, task counts, budget usage and whether the final result was delivered. Only your own teams are shown.",
      input: object({}),
      output: S.any(),
      permission: "harmes_team_manage",
      async run(_input, sessionID) {
        const teams = await runtime.listManaged(sessionID)
        const content =
          teams.length === 0
            ? "You manage no Harmes teams yet. Call team_create to start one."
            : teams
                .map(
                  (team) =>
                    `- ${team.teamID} [${team.status}${team.reward !== undefined ? ` · reward ${team.reward}` : ""}] tasks ${team.tasks.verified}/${team.tasks.total} verified · tokens ${team.budget.tokensObserved}/${team.budget.tokenBudget} · messages ${team.budget.messagesSpent}/${team.budget.maxMessages} · ${team.objective}`,
                )
                .join("\n")
        return { output: { teams }, content }
      },
    },
    {
      name: "status",
      description:
        "Show the current state of one of your teams: goal, members and status, tasks with owners/evidence/verifiers, budget usage, recent messages, file locks, and whether the final result has been delivered. Only the session that created the team can call it.",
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
        "Pause one of your teams: every active member is interrupted, mutations are rejected, and state is kept so team_resume can continue later.",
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
      description: "Resume one of your paused teams: members are woken with a notice to re-read the shared state and continue.",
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
        "Cancel one of your teams: it becomes cancelled with reward 0, every member session is interrupted and marked offline, and the final result is delivered to this session.",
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
        "Get a team's structured result/current snapshot: status/reward, separated outcome (delivery/collaboration/budget), tasks with evidence/verifiers/closures, independent acceptance, members/usage/cost, contextCost audit, collaboration stats and recent events.",
      input: object({ teamID: S.nonEmptyString() }),
      output: S.any(),
      permission: "harmes_team_manage",
      async run(input, sessionID) {
        const result = await runtime.managerResult(input.teamID, sessionID)
        return { output: { result }, content: renderResult(result) }
      },
    },
    {
      name: "record_acceptance",
      description:
        "Manager-only: record an explicit independent acceptance result (passed/failed/insufficient) with concrete evidence. Persisted on team state and surfaced by team_result/panel; never changes reward, never record an unverified result.",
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
        "Reserve a file/directory before editing so teammates do not collide. A path locked by another active member is rejected (file_locked); re-locking refreshes note/task. Releases on task complete/release/handoff or offline; bind task=<owned task>.",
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
        "Release a file lock you hold (give path), or release every lock you hold (omit path). Only the owner can release a lock; locks are also released automatically when the bound task completes/releases or you go offline.",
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
