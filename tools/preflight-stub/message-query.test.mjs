import test from "node:test"
import assert from "node:assert/strict"
import { messageQueryParams } from "./message-query.mjs"

test("message query: first page carries type, limit and order without cursor", () => {
  const params = messageQueryParams({ type: "synthetic", limit: 100 })
  assert.equal(params.get("type"), "synthetic")
  assert.equal(params.get("limit"), "100")
  assert.equal(params.get("order"), "asc")
  assert.equal(params.has("cursor"), false)
})

test("message query: cursor page never combines cursor with order (OpenCode 2.7 rejects it)", () => {
  const params = messageQueryParams({ type: "synthetic", limit: 1, cursor: "cursor-2" })
  assert.equal(params.get("type"), "synthetic")
  assert.equal(params.get("limit"), "1")
  assert.equal(params.get("cursor"), "cursor-2")
  assert.equal(params.has("order"), false)
  assert.equal(params.toString(), "type=synthetic&limit=1&cursor=cursor-2")
})

test("message query: empty cursor behaves as first page and keeps order", () => {
  const params = messageQueryParams({ limit: 50, cursor: "" })
  assert.equal(params.get("limit"), "50")
  assert.equal(params.get("order"), "asc")
  assert.equal(params.has("cursor"), false)
})
