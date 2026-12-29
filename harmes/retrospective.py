"""赛后复盘：从事件日志自动生成本局的有效行为、失败行为与下次改进。"""
from __future__ import annotations

from typing import Any


def _ev(events: list[dict], etype: str) -> list[dict]:
    return [e for e in events if e["type"] == etype]


def build_retrospective(events: list[dict], result: dict[str, Any]) -> dict[str, list[str]]:
    worked: list[str] = []
    failed: list[str] = []
    next_time: list[str] = []

    findings = _ev(events, "agent.finding")
    msgs = _ev(events, "agent.message")
    challenges = [m for m in msgs if m.get("performative") == "challenge"]
    reworks = _ev(events, "world.task.rework")
    supports = [m for m in msgs if m.get("performative") == "offer_help"]
    proposals = [m for m in msgs if m.get("performative") == "proposal"]
    handoffs = [m for m in msgs if m.get("performative") == "handoff"]
    verifies = _ev(events, "agent.verify")
    conflicts = _ev(events, "world.file.conflict")
    expands = _ev(events, "team.expand")
    contracts = _ev(events, "team.contract")
    stalls = _ev(events, "team.stall.detected")

    if findings:
        f = findings[0]
        worked.append(f"t{f['t']} {f['actor']} 在门禁事实未确认前主动做实验，拿到可复现证据（{f['evidence'][:80]}…）")
    if challenges:
        c = challenges[0]
        worked.append(f"t{c['t']} {c['actor']} 用证据质疑既有假设（refs={c.get('refs')}），而不是等负责人自己发现")
    if reworks:
        worked.append("t{} 依赖该假设的任务被自动打回返工：{}，策略更新为 {}".format(
            reworks[0]["t"], ", ".join(e["task"] for e in reworks), result.get("strategy", "trigram")))
    if supports:
        s = supports[0]
        worked.append(f"t{s['t']} {s['actor']} 主动补位支援 {s['to']}（offer_help），缩短任务完成时间")
    if proposals:
        p = proposals[0]
        worked.append(f"t{p['t']} {p['actor']} 发现共享文件写租约冲突，主动向持有者 {p['to']} 提出 proposal 协商"
                      f"（先协助完成再接手），而不是空等")
    if handoffs:
        h = handoffs[0]
        worked.append(f"以 handoff 明确移交任务/文件租约 {len(handoffs)} 次（例：t{h['t']} {h['actor']} → {h['to']}）")
    if expands:
        e = expands[0]
        worked.append(f"t{e['t']} 待办多于空闲人手，按需扩编：{e['agent']} 上场（{e['source']}，原因：{e.get('reason', '')}）")
    if contracts:
        c = contracts[0]
        worked.append(f"t{c['t']} 待办已被覆盖，{c['actor']} 下场待命（动态收缩，不占活跃编制）")
    if stalls:
        worked.append(f"t{stalls[0]['t']} 检测到停摆并自动恢复（清失效预约 / 召回 / 临时协调），避免全员空等")
    if verifies:
        pair = "、".join(f"{v['actor']}→{v['task']}" for v in verifies)
        worked.append(f"非作者交叉验证 {len(verifies)} 个任务：{pair}")
    if result.get("success"):
        worked.append(f"独立验收 {result['passed']}/{result['total']} 通过，团队共享同一奖励 R_team={result['team_reward']}")

    if not result.get("success"):
        ct = _ev(events, "world.contradiction.unresolved")
        if ct:
            failed.append(f"t{ct[0]['t']} 已确认的事实与既有假设冲突，但缺少质疑机制，冲突被留在原地未触发返工")
        acc = result.get("acceptance") or {}
        for r in acc.get("results", []):
            if not r["ok"]:
                failed.append(f"验收项 {r['cid']} 未通过：{r['text']}（{r['detail'][:90]}）")
        if result.get("reason") == "acceptance_failed":
            failed.append("验收失败后没有再分配调查预算，属于无效重试")
    if result.get("ticks", 0) > 0:
        tok_per_tick = result["tokens"] // max(1, result["ticks"])
        failed.append(f"成本观察：{result['ticks']} tick、{result['tokens']} token 当量（约 {tok_per_tick}/tick）、"
                      f"{result['messages']} 条消息")
    if result.get("rework_units", 0) == 0 and result.get("success") is False:
        failed.append("全程没有一次返工，说明方案从未被真正质疑过")
    if conflicts and not proposals and result.get("kind") == "team":
        failed.append("发现共享文件冲突后没有主动协商（proposal），只是在等租约释放")

    if not challenges and result.get("kind") == "team":
        next_time.append("有成员发现与既有假设冲突的证据时，必须走 challenge 并自动触发返工")
    next_time.append("高风险技术选型（分词器、编码、兼容性）先做小规模实验，再让依赖它的任务开工")
    if result.get("messages", 0) > 8:
        next_time.append("讨论消息已偏多：关键结论应合并为一条带证据的广播，减少寒暄")
    next_time.append("保持交叉验证由非作者执行，验收只认可复现的检查结果")
    if proposals or conflicts:
        next_time.append("共享文件冲突优先走 proposal + handoff 协商，任务完成即释放租约并移交")
    if expands:
        next_time.append("被临时召回/扩编的成员要先补齐交叉验证资格，避免出现无人能验收的任务")

    return {"worked": worked, "failed": failed, "next_time": next_time}
