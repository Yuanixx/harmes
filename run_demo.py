"""Harmes 演示入口：在知识库与插件系统两个场景下运行多模式，输出事件日志、报告与交互式回放。

用法：  python run_demo.py
产物：  out/events_<mode>.jsonl、out/events_plugins_<variant>.jsonl
        out/report.md、out/report_plugins.md、out/report.json、out/report_plugins.json
        out/replay.html、out/replay_plugins.html、out/strategy_memory.json
"""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime

from harmes import memory as memory_mod
from harmes import scenario_kb as sc
from harmes import scenarios as scn
from harmes.environment import Environment
from harmes.replay import build_html
from harmes.retrospective import build_retrospective
from harmes.runtime import ModeConfig, TeamRuntime

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")


def _dump_events(path: str, events: list[dict]) -> None:
    with open(path, "w", encoding="utf-8") as fh:
        for e in events:
            fh.write(json.dumps(e, ensure_ascii=False) + "\n")


def _payload(rt: TeamRuntime, label: str, res: dict) -> dict:
    return {
        "label": label,
        "result": res,
        "events": rt.events,
        "snapshots": rt.snapshots,
        "retro": build_retrospective(rt.events, res),
        "messages": [vars(m) for m in rt.bus.history],
    }


def _write_replay(path: str, runs: dict, order: list[str], now: str, objective: str,
                  criteria: list, constraints: list, default_run: str) -> None:
    payload = {
        "generated_at": now,
        "objective": objective,
        "criteria": [t for _, t in criteria],
        "constraints": list(constraints),
        "order": order,
        "default_run": default_run,
        "runs": runs,
    }
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(build_html(payload))


def run_kb_demo(now: str):
    runs: dict = {}
    runtimes: dict = {}
    summary_rows = []

    for key, cfg in zip(sc.MODE_KEYS, sc.mode_configs()):
        agents = sc.SOLO_AGENT if cfg.kind == "solo" else sc.TEAM_AGENTS
        rt = TeamRuntime(cfg, sc.make_goal(cfg.token_budget), agents, sc.make_tasks(), Environment())
        res = rt.run()
        runtimes[key] = rt
        _dump_events(os.path.join(OUT, f"events_{key}.jsonl"), rt.events)
        runs[key] = _payload(rt, cfg.name, res)
        summary_rows.append((key, cfg.name, res))

    # 跨任务团队记忆：把第一次 team 运行的已确认事实与策略带入第二轮任务
    team_rt = runtimes["team"]
    mem = memory_mod.snapshot(team_rt.world, runs["team"]["result"], runs["team"]["retro"])
    memory_mod.save(os.path.join(OUT, "strategy_memory.json"), mem)

    cfg_mem = ModeConfig(**{**sc.mode_configs()[2].__dict__, "name": "C2 · 团队 + 跨任务记忆"})
    rt_mem = TeamRuntime(cfg_mem, sc.make_goal(cfg_mem.token_budget), sc.TEAM_AGENTS,
                         sc.make_tasks(), Environment(), memory=mem)
    res_mem = rt_mem.run()
    _dump_events(os.path.join(OUT, "events_team_memory.jsonl"), rt_mem.events)
    runs["team_memory"] = _payload(rt_mem, cfg_mem.name, res_mem)
    summary_rows.append(("team_memory", cfg_mem.name, res_mem))

    order = list(sc.MODE_KEYS) + ["team_memory"]
    with open(os.path.join(OUT, "report.json"), "w", encoding="utf-8") as fh:
        json.dump({k: {"label": v["label"], "result": v["result"], "retro": v["retro"]}
                   for k, v in runs.items()}, fh, ensure_ascii=False, indent=2)
    _write_replay(os.path.join(OUT, "replay.html"), runs, order, now,
                  sc.OBJECTIVE, sc.CRITERIA, sc.CONSTRAINTS, "team")
    with open(os.path.join(OUT, "report.md"), "w", encoding="utf-8") as fh:
        fh.write(_render_md(now, summary_rows, runs))
    return runs, summary_rows


