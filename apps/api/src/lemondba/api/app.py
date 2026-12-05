"""FastAPI application."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from lemondba import __version__
from lemondba.api.routes import investigations, system, targets
from lemondba.api.state import AppState, bootstrap_demo_target, build_state
from lemondba.config import Settings, get_settings
from lemondba.core.logging import configure_logging
from lemondba.store.db import run_migrations

log = logging.getLogger(__name__)

DESCRIPTION = """\
LemonDBA API (v1). Local-first database reliability engineering.

* Monitored databases are reached only through approved, typed, read-only diagnostic tools.
* AI conclusions cite stored evidence and are verified against it.
* Recommendations are export-only. No endpoint executes a change on a monitored database.

This API has no authentication and is intended to be bound to localhost. See
docs/security before exposing it to other users.
"""


def create_app(settings: Settings | None = None, state: AppState | None = None) -> FastAPI:
    """Build the app. Tests pass a prepared `state`; deployments let the lifespan build it."""
    settings = settings or (state.settings if state else get_settings())

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        configure_logging(settings.log_level)
        owned = state is None
        current = state
        if current is None:
            if settings.auto_migrate:
                await asyncio.to_thread(run_migrations, settings.resolved_database_url)
            current = build_state(settings)
            interrupted = await current.engine.recover_interrupted()
            if interrupted:
                log.warning("marked %d unfinished investigation(s) as interrupted", interrupted)
            try:
                await bootstrap_demo_target(current)
            except Exception:
                log.exception("could not register the demo target")
        app.state.lemondba = current
        try:
            yield
        finally:
            await current.engine.shutdown()
            if owned:
                await current.provider.aclose()
                await current.db.dispose()

    app = FastAPI(
        title="LemonDBA",
        version=__version__,
        description=DESCRIPTION,
        lifespan=lifespan,
        docs_url="/api/docs",
        openapi_url="/api/openapi.json",
        redoc_url=None,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["GET", "POST", "PUT", "DELETE"],
        allow_headers=["Content-Type", "Last-Event-ID"],
    )
    for router in (system.router, targets.router, investigations.router):
        app.include_router(router, prefix="/api/v1")
    return app


def app_factory() -> FastAPI:
    return create_app()
