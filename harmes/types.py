"""Harmes 核心数据模型。"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class Message:
    id: int
    tick: int
    performative: str
    sender: str
    to: str  # agent id 或 "ALL"
    text: str
    refs: list[str] = field(default_factory=list)
    evidence: str = ""


@dataclass
class Claim:
    """共享世界状态里的一条断言。

    status:
      hypothesis  某成员基于默认假设提出，尚未被证据检验
      confirmed   有可复现证据支持的事实（experiment / test 输出）
      refuted     被证据推翻
    """

    id: str
    text: str
    status: str
    by: str
    tick: int
    evidence: str = ""
    disputed_by: list[str] = field(default_factory=list)
    history: list[str] = field(default_factory=list)


@dataclass
class Task:
    id: str
    title: str
    capability: str
    deps: list[str] = field(default_factory=list)
    work_units: int = 2
    gate_claim: str | None = None            # 依赖某条事实被确认后才能开始
    assumes: list[tuple[str, str]] = field(default_factory=list)  # 认领时发布的假设
    dep_claims: list[str] = field(default_factory=list)           # 这些断言被推翻则本任务返工
    status: str = "open"                     # open | in_progress | done
    owner: str | None = None
    reserved_for: str | None = None          # 返工时优先由原负责人接手
    helpers: list[str] = field(default_factory=list)
    help_requested: bool = False             # 负责人是否已广播过 request_help
    progress: int = 0
    reworks: int = 0
    verified_by: str | None = None
    completed_by: list[str] = field(default_factory=list)
    params: dict[str, Any] = field(default_factory=dict)
    artifacts: dict[str, str] = field(default_factory=dict)

    @property
    def remaining(self) -> int:
        return max(0, self.work_units - self.progress)


@dataclass
class TeamGoal:
    objective: str
    criteria: list[str]              # 与验收检查项一一对应的公开标准
    constraints: list[str] = field(default_factory=list)
    token_budget: int = 60_000
    max_agents: int = 3
    max_messages: int = 24


@dataclass
class Finding:
    """环境对一个探索主题返回的、带有真实证据的结果。"""

    topic: str
    claim_id: str
    text: str
    evidence: str
    units: int = 2
    strategy_patch: dict[str, Any] = field(default_factory=dict)
