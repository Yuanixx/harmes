/**
 * team_* tool definitions.
 *
 * The runtime never acts on a member's behalf: these tools only expose infrastructure
 * (read state, create/claim/release/complete/verify tasks, send messages, hand off tasks).
 * Choosing what to do with them is left to the model.
 */

import { S, array, object, optional, type Schema } from "./schema.ts"
import type { HarmesRuntime, TeamView } from "./runtime.ts"

export interface ToolResult {
  output: Record<string, unknown>
  content: string
}

export interface ToolSpec {
  name: string
  description: string
  input: Schema<any>
  output: Schema<any>
  /** Permission action asserted through `ctx.permission.assert` before the handler runs. */
  permission?: string
  run(input: any, callerSessionID: string): Promise<ToolResult>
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
  return lines.join("\n")
}

export function buildToolSpecs(runtime: HarmesRuntime): ToolSpec[] {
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
  ]
}
