import type { TaskStatusFilter, PanelUiState } from "../state/controller.ts"
import type { ActivityKind, AttentionItem } from "../model.ts"

export interface RenderActions {
  back(): void
  goHome(): void
  selectTeam(teamID: string): void
  selectTask(taskID: string | null): void
  closeTaskDetail(): void
  openTask(taskID: string): void
  addTask?(sessionID: string, teamID: string): void
  openTasks(): void
  openMemberTasks(memberID: string): void
  openMember(memberID: string): void
  openMemberActivity(memberID: string): void
  openActivity(): void
  openActivityItem(key: string): void
  showTaskActivity(taskID: string): void
  openAcceptance(): void
  openResources(): void
  openAnalysis(): void
  openGoal(): void
  openIssues(): void
  toggleActivityItem(key: string): void
  setTaskOwnerFilter(owner: string): void
  setTaskStatusFilter(status: TaskStatusFilter): void
  toggleTaskHintsOnly(): void
  clearTaskFilters(): void
  toggleDependencyGraph(): void
  toggleObjective(): void
  setActivityMember(memberID: string): void
  setActivityKind(kind: ActivityKind | "all"): void
  setActivityTask(taskID: string | null): void
  clearActivityFilters(): void
  toggleUsageSamples(): void
  dismissNotice(): void
  refresh(): void
  goToAttention(target: NonNullable<AttentionItem["target"]>): void
  copySummary(): void
  retry(): void
}

/** Everything a view needs to build a frame. Pure data + the injected host `ui` library. */
export interface RenderContext {
  ui: UiLibrary
  view: View
  width: number
  height: number
  placement: "side" | "mobile"
  /** The session the host asked for (props.sessionId, or the demo scenario's session). */
  requestedSessionID: string
  state: PanelUiState
  actions: RenderActions
}

export function isNarrow(ctx: RenderContext): boolean {
  return ctx.width < 480
}

export function isWide(ctx: RenderContext): boolean {
  return ctx.width >= 900
}
