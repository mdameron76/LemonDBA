"""The PostgreSQL connector against a real PostgreSQL server (the synthetic demo database)."""

from __future__ import annotations

import dataclasses
import time
from typing import Any

import psycopg
import pytest

from lemondba.core.errors import CapabilityError, ConnectorError, DiagnosticTimeout
from lemondba.peel.base import Operation, TargetConfig
from lemondba.peel.postgres import PostgresConnector, Template
from lemondba.zest.tools import default_registry
from pg_env import MONITOR_PASSWORD, limits

pytestmark = pytest.mark.integration


async def test_connection_is_identified_and_read_only(connector: PostgresConnector) -> None:
    info = await connector.test_connection()
    assert info.engine == "postgresql"
    assert int(info.engine_version.split(".")[0]) >= 14
    assert info.database == "lemondba_demo"
    assert info.username == "lemondba_monitor"
    assert info.read_only_enforced is True


async def test_every_operation_is_supported_on_the_demo_database(
    connector: PostgresConnector,
) -> None:
    statuses = {s.operation: s for s in await connector.capabilities()}
    assert set(statuses) == set(Operation)
    unsupported = {op.value: s.reason for op, s in statuses.items() if not s.supported}
    assert unsupported == {}
    assert [s for s in statuses.values() if s.kind == "limited"] == []


@pytest.mark.parametrize("tool", [t.name for t in default_registry().all()])
async def test_every_registered_tool_runs_its_template(
    connector: PostgresConnector, tool: str
) -> None:
    definition = default_registry().get(tool)
    assert definition is not None
    params = definition.params_model().model_dump(exclude_none=True)
    result = await connector.collect(definition.operation, params)
    assert result.template_id.startswith("pg.")
    assert result.duration_ms >= 0
    assert isinstance(result.rows, list)
    for row in result.rows:
        assert all(isinstance(key, str) for key in row)


async def test_health_reports_real_server_values(connector: PostgresConnector) -> None:
    [row] = (await connector.collect(Operation.DATABASE_HEALTH, {})).rows
    assert row["database"] == "lemondba_demo"
    assert row["max_connections"] == 60
    assert row["database_size_bytes"] > 10_000_000


async def test_row_limit_is_enforced_and_truncation_is_reported(target: TargetConfig) -> None:
    small = PostgresConnector(target, MONITOR_PASSWORD, limits(max_rows=3))
    result = await small.collect(Operation.CONFIGURATION, {"category": "all"})
    assert len(result.rows) == 3
    assert result.truncated is True


async def run_raw(connector: PostgresConnector, sql: str) -> Any:
    """Test-only: push arbitrary SQL through the connector's execution path to prove what
    the database session itself refuses. Production code has no such entry point."""
    return await connector._run(Template("test.raw.v1", sql), {})  # pyright: ignore[reportPrivateUsage]


@pytest.mark.parametrize(
    "sql",
    [
        "CREATE TABLE public.should_not_exist (id int)",
        "CREATE TEMP TABLE scratch (id int)",
        "UPDATE lemondba_demo_meta.marker SET value = 'x'",
        "SELECT lo_create(0)",
    ],
)
async def test_writes_are_rejected_by_the_read_only_session(
    connector: PostgresConnector, sql: str
) -> None:
    with pytest.raises((ConnectorError, CapabilityError)) as refused:
        await run_raw(connector, sql)
    message = str(refused.value).lower()
    assert "read-only" in message or "permission denied" in message


def test_a_template_can_only_ever_be_one_statement() -> None:
    with pytest.raises(ValueError, match="single statement"):
        Template("test.batch.v1", "SELECT 1; DROP TABLE x")


@pytest.mark.parametrize(
    "sql",
    [
        "UPDATE lemondba_demo_meta.marker SET value = 'x'",
        "DELETE FROM shop.orders",
        "CREATE TABLE public.should_not_exist (id int)",
        "CREATE TEMP TABLE scratch (id int)",
        "CREATE SCHEMA scratch",
        "SELECT email FROM shop.customers LIMIT 1",
        "SELECT pg_read_file('/etc/passwd')",
        "COPY (SELECT 1) TO PROGRAM 'id'",
    ],
)
def test_role_privileges_are_the_boundary_even_with_read_only_mode_off(
    target: TargetConfig, sql: str
) -> None:
    """Read-only transaction mode can be switched off by the session itself, so it is a
    guard against mistakes, not a security boundary. This connects as the monitoring role
    with the guard removed and shows the role still cannot write or read application data."""
    dsn = (
        f"host={target.host} port={target.port} dbname={target.database} "
        f"user={target.username} password={MONITOR_PASSWORD}"
    )
    with (
        psycopg.connect(dsn, autocommit=True, options="-c default_transaction_read_only=off") as c,
        pytest.raises(psycopg.errors.InsufficientPrivilege),
    ):
        c.execute(sql.encode())


async def test_monitoring_role_cannot_read_application_data(connector: PostgresConnector) -> None:
    with pytest.raises(CapabilityError) as refused:
        await run_raw(connector, "SELECT email FROM shop.customers LIMIT 1")
    assert refused.value.kind == "unauthorized"


async def test_statement_timeout_cancels_a_slow_diagnostic(target: TargetConfig) -> None:
    slow = PostgresConnector(target, MONITOR_PASSWORD, limits(statement_timeout_ms=300))
    started = time.monotonic()
    with pytest.raises(DiagnosticTimeout):
        await run_raw(slow, "SELECT pg_sleep(20)")
    assert time.monotonic() - started < 5


async def test_wrong_password_fails_without_leaking_it(target: TargetConfig) -> None:
    wrong = PostgresConnector(target, "not-the-password-9f3", limits())
    with pytest.raises(ConnectorError) as failed:
        await wrong.test_connection()
    assert "not-the-password-9f3" not in str(failed.value)


async def test_unreachable_server_fails_within_the_connect_timeout(target: TargetConfig) -> None:
    nowhere = dataclasses.replace(target, port=1)
    connector = PostgresConnector(nowhere, MONITOR_PASSWORD, limits(connect_timeout_seconds=2))
    started = time.monotonic()
    with pytest.raises(ConnectorError):
        await connector.test_connection()
    assert time.monotonic() - started < 10
