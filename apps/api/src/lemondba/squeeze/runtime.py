"""Inference runtime: model discovery, selection, local-execution policy, capability probe."""

from __future__ import annotations

import json
import logging
import time
from dataclasses import asdict, dataclass
from typing import Any

from sqlalchemy import select

from lemondba.config import Settings
from lemondba.core.errors import InferenceError, InferenceUnavailable
from lemondba.core.util import utcnow
from lemondba.squeeze.local_policy import LocalVerdict, assess_endpoint, assess_model
from lemondba.squeeze.provider import (
    InferenceMetrics,
    InferenceProvider,
    ModelInfo,
    RuntimeStatus,
)
from lemondba.store import models as orm
from lemondba.store.db import Database

log = logging.getLogger(__name__)

MODEL_ROLES = ("investigation", "routing", "analysis", "embedding")
# Deployment labels that mean "this is not a chat LLM".
_NON_CHAT_LABELS = {
    "embeddings",
    "embedding",
    "reranking",
    "transcription",
    "image",
    "tts",
    "audio-generation",
    "classification",
    "3d",
    "video",
}
_PROBE_TOOL = {
    "type": "function",
    "function": {
        "name": "report_ready",
        "description": "Report that tool calling works.",
        "parameters": {
            "type": "object",
            "properties": {"status": {"type": "string", "enum": ["ready"]}},
            "required": ["status"],
            "additionalProperties": False,
        },
    },
}


@dataclass
class ToolProbe:
    ok: bool
    detail: str
    latency_ms: float | None = None
    # True when the model was not loaded before the probe, so latency includes model load.
    cold_start: bool | None = None


@dataclass
class ResolvedModel:
    model: ModelInfo
    verdict: LocalVerdict
    probe: ToolProbe
    context_window: int
    context_window_source: str
    status: RuntimeStatus