def run_plugins_demo(now: str):
    sc_obj = scn.SCENARIOS["plugins"]
    variants = ["solo", "hub", "team", "team_no_challenge"]
    runs: dict = {}
    summary_rows = []

    for variant in variants:
        rt, cfg, _agents, _bench = scn.build_runtime(sc_obj, variant, 0)
        res = rt.run()
        _dump_events(os.path.join(OUT, f"events_plugins_{variant}.jsonl"), rt.events)
        runs[variant] = _payload(rt, cfg.name, res)
        summary_rows.append((variant, cfg.name, res))

    with open(os.path.join(OUT, "report_plugins.json"), "w", encoding="utf-8") as fh:
        json.dump({k: {"label": v["label"], "result": v["result"], "retro": v["retro"]}
                   for k, v in runs.items()}, fh, ensure_ascii=False, indent=2)
    _write_replay(os.path.join(OUT, "replay_plugins.html"), runs, variants, now,
                  sc_obj.objective, sc_obj.criteria, sc_obj.constraints, "team")
    with open(os.path.join(OUT, "report_plugins.md"), "w", encoding="utf-8") as fh:
        fh.write(_render_plugins_md(now, summary_rows, runs))
    return runs, summary_rows


def main() -> int:
    os.makedirs(OUT, exist_ok=True)
    now = datetime.now().isoformat(timespec="seconds")

    kb_runs, kb_rows = run_kb_demo(now)
    pl_runs, pl_rows = run_plugins_demo(now)

    print("== Harmes 演示 · 场景一：个人知识库（隐藏假设 + 门禁）==")
    for _key, name, res in kb_rows:
        print(f"{name:<26} {'PASS' if res['success'] else 'FAIL'} {res['passed']}/{res['total']} "
              f"ticks={res['ticks']:<3} tokens={res['tokens']:<5} msgs={res['messages']} "
              f"findings={res['findings']} challenges={res['challenges']} reworks={res['rework_units']} "
              f"supports={res['supports']} verified={res['verified_tasks']} reason={res['reason']}")
    print("\n== Harmes 演示 · 场景二：插件系统（共享文件写冲突 + 动态规模）==")
    for _key, name, res in pl_rows:
        print(f"{name:<28} {'PASS' if res['success'] else 'FAIL'} {res['passed']}/{res['total']} "
              f"ticks={res['ticks']:<3} tokens={res['tokens']:<5} msgs={res['messages']} "
              f"conflicts={res['file_conflicts']} proposals={res['proposals']} handoffs={res['handoffs']} "
              f"expands={res['expansions']} contracts={res['contractions']} stalls={res['stalls']} "
              f"verified={res['verified_tasks']} reason={res['reason']}")
    print(f"\n已生成：{OUT}")
    return 0


