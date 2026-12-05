from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse, StreamingResponse
from sqlalchemy import select

from lemondba.api import schemas, views
from lemondba.api.state import AppState, get_state
from lemondba.core.util import json_dumps, new_id
from lemondba.juice.events import TERMINAL_STATUSES
from lemondba.store import models as orm
from lemondba.zest.tools import ROLE_OPERATOR

router = APIRouter(tags=["investigations"])
State = Annotated[AppState, Depends(get_state)]


@router.post(
    "/investigations",
    response_model=schemas.InvestigationSummary,
    status_code=202,
    summary="Start an investigation",
)
async def create_investigation(
    body: schemas.InvestigationIn, state: State
) -> schemas.InvestigationSummary:
    async with state.db.sessions() as session:
        target = await session.get(orm.DatabaseTarget, body.target_id)
    if target is None:
        raise HTTPException(404, "target not found")
    investigation_id = await state.engine.create(body.target_id, body.question.strip())
    state.engine.start(investigation_id)
    async with state.db.sessions() as session:
        row = await session.get(orm.Investigation, investigation_id)
        session.add(
            orm.AuditEvent(
                actor=ROLE_OPERATOR,
                action="investigation.created",
                target_id=body.target_id,
                investigation_id=investigation_id,
            )
        )
        await session.commit()
    summary = schemas.InvestigationSummary.model_validate(row)
    summary.target_name = target.name
    return summary


@router.get(
    "/investigations",
    response_model=list[schemas.InvestigationSummary],
    summary="List investigations, newest first",
)
async def list_investigations(
    state: State, limit: Annotated[int, Query(ge=1, le=200)] = 50
) -> list[schemas.InvestigationSummary]:
    async with state.db.sessions() as session:
        return await views.investigation_summaries(session, limit=limit)


async def _detail(state: AppState, investigation_id: str) -> schemas.InvestigationDetail:
    async with state.db.sessions() as session:
        detail = await views.investigation_detail(session, investigation_id)
    if detail is None:
        raise HTTPException(404, "investigation not found")
    return detail


@router.get(
    "/investigations/{investigation_id}",
    response_model=schemas.InvestigationDetail,
    summary="Investigation state, findings and evidence",
)
async def get_investigation(investigation_id: str, state: State) -> schemas.InvestigationDetail:
    return await _detail(state, investigation_id)


@router.post(
    "/investigations/{investigation_id}/cancel",
    response_model=schemas.InvestigationSummary,
    summary="Cancel a running investigation",
)
async def cancel_investigation(investigation_id: str, state: State) -> schemas.InvestigationSummary:
    await _detail(state, investigation_id)
    if await state.engine.cancel(investigation_id):
        # Let the engine record the cancellation before answering.
        for _ in range(50):
            if not state.engine.is_running(investigation_id):
                break
            await asyncio.sleep(0.05)
    return await _detail(state, investigation_id)


@router.get(
    "/investigations/{investigation_id}/evidence",
    response_model=list[schemas.EvidenceOut],
    summary="Evidence collected for an investigation",
)
async def list_evidence(investigation_id: str, state: State) -> list[schemas.EvidenceOut]:
    return (await _detail(state, investigation_id)).evidence


@router.get(
    "/evidence/{evidence_id}", response_model=schemas.EvidenceOut, summary="One evidence record"
)
async def get_evidence(evidence_id: str, state: State) -> schemas.EvidenceOut:
    async with state.db.sessions() as session:
        row = await session.get(orm.Evidence, evidence_id)
    if row is None:
        raise HTTPException(404, "evidence not found")
    return views.evidence_out(row)


@router.get(
    "/investigations/{investigation_id}/report",
    summary="Exportable investigation report",
    response_model=None,
)
async def report(
    investigation_id: str,
    state: State,
    format: Annotated[Literal["json", "markdown"], Query()] = "json",
) -> Any:
    detail = await _detail(state, investigation_id)
    if format == "markdown":
        return PlainTextResponse(
            views.report_markdown(detail),
            media_type="text/markdown; charset=utf-8",
            headers={
                "Content-Disposition": f'attachment; filename="lemondba-{investigation_id}.md"'
            },
        )
    return detail


