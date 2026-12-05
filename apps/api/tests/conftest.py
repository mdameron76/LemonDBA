"""Shared fixtures: an isolated application database, a fake connector and scripted models."""

from __future__ import annotations

import os
import sys
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, ClassVar

import pytest

import pg_env
from lemondba.api import schemas, views
from lemondba.api.state import AppState, build_state
from lemondba.config import Settings
from lemondba.core.errors import CapabilityError, ConnectorError
from lemondba.core.util import new_id
from lemondba.peel.base import (
    CapabilityStatus,
    ConnectionInfo,
    Connector,
    ConnectorLimits,
    Operation,
    QueryResult,
    TargetConfig,
)
from lemondba.peel.postgres import PostgresConnector
from lemondba.squeeze.mock import MockProvider
from lemondba.squeeze.provider import ChatResult, InferenceMetrics, ToolCall
from lemondba.store import models as orm
from lemondba.store.db import Database

# The scenario generator lives outside the package; integration tests import it.
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "demo" / "workloads"))

BLOCKING_ROW: dict[str, Any] = {
    "blocked_pid": 2202,
    "blocked_user": "app",
    "blocked_application": "checkout",
    "blocked_state": "active",
    "blocked_wait_event_type": "Lock",
    "blocked_wait_event": "transactionid",
    "blocked_wait_seconds": 75.2,
    "blocked_query": "UPDATE shop.inventory SET quantity_on_hand = 7 WHERE product_id = 42",
    "blocking_pid": 1101,
    "blocking_user": "app",
    "blocking_application": "inventory-adjustment",
    "blocking_state": "idle in transaction",
    "blocking_transaction_age_seconds": 80.0,
    "blocking_state_age_seconds": 79.5,
    "blocking_last_query": "UPDATE shop.customers SET email = 'jane@example.test' WHERE id = 9",
    "blocking_pid_is_root": True,
}
HEALTH_ROW: dict[str, Any] = {
    "database": "demo",
    "server_version": "17.0",
    "max_connections": 60,
    "reserved_connections": 3,
    "client_connections": 5,
    "active_sessions": 1,
    "idle_sessions": 2,
    "idle_in_transaction_sessions": 1,
    "sessions_waiting_on_lock": 1,
    "longest_transaction_seconds": 80.0,
    "blocked_sessions": 1,
    "database_size_bytes": 123456789,
}


@dataclass
class FakeScenario:
    """What the fake monitored database returns, and a record of what was asked of it."""

    rows: dict[Operation, list[dict[str, Any]]] = field(default_factory=dict)
    unsupported: dict[Operation, str] = field(default_factory=dict)
    errors: dict[Operation, Exception] = field(default_factory=dict)
    reachable: bool = True
    calls: list[tuple[Operation, dict[str, Any]]] = field(default_factory=list)

    @classmethod
    def blocking(cls) -> FakeScenario:
        return cls(
            rows={
                Operation.DATABASE_HEALTH: [dict(HEALTH_ROW)],
                Operation.BLOCKING_CHAINS: [dict(BLOCKING_ROW)],
                Operation.LOCK_WAITS: [
                    {"pid": 1101, "mode": "ExclusiveLock", "granted": True},
                    {"pid": 2202, "mode": "ShareLock", "granted": False},
                ],
                Operation.ACTIVE_SESSIONS: [
                    {"pid": 1101, "state": "idle in transaction", "blocked_by_pids": []},
                    {"pid": 2202, "state": "active", "blocked_by_pids": [1101]},
                ],
            }
        )

    @classmethod
    def quiet(cls) -> FakeScenario:
        health = {**HEALTH_ROW, "blocked_sessions": 0, "longest_transaction_seconds": 0.4}
        return cls(rows={Operation.DATABASE_HEALTH: [health], Operation.BLOCKING_CHAINS: []})


class FakeConnector(Connector):
    engine: ClassVar[str] = "fake"

    def __init__(
        self, target: TargetConfig, password: str, limits: ConnectorLimits, scenario: FakeScenario
    ) -> None:
        super().__init__(target, password, limits)
        self.scenario = scenario

    async def test_connection(self) -> ConnectionInfo:
        if not self.scenario.reachable:
            raise ConnectorError("connection failed: connection refused")
        return ConnectionInfo("fake", "1.0", "demo", "monitor", True)

    async def capabilities(self) -> list[CapabilityStatus]:
        return [
            CapabilityStatus(op, False, self.scenario.unsupported[op], "unsupported")
            if op in self.scenario.unsupported
            else CapabilityStatus(op, True)
            for op in Operation
        ]

    async def collect(self, operation: Operation, params: Mapping[str, Any]) -> QueryResult:
        self.scenario.calls.append((operation, dict(params)))
        if operation in self.scenario.errors:
            raise self.scenario.errors[operation]
        if operation in self.scenario.unsupported:
            raise CapabilityError(operation.value, "unsupported", "unsupported")
        rows = [dict(r) for r in self.scenario.rows.get(operation, [])]
        return QueryResult(f"fake.{operation.value}.v1", rows, False, 1.5, ["fake limitation"])


Override = Callable[[list[dict[str, Any]], list[dict[str, Any]], int], Awaitable[ChatResult]]


