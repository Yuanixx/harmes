/**
 * Tasks screen: flat task list with filters/hints (+ dependency & file-lock summaries) and a
 * task detail with natural warnings. Raw identifiers and overlap diagnostics live in the detail.
 */

import {
  taskStatusView,
  formatClock,
  isMergedTask,
  type PanelSnapshot,
  type TaskCard,
  type TaskOverlap,
} from "../model.ts"
import type { RenderContext } from "./types.ts"
import {
  DETAIL_STACK_BELOW,
  divider,
  emptyLine,
  keyValue,
  metaText,
  navRow,
  sectionLabel,
  toneColor,
  truncate,
} from "./shared.ts"

function statusLabelOf(task: TaskCard): string {
  return taskStatusView(task.status, task.closure).label
}

function naturalHints(task: TaskCard, snapshot: PanelSnapshot): string[] {
  const hints: string[] = []
  if (task.status === "open" && task.depsPending.length > 0) hints.push("等待前置任务")
  if (task.status === "claimed" && task.ownerOffline) hints.push("负责人离线")
  if (task.status === "done" && (task.evidenceMissing.summary || task.evidenceMissing.evidence)) hints.push("完成证据缺失")
  if (task.status === "verified" && task.evidenceMissing.verification) hints.push("验证证据缺失")
  for (const otherID of task.overlapWith) {
    const other = snapshot.tasks.find((item) => item.id === otherID)
    hints.push(`可能与「${truncate(other?.title ?? otherID, 16)}」重复`)
  }
  return hints
}

function matchesFilters(task: TaskCard, owner: string, status: string, hintsOnly: boolean, snapshot: PanelSnapshot): boolean {
  if (owner !== "all" && task.owner !== owner) return false
  if (status !== "all" && task.status !== status) return false
  if (hintsOnly && naturalHints(task, snapshot).length === 0) return false
  return true
}

export function renderTasks(ctx: RenderContext, snapshot: PanelSnapshot): UiNode {
  const { ui, state } = ctx
  const tasksView = ctx.state.view!.tasks
  const cards: TaskCard[] = tasksView.columns.flatMap((column) => column.tasks)
  const filtered = cards.filter((card) =>
    matchesFilters(card, state.taskOwnerFilter, state.taskStatusFilter, state.taskHintsOnly, snapshot),
  )
  const selected = state.selectedTaskID
    ? [...cards, ...tasksView.closed].find((card) => card.id === state.selectedTaskID) ?? null
    : null
  const wide = ctx.width >= DETAIL_STACK_BELOW
  const showDetail = selected !== null && (state.taskDetailOpen || wide)

  const listNodes = buildListNodes(ctx, snapshot, cards, filtered)
  const visibleInFilter = selected !== null && (selected.status === "cancelled" || filtered.some((card) => card.id === selected.id))
  const detailNodes = selected ? buildDetailNodes(ctx, snapshot, selected, visibleInFilter) : []

  if (wide && showDetail && selected) {
    return ui.row(
      { w: "full", align: "start", gap: 14 },
      [
        ui.col({ grow: 1, minW: 0, gap: 4 }, listNodes),
        ui.col({ w: 320, gap: 8 }, detailNodes),
      ],
    )
  }
  if (showDetail && selected) return ui.col({ w: "full", gap: 8 }, detailNodes)
  return ui.col({ w: "full", gap: 4 }, listNodes)
}

