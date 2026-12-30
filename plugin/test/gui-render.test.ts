/**
 * Render tests with a fake `ui` library (no OpenCode Desktop runtime). They exercise the same
 * views the native panel loads, across every fixture, screen and width, and check the design
 * rules: natural-language default surfaces, flat (card-free) lists, drilldown details, budget
 * overage, independent acceptance, diagnostics, terminal notice, theme tokens, read-only
 * wording and demo labelling.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, existsSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import { join } from "node:path"
import { createFixtureDataSource, normalizeSnapshot } from "../gui/model.ts"
import type { PanelFixture, PanelSnapshot } from "../gui/model.ts"
import { PANEL_FIXTURES, DEMO_SCENARIOS, getFixture, getScenario } from "../gui/fixtures.ts"
import { PanelController } from "../gui/state/controller.ts"
import type { ScreenName } from "../gui/state/controller.ts"
import type { RenderActions, RenderContext } from "../gui/views/types.ts"
import { renderPanel } from "../gui/views/panel.ts"
import { createFakeUi, createFakeView, findAll, visibleText } from "./fake-ui.ts"
import type { FakeNode } from "./fake-ui.ts"

const GUI_DIR = join(process.cwd(), "gui")
const SCREENS: ScreenName[] = ["home", "member", "tasks", "activity", "acceptance", "resources", "analysis", "goal", "issues"]
const WIDTHS = [320, 360, 420, 760, 1100]

const ALLOWED_COLOR = /^(text|bg|surface|border|icon|status|accent|avatar|markdown)(-[a-z0-9-]+)?$/
const HOME_JARGON = /handoff|broadcast|reward\s*\d|已读回执|启发式|幂等|协作锁|\bt\d+\b/i

interface RenderSetup {
  controller: PanelController
  calls: string[]
  render: (width?: number, dark?: boolean) => { node: FakeNode; text: string }
}

async function setup(
  fixture: PanelFixture | PanelFixture[],
  options: {
    session?: string
    screen?: ScreenName
    member?: string
    task?: string
    probeTeamID?: string
    initialNoticeKeys?: string[]
    showUsageSamples?: boolean
    failNext?: number
  } = {},
): Promise<RenderSetup> {
  const fixtures = Array.isArray(fixture) ? fixture : [fixture]
  const source = createFixtureDataSource(fixtures)
  const calls: string[] = []
  const record = (name: string, value = "") => calls.push(value ? `${name}:${value}` : name)
  const actions: RenderActions = {
    back: () => record("back"),
    goHome: () => record("goHome"),
    selectTeam: (teamID) => record("selectTeam", teamID),
    selectTask: (taskID) => record("selectTask", taskID ?? "null"),
    closeTaskDetail: () => record("closeTaskDetail"),
    openTask: (taskID) => record("openTask", taskID),
    openTasks: () => record("openTasks"),
    openMemberTasks: (memberID) => record("openMemberTasks", memberID),
    openMember: (memberID) => record("openMember", memberID),
    openMemberActivity: (memberID) => record("openMemberActivity", memberID),
    openActivity: () => record("openActivity"),
    openActivityItem: (key) => {
      record("openActivityItem", key)
      controller.openActivityItem(key)
    },
    showTaskActivity: (taskID) => record("showTaskActivity", taskID),
    openAcceptance: () => record("openAcceptance"),
    openResources: () => record("openResources"),
    openAnalysis: () => record("openAnalysis"),
    openGoal: () => record("openGoal"),
    openIssues: () => record("openIssues"),
    toggleActivityItem: (key) => {
      record("toggleActivityItem", key)
      controller.toggleActivityItem(key)
    },
    setTaskOwnerFilter: (owner) => record("owner", owner),
    setTaskStatusFilter: (status) => record("status", status),
    toggleTaskHintsOnly: () => record("hints"),
    clearTaskFilters: () => record("clearTaskFilters"),
    toggleDependencyGraph: () => {
      record("graph")
      controller.toggleDependencyGraph()
    },
    toggleObjective: () => {
      record("toggleObjective")
      controller.toggleObjective()
    },
    setActivityMember: (memberID) => record("member", memberID),
    setActivityKind: (kind) => record("kind", kind),
    setActivityTask: (taskID) => record("task", taskID ?? "null"),
    clearActivityFilters: () => record("clearActivityFilters"),
    toggleUsageSamples: () => record("usage"),
    dismissNotice: () => {
      record("dismiss")
      controller.dismissNotice()
    },
    refresh: () => record("refresh"),
    goToAttention: (target) => record("attention", `${target.screen}:${target.id ?? ""}`),
    copySummary: () => record("copy"),
    retry: () => record("retry"),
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
  if (options.showUsageSamples) controller.toggleUsageSamples()
  if (options.screen && controller.state().phase === "ready") {
    switch (options.screen) {
      case "member":
        controller.openMember(options.member ?? controller.state().snapshot?.members[0]?.id ?? "A")
        break
      case "tasks":
        if (options.task) controller.openTask(options.task)
        else controller.openTasks()
        break
      case "activity":
        controller.openActivity()
        break
      case "acceptance":
        controller.openAcceptance()
        break
      case "resources":
        controller.openResources()
        break
      case "analysis":
        controller.openAnalysis()
        break
      case "goal":
        controller.openGoal()
        break
      case "issues":
        controller.openIssues()
        break
      default:
        break
    }
  }

  return {
    controller,
    calls,
    render: (width = 420, dark = false) => {
      const ui: RenderContext["ui"] = createFakeUi()
      const collapsible = ui.collapsible
      ui.collapsible = (props, children) => {
        assert.ok(!("children" in props), "collapsible children must be passed as the second argument")
        return collapsible(props, props.open ? children : [])
      }
      const ctx: RenderContext = {
        ui,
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

function collectColors(node: any, out: string[] = []): string[] {
  if (!node || typeof node !== "object") return out
  if (Array.isArray(node)) {
    for (const child of node) collectColors(child, out)
    return out
  }
  const props = node.props ?? {}
  for (const key of ["color", "fill", "border", "hover", "press"]) {
    const value = props[key]
    if (typeof value === "string") out.push(value)
  }
  if (Array.isArray(node.children)) for (const child of node.children) collectColors(child, out)
  return out
}

function assertFlatScreen(node: FakeNode, label: string, allowedFills: string[] = ["bg-base", "bg-weak"]): void {
  const cards = findAll(node, (candidate) => {
    if (candidate.kind !== "frame") return false
    const props = candidate.props ?? {}
    if (props.border) return true
    if (typeof props.fill === "string" && !allowedFills.includes(props.fill)) return true
    return false
  })
  assert.equal(cards.length, 0, `${label}: expected flat rows/dividers without card fills or borders`)
}

function click(node: FakeNode, predicate: (candidate: FakeNode) => boolean): boolean {
  const target = findAll(node, (candidate) => typeof candidate.props.onPress === "function" && predicate(candidate))[0]
  if (!target) return false
  ;(target.props.onPress as () => void)()
  return true
}

function clickText(node: FakeNode, text: string): boolean {
  return click(node, (candidate) => {
    const label = typeof candidate.props.label === "string" ? candidate.props.label : ""
    const ownText = typeof candidate.props.text === "string" ? candidate.props.text : ""
    const content = candidate.children
      ?.map((child: any) => (typeof child?.props?.content === "string" ? child.props.content : ""))
      .join(" ") ?? ""
    return label.includes(text) || ownText.includes(text) || content.includes(text)
  })
}

/** Check the visible row and its single keyboard target, independently of its accessible name. */
function actionRow(node: FakeNode, content: string): FakeNode {
  const rows = findAll(node, (item) => typeof item.props.onPress === "function" && visibleText(item).includes(content))
  assert.equal(rows.length, 1, `expected one press target for ${content}`)
  const [row] = rows
  assert.equal(row.props.w, "full", content)
  assert.equal(row.props.role, "button", content)
  assert.equal(row.props.focusable, true, content)
  assert.ok(row.props.label, content)
  assert.equal(findAll(row.children, (item) => typeof item.props.onPress === "function").length, 0, content)
  return row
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
    "activity-context.ts",
    "model.ts",
    "scope.ts",
    "fixtures.ts",
    "state/controller.ts",
    "state/indicator.ts",
    "views/types.ts",
    "views/shared.ts",
    "views/add-task.ts",
    "views/budget.ts",
    "views/home.ts",
    "views/member.ts",
    "views/tasks.ts",
    "views/activity.ts",
    "views/acceptance.ts",
    "views/resources.ts",
    "views/analysis.ts",
    "views/team-info.ts",
    "views/issues.ts",
    "views/panel.ts",
  ]
  for (const file of files) {
    const path = join(GUI_DIR, file)
    assert.ok(existsSync(path), `missing ${file}`)
    const code = readFileSync(path, "utf8")
    assert.doesNotThrow(() => stripTypeScriptTypes(code, { mode: "strip" }), `${file} must be erasable TypeScript`)
    assert.doesNotMatch(code, /^\s*enum\s/m, `${file} must not use enum`)
    assert.doesNotMatch(code, /^\s*namespace\s/m, `${file} must not use namespace`)
    assert.doesNotMatch(code, /^\s*import\s+[\w$]+\s+from\s+["']\./m, `${file} must not use default relative imports`)
  }
  assert.ok(!existsSync(join(GUI_DIR, "views", "overview.ts")), "old tab overview view was replaced by home.ts")
  assert.ok(!existsSync(join(GUI_DIR, "views", "results.ts")), "old results tab view was split into drilldown screens")
})

