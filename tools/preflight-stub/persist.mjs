// Real-host persistence check (NO MODEL).
//
// Run AFTER the real OpenCode host has been stopped and restarted on the SAME data directory.
// Compares the post-restart team state with the pre-restart snapshot written by verify.mjs, and
// checks that synthetic deliveries (briefs / notices / member messages) are still in the session
// message log. No real model or external API is called.
import fs from "node:fs"
import path from "node:path"

const BASE = process.env.HARMES_BASE || "http://127.0.0.1:4198"
const PASS = process.env.HARMES_PASS || "stub-pass"
const EVIDENCE_DIR = path.resolve(process.env.HARMES_EVIDENCE_DIR || "out/first-task/C/preflight-stub-closure")
const AUTH = "Basic " + Buffer.from("opencode:" + PASS).toString("base64")

async function call(method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { authorization: AUTH, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = text
  }
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${text.slice(0, 400)}`)
  return json
}

const rpc = async (method, input = {}) => {
  const out = await call("POST", `/api/rpc/harmes.team/${method}`, { input })
  return out.output ?? out
}

const checks = []
function check(name, ok, detail = "") {
  checks.push({ name, ok: !!ok, detail: String(detail).slice(0, 500) })
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + String(detail).slice(0, 200) : ""}`)
}

const readJson = (name) => JSON.parse(fs.readFileSync(path.join(EVIDENCE_DIR, name), "utf8"))
const writeJson = (name, value) =>
  fs.writeFileSync(path.join(EVIDENCE_DIR, name), JSON.stringify(value, null, 2) + "\n", "utf8")

const pre = readJson("pre-restart-state.json")
const closureSummary = readJson("closure-summary.json")
const lifecycleSummary = readJson("lifecycle-summary.json")

const afterClosure = await rpc("get", { teamID: pre.closure.id })
const afterLifecycle = await rpc("get", { teamID: pre.lifecycle.id })

check(
  "closure team state survived host restart unchanged",
  JSON.stringify(afterClosure) === JSON.stringify(pre.closure),
  `team=${afterClosure.id} status=${afterClosure.status} events=${afterClosure.events.length}`,
)
check(
  "lifecycle team state survived host restart unchanged",
  JSON.stringify(afterLifecycle) === JSON.stringify(pre.lifecycle),
  `team=${afterLifecycle.id} status=${afterLifecycle.status} events=${afterLifecycle.events.length}`,
)
check(
  "restored closure team is completed with reward=1 and 2 verified tasks",
  afterClosure.status === "completed" &&
    afterClosure.reward === 1 &&
    afterClosure.tasks.length === 2 &&
    afterClosure.tasks.every((task) => task.status === "verified" && task.verifiedBy && task.verifiedBy !== task.owner),
  JSON.stringify(afterClosure.tasks.map((task) => [task.id, task.owner, task.verifiedBy])),
)
check(
  "restored lifecycle team is cancelled with reward=0 and offline members",
  afterLifecycle.status === "cancelled" &&
    afterLifecycle.reward === 0 &&
    afterLifecycle.members.every((member) => member.status === "offline"),
  `status=${afterLifecycle.status} reward=${afterLifecycle.reward}`,
)

let afterManaged = null
if (pre.managed) {
  afterManaged = await rpc("get", { teamID: pre.managed.id })
  check(
    "managed team state survived host restart unchanged (manager and result delivery recorded)",
    JSON.stringify(afterManaged) === JSON.stringify(pre.managed) &&
      afterManaged.manager?.resultDeliveredAt > 0 &&
      afterManaged.status === "completed",
    `team=${afterManaged.id} status=${afterManaged.status} manager=${afterManaged.manager?.sessionID ?? "none"}`,
  )
}
let managedResultPersisted = null
if (pre.managed?.manager?.sessionID) {
  const raw = await call("GET", `/api/session/${pre.managed.manager.sessionID}/message`)
  const list = Array.isArray(raw) ? raw : (raw.data ?? raw.messages ?? [])
  const results = list.filter((message) => message.type === "synthetic" && message.metadata?.harmes?.kind === "result" && message.metadata?.harmes?.teamID === pre.managed.id)
  managedResultPersisted = results.length
  check(
    "final result delivery persisted in the manager session after restart",
    results.length === 1,
    `result notices=${results.length}`,
  )
}

const syntheticCounts = {}
for (const member of closureSummary.sessions) {
  const raw = await call("GET", `/api/session/${member.sessionID}/message`)
  const list = Array.isArray(raw) ? raw : (raw.data ?? raw.messages ?? [])
  syntheticCounts[member.id] = list.filter((message) => message.type === "synthetic" && message.metadata?.harmes).length
}
check(
  "synthetic deliveries persisted for all closure members",
  closureSummary.sessions.every((member) => syntheticCounts[member.id] > 0),
  JSON.stringify(syntheticCounts),
)

const failed = checks.filter((entry) => !entry.ok)
writeJson("persistence-summary.json", {
  base: BASE,
  at: new Date().toISOString(),
  ok: failed.length === 0,
  closureTeamID: closureSummary.teamID,
  lifecycleTeamID: lifecycleSummary.teamID,
  syntheticCounts,
  checks,
})
console.log(`\n${failed.length === 0 ? "REAL_HOST_PERSISTENCE_OK" : "REAL_HOST_PERSISTENCE_FAILED"} · ${checks.filter((c) => c.ok).length}/${checks.length} checks`)
if (failed.length > 0) process.exit(1)
