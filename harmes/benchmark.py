"""多场景、多扰动种子的 benchmark：比较单 Agent / 主 Agent 派活 / Harmes 团队 / 消融。

- 场景：个人知识库（隐藏假设 + 门禁）、插件系统（共享文件写冲突 + 动态规模）
- 扰动：seed 轮换"谁擅长什么"（能力倾向在成员间轮换），检验结论是否依赖固定分工
- 全部为本地确定性执行（脚本化认知 + 独立验收器真实子进程），不调用任何模型 API
"""
from __future__ import annotations

import statistics
from datetime import datetime
from typing import Any, Callable

from . import scenarios as scn

DEFAULT_SEEDS = [0, 1, 2]

METRIC_FIELDS = ["ticks", "tokens", "messages", "findings", "challenges", "rework_units",
                 "supports", "verified_tasks", "proposals", "handoffs", "request_help",
                 "file_conflicts", "stalls", "expansions", "contractions"]


def run_case(scenario_key: str, variant_key: str, seed: int) -> dict[str, Any]:
    sc = scn.SCENARIOS[scenario_key]
    rt, _cfg, _agents, _bench = scn.build_runtime(sc, variant_key, seed)
    return rt.run()


def run_benchmark(scenario_keys: list[str] | None = None,
                  seeds: list[int] | None = None,
                  progress: Callable[[str, str, int, dict[str, Any]], None] | None = None
                  ) -> dict[str, Any]:
    scenario_keys = list(scenario_keys or scn.SCENARIOS.keys())
    seeds = list(seeds if seeds is not None else DEFAULT_SEEDS)
    rows: list[dict[str, Any]] = []
    for skey in scenario_keys:
        sc = scn.SCENARIOS[skey]
        for variant in scn.VARIANT_ORDER:
            results = []
            for seed in seeds:
                res = run_case(skey, variant, seed)
                if progress:
                    progress(skey, variant, seed, res)
                results.append({
                    "seed": seed,
                    **{k: res.get(k) for k in ("success", "passed", "total", "reason",
                                               *METRIC_FIELDS)},
                })
            rows.append(_aggregate(sc, variant, results))
    return {
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "seeds": seeds,
        "scenarios": [
            {"key": k, "label": scn.SCENARIOS[k].label,
             "objective": scn.SCENARIOS[k].objective,
             "criteria": [c for _, c in scn.SCENARIOS[k].criteria]}
            for k in scenario_keys
        ],
        "rows": rows,
    }


def _aggregate(sc, variant: str, results: list[dict[str, Any]]) -> dict[str, Any]:
    def mean(key: str) -> float:
        return round(statistics.fmean([(r.get(key) or 0) for r in results]), 1) if results else 0.0

    successes = sum(1 for r in results if r["success"])
    row: dict[str, Any] = {
        "scenario": sc.key,
        "scenario_label": sc.label,
        "variant": variant,
        "label": scn.VARIANT_SHORT.get(variant, variant),
        "runs": len(results),
        "successes": successes,
        "success_rate": round(successes / len(results), 3) if results else 0.0,
        "total": results[0]["total"] if results else 0,
        "passed_mean": mean("passed"),
        "per_seed": [
            {"seed": r["seed"], "success": r["success"], "passed": r["passed"],
             "ticks": r["ticks"], "tokens": r["tokens"], "reason": r["reason"]}
            for r in results
        ],
    }
    for m in METRIC_FIELDS:
        row[m + "_mean"] = mean(m)
    return row


def render_markdown(data: dict[str, Any]) -> str:
    seeds = data["seeds"]
    lines = [
        "# Harmes Benchmark 汇总（自动生成）",
        "",
        f"- 生成时间：{data['generated_at']}",
        f"- 种子（能力倾向轮换）：`{seeds}` —— 每个种子下，同一场景的所有模式使用同一套成员画像",
        "- 认知：确定性脚本策略；验收：独立验收器在临时目录真实执行（子进程 unittest / 真实 SQLite FTS5 / CLI / importlib 加载）",
        "- 约束：本轮未调用任何模型 API；结论只适用于这些场景与参数，不代表真实 LLM 团队表现",
        "",
        "## 1. 主表（各模式在全部种子上的聚合）",
        "",
        "| 场景 | 模式 | 成功率 | 平均验收 | ticks | tokens | 消息 | 质疑 | 返工 | 支援 | 文件冲突 | 扩编 | 停摆恢复 |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for r in data["rows"]:
        lines.append(
            f"| {r['scenario_label']} | {r['label']} | {r['successes']}/{r['runs']} "
            f"| {r['passed_mean']:.1f}/{r['total']} | {r['ticks_mean']:.1f} | {r['tokens_mean']:.0f} "
            f"| {r['messages_mean']:.1f} | {r['challenges_mean']:.1f} | {r['rework_units_mean']:.1f} "
            f"| {r['supports_mean']:.1f} | {r['file_conflicts_mean']:.1f} | {r['expansions_mean']:.1f} "
            f"| {r['stalls_mean']:.1f} |"
        )
    lines += ["", "## 2. 逐种子明细（是否通过 · 验收 · ticks · tokens · 结束原因）", ""]
    for r in data["rows"]:
        detail = "；".join(
            f"s{p['seed']}: {'PASS' if p['success'] else 'FAIL'} {p['passed']}/{r['total']} "
            f"{p['ticks']}t/{p['tokens']}tok ({p['reason']})"
            for p in r["per_seed"]
        )
        lines.append(f"- **{r['scenario_label']} · {r['label']}**：{detail}")
    lines += [
        "",
        "## 3. 怎么读这张表",
        "",
        "- **成功率**是主指标：同一场景、同一种子（同一套能力画像）下，比较四种模式。",
        "- **知识库场景**考的是「规划者事先不知道的事」（FTS5 中文分词）；**插件场景**考的是「共享文件写冲突下的协调」（两个任务都要改 `app/registry.py`）。",
        "- 能力倾向按种子轮换：团队与消融不依赖固定成员标签；hub 的静态派活表按 id 写死，轮换后是否还成立要看逐种子明细。",
        "- 所有数值均为脚本化模拟的 token 当量，只用于同场景内比较相对成本，不是真实 API 计费。",
        "",
    ]
    return "\n".join(lines)
