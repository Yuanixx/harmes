"""跨任务团队记忆（Team Memory → Project / Strategy Memory）。

一局比赛（一次任务）结束时，把团队已经用证据确认过的事实、确定的策略
与复盘教训沉淀下来；下一次任务开局时由团队带入，避免重复踩坑。
"""
from __future__ import annotations

import json
import os
from typing import Any

from .world import World


def snapshot(world: World, result: dict[str, Any],
             retro: dict[str, list[str]] | None = None) -> dict[str, Any]:
    """从一局结束时的世界状态导出可跨任务复用的记忆。"""
    facts: dict[str, dict[str, Any]] = {}
    for cid, c in world.claims.items():
        if c.status == "confirmed":
            facts[cid] = {
                "text": c.text,
                "evidence": c.evidence,
                "by": c.by,
                "tick": c.tick,
            }
    return {
        "version": 1,
        "source_mode": result.get("mode"),
        "success": bool(result.get("success")),
        "strategy": dict(world.strategy),
        "facts": facts,
        "lessons": list((retro or {}).get("next_time", [])),
    }


def save(path: str, memory: dict[str, Any]) -> None:
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(memory, fh, ensure_ascii=False, indent=2)


def load(path: str) -> dict[str, Any] | None:
    if not os.path.exists(path):
        return None
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)