function buildListNodes(ctx: RenderContext, snapshot: PanelSnapshot, cards: TaskCard[], filtered: TaskCard[]): UiNode[] {
  const { ui, view, actions, state } = ctx
  const tasksView = ctx.state.view!.tasks
  const counts = tasksView.counts
  const nodes: UiNode[] = []
  const filterActive = state.taskOwnerFilter !== "all" || state.taskStatusFilter !== "all" || state.taskHintsOnly
  const hintCount = cards.filter((card) => naturalHints(card, snapshot).length > 0).length

  const summary = filterActive
    ? `显示 ${filtered.length} / 全部 ${counts.total} · 已提交 ${counts.submitted}/${counts.total} · 已验证 ${counts.verified}/${counts.total}`
    : `全部 ${counts.total} · 已提交 ${counts.submitted}/${counts.total} · 已验证 ${counts.verified}/${counts.total}`
  nodes.push(
    ui.row(
      { w: "full", align: "center", gap: 6, wrap: true },
      [
        ui.text(summary, {
          size: 12,
          color: "text-weak",
          grow: 1,
        }),
        filterActive
          ? ui.button({ text: "清除筛选", variant: "ghost", size: "small", onPress: view.Handler(() => actions.clearTaskFilters()) })
          : null,
      ].filter((node): node is UiNode => node !== null),
    ),
  )

  nodes.push(
    ui.row(
      { w: "full", align: "center", gap: 6, wrap: true },
      [
        ui.select({
          w: 132,
          value: state.taskStatusFilter,
          options: [
            { value: "all", label: `全部 ${counts.total}` },
            { value: "open", label: `待认领 ${counts.open}` },
            { value: "claimed", label: `进行中 ${counts.claimed}` },
            { value: "done", label: `待验证 ${counts.done}` },
            { value: "verified", label: `已验证 ${counts.verified}` },
          ],
          onChange: view.Handler((ev) => actions.setTaskStatusFilter((ev.value ?? "all") as typeof state.taskStatusFilter)),
        }),
        ui.select({
          w: 132,
          value: state.taskOwnerFilter,
          options: [
            { value: "all", label: "全部成员" },
            ...snapshot.members.map((member) => ({ value: member.id, label: member.name })),
          ],
          onChange: view.Handler((ev) => actions.setTaskOwnerFilter(ev.value ?? "all")),
        }),
        ui.button({
          text: state.taskHintsOnly ? `仅看有提示 ${hintCount}` : `有提示 ${hintCount}`,
          variant: state.taskHintsOnly ? "outline" : "ghost",
          size: "small",
          pressed: state.taskHintsOnly,
          onPress: view.Handler(() => actions.toggleTaskHintsOnly()),
        }),
      ],
    ),
  )

  if (cards.length === 0) {
    nodes.push(emptyLine(ui, "团队还没有任务。"))
  } else if (filtered.length === 0) {
    nodes.push(emptyLine(ui, "没有符合筛选的任务。"))
  } else {
    for (const card of filtered) {
      const status = taskStatusView(card.status, card.closure)
      const hints = naturalHints(card, snapshot)
      const selected = state.selectedTaskID === card.id
      nodes.push(
        navRow(ctx, {
          label: `任务：${card.title}，${status.label}${card.ownerName ? `，${card.ownerName}` : "，未认领"}`,
          onPress: () => actions.selectTask(card.id),
          selected,
          align: "start",
          py: 7,
          children: [
            ui.col({ grow: 1, gap: 2 }, [
              ui.text(card.title, { size: 13, weight: "medium", color: "text-strong", wrap: true }),
              ui.row(
                { w: "full", align: "center", gap: 6, wrap: true },
                [
                  ui.text(status.label, { size: 12, color: toneColor(status.tone) }),
                  ui.text(card.ownerName ? `· ${card.ownerName}` : "· 未认领", {
                    size: 12,
                    color: card.ownerOffline ? "status-danger" : "text-weak",
                  }),
                  ...hints.map((hint) =>
                    ui.text(`· ${hint}`, { size: 12, color: "status-warning", wrap: true }),
                  ),
                ],
              ),
            ]),
          ],
        }),
      )
    }
  }

  const selectedClosed = state.selectedTaskID ? tasksView.closed.some((card) => card.id === state.selectedTaskID) : false
  if (state.selectedTaskID && !selectedClosed && !filtered.some((card) => card.id === state.selectedTaskID)) {
    nodes.push(
      ui.row(
        { w: "full", align: "center", gap: 6, wrap: true, py: 4 },
        [
          ui.text("当前筛选未显示所选任务。", { size: 12, color: "status-warning", grow: 1 }),
          ui.button({ text: "清除筛选", variant: "ghost", size: "small", onPress: view.Handler(() => actions.clearTaskFilters()) }),
        ],
      ),
    )
  }

  if (tasksView.closed.length > 0) {
    nodes.push(divider(ui, { my: 4 }))
    nodes.push(sectionLabel(ui, `已合并/已撤销 ${tasksView.closed.length}`))
    nodes.push(metaText(ui, "已合并或已撤销的任务不计入进度与已验证统计，仅保留查阅。", { wrap: true }))
    for (const card of tasksView.closed) {
      const status = taskStatusView(card.status, card.closure)
      const closure = card.closure
      const operatorName =
        snapshot.members.find((member) => member.id === closure?.by)?.name ?? closure?.by ?? "未记录"
      const merged = isMergedTask(card)
      const targetTitle = closure?.supersededBy
        ? snapshot.tasks.find((task) => task.id === closure.supersededBy)?.title ?? closure.supersededBy
        : null
      const subParts: string[] = []
      if (merged) subParts.push(`→ ${targetTitle ?? closure!.supersededBy}`)
      subParts.push(`操作者 ${operatorName}`)
      if (closure?.reason) subParts.push(`原因：${closure.reason}`)
      nodes.push(
        navRow(ctx, {
          label: `任务：${card.title}，${status.label}`,
          onPress: () => actions.selectTask(card.id),
          selected: state.selectedTaskID === card.id,
          align: "start",
          py: 6,
          children: [
            ui.col({ grow: 1, gap: 2 }, [
              ui.text(card.title, { size: 13, weight: "medium", color: "text-strong", wrap: true }),
              ui.row(
                { w: "full", align: "center", gap: 6, wrap: true },
                [
                  ui.text(status.label, { size: 12, color: toneColor(status.tone) }),
                  ...subParts.map((part) => ui.text(`· ${part}`, { size: 12, color: "text-weak", wrap: true })),
                ],
              ),
            ]),
          ],
        }),
      )
    }
  }

  if (tasksView.edges.length > 0) {
    nodes.push(divider(ui, { my: 4 }))
    nodes.push(
      ui.collapsible(
        {
          w: "full",
          title: `前置依赖 ${tasksView.edges.length}`,
          open: state.showDependencyGraph,
          onToggle: view.Handler(() => actions.toggleDependencyGraph()),
        },
        [ui.col({ w: "full", gap: 4, pt: 4 }, buildDependencyNodes(ctx, tasksView.edges, cards))],
      ),
    )
  }

  if (tasksView.locks.length > 0) {
    nodes.push(divider(ui, { my: 4 }))
    nodes.push(sectionLabel(ui, "工作文件占用"))
    for (const lock of tasksView.locks) {
      nodes.push(
        ui.row(
          { w: "full", align: "start", gap: 8, py: 3 },
          [
            ui.text(lock.path, { size: 12, color: "text-base", mono: true, grow: 1, wrap: true }),
            ui.text(`${lock.ownerName}${lock.taskTitle ? ` · ${lock.taskTitle}` : ""}`, {
              size: 12,
              color: "text-weak",
              wrap: true,
              maxLines: 1,
            }),
          ],
        ),
      )
    }
    nodes.push(metaText(ui, "成员声明的工作范围，仅作协作提示；面板不假定会拦截写入。", { wrap: true }))
  }
  return nodes
}

