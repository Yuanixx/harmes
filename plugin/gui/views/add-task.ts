import type { PanelSnapshot } from "../model.ts"
import type { RenderContext } from "./types.ts"

export function canAddTask(ctx: RenderContext, snapshot: PanelSnapshot): boolean {
  const { state, requestedSessionID, actions } = ctx
  return !!actions.addTask && state.teamID === snapshot.teamID && state.sessionID === requestedSessionID &&
    !state.demo && snapshot.canAddTask === true && !state.addTaskBlockedReason && !state.addingTask
}

/** Only an authorized, connected manager gets an actionable control. */
export function renderAddTask(ctx: RenderContext, snapshot: PanelSnapshot): UiNode[] {
  const { state, view, ui, actions } = ctx
  if (state.demo) return []
  if (!canAddTask(ctx, snapshot)) {
    const text = state.addingTask ? "正在新增任务…" : state.addTaskBlockedReason
    return text ? [ui.text(text, { size: 12, color: "text-weak", wrap: true })] : []
  }
  return [ui.row({ w: "full", align: "center", gap: 8, wrap: true }, [
    ui.button({
      text: "新增任务", variant: "primary", label: "新增任务",
      help: "向当前团队发布开放任务，由成员自主认领。",
      onPress: view.Handler(() => actions.addTask?.(state.sessionID, snapshot.teamID)),
    }),
    ui.text("由团队成员自主认领", { size: 12, color: "text-weak", wrap: true }),
  ])]
}
