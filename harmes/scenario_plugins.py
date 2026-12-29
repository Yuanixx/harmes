"""第二个真实场景：插件系统（共享注册表）。

与知识库场景互补：这里没有隐藏假设的探索，难点在**共享文件的写冲突**——
auth 与 export 两个任务都要改 `app/registry.py`，谁先写、谁等、等的时候做什么，
必须由团队自己协调。验收同样由独立验收器在临时目录真实执行。
"""
from __future__ import annotations

import dataclasses

from .acceptance_plugins import CRITERIA, run_plugins_acceptance
from .agent import AgentSpec
from .environment import Environment
from .types import Task

OBJECTIVE = "给一个 Python 插件系统补齐 auth / export 两个插件、统一注册表、CLI、测试与使用说明"

CONSTRAINTS = [
    "仅使用 Python 标准库",
    "auth 与 export 都要在 app/registry.py 中登记，由 importlib 按名称加载",
    "验收由独立验收器执行，团队自评不作为通过依据",
]

SCAFFOLD = {
    "app/__init__.py": '"""app —— 插件系统示例。"""\n',
    "app/plugins/__init__.py": '"""app.plugins —— 内置插件。"""\n',
}

AUTH_PY = '''"""auth 插件：登录校验。"""


def run():
    return "auth:ok"
'''

EXPORT_PY = '''"""export 插件：结果导出。"""


def run():
    return "export:ok"
'''

REGISTRY_PY = '''"""app.registry —— 插件注册表：按名称加载已登记的插件。"""
import importlib

PLUGINS = {entries}


def build_registry():
    return {name: importlib.import_module(mod).run for name, mod in PLUGINS.items()}
'''

CLI_PY = '''"""app.cli —— 插件命令行入口。"""
import sys

from app.registry import build_registry


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    reg = build_registry()
    if not argv or argv[0] == "list":
        print(" ".join(sorted(reg)))
        return 0
    if argv[0] == "run" and len(argv) == 2 and argv[1] in reg:
        print(reg[argv[1]]())
        return 0
    print("usage: list | run <plugin>")
    return 2


if __name__ == "__main__":
    sys.exit(main())
'''

TESTS_PY = '''"""tests.test_app —— 注册表与插件的最小回归测试。"""
import unittest

from app.registry import build_registry


class AppTest(unittest.TestCase):
    def test_registry_has_both_plugins(self):
        self.assertEqual(sorted(build_registry()), ["auth", "export"])

    def test_plugins_return_text(self):
        for name, fn in build_registry().items():
            self.assertIsInstance(fn(), str, name)


if __name__ == "__main__":
    unittest.main()
'''

README_MD = '''# 插件系统

支持的插件：auth、export。

用法：

    python -m app.cli list
    python -m app.cli run auth
'''

PLUGIN_FILES = {
    "auth": ("app/plugins/auth.py", AUTH_PY, "auth"),
    "export": ("app/plugins/export.py", EXPORT_PY, "export"),
}


def make_tasks() -> list[Task]:
    return [
        Task(id="auth", title="auth 插件 + 注册登记", capability="plugin", work_units=3),
        Task(id="export", title="export 插件 + 注册登记", capability="plugin", work_units=3),
        Task(id="cli", title="CLI 入口 list/run", capability="cli", work_units=2,
             deps=["auth", "export"]),
        Task(id="tests", title="回归测试", capability="testing", work_units=2,
             deps=["auth", "export"]),
        Task(id="docs", title="使用说明 README", capability="docs", work_units=2,
             deps=["auth", "export"]),
    ]