function buildDependencyNodes(
  ctx: RenderContext,
  edges: Array<{ from: string; to: string; pending: boolean }>,
  cards: TaskCard[],
): UiNode[] {
  const { ui, actions } = ctx
  return edges.map((edge) => {
    const from = cards.find((card) => card.id === edge.from)
    const to = cards.find((card) => card.id === edge.to)
    const toStatus = taskStatusView(to?.status ?? "open", to?.closure)
    return navRow(ctx, {
      label: `依赖 ${edge.from} → ${edge.to}${edge.pending ? "，尚未满足" : ""}`,
      onPress: () => actions.openTask(edge.to),
      py: 4,
      children: [
        ui.col({ grow: 1, gap: 1 }, [
          ui.text(`${from?.title ?? edge.from} → ${to?.title ?? edge.to}`, { size: 12, color: "text-base", wrap: true }),
          ui.text(`${edge.pending ? "尚未满足" : "已满足"} · ${toStatus.label}`, { size: 12, color: edge.pending ? "status-warning" : "text-weaker" }),
        ]),
      ],
    })
  })
}

function buildDetailNodes(ctx: RenderContext, snapshot: PanelSnapshot, card: TaskCard, visibleInFilter: boolean): UiNode[] {
  const { ui, view, actions } = ctx
  const nodes: UiNode[] = []
  const status = taskStatusView(card.status, card.closure)

  if (!visibleInFilter) {
    nodes.push(
      ui.row(
        { w: "full", align: "center", gap: 6, wrap: true },
        [
          ui.text("当前筛选未显示该任务。", { size: 12, color: "status-warning", grow: 1 }),
          ui.button({ text: "清除筛选", variant: "ghost", size: "small", onPress: view.Handler(() => actions.clearTaskFilters()) }),
        ],
      ),
    )
  }

  nodes.push(ui.text(card.title, { size: 16, weight: "semibold", color: "text-strong", wrap: true, selectable: true }))
  nodes.push(
    ui.row(
      { w: "full", align: "center", gap: 6, wrap: true },
      [
        ui.text(status.label, { size: 12, color: toneColor(status.tone) }),
        ui.text(card.ownerName ? `· ${card.ownerName}` : "· 未认领", {
          size: 12,
          color: card.ownerOffline ? "status-danger" : "text-weak",
        }),
        ui.text(`· 任务编号 ${card.id}`, { size: 12, color: "text-weaker", mono: true }),
      ],
    ),
  )

  if (card.hints.length > 0) {
    nodes.push(
      ui.col(
        { w: "full", gap: 2, pt: 2 },
        card.hints.map((hint) => ui.text(`· ${hint}`, { size: 12, color: "status-warning", wrap: true })),
      ),
    )
  }

  const overlaps = snapshot.overlaps.filter((overlap) => overlap.a === card.id || overlap.b === card.id)
  for (const overlap of overlaps) {
    nodes.push(renderOverlap(ctx, snapshot, card, overlap))
  }

  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "前置依赖"))
  if (card.deps.length === 0) {
    nodes.push(emptyLine(ui, "无前置依赖。"))
  } else {
    for (const depID of card.deps) {
      const dep = snapshot.tasks.find((task) => task.id === depID)
      const depStatus = taskStatusView(dep?.status ?? "open", dep?.closure)
      nodes.push(
        navRow(ctx, {
          label: `前置任务 ${depID}：${dep?.title ?? depID}，${depStatus.label}`,
          onPress: () => actions.openTask(depID),
          py: 4,
          children: [
            ui.col({ grow: 1, gap: 1 }, [
              ui.text(dep?.title ?? depID, { size: 12, color: "text-base", wrap: true }),
              ui.text(`${depID} · ${depStatus.label}`, { size: 12, color: "text-weaker", wrap: true }),
            ]),
          ],
        }),
      )
    }
  }

  nodes.push(sectionLabel(ui, "工作文件"))
  if (card.locks.length === 0) {
    nodes.push(emptyLine(ui, "暂无工作文件。"))
  } else {
    for (const path of card.locks) {
      nodes.push(ui.text(path, { size: 12, color: "text-base", mono: true, wrap: true, selectable: true }))
    }
  }
  nodes.push(metaText(ui, "仅作协作提示，面板不假定会拦截写入。", { wrap: true }))

  nodes.push(divider(ui, { my: 4 }))
  nodes.push(sectionLabel(ui, "完成与验证"))
  const memberLink = (role: string, id?: string) => {
    if (!id) return
    const member = snapshot.members.find((candidate) => candidate.id === id)
    if (!member) return
    const label = `${role}：${member.name}`
    return navRow(ctx, {
      label,
      onPress: () => actions.openMember(id),
      py: 4,
      children: [ui.text(label, { size: 12, color: "text-base", wrap: true, grow: 1, minW: 0 })],
    })
  }
  const ownerLink = memberLink("负责人", card.owner)
  if (ownerLink) nodes.push(ownerLink)
  if (card.status === "done" || card.status === "verified") {
    nodes.push(
      keyValue(ui, "完成摘要", card.summary?.trim() || "未提供完成摘要", {
        color: card.summary?.trim() ? "text-base" : "status-warning",
        labelW: 76,
      }),
    )
    nodes.push(
      keyValue(ui, "完成证据", card.evidence?.trim() || "未提供证据路径", {
        mono: true,
        color: card.evidence?.trim() ? "text-base" : "status-warning",
        labelW: 76,
      }),
    )
    if (card.status === "verified") {
      nodes.push(
        memberLink("验证人", card.verifiedBy) ??
          keyValue(ui, "验证人", card.verifiedBy || "未记录", { color: card.verifiedBy ? "text-base" : "status-warning", labelW: 76 }),
      )
      nodes.push(
        keyValue(ui, "验证证据", card.verifyEvidence?.trim() || "未提供验证证据", {
          mono: true,
          color: card.verifyEvidence?.trim() ? "text-base" : "status-warning",
          labelW: 76,
        }),
      )
    } else {
      nodes.push(metaText(ui, "尚未通过其他成员验证；未验证任务不计入已完成。", { wrap: true }))
    }
  } else if (card.status === "cancelled") {
    const closure = card.closure
    const operatorName = snapshot.members.find((member) => member.id === closure?.by)?.name ?? closure?.by ?? "未记录"
    nodes.push(sectionLabel(ui, "合并/撤销记录"))
    nodes.push(
      ui.row(
        { w: "full", align: "center", gap: 6, wrap: true },
        [ui.text(status.label, { size: 12, color: toneColor(status.tone) })],
      ),
    )
    nodes.push(
      keyValue(ui, "操作者", operatorName, { color: closure?.by ? "text-base" : "status-warning", labelW: 76 }),
    )
    nodes.push(
      keyValue(ui, "原因", closure?.reason || "未记录", {
        color: closure?.reason ? "text-base" : "status-warning",
        labelW: 76,
      }),
    )
    nodes.push(
      keyValue(ui, "证据", closure?.evidence || "未记录", {
        mono: true,
        color: closure?.evidence ? "text-base" : "status-warning",
        labelW: 76,
      }),
    )
    if (closure?.supersededBy) {
      const target = snapshot.tasks.find((task) => task.id === closure.supersededBy)
      const targetLabel = target?.title ?? closure.supersededBy
      nodes.push(
        navRow(ctx, {
          label: `合并目标：${targetLabel}`,
          onPress: () => actions.openTask(closure.supersededBy!),
          py: 4,
          children: [
            ui.col({ grow: 1, gap: 1 }, [
              ui.text("合并目标", { size: 12, color: "text-weak" }),
              ui.text(targetLabel, { size: 12, color: "text-base", wrap: true, ...(target ? {} : { mono: true }) }),
            ]),
          ],
        }),
      )
    }
    nodes.push(
      keyValue(ui, "时间", closure?.at ? formatClock(closure.at) : "未记录", {
        color: closure?.at ? "text-base" : "status-warning",
        labelW: 76,
      }),
    )
  } else {
    nodes.push(emptyLine(ui, "任务尚未完成，暂无完成摘要与验证信息。"))
  }

  nodes.push(divider(ui, { my: 4 }))
  nodes.push(
    navRow(ctx, {
      label: "查看相关动态",
      onPress: () => actions.showTaskActivity(card.id),
      py: 5,
      children: [
        ui.col({ grow: 1, gap: 1 }, [
          ui.text("查看相关动态", { size: 12, color: "text-base" }),
          metaText(ui, "按任务筛选协作记录"),
        ]),
      ],
    }),
  )
  // Older manager teams used the first member as a placeholder for initial tasks.
  const initial = ctx.state.events.some((event) =>
    event.type === "task.created" && event.taskID === card.id && typeof event.data === "object" &&
      event.data !== null && "initial" in event.data && event.data.initial === true,
  )
  const creator = card.createdBy === "manager" ? "管理器" : snapshot.members.find((m) => m.id === card.createdBy)?.name
  const source = initial ? "建队时的初始任务" : `创建者 ${creator || "未记录"}`
  nodes.push(
    metaText(ui, `${source} · 此页仅供查看。验证需由其他成员在会话中调用 team_verify 完成。`, {
      wrap: true,
    }),
  )
  return nodes
}

