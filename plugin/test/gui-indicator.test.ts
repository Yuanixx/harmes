/**
 * Tests for the native `session.header` slot entry (contract 1.23 `ctx.AddSlot`, `ui.pill`):
 *  - pure status mapping (`buildIndicatorView`) from `panelScope` summaries, including precedence,
 *    demo labelling, compact labels and missing fields
 *  - `IndicatorController` lifecycle: single scope read per session, event coalescing, filtering,
 *    session-switch isolation, offline/reconnect, no snapshot/events/polling, panel independence
 *  - static wiring checks on `init.ts` / `host.d.ts` (host not available in node tests)
 */

import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { buildIndicatorView } from "../gui/model.ts"
import type {
  IndicatorPillView,
  LoadState,
  PanelDataSource,
  PanelScopePayload,
  PanelTeamSummary,
} from "../gui/model.ts"
import { IndicatorController } from "../gui/state/indicator.ts"

const flush = async (times = 6): Promise<void> => {
  for (let index = 0; index < times; index++) await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

interface SummaryOverrides {
  teamID?: string
  objective?: string
  status?: string
  reason?: string
  reward?: number
  role?: "manager" | "member"
  createdAt?: number
  members?: number
  online?: number
  total?: number
  open?: number
  claimed?: number
  done?: number
  verified?: number
  overlaps?: number
  tokenBudget?: number
  tokensObserved?: number
  maxMessages?: number
  messagesSpent?: number
}

function summary(overrides: SummaryOverrides = {}): PanelTeamSummary {
  const members = overrides.members ?? 3
  const online = overrides.online ?? 3
  const total = overrides.total ?? 5
  return {
    teamID: overrides.teamID ?? "team_1",
    objective: overrides.objective ?? "开发个人知识库",
    status: overrides.status ?? "running",
    ...(overrides.reason !== undefined ? { reason: overrides.reason } : {}),
    ...(overrides.reward !== undefined ? { reward: overrides.reward } : {}),
    role: overrides.role ?? "manager",
    createdAt: overrides.createdAt ?? 100,
    updatedAt: 200,
    eventSeq: 10,
    counts: {
      members,
      online,
      tasks: {
        total,
        open: overrides.open ?? 0,
        claimed: overrides.claimed ?? 0,
        done: overrides.done ?? 0,
        verified: overrides.verified ?? 2,
      },
      overlaps: overrides.overlaps ?? 0,
    },
    budget: {
      tokenBudget: overrides.tokenBudget ?? 200000,
      tokensObserved: overrides.tokensObserved ?? 84000,
      messagesSpent: overrides.messagesSpent ?? 3,
      maxMessages: overrides.maxMessages ?? 100,
    },
  }
}

function event(teamID: string, seq: number, type: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { teamID, seq, at: 1_800_000_000_000 + seq, type, ...extra }
}

interface FakeSource extends PanelDataSource {
  calls: { scope: number; snapshot: number; events: number; sessions: string[] }
  setIdleDelay(ms: number): void
  setStatus(status: "empty" | "forbidden" | "error" | "none"): void
  setTeams(teams: PanelTeamSummary[]): void
}

function createFakeSource(initial: PanelTeamSummary[]): FakeSource {
  const calls = { scope: 0, snapshot: 0, events: 0, sessions: [] as string[] }
  let current = ""
  let teams = initial
  let status: "empty" | "forbidden" | "error" | "none" = "none"
  let delayMs = 0
  return {
    calls,
    setSession(sessionID: string) {
      if (sessionID === current) return
      current = sessionID
      calls.sessions.push(sessionID)
    },
    sessionID: () => current,
    invalidate() {},
    setIdleDelay(ms: number) {
      delayMs = Math.max(0, ms)
    },
    setStatus(next) {
      status = next
    },
    setTeams(next) {
      teams = next
    },
    async scope(): Promise<LoadState<PanelScopePayload>> {
      calls.scope += 1
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs))
      if (status === "forbidden") return { status: "forbidden", code: "panel_forbidden", message: "无权查看该团队" }
      if (status === "error") return { status: "error", code: "rpc_transport_error", message: "模拟网络错误" }
      return { status: "ok", data: { sessionID: current, teams: status === "empty" ? [] : teams } }
    },
    async snapshot(): Promise<never> {
      calls.snapshot += 1
      throw new Error("indicator must not call panelSnapshot")
    },
    async events(): Promise<never> {
      calls.events += 1
      throw new Error("indicator must not call panelEvents")
    },
  }
}

