// OpenCode 2.7.0 rejects combining `cursor` with `order` (HTTP 400 InvalidCursorError).
// Only send `order` on the first page; cursor pages carry cursor + type + limit only.
export function messageQueryParams({ type, limit = 100, order = "asc", cursor = null } = {}) {
  const params = new URLSearchParams()
  if (type) params.set("type", type)
  params.set("limit", String(limit))
  if (cursor) params.set("cursor", cursor)
  else params.set("order", order)
  return params
}

// A coalesced notice can list tasks mentioned only by an idle wake. Match the creation
// header and its own author line in the same block as well as the delivery metadata.
export function taskCreationNotice(items, teamID, taskID, creator) {
  const prefix = `[Harmes · team ${teamID} · new task ${taskID}]\n${creator} created task ${taskID}: `
  return items.find((item) => {
    const meta = item.metadata?.harmes
    if (meta?.kind !== "notice" || meta.teamID !== teamID || typeof item.text !== "string") return false
    if (meta.taskID !== undefined && meta.taskID !== taskID) return false
    if (meta.taskIDs !== undefined) {
      if (!Array.isArray(meta.taskIDs) || !meta.taskIDs.includes(taskID)) return false
    } else if (meta.taskID !== taskID) return false
    return item.text.replace(/\r\n/g, "\n").split("\n\n").some((block) => block.startsWith(prefix))
  })
}
