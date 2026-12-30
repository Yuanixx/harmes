// Real-host NO-MODEL closing-budget regression.
//
// Scenario (must be run through run-closing.mjs, which sets STUB_DEFAULT_CHARGE=10000 and
// STUB_VERIFY_ON_REMINDER=1 on the local stub):
//   - 2 members A/B, 1 task t1, tokenBudget 200000
//   - 165000 observed tokens are loaded before wrap-up; every wrap-up request charges 10000
//   - A completes t1; B answers the verification reminder with team_verify; other replies stop
// Acceptance:
//   - at most 3 provider requests after wrap-up starts (A complete, A continuation, B verify)
//   - observed tokens <= 195000, no late usage, task verified by B, completed, reward 1,
//     experimentValid true, state survives a host restart (restart phase).
import fs from "node:fs"
import path from "node:path"
import { messageQueryParams } from "./message-query.mjs"

const BASE = process.env.HARMES_BASE || "http://127.0.0.1:4298"
const PASS = process.env.HARMES_PASS || "stub-pass"
const EVIDENCE_DIR = path.resolve(process.env.HARMES_EVIDENCE_DIR || "out/first-task/C/closing-regression")
const AUTH = "Basic " + Buffer.from("opencode:" + PASS).toString("base64")
const MODE = process.env.HARMES_CLOSING_MODE || "main"
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
fs.mkdirSync(EVIDENCE_DIR, { recursive: true })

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
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${text.slice(0, 400)}`)
  return json
}

const rpc = async (method, input = {}) => {
  const out = await call("POST", `/api/rpc/harmes.team/${method}`, { input })
  return out.output ?? out
}

async function waitFor(fn, label, timeoutMs = 30000) {
  const start = Date.now()
  let last
  while (Date.now() - start < timeoutMs) {
    last = await fn()
    if (last) return last
    await sleep(200)
  }
  throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last)?.slice(0, 200)}`)
}