def _render_md(now: str, rows, runs) -> str:
    lines = [
        "# Harmes MVP 运行报告（自动生成）",
        "",
        f"- 生成时间：{now}",
        f"- 目标：{sc.OBJECTIVE}",
        "- 认知策略：脚本化（确定性），验收为真实子进程执行",
        "",
        "| 模式 | 结果 | 验收 | ticks | token 当量 | 消息 | 发现 | 质疑 | 返工 | 支援 | 请求支援 | 提案 | 交接 | 交叉验证 | 结束原因 |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for _key, name, r in rows:
        lines.append(
            f"| {name} | {'通过' if r['success'] else '未通过'} | {r['passed']}/{r['total']} | {r['ticks']} | "
            f"{r['tokens']} | {r['messages']} | {r['findings']} | {r['challenges']} | {r['rework_units']} | "
            f"{r['supports']} | {r['request_help']} | {r['proposals']} | {r['handoffs']} | "
            f"{r['verified_tasks']} | {r['reason']} |"
        )

    lines += ["", "## 验收明细（C · Harmes 自主团队）", ""]
    team = runs["team"]["result"]
    acc = team["acceptance"]
    for x in acc["results"]:
        lines.append(f"- {'PASS' if x['ok'] else 'FAIL'} **{x['cid']}** {x['text']} —— `{x['detail'][:160]}`")

    lines += ["", "## 关键轨迹（C · Harmes 自主团队）", ""]
    for e in runs["team"]["events"]:
        t = e["type"]
        if t == "agent.claim":
            lines.append(f"- t{e['t']} `{e['actor']}` 认领 `{e['task']}`（params={e.get('params')}）")
        elif t == "agent.explore.start":
            lines.append(f"- t{e['t']} `{e['actor']}` 主动调查 `{e['topic']}`（无需指派）")
        elif t == "agent.finding":
            lines.append(f"- t{e['t']} `{e['actor']}` 实验确认事实 `{e['claim']}`：{e['evidence'][:120]}")
        elif t == "lead.acquire":
            lines.append(f"- t{e['t']} `{e['actor']}` 取得临时协调权（scope={e['scope']}, ttl={e['ttl']}）")
        elif t == "lead.decide":
            lines.append(f"- t{e['t']} `{e['actor']}` 行使协调权裁决：{e['text']}")
        elif t == "agent.message" and e["performative"] == "challenge":
            lines.append(f"- t{e['t']} `{e['actor']}` → `{e['to']}` 提出质疑 `{e['refs']}`（附带证据）")
        elif t == "world.task.rework":
            lines.append(f"- t{e['t']} 任务 `{e['task']}` 因假设被推翻被打回返工")
        elif t == "agent.message" and e["performative"] == "accept":
            lines.append(f"- t{e['t']} `{e['actor']}` 接受证据：{e['text'][:70]}")
        elif t == "agent.message" and e["performative"] == "request_help":
            lines.append(f"- t{e['t']} `{e['actor']}` 主动请求支援：{e['text'][:60]}")
        elif t == "agent.message" and e["performative"] == "offer_help":
            lines.append(f"- t{e['t']} `{e['actor']}` 主动支援 `{e['to']}`：{e['text'][:60]}")
        elif t == "agent.message" and e["performative"] == "handoff":
            lines.append(f"- t{e['t']} `{e['actor']}` → `{e['to']}` 交接：{e['text'][:60]}")
        elif t == "agent.release":
            lines.append(f"- t{e['t']} `{e['actor']}` 主动释放/让出 `{e['task']}`（{e['reason']}）")
        elif t == "agent.complete":
            lines.append(f"- t{e['t']} `{e['task']}` 完成，交付 {', '.join(e['files'])}（参与：{', '.join(e['by'])}）")
        elif t == "agent.verify":
            lines.append(f"- t{e['t']} `{e['actor']}` 交叉验证 `{e['task']}`")
        elif t == "acceptance.result":
            lines.append(f"- t{e['t']} 独立验收第 {e['run']} 次：{e['passed']}/{e['total']}"
                         f"{' 全部通过' if e['success'] else ' 未通过'}")

    lines += ["", "## 赛后复盘（C · Harmes 自主团队）", ""]
    retro = runs["team"]["retro"]
    for title, key in (("有效行为", "worked"), ("失败行为 / 成本", "failed"), ("下次改进", "next_time")):
        lines.append(f"**{title}**")
        for x in retro[key]:
            lines.append(f"- {x}")
        lines.append("")

    lines += ["", "## 跨任务团队记忆（第二轮：C2）", ""]
    mem_run = runs.get("team_memory")
    if mem_run:
        r = mem_run["result"]
        lines.append("- 记忆来源：`out/strategy_memory.json`（第一轮团队运行确认过的事实与策略）")
        lines.append(
            f"- 第二轮结果：{'通过' if r['success'] else '未通过'}，验收 {r['passed']}/{r['total']}，"
            f"ticks={r['ticks']}，tokens={r['tokens']}，findings={r['findings']}，"
            f"challenges={r['challenges']}，reworks={r['rework_units']}，"
            f"memory_loaded={r['memory_loaded']}"
        )

    lines += [
        "## 诚实声明",
        "",
        "- 认知（提案、判断、措辞）由确定性脚本策略生成，不是真实 LLM；因此本报告只证明**协作机制可运行、可复现、可隔离变量**，不构成“Harmes 优于单 Agent”的普适结论。",
        "- 验收（C1–C6）是真实执行的：在临时目录落盘交付物后，用子进程跑 `unittest`、真实 SQLite FTS5 查询与 CLI 往返；细节见 `acceptance.py`。",
        "- 结论只针对本场景（个人知识库 MVP）与当前参数；真实模型实验属于下一阶段（见 `docs/MVP-report.md`）。",
        "- 多场景 / 多扰动种子的汇总见 `out/benchmark.md`（由 `run_benchmark.py` 生成）。",
        "",
        f"团队共享收益：`R_team = {team['team_reward']}`，成员相同：`{team['reward_by_agent']}`",
        "",
    ]
    return "\n".join(lines)


def _render_plugins_md(now: str, rows, runs) -> str:
    team = runs["team"]["result"]
    lines = [
        "# Harmes 运行报告 · 场景二：插件系统（共享文件写冲突）（自动生成）",
        "",
        f"- 生成时间：{now}",
        f"- 目标：{scn.SCENARIOS['plugins'].objective}",
        "- 场景难点：`auth` 与 `export` 两个任务都要写 `app/registry.py`，写租约互斥；"
        "等的人不能干等，要么协商先帮忙再接手，要么按需扩编",
        "- 认知策略：脚本化（确定性），验收为真实子进程执行",
        "",
        "| 模式 | 结果 | 验收 | ticks | token 当量 | 消息 | 文件冲突 | 提案 | 交接 | 请求支援 | 扩编 | 收缩 | 停摆恢复 | 交叉验证 | 结束原因 |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for _key, name, r in rows:
        lines.append(
            f"| {name} | {'通过' if r['success'] else '未通过'} | {r['passed']}/{r['total']} | {r['ticks']} | "
            f"{r['tokens']} | {r['messages']} | {r['file_conflicts']} | {r['proposals']} | {r['handoffs']} | "
            f"{r['request_help']} | {r['expansions']} | {r['contractions']} | {r['stalls']} | "
            f"{r['verified_tasks']} | {r['reason']} |"
        )

    lines += ["", "## 验收明细（Harmes 自主团队）", ""]
    for x in team["acceptance"]["results"]:
        lines.append(f"- {'PASS' if x['ok'] else 'FAIL'} **{x['cid']}** {x['text']} —— `{x['detail'][:160]}`")

    lines += ["", "## 关键轨迹（Harmes 自主团队）", ""]
    for e in runs["team"]["events"]:
        t = e["type"]
        if t == "world.file.conflict":
            lines.append(f"- t{e['t']} `{e['actor']}` 发现共享文件写冲突：`{e['task']}` 被 `{e['conflicts']}` 占用")
        elif t == "agent.message" and e["performative"] in ("proposal", "handoff", "offer_help", "request_help"):
            lines.append(f"- t{e['t']} `{e['actor']}` → `{e['to']}` **{e['performative']}**：{e['text'][:70]}")
        elif t == "agent.claim":
            lines.append(f"- t{e['t']} `{e['actor']}` 认领 `{e['task']}`")
        elif t == "agent.release":
            lines.append(f"- t{e['t']} `{e['actor']}` 释放 `{e['task']}`（{e['reason']}）")
        elif t == "team.expand":
            lines.append(f"- t{e['t']} 按需扩编：`{e['agent']}` 上场（{e['source']}，{e['reason']}）")
        elif t == "team.contract":
            lines.append(f"- t{e['t']} 收缩待命：`{e['actor']}` 下场（{e['reason']}）")
        elif t == "agent.complete":
            lines.append(f"- t{e['t']} `{e['task']}` 完成，交付 {', '.join(e['files'])}（参与：{', '.join(e['by'])}）")
        elif t == "agent.verify":
            lines.append(f"- t{e['t']} `{e['actor']}` 交叉验证 `{e['task']}`")

    lines += ["", "## 赛后复盘（Harmes 自主团队）", ""]
    retro = runs["team"]["retro"]
    for title, key in (("有效行为", "worked"), ("失败行为 / 成本", "failed"), ("下次改进", "next_time")):
        lines.append(f"**{title}**")
        for x in retro[key]:
            lines.append(f"- {x}")
        lines.append("")

    lines += [
        "## 诚实声明",
        "",
        "- 认知为确定性脚本策略，不是真实 LLM；验收（P1–P6）真实执行：子进程 unittest、importlib 加载注册表、CLI 往返。",
        "- 该场景里 hub（静态派活）也能通过，且 ticks/token 更少：静态派活在这种「任务固定、冲突可由租约串行化」的场景里恰好够用；"
        "团队的协商与扩编带来额外消息成本。两种场景的对照见 `out/benchmark.md`。",
        "- 多模型为**模拟档位**（`sim-strong` / `sim-fast` 以成本系数与能力画像表示），不是真实多模型 API 调用。",
        "",
        f"团队共享收益：`R_team = {team['team_reward']}`，成员相同：`{team['reward_by_agent']}`",
        "",
    ]
    return "\n".join(lines)


if __name__ == "__main__":
    sys.exit(main())
