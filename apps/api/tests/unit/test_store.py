from __future__ import annotations

from pathlib import Path

from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import create_engine, inspect

from lemondba.store import models as orm
from lemondba.store.db import run_migrations


def test_migrations_build_the_schema_the_models_describe(tmp_path: Path) -> None:
    path = (tmp_path / "migrated.db").as_posix()
    run_migrations(f"sqlite+aiosqlite:///{path}")

    engine = create_engine(f"sqlite:///{path}")
    with engine.connect() as connection:
        tables = set(inspect(connection).get_table_names())
        drift = compare_metadata(MigrationContext.configure(connection), orm.Base.metadata)
    engine.dispose()

    assert set(orm.Base.metadata.tables) <= tables
    assert drift == [], f"models and migrations disagree: {drift}"
