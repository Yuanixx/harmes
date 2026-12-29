/**
 * Render tests with a fake `ui` library (no OpenCode Desktop runtime). They exercise the same
 * views the native panel loads, across every fixture, tab and width class, and check the
 * content rules (budget overage, independent acceptance, diagnostics, terminal notice, theme
 * tokens, read-only wording, demo labelling).
 */

import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, existsSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import { join } from "node:path"
import { createFixtureDataSource } from "../gui/model.ts"
import type { PanelFixture } from "../gui/model.ts"
import { PANEL_FIXTURES, DEMO_SCENARIOS, getFixture, getScenario } from "../gui/fixtures.ts"
import { PanelController } from "../gui/state/controller.ts"
import type { TabID } from "../gui/state/controller.ts"
import type { RenderActions, RenderContext } from "../gui/views/types.ts"
import { renderPanel } from "../gui/views/panel.ts"
import { createFakeUi, createFakeView, findAll, visibleText } from "./fake-ui.ts"
import type { FakeNode } from "./fake-ui.ts"

const GUI_DIR = join(process.cwd(), "gui")
const TABS: TabID[] = ["overview", "tasks", "activity", "results"]
const WIDTHS = [340, 620, 1000]

const ALLOWED_COLOR = /^(text|bg|surface|border|icon|status|accent|avatar|markdown)(-[a-z0-9-]+)?$/

interface RenderSetup {
  controller: PanelController
  calls: string[]
  render: (width?: number, dark?: boolean) => { node: FakeNode; text: string }
}

async function setup(
  fixture: PanelFixture | PanelFixture[],
  options: { session?: string; tab?: TabID; probeTeamID?: string; initialNoticeKeys?: string[]; selectedTask?: string; budgetOpen?: boolean; showUsageSamples?: boolean; failNext?: number } = {},
): Promise<RenderSetup> {
  const fixtures = Array.isArray(fixture) ? fixture : [fixture]
  const source = createFixtureDataSource(fixtures)
  const calls: string[] = []
  const actions: RenderActions = {
    setTab: (tab) => calls.push(`setTab:${tab}`),
    cycleTab: (delta) => calls.push(`cycleTab:${delta}`),
    selectTeam: (teamID) => calls.push(`selectTeam:${teamID}`),
    selectTask: (taskID) => calls.push(`selectTask:${taskID}`),
    setTaskOwnerFilter: (owner) => calls.push(`owner:${owner}`),
    toggleTaskHintsOnly: () => calls.push("hints"),
    toggleDependencyGraph: () => calls.push("graph"),
    setActivityMember: (memberID) => calls.push(`member:${memberID}`),
    setActivityKind: (kind) => calls.push(`kind:${kind}`),
    setActivityTask: (taskID) => calls.push(`task:${taskID}`),
    toggleUsageSamples: () => calls.push("usage"),
    toggleBudget: () => calls.push("budget"),
    setBudgetOpen: (open) => calls.push(`budgetOpen:${open}`),
    dismissNotice: () => calls.push("dismiss"),
    refresh: () => calls.push("refresh"),
    goToAttention: (target) => calls.push(`attention:${target.view}:${target.id ?? ""}`),
    showTaskActivity: (taskID) => calls.push(`taskActivity:${taskID}`),
    clearActivityTask: () => calls.push("clearTask"),
    copySummary: () => calls.push("copy"),
    retry: () => calls.push("retry"),
  }
  const controller = new PanelController({
    source,
    demo: true,
    now: () => 1_800_000_000_000,
    ...(options.initialNoticeKeys ? { initialNoticeKeys: options.initialNoticeKeys } : {}),
    ...(options.probeTeamID ? { probeTeamID: options.probeTeamID } : {}),
  })
  if (options.failNext) source.failNextCalls(options.failNext)
  const session = options.session ?? fixtures[0].viewerSessionID
  await controller.openSession(session)
  if (options.tab) controller.setTab(options.tab)
  if (options.selectedTask) controller.selectTask(options.selectedTask)
  if (options.budgetOpen) controller.setBudgetOpen(true)
  if (options.showUsageSamples) controller.toggleUsageSamples()

  return {
    controller,
    calls,
    render: (width = 420, dark = false) => {
      const ctx: RenderContext = {
        ui: createFakeUi(),
        view: createFakeView({ dark }),
        width,
        height: 760,
        placement: width < 480 ? "mobile" : "side",
        requestedSessionID: controller.state().sessionID,
        state: controller.state(),
        actions,
      }
      const node = renderPanel(ctx) as unknown as FakeNode
      return { node, text: visibleText(node) }
    },
  }
}

