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

async function sessionMessages(sessionID) {
  const msgs = await call("GET", `/api/session/${sessionID}/message`)
  const list = Array.isArray(msgs) ? msgs : (msgs.data ?? msgs.messages ?? [])
  return [...list].sort((a, b) => (a.time?.created ?? 0) - (b.time?.created ?? 0))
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
async function syntheticMessages(sessionID) {
  const messages = await sessionMessages(sessionID)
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
      return { status: found.state?.status ?? "unknown", text: content, part: found }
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

const syntheticB1 = await syntheticMessages(cSession("B"))
const syntheticC1 = await syntheticMessages(cSession("C"))
const syntheticA1 = await syntheticMessages(cSession("A"))
const notice = (items, taskID) =>
  items.find(
    (item) =>
      item.metadata?.harmes?.kind === "notice" &&
      item.metadata?.harmes?.taskID === taskID &&
      item.metadata?.harmes?.teamID === closureID,
  )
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
const verified2 = await promptTool(cSession("B"), "team_verify", { task: "t2", evidence: "B confirmed C's review" })
check("t2 completed by C and verified by B", completed2.status === "completed" && verified2.status === "completed", `${completed2.text.slice(0, 60)} | ${verified2.text.slice(0, 60)}`)

const closureFinal = await rpc("get", { teamID: closureID })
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
// The rejected call still runs a session turn, so session-activity events (member.busy /
// member.idle / usage.sampled) may be appended and the member's real token usage is still
// accounted for. "No state change" therefore means: same status/reward/tasks/messages,
// same message spend, no new task.created, and tokensObserved only grows monotonically.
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
const rejected = await promptTool(cSession("A"), "team_create_task", { title: "late task after completion" })
const closureAfterReject = await rpc("get", { teamID: closureID })
check("post-completion tool call rejected with team_not_running", rejected.text.includes("team_not_running"), rejected.text.slice(0, 140))
check(
  "rejected call did not change team state",
  teamSnapshot(closureAfterReject) === snapshotBeforeReject &&
    closureAfterReject.events.filter((event) => event.type === "task.created").length === taskCreatedBeforeReject &&
    closureAfterReject.budget.tokensObserved >= tokensBeforeReject,
  `tasks=${closureAfterReject.tasks.length} task.created=${closureAfterReject.events.filter((event) => event.type === "task.created").length} tokensObserved=${tokensBeforeReject}->${closureAfterReject.budget.tokensObserved}`,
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
  "request_help",
  "offer_help",
  "propose",
  "challenge",
  "handoff",
  "goal",
].map((name) => `team_${name}`)
if (STUB_LOG) {
  const entries = stubEntries()
  const seen = new Set()
  for (const entry of entries) for (const name of entry.teamTools ?? []) seen.add(name)
  const missing = EXPECTED_TEAM_TOOLS.filter((name) => !seen.has(name))
  const extra = [...seen].filter((name) => !EXPECTED_TEAM_TOOLS.includes(name))
  check(
    "all 14 team_* tools were registered and exposed to the model",
    missing.length === 0 && extra.length === 0,
    `seen=${seen.size} missing=${missing.join(",") || "-"} extra=${extra.join(",") || "-"}`,
  )
} else {
  console.log("SKIP  team_* tool exposure check (HARMES_STUB_LOG not set)")
}

// Snapshot taken right before the host is restarted (consumed by persist.mjs).
writeJson("pre-restart-state.json", {
  closure: await rpc("get", { teamID: closureID }),
  lifecycle: await rpc("get", { teamID: lifecycleID }),
})

const failed = checks.filter((entry) => !entry.ok)
writeJson("verify-summary.json", { base: BASE, at: new Date().toISOString(), ok: failed.length === 0, checks, closureTeamID: closureID, lifecycleTeamID: lifecycleID })
console.log(`\n${failed.length === 0 ? "REAL_HOST_CLOSURE_VERIFY_OK" : "REAL_HOST_CLOSURE_VERIFY_FAILED"} · ${checks.filter((c) => c.ok).length}/${checks.length} checks`)
if (failed.length > 0) process.exit(1)
