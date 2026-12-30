// Real-host NO-MODEL verification of Harmes closure + lifecycle behaviour.
//
// Host: real `opencode v2.7.0 serve` with an isolated config whose only provider is a local stub
// (tools/preflight-stub/stub-server.mjs). The stub answers "OK" or, when prompted with a
// [[call: tool {...}]] marker, returns a tool_call so the REAL OpenCode host executes the REAL
// registered team_* tool. No real model or external API is called.
//
// Assumes the server is already running (see tools/preflight-stub/run.mjs for orchestration).
import fs from "node:fs"
import path from "node:path"
import { messageQueryParams } from "./message-query.mjs"

const BASE = process.env.HARMES_BASE || "http://127.0.0.1:4198"
const PASS = process.env.HARMES_PASS || "stub-pass"
const EVIDENCE_DIR = path.resolve(process.env.HARMES_EVIDENCE_DIR || "out/first-task/C/preflight-stub")
const AUTH = "Basic " + Buffer.from("opencode:" + PASS).toString("base64")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
fs.mkdirSync(EVIDENCE_DIR, { recursive: true })

// Stub request log (optional): used to observe which tools the real host exposed to the model.
const STUB_LOG = process.env.HARMES_STUB_LOG || ""
const STUB_LOG_OFFSET = STUB_LOG && fs.existsSync(STUB_LOG) ? fs.statSync(STUB_LOG).size : 0
function stubEntries() {
  if (!STUB_LOG || !fs.existsSync(STUB_LOG)) return []
  const raw = fs.readFileSync(STUB_LOG).subarray(STUB_LOG_OFFSET).toString("utf8")
  const entries = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      entries.push(JSON.parse(line))
    } catch {
      // partial line still being appended
    }
  }
  return entries
}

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
  if (!res.ok) {
    const error = new Error(`${method} ${url} -> ${res.status} ${text.slice(0, 400)}`)
    error.status = res.status
    error.body = text
    throw error
  }
  return json
}

const rpc = async (method, input = {}) => {
  const out = await call("POST", `/api/rpc/harmes.team/${method}`, { input })
  return out.output ?? out
}

const rpcExpectError = async (method, input) => {
  try {
    await rpc(method, input)
    return null
  } catch (error) {
    return String(error)
  }
}

async function waitFor(fn, label, timeoutMs = 30000) {
  const start = Date.now()
  let last
  while (Date.now() - start < timeoutMs) {
    last = await fn()
    if (last) return last
    await sleep(250)
  }
  throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last)?.slice(0, 200)}`)
}

/**
 * Earlier finalizing is asynchronous (post-commit interrupts + stable-read hold), so a final
 * tool part completing does not mean the team has reached its terminal state yet. Poll the real
 * team state with a bounded timeout instead of reading once immediately after team_verify.
 */
async function waitTerminal(teamID, label, timeoutMs = 20000) {
  return waitFor(async () => {
    const state = await rpc("get", { teamID })
    return ["completed", "budget_exhausted", "failed", "cancelled"].includes(state.status) ? state : undefined
  }, label, timeoutMs)
}

async function sessionMessages(sessionID, options = {}) {
  const limit = options.limit ?? 100
  const type = options.type
  const collected = []
  let cursor = null
  let pages = 0
  do {
    const params = messageQueryParams({ type, limit, cursor })
    const msgs = await call("GET", `/api/session/${sessionID}/message?${params.toString()}`)
    const list = Array.isArray(msgs) ? msgs : (msgs.data ?? msgs.messages ?? [])
    collected.push(...list)
    cursor = Array.isArray(msgs) ? null : (msgs.cursor?.next ?? null)
    pages++
    if (pages > 1000) throw new Error(`message pagination exceeded 1000 pages for ${sessionID}`)
  } while (cursor)
  const deduped = new Map()
  collected.forEach((message, index) => deduped.set(message.id ?? `index:${index}`, message))
  return [...deduped.values()].sort((a, b) => (a.time?.created ?? 0) - (b.time?.created ?? 0))
}

async function waitIdle(sessionID) {
  const start = Date.now()
  while (Date.now() - start < 30000) {
    try {
      await call("POST", `/api/experimental/session/${sessionID}/wait`)
      return
    } catch (error) {
      if (String(error).includes("503") || String(error).includes("ServiceUnavailable")) {
        await sleep(250)
        continue
      }
      throw error
    }
  }
  throw new Error(`timeout waiting for session ${sessionID}`)
}

/**
 * Synthetic deliveries (briefs / notices / member messages) are persisted as session messages
 * with `type: "synthetic"` and `metadata.harmes`. `GET /api/session/:id/inbox` does NOT expose
 * them (it returns an empty list), so delivery is observed from the session message log.
 */
async function syntheticMessages(sessionID, options = {}) {
  const messages = await sessionMessages(sessionID, { type: "synthetic", ...options })
  return messages.filter((message) => message.type === "synthetic" && message.metadata?.harmes)
}

/** Prompt a member session with a scripted tool_call marker and return the real tool result. */
async function promptTool(sessionID, toolName, args, options = {}) {
  const started = Date.now()
  const marker = `[[call: ${toolName} ${JSON.stringify(args)}]]`
  await call("POST", `/api/session/${sessionID}/prompt`, { text: marker })
  await waitIdle(sessionID)
  for (let i = 0; i < 60; i++) {
    const messages = await sessionMessages(sessionID)
    let found
    for (const message of messages) {
      const parts = message.content ?? message.parts ?? []
      for (const part of parts) {
        if (part.type === "tool" && part.name === toolName && (part.time?.created ?? 0) >= started) found = part
      }
    }
    if (found) {
      const content = (found.state?.content ?? []).map((entry) => entry.text ?? "").join("\n")
      const failure = found.state?.error
      const error = failure
        ? `${failure.type ?? failure.name ?? "error"}: ${String(failure.message ?? "").slice(0, 120)}`
        : ""
      return { status: found.state?.status ?? "unknown", text: content, error, part: found }
    }
    if (options.optional) return { status: "missing", text: "", part: null }
    await sleep(200)
  }
  throw new Error(`tool ${toolName} did not produce a tool part on session ${sessionID}`)
}

const checks = []
function check(name, ok, detail = "") {
  checks.push({ name, ok: !!ok, detail: String(detail).slice(0, 500) })
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + String(detail).slice(0, 200) : ""}`)
}

const writeJson = (name, value) =>
  fs.writeFileSync(path.join(EVIDENCE_DIR, name), JSON.stringify(value, null, 2) + "\n", "utf8")

// ================================================================ closure team (3 members, 2 tasks)
const pluginResponse = await call("GET", "/api/plugin")
const pluginList = Array.isArray(pluginResponse) ? pluginResponse : (pluginResponse.data ?? [])
const harmesPlugin = pluginList.find((entry) => entry.id === "harmes.team")
check(
  "real host loaded the harmes.team plugin as active",
  !!harmesPlugin && harmesPlugin.state?.status === "active",
  JSON.stringify(harmesPlugin ?? null),
)

// Skills: real host discovers <configDir>/skills/<name>/SKILL.md (global) and
// <workdir>/.opencode/skills/<name>/SKILL.md (project) via GET /api/skill.
const skillsResponse = await call("GET", "/api/skill")
const skills = (skillsResponse.data ?? []).map((skill) => ({ id: skill.id, name: skill.name, path: skill.path }))
const harmesSkill = skills.find((skill) => skill.id === "harmes")
const collabSkill = skills.find((skill) => skill.id === "team-collaboration")
check(
  "Harmes and team-collaboration skills are discovered as available skills",
  !!harmesSkill && !!collabSkill,
  JSON.stringify(skills.map((skill) => skill.id)),
)
check(
  "global (config skills/) and project (.opencode/skills/) discovery paths both work",
  !!harmesSkill && /config[\\/]+skills[\\/]+harmes[\\/]+SKILL\.md$/i.test(harmesSkill.path ?? "") &&
    !!collabSkill && /\.opencode[\\/]+skills[\\/]+team-collaboration[\\/]+SKILL\.md$/i.test(collabSkill.path ?? ""),
  `${harmesSkill?.path ?? "missing"} | ${collabSkill?.path ?? "missing"}`,
)
writeJson("skills-discovery.json", { skills, harmesSkill: harmesSkill ?? null, collabSkill: collabSkill ?? null })

