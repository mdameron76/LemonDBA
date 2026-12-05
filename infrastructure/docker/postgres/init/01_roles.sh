#!/bin/bash
# Roles for the LemonDBA demo database.
#
#   lemondba_monitor   what LemonDBA connects as: read-only, pg_monitor, and deliberately
#                      NO privileges on the application schema. Diagnostics come from
#                      catalogs and statistics views, not from application rows.
#                      The role's privileges are the security boundary. Read-only
#                      transaction mode is a second guard, not a substitute: a session can
#                      switch it off, so the role must not be able to write anything.
#   lemondba_workload  used only by the synthetic scenario generator in this demo.
set -euo pipefail

: "${LEMONDBA_DEMO_MONITOR_PASSWORD:?must be set}"
: "${LEMONDBA_DEMO_WORKLOAD_PASSWORD:?must be set}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v monitor_password="$LEMONDBA_DEMO_MONITOR_PASSWORD" \
  -v workload_password="$LEMONDBA_DEMO_WORKLOAD_PASSWORD" \
  -v db="$POSTGRES_DB" <<'SQL'
-- By default every role may create temporary tables in a database. Nothing here needs it.
REVOKE TEMPORARY ON DATABASE :"db" FROM PUBLIC;

CREATE ROLE lemondba_monitor LOGIN PASSWORD :'monitor_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 5;
GRANT pg_monitor TO lemondba_monitor;
ALTER ROLE lemondba_monitor SET default_transaction_read_only = on;
ALTER ROLE lemondba_monitor SET statement_timeout = '10s';
ALTER ROLE lemondba_monitor SET lock_timeout = '2s';

CREATE ROLE lemondba_workload LOGIN PASSWORD :'workload_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 45;

CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
SQL
