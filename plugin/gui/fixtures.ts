/**
 * Sanitised demo fixtures for the Harmes panel (nine required scenarios + extras).
 *
 * All session ids, team ids and paths here are synthetic ("ses_demo_*", "team_demo_*").
 * Numbers in the free-tier scenario mirror the real DeepSeek run's shape (200,308 / 200,000
 * tokens, 80% cache reads, 5 tasks, 1 broadcast, 0 read receipts) without carrying any real
 * identifiers, message contents or credentials. Fixture data is always flagged `demo: true`.
 */

import type {
  PanelAcceptanceRecord,
  PanelEvent,
  PanelFileLock,
  PanelFixture,
  PanelGoal,
  PanelMember,
  PanelMessage,
  PanelSnapshot,
  PanelTask,
  TaskOverlap,
  TokenBreakdown,
} from "./model.ts"

export const T0 = 1_798_559_470_000
const MANAGER = "ses_demo_manager"

function bd(input: number, output: number, reasoning: number, cacheRead: number, cacheWrite = 0): TokenBreakdown {
  return { input, output, reasoning, cacheRead, cacheWrite }
}

function sum(b: TokenBreakdown): number {
  return b.input + b.output + b.reasoning + b.cacheRead + b.cacheWrite
}

function mkEvent(
  teamID: string,
  seq: number,
  at: number,
  type: string,
  extra: Partial<PanelEvent> = {},
): PanelEvent {
  return { teamID, seq, at, type, ...extra }
}

function finish(
  teamID: string,
  events: PanelEvent[],
  base: Omit<PanelSnapshot, "teamID" | "eventSeq" | "updatedAt"> & { eventSeq?: number; updatedAt?: number },
): PanelSnapshot {
  const last = events.length > 0 ? events[events.length - 1] : undefined
  return {
    ...base,
    teamID,
    eventSeq: last ? Math.max(last.seq, base.eventSeq ?? 0) : base.eventSeq ?? 0,
    updatedAt: last ? last.at : base.updatedAt ?? base.createdAt,
  }
}

function goal(objective: string, acceptance: string[], constraints: string[] = []): PanelGoal {
  return { objective, acceptance, constraints, version: 1 }
}

function member(
  id: string,
  name: string,
  status: string,
  options: Partial<PanelMember> & { breakdown?: TokenBreakdown } = {},
): PanelMember {
  const { breakdown, ...rest } = options
  const tokensObserved = rest.usage?.tokensObserved ?? 0
  return {
    id,
    name,
    role: rest.role ?? "teammate",
    status,
    unread: rest.unread ?? 0,
    ...rest,
    ...(rest.usage
      ? {
          usage: {
            ...rest.usage,
            ...(breakdown ? { breakdown } : {}),
          },
        }
      : {}),
  }
}

function msg(
  id: string,
  seq: number,
  at: number,
  from: string,
  to: string[],
  performative: string,
  text: string,
  options: { refs?: string[]; evidence?: string; readBy?: string[]; deliveries?: PanelMessage["deliveries"] } = {},
): PanelMessage {
  return {
    id,
    seq,
    at,
    from,
    to,
    performative,
    text,
    refs: options.refs ?? [],
    ...(options.evidence ? { evidence: options.evidence } : {}),
    readBy: options.readBy ?? [],
    ...(options.deliveries ? { deliveries: options.deliveries } : {}),
  }
}

// ------------------------------------------------------------------ 1. first run / empty

const emptyFixture: PanelFixture = {
  id: "empty",
  name: "首次进入 · 空列表",
  description: "当前会话尚未创建或参与任何团队：显示空状态，不显示其他会话的团队。",
  demo: true,
  viewerSessionID: MANAGER,
  otherSessionTeams: [{ teamID: "team_demo_foreign", objective: "其他会话的私有团队（不应出现在此会话）", managerSession: "ses_demo_other_manager" }],
}

// ------------------------------------------------------------------ 2. normal running

function buildNormal(): PanelFixture {
  const teamID = "team_demo_normal"
  const A = "ses_demo_normal_a"
  const B = "ses_demo_normal_b"
  const C = "ses_demo_normal_c"
  const base = T0 + 60_000
  const splitA = bd(8000, 900, 400, 20_000, 200)
  const splitB = bd(7000, 800, 300, 18_000, 100)
  const splitC = bd(3500, 300, 200, 9_000, 0)
  const totalSplit = bd(18500, 2000, 900, 47000, 300)
  const events: PanelEvent[] = [
    mkEvent(teamID, 1, base, "team.created", { data: { objective: "构建可复用的 Markdown 解析库", members: ["A", "B", "C"] } }),
    mkEvent(teamID, 2, base + 10, "team.bootstrapped", { data: { members: 3 } }),
    mkEvent(teamID, 3, base + 500, "task.created", { memberID: "A", taskID: "t0", data: { title: "确定输入格式与边界", deps: [] } }),
    mkEvent(teamID, 4, base + 520, "task.created", { memberID: "A", taskID: "t1", data: { title: "实现解析器 src/parser.py", deps: ["t0"] } }),
    mkEvent(teamID, 5, base + 540, "task.created", { memberID: "B", taskID: "t2", data: { title: "编写解析器测试 tests/test_parser.py", deps: ["t0"] } }),
    mkEvent(teamID, 6, base + 560, "task.created", { memberID: "C", taskID: "t3", data: { title: "独立验收：CLI 往返与错误输入", deps: ["t1", "t2"] } }),
    mkEvent(teamID, 7, base + 580, "task.created", { memberID: "B", taskID: "t4", data: { title: "补充 README 使用说明", deps: ["t1"] } }),
    mkEvent(teamID, 8, base + 900, "member.busy", { memberID: "A", data: { reason: "execution_started" } }),
    mkEvent(teamID, 9, base + 950, "member.busy", { memberID: "B", data: { reason: "execution_started" } }),
    mkEvent(teamID, 10, base + 1200, "task.claimed", { memberID: "A", taskID: "t1" }),
    mkEvent(teamID, 11, base + 1250, "task.claimed", { memberID: "B", taskID: "t2" }),
    mkEvent(teamID, 12, base + 1300, "task.completed", { memberID: "C", taskID: "t0", data: { summary: "确定行内语法与转义规则", evidence: "docs/format.md 第 1-3 节" } }),
    mkEvent(teamID, 13, base + 1400, "task.verified", { memberID: "A", taskID: "t0", data: { evidence: "复核格式说明：边界用例齐全" } }),
    mkEvent(teamID, 14, base + 1500, "file.locked", { memberID: "A", taskID: "t1", data: { path: "src/parser.py", note: "核心解析器" } }),
    mkEvent(teamID, 15, base + 1550, "file.locked", { memberID: "B", taskID: "t2", data: { path: "tests/test_parser.py", note: "测试文件" } }),
    mkEvent(teamID, 16, base + 1600, "task.completed", { memberID: "B", taskID: "t4", data: { summary: "补充安装与用法示例", evidence: "README.md 使用说明章节" } }),
    mkEvent(teamID, 17, base + 1700, "message", { memberID: "A", messageID: "m1", data: { from: "A", to: ["B", "C"], performative: "broadcast", refs: [] } }),
    mkEvent(teamID, 18, base + 1750, "message.read", { memberID: "B", messageID: "m1", data: { via: "observe" } }),
    mkEvent(teamID, 19, base + 1800, "message", { memberID: "B", messageID: "m2", data: { from: "B", to: ["C"], performative: "handoff", refs: ["t4"] } }),
    mkEvent(teamID, 20, base + 2400, "usage.sampled", { data: { source: "observe", totalDelta: 47_000, teamTokensObserved: 47_000, tokenBudget: 200_000, members: [] } }),
    mkEvent(teamID, 21, base + 3000, "usage.sampled", { data: { source: "mutation", totalDelta: 37_000, teamTokensObserved: 84_000, tokenBudget: 200_000, members: [] } }),
  ]
  const tasks: PanelTask[] = [
    { id: "t0", title: "确定输入格式与边界", status: "verified", owner: "C", createdBy: "A", deps: [], summary: "确定行内语法与转义规则", evidence: "docs/format.md 第 1-3 节", verifiedBy: "A", verifyEvidence: "复核格式说明：边界用例齐全" },
    { id: "t1", title: "实现解析器 src/parser.py", status: "claimed", owner: "A", createdBy: "A", deps: ["t0"] },
    { id: "t2", title: "编写解析器测试 tests/test_parser.py", status: "claimed", owner: "B", createdBy: "B", deps: ["t0"] },
    { id: "t3", title: "独立验收：CLI 往返与错误输入", status: "open", createdBy: "C", deps: ["t1", "t2"] },
    { id: "t4", title: "补充 README 使用说明", status: "done", owner: "B", createdBy: "B", deps: ["t1"], summary: "补充安装与用法示例", evidence: "README.md 使用说明章节" },
  ]
  const members: PanelMember[] = [
    member("A", "Agent A", "working", { currentTask: "t1", currentTaskTitle: "实现解析器 src/parser.py", locks: ["src/parser.py"], unread: 0, usage: { baseline: 0, lastObserved: sum(splitA), tokensObserved: sum(splitA) }, breakdown: splitA }),
    member("B", "Agent B", "working", { currentTask: "t2", currentTaskTitle: "编写解析器测试 tests/test_parser.py", locks: ["tests/test_parser.py"], unread: 1, usage: { baseline: 0, lastObserved: sum(splitB), tokensObserved: sum(splitB) }, breakdown: splitB }),
    member("C", "Agent C", "available", { unread: 2, usage: { baseline: 0, lastObserved: sum(splitC), tokensObserved: sum(splitC) }, breakdown: splitC }),
  ]
  const messages: PanelMessage[] = [
    msg("m1", 1, base + 1700, "A", ["B", "C"], "broadcast", "分工：A 做解析器，B 写测试并补 README，C 负责独立验收。", {
      deliveries: [{ memberID: "B", ok: true }, { memberID: "C", ok: true }],
      readBy: ["B"],
    }),
    msg("m2", 2, base + 1800, "B", ["C"], "handoff", "README 已补完，测试写好后请 C 一起复核 t3。", {
      refs: ["t4"],
      deliveries: [{ memberID: "C", ok: true }],
      readBy: [],
    }),
  ]
  const locks: PanelFileLock[] = [
    { path: "src/parser.py", owner: "A", taskID: "t1", note: "核心解析器", acquiredAt: base + 1500 },
    { path: "tests/test_parser.py", owner: "B", taskID: "t2", note: "测试文件", acquiredAt: base + 1550 },
  ]
  const snapshot = finish(teamID, events, {
    status: "running",
    goal: goal("构建可复用的 Markdown 解析库", ["解析常见行内语法", "CLI 往返一致", "错误输入有清晰提示"], ["零第三方依赖"]),
    manager: { sessionID: MANAGER, agent: "build", model: { providerID: "demo", id: "demo-model" }, createdAt: base },
    members,
    tasks,
    budget: { tokenBudget: 200_000, tokensObserved: 84_000, messagesSpent: 2, maxMessages: 200, messageUnits: 180, usage: { breakdown: totalSplit } },
    fileLocks: locks,
    overlaps: [],
    world: {
      intents: members.map((m) => ({
        memberID: m.id,
        name: m.name,
        status: m.status,
        ...(m.currentTask ? { taskID: m.currentTask } : {}),
        ...(m.currentTaskTitle ? { taskTitle: m.currentTaskTitle } : {}),
        locks: m.locks ?? [],
        unread: m.unread,
      })),
      overlaps: [],
    },
    recentMessages: messages,
    independentAcceptance: [],
    resultDelivery: { idempotencyKey: `harmes-result-${teamID}` },
    eventSeq: 0,
    createdAt: base,
  })
  return {
    id: "normal",
    name: "正常运行",
    description: "3 名成员自主认领任务、协作锁、消息送达与已读回执、非作者验证；预算 42%。",
    demo: true,
    viewerSessionID: MANAGER,
    teamID,
    snapshot,
    events,
  }
}

