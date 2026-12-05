"""Diagnostic tool registry.

A tool is a named, strongly typed, read-only diagnostic. Tools are the *only* way anything
(a person through the API, an AI agent, later an MCP client) can make LemonDBA touch a
monitored database. No tool accepts SQL, a hostname, a file path or a URL.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from lemondba.peel.base import Operation

# Agent roles (Juice) plus the two non-AI callers.
ROLE_OPERATOR = "operator"  # a person using the API or UI
ROLE_TRIAGE = "zest.triage"  # deterministic triage, no model involved
ROLE_PERFORMANCE = "performance_engineer"
ROLE_RELIABILITY = "reliability_engineer"
ALL_ROLES = frozenset({ROLE_OPERATOR, ROLE_TRIAGE, ROLE_PERFORMANCE, ROLE_RELIABILITY})

IDENTIFIER_PATTERN = r"^[A-Za-z_][A-Za-z0-9_$]{0,62}$"
SessionState = Literal["active", "idle", "idle in transaction", "idle in transaction (aborted)"]


class ToolParams(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class NoParams(ToolParams):
    pass


class LimitParams(ToolParams):
    limit: int = Field(default=25, ge=1, le=100, description="Maximum rows to return.")


class ActiveSessionsParams(ToolParams):
    state: SessionState | None = Field(default=None, description="Only sessions in this state.")
    min_duration_seconds: float | None = Field(
        default=None,
        ge=0,
        le=604800,
        description="Only sessions whose transaction (or current state) is at least this old.",
    )
    limit: int = Field(default=25, ge=1, le=100, description="Maximum rows to return.")


class LongTransactionsParams(ToolParams):
    min_duration_seconds: float = Field(
        default=60, ge=0, le=604800, description="Minimum transaction age in seconds."
    )
    limit: int = Field(default=25, ge=1, le=100, description="Maximum rows to return.")


class ConfigurationParams(ToolParams):
    category: Literal["connections", "locking", "memory", "logging", "all"] = Field(
        default="all", description="Group of settings to read."
    )


class TopQueriesParams(ToolParams):
    order_by: Literal["total_time", "mean_time", "calls"] = Field(
        default="total_time", description="Ranking metric."
    )
    limit: int = Field(default=10, ge=1, le=50, description="Maximum rows to return.")


class RelationStatsParams(ToolParams):
    schema_name: str | None = Field(
        default=None, pattern=IDENTIFIER_PATTERN, description="Only this schema."
    )
    table_name: str | None = Field(
        default=None, pattern=IDENTIFIER_PATTERN, description="Only this table."
    )
    limit: int = Field(default=25, ge=1, le=100, description="Maximum rows to return.")


@dataclass(frozen=True)
class ToolDefinition:
    name: str
    description: str
    operation: Operation
    params_model: type[ToolParams]
    roles: frozenset[str] = ALL_ROLES

    def json_schema(self) -> dict[str, Any]:
        schema = _simplify(self.params_model.model_json_schema())
        schema.setdefault("properties", {})
        schema["additionalProperties"] = False
        return schema

    def openai_tool(self) -> dict[str, Any]:
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.json_schema(),
            },
        }


def _simplify(schema: Any) -> Any:
    """Flatten pydantic's JSON schema into the plain form small local models handle best."""
    if isinstance(schema, list):
        return [_simplify(item) for item in schema]
    if not isinstance(schema, dict):
        return schema
    out: dict[str, Any] = {}
    for key, value in schema.items():
        if key in {"title", "default"}:
            continue
        if key == "anyOf" and isinstance(value, list):
            non_null = [v for v in value if v.get("type") != "null"]
            if len(non_null) == 1:
                out.update(_simplify(non_null[0]))
                continue
        out[key] = _simplify(value)
    return out


class ToolRegistry:
    def __init__(self) -> None:
        self._tools: dict[str, ToolDefinition] = {}

    def register(self, tool: ToolDefinition) -> None:
        if tool.name in self._tools:
            raise ValueError(f"tool {tool.name} is already registered")
        self._tools[tool.name] = tool

    def get(self, name: str) -> ToolDefinition | None:
        return self._tools.get(name)

    def all(self) -> list[ToolDefinition]:
        return list(self._tools.values())

    def for_role(self, role: str) -> list[ToolDefinition]:
        return [t for t in self._tools.values() if role in t.roles]


def default_registry() -> ToolRegistry:
    registry = ToolRegistry()
    for tool in (
        ToolDefinition(
            "get_database_health",
            "Instance health summary: version, uptime, connection counts against "
            "max_connections, sessions by state, number of blocked sessions, age of the "
            "longest open transaction, database size.",
            Operation.DATABASE_HEALTH,
            NoParams,
        ),
        ToolDefinition(
            "get_active_sessions",
            "Client sessions with state, wait event, transaction and query age, the sessions "
            "blocking them, and sanitized query text.",
            Operation.ACTIVE_SESSIONS,
            ActiveSessionsParams,
        ),
        ToolDefinition(
            "get_blocking_chains",
            "Sessions that are waiting on a lock and the sessions blocking them, with wait "
            "time, states, transaction age and sanitized query text for both sides.",
            Operation.BLOCKING_CHAINS,
            LimitParams,
        ),
        ToolDefinition(
            "get_lock_waits",
            "Locks held and awaited by the sessions involved in blocking: lock type, mode, "
            "granted or waiting, relation and wait duration.",
            Operation.LOCK_WAITS,
            LimitParams,
        ),
        ToolDefinition(
            "get_long_running_transactions",
            "Open transactions older than a threshold, oldest first.",
            Operation.LONG_TRANSACTIONS,
            LongTransactionsParams,
        ),
        ToolDefinition(
            "get_connection_utilization",
            "Connection counts grouped by role, application and state, with max_connections.",
            Operation.CONNECTION_UTILIZATION,
            LimitParams,
        ),
        ToolDefinition(
            "get_database_configuration",
            "Selected server settings (connections, locking and timeouts, memory, logging).",
            Operation.CONFIGURATION,
            ConfigurationParams,
        ),
        ToolDefinition(
            "get_top_queries",
            "Statements ranked by cumulative execution statistics (requires "
            "pg_stat_statements on PostgreSQL). Counters are totals since the last reset.",
            Operation.TOP_QUERIES,
            TopQueriesParams,
        ),
        ToolDefinition(
            "get_table_statistics",
            "Per-table row estimates, scan counters, maintenance timestamps and size.",
            Operation.TABLE_STATISTICS,
            RelationStatsParams,
        ),
        ToolDefinition(
            "get_index_statistics",
            "Per-index scan counters, size, uniqueness and validity.",
            Operation.INDEX_STATISTICS,
            RelationStatsParams,
        ),
        ToolDefinition(
            "get_storage_utilization",
            "Largest tables with table, index and total size, and the database size.",
            Operation.STORAGE_UTILIZATION,
            LimitParams,
        ),
    ):
        registry.register(tool)
    return registry
