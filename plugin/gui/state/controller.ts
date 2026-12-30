/**
 * Harmes panel controller — host-agnostic state machine behind the team panel.
 *
 * The controller owns one session's view of the data source (real RPC adapter or fixture
 * adapter), the snapshot + incremental event sync, terminal-notice dedupe and the small amount
 * of UI state (screen, filters, selection). Only addTask can publish work, after explicit
 * confirmation in the manager session. Reads, navigation and reconnects never issue writes.
 */

import {
  EventStreamSync,
  isTerminalStatus,
  normalizeEvent,
  TerminalNoticeTracker,
  buildPanelView,
} from "../model.ts"
import type {
  ActivityFilter,
  ActivityKind,
  AttentionItem,
  LoadState,
  PanelDataSource,
  PanelEvent,
  PanelSnapshot,
  PanelTeamSummary,
  PanelView,
  TerminalNotice,
} from "../model.ts"

/** Single-main-panel + drilldown screens; there are no top tabs in this design. */
export type ScreenName = "home" | "member" | "tasks" | "activity" | "acceptance" | "resources" | "analysis" | "goal" | "issues"
export type ConnectionState = "connected" | "offline" | "demo" | "unknown"
export type Phase = "idle" | "loading" | "ready" | "empty" | "forbidden" | "error"
export type TaskStatusFilter = "all" | "open" | "claimed" | "done" | "verified"

export interface PanelUiState {
  sessionID: string
  demo: boolean
  phase: Phase
  scopeTeams: PanelTeamSummary[]
  teamID: string | null
  snapshot: PanelSnapshot | null
  view: PanelView | null
  events: PanelEvent[]
  connection: ConnectionState
  stale: boolean
  loading: boolean
  refreshing: boolean
  forbiddenMessage?: string
  errorMessage?: string
  refreshError?: string
  probeForbidden?: string
  screen: ScreenName
  /** Previous screens, most recent last, so every drilldown can return where it came from. */
  stack: ScreenName[]
  /** Reference time for relative labels (demo uses the fixture's last update, live uses now). */
  clock: number
  selectedTaskID: string | null
  taskDetailOpen: boolean
  selectedMemberID: string | null
  taskOwnerFilter: string
  taskHintsOnly: boolean
  taskStatusFilter: TaskStatusFilter
  showDependencyGraph: boolean
  /** True when the user expanded the truncated team objective on the home header. */
  objectiveExpanded: boolean
  expandedActivityKey: string | null
  focusedActivityKey: string | null
  activityMember: string
  activityKind: ActivityKind | "all"
  activityTaskID: string | null
  showUsageSamples: boolean
  notice: TerminalNotice | null
  lastRefreshAt: number
  eventsTruncated: boolean
  historyFloor: number
  revision: number
  addingTask: boolean
  addTaskBlockedReason?: string
}

/** Kept separate from the read adapter so fixtures and the status indicator have no writer. */
export interface TaskPublisher {
  canWrite(sessionID: string): boolean
  prompt(teamID: string): Promise<string | null | undefined>
  publish(input: { sessionID: string; teamID: string; title: string }): Promise<unknown>
  report(success: boolean, title: string, description: string): void
}

const taskErrors: Record<string, string> = {
  invalid_task: "请检查任务标题。",
  invalid_input: "请检查任务标题。",
  team_not_found: "找不到这个团队，请刷新面板。",
  team_not_running: "团队已暂停或结束，请刷新面板。",
  team_not_ongoing: "仅持续团队可以追加任务。",
  not_team_manager: "请在创建团队的管理器会话操作。",
  panel_forbidden: "当前会话无权发布任务。",
  verification_task_not_needed: "已有任务等待互验，请让队友直接验证。",
  budget_exhausted: "团队预算已用尽。",
  budget_wrap_up: "剩余预算仅用于收尾，不能发布新任务。",
}

export interface PanelControllerOptions {
  source: PanelDataSource
  publisher?: TaskPublisher
  demo?: boolean
  now?: () => number
  onChange?: () => void
  /** Called once per team per terminal transition (fresh notice only). */
  notify?: (notice: TerminalNotice) => void
  onNoticeKeys?: (keys: string[]) => void
  initialNoticeKeys?: string[]
  /** Demo only: a team the viewer is NOT allowed to read, to show the permission error. */
  probeTeamID?: string
  historyLimit?: number
  eventsPage?: number
}

export class PanelController {
  private source: PanelDataSource
  private publisher?: TaskPublisher
  private addingTask = false
  private demo: boolean
  private now: () => number
  private onChange?: () => void
  private notify?: (notice: TerminalNotice) => void
  private onNoticeKeys?: (keys: string[]) => void
  private probeTeamID?: string
  private historyLimit: number
  private eventsPage: number

