/**
 * Tasks: four real statuses (open / claimed / done / verified) plus additive hints
 * (blocked, owner offline, unmet dependency, missing evidence, overlap, lock). Hints never
 * invent a new status. The panel is read-only: there is no "verify for member" button.
 */

import { formatClock, taskStatusView, type PanelSnapshot, type TaskCard, type TasksView } from "../model.ts"
import type { RenderContext } from "./types.ts"
import { badge, bodyText, card, emptyLine, metaText, sectionTitle, toneColor, truncate } from "./shared.ts"

function taskHints(ctx: RenderContext, task: TaskCard): UiNode[] {
  const { ui } = ctx
  const out: UiNode[] = []
  if (task.blocked) out.push(badge(ui, "阻塞", "warning"))
  for (const dep of task.depsPending) out.push(badge(ui, `依赖未满足：${dep}`, "warning"))
  if (task.ownerOffline) out.push(badge(ui, "负责人离线", "danger"))
  for (const hint of task.hints) {
    if (
      hint.startsWith("依赖未满足") ||
      hint === "负责人离线" ||
      hint === "完成证据缺失" ||
      hint === "验证证据缺失"
    ) {
      continue
    }
    out.push(badge(ui, hint, "warning"))
  }
  if (task.evidenceMissing.summary || task.evidenceMissing.evidence) out.push(badge(ui, "完成证据缺失", "warning"))
  if (task.evidenceMissing.verification) out.push(badge(ui, "验证证据缺失", "warning"))
  if (task.overlapWith.length > 0) out.push(badge(ui, `疑似重叠：${task.overlapWith.join("、")}`, "warning"))
  if (task.locks.length > 0) out.push(badge(ui, `协作锁 ${task.locks.length}`, "neutral", { icon: "lock" }))
  return out
}

function matchesOwner(task: TaskCard, owner: string): boolean {
  if (owner === "all") return true
  if (owner === "unassigned") return !task.owner
  return task.owner === owner
}

function hasAnyHint(task: TaskCard): boolean {
  return task.hints.length > 0 || task.overlapWith.length > 0 || task.locks.length > 0 || task.ownerOffline || task.blocked
}

function renderTaskCard(ctx: RenderContext, task: TaskCard, selected: boolean, narrow: boolean): UiNode {
  const { ui, view, actions } = ctx
  const hints = taskHints(ctx, task)
  return ui.frame(
    {
      w: "full",
      direction: "col",
      gap: 4,
      pad: 8,
      radius: 6,
      fill: selected ? "surface-selected" : "surface-2",
      hover: "surface-hover",
      border: selected ? "border-strong" : "border-weak",
      borderWidth: 1,
      focusable: true,
      role: "button",
      selected,
      label: `任务 ${task.id} ${task.title}，${taskStatusView(task.status).label}`,
      onPress: view.Handler(() => actions.selectTask(selected ? null : task.id)),
    },
    [
      ui.row({ w: "full", align: "start", gap: 6 }, [
        ui.text(task.id, { size: 12, color: "text-weaker", mono: true }),
        ui.text(task.title, { size: 13, weight: "medium", color: "text-strong", wrap: true, maxLines: narrow ? 3 : 4, grow: 1 }),
      ]),
      ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
        ui.text(task.owner ? `负责人 ${task.ownerName ?? task.owner}` : "未认领", {
          size: 12,
          color: task.ownerOffline ? "status-danger" : "text-weak",
        }),
        ...hints,
      ]),
    ],
  )
}

