"""Harmes 运行时回归测试（stdlib unittest）。运行：python -m unittest discover -s tests"""
from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from harmes import scenario_kb as sc          # noqa: E402
from harmes.budget import Budget, BudgetExceeded  # noqa: E402
from harmes.environment import Environment    # noqa: E402
from harmes.runtime import ModeConfig, TeamRuntime  # noqa: E402
from harmes.types import Task, TeamGoal       # noqa: E402
from harmes.world import World                # noqa: E402


def _run(cfg: ModeConfig, agents=None, budget=None):
    cfg = ModeConfig(**{**cfg.__dict__, **({"token_budget": budget} if budget else {})})
    agents = agents or (sc.SOLO_AGENT if cfg.kind == "solo" else sc.TEAM_AGENTS)
    rt = TeamRuntime(cfg, sc.make_goal(cfg.token_budget), agents, sc.make_tasks(), Environment())
    return rt, rt.run()


class WorldTest(unittest.TestCase):
    def test_refute_reworks_dependent_tasks_and_keeps_confirmed_fact(self):
        goal = TeamGoal(objective="x", criteria=[])
        t = Task(id="store", title="store", capability="storage", work_units=1,
                 dep_claims=["cjk"], status="done", completed_by=["A"], progress=1)
        w = World(goal, [t])
        w.ensure_hypothesis("cjk", "默认分词可用", "A", 1)
        self.assertFalse(w.confirm_claim("cjk", "默认分词不可用，需 trigram", "B", "probe", 2) is False)
        self.assertEqual(w.claim_status("cjk"), "confirmed")
        reworked = w.refute_claim("cjk", "B", "probe", 2)
        self.assertEqual(reworked, ["store"])
        self.assertEqual(t.status, "open")
        self.assertEqual(t.reserved_for, "A")
        self.assertEqual(t.reworks, 1)
        # 事实本身保持 confirmed，门禁不会因此误判为未确认
        self.assertEqual(w.claim_status("cjk"), "confirmed")

    def test_budget_raises_when_exhausted(self):
        b = Budget(tokens=100, max_messages=2)
        b.charge("x", 60)
        with self.assertRaises(BudgetExceeded):
            b.charge("y", 50)


class RuntimeTest(unittest.TestCase):
    def test_expected_outcomes_for_all_modes(self):
        results = {}
        for key, cfg in zip(sc.MODE_KEYS, sc.mode_configs()):
            _, res = _run(cfg)
            results[key] = res
        self.assertTrue(results["solo"]["success"], "单 Agent 在该场景应能靠自身实验通过")
        self.assertFalse(results["hub"]["success"], "静态派活模式缺少调查/纠错机制，应失败")
        self.assertTrue(results["team"]["success"], "Harmes 自主团队应通过全部验收")
        self.assertFalse(results["team_no_challenge"]["success"], "去掉质疑机制的消融组应失败")

    def test_team_reward_is_shared_and_identical(self):
        _, res = _run(sc.mode_configs()[2])
        self.assertTrue(res["success"])
        self.assertEqual(res["passed"], res["total"])
        values = set(res["reward_by_agent"].values())
        self.assertEqual(values, {res["team_reward"]})
        self.assertEqual(res["team_reward"], 1.0)

    def test_team_mechanisms_actually_fired(self):
        _, res = _run(sc.mode_configs()[2])
        self.assertGreaterEqual(res["findings"], 1)
        self.assertGreaterEqual(res["challenges"], 1)
        self.assertGreaterEqual(res["rework_units"], 1)
        self.assertGreaterEqual(res["supports"], 1)
        self.assertGreaterEqual(res["verified_tasks"], 1)

    def test_deterministic_metrics(self):
        cfg = sc.mode_configs()[2]
        _, a = _run(cfg)
        _, b = _run(cfg)
        for field in ("success", "ticks", "tokens", "messages", "challenges", "rework_units",
                      "supports", "verified_tasks"):
            self.assertEqual(a[field], b[field], field)

    def test_budget_exhaustion_stops_team(self):
        cfg = sc.mode_configs()[2]
        _, res = _run(cfg, budget=600)
        self.assertFalse(res["success"])
        self.assertLessEqual(res["tokens"], 600)