  private notices: TerminalNoticeTracker

  private sessionID = ""
  private phase: Phase = "idle"
  private scopeTeams: PanelTeamSummary[] = []
  private teamID: string | null = null
  private manuallySelected = false
  private snapshot: PanelSnapshot | null = null
  private view: PanelView | null = null
  private sync: EventStreamSync | null = null
  private historyEvents: PanelEvent[] = []
  private liveEvents: PanelEvent[] = []
  private connection: ConnectionState
  private stale = false
  private loading = false
  private refreshing = false
  private refreshQueued = false
  private forbiddenMessage?: string
  private errorMessage?: string
  private refreshError?: string
  private probeForbidden?: string
  private screen: ScreenName = "home"
  private stack: ReturnType<PanelController["navigationState"]>[] = []
  private selectedTaskID: string | null = null
  private taskDetailOpen = false
  private taskFromLink = false
  private selectedMemberID: string | null = null
  private taskOwnerFilter = "all"
  private taskHintsOnly = false
  private taskStatusFilter: TaskStatusFilter = "all"
  private showDependencyGraph = false
  private objectiveExpanded = false
  private expandedActivityKey: string | null = null
  private focusedActivityKey: string | null = null
  private activityMember = "all"
  private activityKind: ActivityKind | "all" = "all"
  private activityTaskID: string | null = null
  private showUsageSamples = false
  private notice: TerminalNotice | null = null
  private noticeTimer?: ReturnType<typeof setTimeout>
  private lastRefreshAt = 0
  private eventsTruncated = false
  private historyFloor = 0
  private loadToken = 0
  private revision = 0
  private batch = 0
  private dirty = false

  constructor(options: PanelControllerOptions) {
    this.source = options.source
    this.publisher = options.publisher
    this.demo = options.demo === true
    this.now = options.now ?? (() => Date.now())
    this.onChange = options.onChange
    this.notify = options.notify
    this.onNoticeKeys = options.onNoticeKeys
    this.probeTeamID = options.probeTeamID
    this.historyLimit = Math.max(100, options.historyLimit ?? 2000)
    this.eventsPage = Math.max(50, options.eventsPage ?? 500)
    this.connection = this.demo ? "demo" : "unknown"
    this.notices = new TerminalNoticeTracker(options.initialNoticeKeys ?? [])
  }

  get revision_(): number {
    return this.revision
  }

  get demoMode(): boolean {
    return this.demo
  }

  /** True when the panel already holds (or is loading) data for this session. */
  isOpenFor(sessionID: string): boolean {
    return this.sessionID === sessionID && this.phase !== "idle"
  }

  state(): PanelUiState {
    const clock = this.demo ? (this.snapshot?.updatedAt || this.now()) : this.now()
    return {
      sessionID: this.sessionID,
      demo: this.demo,
      phase: this.phase,
      scopeTeams: this.scopeTeams,
      teamID: this.teamID,
      snapshot: this.snapshot,
      view: this.view,
      events: this.allEvents(),
      connection: this.connection,
      stale: this.stale,
      loading: this.loading,
      refreshing: this.refreshing,
      ...(this.forbiddenMessage !== undefined ? { forbiddenMessage: this.forbiddenMessage } : {}),
      ...(this.errorMessage !== undefined ? { errorMessage: this.errorMessage } : {}),
      ...(this.refreshError !== undefined ? { refreshError: this.refreshError } : {}),
      ...(this.probeForbidden !== undefined ? { probeForbidden: this.probeForbidden } : {}),
      ...this.navigationState(),
      stack: this.stack.map((frame) => frame.screen),
      clock,
      notice: this.notice,
      lastRefreshAt: this.lastRefreshAt,
      eventsTruncated: this.eventsTruncated,
      historyFloor: this.historyFloor,
      revision: this.revision,
      addingTask: this.addingTask,
      addTaskBlockedReason: this.addTaskBlockedReason(),
    }
  }

  /** Only navigation fields travel back in time; team data stays live. */
  private navigationState() {
    return {
      screen: this.screen,
      selectedTaskID: this.selectedTaskID,
      taskDetailOpen: this.taskDetailOpen,
      taskFromLink: this.taskFromLink,
      selectedMemberID: this.selectedMemberID,
      taskOwnerFilter: this.taskOwnerFilter,
      taskHintsOnly: this.taskHintsOnly,
      taskStatusFilter: this.taskStatusFilter,
      showDependencyGraph: this.showDependencyGraph,
      objectiveExpanded: this.objectiveExpanded,
      expandedActivityKey: this.expandedActivityKey,
      focusedActivityKey: this.focusedActivityKey,
      activityMember: this.activityMember,
      activityKind: this.activityKind,
      activityTaskID: this.activityTaskID,
      showUsageSamples: this.showUsageSamples,
    }
  }