function renderOverlap(ctx: RenderContext, snapshot: PanelSnapshot, card: TaskCard, overlap: TaskOverlap): UiNode {
  const { ui, view, actions } = ctx
  const otherID = overlap.a === card.id ? overlap.b : overlap.a
  const other = snapshot.tasks.find((task) => task.id === otherID)
  const otherTitle = other?.title || (overlap.a === card.id ? overlap.titles.b : overlap.titles.a) || otherID
  const otherStatus = taskStatusView(other?.status ?? "open", other?.closure)
  return ui.col(
    { w: "full", gap: 4, pt: 6, pb: 4 },
    [
      ui.text(`可能与「${otherTitle}」重复（${otherID}）`, { size: 13, weight: "medium", color: "status-warning", wrap: true }),
      ui.text(`相似度 ${overlap.score.toFixed(2)}（启发式评分，不是概率）`, { size: 12, color: "text-weak", tabular: true }),
      ui.text(`本任务：${card.title}${card.ownerName ? ` · ${card.ownerName}` : ""}`, {
        size: 12,
        color: "text-base",
        wrap: true,
      }),
      ui.text(`对方任务：${otherTitle} · ${otherStatus.label}${other?.owner ? ` · ${snapshot.members.find((m) => m.id === other.owner)?.name ?? other.owner}` : ""}`, {
        size: 12,
        color: "text-base",
        wrap: true,
      }),
      ...overlap.reasons.map((reason) => ui.text(`· ${reason}`, { size: 12, color: "text-weak", wrap: true })),
      ui.row(
        { w: "full", align: "center", gap: 4, wrap: true },
        [
          ui.button({ text: "查看对方", variant: "ghost", size: "small", onPress: view.Handler(() => actions.openTask(otherID)) }),
          ui.button({
            text: "查看相关动态",
            variant: "ghost",
            size: "small",
            onPress: view.Handler(() => actions.showTaskActivity(card.id)),
          }),
        ],
      ),
      metaText(ui, "仅作协作提醒，不会自动取消、合并或重新分配任务。", { wrap: true }),
    ],
  )
}
