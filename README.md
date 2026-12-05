# LemonDBA

**When life gives you database problems, make Lemonade.**

LemonDBA is an open-source, local-first database reliability engineering platform. It
collects diagnostic evidence from your databases through approved read-only tools, and uses
a model running on your own machine (served by [Lemonade](https://lemonade-server.ai)) to
investigate problems and explain them with citations to that evidence.

It is not a chatbot and it does not turn text into SQL. The model never gets a SQL tool,
never sees credentials, and never changes a database.

> **Project status: early alpha (Phase 1).** The deterministic pipeline is implemented and
> tested against real PostgreSQL. AI investigation has been run end to end against a live
> Lemonade server with one small model on one CPU-class Windows machine; it has not been
> tried on AMD NPU or GPU hardware or on Linux. See [Status](#status).

## What it does

- **Deterministic diagnostics first.** Sessions, blocking chains, locks, long transactions,
  connections, configuration, statement statistics, table/index/storage statistics. These
  work with no model at all.
- **Evidence for everything.** Each diagnostic run is stored as an evidence record with its
  query template, parameters, timing, row count, limitations and a content hash.
- **Bounded AI investigation.** A fixed state machine (triage, plan, collect, analyse,
  verify) with limits on time, iterations, tool calls and tokens. Cancellable at any point.
- **Checked conclusions.** Every claim must cite stored evidence. Citations and session ids
  are verified deterministically; an independent model pass can only lower a claim's
  standing. An unsupported root cause is withheld.
- **Local only.** Strict local mode refuses any model whose local execution cannot be
  verified. There is no cloud fallback, no telemetry and no account.
- **Humans decide.** Recommendations are export-only. Approvals are recorded and execute
  nothing.

## Architecture

```mermaid
flowchart LR
    UI[Web console] -->|REST + SSE| API[FastAPI v1]
    API --> Juice[Juice<br/>investigation engine]
    Juice --> Squeeze[Squeeze<br/>inference runtime]
    Squeeze -->|OpenAI-compatible API<br/>localhost only| Lemonade[(Lemonade<br/>on the host)]
    Juice -->|tool requests| Zest[Zest<br/>registry, policy, rules]
    API --> Zest
    Zest -->|fixed operations| Peel[Peel<br/>connectors]
    Peel -->|read-only templates| DB[(Monitored database)]
    Zest --> Pulp[Pulp<br/>evidence + verifier]
    Juice --> Pulp
    Pulp --> Store[(SQLite store)]
```

| Component | Role |
| --- | --- |
| **Peel** | Connector framework. Callers pass an operation and typed values; SQL lives only in fixed templates. |
| **Zest** | Deterministic diagnostic engine: tool registry, policy engine, executor and rules. |
| **Pulp** | Evidence collection, storage, redaction and verification. |
| **Squeeze** | AI inference through Lemonade, the local-model policy, and inference metrics. |
| **Juice** | Investigation orchestration: the bounded state machine and agent roles. |
| **Seed** | Ontology and knowledge graph. *Planned.* |

## Quick start

Requirements: Docker with Compose. Lemonade is optional; without it you get deterministic
diagnostics only.

```bash
git clone https://github.com/mdameron76/LemonDBA.git
cd LemonDBA
docker compose up -d --build
```

- Web console: <http://127.0.0.1:8410>
- API and interactive docs: <http://127.0.0.1:8400/api/docs>

The stack includes a synthetic PostgreSQL database (generated data only) that is registered
automatically as `demo-postgres`.

### Run the live blocking demo (Scenario A)

```bash
./scripts/demo.sh blocking-start     # Windows: ./scripts/demo.ps1 blocking-start
./scripts/demo.sh investigate
./scripts/demo.sh blocking-stop      # reset; the scenario rolls back, no data changes
```

One session opens a transaction, updates an inventory row and goes idle. Two more sessions
then wait for that row. LemonDBA reports the root blocker, the sessions behind it and how
long they have waited, each linked to the evidence it came from.

### Enable AI investigation with Lemonade

Install Lemonade on the host, pull a tool-capable model, and LemonDBA will find it:

```bash
lemonade pull Qwen3-4B-Instruct-2507-GGUF
```

Details, Linux networking and an offline verification procedure are in
[docs/lemonade.md](docs/lemonade.md).

## Supported engines

| Engine | Status |
| --- | --- |
| PostgreSQL 14+ | Implemented; integration-tested against PostgreSQL 17 |
| SQL Server | Planned |
| MySQL | Planned |

An engine is listed as supported only once its connector has passing integration tests.

## Status

Verified by automated tests on 2026-12-05 (Windows 11, Docker Desktop, PostgreSQL 17.12):

- 112 unit tests: policy, redaction, secrets, rules, verifier, Lemonade provider contract,
  local-model policy, investigation engine, HTTP API, migrations.
- 34 integration tests against real PostgreSQL, including every diagnostic template, write
  rejection, privilege boundaries, timeouts and the live blocking scenario end to end.
- 173 web console tests: API client, type contract against `docs/api/openapi.json`,
  evidence viewer, timeline, status mapping, mock labelling, theme contrast (WCAG AA).
- The web console was exercised by hand in a browser against the running stack: all pages,
  a health snapshot, and a live blocking investigation with its timeline, evidence and
  report export. There are no automated browser (Playwright) tests yet.

Verified against a live Lemonade server on 2026-12-05 (Lemonade Server 2026.50.5, llama.cpp
Vulkan backend, `Qwen3-4B-Instruct-2507-GGUF`, Intel i7-1255U with integrated graphics,
mock provider disabled, strict local mode on):

- The four live tests pass: server status and model discovery, local-model resolution, a
  real tool call, and a full investigation against the demo database.
- Scenario A through the running stack: the model planned, requested diagnostics through
  the tool registry, and named the idle-in-transaction blocker and both waiting sessions.
  Every citation resolved to stored evidence. The result was rated `partially_supported`.
- One investigation took about ten minutes on this machine (roughly 5 tokens per second).
  That is an observation from two runs, not a benchmark.

Not yet verified:

- AMD NPU or GPU hardware, and any other model. No performance figures are published.
- Linux and macOS hosts (networking between containers and a host-bound Lemonade).
- Offline operation (the procedure in [docs/lemonade.md](docs/lemonade.md) has not been
  carried out).

The mock inference provider exists for automated tests only. It is disabled by default,
every result it produces is labelled **MOCK INFERENCE**, and it is not a demonstration of
AI capability.

## Security model in brief

- The monitoring role's privileges are the boundary: `pg_monitor`, no access to application
  tables. Read-only transaction mode, statement and lock timeouts and row limits are
  additional guards.
- Credentials are referenced by name (`LEMONDBA_SECRET_<NAME>`) and resolved from the
  environment or `/run/secrets`. They are never stored, logged or returned by the API.
- SQL literals are redacted from captured statements before evidence is stored or shown to
  a model.
- Database content is treated as untrusted data in prompts, and the model can only request
  approved, typed, read-only tools.
- The API has no authentication and binds to `127.0.0.1`. Do not expose it.

Full details: [SECURITY.md](SECURITY.md) and [docs/security](docs/security).

## Development

```bash
# API
cd apps/api
uv sync
uv run ruff format --check . && uv run ruff check . && uv run pyright
uv run pytest tests/unit
docker compose up -d demo-postgres && uv run pytest -m integration
uv run pytest -m live_lemonade        # needs a running Lemonade server

# Web
cd apps/web
npm ci && npm run lint && npm run typecheck && npm test && npm run build
```

See [CONTRIBUTING.md](CONTRIBUTING.md), [AGENTS.md](AGENTS.md) and
[docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md).

## Benchmarks

LemonDBA records metrics for every investigation (latency, token counts when the server
reports them, tool-call and structured-output validity, citation validity). No benchmark
results are published yet. The method is described in
[docs/benchmarks/methodology.md](docs/benchmarks/methodology.md); numbers will only be
published from measured runs, with the hardware and model identified.

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Third-party licences are
reviewed in [docs/third-party-licenses.md](docs/third-party-licenses.md).

## Acknowledgment

LemonDBA is built for the AMD Lemonade Developer Challenge and uses the open-source
Lemonade server for local inference. It is an independent project. It is not affiliated
with, sponsored by or endorsed by AMD. AMD, Ryzen and Lemonade are names of their
respective owners.
