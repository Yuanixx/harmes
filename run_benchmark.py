"""运行多场景 benchmark 并写出 out/benchmark.md 与 out/benchmark.json。

用法：  python run_benchmark.py [--seeds 0,1,2] [--scenarios kb,plugins]
"""
from __future__ import annotations

import argparse
import json
import os
import sys

from harmes import benchmark as bench
from harmes import scenarios as scn

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seeds", default="0,1,2")
    ap.add_argument("--scenarios", default=",".join(scn.SCENARIOS.keys()))
    args = ap.parse_args()
    seeds = [int(s) for s in args.seeds.split(",") if s.strip() != ""]
    scenarios = [s for s in args.scenarios.split(",") if s.strip()]

    def progress(skey: str, variant: str, seed: int, res: dict) -> None:
        print(f"  {skey:<8} {variant:<18} seed={seed} {'PASS' if res['success'] else 'FAIL'} "
              f"{res['passed']}/{res['total']} ticks={res['ticks']} tokens={res['tokens']}")

    print("== Harmes Benchmark（多场景 × 多扰动种子）==")
    data = bench.run_benchmark(scenarios, seeds, progress=progress)
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "benchmark.json"), "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
    with open(os.path.join(OUT, "benchmark.md"), "w", encoding="utf-8") as fh:
        fh.write(bench.render_markdown(data))

    print("\n汇总：")
    for r in data["rows"]:
        print(f"{r['scenario_label']:<8} {r['label']:<18} 成功率 {r['successes']}/{r['runs']} "
              f"验收 {r['passed_mean']:.1f}/{r['total']} ticks={r['ticks_mean']:.1f} "
              f"tokens={r['tokens_mean']:.0f} 冲突={r['file_conflicts_mean']:.1f} "
              f"扩编={r['expansions_mean']:.1f} 停摆={r['stalls_mean']:.1f}")
    print(f"\n已生成：{os.path.join(OUT, 'benchmark.md')} / benchmark.json")
    return 0


if __name__ == "__main__":
    sys.exit(main())
