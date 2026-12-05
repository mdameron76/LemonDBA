"""Connector interface.

A connector exposes a fixed set of read-only diagnostic *operations*. It never accepts SQL
from callers: each operation maps to a query template owned by the connector, parameterised
with validated values. Adding an engine means implementing this interface; the diagnostic
tools, policy engine and investigation engine do not change.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any, ClassVar


class Operation(StrEnum):
    DATABASE_HEALTH = "database_health"
    ACTIVE_SESSIONS = "active_sessions"
    BLOCKING_CHAINS = "blocking_chains"
    LOCK_WAITS = "lock_waits"
    LONG_TRANSACTIONS = "long_transactions"
    CONNECTION_UTILIZATION = "connection_utilization"
    CONFIGURATION = "configuration"
    TOP_QUERIES = "top_queries"
    TABLE_STATISTICS = "table_statistics"
    INDEX_STATISTICS = "index_statistics"
    STORAGE_UTILIZATION = "storage_utilization"


@dataclass(frozen=True)
class TargetConfig:
    """Connection details for a monitored database. Holds a secret reference, never a secret."""

    id: str
    name: str
    engine: str
    host: str
    port: int
    database: str
    username: str
    secret_ref: str
    sslmode: str = "prefer"


@dataclass(frozen=True)
class ConnectorLimits:
    statement_timeout_ms: int = 5000
    lock_timeout_ms: int = 2000
    connect_timeout_seconds: int = 5
    max_rows: int = 200
    query_text_max_chars: int = 2000


@dataclass(frozen=True)
class ConnectionInfo:
    engine: str
    engine_version: str
    database: str
    username: str
    read_only_enforced: bool


@dataclass(frozen=True)
class CapabilityStatus:
    operation: Operation
    supported: bool
    # Why the operation is unavailable (unsupported) or degraded (supported with a caveat).
    reason: str | None = None
    kind: str | None = None  # "unsupported" | "unauthorized" | "limited"


@dataclass
class QueryResult:
    template_id: str
    rows: list[dict[str, Any]]
    truncated: bool
    duration_ms: float
    limitations: list[str] = field(default_factory=list)

    @property
    def row_count(self) -> int:
        return len(self.rows)


class Connector(ABC):
    engine: ClassVar[str]
    connector_version: ClassVar[str] = "1"

    def __init__(self, target: TargetConfig, password: str, limits: ConnectorLimits) -> None:
        self.target = target
        self._password = password
        self.limits = limits

    @abstractmethod
    async def test_connection(self) -> ConnectionInfo:
        """Open a connection and identify the engine. Raises ConnectorError on failure."""

    @abstractmethod
    async def capabilities(self) -> list[CapabilityStatus]:
        """Report every Operation as supported or not for this engine, version and role."""

    @abstractmethod
    async def collect(self, operation: Operation, params: Mapping[str, Any]) -> QueryResult:
        """Run the read-only diagnostic for `operation`.

        Raises CapabilityError when the operation is unsupported or unauthorized,
        DiagnosticTimeout when it exceeds its limit, ConnectorError for other failures.
        """
