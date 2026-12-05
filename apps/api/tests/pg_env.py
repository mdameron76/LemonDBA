"""Where the integration tests find the synthetic demo PostgreSQL (docker-compose.yml).

    docker compose up -d demo-postgres
    uv run pytest -m integration

The defaults are the demo-only credentials from docker-compose.yml.
"""

from __future__ import annotations

import os
import socket

from lemondba.peel.base import ConnectorLimits

PG_HOST = os.environ.get("LEMONDBA_TEST_PG_HOST", "127.0.0.1")
PG_PORT = int(os.environ.get("LEMONDBA_TEST_PG_PORT", "54329"))
PG_DATABASE = "lemondba_demo"
MONITOR_SECRET_REF = "LEMONDBA_SECRET_DEMO_PG_MONITOR"
MONITOR_PASSWORD = os.environ.get(MONITOR_SECRET_REF, "demo-only-monitor")
WORKLOAD_PASSWORD = os.environ.get("LEMONDBA_DEMO_WORKLOAD_PASSWORD", "demo-only-workload")
WORKLOAD_DSN = (
    f"host={PG_HOST} port={PG_PORT} dbname={PG_DATABASE} user=lemondba_workload "
    f"password={WORKLOAD_PASSWORD}"
)


def reachable() -> bool:
    try:
        with socket.create_connection((PG_HOST, PG_PORT), timeout=2):
            return True
    except OSError:
        return False


def limits(**overrides: int) -> ConnectorLimits:
    values = {
        "statement_timeout_ms": 5000,
        "lock_timeout_ms": 2000,
        "connect_timeout_seconds": 5,
        "max_rows": 200,
        "query_text_max_chars": 2000,
    }
    values.update(overrides)
    return ConnectorLimits(**values)
