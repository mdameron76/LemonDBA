"""PostgreSQL connector (reference implementation). Requires PostgreSQL 14 or newer.

Safety properties, each enforced independently of the others:

* every statement runs inside `SET TRANSACTION READ ONLY` on a session that also has
  `default_transaction_read_only=on`, and the transaction is always rolled back;
* SQL comes only from the templates in this module; callers supply typed values that are
  bound as parameters, never interpolated;
* `statement_timeout` and `lock_timeout` are set server-side, with a client-side deadline
  and `PGcancel` as a backstop;
* at most `max_rows` rows are fetched, and truncation is reported.

psycopg is used synchronously in a worker thread so the connector behaves the same on
Windows (where psycopg's asyncio mode needs a non-default event loop) and Linux.
"""

from __future__ import annotations

import asyncio
import contextlib
import datetime as dt
import ipaddress
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, ClassVar, cast

import psycopg
from psycopg import errors as pg_errors
from psycopg.conninfo import make_conninfo
from psycopg.rows import DictRow, dict_row

from lemondba.core.errors import CapabilityError, ConnectorError, DiagnosticTimeout
from lemondba.peel.base import (
    CapabilityStatus,
    ConnectionInfo,
    Connector,
    Operation,
    QueryResult,
)
from lemondba.security.redaction import redact_secrets

MIN_VERSION_NUM = 140000


@dataclass(frozen=True)
class Template:
    id: str
    sql: str
    limitations: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        # A template is exactly one statement. (Parameterless statements use the simple
        # query protocol, which would accept a batch, so this is checked here.)
        if ";" in self.sql:
            raise ValueError(f"template {self.id} must be a single statement without ';'")


def _age(expr: str) -> str:
    return f"round(extract(epoch FROM clock_timestamp() - {expr})::numeric, 3)"


_CLIENT = "backend_type = 'client backend' AND pid <> pg_backend_pid()"

PROBE = Template(
    "pg.probe.v1",
    """
    SELECT current_setting('server_version') AS server_version,
           current_setting('server_version_num')::int AS server_version_num,
           current_database() AS database,
           current_user AS username,
           current_setting('transaction_read_only') AS transaction_read_only,
           pg_has_role(current_user, 'pg_read_all_stats', 'USAGE') AS can_read_all_stats,
           EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements') AS has_pg_stat_statements
    """,
)

DATABASE_HEALTH = Template(
    "pg.database_health.v1",
    f"""
    SELECT current_database() AS database,
           current_setting('server_version') AS server_version,
           pg_postmaster_start_time() AS started_at,
           {_age("pg_postmaster_start_time()")} AS uptime_seconds,
           current_setting('max_connections')::int AS max_connections,
           current_setting('superuser_reserved_connections')::int AS reserved_connections,
           s.client_connections,
           s.active_sessions,
           s.idle_sessions,
           s.idle_in_transaction_sessions,
           s.sessions_waiting_on_lock,
           s.longest_transaction_seconds,
           (SELECT count(*) FROM pg_stat_activity b
             WHERE cardinality(pg_blocking_pids(b.pid)) > 0) AS blocked_sessions,
           pg_database_size(current_database()) AS database_size_bytes
      FROM (
        SELECT count(*) FILTER (WHERE backend_type = 'client backend') AS client_connections,
               count(*) FILTER (WHERE {_CLIENT} AND state = 'active') AS active_sessions,
               count(*) FILTER (WHERE {_CLIENT} AND state = 'idle') AS idle_sessions,
               count(*) FILTER (WHERE {_CLIENT} AND state IN
                   ('idle in transaction', 'idle in transaction (aborted)')) AS idle_in_transaction_sessions,
               count(*) FILTER (WHERE {_CLIENT} AND wait_event_type = 'Lock') AS sessions_waiting_on_lock,
               coalesce(max({_age("xact_start")}) FILTER (WHERE {_CLIENT}), 0) AS longest_transaction_seconds
          FROM pg_stat_activity
      ) s
    """,
    limitations=(
        "client_connections includes the LemonDBA monitoring connection itself.",
        "Session counts are instance-wide; database_size_bytes is for the connected database.",
    ),
)