// ------------------------------------------------------------------ 3. all members auth failure

function buildAuthFailure(): PanelFixture {
  const teamID = "team_demo_auth"
  const base = T0 + 120_000
  const events: PanelEvent[] = [
    mkEvent(teamID, 1, base, "team.created", { data: { objective: "验证鉴权失败时的可观察状态", members: ["A", "B", "C"] } }),
    mkEvent(teamID, 2, base + 10, "team.bootstrapped", { data: { members: 3 } }),
    mkEvent(teamID, 3, base + 300, "usage.sample_failed", { memberID: "A", data: { sessionID: "ses_demo_auth_a", error: "401 Unauthorized: invalid api key", note: "ledger unchanged" } }),
    mkEvent(teamID, 4, base + 340, "usage.sample_failed", { memberID: "B", data: { sessionID: "ses_demo_auth_b", error: "HTTP 401 authentication failed", note: "ledger unchanged" } }),
    mkEvent(teamID, 5, base + 380, "usage.sample_failed", { memberID: "C", data: { sessionID: "ses_demo_auth_c", error: "401 invalid_api_key", note: "ledger unchanged" } }),
  ]
  const members: PanelMember[] = ["A", "B", "C"].map((id) =>
    member(id, `Agent ${id}`, "available", { usage: { baseline: 0, lastObserved: 0, tokensObserved: 0 } }),
  )
  const snapshot = finish(teamID, events, {
    status: "running",
    goal: goal("验证鉴权失败时的可观察状态", ["任务数为 0 时如实显示", "保留服务端原状态 running"]),
    manager: { sessionID: MANAGER, agent: "build", model: { providerID: "demo", id: "demo-model" }, createdAt: base },
    members,
    tasks: [],
    budget: { tokenBudget: 200_000, tokensObserved: 0, messagesSpent: 0, maxMessages: 200, messageUnits: 0 },
    fileLocks: [],
    overlaps: [],
    world: { intents: members.map((m) => ({ memberID: m.id, name: m.name, status: m.status, locks: [], unread: 0 })), overlaps: [] },
    recentMessages: [],
    independentAcceptance: [],
    resultDelivery: { idempotencyKey: `harmes-result-${teamID}` },
    eventSeq: 0,
    createdAt: base,
  })
  return {
    id: "auth-failure",
    name: "全员鉴权失败",
    description: "服务端状态仍为 running，0 任务、0 用量；有 3 条结构化 401 证据时另列诊断（不篡改真实状态）。",
    demo: true,
    viewerSessionID: MANAGER,
    teamID,
    snapshot,
    events,
  }
}

// ------------------------------------------------------------------ 4. free-tier DeepSeek run (budget exhausted)