@dataclasses.dataclass
class PluginEnvironment(Environment):
    def __post_init__(self) -> None:
        if not self.artifacts:
            self.artifacts.update(SCAFFOLD)

    def probe(self, topic: str):
        raise KeyError(f"plugins 场景没有探索主题: {topic}")

    def probe_units(self, topic: str) -> int:
        return 0

    def task_params(self, task: Task, strategy: dict) -> dict:
        return {}

    def _registry_source(self) -> str:
        entries = []
        for tid, (path, _src, name) in PLUGIN_FILES.items():
            if path in self.artifacts:
                entries.append((name, "app.plugins." + name))
        body = "{" + ", ".join(f"'{k}': '{m}'" for k, m in entries) + "}"
        return REGISTRY_PY.replace("{entries}", body)

    def _files(self, task: Task) -> dict[str, str]:
        if task.id in PLUGIN_FILES:
            path, src, _name = PLUGIN_FILES[task.id]
            return {path: src, "app/registry.py": ""}
        if task.id == "cli":
            return {"app/cli.py": CLI_PY}
        if task.id == "tests":
            return {"tests/test_app.py": TESTS_PY}
        if task.id == "docs":
            return {"README.md": README_MD}
        raise KeyError(f"no template for task: {task.id}")

    def templates(self, task: Task) -> dict[str, str]:
        files = self._files(task)
        if "app/registry.py" in files:
            files["app/registry.py"] = self._registry_source()
        return files

    def task_files(self, task: Task) -> list[str]:
        return list(self._files(task).keys())

    def materialize(self, task: Task) -> dict[str, str]:
        if task.id in PLUGIN_FILES:
            path, src, _name = PLUGIN_FILES[task.id]
            self.artifacts[path] = src
            registry = self._registry_source()
            self.artifacts["app/registry.py"] = registry
            return {path: src, "app/registry.py": registry}
        files = self._files(task)
        for rel, content in files.items():
            self.artifacts[rel] = content
        return files

    def accept(self):
        return run_plugins_acceptance(self.artifacts)


# 初始上场成员（骨干）：A 擅长插件实现，C 擅长 CLI / 测试
TEAM_AGENTS = [
    AgentSpec("A", "Atlas", {"plugin": 0.90, "cli": 0.30, "testing": 0.40, "docs": 0.30, "review": 0.40},
              model="sim-strong", cost_factor=1.6),
    AgentSpec("C", "Cygnus", {"plugin": 0.40, "cli": 0.80, "testing": 0.60, "docs": 0.40, "review": 0.50},
              model="sim-fast", cost_factor=0.7),
]

# 替补席：需要时按任务负载临时上场（B 测试 / D 文档）
BENCH = [
    AgentSpec("B", "Boreal", {"plugin": 0.50, "cli": 0.40, "testing": 0.80, "docs": 0.50, "review": 0.60},
              model="sim-fast", cost_factor=0.7),
    AgentSpec("D", "Draco", {"plugin": 0.60, "cli": 0.50, "testing": 0.40, "docs": 0.90, "review": 0.30},
              model="sim-strong", cost_factor=1.6),
]

# 单 Agent 基线：各项均衡
SOLO_AGENT = [
    AgentSpec("S", "Solo", {"plugin": 0.8, "cli": 0.7, "testing": 0.7, "docs": 0.7, "review": 0.6},
              model="sim-standard", cost_factor=1.0),
]

# hub 静态派活的固定 3 人（含一名替补）
HUB_AGENTS = [TEAM_AGENTS[0], TEAM_AGENTS[1], BENCH[0]]
HUB_PLAN = {"A": ["auth"], "B": ["export"], "C": ["cli", "tests", "docs"]}
HUB_RETRY_TASK = "docs"

MAX_AGENTS = 4

SCENARIO = {
    "key": "plugins",
    "label": "插件系统",
    "objective": OBJECTIVE,
    "constraints": CONSTRAINTS,
    "criteria": CRITERIA,
    "agents": TEAM_AGENTS,
    "bench": BENCH,
    "solo_agent": SOLO_AGENT,
    "hub_agents": HUB_AGENTS,
    "max_agents": MAX_AGENTS,
    "tasks_factory": make_tasks,
    "env_factory": PluginEnvironment,
    "hub_plan": HUB_PLAN,
    "hub_retry_task": HUB_RETRY_TASK,
}
