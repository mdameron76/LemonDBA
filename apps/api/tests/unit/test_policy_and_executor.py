from __future__ import annotations

import json

import pytest
from sqlalchemy import select

from conftest import BLOCKING_ROW, FakeScenario, HarnessFactory
from lemondba.core.errors import DiagnosticTimeout, PolicyDenied
from lemondba.juice.engine import target_config
from lemondba.peel.base import Operation
from lemondba.security.policy import PolicyEngine, RateLimiter, ToolBudget
from lemondba.store import models as orm
from lemondba.zest.executor import InvocationContext
from lemondba.zest.tools import ROLE_OPERATOR, default_registry


def policy(per_minute: int = 1000) -> PolicyEngine:
    return PolicyEngine(default_registry(), RateLimiter(per_minute))


def authorize(engine: PolicyEngine, tool: str, params: object, **kw: object) -> object:
    return engine.authorize(
        tool,
        params,
        role=kw.get("role", ROLE_OPERATOR),  # type: ignore[arg-type]
        target_id="t1",
        budget=kw.get("budget"),  # type: ignore[arg-type]
    )


@pytest.mark.parametrize("tool", ["execute_sql", "run_shell", "read_file", "http_get", ""])
def test_only_registered_tools_exist(tool: str) -> None:
    with pytest.raises(PolicyDenied) as denied:
        authorize(policy(), tool, {})
    assert denied.value.code == "unknown_tool"


@pytest.mark.parametrize(
    "tool,params",
    [
        ("get_active_sessions", {"sql": "DROP TABLE shop.orders"}),
        ("get_active_sessions", {"limit": 100000}),
        ("get_active_sessions", {"state": "active'; DROP TABLE x; --"}),
        ("get_table_statistics", {"schema_name": "shop; DROP TABLE shop.orders"}),
        ("get_table_statistics", {"table_name": 'orders" OR 1=1'}),
        ("get_database_configuration", {"category": "everything"}),
        ("get_top_queries", {"order_by": "calls; SELECT pg_sleep(100)"}),
        ("get_blocking_chains", "limit=5"),
        ("get_blocking_chains", ["limit", 5]),
    ],
)
def test_parameters_are_strictly_validated(tool: str, params: object) -> None:
    with pytest.raises(PolicyDenied) as denied:
        authorize(policy(), tool, params)
    assert denied.value.code == "invalid_parameters"


def test_role_must_be_permitted() -> None:
    with pytest.raises(PolicyDenied) as denied:
        authorize(policy(), "get_database_health", {}, role="unknown_agent")
    assert denied.value.code == "role_not_permitted"


def test_tool_budget_and_repeat_limits() -> None:
    engine = policy()
    budget = ToolBudget(max_tool_calls=3, max_repeated_calls=1)
    authorize(engine, "get_blocking_chains", {}, budget=budget)
    authorize(engine, "get_blocking_chains", {}, budget=budget)  # one repeat allowed
    with pytest.raises(PolicyDenied) as repeated:
        authorize(engine, "get_blocking_chains", {}, budget=budget)
    assert repeated.value.code == "repeated_call"
    authorize(engine, "get_lock_waits", {}, budget=budget)
    with pytest.raises(PolicyDenied) as exhausted:
        authorize(engine, "get_database_health", {}, budget=budget)
    assert exhausted.value.code == "tool_budget_exhausted"
    assert budget.used == 3


def test_rate_limit_per_database() -> None:
    engine = policy(per_minute=2)
    authorize(engine, "get_database_health", {})
    authorize(engine, "get_database_health", {})
    with pytest.raises(PolicyDenied) as limited:
        authorize(engine, "get_database_health", {})
    assert limited.value.code == "rate_limited"


def test_tool_schemas_offer_no_free_form_sql_and_stay_simple() -> None:
    for tool in default_registry().all():
        schema = tool.json_schema()
        text = json.dumps(schema)
        assert schema["additionalProperties"] is False
        assert "anyOf" not in text
        assert not {"sql", "query", "statement", "command", "host", "url", "path"} & set(
            schema["properties"]
        )


