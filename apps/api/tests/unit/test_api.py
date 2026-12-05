from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from typing import Any

import httpx2 as httpx
import pytest

from conftest import Harness, HarnessFactory
from lemondba.api.app import create_app

Client = httpx.AsyncClient
ClientFactory = Callable[..., Awaitable[tuple[Client, Harness]]]
OPENAPI_DOC = Path(__file__).resolve().parents[4] / "docs" / "api" / "openapi.json"


@pytest.fixture
async def make_client(make_harness: HarnessFactory) -> AsyncIterator[ClientFactory]:
    clients: list[Client] = []

    async def factory(*args: Any, **kwargs: Any) -> tuple[Client, Harness]:
        harness = await make_harness(*args, **kwargs)
        app = create_app(state=harness.state)
        app.state.lemondba = harness.state
        client = Client(transport=httpx.ASGITransport(app=app), base_url="http://test")
        clients.append(client)
        return client, harness

    yield factory
    for client in clients:
        await client.aclose()


async def wait_until_finished(client: Client, investigation_id: str) -> dict[str, Any]:
    for _ in range(200):
        detail = (await client.get(f"/api/v1/investigations/{investigation_id}")).json()
        if detail["status"] not in {"created", "running"}:
            return detail
        await asyncio.sleep(0.02)
    raise AssertionError("investigation did not finish")


TARGET = {
    "name": "orders-db",
    "engine": "postgresql",
    "host": "db.internal",
    "port": 5432,
    "database": "orders",
    "username": "monitor",
    "secret_ref": "LEMONDBA_SECRET_ORDERS",
}


async def test_system_endpoints(make_client: ClientFactory) -> None:
    client, _ = await make_client()
    assert (await client.get("/api/v1/health")).json()["status"] == "ok"
    ready = (await client.get("/api/v1/ready")).json()
    assert ready == {
        "ready": True,
        "database": "ok",
        "inference": "available",
        "inference_detail": None,
    }
    assert (await client.get("/api/v1/engines")).json() == ["postgresql"]

    tools = (await client.get("/api/v1/tools")).json()
    assert len(tools) == 11
    assert all(t["name"].startswith("get_") for t in tools)

    runtime = (await client.get("/api/v1/runtime")).json()
    assert runtime["is_mock"] is True and runtime["provider"] == "mock"
    assert runtime["strict_local"] is True
    assert runtime["hardware"] is None  # the mock reports no hardware; none is invented
    assert runtime["active_model"] == "mock-deterministic"


async def test_no_endpoint_accepts_sql_or_executes_changes() -> None:
    spec = create_app().openapi()
    for path, operations in spec["paths"].items():
        assert not any(word in path for word in ("sql", "execute", "query", "shell")), path
        for operation in operations.values():
            body = json.dumps(operation.get("requestBody", {}))
            assert '"sql"' not in body
    schemas = spec["components"]["schemas"]
    assert "password" not in json.dumps(schemas["TargetIn"]).lower().replace(
        "passwords are never", ""
    )
    assert schemas["RecommendationOut"]["properties"]["executed"]["const"] is False


async def test_published_openapi_document_matches_the_application() -> None:
    published = json.loads(OPENAPI_DOC.read_text(encoding="utf-8"))
    assert published == create_app().openapi(), (
        "docs/api/openapi.json is stale; regenerate it with "
        "`uv run --project apps/api python scripts/export_openapi.py`"
    )


async def test_target_lifecycle_never_handles_a_password(make_client: ClientFactory) -> None:
    client, _ = await make_client()

    for bad in (
        {**TARGET, "password": "hunter2"},
        {**TARGET, "secret_ref": "AWS_SECRET_ACCESS_KEY"},
        {**TARGET, "engine": "oracle"},
        {**TARGET, "host": "db.internal; rm -rf /"},
        {**TARGET, "port": 0},
    ):
        response = await client.post("/api/v1/targets", json=bad)
        assert response.status_code == 422, bad

    created = await client.post("/api/v1/targets", json=TARGET)
    assert created.status_code == 201
    body = created.json()
    assert body["last_status"] == "connected"
    assert body["read_only_enforced"] is True
    assert body["secret_ref"] == "LEMONDBA_SECRET_ORDERS"
    assert body["secret_available"] is False
    assert len(body["capabilities"]) == 11
    assert "password" not in json.dumps(body).lower()

    assert (await client.post("/api/v1/targets", json=TARGET)).status_code == 409
    assert len((await client.get("/api/v1/targets")).json()) == 2
    assert (await client.delete(f"/api/v1/targets/{body['id']}")).status_code == 204
    assert (await client.get(f"/api/v1/targets/{body['id']}")).status_code == 404
    actions = [e["action"] for e in (await client.get("/api/v1/audit")).json()]
    assert actions[:2] == ["target.deleted", "target.created"]


async def test_diagnostics_endpoint_runs_only_registered_tools(make_client: ClientFactory) -> None:
    client, harness = await make_client()
    base = f"/api/v1/targets/{harness.target_id}/diagnostics"

    ok = await client.post(f"{base}/get_blocking_chains", json={"parameters": {"limit": 5}})
    assert ok.status_code == 200
    evidence = ok.json()
    assert evidence["row_count"] == 1 and evidence["integrity_ok"] is True
    assert evidence["provenance"]["requested_by"] == "operator"
    fetched = await client.get(f"/api/v1/evidence/{evidence['evidence_id']}")
    assert fetched.json()["content_hash"] == evidence["content_hash"]

    unknown = await client.post(f"{base}/execute_sql", json={"parameters": {"sql": "SELECT 1"}})
    assert unknown.status_code == 404
    assert unknown.json()["detail"]["code"] == "unknown_tool"
    invalid = await client.post(
        f"{base}/get_active_sessions", json={"parameters": {"sql": "SELECT 1"}}
    )
    assert invalid.status_code == 422
    assert invalid.json()["detail"]["code"] == "invalid_parameters"
    missing = await client.post("/api/v1/targets/tgt_nope/diagnostics/get_lock_waits", json={})
    assert missing.status_code == 404


