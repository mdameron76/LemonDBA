from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select, text

from lemondba import __version__
from lemondba.api import schemas, views
from lemondba.api.state import AppState, get_state
from lemondba.core.util import utcnow
from lemondba.juice.events import TERMINAL_STATUSES
from lemondba.peel.registry import supported_engines
from lemondba.store import models as orm

router = APIRouter(tags=["system"])
State = Annotated[AppState, Depends(get_state)]


@router.get("/health", response_model=schemas.HealthOut, summary="Liveness probe")
async def health() -> schemas.HealthOut:
    return schemas.HealthOut(status="ok", version=__version__)


@router.get("/ready", response_model=schemas.ReadyOut, summary="Readiness probe")
async def ready(state: State) -> schemas.ReadyOut:
    try:
        async with state.db.sessions() as session:
            await session.execute(text("SELECT 1"))
        database = "ok"
    except Exception:
        database = "error"
    status = await state.provider.status()
    return schemas.ReadyOut(
        ready=database == "ok",
        database=database,
        inference="available" if status.reachable else "unavailable",
        inference_detail=status.error,
    )


@router.get("/runtime", response_model=schemas.RuntimeOut, summary="AI runtime status")
async def runtime(state: State) -> schemas.RuntimeOut:
    return await views.runtime_out(state)


@router.get("/models", response_model=list[schemas.ModelOut], summary="Discover models")
async def models(state: State) -> list[schemas.ModelOut]:
    _, discovered = await state.runtime.discover()
    return [
        schemas.ModelOut(
            id=model.id,
            recipe=model.recipe,
            labels=model.labels,
            downloaded=model.downloaded,
            size_gb=model.size_gb,
            context_window=model.context_window,
            checkpoint=model.checkpoint,
            loaded=model.loaded,
            tool_calling_label=model.tool_calling_label,
            local=schemas.LocalVerdictOut(
                verified_local=verdict.verified_local, reasons=verdict.reasons
            ),
            usable=verdict.verified_local or not state.settings.strict_local,
        )
        for model, verdict in discovered
    ]


@router.put(
    "/models/selection",
    response_model=dict[str, str | None],
    summary="Select the model for a workload role",
)
async def select_model(body: schemas.ModelSelectionIn, state: State) -> dict[str, str | None]:
    if body.model_id is not None:
        _, discovered = await state.runtime.discover()
        match = next(((m, v) for m, v in discovered if m.id == body.model_id), None)
        if match is None:
            raise HTTPException(404, f"model '{body.model_id}' is not available on the server")
        if state.settings.strict_local and not match[1].verified_local:
            raise HTTPException(409, f"refused in strict local mode: {match[1].summary}")
    await state.runtime.select(body.role, body.model_id)
    return await state.runtime.selections()


@router.get("/engines", response_model=list[str], summary="Database engines with a connector")
async def engines() -> list[str]:
    return supported_engines()


@router.get("/tools", response_model=list[schemas.ToolOut], summary="Approved diagnostic tools")
async def tools(state: State) -> list[schemas.ToolOut]:
    return [
        schemas.ToolOut(
            name=tool.name,
            description=tool.description,
            operation=tool.operation.value,
            parameters=tool.json_schema(),
            roles=sorted(tool.roles),
        )
        for tool in state.registry.all()
    ]


@router.get("/benchmarks/runs", response_model=list[schemas.BenchmarkRunOut])
async def benchmark_runs(
    state: State, limit: Annotated[int, Query(ge=1, le=500)] = 100
) -> list[schemas.BenchmarkRunOut]:
    async with state.db.sessions() as session:
        rows = (
            (
                await session.execute(
                    select(orm.BenchmarkRun)
                    .order_by(orm.BenchmarkRun.created_at.desc())
                    .limit(limit)
                )
            )
            .scalars()
            .all()
        )
    return [schemas.BenchmarkRunOut.model_validate(row) for row in rows]


@router.get("/audit", response_model=list[schemas.AuditEventOut], summary="Audit trail")
async def audit(
    state: State, limit: Annotated[int, Query(ge=1, le=500)] = 100
) -> list[schemas.AuditEventOut]:
    async with state.db.sessions() as session:
        rows = (
            (
                await session.execute(
                    select(orm.AuditEvent).order_by(orm.AuditEvent.id.desc()).limit(limit)
                )
            )
            .scalars()
            .all()
        )
    return [schemas.AuditEventOut.model_validate(row) for row in rows]


@router.get("/overview", response_model=schemas.OverviewOut, summary="Command Center data")
async def overview(state: State) -> schemas.OverviewOut:
    async with state.db.sessions() as session:
        targets = await views.load_targets(session)
        items: list[schemas.OverviewTarget] = []
        critical: list[dict[str, object]] = []
        blocked_total: int | None = None
        for target in targets:
            snapshot = (
                await session.execute(
                    select(orm.HealthSnapshot)
                    .where(orm.HealthSnapshot.target_id == target.id)
                    .order_by(orm.HealthSnapshot.collected_at.desc())
                    .limit(1)
                )
            ).scalar_one_or_none()
            health = schemas.HealthSnapshotOut.model_validate(snapshot) if snapshot else None
            items.append(schemas.OverviewTarget(target=target, health=health))
            if health is None:
                continue
            blocked = health.metrics.get("blocked_sessions")
            if isinstance(blocked, int):
                blocked_total = (blocked_total or 0) + blocked
            for finding in health.rule_findings:
                if finding.get("severity") in {"high", "critical"}:
                    critical.append(
                        {
                            **finding,
                            "target_id": target.id,
                            "target_name": target.name,
                            "collected_at": health.collected_at.isoformat(),
                        }
                    )
        active = await views.investigation_summaries(
            session, limit=20, statuses=["created", "running"]
        )
        recent = await views.investigation_summaries(
            session, limit=10, statuses=sorted(TERMINAL_STATUSES)
        )
    return schemas.OverviewOut(
        generated_at=utcnow(),
        targets=items,
        active_investigations=active,
        recent_investigations=recent,
        critical_findings=critical,
        blocked_sessions_total=blocked_total,
        runtime=await views.runtime_out(state),
    )