function renderTaskDetail(ctx: RenderContext, task: TaskCard, snapshot: PanelSnapshot, tasksView: TasksView): UiNode {
  const { ui, view, actions } = ctx
  const narrow = ctx.width < 480
  const byID = new Map(snapshot.tasks.map((item) => [item.id, item]))
  const statusOf = (id: string): string => {
    const target = byID.get(id)
    return target ? taskStatusView(target.status).label : "不存在"
  }
  const related = ctx.state.events.filter((event) => event.taskID === task.id).slice(-6).reverse()
  const hints = taskHints(ctx, task)
  const meta = taskStatusView(task.status)

  return card(ui, { pad: 12, gap: 8 }, [
    ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
      ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
        ui.text(task.id, { size: 13, weight: "semibold", mono: true, color: "text-strong" }),
        badge(ui, meta.label, meta.tone),
      ]),
      narrow
        ? ui.button({ text: "返回列表", variant: "ghost", size: "small", onPress: view.Handler(() => actions.selectTask(null)) })
        : null,
    ].filter((node): node is UiNode => node !== null)),
    ui.text(task.title, { size: 15, weight: "semibold", color: "text-strong", wrap: true, selectable: true }),
    ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
      ui.text(task.owner ? `负责人：${task.ownerName ?? task.owner}（${task.owner}）` : "负责人：未认领", { size: 12, color: "text-weak" }),
      ui.text(`创建者：${task.createdBy}`, { size: 12, color: "text-weak" }),
      ...hints,
    ]),
    ui.divider({ w: "full" }),
    ui.col({ w: "full", gap: 4 }, [
      metaText(ui, "依赖"),
      task.deps.length === 0
        ? emptyLine(ui, "无依赖")
        : ui.text(
            task.deps.map((dep) => `${dep}（${statusOf(dep)}${task.depsPending.includes(dep) ? "，未满足" : "，已满足"}）`).join(" · "),
            { size: 12, color: task.depsPending.length > 0 ? "status-warning" : "text-base", wrap: true },
          ),
    ]),
    ui.col({ w: "full", gap: 4 }, [
      metaText(ui, "完成摘要"),
      task.summary
        ? bodyText(ui, task.summary, { wrap: true, selectable: true })
        : task.evidenceMissing.summary
          ? ui.text("证据缺失：未记录完成摘要", { size: 12, color: "status-warning" })
          : emptyLine(ui, "尚未完成，无摘要"),
    ]),
    ui.col({ w: "full", gap: 4 }, [
      metaText(ui, "完成证据"),
      task.evidence
        ? ui.text(task.evidence, { size: 12, color: "text-base", mono: true, wrap: true, selectable: true })
        : task.evidenceMissing.evidence
          ? ui.text("证据缺失：未记录完成证据", { size: 12, color: "status-warning" })
          : emptyLine(ui, "尚未完成，无证据"),
    ]),
    ui.col({ w: "full", gap: 4 }, [
      metaText(ui, "验证证据"),
      task.status === "verified"
        ? task.verifyEvidence
          ? ui.col({ w: "full", gap: 2 }, [
              ui.text(`验证人：${task.verifiedBy ?? "未记录"}`, { size: 12, color: "text-weak" }),
              bodyText(ui, task.verifyEvidence, { wrap: true, selectable: true }),
            ])
          : ui.text("证据缺失：已验证但未记录验证证据", { size: 12, color: "status-warning" })
        : emptyLine(ui, task.status === "done" ? "等待其他成员验证（面板不提供替成员验证按钮）" : "尚未进入验证阶段"),
    ]),
    task.overlapWith.length > 0
      ? ui.col({ w: "full", gap: 4 }, [
          ui.text(`疑似与 ${task.overlapWith.join("、")} 重叠（启发式提醒，未自动取消、合并或重分配）`, {
            size: 12,
            color: "status-warning",
            wrap: true,
          }),
          ui.button({
            text: `打开重叠任务 ${task.overlapWith[0]}`,
            variant: "ghost",
            size: "small",
            onPress: view.Handler(() => actions.selectTask(task.overlapWith[0])),
          }),
        ])
      : null,
    task.locks.length > 0
      ? ui.text(`协作锁：${task.locks.join("、")}（协作提示，不假定拦截写入）`, { size: 12, color: "text-weak", wrap: true })
      : null,
    ui.divider({ w: "full" }),
    ui.col({ w: "full", gap: 4 }, [
      metaText(ui, `相关动态（${related.length} 条，最近在前）`),
      ...(related.length === 0
        ? [emptyLine(ui, "暂无该任务的事件")]
        : related.map((event) =>
            ui.text(`#${event.seq} ${formatClock(event.at)} · ${event.type}`, { size: 12, color: "text-weak", wrap: true }),
          )),
      ui.button({
        text: "查看该任务动态",
        variant: "ghost",
        size: "small",
        onPress: view.Handler(() => actions.showTaskActivity(task.id)),
      }),
    ]),
    metaText(ui, "面板只读：验证任务需由其他成员在会话中调用 team_verify；面板不提供替成员验证的按钮，也不会改变任务状态。", { wrap: true }),
  ].filter((node): node is UiNode => node !== null))
}

