from __future__ import annotations

import json
import secrets
from datetime import UTC, datetime
from typing import Any


def utcnow() -> datetime:
    return datetime.now(UTC)


def new_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(8)}"


def json_dumps(value: Any, *, compact: bool = True) -> str:
    """Deterministic JSON used for prompts, hashing and SSE payloads."""
    if compact:
        return json.dumps(value, sort_keys=True, separators=(",", ":"), default=str)
    return json.dumps(value, sort_keys=True, indent=2, default=str)