ACTIVE_SESSIONS = Template(
    "pg.active_sessions.v1",
    f"""
    SELECT pid, usename AS username, datname AS database, application_name,
           client_addr::text AS client_address, state, wait_event_type, wait_event,
           backend_start, xact_start, query_start, state_change,
           {_age("xact_start")} AS transaction_age_seconds,
           {_age("query_start")} AS query_age_seconds,
           {_age("state_change")} AS state_age_seconds,
           pg_blocking_pids(pid) AS blocked_by_pids,
           left(query, %(text_max)s) AS query
      FROM pg_stat_activity
     WHERE {_CLIENT}
       AND (%(state)s::text IS NULL OR state = %(state)s::text)
       AND (%(min_seconds)s::float8 IS NULL
            OR extract(epoch FROM clock_timestamp() - coalesce(xact_start, state_change))
               >= %(min_seconds)s::float8)
     ORDER BY xact_start NULLS LAST, state_change
     LIMIT %(limit)s
    """,
    limitations=(
        "For idle sessions, `query` is the last statement that ran, not a running statement.",
    ),
)

BLOCKING_CHAINS = Template(
    "pg.blocking_chains.v1",
    f"""
    WITH waiting AS (
        SELECT a.pid, unnest(pg_blocking_pids(a.pid)) AS blocker_pid
          FROM pg_stat_activity a
         WHERE cardinality(pg_blocking_pids(a.pid)) > 0
    )
    SELECT w.pid AS blocked_pid,
           b.usename AS blocked_user,
           b.application_name AS blocked_application,
           b.state AS blocked_state,
           b.wait_event_type AS blocked_wait_event_type,
           b.wait_event AS blocked_wait_event,
           {_age("b.query_start")} AS blocked_wait_seconds,
           left(b.query, %(text_max)s) AS blocked_query,
           w.blocker_pid AS blocking_pid,
           h.usename AS blocking_user,
           h.application_name AS blocking_application,
           h.state AS blocking_state,
           {_age("h.xact_start")} AS blocking_transaction_age_seconds,
           {_age("h.state_change")} AS blocking_state_age_seconds,
           left(h.query, %(text_max)s) AS blocking_last_query,
           (cardinality(pg_blocking_pids(w.blocker_pid)) = 0) AS blocking_pid_is_root
      FROM waiting w
      JOIN pg_stat_activity b ON b.pid = w.pid
      LEFT JOIN pg_stat_activity h ON h.pid = w.blocker_pid
     ORDER BY blocking_pid_is_root DESC, blocked_wait_seconds DESC NULLS LAST, blocked_pid
     LIMIT %(limit)s
    """,
    limitations=(
        "One row per (blocked session, blocking session) pair at collection time.",
        "A session queued behind another waiter for the same lock is also reported as blocked "
        "by that waiter (blocking_pid_is_root = false); root blockers are listed first.",
        "blocked_wait_seconds is measured from the start of the blocked statement.",
        "blocking_last_query is the blocker's most recent statement; an idle-in-transaction "
        "blocker may hold locks taken by earlier statements in the same transaction.",
    ),
)

LOCK_WAITS = Template(
    "pg.lock_waits.v1",
    f"""
    WITH involved AS (
        SELECT pid FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0
        UNION
        SELECT unnest(pg_blocking_pids(pid)) FROM pg_stat_activity
         WHERE cardinality(pg_blocking_pids(pid)) > 0
    )
    SELECT l.pid, a.application_name, a.state, l.locktype, l.mode, l.granted,
           CASE WHEN l.locktype = 'relation'
                 AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
                THEN l.relation::regclass::text END AS relation,
           l.transactionid::text AS transaction_id,
           l.waitstart AS wait_started_at,
           {_age("l.waitstart")} AS wait_seconds
      FROM pg_locks l
      JOIN involved i ON i.pid = l.pid
      LEFT JOIN pg_stat_activity a ON a.pid = l.pid
     WHERE l.locktype IN ('relation', 'transactionid', 'tuple', 'advisory')
     ORDER BY l.granted, l.pid, l.locktype
     LIMIT %(limit)s
    """,
    limitations=(
        "Only locks held or awaited by sessions that are part of a blocking chain are listed.",
        "Relation names are resolved for the connected database only.",
    ),
)

