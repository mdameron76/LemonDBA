"""Redaction of sensitive data before it is stored, logged or shown to a model.

Query text captured from a monitored database routinely contains application data in its
literals (names, emails, card numbers). LemonDBA does not need those values to diagnose a
problem, so literals are replaced with placeholders before the text leaves the connector.
"""

from __future__ import annotations

import re
from typing import Any

# Columns whose values are SQL text captured from the monitored database.
QUERY_TEXT_COLUMNS = frozenset({"query", "blocked_query", "blocking_last_query"})

_DOLLAR_QUOTED = re.compile(r"\$([A-Za-z_][A-Za-z_0-9]*)?\$.*?\$\1\$", re.DOTALL)
_STRING_LITERAL = re.compile(r"(?:\b[eEbBxXnN])?'(?:[^']|'')*'")
_UNTERMINATED_LITERAL = re.compile(r"'[^']*\Z")
_NUMBER_LITERAL = re.compile(r"(?<![\w$.])-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.])")

_URI_CREDENTIALS = re.compile(r"(?P<scheme>[A-Za-z][A-Za-z0-9+.-]*://[^\s:/@]+):[^\s@/]+@")
_SECRET_ASSIGNMENT = re.compile(
    r"(?i)\b(?P<key>password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\b"
    r"(?P<sep>\s*[=:]\s*|\s+)"
    r"(?P<value>'[^']*'|\"[^\"]*\"|[^\s,;)]+)"
)

REDACTED = "[REDACTED]"


def redact_sql_literals(sql: str) -> str:
    """Replace string and numeric literals in SQL text with `?` placeholders."""
    text = _DOLLAR_QUOTED.sub("?", sql)
    text = _STRING_LITERAL.sub("?", text)
    # A literal cut off by query-text truncation would otherwise leak its beginning.
    text = _UNTERMINATED_LITERAL.sub("?", text)
    return _NUMBER_LITERAL.sub("?", text)


def redact_secrets(text: str) -> str:
    """Mask credentials in connection strings and key=value style assignments."""
    text = _URI_CREDENTIALS.sub(lambda m: f"{m.group('scheme')}:{REDACTED}@", text)
    return _SECRET_ASSIGNMENT.sub(lambda m: f"{m.group('key')}{m.group('sep')}{REDACTED}", text)


def redact_value(value: Any, *, key: str | None = None) -> tuple[Any, int]:
    """Recursively redact a JSON-like value. Returns (value, number_of_strings_changed)."""
    if isinstance(value, str):
        cleaned = redact_sql_literals(value) if key in QUERY_TEXT_COLUMNS else value
        cleaned = redact_secrets(cleaned)
        return cleaned, int(cleaned != value)
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        changed = 0
        for k, v in value.items():
            out[k], n = redact_value(v, key=k)
            changed += n
        return out, changed
    if isinstance(value, list):
        items = []
        changed = 0
        for v in value:
            item, n = redact_value(v, key=key)
            items.append(item)
            changed += n
        return items, changed
    return value, 0


def redact_rows(rows: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], int]:
    cleaned, changed = redact_value(rows)
    return cleaned, changed