  // ------------------------------------------------------------------ change notification

  private touch(): void {
    if (this.batch > 0) {
      this.dirty = true
      return
    }
    this.revision += 1
    this.onChange?.()
  }

  /** A pending history read may still own a batch when the user changes team or session. */
  private nextLoad(): number {
    this.addingTask = false
    this.batch = 0
    this.dirty = false
    return ++this.loadToken
  }

  private beginBatch(): void {
    this.batch += 1
  }

  private endBatch(token: number): void {
    if (token !== this.loadToken) return
    this.batch = Math.max(0, this.batch - 1)
    if (this.batch === 0 && this.dirty) {
      this.dirty = false
      this.revision += 1
      this.onChange?.()
    }
  }

  // ------------------------------------------------------------------ session lifecycle

  /** Loads the panel for a session. Safe to call repeatedly; reloads only when released. */
  async openSession(sessionID: string): Promise<void> {
    if (!sessionID) return
    if (this.sessionID === sessionID && this.phase !== "idle") return
    this.resetForSession(sessionID)
    this.source.setSession(sessionID)
    this.phase = "loading"
    this.touch()
    await this.loadScope()
  }

  private resetForSession(sessionID: string): void {
    this.nextLoad()
    this.manuallySelected = false
    this.sessionID = sessionID
    this.phase = "idle"
    this.scopeTeams = []
    this.teamID = null
    this.snapshot = null
    this.view = null
    this.sync = null
    this.historyEvents = []
    this.liveEvents = []
    this.stale = false
    this.loading = false
    this.refreshing = false
    this.refreshQueued = false
    this.forbiddenMessage = undefined
    this.errorMessage = undefined
    this.refreshError = undefined
    this.probeForbidden = undefined
    this.screen = "home"
    this.stack = []
    this.clearSelectionState()
    this.taskOwnerFilter = "all"
    this.taskHintsOnly = false
    this.taskStatusFilter = "all"
    this.showDependencyGraph = false
    this.activityMember = "all"
    this.activityKind = "all"
    this.activityTaskID = null
    this.showUsageSamples = false
    this.clearNotice()
    this.lastRefreshAt = 0
    this.eventsTruncated = false
    this.historyFloor = 0
  }

  /** Clears every piece of cross-team UI state so no previous team's selection survives. */
  private clearSelectionState(): void {
    this.selectedTaskID = null
    this.taskDetailOpen = false
    this.taskFromLink = false
    this.selectedMemberID = null
    this.expandedActivityKey = null
    this.focusedActivityKey = null
    this.objectiveExpanded = false
  }

  /** Releases data when the panel closes; a later open reloads from scratch. */
  release(): void {
    this.resetForSession("")
  }

  // ------------------------------------------------------------------ loading

  private async loadScope(preferredTeamID?: string): Promise<void> {
    const token = this.nextLoad()
    const result = await this.source.scope()
    if (result.status === "stale" || token !== this.loadToken) return
    if (result.status === "forbidden") {
      this.phase = "forbidden"
      this.forbiddenMessage = result.message
      this.loading = false
      this.touch()
      return
    }
    if (result.status === "error") {
      this.phase = "error"
      this.errorMessage = result.message
      this.loading = false
      this.touch()
      return
    }
    this.errorMessage = undefined
    this.scopeTeams = result.data.teams
    if (this.probeTeamID) void this.probePermission(token, this.probeTeamID)
    if (result.data.teams.length === 0) {
      this.phase = "empty"
      this.teamID = null
      this.snapshot = null
      this.view = null
      this.sync = null
      this.historyEvents = []
      this.liveEvents = []
      this.loading = false
      this.touch()
      return
    }
    const wanted =
      preferredTeamID && result.data.teams.some((team) => team.teamID === preferredTeamID)
        ? preferredTeamID
        : this.teamID && result.data.teams.some((team) => team.teamID === this.teamID)
          ? this.teamID
          : result.data.teams[0].teamID
    await this.loadTeam(wanted)
  }

  /** Demo helper: requests a team the viewer cannot read to surface the real forbidden error. */
  private async probePermission(token: number, teamID: string): Promise<void> {
    const result = await this.source.snapshot(teamID)
    if (token !== this.loadToken) return
    if (result.status === "forbidden") {
      this.probeForbidden = result.message
      this.touch()
    }
  }