const closure = await rpc("create", {
  objective: "real-host no-model closure check: create tasks, claim, message by name, complete, verify",
  acceptance: ["two tasks created, claimed, completed and cross-verified; team completed with reward 1"],
  constraints: ["no real model; scripted stub tool calls"],
  members: ["A", "B", "C"].map((id, index) => ({
    id,
    name: ["Ada", "Bo", "Cy"][index],
    model: { providerID: "stub", id: "stub-model" },
  })),
  tokenBudget: 50000,
  maxMessages: 30,
})
const closureID = closure.teamID
const cSession = (id) => closure.members.find((m) => m.id === id).sessionID
console.log("closure team", closureID, JSON.stringify(closure.members))

await waitFor(async () => {
  const state = await rpc("get", { teamID: closureID })
  const bootstrapped = state.events.some((event) => event.type === "team.bootstrapped")
  const idles = state.events.filter((event) => event.type === "member.idle").length
  return bootstrapped && idles >= 3 ? state : undefined
}, "closure bootstrap")

// 1) A creates two tasks through the real team_create_task tool (t2 depends on t1)
const created1 = await promptTool(cSession("A"), "team_create_task", { title: "closure t1: produce answer" })
const created2 = await promptTool(cSession("A"), "team_create_task", {
  title: "closure t2: review answer",
  deps: ["t1"],
})
check("tool team_create_task executed twice", created1.status === "completed" && created2.status === "completed", `${created1.text.slice(0, 80)} | ${created2.text.slice(0, 80)}`)

const s1 = await rpc("get", { teamID: closureID })
check("tasks t1 and t2 exist, created by A", s1.tasks.length === 2 && s1.tasks[0].id === "t1" && s1.tasks[1].id === "t2" && s1.tasks.every((task) => task.createdBy === "A"), JSON.stringify(s1.tasks.map((task) => [task.id, task.status, task.deps])))
check("task-created notices are not charged to the message budget", s1.budget.messagesSpent === 0 && s1.messages.length === 0, `messagesSpent=${s1.budget.messagesSpent} messages=${s1.messages.length}`)

const syntheticA1 = await syntheticMessages(cSession("A"))
const notice = (items, taskID) =>
  items.find(
    (item) =>
      item.metadata?.harmes?.kind === "notice" &&
      item.metadata?.harmes?.taskID === taskID &&
      item.metadata?.harmes?.teamID === closureID,
  )
// Notices are coalesced and rate limited (30ms window / 500ms minimum interval by default), so a
// second notice created shortly after the first may arrive slightly later as one synthetic item.
await waitFor(async () => {
  const b = await syntheticMessages(cSession("B"))
  const c = await syntheticMessages(cSession("C"))
  return notice(b, "t2") && notice(c, "t2") ? true : undefined
}, "task-created notices for t2 after coalescing/rate limiting")
const syntheticB1 = await syntheticMessages(cSession("B"))
const syntheticC1 = await syntheticMessages(cSession("C"))
const noticeText = (items, taskID) => (notice(items, taskID)?.text ?? "").slice(0, 80)
check("B received task-created notices for t1 and t2", !!notice(syntheticB1, "t1") && !!notice(syntheticB1, "t2"), `${noticeText(syntheticB1, "t1")} | ${noticeText(syntheticB1, "t2")}`)
check("C received task-created notices for t1 and t2", !!notice(syntheticC1, "t1") && !!notice(syntheticC1, "t2"), `${noticeText(syntheticC1, "t1")} | ${noticeText(syntheticC1, "t2")}`)
check("A (creator) did not receive its own task notice", !notice(syntheticA1, "t1") && !notice(syntheticA1, "t2"), `A synthetic items=${syntheticA1.length}`)

// 2) B claims t1 and messages A by display name ("Ada")
const claimed = await promptTool(cSession("B"), "team_claim", { task: "t1" })
check("tool team_claim executed by B", claimed.status === "completed" && claimed.text.includes("You own t1"), claimed.text.slice(0, 120))
const sent = await promptTool(cSession("B"), "team_message", { to: "Ada", text: "B claimed t1; pinging A by display name." })
const s2 = await rpc("get", { teamID: closureID })
const namedMessage = s2.messages.find((message) => message.text.includes("pinging A by display name"))
check("team_message by display name resolved to member A", !!namedMessage && namedMessage.to.length === 1 && namedMessage.to[0] === "A", JSON.stringify(namedMessage ? { from: namedMessage.from, to: namedMessage.to } : null))
const syntheticA2 = await syntheticMessages(cSession("A"))
const deliveredMessage = syntheticA2.find(
  (item) =>
    item.metadata?.harmes?.kind === "message" &&
    item.metadata?.harmes?.messageID === namedMessage?.id &&
    item.metadata?.harmes?.from === "B" &&
    (item.text ?? "").includes("pinging A by display name"),
)
check("A session received the message addressed by name", !!deliveredMessage, `A synthetic items=${syntheticA2.length}`)
check("message sent by tool returned messageID and resolved recipient", sent.status === "completed" && /^Sent m1 to A\./.test(sent.text), sent.text.slice(0, 120))

