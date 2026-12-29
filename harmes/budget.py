"""资源预算：Token / 消息 / 时间（tick）统一计入团队预算。"""
from __future__ import annotations

# 模拟 token 当量：确定性、可复现，仅用于比较不同协作模式的相对开销。
COSTS = {
    "claim": 20,
    "work_unit": 150,
    "explore_unit": 120,
    "message_base": 30,
    "challenge": 60,
    "verify": 200,
    "acceptance": 400,
    "wait": 0,
}


class BudgetExceeded(RuntimeError):
    pass


class Budget:
    def __init__(self, tokens: int, max_messages: int) -> None:
        self.tokens_total = tokens
        self.tokens_spent = 0
        self.max_messages = max_messages
        self.messages_sent = 0
        self.by_action: dict[str, int] = {}

    @property
    def remaining(self) -> int:
        return self.tokens_total - self.tokens_spent

    def charge(self, action: str, tokens: int) -> None:
        if tokens <= 0:
            return
        if self.tokens_spent + tokens > self.tokens_total:
            raise BudgetExceeded(f"token budget exhausted at action={action}")
        self.tokens_spent += tokens
        self.by_action[action] = self.by_action.get(action, 0) + tokens

    def charge_message(self, tokens: int) -> None:
        if self.messages_sent + 1 > self.max_messages:
            raise BudgetExceeded("message budget exhausted")
        self.charge("message", tokens)
        self.messages_sent += 1
