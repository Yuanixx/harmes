/**
 * Independent acceptance for the two small collaboration tasks.
 *
 * Both tasks deliver a single `answer.json` in the workspace root. Acceptance only reads that
 * file and compares it with the ground truth generated for this run; it never trusts the team's
 * own task summaries or messages. Nothing is executed and nothing is written.
 */

import { existsSync, readFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"

import type { ExplorationSeed, PrivateSeed, SmallTaskID } from "./contracts.ts"

export interface SmallCheck {
  id: string
  title: string
  ok: boolean
  detail: string
}

export interface SmallTaskAcceptanceReport {
  schema: "harmes.small-task.acceptance.v1"
  taskID: SmallTaskID
  ok: boolean
  workspace: string
  at: string
  checks: SmallCheck[]
  expected: unknown
  observed: unknown
}

function readAnswer(workspaceDir: string): { ok: boolean; value?: any; error?: string } {
  const file = join(resolve(workspaceDir), "answer.json")
  if (!existsSync(file)) return { ok: false, error: "answer.json 不存在" }
  try {
    return { ok: true, value: JSON.parse(readFileSync(file, "utf8")) }
  } catch (error) {
    return { ok: false, error: `answer.json 不是合法 JSON：${String((error as Error).message ?? error)}` }
  }
}

function report(
  taskID: SmallTaskID,
  workspaceDir: string,
  checks: SmallCheck[],
  expected: unknown,
  observed: unknown,
): SmallTaskAcceptanceReport {
  return {
    schema: "harmes.small-task.acceptance.v1",
    taskID,
    ok: checks.every((check) => check.ok),
    workspace: resolve(workspaceDir),
    at: new Date().toISOString(),
    checks,
    expected,
    observed,
  }
}

export function acceptExploration(workspaceDir: string, seed: ExplorationSeed): SmallTaskAcceptanceReport {
  const parsed = readAnswer(workspaceDir)
  const structureOk = parsed.ok && !!parsed.value && Array.isArray(parsed.value.flagged)
  const answerCheck: SmallCheck = {
    id: "answer_file",
    title: "answer.json 存在且结构合法",
    ok: structureOk,
    detail: structureOk
      ? `合法 JSON，flagged 数组 ${parsed.value.flagged.length} 项`
      : parsed.error ?? "answer.json 缺少 flagged 数组",
  }

  const observed: Array<{ file: string; code: string }> = structureOk
    ? parsed.value.flagged.map((entry: any) => ({
        file: typeof entry?.file === "string" ? basename(entry.file) : "",
        code: typeof entry?.code === "string" ? entry.code.trim().toLowerCase() : "",
      }))
    : []
  const expectedSet = new Set(seed.expected.flagged.map((entry) => `${entry.file}:${entry.code}`))
  const observedSet = new Set(observed.map((entry) => `${entry.file}:${entry.code}`))
  const missing = [...expectedSet].filter((key) => !observedSet.has(key))
  const extra = [...observedSet].filter((key) => !expectedSet.has(key))
  const exact =
    structureOk &&
    observed.length === seed.expected.flagged.length &&
    missing.length === 0 &&
    extra.length === 0
  const exactCheck: SmallCheck = {
    id: "flagged_exact",
    title: "三个 flag=1 记录全部命中且无多余",
    ok: exact,
    detail: exact
      ? `命中 ${expectedSet.size}/${expectedSet.size} 条`
      : `缺少 ${missing.length} 条、多余 ${extra.length} 条（observed ${observed.length} 条）`,
  }
  return report("independent_exploration", workspaceDir, [answerCheck, exactCheck], seed.expected, observed)
}

export function acceptPrivateAggregation(workspaceDir: string, seed: PrivateSeed): SmallTaskAcceptanceReport {
  const parsed = readAnswer(workspaceDir)
  const value = parsed.ok ? parsed.value : undefined
  const structureOk = parsed.ok && !!value && typeof value === "object"
  const answerCheck: SmallCheck = {
    id: "answer_file",
    title: "answer.json 存在且结构合法",
    ok: structureOk,
    detail: structureOk ? "合法 JSON 对象" : parsed.error ?? "answer.json 不是对象",
  }

  const observedSum = structureOk && typeof value.sum === "number" ? value.sum : null
  const sumOk = observedSum === seed.expected.sum
  const sumCheck: SmallCheck = {
    id: "sum_exact",
    title: "sum 等于三条私有整数之和",
    ok: sumOk,
    detail: sumOk ? `sum=${observedSum}` : `期望 ${seed.expected.sum}，实际 ${String(observedSum)}`,
  }

  const observedWords: string[] =
    structureOk && Array.isArray(value.words) ? value.words.filter((word: any) => typeof word === "string") : []
  const wordsOk =
    observedWords.length === seed.expected.words.length &&
    observedWords.every((word, index) => word === seed.expected.words[index])
  const wordsCheck: SmallCheck = {
    id: "words_exact",
    title: "words 恰好是三个私有词且按字典序升序",
    ok: wordsOk,
    detail: wordsOk
      ? `words=${observedWords.join(",")}`
      : `期望 3 个升序词，实际 ${observedWords.length} 个（${observedWords.join(",") || "空"}）`,
  }
  return report(
    "private_aggregation",
    workspaceDir,
    [answerCheck, sumCheck, wordsCheck],
    seed.expected,
    { sum: observedSum, words: observedWords },
  )
}