async def test_evidence_record_is_complete_and_sanitized(make_harness: HarnessFactory) -> None:
    harness = await make_harness()
    async with harness.state.db.sessions() as session:
        row = await session.get(orm.DatabaseTarget, harness.target_id)
    assert row is not None
    ctx = InvocationContext(target=target_config(row), requested_by=ROLE_OPERATOR)

    evidence = await harness.state.executor.execute("get_blocking_chains", {"limit": 5}, ctx)

    assert evidence.evidence_id.startswith("ev_")
    assert evidence.tool_name == "get_blocking_chains"
    assert evidence.target_id == harness.target_id
    assert evidence.engine == "fake"
    assert evidence.collected_at.tzinfo is not None
    assert evidence.query_template_id == "fake.blocking_chains.v1"
    assert evidence.parameters == {"limit": 5}
    assert evidence.duration_ms is not None
    assert evidence.row_count == 1 and not evidence.truncated
    assert evidence.limitations == ["fake limitation"]
    assert evidence.error is None
    assert evidence.provenance["source"] == "live_database"
    assert evidence.provenance["read_only_enforced"] is True
    assert evidence.content_hash == evidence.compute_hash()
    # Application data in query literals never reaches the evidence store.
    stored = json.dumps(evidence.data)
    assert "jane@example.test" not in stored
    assert evidence.data[0]["blocking_last_query"] == (
        "UPDATE shop.customers SET email = ? WHERE id = ?"
    )
    assert evidence.data[0]["blocking_pid"] == BLOCKING_ROW["blocking_pid"]
    assert evidence.provenance["redacted_values"] == 2

    async with harness.state.db.sessions() as session:
        invocation = (await session.execute(select(orm.ToolInvocation))).scalar_one()
        audit = (await session.execute(select(orm.AuditEvent))).scalar_one()
    assert invocation.decision == "allowed" and invocation.evidence_id == evidence.evidence_id
    assert audit.action == "tool.executed" and audit.detail["evidence_id"] == evidence.evidence_id


async def test_unsupported_capability_is_an_explicit_error_not_empty_success(
    make_harness: HarnessFactory,
) -> None:
    scenario = FakeScenario.blocking()
    scenario.unsupported[Operation.TOP_QUERIES] = "pg_stat_statements is not installed"
    harness = await make_harness(scenario)
    async with harness.state.db.sessions() as session:
        row = await session.get(orm.DatabaseTarget, harness.target_id)
    assert row is not None
    ctx = InvocationContext(target=target_config(row), requested_by=ROLE_OPERATOR)

    evidence = await harness.state.executor.execute("get_top_queries", {}, ctx)

    assert evidence.error is not None
    assert evidence.error.type == "capability_unsupported"
    assert "pg_stat_statements" in evidence.error.message
    assert evidence.row_count == 0
    assert Operation.TOP_QUERIES not in [op for op, _ in scenario.calls]


async def test_timeouts_and_denials_are_recorded(make_harness: HarnessFactory) -> None:
    scenario = FakeScenario.blocking()
    scenario.errors[Operation.LOCK_WAITS] = DiagnosticTimeout("statement cancelled")
    harness = await make_harness(scenario)
    async with harness.state.db.sessions() as session:
        row = await session.get(orm.DatabaseTarget, harness.target_id)
    assert row is not None
    ctx = InvocationContext(target=target_config(row), requested_by=ROLE_OPERATOR)

    timed_out = await harness.state.executor.execute("get_lock_waits", {}, ctx)
    assert timed_out.error is not None and timed_out.error.type == "timeout"

    with pytest.raises(PolicyDenied):
        await harness.state.executor.execute("execute_sql", {"sql": "DELETE FROM x"}, ctx)

    async with harness.state.db.sessions() as session:
        invocations = (
            (
                await session.execute(
                    select(orm.ToolInvocation).order_by(orm.ToolInvocation.requested_at)
                )
            )
            .scalars()
            .all()
        )
        actions = [a.action for a in (await session.execute(select(orm.AuditEvent))).scalars()]
    assert [i.status for i in invocations] == ["failed", "denied"]
    assert invocations[1].denial_code == "unknown_tool"
    assert actions == ["tool.executed", "tool.denied"]
    # The denied request never reached the database.
    assert [op for op, _ in scenario.calls] == [Operation.LOCK_WAITS]
