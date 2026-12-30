import type { ActivityItem, PanelSnapshot } from "./model.ts"

function fields(item: ActivityItem): Record<string, unknown> {
  const data = item.raw.data
  return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : {}
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(text).filter(Boolean) : []
}

function short(value: string): string {
  const clean = value.replace(/\s+/g, " ").trim()
  return clean.length > 64 ? clean.slice(0, 63) + "…" : clean
}

// Old notices contain the first 120 characters of a host prompt. In particular, the
// legacy new-task prompt calls the first member the creator of every initial task.
function noticeExcerpt(line: string): string {
  if (!/^\[Harmes\s*·/i.test(line)) return line
  if (/· new task /i.test(line)) return "新增任务"
  if (/· task reopened/i.test(line)) return "任务重新开放"
  if (/· idle wake/i.test(line)) return "提醒查看待办事项"
  if (/· .*budget/i.test(line)) return "预算提醒"
  if (/· .*verif/i.test(line)) return "提醒核验已完成的任务"
  return ""
}

/** Group consecutive, equivalent records only. Retain source sequence numbers in
 * details; member and task filters operate on the whole group, never raw actors. */
export function groupActivities(items: ActivityItem[], snapshot: PanelSnapshot): ActivityItem[] {
  const names = new Map(snapshot.members.map(m => [m.id, m.name || m.id]))
  const titles = new Map(snapshot.tasks.map(t => [t.id, t.title]))
  const name = (id?: string) => id ? names.get(id) || id : "成员未记录"
  const title = (id: string) => titles.get(id) || `任务 ${id}（标题未留存）`
  const created = items.find(item => item.type === "team.created")
  const bootstrap = items.find(item => item.type === "team.bootstrapped")
  const initial = (item: ActivityItem) => {
    const data = fields(item)
    if (item.type !== "task.created") return false
    if (data.initial === true || data.actor === "initial") return true
    if (data.actor === "manager" || data.initial === false) return false
    // create() emits all initial tasks with the team creation timestamp; the
    // memberID is a bookkeeping default, not evidence of a member action.
    return !!created && item.seq > created.seq && item.at === created.at && (!bootstrap || item.seq < bootstrap.seq)
  }
  for (const item of items) {
    if (item.type === "task.created" && item.taskID && text(fields(item).title)) {
      titles.set(item.taskID, text(fields(item).title))
    }
  }

  const result: ActivityItem[] = []
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const data = fields(item)
    const actor = name(item.memberID)
    const group = [item]
    const collect = (same: (next: ActivityItem) => boolean) => {
      while (items[i + 1]?.type === item.type && same(items[i + 1])) group.push(items[++i])
    }
    const related = () => {
      const memberIDs = [...new Set(group.flatMap(row => row.memberID ? [row.memberID] : []))]
      const people = memberIDs.map(id => name(id)).join("、") || "成员未记录"
      const audit = group.map(row => `${name(row.memberID)}（#${row.seq}）`).join("、")
      return { memberIDs, people, audit }
    }
    if (initial(item)) {
      collect(initial)
      const taskIDs = group.flatMap(row => row.taskID ? [row.taskID] : [])
      const list = group.map(row => `#${row.seq} · ${row.taskID ? title(row.taskID) : text(fields(row).title) || "标题未留存"}`)
      const heading = `建队时发布 ${group.length} 项初始任务`
      result.push({ ...item, memberID: undefined, taskIDs, title: heading,
        plainText: `${heading}：${short(taskIDs.map(title).join("、") || list.join("、"))}`,
        detail: `来源：建队时的任务清单\n${list.join("\n")}` })
      continue
    }
    switch (item.type) {
      case "task.created": {
        const task = text(data.title) || (item.taskID ? title(item.taskID) : "标题未留存")
        const source = data.actor === "manager" ? "管理器新增任务" : item.memberID ? `${actor} 创建任务` : "新增任务"
        result.push({ ...item, title: source, plainText: `${source}「${short(task)}」`, detail: task })
        break
      }
      case "notice.coalesced": {
        const taskIDs = strings(data.taskIDs)
        const texts = strings(data.texts)
        const signature = (d: Record<string, unknown>) => JSON.stringify([d.count, strings(d.taskIDs), strings(d.texts)])
        const key = signature(data)
        // A shared count alone does not establish that recipients got the same content.
        if (texts.length || taskIDs.length) collect(next => signature(fields(next)) === key)
        const { memberIDs, people, audit } = related()
        const count = typeof data.count === "number" && data.count > 0 ? data.count : texts.length
        const excerpts = [...new Set(texts.map(noticeExcerpt).filter(Boolean))]
        const tasks = taskIDs.map(title)
        const content = tasks.join("、") || excerpts.join("；") || "内容未留存"
        const heading = memberIDs.length ? `系统通知已送达 ${people}` : "系统合并通知（接收人未记录）"
        const batch = count ? `每批 ${count} 条` : "条数未记录"
        const detail = [
          `投递记录：${audit} · ${batch}，无阅读回执`,
          tasks.length ? `关联任务：\n${tasks.map((task, index) => `${index + 1}. ${task}`).join("\n")}` : "",
          excerpts.length ? `通知摘要：${excerpts.join("；")}` : "未留存可展示的通知摘要",
        ].filter(Boolean).join("\n")
        result.push({ ...item, title: heading, detail, memberIDs, taskIDs,
          plainText: `${heading}（${batch}）：${short(content)}` })
        break
      }
      case "member.intent": {
        const intent = text(data.text)
        const task = item.taskID ? title(item.taskID) : ""
        const heading = `${actor} 更新了工作计划`
        result.push({ ...item, title: heading, plainText: `${heading}：${short(intent || task || "计划内容未留存")}`,
          detail: [`成员自述：${intent || "内容未留存"}`, task ? `关联任务：${task}` : ""].filter(Boolean).join("\n") })
        break
      }
      case "member.idle":
      case "member.busy": {
        collect(next => next.at - item.at < 60_000)
        const { memberIDs, people, audit } = related()
        const heading = `${people} 的会话${item.type === "member.busy" ? "开始运行" : "转为空闲"}`
        result.push({ ...item, memberIDs, title: heading, plainText: heading, important: false,
          detail: `来源：会话运行状态 · ${audit}` })
        break
      }
      case "team.bootstrapped": {
        const objective = created && text(fields(created).objective)
        const heading = "团队简报分发结束"
        result.push({ ...item, title: heading, plainText: `${heading}${objective ? `：${short(objective)}` : ""}`,
          detail: `${objective ? `建队目标：${objective}\n` : ""}此记录仅表示分发流程结束。逐人投递情况见成员收件记录。` })
        break
      }
      case "notice.rate_limited":
      case "notice.deduplicated": {
        collect(next => fields(next).reason === data.reason)
        const { memberIDs, people, audit } = related()
        const action = item.type === "notice.rate_limited" ? "因发送频率受限而延后" :
          data.reason === "replaced_pending" ? "已更新待发内容" : "已去重"
        const heading = `发给 ${people} 的通知${action}`
        result.push({ ...item, memberIDs, title: heading, plainText: heading, important: false,
          detail: `系统通知队列：${audit}。此记录不确认送达。` })
        break
      }
      case "notice.delivery_failed": {
        const heading = `发给 ${actor} 的系统通知投递失败`
        const taskIDs = strings(data.taskIDs)
        const tasks = taskIDs.map(title).join("、")
        result.push({ ...item, title: heading, plainText: tasks ? `${heading}：${short(tasks)}` : heading, taskIDs,
          detail: `系统未能将通知送达成员会话。${tasks ? `\n关联任务：${tasks}` : ""}` })
        break
      }
      default:
        result.push(item)
    }
  }
  return result
}
