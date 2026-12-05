"""Inference provider interface.

The application depends on this interface, not on Lemonade's SDKs, so the provider can be
replaced without touching the investigation engine. LemonadeProvider is the production
implementation; MockProvider exists only for automated tests.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol


@dataclass
class ModelInfo:
    id: str
    recipe: str | None = None
    labels: list[str] = field(default_factory=list)
    downloaded: bool | None = None
    size_gb: float | None = None
    context_window: int | None = None
    cloud_provider: str | None = None
    checkpoint: str | None = None
    loaded: bool = False
    raw: dict[str, Any] = field(default_factory=dict)

    @property
    def tool_calling_label(self) -> bool:
        return "tool-calling" in self.labels


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: str  # raw JSON text exactly as the model produced it


@dataclass
class InferenceMetrics:
    """Measurements for one request. None always means "not available", never zero."""

    latency_ms: float
    time_to_first_token_ms: float | None = None
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    tokens_per_second: float | None = None
    # Where tokens_per_second came from: "server_timings" | "derived" | None
    tokens_per_second_source: str | None = None
    attempts: int = 1


@dataclass
class ChatResult:
    content: str
    tool_calls: list[ToolCall]
    finish_reason: str | None
    metrics: InferenceMetrics
    model: str


@dataclass
class RuntimeStatus:
    provider: str
    is_mock: bool
    endpoint: str
    reachable: bool
    error: str | None = None
    server_version: str | None = None
    loaded_models: list[str] = field(default_factory=list)
    # Hardware as reported by the inference server. None when the server does not report it.
    hardware: dict[str, Any] | None = None
    backends: dict[str, Any] | None = None
    cloud_providers_configured: list[str] = field(default_factory=list)


class InferenceProvider(Protocol):
    name: str
    is_mock: bool
    endpoint: str

    async def status(self) -> RuntimeStatus: ...

    async def list_models(self) -> list[ModelInfo]: ...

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
    ) -> ChatResult: ...

    async def aclose(self) -> None: ...