def reply(content: str = "", calls: list[ToolCall] | None = None) -> ChatResult:
    return ChatResult(
        content=content,
        tool_calls=calls or [],
        finish_reason="tool_calls" if calls else "stop",
        model="scripted",
        metrics=InferenceMetrics(latency_ms=1.0, prompt_tokens=100, completion_tokens=20),
    )


class ScriptedProvider(MockProvider):
    """The deterministic mock, with per-purpose overrides so tests can make the "model"
    misbehave (invent citations, request unapproved tools, return broken JSON)."""

    def __init__(self, **overrides: Override) -> None:
        self.overrides = overrides
        self.counts: dict[str, int] = {}
        self.requests: list[tuple[str, list[dict[str, Any]]]] = []

    async def chat(self, **kwargs: Any) -> ChatResult:  # type: ignore[override]
        purpose = kwargs.get("purpose", "chat")
        self.counts[purpose] = self.counts.get(purpose, 0) + 1
        self.requests.append((purpose, kwargs["messages"]))
        if purpose in self.overrides:
            return await self.overrides[purpose](
                kwargs["messages"], kwargs.get("tools") or [], self.counts[purpose]
            )
        return await super().chat(**kwargs)


def make_settings(tmp_path: Path, **overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "data_dir": tmp_path,
        "database_url": f"sqlite+aiosqlite:///{(tmp_path / 'test.db').as_posix()}",
        "inference_provider": "mock",
        "allow_mock_inference": True,
        "demo_pg_host": None,
        "investigation_max_seconds": 30,
    }
    values.update(overrides)
    return Settings(_env_file=None, **values)  # pyright: ignore[reportCallIssue]


@dataclass
class Harness:
    state: AppState
    scenario: FakeScenario
    target_id: str

    async def investigate(self, question: str = "Is anything blocked?") -> Any:
        investigation_id = await self.state.engine.create(self.target_id, question)
        await self.state.engine.start(investigation_id)
        return await self.detail(investigation_id)

    async def detail(self, investigation_id: str) -> schemas.InvestigationDetail:
        async with self.state.db.sessions() as session:
            detail = await views.investigation_detail(session, investigation_id)
        assert detail is not None
        return detail

    async def events(self, investigation_id: str) -> list[orm.TimelineEvent]:
        from sqlalchemy import select

        async with self.state.db.sessions() as session:
            rows = await session.execute(
                select(orm.TimelineEvent)
                .where(orm.TimelineEvent.investigation_id == investigation_id)
                .order_by(orm.TimelineEvent.seq)
            )
            return list(rows.scalars().all())


HarnessFactory = Callable[..., Awaitable[Harness]]


@pytest.fixture
async def make_harness(tmp_path: Path) -> AsyncIterator[HarnessFactory]:
    databases: list[Database] = []

    async def factory(
        scenario: FakeScenario | None = None,
        provider: Any = None,
        **settings_overrides: Any,
    ) -> Harness:
        scenario = scenario or FakeScenario.blocking()
        settings = make_settings(tmp_path, **settings_overrides)
        db = Database(settings.resolved_database_url)
        databases.append(db)
        await db.create_all()
        state = build_state(
            settings,
            db=db,
            provider=provider or MockProvider(),
            connector_factory=lambda target, limits: FakeConnector(target, "x", limits, scenario),
        )
        target_id = new_id("tgt")
        async with db.sessions() as session:
            session.add(
                orm.DatabaseTarget(
                    id=target_id,
                    name="fake-db",
                    engine="fake",
                    host="db.internal",
                    port=5432,
                    database="demo",
                    username="monitor",
                    secret_ref="LEMONDBA_SECRET_TEST",
                )
            )
            await session.commit()
        return Harness(state, scenario, target_id)

    yield factory
    for db in databases:
        await db.dispose()


# --- integration: the real synthetic demo PostgreSQL ---------------------------------


@pytest.fixture(scope="session")
def demo_database() -> None:
    """Skip (or, with LEMONDBA_REQUIRE_INTEGRATION=1, fail) when the demo database is down."""
    if pg_env.reachable():
        return
    message = f"demo PostgreSQL is not reachable at {pg_env.PG_HOST}:{pg_env.PG_PORT}"
    if os.environ.get("LEMONDBA_REQUIRE_INTEGRATION") == "1":
        pytest.fail(message)
    pytest.skip(message + " (docker compose up -d demo-postgres)")


@pytest.fixture
def target(demo_database: None, monkeypatch: pytest.MonkeyPatch) -> TargetConfig:
    monkeypatch.setenv(pg_env.MONITOR_SECRET_REF, pg_env.MONITOR_PASSWORD)
    monkeypatch.setenv("LEMONDBA_DEMO_WORKLOAD_DSN", pg_env.WORKLOAD_DSN)
    return TargetConfig(
        id="tgt_demo",
        name="demo-postgres",
        engine="postgresql",
        host=pg_env.PG_HOST,
        port=pg_env.PG_PORT,
        database=pg_env.PG_DATABASE,
        username="lemondba_monitor",
        secret_ref=pg_env.MONITOR_SECRET_REF,
        sslmode="prefer",
    )


@pytest.fixture
def connector(target: TargetConfig) -> PostgresConnector:
    return PostgresConnector(target, pg_env.MONITOR_PASSWORD, pg_env.limits())