interface ManualHarness {
  source: FakeSource
  controller: IndicatorController
  scheduled: Array<() => void>
  changes: Array<IndicatorPillView | null>
  runNext: () => boolean
}

function harness(options: { teams?: PanelTeamSummary[]; connected?: boolean; demo?: boolean } = {}): ManualHarness {
  const source = createFakeSource(options.teams ?? [summary()])
  const scheduled: Array<() => void> = []
  const changes: Array<IndicatorPillView | null> = []
  const controller = new IndicatorController({
    source,
    ...(options.demo !== undefined ? { demo: options.demo } : {}),
    ...(options.connected !== undefined ? { connected: options.connected } : {}),
    schedule: (run) => scheduled.push(run),
    onChange: (view) => changes.push(view),
  })
  return {
    source,
    controller,
    scheduled,
    changes,
    runNext: () => {
      const run = scheduled.shift()
      if (!run) return false
      run()
      return true
    },
  }
}

// ------------------------------------------------------------------ pure model

test("indicator model: hides when the session has no visible team", () => {
  assert.equal(buildIndicatorView([]), null)
  assert.equal(buildIndicatorView(null), null)
  assert.equal(buildIndicatorView(undefined), null)
})

test("indicator model: running team shows members plus verified/total with a compact summary title", () => {
  const view = buildIndicatorView([summary()])!
  assert.equal(view.label, "3人 · 2/5")
  assert.equal(view.shortLabel, "3人")
  assert.equal(view.icon, "harmes:team")
  assert.equal(view.tone, "accent")
  assert.match(view.title, /^Harmes 团队 · 开发个人知识库 · 运行中/)
  assert.match(view.title, /在线 3\/3/)
  assert.match(view.title, /已验证 2\/5/)
  assert.match(view.title, /Token 预算 42%（84,000\/200,000）/)
  assert.match(view.title, /点击查看或收起团队面板$/)
  assert.doesNotMatch(view.title, /\bundefined\b|\bNaN\b/)
})

test("indicator model: terminal and paused states override counters", () => {
  const exhausted = buildIndicatorView([summary({ status: "budget_exhausted", online: 1, overlaps: 2, tokensObserved: 250000 })])!
  assert.equal(exhausted.label, "预算耗尽")
  assert.equal(exhausted.shortLabel, "预算耗尽")
  assert.equal(exhausted.tone, "danger")
  assert.match(exhausted.title, /预算耗尽/)

  const cancelled = buildIndicatorView([summary({ status: "cancelled", online: 1 })])!
  assert.equal(cancelled.label, "已取消")
  assert.equal("tone" in cancelled, false)
  assert.match(cancelled.title, /已取消/)

  const completed = buildIndicatorView([summary({ status: "completed", reward: 1, verified: 5, total: 5 })])!
  assert.equal(completed.label, "已完成")
  assert.equal(completed.tone, "success")
  assert.doesNotMatch(completed.title, /reward/)

  const paused = buildIndicatorView([summary({ status: "paused", reason: "等待用户确认" })])!
  assert.equal(paused.label, "已暂停")
  assert.equal(paused.tone, "warning")
  assert.match(paused.title, /原因 等待用户确认/)

  const finalizing = buildIndicatorView([summary({ status: "finalizing" })])!
  assert.equal(finalizing.label, "正在结算")
  assert.equal(finalizing.tone, "accent")
  assert.match(finalizing.title, /正在结算/)

  const failed = buildIndicatorView([summary({ status: "failed" })])!
  assert.equal(failed.label, "执行失败")
  assert.equal(failed.tone, "danger")
  assert.match(failed.title, /执行失败/)

  const unknown = buildIndicatorView([summary({ status: "mystery" })])!
  assert.equal(unknown.label, "mystery")
  assert.equal("tone" in unknown, false)
})

