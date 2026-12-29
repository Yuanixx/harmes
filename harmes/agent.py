"""自主成员（TeamAgent）：独立上下文 + 能力倾向，而不是固定岗位。"""
from __future__ import annotations

from dataclasses import dataclass, field

from .types import Message


@dataclass
class AgentSpec:
    id: str
    name: str
    capabilities: dict[str, float]   # 能力倾向，不是永久职位
    model: str = "sim-standard"      # 模拟模型档位（非真实 API）：用于异构编队计费
    cost_factor: float = 1.0         # 该档位每个动作的 token 当量系数


class Agent:
    def __init__(self, spec: AgentSpec) -> None:
        self.id = spec.id
        self.name = spec.name
        self.model = spec.model
        self.cost_factor = spec.cost_factor
        self.capabilities: dict[str, float] = dict(spec.capabilities)

        # 私有状态：只有自己能看到
        self.inbox: list[Message] = []
        self.memory: list[str] = []
        self.answered: set[int] = set()
        self.defer: int = 0          # 连续让贤次数（防死锁：让一次仍无人接手就自己上）
        self.idle_streak: int = 0    # 连续空转 tick（用于动态收缩）
        self.lease_proposed: set[str] = set()  # 已为哪些被租约阻塞的任务发起过协商

        # 团队可见状态（反映在共享小地图里）
        self.status: str = "idle"     # idle | working | exploring | waiting
        self.task_id: str | None = None
        self.helper_task: str | None = None
        self.explore_topic: str | None = None
        self.explore_progress: int = 0

    def affinity(self, capability: str) -> float:
        return self.capabilities.get(capability, 0.0)

    def note(self, tick: int, text: str) -> None:
        self.memory.append(f"t{tick} {text}")

    def public_view(self) -> dict:
        return {
            "id": self.id,
            "name": self.name,
            "model": self.model,
            "status": self.status,
            "task": self.task_id,
            "helper_task": self.helper_task,
            "explore_topic": self.explore_topic,
            "explore_progress": self.explore_progress,
        }
