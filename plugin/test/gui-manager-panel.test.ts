import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { test } from "node:test"
import { setImmediate as nextTurn } from "node:timers/promises"
import { FakeOpenCode } from "./fake-opencode.ts"
import { createFakeView, findAll, visibleText } from "./fake-ui.ts"

// Only replace the two host modules. Exercise the real window, views, controller,
// RPC decoding and installed handlers against the in-memory team runtime.
async function loadWindow() {
  const mocks = new Map([
    ["@opencode/plugin", "export default {defineWindow: fn => fn}"],
    ["@opencode/ui", `import {createFakeUi} from '${new URL("./fake-ui.ts", import.meta.url)}'; export default createFakeUi()`],
  ])
  const hooks = registerHooks({
    resolve(id, context, next) {
      const source = mocks.get(id)
      return source ? { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true } : next(id, context)
    },
  })
  try {
    return (await import("../gui/init.ts")).default
  } finally {
    hooks.deregister()
  }
}

test("panel publishing checks the creator before requesting host permission and fails closed", async (t) => {
  const host = new FakeOpenCode()
  const handle = await host.install()
  t.after(() => handle.dispose())
  const manager = host.createUserSession({ agent: "build" }).id
  const outsider = host.createUserSession().id
  const { output } = await host.callTool("team_create", manager, {
    objective: "核对发布权限", acceptance: ["只有授权后才发布"], ongoing: true, tasks: [{ title: "首项" }],
  })
  assert.equal(output.ok, true)
  const { teamID, members } = output
  const title = "追加项"
  const publish = (sessionID: string) => host.callRpc("panelAddTask", { sessionID, teamID, title })
  const before = await handle.runtime.get(teamID)
  const sessions = structuredClone(host.sessions)
  host.permissionCalls.length = 0
  for (const id of [outsider, members[0].sessionID]) {
    assert.equal((await publish(id)).error.code, "not_team_manager")
  }
  assert.equal(host.permissionCalls.length, 0)
  const permission = host.ctx.permission
  delete host.ctx.permission
  const missing = await publish(manager)
  assert.equal(missing.error.code, "panel_forbidden")
  host.ctx.permission = permission
  host.denyActions.add("harmes_team_manage")
  assert.deepEqual(await publish(manager), missing)
  assert.deepEqual(host.permissionCalls, [{
    sessionID: manager, agent: "build", action: "harmes_team_manage", resources: ["create"], save: ["*"],
    metadata: { input: { teamID, tasks: [{ title }] } },
  }])
  assert.deepEqual(await handle.runtime.get(teamID), before)
  assert.deepEqual(host.sessions, sessions)
  host.denyActions.clear()
  assert.deepEqual(await publish(manager), { ok: true, teamID, taskID: "t2" })
  assert.equal(host.permissionCalls.length, 2)
})

