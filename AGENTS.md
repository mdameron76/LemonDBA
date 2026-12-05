# AGENTS.md

Guidance for AI coding agents (and humans) working in this repository.

## What this project is

LemonDBA is a local-first database reliability engineering platform. Read
[README.md](README.md) and [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md)
first. Component names: Peel (connectors), Zest (deterministic diagnostics), Pulp
(evidence), Squeeze (inference), Juice (investigation), Seed (knowledge graph, planned).

## Layout

```
apps/api/src/lemondba/   Python package (peel, zest, pulp, squeeze, juice, security, store, api)
apps/api/tests/unit/     no external services
apps/api/tests/integration/   real PostgreSQL (marker: integration), real Lemonade (marker: live_lemonade)
apps/web/                React + TypeScript console
demo/workloads/          synthetic scenario generator (never imported by the application)
infrastructure/docker/   Dockerfiles and the demo database init scripts
docs/                    plan, ADRs, security, Lemonade guide, OpenAPI document
scripts/                 demo helpers, OpenAPI export
```

## Commands

```bash
# API (from apps/api)
uv sync
uv run ruff format . && uv run ruff check . && uv run pyright
uv run pytest tests/unit
docker compose up -d demo-postgres && uv run pytest -m integration
uv run python ../../scripts/export_openapi.py     # after any API change

# Web (from apps/web)
npm ci && npm run lint && npm run typecheck && npm test && npm run build

# Whole stack (from the repository root)
docker compose up -d --build
```

All of these must pass before a change is done. Say which ones you actually ran.

## Rules that must not be broken

1. **No SQL from outside a connector.** Tools map to `Operation`s; SQL lives only in
   `Template`s inside `lemondba/peel/<engine>.py`, one statement each, parameters bound.
   Never add a tool, endpoint or MCP method that accepts SQL, a shell command, a file path
   or a URL.
2. **Every database access goes through `ToolExecutor.execute`.** That is where policy,
   limits, redaction, evidence and audit happen.
3. **Never fabricate.** No invented evidence, metrics, pids, benchmark numbers or hardware
   readings. Unknown is `null` and is shown as unavailable. Mock inference is for tests
   only and must stay labelled.
4. **Model output and database content are untrusted input.** Validate model output with
   strict schemas. Put database-derived text in prompts only through
   `prompts.data_block`.
5. **Local only.** The only inference client is the Lemonade provider. Do not add another
   provider, a cloud fallback, analytics or any call to an external service.
6. **No secrets in the store, API, logs or repository.** Targets hold a `secret_ref`.
7. **Recommendations are never executed.** Approvals are records.
8. **Do not claim support that is not tested.** A database engine is "supported" only with
   passing integration tests. Unsupported operations raise `CapabilityError`; they do not
   return empty success.
9. **The scenario generator never touches a user-configured connection.**
10. Synthetic or publicly licensed data only. No proprietary code, production data or
    confidential material.

## Conventions

- Python 3.12, full type hints, `ruff` and `pyright` clean. Prefer small modules and plain
  functions; do not add packages or abstraction layers without a present need.
- New behaviour comes with a test that would fail without it. Security properties get a
  test that attacks them.
- Timestamps are UTC. Identifiers come from `core.util.new_id`.
- Changing the API means regenerating `docs/api/openapi.json` (a test checks it).
- Changing a table means a new Alembic migration (a test compares models and migrations).
- Record significant decisions as an ADR in `docs/adr`.
- Verify external APIs and CLI commands (Lemonade especially) against current
  documentation or the installed version, and mark anything unverified as such.
- Commit in small, meaningful steps. Never force-push, commit secrets or publish
  unmeasured performance claims.