async def _stored_events(
    state: AppState, investigation_id: str, after: int
) -> list[dict[str, Any]]:
    async with state.db.sessions() as session:
        rows = (
            (
                await session.execute(
                    select(orm.TimelineEvent)
                    .where(
                        orm.TimelineEvent.investigation_id == investigation_id,
                        orm.TimelineEvent.seq > after,
                    )
                    .order_by(orm.TimelineEvent.seq)
                )
            )
            .scalars()
            .all()
        )
    return [
        {"seq": r.seq, "ts": r.ts.isoformat(), "type": r.type, "payload": r.payload} for r in rows
    ]


def _is_terminal(event: dict[str, Any]) -> bool:
    return event["type"] == "status" and event["payload"].get("status") in TERMINAL_STATUSES


@router.get(
    "/investigations/{investigation_id}/timeline",
    response_model=list[schemas.TimelineEventOut],
    summary="Stored activity timeline",
)
async def timeline(
    investigation_id: str, state: State, after: Annotated[int, Query(ge=0)] = 0
) -> list[dict[str, Any]]:
    await _detail(state, investigation_id)
    return await _stored_events(state, investigation_id, after)


@router.get(
    "/investigations/{investigation_id}/events",
    summary="Live activity timeline (Server-Sent Events)",
    response_class=StreamingResponse,
)
async def events(
    investigation_id: str,
    request: Request,
    state: State,
    after: Annotated[int, Query(ge=0)] = 0,
) -> StreamingResponse:
    """Replays stored events with seq > `after` (or the Last-Event-ID header), then follows
    the investigation live until it reaches a terminal status."""
    await _detail(state, investigation_id)
    last_event_id = request.headers.get("last-event-id")
    if last_event_id and last_event_id.isdigit():
        after = max(after, int(last_event_id))

    async def stream() -> AsyncIterator[str]:
        queue = state.bus.subscribe(investigation_id)
        try:
            last = after
            done = False
            for event in await _stored_events(state, investigation_id, after):
                last = event["seq"]
                done = done or _is_terminal(event)
                yield _sse(event)
            while not done:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=15)
                except TimeoutError:
                    if not state.engine.is_running(investigation_id):
                        # Finished between replay and subscribe: drain what was stored.
                        for stored in await _stored_events(state, investigation_id, last):
                            last = stored["seq"]
                            yield _sse(stored)
                        break
                    yield ": keep-alive\n\n"
                    continue
                if event["seq"] <= last:
                    continue
                last = event["seq"]
                done = _is_terminal(event)
                yield _sse(event)
            yield "event: end\ndata: {}\n\n"
        finally:
            state.bus.unsubscribe(investigation_id, queue)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def _sse(event: dict[str, Any]) -> str:
    return f"id: {event['seq']}\nevent: timeline\ndata: {json_dumps(event)}\n\n"


@router.post(
    "/recommendations/{recommendation_id}/approvals",
    response_model=schemas.ApprovalOut,
    status_code=201,
    summary="Record a human decision about a recommendation",
)
async def record_approval(
    recommendation_id: str, body: schemas.ApprovalIn, state: State
) -> schemas.ApprovalOut:
    """Stores the decision for the record. It does not execute anything, anywhere."""
    async with state.db.sessions() as session:
        recommendation = await session.get(orm.Recommendation, recommendation_id)
        if recommendation is None:
            raise HTTPException(404, "recommendation not found")
        row = orm.ApprovalRecord(
            id=new_id("apr"), recommendation_id=recommendation_id, **body.model_dump()
        )
        session.add(row)
        session.add(
            orm.AuditEvent(
                actor=body.decided_by,
                action=f"recommendation.{body.decision}",
                investigation_id=recommendation.investigation_id,
                detail={"recommendation_id": recommendation_id},
            )
        )
        await session.commit()
        return schemas.ApprovalOut.model_validate(row)
