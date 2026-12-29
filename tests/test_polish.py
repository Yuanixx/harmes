"""本轮打磨新增机制的回归测试：共享文件协商、停摆恢复、动态规模、异构档位、benchmark。"""
from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from harmes import benchmark as bench            # noqa: E402
from harmes import scenarios as scn              # noqa: E402
from harmes import scenario_kb as kb             # noqa: E402
from harmes import scenario_plugins as sp        # noqa: E402
from harmes.acceptance import AcceptanceResult, CriterionResult  # noqa: E402
from harmes.environment import Environment       # noqa: E402
from harmes.runtime import ModeConfig, TeamRuntime  # noqa: E402
from harmes.types import Task, TeamGoal          # noqa: E402


class _OkEnv(Environment):
    def accept(self) -> AcceptanceResult:
        r = AcceptanceResult()
        r.results.append(CriterionResult("X", "dummy", True, "ok"))
        return r


class PluginScenarioTest(unittest.TestCase):
    def test_team_solves_shared_file_conflict_by_negotiation(self):
        sc = scn.SCENARIOS["plugins"]
        rt, cfg, agents, bench_specs = scn.build_runtime(sc, "team", 0)
        res = rt.run()
        self.assertTrue(res["success"], res["acceptance"])
        self.assertEqual(res["passed"], res["total"])
        self.assertGreaterEqual(res["file_conflicts"], 1, "应在真实轨迹里发现共享文件写冲突")
        self.assertGreaterEqual(res["proposals"], 1, "应发出 lease 协商 proposal")
        self.assertGreaterEqual(res["handoffs"], 1, "应在释放共享文件后发 handoff")
        self.assertGreaterEqual(res["expansions"], 1, "待办多于空闲人手时应按需扩编")
        self.assertIn("team.expand", [e["type"] for e in rt.events])
        self.assertTrue(any(g.startswith("task:") for g in rt.world.groups))
        # 两次写入注册表后，最终产物里两个插件都必须存在
        registry = rt.env.artifacts["app/registry.py"]
        self.assertIn("'auth'", registry)
        self.assertIn("'export'", registry)

    def test_plugins_solo_and_hub_are_real_runs(self):
        sc = scn.SCENARIOS["plugins"]
        for variant in ("solo", "hub"):
            rt, _cfg, _a, _b = scn.build_runtime(sc, variant, 0)
            res = rt.run()
            self.assertTrue(res["success"], (variant, res["acceptance"]))
            self.assertEqual(res["passed"], res["total"])

    def test_plugins_no_challenge_also_passes_no_hidden_assumption(self):
        # 该场景没有"隐藏假设"，质疑机制无用武之地：消融与完整团队结果一致（诚实对照）
        sc = scn.SCENARIOS["plugins"]
        team = scn.build_runtime(sc, "team", 0)[0].run()
        nc = scn.build_runtime(sc, "team_no_challenge", 0)[0].run()
        self.assertTrue(team["success"] and nc["success"])
        self.assertEqual(team["challenges"], 0)
        self.assertEqual(nc["challenges"], 0)


class MixedModelTest(unittest.TestCase):
    def test_plugins_team_uses_mixed_model_tiers(self):
        sc = scn.SCENARIOS["plugins"]
        rt, _cfg, _a, _b = scn.build_runtime(sc, "team", 0)
        res = rt.run()
        comp = {c["id"]: c["model"] for c in res["team_composition"]}
        self.assertIn("sim-strong", comp.values())
        self.assertIn("sim-fast", comp.values())
        by_model = res["tokens_by_model"]
        self.assertEqual(set(by_model), {"sim-strong", "sim-fast"})
        # 所有行动消耗按模型归集，加上一次验收费用应等于总消耗
        self.assertEqual(sum(by_model.values()) + 400, res["tokens"])

    def test_cost_factor_scales_action_spend(self):
        cfg = ModeConfig("cost", "team", allow_explore=False, allow_challenge=False,
                         enforce_gate=False, verify_tasks=False, allow_help=False,
                         token_budget=60_000, max_messages=10)
        tasks = [Task(id="store", title="s", capability="storage", work_units=2)]
        cheap = TeamRuntime(cfg, TeamGoal("x", []), kb.SOLO_AGENT, tasks, _OkEnv())
        res_cheap = cheap.run()
        from harmes.agent import AgentSpec
        pricey = [AgentSpec("S", "Solo", dict(kb.SOLO_AGENT[0].capabilities), cost_factor=2.0)]
        rt = TeamRuntime(cfg, TeamGoal("x", []), pricey,
                         [Task(id="store", title="s", capability="storage", work_units=2)], _OkEnv())
        res_pricey = rt.run()
        self.assertEqual(res_cheap["tokens_by_model"], {"sim-standard": res_cheap["tokens"] - 400})
        self.assertGreater(res_pricey["tokens"], res_cheap["tokens"])


