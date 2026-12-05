"""Checks against a REAL Lemonade server with a real local model. No mocks.

    lemonade pull Qwen3-4B-Instruct-2507-GGUF          # or any tool-capable local model
    uv run pytest -m live_lemonade

Skipped when no server answers at LEMONDBA_LEMONADE_BASE_URL (default
http://localhost:13305/v1), unless LEMONDBA_REQUIRE_LEMONADE=1. The unit tests in
tests/unit/test_lemonade_provider.py only prove behaviour against documented response
shapes; this file is what proves compatibility with an installed Lemonade build.
"""

from __future__ import annotations

import json
import os
from collections.abc import AsyncIterator
from pathlib import Path

import pytest

import pg_env
from conftest import make_settings
from lemondba.api import views
from lemondba.api.state import bootstrap_demo_target, build_state
from lemondba.squeeze.lemonade import LemonadeProvider
from lemondba.squeeze.runtime import InferenceRuntime
from lemondba.store.db import Database

pytestmark = pytest.mark.live_lemonade

BASE_URL = os.environ.get("LEMONDBA_LEMONADE_BASE_URL", "http://localhost:13305/v1")
TOOL = {
    "type": "function",
    "function": {
        "name": "get_blocking_chains",
        "description": "List sessions that are blocked and the sessions blocking them.",
        "parameters": {
            "type": "object",
            "properties": {"limit": {"type": "integer", "minimum": 1, "maximum": 100}},
            "additionalProperties": False,
        },
    },
}


@pytest.fixture
async def provider() -> AsyncIterator[LemonadeProvider]:
    live = LemonadeProvider(BASE_URL, api_key=os.environ.get("LEMONDBA_LEMONADE_API_KEY"))
    status = await live.status()
    if not status.reachable:
        await live.aclose()
        message = f"no Lemonade server at {BASE_URL}: {status.error}"
        if os.environ.get("LEMONDBA_REQUIRE_LEMONADE") == "1":
            pytest.fail(message)
        pytest.skip(message)
    yield live
    await live.aclose()


@pytest.fixture
async def runtime(provider: LemonadeProvider, tmp_path: Path) -> AsyncIterator[InferenceRuntime]:
    settings = make_settings(
        tmp_path,
        inference_provider="lemonade",
        allow_mock_inference=False,
        lemonade_base_url=BASE_URL,
    )
    db = Database(settings.resolved_database_url)
    await db.create_all()
    yield InferenceRuntime(settings, provider, db)
    await db.dispose()


async def test_server_reports_status_and_models(provider: LemonadeProvider) -> None:
    status = await provider.status()
    assert status.reachable and not status.is_mock
    models = await provider.list_models()
    assert models, "the server lists no models; pull one with `lemonade pull <MODEL>`"
    assert all(m.id for m in models)


async def test_a_verified_local_tool_capable_model_resolves(runtime: InferenceRuntime) -> None:
    resolved = await runtime.resolve("investigation")
    assert resolved.verdict.verified_local, resolved.verdict.summary
    assert resolved.probe.ok, resolved.probe.detail
    assert resolved.context_window > 0


async def test_real_model_returns_a_parsable_tool_call(
    provider: LemonadeProvider, runtime: InferenceRuntime
) -> None:
    resolved = await runtime.resolve("investigation")
    result = await provider.chat(
        model=resolved.model.id,
        messages=[
            {"role": "system", "content": "You diagnose databases by calling tools."},
            {"role": "user", "content": "Checkout is hanging. Check for blocked sessions."},
        ],
        tools=[TOOL],
        max_tokens=256,
        purpose="collect",
    )
    assert [c.name for c in result.tool_calls] == ["get_blocking_chains"]
    assert isinstance(json.loads(result.tool_calls[0].arguments or "{}"), dict)
    assert result.metrics.latency_ms > 0


@pytest.mark.integration
async def test_investigation_runs_end_to_end_on_a_real_model(
    provider: LemonadeProvider, target: object, tmp_path: Path
) -> None:
    """Real database, real model. Asserts the pipeline's guarantees, not the model's skill."""
    settings = make_settings(
        tmp_path,
        inference_provider="lemonade",
        allow_mock_inference=False,
        lemonade_base_url=BASE_URL,
        demo_pg_host=pg_env.PG_HOST,
        demo_pg_port=pg_env.PG_PORT,
        demo_pg_database=pg_env.PG_DATABASE,
        investigation_max_seconds=600,
    )
    db = Database(settings.resolved_database_url)
    await db.create_all()
    state = build_state(settings, db=db, provider=provider)
    try:
        await bootstrap_demo_target(state)
        async with db.sessions() as session:
            [demo] = await views.load_targets(session)
        investigation_id = await state.engine.create(demo.id, "Is anything blocked right now?")
        await state.engine.start(investigation_id)
        async with db.sessions() as session:
            detail = await views.investigation_detail(session, investigation_id)
    finally:
        await state.engine.shutdown()
        await db.dispose()

    assert detail is not None
    assert detail.status == "completed", detail.error
    assert detail.inference_is_mock is False and detail.inference_model
    assert detail.determination in {"root_cause_identified", "insufficient_evidence"}, (
        detail.inference_note
    )
    assert detail.usage["llm_calls"] >= 3
    stored = {e.evidence_id for e in detail.evidence}
    if detail.determination == "root_cause_identified":
        # Whatever the model concluded, a presented root cause cites only stored evidence.
        assert detail.root_cause is not None
        assert set(detail.root_cause["evidence_ids"]) <= stored