function buildFreeTier(): PanelFixture {
  const teamID = "team_demo_freetier"
  const A = "ses_demo_free_a"
  const B = "ses_demo_free_b"
  const C = "ses_demo_free_c"
  const base = T0
  const splitA = bd(11993, 600, 0, 50_000, 0)
  const splitB = bd(12000, 700, 300, 57_754, 0)
  const splitC = bd(12238, 1012, 1209, 52_502, 0)
  const totalSplit = bd(36_231, 2_312, 1_509, 160_256, 0)
  const titles = {
    t1: "实现 harmes-todo CLI（todo.py、隔离测试、README）",
    t2: "实现 harmes-todo/todo.py 与 README.md",
    t3: "编写 harmes-todo/test_todo.py 隔离测试",
    t4: "独立验收 todo CLI 并补边界测试",
    t5: "实现 harmes-todo CLI（todo.py、测试、README）",
  }
  const overlap: TaskOverlap = {
    a: "t1",
    b: "t5",
    score: 0.86,
    reasons: ["shared files: todo.py, readme.md", "shared keywords: cli, harmes, todo", "title similarity 82%"],
    titles: { a: titles.t1, b: titles.t5 },
    owners: { a: "A", b: "B" },
    statuses: { a: "claimed", b: "claimed" },
  }
  const tasks: PanelTask[] = [
    { id: "t1", title: titles.t1, status: "claimed", owner: "A", createdBy: "A", deps: [] },
    { id: "t2", title: titles.t2, status: "open", createdBy: "C", deps: [] },
    { id: "t3", title: titles.t3, status: "claimed", owner: "C", createdBy: "C", deps: [] },
    { id: "t4", title: titles.t4, status: "open", createdBy: "A", deps: [] },
    { id: "t5", title: titles.t5, status: "claimed", owner: "B", createdBy: "B", deps: [] },
  ]
  const members: PanelMember[] = [
    member("A", "Agent A", "offline", { currentTask: "t1", currentTaskTitle: titles.t1, locks: ["harmes-todo"], unread: 0, usage: { baseline: 0, lastObserved: 62_593, tokensObserved: 62_593 }, breakdown: splitA }),
    member("B", "Agent B", "offline", { currentTask: "t5", currentTaskTitle: titles.t5, locks: [], unread: 1, usage: { baseline: 0, lastObserved: 70_754, tokensObserved: 70_754 }, breakdown: splitB }),
    member("C", "Agent C", "offline", { currentTask: "t3", currentTaskTitle: titles.t3, locks: ["harmes-todo/test_todo.py"], unread: 1, usage: { baseline: 0, lastObserved: 66_961, tokensObserved: 66_961 }, breakdown: splitC }),
  ]
  const locks: PanelFileLock[] = [
    { path: "harmes-todo/test_todo.py", owner: "C", taskID: "t3", note: "隔离测试", acquiredAt: base + 12_300 },
    { path: "harmes-todo", owner: "A", taskID: "t1", note: "首版实现", acquiredAt: base + 9_800 },
  ]
  const messages: PanelMessage[] = [
    msg("m1", 1, base + 11_200, "A", ["B", "C"], "broadcast", "分工提议：我负责 todo.py 主实现，B 负责 CLI 测试，C 负责隔离测试与验收。", {
      deliveries: [{ memberID: "B", ok: true }, { memberID: "C", ok: true }],
      readBy: [],
    }),
  ]
  const events: PanelEvent[] = [
    mkEvent(teamID, 1, base + 520, "team.created", { data: { objective: "开发 Python 待办事项管理工具", members: ["A", "B", "C"] } }),
    mkEvent(teamID, 2, base + 540, "team.bootstrapped", { data: { members: 3 } }),
    mkEvent(teamID, 3, base + 2_100, "task.created", { memberID: "A", taskID: "t1", data: { title: titles.t1, deps: [] } }),
    mkEvent(teamID, 4, base + 2_400, "task.created", { memberID: "C", taskID: "t2", data: { title: titles.t2, deps: [] } }),
    mkEvent(teamID, 5, base + 2_700, "task.created", { memberID: "C", taskID: "t3", data: { title: titles.t3, deps: [] } }),
    mkEvent(teamID, 6, base + 3_000, "task.created", { memberID: "A", taskID: "t4", data: { title: titles.t4, deps: [] } }),
    mkEvent(teamID, 7, base + 3_300, "task.created", { memberID: "B", taskID: "t5", data: { title: titles.t5, deps: [] } }),
    mkEvent(teamID, 8, base + 4_200, "task.claimed", { memberID: "A", taskID: "t1" }),
    mkEvent(teamID, 9, base + 4_600, "task.claimed", { memberID: "C", taskID: "t3" }),
    mkEvent(teamID, 10, base + 5_100, "task.claimed", { memberID: "B", taskID: "t5" }),
    mkEvent(teamID, 11, base + 9_800, "file.locked", { memberID: "A", taskID: "t1", data: { path: "harmes-todo", note: "首版实现" } }),
    mkEvent(teamID, 12, base + 12_300, "file.locked", { memberID: "C", taskID: "t3", data: { path: "harmes-todo/test_todo.py", note: "隔离测试" } }),
    mkEvent(teamID, 13, base + 11_200, "message", { memberID: "A", messageID: "m1", data: { from: "A", to: ["B", "C"], performative: "broadcast", refs: [] } }),
    mkEvent(teamID, 14, base + 11_900, "task.overlap_suspected", { memberID: "B", taskID: "t5", data: { advisory: true, overlaps: [overlap], note: "heuristic title/path similarity; nothing was merged, cancelled or reassigned" } }),
    mkEvent(teamID, 15, base + 12_800, "notice.rate_limited", { memberID: "B", data: { reason: "min_interval", pending: 1 } }),
    mkEvent(teamID, 16, base + 12_900, "notice.coalesced", { memberID: "A", data: { count: 2, taskIDs: ["t2", "t3"], reason: "flush" } }),
    mkEvent(teamID, 17, base + 14_000, "usage.sampled", { data: { source: "mutation", totalDelta: 63_100, teamTokensObserved: 63_100, tokenBudget: 200_000, members: [] } }),
    mkEvent(teamID, 18, base + 16_500, "usage.sampled", { data: { source: "mutation", totalDelta: 68_200, teamTokensObserved: 131_300, tokenBudget: 200_000, members: [] } }),
    mkEvent(teamID, 19, base + 18_900, "usage.sampled", { data: { source: "mutation", totalDelta: 66_300, teamTokensObserved: 197_600, tokenBudget: 200_000, members: [] } }),
    mkEvent(teamID, 20, base + 20_378, "budget.exhausted", {
      data: {
        reason: "observed token usage reached the team budget",
        trigger: "observed_tokens",
        tokensObserved: 200_308,
        tokenBudget: 200_000,
        messagesSpent: 1,
        maxMessages: 200,
        members: members.map((m) => ({ id: m.id, tokensObserved: m.usage?.tokensObserved ?? 0 })),
      },
    }),
    mkEvent(teamID, 21, base + 20_380, "member.offline", { memberID: "A", data: { reason: "budget_exhausted" } }),
    mkEvent(teamID, 22, base + 20_385, "member.offline", { memberID: "B", data: { reason: "budget_exhausted" } }),
    mkEvent(teamID, 23, base + 20_390, "file.unlocked", { memberID: "C", taskID: "t3", data: { path: "harmes-todo/test_todo.py", reason: "member_offline" } }),
    mkEvent(teamID, 24, base + 20_395, "member.offline", { memberID: "C", data: { reason: "budget_exhausted" } }),
    mkEvent(teamID, 25, base + 20_400, "file.unlocked", { memberID: "A", taskID: "t1", data: { path: "harmes-todo", reason: "member_offline" } }),
    mkEvent(teamID, 26, base + 20_415, "team.result_delivered", { data: { sessionID: MANAGER, status: "budget_exhausted", reward: 0, deliveryKey: `${teamID}:result:budget_exhausted`, idempotencyKey: `harmes-result-${teamID}` } }),
  ]
  const snapshot = finish(teamID, events, {
    status: "budget_exhausted",
    reason: "observed token usage reached the team budget",
    reward: 0,
    goal: goal(
      "开发 Python 待办事项管理工具",
      ["todo.py 提供 add/list/done/delete 命令", "test_todo.py 隔离测试全部通过", "README 说明用法"],
      ["仅用 Python 标准库"],
    ),
    manager: {
      sessionID: MANAGER,
      agent: "build",
      model: { providerID: "opencode", id: "deepseek-v4.1-flash-free", variant: "low" },
      createdAt: base + 520,
      resultDeliveredAt: base + 20_415,
    },
    members,
    tasks,
    budget: {
      tokenBudget: 200_000,
      tokensObserved: 200_308,
      messagesSpent: 1,
      maxMessages: 200,
      messageUnits: 90,
      usage: { breakdown: totalSplit },
    },
    fileLocks: locks,
    overlaps: [overlap],
    world: {
      intents: members.map((m) => ({
        memberID: m.id,
        name: m.name,
        status: m.status,
        ...(m.currentTask ? { taskID: m.currentTask } : {}),
        ...(m.currentTaskTitle ? { taskTitle: m.currentTaskTitle } : {}),
        locks: m.locks ?? [],
        unread: m.unread,
      })),
      overlaps: [overlap],
    },
    recentMessages: messages,
    independentAcceptance: [],
    resultDelivery: { deliveredAt: base + 20_415, idempotencyKey: `harmes-result-${teamID}` },
    eventSeq: 0,
    createdAt: base + 520,
  })
  return {
    id: "freetier",
    name: "免费 DeepSeek 试跑 · 预算耗尽",
    description: "3 人 5 任务（3 claimed / 2 open / 0 verified），t1↔t5 重叠，200,308 / 200,000，1 条广播 0 已读回执，budget_exhausted reward 0；明细显示缓存读取 160,256（80%）。",
    demo: true,
    viewerSessionID: MANAGER,
    teamID,
    snapshot,
    events,
  }
}

// ------------------------------------------------------------------ 5. accepted deliverable but team over budget

