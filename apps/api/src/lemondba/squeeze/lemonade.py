"""AMD Lemonade inference provider.

Talks to a Lemonade server through its OpenAI-compatible API (chat completions, with
streaming and tool calling) and its Lemonade-specific endpoints (health, models,
system-info). Endpoint paths follow https://lemonade-server.ai/docs/api/ as verified on
2026-12-05; the default base URL is http://localhost:13305/v1.

Every request is streamed so time-to-first-token can be measured directly. Measurements
that the server does not provide are reported as None, never estimated silently.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
import time
from typing import Any

import httpx2 as httpx
import openai
from openai import AsyncOpenAI

from lemondba.core.errors import InferenceError
from lemondba.squeeze.provider import (
    ChatResult,
    InferenceMetrics,
    ModelInfo,
    RuntimeStatus,
    ToolCall,
)

log = logging.getLogger(__name__)

_THINK_BLOCK = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_RETRYABLE = (
    openai.APIConnectionError,
    openai.APITimeoutError,
    openai.InternalServerError,
    openai.RateLimitError,
)


class LemonadeProvider:
    name = "lemonade"
    is_mock = False

    def __init__(
        self,
        base_url: str,
        *,
        api_key: str | None = None,
        timeout_seconds: float = 180.0,
        max_retries: int = 2,
        disable_thinking: bool = True,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.endpoint = base_url.rstrip("/")
        self._max_retries = max_retries
        self._disable_thinking = disable_thinking
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        self._http = httpx.AsyncClient(
            base_url=self.endpoint + "/",
            timeout=httpx.Timeout(10.0, connect=3.0),
            headers=headers,
            transport=transport,
        )
        self._openai = AsyncOpenAI(
            base_url=self.endpoint,
            # Lemonade ignores the key unless LEMONADE_API_KEY is set on the server.
            api_key=api_key or "lemonade",
            max_retries=0,  # retries are controlled here, not by the SDK
            http_client=httpx.AsyncClient(
                transport=transport, timeout=httpx.Timeout(timeout_seconds, connect=5.0)
            ),
        )

    async def aclose(self) -> None:
        await self._http.aclose()
        await self._openai.close()

    # --- server metadata ----------------------------------------------------

    async def _get_json(self, path: str, **params: Any) -> Any:
        response = await self._http.get(path, params=params or None)
        response.raise_for_status()
        return response.json()

    async def status(self) -> RuntimeStatus:
        status = RuntimeStatus(
            provider=self.name, is_mock=False, endpoint=self.endpoint, reachable=False
        )
        try:
            health = await self._get_json("health")
        except (httpx.HTTPError, ValueError) as exc:
            status.error = f"{type(exc).__name__}: {exc}"[:300]
            return status
        if not isinstance(health, dict):
            status.error = "unexpected response from /health"
            return status
        status.reachable = True
        status.server_version = _text(health.get("version"))
        loaded = [
            str(m["model_name"])
            for m in health.get("all_models_loaded") or []
            if isinstance(m, dict) and m.get("model_name")
        ]
        if not loaded and isinstance(health.get("model_loaded"), str):
            loaded = [health["model_loaded"]]
        status.loaded_models = loaded
        try:
            info = await self._get_json("system-info")
        except (httpx.HTTPError, ValueError):
            return status  # hardware stays None: "not reported", not "nothing there"
        if isinstance(info, dict):
            status.hardware = {
                "os_version": info.get("OS Version"),
                "processor": info.get("Processor"),
                "physical_memory": info.get("Physical Memory"),
                "devices": info.get("devices"),
            }
            recipes = info.get("recipes")
            status.backends = recipes if isinstance(recipes, dict) else None
            status.cloud_providers_configured = _cloud_providers(info.get("cloud"))
        return status

    async def list_models(self) -> list[ModelInfo]:
        try:
            body = await self._get_json("models")
        except (httpx.HTTPError, ValueError) as exc:
            raise InferenceError(f"could not list models: {type(exc).__name__}: {exc}") from None
        items = body.get("data") if isinstance(body, dict) else body
        models: list[ModelInfo] = []
        for item in items or []:
            if not isinstance(item, dict) or not item.get("id"):
                continue
            size = item.get("size")
            # context_length is the context the model is loaded with right now. It is absent
            # until the model is loaded. max_context_window is what the model could support,
            # not what the server will accept, so it must not be used for prompt budgeting.
            context = item.get("context_length")
            models.append(
                ModelInfo(
                    id=str(item["id"]),
                    recipe=_text(item.get("recipe")),
                    labels=[str(label) for label in item.get("labels") or []],
                    downloaded=item.get("downloaded")
                    if isinstance(item.get("downloaded"), bool)
                    else None,
                    size_gb=float(size) if isinstance(size, (int, float)) else None,
                    context_window=int(context) if isinstance(context, (int, float)) else None,
                    cloud_provider=_text(item.get("cloud_provider")),
                    checkpoint=_text(item.get("checkpoint")),
                    raw=item,
                )
            )
        return models

    # --- inference -----------------------------------------------------------

    async def chat(
        self,
        *,
        model: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        tool_choice: str | None = None,
        json_mode: bool = False,
        max_tokens: int | None = None,
        temperature: float = 0.0,
        purpose: str = "chat",
    ) -> ChatResult:
        payload: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "temperature": temperature,
            "stream": True,
        }
        if max_tokens:
            payload["max_tokens"] = max_tokens
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = tool_choice or "auto"
        extras: dict[str, Any] = {"stream_options": {"include_usage": True}}
        if json_mode:
            extras["response_format"] = {"type": "json_object"}
        if self._disable_thinking:
            extras["extra_body"] = {"enable_thinking": False}

        attempt = 0
        use_extras = True
        while True:
            attempt += 1
            try:
                result = await self._stream_once({**payload, **(extras if use_extras else {})})
                result.metrics.attempts = attempt
                return result
            except openai.BadRequestError as exc:
                if use_extras:
                    # An optional parameter was rejected; retry once with the plain request.
                    log.warning("lemonade rejected optional parameters; retrying without them")
                    use_extras = False
                    attempt -= 1
                    continue
                raise InferenceError(f"{purpose}: request rejected: {_describe(exc)}") from None
            except _RETRYABLE as exc:
                if attempt > self._max_retries:
                    raise InferenceError(
                        f"{purpose}: failed after {attempt} attempts: {_describe(exc)}"
                    ) from None
                await asyncio.sleep(min(0.5 * 2 ** (attempt - 1), 4.0))
            except openai.APIError as exc:
                raise InferenceError(f"{purpose}: {_describe(exc)}") from None

    async def _stream_once(self, payload: dict[str, Any]) -> ChatResult:
        started = time.perf_counter()
        first_token_at: float | None = None
        content: list[str] = []
        calls: dict[int, dict[str, str]] = {}
        finish_reason: str | None = None
        usage: Any = None
        timings: dict[str, Any] | None = None

        stream = await self._openai.chat.completions.create(**payload)
        try:
            async for chunk in stream:
                extra = chunk.model_extra or {}
                if isinstance(extra.get("timings"), dict):
                    timings = extra["timings"]
                if chunk.usage is not None:
                    usage = chunk.usage
                if not chunk.choices:
                    continue
                choice = chunk.choices[0]
                delta = choice.delta
                reasoning = (delta.model_extra or {}).get("reasoning_content") if delta else None
                if delta and (delta.content or delta.tool_calls or reasoning):
                    first_token_at = first_token_at or time.perf_counter()
                if delta and delta.content:
                    content.append(delta.content)
                for call in (delta.tool_calls if delta else None) or []:
                    slot = calls.setdefault(call.index, {"id": "", "name": "", "arguments": ""})
                    if call.id:
                        slot["id"] = call.id
                    if call.function:
                        slot["name"] += call.function.name or ""
                        slot["arguments"] += call.function.arguments or ""
                if choice.finish_reason:
                    finish_reason = choice.finish_reason
        finally:
            # Closing the stream drops the connection, which aborts generation server-side.
            with contextlib.suppress(Exception):
                await stream.close()

        ended = time.perf_counter()
        latency_ms = (ended - started) * 1000
        ttft_ms = (first_token_at - started) * 1000 if first_token_at else None
        prompt_tokens = getattr(usage, "prompt_tokens", None)
        completion_tokens = getattr(usage, "completion_tokens", None)
        if timings:
            prompt_tokens = prompt_tokens if prompt_tokens is not None else timings.get("prompt_n")
            if completion_tokens is None:
                completion_tokens = timings.get("predicted_n")
        tps: float | None = None
        tps_source: str | None = None
        if timings and isinstance(timings.get("predicted_per_second"), (int, float)):
            tps, tps_source = float(timings["predicted_per_second"]), "server_timings"
        elif completion_tokens and ttft_ms is not None and latency_ms - ttft_ms > 1:
            tps = completion_tokens / ((latency_ms - ttft_ms) / 1000)
            tps_source = "derived"

        tool_calls = [
            ToolCall(
                id=slot["id"] or f"call_{index}", name=slot["name"], arguments=slot["arguments"]
            )
            for index, slot in sorted(calls.items())
            if slot["name"]
        ]
        return ChatResult(
            content=_THINK_BLOCK.sub("", "".join(content)).strip(),
            tool_calls=tool_calls,
            finish_reason=finish_reason,
            model=str(payload["model"]),
            metrics=InferenceMetrics(
                latency_ms=round(latency_ms, 1),
                time_to_first_token_ms=round(ttft_ms, 1) if ttft_ms is not None else None,
                prompt_tokens=int(prompt_tokens) if prompt_tokens is not None else None,
                completion_tokens=int(completion_tokens) if completion_tokens is not None else None,
                tokens_per_second=round(tps, 2) if tps is not None else None,
                tokens_per_second_source=tps_source,
            ),
        )


def _text(value: Any) -> str | None:
    return str(value) if value not in (None, "") else None


def _describe(exc: Exception) -> str:
    return f"{type(exc).__name__}: {' '.join(str(exc).split())}"[:400]


def _cloud_providers(cloud: Any) -> list[str]:
    """Names of cloud providers the server has configured, whatever shape it reports."""
    if not isinstance(cloud, dict):
        return []
    providers = cloud.get("providers")
    if isinstance(providers, dict):
        return sorted(str(name) for name in providers)
    names: list[str] = []
    for item in providers or []:
        if isinstance(item, str):
            names.append(item)
        elif isinstance(item, dict):
            name = item.get("name") or item.get("provider") or item.get("id")
            if name:
                names.append(str(name))
    return sorted(names)
