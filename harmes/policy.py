"""决策策略：每个 Agent 每 tick 自主选择一个行动（没有中央派活）。"""
from __future__ import annotations

from .budget import BudgetExceeded
from .agent import Agent


def _handle_inbox(rt, agent: Agent) -> str | None:
    for msg in list(rt.bus.pending(agent.id)):
        if msg.id in agent.answered:
            continue
        agent.answered.add(msg.id)
        if msg.performative == "challenge" and msg.sender != agent.id:
            agent.note(rt.tick, f"收到 {msg.sender} 的质疑 refs={msg.refs}，接受证据并返工")
            rt.send(agent, "accept", msg.sender,
                    f"接受证据，按新事实返工。依据：{msg.evidence[:80]}",
                    refs=list(msg.refs), evidence=msg.evidence)
            task = rt.world.tasks.get(agent.task_id) if agent.task_id else None
            if task is None or task.status != "in_progress":
                agent.task_id = None
            agent.status = "idle"
            return "accept_challenge"
        agent.note(rt.tick, f"收到 {msg.performative} from {msg.sender}: {msg.text[:70]}")
    return None


def _decide_hub(rt, agent: Agent) -> str:
    task = rt.world.tasks.get(agent.task_id) if agent.task_id else None
    if task and task.status == "in_progress" and task.owner == agent.id:
        rt.work(agent)
        return "work"
    agent.task_id = None
    for tid in rt.hub_plan.get(agent.id, []):
        t = rt.world.tasks[tid]
        if t.status == "open" and (t.reserved_for in (None, agent.id)):
            rt.claim(agent, tid, forced=True)
            return "claim"
    return "wait"


def decide(rt, agent: Agent) -> str:
    answered = _handle_inbox(rt, agent)
    if answered:
        return answered

    if rt.cfg.kind == "hub":
        return _decide_hub(rt, agent)

    # 1) 正在探索：继续把实验做完
    if agent.explore_topic:
        rt.explore_step(agent)
        return "explore"

    # 2) 发现未确认的门禁事实，且自己有研究能力、无人认领 -> 主动调查（无需谁指派）
    if rt.cfg.allow_explore:
        for topic in rt.world.gate_topics_pending():
            if rt.world.intents.get(topic) is None and agent.affinity("research") >= 0.5:
                rt.start_explore(agent, topic)
                return "explore_start"

    # 3) 手上有任务：尚未开工且队内有明显更擅长的人空闲时，主动释放让贤；否则继续推进
    task = rt.world.tasks.get(agent.task_id) if agent.task_id else None
    if task and task.status == "in_progress" and task.owner == agent.id:
        if task.progress == 0:
            better = [o for o in rt.agents
                      if o.id != agent.id and o.task_id is None and o.helper_task is None
                      and o.explore_topic is None
                      and o.affinity(task.capability) > agent.affinity(task.capability) + 0.15]
            if better:
                rt.release(agent, reason=f"{better[0].id} 更擅长 {task.capability}", to=better[0].id)
                return "release"
        rt.work(agent)
        return "work"
    agent.task_id = None

    # 3b) 正在支援别人的任务：继续出力
    if agent.helper_task:
        htask = rt.world.tasks.get(agent.helper_task)
        if htask and htask.status == "in_progress":
            rt.work(agent)
            return "help_work"
        agent.helper_task = None

    # 3c) 共享文件租约冲突：主动发现并协商，而不是干等
    #     向写租约持有者 proposal：我先帮你把当前任务做完，释放文件后我接手被我需要的任务。
    if rt.cfg.kind == "team" and rt.cfg.allow_help:
        blocked = [(t, confs, holder) for (t, confs, holder) in rt.lease_blocked_tasks(agent.id)
                   if agent.affinity(t.capability) >= 0.25 and t.id not in agent.lease_proposed]
        if blocked:
            t, confs, holder = max(blocked, key=lambda x: (agent.affinity(x[0].capability), -x[0].work_units))
            holder_task = confs[0][1]
            files = ", ".join(f for f, _ in confs)
            agent.lease_proposed.add(t.id)
            agent.note(rt.tick, f"发现 {t.id} 被 {holder_task} 的写租约阻塞，向 {holder} 提出协作提议")
            rt.rec("world.file.conflict", agent.id, task=t.id, conflicts=confs, detected="proposal")
            rt.send(agent, "proposal", holder,
                    f"我注意到 {t.id} 需要共享文件 {files}，当前由你的 {holder_task} 持有写租约。"
                    f"提议：我先加入 {holder_task} 一起做完，释放后我立即接手 {t.id}。",
                    refs=[t.id, holder_task])
            rt.note_lease_waiter(t.id, agent.id)
            htask = rt.world.tasks.get(holder_task)
            if htask is not None and htask.status == "in_progress":
                if agent.id not in htask.helpers:
                    htask.helpers.append(agent.id)
                members = [m for m in (htask.owner, agent.id) if m]
                rt.form_group(f"task:{holder_task}", f"共同推进 {holder_task}", members)
                agent.helper_task = holder_task
                return "propose_lease_help"
            return "propose"

    # 4) 自主认领：按能力倾向打分选择，而不是等指派
    cands = rt.claimable_tasks(agent.id)
    if cands:
        def score(t):
            s = agent.affinity(t.capability) - 0.02 * t.work_units
            if t.reserved_for == agent.id:
                s += 0.5
            return s

        best = max(cands, key=score)
        if agent.affinity(best.capability) >= 0.25:
            # 认领前礼让：队内有空闲且明显更擅长这项工作的伙伴时，先不抢
            better = [o for o in rt.agents
                      if o.id != agent.id and o.task_id is None and o.helper_task is None
                      and o.explore_topic is None
                      and o.affinity(best.capability) > agent.affinity(best.capability) + 0.15]
            if better and agent.defer < 1:
                agent.defer += 1
                agent.note(rt.tick, f"让贤：{better[0].id} 更擅长 {best.id}，暂不认领")
                return "yield"
            agent.defer = 0
            rt.claim(agent, best.id)
            return "claim"

    # 5) 主动补位：同伴任务在推进但进度落后、尚无帮手，且自己有余力
    if rt.cfg.allow_help:
        for t in rt.world.tasks.values():
            if (t.status == "in_progress" and t.owner and t.owner != agent.id
                    and t.progress >= 1 and t.remaining >= 2 and not t.helpers
                    and agent.affinity(t.capability) >= 0.35):
                rt.send(agent, "offer_help", t.owner,
                        f"我这边空闲，加入 {t.id} 一起推进（剩余 {t.remaining} 单元）。", refs=[t.id])
                t.helpers.append(agent.id)
                agent.helper_task = t.id
                rt.form_group(f"task:{t.id}", f"共同推进 {t.id}", [t.owner, agent.id])
                return "offer_help"

    # 6) 交叉验证：已完成但未被非作者核验的任务
    if rt.cfg.verify_tasks:
        for t in rt.world.tasks.values():
            if (t.status == "done" and not t.verified_by
                    and agent.id not in t.completed_by
                    and agent.affinity("review") >= 0.3):
                rt.verify(agent, t.id)
                return "verify"

    return "wait"