LONG_TRANSACTIONS = Template(
    "pg.long_transactions.v1",
    f"""
    SELECT pid, usename AS username, application_name, state, wait_event_type, wait_event,
           xact_start,
           {_age("xact_start")} AS transaction_age_seconds,
           {_age("state_change")} AS state_age_seconds,
           left(query, %(text_max)s) AS query
      FROM pg_stat_activity
     WHERE {_CLIENT}
       AND xact_start IS NOT NULL
       AND extract(epoch FROM clock_timestamp() - xact_start) >= %(min_seconds)s::float8
     ORDER BY xact_start
     LIMIT %(limit)s
    """,
)

CONNECTION_UTILIZATION = Template(
    "pg.connection_utilization.v1",
    f"""
    SELECT usename AS username, application_name, coalesce(state, 'unknown') AS state,
           count(*) AS sessions,
           max({_age("state_change")}) AS longest_state_age_seconds,
           current_setting('max_connections')::int AS max_connections,
           current_setting('superuser_reserved_connections')::int AS reserved_connections
      FROM pg_stat_activity
     WHERE backend_type = 'client backend'
     GROUP BY usename, application_name, coalesce(state, 'unknown')
     ORDER BY sessions DESC, username, application_name
     LIMIT %(limit)s
    """,
    limitations=("Includes the LemonDBA monitoring connection itself.",),
)

_CONFIG_CATEGORIES: dict[str, tuple[str, ...]] = {
    "connections": (
        "max_connections",
        "superuser_reserved_connections",
        "idle_session_timeout",
        "tcp_keepalives_idle",
    ),
    "locking": (
        "deadlock_timeout",
        "lock_timeout",
        "statement_timeout",
        "idle_in_transaction_session_timeout",
        "log_lock_waits",
        "max_locks_per_transaction",
        "default_transaction_isolation",
    ),
    "memory": ("shared_buffers", "work_mem", "maintenance_work_mem", "effective_cache_size"),
    "logging": (
        "log_min_duration_statement",
        "log_lock_waits",
        "track_activity_query_size",
        "shared_preload_libraries",
    ),
}

CONFIGURATION = Template(
    "pg.configuration.v1",
    """
    SELECT name, setting, unit, source, pending_restart
      FROM pg_settings
     WHERE name = ANY(%(names)s)
     ORDER BY name
    """,
    limitations=(
        "Values are for the monitoring session; role- or database-level overrides that apply "
        "to other sessions are not shown.",
    ),
)

TOP_QUERIES = Template(
    "pg.top_queries.v1",
    """
    SELECT s.queryid::text AS query_id, s.calls,
           round(s.total_exec_time::numeric, 3) AS total_exec_time_ms,
           round(s.mean_exec_time::numeric, 3) AS mean_exec_time_ms,
           round(s.max_exec_time::numeric, 3) AS max_exec_time_ms,
           s.rows, s.shared_blks_hit, s.shared_blks_read,
           (SELECT stats_reset FROM pg_stat_statements_info) AS counters_since,
           left(s.query, %(text_max)s) AS query
      FROM pg_stat_statements s
     WHERE s.dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
     ORDER BY CASE %(order_by)s::text
                WHEN 'total_time' THEN s.total_exec_time
                WHEN 'mean_time' THEN s.mean_exec_time
                ELSE s.calls::float8 END DESC
     LIMIT %(limit)s
    """,
    limitations=(
        "Counters are cumulative since `counters_since`; they are totals, not rates. Compare "
        "two collections to measure activity over an interval.",
    ),
)

TABLE_STATISTICS = Template(
    "pg.table_statistics.v1",
    """
    SELECT schemaname AS schema, relname AS "table", n_live_tup AS estimated_live_rows,
           n_dead_tup AS estimated_dead_rows, seq_scan, seq_tup_read, idx_scan,
           n_tup_ins, n_tup_upd, n_tup_del, last_autovacuum, last_autoanalyze,
           pg_total_relation_size(relid) AS total_size_bytes
      FROM pg_stat_user_tables
     WHERE (%(schema)s::text IS NULL OR schemaname = %(schema)s::text)
       AND (%(table)s::text IS NULL OR relname = %(table)s::text)
     ORDER BY pg_total_relation_size(relid) DESC
     LIMIT %(limit)s
    """,
    limitations=(
        "Scan and tuple counters are cumulative since the last statistics reset, not rates.",
        "A sequential scan is not by itself a problem; judge it against table size and query.",
    ),
)