test("gui: every fixture renders every screen at every width without cards, errors or non-semantic colours", async () => {
  for (const fixture of PANEL_FIXTURES) {
    for (const screen of SCREENS) {
      const setupResult = await setup(fixture, { screen })
      for (const width of WIDTHS) {
        for (const dark of [false, true]) {
          if (screen !== "home" && screen !== "activity" && screen !== "member" && dark) continue
          const { node, text } = setupResult.render(width, dark)
          const label = `${fixture.id}/${screen}/${width}/${dark ? "dark" : "light"}`
          assertCleanText(text, label)
          if (fixture.demo) assert.match(text, /演示数据 · 离线夹具/, `${label}: demo data must stay labelled`)
          for (const color of collectColors(node)) {
            assert.match(color, ALLOWED_COLOR, `${label}: non-token colour "${color}"`)
          }
          const tabs = findAll(node, (candidate) => candidate.kind === "tabs")
          assert.equal(tabs.length, 0, `${label}: top tabs must be gone`)
          if (screen === "home") assertFlatScreen(node, label)
          if (screen === "member") assertFlatScreen(node, label)
        }
      }
    }
  }
})

test("gui: running home matches the simplified design (goal, progress, flat members, natural recent activity, footer)", async () => {
  const home = await setup(getFixture("normal")!, { screen: "home" })
  const { node, text } = home.render(360)
  assert.match(text, /Harmes/)
  assert.match(text, /构建可复用的 Markdown/)
  assert.match(text, /3 名成员 · 正在运行 · 只读/)
  assert.match(text, /任务进度\n已提交 2\/5　已互验 1\/5/)
  assert.match(text, /成员/)
  assert.match(text, /Agent A/)
  assert.match(text, /正在实现解析器 src\/parser\.py/)
  assert.match(text, /Agent B\n正在编写解析器测试 tests\/test_parser\.py/)
  assert.match(text, /等待任务/)
  assert.match(text, /最近活动/)
  assert.match(text, /Agent B 交接给 Agent C/)
  assert.match(text, /Agent A 通知 Agent B、Agent C/)
  assert.match(text, /查看全部活动/)
  assert.match(text, /团队信息/)
  assert.match(text, /任务 1\/5/)
  assert.match(text, /84k tokens · 42%/)
  assert.doesNotMatch(text, HOME_JARGON, "default home must hide internal jargon and task ids")
  assert.doesNotMatch(text, /概览|动态\n结果|结果页/)
  assert.ok(findAll(node, (candidate) => candidate.kind === "progressBar").length >= 1)

  // Member row opens member detail; "查看全部活动" opens the full activity screen.
  assert.equal(clickText(node, "Agent A"), true)
  assert.ok(home.calls.includes("openMember:A"))
  assert.equal(clickText(node, "查看全部活动"), true)
  assert.ok(home.calls.includes("openActivity"))
  assert.equal(clickText(node, "任务进度"), true)
  assert.equal(clickText(node, "任务 1/5"), true)
  assert.equal(home.calls.filter((call) => call === "openTasks").length, 2)
  assert.equal(clickText(node, "84k tokens"), true)
  assert.ok(home.calls.includes("openResources"))
  assert.equal(clickText(node, "运行分析"), true)
  assert.ok(home.calls.includes("openAnalysis"))
})

test("gui: member detail shows status, task, files, collaboration and usage, with task back-links", async () => {
  const member = await setup(getFixture("normal")!, { screen: "member", member: "A" })
  const { node, text } = member.render(360)
  assert.match(text, /^Agent A\n/)
  assert.match(text, /正在工作/)
  assert.match(text, /当前任务/)
  assert.match(text, /实现解析器 src\/parser\.py/)
  assert.match(text, /工作文件\nsrc\/parser\.py/)
  assert.match(text, /协作记录/)
  assert.match(text, /→/)
  assert.match(text, /Agent B、Agent C/)
  assert.match(text, /总处理量\n29,500/)
  assert.match(text, /缓存读取\n20,000/)
  assert.match(text, /占团队用量 42\.9%/)
  assert.match(text, /查看相关任务/)
  assert.doesNotMatch(text, /打开 Agent 会话/, "session jump is not verified in the host and is intentionally not shown")
  assertFlatScreen(member.render(360).node, "member")

  assert.equal(clickText(node, "查看相关任务"), true)
  assert.ok(member.calls.includes("openMemberTasks:A"))
  assert.equal(clickText(node, "查看全部协作记录"), true)
  assert.ok(member.calls.includes("openMemberActivity:A"))
  assert.equal(clickText(node, "实现解析器 src/parser.py"), true)
  assert.ok(member.calls.includes("openTask:t1"))
})

test("gui: task list is flat and natural; task detail keeps raw ids, overlap diagnostics and read-only notes", async () => {
  const list = await setup(getFixture("normal")!, { screen: "tasks" })
  const rendered = list.render(360)
  assert.match(rendered.text, /全部 5/)
  assert.match(rendered.text, /有提示 1/)
  assert.match(rendered.text, /独立验收：CLI 往返与错误输入/)
  assert.match(rendered.text, /等待前置任务/)
  assert.match(rendered.text, /前置依赖 5/)
  assert.match(rendered.text, /工作文件占用/)
  assert.match(rendered.text, /src\/parser\.py/)
  assert.match(rendered.text, /仅作协作提示；面板不假定会拦截写入/)
  assert.doesNotMatch(rendered.text, /任务编号/, "task ids stay out of the default list")
  assert.doesNotMatch(rendered.text, /\bt\d\b/, "task ids stay out of the default list")
  assertFlatScreen(rendered.node, "tasks list")

  // Filter-excluded selected task stays visible with a restore path.
  list.controller.openTask("t1")
  list.controller.setTaskOwnerFilter("B")
  const excluded = list.render(360)
  assert.match(excluded.text, /当前筛选未显示该任务/)
  assert.match(excluded.text, /清除筛选/)
  assert.match(excluded.text, /实现解析器 src\/parser\.py/)
  assert.equal(clickText(excluded.node, "清除筛选"), true)
  assert.ok(list.calls.includes("clearTaskFilters"))

  // Overlap detail: advisory wording and technical labels live in the detail screen.
  const overlap = await setup(getFixture("freetier")!, { screen: "tasks", task: "t1" })
  const detail = overlap.render(420)
  assert.match(detail.text, /实现 harmes-todo CLI/)
  assert.match(detail.text, /任务编号 t1/)
  assert.match(detail.text, /可能与「.*」重复（t5）/)
  assert.match(detail.text, /相似度 0\.86（启发式评分，不是概率）/)
  assert.match(detail.text, /仅作协作提醒，不会自动取消、合并或重新分配任务/)
  assert.match(detail.text, /查看对方/)
  assert.match(detail.text, /查看相关动态/)
  assert.match(detail.text, /仅作协作提示，面板不假定会拦截写入/)
  assert.match(detail.text, /team_verify/)
  assert.doesNotMatch(detail.text, /扣减|自动重分配|已合并/)
  assert.equal(clickText(detail.node, "查看对方"), true)
  assert.ok(overlap.calls.includes("openTask:t5"))
  assert.equal(clickText(detail.node, "查看相关动态"), true)
  assert.ok(overlap.calls.includes("showTaskActivity:t1"))

  // Wide layout shows list + detail side by side; narrow replaces list with detail.
  const wide = overlap.render(1100)
  assert.match(wide.text, /全部 5/)
  assert.match(wide.text, /任务编号 t1/)
})

