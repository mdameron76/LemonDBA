"""Scenario A end to end against real PostgreSQL: live blocking, detected and explained.

The database, the locks, the sessions and the evidence are real. The "model" is the
deterministic test mock, so this proves the pipeline, not AI quality. The live-model run
is tests/integration/test_live_lemonade.py.
"""

from __future__ import annotations

import asyncio
import dataclasses
import threading
from collections.abc import AsyncIterator, Iterator
from pathlib import Path
from typing import Any

import lemondba_demo.__main__ as scenario
import psycopg
import pytest

from conftest import make_settings
from lemondba.api import views
from lemondba.api.state import AppState, bootstrap_demo_target, build_state
from lemondba.peel.base import Operation, TargetConfig
from lemondba.peel.postgres import PostgresConnector
from lemondba.squeeze.mock import MockProvider
from lemondba.store.db import Database
from lemondba.zest.triage import collect_health_snapshot
from pg_env import PG_DATABASE, PG_HOST, PG_PORT, WORKLOAD_DSN

pytestmark = pytest.mark.integration

BLOCKER = "lemondba-demo:inventory-adjustment"
WAITERS = {"lemondba-demo:checkout", "lemondba-demo:fulfilment-pick"}


def inventory_quantity() -> int:
    with psycopg.connect(WORKLOAD_DSN) as conn:
        row = conn.execute(
            "SELECT quantity_on_hand FROM shop.inventory WHERE product_id = %s",
            (scenario.PRODUCT_ID,),
        ).fetchone()
    assert row is not None
    return int(row[0])


async def blocking_rows(connector: PostgresConnector) -> list[dict[str, Any]]:
    return (await connector.collect(Operation.BLOCKING_CHAINS, {})).rows


@pytest.fixture
def blocking_scenario(target: TargetConfig) -> Iterator[None]:
    """Runs the real scenario generator in a thread and always cleans it up."""
    scenario.stop.clear()
    scenario.require_demo_database()
    with psycopg.connect(WORKLOAD_DSN) as conn:
        row = conn.execute(
            "SELECT count(*) FROM pg_stat_activity "
            "WHERE application_name LIKE 'lemondba-demo:%' AND pid <> pg_backend_pid()"
        ).fetchone()
    if row and row[0]:
        pytest.fail(
            "Scenario A is already running against the demo database and would interfere. "
            "Stop it first: docker compose --profile scenarios rm -sf scenario-blocking"
        )
    thread = threading.Thread(target=scenario.blocking, args=(120,), daemon=True)
    thread.start()
    try:
        yield
    finally:
        scenario.stop.set()
        thread.join(timeout=30)
        assert not thread.is_alive(), "the scenario generator did not stop"


@pytest.fixture
async def demo_state(tmp_path: Path, target: TargetConfig) -> AsyncIterator[AppState]:
    settings = make_settings(
        tmp_path, demo_pg_host=PG_HOST, demo_pg_port=PG_PORT, demo_pg_database=PG_DATABASE
    )
    db = Database(settings.resolved_database_url)
    await db.create_all()
    state = build_state(settings, db=db, provider=MockProvider())
    await bootstrap_demo_target(state)
    yield state
    await state.engine.shutdown()
    await db.dispose()


async def wait_for_waiters(connector: PostgresConnector, count: int = 2) -> list[dict[str, Any]]:
    for _ in range(60):
        rows = await blocking_rows(connector)
        if len({r["blocked_pid"] for r in rows}) >= count:
            return rows
        await asyncio.sleep(0.5)
    raise AssertionError("the blocking scenario did not produce the expected lock waits")


def test_scenario_generator_refuses_a_database_without_the_demo_marker(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    not_the_demo = WORKLOAD_DSN.replace(f"dbname={PG_DATABASE}", "dbname=postgres")
    monkeypatch.setenv("LEMONDBA_DEMO_WORKLOAD_DSN", not_the_demo)
    with pytest.raises(SystemExit) as refused:
        scenario.require_demo_database()
    assert "refusing to run" in str(refused.value)


async def test_live_blocking_is_detected_investigated_and_reset(
    connector: PostgresConnector, demo_state: AppState, blocking_scenario: None
) -> None:
    quantity_before = inventory_quantity()

    # 1. Real lock waits appear in the diagnostic.
    rows = await wait_for_waiters(connector)
    # PostgreSQL also reports a waiter queued behind another waiter as blocked by it, so
    # the root blocker is the session that is not itself waiting.
    roots = [r for r in rows if r["blocking_pid_is_root"]]
    assert rows[0]["blocking_pid_is_root"], "root blockers are listed first"
    assert {r["blocking_application"] for r in roots} == {BLOCKER}
    # Either both wait directly on the blocker, or one queues behind the other.
    assert {r["blocked_application"] for r in rows} == WAITERS
    assert {r["blocking_state"] for r in roots} == {"idle in transaction"}
    assert {r["blocked_wait_event_type"] for r in rows} == {"Lock"}
    blocker_pid = roots[0]["blocking_pid"]
    blocked_pids = {r["blocked_pid"] for r in rows}

    # 2. Deterministic health snapshot flags it without any model.
    async with demo_state.db.sessions() as session:
        targets = await views.load_targets(session)
    [demo] = targets
    assert demo.is_demo and demo.last_status == "connected" and demo.read_only_enforced
    snapshot = await collect_health_snapshot(
        demo_state.executor, demo_state.db, dataclasses.replace(connector.target, id=demo.id)
    )
    assert snapshot.status in {"warning", "critical"}
    [finding] = [f for f in snapshot.rule_findings if f["rule_id"] == "pg.blocking_chain"]
    assert finding["facts"]["blocking_pid"] == blocker_pid
    assert set(finding["facts"]["blocked_pids"]) == blocked_pids
    assert snapshot.metrics["blocked_sessions"] == 2

    # 3. A full investigation produces an evidence-linked, verified conclusion.
    investigation_id = await demo_state.engine.create(demo.id, "Checkout is hanging. Why?")
    await demo_state.engine.start(investigation_id)
    async with demo_state.db.sessions() as session:
        detail = await views.investigation_detail(session, investigation_id)
    assert detail is not None
    assert detail.status == "completed", detail.error
    assert detail.determination == "root_cause_identified"
    assert detail.confidence == "well_supported"
    assert detail.inference_is_mock is True
    assert detail.root_cause is not None
    assert str(blocker_pid) in detail.root_cause["statement"]
    cited = {
        e.evidence_id: e
        for e in detail.evidence
        if e.evidence_id in detail.root_cause["evidence_ids"]
    }
    assert cited, "the root cause cites no stored evidence"
    for record in cited.values():
        assert record.integrity_ok
        assert record.provenance["source"] == "live_database"
        assert record.query_template_id == "pg.blocking_chains.v1"
        assert {r["blocking_pid"] for r in record.data if r["blocking_pid_is_root"]} == {
            blocker_pid
        }
    # Literals in captured statements were redacted before storage.
    blocked_queries = {row["blocked_query"] for record in cited.values() for row in record.data}
    assert all("42" not in q for q in blocked_queries), blocked_queries
    assert {e.engine for e in detail.evidence} == {"postgresql"}

    # 4. Reset: stopping the generator releases the locks and leaves the data unchanged.
    scenario.stop.set()
    for _ in range(40):
        if not await blocking_rows(connector):
            break
        await asyncio.sleep(0.5)
    assert await blocking_rows(connector) == []
    assert inventory_quantity() == quantity_before