INDEX_STATISTICS = Template(
    "pg.index_statistics.v1",
    """
    SELECT s.schemaname AS schema, s.relname AS "table", s.indexrelname AS "index",
           s.idx_scan, s.idx_tup_read, s.idx_tup_fetch,
           pg_relation_size(s.indexrelid) AS index_size_bytes,
           i.indisunique AS is_unique, i.indisprimary AS is_primary, i.indisvalid AS is_valid
      FROM pg_stat_user_indexes s
      JOIN pg_index i ON i.indexrelid = s.indexrelid
     WHERE (%(schema)s::text IS NULL OR s.schemaname = %(schema)s::text)
       AND (%(table)s::text IS NULL OR s.relname = %(table)s::text)
     ORDER BY pg_relation_size(s.indexrelid) DESC
     LIMIT %(limit)s
    """,
    limitations=(
        "idx_scan is cumulative since the last statistics reset. An index with few scans is "
        "not necessarily unused: it may enforce a constraint or serve rare workloads.",
    ),
)

STORAGE_UTILIZATION = Template(
    "pg.storage_utilization.v1",
    """
    SELECT n.nspname AS schema, c.relname AS "table",
           pg_table_size(c.oid) AS table_size_bytes,
           pg_indexes_size(c.oid) AS indexes_size_bytes,
           pg_total_relation_size(c.oid) AS total_size_bytes,
           pg_database_size(current_database()) AS database_size_bytes
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p', 'm')
       AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%%'
     ORDER BY pg_total_relation_size(c.oid) DESC
     LIMIT %(limit)s
    """,
    limitations=(
        "Sizes are for the connected database. Free space on the server's volume is not "
        "visible through SQL and is not reported.",
    ),
)

_NEEDS_ALL_STATS = {
    Operation.ACTIVE_SESSIONS,
    Operation.BLOCKING_CHAINS,
    Operation.LOCK_WAITS,
    Operation.LONG_TRANSACTIONS,
    Operation.CONNECTION_UTILIZATION,
    Operation.TOP_QUERIES,
}

Handler = Callable[[Mapping[str, Any]], tuple[Template, dict[str, Any]]]


def _json_safe(value: Any) -> Any:
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    if isinstance(value, dt.datetime):
        if value.tzinfo is not None:
            value = value.astimezone(dt.UTC)
        return value.isoformat()
    if isinstance(value, (dt.date, dt.time)):
        return value.isoformat()
    if isinstance(value, dt.timedelta):
        return value.total_seconds()
    if isinstance(value, (ipaddress.IPv4Address, ipaddress.IPv6Address)):
        return str(value)
    if isinstance(value, (bytes, bytearray, memoryview)):
        return f"<binary {len(value)} bytes>"
    if isinstance(value, (list, tuple)):
        return [_json_safe(v) for v in value]
    if isinstance(value, dict):
        return {str(k): _json_safe(v) for k, v in value.items()}
    return str(value)