  async loadTeam(teamID: string): Promise<void> {
    const token = this.nextLoad()
    this.teamID = teamID
    this.snapshot = null
    this.view = null
    this.sync = null
    this.historyEvents = []
    this.liveEvents = []
    this.screen = "home"
    this.stack = []
    this.clearSelectionState()
    this.activityTaskID = null
    this.activityMember = "all"
    this.activityKind = "all"
    this.taskOwnerFilter = "all"
    this.taskHintsOnly = false
    this.taskStatusFilter = "all"
    this.showDependencyGraph = false
    this.showUsageSamples = false
    this.clearNotice()
    this.eventsTruncated = false
    this.historyFloor = 0
    this.forbiddenMessage = undefined
    this.errorMessage = undefined
    this.refreshError = undefined
    this.stale = false
    this.loading = true
    this.refreshing = false
    this.refreshQueued = false
    this.touch()

    const snapRes = await this.source.snapshot(teamID)
    if (snapRes.status === "stale" || token !== this.loadToken) return
    if (snapRes.status === "forbidden") {
      this.phase = "forbidden"
      this.forbiddenMessage = snapRes.message
      this.loading = false
      this.touch()
      return
    }
    if (snapRes.status === "error") {
      this.phase = "error"
      this.errorMessage = snapRes.message
      this.loading = false
      this.touch()
      return
    }
    const snapshot = snapRes.data.snapshot
    this.snapshot = snapshot
    this.sync = EventStreamSync.fromSnapshot(snapshot)
    this.phase = "ready"
    this.loading = false
    this.lastRefreshAt = this.now()
    // A member's own session opens their work directly. Back still leads to team home.
    const access = this.scopeTeams.find((team) => team.teamID === teamID)
    if (access?.role === "member" && access.memberID && snapshot.members.some((m) => m.id === access.memberID)) {
      this.pushScreen("member")
      this.selectedMemberID = access.memberID
    }
    // Opening an already finished team is a history read. Only fixtures preview the alert.
    if (this.demo) this.observeTerminal(snapshot)
    this.beginBatch()
    try {
      await this.loadHistory(token, teamID, snapshot.eventSeq)
    } finally {
      this.endBatch(token)
    }
    if (token !== this.loadToken) return
    this.recompute()
    this.touch()
  }

  /** Fetches the recent event window ending at the snapshot, and feeds newer ones to the sync. */
  private async loadHistory(token: number, teamID: string, eventSeq: number): Promise<void> {
    const limit = this.historyLimit
    const after = Math.max(0, eventSeq - limit)
    const res = await this.source.events(teamID, after, limit)
    if (res.status === "stale" || token !== this.loadToken) return
    if (res.status === "forbidden" || res.status === "error") {
      this.refreshError = res.message
      return
    }
    if (this.teamID !== teamID) return
    const history: PanelEvent[] = []
    const newer: PanelEvent[] = []
    for (const event of res.data.events) {
      if (event.teamID !== teamID) continue
      if (event.seq <= eventSeq) history.push(event)
      else newer.push(event)
    }
    history.sort((a, b) => a.seq - b.seq)
    this.historyEvents = history
    this.eventsTruncated = res.data.truncated || after > 0
    this.historyFloor = after
    for (const event of newer) this.receiveEvent(event)
  }

  // ------------------------------------------------------------------ live events & sync

  private allEvents(): PanelEvent[] {
    const bySeq = new Map<number, PanelEvent>()
    for (const event of this.historyEvents) bySeq.set(event.seq, event)
    for (const event of this.liveEvents) bySeq.set(event.seq, event)
    return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
  }

  private recompute(): void {
    if (!this.snapshot) {
      this.view = null
      return
    }
    const filter: ActivityFilter = {
      kind: this.activityKind,
      ...(this.activityMember !== "all" ? { memberID: this.activityMember } : {}),
      ...(this.activityTaskID ? { taskID: this.activityTaskID } : {}),
      showUsageSamples: this.showUsageSamples,
    }
    this.view = buildPanelView(this.snapshot, this.allEvents(), filter)
  }

  /** Discover new teams through session scope before loading any of their data. */
  receiveEvent(raw: unknown): void {
    const event = !this.demo && this.phase !== "idle" ? normalizeEvent(raw) : null
    if (event && (event.type === "team.created" || event.type === "team.bootstrapped") &&
        event.teamID !== this.teamID && !this.scopeTeams.some((team) => team.teamID === event.teamID)) {
      const token = this.loadToken
      void this.source.scope().then((result) => {
        if (token !== this.loadToken || result.status !== "ok" || result.data.sessionID !== this.sessionID) return
        if (!result.data.teams.some((team) => team.teamID === event.teamID)) return
        this.scopeTeams = result.data.teams
        if (this.phase === "empty" || (this.phase === "error" && !this.teamID) ||
            (!this.manuallySelected && this.screen === "home" && this.snapshot && isTerminalStatus(this.snapshot.status))) {
          return this.loadTeam(event.teamID)
        }
        this.touch()
      })
      return
    }
    if (!this.sync) return
    const res = this.sync.receive(raw)
    // A pending gap can keep needsRefresh true even for duplicates replayed by loadHistory.
    if (!res.accepted.length && !res.outOfOrder) return
    if (res.accepted.length > 0) {
      this.liveEvents.push(...res.accepted)
      if (this.liveEvents.length > this.historyLimit * 2) this.liveEvents = this.liveEvents.slice(-this.historyLimit)
      this.recompute()
      this.touch()
    }
    if (res.needsRefresh || (!this.demo && res.accepted.length > 0)) this.scheduleRefresh()
  }

