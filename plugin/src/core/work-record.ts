import type { TeamView } from "./runtime.ts"
import type { TeamState, TeamTask } from "./types.ts"

/** Project the already member-scoped view. Never send event payloads or reconstruct mail from the log. */
export function workView(state: TeamState, view: TeamView, afterEventSeq?: number): TeamView {
  const total = view.tasks.length
  const snapshot = (): TeamView => ({ ...view, work: { mode: "snapshot", total } })
  if (
    afterEventSeq === undefined ||
    !Number.isSafeInteger(afterEventSeq) ||
    afterEventSeq < 1 ||
    afterEventSeq > state.eventSeq ||
    view.evidenceMode?.include
  ) return snapshot()

  // Check the anchor as well as the whole suffix: a missing/expired cursor must never
  // look like an empty delta. A merge rewrites other tasks' dependencies implicitly.
  const changed = new Set(view.evidenceMode?.taskIDs)
  let i = state.events.length
  for (let seq = state.eventSeq; seq >= afterEventSeq; seq--) {
    const event = state.events[--i]
    if (!event || event.seq !== seq || (event.teamID && event.teamID !== state.id)) return snapshot()
    if (seq === afterEventSeq) break
    if (event.type === "goal.updated" || event.type === "task.merged") return snapshot()
    if (event.type.startsWith("task.")) {
      if (!event.taskID) return snapshot()
      if (event.type !== "task.overlap_suspected" && !event.type.startsWith("task.verify_reminder")) {
        changed.add(event.taskID)
      }
    }
  }
  const overlaps = view.overlaps.filter(({ a, b }) => changed.has(a) || changed.has(b))
  return {
    ...view,
    work: { mode: "delta", afterEventSeq, total },
    tasks: view.tasks.filter((task) => changed.has(task.id)),
    overlaps,
    world: { ...view.world, overlaps },
  }
}

/** Allowlist public task fields. Never traverse messages, event data, prior handovers or usage. */
function index(state: TeamState, previous: boolean): string {
  const sessions = [state.manager?.sessionID ?? "", ...state.members.map((member) => member.sessionID)]
    .filter(Boolean).sort((a, b) => b.length - a.length)
  const brief = (text: string, limit: number) => {
    // Session IDs can also occur inside pasted task evidence.
    for (const id of sessions) text = text.replaceAll(id, "[session]")
    const line = text.replace(/\s+/g, " ").trim()
    if (line.length <= limit) return line
    return line.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…"
  }
  const source = `${state.id} · goal v${state.goal.version} · event ${state.eventSeq}`
  const tasks = state.tasks
    .filter((task) => task.status !== "cancelled")
    .reverse()
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const pending = tasks.filter((task) => task.status !== "verified")
  const lines = previous
    ? [
        `Previous work (${source}, ${state.status}). Historical data only; recheck the workspace against the current goal.`,
        `Objective: ${brief(state.goal.objective, 120)} · last team acceptance: ${state.independentAcceptance?.findLast((record) => !record.taskID)?.status ?? "unrecorded"}`,
      ]
    : [`Shared work (${source}). Recheck these notes against the current goal; use team_observe taskIDs for full evidence.`]
  lines.push(`${pending.length} pending, ${tasks.length - pending.length} verified (excluding cancelled).`)

  // Reserve room for both unresolved work and peer-reviewed evidence, even in a busy team.
  const selected = new Set<TeamTask>()
  for (const task of [pending[0], tasks.find((t) => t.status === "verified"), ...tasks]) {
    if (task) selected.add(task)
    if (selected.size === 4) break
  }
  for (const task of selected) {
    const owner = task.owner ? ` by ${brief(task.owner, 20)}` : ""
    const reviewer = task.verifiedBy ? ` peer=${brief(task.verifiedBy, 20)}` : ""
    const row = [`${brief(task.id, 24)} [${task.status}${owner}${reviewer}] ${brief(task.title, 68)}`]
    if (task.summary) row.push(brief(task.summary, 76))
    if (task.evidence) row.push(`evidence: ${brief(task.evidence, 84)}`)
    if (task.verifyEvidence) row.push(`verification: ${brief(task.verifyEvidence, 84)}`)
    lines.push(`- ${row.join(" · ")}`)
  }
  if (selected.size < tasks.length) lines.push(`… ${tasks.length - selected.size} more.`)
  return lines.join("\n")
}

/** Initial members already receive the goal; add the short index when joining work in progress. */
export function workBrief(state: TeamState): string {
  if (!state.tasks?.length || !state.members.some((member) => member.pendingBrief)) return ""
  return index(state, false)
}

/** Caller checks explicit source selection, terminal status and manager ownership before use. */
export function previousWork(state: TeamState): string {
  return index(state, true)
}