class PostgresConnector(Connector):
    engine: ClassVar[str] = "postgresql"

    # --- connection --------------------------------------------------------

    def _connect(self) -> psycopg.Connection[DictRow]:
        limits = self.limits
        options = (
            "-c default_transaction_read_only=on "
            f"-c statement_timeout={limits.statement_timeout_ms} "
            f"-c lock_timeout={limits.lock_timeout_ms} "
            "-c idle_in_transaction_session_timeout=30000"
        )
        conninfo = make_conninfo(
            host=self.target.host,
            port=self.target.port,
            dbname=self.target.database,
            user=self.target.username,
            password=self._password,
            sslmode=self.target.sslmode,
            connect_timeout=limits.connect_timeout_seconds,
            application_name="lemondba",
            options=options,
        )
        # pyright resolves psycopg.connect to the tuple-row overload; the runtime type is
        # Connection[DictRow] because of row_factory.
        conn = psycopg.connect(
            conninfo,
            autocommit=False,
            row_factory=dict_row,  # pyright: ignore[reportArgumentType]
        )
        return cast("psycopg.Connection[DictRow]", conn)

    def _execute_sync(
        self,
        template: Template,
        params: Mapping[str, Any],
        max_rows: int,
        holder: list[psycopg.Connection[DictRow]],
    ) -> tuple[list[dict[str, Any]], bool]:
        try:
            conn = self._connect()
        except psycopg.OperationalError as exc:
            raise ConnectorError(f"connection failed: {self._clean(exc)}") from None
        holder.append(conn)
        try:
            with conn.cursor() as cur:
                # Must be the first statement of the transaction.
                cur.execute("SET TRANSACTION READ ONLY")
                cur.execute(template.sql, dict(params))  # pyright: ignore[reportArgumentType]
                rows = cur.fetchmany(max_rows + 1)
            truncated = len(rows) > max_rows
            return [_json_safe(r) for r in rows[:max_rows]], truncated
        except pg_errors.QueryCanceled:
            raise DiagnosticTimeout(
                f"{template.id} exceeded its execution limit and was cancelled"
            ) from None
        except pg_errors.InsufficientPrivilege as exc:
            raise CapabilityError(template.id, self._clean(exc), "unauthorized") from None
        except (
            pg_errors.UndefinedTable,
            pg_errors.UndefinedFunction,
            pg_errors.UndefinedColumn,
            pg_errors.UndefinedObject,
            pg_errors.ObjectNotInPrerequisiteState,
        ) as exc:
            raise CapabilityError(template.id, self._clean(exc), "unsupported") from None
        except psycopg.OperationalError as exc:
            raise ConnectorError(f"connection lost: {self._clean(exc)}") from None
        except psycopg.Error as exc:
            raise ConnectorError(f"{template.id} failed: {self._clean(exc)}") from None
        finally:
            with contextlib.suppress(Exception):
                conn.rollback()
            with contextlib.suppress(Exception):
                conn.close()

    def _clean(self, exc: BaseException) -> str:
        text = " ".join(str(exc).split())
        if self._password:
            text = text.replace(self._password, "[REDACTED]")
        return redact_secrets(text)[:500]

    async def _run(
        self, template: Template, params: Mapping[str, Any], max_rows: int | None = None
    ) -> QueryResult:
        limit = min(max_rows or self.limits.max_rows, self.limits.max_rows)
        holder: list[psycopg.Connection[DictRow]] = []
        deadline = (
            self.limits.statement_timeout_ms / 1000 + self.limits.connect_timeout_seconds + 2.0
        )
        started = time.perf_counter()
        try:
            rows, truncated = await asyncio.wait_for(
                asyncio.to_thread(self._execute_sync, template, params, limit, holder),
                timeout=deadline,
            )
        except (TimeoutError, asyncio.CancelledError) as exc:
            # The worker thread cannot be interrupted; cancel the statement server-side.
            for conn in holder:
                with contextlib.suppress(Exception):
                    conn.cancel()
            if isinstance(exc, asyncio.CancelledError):
                raise
            raise DiagnosticTimeout(f"{template.id} exceeded the client deadline") from None
        duration_ms = round((time.perf_counter() - started) * 1000, 2)
        return QueryResult(
            template_id=template.id,
            rows=rows,
            truncated=truncated,
            duration_ms=duration_ms,
            limitations=list(template.limitations),
        )

    # --- Connector interface --------------------------------------------

    async def _probe(self) -> dict[str, Any]:
        result = await self._run(PROBE, {})
        return result.rows[0]

    async def test_connection(self) -> ConnectionInfo:
        row = await self._probe()
        return ConnectionInfo(
            engine=self.engine,
            engine_version=str(row["server_version"]),
            database=str(row["database"]),
            username=str(row["username"]),
            read_only_enforced=row["transaction_read_only"] == "on",
        )

    async def capabilities(self) -> list[CapabilityStatus]:
        row = await self._probe()
        version_num = int(row["server_version_num"])
        statuses: list[CapabilityStatus] = []
        for op in Operation:
            if version_num < MIN_VERSION_NUM:
                statuses.append(
                    CapabilityStatus(
                        op,
                        False,
                        f"PostgreSQL 14 or newer is required; found {row['server_version']}",
                        "unsupported",
                    )
                )
            elif op is Operation.TOP_QUERIES and not row["has_pg_stat_statements"]:
                statuses.append(
                    CapabilityStatus(
                        op,
                        False,
                        "the pg_stat_statements extension is not installed in this database",
                        "unsupported",
                    )
                )
            elif op in _NEEDS_ALL_STATS and not row["can_read_all_stats"]:
                statuses.append(
                    CapabilityStatus(
                        op,
                        True,
                        "the monitoring role is not a member of pg_monitor / pg_read_all_stats; "
                        "details of other roles' sessions and statements are hidden",
                        "limited",
                    )
                )
            else:
                statuses.append(CapabilityStatus(op, True))
        return statuses

    async def collect(self, operation: Operation, params: Mapping[str, Any]) -> QueryResult:
        handler = self._handlers().get(operation)
        if handler is None:
            raise CapabilityError(
                operation.value, "not implemented by the PostgreSQL connector", "unsupported"
            )
        template, sql_params = handler(params)
        return await self._run(template, sql_params, sql_params.get("limit"))

    # --- operation -> template --------------------------------------------

    def _handlers(self) -> dict[Operation, Handler]:
        text_max = self.limits.query_text_max_chars

        def limit(params: Mapping[str, Any], default: int = 25) -> int:
            return min(int(params.get("limit") or default), self.limits.max_rows)

        def health(_: Mapping[str, Any]) -> tuple[Template, dict[str, Any]]:
            return DATABASE_HEALTH, {}

        def sessions(p: Mapping[str, Any]) -> tuple[Template, dict[str, Any]]:
            return ACTIVE_SESSIONS, {
                "state": p.get("state"),
                "min_seconds": p.get("min_duration_seconds"),
                "limit": limit(p),
                "text_max": text_max,
            }

        def blocking(p: Mapping[str, Any]) -> tuple[Template, dict[str, Any]]:
            return BLOCKING_CHAINS, {"limit": limit(p, 50), "text_max": text_max}

        def locks(p: Mapping[str, Any]) -> tuple[Template, dict[str, Any]]:
            return LOCK_WAITS, {"limit": limit(p, 50)}

        def long_tx(p: Mapping[str, Any]) -> tuple[Template, dict[str, Any]]:
            return LONG_TRANSACTIONS, {
                "min_seconds": float(p.get("min_duration_seconds") or 60),
                "limit": limit(p),
                "text_max": text_max,
            }

        def connections(p: Mapping[str, Any]) -> tuple[Template, dict[str, Any]]:
            return CONNECTION_UTILIZATION, {"limit": limit(p, 50)}

        def configuration(p: Mapping[str, Any]) -> tuple[Template, dict[str, Any]]:
            category = p.get("category") or "all"
            if category == "all":
                names = sorted({n for group in _CONFIG_CATEGORIES.values() for n in group})
            else:
                names = list(_CONFIG_CATEGORIES[category])
            return CONFIGURATION, {"names": names}

        def top_queries(p: Mapping[str, Any]) -> tuple[Template, dict[str, Any]]:
            return TOP_QUERIES, {
                "order_by": p.get("order_by") or "total_time",
                "limit": limit(p, 10),
                "text_max": text_max,
            }

        def table_stats(p: Mapping[str, Any]) -> tuple[Template, dict[str, Any]]:
            return TABLE_STATISTICS, {
                "schema": p.get("schema_name"),
                "table": p.get("table_name"),
                "limit": limit(p),
            }

        def index_stats(p: Mapping[str, Any]) -> tuple[Template, dict[str, Any]]:
            return INDEX_STATISTICS, {
                "schema": p.get("schema_name"),
                "table": p.get("table_name"),
                "limit": limit(p),
            }

        def storage(p: Mapping[str, Any]) -> tuple[Template, dict[str, Any]]:
            return STORAGE_UTILIZATION, {"limit": limit(p)}

        return {
            Operation.DATABASE_HEALTH: health,
            Operation.ACTIVE_SESSIONS: sessions,
            Operation.BLOCKING_CHAINS: blocking,
            Operation.LOCK_WAITS: locks,
            Operation.LONG_TRANSACTIONS: long_tx,
            Operation.CONNECTION_UTILIZATION: connections,
            Operation.CONFIGURATION: configuration,
            Operation.TOP_QUERIES: top_queries,
            Operation.TABLE_STATISTICS: table_stats,
            Operation.INDEX_STATISTICS: index_stats,
            Operation.STORAGE_UTILIZATION: storage,
        }
