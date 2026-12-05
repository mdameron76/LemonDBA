"""Contract tests for LemonadeProvider against a stubbed HTTP transport.

The stub responses follow the shapes documented at https://lemonade-server.ai/docs/api/.
They prove the provider's parsing, streaming assembly, retry and error handling. They do
NOT prove compatibility with a particular Lemonade build: tests/integration/
test_live_lemonade.py does that against a real server.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import httpx2 as httpx
import pytest

from lemondba.core.errors import InferenceError
from lemondba.squeeze.lemonade import LemonadeProvider

HEALTH = {
    "status": "ok",
    "version": "2026.51.0",
    "all_models_loaded": [{"model_name": "Qwen3-4B-GGUF", "recipe": "llamacpp"}],
}
SYSTEM_INFO = {
    "OS Version": "Windows 11",
    "Processor": "AMD Ryzen AI 9 HX 370",
    "Physical Memory": "32 GB",
    "devices": {"cpu": {"available": True}, "amd_npu": {"available": True}},
    "recipes": {"llamacpp": {"backends": [{"name": "vulkan", "state": "installed"}]}},
    "cloud": {"providers": [{"name": "fireworks", "env_var_set": False}]},
}
MODELS = {
    "object": "list",
    "data": [
        {
            "id": "Qwen3-4B-GGUF",
            "object": "model",
            "owned_by": "lemonade",
            "recipe": "llamacpp",
            "checkpoint": "unsloth/Qwen3-4B-GGUF:Q4_K_M",
            "labels": ["chat", "tool-calling", "reasoning"],
            "downloaded": True,
            "size": 2.6,
            # As Lemonade 2026.50.5 reports a loaded model: the context it is loaded with,
            # and the far larger context the model could support.
            "context_length": 4096,
            "max_context_window": 262144,
        },
        {
            "id": "fireworks.big",
            "recipe": "cloud",
            "cloud_provider": "fireworks",
            "labels": ["chat"],
        },
    ],
}


def sse(*chunks: dict[str, Any]) -> httpx.Response:
    body = "".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n"
    return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body)


def chunk(
    delta: dict[str, Any] | None = None, finish: str | None = None, **extra: Any
) -> dict[str, Any]:
    choices = (
        []
        if delta is None and finish is None
        else [{"index": 0, "delta": delta or {}, "finish_reason": finish}]
    )
    return {
        "id": "c1",
        "object": "chat.completion.chunk",
        "created": 1,
        "model": "Qwen3-4B-GGUF",
        "choices": choices,
        **extra,
    }


def provider(handler: Callable[[httpx.Request], httpx.Response], **kwargs: Any) -> LemonadeProvider:
    return LemonadeProvider(
        "http://localhost:13305/v1", transport=httpx.MockTransport(handler), **kwargs
    )


async def test_status_and_hardware_come_from_the_server() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/health":
            return httpx.Response(200, json=HEALTH)
        if request.url.path == "/v1/system-info":
            return httpx.Response(200, json=SYSTEM_INFO)
        return httpx.Response(404)

    status = await provider(handler).status()
    assert status.reachable and status.server_version == "2026.51.0"
    assert status.loaded_models == ["Qwen3-4B-GGUF"]
    assert status.hardware is not None
    assert status.hardware["processor"] == "AMD Ryzen AI 9 HX 370"
    assert status.cloud_providers_configured == ["fireworks"]


async def test_hardware_is_none_when_the_server_does_not_report_it() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/health":
            return httpx.Response(200, json={"status": "ok"})
        return httpx.Response(404)

    status = await provider(handler).status()
    assert status.reachable
    assert status.hardware is None and status.backends is None


async def test_unreachable_server_is_reported_not_raised() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    status = await provider(handler).status()
    assert not status.reachable
    assert "ConnectError" in (status.error or "")


async def test_model_discovery_keeps_server_metadata() -> None:
    models = await provider(lambda r: httpx.Response(200, json=MODELS)).list_models()
    local, cloud = models
    assert local.id == "Qwen3-4B-GGUF" and local.recipe == "llamacpp"
    assert local.tool_calling_label and local.downloaded is True
    assert local.context_window == 4096 and local.size_gb == 2.6
    assert cloud.cloud_provider == "fireworks" and cloud.downloaded is None


async def test_context_window_is_unknown_until_the_model_is_loaded() -> None:
    """An unloaded model reports only what it could support; that is not a usable limit."""
    unloaded = {"data": [{"id": "m", "recipe": "llamacpp", "max_context_window": 262144}]}
    (model,) = await provider(lambda r: httpx.Response(200, json=unloaded)).list_models()
    assert model.context_window is None


async def test_api_key_is_sent_as_bearer_token() -> None:
    seen: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers.get("authorization"))
        return httpx.Response(200, json=MODELS)

    await provider(handler, api_key="k-123").list_models()
    assert seen == ["Bearer k-123"]


async def test_streamed_tool_call_is_assembled_with_metrics() -> None:
    requests: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return sse(
            chunk(
                {
                    "role": "assistant",
                    "content": None,
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": "call_a",
                            "type": "function",
                            "function": {"name": "get_blocking_chains", "arguments": ""},
                        }
                    ],
                }
            ),
            chunk({"tool_calls": [{"index": 0, "function": {"arguments": '{"lim'}}]}),
            chunk({"tool_calls": [{"index": 0, "function": {"arguments": 'it": 5}'}}]}),
            chunk({}, "tool_calls", timings={"predicted_per_second": 41.5, "predicted_n": 12}),
            chunk(usage={"prompt_tokens": 300, "completion_tokens": 12, "total_tokens": 312}),
        )

    result = await provider(handler).chat(
        model="Qwen3-4B-GGUF",
        messages=[{"role": "user", "content": "hi"}],
        tools=[{"type": "function", "function": {"name": "get_blocking_chains", "parameters": {}}}],
        json_mode=True,
    )
    [call] = result.tool_calls
    assert (call.id, call.name, json.loads(call.arguments)) == (
        "call_a",
        "get_blocking_chains",
        {"limit": 5},
    )
    assert result.finish_reason == "tool_calls"
    assert result.metrics.prompt_tokens == 300 and result.metrics.completion_tokens == 12
    assert result.metrics.tokens_per_second == 41.5
    assert result.metrics.tokens_per_second_source == "server_timings"
    assert result.metrics.time_to_first_token_ms is not None
    sent = requests[0]
    assert sent["stream"] is True and sent["tool_choice"] == "auto"
    assert sent["stream_options"] == {"include_usage": True}
    assert sent["response_format"] == {"type": "json_object"}
    assert sent["enable_thinking"] is False


async def test_missing_usage_is_reported_as_unavailable_not_invented() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return sse(
            chunk({"content": "<think>hmm</think>All "}), chunk({"content": "clear."}, "stop")
        )

    result = await provider(handler).chat(model="m", messages=[{"role": "user", "content": "x"}])
    assert result.content == "All clear."
    assert result.metrics.prompt_tokens is None
    assert result.metrics.completion_tokens is None
    assert result.metrics.tokens_per_second is None


async def test_server_errors_are_retried_a_bounded_number_of_times() -> None:
    attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts < 3:
            return httpx.Response(503, json={"error": "model loading"})
        return sse(chunk({"content": "ok"}, "stop"))

    result = await provider(handler, max_retries=2).chat(
        model="m", messages=[{"role": "user", "content": "x"}]
    )
    assert result.content == "ok" and result.metrics.attempts == 3

    attempts = -100  # always failing
    with pytest.raises(InferenceError, match="failed after 2 attempts"):
        await provider(handler, max_retries=1).chat(
            model="m", messages=[{"role": "user", "content": "x"}]
        )


async def test_rejected_optional_parameters_fall_back_to_a_plain_request() -> None:
    bodies: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        bodies.append(body)
        if "response_format" in body or "enable_thinking" in body:
            return httpx.Response(400, json={"error": {"message": "unknown parameter"}})
        return sse(chunk({"content": "{}"}, "stop"))

    result = await provider(handler).chat(
        model="m", messages=[{"role": "user", "content": "x"}], json_mode=True
    )
    assert result.content == "{}"
    assert len(bodies) == 2 and "stream_options" not in bodies[1]


async def test_client_errors_are_not_retried() -> None:
    attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        return httpx.Response(404, json={"error": {"message": "model not found"}})

    with pytest.raises(InferenceError, match="NotFoundError"):
        await provider(handler).chat(model="nope", messages=[{"role": "user", "content": "x"}])
    assert attempts == 1
