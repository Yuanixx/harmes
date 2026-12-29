#!/usr/bin/env node
/**
 * Evidence recorder for the first real task (ADR-0003 / ADR-0005).
 *
 * Turns a finished team run (state from KV / RPC + independent acceptance report + delivered
 * directory) into one reviewable evidence bundle:
 *
 *   state.json        full TeamState (goal, members, tasks, messages, events, budget)
 *   events.jsonl      one team event per line (append-only trace)
 *   messages.jsonl    one team message per line, including per-recipient delivery results
 *   usage-samples.jsonl  one usage.sampled event per line (per-member observed totals, deltas, ledger)
 *   acceptance.json   the independent acceptance report
 *   evidence.json     compact summary (counts, timing, deliverable manifest, acceptance verdict)
 *   SUMMARY.md        the same summary for people
 *
 * CLI:
 *   node tools/first-task/record.ts --state state.json --acceptance acceptance.json \
 *        --deliverable <dir> --out <outDir> --mode C --driver "<what drove the agents>"
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { TeamState } from "../../plugin/src/core/types.ts"
import type { AcceptanceReport } from "./accept.ts"

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "__pycache__",
  ".venv",
  "venv",
  ".pytest_cache",
  ".mypy_cache",
  "dist",
  "build",
])

export interface FileEntry {
  path: string
  size: number
}

export function fileManifest(dir: string, maxFiles = 2000): { entries: FileEntry[]; bytes: number; truncated: boolean } {
  const entries: FileEntry[] = []
  let bytes = 0
  let truncated = false
  const visit = (current: string) => {
    if (entries.length >= maxFiles) {
      truncated = true
      return
    }
    let items: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
    try {
      items = readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const item of items) {
      if (entries.length >= maxFiles) {
        truncated = true
        return
      }
      const full = join(current, item.name)
      if (item.isDirectory()) {
        if (SKIP_DIRS.has(item.name)) continue
        visit(full)
      } else if (item.isFile()) {
        let size = 0
        try {
          size = statSync(full).size
        } catch {
          size = 0
        }
        entries.push({ path: relative(dir, full).replaceAll("\\", "/"), size })
        bytes += size
      }
    }
  }
  visit(dir)
  entries.sort((a, b) => a.path.localeCompare(b.path))
  return { entries, bytes, truncated }
}

function countBy(values: string[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const value of values) out[value] = (out[value] ?? 0) + 1
  return out
}

export interface EvidenceMeta {
  mode: string
  driver: string
  runID?: string
  models?: unknown
  notes?: string[]
  startedAt?: number
  finishedAt?: number
  wallMs?: number
}

export interface WriteEvidenceInput {
  outDir: string
  state: TeamState
  acceptance: AcceptanceReport
  deliverableDir: string
  meta: EvidenceMeta
}

export function writeEvidenceBundle(input: WriteEvidenceInput): {
  outDir: string
  files: string[]
  evidence: Record<string, any>
} {
  const { state, acceptance, meta } = input
  const outDir = resolve(input.outDir)
  mkdirSync(outDir, { recursive: true })
  const runID = meta.runID ?? state.id

  const manifest = fileManifest(resolve(input.deliverableDir))
  const tasksByStatus = countBy(state.tasks.map((task) => task.status))
  const messagesByPerformative = countBy(state.messages.map((message) => message.performative))
  const deliveryFailures = state.messages.reduce(
    (sum, message) => sum + message.deliveries.filter((delivery) => !delivery.ok).length,
    0,
  )
  const verifiedTasks = state.tasks.filter((task) => task.status === "verified").length
  const startedAt = meta.startedAt ?? state.createdAt
  const finishedAt = meta.finishedAt ?? state.updatedAt
  // Token usage evidence: one line per usage.sampled event (per-member observed cumulative total,
  // positive delta, team total). Budget semantics: ADR-0006 (delta above per-member baseline).
  const usageSamples = state.events
    .filter((event) => event.type === "usage.sampled")
    .map((event) => ({ seq: event.seq, at: event.at, ...(event.data ?? {}) }))
  const messageUnits =
    typeof state.budget.messageUnits === "number" ? state.budget.messageUnits : (state.budget.tokensSpent ?? 0)

  const evidence: Record<string, any> = {
    schema: "harmes.first-task.evidence.v1",
    generatedAt: new Date().toISOString(),
    mode: meta.mode,
    runID,
    driver: meta.driver,
    models: meta.models ?? null,
    status: state.status,
    reward: state.reward ?? null,
    reason: state.reason ?? null,
    goal: state.goal,
    budget: { ...state.budget, messageUnits },
    usage: {
      mode: state.budget.usage ? "delta-v1" : "legacy",
      tokenBudget: state.budget.tokenBudget,
      tokensObserved: state.budget.tokensObserved,
      messageUnits,
      // Two separate budget notions (ADR-0006): the token safety ceiling below is a token COUNT
      // (includes cache reads, counted as per-member session growth since baseline), NOT money.
      // A cost ceiling is not enforced because OpenCode cost was 0 for every aihub session.
      tokenSemantics: {
        source: "OpenCode Session.Info.tokens = input + output + reasoning + cache.read + cache.write",
        includesCacheRead: true,
        counting: "per-member session-lifetime cumulative growth since baseline; team total = sum of positive member deltas",
        unit: "tokens (count, not currency)",
      },
      costControl: {
        enforced: false,
        currency: "USD",
        reason: "OpenCode cost was 0 for all run-1/run-2 aihub sessions; no reliable monetary figure, so no cost cap is enforced",
      },
      ledger: state.budget.usage ?? null,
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
      tasksByStatus,
      messagesByPerformative,
      deliveryFailures,
      verifiedTasks,
    },
    members: state.members.map((member) => ({
      id: member.id,
      name: member.name,
      role: member.role,
      status: member.status,
      sessionID: member.sessionID,
      usage: member.usage
        ? {
            baseline: member.usage.baseline,
            lastObserved: member.usage.lastObserved,
            tokensObserved: member.usage.tokensObserved,
            lastError: member.usage.lastError ?? null,
          }
        : null,
    })),
    tasks: state.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      owner: task.owner ?? null,
      createdBy: task.createdBy,
      deps: task.deps,
      verifiedBy: task.verifiedBy ?? null,
      summary: task.summary ?? null,
      evidence: task.evidence ?? null,
      verifyEvidence: task.verifyEvidence ?? null,
    })),
    deliverable: {
      dir: resolve(input.deliverableDir),
      files: manifest.entries.length,
      bytes: manifest.bytes,
      truncated: manifest.truncated,
      manifest: manifest.entries,
    },
    acceptance: {
      ok: acceptance.ok,
      checks: acceptance.checks,
      cli: acceptance.cli,
      testCommands: acceptance.testCommands,
      nonce: acceptance.nonce,
      durationMs: acceptance.durationMs,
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
  lines.push(`# Harmes 首任务证据 · ${evidence.mode} · ${evidence.runID}`)
  lines.push("")
  lines.push(`- 生成时间：${evidence.generatedAt}`)
  lines.push(`- 驱动方式：${evidence.driver}`)
  lines.push(`- 模型：${evidence.models ? JSON.stringify(evidence.models) : "（未记录 / dry-run 未调用模型）"}`)
  lines.push(`- 团队状态：**${evidence.status}** · reward=${evidence.reward}${evidence.reason ? ` · ${evidence.reason}` : ""}`)
  lines.push(`- 耗时：${Math.round(evidence.timing.wallMs / 100) / 10}s`)
  lines.push(
    `- 预算：消息 ${evidence.budget.messagesSpent}/${evidence.budget.maxMessages} · observed tokens ${evidence.budget.tokensObserved}/${evidence.budget.tokenBudget}（真实会话用量增量，来源 OpenCode Session.Info.tokens；包含 cache.read，不是金额） · messageUnits ${evidence.budget.messageUnits}（消息字符估算 ceil(len/4)，仅审计，不是真实 token）`,
  )
  lines.push("")
  lines.push("## 目标")
  lines.push("")
  lines.push(evidence.goal.objective)
  lines.push("")
  lines.push(`验收标准（v${evidence.goal.version}）：`)
  evidence.goal.acceptance.forEach((item: string, index: number) => lines.push(`${index + 1}. ${item}`))
  if (evidence.goal.constraints.length > 0) {
    lines.push("")
    lines.push("约束：")
    for (const item of evidence.goal.constraints) lines.push(`- ${item}`)
  }
  lines.push("")
  lines.push("## 成员")
  lines.push("")
  lines.push("| id | 名字 | 角色 | 状态 | session |")
  lines.push("|---|---|---|---|---|")
  for (const m of evidence.members) lines.push(`| ${m.id} | ${m.name} | ${m.role} | ${m.status} | ${m.sessionID} |`)
  const usageMembers: any[] = evidence.usage?.members ?? []
  if (usageMembers.some((m) => m.baseline !== null || m.tokensObserved > 0 || m.lastError)) {
    lines.push("")
    lines.push("## Token 用量账本（ADR-0006）")
    lines.push("")
    lines.push(`- 模式：${evidence.usage.mode} · 样本 ${evidence.usage.samples} 条（逐条见 usage-samples.jsonl）`)
    lines.push(`- 团队 observed tokens：${evidence.usage.tokensObserved}/${evidence.usage.tokenBudget}（每成员相对 baseline 的正增量之和；包含 cache.read，是 token 数量不是金额；费用上限未启用：aihub 的 OpenCode cost 恒为 0，不可作为计费依据）`)
    lines.push("")
    lines.push("| id | baseline | lastObserved | tokensObserved | lastError |")
    lines.push("|---|---|---|---|---|")
    for (const m of usageMembers) {
      lines.push(`| ${m.id} | ${m.baseline ?? "-"} | ${m.lastObserved ?? "-"} | ${m.tokensObserved} | ${m.lastError ?? "-"} |`)
    }
  }
  lines.push("")
  lines.push("## 任务")
  lines.push("")
  lines.push("| id | 标题 | 状态 | 负责人 | 验证人 |")
  lines.push("|---|---|---|---|---|")
  for (const t of evidence.tasks) {
    lines.push(`| ${t.id} | ${String(t.title).replace(/\|/g, "\\|")} | ${t.status} | ${t.owner ?? "-"} | ${t.verifiedBy ?? "-"} |`)
  }
  lines.push("")
  lines.push("## 通信与事件")
  lines.push("")
  lines.push(`- 消息 ${evidence.counts.messages} 条：${JSON.stringify(evidence.counts.messagesByPerformative)}`)
  lines.push(`- 投递失败 ${evidence.counts.deliveryFailures} 次`)
  lines.push(`- 事件 ${evidence.counts.events} 条（完整见 events.jsonl）`)
  lines.push("")
  lines.push("## 交付与独立验收")
  lines.push("")
  lines.push(`- 交付目录：\`${evidence.deliverable.dir}\`，${evidence.deliverable.files} 个文件，${evidence.deliverable.bytes} 字节`)
  lines.push(`- CLI 入口：${evidence.acceptance.cli ? `${evidence.acceptance.cli.entry} (${evidence.acceptance.cli.kind})` : "未检出"}`)
  lines.push(`- 自带测试命令：${evidence.acceptance.testCommands.join(", ") || "无"}`)
  lines.push(`- 验收结论：**${evidence.acceptance.ok ? "ACCEPTED" : "REJECTED"}**`)
  lines.push("")
  lines.push("| 检查 | 结果 | 详情 |")
  lines.push("|---|---|---|")
  for (const check of evidence.acceptance.checks) {
    lines.push(`| ${check.id} ${check.title} | ${check.ok ? "PASS" : "FAIL"} | ${String(check.detail).replace(/\|/g, "\\|")} |`)
  }
  if (evidence.notes.length > 0) {
    lines.push("")
    lines.push("## 备注")
    lines.push("")
    for (const note of evidence.notes) lines.push(`- ${note}`)
  }
  lines.push("")
  return lines.join("\n")
}

const invokedDirectly =
  typeof process.argv[1] === "string" && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  const argv = process.argv.slice(2)
  const flag = (name: string): string | undefined => {
    const index = argv.indexOf(`--${name}`)
    return index >= 0 ? argv[index + 1] : undefined
  }
  const statePath = flag("state")
  const acceptancePath = flag("acceptance")
  const deliverable = flag("deliverable")
  const outDir = flag("out")
  if (!statePath || !acceptancePath || !deliverable || !outDir) {
    console.error(
      "usage: node tools/first-task/record.ts --state state.json --acceptance acceptance.json --deliverable <dir> --out <outDir> [--mode C] [--driver text] [--run-id id] [--models json] [--note text]",
    )
    process.exit(2)
  }
  if (!existsSync(statePath) || !existsSync(acceptancePath) || !existsSync(deliverable)) {
    console.error("state / acceptance / deliverable path does not exist")
    process.exit(2)
  }
  const state = JSON.parse(readFileSync(statePath, "utf8")) as TeamState
  const acceptance = JSON.parse(readFileSync(acceptancePath, "utf8")) as AcceptanceReport
  let models: unknown = undefined
  const rawModels = flag("models")
  if (rawModels) {
    try {
      models = JSON.parse(rawModels)
    } catch {
      models = rawModels
    }
  }
  const notes: string[] = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--note" && argv[i + 1]) notes.push(argv[i + 1]!)
  }
  const bundle = writeEvidenceBundle({
    outDir,
    state,
    acceptance,
    deliverableDir: deliverable,
    meta: {
      mode: flag("mode") ?? "unknown",
      driver: flag("driver") ?? "unspecified",
      runID: flag("run-id"),
      models,
      notes,
    },
  })
  console.log(`evidence written to ${bundle.outDir}: ${bundle.files.join(", ")}`)
  console.log(`status=${bundle.evidence.status} reward=${bundle.evidence.reward} acceptance=${bundle.evidence.acceptance.ok ? "ACCEPTED" : "REJECTED"}`)
  process.exit(0)
}
