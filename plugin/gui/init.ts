/**
 * Harmes team panel — OpenCode Desktop GUI plugin (contract 1.23, window half).
 *
 * Read-only observation of a Harmes team: overview, tasks, activity and results. The panel
 * never starts a model, never mutates a team and never polls. It reads through the server's
 * `harmes.team` RPC (`panelScope` / `panelSnapshot` / `panelEvents`), which authorize strictly
 * by the session id the host passes in (manager session or member session of that team).
 *
 * `plugin.toml` declares only `server-rpc` (needed for `Server.RpcAsync`) and one global store
 * (`terminal-notices`) that remembers dismissed terminal notices across panel reopenings.
 *
 * Demo option (for isolated host verification without a real team):
 *   opencode.jsonc: { "plugins": [{ "id": "harmes", "options": { "demo": true, "scenario": "freetier" } }] }
 * Demo fixtures are always labelled "演示数据 · 离线夹具" and never presented as a live team.
 */

import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { PANEL_FIXTURES, getScenario } from "./fixtures.ts"
import { createFixtureDataSource, createRpcDataSource } from "./model.ts"
import type { PanelDataSource } from "./model.ts"
import { PanelController } from "./state/controller.ts"
import type { RenderActions } from "./views/types.ts"
import { renderPanel } from "./views/panel.ts"

const PANEL_ID = "team-panel"
const NOTICE_STORE = "terminal-notices"

interface HarmesGuiOptions {
  demo?: boolean
  scenario?: string
}

