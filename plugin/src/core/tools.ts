/**
 * team_* tool definitions.
 *
 * The runtime never acts on a member's behalf: these tools only expose infrastructure
 * (read state, create/claim/release/complete/verify tasks, send messages, hand off tasks).
 * Choosing what to do with them is left to the model.
 */

import { S, array, object, optional, type Schema } from "./schema.ts"
import type { HarmesRuntime, ManagedLimits, ManagerStatusView, TeamResultView, TeamView } from "./runtime.ts"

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
      if (t.summary) lines.push(`    summary: ${t.summary}`)
      if (t.evidence) lines.push(`    evidence: ${t.evidence}`)
      if (t.verifyEvidence) lines.push(`    verification: ${t.verifyEvidence}`)
    }
  }
  const observedNote = view.budget.usage ? "real session usage growth, includes cache reads" : "host reports no usage"
  lines.push(
    `Budget: messages ${view.budget.messagesSpent}/${view.budget.maxMessages} · observed tokens ${view.budget.tokensObserved}/${view.budget.tokenBudget} (${observedNote}; not money) · message-size estimate ${view.budget.messageUnits} units (audit only, not tokens)`,
  )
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
  if (view.recentMessages.length > 0) {
    lines.push("Recent messages:")
    for (const m of view.recentMessages) {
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
    if (task.summary) lines.push(`    summary: ${task.summary}`)
    if (task.evidence) lines.push(`    evidence: ${task.evidence}`)
    if (task.verifyEvidence) lines.push(`    verification: ${task.verifyEvidence}`)
  }
  lines.push(
    `Members: ${result.members.map((m) => `${m.id}=${m.name} [${m.status}] tokens=${m.tokensObserved}`).join(", ")}`,
  )
  lines.push(
    `Cost: observed tokens ${result.budget.tokensObserved}/${result.budget.tokenBudget} (not money) · messages ${result.budget.messagesSpent}/${result.budget.maxMessages} · message-size estimate ${result.budget.messageUnits} units (audit only)`,
  )
  const perf = Object.entries(result.collaboration.byPerformative)
    .map(([key, count]) => `${key}=${count}`)
    .join(", ")
  lines.push(
    `Collaboration: ${result.collaboration.messages} messages${perf ? ` (${perf})` : ""} · ${result.collaboration.handoffs} handoffs · ${result.collaboration.readReceipts} read receipts · ${result.events.total} events`,
  )
  lines.push(`Recent events: ${result.events.last.map((event) => event.type).join(" -> ")}`)
  return lines.join("\n")
}

export function buildToolSpecs(runtime: HarmesRuntime, managedLimits: ManagedLimits = {}): ToolSpec[] {
  const caller = async (sessionID: string) => runtime.resolveCaller(sessionID)

  return [
    {
      name: "observe",
      description:
        "Read the shared team state: goal and acceptance criteria, members and their current tasks, all tasks, remaining budget, recent messages, and how many messages addressed to you are still unread. Call this first and whenever you need to re-orient. Pass markRead:true to record read receipts for your unread messages (does not cost message budget).",
      input: object({ afterSeq: optional(S.number()), markRead: optional(S.boolean()) }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const view = await runtime.observe(teamID, memberID, { afterSeq: input.afterSeq, markRead: input.markRead })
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
        "Add a task to the shared task list. Create tasks for work you believe the team needs; you do not have to claim them yourself. deps lists task ids that must be done before the task can be claimed.",
      input: object({
        title: S.nonEmptyString(),
        deps: optional(array(S.string())),
      }),
      output: S.any(),
      async run(input, sessionID) {
        const { teamID, memberID } = await caller(sessionID)
        const { task } = await runtime.addTask(teamID, memberID, { title: input.title, deps: input.deps })
        return { output: { taskID: task.id }, content: `Created task ${task.id}: ${task.title}` }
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
        "Verify a task completed by another member. You must give concrete evidence of how you checked it (command output, test result, inspected file). You cannot verify your own task.",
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
        "Create a Harmes team of independent agent sessions that share one goal and work it out themselves (no preset division of labour). Use this when the user asks for Harmes / a team to build or investigate something substantial. Only the session that creates the team can manage it afterwards; team members cannot create nested teams; one active team per session by default. Members inherit your agent/model unless overridden. Returns the teamID and member sessions; progress arrives automatically and the final result is delivered to this session when the team ends.",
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
        "Get the full result of one of your teams: status and reward, goal, every task with summary/evidence/verifier, members and token usage, budget cost, collaboration statistics and recent events. Works while running (current snapshot) and after the team ends (final result).",
      input: object({ teamID: S.nonEmptyString() }),
      output: S.any(),
      permission: "harmes_team_manage",
      async run(input, sessionID) {
        const result = await runtime.managerResult(input.teamID, sessionID)
        return { output: { result }, content: renderResult(result) }
      },
    },
    {
      name: "lock_file",
      description:
        "Reserve a file or directory path before editing it, so two members do not overwrite each other's changes. A path locked by another active member is rejected with file_locked; re-locking a path you already own refreshes its note/task. Locks are released automatically when the owning task is completed/released, when the task is handed off (transferred to the new owner), or when you go offline. Pass task to bind the lock to a task you own.",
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
