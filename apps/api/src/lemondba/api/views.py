"""Read models: assemble API responses from stored entities."""

from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from lemondba.api import schemas
from lemondba.api.state import AppState
from lemondba.core.errors import InferenceUnavailable
from lemondba.pulp.evidence import evidence_from_row
from lemondba.security.secrets import secret_available
from lemondba.store import models as orm


def target_out(
    row: orm.DatabaseTarget, capabilities: list[orm.DatabaseCapability]
) -> schemas.TargetOut:
    out = schemas.TargetOut.model_validate(
        {
            **{c.name: getattr(row, c.name) for c in row.__table__.columns},
            "capabilities": [],
        }
    )
    out.secret_available = secret_available(row.secret_ref)
    out.capabilities = [schemas.CapabilityOut.model_validate(c) for c in capabilities]
    return out


async def load_targets(session: AsyncSession) -> list[schemas.TargetOut]:
    rows = (
        (
            await session.execute(
                select(orm.DatabaseTarget)
                .options(selectinload(orm.DatabaseTarget.capabilities))
                .order_by(orm.DatabaseTarget.name)
            )
        )
        .scalars()
        .all()
    )
    return [target_out(row, list(row.capabilities)) for row in rows]


async def load_target(session: AsyncSession, target_id: str) -> schemas.TargetOut | None:
    row = (
        await session.execute(
            select(orm.DatabaseTarget)
            .options(selectinload(orm.DatabaseTarget.capabilities))
            .where(orm.DatabaseTarget.id == target_id)
        )
    ).scalar_one_or_none()
    return target_out(row, list(row.capabilities)) if row else None


def evidence_out(row: orm.Evidence) -> schemas.EvidenceOut:
    record = evidence_from_row(row)
    return schemas.EvidenceOut(
        **record.model_dump(exclude={"error"}),
        error=record.error.model_dump() if record.error else None,
        integrity_ok=record.compute_hash() == record.content_hash,
    )


async def investigation_summaries(
    session: AsyncSession, *, limit: int = 50, statuses: list[str] | None = None
) -> list[schemas.InvestigationSummary]:
    query = (
        select(orm.Investigation, orm.DatabaseTarget.name)
        .join(orm.DatabaseTarget, orm.DatabaseTarget.id == orm.Investigation.target_id)
        .order_by(orm.Investigation.created_at.desc())
        .limit(limit)
    )
    if statuses:
        query = query.where(orm.Investigation.status.in_(statuses))
    out: list[schemas.InvestigationSummary] = []
    for investigation, target_name in (await session.execute(query)).all():
        summary = schemas.InvestigationSummary.model_validate(investigation)
        summary.target_name = target_name
        out.append(summary)
    return out