function assertCleanText(text: string, label: string): void {
  assert.ok(text.trim().length > 0, `${label}: rendered text is empty`)
  assert.doesNotMatch(text, /\bundefined\b/, `${label}: contains "undefined"`)
  assert.doesNotMatch(text, /\bNaN\b/, `${label}: contains "NaN"`)
  assert.doesNotMatch(text, /\[object Object\]/, `${label}: contains "[object Object]"`)
  assert.doesNotMatch(text, /sk-[A-Za-z0-9]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}/, `${label}: looks like a credential`)
}

test("gui: manifest, package exports, icon and entry are wired for contract 1.23", () => {
  const toml = readFileSync(join(GUI_DIR, "plugin.toml"), "utf8")
  assert.match(toml, /^id = "harmes"$/m)
  assert.match(toml, /^version = "0\.4\.1-dev"$/m)
  assert.match(toml, /^contract = "1\.23"$/m)
  assert.match(toml, /^entry = "init\.ts"$/m)
  assert.match(toml, /^capabilities = \["server-rpc"\]$/m)
  assert.match(toml, /\[\[stores\]\]\s*\nname = "terminal-notices"\s*\nscope = "global"/)
  // The GUI id must satisfy the host's character rule; the server RPC id stays harmes.team.
  const id = /^id = "([^"]+)"$/m.exec(toml)![1]
  assert.match(id, /^[a-z][a-z0-9-]{0,63}$/)
  assert.notEqual(id, "harmes.team")
  assert.ok(existsSync(join(GUI_DIR, "init.ts")))
  assert.ok(existsSync(join(GUI_DIR, "icons", "team.svg")))
  const svg = readFileSync(join(GUI_DIR, "icons", "team.svg"), "utf8")
  assert.match(svg, /viewBox="0 0 24 24"/)
  assert.match(svg, /currentColor/)

  const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"))
  assert.equal(pkg.exports["./gui-experimental"], "./gui/plugin.toml")
  assert.equal(pkg.exports["."], "./src/entry.ts")
  assert.equal(pkg.exports["./install"], "./src/install.ts")
  assert.ok(pkg.files.includes("gui") && pkg.files.includes("src"))
  assert.match(pkg.version, /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/)
})

test("gui: every TypeScript file uses erasable syntax only (host strips types, no build step)", () => {
  const files = [
    "init.ts",
    "model.ts",
    "fixtures.ts",
    "state/controller.ts",
    "views/types.ts",
    "views/shared.ts",
    "views/budget.ts",
    "views/overview.ts",
    "views/tasks.ts",
    "views/activity.ts",
    "views/results.ts",
    "views/panel.ts",
  ]
  for (const file of files) {
    const path = join(GUI_DIR, file)
    assert.ok(existsSync(path), `missing ${file}`)
    const code = readFileSync(path, "utf8")
    assert.doesNotThrow(() => stripTypeScriptTypes(code, { mode: "strip" }), `${file} must be erasable TypeScript`)
    assert.doesNotMatch(code, /^\s*enum\s/m, `${file} must not use enum`)
    assert.doesNotMatch(code, /^\s*namespace\s/m, `${file} must not use namespace`)
  }
  // Views must not import the host UI module directly: the ui object is injected, so the same
  // views run against the fake library in tests and against @opencode/ui in the host.
  for (const file of ["views/shared.ts", "views/budget.ts", "views/overview.ts", "views/tasks.ts", "views/activity.ts", "views/results.ts", "views/panel.ts"]) {
    const code = readFileSync(join(GUI_DIR, file), "utf8")
    assert.doesNotMatch(code, /from "@opencode\/(ui|plugin)"/, `${file} must not import host modules`)
  }
})

