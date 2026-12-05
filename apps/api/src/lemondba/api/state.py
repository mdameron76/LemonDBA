"""Application wiring: one place that builds and owns every long-lived component."""

from __future__ import annotations

import logging
from dataclasses import dataclass

from fastapi import Request
from sqlalchemy import select

from lemondba.config import Settings
from lemondba.core.errors import ConnectorError
from lemondba.core.util import new_id, utcnow
from lemondba.juice.engine import InvestigationEngine, target_config
from lemondba.juice.events import EventBus
from lemondba.peel.base import ConnectorLimits
from lemondba.peel.registry import build_connector
from lemondba.security.policy import PolicyEngine, RateLimiter
from lemondba.squeeze.lemonade import LemonadeProvider
from lemondba.squeeze.mock import MockProvider
from lemondba.squeeze.provider import InferenceProvider
from lemondba.squeeze.runtime import InferenceRuntime
from lemondba.store import models as orm
from lemondba.store.db import Database
from lemondba.zest.executor import ConnectorFactory, ToolExecutor
from lemondba.zest.tools import ToolRegistry, default_registry

log = logging.getLogger(__name__)

DEMO_TARGET_NAME = "demo-postgres"


@dataclass
class AppState:
    settings: Settings
    db: Database
    registry: ToolRegistry
    executor: ToolExecutor
    provider: InferenceProvider
    runtime: InferenceRuntime
    bus: EventBus
    engine: InvestigationEngine


def build_provider(settings: Settings) -> InferenceProvider:
    if settings.inference_provider == "mock":
        if not settings.allow_mock_inference:
            raise RuntimeError(
                "LEMONDBA_INFERENCE_PROVIDER=mock requires LEMONDBA_ALLOW_MOCK_INFERENCE=true. "
                "The mock provider is for automated tests and must not be used for demos."
            )
        log.warning("MOCK INFERENCE PROVIDER ACTIVE: results are not produced by a model")
        return MockProvider()
    key = settings.lemonade_api_key.get_secret_value() if settings.lemonade_api_key else None
    return LemonadeProvider(
        settings.lemonade_base_url,
        api_key=key,
        timeout_seconds=settings.inference_timeout_seconds,
        max_retries=settings.inference_max_retries,
        disable_thinking=settings.disable_thinking,
    )


def build_state(
    settings: Settings,
    *,
    db: Database | None = None,
    provider: InferenceProvider | None = None,
    connector_factory: ConnectorFactory = build_connector,
) -> AppState:
    db = db or Database(settings.resolved_database_url)
    registry = default_registry()
    policy = PolicyEngine(registry, RateLimiter(settings.db_rate_limit_per_minute))
    limits = ConnectorLimits(
        statement_timeout_ms=settings.db_statement_timeout_ms,
        lock_timeout_ms=settings.db_lock_timeout_ms,
        connect_timeout_seconds=settings.db_connect_timeout_seconds,
        max_rows=settings.db_max_rows,
        query_text_max_chars=settings.db_query_text_max_chars,
    )
    executor = ToolExecutor(
        db,
        policy,
        limits,
        max_concurrent_queries=settings.db_max_concurrent_queries,
        connector_factory=connector_factory,
    )
    provider = provider or build_provider(settings)
    runtime = InferenceRuntime(settings, provider, db)
    bus = EventBus()
    engine = InvestigationEngine(settings, db, runtime, executor, registry, bus)
    return AppState(settings, db, registry, executor, provider, runtime, bus, engine)


def get_state(request: Request) -> AppState:
    return request.app.state.lemondba


async def refresh_target(state: AppState, target_id: str) -> orm.DatabaseTarget | None:
    """Test the connection, store engine identity and the capability matrix."""
    async with state.db.sessions() as session:
        row = await session.get(orm.DatabaseTarget, target_id)
        if row is None:
            return None
        row.last_checked_at = utcnow()
        try:
            profile = await state.executor.profile(target_config(row), refresh=True)
        except ConnectorError as exc:
            row.last_status = "unreachable"
            row.last_error = str(exc)[:500]
            await session.commit()
            return row
        row.last_status = "connected"
        row.last_error = None
        row.engine_version = profile.info.engine_version
        row.read_only_enforced = profile.info.read_only_enforced
        existing = (
            (
                await session.execute(
                    select(orm.DatabaseCapability).where(
                        orm.DatabaseCapability.target_id == target_id
                    )
                )
            )
            .scalars()
            .all()
        )
        for capability in existing:
            await session.delete(capability)
        for status in profile.capabilities.values():
            session.add(
                orm.DatabaseCapability(
                    target_id=target_id,
                    operation=status.operation.value,
                    supported=status.supported,
                    kind=status.kind,
                    reason=status.reason,
                )
            )
        await session.commit()
        return row


async def bootstrap_demo_target(state: AppState) -> None:
    """Register the synthetic demo database when its host is configured."""
    settings = state.settings
    if not settings.demo_pg_host:
        return
    async with state.db.sessions() as session:
        row = (
            await session.execute(
                select(orm.DatabaseTarget).where(orm.DatabaseTarget.name == DEMO_TARGET_NAME)
            )
        ).scalar_one_or_none()
        if row is None:
            row = orm.DatabaseTarget(id=new_id("tgt"), name=DEMO_TARGET_NAME, engine="postgresql")
            session.add(row)
        row.host = settings.demo_pg_host
        row.port = settings.demo_pg_port
        row.database = settings.demo_pg_database
        row.username = settings.demo_pg_user
        row.secret_ref = settings.demo_pg_secret_ref
        row.sslmode = "prefer"
        row.is_demo = True
        await session.commit()
        target_id = row.id
    state.executor.forget(target_id)
    await refresh_target(state, target_id)
