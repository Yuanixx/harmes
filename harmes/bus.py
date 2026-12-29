"""对等通信总线：Broadcast / Direct Message / Challenge / Help / Handoff..."""
from __future__ import annotations

from .types import Message

PERFORMATIVES = (
    "broadcast",      # 向全队广播
    "finding",        # 广播带证据的关键发现
    "challenge",      # 质疑当前判断（必须带证据）
    "proposal",       # 提出方案（例如共享文件租约冲突时的协商）
    "request_help",   # 请求支援
    "offer_help",     # 主动提供帮助
    "handoff",        # 交接工作 / 移交文件租约
    "share",          # 共享意图或中间信息（避免重复劳动）
    "accept",         # 接受证据并调整
    "assembly",       # 召集团队讨论
    "emergency",      # 紧急通知（停摆恢复等）
)


class MessageBus:
    def __init__(self) -> None:
        self.history: list[Message] = []
        self.inboxes: dict[str, list[Message]] = {}
        self.groups: dict[str, set[str]] = {}      # 临时小组：组名 -> 成员
        self._next_id = 1

    def register(self, agent_id: str) -> None:
        self.inboxes.setdefault(agent_id, [])

    # ---------- 临时小组（Group Channel） ----------
    def create_group(self, name: str, members: list[str]) -> None:
        self.groups.setdefault(name, set()).update(members)

    def add_to_group(self, name: str, member: str) -> None:
        self.groups.setdefault(name, set()).add(member)

    def send_to_group(self, tick: int, performative: str, sender: str, group: str,
                      text: str, refs: list[str] | None = None, evidence: str = "") -> Message:
        return self.send(tick, performative, sender, group, text, refs=refs, evidence=evidence)

    def send(self, tick: int, performative: str, sender: str, to: str, text: str,
             refs: list[str] | None = None, evidence: str = "") -> Message:
        msg = Message(
            id=self._next_id, tick=tick, performative=performative,
            sender=sender, to=to, text=text, refs=list(refs or []), evidence=evidence,
        )
        self._next_id += 1
        self.history.append(msg)
        if to == "ALL":
            for aid, inbox in self.inboxes.items():
                if aid != sender:
                    inbox.append(msg)
        elif to in self.groups:
            for member in self.groups[to]:
                if member != sender:
                    self.inboxes.setdefault(member, []).append(msg)
        else:
            self.inboxes.setdefault(to, []).append(msg)
        return msg

    def pending(self, agent_id: str) -> list[Message]:
        return self.inboxes.get(agent_id, [])

    def consume(self, agent_id: str) -> list[Message]:
        """取出并清空收件箱（Agent 只处理一次同一条消息）。"""
        msgs = self.inboxes.get(agent_id, [])
        self.inboxes[agent_id] = []
        return msgs
