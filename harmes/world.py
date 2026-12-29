"""共享世界状态（小地图）：事实 / 推测 / 策略 / 任务 / 占用 / 意图。"""
from __future__ import annotations

from typing import Any

from .types import Claim, Task, TeamGoal


class World:
    def __init__(self, goal: TeamGoal, tasks: list[Task]) -> None:
        self.goal = goal
        self.tasks: dict[str, Task] = {t.id: t for t in tasks}
        self.claims: dict[str, Claim] = {}
        self.strategy: dict[str, Any] = {}
        self.strategy_version = 0
        self.intents: dict[str, str] = {}      # topic -> agent id（探索意图，防重复）
        self.leases: dict[str, str] = {}       # file -> agent id（当前持有者）
        self.workspace_leases: dict[str, str] = {}  # file -> task id（写租约，防并发写冲突）
        self.coordinator: dict[str, Any] | None = None  # 动态协调权（带 TTL）
        self.groups: dict[str, dict[str, Any]] = {}     # 临时小组 name -> {purpose, members, tick}

    # ---------- 断言 / 事实 ----------
    def claim_status(self, claim_id: str) -> str | None:
        c = self.claims.get(claim_id)
        return c.status if c else None

    def ensure_hypothesis(self, claim_id: str, text: str, by: str, tick: int) -> None:
        if claim_id in self.claims:
            return
        self.claims[claim_id] = Claim(
            id=claim_id, text=text, status="hypothesis", by=by, tick=tick,
            history=[f"t{tick} {by} 以默认假设提出：{text}"],
        )

    def confirm_claim(self, claim_id: str, text: str, by: str, evidence: str, tick: int) -> bool:
        """写入一条有证据支持的事实。返回：是否与先前假设相矛盾。"""
        prev = self.claims.get(claim_id)
        contradicts = prev is not None and prev.status != "confirmed" and prev.text != text
        if prev is None:
            self.claims[claim_id] = Claim(
                id=claim_id, text=text, status="confirmed", by=by, tick=tick, evidence=evidence,
                history=[f"t{tick} {by} 以实验确认：{text}"],
            )
        else:
            prev.history.append(f"t{tick} {by} 以实验确认：{text}")
            prev.text = text
            prev.status = "confirmed"
            prev.evidence = evidence
            prev.by = by
            prev.tick = tick
        return contradicts

    def refute_claim(self, claim_id: str, by: str, evidence: str, tick: int) -> list[str]:
        """把断言标记为已推翻，并把依赖它的任务打回待返工。返回被返工的任务 id。

        注意：若该 claim id 已经有 confirmed 事实（实验已证实），则保留 confirmed 状态，
        因为被推翻的是“旧假设”，而不是事实本身。门禁检查依赖的正是事实状态。
        """
        c = self.claims.get(claim_id)
        if c is not None and c.status == "hypothesis":
            c.status = "refuted"
        if c is not None:
            if by not in c.disputed_by:
                c.disputed_by.append(by)
            c.history.append(f"t{tick} {by} 以证据推翻旧假设：{evidence[:110]}")
        reworked: list[str] = []
        for task in self.tasks.values():
            if claim_id in task.dep_claims and task.status in ("in_progress", "done"):
                previous_owner = task.owner or (task.completed_by[0] if task.completed_by else None)
                task.reworks += 1
                task.status = "open"
                task.reserved_for = previous_owner
                task.owner = None
                task.progress = 0
                task.helpers = []
                task.verified_by = None
                task.completed_by = []
                task.artifacts = {}
                task.params = {}
                self.release_files(task.id)
                reworked.append(task.id)
        return reworked

    def apply_strategy(self, patch: dict[str, Any]) -> None:
        if patch and patch != self.strategy:
            self.strategy.update(patch)
            self.strategy_version += 1

    # ---------- 文件租约（并发写冲突检测） ----------
    def file_conflicts(self, files, task_id: str) -> list[tuple[str, str]]:
        """返回 [(file, 当前持有租约的 task)]，排除本任务自己已持有的。"""
        return [(f, self.workspace_leases[f]) for f in files
                if f in self.workspace_leases and self.workspace_leases[f] != task_id]

    def lease_files(self, files, task_id: str) -> list[tuple[str, str]]:
        """尝试为任务登记文件租约。冲突时不做任何修改并返回冲突列表。"""
        conflicts = self.file_conflicts(files, task_id)
        if conflicts:
            return conflicts
        for f in files:
            self.workspace_leases[f] = task_id
        return []

    def release_files(self, task_id: str) -> list[str]:
        released = [f for f, t in self.workspace_leases.items() if t == task_id]
        for f in released:
            del self.workspace_leases[f]
        return released

    # ---------- 任务 ----------
    def all_done(self) -> bool:
        return all(t.status == "done" for t in self.tasks.values())

    def all_verified(self) -> bool:
        return all(t.verified_by for t in self.tasks.values())

    def gate_topics_pending(self) -> list[str]:
        out = []
        for t in self.tasks.values():
            if t.gate_claim and self.claim_status(t.gate_claim) != "confirmed":
                out.append(t.gate_claim)
        return out

    # ---------- 小地图 ----------
    def minimap(self, agents: list[Any], budget: Any, tick: int, acceptance: str) -> str:
        lines = [
            "┌──────────────── HARMES TEAM ────────────────┐",
            f"│ Goal: {self.goal.objective[:56]:<56} │",
        ]
        for a in agents:
            task = self.tasks.get(a.task_id) if a.task_id else None
            what = task.id if task else (f"explore:{a.explore_topic}" if a.explore_topic else "-")
            lines.append(f"│ {a.id:<3} {a.status:<10} {what:<38} │")
        strategy = ", ".join(f"{k}={v}" for k, v in self.strategy.items()) or "unspecified"
        done_tasks = sum(1 for t in self.tasks.values() if t.status == "done")
        pct = int(100 * budget.remaining / budget.tokens_total) if budget.tokens_total else 0
        lines += [
            f"│ Strategy: {strategy:<47} │",
            f"│ Tasks done: {done_tasks}/{len(self.tasks)}   Budget: {pct}% remaining"
            f"{'':<15} │",
            f"│ Acceptance: {acceptance:<40}│",
            "└─────────────────────────────────────────────┘",
        ]
        return "\n".join(lines)

    def to_dict(self) -> dict[str, Any]:
        return {
            "strategy": dict(self.strategy),
            "claims": {k: {"text": v.text, "status": v.status, "by": v.by, "tick": v.tick}
                       for k, v in self.claims.items()},
            "tasks": {k: {"status": v.status, "owner": v.owner, "progress": v.progress,
                          "work_units": v.work_units, "reworks": v.reworks,
                          "verified_by": v.verified_by} for k, v in self.tasks.items()},
            "coordinator": self.coordinator,
            "groups": self.groups,
            "file_leases": dict(self.workspace_leases),
        }
