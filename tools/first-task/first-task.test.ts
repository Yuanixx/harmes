/**
 * Tests for the first-task pipeline: frozen contract, independent acceptance harness (positive +
 * negative controls) and the evidence recorder. No model is called anywhere.
 *
 *   node --test tools/first-task/*.test.ts
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { createTeamSchema } from "../../plugin/src/core/rpc.ts"
import { runAcceptance } from "./accept.ts"
import { writeEvidenceBundle } from "./record.ts"
import { buildCreatePayload } from "./contract.ts"

const here = dirname(fileURLToPath(import.meta.url))
const fixtureDir = join(here, "fixture")

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "harmes-first-task-"))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("contract: the create payload is accepted by the RPC schema and carries six fixed acceptance criteria", () => {
  const payload = buildCreatePayload()
  const checked = createTeamSchema["~standard"].validate(payload)
  assert.ok(!("issues" in checked), `payload must validate: ${JSON.stringify((checked as any).issues)}`)
  assert.equal(payload.acceptance.length, 6)
  assert.equal(payload.members.length, 3)
  assert.equal(payload.tokenBudget, 200_000)
  assert.equal(payload.maxMessages, 60)
})

test("acceptance: the fixture deliverable passes all six checks and is detected as a node CLI", () => {
  withTempDir((dir) => {
    const deliverable = join(dir, "deliverable")
    cpSync(fixtureDir, deliverable, { recursive: true })
    const report = runAcceptance(deliverable)
    assert.equal(report.ok, true, JSON.stringify(report.checks, null, 2))
    assert.equal(report.checks.length, 6)
    assert.deepEqual(
      report.checks.map((check) => check.id),
      ["storage", "chinese_search", "cli_roundtrip", "automated_tests", "no_hardcoded_data", "readme"],
    )
    assert.ok(report.checks.every((check) => check.ok))
    assert.deepEqual(report.cli, { entry: "kb.mjs", kind: "node" })
    assert.ok(report.testCommands.length >= 1)
    assert.match(report.nonce, /^[0-9a-f]{12}$/)
    assert.equal(report.isolated, true)
    assert.equal(existsSync(join(deliverable, ".kb")), false, "acceptance must not write into the deliverable directory")
  })
})

test("acceptance: an empty deliverable is rejected on every check that needs a deliverable", () => {
  withTempDir((dir) => {
    const report = runAcceptance(dir)
    assert.equal(report.ok, false)
    const byId = Object.fromEntries(report.checks.map((check) => [check.id, check]))
    assert.equal(byId.storage.ok, false)
    assert.equal(byId.chinese_search.ok, false)
    assert.equal(byId.cli_roundtrip.ok, false)
    assert.equal(byId.no_hardcoded_data.ok, false)
    assert.equal(byId.automated_tests.ok, false)
    assert.equal(byId.readme.ok, false)
    assert.equal(report.cli, null)
  })
})

test("acceptance: a hard-coded fake CLI with passing tests and README is still rejected", () => {
  withTempDir((dir) => {
    const deliverable = join(dir, "cheat")
    mkdirSync(join(deliverable, "test"), { recursive: true })
    writeFileSync(
      join(deliverable, "kb.mjs"),
      [
        'const [cmd] = process.argv.slice(2)',
        'if (cmd === "list" || cmd === "search") { console.log("笔记.md"); process.exit(0) }',
        'console.log("ok"); process.exit(0)',
      ].join("\n"),
      "utf8",
    )
    writeFileSync(
      join(deliverable, "test", "fake.test.mjs"),
      'import { test } from "node:test"\ntest("always passes", () => {})\n',
      "utf8",
    )
    writeFileSync(
      join(deliverable, "README.md"),
      "# Fake KB\n\n" +
        "This README is long enough to satisfy the length rule but the CLI underneath it is a hard-coded stub. ".repeat(3) +
        "\n\n## Usage\n\n- add <file>\n- list\n- search <query>\n- delete <file>\n",
      "utf8",
    )
    const report = runAcceptance(deliverable)
    assert.equal(report.ok, false)
    const byId = Object.fromEntries(report.checks.map((check) => [check.id, check]))
    assert.equal(byId.storage.ok, false, "hard-coded list output cannot contain the random nonce filename")
    assert.equal(byId.chinese_search.ok, false)
    assert.equal(byId.cli_roundtrip.ok, false)
    assert.equal(byId.no_hardcoded_data.ok, false)
    assert.equal(byId.automated_tests.ok, true, "its own test does pass; that alone must not be enough")
    assert.equal(byId.readme.ok, true)
  })
})

test("acceptance: a CLI that searches file names only fails chinese_search and no_hardcoded_data", () => {
  withTempDir((dir) => {
    const deliverable = join(dir, "filename-only")
    cpSync(fixtureDir, deliverable, { recursive: true })
    const kbPath = join(deliverable, "kb.mjs")
    const original = readFileSync(kbPath, "utf8")
    const patched = original.replace(
      "if (norm(doc.text).includes(query) || norm(doc.name).includes(query))",
      "if (norm(doc.name).includes(query))",
    )
    assert.notEqual(patched, original, "fixture search branch must be patched")
    writeFileSync(kbPath, patched, "utf8")
    const report = runAcceptance(deliverable)
    assert.equal(report.ok, false)
    const byId = Object.fromEntries(report.checks.map((check) => [check.id, check]))
    assert.equal(byId.chinese_search.ok, false, "Chinese queries only exist in document bodies")
    assert.equal(byId.no_hardcoded_data.ok, false, "the content nonce is never in file names")
    assert.equal(byId.storage.ok, true, "add/list still work; the failure is specifically about content search")
    assert.equal(existsSync(join(deliverable, ".kb")), false, "acceptance sandbox leaves the deliverable untouched")
  })
})

test("record: the evidence bundle contains the seven files and a consistent summary", () => {
  withTempDir((dir) => {
    const deliverable = join(dir, "deliverable")
    cpSync(fixtureDir, deliverable, { recursive: true })
    const acceptance = runAcceptance(deliverable)
    const now = Date.now()
    const state: any = {
      schemaVersion: 1,
      id: "team_test",
      goal: { objective: "demo", acceptance: ["a"], constraints: [], version: 1 },
      status: "completed",
      reward: 1,
      members: [{ id: "A", name: "Ada", sessionID: "ses_1", role: "teammate", status: "idle", joinedAt: now }],
      tasks: [],
      messages: [],
      events: [
        { teamID: "team_test", seq: 1, at: now, type: "team.created", data: {} },
        {
          teamID: "team_test",
          seq: 2,
          at: now + 10,
          type: "usage.sampled",
          data: {
            source: "observe",
            totalDelta: 12,
            teamTokensObserved: 12,
            tokenBudget: 100,
            members: [{ memberID: "A", sessionID: "ses_1", ok: true, observed: 12, baseline: 0, previous: 0, delta: 12, memberTokens: 12 }],
          },
        },
      ],
      budget: { tokenBudget: 100, tokensObserved: 12, messageUnits: 0, maxMessages: 5, messagesSpent: 0 },
      taskSeq: 0,
      messageSeq: 0,
      eventSeq: 2,
      createdAt: now,
      updatedAt: now + 1000,
    }
    const outDir = join(dir, "bundle")
    const bundle = writeEvidenceBundle({
      outDir,
      state,
      acceptance,
      deliverableDir: deliverable,
      meta: { mode: "dryrun", driver: "unit-test", runID: "run-1", notes: ["n1"] },
    })
    for (const file of ["state.json", "events.jsonl", "messages.jsonl", "usage-samples.jsonl", "acceptance.json", "evidence.json", "SUMMARY.md"]) {
      assert.ok(existsSync(join(outDir, file)), `${file} must exist`)
    }
    const evidence = JSON.parse(readFileSync(join(outDir, "evidence.json"), "utf8"))
    assert.equal(evidence.schema, "harmes.first-task.evidence.v1")
    assert.equal(evidence.mode, "dryrun")
    assert.equal(evidence.runID, "run-1")
    assert.equal(evidence.timing.wallMs, 1000)
    assert.equal(evidence.acceptance.ok, true)
    assert.ok(evidence.deliverable.files >= 3)
    assert.equal(evidence.counts.events, 2)
    assert.equal(evidence.budget.messageUnits, 0, "messageUnits is exposed separately from observed tokens")
    assert.equal(evidence.usage.mode, "legacy", "no ledger metadata -> labelled legacy")
    assert.equal(evidence.usage.samples, 1)
    assert.equal(evidence.usage.tokenSemantics.includesCacheRead, true, "token ceiling includes cache reads")
    assert.equal(evidence.usage.tokenSemantics.unit, "tokens (count, not currency)")
    assert.equal(evidence.usage.costControl.enforced, false, "no cost cap is claimed while cost data is unreliable")
    const usageLines = readFileSync(join(outDir, "usage-samples.jsonl"), "utf8").trim().split("\n")
    assert.equal(usageLines.length, 1)
    const sample = JSON.parse(usageLines[0])
    assert.equal(sample.seq, 2)
    assert.equal(sample.totalDelta, 12)
    assert.equal(sample.members[0].memberID, "A")
    assert.equal(bundle.files.length, 7)
    assert.match(readFileSync(join(outDir, "SUMMARY.md"), "utf8"), /dryrun/)
    assert.match(readFileSync(join(outDir, "SUMMARY.md"), "utf8"), /observed tokens 12\/100/)
  })
})