test("indicator model: priority is member offline > budget near > waiting verify > overlaps > running", () => {
  const offline = buildIndicatorView([summary({ online: 2, overlaps: 1, done: 1, tokensObserved: 190000 })])!
  assert.equal(offline.label, "2/3")
  assert.equal(offline.tone, "danger")
  assert.match(offline.title, /离线 1 人/)
  assert.match(offline.title, /疑似重叠 1 项（仅提醒）/)

  const near = buildIndicatorView([summary({ done: 1, overlaps: 1, tokensObserved: 184000 })])!
  assert.equal(near.label, "预算 92%")
  assert.equal(near.tone, "warning")
  assert.match(near.title, /进行中|待认领|待验证 1/)

  const waiting = buildIndicatorView([summary({ done: 1, overlaps: 1 })])!
  assert.equal(waiting.label, "3人 · 待验证")
  assert.equal(waiting.tone, "warning")
  assert.match(waiting.title, /待验证 1/)
  assert.match(waiting.title, /疑似重叠 1 项（仅提醒）/)

  const overlap = buildIndicatorView([summary({ overlaps: 2 })])!
  assert.equal(overlap.label, "3人 · 2 项重叠")
  assert.equal(overlap.tone, "warning")
})

test("indicator model: budget thresholds follow the panel (80% warning, 95%/over danger)", () => {
  const warn = buildIndicatorView([summary({ tokensObserved: 160000 })])!
  assert.equal(warn.label, "预算 80%")
  assert.equal(warn.tone, "warning")

  const strong = buildIndicatorView([summary({ tokensObserved: 190000 })])!
  assert.equal(strong.label, "预算 95%")
  assert.equal(strong.tone, "danger")

  const over = buildIndicatorView([summary({ tokensObserved: 201000 })])!
  assert.equal(over.label, "预算 100.5%")
  assert.equal(over.tone, "danger")
  assert.match(over.title, /已超额/)

  const noBudget = buildIndicatorView([summary({ tokenBudget: 0, tokensObserved: 0 })])!
  assert.equal(noBudget.label, "3人 · 2/5")
  assert.equal(noBudget.tone, "accent")
})

test("indicator model: multiple teams use the panel's default (first) team and mention the rest", () => {
  const first = summary({ teamID: "team_primary", objective: "主团队" })
  const second = summary({ teamID: "team_second", objective: "另一个团队", status: "completed" })
  const view = buildIndicatorView([first, second])!
  assert.match(view.title, /主团队/)
  assert.match(view.title, /另有 1 个团队可见/)
  assert.doesNotMatch(view.title, /另一个团队/)
})

test("indicator model: demo fixtures are visibly labelled as demo data", () => {
  const view = buildIndicatorView([summary()], { demo: true })!
  assert.equal(view.label, "演示 · 3人 · 2/5")
  assert.equal(view.shortLabel, "演示 · 3人")
  assert.match(view.title, /^演示数据（离线夹具） · Harmes 团队/)
  const warning = buildIndicatorView([summary({ tokensObserved: 180_000 })])!
  assert.equal(warning.label, "预算 90%")
  assert.equal(warning.shortLabel, "90%")
})

test("indicator model: malformed partial summaries never produce NaN/undefined", () => {
  const partial = { teamID: "team_bad", objective: "", status: "running" } as unknown as PanelTeamSummary
  const view = buildIndicatorView([partial])!
  assert.equal(view.label, "0人 · 0/0")
  assert.doesNotMatch(view.title, /\bundefined\b|\bNaN\b/)
  assert.match(view.title, /未命名目标/)
})

// ------------------------------------------------------------------ controller lifecycle

test("indicator controller: loads scope once per session, hides empty teams and never calls snapshot/events", async () => {
  const empty = harness({ teams: [] })
  assert.equal(empty.controller.observe("ses_empty"), null)
  assert.equal(empty.scheduled.length, 1)
  empty.runNext()
  await flush()
  assert.equal(empty.controller.state().phase, "hidden")
  assert.equal(empty.controller.observe("ses_empty"), null)
  assert.equal(empty.scheduled.length, 0)
  assert.equal(empty.source.calls.scope, 1)
  assert.equal(empty.source.calls.snapshot, 0)
  assert.equal(empty.source.calls.events, 0)
  assert.deepEqual(empty.changes, [])

  const normal = harness()
  assert.equal(normal.controller.observe("ses_a"), null)
  normal.runNext()
  await flush()
  assert.equal(normal.controller.state().phase, "ready")
  const view = normal.controller.observe("ses_a")
  assert.equal(view?.label, "3人 · 2/5")
  assert.equal(normal.controller.observe("ses_a"), view)
  await flush()
  assert.equal(normal.source.calls.scope, 1, "repeated show calls must reuse the cache (no polling)")
  assert.equal(normal.source.calls.snapshot, 0)
  assert.equal(normal.source.calls.events, 0)
  assert.equal(normal.changes.length, 1)

  // A refresh that returns the exact same view must not ask the host to redraw the pill.
  normal.source.calls.scope = 0
  normal.controller.receiveEvent(event("team_1", 11, "task.verified"))
  assert.equal(normal.scheduled.length, 1)
  normal.runNext()
  await flush()
  assert.equal(normal.source.calls.scope, 1)
  assert.equal(normal.controller.observe("ses_a")?.label, "3人 · 2/5")
  assert.equal(normal.changes.length, 1)
})