test("gui: every fixture, tab and width renders without throwing or leaking undefined values", async () => {
  for (const fixture of PANEL_FIXTURES) {
    for (const tab of TABS) {
      const view = await setup(fixture, { tab })
      for (const width of WIDTHS) {
        for (const dark of [false, true]) {
          const { text } = view.render(width, dark)
          assertCleanText(text, `${fixture.id}/${tab}/${width}/${dark ? "dark" : "light"}`)
        }
      }
    }
  }
})

test("gui: demo mode is always labelled as fixture data, never presented as a live team", async () => {
  for (const fixture of [getFixture("normal")!, getFixture("freetier")!, getFixture("completed-unaccepted")!]) {
    const { render } = await setup(fixture)
    const { text } = render(420)
    assert.match(text, /演示数据 · 离线夹具/)
    assert.match(text, /只读/)
    assert.match(text, /未连接真实团队/)
  }
})

test("gui: free-tier scenario shows over-budget numbers, cache-read share and split totals separately", async () => {
  const { render } = await setup(getFixture("freetier")!, { tab: "overview" })
  const { text } = render(420)
  assert.match(text, /200,308 \/ 200,000 tokens/)
  assert.match(text, /100\.2%/)
  assert.match(text, /超额 308/)
  assert.match(text, /预算耗尽/)
  assert.match(text, /疑似重复任务（启发式提醒）/)
  assert.match(text, /t1 ↔ t5/)
  assert.match(text, /相似度 0\.86/)
  assert.match(text, /仅作启发式提醒：面板不会自动取消、合并或重分配任务/)
  assert.match(text, /不会自动取消、合并或重分配/)
  // Member rows are real values from the fixture (62,593 / 70,754 / 66,961).
  assert.match(text, /62,593/)
  assert.match(text, /70,754/)
  assert.match(text, /66,961/)
  assert.match(text, /离线/)

  // Footer (wide): total processed / generated / cache read / amount shown separately.
  const wide = render(1000).text
  assert.match(wide, /总处理 200,308/)
  assert.match(wide, /生成 3,821（输出 2,312 · 推理 1,509）/)
  assert.match(wide, /缓存读取 160,256（80%）/)
  assert.match(wide, /金额：未提供来源/)
})

test("gui: activity budget drawer explains overage, breakdown and missing amount source", async () => {
  const { render } = await setup(getFixture("freetier")!, { tab: "activity", budgetOpen: true })
  const { text } = render(420)
  assert.match(text, /预算用量与明细分布/)
  assert.match(text, /进度条在 100% 处填满，真实用量为 200,308 \/ 200,000/)
  assert.match(text, /用量拆分（观测增长）/)
  assert.match(text, /输入（未缓存）/)
  assert.match(text, /缓存读取/)
  assert.match(text, /占拆分 80%/)
  assert.match(text, /总处理量/)
  assert.match(text, /生成量/)
  assert.match(text, /缓存读取量/)
  assert.match(text, /未提供金额来源，不显示估算/)
  assert.match(text, /样本不足，不预估耗尽时间/)
  // No breakdown: explicit "暂无拆分", no invented numbers.
  const legacy = await setup(getFixture("legacy-minimal")!, { tab: "activity", budgetOpen: true })
  assert.match(legacy.render(620).text, /暂无拆分/)
})

test("gui: tasks view keeps four real statuses, additive hints and read-only detail", async () => {
  const { render } = await setup(getFixture("freetier")!, { tab: "tasks", selectedTask: "t1" })
  const { text } = render(1000)
  assert.match(text, /待认领/)
  assert.match(text, /进行中/)
  assert.match(text, /已完成待验证/)
  assert.match(text, /已验证/)
  assert.match(text, /负责人离线/)
  assert.match(text, /疑似重叠：t5/)
  assert.match(text, /协作锁/)
  assert.match(text, /协作提示，不假定会拦截写入/)
  // Task detail (t1 is claimed with offline owner and overlaps t5)
  assert.match(text, /疑似与 t5 重叠（启发式提醒，未自动取消、合并或重分配）/)
  assert.match(text, /面板只读：验证任务需由其他成员在会话中调用 team_verify/)
  assert.match(text, /不提供替成员验证的按钮/)
  // Wide layout adds the collapsible dependency graph; narrow/medium do not.
  assert.match(text, /依赖关系图/)
  const medium = render(620).text
  assert.doesNotMatch(medium, /依赖关系图/)
})