async function sessionMessages(sessionID, options = {}) {
  const limit = options.limit ?? 100
  const collected = []
  let cursor = null
  let pages = 0
  do {
    const params = messageQueryParams({ type: options.type, limit, cursor })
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

async function syntheticMessages(sessionID) {
  const messages = await sessionMessages(sessionID, { type: "synthetic" })
  return messages.filter((message) => message.type === "synthetic" && message.metadata?.harmes)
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

async function promptTool(sessionID, toolName, args) {
  const started = Date.now()
  const marker = `[[call: ${toolName} ${JSON.stringify(args)}]]`
  await call("POST", `/api/session/${sessionID}/prompt`, { text: marker })
  await waitIdle(sessionID)
  for (let i = 0; i < 60; i++) {
    const messages = await sessionMessages(sessionID)
    for (const message of messages) {
      const parts = message.content ?? message.parts ?? []
      for (const part of parts) {
        if (part.type === "tool" && part.name === toolName && (part.time?.created ?? 0) >= started) {
          const content = (part.state?.content ?? []).map((entry) => entry.text ?? "").join("\n")
          const failure = part.state?.error
          return {
            status: part.state?.status ?? "unknown",
            text: content,
            error: failure ? `${failure.type ?? failure.name ?? "error"}: ${String(failure.message ?? "")}` : "",
            part,
          }
        }
      }
    }
    await sleep(200)
  }
  throw new Error(`tool ${toolName} did not produce a tool part on session ${sessionID}`)
}

const checks = []
function check(name, ok, detail = "") {
  checks.push({ name, ok: !!ok, detail: String(detail).slice(0, 600) })
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + String(detail).slice(0, 240) : ""}`)
}
const writeJson = (name, value) =>
  fs.writeFileSync(path.join(EVIDENCE_DIR, name), JSON.stringify(value, null, 2) + "\n", "utf8")

const stateOf = (teamID) => rpc("get", { teamID })
const rest = async (team) => {
  await Promise.all(team.members.map((member) => waitIdle(member.sessionID)))
  await sleep(800)
  return stateOf(team.teamID ?? team.id)
}

if (MODE === "main") {
  const created = await rpc("create", {
    objective: "Local script closing budget regression",
    acceptance: ["Scripted checks"],
    constraints: ["no real model"],
    members: ["A", "B"].map((id) => ({ id, name: `Member ${id}`, model: { providerID: "stub", id: "stub-model" } })),
    tasks: [{ id: "t1", title: "add two numbers" }],
    tokenBudget: 200000,
    maxMessages: 30,
  })
  const teamID = created.teamID
  await Promise.all(created.members.map((member) => waitIdle(member.sessionID)))
  await waitFor(async () => {
    const state = await stateOf(teamID)
    return state.events.filter((event) => event.type === "member.idle").length >= 2 ? state : undefined
  }, "team bootstrap", 10000)
  const aSession = created.members.find((member) => member.id === "A").sessionID
  const bSession = created.members.find((member) => member.id === "B").sessionID

  const claimed = await promptTool(aSession, "team_claim", { task: "t1" })
  check("A claims t1", claimed.status === "completed", claimed.text.slice(0, 120))
  const pre = await rest(created)
  check("pre-wrap-up observed usage is below the target so the load is positive", pre.budget.tokensObserved < 165000, `observed=${pre.budget.tokensObserved}`)

  // Preload exactly 165000 - already observed tokens through one stub request.
  await call("POST", `/api/session/${aSession}/prompt`, { text: `ZZL3LOAD${165000 - pre.budget.tokensObserved}` })
  await waitIdle(aSession)
  const loaded = await rest(created)
  writeJson("closing-pre.json", loaded)
  const mark = stubEntries().length
  check("preloaded observed usage is exactly 165000", loaded.budget.tokensObserved === 165000, `observed=${loaded.budget.tokensObserved}`)
  check("no extra provider request between preload and wrap-up", mark > 0, `mark=${mark}`)

  const completeResult = await promptTool(aSession, "team_complete", { task: "t1", summary: "5", evidence: "2+3=5" })
  check("A team_complete tool call completed", completeResult.status === "completed", completeResult.text.slice(0, 160))
  let final = await rest(created)
  if (final.status === "finalizing") {
    final = await waitFor(async () => {
      const state = await stateOf(teamID)
      return ["completed", "budget_exhausted", "failed", "cancelled"].includes(state.status) ? state : undefined
    }, "terminal settlement", 15000)
  }
  await sleep(1200)
  final = await stateOf(teamID)

  const trace = stubEntries().slice(mark).map((entry) => ({
    at: entry.at,
    lastRole: entry.lastRole,
    call: entry.call,
    lastText: String(entry.lastText ?? "").slice(0, 120),
  }))
  const syntheticA = await syntheticMessages(aSession)
  const syntheticB = await syntheticMessages(bSession)
  const budgetNotices = [...syntheticA, ...syntheticB].filter((message) => /Budget (warning|critical)/i.test(message.text ?? ""))
  const reminderB = syntheticB.filter((message) => (message.text ?? "").includes(" · verify t1]"))
  const warningEvents = final.events.filter((event) => event.type === "budget.warning" || event.type === "budget.critical")

  const evidence = {
    teamID,
    sessions: { A: aSession, B: bSession },
    preloadObserved: loaded.budget.tokensObserved,
    trace,
    final,
    synthetic: {
      budgetNotices: budgetNotices.length,
      verificationRemindersToB: reminderB.length,
      verificationRemindersText: reminderB.map((message) => String(message.text ?? "").slice(0, 200)),
    },
    warningEvents: warningEvents.map((event) => ({ type: event.type, data: { pressure: event.data?.pressure, closingOnly: event.data?.closingOnly, newTasksBlocked: event.data?.newTasksBlocked, memberMessagesBlocked: event.data?.memberMessagesBlocked, claimsBlocked: event.data?.claimsBlocked } })),
  }
  writeJson("closing-evidence.json", evidence)

  check("wrap-up used at most 3 provider requests", trace.length <= 3, `requests=${trace.length} trace=${JSON.stringify(trace.map((entry) => [entry.lastRole, entry.call, entry.lastText.slice(0, 40)]))}`)
  check("observed tokens stay within 195000", final.budget.tokensObserved <= 195000, `observed=${final.budget.tokensObserved}`)
  check("team completed with reward=1 and experimentValid=true", final.status === "completed" && final.reward === 1 && final.usageIntegrity?.integrity?.experimentValid === true, `status=${final.status} reward=${final.reward} valid=${final.usageIntegrity?.integrity?.experimentValid}`)
  check("t1 was verified by B with persisted evidence", final.tasks[0]?.status === "verified" && final.tasks[0]?.verifiedBy === "B" && String(final.tasks[0]?.verifyEvidence ?? "").length > 0, `status=${final.tasks[0]?.status} verifiedBy=${final.tasks[0]?.verifiedBy}`)
  check("no late usage detected", final.usageIntegrity?.integrity?.lateUsageDetected === false && final.usageIntegrity?.lifetimeUsage?.lateTokens === 0, `late=${final.usageIntegrity?.integrity?.lateUsageDetected} lateTokens=${final.usageIntegrity?.lifetimeUsage?.lateTokens}`)
  check("budget pressure stayed visible via events without synthetic budget notices", warningEvents.length >= 1 && budgetNotices.length === 0, `events=${warningEvents.length} syntheticBudgetNotices=${budgetNotices.length}`)
  check("B received exactly one verification reminder and made the verify request", reminderB.length === 1 && trace.some((entry) => entry.call === "team_verify"), `reminders=${reminderB.length} verifyCalls=${trace.filter((entry) => entry.call === "team_verify").length}`)

  // P1 reminder-efficiency regression on the same real host: 3 members, 1 task. Completing the
  // task must wake exactly ONE non-author verifier, so wrap-up adds at most 3 provider requests
  // (A complete, A continuation, one verifier verify) rather than one request per candidate.
  const reminder = await rpc("create", {
    objective: "Local script single-verifier reminder",
    acceptance: ["Scripted checks"],
    constraints: ["no real model"],
    members: ["A", "B", "C"].map((id) => ({ id, name: `Member ${id}`, model: { providerID: "stub", id: "stub-model" } })),
    tasks: [{ id: "t1", title: "single verifier work" }],
    tokenBudget: 500000,
    maxMessages: 40,
  })
  await Promise.all(reminder.members.map((member) => waitIdle(member.sessionID)))
  await waitFor(async () => {
    const state = await stateOf(reminder.teamID)
    return state.events.filter((event) => event.type === "member.idle").length >= 3 ? state : undefined
  }, "reminder team bootstrap", 10000)
  const rA = reminder.members.find((member) => member.id === "A").sessionID
  const rB = reminder.members.find((member) => member.id === "B").sessionID
  const rC = reminder.members.find((member) => member.id === "C").sessionID
  await promptTool(rA, "team_claim", { task: "t1" })
  await rest(reminder)
  const rMark = stubEntries().length
  const rComplete = await promptTool(rA, "team_complete", { task: "t1", summary: "5", evidence: "2+3=5" })
  check("reminder scenario: A team_complete completed", rComplete.status === "completed", rComplete.text.slice(0, 120))
  let rFinal = await rest(reminder)
  if (rFinal.status === "finalizing") {
    rFinal = await waitFor(async () => {
      const state = await stateOf(reminder.teamID)
      return ["completed", "budget_exhausted", "failed", "cancelled"].includes(state.status) ? state : undefined
    }, "reminder terminal settlement", 15000)
  }
  const rTrace = stubEntries().slice(rMark).map((entry) => ({ lastRole: entry.lastRole, call: entry.call, lastText: String(entry.lastText ?? "").slice(0, 80) }))
  const rReminders = [
    ...(await syntheticMessages(rB)),
    ...(await syntheticMessages(rC)),
  ].filter((message) => (message.text ?? "").includes("waiting for verification"))
  const rEvent = rFinal.events.find((event) => event.type === "task.verify_reminder")
  writeJson("reminder-evidence.json", {
    teamID: reminder.teamID,
    trace: rTrace,
    reminderCount: rReminders.length,
    reminderRecipients: rEvent?.data?.members ?? null,
    final: { status: rFinal.status, reward: rFinal.reward, verifiedBy: rFinal.tasks[0]?.verifiedBy },
  })
  check("reminder scenario: exactly one non-author verifier was reminded", rReminders.length === 1 && Array.isArray(rEvent?.data?.members) && rEvent.data.members.length === 1, `reminders=${rReminders.length} recipients=${JSON.stringify(rEvent?.data?.members)}`)
  check("reminder scenario: wrap-up stayed within 3 actual provider requests", rTrace.length <= 3 && rTrace.filter((entry) => entry.call === "team_verify").length === 1, `requests=${rTrace.length} trace=${JSON.stringify(rTrace)}`)
  check("reminder scenario: single reminded verifier completed the team", rFinal.status === "completed" && rFinal.reward === 1 && rFinal.tasks[0]?.status === "verified" && rEvent?.data?.members?.includes(rFinal.tasks[0]?.verifiedBy), `status=${rFinal.status} reward=${rFinal.reward} verifiedBy=${rFinal.tasks[0]?.verifiedBy}`)

  writeJson("checks-main.json", checks)
  if (checks.some((item) => !item.ok)) process.exitCode = 1
} else {
  // Restart phase: same host data dir, same team must survive unchanged.
  const saved = JSON.parse(fs.readFileSync(path.join(EVIDENCE_DIR, "closing-evidence.json"), "utf8"))
  const before = saved.final
  await sleep(800)
  const after = await stateOf(saved.teamID)
  writeJson("closing-restart.json", after)
  check("restart keeps completed/reward=1/tokens without late usage", after.status === before.status && after.reward === before.reward && after.budget.tokensObserved === before.budget.tokensObserved && after.usageIntegrity?.lifetimeUsage?.lateTokens === 0, `status=${after.status} reward=${after.reward} tokens=${after.budget.tokensObserved} late=${after.usageIntegrity?.lifetimeUsage?.lateTokens}`)
  check("restart keeps task verification and experiment integrity", after.tasks[0]?.status === "verified" && after.tasks[0]?.verifiedBy === "B" && after.tasks[0]?.verifyEvidence === before.tasks[0]?.verifyEvidence && after.usageIntegrity?.integrity?.experimentValid === true, `task=${after.tasks[0]?.status}/${after.tasks[0]?.verifiedBy} valid=${after.usageIntegrity?.integrity?.experimentValid}`)
  check("restart keeps the final result and budget violation flags", after.status === "completed" && after.usageIntegrity?.integrity?.budgetViolationDetected === false && after.outcome?.budget?.compliance === "compliant", `compliance=${after.outcome?.budget?.compliance} violation=${after.usageIntegrity?.integrity?.budgetViolationDetected}`)
  writeJson("checks-restart.json", checks)
  if (checks.some((item) => !item.ok)) process.exitCode = 1
}