class StallRecoveryTest(unittest.TestCase):
    def test_ghost_reservation_deadlock_is_detected_and_recovered(self):
        tasks = kb.make_tasks()
        tasks[0].reserved_for = "Z"   # 预约给已不存在的成员 -> 没人能认领 -> 全员等待
        cfg = ModeConfig("stall", "team", stall_window=2, max_ticks=60,
                         token_budget=60_000, max_messages=24)
        rt = TeamRuntime(cfg, kb.make_goal(cfg.token_budget), kb.TEAM_AGENTS, tasks, Environment())
        res = rt.run()
        self.assertTrue(res["success"], res["acceptance"])
        self.assertGreaterEqual(res["stalls"], 1)
        types = [e["type"] for e in rt.events]
        self.assertIn("team.stall.detected", types)
        self.assertIn("team.stall.recovered", types)
        self.assertGreaterEqual(res["emergencies"], 1)
        self.assertTrue(any(e["type"] == "lead.acquire" and e.get("scope") == "stall" for e in rt.events))
        recovered = next(e for e in rt.events if e["type"] == "team.stall.recovered")
        self.assertIn("clear_stale_reservations", recovered["actions"])
        self.assertIn("store", recovered["cleared"])

    def test_normal_team_run_has_no_false_stall(self):
        cfg = kb.mode_configs()[2]
        rt = TeamRuntime(cfg, kb.make_goal(cfg.token_budget), kb.TEAM_AGENTS,
                         kb.make_tasks(), Environment())
        res = rt.run()
        self.assertTrue(res["success"])
        self.assertEqual(res["stalls"], 0)


class DynamicSizeTest(unittest.TestCase):
    def test_contraction_benches_idle_agent_when_work_is_covered(self):
        cfg = ModeConfig("dyn", "team", allow_explore=False, allow_challenge=False,
                         enforce_gate=False, verify_tasks=False, allow_help=False,
                         token_budget=60_000, max_messages=10, stall_window=3,
                         allow_dynamic_size=True, min_agents=2)
        tasks = [
            Task(id="store", title="s", capability="storage", work_units=2),
            Task(id="search", title="q", capability="search", work_units=2),
        ]
        goal = TeamGoal("x", [], token_budget=cfg.token_budget, max_agents=3)
        rt = TeamRuntime(cfg, goal, kb.TEAM_AGENTS, tasks, _OkEnv())
        res = rt.run()
        self.assertTrue(res["success"])
        self.assertGreaterEqual(res["contractions"], 1, "第三名空闲成员应在待办被覆盖后下场待命")
        bench_event = next(e for e in rt.events if e["type"] == "team.contract")
        self.assertEqual(bench_event["actor"], "B")
        self.assertEqual([a.id for a in rt.agents], ["A", "C"])
        self.assertEqual([a.id for a in rt.benched], ["B"])
        self.assertIn("B", res["reward_by_agent"])
        self.assertEqual(set(res["reward_by_agent"].values()), {1.0})

    def test_no_dynamic_resize_without_flag(self):
        cfg = ModeConfig("dyn", "team", allow_explore=False, allow_challenge=False,
                         enforce_gate=False, verify_tasks=False, allow_help=False,
                         token_budget=60_000, max_messages=10, stall_window=3,
                         allow_dynamic_size=False)
        tasks = [
            Task(id="store", title="s", capability="storage", work_units=2),
            Task(id="search", title="q", capability="search", work_units=2),
        ]
        goal = TeamGoal("x", [], token_budget=cfg.token_budget, max_agents=3)
        rt = TeamRuntime(cfg, goal, kb.TEAM_AGENTS, tasks, _OkEnv())
        res = rt.run()
        self.assertEqual(res["contractions"], 0)
        self.assertEqual(res["expansions"], 0)


class PerformativeCoverageTest(unittest.TestCase):
    def test_all_performatives_are_exercised_in_real_runs(self):
        from harmes.bus import PERFORMATIVES

        seen: set[str] = set()
        kb_rt, _c, _a, _b = scn.build_runtime(scn.SCENARIOS["kb"], "team", 0)
        kb_rt.run()
        seen |= {m.performative for m in kb_rt.bus.history}
        pl_rt, _c, _a, _b = scn.build_runtime(scn.SCENARIOS["plugins"], "team", 0)
        pl_rt.run()
        seen |= {m.performative for m in pl_rt.bus.history}
        # emergency 只在停摆恢复里触发：用幽灵预约构造真实停摆
        tasks = kb.make_tasks()
        tasks[0].reserved_for = "Z"
        cfg = ModeConfig("stall", "team", stall_window=2, max_ticks=60,
                         token_budget=60_000, max_messages=24)
        rt = TeamRuntime(cfg, kb.make_goal(cfg.token_budget), kb.TEAM_AGENTS, tasks, Environment())
        rt.run()
        seen |= {m.performative for m in rt.bus.history}
        self.assertEqual(seen, set(PERFORMATIVES))


class BenchmarkTest(unittest.TestCase):
    def test_benchmark_runs_and_renders(self):
        data = bench.run_benchmark(scenario_keys=["plugins"], seeds=[0])
        self.assertEqual(len(data["rows"]), len(scn.VARIANT_ORDER))
        rows = {r["variant"]: r for r in data["rows"]}
        self.assertEqual(rows["team"]["successes"], 1)
        self.assertEqual(rows["team"]["runs"], 1)
        self.assertGreaterEqual(rows["team"]["expansions_mean"], 1)
        self.assertGreaterEqual(rows["hub"]["file_conflicts_mean"], 1)
        md = bench.render_markdown(data)
        self.assertIn("| 场景 | 模式 | 成功率 |", md)
        self.assertIn("插件系统", md)

    def test_perturbation_rotates_capabilities_for_team(self):
        sc = scn.SCENARIOS["kb"]
        a0, _ = scn.apply_seed(sc, "team", list(sc.agents), [], 0)
        a1, _ = scn.apply_seed(sc, "team", list(sc.agents), [], 1)
        self.assertEqual(a0[0].capabilities, sc.agents[0].capabilities)
        self.assertEqual(a1[0].capabilities, sc.agents[1].capabilities)
        self.assertEqual([a.id for a in a1], ["A", "B", "C"])


if __name__ == "__main__":
    unittest.main()