export default plugin.defineWindow((ctx) => {
  const Layout = ctx.GetService("Layout")
  const Server = ctx.GetService("Server")
  const Store = ctx.GetService("Store")
  const Toast = ctx.GetService("Toast")
  const System = ctx.GetService("System")

  const options = (ctx.options ?? {}) as HarmesGuiOptions
  const demo = options.demo === true
  const changed = ctx.CreateSignal()

  // Persisted across panel reopenings / reconnects: dismissed terminal notices never re-pop.
  const noticeStore = Store.Value<string[]>(NOTICE_STORE, [])
  const storedKeys = (): string[] => {
    const raw = noticeStore.Get()
    return Array.isArray(raw) ? raw.filter((key): key is string => typeof key === "string" && key.length > 0) : []
  }

  let demoSessionID = ""
  let probeTeamID: string | undefined
  let source: PanelDataSource

  if (demo) {
    const scenario = getScenario(typeof options.scenario === "string" ? options.scenario : "freetier") ?? getScenario("freetier")!
    const fixtures = PANEL_FIXTURES.filter((fixture) => scenario.fixtureIds.includes(fixture.id))
    source = createFixtureDataSource(fixtures)
    demoSessionID = scenario.viewerSessionID
    probeTeamID = scenario.forbiddenTeamID
  } else {
    const transport = async (method: string, input: unknown): Promise<unknown> => {
      if (!Server.IsLive()) {
        return { ok: false, error: { code: "server_offline", message: "服务器未连接，无法读取团队状态" } }
      }
      try {
        const res = await Server.RpcAsync("harmes.team", method, input)
        if (res.json && typeof res.json === "object") return res.json
        if (res.ok) return { ok: true }
        return {
          ok: false,
          error: { code: `rpc_http_${res.status || "error"}`, message: res.error || res.text || "RPC 调用失败" },
        }
      } catch (error) {
        return {
          ok: false,
          error: { code: "rpc_transport_error", message: error instanceof Error ? error.message : String(error) },
        }
      }
    }
    source = createRpcDataSource(transport, { server: "local" })
  }

  const controller = new PanelController({
    source,
    demo,
    ...(probeTeamID ? { probeTeamID } : {}),
    initialNoticeKeys: storedKeys(),
    onChange: () => changed.Fire(),
    notify: (notice) => {
      if (demo) return
      Toast.Show({
        title: notice.label,
        description: `reward ${notice.reward ?? "—"} · 详情见 Harmes 面板「结果」页。每个团队终态只提示一次。`,
        variant: notice.tone === "success" ? "success" : notice.tone === "danger" ? "error" : "default",
        icon: notice.tone === "success" ? "circle-check" : notice.tone === "danger" ? "warning" : "info",
      })
    },
    onNoticeKeys: (keys) => {
      try {
        noticeStore.Set(keys)
      } catch {
        // Persistence is best-effort; in-memory dedupe still holds for this window.
      }
    },
  })

  // Window-scoped subscriptions (one each, released with the plugin half). Events for other
  // teams are ignored by the controller's EventStreamSync; closing the panel releases its data.
  if (!demo) {
    controller.setConnected(Server.IsLive())
    Server.Connected.Connect((connected: boolean) => controller.setConnected(!!connected))
    Server.OnEvent("rpc.harmes.team.event").Connect((event) => {
      const payload = event && typeof event === "object" ? (event as { data?: unknown }).data : undefined
      if (!payload || typeof payload !== "object") return
      controller.receiveEvent(payload)
    })
  }

  const actions: RenderActions = {
    setTab: (tab) => controller.setTab(tab),
    cycleTab: (delta) => controller.cycleTab(delta),
    selectTeam: (teamID) => {
      void controller.switchTeam(teamID).catch((error) => console.error("harmes panel: switch team failed", error))
    },
    selectTask: (taskID) => controller.selectTask(taskID),
    setTaskOwnerFilter: (owner) => controller.setTaskOwnerFilter(owner),
    toggleTaskHintsOnly: () => controller.toggleTaskHintsOnly(),
    toggleDependencyGraph: () => controller.toggleDependencyGraph(),
    setActivityMember: (memberID) => controller.setActivityMember(memberID),
    setActivityKind: (kind) => controller.setActivityKind(kind),
    setActivityTask: (taskID) => controller.setActivityTask(taskID),
    toggleUsageSamples: () => controller.toggleUsageSamples(),
    toggleBudget: () => controller.toggleBudget(),
    setBudgetOpen: (open) => controller.setBudgetOpen(open),
    dismissNotice: () => controller.dismissNotice(),
    refresh: () => {
      void controller.refresh().catch((error) => console.error("harmes panel: refresh failed", error))
    },
    retry: () => {
      void controller.refresh().catch((error) => console.error("harmes panel: retry failed", error))
    },
    goToAttention: (target) => controller.goToAttention(target),
    showTaskActivity: (taskID) => controller.showTaskActivity(taskID),
    clearActivityTask: () => controller.clearActivityTask(),
    copySummary: () => {
      const text = controller.copySummaryText()
      if (!text) return
      try {
        System.CopyText(text)
        Toast.Info("已复制脱敏摘要", "内容不含 API Key、鉴权头、系统提示词或隐藏推理。")
      } catch (error) {
        Toast.Error("复制失败", error instanceof Error ? error.message : String(error))
      }
    },
  }

  // Session loading is deferred to the next frame so a render never mutates state mid-render.
  let scheduled = ""
  function scheduleSession(sessionID: string): void {
    if (!sessionID) return
    if (controller.isOpenFor(sessionID)) return
    if (scheduled === sessionID) return
    scheduled = sessionID
    task.spawn(async () => {
      await task.wait(0)
      scheduled = ""
      if (controller.isOpenFor(sessionID)) return
      try {
        await controller.openSession(sessionID)
      } catch (error) {
        console.error("harmes panel: load failed", error)
      }
    })
  }

  ctx.AddCommand({
    id: "open",
    title: "Harmes: 打开团队面板",
    description: "只读查看 Harmes 团队的目标、任务、动态与结果；不会启动模型或改变团队状态。",
    keywords: "harmes team panel 团队 面板 观察 预算 任务 动态 结果",
    group: "Harmes",
    order: 20,
    slash: { name: "harmes" },
    run: () => {
      Layout.OpenPanel(PANEL_ID)
    },
  })

  ctx.AddPanel({
    id: PANEL_ID,
    title: "Harmes 团队",
    description: "实时观察 Agent 团队局势：概览、任务、动态与结果（只读，不启动模型）",
    icon: "harmes:team",
    order: 20,
    width: 420,
    mobile: { title: "Harmes", order: 20, kind: "tab", icon: "harmes:team", cached: false },
    render: (view, props) => {
      const sessionID = demo ? demoSessionID : props.sessionId
      if (props.active) scheduleSession(sessionID)
      const version = [
        sessionID,
        `${props.width}x${props.height}`,
        props.placement,
        view.dark ? "dark" : "light",
        view.reducedMotion ? "reduced" : "full",
        changed.Version(),
        controller.revision_,
      ].join(":")
      return view.Memo("harmes-panel", version, () =>
        renderPanel({
          ui,
          view,
          width: props.width,
          height: props.height,
          placement: props.placement,
          requestedSessionID: sessionID,
          state: controller.state(),
          actions,
        }),
      )
    },
    onFocus: (props) => {
      scheduleSession(demo ? demoSessionID : props.sessionId)
    },
    onClose: () => {
      controller.release()
    },
  })
})