test("indicator controller: forbidden hides permanently; a transient error retries on a relevant event", async () => {
  const forbidden = harness()
  forbidden.controller.observe("ses_a")
  forbidden.source.setStatus("forbidden")
  forbidden.runNext()
  await flush()
  assert.equal(forbidden.controller.observe("ses_a"), null)
  assert.equal(forbidden.controller.state().phase, "hidden")
  forbidden.controller.receiveEvent(event("team_1", 1, "task.verified"))
  assert.equal(forbidden.scheduled.length, 0, "forbidden must not keep retrying")
  assert.equal(forbidden.changes.length, 0)

  const failed = harness()
  failed.controller.observe("ses_a")
  failed.source.setStatus("error")
  failed.runNext()
  await flush()
  const warning = failed.controller.observe("ses_a")
  assert.deepEqual(warning, {
    label: "读取失败",
    shortLabel: "重试",
    icon: "harmes:team",
    tone: "warning",
    title: "Harmes 团队读取失败，点击打开面板重试",
  })
  assert.deepEqual(failed.changes, [warning])
  assert.equal(failed.scheduled.length, 0, "showing the warning must not start polling")
  assert.equal(failed.controller.state().phase, "error")

  failed.source.setStatus("none")
  failed.controller.receiveEvent(event("team_1", 21, "task.verified"))
  assert.equal(failed.scheduled.length, 1, "relevant events retry after a transient scope error")
  failed.runNext()
  await flush()
  assert.equal(failed.controller.observe("ses_a")?.label, "3人 · 2/5")
  assert.equal(failed.controller.state().phase, "ready")
})

test("indicator controller: a thrown HTTP 400 replaces cached data; reconnect restores fresh status", async () => {
  const h = harness({ teams: [summary({ objective: "旧团队目标" })] })
  h.controller.observe("ses_a")
  h.runNext()
  await flush()
  assert.match(h.controller.observe("ses_a")!.title, /旧团队目标/)

  const scope = h.source.scope
  h.source.scope = async () => { throw new Error("HTTP 400: team_1") }
  h.controller.receiveEvent(event("team_1", 11, "task.verified"))
  h.runNext()
  await flush()
  const warning = h.controller.observe("ses_a")
  assert.equal(warning?.label, "读取失败")
  assert.doesNotMatch(JSON.stringify(warning), /旧团队目标|team_1|HTTP 400|3人|2\/5/)

  h.controller.setConnected(false)
  assert.equal(h.controller.observe("ses_a"), null)
  h.source.scope = scope
  h.source.setTeams([summary({ objective: "新团队目标", verified: 4 })])
  h.controller.setConnected(true)
  assert.equal(h.scheduled.length, 1)
  h.runNext()
  await flush()
  assert.equal(h.controller.observe("ses_a")?.label, "3人 · 4/5")
  assert.match(h.controller.observe("ses_a")!.title, /新团队目标/)
})

test("indicator controller: stale or mismatched scope results never show a retry warning", async () => {
  for (const result of [
    { status: "stale" },
    { status: "ok", data: { sessionID: "ses_other", teams: [summary()] } },
  ] satisfies LoadState<PanelScopePayload>[]) {
    const h = harness()
    h.source.scope = async () => result
    h.controller.observe("ses_a")
    h.runNext()
    await flush()
    assert.equal(h.controller.observe("ses_a"), null)
    assert.deepEqual(h.changes, [])
  }
})