test("gui: expanding task dependencies shows navigable prerequisite relationships", async () => {
  const list = await setup(getFixture("normal")!, { screen: "tasks" })
  const graph = () =>
    findAll(list.render(360).node, (node) => node.kind === "collapsible" && node.props.title === "前置依赖 5")[0]
  const closed = graph()
  assert.ok(closed)
  assert.equal(closed.props.open, false)
  assert.equal(visibleText(closed), "前置依赖 5")
  closed.props.onToggle({ kind: "press" })

  const expanded = graph()
  assert.ok(expanded)
  assert.equal(expanded.props.open, true)
  const rows = findAll(expanded.children, (node) => node.props.label?.startsWith("依赖 "))
  assert.equal(rows.length, 5)
  const text = visibleText(expanded.children)
  assert.match(text, /确定输入格式与边界 → 实现解析器 src\/parser\.py\n已满足 · /)
  assert.match(text, /实现解析器 src\/parser\.py → 独立验收：CLI 往返与错误输入\n尚未满足 · /)
  assert.equal(clickText(expanded, "依赖 t1 → t3"), true)
  assert.deepEqual(list.calls, ["graph", "openTask:t3"])
})

test("gui: terminal home shows verdicts, conclusion sentence, key numbers and remaining drilldowns; notice is dismissible once", async () => {
  const terminal = await setup(getFixture("freetier")!, { screen: "home" })
  const { node, text } = terminal.render(360)
  assert.match(text, /开发 Python 待办事项管理工具/)
  assert.match(text, /3 名成员 · 已结束 · 用时 19\.9 秒 · 只读\n关闭/)
  assert.match(text, /交付验收\n尚无记录\n团队执行\n预算耗尽/)
  assert.match(text, /预算耗尽时，仍有 5 项任务未完成互验。/)
  assert.match(text, /任务进度\n已提交 0\/5　已互验 0\/5/)
  assert.match(text, /—\n实现 harmes-todo\/todo\.py 与 README\.md\n未认领/)
  assert.match(text, /Token 预算\n含缓存读取\n200,308\n\/ 200,000\n超出 0\.2%/)
  assert.match(text, /预算内 200,000\n超出 308/)
  assert.match(text, /用量明细\n缓存读取占 80%/)
  assert.match(text, /验收证据\n0 条记录/)
  assert.match(text, /协作记录\n1 \/ 200 条消息/)
  assert.doesNotMatch(text, HOME_JARGON, "terminal home must hide reward and internal jargon")
  assert.equal(findAll(node, (candidate) => candidate.props.role === "alert").length, 1)
  assertFlatScreen(node, "terminal home")

  assert.equal(clickText(node, "查看全部 5 项任务"), true)
  assert.equal(clickText(node, "用量明细"), true)
  assert.equal(clickText(node, "验收证据"), true)
  assert.equal(clickText(node, "协作记录"), true)
  assert.equal(clickText(node, "运行分析"), true)
  assert.equal(clickText(node, "团队信息"), true)
  assert.equal(clickText(node, "复制摘要"), true)
  assert.deepEqual(terminal.calls, ["openTasks", "openResources", "openAcceptance", "openActivity", "openAnalysis", "openGoal", "copy"])

  // Dismissing the slim notice keeps the terminal status visible; re-render has no alert.
  assert.equal(clickText(node, "关闭结束提示"), true)
  assert.ok(terminal.calls.includes("dismiss"))
  const after = terminal.render(360)
  assert.equal(clickText(after.node, "关闭结束提示"), false)
  assert.match(after.text, /3 名成员 · 已结束 · 用时 19\.9 秒 · 只读/)
  assert.match(after.text, /团队执行\n预算耗尽/)
  assert.equal(findAll(after.node, (candidate) => candidate.props.role === "alert").length, 0)
})