function renderColumn(ctx: RenderContext, column: TasksView["columns"][number], cards: TaskCard[], narrow: boolean): UiNode {
  const { ui } = ctx
  const selectedID = ctx.state.selectedTaskID
  return ui.col({ w: "full", grow: 1, gap: 6, minW: narrow ? undefined : 160 }, [
    ui.row({ w: "full", align: "center", gap: 6 }, [
      ui.text(column.label, { size: 13, weight: "semibold", color: toneColor(column.tone) }),
      badge(ui, String(cards.length), column.tone),
    ]),
    ...(cards.length === 0
      ? [emptyLine(ui, "（无）")]
      : cards.map((task) => renderTaskCard(ctx, task, task.id === selectedID, narrow))),
  ])
}

export function renderTasks(ctx: RenderContext, tasksView: TasksView, snapshot: PanelSnapshot): UiNode[] {
  const { ui, view, actions, state } = ctx
  const narrow = ctx.width < 480
  const wide = ctx.width >= 900
  const nodes: UiNode[] = []

  const filtered = tasksView.columns.map((column) => ({
    column,
    tasks: column.tasks.filter((task) => matchesOwner(task, state.taskOwnerFilter) && (!state.taskHintsOnly || hasAnyHint(task))),
  }))
  const shown = filtered.reduce((sum, entry) => sum + entry.tasks.length, 0)
  const allCards = tasksView.columns.flatMap((column) => column.tasks)
  const selected = state.selectedTaskID ? allCards.find((task) => task.id === state.selectedTaskID) ?? null : null
  const filterActive = state.taskOwnerFilter !== "all" || state.taskHintsOnly

  nodes.push(
    card(ui, { pad: 10, gap: 6 }, [
      ui.row({ w: "full", align: "center", gap: 8, wrap: true }, [
        ui.text(`任务 ${filterActive ? `${shown}/${tasksView.counts.total}` : tasksView.counts.total}`, { size: 13, weight: "semibold", color: "text-strong" }),
        metaText(ui, `待认领 ${tasksView.counts.open} · 进行中 ${tasksView.counts.claimed} · 已完成待验证 ${tasksView.counts.done} · 已验证 ${tasksView.counts.verified}`),
      ]),
      ui.row({ w: "full", align: "center", gap: 8, wrap: true }, [
        narrow
          ? ui.select({
              value: state.taskOwnerFilter,
              options: [
                { value: "all", label: "全部成员" },
                ...snapshot.members.map((member) => ({ value: member.id, label: member.name })),
                { value: "unassigned", label: "未分配" },
              ],
              onChange: view.Handler((ev) => actions.setTaskOwnerFilter(ev.value ?? "all")),
            })
          : ui.segmented({
              items: [
                { id: "all", label: "全部" },
                ...snapshot.members.map((member) => ({ id: member.id, label: member.name })),
                { id: "unassigned", label: "未分配" },
              ],
              value: state.taskOwnerFilter,
              onChange: view.Handler((ev) => actions.setTaskOwnerFilter(ev.value ?? "all")),
            }),
        ui.button({
          text: state.taskHintsOnly ? "仅看有提示：开" : "仅看有提示：关",
          variant: state.taskHintsOnly ? "primary" : "ghost",
          size: "small",
          onPress: view.Handler(() => actions.toggleTaskHintsOnly()),
        }),
        state.taskOwnerFilter !== "all" || state.taskHintsOnly
          ? ui.button({
              text: "清除筛选",
              variant: "ghost",
              size: "small",
              onPress: view.Handler(() => {
                actions.setTaskOwnerFilter("all")
                if (ctx.state.taskHintsOnly) actions.toggleTaskHintsOnly()
              }),
            })
          : null,
      ].filter((node): node is UiNode => node !== null)),
      metaText(ui, "状态只取四个真实值；阻塞、负责人离线、依赖未满足、证据缺失、疑似重叠与协作锁只作附加提示，不伪造新状态。", { wrap: true }),
    ]),
  )

  // Task detail: narrow -> above the list; medium -> above; wide -> right column.
  if (narrow && selected) nodes.push(renderTaskDetail(ctx, selected, snapshot, tasksView))
  if (!narrow && !wide && selected) nodes.push(renderTaskDetail(ctx, selected, snapshot, tasksView))

  const columnsArea: UiNode = wide
    ? ui.row(
        { w: "full", gap: 8, align: "start" },
        filtered.map((entry) => renderColumn(ctx, entry.column, entry.tasks, narrow)),
      )
    : narrow
      ? ui.col(
          { w: "full", gap: 12 },
          filtered.map((entry) => renderColumn(ctx, entry.column, entry.tasks, narrow)),
        )
      : ui.col(
          { w: "full", cols: 2, gap: 8 },
          filtered.map((entry) => renderColumn(ctx, entry.column, entry.tasks, narrow)),
        )

  if (wide && selected) {
    nodes.push(
      ui.row({ w: "full", gap: 12, align: "start" }, [
        ui.col({ grow: 1, w: "full", gap: 8 }, [columnsArea]),
        ui.col({ w: 300, gap: 8 }, [renderTaskDetail(ctx, selected, snapshot, tasksView)]),
      ]),
    )
  } else {
    nodes.push(columnsArea)
  }

  // Dependency graph (wide only, collapsible)
  if (wide) {
    nodes.push(
      ui.collapsible(
        {
          w: "full",
          title: "依赖关系图",
          open: state.showDependencyGraph,
          badge: `${tasksView.edges.length} 条依赖`,
          onToggle: view.Handler(() => actions.toggleDependencyGraph()),
        },
        [
          ui.col(
            { w: "full", gap: 4, pt: 6 },
            tasksView.edges.length === 0
              ? [emptyLine(ui, "没有任务依赖")]
              : tasksView.edges.map((edge) =>
                  ui.text(
                    `${edge.to} 依赖 ${edge.from}（${taskStatusView(byIDStatus(snapshot, edge.from)).label}）${edge.pending ? " · 未满足" : " · 已满足"}`,
                    { size: 12, color: edge.pending ? "status-warning" : "text-base", wrap: true },
                  ),
                ),
          ),
        ],
      ),
    )
  }

  // File locks (compact list)
  nodes.push(
    card(ui, { pad: 12, gap: 6 }, [
      sectionTitle(ui, "协作锁", metaText(ui, `${tasksView.locks.length} 把 · 协作提示，不假定会拦截写入`)),
      ...(tasksView.locks.length === 0
        ? [emptyLine(ui, "当前没有协作锁。")]
        : tasksView.locks.map((lock) =>
            ui.col({ w: "full", gap: 2 }, [
              ui.text(lock.path, { size: 12, color: "text-base", mono: true, wrap: true, selectable: true }),
              metaText(
                ui,
                `${lock.ownerName}（${lock.owner}）${lock.taskID ? ` · ${lock.taskID}${lock.taskTitle ? ` ${truncate(lock.taskTitle, narrow ? 32 : 70)}` : ""}` : ""}${lock.note ? ` · ${lock.note}` : ""} · ${formatClock(lock.acquiredAt)}`,
                { wrap: true },
              ),
            ]),
          )),
      metaText(ui, "协作锁记录成员声明的工作范围，用于协调；面板不假定服务端会拦截对锁定路径的写入。", { wrap: true }),
    ]),
  )

  return nodes
}

function byIDStatus(snapshot: PanelSnapshot, taskID: string): string {
  return snapshot.tasks.find((task) => task.id === taskID)?.status ?? "open"
}