test("indicator controller: session switch hides the old team immediately and drops late responses", async () => {
  const h = harness()
  const teamA = summary({ teamID: "team_a", objective: "团队 A" })
  const teamB = summary({ teamID: "team_b", objective: "团队 B", members: 2, online: 2, total: 3, verified: 1 })
  const pending: Array<{ session: string; resolve: (value: LoadState<PanelScopePayload>) => void }> = []
  const source = h.source
  source.scope = () =>
    new Promise<LoadState<PanelScopePayload>>((resolve) => {
      pending.push({ session: source.sessionID(), resolve })
    })

  h.controller.observe("ses_a")
  assert.equal(h.runNext(), true)
  assert.equal(pending.length, 1)
  assert.equal(pending[0].session, "ses_a")

  // Switch before A resolves: B is shown as pending immediately, never A's data.
  assert.equal(h.controller.observe("ses_b"), null)
  assert.equal(h.runNext(), true)
  assert.equal(pending.length, 2)
  assert.equal(pending[1].session, "ses_b")
  assert.equal(h.controller.state().view, null)

  pending[0].resolve({ status: "ok", data: { sessionID: "ses_a", teams: [teamA] } })
  await flush()
  assert.equal(h.controller.observe("ses_b"), null)
  assert.equal(h.controller.state().view, null)
  assert.equal(h.changes.length, 0)

  pending[1].resolve({ status: "ok", data: { sessionID: "ses_b", teams: [teamB] } })
  await flush()
  const view = h.controller.observe("ses_b")
  assert.equal(view?.label, "2人 · 1/3")
  assert.match(view?.title ?? "", /团队 B/)
  assert.doesNotMatch(view?.title ?? "", /团队 A/)
  assert.equal(h.changes.length, 1)
})

test("indicator controller: relevant events coalesce into one scope refresh; messages/other teams are ignored", async () => {
  const h = harness()
  h.controller.observe("ses_a")
  h.runNext()
  await flush()
  assert.equal(h.source.calls.scope, 1)
  h.source.calls.scope = 0

  h.controller.receiveEvent(event("team_1", 11, "task.verified"))
  h.controller.receiveEvent(event("team_1", 12, "usage.sampled"))
  h.controller.receiveEvent(event("team_1", 13, "team.completed"))
  assert.equal(h.scheduled.length, 1, "a burst of events schedules one refresh")
  h.runNext()
  await flush()
  assert.equal(h.source.calls.scope, 1)

  h.source.calls.scope = 0
  h.controller.receiveEvent(event("team_other", 1, "task.verified"))
  h.controller.receiveEvent(event("team_1", 14, "message.sent"))
  h.controller.receiveEvent(event("team_1", 15, "task.created", { memberID: "m1", taskID: "t6" }))
  assert.equal(h.scheduled.length, 1, "unrelated team/message events do not schedule; task.created does")
  h.runNext()
  await flush()

  // Objective changes live in the pill title, so goal.updated must refresh too.
  h.source.calls.scope = 0
  h.controller.receiveEvent(event("team_1", 16, "goal.updated"))
  assert.equal(h.scheduled.length, 1, "goal.updated refreshes the title objective")
  h.runNext()
  await flush()
  assert.equal(h.source.calls.scope, 1)

  // A new team may not be in the cached scope yet: team.created/bootstrapped triggers discovery.
  h.source.calls.scope = 0
  h.controller.receiveEvent(event("team_new", 1, "team.created"))
  assert.equal(h.scheduled.length, 1)
  h.runNext()
  await flush()
  assert.equal(h.source.calls.scope, 1)
})

test("indicator controller: events during an in-flight load trigger exactly one queued refresh", async () => {
  const h = harness()
  const pending: Array<{ resolve: (value: LoadState<PanelScopePayload>) => void }> = []
  h.source.scope = () =>
    new Promise<LoadState<PanelScopePayload>>((resolve) => {
      pending.push({ resolve })
    })

  h.controller.observe("ses_a")
  h.runNext()
  await flush()
  assert.equal(pending.length, 1)

  h.controller.receiveEvent(event("team_1", 11, "task.verified"))
  h.controller.receiveEvent(event("team_1", 12, "member.offline"))
  assert.equal(h.scheduled.length, 0, "while loading, refreshes queue instead of overlapping")
  pending[0].resolve({ status: "ok", data: { sessionID: "ses_a", teams: [summary()] } })
  await flush()
  assert.equal(h.controller.observe("ses_a")?.label, "3人 · 2/5")
  assert.equal(h.scheduled.length, 1, "queued events collapse into one follow-up scope refresh")
  h.runNext()
  await flush()
  assert.equal(pending.length, 2)
  pending[1].resolve({ status: "ok", data: { sessionID: "ses_a", teams: [summary({ verified: 3 })] } })
  await flush()
  assert.equal(h.controller.observe("ses_a")?.label, "3人 · 3/5")
})