test("gui: results keeps team execution and independent acceptance as two separate verdicts", async () => {
  const freetier = await setup(getFixture("freetier")!, { tab: "results" })
  const freeText = freetier.render(620).text
  assert.match(freeText, /团队执行（服务端状态）/)
  assert.match(freeText, /交付物验收（独立验收）/)
  assert.match(freeText, /预算耗尽/)
  assert.match(freeText, /尚无独立验收记录/)
  assert.match(freeText, /已验证任务只表示任务计数，不换算为「目标已完成百分之几」/)
  assert.match(freeText, /资源消耗/)
  assert.match(freeText, /金额/)
  assert.match(freeText, /脱敏摘要/)
  assert.match(freeText, /历史中 team\.result_delivered 事件 1 条/)

  const accepted = await setup(getFixture("accepted-over-budget")!, { tab: "results" })
  const acceptedText = accepted.render(620).text
  assert.match(acceptedText, /预算耗尽/)
  assert.match(acceptedText, /独立验收通过 6\/6/)
  assert.match(acceptedText, /两行结论不同，分别成立/)
  assert.match(acceptedText, /通过/)
  assert.match(acceptedText, /external-verifier/)

  const completed = await setup(getFixture("completed-unaccepted")!, { tab: "results" })
  const completedText = completed.render(420).text
  assert.match(completedText, /已完成/)
  assert.match(completedText, /reward 1|reward/)
  assert.match(completedText, /尚无独立验收记录/)
  assert.match(completedText, /团队状态、reward 与成员互验都不能替代独立交付验收/)
  assert.match(completedText, /两行结论不同，分别成立/)
})

test("gui: auth failure keeps the server status and lists diagnostics separately", async () => {
  const { render } = await setup(getFixture("auth-failure")!, { tab: "overview" })
  const { text } = render(620)
  assert.match(text, /运行中/)
  assert.match(text, /疑似全员鉴权失败/)
  assert.match(text, /服务端团队状态保持为「运行中」；诊断不修改团队状态，也不自动重试/)
  assert.match(text, /恢复建议/)
  assert.match(text, /usage\.sample_failed|证据事件/)
  assert.doesNotMatch(text, /团队执行（服务端状态）[\s\S]*已失败/)
})

test("gui: duplicate terminal delivery keeps history but shows the notice banner only once", async () => {
  const first = await setup(getFixture("duplicate-terminal")!, { tab: "results" })
  const initial = first.render(420)
  assert.match(initial.text, /该提示每个团队终态只出现一次/)
  assert.match(initial.text, /团队 team_demo_duplicate · 已完成/)
  assert.match(initial.text, /历史中 team\.result_delivered 事件 3 条/)
  const key = `${getFixture("duplicate-terminal")!.teamID}:terminal:completed`
  assert.equal(first.controller.state().notice?.key, key)
  first.controller.dismissNotice()
  const afterDismiss = first.render(420).text
  assert.doesNotMatch(afterDismiss, /该提示每个团队终态只出现一次/)
  assert.match(afterDismiss, /历史中 team\.result_delivered 事件 3 条/)

  // Reopened panel (notice keys restored) stays silent; history remains.
  const reopened = await setup(getFixture("duplicate-terminal")!, {
    tab: "results",
    initialNoticeKeys: [key],
  })
  const reopenedText = reopened.render(420).text
  assert.doesNotMatch(reopenedText, /该提示每个团队终态只出现一次/)
  assert.match(reopenedText, /历史中 team\.result_delivered 事件 3 条/)

  // Activity timeline keeps all three delivery events.
  const activity = await setup(getFixture("duplicate-terminal")!, { tab: "activity" })
  const activityText = activity.render(620).text
  const matches = activityText.match(/终态结果已送达/g) ?? []
  assert.equal(matches.length, 3)
})

