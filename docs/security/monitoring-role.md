# Creating a monitoring role (PostgreSQL)

LemonDBA should connect with a role that can read statistics and nothing else. The role's
privileges are what keep LemonDBA read-only; the read-only transaction mode it also uses is
a second guard, not the boundary.

```sql
-- Run as a superuser or a role with CREATEROLE.
CREATE ROLE lemondba_monitor LOGIN PASSWORD '<generate a strong password>'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 5;

-- Read access to statistics views, settings and other sessions' activity.
GRANT pg_monitor TO lemondba_monitor;

-- Defaults for every session of this role.
ALTER ROLE lemondba_monitor SET default_transaction_read_only = on;
ALTER ROLE lemondba_monitor SET statement_timeout = '10s';
ALTER ROLE lemondba_monitor SET lock_timeout = '2s';

-- PostgreSQL lets every role create temporary tables by default. Remove that if nothing
-- else in the database relies on it (check first: this affects all roles).
REVOKE TEMPORARY ON DATABASE <your_database> FROM PUBLIC;
```

Do **not** grant the role `SELECT` on application tables, membership in `pg_read_all_data`,
or `pg_signal_backend`. LemonDBA does not need them.

Optional, for statement statistics:

```sql
-- postgresql.conf: shared_preload_libraries = 'pg_stat_statements'  (restart required)
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
```

Without it, `get_top_queries` reports an explicit "unsupported" capability rather than an
empty result.

## Giving LemonDBA the password

LemonDBA stores a reference, not the password. Choose a name and provide the value through
the environment or a mounted secret file:

```bash
# environment
LEMONDBA_SECRET_ORDERS_DB='...'

# or a file: /run/secrets/LEMONDBA_SECRET_ORDERS_DB
```

Then register the target with `secret_ref` set to `LEMONDBA_SECRET_ORDERS_DB`.

## What the tests show

`tests/integration/test_postgres_connector.py` connects as the demo monitoring role with
read-only mode deliberately switched off and confirms it still cannot update, delete,
create tables, schemas or temporary tables, read application rows, read server files or run
programs.
