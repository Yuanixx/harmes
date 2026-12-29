"""独立验收：不信任任何 Agent 的自我声明，只信任可执行的结果。"""
from __future__ import annotations

import os
import re
import subprocess
import sys
import tempfile
import textwrap
from dataclasses import dataclass, field

CRITERIA: list[tuple[str, str]] = [
    ("C1", "交付物齐全：kb/store.py、kb/search.py、kb/cli.py、tests/test_kb.py 均存在且无 TODO"),
    ("C2", "自带测试全部通过（python -m unittest）"),
    ("C3", "中文检索：向库中写入含“知识库”的文档后，查询“知识库”能命中"),
    ("C4", "英文检索与持久化：落盘后重新打开数据库，查询 sqlite 仍命中"),
    ("C5", "CLI 端到端：kb.cli add 后 kb.cli search “知识库” 返回 0 且有输出"),
    ("C6", "SQL 参数化：执行语句使用 ? 占位符，不做字符串拼接"),
]

REQUIRED_FILES = ("kb/store.py", "kb/search.py", "kb/cli.py", "tests/test_kb.py")


@dataclass
class CriterionResult:
    cid: str
    text: str
    ok: bool
    detail: str = ""


@dataclass
class AcceptanceResult:
    results: list[CriterionResult] = field(default_factory=list)

    @property
    def passed(self) -> int:
        return sum(1 for r in self.results if r.ok)

    @property
    def total(self) -> int:
        return len(self.results)

    @property
    def success(self) -> bool:
        return self.total > 0 and self.passed == self.total

    def summary(self) -> str:
        return f"{self.passed}/{self.total}"

    def to_dict(self) -> dict:
        return {
            "success": self.success,
            "passed": self.passed,
            "total": self.total,
            "results": [vars(r) for r in self.results],
        }


def _run(cmd: list[str], cwd: str, timeout: int = 60) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env["PYTHONPATH"] = cwd + os.pathsep + env.get("PYTHONPATH", "")
    env["PYTHONIOENCODING"] = "utf-8"
    return subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True,
                          timeout=timeout, encoding="utf-8", errors="replace")


def _check_c1(ws: str) -> tuple[bool, str]:
    missing = [f for f in REQUIRED_FILES if not os.path.isfile(os.path.join(ws, f))]
    if missing:
        return False, "缺失文件: " + ", ".join(missing)
    for f in REQUIRED_FILES:
        with open(os.path.join(ws, f), encoding="utf-8") as fh:
            text = fh.read()
        if "TODO" in text or "FIXME" in text:
            return False, f"{f} 含 TODO/FIXME"
    return True, "4 个交付文件齐全且无 TODO"


def _check_c2(ws: str) -> tuple[bool, str]:
    p = _run([sys.executable, "-m", "unittest", "discover", "-s", "tests"], ws)
    tail = (p.stderr or p.stdout or "").strip().splitlines()[-3:]
    return p.returncode == 0, "OK" if p.returncode == 0 else " | ".join(tail)[:300]


_PROBE = textwrap.dedent(
    """
    import os, sys, tempfile
    from kb.store import connect, add
    from kb.search import search

    d = tempfile.mkdtemp()
    path = os.path.join(d, "kb.db")
    c = connect(path)
    add(c, "知识库使用指南", "本文介绍如何用知识库做日常检索与备份")
    add(c, "知识图谱入门", "实体与关系")
    add(c, "SQLite notes", "sqlite supports fts5 full text search")
    c.commit()
    c.close()
    c2 = connect(path)
    zh = search(c2, "知识库")
    en = search(c2, "sqlite")
    assert len(zh) >= 1, "CJK query returned no rows"
    assert any("知识库使用指南" == h["title"] for h in zh), "unexpected CJK hit"
    assert len(en) >= 1, "english query returned no rows"
    print("UTF8_OK", len(zh), len(en))
    """
)


def _check_c3_c4(ws: str) -> tuple[bool, str]:
    script = os.path.join(ws, "_accept_probe.py")
    with open(script, "w", encoding="utf-8") as fh:
        fh.write(_PROBE)
    try:
        p = _run([sys.executable, script], ws)
        ok = p.returncode == 0 and "UTF8_OK" in p.stdout
        detail = (p.stdout.strip() or p.stderr.strip())[-300:]
        return ok, detail
    finally:
        try:
            os.remove(script)
        except OSError:
            pass


def _check_c5(ws: str) -> tuple[bool, str]:
    db = os.path.join(ws, "_cli_accept.db")
    if os.path.exists(db):
        os.remove(db)
    p1 = _run([sys.executable, "-m", "kb.cli", db, "add", "知识库使用指南", "这是关于知识库的说明"], ws)
    if p1.returncode != 0:
        return False, ("add 失败: " + (p1.stderr or "")).strip()[-250:]
    p2 = _run([sys.executable, "-m", "kb.cli", db, "search", "知识库"], ws)
    ok = p2.returncode == 0 and "知识库使用指南" in p2.stdout
    detail = (p2.stdout.strip() or p2.stderr.strip())[-250:]
    try:
        os.remove(db)
    except OSError:
        pass
    return ok, detail


def _check_c6(ws: str) -> tuple[bool, str]:
    bad = re.compile(r"execute\(\s*f[\"']|execute\([^)]*%\s*\(|\.format\(")
    for f in ("kb/store.py", "kb/search.py"):
        with open(os.path.join(ws, f), encoding="utf-8") as fh:
            text = fh.read()
        if bad.search(text):
            return False, f"{f} 疑似字符串拼接 SQL"
        if "?" not in text:
            return False, f"{f} 未使用参数化占位符"
    return True, "store/search 均使用 ? 参数化"


_CHECKS = {
    "C1": _check_c1,
    "C2": _check_c2,
    "C3": _check_c3_c4,
    "C4": _check_c3_c4,
    "C5": _check_c5,
    "C6": _check_c6,
}


def run_acceptance(artifacts: dict[str, str]) -> AcceptanceResult:
    result = AcceptanceResult()
    with tempfile.TemporaryDirectory(prefix="harmes_accept_") as ws:
        for rel, content in artifacts.items():
            path = os.path.join(ws, rel)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(content)
        for cid, text in CRITERIA:
            if cid == "C4":
                # C3/C4 由同一段真实探针脚本同时验证（中文命中 + 落盘重开英文命中）
                if result.results and result.results[-1].cid == "C3":
                    ok, detail = result.results[-1].ok, result.results[-1].detail
                else:
                    ok, detail = _check_c3_c4(ws)
            else:
                try:
                    ok, detail = _CHECKS[cid](ws)
                except Exception as exc:  # 验收器自身异常视为不通过并保留原因
                    ok, detail = False, f"check error: {exc!r}"
            result.results.append(CriterionResult(cid=cid, text=text, ok=ok, detail=detail))
    return result
