# Security

LemonDBA connects to databases and runs a language model next to them, so its security
model is part of the product. This page states what is enforced, where, and what is not
protected. The threat model is in [docs/security/threat-model.md](docs/security/threat-model.md).

## Reporting a vulnerability

Please use GitHub private vulnerability reporting on this repository where it is enabled
(Security > Report a vulnerability); otherwise contact the maintainer through their GitHub
profile. Do not open a public issue for a security problem.

## What LemonDBA enforces

### Monitored databases

| Control | Where | Tested by |
| --- | --- | --- |
| No SQL from callers: connectors expose fixed operations; SQL exists only as single-statement templates with bound parameters | `lemondba/peel` | `tests/integration/test_postgres_connector.py` |
| Read-only transactions (`SET TRANSACTION READ ONLY`, `default_transaction_read_only=on`), always rolled back | `peel/postgres.py` | same |
| Server-side statement and lock timeouts, client deadline with server-side cancel | `peel/postgres.py` | same |
| Row limit with truncation reported | `peel/postgres.py` | same |
| Per-database rate limit and concurrency limit | `security/policy.py`, `zest/executor.py` | `tests/unit/test_policy_and_executor.py` |

**The monitoring role's privileges are the security boundary.** Read-only transaction mode
can be switched off by the session that set it, so it guards against mistakes; it does not
contain a role that is allowed to write. Give LemonDBA a role that cannot write anything
and cannot read application data. See
[docs/security/monitoring-role.md](docs/security/monitoring-role.md).

### The model

| Control | Where |
| --- | --- |
| The model has no SQL tool, no shell, no file access and no HTTP access. It can only request tools from the registry | `zest/tools.py` |
| Every request passes the policy engine: known tool, permitted role, strict typed parameters (unknown fields rejected), tool budget, repeat limit, rate limit | `security/policy.py` |
| Denied requests are recorded and never reach the database | `zest/executor.py` |
| Database-derived text reaches prompts only inside delimited, escaped data blocks | `juice/prompts.py` |
| Conclusions are verified against stored evidence; unsupported root causes are withheld | `pulp/verifier.py`, `juice/engine.py` |
| Investigations are bounded in time, iterations, tool calls and tokens, and can be cancelled | `juice/engine.py` |

The prompt instruction to ignore instructions inside data is a courtesy, not the control.
The control is that there is nothing dangerous the model can be talked into doing.

### Credentials

- Targets store a secret *reference* (`LEMONDBA_SECRET_<NAME>`), never a password. The
  reference is restricted to that namespace so the API cannot be used to read arbitrary
  environment variables.
- Secrets are resolved from the environment or `/run/secrets` at connection time.
- The API rejects unknown fields on target creation, so a client that sends `password` gets
  an error rather than a false sense that it was stored.
- Passwords are stripped from connector error messages and from logs.

### Data sent to the model

- Statement text captured from the database has its literals replaced with `?` before it is
  stored or shown to a model, because literals are where application data appears.
- Strict local mode (default) refuses any model whose local execution cannot be verified.
  There is no cloud fallback.

### Remediation

Recommendations are text for a human. No endpoint executes anything on a monitored
database. Approval records are stored for the audit trail and trigger nothing.

## What LemonDBA does not protect

- **No authentication.** The API and web console have none. They bind to `127.0.0.1` in
  the provided Compose file. Anyone who can reach the port can read evidence and start
  investigations. Do not publish these ports; put an authenticating proxy in front if you
  need remote access.
- **Evidence is stored unencrypted** in the local SQLite database. Redaction removes
  statement literals; it does not remove object names, user names or application names.
- **Redaction is best-effort.** It is a tokenizer, not a parser.
- **The demo credentials in `docker-compose.yml` are public.** They protect a synthetic
  database bound to localhost. Never reuse them.
- **Lemonade is outside LemonDBA's control.** LemonDBA verifies what the server reports
  about a model; it cannot audit the server. See `docs/lemonade.md` for an offline check.

## Telemetry

LemonDBA sends no analytics or usage data anywhere. FastAPI ships OpenTelemetry
instrumentation; it exports nothing unless `FASTAPI_OTEL_AUTO_CONFIGURE` or OTLP exporter
variables are set, and LemonDBA does not set them.
