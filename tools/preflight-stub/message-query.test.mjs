import test from "node:test"
import assert from "node:assert/strict"
import { messageQueryParams, taskCreationNotice } from "./message-query.mjs"

const created = (id) => `[Harmes · team demo · new task ${id}]\nAda (A) created task ${id}: closure ${id}.`
const idle = "[Harmes · team demo · idle wake]\nOpen tasks: t1, t2"
const notice = (text, fields) => ({ text, metadata: { harmes: { kind: "notice", teamID: "demo", ...fields } } })
const find = (items, id) => taskCreationNotice(items, "demo", id, "Ada (A)")

test("task creation: single t1 and a batch with idle t1 and new t2", () => {
  const first = notice(created("t1"), { taskID: "t1" })
  const batch = notice(`${idle}\n\n${created("t2")}`, { count: 2, taskIDs: ["t1", "t2"] })
  assert.equal(find([first, batch], "t1"), first)
  assert.equal(find([first, batch], "t2"), batch)
  assert.equal(find([batch], "t1"), undefined)
  const both = notice(`${created("t1")}\n\n${created("t2")}`, { count: 2, taskIDs: ["t1", "t2"] })
  for (const id of ["t1", "t2"]) assert.equal(find([both], id), both)
})

test("task creation: reject idle wakes, mismatched text, metadata, team and author", () => {
  const text = created("t2")
  const single = { taskID: "t2" }
  for (const item of [
    notice(idle, single), notice(idle, { taskIDs: ["t1", "t2"] }), notice(created("t20"), single),
    notice(text.replace("Ada (A)", "Bo (B)"), single), notice(text.replace("demo", "other"), single),
    notice(text, { ...single, teamID: "other" }), notice(text, { ...single, kind: "message" }),
    notice(text, {}), notice(text, { taskIDs: ["t1"] }), notice(text, { taskID: "t1", taskIDs: ["t2"] }),
  ]) assert.equal(find([item], "t2"), undefined)
})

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