function buildAcceptedOverBudget(): PanelFixture {
  const teamID = "team_demo_accepted"
  const base = T0 + 300_000
  const split = bd(20_000, 1_800, 700, 158_000, 0)
  const acceptance: PanelAcceptanceRecord[] = [
    { id: "a1", at: base + 90_000, source: "external-verifier", status: "passed", summary: "用例 1：add/list 往返通过", evidence: "verifier.log#L1-L12" },
    { id: "a2", at: base + 90_010, source: "external-verifier", status: "passed", summary: "用例 2：done 标记与过滤通过", evidence: "verifier.log#L13-L24" },
    { id: "a3", at: base + 90_020, source: "external-verifier", status: "passed", summary: "用例 3：delete 移除条目通过", evidence: "verifier.log#L25-L36" },
    { id: "a4", at: base + 90_030, source: "external-verifier", status: "passed", summary: "用例 4：空列表提示通过", evidence: "verifier.log#L37-L48" },
    { id: "a5", at: base + 90_040, source: "external-verifier", status: "passed", summary: "用例 5：非法参数报错通过", evidence: "verifier.log#L49-L60" },
    { id: "a6", at: base + 90_050, source: "external-verifier", status: "passed", summary: "用例 6：持久化文件读写通过", evidence: "verifier.log#L61-L72" },
  ]
  const tasks: PanelTask[] = [
    { id: "t1", title: "实现 todo.py 核心命令", status: "verified", owner: "A", createdBy: "A", deps: [], summary: "add/list/done/delete 完成", evidence: "todo.py", verifiedBy: "B", verifyEvidence: "逐条命令手工复核" },
    { id: "t2", title: "编写隔离测试", status: "verified", owner: "B", createdBy: "B", deps: ["t1"], summary: "6 个隔离用例", evidence: "test_todo.py", verifiedBy: "C", verifyEvidence: "重跑 6 passed" },
    { id: "t3", title: "README 使用说明", status: "verified", owner: "C", createdBy: "C", deps: ["t1"], summary: "安装与示例", evidence: "README.md", verifiedBy: "A", verifyEvidence: "对照命令行复核" },
  ]
  const members: PanelMember[] = [
    member("A", "Agent A", "offline", { unread: 0, usage: { baseline: 0, lastObserved: 60_500, tokensObserved: 60_500 }, breakdown: bd(7000, 600, 200, 52_700, 0) }),
    member("B", "Agent B", "offline", { unread: 0, usage: { baseline: 0, lastObserved: 60_000, tokensObserved: 60_000 }, breakdown: bd(6500, 600, 250, 52_650, 0) }),
    member("C", "Agent C", "offline", { unread: 0, usage: { baseline: 0, lastObserved: 60_000, tokensObserved: 60_000 }, breakdown: bd(6500, 600, 250, 52_650, 0) }),
  ]
  const messages: PanelMessage[] = [
    msg("m1", 1, base + 30_000, "A", ["B", "C"], "broadcast", "核心命令已提交，请 B/C 分别验证并补测试。", { deliveries: [{ memberID: "B", ok: true }, { memberID: "C", ok: true }], readBy: ["B", "C"] }),
    msg("m2", 2, base + 60_000, "C", ["A", "B"], "finding", "独立验收 6/6 全部通过，证据已归档。", { evidence: "verifier.log", readBy: ["A"], deliveries: [{ memberID: "A", ok: true }, { memberID: "B", ok: true }] }),
    msg("m3", 3, base + 80_000, "B", ["A"], "message", "最后一条确认，准备收尾。", { deliveries: [{ memberID: "A", ok: true }], readBy: [] }),
  ]
  const events: PanelEvent[] = [
    mkEvent(teamID, 1, base, "team.created", { data: { objective: "交付待办 CLI 并通过外部验收", members: ["A", "B", "C"] } }),
    mkEvent(teamID, 2, base + 200, "task.created", { memberID: "A", taskID: "t1", data: { title: "实现 todo.py 核心命令", deps: [] } }),
    mkEvent(teamID, 3, base + 220, "task.created", { memberID: "B", taskID: "t2", data: { title: "编写隔离测试", deps: ["t1"] } }),
    mkEvent(teamID, 4, base + 240, "task.created", { memberID: "C", taskID: "t3", data: { title: "README 使用说明", deps: ["t1"] } }),
    mkEvent(teamID, 5, base + 30_000, "message", { memberID: "A", messageID: "m1", data: { from: "A", to: ["B", "C"], performative: "broadcast" } }),
    mkEvent(teamID, 6, base + 31_000, "message.read", { memberID: "B", messageID: "m1", data: { via: "observe" } }),
    mkEvent(teamID, 7, base + 31_100, "message.read", { memberID: "C", messageID: "m1", data: { via: "observe" } }),
    mkEvent(teamID, 8, base + 60_000, "message", { memberID: "C", messageID: "m2", data: { from: "C", to: ["A", "B"], performative: "finding" } }),
    mkEvent(teamID, 9, base + 61_000, "message.read", { memberID: "A", messageID: "m2", data: { via: "observe" } }),
    mkEvent(teamID, 10, base + 70_000, "task.completed", { memberID: "C", taskID: "t3", data: { summary: "安装与示例", evidence: "README.md" } }),
    mkEvent(teamID, 11, base + 70_100, "task.verified", { memberID: "A", taskID: "t3", data: { evidence: "对照命令行复核" } }),
    mkEvent(teamID, 12, base + 70_200, "task.completed", { memberID: "B", taskID: "t2", data: { summary: "6 个隔离用例", evidence: "test_todo.py" } }),
    mkEvent(teamID, 13, base + 70_300, "task.verified", { memberID: "C", taskID: "t2", data: { evidence: "重跑 6 passed" } }),
    mkEvent(teamID, 14, base + 70_400, "task.completed", { memberID: "A", taskID: "t1", data: { summary: "add/list/done/delete 完成", evidence: "todo.py" } }),
    mkEvent(teamID, 15, base + 70_500, "task.verified", { memberID: "B", taskID: "t1", data: { evidence: "逐条命令手工复核" } }),
    mkEvent(teamID, 16, base + 80_000, "message", { memberID: "B", messageID: "m3", data: { from: "B", to: ["A"], performative: "message" } }),
    mkEvent(teamID, 17, base + 95_000, "budget.exhausted", { data: { reason: "observed token usage reached the team budget", trigger: "observed_tokens", tokensObserved: 180_500, tokenBudget: 180_000 } }),
    mkEvent(teamID, 18, base + 95_050, "member.offline", { memberID: "A", data: { reason: "budget_exhausted" } }),
    mkEvent(teamID, 19, base + 95_060, "member.offline", { memberID: "B", data: { reason: "budget_exhausted" } }),
    mkEvent(teamID, 20, base + 95_070, "member.offline", { memberID: "C", data: { reason: "budget_exhausted" } }),
    mkEvent(teamID, 21, base + 95_090, "team.result_delivered", { data: { sessionID: MANAGER, status: "budget_exhausted", reward: 0, idempotencyKey: `harmes-result-${teamID}` } }),
  ]
  const snapshot = finish(teamID, events, {
    status: "budget_exhausted",
    reason: "observed token usage reached the team budget",
    reward: 0,
    goal: goal("交付待办 CLI 并通过外部验收", ["6 个外部验收用例全部通过", "README 说明用法"]),
    manager: { sessionID: MANAGER, agent: "build", model: { providerID: "demo", id: "demo-model" }, createdAt: base, resultDeliveredAt: base + 95_090 },
    members,
    tasks,
    budget: { tokenBudget: 180_000, tokensObserved: 180_500, messagesSpent: 3, maxMessages: 200, messageUnits: 240, usage: { breakdown: split } },
    fileLocks: [],
    overlaps: [],
    world: { intents: members.map((m) => ({ memberID: m.id, name: m.name, status: m.status, locks: [], unread: 0 })), overlaps: [] },
    recentMessages: messages,
    independentAcceptance: acceptance,
    resultDelivery: { deliveredAt: base + 95_090, idempotencyKey: `harmes-result-${teamID}` },
    eventSeq: 0,
    createdAt: base,
  })
  return {
    id: "accepted-over-budget",
    name: "交付通过但团队超预算",
    description: "外部独立验收 6/6 通过，同时团队 budget_exhausted、reward 0：两行结论分开显示，互不替代。",
    demo: true,
    viewerSessionID: MANAGER,
    teamID,
    snapshot,
    events,
  }
}

// ------------------------------------------------------------------ 6. completed but not accepted

function buildCompletedUnaccepted(): PanelFixture {
  const teamID = "team_demo_completed"
  const base = T0 + 400_000
  const split = bd(30_000, 2_500, 1_200, 116_000, 300)
  const tasks: PanelTask[] = [
    { id: "t1", title: "实现核心逻辑", status: "verified", owner: "A", createdBy: "A", deps: [], summary: "核心逻辑完成", evidence: "src/core.py", verifiedBy: "B", verifyEvidence: "逐函数复核" },
    { id: "t2", title: "编写单元测试", status: "verified", owner: "B", createdBy: "B", deps: ["t1"], summary: "12 个单元测试", evidence: "tests/test_core.py", verifiedBy: "C", verifyEvidence: "重跑 12 passed" },
    { id: "t3", title: "补充使用文档", status: "verified", owner: "C", createdBy: "C", deps: ["t1"], summary: "文档完成", evidence: "README.md", verifiedBy: "A", verifyEvidence: "示例命令可运行" },
  ]
  const members: PanelMember[] = [
    member("A", "Agent A", "idle", { unread: 0, usage: { baseline: 0, lastObserved: 50_000, tokensObserved: 50_000 }, breakdown: bd(10_000, 850, 400, 38_750, 0) }),
    member("B", "Agent B", "idle", { unread: 0, usage: { baseline: 0, lastObserved: 50_000, tokensObserved: 50_000 }, breakdown: bd(10_000, 800, 400, 38_800, 0) }),
    member("C", "Agent C", "idle", { unread: 0, usage: { baseline: 0, lastObserved: 50_000, tokensObserved: 50_000 }, breakdown: bd(10_000, 850, 400, 38_450, 300) }),
  ]
  const messages: PanelMessage[] = [
    msg("m1", 1, base + 10_000, "A", ["B", "C"], "broadcast", "核心逻辑已完成，请 B 复核并补测试。", { deliveries: [{ memberID: "B", ok: true }, { memberID: "C", ok: true }], readBy: ["B", "C"] }),
  ]
  const events: PanelEvent[] = [
    mkEvent(teamID, 1, base, "team.created", { data: { objective: "交付一个可验证的工具库", members: ["A", "B", "C"] } }),
    mkEvent(teamID, 2, base + 100, "task.created", { memberID: "A", taskID: "t1", data: { title: "实现核心逻辑", deps: [] } }),
    mkEvent(teamID, 3, base + 120, "task.created", { memberID: "B", taskID: "t2", data: { title: "编写单元测试", deps: ["t1"] } }),
    mkEvent(teamID, 4, base + 140, "task.created", { memberID: "C", taskID: "t3", data: { title: "补充使用文档", deps: ["t1"] } }),
    mkEvent(teamID, 5, base + 10_000, "message", { memberID: "A", messageID: "m1", data: { from: "A", to: ["B", "C"], performative: "broadcast" } }),
    mkEvent(teamID, 6, base + 11_000, "message.read", { memberID: "B", messageID: "m1", data: { via: "observe" } }),
    mkEvent(teamID, 7, base + 11_100, "message.read", { memberID: "C", messageID: "m1", data: { via: "observe" } }),
    mkEvent(teamID, 8, base + 40_000, "task.completed", { memberID: "A", taskID: "t1", data: { summary: "核心逻辑完成", evidence: "src/core.py" } }),
    mkEvent(teamID, 9, base + 40_100, "task.verified", { memberID: "B", taskID: "t1", data: { evidence: "逐函数复核" } }),
    mkEvent(teamID, 10, base + 50_000, "task.completed", { memberID: "B", taskID: "t2", data: { summary: "12 个单元测试", evidence: "tests/test_core.py" } }),
    mkEvent(teamID, 11, base + 50_100, "task.verified", { memberID: "C", taskID: "t2", data: { evidence: "重跑 12 passed" } }),
    mkEvent(teamID, 12, base + 55_000, "task.completed", { memberID: "C", taskID: "t3", data: { summary: "文档完成", evidence: "README.md" } }),
    mkEvent(teamID, 13, base + 55_100, "task.verified", { memberID: "A", taskID: "t3", data: { evidence: "示例命令可运行" } }),
    mkEvent(teamID, 14, base + 55_200, "team.completed", { data: { reward: 1, tasks: 3 } }),
    mkEvent(teamID, 15, base + 55_300, "team.result_delivered", { data: { sessionID: MANAGER, status: "completed", reward: 1, idempotencyKey: `harmes-result-${teamID}` } }),
  ]
  const snapshot = finish(teamID, events, {
    status: "completed",
    reason: "all tasks verified",
    reward: 1,
    goal: goal("交付一个可验证的工具库", ["核心逻辑通过互验", "12 个单元测试通过", "README 示例可运行"]),
    manager: { sessionID: MANAGER, agent: "build", model: { providerID: "demo", id: "demo-model" }, createdAt: base, resultDeliveredAt: base + 55_300 },
    members,
    tasks,
    budget: { tokenBudget: 200_000, tokensObserved: 150_000, messagesSpent: 1, maxMessages: 200, messageUnits: 90, usage: { breakdown: split } },
    fileLocks: [],
    overlaps: [],
    world: { intents: members.map((m) => ({ memberID: m.id, name: m.name, status: m.status, locks: [], unread: 0 })), overlaps: [] },
    recentMessages: messages,
    independentAcceptance: [],
    resultDelivery: { deliveredAt: base + 55_300, idempotencyKey: `harmes-result-${teamID}` },
    eventSeq: 0,
    createdAt: base,
  })
  return {
    id: "completed-unaccepted",
    name: "团队完成但尚未验收",
    description: "团队 completed、reward 1，但没有独立验收记录：同时显示「已完成」与「尚无独立验收记录」。",
    demo: true,
    viewerSessionID: MANAGER,
    teamID,
    snapshot,
    events,
  }
}