  /** Coalesce live changes into one snapshot fetch at a time, with at most one queued follow-up. */
  private scheduleRefresh(): void {
    const sync = this.sync
    if (!sync || !this.snapshot) return
    if (this.refreshing) {
      this.refreshQueued = true
      return
    }
    if (!sync.requestRefresh()) return
    this.refreshing = true
    void this.refreshSnapshot().finally(() => {
      if (this.sync !== sync) return
      sync.refreshRequested = false
      this.refreshing = false
      if (this.refreshQueued) {
        this.refreshQueued = false
        this.scheduleRefresh()
      }
    })
  }

  async refreshSnapshot(): Promise<void> {
    const teamID = this.teamID
    const token = this.loadToken
    if (!teamID || !this.sync) return
    const res = await this.source.snapshot(teamID)
    if (res.status === "stale" || token !== this.loadToken || this.teamID !== teamID) return
    if (res.status === "forbidden") {
      this.phase = "forbidden"
      this.forbiddenMessage = res.message
      this.clearNotice()
      this.snapshot = null
      this.view = null
      this.sync = null
      this.refreshing = false
      this.refreshQueued = false
      this.touch()
      return
    }
    if (res.status === "error") {
      this.refreshError = res.message
      this.touch()
      return
    }
    const previous = this.snapshot
    const snapshot = res.data.snapshot
    this.snapshot = snapshot
    const drained = this.sync.applySnapshot(snapshot)
    const merged = [...this.liveEvents.filter((event) => event.seq > snapshot.eventSeq), ...drained]
    const bySeq = new Map<number, PanelEvent>()
    for (const event of merged) bySeq.set(event.seq, event)
    this.liveEvents = [...bySeq.values()].sort((a, b) => a.seq - b.seq)
    this.lastRefreshAt = this.now()
    this.refreshError = undefined
    if (previous?.status !== snapshot.status) this.observeTerminal(snapshot)
    this.beginBatch()
    try {
      await this.loadHistory(token, teamID, snapshot.eventSeq)
    } finally {
      this.endBatch(token)
    }
    if (token !== this.loadToken || this.teamID !== teamID) return
    this.recompute()
    this.touch()
  }

  /** Pulls events after the snapshot in pages (used after reconnect). */
  private async catchUp(token: number, teamID: string): Promise<void> {
    let cursor = this.snapshot?.eventSeq ?? 0
    for (let page = 0; page < 6; page++) {
      const res = await this.source.events(teamID, cursor, this.eventsPage)
      if (res.status !== "ok" || token !== this.loadToken || this.teamID !== teamID) return
      const events = res.data.events.filter((event) => event.teamID === teamID && event.seq > cursor)
      for (const event of events) this.receiveEvent(event)
      if (events.length === 0) return
      cursor = Math.max(cursor, ...events.map((event) => event.seq))
      if (res.data.events.length < this.eventsPage) return
    }
  }

  /** Called on connection changes. Offline keeps the last snapshot marked stale; reconnect resyncs once. */
  setConnected(connected: boolean): void {
    if (this.demo) {
      this.connection = "demo"
      return
    }
    const wasOffline = this.connection === "offline"
    this.connection = connected ? "connected" : "offline"
    if (this.sync) this.sync.markStale(!connected)
    this.stale = !connected && this.snapshot !== null
    this.touch()
    if (!connected || !wasOffline) return
    if (this.teamID && this.phase === "ready") void this.resync()
    else if (!this.loading && (this.phase === "error" || this.phase === "empty")) void this.refresh()
  }

  async resync(): Promise<void> {
    const teamID = this.teamID
    const token = this.loadToken
    if (!teamID || !this.sync) return
    this.beginBatch()
    try {
      await this.refreshSnapshot()
      if (token === this.loadToken && this.teamID === teamID) await this.catchUp(token, teamID)
    } finally {
      this.endBatch(token)
    }
    if (token === this.loadToken && this.teamID === teamID) {
      this.recompute()
      this.touch()
      void this.refreshScopeQuietly(token)
    }
  }

