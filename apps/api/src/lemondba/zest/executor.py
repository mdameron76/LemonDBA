"""Tool execution: policy check, bounded execution, evidence, audit.

This is the single choke point between any caller and a monitored database.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from lemondba.core.errors import (
    CapabilityError,
    ConnectorError,
    DiagnosticTimeout,
    PolicyDenied,
    SecretResolutionError,
)
from lemondba.core.util import new_id, utcnow
from lemondba.peel.base import (
    CapabilityStatus,
    ConnectionInfo,
    Connector,
    ConnectorLimits,
    Operation,
    TargetConfig,
)
from lemondba.peel.registry import build_connector
from lemondba.pulp.evidence import EvidenceError, EvidenceRecord, build_evidence, evidence_to_row
from lemondba.security.policy import PolicyEngine, ToolBudget
from lemondba.store import models
from lemondba.store.db import Database

log = logging.getLogger(__name__)

ConnectorFactory = Callable[[TargetConfig, ConnectorLimits], Connector]


@dataclass
class InvocationContext:
    target: TargetConfig
    requested_by: str
    investigation_id: str | None = None
    budget: ToolBudget | None = None


@dataclass
class TargetProfile:
    info: ConnectionInfo
    capabilities: dict[Operation, CapabilityStatus]
    checked_at: float


class ToolExecutor:
    def __init__(
        self,
        db: Database,
        policy: PolicyEngine,
        limits: ConnectorLimits,
        *,
        max_concurrent_queries: int = 2,
        connector_factory: ConnectorFactory = build_connector,
        profile_ttl_seconds: float = 60.0,
    ) -> None:
        self.db = db
        self.policy = policy
        self.limits = limits
        self._max_concurrent = max_concurrent_queries
        self._factory = connector_factory
        self._profile_ttl = profile_ttl_seconds
        self._profiles: dict[str, TargetProfile] = {}
        self._semaphores: dict[str, asyncio.Semaphore] = {}

    def _semaphore(self, target_id: str) -> asyncio.Semaphore:
        if target_id not in self._semaphores:
            self._semaphores[target_id] = asyncio.Semaphore(self._max_concurrent)
        return self._semaphores[target_id]

    def forget(self, target_id: str) -> None:
        self._profiles.pop(target_id, None)

    async def profile(self, target: TargetConfig, *, refresh: bool = False) -> TargetProfile:
        """Engine identity and capability matrix. Raises ConnectorError if unreachable."""
        cached = self._profiles.get(target.id)
        if cached and not refresh and time.monotonic() - cached.checked_at < self._profile_ttl:
            return cached
        try:
            connector = self._factory(target, self.limits)
        except SecretResolutionError as exc:
            raise ConnectorError(str(exc)) from None
        async with self._semaphore(target.id):
            info = await connector.test_connection()
            statuses = await connector.capabilities()
        profile = TargetProfile(info, {s.operation: s for s in statuses}, time.monotonic())
        self._profiles[target.id] = profile
        return profile

    async def execute(
        self, tool_name: str, raw_params: Any, ctx: InvocationContext
    ) -> EvidenceRecord:
        """Authorize and run one diagnostic tool. Always audited.

        Raises PolicyDenied when the request is refused. Otherwise returns an evidence
        record, which carries an `error` when the diagnostic could not be collected.
        """
        requested_at = utcnow()
        invocation_id = new_id("inv")
        target = ctx.target
        try:
            tool, params = self.policy.authorize(
                tool_name,
                raw_params,
                role=ctx.requested_by,
                target_id=target.id,
                budget=ctx.budget,
            )
        except PolicyDenied as denied:
            await self._persist(
                models.ToolInvocation(
                    id=invocation_id,
                    investigation_id=ctx.investigation_id,
                    target_id=target.id,
                    tool_name=str(tool_name)[:80],
                    parameters=_safe_params(raw_params),
                    requested_by=ctx.requested_by,
                    decision="denied",
                    denial_code=denied.code,
                    denial_reason=denied.reason,
                    status="denied",
                    requested_at=requested_at,
                ),
                None,
                _audit(ctx, "tool.denied", {"tool": str(tool_name)[:80], "code": denied.code}),
            )
            raise

        parameters = params.model_dump()
        provenance: dict[str, Any] = {
            "source": "live_database",
            "collected_by": "zest",
            "requested_by": ctx.requested_by,
            "connector": target.engine,
            "target_name": target.name,
        }
        started = time.perf_counter()
        rows: list[dict[str, Any]] | None = None
        template_id: str | None = None
        truncated = False
        limitations: list[str] = []
        error: EvidenceError | None = None
        engine = target.engine
        try:
            profile = await self.profile(target)
            provenance["engine_version"] = profile.info.engine_version
            provenance["read_only_enforced"] = profile.info.read_only_enforced
            capability = profile.capabilities.get(tool.operation)
            if capability is None or not capability.supported:
                reason = capability.reason if capability else "operation not reported by connector"
                raise CapabilityError(tool.operation.value, reason or "unsupported", "unsupported")
            if capability.reason:
                limitations.append(capability.reason)
            connector = self._factory(target, self.limits)
            provenance["connector_version"] = connector.connector_version
            async with self._semaphore(target.id):
                result = await connector.collect(tool.operation, parameters)
            rows, template_id, truncated = result.rows, result.template_id, result.truncated
            limitations.extend(result.limitations)
        except CapabilityError as exc:
            error = EvidenceError(type=f"capability_{exc.kind}", message=exc.reason)
        except DiagnosticTimeout as exc:
            error = EvidenceError(type="timeout", message=str(exc))
        except (ConnectorError, SecretResolutionError) as exc:
            error = EvidenceError(type="connector_error", message=str(exc))
        duration_ms = round((time.perf_counter() - started) * 1000, 2)

        evidence = build_evidence(
            tool_name=tool.name,
            target_id=target.id,
            engine=engine,
            parameters=parameters,
            investigation_id=ctx.investigation_id,
            provenance=provenance,
            rows=rows,
            template_id=template_id,
            duration_ms=duration_ms,
            truncated=truncated,
            limitations=limitations,
            error=error,
        )
        await self._persist(
            models.ToolInvocation(
                id=invocation_id,
                investigation_id=ctx.investigation_id,
                target_id=target.id,
                tool_name=tool.name,
                parameters=parameters,
                requested_by=ctx.requested_by,
                decision="allowed",
                status="succeeded" if error is None else "failed",
                requested_at=requested_at,
                duration_ms=duration_ms,
                evidence_id=evidence.evidence_id,
            ),
            evidence_to_row(evidence),
            _audit(
                ctx,
                "tool.executed",
                {
                    "tool": tool.name,
                    "evidence_id": evidence.evidence_id,
                    "template": template_id,
                    "rows": evidence.row_count,
                    "error": error.type if error else None,
                },
            ),
        )
        return evidence

    async def _persist(
        self,
        invocation: models.ToolInvocation,
        evidence: models.Evidence | None,
        audit: models.AuditEvent,
    ) -> None:
        async with self.db.sessions() as session:
            session.add(invocation)
            if evidence is not None:
                session.add(evidence)
            session.add(audit)
            await session.commit()


def _audit(ctx: InvocationContext, action: str, detail: dict[str, Any]) -> models.AuditEvent:
    return models.AuditEvent(
        actor=ctx.requested_by,
        action=action,
        target_id=ctx.target.id,
        investigation_id=ctx.investigation_id,
        detail=detail,
    )


def _safe_params(raw: Any) -> dict[str, Any]:
    """Bounded record of what a denied caller asked for (it may be arbitrary model output)."""
    if isinstance(raw, dict):
        return {str(k)[:60]: str(v)[:200] for k, v in list(raw.items())[:10]}
    return {"_raw": str(raw)[:200]}


__all__ = ["InvocationContext", "TargetProfile", "ToolBudget", "ToolExecutor"]