test("gui: independent acceptance verdicts stay separate and never inferred; acceptance detail explains the outcome", async () => {
  const accepted = await setup(getFixture("accepted-over-budget")!, { screen: "home" })
  const acceptedHome = accepted.render(360)
  assert.match(acceptedHome.text, /交付验收\n通过\n团队执行\n预算耗尽/)
  assert.match(acceptedHome.text, /验收证据\n6 条记录/)
  assert.match(acceptedHome.text, /180,500\n\/ 180,000\n超出 0\.3%/)
  assert.match(acceptedHome.text, /全部任务已互验，团队因预算耗尽结束。/)
  assert.match(acceptedHome.text, /已提交 3\/3　已互验 3\/3/)
  assert.doesNotMatch(acceptedHome.text, /两行结论不同/)
  assertFlatScreen(acceptedHome.node, "accepted terminal home")

  accepted.controller.openAcceptance()
  const acceptance = accepted.render(360)
  assert.match(acceptance.text, /交付验收/)
  assert.match(acceptance.text, /交付物已通过独立验收；团队因预算耗尽结束。/)
  assert.doesNotMatch(acceptance.text, /两行结论不同/)
  assert.match(acceptance.text, /记录数量\n6 条/)
  assert.match(acceptance.text, /通过\n6/)
  assert.match(acceptance.text, /来源\nexternal-verifier/)
  assert.match(acceptance.text, /用例 1：add\/list 往返通过/)
  assert.match(acceptance.text, /证据：verifier\.log#L1-L12/)
  assert.match(acceptance.text, /独立验收记录来自外部验收器；与团队执行结论分开展示，二者可以不同。/)
  assertFlatScreen(acceptance.node, "acceptance")

  const unaccepted = await setup(getFixture("completed-unaccepted")!, { screen: "home" })
  const unacceptedHome = unaccepted.render(360)
  assert.match(unacceptedHome.text, /团队执行\n已完成/)
  assert.match(unacceptedHome.text, /交付验收\n尚无记录/)
  assert.match(unacceptedHome.text, /验收证据\n0 条记录/)
  assert.match(unacceptedHome.text, /团队互验不能替代独立验收。/)
  assert.doesNotMatch(unacceptedHome.text, /两行结论不同/)
  assert.doesNotMatch(unacceptedHome.text, /独立验收通过/)

  unaccepted.controller.openAcceptance()
  const none = unaccepted.render(360)
  assert.match(none.text, /尚无独立验收记录/)
  assert.match(none.text, /记录数量\n0 条/)
  assert.match(none.text, /暂无验收记录/)
  assert.match(none.text, /团队状态与成员互验都不能替代独立交付验收/)
  assert.doesNotMatch(none.text, /独立验收通过/)

  const freetier = await setup(getFixture("freetier")!, { screen: "acceptance" })
  assert.match(freetier.render(360).text, /尚无独立验收记录/)
})

function inlineFixture(baseFixture: PanelFixture, patch: Partial<PanelSnapshot>): PanelFixture {
  const snapshot = normalizeSnapshot({ ...baseFixture.snapshot, ...patch }, baseFixture.teamID)
  return { ...baseFixture, snapshot, events: baseFixture.events }
}

test("gui: merged-progress terminal home: metrics, conclusion, truncated objective, toggle and copy summary", async () => {
  const merged = await setup(getFixture("merged-progress")!, { screen: "home" })
  const home = merged.render(360)
  assert.match(home.text, /2 名成员 · 已结束 · 用时 27\.6 秒 · 只读/)
  assert.match(home.text, /交付验收\n通过\n团队执行\n预算耗尽/)
  assert.match(home.text, /预算耗尽时，仍有 2 项任务未完成互验。/)
  assert.match(home.text, /任务进度\n已提交 2\/2　已互验 0\/2/)
  assert.match(home.text, /A\n确定排程约束与交付物清单\n未互验/)
  assert.match(home.text, /B\n编排五场报告的顺序与相互依赖\n未互验/)
  assert.match(home.text, /已合并 2 项\n不计入进度/)
  assert.doesNotMatch(home.text, /重复：|已撤销/)
  assert.equal(clickText(home.node, "A，确定排程约束与交付物清单，未互验"), true)
  assert.equal(clickText(home.node, "B，编排五场报告的顺序与相互依赖，未互验"), true)
  assert.equal(clickText(home.node, "已合并 2 项"), true)
  assert.deepEqual(merged.calls, ["openTask:t1", "openTask:t2", "openTasks"])
  assert.match(home.text, /验收证据\n1 条记录/)
  assert.match(home.text, /Token 预算\n含缓存读取\n214,130\n\/ 200,000\n超出 7\.1%/)
  assert.match(home.text, /预算内 200,000\n超出 14,130/)
  assert.match(home.text, /用量明细\n缓存读取占 78\.5%/)

  // Objective is truncated behind the toggle button; the full text is hidden until expanded.
  assert.match(home.text, /双人协作解一道封闭排程题\n展开/)
  assert.doesNotMatch(home.text, /五场报告各一次，占满第 1 至 5 场/)
  assert.equal(merged.controller.state().objectiveExpanded, false)

  assert.equal(clickText(home.node, "展开完整目标"), true)
  assert.ok(merged.calls.includes("toggleObjective"))
  assert.equal(merged.controller.state().objectiveExpanded, true)
  const expanded = merged.render(360)
  assert.match(expanded.text, /双人协作解一道封闭排程题\n收起/)
  assert.match(expanded.text, /双人协作解一道封闭排程题，交付写在 Harmes 任务摘要和证据中。A、B、C、D、E 五场报告各一次，占满第 1 至 5 场。/)

  assert.equal(clickText(expanded.node, "收起完整目标"), true)
  assert.equal(merged.controller.state().objectiveExpanded, false)
  const collapsed = merged.render(360)
  assert.match(collapsed.text, /双人协作解一道封闭排程题\n展开/)
  assert.doesNotMatch(collapsed.text, /五场报告各一次，占满第 1 至 5 场/)

  assert.equal(clickText(merged.render(360).node, "复制摘要"), true)
  assert.ok(merged.calls.includes("copy"))
})

test("gui: merged-progress tasks: active-only columns, closed section with merge chain and operators", async () => {
  const merged = await setup(getFixture("merged-progress")!, { screen: "tasks" })
  const list = merged.render(360)
  assert.match(list.text, /全部 2 · 已提交 2\/2 · 已验证 0\/2/)
  assert.match(list.text, /已合并\/已撤销 2/)
  assert.match(list.text, /不计入进度/)
  // t3 merges into t1; t4 merges into t3 (chain t4 → t3 → t1).
  assert.match(list.text, /→ 确定排程约束与交付物清单/)
  assert.match(list.text, /→ 重复：确定排程约束与交付物清单/)
  assert.match(list.text, /操作者 Agent A/)
  assert.match(list.text, /操作者 Agent B/)

  // Cancelled task detail shows the merge/revoke record.
  merged.controller.openTask("t3")
  const detail = merged.render(360)
  assert.match(detail.text, /合并\/撤销记录/)
  assert.match(detail.text, /操作者\nAgent A/)
  assert.match(detail.text, /合并目标/)
  assert.match(detail.text, /确定排程约束与交付物清单/)
})

test("gui: task list header shows submitted and verified counts on ordinary fixtures", async () => {
  const normal = await setup(getFixture("normal")!, { screen: "tasks" })
  assert.match(normal.render(360).text, /全部 5 · 已提交 2\/5 · 已验证 1\/5/)
  const freetier = await setup(getFixture("freetier")!, { screen: "tasks" })
  assert.match(freetier.render(360).text, /全部 5 · 已提交 0\/5 · 已验证 0\/5/)
})

test("gui: finalizing home renders the settlement checklist with live settlement wording", async () => {
  const base = getFixture("normal")!
  const fixture = inlineFixture(base, {
    status: "finalizing",
    settlement: {
      startedAt: 1_798_559_480_000,
      baseReason: "all active tasks verified",
      executionStopped: false,
      usageConfirmed: false,
      assurance: "best_effort",
    },
  })
  const finalizing = await setup(fixture, { screen: "home" })
  const home = finalizing.render(360)
  assert.match(home.text, /正在结算/)
  assert.match(home.text, /结算清单/)
  assert.match(home.text, /仍有成员在执行，等待停止/)
  assert.match(home.text, /正在核对最终用量/)
  assert.match(home.text, /结算确认：尽力确认（无宿主权威信号）/)
  assert.match(home.text, /结束原因：全部有效任务已通过验证/)
  assert.match(home.text, /开始结算：/)
  // Non-terminal: no conclusion sentence yet.
  assert.equal(finalizing.controller.state().view!.result.conclusion, null)

  assert.equal(finalizing.controller.state().objectiveExpanded, false)
  finalizing.controller.toggleObjective()
  assert.equal(finalizing.controller.state().objectiveExpanded, true)
  finalizing.controller.toggleObjective()
  assert.equal(finalizing.controller.state().objectiveExpanded, false)
})

test("gui: failed terminal home renders the failure status and conclusion without errors", async () => {
  const base = getFixture("normal")!
  const fixture = inlineFixture(base, { status: "failed", reason: "runtime interrupted" })
  const failed = await setup(fixture, { screen: "home" })
  const home = failed.render(360)
  assert.match(home.text, /交付验收\n尚无记录\n团队执行\n执行失败/)
  assert.match(home.text, /团队结束时，仍有 4 项任务未完成互验。/)
  assert.match(home.text, /84,000\n\/ 200,000\n42%/)
  assert.doesNotMatch(home.text, /超出|预算耗尽/)
  assert.doesNotMatch(home.text, /两行结论不同/)
  failed.controller.openAcceptance()
  assert.match(failed.render(360).text, /尚无独立验收记录；团队执行失败（runtime interrupted）。/)
})

test("gui: acceptance screen shows the terminal conclusion, falling back to the old copy while active", async () => {
  const accepted = await setup(getFixture("accepted-over-budget")!, { screen: "acceptance" })
  assert.match(accepted.render(360).text, /交付物已通过独立验收；团队因预算耗尽结束。/)

  const running = await setup(getFixture("normal")!, { screen: "acceptance" })
  const fallback = running.render(360)
  assert.equal(running.controller.state().view!.result.conclusion, null)
  assert.match(fallback.text, /尚无独立验收记录/)
  assert.doesNotMatch(fallback.text, /两行结论不同/)
})

test("gui: resources screen keeps split totals, overage, missing cost and per-member links", async () => {
  const resources = await setup(getFixture("freetier")!, { screen: "resources" })
  const { node, text } = resources.render(360)
  assert.match(text, /200,308 \/ 200,000 tokens/)
  assert.match(text, /100\.2%/)
  assert.match(text, /超额 308/)
  assert.match(text, /进度条在 100% 处填满，真实用量为 200,308 \/ 200,000（100\.2%），超额 308。/)
  assert.match(text, /Token 预算已耗尽/)
  assert.match(text, /用量拆分（观测增长）/)
  for (const label of ["输入（未缓存）", "输出", "推理", "缓存读取", "缓存写入"]) assert.match(text, new RegExp(label))
  assert.match(text, /总处理量\n200,308 tokens/)
  assert.match(text, /生成量\n3,821（输出 2,312 · 推理 1,509）/)
  assert.match(text, /缓存读取量\n160,256（占拆分 80%）/)
  assert.match(text, /未提供金额来源，不显示估算/)
  assert.match(text, /样本不足，不预估耗尽时间/)
  assert.match(text, /消息记录\n1 条/)
  assert.match(text, /成员用量/)
  assert.match(text, /Agent B/)
  assert.equal(clickText(node, "查看 Agent A 的用量详情"), true)
  assert.ok(resources.calls.includes("openMember:A"))

  const legacy = await setup(getFixture("legacy-minimal")!, { screen: "resources" })
  const legacyText = legacy.render(360).text
  assert.match(legacyText, /暂无拆分/)
  assert.match(legacyText, /宿主未提供 token 分量明细/)
  assert.match(legacyText, /未提供金额来源，不显示估算/)
})

test("gui: independent caps show each member's charge and keep the gross team total separate", async () => {
  const base = getFixture("normal")!
  const snapshot = normalizeSnapshot(base.snapshot)
  const budget = { ...snapshot.budget, memberTokenBudget: 20_000, tokenBudget: 20_000, memberTokensUsed: 9_500 }
  const fixture = { ...base, snapshot: { ...snapshot, budget } }
  for (const screen of ["home", "resources", "analysis"] as const) {
    const view = await setup(fixture, { screen })
    const { text } = view.render(320)
    assert.match(text, /全队总量（含缓存读取）84,000 tokens/)
    for (const usage of ["9,500", "8,200", "4,000"]) assert.ok(text.includes(`新用量 ${usage} / 20,000`))
    assert.doesNotMatch(text, /84,000 \/ 20,000|超额 64,000/)
    assert.match(text, /47\.5%/)
  }
  const member = await setup(fixture, { screen: "member", member: "A" })
  assert.match(member.render(360).text, /新用量 9,500 \/ 20,000（不计缓存读取）/)
  const closed = await setup({ ...fixture, snapshot: { ...fixture.snapshot, status: "completed" } })
  const text = closed.render(360).text
  assert.match(text, /单人最高新用量 \/ 每人上限\n不计缓存读取\n9,500\n\/ 20,000\n47\.5%/)
  assert.match(text, /全队总量（含缓存读取）84,000 tokens/)
})

test("gui: analysis screen shows totals, members, phases, metrics, event coverage and unavailable labels (flat, 360px)", async () => {
  const analysis = await setup(getFixture("freetier")!, { screen: "analysis" })
  const { node, text } = analysis.render(360)
  assert.match(text, /运行分析/)
  assert.match(text, /事件 26 条 · 用量采样 3 次 · 已结束/)
  assert.match(text, /总量\n总消耗\n200,308 \/ 200,000 tokens · 100\.2%/)
  assert.doesNotMatch(text, /迟到消耗|累计消耗/)
  assert.match(text, /缓存读取\n160,256（占分项 80%）/)
  assert.match(text, /模型输出\n3,821（输出 2,312 · 推理 1,509）/)
  for (const label of ["输入（未缓存）", "输出", "推理", "缓存读取", "缓存写入"]) assert.match(text, new RegExp(label))
  assert.match(text, /按成员汇总\nAgent B\n70,754 · 35\.3%/)
  assert.match(text, /Agent C\n66,961 · 33\.4%/)
  assert.match(text, /Agent A\n62,593 · 31\.2%/)
  assert.match(text, /成员模型不可获得/)
  assert.doesNotMatch(text, /deepseek-v4\.1-flash-free/, "the manager model is not evidence of a member's model")
  assert.match(text, /执行阶段\n边界取真实事件时间点/)
  for (const label of ["理解目标与环境检查", "文件阅读与代码探索", "代码实现", "测试与修复", "交叉验证"]) {
    assert.match(text, new RegExp(label))
  }
  assert.match(text, /创建团队 → 首次代码修改\n估算\n消耗 0 tokens · 用时 9s · 10 个事件/)
  assert.match(text, /全队首次提交 → 随后首次验证（可能跨任务）\n不可获得\n事件中没有任务完成提交/)
  assert.doesNotMatch(text, /按任务查看互验等待/)
  assert.doesNotMatch(text, /不可获得\n不可获得/)
  assert.match(text, /预算耗尽前最后几步/)
  assert.match(text, /预算耗尽于/)
  assert.match(text, /这 5 步共消耗 197,600 tokens/)
  assert.match(text, /重复操作记录/)
  assert.match(text, /重复读取同一文件\n不可获得/)
  assert.match(text, /重复获取团队状态\n不可获得/)
  assert.match(text, /重复执行相同测试\n不可获得/)
  assert.match(text, /采集建议：/)
  assert.match(text, /协作事件覆盖\n采样合计\n197,600 tokens/)
  assert.match(text, /有协作事件\n63,100 tokens（占采样 31\.9%）/)
  assert.match(text, /未见协作事件\n134,500 tokens（2 个窗口）/)
  assert.match(text, /账本未覆盖\n2,708 tokens/)
  assert.doesNotMatch(text, /有效工作|无有效产出|无效重复|潜在浪费|上限估计|65,808 tokens/)
  assert.match(text, /口径与不可获得清单/)
  assert.match(text, /不可获得 \d+ 项/)
  assert.match(text, /本页只读：不调用模型、不修改团队状态/)
  assertFlatScreen(node, "analysis")
  assertCleanText(text, "analysis/freetier/360")
  assert.equal(clickText(node, "返回"), true)
  assert.ok(analysis.calls.includes("back"))

  // Legacy / missing data: every gap is visibly marked rather than invented.
  const legacy = await setup(getFixture("legacy-minimal")!, { screen: "analysis" })
  const legacyText = legacy.render(360).text
  assert.match(legacyText, /总量\n总消耗\n0 \/ 1,000 tokens · 0%/)
  assert.match(legacyText, /不可获得：快照没有团队用量五项拆分/)
  assert.match(legacyText, /阶段未观测/)
  assert.match(legacyText, /无法划分该阶段/)
  assert.match(legacyText, /协作事件覆盖\n不可获得/)
  assert.doesNotMatch(legacyText, /占采样|不可获得\n不可获得\n/)
  assert.match(legacyText, /不可获得 \d+ 项/)
  assert.match(legacyText, /不适用/)
  assertFlatScreen(legacy.render(360).node, "analysis/legacy")

  // Running team: still readable before any terminal state.
  const running = await setup(getFixture("normal")!, { screen: "analysis" })
  const runningText = running.render(360).text
  assert.match(runningText, /事件 21 条 · 用量采样 2 次 · 运行中/)
  assert.match(runningText, /按任务查看互验等待\n提交者 → 验证者/)
  assert.match(runningText, /t0 · 确定输入格式与边界\nAgent C → Agent A · 100ms/)
  assert.match(runningText, /t4 · 补充 README 使用说明\nAgent B 提交 · 未见验证/)
  assert.match(runningText, /预算耗尽前最后几步\n不适用\n团队尚未触发预算耗尽，不适用。/)
  assert.doesNotMatch(runningText, /账本未覆盖|采样超出账本/)
})

test("gui: task waits pair concurrent submissions, keep precise times and limit the list at 360px", async () => {
  const fixture = getFixture("normal")!
  const snapshot = normalizeSnapshot(fixture.snapshot)
  const event = (seq: number, ms: number, type: string, memberID: string, taskID?: string) => ({
    teamID: snapshot.teamID, seq, at: snapshot.createdAt + ms, type, memberID, taskID,
  })
  const events = [
    event(1, 61_408, "task.completed", "B", "t2"),
    event(2, 64_777, "task.completed", "A", "t1"),
    event(3, 77_497, "task.verified", "B", "t1"),
    event(4, 77_917, "task.verified", "A", "t2"),
  ]
  const analysis = await setup({ ...fixture, events }, { screen: "analysis" })
  const { node, text } = analysis.render(360)
  const waits = text.split("按任务查看互验等待\n")[1].split("预算耗尽前最后几步")[0]
  assert.match(text, /全队首次提交 → 随后首次验证（可能跨任务）\n估算\n消耗不可获得 · 用时 16s/)
  assert.match(waits, /t1 · 实现解析器 src\/parser.py\nAgent A → Agent B · 12\.72s/)
  assert.match(waits, /t2 · 编写解析器测试 [^\n]+\nAgent B → Agent A · 16\.509s/)
  assert.doesNotMatch(waits, /tokens|16\.089s|29\.229s/)
  assertFlatScreen(node, "analysis/parallel")
  assertCleanText(text, "analysis/parallel/360")

  const extra = [
    event(5, 78_000, "task.completed", "A", "t3"),
    event(6, 79_000, "task.completed", "B", "t4"),
    event(7, 80_000, "task.verified", "C", "t5"),
    event(8, 81_000, "task.completed", "C"),
  ]
  const extended = await setup({ ...fixture, events: [...events, ...extra] }, { screen: "analysis" })
  const recent = extended.render(360).text.split("按任务查看互验等待\n")[1].split("预算耗尽前最后几步")[0]
  assert.match(recent, /共 6 条，仅显示最近 5 条/)
  assert.doesNotMatch(recent, /t2 ·|16\.509s| · 0ms/)
  assert.match(recent, /t5\nAgent C 验证 · 记录不全/)
  assert.match(recent, /缺少任务编号\nAgent C 提交 · 记录不全/)
})

test("gui: event coverage separates missing samples and samples exceeding the ledger", async () => {
  const fixture = getFixture("normal")!
  const events = fixture.events!.filter((event) => event.type !== "usage.sampled")
  const missing = await setup({ ...fixture, events }, { screen: "analysis" })
  const missingText = missing.render(360).text
  assert.match(missingText, /协作事件覆盖\n不可获得\n账本未覆盖\n84,000 tokens/)
  assert.doesNotMatch(missingText, /占采样|未见协作事件\n/)

  const snapshot = normalizeSnapshot(fixture.snapshot)
  const budget = { ...snapshot.budget, tokensObserved: 80_000 }
  const excess = await setup({ ...fixture, snapshot: { ...snapshot, budget } }, { screen: "analysis" })
  const excessText = excess.render(360).text
  assert.match(excessText, /采样合计\n84,000 tokens\n有协作事件\n47,000 tokens（占采样 56%）/)
  assert.match(excessText, /采样超出账本\n4,000 tokens/)
  assert.doesNotMatch(excessText, /账本未覆盖/)
})

test("gui: analysis separates settlement from the latest cumulative late usage", async () => {
  const fixture = getFixture("freetier")!
  const snapshot = normalizeSnapshot(fixture.snapshot)
  const late = (seq: number, lateTokens: number, lifetimeTokens: number) => ({
    teamID: snapshot.teamID, seq, at: snapshot.updatedAt + seq, type: "usage.late_detected", data: { lateTokens, lifetimeTokens },
  })
  const events = [...fixture.events!, late(27, 1_000, 201_308), late(28, 49_319, 249_627)]
  const analysis = await setup({ ...fixture, snapshot: { ...snapshot, eventSeq: 28 }, events }, { screen: "analysis" })
  const { node, text } = analysis.render(360)
  assert.match(text, /总量\n结算消耗\n200,308 \/ 200,000 tokens · 100\.2%\n迟到消耗\n49,319 tokens\n累计消耗\n249,627 tokens/)
  assert.match(text, /占结算消耗/)
  assertFlatScreen(node, "analysis/late")
  assertCleanText(text, "analysis/late/360")
})

test("gui: team info exposes goal criteria, manager, delivery history and the redacted summary", async () => {
  const info = await setup(getFixture("normal")!, { screen: "goal" })
  const { node, text } = info.render(360)
  assert.match(text, /构建可复用的 Markdown 解析库/)
  assert.match(text, /验收标准/)
  assert.match(text, /约束条件/)
  assert.match(text, /管理器会话/)
  assert.match(text, /管理器模型/)
  assert.match(text, /结果投递\n尚未到终态，不会回传结果/)
  assert.match(text, /脱敏摘要/)
  assert.match(text, /复制脱敏摘要/)
  assert.match(text, /Harmes 团队摘要/)
  assert.match(text, /未连接真实团队（离线夹具）/)
  assert.match(text, /查看与展开不会改变团队状态，也不会替成员标记已读/)
  assert.match(text, /仅持续团队的管理器可确认新增任务/)
  assert.equal(clickText(node, "复制脱敏摘要"), true)
  assert.ok(info.calls.includes("copy"))

  const duplicate = await setup(getFixture("duplicate-terminal")!, { screen: "goal" })
  const duplicateText = duplicate.render(360).text
  assert.match(duplicateText, /历史送达事件\n3 条/)
  assert.match(duplicateText, /幂等键/)
  assert.match(duplicateText, /harmes-result-team_demo_duplicate/)

  const legacy = await setup(getFixture("legacy-minimal")!, { screen: "goal" })
  const legacyText = legacy.render(360).text
  assert.match(legacyText, /没有关联的管理器会话/)
})

test("gui: member work, deliveries, notices and incoming messages stay linked across navigation", async () => {
  const fixture = getFixture("normal")!
  const snapshot = normalizeSnapshot(fixture.snapshot)
  const member = snapshot.members.find((item) => item.id === "B")!
  member.intent = { text: "正在核对测试覆盖范围", taskID: "t2", at: snapshot.updatedAt }
  member.inbox = [
    { kind: "brief", text: "交付前请复查转义规则。", taskIDs: ["t0"], ok: true, at: snapshot.createdAt },
    { kind: "notice", text: "已开放文档复查任务。", taskIDs: ["t4"], ok: false, at: snapshot.updatedAt },
  ]
  const panel = await setup({ ...fixture, snapshot })
  const home = panel.render(320, true)
  assert.match(home.text, /Agent B\n正在核对测试覆盖范围/)
  assert.doesNotMatch(home.text, /正在正在/)
  panel.controller.openMember("B")
  const { text, node } = panel.render(320, true)
  assert.match(text, /当前意图[\s\S]*正在核对测试覆盖范围/)
  assert.match(text, /当前任务\n编写解析器测试/)
  assert.match(text, /最近交付\n补充 README 使用说明\n补充安装与用法示例\n等待互验/)
  assert.match(text, /收到的消息[\s\S]*来自 Agent A[\s\S]*分工：A 做解析器[\s\S]*已送达 · 已读/)
  assert.match(text, /团队通知摘要 · 投递失败[^\n]*\n已开放文档复查任务。/)
  assert.match(text, /团队简报摘要 · 已送达[^\n]*\n交付前请复查转义规则。/)
  assert.equal(clickText(node, "确定输入格式与边界"), true)
  assert.ok(panel.calls.includes("openTask:t0"))
  assert.equal(clickText(node, "分工：A 做解析器"), true)
  assert.match(panel.render(320, true).text, /已定位到这条活动[\s\S]*发件人：Agent A/)
  panel.controller.back()
  assert.equal(panel.controller.state().selectedMemberID, "B")
  assert.match(panel.render(320, true).text, /收到的消息/)
  panel.controller.openMember("A")
  assert.match(panel.render(320, false).text, /最近为队友互验[\s\S]*复核格式说明：边界用例齐全/)
})

test("gui: C opens B's full m9 after five outgoing messages, with distinct per-person states and no write action", async () => {
  for (const dark of [false, true]) {
    const fixture = structuredClone(getFixture("receipts")!)
    const panel = await setup(fixture, { screen: "member", member: "C" })
    const inbox = panel.render(320, dark)
    assert.match(inbox.text, /正在核对中文文件名/)
    assert.ok(clickText(inbox.node, "请复核中文文件名"))
    const expanded = panel.render(320, dark)
    assert.match(expanded.text, /最后附上导入结果截图。/)
    assert.match(expanded.text, /Agent A（已送达 · 已返回给成员，未确认阅读）/)
    assert.match(expanded.text, /Agent C（已送达 · 已读）/)
    assert.match(expanded.text, /Agent D（投递失败/)
    assert.doesNotMatch(expanded.text, /已读消息|标记已读 m|message\.(observed|read)|notice\.coalesced|member\.intent/)
    assert.ok(clickText(expanded.node, "查看任务 t3"))
    assert.ok(panel.calls.includes("openTask:t3"))
    panel.controller.back()
    assert.match(panel.render(320, dark).text, /收到的消息/)
    fixture.events = fixture.events!.filter(event => event.messageID !== "m9" || event.type !== "message")
    fixture.snapshot!.recentMessages = fixture.snapshot!.recentMessages.filter(message => message.id !== "m9")
    const partial = await setup(fixture, { screen: "activity" })
    assert.match(partial.render(320, dark).text, /1 条消息缺少原文/)
  }
})

test("gui: activity merges receipts, expands to Chinese details, and collapses usage samples", async () => {
  const activity = await setup(getFixture("normal")!, { screen: "activity" })
  const collapsed = activity.render(360)
  const itemsShown = activity.controller.state().view!.activity.items
  assert.ok(itemsShown.length < 19 && itemsShown.length > 0)
  assert.equal(itemsShown.some((item) => item.type === "message.read"), false)
  assert.ok(collapsed.text.includes(`共 ${itemsShown.length} 条活动`))
  assert.match(collapsed.text, /显示用量采样 \(2\)/)
  assert.match(collapsed.text, /Agent B 交接给 Agent C/)
  assert.match(collapsed.text, /Agent A 通知 Agent B、Agent C/)
  assert.doesNotMatch(collapsed.text, /handoff|broadcast|#\d+ · message|消息类型/, "raw records stay collapsed")
  assert.match(collapsed.text, /查看面板不会替成员标记已读，也不会改变团队状态。/)

  const message = activity.controller.state().view!.activity.items.find((item) => item.type === "message" && item.message?.performative === "handoff")!
  const expandedKey = message.key
  const closedRow = actionRow(collapsed.node, "Agent B 交接给 Agent C")
  assert.match(visibleText(closedRow), /展开/)
  closedRow.props.onPress()
  assert.deepEqual(activity.calls, [`toggleActivityItem:${expandedKey}`])
  const expanded = activity.render(360)
  assert.match(expanded.text, /消息类型：.*交接/)
  assert.match(expanded.text, /发件人：Agent B/)
  assert.match(expanded.text, /收件人：/)
  assert.match(expanded.text, /来源：团队消息记录 · #19 ·/)
  assert.match(expanded.text, /README 已补完，测试写好后请 C 一起复核 t3。/)
  assert.doesNotMatch(expanded.text, /message\.(observed|read)|#19 · message|handoff|broadcast/)
  assert.equal(expanded.text.split(message.message!.text).length - 1, 1)
  assert.match(expanded.text, /Agent C（已送达 · 未收到已读回执）/)
  assert.doesNotMatch(expanded.text, /未读|未看到/)
  assert.match(expanded.text, /引用：t4/)
  assert.doesNotMatch(expanded.text, /查看任务 t3/)
  assert.equal(clickText(expanded.node, "查看任务 t4"), true)
  assert.deepEqual(activity.calls, [`toggleActivityItem:${expandedKey}`, "openTask:t4"])
  const toggleRow = actionRow(expanded.node, "Agent B 交接给 Agent C")
  assert.match(visibleText(toggleRow), /收起/)
  toggleRow.props.onPress()
  assert.doesNotMatch(activity.render(360).text, /消息类型：.*交接/)

  // Filters: member filter and restore path.
  activity.controller.setActivityMember("B")
  const filtered = activity.render(360)
  assert.match(filtered.text, new RegExp(`显示 \\d+ / 全部 ${itemsShown.length} 条`))
  assert.match(filtered.text, /清除筛选/)
  assert.equal(clickText(filtered.node, "清除筛选"), true)
  assert.ok(activity.calls.includes("clearActivityFilters"))

  // Out-of-order stream: 41 and 42 appear once each, never 40.
  const outOfOrder = await setup(getFixture("out-of-order")!, { screen: "activity" })
  const items = outOfOrder.controller.state().view!.activity.items
  assert.deepEqual(items.map((item) => item.seq), [41, 42])
  const oooText = outOfOrder.render(360).text
  assert.match(oooText, /共 \d+ 条活动/)
  assert.doesNotMatch(oooText, /#40\b/)
  outOfOrder.controller.toggleActivityItem(items[0].key)
  assert.match(outOfOrder.render(360).text, /#41 · /)

  // Long list: 1,000 usage samples collapsed by default, expandable.
  const longList = await setup(getFixture("long-list")!, { screen: "activity" })
  const longCollapsed = longList.render(360)
  assert.match(longCollapsed.text, /显示用量采样 \(1000\)/)
  assert.ok(findAll(longCollapsed.node, (candidate) => candidate.kind === "virtualList").length >= 1)
  longList.controller.toggleUsageSamples()
  assert.match(longList.render(360).text, /隐藏用量采样/)
  assert.match(longList.render(360).text, /共 \d+ 条活动/)
})

test("gui: activity preserves message refs and evidence, with one link per known task", async () => {
  const fixture = getFixture("normal")!
  const snapshot = normalizeSnapshot(fixture.snapshot)
  const refs = ["t4", "t2", "t2", "src/t1", "t99"]
  const recentMessages = snapshot.recentMessages.map((message) => message.id === "m2"
    ? { ...message, text: "请复查说明。", refs, evidence: "README.md:5" }
    : message)
  const events = fixture.events!.map((event) => event.seq === 19 ? { ...event, taskID: "t4" } : event)
  const activity = await setup({ ...fixture, snapshot: { ...snapshot, recentMessages }, events })
  activity.controller.showTaskActivity("t2")
  const messages = activity.controller.state().view!.activity.items.filter((item) => item.type === "message")
  assert.deepEqual(messages.map((item) => item.seq), [19])
  activity.controller.toggleActivityItem(messages[0].key)
  const { node, text } = activity.render(360)
  assert.equal(text.split("请复查说明。").length - 1, 1)
  assert.ok(text.includes(`引用：${refs.join("、")}`))
  assert.match(text, /证据：README\.md:5/)
  assert.deepEqual(text.match(/查看任务 .+/g)?.sort(), ["查看任务 t2", "查看任务 t4"])
  assert.equal(clickText(node, "查看任务 t2"), true)
  assert.equal(clickText(node, "查看任务 t4"), true)
  assert.deepEqual(activity.calls, ["openTask:t2", "openTask:t4"])
})

test("gui: auth failure is diagnosed without mutating running state or leaking technical terms on home", async () => {
  const auth = await setup(getFixture("auth-failure")!, { screen: "home" })
  const home = auth.render(360)
  assert.match(home.text, /需要注意/)
  assert.match(home.text, /疑似全员鉴权失败/)
  assert.match(home.text, /3 名成员的用量读取出现鉴权错误，服务端状态未变/)
  assert.match(home.text, /查看全部问题/)
  assert.match(home.text, /1 项/)
  assert.equal(auth.controller.state().snapshot?.status, "running")
  assertFlatScreen(home.node, "auth-failure home")

  assert.equal(clickText(home.node, "疑似全员鉴权失败"), true)
  assert.ok(auth.calls.includes("attention:issues:"))

  auth.controller.openIssues()
  const issues = auth.render(360)
  assert.match(issues.text, /服务端：运行中；诊断：疑似全员鉴权失败/)
  assert.match(issues.text, /3 次用量采样返回结构化鉴权错误/)
  assert.match(issues.text, /服务端团队状态保持为「运行中」；诊断不修改团队状态，也不自动重试。/)
  assert.match(issues.text, /恢复建议：/)
  assert.match(issues.text, /证据事件：#3、#4、#5/)
  assert.match(issues.text, /查看相关动态/)
  assert.equal((issues.text.match(/服务端：运行中；诊断：/g) ?? []).length, 1, "diagnostics must not be duplicated")
  assert.equal(auth.controller.state().snapshot?.status, "running")
})

test("gui: empty scope, forbidden team and transport errors have distinct flat screens", async () => {
  const scenario = getScenario("first-run")!
  const fixtures = PANEL_FIXTURES.filter((fixture) => scenario.fixtureIds.includes(fixture.id))
  const empty = await setup(fixtures, { session: scenario.viewerSessionID, probeTeamID: scenario.forbiddenTeamID })
  await new Promise((resolve) => setTimeout(resolve, 10))
  const emptyRendered = empty.render(420)
  assert.match(emptyRendered.text, /还没有可见的团队/)
  assert.match(emptyRendered.text, /创建团队后，这里会显示目标、成员、任务与协作动态。/)
  assert.match(emptyRendered.text, /受控演示探针：查询另一个团队被拒绝（/)
  assert.match(emptyRendered.text, /neither the manager nor a member/)
  assert.match(emptyRendered.text, /未连接真实团队，不会读取或修改任何真实团队/)
  assertFlatScreen(emptyRendered.node, "empty")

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
    actions: new Proxy({} as RenderActions, { get: () => () => calls.push("action") }),
  }
  const forbiddenNode = renderPanel(ctx) as unknown as FakeNode
  const forbiddenText = visibleText(forbiddenNode)
  assert.match(forbiddenText, /无权查看这个团队/)
  assert.match(forbiddenText, /neither the manager nor a member/)
  assert.match(forbiddenText, /面板不会绕过权限，也不会展示无权访问的团队数据/)
  assertFlatScreen(forbiddenNode, "forbidden")

  const failing = await setup(getFixture("normal")!, { failNext: 1 })
  const errorRendered = failing.render(420)
  assert.match(errorRendered.text, /加载团队失败/)
  assert.match(errorRendered.text, /模拟网络错误/)
  assert.match(errorRendered.text, /没有显示任何猜测数据/)
  assert.match(errorRendered.text, /重试/)
  assertFlatScreen(errorRendered.node, "error")
})

test("gui: keyboard shortcuts, back stack and attention targets are wired to actions", async () => {
  const terminal = await setup(getFixture("freetier")!, { screen: "home" })
  const { node } = terminal.render(620)
  assert.deepEqual(node.props.keys, ["Escape", "r"])
  const onKey = node.props.onKey as (event: any) => void
  onKey({ keyName: "Escape" })
  onKey({ keyName: "r" })
  assert.ok(terminal.calls.includes("dismiss"))
  assert.ok(terminal.calls.includes("refresh"))
  assert.equal(terminal.calls.includes("back"), false)

  // On a detail screen Esc goes back; on a narrow task detail it closes the detail first.
  terminal.controller.openTasks()
  terminal.controller.openTask("t1")
  const narrowDetail = terminal.render(420)
  const narrowKey = narrowDetail.node.props.onKey as (event: any) => void
  narrowKey({ keyName: "Escape" })
  assert.ok(terminal.calls.includes("closeTaskDetail"))
  assert.equal(terminal.calls.includes("back"), false)

  terminal.controller.openIssues()
  const issues = terminal.render(760)
  ;(issues.node.props.onKey as (event: any) => void)({ keyName: "Escape" })
  assert.ok(terminal.calls.includes("back"))

  // Attention row uses the route-shaped target (auth diagnostic → issues screen).
  const auth = await setup(getFixture("auth-failure")!, { screen: "home" })
  const authNode = auth.render(360).node
  assert.equal(clickText(authNode, "疑似全员鉴权失败"), true)
  assert.ok(auth.calls.includes("attention:issues:"))
})

test("gui: controller navigation stack returns through drilldowns and resets on team switch", async () => {
  const source = createFixtureDataSource([getFixture("normal")!, getFixture("legacy-minimal")!])
  const controller = new PanelController({ source, demo: true, now: () => 1_800_000_000_000 })
  await controller.openSession(getFixture("normal")!.viewerSessionID)
  assert.equal(controller.state().screen, "home")

  controller.openMember("A")
  assert.equal(controller.state().screen, "member")
  assert.equal(controller.state().selectedMemberID, "A")
  controller.openMemberTasks("A")
  assert.equal(controller.state().screen, "tasks")
  assert.equal(controller.state().taskOwnerFilter, "A")
  controller.openTask("t1")
  assert.equal(controller.state().taskDetailOpen, true)
  controller.showTaskActivity("t1")
  assert.equal(controller.state().screen, "activity")
  assert.equal(controller.state().activityTaskID, "t1")
  controller.back()
  assert.equal(controller.state().screen, "tasks")
  assert.equal(controller.state().taskDetailOpen, true)
  controller.closeTaskDetail()
  assert.equal(controller.state().taskDetailOpen, false)
  controller.back()
  assert.equal(controller.state().screen, "member")
  assert.equal(controller.state().selectedMemberID, "A")
  controller.back()
  assert.equal(controller.state().screen, "home")
  assert.equal(controller.state().selectedMemberID, null)

  controller.openResources()
  controller.openAcceptance()
  controller.openGoal()
  controller.openIssues()
  assert.deepEqual(controller.state().stack, ["home", "resources", "acceptance", "goal"])
  controller.back()
  assert.equal(controller.state().screen, "goal")
  controller.goHome()
  assert.equal(controller.state().screen, "home")
  assert.deepEqual(controller.state().stack, [])

  // Team switch clears route stack, selections, filters and expanded rows.
  controller.openMember("A")
  controller.setTaskOwnerFilter("A")
  controller.setActivityMember("A")
  controller.switchTeam("team_demo_legacy")
  assert.equal(controller.state().screen, "home")
  assert.deepEqual(controller.state().stack, [])
  assert.equal(controller.state().selectedMemberID, null)
  assert.equal(controller.state().taskOwnerFilter, "all")
  assert.equal(controller.state().activityMember, "all")
})

test("gui: attention items route to the matching drilldown screen", async () => {
  const auth = await setup(getFixture("auth-failure")!, { screen: "home" })
  const target = auth.controller.state().view!.overview.attention[0].target!
  assert.deepEqual(target, { screen: "issues" })
  auth.controller.goToAttention(target)
  assert.equal(auth.controller.state().screen, "issues")
  auth.controller.goHome()

  const freetier = await setup(getFixture("freetier")!, { screen: "home" })
  const overlapTarget = { screen: "tasks" as const, id: "t1" }
  freetier.controller.goToAttention(overlapTarget)
  assert.equal(freetier.controller.state().screen, "tasks")
  assert.equal(freetier.controller.state().selectedTaskID, "t1")
  assert.equal(freetier.controller.state().taskDetailOpen, true)
})