  private async refreshScopeQuietly(token: number): Promise<void> {
    const result: LoadState<{ sessionID: string; teams: PanelTeamSummary[] }> = await this.source.scope()
    if (token !== this.loadToken || result.status !== "ok" || result.data.sessionID !== this.sessionID) return
    this.scopeTeams = result.data.teams
    this.touch()
  }

  /** Manual refresh (button / `r` key): invalidates in-flight reads and reloads snapshot + events. */
  async refresh(): Promise<void> {
    if (this.phase !== "ready" || !this.teamID) {
      this.loading = true
      this.touch()
      await this.loadScope(this.teamID ?? undefined)
      return
    }
    const token = this.loadToken
    const teamID = this.teamID
    this.source.invalidate()
    this.loading = true
    this.refreshError = undefined
    this.touch()
    void this.refreshScopeQuietly(token)
    this.beginBatch()
    try {
      await this.refreshSnapshot()
      if (token === this.loadToken && this.teamID === teamID) await this.catchUp(token, teamID)
    } finally {
      this.endBatch(token)
    }
    if (token !== this.loadToken || this.teamID !== teamID) return
    this.recompute()
    this.loading = false
    this.touch()
  }

  // ------------------------------------------------------------------ terminal notice

  private observeTerminal(snapshot: PanelSnapshot): void {
    this.clearNotice()
    const fresh = this.notices.observe(snapshot)
    if (!fresh) return
    this.notice = fresh
    this.noticeTimer = setTimeout(() => {
      // A callback already queued before cancellation must not dismiss a newer team's notice.
      if (this.notice === fresh) this.dismissNotice()
    }, 2000)
    this.notify?.(fresh)
    this.onNoticeKeys?.(this.notices.keys())
  }

  private clearNotice(): void {
    if (this.noticeTimer !== undefined) clearTimeout(this.noticeTimer)
    this.noticeTimer = undefined
    this.notice = null
  }

  dismissNotice(): void {
    if (!this.notice) return
    this.notices.dismiss(this.notice.key)
    this.clearNotice()
    this.touch()
  }

  // ------------------------------------------------------------------ user actions

  private addTaskBlockedReason(): string | undefined {
    const snapshot = this.snapshot
    if (this.demo) return "演示数据仅供查看。"
    if (this.phase !== "ready" || !snapshot || !this.teamID || this.teamID !== snapshot.teamID ||
        !this.sessionID || this.source.sessionID() !== this.sessionID) return "请等待团队数据载入。"
    const access = this.scopeTeams.find((team) => team.teamID === this.teamID)
    if (access?.role !== "manager") return "仅创建团队的管理器会话可新增任务。"
    if (snapshot.status === "paused") return "团队已暂停，恢复后可新增任务。"
    if (snapshot.status !== "running") return "团队未在运行，无法新增任务。"
    if (snapshot.manager?.ongoing !== true) return "仅持续团队可新增任务。"
    if (this.connection !== "connected" || this.stale) return "连接恢复后才能新增任务。"
    if (this.loading || this.refreshError) return "请刷新团队状态后再新增任务。"
    if (snapshot.canAddTask === false) return "团队当前无法新增任务，请检查剩余预算。"
    if (snapshot.canAddTask !== true || !this.publisher?.canWrite(this.sessionID)) return "当前会话仅可查看团队。"
    return undefined
  }

  /** Capture the originating frame. A delayed click or prompt must never target another team. */
  async addTask(sessionID: string, teamID: string): Promise<void> {
    const publisher = this.publisher
    const token = this.loadToken
    const current = () => token === this.loadToken && sessionID === this.sessionID && teamID === this.teamID
    if (!publisher || this.addingTask || !current() || this.addTaskBlockedReason()) return
    this.addingTask = true
    this.touch()
    let submitted = false
    const uncertain = "请刷新任务列表，核对后再决定是否重新发布。"
    try {
      const input = await publisher.prompt(teamID)
      if (!current() || input == null) return
      const title = input.trim()
      const reason = this.addTaskBlockedReason()
      if (reason || !title) {
        publisher.report(false, "未发布任务", reason ?? "任务标题不能为空。")
        return
      }
      submitted = true
      const response = await publisher.publish({ sessionID, teamID, title })
      if (!current()) return
      const result = response as { ok?: unknown; teamID?: unknown; taskID?: unknown; error?: { code?: unknown } } | null
      if (result?.ok !== true || result.teamID !== teamID || typeof result.taskID !== "string" || !result.taskID) {
        const code = result?.error?.code
        const message = typeof code === "string" && Object.hasOwn(taskErrors, code) ? taskErrors[code] : undefined
        publisher.report(false, message ? "未发布任务" : "暂无法确认发布结果", message ?? uncertain)
        return
      }
      const taskID = result.taskID
      // Invalidate any earlier reads started by the task.created event. Retry reads only.
      try {
        await this.refresh()
      } catch {
        if (current()) this.loading = false
      }
      if (!current()) return
      if (this.snapshot?.tasks.some((task) => task.id === taskID)) {
        this.openTask(taskID)
        this.clearTaskFilters()
        publisher.report(true, "任务已发布", "已加入原团队，由成员自主认领。")
      } else {
        publisher.report(true, "任务已发布", "暂未同步任务详情，请刷新查看，无需重复发布。")
      }
    } catch {
      if (current()) publisher.report(false, submitted ? "暂无法确认发布结果" : "未发布任务",
        submitted ? uncertain : "无法打开输入框，请稍后再试。")
    } finally {
      if (current()) {
        this.addingTask = false
        this.touch()
      }
    }
  }

