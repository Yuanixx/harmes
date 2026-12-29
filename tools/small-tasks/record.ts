/**
 * Evidence recorder for the small synthetic collaboration tasks.
 *
 * Writes one reviewable bundle per task run:
 *   state.json, events.jsonl, messages.jsonl, usage-samples.jsonl, acceptance.json,
 *   evidence.json, SUMMARY.md
 *
 * Result metrics (team status / reward / acceptance / tokens / messages) and collaboration
 * metrics (ownership, non-author verification, message counts, active members) are recorded in
 * separate sections and never collapsed into one opaque score.
 */

import { mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

import type { TeamState } from "../../plugin/src/core/types.ts"
import { fileManifest } from "../first-task/record.ts"
import type { SmallTaskAcceptanceReport } from "./accept.ts"
import { TASKS, type SmallTaskID } from "./contracts.ts"

export interface SmallEvidenceMeta {
  mode: string
  driver: string
  runID?: string
  models?: unknown
  notes?: string[]
  startedAt?: number
  finishedAt?: number
  wallMs?: number
}

export interface WriteSmallEvidenceInput {
  outDir: string
  taskID: SmallTaskID
  state: TeamState
  acceptance: SmallTaskAcceptanceReport
  workspaceDir: string
  meta: SmallEvidenceMeta
}

function countBy(values: string[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const value of values) out[value] = (out[value] ?? 0) + 1
  return out
}

export function writeSmallEvidenceBundle(input: WriteSmallEvidenceInput): {
  outDir: string
  files: string[]
  evidence: Record<string, any>
} {
  const { state, acceptance, meta, taskID } = input
  const spec = TASKS[taskID]
  const outDir = resolve(input.outDir)
  mkdirSync(outDir, { recursive: true })
  const runID = meta.runID ?? state.id
  const manifest = fileManifest(resolve(input.workspaceDir))
  const usageSamples = state.events
    .filter((event) => event.type === "usage.sampled")
    .map((event) => ({ seq: event.seq, at: event.at, ...(event.data ?? {}) }))
  const messageUnits =
    typeof state.budget.messageUnits === "number" ? state.budget.messageUnits : (state.budget.tokensSpent ?? 0)

  const tasksByStatus = countBy(state.tasks.map((task) => task.status))
  const messagesByPerformative = countBy(state.messages.map((message) => message.performative))
  const messagesBySender = countBy(state.messages.map((message) => message.from))
  const deliveryFailures = state.messages.reduce(
    (sum, message) => sum + message.deliveries.filter((delivery) => !delivery.ok).length,
    0,
  )
  const verifiedTasks = state.tasks.filter((task) => task.status === "verified").length
  const readReceipts = state.messages.reduce((sum, message) => sum + (message.reads?.length ?? 0), 0)
  const readsByMember = countBy(state.messages.flatMap((message) => (message.reads ?? []).map((read) => read.memberID)))
  const messagesFullyRead = state.messages.filter((message) =>
    message.to.every((memberID) => (message.reads ?? []).some((read) => read.memberID === memberID)),
  ).length
  const unreadMessages = state.messages.filter((message) =>
    message.to.some((memberID) => !(message.reads ?? []).some((read) => read.memberID === memberID)),
  ).length
  const nonAuthorVerifications = state.tasks.filter(
    (task) => task.verifiedBy !== undefined && task.owner !== undefined && task.verifiedBy !== task.owner,
  ).length
  const activeMembers = new Set<string>()
  for (const message of state.messages) {
    if (message.from !== "user") activeMembers.add(message.from)
  }
  for (const task of state.tasks) {
    if (task.owner) activeMembers.add(task.owner)
    if (task.verifiedBy) activeMembers.add(task.verifiedBy)
  }
  const startedAt = meta.startedAt ?? state.createdAt
  const finishedAt = meta.finishedAt ?? state.updatedAt

  const evidence: Record<string, any> = {
    schema: "harmes.small-task.evidence.v1",
    generatedAt: new Date().toISOString(),
    mode: meta.mode,
    runID,
    driver: meta.driver,
    models: meta.models ?? null,
    task: {
      id: spec.id,
      title: spec.title,
      objective: spec.objective,
      acceptance: spec.acceptance,
      constraints: spec.constraints,
      deliverable: spec.deliverable,
    },
    status: state.status,
    reward: state.reward ?? null,
    reason: state.reason ?? null,
    budget: { ...state.budget, messageUnits },
    usage: {
      mode: state.budget.usage ? "delta-v1" : "legacy",
      tokenBudget: state.budget.tokenBudget,
      tokensObserved: state.budget.tokensObserved,
      tokenSemantics: {
        source: "OpenCode Session.Info.tokens = input + output + reasoning + cache.read + cache.write",
        includesCacheRead: true,
        counting: "per-member session-lifetime cumulative growth since baseline; team total = sum of positive member deltas",
        unit: "tokens (count, not currency)",
      },
      costControl: {
        enforced: false,
        currency: "USD",
        reason: "no reliable monetary cost figure (aihub cost is 0); token counts are not converted to money",
      },
      samples: usageSamples.length,
      members: state.members.map((member) => ({
        id: member.id,
        sessionID: member.sessionID,
        baseline: member.usage?.baseline ?? null,
        lastObserved: member.usage?.lastObserved ?? null,
        tokensObserved: member.usage?.tokensObserved ?? 0,
        lastError: member.usage?.lastError ?? null,
      })),
    },
    timing: {
      startedAt,
      finishedAt,
      wallMs: meta.wallMs ?? Math.max(0, finishedAt - startedAt),
    },
    counts: {
      events: state.events.length,
      messages: state.messages.length,
      tasks: state.tasks.length,
    },
    // Result metrics: did the team solve the task within budget?
    result: {
      teamStatus: state.status,
      reward: state.reward ?? null,
      acceptanceOk: acceptance.ok,
      acceptanceChecks: acceptance.checks.map((check) => ({ id: check.id, ok: check.ok })),
      tasks: state.tasks.length,
      verifiedTasks,
      tokensObserved: state.budget.tokensObserved,
      tokenBudget: state.budget.tokenBudget,
      messagesSpent: state.budget.messagesSpent,
      maxMessages: state.budget.maxMessages,
    },
    // Collaboration metrics: how the work was divided, communicated and verified.
    collaboration: {
      members: state.members.length,
      distinctActiveMembers: activeMembers.size,
      tasksByStatus,
      taskOwners: state.tasks.map((task) => ({
        id: task.id,
        title: task.title,
        status: task.status,
        owner: task.owner ?? null,
        verifiedBy: task.verifiedBy ?? null,
      })),
      nonAuthorVerifications,
      messages: state.messages.length,
      messagesByPerformative,
      messagesBySender,
      deliveryFailures,
      // Read receipts (ADR-0009): delivery != read; receipts come from explicit `team_observe { markRead: true }`.
      readReceipts,
      readsByMember,
      messagesFullyRead,
      unreadMessages,
      handoffs: state.events.filter((event) => event.type === "task.handoff").length,
      helpMessages: state.messages.filter(
        (message) => message.performative === "request_help" || message.performative === "offer_help",
      ).length,
    },
    acceptance: {
      ok: acceptance.ok,
      checks: acceptance.checks,
      expected: acceptance.expected,
      observed: acceptance.observed,
    },
    workspace: {
      dir: resolve(input.workspaceDir),
      files: manifest.entries.length,
      bytes: manifest.bytes,
      truncated: manifest.truncated,
      manifest: manifest.entries,
    },
    notes: meta.notes ?? [],
    evidenceFiles: [
      "state.json",
      "events.jsonl",
      "messages.jsonl",
      "usage-samples.jsonl",
      "acceptance.json",
      "evidence.json",
      "SUMMARY.md",
    ],
  }

  writeFileSync(join(outDir, "state.json"), JSON.stringify(state, null, 2) + "\n", "utf8")
  writeFileSync(
    join(outDir, "events.jsonl"),
    state.events.map((event) => JSON.stringify(event)).join("\n") + (state.events.length > 0 ? "\n" : ""),
    "utf8",
  )
  writeFileSync(
    join(outDir, "messages.jsonl"),
    state.messages.map((message) => JSON.stringify(message)).join("\n") + (state.messages.length > 0 ? "\n" : ""),
    "utf8",
  )
  writeFileSync(
    join(outDir, "usage-samples.jsonl"),
    usageSamples.map((sample) => JSON.stringify(sample)).join("\n") + (usageSamples.length > 0 ? "\n" : ""),
    "utf8",
  )
  writeFileSync(join(outDir, "acceptance.json"), JSON.stringify(acceptance, null, 2) + "\n", "utf8")
  writeFileSync(join(outDir, "evidence.json"), JSON.stringify(evidence, null, 2) + "\n", "utf8")
  writeFileSync(join(outDir, "SUMMARY.md"), renderSummary(evidence), "utf8")

  return { outDir, files: evidence.evidenceFiles, evidence }
}

function renderSummary(evidence: Record<string, any>): string {
  const lines: string[] = []
  lines.push(`# Harmes 小型协作任务证据 · ${evidence.task.title} · ${evidence.mode}`)
  lines.push("")
  lines.push(`- 任务：\`${evidence.task.id}\` · runID：\`${evidence.runID}\``)
  lines.push(`- 生成时间：${evidence.generatedAt}`)
  lines.push(`- 驱动方式：${evidence.driver}`)
  lines.push(`- 模型：${evidence.models ? JSON.stringify(evidence.models) : "（未记录 / dry-run 未调用模型）"}`)
  lines.push(`- 团队状态：**${evidence.status}** · reward=${evidence.reward}${evidence.reason ? ` · ${evidence.reason}` : ""}`)
  lines.push(
    `- 预算：消息 ${evidence.budget.messagesSpent}/${evidence.budget.maxMessages} · observed tokens ${evidence.budget.tokensObserved}/${evidence.budget.tokenBudget}（含 cache.read，是 token 数量不是金额；费用上限未启用）`,
  )
  lines.push("")
  lines.push("## 目标")
  lines.push("")
  lines.push(evidence.task.objective)
  lines.push("")
  lines.push("## 结果指标")
  lines.push("")
  lines.push(`- 独立验收：**${evidence.acceptance.ok ? "ACCEPTED" : "REJECTED"}**`)
  lines.push(`- 团队终态：${evidence.result.teamStatus} · reward=${evidence.result.reward}`)
  lines.push(`- 任务：${evidence.result.verifiedTasks}/${evidence.result.tasks} verified`)
  lines.push(`- 消耗：tokens ${evidence.result.tokensObserved}/${evidence.result.tokenBudget} · 消息 ${evidence.result.messagesSpent}/${evidence.result.maxMessages}`)
  lines.push("")
  lines.push("| 检查 | 结果 | 详情 |")
  lines.push("|---|---|---|")
  for (const check of evidence.acceptance.checks) {
    lines.push(`| ${check.id} ${check.title} | ${check.ok ? "PASS" : "FAIL"} | ${String(check.detail).replace(/\|/g, "\\|")} |`)
  }
  lines.push("")
  lines.push("## 协作指标")
  lines.push("")
  lines.push(`- 活跃成员：${evidence.collaboration.distinctActiveMembers}/${evidence.collaboration.members}`)
  lines.push(`- 非作者验证：${evidence.collaboration.nonAuthorVerifications}/${evidence.result.tasks}`)
  lines.push(`- 消息 ${evidence.collaboration.messages} 条：${JSON.stringify(evidence.collaboration.messagesByPerformative)}`)
  lines.push(`- 按发送者：${JSON.stringify(evidence.collaboration.messagesBySender)}`)
  lines.push(`- 投递失败：${evidence.collaboration.deliveryFailures} · 交接：${evidence.collaboration.handoffs} · 求助/支援：${evidence.collaboration.helpMessages}`)
  lines.push(
    `- 消息已读：回执 ${evidence.collaboration.readReceipts} 条（按成员 ${JSON.stringify(evidence.collaboration.readsByMember)}）· 全部收件人已读 ${evidence.collaboration.messagesFullyRead}/${evidence.collaboration.messages} · 有未读收件人的消息 ${evidence.collaboration.unreadMessages}`,
  )
  lines.push("")
  lines.push("| 任务 | 状态 | 负责人 | 验证人 |")
  lines.push("|---|---|---|---|")
  for (const task of evidence.collaboration.taskOwners) {
    lines.push(`| ${task.id} ${String(task.title).replace(/\|/g, "\\|")} | ${task.status} | ${task.owner ?? "-"} | ${task.verifiedBy ?? "-"} |`)
  }
  lines.push("")
  lines.push("## 事件与消息")
  lines.push("")
  lines.push(`- 事件 ${evidence.counts.events} 条，完整见 events.jsonl 与 messages.jsonl`)
  lines.push(`- 工作区文件 ${evidence.workspace.files} 个，${evidence.workspace.bytes} 字节`)
  if (evidence.notes.length > 0) {
    lines.push("")
    lines.push("## 备注")
    lines.push("")
    for (const note of evidence.notes) lines.push(`- ${note}`)
  }
  lines.push("")
  return lines.join("\n")
}
