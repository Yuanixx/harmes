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