// ------------------------------------------------------------------ 7. duplicate terminal deliveries

function buildDuplicateTerminal(): PanelFixture {
  const teamID = "team_demo_duplicate"
  const base = T0 + 500_000
  const events: PanelEvent[] = [
    mkEvent(teamID, 1, base, "team.created", { data: { objective: "复现终态结果重复投递", members: ["A", "B"] } }),
    mkEvent(teamID, 2, base + 100, "task.created", { memberID: "A", taskID: "t1", data: { title: "唯一任务", deps: [] } }),
    mkEvent(teamID, 3, base + 200, "task.claimed", { memberID: "A", taskID: "t1" }),
    mkEvent(teamID, 4, base + 300, "task.completed", { memberID: "A", taskID: "t1", data: { summary: "完成", evidence: "out.txt" } }),
    mkEvent(teamID, 5, base + 400, "task.verified", { memberID: "B", taskID: "t1", data: { evidence: "复核通过" } }),
    mkEvent(teamID, 6, base + 410, "team.completed", { data: { reward: 1, tasks: 1 } }),
    mkEvent(teamID, 7, base + 420, "team.result_delivered", { data: { sessionID: MANAGER, status: "completed", reward: 1, deliveryKey: `${teamID}:result:completed`, idempotencyKey: `harmes-result-${teamID}` } }),
    // Same terminal transition delivered again (host replay / racing instance): history keeps all three.
    mkEvent(teamID, 8, base + 425, "team.result_delivered", { data: { sessionID: MANAGER, status: "completed", reward: 1, deliveryKey: `${teamID}:result:completed`, idempotencyKey: `harmes-result-${teamID}`, replay: true } }),
    mkEvent(teamID, 9, base + 430, "team.result_delivered", { data: { sessionID: MANAGER, status: "completed", reward: 1, deliveryKey: `${teamID}:result:completed`, idempotencyKey: `harmes-result-${teamID}`, replay: true } }),
  ]
  const members: PanelMember[] = [
    member("A", "Agent A", "idle", { unread: 0, usage: { baseline: 0, lastObserved: 10_000, tokensObserved: 10_000 }, breakdown: bd(2000, 200, 100, 7700, 0) }),
    member("B", "Agent B", "idle", { unread: 0, usage: { baseline: 0, lastObserved: 8_000, tokensObserved: 8_000 }, breakdown: bd(1600, 150, 50, 6200, 0) }),
  ]
  const snapshot = finish(teamID, events, {
    status: "completed",
    reason: "all tasks verified",
    reward: 1,
    goal: goal("复现终态结果重复投递", ["同一团队同一终态只在面板内提示一次", "历史事件保留以便排查"]),
    manager: { sessionID: MANAGER, agent: "build", model: { providerID: "demo", id: "demo-model" }, createdAt: base, resultDeliveredAt: base + 420 },
    members,
    tasks: [{ id: "t1", title: "唯一任务", status: "verified", owner: "A", createdBy: "A", deps: [], summary: "完成", evidence: "out.txt", verifiedBy: "B", verifyEvidence: "复核通过" }],
    budget: { tokenBudget: 100_000, tokensObserved: 18_000, messagesSpent: 0, maxMessages: 50, messageUnits: 0, usage: { breakdown: bd(3600, 350, 150, 13900, 0) } },
    fileLocks: [],
    overlaps: [],
    world: { intents: members.map((m) => ({ memberID: m.id, name: m.name, status: m.status, locks: [], unread: 0 })), overlaps: [] },
    recentMessages: [],
    independentAcceptance: [],
    resultDelivery: { deliveredAt: base + 420, idempotencyKey: `harmes-result-${teamID}` },
    eventSeq: 0,
    createdAt: base,
  })
  return {
    id: "duplicate-terminal",
    name: "重复终态投递",
    description: "同一团队的结果送达三次，历史保留 3 条记录。面板内只提示一次，约 2 秒后自动收起，状态仍可查看。",
    demo: true,
    viewerSessionID: MANAGER,
    teamID,
    snapshot,
    events,
  }
}

// ------------------------------------------------------------------ 8. out-of-order + reconnect

function buildOutOfOrder(): PanelFixture {
  const teamID = "team_demo_sync"
  const base = T0 + 600_000
  const members: PanelMember[] = [
    member("A", "Agent A", "working", { currentTask: "t1", currentTaskTitle: "实现同步器", unread: 1, usage: { baseline: 0, lastObserved: 4000, tokensObserved: 4000 } }),
    member("B", "Agent B", "available", { unread: 0, usage: { baseline: 0, lastObserved: 2000, tokensObserved: 2000 } }),
  ]
  const snapshot = finish(teamID, [], {
    status: "running",
    goal: goal("验证快照 + 增量的乱序与重连", ["重复事件只显示一次", "缺口补齐后按序显示", "重连后旧数据不闪回"]),
    manager: { sessionID: MANAGER, agent: "build", model: { providerID: "demo", id: "demo-model" }, createdAt: base },
    members,
    tasks: [
      { id: "t1", title: "实现同步器", status: "claimed", owner: "A", createdBy: "A", deps: [] },
      { id: "t2", title: "编写同步器测试", status: "open", createdBy: "B", deps: [] },
    ],
    budget: { tokenBudget: 50_000, tokensObserved: 6000, messagesSpent: 1, maxMessages: 50, messageUnits: 40 },
    fileLocks: [],
    overlaps: [],
    world: { intents: members.map((m) => ({ memberID: m.id, name: m.name, status: m.status, locks: [], unread: m.unread })), overlaps: [] },
    recentMessages: [msg("m1", 1, base + 4000, "A", ["B"], "message", "同步器实现中，测试可以并行写。", { deliveries: [{ memberID: "B", ok: true }], readBy: [] })],
    independentAcceptance: [],
    resultDelivery: { idempotencyKey: `harmes-result-${teamID}` },
    eventSeq: 40,
    createdAt: base,
    updatedAt: base + 3500,
  })
  const stream: PanelEvent[] = [
    // seq 40 equals the snapshot eventSeq: must be skipped as duplicate.
    mkEvent(teamID, 40, base + 3500, "task.claimed", { memberID: "A", taskID: "t1" }),
    // arrives before 41: buffered as a gap, then drained once 41 arrives.
    mkEvent(teamID, 42, base + 4100, "message", { memberID: "A", messageID: "m1", data: { from: "A", to: ["B"], performative: "message" } }),
    mkEvent(teamID, 41, base + 4000, "task.created", { memberID: "B", taskID: "t2", data: { title: "编写同步器测试", deps: [] } }),
    // duplicate of 42 after it was applied.
    mkEvent(teamID, 42, base + 4100, "message", { memberID: "A", messageID: "m1", data: { from: "A", to: ["B"], performative: "message" } }),
  ]
  return {
    id: "out-of-order",
    name: "乱序与重连",
    description: "快照序号 40，随后输入 40、42、41、42：最终只显示一次 41、42；断线时提示数据陈旧，重连补快照，切换团队后旧数据不闪回。",
    demo: true,
    viewerSessionID: MANAGER,
    teamID,
    snapshot,
    events: [stream[2], stream[1]].sort((a, b) => a.seq - b.seq),
    stream,
  }
}

// ------------------------------------------------------------------ 9. long list + old state

const LONG_TITLE =
  "实现一个跨多个模块的超长中文任务标题：需要同时兼容旧版状态缺少 reads、manager、fileLocks、usage 字段时的渲染，" +
  "并保证首屏可读、滚动不跳动、过滤后能恢复完整列表，同时在窄屏 320px 下标题换行不截断关键信息且复制摘要仍然完整可用"

const LONG_PATH =
  "packages/feature/team-panel/src/components/views/very/deeply/nested/module/with/a/very/long/file/name/panel-view-model-renderer.tsx"

