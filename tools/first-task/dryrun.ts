#!/usr/bin/env node
/**
 * End-to-end rehearsal of the first-task pipeline WITHOUT any model call.
 *
 * It exercises everything except the "decision maker":
 *   create team via RPC -> team_* tools (scripted member actions) -> tasks/verify loop ->
 *   observed token usage -> independent acceptance on a delivered directory -> evidence bundle.
 *
 * Honesty note: the "members" are scripted by this file and the delivered directory is a copy
 * of `fixture/`, so the output is labelled `dryrun` and is NOT a Live Verified result.
 */

import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { FakeOpenCode } from "../../plugin/test/fake-opencode.ts"
import { runAcceptance } from "./accept.ts"
import { writeEvidenceBundle } from "./record.ts"
import { buildCreatePayload } from "./contract.ts"

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`dryrun assertion failed: ${message}`)
}

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = dirname(dirname(here))
const outDir = join(repoRoot, "out", "first-task", "dryrun")
const deliverableDir = join(outDir, "deliverable")
const fixtureDir = join(here, "fixture")

rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })
cpSync(fixtureDir, deliverableDir, { recursive: true })

const host = new FakeOpenCode()
host.options = { defaultTokenBudget: 200_000, defaultMaxMessages: 60 }
const handle = await host.install()
const created = await host.callRpc("create", buildCreatePayload())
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

// ---- scripted teammates (no model; the fixture files represent work already written) ----
await call("A", "observe")
const t1 = (await call("A", "create_task", { title: "实现核心存储与 add/list 子命令（kb.mjs）" })).taskID
const t2 = (await call("A", "create_task", { title: "实现中文全文搜索 search 子命令" })).taskID
const t3 = (await call("A", "create_task", { title: "实现 delete 子命令、README 与自动化测试" })).taskID
ensure(t1 === "t1" && t2 === "t2" && t3 === "t3", "task ids are t1..t3")

await call("A", "broadcast", {
  text: "计划拆成 3 个任务：t1 存储与 add/list，t2 中文搜索，t3 delete/README/测试。各自认领，完成后请别人验证。",
})
await call("B", "broadcast", {
  kind: "finding",
  text: "存储采用本地 JSON 文件，重复 add 同一路径按更新处理，不产生重复项。",
  evidence: "fixture kb.mjs 的 load/save 与 add 分支（dry-run 夹具）",
})
await call("C", "challenge", {
  text: "提醒：README 必须写明 add/list/search/delete 四个子命令；无命中时 search 退出码要为 0。",
  evidence: "验收标准第 2、6 条",
  refs: [t3],
})
await call("A", "message", { to: "C", text: "收到，README 会写明四个子命令，search 无命中也返回 0。" })

await call("B", "claim", { task: t1 })
await call("B", "complete", {
  task: t1,
  summary: "kb.mjs 用本地 JSON 文件持久化文档，实现 add/list，重复 add 同一路径视为更新。",
  evidence: "fixture/kb.mjs + fixture/test/kb.test.mjs",
})
await call("A", "verify", { task: t1, evidence: "复核 fixture/kb.mjs add/list 分支与 kb.test.mjs 断言" })

await call("C", "claim", { task: t2 })
await call("C", "complete", {
  task: t2,
  summary: "search 按子串匹配正文与文件名，中文可用；无命中输出为空且退出码 0。",
  evidence: "fixture/kb.mjs search 分支（toLowerCase + includes）",
})
await call("B", "verify", { task: t2, evidence: "运行 node --test fixture/test/kb.test.mjs：「中文子串搜索」用例通过" })

await call("A", "claim", { task: t3 })
await call("A", "complete", {
  task: t3,
  summary: "delete 按 add 的同一路径删除；README 写明四个子命令；自带 node --test 自动化测试。",
  evidence: "fixture/README.md + fixture/test/kb.test.mjs",
})
await call("C", "verify", { task: t3, evidence: "复核 fixture/README.md 四个子命令说明与 delete 分支" })

// Simulate real session usage with the v2.7.0 TokenUsage.Info shape, then let observe() sync it.
host.requireSession(sessionOf("A")).tokens = { input: 800, output: 300, reasoning: 100, cache: { read: 200, write: 50 } }
host.requireSession(sessionOf("B")).tokens = { input: 900, output: 250, reasoning: 50, cache: { read: 150, write: 20 } }
host.requireSession(sessionOf("C")).tokens = { input: 700, output: 220, reasoning: 80, cache: { read: 100, write: 10 } }
await host.callTool("team_observe", sessionOf("A"))

// Verification enters finalizing while the runtime settles the last usage update.
let state = await host.callRpc("get", { teamID })
const settleDeadline = Date.now() + 2000
while (state.status === "finalizing" && Date.now() < settleDeadline) {
  ensure(state.reward === undefined, "reward is not granted before final settlement")
  await new Promise((resolve) => setTimeout(resolve, 5))
  state = await host.callRpc("get", { teamID })
}
ensure(state.status === "completed", `team completed after final settlement (got ${state.status})`)
ensure(state.reward === 1, `team reward is 1 (got ${state.reward})`)
ensure(state.tasks.length === 3 && state.tasks.every((task: any) => task.status === "verified"), "all 3 tasks verified")
ensure(state.budget.tokensObserved === 3930, `tokensObserved is 3930 (got ${state.budget.tokensObserved})`)
ensure(state.messages.length >= 4, "at least 4 team messages recorded")

// Independent acceptance on the delivered directory.
const acceptance = runAcceptance(deliverableDir)

// Negative control: an empty deliverable must be rejected, so the harness is not a rubber stamp.
const emptyDir = join(outDir, "negative-empty")
mkdirSync(emptyDir, { recursive: true })
const negative = runAcceptance(emptyDir)
rmSync(emptyDir, { recursive: true, force: true })
writeFileSync(join(outDir, "negative-acceptance.json"), JSON.stringify(negative, null, 2) + "\n", "utf8")
ensure(negative.ok === false, "empty deliverable is rejected by the acceptance harness")

const bundle = writeEvidenceBundle({
  outDir,
  state,
  acceptance,
  deliverableDir,
  meta: {
    mode: "dryrun",
    driver: "FakeOpenCode + scripted member actions (no LLM called; deliverable is a copy of fixture/)",
    runID: `dryrun-${teamID}`,
    models: null,
    notes: [
      "这是记录链路演练，不是真实模型验收：决策者是脚本，交付物是 fixture 拷贝（不得当作 Live Verified）。",
      `负向自检：空交付目录被验收器拒绝 = ${!negative.ok}（见 negative-acceptance.json）。`,
      "真实首跑时把脚本成员换成真实 Session/模型，其余流程（建队→工具→验收→证据包）不变。",
    ],
  },
})

await handle.dispose()

console.log(
  `dryrun OK · team ${teamID} · status=${state.status} reward=${state.reward} · messages=${state.messages.length} events=${state.events.length} · tokensObserved=${state.budget.tokensObserved}/200000`,
)
console.log(
  `acceptance: ${acceptance.ok ? "ACCEPTED" : "REJECTED"} (${acceptance.checks.filter((c) => c.ok).length}/${acceptance.checks.length}) · negative control rejected=${!negative.ok}`,
)
console.log(`evidence bundle: ${bundle.outDir} → ${bundle.files.join(", ")}`)
if (!acceptance.ok) {
  for (const check of acceptance.checks) console.log(`  ${check.ok ? "PASS" : "FAIL"} ${check.id}: ${check.detail}`)
  process.exit(1)
}
