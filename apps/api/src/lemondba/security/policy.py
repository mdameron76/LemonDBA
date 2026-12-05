"""Policy engine: independent authorization of every diagnostic tool invocation.

The model (or any other caller) can only *ask* for a tool. This module decides. It does not
look at SQL at all, because callers never supply any: authorization is over a closed set of
tool names and typed parameters, which is a far smaller surface than filtering SQL text.
"""

from __future__ import annotations

import time
from collections import Counter, deque
from dataclasses import dataclass, field
from typing import Any

from pydantic import ValidationError

from lemondba.core.errors import PolicyDenied
from lemondba.core.util import json_dumps
from lemondba.zest.tools import ToolDefinition, ToolParams, ToolRegistry


@dataclass
class ToolBudget:
    """Per-investigation limits on tool use."""

    max_tool_calls: int
    max_repeated_calls: int
    used: int = 0
    signatures: Counter[str] = field(default_factory=Counter)

    @property
    def remaining(self) -> int:
        return max(self.max_tool_calls - self.used, 0)


class RateLimiter:
    """Sliding one-minute window per key (per monitored database)."""

    def __init__(self, per_minute: int) -> None:
        self.per_minute = per_minute
        self._events: dict[str, deque[float]] = {}

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        window = self._events.setdefault(key, deque())
        while window and now - window[0] > 60:
            window.popleft()
        if len(window) >= self.per_minute:
            return False
        window.append(now)
        return True


class PolicyEngine:
    def __init__(self, registry: ToolRegistry, rate_limiter: RateLimiter) -> None:
        self.registry = registry
        self.rate_limiter = rate_limiter

    def authorize(
        self,
        tool_name: str,
        raw_params: Any,
        *,
        role: str,
        target_id: str,
        budget: ToolBudget | None,
    ) -> tuple[ToolDefinition, ToolParams]:
        tool = self.registry.get(tool_name)
        if tool is None:
            raise PolicyDenied("unknown_tool", f"'{tool_name}' is not an approved diagnostic tool")
        if role not in tool.roles:
            raise PolicyDenied(
                "role_not_permitted", f"role '{role}' may not use tool '{tool_name}'"
            )
        if raw_params is None:
            raw_params = {}
        if not isinstance(raw_params, dict):
            raise PolicyDenied("invalid_parameters", "tool arguments must be a JSON object")
        try:
            params = tool.params_model.model_validate(raw_params, strict=False)
        except ValidationError as exc:
            problems = "; ".join(
                f"{'.'.join(str(p) for p in err['loc']) or 'arguments'}: {err['msg']}"
                for err in exc.errors()[:5]
            )
            raise PolicyDenied("invalid_parameters", problems) from None
        signature = f"{tool_name}:{json_dumps(params.model_dump())}"
        if budget is not None:
            if budget.used >= budget.max_tool_calls:
                raise PolicyDenied(
                    "tool_budget_exhausted",
                    f"the investigation's limit of {budget.max_tool_calls} tool calls is used up",
                )
            if budget.signatures[signature] > budget.max_repeated_calls:
                raise PolicyDenied(
                    "repeated_call",
                    f"'{tool_name}' was already called with these arguments; use the existing "
                    "evidence",
                )
        if not self.rate_limiter.allow(target_id):
            raise PolicyDenied(
                "rate_limited", "diagnostic rate limit for this database was reached; retry later"
            )
        if budget is not None:
            budget.used += 1
            budget.signatures[signature] += 1
        return tool, params