function buildLongList(): PanelFixture {
  const teamID = "team_demo_long"
  const base = T0 + 700_000
  const members: PanelMember[] = [
    member("A", "Agent A", "working", { currentTask: "t1", currentTaskTitle: LONG_TITLE, locks: [LONG_PATH], unread: 3, usage: { baseline: 0, lastObserved: 48_000, tokensObserved: 48_000 }, breakdown: bd(12_000, 1_200, 600, 34_000, 200) }),
    member("B", "Agent B", "working", { currentTask: "t21", currentTaskTitle: "任务 21：实现分页与虚拟滚动", locks: [], unread: 1, usage: { baseline: 0, lastObserved: 40_000, tokensObserved: 40_000 }, breakdown: bd(10_000, 1_000, 500, 28_500, 0) }),
    member("C", "Agent C", "available", { unread: 0, usage: { baseline: 0, lastObserved: 32_000, tokensObserved: 32_000 }, breakdown: bd(8_000, 800, 400, 22_500, 300) }),
  ]
  const tasks: PanelTask[] = []
  for (let i = 1; i <= 100; i++) {
    const id = `t${i}`
    const status = i <= 20 ? "verified" : i <= 35 ? "done" : i <= 70 ? "claimed" : "open"
    const owner = status === "verified" || status === "done" || status === "claimed" ? (i % 3 === 0 ? "C" : i % 2 === 0 ? "B" : "A") : undefined
    const title = i === 1 ? LONG_TITLE : i === 50 ? `任务 50：处理边界情况并更新 ${LONG_PATH}` : `任务 ${i}：实现模块 ${i} 的功能并补充验证用例（中文长标题示例，用于测试列表密度与滚动稳定性）`
    tasks.push({
      id,
      title,
      status,
      ...(owner ? { owner } : {}),
      createdBy: i % 2 === 0 ? "B" : "A",
      deps: i > 3 ? [`t${i - 2}`] : [],
      ...(status === "done" || status === "verified"
        ? { summary: `任务 ${i} 已完成并通过自测`, evidence: `artifacts/task-${i}/result.txt` }
        : {}),
      ...(status === "verified" ? { verifiedBy: owner === "A" ? "B" : "A", verifyEvidence: `独立复核任务 ${i} 的输出与边界用例` } : {}),
    })
  }
  const events: PanelEvent[] = []
  let seq = 0
  const push = (offset: number, type: string, extra: Partial<PanelEvent> = {}) => {
    seq += 1
    events.push(mkEvent(teamID, seq, base + offset, type, extra))
  }
  push(0, "team.created", { data: { objective: "长任务与大列表压力场景（100 个任务、上千条事件）", members: ["A", "B", "C"] } })
  push(10, "team.bootstrapped", { data: { members: 3 } })
  for (const task of tasks) push(100 + Number(task.id.slice(1)), "task.created", { memberID: task.createdBy, taskID: task.id, data: { title: task.title, deps: task.deps } })
  for (const task of tasks.filter((t) => t.status === "claimed" || t.status === "done" || t.status === "verified")) {
    push(300, "task.claimed", { memberID: task.owner, taskID: task.id })
  }
  for (const task of tasks.filter((t) => t.status === "done" || t.status === "verified")) {
    push(400, "task.completed", { memberID: task.owner, taskID: task.id, data: { summary: task.summary, evidence: task.evidence } })
  }
  for (const task of tasks.filter((t) => t.status === "verified")) {
    push(500, "task.verified", { memberID: task.verifiedBy, taskID: task.id, data: { evidence: task.verifyEvidence } })
  }
  // 1,000 high-frequency usage samples (collapsed by default in the timeline).
  for (let i = 0; i < 1000; i++) {
    push(600 + i, "usage.sampled", {
      data: {
        source: i % 3 === 0 ? "mutation" : "observe",
        totalDelta: i === 0 ? 120_000 : 0,
        teamTokensObserved: 120_000,
        tokenBudget: 500_000,
        members: [{ memberID: "A", delta: i === 0 ? 120_000 : 0 }],
      },
    })
  }
  push(20_000, "file.locked", { memberID: "A", taskID: "t1", data: { path: LONG_PATH, note: "长路径示例" } })
  push(20_010, "file.locked", { memberID: "B", taskID: "t21", data: { path: "packages/feature/team-panel/src/views/tasks.tsx", note: "任务视图" } })
  push(20_020, "member.busy", { memberID: "A", data: { reason: "execution_started" } })
  push(20_030, "member.busy", { memberID: "B", data: { reason: "execution_started" } })
  for (let i = 0; i < 12; i++) {
    const id = `m${i + 1}`
    push(21_000 + i * 10, "message", { memberID: i % 2 === 0 ? "A" : "B", messageID: id, data: { from: i % 2 === 0 ? "A" : "B", to: [i % 2 === 0 ? "B" : "A"], performative: "message" } })
  }
  const recentMessages: PanelMessage[] = Array.from({ length: 12 }, (_, i) =>
    msg(
      `m${i + 1}`,
      12 - i,
      base + 21_000 + i * 10,
      i % 2 === 0 ? "A" : "B",
      [i % 2 === 0 ? "B" : "A"],
      "message",
      `第 ${i + 1} 条消息：${LONG_TITLE.slice(0, 60)}…`,
      { deliveries: [{ memberID: i % 2 === 0 ? "B" : "A", ok: true }], readBy: i % 3 === 0 ? ["B"] : [] },
    ),
  )
  const snapshot = finish(teamID, events, {
    status: "running",
    goal: goal("长任务与大列表压力场景（100 个任务、上千条事件）", ["首屏可读、滚动不跳", "过滤后能恢复完整列表", "旧状态缺少字段不崩溃"]),
    manager: { sessionID: MANAGER, agent: "build", model: { providerID: "demo", id: "demo-model" }, createdAt: base },
    members,
    tasks,
    budget: { tokenBudget: 500_000, tokensObserved: 120_000, messagesSpent: 12, maxMessages: 500, messageUnits: 1800, usage: { breakdown: bd(30_000, 3_000, 1_500, 85_000, 500) } },
    fileLocks: [
      { path: LONG_PATH, owner: "A", taskID: "t1", note: "长路径示例", acquiredAt: base + 20_000 },
      { path: "packages/feature/team-panel/src/views/tasks.tsx", owner: "B", taskID: "t21", note: "任务视图", acquiredAt: base + 20_010 },
    ],
    overlaps: [],
    world: {
      intents: members.map((m) => ({
        memberID: m.id,
        name: m.name,
        status: m.status,
        ...(m.currentTask ? { taskID: m.currentTask } : {}),
        ...(m.currentTaskTitle ? { taskTitle: m.currentTaskTitle } : {}),
        locks: m.locks ?? [],
        unread: m.unread,
      })),
      overlaps: [],
    },
    recentMessages,
    independentAcceptance: [],
    resultDelivery: { idempotencyKey: `harmes-result-${teamID}` },
    eventSeq: 0,
    createdAt: base,
  })
  return {
    id: "long-list",
    name: "长任务与大列表",
    description: "超长中文标题与路径、100 个任务、1,000+ 条事件（其中 1,000 条用量采样默认折叠）；首屏可读、过滤可恢复。",
    demo: true,
    viewerSessionID: MANAGER,
    teamID,
    snapshot,
    events,
  }
}

function buildLegacyMinimal(): PanelFixture {
  const teamID = "team_demo_legacy"
  const base = T0 + 800_000
  const events: PanelEvent[] = [
    mkEvent(teamID, 1, base, "team.created", { data: { objective: "旧版状态（缺少 reads / manager / fileLocks / usage）", members: ["A"] } }),
    mkEvent(teamID, 2, base + 100, "task.created", { memberID: "A", taskID: "t1", data: { title: "旧任务", deps: [] } }),
    mkEvent(teamID, 3, base + 200, "task.claimed", { memberID: "A", taskID: "t1" }),
  ]
  // Deliberately minimal: no manager, no fileLocks, no usage, no overlaps, no recentMessages, no reads.
  const snapshot = {
    teamID,
    status: "running",
    goal: { objective: "旧版状态（缺少 reads / manager / fileLocks / usage）", acceptance: ["兼容旧状态"], constraints: [] },
    members: [{ id: "A", name: "Agent A", role: "teammate", status: "available" }],
    tasks: [{ id: "t1", title: "旧任务", status: "claimed", owner: "A", createdBy: "A", deps: [] }],
    budget: { tokenBudget: 1000, tokensObserved: 0, messagesSpent: 0, maxMessages: 10 },
    eventSeq: 3,
    createdAt: base,
    updatedAt: base + 200,
  }
  return {
    id: "legacy-minimal",
    name: "旧版最小状态",
    description: "缺少 reads、manager、fileLocks、usage 等字段的旧状态：不崩溃，缺失处以「暂无拆分」「无管理器会话」等文案如实显示。",
    demo: true,
    viewerSessionID: MANAGER,
    teamID,
    snapshot,
    events,
  }
}

// ------------------------------------------------------------------ 10. forbidden + foreign team

function buildForbidden(): PanelFixture {
  const teamID = "team_demo_private"
  const base = T0 + 900_000
  const snapshot: PanelSnapshot = {
    teamID,
    status: "running",
    goal: goal("属于另一个会话的团队", ["不应被无关会话看到"]),
    manager: { sessionID: "ses_demo_private_owner", agent: "build", createdAt: base },
    members: [member("A", "Agent A", "available", { usage: { baseline: 0, lastObserved: 100, tokensObserved: 100 } })],
    tasks: [{ id: "t1", title: "私有任务", status: "open", createdBy: "A", deps: [] }],
    budget: { tokenBudget: 10_000, tokensObserved: 100, messagesSpent: 0, maxMessages: 20, messageUnits: 0 },
    fileLocks: [],
    overlaps: [],
    world: { intents: [], overlaps: [] },
    recentMessages: [],
    independentAcceptance: [],
    resultDelivery: { idempotencyKey: `harmes-result-${teamID}` },
    eventSeq: 1,
    createdAt: base,
    updatedAt: base,
  }
  return {
    id: "forbidden",
    name: "未授权访问",
    description: "当前会话不是该团队的 manager 或成员：列表为空，直接请求该团队快照返回 panel_forbidden（权限错误与空列表分开显示）。",
    demo: true,
    viewerSessionID: "ses_demo_outsider",
    teamID,
    snapshot,
    events: [mkEvent(teamID, 1, base, "team.created", { data: { objective: "属于另一个会话的团队", members: ["A"] } })],
    allowedSessions: ["ses_demo_private_owner"],
  }
}

