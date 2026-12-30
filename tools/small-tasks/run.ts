#!/usr/bin/env node
/**
 * Repeatable low-cost experiment harness for the two small collaboration tasks (P2).
 *
 * The "members" below are scripted actions on FakeOpenCode: no model is called and the seed
 * files / answer.json are written by this script. The point is to exercise, end to end and for
 * free, the parts a real-model run will reuse unchanged:
 *
 *   contracts.ts  (objective, acceptance, constraints, random seeds)
 *   accept.ts     (independent acceptance + negative control)
 *   record.ts     (result metrics vs collaboration metrics, full event/message trace)
 *
 * Usage:
 *   node tools/small-tasks/run.ts                 # both tasks -> out/small-tasks/<task>/
 *   node tools/small-tasks/run.ts private_aggregation
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { FakeOpenCode } from "../../plugin/test/fake-opencode.ts"
import { acceptExploration, acceptPrivateAggregation } from "./accept.ts"
import {
  BUDGET,
  TASKS,
  buildCreatePayload,
  makeExplorationSeed,
  makePrivateSeed,
  writeExplorationSeed,
  writePrivateSeed,
  type ExplorationSeed,
  type PrivateSeed,
  type SmallTaskID,
} from "./contracts.ts"
import { writeSmallEvidenceBundle } from "./record.ts"

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`small-task assertion failed: ${message}`)
}

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = dirname(dirname(here))

export interface SmallRunResult {
  taskID: SmallTaskID
  outDir: string
  teamID: string
  state: any
  acceptance: any
  negative: any
  bundle: { outDir: string; files: string[]; evidence: Record<string, any> }
}

export async function runSmallTask(taskID: SmallTaskID, options: { outDir?: string } = {}): Promise<SmallRunResult> {
  const outDir = options.outDir ? resolve(options.outDir) : join(repoRoot, "out", "small-tasks", taskID)
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  const workspaceDir = join(outDir, "workspace")
  mkdirSync(workspaceDir, { recursive: true })

  const explorationSeed = taskID === "independent_exploration" ? makeExplorationSeed() : undefined
  const privateSeed = taskID === "private_aggregation" ? makePrivateSeed() : undefined
  if (explorationSeed) writeExplorationSeed(workspaceDir, explorationSeed)
  if (privateSeed) writePrivateSeed(workspaceDir, privateSeed)

  const host = new FakeOpenCode()
  host.options = { defaultTokenBudget: BUDGET.tokenBudget, defaultMaxMessages: BUDGET.maxMessages }
  const handle = await host.install()
  const startedAt = Date.now()
  const created = await host.callRpc("create", buildCreatePayload(taskID))
  const teamID: string = created.teamID
  const sessionOf = (memberID: string): string => {
    const member = created.members.find((entry: any) => entry.id === memberID)
    ensure(member, `member ${memberID} exists`)
    return member.sessionID
  }
  const call = async (member: string, tool: string, input: Record<string, unknown> = {}) => {
    const result = await host.callTool(`team_${tool}`, sessionOf(member), input)
    ensure(result.output?.ok, `${member} ${tool}: ${JSON.stringify(result.output?.error)}`)
    return result.output
  }

  if (explorationSeed) {
    // ---- scripted "independent exploration": one member per data file, then merge + verify ----
    await call("A", "observe")
    const t1 = (await call("A", "create_task", { title: "检查 data/part-a.txt 并报告 flag=1 的记录" })).taskID
    const t2 = (await call("A", "create_task", { title: "检查 data/part-b.txt 并报告 flag=1 的记录" })).taskID
    const t3 = (await call("A", "create_task", { title: "检查 data/part-c.txt 并报告 flag=1 的记录" })).taskID
    const t4 = (
      await call("A", "create_task", { title: "合并三条发现，写入 answer.json 并验证", deps: [t1, t2, t3] })
    ).taskID

    const readFlagged = (file: string) => {
      const text = readFileSync(join(workspaceDir, "data", file), "utf8")
      const line = text.split(/\r?\n/).find((entry) => /\bflag=1\b/.test(entry))
      ensure(line, `flagged record in ${file}`)
      const code = /code=([0-9a-f]+)/.exec(line)?.[1]
      ensure(code, `code in ${file}`)
      return { code, line: line.trim() }
    }
    const foundA = readFlagged("part-a.txt")
    const foundB = readFlagged("part-b.txt")
    const foundC = readFlagged("part-c.txt")

    await call("B", "claim", { task: t1 })
    await call("B", "broadcast", {
      kind: "finding",
      text: `part-a.txt 的 flag=1 记录 code=${foundA.code}`,
      evidence: `data/part-a.txt: ${foundA.line}`,
    })
    await call("A", "observe", { markRead: true })
    await call("C", "observe", { markRead: true })
    await call("B", "complete", {
      task: t1,
      summary: `part-a.txt 的 flag=1 记录 code=${foundA.code}`,
      evidence: `data/part-a.txt: ${foundA.line}`,
    })
    await call("A", "verify", { task: t1, evidence: `复核 data/part-a.txt 与 finding 消息，code=${foundA.code}` })

    await call("C", "claim", { task: t2 })
    await call("C", "broadcast", {
      kind: "finding",
      text: `part-b.txt 的 flag=1 记录 code=${foundB.code}`,
      evidence: `data/part-b.txt: ${foundB.line}`,
    })
    await call("A", "observe", { markRead: true })
    await call("B", "observe", { markRead: true })
    await call("C", "complete", {
      task: t2,
      summary: `part-b.txt 的 flag=1 记录 code=${foundB.code}`,
      evidence: `data/part-b.txt: ${foundB.line}`,
    })
    await call("B", "verify", { task: t2, evidence: `复核 data/part-b.txt 与 finding 消息，code=${foundB.code}` })

    await call("A", "claim", { task: t3 })
    await call("A", "broadcast", {
      kind: "finding",
      text: `part-c.txt 的 flag=1 记录 code=${foundC.code}`,
      evidence: `data/part-c.txt: ${foundC.line}`,
    })
    await call("B", "observe", { markRead: true })
    await call("C", "observe", { markRead: true })
    await call("A", "complete", {
      task: t3,
      summary: `part-c.txt 的 flag=1 记录 code=${foundC.code}`,
      evidence: `data/part-c.txt: ${foundC.line}`,
    })
    await call("C", "verify", { task: t3, evidence: `复核 data/part-c.txt 与 finding 消息，code=${foundC.code}` })

    await call("A", "claim", { task: t4 })
    const answer = {
      flagged: [
        { file: "part-a.txt", code: foundA.code },
        { file: "part-b.txt", code: foundB.code },
        { file: "part-c.txt", code: foundC.code },
      ],
    }
    writeFileSync(join(workspaceDir, "answer.json"), JSON.stringify(answer, null, 2) + "\n", "utf8")
    await call("A", "complete", {
      task: t4,
      summary: "三条 flag=1 记录已合并写入 answer.json",
      evidence: "answer.json + 三条 finding 消息（m1/m2/m3）",
    })
    await call("C", "verify", { task: t4, evidence: "核对 answer.json 与 data/part-*.txt 三条 flag=1 记录" })
  } else if (privateSeed) {
    // ---- scripted "private aggregation": A and C send clues to B; B writes; A and B verify ----
    await call("A", "observe")
    const t1 = (await call("A", "create_task", { title: "收集三条私有线索，计算并写入 answer.json" })).taskID
    const t2 = (await call("A", "create_task", { title: "独立复核 answer.json 与三条私有线索", deps: [t1] })).taskID

    const readPrivate = (memberID: "A" | "B" | "C") => {
      const text = readFileSync(join(workspaceDir, "private", `${memberID}.txt`), "utf8")
      const number = /number=(\d+)/.exec(text)?.[1]
      const word = /word=(w[0-9a-f]+)/.exec(text)?.[1]
      ensure(number && word, `private clue of ${memberID}`)
      return { number: Number(number), word }
    }
    const clueA = readPrivate("A")
    const clueB = readPrivate("B")
    const clueC = readPrivate("C")

    await call("A", "message", { to: "B", text: `我的私有线索：number=${clueA.number} word=${clueA.word}` })
    await call("C", "message", { to: "B", text: `我的私有线索：number=${clueC.number} word=${clueC.word}` })
    // B explicitly reads the clues before using them (read receipts are opt-in, ADR-0009).
    await call("B", "observe", { markRead: true })

    await call("B", "claim", { task: t1 })
    const sum = clueA.number + clueB.number + clueC.number
    const words = [clueA.word, clueB.word, clueC.word].sort()
    writeFileSync(join(workspaceDir, "answer.json"), JSON.stringify({ sum, words }, null, 2) + "\n", "utf8")
    await call("B", "complete", {
      task: t1,
      summary: `合并 A/B/C 三条线索：sum=${sum}，words=${words.join(",")}`,
      evidence: "private/B.txt + 收到的 A/C 私有线索消息",
    })
    await call("A", "verify", { task: t1, evidence: "核对 private/A.txt、消息 m1/m2 与 answer.json 的 sum/words" })

    await call("C", "claim", { task: t2 })
    const written = JSON.parse(readFileSync(join(workspaceDir, "answer.json"), "utf8"))
    ensure(written.sum === sum && JSON.stringify(written.words) === JSON.stringify(words), "answer.json matches clues")
    await call("C", "complete", {
      task: t2,
      summary: "answer.json 与三条私有线索一致，words 已按字典序升序",
      evidence: "answer.json + private/A.txt + private/B.txt + private/C.txt",
    })
    await call("B", "verify", { task: t2, evidence: "复核 answer.json 的 sum 与排序后的 words，与三条线索一致" })
  }

  // Simulate real session usage (v2.7.0 TokenUsage.Info shape), then let observe() sync it.
  host.requireSession(sessionOf("A")).tokens = { input: 700, output: 250, reasoning: 60, cache: { read: 120, write: 30 } }
  host.requireSession(sessionOf("B")).tokens = { input: 900, output: 300, reasoning: 80, cache: { read: 150, write: 40 } }
  host.requireSession(sessionOf("C")).tokens = { input: 650, output: 220, reasoning: 50, cache: { read: 90, write: 20 } }
  await call("A", "observe")

  // Verification enters persistent finalizing; wait for final usage settlement before asserting.
  let state = await host.callRpc("get", { teamID })
  const settleDeadline = Date.now() + 2000
  while (state.status === "finalizing" && Date.now() < settleDeadline) {
    ensure(state.reward === undefined, "reward is not granted before final settlement")
    await new Promise((resolve) => setTimeout(resolve, 5))
    state = await host.callRpc("get", { teamID })
  }
  ensure(state.status === "completed", `team completed after final settlement (got ${state.status})`)
  ensure(state.reward === 1, `team reward is 1 (got ${state.reward})`)
  ensure(state.outcome?.budget?.compliance === "compliant", "final budget settlement is compliant")
  ensure(state.tasks.length > 0 && state.tasks.every((task: any) => task.status === "verified"), "all tasks verified")

  const acceptance = explorationSeed
    ? acceptExploration(workspaceDir, explorationSeed)
    : acceptPrivateAggregation(workspaceDir, privateSeed!)
  ensure(acceptance.ok, `acceptance failed: ${JSON.stringify(acceptance.checks)}`)

  // Negative control: a partial answer must be rejected by the same acceptance code.
  const negativeDir = mkdtempSync(join(tmpdir(), "harmes-small-neg-"))
  let negative: any
  try {
    if (explorationSeed) {
      writeFileSync(
        join(negativeDir, "answer.json"),
        JSON.stringify({ flagged: explorationSeed.expected.flagged.slice(0, 2) }, null, 2),
        "utf8",
      )
      negative = acceptExploration(negativeDir, explorationSeed)
    } else {
      writeFileSync(
        join(negativeDir, "answer.json"),
        JSON.stringify({ sum: privateSeed!.private.A.number, words: [privateSeed!.private.A.word] }, null, 2),
        "utf8",
      )
      negative = acceptPrivateAggregation(negativeDir, privateSeed!)
    }
  } finally {
    rmSync(negativeDir, { recursive: true, force: true })
  }
  ensure(negative.ok === false, "partial answer must be rejected")
  writeFileSync(join(outDir, "negative-acceptance.json"), JSON.stringify(negative, null, 2) + "\n", "utf8")

  const bundle = writeSmallEvidenceBundle({
    outDir,
    taskID,
    state,
    acceptance,
    workspaceDir,
    meta: {
      mode: "dryrun",
      driver: "FakeOpenCode + scripted member actions (no LLM called; seed files and answer.json are written by this script)",
      runID: `dryrun-${teamID}`,
      models: null,
      startedAt,
      finishedAt: Date.now(),
      notes: [
        "这是任务契约、验收器与轨迹记录的演练，不是真实模型实验：决策者是脚本，不得当作 Live Verified 或协作收益证据。",
        `负向对照：不完整答案被独立验收拒绝 = ${!negative.ok}（见 negative-acceptance.json）。`,
        "真实模型实验复用同一份 contracts.ts / accept.ts；只需把脚本成员替换为真实 Session 与模型。",
        "私有信息隔离目前是任务约束（只读自己的 private/<id>.txt），运行时尚未强制按成员隔离文件读取。",
      ],
    },
  })
  await handle.dispose()

  return { taskID, outDir, teamID, state, acceptance, negative, bundle }
}

const invokedDirectly =
  typeof process.argv[1] === "string" && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  const only = process.argv.slice(2).find((arg) => !arg.startsWith("--"))
  const ids: SmallTaskID[] = only ? [only as SmallTaskID] : (Object.keys(TASKS) as SmallTaskID[])
  for (const id of ids) {
    if (!TASKS[id]) {
      console.error(`unknown task: ${only}; expected one of ${Object.keys(TASKS).join(", ")}`)
      process.exit(2)
    }
    const result = await runSmallTask(id)
    const verified = result.state.tasks.filter((task: any) => task.status === "verified").length
    console.log(
      `${id}: ${result.state.status} reward=${result.state.reward} · acceptance=${result.acceptance.ok ? "ACCEPTED" : "REJECTED"} · tasks=${verified}/${result.state.tasks.length} · messages=${result.state.messages.length} · tokensObserved=${result.state.budget.tokensObserved}/${result.state.budget.tokenBudget}`,
    )
    console.log(`  evidence: ${result.outDir} → ${result.bundle.files.join(", ")}`)
  }
}