  async switchTeam(teamID: string): Promise<void> {
    if (!teamID || teamID === this.teamID) return
    if (!this.scopeTeams.some((team) => team.teamID === teamID)) return
    this.manuallySelected = true
    await this.loadTeam(teamID)
  }

  private pushScreen(next: ScreenName): void {
    if (this.screen === next) return
    this.stack.push(this.navigationState())
    this.screen = next
  }

  /** Returns to the team home screen and clears the drilldown stack. */
  goHome(): void {
    if (this.screen === "home" && this.stack.length === 0) return
    this.screen = "home"
    this.stack = []
    this.selectedMemberID = null
    this.taskDetailOpen = false
    this.taskFromLink = false
    this.touch()
  }

  /** Pops one drilldown screen; the home screen is the floor. */
  back(): void {
    const prev = this.stack.pop()
    if (!prev) return this.goHome()
    Object.assign(this, prev)
    this.recompute()
    this.touch()
  }

  selectTask(taskID: string | null): void {
    if (taskID !== null && this.snapshot && !this.snapshot.tasks.some((task) => task.id === taskID)) return
    if (this.selectedTaskID === taskID && this.taskDetailOpen === (taskID !== null)) return
    this.selectedTaskID = taskID
    this.taskDetailOpen = taskID !== null
    this.taskFromLink = false
    this.touch()
  }

  /** Linked details return to their source; list selections stay highlighted on narrow layouts. */
  closeTaskDetail(): void {
    if (!this.taskDetailOpen) return
    if (this.taskFromLink) return this.back()
    this.taskDetailOpen = false
    this.touch()
  }

  /** Opens a task's detail screen from anywhere (member, activity, attention item). */
  openTask(taskID: string): void {
    if (this.snapshot && !this.snapshot.tasks.some((task) => task.id === taskID)) return
    // Home task cards lead into the list. Following dependencies keeps the original entry point.
    const fromLink = this.screen === "tasks" ? this.taskFromLink : this.screen !== "home"
    this.pushScreen("tasks")
    this.taskFromLink = fromLink
    this.selectedTaskID = taskID
    this.taskDetailOpen = true
    this.touch()
  }

  /** Opens the full task list from home/footer with filters reset (member links set their own). */
  openTasks(): void {
    this.pushScreen("tasks")
    this.taskFromLink = false
    this.selectedTaskID = null
    this.taskDetailOpen = false
    this.taskOwnerFilter = "all"
    this.taskStatusFilter = "all"
    this.taskHintsOnly = false
    this.touch()
  }

  /** Opens one member's detail screen. */
  openMember(memberID: string): void {
    if (this.snapshot && !this.snapshot.members.some((member) => member.id === memberID)) return
    if (this.screen === "member" && this.selectedMemberID === memberID) return
    if (this.screen === "member") this.stack.push(this.navigationState())
    else this.pushScreen("member")
    this.selectedMemberID = memberID
    this.touch()
  }

  /** Opens the task list filtered to one member's tasks. */
  openMemberTasks(memberID: string): void {
    if (this.snapshot && !this.snapshot.members.some((member) => member.id === memberID)) return
    this.pushScreen("tasks")
    this.taskFromLink = false
    this.taskOwnerFilter = memberID
    this.taskStatusFilter = "all"
    this.taskHintsOnly = false
    this.selectedTaskID = null
    this.taskDetailOpen = false
    this.touch()
  }

  /** Opens the full activity screen with no filters. */
  openActivity(): void {
    this.openActivityItem("")
  }

  /** A link opens the full feed with the target expanded and brought to the top. */
  openActivityItem(key: string): void {
    if (this.screen === "activity" && key) this.stack.push(this.navigationState())
    this.pushScreen("activity")
    this.activityMember = "all"
    this.activityKind = "all"
    this.activityTaskID = null
    this.focusedActivityKey = this.expandedActivityKey = key || null
    this.recompute()
    this.touch()
  }