class InferenceRuntime:
    def __init__(self, settings: Settings, provider: InferenceProvider, db: Database) -> None:
        self.settings = settings
        self.provider = provider
        self.db = db
        self._probes: dict[tuple[str, str | None], ToolProbe] = {}
        self._probe_times: dict[tuple[str, str | None], float] = {}
        self.last_metrics: dict[str, Any] | None = None

    # --- policy --------------------------------------------------------------

    def endpoint_verdict(self) -> LocalVerdict:
        if self.provider.is_mock:
            return LocalVerdict(True, ["in-process deterministic mock; no model is executed"])
        return assess_endpoint(self.provider.endpoint, self.settings.lemonade_allowed_hosts)

    def model_verdict(self, model: ModelInfo, status: RuntimeStatus) -> LocalVerdict:
        if self.provider.is_mock:
            return LocalVerdict(True, ["in-process deterministic mock; no model is executed"])
        return assess_model(model, status.cloud_providers_configured)

    # --- selection -----------------------------------------------------------

    async def selections(self) -> dict[str, str | None]:
        configured: dict[str, str | None] = {
            "investigation": self.settings.model_investigation,
            "routing": self.settings.model_routing,
            "analysis": self.settings.model_analysis,
            "embedding": self.settings.model_embedding,
        }
        async with self.db.sessions() as session:
            rows = (await session.execute(select(orm.ModelConfiguration))).scalars().all()
        for row in rows:
            configured[row.role] = row.model_id
        return configured

    async def select(self, role: str, model_id: str | None) -> None:
        if role not in MODEL_ROLES:
            raise ValueError(f"unknown model role '{role}'")
        async with self.db.sessions() as session:
            existing = await session.get(orm.ModelConfiguration, role)
            if model_id is None:
                if existing is not None:
                    await session.delete(existing)
            elif existing is None:
                session.add(orm.ModelConfiguration(role=role, model_id=model_id))
            else:
                existing.model_id = model_id
                existing.updated_at = utcnow()
            await session.commit()

    async def discover(self) -> tuple[RuntimeStatus, list[tuple[ModelInfo, LocalVerdict]]]:
        status = await self.provider.status()
        if not status.reachable:
            return status, []
        try:
            models = await self.provider.list_models()
        except InferenceError as exc:
            status.error = str(exc)
            return status, []
        for model in models:
            model.loaded = model.loaded or model.id in status.loaded_models
        return status, [(m, self.model_verdict(m, status)) for m in models]

    # --- resolution ----------------------------------------------------------

    async def resolve(self, role: str = "investigation") -> ResolvedModel:
        """Return a usable, policy-compliant, tool-capable model or explain why there is none."""
        settings = self.settings
        if self.provider.is_mock and not settings.allow_mock_inference:
            raise InferenceUnavailable(
                "mock_not_allowed",
                "the mock inference provider is disabled (LEMONDBA_ALLOW_MOCK_INFERENCE=false)",
            )
        status, discovered = await self.discover()
        if not status.reachable:
            raise InferenceUnavailable(
                "server_unreachable",
                f"inference server at {self.provider.endpoint} is not reachable: {status.error}",
            )
        if settings.strict_local:
            endpoint = self.endpoint_verdict()
            if not endpoint.verified_local:
                raise InferenceUnavailable("endpoint_not_local", endpoint.summary)

        chat_models = [
            (m, v) for m, v in discovered if not (_NON_CHAT_LABELS & {x.lower() for x in m.labels})
        ]
        if not chat_models:
            raise InferenceUnavailable(
                "no_models",
                "the inference server reports no downloaded chat models; pull one first "
                "(for example `lemonade pull Qwen3-4B-Instruct-2507-GGUF`)",
            )

        wanted = (await self.selections()).get(role) or (await self.selections()).get(
            "investigation"
        )
        if wanted:
            match = next(((m, v) for m, v in chat_models if m.id == wanted), None)
            if match is None:
                raise InferenceUnavailable(
                    "model_not_found",
                    f"selected model '{wanted}' is not available on the inference server",
                )
            candidates = [match]
        else:
            candidates = sorted(chat_models, key=lambda mv: _preference(mv[0], mv[1]))[:3]

        refusals: list[str] = []
        for model, verdict in candidates:
            if settings.strict_local and not verdict.verified_local:
                refusals.append(f"{model.id}: refused in strict local mode ({verdict.summary})")
                continue
            probe = await self.probe_tool_calling(model, status)
            if not probe.ok:
                refusals.append(f"{model.id}: tool calling check failed ({probe.detail})")
                continue
            window, source = await self._context_window(model)
            return ResolvedModel(model, verdict, probe, window, source, status)
        code = (
            "model_not_local"
            if any("strict local" in r for r in refusals)
            else "tool_calling_unavailable"
        )
        raise InferenceUnavailable(code, "no usable model: " + " | ".join(refusals))

    async def _context_window(self, model: ModelInfo) -> tuple[int, str]:
        """The context the model is loaded with, as the server reports it.

        The server reports it only for a loaded model. The tool-calling check loads the
        model, so when discovery ran before that, ask once more.
        """
        if not model.context_window:
            try:
                fresh = await self.provider.list_models()
            except InferenceError:
                fresh = []
            model.context_window = next((m.context_window for m in fresh if m.id == model.id), None)
        if model.context_window:
            return model.context_window, "server_reported"
        return self.settings.context_window_fallback, "configured_fallback"

    async def probe_tool_calling(self, model: ModelInfo, status: RuntimeStatus) -> ToolProbe:
        """Ask the model to make one trivial tool call. Cached per model and server version."""
        key = (model.id, status.server_version)
        cached = self._probes.get(key)
        # Successes are kept; failures are retried after two minutes (a model may have
        # been loading), but not on every status poll.
        if cached is not None and (
            cached.ok or time.monotonic() - self._probe_times.get(key, 0.0) < 120
        ):
            return cached
        self._probe_times[key] = time.monotonic()
        was_loaded = model.id in status.loaded_models
        try:
            result = await self.provider.chat(
                model=model.id,
                messages=[
                    {"role": "system", "content": "You are a connectivity check."},
                    {"role": "user", "content": "Call the report_ready tool with status ready."},
                ],
                tools=[_PROBE_TOOL],
                tool_choice="required",
                max_tokens=128,
                purpose="probe",
            )
        except InferenceError as exc:
            self._probes[key] = ToolProbe(False, str(exc))
            return self._probes[key]
        valid = False
        for call in result.tool_calls:
            if call.name != "report_ready":
                continue
            try:
                valid = isinstance(json.loads(call.arguments or "{}"), dict)
            except json.JSONDecodeError:
                valid = False
        probe = ToolProbe(
            ok=valid,
            detail="model returned a well-formed tool call"
            if valid
            else "model did not return a well-formed call to the offered tool",
            latency_ms=result.metrics.latency_ms,
            cold_start=None if self.provider.is_mock else not was_loaded,
        )
        self._probes[key] = probe
        self.record_metrics("probe", model.id, result.metrics)
        return probe

    def record_metrics(self, purpose: str, model_id: str, metrics: InferenceMetrics) -> None:
        self.last_metrics = {
            "purpose": purpose,
            "model": model_id,
            "recorded_at": utcnow().isoformat(),
            **asdict(metrics),
        }


def _preference(model: ModelInfo, verdict: LocalVerdict) -> tuple[int, int, int, float]:
    """Auto-selection order: verified local, already loaded, labelled tool-calling, then the
    smallest model of at least 1.5 GB (very small models rarely call tools reliably)."""
    size = model.size_gb if model.size_gb is not None else 1e6
    return (
        0 if verdict.verified_local else 1,
        0 if model.loaded else 1,
        0 if model.tool_calling_label else 1,
        size if size >= 1.5 else size + 1e3,
    )
