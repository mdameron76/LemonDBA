"""Application settings. Every value can be overridden with a LEMONDBA_* environment variable."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="LEMONDBA_", env_file=".env", extra="ignore")

    # --- application -----------------------------------------------------
    env: str = "development"
    data_dir: Path = Path("./data")
    database_url: str | None = None
    auto_migrate: bool = True
    cors_origins: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173"]
    log_level: str = "INFO"

    # --- inference (Squeeze) --------------------------------------------
    inference_provider: Literal["lemonade", "mock"] = "lemonade"
    # The mock provider is for automated tests only. It refuses to start unless this is set,
    # and every investigation it touches is stamped and displayed as MOCK.
    allow_mock_inference: bool = False
    lemonade_base_url: str = "http://localhost:13305/v1"
    lemonade_api_key: SecretStr | None = None
    # Hosts the Lemonade endpoint may live on in strict local mode (loopback is always allowed).
    lemonade_allowed_hosts: list[str] = ["host.docker.internal"]
    strict_local: bool = True
    disable_thinking: bool = True
    model_investigation: str | None = None
    model_routing: str | None = None
    model_analysis: str | None = None
    model_embedding: str | None = None
    inference_timeout_seconds: float = 180.0
    inference_max_retries: int = 2
    context_window_fallback: int = 8192
    max_output_tokens: int = 1536

    # --- investigation limits (Juice) -----------------------------------
    investigation_max_seconds: int = 600
    investigation_max_iterations: int = 6
    investigation_max_tool_calls: int = 12
    investigation_max_repeated_tool_calls: int = 1
    investigation_max_tokens: int = 120_000
    investigation_llm_verifier: bool = True
    agent_concurrency: int = 1

    # --- monitored database controls (Peel / Zest) ----------------------
    db_statement_timeout_ms: int = 5000
    db_lock_timeout_ms: int = 2000
    db_connect_timeout_seconds: int = 5
    db_max_rows: int = Field(default=200, ge=1, le=1000)
    db_max_concurrent_queries: int = Field(default=2, ge=1, le=8)
    db_rate_limit_per_minute: int = Field(default=120, ge=1)
    db_query_text_max_chars: int = 2000

    # --- demo target bootstrap ------------------------------------------
    # When demo_pg_host is set, the synthetic demo database is registered at startup.
    # The password is never stored: it is read from the environment variable named by
    # demo_pg_secret_ref each time a connection is opened.
    demo_pg_host: str | None = None
    demo_pg_port: int = 5432
    demo_pg_database: str = "lemondba_demo"
    demo_pg_user: str = "lemondba_monitor"
    demo_pg_secret_ref: str = "LEMONDBA_SECRET_DEMO_PG_MONITOR"

    @property
    def resolved_database_url(self) -> str:
        if self.database_url:
            return self.database_url
        return f"sqlite+aiosqlite:///{(self.data_dir / 'lemondba.db').as_posix()}"


@lru_cache
def get_settings() -> Settings:
    return Settings()
