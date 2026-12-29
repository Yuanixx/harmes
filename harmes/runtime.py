"""团队运行时：团队生命周期、动态协调、共享状态推进、统一预算与最终验收。"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from .acceptance import AcceptanceResult
from .agent import Agent, AgentSpec
from .budget import COSTS, Budget, BudgetExceeded
from .bus import MessageBus
from .environment import Environment
from .policy import decide
from .types import Claim, TeamGoal
from .world import World


@dataclass
class ModeConfig:
    name: str
    kind: str                      # "solo" | "hub" | "team"
    allow_explore: bool = True
    allow_challenge: bool = True   # 质疑权：无此项则事实无法推翻既有假设
    enforce_gate: bool = True      # 门禁事实未确认前不允许开始依赖它的任务
    verify_tasks: bool = True
    allow_help: bool = True
    max_ticks: int = 60
    token_budget: int = 60_000
    max_messages: int = 24
    hub_retries: int = 1
    hub_plan: dict[str, list[str]] | None = None   # hub 模式：静态派活表
    hub_retry_task: str = "search"                 # hub 模式：验收失败后让下属重做的任务
    stall_window: int = 0          # 连续多少 tick 无进展判定为停摆并尝试恢复（0=关闭）
    allow_dynamic_size: bool = False
    min_agents: int = 1


class TeamRuntime:
    def __init__(self, cfg: ModeConfig, goal: TeamGoal, agents: list[AgentSpec],
                 tasks, env: Environment | None = None, memory: dict[str, Any] | None = None,
                 bench: list[AgentSpec] | None = None) -> None:
        self.cfg = cfg
        self.goal = goal
        self.env = env or Environment()
        self.world = World(goal, tasks)
        self.bus = MessageBus()
        self.budget = Budget(cfg.token_budget, cfg.max_messages)

        self.agents: list[Agent] = [Agent(a) for a in agents]
        self.bench: list[AgentSpec] = list(bench or [])   # 替补席（未上场）
        self.benched: list[Agent] = []                    # 已下场待命（可被召回）
        for a in self.agents:
            self.bus.register(a.id)
        self.by_id: dict[str, Agent] = {a.id: a for a in self.agents}
        self.participated: dict[str, Agent] = {a.id: a for a in self.agents}
        self.memory = memory

        self.tick = 0
        self.done = False
        self.events: list[dict[str, Any]] = []
        self.snapshots: list[dict[str, Any]] = []
        self.acceptance: AcceptanceResult | None = None
        self.acceptance_runs = 0
        self.hub_plan: dict[str, list[str]] = {}
        self.hub_retries_used = 0
        self.result: dict[str, Any] = {}

        self.lease_waiters: dict[str, list[str]] = {}   # 等待某任务释放共享文件的成员
        self.spend_by_agent: dict[str, int] = {}        # 按成员归集的行动 token 当量
        self._tick_progress = False
        self._no_progress_ticks = 0

        if memory:
            self._load_memory(memory)

    # ------------------------------------------------------------------ 跨任务记忆
    def _load_memory(self, memory: dict[str, Any]) -> None:
        """把上一次任务沉淀的事实与策略带入本局（Team Memory / Strategy Memory）。"""
        facts = memory.get("facts") or {}
        for cid, fact in facts.items():
            if self.world.claims.get(cid) is None:
                self.world.claims[cid] = Claim(
                    id=cid, text=fact.get("text", ""), status="confirmed",
                    by=fact.get("by", "team-memory"), tick=fact.get("tick", 0),
                    evidence=fact.get("evidence", ""),
                    history=["由跨任务团队记忆带入：该事实已在上一次任务中确认"],
                )
        strategy = dict(memory.get("strategy") or {})
        if strategy:
            self.world.apply_strategy(strategy)
        self.rec("team.memory.load", "team", facts=sorted(facts), strategy=dict(self.world.strategy))

    # ------------------------------------------------------------------ 记录与计费
    def rec(self, etype: str, actor: str, **data: Any) -> None:
        self.events.append({"t": self.tick, "type": etype, "actor": actor, **data})

    def _spend(self, agent: Agent, amount: int) -> None:
        self.spend_by_agent[agent.id] = self.spend_by_agent.get(agent.id, 0) + amount

    def _charge(self, agent: Agent, action: str, base: int | None = None) -> None:
        """按成员所属模型档位的成本系数计费到团队统一预算。"""
        raw = COSTS[action] if base is None else base
        amount = max(1, int(round(raw * agent.cost_factor)))
        self.budget.charge(action, amount)
        self._spend(agent, amount)

    # ------------------------------------------------------------------ 通信
    def send(self, agent: Agent, performative: str, to: str, text: str,
             refs: list[str] | None = None, evidence: str = "") -> None:
        base = COSTS["challenge"] if performative == "challenge" else COSTS["message_base"]
        cost = max(1, int(round((base + len(text) // 8) * agent.cost_factor)))
        self.budget.charge_message(cost)
        self._spend(agent, cost)
        msg = self.bus.send(self.tick, performative, agent.id, to, text,
                            refs=list(refs or []), evidence=evidence)
        self.rec("agent.message", agent.id, msg_id=msg.id, performative=performative,
                 to=to, text=text, refs=list(refs or []), evidence=evidence[:400])

    # ------------------------------------------------------------------ 任务
    def claimable_tasks(self, agent_id: str):
        out = []
        for t in self.world.tasks.values():
            if t.status != "open":
                continue
            if t.reserved_for and t.reserved_for != agent_id:
                continue
            if self.cfg.enforce_gate and t.gate_claim and self.world.claim_status(t.gate_claim) != "confirmed":
                continue
            if any(self.world.tasks[d].status != "done" for d in t.deps):
                continue
            if self.world.file_conflicts(self.env.task_files(t), t.id):
                continue
            out.append(t)
        return out

    def lease_blocked_tasks(self, agent_id: str):
        """因共享文件写租约被占用而暂时无法认领、但其它条件都已就绪的任务。

        返回 [(task, [(file, holder_task_id)], holder_owner_id)]。
        """
        out = []
        for t in self.world.tasks.values():
            if t.status != "open":
                continue
            if t.reserved_for and t.reserved_for != agent_id:
                continue
            if self.cfg.enforce_gate and t.gate_claim and self.world.claim_status(t.gate_claim) != "confirmed":
                continue
            if any(self.world.tasks[d].status != "done" for d in t.deps):
                continue
            conflicts = self.world.file_conflicts(self.env.task_files(t), t.id)
            if not conflicts:
                continue
            holder_task_id = conflicts[0][1]
            holder = self.world.tasks.get(holder_task_id)
            if holder is None or holder.status != "in_progress" or not holder.owner:
                continue
            out.append((t, conflicts, holder.owner))
        return out

    def note_lease_waiter(self, task_id: str, agent_id: str) -> None:
        waiters = self.lease_waiters.setdefault(task_id, [])
        if agent_id not in waiters:
            waiters.append(agent_id)

    def claim(self, agent: Agent, task_id: str, forced: bool = False) -> bool:
        task = self.world.tasks[task_id]
        if task.status != "open":
            return False
        conflicts = self.world.file_conflicts(self.env.task_files(task), task.id)
        if conflicts:
            self.rec("world.file.conflict", agent.id, task=task_id, conflicts=conflicts)
            return False
        if not forced and task not in self.claimable_tasks(agent.id):
            return False
        self.world.lease_files(self.env.task_files(task), task.id)
        self._charge(agent, "claim", COSTS["claim"])
        task.status = "in_progress"
        task.owner = agent.id
        task.progress = 0
        task.helpers = []
        task.help_requested = False
        task.reserved_for = None
        task.params = self.env.task_params(task, self.world.strategy)
        for cid, text in task.assumes:
            self.world.ensure_hypothesis(cid, text, agent.id, self.tick)
        agent.task_id = task_id
        agent.status = "working"
        agent.idle_streak = 0
        self._tick_progress = True
        self.rec("agent.claim", agent.id, task=task_id, params=dict(task.params),
                 assumptions=[c for c, _ in task.assumes])
        return True

    def work(self, agent: Agent) -> None:
        task_id = agent.task_id or agent.helper_task
        task = self.world.tasks.get(task_id) if task_id else None
        if task is None or task.status != "in_progress":
            agent.task_id = None
            agent.helper_task = None
            return
        self._charge(agent, "work_unit", COSTS["work_unit"])
        task.progress += 1
        agent.idle_streak = 0
        self._tick_progress = True
        if agent.id not in task.completed_by:
            task.completed_by.append(agent.id)
        agent.status = "working"
        self.rec("agent.work", agent.id, task=task.id, progress=task.progress, units=task.work_units)

        # 负责人推进了一步后仍有较多剩余、且无人帮手 -> 主动广播 request_help（每轮一次）
        if (self.cfg.kind == "team" and task.owner == agent.id and not task.help_requested
                and task.work_units >= 3 and task.remaining >= 2 and not task.helpers):
            task.help_requested = True
            self.send(agent, "request_help", "ALL",
                      f"{task.id} 还剩 {task.remaining} 个单元，有空闲成员能加入吗？", refs=[task.id])

        if task.progress >= task.work_units:
            task.status = "done"
            self.world.release_files(task.id)
            files = self.env.materialize(task)
            for f in files:
                self.world.leases[f] = agent.id
            self.rec("agent.complete", agent.id, task=task.id, files=sorted(files),
                     by=list(task.completed_by), reworks=task.reworks)
            for other in self.agents:
                if other.task_id == task.id:
                    other.task_id = None
                    other.status = "idle"
                    other.idle_streak = 0
                if other.helper_task == task.id:
                    other.helper_task = None
                    other.status = "idle"
                    other.idle_streak = 0
            agent.task_id = None
            agent.helper_task = None
            agent.status = "idle"
            agent.idle_streak = 0
            self._notify_lease_waiters(task, agent)

    def _notify_lease_waiters(self, completed, actor_agent: Agent) -> None:
        """任务完成并释放共享文件后，向等待该文件的成员发 handoff，移交接手权。"""
        for wid in list(self.lease_waiters):
            waiters = self.lease_waiters.get(wid, [])
            wt = self.world.tasks.get(wid)
            if wt is None or wt.status != "open" or not waiters:
                self.lease_waiters.pop(wid, None)
                continue
            if self.world.file_conflicts(self.env.task_files(wt), wt.id):
                continue
            for aid in list(waiters):
                a = self.by_id.get(aid)
                if a is None:
                    continue
                if wt.reserved_for in (None, aid):
                    wt.reserved_for = aid
                self.send(actor_agent, "handoff", aid,
                          f"{completed.id} 已释放共享文件，{wid} 现在由你接手。", refs=[wid])
            self.lease_waiters.pop(wid, None)

    def verify(self, agent: Agent, task_id: str) -> None:
        self._charge(agent, "verify", COSTS["verify"])
        task = self.world.tasks[task_id]
        task.verified_by = agent.id
        self._tick_progress = True
        self.rec("agent.verify", agent.id, task=task_id)

    # ------------------------------------------------------------------ 释放 / 让贤
    def release(self, agent: Agent, reason: str = "", to: str | None = None) -> bool:
        """主动释放自己手上的任务（放弃或让贤）。任务回到 open，等待更合适的人认领。

        指定 `to` 时把任务预约给接手人并发送 handoff 消息（交接工作）。
        """
        task = self.world.tasks.get(agent.task_id) if agent.task_id else None
        if task is None or task.status != "in_progress" or task.owner != agent.id:
            return False
        task.status = "open"
        task.owner = None
        task.progress = 0
        task.helpers = []
        task.help_requested = False
        task.completed_by = []
        task.reserved_for = to
        for other in self.agents:
            if other.helper_task == task.id:
                other.helper_task = None
        self.world.release_files(task.id)
        agent.task_id = None
        agent.status = "idle"
        self.rec("agent.release", agent.id, task=task.id, reason=reason, handoff_to=to)
        if to:
            self.send(agent, "handoff", to, f"我把 {task.id} 交给你接手：{reason}", refs=[task.id])
        return True

    # ------------------------------------------------------------------ 动态协调权
    def grant_lead(self, agent: Agent, scope: str, ttl: int = 4) -> None:
        """把一段临时协调权交给掌握关键信息的成员，带 TTL，到期自动失效。"""
        old = self.world.coordinator
        if old is not None and old.get("agent") != agent.id:
            self.rec("lead.release", old["agent"], scope=old["scope"], reason="preempted")
        self.world.coordinator = {
            "agent": agent.id, "scope": scope, "since": self.tick, "until": self.tick + ttl,
        }
        self.rec("lead.acquire", agent.id, scope=scope, ttl=ttl)

    def _expire_lead(self) -> None:
        c = self.world.coordinator
        if c is not None and self.tick > c["until"]:
            self.world.coordinator = None
            self.rec("lead.release", c["agent"], scope=c["scope"], reason="ttl_expired")

    def assemble(self, agent: Agent, text: str, refs: list[str] | None = None) -> None:
        """协调者召集团队（Assembly）：向全队广播一条召集消息。"""
        self.send(agent, "assembly", "ALL", text, refs=refs)
        self.rec("team.assembly", agent.id, text=text, refs=list(refs or []))

    def lead_decide(self, agent: Agent, text: str, refs: list[str] | None = None) -> None:
        """协调者行使裁决权：决定顺序 / 分工并广播。只在持有协调权时带 scope 标记。"""
        c = self.world.coordinator
        scope = c["scope"] if c is not None and c.get("agent") == agent.id else "ad_hoc"
        self.send(agent, "broadcast", "ALL", f"[协调裁决/{scope}] {text}", refs=refs)
        self.rec("lead.decide", agent.id, scope=scope, text=text, refs=list(refs or []))

    # ------------------------------------------------------------------ 临时小组
    def form_group(self, name: str, purpose: str, members: list[str]) -> None:
        """组建/扩充一个临时小组（成员共享一个 group 频道）。"""
        g = self.world.groups.get(name)
        if g is None:
            g = {"purpose": purpose, "members": list(dict.fromkeys(members)), "tick": self.tick}
            self.world.groups[name] = g
            self.bus.create_group(name, g["members"])
            self.rec("team.group.create", members[0] if members else "team", group=name,
                     purpose=purpose, members=list(g["members"]))
        else:
            added = [m for m in members if m not in g["members"]]
            for m in added:
                g["members"].append(m)
                self.bus.add_to_group(name, m)
            if added:
                self.rec("team.group.join", added[0], group=name, members=list(g["members"]))

    # ------------------------------------------------------------------ 探索
    def start_explore(self, agent: Agent, topic: str) -> bool:
        if self.world.intents.get(topic) is not None:
            return False
        units = self.env.probe_units(topic)
        self._charge(agent, "explore_unit", COSTS["explore_unit"])
        self.world.intents[topic] = agent.id
        agent.explore_topic = topic
        agent.explore_progress = 1
        agent.status = "exploring"
        agent.idle_streak = 0
        self._tick_progress = True
        self.rec("agent.explore.start", agent.id, topic=topic, units=units)
        # 共享行动意图：避免其他成员重复调查同一个主题（只有团队才需要广播）
        if len(self.agents) > 1:
            self.send(agent, "share", "ALL", f"我开始调查 {topic}（已登记意图，避免重复劳动）",
                      refs=[topic])
        if agent.explore_progress >= units:
            self._finish_explore(agent)
        return True

    def explore_step(self, agent: Agent) -> None:
        topic = agent.explore_topic
        if topic is None:
            return
        units = self.env.probe_units(topic)
        self._charge(agent, "explore_unit", COSTS["explore_unit"])
        agent.explore_progress += 1
        self._tick_progress = True
        self.rec("agent.explore.step", agent.id, topic=topic, progress=agent.explore_progress, units=units)
        if agent.explore_progress >= units:
            self._finish_explore(agent)

    def _finish_explore(self, agent: Agent) -> None:
        topic = agent.explore_topic
        assert topic is not None
        finding = self.env.probe(topic)
        self.world.intents.pop(topic, None)

        prev = self.world.claims.get(finding.claim_id)
        prev_author = prev.by if prev is not None and prev.status != "confirmed" else None
        contradicts = self.world.confirm_claim(finding.claim_id, finding.text, agent.id,
                                               finding.evidence, self.tick)
        agent.explore_topic = None
        agent.explore_progress = 0
        agent.status = "idle"
        self.rec("agent.finding", agent.id, topic=topic, claim=finding.claim_id,
                 evidence=finding.evidence, contradicts=contradicts, previous_author=prev_author)

        self.send(agent, "finding", "ALL", f"关键发现：{finding.text}",
                  refs=[finding.claim_id], evidence=finding.evidence)

        if not contradicts or prev_author is None:
            # 没有任何既有假设与之冲突：事实直接成为团队策略默认值
            if not contradicts:
                self.world.apply_strategy(finding.strategy_patch)
                self.rec("world.strategy.update", agent.id, strategy=dict(self.world.strategy))
            return

        if prev_author == agent.id:
            # 自己的假设被自己的实验推翻：自纠，不需要质疑别人
            reworked = self.world.refute_claim(finding.claim_id, agent.id, finding.evidence, self.tick)
            self.world.apply_strategy(finding.strategy_patch)
            self.rec("world.self_correct", agent.id, claim=finding.claim_id,
                     reworked=reworked, strategy=dict(self.world.strategy))
            for tid in reworked:
                self.rec("world.task.rework", agent.id, task=tid)
                self._notify_lease_waiters(self.world.tasks[tid], agent)
            return

        if not self.cfg.allow_challenge:
            self.rec("world.contradiction.unresolved", agent.id, claim=finding.claim_id,
                     previous_author=prev_author)
            return

        self.send(agent, "challenge", prev_author,
                  f"你的方案与实测冲突：{finding.text} 建议改用 {finding.strategy_patch}。",
                  refs=[finding.claim_id], evidence=finding.evidence)
        reworked = self.world.refute_claim(finding.claim_id, agent.id, finding.evidence, self.tick)
        self.world.apply_strategy(finding.strategy_patch)
        self.rec("world.claim.refuted", agent.id, claim=finding.claim_id, by=agent.id,
                 reworked=reworked, strategy=dict(self.world.strategy))
        for tid in reworked:
            self.rec("world.task.rework", agent.id, task=tid)
            self._notify_lease_waiters(self.world.tasks[tid], agent)
        for other in self.agents:
            if other.task_id in reworked:
                other.status = "blocked"
                other.note(self.tick, f"任务 {other.task_id} 因断言被推翻而需要返工")

        # 提出关键质疑、掌握新事实的成员取得临时协调权（带 TTL），召集团队按新事实返工
        self.grant_lead(agent, "rework", ttl=4)
        self.assemble(agent, f"按新事实 {finding.claim_id} 返工：{', '.join(reworked) or '调整分工'}",
                      refs=[finding.claim_id])
        self.lead_decide(agent, f"返工顺序：先 {reworked[0] if reworked else '受影响任务'}，"
                                f"其余按依赖依次推进；原负责人优先接手。", refs=reworked)
        self.form_group(f"rework:{finding.claim_id}", f"返工 {finding.claim_id}", [agent.id, prev_author])

    # ------------------------------------------------------------------ 动态团队规模
    def _is_idle(self, a: Agent) -> bool:
        return (a.task_id is None and a.helper_task is None and a.explore_topic is None
                and a.status != "benched" and a.status != "blocked")

    def _active_ids(self) -> list[str]:
        return [a.id for a in self.agents]

    def _activate_next(self, reason: str) -> Agent | None:
        """从待命池或替补席激活一名成员（召回优先于新上场）。"""
        if len(self.agents) >= self.goal.max_agents:
            return None
        source = ""
        if self.benched:
            agent = self.benched.pop(0)
            agent.status = "idle"
            agent.idle_streak = 0
            agent.task_id = None
            agent.helper_task = None
            agent.explore_topic = None
            agent.explore_progress = 0
            self.bus.inboxes[agent.id] = []
            source = "recalled"
        elif self.bench:
            spec = self.bench.pop(0)
            agent = Agent(spec)
            self.bus.register(agent.id)
            self.participated[agent.id] = agent
            source = "reserve"
        else:
            return None
        self.agents.append(agent)
        self.by_id[agent.id] = agent
        self.rec("team.expand", "team", agent=agent.id, model=agent.model, source=source,
                 reason=reason, active=self._active_ids())
        return agent

    def _can_contract(self, cand: Agent, remaining: list[Agent]) -> bool:
        # 还有未被认领的待办时不能收缩（可能正需要人手）
        if any(t.status == "open" for t in self.world.tasks.values()):
            return False
        # 收缩后，所有已完成但未验收的任务仍必须有合格的非作者验收人
        for t in self.world.tasks.values():
            if t.status == "done" and not t.verified_by:
                if not any(a.id not in t.completed_by and a.affinity("review") >= 0.3 for a in remaining):
                    return False
        return True

    def _contract_one(self, reason: str) -> Agent | None:
        if len(self.agents) <= max(1, self.cfg.min_agents):
            return None
        cands = [a for a in self.agents if self._is_idle(a) and a.idle_streak >= 2]
        for cand in sorted(cands, key=lambda a: (-a.idle_streak, a.id)):
            remaining = [a for a in self.agents if a is not cand]
            if not remaining or not self._can_contract(cand, remaining):
                continue
            self.agents.remove(cand)
            self.by_id.pop(cand.id, None)
            cand.status = "benched"
            cand.idle_streak = 0
            cand.task_id = None
            cand.helper_task = None
            self.benched.append(cand)
            self.bus.inboxes[cand.id] = []
            self.rec("team.contract", cand.id, reason=reason, active=self._active_ids())
            return cand
        return None

    def _consider_size(self) -> None:
        """按任务负载动态调整上场规模：待办多于空闲人手则扩编，空闲过剩则收缩待命。"""
        if not self.cfg.allow_dynamic_size:
            return
        pending = []
        for t in self.world.tasks.values():
            if t.status != "open":
                continue
            if t.reserved_for and t.reserved_for not in self.by_id:
                continue  # 失效预约留给停摆恢复处理
            if self.cfg.enforce_gate and t.gate_claim and self.world.claim_status(t.gate_claim) != "confirmed":
                continue
            if any(self.world.tasks[d].status != "done" for d in t.deps):
                continue
            if self.world.file_conflicts(self.env.task_files(t), t.id):
                continue
            pending.append(t)
        idle_active = [a for a in self.agents if self._is_idle(a)]
        budget_ok = self.budget.remaining / max(1, self.budget.tokens_total) > 0.30
        if (pending and len(pending) > len(idle_active) and budget_ok
                and len(self.agents) < self.goal.max_agents and (self.bench or self.benched)):
            self._activate_next(f"可认领待办 {len(pending)} > 空闲 {len(idle_active)}")
        if len(self.agents) > max(1, self.cfg.min_agents):
            self._contract_one("空闲且当前待办已被覆盖")

    # ------------------------------------------------------------------ 停摆检测与恢复
    def _check_stall(self) -> None:
        if self.cfg.stall_window <= 0:
            return
        if self._tick_progress:
            self._no_progress_ticks = 0
            return
        self._no_progress_ticks += 1
        if self._no_progress_ticks >= self.cfg.stall_window:
            self._recover_stall()

    def _recover_stall(self) -> None:
        """所有成员都在等待时的死锁恢复：清过期预约 -> 必要时召回 -> 临时协调重新分工。"""
        self.rec("team.stall.detected", "team", idle_ticks=self._no_progress_ticks,
                 tasks={tid: t.status for tid, t in self.world.tasks.items()},
                 agents={a.id: a.status for a in self.agents})
        actions: list[str] = []
        cleared: list[str] = []

        # 1) 清除失效预约、陈旧的探索意图与让贤计数
        for t in self.world.tasks.values():
            if t.status == "open" and t.reserved_for and (
                    t.reserved_for not in self.by_id or self.by_id[t.reserved_for].status == "benched"):
                cleared.append(t.id)
                t.reserved_for = None
        if cleared:
            actions.append("clear_stale_reservations")
        for a in self.agents:
            a.defer = 0
        stale_topics = [tp for tp, aid in list(self.world.intents.items())
                        if aid not in self.by_id or self.by_id[aid].explore_topic != tp]
        for tp in stale_topics:
            self.world.intents.pop(tp, None)
        if stale_topics:
            actions.append("clear_stale_intents")

        # 2) 若停摆源于没有合格的验收人：从待命池或替补席召回一名成员
        unverified = [t for t in self.world.tasks.values() if t.status == "done" and not t.verified_by]
        if unverified:
            def can_verify(a: Agent) -> bool:
                return any(a.id not in t.completed_by and a.affinity("review") >= 0.3 for t in unverified)
            if not any(can_verify(a) for a in self.agents) and (self.benched or self.bench):
                recalled = self._activate_next("stall: 召回可验收成员")
                if recalled:
                    actions.append(f"recall:{recalled.id}")

        # 3) 由最合适的成员临时接管协调权，发紧急通知并给出裁决
        candidates = [a for a in self.agents if self._is_idle(a)] or list(self.agents)
        if candidates:
            def fit(a: Agent) -> float:
                best = 0.0
                for t in self.world.tasks.values():
                    if t.status == "open":
                        best = max(best, a.affinity(t.capability))
                    elif t.status == "in_progress":
                        best = max(best, 0.1)
                return best
            lead = max(candidates, key=lambda a: (fit(a), a.id))
            self.grant_lead(lead, "stall", ttl=4)
            self.send(lead, "emergency", "ALL",
                      f"检测到团队连续 {self._no_progress_ticks} tick 无进展，我来临时协调：清除失效预约并重新分工。")
            pending_ids = [t.id for t in self.world.tasks.values() if t.status != "done"]
            self.lead_decide(lead, f"停摆恢复：优先处理 {', '.join(pending_ids) or '验收'}；失效预约已清除。",
                              refs=pending_ids)
            actions.append(f"lead:{lead.id}")
        self._no_progress_ticks = 0
        self.rec("team.stall.recovered", "team", actions=actions, cleared=cleared)

    # ------------------------------------------------------------------ hub 模式
    def _hub_kickoff(self) -> None:
        plan = self.cfg.hub_plan or {"A": ["store"], "B": ["search"], "C": ["tests", "cli"]}
        self.hub_plan = {k: list(v) for k, v in plan.items()}
        self.rec("lead.assign", "A", plan={k: list(v) for k, v in self.hub_plan.items()})

    def _hub_retry(self) -> None:
        tid = self.cfg.hub_retry_task
        task = self.world.tasks[tid]
        task.status = "open"
        task.owner = None
        task.reserved_for = None
        task.progress = 0
        task.artifacts = {}
        task.completed_by = []
        task.verified_by = None
        for a in self.agents:
            if a.task_id == tid:
                a.task_id = None
        self.hub_plan["B"] = [tid]
        self.rec("lead.retry", "A", task=tid, note=f"验收未通过：让 B 重做 {tid} 模块")

    # ------------------------------------------------------------------ 验收
    def _accept(self) -> AcceptanceResult:
        try:
            self.budget.charge("acceptance", COSTS["acceptance"])
        except BudgetExceeded:
            pass  # 验收是团队的底线义务：预算耗尽也必须给出客观结论
        self.acceptance_runs += 1
        res = self.env.accept()
        self.acceptance = res
        self.rec("acceptance.result", "team", run=self.acceptance_runs, success=res.success,
                 passed=res.passed, total=res.total,
                 results=[vars(r) for r in res.results])
        return res

    def _finalize(self, reason: str) -> None:
        if self.done:
            return
        self.done = True
        ok = bool(self.acceptance and self.acceptance.success)
        reward = 1.0 if ok else 0.0
        perf: dict[str, int] = {}
        for m in self.bus.history:
            perf[m.performative] = perf.get(m.performative, 0) + 1
        by_model: dict[str, int] = {}
        for aid, spent in self.spend_by_agent.items():
            a = self.participated.get(aid)
            model = a.model if a else "unknown"
            by_model[model] = by_model.get(model, 0) + spent
        self.result = {
            "mode": self.cfg.name,
            "kind": self.cfg.kind,
            "reason": reason,
            "success": ok,
            "passed": self.acceptance.passed if self.acceptance else 0,
            "total": self.acceptance.total if self.acceptance else 0,
            "ticks": self.tick,
            "tokens": self.budget.tokens_spent,
            "token_budget": self.budget.tokens_total,
            "messages": self.budget.messages_sent,
            "rework_units": sum(t.reworks for t in self.world.tasks.values()),
            "challenges": sum(1 for m in self.bus.history if m.performative == "challenge"),
            "supports": sum(1 for m in self.bus.history if m.performative == "offer_help"),
            "proposals": perf.get("proposal", 0),
            "handoffs": perf.get("handoff", 0),
            "request_help": perf.get("request_help", 0),
            "shares": perf.get("share", 0),
            "emergencies": perf.get("emergency", 0),
            "findings": sum(1 for e in self.events if e["type"] == "agent.finding"),
            "verified_tasks": sum(1 for t in self.world.tasks.values() if t.verified_by),
            "task_releases": sum(1 for e in self.events if e["type"] == "agent.release"),
            "coordinator_acquires": sum(1 for e in self.events if e["type"] == "lead.acquire"),
            "coordinator_decisions": sum(1 for e in self.events if e["type"] == "lead.decide"),
            "assemblies": sum(1 for e in self.events if e["type"] == "team.assembly"),
            "groups_formed": len(self.world.groups),
            "stalls": sum(1 for e in self.events if e["type"] == "team.stall.detected"),
            "expansions": sum(1 for e in self.events if e["type"] == "team.expand"),
            "contractions": sum(1 for e in self.events if e["type"] == "team.contract"),
            "file_conflicts": sum(1 for e in self.events if e["type"] == "world.file.conflict"),
            "memory_loaded": self.memory is not None,
            "team_reward": reward,
            "reward_by_agent": {aid: reward for aid in self.participated},
            "team_composition": [
                {"id": a.id, "model": a.model, "cost_factor": a.cost_factor}
                for a in self.participated.values()
            ],
            "tokens_by_model": by_model,
            "artifacts": sorted(self.env.artifacts),
            "strategy": dict(self.world.strategy),
            "acceptance": self.acceptance.to_dict() if self.acceptance else None,
            "tokens_by_action": dict(self.budget.by_action),
        }
        self.rec("team.end", "team", reason=reason, success=ok, team_reward=reward,
                 reward_by_agent={aid: reward for aid in self.participated})

    def _snapshot(self) -> None:
        acc = self.acceptance.summary() if self.acceptance else "pending"
        self.snapshots.append({
            "tick": self.tick,
            "minimap": self.world.minimap(self.agents, self.budget, self.tick, acc),
            "agents": [a.public_view() for a in self.agents],
            "tasks": {tid: {"status": t.status, "owner": t.owner, "progress": t.progress,
                            "units": t.work_units, "reworks": t.reworks,
                            "verified_by": t.verified_by, "title": t.title}
                      for tid, t in self.world.tasks.items()},
            "strategy": dict(self.world.strategy),
            "coordinator": dict(self.world.coordinator) if self.world.coordinator else None,
            "groups": {k: {"members": list(v["members"]), "purpose": v["purpose"]}
                       for k, v in self.world.groups.items()},
            "benched": [a.id for a in self.benched],
            "budget_pct": int(100 * self.budget.remaining / self.budget.tokens_total),
        })

    # ------------------------------------------------------------------ 主循环
    def run(self) -> dict[str, Any]:
        self.rec("team.start", "team", mode=self.cfg.name, kind=self.cfg.kind,
                 agents=[{"id": a.id, "name": a.name, "model": a.model} for a in self.agents],
                 bench=[{"id": a.id, "name": a.name, "model": a.model} for a in self.bench],
                 objective=self.goal.objective,
                 criteria=[t for _, t in self.goal.criteria])
        if self.cfg.kind == "hub":
            self._hub_kickoff()
        exhausted = False
        while self.tick < self.cfg.max_ticks and not self.done:
            self.tick += 1
            self._expire_lead()
            self._tick_progress = False
            self._consider_size()
            for agent in list(self.agents):
                if self.done:
                    break
                try:
                    action = decide(self, agent)
                except BudgetExceeded as exc:
                    self.rec("budget.exceeded", agent.id, reason=str(exc))
                    exhausted = True
                    break
                if action in ("wait", "yield"):
                    agent.status = "waiting"
                    agent.idle_streak += 1
                else:
                    agent.idle_streak = 0
                self.rec("agent.decide", agent.id, action=action, status=agent.status,
                         task=agent.task_id)
            self._snapshot()
            if self.world.all_done() and (not self.cfg.verify_tasks or self.world.all_verified()):
                res = self._accept()
                if res.success:
                    self._finalize("accepted")
                elif self.cfg.kind == "hub" and self.hub_retries_used < self.cfg.hub_retries:
                    self.hub_retries_used += 1
                    self._hub_retry()
                else:
                    self._finalize("acceptance_failed")
            elif not exhausted:
                try:
                    self._check_stall()
                except BudgetExceeded as exc:
                    self.rec("budget.exceeded", "team", reason=str(exc))
                    exhausted = True
            if exhausted:
                if self.acceptance is None:
                    self._accept()
                self._finalize("budget_exhausted")
        if not self.done:
            if self.acceptance is None:
                self._accept()
            self._finalize("max_ticks")
        return self.result