async def investigation_detail(
    session: AsyncSession, investigation_id: str
) -> schemas.InvestigationDetail | None:
    investigation = await session.get(orm.Investigation, investigation_id)
    if investigation is None:
        return None
    target = await session.get(orm.DatabaseTarget, investigation.target_id)

    async def rows(model: Any, order: Any) -> list[Any]:
        result = await session.execute(
            select(model).where(model.investigation_id == investigation_id).order_by(order)
        )
        return list(result.scalars().all())

    recommendations = await rows(orm.Recommendation, orm.Recommendation.created_at)
    approvals: dict[str, list[schemas.ApprovalOut]] = {}
    if recommendations:
        approval_rows = (
            (
                await session.execute(
                    select(orm.ApprovalRecord)
                    .where(
                        orm.ApprovalRecord.recommendation_id.in_([r.id for r in recommendations])
                    )
                    .order_by(orm.ApprovalRecord.created_at)
                )
            )
            .scalars()
            .all()
        )
        for approval in approval_rows:
            approvals.setdefault(approval.recommendation_id, []).append(
                schemas.ApprovalOut.model_validate(approval)
            )
    recommendation_out = []
    for row in recommendations:
        item = schemas.RecommendationOut.model_validate(row)
        item.approvals = approvals.get(row.id, [])
        recommendation_out.append(item)

    benchmark = (
        await session.execute(
            select(orm.BenchmarkRun)
            .where(orm.BenchmarkRun.investigation_id == investigation_id)
            .order_by(orm.BenchmarkRun.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()

    base = schemas.InvestigationSummary.model_validate(investigation).model_dump()
    base["target_name"] = target.name if target else None
    return schemas.InvestigationDetail(
        **base,
        confidence_basis=investigation.confidence_basis or [],
        root_cause=investigation.root_cause,
        alternatives=investigation.alternatives or [],
        missing_evidence=investigation.missing_evidence or [],
        plan=investigation.plan or [],
        limits=investigation.limits or {},
        usage=investigation.usage or {},
        inference_note=investigation.inference_note,
        hypotheses=[
            schemas.HypothesisOut.model_validate(h)
            for h in await rows(orm.Hypothesis, orm.Hypothesis.created_at)
        ],
        findings=[
            schemas.FindingOut.model_validate(f)
            for f in await rows(orm.Finding, orm.Finding.created_at)
        ],
        recommendations=recommendation_out,
        tool_invocations=[
            schemas.ToolInvocationOut.model_validate(t)
            for t in await rows(orm.ToolInvocation, orm.ToolInvocation.requested_at)
        ],
        evidence=[evidence_out(e) for e in await rows(orm.Evidence, orm.Evidence.collected_at)],
        metrics=benchmark.metrics if benchmark else None,
        environment=benchmark.environment if benchmark else None,
    )


async def runtime_out(state: AppState) -> schemas.RuntimeOut:
    runtime = state.runtime
    settings = state.settings
    status = await runtime.provider.status()
    endpoint = runtime.endpoint_verdict()
    active = detail = code = reason = probe = None
    window = source = None
    if status.reachable:
        try:
            resolved = await runtime.resolve("investigation")
            active = resolved.model.id
            detail = resolved.verdict.summary
            probe = resolved.probe.detail
            window, source = resolved.context_window, resolved.context_window_source
        except InferenceUnavailable as exc:
            code, reason = exc.code, exc.reason
    else:
        code, reason = "server_unreachable", status.error
    return schemas.RuntimeOut(
        provider=status.provider,
        is_mock=status.is_mock,
        endpoint=status.endpoint,
        reachable=status.reachable,
        error=status.error,
        server_version=status.server_version,
        strict_local=settings.strict_local,
        endpoint_local=schemas.LocalVerdictOut(
            verified_local=endpoint.verified_local, reasons=endpoint.reasons
        ),
        loaded_models=status.loaded_models,
        selections=await runtime.selections(),
        active_model=active,
        active_model_detail=detail,
        unavailable_code=code,
        unavailable_reason=reason,
        tool_calling_check=probe,
        context_window=window,
        context_window_source=source,
        hardware=status.hardware,
        backends=status.backends,
        cloud_providers_configured=status.cloud_providers_configured,
        limits={
            "inference_timeout_seconds": settings.inference_timeout_seconds,
            "inference_max_retries": settings.inference_max_retries,
            "max_output_tokens": settings.max_output_tokens,
            "agent_concurrency": settings.agent_concurrency,
            **state.engine.default_limits(),
        },
        last_inference_metrics=runtime.last_metrics,
    )


def report_markdown(detail: schemas.InvestigationDetail) -> str:
    """Exportable investigation report. Everything in it comes from stored records."""
    lines: list[str] = [f"# Investigation {detail.id}", ""]
    if detail.inference_is_mock:
        lines += ["> **MOCK INFERENCE** - produced by the test mock, not by a model.", ""]
    lines += [
        f"- **Question:** {detail.question}",
        f"- **Database:** {detail.target_name}",
        f"- **Status:** {detail.status}",
        f"- **Determination:** {detail.determination or 'n/a'}",
        f"- **Confidence:** {detail.confidence or 'n/a'}",
        f"- **Model:** {detail.inference_model or 'none'} ({detail.inference_provider})",
        f"- **Created (UTC):** {detail.created_at.isoformat()}",
        "",
        "## Summary",
        "",
        detail.summary or "_No summary._",
        "",
    ]
    if detail.confidence_basis:
        lines += ["**Basis for confidence:**", ""]
        lines += [f"- {item}" for item in detail.confidence_basis] + [""]
    if detail.root_cause:
        root = detail.root_cause
        heading = (
            "Proposed root cause (withheld: unsupported)"
            if root.get("withheld")
            else ("Root cause")
        )
        lines += [
            f"## {heading}",
            "",
            str(root.get("statement")),
            "",
            f"Evidence: {', '.join(root.get('evidence_ids') or []) or 'none'}  ",
            f"Verification: {root.get('verification_status')}",
            "",
        ]
    if detail.findings:
        lines += ["## Findings", ""]
        for finding in detail.findings:
            lines += [
                f"### [{finding.severity}] {finding.title} ({finding.source})",
                "",
                finding.detail,
                "",
                f"Evidence: {', '.join(finding.evidence_ids) or 'none'}  ",
                f"Verification: {finding.verification_status}",
                "",
            ]
    if detail.hypotheses:
        lines += ["## Hypotheses", ""]
        lines += [f"- **{h.status}** - {h.statement}" for h in detail.hypotheses] + [""]
    if detail.alternatives:
        lines += ["## Alternative explanations", ""]
        lines += [
            f"- {a.get('statement')} - {a.get('why_less_likely') or ''}".rstrip(" -")
            for a in detail.alternatives
        ] + [""]
    if detail.missing_evidence:
        lines += ["## Missing evidence", ""]
        lines += [f"- {item}" for item in detail.missing_evidence] + [""]
    if detail.recommendations:
        lines += [
            "## Recommendations",
            "",
            "_Proposals for human review. LemonDBA did not execute any of them._",
            "",
        ]
        for rec in detail.recommendations:
            lines += [f"### {rec.title} (risk: {rec.risk}, source: {rec.source})", ""]
            if rec.rationale:
                lines += [rec.rationale, ""]
            lines += [f"{i}. {step}" for i, step in enumerate(rec.steps, 1)]
            if rec.validation:
                lines += ["", "Validation:"] + [f"- {v}" for v in rec.validation]
            if rec.rollback:
                lines += ["", f"Rollback: {rec.rollback}"]
            if rec.sql:
                lines += ["", "```sql", rec.sql, "```"]
            lines += [""]
    lines += ["## Evidence", ""]
    for evidence in detail.evidence:
        status = (
            f"error: {evidence.error['type']}" if evidence.error else f"{evidence.row_count} rows"
        )
        lines.append(
            f"- `{evidence.evidence_id}` {evidence.tool_name} "
            f"({evidence.query_template_id or 'no template'}) at "
            f"{evidence.collected_at.isoformat()}: {status}, sha256 {evidence.content_hash[:16]}"
        )
    lines.append("")
    return "\n".join(lines)
