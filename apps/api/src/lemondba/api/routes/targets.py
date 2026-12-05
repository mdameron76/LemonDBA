from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import select

from lemondba.api import schemas, views
from lemondba.api.state import AppState, get_state, refresh_target
from lemondba.core.errors import PolicyDenied
from lemondba.core.util import new_id
from lemondba.juice.engine import target_config
from lemondba.peel.registry import supported_engines
from lemondba.store import models as orm
from lemondba.zest.executor import InvocationContext
from lemondba.zest.tools import ROLE_OPERATOR
from lemondba.zest.triage import collect_health_snapshot

router = APIRouter(prefix="/targets", tags=["database fleet"])
State = Annotated[AppState, Depends(get_state)]


async def _row(state: AppState, target_id: str) -> orm.DatabaseTarget:
    async with state.db.sessions() as session:
        row = await session.get(orm.DatabaseTarget, target_id)
    if row is None:
        raise HTTPException(404, "target not found")
    return row


@router.get("", response_model=list[schemas.TargetOut], summary="List database targets")
async def list_targets(state: State) -> list[schemas.TargetOut]:
    async with state.db.sessions() as session:
        return await views.load_targets(session)


@router.post("", response_model=schemas.TargetOut, status_code=201, summary="Add a target")
async def create_target(body: schemas.TargetIn, state: State) -> schemas.TargetOut:
    if body.engine not in supported_engines():
        raise HTTPException(
            422, f"no connector for engine '{body.engine}'; supported: {supported_engines()}"
        )
    async with state.db.sessions() as session:
        duplicate = (
            await session.execute(
                select(orm.DatabaseTarget).where(orm.DatabaseTarget.name == body.name)
            )
        ).scalar_one_or_none()
        if duplicate is not None:
            raise HTTPException(409, f"a target named '{body.name}' already exists")
        row = orm.DatabaseTarget(id=new_id("tgt"), **body.model_dump())
        session.add(row)
        session.add(
            orm.AuditEvent(
                actor=ROLE_OPERATOR,
                action="target.created",
                target_id=row.id,
                detail={"name": body.name, "engine": body.engine, "host": body.host},
            )
        )
        await session.commit()
        target_id = row.id
    await refresh_target(state, target_id)
    async with state.db.sessions() as session:
        out = await views.load_target(session, target_id)
    assert out is not None
    return out


@router.get("/{target_id}", response_model=schemas.TargetOut, summary="Target details")
async def get_target(target_id: str, state: State) -> schemas.TargetOut:
    async with state.db.sessions() as session:
        out = await views.load_target(session, target_id)
    if out is None:
        raise HTTPException(404, "target not found")
    return out


@router.delete("/{target_id}", status_code=204, summary="Remove a target")
async def delete_target(target_id: str, state: State) -> Response:
    async with state.db.sessions() as session:
        row = await session.get(orm.DatabaseTarget, target_id)
        if row is None:
            raise HTTPException(404, "target not found")
        in_use = (
            await session.execute(
                select(orm.Investigation.id)
                .where(orm.Investigation.target_id == target_id)
                .limit(1)
            )
        ).first()
        if in_use is not None:
            raise HTTPException(
                409, "target has investigations; their history references it and is kept"
            )
        await session.delete(row)
        session.add(
            orm.AuditEvent(actor=ROLE_OPERATOR, action="target.deleted", target_id=target_id)
        )
        await session.commit()
    state.executor.forget(target_id)
    return Response(status_code=204)


@router.post(
    "/{target_id}/test",
    response_model=schemas.TargetOut,
    summary="Test the connection and refresh the capability matrix",
)
async def test_target(target_id: str, state: State) -> schemas.TargetOut:
    if await refresh_target(state, target_id) is None:
        raise HTTPException(404, "target not found")
    async with state.db.sessions() as session:
        out = await views.load_target(session, target_id)
    assert out is not None
    return out


@router.post(
    "/{target_id}/diagnostics/{tool_name}",
    response_model=schemas.EvidenceOut,
    summary="Run one approved diagnostic tool",
)
async def run_diagnostic(
    target_id: str, tool_name: str, body: schemas.DiagnosticIn, state: State
) -> schemas.EvidenceOut:
    row = await _row(state, target_id)
    ctx = InvocationContext(target=target_config(row), requested_by=ROLE_OPERATOR)
    try:
        evidence = await state.executor.execute(tool_name, body.parameters, ctx)
    except PolicyDenied as denied:
        status = (
            404 if denied.code == "unknown_tool" else 429 if denied.code == "rate_limited" else 422
        )
        raise HTTPException(status, {"code": denied.code, "reason": denied.reason}) from None
    async with state.db.sessions() as session:
        stored = await session.get(orm.Evidence, evidence.evidence_id)
    assert stored is not None
    return views.evidence_out(stored)


@router.post(
    "/{target_id}/health",
    response_model=schemas.HealthSnapshotOut,
    summary="Collect a deterministic health snapshot",
)
async def collect_health(target_id: str, state: State) -> schemas.HealthSnapshotOut:
    row = await _row(state, target_id)
    snapshot = await collect_health_snapshot(state.executor, state.db, target_config(row))
    return schemas.HealthSnapshotOut.model_validate(snapshot)


@router.get(
    "/{target_id}/health",
    response_model=list[schemas.HealthSnapshotOut],
    summary="Recent health snapshots, newest first",
)
async def list_health(
    target_id: str, state: State, limit: Annotated[int, Query(ge=1, le=200)] = 20
) -> list[schemas.HealthSnapshotOut]:
    await _row(state, target_id)
    async with state.db.sessions() as session:
        rows = (
            (
                await session.execute(
                    select(orm.HealthSnapshot)
                    .where(orm.HealthSnapshot.target_id == target_id)
                    .order_by(orm.HealthSnapshot.collected_at.desc())
                    .limit(limit)
                )
            )
            .scalars()
            .all()
        )
    return [schemas.HealthSnapshotOut.model_validate(r) for r in rows]