  /** Opens the activity feed filtered to messages this member sent or received. */
  openMemberActivity(memberID: string): void {
    if (this.snapshot && !this.snapshot.members.some((member) => member.id === memberID)) return
    this.pushScreen("activity")
    this.activityMember = memberID
    this.activityKind = "all"
    this.activityTaskID = null
    this.expandedActivityKey = null
    this.focusedActivityKey = null
    this.recompute()
    this.touch()
  }

  openAcceptance(): void {
    this.pushScreen("acceptance")
    this.touch()
  }

  openResources(): void {
    this.pushScreen("resources")
    this.touch()
  }

  openAnalysis(): void {
    this.pushScreen("analysis")
    this.touch()
  }

  openGoal(): void {
    this.pushScreen("goal")
    this.touch()
  }

  openIssues(): void {
    this.pushScreen("issues")
    this.touch()
  }

  toggleActivityItem(key: string): void {
    const next = this.expandedActivityKey === key ? null : key
    if (next === this.expandedActivityKey) return
    this.expandedActivityKey = next
    this.focusedActivityKey = null
    this.touch()
  }

  setTaskOwnerFilter(owner: string): void {
    if (this.taskOwnerFilter === owner) return
    this.taskOwnerFilter = owner
    this.touch()
  }

  setTaskStatusFilter(status: TaskStatusFilter): void {
    if (this.taskStatusFilter === status) return
    this.taskStatusFilter = status
    this.touch()
  }

  toggleTaskHintsOnly(): void {
    this.taskHintsOnly = !this.taskHintsOnly
    this.touch()
  }

  /** Restores every task filter so a jump target excluded by a filter becomes visible again. */
  clearTaskFilters(): void {
    if (this.taskOwnerFilter === "all" && !this.taskHintsOnly && this.taskStatusFilter === "all") return
    this.taskOwnerFilter = "all"
    this.taskHintsOnly = false
    this.taskStatusFilter = "all"
    this.touch()
  }

  toggleDependencyGraph(): void {
    this.showDependencyGraph = !this.showDependencyGraph
    this.touch()
  }

  /** Expands or collapses the full team objective behind the short home title. */
  toggleObjective(): void {
    this.objectiveExpanded = !this.objectiveExpanded
    this.touch()
  }

  setActivityMember(memberID: string): void {
    if (this.activityMember === memberID) return
    this.focusedActivityKey = null
    this.activityMember = memberID
    this.recompute()
    this.touch()
  }

  setActivityKind(kind: ActivityKind | "all"): void {
    if (this.activityKind === kind) return
    this.focusedActivityKey = null
    this.activityKind = kind
    this.recompute()
    this.touch()
  }

  setActivityTask(taskID: string | null): void {
    if (this.activityTaskID === taskID) return
    this.focusedActivityKey = null
    this.activityTaskID = taskID
    this.recompute()
    this.touch()
  }

  toggleUsageSamples(): void {
    this.focusedActivityKey = null
    this.showUsageSamples = !this.showUsageSamples
    this.recompute()
    this.touch()
  }

  /** Clears member/kind/task filters on the activity screen. */
  clearActivityFilters(): void {
    if (!this.focusedActivityKey && this.activityMember === "all" && this.activityKind === "all" && this.activityTaskID === null) return
    this.focusedActivityKey = null
    this.activityMember = "all"
    this.activityKind = "all"
    this.activityTaskID = null
    this.expandedActivityKey = null
    this.recompute()
    this.touch()
  }

  /** Follows an attention item to the screen that explains and resolves it. */
  goToAttention(target: NonNullable<AttentionItem["target"]>): void {
    switch (target.screen) {
      case "member":
        if (target.id) this.openMember(target.id)
        else this.goHome()
        return
      case "tasks":
        if (target.id) this.openTask(target.id)
        else this.openTasks()
        return
      case "activity":
        this.pushScreen("activity")
        this.activityMember = "all"
        this.activityKind = "all"
        this.activityTaskID = target.id && target.id !== "budget" ? target.id : null
        this.expandedActivityKey = null
        this.focusedActivityKey = null
        this.recompute()
        this.touch()
        return
      case "resources":
        this.openResources()
        return
      case "acceptance":
        this.openAcceptance()
        return
      case "goal":
        this.openGoal()
        return
      case "issues":
        this.openIssues()
        return
      case "home":
      default:
        this.goHome()
        return
    }
  }

  /** Opens the activity timeline filtered to one task (from the task detail). */
  showTaskActivity(taskID: string): void {
    this.pushScreen("activity")
    this.activityTaskID = taskID
    this.activityMember = "all"
    this.activityKind = "all"
    this.expandedActivityKey = null
    this.focusedActivityKey = null
    this.recompute()
    this.touch()
  }

  copySummaryText(): string {
    return this.view?.result.summaryText ?? ""
  }
}
