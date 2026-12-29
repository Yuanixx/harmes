"""场景注册表：把不同真实场景统一成同一套可比较接口。

每个场景提供：目标 / 验收标准 / 任务 / 环境（含独立验收器）/ 成员画像 / hub 派活表。
同一套运行时与机制在多个场景下复用，避免"只对一个场景调参"。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable

from . import scenario_kb as kb
from . import scenario_plugins as plugins
from .agent import AgentSpec
from .environment import Environment
from .runtime import ModeConfig
from .types import TeamGoal


@dataclass
class Scenario:
    key: str
    label: str
    objective: str
    constraints: list[str]
    criteria: list[tuple[str, str]]
    agents: list[AgentSpec]
    bench: list[AgentSpec]
    solo_agent: list[AgentSpec]
    hub_agents: list[AgentSpec]
    max_agents: int
    tasks_factory: Callable[[], list]
    env_factory: Callable[[], Environment]
    hub_plan: dict[str, list[str]] = field(default_factory=dict)
    hub_retry_task: str = "search"


def _kb_scenario() -> Scenario:
    return Scenario(
        key="kb",
        label="个人知识库",
        objective=kb.OBJECTIVE,
        constraints=list(kb.CONSTRAINTS),
        criteria=list(kb.CRITERIA),
        agents=list(kb.TEAM_AGENTS),
        bench=[],
        solo_agent=list(kb.SOLO_AGENT),
        hub_agents=list(kb.TEAM_AGENTS),
        max_agents=3,
        tasks_factory=kb.make_tasks,
        env_factory=Environment,
        hub_plan={"A": ["store"], "B": ["search"], "C": ["tests", "cli"]},
        hub_retry_task="search",
    )


def _plugins_scenario() -> Scenario:
    s = plugins.SCENARIO
    return Scenario(
        key="plugins",
        label=s["label"],
        objective=s["objective"],
        constraints=list(s["constraints"]),
        criteria=list(s["criteria"]),
        agents=list(s["agents"]),
        bench=list(s["bench"]),
        solo_agent=list(s["solo_agent"]),
        hub_agents=list(s["hub_agents"]),
        max_agents=int(s["max_agents"]),
        tasks_factory=s["tasks_factory"],
        env_factory=s["env_factory"],
        hub_plan={k: list(v) for k, v in s["hub_plan"].items()},
        hub_retry_task=s["hub_retry_task"],
    )


SCENARIOS: dict[str, Scenario] = {
    "kb": _kb_scenario(),
    "plugins": _plugins_scenario(),
}

VARIANT_ORDER = ["solo", "hub", "team", "team_no_challenge"]

VARIANT_SHORT = {
    "solo": "单 Agent",
    "hub": "主 Agent 派活",
    "team": "Harmes 自主团队",
    "team_no_challenge": "消融：去掉质疑机制",
}


def make_goal(sc: Scenario, token_budget: int = 60_000) -> TeamGoal:
    return TeamGoal(objective=sc.objective, criteria=list(sc.criteria),
                    constraints=list(sc.constraints), token_budget=token_budget,
                    max_agents=sc.max_agents, max_messages=24)


def mode_configs(sc: Scenario) -> dict[str, tuple[ModeConfig, list[AgentSpec], list[AgentSpec]]]:
    common = dict(max_ticks=60, token_budget=60_000, max_messages=24)
    solo = ModeConfig(f"{sc.label} · 单 Agent", "solo", allow_explore=True, allow_challenge=False,
                      enforce_gate=True, verify_tasks=False, allow_help=False, **common)
    hub = ModeConfig(f"{sc.label} · 主 Agent 派活", "hub", allow_explore=False, allow_challenge=False,
                     enforce_gate=False, verify_tasks=False, allow_help=False, hub_retries=1,
                     hub_plan={k: list(v) for k, v in sc.hub_plan.items()},
                     hub_retry_task=sc.hub_retry_task, **common)
    dyn = bool(sc.bench)
    team = ModeConfig(f"{sc.label} · Harmes 自主团队", "team", stall_window=3,
                      allow_dynamic_size=dyn, min_agents=2 if dyn else 1, **common)
    team_nc = ModeConfig(f"{sc.label} · Harmes 去掉质疑机制", "team", allow_challenge=False,
                         stall_window=3, allow_dynamic_size=dyn, min_agents=2 if dyn else 1, **common)
    return {
        "solo": (solo, list(sc.solo_agent), []),
        "hub": (hub, list(sc.hub_agents), []),
        "team": (team, list(sc.agents), list(sc.bench)),
        "team_no_challenge": (team_nc, list(sc.agents), list(sc.bench)),
    }


def _rotate_caps(agents: list[AgentSpec], k: int) -> list[AgentSpec]:
    if not agents:
        return agents
    k = k % len(agents)
    if k == 0:
        return [AgentSpec(a.id, a.name, dict(a.capabilities), model=a.model, cost_factor=a.cost_factor)
                for a in agents]
    caps = [a.capabilities for a in agents]
    out = []
    for i, a in enumerate(agents):
        out.append(AgentSpec(a.id, a.name, dict(caps[(i + k) % len(agents)]),
                             model=a.model, cost_factor=a.cost_factor))
    return out


def apply_seed(sc: Scenario, variant_key: str, agents: list[AgentSpec], bench: list[AgentSpec],
               seed: int) -> tuple[list[AgentSpec], list[AgentSpec]]:
    """按种子轮换成员的能力倾向（谁擅长什么不再固定）。

    - solo：单人均衡画像，不轮换；
    - hub：在静态派活的 3 人之间轮换（静态派活表按 id 写死，这正是它的脆弱点）；
    - team：在"初始上场 + 替补席"整体名单间轮换，考验协作是否依赖"谁恰好擅长什么"。
    """
    if variant_key == "solo":
        return agents, bench
    if variant_key == "hub":
        return _rotate_caps(agents, seed), bench
    if bench:
        combined = _rotate_caps(list(agents) + list(bench), seed)
        return combined[:len(agents)], combined[len(agents):]
    return _rotate_caps(agents, seed), bench


def build_runtime(sc: Scenario, variant_key: str, seed: int,
                  overrides: dict[str, Any] | None = None) -> tuple[Any, ModeConfig, list[AgentSpec], list[AgentSpec]]:
    """构建一个可直接 run() 的运行时（benchmark / 测试共用）。"""
    from .runtime import TeamRuntime

    cfg, agents, bench = mode_configs(sc)[variant_key]
    if overrides:
        cfg = ModeConfig(**{**cfg.__dict__, **overrides})
    agents, bench = apply_seed(sc, variant_key, agents, bench, seed)
    rt = TeamRuntime(cfg, make_goal(sc, cfg.token_budget), agents, sc.tasks_factory(),
                     sc.env_factory(), bench=bench)
    return rt, cfg, agents, bench
