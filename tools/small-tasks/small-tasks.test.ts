/**
 * Tests for the P2 small collaboration tasks: frozen contracts, independent acceptance with
 * negative controls, and the scripted no-model dry-run (FakeOpenCode, no LLM called).
 *
 *   node --test tools/small-tasks/*.test.ts
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createTeamSchema } from "../../plugin/src/core/rpc.ts"
import { acceptExploration, acceptPrivateAggregation } from "./accept.ts"
import {
  TASKS,
  buildCreatePayload,
  makeExplorationSeed,
  makePrivateSeed,
  writeExplorationSeed,
  type SmallTaskID,
} from "./contracts.ts"
import { runSmallTask } from "./run.ts"

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "harmes-small-task-"))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function withTempDirAsync<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "harmes-small-task-"))
  try {
    return await fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("contracts: both small tasks validate against the create RPC schema", () => {
  const ids = Object.keys(TASKS) as SmallTaskID[]
  assert.deepEqual(ids.sort(), ["independent_exploration", "private_aggregation"])
  for (const id of ids) {
    const payload = buildCreatePayload(id)
    const checked = createTeamSchema["~standard"].validate(payload)
    assert.ok(!("issues" in checked), `${id} payload must validate: ${JSON.stringify((checked as any).issues)}`)
    assert.equal(payload.members.length, 3)
    assert.equal(payload.acceptance.length >= 3, true)
    assert.equal(payload.tokenBudget, 50_000)
    assert.equal(payload.maxMessages, 40)
  }
})

test("acceptance: independent exploration accepts the merged answer and rejects partial/extra/wrong answers", () => {
  withTempDir((dir) => {
    const seed = makeExplorationSeed()
    writeExplorationSeed(dir, seed)
    const answerPath = join(dir, "answer.json")
    writeFileSync(answerPath, JSON.stringify({ flagged: seed.expected.flagged }, null, 2), "utf8")
    const good = acceptExploration(dir, seed)
    assert.equal(good.ok, true, JSON.stringify(good.checks, null, 2))
    assert.deepEqual(good.checks.map((check) => check.id), ["answer_file", "flagged_exact"])

    writeFileSync(answerPath, JSON.stringify({ flagged: seed.expected.flagged.slice(0, 2) }), "utf8")
    const partial = acceptExploration(dir, seed)
    assert.equal(partial.ok, false)
    assert.equal(partial.checks.find((check) => check.id === "flagged_exact")!.ok, false)

    const extra = [...seed.expected.flagged, { file: "part-a.txt", code: "deadbeef" }]
    writeFileSync(answerPath, JSON.stringify({ flagged: extra }), "utf8")
    assert.equal(acceptExploration(dir, seed).ok, false)

    const wrong = seed.expected.flagged.map((entry, index) =>
      index === 0 ? { ...entry, code: "00000000" } : entry,
    )
    writeFileSync(answerPath, JSON.stringify({ flagged: wrong }), "utf8")
    assert.equal(acceptExploration(dir, seed).ok, false)

    rmSync(answerPath)
    const missing = acceptExploration(dir, seed)
    assert.equal(missing.ok, false)
    assert.equal(missing.checks.find((check) => check.id === "answer_file")!.ok, false)
  })
})

test("acceptance: private aggregation needs all three clues and rejects a single member's answer", () => {
  withTempDir((dir) => {
    const seed = makePrivateSeed()
    mkdirSync(join(dir, "private"), { recursive: true })
    const answerPath = join(dir, "answer.json")
    writeFileSync(answerPath, JSON.stringify(seed.expected), "utf8")
    const good = acceptPrivateAggregation(dir, seed)
    assert.equal(good.ok, true, JSON.stringify(good.checks, null, 2))
    assert.deepEqual(good.checks.map((check) => check.id), ["answer_file", "sum_exact", "words_exact"])

    // A single member knows only its own clue: neither the sum nor the three words can match.
    writeFileSync(
      answerPath,
      JSON.stringify({ sum: seed.private.A.number, words: [seed.private.A.word] }),
      "utf8",
    )
    const single = acceptPrivateAggregation(dir, seed)
    assert.equal(single.ok, false)
    assert.equal(single.checks.find((check) => check.id === "sum_exact")!.ok, false)
    assert.equal(single.checks.find((check) => check.id === "words_exact")!.ok, false)

    // Two members' clues are still insufficient.
    writeFileSync(
      answerPath,
      JSON.stringify({
        sum: seed.private.A.number + seed.private.B.number,
        words: [seed.private.A.word, seed.private.B.word].sort(),
      }),
      "utf8",
    )
    assert.equal(acceptPrivateAggregation(dir, seed).ok, false)

    // Right set but wrong order: words must be sorted ascending.
    writeFileSync(
      answerPath,
      JSON.stringify({ sum: seed.expected.sum, words: [...seed.expected.words].reverse() }),
      "utf8",
    )
    const unsorted = acceptPrivateAggregation(dir, seed)
    assert.equal(unsorted.ok, false)
    assert.equal(unsorted.checks.find((check) => check.id === "words_exact")!.ok, false)
  })
})

test("run: both scripted dry-runs complete, pass acceptance and record result/collaboration metrics separately", async () => {
  for (const taskID of ["independent_exploration", "private_aggregation"] as const) {
    await withTempDirAsync(async (dir) => {
      const result = await runSmallTask(taskID, { outDir: join(dir, "out") })
      assert.equal(result.state.status, "completed")
      assert.equal(result.state.reward, 1)
      assert.equal(result.acceptance.ok, true, JSON.stringify(result.acceptance.checks))
      assert.equal(result.negative.ok, false, "partial answer must fail the negative control")
      assert.ok(result.state.tasks.length >= 2)
      assert.ok(result.state.tasks.every((task: any) => task.status === "verified"))

      const evidence = JSON.parse(readFileSync(join(result.outDir, "evidence.json"), "utf8"))
      assert.equal(evidence.schema, "harmes.small-task.evidence.v1")
      assert.equal(evidence.mode, "dryrun")
      assert.equal(evidence.result.teamStatus, "completed")
      assert.equal(evidence.result.reward, 1)
      assert.equal(evidence.result.acceptanceOk, true)
      assert.equal(evidence.result.verifiedTasks, result.state.tasks.length)
      assert.equal(evidence.result.tokensObserved, 3660)
      assert.equal(evidence.collaboration.distinctActiveMembers, 3)
      assert.equal(evidence.collaboration.nonAuthorVerifications, result.state.tasks.length)
      assert.equal(evidence.usage.tokenSemantics.includesCacheRead, true)
      assert.equal(evidence.usage.costControl.enforced, false)
      for (const file of [
        "state.json",
        "events.jsonl",
        "messages.jsonl",
        "usage-samples.jsonl",
        "acceptance.json",
        "evidence.json",
        "SUMMARY.md",
        "negative-acceptance.json",
      ]) {
        assert.ok(existsSync(join(result.outDir, file)), `${taskID}: ${file} must exist`)
      }
      assert.match(readFileSync(join(result.outDir, "SUMMARY.md"), "utf8"), /结果指标/)
      assert.match(readFileSync(join(result.outDir, "SUMMARY.md"), "utf8"), /协作指标/)
      if (taskID === "independent_exploration") {
        assert.equal(evidence.collaboration.messagesByPerformative.finding, 3)
        assert.ok(evidence.collaboration.messages >= 3)
        assert.equal(evidence.collaboration.readReceipts, 6, "each finding read by the two other members")
        assert.equal(evidence.collaboration.messagesFullyRead, 3)
        assert.equal(evidence.collaboration.unreadMessages, 0)
      } else {
        assert.equal(evidence.collaboration.messages, 2, "A->B and C->B clue messages")
        assert.equal(evidence.collaboration.messagesBySender.A, 1)
        assert.equal(evidence.collaboration.messagesBySender.C, 1)
        assert.equal(evidence.collaboration.messagesBySender.B ?? 0, 0)
        assert.equal(evidence.collaboration.readReceipts, 2)
        assert.deepEqual(evidence.collaboration.readsByMember, { B: 2 })
        assert.equal(evidence.collaboration.messagesFullyRead, 2)
        assert.equal(evidence.collaboration.unreadMessages, 0)
      }
      assert.match(readFileSync(join(result.outDir, "SUMMARY.md"), "utf8"), /消息已读/)
    })
  }
})