async def test_health_snapshot_feeds_the_command_center(make_client: ClientFactory) -> None:
    client, harness = await make_client()
    before = (await client.get("/api/v1/overview")).json()
    assert before["blocked_sessions_total"] is None  # nothing collected yet: unknown, not zero
    assert before["targets"][0]["health"] is None

    snapshot = (await client.post(f"/api/v1/targets/{harness.target_id}/health")).json()
    assert snapshot["status"] == "critical"
    assert snapshot["rule_findings"][0]["rule_id"] == "pg.blocking_chain"
    assert len(snapshot["evidence_ids"]) == 2

    overview = (await client.get("/api/v1/overview")).json()
    assert overview["blocked_sessions_total"] == 1
    assert overview["critical_findings"][0]["target_name"] == "fake-db"
    assert overview["runtime"]["is_mock"] is True


async def test_investigation_lifecycle_over_http(make_client: ClientFactory) -> None:
    client, harness = await make_client()
    assert (
        await client.post("/api/v1/investigations", json={"target_id": "tgt_x", "question": "why?"})
    ).status_code == 404

    started = await client.post(
        "/api/v1/investigations",
        json={"target_id": harness.target_id, "question": "What is blocking checkout?"},
    )
    assert started.status_code == 202
    investigation_id = started.json()["id"]
    detail = await wait_until_finished(client, investigation_id)

    assert detail["status"] == "completed"
    assert detail["determination"] == "root_cause_identified"
    assert detail["inference_is_mock"] is True
    cited = detail["root_cause"]["evidence_ids"]
    assert cited and set(cited) <= {e["evidence_id"] for e in detail["evidence"]}

    timeline = (await client.get(f"/api/v1/investigations/{investigation_id}/timeline")).json()
    assert [e["seq"] for e in timeline] == sorted(e["seq"] for e in timeline)
    assert timeline[-1]["payload"]["status"] == "completed"
    later = await client.get(
        f"/api/v1/investigations/{investigation_id}/timeline", params={"after": timeline[-2]["seq"]}
    )
    assert len(later.json()) == 1

    stream = await client.get(f"/api/v1/investigations/{investigation_id}/events")
    assert stream.headers["content-type"].startswith("text/event-stream")
    frames = [f for f in stream.text.split("\n\n") if f.startswith("id: ")]
    assert len(frames) == len(timeline)
    assert stream.text.rstrip().endswith("event: end\ndata: {}")

    report = await client.get(
        f"/api/v1/investigations/{investigation_id}/report", params={"format": "markdown"}
    )
    assert report.headers["content-type"].startswith("text/markdown")
    assert "MOCK INFERENCE" in report.text
    assert "LemonDBA did not execute any of them" in report.text
    assert cited[0] in report.text

    listed = (await client.get("/api/v1/investigations")).json()
    assert listed[0]["id"] == investigation_id and listed[0]["target_name"] == "fake-db"
    runs = (await client.get("/api/v1/benchmarks/runs")).json()
    assert runs[0]["investigation_id"] == investigation_id and runs[0]["is_mock"] is True


async def test_approval_is_recorded_and_executes_nothing(make_client: ClientFactory) -> None:
    client, harness = await make_client()
    detail = await harness.investigate()
    recommendation = detail.recommendations[0]
    calls_before = list(harness.scenario.calls)

    response = await client.post(
        f"/api/v1/recommendations/{recommendation.id}/approvals",
        json={"decision": "approved", "decided_by": "dba-on-call", "note": "ok in window"},
    )
    assert response.status_code == 201
    assert response.json()["decision"] == "approved"

    after = (await client.get(f"/api/v1/investigations/{detail.id}")).json()
    stored = next(r for r in after["recommendations"] if r["id"] == recommendation.id)
    assert stored["approvals"][0]["decided_by"] == "dba-on-call"
    assert stored["executed"] is False
    # Approving touched nothing on the monitored database.
    assert harness.scenario.calls == calls_before
    audit = (await client.get("/api/v1/audit")).json()
    assert audit[0]["action"] == "recommendation.approved" and audit[0]["actor"] == "dba-on-call"
    missing = await client.post(
        "/api/v1/recommendations/rec_nope/approvals",
        json={"decision": "rejected", "decided_by": "x"},
    )
    assert missing.status_code == 404


async def test_model_selection_respects_strict_local_mode(make_client: ClientFactory) -> None:
    client, _ = await make_client()
    models = (await client.get("/api/v1/models")).json()
    assert [m["id"] for m in models] == ["mock-deterministic"]
    chosen = await client.put(
        "/api/v1/models/selection", json={"role": "investigation", "model_id": "mock-deterministic"}
    )
    assert chosen.json()["investigation"] == "mock-deterministic"
    absent = await client.put(
        "/api/v1/models/selection", json={"role": "investigation", "model_id": "gpt-cloud"}
    )
    assert absent.status_code == 404
    cleared = await client.put("/api/v1/models/selection", json={"role": "investigation"})
    assert cleared.json()["investigation"] is None