function buildForeign(): PanelFixture {
  const teamID = "team_demo_foreign"
  const base = T0 + 950_000
  const snapshot: PanelSnapshot = {
    teamID,
    status: "running",
    goal: goal("其他会话的私有团队（不应出现在此会话）", ["作用域隔离"]),
    manager: { sessionID: "ses_demo_other_manager", agent: "build", createdAt: base },
    members: [member("A", "Agent A", "working", { usage: { baseline: 0, lastObserved: 500, tokensObserved: 500 } })],
    tasks: [{ id: "t1", title: "其他会话的任务", status: "claimed", owner: "A", createdBy: "A", deps: [] }],
    budget: { tokenBudget: 10_000, tokensObserved: 500, messagesSpent: 0, maxMessages: 20, messageUnits: 0 },
    fileLocks: [],
    overlaps: [],
    world: { intents: [], overlaps: [] },
    recentMessages: [],
    independentAcceptance: [],
    resultDelivery: { idempotencyKey: `harmes-result-${teamID}` },
    eventSeq: 2,
    createdAt: base,
    updatedAt: base,
  }
  return {
    id: "foreign",
    name: "其他会话的团队",
    description: "由另一个管理器会话持有的团队：只有那个会话可见，用于验证跨会话隔离。",
    demo: true,
    viewerSessionID: "ses_demo_other_manager",
    teamID,
    snapshot,
    events: [mkEvent(teamID, 1, base, "team.created", { data: { objective: "其他会话的私有团队", members: ["A"] } }), mkEvent(teamID, 2, base + 50, "task.claimed", { memberID: "A", taskID: "t1" })],
  }
}

// ------------------------------------------------------------------ 11. merged duplicates + revoked task, terminal over budget

function buildMergedProgress(): PanelFixture {
  const teamID = "team_demo_merged"
  const A = "ses_demo_merged_a"
  const B = "ses_demo_merged_b"
  const base = T0 + 1_000_000
  const splitA = bd(21_000, 1_600, 1_100, 85_800, 500)
  const splitB = bd(19_000, 1_400, 900, 82_200, 630)
  const totalSplit = bd(40_000, 3_000, 2_000, 168_000, 1_130)
  const OBJECTIVE =
    "双人协作解一道封闭排程题，交付写在 Harmes 任务摘要和证据中。A、B、C、D、E 五场报告各一次，占满第 1 至 5 场。"

  const tasks: PanelTask[] = [
    {
      id: "t1",
      title: "确定排程约束与交付物清单",
      status: "done",
      owner: "A",
      createdBy: "A",
      deps: [],
      summary: "梳理封闭排程题的约束条件与交付物",
      evidence: "schedule/constraints.md",
    },
    {
      id: "t2",
      title: "编排五场报告的顺序与相互依赖",
      status: "done",
      owner: "B",
      createdBy: "B",
      deps: ["t1", "t3"],
      summary: "按 A–E 五场排定先后顺序与依赖",
      evidence: "schedule/reports.md",
    },
    {
      id: "t3",
      title: "重复：确定排程约束与交付物清单",
      status: "cancelled",
      createdBy: "A",
      deps: [],
      closure: {
        by: "A",
        at: base + 700,
        reason: "与排程约束任务重复，合并为同一任务",
        evidence: "重复任务合并记录",
        supersededBy: "t1",
      },
    },
    {
      id: "t4",
      title: "重复：编排五场报告的顺序与相互依赖",
      status: "cancelled",
      createdBy: "B",
      deps: ["t3"],
      closure: {
        by: "B",
        at: base + 720,
        reason: "与已合并任务重复，合并进其合并目标",
        evidence: "重复任务合并记录",
        supersededBy: "t3",
      },
    },
  ]
  const members: PanelMember[] = [
    member("A", "Agent A", "offline", { unread: 0, usage: { baseline: 0, lastObserved: 110_000, tokensObserved: 110_000 }, breakdown: splitA }),
    member("B", "Agent B", "offline", { unread: 0, usage: { baseline: 0, lastObserved: 104_130, tokensObserved: 104_130 }, breakdown: splitB }),
  ]
  const messages: PanelMessage[] = [
    msg("m1", 1, base + 800, "A", ["B"], "broadcast", "先对齐约束清单，再排五场报告的顺序；重复任务合并到原任务。", {
      deliveries: [{ memberID: "B", ok: true }],
      readBy: [],
    }),
  ]
  const acceptance: PanelAcceptanceRecord[] = [
    {
      id: "a1",
      at: base + 90_000,
      source: "external-verifier",
      status: "passed",
      summary: "排程题交付物与五场报告安排通过核对",
      evidence: "verifier.log#L1-L20",
    },
  ]
  const events: PanelEvent[] = [
    mkEvent(teamID, 1, base, "team.created", { data: { objective: OBJECTIVE, members: ["A", "B"] } }),
    mkEvent(teamID, 2, base + 10, "team.bootstrapped", { data: { members: 2 } }),
    mkEvent(teamID, 3, base + 200, "task.created", { memberID: "A", taskID: "t1", data: { title: "确定排程约束与交付物清单", deps: [] } }),
    mkEvent(teamID, 4, base + 220, "task.created", { memberID: "B", taskID: "t2", data: { title: "编排五场报告的顺序与相互依赖", deps: ["t1", "t3"] } }),
    mkEvent(teamID, 5, base + 240, "task.created", { memberID: "A", taskID: "t3", data: { title: "重复：确定排程约束与交付物清单", deps: [] } }),
    mkEvent(teamID, 6, base + 260, "task.created", { memberID: "B", taskID: "t4", data: { title: "重复：编排五场报告的顺序与相互依赖", deps: ["t3"] } }),
    mkEvent(teamID, 7, base + 300, "task.claimed", { memberID: "A", taskID: "t1" }),
    mkEvent(teamID, 8, base + 320, "task.claimed", { memberID: "B", taskID: "t2" }),
    mkEvent(teamID, 9, base + 600, "task.completed", { memberID: "A", taskID: "t1", data: { summary: "梳理封闭排程题的约束条件与交付物", evidence: "schedule/constraints.md" } }),
    mkEvent(teamID, 10, base + 620, "task.completed", { memberID: "B", taskID: "t2", data: { summary: "按 A–E 五场排定先后顺序与依赖", evidence: "schedule/reports.md" } }),
    mkEvent(teamID, 11, base + 700, "task.merged", { memberID: "A", taskID: "t3", data: { supersededBy: "t1", reason: "重复任务" } }),
    mkEvent(teamID, 12, base + 720, "task.merged", { memberID: "B", taskID: "t4", data: { supersededBy: "t3", reason: "重复任务" } }),
    mkEvent(teamID, 13, base + 800, "message", { memberID: "A", messageID: "m1", data: { from: "A", to: ["B"], performative: "broadcast", refs: [] } }),
    mkEvent(teamID, 14, base + 1_000, "usage.sampled", { data: { source: "mutation", totalDelta: 214_130, teamTokensObserved: 214_130, tokenBudget: 200_000, members: [] } }),
    mkEvent(teamID, 15, base + 27_580, "member.offline", { memberID: "A", data: { reason: "budget_exhausted" } }),
    mkEvent(teamID, 16, base + 27_585, "member.offline", { memberID: "B", data: { reason: "budget_exhausted" } }),
    mkEvent(teamID, 17, base + 27_590, "budget.exhausted", {
      data: {
        reason: "observed token usage reached the team budget",
        trigger: "observed_tokens",
        tokensObserved: 214_130,
        tokenBudget: 200_000,
        messagesSpent: 1,
        maxMessages: 200,
      },
    }),
    mkEvent(teamID, 18, base + 27_600, "team.result_delivered", {
      data: { sessionID: MANAGER, status: "budget_exhausted", reward: 0, deliveryKey: `${teamID}:result:budget_exhausted`, idempotencyKey: `harmes-result-${teamID}` },
    }),
  ]
  const snapshot = finish(teamID, events, {
    status: "budget_exhausted",
    reason: "observed token usage reached the team budget",
    reward: 0,
    goal: goal(OBJECTIVE, ["五场报告 A–E 各出现一次", "排程顺序与依赖写进任务摘要与证据"], ["封闭排程：不引入外部新增任务"]),
    manager: { sessionID: MANAGER, agent: "build", model: { providerID: "demo", id: "demo-model" }, createdAt: base + 200, resultDeliveredAt: base + 27_600 },
    members,
    tasks,
    budget: { tokenBudget: 200_000, tokensObserved: 214_130, messagesSpent: 1, maxMessages: 200, messageUnits: 90, usage: { breakdown: totalSplit } },
    fileLocks: [],
    overlaps: [],
    world: { intents: members.map((m) => ({ memberID: m.id, name: m.name, status: m.status, locks: [], unread: m.unread })), overlaps: [] },
    recentMessages: messages,
    independentAcceptance: acceptance,
    resultDelivery: { deliveredAt: base + 27_600, idempotencyKey: `harmes-result-${teamID}` },
    eventSeq: 0,
    createdAt: base,
    updatedAt: base + 27_600,
  })
  return {
    id: "merged-progress",
    name: "重复任务合并 · 超预算终态",
    description: "2 名成员、4 任务（2 done 活跃 + 2 已合并，t4→t3→t1 合并链）；214,130 / 200,000，1 条独立验收 passed，budget_exhausted。",
    demo: true,
    viewerSessionID: MANAGER,
    teamID,
    snapshot,
    events,
  }
}