class MechanismsTest(unittest.TestCase):
    """Phase 1/2 补齐的机制：释放、让贤、动态协调者、临时小组、文件租约冲突。"""

    def test_release_returns_task_to_open(self):
        cfg = sc.mode_configs()[2]
        rt = TeamRuntime(cfg, sc.make_goal(cfg.token_budget), sc.TEAM_AGENTS,
                         sc.make_tasks(), Environment())
        a = rt.by_id["A"]
        self.assertTrue(rt.claim(a, "store"))
        self.assertEqual(rt.world.tasks["store"].status, "in_progress")
        self.assertTrue(rt.release(a, reason="测试释放"))
        t = rt.world.tasks["store"]
        self.assertEqual(t.status, "open")
        self.assertIsNone(t.owner)
        self.assertEqual(t.progress, 0)
        self.assertIsNone(a.task_id)
        self.assertNotIn("kb/store.py", rt.world.workspace_leases)
        self.assertTrue(any(e["type"] == "agent.release" for e in rt.events))

    def test_defer_yields_to_better_peer(self):
        cfg = sc.mode_configs()[2]
        rt = TeamRuntime(cfg, sc.make_goal(cfg.token_budget), sc.TEAM_AGENTS,
                         sc.make_tasks(), Environment())
        res = rt.run()
        self.assertTrue(res["success"])
        actions = [e.get("action") for e in rt.events if e["type"] == "agent.decide"]
        self.assertIn("yield", actions, "队伍应出现一次礼让（yield）")
        # 让贤只在有人明显更擅长时发生，不会导致死锁：最终仍全部通过
        self.assertEqual(res["passed"], res["total"])

    def test_dynamic_coordinator_assembly_and_groups(self):
        cfg = sc.mode_configs()[2]
        rt = TeamRuntime(cfg, sc.make_goal(cfg.token_budget), sc.TEAM_AGENTS,
                         sc.make_tasks(), Environment())
        res = rt.run()
        self.assertTrue(res["success"])
        types = [e["type"] for e in rt.events]
        self.assertIn("lead.acquire", types)
        self.assertIn("lead.release", types)          # TTL 到期自动交还
        self.assertIn("team.assembly", types)         # 协调者召集团队
        self.assertIn("team.group.create", types)     # 临时小组
        self.assertIsNone(rt.world.coordinator)       # 结束时协调权已失效
        self.assertIn("rework:cjk_tokenization", rt.world.groups)
        self.assertIn("task:store", rt.world.groups)

    def test_file_lease_detects_write_conflict(self):
        w = World(TeamGoal(objective="x", criteria=[]), sc.make_tasks())
        self.assertEqual(w.lease_files(["kb/store.py"], "store"), [])
        # 另一个任务想写同一文件 -> 冲突，且不能登记成功
        self.assertEqual(w.file_conflicts(["kb/store.py"], "search"), [("kb/store.py", "store")])
        self.assertEqual(w.lease_files(["kb/store.py"], "search"), [("kb/store.py", "store")])
        self.assertEqual(w.workspace_leases["kb/store.py"], "store")
        self.assertEqual(w.release_files("store"), ["kb/store.py"])
        self.assertEqual(w.lease_files(["kb/store.py"], "search"), [])

    def test_claim_blocked_by_lease(self):
        cfg = sc.mode_configs()[2]
        rt = TeamRuntime(cfg, sc.make_goal(cfg.token_budget), sc.TEAM_AGENTS,
                         sc.make_tasks(), Environment())
        rt.world.lease_files(rt.env.task_files(rt.world.tasks["store"]), "other-task")
        b = rt.by_id["B"]
        if rt.world.claim_status("cjk_tokenization") != "confirmed":
            rt.world.claims.pop("cjk_tokenization", None)
        self.assertNotIn("store", [t.id for t in rt.claimable_tasks("B")])
        self.assertFalse(rt.claim(b, "store"))
        self.assertEqual(rt.world.tasks["store"].status, "open")
        self.assertTrue(any(e["type"] == "world.file.conflict" and e["task"] == "store" for e in rt.events))


class MemoryTest(unittest.TestCase):
    """跨任务团队记忆：第二轮任务应直接复用已确认事实与策略。"""

    def test_memory_roundtrip_and_reuse(self):
        from harmes import memory as memory_mod

        cfg = sc.mode_configs()[2]
        rt1 = TeamRuntime(cfg, sc.make_goal(cfg.token_budget), sc.TEAM_AGENTS,
                          sc.make_tasks(), Environment())
        res1 = rt1.run()
        self.assertTrue(res1["success"])
        mem = memory_mod.snapshot(rt1.world, res1, {"next_time": ["记住 cjk 分词要 trigram"]})
        self.assertIn("cjk_tokenization", mem["facts"])
        self.assertEqual(mem["strategy"].get("tokenizer"), "trigram")

        rt2 = TeamRuntime(cfg, sc.make_goal(cfg.token_budget), sc.TEAM_AGENTS,
                          sc.make_tasks(), Environment(), memory=mem)
        res2 = rt2.run()
        self.assertTrue(res2["success"])
        self.assertTrue(res2["memory_loaded"])
        self.assertEqual(res2["findings"], 0, "已确认事实由记忆带入，不需要再探索")
        self.assertEqual(res2["challenges"], 0)
        self.assertEqual(res2["rework_units"], 0)
        self.assertLessEqual(res2["ticks"], res1["ticks"])
        self.assertLess(res2["tokens"], res1["tokens"])

    def test_memory_file_roundtrip(self):
        import tempfile
        from harmes import memory as memory_mod

        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "strategy_memory.json")
            data = {"version": 1, "strategy": {"tokenizer": "trigram"},
                    "facts": {"cjk_tokenization": {"text": "t", "evidence": "e", "by": "B", "tick": 2}},
                    "lessons": ["x"]}
            memory_mod.save(p, data)
            self.assertEqual(memory_mod.load(p), data)
            self.assertIsNone(memory_mod.load(os.path.join(d, "missing.json")))


if __name__ == "__main__":
    unittest.main()
