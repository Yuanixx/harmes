"""演示场景：从零构建一个可用的个人知识库（MVP）。

同一目标与同一验收标准下，比较四种执行模式：
  A solo           单 Agent
  B hub            主 Agent 静态派活给多个子 Agent
  C team           Harmes 自主协作团队
  C- team_no_challenge  消融实验：保留团队但没有质疑机制
"""
from __future__ import annotations

from .acceptance import CRITERIA
from .agent import AgentSpec
from .runtime import ModeConfig
from .types import Task, TeamGoal

OBJECTIVE = "构建一个可用的个人知识库 MVP：能写入中英文笔记、能检索、有 CLI 与回归测试"

CONSTRAINTS = [
    "仅使用 Python 标准库与 SQLite（含 FTS5）",
    "交付必须真实可运行，不接受口头声明完成",
    "验收由独立验收器执行，团队自评不作为通过依据",
]


def make_goal(token_budget: int = 60_000) -> TeamGoal:
    return TeamGoal(objective=OBJECTIVE, criteria=CRITERIA, constraints=CONSTRAINTS,
                    token_budget=token_budget, max_agents=3, max_messages=24)


def make_tasks() -> list[Task]:
    return [
        Task(
            id="store", title="SQLite FTS5 存储层", capability="storage", work_units=3,
            assumes=[("cjk_tokenization", "默认 unicode61 分词足够，中文检索无需额外处理")],
            dep_claims=["cjk_tokenization"],
        ),
        Task(
            id="search", title="检索层（MATCH 查询）", capability="search", work_units=2,
            deps=["store"], gate_claim="cjk_tokenization",
        ),
        Task(id="cli", title="命令行入口 add/search", capability="cli", work_units=2,
             deps=["store", "search"]),
        Task(id="tests", title="回归测试", capability="testing", work_units=2, deps=["store"]),
    ]


TEAM_AGENTS = [
    AgentSpec("A", "Atlas", {"storage": 0.9, "search": 0.5, "testing": 0.4, "research": 0.4,
                             "cli": 0.3, "review": 0.3}),
    AgentSpec("B", "Boreal", {"research": 0.9, "testing": 0.6, "review": 0.6, "search": 0.4,
                              "storage": 0.4, "cli": 0.3}),
    AgentSpec("C", "Cygnus", {"search": 0.8, "cli": 0.8, "testing": 0.5, "review": 0.5,
                              "research": 0.2, "storage": 0.3}),
]

SOLO_AGENT = [AgentSpec("S", "Solo", {"storage": 0.8, "search": 0.7, "cli": 0.7, "testing": 0.7,
                                     "research": 0.7, "review": 0.6})]


def mode_configs() -> list[ModeConfig]:
    common = dict(max_ticks=60, token_budget=60_000, max_messages=24)
    return [
        ModeConfig("A · 单 Agent", "solo", allow_explore=True, allow_challenge=False,
                   enforce_gate=True, verify_tasks=False, allow_help=False, **common),
        ModeConfig("B · 主 Agent 派活", "hub", allow_explore=False, allow_challenge=False,
                   enforce_gate=False, verify_tasks=False, allow_help=False, hub_retries=1, **common),
        ModeConfig("C · Harmes 自主团队", "team", stall_window=3, **common),
        ModeConfig("C- · Harmes 去掉质疑机制", "team", allow_challenge=False, stall_window=3, **common),
    ]


MODE_KEYS = ["solo", "hub", "team", "team_no_challenge"]
