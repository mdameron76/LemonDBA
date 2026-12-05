# LemonDBA implementation plan

Status as of 2026-12-05. This is the working plan for the repository; it is updated as
milestones land. "Verified" means a command was run and its result observed, not that code
was written.

## Product in one paragraph

LemonDBA is a local-first database reliability engineering platform. Deterministic
diagnostics collect evidence from a monitored database through approved, typed, read-only
tools. A local model served by AMD Lemonade plans an investigation, requests more of those
tools, and writes an assessment in which every claim cites stored evidence. A verifier
checks the citations. Humans decide what to do; LemonDBA never changes a monitored
database.

## Components

| Name | Responsibility | Package |
| --- | --- | --- |
| **Peel** | Connector framework: one interface per engine, fixed query templates | `lemondba.peel` |
| **Zest** | Deterministic diagnostic engine: tool registry, policy, executor, rules | `lemondba.zest`, `lemondba.security` |
| **Pulp** | Evidence collection, storage, redaction and verification | `lemondba.pulp` |
| **Squeeze** | AI inference: Lemonade provider, local-model policy, metrics | `lemondba.squeeze` |
| **Juice** | Investigation orchestration: bounded state machine, agent roles | `lemondba.juice` |
| **Seed** | Ontology and knowledge graph | planned (Phase 2) |

## Milestones

### Phase 0 - foundation (done)

- Repository scaffold, Apache-2.0 licence, monorepo layout, Docker Compose stack.
- Environment inspection and Lemonade research against current documentation.
- Architecture decisions recorded in `docs/adr`.

### Phase 1 - vertical slice (in progress; highest priority)

| Item | State |
| --- | --- |
| Synthetic PostgreSQL demo database in Docker | Verified |
| Secure connectivity: secrets by reference, read-only role, timeouts, row limits | Verified against PostgreSQL 17 |
| Blocking and session diagnostics (11 tools) | Verified against PostgreSQL 17 |
| Tool registry and policy engine | Verified (unit tests) |
| Evidence store with content hashes and redaction | Verified |
| Bounded supervisor with limits and cancellation | Verified with scripted models |
| Evidence-linked results and citation verification | Verified with scripted models |
| Scenario A (live blocking) detected and investigated end to end | Verified on the deterministic path and with the test mock |
| Lemonade provider (discovery, streaming tool calls, metrics, strict local policy) | Verified against Lemonade Server 2026.50.5 on Windows (live tests pass). One defect found and fixed: prompts were budgeted to the model's maximum context instead of the context it was loaded with |
| Scenario A with a real local model | Verified once with `Qwen3-4B-Instruct-2507-GGUF` on a CPU-class machine: correct root cause, all citations valid, rated `partially_supported`, about ten minutes. Not yet run on AMD NPU or GPU hardware |
| Investigation workspace UI | Implemented (`apps/web`); unit and contract tested; checked by hand in a browser against the live stack and Scenario A. No automated browser tests yet |

Exit criteria for Phase 1: the 17-step MVP acceptance workflow passes with a real model
served by Lemonade, with the mock provider disabled.

### Phase 2 - depth

- Seed: knowledge graph of the monitored database (NetworkX, snapshot table, graph view).
- Scenarios B to E: missing index, long transaction and bloat, connection exhaustion,
  configuration drift. `shop.order_items(product_id)` is already left unindexed for B.
- Execution-plan diagnostics (`EXPLAIN` without `ANALYZE`, behind an explicit policy).
- Benchmark suite: scenarios with ground truth, deterministic baseline versus AI-assisted,
  JSON/CSV/Markdown export.

### Phase 3 - breadth

- SQL Server and MySQL connectors, each with integration tests before any support claim.
- MCP server, disabled by default, exposing the same approved tools and nothing else.
- Playwright end-to-end tests.

### Phase 4 - hardening

- Authentication and roles for multi-user deployment.
- PostgreSQL as the application store.
- Release packaging, signed images, upgrade notes.

## Dependencies between items

- Everything AI-related depends on a reachable Lemonade server with a tool-capable local
  model. Nothing else does: the platform is designed to be useful without it.
- The benchmark suite depends on the per-investigation metrics already recorded in
  `benchmark_runs`.
- New connectors depend only on `lemondba.peel.base`; the tool registry, policy engine,
  evidence store and investigation engine are engine-neutral.

## Risks

| Risk | Mitigation |
| --- | --- |
| Lemonade's API differs from its documentation in details (response fields, streaming of tool calls, usage reporting) | The provider tolerates missing optional fields and degrades when optional parameters are rejected; `tests/integration/test_live_lemonade.py` is the compatibility check to run first |
| Small local models produce malformed tool calls or JSON | Typed tool schemas, strict validation, one repair attempt, deterministic fallback, and metrics that record how often each happens |
| A model states something the evidence does not show | Deterministic citation and session-id checks, an independent verification pass that can only lower a claim, withheld root causes |
| Prompt injection through database content | Database-derived text is delimited and escaped; more importantly the model can only request approved read-only tools, so there is nothing harmful to redirect it to |
| Docker on Linux cannot reach a loopback-bound Lemonade | Documented in `docs/lemonade.md`; not yet verified on Linux |
| Development machine has no AMD NPU/GPU | Hardware-specific results will not be claimed until measured on AMD hardware |

## Acceptance criteria (MVP workflow)

Tracked in the README under "Status". The criteria that need a real model have been
exercised once on one machine with one model (see the table above). Offline operation and
other hardware remain open; the rest are covered by automated tests.
