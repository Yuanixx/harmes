import assert from "node:assert/strict"
import test from "node:test"
import { groupActivities } from "../gui/activity-context.ts"
import { activityPlainText, activityTaskIDs, buildActivity, normalizeSnapshot, type ActivityItem, type PanelEvent } from "../gui/model.ts"

const ids = ["t1", "t2", "t3", "t4", "t5"]
const titles = ["确认共同目标", "梳理事件来源", "实现任务通知", "整理交付记录", "核对中文摘要"]
const snapshot = normalizeSnapshot({
  teamID: "team_37", createdAt: 100,
  members: ["A", "B", "C", "D", "E"].map(id => ({ id, name: `Agent ${id}` })),
  tasks: ids.map((id, index) => ({ id, title: titles[index], createdBy: "A" })),
})
function row(seq: number, type: string, fields: Partial<PanelEvent> = {}): ActivityItem {
  const raw = { teamID: snapshot.teamID, at: 100, seq, type, ...fields }
  return { ...raw, key: `team_37:${seq}`, kind: "system", title: type, detail: "", tone: "neutral", important: true, raw }
}

test("legacy initial tasks have no inferred author; batched deliveries keep all recipients, titles and audit numbers", () => {
  const events = [
    row(1, "team.created", { data: { objective: "整理工作面板" } }),
    ...ids.map((taskID, i) => row(i + 2, "task.created", { memberID: "A", taskID, data: { title: titles[i] } })),
    ...["B", "C", "D", "E"].map((memberID, i) => row(i + 7, "notice.coalesced", {
      memberID, data: { count: 5, taskIDs: ids, texts: ids.map(id => `[Harmes · team team_37 · new task ${id}]\nAgent A (A) created task ${id}: ...`) },
    })),
    row(11, "team.bootstrapped", { data: { members: 5 } }),
    row(12, "task.created", { memberID: "A", taskID: "t6", data: { title: "补充演示" } }),
  ]
  const copy = structuredClone(events)
  const result = groupActivities(events, snapshot)
  assert.deepEqual(events, copy)
  assert.equal(result.length, 5)
  const [, initial, notice, brief, later] = result
  assert.equal(initial.memberID, undefined)
  assert.match(initial.plainText!, /5 项初始任务/)
  assert.deepEqual(initial.taskIDs, ids)
  assert.deepEqual(notice.taskIDs, ids)
  assert.deepEqual(notice.memberIDs, ["B", "C", "D", "E"])
  assert.match(notice.plainText!, /已送达.*Agent D.*5 条.*确认共同目标/)
  assert.match(notice.detail, /Agent D（#9）/)
  for (const title of titles) assert.ok(notice.detail.includes(title))
  assert.doesNotMatch(`${notice.detail} ${notice.plainText} ${initial.plainText}`, /Agent A|已读|认领|notice\.coalesced|Harmes/)
  assert.match(brief.detail, /整理工作面板/)
  assert.doesNotMatch(brief.detail, /5 名成员收到/)
  assert.match(later.plainText!, /Agent A 创建任务.*补充演示/)
  const filtered = buildActivity(snapshot, events.map(item => item.raw).reverse(), { memberID: "D", taskID: "t5" })
  assert.equal(filtered.items.length, 1)
  assert.deepEqual(activityTaskIDs(filtered.items[0], snapshot), ids)
  assert.match(activityPlainText(filtered.items[0], snapshot), /已送达.*Agent D/)
  assert.equal(buildActivity(snapshot, events.map(item => item.raw), { memberID: "A", taskID: "t1" }).items.length, 0)
})

test("manager initial vs added tasks, plan text and session activity stay distinct", () => {
  const [initial, added, run, plan, idle] = groupActivities([
    row(1, "task.created", { taskID: "t1", data: { actor: "manager", initial: true } }),
    row(2, "task.created", { taskID: "t2", data: { actor: "manager" } }),
    row(3, "member.busy", { memberID: "C" }), row(4, "member.busy", { memberID: "D" }),
    row(5, "member.intent", { memberID: "D", taskID: "t3", data: { text: "核对分发清单" } }),
    row(6, "member.idle", { memberID: "D", data: { reason: "execution_finished" } }),
  ], snapshot)
  assert.match(initial.plainText!, /初始任务/)
  assert.match(added.plainText!, /管理器新增任务.*梳理事件来源/)
  assert.deepEqual(run.memberIDs, ["C", "D"])
  assert.equal(run.important, false)
  assert.match(plan.plainText!, /Agent D.*核对分发清单/)
  assert.match(plan.detail, /成员自述.*核对分发清单\n关联任务：实现任务通知/)
  assert.doesNotMatch(`${run.detail} ${plan.plainText} ${idle.detail}`, /认领|member\.|execution_finished/)
})

test("different excerpts remain separate; missing, delayed and failed deliveries do not invent content or readers", () => {
  const rows = groupActivities([
    row(1, "notice.coalesced", { memberID: "D", data: { count: 2, texts: ["先核对旧清单", "再核对新增项"] } }),
    row(2, "notice.coalesced", { memberID: "B", data: { count: 2, texts: ["请复核结果"] } }),
    row(3, "notice.coalesced", { memberID: "E", data: { count: 2 } }),
    row(4, "notice.rate_limited", { memberID: "A", data: { reason: "min_interval" } }),
    row(5, "notice.deduplicated", { memberID: "A" }),
    row(6, "notice.delivery_failed", { memberID: "A", data: { error: "legacy host detail" } }),
    row(7, "brief.delivery_failed", { memberID: "B" }),
  ], snapshot)
  assert.equal(rows.length, 7)
  assert.match(rows[0].detail, /通知摘要：先核对旧清单；再核对新增项/)
  assert.match(rows[1].detail, /请复核结果/)
  assert.match(rows[2].plainText!, /内容未留存/)
  assert.match(rows[3].plainText!, /延后/)
  assert.match(rows[4].plainText!, /去重/)
  assert.match(rows[5].plainText!, /通知投递失败/)
  assert.match(activityPlainText(rows[6], snapshot), /向 Agent B 发送团队简报失败/)
  for (const item of rows.slice(3)) assert.doesNotMatch(`${item.plainText} ${item.detail}`, /已送达|已读|host detail|min_interval/)
})

test("count alone cannot identify matching batches; failed notices preserve their task links", () => {
  const rows = groupActivities([
    row(1, "notice.coalesced", { memberID: "D", data: { count: 2 } }),
    row(2, "notice.coalesced", { data: { count: 2 } }),
    row(3, "notice.delivery_failed", { memberID: "B", data: { taskIDs: ["t3"] } }),
  ], snapshot)
  assert.equal(rows.length, 3)
  assert.doesNotMatch(rows[1].plainText!, /已送达/)
  assert.deepEqual(rows[2].taskIDs, ["t3"])
  assert.match(rows[2].detail, /实现任务通知/)
})