test("gui: out-of-order stream renders 41 and 42 once each and never 40", async () => {
  const fixture = getFixture("out-of-order")!
  const { render } = await setup(fixture, { tab: "activity" })
  const { text } = render(620)
  assert.match(text, /#41/)
  assert.match(text, /#42/)
  // "#40" appears once only, as the header's snapshot eventSeq — never as a timeline row.
  assert.equal((text.match(/#40\b/g) ?? []).length, 1)
  assert.match(text, /动态 2 \/ 2/)
})

test("gui: long list renders 100 tasks and collapses 1,000 usage samples by default", async () => {
  const fixture = getFixture("long-list")!
  const tasks = await setup(fixture, { tab: "tasks" })
  const tasksText = tasks.render(1000).text
  assert.match(tasksText, /任务 100/)
  assert.match(tasksText, /实现一个跨多个模块的超长中文任务标题/)
  assert.match(tasksText, /packages\/feature\/team-panel/)
  assert.match(tasksText, /协作锁/)

  const activity = await setup(fixture, { tab: "activity" })
  const collapsed = activity.render(620).text
  assert.match(collapsed, /已折叠 1000 条高频 usage\.sampled 采样/)
  assert.match(collapsed, /显示用量采样 \(1000\)/)
  assert.doesNotMatch(collapsed, /来源 observe|来源 mutation/)
  assert.match(collapsed, /动态 \d+ \/ 1\d{3}/)

  const expanded = await setup(fixture, { tab: "activity", showUsageSamples: true })
  const expandedText = expanded.render(620).text
  assert.match(expandedText, /用量采样/)
  assert.match(expandedText, /隐藏用量采样/)
})

test("gui: legacy minimal state renders missing data as missing (no crash, no guesses)", async () => {
  const legacy = await setup(getFixture("legacy-minimal")!, { tab: "overview" })
  const overview = legacy.render(420).text
  assert.match(overview, /无管理器会话（旧版 \/ RPC 团队）/)
  assert.match(overview, /旧版 \/ RPC 团队没有管理器会话/)

  const results = await setup(getFixture("legacy-minimal")!, { tab: "results" })
  const resultsText = results.render(420).text
  assert.match(resultsText, /无管理器会话（旧版 \/ RPC 团队），不回传终态结果/)
  assert.match(resultsText, /尚无独立验收记录/)
  assert.match(resultsText, /暂无拆分/)
})

test("gui: empty scope, forbidden team and transport errors have distinct screens", async () => {
  const scenario = getScenario("first-run")!
  const fixtures = PANEL_FIXTURES.filter((fixture) => scenario.fixtureIds.includes(fixture.id))
  const empty = await setup(fixtures, { session: scenario.viewerSessionID, probeTeamID: scenario.forbiddenTeamID })
  await new Promise((resolve) => setTimeout(resolve, 10))
  const emptyText = empty.render(420).text
  assert.match(emptyText, /当前会话没有可见的 Harmes 团队/)
  assert.match(emptyText, /不会创建团队，也不会启动模型/)
  assert.match(emptyText, /权限不足示例（另一个会话的团队）/)
  assert.match(emptyText, /neither the manager nor a member/)

  const forbiddenFixture = getFixture("forbidden")!
  const source = createFixtureDataSource([forbiddenFixture])
  const controller = new PanelController({ source, demo: true, now: () => 1_800_000_000_000 })
  await controller.openSession(forbiddenFixture.viewerSessionID ?? "ses_demo_outsider")
  await controller.loadTeam("team_demo_private")
  assert.equal(controller.state().phase, "forbidden")
  const calls: string[] = []
  const ctx: RenderContext = {
    ui: createFakeUi(),
    view: createFakeView(),
    width: 420,
    height: 760,
    placement: "side",
    requestedSessionID: controller.state().sessionID,
    state: controller.state(),
    actions: new Proxy({} as RenderActions, { get: (_target, key) => () => calls.push(String(key)) }),
  }
  const forbiddenText = visibleText(renderPanel(ctx))
  assert.match(forbiddenText, /无权查看该团队/)
  assert.match(forbiddenText, /neither the manager nor a member/)
  assert.match(forbiddenText, /不会凭团队 ID、actor 标签或前端过滤授权/)

  const failing = await setup(getFixture("normal")!, { failNext: 1 })
  const errorText = failing.render(420).text
  assert.match(errorText, /读取团队数据失败/)
  assert.match(errorText, /模拟网络错误/)
  assert.match(errorText, /重试/)
})

test("gui: keyboard shortcuts and attention targets are wired to actions", async () => {
  const freetier = await setup(getFixture("freetier")!, { tab: "overview" })
  const { node, text } = freetier.render(620)
  const root = node
  assert.deepEqual(root.props.keys, ["ArrowLeft", "ArrowRight", "1", "2", "3", "4", "Escape", "r"])
  const onKey = root.props.onKey as (event: any) => void
  onKey({ keyName: "ArrowRight" })
  onKey({ keyName: "3" })
  onKey({ keyName: "Escape" })
  onKey({ keyName: "r" })
  assert.ok(freetier.calls.includes("cycleTab:1"))
  assert.ok(freetier.calls.includes("setTab:activity"))
  assert.ok(freetier.calls.includes("dismiss"))
  assert.ok(freetier.calls.includes("refresh"))

  // Attention rows navigate to their target (budget exhausted → activity + budget drawer).
  const clickable = findAll(node, (candidate) => candidate.kind === "frame" && typeof candidate.props.label === "string" && candidate.props.label.includes("预算"))
  assert.ok(clickable.length > 0, "expected a clickable budget attention row")
  ;(clickable[0].props.onPress as () => void)()
  assert.ok(freetier.calls.some((call) => call.startsWith("attention:activity")))
  assert.match(text, /关注 高/)
})

test("gui: every colour prop is a semantic theme token (light and dark follow the host)", async () => {
  for (const fixture of [getFixture("freetier")!, getFixture("normal")!, getFixture("auth-failure")!, getFixture("accepted-over-budget")!]) {
    for (const tab of TABS) {
      const view = await setup(fixture, { tab, selectedTask: "t1", budgetOpen: true })
      for (const dark of [false, true]) {
        const { node } = view.render(1000, dark)
        const nodes = findAll(node, () => true)
        for (const candidate of nodes) {
          for (const field of ["color", "fill", "border", "hover", "press"]) {
            const value = candidate.props[field]
            if (value === undefined) continue
            assert.equal(typeof value, "string", `${fixture.id}/${tab}: ${candidate.kind}.${field} must be a token string`)
            assert.match(value as string, ALLOWED_COLOR, `${fixture.id}/${tab}: ${candidate.kind}.${field}=${value} is not a semantic token`)
            assert.doesNotMatch(value as string, /^#/, "hex colours are not allowed (must follow theme)")
          }
        }
      }
    }
  }
})

test("gui: all nine demo scenarios have fixtures that load in the controller", async () => {
  assert.equal(DEMO_SCENARIOS.length, 9)
  for (const scenario of DEMO_SCENARIOS) {
    const fixtures = PANEL_FIXTURES.filter((fixture) => scenario.fixtureIds.includes(fixture.id))
    assert.ok(fixtures.length > 0, `scenario ${scenario.id} has fixtures`)
    const controller = new PanelController({
      source: createFixtureDataSource(fixtures),
      demo: true,
      now: () => 1_800_000_000_000,
      ...(scenario.forbiddenTeamID ? { probeTeamID: scenario.forbiddenTeamID } : {}),
    })
    await controller.openSession(scenario.viewerSessionID)
    const state = controller.state()
    assert.ok(["ready", "empty"].includes(state.phase), `${scenario.id}: unexpected phase ${state.phase}`)
    if (state.phase === "ready") assert.ok(state.view, `${scenario.id}: view built`)
  }
})