test("indicator controller: offline hides without loading; reconnect reloads once; demo ignores connection changes", async () => {
  const offline = harness({ connected: false })
  assert.equal(offline.controller.observe("ses_a"), null)
  assert.equal(offline.scheduled.length, 0)
  assert.equal(offline.controller.state().phase, "offline")
  offline.controller.setConnected(true)
  assert.equal(offline.scheduled.length, 1)
  offline.runNext()
  await flush()
  assert.equal(offline.controller.observe("ses_a")?.label, "3人 · 2/5")

  offline.controller.setConnected(false)
  assert.equal(offline.controller.observe("ses_a"), null)
  assert.equal(offline.controller.state().phase, "offline")
  offline.controller.receiveEvent(event("team_1", 1, "task.verified"))
  assert.equal(offline.scheduled.length, 0)
  offline.controller.setConnected(true)
  assert.equal(offline.scheduled.length, 1)
  offline.runNext()
  await flush()
  assert.equal(offline.controller.observe("ses_a")?.label, "3人 · 2/5")

  const demo = harness({ demo: true })
  demo.controller.observe("ses_demo")
  demo.runNext()
  await flush()
  assert.equal(demo.controller.observe("ses_demo")?.label, "演示 · 3人 · 2/5")
  demo.controller.setConnected(false)
  assert.equal(demo.controller.observe("ses_demo")?.label, "演示 · 3人 · 2/5")
})

test("indicator controller: fixture scope isolation never shows another session's team", async () => {
  const { createFixtureDataSource } = await import("../gui/model.ts")
  const { getFixture } = await import("../gui/fixtures.ts")
  const normal = getFixture("normal")!
  const foreign = getFixture("foreign")!
  const source = createFixtureDataSource([normal, foreign])
  const controller = new IndicatorController({
    source,
    demo: true,
    schedule: (run) => queueMicrotask(run),
  })

  controller.observe(normal.viewerSessionID)
  await flush()
  const normalView = controller.observe(normal.viewerSessionID)!
  assert.match(normalView.title, /构建可复用的 Markdown 解析库/)
  assert.doesNotMatch(normalView.title, /其他会话的私有团队/)
  assert.match(normalView.label, /^演示 · /)

  controller.observe(foreign.viewerSessionID)
  await flush()
  const foreignView = controller.observe(foreign.viewerSessionID)!
  assert.match(foreignView.title, /其他会话的私有团队/)
  assert.doesNotMatch(foreignView.title, /Markdown 解析库/)
})

test("indicator controller: indicator stays live and updates after a separate panel controller releases", async () => {
  const { PanelController } = await import("../gui/state/controller.ts")
  const { createFixtureDataSource } = await import("../gui/model.ts")
  const { getFixture } = await import("../gui/fixtures.ts")
  const fixture = getFixture("normal")!
  const panel = new PanelController({ source: createFixtureDataSource([fixture]), demo: true, now: () => 1_800_000_000_000 })
  await panel.openSession(fixture.viewerSessionID)

  const h = harness({ teams: [summary()], demo: true })
  assert.equal(h.controller.observe("ses_live"), null)
  assert.equal(h.runNext(), true)
  await flush()
  assert.equal(h.controller.observe("ses_live")?.label, "演示 · 3人 · 2/5")
  assert.equal(h.changes.length, 1)

  panel.release()
  assert.equal(panel.state().phase, "idle")

  h.source.calls.scope = 0
  h.source.setTeams([summary({ verified: 3 })])
  h.controller.receiveEvent(event("team_1", 2, "task.verified"))
  assert.equal(h.scheduled.length, 1)
  h.runNext()
  await flush()
  assert.equal(h.source.calls.scope, 1)
  assert.equal(h.source.calls.snapshot, 0)
  assert.equal(h.source.calls.events, 0)
  assert.equal(h.controller.observe("ses_live")?.label, "演示 · 3人 · 3/5")
  assert.equal(h.changes.length, 2, "indicator emitted a live update after panel release")
})

// ------------------------------------------------------------------ wiring

