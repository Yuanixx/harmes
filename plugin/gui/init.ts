/**
 * Harmes team panel — OpenCode Desktop GUI plugin (contract 1.23, window half).
 *
 * Read-only observation of a Harmes team: one main screen plus drilldown details, and a native
 * pill in the `session.header` slot (`ctx.AddSlot`) that shows the active session's team status
 * and toggles the panel. Neither entry starts a model, mutates a team or polls. They read
 * through the server's `harmes.team` RPC (`panelScope` / `panelSnapshot` / `panelEvents`), which
 * authorize strictly by the session id the host passes in (manager session or member session of
 * that team).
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
import { createFixtureDataSource, createRpcDataSource, decodeRpcResponse } from "./model.ts"
import type { PanelDataSource } from "./model.ts"
import { PanelController } from "./state/controller.ts"
import { IndicatorController } from "./state/indicator.ts"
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
  let indicatorSource: PanelDataSource

  if (demo) {
    const scenario = getScenario(typeof options.scenario === "string" ? options.scenario : "freetier") ?? getScenario("freetier")!
    const fixtures = PANEL_FIXTURES.filter((fixture) => scenario.fixtureIds.includes(fixture.id))
    // Separate adapter instances keep their session/guard state independent (panel vs pill).
    source = createFixtureDataSource(fixtures)
    indicatorSource = createFixtureDataSource(fixtures)
    demoSessionID = scenario.viewerSessionID
    probeTeamID = scenario.forbiddenTeamID
  } else {
    const transport = async (method: string, input: unknown): Promise<unknown> => {
      if (!Server.IsLive()) {
        return { ok: false, error: { code: "server_offline", message: "服务器未连接，无法读取团队状态" } }
      }
      try {
        const res = await Server.RpcAsync("harmes.team", method, input)
        return decodeRpcResponse(res)
      } catch (error) {
        return {
          ok: false,
          error: { code: "rpc_transport_error", message: error instanceof Error ? error.message : String(error) },
        }
      }
    }
    source = createRpcDataSource(transport, { server: "local" })
    indicatorSource = createRpcDataSource(transport, { server: "local" })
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
        description: "详情见 Harmes 团队面板。每个团队终态只提示一次。",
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

  // The header entry owns a lightweight scope cache independent from the panel's release()
  // lifecycle. Its own data-source adapter keeps session/guard state separate from the panel's.
  let entry: Contribution | undefined
  const indicator = new IndicatorController({
    source: indicatorSource,
    demo,
    connected: demo ? true : Server.IsLive(),
    // Defer out of render/event batches: safe from slot renders, coalesces bursts, no timers/polling.
    schedule: (run) => {
      task.defer(run)
    },
    onChange: () => {
      entry?.Refresh()
    },
  })

  // Window-scoped subscriptions (one each, released with the plugin half). Events are fanned out
  // to both controllers; closing the panel releases only the panel, the entry keeps updating.
  if (!demo) {
    const live = Server.IsLive()
    controller.setConnected(live)
    indicator.setConnected(live)
    Server.Connected.Connect((connected: boolean) => {
      controller.setConnected(!!connected)
      indicator.setConnected(!!connected)
    })
    Server.OnEvent("rpc.harmes.team.event").Connect((event) => {
      const payload = event && typeof event === "object" ? (event as { data?: unknown }).data : undefined
      if (!payload || typeof payload !== "object") return
      controller.receiveEvent(payload)
      indicator.receiveEvent(payload)
    })
  }

  const actions: RenderActions = {
    back: () => controller.back(),
    goHome: () => controller.goHome(),
    selectTeam: (teamID) => {
      void controller.switchTeam(teamID).catch((error) => console.error("harmes panel: switch team failed", error))
    },
    selectTask: (taskID) => controller.selectTask(taskID),
    closeTaskDetail: () => controller.closeTaskDetail(),
    openTask: (taskID) => controller.openTask(taskID),
    openTasks: () => controller.openTasks(),
    openMemberTasks: (memberID) => controller.openMemberTasks(memberID),
    openMember: (memberID) => controller.openMember(memberID),
    openMemberActivity: (memberID) => controller.openMemberActivity(memberID),
    openActivity: () => controller.openActivity(),
    showTaskActivity: (taskID) => controller.showTaskActivity(taskID),
    openAcceptance: () => controller.openAcceptance(),
    openResources: () => controller.openResources(),
    openAnalysis: () => controller.openAnalysis(),
    openGoal: () => controller.openGoal(),
    openIssues: () => controller.openIssues(),
    toggleActivityItem: (key) => controller.toggleActivityItem(key),
    setTaskOwnerFilter: (owner) => controller.setTaskOwnerFilter(owner),
    setTaskStatusFilter: (status) => controller.setTaskStatusFilter(status),
    toggleTaskHintsOnly: () => controller.toggleTaskHintsOnly(),
    clearTaskFilters: () => controller.clearTaskFilters(),
    toggleDependencyGraph: () => controller.toggleDependencyGraph(),
    toggleObjective: () => controller.toggleObjective(),
    setActivityMember: (memberID) => controller.setActivityMember(memberID),
    setActivityKind: (kind) => controller.setActivityKind(kind),
    setActivityTask: (taskID) => controller.setActivityTask(taskID),
    clearActivityFilters: () => controller.clearActivityFilters(),
    toggleUsageSamples: () => controller.toggleUsageSamples(),
    dismissNotice: () => controller.dismissNotice(),
    refresh: () => {
      void controller.refresh().catch((error) => console.error("harmes panel: refresh failed", error))
    },
    retry: () => {
      void controller.refresh().catch((error) => console.error("harmes panel: retry failed", error))
    },
    goToAttention: (target) => controller.goToAttention(target),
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
    description: "只读查看 Harmes 团队的目标、成员、任务与协作记录；不会启动模型或改变团队状态。",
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
    description: "实时观察 Agent 团队：目标、成员、任务与协作记录（只读，不启动模型）",
    icon: "harmes:team",
    order: 20,
    // Requested width; the host owns the final side-region width (it may clamp to its own
    // minimum or restore a user-dragged width). Layouts stay readable from 320px upward.
    width: 360,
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

  // Native session-header entry: a compact pill matching the host's own header controls.
  // The host owns placement; `label`/`help` carry the accessible summary.
  entry = ctx.AddSlot({
    id: "team-status",
    at: "session.header",
    order: 20,
    render: (view, props) => {
      const sessionID = demo ? demoSessionID : (props.sessionId ?? "")
      const status = indicator.observe(sessionID)
      if (!status) return null
      // Prefix an explicit action verb so the header entry reads as a button, not a status badge.
      const text = props.compact ? `面板 · ${status.shortLabel}` : `查看团队面板 · ${status.label}`
      return ui.pill({
        text,
        icon: status.icon,
        ...(status.tone ? { tone: status.tone } : {}),
        label: status.title,
        help: status.title,
        onPress: view.Handler(() => {
          // Always target the host's live session id: the panel is opened for the session this
          // entry belongs to, even in demo mode where fixture data is keyed by `demoSessionID`.
          const sessionID = props.sessionId
          Layout.TogglePanel(PANEL_ID, sessionID ? { sessionId: sessionID } : undefined)
        }),
      })
    },
  })
})