// Read receipts (ADR-0009): plain observe reports unread without marking; markRead records receipts + events.
const observeUnread = await promptTool(cSession("A"), "team_observe", {})
check(
  "A observe reports 1 unread message without marking it read",
  observeUnread.status === "completed" && observeUnread.text.includes("Unread for you: 1 (m1)"),
  observeUnread.text.split("\n").filter((line) => /Unread|Marked read|#1/.test(line)).join(" | ").slice(0, 220),
)
const s2Unread = await rpc("get", { teamID: closureID })
const m1BeforeRead = s2Unread.messages.find((message) => message.id === "m1")
check(
  "plain observe did not record a read receipt",
  (m1BeforeRead?.reads ?? []).length === 0 && !s2Unread.events.some((event) => event.type === "message.read"),
  `reads=${JSON.stringify(m1BeforeRead?.reads ?? [])}`,
)
const readByTool = await promptTool(cSession("A"), "team_observe", { markRead: true })
const s2Read = await rpc("get", { teamID: closureID })
const m1AfterRead = s2Read.messages.find((message) => message.id === "m1")
const readEvents = s2Read.events.filter((event) => event.type === "message.read")
check(
  "team_observe markRead records a read receipt for m1 by A",
  readByTool.status === "completed" &&
    readByTool.text.includes("Marked read: 1 (m1)") &&
    (m1AfterRead?.reads ?? []).some((read) => read.memberID === "A"),
  `reads=${JSON.stringify(m1AfterRead?.reads ?? [])}`,
)
check(
  "message.read event records member, message and via=observe",
  readEvents.length === 1 &&
    readEvents[0].memberID === "A" &&
    readEvents[0].messageID === "m1" &&
    readEvents[0].data?.via === "observe",
  JSON.stringify(readEvents),
)
const readAgain = await promptTool(cSession("A"), "team_observe", { markRead: true })
const s2ReadAgain = await rpc("get", { teamID: closureID })
check(
  "markRead is idempotent and read receipts are not charged to the message budget",
  readAgain.status === "completed" &&
    readAgain.text.includes("Marked read: 0") &&
    (s2ReadAgain.messages.find((message) => message.id === "m1")?.reads?.length ?? 0) === 1 &&
    s2ReadAgain.events.filter((event) => event.type === "message.read").length === 1 &&
    s2ReadAgain.budget.messagesSpent === 1,
  `reads=${JSON.stringify(s2ReadAgain.messages.find((message) => message.id === "m1")?.reads ?? [])} events=${s2ReadAgain.events.filter((event) => event.type === "message.read").length} messagesSpent=${s2ReadAgain.budget.messagesSpent}`,
)

// 3) B completes t1; A verifies t1 (non-author)
const completed1 = await promptTool(cSession("B"), "team_complete", { task: "t1", summary: "t1 produced the answer", evidence: "answer.txt written by the team" })
check("tool team_complete executed by B", completed1.status === "completed", completed1.text.slice(0, 120))
const verified1 = await promptTool(cSession("A"), "team_verify", { task: "t1", evidence: "A reviewed answer.txt and confirms t1" })
check("tool team_verify executed by A (non-author)", verified1.status === "completed", verified1.text.slice(0, 120))
const s3 = await rpc("get", { teamID: closureID })
check("t1 verified by A", s3.tasks.find((task) => task.id === "t1")?.verifiedBy === "A", JSON.stringify(s3.tasks.map((task) => [task.id, task.status, task.verifiedBy ?? null])))
check("team still running after first task (t2 not done)", s3.status === "running", `status=${s3.status}`)

// 4) C claims t2 (dependency t1 done), completes; B verifies t2 -> team completed
const claimed2 = await promptTool(cSession("C"), "team_claim", { task: "t2" })
check("tool team_claim executed by C for t2", claimed2.status === "completed", claimed2.text.slice(0, 120))
const completed2 = await promptTool(cSession("C"), "team_complete", { task: "t2", summary: "t2 review passed", evidence: "checked answer.txt against acceptance" })
const closureFinalVerifyLogStart = stubEntries().length
const verified2 = await promptTool(cSession("B"), "team_verify", { task: "t2", evidence: "B confirmed C's review" })
check("t2 completed by C and verified by B", completed2.status === "completed" && verified2.status === "completed", `${completed2.text.slice(0, 60)} | ${verified2.text.slice(0, 60)}`)
check(
  "final team_verify tool part is completed (not aborted/interrupted)",
  verified2.status === "completed",
  `status=${verified2.status}${verified2.error ? ` error=${verified2.error}` : ""}`,
)

const closureFinal = await waitTerminal(closureID, "closure finalizing settlement")
const eventTypes = closureFinal.events.map((event) => event.type)
check("team reached completed with reward=1", closureFinal.status === "completed" && closureFinal.reward === 1, `status=${closureFinal.status} reward=${closureFinal.reward}`)
check("both tasks verified, non-author verifiers", closureFinal.tasks.length === 2 && closureFinal.tasks.every((task) => task.status === "verified" && task.verifiedBy && task.verifiedBy !== task.owner), JSON.stringify(closureFinal.tasks.map((task) => [task.id, task.owner, task.verifiedBy])))
check("event sequence records task lifecycle and completion", ["task.created", "task.claimed", "task.completed", "task.verified", "team.completed"].every((type) => eventTypes.includes(type)), JSON.stringify(eventTypes))
check("event sequence records the message read receipt", eventTypes.includes("message.read") && closureFinal.messages.every((message) => message.reads?.some((read) => read.memberID === "A")), JSON.stringify(closureFinal.messages.map((message) => ({ id: message.id, reads: message.reads ?? [] }))))
check(
  "every member's activity is recorded as member.busy and member.idle events",
  ["A", "B", "C"].every(
    (id) =>
      closureFinal.events.some((event) => event.type === "member.busy" && event.memberID === id) &&
      closureFinal.events.some((event) => event.type === "member.idle" && event.memberID === id),
  ),
  JSON.stringify(
    ["A", "B", "C"].map((id) => [
      id,
      closureFinal.events.filter((event) => event.memberID === id && (event.type === "member.busy" || event.type === "member.idle")).map((event) => `${event.type}:${event.data?.reason ?? ""}`),
    ]),
  ),
)
check(
  "task completion returns the owner to available with member.idle(task_completed)",
  ["B", "C"].every((id) =>
    closureFinal.events.some(
      (event) => event.type === "member.idle" && event.memberID === id && event.data?.reason === "task_completed" && event.data?.status === "available",
    ),
  ),
  JSON.stringify(closureFinal.events.filter((event) => event.type === "member.idle" && event.data?.reason === "task_completed").map((event) => [event.memberID, event.data?.taskID])),
)
check(
  "completion marks active members idle and emits member.idle(team_completed)",
  closureFinal.members.every((member) => member.status === "idle") &&
    ["A", "B", "C"].every((id) =>
      closureFinal.events.some(
        (event) => event.type === "member.idle" && event.memberID === id && event.data?.reason === "team_completed" && event.data?.status === "idle",
      ),
    ),
  `statuses=${closureFinal.members.map((member) => `${member.id}:${member.status}`).join(",")}`,
)

// 5) post-completion mutation must be rejected and not change team state.
// The rejected call is a deliberate probe that still runs a session turn. The frozen settlement
// snapshot (budget.tokensObserved / outcome / usageIntegrity.settlementSnapshot) must NOT move;
// any usage the probe adds belongs to usageIntegrity.lifetimeUsage (late tokens) and is a test
// artifact, not autonomous wrap-up consumption.
const taskCreatedBeforeReject = closureFinal.events.filter((event) => event.type === "task.created").length
const teamSnapshot = (state) =>
  JSON.stringify({
    status: state.status,
    reward: state.reward,
    tasks: state.tasks,
    messages: state.messages,
    messageUnits: state.budget.messageUnits,
    maxMessages: state.budget.maxMessages,
    messagesSpent: state.budget.messagesSpent,
    tokenBudget: state.budget.tokenBudget,
  })
const snapshotBeforeReject = teamSnapshot(closureFinal)
const tokensBeforeReject = closureFinal.budget.tokensObserved
const outcomeBeforeReject = JSON.stringify(closureFinal.outcome ?? null)
const settlementSnapshotBeforeReject = JSON.stringify(closureFinal.usageIntegrity?.settlementSnapshot ?? null)
const closureProbeLogStart = stubEntries().length
const rejected = await promptTool(cSession("A"), "team_create_task", { title: "late task after completion" })
const closureProbeLogEnd = stubEntries().length
const closureAfterReject = await rpc("get", { teamID: closureID })
check("post-completion tool call rejected with team_not_running", rejected.text.includes("team_not_running"), rejected.text.slice(0, 140))
check(
  "rejected call did not change team state",
  teamSnapshot(closureAfterReject) === snapshotBeforeReject &&
    closureAfterReject.events.filter((event) => event.type === "task.created").length === taskCreatedBeforeReject,
  `tasks=${closureAfterReject.tasks.length} task.created=${closureAfterReject.events.filter((event) => event.type === "task.created").length}`,
)
check(
  "frozen settlement snapshot and outcome stay immutable after deliberate post-completion probe",
  closureAfterReject.budget.tokensObserved === tokensBeforeReject &&
    JSON.stringify(closureAfterReject.outcome ?? null) === outcomeBeforeReject &&
    JSON.stringify(closureAfterReject.usageIntegrity?.settlementSnapshot ?? null) === settlementSnapshotBeforeReject,
  `tokensObserved=${tokensBeforeReject}->${closureAfterReject.budget.tokensObserved} lifetime=${closureAfterReject.usageIntegrity?.lifetimeUsage?.tokens ?? "n/a"}`,
)
const probeLifetimeTokens = closureAfterReject.usageIntegrity?.lifetimeUsage?.tokens ?? tokensBeforeReject
check(
  "any deliberate post-completion probe usage is kept only in lifetimeUsage, separate from the snapshot",
  probeLifetimeTokens === tokensBeforeReject ||
    (!!closureAfterReject.usageIntegrity &&
      closureAfterReject.usageIntegrity.lifetimeUsage.lateTokens ===
        probeLifetimeTokens - closureAfterReject.usageIntegrity.settlementSnapshot.tokens &&
      closureAfterReject.usageIntegrity.integrity.lateUsageDetected === true),
  `snapshot=${tokensBeforeReject} lifetime=${probeLifetimeTokens} late=${closureAfterReject.usageIntegrity?.lifetimeUsage?.lateTokens ?? "n/a"} experimentValid=${closureAfterReject.usageIntegrity?.integrity?.experimentValid ?? "n/a"}`,
)

const deliveries = {}
for (const id of ["A", "B", "C"]) {
  deliveries[id] = (await syntheticMessages(cSession(id))).map((item) => ({
    id: item.id,
    at: item.time?.created ?? null,
    text: item.text ?? "",
    harmes: item.metadata?.harmes ?? null,
  }))
}
writeJson("closure-deliveries.json", deliveries)
writeJson("closure-state.json", closureFinal)
writeJson("closure-summary.json", { teamID: closureID, sessions: closure.members.map((m) => ({ id: m.id, sessionID: m.sessionID })), checks })

// ================================================================ lifecycle team (pause / resume / cancel)
const lifecycle = await rpc("create", {
  objective: "real-host no-model lifecycle check: pause, resume, cancel",
  acceptance: ["pause rejects mutations, resume restores running, cancel interrupts and freezes"],
  constraints: ["no real model"],
  members: [
    { id: "A", name: "Ada", model: { providerID: "stub", id: "stub-model" } },
    { id: "B", name: "Bo", model: { providerID: "stub", id: "stub-model" } },
  ],
  tasks: [{ id: "t1", title: "lifecycle initial task" }],
  tokenBudget: 50000,
  maxMessages: 20,
})
const lifecycleID = lifecycle.teamID
const lifecycleSession = (id) => lifecycle.members.find((member) => member.id === id).sessionID
console.log("lifecycle team", lifecycleID, JSON.stringify(lifecycle.members))

await waitFor(async () => {
  const state = await rpc("get", { teamID: lifecycleID })
  const bootstrapped = state.events.some((event) => event.type === "team.bootstrapped")
  const idles = state.events.filter((event) => event.type === "member.idle").length
  return bootstrapped && idles >= 2 ? state : undefined
}, "lifecycle bootstrap")

// Initial tasks passed at creation: recorded as task.created and announced like later tasks.
const lifecycleBoot = await rpc("get", { teamID: lifecycleID })
const initialTaskEvents = lifecycleBoot.events.filter((event) => event.type === "task.created" && event.taskID === "t1" && event.memberID === "A")
check(
  "initial task passed at creation is recorded as task.created",
  lifecycleBoot.tasks.length === 1 && lifecycleBoot.tasks[0].id === "t1" && initialTaskEvents.length === 1,
  `tasks=${lifecycleBoot.tasks.length} task.created=${initialTaskEvents.length} events=${lifecycleBoot.events.slice(0, 4).map((event) => event.type).join(",")}`,
)
const initialNoticeB = (await syntheticMessages(lifecycleSession("B"))).filter(
  (item) => item.metadata?.harmes?.kind === "notice" && item.metadata?.harmes?.taskID === "t1" && item.metadata?.harmes?.teamID === lifecycleID,
)
const initialNoticeA = (await syntheticMessages(lifecycleSession("A"))).filter(
  (item) => item.metadata?.harmes?.kind === "notice" && item.metadata?.harmes?.taskID === "t1",
)
check(
  "initial task notice reaches the other member only",
  initialNoticeB.length === 1 && initialNoticeA.length === 0 && (initialNoticeB[0].text ?? "").includes("new task t1"),
  `B=${initialNoticeB.length} A=${initialNoticeA.length}`,
)

const paused = await rpc("pause", { teamID: lifecycleID, reason: "preflight pause", actor: "preflight" })
const sPaused = await rpc("get", { teamID: lifecycleID })
check("pause moves team to paused and records team.paused", paused.status === "paused" && sPaused.status === "paused" && sPaused.events.some((event) => event.type === "team.paused"), `status=${sPaused.status} events=${sPaused.events.map((e) => e.type).slice(-3).join(",")}`)
const interruptedEvents = sPaused.events.filter((event) => event.type === "member.interrupted")
check(
  "pause interrupts every active member and records member.interrupted(why=paused)",
  interruptedEvents.length === 2 &&
    interruptedEvents.every((event) => event.memberID && event.data?.why === "paused" && event.data?.sessionID) &&
    sPaused.members.every((member) => member.status !== "offline"),
  `interrupted=${interruptedEvents.length} status=${sPaused.members.map((member) => `${member.id}:${member.status}`).join(",")}`,
)
const tellWhilePaused = await rpcExpectError("tell", { teamID: lifecycleID, to: "A", text: "should be rejected while paused" })
const sPaused2 = await rpc("get", { teamID: lifecycleID })
check("mutation while paused is rejected and not stored", !!tellWhilePaused && sPaused2.messages.length === 0, String(tellWhilePaused).slice(0, 140))

const resumed = await rpc("resume", { teamID: lifecycleID, actor: "preflight" })
const sResumed = await rpc("get", { teamID: lifecycleID })
check("resume restores running and records team.resumed", resumed.status === "running" && sResumed.status === "running" && sResumed.events.some((event) => event.type === "team.resumed"), `status=${sResumed.status}`)
const resumedMemberEvents = sResumed.events.filter((event) => event.type === "member.resumed")
check(
  "resume records member.resumed for every active member",
  resumedMemberEvents.length === 2 && resumedMemberEvents.every((event) => event.memberID && event.data?.sessionID),
  `member.resumed=${resumedMemberEvents.length} members=${resumedMemberEvents.map((event) => event.memberID).join(",")}`,
)

const cancelled = await rpc("cancel", { teamID: lifecycleID, reason: "preflight cancel", actor: "preflight" })
const sCancelled = await rpc("get", { teamID: lifecycleID })
const cancelEvents = sCancelled.events.filter((event) => event.type === "team.cancelled")
const offlineEvents = sCancelled.events.filter((event) => event.type === "member.offline")
check("cancel sets cancelled/reward=0 and records team.cancelled", cancelled.status === "cancelled" && sCancelled.status === "cancelled" && sCancelled.reward === 0 && cancelEvents.length === 1, `status=${sCancelled.status} reward=${sCancelled.reward}`)
check("cancel emits member.offline for every member and marks them offline", offlineEvents.length === 2 && sCancelled.members.every((member) => member.status === "offline"), `offlineEvents=${offlineEvents.length} memberStatus=${sCancelled.members.map((m) => m.status).join(",")}`)
check("cancelled team rejects further mutations", !!(await rpcExpectError("tell", { teamID: lifecycleID, to: "A", text: "late after cancel" })) && (await rpc("get", { teamID: lifecycleID })).messages.length === 0, "tell after cancel rejected")

const lifecycleFinal = await rpc("get", { teamID: lifecycleID })
writeJson("lifecycle-state.json", lifecycleFinal)
writeJson("lifecycle-summary.json", {
  teamID: lifecycleID,
  sessions: lifecycle.members.map((m) => ({ id: m.id, sessionID: m.sessionID })),
  events: lifecycleFinal.events.map((event) => ({ seq: event.seq, type: event.type, memberID: event.memberID ?? null, data: event.data ?? null })),
  checks: checks.slice(-10),
})

// ================================================================ managed team (v0.4: ordinary session -> team_create)
const managerCreated = await call("POST", "/api/session", { title: "harmes manager session", agent: "build" })
const managerID = managerCreated.data?.id ?? managerCreated.id
const managerInfo = await call("GET", `/api/session/${managerID}`)
check(
  "an ordinary session is created as the team manager (agent build, model stub/stub-model)",
  !!managerID && (managerInfo.data?.agent ?? managerInfo.agent) === "build",
  `manager=${managerID} agent=${managerInfo.data?.agent ?? managerInfo.agent}`,
)

const managedCreate = await promptTool(managerID, "team_create", {
  objective: "real-host managed team check: create a team from an ordinary session",
  acceptance: ["team created with 3 members, managed from the creating session, result delivered"],
  constraints: ["no real model; scripted stub tool calls"],
  tokenBudget: 50000,
  maxMessages: 30,
})
const managedMatch = /Created Harmes team (team_[A-Za-z0-9]+)/.exec(managedCreate.text ?? "")
const managedID = managedMatch?.[1]
check(
  "ordinary session calls team_create and gets a teamID with 3 members",
  managedCreate.status === "completed" && !!managedID && managedCreate.text.includes("3 independent members"),
  (managedCreate.text ?? "").slice(0, 160),
)
await waitFor(async () => {
  if (!managedID) return undefined
  const state = await rpc("get", { teamID: managedID })
  return state.events.some((event) => event.type === "team.bootstrapped") ? state : undefined
}, "managed team bootstrap")
const managedState = await rpc("get", { teamID: managedID })
const managedSession = (id) => managedState.members.find((member) => member.id === id).sessionID
check(
  "team records the creating session as manager and creates A/B/C members inheriting its agent",
  managedState.manager?.sessionID === managerID &&
    managedState.members.length === 3 &&
    managedState.members.map((member) => member.id).join(",") === "A,B,C" &&
    (await Promise.all(managedState.members.map(async (member) => {
      const info = await call("GET", `/api/session/${member.sessionID}`)
      return (info.data?.agent ?? info.agent) === "build"
    }))).every(Boolean),
  `manager=${managedState.manager?.sessionID} members=${managedState.members.map((m) => `${m.id}:${m.sessionID}`).join(",")}`,
)
const managedBriefs = await Promise.all(managedState.members.map(async (member) => (await syntheticMessages(member.sessionID)).some((item) => item.metadata?.harmes?.kind === "brief" && item.metadata?.harmes?.teamID === managedID)))
check("all 3 managed-team members received the shared goal brief", managedBriefs.every(Boolean), JSON.stringify(managedBriefs))

const managedList = await promptTool(managerID, "team_list", {})
check(
  "team_list shows the manager's team",
  managedList.status === "completed" && managedList.text.includes(managedID),
  (managedList.text ?? "").slice(0, 160),
)
const managedStatus = await promptTool(managerID, "team_status", { teamID: managedID })
check(
  "team_status returns the manager view with manager metadata",
  managedStatus.status === "completed" && managedStatus.text.includes("Manager session:") && managedStatus.text.includes(managedID),
  (managedStatus.text ?? "").slice(0, 160),
)
const managedLimit = await promptTool(managerID, "team_create", { objective: "second active team", acceptance: ["x"] })
check(
  "a manager cannot run a second active team at the same time (team_limit)",
  managedLimit.status === "completed" && managedLimit.text.includes("team_limit"),
  (managedLimit.text ?? "").slice(0, 160),
)
const managedBudgetLimit = await promptTool(managerID, "team_create", { objective: "huge budget", acceptance: ["x"], tokenBudget: 5000000 })
check(
  "team_create rejects budgets above the configured cap (budget_limit)",
  managedBudgetLimit.status === "completed" && managedBudgetLimit.text.includes("budget_limit"),
  (managedBudgetLimit.text ?? "").slice(0, 160),
)
// A member session never receives the manager-only tools (context hook hides them from the
// per-request table), so the real host rejects those calls itself. Verify the exact host error,
// the per-request tool table, the unchanged team list/manager ownership, and keep the runtime
// permission path covered for non-manager ordinary sessions (and by offline no-hook tests).
const outsideCreated = await call("POST", "/api/session", { title: "harmes unrelated session", agent: "build" })
const outsideID = outsideCreated.data?.id ?? outsideCreated.id
const outsiderProbe = await promptTool(outsideID, "team_status", { teamID: managedID })
check(
  "an unrelated non-manager session still sees manager tools and is denied by the plugin (not_team_manager)",
  outsiderProbe.status === "completed" && (outsiderProbe.text ?? "").includes("not_team_manager"),
  (outsiderProbe.text ?? "").slice(0, 160),
)
const allTeamIDs = async () =>
  (await rpc("list")).teams
    .map((team) => team.teamID ?? team.id)
    .filter(Boolean)
    .sort()
const teamsBeforeGuard = await allTeamIDs()
const memberNested = await promptTool(managedSession("A"), "team_create", { objective: "nested team", acceptance: ["x"] })
const nestedRequestEntry = (() => {
  const entries = stubEntries()
  return entries.filter((entry) => entry.call === "team_create").at(-1) ?? null
})()
const nestedErrorOk =
  memberNested.status !== "completed" &&
  !(memberNested.text ?? "") &&
  (memberNested.error ?? "").includes("Tool is not available for this request: team_create") &&
  memberNested.part?.executed === false
const nestedTableOk =
  !STUB_LOG ||
  (!!nestedRequestEntry &&
    Array.isArray(nestedRequestEntry.teamTools) &&
    !nestedRequestEntry.teamTools.includes("team_create") &&
    nestedRequestEntry.teamTools.length === 19)
check(
  "a team member cannot create a nested team (host rejects hidden team_create; table excludes it)",
  nestedErrorOk && nestedTableOk,
  `status=${memberNested.status} executed=${memberNested.part?.executed} error=${memberNested.error} teamTools=${nestedRequestEntry?.teamTools?.length ?? "n/a"}${STUB_LOG ? "" : " (stub log unavailable)"}`,
)
const memberManage = await promptTool(managedSession("A"), "team_status", { teamID: managedID })
const manageRequestEntry = (() => {
  const entries = stubEntries()
  return entries.filter((entry) => entry.call === "team_status").at(-1) ?? null
})()
const manageErrorOk =
  memberManage.status !== "completed" &&
  !(memberManage.text ?? "") &&
  (memberManage.error ?? "").includes("Tool is not available for this request: team_status") &&
  memberManage.part?.executed === false
const manageTableOk =
  !STUB_LOG ||
  (!!manageRequestEntry &&
    Array.isArray(manageRequestEntry.teamTools) &&
    !manageRequestEntry.teamTools.includes("team_status") &&
    manageRequestEntry.teamTools.length === 19)
check(
  "a team member cannot manage the team (host rejects hidden team_status; table excludes it)",
  manageErrorOk && manageTableOk,
  `status=${memberManage.status} executed=${memberManage.part?.executed} error=${memberManage.error} teamTools=${manageRequestEntry?.teamTools?.length ?? "n/a"}${STUB_LOG ? "" : " (stub log unavailable)"}`,
)
const teamsAfterGuard = await allTeamIDs()
const guardedTeamState = await rpc("get", { teamID: managedID })
const guardSideEffectFree =
  JSON.stringify(teamsBeforeGuard) === JSON.stringify(teamsAfterGuard) &&
  teamsAfterGuard.includes(managedID) &&
  (teamsBeforeGuard.length === (await allTeamIDs()).length) &&
  guardedTeamState.manager?.sessionID === managerID &&
  guardedTeamState.tasks.length === managedState.tasks.length &&
  guardedTeamState.members.every((member) => managedState.members.some((before) => before.id === member.id && before.sessionID === member.sessionID))
check(
  "member management denials create no team, keep the team ID list and manager ownership unchanged",
  guardSideEffectFree,
  `before=${teamsBeforeGuard.join(",")} after=${teamsAfterGuard.join(",")} manager=${guardedTeamState.manager?.sessionID}`,
)
writeJson("denials.json", {
  outside: outsiderProbe,
  nested: memberNested,
  status: memberManage,
  nestedRequest: nestedRequestEntry,
  manageRequest: manageRequestEntry,
  teamsBeforeGuard,
  teamsAfterGuard,
  guardedManager: guardedTeamState.manager?.sessionID ?? null,
})

// pause / resume through management tools
const managedPause = await promptTool(managerID, "team_pause", { teamID: managedID, reason: "managed pause" })
const pausedState = await rpc("get", { teamID: managedID })
check(
  "team_pause pauses the managed team",
  managedPause.status === "completed" && pausedState.status === "paused" && pausedState.events.some((event) => event.type === "team.paused" && event.data?.actor === "manager"),
  `status=${pausedState.status}`,
)
const managedResume = await promptTool(managerID, "team_resume", { teamID: managedID })
const resumedState = await rpc("get", { teamID: managedID })
check("team_resume resumes the managed team", managedResume.status === "completed" && resumedState.status === "running", `status=${resumedState.status}`)

// cooperative file locks: conflict rejected, normalized path, released by owner
const lockA = await promptTool(managedSession("A"), "team_lock_file", { path: "src/app.ts", note: "editing app" })
const lockB = await promptTool(managedSession("B"), "team_lock_file", { path: "SRC//app.ts" })
const lockedState = await rpc("get", { teamID: managedID })
check(
  "team_lock_file grants A the lock and rejects B's conflicting lock on a normalized path",
  lockA.status === "completed" &&
    lockB.status === "completed" &&
    lockB.text.includes("file_locked") &&
    lockedState.fileLocks?.length === 1 &&
    lockedState.fileLocks[0].owner === "A" &&
    lockedState.fileLocks[0].path === "src/app.ts",
  `A=${(lockA.text ?? "").slice(0, 80)} | B=${(lockB.text ?? "").slice(0, 100)}`,
)
const unlockA = await promptTool(managedSession("A"), "team_unlock_file", { path: "src/app.ts" })
check(
  "team_unlock_file releases the owner's lock",
  unlockA.status === "completed" && unlockA.text.includes("Released: src/app.ts") && ((await rpc("get", { teamID: managedID })).fileLocks ?? []).length === 0,
  (unlockA.text ?? "").slice(0, 120),
)

// managed team closure: task flow completes the team and delivers the final result to the manager session
const mTask = await promptTool(managedSession("A"), "team_create_task", { title: "managed t1: produce result" })
const mClaim = await promptTool(managedSession("B"), "team_claim", { task: "t1" })
const mComplete = await promptTool(managedSession("B"), "team_complete", { task: "t1", summary: "managed deliverable produced", evidence: "out/managed.txt" })
const managedFinalVerifyLogStart = stubEntries().length
const mVerify = await promptTool(managedSession("A"), "team_verify", { task: "t1", evidence: "A checked out/managed.txt" })
check(
  "managed team members create, claim, complete and cross-verify a task",
  [mTask, mClaim, mComplete, mVerify].every((result) => result.status === "completed") && mVerify.text.includes("t1 verified"),
  `${mComplete.text.slice(0, 60)} | ${mVerify.text.slice(0, 60)}`,
)
check(
  "managed final team_verify tool part is completed (not aborted/interrupted)",
  mVerify.status === "completed",
  `status=${mVerify.status}${mVerify.error ? ` error=${mVerify.error}` : ""}`,
)
const managedFinal = await waitTerminal(managedID, "managed finalizing settlement")
check(
  "managed team reaches completed with reward=1 and records the manager",
  managedFinal.status === "completed" && managedFinal.reward === 1 && managedFinal.manager?.sessionID === managerID,
  `status=${managedFinal.status} reward=${managedFinal.reward}`,
)
const resultNotice = await waitFor(async () => {
  const items = await syntheticMessages(managerID)
  return items.find((item) => item.metadata?.harmes?.kind === "result" && item.metadata?.harmes?.teamID === managedID)
}, "final result delivered to manager session")
check(
  "final result notice is delivered to the manager session (kind=result, status=completed, reward=1)",
  resultNotice.metadata?.harmes?.status === "completed" &&
    resultNotice.metadata?.harmes?.reward === 1 &&
    (resultNotice.text ?? "").includes("final result") &&
    (resultNotice.text ?? "").includes("managed deliverable produced") &&
    (resultNotice.text ?? "").includes("A checked out/managed.txt"),
  `status=${resultNotice.metadata?.harmes?.status} reward=${resultNotice.metadata?.harmes?.reward}`,
)
const managedResultLogStart = stubEntries().length
const managedResult = await promptTool(managerID, "team_result", { teamID: managedID })
const managedResultLogEnd = stubEntries().length
const managedResultState = await rpc("get", { teamID: managedID })
check(
  "team_result returns the full structured record and marks the result delivered once",
  managedResult.status === "completed" &&
    managedResult.text.includes("final result: completed") &&
    managedResult.text.includes("observed tokens") &&
    managedResultState.manager?.resultDeliveredAt > 0 &&
    (await syntheticMessages(managerID)).filter((item) => item.metadata?.harmes?.kind === "result" && item.metadata?.harmes?.teamID === managedID).length === 1,
  (managedResult.text ?? "").slice(0, 160),
)

// a second managed team can be created once the first is terminal; cancelling it delivers its own result
const managed2 = await promptTool(managerID, "team_create", { objective: "managed cancel check", acceptance: ["cancel delivers result"], members: 2 })
const managed2ID = /Created Harmes team (team_[A-Za-z0-9]+)/.exec(managed2.text ?? "")?.[1]
const managedCancel = managed2ID ? await promptTool(managerID, "team_cancel", { teamID: managed2ID, reason: "managed cancel" }) : { status: "missing", text: "" }
const managed2State = managed2ID ? await rpc("get", { teamID: managed2ID }) : null
const cancelResult = managed2ID
  ? await waitFor(async () => (await syntheticMessages(managerID)).find((item) => item.metadata?.harmes?.kind === "result" && item.metadata?.harmes?.teamID === managed2ID), "cancel result delivery")
  : null
check(
  "a terminal team frees the manager to create another; team_cancel ends it and delivers a cancelled result",
  managed2.status === "completed" &&
    !!managed2ID &&
    managedCancel.status === "completed" &&
    managed2State?.status === "cancelled" &&
    managed2State?.reward === 0 &&
    managed2State?.members.every((member) => member.status === "offline") &&
    cancelResult?.metadata?.harmes?.status === "cancelled",
  `team2=${managed2ID} status=${managed2State?.status} result=${cancelResult?.metadata?.harmes?.status}`,
)
writeJson("managed-state.json", { first: managedFinal, second: managed2State })
writeJson("managed-summary.json", {
  teamID: managedID,
  managerSessionID: managerID,
  members: managedFinal.members.map((member) => ({ id: member.id, sessionID: member.sessionID })),
  checks: checks.slice(-15),
})

// ================================================================ tool registration surface
const EXPECTED_TEAM_TOOLS = [
  "observe",
  "message",
  "broadcast",
  "create_task",
  "claim",
  "release",
  "complete",
  "verify",
  "set_intent",
  "merge_task",
  "cancel_task",
  "request_help",
  "offer_help",
  "propose",
  "challenge",
  "handoff",
  "goal",
  "create",
  "list",
  "status",
  "pause",
  "resume",
  "cancel",
  "result",
  "record_acceptance",
  "lock_file",
  "unlock_file",
].map((name) => `team_${name}`)
function partTimes(result) {
  const part = result?.part ?? {}
  const state = part.state ?? {}
  const time = state.time ?? part.time ?? {}
  return {
    createdAt: time.created ?? null,
    ranAt: time.ran ?? null,
    completedAt: time.completed ?? time.end ?? null,
  }
}

/**
 * Separate request-level accounting from tool durability and usage accounting.
 * `requestSentAt` comes from the stub HTTP log (a model request reached the provider stub).
 * `toolPartCompletedAt` is the host tool part's durable completion time.
 * `stepEndedObservedAt` / `usageSampledObservedAt` are plugin event receipt times;
 * they are intentionally NOT treated as the same instant as request dispatch or billing.
 */
async function buildRequestAccounting(entries) {
  const entriesView = entries.map((entry, index) => ({
    index,
    at: entry.at ?? null,
    call: entry.call ?? null,
    toolCallId: entry.toolCallId ?? null,
    lastRole: entry.lastRole ?? null,
    lastToolCallId: entry.lastToolCallId ?? null,
    lastToolText: entry.lastToolText ?? null,
    lastText: entry.lastText ?? null,
  }))
  const findVerifyEntry = (startIndex) => {
    const from = Math.min(startIndex ?? 0, entriesView.length)
    for (let i = from; i < entriesView.length; i++) {
      const entry = entriesView[i]
      if (entry.call === "team_verify" && typeof entry.toolCallId === "string") return entry
    }
    return null
  }
  const closureVerify = findVerifyEntry(closureFinalVerifyLogStart)
  const managedVerify = findVerifyEntry(managedFinalVerifyLogStart)
  const probeEntries = entriesView.slice(closureProbeLogStart, closureProbeLogEnd)
  const probeRequest = probeEntries.find((entry) => entry.call === "team_create_task") ?? null
  const managerResultEntries = entriesView.filter(
    (entry) =>
      entry.lastRole === "user" &&
      typeof entry.lastText === "string" &&
      entry.lastText.includes("[Harmes") &&
      entry.lastText.includes("final result]"),
  )
  const probeIndexSet = new Set(
    [...Array(Math.max(0, closureProbeLogEnd - closureProbeLogStart)).keys()].map((offset) => closureProbeLogStart + offset),
  )
  const managerResultIndexSet = new Set(managerResultEntries.map((entry) => entry.index))
  const classified = entriesView.map((entry) => {
    let kind = "other"
    if (managerResultIndexSet.has(entry.index)) kind = "manager_result_delivery"
    else if (probeIndexSet.has(entry.index)) kind = "active_terminal_probe"
    else if (closureVerify && entry.index === closureVerify.index) kind = "final_verify_request"
    else if (managedVerify && entry.index === managedVerify.index) kind = "final_verify_request"
    else if (closureVerify && entry.lastToolCallId === closureVerify.toolCallId) kind = "finalization_extra_request"
    else if (managedVerify && entry.lastToolCallId === managedVerify.toolCallId) kind = "finalization_extra_request"
    else if (entry.lastToolCallId) kind = "normal_tool_continuation"
    else if (entry.call) kind = "normal_tool_call"
    return { ...entry, kind }
  })
  const counts = {
    totalRequests: entriesView.length,
    normalToolCallRequests: classified.filter((entry) => entry.kind === "normal_tool_call").length,
    normalToolContinuationRequests: classified.filter((entry) => entry.kind === "normal_tool_continuation").length,
    normalWrapUpRequests: classified.filter(
      (entry) => entry.kind === "normal_tool_call" || entry.kind === "normal_tool_continuation",
    ).length,
    finalVerifyRequests: classified.filter((entry) => entry.kind === "final_verify_request").length,
    finalizationExtraRequests: classified.filter((entry) => entry.kind === "finalization_extra_request").length,
    activeTerminalProbeRequests: classified.filter((entry) => entry.kind === "active_terminal_probe").length,
    managerResultDeliveryRequests: classified.filter((entry) => entry.kind === "manager_result_delivery").length,
    otherRequests: classified.filter((entry) => entry.kind === "other").length,
  }
  const extraAfter = (verifyEntry) =>
    verifyEntry
      ? classified
          .filter((entry) => entry.lastToolCallId === verifyEntry.toolCallId)
          .map((entry) => ({
            at: entry.at,
            call: entry.call,
            lastToolCallId: entry.lastToolCallId,
            deltaMsFromVerifyRequest: typeof entry.at === "number" && typeof verifyEntry.at === "number" ? entry.at - verifyEntry.at : null,
          }))
      : []
  const eventsAtOrAfter = (events, at) =>
    at === null || at === undefined ? [] : (events ?? []).filter((event) => typeof event.at === "number" && event.at >= at)
  const verifierIDFor = (team, taskID) => {
    const task = (team?.tasks ?? []).find((entry) => entry.id === taskID)
    return task?.verifiedBy ?? null
  }
  /**
   * RPC and managed teams use identical attribution: the verifier is the member recorded on the
   * final verified task, and only events inside this finalization window for that member are
   * attributed. Idle teammates interrupted first must never be reported as the verifier.
   */
  const buildVerifyTimeline = ({ team, verifyEntry, taskID, part }) => {
    const verifyAt = verifyEntry?.at ?? null
    const events = team?.events ?? []
    const finalizing =
      events.find((event) => event.type === "team.finalizing" && (verifyAt === null || event.at >= verifyAt)) ??
      events.find((event) => event.type === "team.finalizing")
    const windowStart = finalizing?.at ?? verifyAt ?? 0
    const completed = events.find((event) => event.type === "team.completed" && event.at >= windowStart)
    const windowEnd = completed?.at ?? null
    const windowEvents = events.filter(
      (event) => event.at >= windowStart && (windowEnd === null || event.at <= windowEnd),
    )
    const verifierID = verifierIDFor(team, taskID)
    const forVerifier = (event) => verifierID !== null && event.memberID === verifierID
    const stepEnded = windowEvents.find(
      (event) =>
        event.type === "settlement.execution_event" &&
        event.data?.type === "session.step.ended" &&
        forVerifier(event),
    )
    const executionInterrupted = windowEvents.find(
      (event) =>
        event.type === "settlement.execution_event" &&
        event.data?.type === "session.execution.interrupted" &&
        forVerifier(event),
    )
    const memberInterrupted = windowEvents.find(
      (event) => event.type === "member.interrupted" && forVerifier(event),
    )
    const usageEvents = windowEvents.filter((event) => event.type === "usage.sampled")
    return {
      verifierID,
      finalizationWindow: {
        finalizingObservedAt: finalizing?.at ?? null,
        completedObservedAt: completed?.at ?? null,
        startAt: windowStart,
        endAt: windowEnd,
      },
      finalVerifyRequestSentAt: verifyAt,
      finalVerifyToolPart: partTimes(part),
      finalizationExtraRequests: extraAfter(verifyEntry),
      stepEndedObservedAt: stepEnded?.at ?? null,
      executionInterruptedObservedAt: executionInterrupted?.at ?? null,
      memberInterruptedObservedAt: memberInterrupted?.at ?? null,
      memberInterrupted: memberInterrupted
        ? {
            at: memberInterrupted.at ?? null,
            memberID: memberInterrupted.memberID ?? null,
            why: memberInterrupted.data?.why ?? null,
            afterCommit: memberInterrupted.data?.afterCommit ?? null,
          }
        : null,
      memberInterruptedWhy: memberInterrupted?.data?.why ?? null,
      usageSampledObservedAt: usageEvents.map((event) => ({
        at: event.at,
        memberID: event.memberID ?? null,
        data: event.data ?? null,
      })),
      verifierUsage: usageEvents
        .flatMap((event) => {
          const member = (event.data?.members ?? []).find((entry) => entry.memberID === verifierID)
          if (!member) return []
          return [
            {
              at: event.at,
              memberID: verifierID,
              observed: member.observed ?? null,
              delta: member.delta ?? null,
              ok: member.ok ?? null,
              teamTokensObserved: event.data?.teamTokensObserved ?? null,
              totalDelta: event.data?.totalDelta ?? null,
            },
          ]
        }),
    }
  }
  const closureTimeline = buildVerifyTimeline({
    team: closureFinal,
    verifyEntry: closureVerify,
    taskID: "t2",
    part: verified2,
  })
  const managedTimeline = buildVerifyTimeline({
    team: managedFinal,
    verifyEntry: managedVerify,
    taskID: "t1",
    part: mVerify,
  })
  const probeAt = probeEntries[0]?.at ?? null
  const probeEvents = eventsAtOrAfter(closureAfterReject.events, probeAt)
  const managedResultRange = entriesView.slice(managedResultLogStart, managedResultLogEnd)
  const managedResultCallEntry =
    managedResultRange.find(
      (entry) =>
        entry.call === "team_result" &&
        typeof entry.toolCallId === "string" &&
        typeof entry.lastText === "string" &&
        entry.lastText.includes(managedID),
    ) ??
    managedResultRange.find((entry) => entry.call === "team_result" && typeof entry.toolCallId === "string") ??
    null
  const allManagerResultNotices = (await syntheticMessages(managerID)).filter(
    (item) => item.metadata?.harmes?.kind === "result",
  )
  const managedNotices = allManagerResultNotices.filter(
    (item) => item.metadata?.harmes?.teamID === managedID,
  )
  const managerResultNoticesByTeam = {}
  for (const item of allManagerResultNotices) {
    const teamID = item.metadata?.harmes?.teamID
    if (!teamID) continue
    managerResultNoticesByTeam[teamID] = (managerResultNoticesByTeam[teamID] ?? 0) + 1
  }
  const managerResultRequestsByTeam = {}
  for (const entry of managerResultEntries) {
    for (const teamID of Object.keys(managerResultNoticesByTeam)) {
      if ((entry.lastText ?? "").includes(teamID)) {
        managerResultRequestsByTeam[teamID] = (managerResultRequestsByTeam[teamID] ?? 0) + 1
      }
    }
  }
  return {
    schema: "harmes.preflight.request-accounting.v1",
    generatedAt: new Date().toISOString(),
    definitions: {
      requestSentAt: "stub-server HTTP request timestamp: the model request was emitted and reached the local stub",
      toolPartCompletedAt: "OpenCode host tool part durable completion time; tool result is persisted before session.step.ended",
      pluginObservedAt: "Harmes event receipt time for step.ended/interrupted/usage.sampled; async event delivery is not the host operation timestamp",
      note: "A request reaching the stub proves dispatch only. It does not prove completion, billing, or tool execution; usage accounting is recorded separately from frozen settlement snapshots.",
    },
    counts,
    closure: {
      teamID: closureID,
      finalVerifyToolCallId: closureVerify?.toolCallId ?? null,
      finalVerifyRequestSentAt: closureVerify?.at ?? null,
      timeline: closureTimeline,
    },
    managed: {
      teamID: managedID,
      finalVerifyToolCallId: managedVerify?.toolCallId ?? null,
      finalVerifyRequestSentAt: managedVerify?.at ?? null,
      timeline: managedTimeline,
    },
    activeTerminalProbe: {
      marker: "late task after completion",
      probeToolCallId: probeRequest?.toolCallId ?? null,
      requestSentAt: probeRequest?.at ?? null,
      toolPart: partTimes(rejected),
      requests: probeEntries,
      usageSampledObservedAt: probeEvents
        .filter((event) => event.type === "usage.sampled")
        .map((event) => ({ at: event.at, memberID: event.memberID ?? null, data: event.data ?? null })),
    },
    managerResultDelivery: {
      resultNoticeCreatedAt: resultNotice?.time?.created ?? null,
      // Global request/notification counts and the single managed team's result are separate:
      // the manager also receives a cancelled-team result in this preflight.
      globalDeliveryRequests: managerResultEntries.length,
      managedTeamDeliveryRequests: managerResultEntries.filter((entry) =>
        (entry.lastText ?? "").includes(managedID),
      ).length,
      requestsByTeam: managerResultRequestsByTeam,
      requests: managerResultEntries,
      resultNotices: {
        globalCount: allManagerResultNotices.length,
        managedTeamCount: managedNotices.length,
        byTeam: managerResultNoticesByTeam,
      },
      noticesSeen: managedNotices.length,
      teamResultCall: managedResultCallEntry
        ? {
            index: managedResultCallEntry.index,
            at: managedResultCallEntry.at,
            toolCallId: managedResultCallEntry.toolCallId,
            requestRange: {
              startIndex: managedResultLogStart,
              endIndex: managedResultLogEnd,
            },
            toolPart: partTimes(managedResult),
          }
        : null,
      teamResultToolCallId: managedResultCallEntry?.toolCallId ?? null,
      teamResultRequestSentAt: managedResultCallEntry?.at ?? null,
      teamResultToolPart: partTimes(managedResult),
    },
    requests: classified,
  }
}

if (STUB_LOG) {
  const entries = stubEntries()
  const seen = new Set()
  for (const entry of entries) for (const name of entry.teamTools ?? []) seen.add(name)
  const missing = EXPECTED_TEAM_TOOLS.filter((name) => !seen.has(name))
  const extra = [...seen].filter((name) => !EXPECTED_TEAM_TOOLS.includes(name))
  check(
    `all ${EXPECTED_TEAM_TOOLS.length} team_* tools were registered and exposed to the model`,
    missing.length === 0 && extra.length === 0,
    `seen=${seen.size} missing=${missing.join(",") || "-"} extra=${extra.join(",") || "-"}`,
  )
  const EXPORTED_MANAGER_TOOLS = [
    "team_create",
    "team_list",
    "team_status",
    "team_pause",
    "team_resume",
    "team_cancel",
    "team_result",
    "team_record_acceptance",
  ]
  const expectedMemberTools = EXPECTED_TEAM_TOOLS.filter((name) => !EXPORTED_MANAGER_TOOLS.includes(name))
  check(
    "tool surface split is 19 member tools and 27 manager/non-team tools",
    expectedMemberTools.length === 19 && EXPORTED_MANAGER_TOOLS.every((name) => EXPECTED_TEAM_TOOLS.includes(name)),
    `member=${expectedMemberTools.length} total=${EXPECTED_TEAM_TOOLS.length}`,
  )
  const roleAudit = entries
    .filter((entry) => Array.isArray(entry.teamTools))
    .map((entry) => {
      const memberIDs = Array.isArray(entry.members) ? entry.members : []
      const role = memberIDs.length > 0 ? "member" : "manager_or_plain"
      const expected = role === "member" ? expectedMemberTools : EXPECTED_TEAM_TOOLS
      const actual = [...entry.teamTools].sort()
      const wanted = [...expected].sort()
      const missing = wanted.filter((name) => !actual.includes(name))
      const extra = actual.filter((name) => !wanted.includes(name))
      return {
        at: entry.at,
        role,
        members: memberIDs,
        tools: entry.tools,
        teamTools: actual.length,
        others: entry.others,
        exact: missing.length === 0 && extra.length === 0,
        missing,
        extra,
      }
    })
  const memberRequests = roleAudit.filter((entry) => entry.role === "member")
  const nonMemberRequests = roleAudit.filter((entry) => entry.role === "manager_or_plain")
  const mismatched = roleAudit.filter((entry) => !entry.exact)
  const otherToolSets = [...new Set(roleAudit.map((entry) => JSON.stringify([...(entry.others ?? [])].sort())))]
  const nonHarmesStable = otherToolSets.length === 1 && JSON.parse(otherToolSets[0]).length === 11
  check(
    "per-request tool table audit: every member request exposes exactly 19 team_* tools, every manager/plain request exactly 27, and the 11 non-Harmes tools stay consistent",
    roleAudit.length > 0 &&
      memberRequests.length > 0 &&
      nonMemberRequests.length > 0 &&
      mismatched.length === 0 &&
      nonHarmesStable,
    `total=${roleAudit.length} member=${memberRequests.length} managerOrPlain=${nonMemberRequests.length} mismatched=${mismatched.length}${mismatched[0] ? ` first=${mismatched[0].role}:${mismatched[0].members?.join(",") ?? ""} missing=${mismatched[0].missing.join("+") || "-"} extra=${mismatched[0].extra.join("+") || "-"}` : ""} nonHarmesSets=${otherToolSets.length}`,
  )
  writeJson("role-tool-audit.json", {
    expected: { member: [...expectedMemberTools].sort(), managerOrPlain: [...EXPECTED_TEAM_TOOLS].sort() },
    counts: { total: roleAudit.length, member: memberRequests.length, managerOrPlain: nonMemberRequests.length, mismatched: mismatched.length },
    mismatched,
    nonHarmesToolSets: otherToolSets.map((set) => JSON.parse(set)),
    requests: roleAudit,
  })
  const accounting = await buildRequestAccounting(entries)
  writeJson("request-accounting.json", accounting)
  check(
    "request accounting captures final verify tool_call_ids and separates dispatch/tool/plugin observed timestamps",
    !!accounting.closure.finalVerifyToolCallId &&
      !!accounting.managed.finalVerifyToolCallId &&
      typeof accounting.counts.finalizationExtraRequests === "number",
    `closureExtra=${accounting.closure.timeline.finalizationExtraRequests.length} managedExtra=${accounting.managed.timeline.finalizationExtraRequests.length} probe=${accounting.counts.activeTerminalProbeRequests} manager=${accounting.counts.managerResultDeliveryRequests} normal=${accounting.counts.normalWrapUpRequests}`,
  )
  const timelineAttributionOk = (timeline) =>
    !!timeline.verifierID &&
    timeline.memberInterrupted !== null &&
    timeline.memberInterrupted.memberID === timeline.verifierID &&
    timeline.memberInterrupted.at === timeline.memberInterruptedObservedAt
  check(
    "finalization timeline events are attributed to the actual verifier (RPC and managed use the same logic)",
    timelineAttributionOk(accounting.closure.timeline) && timelineAttributionOk(accounting.managed.timeline),
    `closure=${accounting.closure.timeline.verifierID}/${accounting.closure.timeline.memberInterrupted?.memberID ?? "null"}(${accounting.closure.timeline.memberInterruptedWhy ?? "null"}) managed=${accounting.managed.timeline.verifierID}/${accounting.managed.timeline.memberInterrupted?.memberID ?? "null"}(${accounting.managed.timeline.memberInterruptedWhy ?? "null"})`,
  )
  check(
    "team_result tool_call_id is bound to the formal managed result request window",
    !!accounting.managerResultDelivery.teamResultToolCallId &&
      accounting.managerResultDelivery.teamResultCall?.requestRange?.startIndex <=
        accounting.managerResultDelivery.teamResultCall?.index &&
      accounting.managerResultDelivery.teamResultCall?.index <
        accounting.managerResultDelivery.teamResultCall?.requestRange?.endIndex,
    `id=${accounting.managerResultDelivery.teamResultToolCallId ?? "null"} range=${JSON.stringify(accounting.managerResultDelivery.teamResultCall?.requestRange ?? null)} index=${accounting.managerResultDelivery.teamResultCall?.index ?? "null"} globalNotices=${accounting.managerResultDelivery.resultNotices.globalCount} managedNotices=${accounting.managerResultDelivery.noticesSeen}`,
  )
  // Long-session cursor pagination: limit=1 forces multiple pages for the manager's result notices.
  const pagedSynthetic = await syntheticMessages(managerID, { limit: 1 })
  const pagedManagedResults = pagedSynthetic.filter(
    (item) => item.metadata?.harmes?.kind === "result" && item.metadata?.harmes?.teamID === managedID,
  )
  check(
    "synthetic message cursor pagination (limit=1) returns every manager result notice",
    pagedManagedResults.length === 1 &&
      pagedSynthetic.filter((item) => item.metadata?.harmes?.kind === "result").length ===
        accounting.managerResultDelivery.resultNotices.globalCount,
    `paged=${pagedSynthetic.length} managed=${pagedManagedResults.length} expectedManaged=1 expectedGlobal=${accounting.managerResultDelivery.resultNotices.globalCount}`,
  )
  // Optional strict gate: default records request counts without failing on extra requests; strict
  // mode requires zero post-finalization model requests and keeps tool integrity checks separate.
  if (process.env.HARMES_PREFLIGHT_STRICT === "1") {
    check(
      "strict preflight: final verifier tool parts completed (closure and managed)",
      verified2.status === "completed" && mVerify.status === "completed",
      `closure=${verified2.status} managed=${mVerify.status}`,
    )
    check(
      "strict preflight: zero post-finalization model requests (closure)",
      accounting.closure.timeline.finalizationExtraRequests.length === 0,
      `extra=${accounting.closure.timeline.finalizationExtraRequests.length}`,
    )
    check(
      "strict preflight: zero post-finalization model requests (managed)",
      accounting.managed.timeline.finalizationExtraRequests.length === 0,
      `extra=${accounting.managed.timeline.finalizationExtraRequests.length}`,
    )
  }
} else {
  console.log("SKIP  team_* tool exposure check (HARMES_STUB_LOG not set)")
}

// Snapshot taken right before the host is restarted (consumed by persist.mjs).
writeJson("pre-restart-state.json", {
  closure: await rpc("get", { teamID: closureID }),
  lifecycle: await rpc("get", { teamID: lifecycleID }),
  ...(managedID ? { managed: await rpc("get", { teamID: managedID }) } : {}),
})

const failed = checks.filter((entry) => !entry.ok)
writeJson("verify-summary.json", { base: BASE, at: new Date().toISOString(), ok: failed.length === 0, checks, closureTeamID: closureID, lifecycleTeamID: lifecycleID, managedTeamID: managedID ?? null })
console.log(`\n${failed.length === 0 ? "REAL_HOST_CLOSURE_VERIFY_OK" : "REAL_HOST_CLOSURE_VERIFY_FAILED"} · ${checks.filter((c) => c.ok).length}/${checks.length} checks`)
if (failed.length > 0) process.exit(1)
