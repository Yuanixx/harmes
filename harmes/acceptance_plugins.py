"""独立验收（插件系统场景）：真实子进程执行，不信任任何 Agent 的完成声明。"""
from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import textwrap

from .acceptance import AcceptanceResult, CriterionResult

CRITERIA: list[tuple[str, str]] = [
    ("P1", "交付物齐全：app/plugins/auth.py、app/plugins/export.py、app/registry.py、app/cli.py、tests/test_app.py、README.md 均存在且无 TODO"),
    ("P2", "自带测试全部通过（python -m unittest）"),
    ("P3", "注册表合并正确：build_registry() 同时包含 auth 与 export，且两个插件都可调用"),
    ("P4", "CLI 端到端：app.cli list 列出两个插件；app.cli run auth 退出码 0 且输出 auth:ok"),
    ("P5", "注册表单一来源：registry.py 通过 importlib 按名称加载插件，不内联插件实现"),
    ("P6", "README 内容完整：说明包含 auth、export 与 CLI 用法"),
]

REQUIRED_FILES = (
    "app/plugins/auth.py",
    "app/plugins/export.py",
    "app/registry.py",
    "app/cli.py",
    "tests/test_app.py",
    "README.md",
)


def _run(cmd: list[str], cwd: str, timeout: int = 60) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env["PYTHONPATH"] = cwd + os.pathsep + env.get("PYTHONPATH", "")
    env["PYTHONIOENCODING"] = "utf-8"
    return subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True,
                          timeout=timeout, encoding="utf-8", errors="replace")


def _check_p1(ws: str) -> tuple[bool, str]:
    missing = [f for f in REQUIRED_FILES if not os.path.isfile(os.path.join(ws, f))]
    if missing:
        return False, "缺失文件: " + ", ".join(missing)
    for f in REQUIRED_FILES:
        with open(os.path.join(ws, f), encoding="utf-8") as fh:
            text = fh.read()
        if "TODO" in text or "FIXME" in text:
            return False, f"{f} 含 TODO/FIXME"
    return True, "6 个交付文件齐全且无 TODO"


def _check_p2(ws: str) -> tuple[bool, str]:
    p = _run([sys.executable, "-m", "unittest", "discover", "-s", "tests"], ws)
    tail = (p.stderr or p.stdout or "").strip().splitlines()[-3:]
    return p.returncode == 0, "OK" if p.returncode == 0 else " | ".join(tail)[:300]


_PROBE = textwrap.dedent(
    """
    from app.registry import build_registry

    reg = build_registry()
    assert sorted(reg) == ["auth", "export"], reg
    for name, fn in reg.items():
        out = fn()
        assert isinstance(out, str) and out, name
    assert reg["auth"]() == "auth:ok", reg["auth"]()
    assert reg["export"]() == "export:ok", reg["export"]()
    print("REG_OK", sorted(reg))
    """
)


def _check_p3(ws: str) -> tuple[bool, str]:
    script = os.path.join(ws, "_accept_registry.py")
    with open(script, "w", encoding="utf-8") as fh:
        fh.write(_PROBE)
    try:
        p = _run([sys.executable, script], ws)
        ok = p.returncode == 0 and "REG_OK" in p.stdout
        detail = (p.stdout.strip() or p.stderr.strip())[-300:]
        return ok, detail
    finally:
        try:
            os.remove(script)
        except OSError:
            pass


def _check_p4(ws: str) -> tuple[bool, str]:
    p1 = _run([sys.executable, "-m", "app.cli", "list"], ws)
    names = set(p1.stdout.split())
    if p1.returncode != 0 or names != {"auth", "export"}:
        return False, ("list 失败: " + (p1.stdout + p1.stderr)).strip()[-250:]
    p2 = _run([sys.executable, "-m", "app.cli", "run", "auth"], ws)
    ok = p2.returncode == 0 and "auth:ok" in p2.stdout
    detail = (p2.stdout.strip() or p2.stderr.strip())[-250:]
    return ok, detail


def _check_p5(ws: str) -> tuple[bool, str]:
    with open(os.path.join(ws, "app", "registry.py"), encoding="utf-8") as fh:
        text = fh.read()
    if "importlib" not in text:
        return False, "registry.py 未使用 importlib 按名称加载插件"
    if "'auth'" not in text or "'export'" not in text:
        return False, "registry.py 未同时声明 auth 与 export 两个插件条目"
    if "def run(" in text:
        return False, "registry.py 内联了插件实现（def run）"
    return True, "registry.py 以 importlib 按名称加载，两个插件条目齐全"


def _check_p6(ws: str) -> tuple[bool, str]:
    with open(os.path.join(ws, "README.md"), encoding="utf-8") as fh:
        text = fh.read()
    missing = [w for w in ("auth", "export", "app.cli") if w not in text]
    if missing:
        return False, "README 缺少: " + ", ".join(missing)
    return True, "README 说明了两个插件与 CLI 用法"


_CHECKS = {"P1": _check_p1, "P2": _check_p2, "P3": _check_p3,
           "P4": _check_p4, "P5": _check_p5, "P6": _check_p6}


def run_plugins_acceptance(artifacts: dict[str, str]) -> AcceptanceResult:
    result = AcceptanceResult()
    with tempfile.TemporaryDirectory(prefix="harmes_plugins_") as ws:
        for rel, content in artifacts.items():
            path = os.path.join(ws, rel)
            parent = os.path.dirname(path)
            if parent:
                os.makedirs(parent, exist_ok=True)
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(content)
        for cid, text in CRITERIA:
            try:
                ok, detail = _CHECKS[cid](ws)
            except Exception as exc:  # 验收器自身异常视为不通过并保留原因
                ok, detail = False, f"check error: {exc!r}"
            result.results.append(CriterionResult(cid=cid, text=text, ok=ok, detail=detail))
    return result