test("indicator wiring: only unavailable panel reads get a single delayed retry while connected", () => {
  const init = readFileSync(join(process.cwd(), "gui", "init.ts"), "utf8")
  const transport = init.slice(init.indexOf("const transport ="), init.indexOf("source = createRpcDataSource"))
  assert.match(transport, /const panelRead = method === "panelScope" \|\| method === "panelSnapshot" \|\| method === "panelEvents"/)
  assert.match(transport, /if \(panelRead && res\.status === 400 && res\.json\?\.type === "rpc\.unavailable"\) \{\s*await task\.wait\(1\)\s*if \(!Server\.IsLive\(\)\) return offline\s*res = await Server\.RpcAsync/)
  assert.equal((transport.match(/await Server\.RpcAsync\("harmes\.team", method, input\)/g) ?? []).length, 2)
  assert.equal((transport.match(/await task\.wait/g) ?? []).length, 1)
  assert.doesNotMatch(transport, /\b(?:for|while)\s*\(|setInterval\(/)
})

test("indicator wiring: init registers one session.header entry and one shared event/connection fan-out", () => {
  const init = readFileSync(join(process.cwd(), "gui", "init.ts"), "utf8")
  const host = readFileSync(join(process.cwd(), "gui", "host.d.ts"), "utf8")
  assert.match(init, /import \{ IndicatorController \} from "\.\/state\/indicator\.ts"/)
  assert.match(init, /ctx\.AddSlot\(\{/)
  assert.match(init, /at: "session\.header"/)
  assert.match(init, /id: "team-status"/)
  assert.match(init, /render: \(view, props\) => \{/)
  assert.match(init, /indicator\.observe\(sessionID\)/)
  assert.match(init, /ui\.pill\(\{/)
  assert.match(init, /props\.compact \? `面板 · \$\{status\.shortLabel\}` : `查看团队面板 · \$\{status\.label\}`/)
  assert.match(init, /Layout\.TogglePanel\(PANEL_ID, sessionID \? \{ sessionId: sessionID \} : undefined\)/)
  assert.doesNotMatch(init, /AddComposerPill|renderMenu:/, "the entry lives in the session header; no composer row or popover")
  // Regression: demo mode keys fixtures by demoSessionID, but opening the panel must target the
  // host session id from props.sessionId (clicking the entry did nothing when demoSessionID was used).
  const slotStart = init.indexOf("ctx.AddSlot({")
  assert.ok(slotStart > 0)
  const slot = init.slice(slotStart)
  const toggleIndex = slot.indexOf("Layout.TogglePanel(PANEL_ID,")
  assert.ok(toggleIndex > 0)
  const clickBlock = slot.slice(Math.max(0, toggleIndex - 280), toggleIndex + 120)
  const clickCode = clickBlock.replace(/\/\/.*$/gm, "")
  assert.match(clickCode, /const sessionID = props\.sessionId/)
  assert.doesNotMatch(clickCode, /demoSessionID/, "TogglePanel must never target the demo fixture session id")
  assert.match(init, /width: 360/)
  assert.equal((init.match(/Server\.OnEvent\(/g) ?? []).length, 1)
  assert.equal((init.match(/Server\.Connected\.Connect\(/g) ?? []).length, 1)
  assert.match(init, /controller\.receiveEvent\(payload\)\s*\n\s*indicator\.receiveEvent\(payload\)/)
  assert.match(init, /controller\.setConnected\(!!connected\)\s*\n\s*indicator\.setConnected\(!!connected\)/)
  assert.match(init, /onClose: \(\) => \{\s*\n\s*controller\.release\(\)/)
  assert.doesNotMatch(init, /indicator\.release\(|indicator\.dispose\(/)
  assert.match(init, /schedule: \(run\) => \{[\s\S]{0,200}?task\.defer\(run\)/)
  assert.match(init, /onChange: \(\) => \{[\s\S]{0,120}?entry\?\.Refresh\(\)/)
  assert.doesNotMatch(init, /setInterval\(|queueMicrotask\(/)
  assert.ok((init.match(/createRpcDataSource\(transport, \{ server: "local" \}\)/g) ?? []).length === 2)
  assert.ok((init.match(/createFixtureDataSource\(fixtures\)/g) ?? []).length === 2)
  assert.match(host, /type SlotName = "session\.header"/)
  assert.match(host, /interface SlotSpec<K extends SlotName = SlotName>/)
  assert.match(host, /AddSlot<K extends SlotName>\(spec: SlotSpec<K>\): Contribution/)
  assert.match(host, /interface UiPillProps/)
  assert.doesNotMatch(host, /AddComposerPill|ComposerPillSpec/)
  assert.match(host, /interface Contribution \{\s*\n\s*Withdraw\(\): void\s*\n\s*Refresh\(\): void\s*\n\}/)
})
