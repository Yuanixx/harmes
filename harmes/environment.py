"""环境（工作台）：Agent 只能通过动作探索它、向它交付产物；验收由它客观裁决。

本模块刻意把“探索”实现为真实实验（对 sqlite FTS5 分词器做实际查询测试），
把“交付”实现为真实源码文件，因此验收不是打分脚本，而是可以真正跑起来的结果。
"""
from __future__ import annotations

import sqlite3
from dataclasses import dataclass, field

from .acceptance import AcceptanceResult, run_acceptance
from .types import Finding, Task


# --------------------------------------------------------------------------
# 代码模板：不同分工任务产出的真实交付物
# --------------------------------------------------------------------------
STORE_PY = '''"""kb.store —— SQLite FTS5 存储层。"""
import sqlite3

TOKENIZER = "{tokenizer}"


def connect(path=":memory:"):
    conn = sqlite3.connect(path)
    conn.execute(
        "CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(title, body, tokenize='%s')" % TOKENIZER
    )
    return conn


def add(conn, title, body):
    conn.execute("INSERT INTO docs(title, body) VALUES (?, ?)", (title, body))
    conn.commit()


def count(conn):
    return conn.execute("SELECT count(*) FROM docs").fetchone()[0]
'''

SEARCH_PY = '''"""kb.search —— 检索层。"""
from kb.store import connect  # noqa: F401  约定：与存储层共用同一连接


def search(conn, query):
    rows = conn.execute("SELECT title, body FROM docs WHERE docs MATCH ?", (query,)).fetchall()
    return [{"title": title, "body": body} for title, body in rows]
'''

CLI_PY = '''"""kb.cli —— 命令行入口：add / search。"""
import argparse
import sys

from kb.search import search
from kb.store import add, connect


def main(argv=None):
    parser = argparse.ArgumentParser(prog="kb")
    parser.add_argument("db")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p_add = sub.add_parser("add")
    p_add.add_argument("title")
    p_add.add_argument("body")
    p_search = sub.add_parser("search")
    p_search.add_argument("query")
    args = parser.parse_args(argv)
    conn = connect(args.db)
    if args.cmd == "add":
        add(conn, args.title, args.body)
        return 0
    hits = search(conn, args.query)
    for h in hits:
        print("%s\\t%s" % (h["title"], h["body"]))
    return 0 if hits else 1


if __name__ == "__main__":
    sys.exit(main())
'''

TESTS_PY = '''"""tests.test_kb —— 最小回归测试。"""
import os
import tempfile
import unittest

from kb.search import search
from kb.store import add, connect, count


class KBTest(unittest.TestCase):
    def setUp(self):
        self.conn = connect(":memory:")
        add(self.conn, "SQLite notes", "sqlite supports full text search with fts5")
        add(self.conn, "Python tips", "use context managers for files")

    def tearDown(self):
        self.conn.close()

    def test_add_and_count(self):
        self.assertEqual(count(self.conn), 2)

    def test_english_search(self):
        hits = search(self.conn, "sqlite")
        self.assertEqual(len(hits), 1)
        self.assertIn("SQLite notes", hits[0]["title"])

    def test_persistence(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "kb.db")
            conn = connect(path)
            add(conn, "note", "persisted body")
            conn.close()
            conn2 = connect(path)
            try:
                self.assertEqual(count(conn2), 1)
            finally:
                conn2.close()


if __name__ == "__main__":
    unittest.main()
'''

INIT_PY = '"""kb —— 个人知识库 MVP。"""\n'


def probe_sqlite_tokenizers() -> str:
    """真实实验：对比 unicode61 与 trigram 对中文查询的行为。"""
    def run(tokenizer: str) -> dict[str, int]:
        conn = sqlite3.connect(":memory:")
        conn.execute(
            "CREATE VIRTUAL TABLE ft USING fts5(body, tokenize='%s')" % tokenizer
        )
        conn.executemany(
            "INSERT INTO ft(body) VALUES (?)",
            [("如何使用知识库做检索",), ("personal knowledge base with sqlite",), ("知识图谱入门",)],
        )
        out = {}
        for q in ("知识库", "knowledge base"):
            out[q] = conn.execute("SELECT count(*) FROM ft WHERE ft MATCH ?", (q,)).fetchone()[0]
        conn.close()
        return out

    a = run("unicode61")
    b = run("trigram")
    return (
        f"sqlite {sqlite3.sqlite_version} 实测：tokenize=unicode61 查询'知识库'命中 {a['知识库']} 条；"
        f"tokenize=trigram 命中 {b['知识库']} 条（trigram 要求查询≥3 字符）；"
        f"英文查询 'knowledge base' 两者均命中 {a['knowledge base']} 条。"
    )


@dataclass
class Environment:
    artifacts: dict[str, str] = field(default_factory=dict)
    _probe_cache: dict[str, Finding] = field(default_factory=dict)

    # ---------- 探索 ----------
    def probe(self, topic: str) -> Finding:
        if topic in self._probe_cache:
            return self._probe_cache[topic]
        if topic == "cjk_tokenization":
            evidence = probe_sqlite_tokenizers()
            finding = Finding(
                topic=topic,
                claim_id=topic,
                text="FTS5 默认 unicode61 分词器无法命中中文查询；必须改用 trigram 分词器（查询需≥3 字符）。",
                evidence=evidence,
                units=2,
                strategy_patch={"tokenizer": "trigram"},
            )
        else:
            raise KeyError(f"unknown probe topic: {topic}")
        self._probe_cache[topic] = finding
        return finding

    def probe_units(self, topic: str) -> int:
        return self.probe(topic).units

    # ---------- 交付 ----------
    def task_params(self, task: Task, strategy: dict) -> dict:
        if task.capability == "storage":
            return {"tokenizer": strategy.get("tokenizer", "unicode61")}
        return {}

    def templates(self, task: Task) -> dict[str, str]:
        """任务将写出的文件集合（不落盘）。供文件租约做冲突检测。"""
        if task.id == "store":
            return {
                "kb/__init__.py": INIT_PY,
                "kb/store.py": STORE_PY.format(tokenizer=task.params.get("tokenizer", "unicode61")),
            }
        if task.id == "search":
            return {"kb/search.py": SEARCH_PY}
        if task.id == "cli":
            return {"kb/cli.py": CLI_PY}
        if task.id == "tests":
            return {"tests/test_kb.py": TESTS_PY}
        raise KeyError(f"no template for task: {task.id}")

    def task_files(self, task: Task) -> list[str]:
        return list(self.templates(task).keys())

    def materialize(self, task: Task) -> dict[str, str]:
        files = self.templates(task)
        self.artifacts.update(files)
        return files

    def accept(self) -> AcceptanceResult:
        """独立验收。默认按知识库场景的 C1–C6 检查；其它场景的环境可覆盖本方法。"""
        return run_acceptance(self.artifacts)