// A busy inbox: the last five messages were sent by C. C's earlier incoming requests
// must remain easy to find, with observations and explicit reads attached to their source.
function buildReceipts(): PanelFixture {
  const teamID = "team_demo_receipts"
  const base = T0 + 1_200_000
  const ids = ["A", "B", "C", "D", "E"]
  const tasks: PanelTask[] = ["梳理导入规则", "实现批量导入", "复核中文文件名", "检查重复条目", "整理操作说明"].map((title, i) => ({
    id: `t${i + 1}`, title, status: "open", createdBy: "manager", deps: [],
  }))
  const taskIDs = tasks.map((task) => task.id)
  const objective = "让用户能一次导入多个文件"
  const events: PanelEvent[] = []
  function push(type: string, extra: Partial<PanelEvent> = {}) {
    const seq = events.length + 1
    const at = base + seq * 1000
    events.push(mkEvent(teamID, seq, at, type, extra))
    return at
  }
  push("team.created", { data: { objective, members: ids } })
  for (const { id, title } of tasks) push("task.created", { taskID: id, data: { initial: true, actor: "manager", title, deps: [] } })
  const briefAt = push("team.bootstrapped", { data: { members: ids.length } })
  const texts = tasks.map(({ title }) => `新增任务：${title}`)
  const members = ids.map((id) => {
    const at = push("notice.coalesced", { memberID: id, data: { count: tasks.length, taskIDs, texts, reason: "flush" } })
    return member(id, `Agent ${id}`, "available", {
      inbox: [
        { kind: "brief", at: briefAt, text: `共同目标：${objective}`, ok: true, taskIDs: [] },
        { kind: "notice", at, text: texts.join("；"), ok: true, taskIDs },
      ],
    })
  })
  Object.assign(tasks[0], { status: "verified", owner: "C", summary: "列出了允许导入的文件类型", evidence: "格式清单第 2 节", verifiedBy: "A", verifyEvidence: "复核了三类示例" })
  push("task.claimed", { memberID: "C", taskID: "t1" })
  push("task.completed", { memberID: "C", taskID: "t1", data: { summary: tasks[0].summary, evidence: tasks[0].evidence } })
  push("task.verified", { memberID: "A", taskID: "t1", data: { evidence: tasks[0].verifyEvidence } })
  const intent = "正在核对中文文件名在导入前后是否一致"
  Object.assign(tasks[2], { status: "claimed", owner: "C" })
  push("task.claimed", { memberID: "C", taskID: "t3" })
  const at = push("member.intent", { memberID: "C", taskID: "t3", data: { text: intent } })
  Object.assign(members[2], { status: "working", currentTask: "t3", currentTaskTitle: tasks[2].title, intent: { text: intent, at, taskID: "t3" } })

  const recentMessages: PanelMessage[] = []
  function broadcast(from: string, text: string, seq: number) {
    const to = ids.filter((id) => id !== from)
    const id = `m${seq}`
    const refs = ["t3"]
    const at = push("message", { memberID: from, messageID: id, data: { from, to, performative: "broadcast", refs } })
    recentMessages.push(msg(id, seq, at, from, to, "broadcast", text, {
      refs, deliveries: to.map((memberID) => ({ memberID, ok: memberID !== "D" })),
      readBy: from === "B" ? ["C"] : [],
    }))
    for (const recipient of members) if (to.includes(recipient.id) && recipient.id !== "C") recipient.unread++
  }
  broadcast("B", "导入样例已准备好。", 7)
  broadcast("B", "请优先检查包含空格的文件名。", 8)
  broadcast("B", "请复核中文文件名。先一起导入「会议纪要」和「项目计划」，再打开最近导入记录，逐一比对名称与扩展名。\n如果同名文件被跳过，请保留提示原文和发生顺序。最后附上导入结果截图。", 9)
  for (const { id, seq } of recentMessages) {
    push("message.read", { memberID: "C", messageID: id, data: { via: "observe", seq, from: "B" } })
  }
  for (const memberID of ["C", "A"]) {
    for (const { id, seq } of recentMessages) push("message.observed", { memberID, messageID: id, data: { seq, from: "B" } })
  }
  for (const [i, text] of ["已开始复核。", "两个文件都能导入。", "中文名称匹配。", "空格已保留。", "正在整理截图。"].entries()) broadcast("C", text, 10 + i)
  const snapshot = finish(teamID, events, {
    status: "running", goal: goal(objective, ["文件名保持原样", "重复文件给出提示"]),
    manager: { sessionID: MANAGER, createdAt: base, ongoing: true },
    members, tasks, recentMessages,
    budget: { tokenBudget: 200_000, tokensObserved: 0, messagesSpent: 14, maxMessages: 200 },
    fileLocks: [], overlaps: [], world: { intents: [], overlaps: [] }, independentAcceptance: [], createdAt: base,
  })
  return {
    id: "receipts", name: "广播与收件详情", description: "点 Agent C 查看工作与收件，展开原广播核对每位收件人的状态。",
    demo: true, viewerSessionID: MANAGER, teamID, snapshot, events,
  }
}

// ------------------------------------------------------------------ exports

export const PANEL_FIXTURES: PanelFixture[] = [
  emptyFixture,
  buildNormal(),
  buildAuthFailure(),
  buildFreeTier(),
  buildAcceptedOverBudget(),
  buildCompletedUnaccepted(),
  buildDuplicateTerminal(),
  buildOutOfOrder(),
  buildLongList(),
  buildLegacyMinimal(),
  buildForbidden(),
  buildForeign(),
  buildMergedProgress(),
  buildReceipts(),
]

export interface DemoScenario {
  id: string
  name: string
  description: string
  fixtureIds: string[]
  /** Host session the demo panel is attached to for this scenario. */
  viewerSessionID: string
  /** When set, the demo also requests this team to show the permission error. */
  forbiddenTeamID?: string
  /** When true, the demo replays `stream` through EventStreamSync. */
  replayStream?: boolean
}

export const DEMO_SCENARIOS: DemoScenario[] = [
  {
    id: "first-run",
    name: "1 · 首次进入 / 未授权",
    description: "空列表与权限错误分开：无关会话看不到其他会话的团队。",
    fixtureIds: ["empty", "forbidden", "foreign"],
    viewerSessionID: MANAGER,
    forbiddenTeamID: "team_demo_private",
  },
  {
    id: "normal",
    name: "2 · 正常运行",
    description: "成员状态、协作锁、消息送达与已读回执、非作者验证。",
    fixtureIds: ["normal"],
    viewerSessionID: MANAGER,
  },
  {
    id: "auth-failure",
    name: "3 · 全员鉴权失败",
    description: "running + 0 任务 + 0 用量；有 3 条 401 证据时另列诊断。",
    fixtureIds: ["auth-failure"],
    viewerSessionID: MANAGER,
  },
  {
    id: "freetier",
    name: "4 · 免费 DeepSeek 试跑",
    description: "预算耗尽 200,308/200,000、t1↔t5 重叠、0 已读回执、缓存读取 80%。",
    fixtureIds: ["freetier"],
    viewerSessionID: MANAGER,
  },
  {
    id: "duplicate-terminal",
    name: "5 · 重复终态投递",
    description: "同一终态送达三次：保留全部历史，仅显示一次短暂的行内提示。",
    fixtureIds: ["duplicate-terminal"],
    viewerSessionID: MANAGER,
  },
  {
    id: "accepted-over-budget",
    name: "6 · 交付通过但超预算",
    description: "外部验收 6/6 与 budget_exhausted reward 0 同时成立。",
    fixtureIds: ["accepted-over-budget"],
    viewerSessionID: MANAGER,
  },
  {
    id: "completed-unaccepted",
    name: "7 · 团队完成但未验收",
    description: "completed reward 1 与「尚无独立验收记录」同时展示。",
    fixtureIds: ["completed-unaccepted"],
    viewerSessionID: MANAGER,
  },
  {
    id: "out-of-order",
    name: "8 · 乱序与重连",
    description: "快照 40，随后 40、42、41、42：只显示一次 41、42；断线陈旧、重连补快照。",
    fixtureIds: ["out-of-order"],
    viewerSessionID: MANAGER,
    replayStream: true,
  },
  {
    id: "long-list",
    name: "9 · 长任务与大列表",
    description: "100 个任务、1,000+ 事件、超长中文标题与路径、旧版最小状态。",
    fixtureIds: ["long-list", "legacy-minimal"],
    viewerSessionID: MANAGER,
  },
  {
    id: "merged-progress",
    name: "10 · 重复任务合并后超预算",
    description: "两项交付均已提交，尚未互验。另两项已合并，可在任务页查看合并记录。",
    fixtureIds: ["merged-progress"],
    viewerSessionID: MANAGER,
  },
  {
    id: "receipts",
    name: "11 · 广播与收件详情",
    description: "点 Agent C 查看当前工作、交付与收件。展开「请复核中文文件名」核对全文、关联任务及四人的不同状态。",
    fixtureIds: ["receipts"],
    viewerSessionID: MANAGER,
  },
]

export function getFixture(id: string): PanelFixture | undefined {
  return PANEL_FIXTURES.find((fixture) => fixture.id === id)
}

export function getScenario(id: string): DemoScenario | undefined {
  return DEMO_SCENARIOS.find((scenario) => scenario.id === id)
}