test("native panel: confirm once, reuse and grow original team, fail closed on stale input or lost replies", async (t) => {
  const host = new FakeOpenCode()
  const handle = await host.install()
  t.after(() => handle.dispose())
  const init = await loadWindow()
  const manager = host.createUserSession().id
  const call = async (id: string, name: string, input: object) => {
    const { output } = await host.callTool(`team_${name}`, id, input)
    assert.equal(output.ok, true, JSON.stringify(output.error))
    return output
  }
  const goal = { objective: "复核面板", acceptance: ["全部通过"], tasks: [{ title: "第一项" }] }
  const { teamID, members: [a, b] } = await call(manager, "create", { ...goal, ongoing: true })
  const get = () => handle.runtime.get(teamID)
  const other = host.createUserSession().id
  const ordinary = await call(other, "create", goal)
  let sessionId = manager
  let live = true
  let panel: any
  let prompts = 0
  let writes = 0
  let loseResponse = false
  let prompt: () => Promise<string | null> = async () => null
  const feedback: string[] = []
  let routed: () => void
  let connected: (value: boolean) => void
  const services = {
    Server: {
      IsLive: () => live,
      Connected: { Connect(listener: typeof connected) { connected = listener } },
      OnEvent: () => ({ Connect() {} }),
      async RpcAsync(id: string, method: string, input: object) {
        assert.equal(id, "harmes.team")
        if (method === "panelAddTask") writes++
        const output = await host.callRpc(method, input)
        if (method === "panelAddTask" && loseResponse) return { ok: false, status: 400, json: { type: "rpc.unavailable" } }
        return { ok: true, status: 200, json: { output } }
      },
    },
    Sessions: { Routed: () => ({ id: sessionId }), RoutedChanged: { Connect(listener: typeof routed) { routed = listener } } },
    Dialog: { async PromptAsync(opts: any) {
      assert.match(opts.body, /自主认领/)
      prompts++
      return prompt()
    } },
    Toast: { Info: (text: string) => feedback.push(text), Error: (text: string) => feedback.push(text) },
    Store: { Value: () => ({ Get: () => [], Set() {} }) },
  }
  const jobs: Promise<void>[] = []
  const previous = Object.getOwnPropertyDescriptor(globalThis, "task")
  Object.defineProperty(globalThis, "task", { configurable: true, value: {
    spawn: (run: () => Promise<void>) => jobs.push(run()), defer: queueMicrotask, wait: async () => {},
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "task", previous)
    else Reflect.deleteProperty(globalThis, "task")
  })
  const mount = (demo = false) => init({
    options: { demo, scenario: "normal" },
    GetService: (key: keyof typeof services) => services[key],
    CreateSignal: () => ({ Fire() {}, Version: () => 0 }),
    AddPanel(spec: unknown) { panel = spec }, AddCommand() {}, AddSlot() { return { Refresh() {} } },
  })
  const render = () => panel.render(createFakeView(), { active: true, sessionId, width: 320, height: 760, placement: "side" })
  const open = async (id: string) => {
    sessionId = id
    routed()
    render()
    await Promise.all(jobs.splice(0))
    return render()
  }
  const button = () => findAll(render(), (node) => node.kind === "button" && node.props.text === "新增任务")[0]?.props.onPress
  mount()
  await open(manager)
  const add = button()
  assert.ok(add, visibleText(render()))
  add()
  add()
  await nextTurn()
  assert.equal(prompts, 1)
  prompt = async () => "  "
  add()
  await nextTurn()
  assert.equal(feedback.at(-1), "未发布任务")
  prompt = async () => { sessionId = a.sessionID; routed(); sessionId = manager; routed(); return "过期" }
  add()
  await nextTurn()
  assert.equal(writes, 0)
  assert.equal((await get()).tasks.length, 1)
  prompt = async () => "  第二项  "
  add()
  add()
  await nextTurn()
  assert.equal(writes, 1)
  assert.equal(feedback.at(-1), "任务已发布")
  assert.match(visibleText(render()), /第二项[\s\S]*完成与验证/)
  const state = await get()
  assert.deepEqual(state.members.map((m) => m.sessionID), [a.sessionID, b.sessionID])
  const task = state.tasks.find((item) => item.title === "第二项")!
  assert.equal(task.status, "open")
  assert.equal(task.owner, undefined)
  await call(b.sessionID, "claim", { task: task.id })
  panel.onClose()
  await open(manager)
  loseResponse = true
  prompt = async () => "第三项"
  button()()
  await nextTurn()
  assert.equal(feedback.at(-1), "暂无法确认发布结果")
  assert.equal(writes, 2)
  assert.equal((await get()).tasks.length, 3)
  assert.equal((await get()).members.length, 3)
  live = false
  connected!(false)
  assert.equal(button(), undefined)
  add()
  live = true
  connected!(true)
  await nextTurn()
  await call(a.sessionID, "message", { to: "B", text: "私信内容" })
  await call(a.sessionID, "broadcast", { text: "公开提醒" })
  const before = (await get()).messages
  const inbox = visibleText(await open(b.sessionID))
  assert.match(inbox, /收到的消息/)
  assert.match(inbox, /私信内容/)
  assert.match(inbox, /公开提醒/)
  assert.equal(button(), undefined)
  add()
  assert.deepEqual((await get()).messages, before)
  assert.doesNotMatch(visibleText(await open(manager)), /私信内容/)
  await open(other)
  assert.equal(button(), undefined)
  for (const [sessionID, team] of [[other, ordinary.teamID], [b.sessionID, teamID], [other, teamID]]) {
    const denied = await host.callRpc("panelAddTask", { sessionID, teamID: team, title: "无权限" })
    assert.equal(denied.ok, false)
  }
  await call(manager, "cancel", { teamID })
  await open(manager)
  assert.equal(button(), undefined)
  panel.onClose()
  mount(true)
  await open(manager)
  assert.equal(button(), undefined)
  panel.onClose()
  assert.equal(writes, 2)
  assert.equal((await get()).tasks.length, 3)
})
