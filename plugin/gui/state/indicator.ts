/**
 * Lightweight, session-scoped controller behind the native composer pill.
 *
 * It reads only `panelScope` through its own data source (never `panelSnapshot` / `panelEvents`),
 * refreshes on relevant live events (coalesced by the injected scheduler, no polling) and keeps
 * its lifetime independent from the panel: closing the panel releases `PanelController` state,
 * while the pill keeps showing current status for the active session.
 * The host's single `Server.OnEvent` connection forwards events to both controllers.
 */

import type { IndicatorPillView, PanelDataSource, PanelTeamSummary } from "../model.ts"
import { buildIndicatorView, normalizeEvent } from "../model.ts"

export interface IndicatorControllerOptions {
  source: PanelDataSource
  demo?: boolean
  /** Initial server connection state; the host passes `Server.IsLive()`. Defaults to true. */
  connected?: boolean
  /** Defers/coalesces refreshes; the host passes a `task.spawn`/`task.wait(0)` scheduler. */
  schedule?: (run: () => void) => void
  onChange?: (view: IndicatorPillView | null) => void
}

type IndicatorPhase = "idle" | "loading" | "ready" | "hidden" | "error" | "offline"

// Keep the panel reachable without exposing cached team data or transport error details.
const scopeErrorView: IndicatorPillView = {
  label: "读取失败",
  shortLabel: "重试",
  icon: "harmes:team",
  tone: "warning",
  title: "Harmes 团队读取失败，点击打开面板重试",
}

/** Event families that can change scope counts, status, title objective or budget shown by the pill. */
function affectsIndicator(type: string): boolean {
  if (
    type.startsWith("team.") ||
    type.startsWith("task.") ||
    type.startsWith("budget.") ||
    type.startsWith("usage.") ||
    type.startsWith("goal.")
  ) {
    return true
  }
  return (
    type === "member.joined" ||
    type === "member.unavailable" ||
    type === "member.recovered" ||
    type === "member.offline" ||
    type === "member.busy" ||
    type === "member.idle" ||
    type === "member.resumed" ||
    type === "member.interrupted"
  )
}

function sameView(a: IndicatorPillView | null, b: IndicatorPillView | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.label === b.label && a.icon === b.icon && a.tone === b.tone && a.title === b.title
}

export class IndicatorController {
  private readonly source: PanelDataSource
  private readonly demo: boolean
  private readonly schedule: (run: () => void) => void
  private readonly onChange?: (view: IndicatorPillView | null) => void
  private sessionID = ""
  private phase: IndicatorPhase = "idle"
  private teams: PanelTeamSummary[] = []
  private view: IndicatorPillView | null = null
  private connected: boolean
  private scheduled = false
  private loading = false
  private queued = false
  private loadToken = 0

  constructor(options: IndicatorControllerOptions) {
    this.source = options.source
    this.demo = options.demo === true
    this.connected = options.connected !== false
    this.schedule = options.schedule ?? ((run) => { void Promise.resolve().then(run) })
    this.onChange = options.onChange
    if (!this.connected) this.phase = "offline"
  }

  /** Synchronous read used by `ComposerPillSpec.show`; first call for a session schedules a load. */
  observe(sessionID: string): IndicatorPillView | null {
    const next = typeof sessionID === "string" ? sessionID : ""
    if (!next) return null
    if (next !== this.sessionID) {
      this.sessionID = next
      this.teams = []
      this.loadToken += 1
      this.scheduled = false
      this.loading = false
      this.queued = false
      this.view = null
      this.source.setSession(next)
      this.phase = this.connected ? "loading" : "offline"
      if (this.connected) this.scheduleRefresh()
      return null
    }
    return this.connected ? this.view : null
  }

  /** Current phase (`loading`/`ready`/`hidden`/`offline`); exposed for diagnostics and tests. */
  state(): { sessionID: string; phase: IndicatorPhase; connected: boolean; view: IndicatorPillView | null } {
    return { sessionID: this.sessionID, phase: this.phase, connected: this.connected, view: this.view }
  }

  /** Applies one live event envelope; irrelevant teams/events are ignored before scheduling. */
  receiveEvent(raw: unknown): void {
    if (!this.sessionID) return
    const event = normalizeEvent(raw)
    if (!event) return
    const known = this.teams.some((team) => team.teamID === event.teamID)
    if (known) {
      if (affectsIndicator(event.type)) this.scheduleRefresh()
      return
    }
    // A newly created team (or a retry after an early/empty scope) may not be known yet.
    if (event.type === "team.created" || event.type === "team.bootstrapped") {
      this.scheduleRefresh()
      return
    }
    // Before the first scope result lands, an event can race the initial read; queue a follow-up.
    // After a transient scope error, a relevant event retries the scope read.
    // Once loaded empty ("hidden") or forbidden, unknown-team events are ignored (other sessions).
    if (
      (this.phase === "loading" || this.phase === "idle" || this.phase === "error") &&
      affectsIndicator(event.type)
    ) {
      this.scheduleRefresh()
    }
  }

  /** Connection changes are event-driven: offline hides the pill, reconnect reloads once. */
  setConnected(connected: boolean): void {
    if (this.demo) return
    const next = !!connected
    if (next === this.connected) return
    this.connected = next
    this.loadToken += 1
    this.scheduled = false
    this.loading = false
    this.queued = false
    this.teams = []
    if (!next) {
      this.phase = "offline"
      this.setView(null)
      return
    }
    if (this.sessionID) {
      this.phase = "loading"
      this.setView(null)
      this.scheduleRefresh()
    }
  }

  private scheduleRefresh(): void {
    if (!this.connected || !this.sessionID) return
    if (this.loading) {
      this.queued = true
      return
    }
    if (this.scheduled) return
    this.scheduled = true
    const session = this.sessionID
    const token = this.loadToken
    this.schedule(() => {
      if (session !== this.sessionID || token !== this.loadToken) return
      this.scheduled = false
      if (!this.connected) return
      void this.loadScope(session, token)
    })
  }

  private async loadScope(session: string, token: number): Promise<void> {
    if (this.loading) {
      this.queued = true
      return
    }
    this.loading = true
    try {
      const res = await this.source.scope()
      if (token !== this.loadToken || session !== this.sessionID || !this.connected) return
      if (res.status === "ok" && res.data.sessionID === session) {
        this.teams = Array.isArray(res.data.teams) ? res.data.teams : []
        this.phase = this.teams.length > 0 ? "ready" : "hidden"
        this.setView(buildIndicatorView(this.teams, { demo: this.demo }))
        return
      }
      if (res.status === "forbidden") {
        this.teams = []
        this.phase = "hidden"
        this.setView(null)
        return
      }
      // Stale and mismatched results stay hidden; a later relevant event can retry.
      this.teams = []
      this.phase = "error"
      this.setView(res.status === "error" ? scopeErrorView : null)
    } catch {
      if (token === this.loadToken && session === this.sessionID && this.connected) {
        this.teams = []
        this.phase = "error"
        this.setView(scopeErrorView)
      }
    } finally {
      if (token === this.loadToken) {
        this.loading = false
        if (this.queued) {
          this.queued = false
          this.scheduleRefresh()
        }
      }
    }
  }

  private setView(next: IndicatorPillView | null): void {
    if (sameView(this.view, next)) return
    this.view = next
    this.onChange?.(next)
  }
}
